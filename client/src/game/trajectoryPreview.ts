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
  sampleCalmAimArc,
  sampleGrappleTarget,
  type EvoPodState,
  type GadgetId,
  type PrismWallState,
  type SdfWorld,
  type Vec3,
  type WindDriftReadout,
  type WindDriftZone,
} from "@critter/shared";
import { PERFECT_LAUNCH_TOLERANCE } from "./inputController.js";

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
  /** True while actively sweeping Charge-to-Notch launch power. */
  charging?: boolean;
  /** Live sweep launch power while `charging === true`. */
  chargePower?: number;
  /** True when live `chargePower` lies within ±3% of dialed `power` (Target Notch sweet spot). */
  inSweetSpot?: boolean;
  /** Exact 3D world impact point from the player's previous turn shot (anchors Last-Shot Crater Flag). */
  lastShotImpact?: Vec3 | null;
  /** Legacy flag retained for compatibility; calm-air wind-drift zone is always computed automatically. */
  computeWindDrift?: boolean;
  /** Legacy flag retained for compatibility; Wind-Drift Halo renders for all wind-affected weapons. */
  showCalmAirAnchor?: boolean;
}

const MAX_ARC_DOTS = 64;
const DEFAULT_GRAPPLE_REACH = 18;
const DEFAULT_WATER_LEVEL = 1.5;
const MIN_CHARGE_POWER = 0.15;
const WIND_DRIFT_VISIBILITY_MIN_M = 0.45;
const SCATTER_CONE_RADIUS =
  GALE_SCATTER_REACH * Math.tan(Math.acos(GALE_SCATTER_CONE_MIN_DOT));
