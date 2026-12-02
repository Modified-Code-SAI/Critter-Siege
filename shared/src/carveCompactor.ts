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
  if (outer.shape !== "sphere" || inner.radius >= outer.radius) {
    return false;
  }
  if (inner.shape === "sphere") {
    return (
      vec3Distance(outer.center, inner.center) + inner.radius <=
      outer.radius - CONTAINMENT_EPSILON
    );
  }
  if (inner.shape === "capsule" && inner.end) {
    return (
      vec3Distance(outer.center, inner.center) + inner.radius <=
        outer.radius - CONTAINMENT_EPSILON &&
      vec3Distance(outer.center, inner.end) + inner.radius <=
        outer.radius - CONTAINMENT_EPSILON
    );
  }
  return false;
}

/**
 * Losslessly compacts an ordered carveLog by dropping earlier carves that were subsequently
 * completely engulfed by a larger spherical crater at the same coordinates.
 */
export function compactCarveLog(carveLog: readonly CarveOp[]): CarveOp[] {
  if (carveLog.length <= 1) {
    return carveLog.slice();
  }
  const kept: CarveOp[] = [];
  for (let i = 0; i < carveLog.length; i++) {
    const candidate = carveLog[i];
    if (!candidate) {
      continue;
    }
    let engulfed = false;
    for (let j = i + 1; j < carveLog.length; j++) {
      const later = carveLog[j];
      if (later && isCarveSubsumedBySphere(later, candidate)) {
        engulfed = true;
        break;
      }
    }
    if (!engulfed) {
      kept.push(candidate);
    }
  }
  return kept;
}
