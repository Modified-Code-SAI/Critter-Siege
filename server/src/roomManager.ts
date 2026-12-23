import { randomInt, randomUUID } from "node:crypto";
import {
  DEFAULT_MAX_ROUNDS,
  MatchEngine,
  ROUND_COUNT_CHOICES,
  buildSafeBotFallbackFire,
  chooseBotMutationPick,
  chooseBotShopPurchase,
  chooseBotStartingLoadout,
  describeClientMessageFailure,
  parseClientMessage,
  planBotDroneNudge,
  planBotRetreat,
  planBotTurn,
  resolveMapScale,
  type BotDifficulty,
  type BotPlan,
  type CarveOp,
  type ClientMessage,
  type EngineEvent,
  type GadgetId,
  type GameMode,
  type LobbyPlayer,
  type LobbyState,
  type MapScaleChoice,
  type MatchPlayerSeed,
  type MatchState,
  type PublicRoomSummary,
  type RoundCountChoice,
  type ServerMessage,
  type SpeciesId,
  type TeamId,
  type ThemeId,
} from "@critter/shared";
import { BotWorkerPool } from "./botWorkerPool.js";

/** Configurable timing options for RoomManager (overridable for fast deterministic tests). */
export interface RoomManagerOptions {
  tickIntervalMs?: number;
  disconnectGraceMs?: number;
  lobbyDisconnectGraceMs?: number;
  maxGracePausePerMatchMs?: number;
  botThinkDelayMs?: number;
  botAimDelayMs?: number;
  bossTurnDelayMs?: number;
  socialCooldownMs?: number;
  maxRounds?: number;
  floodDurationSec?: number;
  roomCleanupIntervalMs?: number;
  finishedRoomTtlMs?: number;
  idleRoomTtlMs?: number;
  idleLobbyTtlMs?: number;
  maxActiveRooms?: number;
  maxRoomsPerIp?: number;
  botPool?: BotWorkerPool;
}

/** Minimal WebSocket-compatible interface for decoupling room logic from concrete socket implementations. */
export interface ClientSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

/** WebSocket application close code sent when another connection supersedes an active session. */
export const WS_CLOSE_SESSION_SUPERSEDED = 4001;

/** WebSocket application close code sent when a player is kicked from a room lobby by the host. */
export const WS_CLOSE_KICKED = 4002;

/** Minimum charge hold duration (ms) required server-side to honor `perfectLaunch` bonus damage. */
export const MIN_PERFECT_LAUNCH_CHARGE_MS = 150;

const WS_READY_OPEN = 1;
const DEFAULT_TICK_INTERVAL_MS = 100;
const DEFAULT_DISCONNECT_GRACE_MS = 15_000;
const DEFAULT_LOBBY_DISCONNECT_GRACE_MS = 15_000;
const DEFAULT_MAX_GRACE_PAUSE_PER_MATCH_MS = 30_000;
const DEFAULT_BOT_THINK_DELAY_MS = 600;
const DEFAULT_BOSS_TURN_DELAY_MS = 600;
const DEFAULT_SOCIAL_COOLDOWN_MS = 1_500;
const DEFAULT_ROOM_CLEANUP_INTERVAL_MS = 30_000;
const DEFAULT_FINISHED_ROOM_TTL_MS = 60_000;
const DEFAULT_IDLE_ROOM_TTL_MS = 300_000;
const DEFAULT_IDLE_LOBBY_TTL_MS = 30_000;
const MAX_ROOM_PLAYERS = 4;
const MAX_GAUNTLET_PLAYERS = 2;
const MAX_ROOM_SPECTATORS = 8;
const MAX_PUBLIC_ROOMS_LIST = 50;
const DEFAULT_MAX_ACTIVE_ROOMS = 256;
const DEFAULT_MAX_ROOMS_PER_IP = 8;
const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ";

const BOT_SPECIES_CYCLE: readonly SpeciesId[] = [
  "mole",
  "norway_rat",
  "badger",
  "glider_squirrel",
  "hedgehog",
  "armadillo",
];

const BOT_NAMES: readonly string[] = [
  "Digby (Bot)",
  "Pip (Bot)",
  "Bramble (Bot)",
  "Zephyr (Bot)",
  "Thistle (Bot)",
  "Tumble (Bot)",
];

interface HumanSeat {
  id: string;
  name: string;
  species: SpeciesId;
  team: TeamId;
  color?: string;
  bonusGadget: GadgetId | null;
  startingLoadout?: GadgetId[];
  reconnectToken: string;
  socket: ClientSocketLike | null;
  connected: boolean;
  ready: boolean;
  disconnectedAtMs: number | null;
  connectionEpoch: number;
  chargeStartedAtMs: number | null;
  gracePauseTurnKey: string | null;
  gracePauseUsedMs: number;
  lastEmoteAtMs: number;
  lastTeamPingAtMs: number;
}

interface SpectatorSeat {
  id: string;
  name: string;
  socket: ClientSocketLike;
  joinedAtMs: number;
}

interface TurnAutomationState {
  kind: "grace" | "bot" | "bot_retreat";
  round: number;
  turnNumber: number;
  playerId: string;
  pausesClock?: boolean;
}

interface RoomRecord {
  roomCode: string;
  hostId: string;
  creatorIp?: string;
  theme: ThemeId;
  mode: GameMode;
  botCount: number;
  botDifficulty: BotDifficulty;
  isPublic: boolean;
  createdAtMs: number;
  mapScale?: MapScaleChoice;
  maxRounds: RoundCountChoice;
  hasExplicitMaxRounds: boolean;
  started: boolean;
  nextHumanSeq: number;
  nextSpectatorSeq: number;
  humans: HumanSeat[];
  spectators: SpectatorSeat[];
  engine: MatchEngine | null;
  tickTimer: ReturnType<typeof setInterval> | null;
  lastTickMs: number;
  lastSnapshotMs: number;
  lastActivityMs: number;
  lastHumanActivityMs: number;
  finishedAtMs: number | null;
  activeTurnAutomation: TurnAutomationState | null;
  activeTurnTimer: ReturnType<typeof setTimeout> | null;
  bossTurnTimer: ReturnType<typeof setTimeout> | null;
  bossTurnScheduledKey: string | null;
  lastBossAutoTurnKey: string | null;
  hostTransferTimer: ReturnType<typeof setTimeout> | null;
  automationEpoch: number;
  draftTimers: Map<string, ReturnType<typeof setTimeout>>;
  cachedCarveRev?: number;
  cachedCarveLog?: CarveOp[];
  lastMoveBroadcastMs?: number;
}

interface SocketBinding {
  roomCode: string;
  playerId: string;
  epoch: number;
  role: "player" | "spectator";
}

/**
 * Authoritative 4-letter room manager for Critter Siege multiplayer lobbies.
 * Validates client messages, drives MatchEngine ticks, runs AI bots and
 * disconnect grace fallbacks, supports Anytime Armory purchases, replays
 * full cumulative carveLog state across all rounds on reconnect, and reaps
 * expired finished/idle rooms automatically.
 */
export class RoomManager {
  private readonly tickIntervalMs: number;
  private readonly disconnectGraceMs: number;
  private readonly lobbyDisconnectGraceMs: number;
  private readonly maxGracePausePerMatchMs: number;
  private readonly botThinkDelayMs: number;
  private readonly botAimDelayMs: number;
  private readonly bossTurnDelayMs: number;
  private readonly socialCooldownMs: number;
  private readonly roomCleanupIntervalMs: number;
  private readonly finishedRoomTtlMs: number;
  private readonly idleRoomTtlMs: number;
  private readonly idleLobbyTtlMs: number;
  private readonly maxActiveRooms: number;
  private readonly maxRoomsPerIp: number;
  private readonly maxRounds?: number;
  private readonly floodDurationSec?: number;
  private readonly rooms = new Map<string, RoomRecord>();
  private readonly socketBindings = new Map<ClientSocketLike, SocketBinding>();
  public publicRoomsVersion = 0;
  private readonly botPool: BotWorkerPool;
  private readonly ownsBotPool: boolean;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  public constructor(options?: RoomManagerOptions) {
    this.tickIntervalMs = Math.max(
      10,
      options?.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS,
    );
    this.disconnectGraceMs = Math.max(
      10,
      options?.disconnectGraceMs ?? DEFAULT_DISCONNECT_GRACE_MS,
    );
    this.lobbyDisconnectGraceMs = Math.max(
      0,
      options?.lobbyDisconnectGraceMs ?? DEFAULT_LOBBY_DISCONNECT_GRACE_MS,
    );
    this.maxGracePausePerMatchMs = Math.max(
      0,
      options?.maxGracePausePerMatchMs ?? DEFAULT_MAX_GRACE_PAUSE_PER_MATCH_MS,
    );
    this.botThinkDelayMs = Math.max(
      10,
      options?.botThinkDelayMs ?? DEFAULT_BOT_THINK_DELAY_MS,
    );
    this.botAimDelayMs =
      options?.botAimDelayMs !== undefined
        ? Math.max(0, options.botAimDelayMs)
        : this.botThinkDelayMs >= 100
          ? Math.min(350, Math.round(this.botThinkDelayMs * 0.5))
          : 0;
    this.bossTurnDelayMs =
      options?.bossTurnDelayMs !== undefined
        ? Math.max(10, options.bossTurnDelayMs)
        : options?.botThinkDelayMs !== undefined
          ? Math.max(10, options.botThinkDelayMs)
          : DEFAULT_BOSS_TURN_DELAY_MS;
    this.socialCooldownMs =
      options?.socialCooldownMs !== undefined
        ? Math.max(0, options.socialCooldownMs)
        : DEFAULT_SOCIAL_COOLDOWN_MS;
    this.roomCleanupIntervalMs = Math.max(
      10,
      options?.roomCleanupIntervalMs ?? DEFAULT_ROOM_CLEANUP_INTERVAL_MS,
    );
    this.finishedRoomTtlMs = Math.max(
      0,
      options?.finishedRoomTtlMs ?? DEFAULT_FINISHED_ROOM_TTL_MS,
    );
    this.idleRoomTtlMs = Math.max(
      0,
      options?.idleRoomTtlMs ?? DEFAULT_IDLE_ROOM_TTL_MS,
    );
    this.idleLobbyTtlMs = Math.max(
      0,
      options?.idleLobbyTtlMs ??
        Math.min(DEFAULT_IDLE_LOBBY_TTL_MS, this.idleRoomTtlMs),
    );
    this.maxActiveRooms = Math.max(
      1,
      options?.maxActiveRooms ?? DEFAULT_MAX_ACTIVE_ROOMS,
    );
    this.maxRoomsPerIp = Math.max(
      1,
      options?.maxRoomsPerIp ?? DEFAULT_MAX_ROOMS_PER_IP,
    );
    if (options?.botPool) {
      this.botPool = options.botPool;
      this.ownsBotPool = false;
    } else {
      this.botPool = new BotWorkerPool();
      this.ownsBotPool = true;
    }
    if (options?.maxRounds !== undefined) {
      this.maxRounds = options.maxRounds;
    }
    if (options?.floodDurationSec !== undefined) {
      this.floodDurationSec = options.floodDurationSec;
    }

    this.cleanupTimer = setInterval(() => {
      this.sweepExpiredRooms();
    }, this.roomCleanupIntervalMs);
    this.cleanupTimer.unref?.();
  }

  /** Return the current number of active rooms held in memory. */
  public getRoomCount(): number {
    return this.rooms.size;
  }

  /** Return true if the given socket is currently bound to an active room seat or spectator slot. */
  public isSocketInRoom(socket: ClientSocketLike): boolean {
    return this.socketBindings.has(socket);
  }

  /** Return sorted summaries of active public rooms (open lobbies first, newest first, capped at 50). */
  public listPublicRooms(mode?: GameMode): PublicRoomSummary[] {
    if (this.disposed) {
      return [];
    }
    this.sweepExpiredRooms();
    const summaries: PublicRoomSummary[] = [];
    for (const room of this.rooms.values()) {
      if (!room.isPublic) {
        continue;
      }
      if (mode !== undefined && room.mode !== mode) {
        continue;
      }
      const hostName =
        room.humans.find((h) => h.id === room.hostId)?.name ??
        room.humans[0]?.name ??
        "Host";
      summaries.push({
        roomCode: room.roomCode,
        hostName,
        theme: room.theme,
        mode: room.mode,
        mapScale: room.mapScale ?? "auto",
        maxRounds: room.maxRounds,
        botDifficulty: room.botDifficulty,
        humanCount: room.humans.length,
        maxPlayers: this.getMaxHumansForMode(room.mode),
        started: room.started,
        spectatorCount: room.spectators.length,
        createdAtMs: room.createdAtMs,
      });
    }
    summaries.sort((a, b) => {
      if (a.started !== b.started) {
        return a.started ? 1 : -1;
      }
      if (b.createdAtMs !== a.createdAtMs) {
        return b.createdAtMs - a.createdAtMs;
      }
      return a.roomCode.localeCompare(b.roomCode);
    });
    return summaries.slice(0, MAX_PUBLIC_ROOMS_LIST);
  }

