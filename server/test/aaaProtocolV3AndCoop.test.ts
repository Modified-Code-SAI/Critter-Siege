import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  BOSS_COOP_MAX_HP,
  PROTOCOL_VERSION,
  SdfWorld,
  type ClientMessage,
  type CritterState,
  type MatchEngine,
  type PublicRoomSummary,
  type ServerMessage,
} from "@critter/shared";
import {
  RoomManager,
  startServer,
  type ClientSocketLike,
  type RunningServer,
} from "../src/index.js";
import {
  syncCachedWorkerWorld,
  type CachedWorkerWorldState,
} from "../src/botWorkerPool.js";

class MockSocket implements ClientSocketLike {
  public readyState = 1;
  public readonly messages: ServerMessage[] = [];
  public closed = false;

  public send(data: string): void {
    this.messages.push(JSON.parse(data) as ServerMessage);
  }

  public close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  public lastOf<T extends ServerMessage["type"]>(
    type: T,
  ): Extract<ServerMessage, { type: T }> | undefined {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m && m.type === type) {
        return m as Extract<ServerMessage, { type: T }>;
      }
    }
    return undefined;
  }

  public allOf<T extends ServerMessage["type"]>(
    type: T,
  ): Array<Extract<ServerMessage, { type: T }>> {
    return this.messages.filter((m) => m.type === type) as Array<
      Extract<ServerMessage, { type: T }>
    >;
  }
}

class LiveWsClient {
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

