import { solveBallisticAim as solveSharedBallisticAim } from "./ballisticSolver.js";
import {
  DEFAULT_STARTING_COINS,
  GADGET_CATALOG,
  MAX_LOADOUT_SLOTS,
  MUTATION_CATALOG,
  computeApexSynergy,
  computeCritterStats,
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
  GALE_SCATTER_REACH,
  GRAND_CARVE_MULTIPLIER,
  GRAVITY,
  computeLaunchSpeed,
  computePreviewBlastRadius,
  getGravityScale,
  safeNormalizeVec3,
  settleCritterPosition,
  simulateAimLandingPoint,
} from "./physics.js";
import type { SdfWorld } from "./sdf.js";
import type {
  BotDifficulty,
  CritterState,
  GadgetId,
  HardpointSlot,
  HazardState,
  MatchState,
  MutationId,
  SpeciesId,
  Vec3,
} from "./types.js";

/** Tactical move, pre-shot utility, and firing plan computed for an AI bot critter's turn. */
export interface BotPlan {
  moveTarget: Vec3;
  preUtilities?: Array<{
    gadgetId: "mend_brew" | "prism_wall";
    direction: Vec3;
  }>;
  gadgetId: GadgetId;
  direction: Vec3;
  power: number;
  droneTarget?: Vec3;
}

const BOT_SPECIES_LOADOUTS: Readonly<Record<SpeciesId, readonly GadgetId[]>> = {
  mole: ["gale_mortar", "burrow_bore", "mend_brew"],
  norway_rat: ["gale_mortar", "spore_burst", "mend_brew"],
  badger: ["gale_mortar", "quake_club", "mend_brew", "prism_wall"],
  glider_squirrel: ["gale_mortar", "seeker_firefly", "quake_club"],
  hedgehog: ["gale_mortar", "quake_club", "gravity_mine"],
  armadillo: ["gale_mortar", "shock_magnet", "mend_brew"],
};

