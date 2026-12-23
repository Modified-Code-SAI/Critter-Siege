import {
  BOSS_BODY_CENTER_Y,
  BOSS_TURRET_RADIUS,
  clamp,
  getArcPresetPitch,
  getBossTurretPositions,
  isEnemyCritter,
  sampleBridgeSupport,
  sampleWatchtowerSupport,
  type BallisticArcMode,
  type BossState,
  type CritterState,
  type DestructibleBridgeState,
  type EvoPodState,
  type GadgetId,
  type GameMode,
  type SdfWorld,
  type Vec3,
  type WatchtowerAnchor,
} from "@critter/shared";

/** Result of resolving a Tabletop cursor ray against rivals, Boss weakpoints, Evo Pods, terrain SDF, or water plane. */
export interface TabletopCursorTarget {
  readonly point: Vec3;
  readonly hoveredEnemyId: string | null;
  readonly hoveredEnemyName: string | null;
  readonly hoveredPod: boolean;
  readonly hitTerrain: boolean;
  readonly hoveredBoss?: boolean;
  readonly hoveredBossPart?: "carapace" | "turret_left" | "turret_right";
}

/** Input parameters for {@link resolveTabletopCursorTarget}. */
export interface TabletopCursorTargetParams {
  readonly world: SdfWorld;
  readonly rayOrigin: Vec3;
  readonly rayDir: Vec3;
  readonly fallbackPlaneY: number;
  readonly critters: readonly CritterState[];
  readonly localPlayerId: string | null;
  readonly selectedGadget: GadgetId;
  readonly mode?: GameMode;
  readonly livePositions?: ReadonlyMap<string, Vec3>;
  readonly evoPods?: readonly EvoPodState[];
  readonly localOrigin?: Vec3;
  readonly grappleReach?: number;
  /** Enable or disable 2.2m rival ray snap-assist (defaults to `true`). */
  readonly snapAssist?: boolean;
  readonly boss?: BossState | null;
  readonly bridges?: readonly DestructibleBridgeState[];
  readonly watchtowers?: readonly WatchtowerAnchor[];
}

/** Result of sphere-tracing a cursor ray against the island SDF or fallback horizontal plane. */
export interface SdfRaymarchHit {
  readonly point: Vec3;
  readonly hitTerrain: boolean;
}

const ENEMY_RAY_SNAP_RADIUS_M = 2.2;
const POD_RAY_SNAP_RADIUS_M = 1.8;
const CRITTER_CENTER_OFFSET_Y = 0.7;
const CRITTER_LOCK_OFFSET_Y = 0.4;
const RAY_TIE_EPSILON = 1e-4;
const MAX_RAYMARCH_STEPS = 96;
const MIN_RAYMARCH_STEP_M = 0.25;
const RAYMARCH_SDF_SCALE = 0.85;
const BISECTION_STEPS = 4;
const MAX_PLANE_FALLBACK_DIST = 500;
const HORIZON_FALLBACK_DIST = 64;
const BURROW_DIRECT_RANGE_M = 45.0;

function isFiniteCoord(v: Vec3): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

/**
 * Pure, allocation-minimal SDF sphere-tracing against the sculpted island density grid.
 * Intersects the ray with the world AABB, marches with adaptive SDF steps + 4 bisection
 * refinements on hit, and falls back cleanly to the horizontal plane `y = fallbackPlaneY`
 * when pointing over ocean or sky.
 */
