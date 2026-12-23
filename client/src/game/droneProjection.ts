import * as THREE from "three";
import {
  BOSS_BODY_CENTER_Y,
  BOSS_TURRET_RADIUS,
  clamp,
  getBossTurretPositions,
  isEnemyCritter,
  SPECIES_CATALOG,
  type BossState,
  type CritterState,
  type GameMode,
  type TeamId,
  type Vec3,
} from "@critter/shared";

const EDGE_MARGIN_X = 56;
const EDGE_MARGIN_TOP = 76;
const EDGE_MARGIN_BOTTOM = 86;
const MARKER_HEAD_OFFSET_Y = 2.35;
const CRITTER_CENTER_OFFSET_Y = 0.7;
const CRITTER_LOCK_OFFSET_Y = 0.4;
const DRONE_RAY_SNAP_RADIUS_M = 2.2;
const DRONE_TERRAIN_SNAP_RADIUS_M = 2.6;
const DRONE_RAY_TIE_EPSILON = 1e-4;

const _projVec = new THREE.Vector3();
const _viewVec = new THREE.Vector3();

export interface DronePlayerMarkerData {
  readonly id: string;
  readonly name: string;
  readonly speciesName: string;
  readonly color: string;
  readonly hp: number;
  readonly maxHp: number;
  readonly team: TeamId | null;
  readonly isLocal: boolean;
  readonly isActiveTurn: boolean;
  readonly openingGuarded: boolean;
  readonly distanceMeters: number | null;
  readonly screenX: number;
  readonly screenY: number;
  readonly offscreen: boolean;
  readonly edgeAngleRad: number;
  readonly isBoss?: boolean;
  readonly bossPart?: "carapace" | "turret_left" | "turret_right";
}


/**
 * Project every living critter onto 2D viewport coordinates for Tactical Drone Recon
 * callout pills, clamping behind-camera and out-of-frustum critters cleanly onto the
 * viewport edge with an accurate directional angle.
 */
