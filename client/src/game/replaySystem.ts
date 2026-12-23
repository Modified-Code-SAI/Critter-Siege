import {
  BOT_DIFFICULTIES,
  GADGET_CATALOG,
  MAX_LOADOUT_SLOTS,
  MatchEngine,
  SPECIES_CATALOG,
  THEME_IDS,
  clamp,
  parseClientMessage,
  type BotDifficulty,
  type ClientMessage,
  type CritterState,
  type EngineEvent,
  type GadgetId,
  type GameMode,
  type MapScaleChoice,
  type MatchConfig,
  type MatchPlayerSeed,
  type MatchState,
  type SpeciesId,
  type ThemeId,
} from "@critter/shared";

/** Maximum permitted encoded `#replay=` URL token length (64 KiB). */
export const MAX_REPLAY_TOKEN_LENGTH = 64 * 1024;

/** Maximum permitted recorded steps in a decoded replay payload. */
export const MAX_REPLAY_STEPS = 2000;

const VALID_THEME_SET = new Set<string>(THEME_IDS);
const VALID_BOT_DIFF_SET = new Set<string>(BOT_DIFFICULTIES);
const VALID_MAP_SCALE_SET = new Set<string>(["auto", "duel", "grand"]);
const REPLAYABLE_ACTION_TYPES = new Set<ClientMessage["type"]>([
  "MOVE_STATE",
  "FIRE_ACTION",
  "UTILITY_ACTION",
  "SPECIES_SKILL",
  "BUY_ABILITY",
  "RETREAT_BURROW",
  "RETREAT_BRACE",
  "END_RETREAT",
  "DRONE_NUDGE",
  "PICK_MUTATION",
  "REROLL_DRAFT",
  "GAUNTLET_ADVANCE",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function validateReplayPlayer(raw: unknown): MatchPlayerSeed | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== "string" ||
    raw.id.trim().length === 0 ||
    raw.id.length > 64
  ) {
    return null;
  }
  if (
    typeof raw.name !== "string" ||
    raw.name.trim().length === 0 ||
    raw.name.length > 32
  ) {
    return null;
  }
  if (
    typeof raw.species !== "string" ||
    !Object.prototype.hasOwnProperty.call(SPECIES_CATALOG, raw.species)
  ) {
    return null;
  }

  const player: MatchPlayerSeed = {
    id: raw.id,
    name: raw.name.trim(),
    species: raw.species as SpeciesId,
  };

  if (raw.team !== undefined) {
    if (
      raw.team !== null &&
      raw.team !== "A" &&
      raw.team !== "B" &&
      raw.team !== 0 &&
      raw.team !== 1
    ) {
      return null;
    }
    player.team = raw.team;
  }
  if (raw.color !== undefined) {
    if (typeof raw.color !== "string" || raw.color.length > 16) {
      return null;
    }
    player.color = raw.color;
  }
  if (raw.isBot !== undefined) {
    if (typeof raw.isBot !== "boolean") {
      return null;
    }
    player.isBot = raw.isBot;
  }
  if (raw.bonusGadget !== undefined) {
    if (
      raw.bonusGadget !== null &&
      (typeof raw.bonusGadget !== "string" ||
        !Object.prototype.hasOwnProperty.call(GADGET_CATALOG, raw.bonusGadget))
    ) {
      return null;
    }
    player.bonusGadget = raw.bonusGadget as GadgetId | null;
  }
  if (raw.startingLoadout !== undefined) {
    if (
      !Array.isArray(raw.startingLoadout) ||
      raw.startingLoadout.length > MAX_LOADOUT_SLOTS
    ) {
      return null;
    }
    const loadout: GadgetId[] = [];
    for (const gid of raw.startingLoadout) {
      if (
        typeof gid !== "string" ||
        !Object.prototype.hasOwnProperty.call(GADGET_CATALOG, gid)
      ) {
        return null;
      }
      loadout.push(gid as GadgetId);
    }
    player.startingLoadout = loadout;
  }
  return player;
}

