import {
  DEFAULT_FLOOD_DURATION_SEC,
  DEFAULT_MAX_ROUNDS,
  DEFAULT_STARTING_COINS,
  FINAL_MINUTE_WINDOW_SEC,
  GADGET_CATALOG,
  HARDPOINT_SLOTS,
  MAX_LOADOUT_SLOTS,
  MUTATION_CATALOG,
  MUTATION_IDS,
  PLAYER_COLOR_PALETTE,
  ROUND5_WARNING_TIDE_RISE,
  ROUND5_WARNING_WINDOW_SEC,
  SPECIES_CATALOG,
  computeApexSynergy,
  computeCritterStats,
  computeGrappleReach,
  computeMaxMoveDistance as computeSharedMaxMoveDistance,
  computeRetreatMoveDistance as computeSharedRetreatMoveDistance,
  createRoundLoadoutCharges,
  getOverdriveGadgetForRound,
  resolveRoundDurationSec,
  validateAndBuildStartingLoadout,
} from "./catalog.js";
import * as Hazards from "./hazards.js";
import { clamp, isFiniteVec3 } from "./math.js";
import {
  FALL_DAMAGE_THRESHOLD_M,
  GRAND_CARVE_MULTIPLIER,
  computeFallDamage,
  findRayGrapplePod,
  safeNormalizeVec3,
  sampleGrappleTarget,
  settleCritterPosition,
  simulateShot,
  type ShotParams,
} from "./physics.js";
import { createSeededRng } from "./rng.js";
import { SdfWorld } from "./sdf.js";
import type {
  CarveOp,
  CritterHitResult,
  CritterState,
  DraftCardOption,
  EngineEvent,
  EvoPodState,
  GadgetId,
  GameMode,
  HardpointSlot,
  HazardState,
  MapScale,
  MapScaleChoice,
  MatchConfig,
  MatchEndReason,
  MatchPlayerSeed,
  MatchState,
  MutationId,
  PendingDraftState,
  PrismWallState,
  RoundClockChoice,
  TeamId,
  TrickshotTag,
  TurnPhase,
  Vec3,
} from "./types.js";

export type { EngineEvent, MatchConfig, MatchPlayerSeed, PrismWallState };

/** Automatic early match victory threshold when any critter reaches 3 KOs. */
export const KO_WIN_TARGET = 3;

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
const COINS_BARREL_CHAIN_HIT = 15;
const COINS_ROUND_STIPEND = 35;
const COINS_TRAILING_BONUS = 15;
const COINS_UNLIMITED_POD_FALLBACK = 15;

