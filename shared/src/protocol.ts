import {
  BOT_DIFFICULTIES,
  EMOTE_CATALOG,
  GADGET_CATALOG,
  HARDPOINT_SLOTS,
  MAX_LOADOUT_SLOTS,
  MUTATION_CATALOG,
  ROUND_COUNT_CHOICES,
  SPECIES_CATALOG,
  THEME_IDS,
} from "./catalog.js";
import type {
  BotDifficulty,
  EmoteId,
  EngineEvent,
  GadgetId,
  GameMode,
  HardpointSlot,
  LobbyConfigMessage,
  LobbyState,
  MapScaleChoice,
  MatchState,
  MutationId,
  PublicRoomSummary,
  RoundCountChoice,
  SpeciesId,
  TeamId,
  ThemeId,
  Vec3,
} from "./types.js";

/** Previous wire protocol version supported for compatibility diagnostics. */
export const LEGACY_PROTOCOL_VERSION = 2;

/**
 * Monotonic wire protocol version verified between the client (/health warmup)
 * and authoritative room server so client/server deployment drift is detected immediately.
 */
export const PROTOCOL_VERSION = 3;

/** Messages sent from browser clients to the authoritative room server. */
export type ClientMessage =
  | {
      type: "CREATE_ROOM";
      playerName: string;
      species: SpeciesId;
      color?: string;
      theme?: ThemeId;
      mode?: GameMode;
      botCount?: number;
      botDifficulty?: BotDifficulty;
      isPublic?: boolean;
      mapScale?: MapScaleChoice;
      maxRounds?: RoundCountChoice;
      bonusGadget?: GadgetId | null;
      startingLoadout?: GadgetId[];
    }
  | {
      type: "JOIN_ROOM";
      roomCode: string;
      playerName: string;
      species: SpeciesId;
      color?: string;
      bonusGadget?: GadgetId | null;
      startingLoadout?: GadgetId[];
    }
  | {
      type: "RECONNECT_ROOM";
      roomCode: string;
      playerId: string;
      reconnectToken: string;
    }
  | LobbyConfigMessage
  | {
      type: "START_MATCH";
    }
  | {
      type: "MOVE_STATE";
      position: Vec3;
      velocity: Vec3;
      yaw: number;
      pitch?: number;
    }
  | {
      type: "UTILITY_ACTION";
      gadgetId: GadgetId | "sky_bomber_drop";
      origin: Vec3;
      direction: Vec3;
      target?: Vec3;
    }
  | {
      type: "FIRE_ACTION";
      gadgetId: GadgetId;
      origin: Vec3;
      direction: Vec3;
      power: number;
      targetPing?: Vec3;
      perfectLaunch?: boolean;
    }
  | {
      type: "SPECIES_SKILL";
      origin: Vec3;
      direction: Vec3;
      power?: number;
      target?: Vec3;
    }
  | {
      type: "BUY_ABILITY";
      gadgetId: GadgetId;
      replaceGadgetId?: GadgetId;
    }
  | {
      type: "RETREAT_BURROW";
      direction: Vec3;
    }
  | {
      type: "DRONE_NUDGE";
      windDelta: Vec3;
    }
  | {
      type: "PICK_MUTATION";
      mutationId: MutationId;
      replaceSlot?: HardpointSlot;
    }
  | {
      type: "REROLL_DRAFT";
    }
  | {
      type: "LEAVE_ROOM";
    }
  | {
      type: "CHARGE_START";
      gadgetId?: GadgetId;
    }
  | {
      type: "LIST_PUBLIC_ROOMS";
    }
  | {
      type: "QUICK_PLAY";
      playerName: string;
      species: SpeciesId;
      mode?: GameMode;
      color?: string;
      bonusGadget?: GadgetId | null;
      startingLoadout?: GadgetId[];
    }
  | {
      type: "JOIN_SPECTATOR";
      roomCode: string;
      playerName: string;
    }
  | {
      type: "SET_READY";
      ready: boolean;
    }
  | {
      type: "KICK_PLAYER";
      targetPlayerId: string;
    }
  | {
      type: "TRANSFER_HOST";
      targetPlayerId: string;
    }
  | {
      type: "SEND_EMOTE";
      emoteId: EmoteId;
    }
  | {
      type: "TEAM_PING";
      position: Vec3;
      label?: string;
    }
  | {
      type: "PING";
      clientTimeMs?: number;
    }
  | {
      type: "REMATCH_LOBBY";
    }
  | {
      type: "END_RETREAT";
    }
  | {
      type: "RETREAT_BRACE";
    }
  | {
      type: "GAUNTLET_ADVANCE";
    }
  | {
      type: "QUICK_MATCH";
      name: string;
      species: SpeciesId;
      mode?: GameMode;
    };

/** Messages pushed from the authoritative room server to connected clients. */
export type ServerMessage =
  | {
      type: "ROOM_JOINED";
      roomCode: string;
      playerId: string;
      reconnectToken: string;
      hostId: string;
      lobby: LobbyState;
    }
  | {
      type: "LOBBY_UPDATED";
      lobby: LobbyState;
    }
  | {
      type: "HOST_TRANSFERRED";
      newHostId: string;
      newHostName: string;
      lobby: LobbyState;
    }
  | {
      type: "STATE_SNAPSHOT";
      state: MatchState;
      serverTimeMs?: number;
    }
  | {
      type: "ENGINE_EVENTS";
      events: EngineEvent[];
    }
  | {
      type: "PUBLIC_ROOMS";
      rooms: PublicRoomSummary[];
    }
  | {
      type: "SPECTATOR_JOINED";
      roomCode: string;
      spectatorId: string;
      hostId: string;
      lobby: LobbyState;
      state?: MatchState;
    }
  | {
      type: "EMOTE_EVENT";
      playerId: string;
      playerName: string;
      team: TeamId;
      emoteId: EmoteId;
      timestampMs: number;
    }
  | {
      type: "TEAM_PING_EVENT";
      playerId: string;
      playerName: string;
      team: TeamId;
      position: Vec3;
      label: string;
      timestampMs: number;
    }
  | {
      type: "PONG";
      clientTimeMs?: number;
      serverTimeMs: number;
    }
  | {
      type: "ERROR";
      code: string;
      message: string;
    };

