import { OVERDRIVE_TRIGGER_CYCLE, clamp } from "@critter/shared";
import type {
  CritterState,
  LightingMoodId,
  MatchState,
  ThemeId,
  WeatherModeId,
} from "@critter/shared";
import type { CameraMode } from "../game/cameraRig.js";
import type { BossPhase, MusicGameplayContext, MusicMood } from "./musicTypes.js";

/** Inputs sampled from client runtime state to derive adaptive music telemetry. */
export interface MusicContextInput {
  readonly inMatch: boolean;
  readonly matchState: MatchState | null;
  readonly lobbyTheme: ThemeId;
  readonly localPlayerId: string | null;
  readonly armoryOpen: boolean;
  readonly isCharging: boolean;
  readonly chargePower: number;
  readonly isShotFlight: boolean;
  readonly cameraMode: CameraMode;
  readonly overdriveActive?: boolean;
  readonly bossPhase?: BossPhase;
  readonly isGauntlet?: boolean;
  readonly subterraneanEnclosed?: number;
  readonly weatherMode?: WeatherModeId;
  readonly lightingMood?: LightingMoodId | null;
}

/** Alias for {@link MusicContextInput} used by external callers. */
export type MusicGameplayInput = MusicContextInput;

interface OptionalBossMatchFields {
  readonly bossPhase?: number;
  readonly boss?: { readonly phase?: number; readonly alive?: boolean } | null;
  readonly isGauntlet?: boolean;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function normalizeBossPhase(raw: unknown): BossPhase | undefined {
  if (raw === 1 || raw === 2 || raw === 3) {
    return raw;
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const rounded = Math.round(raw);
    if (rounded === 1 || rounded === 2 || rounded === 3) {
      return rounded;
    }
  }
  return undefined;
}

/**
 * Pure gameplay-to-soundtrack telemetry mapper for Critter Siege.
 * Derives mood (including Boss Phase 1/2/3 & Gauntlet escalation), Duel-safe
 * 1v1 showdown state, flood progression, and per-frame micro-moment signals
 * without touching WebAudio or Three.js.
 */
export function deriveMusicGameplayContext(
  input: MusicContextInput,
): MusicGameplayContext {
  const state = input.matchState;
  if (!input.inMatch || !state) {
    return {
      mood: "lobby",
      theme: input.lobbyTheme,
      round: 1,
      maxRounds: 5,
      isMyTurn: true,
      isCharging: false,
      chargePower: 0,
      isShotFlight: false,
      isDroneView: false,
      hpRatio: 1,
      windSpeed: 2.6,
      waterLevel: 1.8,
      floodIntensity: 0,
      isShowdown: false,
      ...(input.weatherMode !== undefined ? { weatherMode: input.weatherMode } : {}),
      ...(input.lightingMood !== undefined ? { lightingMood: input.lightingMood } : {}),
    };
  }

  let localCritter: CritterState | null = null;
  let aliveCount = 0;
  let teamAAlive = 0;
  let teamBAlive = 0;

  for (let i = 0; i < state.critters.length; i++) {
    const critter = state.critters[i];
    if (!critter) {
      continue;
    }
    if (input.localPlayerId !== null && critter.id === input.localPlayerId) {
      localCritter = critter;
    }
    if (critter.alive) {
      aliveCount++;
      if (critter.team === "A") {
        teamAAlive++;
      } else if (critter.team === "B") {
        teamBAlive++;
      }
    }
  }

  const isMyTurn =
    input.localPlayerId !== null &&
    state.activePlayerId === input.localPlayerId &&
    Boolean(localCritter?.alive) &&
    (state.phase === "ACTIVE" || state.phase === "RETREAT");

  const hpRatio =
    localCritter !== null
      ? localCritter.alive
        ? clamp(
            finiteOr(localCritter.hp, 0) /
              Math.max(1, finiteOr(localCritter.maxHp, 100)),
            0,
            1,
          )
        : 0
      : 1;

  const windSpeed = Math.hypot(
    finiteOr(state.wind.x, 0),
    finiteOr(state.wind.z, 0),
  );
  const isDroneView = input.cameraMode === "spectator_drone";

  // Duel-safe showdown detection: 2-player Duel on Turn 1 stays in battle mood
  let isShowdown = false;
  if (state.mode === "2v2") {
    isShowdown =
      state.critters.length >= 4 && teamAAlive === 1 && teamBAlive === 1;
  } else {
    isShowdown = state.critters.length > 2 && aliveCount === 2;
  }

  const playerCount = Math.max(1, state.critters.length);
  const turnNumber = Math.max(1, Math.floor(finiteOr(state.turnNumber, 1)));
  const roundCycle = Math.max(
    1,
    Math.floor((turnNumber - 1) / playerCount) + 1,
  );

  const round = Math.max(1, Math.floor(finiteOr(state.round, 1)));
  const maxRounds = Math.max(1, Math.floor(finiteOr(state.maxRounds, 5)));

  const overdriveActive =
    input.overdriveActive !== undefined
      ? Boolean(input.overdriveActive)
      : (state.overdriveGrantedRound !== undefined &&
          Number.isFinite(state.overdriveGrantedRound) &&
          state.overdriveGrantedRound >= round) ||
        roundCycle >= OVERDRIVE_TRIGGER_CYCLE;

  const extendedState = state as MatchState & OptionalBossMatchFields;
  const stateBossPhase =
    extendedState.boss && extendedState.boss.alive === false
      ? undefined
      : normalizeBossPhase(
          extendedState.boss?.phase ?? extendedState.bossPhase,
        );
  const bossPhase =
    input.bossPhase !== undefined
      ? normalizeBossPhase(input.bossPhase)
      : stateBossPhase;

  const isGauntlet =
    input.isGauntlet !== undefined
      ? Boolean(input.isGauntlet)
      : Boolean(extendedState.isGauntlet) ||
        Boolean(state.gauntlet) ||
        state.mode === "gauntlet";

  const subterraneanEnclosed =
    input.subterraneanEnclosed !== undefined &&
    Number.isFinite(input.subterraneanEnclosed)
      ? clamp(input.subterraneanEnclosed, 0, 1)
      : undefined;

  const waterLevel = finiteOr(state.waterLevel, 1.8);
  let floodIntensity = 0;
  if (state.phase === "FINAL_FLOOD") {
    const targetY =
      state.floodTargetWaterLevel !== null &&
      Number.isFinite(state.floodTargetWaterLevel)
        ? state.floodTargetWaterLevel
        : 16;
    const frac = clamp((waterLevel - 4.0) / Math.max(1, targetY - 4.0), 0, 1);
    floodIntensity = 0.5 + 0.5 * frac;
  } else if (overdriveActive || round >= 4) {
    const cycleRamp =
      roundCycle >= OVERDRIVE_TRIGGER_CYCLE
        ? clamp((roundCycle - OVERDRIVE_TRIGGER_CYCLE) / 5, 0, 1)
        : 0;
    const roundFloor = round >= maxRounds && round >= 4 ? 0.25 : 0.2;
    floodIntensity = clamp(
      roundFloor + (0.45 - roundFloor) * cycleRamp,
      0.2,
      0.45,
    );
  }

  let mood: MusicMood;
  if (state.phase === "MATCH_OVER") {
    const localWon =
      state.matchEndReason !== "flood_draw" &&
      (((state.mode === "2v2" || state.mode === "gauntlet") &&
        state.winnerTeam !== null &&
        localCritter?.team === state.winnerTeam) ||
        (state.mode === "ffa" &&
          localCritter !== null &&
          state.winnerId === localCritter.id));
    mood = localWon ? "victory" : "defeat";
  } else if (state.phase === "FINAL_FLOOD") {
    mood = "flood";
  } else if (
    input.armoryOpen ||
    state.phase === "ROUND_DRAFT" ||
    state.phase === "DRAFT_IF_READY"
  ) {
    mood = "shop";
  } else if (bossPhase !== undefined) {
    mood =
      bossPhase === 3 ? "boss_p3" : bossPhase === 2 ? "boss_p2" : "boss_p1";
  } else {
    const isLateRound =
      maxRounds <= 3
        ? round >= maxRounds
        : round >= Math.max(4, maxRounds - 1);
    const gauntletEscalated = isGauntlet && round >= 3;
    const urgent =
      overdriveActive ||
      gauntletEscalated ||
      (isMyTurn && state.phaseTimeRemainingSec <= 6) ||
      (Boolean(localCritter?.alive) && hpRatio < 0.35) ||
      isLateRound ||
      isShowdown;
    mood = urgent ? "intense" : "battle";
  }

  return {
    mood,
    theme: state.theme,
    round,
    maxRounds,
    isMyTurn,
    isCharging: Boolean(input.isCharging),
    chargePower: input.isCharging
      ? clamp(finiteOr(input.chargePower, 0), 0, 1)
      : 0,
    isShotFlight: Boolean(input.isShotFlight),
    isDroneView,
    hpRatio,
    windSpeed,
    waterLevel,
    floodIntensity,
    isShowdown,
    ...(overdriveActive ? { overdriveActive: true } : {}),
    ...(bossPhase !== undefined ? { bossPhase } : {}),
    ...(isGauntlet ? { isGauntlet: true } : {}),
    ...(subterraneanEnclosed !== undefined ? { subterraneanEnclosed } : {}),
    ...(input.weatherMode !== undefined ? { weatherMode: input.weatherMode } : {}),
    ...(input.lightingMood !== undefined ? { lightingMood: input.lightingMood } : {}),
  };
}

/**
 * Gate evolution stingers to the local player only so rival bot mutation picks
 * never spam stingers during rounds or end-of-round drafts.
 */
export function shouldPlayEvolutionStinger(
  eventPlayerId: string,
  localPlayerId: string | null,
): boolean {
  return localPlayerId !== null && eventPlayerId === localPlayerId;
}