  /**
   * Sweep and dispose rooms that have exceeded either the finished-match TTL
   * or the idle all-disconnected TTL (tracked via `lastHumanActivityMs`),
   * and prune stale disconnected lobby ghost seats. Returns the count of reaped rooms.
   */
  public sweepExpiredRooms(nowMs: number = Date.now()): number {
    if (this.disposed) {
      return 0;
    }
    let removed = 0;
    for (const room of Array.from(this.rooms.values())) {
      const finishedExpired =
        room.finishedAtMs !== null &&
        nowMs - room.finishedAtMs >= this.finishedRoomTtlMs;
      const allDisconnected = room.humans.every((h) => !h.connected);
      const idleTtl = room.started ? this.idleRoomTtlMs : this.idleLobbyTtlMs;
      const idleExpired =
        allDisconnected && nowMs - room.lastHumanActivityMs >= idleTtl;

      if (!finishedExpired && !idleExpired) {
        if (!room.started) {
          const prevHostId = room.hostId;
          if (this.pruneDisconnectedLobbySeats(room, nowMs)) {
            if (room.humans.length === 0) {
              this.disposeRoomRecord(room);
              removed += 1;
            } else {
              const lobby = this.buildLobbyState(room);
              if (room.hostId !== prevHostId) {
                const newHost = room.humans.find((h) => h.id === room.hostId);
                if (newHost) {
                  this.broadcastMessage(room, {
                    type: "HOST_TRANSFERRED",
                    newHostId: newHost.id,
                    newHostName: newHost.name,
                    lobby,
                  });
                }
              }
              this.broadcastLobby(room, undefined, lobby);
            }
          }
        }
        continue;
      }

      this.disposeRoomRecord(room);
      removed += 1;
    }
    return removed;
  }

  /** Parse and dispatch a raw JSON payload received from a client socket. */
  public handleMessage(
    socket: ClientSocketLike,
    raw: string,
    clientIp?: string,
  ): void {
    if (this.disposed) {
      return;
    }

    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      this.sendError(socket, "INVALID_JSON", "Payload must be valid JSON.");
      return;
    }

    const msg = parseClientMessage(decoded);
    if (!msg) {
      const reason = describeClientMessageFailure(decoded);
      this.sendError(
        socket,
        "INVALID_MESSAGE",
        `Message failed protocol validation (${reason}).`,
      );
      return;
    }