const THEME_SET = new Set<string>(THEME_IDS);
const BOT_DIFFICULTY_SET = new Set<string>(BOT_DIFFICULTIES);
const SLOT_SET = new Set<string>(HARDPOINT_SLOTS);
const MODE_SET = new Set<string>(["ffa", "2v2", "gauntlet"]);
const TEAM_SET = new Set<string>(["A", "B"]);
const MAP_SCALE_CHOICE_SET = new Set<string>(["auto", "duel", "grand"]);
const MAP_SCALE_SET = new Set<string>(["duel", "grand"]);
const ROUND_COUNT_CHOICE_SET = new Set<number>(ROUND_COUNT_CHOICES);
const TURN_PHASE_SET = new Set<string>([
  "LOBBY",
  "ACTIVE",
  "RESOLVING",
  "RETREAT",
  "DRAFT_IF_READY",
  "ROUND_DRAFT",
  "FINAL_FLOOD",
  "MATCH_OVER",
]);
const ENGINE_EVENT_TYPE_SET = new Set<string>([
  "PHASE_CHANGED",
  "SHOT_RESOLVED",
  "SPECIES_SKILL_USED",
  "TERRAIN_CARVED",
  "HAZARD_TRIGGERED",
  "EVO_POD_SPAWNED",
  "EVO_POD_COLLECTED",
  "MUTATION_EQUIPPED",
  "COINS_EARNED",
  "ABILITY_PURCHASED",
  "ABILITY_HEALED",
  "OVERDRIVE_GRANTED",
  "WATER_ROSE",
  "WATER_RESCUED",
  "FINAL_FLOOD_STARTED",
  "CRITTER_ENGULFED",
  "VINE_GRAPPLED",
  "WIND_NUDGED",
  "CRITTER_BRACED",
  "BRIDGE_COLLAPSED",
  "WATCHTOWER_COLLAPSED",
  "BOSS_TELEGRAPH_UPDATED",
  "BOSS_STRIKE_RESOLVED",
  "BOSS_PHASE_CHANGED",
  "BOSS_TURRET_BROKEN",
  "BOSS_DEFEATED",
  "GAUNTLET_STAGE_CLEARED",
  "ROUND_ENDED",
  "MATCH_ENDED",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

const MAX_PROTOCOL_MAGNITUDE = 1e6;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isBoundedFiniteNumber(
  value: unknown,
  maxAbs = MAX_PROTOCOL_MAGNITUDE,
): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Math.abs(value) <= maxAbs
  );
}

function parseVec3(value: unknown): Vec3 | null {
  if (!isRecord(value)) return null;
  const { x, y, z } = value;
  if (
    !isBoundedFiniteNumber(x) ||
    !isBoundedFiniteNumber(y) ||
    !isBoundedFiniteNumber(z)
  ) {
    return null;
  }
  return { x, y, z };
}

function parseNonEmptyString(
  value: unknown,
  maxLength: number,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > maxLength ||
    hasControlChar(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function parseRoomCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^[A-Za-z]{4}$/.test(trimmed)) return null;
  return trimmed.toUpperCase();
}

function parseSpeciesId(value: unknown): SpeciesId | null {
  if (
    typeof value !== "string" ||
    !Object.prototype.hasOwnProperty.call(SPECIES_CATALOG, value)
  ) {
    return null;
  }
  return value as SpeciesId;
}

function parseMutationId(value: unknown): MutationId | null {
  if (
    typeof value !== "string" ||
    !Object.prototype.hasOwnProperty.call(MUTATION_CATALOG, value)
  ) {
    return null;
  }
  return value as MutationId;
}

function parseGadgetId(value: unknown): GadgetId | null {
  if (
    typeof value !== "string" ||
    !Object.prototype.hasOwnProperty.call(GADGET_CATALOG, value)
  ) {
    return null;
  }
  return value as GadgetId;
}

function parseStandardGadgetId(value: unknown): GadgetId | null {
  const gid = parseGadgetId(value);
  if (!gid || GADGET_CATALOG[gid].isOverdrive) {
    return null;
  }
  return gid;
}

function parseOptionalHexColor(
  value: unknown,
): { ok: true; value: string | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "string") return { ok: false };
  const trimmed = value.trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(trimmed)) return { ok: false };
  return { ok: true, value: trimmed.toLowerCase() };
}

function parseOptionalBonusGadget(
  value: unknown,
): { ok: true; value: GadgetId | null | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  if (value === null) return { ok: true, value: null };
  const parsed = parseStandardGadgetId(value);
  if (!parsed || !GADGET_CATALOG[parsed].bonusLobbyOnly) return { ok: false };
  return { ok: true, value: parsed };
}

function parseOptionalStartingLoadout(
  value: unknown,
): { ok: true; value: GadgetId[] | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  if (!Array.isArray(value) || value.length > MAX_LOADOUT_SLOTS) {
    return { ok: false };
  }
  const parsed: GadgetId[] = [];
  for (const item of value) {
    const gid = parseStandardGadgetId(item);
    if (!gid) return { ok: false };
    parsed.push(gid);
  }
  return { ok: true, value: parsed };
}

function parseThemeId(value: unknown): ThemeId | null {
  if (typeof value !== "string" || !THEME_SET.has(value)) return null;
  return value as ThemeId;
}

function parseGameMode(value: unknown): GameMode | null {
  if (typeof value !== "string" || !MODE_SET.has(value)) return null;
  return value as GameMode;
}

function parseMapScaleChoice(value: unknown): MapScaleChoice | null {
  if (typeof value !== "string" || !MAP_SCALE_CHOICE_SET.has(value)) {
    return null;
  }
  return value as MapScaleChoice;
}

function parseRoundCountChoice(value: unknown): RoundCountChoice | null {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    !ROUND_COUNT_CHOICE_SET.has(value)
  ) {
    return null;
  }
  return value as RoundCountChoice;
}

function parseTeamId(value: unknown): TeamId | null {
  if (typeof value !== "string" || !TEAM_SET.has(value)) return null;
  return value as TeamId;
}

