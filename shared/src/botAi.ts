import { solveBallisticAim as solveSharedBallisticAim } from "./ballisticSolver.js";
import {
  DEFAULT_STARTING_COINS,
  GADGET_CATALOG,
  MAX_LOADOUT_SLOTS,
  MAX_MEND_BREW_PER_ROUND,
  MUTATION_CATALOG,
  SPECIES_SKILL_CATALOG,
  computeApexSynergy,
  computeCritterStats,
  computeGrappleReach,
  computeRetreatMoveDistance,
  isEnemyCritter,
  validateAndBuildStartingLoadout,
} from "./catalog.js";
import {
  GEYSER_LAUNCH_HEIGHT,
  GRAND_GEYSER_LAUNCH_HEIGHT,
} from "./hazards.js";
import {
  clamp,
  directionFromYawPitch,
  distToHorizontalSegmentScalars,
} from "./math.js";
import {
  BOSS_BODY_CENTER_Y,
  GALE_SCATTER_REACH,
  GRAND_CARVE_MULTIPLIER,
  GRAVITY,
  WATCHTOWER_DECK_HEIGHT_M,
  computeLaunchSpeed,
  computePreviewBlastRadius,
  findRayGrapplePod,
  getBossTurretPositions,
  getGravityScale,
  isPositionOnBridge,
  isPositionOnWatchtower,
  powerFromLaunchSpeed,
  safeNormalizeVec3,
  sampleBridgeDeckY,
  sampleBridgeSupport,
  sampleGrappleTarget,
  settleCritterPosition,
  simulateAimLandingPoint,
} from "./physics.js";
import type { SdfWorld } from "./sdf.js";
import type {
  BossState,
  BotDifficulty,
  CritterState,
  DestructibleBridgeState,
  GadgetId,
  HardpointSlot,
  HazardState,
  MatchState,
  MutationId,
  SpeciesId,
  TurnPhase,
  Vec3,
  WatchtowerAnchor,
} from "./types.js";

/** Tactical move, pre-shot utility, signature skill, and firing plan computed for an AI bot critter's turn. */
export interface BotPlan {
  moveTarget: Vec3;
  preUtilities?: Array<{
    gadgetId: "mend_brew" | "vine_grapple" | "sky_bomber_drop";
    direction: Vec3;
    target?: Vec3;
  }>;
  /** Optional non-turn-ending active Species Signature Skill executed before firing (e.g. Updraft Dive-Bomb). */
  preSpeciesSkill?: {
    direction: Vec3;
  };
  /** Optional turn-ending active Species Signature Skill executed in place of a weapon shot. */
  useSpeciesSkill?: {
    direction: Vec3;
    power?: number;
    target?: Vec3;
  };
  gadgetId: GadgetId;
  direction: Vec3;
  power: number;
  droneTarget?: Vec3;
}

/** Deterministic RETREAT-phase tactical action for an AI bot critter. */
export type BotRetreatPlan =
  | { kind: "burrow"; direction: Vec3 }
  | { kind: "move"; target: Vec3; yaw: number }
  | { kind: "brace" }
  | { kind: "hold" };

interface BotSpeciesArchetype {
  podHuntMult: number;
  highGroundWeight: number;
  brawlDistBonus: number;
  ringOutPriority: number;
  coverWeight: number;
}

const BOT_SPECIES_ARCHETYPES: Readonly<Record<SpeciesId, BotSpeciesArchetype>> = {
  mole: {
    podHuntMult: 1.0,
    highGroundWeight: 1.0,
    brawlDistBonus: 0,
    ringOutPriority: 1.0,
    coverWeight: 1.15,
  },
  norway_rat: {
    podHuntMult: 1.35,
    highGroundWeight: 1.1,
    brawlDistBonus: 0,
    ringOutPriority: 1.0,
    coverWeight: 1.2,
  },
  badger: {
    podHuntMult: 0.9,
    highGroundWeight: 0.9,
    brawlDistBonus: 1.2,
    ringOutPriority: 1.15,
    coverWeight: 1.0,
  },
  glider_squirrel: {
    podHuntMult: 1.15,
    highGroundWeight: 1.5,
    brawlDistBonus: 0,
    ringOutPriority: 1.1,
    coverWeight: 1.25,
  },
  hedgehog: {
    podHuntMult: 0.95,
    highGroundWeight: 1.15,
    brawlDistBonus: 0.8,
    ringOutPriority: 1.25,
    coverWeight: 1.1,
  },
  armadillo: {
    podHuntMult: 1.0,
    highGroundWeight: 1.0,
    brawlDistBonus: 0.6,
    ringOutPriority: 1.1,
    coverWeight: 1.4,
  },
};

const BOT_SPECIES_LOADOUTS: Readonly<Record<SpeciesId, readonly GadgetId[]>> = {
  mole: ["gale_mortar", "burrow_bore", "mend_brew"],
  norway_rat: ["gale_mortar", "spore_burst", "mend_brew"],
  badger: ["gale_mortar", "quake_club", "mend_brew", "vine_grapple"],
  glider_squirrel: ["gale_mortar", "seeker_firefly", "quake_club"],
  hedgehog: ["gale_mortar", "quake_club", "gravity_mine"],
  armadillo: ["gale_mortar", "shock_magnet", "mend_brew"],
};

const BOT_SHOP_PRIORITY: readonly GadgetId[] = [
  "spore_burst",
  "burrow_bore",
  "mend_brew",
  "seeker_firefly",
  "quake_club",
  "gravity_mine",
  "shock_magnet",
];

/**
 * Choose a varied species-themed starting ability loadout for an AI bot
 * validated strictly within the starting Siege Coin budget (default 100).
 */
export function chooseBotStartingLoadout(
  species: SpeciesId,
  budget: number = DEFAULT_STARTING_COINS,
): GadgetId[] {
  const preferred = BOT_SPECIES_LOADOUTS[species] ?? [
    "gale_mortar",
    "quake_club",
    "mend_brew",
  ];
  return validateAndBuildStartingLoadout(preferred, budget).loadout;
}

const BOT_SPECIES_MUTATION_AFFINITY: Readonly<
  Record<SpeciesId, readonly MutationId[]>
> = {
  mole: ["burrow_claws", "spring_paws", "predator_crest", "twin_pod"],
  norway_rat: ["spring_paws", "glider_wings", "strider_spurs", "optic_visor"],
  badger: ["rocket_pack", "strider_spurs", "predator_crest", "burrow_claws"],
  glider_squirrel: ["glider_wings", "twin_pod", "spring_paws", "optic_visor"],
  hedgehog: ["optic_visor", "twin_pod", "predator_crest", "rocket_pack"],
  armadillo: ["rocket_pack", "strider_spurs", "burrow_claws", "predator_crest"],
};

/**
 * Build a guaranteed-valid upward Gale Mortar fallback shot for an AI bot
 * whenever a planned gadget cannot fire, preventing self-damage into the bot's own feet.
 */
export function buildSafeBotFallbackFire(planDirection?: Vec3): {
  gadgetId: "gale_mortar";
  direction: Vec3;
  power: number;
} {
  const horiz =
    planDirection &&
    Number.isFinite(planDirection.x) &&
    Number.isFinite(planDirection.z) &&
    Math.hypot(planDirection.x, planDirection.z) > 1e-4
      ? safeNormalizeVec3({ x: planDirection.x, y: 0, z: planDirection.z })
      : null;
  const hx = horiz ? horiz.x : 0.7071;
  const hz = horiz ? horiz.z : 0.7071;
  const direction = safeNormalizeVec3({
    x: hx * 0.76,
    y: 0.65,
    z: hz * 0.76,
  }) ?? { x: 0.5374, y: 0.65, z: 0.5374 };
  return {
    gadgetId: "gale_mortar",
    direction,
    power: 0.52,
  };
}

/**
 * Score and pick the strongest Evo Pod mutation card for an AI bot (or timed-out draft),
 * prioritizing 2-piece Apex Evolutions, empty hardpoints, and species affinity while
 * avoiding breaking an already-active named Apex synergy.
 */
export function chooseBotMutationPick(
  critter: Pick<CritterState, "species" | "equipped" | "apex">,
  options: readonly MutationId[],
  difficulty: BotDifficulty = "tactical",
): { mutationId: MutationId; replaceSlot?: HardpointSlot } | null {
  if (options.length === 0) {
    return null;
  }

  const currentApex = critter.apex ?? computeApexSynergy(critter.equipped);
  const hasNamedApex = currentApex !== null && currentApex !== "apex_hybrid";
  const affinities = BOT_SPECIES_MUTATION_AFFINITY[critter.species] ?? [];

  const apexBonus =
    difficulty === "casual"
      ? 15
      : difficulty === "veteran"
        ? 80
        : difficulty === "grandmaster"
          ? 95
          : 65;
  const affinityWeight =
    difficulty === "casual"
      ? 3
      : difficulty === "veteran"
        ? 10
        : difficulty === "grandmaster"
          ? 12
          : 8;

  let bestMutation: MutationId | null = null;
  let bestScore = -Infinity;

  for (let i = 0; i < options.length; i++) {
    const candidate = options[i];
    if (!candidate) continue;
    const mutDef = MUTATION_CATALOG[candidate];
    if (!mutDef) continue;

    const slot = mutDef.slot;
    const existingInSlot = critter.equipped[slot];
    const nextEquipped: Partial<Record<HardpointSlot, MutationId>> = {
      ...critter.equipped,
      [slot]: candidate,
    };
    const nextApex = computeApexSynergy(nextEquipped);
    const nextNamedApex = nextApex !== null && nextApex !== "apex_hybrid";

    let score = 0;
    // Filling an open hardpoint strictly adds stats without losing an existing mutation
    if (!existingInSlot) {
      score += 40;
    } else {
      score -= 10;
    }

    // Completing a named 2-piece Apex synergy is highest value
    if (!hasNamedApex && nextNamedApex) {
      score += apexBonus;
    } else if (nextApex === "apex_hybrid" && currentApex === null) {
      score += 25;
    }

    // Never overwrite a slot if doing so breaks an active named Apex synergy unless another named Apex replaces it
    if (hasNamedApex && !nextNamedApex) {
      score -= 80;
    }

    const affinityIdx = affinities.indexOf(candidate);
    if (affinityIdx !== -1) {
      score += (affinities.length - affinityIdx) * affinityWeight;
    }

    // Slight deterministic tie-break favoring earlier card index
    score -= i * 0.01;

    if (score > bestScore) {
      bestScore = score;
      bestMutation = candidate;
    }
  }

  const picked = bestMutation ?? options[0];
  if (!picked) {
    return null;
  }
  const slot = MUTATION_CATALOG[picked].slot;
  return critter.equipped[slot]
    ? { mutationId: picked, replaceSlot: slot }
    : { mutationId: picked };
}

/**
 * Decide an AI bot's next Armory purchase or refill given its current Siege Coins and loadout.
 * Buys high-impact unowned abilities into open slots first, or refills depleted owned abilities.
 */
export function chooseBotShopPurchase(
  critter: CritterState,
  difficulty: BotDifficulty = "tactical",
  phase?: TurnPhase,
): { gadgetId: GadgetId; replaceGadgetId?: GadgetId } | null {
  const coinReserve = difficulty === "casual" ? 25 : 0;
  const canBuyMendBrew =
    (critter.mendBrewPurchasedThisRound ?? 0) < MAX_MEND_BREW_PER_ROUND;
  const isCriticallyWounded =
    critter.alive &&
    phase !== "ROUND_DRAFT" &&
    critter.hp <= critter.maxHp * 0.72;
  const priorityOrder: readonly GadgetId[] =
    difficulty === "veteran" || difficulty === "grandmaster"
      ? isCriticallyWounded
        ? [
            "mend_brew",
            "spore_burst",
            "burrow_bore",
            "seeker_firefly",
            "shock_magnet",
            "gravity_mine",
            "quake_club",
          ]
        : [
            "spore_burst",
            "burrow_bore",
            "seeker_firefly",
            "mend_brew",
            "shock_magnet",
            "gravity_mine",
            "quake_club",
          ]
      : BOT_SHOP_PRIORITY;

  if (critter.loadout.length < MAX_LOADOUT_SLOTS) {
    for (const candidate of priorityOrder) {
      if (candidate === "mend_brew" && !canBuyMendBrew) {
        continue;
      }
      if (critter.loadout.includes(candidate)) {
        continue;
      }
      const def = GADGET_CATALOG[candidate];
      if (critter.coins >= def.shopCost + coinReserve) {
        return { gadgetId: candidate };
      }
    }
  }

  for (const ownedId of critter.loadout) {
    if (ownedId === "mend_brew" && !canBuyMendBrew) {
      continue;
    }
    if (
      ownedId !== "mend_brew" &&
      (phase === "ROUND_DRAFT" || !critter.alive)
    ) {
      continue;
    }
    const def = GADGET_CATALOG[ownedId];
    const charges = critter.gadgetCharges[ownedId];
    if (
      def.startingCharges !== null &&
      def.refillCost > 0 &&
      charges !== null &&
      charges <= 0 &&
      critter.coins >= def.refillCost + coinReserve
    ) {
      return { gadgetId: ownedId };
    }
  }

  return null;
}

