import { vec3Distance } from "./math.js";
import type { CarveOp } from "./types.js";

const CONTAINMENT_EPSILON = 0.02;

/**
 * Returns true if `inner` is completely geometrically enclosed inside an earlier or later spherical `outer` carve,
 * meaning `inner` cannot contribute any distinct isosurface geometry beyond `outer`.
 */
export function isCarveSubsumedBySphere(
  outer: Readonly<CarveOp>,
  inner: Readonly<CarveOp>,
): boolean {
  if (outer.shape !== "sphere" || inner.radius > outer.radius) {
    return false;
  }
  const dx = Math.abs(outer.center.x - inner.center.x);
  const dy = Math.abs(outer.center.y - inner.center.y);
  const dz = Math.abs(outer.center.z - inner.center.z);
  const maxAllowedDelta = outer.radius - inner.radius;
  if (dx > maxAllowedDelta || dy > maxAllowedDelta || dz > maxAllowedDelta) {
    return false;
  }
  if (inner.shape === "sphere") {
    const dist = vec3Distance(outer.center, inner.center);
    if (dist <= 1e-6 && inner.radius <= outer.radius) {
      return true;
    }
    return dist + inner.radius <= outer.radius - CONTAINMENT_EPSILON;
  }
  if (inner.shape === "capsule") {
    const innerEnd = inner.end ?? inner.center;
    const dStart = vec3Distance(outer.center, inner.center);
    if (!inner.end && dStart <= 1e-6 && inner.radius <= outer.radius) {
      return true;
    }
    const dEnd = inner.end ? vec3Distance(outer.center, innerEnd) : dStart;
    return (
      dStart + inner.radius <= outer.radius - CONTAINMENT_EPSILON &&
      dEnd + inner.radius <= outer.radius - CONTAINMENT_EPSILON
    );
  }
  return false;
}

/**
 * Losslessly compacts an ordered carveLog by dropping carves completely engulfed by
 * any earlier or later spherical crater (keeping the first copy on exact equality).
 */
export function compactCarveLog(carveLog: readonly CarveOp[]): CarveOp[] {
  if (carveLog.length <= 1) {
    return carveLog.slice();
  }
  let maxSphereRadius = -1;
  let sphereCount = 0;
  for (let i = 0; i < carveLog.length; i++) {
    const op = carveLog[i];
    if (op && op.shape === "sphere") {
      sphereCount += 1;
      if (op.radius > maxSphereRadius) {
        maxSphereRadius = op.radius;
      }
    }
  }
  if (sphereCount === 0) {
    return carveLog.slice();
  }

  const kept: CarveOp[] = [];
  for (let i = 0; i < carveLog.length; i++) {
    const candidate = carveLog[i];
    if (!candidate) {
      continue;
    }
    if (candidate.radius > maxSphereRadius) {
      kept.push(candidate);
      continue;
    }
    let engulfed = false;
    for (let j = 0; j < carveLog.length; j++) {
      if (j === i) continue;
      const other = carveLog[j];
      if (!other || other.shape !== "sphere" || !isCarveSubsumedBySphere(other, candidate)) {
        continue;
      }
      // On mutual equality (identical spheres), drop only the later copy (j < i keeps first)
      if (j > i && isCarveSubsumedBySphere(candidate, other)) {
        continue;
      }
      engulfed = true;
      break;
    }
    if (!engulfed) {
      kept.push(candidate);
    }
  }
  return kept;
}