function parseHardpointSlot(value: unknown): HardpointSlot | null {
  if (typeof value !== "string" || !SLOT_SET.has(value)) return null;
  return value as HardpointSlot;
}

function parseBotCount(value: unknown): number | null {
  if (!isFiniteNumber(value) || !Number.isInteger(value)) return null;
  if (value < 0 || value > 3) return null;
  return value;
}

function parseBotDifficulty(value: unknown): BotDifficulty | null {
  if (typeof value !== "string" || !BOT_DIFFICULTY_SET.has(value)) return null;
  return value as BotDifficulty;
}

function parseEmoteId(value: unknown): EmoteId | null {
  if (
    typeof value !== "string" ||
    !Object.prototype.hasOwnProperty.call(EMOTE_CATALOG, value)
  ) {
    return null;
  }
  return value as EmoteId;
}

function parseCreateRoom(raw: Record<string, unknown>): ClientMessage | null {
  const playerName = parseNonEmptyString(raw.playerName, 24);
  const species = parseSpeciesId(raw.species);
  if (!playerName || !species) return null;

  const msg: Extract<ClientMessage, { type: "CREATE_ROOM" }> = {
    type: "CREATE_ROOM",
    playerName,
    species,
  };

  if (raw.theme !== undefined) {
    const theme = parseThemeId(raw.theme);
    if (!theme) return null;
    msg.theme = theme;
  }
  if (raw.mode !== undefined) {
    const mode = parseGameMode(raw.mode);
    if (!mode) return null;
    msg.mode = mode;
  }
  if (raw.botCount !== undefined) {
    const botCount = parseBotCount(raw.botCount);
    if (botCount === null) return null;
    msg.botCount = botCount;
  }
  if (raw.botDifficulty !== undefined) {
    const botDifficulty = parseBotDifficulty(raw.botDifficulty);
    if (!botDifficulty) return null;
    msg.botDifficulty = botDifficulty;
  }
  if (raw.isPublic !== undefined) {
    if (typeof raw.isPublic !== "boolean") return null;
    msg.isPublic = raw.isPublic;
  }
  if (raw.mapScale !== undefined) {
    const mapScale = parseMapScaleChoice(raw.mapScale);
    if (!mapScale) return null;
    msg.mapScale = mapScale;
  }
  if (raw.maxRounds !== undefined) {
    const maxRounds = parseRoundCountChoice(raw.maxRounds);
    if (maxRounds === null) return null;
    msg.maxRounds = maxRounds;
  }
  const color = parseOptionalHexColor(raw.color);
  if (!color.ok) return null;
  if (color.value !== undefined) {
    msg.color = color.value;
  }
  const bonus = parseOptionalBonusGadget(raw.bonusGadget);
  if (!bonus.ok) return null;
  if (bonus.value !== undefined) {
    msg.bonusGadget = bonus.value;
  }
  const loadout = parseOptionalStartingLoadout(raw.startingLoadout);
  if (!loadout.ok) return null;
  if (loadout.value !== undefined) {
    msg.startingLoadout = loadout.value;
  }
  return msg;
}

function parseJoinRoom(raw: Record<string, unknown>): ClientMessage | null {
  const roomCode = parseRoomCode(raw.roomCode);
  const playerName = parseNonEmptyString(raw.playerName, 24);
  const species = parseSpeciesId(raw.species);
  if (!roomCode || !playerName || !species) return null;

  const color = parseOptionalHexColor(raw.color);
  if (!color.ok) return null;

  const bonus = parseOptionalBonusGadget(raw.bonusGadget);
  if (!bonus.ok) return null;

  const loadout = parseOptionalStartingLoadout(raw.startingLoadout);
  if (!loadout.ok) return null;

  const msg: Extract<ClientMessage, { type: "JOIN_ROOM" }> = {
    type: "JOIN_ROOM",
    roomCode,
    playerName,
    species,
  };
  if (color.value !== undefined) {
    msg.color = color.value;
  }
  if (bonus.value !== undefined) {
    msg.bonusGadget = bonus.value;
  }
  if (loadout.value !== undefined) {
    msg.startingLoadout = loadout.value;
  }
  return msg;
}

function parseReconnectRoom(
  raw: Record<string, unknown>,
): ClientMessage | null {
  const roomCode = parseRoomCode(raw.roomCode);
  const playerId = parseNonEmptyString(raw.playerId, 64);
  const reconnectToken = parseNonEmptyString(raw.reconnectToken, 128);
  if (!roomCode || !playerId || !reconnectToken) return null;

  return {
    type: "RECONNECT_ROOM",
    roomCode,
    playerId,
    reconnectToken,
  };
}

function parseLobbyConfig(raw: Record<string, unknown>): ClientMessage | null {
  const msg: LobbyConfigMessage = {
    type: "LOBBY_CONFIG",
  };

  if (raw.theme !== undefined) {
    const theme = parseThemeId(raw.theme);
    if (!theme) return null;
    msg.theme = theme;
  }
  if (raw.mode !== undefined) {
    const mode = parseGameMode(raw.mode);
    if (!mode) return null;
    msg.mode = mode;
  }
  if (raw.botCount !== undefined) {
    const botCount = parseBotCount(raw.botCount);
    if (botCount === null) return null;
    msg.botCount = botCount;
  }
  if (raw.botDifficulty !== undefined) {
    const botDifficulty = parseBotDifficulty(raw.botDifficulty);
    if (!botDifficulty) return null;
    msg.botDifficulty = botDifficulty;
  }
  if (raw.isPublic !== undefined) {
    if (typeof raw.isPublic !== "boolean") return null;
    msg.isPublic = raw.isPublic;
  }
  if (raw.mapScale !== undefined) {
    const mapScale = parseMapScaleChoice(raw.mapScale);
    if (!mapScale) return null;
    msg.mapScale = mapScale;
  }
  if (raw.maxRounds !== undefined) {
    const maxRounds = parseRoundCountChoice(raw.maxRounds);
    if (maxRounds === null) return null;
    msg.maxRounds = maxRounds;
  }
  if (raw.species !== undefined) {
    const species = parseSpeciesId(raw.species);
    if (!species) return null;
    msg.species = species;
  }
  if (raw.team !== undefined) {
    const team = parseTeamId(raw.team);
    if (!team) return null;
    msg.team = team;
  }
  const color = parseOptionalHexColor(raw.color);
  if (!color.ok) return null;
  if (color.value !== undefined) {
    msg.color = color.value;
  }
  const bonus = parseOptionalBonusGadget(raw.bonusGadget);
  if (!bonus.ok) return null;
  if (bonus.value !== undefined) {
    msg.bonusGadget = bonus.value;
  }
  const loadout = parseOptionalStartingLoadout(raw.startingLoadout);
  if (!loadout.ok) return null;
  if (loadout.value !== undefined) {
    msg.startingLoadout = loadout.value;
  }
  return msg;
}

