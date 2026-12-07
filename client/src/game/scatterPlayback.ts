import {
  SCATTER_BOMB_SPLIT_BASE_SEC,
  type ImpactEvent,
  type Vec3,
} from "@critter/shared";
import type { ScatterBombletPose } from "../scene/vfx.js";

export interface ScatterPlaybackState {
  splitSec: number;
  splitOrigin: Vec3;
  splitTriggered: boolean;
  bounceSec: number | null;
  bouncePos: Vec3 | null;
  bounceTriggered: boolean;
}

export interface ScheduledSubImpactLike {
  isSubSpore?: boolean;
  triggered: boolean;
  time: number;
  position: Vec3;
}

/** Derive canister bounce & split timing for Scatter Bomb (`spore_burst`) playback. */
export function buildScatterPlaybackState(
  path: readonly Vec3[],
  impacts: readonly ImpactEvent[],
): ScatterPlaybackState | undefined {
  const subImpacts = impacts.filter((imp) => imp.isSubSpore);
  const firstSub = subImpacts[0];
  if (!firstSub) {
    return undefined;
  }

  const minSubTime = Math.min(...subImpacts.map((imp) => imp.time));
  const rawSplitSec = Math.max(0.08, minSubTime - SCATTER_BOMB_SPLIT_BASE_SEC);
  const splitSec =
    minSubTime > 0.12
      ? Math.min(rawSplitSec, minSubTime - 0.04)
      : Math.max(0.01, minSubTime * 0.5);
  const lastPathPt = path[path.length - 1];
  const splitOrigin: Vec3 = lastPathPt
    ? { ...lastPathPt }
    : { ...firstSub.position };

  let bounceSec: number | null = null;
  let bouncePos: Vec3 | null = null;
  if (path.length >= 4) {
    for (let k = 1; k <= path.length - 2; k++) {
      const pPrev = path[k - 1];
      const pCurr = path[k];
      const pNext = path[k + 1];
      if (!pPrev || !pCurr || !pNext) {
        continue;
      }
      const dyPrev = pCurr.y - pPrev.y;
      const dyNext = pNext.y - pCurr.y;
      const dx0 = pCurr.x - pPrev.x;
      const dz0 = pCurr.z - pPrev.z;
      const dx1 = pNext.x - pCurr.x;
      const dz1 = pNext.z - pCurr.z;
      const len0 = Math.hypot(dx0, dyPrev, dz0);
      const len1 = Math.hypot(dx1, dyNext, dz1);
      const dot =
        len0 > 1e-5 && len1 > 1e-5
          ? (dx0 * dx1 + dyPrev * dyNext + dz0 * dz1) / (len0 * len1)
          : 1;
      if ((dyPrev < -0.02 && dyNext > 0.02) || dot < 0.55) {
        bounceSec = splitSec * (k / (path.length - 1));
        bouncePos = { ...pCurr };
        break;
      }
    }
  }

  return {
    splitSec,
    splitOrigin,
    splitTriggered: false,
    bounceSec,
    bouncePos,
    bounceTriggered: false,
  };
}

/** Compute parabolic mini-bomblet poses fanned out from `splitOrigin` to each active sub-impact. */
export function computeScatterBombletPoses(
  scatterState: Pick<ScatterPlaybackState, "splitSec" | "splitOrigin">,
  impacts: readonly ScheduledSubImpactLike[],
  elapsedSec: number,
): (ScatterBombletPose | null)[] {
  const subImpacts = impacts.filter((imp) => imp.isSubSpore);
  const { splitSec, splitOrigin } = scatterState;
  return subImpacts.map((imp, i) => {
    if (imp.triggered || elapsedSec >= imp.time) {
      return null;
    }
    const u = Math.max(
      0,
      Math.min(1, (elapsedSec - splitSec) / Math.max(0.05, imp.time - splitSec)),
    );
    const arcH = 2.6 + (i % 2) * 0.45;
    return {
      position: {
        x: splitOrigin.x + (imp.position.x - splitOrigin.x) * u,
        y:
          splitOrigin.y +
          (imp.position.y - splitOrigin.y) * u +
          4 * arcH * u * (1 - u),
        z: splitOrigin.z + (imp.position.z - splitOrigin.z) * u,
      },
      spinPhase: elapsedSec * (9 + i * 1.4),
    };
  });
}
