import {
  BOSS_COOP_MAX_HP,
  BOSS_NAME,
  BOSS_SOLO_MAX_HP,
  BOSS_TURRET_BREAK_STAGGER_DAMAGE,
  BOSS_TURRET_MAX_HP,
  DEFAULT_MAX_ROUNDS,
  DEFAULT_STARTING_COINS,
  ENEMY_ARCHETYPE_CATALOG,
  GADGET_CATALOG,
  GAUNTLET_MAX_STAGES,
  HARDPOINT_SLOTS,
  KO_SCENARIO_IDS,
  MAX_LOADOUT_SLOTS,
  MAX_MEND_BREW_PER_ROUND,
  MUTATION_CATALOG,
  MUTATION_IDS,
  OVERDRIVE_TRIGGER_CYCLE,
  PLAYER_COLOR_PALETTE,
  SPECIES_CATALOG,
  SPECIES_SKILL_CATALOG,
  UNIFORM_CRITTER_MAX_HP,
  computeApexSynergy,
  computeCritterStats,
  computeGrappleReach,
  computeMaxMoveDistance as computeSharedMaxMoveDistance,
  computeRetreatMoveDistance as computeSharedRetreatMoveDistance,
  createRoundLoadoutCharges,
  getBiomeMapSpec,
  getGauntletStageSpec,
  getOverdriveGadgetForRound,
  validateAndBuildStartingLoadout,
} from "./catalog.js";
import * as Hazards from "./hazards.js";
import { clamp, isFiniteVec3 } from "./math.js";
import {
  BOSS_BODY_CENTER_Y,
  BOSS_BODY_RADIUS,
  CRITTER_HEIGHT_CENTER,
  DIRECT_HIT_RADIUS_M,
  FALL_DAMAGE_THRESHOLD_M,
  GRAND_CARVE_MULTIPLIER,
  GRAVITY,
  applyBraceDamageMitigation,
  applyImpactsToBoss,
  computeFallDamage,
  findRayGrapplePod,
  getBossTurretPositions,
  getBraceKnockbackMultiplier,
  safeNormalizeVec3,
  sampleBridgeSupport,
  sampleGrappleTarget,
  sampleWatchtowerSupport,
  settleCritterPosition,
  simulateShot,
  simulateSpeciesSkill,
  type ShotParams,
  type SpeciesSkillParams,
} from "./physics.js";
import {
  computeForgedGadgetDamageMult,
  getForgeBonusForTier,
} from "./progressionSystems.js";
import { createSeededRng } from "./rng.js";
import { SdfWorld } from "./sdf.js";
import type {
  BossHitSummary,
  BossPhase,
  BossState,
  BossStrikeTrajectory,
  BossTelegraphZone,
  CarveOp,
  CritterHitResult,
  CritterState,
  DestructibleBridgeState,
  DraftCardOption,
  EnemyArchetypeId,
  EngineEvent,
  EvoPodState,
  GadgetId,
  GameMode,
  GauntletRunState,
  HardpointSlot,
  HazardState,
  ImpactEvent,
  KoScenarioId,
  MapScale,
  MapScaleChoice,
  MatchCombatBonusProfile,
  MatchConfig,
  MatchEndReason,
  MatchPlayerSeed,
  MatchState,
  MutationId,
  PendingDraftState,
  ShotSimulationResult,
  SpeciesSkillId,
  StandardGadgetId,
  TeamId,
  ThemeId,
  TrickshotTag,
  TurnPhase,
  Vec3,
  WatchtowerAnchor,
} from "./types.js";

export type { EngineEvent, MatchConfig, MatchPlayerSeed };

const FIXED_TICK_DT = 1 / 60;
const DUEL_TURN_DURATION_SEC = 35.0;
const GRAND_TURN_DURATION_SEC = 42.0;
const DEFAULT_RETREAT_DURATION_SEC = 6.0;
const DEFAULT_DRAFT_DURATION_SEC = 18.0;
const INITIAL_WATER_LEVEL = 1.5;
const MIN_WIND_SPEED = 0.8;
const MAX_WIND_SPEED = 3.4;
const MAX_ACTIVE_PODS = 4;

const COINS_ENEMY_KO = 40;
const COINS_POD_COLLECTED = 25;
const COINS_CACHE_POD = 45;
const COINS_BARREL_CHAIN_HIT = 15;
const COINS_ROUND_STIPEND = 35;
const COINS_TRAILING_BONUS = 15;
const COINS_UNLIMITED_POD_FALLBACK = 15;

const STANDARD_LIMITED_GADGETS: readonly GadgetId[] = [
  "vine_grapple",
  "spore_burst",
  "burrow_bore",
  "seeker_firefly",
];

const LAND_KO_SCENARIOS: readonly KoScenarioId[] = KO_SCENARIO_IDS.filter(
  (id) => id !== "rubber_ducky_float",
);

const DEFAULT_COLORS = PLAYER_COLOR_PALETTE;

/** Resolve a lobby map-scale selection (`'auto' | 'duel' | 'grand'`) using total critter count. */
export function resolveMapScale(
  choice: MapScaleChoice | undefined,
  playerCount: number,
): MapScale {
  if (choice === "duel" || choice === "grand") {
    return choice;
  }
  return playerCount >= 3 ? "grand" : "duel";
}

function normalizeTeam(
  mode: GameMode,
  rawTeam: TeamId | 0 | 1 | null | undefined,
  index: number,
): TeamId | null {
  if (mode !== "2v2" && mode !== "gauntlet") {
    return null;
  }
  if (rawTeam === 0 || rawTeam === "A") {
    return "A";
  }
  if (rawTeam === 1 || rawTeam === "B") {
    return "B";
  }
  if (mode === "gauntlet") {
    return "A";
  }
  return index % 2 === 0 ? "A" : "B";
}

function clampWind(wind: Vec3): Vec3 {
  const horizLen = Math.hypot(wind.x, wind.z);
  if (horizLen <= MAX_WIND_SPEED) {
    return {
      x: Number(wind.x.toFixed(4)),
      y: 0,
      z: Number(wind.z.toFixed(4)),
    };
  }
  const scale = MAX_WIND_SPEED / horizLen;
  return {
    x: Number((wind.x * scale).toFixed(4)),
    y: 0,
    z: Number((wind.z * scale).toFixed(4)),
  };
}

function cloneCritter(c: CritterState): CritterState {
  return {
    ...c,
    position: { ...c.position },
    velocity: { ...c.velocity },
    equipped: { ...c.equipped },
    loadout: [...c.loadout],
    gadgetCharges: { ...c.gadgetCharges },
  };
}

function clonePod(p: EvoPodState): EvoPodState {
  return {
    ...p,
    position: { ...p.position },
  };
}

function cloneDraft(d: PendingDraftState): PendingDraftState {
  return {
    ...d,
    options: [...d.options],
    cards: d.cards.map((card) => ({ ...card })),
  };
}

function cloneBridge(b: DestructibleBridgeState): DestructibleBridgeState {
  return {
    ...b,
    start: { ...b.start },
    end: { ...b.end },
  };
}

function cloneWatchtower(w: WatchtowerAnchor): WatchtowerAnchor {
  return {
    ...w,
    position: { ...w.position },
  };
}

function cloneTelegraph(t: BossTelegraphZone): BossTelegraphZone {
  return {
    ...t,
    position: { ...t.position },
  };
}

function cloneBoss(b: BossState): BossState {
  return {
    ...b,
    position: { ...b.position },
    telegraphs: b.telegraphs.map(cloneTelegraph),
  };
}

function buildBossArcPath(
  origin: Vec3,
  target: Vec3,
  steps = 8,
): Vec3[] {
  const path: Vec3[] = [];
  const dist = Math.hypot(target.x - origin.x, target.z - origin.z);
  const apexBoost = Math.max(4.5, Math.min(12.0, dist * 0.32));
  const peakY = Math.max(origin.y, target.y) + apexBoost;
  const n = Math.max(2, steps);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const baseY = origin.y + (target.y - origin.y) * t;
    const arcY = 4 * t * (1 - t) * (peakY - (origin.y + target.y) * 0.5);
    path.push({
      x: Number((origin.x + (target.x - origin.x) * t).toFixed(3)),
      y: Number((baseY + arcY).toFixed(3)),
      z: Number((origin.z + (target.z - origin.z) * t).toFixed(3)),
    });
  }
  return path;
}

function cloneGauntlet(g: GauntletRunState): GauntletRunState {
  const persistentMutations: Record<
    string,
    Partial<Record<HardpointSlot, MutationId>>
  > = {};
  for (const [k, v] of Object.entries(g.persistentMutations)) {
    persistentMutations[k] = { ...v };
  }
  const persistentLoadout: Record<string, GadgetId[]> = {};
  for (const [k, v] of Object.entries(g.persistentLoadout)) {
    persistentLoadout[k] = [...v];
  }
  return {
    ...g,
    persistentMutations,
    persistentCoins: { ...g.persistentCoins },
    persistentLoadout,
  };
}

/**
 * Authoritative deterministic match state machine for Critter Siege.
 * Drives pure KO-only persistent-island FFA, 2v2 Teams, and 4-Stage Archipelago Gauntlet (Solo & 2p Co-op),
 * Siege Coins & Anytime Armory, dynamic 60m Duel vs 144m Grand SDF maps with arched cave networks,
 * destructible rope bridges & watchtowers, Retreat Brace, interactive hazards, Evo Pod deferred drafting,
 * Cycle 4 Overdrive, active species signature skills, Apex evolution, and the 3-Phase Ironback Boss.
 */
export class MatchEngine {
  private readonly config: MatchConfig;
  private readonly roomCode: string;
  private readonly matchId: string;
  private readonly mapScale: MapScale;
  private readonly maxRounds: number;
  private readonly startingCoins: number;
  private readonly turnDurationSec: number;
  private readonly retreatDurationSec: number;
  private readonly unlockedBonusGadgets: GadgetId[];
  private readonly rng: () => number;

  private _world: SdfWorld;
  private currentTheme: ThemeId;
  private round = 1;
  private overdriveGrantedRound = 0;
  private turnNumber = 1;
  private phase: TurnPhase = "ACTIVE";
  private activePlayerId: string | null = null;
  private phaseTimeRemainingSec: number;
  private waterLevel = INITIAL_WATER_LEVEL;
  private matchEndReason: MatchEndReason | null = null;
  private wind: Vec3 = { x: 0, y: 0, z: 0 };
  private critters: CritterState[] = [];
  private evoPods: EvoPodState[] = [];
  private hazards: HazardState[] = [];
  private bridges: DestructibleBridgeState[] = [];
  private watchtowers: WatchtowerAnchor[] = [];
  private boss: BossState | null = null;
  private bossPhase2Spawned = false;
  private bossTelegraphCounter = 0;
  private heroTurnsSinceBossAction = 0;
  private gauntlet: GauntletRunState | null = null;
  private readonly gauntletHeroIds = new Set<string>();
  private readonly thornTriggeredThisTurn = new Set<string>();
  private readonly geyserCushioned = new Set<string>();
  private readonly fallPeakY = new Map<string, number>();
  private readonly lastGroundedY = new Map<string, number>();
  private tickAccumulatorSec = 0;
  private readonly roundKills = new Map<string, number>();
  private pendingDrafts: PendingDraftState[] = [];
  private teamScores: Record<TeamId, number> = { A: 0, B: 0 };
  private winnerId: string | null = null;
  private winnerTeam: TeamId | null = null;
  private roundWinners: Array<string | TeamId | null> = [];
  private podCounter = 0;
  private ffaCursor = 0;
  private lastTeamTurn: TeamId | null = null;
  private teamCursor: Record<TeamId, number> = { A: 0, B: 0 };
  private koScenarioDeck: KoScenarioId[] = [];
  private lastKoScenario: KoScenarioId | null = null;

  public constructor(config: MatchConfig) {
    this.config = config;
    this.roomCode = config.roomCode ?? config.matchId ?? "LOCAL";
    this.matchId = config.matchId ?? `match-${this.roomCode}-${config.seed}`;

    const isGauntlet = config.mode === "gauntlet";
    const startStage = isGauntlet
      ? clamp(Math.floor(config.gauntletStage ?? 1), 1, GAUNTLET_MAX_STAGES)
      : 1;
    const stageSpec = isGauntlet ? getGauntletStageSpec(startStage) : null;

    // In Gauntlet mode, auto scale accounts for hero + enemy squad size (duel for compact solo, grand for 2p co-op)
    const effectiveCountForScale = isGauntlet
      ? Math.max(config.players.length, config.players.length >= 2 ? 4 : 2)
      : config.players.length;
    this.mapScale = resolveMapScale(config.mapScale, effectiveCountForScale);
    this.maxRounds = isGauntlet
      ? GAUNTLET_MAX_STAGES
      : Math.max(
          1,
          config.maxRounds ?? config.roundCount ?? DEFAULT_MAX_ROUNDS,
        );
    this.round = isGauntlet ? startStage : 1;
    this.currentTheme = config.campaignMissionId
      ? config.theme
      : stageSpec
        ? stageSpec.theme
        : config.theme;

    this.startingCoins = Math.max(
      0,
      Math.floor(config.startingCoins ?? DEFAULT_STARTING_COINS),
    );
    const defaultTurnSec =
      this.mapScale === "grand"
        ? GRAND_TURN_DURATION_SEC
        : DUEL_TURN_DURATION_SEC;
    const rawTurnMs = config.turnDurationMs;
    this.turnDurationSec =
      rawTurnMs !== undefined && Number.isFinite(rawTurnMs)
        ? Math.max(1.0, rawTurnMs / 1000)
        : defaultTurnSec;
    const rawRetreatMs = config.retreatDurationMs;
    this.retreatDurationSec =
      rawRetreatMs !== undefined && Number.isFinite(rawRetreatMs)
        ? Math.max(0.5, rawRetreatMs / 1000)
        : DEFAULT_RETREAT_DURATION_SEC;
    this.phaseTimeRemainingSec = this.turnDurationSec;
    this.rng = createSeededRng(config.seed ^ 0x2f6e2b1);

    const bonusSet = new Set<GadgetId>();
    for (const p of config.players) {
      if (p.bonusGadget && GADGET_CATALOG[p.bonusGadget]?.bonusLobbyOnly) {
        bonusSet.add(p.bonusGadget);
      }
      if (p.unlockedBonusGadgets) {
        for (const g of p.unlockedBonusGadgets) {
          if (GADGET_CATALOG[g]?.bonusLobbyOnly) {
            bonusSet.add(g);
          }
        }
      }
    }
    this.unlockedBonusGadgets = Array.from(bonusSet);

    if (isGauntlet && stageSpec) {
      this.gauntlet = {
        stageIndex: startStage,
        maxStages: GAUNTLET_MAX_STAGES,
        stageTitle: stageSpec.stageTitle,
        guildBanner: stageSpec.guildBanner,
        persistentMutations: {},
        persistentCoins: {},
        persistentLoadout: {},
        bossDefeated: false,
        runComplete: false,
      };
    }

    // Construct SDF island (persistent across PvP rounds, biome-fresh per Gauntlet stage)
    const initialWorldSeed =
      isGauntlet && startStage > 1
        ? this.config.seed + startStage * 7919
        : this.config.seed;
    this._world = new SdfWorld(
      initialWorldSeed,
      this.currentTheme,
      this.mapScale,
    );
    this.initializeCritters();
    this.rollWind();
    this.activePlayerId = this.selectInitialActiveCritter();
    this.phase = "ACTIVE";
    this.phaseTimeRemainingSec = this.turnDurationSec;
  }

  /** Persistent match SDF world (carved craters and tunnels remain across all PvP rounds). */
  public get world(): SdfWorld {
    return this._world;
  }

  /** Fast O(1) read of the current turn phase without cloning full match state. */
  public getPhase(): TurnPhase {
    return this.phase;
  }

  /** Fast O(1) read of the current active player ID without cloning full match state. */
  public getActivePlayerId(): string | null {
    return this.activePlayerId;
  }

  /** Current 1-based round turn cycle (every `critters.length` turns increments the cycle). */
  public getRoundCycle(): number {
    return (
      Math.floor((this.turnNumber - 1) / Math.max(1, this.critters.length)) + 1
    );
  }

  /** Always false: Cycle 9+ Sudden Death rising water has been removed; rounds end strictly on KO. */
  public isSuddenDeath(): boolean {
    return false;
  }

  /** Always false: rising warning tide has been removed; rounds end strictly on KO. */
  public isWarningTideActive(): boolean {
    return false;
  }

  /** Fast O(1) cloned read of a single critter by player ID without cloning carveLog/hazards/pods. */
  public getCritter(playerId: string): CritterState | null {
    const found = this.findCritter(playerId);
    return found ? cloneCritter(found) : null;
  }

