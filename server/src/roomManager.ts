import { randomInt, randomUUID } from "node:crypto";
import {
  MatchEngine,
  buildSafeBotFallbackFire,
  chooseBotMutationPick,
  chooseBotShopPurchase,
  chooseBotStartingLoadout,
  parseClientMessage,
  planBotTurn,
  resolveMapScale,
  type BotPlan,
  type ClientMessage,
  type EngineEvent,
  type GadgetId,
  type GameMode,
  type LobbyPlayer,
  type LobbyState,
  type MapScaleChoice,
  type MatchPlayerSeed,
  type MatchState,
  type RoundClockChoice,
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
  botThinkDelayMs?: number;
  roundDurationSec?: number;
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
  close(): void;
}

const WS_READY_OPEN = 1;
const DEFAULT_TICK_INTERVAL_MS = 100;
const DEFAULT_DISCONNECT_GRACE_MS = 15_000;
const DEFAULT_BOT_THINK_DELAY_MS = 600;
const DEFAULT_ROOM_CLEANUP_INTERVAL_MS = 30_000;
const DEFAULT_FINISHED_ROOM_TTL_MS = 60_000;
const DEFAULT_IDLE_ROOM_TTL_MS = 300_000;
const DEFAULT_IDLE_LOBBY_TTL_MS = 30_000;
const MAX_ROOM_PLAYERS = 4;
const DEFAULT_MAX_ACTIVE_ROOMS = 256;
const DEFAULT_MAX_ROOMS_PER_IP = 8;
const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ";

const BOT_SPECIES_CYCLE: readonly SpeciesId[] = [
  "mole",
  "norway_rat",
  "badger",
  "glider_squirrel",
];

const BOT_NAMES: readonly string[] = [
  "Bot Mole",
  "Bot Rat",
  "Bot Badger",
  "Bot Squirrel",
];

interface HumanSeat {
  id: string;
  name: string;
  species: SpeciesId;
  team: TeamId;
  bonusGadget: GadgetId | null;
  startingLoadout?: GadgetId[];
  reconnectToken: string;
  socket: ClientSocketLike | null;
  connected: boolean;
  connectionEpoch: number;
}

interface TurnAutomationState {
  kind: "grace" | "bot";
  round: number;
  turnNumber: number;
  playerId: string;
}

interface RoomRecord {
  roomCode: string;
  hostId: string;
  creatorIp?: string;
  theme: ThemeId;
  mode: GameMode;
  botCount: number;
  mapScale?: MapScaleChoice;
  roundClock?: RoundClockChoice;
  started: boolean;
  nextHumanSeq: number;
  humans: HumanSeat[];
  engine: MatchEngine | null;
  tickTimer: ReturnType<typeof setInterval> | null;
  lastTickMs: number;
  lastSnapshotMs: number;
  lastActivityMs: number;
  finishedAtMs: number | null;
  activeTurnAutomation: TurnAutomationState | null;
  activeTurnTimer: ReturnType<typeof setTimeout> | null;
  automationEpoch: number;
  draftTimers: Map<string, ReturnType<typeof setTimeout>>;
  pendingRerollsByPlayer: Map<string, number>;
}

