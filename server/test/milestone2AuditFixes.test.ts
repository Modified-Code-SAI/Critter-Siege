import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  MatchEngine,
  SdfWorld,
  type ServerMessage,
} from "@critter/shared";
import {
  RoomManager,
  createStaticClientHandler,
  resolveClientIp,
  startServer,
  type ClientSocketLike,
  type RunningServer,
} from "../src/index.js";
import {
  BotWorkerPool,
  syncCachedWorkerWorld,
  type BotWorkerLike,
  type CachedWorkerWorldState,
} from "../src/botWorkerPool.js";

function createMockSocket(): {
  socket: ClientSocketLike;
  sent: ServerMessage[];
  closed: { value: boolean; code?: number; reason?: string };
} {
  const sent: ServerMessage[] = [];
  const closed: { value: boolean; code?: number; reason?: string } = {
    value: false,
  };
  const socket: ClientSocketLike = {
    readyState: 1,
    send: (raw: string) => {
      sent.push(JSON.parse(raw) as ServerMessage);
    },
    close: (code?: number, reason?: string) => {
      closed.value = true;
      if (code !== undefined) closed.code = code;
      if (reason !== undefined) closed.reason = reason;
      socket.readyState = 3;
    },
  };
  return { socket, sent, closed };
}

describe("Milestone 2 audit fixes: server security, lifecycle, BotWorkerPool & HTTP hardening", () => {
  const servers: RunningServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) {
        await srv.close();
      }
    }
  });

  it("parses X-Forwarded-For from the right using trustProxyHops to block leftmost header spoofing", () => {
    const req = {
      headers: {
        "x-forwarded-for": "1.2.3.4, 203.0.113.9, 198.51.100.77",
      },
      socket: { remoteAddress: "10.0.0.5" },
    } as Parameters<typeof resolveClientIp>[0];

    expect(resolveClientIp(req, false)).toBe("10.0.0.5");
    // Default hops = 1 -> rightmost entry appended by trusted edge proxy
    expect(resolveClientIp(req, true)).toBe("198.51.100.77");
    expect(resolveClientIp(req, true, 1)).toBe("198.51.100.77");
    // 2 trusted proxy hops -> second from right
    expect(resolveClientIp(req, true, 2)).toBe("203.0.113.9");
    // Clamped to index 0 when hops exceeds chain length
    expect(resolveClientIp(req, true, 10)).toBe("1.2.3.4");
  });

  it("returns 426 Upgrade Required on non-upgrade GET /ws, exposes /health telemetry headers, supports ETag 304, and only marks relative assets/ immutable", async () => {
    const tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), "critter-assets-parent-"));
    const tmpDir = path.join(tmpParent, "assets", "client-root");
    fs.mkdirSync(path.join(tmpDir, "assets"), { recursive: true });
    try {
      fs.writeFileSync(path.join(tmpDir, "index.html"), "<title>Critter Siege</title>");
      fs.writeFileSync(path.join(tmpDir, "top.js"), "console.log('root');");
      fs.writeFileSync(path.join(tmpDir, "assets", "bundle-abc123.js"), "console.log('hashed');");

      const srv = await startServer(0, {
        host: "127.0.0.1",
        fallbackHandler: createStaticClientHandler(tmpDir),
      });
      servers.push(srv);
      const base = `http://127.0.0.1:${srv.port}`;

      // Non-upgrade HTTP GET /ws -> 426 Upgrade Required
      const wsHttpRes = await fetch(`${base}/ws`);
      expect(wsHttpRes.status).toBe(426);
      expect(wsHttpRes.headers.get("upgrade")).toBe("websocket");

      // /health exposes X-Uptime-Sec and X-Active-Connections via CORS
      const healthRes = await fetch(`${base}/health`);
      expect(healthRes.status).toBe(200);
      const expose = healthRes.headers.get("access-control-expose-headers") ?? "";
      expect(expose).toContain("X-Uptime-Sec");
      expect(expose).toContain("X-Active-Connections");

      // File outside relative assets/ (even though parent path contains /assets/) must NOT get immutable caching
      const topRes = await fetch(`${base}/top.js`);
      expect(topRes.status).toBe(200);
      expect(topRes.headers.get("cache-control")).toBe("public, max-age=3600");
      const etag = topRes.headers.get("etag");
      expect(etag).toBeTruthy();

      // If-None-Match with returned ETag -> 304 Not Modified
      const notModRes = await fetch(`${base}/top.js`, {
        headers: { "If-None-Match": etag ?? "" },
      });
      expect(notModRes.status).toBe(304);

      // Relative assets/ file gets immutable cache header
      const hashedRes = await fetch(`${base}/assets/bundle-abc123.js`);
      expect(hashedRes.status).toBe(200);
      expect(hashedRes.headers.get("cache-control")).toBe(
        "public, max-age=31536000, immutable",
      );
    } finally {
      fs.rmSync(tmpParent, { recursive: true, force: true });
    }
  });

  it("closes idle unauthenticated WebSocket connections after idleUnauthSocketTimeoutMs and memoizes concurrent close()", async () => {
    let closeHooks = 0;
    const srv = await startServer(0, {
      host: "127.0.0.1",
      idleUnauthSocketTimeoutMs: 60,
      onClose: async () => {
        await new Promise((r) => setTimeout(r, 20));
        closeHooks += 1;
      },
    });
    servers.push(srv);

    const idleWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
    await new Promise<void>((res) => idleWs.once("open", () => res()));
    const closeCode = await new Promise<number>((res) =>
      idleWs.once("close", (code) => res(code)),
    );
    expect(closeCode).toBe(1008);

    // Concurrent close() calls share a single in-flight promise and run onClose exactly once
    const pA = srv.close();
    const pB = srv.close();
    await Promise.all([pA, pB]);
    expect(closeHooks).toBe(1);
    servers.pop();
  });

  it("prevents two-tab reconnect ping-pong by closing prevSocket with 4001 and rotating reconnectToken", () => {
    const manager = new RoomManager();
    const tabA = createMockSocket();
    manager.handleMessage(
      tabA.socket,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "Host",
        species: "mole",
      }),
    );

    const joinedA = tabA.sent[0] as Extract<ServerMessage, { type: "ROOM_JOINED" }>;
    const originalToken = joinedA.reconnectToken;

    const tabB = createMockSocket();
    manager.handleMessage(
      tabB.socket,
      JSON.stringify({
        type: "RECONNECT_ROOM",
        roomCode: joinedA.roomCode,
        playerId: joinedA.playerId,
        reconnectToken: originalToken,
      }),
    );

    // Previous tab socket closed with 4001
    expect(tabA.closed.value).toBe(true);
    expect(tabA.closed.code).toBe(4001);

    // New tab receives a rotated reconnectToken
    const joinedB = tabB.sent.find(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );
    expect(joinedB).toBeDefined();
    expect(joinedB?.reconnectToken).toBeTruthy();
    expect(joinedB?.reconnectToken).not.toBe(originalToken);

    // Old token is immediately rejected if Tab A tries to reconnect again
    const tabARetry = createMockSocket();
    manager.handleMessage(
      tabARetry.socket,
      JSON.stringify({
        type: "RECONNECT_ROOM",
        roomCode: joinedA.roomCode,
        playerId: joinedA.playerId,
        reconnectToken: originalToken,
      }),
    );
    expect(tabARetry.sent[0]).toMatchObject({
      type: "ERROR",
      code: "INVALID_RECONNECT_TOKEN",
    });

    manager.dispose();
  });

  it("reaps abandoned bot-filled matches via lastHumanActivityMs even while bot turns keep running", async () => {
    const manager = new RoomManager({
      tickIntervalMs: 30,
      botThinkDelayMs: 30,
      disconnectGraceMs: 30,
      idleRoomTtlMs: 80,
      idleLobbyTtlMs: 80,
    });

    const host = createMockSocket();
    manager.handleMessage(
      host.socket,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "Host",
        species: "mole",
        botCount: 1,
      }),
    );
    manager.handleMessage(host.socket, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(host.socket, JSON.stringify({ type: "START_MATCH" }));
    expect(manager.getRoomCount()).toBe(1);

    // Host disconnects; automated bot turns & ticks proceed
    const disconnectedAt = Date.now();
    manager.handleDisconnect(host.socket);
    await new Promise((r) => setTimeout(r, 120));

    // Despite bot ticks firing during those 120ms, lastHumanActivityMs did not advance -> room reaps!
    expect(manager.sweepExpiredRooms(disconnectedAt + 120)).toBe(1);
    expect(manager.getRoomCount()).toBe(0);
    manager.dispose();
  });

  it("handles LEAVE_ROOM, prunes stale disconnected lobby seats, and promotes connected players when host is disconnected", () => {
    const manager = new RoomManager({
      lobbyDisconnectGraceMs: 40,
      idleLobbyTtlMs: 5000,
    });

    const host = createMockSocket();
    const guest = createMockSocket();
    manager.handleMessage(
      host.socket,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "Host",
        species: "mole",
      }),
    );
    const code = (host.sent[0] as Extract<ServerMessage, { type: "ROOM_JOINED" }>)
      .roomCode;

    manager.handleMessage(
      guest.socket,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode: code,
        playerName: "Guest",
        species: "badger",
      }),
    );

    // Guest explicitly sends LEAVE_ROOM -> immediately removed from lobby
    manager.handleMessage(guest.socket, JSON.stringify({ type: "LEAVE_ROOM" }));
    const afterLeave = host.sent[host.sent.length - 1] as Extract<
      ServerMessage,
      { type: "LOBBY_UPDATED" }
    >;
    expect(afterLeave.type).toBe("LOBBY_UPDATED");
    expect(afterLeave.lobby.players.map((p) => p.id)).toEqual(["p1"]);

    // Host disconnects in lobby (becomes disconnected host) -> new joiner immediately promoted to host!
    manager.handleDisconnect(host.socket);
    const joiner = createMockSocket();
    manager.handleMessage(
      joiner.socket,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode: code,
        playerName: "NewHost",
        species: "hedgehog",
      }),
    );
    const joinerMsg = joiner.sent[0] as Extract<
      ServerMessage,
      { type: "ROOM_JOINED" }
    >;
    expect(joinerMsg.hostId).toBe(joinerMsg.playerId);

    // After lobbyDisconnectGraceMs passes, disconnected p1 is pruned on sweep
    manager.sweepExpiredRooms(Date.now() + 100);
    const afterPrune = joiner.sent[joiner.sent.length - 1] as Extract<
      ServerMessage,
      { type: "LOBBY_UPDATED" }
    >;
    expect(afterPrune.type).toBe("LOBBY_UPDATED");
    expect(afterPrune.lobby.players.map((p) => p.id)).toEqual([joinerMsg.playerId]);

    // Last player sends LEAVE_ROOM -> empty lobby is immediately deleted
    manager.handleMessage(joiner.socket, JSON.stringify({ type: "LEAVE_ROOM" }));
    expect(manager.getRoomCount()).toBe(0);

    manager.dispose();
  });

  it("caps disconnect grace-pause griefing so repeated disconnects on the same turn cannot freeze the turn clock", async () => {
    const manager = new RoomManager({
      tickIntervalMs: 20,
      disconnectGraceMs: 400,
      maxGracePausePerMatchMs: 120,
      botThinkDelayMs: 30,
    });

    const host = createMockSocket();
    const guest = createMockSocket();
    manager.handleMessage(
      host.socket,
      JSON.stringify({ type: "CREATE_ROOM", playerName: "Host", species: "mole" }),
    );
    const hostJoined = host.sent[0] as Extract<ServerMessage, { type: "ROOM_JOINED" }>;
    manager.handleMessage(
      guest.socket,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode: hostJoined.roomCode,
        playerName: "Guest",
        species: "badger",
      }),
    );
    manager.handleMessage(host.socket, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(guest.socket, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(host.socket, JSON.stringify({ type: "START_MATCH" }));

    const getTurnTimeLeft = (): number => {
      const snaps = guest.sent.filter(
        (m): m is Extract<ServerMessage, { type: "STATE_SNAPSHOT" }> =>
          m.type === "STATE_SNAPSHOT",
      );
      return snaps[snaps.length - 1]?.state.phaseTimeRemainingSec ?? 999;
    };

    // First disconnect on Turn 1 uses the single grace pause for this turn
    manager.handleDisconnect(host.socket);
    await new Promise((r) => setTimeout(r, 60));

    // Reconnect and immediately disconnect a second time on the SAME turn
    const recon = createMockSocket();
    manager.handleMessage(
      recon.socket,
      JSON.stringify({
        type: "RECONNECT_ROOM",
        roomCode: hostJoined.roomCode,
        playerId: hostJoined.playerId,
        reconnectToken: hostJoined.reconnectToken,
      }),
    );
    const timeBeforeSecondDisconnect = getTurnTimeLeft();
    manager.handleDisconnect(recon.socket);

    // Wait 180ms: because Turn 1's single grace pause was already spent, the engine turn clock MUST continue ticking!
    await new Promise((r) => setTimeout(r, 180));
    const roomsMap = (
      manager as unknown as {
        rooms: Map<string, { engine: MatchEngine | null }>;
      }
    ).rooms;
    const currentTurnTime =
      roomsMap.get(hostJoined.roomCode)?.engine?.getSnapshot().phaseTimeRemainingSec ??
      timeBeforeSecondDisconnect;
    expect(currentTurnTime).toBeLessThan(timeBeforeSecondDisconnect - 0.05);

    manager.dispose();
  });

  it("validates perfectLaunch server-side using CHARGE_START hold timing", async () => {
    const manager = new RoomManager({ tickIntervalMs: 50 });
    const host = createMockSocket();
    const guest = createMockSocket();
    manager.handleMessage(
      host.socket,
      JSON.stringify({ type: "CREATE_ROOM", playerName: "Host", species: "mole" }),
    );
    const code = (host.sent[0] as Extract<ServerMessage, { type: "ROOM_JOINED" }>)
      .roomCode;
    manager.handleMessage(
      guest.socket,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode: code,
        playerName: "Guest",
        species: "badger",
      }),
    );
    manager.handleMessage(host.socket, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(guest.socket, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(host.socket, JSON.stringify({ type: "START_MATCH" }));

    const roomsMap = (
      manager as unknown as {
        rooms: Map<string, { engine: MatchEngine | null }>;
      }
    ).rooms;
    const engine = roomsMap.get(code)?.engine;
    expect(engine).not.toBeNull();
    if (!engine) return;

    const observedPerfectFlags: Array<boolean | undefined> = [];
    const origApplyFire = engine.applyFire.bind(engine);
    engine.applyFire = (playerId, fire) => {
      observedPerfectFlags.push(fire.perfectLaunch);
      return origApplyFire(playerId, fire);
    };

    // Shot 1: spoofed perfectLaunch WITHOUT CHARGE_START -> stripped to undefined
    manager.handleMessage(
      host.socket,
      JSON.stringify({
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: { x: 20, y: 10, z: 20 },
        direction: { x: 0, y: 1, z: 0 },
        power: 0.6,
        perfectLaunch: true,
      }),
    );
    expect(observedPerfectFlags[0]).toBeUndefined();

    // Advance turn to guest (p2)
    for (let i = 0; i < 60 && engine.getPhase() !== "ACTIVE"; i++) {
      engine.tick(0.25);
    }
    const activeId = engine.getActivePlayerId();
    const activeSock = activeId === "p2" ? guest.socket : host.socket;

    // Shot 2: valid CHARGE_START held >= 160ms -> perfectLaunch honored!
    manager.handleMessage(
      activeSock,
      JSON.stringify({ type: "CHARGE_START", gadgetId: "gale_mortar" }),
    );
    await new Promise((r) => setTimeout(r, 170));
    manager.handleMessage(
      activeSock,
      JSON.stringify({
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: { x: 20, y: 10, z: 20 },
        direction: { x: 0, y: 1, z: 0 },
        power: 0.6,
        perfectLaunch: true,
      }),
    );
    expect(observedPerfectFlags[1]).toBe(true);

    manager.dispose();
  });

  it("keeps BotWorkerPool sync fallback working after startup spawn failure and rebuilds worker cache on compacted carveRev", async () => {
    let createdCount = 0;
    let firstTerminated = false;
    const failingFactory = (): BotWorkerLike => {
      createdCount += 1;
      if (createdCount === 2) {
        throw new Error("spawn EAGAIN");
      }
      const worker: BotWorkerLike = {
        postMessage: () => {},
        terminate: () => {
          firstTerminated = true;
          return Promise.resolve(0);
        },
        on: () => worker,
      };
      return worker;
    };

    const engine = new MatchEngine({
      matchId: "spawn-fallback-test",
      seed: 919,
      theme: "emerald_spire",
      mode: "ffa",
      players: [
        { id: "bot-1", name: "Bot", species: "mole", isBot: true },
        { id: "p2", name: "Rival", species: "badger", isBot: false },
      ],
    });
    const pool = new BotWorkerPool(2, failingFactory);
    expect(firstTerminated).toBe(true);
    expect(pool.isWorkerEnabled()).toBe(false);

    // Must still run real planBotTurn fallback instead of buildDisposedFallbackPlan!
    const plan = await pool.planTurnAsync(
      engine.getSnapshot(),
      "bot-1",
      engine.world,
    );
    expect(plan.gadgetId).toBeTruthy();
    expect(plan.power).toBeGreaterThan(0);
    pool.dispose();

    // Carve compaction safety via carveRev:
    const world = new SdfWorld(404, "emerald_spire", "duel");
    const cx = world.centerX;
    const cz = world.centerZ;
    const sy = world.getSurfaceY(cx, cz) ?? 10;

    // Carve 1 (small sphere) -> rev 1, log length 1
    world.applyCarve({
      center: { x: cx, y: sy, z: cz },
      radius: 1.5,
      shape: "sphere",
    });
    const rev1 = world.carveRev;
    const log1 = world.getCarveLog();
    expect(log1).toHaveLength(1);

    const cache: CachedWorkerWorldState = {
      worldKey: null,
      world: null,
      appliedCarveCount: 0,
    };
    const w1 = syncCachedWorkerWorld(
      cache,
      {
        matchId: "compact-test",
        seed: 404,
        theme: "emerald_spire",
        mapScale: "duel",
        carveLog: log1,
      },
      rev1,
    );

    // Carve 2 (larger sphere enclosing carve 1!) -> compactCarveLog keeps length 1, but rev advances to 2!
    world.applyCarve({
      center: { x: cx, y: sy, z: cz },
      radius: 4.0,
      shape: "sphere",
    });
    const rev2 = world.carveRev;
    const log2 = world.getCarveLog();
    expect(rev2).toBeGreaterThan(rev1);
    expect(log2).toHaveLength(1);

    const w2 = syncCachedWorkerWorld(
      cache,
      {
        matchId: "compact-test",
        seed: 404,
        theme: "emerald_spire",
        mapScale: "duel",
        carveLog: log2,
      },
      rev2,
    );
    // Cache MUST detect compaction via carveRev mismatch and rebuild cleanly so terrain matches!
    expect(w2).not.toBe(w1);
    expect(w2.sample(cx, sy - 2.5, cz)).toBeCloseTo(
      world.sample(cx, sy - 2.5, cz),
      3,
    );
  });
});