function parseMoveState(raw: Record<string, unknown>): ClientMessage | null {
  const position = parseVec3(raw.position);
  const velocity = parseVec3(raw.velocity);
  if (
    !position ||
    !velocity ||
    !isBoundedFiniteNumber(raw.yaw) ||
    Math.abs(raw.yaw) > Math.PI * 2
  ) {
    return null;
  }
  const msg: Extract<ClientMessage, { type: "MOVE_STATE" }> = {
    type: "MOVE_STATE",
    position,
    velocity,
    yaw: raw.yaw,
  };
  if (raw.pitch !== undefined) {
    if (
      !isBoundedFiniteNumber(raw.pitch) ||
      Math.abs(raw.pitch) > Math.PI * 0.5
    ) {
      return null;
    }
    msg.pitch = raw.pitch;
  }
  return msg;
}

function parseUtilityAction(
  raw: Record<string, unknown>,
): ClientMessage | null {
  const isSkyBomber = raw.gadgetId === "sky_bomber_drop";
  const parsedGadget = isSkyBomber ? null : parseGadgetId(raw.gadgetId);
  if (
    !isSkyBomber &&
    (!parsedGadget ||
      GADGET_CATALOG[parsedGadget].turnEnding ||
      GADGET_CATALOG[parsedGadget].isOverdrive)
  ) {
    return null;
  }
  const gadgetId: GadgetId | "sky_bomber_drop" = isSkyBomber
    ? "sky_bomber_drop"
    : (parsedGadget as GadgetId);

  const origin = parseVec3(raw.origin);
  const direction = parseVec3(raw.direction);
  if (!origin || !direction) return null;

  if (gadgetId !== "mend_brew" && gadgetId !== "sky_bomber_drop") {
    const dirLenSq =
      direction.x * direction.x +
      direction.y * direction.y +
      direction.z * direction.z;
    if (dirLenSq <= 1e-8) return null;
  }

  const msg: Extract<ClientMessage, { type: "UTILITY_ACTION" }> = {
    type: "UTILITY_ACTION",
    gadgetId,
    origin,
    direction,
  };
  if (raw.target !== undefined) {
    const target = parseVec3(raw.target);
    if (!target) return null;
    msg.target = target;
  }
  return msg;
}

function parseFireAction(raw: Record<string, unknown>): ClientMessage | null {
  const gadgetId = parseGadgetId(raw.gadgetId);
  const origin = parseVec3(raw.origin);
  const direction = parseVec3(raw.direction);
  if (!gadgetId || !GADGET_CATALOG[gadgetId].turnEnding || !origin || !direction) {
    return null;
  }

  const dirLenSq =
    direction.x * direction.x +
    direction.y * direction.y +
    direction.z * direction.z;
  if (dirLenSq <= 1e-8) return null;

  if (!isFiniteNumber(raw.power) || raw.power < 0 || raw.power > 1) {
    return null;
  }

  const msg: Extract<ClientMessage, { type: "FIRE_ACTION" }> = {
    type: "FIRE_ACTION",
    gadgetId,
    origin,
    direction,
    power: raw.power,
  };

  if (raw.targetPing !== undefined) {
    const targetPing = parseVec3(raw.targetPing);
    if (!targetPing) return null;
    msg.targetPing = targetPing;
  }
  if (raw.perfectLaunch !== undefined) {
    if (typeof raw.perfectLaunch !== "boolean") return null;
    msg.perfectLaunch = raw.perfectLaunch;
  }
  return msg;
}

function parseSpeciesSkill(raw: Record<string, unknown>): ClientMessage | null {
  const origin = parseVec3(raw.origin);
  const direction = parseVec3(raw.direction);
  if (!origin || !direction) return null;

  const dirLenSq =
    direction.x * direction.x +
    direction.y * direction.y +
    direction.z * direction.z;
  if (dirLenSq <= 1e-8) return null;

  const msg: Extract<ClientMessage, { type: "SPECIES_SKILL" }> = {
    type: "SPECIES_SKILL",
    origin,
    direction,
  };
  if (raw.power !== undefined) {
    if (!isFiniteNumber(raw.power) || raw.power < 0 || raw.power > 1) {
      return null;
    }
    msg.power = raw.power;
  }
  if (raw.target !== undefined) {
    const target = parseVec3(raw.target);
    if (!target) return null;
    msg.target = target;
  }
  return msg;
}

function parseBuyAbility(raw: Record<string, unknown>): ClientMessage | null {
  const gadgetId = parseStandardGadgetId(raw.gadgetId);
  if (!gadgetId) return null;

  const msg: Extract<ClientMessage, { type: "BUY_ABILITY" }> = {
    type: "BUY_ABILITY",
    gadgetId,
  };
  if (raw.replaceGadgetId !== undefined) {
    const replaceGadgetId = parseStandardGadgetId(raw.replaceGadgetId);
    if (!replaceGadgetId) return null;
    msg.replaceGadgetId = replaceGadgetId;
  }
  return msg;
}

function parsePickMutation(raw: Record<string, unknown>): ClientMessage | null {
  const mutationId = parseMutationId(raw.mutationId);
  if (!mutationId) return null;

  const msg: Extract<ClientMessage, { type: "PICK_MUTATION" }> = {
    type: "PICK_MUTATION",
    mutationId,
  };

  if (raw.replaceSlot !== undefined) {
    const replaceSlot = parseHardpointSlot(raw.replaceSlot);
    if (!replaceSlot) return null;
    msg.replaceSlot = replaceSlot;
  }
  return msg;
}