export function raymarchSdfSurface(
  world: SdfWorld,
  rayOrigin: Vec3,
  rayDir: Vec3,
  fallbackPlaneY: number,
  bridges?: readonly DestructibleBridgeState[],
  watchtowers?: readonly WatchtowerAnchor[],
): SdfRaymarchHit | null {
  if (!isFiniteCoord(rayOrigin) || !isFiniteCoord(rayDir)) {
    return null;
  }
  const dirLen = Math.hypot(rayDir.x, rayDir.y, rayDir.z);
  if (!Number.isFinite(dirLen) || dirLen <= 1e-6) {
    return null;
  }

  const ox = rayOrigin.x;
  const oy = rayOrigin.y;
  const oz = rayOrigin.z;
  const dx = rayDir.x / dirLen;
  const dy = rayDir.y / dirLen;
  const dz = rayDir.z / dirLen;

  const safeFallbackY = Number.isFinite(fallbackPlaneY) ? fallbackPlaneY : 1.5;

  // Slab ray-AABB intersection with [0..worldWidth] x [0..worldHeight] x [0..worldDepth]
  let tMin = 0;
  let tMax = MAX_PLANE_FALLBACK_DIST;

  const axes: readonly [number, number, number][] = [
    [ox, dx, world.worldWidth],
    [oy, dy, world.worldHeight],
    [oz, dz, world.worldDepth],
  ];
  let hitsBox = true;
  for (let i = 0; i < axes.length; i++) {
    const axis = axes[i];
    if (!axis) continue;
    const [o, d, maxBound] = axis;
    if (Math.abs(d) <= 1e-8) {
      if (o < 0 || o > maxBound) {
        hitsBox = false;
        break;
      }
    } else {
      const invD = 1 / d;
      let t0 = (0 - o) * invD;
      let t1 = (maxBound - o) * invD;
      if (t0 > t1) {
        const tmp = t0;
        t0 = t1;
        t1 = tmp;
      }
      if (t0 > tMin) tMin = t0;
      if (t1 < tMax) tMax = t1;
      if (tMin > tMax) {
        hitsBox = false;
        break;
      }
    }
  }

  if (hitsBox && tMax > 0) {
    let t = Math.max(0, tMin);
    let prevT = t;
    for (let stepIdx = 0; stepIdx < MAX_RAYMARCH_STEPS && t <= tMax; stepIdx++) {
      const px = ox + dx * t;
      const py = oy + dy * t;
      const pz = oz + dz * t;
      const bridgeSup =
        bridges && bridges.length > 0
          ? sampleBridgeSupport(px, pz, bridges, py + 0.45)
          : null;
      if (bridgeSup && Math.abs(py - bridgeSup.y) <= 0.45) {
        return {
          point: { x: px, y: bridgeSup.y, z: pz },
          hitTerrain: true,
        };
      }
      const towerSup =
        watchtowers && watchtowers.length > 0
          ? sampleWatchtowerSupport(px, pz, watchtowers, py + 0.45)
          : null;
      if (towerSup && Math.abs(py - towerSup.y) <= 0.45) {
        return {
          point: { x: px, y: towerSup.y, z: pz },
          hitTerrain: true,
        };
      }
      const sdf = world.sample(px, py, pz);
      if (sdf <= 0) {
        let hitT = t;
        if (stepIdx > 0 && t > prevT) {
          let lo = prevT;
          let hi = t;
          for (let b = 0; b < BISECTION_STEPS; b++) {
            const mid = (lo + hi) * 0.5;
            const mSdf = world.sample(
              ox + dx * mid,
              oy + dy * mid,
              oz + dz * mid,
            );
            if (mSdf <= 0) {
              hi = mid;
            } else {
              lo = mid;
            }
          }
          hitT = (lo + hi) * 0.5;
        }
        return {
          point: {
            x: ox + dx * hitT,
            y: oy + dy * hitT,
            z: oz + dz * hitT,
          },
          hitTerrain: true,
        };
      }
      prevT = t;
      t += Math.max(MIN_RAYMARCH_STEP_M, sdf * RAYMARCH_SDF_SCALE);
    }
  }

  // Fallback to horizontal ocean / ground reference plane y = fallbackPlaneY
  if (Math.abs(dy) > 1e-5) {
    const tPlane = (safeFallbackY - oy) / dy;
    if (tPlane > 0 && tPlane <= MAX_PLANE_FALLBACK_DIST) {
      return {
        point: {
          x: ox + dx * tPlane,
          y: safeFallbackY,
          z: oz + dz * tPlane,
        },
        hitTerrain: false,
      };
    }
  }

  // Gentle horizon projection when aiming slightly upward above the island rim
  const horizLen = Math.hypot(dx, dz);
  if (horizLen > 1e-4) {
    return {
      point: {
        x: ox + (dx / horizLen) * HORIZON_FALLBACK_DIST,
        y: safeFallbackY,
        z: oz + (dz / horizLen) * HORIZON_FALLBACK_DIST,
      },
      hitTerrain: false,
    };
  }

  return null;
}

