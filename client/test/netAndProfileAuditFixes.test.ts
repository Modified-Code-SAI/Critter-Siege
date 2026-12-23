import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LEGACY_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  type MatchState,
} from "@critter/shared";
import {
  GameClient,
  MAX_AUTO_RECONNECT_ATTEMPTS,
  PING_HEARTBEAT_INTERVAL_MS,
  PING_HEARTBEAT_TIMEOUT_MS,
  RECONNECT_STORAGE_KEY,
  RemoteStateInterpolator,
  deriveRoomsApiUrlFromWs,
  interpolateAngleShortestArc,
  interpolateCritterPose,
  type ConnectionStatusEvent,
  type HostTransferredPayload,
  type LobbyViewState,
} from "../src/net/gameClient.js";
import {
  WS_SERVER_STORAGE_KEY,
  getInvalidServerParam,
  isMixedContentWsUrl,
  normalizeServerWsUrl,
  readRoomCodeFromUrl,
  resolveCustomServerUrl,
} from "../src/net/serverUrl.js";
import { ServerWarmupController } from "../src/net/serverWarmup.js";
import {
  decodeProfileTransferCode,
  unwrapStoredProfileRecord,
} from "../src/profile/profileIntegrity.js";
import {
  PROFILE_STORAGE_KEY,
  ProgressionStore,
  sanitizeProfileRecord,
  type StorageLike,
} from "../src/profile/progression.js";