const MIN_BOT_POWER = 0.25;
const MAX_BOT_POWER = 1.0;
const FALLBACK_DIR: Vec3 = { x: 0.7071, y: 0.7071, z: 0 };

function getSelfBlastSafeRadius(
  gadgetId: GadgetId,
  world: SdfWorld,
  carveMultiplier: number,
): number {
  const { visualRadius, damageRadius } = computePreviewBlastRadius(
    gadgetId,
    world.mapScale,
    carveMultiplier,
  );
  if (gadgetId === "acorn_nuke" || gadgetId === "singularity_rift") {
    return damageRadius + 1.0;
  }
  if (
    gadgetId === "thunder_barrage" ||
    gadgetId === "meteor_swarm" ||
    gadgetId === "napalm_bomb"
  ) {
    return damageRadius + 0.5;
  }
  return Math.max(visualRadius + 1.0, damageRadius * 0.9);
}

function isShotSafeForBot(
  world: SdfWorld,
  state: MatchState,
  bot: CritterState,
  carveMultiplier: number,
  botPos: Vec3,
  origin: Vec3,
  gadgetId: GadgetId,
  direction: Vec3,
  power: number,
  droneTarget?: Vec3,
  speedMultiplier = 1.0,
): boolean {
  const landing = simulateAimLandingPoint(
    world,
    {
      gadgetId,
      origin,
      direction,
      power,
      ...(droneTarget ? { droneTarget } : {}),
      waterLevel: state.waterLevel,
      speedMultiplier,
    },
    state.wind,
    state.waterLevel,
    speedMultiplier,
  );
  const landingDist = Math.hypot(
    landing.x - botPos.x,
    landing.y - botPos.y,
    landing.z - botPos.z,
  );
  const safeRadius = getSelfBlastSafeRadius(gadgetId, world, carveMultiplier);
  if (landingDist <= safeRadius) {
    return false;
  }

  // 2v2 teammate friendly-fire guard: never drop blasts/Overdrives onto an alive ally
  if (state.mode === "2v2" && bot.team !== null) {
    const allyBlastRadius =
      computePreviewBlastRadius(gadgetId, world.mapScale, carveMultiplier)
        .damageRadius + 0.5;
    for (const c of state.critters) {
      if (!c.alive || c.id === bot.id || c.team !== bot.team) {
        continue;
      }
      const allyDist = Math.hypot(
        landing.x - c.position.x,
        landing.y - c.position.y,
        landing.z - c.position.z,
      );
      if (allyDist <= allyBlastRadius) {
        return false;
      }
    }
  }

  return true;
}

function simulateBurrowEntryAndDir(
  world: SdfWorld,
  origin: Vec3,
  direction: Vec3,
  power: number,
  waterLevel: number,
  speedMultiplier = 1.0,
): { entryPos: Vec3; impactDir: Vec3 } {
  const normDir = safeNormalizeVec3(direction) ?? FALLBACK_DIR;
  const speed = computeLaunchSpeed(
    "burrow_bore",
    power,
    world.mapScale,
    speedMultiplier,
  );
  const dt = 0.025;
  const maxSteps = world.mapScale === "grand" ? 340 : 220;
  const ay = -GRAVITY * getGravityScale("burrow_bore");
  const pos: Vec3 = { ...origin };
  const vel: Vec3 = {
    x: normDir.x * speed,
    y: normDir.y * speed,
    z: normDir.z * speed,
  };

  for (let step = 0; step < maxSteps; step++) {
    vel.y += ay * dt;
    pos.x += vel.x * dt;
    pos.y += vel.y * dt;
    pos.z += vel.z * dt;
    if (world.isSolid(pos.x, pos.y, pos.z) || pos.y <= waterLevel) {
      return {
        entryPos: { ...pos },
        impactDir: safeNormalizeVec3(vel) ?? normDir,
      };
    }
  }
  return {
    entryPos: { ...pos },
    impactDir: safeNormalizeVec3(vel) ?? normDir,
  };
}

function canBurrowBoreDrillThrough(
  world: SdfWorld,
  state: MatchState,
  origin: Vec3,
  targetAimPos: Vec3,
  direction: Vec3,
  power: number,
  carveMultiplier: number,
  speedMultiplier = 1.0,
): boolean {
  const mapCarveScale =
    world.mapScale === "grand" ? GRAND_CARVE_MULTIPLIER : 1.0;
  const maxDrillDepth = 3.6 * mapCarveScale;
  const blastReach =
    GADGET_CATALOG.burrow_bore.carveRadius * carveMultiplier * mapCarveScale * 1.5;
  const { entryPos, impactDir } = simulateBurrowEntryAndDir(
    world,
    origin,
    direction,
    power,
    state.waterLevel,
    speedMultiplier,
  );
  if (
    Math.hypot(
      entryPos.x - targetAimPos.x,
      entryPos.y - targetAimPos.y,
      entryPos.z - targetAimPos.z,
    ) <=
    blastReach + 1.5
  ) {
    return true;
  }

  let sawSolid = world.isSolid(entryPos.x, entryPos.y, entryPos.z);
  let lastX = entryPos.x;
  let lastY = entryPos.y;
  let lastZ = entryPos.z;
  for (let d = 0.45; d <= maxDrillDepth + 0.05; d += 0.45) {
    const px = entryPos.x + impactDir.x * d;
    const py = entryPos.y + impactDir.y * d;
    const pz = entryPos.z + impactDir.z * d;
    if (py <= state.waterLevel + 0.1) {
      break;
    }
    lastX = px;
    lastY = py;
    lastZ = pz;
    if (world.isSolid(px, py, pz)) {
      sawSolid = true;
    } else if (sawSolid && d >= 0.5) {
      // Drilled cleanly out the far side of the blocking wall within drill range
      return (
        Math.hypot(
          px - targetAimPos.x,
          py - targetAimPos.y,
          pz - targetAimPos.z,
        ) <=
        blastReach + 3.0
      );
    }
  }
  return (
    Math.hypot(
      lastX - targetAimPos.x,
      lastY - targetAimPos.y,
      lastZ - targetAimPos.z,
    ) <= blastReach
  );
}

/** Deterministic yaw & power dispersion offsets applied to bot ranged ballistic shots. */
export interface BotAimDispersion {
  yawOffsetRad: number;
  powerOffset: number;
  maxYawRad: number;
  maxPowerOffset: number;
}

function deterministicSignedUnit(seed: number): number {
  let x = (Math.imul(seed | 0, 0x27d4eb2d) ^ 0x165667b1) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x85ebca6b) >>> 0;
  x = (x ^ (x >>> 13)) >>> 0;
  return (x / 0xffffffff) * 2 - 1;
}

const BOT_DIFFICULTY_DISPERSION_MULT: Readonly<Record<BotDifficulty, number>> = {
  casual: 1.85,
  tactical: 1.0,
  veteran: 0.55,
  grandmaster: 0.22,
};

/**
 * Compute deterministic human-like yaw/power dispersion for AI bot ranged ballistic shots:
 * - Distance-scaled angular yaw jitter (`±0.025..0.055 rad`) and power jitter (`±0.03..0.065`)
 * - Scaled cleanly by selectable `difficulty` tier (`casual`, `tactical`, `veteran`, `grandmaster`)
 * - Cut in half when `hasOpticVisor` is equipped
 * - Tightens smoothly by up to 40% across later turns in a round so bots bracket naturally
 */
export function computeBotAimDispersion(
  turnNumber: number,
  seatIndex: number,
  round: number,
  dist: number,
  hasOpticVisor: boolean,
  isGrand: boolean,
  difficulty: BotDifficulty = "tactical",
): BotAimDispersion {
  const safeDist = Number.isFinite(dist) ? Math.max(0, dist) : 0;
  const safeTurn = Number.isFinite(turnNumber)
    ? Math.max(1, Math.floor(turnNumber))
    : 1;
  const safeSeat = Number.isFinite(seatIndex) ? Math.floor(seatIndex) : 0;
  const safeRound = Number.isFinite(round)
    ? Math.max(1, Math.floor(round))
    : 1;

  const maxRefDist = isGrand ? 70.0 : 34.0;
  const distNorm = clamp(
    (safeDist - 6.0) / Math.max(1.0, maxRefDist - 6.0),
    0,
    1,
  );
  const baseYawAmp = 0.025 + distNorm * (0.055 - 0.025);
  const basePowerAmp = 0.03 + distNorm * (0.065 - 0.03);

  const turnTighten = 1 - Math.min(0.4, (safeTurn - 1) * 0.05);
  const visorMult = hasOpticVisor ? 0.5 : 1.0;
  const diffMult = BOT_DIFFICULTY_DISPERSION_MULT[difficulty] ?? 1.0;
  const maxYawRad = baseYawAmp * turnTighten * visorMult * diffMult;
  const maxPowerOffset = basePowerAmp * turnTighten * visorMult * diffMult;

  const distBucket = Math.round(safeDist * 10);
  const yawSeed =
    safeTurn * 73856093 +
    safeSeat * 19349663 +
    safeRound * 83492791 +
    distBucket * 2654435761;
  const powerSeed = yawSeed ^ 0x5bd1e995;

  return {
    yawOffsetRad: deterministicSignedUnit(yawSeed) * maxYawRad,
    powerOffset: deterministicSignedUnit(powerSeed) * maxPowerOffset,
    maxYawRad,
    maxPowerOffset,
  };
}

function applyBotAimDispersion(
  solved: { direction: Vec3; power: number },
  dispersion: BotAimDispersion,
): { direction: Vec3; power: number } {
  const cosY = Math.cos(dispersion.yawOffsetRad);
  const sinY = Math.sin(dispersion.yawOffsetRad);
  const rotatedDir =
    safeNormalizeVec3({
      x: solved.direction.x * cosY + solved.direction.z * sinY,
      y: solved.direction.y,
      z: -solved.direction.x * sinY + solved.direction.z * cosY,
    }) ?? solved.direction;
  const power = Number(
    clamp(
      solved.power + dispersion.powerOffset,
      MIN_BOT_POWER,
      MAX_BOT_POWER,
    ).toFixed(4),
  );
  return { direction: rotatedDir, power };
}

