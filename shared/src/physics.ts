import {
  GADGET_CATALOG,
  OPENING_GUARD_DAMAGE_MULT,
  OPENING_GUARD_KNOCKBACK_MULT,
  computeCritterStats,
} from "./catalog.js";
import { distToSegment3DScalars, isFiniteVec3 } from "./math.js";
import type { SdfWorld } from "./sdf.js";
import type {
  ApexId,
  CarveOp,
  CritterHitResult,
  CritterState,
  EvoPodState,
  GadgetId,
  HardpointSlot,
  ImpactEvent,
  MapScale,
  MutationId,
  PrismWallState,
  ShotSimulationResult,
  SpeciesId,
  TrickshotTag,
  Vec3,
} from "./types.js";

export type {
  CritterHitResult,
  ImpactEvent,
  PrismWallState,
  ShotSimulationResult,
};

/** World gravitational acceleration in m/s^2. */
export const GRAVITY = 18.0;

/** Maximum effective range in meters of the Gale Scatter wide-cone wind shotgun. */
export const GALE_SCATTER_REACH = 6.0;

/** Minimum normalized dot product (~31.8° half-angle / ~63.6° full spread) for Gale Scatter cone hits beyond point-blank. */
export const GALE_SCATTER_CONE_MIN_DOT = 0.85;

/** Base delay in seconds from Scatter Bomb canister split to the first fragmentation bomblet detonation. */
export const SCATTER_BOMB_SPLIT_BASE_SEC = 0.48;

/** Stagger interval in seconds between consecutive Scatter Bomb fragmentation bomblet detonations. */
export const SCATTER_BOMB_SPLIT_STAGGER_SEC = 0.035;

/** Minimum vertical drop in meters onto solid rock before fall damage applies. */
export const FALL_DAMAGE_THRESHOLD_M = 7.5;
/** Fall damage dealt per meter dropped beyond the safe threshold. */
export const FALL_DAMAGE_PER_METER = 3.5;
/** Maximum fall damage dealt from a single drop onto solid rock. */
export const FALL_DAMAGE_MAX = 25;

/** Core impact radius in meters that awards full 100% direct-hit blast damage. */
export const DIRECT_HIT_RADIUS_M = 1.25;
/** Precision damage multiplier granted when a shot is released inside the Perfect Launch sweet spot. */
export const PERFECT_LAUNCH_DAMAGE_MULT = 1.1;

const DUEL_MIN_LAUNCH_SPEED = 9.0;
const DUEL_MAX_LAUNCH_SPEED = 27.5;
const GRAND_MIN_LAUNCH_SPEED = 11.0;
const GRAND_MAX_LAUNCH_SPEED = 42.0;
/** Crater/blast scale multiplier applied on 144m Grand islands relative to 60m Duel islands. */
export const GRAND_CARVE_MULTIPLIER = 1.35;
const SIM_DT = 0.025;
const WORLD_MIN_XZ = -6.0;
const WORLD_MIN_Y = -6.0;
const CRITTER_RADIUS = 0.55;
/** Vertical offset from critter feet position to body hitbox center in meters. */
export const CRITTER_HEIGHT_CENTER = 0.5;
const MAX_KB_SPEED = 34.0;
const SIEGE_SNIPER_MIN_RANGE_M = 22.0;

/** Complete input parameters for simulating a fired artillery or melee action. */
export interface ShotParams {
  shooterId: string;
  gadgetId: GadgetId;
  origin: Vec3;
  direction: Vec3;
  power: number;
  droneTarget?: Vec3;
  perfectLaunch?: boolean;
  species: SpeciesId;
  equipped: Partial<Record<HardpointSlot, MutationId>>;
  apex: ApexId | null;
}

/** Normalize a 3D vector, returning null if zero-length or non-finite. */
export function safeNormalizeVec3(v: Vec3): Vec3 | null {
  if (!isFiniteVec3(v)) {
    return null;
  }
  const len = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(len) || len < 1e-6) {
    return null;
  }
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

/**
 * Compute fair fall damage when a critter drops more than 7.5m onto solid rock:
 * `(drop - 7.5) * 3.5` capped at 25, reduced by `fallDamageResist` (e.g. 0.5 for Spring Paws).
 */
export function computeFallDamage(
  dropMeters: number,
  fallDamageResist = 0,
): number {
  if (!Number.isFinite(dropMeters) || dropMeters <= FALL_DAMAGE_THRESHOLD_M) {
    return 0;
  }
  const clampedResist = Number.isFinite(fallDamageResist)
    ? Math.max(0, Math.min(1, fallDamageResist))
    : 0;
  const raw = Math.min(
    FALL_DAMAGE_MAX,
    (dropMeters - FALL_DAMAGE_THRESHOLD_M) * FALL_DAMAGE_PER_METER,
  );
  return Math.round(raw * (1 - clampedResist));
}

function clampPower(power: number): number {
  if (!Number.isFinite(power)) {
    return 0.5;
  }
  return Math.max(0.1, Math.min(1.0, power));
}

/** Return deterministic [minSpeed, maxSpeed] bounds in m/s for a gadget and mapScale. */
export function getLaunchSpeedBounds(
  gadgetId: GadgetId,
  mapScale: MapScale = "duel",
): { min: number; max: number } {
  const isGrand = mapScale === "grand";
  if (gadgetId === "burrow_bore") {
    return isGrand ? { min: 20.0, max: 40.0 } : { min: 15.0, max: 29.0 };
  }
  if (gadgetId === "seeker_firefly") {
    const spd = isGrand ? 32.0 : 22.0;
    return { min: spd, max: spd };
  }
  return isGrand
    ? { min: GRAND_MIN_LAUNCH_SPEED, max: GRAND_MAX_LAUNCH_SPEED }
    : { min: DUEL_MIN_LAUNCH_SPEED, max: DUEL_MAX_LAUNCH_SPEED };
}

/**
 * Compute deterministic projectile launch speed in m/s for a gadget, power [0.1..1.0], and mapScale.
 * Uses kinetic-energy / linear-range interpolation (`sqrt(min^2 + p * (max^2 - min^2))`) so every
 * power % step yields uniform horizontal range progression across the bar.
 */
export function computeLaunchSpeed(
  gadgetId: GadgetId,
  power: number,
  mapScale: MapScale = "duel",
): number {
  const p = clampPower(power);
  const { min, max } = getLaunchSpeedBounds(gadgetId, mapScale);
  if (max <= min) {
    return min;
  }
  const minSq = min * min;
  const maxSq = max * max;
  return Math.sqrt(minSq + p * (maxSq - minSq));
}

/**
 * Exact algebraic inverse of `computeLaunchSpeed`: maps a desired launch speed (m/s)
 * back to raw unclamped power on the linear-range kinetic-energy curve.
 * Returns `0.5` for fixed-speed gadgets (e.g. `seeker_firefly`) or non-finite inputs.
 */
export function powerFromLaunchSpeed(
  gadgetId: GadgetId,
  speed: number,
  mapScale: MapScale = "duel",
): number {
  const { min, max } = getLaunchSpeedBounds(gadgetId, mapScale);
  if (!Number.isFinite(speed) || max <= min + 1e-4) {
    return 0.5;
  }
  const minSq = min * min;
  const maxSq = max * max;
  return (speed * speed - minSq) / Math.max(1e-4, maxSq - minSq);
}

function isOutOfBounds(world: SdfWorld, p: Vec3): boolean {
  return (
    p.x < WORLD_MIN_XZ ||
    p.x > world.worldWidth + 6.0 ||
    p.z < WORLD_MIN_XZ ||
    p.z > world.worldDepth + 6.0 ||
    p.y < WORLD_MIN_Y
  );
}

/** Evaluate whether a point remains solid after applying pending CarveOps without mutating SdfWorld. */
function isSolidAfterCarves(
  world: SdfWorld,
  carveOps: readonly CarveOp[],
  x: number,
  y: number,
  z: number,
): boolean {
  if (!world.isSolid(x, y, z)) {
    return false;
  }
  if (carveOps.length === 0) {
    return true;
  }
  for (const op of carveOps) {
    if (op.shape === "capsule" && op.end) {
      if (
        distToSegment3DScalars(
          x,
          y,
          z,
          op.center.x,
          op.center.y,
          op.center.z,
          op.end.x,
          op.end.y,
          op.end.z,
        ) < op.radius
      ) {
        return false;
      }
    } else {
      const d = Math.hypot(x - op.center.x, y - op.center.y, z - op.center.z);
      if (d < op.radius) {
        return false;
      }
    }
  }
  return true;
}

function bisectSolidImpact(world: SdfWorld, prevPos: Vec3, pos: Vec3): Vec3 {
  if (world.isSolid(prevPos.x, prevPos.y, prevPos.z)) {
    return { ...pos };
  }
  let ax = prevPos.x;
  let ay = prevPos.y;
  let az = prevPos.z;
  let bx = pos.x;
  let by = pos.y;
  let bz = pos.z;
  for (let iter = 0; iter < 5; iter++) {
    const mx = (ax + bx) * 0.5;
    const my = (ay + by) * 0.5;
    const mz = (az + bz) * 0.5;
    if (world.isSolid(mx, my, mz)) {
      bx = mx;
      by = my;
      bz = mz;
    } else {
      ax = mx;
      ay = my;
      az = mz;
    }
  }
  return { x: bx, y: by, z: bz };
}

/**
 * Compute accurate visual crater/ring radius and splash damage radius for a weapon
 * given `mapScale` (1.35x on Grand) and optional shooter `carveMultiplier`.
 */
export function computePreviewBlastRadius(
  gadgetId: GadgetId,
  mapScale: MapScale,
  carveMultiplier = 1.0,
): { visualRadius: number; damageRadius: number } {
  const gadget = GADGET_CATALOG[gadgetId];
  if (!gadget || !gadget.turnEnding) {
    return { visualRadius: 0, damageRadius: 0 };
  }
  const mapCarveScale = mapScale === "grand" ? GRAND_CARVE_MULTIPLIER : 1.0;
  const safeCarveMult =
    Number.isFinite(carveMultiplier) && carveMultiplier > 0
      ? carveMultiplier
      : 1.0;
  const carveMult = safeCarveMult * mapCarveScale;

  if (gadgetId === "quake_club") {
    return {
      visualRadius: GALE_SCATTER_REACH,
      damageRadius: GALE_SCATTER_REACH,
    };
  }
  if (gadgetId === "burrow_bore") {
    const r = Number((gadget.carveRadius * carveMult).toFixed(4));
    return {
      visualRadius: r,
      damageRadius: Number((r * 1.5).toFixed(4)),
    };
  }
  if (gadgetId === "spore_burst") {
    const spread = 2.4 * mapCarveScale;
    const subCarve = gadget.carveRadius * 0.65 * carveMult;
    const subDmg = 2.9 * mapCarveScale;
    return {
      visualRadius: Number((spread + subCarve).toFixed(4)),
      damageRadius: Number((spread + subDmg).toFixed(4)),
    };
  }
  if (gadgetId === "napalm_bomb") {
    const primaryR = gadget.carveRadius * carveMult;
    const primaryDmg = Math.max(4.6, primaryR * 1.6);
    return {
      visualRadius: Number(primaryR.toFixed(4)),
      damageRadius: Number(Math.max(primaryDmg, 5.2 * mapCarveScale).toFixed(4)),
    };
  }
  if (gadgetId === "thunder_barrage") {
    const boltR = 2.7 * carveMult;
    return {
      visualRadius: Number((6.0 * mapCarveScale + boltR).toFixed(4)),
      damageRadius: Number((6.0 * mapCarveScale + 5.2).toFixed(4)),
    };
  }
  if (gadgetId === "meteor_swarm") {
    const spread = mapScale === "grand" ? 10.5 : 7.5;
    return {
      visualRadius: Number((spread + 3.1 * carveMult).toFixed(4)),
      damageRadius: Number((spread + 5.8).toFixed(4)),
    };
  }
  if (gadgetId === "singularity_rift") {
    return {
      visualRadius: Number((4.8 * carveMult).toFixed(4)),
      damageRadius: 11.5,
    };
  }
  if (gadgetId === "acorn_nuke") {
    return {
      visualRadius: Number(Math.min(9.5, 7.5 * carveMult).toFixed(4)),
      damageRadius: mapScale === "grand" ? 18.5 : 14.5,
    };
  }
  const carveRadius = Number((gadget.carveRadius * carveMult).toFixed(4));
  const damageRadius =
    gadgetId === "gravity_mine"
      ? Math.max(4.5, carveRadius * 2.2)
      : gadgetId === "shock_magnet"
        ? Math.max(3.8, carveRadius * 2.2)
        : Math.max(3.5, carveRadius * 1.45);
  return {
    visualRadius: carveRadius,
    damageRadius: Number(damageRadius.toFixed(4)),
  };
}

