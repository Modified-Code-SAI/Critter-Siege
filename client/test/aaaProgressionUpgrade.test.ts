import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GameClient,
  PING_HEARTBEAT_INTERVAL_MS,
  PING_HEARTBEAT_TIMEOUT_MS,
  type ConnectionStatusEvent,
} from "../src/net/gameClient.js";
import {
  computeProfileDigest,
  unwrapStoredProfileRecord,
} from "../src/profile/profileIntegrity.js";
import {
  ACHIEVEMENT_CATALOG,
  PROFILE_STORAGE_KEY,
  ProgressionStore,
  getPlayerRank,
  type StorageLike,
} from "../src/profile/progression.js";

function createMemoryStorage(
  initial?: Record<string, string>,
): StorageLike & { removeItem(key: string): void; data: Map<string, string> } {
  const data = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    data,
    getItem(key: string): string | null {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      data.set(key, value);
    },
    removeItem(key: string): void {
      data.delete(key);
    },
  };
}

class FakeWebSocket {
  public static readonly CONNECTING = 0;
  public static readonly OPEN = 1;
  public static readonly CLOSING = 2;
  public static readonly CLOSED = 3;
  public static instances: FakeWebSocket[] = [];

  public readonly url: string;
  public readyState = FakeWebSocket.CONNECTING;
  public readonly sent: string[] = [];
  public closed = false;
  private readonly listeners = new Map<string, Array<(ev: unknown) => void>>();

  public constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  public addEventListener(type: string, cb: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(cb);
    this.listeners.set(type, arr);
  }

  public send(data: string): void {
    this.sent.push(data);
  }

  public close(code = 1000, reason = ""): void {
    this.closed = true;
    this.readyState = FakeWebSocket.CLOSED;
    for (const cb of this.listeners.get("close") ?? []) {
      cb({ code, reason });
    }
  }

  public emitOpen(): void {
    this.readyState = FakeWebSocket.OPEN;
    for (const cb of this.listeners.get("open") ?? []) {
      cb({});
    }
  }

  public emitMessage(payload: unknown): void {
    const data = JSON.stringify(payload);
    for (const cb of this.listeners.get("message") ?? []) {
      cb({ data });
    }
  }

  public emitClose(code = 1006, reason = ""): void {
    this.readyState = FakeWebSocket.CLOSED;
    for (const cb of this.listeners.get("close") ?? []) {
      cb({ code, reason });
    }
  }
}

