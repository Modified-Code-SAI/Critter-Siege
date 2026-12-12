import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  RoomManager,
  createStaticClientHandler,
  startServer,
  type ClientSocketLike,
  type RunningServer,
} from "../src/index.js";
import { BotWorkerPool } from "../src/botWorkerPool.js";
import { MatchEngine, PROTOCOL_VERSION } from "@critter/shared";

describe("server hardening, connectionEpoch reconnect safety & BotWorkerPool", () => {
  let running: RunningServer | null = null;

  afterEach(async () => {
    if (running) {
      await running.close();
      running = null;
    }
  });

  it("serves hardened /health telemetry + OPTIONS CORS and enforces maxPayloadBytes & maxConnectionsPerIp", async () => {
    running = await startServer(0, {
      maxPayloadBytes: 2048,
      maxConnectionsPerIp: 2,
    });

    const healthRes = await fetch(`http://127.0.0.1:${running.port}/health`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("cache-control")).toBe("no-store");
    expect(healthRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(healthRes.headers.get("x-active-connections")).toBe("0");
    expect(healthRes.headers.get("x-protocol-version")).toBe(
      String(PROTOCOL_VERSION),
    );
    const body = (await healthRes.json()) as {
      ok: boolean;
      title: string;
      protocolVersion: number;
    };
    expect(body).toEqual({
      ok: true,
      title: "Critter Siege",
      protocolVersion: PROTOCOL_VERSION,
    });

    const optRes = await fetch(`http://127.0.0.1:${running.port}/health`, {
      method: "OPTIONS",
    });
    expect(optRes.status).toBe(204);

    // Open 2 allowed connections, verify 3rd from same IP is rejected with 1008
    const ws1 = new WebSocket(`ws://127.0.0.1:${running.port}/ws`);
    const ws2 = new WebSocket(`ws://127.0.0.1:${running.port}/ws`);
    await Promise.all([
      new Promise<void>((res) => ws1.once("open", () => res())),
      new Promise<void>((res) => ws2.once("open", () => res())),
    ]);

    const ws3 = new WebSocket(`ws://127.0.0.1:${running.port}/ws`);
    const closeCode3 = await new Promise<number>((res) => {
      ws3.once("close", (code) => res(code));
    });
    expect(closeCode3).toBe(1008);

    // Oversized >2048-byte frame on ws1 triggers immediate 1009 Message Too Big termination
    const closeCode1 = new Promise<number>((res) => {
      ws1.once("close", (code) => res(code));
    });
    ws1.send("x".repeat(4096));
    expect(await closeCode1).toBe(1009);

    ws2.close();
  });

  it("closes superseded socket on RECONNECT_ROOM and ignores late disconnect from old socket epoch", () => {
    const manager = new RoomManager();
    const sent1: string[] = [];
    let closed1 = false;
    const sock1: ClientSocketLike = {
      readyState: 1,
      send: (d) => sent1.push(d),
      close: () => {
        closed1 = true;
      },
    };

    manager.handleMessage(
      sock1,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "Host",
        species: "mole",
      }),
    );

    const joined = JSON.parse(sent1[0] ?? "{}") as {
      roomCode: string;
      playerId: string;
      reconnectToken: string;
    };
    expect(joined.roomCode).toHaveLength(4);

    // Reconnect on sock2 BEFORE sock1 emits handleDisconnect!
    const sent2: string[] = [];
    const sock2: ClientSocketLike = {
      readyState: 1,
      send: (d) => sent2.push(d),
      close: () => {},
    };
    manager.handleMessage(
      sock2,
      JSON.stringify({
        type: "RECONNECT_ROOM",
        roomCode: joined.roomCode,
        playerId: joined.playerId,
        reconnectToken: joined.reconnectToken,
      }),
    );
    expect(closed1).toBe(true);

    // Late close callback from sock1 must NOT mark seat disconnected!
    manager.handleDisconnect(sock1);
    const lastLobbyMsg = sent2
      .map((raw) => JSON.parse(raw) as { type: string; lobby?: { players: Array<{ connected: boolean }> } })
      .find((m) => m.type === "ROOM_JOINED");
    expect(lastLobbyMsg?.lobby?.players[0]?.connected).toBe(true);

    manager.dispose();
  });

  it("plans valid bot turns through BotWorkerPool fallback and disposes cleanly", async () => {
    const engine = new MatchEngine({
      seed: 1234,
      theme: "emerald_spire",
      mode: "ffa",
      players: [
        { id: "bot-1", name: "Bot", species: "badger", color: "#22c55e", isBot: true },
        { id: "p2", name: "Rival", species: "mole", color: "#f97316", isBot: false },
      ],
    });
    const pool = new BotWorkerPool(2);
    const plan = await pool.planTurnAsync(
      engine.getSnapshot(),
      "bot-1",
      engine.world,
    );
    expect(plan.gadgetId).toBeTruthy();
    expect(plan.power).toBeGreaterThan(0);
    pool.dispose();
  });

  it("serves static client assets, SPA fallback, and byte ranges alongside /health on the same server", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "critter-static-"));
    try {
      fs.writeFileSync(path.join(tmpDir, "index.html"), "<!doctype html><title>Critter Siege</title>");
      fs.writeFileSync(path.join(tmpDir, "clip.mp3"), "0123456789abcdef");

      let closedHookCalled = false;
      running = await startServer(0, {
        host: "127.0.0.1",
        fallbackHandler: createStaticClientHandler(tmpDir),
        onClose: () => {
          closedHookCalled = true;
        },
      });

      const rootRes = await fetch(`http://127.0.0.1:${running.port}/`);
      expect(rootRes.status).toBe(200);
      expect(await rootRes.text()).toContain("Critter Siege");

      const spaRes = await fetch(`http://127.0.0.1:${running.port}/play?room=ABCD`);
      expect(spaRes.status).toBe(200);
      expect(await spaRes.text()).toContain("Critter Siege");

      const rangeRes = await fetch(`http://127.0.0.1:${running.port}/clip.mp3`, {
        headers: { Range: "bytes=2-5" },
      });
      expect(rangeRes.status).toBe(206);
      expect(await rangeRes.text()).toBe("2345");

      const missingAssetRes = await fetch(`http://127.0.0.1:${running.port}/missing.js`);
      expect(missingAssetRes.status).toBe(404);

      const nullByteRes = await fetch(`http://127.0.0.1:${running.port}/%00index.html`);
      expect(nullByteRes.status).toBe(404);

      const healthRes = await fetch(`http://127.0.0.1:${running.port}/health`);
      expect(healthRes.status).toBe(200);

      await running.close();
      running = null;
      expect(closedHookCalled).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces maxActiveRooms cap with SERVER_BUSY error and enforces per-socket WS message rate limits", async () => {
    const manager = new RoomManager({ maxActiveRooms: 1 });
    const sentA: string[] = [];
    const sentB: string[] = [];
    const sockA: ClientSocketLike = {
      readyState: 1,
      send: (d) => sentA.push(d),
      close: () => {},
    };
    const sockB: ClientSocketLike = {
      readyState: 1,
      send: (d) => sentB.push(d),
      close: () => {},
    };

    manager.handleMessage(
      sockA,
      JSON.stringify({ type: "CREATE_ROOM", playerName: "HostA", species: "mole" }),
    );
    manager.handleMessage(
      sockB,
      JSON.stringify({ type: "CREATE_ROOM", playerName: "HostB", species: "badger" }),
    );

    const errB = JSON.parse(sentB[0] ?? "{}") as { type: string; code?: string };
    expect(errB.type).toBe("ERROR");
    expect(errB.code).toBe("SERVER_BUSY");
    manager.dispose();

    running = await startServer(0, { maxMessagesPerSecond: 6 });
    const ws = new WebSocket(`ws://127.0.0.1:${running.port}/ws`);
    await new Promise<void>((res) => ws.once("open", () => res()));

    const closedCode = new Promise<number>((res) => {
      ws.once("close", (code) => res(code));
    });
    for (let i = 0; i < 10; i++) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "PING" }));
      }
    }
    expect(await closedCode).toBe(1008);
  });
});