export function projectDroneMarkers(
  critters: readonly CritterState[],
  localPlayerId: string | null,
  activePlayerId: string | null,
  camera: THREE.Camera,
  viewportWidth: number,
  viewportHeight: number,
  positionOverrides?: ReadonlyMap<string, Vec3>,
  boss?: BossState | null,
  isOccluded?: (pos: Vec3) => boolean,
): DronePlayerMarkerData[] {
  if (
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight) ||
    viewportWidth <= 0 ||
    viewportHeight <= 0
  ) {
    return [];
  }

  camera.updateMatrixWorld();

  const localCritter =
    localPlayerId !== null
      ? (critters.find((c) => c.id === localPlayerId && c.alive) ?? null)
      : null;
  const localPos = localCritter
    ? (positionOverrides?.get(localCritter.id) ?? localCritter.position)
    : null;

  const cx = viewportWidth * 0.5;
  const cy = viewportHeight * 0.5;
  const minX = Math.min(EDGE_MARGIN_X, cx);
  const maxX = Math.max(minX, viewportWidth - EDGE_MARGIN_X);
  const minY = Math.min(EDGE_MARGIN_TOP, cy);
  const maxY = Math.max(minY, viewportHeight - EDGE_MARGIN_BOTTOM);

  const markers: DronePlayerMarkerData[] = [];

  for (let i = 0; i < critters.length; i++) {
    const critter = critters[i];
    if (!critter || !critter.alive) {
      continue;
    }

    const pos = positionOverrides?.get(critter.id) ?? critter.position;
    if (
      !Number.isFinite(pos.x) ||
      !Number.isFinite(pos.y) ||
      !Number.isFinite(pos.z)
    ) {
      continue;
    }

    const isLocal = localPlayerId !== null && critter.id === localPlayerId;
    const isActiveTurn =
      activePlayerId !== null && critter.id === activePlayerId;
    const distanceMeters =
      isLocal || localPos === null
        ? null
        : Math.round(Math.hypot(pos.x - localPos.x, pos.z - localPos.z));

    const worldHeadY = pos.y + MARKER_HEAD_OFFSET_Y;
    _viewVec.set(pos.x, worldHeadY, pos.z).applyMatrix4(camera.matrixWorldInverse);
    _projVec.set(pos.x, worldHeadY, pos.z).project(camera);

    const validNdc =
      Number.isFinite(_projVec.x) &&
      Number.isFinite(_projVec.y) &&
      Number.isFinite(_projVec.z);

    // In Three.js camera view space, points in front of the camera have z < 0.
    // Using view space avoids Infinity/NaN collapse when a target lies near the focal plane (w ≈ 0).
    const behindOrOnPlane = !validNdc || _viewVec.z >= -1e-4 || _projVec.z > 1;

    let ndcX = validNdc ? _projVec.x : 0;
    let ndcY = validNdc ? _projVec.y : -2;

    if (behindOrOnPlane) {
      const viewLen = Math.hypot(_viewVec.x, _viewVec.y);
      if (Number.isFinite(viewLen) && viewLen > 1e-5) {
        ndcX = _viewVec.x / viewLen;
        ndcY = _viewVec.y / viewLen;
      } else if (validNdc) {
        ndcX = -ndcX;
        ndcY = -ndcY;
      } else {
        ndcX = 0;
        ndcY = -1;
      }
    }

    const outsideNdc =
      behindOrOnPlane ||
      _projVec.z < -1 ||
      ndcX < -1 ||
      ndcX > 1 ||
      ndcY < -1 ||
      ndcY > 1;

    let screenX: number;
    let screenY: number;
    let edgeAngleRad = 0;

    if (outsideNdc) {
      let dx = ndcX;
      let dy = -ndcY;
      if (Math.hypot(dx, dy) < 1e-5) {
        dx = 0;
        dy = 1;
      }
      edgeAngleRad = Math.atan2(dy, dx);

      const tX =
        dx > 1e-6
          ? (maxX - cx) / dx
          : dx < -1e-6
            ? (minX - cx) / dx
            : Number.POSITIVE_INFINITY;
      const tY =
        dy > 1e-6
          ? (maxY - cy) / dy
          : dy < -1e-6
            ? (minY - cy) / dy
            : Number.POSITIVE_INFINITY;
      const t = Math.min(tX, tY);

      screenX = Number.isFinite(t)
        ? clamp(cx + dx * t, minX, maxX)
        : cx;
      screenY = Number.isFinite(t)
        ? clamp(cy + dy * t, minY, maxY)
        : maxY;
    } else {
      const rawX = (ndcX * 0.5 + 0.5) * viewportWidth;
      const rawY = (-ndcY * 0.5 + 0.5) * viewportHeight;
      screenX = clamp(rawX, minX, maxX);
      screenY = clamp(rawY, minY, maxY);
    }

    const terrainOccluded =
      !isLocal &&
      !outsideNdc &&
      distanceMeters !== null &&
      distanceMeters >= 55 &&
      isOccluded !== undefined &&
      isOccluded(pos);

    const isOffscreenOrOccluded = outsideNdc || terrainOccluded;
    if (terrainOccluded) {
      screenY = Math.min(screenY, EDGE_MARGIN_TOP + 22);
      edgeAngleRad = -Math.PI * 0.5;
    }

    markers.push({
      id: critter.id,
      name: critter.name,
      speciesName: SPECIES_CATALOG[critter.species].name,
      color: critter.color,
      hp: critter.hp,
      maxHp: critter.maxHp,
      team: critter.team,
      isLocal,
      isActiveTurn,
      openingGuarded: false,
      distanceMeters,
      screenX,
      screenY,
      offscreen: isOffscreenOrOccluded,
      edgeAngleRad,
    });
  }

  if (boss && boss.alive) {
    const turrets = getBossTurretPositions(boss);
    const bossTargets: Array<{
      id: string;
      name: string;
      speciesName: string;
      color: string;
      hp: number;
      maxHp: number;
      pos: Vec3;
      part: "carapace" | "turret_left" | "turret_right";
    }> = [
      {
        id: boss.id,
        name: boss.name,
        speciesName: boss.vulnerable ? "Core Exposed (1.35x)" : "Dreadnought Boss",
        color: boss.vulnerable ? "#facc15" : "#ef4444",
        hp: boss.hp,
        maxHp: boss.maxHp,
        pos: {
          x: boss.position.x,
          y: boss.position.y + BOSS_BODY_CENTER_Y + 2.2,
          z: boss.position.z,
        },
        part: "carapace",
      },
    ];
    if (boss.leftTurretHp > 0) {
      bossTargets.push({
        id: `${boss.id}:turret_left`,
        name: "Left Mortar Turret",
        speciesName: "Weakpoint (1.25x)",
        color: "#fb923c",
        hp: boss.leftTurretHp,
        maxHp: boss.leftTurretMaxHp,
        pos: { x: turrets.left.x, y: turrets.left.y + 1.2, z: turrets.left.z },
        part: "turret_left",
      });
    }
    if (boss.rightTurretHp > 0) {
      bossTargets.push({
        id: `${boss.id}:turret_right`,
        name: "Right Mortar Turret",
        speciesName: "Weakpoint (1.25x)",
        color: "#fb923c",
        hp: boss.rightTurretHp,
        maxHp: boss.rightTurretMaxHp,
        pos: { x: turrets.right.x, y: turrets.right.y + 1.2, z: turrets.right.z },
        part: "turret_right",
      });
    }

    for (const bt of bossTargets) {
      const distanceMeters =
        localPos === null
          ? null
          : Math.round(Math.hypot(bt.pos.x - localPos.x, bt.pos.z - localPos.z));
      _viewVec.set(bt.pos.x, bt.pos.y, bt.pos.z).applyMatrix4(camera.matrixWorldInverse);
      _projVec.set(bt.pos.x, bt.pos.y, bt.pos.z).project(camera);
      const validNdc =
        Number.isFinite(_projVec.x) &&
        Number.isFinite(_projVec.y) &&
        Number.isFinite(_projVec.z);
      const behindOrOnPlane = !validNdc || _viewVec.z >= -1e-4 || _projVec.z > 1;
      let ndcX = validNdc ? _projVec.x : 0;
      let ndcY = validNdc ? _projVec.y : -2;
      if (behindOrOnPlane) {
        const viewLen = Math.hypot(_viewVec.x, _viewVec.y);
        if (Number.isFinite(viewLen) && viewLen > 1e-5) {
          ndcX = _viewVec.x / viewLen;
          ndcY = _viewVec.y / viewLen;
        } else {
          ndcX = 0;
          ndcY = -1;
        }
      }
      const outsideNdc =
        behindOrOnPlane ||
        _projVec.z < -1 ||
        ndcX < -1 ||
        ndcX > 1 ||
        ndcY < -1 ||
        ndcY > 1;
      let screenX: number;
      let screenY: number;
      let edgeAngleRad = 0;
      if (outsideNdc) {
        let dx = ndcX;
        let dy = -ndcY;
        if (Math.hypot(dx, dy) < 1e-5) {
          dx = 0;
          dy = 1;
        }
        edgeAngleRad = Math.atan2(dy, dx);
        const tX =
          dx > 1e-6
            ? (maxX - cx) / dx
            : dx < -1e-6
              ? (minX - cx) / dx
              : Number.POSITIVE_INFINITY;
        const tY =
          dy > 1e-6
            ? (maxY - cy) / dy
            : dy < -1e-6
              ? (minY - cy) / dy
              : Number.POSITIVE_INFINITY;
        const t = Math.min(tX, tY);
        screenX = Number.isFinite(t) ? clamp(cx + dx * t, minX, maxX) : cx;
        screenY = Number.isFinite(t) ? clamp(cy + dy * t, minY, maxY) : maxY;
      } else {
        screenX = clamp((ndcX * 0.5 + 0.5) * viewportWidth, minX, maxX);
        screenY = clamp((-ndcY * 0.5 + 0.5) * viewportHeight, minY, maxY);
      }

      markers.push({
        id: bt.id,
        name: bt.name,
        speciesName: bt.speciesName,
        color: bt.color,
        hp: bt.hp,
        maxHp: bt.maxHp,
        team: "B",
        isLocal: false,
        isActiveTurn: false,
        openingGuarded: false,
        distanceMeters,
        screenX,
        screenY,
        offscreen: outsideNdc,
        edgeAngleRad,
        isBoss: true,
        bossPart: bt.part,
      });
    }
  }

  return markers;
}