function parseQuickPlay(raw: Record<string, unknown>): ClientMessage | null {
  const playerName = parseNonEmptyString(raw.playerName, 24);
  const species = parseSpeciesId(raw.species);
  if (!playerName || !species) return null;

  const msg: Extract<ClientMessage, { type: "QUICK_PLAY" }> = {
    type: "QUICK_PLAY",
    playerName,
    species,
  };

  if (raw.mode !== undefined) {
    const mode = parseGameMode(raw.mode);
    if (!mode) return null;
    msg.mode = mode;
  }
  const color = parseOptionalHexColor(raw.color);
  if (!color.ok) return null;
  if (color.value !== undefined) {
    msg.color = color.value;
  }
  const bonus = parseOptionalBonusGadget(raw.bonusGadget);
  if (!bonus.ok) return null;
  if (bonus.value !== undefined) {
    msg.bonusGadget = bonus.value;
  }
  const loadout = parseOptionalStartingLoadout(raw.startingLoadout);
  if (!loadout.ok) return null;
  if (loadout.value !== undefined) {
    msg.startingLoadout = loadout.value;
  }
  return msg;
}

function parseJoinSpectator(
  raw: Record<string, unknown>,
): ClientMessage | null {
  const roomCode = parseRoomCode(raw.roomCode);
  const playerName = parseNonEmptyString(raw.playerName, 24);
  if (!roomCode || !playerName) return null;
  return {
    type: "JOIN_SPECTATOR",
    roomCode,
    playerName,
  };
}

function parseTeamPing(raw: Record<string, unknown>): ClientMessage | null {
  const position = parseVec3(raw.position);
  if (!position) return null;

  const msg: Extract<ClientMessage, { type: "TEAM_PING" }> = {
    type: "TEAM_PING",
    position,
  };
  if (raw.label !== undefined) {
    if (typeof raw.label !== "string" || hasControlChar(raw.label)) {
      return null;
    }
    const trimmed = raw.label.trim();
    if (trimmed.length > 24) {
      return null;
    }
    if (trimmed.length > 0) {
      msg.label = trimmed;
    }
  }
  return msg;
}

/**
 * Strictly validates an untrusted JSON-decoded payload into a typed ClientMessage.
 * Never throws on malformed or non-object inputs; returns `null` when invalid.
 */
export function parseClientMessage(raw: unknown): ClientMessage | null {
  if (!isRecord(raw) || typeof raw.type !== "string") {
    return null;
  }

  switch (raw.type) {
    case "CREATE_ROOM":
      return parseCreateRoom(raw);
    case "JOIN_ROOM":
      return parseJoinRoom(raw);
    case "RECONNECT_ROOM":
      return parseReconnectRoom(raw);
    case "LOBBY_CONFIG":
      return parseLobbyConfig(raw);
    case "START_MATCH":
      return { type: "START_MATCH" };
    case "MOVE_STATE":
      return parseMoveState(raw);
    case "UTILITY_ACTION":
      return parseUtilityAction(raw);
    case "FIRE_ACTION":
      return parseFireAction(raw);
    case "SPECIES_SKILL":
      return parseSpeciesSkill(raw);
    case "BUY_ABILITY":
      return parseBuyAbility(raw);
    case "RETREAT_BURROW": {
      const direction = parseVec3(raw.direction);
      if (!direction) return null;
      const dirLenSq =
        direction.x * direction.x +
        direction.y * direction.y +
        direction.z * direction.z;
      return dirLenSq > 1e-8 ? { type: "RETREAT_BURROW", direction } : null;
    }
    case "DRONE_NUDGE": {
      const windDelta = parseVec3(raw.windDelta);
      if (!windDelta) return null;
      const horizLenSq = windDelta.x * windDelta.x + windDelta.z * windDelta.z;
      return horizLenSq > 1e-8 ? { type: "DRONE_NUDGE", windDelta } : null;
    }
    case "PICK_MUTATION":
      return parsePickMutation(raw);
    case "REROLL_DRAFT":
      return { type: "REROLL_DRAFT" };
    case "LEAVE_ROOM":
      return { type: "LEAVE_ROOM" };
    case "CHARGE_START": {
      if (raw.gadgetId !== undefined) {
        const gadgetId = parseGadgetId(raw.gadgetId);
        if (!gadgetId) return null;
        return { type: "CHARGE_START", gadgetId };
      }
      return { type: "CHARGE_START" };
    }
    case "LIST_PUBLIC_ROOMS":
      return { type: "LIST_PUBLIC_ROOMS" };
    case "QUICK_PLAY":
      return parseQuickPlay(raw);
    case "JOIN_SPECTATOR":
      return parseJoinSpectator(raw);
    case "SET_READY":
      return typeof raw.ready === "boolean"
        ? { type: "SET_READY", ready: raw.ready }
        : null;
    case "KICK_PLAYER": {
      const targetPlayerId = parseNonEmptyString(raw.targetPlayerId, 64);
      return targetPlayerId
        ? { type: "KICK_PLAYER", targetPlayerId }
        : null;
    }
    case "TRANSFER_HOST": {
      const targetPlayerId = parseNonEmptyString(raw.targetPlayerId, 64);
      return targetPlayerId
        ? { type: "TRANSFER_HOST", targetPlayerId }
        : null;
    }
    case "SEND_EMOTE": {
      const emoteId = parseEmoteId(raw.emoteId);
      return emoteId ? { type: "SEND_EMOTE", emoteId } : null;
    }
    case "TEAM_PING":
      return parseTeamPing(raw);
    case "PING": {
      if (raw.clientTimeMs !== undefined) {
        if (!isFiniteNumber(raw.clientTimeMs) || raw.clientTimeMs < 0) {
          return null;
        }
        return { type: "PING", clientTimeMs: raw.clientTimeMs };
      }
      return { type: "PING" };
    }
    case "REMATCH_LOBBY":
      return { type: "REMATCH_LOBBY" };
    case "END_RETREAT":
      return { type: "END_RETREAT" };
    case "RETREAT_BRACE":
      return { type: "RETREAT_BRACE" };
    case "GAUNTLET_ADVANCE":
      return { type: "GAUNTLET_ADVANCE" };
    case "QUICK_MATCH": {
      const name = parseNonEmptyString(raw.name, 24);
      const species = parseSpeciesId(raw.species);
      if (!name || !species) return null;
      const msg: Extract<ClientMessage, { type: "QUICK_MATCH" }> = {
        type: "QUICK_MATCH",
        name,
        species,
      };
      if (raw.mode !== undefined) {
        const mode = parseGameMode(raw.mode);
        if (!mode) return null;
        msg.mode = mode;
      }
      return msg;
    }
    default:
      return null;
  }
}