    switch (msg.type) {
      case "CREATE_ROOM":
        this.handleCreateRoom(socket, msg, clientIp);
        return;
      case "JOIN_ROOM":
        this.handleJoinRoom(socket, msg);
        return;
      case "RECONNECT_ROOM":
        this.handleReconnectRoom(socket, msg);
        return;
      case "LOBBY_CONFIG":
        this.handleLobbyConfig(socket, msg);
        return;
      case "START_MATCH":
        this.handleStartMatch(socket);
        return;
      case "MOVE_STATE":
        this.handleMoveState(socket, msg);
        return;
      case "UTILITY_ACTION":
        this.handleUtilityAction(socket, msg);
        return;
      case "FIRE_ACTION":
        this.handleFireAction(socket, msg);
        return;
      case "SPECIES_SKILL":
        this.handleSpeciesSkill(socket, msg);
        return;
      case "BUY_ABILITY":
        this.handleBuyAbility(socket, msg);
        return;
      case "RETREAT_BURROW":
        this.handleRetreatBurrow(socket, msg);
        return;
      case "DRONE_NUDGE":
        this.handleDroneNudge(socket, msg);
        return;
      case "PICK_MUTATION":
        this.handlePickMutation(socket, msg);
        return;
      case "REROLL_DRAFT":
        this.handleRerollDraft(socket);
        return;
      case "LEAVE_ROOM":
        this.handleLeaveRoom(socket);
        return;
      case "CHARGE_START":
        this.handleChargeStart(socket);
        return;
      case "LIST_PUBLIC_ROOMS":
        this.handleListPublicRooms(socket);
        return;
      case "QUICK_PLAY":
        this.handleQuickPlay(socket, msg, clientIp);
        return;
      case "JOIN_SPECTATOR":
        this.handleJoinSpectator(socket, msg);
        return;
      case "SET_READY":
        this.handleSetReady(socket, msg);
        return;
      case "KICK_PLAYER":
        this.handleKickPlayer(socket, msg);
        return;
      case "TRANSFER_HOST":
        this.handleTransferHost(socket, msg);
        return;
      case "SEND_EMOTE":
        this.handleSendEmote(socket, msg);
        return;
      case "TEAM_PING":
        this.handleTeamPing(socket, msg);
        return;
      case "PING":
        this.handlePing(socket, msg);
        return;
      case "REMATCH_LOBBY":
        this.handleRematchLobby(socket);
        return;
      case "END_RETREAT":
        this.handleEndRetreat(socket);
        return;
      case "RETREAT_BRACE":
        this.handleRetreatBrace(socket);
        return;
      case "GAUNTLET_ADVANCE":
        this.handleGauntletAdvance(socket);
        return;
      case "QUICK_MATCH":
        this.handleQuickMatch(socket, msg, clientIp);
        return;
    }
  }

  /**
   * Handle a dropped client socket while preserving the player's seat and reconnectToken.
   * If the match is running, arms disconnect grace fallback timers so the match never stalls.
   */
  public handleDisconnect(socket: ClientSocketLike): void {
    const binding = this.socketBindings.get(socket);
    if (!binding) {
      return;
    }
    this.socketBindings.delete(socket);

    const room = this.rooms.get(binding.roomCode);
    if (!room) {
      return;
    }

    if (binding.role === "spectator") {
      const specIdx = room.spectators.findIndex(
        (s) => s.id === binding.playerId && s.socket === socket,
      );
      if (specIdx !== -1) {
        room.spectators.splice(specIdx, 1);
        if (!room.started) {
          this.broadcastLobby(room);
        }
      }
      return;
    }

    const seat = room.humans.find((h) => h.id === binding.playerId);
    if (
      !seat ||
      seat.socket !== socket ||
      binding.epoch !== seat.connectionEpoch
    ) {
      return;
    }

    const nowMs = Date.now();
    seat.socket = null;
    seat.connected = false;
    seat.disconnectedAtMs = nowMs;
    seat.chargeStartedAtMs = null;
    room.lastActivityMs = nowMs;
    room.lastHumanActivityMs = nowMs;

    if (room.started && room.engine) {
      if (room.hostId === seat.id) {
        this.scheduleMidMatchHostTransfer(room, seat.id, seat.connectionEpoch);
      }
      const snapshot = this.buildMatchSnapshot(room);
      this.broadcastSnapshot(room, undefined, snapshot);
      this.syncAutomation(room, snapshot);
    } else {
      seat.ready = false;
      if (room.hostId === seat.id) {
        this.tryTransferHostFrom(room, seat.id, false);
      }
      this.broadcastLobby(room);
    }
  }

  /** Clear all active room intervals, timers, and bot workers cleanly so Node/Vitest can exit immediately. */
  public dispose(): void {
    this.disposed = true;
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    if (this.ownsBotPool) {
      this.botPool.dispose();
    }
    for (const room of this.rooms.values()) {
      this.clearRoomTimers(room, true);
    }
    this.rooms.clear();
    this.socketBindings.clear();
  }

  private getMaxHumansForMode(mode: GameMode): number {
    return mode === "gauntlet" ? MAX_GAUNTLET_PLAYERS : MAX_ROOM_PLAYERS;
  }

  private handleCreateRoom(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "CREATE_ROOM" }>,
    clientIp?: string,
  ): void {
    if (this.socketBindings.has(socket)) {
      this.sendError(socket, "ALREADY_IN_ROOM", "Socket is already in a room.");
      return;
    }

    this.sweepExpiredRooms();

    if (this.rooms.size >= this.maxActiveRooms) {
      this.sendError(
        socket,
        "SERVER_BUSY",
        "Server is at room capacity. Please try again shortly.",
      );
      return;
    }

    if (clientIp) {
      let activeForIp = 0;
      for (const existing of this.rooms.values()) {
        if (existing.creatorIp === clientIp) {
          activeForIp += 1;
        }
      }
      if (activeForIp >= this.maxRoomsPerIp) {
        this.sendError(
          socket,
          "TOO_MANY_ROOMS",
          "Too many active rooms created from this IP address.",
        );
        return;
      }
    }

    const roomCode = this.generateUniqueRoomCode();
    if (!roomCode) {
      this.sendError(
        socket,
        "SERVER_BUSY",
        "Unable to allocate room code right now. Please try again shortly.",
      );
      return;
    }
    const hostId = "p1";
    const reconnectToken = randomUUID();
    const hostSeat: HumanSeat = {
      id: hostId,
      name: msg.playerName,
      species: msg.species,
      team: "A",
      ...(msg.color !== undefined ? { color: msg.color } : {}),
      bonusGadget: msg.bonusGadget ?? null,
      ...(msg.startingLoadout !== undefined
        ? { startingLoadout: [...msg.startingLoadout] }
        : {}),
      reconnectToken,
      socket,
      connected: true,
      ready: false,
      disconnectedAtMs: null,
      connectionEpoch: 0,
      chargeStartedAtMs: null,
      gracePauseTurnKey: null,
      gracePauseUsedMs: 0,
      lastEmoteAtMs: 0,
      lastTeamPingAtMs: 0,
    };

    const defaultMaxRounds: RoundCountChoice =
      this.maxRounds !== undefined &&
      ROUND_COUNT_CHOICES.includes(this.maxRounds as RoundCountChoice)
        ? (this.maxRounds as RoundCountChoice)
        : DEFAULT_MAX_ROUNDS;

    const mode: GameMode = msg.mode ?? "ffa";
    const maxHumans = this.getMaxHumansForMode(mode);
    const maxBots = Math.max(0, maxHumans - 1);
    const nowMs = Date.now();
    const room: RoomRecord = {
      roomCode,
      hostId,
      ...(clientIp ? { creatorIp: clientIp } : {}),
      theme: mode === "gauntlet" ? "emerald_spire" : (msg.theme ?? "emerald_spire"),
      mode,
      botCount: Math.max(0, Math.min(maxBots, msg.botCount ?? 0)),
      botDifficulty: msg.botDifficulty ?? "tactical",
      isPublic: msg.isPublic === true,
      createdAtMs: nowMs,
      mapScale: msg.mapScale ?? "auto",
      maxRounds: msg.maxRounds ?? defaultMaxRounds,
      hasExplicitMaxRounds: msg.maxRounds !== undefined,
      started: false,
      nextHumanSeq: 2,
      nextSpectatorSeq: 1,
      humans: [hostSeat],
      spectators: [],
      engine: null,
      tickTimer: null,
      lastTickMs: nowMs,
      lastSnapshotMs: nowMs,
      lastActivityMs: nowMs,
      lastHumanActivityMs: nowMs,
      finishedAtMs: null,
      activeTurnAutomation: null,
      activeTurnTimer: null,
      bossTurnTimer: null,
      bossTurnScheduledKey: null,
      lastBossAutoTurnKey: null,
      hostTransferTimer: null,
      automationEpoch: 0,
      draftTimers: new Map(),
    };

    this.rooms.set(roomCode, room);
    this.publicRoomsVersion += 1;
    this.socketBindings.set(socket, {
      roomCode,
      playerId: hostId,
      epoch: 0,
      role: "player",
    });

    const lobby = this.buildLobbyState(room);
    this.sendMessage(socket, {
      type: "ROOM_JOINED",
      roomCode,
      playerId: hostId,
      reconnectToken,
      hostId,
      lobby,
    });
  }

  private handleJoinRoom(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "JOIN_ROOM" }>,
  ): void {
    if (this.socketBindings.has(socket)) {
      this.sendError(socket, "ALREADY_IN_ROOM", "Socket is already in a room.");
      return;
    }

    const room = this.rooms.get(msg.roomCode);
    if (!room) {
      this.sendError(socket, "ROOM_NOT_FOUND", `Room ${msg.roomCode} not found.`);
      return;
    }
    if (room.started) {
      this.sendError(
        socket,
        "MATCH_ALREADY_STARTED",
        "Cannot join a match that has already started.",
      );
      return;
    }

    const nowMs = Date.now();
    this.pruneDisconnectedLobbySeats(room, nowMs);

    const maxHumans = this.getMaxHumansForMode(room.mode);
    if (room.humans.length >= maxHumans) {
      this.sendError(
        socket,
        "ROOM_FULL",
        room.mode === "gauntlet"
          ? "Gauntlet Co-op room is full (max 2 human heroes)."
          : "Room is full (max 4 human players).",
      );
      return;
    }

    this.joinExistingRoom(socket, room, {
      playerName: msg.playerName,
      species: msg.species,
      ...(msg.color !== undefined ? { color: msg.color } : {}),
      ...(msg.bonusGadget !== undefined ? { bonusGadget: msg.bonusGadget } : {}),
      ...(msg.startingLoadout !== undefined
        ? { startingLoadout: msg.startingLoadout }
        : {}),
    });
  }

  private joinExistingRoom(
    socket: ClientSocketLike,
    room: RoomRecord,
    params: {
      playerName: string;
      species: SpeciesId;
      color?: string;
      bonusGadget?: GadgetId | null;
      startingLoadout?: GadgetId[];
    },
  ): void {
    const nowMs = Date.now();
    const playerId = `p${room.nextHumanSeq}`;
    room.nextHumanSeq += 1;
    const reconnectToken = randomUUID();
    const teamA = room.humans.filter((h) => h.team === "A").length;
    const teamB = room.humans.filter((h) => h.team === "B").length;
    const assignedTeam: TeamId =
      room.mode === "gauntlet" ? "A" : teamA <= teamB ? "A" : "B";

    const seat: HumanSeat = {
      id: playerId,
      name: params.playerName,
      species: params.species,
      team: assignedTeam,
      ...(params.color !== undefined ? { color: params.color } : {}),
      bonusGadget: params.bonusGadget ?? null,
      ...(params.startingLoadout !== undefined
        ? { startingLoadout: [...params.startingLoadout] }
        : {}),
      reconnectToken,
      socket,
      connected: true,
      ready: false,
      disconnectedAtMs: null,
      connectionEpoch: 0,
      chargeStartedAtMs: null,
      gracePauseTurnKey: null,
      gracePauseUsedMs: 0,
      lastEmoteAtMs: 0,
      lastTeamPingAtMs: 0,
    };
    room.humans.push(seat);
    room.lastActivityMs = nowMs;
    room.lastHumanActivityMs = nowMs;
    const maxHumans = this.getMaxHumansForMode(room.mode);
    room.botCount = Math.min(
      room.botCount,
      Math.max(0, maxHumans - room.humans.length),
    );
    this.ensureConnectedHost(room, playerId);
    this.socketBindings.set(socket, {
      roomCode: room.roomCode,
      playerId,
      epoch: 0,
      role: "player",
    });

    const lobby = this.buildLobbyState(room);
    this.sendMessage(socket, {
      type: "ROOM_JOINED",
      roomCode: room.roomCode,
      playerId,
      reconnectToken,
      hostId: room.hostId,
      lobby,
    });
    this.broadcastLobby(room, socket, lobby);
  }

  private handleListPublicRooms(socket: ClientSocketLike): void {
    this.sendMessage(socket, {
      type: "PUBLIC_ROOMS",
      rooms: this.listPublicRooms(),
    });
  }

  private findBestPublicRoom(
    mode: GameMode | undefined,
    nowMs: number,
  ): RoomRecord | null {
    const candidates: Array<{
      room: RoomRecord;
      connectedHumans: number;
      humanCount: number;
    }> = [];

    for (const room of this.rooms.values()) {
      if (!room.isPublic || room.started) {
        continue;
      }
      if (mode !== undefined && room.mode !== mode) {
        continue;
      }
      this.pruneDisconnectedLobbySeats(room, nowMs);
      const maxHumans = this.getMaxHumansForMode(room.mode);
      if (room.humans.length === 0 || room.humans.length >= maxHumans) {
        continue;
      }
      const connectedHumans = room.humans.filter((h) => h.connected).length;
      candidates.push({
        room,
        connectedHumans,
        humanCount: room.humans.length,
      });
    }

    if (candidates.length === 0) {
      return null;
    }

    candidates.sort((a, b) => {
      const aHasConnected = a.connectedHumans > 0 ? 1 : 0;
      const bHasConnected = b.connectedHumans > 0 ? 1 : 0;
      if (bHasConnected !== aHasConnected) {
        return bHasConnected - aHasConnected;
      }
      if (b.connectedHumans !== a.connectedHumans) {
        return b.connectedHumans - a.connectedHumans;
      }
      if (b.humanCount !== a.humanCount) {
        return b.humanCount - a.humanCount;
      }
      return a.room.createdAtMs - b.room.createdAtMs;
    });

    return candidates[0]?.room ?? null;
  }

  private handleQuickPlay(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "QUICK_PLAY" }>,
    clientIp?: string,
  ): void {
    if (this.socketBindings.has(socket)) {
      this.sendError(socket, "ALREADY_IN_ROOM", "Socket is already in a room.");
      return;
    }

    const nowMs = Date.now();
    this.sweepExpiredRooms(nowMs);

    const bestRoom = this.findBestPublicRoom(msg.mode, nowMs);
    if (bestRoom) {
      this.joinExistingRoom(socket, bestRoom, {
        playerName: msg.playerName,
        species: msg.species,
        ...(msg.color !== undefined ? { color: msg.color } : {}),
        ...(msg.bonusGadget !== undefined
          ? { bonusGadget: msg.bonusGadget }
          : {}),
        ...(msg.startingLoadout !== undefined
          ? { startingLoadout: msg.startingLoadout }
          : {}),
      });
      return;
    }

    this.handleCreateRoom(
      socket,
      {
        type: "CREATE_ROOM",
        playerName: msg.playerName,
        species: msg.species,
        ...(msg.color !== undefined ? { color: msg.color } : {}),
        mode: msg.mode ?? "ffa",
        botCount: 0,
        botDifficulty: "tactical",
        isPublic: true,
        ...(msg.bonusGadget !== undefined ? { bonusGadget: msg.bonusGadget } : {}),
        ...(msg.startingLoadout !== undefined
          ? { startingLoadout: msg.startingLoadout }
          : {}),
      },
      clientIp,
    );
  }

  private handleQuickMatch(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "QUICK_MATCH" }>,
    clientIp?: string,
  ): void {
    if (this.socketBindings.has(socket)) {
      this.sendError(socket, "ALREADY_IN_ROOM", "Socket is already in a room.");
      return;
    }

    const nowMs = Date.now();
    this.sweepExpiredRooms(nowMs);

    const bestRoom = this.findBestPublicRoom(msg.mode, nowMs);
    if (bestRoom) {
      this.joinExistingRoom(socket, bestRoom, {
        playerName: msg.name,
        species: msg.species,
      });
      return;
    }

    const targetMode: GameMode = msg.mode ?? "ffa";
    this.handleCreateRoom(
      socket,
      {
        type: "CREATE_ROOM",
        playerName: msg.name,
        species: msg.species,
        mode: targetMode,
        theme: "emerald_spire",
        botCount: targetMode === "gauntlet" ? 0 : 1,
        botDifficulty: "tactical",
        isPublic: true,
      },
      clientIp,
    );
  }

  private handleJoinSpectator(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "JOIN_SPECTATOR" }>,
  ): void {
    if (this.socketBindings.has(socket)) {
      this.sendError(socket, "ALREADY_IN_ROOM", "Socket is already in a room.");
      return;
    }

    const room = this.rooms.get(msg.roomCode);
    if (!room) {
      this.sendError(socket, "ROOM_NOT_FOUND", `Room ${msg.roomCode} not found.`);
      return;
    }
    if (room.spectators.length >= MAX_ROOM_SPECTATORS) {
      this.sendError(
        socket,
        "SPECTATORS_FULL",
        `Spectator slots are full (max ${MAX_ROOM_SPECTATORS} spectators per room).`,
      );
      return;
    }

    const spectatorId = `spec-${room.nextSpectatorSeq}`;
    room.nextSpectatorSeq += 1;
    const nowMs = Date.now();
    room.spectators.push({
      id: spectatorId,
      name: msg.playerName,
      socket,
      joinedAtMs: nowMs,
    });
    room.lastActivityMs = nowMs;
    this.socketBindings.set(socket, {
      roomCode: room.roomCode,
      playerId: spectatorId,
      epoch: 0,
      role: "spectator",
    });

    const lobby = this.buildLobbyState(room);
    const snapshot =
      room.started && room.engine ? this.buildMatchSnapshot(room) : undefined;
    this.sendMessage(socket, {
      type: "SPECTATOR_JOINED",
      roomCode: room.roomCode,
      spectatorId,
      hostId: room.hostId,
      lobby,
      ...(snapshot !== undefined ? { state: snapshot } : {}),
    });
    if (snapshot !== undefined) {
      this.sendMessage(socket, {
        type: "STATE_SNAPSHOT",
        state: snapshot,
        serverTimeMs: Date.now(),
      });
    } else {
      this.broadcastLobby(room, socket, lobby);
    }
  }

  private handleSetReady(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "SET_READY" }>,
  ): void {
    const context = this.requireRoomSeat(socket);
    if (!context) return;
    const { room, seat } = context;
    if (room.started) {
      this.sendError(
        socket,
        "MATCH_ALREADY_STARTED",
        "Ready status cannot be changed after match start.",
      );
      return;
    }
    seat.ready = msg.ready;
    this.broadcastLobby(room);
  }

  private handleKickPlayer(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "KICK_PLAYER" }>,
  ): void {
    const context = this.requireRoomSeat(socket);
    if (!context) return;
    const { room, seat } = context;
    if (room.started) {
      this.sendError(
        socket,
        "MATCH_ALREADY_STARTED",
        "Players cannot be kicked after match start.",
      );
      return;
    }
    if (seat.id !== room.hostId) {
      this.sendError(socket, "NOT_HOST", "Only the room host can kick players.");
      return;
    }
    if (msg.targetPlayerId === seat.id) {
      this.sendError(
        socket,
        "INVALID_TARGET",
        "The room host cannot kick themselves.",
      );
      return;
    }
    const targetIdx = room.humans.findIndex((h) => h.id === msg.targetPlayerId);
    if (targetIdx === -1) {
      this.sendError(
        socket,
        "PLAYER_NOT_FOUND",
        "Target player was not found in this lobby.",
      );
      return;
    }
    const [removed] = room.humans.splice(targetIdx, 1);
    if (removed?.socket) {
      const targetSock = removed.socket;
      removed.socket = null;
      removed.connected = false;
      this.socketBindings.delete(targetSock);
      this.sendError(
        targetSock,
        "KICKED",
        "You were removed from the lobby by the host.",
      );
      try {
        targetSock.close(WS_CLOSE_KICKED, "Kicked by room host");
      } catch {
        // Ignore close errors on already-closed sockets
      }
    }
    this.broadcastLobby(room);
  }

  private handleTransferHost(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "TRANSFER_HOST" }>,
  ): void {
    const context = this.requireRoomSeat(socket);
    if (!context) return;
    const { room, seat } = context;
    if (room.started) {
      this.sendError(
        socket,
        "MATCH_ALREADY_STARTED",
        "Host cannot be transferred after match start.",
      );
      return;
    }
    if (seat.id !== room.hostId) {
      this.sendError(
        socket,
        "NOT_HOST",
        "Only the room host can transfer host privileges.",
      );
      return;
    }
    if (msg.targetPlayerId === seat.id) {
      this.sendError(
        socket,
        "INVALID_TARGET",
        "You are already the room host.",
      );
      return;
    }
    const target = room.humans.find(
      (h) => h.id === msg.targetPlayerId && h.connected,
    );
    if (!target) {
      this.sendError(
        socket,
        "PLAYER_NOT_FOUND",
        "Target connected player was not found in this lobby.",
      );
      return;
    }
    this.transferHostTo(room, target, true);
  }

  private handleSendEmote(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "SEND_EMOTE" }>,
  ): void {
    const context = this.requireRoomSeat(socket);
    if (!context) return;
    const { room, seat } = context;

    const nowMs = Date.now();
    if (
      this.socialCooldownMs > 0 &&
      seat.lastEmoteAtMs > 0 &&
      nowMs - seat.lastEmoteAtMs < this.socialCooldownMs
    ) {
      this.sendError(
        socket,
        "SOCIAL_RATE_LIMITED",
        "Please wait a moment before sending another emote.",
      );
      return;
    }
    seat.lastEmoteAtMs = nowMs;

    this.broadcastMessage(room, {
      type: "EMOTE_EVENT",
      playerId: seat.id,
      playerName: seat.name,
      team: seat.team,
      emoteId: msg.emoteId,
      timestampMs: nowMs,
    });
  }

  private handleTeamPing(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "TEAM_PING" }>,
  ): void {
    const context = this.requireRoomSeat(socket);
    if (!context) return;
    const { room, seat } = context;

    const nowMs = Date.now();
    if (
      this.socialCooldownMs > 0 &&
      seat.lastTeamPingAtMs > 0 &&
      nowMs - seat.lastTeamPingAtMs < this.socialCooldownMs
    ) {
      this.sendError(
        socket,
        "SOCIAL_RATE_LIMITED",
        "Please wait a moment before sending another ping.",
      );
      return;
    }
    seat.lastTeamPingAtMs = nowMs;

    const label = (msg.label ?? "").trim().slice(0, 24) || "Ping";
    const eventMsg: ServerMessage = {
      type: "TEAM_PING_EVENT",
      playerId: seat.id,
      playerName: seat.name,
      team: seat.team,
      position: {
        x: msg.position.x,
        y: msg.position.y,
        z: msg.position.z,
      },
      label,
      timestampMs: nowMs,
    };
    const serialized = JSON.stringify(eventMsg);

    if (room.mode === "2v2") {
      // Strictly team-private in 2v2: deliver ONLY to allies on same team + read-only spectators
      for (const human of room.humans) {
        if (human.team === seat.team && human.socket) {
          this.sendRawSafe(human.socket, serialized);
        }
      }
      for (const spec of room.spectators) {
        this.sendRawSafe(spec.socket, serialized);
      }
      return;
    }

    this.broadcastMessage(room, eventMsg);
  }

  private handleReconnectRoom(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "RECONNECT_ROOM" }>,
  ): void {
    if (this.socketBindings.has(socket)) {
      this.sendError(
        socket,
        "ALREADY_IN_ROOM",
        "Socket is already bound to a room seat.",
      );
      return;
    }

    const room = this.rooms.get(msg.roomCode);
    if (!room) {
      this.sendError(socket, "ROOM_NOT_FOUND", `Room ${msg.roomCode} not found.`);
      return;
    }

    const seat = room.humans.find(
      (h) => h.id === msg.playerId && h.reconnectToken === msg.reconnectToken,
    );
    if (!seat) {
      this.sendError(
        socket,
        "INVALID_RECONNECT_TOKEN",
        "Reconnect token does not match any player in this room.",
      );
      return;
    }

    if (seat.socket && seat.socket !== socket) {
      const prevSocket = seat.socket;
      this.socketBindings.delete(prevSocket);
      try {
        prevSocket.close(
          WS_CLOSE_SESSION_SUPERSEDED,
          "Session superseded by another connection",
        );
      } catch {
        // Ignore close errors on already-closed sockets
      }
    }

    const nowMs = Date.now();
    const nextEpoch = seat.connectionEpoch + 1;
    seat.connectionEpoch = nextEpoch;
    seat.reconnectToken = randomUUID();
    seat.socket = socket;
    seat.connected = true;
    seat.disconnectedAtMs = null;
    seat.chargeStartedAtMs = null;
    room.lastActivityMs = nowMs;
    room.lastHumanActivityMs = nowMs;

    const prevHostId = room.hostId;
    if (room.hostId === seat.id) {
      this.clearHostTransferTimer(room);
    } else {
      const currentHost = room.humans.find((h) => h.id === room.hostId);
      if (!currentHost || !currentHost.connected) {
        this.clearHostTransferTimer(room);
        this.ensureConnectedHost(room, seat.id);
      }
    }
    const hostChangedOnReconnect = room.hostId !== prevHostId;

    this.socketBindings.set(socket, {
      roomCode: room.roomCode,
      playerId: seat.id,
      epoch: nextEpoch,
      role: "player",
    });

    if (room.activeTurnAutomation?.playerId === seat.id) {
      this.clearActiveTurnTimer(room);
    }

    const draftTimer = room.draftTimers.get(seat.id);
    if (draftTimer) {
      clearTimeout(draftTimer);
      room.draftTimers.delete(seat.id);
    }

    const lobby = this.buildLobbyState(room);
    this.sendMessage(socket, {
      type: "ROOM_JOINED",
      roomCode: room.roomCode,
      playerId: seat.id,
      reconnectToken: seat.reconnectToken,
      hostId: room.hostId,
      lobby,
    });

    if (hostChangedOnReconnect) {
      const newHost = room.humans.find((h) => h.id === room.hostId);
      if (newHost) {
        this.broadcastMessage(
          room,
          {
            type: "HOST_TRANSFERRED",
            newHostId: newHost.id,
            newHostName: newHost.name,
            lobby,
          },
          socket,
        );
      }
    }

    if (room.started && room.engine) {
      const snapshot = this.buildMatchSnapshot(room);
      this.syncAutomation(room, snapshot);
      this.broadcastSnapshot(room, undefined, snapshot);
    } else {
      this.broadcastLobby(room, socket, lobby);
    }
  }

  private handleLeaveRoom(socket: ClientSocketLike): void {
    const binding = this.socketBindings.get(socket);
    if (!binding) {
      return;
    }
    this.socketBindings.delete(socket);

    const room = this.rooms.get(binding.roomCode);
    if (!room) {
      return;
    }

    if (binding.role === "spectator") {
      const specIdx = room.spectators.findIndex(
        (s) => s.id === binding.playerId && s.socket === socket,
      );
      if (specIdx !== -1) {
        room.spectators.splice(specIdx, 1);
        if (!room.started) {
          this.broadcastLobby(room);
        }
      }
      return;
    }

    const seatIdx = room.humans.findIndex((h) => h.id === binding.playerId);
    if (seatIdx === -1) {
      return;
    }
    const seat = room.humans[seatIdx];
    if (
      !seat ||
      seat.socket !== socket ||
      binding.epoch !== seat.connectionEpoch
    ) {
      return;
    }

    const nowMs = Date.now();
    room.lastActivityMs = nowMs;
    room.lastHumanActivityMs = nowMs;

    if (!room.started) {
      const wasHost = room.hostId === seat.id;
      seat.socket = null;
      seat.connected = false;
      room.humans.splice(seatIdx, 1);
      if (room.humans.length === 0) {
        this.disposeRoomRecord(room);
        return;
      }
      if (wasHost) {
        const nextHost =
          room.humans.find((h) => h.connected) ?? room.humans[0];
        if (nextHost) {
          this.transferHostTo(room, nextHost, true);
          return;
        }
      }
      this.broadcastLobby(room);
      return;
    }

    seat.socket = null;
    seat.connected = false;
    seat.disconnectedAtMs = nowMs;
    seat.chargeStartedAtMs = null;
    if (room.hostId === seat.id) {
      this.clearHostTransferTimer(room);
      this.tryTransferHostFrom(room, seat.id, false);
    }
    if (room.engine) {
      const snapshot = this.buildMatchSnapshot(room);
      this.broadcastSnapshot(room, undefined, snapshot);
      this.syncAutomation(room, snapshot);
    }
  }

  private handleLobbyConfig(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "LOBBY_CONFIG" }>,
  ): void {
    const context = this.requireRoomSeat(socket);
    if (!context) return;
    const { room, seat } = context;

    if (room.started) {
      this.sendError(
        socket,
        "MATCH_ALREADY_STARTED",
        "Lobby settings cannot be changed after match start.",
      );
      return;
    }

    const touchesHostSettings =
      msg.theme !== undefined ||
      msg.mode !== undefined ||
      msg.botCount !== undefined ||
      msg.botDifficulty !== undefined ||
      msg.isPublic !== undefined ||
      msg.mapScale !== undefined ||
      msg.maxRounds !== undefined;

    if (touchesHostSettings && seat.id !== room.hostId) {
      this.sendError(
        socket,
        "NOT_HOST",
        "Only the room host can update mode, theme, bot count, bot difficulty, room visibility, map scale, or round count.",
      );
      return;
    }

    if (msg.mode === "gauntlet" && room.humans.length > MAX_GAUNTLET_PLAYERS) {
      this.sendError(
        socket,
        "TOO_MANY_PLAYERS",
        "Gauntlet Co-op supports at most 2 human players.",
      );
      return;
    }

    const hasChanges =
      touchesHostSettings ||
      msg.species !== undefined ||
      msg.team !== undefined ||
      msg.color !== undefined ||
      msg.bonusGadget !== undefined ||
      msg.startingLoadout !== undefined;
    if (!hasChanges) {
      return;
    }

    let hostSettingsChanged = false;
    if (msg.mode !== undefined && msg.mode !== room.mode) {
      room.mode = msg.mode;
      hostSettingsChanged = true;
      if (room.mode === "gauntlet") {
        room.theme = "emerald_spire";
        for (const human of room.humans) {
          human.team = "A";
        }
        room.botCount = Math.min(
          room.botCount,
          Math.max(0, MAX_GAUNTLET_PLAYERS - room.humans.length),
        );
      }
    }
    if (msg.theme !== undefined) {
      const nextTheme: ThemeId =
        room.mode === "gauntlet" ? "emerald_spire" : msg.theme;
      if (nextTheme !== room.theme) {
        room.theme = nextTheme;
        hostSettingsChanged = true;
      }
    }
    if (msg.botCount !== undefined) {
      const maxBots = Math.max(
        0,
        this.getMaxHumansForMode(room.mode) - room.humans.length,
      );
      const nextBotCount = Math.max(0, Math.min(maxBots, msg.botCount));
      if (nextBotCount !== room.botCount) {
        room.botCount = nextBotCount;
        hostSettingsChanged = true;
      }
    }
    if (
      msg.botDifficulty !== undefined &&
      msg.botDifficulty !== room.botDifficulty
    ) {
      room.botDifficulty = msg.botDifficulty;
      hostSettingsChanged = true;
    }
    if (msg.isPublic !== undefined && msg.isPublic !== room.isPublic) {
      room.isPublic = msg.isPublic;
      hostSettingsChanged = true;
    }
    if (msg.mapScale !== undefined && msg.mapScale !== room.mapScale) {
      room.mapScale = msg.mapScale;
      hostSettingsChanged = true;
    }
    if (msg.maxRounds !== undefined) {
      if (msg.maxRounds !== room.maxRounds) {
        hostSettingsChanged = true;
      }
      room.maxRounds = msg.maxRounds;
      room.hasExplicitMaxRounds = true;
    }
    if (hostSettingsChanged) {
      for (const human of room.humans) {
        human.ready = false;
      }
    }
    if (msg.species !== undefined) {
      seat.species = msg.species;
    }
    if (msg.team !== undefined) {
      seat.team = room.mode === "gauntlet" ? "A" : msg.team;
    }
    if (msg.color !== undefined) {
      seat.color = msg.color;
    }
    if (msg.bonusGadget !== undefined) {
      seat.bonusGadget = msg.bonusGadget;
    }
    if (msg.startingLoadout !== undefined) {
      seat.startingLoadout = [...msg.startingLoadout];
    }

    this.broadcastLobby(room);
  }

  private handleStartMatch(socket: ClientSocketLike): void {
    const context = this.requireRoomSeat(socket);
    if (!context) return;
    const { room, seat } = context;

    if (seat.id !== room.hostId) {
      this.sendError(socket, "NOT_HOST", "Only the room host can start the match.");
      return;
    }
    if (room.started) {
      this.sendError(socket, "MATCH_ALREADY_STARTED", "Match has already started.");
      return;
    }

    const nowMs = Date.now();
    this.pruneDisconnectedLobbySeats(room, nowMs);

    const totalCritters = room.humans.length + room.botCount;
    if (room.mode === "gauntlet") {
      if (room.humans.length < 1) {
        this.sendError(
          socket,
          "NOT_ENOUGH_PLAYERS",
          "At least 1 human hero is required to start Archipelago Gauntlet.",
        );
        return;
      }
      if (room.humans.length > MAX_GAUNTLET_PLAYERS) {
        this.sendError(
          socket,
          "TOO_MANY_PLAYERS",
          "Gauntlet Co-op supports at most 2 human heroes.",
        );
        return;
      }
      for (const human of room.humans) {
        human.team = "A";
      }
      room.botCount = Math.min(
        room.botCount,
        Math.max(0, MAX_GAUNTLET_PLAYERS - room.humans.length),
      );
    } else if (totalCritters < 2) {
      this.sendError(
        socket,
        "NOT_ENOUGH_PLAYERS",
        "At least 2 critters (humans + bots) are required to start a match.",
      );
      return;
    }

    const unreadyHumans = room.humans.filter((h) => h.connected && !h.ready);
    if (unreadyHumans.length > 0) {
      const waitingNames = unreadyHumans.map((h) => h.name).join(", ");
      this.sendError(
        socket,
        "PLAYERS_NOT_READY",
        `All players must Ready Up before launching (waiting on: ${waitingNames}).`,
      );
      return;
    }

    const players = this.buildMatchPlayers(room);
    if (room.mode === "2v2") {
      const teamACount = players.filter((p) => p.team === "A").length;
      const teamBCount = players.filter((p) => p.team === "B").length;
      if (teamACount < 1 || teamBCount < 1) {
        this.sendError(
          socket,
          "UNBALANCED_TEAMS",
          "2v2 mode requires at least 1 critter on Team A and 1 critter on Team B.",
        );
        return;
      }
    }

    for (const human of room.humans) {
      human.chargeStartedAtMs = null;
      human.gracePauseTurnKey = null;
      human.gracePauseUsedMs = 0;
    }

    const seed = randomInt(1, 0x7fffffff);
    const resolvedMapScale =
      room.mode === "gauntlet"
        ? (room.mapScale ?? "auto")
        : resolveMapScale(room.mapScale, totalCritters);

    room.bossTurnScheduledKey = null;
    room.lastBossAutoTurnKey = null;
    room.engine = new MatchEngine({
      roomCode: room.roomCode,
      seed,
      theme: room.mode === "gauntlet" ? "emerald_spire" : room.theme,
      mode: room.mode,
      ...(room.mode === "gauntlet" ? { gauntletStage: 1 } : {}),
      botDifficulty: room.botDifficulty,
      mapScale: resolvedMapScale,
      maxRounds: room.hasExplicitMaxRounds
        ? room.maxRounds
        : (this.maxRounds ?? room.maxRounds),
      ...(this.floodDurationSec !== undefined
        ? { floodDurationSec: this.floodDurationSec }
        : {}),
      players,
    });
    room.started = true;
    room.finishedAtMs = null;
    this.publicRoomsVersion += 1;
    room.lastTickMs = nowMs;
    room.lastActivityMs = nowMs;
    room.lastHumanActivityMs = nowMs;

    const initialSnapshot = this.buildMatchSnapshot(room);
    this.broadcastSnapshot(room, undefined, initialSnapshot);
    this.startRoomTickLoop(room);
    this.syncAutomation(room, initialSnapshot);
  }

  private handleMoveState(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "MOVE_STATE" }>,
  ): void {
    const context = this.requireActiveEngineSeat(socket);
    if (!context) return;
    const { room, seat, engine } = context;
    const phase = engine.getPhase();

    if (
      engine.getActivePlayerId() !== seat.id ||
      (phase !== "ACTIVE" && phase !== "RETREAT")
    ) {
      this.sendError(
        socket,
        "NOT_YOUR_TURN",
        "Only the active critter can move during ACTIVE or RETREAT phases.",
      );
      return;
    }

    const prev = engine.getCritter(seat.id);
    const events = engine.applyMove(
      seat.id,
      msg.position,
      msg.yaw,
      msg.pitch ?? 0,
      msg.velocity,
    );
    const after = engine.getCritter(seat.id);
    const movedOrTurned =
      !prev ||
      !after ||
      Math.abs(after.position.x - prev.position.x) > 1e-4 ||
      Math.abs(after.position.y - prev.position.y) > 1e-4 ||
      Math.abs(after.position.z - prev.position.z) > 1e-4 ||
      Math.abs(after.yaw - prev.yaw) > 1e-4 ||
      Math.abs(after.pitch - prev.pitch) > 1e-4 ||
      after.alive !== prev.alive;
    if (events.length === 0 && !movedOrTurned) {
      return;
    }
    const nowMs = Date.now();
    if (
      events.length === 0 &&
      room.lastMoveBroadcastMs !== undefined &&
      nowMs - room.lastMoveBroadcastMs < 40
    ) {
      return;
    }
    if (events.length === 0) {
      room.lastMoveBroadcastMs = nowMs;
    }
    this.publishEngineUpdate(room, events);
  }

  private handleChargeStart(socket: ClientSocketLike): void {
    const context = this.requireActiveEngineSeat(socket);
    if (!context) return;
    const { seat, engine } = context;
    if (engine.getActivePlayerId() !== seat.id || engine.getPhase() !== "ACTIVE") {
      return;
    }
    seat.chargeStartedAtMs = Date.now();
  }

  private handleUtilityAction(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "UTILITY_ACTION" }>,
  ): void {
    const context = this.requireActiveEngineSeat(socket);
    if (!context) return;
    const { room, seat, engine } = context;
    const phase = engine.getPhase();

    const isSkyBomberDrop = msg.gadgetId === "sky_bomber_drop";
    const allowedPhase = isSkyBomberDrop
      ? phase === "ACTIVE" || phase === "RETREAT"
      : phase === "ACTIVE";
    if (engine.getActivePlayerId() !== seat.id || !allowedPhase) {
      this.sendError(
        socket,
        "NOT_YOUR_TURN",
        isSkyBomberDrop
          ? "Sky Bomber drop is only available to the active critter during ACTIVE or RETREAT phases."
          : "Only the active critter can use utility gadgets during ACTIVE phase.",
      );
      return;
    }

    if (
      msg.gadgetId !== "vine_grapple" &&
      msg.gadgetId !== "mend_brew" &&
      msg.gadgetId !== "sky_bomber_drop"
    ) {
      this.sendError(
        socket,
        "INVALID_UTILITY",
        `Gadget ${msg.gadgetId} is not a utility action.`,
      );
      return;
    }

    const events = engine.applyUtility(seat.id, {
      gadgetId: msg.gadgetId,
      direction: msg.direction,
      ...(msg.target ? { target: msg.target } : {}),
    });
    if (events.length === 0) {
      this.sendError(
        socket,
        "INVALID_UTILITY_ACTION",
        "Utility action could not be used (insufficient charges, missing Apex, or invalid target).",
      );
      return;
    }
    this.publishEngineUpdate(room, events);
  }

  private handleFireAction(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "FIRE_ACTION" }>,
  ): void {
    const context = this.requireActiveEngineSeat(socket);
    if (!context) return;
    const { room, seat, engine } = context;

    if (engine.getActivePlayerId() !== seat.id || engine.getPhase() !== "ACTIVE") {
      this.sendError(
        socket,
        "NOT_YOUR_TURN",
        "Only the active critter can fire during ACTIVE phase.",
      );
      this.sendMessage(socket, {
        type: "STATE_SNAPSHOT",
        state: this.buildMatchSnapshot(room),
        serverTimeMs: Date.now(),
      });
      return;
    }

    const activeCritter = engine.getCritter(seat.id);
    let moveEvents: EngineEvent[] = [];
    if (
      activeCritter &&
      Number.isFinite(msg.direction.x) &&
      Number.isFinite(msg.direction.y) &&
      Number.isFinite(msg.direction.z)
    ) {
      const horizLen = Math.hypot(msg.direction.x, msg.direction.z);
      const totalLen = Math.hypot(horizLen, msg.direction.y);
      if (totalLen > 1e-6) {
        const yawFromDir =
          horizLen > 1e-6
            ? Math.atan2(msg.direction.x, msg.direction.z)
            : activeCritter.yaw;
        const pitchFromDir = Math.atan2(msg.direction.y, horizLen);
        if (Number.isFinite(yawFromDir) && Number.isFinite(pitchFromDir)) {
          moveEvents = engine.applyMove(
            seat.id,
            activeCritter.position,
            yawFromDir,
            pitchFromDir,
          );
        }
      }
    }

    const nowMs = Date.now();
    const allowPerfectLaunch =
      msg.perfectLaunch === true &&
      seat.chargeStartedAtMs !== null &&
      nowMs - seat.chargeStartedAtMs >= MIN_PERFECT_LAUNCH_CHARGE_MS;
    seat.chargeStartedAtMs = null;

    const events = engine.applyFire(seat.id, {
      gadgetId: msg.gadgetId,
      direction: msg.direction,
      power: msg.power,
      ...(msg.targetPing ? { droneTarget: msg.targetPing } : {}),
      ...(allowPerfectLaunch ? { perfectLaunch: true } : {}),
    });

    if (events.length === 0) {
      if (moveEvents.length > 0) {
        this.publishEngineUpdate(room, moveEvents);
      }
      this.sendError(
        socket,
        "INVALID_FIRE_ACTION",
        "Shot could not be fired (insufficient charges or invalid gadget).",
      );
      if (moveEvents.length === 0) {
        this.sendMessage(socket, {
          type: "STATE_SNAPSHOT",
          state: this.buildMatchSnapshot(room),
        });
      }
      return;
    }

    this.publishEngineUpdate(
      room,
      moveEvents.length > 0 ? [...moveEvents, ...events] : events,
    );
  }

  private handleSpeciesSkill(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "SPECIES_SKILL" }>,
  ): void {
    const context = this.requireActiveEngineSeat(socket);
    if (!context) return;
    const { room, seat, engine } = context;

    if (engine.getActivePlayerId() !== seat.id || engine.getPhase() !== "ACTIVE") {
      this.sendError(
        socket,
        "NOT_YOUR_TURN",
        "Only the active critter can use its species skill during ACTIVE phase.",
      );
      this.sendMessage(socket, {
        type: "STATE_SNAPSHOT",
        state: this.buildMatchSnapshot(room),
        serverTimeMs: Date.now(),
      });
      return;
    }

    const activeCritter = engine.getCritter(seat.id);
    let moveEvents: EngineEvent[] = [];
    if (
      activeCritter &&
      Number.isFinite(msg.direction.x) &&
      Number.isFinite(msg.direction.y) &&
      Number.isFinite(msg.direction.z)
    ) {
      const horizLen = Math.hypot(msg.direction.x, msg.direction.z);
      const totalLen = Math.hypot(horizLen, msg.direction.y);
      if (totalLen > 1e-6) {
        const yawFromDir =
          horizLen > 1e-6
            ? Math.atan2(msg.direction.x, msg.direction.z)
            : activeCritter.yaw;
        const pitchFromDir = Math.atan2(msg.direction.y, horizLen);
        if (Number.isFinite(yawFromDir) && Number.isFinite(pitchFromDir)) {
          moveEvents = engine.applyMove(
            seat.id,
            activeCritter.position,
            yawFromDir,
            pitchFromDir,
          );
        }
      }
    }

    seat.chargeStartedAtMs = null;

    const events = engine.applySpeciesSkill(seat.id, {
      direction: msg.direction,
      ...(msg.power !== undefined ? { power: msg.power } : {}),
      ...(msg.target !== undefined ? { target: msg.target } : {}),
    });

    if (events.length === 0) {
      if (moveEvents.length > 0) {
        this.publishEngineUpdate(room, moveEvents);
      }
      this.sendError(
        socket,
        "INVALID_SPECIES_SKILL",
        "Species skill could not be used (already spent this round or invalid state).",
      );
      if (moveEvents.length === 0) {
        this.sendMessage(socket, {
          type: "STATE_SNAPSHOT",
          state: this.buildMatchSnapshot(room),
        });
      }
      return;
    }

    this.publishEngineUpdate(
      room,
      moveEvents.length > 0 ? [...moveEvents, ...events] : events,
    );
  }

  private handleBuyAbility(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "BUY_ABILITY" }>,
  ): void {
    const context = this.requireActiveEngineSeat(socket);
    if (!context) return;
    const { room, seat, engine } = context;

    const events = engine.applyBuyAbility(
      seat.id,
      msg.gadgetId,
      msg.replaceGadgetId,
    );
    if (events.length === 0) {
      this.sendError(
        socket,
        "INVALID_BUY_ABILITY",
        "Ability purchase rejected (insufficient Siege Coins, full loadout, per-round Mend Brew limit reached, or invalid phase).",
      );
      return;
    }

    this.publishEngineUpdate(room, events);
  }

  private handleRetreatBurrow(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "RETREAT_BURROW" }>,
  ): void {
    const context = this.requireActiveEngineSeat(socket);
    if (!context) return;
    const { room, seat, engine } = context;
    if (engine.getActivePlayerId() !== seat.id || engine.getPhase() !== "RETREAT") {
      this.sendError(
        socket,
        "NOT_RETREAT_PHASE",
        "Retreat burrow is only available to the active critter during RETREAT.",
      );
      return;
    }

    const events = engine.applyRetreatBurrow(seat.id, msg.direction);
    if (events.length === 0) {
      this.sendError(
        socket,
        "INVALID_RETREAT_BURROW",
        "Retreat burrow unavailable (requires Burrow Claws and once per turn).",
      );
      return;
    }

    this.publishEngineUpdate(room, events);
  }

  private handlePing(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "PING" }>,
  ): void {
    const binding = this.socketBindings.get(socket);
    if (binding) {
      const room = this.rooms.get(binding.roomCode);
      if (room) {
        room.lastActivityMs = Date.now();
      }
    }
    this.sendMessage(socket, {
      type: "PONG",
      serverTimeMs: Date.now(),
      ...(msg.clientTimeMs !== undefined ? { clientTimeMs: msg.clientTimeMs } : {}),
    });
  }

  private handleRematchLobby(socket: ClientSocketLike): void {
    const context = this.requireRoomSeat(socket);
    if (!context) return;
    const { room, seat } = context;
    if (seat.id !== room.hostId) {
      this.sendError(
        socket,
        "NOT_HOST",
        "Only the room host can start a rematch.",
      );
      return;
    }
    if (!room.started || !room.engine || room.engine.getPhase() !== "MATCH_OVER") {
      this.sendError(
        socket,
        "MATCH_NOT_OVER",
        "Rematch is only available after the current match finishes.",
      );
      return;
    }

    const nowMs = Date.now();
    this.clearRoomTimers(room, true);
    room.engine = null;
    room.started = false;
    room.finishedAtMs = null;
    room.bossTurnScheduledKey = null;
    room.lastBossAutoTurnKey = null;
    room.lastActivityMs = nowMs;
    room.lastHumanActivityMs = nowMs;
    for (const human of room.humans) {
      human.ready = false;
      human.chargeStartedAtMs = null;
      human.gracePauseTurnKey = null;
      human.gracePauseUsedMs = 0;
    }
    this.pruneDisconnectedLobbySeats(room, nowMs);
    this.ensureConnectedHost(room, seat.id);
    this.broadcastLobby(room);
  }

  private handleEndRetreat(socket: ClientSocketLike): void {
    const context = this.requireActiveEngineSeat(socket);
    if (!context) return;
    const { room, seat, engine } = context;
    if (engine.getActivePlayerId() !== seat.id || engine.getPhase() !== "RETREAT") {
      this.sendError(
        socket,
        "NOT_RETREAT_PHASE",
        "End retreat is only available to the active critter during RETREAT.",
      );
      return;
    }
    const events = engine.applyEndRetreat(seat.id);
    if (events.length === 0) {
      return;
    }
    this.publishEngineUpdate(room, events);
  }

  private handleRetreatBrace(socket: ClientSocketLike): void {
    const context = this.requireActiveEngineSeat(socket);
    if (!context) return;
    const { room, seat, engine } = context;
    if (engine.getActivePlayerId() !== seat.id || engine.getPhase() !== "RETREAT") {
      this.sendError(
        socket,
        "NOT_RETREAT_PHASE",
        "Retreat Brace is only available to the active critter during RETREAT.",
      );
      return;
    }
    const events = engine.useRetreatBrace(seat.id);
    if (events.length === 0) {
      this.sendError(
        socket,
        "INVALID_RETREAT_BRACE",
        "Retreat Brace could not be activated.",
      );
      return;
    }
    this.publishEngineUpdate(room, events);
  }

  private handleGauntletAdvance(socket: ClientSocketLike): void {
    const context = this.requireActiveEngineSeat(socket);
    if (!context) return;
    const { room, seat, engine } = context;

    if (seat.id !== room.hostId) {
      this.sendError(
        socket,
        "NOT_HOST",
        "Only the room host can advance to the next Gauntlet stage.",
      );
      return;
    }

    const snap = engine.getSnapshot();
    if (snap.mode !== "gauntlet" || !snap.gauntlet) {
      this.sendError(
        socket,
        "NOT_GAUNTLET_MODE",
        "Gauntlet stage advance is only available in Archipelago Gauntlet mode.",
      );
      return;
    }

    if (
      snap.gauntlet.runComplete ||
      snap.gauntlet.stageIndex >= snap.gauntlet.maxStages
    ) {
      this.sendError(
        socket,
        "GAUNTLET_COMPLETE",
        "Archipelago Gauntlet is already at the final stage or complete.",
      );
      return;
    }

    if (snap.pendingDrafts.length > 0) {
      this.sendError(
        socket,
        "PENDING_DRAFTS",
        "Complete all pending mutation drafts before advancing to the next Gauntlet stage.",
      );
      return;
    }

    const heroesAlive = snap.critters.some((c) => c.team === "A" && c.alive);
    const enemiesAlive = snap.critters.some((c) => c.team === "B" && c.alive);
    const bossAlive = snap.boss !== null && snap.boss !== undefined && snap.boss.alive;
    const stageCleared =
      snap.phase === "ROUND_DRAFT" || (heroesAlive && !enemiesAlive && !bossAlive);

    if (!stageCleared) {
      this.sendError(
        socket,
        "STAGE_NOT_CLEARED",
        "Clear all Guild enemies before advancing to the next Gauntlet stage.",
      );
      return;
    }

    this.clearActiveTurnTimer(room);
    this.clearDraftTimers(room);
    this.clearBossTurnTimer(room);
    room.lastBossAutoTurnKey = null;
    for (const human of room.humans) {
      human.chargeStartedAtMs = null;
      human.gracePauseTurnKey = null;
    }

    const events = engine.advanceGauntletStage();
    if (events.length === 0) {
      this.sendError(
        socket,
        "GAUNTLET_ADVANCE_FAILED",
        "Unable to advance to the next Gauntlet stage.",
      );
      return;
    }

    this.publishEngineUpdate(room, events);
  }

  private handleDroneNudge(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "DRONE_NUDGE" }>,
  ): void {
    const context = this.requireActiveEngineSeat(socket);
    if (!context) return;
    const { room, seat, engine } = context;

    const events = engine.applyDroneNudge(seat.id, msg.windDelta);
    if (events.length === 0) {
      this.sendError(
        socket,
        "INVALID_DRONE_NUDGE",
        "Drone wind nudge requires a KO'd critter and can only be used once per turn.",
      );
      return;
    }

    this.publishEngineUpdate(room, events);
  }

  private handlePickMutation(
    socket: ClientSocketLike,
    msg: Extract<ClientMessage, { type: "PICK_MUTATION" }>,
  ): void {
    const context = this.requireActiveEngineSeat(socket);
    if (!context) return;
    const { room, seat, engine } = context;
    const phase = engine.getPhase();

    if (phase !== "DRAFT_IF_READY" && phase !== "ROUND_DRAFT") {
      this.sendError(
        socket,
        "NOT_DRAFT_PHASE",
        "Mutation picking is only valid during draft phases.",
      );
      return;
    }

    const events = engine.applyMutationPick(
      seat.id,
      msg.mutationId,
      msg.replaceSlot,
    );
    if (events.length === 0) {
      this.sendError(
        socket,
        "INVALID_MUTATION_PICK",
        "Selected mutation is not available in your pending draft.",
      );
      return;
    }

    const timer = room.draftTimers.get(seat.id);
    if (timer) {
      clearTimeout(timer);
      room.draftTimers.delete(seat.id);
    }

    this.publishEngineUpdate(room, events);
  }

  private handleRerollDraft(socket: ClientSocketLike): void {
    const context = this.requireActiveEngineSeat(socket);
    if (!context) return;
    const { room, seat, engine } = context;

    const phase = engine.getPhase();
    if (phase !== "ROUND_DRAFT" && phase !== "DRAFT_IF_READY") {
      this.sendError(
        socket,
        "NO_REROLLS_REMAINING",
        "No draft rerolls remaining for this player.",
      );
      return;
    }

    const beforeDraft = engine
      .getSnapshot()
      .pendingDrafts.find((d) => d.playerId === seat.id);
    const knownRerolls = beforeDraft?.rerollsRemaining ?? 0;
    if (knownRerolls <= 0) {
      this.sendError(
        socket,
        "NO_REROLLS_REMAINING",
        "No draft rerolls remaining for this player.",
      );
      return;
    }

    engine.applyRerollDraft(seat.id);
    const updatedSnap = this.buildMatchSnapshot(room);
    const updatedDraft = updatedSnap.pendingDrafts.find(
      (d) => d.playerId === seat.id,
    );
    if (!updatedDraft || updatedDraft.rerollsRemaining >= knownRerolls) {
      this.sendError(
        socket,
        "NO_REROLLS_REMAINING",
        "No draft rerolls remaining for this player.",
      );
      return;
    }

    const nowMs = Date.now();
    room.lastSnapshotMs = nowMs;
    room.lastActivityMs = nowMs;
    this.broadcastSnapshot(room, undefined, updatedSnap);
  }

  private startRoomTickLoop(room: RoomRecord): void {
    if (room.tickTimer) {
      clearInterval(room.tickTimer);
    }
    const startMs = Date.now();
    room.lastTickMs = startMs;
    room.lastSnapshotMs = startMs;
    room.tickTimer = setInterval(() => {
      if (this.disposed || !room.engine) {
        return;
      }
      const now = Date.now();
      const dtSec = Math.min(0.25, Math.max(0.001, (now - room.lastTickMs) / 1000));
      room.lastTickMs = now;

      // Pause turn countdown while a disconnected active player's bounded grace pause is active
      if (
        room.activeTurnTimer !== null &&
        room.activeTurnAutomation?.kind === "grace" &&
        room.activeTurnAutomation.pausesClock
      ) {
        const pausedSeat = room.humans.find(
          (h) => h.id === room.activeTurnAutomation?.playerId,
        );
        if (pausedSeat) {
          pausedSeat.gracePauseUsedMs += Math.round(dtSec * 1000);
          if (pausedSeat.gracePauseUsedMs < this.maxGracePausePerMatchMs) {
            return;
          }
          room.activeTurnAutomation.pausesClock = false;
        }
      }

      const events = room.engine.tick(dtSec);
      if (events.length > 0) {
        room.lastSnapshotMs = now;
        this.publishEngineUpdate(room, events);
      } else {
        const phase = room.engine.getPhase();
        if (phase !== "MATCH_OVER" && phase !== "LOBBY") {
          const isFloodOrWarning =
            phase === "FINAL_FLOOD" || room.engine.isWarningTideActive();
          const targetIntervalMs = isFloodOrWarning ? 100 : 500;
          if (now - room.lastSnapshotMs >= targetIntervalMs) {
            room.lastSnapshotMs = now;
            const snap = this.buildMatchSnapshot(room);
            this.broadcastSnapshot(room, undefined, snap);
          }
        }
      }
    }, this.tickIntervalMs);
    room.tickTimer.unref?.();
  }

  private publishEngineUpdate(room: RoomRecord, events: EngineEvent[]): void {
    if (!room.engine) return;
    if (events.length > 0) {
      this.broadcastMessage(room, { type: "ENGINE_EVENTS", events });
    }
    const nowMs = Date.now();
    room.lastSnapshotMs = nowMs;
    room.lastActivityMs = nowMs;
    const snap = this.buildMatchSnapshot(room);
    for (const human of room.humans) {
      if (snap.phase !== "ACTIVE" || snap.activePlayerId !== human.id) {
        human.chargeStartedAtMs = null;
      }
    }
    this.broadcastSnapshot(room, undefined, snap);

    if (snap.phase === "MATCH_OVER") {
      if (room.finishedAtMs === null) {
        room.finishedAtMs = nowMs;
      }
      this.clearRoomTimers(room, false);
      return;
    }
    this.syncAutomation(room, snap);
  }

  private syncAutomation(room: RoomRecord, existingSnap?: MatchState): void {
    if (this.disposed || !room.engine) {
      return;
    }

    const snap = existingSnap ?? room.engine.getSnapshot();

    // Pause all bot/grace/boss turn timers cleanly during FINAL_FLOOD engulfment
    if (snap.phase === "FINAL_FLOOD") {
      this.clearActiveTurnTimer(room);
      this.clearDraftTimers(room);
      this.clearBossTurnTimer(room);
      return;
    }

    // 0. Handle Stage 4 Ironback Dreadnought Boss turn / opening telegraph automation
    this.syncBossTurnAutomation(room, snap);

    // 1. Handle ACTIVE and RETREAT turn automation for AI bots and disconnected humans
    const matchesAutomation = (
      kind: "grace" | "bot" | "bot_retreat",
      activeId: string,
    ): boolean =>
      room.activeTurnAutomation !== null &&
      room.activeTurnAutomation.kind === kind &&
      room.activeTurnAutomation.round === snap.round &&
      room.activeTurnAutomation.turnNumber === snap.turnNumber &&
      room.activeTurnAutomation.playerId === activeId;

    if (snap.phase === "ACTIVE" && snap.activePlayerId) {
      // Allow KO'd 2v2 bot teammates to perform their once-per-turn Drone Wind Nudge against an enemy shooter
      if (snap.mode === "2v2") {
        const nudgeEvents: EngineEvent[] = [];
        for (const c of snap.critters) {
          if (!c.isBot || c.alive || c.droneNudgeUsedThisTurn) continue;
          const nudge = planBotDroneNudge(snap, c.id);
          if (nudge) {
            nudgeEvents.push(...room.engine.applyDroneNudge(c.id, nudge));
          }
        }
        if (nudgeEvents.length > 0) {
          this.publishEngineUpdate(room, nudgeEvents);
          return;
        }
      }

      const activeId = snap.activePlayerId;
      const critter = snap.critters.find((c) => c.id === activeId);
      const seat = room.humans.find((h) => h.id === activeId);

      if (critter?.isBot) {
        if (!matchesAutomation("bot", activeId)) {
          this.clearActiveTurnTimer(room);
          const scheduledEpoch = room.automationEpoch;
          room.activeTurnAutomation = {
            kind: "bot",
            round: snap.round,
            turnNumber: snap.turnNumber,
            playerId: activeId,
          };
          room.activeTurnTimer = setTimeout(() => {
            if (room.automationEpoch !== scheduledEpoch) {
              return;
            }
            this.executeBotTurn(room, activeId, false, scheduledEpoch);
          }, this.botThinkDelayMs);
          room.activeTurnTimer.unref?.();
        }
      } else if (seat && !seat.connected) {
        if (!matchesAutomation("grace", activeId)) {
          this.clearActiveTurnTimer(room);
          const scheduledEpoch = room.automationEpoch;
          const expectedConnectionEpoch = seat.connectionEpoch;
          const turnKey = `${snap.round}:${snap.turnNumber}`;
          const canPauseClock =
            seat.gracePauseTurnKey !== turnKey &&
            seat.gracePauseUsedMs < this.maxGracePausePerMatchMs;
          if (canPauseClock) {
            seat.gracePauseTurnKey = turnKey;
          }
          room.activeTurnAutomation = {
            kind: "grace",
            round: snap.round,
            turnNumber: snap.turnNumber,
            playerId: activeId,
            pausesClock: canPauseClock,
          };
          room.activeTurnTimer = setTimeout(() => {
            if (
              this.disposed ||
              !room.engine ||
              room.automationEpoch !== scheduledEpoch ||
              seat.connected ||
              seat.connectionEpoch !== expectedConnectionEpoch
            ) {
              return;
            }
            room.activeTurnTimer = setTimeout(() => {
              if (
                room.automationEpoch !== scheduledEpoch ||
                seat.connectionEpoch !== expectedConnectionEpoch
              ) {
                return;
              }
              this.executeBotTurn(room, activeId, true, scheduledEpoch);
            }, this.botThinkDelayMs);
            room.activeTurnTimer.unref?.();
          }, this.disconnectGraceMs);
          room.activeTurnTimer.unref?.();
        }
      } else {
        this.clearActiveTurnTimer(room);
      }
    } else if (snap.phase === "RETREAT" && snap.activePlayerId) {
      const activeId = snap.activePlayerId;
      const critter = snap.critters.find((c) => c.id === activeId);
      const seat = room.humans.find((h) => h.id === activeId);
      if (critter?.isBot && critter.alive) {
        if (!matchesAutomation("bot_retreat", activeId)) {
          this.clearActiveTurnTimer(room);
          const scheduledEpoch = room.automationEpoch;
          room.activeTurnAutomation = {
            kind: "bot_retreat",
            round: snap.round,
            turnNumber: snap.turnNumber,
            playerId: activeId,
          };
          room.activeTurnTimer = setTimeout(() => {
            if (room.automationEpoch !== scheduledEpoch) {
              return;
            }
            this.executeBotRetreat(room, activeId, scheduledEpoch, false);
          }, this.botThinkDelayMs);
          room.activeTurnTimer.unref?.();
        }
      } else if (seat && !seat.connected && critter?.alive) {
        if (!matchesAutomation("bot_retreat", activeId)) {
          this.clearActiveTurnTimer(room);
          const scheduledEpoch = room.automationEpoch;
          const expectedConnectionEpoch = seat.connectionEpoch;
          const elapsedDisconnectedMs =
            seat.disconnectedAtMs !== null
              ? Math.max(0, Date.now() - seat.disconnectedAtMs)
              : 0;
          const remainingGraceMs = Math.max(
            0,
            this.disconnectGraceMs - elapsedDisconnectedMs,
          );
          room.activeTurnAutomation = {
            kind: "bot_retreat",
            round: snap.round,
            turnNumber: snap.turnNumber,
            playerId: activeId,
          };
          room.activeTurnTimer = setTimeout(() => {
            if (
              this.disposed ||
              !room.engine ||
              room.automationEpoch !== scheduledEpoch ||
              seat.connected ||
              seat.connectionEpoch !== expectedConnectionEpoch
            ) {
              return;
            }
            this.executeBotRetreat(room, activeId, scheduledEpoch, true);
          }, remainingGraceMs + this.botThinkDelayMs);
          room.activeTurnTimer.unref?.();
        }
      } else {
        this.clearActiveTurnTimer(room);
      }
    } else {
      this.clearActiveTurnTimer(room);
    }

    // 2. Handle DRAFT_IF_READY / ROUND_DRAFT automation for bots & disconnected humans
    if (snap.phase === "DRAFT_IF_READY" || snap.phase === "ROUND_DRAFT") {
      const activeDraftIds = new Set(snap.pendingDrafts.map((d) => d.playerId));
      for (const [playerId, timer] of room.draftTimers.entries()) {
        const seat = room.humans.find((h) => h.id === playerId);
        if (!activeDraftIds.has(playerId) || (seat && seat.connected)) {
          clearTimeout(timer);
          room.draftTimers.delete(playerId);
        }
      }

      for (const draft of snap.pendingDrafts) {
        if (room.draftTimers.has(draft.playerId)) {
          continue;
        }
        const critter = snap.critters.find((c) => c.id === draft.playerId);
        const seat = room.humans.find((h) => h.id === draft.playerId);

        if (critter?.isBot) {
          const timer = setTimeout(() => {
            room.draftTimers.delete(draft.playerId);
            this.executeAutoDraftPick(room, draft.playerId, false);
          }, this.botThinkDelayMs);
          timer.unref?.();
          room.draftTimers.set(draft.playerId, timer);
        } else if (seat && !seat.connected) {
          const expectedConnectionEpoch = seat.connectionEpoch;
          const graceTimer = setTimeout(() => {
            if (
              this.disposed ||
              !room.engine ||
              seat.connected ||
              seat.connectionEpoch !== expectedConnectionEpoch
            ) {
              room.draftTimers.delete(draft.playerId);
              return;
            }
            const pickTimer = setTimeout(() => {
              room.draftTimers.delete(draft.playerId);
              if (seat.connectionEpoch !== expectedConnectionEpoch) {
                return;
              }
              this.executeAutoDraftPick(room, draft.playerId, true);
            }, this.botThinkDelayMs);
            pickTimer.unref?.();
            room.draftTimers.set(draft.playerId, pickTimer);
          }, this.disconnectGraceMs);
          graceTimer.unref?.();
          room.draftTimers.set(draft.playerId, graceTimer);
        }
      }
    } else {
      this.clearDraftTimers(room);
    }
  }

  private syncBossTurnAutomation(room: RoomRecord, snap: MatchState): void {
    if (
      snap.mode !== "gauntlet" ||
      snap.phase !== "ACTIVE" ||
      !snap.boss ||
      !snap.boss.alive
    ) {
      this.clearBossTurnTimer(room);
      return;
    }

    const isExplicitBossTurn = snap.activePlayerId === snap.boss.id;
    if (!isExplicitBossTurn) {
      this.clearBossTurnTimer(room);
      return;
    }

    const turnKey = `${snap.round}:${snap.turnNumber}:${snap.boss.id}`;
    if (
      room.lastBossAutoTurnKey === turnKey ||
      room.bossTurnScheduledKey === turnKey
    ) {
      return;
    }

    this.clearBossTurnTimer(room);
    room.bossTurnScheduledKey = turnKey;
    const expectedRound = snap.round;
    const expectedTurnNumber = snap.turnNumber;
    room.bossTurnTimer = setTimeout(() => {
      this.executeServerBossTurn(room, turnKey, expectedRound, expectedTurnNumber);
    }, this.bossTurnDelayMs);
    room.bossTurnTimer.unref?.();
  }

  private executeServerBossTurn(
    room: RoomRecord,
    turnKey: string,
    expectedRound: number,
    expectedTurnNumber: number,
  ): void {
    room.bossTurnTimer = null;
    room.bossTurnScheduledKey = null;
    if (
      this.disposed ||
      !room.engine ||
      !this.rooms.has(room.roomCode)
    ) {
      return;
    }
    const snap = room.engine.getSnapshot();
    if (
      snap.mode !== "gauntlet" ||
      snap.phase !== "ACTIVE" ||
      !snap.boss ||
      !snap.boss.alive ||
      snap.round !== expectedRound ||
      snap.turnNumber !== expectedTurnNumber
    ) {
      return;
    }
    const isExplicitBossTurn = snap.activePlayerId === snap.boss.id;
    if (!isExplicitBossTurn) {
      return;
    }

    room.lastBossAutoTurnKey = turnKey;
    const bossEvents = room.engine.executeBossTurn();
    if (bossEvents.length > 0) {
      this.publishEngineUpdate(room, bossEvents);
    }
  }

  private executeBotTurn(
    room: RoomRecord,
    playerId: string,
    requireDisconnected: boolean,
    expectedAutomationEpoch: number,
  ): void {
    if (
      this.disposed ||
      !room.engine ||
      room.automationEpoch !== expectedAutomationEpoch
    ) {
      return;
    }
    room.activeTurnTimer = null;

    let expectedConnectionEpoch: number | null = null;
    if (requireDisconnected) {
      const seat = room.humans.find((h) => h.id === playerId);
      if (!seat || seat.connected) {
        return;
      }
      expectedConnectionEpoch = seat.connectionEpoch;
    }

    if (
      room.engine.getPhase() !== "ACTIVE" ||
      room.engine.getActivePlayerId() !== playerId
    ) {
      return;
    }

    const snap = room.engine.getSnapshot();
    const expectedTurnNumber = snap.turnNumber;
    const expectedRound = snap.round;

    if (this.botPool.isWorkerEnabled()) {
      void this.botPool
        .planTurnAsync(snap, playerId, room.engine.world, room.botDifficulty)
        .then((plan) => {
          this.applyPlannedBotTurn(
            room,
            playerId,
            requireDisconnected,
            expectedRound,
            expectedTurnNumber,
            expectedAutomationEpoch,
            expectedConnectionEpoch,
            plan,
          );
        })
        .catch((err: unknown) => {
          console.error("Bot turn planning failed:", err);
          try {
            const safeFire = buildSafeBotFallbackFire();
            const bot = room.engine?.getCritter(playerId);
            this.applyPlannedBotTurn(
              room,
              playerId,
              requireDisconnected,
              expectedRound,
              expectedTurnNumber,
              expectedAutomationEpoch,
              expectedConnectionEpoch,
              {
                moveTarget: bot ? { ...bot.position } : { x: 0, y: 0, z: 0 },
                gadgetId: safeFire.gadgetId,
                direction: safeFire.direction,
                power: safeFire.power,
              },
            );
          } catch (fallbackErr: unknown) {
            console.error("Bot fallback fire recovery failed:", fallbackErr);
          }
        });
      return;
    }

    const plan = planBotTurn(
      snap,
      room.engine.world,
      playerId,
      room.botDifficulty,
    );
    this.applyPlannedBotTurn(
      room,
      playerId,
      requireDisconnected,
      expectedRound,
      expectedTurnNumber,
      expectedAutomationEpoch,
      expectedConnectionEpoch,
      plan,
    );
  }

  private isBotPlanContextStillValid(
    room: RoomRecord,
    playerId: string,
    requireDisconnected: boolean,
    expectedRound: number,
    expectedTurnNumber: number,
    expectedAutomationEpoch: number,
    expectedConnectionEpoch: number | null,
  ): boolean {
    if (
      this.disposed ||
      !room.engine ||
      !this.rooms.has(room.roomCode) ||
      room.automationEpoch !== expectedAutomationEpoch
    ) {
      return false;
    }
    if (requireDisconnected) {
      const seat = room.humans.find((h) => h.id === playerId);
      if (
        !seat ||
        seat.connected ||
        (expectedConnectionEpoch !== null &&
          seat.connectionEpoch !== expectedConnectionEpoch)
      ) {
        return false;
      }
    }
    if (
      room.engine.getPhase() !== "ACTIVE" ||
      room.engine.getActivePlayerId() !== playerId
    ) {
      return false;
    }
    const currentSnap = room.engine.getSnapshot();
    return (
      currentSnap.round === expectedRound &&
      currentSnap.turnNumber === expectedTurnNumber
    );
  }

  private applyPlannedBotTurn(
    room: RoomRecord,
    playerId: string,
    requireDisconnected: boolean,
    expectedRound: number,
    expectedTurnNumber: number,
    expectedAutomationEpoch: number,
    expectedConnectionEpoch: number | null,
    plan: BotPlan,
  ): void {
    if (
      !this.isBotPlanContextStillValid(
        room,
        playerId,
        requireDisconnected,
        expectedRound,
        expectedTurnNumber,
        expectedAutomationEpoch,
        expectedConnectionEpoch,
      ) ||
      !room.engine
    ) {
      return;
    }

    const preEvents: EngineEvent[] = [];
    const critter = room.engine.getCritter(playerId);
    const aimDir = plan.useSpeciesSkill?.direction ?? plan.direction;
    const yaw = Math.atan2(aimDir.x, aimDir.z);
    const pitch = Math.asin(Math.max(-0.95, Math.min(0.95, aimDir.y)));

    if (critter) {
      const dist = Math.hypot(
        plan.moveTarget.x - critter.position.x,
        plan.moveTarget.y - critter.position.y,
        plan.moveTarget.z - critter.position.z,
      );
      if (
        dist > 0.05 ||
        Math.abs(yaw - critter.yaw) > 0.02 ||
        Math.abs(pitch - critter.pitch) > 0.02
      ) {
        preEvents.push(
          ...room.engine.applyMove(playerId, plan.moveTarget, yaw, pitch),
        );
      }
    }

    if (plan.preUtilities && plan.preUtilities.length > 0) {
      for (const util of plan.preUtilities) {
        if (
          room.engine.getPhase() !== "ACTIVE" ||
          room.engine.getActivePlayerId() !== playerId
        ) {
          break;
        }
        preEvents.push(...room.engine.applyUtility(playerId, util));
      }
    }

    if (
      plan.preSpeciesSkill &&
      room.engine.getPhase() === "ACTIVE" &&
      room.engine.getActivePlayerId() === playerId
    ) {
      preEvents.push(
        ...room.engine.applySpeciesSkill(playerId, {
          direction: plan.preSpeciesSkill.direction,
        }),
      );
    }

    // If preUtilities or preSpeciesSkill (e.g. updraft_dive) already ended the turn/round, publish immediately!
    if (
      room.engine.getPhase() !== "ACTIVE" ||
      room.engine.getActivePlayerId() !== playerId
    ) {
      if (preEvents.length > 0) {
        this.publishEngineUpdate(room, preEvents);
      }
      return;
    }

    const executeFire = (carriedEvents: EngineEvent[]): void => {
      if (
        !this.isBotPlanContextStillValid(
          room,
          playerId,
          requireDisconnected,
          expectedRound,
          expectedTurnNumber,
          expectedAutomationEpoch,
          expectedConnectionEpoch,
        ) ||
        !room.engine
      ) {
        return;
      }
      let fireEvents: EngineEvent[] = [];
      if (plan.useSpeciesSkill) {
        fireEvents = room.engine.applySpeciesSkill(playerId, plan.useSpeciesSkill);
      }
      if (fireEvents.length === 0) {
        fireEvents = room.engine.applyFire(playerId, {
          gadgetId: plan.gadgetId,
          direction: plan.direction,
          power: plan.power,
          ...(plan.droneTarget ? { droneTarget: plan.droneTarget } : {}),
        });
      }
      if (fireEvents.length === 0) {
        const safeFallback = buildSafeBotFallbackFire(plan.direction);
        fireEvents = room.engine.applyFire(playerId, safeFallback);
      }
      this.publishEngineUpdate(room, [...carriedEvents, ...fireEvents]);
    };

    if (
      this.botAimDelayMs > 0 &&
      room.engine.getPhase() === "ACTIVE" &&
      room.engine.getActivePlayerId() === playerId
    ) {
      this.publishEngineUpdate(room, preEvents);
      room.activeTurnTimer = setTimeout(() => {
        room.activeTurnTimer = null;
        executeFire([]);
      }, this.botAimDelayMs);
      room.activeTurnTimer.unref?.();
      return;
    }

    executeFire(preEvents);
  }

  private executeBotRetreat(
    room: RoomRecord,
    playerId: string,
    expectedAutomationEpoch: number,
    requireDisconnected = false,
  ): void {
    if (
      this.disposed ||
      !room.engine ||
      !this.rooms.has(room.roomCode) ||
      room.automationEpoch !== expectedAutomationEpoch
    ) {
      return;
    }
    room.activeTurnTimer = null;

    if (requireDisconnected) {
      const seat = room.humans.find((h) => h.id === playerId);
      if (!seat || seat.connected) {
        return;
      }
    }

    if (
      room.engine.getPhase() !== "RETREAT" ||
      room.engine.getActivePlayerId() !== playerId
    ) {
      return;
    }

    const snap = room.engine.getSnapshot();
    const bot = snap.critters.find((c) => c.id === playerId);
    if (!bot || !bot.alive) {
      return;
    }

    const retreatPlan = planBotRetreat(
      snap,
      room.engine.world,
      playerId,
      room.botDifficulty,
    );
    const events: EngineEvent[] = [];
    if (retreatPlan.kind === "burrow") {
      events.push(
        ...room.engine.applyRetreatBurrow(playerId, retreatPlan.direction),
      );
    } else if (retreatPlan.kind === "brace") {
      events.push(...room.engine.useRetreatBrace(playerId));
    } else if (retreatPlan.kind === "move") {
      events.push(
        ...room.engine.applyMove(
          playerId,
          retreatPlan.target,
          retreatPlan.yaw,
          0,
        ),
      );
    }

    if (events.length > 0) {
      this.publishEngineUpdate(room, events);
    }

    // Smoothly conclude bot RETREAT after a brief visual beat instead of idling for the full 6s timer
    if (
      room.engine.getPhase() === "RETREAT" &&
      room.engine.getActivePlayerId() === playerId
    ) {
      const finishDelayMs =
        this.botThinkDelayMs >= 100
          ? Math.min(650, Math.round(this.botThinkDelayMs * 0.9))
          : 25;
      const finishEpoch = room.automationEpoch;
      room.activeTurnTimer = setTimeout(() => {
        if (
          this.disposed ||
          !room.engine ||
          room.automationEpoch !== finishEpoch ||
          room.engine.getPhase() !== "RETREAT" ||
          room.engine.getActivePlayerId() !== playerId
        ) {
          return;
        }
        if (requireDisconnected) {
          const seat = room.humans.find((h) => h.id === playerId);
          if (!seat || seat.connected) {
            return;
          }
        }
        room.activeTurnTimer = null;
        const endEvents = room.engine.applyEndRetreat(playerId);
        if (endEvents.length > 0) {
          this.publishEngineUpdate(room, endEvents);
        }
      }, finishDelayMs);
      room.activeTurnTimer.unref?.();
    }
  }

  private executeAutoDraftPick(
    room: RoomRecord,
    playerId: string,
    requireDisconnected: boolean,
  ): void {
    if (this.disposed || !room.engine) {
      return;
    }
    if (requireDisconnected) {
      const seat = room.humans.find((h) => h.id === playerId);
      if (!seat || seat.connected) {
        return;
      }
    }

    const phase = room.engine.getPhase();
    if (phase !== "DRAFT_IF_READY" && phase !== "ROUND_DRAFT") {
      return;
    }

    const snap = room.engine.getSnapshot();
    const events: EngineEvent[] = [];
    const initialCritter = snap.critters.find((c) => c.id === playerId);

    // Bots shop in the Armory during ROUND_DRAFT (up to 2 purchases) before finalizing their mutation pick
    if (
      snap.phase === "ROUND_DRAFT" &&
      !requireDisconnected &&
      initialCritter?.isBot
    ) {
      for (let i = 0; i < 2; i++) {
        const freshBot = room.engine.getCritter(playerId);
        if (!freshBot) {
          break;
        }
        const purchase = chooseBotShopPurchase(
          freshBot,
          room.botDifficulty,
          snap.phase,
        );
        if (!purchase) {
          break;
        }
        const buyEvents = room.engine.applyBuyAbility(
          playerId,
          purchase.gadgetId,
          purchase.replaceGadgetId,
        );
        if (buyEvents.length === 0) {
          break;
        }
        events.push(...buyEvents);
      }
    }

    const updatedCritter = room.engine.getCritter(playerId) ?? initialCritter;
    const draft = snap.pendingDrafts.find((d) => d.playerId === playerId);
    const smartPick =
      updatedCritter && draft
        ? chooseBotMutationPick(updatedCritter, draft.options, room.botDifficulty)
        : draft?.options[0]
          ? { mutationId: draft.options[0] }
          : null;
    if (!smartPick) {
      if (events.length > 0) {
        this.publishEngineUpdate(room, events);
      }
      return;
    }

    events.push(
      ...room.engine.applyMutationPick(
        playerId,
        smartPick.mutationId,
        smartPick.replaceSlot,
      ),
    );
    this.publishEngineUpdate(room, events);
  }

  private buildLobbyState(room: RoomRecord): LobbyState {
    const players: LobbyPlayer[] = room.humans.map((h) => ({
      id: h.id,
      name: h.name,
      species: h.species,
      team: room.mode === "gauntlet" ? "A" : h.team,
      ...(h.color !== undefined ? { color: h.color } : {}),
      isBot: false,
      connected: h.connected,
      ready: h.ready,
      bonusGadget: h.bonusGadget,
      ...(h.startingLoadout !== undefined
        ? { startingLoadout: [...h.startingLoadout] }
        : {}),
    }));

    let countA = players.filter((p) => p.team === "A").length;
    let countB = players.filter((p) => p.team === "B").length;

    for (let i = 0; i < room.botCount; i++) {
      const species =
        BOT_SPECIES_CYCLE[i % BOT_SPECIES_CYCLE.length] ?? "mole";
      const name = BOT_NAMES[i % BOT_NAMES.length] ?? `Bot ${i + 1}`;
      const team: TeamId =
        room.mode === "gauntlet" ? "A" : countA <= countB ? "A" : "B";
      if (team === "A") {
        countA += 1;
      } else {
        countB += 1;
      }
      players.push({
        id: `bot-${i + 1}`,
        name,
        species,
        team,
        isBot: true,
        connected: true,
        ready: true,
        bonusGadget: null,
        startingLoadout: chooseBotStartingLoadout(species),
      });
    }

    return {
      roomCode: room.roomCode,
      hostId: room.hostId,
      theme: room.theme,
      mode: room.mode,
      botCount: room.botCount,
      botDifficulty: room.botDifficulty,
      isPublic: room.isPublic,
      mapScale: room.mapScale ?? "auto",
      maxRounds: room.maxRounds,
      started: room.started,
      spectatorCount: room.spectators.length,
      players,
    };
  }

  private buildMatchPlayers(room: RoomRecord): MatchPlayerSeed[] {
    const lobby = this.buildLobbyState(room);
    return lobby.players.map((p) => ({
      id: p.id,
      name: p.name,
      species: p.species,
      team: p.team,
      ...(p.color !== undefined ? { color: p.color } : {}),
      isBot: p.isBot,
      bonusGadget: p.bonusGadget ?? null,
      ...(p.startingLoadout !== undefined
        ? { startingLoadout: [...p.startingLoadout] }
        : {}),
    }));
  }

  private buildMatchSnapshot(room: RoomRecord): MatchState {
    if (!room.engine) {
      throw new Error("buildMatchSnapshot called without active engine");
    }
    const snap = room.engine.getSnapshot();
    const carveRev = room.engine.world.carveRev;
    if (room.cachedCarveRev === carveRev && room.cachedCarveLog) {
      snap.carveLog = room.cachedCarveLog;
    } else {
      room.cachedCarveRev = carveRev;
      room.cachedCarveLog = snap.carveLog;
    }
    const connectedById = new Map<string, boolean>();
    for (const h of room.humans) {
      connectedById.set(h.id, h.connected);
    }
    for (const c of snap.critters) {
      const status = connectedById.get(c.id);
      if (status !== undefined) {
        c.connected = status;
      }
    }
    return snap;
  }

  private transferHostTo(
    room: RoomRecord,
    newHost: HumanSeat,
    broadcastLobbyAfter = false,
  ): boolean {
    if (room.hostId === newHost.id) {
      return false;
    }
    room.hostId = newHost.id;
    const lobby = this.buildLobbyState(room);
    this.broadcastMessage(room, {
      type: "HOST_TRANSFERRED",
      newHostId: newHost.id,
      newHostName: newHost.name,
      lobby,
    });
    if (broadcastLobbyAfter) {
      this.broadcastLobby(room, undefined, lobby);
    }
    return true;
  }

  private tryTransferHostFrom(
    room: RoomRecord,
    oldHostId: string,
    broadcastLobbyAfter = false,
  ): boolean {
    if (room.hostId !== oldHostId) {
      return false;
    }
    const nextHost = room.humans.find((h) => h.connected && h.id !== oldHostId);
    if (!nextHost) {
      return false;
    }
    return this.transferHostTo(room, nextHost, broadcastLobbyAfter);
  }

  private scheduleMidMatchHostTransfer(
    room: RoomRecord,
    oldHostId: string,
    expectedConnectionEpoch: number,
  ): void {
    this.clearHostTransferTimer(room);
    room.hostTransferTimer = setTimeout(() => {
      room.hostTransferTimer = null;
      if (this.disposed || !this.rooms.has(room.roomCode)) {
        return;
      }
      const oldHost = room.humans.find((h) => h.id === oldHostId);
      if (
        !oldHost ||
        oldHost.connected ||
        oldHost.connectionEpoch !== expectedConnectionEpoch ||
        room.hostId !== oldHostId
      ) {
        return;
      }
      this.tryTransferHostFrom(room, oldHostId, false);
    }, this.disconnectGraceMs);
    room.hostTransferTimer.unref?.();
  }

  private clearHostTransferTimer(room: RoomRecord): void {
    if (room.hostTransferTimer) {
      clearTimeout(room.hostTransferTimer);
      room.hostTransferTimer = null;
    }
  }

  private ensureConnectedHost(room: RoomRecord, preferredId?: string): void {
    const currentHost = room.humans.find((h) => h.id === room.hostId);
    if (currentHost && currentHost.connected) {
      return;
    }
    const preferred = preferredId
      ? room.humans.find((h) => h.id === preferredId && h.connected)
      : undefined;
    const nextHost = preferred ?? room.humans.find((h) => h.connected);
    if (nextHost) {
      room.hostId = nextHost.id;
    }
  }

  private pruneDisconnectedLobbySeats(
    room: RoomRecord,
    nowMs: number = Date.now(),
  ): boolean {
    if (room.started) {
      return false;
    }
    const beforeCount = room.humans.length;
    for (let i = room.humans.length - 1; i >= 0; i--) {
      const h = room.humans[i];
      if (
        h &&
        !h.connected &&
        h.disconnectedAtMs !== null &&
        nowMs - h.disconnectedAtMs >= this.lobbyDisconnectGraceMs
      ) {
        room.humans.splice(i, 1);
      }
    }
    if (room.humans.length === beforeCount) {
      return false;
    }
    if (
      room.humans.length > 0 &&
      !room.humans.some((h) => h.id === room.hostId)
    ) {
      const nextHost =
        room.humans.find((h) => h.connected) ?? room.humans[0];
      if (nextHost) {
        room.hostId = nextHost.id;
      }
    }
    return true;
  }

  private disposeRoomRecord(room: RoomRecord): void {
    this.clearRoomTimers(room, true);
    const socketsToClose: ClientSocketLike[] = [];
    for (const human of room.humans) {
      if (human.socket) {
        this.socketBindings.delete(human.socket);
        socketsToClose.push(human.socket);
        human.socket = null;
        human.connected = false;
      }
    }
    for (const spec of room.spectators) {
      this.socketBindings.delete(spec.socket);
      socketsToClose.push(spec.socket);
    }
    room.spectators.length = 0;
    for (const [sock, binding] of Array.from(this.socketBindings.entries())) {
      if (binding.roomCode === room.roomCode) {
        this.socketBindings.delete(sock);
        socketsToClose.push(sock);
      }
    }
    this.rooms.delete(room.roomCode);
    this.publicRoomsVersion += 1;
    for (const sock of socketsToClose) {
      try {
        sock.close();
      } catch {
        // Ignore close errors on already-closed sockets
      }
    }
  }

  private requireRoomSeat(
    socket: ClientSocketLike,
  ): { room: RoomRecord; seat: HumanSeat } | null {
    const binding = this.socketBindings.get(socket);
    if (!binding) {
      this.sendError(socket, "NOT_IN_ROOM", "Join or create a room first.");
      return null;
    }
    if (binding.role === "spectator") {
      this.sendError(
        socket,
        "READ_ONLY_SPECTATOR",
        "Spectators are read-only and cannot perform player actions.",
      );
      return null;
    }
    const room = this.rooms.get(binding.roomCode);
    if (!room) {
      this.sendError(socket, "ROOM_NOT_FOUND", "Room no longer exists.");
      return null;
    }
    const seat = room.humans.find((h) => h.id === binding.playerId);
    if (!seat) {
      this.sendError(socket, "SEAT_NOT_FOUND", "Player seat not found in room.");
      return null;
    }
    const nowMs = Date.now();
    room.lastActivityMs = nowMs;
    room.lastHumanActivityMs = nowMs;
    return { room, seat };
  }

  private requireActiveEngineSeat(
    socket: ClientSocketLike,
  ): { room: RoomRecord; seat: HumanSeat; engine: MatchEngine } | null {
    const base = this.requireRoomSeat(socket);
    if (!base) return null;
    if (!base.room.started || !base.room.engine) {
      this.sendError(
        socket,
        "MATCH_NOT_STARTED",
        "Match has not started yet.",
      );
      return null;
    }
    return { room: base.room, seat: base.seat, engine: base.room.engine };
  }

  private generateUniqueRoomCode(): string | null {
    for (let attempt = 0; attempt < 1000; attempt++) {
      let code = "";
      for (let i = 0; i < 4; i++) {
        const idx = randomInt(0, ROOM_CODE_ALPHABET.length);
        code += ROOM_CODE_ALPHABET.charAt(idx);
      }
      if (!this.rooms.has(code)) {
        return code;
      }
    }
    return null;
  }

  private broadcastLobby(
    room: RoomRecord,
    excludeSocket?: ClientSocketLike,
    existingLobby?: LobbyState,
  ): void {
    this.publicRoomsVersion += 1;
    this.broadcastMessage(
      room,
      {
        type: "LOBBY_UPDATED",
        lobby: existingLobby ?? this.buildLobbyState(room),
      },
      excludeSocket,
    );
  }

  private broadcastSnapshot(
    room: RoomRecord,
    excludeSocket?: ClientSocketLike,
    existingSnapshot?: MatchState,
  ): void {
    if (!room.engine) return;
    const msg: ServerMessage = {
      type: "STATE_SNAPSHOT",
      state: existingSnapshot ?? this.buildMatchSnapshot(room),
      serverTimeMs: Date.now(),
    };
    this.broadcastMessage(room, msg, excludeSocket);
  }

  private sendRawSafe(socket: ClientSocketLike, serialized: string): void {
    if (socket.readyState !== WS_READY_OPEN) {
      return;
    }
    try {
      socket.send(serialized);
    } catch {
      // Ignore send errors on dead/closing sockets so delivery to remaining players continues
    }
  }

  private broadcastMessage(
    room: RoomRecord,
    msg: ServerMessage,
    excludeSocket?: ClientSocketLike,
  ): void {
    const serialized = JSON.stringify(msg);
    for (const human of room.humans) {
      const sock = human.socket;
      if (sock && sock !== excludeSocket) {
        this.sendRawSafe(sock, serialized);
      }
    }
    for (const spec of room.spectators) {
      if (spec.socket !== excludeSocket) {
        this.sendRawSafe(spec.socket, serialized);
      }
    }
  }

  private sendMessage(socket: ClientSocketLike, msg: ServerMessage): void {
    this.sendRawSafe(socket, JSON.stringify(msg));
  }

  private sendError(
    socket: ClientSocketLike,
    code: string,
    message: string,
  ): void {
    this.sendMessage(socket, { type: "ERROR", code, message });
  }

  private clearActiveTurnTimer(room: RoomRecord): void {
    if (room.activeTurnTimer) {
      clearTimeout(room.activeTurnTimer);
      room.activeTurnTimer = null;
    }
    room.activeTurnAutomation = null;
    room.automationEpoch += 1;
  }

  private clearBossTurnTimer(room: RoomRecord): void {
    if (room.bossTurnTimer) {
      clearTimeout(room.bossTurnTimer);
      room.bossTurnTimer = null;
    }
    room.bossTurnScheduledKey = null;
  }

  private clearDraftTimers(room: RoomRecord): void {
    for (const timer of room.draftTimers.values()) {
      clearTimeout(timer);
    }
    room.draftTimers.clear();
  }

  private clearRoomTimers(
    room: RoomRecord,
    includeHostTransferTimer = true,
  ): void {
    if (room.tickTimer) {
      clearInterval(room.tickTimer);
      room.tickTimer = null;
    }
    this.clearActiveTurnTimer(room);
    this.clearBossTurnTimer(room);
    this.clearDraftTimers(room);
    if (includeHostTransferTimer) {
      this.clearHostTransferTimer(room);
    }
  }
}