const SCATTER_RAY_COUNT = 5;
const GRAPPLE_TERRAIN_COLOR = 0x34d399;
const GRAPPLE_POD_COLOR = 0xfacc15;
const CHARGE_COLOR_RISING = 0x38f5ff;
const CHARGE_COLOR_SWEET_SPOT = 0xfde047;
const CHARGE_COLOR_OVERCHARGE = 0xfb7185;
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
 * Calm-Air 3D trajectory preview rendered via a single InstancedMesh of smooth spheres
 * plus a 3D Ground Target Bullseye, translucent Wind-Drift Halo & Downwind Arrow
 * (tightened 50% with Optic Visor), live Charge-to-Notch glowing bead, persistent
 * Last-Shot Crater Flag, Gale Scatter cone preview, and Vine Grapple latch marker.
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

  // Translucent Wind-Drift Halo Ring & Downwind Arrow
  private readonly windDriftHaloGeometry: THREE.TorusGeometry;
  private readonly windDriftHaloMaterial: THREE.MeshBasicMaterial;
  private readonly windDriftHaloRing: THREE.Mesh;

  private readonly windDriftArrowGroup: THREE.Group;
  private readonly windDriftShaftGeometry: THREE.CylinderGeometry;
  private readonly windDriftShaftMaterial: THREE.MeshBasicMaterial;
  private readonly windDriftShaftMesh: THREE.Mesh;
  private readonly windDriftHeadGeometry: THREE.ConeGeometry;
  private readonly windDriftHeadMaterial: THREE.MeshBasicMaterial;
  private readonly windDriftHeadMesh: THREE.Mesh;

  // Glowing Charge-to-Notch Progress Bead riding along the calm-air arc
  private readonly chargeMarkerGeometry: THREE.SphereGeometry;
  private readonly chargeMarkerMaterial: THREE.MeshBasicMaterial;
  private readonly chargeMarkerMesh: THREE.Mesh;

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
  private lastLandingDistanceMeters: number | null = null;
  private lastLandingPoint: Vec3 | null = null;
  private lastTargetLocked = false;
  private lastLandingInWater = false;
  private lastWindHaloInWater = false;
  private lastWindDrift: WindDriftReadout | null = null;
  private lastWindDriftZone: WindDriftZone | null = null;
  private activeCalmArcCache: {
    key: string;
    points: Vec3[];
    flightTimeSec: number;
    landingHitSolid: boolean;
    landingNormal: Vec3;
  } | null = null;
  private windHaloCache: {
    key: string;
    driftZone: WindDriftZone;
    haloX: number;
    haloY: number;
    haloZ: number;
    haloHitSolid: boolean;
    haloNormal: Vec3;
    haloInWater: boolean;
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

    // Translucent Wind-Drift Halo Ring (scaled by uncertaintyRadius; tightened ~50% with Optic Visor)
    this.windDriftHaloGeometry = new THREE.TorusGeometry(1.0, 0.042, 8, 36);
    this.windDriftHaloMaterial = new THREE.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
    });
    this.windDriftHaloRing = new THREE.Mesh(
      this.windDriftHaloGeometry,
      this.windDriftHaloMaterial,
    );
    this.windDriftHaloRing.name = "trajectory_wind_drift_halo";
    this.windDriftHaloRing.visible = false;
    this.windDriftHaloRing.quaternion.copy(this.flatQuat);
    this.group.add(this.windDriftHaloRing);

    // Translucent Downwind Arrow connecting calm-air landing ring toward Wind-Drift Halo
    this.windDriftArrowGroup = new THREE.Group();
    this.windDriftArrowGroup.name = "trajectory_wind_drift_arrow";
    this.windDriftArrowGroup.visible = false;

    this.windDriftShaftGeometry = new THREE.CylinderGeometry(
      0.036,
      0.036,
      1.0,
      8,
      1,
    );
    this.windDriftShaftGeometry.rotateX(Math.PI * 0.5);
    this.windDriftShaftGeometry.translate(0, 0, 0.5);
    this.windDriftShaftMaterial = new THREE.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
    });
    this.windDriftShaftMesh = new THREE.Mesh(
      this.windDriftShaftGeometry,
      this.windDriftShaftMaterial,
    );
    this.windDriftShaftMesh.name = "trajectory_wind_drift_arrow_shaft";
    this.windDriftArrowGroup.add(this.windDriftShaftMesh);

    this.windDriftHeadGeometry = new THREE.ConeGeometry(0.18, 0.44, 10);
    this.windDriftHeadGeometry.rotateX(Math.PI * 0.5);
    this.windDriftHeadMaterial = new THREE.MeshBasicMaterial({
      color: 0xbae6fd,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    this.windDriftHeadMesh = new THREE.Mesh(
      this.windDriftHeadGeometry,
      this.windDriftHeadMaterial,
    );
    this.windDriftHeadMesh.name = "trajectory_wind_drift_arrow_head";
    this.windDriftArrowGroup.add(this.windDriftHeadMesh);
    this.group.add(this.windDriftArrowGroup);

    // Live Charge-to-Notch glowing bead sphere riding along the calm-air arc
    this.chargeMarkerGeometry = new THREE.SphereGeometry(0.24, 14, 10);
    this.chargeMarkerMaterial = new THREE.MeshBasicMaterial({
      color: CHARGE_COLOR_RISING,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
    });
    this.chargeMarkerMesh = new THREE.Mesh(
      this.chargeMarkerGeometry,
      this.chargeMarkerMaterial,
    );
    this.chargeMarkerMesh.name = "trajectory_charge_marker";
    this.chargeMarkerMesh.visible = false;
    this.group.add(this.chargeMarkerMesh);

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

  /** Return the horizontal distance in meters to the calm-air landing point, or null when inactive. */
  public getLandingDistanceMeters(): number | null {
    return this.lastLandingDistanceMeters;
  }

  /** Return the 3D calm-air landing coordinates of the active ballistic arc, or null when inactive. */
  public getLandingPoint(): Vec3 | null {
    return this.lastLandingPoint ? { ...this.lastLandingPoint } : null;
  }

  /**
   * Return true ONLY when Seeker Firefly has an active GPS homing lock (`droneTarget !== undefined`).
   * Standard ballistic weapons never expose an oracle TARGET LOCK cheat light.
   */
  public isTargetLocked(): boolean {
    return this.lastTargetLocked;
  }

  /** Return true when the calm-air ballistic arc splashes into water instead of solid land. */
  public isLandingInWater(): boolean {
    return this.lastLandingInWater;
  }

  /** Return estimated wind-drift telemetry derived from calm-air flight time, or null when negligible/immune. */
  public getWindDriftReadout(): WindDriftReadout | null {
    return this.lastWindDrift
      ? {
          ...this.lastWindDrift,
          calmLandingPoint: { ...this.lastWindDrift.calmLandingPoint },
        }
      : null;
  }

  /** Return the full estimated WindDriftZone (driftVec, uncertaintyRadius, relativeWindAngleRad), or null when inactive. */
  public getWindDriftZone(): WindDriftZone | null {
    return this.lastWindDriftZone
      ? {
          ...this.lastWindDriftZone,
          driftVec: { ...this.lastWindDriftZone.driftVec },
        }
      : null;
  }

  /**
   * Re-sample the calm-air deterministic aim arc, Wind-Drift Halo & Arrow, live Charge-to-Notch bead,
   * persistent Last-Shot Crater Flag, Gale Scatter cone, or Vine Grapple latch marker.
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
    droneView = false,
    carveMultiplier = 1.0,
  ): void {
    if (this.disposed || !visible) {
      this.hideAll();
      return;
    }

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

    // 1. Sample Calm-Air Primary Arc (zero-wind!) + exact flight time & cached landing normal
    const calmArc = this.getCachedCalmArc(
      world,
      params,
      extended,
      prismWalls,
      shooterId,
    );
    const activeCount = this.applyActiveCalmArc(
      world,
      params,
      calmArc,
      droneView,
      carveMultiplier,
    );

    // 2. Last-Shot Crater Flag (exact world impact from previous turn) vs optional legacy ghost arc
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
      this.lastShotFlagGroup.scale.setScalar(droneView ? 1.85 : 1.0);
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
            droneView,
          )
        : 0;
      if (!ghostParams || ghostCount === 0) {
        this.ghostDots.count = 0;
        this.ghostLandingRing.visible = false;
        this.lastGhostRenderKey = "";
      }
    }

    // 3. Wind-Drift Halo & Downwind Arrow derived from calm-air flight duration (SDF cached when stationary)
    const gadgetDef = GADGET_CATALOG[params.gadgetId];
    const windAffected = Boolean(gadgetDef?.windAffected);
    const landing = this.lastLandingPoint;
    if (activeCount > 0 && landing) {
      const safeWater = params.waterLevel ?? DEFAULT_WATER_LEVEL;
      const haloCacheKey = `${calmArc.key}|${Math.round(wind.x * 100)},${Math.round(wind.y * 100)},${Math.round(wind.z * 100)}|${windAffected ? 1 : 0}|${extended ? 1 : 0}`;
      let haloData =
        this.windHaloCache && this.windHaloCache.key === haloCacheKey
          ? this.windHaloCache
          : null;

      if (!haloData) {
        const driftZone = estimateWindDriftZone(
          params.direction,
          calmArc.flightTimeSec,
          wind,
          windAffected,
          extended,
        );
        const haloX = landing.x + driftZone.driftVec.x * 0.85;
        const haloZ = landing.z + driftZone.driftVec.z * 0.85;
        let haloY = landing.y + 0.12;
        let haloHitSolid = false;
        const haloNormal: Vec3 = { x: 0, y: 1, z: 0 };
        let haloInWater = this.lastLandingInWater;

        if (windAffected && driftZone.driftMeters >= WIND_DRIFT_VISIBILITY_MIN_M) {
          const surfY = world.getSurfaceY(haloX, haloZ);
          const outOfBounds =
            haloX <= 0.6 ||
            haloX >= world.worldWidth - 0.6 ||
            haloZ <= 0.6 ||
            haloZ >= world.worldDepth - 0.6;
          if (surfY !== null && Math.abs(surfY - landing.y) <= 8.0) {
            haloY = surfY;
            haloHitSolid = true;
            world.sampleNormalInto(haloX, surfY, haloZ, haloNormal);
            haloInWater = surfY <= safeWater + 0.15 || outOfBounds;
          } else {
            haloInWater =
              outOfBounds ||
              surfY === null ||
              surfY <= safeWater + 0.15;
          }
        }

        haloData = {
          key: haloCacheKey,
          driftZone,
          haloX,
          haloY,
          haloZ,
          haloHitSolid,
          haloNormal,
          haloInWater,
        };
        this.windHaloCache = haloData;
      }

      const driftZone = haloData.driftZone;
      this.lastWindDriftZone = driftZone;
      this.lastWindHaloInWater = haloData.haloInWater;

      if (windAffected && driftZone.driftMeters >= WIND_DRIFT_VISIBILITY_MIN_M) {
        this.lastWindDrift = {
          lateralMeters: driftZone.lateralMeters,
          rangeMeters: driftZone.rangeMeters,
          totalMeters: driftZone.driftMeters,
          calmLandingPoint: { ...landing },
        };

        const haloRadius = Math.max(0.45, driftZone.uncertaintyRadius);
        this.applySurfaceOrientation(
          this.windDriftHaloRing,
          haloData.haloX,
          haloData.haloY,
          haloData.haloZ,
          haloData.haloHitSolid,
          haloData.haloNormal,
          0.1,
          0.0,
        );
        this.windDriftHaloRing.scale.set(
          haloRadius,
          haloRadius,
          droneView ? 2.6 : 1.0,
        );
        this.windDriftHaloMaterial.opacity = extended ? 0.72 : 0.56;
        this.windDriftHaloRing.visible = true;

        const startY = landing.y + 0.14;
        const endY = this.windDriftHaloRing.position.y + 0.04;
        const adx = haloData.haloX - landing.x;
        const ady = endY - startY;
        const adz = haloData.haloZ - landing.z;
        const arrowDist = Math.hypot(adx, ady, adz);
        if (arrowDist >= 0.35) {
          this.windDriftArrowGroup.position.set(landing.x, startY, landing.z);
          this.dirVec.set(adx / arrowDist, ady / arrowDist, adz / arrowDist);
          this.windDriftArrowGroup.quaternion.setFromUnitVectors(
            LOCAL_FORWARD,
            this.dirVec,
          );
          const headLen = 0.44;
          const shaftLen = Math.max(0.12, arrowDist - headLen);
          this.windDriftShaftMesh.scale.set(
            droneView ? 1.8 : 1.0,
            droneView ? 1.8 : 1.0,
            shaftLen,
          );
          this.windDriftHeadMesh.position.set(0, 0, shaftLen + headLen * 0.5);
          this.windDriftHeadMesh.scale.setScalar(droneView ? 1.8 : 1.0);
          this.windDriftArrowGroup.visible = true;
        } else {
          this.windDriftArrowGroup.visible = false;
        }
      } else {
        this.lastWindDrift = null;
        this.windDriftHaloRing.visible = false;
        this.windDriftArrowGroup.visible = false;
      }
    } else {
      this.lastWindDriftZone = null;
      this.lastWindDrift = null;
      this.lastWindHaloInWater = false;
      this.windDriftHaloRing.visible = false;
      this.windDriftArrowGroup.visible = false;
    }

    // 4. Live Charge-Progress Bead riding along the calm-air arc while charging
    if (
      activeCount >= 2 &&
      params.charging === true &&
      params.chargePower !== undefined &&
      Number.isFinite(params.chargePower)
    ) {
      const powerSpan = params.power - MIN_CHARGE_POWER;
      const progress =
        powerSpan <= 1e-4
          ? params.chargePower >= params.power - PERFECT_LAUNCH_TOLERANCE
            ? 1
            : 0
          : clamp((params.chargePower - MIN_CHARGE_POWER) / powerSpan, 0, 1);
      const sampledPos = this.samplePolylineAtFraction(
        calmArc.points,
        progress,
      );
      this.chargeMarkerMesh.position.set(
        sampledPos.x,
        sampledPos.y,
        sampledPos.z,
      );
      const inSweetSpot = Boolean(params.inSweetSpot);
      const overcharged =
        !inSweetSpot && params.chargePower > params.power + PERFECT_LAUNCH_TOLERANCE;
      const elapsedSec = Number.isFinite(params.elapsedSec)
        ? (params.elapsedSec ?? 0)
        : 0;
      const baseScale = droneView ? 2.2 : 1.0;
      if (inSweetSpot) {
        this.chargeMarkerMaterial.color.setHex(CHARGE_COLOR_SWEET_SPOT);
        const pulse = 1.38 + Math.sin(elapsedSec * 16.0) * 0.14;
        this.chargeMarkerMesh.scale.setScalar(baseScale * pulse);
      } else if (overcharged) {
        this.chargeMarkerMaterial.color.setHex(CHARGE_COLOR_OVERCHARGE);
        const overshootScale =
          1.18 + Math.min(0.28, (params.chargePower - params.power) * 0.55);
        this.chargeMarkerMesh.scale.setScalar(baseScale * overshootScale);
      } else {
        this.chargeMarkerMaterial.color.setHex(CHARGE_COLOR_RISING);
        this.chargeMarkerMesh.scale.setScalar(baseScale * 1.05);
      }
      this.chargeMarkerMesh.visible = true;
    } else {
      this.chargeMarkerMesh.visible = false;
    }

    this.group.visible = activeCount > 0 || ghostCount > 0 || hasLastShotFlag;
  }

  /** Return true when the wind-drift halo center lands over water (or calm landing when wind-immune). */
  public isWindDriftHaloInWater(): boolean {
    return this.lastWindHaloInWater;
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
    this.windDriftHaloGeometry.dispose();
    this.windDriftHaloMaterial.dispose();
    this.windDriftShaftGeometry.dispose();
    this.windDriftShaftMaterial.dispose();
    this.windDriftHeadGeometry.dispose();
    this.windDriftHeadMaterial.dispose();
    this.chargeMarkerGeometry.dispose();
    this.chargeMarkerMaterial.dispose();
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
    this.windDriftArrowGroup.clear();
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
    this.lastWindHaloInWater = false;
    this.lastWindDrift = null;
    this.lastWindDriftZone = null;
    this.ghostDots.count = 0;
    this.ghostLandingRing.visible = false;
    this.lastGhostRenderKey = "";
    this.windDriftHaloRing.visible = false;
    this.windDriftArrowGroup.visible = false;
    this.chargeMarkerMesh.visible = false;
    this.lastShotFlagGroup.visible = false;
  }

  private hideAll(): void {
    this.group.visible = false;
    this.hideBallisticArcs();
    this.scatterConeGroup.visible = false;
    this.grapplePreviewGroup.visible = false;
  }

  private samplePolylineAtFraction(points: readonly Vec3[], frac: number): Vec3 {
    const n = points.length;
    const first = points[0] ?? { x: 0, y: 0, z: 0 };
    const last = points[n - 1] ?? first;
    if (n <= 1 || frac <= 0) {
      return first;
    }
    if (frac >= 1) {
      return last;
    }
    const scaled = frac * (n - 1);
    const idx = Math.min(n - 2, Math.floor(scaled));
    const localT = scaled - idx;
    const a = points[idx] ?? first;
    const b = points[idx + 1] ?? last;
    return {
      x: a.x + (b.x - a.x) * localT,
      y: a.y + (b.y - a.y) * localT,
      z: a.z + (b.z - a.z) * localT,
    };
  }

  private buildArcCacheKey(
    world: SdfWorld,
    params: TrajectoryPreviewParams,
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
    return `${world.seed}|${world.theme}|${world.mapScale}|${world.carveRev}|${world.getCarveLogReadonly().length}|${params.gadgetId}|${Math.round(params.origin.x * 200)},${Math.round(params.origin.y * 200)},${Math.round(params.origin.z * 200)}|${Math.round(params.direction.x * 1000)},${Math.round(params.direction.y * 1000)},${Math.round(params.direction.z * 1000)}|${Math.round(params.power * 1000)}|${windTag}|${droneKey}|${extended ? 1 : 0}|${Math.round((params.waterLevel ?? -999) * 100)}|${wallKey}|${shooterId ?? ""}`;
  }

  private getCachedCalmArc(
    world: SdfWorld,
    params: TrajectoryPreviewParams,
    extended: boolean,
    prismWalls?: readonly PrismWallState[],
    shooterId?: string,
  ): {
    key: string;
    points: Vec3[];
    flightTimeSec: number;
    landingHitSolid: boolean;
    landingNormal: Vec3;
  } {
    const key = this.buildArcCacheKey(
      world,
      params,
      "calm",
      extended,
      prismWalls,
      shooterId,
    );
    if (this.activeCalmArcCache && this.activeCalmArcCache.key === key) {
      return this.activeCalmArcCache;
    }
    const sampled = sampleCalmAimArc(
      world,
      params,
      extended,
      prismWalls,
      shooterId,
      params.waterLevel,
    );
    const dotCount = Math.min(sampled.points.length, MAX_ARC_DOTS);
    const landing = dotCount >= 2 ? sampled.points[dotCount - 1] : undefined;
    let landingHitSolid = false;
    const landingNormal: Vec3 = { x: 0, y: 1, z: 0 };
    if (landing) {
      landingHitSolid = world.isSolid(landing.x, landing.y, landing.z);
      if (landingHitSolid) {
        world.sampleNormalInto(landing.x, landing.y, landing.z, landingNormal);
      }
    }
    this.activeCalmArcCache = {
      key,
      points: sampled.points,
      flightTimeSec: sampled.flightTimeSec,
      landingHitSolid,
      landingNormal,
    };
    return this.activeCalmArcCache;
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

  private applyActiveCalmArc(
    world: SdfWorld,
    params: TrajectoryPreviewParams,
    calmArc: {
      points: readonly Vec3[];
      landingHitSolid: boolean;
      landingNormal: Vec3;
    },
    droneView: boolean,
    carveMultiplier: number,
  ): number {
    const points = calmArc.points;
    const dotCount = Math.min(points.length, MAX_ARC_DOTS);
    if (dotCount === 0) {
      this.instancedDots.count = 0;
      this.landingRing.visible = false;
      this.blastRing.visible = false;
      this.targetBeacon.visible = false;
      this.lastLandingDistanceMeters = null;
      this.lastLandingPoint = null;
      this.lastTargetLocked = false;
      this.lastLandingInWater = false;
      return 0;
    }

    const minDotDist = Math.max(0, params.minDotDistanceM ?? 0);
    const denom = Math.max(1, dotCount - 1);
    const isChargingArc = Boolean(params.charging);
    const dotScaleBoost =
      (droneView ? 2.95 : 1.0) * (isChargingArc ? 1.18 : 1.0);
    const elapsedSec = Number.isFinite(params.elapsedSec)
      ? (params.elapsedSec ?? 0)
      : 0;
    this.dotMaterial.opacity = isChargingArc ? 0.98 : droneView ? 0.96 : 0.9;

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
      const waveFreq = isChargingArc ? 12.5 : 7.5;
      const waveAmp = isChargingArc ? 0.34 : 0.22;
      const marchWave =
        1.0 +
        Math.max(0, Math.sin(progress * Math.PI * 5.0 - elapsedSec * waveFreq)) *
          waveAmp;
      const scale = (1.08 - progress * 0.52) * dotScaleBoost * marchWave;
      this.dummy.position.set(pt.x, pt.y, pt.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(scale);
      this.dummy.updateMatrix();
      this.instancedDots.setMatrixAt(written, this.dummy.matrix);
      written += 1;
    }

    this.instancedDots.count = written;
    this.instancedDots.instanceMatrix.needsUpdate = true;

    const landing = points[dotCount - 1];
    if (landing && dotCount >= 2) {
      const hitSolid = calmArc.landingHitSolid;
      this.landingRing.visible = true;
      this.landingRing.scale.setScalar(droneView ? 2.15 : 1.0);
      this.applySurfaceOrientation(
        this.landingRing,
        landing.x,
        landing.y,
        landing.z,
        hitSolid,
        calmArc.landingNormal,
        0.08,
        0.05,
      );

      const gadgetDef = GADGET_CATALOG[params.gadgetId];
      const isOverdrive = Boolean(gadgetDef?.isOverdrive);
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

      // No TARGET LOCK oracle cheat on standard ballistics — only true Seeker Firefly GPS homing lock!
      const targetLocked =
        params.gadgetId === "seeker_firefly" &&
        params.droneTarget !== undefined;
      this.lastTargetLocked = targetLocked;
      this.lastLandingInWater = landsInWater;

      const sweetGlow = isChargingArc && Boolean(params.inSweetSpot);
      const arcColor = sweetGlow
        ? CHARGE_COLOR_SWEET_SPOT
        : targetLocked
          ? 0xfde047
          : isOverdrive
            ? 0xfbbf24
            : landsInWater
              ? 0xfb923c
              : 0x38f5ff;
      this.dotMaterial.color.setHex(arcColor);
      this.ringMaterial.color.setHex(
        sweetGlow
          ? CHARGE_COLOR_SWEET_SPOT
          : targetLocked
            ? 0xfb7185
            : arcColor,
      );

      const ringPulse =
        sweetGlow || targetLocked
          ? 1.0 + Math.sin(elapsedSec * 9.5) * 0.08
          : 1.0 + Math.sin(elapsedSec * 3.8) * 0.03;
      this.blastRingMaterial.color.setHex(
        sweetGlow
          ? CHARGE_COLOR_SWEET_SPOT
          : targetLocked
            ? 0xfb7185
            : isOverdrive
              ? 0xfb7185
              : landsInWater
                ? 0xfb923c
                : 0xfbbf24,
      );
      this.blastRingMaterial.opacity = droneView
        ? 0.96
        : sweetGlow || targetLocked
          ? 0.92
          : 0.78;
      this.blastRing.position.copy(this.landingRing.position);
      this.blastRing.quaternion.copy(this.landingRing.quaternion);
      this.blastRing.scale.set(
        visualBlastRadius * ringPulse,
        visualBlastRadius * ringPulse,
        droneView ? 3.2 : 1.0,
      );
      this.blastRing.visible = true;

      this.targetBeaconMaterial.color.setHex(
        sweetGlow
          ? CHARGE_COLOR_SWEET_SPOT
          : targetLocked
            ? 0xfb7185
            : isOverdrive
              ? 0xfde047
              : landsInWater
                ? 0xfb923c
                : 0x38f5ff,
      );
      this.targetBeaconMaterial.opacity = droneView
        ? 0.9
        : sweetGlow || targetLocked
          ? 0.84
          : 0.58;
      this.targetBeacon.position.set(
        this.landingRing.position.x,
        this.landingRing.position.y,
        this.landingRing.position.z,
      );
      this.targetBeacon.scale.set(
        droneView ? 3.2 : sweetGlow || targetLocked ? 1.25 : 1.0,
        droneView ? 8.8 : sweetGlow || targetLocked ? 1.28 : 1.0,
        droneView ? 3.2 : sweetGlow || targetLocked ? 1.25 : 1.0,
      );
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
    droneView = false,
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
    const ghostRenderKey = `${this.ghostArcCache?.key ?? ""}|${droneView ? 1 : 0}|${Math.round(minDotDist * 100)}`;
    if (ghostRenderKey === this.lastGhostRenderKey) {
      return dotCount;
    }
    this.lastGhostRenderKey = ghostRenderKey;

    const denom = Math.max(1, dotCount - 1);
    const dotScaleBoost = droneView ? 2.15 : 1.0;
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
      this.ghostLandingRing.scale.setScalar(droneView ? 1.75 : 1.0);
      this.alignMeshToSurface(this.ghostLandingRing, world, landing, 0.08, 0.05);
    } else {
      this.ghostLandingRing.visible = false;
    }
    return dotCount;
  }
}
