import type { DailySiegePuzzleSpec } from "../game/dailySiegePuzzle.js";
import { isMixedContentWsUrl, resolveWsUrl } from "./serverUrl.js";
import {
  RemoteStateInterpolator,
  interpolateAngleShortestArc,
  interpolateCritterPose,
  type CritterPose,
  type RemoteStateInterpolatorOptions,
} from "./remoteStateInterpolator.js";
import {
  LEGACY_PROTOCOL_VERSION,
  MatchEngine,
  PLAYER_COLOR_PALETTE,
  PROTOCOL_VERSION,
  buildSafeBotFallbackFire,
  chooseBotMutationPick,
  chooseBotShopPurchase,
  chooseBotStartingLoadout,
  parseServerMessage,
  planBotDroneNudge,
  planBotRetreat,
  planBotTurn,
  SDF_DIMS,
  type BotDifficulty,
  type BotPlan,
  type ClientMessage,
  type EmoteId,
  type EngineEvent,
  type GadgetId,
  type GameMode,
  type HardpointSlot,
  type LobbyState,
  type MapScaleChoice,
  type MatchCombatBonusProfile,
  type MatchConfig,
  type MatchPlayerSeed,
  type MatchState,
  type MutationId,
  type PublicRoomSummary,
  type RoundCountChoice,
  type ServerMessage,
  type SpeciesId,
  type TeamId,
  type ThemeId,
  type Vec3,
} from "@critter/shared";

export {
  RemoteStateInterpolator,
  interpolateAngleShortestArc,
  interpolateCritterPose,
  type CritterPose,
  type RemoteStateInterpolatorOptions,
};

/** Maximum automatic mid-match WebSocket reconnect retries before surfacing disconnect error. */
export const MAX_AUTO_RECONNECT_ATTEMPTS = 3;

/** Timeout (ms) before aborting a stalled WebSocket CONNECTING handshake. */
export const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

/** Interval (ms) between application-level PING/PONG RTT heartbeats on active online sessions. */
export const PING_HEARTBEAT_INTERVAL_MS = 8_000;

/** Max wait (ms) for a PONG reply before treating an online socket as silently dead and reconnecting. */
export const PING_HEARTBEAT_TIMEOUT_MS = 18_000;

/** WebSocket close codes that indicate permanent rejection or superseded sessions (never auto-retried). */
export const NON_RETRYABLE_WS_CLOSE_CODES: ReadonlySet<number> = new Set([
  1008,
  1009,
  4001,
  4002,
]);

const TERMINAL_JOIN_ERROR_CODES: ReadonlySet<string> = new Set([
  "ROOM_NOT_FOUND",
  "INVALID_RECONNECT_TOKEN",
  "ROOM_FULL",
  "SPECTATORS_FULL",
  "KICKED",
  "MATCH_ALREADY_STARTED",
  "SERVER_BUSY",
  "TOO_MANY_ROOMS",
  "RATE_LIMITED",
]);

/** SessionStorage key for automatic WebSocket room reconnect after page refresh. */
export const RECONNECT_STORAGE_KEY = "critter_siege_reconnect_v1";

/** Negotiated or detected multiplayer server protocol capabilities (Protocol v3 + legacy v2 fallback). */
export interface ProtocolCapabilities {
  serverProtocolVersion: number;
  supportsReadyCheck: boolean;
  supportsProtocolV3: boolean;
  supportsGauntletCoop: boolean;
  supportsQuickMatch: boolean;
  supportsRetreatBrace: boolean;
  legacyFallbackMessage: string | null;
}

/** Online WebSocket connection status updates surfaced to HUD/main. */
export interface ConnectionStatusEvent {
  state: "connected" | "reconnecting" | "disconnected";
  attempt?: number;
  maxAttempts?: number;
  message?: string;
  rttMs?: number;
}

/** Unified lobby view state consumed by the Critter Siege HUD. */
export interface LobbyViewState {
  mode: "sandbox" | "online";
  roomCode: string | null;
  playerId: string | null;
  hostId: string | null;
  gameMode: GameMode;
  theme: ThemeId;
  mapScale?: MapScaleChoice;
  maxRounds?: RoundCountChoice;
  botCount: number;
  botDifficulty?: BotDifficulty;
  isPublic?: boolean;
  isSpectator?: boolean;
  spectatorCount?: number;
  supportsReadyCheck?: boolean;
  serverProtocolVersion?: number;
  supportsProtocolV3?: boolean;
  supportsGauntletCoop?: boolean;
  supportsQuickMatch?: boolean;
  supportsRetreatBrace?: boolean;
  players: Array<{
    id: string;
    name: string;
    species: SpeciesId;
    team: 0 | 1;
    color: string;
    isBot: boolean;
    connected: boolean;
    ready?: boolean;
  }>;
  bonusGadget: GadgetId | null;
  startingLoadout?: GadgetId[];
  connected: boolean;
  error: string | null;
}

/** Emote callout payload delivered by GameClient callbacks. */
export type EmoteEventPayload = Extract<ServerMessage, { type: "EMOTE_EVENT" }>;

/** Team ping payload delivered by GameClient callbacks. */
export type TeamPingEventPayload = Extract<
  ServerMessage,
  { type: "TEAM_PING_EVENT" }
>;

/** Automatic or manual host authority transfer payload delivered by GameClient callbacks. */
export type HostTransferredPayload = Extract<
  ServerMessage,
  { type: "HOST_TRANSFERRED" }
>;

/** Event hooks raised by GameClient for HUD and 3D scene synchronization. */
export interface GameClientCallbacks {
  onLobbyUpdate: (lobby: LobbyViewState) => void;
  onStateSnapshot: (state: MatchState) => void;
  onEngineEvents: (events: EngineEvent[]) => void;
  onError: (msg: string) => void;
  onConnectionStatus?: (status: ConnectionStatusEvent) => void;
  onPublicRooms?: (rooms: PublicRoomSummary[]) => void;
  onPublicRoomsError?: (msg: string | null) => void;
  onEmoteEvent?: (event: EmoteEventPayload) => void;
  onTeamPingEvent?: (event: TeamPingEventPayload) => void;
  onHostTransferred?: (event: HostTransferredPayload) => void;
  onSpectatorJoined?: (info: {
    roomCode: string;
    spectatorId: string;
    lobby: LobbyViewState;
  }) => void;
  onMatchConfigReady?: (config: MatchConfig) => void;
  onRecordedAction?: (
    round: number,
    turnNumber: number,
    actorId: string | null,
    action: ClientMessage,
  ) => void;
}

/** Configuration payload for starting an instant local Play-vs-Bots sandbox match. */
export interface SandboxConfig {
  playerName: string;
  species: SpeciesId;
  color: string;
  gameMode: GameMode;
  theme: ThemeId;
  mapScale?: MapScaleChoice;
  maxRounds?: RoundCountChoice;
  botCount: number;
  botDifficulty?: BotDifficulty;
  bonusGadget: GadgetId | null;
  startingLoadout?: GadgetId[];
  playerCombatBonuses?: MatchCombatBonusProfile;
}

/** Lobby configuration update sent by a room host or participant. */
export interface LobbyConfigUpdate {
  theme?: ThemeId;
  mode?: GameMode;
  mapScale?: MapScaleChoice;
  maxRounds?: RoundCountChoice;
  botCount?: number;
  botDifficulty?: BotDifficulty;
  isPublic?: boolean;
  species?: SpeciesId;
  team?: 0 | 1 | TeamId;
  color?: string;
  bonusGadget?: GadgetId | null;
  startingLoadout?: GadgetId[];
}

interface StoredReconnectSession {
  roomCode: string;
  playerId: string;
  reconnectToken: string;
}

const BOT_POOL: ReadonlyArray<{ species: SpeciesId; name: string }> = [
  { species: "mole", name: "Digby (Bot)" },
  { species: "norway_rat", name: "Pip (Bot)" },
  { species: "badger", name: "Bramble (Bot)" },
  { species: "glider_squirrel", name: "Zephyr (Bot)" },
  { species: "hedgehog", name: "Thistle (Bot)" },
  { species: "armadillo", name: "Tumble (Bot)" },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readReconnectSession(): StoredReconnectSession | null {
  try {
    if (typeof sessionStorage === "undefined") {
      return null;
    }
    const raw = sessionStorage.getItem(RECONNECT_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return null;
    }
    if (
      typeof parsed.roomCode === "string" &&
      typeof parsed.playerId === "string" &&
      typeof parsed.reconnectToken === "string" &&
      parsed.roomCode.length === 4 &&
      parsed.playerId.length > 0 &&
      parsed.reconnectToken.length > 0
    ) {
      return {
        roomCode: parsed.roomCode.toUpperCase(),
        playerId: parsed.playerId,
        reconnectToken: parsed.reconnectToken,
      };
    }
  } catch {
    // Ignore storage read errors in restricted environments
  }
  return null;
}

function saveReconnectSession(session: StoredReconnectSession): void {
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(RECONNECT_STORAGE_KEY, JSON.stringify(session));
    }
  } catch {
    // Ignore storage write errors
  }
}

function clearReconnectSession(): void {
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.removeItem(RECONNECT_STORAGE_KEY);
    }
  } catch {
    // Ignore storage delete errors
  }
}