/** Resolved 3D world ping coordinate and optional locked rival critter metadata. */
export interface DronePingResolution {
  readonly point: Vec3;
  readonly lockedCritterId: string | null;
  readonly lockedCritterName: string | null;
}

/**
 * Resolve a Drone Recon click into either a dead-center GPS snap-lock onto an alive
 * rival critter (via oblique ray proximity or nearby terrain hit) or a plain terrain ping.
 * Automatically excludes the local critter and any 2v2 allied teammate.
 */
export function resolveDronePingTarget(
  terrainHit: Vec3 | null,
  rayOrigin: Vec3,
  rayDir: Vec3,
  critters: readonly CritterState[],
  localPlayerId: string | null,
  livePositions?: ReadonlyMap<string, Vec3>,
  mode?: GameMode,
  boss?: BossState | null,
): DronePingResolution | null {
  const dirLen = Math.hypot(rayDir.x, rayDir.y, rayDir.z);
  const hasValidRay =
    Number.isFinite(dirLen) &&
    dirLen > 1e-6 &&
    Number.isFinite(rayOrigin.x) &&
    Number.isFinite(rayOrigin.y) &&
    Number.isFinite(rayOrigin.z);
  const nx = hasValidRay ? rayDir.x / dirLen : 0;
  const ny = hasValidRay ? rayDir.y / dirLen : 0;
  const nz = hasValidRay ? rayDir.z / dirLen : 0;

  const localCritter =
    localPlayerId !== null
      ? (critters.find((c) => c.id === localPlayerId) ?? null)
      : null;
  const effectiveMode: GameMode =
    mode ?? (localCritter?.team !== null && localCritter?.team !== undefined ? "2v2" : "ffa");

  let bestRayCritter: { id: string; name: string; pos: Vec3 } | null = null;
  let bestRayPerp = Number.POSITIVE_INFINITY;
  let bestRayT = Number.POSITIVE_INFINITY;

  let bestTerrainCritter: { id: string; name: string; pos: Vec3 } | null = null;
  let bestTerrainDist = Number.POSITIVE_INFINITY;

  for (let i = 0; i < critters.length; i++) {
    const c = critters[i];
    if (!c || !c.alive || c.id === localPlayerId) {
      continue;
    }
    if (localCritter && !isEnemyCritter(localCritter, c, effectiveMode)) {
      continue;
    }

    const pos = livePositions?.get(c.id) ?? c.position;
    if (
      !Number.isFinite(pos.x) ||
      !Number.isFinite(pos.y) ||
      !Number.isFinite(pos.z)
    ) {
      continue;
    }

    const cx = pos.x;
    const cy = pos.y + CRITTER_CENTER_OFFSET_Y;
    const cz = pos.z;

    if (hasValidRay) {
      const vx = cx - rayOrigin.x;
      const vy = cy - rayOrigin.y;
      const vz = cz - rayOrigin.z;
      const t = vx * nx + vy * ny + vz * nz;
      if (t > 0) {
        const px = vx - nx * t;
        const py = vy - ny * t;
        const pz = vz - nz * t;
        const perpDist = Math.hypot(px, py, pz);
        if (perpDist <= DRONE_RAY_SNAP_RADIUS_M) {
          const betterPerp = perpDist < bestRayPerp - DRONE_RAY_TIE_EPSILON;
          const tiedCloser =
            Math.abs(perpDist - bestRayPerp) <= DRONE_RAY_TIE_EPSILON &&
            t < bestRayT;
          if (betterPerp || tiedCloser) {
            bestRayPerp = perpDist;
            bestRayT = t;
            bestRayCritter = { id: c.id, name: c.name, pos };
          }
        }
      }
    }

    if (terrainHit !== null) {
      const terrainDist = Math.hypot(
        terrainHit.x - cx,
        terrainHit.y - cy,
        terrainHit.z - cz,
      );
      if (
        terrainDist <= DRONE_TERRAIN_SNAP_RADIUS_M &&
        terrainDist < bestTerrainDist
      ) {
        bestTerrainDist = terrainDist;
        bestTerrainCritter = { id: c.id, name: c.name, pos };
      }
    }
  }

  const matched = bestRayCritter ?? bestTerrainCritter;
  if (matched) {
    return {
      point: {
        x: matched.pos.x,
        y: matched.pos.y + CRITTER_LOCK_OFFSET_Y,
        z: matched.pos.z,
      },
      lockedCritterId: matched.id,
      lockedCritterName: matched.name,
    };
  }

  if (boss && boss.alive && localCritter?.team !== "B") {
    const turrets = getBossTurretPositions(boss);
    const bossCandidates: Array<{ id: string; name: string; pos: Vec3; snapR: number }> = [];
    if (boss.leftTurretHp > 0) {
      bossCandidates.push({
        id: `${boss.id}:turret_left`,
        name: "Left Mortar Turret",
        pos: turrets.left,
        snapR: BOSS_TURRET_RADIUS + 0.85,
      });
    }
    if (boss.rightTurretHp > 0) {
      bossCandidates.push({
        id: `${boss.id}:turret_right`,
        name: "Right Mortar Turret",
        pos: turrets.right,
        snapR: BOSS_TURRET_RADIUS + 0.85,
      });
    }
    bossCandidates.push({
      id: boss.id,
      name: boss.name,
      pos: {
        x: boss.position.x,
        y: boss.position.y + BOSS_BODY_CENTER_Y,
        z: boss.position.z,
      },
      snapR: boss.radius + 0.85,
    });
    for (const bc of bossCandidates) {
      if (hasValidRay) {
        const vx = bc.pos.x - rayOrigin.x;
        const vy = bc.pos.y - rayOrigin.y;
        const vz = bc.pos.z - rayOrigin.z;
        const t = vx * nx + vy * ny + vz * nz;
        if (t > 0) {
          const px = vx - nx * t;
          const py = vy - ny * t;
          const pz = vz - nz * t;
          if (Math.hypot(px, py, pz) <= bc.snapR) {
            return {
              point: { ...bc.pos },
              lockedCritterId: bc.id,
              lockedCritterName: bc.name,
            };
          }
        }
      }
      if (
        terrainHit &&
        Math.hypot(terrainHit.x - bc.pos.x, terrainHit.y - bc.pos.y, terrainHit.z - bc.pos.z) <=
          bc.snapR + 0.6
      ) {
        return {
          point: { ...bc.pos },
          lockedCritterId: bc.id,
          lockedCritterName: bc.name,
        };
      }
    }
  }

  if (terrainHit !== null) {
    return {
      point: {
        x: terrainHit.x,
        y: terrainHit.y,
        z: terrainHit.z,
      },
      lockedCritterId: null,
      lockedCritterName: null,
    };
  }

  return null;
}
