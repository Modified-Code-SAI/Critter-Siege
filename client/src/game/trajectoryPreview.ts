import * as THREE from "three";
import {
  clamp,
  computePreviewBlastRadius,
  estimateWindDriftZone,
  GADGET_CATALOG,
  GALE_SCATTER_CONE_MIN_DOT,
  GALE_SCATTER_REACH,
  isFiniteVec3,
  sampleAimArc,
  sampleGrappleTarget,
  type EvoPodState,
  type GadgetId,
  type PrismWallState,
  type SdfWorld,
  type Vec3,
  type WindDriftZone,
} from "@critter/shared";

/** Launch power used to sample the partial live wind-curved idle aiming guide. */
export const IDLE_GUIDE_POWER = 0.55;
/** Fraction of the idle wind-curved guide shown without Optic Visor (35%). */
export const IDLE_GUIDE_FRACTION_STANDARD = 0.35;
/** Fraction of the idle wind-curved guide shown with Optic Visor equipped (55%). */
export const IDLE_GUIDE_FRACTION_EXTENDED = 0.55;

/** Aim parameters passed to TrajectoryPreview.update(). */
export interface TrajectoryPreviewParams {
  gadgetId: GadgetId;
  origin: Vec3;
  direction: Vec3;
  power: number;
  droneTarget?: Vec3;
  grappleReach?: number;
  waterLevel?: number;
  evoPods?: readonly EvoPodState[];
  enemyTargets?: readonly Vec3[];
  elapsedSec?: number;
  /** Minimum distance in meters from origin before drawing arc dots (prevents near-camera occlusion in First-Person Visor). */
  minDotDistanceM?: number;
  /** True while holding Fire to stretch the full live wind-curved trajectory arc & landing ring. */
  charging?: boolean;
  /** Exact 3D world impact point from the player's previous turn shot (anchors Last-Shot Crater Flag). */
  lastShotImpact?: Vec3 | null;
}

const MAX_ARC_DOTS = 64;
const DEFAULT_GRAPPLE_REACH = 18;
const DEFAULT_WATER_LEVEL = 1.5;
const SCATTER_CONE_RADIUS =
  GALE_SCATTER_REACH * Math.tan(Math.acos(GALE_SCATTER_CONE_MIN_DOT));
const SCATTER_RAY_COUNT = 5;
const GRAPPLE_TERRAIN_COLOR = 0x34d399;
const GRAPPLE_POD_COLOR = 0xfacc15;
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const LOCAL_FORWARD = new THREE.Vector3(0, 0, 1);

/**
 * Pure artillery bracketing helper: projects `(impactPos - nearestEnemy)` onto the
 * horizontal shot forward/right axes and returns a concise tactical hint such as
 * `"DIRECT HIT!"`, `"3m SHORT"`, `"4m LONG"`, `"3m LEFT"`, `"5m RIGHT"`, or `"3m SHORT · 2m R"`.
 */
export function computeShotBracketHint(
  shotOrigin: Vec3,
  impactPos: Vec3,
  enemyPositions: readonly Vec3[],
  hitDirect: boolean,
): string | null {
  if (hitDirect) {
    return "DIRECT HIT!";
  }
  if (
    enemyPositions.length === 0 ||
    !isFiniteVec3(shotOrigin) ||
    !isFiniteVec3(impactPos)
  ) {
    return null;
  }

  let nearest: Vec3 | null = null;
  let nearestHorizDist = Infinity;
  for (const enemy of enemyPositions) {
    if (!isFiniteVec3(enemy)) {
      continue;
    }
    const d = Math.hypot(enemy.x - impactPos.x, enemy.z - impactPos.z);
    if (d < nearestHorizDist) {
      nearestHorizDist = d;
      nearest = enemy;
    }
  }
  if (!nearest) {
    return null;
  }
  if (nearestHorizDist <= 1.25 && Math.abs(impactPos.y - nearest.y) <= 2.0) {
    return "DIRECT HIT!";
  }

  let fx = nearest.x - shotOrigin.x;
  let fz = nearest.z - shotOrigin.z;
  let fLen = Math.hypot(fx, fz);
  if (fLen < 1e-4) {
    fx = impactPos.x - shotOrigin.x;
    fz = impactPos.z - shotOrigin.z;
    fLen = Math.hypot(fx, fz);
  }
  if (fLen < 1e-4) {
    return null;
  }
  const fwdX = fx / fLen;
  const fwdZ = fz / fLen;
  // Right-handed Y-up basis: right = forward × up = (-fwdZ, 0, fwdX)
  const rightX = -fwdZ;
  const rightZ = fwdX;

  const errX = impactPos.x - nearest.x;
  const errZ = impactPos.z - nearest.z;
  const rangeErr = errX * fwdX + errZ * fwdZ;
  const latErr = errX * rightX + errZ * rightZ;

  const absRange = Math.abs(rangeErr);
  const absLat = Math.abs(latErr);
  const rangeM = Math.round(absRange);
  const latM = Math.round(absLat);
  const hasRange = absRange >= 1.5 && rangeM >= 1;
  const hasLat = absLat >= 1.5 && latM >= 1;

  if (hasRange && hasLat) {
    const rTag = rangeErr < 0 ? "SHORT" : "LONG";
    const lTag = latErr > 0 ? "R" : "L";
    return `${rangeM}m ${rTag} · ${latM}m ${lTag}`;
  }
  if (hasRange) {
    return `${rangeM}m ${rangeErr < 0 ? "SHORT" : "LONG"}`;
  }
  if (hasLat) {
    return `${latM}m ${latErr > 0 ? "RIGHT" : "LEFT"}`;
  }
  return "CLOSE!";
}

/**
 * Honest, live-wind 3D trajectory preview rendered via an InstancedMesh of smooth spheres:
 * - While idle on ballistic weapons, displays a short wind-curved aiming sightline
 *   (35% standard, 55% with Optic Visor) and hides landing/blast rings.
 * - While holding Fire (or aiming Seeker Firefly), displays the full real live-wind
 *   trajectory arc + exact surface-aligned landing ring, blast-radius ring, and beacon
 *   matching `simulateShot()` 1:1.
 * - Also renders persistent Last-Shot Crater Flag, Gale Scatter cone, and Vine Grapple latch beam.
 */