function solveBotBallisticShot(
  world: SdfWorld,
  state: MatchState,
  origin: Vec3,
  target: Vec3,
  perceivedWind: Vec3,
  gadgetId: GadgetId,
  preferHighArc: boolean,
  speedMultiplier = 1.0,
): { direction: Vec3; power: number } {
  const res = solveSharedBallisticAim(world, {
    origin,
    target,
    gadgetId,
    wind: perceivedWind,
    arcMode: preferHighArc ? "lob" : "direct",
    waterLevel: state.waterLevel,
    speedMultiplier,
    allowFallbackArcMode: true,
  });
  const baseDir =
    safeNormalizeVec3(directionFromYawPitch(res.yaw, res.pitch)) ?? FALLBACK_DIR;
  const clampedPower = clamp(res.power, MIN_BOT_POWER, MAX_BOT_POWER);

  if (res.solved && res.power >= MIN_BOT_POWER) {
    return {
      direction: baseDir,
      power: Number(clampedPower.toFixed(4)),
    };
  }

  let bestDir = baseDir;
  let bestPower = clampedPower;

  if (gadgetId !== "quake_club" && gadgetId !== "seeker_firefly") {
    const baseLanding = simulateAimLandingPoint(
      world,
      {
        gadgetId,
        origin,
        direction: baseDir,
        power: clampedPower,
        waterLevel: state.waterLevel,
        speedMultiplier,
      },
      perceivedWind,
      state.waterLevel,
      speedMultiplier,
    );
    let bestErr = Math.hypot(
      baseLanding.x - target.x,
      baseLanding.y - target.y,
      baseLanding.z - target.z,
    );

    if (bestErr > 2.0) {
      const gadget = GADGET_CATALOG[gadgetId];
      const gravity = GRAVITY * getGravityScale(gadgetId);
      const wx = gadget.windAffected && Number.isFinite(perceivedWind.x) ? perceivedWind.x : 0;
      const wy = gadget.windAffected && Number.isFinite(perceivedWind.y) ? perceivedWind.y : 0;
      const wz = gadget.windAffected && Number.isFinite(perceivedWind.z) ? perceivedWind.z : 0;
      const maxFlight = world.mapScale === "grand" ? 6.0 : 4.2;
      const sampleCount = 28;

      for (let i = 0; i < sampleCount; i++) {
        const t = 0.25 + (i / (sampleCount - 1)) * (maxFlight - 0.25);
        const halfT2 = 0.5 * t * (t + 0.025);
        const vx = (target.x - origin.x - wx * halfT2) / t;
        const vy = (target.y - origin.y - (wy - gravity) * halfT2) / t;
        const vz = (target.z - origin.z - wz * halfT2) / t;
        const speed = Math.hypot(vx, vy, vz);
        if (!Number.isFinite(speed) || speed < 1e-4) continue;
        const rawPower = powerFromLaunchSpeed(
          gadgetId,
          speed,
          world.mapScale,
          speedMultiplier,
        );
        const rawPitch = Math.atan2(vy, Math.max(1e-5, Math.hypot(vx, vz)));
        if (
          rawPower < MIN_BOT_POWER - 0.03 ||
          rawPower > MAX_BOT_POWER + 0.03 ||
          rawPitch < -1.5 ||
          rawPitch > 1.52
        ) {
          continue;
        }
        const candPitch = clamp(rawPitch, -1.48, 1.5);
        const candPower = clamp(rawPower, MIN_BOT_POWER, MAX_BOT_POWER);
        const candDir = safeNormalizeVec3(
          directionFromYawPitch(Math.atan2(vx, vz), candPitch),
        );
        if (!candDir) continue;
        const lp = simulateAimLandingPoint(
          world,
          {
            gadgetId,
            origin,
            direction: candDir,
            power: candPower,
            waterLevel: state.waterLevel,
            speedMultiplier,
          },
          perceivedWind,
          state.waterLevel,
          speedMultiplier,
        );
        const err = Math.hypot(
          lp.x - target.x,
          lp.y - target.y,
          lp.z - target.z,
        );
        if (err < bestErr) {
          bestErr = err;
          bestDir = candDir;
          bestPower = candPower;
        }
      }
    }
  }

  return {
    direction: bestDir,
    power: Number(bestPower.toFixed(4)),
  };
}

function isNearDangerousHazard(
  x: number,
  y: number,
  z: number,
  hazards: readonly HazardState[],
): boolean {
  for (const h of hazards) {
    if (!h.active) continue;
    if (h.type === "spark_mine") {
      if (Math.hypot(x - h.position.x, y - h.position.y, z - h.position.z) <= 2.65) {
        return true;
      }
    } else if (h.type === "thorn_patch") {
      if (
        Math.hypot(x - h.position.x, z - h.position.z) <= 2.05 &&
        Math.abs(y - h.position.y) <= 1.5
      ) {
        return true;
      }
    }
  }
  return false;
}

