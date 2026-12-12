import { afterEach, describe, expect, it } from "vitest";
import type { ServerMessage } from "@critter/shared";
import { RoomManager, type ClientSocketLike } from "../src/roomManager.js";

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
}

describe("AAA Server RoomManager upgrades (PING/PONG, REMATCH_LOBBY, END_RETREAT, spectatorCount, bot names)", () => {
  const managers: RoomManager[] = [];

  afterEach(() => {
    while (managers.length > 0) {
      managers.pop()?.dispose();
    }
  });

  function createManager(): RoomManager {
    const m = new RoomManager({
      tickIntervalMs: 40,
      botThinkDelayMs: 25,
      botAimDelayMs: 0,
      maxRounds: 1,
    });
    managers.push(m);
    return m;
  }

  it("responds to PING with PONG echoing clientTimeMs and serverTimeMs", () => {
    const manager = createManager();
    const sock = new MockSocket();

    manager.handleMessage(
      sock,
      JSON.stringify({ type: "PING", clientTimeMs: 424242 }),
    );
    const pong = sock.lastOf("PONG");
    expect(pong).toBeDefined();
    if (!pong) return;
    expect(pong.clientTimeMs).toBe(424242);
    expect(typeof pong.serverTimeMs).toBe("number");
    expect(pong.serverTimeMs).toBeGreaterThan(0);
  });

  it("tracks live spectatorCount in LobbyState across spectator join/leave and uses expressive bot names", () => {
    const manager = createManager();
    const host = new MockSocket();
    const spec = new MockSocket();

    manager.handleMessage(
      host,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "HostMole",
        species: "mole",
        botCount: 1,
      }),
    );
    const joined = host.lastOf("ROOM_JOINED");
    expect(joined).toBeDefined();
    if (!joined) return;
    const roomCode = joined.roomCode;
    expect(joined.lobby.spectatorCount).toBe(0);
    expect(joined.lobby.players.find((p) => p.isBot)?.name).toBe("Digby (Bot)");

    manager.handleMessage(
      spec,
      JSON.stringify({
        type: "JOIN_SPECTATOR",
        roomCode,
        playerName: "Watcher",
      }),
    );
    const specJoined = spec.lastOf("SPECTATOR_JOINED");
    expect(specJoined?.lobby.spectatorCount).toBe(1);
    expect(host.lastOf("LOBBY_UPDATED")?.lobby.spectatorCount).toBe(1);

    manager.handleDisconnect(spec);
    expect(host.lastOf("LOBBY_UPDATED")?.lobby.spectatorCount).toBe(0);
  });

  it("supports END_RETREAT during RETREAT and REMATCH_LOBBY after MATCH_OVER (host-only)", async () => {
    const manager = createManager();
    const p1 = new MockSocket();
    const p2 = new MockSocket();

    manager.handleMessage(
      p1,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "Alpha",
        species: "mole",
        botCount: 0,
      }),
    );
    const p1Joined = p1.lastOf("ROOM_JOINED");
    expect(p1Joined).toBeDefined();
    if (!p1Joined) return;
    const roomCode = p1Joined.roomCode;

    manager.handleMessage(
      p2,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode,
        playerName: "Beta",
        species: "badger",
      }),
    );
    manager.handleMessage(p1, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(p2, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(p1, JSON.stringify({ type: "START_MATCH" }));

    manager.handleMessage(p1, JSON.stringify({ type: "REMATCH_LOBBY" }));
    expect(p1.lastOf("ERROR")?.code).toBe("MATCH_NOT_OVER");

    const snap1 = p1.lastOf("STATE_SNAPSHOT")?.state;
    expect(snap1).toBeDefined();
    if (!snap1) return;
    const activeSock = snap1.activePlayerId === "p1" ? p1 : p2;
    const inactiveSock = snap1.activePlayerId === "p1" ? p2 : p1;
    activeSock.messages.length = 0;

    manager.handleMessage(
      activeSock,
      JSON.stringify({
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: { x: 20, y: 10, z: 20 },
        direction: { x: 0.7, y: 0.7, z: 0 },
        power: 0.4,
      }),
    );

    const deadline = Date.now() + 4_500;
    while (Date.now() < deadline) {
      const latest = activeSock.lastOf("STATE_SNAPSHOT")?.state;
      if (latest?.phase === "RETREAT") break;
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(activeSock.lastOf("STATE_SNAPSHOT")?.state.phase).toBe("RETREAT");

    manager.handleMessage(inactiveSock, JSON.stringify({ type: "END_RETREAT" }));
    expect(inactiveSock.lastOf("ERROR")?.code).toBe("NOT_RETREAT_PHASE");

    manager.handleMessage(activeSock, JSON.stringify({ type: "END_RETREAT" }));
    const afterEndRetreat = p1.lastOf("STATE_SNAPSHOT")?.state;
    expect(afterEndRetreat).toBeDefined();
    expect(afterEndRetreat?.phase).toBe("ACTIVE");
    expect(afterEndRetreat?.activePlayerId).not.toBe(snap1.activePlayerId);

    const fastMgr = new RoomManager({
      tickIntervalMs: 25,
      maxRounds: 1,
    });
    managers.push(fastMgr);
    const h1 = new MockSocket();
    const h2 = new MockSocket();
    fastMgr.handleMessage(
      h1,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "Host",
        species: "mole",
        botCount: 0,
      }),
    );
    const fastJoined = h1.lastOf("ROOM_JOINED");
    expect(fastJoined).toBeDefined();
    if (!fastJoined) return;
    const fastCode = fastJoined.roomCode;
    fastMgr.handleMessage(
      h2,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode: fastCode,
        playerName: "Guest",
        species: "badger",
      }),
    );
    fastMgr.handleMessage(h1, JSON.stringify({ type: "SET_READY", ready: true }));
    fastMgr.handleMessage(h2, JSON.stringify({ type: "SET_READY", ready: true }));
    fastMgr.handleMessage(h1, JSON.stringify({ type: "START_MATCH" }));

    const fastInitSnap = h1.lastOf("STATE_SNAPSHOT")?.state;
    expect(fastInitSnap).toBeDefined();
    if (!fastInitSnap) return;
    const koActorId = fastInitSnap.activePlayerId ?? "p1";
    const koActorSock = koActorId === "p1" ? h1 : h2;
    const koActorCritter = fastInitSnap.critters.find((c) => c.id === koActorId);
    const roomsMap = (
      fastMgr as unknown as {
        rooms: Map<string, { engine: { critters: Array<{ id: string; hp: number }> } | null }>;
      }
    ).rooms;
    const liveCritter = roomsMap
      .get(fastCode)
      ?.engine?.critters.find((c) => c.id === koActorId);
    if (liveCritter) {
      liveCritter.hp = 10;
    }
    fastMgr.handleMessage(
      koActorSock,
      JSON.stringify({
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: koActorCritter?.position ?? { x: 20, y: 10, z: 20 },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.15,
      }),
    );

    const endDeadline = Date.now() + 4_500;
    while (Date.now() < endDeadline) {
      if (h1.lastOf("STATE_SNAPSHOT")?.state.phase === "MATCH_OVER") break;
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(h1.lastOf("STATE_SNAPSHOT")?.state.phase).toBe("MATCH_OVER");

    fastMgr.handleMessage(h2, JSON.stringify({ type: "REMATCH_LOBBY" }));
    expect(h2.lastOf("ERROR")?.code).toBe("NOT_HOST");

    h1.messages.length = 0;
    h2.messages.length = 0;
    fastMgr.handleMessage(h1, JSON.stringify({ type: "REMATCH_LOBBY" }));
    const rematchLobby = h1.lastOf("LOBBY_UPDATED")?.lobby;
    expect(rematchLobby).toBeDefined();
    expect(rematchLobby?.started).toBe(false);
    expect(rematchLobby?.players.length).toBe(2);
    expect(rematchLobby?.players.every((p) => p.ready === false)).toBe(true);
    expect(h2.lastOf("LOBBY_UPDATED")?.lobby.started).toBe(false);

    fastMgr.handleMessage(h1, JSON.stringify({ type: "SET_READY", ready: true }));
    fastMgr.handleMessage(h2, JSON.stringify({ type: "SET_READY", ready: true }));
    fastMgr.handleMessage(h1, JSON.stringify({ type: "START_MATCH" }));
    expect(h1.lastOf("STATE_SNAPSHOT")?.state.phase).toBe("ACTIVE");
  });
});