describe("AAA Progression, Ranks, Achievements, Integrity & GameClient RTT/Rematch/Spectator upgrades", () => {
  const origWebSocket = globalThis.WebSocket;
  const origSessionStorage = globalThis.sessionStorage;

  afterEach(() => {
    vi.useRealTimers();
    FakeWebSocket.instances = [];
    globalThis.WebSocket = origWebSocket;
    Object.defineProperty(globalThis, "sessionStorage", {
      value: origSessionStorage,
      configurable: true,
      writable: true,
    });
  });

  it("exposes 12 unique achievements, deterministic getPlayerRank tiers, and awards skill/milestone achievements once", () => {
    expect(ACHIEVEMENT_CATALOG.length).toBe(12);
    expect(new Set(ACHIEVEMENT_CATALOG.map((a) => a.id)).size).toBe(12);

    const rank0 = getPlayerRank(0);
    expect(rank0.level).toBe(1);
    expect(rank0.title).toBe("Recruit");
    expect(rank0.progress).toBe(0);

    const rankMid = getPlayerRank(400);
    expect(rankMid.level).toBe(3);
    expect(rankMid.progress).toBeGreaterThan(0);
    expect(rankMid.progress).toBeLessThan(1);

    const rankMax = getPlayerRank(99999);
    expect(rankMax.level).toBe(10);
    expect(rankMax.title).toBe("Apex Legend");
    expect(rankMax.progress).toBe(1);

    const storage = createMemoryStorage();
    const store = new ProgressionStore(storage);

    const r1 = store.awardMatchEssence({
      finished: true,
      kos: 2,
      evoPodsCollected: 1,
      won: true,
      damageDealt: 520,
      perfectLaunches: 1,
      apexAchieved: true,
      barrelChains: 1,
      ringOuts: 1,
      longShots: 1,
      isDailySiege: true,
    });

    expect(r1.earned).toBe(90);
    expect(r1.newlyUnlockedAchievements.map((a) => a.id)).toEqual(
      expect.arrayContaining([
        "first_perfect",
        "apex_predator",
        "chain_reaction",
        "ring_out_artist",
        "artillery_ace",
        "daily_champion",
        "heavy_hitter",
      ]),
    );
    expect(r1.bonusEssence).toBe(20 + 30 + 25 + 25 + 25 + 35 + 30);
    expect(r1.profile.essence).toBe(r1.earned + r1.bonusEssence);
    expect(r1.rankAfter.level).toBeGreaterThan(r1.rankBefore.level);
    expect(r1.profile.careerStats?.bestWinStreak).toBe(1);
    expect(r1.profile.careerStats?.dailyWins).toBe(1);

    const r2 = store.awardMatchEssence({
      finished: true,
      kos: 1,
      evoPodsCollected: 0,
      won: true,
      perfectLaunches: 1,
      apexAchieved: true,
    });
    expect(r2.newlyUnlockedAchievements).toHaveLength(0);
    expect(r2.bonusEssence).toBe(0);

    const r3 = store.awardMatchEssence({
      finished: true,
      kos: 1,
      evoPodsCollected: 0,
      won: true,
    });
    expect(r3.newlyUnlockedAchievements.map((a) => a.id)).toEqual(
      expect.arrayContaining(["hat_trick", "win_streak_3"]),
    );
    expect(r3.profile.careerStats?.bestWinStreak).toBe(3);

    const code = store.exportTransferCode();
    const storeB = new ProgressionStore(createMemoryStorage());
    const imported = storeB.importTransferCode(code);
    expect(imported.ok).toBe(true);
    expect(imported.profile.xp).toBe(r3.profile.xp);
    expect(imported.profile.achievements).toEqual(r3.profile.achievements);
    expect(imported.profile.careerStats?.bestWinStreak).toBe(3);

    const rawSaved = storage.getItem(PROFILE_STORAGE_KEY);
    expect(rawSaved).not.toBeNull();
    if (!rawSaved) return;
    const tampered = rawSaved.replace(/"xp":\d+/, '"xp":999999');
    expect(unwrapStoredProfileRecord(tampered, { requireSigned: true })).toBeNull();

    const legacyProfile = {
      displayName: "LegacyHero",
      essence: 120,
      unlockedSpecies: ["mole", "norway_rat", "badger", "glider_squirrel"],
      unlockedBonusGadgets: [],
      unlockedCosmetics: [],
      selectedSpecies: "mole" as const,
      selectedColor: "#f97316",
      matchesPlayed: 4,
      wins: 2,
    };
    const legacySig = computeProfileDigest(legacyProfile);
    const legacyRaw = JSON.stringify({ v: 1, profile: legacyProfile, sig: legacySig });
    expect(unwrapStoredProfileRecord(legacyRaw, { requireSigned: true })).not.toBeNull();
  });

  it("measures RTT via PING/PONG heartbeat, sends REMATCH_LOBBY & END_RETREAT, and auto-reconnects spectators", () => {
    vi.useFakeTimers();
    const session = createMemoryStorage();
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    Object.defineProperty(globalThis, "sessionStorage", {
      value: session,
      configurable: true,
      writable: true,
    });

    const statuses: ConnectionStatusEvent[] = [];
    const client = new GameClient({
      onLobbyUpdate: () => {},
      onStateSnapshot: () => {},
      onEngineEvents: () => {},
      onError: () => {},
      onConnectionStatus: (s) => statuses.push(s),
    });

    client.connectAndCreateRoom("wss://example.com/ws", "Mole", "mole");
    const ws = FakeWebSocket.instances[0];
    expect(ws).toBeDefined();
    if (!ws) return;
    ws.emitOpen();
    ws.emitMessage({
      type: "ROOM_JOINED",
      roomCode: "ABCD",
      playerId: "p1",
      reconnectToken: "tok-1",
      hostId: "p1",
      lobby: {
        roomCode: "ABCD",
        hostId: "p1",
        theme: "emerald_spire",
        mode: "ffa",
        botCount: 1,
        started: false,
        spectatorCount: 1,
        players: [],
      },
    });
    expect(client.getLobbyState()?.spectatorCount).toBe(1);
    expect(client.getRttMs()).toBeNull();

    vi.advanceTimersByTime(PING_HEARTBEAT_INTERVAL_MS);
    const pingFrame = ws.sent
      .map((s) => JSON.parse(s) as { type: string; clientTimeMs?: number })
      .find((m) => m.type === "PING");
    expect(pingFrame).toBeDefined();
    if (!pingFrame) return;

    vi.advanceTimersByTime(35);
    ws.emitMessage({
      type: "PONG",
      clientTimeMs: pingFrame.clientTimeMs,
      serverTimeMs: Date.now(),
    });
    expect(client.getRttMs()).toBe(35);
    expect(statuses.some((s) => s.state === "connected" && s.rttMs === 35)).toBe(true);

    client.sendRematchLobby();
    client.sendEndRetreat();
    const types = ws.sent.map((s) => (JSON.parse(s) as { type: string }).type);
    expect(types).toContain("REMATCH_LOBBY");
    expect(types).toContain("END_RETREAT");

    vi.advanceTimersByTime(PING_HEARTBEAT_INTERVAL_MS + PING_HEARTBEAT_TIMEOUT_MS + 100);
    expect(ws.closed).toBe(true);
    client.disconnect();

    FakeWebSocket.instances = [];
    client.connectAndSpectate("wss://example.com/ws", "WXYZ", "Viewer");
    const specWs1 = FakeWebSocket.instances[0];
    expect(specWs1).toBeDefined();
    if (!specWs1) return;
    specWs1.emitOpen();
    specWs1.emitMessage({
      type: "SPECTATOR_JOINED",
      roomCode: "WXYZ",
      spectatorId: "spec-1",
      hostId: "p1",
      lobby: {
        roomCode: "WXYZ",
        hostId: "p1",
        theme: "emerald_spire",
        mode: "ffa",
        botCount: 1,
        started: true,
        spectatorCount: 1,
        players: [],
      },
    });
    specWs1.emitClose(1006, "transient blip");
    vi.advanceTimersByTime(600);
    expect(FakeWebSocket.instances.length).toBe(2);
    const specWs2 = FakeWebSocket.instances[1];
    expect(specWs2).toBeDefined();
    if (!specWs2) return;
    specWs2.emitOpen();
    expect(
      specWs2.sent.some(
        (raw) => (JSON.parse(raw) as { type: string }).type === "JOIN_SPECTATOR",
      ),
    ).toBe(true);
    client.disconnect();
  });
});