export class TrajectoryPreview {
  public readonly group: THREE.Group;

  private readonly dotGeometry: THREE.SphereGeometry;
  private readonly dotMaterial: THREE.MeshBasicMaterial;
  private readonly instancedDots: THREE.InstancedMesh;

  private readonly ringGeometry: THREE.TorusGeometry;
  private readonly ringMaterial: THREE.MeshBasicMaterial;
  private readonly landingRing: THREE.Mesh;

  private readonly blastRingGeometry: THREE.TorusGeometry;
  private readonly blastRingMaterial: THREE.MeshBasicMaterial;
  private readonly blastRing: THREE.Mesh;

  private readonly targetBeaconGeometry: THREE.CylinderGeometry;
  private readonly targetBeaconMaterial: THREE.MeshBasicMaterial;
  private readonly targetBeacon: THREE.Mesh;

  private readonly ghostDotGeometry: THREE.SphereGeometry;
  private readonly ghostDotMaterial: THREE.MeshBasicMaterial;
  private readonly ghostDots: THREE.InstancedMesh;

  private readonly ghostRingGeometry: THREE.TorusGeometry;
  private readonly ghostRingMaterial: THREE.MeshBasicMaterial;
  private readonly ghostLandingRing: THREE.Mesh;

  // Persistent world-space Last-Shot Crater Flag (ring + pole + triangular pennant)
  private readonly lastShotFlagGroup: THREE.Group;
  private readonly lastShotRingGeometry: THREE.TorusGeometry;
  private readonly lastShotRingMaterial: THREE.MeshBasicMaterial;
  private readonly lastShotPoleGeometry: THREE.CylinderGeometry;
  private readonly lastShotPoleMaterial: THREE.MeshBasicMaterial;
  private readonly lastShotPennantGeometry: THREE.BufferGeometry;
  private readonly lastShotPennantMaterial: THREE.MeshBasicMaterial;

  private readonly scatterConeGroup: THREE.Group;
  private readonly scatterShellGeometry: THREE.ConeGeometry;
  private readonly scatterShellMaterial: THREE.MeshBasicMaterial;
  private readonly scatterRingGeometry: THREE.TorusGeometry;
  private readonly scatterRingMaterial: THREE.MeshBasicMaterial;
  private readonly scatterRaysGeometry: THREE.BufferGeometry;
  private readonly scatterRaysMaterial: THREE.LineBasicMaterial;

  private readonly grapplePreviewGroup: THREE.Group;
  private readonly grappleBeamGeometry: THREE.CylinderGeometry;
  private readonly grappleBeamMaterial: THREE.MeshBasicMaterial;
  private readonly grappleBeam: THREE.Mesh;
  private readonly grappleRingGeometry: THREE.TorusGeometry;
  private readonly grappleRingMaterial: THREE.MeshBasicMaterial;
  private readonly grappleLatchRing: THREE.Mesh;