function validateReplayMatchConfig(raw: unknown): MatchConfig | null {
  if (!isRecord(raw)) return null;
  if (!isFiniteNum(raw.seed)) return null;
  if (typeof raw.theme !== "string" || !VALID_THEME_SET.has(raw.theme)) {
    return null;
  }
  if (
    raw.mode !== "ffa" &&
    raw.mode !== "2v2" &&
    raw.mode !== "gauntlet"
  ) {
    return null;
  }
  if (
    !Array.isArray(raw.players) ||
    raw.players.length < (raw.mode === "gauntlet" ? 1 : 2) ||
    raw.players.length > 4
  ) {
    return null;
  }

  const players: MatchPlayerSeed[] = [];
  for (const rawPlayer of raw.players) {
    const validated = validateReplayPlayer(rawPlayer);
    if (!validated) return null;
    players.push(validated);
  }

  const config: MatchConfig = {
    seed: raw.seed,
    theme: raw.theme as ThemeId,
    mode: raw.mode,
    players,
  };

  if (raw.roomCode !== undefined) {
    if (
      typeof raw.roomCode !== "string" ||
      raw.roomCode.length === 0 ||
      raw.roomCode.length > 16
    ) {
      return null;
    }
    config.roomCode = raw.roomCode;
  }
  if (raw.matchId !== undefined) {
    if (
      typeof raw.matchId !== "string" ||
      raw.matchId.length === 0 ||
      raw.matchId.length > 128
    ) {
      return null;
    }
    config.matchId = raw.matchId;
  }
  if (raw.mapScale !== undefined) {
    if (
      typeof raw.mapScale !== "string" ||
      !VALID_MAP_SCALE_SET.has(raw.mapScale)
    ) {
      return null;
    }
    config.mapScale = raw.mapScale as MapScaleChoice;
  }
  if (raw.botDifficulty !== undefined) {
    if (
      typeof raw.botDifficulty !== "string" ||
      !VALID_BOT_DIFF_SET.has(raw.botDifficulty)
    ) {
      return null;
    }
    config.botDifficulty = raw.botDifficulty as BotDifficulty;
  }
  if (raw.maxRounds !== undefined) {
    if (
      !isFiniteNum(raw.maxRounds) ||
      !Number.isInteger(raw.maxRounds) ||
      raw.maxRounds < 1 ||
      raw.maxRounds > 10
    ) {
      return null;
    }
    config.maxRounds = raw.maxRounds;
  }
  if (raw.roundCount !== undefined) {
    if (
      !isFiniteNum(raw.roundCount) ||
      !Number.isInteger(raw.roundCount) ||
      raw.roundCount < 1 ||
      raw.roundCount > 10
    ) {
      return null;
    }
    config.roundCount = raw.roundCount;
  }
  if (raw.startingCoins !== undefined) {
    if (
      !isFiniteNum(raw.startingCoins) ||
      raw.startingCoins < 0 ||
      raw.startingCoins > 2000
    ) {
      return null;
    }
    config.startingCoins = raw.startingCoins;
  }
  if (raw.floodDurationSec !== undefined) {
    if (
      !isFiniteNum(raw.floodDurationSec) ||
      raw.floodDurationSec < 0.5 ||
      raw.floodDurationSec > 120
    ) {
      return null;
    }
    config.floodDurationSec = raw.floodDurationSec;
  }
  if (raw.turnDurationMs !== undefined) {
    if (
      !isFiniteNum(raw.turnDurationMs) ||
      raw.turnDurationMs < 1000 ||
      raw.turnDurationMs > 120000
    ) {
      return null;
    }
    config.turnDurationMs = raw.turnDurationMs;
  }
  if (raw.retreatDurationMs !== undefined) {
    if (
      !isFiniteNum(raw.retreatDurationMs) ||
      raw.retreatDurationMs < 500 ||
      raw.retreatDurationMs > 30000
    ) {
      return null;
    }
    config.retreatDurationMs = raw.retreatDurationMs;
  }

  return config;
}

export interface RecordedTurnStep {
  turnNumber: number;
  round: number;
  actorId: string | null;
  action: ClientMessage;
}

export interface CompactMatchReplay {
  v: 1;
  createdAtIso: string;
  config: MatchConfig;
  steps: RecordedTurnStep[];
}

export interface ShotHitKoCandidate {
  critterId: string;
  knockedOut?: boolean;
}

