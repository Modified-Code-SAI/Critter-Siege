import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type {
  ClientMessage,
  PublicRoomSummary,
  ServerMessage,
} from "@critter/shared";
import {
  WS_CLOSE_KICKED,
  startServer,
  type RunningServer,
} from "../src/index.js";

class TestWsClient {
  public readonly ws: WebSocket;
  public readonly messages: ServerMessage[] = [];
  public closeCode: number | null = null;
  private waiters: Array<{
    predicate: (msg: ServerMessage) => boolean;
    resolve: (msg: ServerMessage) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on("close", (code) => {
      this.closeCode = code;
    });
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

  public static connect(port: number): Promise<TestWsClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      ws.once("open", () => resolve(new TestWsClient(ws)));
      ws.once("error", reject);
    });
  }

  public send(msg: ClientMessage): void {
    this.ws.send(JSON.stringify(msg));
  }

  public waitFor<T extends ServerMessage>(
    predicate: (msg: ServerMessage) => msg is T,
    timeoutMs?: number,
    fromIndex?: number,
  ): Promise<T>;
  public waitFor(
    predicate: (msg: ServerMessage) => boolean,
    timeoutMs?: number,
    fromIndex?: number,
  ): Promise<ServerMessage>;
  public waitFor(
    predicate: (msg: ServerMessage) => boolean,
    timeoutMs = 8000,
    fromIndex = 0,
  ): Promise<ServerMessage> {
    for (let i = fromIndex; i < this.messages.length; i++) {
      const existing = this.messages[i];
      if (existing && predicate(existing)) {
        return Promise.resolve(existing);
      }
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new Error(`Timed out waiting for ServerMessage after ${timeoutMs}ms`));
      }, timeoutMs);
      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  public waitForClose(timeoutMs = 5000): Promise<number> {
    if (this.closeCode !== null) {
      return Promise.resolve(this.closeCode);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Timed out waiting for WebSocket close")),
        timeoutMs,
      );
      this.ws.once("close", (code) => {
        clearTimeout(timer);
        resolve(code);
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

describe("Milestone 3: Public Room Browser, Quick-Play, Ready-Check, Host Controls, Spectators & Social", () => {
  let server: RunningServer | null = null;
  const openClients: TestWsClient[] = [];

  async function trackClient(port: number): Promise<TestWsClient> {
    const client = await TestWsClient.connect(port);
    openClients.push(client);
    return client;
  }

  afterEach(async () => {
    while (openClients.length > 0) {
      const c = openClients.pop();
      if (c) {
        await c.close();
      }
    }
    if (server) {
      await server.close();
      server = null;
    }
  });

  it("lists only public rooms via GET /api/rooms (with CORS) and WS LIST_PUBLIC_ROOMS, and Quick-Play auto-joins open public rooms", async () => {
    server = await startServer(0, {
      tickIntervalMs: 40,
      botThinkDelayMs: 50,
    });

    const privateHost = await trackClient(server.port);
    privateHost.send({
      type: "CREATE_ROOM",
      playerName: "SecretHost",
      species: "mole",
      isPublic: false,
    });
    const privJoined = await privateHost.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );
    expect(privJoined.lobby.isPublic).toBe(false);

    // Quick-Play player 1 finds no public 2v2 room -> creates a new public 2v2 room
    const qp1 = await trackClient(server.port);
    qp1.send({
      type: "QUICK_PLAY",
      playerName: "QuickOne",
      species: "badger",
      mode: "2v2",
    });
    const qp1Joined = await qp1.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );
    expect(qp1Joined.lobby.isPublic).toBe(true);
    expect(qp1Joined.lobby.mode).toBe("2v2");

    // Verify GET /api/rooms returns CORS headers and only the public room
    const httpRes = await fetch(`http://127.0.0.1:${server.port}/api/rooms`);
    expect(httpRes.status).toBe(200);
    expect(httpRes.headers.get("access-control-allow-origin")).toBe("*");
    const body = (await httpRes.json()) as {
      ok: boolean;
      rooms: PublicRoomSummary[];
    };
    expect(body.ok).toBe(true);
    expect(body.rooms).toHaveLength(1);
    expect(body.rooms[0]?.roomCode).toBe(qp1Joined.roomCode);
    expect(body.rooms[0]?.hostName).toBe("QuickOne");

    // WS LIST_PUBLIC_ROOMS returns the same list
    const browserClient = await trackClient(server.port);
    browserClient.send({ type: "LIST_PUBLIC_ROOMS" });
    const listMsg = await browserClient.waitFor(
      (m): m is Extract<ServerMessage, { type: "PUBLIC_ROOMS" }> =>
        m.type === "PUBLIC_ROOMS",
    );
    expect(listMsg.rooms).toHaveLength(1);
    expect(listMsg.rooms[0]?.roomCode).toBe(qp1Joined.roomCode);

    // Quick-Play player 2 requesting 2v2 auto-joins QuickOne's open public room
    const qp2 = await trackClient(server.port);
    qp2.send({
      type: "QUICK_PLAY",
      playerName: "QuickTwo",
      species: "norway_rat",
      mode: "2v2",
    });
    const qp2Joined = await qp2.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );
    expect(qp2Joined.roomCode).toBe(qp1Joined.roomCode);
    expect(qp2Joined.lobby.players).toHaveLength(2);
  });

  it("supports SET_READY, host-only KICK_PLAYER, and TRANSFER_HOST authority handoff", async () => {
    server = await startServer(0, { tickIntervalMs: 40 });

    const host = await trackClient(server.port);
    host.send({
      type: "CREATE_ROOM",
      playerName: "Alpha",
      species: "mole",
      botDifficulty: "veteran",
    });
    const hostJoin = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );
    expect(hostJoin.lobby.botDifficulty).toBe("veteran");

    const guest1 = await trackClient(server.port);
    guest1.send({
      type: "JOIN_ROOM",
      roomCode: hostJoin.roomCode,
      playerName: "Bravo",
      species: "badger",
    });
    const g1Join = await guest1.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );

    const guest2 = await trackClient(server.port);
    guest2.send({
      type: "JOIN_ROOM",
      roomCode: hostJoin.roomCode,
      playerName: "Charlie",
      species: "norway_rat",
    });
    const g2Join = await guest2.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );

    // Guest 1 toggles ready -> reflected in LOBBY_UPDATED
    const beforeReadyIdx = host.messages.length;
    guest1.send({ type: "SET_READY", ready: true });
    const readyUpdate = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "LOBBY_UPDATED" }> =>
        m.type === "LOBBY_UPDATED" &&
        m.lobby.players.some((p) => p.id === g1Join.playerId && p.ready === true),
      5000,
      beforeReadyIdx,
    );
    expect(
      readyUpdate.lobby.players.find((p) => p.id === g1Join.playerId)?.ready,
    ).toBe(true);

    // Non-host kick attempt rejected with NOT_HOST
    guest1.send({ type: "KICK_PLAYER", targetPlayerId: g2Join.playerId });
    const notHostErr = await guest1.waitFor(
      (m): m is Extract<ServerMessage, { type: "ERROR" }> =>
        m.type === "ERROR" && m.code === "NOT_HOST",
    );
    expect(notHostErr.code).toBe("NOT_HOST");

    // Host kicks guest2 -> guest2 receives KICKED error and close code 4002
    const hostBeforeKick = host.messages.length;
    host.send({ type: "KICK_PLAYER", targetPlayerId: g2Join.playerId });
    const kickedErr = await guest2.waitFor(
      (m): m is Extract<ServerMessage, { type: "ERROR" }> =>
        m.type === "ERROR" && m.code === "KICKED",
    );
    expect(kickedErr.code).toBe("KICKED");
    const closeCode = await guest2.waitForClose();
    expect(closeCode).toBe(WS_CLOSE_KICKED);

    const afterKickLobby = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "LOBBY_UPDATED" }> =>
        m.type === "LOBBY_UPDATED" &&
        !m.lobby.players.some((p) => p.id === g2Join.playerId),
      5000,
      hostBeforeKick,
    );
    expect(afterKickLobby.lobby.players).toHaveLength(2);

    // Transfer host to guest1 -> guest1 becomes host and can update botDifficulty
    const g1BeforeTransfer = guest1.messages.length;
    host.send({ type: "TRANSFER_HOST", targetPlayerId: g1Join.playerId });
    const transferLobby = await guest1.waitFor(
      (m): m is Extract<ServerMessage, { type: "LOBBY_UPDATED" }> =>
        m.type === "LOBBY_UPDATED" && m.lobby.hostId === g1Join.playerId,
      5000,
      g1BeforeTransfer,
    );
    expect(transferLobby.lobby.hostId).toBe(g1Join.playerId);

    const hostBeforeCfg = host.messages.length;
    guest1.send({
      type: "LOBBY_CONFIG",
      botDifficulty: "grandmaster",
      isPublic: true,
    });
    const cfgUpdate = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "LOBBY_UPDATED" }> =>
        m.type === "LOBBY_UPDATED" &&
        m.lobby.botDifficulty === "grandmaster" &&
        m.lobby.isPublic === true,
      5000,
      hostBeforeCfg,
    );
    expect(cfgUpdate.lobby.botDifficulty).toBe("grandmaster");
  });

  it("allows read-only live spectators to join mid-match with cumulative carveLog and rejects all spectator combat/control actions", async () => {
    server = await startServer(0, {
      tickIntervalMs: 40,
      botThinkDelayMs: 50,
    });

    const host = await trackClient(server.port);
    host.send({
      type: "CREATE_ROOM",
      playerName: "Alpha",
      species: "mole",
      botCount: 1,
      isPublic: true,
    });
    const joined = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );

    host.send({ type: "SET_READY", ready: true });
    host.send({ type: "START_MATCH" });
    const startSnap = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "STATE_SNAPSHOT" }> =>
        m.type === "STATE_SNAPSHOT",
    );

    // Fire a shot directly into solid island terrain so carveLog is guaranteed to grow on any seed
    const hostCritter = startSnap.state.critters.find(
      (c) => c.id === joined.playerId,
    );
    if (startSnap.state.activePlayerId === joined.playerId && hostCritter) {
      host.send({
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: {
          x: hostCritter.position.x,
          y: hostCritter.position.y + 0.6,
          z: hostCritter.position.z,
        },
        direction: { x: 0.15, y: -0.97, z: 0.15 },
        power: 0.25,
      });
    }
    const carvedSnap = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "STATE_SNAPSHOT" }> =>
        m.type === "STATE_SNAPSHOT" && m.state.carveLog.length > 0,
      10000,
    );
    expect(carvedSnap.state.carveLog.length).toBeGreaterThan(0);

    // Join as spectator mid-match -> immediately receives SPECTATOR_JOINED + STATE_SNAPSHOT with carveLog
    const spectator = await trackClient(server.port);
    spectator.send({
      type: "JOIN_SPECTATOR",
      roomCode: joined.roomCode,
      playerName: "Caster",
    });
    const specJoined = await spectator.waitFor(
      (m): m is Extract<ServerMessage, { type: "SPECTATOR_JOINED" }> =>
        m.type === "SPECTATOR_JOINED",
    );
    expect(specJoined.roomCode).toBe(joined.roomCode);
    expect(specJoined.state?.carveLog.length).toBeGreaterThan(0);

    const specSnap = await spectator.waitFor(
      (m): m is Extract<ServerMessage, { type: "STATE_SNAPSHOT" }> =>
        m.type === "STATE_SNAPSHOT",
    );
    expect(specSnap.state.carveLog.length).toBeGreaterThan(0);

    // Verify spectator count appears in public room listing
    const roomsRes = await fetch(`http://127.0.0.1:${server.port}/api/rooms`);
    const roomsBody = (await roomsRes.json()) as {
      ok: boolean;
      rooms: PublicRoomSummary[];
    };
    expect(roomsBody.rooms[0]?.spectatorCount).toBe(1);
    expect(roomsBody.rooms[0]?.started).toBe(true);

    // Spectator cannot fire or send emotes -> strictly rejected with READ_ONLY_SPECTATOR
    spectator.send({
      type: "FIRE_ACTION",
      gadgetId: "gale_mortar",
      origin: { x: 30, y: 10, z: 30 },
      direction: { x: 0, y: 1, z: 0 },
      power: 0.5,
    });
    const fireRejected = await spectator.waitFor(
      (m): m is Extract<ServerMessage, { type: "ERROR" }> =>
        m.type === "ERROR" && m.code === "READ_ONLY_SPECTATOR",
    );
    expect(fireRejected.code).toBe("READ_ONLY_SPECTATOR");

    const beforeEmoteErr = spectator.messages.length;
    spectator.send({ type: "SEND_EMOTE", emoteId: "nice_shot" });
    const emoteRejected = await spectator.waitFor(
      (m): m is Extract<ServerMessage, { type: "ERROR" }> =>
        m.type === "ERROR" && m.code === "READ_ONLY_SPECTATOR",
      5000,
      beforeEmoteErr,
    );
    expect(emoteRejected.code).toBe("READ_ONLY_SPECTATOR");
  });

  it("enforces emote rate limiting and delivers 2v2 TEAM_PING strictly to allies and spectators (never enemies)", async () => {
    server = await startServer(0, {
      tickIntervalMs: 40,
      socialCooldownMs: 1500,
    });

    const p1 = await trackClient(server.port);
    p1.send({
      type: "CREATE_ROOM",
      playerName: "AllyA1",
      species: "mole",
      mode: "2v2",
      isPublic: true,
    });
    const p1Join = await p1.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );

    const p2 = await trackClient(server.port);
    p2.send({
      type: "JOIN_ROOM",
      roomCode: p1Join.roomCode,
      playerName: "EnemyB1",
      species: "badger",
    });
    await p2.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );

    const p3 = await trackClient(server.port);
    p3.send({
      type: "JOIN_ROOM",
      roomCode: p1Join.roomCode,
      playerName: "AllyA2",
      species: "norway_rat",
    });
    const p3Join = await p3.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );

    // Ensure p1 & p3 are Team A and p2 is Team B
    expect(
      p3Join.lobby.players.find((p) => p.id === p1Join.playerId)?.team,
    ).toBe("A");
    expect(
      p3Join.lobby.players.find((p) => p.id === p3Join.playerId)?.team,
    ).toBe("A");
    expect(p3Join.lobby.players.find((p) => p.name === "EnemyB1")?.team).toBe(
      "B",
    );

    const spec = await trackClient(server.port);
    spec.send({
      type: "JOIN_SPECTATOR",
      roomCode: p1Join.roomCode,
      playerName: "Ref",
    });
    await spec.waitFor(
      (m): m is Extract<ServerMessage, { type: "SPECTATOR_JOINED" }> =>
        m.type === "SPECTATOR_JOINED",
    );

    // 1. SEND_EMOTE broadcasts room-wide to everyone (including enemy and spectator)
    p1.send({ type: "SEND_EMOTE", emoteId: "watch_wind" });
    const [e1, e2, e3, eSpec] = await Promise.all([
      p1.waitFor(
        (m): m is Extract<ServerMessage, { type: "EMOTE_EVENT" }> =>
          m.type === "EMOTE_EVENT",
      ),
      p2.waitFor(
        (m): m is Extract<ServerMessage, { type: "EMOTE_EVENT" }> =>
          m.type === "EMOTE_EVENT",
      ),
      p3.waitFor(
        (m): m is Extract<ServerMessage, { type: "EMOTE_EVENT" }> =>
          m.type === "EMOTE_EVENT",
      ),
      spec.waitFor(
        (m): m is Extract<ServerMessage, { type: "EMOTE_EVENT" }> =>
          m.type === "EMOTE_EVENT",
      ),
    ]);
    expect(e1.emoteId).toBe("watch_wind");
    expect(e2.emoteId).toBe("watch_wind");
    expect(e3.emoteId).toBe("watch_wind");
    expect(eSpec.emoteId).toBe("watch_wind");

    // Rapid second emote triggers SOCIAL_RATE_LIMITED
    p1.send({ type: "SEND_EMOTE", emoteId: "gg" });
    const rateErr = await p1.waitFor(
      (m): m is Extract<ServerMessage, { type: "ERROR" }> =>
        m.type === "ERROR" && m.code === "SOCIAL_RATE_LIMITED",
    );
    expect(rateErr.code).toBe("SOCIAL_RATE_LIMITED");

    // 2. TEAM_PING in 2v2 delivers to AllyA1, AllyA2, and Spectator, but NEVER to EnemyB1
    const enemyMsgCountBefore = p2.messages.length;
    p1.send({
      type: "TEAM_PING",
      position: { x: 24, y: 8, z: 31 },
      label: "Focus Badger",
    });
    const [pingA1, pingA2, pingSpec] = await Promise.all([
      p1.waitFor(
        (m): m is Extract<ServerMessage, { type: "TEAM_PING_EVENT" }> =>
          m.type === "TEAM_PING_EVENT",
      ),
      p3.waitFor(
        (m): m is Extract<ServerMessage, { type: "TEAM_PING_EVENT" }> =>
          m.type === "TEAM_PING_EVENT",
      ),
      spec.waitFor(
        (m): m is Extract<ServerMessage, { type: "TEAM_PING_EVENT" }> =>
          m.type === "TEAM_PING_EVENT",
      ),
    ]);
    expect(pingA1.label).toBe("Focus Badger");
    expect(pingA2.label).toBe("Focus Badger");
    expect(pingSpec.label).toBe("Focus Badger");

    // Trigger a separate emote from p2 as a synchronization barrier, then assert p2 never got TEAM_PING_EVENT
    p2.send({ type: "SEND_EMOTE", emoteId: "incoming" });
    await p2.waitFor(
      (m): m is Extract<ServerMessage, { type: "EMOTE_EVENT" }> =>
        m.type === "EMOTE_EVENT" && m.emoteId === "incoming",
    );
    const enemyReceivedPing = p2.messages
      .slice(enemyMsgCountBefore)
      .some((m) => m.type === "TEAM_PING_EVENT");
    expect(enemyReceivedPing).toBe(false);
  });

  it("gates START_MATCH on all connected humans (including host), resets ready on host match-setting changes, and reports INVALID_MESSAGE diagnostics", async () => {
    server = await startServer(0, {
      tickIntervalMs: 40,
      botThinkDelayMs: 60,
    });

    const host = await trackClient(server.port);
    host.send({
      type: "CREATE_ROOM",
      playerName: "ReadyHost",
      species: "mole",
      mode: "ffa",
      maxRounds: 5,
    });
    const hostJoined = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );

    const guest = await trackClient(server.port);
    guest.send({
      type: "JOIN_ROOM",
      roomCode: hostJoined.roomCode,
      playerName: "ReadyGuest",
      species: "badger",
    });
    await guest.waitFor(
      (m): m is Extract<ServerMessage, { type: "ROOM_JOINED" }> =>
        m.type === "ROOM_JOINED",
    );

    // 1. Neither player is ready -> START_MATCH rejected with PLAYERS_NOT_READY listing both
    const errIdx1 = host.messages.length;
    host.send({ type: "START_MATCH" });
    const notReadyBoth = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "ERROR" }> => m.type === "ERROR",
      5000,
      errIdx1,
    );
    expect(notReadyBoth.code).toBe("PLAYERS_NOT_READY");
    expect(notReadyBoth.message).toContain("ReadyHost");
    expect(notReadyBoth.message).toContain("ReadyGuest");

    // 2. Guest readies up, host is still unready -> START_MATCH still rejected naming host
    const readyGuestIdx = host.messages.length;
    guest.send({ type: "SET_READY", ready: true });
    await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "LOBBY_UPDATED" }> =>
        m.type === "LOBBY_UPDATED" &&
        m.lobby.players.find((p) => p.name === "ReadyGuest")?.ready === true,
      5000,
      readyGuestIdx,
    );

    const errIdx2 = host.messages.length;
    host.send({ type: "START_MATCH" });
    const notReadyHost = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "ERROR" }> => m.type === "ERROR",
      5000,
      errIdx2,
    );
    expect(notReadyHost.code).toBe("PLAYERS_NOT_READY");
    expect(notReadyHost.message).toContain("ReadyHost");
    expect(notReadyHost.message).not.toContain("ReadyGuest");

    // 3. Host readies up too, then guest changes personal species -> everyone stays ready
    const readyHostIdx = host.messages.length;
    host.send({ type: "SET_READY", ready: true });
    await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "LOBBY_UPDATED" }> =>
        m.type === "LOBBY_UPDATED" &&
        m.lobby.players.every((p) => p.ready === true),
      5000,
      readyHostIdx,
    );

    const speciesIdx = host.messages.length;
    guest.send({ type: "LOBBY_CONFIG", species: "hedgehog" });
    const afterSpecies = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "LOBBY_UPDATED" }> =>
        m.type === "LOBBY_UPDATED" &&
        m.lobby.players.find((p) => p.name === "ReadyGuest")?.species === "hedgehog",
      5000,
      speciesIdx,
    );
    expect(afterSpecies.lobby.players.every((p) => p.ready === true)).toBe(true);

    // 4. Host changes a match setting (maxRounds: 3) -> resets ALL human ready flags back to false
    const cfgIdx = host.messages.length;
    host.send({ type: "LOBBY_CONFIG", maxRounds: 3 });
    const afterHostCfg = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "LOBBY_UPDATED" }> =>
        m.type === "LOBBY_UPDATED" && m.lobby.maxRounds === 3,
      5000,
      cfgIdx,
    );
    expect(afterHostCfg.lobby.players.every((p) => p.ready === false)).toBe(true);

    // 5. Protocol validation error includes the rejected message type diagnostic
    const badMsgIdx = guest.messages.length;
    guest.ws.send(JSON.stringify({ type: "UNKNOWN_FUTURE_CMD" }));
    const invalidErr = await guest.waitFor(
      (m): m is Extract<ServerMessage, { type: "ERROR" }> => m.type === "ERROR",
      5000,
      badMsgIdx,
    );
    expect(invalidErr.code).toBe("INVALID_MESSAGE");
    expect(invalidErr.message).toContain('unsupported message type "UNKNOWN_FUTURE_CMD"');

    // 6. Both re-ready -> START_MATCH now succeeds!
    const reReadyIdx = host.messages.length;
    host.send({ type: "SET_READY", ready: true });
    guest.send({ type: "SET_READY", ready: true });
    await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "LOBBY_UPDATED" }> =>
        m.type === "LOBBY_UPDATED" &&
        m.lobby.players.every((p) => p.ready === true),
      5000,
      reReadyIdx,
    );
    host.send({ type: "START_MATCH" });
    const snap = await host.waitFor(
      (m): m is Extract<ServerMessage, { type: "STATE_SNAPSHOT" }> =>
        m.type === "STATE_SNAPSHOT",
    );
    expect(snap.state.phase).toBe("ACTIVE");
    expect(snap.state.maxRounds).toBe(3);
  });
});
