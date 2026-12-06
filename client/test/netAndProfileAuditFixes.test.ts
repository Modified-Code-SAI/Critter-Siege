import { afterEach, describe, expect, it, vi } from "vitest";
import type { MatchState } from "@critter/shared";
import {
  GameClient,
  MAX_AUTO_RECONNECT_ATTEMPTS,
  RECONNECT_STORAGE_KEY,
} from "../src/net/gameClient.js";
import {
  isMixedContentWsUrl,
  normalizeServerWsUrl,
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

    // Queue multiple MOVE_STATE messages while CONNECTING -> should coalesce to the latest one
    client.sendMove({ x: 1, y: 2, z: 3 }, 0.1, 0);
    client.sendMove({ x: 4, y: 5, z: 6 }, 0.5, 0.2);
    ws1.emitOpen();

    const parsedSent = ws1.sent.map((raw) => JSON.parse(raw) as { type: string; yaw?: number });
    expect(parsedSent.map((m) => m.type)).toEqual(["CREATE_ROOM", "MOVE_STATE"]);
    expect(parsedSent[1]?.yaw).toBe(0.5);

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
      roundClock: "blitz",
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

  it("guards ServerWarmupController against stale in-flight probes after stop() or restart()", async () => {
    (globalThis as Record<string, unknown>).window = {};
    const pendingResolvers: Array<(res: { ok: boolean }) => void> = [];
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
    pendingResolvers[0]?.({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(warmup.getSnapshot().status).toBe("waking");
    expect(warmup.getSnapshot().healthUrl).toBe("https://second.example.com/health");

    // Stop before second fetch resolves -> stale second fetch MUST also be ignored!
    warmup.stop();
    pendingResolvers[1]?.({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(warmup.getSnapshot().status).toBe("waking");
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
});