interface CritterSweepHit {
  critter: CritterState;
  hitPos: Vec3;
}

/** Sweep projectile step segment [prevPos, pos] against alive critter spheres to prevent high-speed tunneling. */
function findCritterCollision(
  critters: readonly CritterState[],
  prevPos: Vec3,
  pos: Vec3,
  shooterId: string,
  elapsedSec: number,
): CritterSweepHit | null {
  const segX = pos.x - prevPos.x;
  const segY = pos.y - prevPos.y;
  const segZ = pos.z - prevPos.z;
  const segLenSq = segX * segX + segY * segY + segZ * segZ;

  let bestCritter: CritterState | null = null;
  let bestT = Infinity;

  for (const c of critters) {
    if (!c.alive) continue;
    if (c.id === shooterId && elapsedSec < 0.12) continue;
    const cx = c.position.x;
    const cy = c.position.y + CRITTER_HEIGHT_CENTER;
    const cz = c.position.z;
    const dist = distToSegment3DScalars(
      cx,
      cy,
      cz,
      prevPos.x,
      prevPos.y,
      prevPos.z,
      pos.x,
      pos.y,
      pos.z,
    );
    if (dist <= CRITTER_RADIUS) {
      const t =
        segLenSq > 1e-10
          ? Math.max(
              0,
              Math.min(
                1,
                ((cx - prevPos.x) * segX +
                  (cy - prevPos.y) * segY +
                  (cz - prevPos.z) * segZ) /
                  segLenSq,
              ),
            )
          : 1;
      if (t < bestT) {
        bestT = t;
        bestCritter = c;
      }
    }
  }

  if (!bestCritter) {
    return null;
  }
  return {
    critter: bestCritter,
    hitPos: {
      x: prevPos.x + segX * bestT,
      y: prevPos.y + segY * bestT,
      z: prevPos.z + segZ * bestT,
    },
  };
}

/**
 * Resolve local terrain surface height directly near `refY` without snapping UP onto overhead arches
 * and without floating over open ocean (returns `null` when no dry terrain lies below).
 */
