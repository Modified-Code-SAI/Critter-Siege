import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  PROTOCOL_VERSION,
  type ClientMessage,
  type PublicRoomSummary,
  type ServerMessage,
} from "@critter/shared";
import {
  createStaticClientHandler,
  startServer,
  type RunningServer,
} from "../src/index.js";

class UnifiedTestWsClient {
  public readonly ws: WebSocket;
  public readonly messages: ServerMessage[] = [];
  private waiters: Array<{
    predicate: (msg: ServerMessage) => boolean;
    resolve: (msg: ServerMessage) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on("message", (raw) => {
      const text = typeof raw === "string" ? raw : raw.toString("utf8");
      const parsed = JSON.parse(text) as ServerMessage;
      this.messages.push(parsed);

      const remaining: typeof this.waiters = [];
      for (const waiter of this.waiters) {
        if (waiter.predicate(parsed)) {
          clearTimeout(waiter.timer);
          waiter.resolve(parsed);
        } else {
          remaining.push(waiter);
        }
      }
      this.waiters = remaining;
    });
  }

  public static connect(port: number): Promise<UnifiedTestWsClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      ws.once("open", () => resolve(new UnifiedTestWsClient(ws)));
      ws.once("error", reject);
    });
  }

  public send(msg: ClientMessage): void {
    this.ws.send(JSON.stringify(msg));
  }

  public waitFor<T extends ServerMessage>(
    predicate: (msg: ServerMessage) => msg is T,
    timeoutMs = 15_000,
    fromIndex = 0,
  ): Promise<T> {
    for (let i = fromIndex; i < this.messages.length; i++) {
      const existing = this.messages[i];
      if (existing && predicate(existing)) {
        return Promise.resolve(existing);
      }
    }

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new Error(`Timed out waiting for ServerMessage after ${timeoutMs}ms`));
      }, timeoutMs);

      this.waiters.push({
        predicate,
        resolve: (msg) => resolve(msg as T),
        reject,
        timer,
      });
    });
  }

  public close(): Promise<void> {
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error("Client closed"));
    }
    this.waiters = [];

    if (
      this.ws.readyState === WebSocket.CLOSED ||
      this.ws.readyState === WebSocket.CLOSING
    ) {
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      this.ws.once("close", () => resolve());
      this.ws.close();
    });
  }
}

describe("unified HTTP + SPA + /api/rooms + /ws server stack", () => {
  let server: RunningServer | null = null;
  let tmpStaticDir: string | null = null;
  const clients: UnifiedTestWsClient[] = [];

  afterEach(async () => {
    while (clients.length > 0) {
      const client = clients.pop();
      if (client) {
        await client.close();
      }
    }
    if (server) {
      await server.close();
      server = null;
    }
    if (tmpStaticDir) {
      fs.rmSync(tmpStaticDir, { recursive: true, force: true });
      tmpStaticDir = null;
    }
  });

  it("serves static SPA, /health, /api/rooms, and full 2-player host -> join -> ready -> match launch over /ws", async () => {
    tmpStaticDir = fs.mkdtempSync(path.join(os.tmpdir(), "critter-unified-"));
    fs.writeFileSync(
      path.join(tmpStaticDir, "index.html"),
      "<!doctype html><html><title>Critter Siege</title><body>OK</body></html>",
      "utf8",
    );

    server = await startServer(0, {
      host: "127.0.0.1",
      tickIntervalMs: 40,
      fallbackHandler: createStaticClientHandler(tmpStaticDir),
    });

    const baseUrl = `http://127.0.0.1:${server.port}`;

    // 1. Static SPA root
    const rootRes = await fetch(`${baseUrl}/`);
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get("content-type")).toContain("text/html");
    expect(await rootRes.text()).toContain("Critter Siege");

    // 2. /health reports matching PROTOCOL_VERSION
    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({
      ok: true,
      title: "Critter Siege",
      protocolVersion: PROTOCOL_VERSION,
    });

    // 3. /api/rooms starts empty
    const emptyRoomsRes = await fetch(`${baseUrl}/api/rooms`);
    expect(emptyRoomsRes.status).toBe(200);
    expect(await emptyRoomsRes.json()).toEqual({ ok: true, rooms: [] });

    // 4. Host creates a public room over /ws
    const host = await UnifiedTestWsClient.connect(server.port);
    clients.push(host);
    host.send({
      type: "CREATE_ROOM",
      playerName: "HostMole",
      species: "mole",
      isPublic: true,
      botCount: 0,
    });
    const hostJoined = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );
    expect(hostJoined.roomCode).toMatch(/^[A-Z]{4}$/);

    // 5. Public room appears in GET /api/rooms
    const openRoomsBody = (await (await fetch(`${baseUrl}/api/rooms`)).json()) as {
      ok: boolean;
      rooms: PublicRoomSummary[];
    };
    expect(openRoomsBody.ok).toBe(true);
    expect(openRoomsBody.rooms).toHaveLength(1);
    expect(openRoomsBody.rooms[0]?.roomCode).toBe(hostJoined.roomCode);
    expect(openRoomsBody.rooms[0]?.humanCount).toBe(1);
    expect(openRoomsBody.rooms[0]?.started).toBe(false);

    // 6. Second player joins the room by code over /ws
    const guest = await UnifiedTestWsClient.connect(server.port);
    clients.push(guest);
    guest.send({
      type: "JOIN_ROOM",
      roomCode: hostJoined.roomCode,
      playerName: "GuestRat",
      species: "norway_rat",
    });
    const guestJoined = await guest.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );
    expect(guestJoined.roomCode).toBe(hostJoined.roomCode);
    expect(guestJoined.lobby.players).toHaveLength(2);

    // 7. /api/rooms reflects 2 players before launch
    const twoPlayerRooms = (await (await fetch(`${baseUrl}/api/rooms`)).json()) as {
      ok: boolean;
      rooms: PublicRoomSummary[];
    };
    expect(twoPlayerRooms.rooms[0]?.humanCount).toBe(2);

    // 8. Both players ready up and host launches the match
    const readyFromIdx = host.messages.length;
    host.send({ type: "SET_READY", ready: true });
    guest.send({ type: "SET_READY", ready: true });
    await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "LOBBY_UPDATED" }> =>
        m.type === "LOBBY_UPDATED" &&
        m.lobby.players.every((p) => p.ready === true),
      15_000,
      readyFromIdx,
    );

    host.send({ type: "START_MATCH" });
    const [hostSnap, guestSnap] = await Promise.all([
      host.waitFor(
        (m): m is Extract<ServerMessage, { type: "STATE_SNAPSHOT" }> =>
          m.type === "STATE_SNAPSHOT",
      ),
      guest.waitFor(
        (m): m is Extract<ServerMessage, { type: "STATE_SNAPSHOT" }> =>
          m.type === "STATE_SNAPSHOT",
      ),
    ]);
    expect(hostSnap.state.seed).toBe(guestSnap.state.seed);
    expect(hostSnap.state.critters).toHaveLength(2);

    const liveRooms = (await (await fetch(`${baseUrl}/api/rooms`)).json()) as {
      ok: boolean;
      rooms: PublicRoomSummary[];
    };
    expect(liveRooms.rooms[0]?.started).toBe(true);
  });
});