function toBase64Url(utf8Json: string): string {
  const bytes = new TextEncoder().encode(utf8Json);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromBase64Url(encoded: string): string {
  const padded =
    encoded.replace(/-/g, "+").replace(/_/g, "/") +
    "===".slice((encoded.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Records deterministic MatchConfig + ClientMessage streams (< 4 KB per full match)
 * for post-match playback, bug reproduction, and URL-shareable highlight clips.
 */
export class MatchReplayRecorder {
  private config: MatchConfig | null = null;
  private readonly steps: RecordedTurnStep[] = [];

  public startMatch(config: MatchConfig): void {
    this.config = structuredClone(config);
    this.steps.length = 0;
  }

  public recordAction(
    round: number,
    turnNumber: number,
    actorId: string | null,
    action: ClientMessage,
  ): void {
    if (!this.config) {
      return;
    }
    this.steps.push({
      round,
      turnNumber,
      actorId,
      action: structuredClone(action),
    });
  }

  public clear(): void {
    this.config = null;
    this.steps.length = 0;
  }

  public isRecording(): boolean {
    return this.config !== null;
  }

  public getStepCount(): number {
    return this.steps.length;
  }

  public exportReplay(): CompactMatchReplay | null {
    if (!this.config) {
      return null;
    }
    return {
      v: 1,
      createdAtIso: new Date().toISOString(),
      config: structuredClone(this.config),
      steps: structuredClone(this.steps),
    };
  }
}

/** Supported playback speed multipliers for ReplayPlaybackController. */
export type ReplayPlaybackSpeed = 1 | 2 | 4;

/** Progress snapshot reported by ReplayPlaybackController for HUD controls. */
export interface ReplayProgress {
  currentStep: number;
  totalSteps: number;
  playing: boolean;
  speed: ReplayPlaybackSpeed;
  finished: boolean;
}

/** Callbacks driven by ReplayPlaybackController to animate the live 3D scene and HUD. */
export interface ReplayPlaybackCallbacks {
  onStateSnapshot: (state: MatchState) => void;
  onEngineEvents: (events: EngineEvent[]) => void;
  onProgress?: (progress: ReplayProgress) => void;
  onFinished?: () => void;
  /** Optional gate (e.g. pause step timer while a 3D projectile flight animation is playing). */
  canAdvanceStep?: () => boolean;
}

/**
 * Deterministic match replay driver that instantiates a fresh shared `MatchEngine`
 * from `replay.config` and replays recorded `ClientMessage` steps at 1x/2x/4x speed
 * with play, pause, single-step, and restart controls.
 */
export class ReplayPlaybackController {
  private readonly replay: CompactMatchReplay;
  private readonly callbacks: ReplayPlaybackCallbacks;
  private readonly baseStepIntervalMs: number;

  private engine: MatchEngine;
  private currentStep = 0;
  private playing = false;
  private speed: ReplayPlaybackSpeed = 1;
  private finished: boolean;
  private emittedInitial = false;
  private lastExecutedActionType: ClientMessage["type"] | null = null;
  private stepTimer: ReturnType<typeof setTimeout> | null = null;

  public constructor(
    replay: CompactMatchReplay,
    callbacks: ReplayPlaybackCallbacks,
    baseStepIntervalMs = 1200,
  ) {
    this.replay = structuredClone(replay);
    this.callbacks = callbacks;
    this.baseStepIntervalMs = Math.max(50, Math.round(baseStepIntervalMs));
    this.engine = new MatchEngine(this.replay.config);
    this.finished = this.replay.steps.length === 0;
  }

  /** Return the current deterministic engine MatchState snapshot. */
  public getState(): MatchState {
    return this.engine.getSnapshot();
  }

  /** Return a cloned copy of the replay payload being played back. */
  public getReplay(): CompactMatchReplay {
    return structuredClone(this.replay);
  }

  /** Return current playback progress and transport state. */
  public getProgress(): ReplayProgress {
    return {
      currentStep: this.currentStep,
      totalSteps: this.replay.steps.length,
      playing: this.playing,
      speed: this.speed,
      finished: this.finished,
    };
  }

  /** Emit the initial frame snapshot once if not yet pushed to scene/HUD callbacks. */
  public emitInitialState(): void {
    if (this.emittedInitial) {
      return;
    }
    this.emittedInitial = true;
    this.callbacks.onStateSnapshot(this.engine.getSnapshot());
    this.emitProgress();
  }

  /** Start or resume timed replay playback. Restarts from step 0 if already finished. */
  public play(): void {
    if (this.replay.steps.length === 0) {
      this.emitInitialState();
      this.finished = true;
      this.playing = false;
      this.emitProgress();
      return;
    }
    if (this.finished) {
      this.playing = true;
      this.restart();
      return;
    }
    this.emitInitialState();
    if (this.playing) {
      return;
    }
    this.playing = true;
    this.emitProgress();
    this.scheduleNextTick();
  }

  /** Pause timed replay playback without losing current step position. */
  public pause(): void {
    if (!this.playing && this.stepTimer === null) {
      return;
    }
    this.playing = false;
    this.clearStepTimer();
    this.emitProgress();
  }

  /** Update playback speed multiplier (1x, 2x, or 4x) and reschedule timer if playing. */
  public setSpeed(speed: ReplayPlaybackSpeed): void {
    if (this.speed === speed) {
      return;
    }
    this.speed = speed;
    this.emitProgress();
    if (this.playing) {
      this.clearStepTimer();
      this.scheduleNextTick();
    }
  }

  /** Advance exactly one recorded replay step deterministically. Returns true if a step ran. */
  public stepNext(): boolean {
    this.emitInitialState();
    if (this.finished || this.currentStep >= this.replay.steps.length) {
      this.finished = true;
      this.playing = false;
      this.clearStepTimer();
      this.emitProgress();
      return false;
    }

    const step = this.replay.steps[this.currentStep];
    this.currentStep += 1;
    const collectedEvents: EngineEvent[] = [];

    if (step) {
      this.lastExecutedActionType = step.action.type;
      collectedEvents.push(...this.advancePhaseForAction(step));
      collectedEvents.push(...this.applyRecordedStep(step));
    }

    if (collectedEvents.length > 0) {
      this.callbacks.onEngineEvents(collectedEvents);
    }
    const snap = this.engine.getSnapshot();
    this.callbacks.onStateSnapshot(snap);

    if (
      this.currentStep >= this.replay.steps.length ||
      snap.phase === "MATCH_OVER"
    ) {
      this.finished = true;
      this.playing = false;
      this.clearStepTimer();
      this.emitProgress();
      this.callbacks.onFinished?.();
    } else {
      this.emitProgress();
    }
    return true;
  }

  /** Reset the replay back to step 0 with a fresh deterministic MatchEngine instance. */
  public restart(): void {
    const resumePlaying = this.playing;
    this.clearStepTimer();
    this.engine = new MatchEngine(this.replay.config);
    this.currentStep = 0;
    this.lastExecutedActionType = null;
    this.finished = this.replay.steps.length === 0;
    this.emittedInitial = true;
    this.playing = resumePlaying && !this.finished;
    this.callbacks.onStateSnapshot(this.engine.getSnapshot());
    this.emitProgress();
    if (this.playing) {
      this.scheduleNextTick();
    }
  }

  /** Clear timers cleanly when exiting replay mode. */
  public dispose(): void {
    this.playing = false;
    this.clearStepTimer();
  }

  /** Compute action-aware step cadence so synthetic pre-shot MOVE_STATE steps never insert dead pauses. */
  public computeNextDelayMs(): number {
    let mult = 1.0;
    switch (this.lastExecutedActionType) {
      case "MOVE_STATE":
        mult = 0.24;
        break;
      case "BUY_ABILITY":
      case "PICK_MUTATION":
      case "REROLL_DRAFT":
      case "DRONE_NUDGE":
        mult = 0.45;
        break;
      default:
        mult = 1.0;
        break;
    }
    return Math.max(40, Math.round((this.baseStepIntervalMs * mult) / this.speed));
  }

  private scheduleNextTick(overrideDelayMs?: number): void {
    this.clearStepTimer();
    if (!this.playing || this.finished) {
      return;
    }
    const delayMs =
      overrideDelayMs !== undefined ? overrideDelayMs : this.computeNextDelayMs();
    this.stepTimer = setTimeout(() => {
      this.stepTimer = null;
      if (!this.playing || this.finished) {
        return;
      }
      if (this.callbacks.canAdvanceStep && !this.callbacks.canAdvanceStep()) {
        this.scheduleNextTick(120);
        return;
      }
      this.stepNext();
      if (this.playing && !this.finished) {
        this.scheduleNextTick();
      }
    }, delayMs);
  }

  private clearStepTimer(): void {
    if (this.stepTimer !== null) {
      clearTimeout(this.stepTimer);
      this.stepTimer = null;
    }
  }

  private emitProgress(): void {
    this.callbacks.onProgress?.(this.getProgress());
  }

  private advancePhaseForAction(step: RecordedTurnStep): EngineEvent[] {
    const events: EngineEvent[] = [];
    const actionType = step.action.type;
    const isPhaseReady = (): boolean => {
      const phase = this.engine.getPhase();
      if (phase === "MATCH_OVER") {
        return true;
      }
      if (
        actionType === "RETREAT_BURROW" ||
        actionType === "RETREAT_BRACE" ||
        actionType === "END_RETREAT"
      ) {
        return phase === "RETREAT";
      }
      if (actionType === "GAUNTLET_ADVANCE") {
        const snap = this.engine.getSnapshot();
        return (
          snap.mode === "gauntlet" &&
          snap.pendingDrafts.length === 0 &&
          Boolean(snap.gauntlet && !snap.gauntlet.runComplete && snap.gauntlet.stageIndex < 4)
        );
      }
      if (actionType === "PICK_MUTATION" || actionType === "REROLL_DRAFT") {
        return phase === "DRAFT_IF_READY" || phase === "ROUND_DRAFT";
      }
      if (actionType === "BUY_ABILITY" || actionType === "DRONE_NUDGE") {
        return phase !== "RESOLVING" && phase !== "FINAL_FLOOD";
      }
      if (actionType === "MOVE_STATE") {
        if (phase !== "ACTIVE" && phase !== "RETREAT") {
          return false;
        }
        return (
          step.actorId === null || this.engine.getActivePlayerId() === step.actorId
        );
      }
      // FIRE_ACTION / UTILITY_ACTION
      if (phase !== "ACTIVE") {
        return false;
      }
      return (
        step.actorId === null || this.engine.getActivePlayerId() === step.actorId
      );
    };

    for (let i = 0; i < 180 && !isPhaseReady(); i++) {
      const tickEvents = this.engine.tick(0.25);
      if (tickEvents.length > 0) {
        events.push(...tickEvents);
      }
      if (this.engine.getPhase() === "MATCH_OVER") {
        break;
      }
    }
    return events;
  }

  private applyRecordedStep(step: RecordedTurnStep): EngineEvent[] {
    const actorId = step.actorId ?? this.engine.getActivePlayerId();
    if (!actorId) {
      return [];
    }
    const action = step.action;
    switch (action.type) {
      case "MOVE_STATE":
        return this.engine.applyMove(
          actorId,
          action.position,
          action.yaw,
          action.pitch ?? 0,
        );
      case "FIRE_ACTION":
        return this.engine.applyFire(actorId, {
          gadgetId: action.gadgetId,
          direction: action.direction,
          power: action.power,
          ...(action.targetPing ? { droneTarget: action.targetPing } : {}),
          ...(action.perfectLaunch ? { perfectLaunch: true } : {}),
        });
      case "UTILITY_ACTION":
        if (
          action.gadgetId !== "vine_grapple" &&
          action.gadgetId !== "mend_brew" &&
          action.gadgetId !== "sky_bomber_drop"
        ) {
          return [];
        }
        return this.engine.applyUtility(actorId, {
          gadgetId: action.gadgetId,
          direction: action.direction,
          ...(action.target ? { target: action.target } : {}),
        });
      case "SPECIES_SKILL":
        return this.engine.applySpeciesSkill(actorId, {
          direction: action.direction,
          ...(action.power !== undefined ? { power: action.power } : {}),
          ...(action.target ? { target: action.target } : {}),
        });
      case "BUY_ABILITY":
        return this.engine.applyBuyAbility(
          actorId,
          action.gadgetId,
          action.replaceGadgetId,
        );
      case "RETREAT_BURROW":
        return this.engine.applyRetreatBurrow(actorId, action.direction);
      case "RETREAT_BRACE":
        return this.engine.useRetreatBrace(actorId);
      case "END_RETREAT":
        return this.engine.applyEndRetreat(actorId);
      case "GAUNTLET_ADVANCE":
        return this.engine.advanceGauntletStage();
      case "DRONE_NUDGE":
        return this.engine.applyDroneNudge(actorId, action.windDelta);
      case "PICK_MUTATION":
        return this.engine.applyMutationPick(
          actorId,
          action.mutationId,
          action.replaceSlot,
        );
      case "REROLL_DRAFT":
        return this.engine.applyRerollDraft(actorId);
      default:
        return [];
    }
  }
}

export function encodeReplayToUrlHash(replay: CompactMatchReplay): string {
  return `#replay=${toBase64Url(JSON.stringify(replay))}`;
}

export function decodeReplayFromUrlHash(hash: string): CompactMatchReplay | null {
  const cleaned = hash.startsWith("#") ? hash.slice(1) : hash;
  const params = new URLSearchParams(cleaned);
  const token = params.get("replay");
  if (!token || token.length > MAX_REPLAY_TOKEN_LENGTH) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(fromBase64Url(token));
    if (!isRecord(parsed) || parsed.v !== 1) {
      return null;
    }
    if (
      typeof parsed.createdAtIso !== "string" ||
      parsed.createdAtIso.length > 64
    ) {
      return null;
    }
    const config = validateReplayMatchConfig(parsed.config);
    if (!config) {
      return null;
    }
    if (
      !Array.isArray(parsed.steps) ||
      parsed.steps.length > MAX_REPLAY_STEPS
    ) {
      return null;
    }

    const steps: RecordedTurnStep[] = [];
    for (const rawStep of parsed.steps) {
      if (!isRecord(rawStep)) {
        return null;
      }
      if (
        !isFiniteNum(rawStep.round) ||
        !Number.isInteger(rawStep.round) ||
        rawStep.round < 1
      ) {
        return null;
      }
      if (
        !isFiniteNum(rawStep.turnNumber) ||
        !Number.isInteger(rawStep.turnNumber) ||
        rawStep.turnNumber < 0
      ) {
        return null;
      }
      if (
        rawStep.actorId !== null &&
        (typeof rawStep.actorId !== "string" ||
          rawStep.actorId.length === 0 ||
          rawStep.actorId.length > 64)
      ) {
        return null;
      }
      const parsedAction = parseClientMessage(rawStep.action);
      if (!parsedAction || !REPLAYABLE_ACTION_TYPES.has(parsedAction.type)) {
        return null;
      }
      steps.push({
        round: rawStep.round,
        turnNumber: rawStep.turnNumber,
        actorId: rawStep.actorId,
        action: parsedAction,
      });
    }

    return {
      v: 1,
      createdAtIso: parsed.createdAtIso,
      config,
      steps,
    };
  } catch {
    return null;
  }
}

/**
 * Determines whether a resolved shot dealt a round-ending or match-ending rival KO
 * worthy of triggering Final-KO Chipcam broadcast slow-motion.
 */
export function isFinalKoShot(params: {
  shooterId: string;
  hits: readonly ShotHitKoCandidate[];
  critters: readonly (Pick<CritterState, "id" | "team" | "alive"> & {
    kills?: number;
  })[];
  mode: GameMode;
  hasBatchRoundOrMatchEnd: boolean;
}): boolean {
  const shooter = params.critters.find((c) => c.id === params.shooterId);
  const isRival = (c: Pick<CritterState, "id" | "team">): boolean => {
    if (c.id === params.shooterId) {
      return false;
    }
    if (params.mode === "2v2" && shooter?.team && c.team) {
      return c.team !== shooter.team;
    }
    return true;
  };

  const rivalKoIds = new Set<string>();
  for (const h of params.hits) {
    if (!h.knockedOut) {
      continue;
    }
    const target = params.critters.find((c) => c.id === h.critterId);
    const rival = target ? isRival(target) : h.critterId !== params.shooterId;
    if (rival) {
      rivalKoIds.add(h.critterId);
    }
  }

  if (rivalKoIds.size === 0) {
    return false;
  }

  if (params.hasBatchRoundOrMatchEnd) {
    return true;
  }

  const knockedOutSet = new Set(
    params.hits.filter((h) => h.knockedOut).map((h) => h.critterId),
  );
  const survivingRivals = params.critters.filter(
    (c) => isRival(c) && c.alive && !knockedOutSet.has(c.id),
  );
  return survivingRivals.length === 0;
}

/**
 * Time-dilation controller for "Chipcam" broadcast slow-motion on Final-KO shots
 * plus subtle impact micro-slowmo on regular KOs, barrel chains, and Overdrive blasts.
 */
export class ChipcamController {
  private remainingRealSec = 0;
  private totalRealSec = 0;
  private targetTimeScale = 0.34;

  private microRemainingRealSec = 0;
  private microTotalRealSec = 0;
  private microTargetTimeScale = 0.45;

  public triggerSlowMo(durationRealSec = 1.55, minTimeScale = 0.34): void {
    this.totalRealSec = Math.max(0.2, durationRealSec);
    this.remainingRealSec = this.totalRealSec;
    this.targetTimeScale = clamp(minTimeScale, 0.15, 1.0);
  }

  /**
   * Trigger a crisp impact micro-slowmo burst (regular KOs, barrel chains, Overdrives)
   * without triggering the full Final-KO Chipcam broadcast badge or pausing sandbox turns.
   */
  public triggerMicroSlowMo(durationRealSec = 0.45, minTimeScale = 0.45): void {
    const dur = Math.max(0.12, Math.min(0.85, durationRealSec));
    const scale = clamp(minTimeScale, 0.25, 0.9);
    if (this.microRemainingRealSec > 0) {
      this.microTotalRealSec = Math.max(this.microTotalRealSec, dur);
      this.microRemainingRealSec = Math.max(this.microRemainingRealSec, dur);
      this.microTargetTimeScale = Math.min(this.microTargetTimeScale, scale);
      return;
    }
    this.microTotalRealSec = dur;
    this.microRemainingRealSec = dur;
    this.microTargetTimeScale = scale;
  }

  public reset(): void {
    this.remainingRealSec = 0;
    this.totalRealSec = 0;
    this.microRemainingRealSec = 0;
    this.microTotalRealSec = 0;
  }

  /** True only while full broadcast Final-KO Chipcam slow-mo is active. */
  public isActive(): boolean {
    return this.remainingRealSec > 0;
  }

  /** True while subtle impact micro-slowmo is active. */
  public isMicroSlowMoActive(): boolean {
    return this.microRemainingRealSec > 0;
  }

  /** True while either broadcast Chipcam or impact micro-slowmo is active. */
  public isAnySlowMoActive(): boolean {
    return this.remainingRealSec > 0 || this.microRemainingRealSec > 0;
  }

  /** Return the current instantaneous time-dilation scale in [0.15..1.0]. */
  public getCurrentTimeScale(): number {
    if (this.remainingRealSec > 0 && this.totalRealSec > 0) {
      const progress = 1 - this.remainingRealSec / this.totalRealSec;
      return progress < 0.7
        ? this.targetTimeScale
        : this.targetTimeScale +
            (1 - this.targetTimeScale) * ((progress - 0.7) / 0.3);
    }
    if (this.microRemainingRealSec > 0 && this.microTotalRealSec > 0) {
      const progress = 1 - this.microRemainingRealSec / this.microTotalRealSec;
      // Ease swiftly back to 1.0 over the back half for snappy tactical recovery
      return progress < 0.45
        ? this.microTargetTimeScale
        : this.microTargetTimeScale +
            (1 - this.microTargetTimeScale) * ((progress - 0.45) / 0.55);
    }
    return 1.0;
  }

  public step(realDtSec: number): number {
    const safeDt = Number.isFinite(realDtSec) ? Math.max(0, realDtSec) : 0;
    if (this.remainingRealSec <= 0 && this.microRemainingRealSec <= 0) {
      return safeDt;
    }
    if (this.remainingRealSec > 0) {
      this.remainingRealSec = Math.max(0, this.remainingRealSec - safeDt);
      const progress = 1 - this.remainingRealSec / Math.max(1e-4, this.totalRealSec);
      const scale =
        progress < 0.7
          ? this.targetTimeScale
          : this.targetTimeScale +
            (1 - this.targetTimeScale) * ((progress - 0.7) / 0.3);
      if (this.microRemainingRealSec > 0) {
        this.microRemainingRealSec = Math.max(0, this.microRemainingRealSec - safeDt);
      }
      return safeDt * scale;
    }

    this.microRemainingRealSec = Math.max(0, this.microRemainingRealSec - safeDt);
    const progress =
      1 - this.microRemainingRealSec / Math.max(1e-4, this.microTotalRealSec);
    const scale =
      progress < 0.45
        ? this.microTargetTimeScale
        : this.microTargetTimeScale +
          (1 - this.microTargetTimeScale) * ((progress - 0.45) / 0.55);
    return safeDt * scale;
  }
}