const KNOWN_CLIENT_MESSAGE_TYPES = new Set<string>([
  "CREATE_ROOM",
  "JOIN_ROOM",
  "RECONNECT_ROOM",
  "LOBBY_CONFIG",
  "START_MATCH",
  "MOVE_STATE",
  "UTILITY_ACTION",
  "FIRE_ACTION",
  "SPECIES_SKILL",
  "BUY_ABILITY",
  "RETREAT_BURROW",
  "DRONE_NUDGE",
  "PICK_MUTATION",
  "REROLL_DRAFT",
  "LEAVE_ROOM",
  "CHARGE_START",
  "LIST_PUBLIC_ROOMS",
  "QUICK_PLAY",
  "JOIN_SPECTATOR",
  "SET_READY",
  "KICK_PLAYER",
  "TRANSFER_HOST",
  "SEND_EMOTE",
  "TEAM_PING",
  "PING",
  "REMATCH_LOBBY",
  "END_RETREAT",
  "RETREAT_BRACE",
  "GAUNTLET_ADVANCE",
  "QUICK_MATCH",
]);

/**
 * Produce a safe, concise diagnostic reason when `parseClientMessage` rejects a raw payload.
 */
export function describeClientMessageFailure(raw: unknown): string {
  if (!isRecord(raw)) {
    return "payload must be a JSON object";
  }
  if (typeof raw.type !== "string" || raw.type.trim().length === 0) {
    return "missing message type";
  }
  const safeType = raw.type.slice(0, 40).replace(/[^\w-]/g, "") || "unknown";
  if (!KNOWN_CLIENT_MESSAGE_TYPES.has(raw.type)) {
    return `unsupported message type "${safeType}"`;
  }
  return `invalid "${safeType}" payload`;
}

function isValidPublicRoomSummary(value: unknown): value is PublicRoomSummary {
  if (!isRecord(value)) return false;
  return (
    typeof value.roomCode === "string" &&
    value.roomCode.length > 0 &&
    typeof value.hostName === "string" &&
    parseThemeId(value.theme) !== null &&
    parseGameMode(value.mode) !== null &&
    parseMapScaleChoice(value.mapScale) !== null &&
    (value.maxRounds === undefined ||
      parseRoundCountChoice(value.maxRounds) !== null) &&
    parseBotDifficulty(value.botDifficulty) !== null &&
    isFiniteNumber(value.humanCount) &&
    Number.isInteger(value.humanCount) &&
    value.humanCount >= 0 &&
    isFiniteNumber(value.maxPlayers) &&
    Number.isInteger(value.maxPlayers) &&
    value.maxPlayers >= 1 &&
    typeof value.started === "boolean" &&
    isFiniteNumber(value.spectatorCount) &&
    Number.isInteger(value.spectatorCount) &&
    value.spectatorCount >= 0 &&
    isFiniteNumber(value.createdAtMs)
  );
}

function isValidLobbyState(value: unknown): value is LobbyState {
  if (!isRecord(value)) return false;
  if (
    typeof value.roomCode !== "string" ||
    value.roomCode.length === 0 ||
    typeof value.hostId !== "string" ||
    value.hostId.length === 0 ||
    parseThemeId(value.theme) === null ||
    parseGameMode(value.mode) === null ||
    !isFiniteNumber(value.botCount) ||
    !Number.isInteger(value.botCount) ||
    value.botCount < 0 ||
    (value.botDifficulty !== undefined &&
      parseBotDifficulty(value.botDifficulty) === null) ||
    (value.maxRounds !== undefined &&
      parseRoundCountChoice(value.maxRounds) === null) ||
    (value.isPublic !== undefined && typeof value.isPublic !== "boolean") ||
    (value.spectatorCount !== undefined &&
      (!isFiniteNumber(value.spectatorCount) ||
        !Number.isInteger(value.spectatorCount) ||
        value.spectatorCount < 0)) ||
    typeof value.started !== "boolean" ||
    !Array.isArray(value.players)
  ) {
    return false;
  }
  for (const p of value.players) {
    if (
      !isRecord(p) ||
      typeof p.id !== "string" ||
      p.id.length === 0 ||
      typeof p.name !== "string" ||
      parseSpeciesId(p.species) === null ||
      parseTeamId(p.team) === null ||
      typeof p.isBot !== "boolean" ||
      typeof p.connected !== "boolean" ||
      (p.ready !== undefined && typeof p.ready !== "boolean")
    ) {
      return false;
    }
  }
  return true;
}

function isValidMatchState(value: unknown): value is MatchState {
  if (!isRecord(value)) return false;
  if (
    typeof value.matchId !== "string" ||
    typeof value.roomCode !== "string" ||
    !isFiniteNumber(value.seed) ||
    parseThemeId(value.theme) === null ||
    parseGameMode(value.mode) === null ||
    typeof value.mapScale !== "string" ||
    !MAP_SCALE_SET.has(value.mapScale) ||
    typeof value.phase !== "string" ||
    !TURN_PHASE_SET.has(value.phase) ||
    !isFiniteNumber(value.round) ||
    !isFiniteNumber(value.maxRounds) ||
    !isFiniteNumber(value.turnNumber) ||
    !isFiniteNumber(value.waterLevel) ||
    parseVec3(value.wind) === null ||
    !Array.isArray(value.critters) ||
    !Array.isArray(value.evoPods) ||
    !Array.isArray(value.pendingDrafts) ||
    !Array.isArray(value.carveLog) ||
    !isRecord(value.scores) ||
    !isRecord(value.teamScores) ||
    !Array.isArray(value.roundWinners)
  ) {
    return false;
  }
  for (const c of value.critters) {
    if (
      !isRecord(c) ||
      typeof c.id !== "string" ||
      typeof c.name !== "string" ||
      parseSpeciesId(c.species) === null ||
      parseVec3(c.position) === null ||
      !isFiniteNumber(c.hp) ||
      !isFiniteNumber(c.maxHp) ||
      typeof c.alive !== "boolean"
    ) {
      return false;
    }
  }
  return true;
}