function isInsideBossTelegraph(
  x: number,
  y: number,
  z: number,
  boss: BossState | null | undefined,
  margin = 0.85,
): boolean {
  if (!boss || !boss.alive || boss.telegraphs.length === 0) {
    return false;
  }
  for (const zone of boss.telegraphs) {
    if (
      Math.hypot(x - zone.position.x, y - zone.position.y, z - zone.position.z) <=
      zone.radius + margin
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Walk incrementally from `start` toward `(goalX, goalZ)` while verifying every
 * intermediate foothold stays on safe walkable terrain or intact rope bridges above `waterLevel`,
 * clear of mines/thorns, and avoiding stepping into active Ironback Boss telegraph zones.
 */
function findSafeWalkStep(
  world: SdfWorld,
  start: Vec3,
  goalX: number,
  goalZ: number,
  maxStepDist: number,
  waterLevel: number,
  hazards: readonly HazardState[],
  boss?: BossState | null,
  bridges?: readonly DestructibleBridgeState[],
): Vec3 {
  const baseDx = goalX - start.x;
  const baseDz = goalZ - start.z;
  const baseDist = Math.hypot(baseDx, baseDz);
  if (baseDist < 0.25) {
    return { ...start };
  }

  const startedInsideTelegraph = isInsideBossTelegraph(
    start.x,
    start.y,
    start.z,
    boss,
  );
  const maxX = world.worldWidth;
  const maxZ = world.worldDepth;
  const baseAngle = Math.atan2(baseDx, baseDz);
  const angleOffsets = [0, 0.42, -0.42, 0.85, -0.85];
  const stepSize = world.mapScale === "grand" ? 1.4 : 1.0;

  let bestPos: Vec3 = { ...start };
  let bestProgress = -Infinity;

  for (const offset of angleOffsets) {
    const angle = baseAngle + offset;
    const dirX = Math.sin(angle);
    const dirZ = Math.cos(angle);

    let curX = start.x;
    let curY = start.y;
    let curZ = start.z;
    const targetDist = Math.min(maxStepDist, baseDist);

    for (let d = stepSize; d <= targetDist + 0.01; d += stepSize) {
      const clampedD = Math.min(d, targetDist);
      const nx = start.x + dirX * clampedD;
      const nz = start.z + dirZ * clampedD;
      if (nx < 3.0 || nx > maxX - 3.0 || nz < 3.0 || nz > maxZ - 3.0) {
        break;
      }
      const bridgeSup = sampleBridgeSupport(nx, nz, bridges, curY);
      const terrainY = world.getSurfaceY(nx, nz);
      let sy: number | null = terrainY;
      let onBridge = false;
      if (
        bridgeSup &&
        (terrainY === null || Math.abs(bridgeSup.y - curY) < Math.abs(terrainY - curY))
      ) {
        sy = bridgeSup.y;
        onBridge = true;
      }
      if (sy === null || sy <= waterLevel + 1.0) {
        break;
      }
      if (Math.abs(sy - curY) > 1.8) {
        break;
      }
      if (!onBridge) {
        const normal = world.sampleNormal(nx, sy, nz);
        if (normal.y < 0.56) {
          break;
        }
      }
      if (isNearDangerousHazard(nx, sy, nz, hazards)) {
        break;
      }
      if (!startedInsideTelegraph && isInsideBossTelegraph(nx, sy, nz, boss)) {
        break;
      }
      curX = nx;
      curY = sy;
      curZ = nz;
    }

    const moved = Math.hypot(curX - start.x, curZ - start.z);
    if (moved < 0.5) {
      continue;
    }
    const newGoalDist = Math.hypot(goalX - curX, goalZ - curZ);
    const progress = baseDist - newGoalDist;
    if (progress > bestProgress) {
      bestProgress = progress;
      bestPos = { x: curX, y: curY, z: curZ };
    }
  }

  return bestPos;
}

function chooseMoveTarget(
  state: MatchState,
  world: SdfWorld,
  bot: CritterState,
  primaryEnemy: CritterState | null,
): Vec3 {
  const hazards = state.hazards ?? [];
  const bridges = state.bridges;
  const boss = state.boss;
  const isGrand = world.mapScale === "grand";
  const staminaFrac = clamp(bot.moveStamina / 100, 0, 1);
  const maxTurnDist =
    bot.maxMoveDistance > 0 ? bot.maxMoveDistance : isGrand ? 20.0 : 14.0;
  const remainingStaminaDist = staminaFrac * maxTurnDist;
  if (remainingStaminaDist < 0.5) {
    return { ...bot.position };
  }
  const walkReach = Math.min(isGrand ? 10.5 : 6.5, remainingStaminaDist);

  // 0. Top priority: Evade active Ironback Boss telegraph rings before anything else!
  if (isInsideBossTelegraph(bot.position.x, bot.position.y, bot.position.z, boss)) {
    const escapeReach = Math.min(isGrand ? 14.0 : 9.0, remainingStaminaDist);
    let bestEscape: Vec3 | null = null;
    let bestEscapeScore = -Infinity;
    for (let i = 0; i < 8; i++) {
      const ang = (i * Math.PI) / 4;
      const cand = findSafeWalkStep(
        world,
        bot.position,
        bot.position.x + Math.cos(ang) * escapeReach,
        bot.position.z + Math.sin(ang) * escapeReach,
        escapeReach,
        state.waterLevel,
        hazards,
        boss,
        bridges,
      );
      const moved = Math.hypot(cand.x - bot.position.x, cand.z - bot.position.z);
      if (moved < 0.5) continue;
      const escaped = !isInsideBossTelegraph(cand.x, cand.y, cand.z, boss);
      const score = (escaped ? 100 : 0) + moved + cand.y * 0.25;
      if (score > bestEscapeScore) {
        bestEscapeScore = score;
        bestEscape = cand;
      }
    }
    if (bestEscape) {
      return bestEscape;
    }
  }

  // 1. Opportunistically grab nearby uncollected Evo Pods safely above water
  const archetype = BOT_SPECIES_ARCHETYPES[bot.species];
  let bestPodPos: Vec3 | null = null;
  let bestPodDist = Math.min(
    (isGrand ? 20.0 : 12.0) * archetype.podHuntMult,
    remainingStaminaDist + 2.0,
  );
  for (const pod of state.evoPods) {
    if (pod.collected || pod.position.y <= state.waterLevel + 1.0) {
      continue;
    }
    if (isInsideBossTelegraph(pod.position.x, pod.position.y, pod.position.z, boss)) {
      continue;
    }
    const d = Math.hypot(
      pod.position.x - bot.position.x,
      pod.position.y - bot.position.y,
      pod.position.z - bot.position.z,
    );
    if (d < bestPodDist) {
      bestPodDist = d;
      bestPodPos = { ...pod.position };
    }
  }
  if (bestPodPos) {
    const stepTowardPod = findSafeWalkStep(
      world,
      bot.position,
      bestPodPos.x,
      bestPodPos.z,
      Math.min(walkReach + 1.0, remainingStaminaDist),
      state.waterLevel,
      hazards,
      boss,
      bridges,
    );
    if (
      Math.hypot(
        stepTowardPod.x - bot.position.x,
        stepTowardPod.z - bot.position.z,
      ) >= 0.5
    ) {
      return stepTowardPod;
    }
  }

  // 2. Climb away from dangerous low shoreline (ocean contact is an instant ring-out KO)
  if (bot.position.y < state.waterLevel + 2.2) {
    let bestHighPos: Vec3 = { ...bot.position };
    const inwardCandidate = findSafeWalkStep(
      world,
      bot.position,
      world.centerX,
      world.centerZ,
      walkReach,
      state.waterLevel,
      hazards,
      boss,
      bridges,
    );
    if (inwardCandidate.y > bestHighPos.y + 0.25) {
      bestHighPos = inwardCandidate;
    }
    for (let i = 0; i < 8; i++) {
      const ang = (i * Math.PI) / 4;
      const cand = findSafeWalkStep(
        world,
        bot.position,
        bot.position.x + Math.cos(ang) * walkReach,
        bot.position.z + Math.sin(ang) * walkReach,
        walkReach,
        state.waterLevel,
        hazards,
        boss,
        bridges,
      );
      if (cand.y > bestHighPos.y + 0.25) {
        bestHighPos = cand;
      }
    }
    if (bestHighPos.y > bot.position.y + 0.25) {
      return bestHighPos;
    }
    if (inwardCandidate.y >= bot.position.y - 0.5) {
      return inwardCandidate;
    }
  }

  // 2b. Guild Sharpshooter: claim nearby elevated Watchtower or ridge high-ground perch
  if (bot.archetype === "guild_sniper" && state.watchtowers && state.watchtowers.length > 0) {
    let bestTower: Vec3 | null = null;
    let bestTowerScore = -Infinity;
    for (const wt of state.watchtowers) {
      if (wt.intact === false) continue;
      const d = Math.hypot(
        wt.position.x - bot.position.x,
        wt.position.z - bot.position.z,
      );
      if (d < 2.5 || d > (isGrand ? 36.0 : 20.0)) continue;
      const score = (wt.position.y - bot.position.y) * 2.0 - d * 0.25;
      if (score > bestTowerScore) {
        bestTowerScore = score;
        bestTower = wt.position;
      }
    }
    if (bestTower && bestTower.y >= bot.position.y + 0.6) {
      const towardTower = findSafeWalkStep(
        world,
        bot.position,
        bestTower.x,
        bestTower.z,
        walkReach,
        state.waterLevel,
        hazards,
        boss,
        bridges,
      );
      if (
        towardTower.y > bot.position.y + 0.2 &&
        Math.hypot(towardTower.x - bot.position.x, towardTower.z - bot.position.z) >= 0.6
      ) {
        return towardTower;
      }
    }
  }

  // 3. When lacking direct line of sight, consider stepping onto a nearby Steam Geyser whose settled landing is dry
  if (primaryEnemy) {
    const obstructed = !world.hasDirectLineOfSight(
      bot.position,
      primaryEnemy.position,
      1.1,
    );
    if (obstructed) {
      const geyserLaunchH = isGrand
        ? GRAND_GEYSER_LAUNCH_HEIGHT
        : GEYSER_LAUNCH_HEIGHT;
      let bestGeyser: HazardState | null = null;
      let bestGeyserDist = isGrand ? 24.0 : 14.0;
      for (const h of hazards) {
        if (!h.active || h.type !== "steam_geyser") continue;
        const d = Math.hypot(
          h.position.x - bot.position.x,
          h.position.y - bot.position.y,
          h.position.z - bot.position.z,
        );
        if (d > 1.8 && d < bestGeyserDist) {
          // Verify settled geyser landing stays dry above waterLevel
          const topY = Math.min(world.worldHeight - 2.0, h.position.y + geyserLaunchH);
          const settled = settleCritterPosition(
            world,
            [],
            { x: h.position.x, y: topY, z: h.position.z },
            { x: Math.sin(bot.yaw) * 2.6, y: isGrand ? 4.5 : 3.5, z: Math.cos(bot.yaw) * 2.6 },
            state.waterLevel,
            bridges,
          );
          if (!settled.drowned && settled.position.y > state.waterLevel + 1.5) {
            bestGeyserDist = d;
            bestGeyser = h;
          }
        }
      }
      if (bestGeyser) {
        const towardGeyser = findSafeWalkStep(
          world,
          bot.position,
          bestGeyser.position.x,
          bestGeyser.position.z,
          walkReach,
          state.waterLevel,
          hazards,
          boss,
          bridges,
        );
        if (
          Math.hypot(
            towardGeyser.x - bot.position.x,
            towardGeyser.z - bot.position.z,
          ) >= 0.8
        ) {
          return towardGeyser;
        }
      }
    }

    const enemyDist = Math.hypot(
      primaryEnemy.position.x - bot.position.x,
      primaryEnemy.position.z - bot.position.z,
    );
    const hasUsableQuake =
      bot.loadout.includes("quake_club") &&
      (bot.gadgetCharges.quake_club === null ||
        (bot.gadgetCharges.quake_club ?? 0) > 0);
    if (enemyDist < 6.0 && !hasUsableQuake) {
      const awayX = bot.position.x - primaryEnemy.position.x;
      const awayZ = bot.position.z - primaryEnemy.position.z;
      const awayLen = Math.hypot(awayX, awayZ);
      const dirX =
        awayLen > 0.1
          ? awayX / awayLen
          : bot.position.x < world.centerX
            ? -1
            : 1;
      const dirZ = awayLen > 0.1 ? awayZ / awayLen : 0;
      const retreatX = bot.position.x + dirX * 5.0;
      const retreatZ = bot.position.z + dirZ * 5.0;
      const goalX = retreatX * 0.65 + world.centerX * 0.35;
      const goalZ = retreatZ * 0.65 + world.centerZ * 0.35;
      const step = findSafeWalkStep(
        world,
        bot.position,
        goalX,
        goalZ,
        walkReach,
        state.waterLevel,
        hazards,
        boss,
        bridges,
      );
      if (
        Math.hypot(step.x - bot.position.x, step.z - bot.position.z) >= 0.45
      ) {
        return step;
      }
    }
    const sapperBonus = bot.archetype === "guild_sapper" ? (isGrand ? 14.0 : 8.0) : 0;
    const engageRange =
      (isGrand ? 56.0 : 26.0) -
      archetype.brawlDistBonus * (isGrand ? 6.0 : 3.0) -
      sapperBonus;
    if (obstructed || state.turnNumber <= 3 || enemyDist > engageRange) {
      // Guild Sappers push directly toward enemies; other roles flank via mid-island passes
      const enemyWeight = bot.archetype === "guild_sapper" ? 0.78 : 0.52;
      const goalX =
        primaryEnemy.position.x * enemyWeight +
        world.centerX * (1 - enemyWeight);
      const goalZ =
        primaryEnemy.position.z * enemyWeight +
        world.centerZ * (1 - enemyWeight);
      return findSafeWalkStep(
        world,
        bot.position,
        goalX,
        goalZ,
        walkReach,
        state.waterLevel,
        hazards,
        boss,
        bridges,
      );
    }
  }

  return { ...bot.position };
}

/**
 * Find an intact Destructible Rope Bridge that currently has an enemy standing on or
 * beside it so Demolishers (or Grandmaster bots) can collapse the bridge for a `bridge_drop`.
 */
function findTacticalBridgeTarget(
  bridges: readonly DestructibleBridgeState[] | undefined,
  origin: Vec3,
  enemies: readonly CritterState[],
  maxRange: number,
): Vec3 | null {
  if (!bridges || bridges.length === 0) {
    return null;
  }
  for (const bridge of bridges) {
    if (!bridge.intact) continue;
    const enemyOnBridge = enemies.some((e) => isPositionOnBridge(e.position, bridge));
    if (!enemyOnBridge) continue;
    const mid: Vec3 = {
      x: (bridge.start.x + bridge.end.x) * 0.5,
      y: sampleBridgeDeckY(bridge, 0.5) + 0.15,
      z: (bridge.start.z + bridge.end.z) * 0.5,
    };
    const dist = Math.hypot(
      mid.x - origin.x,
      mid.y - origin.y,
      mid.z - origin.z,
    );
    if (dist >= 5.5 && dist <= maxRange) {
      return mid;
    }
  }
  return null;
}

function findTacticalWatchtowerTarget(
  watchtowers: readonly WatchtowerAnchor[] | undefined,
  origin: Vec3,
  enemies: readonly CritterState[],
  maxRange: number,
): Vec3 | null {
  if (!watchtowers || watchtowers.length === 0) {
    return null;
  }
  for (const wt of watchtowers) {
    if (wt.intact === false) continue;
    const enemyOnTower = enemies.some((e) => isPositionOnWatchtower(e.position, wt));
    if (!enemyOnTower) continue;
    const hitPt: Vec3 = {
      x: wt.position.x,
      y: wt.position.y + WATCHTOWER_DECK_HEIGHT_M * 0.5,
      z: wt.position.z,
    };
    const dist = Math.hypot(
      hitPt.x - origin.x,
      hitPt.y - origin.y,
      hitPt.z - origin.z,
    );
    if (dist >= 5.0 && dist <= maxRange) {
      return hitPt;
    }
  }
  return null;
}

function findTacticalBarrelTarget(
  world: SdfWorld,
  hazards: readonly HazardState[],
  origin: Vec3,
  targetPos: Vec3,
  enemies: readonly CritterState[],
): Vec3 | null {
  const isGrand = world.mapScale === "grand";
  const corridorWidth = isGrand ? 22.0 : 11.0;
  const maxBarrelRange = isGrand ? 70.0 : 34.0;
  const targetDist = Math.hypot(
    targetPos.x - origin.x,
    targetPos.z - origin.z,
  );

  let bestBarrelPos: Vec3 | null = null;
  let bestScore = Infinity;

  for (const h of hazards) {
    if (!h.active || (h.type !== "blast_barrel" && h.type !== "spark_mine")) {
      continue;
    }
    const distFromBot = Math.hypot(
      h.position.x - origin.x,
      h.position.y - origin.y,
      h.position.z - origin.z,
    );
    if (distFromBot < 5.5 || distFromBot > maxBarrelRange) continue;

    // Require direct line-of-sight to the hazard seam so the bot can actually detonate it
    const barrelAim: Vec3 = {
      x: h.position.x,
      y: h.position.y + 0.5,
      z: h.position.z,
    };
    if (
      !world.hasDirectLineOfSight(
        { x: origin.x, y: origin.y - 0.6, z: origin.z },
        h.position,
        0.9,
      )
    ) {
      continue;
    }

    const triggerEnemyDist = h.type === "spark_mine" ? 4.8 : 6.5;
    const nearEnemy = enemies.some(
      (e) =>
        Math.hypot(
          e.position.x - h.position.x,
          e.position.y - h.position.y,
          e.position.z - h.position.z,
        ) <= triggerEnemyDist,
    );
    const corridorDist = distToHorizontalSegmentScalars(
      h.position.x,
      h.position.z,
      origin.x,
      origin.z,
      targetPos.x,
      targetPos.z,
    );
    // Spark mines are only worth shooting when an enemy is right beside them
    const liesBetween =
      h.type === "blast_barrel" &&
      distFromBot < targetDist + 6.0 &&
      corridorDist <= corridorWidth;

    if (!nearEnemy && !liesBetween) continue;

    const score =
      (nearEnemy ? 0 : 12) +
      (h.type === "spark_mine" ? 2.0 : 0) +
      corridorDist +
      distFromBot * 0.15;
    if (score < bestScore) {
      bestScore = score;
      bestBarrelPos = barrelAim;
    }
  }

  return bestBarrelPos;
}

const DROPOFF_PROBES: ReadonlyArray<readonly [number, number]> = [
  [3.5, 0],
  [-3.5, 0],
  [0, 3.5],
  [0, -3.5],
  [2.5, 2.5],
  [-2.5, 2.5],
  [2.5, -2.5],
  [-2.5, -2.5],
];

function isTargetNearDropoff(
  world: SdfWorld,
  targetPos: Vec3,
  waterLevel: number,
): boolean {
  if (targetPos.y <= waterLevel + 4.5) {
    return true;
  }
  for (const [dx, dz] of DROPOFF_PROBES) {
    const sy = world.getSurfaceY(targetPos.x + dx, targetPos.z + dz);
    if (sy === null || sy <= targetPos.y - 3.0) {
      return true;
    }
  }
  return false;
}

/**
 * Compute an inland blast offset behind a cliff-edge target so radial outward knockback
 * punts the target seaward off the ledge into the ocean.
 */
function computeCliffRingOutAimPoint(
  world: SdfWorld,
  targetPos: Vec3,
  waterLevel: number,
): Vec3 | null {
  let dropX = 0;
  let dropZ = 0;
  let dropCount = 0;
  for (const [dx, dz] of DROPOFF_PROBES) {
    const sy = world.getSurfaceY(targetPos.x + dx, targetPos.z + dz);
    if (sy === null || sy <= waterLevel + 0.5 || sy <= targetPos.y - 3.0) {
      dropX += dx;
      dropZ += dz;
      dropCount += 1;
    }
  }
  if (dropCount === 0) {
    return null;
  }
  const len = Math.hypot(dropX, dropZ);
  if (len < 1e-4) {
    return null;
  }
  // Aim ~0.85m opposite the dropoff direction (inland side of target)
  const inlandX = targetPos.x - (dropX / len) * 0.85;
  const inlandZ = targetPos.z - (dropZ / len) * 0.85;
  const sy = world.getSurfaceY(inlandX, inlandZ);
  if (sy === null || sy <= waterLevel + 0.4 || Math.abs(sy - targetPos.y) > 1.8) {
    return null;
  }
  return { x: inlandX, y: sy + 0.35, z: inlandZ };
}

/** Find a centroid aim point that splashes 2+ clustered enemies simultaneously without catching allies. */
function findMultiTargetSplashPoint(
  world: SdfWorld,
  state: MatchState,
  bot: CritterState,
  enemies: readonly CritterState[],
  primaryTarget: CritterState,
  damageRadius: number,
): Vec3 | null {
  if (enemies.length < 2 || damageRadius < 3.0) {
    return null;
  }
  const clusterLimit = damageRadius * 1.45;
  const cluster = enemies.filter(
    (e) =>
      Math.hypot(
        e.position.x - primaryTarget.position.x,
        e.position.y - primaryTarget.position.y,
        e.position.z - primaryTarget.position.z,
      ) <= clusterLimit,
  );
  if (cluster.length < 2) {
    return null;
  }
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const e of cluster) {
    cx += e.position.x;
    cy += e.position.y;
    cz += e.position.z;
  }
  cx /= cluster.length;
  cy /= cluster.length;
  cz /= cluster.length;
  const sy = world.getSurfaceY(cx, cz);
  const aimPt: Vec3 = {
    x: cx,
    y: sy !== null && Math.abs(sy - cy) <= 2.5 ? sy + 0.35 : cy + 0.45,
    z: cz,
  };
  // Never splash a 2v2 ally
  if (state.mode === "2v2" && bot.team !== null) {
    for (const c of state.critters) {
      if (!c.alive || c.id === bot.id || c.team !== bot.team) continue;
      if (
        Math.hypot(
          aimPt.x - c.position.x,
          aimPt.y - c.position.y,
          aimPt.z - c.position.z,
        ) <=
        damageRadius + 1.0
      ) {
        return null;
      }
    }
  }
  return aimPt;
}

/**
 * Plan a deterministic tactical turn for an AI bot critter across both 60m Duel
 * and 144m Grand islands: picks nearest/weakest enemy (never own teammate in 2v2),
 * advances safely toward passes/geysers while avoiding Spark Mines & thorns, queues
 * tactical Mend Brew heals, Vine Grapple pod pulls/escapes, opportunistic Species Signature
 * Skills, and leverages all 9 standard gadgets + Overdrive super-weapons.
 */
export function planBotTurn(
  state: MatchState,
  world: SdfWorld,
  botId: string,
  difficulty: BotDifficulty = "tactical",
): BotPlan {
  const bot = state.critters.find((c) => c.id === botId);
  if (!bot) {
    return {
      moveTarget: { x: world.centerX, y: 10, z: world.centerZ },
      gadgetId: "gale_mortar",
      direction: FALLBACK_DIR,
      power: 0.55,
    };
  }

  const enemies = state.critters.filter(
    (c) => c.alive && isEnemyCritter(bot, c, state.mode),
  );

  if (enemies.length === 0) {
    if (
      state.mode === "gauntlet" &&
      bot.team === "A" &&
      state.boss &&
      state.boss.alive
    ) {
      const moveTarget = chooseMoveTarget(state, world, bot, null);
      const origin: Vec3 = {
        x: moveTarget.x,
        y: moveTarget.y + 0.6,
        z: moveTarget.z,
      };
      const turrets = getBossTurretPositions(state.boss);
      const aimPos: Vec3 =
        state.boss.leftTurretHp > 0
          ? turrets.left
          : state.boss.rightTurretHp > 0
            ? turrets.right
            : {
                x: state.boss.position.x,
                y: state.boss.position.y + BOSS_BODY_CENTER_Y,
                z: state.boss.position.z,
              };
      const botStats = computeCritterStats(bot.species, bot.equipped);
      const obstructed = !world.hasDirectLineOfSight(
        moveTarget,
        aimPos,
        1.1,
      );
      const solved = solveBotBallisticShot(
        world,
        state,
        origin,
        aimPos,
        state.wind,
        "gale_mortar",
        obstructed,
        botStats.projectileSpeedMultiplier,
      );
      return {
        moveTarget,
        gadgetId: "gale_mortar",
        direction: solved.direction,
        power: solved.power,
      };
    }
    return {
      moveTarget: { ...bot.position },
      gadgetId: "gale_mortar",
      direction: FALLBACK_DIR,
      power: 0.55,
    };
  }

  const archetype = BOT_SPECIES_ARCHETYPES[bot.species];
  const activeExplosives =
    difficulty === "grandmaster"
      ? (state.hazards ?? []).filter(
          (h) =>
            h.active &&
            (h.type === "blast_barrel" || h.type === "spark_mine"),
        )
      : [];

  // Pick nearest / weakest / killable enemy using difficulty-tuned deterministic composite score
  let target = enemies[0] ?? null;
  let bestScore = Infinity;
  for (const enemy of enemies) {
    const dist = Math.hypot(
      enemy.position.x - bot.position.x,
      enemy.position.y - bot.position.y,
      enemy.position.z - bot.position.z,
    );
    const hpRatio = enemy.maxHp > 0 ? enemy.hp / enemy.maxHp : 1;

    let distWeight = 0.75;
    let hpWeight = 8.0;
    let lethalBonus = enemy.hp <= 65 ? -10.0 : enemy.hp <= 95 ? -4.0 : 0;
    let tacticalBonus = 0;

    if (difficulty === "casual") {
      distWeight = 0.9;
      hpWeight = 4.0;
      lethalBonus = enemy.hp <= 40 ? -3.0 : 0;
    } else if (difficulty === "veteran") {
      distWeight = 0.7;
      hpWeight = 13.0;
      lethalBonus = enemy.hp <= 75 ? -14.0 : enemy.hp <= 110 ? -7.0 : 0;
      if (isTargetNearDropoff(world, enemy.position, state.waterLevel)) {
        tacticalBonus -= 3.5 * archetype.ringOutPriority;
      }
    } else if (difficulty === "grandmaster") {
      distWeight = 0.65;
      hpWeight = 15.0;
      lethalBonus = enemy.hp <= 85 ? -20.0 : enemy.hp <= 120 ? -9.0 : 0;
      if (isTargetNearDropoff(world, enemy.position, state.waterLevel)) {
        tacticalBonus -= 8.5 * archetype.ringOutPriority;
      }
      const nearExplosive = activeExplosives.some(
        (b) =>
          Math.hypot(
            b.position.x - enemy.position.x,
            b.position.y - enemy.position.y,
            b.position.z - enemy.position.z,
          ) <= (b.type === "spark_mine" ? 4.8 : 6.5),
      );
      if (nearExplosive) {
        tacticalBonus -= 9.0;
      }
    }

    const score = dist * distWeight + hpRatio * hpWeight + lethalBonus + tacticalBonus;
    if (score < bestScore) {
      bestScore = score;
      target = enemy;
    }
  }

  const moveTarget = chooseMoveTarget(state, world, bot, target);

  if (!target) {
    return {
      moveTarget,
      gadgetId: "gale_mortar",
      direction: FALLBACK_DIR,
      power: 0.55,
    };
  }

  const origin: Vec3 = {
    x: moveTarget.x,
    y: moveTarget.y + 0.6,
    z: moveTarget.z,
  };
  const targetAimPos: Vec3 = {
    x: target.position.x,
    y: target.position.y + 0.45,
    z: target.position.z,
  };
  const dist = Math.hypot(
    targetAimPos.x - origin.x,
    targetAimPos.y - origin.y,
    targetAimPos.z - origin.z,
  );

  const hasCharge = (id: GadgetId): boolean => {
    if (!bot.loadout.includes(id)) {
      return false;
    }
    const c = bot.gadgetCharges[id];
    return c === null || c > 0;
  };

  // Queue non-turn-ending tactical pre-utilities when owned with charges (skipped on casual)
  const preUtilities: Array<{
    gadgetId: "mend_brew" | "vine_grapple" | "sky_bomber_drop";
    direction: Vec3;
    target?: Vec3;
  }> = [];
  let preSpeciesSkill: { direction: Vec3 } | undefined;
  let effectiveOrigin: Vec3 = { ...origin };
  let effectiveBotPos: Vec3 = { ...moveTarget };

  if (difficulty !== "casual") {
    const healThresholdRatio =
      difficulty === "grandmaster"
        ? 0.82
        : difficulty === "veteran"
          ? 0.78
          : 0.65;
    if (
      bot.loadout.includes("mend_brew") &&
      (bot.gadgetCharges.mend_brew ?? 0) > 0 &&
      bot.hp <= bot.maxHp * healThresholdRatio
    ) {
      preUtilities.push({
        gadgetId: "mend_brew",
        direction: { x: 0, y: 1, z: 0 },
      });
    }

    // Tactical Vine Grapple: yank an uncollected Evo Pod in reach with clear LOS,
    // or climb up to safety when trapped low during Cycle 9+ rising tide
    if (
      !bot.grappleUsedThisTurn &&
      bot.loadout.includes("vine_grapple") &&
      (bot.gadgetCharges.vine_grapple ?? 0) > 0
    ) {
      const grappleReach = computeGrappleReach(world.mapScale, bot.species);
      let grappledPod = false;
      for (const pod of state.evoPods) {
        if (pod.collected) continue;
        const podDx = pod.position.x - origin.x;
        const podDy = pod.position.y - origin.y;
        const podDz = pod.position.z - origin.z;
        const podDist = Math.hypot(podDx, podDy, podDz);
        if (podDist <= 2.5 || podDist > grappleReach) continue;
        const podDir = safeNormalizeVec3({ x: podDx, y: podDy, z: podDz });
        if (!podDir) continue;
        const hitPod = findRayGrapplePod(
          world,
          origin,
          podDir,
          grappleReach,
          state.evoPods,
        );
        if (hitPod && hitPod.id === pod.id) {
          preUtilities.push({
            gadgetId: "vine_grapple",
            direction: podDir,
            target: { ...pod.position },
          });
          grappledPod = true;
          break;
        }
      }

      if (!grappledPod && moveTarget.y <= state.waterLevel + 2.2) {
        for (let i = 0; i < 6; i++) {
          const ang = (i * Math.PI) / 3;
          const probeDir = safeNormalizeVec3({
            x: Math.cos(ang) * 0.72,
            y: 0.68,
            z: Math.sin(ang) * 0.72,
          });
          if (!probeDir) continue;
          const hit = sampleGrappleTarget(
            world,
            origin,
            probeDir,
            grappleReach,
            state.waterLevel,
          );
          if (hit && !hit.isPod && hit.target.y >= moveTarget.y + 2.0) {
            preUtilities.push({
              gadgetId: "vine_grapple",
              direction: probeDir,
              target: hit.target,
            });
            break;
          }
        }
      }
    }

    // Tactical Sky Bomber Drop when airborne over an enemy
    if (
      bot.apex === "sky_bomber" &&
      !bot.skyBomberDropUsedThisTurn &&
      !world.isSolid(moveTarget.x, moveTarget.y - 1.5, moveTarget.z)
    ) {
      const enemyUnder = enemies.some(
        (e) =>
          Math.hypot(e.position.x - moveTarget.x, e.position.z - moveTarget.z) <=
            4.5 && e.position.y < moveTarget.y - 1.0,
      );
      if (enemyUnder) {
        preUtilities.push({
          gadgetId: "sky_bomber_drop",
          direction: { x: 0, y: -1, z: 0 },
        });
      }
    }

    // Non-turn-ending Glider Squirrel Updraft Dive-Bomb when low near water or enemy is right below
    if (
      bot.speciesSkillId === "updraft_dive" &&
      bot.speciesSkillCharges > 0 &&
      (moveTarget.y <= state.waterLevel + 3.0 ||
        (dist <= 4.5 && target.position.y <= moveTarget.y + 1.5))
    ) {
      const allyBelow =
        state.mode === "2v2" &&
        bot.team !== null &&
        state.critters.some(
          (c) =>
            c.alive &&
            c.id !== bot.id &&
            c.team === bot.team &&
            Math.hypot(
              c.position.x - moveTarget.x,
              c.position.z - moveTarget.z,
            ) <= 4.0,
        );
      if (!allyBelow) {
        preSpeciesSkill = { direction: { x: 0, y: 1, z: 0 } };
        // Mirror updraft_dive's skyward boost height so the follow-up weapon solve matches launch origin
        const maxBoostY = Math.min(world.worldHeight - 2.0, moveTarget.y + 10.0);
        let boostY = moveTarget.y;
        for (let y = moveTarget.y + 0.5; y <= maxBoostY + 1e-4; y += 0.5) {
          const probeY = Math.min(y, maxBoostY);
          if (world.isSolid(moveTarget.x, probeY + 0.8, moveTarget.z)) {
            break;
          }
          boostY = probeY;
        }
        effectiveBotPos = { x: moveTarget.x, y: boostY, z: moveTarget.z };
        effectiveOrigin = {
          x: moveTarget.x,
          y: boostY + 0.6,
          z: moveTarget.z,
        };
      }
    }
  }
  const withPreActions = {
    ...(preUtilities.length > 0 ? { preUtilities } : {}),
    ...(preSpeciesSkill ? { preSpeciesSkill } : {}),
  };

  const effectiveDist = Math.hypot(
    targetAimPos.x - effectiveOrigin.x,
    targetAimPos.y - effectiveOrigin.y,
    targetAimPos.z - effectiveOrigin.z,
  );
  const effectiveObstructed = !world.hasDirectLineOfSight(
    effectiveBotPos,
    target.position,
    1.1,
  );

  // Point-blank Gale Scatter wind shotgun cone blast (<= 2.6m)
  if (effectiveDist <= 2.6 && hasCharge("quake_club")) {
    const meleeDir =
      safeNormalizeVec3({
        x: targetAimPos.x - effectiveOrigin.x,
        y: Math.max(0.15, targetAimPos.y - effectiveOrigin.y + 0.2),
        z: targetAimPos.z - effectiveOrigin.z,
      }) ?? FALLBACK_DIR;
    return {
      moveTarget,
      ...withPreActions,
      gadgetId: "quake_club",
      direction: meleeDir,
      power: 0.85,
    };
  }

  const isGrand = world.mapScale === "grand";
  const hasVisor = bot.equipped.crest === "optic_visor";
  const botStats = computeCritterStats(bot.species, bot.equipped);
  const botCarveMult = botStats.carveMultiplier;
  const botSpeedMult = botStats.projectileSpeedMultiplier;

  // Match human wind-reading skill curve scaled by selectable AI difficulty tier
  const hash =
    ((state.turnNumber * 37 + bot.seatIndex * 13 + state.round * 7) % 11) - 5;
  const windReadFactor =
    difficulty === "casual"
      ? hasVisor
        ? 0.9
        : 0.68 + hash * 0.045
      : difficulty === "veteran"
        ? hasVisor
          ? 0.99
          : 0.93 + hash * 0.014
        : difficulty === "grandmaster"
          ? hasVisor
            ? 1.0
            : 0.98 + hash * 0.005
          : hasVisor
            ? 0.98
            : 0.86 + hash * 0.025;
  const perceivedWind: Vec3 = {
    x: state.wind.x * windReadFactor,
    y: state.wind.y * windReadFactor,
    z: state.wind.z * windReadFactor,
  };

  const baseDispersion = computeBotAimDispersion(
    state.turnNumber,
    bot.seatIndex,
    state.round,
    effectiveDist,
    hasVisor,
    isGrand,
    difficulty,
  );
  const gauntletStageIdx = state.gauntlet?.stageIndex ?? 1;
  const gauntletDispMult =
    state.mode === "gauntlet" && bot.team === "B"
      ? gauntletStageIdx <= 1
        ? 1.35
        : gauntletStageIdx === 2
          ? 1.15
          : 1.0
      : 1.0;
  const aimDispersion: BotAimDispersion =
    gauntletDispMult === 1.0
      ? baseDispersion
      : {
          ...baseDispersion,
          yawOffsetRad: baseDispersion.yawOffsetRad * gauntletDispMult,
          powerOffset: baseDispersion.powerOffset * gauntletDispMult,
          maxYawRad: baseDispersion.maxYawRad * gauntletDispMult,
          maxPowerOffset: baseDispersion.maxPowerOffset * gauntletDispMult,
        };

  // 0. Prioritize active Cycle-4 Overdrive super-weapon when charged & outside self/ally blast radius
  const overdriveId = bot.overdriveGadget;
  if (overdriveId && (bot.gadgetCharges[overdriveId] ?? 0) > 0) {
    const minOverdriveDist =
      overdriveId === "acorn_nuke"
        ? isGrand
          ? 19.0
          : 15.0
        : overdriveId === "singularity_rift"
          ? 12.0
          : 0;
    if (effectiveDist >= minOverdriveDist) {
      let solved = applyBotAimDispersion(
        solveBotBallisticShot(
          world,
          state,
          effectiveOrigin,
          targetAimPos,
          perceivedWind,
          overdriveId,
          effectiveObstructed,
          botSpeedMult,
        ),
        aimDispersion,
      );
      let safeToFire = isShotSafeForBot(
        world,
        state,
        bot,
        botCarveMult,
        effectiveBotPos,
        effectiveOrigin,
        overdriveId,
        solved.direction,
        solved.power,
        undefined,
        botSpeedMult,
      );
      if (!safeToFire && !effectiveObstructed) {
        const highSolved = applyBotAimDispersion(
          solveBotBallisticShot(
            world,
            state,
            effectiveOrigin,
            targetAimPos,
            perceivedWind,
            overdriveId,
            true,
            botSpeedMult,
          ),
          aimDispersion,
        );
        if (
          isShotSafeForBot(
            world,
            state,
            bot,
            botCarveMult,
            effectiveBotPos,
            effectiveOrigin,
            overdriveId,
            highSolved.direction,
            highSolved.power,
            undefined,
            botSpeedMult,
          )
        ) {
          solved = highSolved;
          safeToFire = true;
        }
      }
      if (safeToFire) {
        return {
          moveTarget,
          ...withPreActions,
          gadgetId: overdriveId,
          direction: solved.direction,
          power: solved.power,
        };
      }
    }
  }

  // 0a. Opportunistic turn-ending Species Signature Skill when charged & tactically safe
  const skillDef = SPECIES_SKILL_CATALOG[bot.speciesSkillId];
  if (
    difficulty !== "casual" &&
    bot.speciesSkillCharges > 0 &&
    skillDef &&
    skillDef.turnEnding
  ) {
    const allyNearLine = (endPt: Vec3, radius: number): boolean => {
      if (state.mode !== "2v2" || bot.team === null) return false;
      return state.critters.some(
        (c) =>
          c.alive &&
          c.id !== bot.id &&
          c.team === bot.team &&
          distToHorizontalSegmentScalars(
            c.position.x,
            c.position.z,
            effectiveBotPos.x,
            effectiveBotPos.z,
            endPt.x,
            endPt.z,
          ) <= radius,
      );
    };

    if (
      bot.speciesSkillId === "boulder_hurl" &&
      effectiveDist >= 6.5 &&
      effectiveDist <= (isGrand ? 60 : 30)
    ) {
      const solvedBoulder = applyBotAimDispersion(
        solveBotBallisticShot(
          world,
          state,
          effectiveOrigin,
          targetAimPos,
          perceivedWind,
          "gale_mortar",
          effectiveObstructed,
          botSpeedMult * 0.92,
        ),
        aimDispersion,
      );
      const allyNearTarget =
        state.mode === "2v2" &&
        bot.team !== null &&
        state.critters.some(
          (c) =>
            c.alive &&
            c.id !== bot.id &&
            c.team === bot.team &&
            Math.hypot(
              c.position.x - targetAimPos.x,
              c.position.y - targetAimPos.y,
              c.position.z - targetAimPos.z,
            ) <= 6.5,
        );
      if (
        !allyNearTarget &&
        isShotSafeForBot(
          world,
          state,
          bot,
          botCarveMult,
          effectiveBotPos,
          effectiveOrigin,
          "gale_mortar",
          solvedBoulder.direction,
          solvedBoulder.power,
          undefined,
          botSpeedMult * 0.92,
        )
      ) {
        return {
          moveTarget,
          ...withPreActions,
          useSpeciesSkill: {
            direction: solvedBoulder.direction,
            power: solvedBoulder.power,
          },
          gadgetId: "gale_mortar",
          direction: solvedBoulder.direction,
          power: solvedBoulder.power,
        };
      }
    } else if (
      bot.speciesSkillId === "scrap_barrage" &&
      effectiveDist >= 6.0 &&
      effectiveDist <= (isGrand ? 54 : 28)
    ) {
      const solvedScrap = applyBotAimDispersion(
        solveBotBallisticShot(
          world,
          state,
          effectiveOrigin,
          targetAimPos,
          { x: 0, y: 0, z: 0 },
          "gale_mortar",
          effectiveObstructed,
          botSpeedMult * 1.15,
        ),
        aimDispersion,
      );
      if (
        isShotSafeForBot(
          world,
          state,
          bot,
          botCarveMult,
          effectiveBotPos,
          effectiveOrigin,
          "gale_mortar",
          solvedScrap.direction,
          solvedScrap.power,
          undefined,
          botSpeedMult * 1.15,
        )
      ) {
        return {
          moveTarget,
          ...withPreActions,
          useSpeciesSkill: {
            direction: solvedScrap.direction,
            power: solvedScrap.power,
          },
          gadgetId: "gale_mortar",
          direction: solvedScrap.direction,
          power: solvedScrap.power,
        };
      }
    } else if (
      bot.speciesSkillId === "quill_volley" &&
      !effectiveObstructed &&
      effectiveDist >= 4.0 &&
      effectiveDist <= (isGrand ? 50 : 28)
    ) {
      const quillDir = safeNormalizeVec3({
        x: targetAimPos.x - effectiveOrigin.x,
        y: targetAimPos.y - effectiveOrigin.y + effectiveDist * 0.04,
        z: targetAimPos.z - effectiveOrigin.z,
      });
      if (quillDir && !allyNearLine(targetAimPos, 3.0)) {
        return {
          moveTarget,
          ...withPreActions,
          useSpeciesSkill: {
            direction: quillDir,
            power: 0.85,
          },
          gadgetId: "gale_mortar",
          direction: quillDir,
          power: 0.65,
        };
      }
    } else if (
      bot.speciesSkillId === "seismic_tunnel" &&
      effectiveDist >= 2.0 &&
      effectiveDist <= 13.5
    ) {
      const tunnelDir = safeNormalizeVec3({
        x: target.position.x - effectiveBotPos.x,
        y: clamp(
          (target.position.y - effectiveBotPos.y) / Math.max(1, effectiveDist),
          -0.3,
          0.35,
        ),
        z: target.position.z - effectiveBotPos.z,
      });
      if (tunnelDir) {
        const endX = clamp(
          effectiveBotPos.x + tunnelDir.x * 14.0,
          1.5,
          world.worldWidth - 1.5,
        );
        const endZ = clamp(
          effectiveBotPos.z + tunnelDir.z * 14.0,
          1.5,
          world.worldDepth - 1.5,
        );
        const surfY = world.getSurfaceY(endX, endZ);
        if (
          effectiveBotPos.y >= state.waterLevel + 3.5 &&
          world.isSolid(
            effectiveBotPos.x + tunnelDir.x * 3.5,
            Math.max(
              state.waterLevel + 0.5,
              effectiveBotPos.y + tunnelDir.y * 3.5 - 1.6,
            ),
            effectiveBotPos.z + tunnelDir.z * 3.5,
          ) &&
          surfY !== null &&
          surfY > state.waterLevel + 1.5 &&
          !allyNearLine({ x: endX, y: surfY, z: endZ }, 3.2)
        ) {
          return {
            moveTarget,
            ...withPreActions,
            useSpeciesSkill: {
              direction: tunnelDir,
              power: 0.85,
            },
            gadgetId: "gale_mortar",
            direction: tunnelDir,
            power: 0.55,
          };
        }
      }
    } else if (
      bot.speciesSkillId === "cannonball_roll" &&
      !effectiveObstructed &&
      effectiveDist >= 2.5 &&
      effectiveDist <= 15.0 &&
      Math.abs(target.position.y - effectiveBotPos.y) <= 4.0
    ) {
      const rollDir = safeNormalizeVec3({
        x: target.position.x - effectiveBotPos.x,
        y: 0,
        z: target.position.z - effectiveBotPos.z,
      });
      if (rollDir) {
        const endX = clamp(
          effectiveBotPos.x + rollDir.x * 16.0,
          1.5,
          world.worldWidth - 1.5,
        );
        const endZ = clamp(
          effectiveBotPos.z + rollDir.z * 16.0,
          1.5,
          world.worldDepth - 1.5,
        );
        const surfY = world.getSurfaceY(endX, endZ);
        if (
          surfY !== null &&
          surfY > state.waterLevel + 1.5 &&
          !allyNearLine({ x: endX, y: surfY, z: endZ }, 2.6)
        ) {
          return {
            moveTarget,
            ...withPreActions,
            useSpeciesSkill: {
              direction: rollDir,
              power: 0.9,
            },
            gadgetId: "gale_mortar",
            direction: rollDir,
            power: 0.55,
          };
        }
      }
    }
  }

  // 0b. Unobstructed short-to-mid range Gale Scatter cone blast (up to 5.4m reach when no Overdrive super-weapon is active)
  if (
    !effectiveObstructed &&
    effectiveDist <= GALE_SCATTER_REACH * 0.9 &&
    bot.loadout.includes("quake_club") &&
    hasCharge("quake_club")
  ) {
    const scatterDir =
      safeNormalizeVec3({
        x: targetAimPos.x - effectiveOrigin.x,
        y: Math.max(0.15, targetAimPos.y - effectiveOrigin.y + 0.2),
        z: targetAimPos.z - effectiveOrigin.z,
      }) ?? FALLBACK_DIR;
    return {
      moveTarget,
      ...withPreActions,
      gadgetId: "quake_club",
      direction: scatterDir,
      power: 0.85,
    };
  }

  // 0c. Guild Demolisher / Grandmaster: collapse an intact rope bridge or watchtower out from under an enemy!
  if (
    (bot.archetype === "guild_demolisher" || difficulty === "grandmaster") &&
    ((state.bridges && state.bridges.length > 0) ||
      (state.watchtowers && state.watchtowers.length > 0))
  ) {
    const structTarget =
      findTacticalBridgeTarget(
        state.bridges,
        effectiveOrigin,
        enemies,
        isGrand ? 70.0 : 34.0,
      ) ??
      findTacticalWatchtowerTarget(
        state.watchtowers,
        effectiveOrigin,
        enemies,
        isGrand ? 70.0 : 34.0,
      );
    if (structTarget) {
      const bridgeObstructed = !world.hasDirectLineOfSight(
        effectiveBotPos,
        structTarget,
        1.1,
      );
      const solvedBridge = applyBotAimDispersion(
        solveBotBallisticShot(
          world,
          state,
          effectiveOrigin,
          structTarget,
          perceivedWind,
          "gale_mortar",
          bridgeObstructed,
          botSpeedMult,
        ),
        aimDispersion,
      );
      if (
        isShotSafeForBot(
          world,
          state,
          bot,
          botCarveMult,
          effectiveBotPos,
          effectiveOrigin,
          "gale_mortar",
          solvedBridge.direction,
          solvedBridge.power,
          undefined,
          botSpeedMult,
        )
      ) {
        return {
          moveTarget,
          ...withPreActions,
          gadgetId: "gale_mortar",
          direction: solvedBridge.direction,
          power: solvedBridge.power,
        };
      }
    }
  }

  // 1. If obstructed (or Guild Demolisher / Grandmaster spotting an enemy-adjacent Blast Barrel), detonate a Blast Barrel!
  if (
    effectiveObstructed ||
    difficulty === "grandmaster" ||
    bot.archetype === "guild_demolisher"
  ) {
    const barrelTarget = findTacticalBarrelTarget(
      world,
      state.hazards ?? [],
      effectiveOrigin,
      targetAimPos,
      enemies,
    );
    const barrelHasEnemyChain =
      barrelTarget !== null &&
      enemies.some(
        (e) =>
          Math.hypot(
            e.position.x - barrelTarget.x,
            e.position.y - barrelTarget.y,
            e.position.z - barrelTarget.z,
          ) <= 6.5,
      );
    if (barrelTarget && (effectiveObstructed || barrelHasEnemyChain)) {
      const barrelDist = Math.hypot(
        barrelTarget.x - effectiveOrigin.x,
        barrelTarget.y - effectiveOrigin.y,
        barrelTarget.z - effectiveOrigin.z,
      );
      const barrelDispersion = computeBotAimDispersion(
        state.turnNumber,
        bot.seatIndex,
        state.round,
        barrelDist,
        hasVisor,
        isGrand,
        difficulty,
      );
      const solvedBarrel = applyBotAimDispersion(
        solveBotBallisticShot(
          world,
          state,
          effectiveOrigin,
          barrelTarget,
          perceivedWind,
          "gale_mortar",
          false,
          botSpeedMult,
        ),
        barrelDispersion,
      );
      if (
        isShotSafeForBot(
          world,
          state,
          bot,
          botCarveMult,
          effectiveBotPos,
          effectiveOrigin,
          "gale_mortar",
          solvedBarrel.direction,
          solvedBarrel.power,
          undefined,
          botSpeedMult,
        )
      ) {
        return {
          moveTarget,
          ...withPreActions,
          gadgetId: "gale_mortar",
          direction: solvedBarrel.direction,
          power: solvedBarrel.power,
        };
      }
    }
  }

  // 2. Drill straight through blocking cliffs with Burrow Bore (priority for guild_sapper even at flank cover)
  const boreRange = isGrand ? 72.0 : 34.0;
  if (
    (effectiveObstructed || bot.archetype === "guild_sapper") &&
    hasCharge("burrow_bore") &&
    effectiveDist <= boreRange
  ) {
    const solved = applyBotAimDispersion(
      solveBotBallisticShot(
        world,
        state,
        effectiveOrigin,
        targetAimPos,
        perceivedWind,
        "burrow_bore",
        false,
        botSpeedMult,
      ),
      aimDispersion,
    );
    if (
      isShotSafeForBot(
        world,
        state,
        bot,
        botCarveMult,
        effectiveBotPos,
        effectiveOrigin,
        "burrow_bore",
        solved.direction,
        solved.power,
        undefined,
        botSpeedMult,
      ) &&
      canBurrowBoreDrillThrough(
        world,
        state,
        effectiveOrigin,
        targetAimPos,
        solved.direction,
        solved.power,
        botCarveMult,
        botSpeedMult,
      )
    ) {
      return {
        moveTarget,
        ...withPreActions,
        gadgetId: "burrow_bore",
        direction: solved.direction,
        power: solved.power,
      };
    }
  }

  // 3. Vault over tall dividing walls & central spires with Seeker Firefly (priority for guild_sniper)
  if (
    (effectiveObstructed ||
      (bot.archetype === "guild_sniper" && effectiveDist >= 11.0)) &&
    hasCharge("seeker_firefly")
  ) {
    const fireflyDir =
      safeNormalizeVec3({
        x: targetAimPos.x - effectiveOrigin.x,
        y: Math.max(
          0.75,
          targetAimPos.y - effectiveOrigin.y + (isGrand ? 12.0 : 7.0),
        ),
        z: targetAimPos.z - effectiveOrigin.z,
      }) ?? FALLBACK_DIR;
    if (
      isShotSafeForBot(
        world,
        state,
        bot,
        botCarveMult,
        effectiveBotPos,
        effectiveOrigin,
        "seeker_firefly",
        fireflyDir,
        0.78,
        targetAimPos,
        botSpeedMult,
      )
    ) {
      return {
        moveTarget,
        ...withPreActions,
        gadgetId: "seeker_firefly",
        direction: fireflyDir,
        power: 0.78,
        droneTarget: targetAimPos,
      };
    }
  }

  // 4. Tactically displace targets near dropoffs or low ledges with Shock Magnet / Gravity Mine
  const nearDropoff = isTargetNearDropoff(
    world,
    target.position,
    state.waterLevel,
  );
  if (nearDropoff) {
    if (
      bot.loadout.includes("shock_magnet") &&
      hasCharge("shock_magnet") &&
      !effectiveObstructed &&
      effectiveDist <= (isGrand ? 62 : 30)
    ) {
      const solved = applyBotAimDispersion(
        solveBotBallisticShot(
          world,
          state,
          effectiveOrigin,
          targetAimPos,
          perceivedWind,
          "shock_magnet",
          false,
          botSpeedMult,
        ),
        aimDispersion,
      );
      if (
        isShotSafeForBot(
          world,
          state,
          bot,
          botCarveMult,
          effectiveBotPos,
          effectiveOrigin,
          "shock_magnet",
          solved.direction,
          solved.power,
          undefined,
          botSpeedMult,
        )
      ) {
        return {
          moveTarget,
          ...withPreActions,
          gadgetId: "shock_magnet",
          direction: solved.direction,
          power: solved.power,
        };
      }
    }
    if (
      bot.loadout.includes("gravity_mine") &&
      hasCharge("gravity_mine") &&
      effectiveDist >= 8 &&
      effectiveDist <= (isGrand ? 66 : 32)
    ) {
      const solved = applyBotAimDispersion(
        solveBotBallisticShot(
          world,
          state,
          effectiveOrigin,
          targetAimPos,
          perceivedWind,
          "gravity_mine",
          effectiveObstructed,
          botSpeedMult,
        ),
        aimDispersion,
      );
      if (
        isShotSafeForBot(
          world,
          state,
          bot,
          botCarveMult,
          effectiveBotPos,
          effectiveOrigin,
          "gravity_mine",
          solved.direction,
          solved.power,
          undefined,
          botSpeedMult,
        )
      ) {
        return {
          moveTarget,
          ...withPreActions,
          gadgetId: "gravity_mine",
          direction: solved.direction,
          power: solved.power,
        };
      }
    }
  }

  // 5. Fire wall-clearing high mortar arc (or Spore Burst cluster) over dividing barriers,
  //    preferring multi-enemy splash centroids or cliff-edge ring-out inland offsets on tactical+
  const gadgetId: GadgetId =
    effectiveDist >= 10.0 && hasCharge("spore_burst")
      ? "spore_burst"
      : "gale_mortar";

  let effectiveAimPos = targetAimPos;
  if (difficulty !== "casual") {
    const previewBlast = computePreviewBlastRadius(
      gadgetId,
      world.mapScale,
      botCarveMult,
    );
    const multiSplash = findMultiTargetSplashPoint(
      world,
      state,
      bot,
      enemies,
      target,
      previewBlast.damageRadius,
    );
    if (multiSplash) {
      effectiveAimPos = multiSplash;
    } else if (nearDropoff && gadgetId === "gale_mortar") {
      const ringOutPt = computeCliffRingOutAimPoint(
        world,
        target.position,
        state.waterLevel,
      );
      if (ringOutPt) {
        effectiveAimPos = ringOutPt;
      }
    }
  }

  let solved = applyBotAimDispersion(
    solveBotBallisticShot(
      world,
      state,
      effectiveOrigin,
      effectiveAimPos,
      perceivedWind,
      gadgetId,
      effectiveObstructed,
      botSpeedMult,
    ),
    aimDispersion,
  );

  // Vertical-cliff overhang stalemate breaker: aim into the supporting cliff pillar
  // or down onto the lower ledge instead of firing full-power mortars skyward past the foe.
  const horizDist = Math.hypot(
    targetAimPos.x - effectiveOrigin.x,
    targetAimPos.z - effectiveOrigin.z,
  );
  const vertDelta = targetAimPos.y - effectiveOrigin.y;
  let cliffBreakerActive = false;
  if (horizDist < 6.5 && Math.abs(vertDelta) >= 6.0) {
    const solvedLanding = simulateAimLandingPoint(
      world,
      {
        gadgetId,
        origin: effectiveOrigin,
        direction: solved.direction,
        power: solved.power,
        waterLevel: state.waterLevel,
        speedMultiplier: botSpeedMult,
      },
      perceivedWind,
      state.waterLevel,
      botSpeedMult,
    );
    const solvedErr = Math.hypot(
      solvedLanding.x - targetAimPos.x,
      solvedLanding.y - targetAimPos.y,
      solvedLanding.z - targetAimPos.z,
    );
    if (solvedErr > 3.5) {
      const cliffDir = safeNormalizeVec3({
        x: targetAimPos.x - effectiveOrigin.x,
        y:
          vertDelta >= 6.0
            ? Math.max(3.5, vertDelta * 0.85)
            : Math.min(-3.5, vertDelta),
        z: targetAimPos.z - effectiveOrigin.z,
      });
      if (cliffDir) {
        solved = {
          direction: cliffDir,
          power: vertDelta >= 6.0 ? 0.36 : 0.28,
        };
        cliffBreakerActive = true;
      }
    }
  }

  // Verify the planned mortar/cluster shell does not self-blast or hit a 2v2 ally
  if (
    !isShotSafeForBot(
      world,
      state,
      bot,
      botCarveMult,
      effectiveBotPos,
      effectiveOrigin,
      gadgetId,
      solved.direction,
      solved.power,
      undefined,
      botSpeedMult,
    )
  ) {
    const highLob = applyBotAimDispersion(
      solveBotBallisticShot(
        world,
        state,
        effectiveOrigin,
        effectiveAimPos,
        perceivedWind,
        gadgetId,
        true,
        botSpeedMult,
      ),
      aimDispersion,
    );
    if (
      !cliffBreakerActive &&
      isShotSafeForBot(
        world,
        state,
        bot,
        botCarveMult,
        effectiveBotPos,
        effectiveOrigin,
        gadgetId,
        highLob.direction,
        highLob.power,
        undefined,
        botSpeedMult,
      )
    ) {
      solved = highLob;
    } else {
      const landing = simulateAimLandingPoint(
        world,
        {
          gadgetId,
          origin: effectiveOrigin,
          direction: solved.direction,
          power: solved.power,
          waterLevel: state.waterLevel,
          speedMultiplier: botSpeedMult,
        },
        state.wind,
        state.waterLevel,
        botSpeedMult,
      );
      let hitsAlly = false;
      if (state.mode === "2v2" && bot.team !== null) {
        const allyBlastRadius =
          computePreviewBlastRadius(gadgetId, world.mapScale, botCarveMult)
            .damageRadius + 0.5;
        for (const c of state.critters) {
          if (!c.alive || c.id === bot.id || c.team !== bot.team) continue;
          if (
            Math.hypot(
              landing.x - c.position.x,
              landing.y - c.position.y,
              landing.z - c.position.z,
            ) <= allyBlastRadius
          ) {
            hitsAlly = true;
            break;
          }
        }
      }
      if (
        !hitsAlly &&
        (cliffBreakerActive || effectiveDist <= 12.0) &&
        (bot.hp > 35 || state.turnNumber >= 12)
      ) {
        if (!cliffBreakerActive && effectiveDist >= 2.2) {
          const offsetDir = safeNormalizeVec3({
            x: targetAimPos.x - effectiveOrigin.x,
            y: Math.max(0.55, (targetAimPos.y - effectiveOrigin.y) * 0.4 + 0.62),
            z: targetAimPos.z - effectiveOrigin.z,
          });
          if (offsetDir) {
            solved = {
              direction: offsetDir,
              power: clamp(effectiveDist / 26, 0.25, 0.44),
            };
          }
        }
      } else {
        const safeFallback = buildSafeBotFallbackFire(solved.direction);
        return {
          moveTarget,
          ...withPreActions,
          gadgetId: safeFallback.gadgetId,
          direction: safeFallback.direction,
          power: safeFallback.power,
        };
      }
    }
  }

  return {
    moveTarget,
    ...withPreActions,
    gadgetId,
    direction: solved.direction,
    power: solved.power,
  };
}

/**
 * Plan a hazard-safe, cover-seeking RETREAT-phase action for an AI bot critter.
 * Prefers Burrow Claws foxholes when equipped; escapes active Ironback Boss telegraph rings;
 * evaluates Retreat Brace when low HP or exposed near cliff edges; otherwise evaluates 8 radial
 * safe walk steps within the bot's retreat distance budget.
 */
export function planBotRetreat(
  state: MatchState,
  world: SdfWorld,
  botId: string,
  difficulty: BotDifficulty = "tactical",
): BotRetreatPlan {
  const bot = state.critters.find((c) => c.id === botId);
  if (!bot || !bot.alive) {
    return { kind: "hold" };
  }

  const inBossTelegraph = isInsideBossTelegraph(
    bot.position.x,
    bot.position.y,
    bot.position.z,
    state.boss,
  );

  if (
    !inBossTelegraph &&
    bot.equipped.offense === "burrow_claws" &&
    !bot.retreatBurrowUsedThisTurn &&
    bot.position.y >= state.waterLevel + 4.8 &&
    world.isSolid(bot.position.x, bot.position.y - 0.55, bot.position.z)
  ) {
    // Burrow slightly inward toward center & downward ONLY when deep solid rock lies safely above waterLevel
    const toCenterX = world.centerX - bot.position.x;
    const toCenterZ = world.centerZ - bot.position.z;
    const horiz = Math.hypot(toCenterX, toCenterZ);
    const bx = horiz > 0.5 ? toCenterX / horiz : Math.sin(bot.yaw);
    const bz = horiz > 0.5 ? toCenterZ / horiz : Math.cos(bot.yaw);
    const burrowDir = safeNormalizeVec3({ x: bx, y: -0.25, z: bz }) ?? {
      x: Math.sin(bot.yaw),
      y: -0.25,
      z: Math.cos(bot.yaw),
    };
    const carveScale = world.mapScale === "grand" ? GRAND_CARVE_MULTIPLIER : 1.0;
    const endX = bot.position.x + burrowDir.x * 2.8 * carveScale;
    const endY = bot.position.y + 0.3 + burrowDir.y * 2.8 * carveScale;
    const endZ = bot.position.z + burrowDir.z * 2.8 * carveScale;
    const safeBurrow =
      endY >= state.waterLevel + 3.2 &&
      world.isSolid(
        bot.position.x + burrowDir.x * 1.4,
        bot.position.y - 1.8,
        bot.position.z + burrowDir.z * 1.4,
      ) &&
      world.isSolid(endX, endY - 1.8, endZ) &&
      world.isSolid(endX, endY - 2.8, endZ);
    if (safeBurrow) {
      return { kind: "burrow", direction: burrowDir };
    }
  }

  const hazards = state.hazards ?? [];
  const enemies = state.critters.filter(
    (c) => c.alive && isEnemyCritter(bot, c, state.mode),
  );
  const hpRatio = bot.maxHp > 0 ? bot.hp / bot.maxHp : 1;
  const exposedNearCliff = isTargetNearDropoff(
    world,
    bot.position,
    state.waterLevel,
  );
  const exposedToEnemy =
    difficulty !== "casual" &&
    enemies.some((e) => world.hasDirectLineOfSight(bot.position, e.position, 1.1));

  const maxRetreat = computeRetreatMoveDistance(
    world.mapScale,
    bot.species,
    bot.equipped,
  );
  const staminaBudget = (clamp(bot.moveStamina, 0, 40) / 40) * maxRetreat;
  if (staminaBudget < 0.6) {
    if (
      difficulty !== "casual" &&
      (hpRatio <= 0.65 || exposedNearCliff || exposedToEnemy)
    ) {
      return { kind: "brace" };
    }
    return { kind: "hold" };
  }

  const archetype = BOT_SPECIES_ARCHETYPES[bot.species];

  const scoreCandidate = (pos: Vec3): number => {
    let score = 0;
    // Huge reward for escaping an active Ironback Boss telegraph ring
    if (isInsideBossTelegraph(pos.x, pos.y, pos.z, state.boss)) {
      score -= 80.0;
    }

    // Huge reward for breaking direct enemy line-of-sight (tactical cover!)
    if (enemies.length > 0 && difficulty !== "casual") {
      let hiddenCount = 0;
      for (const e of enemies) {
        if (!world.hasDirectLineOfSight(pos, e.position, 1.1)) {
          hiddenCount += 1;
        }
      }
      score += (hiddenCount / enemies.length) * 18.0 * archetype.coverWeight;
    }

    // Height safety bonus
    score += (pos.y - bot.position.y) * archetype.highGroundWeight;

    // Penalize ending retreat right on a cliff edge (instant ring-out KO if knocked into ocean)
    if (isTargetNearDropoff(world, pos, state.waterLevel)) {
      score -= 8.5;
    }

    // Gentle inward stability bias
    const prevCenterDist = Math.hypot(
      bot.position.x - world.centerX,
      bot.position.z - world.centerZ,
    );
    const nextCenterDist = Math.hypot(
      pos.x - world.centerX,
      pos.z - world.centerZ,
    );
    score += clamp((prevCenterDist - nextCenterDist) * 0.6, -3.0, 4.0);

    // Opportunistic Evo Pod grab if directly within retreat step
    for (const pod of state.evoPods) {
      if (pod.collected) continue;
      if (
        Math.hypot(
          pod.position.x - pos.x,
          pod.position.y - pos.y,
          pod.position.z - pos.z,
        ) <= 2.2
      ) {
        score += 12.0;
        break;
      }
    }
    return score;
  };

  let bestPos: Vec3 | null = null;
  let bestScore = scoreCandidate(bot.position) + 0.75;

  // Evaluate 8 radial directions + direct inward step using hazard-safe walker
  const goalTargets: Array<[number, number]> = [[world.centerX, world.centerZ]];
  for (let i = 0; i < 8; i++) {
    const ang = (i * Math.PI) / 4;
    goalTargets.push([
      bot.position.x + Math.cos(ang) * staminaBudget,
      bot.position.z + Math.sin(ang) * staminaBudget,
    ]);
  }

  for (const [gx, gz] of goalTargets) {
    const cand = findSafeWalkStep(
      world,
      bot.position,
      gx,
      gz,
      staminaBudget,
      state.waterLevel,
      hazards,
      state.boss,
      state.bridges,
    );
    const moved = Math.hypot(
      cand.x - bot.position.x,
      cand.z - bot.position.z,
    );
    if (moved < 0.5) continue;
    const sc = scoreCandidate(cand);
    if (sc > bestScore) {
      bestScore = sc;
      bestPos = cand;
    }
  }

  // Retreat Brace when critically wounded or exposed near cliff dropoffs with no strongly safer refuge
  if (!inBossTelegraph && difficulty !== "casual") {
    const bestStillNearCliff =
      bestPos === null ||
      isTargetNearDropoff(world, bestPos, state.waterLevel);
    if (
      (hpRatio <= 0.48 && (bestPos === null || bestStillNearCliff)) ||
      (exposedNearCliff && bestStillNearCliff) ||
      (hpRatio <= 0.55 && exposedToEnemy && bestPos === null)
    ) {
      return { kind: "brace" };
    }
  }

  if (!bestPos) {
    return { kind: "hold" };
  }
  const dx = bestPos.x - bot.position.x;
  const dz = bestPos.z - bot.position.z;
  return {
    kind: "move",
    target: bestPos,
    yaw: Math.atan2(dx, dz),
  };
}

/**
 * Plan a subtle crosswind Drone Wind Nudge for a KO'd 2v2 bot teammate
 * when an enemy critter is currently ACTIVE, disrupting enemy aim deterministically.
 */
export function planBotDroneNudge(
  state: MatchState,
  botId: string,
): Vec3 | null {
  if (state.mode !== "2v2" || state.phase !== "ACTIVE" || !state.activePlayerId) {
    return null;
  }
  const bot = state.critters.find((c) => c.id === botId);
  if (!bot || bot.alive || bot.droneNudgeUsedThisTurn || !bot.team) {
    return null;
  }
  const active = state.critters.find((c) => c.id === state.activePlayerId);
  if (!active || !active.alive || !isEnemyCritter(bot, active, state.mode)) {
    return null;
  }
  const livingAlly = state.critters.find(
    (c) => c.alive && c.team === bot.team && c.id !== bot.id,
  );
  if (!livingAlly) {
    return null;
  }
  const dx = livingAlly.position.x - active.position.x;
  const dz = livingAlly.position.z - active.position.z;
  const len = Math.hypot(dx, dz);
  if (len < 1e-4) {
    return { x: 1.2, y: 0, z: 0 };
  }
  // Push crosswind perpendicular to the enemy->ally shot line
  const sign = (state.turnNumber + bot.seatIndex) % 2 === 0 ? 1 : -1;
  return {
    x: Number(((-dz / len) * 1.25 * sign).toFixed(4)),
    y: 0,
    z: Number(((dx / len) * 1.25 * sign).toFixed(4)),
  };
}