  public static connect(port: number): Promise<LiveWsClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      ws.once("open", () => resolve(new LiveWsClient(ws)));
      ws.once("error", reject);
    });
  }

  public send(msg: ClientMessage): void {
    this.ws.send(JSON.stringify(msg));
  }

  public waitFor<T extends ServerMessage>(
    predicate: (msg: ServerMessage) => msg is T,
    timeoutMs = 8_000,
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

function getRoomEngine(manager: RoomManager, roomCode: string): MatchEngine | null {
  const rooms = (
    manager as unknown as {
      rooms: Map<string, { engine: MatchEngine | null }>;
    }
  ).rooms;
  return rooms.get(roomCode)?.engine ?? null;
}

function clearTeamBEnemies(engine: MatchEngine): void {
  const critters = (engine as unknown as { critters: CritterState[] }).critters;
  for (const c of critters) {
    if (c.team === "B") {
      c.alive = false;
      c.hp = 0;
    } else {
      c.hp = Math.min(c.hp, 65);
    }
  }
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 4_000,
  pollMs = 20,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return true;
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  return predicate();
}

describe("AAA Protocol v3, 2p Co-op Gauntlet, Boss Turn Automation, Quick-Match & Host Transfer", () => {
  const managers: RoomManager[] = [];
  const servers: RunningServer[] = [];
  const liveClients: LiveWsClient[] = [];

  afterEach(async () => {
    while (liveClients.length > 0) {
      await liveClients.pop()?.close();
    }
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
    while (managers.length > 0) {
      managers.pop()?.dispose();
    }
  });

  it("runs 2p Co-op Gauntlet (2-human Team A cap), progresses Stage 1 -> Stage 4 via GAUNTLET_ADVANCE with carryover, and broadcasts Stage 4 Boss telegraphs", async () => {
    const manager = new RoomManager({
      tickIntervalMs: 30,
      botThinkDelayMs: 25,
      botAimDelayMs: 0,
      bossTurnDelayMs: 40,
    });
    managers.push(manager);

    const p1 = new MockSocket();
    const p2 = new MockSocket();
    const p3 = new MockSocket();
    const spec = new MockSocket();

    // 1. Host creates 2p Co-op Gauntlet room
    manager.handleMessage(
      p1,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "CaptainMole",
        species: "mole",
        mode: "gauntlet",
        isPublic: true,
        botCount: 1,
        startingLoadout: ["gale_mortar"],
      }),
    );
    const p1Join = p1.lastOf("ROOM_JOINED");
    expect(p1Join).toBeDefined();
    if (!p1Join) return;
    const roomCode = p1Join.roomCode;
    expect(p1Join.lobby.mode).toBe("gauntlet");
    expect(p1Join.lobby.theme).toBe("emerald_spire");
    // Solo hero + optional AI partner both on Team A
    expect(p1Join.lobby.players.every((p) => p.team === "A")).toBe(true);
    expect(manager.listPublicRooms("gauntlet")[0]?.maxPlayers).toBe(2);

    // 2. Second hero joins -> placed on Team A, botCount auto-clamped to 0
    manager.handleMessage(
      p2,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode,
        playerName: "ShieldBadger",
        species: "badger",
      }),
    );
    const p2Join = p2.lastOf("ROOM_JOINED");
    expect(p2Join).toBeDefined();
    expect(p2Join?.lobby.botCount).toBe(0);
    expect(p2Join?.lobby.players).toHaveLength(2);
    expect(p2Join?.lobby.players.every((p) => p.team === "A")).toBe(true);

    // 3. Third human rejected with ROOM_FULL (2-human cap in Gauntlet)
    manager.handleMessage(
      p3,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode,
        playerName: "ExtraRat",
        species: "norway_rat",
      }),
    );
    expect(p3.lastOf("ERROR")?.code).toBe("ROOM_FULL");

    // 4. Spectator joins
    manager.handleMessage(
      spec,
      JSON.stringify({
        type: "JOIN_SPECTATOR",
        roomCode,
        playerName: "GuildWatcher",
      }),
    );
    expect(spec.lastOf("SPECTATOR_JOINED")?.roomCode).toBe(roomCode);

    // 5. Ready up and start Stage 1
    manager.handleMessage(p1, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(p2, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(p1, JSON.stringify({ type: "START_MATCH" }));

    const s1 = p1.lastOf("STATE_SNAPSHOT")?.state;
    expect(s1).toBeDefined();
    if (!s1) return;
    expect(s1.mode).toBe("gauntlet");
    expect(s1.theme).toBe("emerald_spire");
    expect(s1.gauntlet?.stageIndex).toBe(1);
    expect(s1.boss).toBeNull();
    expect(s1.critters.filter((c) => c.team === "A")).toHaveLength(2);
    expect(s1.critters.filter((c) => c.team === "B").length).toBeGreaterThanOrEqual(2);

    // Buy spore_burst on Stage 1 to verify Armory loadout + coin carryover across stages
    manager.handleMessage(
      p1,
      JSON.stringify({ type: "BUY_ABILITY", gadgetId: "spore_burst" }),
    );
    expect(
      p1
        .allOf("ENGINE_EVENTS")
        .some((m) =>
          m.events.some(
            (e) => e.type === "ABILITY_PURCHASED" && e.gadgetId === "spore_burst",
          ),
        ),
    ).toBe(true);
    const coinsAfterBuy = p1
      .lastOf("STATE_SNAPSHOT")
      ?.state.critters.find((c) => c.id === "p1")?.coins;
    expect(coinsAfterBuy).toBeDefined();

    // GAUNTLET_ADVANCE rejected before Stage 1 is cleared & rejected for non-host
    manager.handleMessage(p2, JSON.stringify({ type: "GAUNTLET_ADVANCE" }));
    expect(p2.lastOf("ERROR")?.code).toBe("NOT_HOST");
    manager.handleMessage(p1, JSON.stringify({ type: "GAUNTLET_ADVANCE" }));
    expect(p1.lastOf("ERROR")?.code).toBe("STAGE_NOT_CLEARED");

    const engine = getRoomEngine(manager, roomCode);
    expect(engine).not.toBeNull();
    if (!engine) return;

    // 6. Progress Stage 1 -> Stage 2 -> Stage 3 -> Stage 4 via GAUNTLET_ADVANCE
    const expectedThemes = ["canyon_arch", "twin_pillars", "mountain_spine"] as const;
    for (let idx = 0; idx < expectedThemes.length; idx++) {
      clearTeamBEnemies(engine);
      manager.handleMessage(p1, JSON.stringify({ type: "GAUNTLET_ADVANCE" }));
      const nextSnap = p1.lastOf("STATE_SNAPSHOT")?.state;
      expect(nextSnap?.gauntlet?.stageIndex).toBe(idx + 2);
      expect(nextSnap?.theme).toBe(expectedThemes[idx]);
      const p1Hero = nextSnap?.critters.find((c) => c.id === "p1");
      const p2Hero = nextSnap?.critters.find((c) => c.id === "p2");
      expect(p1Hero?.hp).toBe(150);
      expect(p2Hero?.hp).toBe(150);
      expect(p1Hero?.loadout).toContain("spore_burst");
      expect(p1Hero?.coins).toBe(coinsAfterBuy);
    }

    // 7. On Stage 4, Ironback Boss spawns with Co-op HP (640) and server runs Boss turn opening telegraph!
    const s4 = p1.lastOf("STATE_SNAPSHOT")?.state;
    expect(s4?.boss).not.toBeNull();
    expect(s4?.boss?.maxHp).toBe(BOSS_COOP_MAX_HP);
    expect(s4?.boss?.phase).toBe(1);

    // Further GAUNTLET_ADVANCE on Stage 4 rejected with GAUNTLET_COMPLETE
    manager.handleMessage(p1, JSON.stringify({ type: "GAUNTLET_ADVANCE" }));
    expect(p1.lastOf("ERROR")?.code).toBe("GAUNTLET_COMPLETE");

    // Wait for server bossTurnDelayMs -> BOSS_TELEGRAPH_UPDATED broadcast to p1, p2, and spectator!
    const gotBossTelegraph = await waitUntil(
      () =>
        p1
          .allOf("ENGINE_EVENTS")
          .some((m) => m.events.some((e) => e.type === "BOSS_TELEGRAPH_UPDATED")) &&
        p2
          .allOf("ENGINE_EVENTS")
          .some((m) => m.events.some((e) => e.type === "BOSS_TELEGRAPH_UPDATED")) &&
        spec
          .allOf("ENGINE_EVENTS")
          .some((m) => m.events.some((e) => e.type === "BOSS_TELEGRAPH_UPDATED")),
      3_000,
    );
    expect(gotBossTelegraph).toBe(true);
    const afterBossSnap = p1.lastOf("STATE_SNAPSHOT")?.state;
    expect(afterBossSnap?.boss?.telegraphs.length).toBeGreaterThanOrEqual(1);

    // Also verify BotWorkerPool caches Gauntlet Stage 4 world with stage-adjusted seed
    const workerCache: CachedWorkerWorldState = {
      worldKey: null,
      world: null,
      appliedCarveCount: 0,
      entries: new Map(),
    };
    expect(afterBossSnap).toBeDefined();
    if (afterBossSnap) {
      const cachedWorld = syncCachedWorkerWorld(workerCache, afterBossSnap);
      const expectedWorld = new SdfWorld(
        afterBossSnap.seed + 4 * 7919,
        afterBossSnap.theme,
        afterBossSnap.mapScale,
      );
      expect(cachedWorld.sample(cachedWorld.centerX, 10, cachedWorld.centerZ)).toBe(
        expectedWorld.sample(expectedWorld.centerX, 10, expectedWorld.centerZ),
      );
    }
  });

  it("authoritatively validates RETREAT_BRACE, broadcasts CRITTER_BRACED, and lets bots execute brace during RETREAT", async () => {
    const manager = new RoomManager({
      tickIntervalMs: 30,
      botThinkDelayMs: 25,
      botAimDelayMs: 0,
    });
    managers.push(manager);

    const p1 = new MockSocket();
    const p2 = new MockSocket();

    manager.handleMessage(
      p1,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "HostMole",
        species: "mole",
        botCount: 0,
      }),
    );
    const roomCode = p1.lastOf("ROOM_JOINED")?.roomCode ?? "";
    manager.handleMessage(
      p2,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode,
        playerName: "GuestBadger",
        species: "badger",
      }),
    );
    manager.handleMessage(p1, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(p2, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(p1, JSON.stringify({ type: "START_MATCH" }));

    const initSnap = p1.lastOf("STATE_SNAPSHOT")?.state;
    expect(initSnap).toBeDefined();
    if (!initSnap) return;

    const activeId = initSnap.activePlayerId ?? "p1";
    const activeSock = activeId === "p1" ? p1 : p2;
    const inactiveSock = activeId === "p1" ? p2 : p1;

    // Rejected outside RETREAT phase
    manager.handleMessage(activeSock, JSON.stringify({ type: "RETREAT_BRACE" }));
    expect(activeSock.lastOf("ERROR")?.code).toBe("NOT_RETREAT_PHASE");

    // Fire shot and wait for RETREAT phase
    manager.handleMessage(
      activeSock,
      JSON.stringify({
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: { x: 25, y: 10, z: 25 },
        direction: { x: 0.7, y: 0.7, z: 0 },
        power: 0.35,
      }),
    );

    const reachedRetreat = await waitUntil(
      () => activeSock.lastOf("STATE_SNAPSHOT")?.state.phase === "RETREAT",
      4_000,
    );
    expect(reachedRetreat).toBe(true);

    // Non-active player rejected during RETREAT
    manager.handleMessage(inactiveSock, JSON.stringify({ type: "RETREAT_BRACE" }));
    expect(inactiveSock.lastOf("ERROR")?.code).toBe("NOT_RETREAT_PHASE");

    // Active player activates RETREAT_BRACE -> emits CRITTER_BRACED & sets braced: true
    p1.messages.length = 0;
    p2.messages.length = 0;
    manager.handleMessage(activeSock, JSON.stringify({ type: "RETREAT_BRACE" }));

    const sawBraceEv = p2
      .allOf("ENGINE_EVENTS")
      .some((m) =>
        m.events.some((e) => e.type === "CRITTER_BRACED" && e.playerId === activeId),
      );
    expect(sawBraceEv).toBe(true);

    const afterBraceSnap = p2.lastOf("STATE_SNAPSHOT")?.state;
    expect(afterBraceSnap?.phase).toBe("ACTIVE");
    expect(afterBraceSnap?.activePlayerId).not.toBe(activeId);
    expect(afterBraceSnap?.critters.find((c) => c.id === activeId)?.braced).toBe(
      true,
    );

    // Verify bot Retreat Brace execution cleanly triggers CRITTER_BRACED when critically wounded with 0 stamina
    const botMgr = new RoomManager({
      tickIntervalMs: 30,
      botThinkDelayMs: 25,
      botAimDelayMs: 0,
    });
    managers.push(botMgr);
    const humanSock = new MockSocket();
    botMgr.handleMessage(
      humanSock,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "SoloHuman",
        species: "mole",
        botCount: 1,
        botDifficulty: "tactical",
      }),
    );
    const botRoomCode = humanSock.lastOf("ROOM_JOINED")?.roomCode ?? "";
    botMgr.handleMessage(humanSock, JSON.stringify({ type: "SET_READY", ready: true }));
    botMgr.handleMessage(humanSock, JSON.stringify({ type: "START_MATCH" }));

    const botEngine = getRoomEngine(botMgr, botRoomCode);
    expect(botEngine).not.toBeNull();
    if (botEngine) {
      // Force bot-1 into critically wounded RETREAT with 0 moveStamina and ffaCursor -> p1 next
      const internal = botEngine as unknown as {
        phase: string;
        activePlayerId: string | null;
        ffaCursor: number;
        critters: CritterState[];
      };
      const botIdx = internal.critters.findIndex((c) => c.id === "bot-1");
      const botCritter = internal.critters[botIdx];
      expect(botCritter).toBeDefined();
      if (botCritter) {
        botCritter.hp = 40;
        botCritter.moveStamina = 0;
        internal.phase = "RETREAT";
        internal.activePlayerId = "bot-1";
        internal.ffaCursor = botIdx;
      }
      humanSock.messages.length = 0;
      const syncAuto = (
        botMgr as unknown as {
          rooms: Map<string, unknown>;
          syncAutomation: (room: unknown) => void;
        }
      );
      syncAuto.syncAutomation(syncAuto.rooms.get(botRoomCode));

      const botBraced = await waitUntil(
        () =>
          humanSock
            .allOf("ENGINE_EVENTS")
            .some((m) =>
              m.events.some((e) => e.type === "CRITTER_BRACED" && e.playerId === "bot-1"),
            ),
        2_000,
      );
      expect(botBraced).toBe(true);
      expect(humanSock.lastOf("STATE_SNAPSHOT")?.state.activePlayerId).toBe("p1");
      expect(
        humanSock
          .lastOf("STATE_SNAPSHOT")
          ?.state.critters.find((c) => c.id === "bot-1")?.braced,
      ).toBe(true);
    }
  });

  it("handles QUICK_MATCH auto-creation & joining best open public room plus GET /api/rooms?mode= filtering and /health v3", async () => {
    const server = await startServer(0, {
      host: "127.0.0.1",
      tickIntervalMs: 40,
      botThinkDelayMs: 30,
    });
    servers.push(server);

    const baseUrl = `http://127.0.0.1:${server.port}`;

    // Verify /health reports Protocol v3
    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("x-protocol-version")).toBe(String(PROTOCOL_VERSION));
    expect(await healthRes.json()).toEqual({
      ok: true,
      title: "Critter Siege",
      protocolVersion: PROTOCOL_VERSION,
    });

    // 1. QUICK_MATCH ffa when none exists -> auto-creates public ffa room with botCount: 1
    const c1 = await LiveWsClient.connect(server.port);
    liveClients.push(c1);
    c1.send({ type: "QUICK_MATCH", name: "FfaOne", species: "mole", mode: "ffa" });
    const c1Joined = await c1.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );
    expect(c1Joined.lobby.isPublic).toBe(true);
    expect(c1Joined.lobby.mode).toBe("ffa");
    expect(c1Joined.lobby.botCount).toBe(1);

    // 2. QUICK_MATCH gauntlet when none exists -> auto-creates public gauntlet room with botCount: 0
    const g1 = await LiveWsClient.connect(server.port);
    liveClients.push(g1);
    g1.send({
      type: "QUICK_MATCH",
      name: "GauntletOne",
      species: "badger",
      mode: "gauntlet",
    });
    const g1Joined = await g1.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );
    expect(g1Joined.lobby.isPublic).toBe(true);
    expect(g1Joined.lobby.mode).toBe("gauntlet");
    expect(g1Joined.lobby.botCount).toBe(0);

    // 3. QUICK_MATCH 2v2 -> auto-creates public 2v2 room with botCount: 1
    const t1 = await LiveWsClient.connect(server.port);
    liveClients.push(t1);
    t1.send({ type: "QUICK_MATCH", name: "TeamOne", species: "hedgehog", mode: "2v2" });
    const t1Joined = await t1.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );
    expect(t1Joined.lobby.mode).toBe("2v2");
    expect(t1Joined.lobby.botCount).toBe(1);

    // 4. Verify GET /api/rooms?mode=ffa|2v2|gauntlet filters cleanly
    const fetchMode = async (mode?: string): Promise<PublicRoomSummary[]> => {
      const url = mode ? `${baseUrl}/api/rooms?mode=${mode}` : `${baseUrl}/api/rooms`;
      const res = await fetch(url);
      expect(res.status).toBe(200);
      const data = (await res.json()) as { ok: boolean; rooms: PublicRoomSummary[] };
      expect(data.ok).toBe(true);
      return data.rooms;
    };

    expect(await fetchMode()).toHaveLength(3);
    const ffaRooms = await fetchMode("ffa");
    expect(ffaRooms.map((r) => r.roomCode)).toEqual([c1Joined.roomCode]);
    const twoVTwoRooms = await fetchMode("2v2");
    expect(twoVTwoRooms.map((r) => r.roomCode)).toEqual([t1Joined.roomCode]);
    const gauntletRooms = await fetchMode("gauntlet");
    expect(gauntletRooms.map((r) => r.roomCode)).toEqual([g1Joined.roomCode]);
    expect(gauntletRooms[0]?.maxPlayers).toBe(2);

    // 5. Second player QUICK_MATCH gauntlet joins g1's open public room (both on Team A)
    const g2 = await LiveWsClient.connect(server.port);
    liveClients.push(g2);
    g2.send({
      type: "QUICK_MATCH",
      name: "GauntletTwo",
      species: "glider_squirrel",
      mode: "gauntlet",
    });
    const g2Joined = await g2.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );
    expect(g2Joined.roomCode).toBe(g1Joined.roomCode);
    expect(g2Joined.lobby.players).toHaveLength(2);
    expect(g2Joined.lobby.players.every((p) => p.team === "A")).toBe(true);

    // 6. Third player QUICK_MATCH gauntlet sees g1/g2 room is full (2/2) -> auto-creates a new room!
    const g3 = await LiveWsClient.connect(server.port);
    liveClients.push(g3);
    g3.send({
      type: "QUICK_MATCH",
      name: "GauntletThree",
      species: "armadillo",
      mode: "gauntlet",
    });
    const g3Joined = await g3.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );
    expect(g3Joined.roomCode).not.toBe(g1Joined.roomCode);
    expect(g3Joined.lobby.mode).toBe("gauntlet");
    expect(g3Joined.lobby.botCount).toBe(0);
  });

  it("broadcasts HOST_TRANSFERRED automatically on lobby disconnect, mid-match grace expiry, and clean LEAVE_ROOM", async () => {
    const manager = new RoomManager({
      tickIntervalMs: 30,
      disconnectGraceMs: 50,
      botThinkDelayMs: 25,
      botAimDelayMs: 0,
    });
    managers.push(manager);

    // 1. Lobby host disconnect immediately transfers to earliest connected human & notifies spectator
    const p1 = new MockSocket();
    const p2 = new MockSocket();
    const p3 = new MockSocket();
    const spec = new MockSocket();

    manager.handleMessage(
      p1,
      JSON.stringify({ type: "CREATE_ROOM", playerName: "HostAlpha", species: "mole" }),
    );
    const roomCode = p1.lastOf("ROOM_JOINED")?.roomCode ?? "";
    manager.handleMessage(
      p2,
      JSON.stringify({ type: "JOIN_ROOM", roomCode, playerName: "BetaNext", species: "badger" }),
    );
    manager.handleMessage(
      p3,
      JSON.stringify({ type: "JOIN_ROOM", roomCode, playerName: "GammaThird", species: "hedgehog" }),
    );
    manager.handleMessage(
      spec,
      JSON.stringify({ type: "JOIN_SPECTATOR", roomCode, playerName: "SpecOne" }),
    );

    manager.handleDisconnect(p1);
    const lobbyTransferP2 = p2.lastOf("HOST_TRANSFERRED");
    const lobbyTransferSpec = spec.lastOf("HOST_TRANSFERRED");
    expect(lobbyTransferP2).toBeDefined();
    expect(lobbyTransferP2?.newHostId).toBe("p2");
    expect(lobbyTransferP2?.newHostName).toBe("BetaNext");
    expect(lobbyTransferP2?.lobby.hostId).toBe("p2");
    expect(lobbyTransferSpec?.newHostId).toBe("p2");
    expect(p3.lastOf("HOST_TRANSFERRED")?.newHostId).toBe("p2");

    // 2. Start match with p2 (new host) and p3; drop p2 mid-match -> after grace expiry, p3 becomes host!
    manager.handleMessage(p2, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(p3, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(p2, JSON.stringify({ type: "START_MATCH" }));
    expect(p3.lastOf("STATE_SNAPSHOT")?.state.phase).toBe("ACTIVE");

    p3.messages.length = 0;
    spec.messages.length = 0;
    manager.handleDisconnect(p2);

    // Immediately after mid-match socket drop (before grace timeout), host has not transferred yet
    expect(p3.lastOf("HOST_TRANSFERRED")).toBeUndefined();

    // After disconnectGraceMs expires -> HOST_TRANSFERRED broadcast to p3 & spectator!
    const transferredMidMatch = await waitUntil(
      () => p3.lastOf("HOST_TRANSFERRED")?.newHostId === "p3",
      1_500,
    );
    expect(transferredMidMatch).toBe(true);
    expect(p3.lastOf("HOST_TRANSFERRED")?.newHostName).toBe("GammaThird");
    expect(spec.lastOf("HOST_TRANSFERRED")?.newHostId).toBe("p3");

    // 3. Clean LEAVE_ROOM mid-match transfers host immediately without waiting for grace timeout
    const mgr2 = new RoomManager({ disconnectGraceMs: 5_000, tickIntervalMs: 40 });
    managers.push(mgr2);
    const h1 = new MockSocket();
    const h2 = new MockSocket();
    mgr2.handleMessage(
      h1,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "CleanHost",
        species: "mole",
        mode: "gauntlet",
      }),
    );
    const code2 = h1.lastOf("ROOM_JOINED")?.roomCode ?? "";
    mgr2.handleMessage(
      h2,
      JSON.stringify({ type: "JOIN_ROOM", roomCode: code2, playerName: "CoopPartner", species: "badger" }),
    );
    mgr2.handleMessage(h1, JSON.stringify({ type: "SET_READY", ready: true }));
    mgr2.handleMessage(h2, JSON.stringify({ type: "SET_READY", ready: true }));
    mgr2.handleMessage(h1, JSON.stringify({ type: "START_MATCH" }));

    mgr2.handleMessage(h1, JSON.stringify({ type: "LEAVE_ROOM" }));
    const immediateTransfer = h2.lastOf("HOST_TRANSFERRED");
    expect(immediateTransfer?.newHostId).toBe("p2");
    expect(immediateTransfer?.newHostName).toBe("CoopPartner");

    // New host h2 now has full host authority to trigger GAUNTLET_ADVANCE after clearing Stage 1!
    const eng2 = getRoomEngine(mgr2, code2);
    expect(eng2).not.toBeNull();
    if (eng2) {
      clearTeamBEnemies(eng2);
      mgr2.handleMessage(h2, JSON.stringify({ type: "GAUNTLET_ADVANCE" }));
      expect(h2.lastOf("STATE_SNAPSHOT")?.state.gauntlet?.stageIndex).toBe(2);
    }
  });

  it("backfills disconnected human turns mid-match and lets reconnectToken reclaim seat across Gauntlet stage transitions", async () => {
    const manager = new RoomManager({
      tickIntervalMs: 30,
      disconnectGraceMs: 40,
      botThinkDelayMs: 25,
      botAimDelayMs: 0,
    });
    managers.push(manager);

    const p1 = new MockSocket();
    const p2 = new MockSocket();

    manager.handleMessage(
      p1,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "HostHero",
        species: "mole",
        mode: "gauntlet",
      }),
    );
    const p1Join = p1.lastOf("ROOM_JOINED");
    expect(p1Join).toBeDefined();
    if (!p1Join) return;
    const roomCode = p1Join.roomCode;

    manager.handleMessage(
      p2,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode,
        playerName: "DropHero",
        species: "badger",
      }),
    );
    const p2Join = p2.lastOf("ROOM_JOINED");
    expect(p2Join).toBeDefined();
    if (!p2Join) return;
    const savedToken = p2Join.reconnectToken;

    manager.handleMessage(p1, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(p2, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(p1, JSON.stringify({ type: "START_MATCH" }));

    const engine = getRoomEngine(manager, roomCode);
    expect(engine).not.toBeNull();
    if (!engine) return;

    // Make p2 the active critter and disconnect p2 -> adaptive bot backfill must take p2's turn without stalling!
    (engine as unknown as { activePlayerId: string | null }).activePlayerId = "p2";
    p1.messages.length = 0;
    manager.handleDisconnect(p2);

    const botBackfillFired = await waitUntil(
      () =>
        p1
          .allOf("ENGINE_EVENTS")
          .some((m) =>
            m.events.some(
              (e) =>
                (e.type === "SHOT_RESOLVED" && e.shooterId === "p2") ||
                (e.type === "SPECIES_SKILL_USED" && e.playerId === "p2"),
            ),
          ),
      3_000,
    );
    expect(botBackfillFired).toBe(true);

    // While p2 is STILL disconnected, clear Stage 1 and host advances to Stage 2 (canyon_arch)
    clearTeamBEnemies(engine);
    manager.handleMessage(p1, JSON.stringify({ type: "GAUNTLET_ADVANCE" }));
    const stage2Snap = p1.lastOf("STATE_SNAPSHOT")?.state;
    expect(stage2Snap?.gauntlet?.stageIndex).toBe(2);
    expect(stage2Snap?.theme).toBe("canyon_arch");
    expect(stage2Snap?.critters.find((c) => c.id === "p2")?.connected).toBe(false);

    // Now p2 reconnects with their original Stage-1 reconnectToken -> cleanly reclaims p2 seat on Stage 2!
    const p2Recon = new MockSocket();
    manager.handleMessage(
      p2Recon,
      JSON.stringify({
        type: "RECONNECT_ROOM",
        roomCode,
        playerId: "p2",
        reconnectToken: savedToken,
      }),
    );

    const reconJoined = p2Recon.lastOf("ROOM_JOINED");
    expect(reconJoined).toBeDefined();
    expect(reconJoined?.playerId).toBe("p2");
    expect(reconJoined?.reconnectToken).not.toBe(savedToken);

    const reconSnap = p2Recon.lastOf("STATE_SNAPSHOT")?.state;
    expect(reconSnap?.gauntlet?.stageIndex).toBe(2);
    expect(reconSnap?.theme).toBe("canyon_arch");
    const reclaimedP2 = reconSnap?.critters.find((c) => c.id === "p2");
    expect(reclaimedP2?.connected).toBe(true);
    expect(reclaimedP2?.hp).toBe(150);
    expect(reclaimedP2?.alive).toBe(true);
  });
});