function decodeServerWireMessage(raw: string): ServerMessage | null {
  try {
    return parseServerMessage(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Derive the HTTP(S) `/api/rooms` endpoint URL from a WebSocket room server URL (with optional `?mode=` filter). */
export function deriveRoomsApiUrlFromWs(
  wsUrl: string,
  mode?: GameMode,
): string | null {
  try {
    const parsed = new URL(wsUrl);
    if (parsed.protocol === "wss:") {
      parsed.protocol = "https:";
    } else if (parsed.protocol === "ws:") {
      parsed.protocol = "http:";
    } else if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    parsed.pathname = "/api/rooms";
    parsed.search = mode ? `?mode=${encodeURIComponent(mode)}` : "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return null;
  }
}

function detectReadyCheckSupport(
  lobby: LobbyState,
  fallback: boolean,
): boolean {
  if (lobby.players.length === 0) {
    return fallback;
  }
  return lobby.players.some((p) => typeof p.ready === "boolean");
}

function mapLobbyToView(
  lobby: LobbyState,
  playerId: string | null,
  connected: boolean,
  error: string | null,
  isSpectator = false,
  supportsReadyCheck = true,
  capabilities?: ProtocolCapabilities,
): LobbyViewState {
  const localPlayer = lobby.players.find((p) => p.id === playerId);
  return {
    mode: "online",
    roomCode: lobby.roomCode,
    playerId,
    hostId: lobby.hostId,
    gameMode: lobby.mode,
    theme: lobby.theme,
    mapScale: lobby.mapScale ?? "auto",
    ...(lobby.maxRounds !== undefined
      ? { maxRounds: lobby.maxRounds }
      : supportsReadyCheck
        ? { maxRounds: 5 }
        : {}),
    botCount: lobby.botCount,
    botDifficulty: lobby.botDifficulty ?? "tactical",
    isPublic: lobby.isPublic ?? false,
    isSpectator,
    supportsReadyCheck,
    ...(capabilities !== undefined
      ? {
          serverProtocolVersion: capabilities.serverProtocolVersion,
          supportsProtocolV3: capabilities.supportsProtocolV3,
          supportsGauntletCoop: capabilities.supportsGauntletCoop,
          supportsQuickMatch: capabilities.supportsQuickMatch,
          supportsRetreatBrace: capabilities.supportsRetreatBrace,
        }
      : {}),
    ...(lobby.spectatorCount !== undefined
      ? { spectatorCount: lobby.spectatorCount }
      : {}),
    players: lobby.players.map((p, idx) => ({
      id: p.id,
      name: p.name,
      species: p.species,
      team: p.team === "B" ? 1 : 0,
      color:
        p.color ??
        PLAYER_COLOR_PALETTE[idx % PLAYER_COLOR_PALETTE.length] ??
        "#f97316",
      isBot: p.isBot,
      connected: p.connected,
      ready: p.ready ?? p.isBot,
    })),
    bonusGadget: localPlayer?.bonusGadget ?? null,
    ...(localPlayer?.startingLoadout !== undefined
      ? { startingLoadout: [...localPlayer.startingLoadout] }
      : {}),
    connected,
    error,
  };
}

/**
 * Unified Critter Siege game transport supporting both zero-latency local
 * Play-vs-Bots sandbox matches and online 4-letter WebSocket multiplayer rooms.
 */
export class GameClient {
  private readonly callbacks: GameClientCallbacks;

  private mode: "sandbox" | "online" | null = null;
  private playerId: string | null = null;
  private lobbyView: LobbyViewState | null = null;
  private lastState: MatchState | null = null;

  // Local Sandbox runtime
  private sandboxEngine: MatchEngine | null = null;
  private sandboxBotDifficulty: BotDifficulty = "tactical";
  private sandboxTickTimer: ReturnType<typeof setInterval> | null = null;
  private sandboxLastTickMs = 0;
  private sandboxLastSnapMs = 0;
  private sandboxBotTurnKey: string | null = null;
  private sandboxBotMovedTurnKey: string | null = null;
  private sandboxBotPendingPlan: {
    turnKey: string;
    botId: string;
    plan: BotPlan;
  } | null = null;
  private sandboxBotMoveTimer: ReturnType<typeof setTimeout> | null = null;
  private sandboxBotFireTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly sandboxBotDraftTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private sandboxPaused = false;
  private sandboxTurnClockFrozen = false;

  // Online WebSocket runtime
  private ws: WebSocket | null = null;
  private wsConnected = false;
  private onlineWsUrl: string | null = null;
  private spectatorMode = false;
  private spectatorSession: { roomCode: string; playerName: string } | null =
    null;
  private explicitDisconnect = false;
  private hasJoinedCurrentSession = false;
  private isReconnectAttempt = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingIntervalTimer: ReturnType<typeof setInterval> | null = null;
  private pingTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private lastRttMs: number | null = null;
  private pendingOpenMessages: ClientMessage[] = [];
  private serverProtocolVersion: number = PROTOCOL_VERSION;
  private configuredServerProtocolVersion: number | null = null;
  private serverSupportsReadyCheck = true;
  private serverSupportsProtocolV3 = true;
  private serverSupportsGauntletCoop = true;
  private serverSupportsQuickMatch = true;
  private serverSupportsRetreatBrace = true;
  private legacyFallbackMessage: string | null = null;
  private serverSupportsPing = true;
  private receivedPongOnSocket = false;
  private pingInFlight = false;
  private awaitingReadyAck = false;
  private pendingV3MessageType:
    | "RETREAT_BRACE"
    | "GAUNTLET_ADVANCE"
    | "QUICK_MATCH"
    | null = null;
  private pendingQuickMatchFallback: {
    name: string;
    species: SpeciesId;
    mode?: GameMode;
  } | null = null;
  private readonly remoteInterpolator = new RemoteStateInterpolator();

  public constructor(callbacks: GameClientCallbacks) {
    this.callbacks = callbacks;
  }

  /** Return the local player's seat ID (`p1` in sandbox or assigned server seat ID). */
  public getPlayerId(): string | null {
    return this.playerId;
  }

  /** Return true when connected as a read-only live match spectator. */
  public isSpectator(): boolean {
    return this.spectatorMode;
  }

  /** Return the latest measured online WebSocket round-trip latency in ms, or null if unavailable. */
  public getRttMs(): number | null {
    return this.lastRttMs;
  }

  /** Return the active session mode (`sandbox`, `online`, or `null` when idle). */
  public getMode(): "sandbox" | "online" | null {
    return this.mode;
  }

  /** Return the most recent authoritative MatchState snapshot. */
  public getLastState(): MatchState | null {
    return this.lastState;
  }

  /** Return the most recent LobbyViewState. */
  public getLobbyState(): LobbyViewState | null {
    return this.lobbyView;
  }

  /** Return the currently targeted online WebSocket URL, if any. */
  public getOnlineWsUrl(): string | null {
    return this.onlineWsUrl;
  }

  private applyServerProtocolVersionFlags(version: number | null): void {
    if (
      version === null ||
      !Number.isInteger(version) ||
      version < LEGACY_PROTOCOL_VERSION
    ) {
      this.serverProtocolVersion =
        version !== null && Number.isInteger(version) && version >= 1
          ? version
          : 1;
      this.serverSupportsReadyCheck = false;
      this.serverSupportsProtocolV3 = false;
      this.serverSupportsGauntletCoop = false;
      this.serverSupportsQuickMatch = false;
      this.serverSupportsRetreatBrace = false;
      this.legacyFallbackMessage =
        "Connected to an older pre-v2 multiplayer server — classic FFA/2v2 only; redeploy server to v3 for Gauntlet Co-op, Quick Match, and Retreat Brace.";
    } else if (version < PROTOCOL_VERSION) {
      this.serverProtocolVersion = version;
      this.serverSupportsReadyCheck = true;
      this.serverSupportsProtocolV3 = false;
      this.serverSupportsGauntletCoop = false;
      this.serverSupportsQuickMatch = false;
      this.serverSupportsRetreatBrace = false;
      this.legacyFallbackMessage = `Connected to a legacy Protocol v${version} server — FFA & 2v2 work normally; upgrade server to v${PROTOCOL_VERSION} for Gauntlet Co-op, Quick Match, and Retreat Brace.`;
    } else {
      this.serverProtocolVersion = version;
      this.serverSupportsReadyCheck = true;
      this.serverSupportsProtocolV3 = true;
      this.serverSupportsGauntletCoop = true;
      this.serverSupportsQuickMatch = true;
      this.serverSupportsRetreatBrace = true;
      this.legacyFallbackMessage = null;
    }
  }

  /**
   * Apply a detected server `/health` protocol version (accepting `protocolVersion >= 2`)
   * and update Protocol v3 feature capability flags + legacy fallback messaging cleanly.
   */
  public setServerProtocolVersion(
    version: number | null,
  ): ProtocolCapabilities {
    this.configuredServerProtocolVersion = version;
    this.applyServerProtocolVersionFlags(version);

    const caps = this.getProtocolCapabilities();
    if (this.lobbyView && this.lobbyView.mode === "online") {
      this.lobbyView = {
        ...this.lobbyView,
        supportsReadyCheck: caps.supportsReadyCheck,
        serverProtocolVersion: caps.serverProtocolVersion,
        supportsProtocolV3: caps.supportsProtocolV3,
        supportsGauntletCoop: caps.supportsGauntletCoop,
        supportsQuickMatch: caps.supportsQuickMatch,
        supportsRetreatBrace: caps.supportsRetreatBrace,
      };
      this.callbacks.onLobbyUpdate(this.lobbyView);
    }
    return caps;
  }

  /** Return the active server protocol capabilities (Protocol v3 flags & legacy fallback note). */
  public getProtocolCapabilities(): ProtocolCapabilities {
    return {
      serverProtocolVersion: this.serverProtocolVersion,
      supportsReadyCheck: this.serverSupportsReadyCheck,
      supportsProtocolV3: this.serverSupportsProtocolV3,
      supportsGauntletCoop: this.serverSupportsGauntletCoop,
      supportsQuickMatch: this.serverSupportsQuickMatch,
      supportsRetreatBrace: this.serverSupportsRetreatBrace,
      legacyFallbackMessage: this.legacyFallbackMessage,
    };
  }

  /** Return the deterministic remote critter pose interpolator fed by incoming online snapshots. */
  public getRemoteInterpolator(): RemoteStateInterpolator {
    return this.remoteInterpolator;
  }

  /** Sample a smoothly interpolated remote critter pose at `renderTimeMs` (defaults to `Date.now()`). */
  public getInterpolatedCritterPose(
    critterId: string,
    renderTimeMs: number = Date.now(),
  ): CritterPose | null {
    return this.remoteInterpolator.sample(critterId, renderTimeMs);
  }

  /** Pause or resume local sandbox simulation & bot AI timers cleanly without time jumps. */
  public setSandboxPaused(paused: boolean): void {
    if (this.mode !== "sandbox" || !this.sandboxEngine) {
      this.sandboxPaused = false;
      return;
    }
    if (this.sandboxPaused === paused) {
      return;
    }
    this.sandboxPaused = paused;
    if (paused) {
      this.clearSandboxBotTimers();
    } else {
      const now = Date.now();
      this.sandboxLastTickMs = now;
      this.sandboxLastSnapMs = now;
      this.syncSandboxBots();
    }
  }

  /** Return true when local sandbox simulation is currently paused. */
  public isSandboxPaused(): boolean {
    return this.sandboxPaused;
  }

  /**
   * Freeze or resume ONLY the solo sandbox active-turn countdown clock while a guided
   * tutorial step is waiting for player input. Movement, camera modes, Drone clicks,
   * weapon swaps, and firing remain 100% live. Clean no-op in online rooms.
   */
  public setSandboxTurnClockFrozen(frozen: boolean): void {
    if (this.mode !== "sandbox" || !this.sandboxEngine) {
      this.sandboxTurnClockFrozen = false;
      return;
    }
    if (this.sandboxTurnClockFrozen === frozen) {
      return;
    }
    this.sandboxTurnClockFrozen = frozen;
    if (!frozen) {
      this.sandboxLastTickMs = Date.now();
    }
  }

  /** Return true when the solo sandbox active-turn clock is paused for a tutorial step. */
  public isSandboxTurnClockFrozen(): boolean {
    return this.mode === "sandbox" && this.sandboxTurnClockFrozen;
  }

  /**
   * Launch an instant local Play-vs-Bots match using the shared deterministic
   * MatchEngine + planBotTurn AI with zero network requirement.
   */
  public startSandbox(config: SandboxConfig): void {
    this.cleanupSession(false);

    this.mode = "sandbox";
    this.playerId = "p1";

    const isGauntlet = config.gameMode === "gauntlet";
    const clampedBots = isGauntlet
      ? Math.max(0, Math.min(1, Math.floor(config.botCount)))
      : Math.max(1, Math.min(3, Math.floor(config.botCount)));
    const safeName = config.playerName.trim().slice(0, 20) || "Critter";

    const botCandidates = [
      ...BOT_POOL.filter((b) => b.species !== config.species),
      ...BOT_POOL.filter((b) => b.species === config.species),
    ];

    const players: MatchPlayerSeed[] = [
      {
        id: "p1",
        name: safeName,
        species: config.species,
        team: config.gameMode === "2v2" || isGauntlet ? "A" : null,
        isBot: false,
        color: config.color || "#f97316",
        bonusGadget: config.bonusGadget,
        ...(config.startingLoadout !== undefined
          ? { startingLoadout: [...config.startingLoadout] }
          : {}),
      },
    ];

    for (let i = 0; i < clampedBots; i++) {
      const candidate = botCandidates[i % botCandidates.length] ?? {
        species: "badger" as SpeciesId,
        name: `Bot ${i + 1}`,
      };
      const seatColor =
        PLAYER_COLOR_PALETTE.find(
          (c) =>
            c.toLowerCase() !== config.color.toLowerCase() &&
            !players.some((p) => p.color === c),
        ) ??
        PLAYER_COLOR_PALETTE[(i + 1) % PLAYER_COLOR_PALETTE.length] ??
        "#38bdf8";

      const team: TeamId | null = isGauntlet
        ? "A"
        : config.gameMode === "2v2"
          ? i % 2 === 0
            ? "B"
            : "A"
          : null;

      players.push({
        id: `bot-${i + 1}`,
        name: candidate.name,
        species: candidate.species,
        team,
        isBot: true,
        color: seatColor,
        bonusGadget: null,
        startingLoadout: chooseBotStartingLoadout(candidate.species),
      });
    }

    const seed = Math.floor(Math.random() * 0x7ffffffe) + 1;
    this.sandboxBotDifficulty = config.botDifficulty ?? "tactical";
    const resolvedTheme: ThemeId = isGauntlet ? "emerald_spire" : config.theme;
    const matchConfig: MatchConfig = {
      roomCode: isGauntlet ? "GNTL" : "BOTS",
      seed,
      theme: resolvedTheme,
      mode: config.gameMode,
      ...(isGauntlet ? { gauntletStage: 1 } : {}),
      botDifficulty: this.sandboxBotDifficulty,
      ...(config.mapScale !== undefined ? { mapScale: config.mapScale } : {}),
      ...(config.maxRounds !== undefined ? { maxRounds: config.maxRounds } : {}),
      ...(config.playerCombatBonuses !== undefined
        ? { playerCombatBonuses: { p1: config.playerCombatBonuses } }
        : {}),
      players,
    };
    this.sandboxEngine = new MatchEngine(matchConfig);
    this.callbacks.onMatchConfigReady?.(matchConfig);

    this.lobbyView = {
      mode: "sandbox",
      roomCode: matchConfig.roomCode ?? "BOTS",
      playerId: "p1",
      hostId: "p1",
      gameMode: config.gameMode,
      theme: resolvedTheme,
      mapScale: config.mapScale ?? "auto",
      maxRounds: config.maxRounds ?? 5,
      botCount: clampedBots,
      botDifficulty: this.sandboxBotDifficulty,
      players: players.map((p, idx) => ({
        id: p.id,
        name: p.name,
        species: p.species,
        team: p.team === "B" ? 1 : 0,
        color:
          p.color ??
          PLAYER_COLOR_PALETTE[idx % PLAYER_COLOR_PALETTE.length] ??
          "#f97316",
        isBot: Boolean(p.isBot),
        connected: true,
        ready: true,
      })),
      bonusGadget: config.bonusGadget,
      ...(config.startingLoadout !== undefined
        ? { startingLoadout: [...config.startingLoadout] }
        : {}),
      connected: true,
      error: null,
    };

    this.callbacks.onLobbyUpdate(this.lobbyView);
    this.emitSandboxSnapshot();

    this.sandboxLastTickMs = Date.now();
    this.sandboxLastSnapMs = this.sandboxLastTickMs;
    this.sandboxTickTimer = setInterval(() => {
      this.tickSandbox();
    }, 60);

    this.syncSandboxBots();
  }

  /** Start today's deterministic 1-round Blitz Daily Siege puzzle locally in Sandbox mode. */
  public startDailyPuzzle(
    puzzle: DailySiegePuzzleSpec,
    playerColor = "#f97316",
    startingLoadout?: GadgetId[],
  ): void {
    this.cleanupSession(false);

    this.mode = "sandbox";
    this.playerId = "p1";

    const seededPlayers: MatchPlayerSeed[] = puzzle.matchConfig.players.map(
      (seedPlayer, idx) => {
        if (!seedPlayer.isBot) {
          return {
            ...seedPlayer,
            color: playerColor || seedPlayer.color,
            bonusGadget: null,
            ...(startingLoadout !== undefined
              ? { startingLoadout: [...startingLoadout] }
              : {}),
          };
        }
        const fallbackColor =
          PLAYER_COLOR_PALETTE[(idx + 1) % PLAYER_COLOR_PALETTE.length] ??
          "#38bdf8";
        const rawBotColor = seedPlayer.color ?? fallbackColor;
        return {
          ...seedPlayer,
          color:
            rawBotColor.toLowerCase() === playerColor.toLowerCase()
              ? fallbackColor
              : rawBotColor,
          bonusGadget: null,
          startingLoadout: chooseBotStartingLoadout(seedPlayer.species),
        };
      },
    );

    this.sandboxBotDifficulty = puzzle.matchConfig.botDifficulty ?? "tactical";
    const dailyConfig: MatchConfig = {
      ...puzzle.matchConfig,
      players: seededPlayers,
    };
    this.sandboxEngine = new MatchEngine(dailyConfig);
    this.callbacks.onMatchConfigReady?.(dailyConfig);

    this.lobbyView = {
      mode: "sandbox",
      roomCode: "DALY",
      playerId: "p1",
      hostId: "p1",
      gameMode: puzzle.matchConfig.mode,
      theme: puzzle.theme,
      mapScale: puzzle.matchConfig.mapScale ?? "duel",
      maxRounds: 3,
      botCount: seededPlayers.filter((pl) => pl.isBot).length,
      players: seededPlayers.map((pl, idx) => ({
        id: pl.id,
        name: pl.name,
        species: pl.species,
        team: pl.team === "B" ? 1 : 0,
        color:
          pl.color ??
          PLAYER_COLOR_PALETTE[idx % PLAYER_COLOR_PALETTE.length] ??
          "#f97316",
        isBot: Boolean(pl.isBot),
        connected: true,
      })),
      bonusGadget: null,
      ...(startingLoadout !== undefined
        ? { startingLoadout: [...startingLoadout] }
        : {}),
      connected: true,
      error: null,
    };

    this.callbacks.onLobbyUpdate(this.lobbyView);
    this.emitSandboxSnapshot();

    this.sandboxLastTickMs = Date.now();
    this.sandboxLastSnapMs = this.sandboxLastTickMs;
    this.sandboxTickTimer = setInterval(() => {
      this.tickSandbox();
    }, 60);

    this.syncSandboxBots();
  }

  /**
   * Launch a deterministic Story Campaign mission locally in Sandbox mode using
   * a pre-built `MatchConfig` (including mission mutators, story allies/rivals,
   * custom Act Boss overrides, and PvE Commander/Forge/Relic combat bonuses).
   */
  public startCampaignMatch(matchConfig: MatchConfig): void {
    this.cleanupSession(false);

    this.mode = "sandbox";
    const humanSeed = matchConfig.players.find((pl) => !pl.isBot);
    this.playerId = humanSeed?.id ?? "p1";
    this.sandboxBotDifficulty = matchConfig.botDifficulty ?? "tactical";

    const seededPlayers: MatchPlayerSeed[] = matchConfig.players.map((pl) =>
      pl.isBot && (!pl.startingLoadout || pl.startingLoadout.length === 0)
        ? {
            ...pl,
            startingLoadout: chooseBotStartingLoadout(pl.species),
          }
        : { ...pl },
    );

    const finalConfig: MatchConfig = {
      ...matchConfig,
      players: seededPlayers,
    };
    this.sandboxEngine = new MatchEngine(finalConfig);
    this.callbacks.onMatchConfigReady?.(finalConfig);

    this.lobbyView = {
      mode: "sandbox",
      roomCode: finalConfig.roomCode ?? "CAMP",
      playerId: this.playerId,
      hostId: this.playerId,
      gameMode: finalConfig.mode,
      theme: finalConfig.theme,
      mapScale: finalConfig.mapScale ?? "auto",
      maxRounds: (finalConfig.maxRounds ?? 5) as RoundCountChoice,
      botCount: seededPlayers.filter((pl) => pl.isBot).length,
      botDifficulty: this.sandboxBotDifficulty,
      players: seededPlayers.map((pl, idx) => ({
        id: pl.id,
        name: pl.name,
        species: pl.species,
        team: pl.team === "B" ? 1 : 0,
        color:
          pl.color ??
          PLAYER_COLOR_PALETTE[idx % PLAYER_COLOR_PALETTE.length] ??
          "#f97316",
        isBot: Boolean(pl.isBot),
        connected: true,
        ready: true,
      })),
      bonusGadget: humanSeed?.bonusGadget ?? null,
      ...(humanSeed?.startingLoadout !== undefined
        ? { startingLoadout: [...humanSeed.startingLoadout] }
        : {}),
      connected: true,
      error: null,
    };

    this.callbacks.onLobbyUpdate(this.lobbyView);
    this.emitSandboxSnapshot();

    this.sandboxLastTickMs = Date.now();
    this.sandboxLastSnapMs = this.sandboxLastTickMs;
    this.sandboxTickTimer = setInterval(() => {
      this.tickSandbox();
    }, 60);

    this.syncSandboxBots();
  }

  private sanitizePlayerName(raw: string, fallback = "Critter"): string {
    let cleaned = "";
    for (let i = 0; i < raw.length; i++) {
      const code = raw.charCodeAt(i);
      if (code > 0x1f && code !== 0x7f) {
        cleaned += raw[i];
      }
    }
    return cleaned.trim().slice(0, 20) || fallback;
  }

  /** Open a WebSocket connection and create a new 4-letter multiplayer room. */
  public connectAndCreateRoom(
    wsUrl: string,
    playerName: string,
    species: SpeciesId,
    options?: {
      color?: string;
      theme?: ThemeId;
      mode?: GameMode;
      mapScale?: MapScaleChoice;
      maxRounds?: RoundCountChoice;
      botCount?: number;
      botDifficulty?: BotDifficulty;
      isPublic?: boolean;
      bonusGadget?: GadgetId | null;
      startingLoadout?: GadgetId[];
    },
  ): void {
    if (options?.mode === "gauntlet" && !this.serverSupportsGauntletCoop) {
      this.callbacks.onError(
        "Archipelago Gauntlet Co-op requires a Protocol v3 multiplayer server (connected server is legacy v2).",
      );
      return;
    }
    const safeName = this.sanitizePlayerName(playerName, "Critter");
    const createMsg: Extract<ClientMessage, { type: "CREATE_ROOM" }> = {
      type: "CREATE_ROOM",
      playerName: safeName,
      species,
      ...(options?.color !== undefined ? { color: options.color } : {}),
      ...(options?.theme !== undefined ? { theme: options.theme } : {}),
      ...(options?.mode !== undefined ? { mode: options.mode } : {}),
      ...(options?.mapScale !== undefined ? { mapScale: options.mapScale } : {}),
      ...(options?.maxRounds !== undefined
        ? { maxRounds: options.maxRounds }
        : {}),
      ...(options?.botCount !== undefined
        ? { botCount: Math.max(0, Math.min(3, Math.floor(options.botCount))) }
        : {}),
      ...(options?.botDifficulty !== undefined
        ? { botDifficulty: options.botDifficulty }
        : {}),
      ...(options?.isPublic !== undefined ? { isPublic: options.isPublic } : {}),
      ...(options?.bonusGadget !== undefined
        ? { bonusGadget: options.bonusGadget }
        : {}),
      ...(options?.startingLoadout !== undefined
        ? { startingLoadout: [...options.startingLoadout] }
        : {}),
    };
    this.openOnlineSocket(wsUrl, createMsg);
  }

  /** Open a WebSocket connection and join an existing 4-letter multiplayer room. */
  public connectAndJoinRoom(
    wsUrl: string,
    roomCode: string,
    playerName: string,
    species: SpeciesId,
    bonusGadget?: GadgetId | null,
    startingLoadout?: GadgetId[],
    color?: string,
  ): void {
    const cleanedCode = roomCode.trim().toUpperCase();
    if (!/^[A-Z]{4}$/.test(cleanedCode)) {
      this.callbacks.onError("Enter a valid 4-letter room code.");
      return;
    }
    const safeName = this.sanitizePlayerName(playerName, "Critter");
    const joinMsg: Extract<ClientMessage, { type: "JOIN_ROOM" }> = {
      type: "JOIN_ROOM",
      roomCode: cleanedCode,
      playerName: safeName,
      species,
      ...(color !== undefined ? { color } : {}),
      ...(bonusGadget !== undefined ? { bonusGadget } : {}),
      ...(startingLoadout !== undefined
        ? { startingLoadout: [...startingLoadout] }
        : {}),
    };
    this.openOnlineSocket(wsUrl, joinMsg);
  }

  /** Open a WebSocket connection and auto-join an open public room or create one via Quick Play. */
  public connectAndQuickPlay(
    wsUrl: string,
    playerName: string,
    species: SpeciesId,
    options?: {
      mode?: GameMode;
      color?: string;
      bonusGadget?: GadgetId | null;
      startingLoadout?: GadgetId[];
    },
  ): void {
    if (options?.mode === "gauntlet" && !this.serverSupportsGauntletCoop) {
      this.callbacks.onError(
        "Archipelago Gauntlet Co-op requires a Protocol v3 multiplayer server (connected server is legacy v2).",
      );
      return;
    }
    const safeName = this.sanitizePlayerName(playerName, "Critter");
    const quickMsg: Extract<ClientMessage, { type: "QUICK_PLAY" }> = {
      type: "QUICK_PLAY",
      playerName: safeName,
      species,
      ...(options?.mode !== undefined ? { mode: options.mode } : {}),
      ...(options?.color !== undefined ? { color: options.color } : {}),
      ...(options?.bonusGadget !== undefined
        ? { bonusGadget: options.bonusGadget }
        : {}),
      ...(options?.startingLoadout !== undefined
        ? { startingLoadout: [...options.startingLoadout] }
        : {}),
    };
    this.openOnlineSocket(wsUrl, quickMsg);
  }

  /**
   * Protocol v3 Quick-Match: join the best open public room matching `mode` or auto-create
   * one with adaptive bot backfill (`QUICK_MATCH`). Automatically falls back to v2 `QUICK_PLAY`
   * for classic FFA/2v2 when connected to a legacy v2 server.
   */
  public quickMatch(
    name: string,
    species: SpeciesId,
    mode?: GameMode,
    wsUrl?: string,
  ): void {
    const safeName = this.sanitizePlayerName(name, "Critter");
    if (mode === "gauntlet" && !this.serverSupportsGauntletCoop) {
      this.callbacks.onError(
        "2p Co-op Gauntlet Quick Match requires a Protocol v3 server (connected server is legacy v2).",
      );
      return;
    }

    const msg: ClientMessage = this.serverSupportsQuickMatch
      ? {
          type: "QUICK_MATCH",
          name: safeName,
          species,
          ...(mode !== undefined ? { mode } : {}),
        }
      : {
          type: "QUICK_PLAY",
          playerName: safeName,
          species,
          ...(mode !== undefined ? { mode } : {}),
        };

    if (
      !wsUrl &&
      this.ws &&
      !this.hasJoinedCurrentSession &&
      (this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING)
    ) {
      if (msg.type === "QUICK_MATCH") {
        this.pendingV3MessageType = "QUICK_MATCH";
      }
      this.sendWsMessage(msg);
      return;
    }

    const targetUrl = wsUrl ?? this.onlineWsUrl ?? resolveWsUrl();
    if (!targetUrl) {
      this.callbacks.onError(
        "No multiplayer room server configured for Quick Match.",
      );
      return;
    }
    this.openOnlineSocket(targetUrl, msg);
    if (msg.type === "QUICK_MATCH") {
      this.pendingV3MessageType = "QUICK_MATCH";
      this.pendingQuickMatchFallback = {
        name: safeName,
        species,
        ...(mode !== undefined ? { mode } : {}),
      };
    } else {
      this.pendingQuickMatchFallback = null;
    }
  }

  /** Explicit URL-first helper for Protocol v3 Quick-Match (`QUICK_MATCH`). */
  public connectAndQuickMatch(
    wsUrl: string,
    name: string,
    species: SpeciesId,
    mode?: GameMode,
  ): void {
    this.quickMatch(name, species, mode, wsUrl);
  }

  /** Open a WebSocket connection and join an existing room as a read-only live spectator. */
  public connectAndSpectate(
    wsUrl: string,
    roomCode: string,
    playerName: string,
  ): void {
    const cleanedCode = roomCode.trim().toUpperCase();
    if (!/^[A-Z]{4}$/.test(cleanedCode)) {
      this.callbacks.onError("Enter a valid 4-letter room code.");
      return;
    }
    const safeName = this.sanitizePlayerName(playerName, "Spectator");
    const spectateMsg: Extract<ClientMessage, { type: "JOIN_SPECTATOR" }> = {
      type: "JOIN_SPECTATOR",
      roomCode: cleanedCode,
      playerName: safeName,
    };
    this.openOnlineSocket(wsUrl, spectateMsg);
    this.spectatorSession = { roomCode: cleanedCode, playerName: safeName };
  }

  /** Request public rooms over the active WebSocket connection (if open). */
  public sendListPublicRooms(): void {
    if (this.mode !== "online") {
      return;
    }
    this.sendWsMessage({ type: "LIST_PUBLIC_ROOMS" });
  }

  /** Fetch public rooms over HTTP `GET /api/rooms` (with optional `?mode=` filter) derived from `wsUrl`. */
  public async fetchPublicRooms(
    wsUrl: string,
    mode?: GameMode,
  ): Promise<PublicRoomSummary[]> {
    const apiUrl = deriveRoomsApiUrlFromWs(wsUrl, mode);
    if (!apiUrl || typeof fetch !== "function") {
      this.callbacks.onPublicRoomsError?.(
        "No multiplayer room server configured.",
      );
      return [];
    }
    try {
      const res = await fetch(apiUrl, { method: "GET", cache: "no-store" });
      if (!res.ok) {
        this.callbacks.onPublicRoomsError?.(
          `Could not load open lobbies (HTTP ${res.status}).`,
        );
        return [];
      }
      const data = (await res.json()) as { ok?: unknown; rooms?: unknown };
      const parsed = parseServerMessage({
        type: "PUBLIC_ROOMS",
        rooms: data.rooms,
      });
      if (parsed && parsed.type === "PUBLIC_ROOMS") {
        this.callbacks.onPublicRoomsError?.(null);
        this.callbacks.onPublicRooms?.(parsed.rooms);
        return parsed.rooms;
      }
      this.callbacks.onPublicRoomsError?.(
        "Open lobbies response was invalid (check /api/rooms proxy or server).",
      );
    } catch {
      this.callbacks.onPublicRoomsError?.(
        "Unable to reach room server for open lobbies.",
      );
    }
    return [];
  }

  /**
   * Attempt automatic room reconnect using credentials persisted in sessionStorage.
   * Returns `true` if a reconnect attempt was initiated.
   */
  public tryAutoReconnect(wsUrl: string): boolean {
    const stored = readReconnectSession();
    if (!stored) {
      return false;
    }
    this.openOnlineSocket(
      wsUrl,
      {
        type: "RECONNECT_ROOM",
        roomCode: stored.roomCode,
        playerId: stored.playerId,
        reconnectToken: stored.reconnectToken,
      },
      false,
      true,
    );
    return true;
  }

  /** Update lobby settings (theme, mode, mapScale, maxRounds, bot count/difficulty, visibility, species, team, color, bonus gadget, starting loadout). */
  public sendLobbyConfig(config: LobbyConfigUpdate): void {
    if (this.mode !== "online" || this.spectatorMode) {
      return;
    }
    const team: TeamId | undefined =
      config.team === 0 || config.team === "A"
        ? "A"
        : config.team === 1 || config.team === "B"
          ? "B"
          : undefined;

    const msg: Extract<ClientMessage, { type: "LOBBY_CONFIG" }> = {
      type: "LOBBY_CONFIG",
      ...(config.theme !== undefined ? { theme: config.theme } : {}),
      ...(config.mode !== undefined ? { mode: config.mode } : {}),
      ...(config.mapScale !== undefined ? { mapScale: config.mapScale } : {}),
      ...(config.maxRounds !== undefined
        ? { maxRounds: config.maxRounds }
        : {}),
      ...(config.botCount !== undefined
        ? { botCount: Math.max(0, Math.min(3, Math.floor(config.botCount))) }
        : {}),
      ...(config.botDifficulty !== undefined
        ? { botDifficulty: config.botDifficulty }
        : {}),
      ...(config.isPublic !== undefined ? { isPublic: config.isPublic } : {}),
      ...(config.species !== undefined ? { species: config.species } : {}),
      ...(team !== undefined ? { team } : {}),
      ...(config.color !== undefined ? { color: config.color } : {}),
      ...(config.bonusGadget !== undefined
        ? { bonusGadget: config.bonusGadget }
        : {}),
      ...(config.startingLoadout !== undefined
        ? { startingLoadout: [...config.startingLoadout] }
        : {}),
    };
    this.sendWsMessage(msg);
  }

  /** Toggle the local player's lobby ready state. */
  public sendSetReady(ready: boolean): void {
    if (this.mode !== "online" || this.spectatorMode) {
      return;
    }
    if (!this.serverSupportsReadyCheck) {
      return;
    }
    this.awaitingReadyAck = true;
    this.sendWsMessage({ type: "SET_READY", ready });
  }

  /** Kick another player from the online lobby (host only). */
  public sendKickPlayer(targetPlayerId: string): void {
    if (this.mode !== "online" || this.spectatorMode) {
      return;
    }
    if (!this.serverSupportsReadyCheck) {
      this.callbacks.onError(
        "Kick Player requires the updated v2 multiplayer server.",
      );
      return;
    }
    this.sendWsMessage({ type: "KICK_PLAYER", targetPlayerId });
  }

  /** Transfer host privileges to another connected lobby player (host only). */
  public sendTransferHost(targetPlayerId: string): void {
    if (this.mode !== "online" || this.spectatorMode) {
      return;
    }
    if (!this.serverSupportsReadyCheck) {
      this.callbacks.onError(
        "Transfer Host requires the updated v2 multiplayer server.",
      );
      return;
    }
    this.sendWsMessage({ type: "TRANSFER_HOST", targetPlayerId });
  }

  /** Broadcast a curated quick-emote to the current online room (or locally in sandbox). */
  public sendEmote(emoteId: EmoteId): void {
    if (this.spectatorMode) {
      return;
    }
    if (this.mode === "online") {
      if (!this.serverSupportsReadyCheck) {
        this.callbacks.onError(
          "Quick emotes require the updated v2 multiplayer server.",
        );
        return;
      }
      this.sendWsMessage({ type: "SEND_EMOTE", emoteId });
      return;
    }
    if (this.mode === "sandbox" && this.playerId) {
      const local = this.lastState?.critters.find((c) => c.id === this.playerId);
      this.callbacks.onEmoteEvent?.({
        type: "EMOTE_EVENT",
        playerId: this.playerId,
        playerName: local?.name ?? "You",
        team: local?.team ?? "A",
        emoteId,
        timestampMs: Date.now(),
      });
    }
  }

  /** Share a 3D tactical team ping (teammates-only in 2v2 online, room-wide in FFA). */
  public sendTeamPing(position: Vec3, label?: string): void {
    if (this.spectatorMode) {
      return;
    }
    const cleanPos = { x: position.x, y: position.y, z: position.z };
    const cleanLabel = label?.trim().slice(0, 24);
    if (this.mode === "online") {
      if (!this.serverSupportsReadyCheck) {
        this.callbacks.onError(
          "Team pings require the updated v2 multiplayer server.",
        );
        return;
      }
      this.sendWsMessage({
        type: "TEAM_PING",
        position: cleanPos,
        ...(cleanLabel ? { label: cleanLabel } : {}),
      });
      return;
    }
    if (this.mode === "sandbox" && this.playerId) {
      const local = this.lastState?.critters.find((c) => c.id === this.playerId);
      this.callbacks.onTeamPingEvent?.({
        type: "TEAM_PING_EVENT",
        playerId: this.playerId,
        playerName: local?.name ?? "You",
        team: local?.team ?? "A",
        position: cleanPos,
        label: cleanLabel || "Ping",
        timestampMs: Date.now(),
      });
    }
  }

  /** Request the room server to launch the match (host only). */
  public startOnlineMatch(): void {
    if (this.mode !== "online" || this.spectatorMode) {
      return;
    }
    this.sendWsMessage({ type: "START_MATCH" });
  }

  /** Reset a finished online room back to its pre-match lobby so players can rematch (host only). */
  public sendRematchLobby(): void {
    if (this.mode !== "online" || this.spectatorMode) {
      return;
    }
    if (!this.serverSupportsReadyCheck) {
      this.callbacks.onError(
        "Rematch in Lobby requires the updated v2 multiplayer server.",
      );
      return;
    }
    this.sendWsMessage({ type: "REMATCH_LOBBY" });
  }

  /** Sync local active critter position and orientation (~15 Hz during movement). */
  public sendMove(
    pos: Vec3,
    yaw: number,
    pitch: number,
    velocity?: Vec3,
  ): void {
    if (this.spectatorMode) {
      return;
    }
    if (this.mode === "sandbox" && this.sandboxEngine && this.playerId) {
      const events = this.sandboxEngine.applyMove(this.playerId, pos, yaw, pitch);
      this.publishSandboxResult(events, true);
      return;
    }
    if (this.mode === "online") {
      this.sendWsMessage({
        type: "MOVE_STATE",
        position: { x: pos.x, y: pos.y, z: pos.z },
        velocity: velocity
          ? { x: velocity.x, y: velocity.y, z: velocity.z }
          : { x: 0, y: 0, z: 0 },
        yaw,
        pitch,
      });
    }
  }

  /** Trigger a non-turn-ending utility gadget (Vine Grapple, Mend Brew, or Sky Bomber air-drop). */
  public sendUtility(
    gadgetId: GadgetId | "sky_bomber_drop",
    dir: Vec3,
    target?: Vec3,
  ): void {
    if (this.spectatorMode) {
      return;
    }
    const origin = this.getLocalAimOrigin();
    const recordMsg: ClientMessage = {
      type: "UTILITY_ACTION",
      gadgetId,
      origin,
      direction: { x: dir.x, y: dir.y, z: dir.z },
      ...(target ? { target: { x: target.x, y: target.y, z: target.z } } : {}),
    };
    if (this.mode === "sandbox" && this.sandboxEngine && this.playerId) {
      if (
        gadgetId !== "vine_grapple" &&
        gadgetId !== "mend_brew" &&
        gadgetId !== "sky_bomber_drop"
      ) {
        return;
      }
      this.recordLocalPositionBeforeAction();
      const events = this.sandboxEngine.applyUtility(this.playerId, {
        gadgetId,
        direction: dir,
        ...(target ? { target } : {}),
      });
      if (events.length > 0) {
        this.emitRecordedAction(this.playerId, recordMsg);
      }
      this.publishSandboxResult(events, true);
      return;
    }
    if (this.mode === "online") {
      this.recordLocalPositionBeforeAction();
      this.emitRecordedAction(this.playerId, recordMsg);
      this.sendWsMessage(recordMsg);
    }
  }

  /** Activate the local critter's unique Species Signature Skill (1 charge/round). */
  public sendSpeciesSkill(dir: Vec3, power?: number, target?: Vec3): void {
    if (this.spectatorMode) {
      return;
    }
    const safePower =
      power !== undefined && Number.isFinite(power)
        ? Math.max(0.1, Math.min(1.0, power))
        : undefined;
    const origin = this.getLocalAimOrigin();
    const recordMsg: ClientMessage = {
      type: "SPECIES_SKILL",
      origin,
      direction: { x: dir.x, y: dir.y, z: dir.z },
      ...(safePower !== undefined ? { power: safePower } : {}),
      ...(target ? { target: { x: target.x, y: target.y, z: target.z } } : {}),
    };
    if (this.mode === "sandbox" && this.sandboxEngine && this.playerId) {
      this.recordLocalPositionBeforeAction();
      const events = this.sandboxEngine.applySpeciesSkill(this.playerId, {
        direction: dir,
        ...(safePower !== undefined ? { power: safePower } : {}),
        ...(target ? { target } : {}),
      });
      if (events.length > 0) {
        this.emitRecordedAction(this.playerId, recordMsg);
      }
      this.publishSandboxResult(events, true);
      return;
    }
    if (this.mode === "online") {
      if (!this.serverSupportsReadyCheck) {
        this.callbacks.onError(
          "Signature Skills require the updated v2 multiplayer server.",
        );
        return;
      }
      this.recordLocalPositionBeforeAction();
      this.emitRecordedAction(this.playerId, recordMsg);
      this.sendWsMessage(recordMsg);
    }
  }

  /** Purchase, refill, or trade-in swap an ability in the Anytime Armory using Siege Coins. */
  public sendBuyAbility(gadgetId: GadgetId, replaceGadgetId?: GadgetId): void {
    if (this.spectatorMode) {
      return;
    }
    const recordMsg: ClientMessage = {
      type: "BUY_ABILITY",
      gadgetId,
      ...(replaceGadgetId !== undefined ? { replaceGadgetId } : {}),
    };
    if (this.mode === "sandbox" && this.sandboxEngine && this.playerId) {
      const events = this.sandboxEngine.applyBuyAbility(
        this.playerId,
        gadgetId,
        replaceGadgetId,
      );
      if (events.length > 0) {
        this.emitRecordedAction(this.playerId, recordMsg);
      }
      this.publishSandboxResult(events, true);
      return;
    }
    if (this.mode === "online") {
      this.emitRecordedAction(this.playerId, recordMsg);
      this.sendWsMessage(recordMsg);
    }
  }

  /** Notify the authoritative room server when a player begins holding fire charge. */
  public sendChargeStart(gadgetId?: GadgetId): void {
    if (
      this.mode !== "online" ||
      this.spectatorMode ||
      !this.serverSupportsReadyCheck
    ) {
      return;
    }
    this.sendWsMessage({
      type: "CHARGE_START",
      ...(gadgetId !== undefined ? { gadgetId } : {}),
    });
  }

  /** Fire a turn-ending artillery or melee gadget. */
  public sendFire(
    gadgetId: GadgetId,
    dir: Vec3,
    power: number,
    droneTarget?: Vec3,
    perfectLaunch?: boolean,
  ): void {
    if (this.spectatorMode) {
      return;
    }
    const safePower = Math.max(0.1, Math.min(1.0, Number.isFinite(power) ? power : 0.5));
    const origin = this.getLocalAimOrigin();
    const recordMsg: ClientMessage = {
      type: "FIRE_ACTION",
      gadgetId,
      origin,
      direction: { x: dir.x, y: dir.y, z: dir.z },
      power: safePower,
      ...(droneTarget
        ? {
            targetPing: {
              x: droneTarget.x,
              y: droneTarget.y,
              z: droneTarget.z,
            },
          }
        : {}),
      ...(perfectLaunch === true ? { perfectLaunch: true } : {}),
    };
    if (this.mode === "sandbox" && this.sandboxEngine && this.playerId) {
      this.recordLocalPositionBeforeAction();
      const events = this.sandboxEngine.applyFire(this.playerId, {
        gadgetId,
        direction: dir,
        power: safePower,
        ...(droneTarget ? { droneTarget } : {}),
        ...(perfectLaunch === true ? { perfectLaunch: true } : {}),
      });
      if (events.length > 0) {
        this.emitRecordedAction(this.playerId, recordMsg);
      }
      this.publishSandboxResult(events, true);
      return;
    }
    if (this.mode === "online") {
      this.recordLocalPositionBeforeAction();
      this.emitRecordedAction(this.playerId, recordMsg);
      this.sendWsMessage(recordMsg);
    }
  }

  /** Trigger Burrow Claws retreat foxhole carve during RETREAT. */
  public sendRetreatBurrow(dir: Vec3): void {
    if (this.spectatorMode) {
      return;
    }
    const recordMsg: ClientMessage = {
      type: "RETREAT_BURROW",
      direction: { x: dir.x, y: dir.y, z: dir.z },
    };
    if (this.mode === "sandbox" && this.sandboxEngine && this.playerId) {
      const events = this.sandboxEngine.applyRetreatBurrow(this.playerId, dir);
      if (events.length > 0) {
        this.emitRecordedAction(this.playerId, recordMsg);
      }
      this.publishSandboxResult(events, true);
      return;
    }
    if (this.mode === "online") {
      this.emitRecordedAction(this.playerId, recordMsg);
      this.sendWsMessage(recordMsg);
    }
  }

  /** End the active player's RETREAT phase early once repositioned. */
  public sendEndRetreat(): void {
    if (this.spectatorMode) {
      return;
    }
    const recordMsg: ClientMessage = { type: "END_RETREAT" };
    if (this.mode === "sandbox" && this.sandboxEngine && this.playerId) {
      const events = this.sandboxEngine.applyEndRetreat(this.playerId);
      if (events.length > 0) {
        this.emitRecordedAction(this.playerId, recordMsg);
      }
      this.publishSandboxResult(events, true);
      return;
    }
    if (this.mode === "online") {
      if (!this.serverSupportsReadyCheck) {
        return;
      }
      this.emitRecordedAction(this.playerId, recordMsg);
      this.sendWsMessage(recordMsg);
    }
  }

  /** Anchor in place during RETREAT for Retreat Brace (-40% knockback, -20% splash damage). */
  public sendRetreatBrace(): void {
    if (this.spectatorMode) {
      return;
    }
    const recordMsg: ClientMessage = { type: "RETREAT_BRACE" };
    if (this.mode === "sandbox" && this.sandboxEngine && this.playerId) {
      const events = this.sandboxEngine.useRetreatBrace(this.playerId);
      if (events.length > 0) {
        this.emitRecordedAction(this.playerId, recordMsg);
      }
      this.publishSandboxResult(events, true);
      return;
    }
    if (this.mode === "online") {
      if (!this.serverSupportsRetreatBrace) {
        this.callbacks.onError(
          "Retreat Brace requires a Protocol v3 multiplayer server (connected server is legacy v2).",
        );
        return;
      }
      this.pendingV3MessageType = "RETREAT_BRACE";
      this.emitRecordedAction(this.playerId, recordMsg);
      this.sendWsMessage(recordMsg);
    }
  }

  /** Advance a cleared Archipelago Gauntlet stage to the next island (host only online, immediate in sandbox). */
  public sendGauntletAdvance(): void {
    if (this.spectatorMode) {
      return;
    }
    const recordMsg: ClientMessage = { type: "GAUNTLET_ADVANCE" };
    if (this.mode === "sandbox" && this.sandboxEngine) {
      const events = this.sandboxEngine.advanceGauntletStage();
      if (events.length > 0) {
        this.emitRecordedAction(this.playerId, recordMsg);
      }
      this.publishSandboxResult(events, true);
      return;
    }
    if (this.mode === "online") {
      if (!this.serverSupportsGauntletCoop) {
        this.callbacks.onError(
          "Gauntlet stage progression requires a Protocol v3 multiplayer server (connected server is legacy v2).",
        );
        return;
      }
      this.pendingV3MessageType = "GAUNTLET_ADVANCE";
      this.emitRecordedAction(this.playerId, recordMsg);
      this.sendWsMessage(recordMsg);
    }
  }

  /** Trigger a KO'd Spectator Drone wind nudge. */
  public sendDroneNudge(delta: Vec3): void {
    if (this.spectatorMode) {
      return;
    }
    const recordMsg: ClientMessage = {
      type: "DRONE_NUDGE",
      windDelta: { x: delta.x, y: delta.y, z: delta.z },
    };
    if (this.mode === "sandbox" && this.sandboxEngine && this.playerId) {
      const events = this.sandboxEngine.applyDroneNudge(this.playerId, delta);
      if (events.length > 0) {
        this.emitRecordedAction(this.playerId, recordMsg);
      }
      this.publishSandboxResult(events, true);
      return;
    }
    if (this.mode === "online") {
      this.emitRecordedAction(this.playerId, recordMsg);
      this.sendWsMessage(recordMsg);
    }
  }

  /** Confirm a 1-of-3 hardpoint mutation draft pick. */
  public sendPickMutation(
    mutationId: MutationId,
    replaceSlot?: HardpointSlot,
  ): void {
    if (this.spectatorMode) {
      return;
    }
    const recordMsg: ClientMessage = {
      type: "PICK_MUTATION",
      mutationId,
      ...(replaceSlot !== undefined ? { replaceSlot } : {}),
    };
    if (this.mode === "sandbox" && this.sandboxEngine && this.playerId) {
      const events = this.sandboxEngine.applyMutationPick(
        this.playerId,
        mutationId,
        replaceSlot,
      );
      if (events.length > 0) {
        this.emitRecordedAction(this.playerId, recordMsg);
      }
      this.publishSandboxResult(events, true);
      return;
    }
    if (this.mode === "online") {
      this.emitRecordedAction(this.playerId, recordMsg);
      this.sendWsMessage(recordMsg);
    }
  }

  /** Spend a trailing-player free comeback reroll during mutation draft. */
  public sendRerollDraft(): void {
    if (this.spectatorMode) {
      return;
    }
    const recordMsg: ClientMessage = { type: "REROLL_DRAFT" };
    if (this.mode === "sandbox" && this.sandboxEngine && this.playerId) {
      const events = this.sandboxEngine.applyRerollDraft(this.playerId);
      this.emitRecordedAction(this.playerId, recordMsg);
      this.publishSandboxResult(events, true);
      return;
    }
    if (this.mode === "online") {
      this.emitRecordedAction(this.playerId, recordMsg);
      this.sendWsMessage(recordMsg);
    }
  }

  private emitRecordedAction(
    actorId: string | null,
    action: ClientMessage,
  ): void {
    if (!this.callbacks.onRecordedAction) {
      return;
    }
    const snap = this.sandboxEngine?.getSnapshot() ?? this.lastState;
    const round = snap?.round ?? 1;
    const turnNumber = snap?.turnNumber ?? 1;
    this.callbacks.onRecordedAction(round, turnNumber, actorId, action);
  }

  private recordLocalPositionBeforeAction(): void {
    if (!this.callbacks.onRecordedAction || !this.playerId) {
      return;
    }
    const snap = this.sandboxEngine?.getSnapshot() ?? this.lastState;
    const local = snap?.critters.find((c) => c.id === this.playerId);
    if (!local) {
      return;
    }
    this.emitRecordedAction(this.playerId, {
      type: "MOVE_STATE",
      position: { ...local.position },
      velocity: { x: 0, y: 0, z: 0 },
      yaw: local.yaw,
      pitch: local.pitch,
    });
  }

  /**
   * Cleanly close any active WebSocket or local sandbox timers.
   * Pass `preserveReconnect = true` (e.g. from `beforeunload`) to keep the stored
   * sessionStorage reconnect credentials intact across page reloads.
   */
  public disconnect(preserveReconnect = false): void {
    this.explicitDisconnect = true;
    if (
      !preserveReconnect &&
      this.mode === "online" &&
      this.serverSupportsReadyCheck &&
      this.ws &&
      this.ws.readyState === WebSocket.OPEN
    ) {
      try {
        this.ws.send(JSON.stringify({ type: "LEAVE_ROOM" }));
      } catch {
        // Ignore send errors while disconnecting
      }
    }
    this.cleanupSession(!preserveReconnect);
  }

  private getLocalAimOrigin(): Vec3 {
    const localCritter = this.lastState?.critters.find(
      (c) => c.id === this.playerId,
    );
    if (!localCritter) {
      const isGrand = this.lastState?.mapScale === "grand";
      const fallbackCenter = isGrand ? 72 : SDF_DIMS.nx * SDF_DIMS.voxelSize * 0.5;
      return {
        x: this.sandboxEngine?.world.centerX ?? fallbackCenter,
        y: isGrand ? 14 : 8,
        z: this.sandboxEngine?.world.centerZ ?? fallbackCenter,
      };
    }
    return {
      x: localCritter.position.x,
      y: localCritter.position.y + 0.6,
      z: localCritter.position.z,
    };
  }

  private openOnlineSocket(
    wsUrl: string,
    initialMsg: ClientMessage,
    isAutoRetry = false,
    isReloadReconnect = false,
  ): void {
    if (!isAutoRetry) {
      this.cleanupSession(false);
      this.explicitDisconnect = false;
      this.reconnectAttempts = 0;
      this.hasJoinedCurrentSession = false;
      this.isReconnectAttempt = isReloadReconnect;
    } else {
      this.clearReconnectTimer();
      this.clearConnectTimer();
      this.stopPingHeartbeat();
      this.closeActiveSocketOnly();
      this.receivedPongOnSocket = false;
      this.pingInFlight = false;
      this.awaitingReadyAck = false;
    }

    if (isMixedContentWsUrl(wsUrl)) {
      this.pendingOpenMessages = [];
      this.mode = null;
      this.isReconnectAttempt = false;
      const errMsg =
        "Cannot connect to insecure ws:// server from an HTTPS page. Use a wss:// server URL instead.";
      this.callbacks.onConnectionStatus?.({
        state: "disconnected",
        message: errMsg,
      });
      this.callbacks.onError(errMsg);
      return;
    }

    this.onlineWsUrl = wsUrl;
    this.mode = "online";
    this.pendingOpenMessages = [initialMsg];

    let socket: WebSocket;
    try {
      socket = new WebSocket(wsUrl);
    } catch {
      this.pendingOpenMessages = [];
      this.mode = null;
      this.isReconnectAttempt = false;
      const errMsg = "Could not open WebSocket connection to room server.";
      this.callbacks.onConnectionStatus?.({
        state: "disconnected",
        message: errMsg,
      });
      this.callbacks.onError(errMsg);
      return;
    }

    this.ws = socket;
    this.wsConnected = false;
    let hadSocketError = false;
    let timedOutConnect = false;

    const scheduleAutoReconnect = (
      closeCode: number,
      closeReason: string,
      wasOpen: boolean,
    ): void => {
      const stored = readReconnectSession();
      const isNonRetryable = NON_RETRYABLE_WS_CLOSE_CODES.has(closeCode);
      if (closeCode === 4001 || closeCode === 4002) {
        clearReconnectSession();
      }
      const canSpectatorRetry =
        this.spectatorMode &&
        this.hasJoinedCurrentSession &&
        this.spectatorSession !== null;
      const canPlayerRetry =
        !this.spectatorMode &&
        (this.hasJoinedCurrentSession || this.isReconnectAttempt) &&
        stored !== null;
      const canAutoReconnect =
        !this.explicitDisconnect &&
        !isNonRetryable &&
        (canPlayerRetry || canSpectatorRetry) &&
        this.onlineWsUrl !== null &&
        this.lastState?.phase !== "MATCH_OVER" &&
        this.reconnectAttempts < MAX_AUTO_RECONNECT_ATTEMPTS;

      if (canAutoReconnect && this.onlineWsUrl) {
        this.reconnectAttempts += 1;
        const delayMs = Math.min(
          4_000,
          500 * Math.pow(2, this.reconnectAttempts - 1),
        );
        const targetUrl = this.onlineWsUrl;
        const spectateInfo = canSpectatorRetry ? this.spectatorSession : null;
        this.callbacks.onConnectionStatus?.({
          state: "reconnecting",
          attempt: this.reconnectAttempts,
          maxAttempts: MAX_AUTO_RECONNECT_ATTEMPTS,
          message: `Reconnecting (${this.reconnectAttempts}/${MAX_AUTO_RECONNECT_ATTEMPTS})...`,
        });
        this.clearReconnectTimer();
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          if (this.explicitDisconnect) {
            return;
          }
          if (spectateInfo) {
            this.openOnlineSocket(
              targetUrl,
              {
                type: "JOIN_SPECTATOR",
                roomCode: spectateInfo.roomCode,
                playerName: spectateInfo.playerName,
              },
              true,
              false,
            );
            return;
          }
          const latestSession = readReconnectSession();
          if (!latestSession) {
            this.mode = null;
            return;
          }
          this.openOnlineSocket(
            targetUrl,
            {
              type: "RECONNECT_ROOM",
              roomCode: latestSession.roomCode,
              playerId: latestSession.playerId,
              reconnectToken: latestSession.reconnectToken,
            },
            true,
            this.isReconnectAttempt,
          );
        }, delayMs);
        return;
      }

      if (
        !wasOpen ||
        !this.hasJoinedCurrentSession ||
        isNonRetryable ||
        this.reconnectAttempts >= MAX_AUTO_RECONNECT_ATTEMPTS
      ) {
        this.mode = null;
        this.isReconnectAttempt = false;
      }

      if (!this.explicitDisconnect) {
        const closeDetail = closeReason
          ? ` (${closeReason})`
          : closeCode && closeCode !== 1000
            ? ` (code ${closeCode})`
            : "";
        let message: string | null = null;
        if (timedOutConnect) {
          message =
            "Timed out connecting to multiplayer room server. Play vs Bots is always available offline!";
        } else if (this.hasJoinedCurrentSession) {
          message = `Disconnected from multiplayer room server${closeDetail}.`;
        } else if (!hadSocketError) {
          message = `Connection to multiplayer room server closed${closeDetail}.`;
        }
        this.callbacks.onConnectionStatus?.({
          state: "disconnected",
          ...(message ? { message } : {}),
        });
        if (message) {
          this.callbacks.onError(message);
        }
      }
    };

    this.clearConnectTimer();
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      if (this.ws !== socket || this.wsConnected) {
        return;
      }
      timedOutConnect = true;
      this.ws = null;
      this.wsConnected = false;
      this.pendingOpenMessages = [];
      try {
        socket.close();
      } catch {
        // Ignore close error on timed-out socket
      }
      if (this.lobbyView) {
        this.lobbyView = { ...this.lobbyView, connected: false };
        this.callbacks.onLobbyUpdate(this.lobbyView);
      }
      scheduleAutoReconnect(1006, "connection timed out", false);
    }, DEFAULT_CONNECT_TIMEOUT_MS);

    socket.addEventListener("open", () => {
      if (this.ws !== socket) {
        return;
      }
      this.clearConnectTimer();
      this.wsConnected = true;
      const queued = [...this.pendingOpenMessages];
      this.pendingOpenMessages = [];
      for (const msg of queued) {
        this.sendWsMessage(msg);
      }
    });

    socket.addEventListener("message", (event) => {
      if (this.ws !== socket || typeof event.data !== "string") {
        return;
      }
      this.handleServerMessage(event.data);
    });

    socket.addEventListener("error", () => {
      if (this.ws !== socket) {
        return;
      }
      hadSocketError = true;
      this.pendingOpenMessages = [];
      if (!isAutoRetry && !this.hasJoinedCurrentSession && !this.isReconnectAttempt) {
        this.callbacks.onError(
          "Unable to reach multiplayer room server. Play vs Bots is always available offline!",
        );
      }
    });

    socket.addEventListener("close", (event) => {
      if (this.ws !== socket) {
        return;
      }
      this.clearConnectTimer();
      this.stopPingHeartbeat();
      const wasOpen = this.wsConnected;
      this.wsConnected = false;
      this.ws = null;
      this.pendingOpenMessages = [];

      if (this.lobbyView) {
        this.lobbyView = { ...this.lobbyView, connected: false };
        this.callbacks.onLobbyUpdate(this.lobbyView);
      }

      scheduleAutoReconnect(event.code, event.reason, wasOpen);
    });
  }

  private startPingHeartbeat(): void {
    this.stopPingHeartbeat();
    if (!this.serverSupportsPing) {
      return;
    }
    const activeSocket = this.ws;
    if (!activeSocket || activeSocket.readyState !== WebSocket.OPEN) {
      return;
    }
    this.pingIntervalTimer = setInterval(() => {
      if (
        !this.serverSupportsPing ||
        this.mode !== "online" ||
        !this.ws ||
        this.ws !== activeSocket ||
        this.ws.readyState !== WebSocket.OPEN
      ) {
        this.stopPingHeartbeat();
        return;
      }
      if (this.pingTimeoutTimer === null) {
        this.pingTimeoutTimer = setTimeout(() => {
          this.pingTimeoutTimer = null;
          if (this.ws === activeSocket && this.mode === "online") {
            try {
              activeSocket.close(1006, "Heartbeat ping timed out");
            } catch {
              // Ignore close errors on dead socket
            }
          }
        }, PING_HEARTBEAT_TIMEOUT_MS);
      }
      this.pingInFlight = true;
      this.sendWsMessage({ type: "PING", clientTimeMs: Date.now() });
    }, PING_HEARTBEAT_INTERVAL_MS);
  }

  private stopPingHeartbeat(): void {
    if (this.pingIntervalTimer !== null) {
      clearInterval(this.pingIntervalTimer);
      this.pingIntervalTimer = null;
    }
    if (this.pingTimeoutTimer !== null) {
      clearTimeout(this.pingTimeoutTimer);
      this.pingTimeoutTimer = null;
    }
    this.pingInFlight = false;
  }

  private sendWsMessage(msg: ClientMessage): void {
    if (!this.ws) {
      return;
    }
    if (this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(msg));
      } catch {
        // Ignore send errors on closing/dropped sockets
      }
    } else if (this.ws.readyState === WebSocket.CONNECTING) {
      // Only queue room handshake frames while CONNECTING so stale gameplay actions never fire after reconnect
      if (
        msg.type === "CREATE_ROOM" ||
        msg.type === "JOIN_ROOM" ||
        msg.type === "RECONNECT_ROOM" ||
        msg.type === "QUICK_PLAY" ||
        msg.type === "QUICK_MATCH" ||
        msg.type === "JOIN_SPECTATOR" ||
        msg.type === "LIST_PUBLIC_ROOMS"
      ) {
        this.pendingOpenMessages.push(msg);
      }
    }
  }

  private handleServerMessage(raw: string): void {
    const msg = decodeServerWireMessage(raw);
    if (!msg) {
      return;
    }

    switch (msg.type) {
      case "ROOM_JOINED": {
        this.spectatorMode = false;
        this.spectatorSession = null;
        this.playerId = msg.playerId;
        this.hasJoinedCurrentSession = true;
        this.isReconnectAttempt = false;
        this.reconnectAttempts = 0;
        this.awaitingReadyAck = false;
        this.pendingV3MessageType = null;
        this.clearReconnectTimer();
        saveReconnectSession({
          roomCode: msg.roomCode,
          playerId: msg.playerId,
          reconnectToken: msg.reconnectToken,
        });
        this.serverSupportsReadyCheck = detectReadyCheckSupport(
          msg.lobby,
          this.serverSupportsReadyCheck,
        );
        if (!this.serverSupportsReadyCheck) {
          this.applyServerProtocolVersionFlags(1);
          this.serverSupportsPing = false;
          this.stopPingHeartbeat();
        }
        this.lobbyView = mapLobbyToView(
          msg.lobby,
          this.playerId,
          true,
          null,
          false,
          this.serverSupportsReadyCheck,
          this.getProtocolCapabilities(),
        );
        this.callbacks.onLobbyUpdate(this.lobbyView);
        this.callbacks.onConnectionStatus?.({
          state: "connected",
          ...(this.lastRttMs !== null ? { rttMs: this.lastRttMs } : {}),
        });
        if (this.serverSupportsPing) {
          this.startPingHeartbeat();
        }
        return;
      }
      case "SPECTATOR_JOINED": {
        this.spectatorMode = true;
        this.playerId = null;
        this.hasJoinedCurrentSession = true;
        this.isReconnectAttempt = false;
        this.reconnectAttempts = 0;
        this.awaitingReadyAck = false;
        this.pendingV3MessageType = null;
        this.clearReconnectTimer();
        this.serverSupportsReadyCheck = detectReadyCheckSupport(
          msg.lobby,
          this.serverSupportsReadyCheck,
        );
        if (!this.serverSupportsReadyCheck) {
          this.applyServerProtocolVersionFlags(1);
          this.serverSupportsPing = false;
          this.stopPingHeartbeat();
        }
        this.lobbyView = mapLobbyToView(
          msg.lobby,
          null,
          true,
          null,
          true,
          this.serverSupportsReadyCheck,
          this.getProtocolCapabilities(),
        );
        this.callbacks.onLobbyUpdate(this.lobbyView);
        this.callbacks.onSpectatorJoined?.({
          roomCode: msg.roomCode,
          spectatorId: msg.spectatorId,
          lobby: this.lobbyView,
        });
        this.callbacks.onConnectionStatus?.({
          state: "connected",
          ...(this.lastRttMs !== null ? { rttMs: this.lastRttMs } : {}),
        });
        if (this.serverSupportsPing) {
          this.startPingHeartbeat();
        }
        if (msg.state) {
          this.lastState = msg.state;
          this.remoteInterpolator.pushSnapshot(msg.state, Date.now());
          this.callbacks.onStateSnapshot(msg.state);
        }
        return;
      }
      case "PONG": {
        this.receivedPongOnSocket = true;
        this.pingInFlight = false;
        if (this.pingTimeoutTimer !== null) {
          clearTimeout(this.pingTimeoutTimer);
          this.pingTimeoutTimer = null;
        }
        if (msg.clientTimeMs !== undefined) {
          this.lastRttMs = Math.max(0, Math.round(Date.now() - msg.clientTimeMs));
          this.callbacks.onConnectionStatus?.({
            state: "connected",
            rttMs: this.lastRttMs,
          });
        }
        return;
      }
      case "PUBLIC_ROOMS": {
        this.callbacks.onPublicRooms?.(msg.rooms);
        return;
      }
      case "EMOTE_EVENT": {
        this.callbacks.onEmoteEvent?.(msg);
        return;
      }
      case "TEAM_PING_EVENT": {
        this.callbacks.onTeamPingEvent?.(msg);
        return;
      }
      case "HOST_TRANSFERRED": {
        this.awaitingReadyAck = false;
        this.serverSupportsReadyCheck = detectReadyCheckSupport(
          msg.lobby,
          this.serverSupportsReadyCheck,
        );
        this.lobbyView = mapLobbyToView(
          msg.lobby,
          this.playerId,
          this.wsConnected,
          null,
          this.spectatorMode,
          this.serverSupportsReadyCheck,
          this.getProtocolCapabilities(),
        );
        this.callbacks.onLobbyUpdate(this.lobbyView);
        this.callbacks.onHostTransferred?.(msg);
        return;
      }
      case "LOBBY_UPDATED": {
        this.awaitingReadyAck = false;
        this.pendingV3MessageType = null;
        this.serverSupportsReadyCheck = detectReadyCheckSupport(
          msg.lobby,
          this.serverSupportsReadyCheck,
        );
        if (!this.serverSupportsReadyCheck) {
          this.applyServerProtocolVersionFlags(1);
          this.serverSupportsPing = false;
          this.stopPingHeartbeat();
        }
        this.lobbyView = mapLobbyToView(
          msg.lobby,
          this.playerId,
          this.wsConnected,
          null,
          this.spectatorMode,
          this.serverSupportsReadyCheck,
          this.getProtocolCapabilities(),
        );
        if (!msg.lobby.started && this.lastState?.phase === "MATCH_OVER") {
          this.lastState = null;
        }
        this.callbacks.onLobbyUpdate(this.lobbyView);
        return;
      }
      case "STATE_SNAPSHOT": {
        this.pendingV3MessageType = null;
        this.pendingQuickMatchFallback = null;
        this.lastState = msg.state;
        this.remoteInterpolator.pushSnapshot(
          msg.state,
          Date.now(),
          msg.serverTimeMs,
        );
        if (msg.state.phase === "MATCH_OVER") {
          clearReconnectSession();
        }
        this.callbacks.onStateSnapshot(msg.state);
        return;
      }
      case "ENGINE_EVENTS": {
        this.pendingV3MessageType = null;
        if (msg.events.length > 0) {
          this.callbacks.onEngineEvents(msg.events);
        }
        return;
      }
      case "ERROR": {
        const clearsCredentials =
          msg.code === "ROOM_NOT_FOUND" ||
          msg.code === "INVALID_RECONNECT_TOKEN" ||
          msg.code === "KICKED";
        const isV3FallbackRejection =
          msg.code === "INVALID_MESSAGE" &&
          (this.pendingV3MessageType !== null ||
            msg.message.includes('"RETREAT_BRACE"') ||
            msg.message.includes('"GAUNTLET_ADVANCE"') ||
            msg.message.includes('"QUICK_MATCH"'));
        const isTerminal =
          clearsCredentials ||
          TERMINAL_JOIN_ERROR_CODES.has(msg.code) ||
          !this.hasJoinedCurrentSession;

        if (clearsCredentials) {
          clearReconnectSession();
        }
        if (isV3FallbackRejection) {
          const rejectedType = this.pendingV3MessageType;
          this.pendingV3MessageType = null;
          this.applyServerProtocolVersionFlags(LEGACY_PROTOCOL_VERSION);

          if (
            (rejectedType === "QUICK_MATCH" ||
              msg.message.includes('"QUICK_MATCH"')) &&
            this.pendingQuickMatchFallback &&
            this.pendingQuickMatchFallback.mode !== "gauntlet" &&
            this.ws &&
            this.ws.readyState === WebSocket.OPEN
          ) {
            const fb = this.pendingQuickMatchFallback;
            this.pendingQuickMatchFallback = null;
            this.sendWsMessage({
              type: "QUICK_PLAY",
              playerName: fb.name,
              species: fb.species,
              ...(fb.mode !== undefined ? { mode: fb.mode } : {}),
            });
            return;
          }
          this.pendingQuickMatchFallback = null;

          const friendlyV2Msg =
            rejectedType === "RETREAT_BRACE" ||
            msg.message.includes('"RETREAT_BRACE"')
              ? "Retreat Brace is not supported by this legacy Protocol v2 server — upgrade server to v3."
              : rejectedType === "GAUNTLET_ADVANCE" ||
                  msg.message.includes('"GAUNTLET_ADVANCE"')
                ? "Gauntlet stage progression requires a Protocol v3 server (connected server is legacy v2)."
                : "Quick Match v3 is not supported by this legacy Protocol v2 server — use classic Quick Play or upgrade server to v3.";
          if (isTerminal) {
            this.hasJoinedCurrentSession = false;
            this.spectatorMode = false;
            this.spectatorSession = null;
            this.isReconnectAttempt = false;
            this.reconnectAttempts = 0;
            this.awaitingReadyAck = false;
            this.clearReconnectTimer();
            this.clearConnectTimer();
            this.stopPingHeartbeat();
            this.closeActiveSocketOnly();
            this.pendingOpenMessages = [];
            this.mode = null;
          }
          if (this.lobbyView) {
            const caps = this.getProtocolCapabilities();
            this.lobbyView = {
              ...this.lobbyView,
              connected: !isTerminal && this.wsConnected,
              serverProtocolVersion: caps.serverProtocolVersion,
              supportsProtocolV3: caps.supportsProtocolV3,
              supportsGauntletCoop: caps.supportsGauntletCoop,
              supportsQuickMatch: caps.supportsQuickMatch,
              supportsRetreatBrace: caps.supportsRetreatBrace,
              error: friendlyV2Msg,
            };
            this.callbacks.onLobbyUpdate(this.lobbyView);
          }
          if (isTerminal) {
            this.callbacks.onConnectionStatus?.({
              state: "disconnected",
              message: friendlyV2Msg,
            });
          }
          this.callbacks.onError(friendlyV2Msg);
          return;
        }
        if (isTerminal) {
          this.hasJoinedCurrentSession = false;
          this.spectatorMode = false;
          this.spectatorSession = null;
          this.isReconnectAttempt = false;
          this.reconnectAttempts = 0;
          this.awaitingReadyAck = false;
          this.pendingV3MessageType = null;
          this.clearReconnectTimer();
          this.clearConnectTimer();
          this.stopPingHeartbeat();
          this.closeActiveSocketOnly();
          this.pendingOpenMessages = [];
          this.mode = null;
          if (this.lobbyView) {
            this.lobbyView = {
              ...this.lobbyView,
              connected: false,
              error: msg.message,
            };
            this.callbacks.onLobbyUpdate(this.lobbyView);
          }
          this.callbacks.onConnectionStatus?.({
            state: "disconnected",
            message: msg.message,
          });
          this.callbacks.onError(msg.message);
          return;
        }
        const isLegacyGenericInvalid =
          msg.message === "Message failed protocol validation.";
        if (
          msg.code === "INVALID_MESSAGE" &&
          this.awaitingReadyAck &&
          (isLegacyGenericInvalid || msg.message.includes('"SET_READY"'))
        ) {
          this.awaitingReadyAck = false;
          this.applyServerProtocolVersionFlags(1);
          this.serverSupportsPing = false;
          this.stopPingHeartbeat();
          const friendlyMsg =
            "This server build does not support Ready Up — host can launch directly, or redeploy the server for v2 features.";
          if (this.lobbyView) {
            this.lobbyView = {
              ...this.lobbyView,
              supportsReadyCheck: false,
              serverProtocolVersion: this.serverProtocolVersion,
              supportsProtocolV3: false,
              supportsGauntletCoop: false,
              supportsQuickMatch: false,
              supportsRetreatBrace: false,
              error: friendlyMsg,
            };
            this.callbacks.onLobbyUpdate(this.lobbyView);
          }
          this.callbacks.onError(friendlyMsg);
          return;
        }
        if (
          msg.code === "INVALID_MESSAGE" &&
          this.pingInFlight &&
          !this.receivedPongOnSocket &&
          (isLegacyGenericInvalid || msg.message.includes('"PING"'))
        ) {
          this.serverSupportsPing = false;
          this.stopPingHeartbeat();
          return;
        }
        if (this.lobbyView) {
          this.lobbyView = { ...this.lobbyView, error: msg.message };
          this.callbacks.onLobbyUpdate(this.lobbyView);
        }
        this.callbacks.onError(msg.message);
      }
    }
  }

  private tickSandbox(): void {
    if (!this.sandboxEngine || this.sandboxPaused) {
      return;
    }
    const now = Date.now();
    const dtSec = Math.min(0.15, Math.max(0.01, (now - this.sandboxLastTickMs) / 1000));
    this.sandboxLastTickMs = now;

    if (
      this.sandboxTurnClockFrozen &&
      this.sandboxEngine.getPhase() === "ACTIVE" &&
      this.sandboxEngine.getActivePlayerId() === this.playerId
    ) {
      return;
    }

    const events = this.sandboxEngine.tick(dtSec);
    const shouldSyncSnap = events.length > 0 || now - this.sandboxLastSnapMs >= 120;
    if (shouldSyncSnap) {
      this.sandboxLastSnapMs = now;
      this.publishSandboxResult(events, true);
    }
  }

  private publishSandboxResult(
    events: EngineEvent[],
    emitSnapshot: boolean,
  ): void {
    if (!this.sandboxEngine) {
      return;
    }
    if (events.length > 0) {
      this.callbacks.onEngineEvents(events);
    }
    let snap: MatchState | undefined;
    if (emitSnapshot) {
      snap = this.emitSandboxSnapshot() ?? undefined;
    }
    this.syncSandboxBots(snap);
  }

  private emitSandboxSnapshot(): MatchState | null {
    if (!this.sandboxEngine) {
      return null;
    }
    const snap = this.sandboxEngine.getSnapshot();
    this.lastState = snap;
    this.callbacks.onStateSnapshot(snap);
    return snap;
  }

  private syncSandboxBots(existingSnap?: MatchState): void {
    if (!this.sandboxEngine || this.sandboxPaused) {
      return;
    }
    const snap = existingSnap ?? this.sandboxEngine.getSnapshot();

    if (snap.phase === "MATCH_OVER") {
      this.clearSandboxBotTimers();
      this.sandboxBotMovedTurnKey = null;
      this.sandboxBotPendingPlan = null;
      if (this.sandboxTickTimer !== null) {
        clearInterval(this.sandboxTickTimer);
        this.sandboxTickTimer = null;
      }
      return;
    }

    if (snap.phase === "FINAL_FLOOD") {
      this.clearSandboxBotTimers();
      this.sandboxBotMovedTurnKey = null;
      this.sandboxBotPendingPlan = null;
      return;
    }

    // 1. Handle bot mutation drafts automatically
    if (snap.phase === "DRAFT_IF_READY" || snap.phase === "ROUND_DRAFT") {
      const pendingBotIds = new Set<string>();
      for (const draft of snap.pendingDrafts) {
        const critter = snap.critters.find((c) => c.id === draft.playerId);
        if (!critter || !critter.isBot) {
          continue;
        }
        pendingBotIds.add(critter.id);
        if (!this.sandboxBotDraftTimers.has(critter.id)) {
          const botId = critter.id;
          const timer = setTimeout(() => {
            this.sandboxBotDraftTimers.delete(botId);
            this.executeSandboxBotDraft(botId);
          }, 420);
          this.sandboxBotDraftTimers.set(botId, timer);
        }
      }
      for (const [botId, timer] of this.sandboxBotDraftTimers.entries()) {
        if (!pendingBotIds.has(botId)) {
          clearTimeout(timer);
          this.sandboxBotDraftTimers.delete(botId);
        }
      }
    } else if (this.sandboxBotDraftTimers.size > 0) {
      this.clearSandboxDraftTimers();
    }

    // 2. Allow KO'd 2v2 bot teammates to use their once-per-turn Drone Wind Nudge
    if (snap.mode === "2v2" && snap.phase === "ACTIVE" && snap.activePlayerId) {
      const nudgeEvents: EngineEvent[] = [];
      for (const c of snap.critters) {
        if (!c.isBot || c.alive || c.droneNudgeUsedThisTurn) continue;
        const nudge = planBotDroneNudge(snap, c.id);
        if (nudge) {
          nudgeEvents.push(...this.sandboxEngine.applyDroneNudge(c.id, nudge));
        }
      }
      if (nudgeEvents.length > 0) {
        this.publishSandboxResult(nudgeEvents, true);
        return;
      }
    }

    // 3. Handle active bot turn (move -> aim -> fire)
    const active = snap.critters.find((c) => c.id === snap.activePlayerId);
    if (!active || !active.isBot || !active.alive) {
      this.clearSandboxTurnTimers();
      this.sandboxBotMovedTurnKey = null;
      this.sandboxBotPendingPlan = null;
      return;
    }

    if (snap.phase === "ACTIVE") {
      const turnKey = `ACTIVE:${snap.round}:${snap.turnNumber}:${active.id}`;
      if (this.sandboxBotTurnKey === turnKey) {
        return;
      }
      this.clearSandboxTurnTimers();
      this.sandboxBotTurnKey = turnKey;

      const botId = active.id;
      if (
        this.sandboxBotMovedTurnKey === turnKey &&
        this.sandboxBotPendingPlan &&
        this.sandboxBotPendingPlan.turnKey === turnKey &&
        this.sandboxBotPendingPlan.botId === botId
      ) {
        this.scheduleSandboxBotFire(
          botId,
          turnKey,
          this.sandboxBotPendingPlan.plan,
        );
        return;
      }

      this.sandboxBotMovedTurnKey = null;
      this.sandboxBotPendingPlan = null;
      this.sandboxBotMoveTimer = setTimeout(() => {
        this.sandboxBotMoveTimer = null;
        this.executeSandboxBotTurn(botId, turnKey);
      }, 650);
      return;
    }

    if (snap.phase === "RETREAT") {
      const retreatKey = `RETREAT:${snap.round}:${snap.turnNumber}:${active.id}`;
      if (this.sandboxBotTurnKey === retreatKey) {
        return;
      }
      this.clearSandboxTurnTimers();
      this.sandboxBotMovedTurnKey = null;
      this.sandboxBotPendingPlan = null;
      this.sandboxBotTurnKey = retreatKey;

      const botId = active.id;
      this.sandboxBotMoveTimer = setTimeout(() => {
        this.sandboxBotMoveTimer = null;
        this.executeSandboxBotRetreat(botId);
      }, 600);
    }
  }

  private scheduleSandboxBotFire(
    botId: string,
    expectedKey: string,
    plan: BotPlan,
  ): void {
    this.sandboxBotFireTimer = setTimeout(() => {
      this.sandboxBotFireTimer = null;
      if (
        !this.sandboxEngine ||
        this.sandboxPaused ||
        this.sandboxBotTurnKey !== expectedKey
      ) {
        return;
      }
      if (
        this.sandboxEngine.getPhase() !== "ACTIVE" ||
        this.sandboxEngine.getActivePlayerId() !== botId
      ) {
        return;
      }
      this.sandboxBotMovedTurnKey = null;
      this.sandboxBotPendingPlan = null;
      let fireEvents: EngineEvent[] = [];
      let usedSpeciesSkill = false;
      if (plan.useSpeciesSkill) {
        fireEvents = this.sandboxEngine.applySpeciesSkill(
          botId,
          plan.useSpeciesSkill,
        );
        if (fireEvents.length > 0) {
          usedSpeciesSkill = true;
          const botState = this.sandboxEngine.getCritter(botId);
          this.emitRecordedAction(botId, {
            type: "SPECIES_SKILL",
            origin: botState
              ? {
                  x: botState.position.x,
                  y: botState.position.y + 0.6,
                  z: botState.position.z,
                }
              : { x: 0, y: 0, z: 0 },
            direction: plan.useSpeciesSkill.direction,
            ...(plan.useSpeciesSkill.power !== undefined
              ? { power: plan.useSpeciesSkill.power }
              : {}),
            ...(plan.useSpeciesSkill.target
              ? { target: plan.useSpeciesSkill.target }
              : {}),
          });
        }
      }
      if (!usedSpeciesSkill) {
        let usedGadget: GadgetId = plan.gadgetId;
        let usedDir = plan.direction;
        let usedPower = plan.power;
        let usedDroneTarget = plan.droneTarget;
        fireEvents = this.sandboxEngine.applyFire(botId, {
          gadgetId: plan.gadgetId,
          direction: plan.direction,
          power: plan.power,
          ...(plan.droneTarget ? { droneTarget: plan.droneTarget } : {}),
        });
        if (fireEvents.length === 0) {
          const safeFallback = buildSafeBotFallbackFire(plan.direction);
          usedGadget = safeFallback.gadgetId;
          usedDir = safeFallback.direction;
          usedPower = safeFallback.power;
          usedDroneTarget = undefined;
          fireEvents = this.sandboxEngine.applyFire(botId, safeFallback);
        }
        if (fireEvents.length > 0) {
          const botState = this.sandboxEngine.getCritter(botId);
          this.emitRecordedAction(botId, {
            type: "FIRE_ACTION",
            gadgetId: usedGadget,
            origin: botState
              ? {
                  x: botState.position.x,
                  y: botState.position.y + 0.6,
                  z: botState.position.z,
                }
              : { x: 0, y: 0, z: 0 },
            direction: usedDir,
            power: usedPower,
            ...(usedDroneTarget ? { targetPing: usedDroneTarget } : {}),
          });
        }
      }
      this.publishSandboxResult(fireEvents, true);
    }, 450);
  }

  private executeSandboxBotTurn(botId: string, expectedKey: string): void {
    if (
      !this.sandboxEngine ||
      this.sandboxPaused ||
      this.sandboxBotTurnKey !== expectedKey
    ) {
      return;
    }
    const snap = this.sandboxEngine.getSnapshot();
    if (snap.phase !== "ACTIVE" || snap.activePlayerId !== botId) {
      return;
    }

    const plan = planBotTurn(
      snap,
      this.sandboxEngine.world,
      botId,
      this.sandboxBotDifficulty,
    );
    const yaw = Math.atan2(plan.direction.x, plan.direction.z);
    const pitch = Math.asin(Math.max(-0.95, Math.min(0.95, plan.direction.y)));

    this.sandboxBotMovedTurnKey = expectedKey;
    this.sandboxBotPendingPlan = { turnKey: expectedKey, botId, plan };

    const moveEvents = this.sandboxEngine.applyMove(
      botId,
      plan.moveTarget,
      yaw,
      pitch,
    );
    this.emitRecordedAction(botId, {
      type: "MOVE_STATE",
      position: { ...plan.moveTarget },
      velocity: { x: 0, y: 0, z: 0 },
      yaw,
      pitch,
    });
    this.publishSandboxResult(moveEvents, true);

    if (plan.preUtilities && plan.preUtilities.length > 0) {
      for (const util of plan.preUtilities) {
        if (
          !this.sandboxEngine ||
          this.sandboxPaused ||
          this.sandboxEngine.getPhase() !== "ACTIVE" ||
          this.sandboxEngine.getActivePlayerId() !== botId
        ) {
          return;
        }
        const utilEvents = this.sandboxEngine.applyUtility(botId, util);
        if (utilEvents.length > 0) {
          this.emitRecordedAction(botId, {
            type: "UTILITY_ACTION",
            gadgetId: util.gadgetId,
            origin: { ...plan.moveTarget },
            direction: { ...util.direction },
          });
          this.publishSandboxResult(utilEvents, true);
        }
      }
    }

    if (
      plan.preSpeciesSkill &&
      this.sandboxEngine &&
      !this.sandboxPaused &&
      this.sandboxEngine.getPhase() === "ACTIVE" &&
      this.sandboxEngine.getActivePlayerId() === botId
    ) {
      const preSkillEvents = this.sandboxEngine.applySpeciesSkill(botId, {
        direction: plan.preSpeciesSkill.direction,
      });
      if (preSkillEvents.length > 0) {
        this.emitRecordedAction(botId, {
          type: "SPECIES_SKILL",
          origin: { ...plan.moveTarget },
          direction: { ...plan.preSpeciesSkill.direction },
        });
        this.publishSandboxResult(preSkillEvents, true);
      }
    }

    if (
      !this.sandboxEngine ||
      this.sandboxPaused ||
      this.sandboxBotTurnKey !== expectedKey ||
      this.sandboxEngine.getPhase() !== "ACTIVE" ||
      this.sandboxEngine.getActivePlayerId() !== botId
    ) {
      return;
    }

    this.scheduleSandboxBotFire(botId, expectedKey, plan);
  }

  private executeSandboxBotRetreat(botId: string): void {
    if (!this.sandboxEngine || this.sandboxPaused) {
      return;
    }
    const snap = this.sandboxEngine.getSnapshot();
    if (snap.phase !== "RETREAT" || snap.activePlayerId !== botId) {
      return;
    }
    const bot = snap.critters.find((c) => c.id === botId);
    if (!bot || !bot.alive) {
      return;
    }

    const retreatPlan = planBotRetreat(
      snap,
      this.sandboxEngine.world,
      botId,
      this.sandboxBotDifficulty,
    );
    const events: EngineEvent[] = [];
    if (retreatPlan.kind === "burrow") {
      const burrowEvents = this.sandboxEngine.applyRetreatBurrow(
        botId,
        retreatPlan.direction,
      );
      if (burrowEvents.length > 0) {
        this.emitRecordedAction(botId, {
          type: "RETREAT_BURROW",
          direction: retreatPlan.direction,
        });
        events.push(...burrowEvents);
      }
    } else if (retreatPlan.kind === "brace") {
      const braceEvents = this.sandboxEngine.useRetreatBrace(botId);
      if (braceEvents.length > 0) {
        this.emitRecordedAction(botId, { type: "RETREAT_BRACE" });
        events.push(...braceEvents);
      }
    } else if (retreatPlan.kind === "move") {
      const moveEvents = this.sandboxEngine.applyMove(
        botId,
        retreatPlan.target,
        retreatPlan.yaw,
        0,
      );
      this.emitRecordedAction(botId, {
        type: "MOVE_STATE",
        position: { ...retreatPlan.target },
        velocity: { x: 0, y: 0, z: 0 },
        yaw: retreatPlan.yaw,
        pitch: 0,
      });
      events.push(...moveEvents);
    }

    if (events.length > 0) {
      this.publishSandboxResult(events, true);
    }

    // Smoothly conclude bot RETREAT after a brief visual beat instead of idling for the full 6s timer
    if (
      this.sandboxEngine &&
      this.sandboxEngine.getPhase() === "RETREAT" &&
      this.sandboxEngine.getActivePlayerId() === botId
    ) {
      const retreatKey = this.sandboxBotTurnKey;
      this.sandboxBotFireTimer = setTimeout(() => {
        this.sandboxBotFireTimer = null;
        if (
          !this.sandboxEngine ||
          this.sandboxPaused ||
          this.sandboxBotTurnKey !== retreatKey ||
          this.sandboxEngine.getPhase() !== "RETREAT" ||
          this.sandboxEngine.getActivePlayerId() !== botId
        ) {
          return;
        }
        const endEvents = this.sandboxEngine.applyEndRetreat(botId);
        if (endEvents.length > 0) {
          this.publishSandboxResult(endEvents, true);
        }
      }, 550);
    }
  }

  private executeSandboxBotDraft(botId: string): void {
    if (!this.sandboxEngine || this.sandboxPaused) {
      return;
    }
    const snap = this.sandboxEngine.getSnapshot();
    const draft = snap.pendingDrafts.find((d) => d.playerId === botId);
    const bot = snap.critters.find((c) => c.id === botId);
    if (!draft || !bot) {
      return;
    }

    const collectedEvents: EngineEvent[] = [];

    // Spend accumulated Siege Coins in the Armory between rounds (up to 2 purchases)
    if (snap.phase === "ROUND_DRAFT") {
      for (let i = 0; i < 2; i++) {
        const freshSnap = this.sandboxEngine.getSnapshot();
        const freshBot = freshSnap.critters.find((c) => c.id === botId);
        if (!freshBot) {
          break;
        }
        const purchase = chooseBotShopPurchase(
          freshBot,
          this.sandboxBotDifficulty,
        );
        if (!purchase) {
          break;
        }
        const buyEvents = this.sandboxEngine.applyBuyAbility(
          botId,
          purchase.gadgetId,
          purchase.replaceGadgetId,
        );
        if (buyEvents.length === 0) {
          break;
        }
        this.emitRecordedAction(botId, {
          type: "BUY_ABILITY",
          gadgetId: purchase.gadgetId,
          ...(purchase.replaceGadgetId !== undefined
            ? { replaceGadgetId: purchase.replaceGadgetId }
            : {}),
        });
        collectedEvents.push(...buyEvents);
      }
    }

    const updatedBot = this.sandboxEngine.getCritter(botId) ?? bot;
    const smartPick = chooseBotMutationPick(
      updatedBot,
      draft.options,
      this.sandboxBotDifficulty,
    );
    if (!smartPick) {
      if (collectedEvents.length > 0) {
        this.publishSandboxResult(collectedEvents, true);
      }
      return;
    }

    const pickEvents = this.sandboxEngine.applyMutationPick(
      botId,
      smartPick.mutationId,
      smartPick.replaceSlot,
    );
    if (pickEvents.length > 0) {
      this.emitRecordedAction(botId, {
        type: "PICK_MUTATION",
        mutationId: smartPick.mutationId,
        ...(smartPick.replaceSlot !== undefined
          ? { replaceSlot: smartPick.replaceSlot }
          : {}),
      });
    }
    this.publishSandboxResult([...collectedEvents, ...pickEvents], true);
  }

  private clearSandboxTurnTimers(): void {
    this.sandboxBotTurnKey = null;
    if (this.sandboxBotMoveTimer !== null) {
      clearTimeout(this.sandboxBotMoveTimer);
      this.sandboxBotMoveTimer = null;
    }
    if (this.sandboxBotFireTimer !== null) {
      clearTimeout(this.sandboxBotFireTimer);
      this.sandboxBotFireTimer = null;
    }
  }

  private clearSandboxDraftTimers(): void {
    for (const timer of this.sandboxBotDraftTimers.values()) {
      clearTimeout(timer);
    }
    this.sandboxBotDraftTimers.clear();
  }

  private clearSandboxBotTimers(): void {
    this.clearSandboxTurnTimers();
    this.clearSandboxDraftTimers();
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private closeActiveSocketOnly(): void {
    if (this.ws) {
      const oldWs = this.ws;
      this.ws = null;
      this.wsConnected = false;
      try {
        oldWs.close();
      } catch {
        // Safe close
      }
    }
  }

  private cleanupSession(clearReconnect: boolean): void {
    if (this.sandboxTickTimer !== null) {
      clearInterval(this.sandboxTickTimer);
      this.sandboxTickTimer = null;
    }
    this.clearSandboxBotTimers();
    this.sandboxBotMovedTurnKey = null;
    this.sandboxBotPendingPlan = null;
    this.sandboxPaused = false;
    this.sandboxTurnClockFrozen = false;
    this.sandboxEngine = null;

    this.clearReconnectTimer();
    this.clearConnectTimer();
    this.stopPingHeartbeat();
    this.closeActiveSocketOnly();
    this.onlineWsUrl = null;
    this.spectatorMode = false;
    this.spectatorSession = null;
    this.lastRttMs = null;
    this.hasJoinedCurrentSession = false;
    this.isReconnectAttempt = false;
    this.reconnectAttempts = 0;
    this.pendingOpenMessages = [];
    this.applyServerProtocolVersionFlags(
      this.configuredServerProtocolVersion ?? PROTOCOL_VERSION,
    );
    this.serverSupportsPing = true;
    this.receivedPongOnSocket = false;
    this.pingInFlight = false;
    this.awaitingReadyAck = false;
    this.pendingV3MessageType = null;
    this.pendingQuickMatchFallback = null;
    this.remoteInterpolator.clear();

    if (clearReconnect) {
      clearReconnectSession();
    }

    this.mode = null;
    this.playerId = null;
    this.lobbyView = null;
    this.lastState = null;
  }
}
