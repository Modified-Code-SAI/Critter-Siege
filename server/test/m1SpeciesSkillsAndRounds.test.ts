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

describe("M1 Server Integration — SPECIES_SKILL, maxRounds (3|5|7|10), and strict Mend Brew 2/round cap", () => {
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
    });
    managers.push(m);
    return m;
  }

  it("propagates maxRounds (3|5|7|10) in PublicRoomSummary, LobbyState, and MatchState", () => {
    const manager = createManager();
    const host = new MockSocket();
    const guest = new MockSocket();

    manager.handleMessage(
      host,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "HostRounds",
        species: "glider_squirrel",
        isPublic: true,
        maxRounds: 10,
      }),
    );
    const joined = host.lastOf("ROOM_JOINED");
    expect(joined).toBeDefined();
    if (!joined) return;
    expect(joined.lobby.maxRounds).toBe(10);

    const publicRooms = manager.listPublicRooms();
    expect(publicRooms[0]?.maxRounds).toBe(10);

    manager.handleMessage(
      guest,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode: joined.roomCode,
        playerName: "GuestMole",
        species: "mole",
      }),
    );

    // Host switches to 3 rounds
    manager.handleMessage(host, JSON.stringify({ type: "LOBBY_CONFIG", maxRounds: 3 }));
    expect(host.lastOf("LOBBY_UPDATED")?.lobby.maxRounds).toBe(3);

    manager.handleMessage(host, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(guest, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(host, JSON.stringify({ type: "START_MATCH" }));
    const snap = host.lastOf("STATE_SNAPSHOT")?.state;
    expect(snap?.maxRounds).toBe(3);
    expect(snap?.critters.every((c) => c.hp === 150 && c.maxHp === 150)).toBe(true);
  });

  it("handles authoritative SPECIES_SKILL for non-turn-ending updraft_dive and turn-ending seismic_tunnel with 1/round enforcement", () => {
    const manager = createManager();
    const p1 = new MockSocket();
    const p2 = new MockSocket();

    manager.handleMessage(
      p1,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "Glider",
        species: "glider_squirrel",
        maxRounds: 3,
      }),
    );
    const p1Joined = p1.lastOf("ROOM_JOINED");
    expect(p1Joined).toBeDefined();
    if (!p1Joined) return;

    manager.handleMessage(
      p2,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode: p1Joined.roomCode,
        playerName: "Digger",
        species: "mole",
      }),
    );
    manager.handleMessage(p1, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(p2, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(p1, JSON.stringify({ type: "START_MATCH" }));

    const initSnap = p1.lastOf("STATE_SNAPSHOT")?.state;
    expect(initSnap?.activePlayerId).toBe("p1");
    const c1 = initSnap?.critters.find((c) => c.id === "p1");
    expect(c1?.speciesSkillId).toBe("updraft_dive");
    expect(c1?.speciesSkillCharges).toBe(1);

    // Non-active player rejected
    manager.handleMessage(
      p2,
      JSON.stringify({
        type: "SPECIES_SKILL",
        origin: { x: 20, y: 10, z: 20 },
        direction: { x: 1, y: 0, z: 0 },
      }),
    );
    expect(p2.lastOf("ERROR")?.code).toBe("NOT_YOUR_TURN");

    // Active Glider Squirrel uses non-turn-ending updraft_dive
    p1.messages.length = 0;
    manager.handleMessage(
      p1,
      JSON.stringify({
        type: "SPECIES_SKILL",
        origin: c1?.position ?? { x: 20, y: 10, z: 20 },
        direction: { x: 0, y: 1, z: 0 },
      }),
    );
    const skillEvMsg = p1.lastOf("ENGINE_EVENTS");
    expect(
      skillEvMsg?.events.some(
        (e) => e.type === "SPECIES_SKILL_USED" && e.skillId === "updraft_dive",
      ),
    ).toBe(true);
    const postUpdraft = p1.lastOf("STATE_SNAPSHOT")?.state;
    expect(postUpdraft?.phase).toBe("ACTIVE");
    expect(postUpdraft?.critters.find((c) => c.id === "p1")?.speciesSkillCharges).toBe(0);

    // Second attempt in same round rejected with INVALID_SPECIES_SKILL
    manager.handleMessage(
      p1,
      JSON.stringify({
        type: "SPECIES_SKILL",
        origin: c1?.position ?? { x: 20, y: 10, z: 20 },
        direction: { x: 0, y: 1, z: 0 },
      }),
    );
    expect(p1.lastOf("ERROR")?.code).toBe("INVALID_SPECIES_SKILL");

    // Advance turn to p2 (mole) and verify turn-ending seismic_tunnel enters RESOLVING and consumes charge
    const roomsMap = (
      manager as unknown as {
        rooms: Map<
          string,
          {
            engine: {
              tick(dtSec: number): unknown[];
              getActivePlayerId(): string | null;
              getPhase(): string;
            } | null;
          }
        >;
      }
    ).rooms;
    const liveEngine = roomsMap.get(p1Joined.roomCode)?.engine;
    expect(liveEngine).toBeDefined();
    if (liveEngine) {
      // Expire p1's per-turn shot clock cleanly to pass ACTIVE turn to p2
      liveEngine.tick(60);
      expect(liveEngine.getActivePlayerId()).toBe("p2");
      expect(liveEngine.getPhase()).toBe("ACTIVE");
    }

    const c2 = postUpdraft?.critters.find((c) => c.id === "p2");
    expect(c2?.speciesSkillId).toBe("seismic_tunnel");
    expect(c2?.speciesSkillCharges).toBe(1);

    p2.messages.length = 0;
    manager.handleMessage(
      p2,
      JSON.stringify({
        type: "SPECIES_SKILL",
        origin: c2?.position ?? { x: 25, y: 10, z: 25 },
        direction: { x: 1, y: 0, z: 0 },
        power: 0.75,
      }),
    );
    const p2SkillEv = p2.lastOf("ENGINE_EVENTS");
    expect(
      p2SkillEv?.events.some(
        (e) => e.type === "SPECIES_SKILL_USED" && e.skillId === "seismic_tunnel",
      ),
    ).toBe(true);
    const postTunnel = p2.lastOf("STATE_SNAPSHOT")?.state;
    expect(postTunnel?.phase).toBe("RESOLVING");
    expect(postTunnel?.critters.find((c) => c.id === "p2")?.speciesSkillCharges).toBe(0);
  });

  it("enforces the strict 2/round Mend Brew purchase cap server-side via BUY_ABILITY", () => {
    const manager = createManager();
    const p1 = new MockSocket();
    const p2 = new MockSocket();

    manager.handleMessage(
      p1,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "Healer",
        species: "mole",
        startingLoadout: ["gale_mortar"], // keeps 100 coins!
      }),
    );
    const p1Joined = p1.lastOf("ROOM_JOINED");
    expect(p1Joined).toBeDefined();
    if (!p1Joined) return;

    manager.handleMessage(
      p2,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode: p1Joined.roomCode,
        playerName: "Rival",
        species: "badger",
      }),
    );
    manager.handleMessage(p1, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(p2, JSON.stringify({ type: "SET_READY", ready: true }));
    manager.handleMessage(p1, JSON.stringify({ type: "START_MATCH" }));

    // Give p1 extra coins via authoritative engine to test 3rd purchase rejection strictly on cap (not funds)
    const roomsMap = (
      manager as unknown as {
        rooms: Map<string, { engine: { critters: Array<{ id: string; coins: number }> } | null }>;
      }
    ).rooms;
    const liveP1 = roomsMap
      .get(p1Joined.roomCode)
      ?.engine?.critters.find((c) => c.id === "p1");
    if (liveP1) {
      liveP1.coins = 200;
    }

    // Buy #1 (35 coins -> 1/2)
    manager.handleMessage(
      p1,
      JSON.stringify({ type: "BUY_ABILITY", gadgetId: "mend_brew" }),
    );
    expect(
      p1.lastOf("STATE_SNAPSHOT")?.state.critters.find((c) => c.id === "p1")
        ?.mendBrewPurchasedThisRound,
    ).toBe(1);

    // Buy #2 (35 coins -> 2/2)
    manager.handleMessage(
      p1,
      JSON.stringify({ type: "BUY_ABILITY", gadgetId: "mend_brew" }),
    );
    expect(
      p1.lastOf("STATE_SNAPSHOT")?.state.critters.find((c) => c.id === "p1")
        ?.mendBrewPurchasedThisRound,
    ).toBe(2);

    // Buy #3 -> strictly rejected with INVALID_BUY_ABILITY even with 130 coins left!
    p1.messages.length = 0;
    manager.handleMessage(
      p1,
      JSON.stringify({ type: "BUY_ABILITY", gadgetId: "mend_brew" }),
    );
    expect(p1.lastOf("ERROR")?.code).toBe("INVALID_BUY_ABILITY");
  });

  it("reports RoomManager({ maxRounds }) consistently across ROOM_JOINED.lobby, listPublicRooms(), and started MatchState", () => {
    const manager7 = new RoomManager({
      tickIntervalMs: 40,
      botThinkDelayMs: 25,
      botAimDelayMs: 0,
      maxRounds: 7,
    });
    managers.push(manager7);

    const host = new MockSocket();
    const guest = new MockSocket();

    // Omit maxRounds in CREATE_ROOM -> should inherit valid RoundCountChoice (7) from RoomManager options
    manager7.handleMessage(
      host,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "HostSeven",
        species: "mole",
        isPublic: true,
      }),
    );
    const joined = host.lastOf("ROOM_JOINED");
    expect(joined).toBeDefined();
    if (!joined) return;
    expect(joined.lobby.maxRounds).toBe(7);
    expect(manager7.listPublicRooms()[0]?.maxRounds).toBe(7);

    manager7.handleMessage(
      guest,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode: joined.roomCode,
        playerName: "GuestSeven",
        species: "badger",
      }),
    );
    manager7.handleMessage(host, JSON.stringify({ type: "SET_READY", ready: true }));
    manager7.handleMessage(guest, JSON.stringify({ type: "SET_READY", ready: true }));
    manager7.handleMessage(host, JSON.stringify({ type: "START_MATCH" }));
    expect(host.lastOf("STATE_SNAPSHOT")?.state.maxRounds).toBe(7);

    // Internal test override (e.g. maxRounds: 1, not a RoundCountChoice) emits valid LobbyState.maxRounds (5) while running 1-round MatchEngine
    const manager1 = new RoomManager({
      tickIntervalMs: 40,
      botThinkDelayMs: 25,
      botAimDelayMs: 0,
      maxRounds: 1,
    });
    managers.push(manager1);

    const h1 = new MockSocket();
    const g1 = new MockSocket();
    manager1.handleMessage(
      h1,
      JSON.stringify({
        type: "CREATE_ROOM",
        playerName: "HostOne",
        species: "mole",
        isPublic: true,
      }),
    );
    const j1 = h1.lastOf("ROOM_JOINED");
    expect(j1?.lobby.maxRounds).toBe(5);
    expect(manager1.listPublicRooms()[0]?.maxRounds).toBe(5);
    if (!j1) return;
    manager1.handleMessage(
      g1,
      JSON.stringify({
        type: "JOIN_ROOM",
        roomCode: j1.roomCode,
        playerName: "GuestOne",
        species: "badger",
      }),
    );
    manager1.handleMessage(h1, JSON.stringify({ type: "SET_READY", ready: true }));
    manager1.handleMessage(g1, JSON.stringify({ type: "SET_READY", ready: true }));
    manager1.handleMessage(h1, JSON.stringify({ type: "START_MATCH" }));
    expect(h1.lastOf("STATE_SNAPSHOT")?.state.maxRounds).toBe(1);
  });
});