const STANDARD_LIMITED_GADGETS: readonly GadgetId[] = [
  "vine_grapple",
  "spore_burst",
  "burrow_bore",
  "seeker_firefly",
  "mend_brew",
];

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
  if (mode !== "2v2") {
    return null;
  }
  if (rawTeam === 0 || rawTeam === "A") {
    return "A";
  }
  if (rawTeam === 1 || rawTeam === "B") {
    return "B";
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

function clonePrismWall(w: PrismWallState): PrismWallState {
  return {
    ...w,
    position: { ...w.position },
    normal: { ...w.normal },
  };
}

/**
 * Authoritative deterministic PvP match state machine for Critter Siege.
 * Drives 5-round persistent-island FFA and 2v2 matches, Siege Coins & Anytime Armory,
 * dynamic 60m Duel vs 144m Grand SDF maps, terrain carving, Spark Mines & interactive hazards,
 * fall damage, Evo Pod deferred drafting, Round 5 Two-Stage Ocean Deluge, and Apex evolution.
 */
export class MatchEngine {
  private readonly config: MatchConfig;
  private readonly roomCode: string;
  private readonly matchId: string;
  private readonly mapScale: MapScale;
  private readonly roundClock: RoundClockChoice;
  private readonly maxRounds: number;
  private readonly roundDurationSec: number;
  private readonly startingCoins: number;
  private readonly floodDurationSec: number;
  private readonly turnDurationSec: number;
  private readonly retreatDurationSec: number;
  private readonly unlockedBonusGadgets: GadgetId[];
  private readonly rng: () => number;

  private readonly _world: SdfWorld;
  private round = 1;
  private overdriveGrantedRound = 0;
  private turnNumber = 1;
  private phase: TurnPhase = "ACTIVE";
  private activePlayerId: string | null = null;
  private phaseTimeRemainingSec: number;
  private roundTimeRemainingSec: number;
  private waterLevel = INITIAL_WATER_LEVEL;
  private lastPrunedWaterLevel = INITIAL_WATER_LEVEL;
  private floodStartWaterLevel = INITIAL_WATER_LEVEL;
  private floodTargetWaterLevel: number | null = null;
  private matchEndReason: MatchEndReason | null = null;
  private wind: Vec3 = { x: 0, y: 0, z: 0 };
  private critters: CritterState[] = [];
  private evoPods: EvoPodState[] = [];
  private hazards: HazardState[] = [];
  private readonly thornTriggeredThisTurn = new Set<string>();
  private readonly geyserCushioned = new Set<string>();
  private readonly fallPeakY = new Map<string, number>();
  private readonly roundKills = new Map<string, number>();
  private pendingDrafts: PendingDraftState[] = [];
  private teamScores: Record<TeamId, number> = { A: 0, B: 0 };
  private winnerId: string | null = null;
  private winnerTeam: TeamId | null = null;
  private roundWinners: Array<string | TeamId | null> = [];
  private podCounter = 0;
  private prismWallCounter = 0;
  private ffaCursor = 0;
  private lastTeamTurn: TeamId | null = null;
  private teamCursor: Record<TeamId, number> = { A: 0, B: 0 };
  private roundCarryoverPlayerId: string | null = null;
  private prismWalls: PrismWallState[] = [];

  public constructor(config: MatchConfig) {
    this.config = config;
    this.roomCode = config.roomCode ?? config.matchId ?? "LOCAL";
    this.matchId = config.matchId ?? `match-${this.roomCode}-${config.seed}`;
    this.mapScale = resolveMapScale(config.mapScale, config.players.length);
    this.roundClock = config.roundClock ?? "blitz";
    this.maxRounds = Math.max(
      1,
      config.maxRounds ?? config.roundCount ?? DEFAULT_MAX_ROUNDS,
    );
    this.roundDurationSec = resolveRoundDurationSec(
      config.roundClock,
      config.roundDurationSec,
    );
    this.startingCoins = Math.max(
      0,
      Math.floor(config.startingCoins ?? DEFAULT_STARTING_COINS),
    );
    this.floodDurationSec = Math.max(
      0.5,
      config.floodDurationSec ?? DEFAULT_FLOOD_DURATION_SEC,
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
    this.roundTimeRemainingSec = this.roundDurationSec;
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

    // Construct persistent SDF island ONCE for the entire multi-round match!
    this._world = new SdfWorld(
      this.config.seed,
      this.config.theme,
      this.mapScale,
    );
    this.initializeCritters();
    this.rollWind();
    this.activePlayerId = this.selectInitialActiveCritter();
    this.markCritterActed(this.activePlayerId);
    this.phase = "ACTIVE";
    this.phaseTimeRemainingSec = this.turnDurationSec;
  }

  /** Persistent match SDF world (carved craters and tunnels remain across all rounds). */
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

  /** Fast O(1) read of whether the final-round warning tide countdown is active without cloning match state. */
  public isWarningTideActive(): boolean {
    const warnWindow = Math.min(
      ROUND5_WARNING_WINDOW_SEC,
      this.roundDurationSec * 0.5,
    );
    return (
      this.round >= this.maxRounds &&
      this.roundTimeRemainingSec <= warnWindow &&
      this.phase !== "FINAL_FLOOD" &&
      this.phase !== "MATCH_OVER"
    );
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
    const maxStepUp = this.mapScale === "grand" ? 20.0 : 16.0;
    const boundedPos: Vec3 = {
      x: clamp(position.x, 0.5, this._world.worldWidth - 0.5),
      y: clamp(
        Math.min(position.y, prevPos.y + maxStepUp),
        -10,
        this._world.worldHeight + 12,
      ),
      z: clamp(position.z, 0.5, this._world.worldDepth - 0.5),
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
        : prevPos.y + 0.15;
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
        y: boundedPos.y,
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

    // Guard against stepping/teleporting deep inside solid rock while allowing valid slopes & water plunges
    if (
      nextPos.y > this.waterLevel &&
      this._world.sample(nextPos.x, nextPos.y + 0.5, nextPos.z) < -1.5
    ) {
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

    critter.position = { ...nextPos };
    critter.yaw = yaw;
    critter.pitch = pitch;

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
          this.resolveWaterContact(target, attacker),
        settleGeyserLanding: critter.isBot,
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
    } else if (hitSparkMine) {
      this.geyserCushioned.delete(playerId);
      this.fallPeakY.set(playerId, critter.position.y);
    } else if (critter.alive && critter.position.y > this.waterLevel) {
      const grounded = this._world.isSolid(
        nextPos.x,
        nextPos.y - 0.55,
        nextPos.z,
      );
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
          const prevWasGrounded = this._world.isSolid(
            prevPos.x,
            prevPos.y - 0.55,
            prevPos.z,
          );
          const stepHoriz = Math.hypot(
            nextPos.x - prevPos.x,
            nextPos.z - prevPos.z,
          );
          // Only bypass fall damage on single-step grounded-to-grounded walks; airborne falls always track peakY
          if (!(prevWasGrounded && stepHoriz > 3.5 && prevPeak <= prevPos.y + 0.1)) {
            const peakY = Math.max(prevPeak, prevPos.y);
            const drop = peakY - nextPos.y;
            if (drop > FALL_DAMAGE_THRESHOLD_M) {
              const stats = computeCritterStats(critter.species, critter.equipped);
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
      }
    }

    // Check water contact (Cycle 1-8 Rescue Parachute -35 HP vs Sudden Death Lethal)
    if (critter.alive && critter.position.y <= this.waterLevel) {
      events.push(...this.resolveWaterContact(critter));
    }

    // Check 3-KO automatic early match win before round/turn transitions
    const koLimitWinner = this.findKoLimitWinner();
    if (koLimitWinner) {
      events.push(...this.concludeMatchByKoLimit(koLimitWinner));
      return events;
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

  /** Execute non-turn-ending utility actions (Vine Grapple, Prism Wall, Mend Brew, or Sky Bomber drop). */
  public applyUtility(
    playerId: string,
    action: {
      gadgetId: "vine_grapple" | "prism_wall" | "mend_brew" | "sky_bomber_drop";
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
      const healCap = GADGET_CATALOG.mend_brew.healAmount ?? 45;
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
      };
      // Exclude shooter from drop blast so airborne Sky Bomber cannot self-blast
      const otherCritters = this.critters.filter((c) => c.id !== playerId);
      const sim = simulateShot(
        this._world,
        otherCritters,
        dropParams,
        this.wind,
        this.waterLevel,
        this.prismWalls,
      );
      events.push(...this.applySimulationOutcome(critter, "gale_mortar", sim));
      const dropKoWinner = this.findKoLimitWinner();
      if (dropKoWinner) {
        events.push(...this.concludeMatchByKoLimit(dropKoWinner));
        return events;
      }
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
      const reach = computeGrappleReach(this.mapScale, critter.species);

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
              this.resolveWaterContact(target, attacker),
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
          events.push(...this.resolveWaterContact(critter));
        }
        const grappleKoWinner = this.findKoLimitWinner();
        if (grappleKoWinner) {
          events.push(...this.concludeMatchByKoLimit(grappleKoWinner));
          return events;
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

    if (action.gadgetId === "prism_wall") {
      if (this.phase !== "ACTIVE") {
        return [];
      }
      if (!critter.loadout.includes("prism_wall")) {
        return [];
      }
      const charges = critter.gadgetCharges.prism_wall;
      if (charges !== null && charges <= 0) {
        return [];
      }
      if (charges !== null) {
        critter.gadgetCharges.prism_wall = charges - 1;
      }
      const horizLen = Math.hypot(normDir.x, normDir.z);
      const normal: Vec3 =
        horizLen > 1e-6
          ? { x: normDir.x / horizLen, y: 0, z: normDir.z / horizLen }
          : { x: 0, y: 0, z: 1 };
      const wx = critter.position.x + normal.x * 2.4;
      const wz = critter.position.z + normal.z * 2.4;
      const surfY = this._world.getSurfaceY(wx, wz);
      const wy =
        surfY !== null && Math.abs(surfY - critter.position.y) <= 2.0
          ? surfY
          : critter.position.y;
      const wallPos: Vec3 = { x: wx, y: wy, z: wz };
      const wall: PrismWallState = {
        id: `wall-r${this.round}-${++this.prismWallCounter}`,
        ownerId: playerId,
        position: wallPos,
        normal,
        width: 3.6,
        height: 2.8,
        turnsLeft: Math.max(2, this.critters.length * 2),
        active: true,
      };
      this.prismWalls.push(wall);
      events.push({
        type: "PRISM_WALL_DEPLOYED",
        wall: clonePrismWall(wall),
      });
      return events;
    }

    return events;
  }

  /**
   * Anytime Armory purchase, refill, or 50% trade-in swap.
   * Allowed during ACTIVE, RESOLVING, RETREAT, DRAFT_IF_READY, and ROUND_DRAFT for any critter
   * in the match (even while waiting for rivals' turns). Disallowed in LOBBY, FINAL_FLOOD, MATCH_OVER.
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
    if (!Object.prototype.hasOwnProperty.call(GADGET_CATALOG, gadgetId)) {
      return [];
    }
    const def = GADGET_CATALOG[gadgetId];
    if (def.isOverdrive) {
      return [];
    }

    // Case A — Refill Owned Limited Ability
    if (critter.loadout.includes(gadgetId)) {
      if (def.startingCharges === null || def.refillCost <= 0) {
        return [];
      }
      if (critter.coins < def.refillCost) {
        return [];
      }
      critter.coins -= def.refillCost;
      const current = critter.gadgetCharges[gadgetId] ?? 0;
      critter.gadgetCharges[gadgetId] = current + def.startingCharges;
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
    };

    const simulation = simulateShot(
      this._world,
      this.critters,
      params,
      this.wind,
      this.waterLevel,
      this.prismWalls,
    );

    const events: EngineEvent[] = this.applySimulationOutcome(
      shooter,
      fire.gadgetId,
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
   * Finalize RESOLVING phase: end round if decisive, handle deferred round time-up,
   * enter RETREAT (6s) if shooter survived, or skip RETREAT cleanly if shooter KO'd (Review Focus #2).
   */
  public completeResolving(): EngineEvent[] {
    if (this.phase !== "RESOLVING") {
      return [];
    }
    const koLimitWinner = this.findKoLimitWinner();
    if (koLimitWinner) {
      return this.concludeMatchByKoLimit(koLimitWinner);
    }
    if (this.checkRoundEnded()) {
      return this.finishRound();
    }
    if (this.roundTimeRemainingSec <= 0) {
      if (this.round >= this.maxRounds) {
        const roundResult = this.recordRoundWinner();
        return [
          {
            type: "ROUND_ENDED",
            round: this.round,
            winnerLabel: roundResult.winnerLabel,
          },
          ...this.startFinalFlood(),
        ];
      }
      return this.finishRoundOnTimeUp(false);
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

    // Review Focus #2: Self-KO or thorns KO skips RETREAT entirely
    return this.enterDraftOrNextTurn();
  }

  /** Allow the active critter to conclude RETREAT early once repositioned, tightening match tempo. */
  public applyEndRetreat(playerId: string): EngineEvent[] {
    if (this.phase !== "RETREAT" || playerId !== this.activePlayerId) {
      return [];
    }
    const koLimitWinner = this.findKoLimitWinner();
    if (koLimitWinner) {
      return this.concludeMatchByKoLimit(koLimitWinner);
    }
    if (this.checkRoundEnded()) {
      return this.finishRound();
    }
    return this.enterDraftOrNextTurn();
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
        const fallDmg = computeFallDamage(
          settled.fallDrop,
          stats.fallDamageResist,
        );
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
            this.resolveWaterContact(target, attacker),
          settleGeyserLanding: critter.isBot,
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
        events.push(...this.resolveWaterContact(critter));
      }
      const burrowKoWinner = this.findKoLimitWinner();
      if (burrowKoWinner) {
        events.push(...this.concludeMatchByKoLimit(burrowKoWinner));
        return events;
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

    const oldMaxHp = critter.maxHp;
    const hadAegis = critter.equipped.crest === "aegis_crest";
    critter.equipped = {
      ...critter.equipped,
      [mutDef.slot]: mutationId,
    };

    const stats = computeCritterStats(critter.species, critter.equipped);
    critter.apex = computeApexSynergy(critter.equipped);
    critter.maxHp = stats.maxHp;
    critter.maxMoveDistance = this.computeMaxMoveDistance(
      critter.species,
      critter.equipped,
    );

    if (critter.alive) {
      if (stats.maxHp > oldMaxHp) {
        critter.hp = Math.min(stats.maxHp, critter.hp + (stats.maxHp - oldMaxHp));
      } else {
        critter.hp = Math.min(stats.maxHp, critter.hp);
      }
    }

    if (critter.equipped.crest === "aegis_crest" && !hadAegis) {
      critter.roundShieldRemaining = Math.max(
        critter.roundShieldRemaining,
        stats.roundShieldHits,
      );
    } else if (critter.equipped.crest !== "aegis_crest") {
      critter.roundShieldRemaining = 0;
    }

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

  /** Advance round clock, Round 5 Two-Stage Ocean Deluge, and phase countdown timers. */
  public tick(dtSec: number): EngineEvent[] {
    if (!Number.isFinite(dtSec) || dtSec <= 0) {
      return [];
    }
    if (this.phase === "MATCH_OVER" || this.phase === "LOBBY") {
      return [];
    }

    // Stage 2: Final Round Ocean Deluge engulfment sequence
    if (this.phase === "FINAL_FLOOD") {
      const events: EngineEvent[] = [];
      this.phaseTimeRemainingSec = Math.max(
        0,
        this.phaseTimeRemainingSec - dtSec,
      );
      const t =
        1 -
        this.phaseTimeRemainingSec / Math.max(0.001, this.floodDurationSec);
      const u = Math.pow(Math.max(0, Math.min(1, t)), 1.35);
      const target =
        this.floodTargetWaterLevel ??
        Math.max(
          this._world.getHighestSolidY() + 3.5,
          this._world.worldHeight * 0.78,
        );
      this.waterLevel = Number(
        (
          this.floodStartWaterLevel +
          (target - this.floodStartWaterLevel) * u
        ).toFixed(3),
      );

      for (const c of this.critters) {
        if (c.alive && this.waterLevel >= c.position.y + 0.35) {
          c.alive = false;
          c.hp = 0;
          events.push({
            type: "CRITTER_ENGULFED",
            playerId: c.id,
            position: { ...c.position },
            waterLevel: this.waterLevel,
          });
        }
      }

      if (this.phaseTimeRemainingSec <= 0) {
        this.waterLevel = Number(target.toFixed(3));
        for (const c of this.critters) {
          if (c.alive) {
            c.alive = false;
            c.hp = 0;
            events.push({
              type: "CRITTER_ENGULFED",
              playerId: c.id,
              position: { ...c.position },
              waterLevel: this.waterLevel,
            });
          }
        }
        const matchDecision = this.evaluateMatchWinner();
        this.phase = "MATCH_OVER";
        this.activePlayerId = null;
        if (!matchDecision.tied) {
          this.winnerId = matchDecision.winnerId;
          this.winnerTeam = matchDecision.winnerTeam;
          this.matchEndReason = "flood_ko";
          events.push({
            type: "MATCH_ENDED",
            winnerLabel: matchDecision.label,
          });
        } else {
          this.winnerId = null;
          this.winnerTeam = null;
          this.matchEndReason = "flood_draw";
          events.push({
            type: "MATCH_ENDED",
            winnerLabel: "No Winner — Engulfed by the Ocean",
          });
        }
        events.push({
          type: "PHASE_CHANGED",
          phase: "MATCH_OVER",
          activePlayerId: null,
        });
      }
      return events;
    }

    const events: EngineEvent[] = [];

    // Decrement round timer during active combat phases
    if (
      this.phase === "ACTIVE" ||
      this.phase === "RESOLVING" ||
      this.phase === "RETREAT"
    ) {
      this.roundTimeRemainingSec = Math.max(
        0,
        this.roundTimeRemainingSec - dtSec,
      );

      // Escalating Final-Minute Overdrive Super-Weapon auto-grant (Rounds 1-5)
      const overdriveWindow = Math.min(
        FINAL_MINUTE_WINDOW_SEC,
        this.roundDurationSec * 0.5,
      );
      const combatContinues =
        this.roundTimeRemainingSec > 0 || this.phase === "RESOLVING";
      if (
        combatContinues &&
        this.roundTimeRemainingSec <= overdriveWindow &&
        this.overdriveGrantedRound < this.round
      ) {
        this.overdriveGrantedRound = this.round;
        const overdriveId = getOverdriveGadgetForRound(this.round);
        for (const c of this.critters) {
          if (!c.alive) continue;
          c.overdriveGadget = overdriveId;
          c.gadgetCharges[overdriveId] = 1;
        }
        events.push({
          type: "OVERDRIVE_GRANTED",
          round: this.round,
          gadgetId: overdriveId,
        });
      }

      // Round 5 Stage 1: Final 60s Warning Tide Creep
      const warnWindow = Math.min(
        ROUND5_WARNING_WINDOW_SEC,
        this.roundDurationSec * 0.5,
      );
      if (
        this.round >= this.maxRounds &&
        this.roundTimeRemainingSec > 0 &&
        this.roundTimeRemainingSec <= warnWindow
      ) {
        const p = 1 - this.roundTimeRemainingSec / Math.max(0.001, warnWindow);
        const desiredWater = Number(
          (INITIAL_WATER_LEVEL + ROUND5_WARNING_TIDE_RISE * p).toFixed(3),
        );
        if (desiredWater > this.waterLevel) {
          const prevStep = Math.floor(
            (this.waterLevel - INITIAL_WATER_LEVEL) / 0.5,
          );
          this.waterLevel = desiredWater;
          const nextStep = Math.floor(
            (this.waterLevel - INITIAL_WATER_LEVEL) / 0.5,
          );
          if (nextStep > prevStep) {
            events.push({ type: "WATER_ROSE", waterLevel: this.waterLevel });
          }
        }

        if (this.waterLevel - this.lastPrunedWaterLevel >= 0.25) {
          this.lastPrunedWaterLevel = this.waterLevel;
          Hazards.pruneSubmergedHazards(
            this._world,
            this.hazards,
            this.waterLevel,
          );
        }

        let submergedAny = false;
        for (const c of this.critters) {
          if (c.alive && c.position.y <= this.waterLevel) {
            c.alive = false;
            c.hp = 0;
            submergedAny = true;
            events.push({
              type: "CRITTER_ENGULFED",
              playerId: c.id,
              position: { ...c.position },
              waterLevel: this.waterLevel,
            });
          }
        }
        if (submergedAny && this.phase !== "RESOLVING") {
          const tideKoWinner = this.findKoLimitWinner();
          if (tideKoWinner) {
            events.push(...this.concludeMatchByKoLimit(tideKoWinner));
            return events;
          }
          if (this.checkRoundEnded()) {
            events.push(...this.finishRound());
            return events;
          }
          if (
            (this.phase === "ACTIVE" || this.phase === "RETREAT") &&
            this.activePlayerId
          ) {
            const active = this.findCritter(this.activePlayerId);
            if (active && !active.alive) {
              events.push(...this.enterDraftOrNextTurn());
              return events;
            }
          }
        }
      }

      // Round Clock Hit 0:00 (defer cutoff while a fired shot is still mid-flight in RESOLVING)
      if (this.roundTimeRemainingSec <= 0 && this.phase !== "RESOLVING") {
        const koLimitWinner = this.findKoLimitWinner();
        if (koLimitWinner) {
          events.push(...this.concludeMatchByKoLimit(koLimitWinner));
          return events;
        }
        if (this.checkRoundEnded()) {
          events.push(...this.finishRound());
          return events;
        }
        if (this.round >= this.maxRounds) {
          const roundResult = this.recordRoundWinner();
          events.push({
            type: "ROUND_ENDED",
            round: this.round,
            winnerLabel: roundResult.winnerLabel,
          });
          events.push(...this.startFinalFlood());
          return events;
        }
        events.push(...this.finishRoundOnTimeUp(this.phase === "ACTIVE"));
        return events;
      }
    }

    this.phaseTimeRemainingSec = Math.max(0, this.phaseTimeRemainingSec - dtSec);
    if (this.phaseTimeRemainingSec > 0) {
      return events;
    }

    if (this.phase === "ACTIVE") {
      events.push(...this.enterDraftOrNextTurn());
      return events;
    }
    if (this.phase === "RESOLVING") {
      events.push(...this.completeResolving());
      return events;
    }
    if (this.phase === "RETREAT") {
      events.push(...this.enterDraftOrNextTurn());
      return events;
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
      return events;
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
      theme: this.config.theme,
      mode: this.config.mode,
      mapScale: this.mapScale,
      roundClock: this.roundClock,
      phase: this.phase,
      round: this.round,
      maxRounds: this.maxRounds,
      overdriveGrantedRound: this.overdriveGrantedRound,
      turnNumber: this.turnNumber,
      activeCritterId: this.activePlayerId,
      activePlayerId: this.activePlayerId,
      phaseTimerMs: Math.round(this.phaseTimeRemainingSec * 1000),
      phaseTimeRemainingSec: Number(this.phaseTimeRemainingSec.toFixed(4)),
      roundTimeRemainingSec: Number(this.roundTimeRemainingSec.toFixed(4)),
      roundDurationSec: this.roundDurationSec,
      waterLevel: this.waterLevel,
      floodTargetWaterLevel: this.floodTargetWaterLevel,
      matchEndReason: this.matchEndReason,
      wind: { ...this.wind },
      critters: this.critters.map(cloneCritter),
      evoPods: this.evoPods.map(clonePod),
      hazards: this.hazards.map(Hazards.cloneHazard),
      prismWalls: this.prismWalls
        .filter((w) => w.active)
        .map(clonePrismWall),
      pendingDrafts: this.pendingDrafts.map(cloneDraft),
      carveLog: this._world.getCarveLog(),
      scores,
      teamScores: { ...this.teamScores },
      winnerId: this.winnerId,
      winnerTeam: this.winnerTeam,
      roundWinners: [...this.roundWinners],
    };
  }

  private awardCoins(
    critter: CritterState,
    amount: number,
    reason: string,
  ): EngineEvent {
    critter.coins += amount;
    return {
      type: "COINS_EARNED",
      playerId: critter.id,
      amount,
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

  private getRoundCycle(): number {
    return (
      Math.floor((this.turnNumber - 1) / Math.max(1, this.critters.length)) + 1
    );
  }

  private isSuddenDeath(): boolean {
    const warnWindow = Math.min(
      ROUND5_WARNING_WINDOW_SEC,
      this.roundDurationSec * 0.5,
    );
    return (
      this.getRoundCycle() >= 9 ||
      (this.round >= this.maxRounds && this.roundTimeRemainingSec <= warnWindow)
    );
  }

  private findRescuePosition(critter: CritterState): Vec3 {
    const candidates = this._world.findDrySurfacePoints(
      Math.max(4, this.critters.length),
      this.waterLevel,
      this.mapScale === "grand" ? 10.0 : 5.0,
      this.round * 131 + this.turnNumber * 17 + critter.seatIndex,
    );
    const dry = candidates.filter((pt) => pt.y > this.waterLevel + 1.0);
    const chosen =
      dry[critter.seatIndex % Math.max(1, dry.length)] ??
      dry[0] ??
      candidates[0];
    if (chosen) {
      return { ...chosen };
    }
    const centerSurf = this._world.getSurfaceY(
      this._world.centerX,
      this._world.centerZ,
    );
    return {
      x: this._world.centerX,
      y: Math.max(this.waterLevel + 2.0, centerSurf ?? 10.0),
      z: this._world.centerZ,
    };
  }

  private resolveWaterContact(
    critter: CritterState,
    attacker?: CritterState | null,
  ): EngineEvent[] {
    if (!critter.alive || critter.position.y > this.waterLevel) {
      return [];
    }
    this.geyserCushioned.delete(critter.id);
    if (!this.isSuddenDeath()) {
      const splashDamage = 35;
      critter.hp = Math.max(0, critter.hp - splashDamage);
      if (critter.hp <= 0) {
        critter.alive = false;
        critter.hp = 0;
        if (
          attacker &&
          attacker.id !== critter.id &&
          !this.areTeammates(attacker, critter)
        ) {
          return this.awardEnemyKo(attacker);
        }
        return [];
      }
      const safePos = this.findRescuePosition(critter);
      critter.position = { ...safePos };
      critter.velocity = { x: 0, y: 0, z: 0 };
      this.fallPeakY.set(critter.id, safePos.y);
      return [
        {
          type: "WATER_RESCUED",
          playerId: critter.id,
          position: safePos,
          damage: splashDamage,
        },
      ];
    }

    critter.alive = false;
    critter.hp = 0;
    if (
      attacker &&
      attacker.id !== critter.id &&
      !this.areTeammates(attacker, critter)
    ) {
      return this.awardEnemyKo(attacker);
    }
    return [];
  }

  private initializeCritters(): void {
    const spawns = this._world.findSpawnPoints(this.config.players.length);
    const centerX = this._world.centerX;
    const centerZ = this._world.centerZ;
    this.fallPeakY.clear();
    this.geyserCushioned.clear();
    this.critters = this.config.players.map((p, idx) => {
      const spawn = spawns[idx] ?? { x: centerX + idx, y: 10.0, z: centerZ };
      const team = normalizeTeam(this.config.mode, p.team, idx);
      const stats = computeCritterStats(p.species, {});
      const startingKit = validateAndBuildStartingLoadout(
        p.startingLoadout,
        this.startingCoins,
      );
      this.fallPeakY.set(p.id, spawn.y);
      return {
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
        hp: stats.maxHp,
        maxHp: stats.maxHp,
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
        roundShieldRemaining: stats.roundShieldHits,
        kills: 0,
        damageDealt: 0,
        podsCollected: 0,
        score: 0,
        droneNudgeUsedThisTurn: false,
        retreatBurrowUsedThisTurn: false,
        skyBomberDropUsedThisTurn: false,
        grappleUsedThisTurn: false,
        actedThisRound: false,
        colorIndex: idx,
        color: p.color ?? DEFAULT_COLORS[idx % DEFAULT_COLORS.length] ?? "#e67e22",
      };
    });
    this.hazards = Hazards.createRoundHazards(this._world, this.round, spawns);
    this.thornTriggeredThisTurn.clear();
    this.roundKills.clear();
  }

  private findCritter(id: string): CritterState | undefined {
    return this.critters.find((c) => c.id === id);
  }

  private areTeammates(a: CritterState, b: CritterState): boolean {
    return (
      this.config.mode === "2v2" &&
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
    if (this.config.mode === "2v2" && attacker.team) {
      this.teamScores[attacker.team] += 1;
    }
    attacker.evoCharge = Math.min(100, attacker.evoCharge + 50);
    if (attacker.evoCharge >= 100) {
      attacker.pendingEvoDraft = true;
    }
    return [this.awardCoins(attacker, COINS_ENEMY_KO, "enemy_ko")];
  }

  private markCritterActed(playerId: string | null): void {
    if (!playerId) return;
    const active = this.findCritter(playerId);
    if (active) {
      active.actedThisRound = true;
    }
  }

  private enforceMinimumBreeze(wind: Vec3): Vec3 {
    const clamped = clampWind(wind);
    const speed = Math.hypot(clamped.x, clamped.z);
    if (speed >= MIN_WIND_SPEED) {
      return clamped;
    }
    const angle =
      speed > 1e-4 ? Math.atan2(clamped.z, clamped.x) : this.rng() * Math.PI * 2;
    return clampWind({
      x: Math.cos(angle) * MIN_WIND_SPEED,
      y: 0,
      z: Math.sin(angle) * MIN_WIND_SPEED,
    });
  }

  private rollWind(): void {
    const angle = this.rng() * Math.PI * 2;
    const speed = MIN_WIND_SPEED + this.rng() * (3.0 - MIN_WIND_SPEED);
    this.wind = clampWind({
      x: Math.cos(angle) * speed,
      y: 0,
      z: Math.sin(angle) * speed,
    });
  }

  private shiftWindSlightly(): void {
    const dx = (this.rng() * 2 - 1) * 0.45;
    const dz = (this.rng() * 2 - 1) * 0.45;
    this.wind = this.enforceMinimumBreeze({
      x: this.wind.x + dx,
      y: 0,
      z: this.wind.z + dz,
    });
  }

  private selectInitialActiveCritter(
    preferredPlayerId?: string | null,
  ): string | null {
    if (this.critters.length === 0) {
      return null;
    }
    if (preferredPlayerId) {
      const idx = this.critters.findIndex(
        (c) => c.id === preferredPlayerId && c.alive,
      );
      const preferred = idx >= 0 ? this.critters[idx] : undefined;
      if (preferred) {
        if (this.config.mode === "2v2") {
          if (preferred.team) {
            const teamMembers = this.critters.filter(
              (c) => c.team === preferred.team,
            );
            const idxInTeam = teamMembers.indexOf(preferred);
            if (idxInTeam >= 0 && teamMembers.length > 0) {
              this.teamCursor[preferred.team] =
                (idxInTeam + 1) % teamMembers.length;
            }
            this.lastTeamTurn = preferred.team;
          }
        } else {
          this.ffaCursor = idx;
        }
        return preferred.id;
      }
    }
    if (this.config.mode === "2v2") {
      this.teamCursor = { A: 0, B: 0 };
      const startTeam: TeamId = (this.round - 1) % 2 === 0 ? "A" : "B";
      const orderedTeams: TeamId[] =
        startTeam === "A" ? ["A", "B"] : ["B", "A"];
      for (const team of orderedTeams) {
        const members = this.critters.filter((c) => c.team === team);
        if (members.length === 0) continue;
        const memberOffset = Math.floor((this.round - 1) / 2) % members.length;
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
   * Review Focus #3: In 2v2 mode, strictly alternates Team A <-> Team B turns
   * with per-team round-robin cursors even when one team has fewer alive critters.
   */
  private selectNextActiveCritter(): string | null {
    if (this.config.mode === "2v2") {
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

    // Loadout full (or candidate is unlimited) -> increment an owned limited gadget
    const ownedLimited = critter.loadout.filter(
      (id) => GADGET_CATALOG[id].startingCharges !== null,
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

        if (kind === "med_berry") {
          const prevHp = critter.hp;
          critter.hp = Math.min(critter.maxHp, critter.hp + 55);
          const healedHp = critter.hp - prevHp;
          events.push({
            type: "EVO_POD_COLLECTED",
            playerId: critter.id,
            podId: pod.id,
            bonusGadget: null,
            podKind: "med_berry",
            healedHp,
          });
          events.push(
            this.awardCoins(critter, COINS_POD_COLLECTED, "pod_collected"),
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
    gadgetId: GadgetId,
    simulation: ReturnType<typeof simulateShot>,
  ): EngineEvent[] {
    const events: EngineEvent[] = [];
    const preImpactPositions = new Map<string, Vec3>();
    for (const c of this.critters) {
      preImpactPositions.set(c.id, { ...c.position });
    }

    for (const op of simulation.carveOps) {
      const dirtyChunks = this._world.applyCarve(op);
      if (dirtyChunks.length > 0) {
        events.push({ type: "TERRAIN_CARVED", op, dirtyChunks });
      }
    }

    const resolvedHits: CritterHitResult[] = [];

    for (const hit of simulation.hits) {
      const resolvedHit: CritterHitResult = {
        ...hit,
        knockbackVelocity: { ...hit.knockbackVelocity },
        newPosition: { ...hit.newPosition },
      };
      resolvedHits.push(resolvedHit);

      const target = this.findCritter(hit.critterId);
      if (!target) continue;

      const prevHp = target.hp;
      target.position = { ...hit.newPosition };
      const absorbedCount =
        hit.shieldHitsAbsorbed ?? (hit.shieldAbsorbed ? 1 : 0);
      if (absorbedCount > 0 && target.roundShieldRemaining > 0) {
        target.roundShieldRemaining = Math.max(
          0,
          target.roundShieldRemaining - absorbedCount,
        );
      }

      const isSelf = target.id === shooter.id;
      const isFriendly = !isSelf && this.areTeammates(shooter, target);
      const thornsAttacker =
        isSelf && hit.thornsSourceId
          ? this.findCritter(hit.thornsSourceId) ?? null
          : null;
      const creditAttacker =
        thornsAttacker &&
        thornsAttacker.id !== target.id &&
        !this.areTeammates(thornsAttacker, target)
          ? thornsAttacker
          : !isSelf && !isFriendly
            ? shooter
            : null;

      let totalCreditDamage = hit.damage;
      const deferredWaterEvents: EngineEvent[] = [];

      if (hit.drowned && !this.isSuddenDeath() && target.alive) {
        // Cycles 1-8 Water Rescue Parachute: blast damage + 35 splash damage, rescue if still > 0 HP
        target.hp = Math.max(0, prevHp - hit.damage);
        if (target.hp <= 0) {
          target.alive = false;
          if (creditAttacker) {
            deferredWaterEvents.push(...this.awardEnemyKo(creditAttacker));
          }
          resolvedHit.newHp = 0;
          resolvedHit.knockedOut = true;
        } else {
          target.position = {
            ...target.position,
            y: Math.min(target.position.y, this.waterLevel),
          };
          deferredWaterEvents.push(
            ...this.resolveWaterContact(target, creditAttacker),
          );
          const actualDealt = Math.max(hit.damage, prevHp - target.hp);
          totalCreditDamage = actualDealt;
          resolvedHit.damage = actualDealt;
          if (target.alive) {
            // Sync SHOT_RESOLVED hit entry so rescued critters don't report stale drowned/0 HP state
            resolvedHit.newPosition = { ...target.position };
            resolvedHit.newHp = target.hp;
            resolvedHit.drowned = false;
            resolvedHit.knockedOut = false;
          } else {
            resolvedHit.newHp = 0;
            resolvedHit.knockedOut = true;
          }
        }
      } else {
        target.hp = hit.newHp;
        if (hit.knockedOut && target.alive) {
          target.alive = false;
          // Review Focus #2 & #3: Only true enemy KOs (or reflected enemy thorns KOs) award KO credit!
          if (creditAttacker) {
            deferredWaterEvents.push(...this.awardEnemyKo(creditAttacker));
          }
        }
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

    for (const wallId of simulation.shatteredPrismWallIds ?? []) {
      const wall = this.prismWalls.find((w) => w.id === wallId && w.active);
      if (wall) {
        wall.active = false;
        events.push({
          type: "PRISM_WALL_SHATTERED",
          wallId: wall.id,
          position: { ...wall.position },
        });
      }
    }

    const shotSimTags = new Set<TrickshotTag>(simulation.trickshotTags ?? []);
    if (this.config.mode === "2v2") {
      // Remove enemy-targeted tags if only teammates were hit
      const enemySimHits = resolvedHits.filter((h) => {
        const t = this.findCritter(h.critterId);
        return (
          t !== undefined &&
          t.id !== shooter.id &&
          !this.areTeammates(shooter, t) &&
          (h.damage > 0 || h.drowned || h.shieldAbsorbed)
        );
      });
      if (enemySimHits.length === 0) {
        shotSimTags.clear();
      } else if (enemySimHits.length < 2) {
        shotSimTags.delete("multi_hit");
      }
    }

    const shotResolvedEvent: Extract<EngineEvent, { type: "SHOT_RESOLVED" }> = {
      type: "SHOT_RESOLVED",
      shooterId: shooter.id,
      gadgetId,
      simulation: {
        ...simulation,
        hits: resolvedHits,
        ...(shotSimTags.size > 0
          ? { trickshotTags: Array.from(shotSimTags) }
          : {}),
      },
    };
    events.push(shotResolvedEvent);

    const preBarrelPositions = new Map<string, Vec3>();
    for (const c of this.critters) {
      preBarrelPositions.set(c.id, { ...c.position });
    }

    // Trigger Blast Barrel & Spark Mine chain detonations from damaging projectile/melee impacts
    const damagingImpacts = simulation.impacts.filter(
      (imp) => imp.damageRadius > 0 || imp.baseDamage > 0,
    );
    const chainEvents = Hazards.resolveBarrelChainDetonations({
      world: this._world,
      hazards: this.hazards,
      critters: this.critters,
      shooter,
      initialImpacts: damagingImpacts,
      waterLevel: this.waterLevel,
      preImpactPositions,
      areTeammates: (a, b) => this.areTeammates(a, b),
      onEnemyDamage: (attacker, damage, source) =>
        this.awardHazardEnemyDamageCoins(
          attacker,
          damage,
          source ?? "blast_barrel",
        ),
      onEnemyKo: (attacker) => this.awardEnemyKo(attacker),
      onWaterContact: (target, attacker) =>
        this.resolveWaterContact(target, attacker),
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
      shotResolvedEvent.simulation.trickshotTags = Array.from(shotSimTags);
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
            onEnemyDamage: (attacker, damage, source) =>
              this.awardHazardEnemyDamageCoins(attacker, damage, source),
            onEnemyKo: (attacker) => this.awardEnemyKo(attacker),
            onWaterContact: (affected, attacker) =>
              this.resolveWaterContact(affected, attacker),
            settleGeyserLanding: true,
          },
        );
        events.push(...postHazEvs);
      }
    }

    for (const c of this.critters) {
      this.fallPeakY.set(c.id, c.position.y);
    }

    return events;
  }

  private enterDraftOrNextTurn(): EngineEvent[] {
    const active = this.activePlayerId
      ? this.findCritter(this.activePlayerId)
      : null;

    if (active && active.pendingEvoDraft) {
      active.pendingEvoDraft = false;
      active.evoCharge = Math.max(0, active.evoCharge - 100);
      this.pendingDrafts = [this.buildDraftForPlayer(active, 0)];
      this.phase = "DRAFT_IF_READY";
      this.phaseTimeRemainingSec = DEFAULT_DRAFT_DURATION_SEC;
      return [
        {
          type: "PHASE_CHANGED",
          phase: "DRAFT_IF_READY",
          activePlayerId: active.id,
        },
      ];
    }

    return this.advanceToNextTurn();
  }

  private advanceToNextTurn(): EngineEvent[] {
    const events: EngineEvent[] = [];
    this.turnNumber += 1;
    this.thornTriggeredThisTurn.clear();
    this.geyserCushioned.clear();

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

    // Decay temporary prism walls & land parachuting pods
    this.prismWalls = this.prismWalls
      .filter((w) => w.active)
      .map((w) => ({ ...w, turnsLeft: w.turnsLeft - 1 }))
      .filter((w) => w.turnsLeft > 0);
    for (const pod of this.evoPods) {
      if (!pod.collected && pod.parachuting) {
        pod.parachuting = false;
      }
    }

    this.shiftWindSlightly();

    // Sudden Death rising water begins at Cycle 9 (preserves persistent island without crumbleOuterRing)
    const suddenDeathTurn = Math.max(1, this.critters.length) * 8 + 1;
    if (this.turnNumber >= suddenDeathTurn) {
      this.waterLevel = Number((this.waterLevel + 0.65).toFixed(2));
      Hazards.pruneSubmergedHazards(this._world, this.hazards, this.waterLevel);
      events.push({ type: "WATER_ROSE", waterLevel: this.waterLevel });

      for (const c of this.critters) {
        if (!c.alive) continue;
        if (c.position.y <= this.waterLevel) {
          c.position = {
            ...c.position,
            y: Math.min(c.position.y, this.waterLevel),
          };
          c.alive = false;
          c.hp = 0;
        }
      }

      if (this.checkRoundEnded()) {
        events.push(...this.finishRound());
        return events;
      }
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

    const prevActiveId = this.activePlayerId;
    this.activePlayerId = this.selectNextActiveCritter();
    if (!this.activePlayerId) {
      this.activePlayerId = prevActiveId;
      events.push(...this.finishRound());
      return events;
    }
    this.markCritterActed(this.activePlayerId);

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
    const podCycle = ["evo_dna", "med_berry", "super_gadget"] as const;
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
    if (this.config.mode === "2v2") {
      const aliveA = this.critters.some((c) => c.team === "A" && c.alive);
      const aliveB = this.critters.some((c) => c.team === "B" && c.alive);
      return !aliveA || !aliveB;
    }
    const aliveCount = this.critters.filter((c) => c.alive).length;
    return aliveCount <= 1;
  }

  private startFinalFlood(): EngineEvent[] {
    this.phase = "FINAL_FLOOD";
    this.activePlayerId = null;
    this.phaseTimeRemainingSec = this.floodDurationSec;
    this.floodStartWaterLevel = this.waterLevel;
    this.floodTargetWaterLevel = Number(
      Math.max(
        this._world.getHighestSolidY() + 3.5,
        this._world.worldHeight * 0.78,
      ).toFixed(3),
    );
    return [
      {
        type: "FINAL_FLOOD_STARTED",
        targetWaterLevel: this.floodTargetWaterLevel,
        durationSec: this.floodDurationSec,
      },
      {
        type: "PHASE_CHANGED",
        phase: "FINAL_FLOOD",
        activePlayerId: null,
      },
    ];
  }

  private awardEndOfRoundStipends(trailingIds: ReadonlySet<string>): EngineEvent[] {
    const events: EngineEvent[] = [];
    for (const c of this.critters) {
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

  private enterRoundDraft(preserveActiveTurn = false): EngineEvent[] {
    const events: EngineEvent[] = [];
    const trailingIds = this.getTrailingPlayerIds();
    events.push(...this.awardEndOfRoundStipends(trailingIds));
    this.pendingDrafts = this.critters.map((c) =>
      this.buildDraftForPlayer(c, trailingIds.has(c.id) ? 1 : 0),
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
    this.roundCarryoverPlayerId =
      preserveActiveTurn && this.activePlayerId ? this.activePlayerId : null;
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

  private findKoLimitWinner(): {
    winnerId: string | null;
    winnerTeam: TeamId | null;
    label: string;
  } | null {
    const reached = this.critters
      .filter((c) => c.kills >= KO_WIN_TARGET)
      .sort(
        (a, b) =>
          b.kills - a.kills ||
          b.score - a.score ||
          b.damageDealt - a.damageDealt,
      );
    const champ = reached[0];
    if (!champ) {
      return null;
    }
    if (this.config.mode === "2v2" && champ.team) {
      return {
        winnerId: champ.id,
        winnerTeam: champ.team,
        label: champ.team === "A" ? "Team A" : "Team B",
      };
    }
    return {
      winnerId: champ.id,
      winnerTeam: null,
      label: champ.name,
    };
  }

  private concludeMatchByKoLimit(winner: {
    winnerId: string | null;
    winnerTeam: TeamId | null;
    label: string;
  }): EngineEvent[] {
    const roundResult = this.recordRoundWinner();
    this.phase = "MATCH_OVER";
    this.activePlayerId = null;
    this.phaseTimeRemainingSec = 0;
    this.winnerId = winner.winnerId;
    this.winnerTeam = winner.winnerTeam;
    this.matchEndReason = "ko_limit";
    return [
      {
        type: "ROUND_ENDED",
        round: this.round,
        winnerLabel: roundResult.winnerLabel,
      },
      {
        type: "MATCH_ENDED",
        winnerLabel: winner.label,
      },
      {
        type: "PHASE_CHANGED",
        phase: "MATCH_OVER",
        activePlayerId: null,
      },
    ];
  }

  /**
   * Determine and credit the round winner at the end of a round (elimination or time-up).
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

  private finishRoundOnTimeUp(preserveActiveTurn: boolean): EngineEvent[] {
    const koLimitWinner = this.findKoLimitWinner();
    if (koLimitWinner) {
      return this.concludeMatchByKoLimit(koLimitWinner);
    }
    const events: EngineEvent[] = [];
    const roundResult = this.recordRoundWinner();
    events.push({
      type: "ROUND_ENDED",
      round: this.round,
      winnerLabel: roundResult.winnerLabel,
    });
    events.push(...this.enterRoundDraft(preserveActiveTurn));
    return events;
  }

  private finishRound(): EngineEvent[] {
    const koLimitWinner = this.findKoLimitWinner();
    if (koLimitWinner) {
      return this.concludeMatchByKoLimit(koLimitWinner);
    }

    const events: EngineEvent[] = [];
    const roundResult = this.recordRoundWinner();

    events.push({
      type: "ROUND_ENDED",
      round: this.round,
      winnerLabel: roundResult.winnerLabel,
    });

    // Play all rounds 1..maxRounds: rounds before maxRounds advance into ROUND_DRAFT & full respawn!
    if (this.round < this.maxRounds) {
      events.push(...this.enterRoundDraft(false));
      return events;
    }

    // Final round simultaneous 0-survivor KO triggers Stage 2 Ocean Deluge (which still crowns the KO leader!)
    if (roundResult.noSurvivors) {
      events.push(...this.startFinalFlood());
      return events;
    }

    // Final round elimination: crown overall match champion via evaluateMatchWinner()!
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
    this.round += 1;
    this.turnNumber = 1;
    this.roundTimeRemainingSec = this.roundDurationSec;
    this.waterLevel = INITIAL_WATER_LEVEL;
    this.lastPrunedWaterLevel = INITIAL_WATER_LEVEL;
    this.floodTargetWaterLevel = null;
    this.evoPods = [];
    this.prismWalls = [];
    this.pendingDrafts = [];
    this.roundKills.clear();

    // Keep the persistent carved SDF world & cumulative carveLog intact across all rounds,
    // while respawning ALL critters at full maxHp with persistent score, coins, loadout & mutations!
    const spawns = this._world.findPersistentRoundSpawnPoints(
      Math.max(1, this.critters.length),
      this.waterLevel,
    );
    const centerX = this._world.centerX;
    const centerZ = this._world.centerZ;
    this.fallPeakY.clear();
    this.geyserCushioned.clear();

    for (let idx = 0; idx < this.critters.length; idx++) {
      const c = this.critters[idx];
      if (!c) continue;
      const stats = computeCritterStats(c.species, c.equipped);
      const spawn = spawns[idx] ?? {
        x: centerX + idx,
        y: this.waterLevel + 2.0,
        z: centerZ,
      };
      c.position = { ...spawn };
      c.velocity = { x: 0, y: 0, z: 0 };
      c.alive = true;
      c.maxHp = stats.maxHp;
      c.hp = stats.maxHp;
      c.moveStamina = 100;
      c.maxMoveDistance = this.computeMaxMoveDistance(c.species, c.equipped);
      c.roundShieldRemaining = stats.roundShieldHits;
      c.droneNudgeUsedThisTurn = false;
      c.retreatBurrowUsedThisTurn = false;
      c.skyBomberDropUsedThisTurn = false;
      c.grappleUsedThisTurn = false;
      c.actedThisRound = false;
      c.overdriveGadget = null;
      c.gadgetCharges = createRoundLoadoutCharges(c.loadout);
      c.pendingEvoDraft = c.evoCharge >= 100;
      this.fallPeakY.set(c.id, spawn.y);
    }

    // Spawn fresh tactical hazards on dry remaining terrain
    this.hazards = Hazards.createRoundHazards(
      this._world,
      this.round,
      spawns,
    ).filter((h) => h.position.y > this.waterLevel + 0.5);
    this.thornTriggeredThisTurn.clear();

    this.rollWind();
    const carryoverPlayerId = this.roundCarryoverPlayerId;
    this.roundCarryoverPlayerId = null;
    this.activePlayerId = this.selectInitialActiveCritter(carryoverPlayerId);
    if (!this.activePlayerId) {
      return this.finishRound();
    }
    this.markCritterActed(this.activePlayerId);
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