interface SocketBinding {
  roomCode: string;
  playerId: string;
  epoch: number;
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
  private readonly botThinkDelayMs: number;
  private readonly roomCleanupIntervalMs: number;
  private readonly finishedRoomTtlMs: number;
  private readonly idleRoomTtlMs: number;
  private readonly idleLobbyTtlMs: number;
  private readonly maxActiveRooms: number;
  private readonly maxRoomsPerIp: number;
  private readonly roundDurationSec?: number;
  private readonly maxRounds?: number;
  private readonly floodDurationSec?: number;
  private readonly rooms = new Map<string, RoomRecord>();
  private readonly socketBindings = new Map<ClientSocketLike, SocketBinding>();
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
    this.botThinkDelayMs = Math.max(
      10,
      options?.botThinkDelayMs ?? DEFAULT_BOT_THINK_DELAY_MS,
    );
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
    if (options?.roundDurationSec !== undefined) {
      this.roundDurationSec = options.roundDurationSec;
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

  /**
   * Sweep and dispose rooms that have exceeded either the finished-match TTL
   * or the idle all-disconnected TTL. Returns the count of reaped rooms.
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
        allDisconnected && nowMs - room.lastActivityMs >= idleTtl;

      if (!finishedExpired && !idleExpired) {
        continue;
      }

      this.clearRoomTimers(room);
      const socketsToClose: ClientSocketLike[] = [];
      for (const human of room.humans) {
        if (human.socket) {
          this.socketBindings.delete(human.socket);
          socketsToClose.push(human.socket);
          human.socket = null;
          human.connected = false;
        }
      }
      for (const [sock, binding] of Array.from(this.socketBindings.entries())) {
        if (binding.roomCode === room.roomCode) {
          this.socketBindings.delete(sock);
          socketsToClose.push(sock);
        }
      }
      this.rooms.delete(room.roomCode);
      for (const sock of socketsToClose) {
        try {
          sock.close();
        } catch {
          // Ignore close errors on already-closed sockets
        }
      }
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
      this.sendError(
        socket,
        "INVALID_MESSAGE",
        "Message failed protocol validation.",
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

    const seat = room.humans.find((h) => h.id === binding.playerId);
    if (
      !seat ||
      seat.socket !== socket ||
      binding.epoch !== seat.connectionEpoch
    ) {
      return;
    }

    seat.socket = null;
    seat.connected = false;
    room.lastActivityMs = Date.now();

    if (room.started && room.engine) {
      const snapshot = this.buildMatchSnapshot(room);
      this.broadcastSnapshot(room, undefined, snapshot);
      this.syncAutomation(room, snapshot);
    } else {
      if (room.hostId === seat.id) {
        const nextHost = room.humans.find((h) => h.connected && h.id !== seat.id);
        if (nextHost) {
          room.hostId = nextHost.id;
        }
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
      this.clearRoomTimers(room);
    }
    this.rooms.clear();
    this.socketBindings.clear();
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
    const hostId = "p1";
    const reconnectToken = randomUUID();
    const hostSeat: HumanSeat = {
      id: hostId,
      name: msg.playerName,
      species: msg.species,
      team: "A",
      bonusGadget: msg.bonusGadget ?? null,
      ...(msg.startingLoadout !== undefined
        ? { startingLoadout: [...msg.startingLoadout] }
        : {}),
      reconnectToken,
      socket,
      connected: true,
      connectionEpoch: 0,
    };

    const nowMs = Date.now();
    const room: RoomRecord = {
      roomCode,
      hostId,
      ...(clientIp ? { creatorIp: clientIp } : {}),
      theme: msg.theme ?? "emerald_spire",
      mode: msg.mode ?? "ffa",
      botCount: Math.max(0, Math.min(MAX_ROOM_PLAYERS - 1, msg.botCount ?? 0)),
      mapScale: msg.mapScale ?? "auto",
      roundClock: msg.roundClock ?? "blitz",
      started: false,
      nextHumanSeq: 2,
      humans: [hostSeat],
      engine: null,
      tickTimer: null,
      lastTickMs: nowMs,
      lastSnapshotMs: nowMs,
      lastActivityMs: nowMs,
      finishedAtMs: null,
      activeTurnAutomation: null,
      activeTurnTimer: null,
      automationEpoch: 0,
      draftTimers: new Map(),
      pendingRerollsByPlayer: new Map(),
    };

    this.rooms.set(roomCode, room);
    this.socketBindings.set(socket, { roomCode, playerId: hostId, epoch: 0 });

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
    if (room.humans.length >= MAX_ROOM_PLAYERS) {
      this.sendError(socket, "ROOM_FULL", "Room is full (max 4 human players).");
      return;
    }

    const playerId = `p${room.nextHumanSeq}`;
    room.nextHumanSeq += 1;
    const reconnectToken = randomUUID();
    const teamA = room.humans.filter((h) => h.team === "A").length;
    const teamB = room.humans.filter((h) => h.team === "B").length;

    const seat: HumanSeat = {
      id: playerId,
      name: msg.playerName,
      species: msg.species,
      team: teamA <= teamB ? "A" : "B",
      bonusGadget: msg.bonusGadget ?? null,
      ...(msg.startingLoadout !== undefined
        ? { startingLoadout: [...msg.startingLoadout] }
        : {}),
      reconnectToken,
      socket,
      connected: true,
      connectionEpoch: 0,
    };
    room.humans.push(seat);
    room.lastActivityMs = Date.now();
    room.botCount = Math.min(
      room.botCount,
      Math.max(0, MAX_ROOM_PLAYERS - room.humans.length),
    );
    this.socketBindings.set(socket, {
      roomCode: room.roomCode,
      playerId,
      epoch: 0,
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
    this.broadcastLobby(room, socket);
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
      prevSocket.close();
    }

    const nextEpoch = seat.connectionEpoch + 1;
    seat.connectionEpoch = nextEpoch;
    seat.socket = socket;
    seat.connected = true;
    room.lastActivityMs = Date.now();
    this.socketBindings.set(socket, {
      roomCode: room.roomCode,
      playerId: seat.id,
      epoch: nextEpoch,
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

    if (room.started && room.engine) {
      const snapshot = this.buildMatchSnapshot(room);
      this.syncAutomation(room, snapshot);
      this.sendMessage(socket, {
        type: "STATE_SNAPSHOT",
        state: snapshot,
      });
      this.broadcastSnapshot(room, socket, snapshot);
    } else {
      this.broadcastLobby(room, socket);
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
      msg.mapScale !== undefined ||
      msg.roundClock !== undefined;

    if (touchesHostSettings && seat.id !== room.hostId) {
      this.sendError(
        socket,
        "NOT_HOST",
        "Only the room host can update mode, theme, bot count, map scale, or round clock.",
      );
      return;
    }

    if (msg.theme !== undefined) {
      room.theme = msg.theme;
    }
    if (msg.mode !== undefined) {
      room.mode = msg.mode;
    }
    if (msg.botCount !== undefined) {
      const maxBots = Math.max(0, MAX_ROOM_PLAYERS - room.humans.length);
      room.botCount = Math.max(0, Math.min(maxBots, msg.botCount));
    }
    if (msg.mapScale !== undefined) {
      room.mapScale = msg.mapScale;
    }
    if (msg.roundClock !== undefined) {
      room.roundClock = msg.roundClock;
    }
    if (msg.species !== undefined) {
      seat.species = msg.species;
    }
    if (msg.team !== undefined) {
      seat.team = msg.team;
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

    const totalCritters = room.humans.length + room.botCount;
    if (totalCritters < 2) {
      this.sendError(
        socket,
        "NOT_ENOUGH_PLAYERS",
        "At least 2 critters (humans + bots) are required to start a match.",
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

    const seed = randomInt(1, 0x7fffffff);
    const resolvedMapScale = resolveMapScale(room.mapScale, totalCritters);

    room.engine = new MatchEngine({
      roomCode: room.roomCode,
      seed,
      theme: room.theme,
      mode: room.mode,
      mapScale: resolvedMapScale,
      roundClock: room.roundClock ?? "blitz",
      ...(this.roundDurationSec !== undefined
        ? { roundDurationSec: this.roundDurationSec }
        : {}),
      ...(this.maxRounds !== undefined ? { maxRounds: this.maxRounds } : {}),
      ...(this.floodDurationSec !== undefined
        ? { floodDurationSec: this.floodDurationSec }
        : {}),
      players,
    });
    room.started = true;
    room.finishedAtMs = null;
    const nowMs = Date.now();
    room.lastTickMs = nowMs;
    room.lastActivityMs = nowMs;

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

    const events = engine.applyMove(
      seat.id,
      msg.position,
      msg.yaw,
      msg.pitch ?? 0,
    );
    this.publishEngineUpdate(room, events);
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
      msg.gadgetId !== "prism_wall" &&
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

    const events = engine.applyFire(seat.id, {
      gadgetId: msg.gadgetId,
      direction: msg.direction,
      power: msg.power,
      ...(msg.targetPing ? { droneTarget: msg.targetPing } : {}),
      ...(msg.perfectLaunch === true ? { perfectLaunch: true } : {}),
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
        "Ability purchase rejected (insufficient Siege Coins, full loadout, or invalid phase).",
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
    const knownRerolls = room.pendingRerollsByPlayer.get(seat.id) ?? 0;
    if (
      (phase !== "ROUND_DRAFT" && phase !== "DRAFT_IF_READY") ||
      knownRerolls <= 0
    ) {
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

      // Pause turn countdown while a disconnected active player's grace timer is armed
      if (
        room.activeTurnTimer !== null &&
        room.activeTurnAutomation?.kind === "grace"
      ) {
        return;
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
    this.broadcastSnapshot(room, undefined, snap);

    if (snap.phase === "MATCH_OVER") {
      if (room.finishedAtMs === null) {
        room.finishedAtMs = nowMs;
      }
      this.clearRoomTimers(room);
      return;
    }
    this.syncAutomation(room, snap);
  }

  private syncAutomation(room: RoomRecord, existingSnap?: MatchState): void {
    if (this.disposed || !room.engine) {
      return;
    }

    const snap = existingSnap ?? room.engine.getSnapshot();

    // Pause all bot/grace turn timers cleanly during Round 5 FINAL_FLOOD engulfment
    if (snap.phase === "FINAL_FLOOD") {
      this.clearActiveTurnTimer(room);
      this.clearDraftTimers(room);
      return;
    }

    // 1. Handle ACTIVE turn automation for AI bots and disconnected humans
    if (snap.phase === "ACTIVE" && snap.activePlayerId) {
      const activeId = snap.activePlayerId;
      const critter = snap.critters.find((c) => c.id === activeId);
      const seat = room.humans.find((h) => h.id === activeId);
      const matchesAutomation = (kind: "grace" | "bot"): boolean =>
        room.activeTurnAutomation !== null &&
        room.activeTurnAutomation.kind === kind &&
        room.activeTurnAutomation.round === snap.round &&
        room.activeTurnAutomation.turnNumber === snap.turnNumber &&
        room.activeTurnAutomation.playerId === activeId;

      if (critter?.isBot) {
        if (!matchesAutomation("bot")) {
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
        }
      } else if (seat && !seat.connected) {
        if (!matchesAutomation("grace")) {
          this.clearActiveTurnTimer(room);
          const scheduledEpoch = room.automationEpoch;
          const expectedConnectionEpoch = seat.connectionEpoch;
          room.activeTurnAutomation = {
            kind: "grace",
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
            room.activeTurnTimer = setTimeout(() => {
              if (
                room.automationEpoch !== scheduledEpoch ||
                seat.connectionEpoch !== expectedConnectionEpoch
              ) {
                return;
              }
              this.executeBotTurn(room, activeId, true, scheduledEpoch);
            }, this.botThinkDelayMs);
          }, this.disconnectGraceMs);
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
            room.draftTimers.set(draft.playerId, pickTimer);
          }, this.disconnectGraceMs);
          room.draftTimers.set(draft.playerId, graceTimer);
        }
      }
    } else {
      this.clearDraftTimers(room);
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
        .planTurnAsync(snap, playerId, room.engine.world)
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
        });
      return;
    }

    const plan = planBotTurn(snap, room.engine.world, playerId);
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
      this.disposed ||
      !room.engine ||
      !this.rooms.has(room.roomCode) ||
      room.automationEpoch !== expectedAutomationEpoch
    ) {
      return;
    }
    if (requireDisconnected) {
      const seat = room.humans.find((h) => h.id === playerId);
      if (
        !seat ||
        seat.connected ||
        (expectedConnectionEpoch !== null &&
          seat.connectionEpoch !== expectedConnectionEpoch)
      ) {
        return;
      }
    }
    if (
      room.engine.getPhase() !== "ACTIVE" ||
      room.engine.getActivePlayerId() !== playerId
    ) {
      return;
    }

    const currentSnap = room.engine.getSnapshot();
    if (
      currentSnap.round !== expectedRound ||
      currentSnap.turnNumber !== expectedTurnNumber
    ) {
      return;
    }

    const events: EngineEvent[] = [];
    const critter = currentSnap.critters.find((c) => c.id === playerId);

    if (critter) {
      const dist = Math.hypot(
        plan.moveTarget.x - critter.position.x,
        plan.moveTarget.y - critter.position.y,
        plan.moveTarget.z - critter.position.z,
      );
      if (dist > 0.05) {
        const yaw = Math.atan2(plan.direction.x, plan.direction.z);
        events.push(...room.engine.applyMove(playerId, plan.moveTarget, yaw, 0));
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
        events.push(...room.engine.applyUtility(playerId, util));
      }
    }

    if (
      room.engine.getPhase() === "ACTIVE" &&
      room.engine.getActivePlayerId() === playerId
    ) {
      let fireEvents = room.engine.applyFire(playerId, {
        gadgetId: plan.gadgetId,
        direction: plan.direction,
        power: plan.power,
        ...(plan.droneTarget ? { droneTarget: plan.droneTarget } : {}),
      });
      if (fireEvents.length === 0) {
        const safeFallback = buildSafeBotFallbackFire(plan.direction);
        fireEvents = room.engine.applyFire(playerId, safeFallback);
      }
      events.push(...fireEvents);
    }

    this.publishEngineUpdate(room, events);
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
    const targetCritter = snap.critters.find((c) => c.id === playerId);

    // Bots shop in the Armory during ROUND_DRAFT before finalizing their mutation pick
    if (snap.phase === "ROUND_DRAFT" && !requireDisconnected && targetCritter?.isBot) {
      const purchase = chooseBotShopPurchase(targetCritter);
      if (purchase) {
        events.push(
          ...room.engine.applyBuyAbility(
            playerId,
            purchase.gadgetId,
            purchase.replaceGadgetId,
          ),
        );
      }
    }

    const draft = snap.pendingDrafts.find((d) => d.playerId === playerId);
    const smartPick =
      targetCritter && draft
        ? chooseBotMutationPick(targetCritter, draft.options)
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
      team: h.team,
      isBot: false,
      connected: h.connected,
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
      const team: TeamId = countA <= countB ? "A" : "B";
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
      mapScale: room.mapScale ?? "auto",
      roundClock: room.roundClock ?? "blitz",
      started: room.started,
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
    room.pendingRerollsByPlayer.clear();
    for (const draft of snap.pendingDrafts) {
      room.pendingRerollsByPlayer.set(draft.playerId, draft.rerollsRemaining);
    }
    return snap;
  }

  private requireRoomSeat(
    socket: ClientSocketLike,
  ): { room: RoomRecord; seat: HumanSeat } | null {
    const binding = this.socketBindings.get(socket);
    if (!binding) {
      this.sendError(socket, "NOT_IN_ROOM", "Join or create a room first.");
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
    room.lastActivityMs = Date.now();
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

  private generateUniqueRoomCode(): string {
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
    throw new Error("Unable to allocate unique 4-letter room code.");
  }

  private broadcastLobby(
    room: RoomRecord,
    excludeSocket?: ClientSocketLike,
  ): void {
    this.broadcastMessage(
      room,
      {
        type: "LOBBY_UPDATED",
        lobby: this.buildLobbyState(room),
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

  private clearDraftTimers(room: RoomRecord): void {
    for (const timer of room.draftTimers.values()) {
      clearTimeout(timer);
    }
    room.draftTimers.clear();
  }

  private clearRoomTimers(room: RoomRecord): void {
    if (room.tickTimer) {
      clearInterval(room.tickTimer);
      room.tickTimer = null;
    }
    this.clearActiveTurnTimer(room);
    this.clearDraftTimers(room);
  }
}