function isValidEngineEvent(value: unknown): value is EngineEvent {
  if (!isRecord(value) || typeof value.type !== "string") {
    return false;
  }
  if (!ENGINE_EVENT_TYPE_SET.has(value.type)) {
    return false;
  }
  switch (value.type) {
    case "PHASE_CHANGED":
      return (
        typeof value.phase === "string" &&
        TURN_PHASE_SET.has(value.phase) &&
        (value.activePlayerId === null || typeof value.activePlayerId === "string")
      );
    case "SHOT_RESOLVED":
      return (
        typeof value.shooterId === "string" &&
        parseGadgetId(value.gadgetId) !== null &&
        isRecord(value.simulation) &&
        Array.isArray(value.simulation.path) &&
        Array.isArray(value.simulation.impacts) &&
        Array.isArray(value.simulation.carveOps) &&
        Array.isArray(value.simulation.hits) &&
        isFiniteNumber(value.simulation.durationSec)
      );
    case "SPECIES_SKILL_USED":
      return (
        typeof value.playerId === "string" &&
        typeof value.skillId === "string" &&
        parseVec3(value.origin) !== null
      );
    case "TERRAIN_CARVED":
      return (
        isRecord(value.op) &&
        parseVec3(value.op.center) !== null &&
        isFiniteNumber(value.op.radius) &&
        Array.isArray(value.dirtyChunks)
      );
    case "HAZARD_TRIGGERED":
      return (
        typeof value.hazardId === "string" &&
        typeof value.hazardType === "string" &&
        parseVec3(value.position) !== null &&
        Array.isArray(value.affectedCritterIds)
      );
    case "EVO_POD_SPAWNED":
      return (
        isRecord(value.pod) &&
        typeof value.pod.id === "string" &&
        parseVec3(value.pod.position) !== null
      );
    case "EVO_POD_COLLECTED":
      return (
        typeof value.playerId === "string" &&
        typeof value.podId === "string"
      );
    case "MUTATION_EQUIPPED":
      return (
        typeof value.playerId === "string" &&
        parseHardpointSlot(value.slot) !== null &&
        parseMutationId(value.mutationId) !== null
      );
    case "COINS_EARNED":
      return (
        typeof value.playerId === "string" &&
        isFiniteNumber(value.amount) &&
        isFiniteNumber(value.newBalance)
      );
    case "ABILITY_PURCHASED":
      return (
        typeof value.playerId === "string" &&
        parseGadgetId(value.gadgetId) !== null &&
        isFiniteNumber(value.cost) &&
        isFiniteNumber(value.newBalance)
      );
    case "ABILITY_HEALED":
      return (
        typeof value.playerId === "string" &&
        isFiniteNumber(value.amount) &&
        isFiniteNumber(value.newHp)
      );
    case "OVERDRIVE_GRANTED":
      return (
        isFiniteNumber(value.round) &&
        parseGadgetId(value.gadgetId) !== null
      );
    case "WATER_ROSE":
      return isFiniteNumber(value.waterLevel);
    case "WATER_RESCUED":
      return (
        typeof value.playerId === "string" &&
        parseVec3(value.position) !== null &&
        isFiniteNumber(value.damage)
      );
    case "FINAL_FLOOD_STARTED":
      return (
        isFiniteNumber(value.targetWaterLevel) &&
        isFiniteNumber(value.durationSec)
      );
    case "CRITTER_ENGULFED":
      return (
        typeof value.playerId === "string" &&
        parseVec3(value.position) !== null &&
        isFiniteNumber(value.waterLevel)
      );
    case "VINE_GRAPPLED":
      return (
        typeof value.playerId === "string" &&
        parseVec3(value.from) !== null &&
        parseVec3(value.to) !== null
      );
    case "WIND_NUDGED":
      return typeof value.playerId === "string" && parseVec3(value.wind) !== null;
    case "CRITTER_BRACED":
      return typeof value.playerId === "string" && parseVec3(value.position) !== null;
    case "BRIDGE_COLLAPSED":
      return (
        typeof value.bridgeId === "string" &&
        parseVec3(value.position) !== null &&
        Array.isArray(value.droppedCritterIds)
      );
    case "WATCHTOWER_COLLAPSED":
      return (
        typeof value.watchtowerId === "string" &&
        parseVec3(value.position) !== null &&
        Array.isArray(value.droppedCritterIds)
      );
    case "BOSS_TELEGRAPH_UPDATED":
      return (
        typeof value.bossId === "string" &&
        isFiniteNumber(value.phase) &&
        Array.isArray(value.telegraphs)
      );
    case "BOSS_STRIKE_RESOLVED":
      return (
        typeof value.bossId === "string" &&
        isFiniteNumber(value.phase) &&
        Array.isArray(value.strikes)
      );
    case "BOSS_PHASE_CHANGED":
      return (
        typeof value.bossId === "string" &&
        isFiniteNumber(value.phase) &&
        isFiniteNumber(value.hp) &&
        isFiniteNumber(value.maxHp)
      );
    case "BOSS_TURRET_BROKEN":
      return (
        typeof value.bossId === "string" &&
        (value.turret === "left" || value.turret === "right") &&
        typeof value.bothBroken === "boolean" &&
        isFiniteNumber(value.bonusDamage)
      );
    case "BOSS_DEFEATED":
      return typeof value.bossId === "string" && parseVec3(value.position) !== null;
    case "GAUNTLET_STAGE_CLEARED":
      return (
        isFiniteNumber(value.stageIndex) &&
        isFiniteNumber(value.maxStages) &&
        typeof value.stageTitle === "string" &&
        typeof value.runComplete === "boolean"
      );
    case "ROUND_ENDED":
      return isFiniteNumber(value.round) && typeof value.winnerLabel === "string";
    case "MATCH_ENDED":
      return typeof value.winnerLabel === "string";
    default:
      return false;
  }
}

