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

/** Returns true when all three components of a Vec3 are finite numbers. */
export function isFiniteVec3(v: Readonly<Vec3>): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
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

/** Zero-allocation shortest 2D XZ-plane distance from point (px, pz) to segment [(ax, az), (bx, bz)]. */
export function distToHorizontalSegmentScalars(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq <= 1e-10) {
    const dx = px - ax;
    const dz = pz - az;
    return Math.sqrt(dx * dx + dz * dz);
  }
  const t = clamp01(((px - ax) * abx + (pz - az) * abz) / lenSq);
  const dx = px - (ax + abx * t);
  const dz = pz - (az + abz * t);
  return Math.sqrt(dx * dx + dz * dz);
}

/** Shortest 2D XZ-plane distance from point p to horizontal segment [a, b]. */
export function distToHorizontalSegment(
  p: Readonly<Vec3>,
  a: Readonly<Vec3>,
  b: Readonly<Vec3>,
): number {
  return distToHorizontalSegmentScalars(p.x, p.z, a.x, a.z, b.x, b.z);
}

/** Zero-allocation shortest 3D Euclidean distance from point (px, py, pz) to segment [(ax, ay, az), (bx, by, bz)]. */
export function distToSegment3DScalars(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const lenSq = abx * abx + aby * aby + abz * abz;
  if (lenSq <= 1e-10) {
    const dx = px - ax;
    const dy = py - ay;
    const dz = pz - az;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
  const t = clamp01(
    ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / lenSq,
  );
  const dx = px - (ax + abx * t);
  const dy = py - (ay + aby * t);
  const dz = pz - (az + abz * t);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Shortest 3D Euclidean distance from point p to segment [a, b]. */
export function distToSegment3D(
  p: Readonly<Vec3>,
  a: Readonly<Vec3>,
  b: Readonly<Vec3>,
): number {
  return distToSegment3DScalars(p.x, p.y, p.z, a.x, a.y, a.z, b.x, b.y, b.z);
}

/** Convert horizontal yaw and vertical pitch (radians) into a unit 3D aim direction vector. */
export function directionFromYawPitch(yaw: number, pitch: number): Vec3 {
  const cosP = Math.cos(pitch);
  return {
    x: Math.sin(yaw) * cosP,
    y: Math.sin(pitch),
    z: Math.cos(yaw) * cosP,
  };
}
