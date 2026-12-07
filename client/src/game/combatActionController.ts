import {
  directionFromYawPitch,
  getArcPresetPitch,
  isEnemyCritter,
  isUtilityGadget,
  solveBallisticAim,
  type BallisticArcMode,
  type CritterState,
  type GadgetId,
  type MatchState,
  type SdfWorld,
  type Vec3,
} from "@critter/shared";
import type { HudCompassState } from "../ui/hud.js";

const UTILITY_FALLBACK_ORDER: readonly GadgetId[] = [
  "vine_grapple",
  "prism_wall",
  "mend_brew",
];

export { directionFromYawPitch as computeAimDirection };

/**
 * Pick the active utility gadget for `[G]` / utility trigger: uses selected gadget if it is a
 * utility, otherwise picks the first equipped, charged, immediately usable utility.
 */
export function resolveUtilityGadget(
  localCritter: CritterState,
  selectedGadget: GadgetId,
): GadgetId | null {
  if (isUtilityGadget(selectedGadget)) {
    return selectedGadget;
  }

  for (const candidate of UTILITY_FALLBACK_ORDER) {
    if (!localCritter.loadout.includes(candidate)) {
      continue;
    }
    const ch = localCritter.gadgetCharges[candidate];
    if (ch !== null && ch <= 0) {
      continue;
    }
    if (candidate === "vine_grapple" && localCritter.grappleUsedThisTurn) {
      continue;
    }
    if (candidate === "mend_brew" && localCritter.hp >= localCritter.maxHp) {
      continue;
    }
    return candidate;
  }

  // Second pass: if an equipped+charged utility exists but is blocked (full HP / already grappled),
  // return it so the caller can display its specific reason toast.
  for (const candidate of UTILITY_FALLBACK_ORDER) {
    if (!localCritter.loadout.includes(candidate)) {
      continue;
    }
    const ch = localCritter.gadgetCharges[candidate];
    if (ch === null || ch > 0) {
      return candidate;
    }
  }
  return null;
}

/**
 * Solve calm-air (zero-wind!) aim parameters when toggling Direct <-> High Lob so switching arcs
 * preserves the calm-air anchor point without leaking wind compensation or jumping upwind.
 */
export function solveCalmAirArcToggle(params: {
  world: SdfWorld;
  state: MatchState;
  localId: string;
  origin: Vec3;
  currentYaw: number;
  currentLanding: Vec3 | null;
  selectedGadget: GadgetId;
  nextMode: BallisticArcMode;
}): { yaw: number; pitch: number; power: number | null } {
  const {
    world,
    state,
    localId,
    origin,
    currentYaw,
    currentLanding,
    selectedGadget,
    nextMode,
  } = params;
  const withinIsland =
    currentLanding !== null &&
    currentLanding.x > 1 &&
    currentLanding.x < world.worldWidth - 1 &&
    currentLanding.z > 1 &&
    currentLanding.z < world.worldDepth - 1;

  if (withinIsland && currentLanding && selectedGadget !== "seeker_firefly") {
    const sol = solveBallisticAim(world, {
      origin,
      target: currentLanding,
      gadgetId: selectedGadget,
      // Calm-air solve (zero wind!) preserves the calm-air anchor and prevents a C-key wind cheat
      wind: { x: 0, y: 0, z: 0 },
      arcMode: nextMode,
      waterLevel: state.waterLevel,
      prismWalls: state.prismWalls,
      shooterId: localId,
    });
    if (sol.errorMeters <= 3.5) {
      return { yaw: sol.yaw, pitch: sol.pitch, power: sol.power };
    }
  }

  return {
    yaw: currentYaw,
    pitch: getArcPresetPitch(nextMode, selectedGadget),
    power: null,
  };
}

/** Compute initial facing yaw toward the nearest living enemy (or island center) at turn start. */
export function computeInitialTurnYaw(
  world: SdfWorld,
  state: MatchState,
  localCritter: CritterState,
): number {
  let bestEnemy: CritterState | null = null;
  let bestDist = Infinity;
  for (const c of state.critters) {
    if (!c.alive || !isEnemyCritter(localCritter, c, state.mode)) {
      continue;
    }
    const d = Math.hypot(
      c.position.x - localCritter.position.x,
      c.position.z - localCritter.position.z,
    );
    if (d < bestDist) {
      bestDist = d;
      bestEnemy = c;
    }
  }
  if (bestEnemy) {
    return Math.atan2(
      bestEnemy.position.x - localCritter.position.x,
      bestEnemy.position.z - localCritter.position.z,
    );
  }
  return Math.atan2(
    world.centerX - localCritter.position.x,
    world.centerZ - localCritter.position.z,
  );
}

/** Find the ID of the nearest living enemy critter relative to `origin`. */
export function findNearestEnemyId(
  state: MatchState,
  localCritter: CritterState | null,
  origin: Vec3,
  getLivePos: (c: CritterState) => Vec3,
): string | null {
  let nearestId: string | null = null;
  let bestDistSq = Infinity;
  for (const c of state.critters) {
    if (!c.alive) continue;
    if (localCritter && !isEnemyCritter(localCritter, c, state.mode)) {
      continue;
    }
    const pos = getLivePos(c);
    const dx = pos.x - origin.x;
    const dz = pos.z - origin.z;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      nearestId = c.id;
    }
  }
  return nearestId;
}

/** Compute directional compass bearings for nearest living enemy and uncollected Evo Pod. */
export function computeCompassState(
  state: MatchState,
  localCritter: CritterState | null,
  origin: Vec3,
  viewerYaw: number,
): HudCompassState {
  const sinY = Math.sin(viewerYaw);
  const cosY = Math.cos(viewerYaw);

  const calcBearing = (
    target: Vec3,
  ): { bearingRad: number; distanceM: number } => {
    const dx = target.x - origin.x;
    const dz = target.z - origin.z;
    const forwardDot = dx * sinY + dz * cosY;
    const rightDot = dx * -cosY + dz * sinY;
    return {
      bearingRad: Math.atan2(rightDot, forwardDot),
      distanceM: Math.hypot(dx, dz),
    };
  };

  let bestRival: HudCompassState["rival"] = null;
  for (const c of state.critters) {
    if (!c.alive) continue;
    if (localCritter && !isEnemyCritter(localCritter, c, state.mode)) {
      continue;
    }
    const res = calcBearing(c.position);
    if (!bestRival || res.distanceM < bestRival.distanceM) {
      bestRival = {
        bearingRad: res.bearingRad,
        distanceM: res.distanceM,
        color: c.color,
        label: c.name,
      };
    }
  }

  let bestPod: HudCompassState["evoPod"] = null;
  for (const pod of state.evoPods) {
    if (pod.collected) continue;
    const res = calcBearing(pod.position);
    if (!bestPod || res.distanceM < bestPod.distanceM) {
      bestPod = {
        bearingRad: res.bearingRad,
        distanceM: res.distanceM,
      };
    }
  }

  return { rival: bestRival, evoPod: bestPod };
}