/**
 * Resolve a Tabletop mouse cursor ray into a 3D world aim point with generous snap-assist
 * onto living rivals (`2.2m`, excluding local and 2v2 allies), uncollected Evo Pods (`1.8m`
 * when `vine_grapple` is equipped), or sculpted SDF terrain / ocean plane fallback.
 */
export function resolveTabletopCursorTarget(
  params: TabletopCursorTargetParams,
): TabletopCursorTarget | null {
  if (!isFiniteCoord(params.rayOrigin) || !isFiniteCoord(params.rayDir)) {
    return null;
  }
  const dirLen = Math.hypot(params.rayDir.x, params.rayDir.y, params.rayDir.z);
  if (!Number.isFinite(dirLen) || dirLen <= 1e-6) {
    return null;
  }

  const ox = params.rayOrigin.x;
  const oy = params.rayOrigin.y;
  const oz = params.rayOrigin.z;
  const nx = params.rayDir.x / dirLen;
  const ny = params.rayDir.y / dirLen;
  const nz = params.rayDir.z / dirLen;

  const localCritter =
    params.localPlayerId !== null
      ? (params.critters.find((c) => c.id === params.localPlayerId) ?? null)
      : null;
  const effectiveMode: GameMode =
    params.mode ??
    (localCritter?.team !== null && localCritter?.team !== undefined
      ? "2v2"
      : "ffa");

  // 1. Living enemy critter ray snap (2.2m radius, excludes local & 2v2 allies).
  // Skipped when snapAssist is disabled or for vine_grapple (which latches only Evo Pods
  // or solid terrain) so a rival behind a cliff never steals grapple aim away from the ledge/pod.
  if (params.snapAssist !== false && params.selectedGadget !== "vine_grapple") {
    let bestEnemy: { id: string; name: string; pos: Vec3 } | null = null;
    let bestEnemyPerp = Number.POSITIVE_INFINITY;
    let bestEnemyT = Number.POSITIVE_INFINITY;

    for (let i = 0; i < params.critters.length; i++) {
      const c = params.critters[i];
      if (!c || !c.alive || c.id === params.localPlayerId) {
        continue;
      }
      if (localCritter && !isEnemyCritter(localCritter, c, effectiveMode)) {
        continue;
      }
      const pos = params.livePositions?.get(c.id) ?? c.position;
      if (!isFiniteCoord(pos)) {
        continue;
      }

      const vx = pos.x - ox;
      const vy = pos.y + CRITTER_CENTER_OFFSET_Y - oy;
      const vz = pos.z - oz;
      const t = vx * nx + vy * ny + vz * nz;
      if (t <= 0) {
        continue;
      }
      const px = vx - nx * t;
      const py = vy - ny * t;
      const pz = vz - nz * t;
      const perpDist = Math.hypot(px, py, pz);
      if (perpDist <= ENEMY_RAY_SNAP_RADIUS_M) {
        const betterPerp = perpDist < bestEnemyPerp - RAY_TIE_EPSILON;
        const tiedCloser =
          Math.abs(perpDist - bestEnemyPerp) <= RAY_TIE_EPSILON &&
          t < bestEnemyT;
        if (betterPerp || tiedCloser) {
          bestEnemyPerp = perpDist;
          bestEnemyT = t;
          bestEnemy = { id: c.id, name: c.name, pos };
        }
      }
    }

    // Check Stage 4 Ironback Dreadnought carapace + L/R turret snap targets
    let bestBossHit: {
      point: Vec3;
      part: "carapace" | "turret_left" | "turret_right";
      name: string;
      perpDist: number;
      t: number;
    } | null = null;
    if (params.boss && params.boss.alive && localCritter?.team !== "B") {
      const turrets = getBossTurretPositions(params.boss);
      const candidates: Array<{
        center: Vec3;
        snapR: number;
        part: "carapace" | "turret_left" | "turret_right";
        label: string;
      }> = [];
      if (params.boss.leftTurretHp > 0) {
        candidates.push({
          center: turrets.left,
          snapR: BOSS_TURRET_RADIUS + 0.85,
          part: "turret_left",
          label: `${params.boss.name} (Left Turret)`,
        });
      }
      if (params.boss.rightTurretHp > 0) {
        candidates.push({
          center: turrets.right,
          snapR: BOSS_TURRET_RADIUS + 0.85,
          part: "turret_right",
          label: `${params.boss.name} (Right Turret)`,
        });
      }
      candidates.push({
        center: {
          x: params.boss.position.x,
          y: params.boss.position.y + BOSS_BODY_CENTER_Y,
          z: params.boss.position.z,
        },
        snapR: params.boss.radius + 0.85,
        part: "carapace",
        label: params.boss.name,
      });

      for (const cand of candidates) {
        const vx = cand.center.x - ox;
        const vy = cand.center.y - oy;
        const vz = cand.center.z - oz;
        const t = vx * nx + vy * ny + vz * nz;
        if (t <= 0) continue;
        const px = vx - nx * t;
        const py = vy - ny * t;
        const pz = vz - nz * t;
        const perpDist = Math.hypot(px, py, pz);
        if (perpDist <= cand.snapR) {
          const isTurret = cand.part !== "carapace";
          const better =
            !bestBossHit ||
            (isTurret && bestBossHit.part === "carapace") ||
            (isTurret === (bestBossHit.part !== "carapace") &&
              perpDist < bestBossHit.perpDist - RAY_TIE_EPSILON);
          if (better) {
            bestBossHit = {
              point: { ...cand.center },
              part: cand.part,
              name: cand.label,
              perpDist,
              t,
            };
          }
        }
      }
    }

    if (
      bestBossHit &&
      (!bestEnemy || bestBossHit.t < bestEnemyT - RAY_TIE_EPSILON)
    ) {
      return {
        point: bestBossHit.point,
        hoveredEnemyId: params.boss?.id ?? "boss-ironback-dreadnought",
        hoveredEnemyName: bestBossHit.name,
        hoveredPod: false,
        hitTerrain: false,
        hoveredBoss: true,
        hoveredBossPart: bestBossHit.part,
      };
    }

    if (bestEnemy) {
      return {
        point: {
          x: bestEnemy.pos.x,
          y: bestEnemy.pos.y + CRITTER_LOCK_OFFSET_Y,
          z: bestEnemy.pos.z,
        },
        hoveredEnemyId: bestEnemy.id,
        hoveredEnemyName: bestEnemy.name,
        hoveredPod: false,
        hitTerrain: false,
      };
    }
  }

  // 2. Uncollected Evo Pod snap (1.8m radius within grapple reach) for Vine Grapple
  if (
    params.selectedGadget === "vine_grapple" &&
    params.evoPods &&
    params.evoPods.length > 0
  ) {
    const maxReach =
      params.grappleReach !== undefined && Number.isFinite(params.grappleReach)
        ? params.grappleReach
        : null;
    const localOrigin =
      params.localOrigin && isFiniteCoord(params.localOrigin)
        ? params.localOrigin
        : null;

    let bestPodPos: Vec3 | null = null;
    let bestPodPerp = Number.POSITIVE_INFINITY;
    let bestPodT = Number.POSITIVE_INFINITY;

    for (let i = 0; i < params.evoPods.length; i++) {
      const pod = params.evoPods[i];
      if (!pod || pod.collected || !isFiniteCoord(pod.position)) {
        continue;
      }
      if (localOrigin && maxReach !== null) {
        const reachDist = Math.hypot(
          pod.position.x - localOrigin.x,
          pod.position.y - localOrigin.y,
          pod.position.z - localOrigin.z,
        );
        if (reachDist > maxReach + 0.8) {
          continue;
        }
      }

      const vx = pod.position.x - ox;
      const vy = pod.position.y - oy;
      const vz = pod.position.z - oz;
      const t = vx * nx + vy * ny + vz * nz;
      if (t <= 0) {
        continue;
      }
      const px = vx - nx * t;
      const py = vy - ny * t;
      const pz = vz - nz * t;
      const perpDist = Math.hypot(px, py, pz);
      if (perpDist <= POD_RAY_SNAP_RADIUS_M) {
        const betterPerp = perpDist < bestPodPerp - RAY_TIE_EPSILON;
        const tiedCloser =
          Math.abs(perpDist - bestPodPerp) <= RAY_TIE_EPSILON && t < bestPodT;
        if (betterPerp || tiedCloser) {
          bestPodPerp = perpDist;
          bestPodT = t;
          bestPodPos = pod.position;
        }
      }
    }

    if (bestPodPos) {
      return {
        point: { x: bestPodPos.x, y: bestPodPos.y, z: bestPodPos.z },
        hoveredEnemyId: null,
        hoveredEnemyName: null,
        hoveredPod: true,
        hitTerrain: false,
      };
    }
  }

  // 3. Sculpted SDF terrain / bridge / watchtower hit + ocean/ground plane fallback
  const sdfHit = raymarchSdfSurface(
    params.world,
    params.rayOrigin,
    params.rayDir,
    params.fallbackPlaneY,
    params.bridges,
    params.watchtowers,
  );
  if (!sdfHit) {
    return null;
  }

  return {
    point: sdfHit.point,
    hoveredEnemyId: null,
    hoveredEnemyName: null,
    hoveredPod: false,
    hitTerrain: sdfHit.hitTerrain,
  };
}

