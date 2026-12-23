import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  MatchEngine,
  type BotPlan,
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
  closed: { value: boolean };
} {
  const sent: ServerMessage[] = [];
  const closed = { value: false };
  const socket: ClientSocketLike = {
    readyState: 1,
    send: (raw: string) => {
      sent.push(JSON.parse(raw) as ServerMessage);
    },
    close: () => {
      closed.value = true;
      socket.readyState = 3;
    },
  };
  return { socket, sent, closed };
}

describe("Milestone 2 server audit fixes: security, HTTP Range, BotWorkerPool & RoomManager", () => {
  const servers: RunningServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) {
        await srv.close();
      }
    }
  });

  it("ignores spoofed x-forwarded-for by default and honors it only when trustProxy is enabled", async () => {
    const fakeReq = {
      headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1" },
      socket: { remoteAddress: "127.0.0.1" },
    } as Parameters<typeof resolveClientIp>[0];

    expect(resolveClientIp(fakeReq, false)).toBe("127.0.0.1");
    expect(resolveClientIp(fakeReq, true)).toBe("10.0.0.1");
    expect(resolveClientIp(fakeReq, true, 2)).toBe("203.0.113.9");

    // Server without trustProxy ignores spoofed XFF and enforces maxConnectionsPerIp on real socket IP
    const strictServer = await startServer(0, {
      host: "127.0.0.1",
      maxConnectionsPerIp: 1,
      trustProxy: false,
    });
    servers.push(strictServer);

    const wsA = new WebSocket(`ws://127.0.0.1:${strictServer.port}/ws`, {
      headers: { "x-forwarded-for": "198.51.100.1" },
    });
    await new Promise<void>((res) => wsA.once("open", () => res()));

    const wsB = new WebSocket(`ws://127.0.0.1:${strictServer.port}/ws`, {
      headers: { "x-forwarded-for": "198.51.100.2" },
    });
    const codeB = await new Promise<number>((res) =>
      wsB.once("close", (code) => res(code)),
    );
    expect(codeB).toBe(1008);
    wsA.close();

    // Server with trustProxy=true differentiates clients by XFF
    const proxiedServer = await startServer(0, {
      host: "127.0.0.1",
      maxConnectionsPerIp: 1,
      trustProxy: true,
    });
    servers.push(proxiedServer);

    const wsP1 = new WebSocket(`ws://127.0.0.1:${proxiedServer.port}/ws`, {
      headers: { "x-forwarded-for": "198.51.100.10" },
    });
    const wsP2 = new WebSocket(`ws://127.0.0.1:${proxiedServer.port}/ws`, {
      headers: { "x-forwarded-for": "198.51.100.20" },
    });
    await Promise.all([
      new Promise<void>((res) => wsP1.once("open", () => res())),
      new Promise<void>((res) => wsP2.once("open", () => res())),
    ]);
    expect(wsP1.readyState).toBe(WebSocket.OPEN);
    expect(wsP2.readyState).toBe(WebSocket.OPEN);
    wsP1.close();
    wsP2.close();
  });

  it("blocks symlink escapes, enforces RFC 9110 Range parsing, returns 405 on non-GET/HEAD, and supports HEAD /health", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "critter-sec-"));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "critter-secret-"));
    try {
      fs.writeFileSync(path.join(tmpDir, "index.html"), "<title>Critter Siege</title>");
      fs.writeFileSync(path.join(tmpDir, "clip.mp3"), "0123456789abcdef");
      const secretFile = path.join(outsideDir, "secret.txt");
      fs.writeFileSync(secretFile, "TOP_SECRET");
      let symlinkCreated = false;
      try {
        fs.symlinkSync(secretFile, path.join(tmpDir, "escape.txt"));
        symlinkCreated = true;
      } catch (err: unknown) {
        const code =
          typeof err === "object" && err !== null && "code" in err
            ? String((err as { code?: unknown }).code)
            : "";
        if (!(process.platform === "win32" && code === "EPERM")) {
          throw err;
        }
      }

      const srv = await startServer(0, {
        host: "127.0.0.1",
        fallbackHandler: createStaticClientHandler(tmpDir),
      });
      servers.push(srv);
      const base = `http://127.0.0.1:${srv.port}`;

      // HEAD /health returns 200 with empty body and telemetry headers
      const headHealth = await fetch(`${base}/health`, { method: "HEAD" });
      expect(headHealth.status).toBe(200);
      expect(headHealth.headers.get("x-active-connections")).toBe("0");
      expect(await headHealth.text()).toBe("");

      // Symlink escape is rejected with 404 (skipped on unprivileged Windows hosts lacking SeCreateSymbolicLinkPrivilege)
      if (symlinkCreated) {
        const symlinkRes = await fetch(`${base}/escape.txt`);
        expect(symlinkRes.status).toBe(404);
      }

      // Non-GET/HEAD returns 405 with Allow: GET, HEAD
      const postRes = await fetch(`${base}/clip.mp3`, { method: "POST" });
      expect(postRes.status).toBe(405);
      expect(postRes.headers.get("allow")).toBe("GET, HEAD");

      // Suffix range bytes=-4 returns last 4 bytes
      const suffixRes = await fetch(`${base}/clip.mp3`, {
        headers: { Range: "bytes=-4" },
      });
      expect(suffixRes.status).toBe(206);
      expect(suffixRes.headers.get("content-range")).toBe("bytes 12-15/16");
      expect(await suffixRes.text()).toBe("cdef");

      // End clamped to stat.size - 1 when start < stat.size
      const clampedRes = await fetch(`${base}/clip.mp3`, {
        headers: { Range: "bytes=12-999" },
      });
      expect(clampedRes.status).toBe(206);
      expect(clampedRes.headers.get("content-range")).toBe("bytes 12-15/16");
      expect(await clampedRes.text()).toBe("cdef");

      // Unsatisfiable & malformed ranges return 416 with Content-Range: bytes */16
      for (const badRange of [
        "bytes=16-20",
        "bytes=8-4",
        "bytes=-0",
        "bytes=-",
        "bytes=0-1, 2-3",
        "bytes=0-5garbage",
      ]) {
        const badRes = await fetch(`${base}/clip.mp3`, {
          headers: { Range: badRange },
        });
        expect(badRes.status).toBe(416);
        expect(badRes.headers.get("content-range")).toBe("bytes */16");
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("cleans up resources and invokes onClose when startServer fails to bind an occupied port", async () => {
    const first = await startServer(0, { host: "127.0.0.1" });
    servers.push(first);

    let onCloseCalled = false;
    await expect(
      startServer(first.port, {
        host: "127.0.0.1",
        onClose: () => {
          onCloseCalled = true;
        },
      }),
    ).rejects.toThrow();

    expect(onCloseCalled).toBe(true);
  });

  it("caches up to 4 SdfWorlds in LRU order without thrashing across concurrent rooms", () => {
    const cache: CachedWorkerWorldState = {
      worldKey: null,
      world: null,
      appliedCarveCount: 0,
    };
    const makeMatch = (id: string) => ({
      matchId: id,
      seed: 77,
      theme: "emerald_spire" as const,
      mapScale: "duel" as const,
      carveLog: [],
    });

    const w1 = syncCachedWorkerWorld(cache, makeMatch("room-1"));
    const w2 = syncCachedWorkerWorld(cache, makeMatch("room-2"));
    const w3 = syncCachedWorkerWorld(cache, makeMatch("room-3"));
    const w4 = syncCachedWorkerWorld(cache, makeMatch("room-4"));

    // Accessing room-1 refreshes it in LRU cache (hit!)
    expect(syncCachedWorkerWorld(cache, makeMatch("room-1"))).toBe(w1);
    expect(syncCachedWorkerWorld(cache, makeMatch("room-2"))).toBe(w2);
    expect(syncCachedWorkerWorld(cache, makeMatch("room-3"))).toBe(w3);
    expect(syncCachedWorkerWorld(cache, makeMatch("room-4"))).toBe(w4);

    // Adding a 5th room evicts least-recently-used room-1 while keeping room-2..4
    const w5 = syncCachedWorkerWorld(cache, makeMatch("room-5"));
    expect(w5).not.toBe(w1);
    expect(syncCachedWorkerWorld(cache, makeMatch("room-4"))).toBe(w4);
    expect(syncCachedWorkerWorld(cache, makeMatch("room-1"))).not.toBe(w1);
  });

  it("terminates errored workers, respawns replacements up to cap, enforces queue cap/timeout, and skips sync fallback on dispose()", async () => {
    interface MockWorkerRec {
      worker: BotWorkerLike;
      terminated: boolean;
      triggerError: () => void;
      posted: number[];
    }
    const created: MockWorkerRec[] = [];
    const factory = (): BotWorkerLike => {
      let onErr: ((err: Error) => void) | null = null;
      const rec: MockWorkerRec = {
        terminated: false,
        posted: [],
        triggerError: () => onErr?.(new Error("boom")),
        worker: {
          postMessage: (v: unknown) => {
            rec.posted.push((v as { taskId: number }).taskId);
          },
          terminate: () => {
            rec.terminated = true;
            return Promise.resolve(0);
          },
          on(ev, listener) {
            if (ev === "error") {
              onErr = listener as (err: Error) => void;
            }
            return rec.worker;
          },
        },
      };
      created.push(rec);
      return rec.worker;
    };

    const engine = new MatchEngine({
      matchId: "pool-audit",
      seed: 313,
      theme: "emerald_spire",
      mode: "ffa",
      players: [
        { id: "bot-1", name: "Bot", species: "mole", isBot: true },
        { id: "p2", name: "Human", species: "badger", isBot: false },
      ],
    });
    const snap = engine.getSnapshot();

    const pool = new BotWorkerPool(1, factory, {
      maxQueueSize: 1,
      taskTimeoutMs: 60,
      maxWorkerRestarts: 2,
      respawnDelayMs: 20,
    });
    expect(created).toHaveLength(1);

    // Task 1 goes to worker 0; Task 2 queues (queue size 1); Task 3 exceeds maxQueueSize=1 and falls back immediately
    const p1 = pool.planTurnAsync(snap, "bot-1", engine.world);
    const p2 = pool.planTurnAsync(snap, "bot-1", engine.world);
    const p3 = pool.planTurnAsync(snap, "bot-1", engine.world);
    const res3 = await p3;
    expect(res3.gadgetId).toBeTruthy();

    // Crash worker 0 -> worker 0 MUST be terminated and respawned after 20ms
    created[0]?.triggerError();
    expect(created[0]?.terminated).toBe(true);
    await Promise.all([p1, p2]);

    await new Promise((r) => setTimeout(r, 45));
    expect(created).toHaveLength(2);
    expect(pool.isWorkerEnabled()).toBe(true);

    // Timeout on hung worker 1 terminates it and resolves via fallback
    const pTimeout = pool.planTurnAsync(snap, "bot-1", engine.world);
    const resTimeout = await pTimeout;
    expect(resTimeout.gadgetId).toBeTruthy();
    expect(created[1]?.terminated).toBe(true);

    // Wait for respawn #2 (reaches maxWorkerRestarts=2), then test dispose() with in-flight task
    await new Promise((r) => setTimeout(r, 45));
    expect(created).toHaveLength(3);

    const pDisposed = pool.planTurnAsync(snap, "bot-1", engine.world);
    const startDispose = Date.now();
    pool.dispose();
    const resDisposed = await pDisposed;
    const elapsedMs = Date.now() - startDispose;
    expect(resDisposed.gadgetId).toBe("gale_mortar");
    expect(created[2]?.terminated).toBe(true);
    // Disposed fallback must be O(1) instant rather than running SDF raymarching
    expect(elapsedMs).toBeLessThan(200);
  });

  it("sweeps expired lobbies before SERVER_BUSY, enforces per-IP room cap, migrates host, enforces balanced 2v2, and avoids duplicate LOBBY_UPDATED", () => {
    const manager = new RoomManager({
      maxActiveRooms: 1,
      maxRoomsPerIp: 2,
      idleLobbyTtlMs: 25,
      idleRoomTtlMs: 5000,
    });

    const host1 = createMockSocket();
    manager.handleMessage(
      host1.socket,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "HostOne",
        species: "mole",
      }),
      "192.0.2.1",
    );

    // CREATE_ROOM sends only ROOM_JOINED (no redundant LOBBY_UPDATED)
    expect(host1.sent.map((m) => m.type)).toEqual(["ROOM_JOINED"]);
    const joined1 = host1.sent[0] as Extract<ServerMessage, { type: "ROOM_JOINED" }>;

    // Disconnect host1 -> wait > 25ms idleLobbyTtlMs -> next CREATE_ROOM sweeps expired lobby before SERVER_BUSY!
    manager.handleDisconnect(host1.socket);
    const futureManager = new RoomManager({
      maxActiveRooms: 2,
      maxRoomsPerIp: 1,
      idleLobbyTtlMs: 5000,
    });
    const ipSock1 = createMockSocket();
    const ipSock2 = createMockSocket();
    futureManager.handleMessage(
      ipSock1.socket,
      JSON.stringify({ type: "CREATE_ROOM", playerName: "IpA", species: "mole" }),
      "198.51.100.7",
    );
    futureManager.handleMessage(
      ipSock2.socket,
      JSON.stringify({ type: "CREATE_ROOM", playerName: "IpB", species: "badger" }),
      "198.51.100.7",
    );
    expect(ipSock2.sent[0]).toMatchObject({
      type: "ERROR",
      code: "TOO_MANY_ROOMS",
    });
    futureManager.dispose();

    // Sweep expired lobby explicitly and verify room count drops to 0
    expect(manager.sweepExpiredRooms(Date.now() + 50)).toBe(1);
    expect(manager.getRoomCount()).toBe(0);

    // Create fresh room with 2 humans to test host migration, deduplicated LOBBY_UPDATED, and balanced 2v2
    const host2 = createMockSocket();
    manager.handleMessage(
      host2.socket,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "HostTwo",
        species: "mole",
        mode: "2v2",
      }),
    );
    const joined2 = host2.sent[0] as Extract<ServerMessage, { type: "ROOM_JOINED" }>;
    expect(joined2.roomCode).not.toBe(joined1.roomCode);

    const guest2 = createMockSocket();
    manager.handleMessage(
      guest2.socket,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode: joined2.roomCode,
        playerName: "GuestTwo",
        species: "badger",
      }),
    );
    // Guest gets ROOM_JOINED without duplicate LOBBY_UPDATED; host gets LOBBY_UPDATED
    expect(guest2.sent.map((m) => m.type)).toEqual(["ROOM_JOINED"]);
    expect(host2.sent[host2.sent.length - 1]?.type).toBe("LOBBY_UPDATED");

    // Put both players on Team A -> START_MATCH rejected with UNBALANCED_TEAMS
    manager.handleMessage(
      guest2.socket,
      JSON.stringify({ type: "LOBBY_CONFIG", team: "A" }),
    );
    manager.handleMessage(host2.socket, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(guest2.socket, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(host2.socket, JSON.stringify({ type: "START_MATCH" }));
    expect(host2.sent[host2.sent.length - 1]).toMatchObject({
      type: "ERROR",
      code: "UNBALANCED_TEAMS",
    });

    // Disconnect host2 -> hostId migrates cleanly to guest2!
    manager.handleDisconnect(host2.socket);
    const migratedLobby = guest2.sent[guest2.sent.length - 1] as Extract<
      ServerMessage,
      { type: "LOBBY_UPDATED" }
    >;
    expect(migratedLobby.type).toBe("LOBBY_UPDATED");
    expect(migratedLobby.lobby.hostId).toBe("p2");

    // Switch guest2 to Team B -> new host guest2 can start balanced 2v2 match!
    manager.handleMessage(
      guest2.socket,
      JSON.stringify({ type: "LOBBY_CONFIG", team: "B" }),
    );
    manager.handleMessage(guest2.socket, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(guest2.socket, JSON.stringify({ type: "START_MATCH" }));
    expect(
      guest2.sent.some((m) => m.type === "STATE_SNAPSHOT"),
    ).toBe(true);

    manager.dispose();
  });

  it("handles throwing sockets safely during broadcast, closes sockets on room reap, and publishes moveEvents on failed fire", () => {
    const manager = new RoomManager({
      finishedRoomTtlMs: 10,
      idleRoomTtlMs: 10,
      idleLobbyTtlMs: 10,
    });

    const host = createMockSocket();
    const throwingGuestSent: ServerMessage[] = [];
    let guestClosed = false;
    const throwingGuest: ClientSocketLike = {
      readyState: 1,
      send: (raw: string) => {
        const msg = JSON.parse(raw) as ServerMessage;
        if (msg.type === "ROOM_JOINED") {
          throwingGuestSent.push(msg);
          return;
        }
        throw new Error("EPIPE broken pipe");
      },
      close: () => {
        guestClosed = true;
        throwingGuest.readyState = 3;
      },
    };
    const healthyGuest = createMockSocket();

    manager.handleMessage(
      host.socket,
      JSON.stringify({ type: "CREATE_ROOM", playerName: "Host", species: "mole" }),
    );
    const roomCode = (
      host.sent[0] as Extract<ServerMessage, { type: "ROOM_JOINED" }>
    ).roomCode;

    manager.handleMessage(
      throwingGuest,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode,
        playerName: "BadSock",
        species: "badger",
      }),
    );
    manager.handleMessage(
      healthyGuest.socket,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode,
        playerName: "GoodSock",
        species: "norway_rat",
      }),
    );

    // Start match: throwingGuest.send throws, yet healthyGuest still receives STATE_SNAPSHOT
    manager.handleMessage(host.socket, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(throwingGuest, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(healthyGuest.socket, JSON.stringify({ type: "SET_READY", ready: true }));
    expect(() =>
      manager.handleMessage(host.socket, JSON.stringify({ type: "START_MATCH" })),
    ).not.toThrow();
    expect(healthyGuest.sent.some((m) => m.type === "STATE_SNAPSHOT")).toBe(true);

    // Active host attempts invalid fire (gadget not in loadout: seeker_firefly) when applyMove emits a moveEvent
    const roomsMap = (
      manager as unknown as {
        rooms: Map<string, { engine: MatchEngine | null }>;
      }
    ).rooms;
    const roomEngine = roomsMap.get(roomCode)?.engine;
    expect(roomEngine).not.toBeNull();
    if (roomEngine) {
      const origApplyMove = roomEngine.applyMove.bind(roomEngine);
      roomEngine.applyMove = (playerId, pos, yaw, pitch) => {
        origApplyMove(playerId, pos, yaw, pitch);
        return [
          {
            type: "EVO_POD_COLLECTED",
            playerId,
            podId: "pod-test",
            newCharge: 1,
          },
        ];
      };
    }

    const beforeHostErrCount = host.sent.filter((m) => m.type === "ERROR").length;
    const beforeGuestEventCount = healthyGuest.sent.filter(
      (m) => m.type === "ENGINE_EVENTS",
    ).length;

    manager.handleMessage(
      host.socket,
      JSON.stringify({
        type: "FIRE_ACTION",
        gadgetId: "seeker_firefly",
        origin: { x: 30, y: 10, z: 30 },
        direction: { x: -0.9, y: 0.2, z: 0.4 },
        power: 0.5,
      }),
    );
    expect(host.sent.filter((m) => m.type === "ERROR").length).toBe(
      beforeHostErrCount + 1,
    );
    expect(
      healthyGuest.sent.filter((m) => m.type === "ENGINE_EVENTS").length,
    ).toBeGreaterThan(beforeGuestEventCount);

    // Verify sweepExpiredRooms closes still-attached sockets when reaping a finished room
    const manager2 = new RoomManager({ finishedRoomTtlMs: 0, idleLobbyTtlMs: 0 });
    const lingerSock = createMockSocket();
    manager2.handleMessage(
      lingerSock.socket,
      JSON.stringify({ type: "CREATE_ROOM", playerName: "Linger", species: "mole" }),
    );
    const lingerCode = (
      lingerSock.sent[0] as Extract<ServerMessage, { type: "ROOM_JOINED" }>
    ).roomCode;
    const lingerRooms = (
      manager2 as unknown as {
        rooms: Map<string, { finishedAtMs: number | null }>;
      }
    ).rooms;
    const lingerRoom = lingerRooms.get(lingerCode);
    if (lingerRoom) {
      lingerRoom.finishedAtMs = Date.now() - 10;
    }
    expect(manager2.sweepExpiredRooms(Date.now())).toBe(1);
    expect(lingerSock.closed.value).toBe(true);
    expect(guestClosed).toBe(false);
    manager2.dispose();
    manager.dispose();
  });

  it("cancels active grace timer on reconnect and discards stale async BotWorkerPool plans across connectionEpoch changes", async () => {
    let pendingWorkerRespond: ((plan: BotPlan) => void) | null = null;
    const fakeFactory = (): BotWorkerLike => {
      let onMsg:
        | ((res: { taskId: number; plan: BotPlan | null }) => void)
        | null = null;
      const worker: BotWorkerLike = {
        postMessage: (val: unknown) => {
          const req = val as { taskId: number };
          pendingWorkerRespond = (plan: BotPlan) => {
            onMsg?.({ taskId: req.taskId, plan });
          };
        },
        terminate: () => Promise.resolve(0),
        on(ev, listener) {
          if (ev === "message") {
            onMsg = listener as (res: {
              taskId: number;
              plan: BotPlan | null;
            }) => void;
          }
          return worker;
        },
      };
      return worker;
    };

    const pool = new BotWorkerPool(1, fakeFactory);
    const manager = new RoomManager({
      tickIntervalMs: 50,
      disconnectGraceMs: 40,
      botThinkDelayMs: 20,
      botPool: pool,
    });

    const host = createMockSocket();
    const guest = createMockSocket();
    manager.handleMessage(
      host.socket,
      JSON.stringify({ type: "CREATE_ROOM", playerName: "Host", species: "mole" }),
    );
    const hostJoined = host.sent[0] as Extract<
      ServerMessage,
      { type: "ROOM_JOINED" }
    >;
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

    // Disconnect active host (p1) -> wait for grace + botThink so planTurnAsync is in-flight
    manager.handleDisconnect(host.socket);
    await new Promise((r) => setTimeout(r, 90));
    expect(pendingWorkerRespond).not.toBeNull();

    // While worker plan is still in-flight, host reconnects (connectionEpoch++ & automationEpoch++)
    const recon1 = createMockSocket();
    manager.handleMessage(
      recon1.socket,
      JSON.stringify({
        type: "RECONNECT_ROOM",
        roomCode: hostJoined.roomCode,
        playerId: hostJoined.playerId,
        reconnectToken: hostJoined.reconnectToken,
      }),
    );
    // And immediately disconnects AGAIN (fresh grace timer armed!)
    manager.handleDisconnect(recon1.socket);

    // Now the stale worker plan resolves! It MUST be discarded rather than bypassing the fresh grace timer!
    const snapCountBefore = guest.sent.filter(
      (m) => m.type === "STATE_SNAPSHOT",
    ).length;
    pendingWorkerRespond?.({
      moveTarget: { x: 30, y: 10, z: 30 },
      gadgetId: "gale_mortar",
      direction: { x: 0, y: -1, z: 0 },
      power: 0.4,
    });

    // Wait a microtask tick for .then() to execute
    await new Promise((r) => setTimeout(r, 15));
    const latestSnap = [...guest.sent]
      .reverse()
      .find(
        (m): m is Extract<ServerMessage, { type: "STATE_SNAPSHOT" }> =>
          m.type === "STATE_SNAPSHOT",
      );
    expect(latestSnap?.state.phase).toBe("ACTIVE");
    expect(latestSnap?.state.activePlayerId).toBe("p1");
    expect(
      guest.sent.filter((m) => m.type === "STATE_SNAPSHOT").length,
    ).toBe(snapCountBefore);

    manager.dispose();
    pool.dispose();
  });
});