  private readonly dummy = new THREE.Object3D();
  private readonly normalVec = new THREE.Vector3();
  private readonly scratchNormal: Vec3 = { x: 0, y: 1, z: 0 };
  private readonly dirVec = new THREE.Vector3();
  private readonly alignQuat = new THREE.Quaternion();
  private readonly flatQuat = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(1, 0, 0),
    Math.PI * 0.5,
  );
  private readonly arcColorLow = new THREE.Color(0x38f5ff);
  private readonly arcColorHigh = new THREE.Color(0xfbbf24);
  private readonly arcColorScratch = new THREE.Color();

  private lastLandingDistanceMeters: number | null = null;
  private lastLandingPoint: Vec3 | null = null;
  private lastTargetLocked = false;
  private lastLandingInWater = false;
  private lastWindDriftZone: WindDriftZone | null = null;
  private lastRenderedArcPoints: Vec3[] = [];
  private activeLiveArcCache: {
    key: string;
    points: Vec3[];
    landingHitSolid: boolean;
    landingNormal: Vec3;
  } | null = null;
  private ghostArcCache: { key: string; points: Vec3[] } | null = null;
  private lastGhostRenderKey = "";
  private disposed = false;

  public constructor() {
    this.group = new THREE.Group();
    this.group.name = "trajectory_preview";
    this.group.visible = false;

    this.dotGeometry = new THREE.SphereGeometry(0.135, 10, 8);
    this.dotMaterial = new THREE.MeshBasicMaterial({
      color: 0x38f5ff,
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
    });

    this.instancedDots = new THREE.InstancedMesh(
      this.dotGeometry,
      this.dotMaterial,
      MAX_ARC_DOTS,
    );
    this.instancedDots.name = "trajectory_arc_dots";
    this.instancedDots.count = 0;
    this.instancedDots.frustumCulled = false;
    this.group.add(this.instancedDots);

    this.ringGeometry = new THREE.TorusGeometry(0.42, 0.055, 8, 28);
    this.ringMaterial = new THREE.MeshBasicMaterial({
      color: 0x38f5ff,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    this.landingRing = new THREE.Mesh(this.ringGeometry, this.ringMaterial);
    this.landingRing.name = "trajectory_landing_ring";
    this.landingRing.visible = false;
    this.landingRing.quaternion.copy(this.flatQuat);
    this.group.add(this.landingRing);

    this.blastRingGeometry = new THREE.TorusGeometry(1.0, 0.032, 8, 44);
    this.blastRingMaterial = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.74,
      depthWrite: false,
    });
    this.blastRing = new THREE.Mesh(
      this.blastRingGeometry,
      this.blastRingMaterial,
    );
    this.blastRing.name = "trajectory_blast_ring";
    this.blastRing.visible = false;
    this.blastRing.quaternion.copy(this.flatQuat);
    this.group.add(this.blastRing);

    this.targetBeaconGeometry = new THREE.CylinderGeometry(
      0.036,
      0.082,
      1.5,
      10,
      1,
      true,
    );
    this.targetBeaconGeometry.translate(0, 0.75, 0);
    this.targetBeaconMaterial = new THREE.MeshBasicMaterial({
      color: 0x38f5ff,
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.targetBeacon = new THREE.Mesh(
      this.targetBeaconGeometry,
      this.targetBeaconMaterial,
    );
    this.targetBeacon.name = "trajectory_target_beacon";
    this.targetBeacon.visible = false;
    this.group.add(this.targetBeacon);

    // Optional legacy translucent gold Ghost trajectory arc (hidden whenever Last-Shot Crater Flag is active)
    this.ghostDotGeometry = new THREE.SphereGeometry(0.095, 8, 6);
    this.ghostDotMaterial = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.ghostDots = new THREE.InstancedMesh(
      this.ghostDotGeometry,
      this.ghostDotMaterial,
      MAX_ARC_DOTS,
    );
    this.ghostDots.name = "trajectory_ghost_dots";
    this.ghostDots.count = 0;
    this.ghostDots.frustumCulled = false;
    this.group.add(this.ghostDots);

    this.ghostRingGeometry = new THREE.TorusGeometry(0.38, 0.036, 8, 24);
    this.ghostRingMaterial = new THREE.MeshBasicMaterial({
      color: 0xfde047,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
    });
    this.ghostLandingRing = new THREE.Mesh(
      this.ghostRingGeometry,
      this.ghostRingMaterial,
    );
    this.ghostLandingRing.name = "trajectory_ghost_landing_ring";
    this.ghostLandingRing.visible = false;
    this.ghostLandingRing.quaternion.copy(this.flatQuat);
    this.group.add(this.ghostLandingRing);

    // True persistent Last-Shot Crater Flag (translucent gold ring + 1.9m pole + triangular pennant)
    this.lastShotFlagGroup = new THREE.Group();
    this.lastShotFlagGroup.name = "trajectory_last_shot_flag";
    this.lastShotFlagGroup.visible = false;

    this.lastShotRingGeometry = new THREE.TorusGeometry(0.52, 0.048, 8, 28);
    this.lastShotRingMaterial = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.74,
      depthWrite: false,
    });
    const lastShotRingMesh = new THREE.Mesh(
      this.lastShotRingGeometry,
      this.lastShotRingMaterial,
    );
    lastShotRingMesh.name = "trajectory_last_shot_flag_ring";
    lastShotRingMesh.quaternion.copy(this.flatQuat);
    this.lastShotFlagGroup.add(lastShotRingMesh);

    this.lastShotPoleGeometry = new THREE.CylinderGeometry(
      0.032,
      0.042,
      1.9,
      8,
      1,
    );
    this.lastShotPoleGeometry.translate(0, 0.95, 0);
    this.lastShotPoleMaterial = new THREE.MeshBasicMaterial({
      color: 0xfde047,
      transparent: true,
      opacity: 0.86,
      depthWrite: false,
    });
    const lastShotPoleMesh = new THREE.Mesh(
      this.lastShotPoleGeometry,
      this.lastShotPoleMaterial,
    );
    lastShotPoleMesh.name = "trajectory_last_shot_flag_pole";
    this.lastShotFlagGroup.add(lastShotPoleMesh);

    const pennantVerts = new Float32Array([
      0, 1.88, 0,
      0.72, 1.66, 0,
      0, 1.44, 0,
    ]);
    this.lastShotPennantGeometry = new THREE.BufferGeometry();
    this.lastShotPennantGeometry.setAttribute(
      "position",
      new THREE.BufferAttribute(pennantVerts, 3),
    );
    this.lastShotPennantGeometry.computeVertexNormals();
    this.lastShotPennantMaterial = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const lastShotPennantMesh = new THREE.Mesh(
      this.lastShotPennantGeometry,
      this.lastShotPennantMaterial,
    );
    lastShotPennantMesh.name = "trajectory_last_shot_flag_pennant";
    this.lastShotFlagGroup.add(lastShotPennantMesh);
    this.group.add(this.lastShotFlagGroup);

    // Gale Scatter (quake_club) wide-cone wind-shotgun aim preview
    this.scatterConeGroup = new THREE.Group();
    this.scatterConeGroup.name = "gale_scatter_cone";
    this.scatterConeGroup.visible = false;

    this.scatterShellGeometry = new THREE.ConeGeometry(
      SCATTER_CONE_RADIUS,
      GALE_SCATTER_REACH,
      24,
      1,
      true,
    );
    this.scatterShellGeometry.rotateX(-Math.PI * 0.5);
    this.scatterShellGeometry.translate(0, 0, GALE_SCATTER_REACH * 0.5);
    this.scatterShellMaterial = new THREE.MeshBasicMaterial({
      color: 0x38e8ff,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const scatterShellMesh = new THREE.Mesh(
      this.scatterShellGeometry,
      this.scatterShellMaterial,
    );
    scatterShellMesh.name = "gale_scatter_cone_shell";
    this.scatterConeGroup.add(scatterShellMesh);

    this.scatterRingGeometry = new THREE.TorusGeometry(
      SCATTER_CONE_RADIUS,
      0.048,
      8,
      32,
    );
    this.scatterRingMaterial = new THREE.MeshBasicMaterial({
      color: 0xfb7185,
      transparent: true,
      opacity: 0.84,
      depthWrite: false,
    });
    const scatterMouthRing = new THREE.Mesh(
      this.scatterRingGeometry,
      this.scatterRingMaterial,
    );
    scatterMouthRing.name = "gale_scatter_mouth_ring";
    scatterMouthRing.position.set(0, 0, GALE_SCATTER_REACH);
    this.scatterConeGroup.add(scatterMouthRing);

    const rayPositions = new Float32Array(SCATTER_RAY_COUNT * 2 * 3);
    for (let i = 0; i < SCATTER_RAY_COUNT; i++) {
      const angle = (i / SCATTER_RAY_COUNT) * Math.PI * 2;
      const base = i * 6;
      rayPositions[base] = 0;
      rayPositions[base + 1] = 0;
      rayPositions[base + 2] = 0;
      rayPositions[base + 3] = Math.cos(angle) * SCATTER_CONE_RADIUS;
      rayPositions[base + 4] = Math.sin(angle) * SCATTER_CONE_RADIUS;
      rayPositions[base + 5] = GALE_SCATTER_REACH;
    }
    this.scatterRaysGeometry = new THREE.BufferGeometry();
    this.scatterRaysGeometry.setAttribute(
      "position",
      new THREE.BufferAttribute(rayPositions, 3),
    );
    this.scatterRaysMaterial = new THREE.LineBasicMaterial({
      color: 0xfda4af,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    const scatterWindRays = new THREE.LineSegments(
      this.scatterRaysGeometry,
      this.scatterRaysMaterial,
    );
    scatterWindRays.name = "gale_scatter_wind_rays";
    this.scatterConeGroup.add(scatterWindRays);
    this.group.add(this.scatterConeGroup);

    // Vine Grapple straight latch beam & target ring preview
    this.grapplePreviewGroup = new THREE.Group();
    this.grapplePreviewGroup.name = "grapple_latch_preview";
    this.grapplePreviewGroup.visible = false;

    this.grappleBeamGeometry = new THREE.CylinderGeometry(0.032, 0.032, 1, 8, 1);
    this.grappleBeamMaterial = new THREE.MeshBasicMaterial({
      color: GRAPPLE_TERRAIN_COLOR,
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
    });
    this.grappleBeam = new THREE.Mesh(
      this.grappleBeamGeometry,
      this.grappleBeamMaterial,
    );
    this.grappleBeam.name = "grapple_latch_beam";
    this.grapplePreviewGroup.add(this.grappleBeam);

    this.grappleRingGeometry = new THREE.TorusGeometry(0.46, 0.055, 8, 28);
    this.grappleRingMaterial = new THREE.MeshBasicMaterial({
      color: GRAPPLE_TERRAIN_COLOR,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    this.grappleLatchRing = new THREE.Mesh(
      this.grappleRingGeometry,
      this.grappleRingMaterial,
    );
    this.grappleLatchRing.name = "grapple_latch_ring";
    this.grappleLatchRing.quaternion.copy(this.flatQuat);
    this.grapplePreviewGroup.add(this.grappleLatchRing);
    this.group.add(this.grapplePreviewGroup);
  }

  /** Return the horizontal distance in meters to the live predicted landing point, or null when idle/inactive. */
  public getLandingDistanceMeters(): number | null {
    return this.lastLandingDistanceMeters;
  }

  /** Return the exact 3D live-wind landing coordinates when charging (or using Seeker Firefly), or null when idle/inactive. */
  public getLandingPoint(): Vec3 | null {
    return this.lastLandingPoint ? { ...this.lastLandingPoint } : null;
  }

  /** Return a defensive copy of the currently rendered live trajectory arc points (partial while idle, full while charging). */
  public getRenderedArcPoints(): Vec3[] {
    return this.lastRenderedArcPoints.map((p) => ({ ...p }));
  }

  /**
   * Return true ONLY when Seeker Firefly has an active GPS homing lock (`droneTarget !== undefined`).
   * Standard ballistic weapons never expose an oracle TARGET LOCK cheat light.
   */
  public isTargetLocked(): boolean {
    return this.lastTargetLocked;
  }

  /** Return true when the live stretching arc splashes into water instead of solid land. */
  public isLandingInWater(): boolean {
    return this.lastLandingInWater;
  }

  /** Return shooter-relative wind angle in radians (0 = tailwind, +PI/2 = right, -PI/2 = left, ±PI = headwind). */
  public getRelativeWindAngleRad(): number {
    return this.lastWindDriftZone?.relativeWindAngleRad ?? 0;
  }

  /** Return lightweight shooter-relative wind orientation metadata for the HUD Wind Pill arrow. */
  public getWindDriftZone(): WindDriftZone | null {
    return this.lastWindDriftZone
      ? {
          ...this.lastWindDriftZone,
          driftVec: { ...this.lastWindDriftZone.driftVec },
        }
      : null;
  }

  /**
   * Re-sample the honest live-wind trajectory arc (partial sightline while idle, full arc + landing/blast
   * rings while stretching or aiming Seeker Firefly), Last-Shot Crater Flag, Gale Scatter cone,
   * or Vine Grapple latch marker.
   */
  public update(
    world: SdfWorld,
    params: TrajectoryPreviewParams,
    wind: Vec3,
    extended: boolean,
    visible: boolean,
    ghostParams?: TrajectoryPreviewParams | null,
    prismWalls?: readonly PrismWallState[],
    shooterId?: string,
    arcScale = 1.0,
    carveMultiplier = 1.0,
  ): void {
    if (this.disposed || !visible) {
      this.hideAll();
      return;
    }
    const safeArcScale = clamp(
      Number.isFinite(arcScale) ? arcScale : 1.0,
      1.0,
      2.4,
    );

    if (params.gadgetId === "quake_club") {
      this.hideBallisticArcs();
      this.grapplePreviewGroup.visible = false;

      this.dirVec.set(params.direction.x, params.direction.y, params.direction.z);
      if (
        !Number.isFinite(this.dirVec.x) ||
        !Number.isFinite(this.dirVec.y) ||
        !Number.isFinite(this.dirVec.z) ||
        this.dirVec.lengthSq() <= 1e-6
      ) {
        this.scatterConeGroup.visible = false;
        this.group.visible = false;
        return;
      }
      this.dirVec.normalize();
      this.scatterConeGroup.position.set(
        params.origin.x,
        params.origin.y,
        params.origin.z,
      );
      this.scatterConeGroup.quaternion.setFromUnitVectors(
        LOCAL_FORWARD,
        this.dirVec,
      );
      this.scatterConeGroup.visible = true;
      this.group.visible = true;
      return;
    }

    if (params.gadgetId === "vine_grapple") {
      this.hideBallisticArcs();
      this.scatterConeGroup.visible = false;

      const hit = sampleGrappleTarget(
        world,
        params.origin,
        params.direction,
        params.grappleReach ?? DEFAULT_GRAPPLE_REACH,
        params.waterLevel ?? DEFAULT_WATER_LEVEL,
        params.evoPods,
      );
      if (!hit) {
        this.grapplePreviewGroup.visible = false;
        this.group.visible = false;
        return;
      }

      const dx = hit.target.x - params.origin.x;
      const dy = hit.target.y - params.origin.y;
      const dz = hit.target.z - params.origin.z;
      const dist = Math.hypot(dx, dy, dz);

      this.grappleBeam.position.set(
        params.origin.x + dx * 0.5,
        params.origin.y + dy * 0.5,
        params.origin.z + dz * 0.5,
      );
      this.grappleBeam.scale.set(1, Math.max(0.05, dist), 1);
      if (dist > 1e-4) {
        this.dirVec.set(dx / dist, dy / dist, dz / dist);
        this.grappleBeam.quaternion.setFromUnitVectors(WORLD_UP, this.dirVec);
      } else {
        this.grappleBeam.quaternion.identity();
      }

      this.grappleRingMaterial.color.setHex(
        hit.isPod ? GRAPPLE_POD_COLOR : GRAPPLE_TERRAIN_COLOR,
      );

      if (hit.isPod) {
        this.grappleLatchRing.position.set(
          hit.target.x,
          hit.target.y,
          hit.target.z,
        );
        if (dist > 1e-4) {
          this.grappleLatchRing.quaternion.setFromUnitVectors(
            LOCAL_FORWARD,
            this.dirVec,
          );
        } else {
          this.grappleLatchRing.quaternion.copy(this.flatQuat);
        }
      } else {
        this.alignMeshToSurface(
          this.grappleLatchRing,
          world,
          hit.target,
          0.08,
          0.08,
        );
      }

      this.grapplePreviewGroup.visible = true;
      this.group.visible = true;
      return;
    }

    this.scatterConeGroup.visible = false;
    this.grapplePreviewGroup.visible = false;

    const gadgetDef = GADGET_CATALOG[params.gadgetId];
    const windAffected = Boolean(gadgetDef?.windAffected);
    // Lightweight shooter-relative wind bearing for the HUD Wind Pill arrow (works idle & charging)
    this.lastWindDriftZone = estimateWindDriftZone(
      params.direction,
      0,
      wind,
      windAffected,
      extended,
    );

    // 1. Sample real live-wind arc (full arc when stretching or using Seeker Firefly; partial guide when idle)
    const isFullArc =
      Boolean(params.charging) || params.gadgetId === "seeker_firefly";
    const samplePower = isFullArc ? params.power : IDLE_GUIDE_POWER;
    const liveArc = this.getCachedLiveArc(
      world,
      params,
      samplePower,
      wind,
      extended,
      prismWalls,
      shooterId,
    );
    const activeCount = this.applyLiveArc(
      world,
      params,
      liveArc,
      isFullArc,
      extended,
      safeArcScale,
      carveMultiplier,
    );

    // 2. Persistent Last-Shot Crater Flag (exact world impact from previous turn) vs optional legacy ghost arc
    const hasLastShotFlag =
      params.lastShotImpact !== undefined &&
      params.lastShotImpact !== null &&
      isFiniteVec3(params.lastShotImpact);
    let ghostCount = 0;

    if (hasLastShotFlag && params.lastShotImpact) {
      this.ghostDots.count = 0;
      this.ghostLandingRing.visible = false;
      this.lastGhostRenderKey = "";
      this.lastShotFlagGroup.position.set(
        params.lastShotImpact.x,
        params.lastShotImpact.y + 0.08,
        params.lastShotImpact.z,
      );
      this.lastShotFlagGroup.scale.setScalar(1.0 + (safeArcScale - 1.0) * 0.58);
      this.lastShotFlagGroup.visible = true;
    } else {
      this.lastShotFlagGroup.visible = false;
      ghostCount = ghostParams
        ? this.applyLegacyGhostArc(
            world,
            ghostParams,
            wind,
            extended,
            prismWalls,
            shooterId,
            safeArcScale,
          )
        : 0;
      if (!ghostParams || ghostCount === 0) {
        this.ghostDots.count = 0;
        this.ghostLandingRing.visible = false;
        this.lastGhostRenderKey = "";
      }
    }

    this.group.visible = activeCount > 0 || ghostCount > 0 || hasLastShotFlag;
  }

  /** Dispose all Three.js geometries, materials, and instanced GPU buffers cleanly. */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.instancedDots.dispose();
    this.ghostDots.dispose();
    this.dotGeometry.dispose();
    this.dotMaterial.dispose();
    this.ringGeometry.dispose();
    this.ringMaterial.dispose();
    this.blastRingGeometry.dispose();
    this.blastRingMaterial.dispose();
    this.targetBeaconGeometry.dispose();
    this.targetBeaconMaterial.dispose();
    this.ghostDotGeometry.dispose();
    this.ghostDotMaterial.dispose();
    this.ghostRingGeometry.dispose();
    this.ghostRingMaterial.dispose();
    this.lastShotRingGeometry.dispose();
    this.lastShotRingMaterial.dispose();
    this.lastShotPoleGeometry.dispose();
    this.lastShotPoleMaterial.dispose();
    this.lastShotPennantGeometry.dispose();
    this.lastShotPennantMaterial.dispose();
    this.scatterShellGeometry.dispose();
    this.scatterShellMaterial.dispose();
    this.scatterRingGeometry.dispose();
    this.scatterRingMaterial.dispose();
    this.scatterRaysGeometry.dispose();
    this.scatterRaysMaterial.dispose();
    this.grappleBeamGeometry.dispose();
    this.grappleBeamMaterial.dispose();
    this.grappleRingGeometry.dispose();
    this.grappleRingMaterial.dispose();
    this.lastShotFlagGroup.clear();
    this.scatterConeGroup.clear();
    this.grapplePreviewGroup.clear();
    this.group.clear();
  }

  private applySurfaceOrientation(
    mesh: THREE.Object3D,
    x: number,
    y: number,
    z: number,
    hitSolid: boolean,
    normal: Vec3,
    solidOffset: number,
    flatOffset: number,
  ): void {
    if (hitSolid) {
      this.normalVec.set(normal.x, normal.y, normal.z);
      if (this.normalVec.lengthSq() > 1e-4) {
        this.normalVec.normalize();
      } else {
        this.normalVec.copy(WORLD_UP);
      }
      mesh.position.set(
        x + this.normalVec.x * solidOffset,
        y + this.normalVec.y * solidOffset,
        z + this.normalVec.z * solidOffset,
      );
      this.alignQuat.setFromUnitVectors(WORLD_UP, this.normalVec);
      mesh.quaternion.copy(this.alignQuat).multiply(this.flatQuat);
    } else {
      mesh.position.set(x, y + flatOffset, z);
      mesh.quaternion.copy(this.flatQuat);
    }
  }

  private alignMeshToSurface(
    mesh: THREE.Object3D,
    world: SdfWorld,
    point: Vec3,
    solidOffset: number,
    flatOffset: number,
  ): boolean {
    const hitSolid = world.isSolid(point.x, point.y, point.z);
    if (hitSolid) {
      world.sampleNormalInto(point.x, point.y, point.z, this.scratchNormal);
    } else {
      this.scratchNormal.x = 0;
      this.scratchNormal.y = 1;
      this.scratchNormal.z = 0;
    }
    this.applySurfaceOrientation(
      mesh,
      point.x,
      point.y,
      point.z,
      hitSolid,
      this.scratchNormal,
      solidOffset,
      flatOffset,
    );
    return hitSolid;
  }

  private hideBallisticArcs(): void {
    this.instancedDots.count = 0;
    this.landingRing.visible = false;
    this.blastRing.visible = false;
    this.targetBeacon.visible = false;
    this.lastLandingDistanceMeters = null;
    this.lastLandingPoint = null;
    this.lastTargetLocked = false;
    this.lastLandingInWater = false;
    this.lastWindDriftZone = null;
    this.lastRenderedArcPoints = [];
    this.ghostDots.count = 0;
    this.ghostLandingRing.visible = false;
    this.lastGhostRenderKey = "";
    this.lastShotFlagGroup.visible = false;
  }

  private hideAll(): void {
    this.group.visible = false;
    this.hideBallisticArcs();
    this.scatterConeGroup.visible = false;
    this.grapplePreviewGroup.visible = false;
  }

  private buildArcCacheKey(
    world: SdfWorld,
    params: TrajectoryPreviewParams,
    samplePower: number,
    windTag: string,
    extended: boolean,
    prismWalls?: readonly PrismWallState[],
    shooterId?: string,
  ): string {
    const dt = params.droneTarget;
    const droneKey = dt
      ? `${Math.round(dt.x * 200)},${Math.round(dt.y * 200)},${Math.round(dt.z * 200)}`
      : "";
    let wallKey = "";
    if (prismWalls && prismWalls.length > 0) {
      for (let i = 0; i < prismWalls.length; i++) {
        const w = prismWalls[i];
        if (w && w.active) {
          wallKey += `${wallKey.length > 0 ? "," : ""}${w.id}`;
        }
      }
    }
    return `${world.seed}|${world.theme}|${world.mapScale}|${world.carveRev}|${world.getCarveLogReadonly().length}|${params.gadgetId}|${Math.round(params.origin.x * 200)},${Math.round(params.origin.y * 200)},${Math.round(params.origin.z * 200)}|${Math.round(params.direction.x * 1000)},${Math.round(params.direction.y * 1000)},${Math.round(params.direction.z * 1000)}|${Math.round(samplePower * 1000)}|${windTag}|${droneKey}|${extended ? 1 : 0}|${Math.round((params.waterLevel ?? -999) * 100)}|${wallKey}|${shooterId ?? ""}`;
  }

  private getCachedLiveArc(
    world: SdfWorld,
    params: TrajectoryPreviewParams,
    samplePower: number,
    wind: Vec3,
    extended: boolean,
    prismWalls?: readonly PrismWallState[],
    shooterId?: string,
  ): {
    key: string;
    points: Vec3[];
    landingHitSolid: boolean;
    landingNormal: Vec3;
  } {
    const windTag = `${Math.round(wind.x * 100)},${Math.round(wind.y * 100)},${Math.round(wind.z * 100)}`;
    const key = this.buildArcCacheKey(
      world,
      params,
      samplePower,
      windTag,
      extended,
      prismWalls,
      shooterId,
    );
    if (this.activeLiveArcCache && this.activeLiveArcCache.key === key) {
      return this.activeLiveArcCache;
    }
    const points = sampleAimArc(
      world,
      {
        gadgetId: params.gadgetId,
        origin: params.origin,
        direction: params.direction,
        power: samplePower,
        ...(params.droneTarget ? { droneTarget: params.droneTarget } : {}),
        ...(params.waterLevel !== undefined ? { waterLevel: params.waterLevel } : {}),
      },
      wind,
      extended,
      prismWalls,
      shooterId,
      params.waterLevel,
    );
    const dotCount = Math.min(points.length, MAX_ARC_DOTS);
    const landing = dotCount >= 2 ? points[dotCount - 1] : undefined;
    let landingHitSolid = false;
    const landingNormal: Vec3 = { x: 0, y: 1, z: 0 };
    if (landing) {
      landingHitSolid = world.isSolid(landing.x, landing.y, landing.z);
      if (landingHitSolid) {
        world.sampleNormalInto(landing.x, landing.y, landing.z, landingNormal);
      }
    }
    this.activeLiveArcCache = {
      key,
      points,
      landingHitSolid,
      landingNormal,
    };
    return this.activeLiveArcCache;
  }

  private getCachedGhostArc(
    world: SdfWorld,
    params: TrajectoryPreviewParams,
    wind: Vec3,
    extended: boolean,
    prismWalls?: readonly PrismWallState[],
    shooterId?: string,
  ): Vec3[] {
    const windTag = `${Math.round(wind.x * 100)},${Math.round(wind.y * 100)},${Math.round(wind.z * 100)}`;
    const key = this.buildArcCacheKey(
      world,
      params,
      params.power,
      windTag,
      extended,
      prismWalls,
      shooterId,
    );
    if (this.ghostArcCache && this.ghostArcCache.key === key) {
      return this.ghostArcCache.points;
    }
    const points = sampleAimArc(
      world,
      params,
      wind,
      extended,
      prismWalls,
      shooterId,
      params.waterLevel,
    );
    this.ghostArcCache = { key, points };
    return points;
  }

  private applyLiveArc(
    world: SdfWorld,
    params: TrajectoryPreviewParams,
    liveArc: {
      points: readonly Vec3[];
      landingHitSolid: boolean;
      landingNormal: Vec3;
    },
    isFullArc: boolean,
    extended: boolean,
    arcScale: number,
    carveMultiplier: number,
  ): number {
    const points = liveArc.points;
    const fullCount = Math.min(points.length, MAX_ARC_DOTS);
    if (fullCount === 0) {
      this.instancedDots.count = 0;
      this.landingRing.visible = false;
      this.blastRing.visible = false;
      this.targetBeacon.visible = false;
      this.lastLandingDistanceMeters = null;
      this.lastLandingPoint = null;
      this.lastTargetLocked = false;
      this.lastLandingInWater = false;
      this.lastRenderedArcPoints = [];
      return 0;
    }

    const guideFrac = extended
      ? IDLE_GUIDE_FRACTION_EXTENDED
      : IDLE_GUIDE_FRACTION_STANDARD;
    const dotCount = isFullArc
      ? fullCount
      : Math.max(2, Math.min(fullCount, Math.round(fullCount * guideFrac)));

    const minDotDist = Math.max(0, params.minDotDistanceM ?? 0);
    const denom = Math.max(1, dotCount - 1);
    const scaleNorm = clamp((arcScale - 1.0) / 1.4, 0, 1);
    const dotScaleBoost = arcScale * (isFullArc ? 1.18 : 0.96);
    const elapsedSec = Number.isFinite(params.elapsedSec)
      ? (params.elapsedSec ?? 0)
      : 0;
    this.dotMaterial.opacity = isFullArc ? 0.97 : 0.76 + scaleNorm * 0.14;

    const minDotDistSq = minDotDist * minDotDist;
    this.lastRenderedArcPoints = [];
    let written = 0;
    for (let i = 0; i < dotCount; i++) {
      const pt = points[i];
      if (!pt) {
        continue;
      }
      this.lastRenderedArcPoints.push(pt);
      if (minDotDistSq > 0) {
        const ddx = pt.x - params.origin.x;
        const ddy = pt.y - params.origin.y;
        const ddz = pt.z - params.origin.z;
        if (ddx * ddx + ddy * ddy + ddz * ddz < minDotDistSq) {
          continue;
        }
      }
      const progress = i / denom;
      let scale: number;
      if (isFullArc) {
        const marchWave =
          1.0 +
          Math.max(0, Math.sin(progress * Math.PI * 5.0 - elapsedSec * 12.0)) *
            0.32;
        scale = (1.08 - progress * 0.46) * dotScaleBoost * marchWave;
      } else {
        // Smooth tapering idle aiming guide that fades cleanly toward its tip
        const taper = 1.0 - progress * 0.72;
        const gentleWave =
          1.0 +
          Math.max(0, Math.sin(progress * Math.PI * 3.0 - elapsedSec * 5.5)) *
            0.14;
        scale = taper * dotScaleBoost * gentleWave;
      }
      this.dummy.position.set(pt.x, pt.y, pt.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(scale);
      this.dummy.updateMatrix();
      this.instancedDots.setMatrixAt(written, this.dummy.matrix);
      written += 1;
    }

    this.instancedDots.count = written;
    this.instancedDots.instanceMatrix.needsUpdate = true;

    const gadgetDef = GADGET_CATALOG[params.gadgetId];
    const isOverdrive = Boolean(gadgetDef?.isOverdrive);

    if (!isFullArc) {
      // Idle aiming guide: show direction & live wind bend only — hide landing & blast rings
      this.dotMaterial.color.setHex(isOverdrive ? 0xfbbf24 : 0x38f5ff);
      this.landingRing.visible = false;
      this.blastRing.visible = false;
      this.targetBeacon.visible = false;
      this.lastLandingDistanceMeters = null;
      this.lastLandingPoint = null;
      this.lastTargetLocked = false;
      this.lastLandingInWater = false;
      return dotCount;
    }

    const landing = points[fullCount - 1];
    if (landing && fullCount >= 2) {
      const hitSolid = liveArc.landingHitSolid;
      this.landingRing.visible = true;
      this.landingRing.scale.setScalar(1.0 + scaleNorm * 1.05);
      this.applySurfaceOrientation(
        this.landingRing,
        landing.x,
        landing.y,
        landing.z,
        hitSolid,
        liveArc.landingNormal,
        0.08,
        0.05,
      );

      const previewRadii = computePreviewBlastRadius(
        params.gadgetId,
        world.mapScale,
        carveMultiplier,
      );
      const visualBlastRadius = Math.max(1.1, previewRadii.visualRadius);
      const safeWater = params.waterLevel ?? DEFAULT_WATER_LEVEL;
      const outOfIslandBounds =
        landing.x <= 0.6 ||
        landing.x >= world.worldWidth - 0.6 ||
        landing.z <= 0.6 ||
        landing.z >= world.worldDepth - 0.6;
      const landsInWater =
        !hitSolid && (landing.y <= safeWater + 0.22 || outOfIslandBounds);

      // True GPS homing lock ONLY on Seeker Firefly with active droneTarget
      const targetLocked =
        params.gadgetId === "seeker_firefly" &&
        params.droneTarget !== undefined;
      this.lastTargetLocked = targetLocked;
      this.lastLandingInWater = landsInWater;

      if (targetLocked) {
        this.dotMaterial.color.setHex(0xfde047);
        this.ringMaterial.color.setHex(0xfb7185);
      } else if (landsInWater) {
        this.dotMaterial.color.setHex(0xfb923c);
        this.ringMaterial.color.setHex(0xfb923c);
      } else if (isOverdrive) {
        this.dotMaterial.color.setHex(0xfbbf24);
        this.ringMaterial.color.setHex(0xfbbf24);
      } else {
        // Bright cyan warming subtly toward golden-amber at high launch power
        const warmT = clamp((params.power - 0.62) / 0.38, 0, 1) * 0.48;
        this.arcColorScratch
          .copy(this.arcColorLow)
          .lerp(this.arcColorHigh, warmT);
        this.dotMaterial.color.copy(this.arcColorScratch);
        this.ringMaterial.color.copy(this.arcColorScratch);
      }

      const ringPulse = targetLocked
        ? 1.0 + Math.sin(elapsedSec * 9.5) * 0.08
        : 1.0 + Math.sin(elapsedSec * 4.5) * 0.035;
      this.blastRingMaterial.color.setHex(
        targetLocked
          ? 0xfb7185
          : isOverdrive
            ? 0xfb7185
            : landsInWater
              ? 0xfb923c
              : 0xfbbf24,
      );
      this.blastRingMaterial.opacity = targetLocked
        ? 0.94
        : 0.82 + scaleNorm * 0.14;
      this.blastRing.position.copy(this.landingRing.position);
      this.blastRing.quaternion.copy(this.landingRing.quaternion);
      this.blastRing.scale.set(
        visualBlastRadius * ringPulse,
        visualBlastRadius * ringPulse,
        1.0 + scaleNorm * 1.8,
      );
      this.blastRing.visible = true;

      this.targetBeaconMaterial.color.setHex(
        targetLocked
          ? 0xfb7185
          : isOverdrive
            ? 0xfde047
            : landsInWater
              ? 0xfb923c
              : 0x38f5ff,
      );
      this.targetBeaconMaterial.opacity = targetLocked
        ? 0.86
        : 0.64 + scaleNorm * 0.24;
      this.targetBeacon.position.set(
        this.landingRing.position.x,
        this.landingRing.position.y,
        this.landingRing.position.z,
      );
      const beaconWidth = (targetLocked ? 1.25 : 1.0) * (1.0 + scaleNorm * 1.4);
      const beaconHeight = (targetLocked ? 1.28 : 1.0) * (1.0 + scaleNorm * 3.4);
      this.targetBeacon.scale.set(beaconWidth, beaconHeight, beaconWidth);
      this.targetBeacon.visible = true;

      this.lastLandingDistanceMeters = Math.hypot(
        landing.x - params.origin.x,
        landing.z - params.origin.z,
      );
      this.lastLandingPoint = { x: landing.x, y: landing.y, z: landing.z };
    } else {
      this.landingRing.visible = false;
      this.blastRing.visible = false;
      this.targetBeacon.visible = false;
      this.lastLandingDistanceMeters = null;
      this.lastLandingPoint = null;
      this.lastTargetLocked = false;
      this.lastLandingInWater = false;
    }

    return dotCount;
  }

  private applyLegacyGhostArc(
    world: SdfWorld,
    params: TrajectoryPreviewParams,
    wind: Vec3,
    extended: boolean,
    prismWalls?: readonly PrismWallState[],
    shooterId?: string,
    arcScale = 1.0,
  ): number {
    const points = this.getCachedGhostArc(
      world,
      params,
      wind,
      extended,
      prismWalls,
      shooterId,
    );
    const dotCount = Math.min(points.length, MAX_ARC_DOTS);
    if (dotCount === 0) {
      this.ghostDots.count = 0;
      this.ghostLandingRing.visible = false;
      this.lastGhostRenderKey = "";
      return 0;
    }

    const minDotDist = Math.max(0, params.minDotDistanceM ?? 0);
    const ghostRenderKey = `${this.ghostArcCache?.key ?? ""}|${Math.round(arcScale * 20)}|${Math.round(minDotDist * 100)}`;
    if (ghostRenderKey === this.lastGhostRenderKey) {
      return dotCount;
    }
    this.lastGhostRenderKey = ghostRenderKey;

    const denom = Math.max(1, dotCount - 1);
    const dotScaleBoost = arcScale;
    const minDotDistSq = minDotDist * minDotDist;
    let written = 0;
    for (let i = 0; i < dotCount; i++) {
      const pt = points[i];
      if (!pt) {
        continue;
      }
      if (minDotDistSq > 0) {
        const ddx = pt.x - params.origin.x;
        const ddy = pt.y - params.origin.y;
        const ddz = pt.z - params.origin.z;
        if (ddx * ddx + ddy * ddy + ddz * ddz < minDotDistSq) {
          continue;
        }
      }
      const progress = i / denom;
      const scale = (1.08 - progress * 0.52) * dotScaleBoost;
      this.dummy.position.set(pt.x, pt.y, pt.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(scale);
      this.dummy.updateMatrix();
      this.ghostDots.setMatrixAt(written, this.dummy.matrix);
      written += 1;
    }

    this.ghostDots.count = written;
    this.ghostDots.instanceMatrix.needsUpdate = true;

    const landing = points[dotCount - 1];
    if (landing && dotCount >= 2) {
      this.ghostLandingRing.visible = true;
      this.ghostLandingRing.scale.setScalar(1.0 + (arcScale - 1.0) * 0.55);
      this.alignMeshToSurface(this.ghostLandingRing, world, landing, 0.08, 0.05);
    } else {
      this.ghostLandingRing.visible = false;
    }
    return dotCount;
  }
}
