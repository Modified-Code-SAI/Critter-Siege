import {
  directionFromYawPitch,
  getArcPresetPitch,
  isEnemyCritter,
  isUtilityGadget,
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
 * Compute clean aim angles when toggling Flat Direct <-> High Lob arc mode:
 * preserves current horizontal facing (`yaw`) and applies the gadget's crisp Flat/Lob elevation pitch.
 */
export function computeArcModeToggleAim(
  currentYaw: number,
  selectedGadget: GadgetId,
  nextMode: BallisticArcMode,
): { yaw: number; pitch: number } {
  return {
    yaw: currentYaw,
    pitch: getArcPresetPitch(nextMode, selectedGadget),
  };
}

/** Compute initial facing yaw toward the nearest living enemy (or Ironback Boss / island center) at turn start. */
export function computeInitialTurnYaw(
  world: SdfWorld,
  state: MatchState,
  localCritter: CritterState,
): number {
  let bestTargetPos: Vec3 | null = null;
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
      bestTargetPos = c.position;
    }
  }
  if (state.boss && state.boss.alive && localCritter.team !== "B") {
    const bossDist = Math.hypot(
      state.boss.position.x - localCritter.position.x,
      state.boss.position.z - localCritter.position.z,
    );
    if (bossDist < bestDist) {
      bestDist = bossDist;
      bestTargetPos = state.boss.position;
    }
  }
  if (bestTargetPos) {
    return Math.atan2(
      bestTargetPos.x - localCritter.position.x,
      bestTargetPos.z - localCritter.position.z,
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
      const isGoldenCache = pod.kind === "coin_cache";
      bestPod = {
        bearingRad: res.bearingRad,
        distanceM: res.distanceM,
        label: isGoldenCache ? "CACHE" : "POD",
        ...(isGoldenCache ? { color: "#fde047" } : {}),
      };
    }
  }

  return { rival: bestRival, evoPod: bestPod };
}