const BOT_SHOP_PRIORITY: readonly GadgetId[] = [
  "spore_burst",
  "burrow_bore",
  "mend_brew",
  "seeker_firefly",
  "prism_wall",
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
  mole: ["burrow_claws", "spring_paws", "aegis_crest", "twin_pod"],
  norway_rat: ["spring_paws", "glider_wings", "twin_pod", "optic_visor"],
  badger: ["bramble_shell", "anchor_talons", "aegis_crest", "burrow_claws"],
  glider_squirrel: ["glider_wings", "twin_pod", "spring_paws", "optic_visor"],
  hedgehog: ["bramble_shell", "anchor_talons", "aegis_crest", "twin_pod"],
  armadillo: ["aegis_crest", "anchor_talons", "bramble_shell", "burrow_claws"],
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
): { gadgetId: GadgetId; replaceGadgetId?: GadgetId } | null {
  const coinReserve = difficulty === "casual" ? 25 : 0;
  const priorityOrder: readonly GadgetId[] =
    difficulty === "veteran" || difficulty === "grandmaster"
      ? critter.hp <= critter.maxHp * 0.72
        ? [
            "mend_brew",
            "prism_wall",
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
            "prism_wall",
            "mend_brew",
            "shock_magnet",
            "gravity_mine",
            "quake_club",
          ]
      : BOT_SHOP_PRIORITY;

  if (critter.loadout.length < MAX_LOADOUT_SLOTS) {
    for (const candidate of priorityOrder) {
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
    },
    state.wind,
    state.prismWalls,
    bot.id,
    state.waterLevel,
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
): { entryPos: Vec3; impactDir: Vec3 } {
  const normDir = safeNormalizeVec3(direction) ?? FALLBACK_DIR;
  const speed = computeLaunchSpeed("burrow_bore", power, world.mapScale);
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
  botId: string,
  origin: Vec3,
  target: Vec3,
  perceivedWind: Vec3,
  gadgetId: GadgetId,
  preferHighArc: boolean,
): { direction: Vec3; power: number } {
  const res = solveSharedBallisticAim(world, {
    origin,
    target,
    gadgetId,
    wind: perceivedWind,
    arcMode: preferHighArc ? "lob" : "direct",
    waterLevel: state.waterLevel,
    ...(state.prismWalls ? { prismWalls: state.prismWalls } : {}),
    shooterId: botId,
    allowFallbackArcMode: true,
  });
  const dir = safeNormalizeVec3(directionFromYawPitch(res.yaw, res.pitch)) ?? FALLBACK_DIR;
  return {
    direction: dir,
    power: Number(clamp(res.power, MIN_BOT_POWER, MAX_BOT_POWER).toFixed(4)),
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

/**
 * Walk incrementally from `start` toward `(goalX, goalZ)` while verifying every
 * intermediate foothold stays on safe walkable terrain above `waterLevel` and clear of mines/thorns.
 */
function findSafeWalkStep(
  world: SdfWorld,
  start: Vec3,
  goalX: number,
  goalZ: number,
  maxStepDist: number,
  waterLevel: number,
  hazards: readonly HazardState[],
): Vec3 {
  const baseDx = goalX - start.x;
  const baseDz = goalZ - start.z;
  const baseDist = Math.hypot(baseDx, baseDz);
  if (baseDist < 0.25) {
    return { ...start };
  }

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
      const sy = world.getSurfaceY(nx, nz);
      if (sy === null || sy <= waterLevel + 1.0) {
        break;
      }
      if (Math.abs(sy - curY) > 1.8) {
        break;
      }
      const normal = world.sampleNormal(nx, sy, nz);
      if (normal.y < 0.56) {
        break;
      }
      if (isNearDangerousHazard(nx, sy, nz, hazards)) {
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
  const isGrand = world.mapScale === "grand";
  const staminaFrac = clamp(bot.moveStamina / 100, 0, 1);
  const maxTurnDist =
    bot.maxMoveDistance > 0 ? bot.maxMoveDistance : isGrand ? 20.0 : 14.0;
  const remainingStaminaDist = staminaFrac * maxTurnDist;
  if (remainingStaminaDist < 0.5) {
    return { ...bot.position };
  }
  const walkReach = Math.min(isGrand ? 10.5 : 6.5, remainingStaminaDist);

  // 1. Opportunistically grab nearby uncollected Evo Pods safely above water
  let bestPodPos: Vec3 | null = null;
  let bestPodDist = Math.min(isGrand ? 20.0 : 12.0, remainingStaminaDist + 2.0);
  for (const pod of state.evoPods) {
    if (pod.collected || pod.position.y <= state.waterLevel + 1.0) {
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

  // 2. Climb to high elevation (y > waterLevel + 5m) during Warning Tide, Sudden Death Flood, or low shoreline
  const suddenDeathWarnTurn = Math.max(1, state.critters.length) * 8;
  const roundDuration =
    state.roundDurationSec > 0 ? state.roundDurationSec : 120;
  const warningTideActive =
    state.round >= state.maxRounds &&
    state.roundTimeRemainingSec <= Math.min(60, roundDuration * 0.5);
  const floodUrgent = warningTideActive || state.turnNumber >= suddenDeathWarnTurn;

  if (
    (floodUrgent && bot.position.y <= state.waterLevel + 5.0) ||
    bot.position.y < state.waterLevel + 2.2
  ) {
    let bestHighPos: Vec3 = { ...bot.position };
    const inwardCandidate = findSafeWalkStep(
      world,
      bot.position,
      world.centerX,
      world.centerZ,
      walkReach,
      state.waterLevel,
      hazards,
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
    const engageRange = isGrand ? 56.0 : 26.0;
    if (obstructed || state.turnNumber <= 3 || enemyDist > engageRange) {
      // Advance toward flanking passes / mid-island bridges
      const goalX = primaryEnemy.position.x * 0.52 + world.centerX * 0.48;
      const goalZ = primaryEnemy.position.z * 0.52 + world.centerZ * 0.48;
      return findSafeWalkStep(
        world,
        bot.position,
        goalX,
        goalZ,
        walkReach,
        state.waterLevel,
        hazards,
      );
    }
  }

  return { ...bot.position };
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
    if (!h.active || h.type !== "blast_barrel") continue;
    const distFromBot = Math.hypot(
      h.position.x - origin.x,
      h.position.y - origin.y,
      h.position.z - origin.z,
    );
    if (distFromBot < 5.5 || distFromBot > maxBarrelRange) continue;

    // Require direct line-of-sight to the barrel seam so the bot can actually detonate it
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

    const nearEnemy = enemies.some(
      (e) =>
        Math.hypot(
          e.position.x - h.position.x,
          e.position.y - h.position.y,
          e.position.z - h.position.z,
        ) <= 6.5,
    );
    const corridorDist = distToHorizontalSegmentScalars(
      h.position.x,
      h.position.z,
      origin.x,
      origin.z,
      targetPos.x,
      targetPos.z,
    );
    const liesBetween =
      distFromBot < targetDist + 6.0 && corridorDist <= corridorWidth;

    if (!nearEnemy && !liesBetween) continue;

    const score = (nearEnemy ? 0 : 12) + corridorDist + distFromBot * 0.15;
    if (score < bestScore) {
      bestScore = score;
      bestBarrelPos = barrelAim;
    }
  }

  return bestBarrelPos;
}

function isTargetNearDropoff(
  world: SdfWorld,
  targetPos: Vec3,
  waterLevel: number,
): boolean {
  if (targetPos.y <= waterLevel + 4.5) {
    return true;
  }
  const probes: ReadonlyArray<readonly [number, number]> = [
    [3.5, 0],
    [-3.5, 0],
    [0, 3.5],
    [0, -3.5],
    [2.5, 2.5],
    [-2.5, 2.5],
    [2.5, -2.5],
    [-2.5, -2.5],
  ];
  for (const [dx, dz] of probes) {
    const sy = world.getSurfaceY(targetPos.x + dx, targetPos.z + dz);
    if (sy === null || sy <= targetPos.y - 3.0) {
      return true;
    }
  }
  return false;
}

/**
 * Plan a deterministic tactical turn for an AI bot critter across both 60m Duel
 * and 144m Grand islands: picks nearest/weakest enemy (never own teammate in 2v2),
 * advances safely toward passes/geysers while avoiding Spark Mines & thorns, queues
 * tactical Mend Brew heals and Prism Wall cover, and leverages all 10 loadout gadgets.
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
    return {
      moveTarget: { ...bot.position },
      gadgetId: "gale_mortar",
      direction: FALLBACK_DIR,
      power: 0.55,
    };
  }

  const activeBarrels =
    difficulty === "grandmaster"
      ? (state.hazards ?? []).filter((h) => h.active && h.type === "blast_barrel")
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
        tacticalBonus -= 3.5;
      }
    } else if (difficulty === "grandmaster") {
      distWeight = 0.65;
      hpWeight = 15.0;
      lethalBonus = enemy.hp <= 85 ? -20.0 : enemy.hp <= 120 ? -9.0 : 0;
      if (isTargetNearDropoff(world, enemy.position, state.waterLevel)) {
        tacticalBonus -= 8.5;
      }
      const nearBarrel = activeBarrels.some(
        (b) =>
          Math.hypot(
            b.position.x - enemy.position.x,
            b.position.y - enemy.position.y,
            b.position.z - enemy.position.z,
          ) <= 6.5,
      );
      if (nearBarrel) {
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

  const obstructed = !world.hasDirectLineOfSight(
    moveTarget,
    target.position,
    1.1,
  );

  // Queue non-turn-ending defensive pre-utilities when owned with charges (skipped on casual)
  const preUtilities: Array<{
    gadgetId: "mend_brew" | "prism_wall";
    direction: Vec3;
  }> = [];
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
    const hasActiveNearbyWall = (state.prismWalls ?? []).some(
      (w) =>
        w.active &&
        w.ownerId === bot.id &&
        Math.hypot(
          w.position.x - moveTarget.x,
          w.position.y - moveTarget.y,
          w.position.z - moveTarget.z,
        ) <= 8.0,
    );
    const wallThresholdRatio =
      difficulty === "grandmaster"
        ? 0.95
        : difficulty === "veteran"
          ? 0.92
          : 0.8;
    const wantsPrismWall =
      difficulty === "grandmaster"
        ? !obstructed || bot.hp <= bot.maxHp * 0.88
        : !obstructed && bot.hp <= bot.maxHp * wallThresholdRatio;
    if (
      bot.loadout.includes("prism_wall") &&
      (bot.gadgetCharges.prism_wall ?? 0) > 0 &&
      !hasActiveNearbyWall &&
      wantsPrismWall
    ) {
      const dirTowardTarget = safeNormalizeVec3({
        x: target.position.x - moveTarget.x,
        y: 0,
        z: target.position.z - moveTarget.z,
      }) ?? { x: 0, y: 0, z: 1 };
      preUtilities.push({
        gadgetId: "prism_wall",
        direction: dirTowardTarget,
      });
    }
  }
  const withPreUtilities =
    preUtilities.length > 0 ? { preUtilities } : {};

  // Point-blank Gale Scatter wind shotgun cone blast (<= 2.6m)
  if (dist <= 2.6 && hasCharge("quake_club")) {
    const meleeDir =
      safeNormalizeVec3({
        x: targetAimPos.x - origin.x,
        y: Math.max(0.15, targetAimPos.y - origin.y + 0.2),
        z: targetAimPos.z - origin.z,
      }) ?? FALLBACK_DIR;
    return {
      moveTarget,
      ...withPreUtilities,
      gadgetId: "quake_club",
      direction: meleeDir,
      power: 0.85,
    };
  }

  const isGrand = world.mapScale === "grand";
  const hasVisor = bot.equipped.crest === "optic_visor";
  const botStats = computeCritterStats(bot.species, bot.equipped);
  const botCarveMult = botStats.carveMultiplier;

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

  const aimDispersion = computeBotAimDispersion(
    state.turnNumber,
    bot.seatIndex,
    state.round,
    dist,
    hasVisor,
    isGrand,
    difficulty,
  );

  // 0. Prioritize active Final-Minute Overdrive super-weapon when charged & outside self/ally blast radius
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
    if (dist >= minOverdriveDist) {
      let solved = applyBotAimDispersion(
        solveBotBallisticShot(
          world,
          state,
          bot.id,
          origin,
          targetAimPos,
          perceivedWind,
          overdriveId,
          obstructed,
        ),
        aimDispersion,
      );
      let safeToFire = isShotSafeForBot(
        world,
        state,
        bot,
        botCarveMult,
        moveTarget,
        origin,
        overdriveId,
        solved.direction,
        solved.power,
      );
      if (!safeToFire && !obstructed) {
        const highSolved = applyBotAimDispersion(
          solveBotBallisticShot(
            world,
            state,
            bot.id,
            origin,
            targetAimPos,
            perceivedWind,
            overdriveId,
            true,
          ),
          aimDispersion,
        );
        if (
          isShotSafeForBot(
            world,
            state,
            bot,
            botCarveMult,
            moveTarget,
            origin,
            overdriveId,
            highSolved.direction,
            highSolved.power,
          )
        ) {
          solved = highSolved;
          safeToFire = true;
        }
      }
      if (safeToFire) {
        return {
          moveTarget,
          ...withPreUtilities,
          gadgetId: overdriveId,
          direction: solved.direction,
          power: solved.power,
        };
      }
    }
  }

  // 0b. Unobstructed short-to-mid range Gale Scatter cone blast (up to 5.4m reach when no Overdrive super-weapon is active)
  if (
    !obstructed &&
    dist <= GALE_SCATTER_REACH * 0.9 &&
    bot.loadout.includes("quake_club") &&
    hasCharge("quake_club")
  ) {
    const scatterDir =
      safeNormalizeVec3({
        x: targetAimPos.x - origin.x,
        y: Math.max(0.15, targetAimPos.y - origin.y + 0.2),
        z: targetAimPos.z - origin.z,
      }) ?? FALLBACK_DIR;
    return {
      moveTarget,
      ...withPreUtilities,
      gadgetId: "quake_club",
      direction: scatterDir,
      power: 0.85,
    };
  }

  // 1. If obstructed (or Grandmaster spotting an enemy-adjacent Blast Barrel), detonate a Blast Barrel!
  if (obstructed || difficulty === "grandmaster") {
    const barrelTarget = findTacticalBarrelTarget(
      world,
      state.hazards ?? [],
      origin,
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
    if (barrelTarget && (obstructed || barrelHasEnemyChain)) {
      const barrelDist = Math.hypot(
        barrelTarget.x - origin.x,
        barrelTarget.y - origin.y,
        barrelTarget.z - origin.z,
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
          bot.id,
          origin,
          barrelTarget,
          perceivedWind,
          "gale_mortar",
          false,
        ),
        barrelDispersion,
      );
      if (
        isShotSafeForBot(
          world,
          state,
          bot,
          botCarveMult,
          moveTarget,
          origin,
          "gale_mortar",
          solvedBarrel.direction,
          solvedBarrel.power,
        )
      ) {
        return {
          moveTarget,
          ...withPreUtilities,
          gadgetId: "gale_mortar",
          direction: solvedBarrel.direction,
          power: solvedBarrel.power,
        };
      }
    }
  }

  // 2. Drill straight through blocking cliffs with Burrow Bore when rock thickness is within drill range
  const boreRange = isGrand ? 72.0 : 34.0;
  if (obstructed && hasCharge("burrow_bore") && dist <= boreRange) {
    const solved = applyBotAimDispersion(
      solveBotBallisticShot(
        world,
        state,
        bot.id,
        origin,
        targetAimPos,
        perceivedWind,
        "burrow_bore",
        false,
      ),
      aimDispersion,
    );
    if (
      isShotSafeForBot(
        world,
        state,
        bot,
        botCarveMult,
        moveTarget,
        origin,
        "burrow_bore",
        solved.direction,
        solved.power,
      ) &&
      canBurrowBoreDrillThrough(
        world,
        state,
        origin,
        targetAimPos,
        solved.direction,
        solved.power,
        botCarveMult,
      )
    ) {
      return {
        moveTarget,
        ...withPreUtilities,
        gadgetId: "burrow_bore",
        direction: solved.direction,
        power: solved.power,
      };
    }
  }

  // 3. Vault over tall dividing walls & central spires with Seeker Firefly
  if (obstructed && hasCharge("seeker_firefly")) {
    const fireflyDir =
      safeNormalizeVec3({
        x: targetAimPos.x - origin.x,
        y: Math.max(0.75, targetAimPos.y - origin.y + (isGrand ? 12.0 : 7.0)),
        z: targetAimPos.z - origin.z,
      }) ?? FALLBACK_DIR;
    if (
      isShotSafeForBot(
        world,
        state,
        bot,
        botCarveMult,
        moveTarget,
        origin,
        "seeker_firefly",
        fireflyDir,
        0.78,
        targetAimPos,
      )
    ) {
      return {
        moveTarget,
        ...withPreUtilities,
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
      !obstructed &&
      dist <= (isGrand ? 62 : 30)
    ) {
      const solved = applyBotAimDispersion(
        solveBotBallisticShot(
          world,
          state,
          bot.id,
          origin,
          targetAimPos,
          perceivedWind,
          "shock_magnet",
          false,
        ),
        aimDispersion,
      );
      if (
        isShotSafeForBot(
          world,
          state,
          bot,
          botCarveMult,
          moveTarget,
          origin,
          "shock_magnet",
          solved.direction,
          solved.power,
        )
      ) {
        return {
          moveTarget,
          ...withPreUtilities,
          gadgetId: "shock_magnet",
          direction: solved.direction,
          power: solved.power,
        };
      }
    }
    if (
      bot.loadout.includes("gravity_mine") &&
      hasCharge("gravity_mine") &&
      dist >= 8 &&
      dist <= (isGrand ? 66 : 32)
    ) {
      const solved = applyBotAimDispersion(
        solveBotBallisticShot(
          world,
          state,
          bot.id,
          origin,
          targetAimPos,
          perceivedWind,
          "gravity_mine",
          obstructed,
        ),
        aimDispersion,
      );
      if (
        isShotSafeForBot(
          world,
          state,
          bot,
          botCarveMult,
          moveTarget,
          origin,
          "gravity_mine",
          solved.direction,
          solved.power,
        )
      ) {
        return {
          moveTarget,
          ...withPreUtilities,
          gadgetId: "gravity_mine",
          direction: solved.direction,
          power: solved.power,
        };
      }
    }
  }

  // 5. Fire wall-clearing high mortar arc (or Spore Burst cluster) over dividing barriers
  const gadgetId: GadgetId =
    dist >= 10.0 && hasCharge("spore_burst") ? "spore_burst" : "gale_mortar";

  let solved = applyBotAimDispersion(
    solveBotBallisticShot(
      world,
      state,
      bot.id,
      origin,
      targetAimPos,
      perceivedWind,
      gadgetId,
      obstructed,
    ),
    aimDispersion,
  );

  // Verify the planned mortar/cluster shell does not self-blast or hit a 2v2 ally
  if (
    !isShotSafeForBot(
      world,
      state,
      bot,
      botCarveMult,
      moveTarget,
      origin,
      gadgetId,
      solved.direction,
      solved.power,
    )
  ) {
    const highLob = applyBotAimDispersion(
      solveBotBallisticShot(
        world,
        state,
        bot.id,
        origin,
        targetAimPos,
        perceivedWind,
        gadgetId,
        true,
      ),
      aimDispersion,
    );
    if (
      isShotSafeForBot(
        world,
        state,
        bot,
        botCarveMult,
        moveTarget,
        origin,
        gadgetId,
        highLob.direction,
        highLob.power,
      )
    ) {
      solved = highLob;
    } else {
      const safeFallback = buildSafeBotFallbackFire(solved.direction);
      return {
        moveTarget,
        ...withPreUtilities,
        gadgetId: safeFallback.gadgetId,
        direction: safeFallback.direction,
        power: safeFallback.power,
      };
    }
  }

  return {
    moveTarget,
    ...withPreUtilities,
    gadgetId,
    direction: solved.direction,
    power: solved.power,
  };
}