function createMemoryStorage(
  initial?: Record<string, string>,
): StorageLike & {
  removeItem(key: string): void;
  data: Map<string, string>;
} {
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

  public close(): void {
    this.closed = true;
    this.readyState = FakeWebSocket.CLOSED;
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

  public emitError(): void {
    for (const cb of this.listeners.get("error") ?? []) {
      cb({});
    }
  }

  public emitClose(code = 1006, reason = ""): void {
    this.readyState = FakeWebSocket.CLOSED;
    for (const cb of this.listeners.get("close") ?? []) {
      cb({ code, reason });
    }
  }
}

describe("Milestone 2 client networking & profile security audit fixes", () => {
  const origWebSocket = globalThis.WebSocket;
  const origSessionStorage = globalThis.sessionStorage;
  const origFetch = globalThis.fetch;
  const hadWindow = "window" in globalThis;
  const origWindow = (globalThis as Record<string, unknown>).window;

  afterEach(() => {
    vi.useRealTimers();
    FakeWebSocket.instances = [];
    globalThis.WebSocket = origWebSocket;
    Object.defineProperty(globalThis, "sessionStorage", {
      value: origSessionStorage,
      configurable: true,
      writable: true,
    });
    globalThis.fetch = origFetch;
    if (hadWindow) {
      (globalThis as Record<string, unknown>).window = origWindow;
    } else {
      delete (globalThis as Record<string, unknown>).window;
    }
  });

  function installFakeBrowserSocket(): ReturnType<typeof createMemoryStorage> {
    const session = createMemoryStorage();
    FakeWebSocket.instances = [];
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    Object.defineProperty(globalThis, "sessionStorage", {
      value: session,
      configurable: true,
      writable: true,
    });
    return session;
  }

  it("supports disconnect(preserveReconnect), coalesces queued MOVE_STATE, and resets mode on pre-open close & terminal errors", () => {
    const session = installFakeBrowserSocket();
    const errors: string[] = [];
    const client = new GameClient({
      onLobbyUpdate: () => {},
      onStateSnapshot: () => {},
      onEngineEvents: () => {},
      onError: (msg) => errors.push(msg),
    });

    client.connectAndCreateRoom("wss://example.com/ws", "Mole", "mole");
    const ws1 = FakeWebSocket.instances[0];
    expect(ws1).toBeDefined();
    if (!ws1) return;

    // Gameplay actions issued while CONNECTING must NOT be queued ahead of handshake
    client.sendMove({ x: 1, y: 2, z: 3 }, 0.1, 0);
    client.sendFire("gale_mortar", { x: 1, y: 0, z: 0 }, 0.6);
    client.sendPickMutation("burrow_claws");
    client.sendUtility("mend_brew", { x: 1, y: 0, z: 0 });
    client.sendBuyAbility("spore_burst");
    ws1.emitOpen();

    const parsedSent = ws1.sent.map((raw) => JSON.parse(raw) as { type: string });
    expect(parsedSent.map((m) => m.type)).toEqual(["CREATE_ROOM"]);

    // Join succeeds -> persists reconnect session
    ws1.emitMessage({
      type: "ROOM_JOINED",
      roomCode: "ABCD",
      playerId: "p1",
      reconnectToken: "tok-1234567890",
      hostId: "p1",
      lobby: {
        roomCode: "ABCD",
        hostId: "p1",
        theme: "emerald_spire",
        mode: "ffa",
        botCount: 0,
        started: false,
        players: [
          {
            id: "p1",
            name: "Mole",
            species: "mole",
            team: "A",
            isBot: false,
            connected: true,
            bonusGadget: null,
          },
        ],
      },
    });
    expect(session.getItem(RECONNECT_STORAGE_KEY)).not.toBeNull();

    // disconnect(true) preserves reconnect credentials for page refresh
    client.disconnect(true);
    expect(session.getItem(RECONNECT_STORAGE_KEY)).not.toBeNull();
    expect(client.getMode()).toBeNull();

    // Terminal ROOM_NOT_FOUND closes idle socket, clears reconnect session, and resets mode
    expect(client.tryAutoReconnect("wss://example.com/ws")).toBe(true);
    const ws2 = FakeWebSocket.instances[1];
    expect(ws2).toBeDefined();
    if (!ws2) return;
    ws2.emitOpen();
    ws2.emitMessage({
      type: "ERROR",
      code: "ROOM_NOT_FOUND",
      message: "Room ABCD not found.",
    });
    expect(ws2.closed).toBe(true);
    expect(client.getMode()).toBeNull();
    expect(session.getItem(RECONNECT_STORAGE_KEY)).toBeNull();

    // Pre-open error + close clears pending queue and resets mode to null
    client.connectAndCreateRoom("wss://example.com/ws", "Mole", "mole");
    const ws3 = FakeWebSocket.instances[2];
    expect(ws3).toBeDefined();
    if (!ws3) return;
    ws3.emitError();
    ws3.emitClose(1006, "connect failed");
    expect(client.getMode()).toBeNull();
    expect(errors.length).toBeGreaterThanOrEqual(2);
  });

  it("auto-reconnects with bounded exponential backoff on unexpected mid-match drop and surfaces close reason after exhausting retries", () => {
    vi.useFakeTimers();
    installFakeBrowserSocket();
    const errors: string[] = [];
    const client = new GameClient({
      onLobbyUpdate: () => {},
      onStateSnapshot: () => {},
      onEngineEvents: () => {},
      onError: (msg) => errors.push(msg),
    });

    client.connectAndCreateRoom("wss://example.com/ws", "Mole", "mole");
    const ws0 = FakeWebSocket.instances[0];
    expect(ws0).toBeDefined();
    if (!ws0) return;
    ws0.emitOpen();
    ws0.emitMessage({
      type: "ROOM_JOINED",
      roomCode: "WXYZ",
      playerId: "p1",
      reconnectToken: "tok-reconnect-01",
      hostId: "p1",
      lobby: {
        roomCode: "WXYZ",
        hostId: "p1",
        theme: "emerald_spire",
        mode: "ffa",
        botCount: 1,
        started: true,
        players: [],
      },
    });

    // Unexpected drop triggers 3 bounded backoff retries (500ms, 1000ms, 2000ms)
    ws0.emitClose(1006, "network drop");
    expect(errors).toHaveLength(0);

    for (let attempt = 1; attempt <= MAX_AUTO_RECONNECT_ATTEMPTS; attempt++) {
      vi.advanceTimersByTime(500 * Math.pow(2, attempt - 1));
      const retryWs = FakeWebSocket.instances[attempt];
      expect(retryWs).toBeDefined();
      retryWs?.emitError();
      retryWs?.emitClose(1006, "still offline");
    }

    // After exhausting all 3 retries, no 4th socket is created, mode resets, and error is surfaced
    vi.advanceTimersByTime(10_000);
    expect(FakeWebSocket.instances).toHaveLength(1 + MAX_AUTO_RECONNECT_ATTEMPTS);
    expect(client.getMode()).toBeNull();
    expect(errors.some((e) => e.includes("still offline"))).toBe(true);
  });

  it("stops sandbox tick polling on MATCH_OVER and avoids double-move when pausing/resuming a bot mid-turn", () => {
    vi.useFakeTimers();
    let latestState: MatchState | null = null;
    let moveEventCount = 0;
    let snapCount = 0;
    const client = new GameClient({
      onLobbyUpdate: () => {},
      onStateSnapshot: (s) => {
        latestState = s;
        snapCount += 1;
      },
      onEngineEvents: (events) => {
        for (const ev of events) {
          if (ev.type === "CRITTER_MOVED") {
            moveEventCount += 1;
          }
        }
      },
      onError: () => {},
    });

    client.startSandbox({
      playerName: "Human",
      species: "mole",
      color: "#f97316",
      gameMode: "ffa",
      theme: "emerald_spire",
      maxRounds: 5,
      botCount: 1,
      bonusGadget: null,
    });

    // Fire immediately as p1 so turn advances to bot-1
    client.sendFire("gale_mortar", { x: 0, y: -1, z: 0 }, 0.15);
    // Advance until bot-1 becomes active
    for (let step = 0; step < 80; step++) {
      vi.advanceTimersByTime(150);
      const st = latestState as MatchState | null;
      if (st?.phase === "ACTIVE" && st.activePlayerId === "bot-1") {
        break;
      }
    }
    const botActiveState = latestState as MatchState | null;
    expect(botActiveState?.activePlayerId).toBe("bot-1");

    const movesBeforeBot = moveEventCount;
    // Let bot's 650ms move timer fire (starts 450ms pre-fire delay)
    vi.advanceTimersByTime(700);
    const movesAfterFirstBotMove = moveEventCount;
    expect(movesAfterFirstBotMove).toBeGreaterThanOrEqual(movesBeforeBot);

    // Pause during the 450ms pre-fire delay and resume -> bot MUST NOT re-run applyMove!
    client.setSandboxPaused(true);
    vi.advanceTimersByTime(1000);
    client.setSandboxPaused(false);
    // Advance past 450ms fire timer -> bot fires without moving a second time
    vi.advanceTimersByTime(500);
    expect(moveEventCount).toBe(movesAfterFirstBotMove);

    // Force match to completion via MATCH_OVER check by verifying timer stops once MATCH_OVER hits
    const internal = client as unknown as {
      sandboxTickTimer: ReturnType<typeof setInterval> | null;
      syncSandboxBots: (snap?: MatchState) => void;
    };
    expect(internal.sandboxTickTimer).not.toBeNull();
    if (latestState) {
      internal.syncSandboxBots({ ...(latestState as MatchState), phase: "MATCH_OVER" });
    }
    expect(internal.sandboxTickTimer).toBeNull();
    const snapsAtMatchOver = snapCount;
    vi.advanceTimersByTime(2000);
    expect(snapCount).toBe(snapsAtMatchOver);
    client.disconnect();
  });

  it("strips credentials & hash fragments in normalizeServerWsUrl and detects mixed-content ws:// on https:", () => {
    expect(
      normalizeServerWsUrl("https://user:secret@critter.example.com:8443/#frag"),
    ).toBe("wss://critter.example.com:8443/ws");
    expect(
      normalizeServerWsUrl("ws://admin:pass@localhost:3000/ws#section"),
    ).toBe("ws://localhost:3000/ws");

    expect(isMixedContentWsUrl("ws://room.example.com/ws", "https:")).toBe(true);
    expect(isMixedContentWsUrl("wss://room.example.com/ws", "https:")).toBe(false);
    expect(isMixedContentWsUrl("ws://localhost:3000/ws", "http:")).toBe(false);
  });

  it("guards ServerWarmupController against stale in-flight probes after stop() or restart() and validates JSON { ok: true }", async () => {
    (globalThis as Record<string, unknown>).window = {};
    const pendingResolvers: Array<
      (res: { ok: boolean; json: () => Promise<unknown>; body?: { cancel?: () => Promise<void> } }) => void
    > = [];
    globalThis.fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          pendingResolvers.push((r) => resolve(r as unknown as Response));
        }),
    );

    const warmup = new ServerWarmupController();
    warmup.startWarmup("wss://first.example.com/ws");
    expect(warmup.getSnapshot().status).toBe("waking");
    expect(warmup.getSnapshot().healthUrl).toBe("https://first.example.com/health");

    // Stop and restart against a second server BEFORE first fetch resolves
    warmup.startWarmup("wss://second.example.com/ws");
    expect(warmup.getSnapshot().healthUrl).toBe("https://second.example.com/health");

    // Stale first fetch resolves -> MUST be ignored!
    pendingResolvers[0]?.({ ok: true, json: async () => ({ ok: true }) });
    await Promise.resolve();
    await Promise.resolve();
    expect(warmup.getSnapshot().status).toBe("waking");
    expect(warmup.getSnapshot().healthUrl).toBe("https://second.example.com/health");

    // Stop resets snapshot cleanly to idle and ignores late response!
    warmup.stop();
    expect(warmup.getSnapshot().status).toBe("idle");
    pendingResolvers[1]?.({ ok: true, json: async () => ({ ok: true }) });
    await Promise.resolve();
    await Promise.resolve();
    expect(warmup.getSnapshot().status).toBe("idle");
  });

  it("closes zombie sockets on ROOM_FULL, treats 4001/1008/1009 as non-retryable, clears sessionStorage on MATCH_OVER, and sends LEAVE_ROOM & CHARGE_START", () => {
    vi.useFakeTimers();
    const session = installFakeBrowserSocket();
    const errors: string[] = [];
    const statuses: ConnectionStatusEvent[] = [];
    const client = new GameClient({
      onLobbyUpdate: () => {},
      onStateSnapshot: () => {},
      onEngineEvents: () => {},
      onError: (msg) => errors.push(msg),
      onConnectionStatus: (s) => statuses.push(s),
    });

    // 1. ROOM_FULL closes zombie socket and resets mode to null
    client.connectAndJoinRoom("wss://example.com/ws", "WXYZ", "Mole", "mole");
    const wsFull = FakeWebSocket.instances[0];
    expect(wsFull).toBeDefined();
    wsFull?.emitOpen();
    wsFull?.emitMessage({
      type: "ERROR",
      code: "ROOM_FULL",
      message: "Room is full.",
    });
    expect(wsFull?.closed).toBe(true);
    expect(client.getMode()).toBeNull();

    // 2. Close code 4001 (superseded tab) does NOT auto-reconnect and clears sessionStorage
    client.connectAndCreateRoom("wss://example.com/ws", "Mole", "mole");
    const wsActive = FakeWebSocket.instances[1];
    expect(wsActive).toBeDefined();
    wsActive?.emitOpen();
    wsActive?.emitMessage({
      type: "ROOM_JOINED",
      roomCode: "WXYZ",
      playerId: "p1",
      reconnectToken: "tok-tab-a",
      hostId: "p1",
      lobby: {
        roomCode: "WXYZ",
        hostId: "p1",
        theme: "emerald_spire",
        mode: "ffa",
        botCount: 1,
        started: true,
        players: [],
      },
    });
    expect(session.getItem(RECONNECT_STORAGE_KEY)).not.toBeNull();
    expect(statuses.some((s) => s.state === "connected")).toBe(true);

    // sendChargeStart emits CHARGE_START over WS
    client.sendChargeStart("gale_mortar");
    expect(
      wsActive?.sent.some((raw) => {
        const parsed = JSON.parse(raw) as { type: string; gadgetId?: string };
        return parsed.type === "CHARGE_START" && parsed.gadgetId === "gale_mortar";
      }),
    ).toBe(true);

    const countBeforeClose = FakeWebSocket.instances.length;
    wsActive?.emitClose(4001, "Session superseded by another connection");
    vi.advanceTimersByTime(10_000);
    expect(FakeWebSocket.instances).toHaveLength(countBeforeClose);
    expect(session.getItem(RECONNECT_STORAGE_KEY)).toBeNull();
    expect(client.getMode()).toBeNull();

    // 3. STATE_SNAPSHOT with phase === MATCH_OVER clears sessionStorage, and disconnect(false) sends LEAVE_ROOM
    client.connectAndCreateRoom("wss://example.com/ws", "Mole", "mole");
    const wsMatch = FakeWebSocket.instances[countBeforeClose];
    expect(wsMatch).toBeDefined();
    wsMatch?.emitOpen();
    wsMatch?.emitMessage({
      type: "ROOM_JOINED",
      roomCode: "KLMN",
      playerId: "p1",
      reconnectToken: "tok-match-end",
      hostId: "p1",
      lobby: {
        roomCode: "KLMN",
        hostId: "p1",
        theme: "emerald_spire",
        mode: "ffa",
        botCount: 1,
        started: true,
        players: [],
      },
    });
    expect(session.getItem(RECONNECT_STORAGE_KEY)).not.toBeNull();
    wsMatch?.emitMessage({
      type: "STATE_SNAPSHOT",
      state: {
        matchId: "m1",
        roomCode: "KLMN",
        seed: 1,
        theme: "emerald_spire",
        mode: "ffa",
        mapScale: "duel",
        phase: "MATCH_OVER",
        round: 1,
        maxRounds: 5,
        turnNumber: 1,
        activeCritterId: null,
        activePlayerId: null,
        phaseTimerMs: 0,
        phaseTimeRemainingSec: 0,
        wind: { x: 0, y: 0, z: 0 },
        waterLevel: 0,
        floodTargetWaterLevel: null,
        matchEndReason: "elimination",
        critters: [],
        evoPods: [],
        hazards: [],
        pendingDrafts: [],
        carveLog: [],
        scores: {},
        teamScores: { A: 0, B: 0 },
        winnerId: "p1",
        winnerTeam: null,
        roundWinners: ["p1"],
      },
    });
    expect(session.getItem(RECONNECT_STORAGE_KEY)).toBeNull();

    client.disconnect(false);
    expect(
      wsMatch?.sent.some(
        (raw) => (JSON.parse(raw) as { type: string }).type === "LEAVE_ROOM",
      ),
    ).toBe(true);
    expect(errors.length).toBeGreaterThanOrEqual(2);
  });

  it("excludes loopback from isMixedContentWsUrl, rejects invalid ?server= without stale fallback, filters I/O in readRoomCodeFromUrl, and validates ServerWarmupController JSON & localhost skip", async () => {
    // Loopback ws:// on https: is NOT mixed content
    expect(isMixedContentWsUrl("ws://localhost:3001/ws", "https:")).toBe(false);
    expect(isMixedContentWsUrl("ws://127.0.0.1:3001/ws", "https:")).toBe(false);
    expect(isMixedContentWsUrl("ws://[::1]:3001/ws", "https:")).toBe(false);
    expect(isMixedContentWsUrl("ws://remote.example.com/ws", "https:")).toBe(true);

    // Invalid explicit ?server= does NOT silently fall back to stale sessionStorage
    const storage = createMemoryStorage({
      [WS_SERVER_STORAGE_KEY]: "wss://stale.example.com/ws",
    });
    expect(getInvalidServerParam("?server=ftp://bad.example.com")).toBe(
      "ftp://bad.example.com",
    );
    expect(
      resolveCustomServerUrl({
        search: "?server=ftp://bad.example.com",
        storage,
      }),
    ).toBe("");

    // readRoomCodeFromUrl excludes I and O (matching ROOM_CODE_ALPHABET)
    (globalThis as Record<string, unknown>).window = {
      location: { search: "?room=ABIO" },
    };
    expect(readRoomCodeFromUrl()).toBe("");
    (globalThis as Record<string, unknown>).window = {
      location: { search: "?room=WXYZ" },
    };
    expect(readRoomCodeFromUrl()).toBe("WXYZ");

    // ServerWarmupController probes localhost /health with short timeout and rejects non-{ok:true} JSON
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: false }),
      body: { cancel: vi.fn(async () => undefined) },
    }));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const warmup = new ServerWarmupController();
    warmup.startWarmup("ws://localhost:3001/ws");
    await new Promise((r) => setTimeout(r, 15));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(warmup.getSnapshot().status).toBe("unreachable");

    warmup.startWarmup("wss://remote.example.com/ws", 1);
    await new Promise((r) => setTimeout(r, 15));
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(warmup.getSnapshot().status).toBe("unreachable");
    warmup.stop();
  });

  it("closes transfer-code signature bypass, strips control chars, clamps wins <= matchesPlayed, and prevents concurrent-tab clobbering", () => {
    // 1. Forged unsigned transfer codes MUST be rejected
    const forgedFlat = `CS1.${btoa(
      encodeURIComponent(JSON.stringify({ v: 1, essence: 999999 })),
    )}`;
    expect(decodeProfileTransferCode(forgedFlat)).toBeNull();

    const forgedMissingSig = `CS1.${btoa(
      encodeURIComponent(
        JSON.stringify({
          v: 1,
          profile: {
            displayName: "Hacker",
            essence: 999999,
            unlockedSpecies: ["mole"],
            unlockedBonusGadgets: [],
            unlockedCosmetics: [],
            selectedSpecies: "mole",
            selectedColor: "#f97316",
            matchesPlayed: 1,
            wins: 1,
          },
        }),
      ),
    )}`;
    expect(decodeProfileTransferCode(forgedMissingSig)).toBeNull();

    expect(
      unwrapStoredProfileRecord(
        JSON.stringify({ displayName: "Legacy", essence: 50 }),
        { requireSigned: true },
      ),
    ).toBeNull();

    // 2. Control chars stripped & wins clamped to matchesPlayed
    const sanitized = sanitizeProfileRecord({
      displayName: "Bad\u0000\n\r\u001fName\u007f",
      essence: 120,
      matchesPlayed: 3,
      wins: 99,
    });
    expect(sanitized.displayName).toBe("BadName");
    expect(sanitized.wins).toBe(3);

    // 3. Concurrent tabs sharing storage do not clobber each other's Essence/unlocks
    const sharedStorage = createMemoryStorage();
    const tabA = new ProgressionStore(sharedStorage);
    const tabB = new ProgressionStore(sharedStorage);

    tabA.awardMatchEssence({
      finished: true,
      kos: 2,
      evoPodsCollected: 2,
      won: true,
    });
    expect(tabA.getProfile().essence).toBe(100);

    // Tab B mutates displayName with control chars -> reloads first so Tab A's 100 Essence survives!
    const afterRename = tabB.setDisplayName("Tab\x00B\x1fHero\x7f");
    expect(afterRename.displayName).toBe("TabBHero");
    expect(afterRename.essence).toBe(100);
    expect(afterRename.matchesPlayed).toBe(1);
    expect(afterRename.wins).toBe(1);

    // Forged transfer code rejected by ProgressionStore without altering stored Essence
    const importForged = tabB.importTransferCode(forgedFlat);
    expect(importForged.ok).toBe(false);
    expect(importForged.profile.essence).toBe(100);
    expect(sharedStorage.getItem(PROFILE_STORAGE_KEY)).toContain('"v":1');
  });

  it("detects protocol version mismatch in ServerWarmupController and strips control characters in GameClient handshake frames", async () => {
    (globalThis as Record<string, unknown>).window = {
      location: { protocol: "https:" },
    };

    // 1. Legacy /health payload missing protocolVersion -> version_mismatch
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, title: "Critter Siege" }),
      body: { cancel: vi.fn(async () => undefined) },
    })) as unknown as typeof fetch;

    const warmup = new ServerWarmupController();
    warmup.startWarmup("wss://legacy.example.com/ws", 1);
    await new Promise((r) => setTimeout(r, 15));
    expect(warmup.getSnapshot().status).toBe("version_mismatch");
    expect(warmup.getSnapshot().serverProtocolVersion).toBeNull();

    // 2. Mismatched integer protocolVersion -> version_mismatch with remote version captured
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        title: "Critter Siege",
        protocolVersion: PROTOCOL_VERSION + 99,
      }),
      body: { cancel: vi.fn(async () => undefined) },
    })) as unknown as typeof fetch;

    warmup.startWarmup("wss://newer.example.com/ws", 1);
    await new Promise((r) => setTimeout(r, 15));
    expect(warmup.getSnapshot().status).toBe("version_mismatch");
    expect(warmup.getSnapshot().serverProtocolVersion).toBe(
      PROTOCOL_VERSION + 99,
    );

    // 3. Matching PROTOCOL_VERSION -> ready
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        title: "Critter Siege",
        protocolVersion: PROTOCOL_VERSION,
      }),
      body: { cancel: vi.fn(async () => undefined) },
    })) as unknown as typeof fetch;

    warmup.startWarmup("wss://synced.example.com/ws", 1);
    await new Promise((r) => setTimeout(r, 15));
    expect(warmup.getSnapshot().status).toBe("ready");
    expect(warmup.getSnapshot().serverProtocolVersion).toBe(PROTOCOL_VERSION);
    warmup.stop();

    // 4. GameClient strips ASCII control characters from playerName before sending CREATE_ROOM
    installFakeBrowserSocket();
    const client = new GameClient({
      onLobbyUpdate: () => {},
      onStateSnapshot: () => {},
      onEngineEvents: () => {},
      onError: () => {},
    });
    client.connectAndCreateRoom(
      "wss://synced.example.com/ws",
      "Bad\u0000\nName\u007f",
      "mole",
    );
    const ws = FakeWebSocket.instances[0];
    expect(ws).toBeDefined();
    ws?.emitOpen();
    expect(ws?.sent.length).toBe(1);
    const firstSent = ws?.sent[0];
    expect(firstSent).toBeDefined();
    if (!firstSent) return;
    const parsedCreate = JSON.parse(firstSent) as {
      type: string;
      playerName: string;
    };
    expect(parsedCreate.type).toBe("CREATE_ROOM");
    expect(parsedCreate.playerName).toBe("BadName");
    client.disconnect();
  });

  it("reports HTTP, invalid payload, and network errors from fetchPublicRooms and clears on success", async () => {
    installFakeBrowserSocket();
    const roomErrors: Array<string | null> = [];
    const roomSnapshots: number[] = [];
    const client = new GameClient({
      onLobbyUpdate: () => {},
      onStateSnapshot: () => {},
      onEngineEvents: () => {},
      onError: () => {},
      onPublicRooms: (rooms) => roomSnapshots.push(rooms.length),
      onPublicRoomsError: (msg) => roomErrors.push(msg),
    });

    // 1. Missing/invalid WS URL -> reports configuration error
    await client.fetchPublicRooms("");
    expect(roomErrors.at(-1)).toContain("No multiplayer room server");

    // 2. Non-OK HTTP status (e.g. 403 Forbidden from proxy)
    globalThis.fetch = vi.fn(async () => ({
      ok: false,
      status: 403,
      json: async () => ({}),
    })) as unknown as typeof fetch;
    await client.fetchPublicRooms("ws://localhost:3000/ws");
    expect(roomErrors.at(-1)).toContain("HTTP 403");

    // 3. Invalid JSON shape (e.g. SPA fallback HTML or malformed response)
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, rooms: "not-an-array" }),
    })) as unknown as typeof fetch;
    await client.fetchPublicRooms("ws://localhost:3000/ws");
    expect(roomErrors.at(-1)).toContain("invalid");

    // 4. Network error
    globalThis.fetch = vi.fn(async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    await client.fetchPublicRooms("ws://localhost:3000/ws");
    expect(roomErrors.at(-1)).toContain("Unable to reach room server");

    // 5. Recovery on valid 200 JSON clears error and emits rooms
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, rooms: [] }),
    })) as unknown as typeof fetch;
    const rooms = await client.fetchPublicRooms("ws://localhost:3000/ws");
    expect(rooms).toEqual([]);
    expect(roomErrors.at(-1)).toBeNull();
    expect(roomSnapshots).toEqual([0]);

    // 6. getOnlineWsUrl exposes the targeted WS endpoint for diagnostics
    client.connectAndCreateRoom("ws://localhost:3000/ws", "Mole", "mole");
    expect(client.getOnlineWsUrl()).toBe("ws://localhost:3000/ws");
    client.disconnect();
    expect(client.getOnlineWsUrl()).toBeNull();
  });

  it("detects pre-PR #7 legacy servers lacking ready fields, suppresses PING disconnect loops & SET_READY/CHARGE_START, and unlocks START_MATCH", () => {
    vi.useFakeTimers();
    installFakeBrowserSocket();
    const lobbies: LobbyViewState[] = [];
    const errors: string[] = [];
    const client = new GameClient({
      onLobbyUpdate: (lobby) => lobbies.push(lobby),
      onStateSnapshot: () => {},
      onEngineEvents: () => {},
      onError: (msg) => errors.push(msg),
    });

    client.connectAndCreateRoom("wss://legacy.example.com/ws", "ModCode", "glider_squirrel");
    const ws = FakeWebSocket.instances[0];
    expect(ws).toBeDefined();
    ws?.emitOpen();
    ws?.emitMessage({
      type: "ROOM_JOINED",
      roomCode: "SKTR",
      playerId: "p1",
      reconnectToken: "tok-legacy",
      hostId: "p1",
      lobby: {
        roomCode: "SKTR",
        hostId: "p1",
        theme: "emerald_spire",
        mode: "ffa",
        botCount: 0,
        started: false,
        // Legacy pre-PR #7 server omits `ready` on every player
        players: [
          {
            id: "p1",
            name: "ModCode",
            species: "glider_squirrel",
            team: "A",
            isBot: false,
            connected: true,
          },
          {
            id: "p2",
            name: "Billybob",
            species: "armadillo",
            team: "B",
            isBot: false,
            connected: true,
          },
        ],
      },
    });

    const latestLobby = lobbies.at(-1);
    expect(latestLobby?.supportsReadyCheck).toBe(false);
    expect(latestLobby?.maxRounds).toBeUndefined();

    // Advance well past PING interval + timeout -> no PING sent and socket remains open!
    vi.advanceTimersByTime(
      PING_HEARTBEAT_INTERVAL_MS + PING_HEARTBEAT_TIMEOUT_MS + 5_000,
    );
    expect(ws?.closed).toBe(false);
    expect(
      ws?.sent.some((raw) => (JSON.parse(raw) as { type: string }).type === "PING"),
    ).toBe(false);

    // SET_READY, CHARGE_START, and END_RETREAT are suppressed so no INVALID_MESSAGE spam occurs
    const sentBefore = ws?.sent.length ?? 0;
    client.sendSetReady(true);
    client.sendChargeStart("gale_mortar");
    client.sendEndRetreat();
    expect(ws?.sent.length).toBe(sentBefore);

    // Host can still launch directly with START_MATCH
    client.startOnlineMatch();
    expect(
      ws?.sent.some(
        (raw) => (JSON.parse(raw) as { type: string }).type === "START_MATCH",
      ),
    ).toBe(true);

    // Disconnecting on a pre-PR #7 legacy server closes cleanly without sending unsupported LEAVE_ROOM
    client.disconnect(false);
    expect(
      ws?.sent.some(
        (raw) => (JSON.parse(raw) as { type: string }).type === "LEAVE_ROOM",
      ),
    ).toBe(false);
    expect(errors).toEqual([]);
  });

  it("handles mid-gen PING rejection silently, falls back reactively on SET_READY INVALID_MESSAGE, and keeps v2 Ready Up & PING/PONG active", () => {
    vi.useFakeTimers();
    installFakeBrowserSocket();

    // 1. Mid-generation server (PR #7–#10): sends boolean `ready` (supportsReadyCheck=true) but rejects PING
    const midLobbies: LobbyViewState[] = [];
    const midErrors: string[] = [];
    const midClient = new GameClient({
      onLobbyUpdate: (lobby) => midLobbies.push(lobby),
      onStateSnapshot: () => {},
      onEngineEvents: () => {},
      onError: (msg) => midErrors.push(msg),
    });

    midClient.connectAndCreateRoom("wss://midgen.example.com/ws", "Host", "mole");
    const wsMid = FakeWebSocket.instances[0];
    expect(wsMid).toBeDefined();
    wsMid?.emitOpen();
    wsMid?.emitMessage({
      type: "ROOM_JOINED",
      roomCode: "MIDG",
      playerId: "p1",
      reconnectToken: "tok-mid",
      hostId: "p1",
      lobby: {
        roomCode: "MIDG",
        hostId: "p1",
        theme: "emerald_spire",
        mode: "ffa",
        botCount: 0,
        started: false,
        players: [
          {
            id: "p1",
            name: "Host",
            species: "mole",
            team: "A",
            isBot: false,
            connected: true,
            ready: false,
          },
        ],
      },
    });
    expect(midLobbies.at(-1)?.supportsReadyCheck).toBe(true);

    // First PING fires after interval -> server replies with legacy INVALID_MESSAGE
    vi.advanceTimersByTime(PING_HEARTBEAT_INTERVAL_MS);
    expect(
      wsMid?.sent.filter((raw) => (JSON.parse(raw) as { type: string }).type === "PING"),
    ).toHaveLength(1);
    wsMid?.emitMessage({
      type: "ERROR",
      code: "INVALID_MESSAGE",
      message: "Message failed protocol validation.",
    });

    // No error toast/banner surfaced, no further PINGs sent, socket stays open past timeout!
    expect(midErrors).toEqual([]);
    vi.advanceTimersByTime(
      PING_HEARTBEAT_INTERVAL_MS * 2 + PING_HEARTBEAT_TIMEOUT_MS,
    );
    expect(wsMid?.closed).toBe(false);
    expect(
      wsMid?.sent.filter((raw) => (JSON.parse(raw) as { type: string }).type === "PING"),
    ).toHaveLength(1);

    // Reactive SET_READY fallback: if SET_READY is rejected with INVALID_MESSAGE, unlock Launch Match & emit clear error
    midClient.sendSetReady(true);
    expect(
      wsMid?.sent.some(
        (raw) => (JSON.parse(raw) as { type: string }).type === "SET_READY",
      ),
    ).toBe(true);
    wsMid?.emitMessage({
      type: "ERROR",
      code: "INVALID_MESSAGE",
      message: "Message failed protocol validation.",
    });
    expect(midLobbies.at(-1)?.supportsReadyCheck).toBe(false);
    expect(midErrors.at(-1)).toContain("does not support Ready Up");
    midClient.disconnect();

    // 2. Modern v2 server: Ready Up + PING/PONG RTT heartbeat continue working normally
    const v2Lobbies: LobbyViewState[] = [];
    const v2Statuses: ConnectionStatusEvent[] = [];
    const v2Client = new GameClient({
      onLobbyUpdate: (lobby) => v2Lobbies.push(lobby),
      onStateSnapshot: () => {},
      onEngineEvents: () => {},
      onError: () => {},
      onConnectionStatus: (s) => v2Statuses.push(s),
    });

    v2Client.connectAndCreateRoom("wss://v2.example.com/ws", "Host", "mole");
    const wsV2 = FakeWebSocket.instances[1];
    expect(wsV2).toBeDefined();
    wsV2?.emitOpen();
    wsV2?.emitMessage({
      type: "ROOM_JOINED",
      roomCode: "VTWQ",
      playerId: "p1",
      reconnectToken: "tok-v2",
      hostId: "p1",
      lobby: {
        roomCode: "VTWQ",
        hostId: "p1",
        theme: "emerald_spire",
        mode: "ffa",
        botCount: 0,
        started: false,
        players: [
          {
            id: "p1",
            name: "Host",
            species: "mole",
            team: "A",
            isBot: false,
            connected: true,
            ready: false,
          },
        ],
      },
    });
    expect(v2Lobbies.at(-1)?.supportsReadyCheck).toBe(true);

    v2Client.sendSetReady(true);
    expect(
      wsV2?.sent.some((raw) => {
        const parsed = JSON.parse(raw) as { type: string; ready?: boolean };
        return parsed.type === "SET_READY" && parsed.ready === true;
      }),
    ).toBe(true);

    vi.advanceTimersByTime(PING_HEARTBEAT_INTERVAL_MS);
    const pingFrame = wsV2?.sent
      .map((raw) => JSON.parse(raw) as { type: string; clientTimeMs?: number })
      .find((m) => m.type === "PING");
    expect(pingFrame).toBeDefined();
    wsV2?.emitMessage({
      type: "PONG",
      clientTimeMs: pingFrame?.clientTimeMs ?? Date.now(),
      serverTimeMs: Date.now(),
    });
    expect(v2Statuses.some((s) => s.state === "connected" && s.rttMs !== undefined)).toBe(true);
    v2Client.disconnect();
  });

  it("supports Protocol v3 GameClient methods (quickMatch, sendRetreatBrace, sendGauntletAdvance, HOST_TRANSFERRED) and clean v2 legacy fallback", async () => {
    (globalThis as Record<string, unknown>).window = {
      location: { protocol: "https:" },
    };

    // 1. ServerWarmupController accepts legacy v2 (>= 2) as ready with supportsProtocolV3: false
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        title: "Critter Siege",
        protocolVersion: LEGACY_PROTOCOL_VERSION,
      }),
      body: { cancel: vi.fn(async () => undefined) },
    })) as unknown as typeof fetch;

    const warmup = new ServerWarmupController();
    warmup.startWarmup("wss://legacy-v2.example.com/ws", 1);
    await new Promise((r) => setTimeout(r, 15));
    expect(warmup.getSnapshot().status).toBe("ready");
    expect(warmup.getSnapshot().serverProtocolVersion).toBe(LEGACY_PROTOCOL_VERSION);
    expect(warmup.getSnapshot().supportsProtocolV3).toBe(false);
    expect(warmup.getSnapshot().legacyFallback).toBe(true);
    warmup.stop();

    // 2. GameClient on Protocol v3 sends QUICK_MATCH, RETREAT_BRACE, GAUNTLET_ADVANCE & handles HOST_TRANSFERRED
    installFakeBrowserSocket();
    const lobbies: LobbyViewState[] = [];
    const errors: string[] = [];
    const hostTransfers: HostTransferredPayload[] = [];
    const client = new GameClient({
      onLobbyUpdate: (lobby) => lobbies.push(lobby),
      onStateSnapshot: () => {},
      onEngineEvents: () => {},
      onError: (msg) => errors.push(msg),
      onHostTransferred: (ev) => hostTransfers.push(ev),
    });

    const v3Caps = client.setServerProtocolVersion(PROTOCOL_VERSION);
    expect(v3Caps.supportsProtocolV3).toBe(true);
    expect(v3Caps.supportsGauntletCoop).toBe(true);
    expect(v3Caps.supportsQuickMatch).toBe(true);
    expect(v3Caps.supportsRetreatBrace).toBe(true);
    expect(v3Caps.legacyFallbackMessage).toBeNull();

    // deriveRoomsApiUrlFromWs supports optional ?mode= filter
    expect(
      deriveRoomsApiUrlFromWs("wss://v3.example.com/ws", "gauntlet"),
    ).toBe("https://v3.example.com/api/rooms?mode=gauntlet");

    client.connectAndQuickMatch(
      "wss://v3.example.com/ws",
      "CoopHero",
      "mole",
      "gauntlet",
    );
    const ws = FakeWebSocket.instances[0];
    expect(ws).toBeDefined();
    ws?.emitOpen();
    expect(JSON.parse(ws?.sent[0] ?? "{}")).toEqual({
      type: "QUICK_MATCH",
      name: "CoopHero",
      species: "mole",
      mode: "gauntlet",
    });

    ws?.emitMessage({
      type: "ROOM_JOINED",
      roomCode: "GNTL",
      playerId: "p1",
      reconnectToken: "tok-gntl",
      hostId: "p1",
      lobby: {
        roomCode: "GNTL",
        hostId: "p1",
        theme: "emerald_spire",
        mode: "gauntlet",
        botCount: 0,
        started: false,
        players: [
          {
            id: "p1",
            name: "CoopHero",
            species: "mole",
            team: "A",
            isBot: false,
            connected: true,
            ready: true,
          },
          {
            id: "p2",
            name: "CoopAlly",
            species: "badger",
            team: "A",
            isBot: false,
            connected: true,
            ready: true,
          },
        ],
      },
    });
    expect(lobbies.at(-1)?.supportsProtocolV3).toBe(true);
    expect(lobbies.at(-1)?.supportsGauntletCoop).toBe(true);

    client.sendRetreatBrace();
    client.sendGauntletAdvance();
    const sentTypes = (ws?.sent ?? []).map(
      (raw) => (JSON.parse(raw) as { type: string }).type,
    );
    expect(sentTypes).toContain("RETREAT_BRACE");
    expect(sentTypes).toContain("GAUNTLET_ADVANCE");

    // HOST_TRANSFERRED updates lobbyView and notifies callback
    ws?.emitMessage({
      type: "HOST_TRANSFERRED",
      newHostId: "p2",
      newHostName: "CoopAlly",
      lobby: {
        roomCode: "GNTL",
        hostId: "p2",
        theme: "emerald_spire",
        mode: "gauntlet",
        botCount: 0,
        started: false,
        players: [
          {
            id: "p2",
            name: "CoopAlly",
            species: "badger",
            team: "A",
            isBot: false,
            connected: true,
            ready: true,
          },
        ],
      },
    });
    expect(hostTransfers).toHaveLength(1);
    expect(hostTransfers[0]?.newHostId).toBe("p2");
    expect(hostTransfers[0]?.newHostName).toBe("CoopAlly");
    expect(lobbies.at(-1)?.hostId).toBe("p2");
    expect(errors).toEqual([]);

    // 3. Downgrading to Protocol v2 blocks v3-only actions with clear fallback messages & falls back quickMatch FFA -> QUICK_PLAY
    const v2Caps = client.setServerProtocolVersion(LEGACY_PROTOCOL_VERSION);
    expect(v2Caps.supportsProtocolV3).toBe(false);
    expect(v2Caps.supportsGauntletCoop).toBe(false);
    expect(v2Caps.supportsQuickMatch).toBe(false);
    expect(v2Caps.supportsRetreatBrace).toBe(false);
    expect(v2Caps.legacyFallbackMessage).toContain("Protocol v2");

    const countBeforeV2 = ws?.sent.length ?? 0;
    client.sendRetreatBrace();
    client.sendGauntletAdvance();
    expect(ws?.sent.length).toBe(countBeforeV2);
    expect(errors.some((e) => e.includes("Retreat Brace"))).toBe(true);
    expect(errors.some((e) => e.includes("Gauntlet"))).toBe(true);

    client.quickMatch("ClassicHero", "mole", "ffa", "wss://legacy-v2.example.com/ws");
    const wsFallback = FakeWebSocket.instances[1];
    wsFallback?.emitOpen();
    expect(JSON.parse(wsFallback?.sent[0] ?? "{}")).toEqual({
      type: "QUICK_PLAY",
      playerName: "ClassicHero",
      species: "mole",
      mode: "ffa",
    });

    client.disconnect();
  });

  it("deterministically interpolates remote critter poses across jitter, shortest-arc ±π yaw, bounded dead reckoning, and stage resets", () => {
    // 1. Shortest-arc angle blending across ±π wraparound
    const midAngle = interpolateAngleShortestArc(Math.PI - 0.1, -Math.PI + 0.1, 0.5);
    expect(Math.abs(Math.sin(midAngle))).toBeLessThan(1e-6);
    expect(Math.cos(midAngle)).toBeCloseTo(-1, 5);

    // 2. interpolateCritterPose blends linearly within threshold and snaps on large teleports
    const fromPose = {
      position: { x: 10, y: 5, z: 10 },
      velocity: { x: 2, y: 0, z: 0 },
      yaw: 0,
      pitch: 0.1,
    };
    const toPose = {
      position: { x: 14, y: 7, z: 10 },
      velocity: { x: 4, y: 0, z: 0 },
      yaw: 1.0,
      pitch: 0.5,
    };
    const half = interpolateCritterPose(fromPose, toPose, 0.5);
    expect(half.position).toEqual({ x: 12, y: 6, z: 10 });
    expect(half.yaw).toBeCloseTo(0.5, 5);
    expect(half.pitch).toBeCloseTo(0.3, 5);

    const teleportPose = {
      position: { x: 40, y: 12, z: 40 },
      velocity: { x: 0, y: 0, z: 0 },
      yaw: 2.0,
      pitch: 0,
    };
    const snapped = interpolateCritterPose(fromPose, teleportPose, 0.25, {
      snapDistanceM: 12,
    });
    expect(snapped.position).toEqual(teleportPose.position);

    // 3. RemoteStateInterpolator buffers snapshots with jitter delay, dead-reckons safely, and resets on stage change
    const interp = new RemoteStateInterpolator({
      interpolationDelayMs: 100,
      maxExtrapolationMs: 120,
      snapDistanceM: 12,
    });

    const makeSnap = (
      round: number,
      theme: MatchState["theme"],
      x: number,
      vx: number,
      yaw: number,
    ): MatchState => ({
      matchId: "m-interp",
      roomCode: "INTR",
      seed: 12,
      theme,
      mode: "gauntlet",
      mapScale: "duel",
      phase: "ACTIVE",
      round,
      maxRounds: 4,
      turnNumber: 1,
      activeCritterId: "p2",
      activePlayerId: "p2",
      phaseTimerMs: 20_000,
      phaseTimeRemainingSec: 20,
      waterLevel: 1.5,
      floodTargetWaterLevel: null,
      matchEndReason: null,
      wind: { x: 0, y: 0, z: 0 },
      critters: [
        {
          id: "p2",
          name: "RemoteAlly",
          species: "badger",
          isBot: false,
          team: "A",
          seatIndex: 1,
          connected: true,
          position: { x, y: 8, z: 20 },
          velocity: { x: vx, y: 0, z: 0 },
          yaw,
          pitch: 0,
          hp: 150,
          maxHp: 150,
          moveStamina: 100,
          maxMoveDistance: 14,
          alive: true,
          evoCharge: 0,
          pendingEvoDraft: false,
          equipped: {},
          apex: null,
          coins: 50,
          loadout: ["gale_mortar"],
          gadgetCharges: {
            gale_mortar: null,
            quake_club: null,
            vine_grapple: 0,
            spore_burst: 0,
            burrow_bore: 0,
            seeker_firefly: 0,
            gravity_mine: 0,
            shock_magnet: 0,
            mend_brew: 0,
            napalm_bomb: 0,
            thunder_barrage: 0,
            meteor_swarm: 0,
            singularity_rift: 0,
            acorn_nuke: 0,
          },
          speciesSkillId: "boulder_hurl",
          speciesSkillCharges: 1,
          mendBrewPurchasedThisRound: 0,
          kills: 0,
          damageDealt: 0,
          podsCollected: 0,
          score: 0,
          droneNudgeUsedThisTurn: false,
          retreatBurrowUsedThisTurn: false,
          skyBomberDropUsedThisTurn: false,
          grappleUsedThisTurn: false,
          colorIndex: 1,
          color: "#38bdf8",
        },
      ],
      evoPods: [],
      pendingDrafts: [],
      carveLog: [],
      scores: {},
      teamScores: { A: 0, B: 0 },
      winnerId: null,
      winnerTeam: null,
      roundWinners: [],
    });

    interp.pushSnapshot(makeSnap(1, "emerald_spire", 10, 4, 0), 1000);
    interp.pushSnapshot(makeSnap(1, "emerald_spire", 14, 4, 0.8), 1100);

    // At renderTime 1150 -> targetTime 1050 -> exact midpoint between t=1000 and t=1100
    const mid = interp.sample("p2", 1150);
    expect(mid?.position.x).toBeCloseTo(12, 4);
    expect(mid?.yaw).toBeCloseTo(0.4, 4);

    // At renderTime 1260 -> targetTime 1160 (60ms past last snapshot) -> bounded dead reckoning smoothly advances x > 14
    const extrap = interp.sample("p2", 1260);
    expect(extrap?.position.x).toBeGreaterThan(14);
    expect(extrap?.position.x).toBeLessThanOrEqual(16);

    // Gauntlet Stage 1 -> Stage 2 resets history cleanly so no stale Stage-1 blend occurs
    interp.pushSnapshot(makeSnap(2, "canyon_arch", 15, 0, 1.5), 1300);
    const stage2Pose = interp.sample("p2", 1320);
    expect(stage2Pose?.position.x).toBeCloseTo(15, 4);
    expect(stage2Pose?.yaw).toBeCloseTo(1.5, 4);
  });
});