/**
 * Compute clean yaw and gadget-appropriate elevation pitch from the local critter muzzle
 * toward a resolved 3D Tabletop cursor point:
 * - `vine_grapple`: exact 3D elevation `[-0.85..1.15]` toward hovered ledge or Evo Pod.
 * - `quake_club`: direct cone elevation `[-0.35..0.35]` toward cursor.
 * - `burrow_bore`: direct cliff drill elevation `[-0.45..0.45]` within 45m, or preset flat pitch (`0.12`) when far.
 * - All standard ballistic weapons & Overdrives: clean `FLAT` / `HIGH LOB` preset pitch (`getArcPresetPitch`).
 */
export function computeTabletopGadgetAim(
  origin: Vec3,
  targetPoint: Vec3,
  gadgetId: GadgetId,
  arcMode: BallisticArcMode,
): { yaw: number; pitch: number } {
  const dx = targetPoint.x - origin.x;
  const dy = targetPoint.y - origin.y;
  const dz = targetPoint.z - origin.z;
  const horizDist = Math.hypot(dx, dz);
  const yaw = horizDist > 1e-4 ? Math.atan2(dx, dz) : 0;

  if (gadgetId === "vine_grapple") {
    const rawPitch = Math.atan2(dy, Math.max(0.1, horizDist));
    return { yaw, pitch: clamp(rawPitch, -0.85, 1.15) };
  }

  if (gadgetId === "quake_club") {
    const rawPitch = Math.atan2(dy, Math.max(0.1, horizDist));
    return { yaw, pitch: clamp(rawPitch, -0.35, 0.35) };
  }

  if (gadgetId === "burrow_bore") {
    if (horizDist <= BURROW_DIRECT_RANGE_M) {
      const rawPitch = Math.atan2(dy, Math.max(0.1, horizDist));
      return { yaw, pitch: clamp(rawPitch, -0.45, 0.45) };
    }
    return { yaw, pitch: getArcPresetPitch("direct", "burrow_bore") };
  }

  return { yaw, pitch: getArcPresetPitch(arcMode, gadgetId) };
}