function resolveLocalScatterSurfaceY(
  world: SdfWorld,
  sx: number,
  sz: number,
  refY: number,
  waterLevel: number,
  maxDrop: number,
): number | null {
  const vs = world.dims.voxelSize;
  const step = vs * 0.5;
  const topY = Math.min(world.worldHeight - vs, refY + 1.5);
  const bottomY = Math.max(waterLevel, refY - maxDrop);

  // If the starting probe at topY is inside solid rock, scan slightly upward up to +2.0m for air
  let scanStart = topY;
  if (world.isSolid(sx, scanStart, sz)) {
    let foundAir = false;
    for (let y = scanStart + step; y <= Math.min(world.worldHeight - vs, refY + 3.0); y += step) {
      if (!world.isSolid(sx, y, sz)) {
        scanStart = y;
        foundAir = true;
        break;
      }
    }
    if (!foundAir) {
      return null;
    }
  }

  let prevY = scanStart;
  let prevSolid = world.isSolid(sx, prevY, sz);
  for (let y = scanStart - step; y >= bottomY; y -= step) {
    const curSolid = world.isSolid(sx, y, sz);
    if (!prevSolid && curSolid) {
      let lo = y;
      let hi = prevY;
      for (let iter = 0; iter < 4; iter++) {
        const mid = (lo + hi) * 0.5;
        if (world.isSolid(sx, mid, sz)) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      const surface = (lo + hi) * 0.5;
      return surface > waterLevel ? surface : null;
    }
    prevY = y;
    prevSolid = curSolid;
  }
  return null;
}

function resolveSeekerTarget(
  world: SdfWorld,
  origin: Vec3,
  dir: Vec3,
  droneTarget?: Vec3,
): Vec3 {
  if (droneTarget && isFiniteVec3(droneTarget)) {
    return { ...droneTarget };
  }
  const maxDist = world.mapScale === "grand" ? 85.0 : 36.0;
  const step = world.dims.voxelSize;
  for (let dist = 1.0; dist <= maxDist; dist += step) {
    const px = origin.x + dir.x * dist;
    const py = origin.y + dir.y * dist;
    const pz = origin.z + dir.z * dist;
    if (world.isSolid(px, py, pz)) {
      return { x: px, y: py, z: pz };
    }
  }
  const fallbackDist = world.mapScale === "grand" ? 64.0 : 26.0;
  return {
    x: origin.x + dir.x * fallbackDist,
    y: origin.y + dir.y * fallbackDist,
    z: origin.z + dir.z * fallbackDist,
  };
}

function steerSeekerFirefly(
  world: SdfWorld,
  pos: Vec3,
  vel: Vec3,
  fallbackDir: Vec3,
  seekerTarget: Vec3,
  speed: number,
  dt: number,
): void {
  const dx = seekerTarget.x - pos.x;
  const dz = seekerTarget.z - pos.z;
  const horizDist = Math.hypot(dx, dz);
  const diveRadius = world.mapScale === "grand" ? 18.0 : 10.0;
  const cruiseAltitude = Math.max(
    seekerTarget.y + 6.0,
    world.worldHeight * 0.8,
  );
  const curDir = safeNormalizeVec3(vel) ?? fallbackDir;

  let steerVec: Vec3;
  if (horizDist > diveRadius) {
    // Climb promptly to high cruise altitude above dividing walls before diving onto target
    const lookahead = Math.min(horizDist, world.mapScale === "grand" ? 18.0 : 9.0);
    const ux = dx / Math.max(1e-5, horizDist);
    const uz = dz / Math.max(1e-5, horizDist);
    let dy = cruiseAltitude - pos.y;
    const probeDist = world.mapScale === "grand" ? 4.5 : 2.8;
    if (
      world.isSolid(
        pos.x + curDir.x * probeDist,
        pos.y + curDir.y * probeDist,
        pos.z + curDir.z * probeDist,
      )
    ) {
      dy = Math.max(dy, 10.0);
    }
    steerVec = {
      x: ux * lookahead,
      y: dy,
      z: uz * lookahead,
    };
  } else {
    steerVec = {
      x: dx,
      y: seekerTarget.y - pos.y,
      z: dz,
    };
  }

  const desired = safeNormalizeVec3(steerVec);
  if (!desired) {
    return;
  }

  const blend = Math.min(1, 11.2 * dt);
  const nextDir = safeNormalizeVec3({
    x: curDir.x + (desired.x - curDir.x) * blend,
    y: curDir.y + (desired.y - curDir.y) * blend,
    z: curDir.z + (desired.z - curDir.z) * blend,
  });
  if (nextDir) {
    vel.x = nextDir.x * speed;
    vel.y = nextDir.y * speed;
    vel.z = nextDir.z * speed;
  }
}

interface PrismWallHit {
  wall: PrismWallState;
  hitPos: Vec3;
}

function findPrismWallCollision(
  prismWalls: readonly PrismWallState[] | undefined,
  prevPos: Vec3,
  pos: Vec3,
  shooterId?: string,
): PrismWallHit | null {
  if (!prismWalls || prismWalls.length === 0) {
    return null;
  }
  const SLAB_HALF = 0.45;
  let bestHit: PrismWallHit | null = null;
  let bestT = Infinity;

  for (const wall of prismWalls) {
    if (!wall.active) continue;
    if (shooterId !== undefined && wall.ownerId === shooterId) {
      continue;
    }

    const nLen = Math.hypot(wall.normal.x, wall.normal.z);
    const nx = nLen > 1e-6 ? wall.normal.x / nLen : 0;
    const nz = nLen > 1e-6 ? wall.normal.z / nLen : 1;

    const d0 =
      (prevPos.x - wall.position.x) * nx + (prevPos.z - wall.position.z) * nz;
    const d1 =
      (pos.x - wall.position.x) * nx + (pos.z - wall.position.z) * nz;

    const touchesSlab =
      (d0 >= -SLAB_HALF && d1 <= SLAB_HALF) ||
      (d0 <= SLAB_HALF && d1 >= -SLAB_HALF);
    if (!touchesSlab) {
      continue;
    }

    const denom = d1 - d0;
    const rawT = Math.abs(denom) > 1e-6 ? -d0 / denom : 1;
    const t = Math.max(0, Math.min(1, rawT));

    const hx = prevPos.x + (pos.x - prevPos.x) * t;
    const hy = prevPos.y + (pos.y - prevPos.y) * t;
    const hz = prevPos.z + (pos.z - prevPos.z) * t;

    if (hy < wall.position.y - 0.25 || hy > wall.position.y + wall.height + 0.25) {
      continue;
    }

    const relX = hx - wall.position.x;
    const relZ = hz - wall.position.z;
    const tangentDist = Math.abs(relX * -nz + relZ * nx);
    if (tangentDist <= wall.width * 0.5 + 0.2 && t < bestT) {
      bestT = t;
      bestHit = {
        wall,
        hitPos: { x: hx, y: hy, z: hz },
      };
    }
  }
  return bestHit;
}

/** Return gravity multiplier for a given gadget (e.g. 0.25 for Burrow Bore). */
export function getGravityScale(gadgetId: GadgetId): number {
  switch (gadgetId) {
    case "burrow_bore":
      return 0.25;
    case "thunder_barrage":
      return 0.85;
    case "meteor_swarm":
      return 0.88;
    case "acorn_nuke":
      return 1.08;
    default:
      return 1.0;
  }
}

function resampleAimPolyline(
  rawPoints: readonly Vec3[],
  maxPoints: number,
  stepSpacing: number,
): Vec3[] {
  const n = rawPoints.length;
  const first = rawPoints[0];
  const last = rawPoints[n - 1];
  if (!first) {
    return [];
  }
  if (n <= 1 || !last) {
    return [{ ...first }];
  }

  const cumDist = new Float64Array(n);
  let totalLen = 0;
  for (let i = 1; i < n; i++) {
    const prev = rawPoints[i - 1];
    const curr = rawPoints[i];
    if (prev && curr) {
      totalLen += Math.hypot(curr.x - prev.x, curr.y - prev.y, curr.z - prev.z);
    }
    cumDist[i] = totalLen;
  }

  if (totalLen < 1e-5) {
    return [{ ...first }, { ...last }];
  }

  const desiredCount = Math.min(
    maxPoints,
    Math.max(2, Math.ceil(totalLen / stepSpacing) + 1),
  );
  if (desiredCount <= 2) {
    return [{ ...first }, { ...last }];
  }

  const sampled: Vec3[] = [{ ...first }];
  let segIdx = 0;
  for (let k = 1; k < desiredCount - 1; k++) {
    const targetDist = (totalLen * k) / (desiredCount - 1);
    while (segIdx < n - 2 && (cumDist[segIdx + 1] ?? 0) < targetDist) {
      segIdx += 1;
    }
    const d0 = cumDist[segIdx] ?? 0;
    const d1 = cumDist[segIdx + 1] ?? d0;
    const segLen = d1 - d0;
    const t = segLen > 1e-8 ? (targetDist - d0) / segLen : 0;
    const p0 = rawPoints[segIdx] ?? first;
    const p1 = rawPoints[segIdx + 1] ?? last;
    sampled.push({
      x: p0.x + (p1.x - p0.x) * t,
      y: p0.y + (p1.y - p0.y) * t,
      z: p0.z + (p1.z - p0.z) * t,
    });
  }
  sampled.push({ ...last });
  return sampled;
}

/** Result of calm-air (zero-wind) trajectory sampling including simulated flight time. */
export interface CalmAimArcResult {
  points: Vec3[];
  flightTimeSec: number;
}

const ZERO_WIND: Vec3 = { x: 0, y: 0, z: 0 };

/**
 * Trace Burrow Bore's deterministic subterranean drill path from rock entry to detonation exit,
 * matching simulateShot's exact 0.35m step extrusion, waterLevel stop, and far-side wall exit.
 */
function traceBurrowBoreTunnel(
  world: SdfWorld,
  impactPos: Vec3,
  impactDir: Vec3,
  waterLevel: number,
  tunnelDuration: number,
): { entryPos: Vec3; endPos: Vec3; actualTunnelDist: number; extraDurationSec: number } {
  const mapCarveScale =
    world.mapScale === "grand" ? GRAND_CARVE_MULTIPLIER : 1.0;
  const tunnelSpeed = 6.0 * mapCarveScale;
  const maxTunnelDist = tunnelSpeed * tunnelDuration;
  const minTunnelY = Math.max(1.0, waterLevel + 0.1);
  const clampX = (x: number): number =>
    Math.max(1.0, Math.min(world.worldWidth - 1.0, x));
  const clampZ = (z: number): number =>
    Math.max(1.0, Math.min(world.worldDepth - 1.0, z));

  const entryPos: Vec3 = {
    x: clampX(impactPos.x),
    y: Math.max(minTunnelY, Math.min(world.worldHeight - 1.0, impactPos.y)),
    z: clampZ(impactPos.z),
  };
  let endPos: Vec3 = { ...entryPos };
  let actualTunnelDist = 0;

  if (maxTunnelDist > 0.05) {
    const stepDist = 0.35;
    let enteredSolid = world.isSolid(entryPos.x, entryPos.y, entryPos.z);
    let prevX = entryPos.x;
    let prevY = entryPos.y;
    let prevZ = entryPos.z;

    for (let d = stepDist; d <= maxTunnelDist + 1e-4; d += stepDist) {
      const clampedD = Math.min(d, maxTunnelDist);
      const rawX = entryPos.x + impactDir.x * clampedD;
      const rawY = entryPos.y + impactDir.y * clampedD;
      const rawZ = entryPos.z + impactDir.z * clampedD;

      if (
        rawX < 1.0 ||
        rawX > world.worldWidth - 1.0 ||
        rawZ < 1.0 ||
        rawZ > world.worldDepth - 1.0 ||
        rawY > world.worldHeight - 1.0
      ) {
        break;
      }
      if (rawY <= minTunnelY) {
        const frac =
          prevY > minTunnelY && prevY !== rawY
            ? Math.max(0, Math.min(1, (prevY - minTunnelY) / (prevY - rawY)))
            : 0;
        endPos = {
          x: clampX(prevX + (rawX - prevX) * frac),
          y: minTunnelY,
          z: clampZ(prevZ + (rawZ - prevZ) * frac),
        };
        actualTunnelDist = Math.hypot(
          endPos.x - entryPos.x,
          endPos.y - entryPos.y,
          endPos.z - entryPos.z,
        );
        break;
      }

      const solidHere = world.isSolid(rawX, rawY, rawZ);
      if (solidHere) {
        enteredSolid = true;
      } else if (enteredSolid && clampedD >= 0.5) {
        endPos = { x: rawX, y: rawY, z: rawZ };
        actualTunnelDist = clampedD;
        break;
      }

      endPos = { x: rawX, y: rawY, z: rawZ };
      actualTunnelDist = clampedD;
      prevX = rawX;
      prevY = rawY;
      prevZ = rawZ;
    }
  }

  const extraDurationSec =
    actualTunnelDist > 0.05 && maxTunnelDist > 0.05
      ? tunnelDuration * (actualTunnelDist / maxTunnelDist)
      : 0;
  return { entryPos, endPos, actualTunnelDist, extraDurationSec };
}

function sampleAimArcInternal(
  world: SdfWorld,
  params: Pick<
    ShotParams,
    "gadgetId" | "origin" | "direction" | "power" | "droneTarget"
  > & { waterLevel?: number },
  wind: Vec3,
  extended: boolean,
  prismWalls?: readonly PrismWallState[],
  shooterId?: string,
  waterLevel?: number,
): CalmAimArcResult {
  if (!isFiniteVec3(params.origin)) {
    return { points: [{ x: 0, y: 0, z: 0 }], flightTimeSec: 0 };
  }
  const dir = safeNormalizeVec3(params.direction);
  if (!dir) {
    return { points: [{ ...params.origin }], flightTimeSec: 0 };
  }

  const maxPoints = extended ? 56 : 44;

  if (params.gadgetId === "quake_club") {
    const points: Vec3[] = [{ ...params.origin }];
    const steps = 6;
    for (let i = 1; i <= steps; i++) {
      const dist = (GALE_SCATTER_REACH * i) / steps;
      points.push({
        x: params.origin.x + dir.x * dist,
        y: params.origin.y + dir.y * dist,
        z: params.origin.z + dir.z * dist,
      });
    }
    return { points, flightTimeSec: 0 };
  }

  const effectiveWaterLevel =
    waterLevel !== undefined && Number.isFinite(waterLevel)
      ? waterLevel
      : params.waterLevel !== undefined && Number.isFinite(params.waterLevel)
        ? params.waterLevel
        : 1.5;

  const gadget = GADGET_CATALOG[params.gadgetId];
  const safeWind = isFiniteVec3(wind) ? wind : ZERO_WIND;
  const speed = computeLaunchSpeed(
    params.gadgetId,
    params.power,
    world.mapScale,
  );
  const dt = SIM_DT;
  const maxSimSteps = world.mapScale === "grand" ? 340 : 220;

  const rawPoints: Vec3[] = [{ ...params.origin }];
  const pos: Vec3 = { ...params.origin };
  const vel: Vec3 = { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
  const seekerTarget =
    params.gadgetId === "seeker_firefly"
      ? resolveSeekerTarget(world, params.origin, dir, params.droneTarget)
      : null;

  let flightTimeSec = 0;
  let bounced = false;
  let postBounceTime = 0;

  for (let step = 0; step < maxSimSteps; step++) {
    flightTimeSec = Number(((step + 1) * dt).toFixed(4));
    const prevPos: Vec3 = { ...pos };
    if (params.gadgetId === "seeker_firefly" && seekerTarget) {
      steerSeekerFirefly(world, pos, vel, dir, seekerTarget, speed, dt);
    } else {
      const gravScale = getGravityScale(params.gadgetId);
      const ax = gadget.windAffected ? safeWind.x : 0;
      const ay = -GRAVITY * gravScale + (gadget.windAffected ? safeWind.y : 0);
      const az = gadget.windAffected ? safeWind.z : 0;
      vel.x += ax * dt;
      vel.y += ay * dt;
      vel.z += az * dt;
    }

    pos.x += vel.x * dt;
    pos.y += vel.y * dt;
    pos.z += vel.z * dt;

    const wallHit = findPrismWallCollision(prismWalls, prevPos, pos, shooterId);
    if (wallHit !== null) {
      rawPoints.push({ ...wallHit.hitPos });
      break;
    }

    const hitSolid = world.isSolid(pos.x, pos.y, pos.z);
    if (params.gadgetId === "spore_burst" && hitSolid && !bounced) {
      const surfPt = bisectSolidImpact(world, prevPos, pos);
      bounced = true;
      const normal = world.sampleNormal(surfPt.x, surfPt.y, surfPt.z);
      const dot = vel.x * normal.x + vel.y * normal.y + vel.z * normal.z;
      vel.x = (vel.x - 2 * dot * normal.x) * 0.55;
      vel.y = (vel.y - 2 * dot * normal.y) * 0.55;
      vel.z = (vel.z - 2 * dot * normal.z) * 0.55;
      pos.x = surfPt.x + normal.x * 0.25;
      pos.y = surfPt.y + normal.y * 0.25;
      pos.z = surfPt.z + normal.z * 0.25;
      rawPoints.push({ ...pos });
      continue;
    }

    if (bounced) {
      postBounceTime += dt;
    }

    if (hitSolid || (bounced && postBounceTime >= 0.55)) {
      const impactPt = hitSolid
        ? bisectSolidImpact(world, prevPos, pos)
        : { ...pos };
      rawPoints.push(impactPt);
      if (params.gadgetId === "burrow_bore" && hitSolid) {
        const impactDir = safeNormalizeVec3(vel) ?? dir;
        const tunnel = traceBurrowBoreTunnel(
          world,
          impactPt,
          impactDir,
          effectiveWaterLevel,
          gadget.tunnelDurationSec ?? 0.6,
        );
        if (tunnel.actualTunnelDist > 0.05) {
          const tunnelSteps = 6;
          for (let i = 1; i <= tunnelSteps; i++) {
            const f = i / tunnelSteps;
            rawPoints.push({
              x: tunnel.entryPos.x + (tunnel.endPos.x - tunnel.entryPos.x) * f,
              y: tunnel.entryPos.y + (tunnel.endPos.y - tunnel.entryPos.y) * f,
              z: tunnel.entryPos.z + (tunnel.endPos.z - tunnel.entryPos.z) * f,
            });
          }
          flightTimeSec = Number(
            (flightTimeSec + tunnel.extraDurationSec).toFixed(4),
          );
        }
      }
      break;
    }

    if (pos.y <= effectiveWaterLevel) {
      if (prevPos.y > effectiveWaterLevel && prevPos.y !== pos.y) {
        const t = Math.max(
          0,
          Math.min(
            1,
            (prevPos.y - effectiveWaterLevel) / (prevPos.y - pos.y),
          ),
        );
        rawPoints.push({
          x: prevPos.x + (pos.x - prevPos.x) * t,
          y: effectiveWaterLevel,
          z: prevPos.z + (pos.z - prevPos.z) * t,
        });
      } else {
        rawPoints.push({ x: pos.x, y: effectiveWaterLevel, z: pos.z });
      }
      break;
    }

    rawPoints.push({ ...pos });

    if (isOutOfBounds(world, pos)) {
      break;
    }
    if (
      seekerTarget &&
      Math.hypot(
        pos.x - seekerTarget.x,
        pos.y - seekerTarget.y,
        pos.z - seekerTarget.z,
      ) <= 0.75
    ) {
      break;
    }
  }

  const stepSpacing = extended ? 0.48 : 0.65;
  return {
    points: resampleAimPolyline(rawPoints, maxPoints, stepSpacing),
    flightTimeSec,
  };
}

/**
 * Sample deterministic full-flight arc points all the way to ground, water, or wall impact
 * for live 3D trajectory & ground-target bullseye preview.
 * Returns up to 44 evenly-spaced points normally, or 56 points when Optic Visor (`extended`) is equipped,
 * always preserving the exact muzzle start `[0]` and exact impact point `[last]`.
 */
export function sampleAimArc(
  world: SdfWorld,
  params: Pick<
    ShotParams,
    "gadgetId" | "origin" | "direction" | "power" | "droneTarget"
  > & { waterLevel?: number },
  wind: Vec3,
  extended: boolean,
  prismWalls?: readonly PrismWallState[],
  shooterId?: string,
  waterLevel?: number,
): Vec3[] {
  return sampleAimArcInternal(
    world,
    params,
    wind,
    extended,
    prismWalls,
    shooterId,
    waterLevel,
  ).points;
}

/**
 * Sample deterministic calm-air (zero-wind) trajectory points plus exact simulated flight duration
 * (`flightTimeSec`) before terrain, water, wall, or OOB termination.
 */
export function sampleCalmAimArc(
  world: SdfWorld,
  params: Pick<
    ShotParams,
    "gadgetId" | "origin" | "direction" | "power" | "droneTarget"
  > & { waterLevel?: number },
  extended: boolean,
  prismWalls?: readonly PrismWallState[],
  shooterId?: string,
  waterLevel?: number,
): CalmAimArcResult {
  return sampleAimArcInternal(
    world,
    params,
    ZERO_WIND,
    extended,
    prismWalls,
    shooterId,
    waterLevel,
  );
}

/**
 * Zero-array-allocation fast flight landing point simulator with exact SIM_DT parity to sampleAimArc.
 * Used by ballisticSolver and bot AI safety checks to avoid allocating polyline arrays per candidate.
 */
export function simulateAimLandingPoint(
  world: SdfWorld,
  params: Pick<
    ShotParams,
    "gadgetId" | "origin" | "direction" | "power" | "droneTarget"
  > & { waterLevel?: number },
  wind: Vec3,
  prismWalls?: readonly PrismWallState[],
  shooterId?: string,
  waterLevel?: number,
): Vec3 {
  if (!isFiniteVec3(params.origin)) {
    return { x: 0, y: 0, z: 0 };
  }
  const dir = safeNormalizeVec3(params.direction);
  if (!dir) {
    return { ...params.origin };
  }

  if (params.gadgetId === "quake_club") {
    return {
      x: params.origin.x + dir.x * GALE_SCATTER_REACH,
      y: params.origin.y + dir.y * GALE_SCATTER_REACH,
      z: params.origin.z + dir.z * GALE_SCATTER_REACH,
    };
  }

  const effectiveWaterLevel =
    waterLevel !== undefined && Number.isFinite(waterLevel)
      ? waterLevel
      : params.waterLevel !== undefined && Number.isFinite(params.waterLevel)
        ? params.waterLevel
        : 1.5;

  const gadget = GADGET_CATALOG[params.gadgetId];
  const safeWind = isFiniteVec3(wind) ? wind : { x: 0, y: 0, z: 0 };
  const speed = computeLaunchSpeed(
    params.gadgetId,
    params.power,
    world.mapScale,
  );
  const dt = SIM_DT;
  const maxSimSteps = world.mapScale === "grand" ? 340 : 220;
  const gravScale = getGravityScale(params.gadgetId);
  const ax = gadget.windAffected ? safeWind.x : 0;
  const ay = -GRAVITY * gravScale + (gadget.windAffected ? safeWind.y : 0);
  const az = gadget.windAffected ? safeWind.z : 0;

  const prevPos: Vec3 = { ...params.origin };
  const pos: Vec3 = { ...params.origin };
  const vel: Vec3 = { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
  const seekerTarget =
    params.gadgetId === "seeker_firefly"
      ? resolveSeekerTarget(world, params.origin, dir, params.droneTarget)
      : null;

  let bounced = false;
  let postBounceTime = 0;

  for (let step = 0; step < maxSimSteps; step++) {
    prevPos.x = pos.x;
    prevPos.y = pos.y;
    prevPos.z = pos.z;

    if (params.gadgetId === "seeker_firefly" && seekerTarget) {
      steerSeekerFirefly(world, pos, vel, dir, seekerTarget, speed, dt);
    } else {
      vel.x += ax * dt;
      vel.y += ay * dt;
      vel.z += az * dt;
    }

    pos.x += vel.x * dt;
    pos.y += vel.y * dt;
    pos.z += vel.z * dt;

    const wallHit = findPrismWallCollision(prismWalls, prevPos, pos, shooterId);
    if (wallHit !== null) {
      return { ...wallHit.hitPos };
    }

    const hitSolid = world.isSolid(pos.x, pos.y, pos.z);
    if (params.gadgetId === "spore_burst" && hitSolid && !bounced) {
      const surfPt = bisectSolidImpact(world, prevPos, pos);
      bounced = true;
      const normal = world.sampleNormal(surfPt.x, surfPt.y, surfPt.z);
      const dot = vel.x * normal.x + vel.y * normal.y + vel.z * normal.z;
      vel.x = (vel.x - 2 * dot * normal.x) * 0.55;
      vel.y = (vel.y - 2 * dot * normal.y) * 0.55;
      vel.z = (vel.z - 2 * dot * normal.z) * 0.55;
      pos.x = surfPt.x + normal.x * 0.25;
      pos.y = surfPt.y + normal.y * 0.25;
      pos.z = surfPt.z + normal.z * 0.25;
      continue;
    }

    if (bounced) {
      postBounceTime += dt;
    }

    if (hitSolid || (bounced && postBounceTime >= 0.55)) {
      const impactPt = hitSolid
        ? bisectSolidImpact(world, prevPos, pos)
        : { ...pos };
      if (params.gadgetId === "burrow_bore" && hitSolid) {
        const impactDir = safeNormalizeVec3(vel) ?? dir;
        const tunnel = traceBurrowBoreTunnel(
          world,
          impactPt,
          impactDir,
          effectiveWaterLevel,
          gadget.tunnelDurationSec ?? 0.6,
        );
        if (tunnel.actualTunnelDist > 0.05) {
          return tunnel.endPos;
        }
      }
      return impactPt;
    }

    if (pos.y <= effectiveWaterLevel) {
      if (prevPos.y > effectiveWaterLevel && prevPos.y !== pos.y) {
        const t = Math.max(
          0,
          Math.min(
            1,
            (prevPos.y - effectiveWaterLevel) / (prevPos.y - pos.y),
          ),
        );
        return {
          x: prevPos.x + (pos.x - prevPos.x) * t,
          y: effectiveWaterLevel,
          z: prevPos.z + (pos.z - prevPos.z) * t,
        };
      }
      return { x: pos.x, y: effectiveWaterLevel, z: pos.z };
    }

    if (isOutOfBounds(world, pos)) {
      return { ...pos };
    }
    if (
      seekerTarget &&
      Math.hypot(
        pos.x - seekerTarget.x,
        pos.y - seekerTarget.y,
        pos.z - seekerTarget.z,
      ) <= 0.75
    ) {
      return { ...pos };
    }
  }

  return { ...pos };
}

/**
 * Settle a knocked or airborne critter along a deterministic gravity trajectory,
 * resolving floor landing via binary search, fall drop height, and water/out-of-bounds drowning.
 */
export function settleCritterPosition(
  world: SdfWorld,
  carveOps: readonly CarveOp[],
  startPos: Vec3,
  initialVel: Vec3,
  waterLevel: number,
): { position: Vec3; drowned: boolean; fallDrop: number } {
  const safeWater = Number.isFinite(waterLevel) ? waterLevel : 0;
  if (!isFiniteVec3(startPos)) {
    return {
      position: { x: world.centerX, y: Math.max(0, safeWater), z: world.centerZ },
      drowned: true,
      fallDrop: 0,
    };
  }
  const pos: Vec3 = { ...startPos };
  const vel: Vec3 = isFiniteVec3(initialVel)
    ? { ...initialVel }
    : { x: 0, y: 0, z: 0 };
  const speed = Math.hypot(vel.x, vel.y, vel.z);
  let peakY = startPos.y;

  // If stationary, check whether the floor beneath critter was carved away
  if (speed < 0.05) {
    if (pos.y <= safeWater) {
      return { position: pos, drowned: true, fallDrop: 0 };
    }
    if (isSolidAfterCarves(world, carveOps, pos.x, pos.y - 0.35, pos.z)) {
      return { position: pos, drowned: false, fallDrop: 0 };
    }
  }

  // Lift slightly off ground if launching upward or sideways so we don't snag on starting voxel
  if (speed >= 0.05) {
    pos.y += 0.25;
    peakY = Math.max(peakY, pos.y);
  }

  const dt = 0.04;
  const maxSteps = world.mapScale === "grand" ? 200 : 160;

  for (let i = 0; i < maxSteps; i++) {
    vel.y -= GRAVITY * dt;
    const nextX = pos.x + vel.x * dt;
    const nextY = pos.y + vel.y * dt;
    const nextZ = pos.z + vel.z * dt;

    if (nextY > peakY) {
      peakY = nextY;
    }

    if (
      nextY <= safeWater ||
      isOutOfBounds(world, { x: nextX, y: nextY, z: nextZ })
    ) {
      return {
        position: { x: nextX, y: Math.min(nextY, safeWater), z: nextZ },
        drowned: true,
        fallDrop: 0,
      };
    }

    if (isSolidAfterCarves(world, carveOps, nextX, nextY, nextZ)) {
      if (vel.y <= 0) {
        // Guard against embedding into a vertical cliff wall while descending
        if (isSolidAfterCarves(world, carveOps, nextX, pos.y, nextZ)) {
          vel.x *= -0.25;
          vel.z *= -0.25;
          if (isSolidAfterCarves(world, carveOps, pos.x, nextY, pos.z)) {
            let lo = nextY;
            let hi = pos.y;
            for (let step = 0; step < 6; step++) {
              const mid = (lo + hi) * 0.5;
              if (isSolidAfterCarves(world, carveOps, pos.x, mid, pos.z)) {
                lo = mid;
              } else {
                hi = mid;
              }
            }
            const drowned = hi <= safeWater;
            return {
              position: { x: pos.x, y: hi, z: pos.z },
              drowned,
              fallDrop: drowned ? 0 : Math.max(0, peakY - hi),
            };
          }
          pos.y = nextY;
          continue;
        }
        let lo = nextY;
        let hi = pos.y;
        for (let step = 0; step < 6; step++) {
          const mid = (lo + hi) * 0.5;
          if (isSolidAfterCarves(world, carveOps, nextX, mid, nextZ)) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        const drowned = hi <= safeWater;
        return {
          position: { x: nextX, y: hi, z: nextZ },
          drowned,
          fallDrop: drowned ? 0 : Math.max(0, peakY - hi),
        };
      }
      // Hit ceiling or wall while rising: damp velocity and continue falling
      vel.x *= -0.25;
      vel.z *= -0.25;
      vel.y = Math.min(0, -vel.y * 0.2);
      continue;
    }

    pos.x = nextX;
    pos.y = nextY;
    pos.z = nextZ;
  }

  const drowned = pos.y <= safeWater;
  return {
    position: pos,
    drowned,
    fallDrop: drowned ? 0 : Math.max(0, peakY - pos.y),
  };
}

/**
 * Deterministically simulate any Critter Siege weapon or bonus gadget shot,
 * computing flight path, terrain carve ops, blast/melee damage, shield absorption,
 * thorns reflection, knockback trajectories, fall damage, and drowning outcomes.
 */
export function simulateShot(
  world: SdfWorld,
  critters: readonly CritterState[],
  params: ShotParams,
  wind: Vec3,
  waterLevel: number,
  prismWalls?: readonly PrismWallState[],
): ShotSimulationResult {
  if (!isFiniteVec3(params.origin)) {
    return { path: [], durationSec: 0, impacts: [], carveOps: [], hits: [] };
  }

  const normDir = safeNormalizeVec3(params.direction);
  if (!normDir) {
    return {
      path: [{ ...params.origin }],
      durationSec: 0,
      impacts: [],
      carveOps: [],
      hits: [],
    };
  }

  const gadget = GADGET_CATALOG[params.gadgetId];
  const shooterStats = computeCritterStats(params.species, params.equipped);
  const shooterApex = params.apex ?? shooterStats.apex;
  const mapCarveScale =
    world.mapScale === "grand" ? GRAND_CARVE_MULTIPLIER : 1.0;
  const carveMult = shooterStats.carveMultiplier * mapCarveScale;
  const damageMult = shooterApex === "apex_hybrid" ? 1.1 : 1.0;
  const safeWind = isFiniteVec3(wind) ? wind : { x: 0, y: 0, z: 0 };

  if (!gadget.turnEnding) {
    return {
      path: [{ ...params.origin }],
      durationSec: 0.1,
      impacts: [],
      carveOps: [],
      hits: [],
    };
  }

  const path: Vec3[] = [{ ...params.origin }];
  const impacts: ImpactEvent[] = [];
  const carveOps: CarveOp[] = [];
  let durationSec = 0;

  // --- 1. Gale Scatter (internal id: quake_club) wide-cone pneumatic wind shotgun ---
  if (params.gadgetId === "quake_club") {
    durationSec = 0.25;
    const reach = GALE_SCATTER_REACH;
    const strikeCenter: Vec3 = {
      x: params.origin.x + normDir.x * 2.2,
      y: params.origin.y + normDir.y * 2.2,
      z: params.origin.z + normDir.z * 2.2,
    };
    path.push(strikeCenter);

    const shatteredWallSet = new Set<string>();
    const strikeWallHit = findPrismWallCollision(
      prismWalls,
      params.origin,
      strikeCenter,
      params.shooterId,
    );
    if (strikeWallHit !== null) {
      shatteredWallSet.add(strikeWallHit.wall.id);
    }

    const carveOp: CarveOp = {
      center: strikeCenter,
      radius: Number((gadget.carveRadius * carveMult).toFixed(4)),
      shape: "sphere",
    };
    if (strikeWallHit === null) {
      carveOps.push(carveOp);
    }
    impacts.push({
      time: durationSec,
      position: strikeWallHit ? { ...strikeWallHit.hitPos } : strikeCenter,
      carveOp: strikeWallHit === null ? carveOp : null,
      damageRadius: reach,
      baseDamage: gadget.baseDamage,
      knockback: gadget.knockback,
    });

    const hits: CritterHitResult[] = [];
    const hitCritterIds = new Set<string>();
    let totalThornsOnAttacker = 0;
    let primaryThornsDefenderId: string | null = null;
    let maxSingleThorns = 0;

    for (const target of critters) {
      if (!target.alive || target.id === params.shooterId) continue;
      const targetCenter: Vec3 = {
        x: target.position.x,
        y: target.position.y + CRITTER_HEIGHT_CENTER,
        z: target.position.z,
      };
      const toTarget: Vec3 = {
        x: targetCenter.x - params.origin.x,
        y: targetCenter.y - params.origin.y,
        z: targetCenter.z - params.origin.z,
      };
      const dist = Math.hypot(toTarget.x, toTarget.y, toTarget.z);
      if (dist > reach) continue;

      const toDir = safeNormalizeVec3(toTarget);
      const dot = toDir
        ? toDir.x * normDir.x + toDir.y * normDir.y + toDir.z * normDir.z
        : 1;
      if (dist > 1.6 && dot < GALE_SCATTER_CONE_MIN_DOT) continue;

      // Enemy Prism Walls block the Gale Scatter cone and shatter on impact
      const wallBlockingTarget = findPrismWallCollision(
        prismWalls,
        params.origin,
        targetCenter,
        params.shooterId,
      );
      if (wallBlockingTarget !== null) {
        shatteredWallSet.add(wallBlockingTarget.wall.id);
        continue;
      }

      // Solid terrain walls block the wind shotgun beyond 2.0m
      if (dist > 2.0 && toDir) {
        let occluded = false;
        const maxSample = dist - 0.6;
        for (let s = 0.8; s <= maxSample; s += 0.5) {
          const px = params.origin.x + toDir.x * s;
          const py = params.origin.y + toDir.y * s;
          const pz = params.origin.z + toDir.z * s;
          if (world.isSolid(px, py, pz)) {
            occluded = true;
            break;
          }
        }
        if (occluded) continue;
      }

      const falloff =
        dist <= 2.8
          ? 1.0
          : 1.0 - 0.35 * ((dist - 2.8) / (GALE_SCATTER_REACH - 2.8));

      const targetStats = computeCritterStats(target.species, target.equipped);
      const targetApex = target.apex ?? targetStats.apex;
      const bastionMult = targetApex === "bastion_tank" ? 0.9 : 1.0;
      const openingGuarded = target.actedThisRound === false;
      const guardDmgMult = openingGuarded ? OPENING_GUARD_DAMAGE_MULT : 1.0;
      const guardKbMult = openingGuarded ? OPENING_GUARD_KNOCKBACK_MULT : 1.0;
      let damage = Math.round(
        gadget.baseDamage * damageMult * falloff * guardDmgMult * bastionMult,
      );
      let shieldAbsorbed = false;
      if (target.roundShieldRemaining > 0 && damage > 0) {
        shieldAbsorbed = true;
        damage = 0;
      }

      const kbScale =
        gadget.knockback *
        falloff *
        (1 - targetStats.knockbackResist) *
        guardKbMult;
      const kbDir = safeNormalizeVec3({
        x: normDir.x,
        y: Math.max(0.35, normDir.y + 0.45),
        z: normDir.z,
      }) ?? { x: 0, y: 1, z: 0 };
      const knockbackVelocity: Vec3 = {
        x: kbDir.x * kbScale,
        y: kbDir.y * kbScale,
        z: kbDir.z * kbScale,
      };
      const settled = settleCritterPosition(
        world,
        carveOps,
        target.position,
        knockbackVelocity,
        waterLevel,
      );
      const fallDmg = computeFallDamage(
        settled.fallDrop,
        targetStats.fallDamageResist,
      );
      const combinedDamage = damage + fallDmg;
      const newHp = settled.drowned
        ? 0
        : Math.max(0, target.hp - combinedDamage);
      hitCritterIds.add(target.id);
      hits.push({
        critterId: target.id,
        damage: combinedDamage,
        shieldAbsorbed,
        ...(shieldAbsorbed ? { shieldHitsAbsorbed: 1 } : {}),
        ...(openingGuarded ? { openingGuarded: true } : {}),
        ...(dist <= 2.0 ? { directHit: true } : {}),
        knockbackVelocity,
        newPosition: settled.position,
        newHp,
        drowned: settled.drowned,
        knockedOut: newHp <= 0 || settled.drowned,
      });

      if (dist <= 2.8 && targetStats.meleeThorns > 0) {
        totalThornsOnAttacker += targetStats.meleeThorns;
        if (targetStats.meleeThorns > maxSingleThorns) {
          maxSingleThorns = targetStats.meleeThorns;
          primaryThornsDefenderId = target.id;
        }
      }
    }

    if (totalThornsOnAttacker > 0) {
      const attacker = critters.find(
        (c) => c.id === params.shooterId && c.alive,
      );
      if (attacker) {
        const attackerStats = computeCritterStats(
          attacker.species,
          attacker.equipped,
        );
        const attackerApex = attacker.apex ?? attackerStats.apex;
        const attackerBastionMult = attackerApex === "bastion_tank" ? 0.9 : 1.0;
        let thornsDmg = Math.round(totalThornsOnAttacker * attackerBastionMult);
        let shieldAbsorbed = false;
        if (attacker.roundShieldRemaining > 0 && thornsDmg > 0) {
          shieldAbsorbed = true;
          thornsDmg = 0;
        }
        const floorCarved =
          carveOps.length > 0 &&
          !isSolidAfterCarves(
            world,
            carveOps,
            attacker.position.x,
            attacker.position.y - 0.35,
            attacker.position.z,
          );
        const settled = floorCarved
          ? settleCritterPosition(
              world,
              carveOps,
              attacker.position,
              { x: 0, y: 0, z: 0 },
              waterLevel,
            )
          : {
              position: { ...attacker.position },
              drowned: false,
              fallDrop: 0,
            };
        const fallDmg = computeFallDamage(
          settled.fallDrop,
          attackerStats.fallDamageResist,
        );
        const combinedDamage = thornsDmg + fallDmg;
        const newHp = settled.drowned
          ? 0
          : Math.max(0, attacker.hp - combinedDamage);
        hitCritterIds.add(attacker.id);
        hits.push({
          critterId: attacker.id,
          damage: combinedDamage,
          shieldAbsorbed,
          ...(shieldAbsorbed ? { shieldHitsAbsorbed: 1 } : {}),
          ...(primaryThornsDefenderId
            ? { thornsSourceId: primaryThornsDefenderId }
            : {}),
          knockbackVelocity: { x: 0, y: 0, z: 0 },
          newPosition: settled.position,
          newHp,
          drowned: settled.drowned,
          knockedOut: newHp <= 0 || settled.drowned,
        });
      }
    }

    // Post-carve floor settling for surviving critters whose footing was carved away by quake_club
    if (carveOps.length > 0) {
      for (const c of critters) {
        if (!c.alive || hitCritterIds.has(c.id)) continue;
        const floorCarved = !isSolidAfterCarves(
          world,
          carveOps,
          c.position.x,
          c.position.y - 0.35,
          c.position.z,
        );
        if (!floorCarved) continue;
        const cStats = computeCritterStats(c.species, c.equipped);
        const settled = settleCritterPosition(
          world,
          carveOps,
          c.position,
          { x: 0, y: 0, z: 0 },
          waterLevel,
        );
        const fallDmg = computeFallDamage(
          settled.fallDrop,
          cStats.fallDamageResist,
        );
        const newHp = settled.drowned ? 0 : Math.max(0, c.hp - fallDmg);
        hits.push({
          critterId: c.id,
          damage: fallDmg,
          shieldAbsorbed: false,
          knockbackVelocity: { x: 0, y: 0, z: 0 },
          newPosition: settled.position,
          newHp,
          drowned: settled.drowned,
          knockedOut: newHp <= 0 || settled.drowned,
        });
      }
    }

    const enemyHits = hits.filter(
      (h) => h.critterId !== params.shooterId && (h.damage > 0 || h.drowned || h.shieldAbsorbed),
    );
    const scatterTags: TrickshotTag[] = [];
    if (enemyHits.length >= 2) {
      scatterTags.push("multi_hit");
    }
    if (enemyHits.some((h) => h.drowned)) {
      scatterTags.push("ring_out");
    }

    return {
      path,
      durationSec,
      impacts,
      carveOps,
      hits,
      shotDistanceM: Number(
        Math.hypot(
          strikeCenter.x - params.origin.x,
          strikeCenter.y - params.origin.y,
          strikeCenter.z - params.origin.z,
        ).toFixed(2),
      ),
      ...(scatterTags.length > 0 ? { trickshotTags: scatterTags } : {}),
      ...(shatteredWallSet.size > 0
        ? { shatteredPrismWallIds: Array.from(shatteredWallSet) }
        : {}),
    };
  }

  // --- 2. Ranged ballistic / drill / homing projectiles ---
  const speed = computeLaunchSpeed(
    params.gadgetId,
    params.power,
    world.mapScale,
  );
  const maxSimSteps = world.mapScale === "grand" ? 340 : 220;
  const pos: Vec3 = { ...params.origin };
  const vel: Vec3 = {
    x: normDir.x * speed,
    y: normDir.y * speed,
    z: normDir.z * speed,
  };
  const seekerTarget =
    params.gadgetId === "seeker_firefly"
      ? resolveSeekerTarget(world, params.origin, normDir, params.droneTarget)
      : null;

  let bounced = false;
  let postBounceTime = 0;
  let impacted = false;
  let impactPos: Vec3 = { ...pos };
  let impactDir: Vec3 = { ...normDir };
  let hitTerrainForBore = false;

  for (let step = 1; step <= maxSimSteps; step++) {
    const t = step * SIM_DT;
    durationSec = Number(t.toFixed(4));
    const prevPos: Vec3 = { ...pos };

    if (params.gadgetId === "seeker_firefly" && seekerTarget) {
      steerSeekerFirefly(world, pos, vel, normDir, seekerTarget, speed, SIM_DT);
    } else {
      const gravScale = getGravityScale(params.gadgetId);
      const ax = gadget.windAffected ? safeWind.x : 0;
      const ay = -GRAVITY * gravScale + (gadget.windAffected ? safeWind.y : 0);
      const az = gadget.windAffected ? safeWind.z : 0;
      vel.x += ax * SIM_DT;
      vel.y += ay * SIM_DT;
      vel.z += az * SIM_DT;
    }

    pos.x += vel.x * SIM_DT;
    pos.y += vel.y * SIM_DT;
    pos.z += vel.z * SIM_DT;

    const hitPrismWall = findPrismWallCollision(
      prismWalls,
      prevPos,
      pos,
      params.shooterId,
    );
    if (hitPrismWall !== null) {
      const impactPoint: Vec3 = { ...hitPrismWall.hitPos };
      path.push(impactPoint);
      return {
        path,
        durationSec,
        impacts: [
          {
            time: durationSec,
            position: impactPoint,
            carveOp: null,
            damageRadius: 0,
            baseDamage: 0,
            knockback: 0,
          },
        ],
        carveOps: [],
        hits: [],
        shatteredPrismWallIds: [hitPrismWall.wall.id],
      };
    }

    const hitCritter = findCritterCollision(
      critters,
      prevPos,
      pos,
      params.shooterId,
      t,
    );
    const hitSolid = world.isSolid(pos.x, pos.y, pos.z);
    const reachedSeekerTarget =
      seekerTarget !== null &&
      Math.hypot(
        pos.x - seekerTarget.x,
        pos.y - seekerTarget.y,
        pos.z - seekerTarget.z,
      ) <= 0.75;

    if (params.gadgetId === "spore_burst" && hitSolid && !hitCritter && !bounced) {
      const surfPt = bisectSolidImpact(world, prevPos, pos);
      bounced = true;
      const normal = world.sampleNormal(surfPt.x, surfPt.y, surfPt.z);
      const dot = vel.x * normal.x + vel.y * normal.y + vel.z * normal.z;
      vel.x = (vel.x - 2 * dot * normal.x) * 0.55;
      vel.y = (vel.y - 2 * dot * normal.y) * 0.55;
      vel.z = (vel.z - 2 * dot * normal.z) * 0.55;
      pos.x = surfPt.x + normal.x * 0.25;
      pos.y = surfPt.y + normal.y * 0.25;
      pos.z = surfPt.z + normal.z * 0.25;
      path.push({ ...pos });
      continue;
    }

    if (bounced) {
      postBounceTime += SIM_DT;
    }

    if (
      hitCritter !== null ||
      hitSolid ||
      reachedSeekerTarget ||
      (bounced && postBounceTime >= 0.55)
    ) {
      impacted = true;
      impactPos =
        hitCritter !== null
          ? { ...hitCritter.hitPos }
          : hitSolid
            ? bisectSolidImpact(world, prevPos, pos)
            : { ...pos };
      impactDir = safeNormalizeVec3(vel) ?? normDir;
      hitTerrainForBore = hitSolid && hitCritter === null;
      path.push({ ...impactPos });
      break;
    }

    // Unified solid-before-water check order matching sampleAimArc
    if (pos.y <= waterLevel) {
      if (prevPos.y > waterLevel && prevPos.y !== pos.y) {
        const frac = Math.max(
          0,
          Math.min(1, (prevPos.y - waterLevel) / (prevPos.y - pos.y)),
        );
        path.push({
          x: prevPos.x + (pos.x - prevPos.x) * frac,
          y: waterLevel,
          z: prevPos.z + (pos.z - prevPos.z) * frac,
        });
      } else {
        path.push({ x: pos.x, y: waterLevel, z: pos.z });
      }
      break;
    }

    if (isOutOfBounds(world, pos)) {
      path.push({ ...pos });
      break;
    }

    if (step % 2 === 0) {
      path.push({ ...pos });
    }
  }

  if (!impacted) {
    return { path, durationSec, impacts, carveOps, hits: [] };
  }

  // --- 3. Build weapon-specific impacts & carve ops ---
  const clampX = (x: number): number =>
    Math.max(1.0, Math.min(world.worldWidth - 1.0, x));
  const clampZ = (z: number): number =>
    Math.max(1.0, Math.min(world.worldDepth - 1.0, z));
  const horizLen = Math.hypot(normDir.x, normDir.z);
  const horizDirX = horizLen > 1e-5 ? normDir.x / horizLen : 1.0;
  const horizDirZ = horizLen > 1e-5 ? normDir.z / horizLen : 0.0;

  if (params.gadgetId === "burrow_bore") {
    const tunnelDuration = gadget.tunnelDurationSec ?? 0.6;
    const tunnelSpeed = 6.0 * mapCarveScale;
    const maxTunnelDist = tunnelSpeed * tunnelDuration;
    const minTunnelY = Math.max(1.0, waterLevel + 0.1);
    const entryPos: Vec3 = {
      x: clampX(impactPos.x),
      y: Math.max(minTunnelY, Math.min(world.worldHeight - 1.0, impactPos.y)),
      z: clampZ(impactPos.z),
    };
    let endPos: Vec3 = { ...entryPos };
    let actualTunnelDist = 0;

    if (hitTerrainForBore && maxTunnelDist > 0.05) {
      const stepDist = 0.35;
      let enteredSolid = world.isSolid(entryPos.x, entryPos.y, entryPos.z);
      let prevX = entryPos.x;
      let prevY = entryPos.y;
      let prevZ = entryPos.z;

      for (let d = stepDist; d <= maxTunnelDist + 1e-4; d += stepDist) {
        const clampedD = Math.min(d, maxTunnelDist);
        const rawX = entryPos.x + impactDir.x * clampedD;
        const rawY = entryPos.y + impactDir.y * clampedD;
        const rawZ = entryPos.z + impactDir.z * clampedD;

        if (
          rawX < 1.0 ||
          rawX > world.worldWidth - 1.0 ||
          rawZ < 1.0 ||
          rawZ > world.worldDepth - 1.0 ||
          rawY > world.worldHeight - 1.0
        ) {
          break;
        }
        if (rawY <= minTunnelY) {
          const frac =
            prevY > minTunnelY && prevY !== rawY
              ? Math.max(0, Math.min(1, (prevY - minTunnelY) / (prevY - rawY)))
              : 0;
          endPos = {
            x: clampX(prevX + (rawX - prevX) * frac),
            y: minTunnelY,
            z: clampZ(prevZ + (rawZ - prevZ) * frac),
          };
          actualTunnelDist = Math.hypot(
            endPos.x - entryPos.x,
            endPos.y - entryPos.y,
            endPos.z - entryPos.z,
          );
          break;
        }

        const curPt: Vec3 = { x: rawX, y: rawY, z: rawZ };
        const tunnelCritterHit = findCritterCollision(
          critters,
          { x: prevX, y: prevY, z: prevZ },
          curPt,
          params.shooterId,
          durationSec + 1.0,
        );
        if (tunnelCritterHit !== null) {
          endPos = { ...tunnelCritterHit.hitPos };
          actualTunnelDist = Math.hypot(
            endPos.x - entryPos.x,
            endPos.y - entryPos.y,
            endPos.z - entryPos.z,
          );
          break;
        }

        const solidHere = world.isSolid(rawX, rawY, rawZ);
        if (solidHere) {
          enteredSolid = true;
        } else if (enteredSolid && clampedD >= 0.5) {
          // Exited the far side of the drilled wall -> detonate right outside!
          endPos = curPt;
          actualTunnelDist = clampedD;
          break;
        }

        endPos = curPt;
        actualTunnelDist = clampedD;
        prevX = rawX;
        prevY = rawY;
        prevZ = rawZ;
      }

      if (actualTunnelDist > 0.05) {
        const tunnelSteps = 6;
        for (let i = 1; i <= tunnelSteps; i++) {
          const f = i / tunnelSteps;
          path.push({
            x: entryPos.x + (endPos.x - entryPos.x) * f,
            y: entryPos.y + (endPos.y - entryPos.y) * f,
            z: entryPos.z + (endPos.z - entryPos.z) * f,
          });
        }
        const actualDur = tunnelDuration * (actualTunnelDist / maxTunnelDist);
        durationSec = Number((durationSec + actualDur).toFixed(4));

        const capsuleOp: CarveOp = {
          shape: "capsule",
          center: entryPos,
          end: endPos,
          radius: Number((1.25 * carveMult).toFixed(4)),
        };
        carveOps.push(capsuleOp);
      }
    }

    const detonateOp: CarveOp = {
      shape: "sphere",
      center: endPos,
      radius: Number((gadget.carveRadius * carveMult).toFixed(4)),
    };
    carveOps.push(detonateOp);
    impacts.push({
      time: durationSec,
      position: endPos,
      carveOp: detonateOp,
      damageRadius: detonateOp.radius * 1.5,
      baseDamage: gadget.baseDamage,
      knockback: gadget.knockback,
    });
  } else if (params.gadgetId === "spore_burst") {
    const count = gadget.subSporeCount ?? 5;
    const spreadRadius = 2.4 * mapCarveScale;
    const splitTime = durationSec;
    for (let i = 0; i < count; i++) {
      const angle = (i * Math.PI * 2) / count;
      const sx = clampX(impactPos.x + Math.cos(angle) * spreadRadius);
      const sz = clampZ(impactPos.z + Math.sin(angle) * spreadRadius);
      const localY = resolveLocalScatterSurfaceY(
        world,
        sx,
        sz,
        impactPos.y,
        waterLevel,
        12.0,
      );
      const hitLand = localY !== null;
      const sy = hitLand ? localY + 0.1 : waterLevel;
      const subPos: Vec3 = { x: sx, y: sy, z: sz };
      const subCarve: CarveOp | null = hitLand
        ? {
            shape: "sphere",
            center: subPos,
            radius: Number((gadget.carveRadius * 0.65 * carveMult).toFixed(4)),
          }
        : null;
      if (subCarve) {
        carveOps.push(subCarve);
      }
      impacts.push({
        time: Number(
          (
            splitTime +
            SCATTER_BOMB_SPLIT_BASE_SEC +
            i * SCATTER_BOMB_SPLIT_STAGGER_SEC
          ).toFixed(4),
        ),
        position: subPos,
        carveOp: subCarve,
        damageRadius: 2.9 * mapCarveScale,
        baseDamage: gadget.baseDamage,
        knockback: gadget.knockback,
        isSubSpore: true,
      });
    }
    durationSec = Number(
      (
        splitTime +
        SCATTER_BOMB_SPLIT_BASE_SEC +
        Math.max(0, count - 1) * SCATTER_BOMB_SPLIT_STAGGER_SEC
      ).toFixed(4),
    );
  } else if (params.gadgetId === "napalm_bomb") {
    const impactTime = durationSec;
    const primaryRadius = Number((gadget.carveRadius * carveMult).toFixed(4));
    const primaryCarve: CarveOp = {
      shape: "sphere",
      center: { ...impactPos },
      radius: primaryRadius,
    };
    carveOps.push(primaryCarve);
    impacts.push({
      time: impactTime,
      position: { ...impactPos },
      carveOp: primaryCarve,
      damageRadius: Math.max(4.6, primaryRadius * 1.6),
      baseDamage: gadget.baseDamage,
      knockback: gadget.knockback,
      impactKind: "napalm",
    });

    const subCount = gadget.subSporeCount ?? 6;
    const baseAngle = Math.atan2(horizDirZ, horizDirX);
    const fanAngles = [-0.55, 0.55, -0.22, 0.22, -0.82, 0.82];
    const fanDists = [2.2, 2.2, 3.8, 3.8, 5.2, 5.2];
    const subRadius = Number((2.1 * carveMult).toFixed(4));
    for (let i = 0; i < subCount; i++) {
      const ang = baseAngle + (fanAngles[i % fanAngles.length] ?? 0);
      const dist = (fanDists[i % fanDists.length] ?? 3.0) * mapCarveScale;
      const sx = clampX(impactPos.x + Math.cos(ang) * dist);
      const sz = clampZ(impactPos.z + Math.sin(ang) * dist);
      const localY = resolveLocalScatterSurfaceY(
        world,
        sx,
        sz,
        impactPos.y,
        waterLevel,
        7.5,
      );
      const hitLand = localY !== null;
      const sy = hitLand ? localY + 0.1 : waterLevel;
      const subPos: Vec3 = { x: sx, y: sy, z: sz };
      const subCarve: CarveOp | null = hitLand
        ? {
            shape: "sphere",
            center: subPos,
            radius: subRadius,
          }
        : null;
      if (subCarve) {
        carveOps.push(subCarve);
      }
      impacts.push({
        time: Number((impactTime + (i + 1) * 0.11).toFixed(4)),
        position: subPos,
        carveOp: subCarve,
        damageRadius: 4.4,
        baseDamage: Math.round(gadget.baseDamage * 0.86),
        knockback: 9,
        isSubSpore: true,
        impactKind: "napalm",
      });
    }
    durationSec = Number((impactTime + subCount * 0.11).toFixed(4));
  } else if (params.gadgetId === "thunder_barrage") {
    const impactTime = durationSec;
    const offsets = [-6, -3, 0, 3, 6];
    const boltRadius = Number((2.7 * carveMult).toFixed(4));
    for (let i = 0; i < offsets.length; i++) {
      const offset = (offsets[i] ?? 0) * mapCarveScale;
      const sx = clampX(impactPos.x + horizDirX * offset);
      const sz = clampZ(impactPos.z + horizDirZ * offset);
      const surfY = world.getSurfaceY(sx, sz);
      const hitLand = surfY !== null && surfY > waterLevel;
      const sy = hitLand ? surfY + 0.1 : waterLevel;
      const boltPos: Vec3 = { x: sx, y: sy, z: sz };
      const boltCarve: CarveOp | null = hitLand
        ? {
            shape: "sphere",
            center: boltPos,
            radius: boltRadius,
          }
        : null;
      if (boltCarve) {
        carveOps.push(boltCarve);
      }
      impacts.push({
        time: Number((impactTime + i * 0.14).toFixed(4)),
        position: boltPos,
        carveOp: boltCarve,
        damageRadius: 5.2,
        baseDamage: gadget.baseDamage,
        knockback: 14,
        impactKind: "lightning",
      });
    }
    durationSec = Number(
      (impactTime + (offsets.length - 1) * 0.14).toFixed(4),
    );
  } else if (params.gadgetId === "meteor_swarm") {
    const impactTime = durationSec;
    const meteorCount = 7;
    const maxRadius = world.mapScale === "grand" ? 10.5 : 7.5;
    const goldenAngle = 2.399963229728653;
    const meteorRadius = Number((3.1 * carveMult).toFixed(4));
    for (let i = 0; i < meteorCount; i++) {
      const r = i === 0 ? 0 : maxRadius * Math.sqrt(i / (meteorCount - 1));
      const ang = i * goldenAngle;
      const sx = clampX(impactPos.x + Math.cos(ang) * r);
      const sz = clampZ(impactPos.z + Math.sin(ang) * r);
      const surfY = world.getSurfaceY(sx, sz);
      const hitLand = surfY !== null && surfY > waterLevel;
      const sy = hitLand ? surfY + 0.1 : waterLevel;
      const meteorPos: Vec3 = { x: sx, y: sy, z: sz };
      const meteorCarve: CarveOp | null = hitLand
        ? {
            shape: "sphere",
            center: meteorPos,
            radius: meteorRadius,
          }
        : null;
      if (meteorCarve) {
        carveOps.push(meteorCarve);
      }
      impacts.push({
        time: Number((impactTime + i * 0.13).toFixed(4)),
        position: meteorPos,
        carveOp: meteorCarve,
        damageRadius: 5.8,
        baseDamage: gadget.baseDamage,
        knockback: 16,
        impactKind: "meteor",
      });
    }
    durationSec = Number(
      (impactTime + (meteorCount - 1) * 0.13).toFixed(4),
    );
  } else if (params.gadgetId === "singularity_rift") {
    const impactTime = durationSec;
    const novaTime = Number((impactTime + 0.55).toFixed(4));
    const novaCarve: CarveOp = {
      shape: "sphere",
      center: { ...impactPos },
      radius: Number((4.8 * carveMult).toFixed(4)),
    };
    carveOps.push(novaCarve);
    impacts.push({
      time: impactTime,
      position: { ...impactPos },
      carveOp: null,
      damageRadius: 11.5,
      baseDamage: Math.round(gadget.baseDamage * 0.265),
      knockback: -20,
      isPull: true,
      impactKind: "singularity",
    });
    impacts.push({
      time: novaTime,
      position: { ...impactPos },
      carveOp: novaCarve,
      damageRadius: 10.5,
      baseDamage: gadget.baseDamage,
      knockback: 22,
      impactKind: "singularity",
    });
    durationSec = novaTime;
  } else if (params.gadgetId === "acorn_nuke") {
    const nukeRadius = Number(Math.min(9.5, 7.5 * carveMult).toFixed(4));
    const nukeCarve: CarveOp = {
      shape: "sphere",
      center: { ...impactPos },
      radius: nukeRadius,
    };
    carveOps.push(nukeCarve);
    impacts.push({
      time: durationSec,
      position: { ...impactPos },
      carveOp: nukeCarve,
      damageRadius: world.mapScale === "grand" ? 18.5 : 14.5,
      baseDamage: gadget.baseDamage,
      knockback: 28,
      impactKind: "nuke",
    });
  } else {
    const isPull = params.gadgetId === "gravity_mine";
    const carveRadius = Number((gadget.carveRadius * carveMult).toFixed(4));
    const carveOp: CarveOp = {
      shape: "sphere",
      center: impactPos,
      radius: carveRadius,
    };
    carveOps.push(carveOp);

    const damageRadius = isPull
      ? Math.max(4.5, carveRadius * 2.2)
      : params.gadgetId === "shock_magnet"
        ? Math.max(3.8, carveRadius * 2.2)
        : Math.max(3.5, carveRadius * 1.45);

    impacts.push({
      time: durationSec,
      position: impactPos,
      carveOp,
      damageRadius,
      baseDamage: gadget.baseDamage,
      knockback: Math.abs(gadget.knockback),
      ...(isPull ? { isPull: true } : {}),
    });
  }

  // --- 4. Twin Shoulder Pod bonus mini-dart on direct enemy hits ---
  if (shooterStats.bonusMiniDart && impacts.length > 0) {
    const centerImpact =
      params.gadgetId === "thunder_barrage"
        ? (impacts[2] ?? impacts[0])
        : params.gadgetId === "singularity_rift"
          ? (impacts[1] ?? impacts[0])
          : impacts[0];
    if (centerImpact) {
      const checkPositions: Vec3[] =
        params.gadgetId === "spore_burst"
          ? [impactPos, centerImpact.position]
          : [centerImpact.position];
      const checkRadius = Math.min(2.0, centerImpact.damageRadius);
      let triggerPos: Vec3 | null = null;
      for (const probePos of checkPositions) {
        const directHit = critters.some((c) => {
          if (!c.alive || c.id === params.shooterId) return false;
          const d = Math.hypot(
            c.position.x - probePos.x,
            c.position.y + CRITTER_HEIGHT_CENTER - probePos.y,
            c.position.z - probePos.z,
          );
          return d <= checkRadius;
        });
        if (directHit) {
          triggerPos = probePos;
          break;
        }
      }
      if (triggerPos) {
        const miniCarve: CarveOp = {
          shape: "sphere",
          center: { ...triggerPos },
          radius: Number((1.0 * carveMult).toFixed(4)),
        };
        carveOps.push(miniCarve);
        impacts.push({
          time: Number((durationSec + 0.08).toFixed(4)),
          position: { ...triggerPos },
          carveOp: miniCarve,
          damageRadius: 2.0,
          baseDamage: 12,
          knockback: 3,
        });
      }
    }
  }

  // --- 5. Resolve damage, Aegis Crest shield, knockback, fall damage & post-carve settling ---
  const hits: CritterHitResult[] = [];
  const hasPullThenBlast =
    impacts.length >= 2 &&
    impacts[0]?.isPull === true &&
    impacts.slice(1).some((imp) => !imp.isPull);
  const EMPTY_CARVE_OPS: readonly CarveOp[] = [];

  const clampKbVel = (vel: Vec3): void => {
    const spd = Math.hypot(vel.x, vel.y, vel.z);
    if (spd > MAX_KB_SPEED) {
      const s = MAX_KB_SPEED / spd;
      vel.x *= s;
      vel.y *= s;
      vel.z *= s;
    }
  };

  for (const critter of critters) {
    if (!critter.alive) continue;
    const targetStats = computeCritterStats(critter.species, critter.equipped);
    const targetApex = critter.apex ?? targetStats.apex;
    const bastionMult = targetApex === "bastion_tank" ? 0.9 : 1.0;
    const openingGuarded =
      critter.actedThisRound === false && critter.id !== params.shooterId;
    const guardDmgMult = openingGuarded ? OPENING_GUARD_DAMAGE_MULT : 1.0;
    const guardKbMult = openingGuarded ? OPENING_GUARD_KNOCKBACK_MULT : 1.0;
    const perfectMult = params.perfectLaunch ? PERFECT_LAUNCH_DAMAGE_MULT : 1.0;
    let remainingShield = critter.roundShieldRemaining;
    let totalDamage = 0;
    let shieldAbsorbed = false;
    let shieldHitsAbsorbed = 0;
    let affected = false;
    let critterDirectHit = false;
    let subHitCount = 0;

    const evalImpactsAt = (
      evalPos: Vec3,
      stageImpacts: readonly ImpactEvent[],
      outKbVel: Vec3,
    ): boolean => {
      let stageAffected = false;
      const centerY = evalPos.y + CRITTER_HEIGHT_CENTER;
      for (const imp of stageImpacts) {
        const dx = evalPos.x - imp.position.x;
        const dy = centerY - imp.position.y;
        const dz = evalPos.z - imp.position.z;
        const dist = Math.hypot(dx, dy, dz);
        if (dist > imp.damageRadius) continue;

        stageAffected = true;
        affected = true;
        let falloff: number;
        if (dist <= DIRECT_HIT_RADIUS_M) {
          falloff = 1.0;
          critterDirectHit = true;
        } else {
          const span = Math.max(0.01, imp.damageRadius - DIRECT_HIT_RADIUS_M);
          const t = Math.max(
            0,
            Math.min(1, (dist - DIRECT_HIT_RADIUS_M) / span),
          );
          falloff = 0.22 + 0.68 * (1 - t) * (1 - t);
        }
        const isMultiHitSub =
          imp.isSubSpore === true ||
          imp.impactKind === "lightning" ||
          imp.impactKind === "meteor";
        const overlapMult = isMultiHitSub ? Math.pow(0.65, subHitCount) : 1.0;
        const shotDist = Math.hypot(
          imp.position.x - params.origin.x,
          imp.position.y - params.origin.y,
          imp.position.z - params.origin.z,
        );
        const sniperMult =
          shooterApex === "siege_sniper" &&
          shotDist >= SIEGE_SNIPER_MIN_RANGE_M
            ? 1.1
            : 1.0;
        let dmg = Math.round(
          imp.baseDamage *
            falloff *
            overlapMult *
            damageMult *
            sniperMult *
            perfectMult *
            guardDmgMult *
            bastionMult,
        );

        if (remainingShield > 0 && dmg > 0) {
          remainingShield -= 1;
          shieldAbsorbed = true;
          shieldHitsAbsorbed += 1;
          dmg = 0;
        } else if (isMultiHitSub && dmg > 0) {
          subHitCount += 1;
        }
        totalDamage += dmg;

        const kbMag =
          Math.abs(imp.knockback) *
          falloff *
          (1 - targetStats.knockbackResist) *
          guardKbMult;
        if (kbMag > 0.01) {
          const rawDir: Vec3 = imp.isPull
            ? { x: -dx, y: Math.max(0.35, -dy + 0.4), z: -dz }
            : dist < 0.05
              ? { x: 0, y: 1, z: 0 }
              : { x: dx, y: Math.max(0.35, dy + 0.45), z: dz };
          const kbDir = safeNormalizeVec3(rawDir) ?? { x: 0, y: 1, z: 0 };
          outKbVel.x += kbDir.x * kbMag;
          outKbVel.y += kbDir.y * kbMag;
          outKbVel.z += kbDir.z * kbMag;
        }
      }
      return stageAffected;
    };

    if (hasPullThenBlast) {
      const pullImpacts = impacts.filter((imp) => imp.isPull);
      const blastImpacts = impacts.filter((imp) => !imp.isPull);
      let workingPos: Vec3 = { ...critter.position };
      const pullVel: Vec3 = { x: 0, y: 0, z: 0 };
      const pulled = evalImpactsAt(workingPos, pullImpacts, pullVel);
      let drownedInPull = false;

      if (pulled) {
        clampKbVel(pullVel);
        const pullSettled = settleCritterPosition(
          world,
          EMPTY_CARVE_OPS,
          workingPos,
          pullVel,
          waterLevel,
        );
        workingPos = pullSettled.position;
        drownedInPull = pullSettled.drowned;
        if (!drownedInPull) {
          totalDamage += computeFallDamage(
            pullSettled.fallDrop,
            targetStats.fallDamageResist,
          );
        }
      }

      if (drownedInPull) {
        // Still evaluate Stage-2 nova so Water Rescue targets take full singularity blast damage
        const stage2Vel: Vec3 = { x: 0, y: 0, z: 0 };
        evalImpactsAt(workingPos, blastImpacts, stage2Vel);
        hits.push({
          critterId: critter.id,
          damage: totalDamage,
          shieldAbsorbed,
          ...(shieldHitsAbsorbed > 0 ? { shieldHitsAbsorbed } : {}),
          ...(openingGuarded && affected ? { openingGuarded: true } : {}),
          ...(critterDirectHit ? { directHit: true } : {}),
          ...(params.perfectLaunch && affected ? { perfectLaunch: true } : {}),
          knockbackVelocity: pullVel,
          newPosition: workingPos,
          newHp: 0,
          drowned: true,
          knockedOut: true,
        });
        continue;
      }

      const blastVel: Vec3 = { x: 0, y: 0, z: 0 };
      const blasted = evalImpactsAt(workingPos, blastImpacts, blastVel);
      const floorCarved = !isSolidAfterCarves(
        world,
        carveOps,
        workingPos.x,
        workingPos.y - 0.35,
        workingPos.z,
      );

      if (!affected && !floorCarved) {
        continue;
      }

      clampKbVel(blastVel);
      const settled = settleCritterPosition(
        world,
        carveOps,
        workingPos,
        blastVel,
        waterLevel,
      );
      totalDamage += computeFallDamage(
        settled.fallDrop,
        targetStats.fallDamageResist,
      );
      const newHp = settled.drowned ? 0 : Math.max(0, critter.hp - totalDamage);
      hits.push({
        critterId: critter.id,
        damage: totalDamage,
        shieldAbsorbed,
        ...(shieldHitsAbsorbed > 0 ? { shieldHitsAbsorbed } : {}),
        ...(openingGuarded && affected ? { openingGuarded: true } : {}),
        ...(critterDirectHit ? { directHit: true } : {}),
        ...(params.perfectLaunch && affected ? { perfectLaunch: true } : {}),
        knockbackVelocity: blasted ? blastVel : pullVel,
        newPosition: settled.position,
        newHp,
        drowned: settled.drowned,
        knockedOut: newHp <= 0 || settled.drowned,
      });
      continue;
    }

    const kbVel: Vec3 = { x: 0, y: 0, z: 0 };
    evalImpactsAt(critter.position, impacts, kbVel);

    // Even if outside damageRadius, check if terrain directly underfoot was carved out
    const floorCarved = !isSolidAfterCarves(
      world,
      carveOps,
      critter.position.x,
      critter.position.y - 0.35,
      critter.position.z,
    );

    if (!affected && !floorCarved) {
      continue;
    }

    clampKbVel(kbVel);
    const settled = settleCritterPosition(
      world,
      carveOps,
      critter.position,
      kbVel,
      waterLevel,
    );
    const fallDmg = computeFallDamage(
      settled.fallDrop,
      targetStats.fallDamageResist,
    );
    totalDamage += fallDmg;
    const newHp = settled.drowned ? 0 : Math.max(0, critter.hp - totalDamage);
    hits.push({
      critterId: critter.id,
      damage: totalDamage,
      shieldAbsorbed,
      ...(shieldHitsAbsorbed > 0 ? { shieldHitsAbsorbed } : {}),
      ...(openingGuarded && affected ? { openingGuarded: true } : {}),
      ...(critterDirectHit ? { directHit: true } : {}),
      ...(params.perfectLaunch && affected ? { perfectLaunch: true } : {}),
      knockbackVelocity: kbVel,
      newPosition: settled.position,
      newHp,
      drowned: settled.drowned,
      knockedOut: newHp <= 0 || settled.drowned,
    });
  }

  const primaryImpactPos = impacts[0]?.position ?? impactPos;
  const shotDistanceM = Number(
    Math.hypot(
      primaryImpactPos.x - params.origin.x,
      primaryImpactPos.y - params.origin.y,
      primaryImpactPos.z - params.origin.z,
    ).toFixed(2),
  );
  const nonShooterHits = hits.filter(
    (h) =>
      h.critterId !== params.shooterId &&
      (h.damage > 0 || h.drowned || h.shieldAbsorbed),
  );
  const trickshotTags: TrickshotTag[] = [];
  if (nonShooterHits.length > 0) {
    const longShotThreshold = world.mapScale === "grand" ? 48.0 : 24.0;
    if (shotDistanceM >= longShotThreshold) {
      trickshotTags.push("long_shot");
    }
    if (nonShooterHits.length >= 2) {
      trickshotTags.push("multi_hit");
    }
    if (nonShooterHits.some((h) => h.drowned)) {
      trickshotTags.push("ring_out");
    }
    if (params.gadgetId === "spore_burst" && bounced) {
      trickshotTags.push("bank_shot");
    }
    if (
      params.perfectLaunch === true &&
      nonShooterHits.some((h) => h.directHit === true)
    ) {
      trickshotTags.push("perfect_direct");
    }
    const hitAirborne = nonShooterHits.some((h) => {
      const orig = critters.find((c) => c.id === h.critterId);
      if (!orig) return false;
      return !world.isSolid(orig.position.x, orig.position.y - 0.8, orig.position.z);
    });
    if (hitAirborne) {
      trickshotTags.push("air_shot");
    }
  }

  return {
    path,
    durationSec,
    impacts,
    carveOps,
    hits,
    shotDistanceM,
    ...(trickshotTags.length > 0 ? { trickshotTags } : {}),
  };
}

/** Resolved Vine Grapple target hit along an aim ray (either an Evo Pod pull or a terrain anchor). */
export interface GrapplePreviewHit {
  readonly target: Vec3;
  readonly isPod: boolean;
}

/**
 * Find the closest uncollected Evo Pod within `reach` along a Vine Grapple aim ray
 * (`proj > 0.5 && proj <= reach`, perpendicular distance `<= 1.6m`) that is not occluded by solid rock.
 */
export function findRayGrapplePod(
  world: SdfWorld,
  origin: Vec3,
  direction: Vec3,
  reach: number,
  evoPods: readonly EvoPodState[],
): EvoPodState | null {
  if (!isFiniteVec3(origin) || !Number.isFinite(reach) || reach <= 0) {
    return null;
  }
  const normDir = safeNormalizeVec3(direction);
  if (!normDir) {
    return null;
  }

  let bestPod: EvoPodState | null = null;
  let bestDist = Infinity;

  for (const pod of evoPods) {
    if (pod.collected) continue;
    const dx = pod.position.x - origin.x;
    const dy = pod.position.y - origin.y;
    const dz = pod.position.z - origin.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > reach) continue;

    const proj = dx * normDir.x + dy * normDir.y + dz * normDir.z;
    if (proj <= 0.5 || proj > reach) continue;

    const closestX = origin.x + normDir.x * proj;
    const closestY = origin.y + normDir.y * proj;
    const closestZ = origin.z + normDir.z * proj;
    const perpDist = Math.hypot(
      pod.position.x - closestX,
      pod.position.y - closestY,
      pod.position.z - closestZ,
    );
    if (perpDist > 1.6) continue;

    let occluded = false;
    const maxSample = proj - 0.6;
    for (let s = 0.8; s <= maxSample; s += 0.5) {
      const px = origin.x + normDir.x * s;
      const py = origin.y + normDir.y * s;
      const pz = origin.z + normDir.z * s;
      if (world.isSolid(px, py, pz)) {
        occluded = true;
        break;
      }
    }
    if (occluded) continue;

    if (dist < bestDist) {
      bestDist = dist;
      bestPod = pod;
    }
  }

  return bestPod;
}

/**
 * Pure shared Vine Grapple raycast resolver shared by MatchEngine and client preview.
 * Prioritizes unoccluded uncollected Evo Pods along the ray (`isPod: true`), otherwise resolves
 * cliff-climb or downward cliff-rappel (`normDir.y < -0.15`) terrain destinations (`isPod: false`).
 */
export function sampleGrappleTarget(
  world: SdfWorld,
  origin: Vec3,
  direction: Vec3,
  reach: number,
  waterLevel: number,
  evoPods?: readonly EvoPodState[],
): GrapplePreviewHit | null {
  if (!isFiniteVec3(origin) || !Number.isFinite(reach) || reach <= 0) {
    return null;
  }
  const normDir = safeNormalizeVec3(direction);
  if (!normDir) {
    return null;
  }

  if (evoPods && evoPods.length > 0) {
    const pod = findRayGrapplePod(world, origin, normDir, reach, evoPods);
    if (pod) {
      return { target: { ...pod.position }, isPod: true };
    }
  }

  let lastAirX = origin.x;
  let lastAirY = origin.y;
  let lastAirZ = origin.z;
  for (let d = 1.0; d <= reach; d += 0.5) {
    const px = origin.x + normDir.x * d;
    const py = origin.y + normDir.y * d;
    const pz = origin.z + normDir.z * d;
    if (world.isSolid(px, py, pz)) {
      const surfY = world.getSurfaceY(px, pz);
      let destination: Vec3;
      if (normDir.y < -0.15) {
        let rappelY: number | null = null;
        const startScan = lastAirY + 0.35;
        const minScan = Math.max(waterLevel + 0.2, lastAirY - 6.5);
        for (let sy = startScan; sy >= minScan; sy -= 0.25) {
          if (
            !world.isSolid(lastAirX, sy + 0.25, lastAirZ) &&
            world.isSolid(lastAirX, sy - 0.1, lastAirZ)
          ) {
            rappelY = sy + 0.1;
            break;
          }
        }
        if (rappelY !== null) {
          destination = { x: lastAirX, y: rappelY, z: lastAirZ };
        } else if (surfY !== null && surfY <= py + 1.5) {
          destination = { x: px, y: surfY + 0.1, z: pz };
        } else {
          destination = {
            x: lastAirX,
            y: Math.max(waterLevel + 0.3, lastAirY),
            z: lastAirZ,
          };
        }
      } else if (surfY !== null && surfY <= py + 3.4) {
        destination = { x: px, y: surfY + 0.1, z: pz };
      } else {
        destination = { x: lastAirX, y: lastAirY + 0.15, z: lastAirZ };
      }
      return { target: destination, isPod: false };
    }
    lastAirX = px;
    lastAirY = py;
    lastAirZ = pz;
  }

  return null;
}