/**
 * Strictly validates an untrusted JSON-decoded payload into a typed ServerMessage.
 * Returns null on malformed, truncated, or unknown payloads rather than throwing.
 */
export function parseServerMessage(raw: unknown): ServerMessage | null {
  if (!isRecord(raw) || typeof raw.type !== "string") {
    return null;
  }
  switch (raw.type) {
    case "ROOM_JOINED": {
      if (
        typeof raw.roomCode !== "string" ||
        raw.roomCode.length === 0 ||
        typeof raw.playerId !== "string" ||
        raw.playerId.length === 0 ||
        typeof raw.reconnectToken !== "string" ||
        raw.reconnectToken.length === 0 ||
        typeof raw.hostId !== "string" ||
        raw.hostId.length === 0 ||
        !isValidLobbyState(raw.lobby)
      ) {
        return null;
      }
      return {
        type: "ROOM_JOINED",
        roomCode: raw.roomCode,
        playerId: raw.playerId,
        reconnectToken: raw.reconnectToken,
        hostId: raw.hostId,
        lobby: raw.lobby,
      };
    }
    case "LOBBY_UPDATED": {
      if (!isValidLobbyState(raw.lobby)) {
        return null;
      }
      return {
        type: "LOBBY_UPDATED",
        lobby: raw.lobby,
      };
    }
    case "HOST_TRANSFERRED": {
      if (
        typeof raw.newHostId !== "string" ||
        raw.newHostId.length === 0 ||
        typeof raw.newHostName !== "string" ||
        !isValidLobbyState(raw.lobby)
      ) {
        return null;
      }
      return {
        type: "HOST_TRANSFERRED",
        newHostId: raw.newHostId,
        newHostName: raw.newHostName,
        lobby: raw.lobby,
      };
    }
    case "STATE_SNAPSHOT": {
      if (!isValidMatchState(raw.state)) {
        return null;
      }
      if (
        raw.serverTimeMs !== undefined &&
        (!isFiniteNumber(raw.serverTimeMs) || raw.serverTimeMs < 0)
      ) {
        return null;
      }
      return {
        type: "STATE_SNAPSHOT",
        state: raw.state,
        ...(raw.serverTimeMs !== undefined
          ? { serverTimeMs: raw.serverTimeMs }
          : {}),
      };
    }
    case "ENGINE_EVENTS": {
      if (
        !Array.isArray(raw.events) ||
        !raw.events.every((e) => isValidEngineEvent(e))
      ) {
        return null;
      }
      return {
        type: "ENGINE_EVENTS",
        events: raw.events,
      };
    }
    case "PUBLIC_ROOMS": {
      if (
        !Array.isArray(raw.rooms) ||
        !raw.rooms.every((r) => isValidPublicRoomSummary(r))
      ) {
        return null;
      }
      return {
        type: "PUBLIC_ROOMS",
        rooms: raw.rooms,
      };
    }
    case "SPECTATOR_JOINED": {
      if (
        typeof raw.roomCode !== "string" ||
        raw.roomCode.length === 0 ||
        typeof raw.spectatorId !== "string" ||
        raw.spectatorId.length === 0 ||
        typeof raw.hostId !== "string" ||
        raw.hostId.length === 0 ||
        !isValidLobbyState(raw.lobby)
      ) {
        return null;
      }
      if (raw.state !== undefined && !isValidMatchState(raw.state)) {
        return null;
      }
      return {
        type: "SPECTATOR_JOINED",
        roomCode: raw.roomCode,
        spectatorId: raw.spectatorId,
        hostId: raw.hostId,
        lobby: raw.lobby,
        ...(raw.state !== undefined ? { state: raw.state } : {}),
      };
    }
    case "EMOTE_EVENT": {
      const emoteId = parseEmoteId(raw.emoteId);
      const team = parseTeamId(raw.team);
      if (
        typeof raw.playerId !== "string" ||
        raw.playerId.length === 0 ||
        typeof raw.playerName !== "string" ||
        !team ||
        !emoteId ||
        !isFiniteNumber(raw.timestampMs)
      ) {
        return null;
      }
      return {
        type: "EMOTE_EVENT",
        playerId: raw.playerId,
        playerName: raw.playerName,
        team,
        emoteId,
        timestampMs: raw.timestampMs,
      };
    }
    case "TEAM_PING_EVENT": {
      const team = parseTeamId(raw.team);
      const position = parseVec3(raw.position);
      if (
        typeof raw.playerId !== "string" ||
        raw.playerId.length === 0 ||
        typeof raw.playerName !== "string" ||
        !team ||
        !position ||
        typeof raw.label !== "string" ||
        !isFiniteNumber(raw.timestampMs)
      ) {
        return null;
      }
      return {
        type: "TEAM_PING_EVENT",
        playerId: raw.playerId,
        playerName: raw.playerName,
        team,
        position,
        label: raw.label,
        timestampMs: raw.timestampMs,
      };
    }
    case "PONG": {
      if (!isFiniteNumber(raw.serverTimeMs) || raw.serverTimeMs < 0) {
        return null;
      }
      if (
        raw.clientTimeMs !== undefined &&
        (!isFiniteNumber(raw.clientTimeMs) || raw.clientTimeMs < 0)
      ) {
        return null;
      }
      return {
        type: "PONG",
        serverTimeMs: raw.serverTimeMs,
        ...(raw.clientTimeMs !== undefined
          ? { clientTimeMs: raw.clientTimeMs }
          : {}),
      };
    }
    case "ERROR": {
      if (typeof raw.code !== "string" || typeof raw.message !== "string") {
        return null;
      }
      return {
        type: "ERROR",
        code: raw.code,
        message: raw.message,
      };
    }
    default:
      return null;
  }
}