  /** Update active critter movement during ACTIVE or RETREAT, handling pods, hazards, fall damage & drowning. */
  public applyMove(
    playerId: string,
    position: Vec3,
    yaw: number,
    pitch: number,
    velocity?: Vec3,
  ): EngineEvent[] {
    if (
      (this.phase !== "ACTIVE" && this.phase !== "RETREAT") ||
      playerId !== this.activePlayerId
    ) {
      return [];
    }
    if (!isFiniteVec3(position) || !Number.isFinite(yaw) || !Number.isFinite(pitch)) {
      return [];
    }
    const critter = this.findCritter(playerId);
    if (!critter || !critter.alive) {
      return [];
    }

    const prevPos: Vec3 = { ...critter.position };
    const prevStamina = critter.moveStamina;
    const prevWasGrounded = this.isGroundedAt(prevPos.x, prevPos.y, prevPos.z);
    if (prevWasGrounded) {
      this.lastGroundedY.set(playerId, prevPos.y);
    }
    const lastGroundY = this.lastGroundedY.get(playerId) ?? prevPos.y;
    const stats = computeCritterStats(critter.species, critter.equipped);
    const maxJumpRise =
      (stats.jumpImpulse * 1.48 * (stats.jumpImpulse * 1.48)) / (2 * GRAVITY) +
      1.6;
    const geyserExtra = this.geyserCushioned.has(playerId)
      ? this.mapScale === "grand"
        ? 16.0
        : 11.5
      : 0;
    const legalMaxAirY =
      Math.max(
        lastGroundY + maxJumpRise,
        this.fallPeakY.get(playerId) ?? lastGroundY,
      ) + geyserExtra;

    const maxStepUp = this.mapScale === "grand" ? 20.0 : 16.0;
    const clampedX = clamp(position.x, 0.5, this._world.worldWidth - 0.5);
    const clampedZ = clamp(position.z, 0.5, this._world.worldDepth - 0.5);
    const rawDxz = Math.hypot(clampedX - prevPos.x, clampedZ - prevPos.z);
    const targetGrounded =
      rawDxz > 0.05 &&
      position.y <= prevPos.y + 5.5 &&
      this.isGroundedAt(clampedX, position.y, clampedZ);
    const maxAllowedY = targetGrounded
      ? Math.min(prevPos.y + maxStepUp, prevPos.y + 5.5)
      : Math.min(prevPos.y + maxStepUp, legalMaxAirY);

    const boundedPos: Vec3 = {
      x: clampedX,
      y: clamp(
        Math.min(position.y, maxAllowedY),
        -10,
        this._world.worldHeight + 12,
      ),
      z: clampedZ,
    };
    const dxz = Math.hypot(boundedPos.x - prevPos.x, boundedPos.z - prevPos.z);
    const isRetreat = this.phase === "RETREAT";
    const budgetDist = isRetreat
      ? this.computeRetreatMoveDistance(critter.species, critter.equipped)
      : critter.maxMoveDistance;
    const staminaScale = isRetreat ? 40 : 100;
    const remainingDist = (critter.moveStamina / staminaScale) * budgetDist;

    let nextPos: Vec3 = { ...boundedPos };
    if (critter.moveStamina <= 0) {
      // Block horizontal movement AND upward vertical climbing once stamina is depleted
      const geyserAllowedY = this.geyserCushioned.has(playerId)
        ? Math.max(prevPos.y, this.fallPeakY.get(playerId) ?? prevPos.y) + 3.0
        : Math.min(prevPos.y + 0.15, legalMaxAirY);
      nextPos = {
        x: prevPos.x,
        y: Math.min(boundedPos.y, geyserAllowedY),
        z: prevPos.z,
      };
    } else if (dxz > remainingDist && dxz > 1e-6) {
      const scale = remainingDist / dxz;
      nextPos = {
        x: clamp(
          prevPos.x + (boundedPos.x - prevPos.x) * scale,
          0.5,
          this._world.worldWidth - 0.5,
        ),
        y: Math.min(boundedPos.y, legalMaxAirY),
        z: clamp(
          prevPos.z + (boundedPos.z - prevPos.z) * scale,
          0.5,
          this._world.worldDepth - 0.5,
        ),
      };
      critter.moveStamina = 0;
    } else if (dxz > 0) {
      const cost = (dxz / Math.max(0.01, budgetDist)) * staminaScale;
      const nextStamina = Math.max(
        0,
        Math.min(100, Number((critter.moveStamina - cost).toFixed(4))),
      );
      critter.moveStamina = nextStamina < 0.001 ? 0 : nextStamina;
    }

    // Sweep [prevPos, nextPos] in 0.75m steps to block wall-tunneling teleports across solid rock walls
    const moveDist = Math.hypot(
      nextPos.x - prevPos.x,
      nextPos.y - prevPos.y,
      nextPos.z - prevPos.z,
    );
    if (moveDist > 0.75 && nextPos.y > this.waterLevel) {
      const sweepSteps = Math.ceil(moveDist / 0.75);
      const maxEndY = Math.max(prevPos.y, nextPos.y);
      const isShortOrSteepVertical =
        moveDist <= 3.5 || nextPos.y - prevPos.y > 3.5;
      let blockedByWall = false;
      for (let s = 1; s < sweepSteps; s++) {
        const t = s / sweepSteps;
        const rx = prevPos.x + (nextPos.x - prevPos.x) * t;
        const ry = prevPos.y + (nextPos.y - prevPos.y) * t;
        const rz = prevPos.z + (nextPos.z - prevPos.z) * t;
        if (
          this._world.isSolid(rx, ry + 0.5, rz) &&
          this._world.isSolid(rx, ry + 1.3, rz) &&
          (isShortOrSteepVertical ||
            (this._world.isSolid(rx, maxEndY + 0.8, rz) &&
              this._world.isSolid(rx, maxEndY + 1.6, rz)))
        ) {
          blockedByWall = true;
          break;
        }
      }
      if (blockedByWall) {
        nextPos = { ...prevPos };
        critter.moveStamina = prevStamina;
      }
    }

    // Guard against stepping/teleporting deep inside solid rock while preserving underground cave pockets
    if (
      nextPos.y > this.waterLevel &&
      this._world.sample(nextPos.x, nextPos.y + 0.5, nextPos.z) < -1.5
    ) {
      let localCaveFloorY: number | null = null;
      const minLocalY = Math.max(this.waterLevel + 0.2, nextPos.y - 3.0);
      const maxLocalY = Math.min(this._world.worldHeight - 1.5, nextPos.y + 4.0);
      let bestDelta = Infinity;
      for (let candY = minLocalY; candY <= maxLocalY; candY += 0.25) {
        if (
          !this._world.isSolid(nextPos.x, candY + 0.5, nextPos.z) &&
          !this._world.isSolid(nextPos.x, candY + 1.3, nextPos.z) &&
          this._world.isSolid(nextPos.x, candY - 0.35, nextPos.z)
        ) {
          const delta = Math.abs(candY - nextPos.y);
          if (delta < bestDelta) {
            bestDelta = delta;
            localCaveFloorY = Number(candY.toFixed(3));
          }
        }
      }
      if (localCaveFloorY !== null) {
        nextPos = { x: nextPos.x, y: localCaveFloorY, z: nextPos.z };
      } else {
        const surfY = this._world.getSurfaceY(nextPos.x, nextPos.z);
        if (
          surfY !== null &&
          surfY >= nextPos.y &&
          surfY <= prevPos.y + 3.5 &&
          !this._world.isSolid(nextPos.x, surfY + 0.5, nextPos.z)
        ) {
          nextPos = { x: nextPos.x, y: surfY, z: nextPos.z };
        } else {
          nextPos = { ...prevPos };
          critter.moveStamina = prevStamina;
        }
      }
    }

    critter.position = { ...nextPos };
    critter.yaw = yaw;
    critter.pitch = pitch;
    if (velocity && isFiniteVec3(velocity)) {
      const spd = Math.hypot(velocity.x, velocity.y, velocity.z);
      const maxVel = 40;
      const vScale = spd > maxVel && spd > 1e-6 ? maxVel / spd : 1;
      critter.velocity = {
        x: Number((velocity.x * vScale).toFixed(4)),
        y: Number((velocity.y * vScale).toFixed(4)),
        z: Number((velocity.z * vScale).toFixed(4)),
      };
    }

    const events: EngineEvent[] = [];
    events.push(...this.collectPodsInRange(critter));

    const hazardEvents = Hazards.applyGroundHazardsForCritter(
      this._world,
      this.hazards,
      critter,
      this.thornTriggeredThisTurn,
      this.waterLevel,
      {
        critters: this.critters,
        shooter: critter,
        areTeammates: (a, b) => this.areTeammates(a, b),
        onEnemyDamage: (attacker, damage, source) =>
          this.awardHazardEnemyDamageCoins(attacker, damage, source),
        onEnemyKo: (attacker) => this.awardEnemyKo(attacker),
        onWaterContact: (target, attacker) =>
          this.resolveWaterContact(target, attacker, true),
        settleGeyserLanding: critter.isBot,
        cushionedCritterIds: this.geyserCushioned,
        bridges: this.bridges,
        turnNumber: this.turnNumber,
      },
    );
    events.push(...hazardEvents);

    const hitGeyser = hazardEvents.some(
      (e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "steam_geyser",
    );
    const hitSparkMine = hazardEvents.some(
      (e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "spark_mine",
    );

    if (hitGeyser) {
      if (critter.isBot) {
        this.geyserCushioned.delete(playerId);
      } else {
        // Thermal geyser cushions landing & catapults upward; suppress fall damage until next grounded move
        this.geyserCushioned.add(playerId);
      }
      this.fallPeakY.set(playerId, critter.position.y);
      this.lastGroundedY.set(playerId, critter.position.y);
    } else if (hitSparkMine) {
      this.geyserCushioned.delete(playerId);
      this.fallPeakY.set(playerId, critter.position.y);
      this.lastGroundedY.set(playerId, critter.position.y);
    } else if (critter.alive && critter.position.y > this.waterLevel) {
      const grounded = this.isGroundedAt(nextPos.x, nextPos.y, nextPos.z);
      if (!grounded) {
        const prevPeak = this.fallPeakY.get(playerId) ?? prevPos.y;
        this.fallPeakY.set(
          playerId,
          Math.max(prevPeak, prevPos.y, nextPos.y),
        );
      } else {
        if (this.geyserCushioned.has(playerId)) {
          this.geyserCushioned.delete(playerId);
        } else {
          const prevPeak = this.fallPeakY.get(playerId) ?? prevPos.y;
          const prevWasGroundedNow = this.isGroundedAt(
            prevPos.x,
            prevPos.y,
            prevPos.z,
          );
          const stepHoriz = Math.hypot(
            nextPos.x - prevPos.x,
            nextPos.z - prevPos.z,
          );
          // Only bypass fall damage on single-step grounded-to-grounded walks; airborne falls always track peakY
          if (!(prevWasGroundedNow && stepHoriz > 3.5 && prevPeak <= prevPos.y + 0.1)) {
            const peakY = Math.max(prevPeak, prevPos.y);
            const drop = peakY - nextPos.y;
            if (drop > FALL_DAMAGE_THRESHOLD_M) {
              const fallDmg = computeFallDamage(drop, stats.fallDamageResist);
              if (fallDmg > 0) {
                critter.hp = Math.max(0, critter.hp - fallDmg);
                if (critter.hp <= 0) {
                  critter.alive = false;
                }
              }
            }
          }
        }
        this.fallPeakY.set(playerId, nextPos.y);
        this.lastGroundedY.set(playerId, nextPos.y);
      }
    }

    // Check water contact (instant ring-out KO)
    if (critter.alive && critter.position.y <= this.waterLevel) {
      events.push(...this.resolveWaterContact(critter, null, true));
    }

    // Check KO from drowning, spark mine, thorn, or fall
    if (!critter.alive) {
      critter.hp = 0;
      if (this.checkRoundEnded()) {
        events.push(...this.finishRound());
      } else {
        events.push(...this.enterDraftOrNextTurn());
      }
    } else if (this.checkRoundEnded()) {
      events.push(...this.finishRound());
    }

    return events;
  }

  /** Execute non-turn-ending utility actions (Vine Grapple, Mend Brew, or Sky Bomber drop). */
  public applyUtility(
    playerId: string,
    action: {
      gadgetId: "vine_grapple" | "mend_brew" | "sky_bomber_drop";
      direction?: Vec3;
      target?: Vec3;
    },
  ): EngineEvent[] {
    if (playerId !== this.activePlayerId) {
      return [];
    }
    const critter = this.findCritter(playerId);
    if (!critter || !critter.alive) {
      return [];
    }

    const events: EngineEvent[] = [];

    if (action.gadgetId === "mend_brew") {
      if (this.phase !== "ACTIVE") {
        return [];
      }
      if (!critter.loadout.includes("mend_brew")) {
        return [];
      }
      const charges = critter.gadgetCharges.mend_brew;
      if (charges === null || charges <= 0) {
        return [];
      }
      if (critter.hp >= critter.maxHp) {
        return [];
      }
      const mendBonus = this.getCombatBonusForPlayer(playerId);
      const mendForge = mendBonus
        ? getForgeBonusForTier(mendBonus.forgeLevels.mend_brew ?? 1)
        : null;
      const healCap = Math.round(
        (GADGET_CATALOG.mend_brew.healAmount ?? 45) *
          (1 + (mendForge?.damageBonusPct ?? 0)),
      );
      const amount = Math.min(critter.maxHp - critter.hp, healCap);
      critter.gadgetCharges.mend_brew = charges - 1;
      critter.hp += amount;
      events.push({
        type: "ABILITY_HEALED",
        playerId,
        amount,
        newHp: critter.hp,
      });
      return events;
    }

    if (action.gadgetId === "sky_bomber_drop") {
      if (
        (this.phase !== "ACTIVE" && this.phase !== "RETREAT") ||
        critter.apex !== "sky_bomber" ||
        critter.skyBomberDropUsedThisTurn ||
        this._world.isSolid(
          critter.position.x,
          critter.position.y - 1.5,
          critter.position.z,
        )
      ) {
        return [];
      }
      critter.skyBomberDropUsedThisTurn = true;
      const stageIdx = this.gauntlet?.stageIndex ?? 1;
      const dropKbScale = stageIdx <= 1 ? 0.25 : stageIdx === 2 ? 0.3 : 0.36;
      const dropParams: ShotParams = {
        shooterId: playerId,
        gadgetId: "gale_mortar",
        origin: {
          x: critter.position.x,
          y: critter.position.y + 0.4,
          z: critter.position.z,
        },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.25,
        species: critter.species,
        equipped: { ...critter.equipped },
        apex: critter.apex,
        ...(this.config.mode === "gauntlet" && critter.team === "B"
          ? { knockbackScale: dropKbScale }
          : {}),
      };
      // Exclude shooter from drop blast so airborne Sky Bomber cannot self-blast
      const otherCritters = this.critters.filter((c) => c.id !== playerId);
      const sim = simulateShot(
        this._world,
        otherCritters,
        dropParams,
        this.wind,
        this.waterLevel,
        this.geyserCushioned,
        this.bridges,
        this.boss,
        this.watchtowers,
      );
      events.push(
        ...this.applySimulationOutcome(
          critter,
          { kind: "gadget", gadgetId: "gale_mortar" },
          sim,
        ),
      );
      if (this.checkRoundEnded()) {
        events.push(...this.finishRound());
      } else if (!critter.alive) {
        events.push(...this.enterDraftOrNextTurn());
      }
      return events;
    }

    const normDir = action.direction
      ? safeNormalizeVec3(action.direction)
      : null;
    if (!normDir) {
      return [];
    }

    if (action.gadgetId === "vine_grapple") {
      if (this.phase !== "ACTIVE" || critter.grappleUsedThisTurn) {
        return [];
      }
      if (!critter.loadout.includes("vine_grapple")) {
        return [];
      }
      const charges = critter.gadgetCharges.vine_grapple;
      if (charges !== null && charges <= 0) {
        return [];
      }

      if (action.target !== undefined) {
        if (
          !isFiniteVec3(action.target) ||
          action.target.x < 0 ||
          action.target.x > this._world.worldWidth ||
          action.target.y < -6 ||
          action.target.y > this._world.worldHeight + 4 ||
          action.target.z < 0 ||
          action.target.z > this._world.worldDepth
        ) {
          return [];
        }
      }

      const prevPos: Vec3 = { ...critter.position };
      const grappleOrigin: Vec3 = {
        x: critter.position.x,
        y: critter.position.y + 0.6,
        z: critter.position.z,
      };
      const grapBonus = this.getCombatBonusForPlayer(playerId);
      const grapForge = grapBonus
        ? getForgeBonusForTier(grapBonus.forgeLevels.vine_grapple ?? 1)
        : null;
      const reach =
        computeGrappleReach(this.mapScale, critter.species) *
        (1 + (grapForge?.carveBonusPct ?? 0));

      // Check if an uncollected Evo Pod is near the grapple target or along the aim ray -> yank it!
      let pulledPod: EvoPodState | null = null;
      if (action.target) {
        for (const pod of this.evoPods) {
          if (pod.collected) continue;
          const distFromCritter = Math.hypot(
            pod.position.x - critter.position.x,
            pod.position.y - critter.position.y,
            pod.position.z - critter.position.z,
          );
          if (distFromCritter > reach) continue;

          const distToTarget = Math.hypot(
            pod.position.x - action.target.x,
            pod.position.y - action.target.y,
            pod.position.z - action.target.z,
          );
          if (distToTarget <= 2.2) {
            // Verify clear line of sight so clients cannot yank pods through solid cliffs
            if (
              this._world.hasDirectLineOfSight(
                critter.position,
                pod.position,
                0.6,
              )
            ) {
              pulledPod = pod;
              break;
            }
          }
        }
      } else {
        pulledPod = findRayGrapplePod(
          this._world,
          grappleOrigin,
          normDir,
          reach,
          this.evoPods,
        );
      }

      if (pulledPod) {
        const podOrigin: Vec3 = { ...pulledPod.position };
        if (charges !== null) {
          critter.gadgetCharges.vine_grapple = charges - 1;
        }
        critter.grappleUsedThisTurn = true;
        pulledPod.position = { ...critter.position };
        events.push({
          type: "VINE_GRAPPLED",
          playerId,
          from: prevPos,
          to: podOrigin,
          isPodPull: true,
        });
        events.push(...this.collectPodsInRange(critter));
        return events;
      }

      // Otherwise grapple-tether upward onto cliffs OR rappel safely down steep cliff faces (0 moveStamina cost!)
      let destination: Vec3 | null = null;
      if (action.target) {
        const dx = action.target.x - critter.position.x;
        const dy = action.target.y - critter.position.y;
        const dz = action.target.z - critter.position.z;
        const dist = Math.hypot(dx, dy, dz);
        if (dist > 0.05) {
          const clampedDist = Math.min(dist, reach);
          const scale = clampedDist / dist;
          const destX = clamp(
            critter.position.x + dx * scale,
            0.5,
            this._world.worldWidth - 0.5,
          );
          let destY = critter.position.y + dy * scale;
          const destZ = clamp(
            critter.position.z + dz * scale,
            0.5,
            this._world.worldDepth - 0.5,
          );

          const targetDir = safeNormalizeVec3({
            x: destX - grappleOrigin.x,
            y: destY - grappleOrigin.y,
            z: destZ - grappleOrigin.z,
          });

          // Check whether a solid cliff/wall blocks the tether before reaching dest
          let blockedByWall = false;
          if (targetDir && destY > this.waterLevel && clampedDist > 2.0) {
            let solidRun = 0;
            let exitedSolid = false;
            const maxRay = clampedDist - 0.8;
            for (let d = 0.8; d <= maxRay; d += 0.35) {
              const rx = grappleOrigin.x + targetDir.x * d;
              const ry = grappleOrigin.y + targetDir.y * d;
              const rz = grappleOrigin.z + targetDir.z * d;
              if (
                this._world.isSolid(rx, ry, rz) &&
                this._world.isSolid(rx, ry + 1.2, rz)
              ) {
                solidRun += 0.35;
              } else if (solidRun >= 0.75) {
                exitedSolid = true;
                break;
              } else {
                solidRun = 0;
              }
            }
            if (exitedSolid) {
              blockedByWall = true;
            }
          }

          if (blockedByWall && targetDir) {
            const wallHit = sampleGrappleTarget(
              this._world,
              grappleOrigin,
              targetDir,
              clampedDist,
              this.waterLevel,
            );
            destination = wallHit ? wallHit.target : null;
          } else {
            // Verify real terrain anchor (or water plunge) so clients cannot teleport into mid-air sky/ocean
            const solidAtDest = this._world.isSolid(destX, destY, destZ);
            const surfYAtDest = this._world.getSurfaceY(destX, destZ);
            const hasTerrainAnchor =
              destY <= this.waterLevel ||
              solidAtDest ||
              (surfYAtDest !== null && destY <= surfYAtDest + 7.5);

            if (hasTerrainAnchor) {
              if (destY > this.waterLevel) {
                if (solidAtDest && surfYAtDest !== null && (dy >= 0 || surfYAtDest <= destY + 1.8)) {
                  destY = surfYAtDest + 0.1;
                } else if (
                  !solidAtDest &&
                  !this._world.isSolid(destX, destY - 0.8, destZ) &&
                  surfYAtDest !== null &&
                  surfYAtDest <= destY
                ) {
                  destY = surfYAtDest + 0.1;
                } else if (!solidAtDest && surfYAtDest !== null && destY > surfYAtDest + 2.0) {
                  destY = surfYAtDest + 0.1;
                }
              }
              destination = { x: destX, y: destY, z: destZ };
            } else if (targetDir) {
              const rayHit = sampleGrappleTarget(
                this._world,
                grappleOrigin,
                targetDir,
                clampedDist,
                this.waterLevel,
              );
              destination = rayHit ? rayHit.target : null;
            }
          }
        }
      } else {
        const terrainHit = sampleGrappleTarget(
          this._world,
          grappleOrigin,
          normDir,
          reach,
          this.waterLevel,
        );
        destination = terrainHit ? terrainHit.target : null;
      }

      if (destination) {
        if (charges !== null) {
          critter.gadgetCharges.vine_grapple = charges - 1;
        }
        critter.grappleUsedThisTurn = true;
        critter.position = { ...destination };
        critter.velocity = { x: 0, y: 0, z: 0 };
        this.geyserCushioned.delete(playerId);
        this.fallPeakY.set(playerId, destination.y);
        this.lastGroundedY.set(playerId, destination.y);
        events.push({
          type: "VINE_GRAPPLED",
          playerId,
          from: prevPos,
          to: { ...destination },
        });
        events.push(...this.collectPodsInRange(critter));
        const grappleHazEvs = Hazards.applyGroundHazardsForCritter(
          this._world,
          this.hazards,
          critter,
          this.thornTriggeredThisTurn,
          this.waterLevel,
          {
            critters: this.critters,
            shooter: critter,
            areTeammates: (a, b) => this.areTeammates(a, b),
            onEnemyDamage: (attacker, damage, source) =>
              this.awardHazardEnemyDamageCoins(attacker, damage, source),
            onEnemyKo: (attacker) => this.awardEnemyKo(attacker),
            onWaterContact: (target, attacker) =>
              this.resolveWaterContact(target, attacker, true),
            cushionedCritterIds: this.geyserCushioned,
          },
        );
        events.push(...grappleHazEvs);
        if (
          grappleHazEvs.some(
            (e) =>
              e.type === "HAZARD_TRIGGERED" && e.hazardType === "steam_geyser",
          )
        ) {
          this.geyserCushioned.add(playerId);
          this.fallPeakY.set(playerId, critter.position.y);
        }
        if (critter.alive && critter.position.y <= this.waterLevel) {
          events.push(...this.resolveWaterContact(critter, null, true));
        }
        if (!critter.alive) {
          critter.hp = 0;
          if (this.checkRoundEnded()) {
            events.push(...this.finishRound());
          } else {
            events.push(...this.enterDraftOrNextTurn());
          }
        } else if (this.checkRoundEnded()) {
          events.push(...this.finishRound());
        }
      }
      return events;
    }

    return events;
  }

  /**
   * Anytime Armory purchase, refill, or 50% trade-in swap.
   * Allowed during ACTIVE, RESOLVING, RETREAT, DRAFT_IF_READY, and ROUND_DRAFT for any critter
   * in the match (even while waiting for rivals' turns). Disallowed in LOBBY, FINAL_FLOOD, MATCH_OVER.
   * Enforces the strict per-round `MAX_MEND_BREW_PER_ROUND` (2) cap across all purchase paths.
   */
  public applyBuyAbility(
    playerId: string,
    gadgetId: GadgetId,
    replaceGadgetId?: GadgetId,
  ): EngineEvent[] {
    if (
      this.phase === "LOBBY" ||
      this.phase === "FINAL_FLOOD" ||
      this.phase === "MATCH_OVER"
    ) {
      return [];
    }
    const critter = this.findCritter(playerId);
    if (!critter) {
      return [];
    }
    if (this.config.mode === "gauntlet" && critter.team === "B") {
      return [];
    }
    if (!Object.prototype.hasOwnProperty.call(GADGET_CATALOG, gadgetId)) {
      return [];
    }
    const def = GADGET_CATALOG[gadgetId];
    if (def.isOverdrive) {
      return [];
    }
    if (
      gadgetId === "mend_brew" &&
      critter.mendBrewPurchasedThisRound >= MAX_MEND_BREW_PER_ROUND
    ) {
      return [];
    }

    // Case A — Refill Owned Limited Ability
    if (critter.loadout.includes(gadgetId)) {
      if (def.startingCharges === null || def.refillCost <= 0) {
        return [];
      }
      // Non-potion owned gadgets refill for free in startNextRound(), so block wasted refills during ROUND_DRAFT
      if (this.phase === "ROUND_DRAFT" && gadgetId !== "mend_brew") {
        return [];
      }
      if (critter.coins < def.refillCost) {
        return [];
      }
      critter.coins -= def.refillCost;
      const current = critter.gadgetCharges[gadgetId] ?? 0;
      critter.gadgetCharges[gadgetId] = current + def.startingCharges;
      if (gadgetId === "mend_brew") {
        critter.mendBrewPurchasedThisRound += 1;
      }
      return [
        {
          type: "ABILITY_PURCHASED",
          playerId,
          gadgetId,
          isRefill: true,
          replacedGadgetId: null,
          cost: def.refillCost,
          refund: 0,
          newBalance: critter.coins,
        },
      ];
    }

    // Case B — Buy Into Open Slot (< MAX_LOADOUT_SLOTS)
    if (critter.loadout.length < MAX_LOADOUT_SLOTS) {
      if (critter.coins < def.shopCost) {
        return [];
      }
      critter.coins -= def.shopCost;
      critter.loadout.push(gadgetId);
      critter.gadgetCharges[gadgetId] = def.startingCharges;
      if (gadgetId === "mend_brew") {
        critter.mendBrewPurchasedThisRound += 1;
      }
      return [
        {
          type: "ABILITY_PURCHASED",
          playerId,
          gadgetId,
          isRefill: false,
          replacedGadgetId: null,
          cost: def.shopCost,
          refund: 0,
          newBalance: critter.coins,
        },
      ];
    }

    // Case C — Trade-In Swap (50% Refund) when loadout is full (6 slots)
    if (
      replaceGadgetId === undefined ||
      replaceGadgetId === "gale_mortar" ||
      replaceGadgetId === gadgetId ||
      !Object.prototype.hasOwnProperty.call(GADGET_CATALOG, replaceGadgetId) ||
      GADGET_CATALOG[replaceGadgetId].isOverdrive
    ) {
      return [];
    }
    const replaceIdx = critter.loadout.indexOf(replaceGadgetId);
    if (replaceIdx === -1) {
      return [];
    }

    const refund = Math.floor(GADGET_CATALOG[replaceGadgetId].shopCost * 0.5);
    const netCost = Math.max(0, def.shopCost - refund);
    if (critter.coins < netCost) {
      return [];
    }

    critter.coins -= netCost;
    critter.loadout[replaceIdx] = gadgetId;
    critter.gadgetCharges[replaceGadgetId] = 0;
    critter.gadgetCharges[gadgetId] = def.startingCharges;
    if (gadgetId === "mend_brew") {
      critter.mendBrewPurchasedThisRound += 1;
    }

    return [
      {
        type: "ABILITY_PURCHASED",
        playerId,
        gadgetId,
        isRefill: false,
        replacedGadgetId: replaceGadgetId,
        cost: netCost,
        refund,
        newBalance: critter.coins,
      },
    ];
  }

  /** Fire a turn-ending weapon/gadget during ACTIVE phase, carving SDF terrain and entering RESOLVING. */
  public applyFire(
    playerId: string,
    fire: {
      gadgetId: GadgetId;
      direction: Vec3;
      power: number;
      droneTarget?: Vec3;
      perfectLaunch?: boolean;
    },
  ): EngineEvent[] {
    if (this.phase !== "ACTIVE" || playerId !== this.activePlayerId) {
      return [];
    }
    const shooter = this.findCritter(playerId);
    if (!shooter || !shooter.alive) {
      return [];
    }
    const normDir = safeNormalizeVec3(fire.direction);
    if (!normDir || !Number.isFinite(fire.power)) {
      return [];
    }
    const gadget = GADGET_CATALOG[fire.gadgetId];
    if (!gadget || !gadget.turnEnding) {
      return [];
    }
    const isOverdriveShot =
      gadget.isOverdrive === true && shooter.overdriveGadget === fire.gadgetId;
    if (!shooter.loadout.includes(fire.gadgetId) && !isOverdriveShot) {
      return [];
    }
    const charges = shooter.gadgetCharges[fire.gadgetId];
    if (charges === undefined || (charges !== null && charges <= 0)) {
      return [];
    }
    if (isOverdriveShot) {
      shooter.gadgetCharges[fire.gadgetId] = 0;
      shooter.overdriveGadget = null;
    } else if (charges !== null) {
      shooter.gadgetCharges[fire.gadgetId] = charges - 1;
    }

    const origin: Vec3 = {
      x: shooter.position.x,
      y: shooter.position.y + 0.6,
      z: shooter.position.z,
    };
    const params: ShotParams = {
      shooterId: playerId,
      gadgetId: fire.gadgetId,
      origin,
      direction: normDir,
      power: Math.max(0.1, Math.min(1.0, fire.power)),
      ...(fire.droneTarget && isFiniteVec3(fire.droneTarget)
        ? { droneTarget: { ...fire.droneTarget } }
        : {}),
      ...(fire.perfectLaunch === true ? { perfectLaunch: true } : {}),
      species: shooter.species,
      equipped: { ...shooter.equipped },
      apex: shooter.apex,
      ...(this.config.mode === "gauntlet" && shooter.team === "B"
        ? {
            knockbackScale:
              (this.gauntlet?.stageIndex ?? 1) <= 1
                ? 0.25
                : (this.gauntlet?.stageIndex ?? 1) === 2
                  ? 0.3
                  : 0.36,
          }
        : {}),
    };

    const shooterBonus = this.getCombatBonusForPlayer(playerId);
    const windResist = shooterBonus?.windResistPct ?? 0;
    const effectiveWind: Vec3 =
      windResist > 0.001
        ? {
            x: Number((this.wind.x * (1 - windResist)).toFixed(4)),
            y: this.wind.y,
            z: Number((this.wind.z * (1 - windResist)).toFixed(4)),
          }
        : this.wind;

    const simulation = simulateShot(
      this._world,
      this.critters,
      params,
      effectiveWind,
      this.waterLevel,
      this.geyserCushioned,
      this.bridges,
      this.boss,
      this.watchtowers,
    );

    const events: EngineEvent[] = this.applySimulationOutcome(
      shooter,
      { kind: "gadget", gadgetId: fire.gadgetId },
      simulation,
    );

    this.phase = "RESOLVING";
    this.phaseTimeRemainingSec = Number((simulation.durationSec + 1.2).toFixed(4));
    events.push({
      type: "PHASE_CHANGED",
      phase: "RESOLVING",
      activePlayerId: this.activePlayerId,
    });

    return events;
  }

  /**
   * Execute the active critter's unique 1/round Species Signature Skill.
   * `updraft_dive` is non-turn-ending (keeps ACTIVE phase); the other 5 skills enter RESOLVING.
   */
  public applySpeciesSkill(
    playerId: string,
    action: {
      direction: Vec3;
      power?: number;
      target?: Vec3;
    },
  ): EngineEvent[] {
    if (this.phase !== "ACTIVE" || playerId !== this.activePlayerId) {
      return [];
    }
    const caster = this.findCritter(playerId);
    if (!caster || !caster.alive || caster.speciesSkillCharges <= 0) {
      return [];
    }
    const skillDef = SPECIES_SKILL_CATALOG[caster.speciesSkillId];
    if (!skillDef) {
      return [];
    }
    const normDir = safeNormalizeVec3(action.direction);
    if (!normDir) {
      return [];
    }
    if (action.power !== undefined && !Number.isFinite(action.power)) {
      return [];
    }
    if (action.target !== undefined && !isFiniteVec3(action.target)) {
      return [];
    }

    caster.speciesSkillCharges -= 1;
    const origin: Vec3 = {
      x: caster.position.x,
      y: caster.position.y + 0.6,
      z: caster.position.z,
    };
    const skillParams: SpeciesSkillParams = {
      shooterId: playerId,
      skillId: caster.speciesSkillId,
      origin,
      direction: normDir,
      power: clamp(action.power ?? 0.75, 0.1, 1.0),
      ...(action.target ? { target: { ...action.target } } : {}),
      species: caster.species,
      equipped: { ...caster.equipped },
      apex: caster.apex,
      ...(this.config.mode === "gauntlet" && caster.team === "B"
        ? {
            knockbackScale:
              (this.gauntlet?.stageIndex ?? 1) <= 1
                ? 0.25
                : (this.gauntlet?.stageIndex ?? 1) === 2
                  ? 0.3
                  : 0.36,
          }
        : {}),
    };

    const simRes = simulateSpeciesSkill(
      this._world,
      this.critters,
      skillParams,
      this.wind,
      this.waterLevel,
      this.geyserCushioned,
      this.bridges,
      this.boss,
      this.watchtowers,
    );

    const events: EngineEvent[] = [];

    if (!skillDef.turnEnding) {
      if (simRes.casterDestination) {
        caster.position = { ...simRes.casterDestination };
        caster.velocity = { x: 0, y: 0, z: 0 };
      }
      if (simRes.casterFallCushioned) {
        this.geyserCushioned.add(playerId);
      }
      events.push(
        ...this.applySimulationOutcome(
          caster,
          {
            kind: "species_skill",
            skillId: caster.speciesSkillId,
            origin,
            ...(simRes.casterDestination
              ? { destination: { ...simRes.casterDestination } }
              : {}),
          },
          simRes,
        ),
      );
      if (!caster.alive) {
        this.geyserCushioned.delete(playerId);
      }
      this.fallPeakY.set(playerId, caster.position.y);
      if (caster.alive) {
        events.push(...this.collectPodsInRange(caster));
      }
      if (this.checkRoundEnded()) {
        events.push(...this.finishRound());
      } else if (!caster.alive) {
        events.push(...this.enterDraftOrNextTurn());
      }
      return events;
    }

    if (simRes.casterDestination) {
      caster.position = { ...simRes.casterDestination };
      caster.velocity = { x: 0, y: 0, z: 0 };
      if (simRes.casterFallCushioned) {
        this.geyserCushioned.add(playerId);
      } else {
        this.geyserCushioned.delete(playerId);
      }
    }

    events.push(
      ...this.applySimulationOutcome(
        caster,
        {
          kind: "species_skill",
          skillId: caster.speciesSkillId,
          origin,
          ...(simRes.casterDestination
            ? { destination: { ...simRes.casterDestination } }
            : {}),
        },
        simRes,
      ),
    );

    if (simRes.casterDestination) {
      const displacedDuringOutcome =
        Math.hypot(
          caster.position.x - simRes.casterDestination.x,
          caster.position.y - simRes.casterDestination.y,
          caster.position.z - simRes.casterDestination.z,
        ) > 1e-4;

      if (caster.alive && !simRes.casterFallCushioned) {
        const fallDrop = simRes.casterFallDrop ?? 0;
        if (fallDrop > FALL_DAMAGE_THRESHOLD_M) {
          const fallDmg = computeFallDamage(fallDrop);
          if (fallDmg > 0) {
            caster.hp = Math.max(0, caster.hp - fallDmg);
            if (caster.hp <= 0) {
              caster.alive = false;
            }
          }
        }
      }

      if (caster.alive) {
        events.push(...this.collectPodsInRange(caster));
        if (!displacedDuringOutcome) {
          const hazEvs = Hazards.applyGroundHazardsForCritter(
            this._world,
            this.hazards,
            caster,
            this.thornTriggeredThisTurn,
            this.waterLevel,
            {
              critters: this.critters,
              shooter: caster,
              areTeammates: (a, b) => this.areTeammates(a, b),
              onEnemyDamage: (attacker, damage, source) =>
                this.awardHazardEnemyDamageCoins(attacker, damage, source),
              onEnemyKo: (attacker) => this.awardEnemyKo(attacker),
              onWaterContact: (target, attacker) =>
                this.resolveWaterContact(target, attacker, true),
              settleGeyserLanding: true,
              cushionedCritterIds: this.geyserCushioned,
            },
          );
          events.push(...hazEvs);
        }
      }

      if (
        caster.alive &&
        ((!displacedDuringOutcome && simRes.casterDrowned) ||
          caster.position.y <= this.waterLevel)
      ) {
        caster.position = {
          ...caster.position,
          y: Math.min(caster.position.y, this.waterLevel),
        };
        events.push(...this.resolveWaterContact(caster, null, true));
      }
      this.fallPeakY.set(playerId, caster.position.y);
      if (!caster.alive) {
        caster.hp = 0;
      }
    }

    this.phase = "RESOLVING";
    this.phaseTimeRemainingSec = Number(
      (Math.max(0.4, simRes.durationSec) + 1.2).toFixed(4),
    );
    events.push({
      type: "PHASE_CHANGED",
      phase: "RESOLVING",
      activePlayerId: this.activePlayerId,
    });
    return events;
  }

  /**
   * Finalize RESOLVING phase: end round if decisive on KO,
   * enter RETREAT (6s) if shooter survived, or skip RETREAT cleanly if shooter KO'd.
   */
  public completeResolving(): EngineEvent[] {
    if (this.phase !== "RESOLVING") {
      return [];
    }
    if (this.checkRoundEnded()) {
      return this.finishRound();
    }

    const active = this.activePlayerId
      ? this.findCritter(this.activePlayerId)
      : null;

    if (active && active.alive) {
      active.moveStamina = 40;
      this.phase = "RETREAT";
      this.phaseTimeRemainingSec = this.retreatDurationSec;
      return [
        {
          type: "PHASE_CHANGED",
          phase: "RETREAT",
          activePlayerId: this.activePlayerId,
        },
      ];
    }

    // Self-KO skips RETREAT entirely
    return this.enterDraftOrNextTurn();
  }

  /** Allow the active critter to conclude RETREAT early once repositioned, tightening match tempo. */
  public applyEndRetreat(playerId: string): EngineEvent[] {
    if (this.phase !== "RETREAT" || playerId !== this.activePlayerId) {
      return [];
    }
    if (this.checkRoundEnded()) {
      return this.finishRound();
    }
    return this.enterDraftOrNextTurn();
  }

  /**
   * Anchor in place during RETREAT: forfeits remaining retreat move stamina, grants Retreat Brace
   * (-40% knockback velocity, -20% splash damage, -10% direct-hit damage) until this critter's
   * next ACTIVE turn, emits `CRITTER_BRACED`, and concludes RETREAT cleanly.
   */
  public useRetreatBrace(playerId: string): EngineEvent[] {
    if (this.phase !== "RETREAT" || playerId !== this.activePlayerId) {
      return [];
    }
    const critter = this.findCritter(playerId);
    if (!critter || !critter.alive) {
      return [];
    }
    critter.moveStamina = 0;
    critter.braced = true;

    const events: EngineEvent[] = [
      {
        type: "CRITTER_BRACED",
        playerId,
        position: { ...critter.position },
      },
    ];
    const braceBonus = this.getCombatBonusForPlayer(playerId);
    if (braceBonus && braceBonus.braceHealHp > 0 && critter.hp < critter.maxHp) {
      const healAmt = Math.min(braceBonus.braceHealHp, critter.maxHp - critter.hp);
      if (healAmt > 0) {
        critter.hp = Math.min(critter.maxHp, critter.hp + healAmt);
        events.push({
          type: "ABILITY_HEALED",
          playerId,
          amount: healAmt,
          newHp: critter.hp,
        });
      }
    }
    if (this.checkRoundEnded()) {
      events.push(...this.finishRound());
      return events;
    }
    events.push(...this.enterDraftOrNextTurn());
    return events;
  }

  /**
   * Advance an Archipelago Gauntlet run to the next biome island stage (1->2->3->4),
   * persisting all Team A heroes' mutations, Apex synergy, coins, and loadout while
   * healing heroes to 100% HP and spawning the next Guild squad or Stage 4 Ironback Boss.
   */
  public advanceGauntletStage(): EngineEvent[] {
    if (
      this.config.mode !== "gauntlet" ||
      !this.gauntlet ||
      this.gauntlet.runComplete ||
      this.gauntlet.stageIndex >= GAUNTLET_MAX_STAGES ||
      this.pendingDrafts.length > 0
    ) {
      return [];
    }

    const nextStageIdx = this.gauntlet.stageIndex + 1;
    const stageSpec = getGauntletStageSpec(nextStageIdx);

    // Capture current Team A hero carryover state before rebuilding the next biome island
    const heroes = this.critters.filter((c) => this.gauntletHeroIds.has(c.id));
    this.syncGauntletPersistence(heroes);

    this.gauntlet.stageIndex = nextStageIdx;
    this.gauntlet.stageTitle = stageSpec.stageTitle;
    this.gauntlet.guildBanner = stageSpec.guildBanner;
    this.round = nextStageIdx;
    this.currentTheme = stageSpec.theme;
    this.turnNumber = 1;
    this.waterLevel = INITIAL_WATER_LEVEL;
    this.overdriveGrantedRound = 0;
    this.evoPods = [];
    this.pendingDrafts = [];
    this.roundKills.clear();
    this.thornTriggeredThisTurn.clear();
    this.geyserCushioned.clear();
    this.fallPeakY.clear();
    this.lastGroundedY.clear();
    this.boss = null;
    this.bossPhase2Spawned = false;
    this.bossTelegraphCounter = 0;

    // Generate the fresh sculpted biome SDF island for this Gauntlet stage
    this._world = new SdfWorld(
      this.config.seed + nextStageIdx * 7919,
      stageSpec.theme,
      this.mapScale,
    );

    const heroCount = Math.max(1, heroes.length);
    const enemySpecs = stageSpec.hasBoss
      ? heroCount >= 2
        ? stageSpec.enemies.slice(0, 1)
        : []
      : stageSpec.enemies.slice(0, heroCount >= 2 ? 3 : 2);
    const totalSpawnsNeeded = heroCount + enemySpecs.length;
    const spawns = this._world.findSpawnPoints(Math.max(4, totalSpawnsNeeded));

    const nextCritters: CritterState[] = [];
    for (let i = 0; i < heroes.length; i++) {
      const hero = heroes[i];
      if (!hero) continue;
      const spawn = spawns[i] ?? {
        x: this._world.centerX + i * 2,
        y: 10.0,
        z: this._world.centerZ,
      };
      const draftMendBrewPurchased = Math.min(
        MAX_MEND_BREW_PER_ROUND,
        Math.max(0, hero.mendBrewPurchasedThisRound),
      );
      const draftMendBrewCharges = hero.loadout.includes("mend_brew")
        ? Math.min(
            draftMendBrewPurchased,
            Math.max(0, hero.gadgetCharges.mend_brew ?? 0),
          )
        : 0;
      const refilledCharges = createRoundLoadoutCharges(hero.loadout);
      if (hero.loadout.includes("mend_brew")) {
        refilledCharges.mend_brew = draftMendBrewCharges;
      }
      const wasDowned = !hero.alive;
      const heroStats = computeCritterStats(hero.species, hero.equipped);
      hero.position = { ...spawn };
      hero.velocity = { x: 0, y: 0, z: 0 };
      hero.alive = true;
      hero.maxHp = UNIFORM_CRITTER_MAX_HP;
      // Surviving heroes heal to 100% HP; downed Co-op allies revive at 50% HP
      hero.hp = wasDowned
        ? Math.round(UNIFORM_CRITTER_MAX_HP * 0.5)
        : UNIFORM_CRITTER_MAX_HP;
      hero.roundShieldRemaining = heroStats.roundShieldHits;
      hero.moveStamina = 100;
      hero.maxMoveDistance = this.computeMaxMoveDistance(
        hero.species,
        hero.equipped,
      );
      hero.droneNudgeUsedThisTurn = false;
      hero.retreatBurrowUsedThisTurn = false;
      hero.skyBomberDropUsedThisTurn = false;
      hero.grappleUsedThisTurn = false;
      hero.braced = false;
      hero.overdriveGadget = null;
      hero.gadgetCharges = refilledCharges;
      hero.mendBrewPurchasedThisRound = draftMendBrewPurchased;
      hero.speciesSkillCharges =
        SPECIES_SKILL_CATALOG[hero.speciesSkillId].chargesPerRound;
      hero.pendingEvoDraft = hero.evoCharge >= 100;
      hero.seatIndex = i;
      this.fallPeakY.set(hero.id, spawn.y);
      this.lastGroundedY.set(hero.id, spawn.y);
      nextCritters.push(hero);
    }

    const usedSpawns: Vec3[] = nextCritters.map((c) => ({ ...c.position }));

    for (let j = 0; j < enemySpecs.length; j++) {
      const spec = enemySpecs[j];
      if (!spec) continue;
      const spawn = spawns[heroCount + j] ?? {
        x: this._world.centerX - 10 + j * 3,
        y: 10.0,
        z: this._world.centerZ + 10,
      };
      const enemy = this.createGauntletEnemyCritter(
        `gauntlet-s${nextStageIdx}-e${j + 1}`,
        spec.name,
        spec.species,
        spec.archetype,
        nextCritters.length,
        spawn,
        nextStageIdx,
      );
      this.fallPeakY.set(enemy.id, spawn.y);
      this.lastGroundedY.set(enemy.id, spawn.y);
      nextCritters.push(enemy);
      usedSpawns.push({ ...spawn });
    }

    this.critters = nextCritters;

    if (stageSpec.hasBoss) {
      this.boss = this.createStageBoss(usedSpawns, heroCount);
      usedSpawns.push({ ...this.boss.position });
    }

    this.hazards = Hazards.createRoundHazards(
      this._world,
      this.round,
      usedSpawns,
    );
    this.bridges = this._world.findBridgeSpans(usedSpawns);
    this.watchtowers = this._world.findWatchtowerAnchors(usedSpawns, this.bridges);

    if (this.boss && this.boss.alive) {
      this.queueNextBossTelegraphs(this.boss, nextCritters.filter((c) => c.team === "A" && c.alive));
    }

    this.syncGauntletPersistence(heroes);
    this.rollWind();
    this.activePlayerId = this.selectInitialActiveCritter();
    this.phase = "ACTIVE";
    this.phaseTimeRemainingSec = this.turnDurationSec;
    this.tickAccumulatorSec = 0;

    const stageEvents: EngineEvent[] = [
      {
        type: "PHASE_CHANGED",
        phase: "ACTIVE",
        activePlayerId: this.activePlayerId,
      },
    ];
    if (this.boss && this.boss.telegraphs.length > 0) {
      stageEvents.push({
        type: "BOSS_TELEGRAPH_UPDATED",
        bossId: this.boss.id,
        phase: this.boss.phase,
        telegraphs: this.boss.telegraphs.map(cloneTelegraph),
      });
    }
    return stageEvents;
  }

  /**
   * Execute one deterministic Ironback Tortoise Dreadnought turn:
   * resolves queued ground telegraphs whose countdown reached 0 (emitting `BOSS_STRIKE_RESOLVED`
   * with launch origins and arcing trajectories, carving craters, collapsing bridges/watchtowers,
   * detonating nearby barrels, and damaging heroes with Retreat Brace mitigation), settles Boss
   * under gravity, pivots & lumbers toward threats, checks Boss phase escalations & Phase 2
   * reinforcements, and queues next turn's fair 1-turn-warning telegraph rings with true disarmament.
   */
  public executeBossTurn(): EngineEvent[] {
    if (!this.boss || !this.boss.alive || this.phase === "MATCH_OVER") {
      return [];
    }

    const boss = this.boss;
    this.heroTurnsSinceBossAction = 0;
    const events: EngineEvent[] = [];
    const detonating: BossTelegraphZone[] = [];
    const remaining: BossTelegraphZone[] = [];

    for (const zone of boss.telegraphs) {
      const nextTurns = zone.turnsRemaining - 1;
      if (nextTurns <= 0) {
        detonating.push({ ...zone, turnsRemaining: 0 });
      } else {
        remaining.push({ ...zone, turnsRemaining: nextTurns });
      }
    }
    boss.telegraphs = remaining;

    const carveScale = this.mapScale === "grand" ? GRAND_CARVE_MULTIPLIER : 1.0;
    const turrets = getBossTurretPositions(boss);
    const coreOrigin: Vec3 = {
      x: boss.position.x,
      y: Number((boss.position.y + BOSS_BODY_CENTER_Y + 0.6).toFixed(4)),
      z: boss.position.z,
    };
    const strikes: BossStrikeTrajectory[] = [];
    let anyBossCarve = false;

    for (let zIdx = 0; zIdx < detonating.length; zIdx++) {
      const zone = detonating[zIdx];
      if (!zone) continue;

      let originPart: BossStrikeTrajectory["originPart"] = "core";
      let launchOrigin: Vec3 = coreOrigin;
      if (zone.kind === "mortar_barrage") {
        if (boss.leftTurretHp > 0 && (zIdx % 2 === 0 || boss.rightTurretHp <= 0)) {
          originPart = "turret_left";
          launchOrigin = turrets.left;
        } else if (boss.rightTurretHp > 0) {
          originPart = "turret_right";
          launchOrigin = turrets.right;
        }
      } else if (zone.kind === "overdrive_salvo") {
        if (zIdx === 1 && boss.leftTurretHp > 0) {
          originPart = "turret_left";
          launchOrigin = turrets.left;
        } else if (zIdx === 2 && boss.rightTurretHp > 0) {
          originPart = "turret_right";
          launchOrigin = turrets.right;
        }
      }

      const baseCarveR =
        zone.kind === "overdrive_salvo"
          ? 3.4
          : zone.kind === "seismic_slam"
            ? 3.1
            : 2.6;
      const carveOp: CarveOp = {
        shape: "sphere",
        center: { ...zone.position },
        radius: Number((baseCarveR * carveScale).toFixed(4)),
      };
      const dirtyChunks = this._world.applyCarve(carveOp);
      if (dirtyChunks.length > 0) {
        anyBossCarve = true;
        events.push({ type: "TERRAIN_CARVED", op: carveOp, dirtyChunks });
      }

      const preImpactPositions = new Map<string, Vec3>();
      for (const c of this.critters) {
        preImpactPositions.set(c.id, { ...c.position });
      }

      const hitCritterIds: string[] = [];
      // Damage and knock back heroes caught inside the detonating telegraph ring
      for (const target of this.critters) {
        if (!target.alive || target.team !== "A") continue;
        const dx = target.position.x - zone.position.x;
        const dy = target.position.y + CRITTER_HEIGHT_CENTER - zone.position.y;
        const dz = target.position.z - zone.position.z;
        const dist = Math.hypot(dx, dy, dz);
        if (dist > zone.radius) continue;

        hitCritterIds.push(target.id);
        const isDirect = dist <= DIRECT_HIT_RADIUS_M + 0.5;
        const falloff = isDirect
          ? 1.0
          : 0.35 +
            0.65 *
              Math.pow(
                1 -
                  clamp(
                    (dist - (DIRECT_HIT_RADIUS_M + 0.5)) /
                      Math.max(0.01, zone.radius - (DIRECT_HIT_RADIUS_M + 0.5)),
                    0,
                    1,
                  ),
                2,
              );
        const targetStats = computeCritterStats(target.species, target.equipped);
        const rawDmg = Math.round(zone.damage * falloff);
        const mitigated = applyBraceDamageMitigation(rawDmg, target.braced, isDirect);
        const shieldLeft = target.roundShieldRemaining ?? 0;
        const dmg =
          shieldLeft > 0 && mitigated > 0
            ? Math.max(1, Math.round(mitigated * 0.5))
            : mitigated;
        if (shieldLeft > 0 && mitigated > 0) {
          target.roundShieldRemaining = Math.max(0, shieldLeft - 1);
        }
        const bossKbFactor = this.gauntletHeroIds.size <= 1 ? 0.34 : 0.42;
        const kbMag =
          zone.knockback *
          bossKbFactor *
          falloff *
          (1 - targetStats.knockbackResist) *
          getBraceKnockbackMultiplier(target.braced);
        const kbDir = safeNormalizeVec3(
          dist < 0.05
            ? { x: 0, y: 1, z: 0 }
            : { x: dx, y: Math.max(0.45, dy + 0.55), z: dz },
        ) ?? { x: 0, y: 1, z: 0 };
        const kbVel: Vec3 = {
          x: kbDir.x * kbMag,
          y: kbDir.y * kbMag,
          z: kbDir.z * kbMag,
        };
        const settled = settleCritterPosition(
          this._world,
          [],
          target.position,
          kbVel,
          this.waterLevel,
          this.bridges,
          this.watchtowers,
        );
        const fallDmg = computeFallDamage(
          settled.fallDrop,
          targetStats.fallDamageResist,
        );
        const totalDmg = dmg + fallDmg;
        target.position = settled.position;
        target.velocity = { x: 0, y: 0, z: 0 };
        this.geyserCushioned.delete(target.id);
        target.hp = settled.drowned ? 0 : Math.max(0, target.hp - totalDmg);
        if (target.hp <= 0 || settled.drowned || target.position.y <= this.waterLevel) {
          if (settled.drowned || target.position.y <= this.waterLevel) {
            target.position = {
              ...target.position,
              y: Math.min(target.position.y, this.waterLevel),
            };
            events.push(...this.resolveWaterContact(target, null, true));
          } else {
            target.alive = false;
            target.hp = 0;
          }
        }
        this.fallPeakY.set(target.id, target.position.y);
        if (this.isGroundedAt(target.position.x, target.position.y, target.position.z)) {
          this.lastGroundedY.set(target.id, target.position.y);
        }
      }

      strikes.push({
        zoneId: zone.id,
        kind: zone.kind,
        originPart,
        origin: { ...launchOrigin },
        target: { ...zone.position },
        path: buildBossArcPath(launchOrigin, zone.position, 8),
        damage: zone.damage,
        radius: zone.radius,
        carveOp,
        hitCritterIds,
      });

      const syntheticImpact: ImpactEvent = {
        time: 0,
        position: { ...zone.position },
        carveOp,
        damageRadius: zone.radius,
        baseDamage: zone.damage,
        knockback: zone.knockback,
      };
      events.push(
        ...Hazards.resolveBridgeCollapseFromImpacts({
          world: this._world,
          bridges: this.bridges,
          watchtowers: this.watchtowers,
          critters: this.critters,
          shooter: null,
          impacts: [syntheticImpact],
          waterLevel: this.waterLevel,
          turnNumber: this.turnNumber,
          preImpactPositions,
          areTeammates: (a, b) => this.areTeammates(a, b),
          onEnemyKo: () => [],
          onWaterContact: (t, atk) => this.resolveWaterContact(t, atk, true),
        }),
      );
      events.push(
        ...Hazards.resolveWatchtowerCollapseFromImpacts({
          world: this._world,
          watchtowers: this.watchtowers,
          bridges: this.bridges,
          critters: this.critters,
          shooter: null,
          impacts: [syntheticImpact],
          waterLevel: this.waterLevel,
          turnNumber: this.turnNumber,
          preImpactPositions,
          areTeammates: (a, b) => this.areTeammates(a, b),
          onEnemyKo: () => [],
          onWaterContact: (t, atk) => this.resolveWaterContact(t, atk, true),
        }),
      );
      events.push(
        ...Hazards.resolveBarrelChainDetonations({
          world: this._world,
          hazards: this.hazards,
          critters: this.critters,
          shooter: null,
          initialImpacts: [syntheticImpact],
          waterLevel: this.waterLevel,
          preImpactPositions,
          areTeammates: (a, b) => this.areTeammates(a, b),
          onEnemyKo: () => [],
          onWaterContact: (t, atk) => this.resolveWaterContact(t, atk, true),
          cushionedCritterIds: this.geyserCushioned,
          bridges: this.bridges,
          watchtowers: this.watchtowers,
          turnNumber: this.turnNumber,
        }),
      );
    }

    if (anyBossCarve) {
      Hazards.pruneSubmergedHazards(this._world, this.hazards, this.waterLevel);
    }

    if (strikes.length > 0) {
      events.push({
        type: "BOSS_STRIKE_RESOLVED",
        bossId: boss.id,
        phase: boss.phase,
        strikes,
      });
    }

    events.push(...this.settleBossUnderGravity(null));
    if (!boss.alive) {
      return events;
    }

    // Stop early if boss detonations wiped out all heroes
    const aliveHeroes = this.critters.filter((c) => c.team === "A" && c.alive);
    if (aliveHeroes.length === 0) {
      return events;
    }

    // Check HP-driven Boss phase escalation & Phase 2 reinforcement spawn
    events.push(...this.checkBossPhaseTransition());

    // Aim & lumber Boss smoothly toward closest alive hero when dry ground permits
    let closestHero = aliveHeroes[0];
    let closestDist = Infinity;
    for (const h of aliveHeroes) {
      const d = Math.hypot(
        h.position.x - boss.position.x,
        h.position.z - boss.position.z,
      );
      if (d < closestDist) {
        closestDist = d;
        closestHero = h;
      }
    }
    if (!closestHero) {
      return events;
    }
    boss.yaw = Number(
      Math.atan2(
        closestHero.position.x - boss.position.x,
        closestHero.position.z - boss.position.z,
      ).toFixed(4),
    );
    if (closestDist > 8.5) {
      const stepDist = 1.6;
      const nx = clamp(
        boss.position.x + Math.sin(boss.yaw) * stepDist,
        4.0,
        this._world.worldWidth - 4.0,
      );
      const nz = clamp(
        boss.position.z + Math.cos(boss.yaw) * stepDist,
        4.0,
        this._world.worldDepth - 4.0,
      );
      const ny = this._world.getSurfaceY(nx, nz);
      if (
        ny !== null &&
        ny > this.waterLevel + 1.8 &&
        Math.abs(ny - boss.position.y) <= 1.15 &&
        this._world.isSolid(nx, ny - 1.1, nz) &&
        !this._world.isSolid(nx, ny + 1.8, nz) &&
        this._world.sampleNormal(nx, ny, nz).y >= 0.62
      ) {
        boss.position = {
          x: Number(nx.toFixed(3)),
          y: Number(ny.toFixed(3)),
          z: Number(nz.toFixed(3)),
        };
      }
    }

    this.queueNextBossTelegraphs(boss, aliveHeroes);
    events.push({
      type: "BOSS_TELEGRAPH_UPDATED",
      bossId: boss.id,
      phase: boss.phase,
      telegraphs: boss.telegraphs.map(cloneTelegraph),
    });

    return events;
  }

  private queueNextBossTelegraphs(
    boss: BossState,
    aliveHeroes: readonly CritterState[],
  ): void {
    const leadHero = aliveHeroes[0];
    if (!leadHero) return;

    const makeZone = (
      targetPos: Vec3,
      radius: number,
      kind: BossTelegraphZone["kind"],
      damage: number,
      knockback: number,
    ): BossTelegraphZone => {
      this.bossTelegraphCounter += 1;
      const gx = clamp(targetPos.x, 3.0, this._world.worldWidth - 3.0);
      const gz = clamp(targetPos.z, 3.0, this._world.worldDepth - 3.0);
      const sy = this._world.getSurfaceY(gx, gz);
      const gy =
        sy !== null
          ? sy + 0.15
          : Math.max(this.waterLevel + 0.5, targetPos.y);
      return {
        id: `boss-tel-${this.turnNumber}-${this.bossTelegraphCounter}`,
        position: {
          x: Number(gx.toFixed(3)),
          y: Number(gy.toFixed(3)),
          z: Number(gz.toFixed(3)),
        },
        radius,
        kind,
        turnsRemaining: 1,
        damage,
        knockback,
      };
    };

    const leftIntact = boss.leftTurretHp > 0;
    const rightIntact = boss.rightTurretHp > 0;
    const queued: BossTelegraphZone[] = [];

    if (boss.phase === 1) {
      // Phase 1 (100-66% HP): 1 mortar shot per intact turret; breaking BOTH leaves 1 weaker core shot
      if (leftIntact) {
        queued.push(makeZone(leadHero.position, 4.2, "mortar_barrage", 34, 11));
      }
      if (rightIntact) {
        const secondTarget = aliveHeroes[1]
          ? aliveHeroes[1].position
          : leftIntact
            ? {
                x: leadHero.position.x + Math.cos(this.turnNumber * 1.7) * 5.2,
                y: leadHero.position.y,
                z: leadHero.position.z + Math.sin(this.turnNumber * 1.7) * 5.2,
              }
            : leadHero.position;
        queued.push(makeZone(secondTarget, 4.2, "mortar_barrage", 34, 11));
      }
      if (!leftIntact && !rightIntact) {
        queued.push(makeZone(leadHero.position, 3.5, "mortar_barrage", 26, 9));
      }
    } else if (boss.phase === 2) {
      // Phase 2 (65-33% HP): Core Seismic Shell Slam + Crossfire Mortar Volley if a turret remains intact
      queued.push(makeZone(leadHero.position, 5.5, "seismic_slam", 42, 16));
      if (leftIntact || rightIntact) {
        const flankTarget = aliveHeroes[1]
          ? aliveHeroes[1].position
          : {
              x: (leadHero.position.x + boss.position.x) * 0.5,
              y: leadHero.position.y,
              z: (leadHero.position.z + boss.position.z) * 0.5,
            };
        queued.push(makeZone(flankTarget, 4.0, "mortar_barrage", 32, 11));
      }
    } else {
      // Phase 3 (<=32% HP): Core Overdrive Salvo + 1 bonus salvo per intact turret
      queued.push(makeZone(leadHero.position, 4.8, "overdrive_salvo", 46, 15));
      if (leftIntact) {
        const secondBase = aliveHeroes[1]?.position ?? leadHero.position;
        queued.push(
          makeZone(
            {
              x: secondBase.x + Math.cos(this.turnNumber * 1.3 + 0.8) * 4.5,
              y: secondBase.y,
              z: secondBase.z + Math.sin(this.turnNumber * 1.3 + 0.8) * 4.5,
            },
            4.8,
            "overdrive_salvo",
            46,
            15,
          ),
        );
      }
      if (rightIntact) {
        queued.push(
          makeZone(
            {
              x: leadHero.position.x + Math.cos(this.turnNumber * 1.3 - 1.2) * 5.8,
              y: leadHero.position.y,
              z: leadHero.position.z + Math.sin(this.turnNumber * 1.3 - 1.2) * 5.8,
            },
            4.8,
            "overdrive_salvo",
            46,
            15,
          ),
        );
      }
    }

    // Turret-break stagger reduces queued salvo count by 1 (minimum 1) as a tactical reward
    if (boss.staggeredTurns > 0) {
      boss.staggeredTurns = Math.max(0, boss.staggeredTurns - 1);
      if (queued.length > 1) {
        queued.pop();
      }
    }

    boss.telegraphs.push(...queued);
  }

  private settleBossUnderGravity(killer: CritterState | null): EngineEvent[] {
    if (!this.boss || !this.boss.alive) {
      return [];
    }
    const boss = this.boss;
    const bx = boss.position.x;
    const bz = boss.position.z;
    const footOff = 1.1;
    const hasSupport =
      this._world.isSolid(bx, boss.position.y - 0.55, bz) ||
      this._world.isSolid(bx + footOff, boss.position.y - 0.55, bz) ||
      this._world.isSolid(bx - footOff, boss.position.y - 0.55, bz) ||
      this._world.isSolid(bx, boss.position.y - 0.55, bz + footOff) ||
      this._world.isSolid(bx, boss.position.y - 0.55, bz - footOff);
    if (hasSupport) {
      return [];
    }

    // Search straight down for solid ground beneath the Ironback Dreadnought
    let landedY: number | null = null;
    for (let y = boss.position.y - 0.5; y > this.waterLevel; y -= 0.4) {
      if (this._world.isSolid(bx, y, bz)) {
        let lo = y;
        let hi = Math.min(boss.position.y, y + 0.4);
        for (let step = 0; step < 5; step++) {
          const mid = (lo + hi) * 0.5;
          if (this._world.isSolid(bx, mid, bz)) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        landedY = Number(hi.toFixed(3));
        break;
      }
    }

    if (landedY !== null && landedY > this.waterLevel + 0.15) {
      boss.position = { ...boss.position, y: landedY };
      return [];
    }

    // Terrain beneath boss was blasted completely into the ocean -> Boss sinks & is defeated!
    boss.position = { ...boss.position, y: this.waterLevel };
    boss.hp = 0;
    boss.alive = false;
    const out: EngineEvent[] = [
      {
        type: "BOSS_DEFEATED",
        bossId: boss.id,
        position: { ...boss.position },
        killerId: killer?.id ?? null,
      },
    ];
    if (killer && killer.team !== "B") {
      out.push(...this.awardEnemyKo(killer));
    }
    return out;
  }

  /** Carve a protective foxhole capsule once per turn during RETREAT if Burrow Claws are equipped. */
  public applyRetreatBurrow(playerId: string, direction: Vec3): EngineEvent[] {
    if (this.phase !== "RETREAT" || playerId !== this.activePlayerId) {
      return [];
    }
    const critter = this.findCritter(playerId);
    if (!critter || !critter.alive || critter.retreatBurrowUsedThisTurn) {
      return [];
    }
    if (critter.equipped.offense !== "burrow_claws") {
      return [];
    }
    if (
      !this._world.isSolid(
        critter.position.x,
        critter.position.y - 0.55,
        critter.position.z,
      )
    ) {
      return [];
    }
    const normDir = safeNormalizeVec3(direction);
    if (!normDir) {
      return [];
    }

    critter.retreatBurrowUsedThisTurn = true;
    const stats = computeCritterStats(critter.species, critter.equipped);
    const carveScale = this.mapScale === "grand" ? GRAND_CARVE_MULTIPLIER : 1.0;
    const start: Vec3 = {
      x: critter.position.x,
      y: critter.position.y + 0.3,
      z: critter.position.z,
    };
    const end: Vec3 = {
      x: start.x + normDir.x * 2.8 * carveScale,
      y: start.y + normDir.y * 2.8 * carveScale,
      z: start.z + normDir.z * 2.8 * carveScale,
    };
    const op: CarveOp = {
      shape: "capsule",
      center: start,
      end,
      radius: Number((1.25 * stats.carveMultiplier * carveScale).toFixed(4)),
    };
    const dirtyChunks = this._world.applyCarve(op);
    const events: EngineEvent[] = [];
    if (dirtyChunks.length > 0) {
      Hazards.pruneSubmergedHazards(this._world, this.hazards, this.waterLevel);
      events.push({ type: "TERRAIN_CARVED", op, dirtyChunks });
    }

    const grounded = this._world.isSolid(
      critter.position.x,
      critter.position.y - 0.55,
      critter.position.z,
    );
    if (dirtyChunks.length > 0 || grounded) {
      // Tuck critter slightly inside the newly carved burrow within world bounds above water
      let tuckPos: Vec3 = {
        x: clamp(start.x + normDir.x * 1.4, 0.5, this._world.worldWidth - 0.5),
        y: clamp(
          Math.max(this.waterLevel + 0.5, start.y + normDir.y * 1.4),
          this.waterLevel + 0.5,
          this._world.worldHeight + 4,
        ),
        z: clamp(start.z + normDir.z * 1.4, 0.5, this._world.worldDepth - 0.5),
      };
      if (!this._world.isSolid(tuckPos.x, tuckPos.y - 0.8, tuckPos.z)) {
        const settled = settleCritterPosition(
          this._world,
          [],
          tuckPos,
          { x: 0, y: 0, z: 0 },
          this.waterLevel,
        );
        tuckPos = settled.position;
        const fallDmg = this.geyserCushioned.has(playerId)
          ? 0
          : computeFallDamage(settled.fallDrop);
        if (fallDmg > 0) {
          critter.hp = Math.max(0, critter.hp - fallDmg);
          if (critter.hp <= 0) {
            critter.alive = false;
          }
        }
      }
      critter.position = tuckPos;
      this.geyserCushioned.delete(playerId);
      this.fallPeakY.set(playerId, tuckPos.y);

      events.push(...this.collectPodsInRange(critter));
      const hazEvs = Hazards.applyGroundHazardsForCritter(
        this._world,
        this.hazards,
        critter,
        this.thornTriggeredThisTurn,
        this.waterLevel,
        {
          critters: this.critters,
          shooter: critter,
          areTeammates: (a, b) => this.areTeammates(a, b),
          onEnemyDamage: (attacker, damage, source) =>
            this.awardHazardEnemyDamageCoins(attacker, damage, source),
          onEnemyKo: (attacker) => this.awardEnemyKo(attacker),
          onWaterContact: (target, attacker) =>
            this.resolveWaterContact(target, attacker, true),
          settleGeyserLanding: critter.isBot,
          cushionedCritterIds: this.geyserCushioned,
        },
      );
      events.push(...hazEvs);
      if (
        !critter.isBot &&
        hazEvs.some(
          (e) =>
            e.type === "HAZARD_TRIGGERED" && e.hazardType === "steam_geyser",
        )
      ) {
        this.geyserCushioned.add(playerId);
        this.fallPeakY.set(playerId, critter.position.y);
      }
      if (critter.alive && critter.position.y <= this.waterLevel) {
        events.push(...this.resolveWaterContact(critter, null, true));
      }
      if (!critter.alive) {
        critter.hp = 0;
        if (this.checkRoundEnded()) {
          events.push(...this.finishRound());
        } else {
          events.push(...this.enterDraftOrNextTurn());
        }
      } else if (this.checkRoundEnded()) {
        events.push(...this.finishRound());
      }
    }

    return events;
  }

  /** Allow KO'd spectator drone critters to nudge horizontal wind once per turn. */
  public applyDroneNudge(playerId: string, delta: Vec3): EngineEvent[] {
    if (
      this.phase === "MATCH_OVER" ||
      this.phase === "LOBBY" ||
      this.phase === "FINAL_FLOOD"
    ) {
      return [];
    }
    const critter = this.findCritter(playerId);
    if (!critter || critter.alive || critter.droneNudgeUsedThisTurn) {
      return [];
    }
    if (!isFiniteVec3(delta)) {
      return [];
    }
    const horizLen = Math.hypot(delta.x, delta.z);
    if (horizLen < 1e-6) {
      return [];
    }

    critter.droneNudgeUsedThisTurn = true;
    const maxStep = 1.5;
    const scale = Math.min(1, maxStep / horizLen);
    this.wind = clampWind({
      x: this.wind.x + delta.x * scale,
      y: 0,
      z: this.wind.z + delta.z * scale,
    });

    return [{ type: "WIND_NUDGED", playerId, wind: { ...this.wind } }];
  }

  /** Attach a drafted mutation during DRAFT_IF_READY or ROUND_DRAFT, updating stats & Apex synergy. */
  public applyMutationPick(
    playerId: string,
    mutationId: MutationId,
    replaceSlot?: HardpointSlot,
  ): EngineEvent[] {
    if (this.phase !== "DRAFT_IF_READY" && this.phase !== "ROUND_DRAFT") {
      return [];
    }
    const draftIndex = this.pendingDrafts.findIndex(
      (d) => d.playerId === playerId,
    );
    if (draftIndex === -1) {
      return [];
    }
    const draft = this.pendingDrafts[draftIndex];
    if (!draft || !draft.options.includes(mutationId)) {
      return [];
    }
    const critter = this.findCritter(playerId);
    const mutDef = MUTATION_CATALOG[mutationId];
    if (!critter || !mutDef) {
      return [];
    }
    if (replaceSlot !== undefined && replaceSlot !== mutDef.slot) {
      return [];
    }

    const prevStats = computeCritterStats(critter.species, critter.equipped);
    critter.equipped = {
      ...critter.equipped,
      [mutDef.slot]: mutationId,
    };

    critter.apex = computeApexSynergy(critter.equipped);
    const nextStats = computeCritterStats(critter.species, critter.equipped);
    const shieldGain = Math.max(
      0,
      nextStats.roundShieldHits - prevStats.roundShieldHits,
    );
    if (shieldGain > 0) {
      critter.roundShieldRemaining =
        (critter.roundShieldRemaining ?? 0) + shieldGain;
    }
    critter.maxHp = UNIFORM_CRITTER_MAX_HP;
    critter.maxMoveDistance = this.computeMaxMoveDistance(
      critter.species,
      critter.equipped,
    );

    this.pendingDrafts.splice(draftIndex, 1);

    const events: EngineEvent[] = [
      {
        type: "MUTATION_EQUIPPED",
        playerId,
        slot: mutDef.slot,
        mutationId,
        apex: critter.apex,
      },
    ];

    if (this.pendingDrafts.length === 0) {
      if (this.phase === "DRAFT_IF_READY") {
        events.push(...this.advanceToNextTurn());
      } else if (this.phase === "ROUND_DRAFT") {
        events.push(...this.startNextRound());
      }
    }

    return events;
  }

  /** Allow trailing player (or trailing 2v2 team) to use their free draft reroll during ROUND_DRAFT. */
  public applyRerollDraft(playerId: string): EngineEvent[] {
    if (this.phase !== "ROUND_DRAFT" && this.phase !== "DRAFT_IF_READY") {
      return [];
    }
    const idx = this.pendingDrafts.findIndex((d) => d.playerId === playerId);
    if (idx === -1) {
      return [];
    }
    const existing = this.pendingDrafts[idx];
    const critter = this.findCritter(playerId);
    if (!existing || !critter || existing.rerollsRemaining <= 0) {
      return [];
    }

    this.pendingDrafts[idx] = this.buildDraftForPlayer(
      critter,
      existing.rerollsRemaining - 1,
      existing.options,
    );
    return [];
  }

  /** Advance per-turn shot clock and phase countdown timers using a fixed 1/60s accumulator. */
  public tick(dtSec: number): EngineEvent[] {
    if (!Number.isFinite(dtSec) || dtSec <= 0) {
      return [];
    }
    if (this.phase === "MATCH_OVER" || this.phase === "LOBBY") {
      this.tickAccumulatorSec = 0;
      return [];
    }

    const events: EngineEvent[] = [];
    this.tickAccumulatorSec += dtSec;

    while (this.tickAccumulatorSec + 1e-9 >= FIXED_TICK_DT) {
      this.tickAccumulatorSec = Math.max(
        0,
        this.tickAccumulatorSec - FIXED_TICK_DT,
      );

      this.phaseTimeRemainingSec = Math.max(
        0,
        this.phaseTimeRemainingSec - FIXED_TICK_DT,
      );
      if (this.phaseTimeRemainingSec > 0) {
        continue;
      }

      this.tickAccumulatorSec = 0;
      if (this.phase === "ACTIVE") {
        events.push(...this.enterDraftOrNextTurn());
        break;
      }
      if (this.phase === "RESOLVING") {
        events.push(...this.completeResolving());
        break;
      }
      if (this.phase === "RETREAT") {
        events.push(...this.enterDraftOrNextTurn());
        break;
      }
      if (this.phase === "DRAFT_IF_READY" || this.phase === "ROUND_DRAFT") {
        const pendingCopy = [...this.pendingDrafts];
        for (const d of pendingCopy) {
          const critter = this.findCritter(d.playerId);
          const fallback = critter
            ? this.pickTimeoutMutation(critter, d.options)
            : d.options[0];
          if (fallback) {
            events.push(...this.applyMutationPick(d.playerId, fallback));
          } else {
            const idx = this.pendingDrafts.findIndex(
              (item) => item.playerId === d.playerId,
            );
            if (idx !== -1) {
              this.pendingDrafts.splice(idx, 1);
            }
            if (this.pendingDrafts.length === 0) {
              events.push(
                ...(this.phase === "DRAFT_IF_READY"
                  ? this.advanceToNextTurn()
                  : this.startNextRound()),
              );
            }
          }
        }
        break;
      }
    }

    return events;
  }

  /** Return a clean JSON-serializable snapshot of the complete authoritative match state. */
  public getSnapshot(): MatchState {
    const scores: Record<string, number> = {};
    for (const c of this.critters) {
      scores[c.id] = c.score;
    }
    return {
      matchId: this.matchId,
      roomCode: this.roomCode,
      seed: this.config.seed,
      theme: this.currentTheme,
      mode: this.config.mode,
      mapScale: this.mapScale,
      phase: this.phase,
      round: this.round,
      maxRounds: this.maxRounds,
      overdriveGrantedRound: this.overdriveGrantedRound,
      turnNumber: this.turnNumber,
      activeCritterId: this.activePlayerId,
      activePlayerId: this.activePlayerId,
      phaseTimerMs: Math.round(this.phaseTimeRemainingSec * 1000),
      phaseTimeRemainingSec: Number(this.phaseTimeRemainingSec.toFixed(4)),
      waterLevel: this.waterLevel,
      floodTargetWaterLevel: null,
      matchEndReason: this.matchEndReason,
      wind: { ...this.wind },
      critters: this.critters.map(cloneCritter),
      evoPods: this.evoPods.map(clonePod),
      hazards: this.hazards.map(Hazards.cloneHazard),
      bridges: this.bridges.map(cloneBridge),
      watchtowers: this.watchtowers.map(cloneWatchtower),
      boss: this.boss ? cloneBoss(this.boss) : null,
      gauntlet: this.gauntlet ? cloneGauntlet(this.gauntlet) : null,
      ...(this.config.campaignMissionId
        ? { campaignMissionId: this.config.campaignMissionId }
        : {}),
      pendingDrafts: this.pendingDrafts.map(cloneDraft),
      carveLog: this._world.getCarveLog(),
      scores,
      teamScores: { ...this.teamScores },
      winnerId: this.winnerId,
      winnerTeam: this.winnerTeam,
      roundWinners: [...this.roundWinners],
    };
  }

  private isGroundedAt(x: number, y: number, z: number): boolean {
    if (
      this._world.isSolid(x, y - 0.55, z) ||
      this._world.isSolid(x, y - 0.85, z)
    ) {
      return true;
    }
    if (sampleBridgeSupport(x, z, this.bridges, y) !== null) {
      return true;
    }
    return sampleWatchtowerSupport(x, z, this.watchtowers, y) !== null;
  }

  private syncGauntletPersistence(heroes: readonly CritterState[]): void {
    if (!this.gauntlet) return;
    for (const h of heroes) {
      this.gauntlet.persistentMutations[h.id] = { ...h.equipped };
      this.gauntlet.persistentCoins[h.id] = h.coins;
      this.gauntlet.persistentLoadout[h.id] = [...h.loadout];
    }
  }

  private createGauntletEnemyCritter(
    id: string,
    name: string,
    species: CritterState["species"],
    archetype: EnemyArchetypeId,
    seatIndex: number,
    spawn: Vec3,
    stageIndex: number,
  ): CritterState {
    const def = ENEMY_ARCHETYPE_CATALOG[archetype];
    const loadout: GadgetId[] = [...def.preferredLoadout];
    const gadgetCharges = createRoundLoadoutCharges(loadout);
    const equipped: Partial<Record<HardpointSlot, MutationId>> = {};
    if (stageIndex >= 2 && def.preferredMutations[0]) {
      const m0 = def.preferredMutations[0];
      equipped[MUTATION_CATALOG[m0].slot] = m0;
    }
    const apex = computeApexSynergy(equipped);
    const speciesSkillId = SPECIES_CATALOG[species].skillId;
    const speciesSkillCharges =
      SPECIES_SKILL_CATALOG[speciesSkillId].chargesPerRound;
    const minionMaxHp =
      stageIndex <= 1
        ? 48
        : stageIndex === 2
          ? 58
          : stageIndex === 3
            ? 70
            : 60;
    return {
      id,
      name,
      species,
      isBot: true,
      team: "B",
      seatIndex,
      connected: true,
      position: { ...spawn },
      velocity: { x: 0, y: 0, z: 0 },
      yaw: 0,
      pitch: 0,
      hp: minionMaxHp,
      maxHp: minionMaxHp,
      moveStamina: 100,
      maxMoveDistance: this.computeMaxMoveDistance(species, equipped),
      alive: true,
      evoCharge: 0,
      pendingEvoDraft: false,
      equipped,
      apex,
      coins: 0,
      loadout,
      gadgetCharges,
      overdriveGadget: null,
      speciesSkillId,
      speciesSkillCharges,
      mendBrewPurchasedThisRound: 0,
      kills: 0,
      damageDealt: 0,
      podsCollected: 0,
      score: 0,
      droneNudgeUsedThisTurn: false,
      retreatBurrowUsedThisTurn: false,
      skyBomberDropUsedThisTurn: false,
      grappleUsedThisTurn: false,
      braced: false,
      archetype,
      colorIndex: seatIndex % DEFAULT_COLORS.length,
      color: def.accentColor,
    };
  }

  private createStageBoss(
    heroSpawns: readonly Vec3[],
    heroCount: number,
  ): BossState {
    const bossPos = this._world.findBossSpawnPoint(heroSpawns);
    const firstHero = heroSpawns[0];
    const yaw = firstHero
      ? Math.atan2(firstHero.x - bossPos.x, firstHero.z - bossPos.z)
      : 0;
    const override = this.config.campaignBossOverride;
    const maxHp = override
      ? Math.max(120, Math.round(override.maxHp))
      : heroCount >= 2
        ? BOSS_COOP_MAX_HP
        : BOSS_SOLO_MAX_HP;
    const turretHp = override
      ? Math.max(30, Math.round(override.turretHp))
      : BOSS_TURRET_MAX_HP;
    return {
      id: "boss-ironback-dreadnought",
      name: override?.name ?? BOSS_NAME,
      position: bossPos,
      yaw: Number(yaw.toFixed(4)),
      radius: BOSS_BODY_RADIUS,
      hp: maxHp,
      maxHp,
      phase: 1,
      leftTurretHp: turretHp,
      leftTurretMaxHp: turretHp,
      rightTurretHp: turretHp,
      rightTurretMaxHp: turretHp,
      vulnerable: false,
      staggeredTurns: 0,
      alive: true,
      ...(override?.accentColor ? { accentColor: override.accentColor } : {}),
      telegraphs: [],
    };
  }

  private getCombatBonusForPlayer(playerId: string): MatchCombatBonusProfile | null {
    return this.config.playerCombatBonuses?.[playerId] ?? null;
  }

  private applyPlayerSeedPvEModifiers(
    critter: CritterState,
    seed: MatchPlayerSeed,
  ): void {
    if (
      seed.hpScale !== undefined &&
      Number.isFinite(seed.hpScale) &&
      seed.hpScale > 0 &&
      Math.abs(seed.hpScale - 1.0) > 0.001
    ) {
      const scaledHp = Math.max(35, Math.round(critter.maxHp * seed.hpScale));
      critter.maxHp = scaledHp;
      critter.hp = scaledHp;
    }
    if (seed.startingMutations && seed.startingMutations.length > 0) {
      for (const mutId of seed.startingMutations) {
        const mutDef = MUTATION_CATALOG[mutId];
        if (mutDef) {
          critter.equipped[mutDef.slot] = mutId;
        }
      }
      critter.apex = computeApexSynergy(critter.equipped);
      critter.maxMoveDistance = this.computeMaxMoveDistance(
        critter.species,
        critter.equipped,
      );
    }

    const bonus = this.getCombatBonusForPlayer(critter.id);
    if (!bonus) return;
    if (bonus.bonusMaxHp > 0) {
      critter.maxHp += bonus.bonusMaxHp;
      critter.hp = critter.maxHp;
    }
    if (bonus.firstHitArmorPct >= 0.08) {
      critter.roundShieldRemaining = Math.max(critter.roundShieldRemaining ?? 0, 1);
    }
    for (const gid of critter.loadout) {
      const tier = bonus.forgeLevels[gid as StandardGadgetId] ?? 1;
      const extraCharges = getForgeBonusForTier(tier).extraCharges;
      const current = critter.gadgetCharges[gid];
      if (extraCharges > 0 && typeof current === "number" && current > 0) {
        critter.gadgetCharges[gid] = current + extraCharges;
      }
    }
  }

  private checkBossPhaseTransition(): EngineEvent[] {
    if (!this.boss || !this.boss.alive) {
      return [];
    }
    const boss = this.boss;
    const hpRatio = boss.maxHp > 0 ? boss.hp / boss.maxHp : 0;
    const targetPhase: BossPhase =
      hpRatio <= 0.32 ? 3 : hpRatio <= 0.65 ? 2 : 1;
    if (targetPhase <= boss.phase) {
      return [];
    }

    const events: EngineEvent[] = [];
    const prevPhase = boss.phase;
    boss.phase = targetPhase;

    const spawnedReinforcementIds: string[] = [];
    if (prevPhase < 2 && targetPhase >= 2 && !this.bossPhase2Spawned) {
      this.bossPhase2Spawned = true;
      const heroCount = Math.max(1, this.gauntletHeroIds.size);
      const reinforceCount = heroCount >= 2 ? 2 : 1;
      const stageSpec = getGauntletStageSpec(4);
      const dryPts = this._world.findDrySurfacePoints(
        reinforceCount + 4,
        this.waterLevel,
        this.mapScale === "grand" ? 12.0 : 6.0,
        this.turnNumber * 131 + 404,
      );
      const validPts = dryPts.filter((pt) => {
        if (
          Math.hypot(
            pt.x - boss.position.x,
            pt.y - boss.position.y,
            pt.z - boss.position.z,
          ) < 5.0
        ) {
          return false;
        }
        return this.critters.every(
          (c) =>
            !c.alive ||
            Math.hypot(
              pt.x - c.position.x,
              pt.y - c.position.y,
              pt.z - c.position.z,
            ) >= 4.0,
        );
      });
      for (let i = 0; i < reinforceCount; i++) {
        const spec = stageSpec.enemies[i % stageSpec.enemies.length];
        const pt = validPts[i] ?? dryPts[i];
        if (!spec || !pt) continue;
        const reinforceId = `boss-reinforce-p2-${i + 1}`;
        const enemy = this.createGauntletEnemyCritter(
          reinforceId,
          spec.name,
          spec.species,
          spec.archetype,
          this.critters.length,
          pt,
          4,
        );
        this.critters.push(enemy);
        this.fallPeakY.set(enemy.id, pt.y);
        spawnedReinforcementIds.push(enemy.id);
      }
    }

    events.push({
      type: "BOSS_PHASE_CHANGED",
      bossId: boss.id,
      phase: boss.phase,
      hp: boss.hp,
      maxHp: boss.maxHp,
      ...(spawnedReinforcementIds.length > 0
        ? { spawnedReinforcementIds }
        : {}),
    });

    return events;
  }

  private awardCoins(
    critter: CritterState,
    amount: number,
    reason: string,
  ): EngineEvent {
    const mult = SPECIES_CATALOG[critter.species].coinBonusMult ?? 1.0;
    const finalAmount = Math.max(0, Math.round(amount * mult));
    critter.coins += finalAmount;
    return {
      type: "COINS_EARNED",
      playerId: critter.id,
      amount: finalAmount,
      reason,
      newBalance: critter.coins,
    };
  }

  private awardHazardEnemyDamageCoins(
    attacker: CritterState,
    damage: number,
    source: "spark_mine" | "blast_barrel" | "thorn_patch",
  ): EngineEvent[] {
    const events: EngineEvent[] = [];
    if (damage > 0) {
      const dmgCoins = Math.max(5, Math.floor(damage / 3));
      events.push(this.awardCoins(attacker, dmgCoins, "enemy_damage"));
    }
    if (source === "blast_barrel") {
      events.push(
        this.awardCoins(attacker, COINS_BARREL_CHAIN_HIT, "barrel_chain_hit"),
      );
    }
    return events;
  }

  private computeMaxMoveDistance(
    species: CritterState["species"],
    equipped: Partial<Record<HardpointSlot, MutationId>>,
  ): number {
    return computeSharedMaxMoveDistance(this.mapScale, species, equipped);
  }

  private computeRetreatMoveDistance(
    species: CritterState["species"],
    equipped: Partial<Record<HardpointSlot, MutationId>>,
  ): number {
    return computeSharedRetreatMoveDistance(this.mapScale, species, equipped);
  }

  private pickKoScenario(isWaterKo: boolean): KoScenarioId {
    if (isWaterKo) {
      return "rubber_ducky_float";
    }
    if (this.koScenarioDeck.length === 0) {
      const deck: KoScenarioId[] = [...LAND_KO_SCENARIOS];
      for (let i = deck.length - 1; i > 0; i--) {
        const j = Math.floor(this.rng() * (i + 1));
        const a = deck[i];
        const b = deck[j];
        if (a !== undefined && b !== undefined) {
          deck[i] = b;
          deck[j] = a;
        }
      }
      if (
        this.lastKoScenario !== null &&
        deck.length > 1 &&
        deck[0] === this.lastKoScenario
      ) {
        const swap = deck[1];
        if (swap !== undefined) {
          deck[1] = deck[0];
          deck[0] = swap;
        }
      }
      this.koScenarioDeck = deck;
    }
    const chosen = this.koScenarioDeck.shift() ?? "stratosphere_yeet";
    this.lastKoScenario = chosen;
    return chosen;
  }

  private resolveWaterContact(
    critter: CritterState,
    attacker?: CritterState | null,
    emitEngulfedEvent = false,
  ): EngineEvent[] {
    if (!critter.alive || critter.position.y > this.waterLevel) {
      return [];
    }
    this.geyserCushioned.delete(critter.id);
    critter.alive = false;
    critter.hp = 0;
    const out: EngineEvent[] = [];
    if (emitEngulfedEvent) {
      out.push({
        type: "CRITTER_ENGULFED",
        playerId: critter.id,
        position: { ...critter.position },
        waterLevel: this.waterLevel,
      });
    }
    if (
      attacker &&
      attacker.id !== critter.id &&
      !this.areTeammates(attacker, critter)
    ) {
      out.push(...this.awardEnemyKo(attacker));
    }
    return out;
  }

  private initializeCritters(): void {
    const centerX = this._world.centerX;
    const centerZ = this._world.centerZ;
    this.fallPeakY.clear();
    this.lastGroundedY.clear();
    this.geyserCushioned.clear();
    this.gauntletHeroIds.clear();
    this.boss = null;
    this.bossPhase2Spawned = false;

    if (this.config.mode === "gauntlet" && this.gauntlet) {
      const stageSpec = getGauntletStageSpec(this.gauntlet.stageIndex);
      const explicitEnemies = this.config.players.filter(
        (p) => p.team === "B" || p.team === 1,
      );
      const heroSeeds = this.config.players.filter(
        (p) => p.team !== "B" && p.team !== 1,
      );
      const effectiveHeroSeeds =
        heroSeeds.length > 0 ? heroSeeds : this.config.players.slice(0, 1);
      const heroCount = Math.max(1, effectiveHeroSeeds.length);

      const autoEnemySpecs =
        explicitEnemies.length > 0
          ? []
          : stageSpec.hasBoss
            ? heroCount >= 2
              ? stageSpec.enemies.slice(0, 1)
              : []
            : stageSpec.enemies.slice(0, heroCount >= 2 ? 3 : 2);

      const totalCount =
        effectiveHeroSeeds.length +
        explicitEnemies.length +
        autoEnemySpecs.length;
      const spawns = this._world.findSpawnPoints(Math.max(4, totalCount));
      const nextCritters: CritterState[] = [];

      for (let i = 0; i < effectiveHeroSeeds.length; i++) {
        const p = effectiveHeroSeeds[i];
        if (!p) continue;
        const spawn = spawns[i] ?? { x: centerX + i * 2, y: 10.0, z: centerZ };
        const startingKit = validateAndBuildStartingLoadout(
          p.startingLoadout,
          this.startingCoins,
        );
        const speciesSkillId = SPECIES_CATALOG[p.species].skillId;
        const speciesSkillCharges =
          SPECIES_SKILL_CATALOG[speciesSkillId].chargesPerRound;
        this.fallPeakY.set(p.id, spawn.y);
        this.lastGroundedY.set(p.id, spawn.y);
        this.gauntletHeroIds.add(p.id);
        const heroCritter: CritterState = {
          id: p.id,
          name: p.name,
          species: p.species,
          isBot: p.isBot ?? false,
          team: "A",
          seatIndex: i,
          connected: true,
          position: { ...spawn },
          velocity: { x: 0, y: 0, z: 0 },
          yaw: 0,
          pitch: 0,
          hp: UNIFORM_CRITTER_MAX_HP,
          maxHp: UNIFORM_CRITTER_MAX_HP,
          moveStamina: 100,
          maxMoveDistance: this.computeMaxMoveDistance(p.species, {}),
          alive: true,
          evoCharge: 0,
          pendingEvoDraft: false,
          equipped: {},
          apex: null,
          coins: startingKit.remainingCoins,
          loadout: startingKit.loadout,
          gadgetCharges: startingKit.gadgetCharges,
          overdriveGadget: null,
          speciesSkillId,
          speciesSkillCharges,
          mendBrewPurchasedThisRound: startingKit.mendBrewPurchased,
          kills: 0,
          damageDealt: 0,
          podsCollected: 0,
          score: 0,
          droneNudgeUsedThisTurn: false,
          retreatBurrowUsedThisTurn: false,
          skyBomberDropUsedThisTurn: false,
          grappleUsedThisTurn: false,
          braced: false,
          ...(p.archetype ? { archetype: p.archetype } : {}),
          colorIndex: i,
          color: p.color ?? DEFAULT_COLORS[i % DEFAULT_COLORS.length] ?? "#e67e22",
        };
        this.applyPlayerSeedPvEModifiers(heroCritter, p);
        nextCritters.push(heroCritter);
      }

      for (let j = 0; j < explicitEnemies.length; j++) {
        const p = explicitEnemies[j];
        if (!p) continue;
        const spawn = spawns[effectiveHeroSeeds.length + j] ?? {
          x: centerX - 10 + j * 3,
          y: 10.0,
          z: centerZ + 10,
        };
        const archetype = p.archetype ?? "guild_sapper";
        const enemy = this.createGauntletEnemyCritter(
          p.id,
          p.name,
          p.species,
          archetype,
          nextCritters.length,
          spawn,
          this.gauntlet.stageIndex,
        );
        if (p.color) enemy.color = p.color;
        this.applyPlayerSeedPvEModifiers(enemy, p);
        this.fallPeakY.set(enemy.id, spawn.y);
        nextCritters.push(enemy);
      }

      for (let k = 0; k < autoEnemySpecs.length; k++) {
        const spec = autoEnemySpecs[k];
        if (!spec) continue;
        const spawn = spawns[effectiveHeroSeeds.length + k] ?? {
          x: centerX - 10 + k * 3,
          y: 10.0,
          z: centerZ + 10,
        };
        const enemy = this.createGauntletEnemyCritter(
          `gauntlet-s${this.gauntlet.stageIndex}-e${k + 1}`,
          spec.name,
          spec.species,
          spec.archetype,
          nextCritters.length,
          spawn,
          this.gauntlet.stageIndex,
        );
        this.fallPeakY.set(enemy.id, spawn.y);
        nextCritters.push(enemy);
      }

      this.critters = nextCritters;
      const usedSpawns: Vec3[] = nextCritters.map((c) => ({ ...c.position }));

      if (stageSpec.hasBoss) {
        this.boss = this.createStageBoss(usedSpawns, heroCount);
        usedSpawns.push({ ...this.boss.position });
      }

      this.syncGauntletPersistence(
        this.critters.filter((c) => this.gauntletHeroIds.has(c.id)),
      );
      this.hazards = Hazards.createRoundHazards(
        this._world,
        this.round,
        usedSpawns,
      );
      this.bridges = this._world.findBridgeSpans(usedSpawns);
      this.watchtowers = this._world.findWatchtowerAnchors(usedSpawns, this.bridges);
      if (this.boss && this.boss.alive) {
        this.queueNextBossTelegraphs(
          this.boss,
          this.critters.filter((c) => c.team === "A" && c.alive),
        );
      }
      if (this.config.campaignMissionId) {
        this.spawnCampaignGoldenSupplyCache(usedSpawns);
      }
      this.thornTriggeredThisTurn.clear();
      this.roundKills.clear();
      return;
    }

    const spawns = this._world.findSpawnPoints(this.config.players.length);
    this.critters = this.config.players.map((p, idx) => {
      const spawn = spawns[idx] ?? { x: centerX + idx, y: 10.0, z: centerZ };
      const team = normalizeTeam(this.config.mode, p.team, idx);
      const startingKit = validateAndBuildStartingLoadout(
        p.startingLoadout,
        this.startingCoins,
      );
      const speciesSkillId = SPECIES_CATALOG[p.species].skillId;
      const speciesSkillCharges =
        SPECIES_SKILL_CATALOG[speciesSkillId].chargesPerRound;
      this.fallPeakY.set(p.id, spawn.y);
      this.lastGroundedY.set(p.id, spawn.y);
      const critter: CritterState = {
        id: p.id,
        name: p.name,
        species: p.species,
        isBot: p.isBot ?? false,
        team,
        seatIndex: idx,
        connected: true,
        position: { ...spawn },
        velocity: { x: 0, y: 0, z: 0 },
        yaw: 0,
        pitch: 0,
        hp: UNIFORM_CRITTER_MAX_HP,
        maxHp: UNIFORM_CRITTER_MAX_HP,
        moveStamina: 100,
        maxMoveDistance: this.computeMaxMoveDistance(p.species, {}),
        alive: true,
        evoCharge: 0,
        pendingEvoDraft: false,
        equipped: {},
        apex: null,
        coins: startingKit.remainingCoins,
        loadout: startingKit.loadout,
        gadgetCharges: startingKit.gadgetCharges,
        overdriveGadget: null,
        speciesSkillId,
        speciesSkillCharges,
        mendBrewPurchasedThisRound: startingKit.mendBrewPurchased,
        kills: 0,
        damageDealt: 0,
        podsCollected: 0,
        score: 0,
        droneNudgeUsedThisTurn: false,
        retreatBurrowUsedThisTurn: false,
        skyBomberDropUsedThisTurn: false,
        grappleUsedThisTurn: false,
        braced: false,
        ...(p.archetype ? { archetype: p.archetype } : {}),
        colorIndex: idx,
        color: p.color ?? DEFAULT_COLORS[idx % DEFAULT_COLORS.length] ?? "#e67e22",
      };
      this.applyPlayerSeedPvEModifiers(critter, p);
      return critter;
    });
    this.hazards = Hazards.createRoundHazards(this._world, this.round, spawns);
    this.bridges = this._world.findBridgeSpans(spawns);
    this.watchtowers = this._world.findWatchtowerAnchors(spawns, this.bridges);
    if (this.config.campaignMissionId) {
      this.spawnCampaignGoldenSupplyCache(spawns);
    }
    this.thornTriggeredThisTurn.clear();
    this.roundKills.clear();
  }

  /**
   * Spawn a gleaming Golden Forge Alloy Supply Cache on Story Campaign islands (PvE-only)
   * so every Campaign battle offers an optional mid-island tactical cache to grab or snipe.
   */
  private spawnCampaignGoldenSupplyCache(avoidPoints: readonly Vec3[]): void {
    const candidates = this._world.findDrySurfacePoints(
      10,
      this.waterLevel,
      this.mapScale === "grand" ? 8.0 : 4.5,
      this.config.seed + this.round * 733 + 91,
    );
    const valid = candidates.filter((pt) => {
      if (pt.y <= this.waterLevel + 1.0) return false;
      for (const a of avoidPoints) {
        if (Math.hypot(pt.x - a.x, pt.z - a.z) < 3.6) return false;
      }
      return true;
    });
    const chosen = valid[0] ?? candidates.find((pt) => pt.y > this.waterLevel + 0.9);
    if (!chosen) return;
    this.podCounter += 1;
    this.evoPods.push({
      id: `campaign-cache-r${this.round}-${this.podCounter}`,
      position: { x: chosen.x, y: chosen.y + 0.35, z: chosen.z },
      collected: false,
      spawnedAtTurn: 0,
      parachuting: false,
      kind: "coin_cache",
    });
  }

  private findCritter(id: string): CritterState | undefined {
    return this.critters.find((c) => c.id === id);
  }

  private areTeammates(a: CritterState, b: CritterState): boolean {
    return (
      (this.config.mode === "2v2" || this.config.mode === "gauntlet") &&
      a.team !== null &&
      b.team !== null &&
      a.team === b.team
    );
  }

  private awardEnemyKo(attacker: CritterState): EngineEvent[] {
    attacker.kills += 1;
    this.roundKills.set(
      attacker.id,
      (this.roundKills.get(attacker.id) ?? 0) + 1,
    );
    attacker.score += 1;
    if (
      (this.config.mode === "2v2" || this.config.mode === "gauntlet") &&
      attacker.team
    ) {
      this.teamScores[attacker.team] += 1;
    }
    attacker.evoCharge = Math.min(100, attacker.evoCharge + 50);
    if (attacker.evoCharge >= 100) {
      attacker.pendingEvoDraft = true;
    }
    return [this.awardCoins(attacker, COINS_ENEMY_KO, "enemy_ko")];
  }

  private enforceMinimumBreeze(wind: Vec3): Vec3 {
    const spec = getBiomeMapSpec(this.currentTheme);
    const maxW = Math.max(spec.windMax, MAX_WIND_SPEED);
    const minW = Math.max(MIN_WIND_SPEED, spec.windMin);
    const horizLen = Math.hypot(wind.x, wind.z);
    if (horizLen <= maxW && horizLen >= minW) {
      return {
        x: Number(wind.x.toFixed(4)),
        y: 0,
        z: Number(wind.z.toFixed(4)),
      };
    }
    const target = horizLen > maxW ? maxW : minW;
    const angle =
      horizLen > 1e-4 ? Math.atan2(wind.z, wind.x) : this.rng() * Math.PI * 2;
    return {
      x: Number((Math.cos(angle) * target).toFixed(4)),
      y: 0,
      z: Number((Math.sin(angle) * target).toFixed(4)),
    };
  }

  private rollWind(): void {
    if (this.config.fixedWind && isFiniteVec3(this.config.fixedWind)) {
      this.wind = { ...this.config.fixedWind };
      return;
    }
    const spec = getBiomeMapSpec(this.currentTheme);
    const angle = this.rng() * Math.PI * 2;
    const highWindsMult = this.config.campaignMutators?.includes("high_winds")
      ? 1.35
      : 1.0;
    const speed =
      (spec.windMin + this.rng() * Math.max(0.2, spec.windMax - spec.windMin)) *
      highWindsMult;
    this.wind = {
      x: Number((Math.cos(angle) * speed).toFixed(4)),
      y: 0,
      z: Number((Math.sin(angle) * speed).toFixed(4)),
    };
  }

  private shiftWindSlightly(): void {
    if (this.config.fixedWind && isFiniteVec3(this.config.fixedWind)) {
      this.wind = { ...this.config.fixedWind };
      return;
    }
    const spec = getBiomeMapSpec(this.currentTheme);
    const dx = (this.rng() * 2 - 1) * spec.windShiftMax;
    const dz = (this.rng() * 2 - 1) * spec.windShiftMax;
    this.wind = this.enforceMinimumBreeze({
      x: this.wind.x + dx,
      y: 0,
      z: this.wind.z + dz,
    });
  }

  private selectInitialActiveCritter(): string | null {
    if (this.critters.length === 0) {
      return null;
    }
    if (this.config.mode === "2v2" || this.config.mode === "gauntlet") {
      this.teamCursor = { A: 0, B: 0 };
      const startTeam: TeamId =
        this.config.mode === "gauntlet"
          ? "A"
          : (this.round - 1) % 2 === 0
            ? "A"
            : "B";
      const orderedTeams: TeamId[] =
        startTeam === "A" ? ["A", "B"] : ["B", "A"];
      for (const team of orderedTeams) {
        const members = this.critters.filter((c) => c.team === team);
        if (members.length === 0) continue;
        const memberOffset =
          this.config.mode === "gauntlet"
            ? 0
            : Math.floor((this.round - 1) / 2) % members.length;
        for (let step = 0; step < members.length; step++) {
          const idxInTeam = (memberOffset + step) % members.length;
          const candidate = members[idxInTeam];
          if (candidate?.alive) {
            this.teamCursor[team] = (idxInTeam + 1) % members.length;
            this.lastTeamTurn = team;
            return candidate.id;
          }
        }
      }
      return null;
    }

    const startOffset =
      ((this.round - 1) % this.critters.length + this.critters.length) %
      this.critters.length;
    for (let step = 0; step < this.critters.length; step++) {
      const idx = (startOffset + step) % this.critters.length;
      const candidate = this.critters[idx];
      if (candidate?.alive) {
        this.ffaCursor = idx;
        return candidate.id;
      }
    }
    return null;
  }

  /**
   * Select next active critter.
   * Review Focus #3: In 2v2 & Gauntlet modes, strictly alternates Team A <-> Team B turns
   * with per-team round-robin cursors even when one team has fewer alive critters.
   */
  private selectNextActiveCritter(): string | null {
    if (this.config.mode === "2v2" || this.config.mode === "gauntlet") {
      const nextTeam: TeamId = this.lastTeamTurn === "A" ? "B" : "A";
      const candidateTeams: TeamId[] = [nextTeam, nextTeam === "A" ? "B" : "A"];

      for (const team of candidateTeams) {
        const members = this.critters.filter((c) => c.team === team);
        if (members.length === 0) continue;
        const start = this.teamCursor[team] % members.length;
        for (let offset = 0; offset < members.length; offset++) {
          const idx = (start + offset) % members.length;
          const member = members[idx];
          if (member && member.alive) {
            this.teamCursor[team] = (idx + 1) % members.length;
            this.lastTeamTurn = team;
            return member.id;
          }
        }
      }
      return null;
    }

    const count = this.critters.length;
    for (let offset = 1; offset <= count; offset++) {
      const idx = (this.ffaCursor + offset) % count;
      const cand = this.critters[idx];
      if (cand && cand.alive) {
        this.ffaCursor = idx;
        return cand.id;
      }
    }
    return null;
  }

  private grantPodBonusGadget(
    critter: CritterState,
    candidate: GadgetId,
    events: EngineEvent[],
  ): GadgetId | null {
    if (candidate !== "mend_brew") {
      if (critter.loadout.includes(candidate)) {
        const prev = critter.gadgetCharges[candidate];
        if (prev !== null) {
          critter.gadgetCharges[candidate] = prev + 1;
          return candidate;
        }
      } else if (critter.loadout.length < MAX_LOADOUT_SLOTS) {
        critter.loadout.push(candidate);
        critter.gadgetCharges[candidate] =
          GADGET_CATALOG[candidate].startingCharges === null ? null : 1;
        return candidate;
      }
    }

    // Loadout full (or candidate is unlimited/mend_brew) -> increment an owned non-potion limited gadget
    const ownedLimited = critter.loadout.filter(
      (id) => id !== "mend_brew" && GADGET_CATALOG[id].startingCharges !== null,
    );
    if (ownedLimited.length > 0) {
      const chosen =
        ownedLimited[Math.floor(this.rng() * ownedLimited.length)] ??
        ownedLimited[0];
      if (chosen) {
        critter.gadgetCharges[chosen] =
          (critter.gadgetCharges[chosen] ?? 0) + 1;
        return chosen;
      }
    }

    // All owned gadgets are unlimited -> grant +15 extra Siege Coins!
    events.push(
      this.awardCoins(
        critter,
        COINS_UNLIMITED_POD_FALLBACK,
        "pod_bonus_coins",
      ),
    );
    return null;
  }

  private collectPodsInRange(critter: CritterState): EngineEvent[] {
    const events: EngineEvent[] = [];
    const magnet = SPECIES_CATALOG[critter.species].podMagnetRadius;
    const superGadgetPool: readonly GadgetId[] = [
      "gravity_mine",
      "shock_magnet",
      "spore_burst",
      "burrow_bore",
    ];

    for (const pod of this.evoPods) {
      if (pod.collected) continue;
      const dist = Math.hypot(
        critter.position.x - pod.position.x,
        critter.position.y - pod.position.y,
        critter.position.z - pod.position.z,
      );
      if (dist <= magnet) {
        pod.collected = true;
        critter.podsCollected += 1;
        const kind = pod.kind ?? "evo_dna";

        if (kind === "coin_cache") {
          events.push({
            type: "EVO_POD_COLLECTED",
            playerId: critter.id,
            podId: pod.id,
            bonusGadget: null,
            podKind: "coin_cache",
            healedHp: 0,
          });
          events.push(
            this.awardCoins(critter, COINS_CACHE_POD, "coin_cache"),
          );
          continue;
        }

        if (kind === "super_gadget") {
          critter.evoCharge = Math.min(100, critter.evoCharge + 25);
          if (critter.evoCharge >= 100) {
            critter.pendingEvoDraft = true;
          }
          const candidate =
            superGadgetPool[Math.floor(this.rng() * superGadgetPool.length)] ??
            "gravity_mine";
          const extraEvents: EngineEvent[] = [];
          const bonusGadget = this.grantPodBonusGadget(
            critter,
            candidate,
            extraEvents,
          );
          events.push({
            type: "EVO_POD_COLLECTED",
            playerId: critter.id,
            podId: pod.id,
            bonusGadget,
            podKind: "super_gadget",
            healedHp: 0,
          });
          events.push(
            this.awardCoins(critter, COINS_POD_COLLECTED, "pod_collected"),
          );
          events.push(...extraEvents);
          continue;
        }

        critter.evoCharge = Math.min(100, critter.evoCharge + 50);
        if (critter.evoCharge >= 100) {
          critter.pendingEvoDraft = true;
        }

        const pool: GadgetId[] = [
          ...STANDARD_LIMITED_GADGETS,
          ...this.unlockedBonusGadgets,
        ];
        const candidate =
          pool[Math.floor(this.rng() * pool.length)] ?? "spore_burst";
        const extraEvents: EngineEvent[] = [];
        const bonusGadget = this.grantPodBonusGadget(
          critter,
          candidate,
          extraEvents,
        );

        events.push({
          type: "EVO_POD_COLLECTED",
          playerId: critter.id,
          podId: pod.id,
          bonusGadget,
          podKind: "evo_dna",
          healedHp: 0,
        });
        events.push(
          this.awardCoins(critter, COINS_POD_COLLECTED, "pod_collected"),
        );
        events.push(...extraEvents);
      }
    }

    if (this.evoPods.some((p) => p.collected)) {
      this.evoPods = this.evoPods.filter((p) => !p.collected);
    }

    return events;
  }

  private applySimulationOutcome(
    shooter: CritterState,
    source:
      | { kind: "gadget"; gadgetId: GadgetId }
      | {
          kind: "species_skill";
          skillId: SpeciesSkillId;
          origin: Vec3;
          destination?: Vec3;
        },
    simulation: ShotSimulationResult,
  ): EngineEvent[] {
    const events: EngineEvent[] = [];
    const preImpactPositions = new Map<string, Vec3>();
    for (const c of this.critters) {
      preImpactPositions.set(c.id, { ...c.position });
    }

    let anyTerrainCarve = false;
    for (const op of simulation.carveOps) {
      const dirtyChunks = this._world.applyCarve(op);
      if (dirtyChunks.length > 0) {
        anyTerrainCarve = true;
        events.push({ type: "TERRAIN_CARVED", op, dirtyChunks });
      }
    }

    const resolvedHits: CritterHitResult[] = [];

    for (const hit of simulation.hits) {
      const resolvedHit: CritterHitResult = {
        ...hit,
        knockbackVelocity: { ...hit.knockbackVelocity },
        newPosition: { ...hit.newPosition },
        ...(hit.knockbackPath
          ? { knockbackPath: hit.knockbackPath.map((pt) => ({ ...pt })) }
          : {}),
      };
      resolvedHits.push(resolvedHit);

      const target = this.findCritter(hit.critterId);
      if (!target) continue;

      target.position = { ...hit.newPosition };
      this.geyserCushioned.delete(target.id);

      const isSelf = target.id === shooter.id;
      const isFriendly = !isSelf && this.areTeammates(shooter, target);
      const creditAttacker = !isSelf && !isFriendly ? shooter : null;

      const isSoloGauntlet =
        this.config.mode === "gauntlet" && this.gauntletHeroIds.size <= 1;
      let adjustedDamage = hit.damage;
      const shooterBonus = this.getCombatBonusForPlayer(shooter.id);
      if (shooterBonus && !isSelf && !isFriendly && !hit.drowned && adjustedDamage > 0) {
        const dmgMult =
          source.kind === "gadget"
            ? computeForgedGadgetDamageMult(source.gadgetId, shooterBonus)
            : 1 + shooterBonus.damageBonusPct;
        adjustedDamage = Math.max(1, Math.round(adjustedDamage * dmgMult));
      }
      if (this.config.mode === "gauntlet" && !isSelf && !isFriendly && !hit.drowned && adjustedDamage > 0) {
        const stageIdx = this.gauntlet?.stageIndex ?? 1;
        if (shooter.team === "B" && target.team === "A") {
          const baseScale = stageIdx <= 1 ? 0.48 : stageIdx === 2 ? 0.58 : 0.7;
          const minionScale = isSoloGauntlet ? baseScale * 0.78 : baseScale;
          adjustedDamage = Math.max(1, Math.round(adjustedDamage * minionScale));
        } else if (shooter.team === "A" && target.team === "B") {
          adjustedDamage = Math.max(
            1,
            Math.round(adjustedDamage * (isSoloGauntlet ? 1.45 : 1.28)),
          );
        }
      }
      if (adjustedDamage !== hit.damage) {
        resolvedHit.damage = adjustedDamage;
        resolvedHit.newHp = Math.max(0, target.hp - adjustedDamage);
        resolvedHit.knockedOut = resolvedHit.newHp <= 0;
      }

      if ((target.roundShieldRemaining ?? 0) > 0 && adjustedDamage > 0) {
        target.roundShieldRemaining = Math.max(
          0,
          (target.roundShieldRemaining ?? 0) - 1,
        );
      }

      const totalCreditDamage = adjustedDamage;
      const deferredWaterEvents: EngineEvent[] = [];

      target.hp = hit.drowned ? 0 : resolvedHit.newHp;
      const isKo = resolvedHit.knockedOut || hit.drowned;
      if (hit.drowned) {
        resolvedHit.newHp = 0;
        resolvedHit.knockedOut = true;
      }
      if (isKo && target.alive) {
        target.alive = false;
        resolvedHit.koScenario = this.pickKoScenario(resolvedHit.drowned);
        if (creditAttacker) {
          deferredWaterEvents.push(...this.awardEnemyKo(creditAttacker));
        }
      } else if (!resolvedHit.knockedOut) {
        delete resolvedHit.koScenario;
      }

      if (creditAttacker) {
        creditAttacker.damageDealt += totalCreditDamage;
        if (totalCreditDamage > 0) {
          events.push(
            this.awardCoins(
              creditAttacker,
              Math.max(5, Math.floor(totalCreditDamage / 3)),
              "enemy_damage",
            ),
          );
        }
      }
      events.push(...deferredWaterEvents);
    }

    const shotSimTags = new Set<TrickshotTag>(simulation.trickshotTags ?? []);
    if (this.config.mode === "2v2" || this.config.mode === "gauntlet") {
      // Remove enemy-targeted tags if only teammates were hit
      const enemySimHits = resolvedHits.filter((h) => {
        const t = this.findCritter(h.critterId);
        return (
          t !== undefined &&
          t.id !== shooter.id &&
          !this.areTeammates(shooter, t) &&
          (h.damage > 0 || h.drowned)
        );
      });
      if (enemySimHits.length === 0) {
        shotSimTags.clear();
      } else if (enemySimHits.length < 2) {
        shotSimTags.delete("multi_hit");
      }
    }

    const finalSimulation: ShotSimulationResult = {
      path: simulation.path,
      durationSec: simulation.durationSec,
      impacts: simulation.impacts,
      carveOps: simulation.carveOps,
      hits: resolvedHits,
      ...(simulation.shotDistanceM !== undefined
        ? { shotDistanceM: simulation.shotDistanceM }
        : {}),
      ...(shotSimTags.size > 0
        ? { trickshotTags: Array.from(shotSimTags) }
        : {}),
    };

    if (source.kind === "gadget") {
      events.push({
        type: "SHOT_RESOLVED",
        shooterId: shooter.id,
        gadgetId: source.gadgetId,
        simulation: finalSimulation,
      });
    } else {
      events.push({
        type: "SPECIES_SKILL_USED",
        playerId: shooter.id,
        skillId: source.skillId,
        origin: { ...source.origin },
        ...(source.destination ? { destination: { ...source.destination } } : {}),
        simulation: finalSimulation,
      });
    }

    const preBarrelPositions = new Map<string, Vec3>();
    for (const c of this.critters) {
      preBarrelPositions.set(c.id, { ...c.position });
    }

    // Trigger Destructible Rope Bridge collapses and Blast Barrel / Spark Mine chains from damaging impacts
    const damagingImpacts = simulation.impacts.filter(
      (imp) => imp.damageRadius > 0 || imp.baseDamage > 0,
    );
    const onBridgeCollapsed = (
      _bridge: DestructibleBridgeState,
      droppedEnemyIds: string[],
    ): void => {
      if (droppedEnemyIds.length > 0) {
        shotSimTags.add("bridge_drop");
        finalSimulation.trickshotTags = Array.from(shotSimTags);
      }
    };
    const onWatchtowerCollapsed = (
      _wt: WatchtowerAnchor,
      droppedEnemyIds: string[],
    ): void => {
      if (droppedEnemyIds.length > 0) {
        shotSimTags.add("tower_drop");
        finalSimulation.trickshotTags = Array.from(shotSimTags);
      }
    };

    if (this.bridges.length > 0 && (damagingImpacts.length > 0 || anyTerrainCarve)) {
      const bridgeEvents = Hazards.resolveBridgeCollapseFromImpacts({
        world: this._world,
        bridges: this.bridges,
        watchtowers: this.watchtowers,
        critters: this.critters,
        shooter,
        impacts: damagingImpacts,
        waterLevel: this.waterLevel,
        turnNumber: this.turnNumber,
        preImpactPositions,
        cushionedCritterIds: this.geyserCushioned,
        areTeammates: (a, b) => this.areTeammates(a, b),
        onEnemyDamage: (attacker, damage) =>
          damage > 0
            ? [
                this.awardCoins(
                  attacker,
                  Math.max(5, Math.floor(damage / 3)),
                  "bridge_drop",
                ),
              ]
            : [],
        onEnemyKo: (attacker) => this.awardEnemyKo(attacker),
        onWaterContact: (target, attacker) =>
          this.resolveWaterContact(target, attacker, true),
        onBridgeCollapsed,
      });
      events.push(...bridgeEvents);
    }

    if (
      this.watchtowers.length > 0 &&
      (damagingImpacts.length > 0 || anyTerrainCarve)
    ) {
      const towerEvents = Hazards.resolveWatchtowerCollapseFromImpacts({
        world: this._world,
        watchtowers: this.watchtowers,
        bridges: this.bridges,
        critters: this.critters,
        shooter,
        impacts: damagingImpacts,
        waterLevel: this.waterLevel,
        turnNumber: this.turnNumber,
        preImpactPositions,
        cushionedCritterIds: this.geyserCushioned,
        areTeammates: (a, b) => this.areTeammates(a, b),
        onEnemyDamage: (attacker, damage) =>
          damage > 0
            ? [
                this.awardCoins(
                  attacker,
                  Math.max(5, Math.floor(damage / 3)),
                  "tower_drop",
                ),
              ]
            : [],
        onEnemyKo: (attacker) => this.awardEnemyKo(attacker),
        onWaterContact: (target, attacker) =>
          this.resolveWaterContact(target, attacker, true),
        onWatchtowerCollapsed,
      });
      events.push(...towerEvents);
    }

    const chainEvents = Hazards.resolveBarrelChainDetonations({
      world: this._world,
      hazards: this.hazards,
      critters: this.critters,
      shooter,
      initialImpacts: damagingImpacts,
      waterLevel: this.waterLevel,
      preImpactPositions,
      areTeammates: (a, b) => this.areTeammates(a, b),
      onEnemyDamage: (attacker, damage, src) =>
        this.awardHazardEnemyDamageCoins(attacker, damage, src ?? "blast_barrel"),
      onEnemyKo: (attacker) => this.awardEnemyKo(attacker),
      onWaterContact: (target, attacker) =>
        this.resolveWaterContact(target, attacker, true),
      cushionedCritterIds: this.geyserCushioned,
      bridges: this.bridges,
      watchtowers: this.watchtowers,
      turnNumber: this.turnNumber,
      onBridgeCollapsed,
      onWatchtowerCollapsed,
    });
    events.push(...chainEvents);

    if (
      chainEvents.some(
        (ev) =>
          ev.type === "HAZARD_TRIGGERED" &&
          (ev.hazardType === "blast_barrel" || ev.hazardType === "spark_mine"),
      )
    ) {
      shotSimTags.add("barrel_chain");
      finalSimulation.trickshotTags = Array.from(shotSimTags);
    }
    if (anyTerrainCarve || chainEvents.length > 0) {
      Hazards.pruneSubmergedHazards(this._world, this.hazards, this.waterLevel);
    }

    // Story Campaign tactical snipe-pickup: artillery blasts near a Golden Supply Cache crack it open for the shooter
    if (
      this.config.campaignMissionId &&
      !shooter.isBot &&
      shooter.alive &&
      damagingImpacts.length > 0 &&
      this.evoPods.length > 0
    ) {
      for (const pod of this.evoPods) {
        if (pod.collected || pod.kind !== "coin_cache") continue;
        const struck = damagingImpacts.some(
          (imp) =>
            Math.hypot(
              imp.position.x - pod.position.x,
              imp.position.y - pod.position.y,
              imp.position.z - pod.position.z,
            ) <= Math.max(3.4, imp.damageRadius * 0.8),
        );
        if (!struck) continue;
        pod.collected = true;
        shooter.podsCollected += 1;
        const beforeHp = shooter.hp;
        shooter.hp = Math.min(shooter.maxHp, shooter.hp + 15);
        const healedHp = Math.max(0, shooter.hp - beforeHp);
        events.push({
          type: "EVO_POD_COLLECTED",
          playerId: shooter.id,
          podId: pod.id,
          bonusGadget: null,
          podKind: "coin_cache",
          healedHp,
        });
        events.push(this.awardCoins(shooter, COINS_CACHE_POD, "coin_cache"));
      }
      if (this.evoPods.some((p) => p.collected)) {
        this.evoPods = this.evoPods.filter((p) => !p.collected);
      }
    }

    // Evaluate Stage 4 Ironback Dreadnought Boss carapace & dual weak-point turret hits
    if (this.boss && this.boss.alive && shooter.team !== "B") {
      const shooterStats = computeCritterStats(shooter.species, shooter.equipped);
      const soloBossBoost = this.gauntletHeroIds.size <= 1 ? 1.65 : 1.4;
      const bossDamageMult =
        soloBossBoost *
        (shooter.apex === "apex_hybrid" ? 1.1 : 1.0) *
        (1 + shooterStats.damageBonus);
      const bossImpacts: ImpactEvent[] = [...damagingImpacts];
      for (const ev of chainEvents) {
        if (
          ev.type === "HAZARD_TRIGGERED" &&
          (ev.hazardType === "blast_barrel" || ev.hazardType === "spark_mine")
        ) {
          bossImpacts.push({
            time: 0,
            position: { ...ev.position },
            carveOp: null,
            damageRadius:
              ev.hazardType === "blast_barrel"
                ? Hazards.BARREL_DAMAGE_RADIUS
                : Hazards.SPARK_MINE_DAMAGE_RADIUS,
            baseDamage:
              ev.hazardType === "blast_barrel"
                ? Hazards.BARREL_DAMAGE
                : Hazards.SPARK_MINE_DAMAGE,
            knockback: 0,
          });
        }
      }
      const bossEval = applyImpactsToBoss(
        this.boss,
        bossImpacts,
        bossDamageMult,
      );
      if (bossEval.totalBossDamage > 0) {
        shooter.damageDealt += bossEval.totalBossDamage;
        events.push(
          this.awardCoins(
            shooter,
            Math.max(5, Math.floor(bossEval.totalBossDamage / 3)),
            "boss_damage",
          ),
        );
      }
      const bothBroken =
        this.boss.leftTurretHp <= 0 && this.boss.rightTurretHp <= 0;
      let brokenSide: "left" | "right" | undefined;
      if (bossEval.brokeLeftTurret) {
        brokenSide = "left";
        shotSimTags.add("boss_turret_break");
        finalSimulation.trickshotTags = Array.from(shotSimTags);
        events.push({
          type: "BOSS_TURRET_BROKEN",
          bossId: this.boss.id,
          turret: "left",
          bothBroken,
          bonusDamage: BOSS_TURRET_BREAK_STAGGER_DAMAGE,
          attackerId: shooter.id,
        });
      }
      if (bossEval.brokeRightTurret) {
        brokenSide = "right";
        shotSimTags.add("boss_turret_break");
        finalSimulation.trickshotTags = Array.from(shotSimTags);
        events.push({
          type: "BOSS_TURRET_BROKEN",
          bossId: this.boss.id,
          turret: "right",
          bothBroken,
          bonusDamage: BOSS_TURRET_BREAK_STAGGER_DAMAGE,
          attackerId: shooter.id,
        });
      }
      let bossPhaseChangedTo: BossPhase | undefined;
      if (bossEval.defeated) {
        events.push({
          type: "BOSS_DEFEATED",
          bossId: this.boss.id,
          position: { ...this.boss.position },
          killerId: shooter.id,
        });
        events.push(...this.awardEnemyKo(shooter));
      } else {
        const phaseEvents = this.checkBossPhaseTransition();
        events.push(...phaseEvents);
        const phaseEv = phaseEvents.find(
          (e): e is Extract<EngineEvent, { type: "BOSS_PHASE_CHANGED" }> =>
            e.type === "BOSS_PHASE_CHANGED",
        );
        if (phaseEv) {
          bossPhaseChangedTo = phaseEv.phase;
        }
      }
      if (bossEval.totalBossDamage > 0) {
        const turrets = getBossTurretPositions(this.boss);
        const part: BossHitSummary["part"] = bossEval.hitLeftTurret
          ? "turret_left"
          : bossEval.hitRightTurret
            ? "turret_right"
            : this.boss.vulnerable
              ? "core"
              : "carapace";
        const hitPoint =
          part === "turret_left"
            ? turrets.left
            : part === "turret_right"
              ? turrets.right
              : bossImpacts[0]?.position ?? {
                  x: this.boss.position.x,
                  y: this.boss.position.y + BOSS_BODY_CENTER_Y,
                  z: this.boss.position.z,
                };
        finalSimulation.bossHit = {
          damage: bossEval.totalBossDamage,
          crit:
            bossEval.hitLeftTurret ||
            bossEval.hitRightTurret ||
            this.boss.vulnerable,
          part,
          hitPoint: { ...hitPoint },
          ...(brokenSide ? { turretBroken: brokenSide } : {}),
          ...(bossPhaseChangedTo !== undefined
            ? { phaseChanged: bossPhaseChangedTo }
            : {}),
          ...(bossEval.defeated ? { bossDefeated: true } : {}),
        };
      }
    }

    if (anyTerrainCarve || chainEvents.length > 0) {
      const gravityEvents = this.settleBossUnderGravity(shooter);
      events.push(...gravityEvents);
      if (
        gravityEvents.some((e) => e.type === "BOSS_DEFEATED") &&
        finalSimulation.bossHit
      ) {
        finalSimulation.bossHit.bossDefeated = true;
      }
    }

    // Collect every surviving critter displaced by the shot OR by Blast Barrel chain detonations
    const displacedIds = new Set<string>();
    for (const hit of simulation.hits) {
      displacedIds.add(hit.critterId);
    }
    for (const c of this.critters) {
      if (!c.alive) continue;
      const beforeBarrel = preBarrelPositions.get(c.id);
      if (
        beforeBarrel &&
        Math.hypot(
          c.position.x - beforeBarrel.x,
          c.position.y - beforeBarrel.y,
          c.position.z - beforeBarrel.z,
        ) > 1e-4
      ) {
        displacedIds.add(c.id);
      }
    }

    // Check if any displaced surviving critter landed on a Spark Mine, Thermal Geyser, or Thorn Patch
    for (const critterId of displacedIds) {
      const target = this.findCritter(critterId);
      if (target && target.alive) {
        const postHazEvs = Hazards.applyGroundHazardsForCritter(
          this._world,
          this.hazards,
          target,
          this.thornTriggeredThisTurn,
          this.waterLevel,
          {
            critters: this.critters,
            shooter,
            areTeammates: (a, b) => this.areTeammates(a, b),
            onEnemyDamage: (attacker, damage, src) =>
              this.awardHazardEnemyDamageCoins(attacker, damage, src),
            onEnemyKo: (attacker) => this.awardEnemyKo(attacker),
            onWaterContact: (affected, attacker) =>
              this.resolveWaterContact(affected, attacker, true),
            settleGeyserLanding: true,
            cushionedCritterIds: this.geyserCushioned,
            bridges: this.bridges,
            watchtowers: this.watchtowers,
            turnNumber: this.turnNumber,
            onBridgeCollapsed,
            onWatchtowerCollapsed,
          },
        );
        events.push(...postHazEvs);
      }
    }

    for (const c of this.critters) {
      this.fallPeakY.set(c.id, c.position.y);
      if (this.isGroundedAt(c.position.x, c.position.y, c.position.z)) {
        this.lastGroundedY.set(c.id, c.position.y);
      }
    }

    return events;
  }

  /**
   * Land any alive critter still airborne when a turn concludes so neither cushioned
   * gliders/geysers nor uncushioned airborne jumpers remain floating across turns.
   * Cushioned critters glide gently onto dry ground with zero fall damage; uncushioned
   * critters take accurate fall damage from `fallPeakY`; all dry landings trigger pods & hazards.
   */
  private settleAirborneCrittersBeforeTurnEnd(): EngineEvent[] {
    const events: EngineEvent[] = [];
    for (const critter of this.critters) {
      if (!critter.alive || critter.position.y <= this.waterLevel) {
        continue;
      }
      const isCushioned = this.geyserCushioned.has(critter.id);
      if (
        this.isGroundedAt(
          critter.position.x,
          critter.position.y,
          critter.position.z,
        )
      ) {
        if (isCushioned) {
          this.geyserCushioned.delete(critter.id);
        }
        continue;
      }

      let settled = settleCritterPosition(
        this._world,
        [],
        critter.position,
        { x: 0, y: 0, z: 0 },
        this.waterLevel,
        this.bridges,
        this.watchtowers,
      );

      // If a cushioned glider/geyser landing straight down hits water (e.g. own updraft_dive crater near shore),
      // glide gently inward onto adjacent dry terrain before falling back to water contact.
      if (isCushioned && settled.drowned) {
        const toCenterX = this._world.centerX - critter.position.x;
        const toCenterZ = this._world.centerZ - critter.position.z;
        const toCenterLen = Math.hypot(toCenterX, toCenterZ);
        const baseDx = toCenterLen > 1e-4 ? toCenterX / toCenterLen : 1;
        const baseDz = toCenterLen > 1e-4 ? toCenterZ / toCenterLen : 0;
        const glideDirs: ReadonlyArray<readonly [number, number]> = [
          [baseDx, baseDz],
          [-baseDz, baseDx],
          [baseDz, -baseDx],
          [-baseDx, -baseDz],
        ];
        for (const [gx, gz] of glideDirs) {
          const glideSettled = settleCritterPosition(
            this._world,
            [],
            critter.position,
            { x: gx * 3.8, y: 0, z: gz * 3.8 },
            this.waterLevel,
            this.bridges,
            this.watchtowers,
          );
          if (!glideSettled.drowned) {
            settled = glideSettled;
            break;
          }
        }
      }

      const prevY = critter.position.y;
      critter.position = { ...settled.position };
      critter.velocity = { x: 0, y: 0, z: 0 };
      this.geyserCushioned.delete(critter.id);

      if (settled.drowned || critter.position.y <= this.waterLevel) {
        critter.position = {
          ...critter.position,
          y: Math.min(critter.position.y, this.waterLevel),
        };
        events.push(...this.resolveWaterContact(critter, null, true));
      } else {
        if (!isCushioned) {
          const critterStats = computeCritterStats(critter.species, critter.equipped);
          const peakY = Math.max(this.fallPeakY.get(critter.id) ?? prevY, prevY);
          const drop = Math.max(settled.fallDrop, peakY - settled.position.y);
          const fallDmg = computeFallDamage(drop, critterStats.fallDamageResist);
          if (fallDmg > 0) {
            critter.hp = Math.max(0, critter.hp - fallDmg);
            if (critter.hp <= 0) {
              critter.alive = false;
              critter.hp = 0;
            }
          }
        }
        if (critter.alive) {
          events.push(...this.collectPodsInRange(critter));
          events.push(
            ...Hazards.applyGroundHazardsForCritter(
              this._world,
              this.hazards,
              critter,
              this.thornTriggeredThisTurn,
              this.waterLevel,
              {
                critters: this.critters,
                shooter: critter,
                areTeammates: (a, b) => this.areTeammates(a, b),
                onEnemyDamage: (attacker, damage, source) =>
                  this.awardHazardEnemyDamageCoins(attacker, damage, source),
                onEnemyKo: (attacker) => this.awardEnemyKo(attacker),
                onWaterContact: (target, attacker) =>
                  this.resolveWaterContact(target, attacker, true),
                settleGeyserLanding: true,
                cushionedCritterIds: this.geyserCushioned,
                bridges: this.bridges,
                turnNumber: this.turnNumber,
              },
            ),
          );
          if (critter.alive && critter.position.y <= this.waterLevel) {
            events.push(...this.resolveWaterContact(critter, null, true));
          }
        }
      }

      this.fallPeakY.set(critter.id, critter.position.y);
      if (!critter.alive) {
        critter.hp = 0;
      }
    }
    return events;
  }

  private enterDraftOrNextTurn(): EngineEvent[] {
    const events: EngineEvent[] = this.settleAirborneCrittersBeforeTurnEnd();
    if (this.checkRoundEnded()) {
      events.push(...this.finishRound());
      return events;
    }

    const active = this.activePlayerId
      ? this.findCritter(this.activePlayerId)
      : null;

    if (active && active.pendingEvoDraft) {
      active.pendingEvoDraft = false;
      active.evoCharge = Math.max(0, active.evoCharge - 100);
      this.pendingDrafts = [this.buildDraftForPlayer(active, 0)];
      this.phase = "DRAFT_IF_READY";
      this.phaseTimeRemainingSec = DEFAULT_DRAFT_DURATION_SEC;
      events.push({
        type: "PHASE_CHANGED",
        phase: "DRAFT_IF_READY",
        activePlayerId: active.id,
      });
      return events;
    }

    events.push(...this.advanceToNextTurn());
    return events;
  }

  private advanceToNextTurn(): EngineEvent[] {
    const events: EngineEvent[] = [];
    const prevActiveId = this.activePlayerId;
    const prevActive = prevActiveId ? this.findCritter(prevActiveId) : null;

    this.turnNumber += 1;
    this.thornTriggeredThisTurn.clear();
    this.geyserCushioned.clear();

    // On Stage 4 Gauntlet, execute the Ironback Tortoise Dreadnought's turn once per full Team A Hero cycle
    // so every co-op hero receives a fair turn to react and evade queued ground telegraphs.
    if (
      this.config.mode === "gauntlet" &&
      this.boss &&
      this.boss.alive &&
      prevActive?.team === "A"
    ) {
      this.heroTurnsSinceBossAction += 1;
      const aliveHeroCount = Math.max(
        1,
        this.critters.filter((c) => c.alive && c.team === "A").length,
      );
      if (this.heroTurnsSinceBossAction >= aliveHeroCount) {
        this.heroTurnsSinceBossAction = 0;
        events.push(...this.executeBossTurn());
        if (this.checkRoundEnded()) {
          events.push(...this.finishRound());
          return events;
        }
      }
    }

    for (const c of this.critters) {
      c.moveStamina = c.alive ? 100 : 0;
      c.grappleUsedThisTurn = false;
      c.droneNudgeUsedThisTurn = false;
      c.retreatBurrowUsedThisTurn = false;
      c.skyBomberDropUsedThisTurn = false;
      if (c.alive) {
        this.fallPeakY.set(c.id, c.position.y);
      }
    }

    // Land parachuting pods
    for (const pod of this.evoPods) {
      if (!pod.collected && pod.parachuting) {
        pod.parachuting = false;
      }
    }

    this.shiftWindSlightly();

    // Cycle 4 automatic Overdrive super-weapon grant (Cycle 3 with Overdrive Surge mutator or Relic/Talent)
    const cycleNow = this.getRoundCycle();
    const anyEarlyOverdrive =
      Boolean(this.config.campaignMutators?.includes("overdrive_surge")) ||
      this.critters.some(
        (c) => (this.getCombatBonusForPlayer(c.id)?.overdriveEarlyCycles ?? 0) > 0,
      );
    const effectiveOverdriveCycle = anyEarlyOverdrive
      ? Math.max(2, OVERDRIVE_TRIGGER_CYCLE - 1)
      : OVERDRIVE_TRIGGER_CYCLE;
    const shouldGrantOverdrive =
      (cycleNow >= effectiveOverdriveCycle &&
        this.overdriveGrantedRound < this.round) ||
      (this.config.mode === "gauntlet" &&
        cycleNow >= 10 &&
        cycleNow % 6 === 4 &&
        this.critters.some(
          (c) => c.alive && c.team === "A" && !c.overdriveGadget,
        ));
    if (shouldGrantOverdrive) {
      this.overdriveGrantedRound = this.round;
      const overdriveId = getOverdriveGadgetForRound(
        this.round,
        this.maxRounds,
      );
      for (const c of this.critters) {
        if (!c.alive) continue;
        if (this.config.mode === "gauntlet" && c.team === "B") continue;
        c.overdriveGadget = overdriveId;
        c.gadgetCharges[overdriveId] = 1;
      }
      events.push({
        type: "OVERDRIVE_GRANTED",
        round: this.round,
        gadgetId: overdriveId,
      });
    }

    // Spawn parachuting Evo Pods every 2 turns (every turn in Round 3+)
    const shouldSpawnPod = this.round >= 3 || this.turnNumber % 2 === 0;
    const activePods = this.evoPods.filter((p) => !p.collected).length;
    if (shouldSpawnPod && activePods < MAX_ACTIVE_PODS) {
      const pod = this.spawnEvoPod();
      if (pod) {
        events.push({ type: "EVO_POD_SPAWNED", pod: clonePod(pod) });
      }
    }

    this.activePlayerId = this.selectNextActiveCritter();
    if (!this.activePlayerId) {
      this.activePlayerId = prevActiveId;
      events.push(...this.finishRound());
      return events;
    }

    // Clear Retreat Brace strictly at the start of THAT critter's next ACTIVE turn
    const nextActive = this.findCritter(this.activePlayerId);
    if (nextActive) {
      nextActive.braced = false;
    }

    this.phase = "ACTIVE";
    this.phaseTimeRemainingSec = this.turnDurationSec;
    events.push({
      type: "PHASE_CHANGED",
      phase: "ACTIVE",
      activePlayerId: this.activePlayerId,
    });

    return events;
  }

  private spawnEvoPod(): EvoPodState | null {
    const candidates = this._world.findDrySurfacePoints(
      6,
      this.waterLevel,
      this.mapScale === "grand" ? 10.0 : 5.0,
      this.round * 997 + this.turnNumber * 31 + this.podCounter,
    );
    const valid = candidates.filter((pt) => pt.y > this.waterLevel + 0.8);
    if (valid.length === 0) {
      return null;
    }
    const chosen = valid[Math.floor(this.rng() * valid.length)] ?? valid[0];
    if (!chosen) {
      return null;
    }
    this.podCounter += 1;
    const podCycle = ["evo_dna", "coin_cache", "super_gadget"] as const;
    const kind = podCycle[(this.podCounter - 1) % podCycle.length] ?? "evo_dna";
    const pod: EvoPodState = {
      id: `pod-r${this.round}-t${this.turnNumber}-${this.podCounter}`,
      position: { x: chosen.x, y: chosen.y + 0.35, z: chosen.z },
      collected: false,
      spawnedAtTurn: this.turnNumber,
      parachuting: true,
      kind,
    };
    this.evoPods.push(pod);
    return pod;
  }

  private checkRoundEnded(): boolean {
    if (this.config.mode === "gauntlet") {
      const heroesAlive = this.critters.some((c) => c.team === "A" && c.alive);
      if (!heroesAlive) {
        return true;
      }
      if (this.boss !== null) {
        return !this.boss.alive;
      }
      return !this.critters.some((c) => c.team === "B" && c.alive);
    }
    if (this.config.mode === "2v2") {
      const aliveA = this.critters.some((c) => c.team === "A" && c.alive);
      const aliveB = this.critters.some((c) => c.team === "B" && c.alive);
      return !aliveA || !aliveB;
    }
    const aliveCount = this.critters.filter((c) => c.alive).length;
    return aliveCount <= 1;
  }

  private awardEndOfRoundStipends(trailingIds: ReadonlySet<string>): EngineEvent[] {
    const events: EngineEvent[] = [];
    const recipients =
      this.config.mode === "gauntlet"
        ? this.critters.filter((c) => this.gauntletHeroIds.has(c.id))
        : this.critters;
    for (const c of recipients) {
      const isTrailing = trailingIds.has(c.id);
      const amount = isTrailing
        ? COINS_ROUND_STIPEND + COINS_TRAILING_BONUS
        : COINS_ROUND_STIPEND;
      events.push(
        this.awardCoins(
          c,
          amount,
          isTrailing ? "round_stipend_comeback" : "round_stipend",
        ),
      );
    }
    return events;
  }

  private enterRoundDraft(): EngineEvent[] {
    const events: EngineEvent[] = [];
    const trailingIds = this.getTrailingPlayerIds();
    events.push(...this.awardEndOfRoundStipends(trailingIds));
    const draftCritters =
      this.config.mode === "gauntlet"
        ? this.critters.filter((c) => this.gauntletHeroIds.has(c.id))
        : this.critters;
    this.pendingDrafts = draftCritters.map((c) =>
      this.buildDraftForPlayer(
        c,
        this.config.mode === "gauntlet" || trailingIds.has(c.id) ? 1 : 0,
      ),
    );
    if (this.pendingDrafts.length === 0) {
      const matchDecision = this.evaluateMatchWinner();
      this.phase = "MATCH_OVER";
      this.activePlayerId = null;
      this.phaseTimeRemainingSec = 0;
      this.winnerId = matchDecision.winnerId;
      this.winnerTeam = matchDecision.winnerTeam;
      this.matchEndReason = "elimination";
      events.push({
        type: "MATCH_ENDED",
        winnerLabel: matchDecision.label,
      });
      events.push({
        type: "PHASE_CHANGED",
        phase: "MATCH_OVER",
        activePlayerId: null,
      });
      return events;
    }
    // Clear leftover Round N Mend Brew charges & cap before entering ROUND_DRAFT so
    // unused potions never carry over for free and between-round purchases count for Round N+1.
    for (const c of this.critters) {
      c.gadgetCharges.mend_brew = 0;
      c.mendBrewPurchasedThisRound = 0;
    }
    this.phase = "ROUND_DRAFT";
    this.activePlayerId = null;
    this.phaseTimeRemainingSec = DEFAULT_DRAFT_DURATION_SEC;
    events.push({
      type: "PHASE_CHANGED",
      phase: "ROUND_DRAFT",
      activePlayerId: null,
    });
    return events;
  }

  /**
   * Determine and credit the round winner at the end of a KO-resolved round.
   * Most KOs in the round wins; zero-KO rounds fall back to sole survivor, then total match KOs.
   */
  private recordRoundWinner(): {
    winnerLabel: string;
    noSurvivors: boolean;
  } {
    if (this.config.mode === "2v2") {
      const aliveA = this.critters.some((c) => c.team === "A" && c.alive);
      const aliveB = this.critters.some((c) => c.team === "B" && c.alive);
      const noSurvivors = !aliveA && !aliveB;

      const roundKillsA = this.critters
        .filter((c) => c.team === "A")
        .reduce((sum, c) => sum + (this.roundKills.get(c.id) ?? 0), 0);
      const roundKillsB = this.critters
        .filter((c) => c.team === "B")
        .reduce((sum, c) => sum + (this.roundKills.get(c.id) ?? 0), 0);

      let winTeam: TeamId | null = null;
      if (roundKillsA !== roundKillsB) {
        winTeam = roundKillsA > roundKillsB ? "A" : "B";
      } else {
        const totalKillsA = this.critters
          .filter((c) => c.team === "A")
          .reduce((sum, c) => sum + c.kills, 0);
        const totalKillsB = this.critters
          .filter((c) => c.team === "B")
          .reduce((sum, c) => sum + c.kills, 0);
        if (roundKillsA > 0 && totalKillsA !== totalKillsB) {
          winTeam = totalKillsA > totalKillsB ? "A" : "B";
        } else if (aliveA && !aliveB) {
          winTeam = "A";
        } else if (aliveB && !aliveA) {
          winTeam = "B";
        } else if (totalKillsA !== totalKillsB) {
          winTeam = totalKillsA > totalKillsB ? "A" : "B";
        }
      }

      if (winTeam) {
        this.teamScores[winTeam] += 2;
        this.roundWinners.push(winTeam);
        return {
          winnerLabel: winTeam === "A" ? "Team A" : "Team B",
          noSurvivors,
        };
      }
      this.roundWinners.push(null);
      return { winnerLabel: "Draw", noSurvivors };
    }

    const aliveCritters = this.critters.filter((c) => c.alive);
    const noSurvivors = aliveCritters.length === 0;
    const soleSurvivor = aliveCritters.length === 1 ? aliveCritters[0] : null;

    let winner: CritterState | null = null;
    const byRoundKills = [...this.critters].sort((a, b) => {
      const rkDiff =
        (this.roundKills.get(b.id) ?? 0) - (this.roundKills.get(a.id) ?? 0);
      if (rkDiff !== 0) return rkDiff;
      if (b.kills !== a.kills) return b.kills - a.kills;
      if (a.alive !== b.alive) return a.alive ? -1 : 1;
      return b.damageDealt - a.damageDealt;
    });
    const topRk = byRoundKills[0];
    const secondRk = byRoundKills[1];
    const topRkCount = topRk ? (this.roundKills.get(topRk.id) ?? 0) : 0;
    const secondRkCount = secondRk
      ? (this.roundKills.get(secondRk.id) ?? 0)
      : 0;

    if (topRk && topRkCount > 0) {
      if (
        !secondRk ||
        topRkCount > secondRkCount ||
        topRk.kills > secondRk.kills ||
        (topRk.alive && !secondRk.alive) ||
        topRk.damageDealt > secondRk.damageDealt
      ) {
        winner = topRk;
      }
    } else if (soleSurvivor) {
      winner = soleSurvivor;
    } else {
      const byTotalKills = [...this.critters].sort((a, b) => b.kills - a.kills);
      const topTk = byTotalKills[0];
      const secondTk = byTotalKills[1];
      if (
        topTk &&
        topTk.kills > 0 &&
        (!secondTk || topTk.kills > secondTk.kills)
      ) {
        winner = topTk;
      }
    }

    if (winner) {
      winner.score += 2;
      this.roundWinners.push(winner.id);
      return { winnerLabel: winner.name, noSurvivors };
    }
    this.roundWinners.push(null);
    return { winnerLabel: "Draw", noSurvivors };
  }

  private finishRound(): EngineEvent[] {
    const events: EngineEvent[] = [];

    if (this.config.mode === "gauntlet" && this.gauntlet) {
      const heroes = this.critters.filter((c) => this.gauntletHeroIds.has(c.id));
      const heroesAlive = heroes.some((c) => c.alive);
      this.syncGauntletPersistence(heroes);

      if (!heroesAlive) {
        this.gauntlet.bossDefeated = false;
        this.gauntlet.runComplete = true;
        this.roundWinners.push("B");
        this.phase = "MATCH_OVER";
        this.activePlayerId = null;
        this.phaseTimeRemainingSec = 0;
        this.winnerId = null;
        this.winnerTeam = "B";
        this.matchEndReason = "elimination";
        events.push({
          type: "ROUND_ENDED",
          round: this.round,
          winnerLabel: "Ironback Guild",
        });
        events.push({
          type: "MATCH_ENDED",
          winnerLabel: "Ironback Guild",
        });
        events.push({
          type: "PHASE_CHANGED",
          phase: "MATCH_OVER",
          activePlayerId: null,
        });
        return events;
      }

      const heroLabel =
        heroes.length === 1 && heroes[0] ? heroes[0].name : "Hero Squad";
      this.teamScores.A += 2;
      this.roundWinners.push("A");
      const currentStage = this.gauntlet.stageIndex;
      const isFinalStage = currentStage >= GAUNTLET_MAX_STAGES;

      if (isFinalStage) {
        this.gauntlet.bossDefeated = true;
        this.gauntlet.runComplete = true;
        events.push({
          type: "GAUNTLET_STAGE_CLEARED",
          stageIndex: currentStage,
          maxStages: GAUNTLET_MAX_STAGES,
          nextStageIndex: null,
          stageTitle: this.gauntlet.stageTitle,
          runComplete: true,
        });
        events.push({
          type: "ROUND_ENDED",
          round: this.round,
          winnerLabel: heroLabel,
        });
        this.phase = "MATCH_OVER";
        this.activePlayerId = null;
        this.phaseTimeRemainingSec = 0;
        this.winnerId = heroes.length === 1 && heroes[0] ? heroes[0].id : null;
        this.winnerTeam = "A";
        this.matchEndReason = "elimination";
        events.push({
          type: "MATCH_ENDED",
          winnerLabel: heroLabel,
        });
        events.push({
          type: "PHASE_CHANGED",
          phase: "MATCH_OVER",
          activePlayerId: null,
        });
        return events;
      }

      events.push({
        type: "GAUNTLET_STAGE_CLEARED",
        stageIndex: currentStage,
        maxStages: GAUNTLET_MAX_STAGES,
        nextStageIndex: currentStage + 1,
        stageTitle: this.gauntlet.stageTitle,
        runComplete: false,
      });
      events.push({
        type: "ROUND_ENDED",
        round: this.round,
        winnerLabel: heroLabel,
      });
      events.push(...this.enterRoundDraft());
      return events;
    }

    const roundResult = this.recordRoundWinner();

    events.push({
      type: "ROUND_ENDED",
      round: this.round,
      winnerLabel: roundResult.winnerLabel,
    });

    // Play all rounds 1..maxRounds: rounds before maxRounds advance into ROUND_DRAFT & full respawn!
    if (this.round < this.maxRounds) {
      events.push(...this.enterRoundDraft());
      return events;
    }

    // Final round KO elimination: crown overall match champion via evaluateMatchWinner()!
    const matchDecision = this.evaluateMatchWinner();
    this.phase = "MATCH_OVER";
    this.activePlayerId = null;
    this.phaseTimeRemainingSec = 0;
    this.winnerId = matchDecision.winnerId;
    this.winnerTeam = matchDecision.winnerTeam;
    this.matchEndReason = "elimination";
    events.push({
      type: "MATCH_ENDED",
      winnerLabel: matchDecision.label,
    });
    events.push({
      type: "PHASE_CHANGED",
      phase: "MATCH_OVER",
      activePlayerId: null,
    });
    return events;
  }

  /**
   * Evaluate final match winner by Most KOs first,
   * breaking ties by Total Score (+2/Round Win, +1/KO), then Total Damage Dealt.
   */
  private evaluateMatchWinner(): {
    tied: boolean;
    winnerId: string | null;
    winnerTeam: TeamId | null;
    label: string;
  } {
    if (this.config.mode === "2v2") {
      const killsA = this.critters
        .filter((c) => c.team === "A")
        .reduce((sum, c) => sum + c.kills, 0);
      const killsB = this.critters
        .filter((c) => c.team === "B")
        .reduce((sum, c) => sum + c.kills, 0);
      if (killsA !== killsB) {
        const winTeam: TeamId = killsA > killsB ? "A" : "B";
        return {
          tied: false,
          winnerId: null,
          winnerTeam: winTeam,
          label: winTeam === "A" ? "Team A" : "Team B",
        };
      }

      if (this.teamScores.A !== this.teamScores.B) {
        const winTeam: TeamId = this.teamScores.A > this.teamScores.B ? "A" : "B";
        return {
          tied: false,
          winnerId: null,
          winnerTeam: winTeam,
          label: winTeam === "A" ? "Team A" : "Team B",
        };
      }

      const dmgA = this.critters
        .filter((c) => c.team === "A")
        .reduce((sum, c) => sum + c.damageDealt, 0);
      const dmgB = this.critters
        .filter((c) => c.team === "B")
        .reduce((sum, c) => sum + c.damageDealt, 0);
      if (dmgA !== dmgB) {
        const winTeam: TeamId = dmgA > dmgB ? "A" : "B";
        return {
          tied: false,
          winnerId: null,
          winnerTeam: winTeam,
          label: winTeam === "A" ? "Team A" : "Team B",
        };
      }

      return { tied: true, winnerId: null, winnerTeam: null, label: "Draw" };
    }

    const sorted = [...this.critters].sort((a, b) => {
      if (b.kills !== a.kills) return b.kills - a.kills;
      if (b.score !== a.score) return b.score - a.score;
      return b.damageDealt - a.damageDealt;
    });
    const first = sorted[0];
    const second = sorted[1];
    if (!first) {
      return { tied: true, winnerId: null, winnerTeam: null, label: "Draw" };
    }
    if (
      second &&
      first.kills === second.kills &&
      first.score === second.score &&
      first.damageDealt === second.damageDealt
    ) {
      return { tied: true, winnerId: null, winnerTeam: null, label: "Draw" };
    }
    return {
      tied: false,
      winnerId: first.id,
      winnerTeam: null,
      label: first.name,
    };
  }

  private getTrailingPlayerIds(): Set<string> {
    const trailing = new Set<string>();
    if (this.config.mode === "2v2") {
      if (this.teamScores.A < this.teamScores.B) {
        for (const c of this.critters) {
          if (c.team === "A") trailing.add(c.id);
        }
      } else if (this.teamScores.B < this.teamScores.A) {
        for (const c of this.critters) {
          if (c.team === "B") trailing.add(c.id);
        }
      }
      return trailing;
    }

    let maxScore = -Infinity;
    for (const c of this.critters) {
      if (c.score > maxScore) maxScore = c.score;
    }
    for (const c of this.critters) {
      if (c.score < maxScore) {
        trailing.add(c.id);
      }
    }
    return trailing;
  }

  private buildDraftForPlayer(
    critter: CritterState,
    rerollsRemaining: number,
    avoidPrevious?: readonly MutationId[],
  ): PendingDraftState {
    const equippedSet = new Set<MutationId>();
    const emptySlots = new Set<HardpointSlot>();
    for (const slot of HARDPOINT_SLOTS) {
      const m = critter.equipped[slot];
      if (m) {
        equippedSet.add(m);
      } else {
        emptySlots.add(slot);
      }
    }

    const allSlotsFull = emptySlots.size === 0;
    const unequipped = MUTATION_IDS.filter((id) => !equippedSet.has(id));
    const emptySlotPool = unequipped.filter((id) =>
      emptySlots.has(MUTATION_CATALOG[id].slot),
    );
    const swapPool = unequipped.filter(
      (id) => !emptySlots.has(MUTATION_CATALOG[id].slot),
    );

    const shuffle = (arr: MutationId[]): MutationId[] => {
      const copy = [...arr];
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(this.rng() * (i + 1));
        const a = copy[i];
        const b = copy[j];
        if (a !== undefined && b !== undefined) {
          copy[i] = b;
          copy[j] = a;
        }
      }
      return copy;
    };

    const prioritizeFresh = (arr: MutationId[]): MutationId[] => {
      if (!avoidPrevious || avoidPrevious.length === 0) {
        return shuffle(arr);
      }
      const prevSet = new Set(avoidPrevious);
      const fresh = shuffle(arr.filter((id) => !prevSet.has(id)));
      const repeated = shuffle(arr.filter((id) => prevSet.has(id)));
      return [...fresh, ...repeated];
    };

    const primary = allSlotsFull
      ? prioritizeFresh(swapPool)
      : [...prioritizeFresh(emptySlotPool), ...prioritizeFresh(swapPool)];

    const options = primary.slice(0, 3);
    const cards: DraftCardOption[] = options.map((mutationId) => {
      const slot = MUTATION_CATALOG[mutationId].slot;
      return {
        mutationId,
        slot,
        replacesMutationId: critter.equipped[slot] ?? null,
      };
    });

    return {
      playerId: critter.id,
      options,
      cards,
      rerollsRemaining,
      requiresSlotSwap: allSlotsFull,
    };
  }

  /** Smart timeout draft pick: favors empty slots and completing/preserving named 2-piece Apex synergies. */
  private pickTimeoutMutation(
    critter: CritterState,
    options: readonly MutationId[],
  ): MutationId | undefined {
    if (options.length === 0) {
      return undefined;
    }
    const currentApex = critter.apex ?? computeApexSynergy(critter.equipped);
    const hasNamedApex = currentApex !== null && currentApex !== "apex_hybrid";

    let best: MutationId | undefined = options[0];
    let bestScore = -Infinity;
    for (let i = 0; i < options.length; i++) {
      const candidate = options[i];
      if (!candidate) continue;
      const mutDef = MUTATION_CATALOG[candidate];
      if (!mutDef) continue;
      const existing = critter.equipped[mutDef.slot];
      const nextEquipped = { ...critter.equipped, [mutDef.slot]: candidate };
      const nextApex = computeApexSynergy(nextEquipped);
      const nextNamedApex = nextApex !== null && nextApex !== "apex_hybrid";

      let score = !existing ? 40 : -10;
      if (!hasNamedApex && nextNamedApex) {
        score += 65;
      } else if (nextApex === "apex_hybrid" && currentApex === null) {
        score += 25;
      }
      if (hasNamedApex && !nextNamedApex) {
        score -= 80;
      }
      score -= i * 0.01;
      if (score > bestScore) {
        bestScore = score;
        best = candidate;
      }
    }
    return best;
  }

  private startNextRound(): EngineEvent[] {
    if (this.config.mode === "gauntlet") {
      return this.advanceGauntletStage();
    }
    this.round += 1;
    this.turnNumber = 1;
    this.waterLevel = INITIAL_WATER_LEVEL;
    this.evoPods = [];
    this.pendingDrafts = [];
    this.roundKills.clear();

    // Keep the persistent carved SDF world & cumulative carveLog intact across all rounds,
    // while respawning ALL critters at uniform 150 HP with persistent score, coins, loadout & mutations!
    const spawns = this._world.findPersistentRoundSpawnPoints(
      Math.max(1, this.critters.length),
      this.waterLevel,
    );
    const centerX = this._world.centerX;
    const centerZ = this._world.centerZ;
    this.fallPeakY.clear();
    this.lastGroundedY.clear();
    this.geyserCushioned.clear();

    for (let idx = 0; idx < this.critters.length; idx++) {
      const c = this.critters[idx];
      if (!c) continue;
      const spawn = spawns[idx] ?? {
        x: centerX + idx,
        y: this.waterLevel + 2.0,
        z: centerZ,
      };
      const cStats = computeCritterStats(c.species, c.equipped);
      c.position = { ...spawn };
      c.velocity = { x: 0, y: 0, z: 0 };
      c.alive = true;
      c.maxHp = UNIFORM_CRITTER_MAX_HP;
      c.hp = UNIFORM_CRITTER_MAX_HP;
      c.roundShieldRemaining = cStats.roundShieldHits;
      c.moveStamina = 100;
      c.maxMoveDistance = this.computeMaxMoveDistance(c.species, c.equipped);
      c.droneNudgeUsedThisTurn = false;
      c.retreatBurrowUsedThisTurn = false;
      c.skyBomberDropUsedThisTurn = false;
      c.grappleUsedThisTurn = false;
      c.braced = false;
      c.overdriveGadget = null;
      const draftMendBrewPurchased = Math.min(
        MAX_MEND_BREW_PER_ROUND,
        Math.max(0, c.mendBrewPurchasedThisRound),
      );
      const draftMendBrewCharges = c.loadout.includes("mend_brew")
        ? Math.min(
            draftMendBrewPurchased,
            Math.max(0, c.gadgetCharges.mend_brew ?? 0),
          )
        : 0;
      c.gadgetCharges = createRoundLoadoutCharges(c.loadout);
      if (c.loadout.includes("mend_brew")) {
        c.gadgetCharges.mend_brew = draftMendBrewCharges;
      }
      c.mendBrewPurchasedThisRound = draftMendBrewPurchased;
      c.speciesSkillCharges =
        SPECIES_SKILL_CATALOG[c.speciesSkillId].chargesPerRound;
      c.pendingEvoDraft = c.evoCharge >= 100;
      this.fallPeakY.set(c.id, spawn.y);
      this.lastGroundedY.set(c.id, spawn.y);
    }

    // Spawn fresh tactical hazards on dry remaining terrain & repair/respawn bridges + watchtowers
    this.hazards = Hazards.createRoundHazards(
      this._world,
      this.round,
      spawns,
    ).filter((h) => h.position.y > this.waterLevel + 0.5);
    this.bridges = this._world.findBridgeSpans(spawns);
    this.watchtowers = this._world.findWatchtowerAnchors(spawns, this.bridges);
    this.thornTriggeredThisTurn.clear();

    this.rollWind();
    this.activePlayerId = this.selectInitialActiveCritter();
    if (!this.activePlayerId) {
      return this.finishRound();
    }
    this.phase = "ACTIVE";
    this.phaseTimeRemainingSec = this.turnDurationSec;

    return [
      {
        type: "PHASE_CHANGED",
        phase: "ACTIVE",
        activePlayerId: this.activePlayerId,
      },
    ];
  }
}
