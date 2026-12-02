import type { Vec3 } from "./types.js";

/** Clamp a numeric value inclusively between min and max. */
export function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) {
    return min;
  }
  return value < min ? min : value > max ? max : value;
}

/** Clamp a numeric value inclusively to [0, 1]. */
export function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value === value ? value : 0;
}

/** Linearly interpolate between a and b by t. */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Hermite smoothstep interpolation across [edge0, edge1]. */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) {
    return x < edge0 ? 0 : 1;
  }
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Squared Euclidean distance between two 3D points. */
export function vec3DistanceSq(a: Readonly<Vec3>, b: Readonly<Vec3>): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

/** Euclidean distance between two 3D points. */
export function vec3Distance(a: Readonly<Vec3>, b: Readonly<Vec3>): number {
  return Math.sqrt(vec3DistanceSq(a, b));
}

/** Normalize a 3D vector with an explicit fallback vector when magnitude is near zero. */
export function normalizeVec3OrFallback(
  v: Readonly<Vec3>,
  fallback: Readonly<Vec3> = { x: 0, y: 0, z: 1 },
): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(len) || len < 1e-5) {
    return { x: fallback.x, y: fallback.y, z: fallback.z };
  }
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

/** Shortest 2D XZ-plane distance from point p to horizontal segment [a, b]. */
export function distToHorizontalSegment(
  p: Readonly<Vec3>,
  a: Readonly<Vec3>,
  b: Readonly<Vec3>,
): number {
  const abx = b.x - a.x;
  const abz = b.z - a.z;
  const lenSq = abx * abx + abz * abz;
  if (lenSq <= 1e-10) {
    return Math.hypot(p.x - a.x, p.z - a.z);
  }
  const t = clamp01(((p.x - a.x) * abx + (p.z - a.z) * abz) / lenSq);
  return Math.hypot(p.x - (a.x + abx * t), p.z - (a.z + abz * t));
}

/** Shortest 3D Euclidean distance from point p to segment [a, b]. */
export function distToSegment3D(
  p: Readonly<Vec3>,
  a: Readonly<Vec3>,
  b: Readonly<Vec3>,
): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const lenSq = abx * abx + aby * aby + abz * abz;
  if (lenSq <= 1e-10) {
    return vec3Distance(p, a);
  }
  const t = clamp01(
    ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / lenSq,
  );
  return Math.hypot(
    p.x - (a.x + abx * t),
    p.y - (a.y + aby * t),
    p.z - (a.z + abz * t),
  );
}
