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
  simulateSpeciesSkill,
  type EvoPodState,
  type GadgetId,
  type HardpointSlot,
  type MutationId,
  type SdfWorld,
  type SpeciesId,
  type SpeciesSkillId,
  type Vec3,
  type WindDriftZone,
} from "@critter/shared";

/** Launch power used to sample the partial live wind-curved idle aiming guide. */
export const IDLE_GUIDE_POWER = 0.55;
/** Fraction of the idle wind-curved guide shown without Optic Visor (35%). */
export const IDLE_GUIDE_FRACTION_STANDARD = 0.35;
/** Fraction of the idle wind-curved guide shown with Optic Visor equipped (55%). */
export const IDLE_GUIDE_FRACTION_EXTENDED = 0.55;

/** Optional 3D Tabletop cursor hover target for rendering a crisp pre-charge ground/rival/pod reticle. */
export interface TrajectoryCursorTarget {
  readonly point: Vec3;
  readonly kind: string;
  readonly critterId?: string;
}

/** Aim parameters passed to TrajectoryPreview.update(). */
export interface TrajectoryPreviewParams {
  gadgetId: GadgetId;
  origin: Vec3;
  direction: Vec3;
  power: number;
  droneTarget?: Vec3;
  grappleReach?: number;
  waterLevel?: number;
  speedMultiplier?: number;
  evoPods?: readonly EvoPodState[];
  enemyTargets?: readonly Vec3[];
  elapsedSec?: number;
  /** Minimum distance in meters from origin before drawing arc dots (prevents near-camera occlusion in First-Person Visor). */
  minDotDistanceM?: number;
  /** True while holding Fire to stretch the full live wind-curved trajectory arc & landing ring. */
  charging?: boolean;
  /** True when the player's current LMB charge power sits inside the [0.82, 0.90] Perfect Launch Sweet Spot. */
  inSweetSpot?: boolean;
  /** Exact 3D world impact point from the player's previous turn shot (anchors Last-Shot Crater Flag). */
  lastShotImpact?: Vec3 | null;
  /** Optional 3D Tabletop cursor hover point for rendering an idle ground/rival/pod reticle. */
  cursorTarget?: TrajectoryCursorTarget | null;
  /** Optional PvE Siege Forge mark (2–5) to subtly tint the ballistic arc with the weapon's rune aura (strictly 1 in Online PvP). */
  forgeTier?: number;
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
 * Sample deterministic 3D preview trajectories/fan/drill points for an armed
 * Species Signature Skill using `simulateSpeciesSkill()` against empty dummy enemies.
 */
export function sampleSpeciesSkillPreviewPoints(
  world: SdfWorld,
  params: {
    skillId: SpeciesSkillId;
    origin: Vec3;
    direction: Vec3;
    power?: number;
    wind?: Vec3;
    waterLevel?: number;
    species: SpeciesId;
    equipped: Partial<Record<HardpointSlot, MutationId>>;
  },
): {
  path: Vec3[];
  impactPoints: Vec3[];
  blastRadius: number;
} {
  const sim = simulateSpeciesSkill(
    world,
    [],
    {
      shooterId: "__preview__",
      skillId: params.skillId,
      origin: params.origin,
      direction: params.direction,
      power: params.power ?? 0.75,
      species: params.species,
      equipped: params.equipped,
      apex: null,
    },
    params.wind ?? { x: 0, y: 0, z: 0 },
    params.waterLevel ?? DEFAULT_WATER_LEVEL,
  );
  const impactPoints = sim.impacts.map((imp) => ({ ...imp.position }));
  const blastRadius =
    sim.impacts[0]?.damageRadius ??
    sim.carveOps[0]?.radius ??
    2.5;
  return {
    path: sim.path,
    impactPoints,
    blastRadius,
  };
}

/**
 * Honest, live-wind 3D trajectory preview rendered via dual-layer high-contrast InstancedMesh
 * spheres (dark outline halo + per-instance luminous color gradient):
 * - While idle on ballistic weapons, displays a short wind-curved aiming sightline
 *   (35% standard, 55% with Optic Visor), optional 3D Tabletop hover reticle, and hides landing/blast rings.
 * - While holding Fire (or aiming Seeker Firefly), displays the full real live-wind
 *   trajectory arc + apex clearance ring & altitude stem + exact surface-aligned landing ring,
 *   high-contrast blast-radius ring, and beacon matching `simulateShot()` 1:1.
 * - Also renders persistent Last-Shot Crater Flag, Gale Scatter cone, and Vine Grapple latch beam.
 */
export class TrajectoryPreview {
  public readonly group: THREE.Group;

  private readonly haloDotGeometry: THREE.SphereGeometry;
  private readonly haloDotMaterial: THREE.MeshBasicMaterial;
  private readonly instancedDotHalos: THREE.InstancedMesh;

  private readonly dotGeometry: THREE.SphereGeometry;
  private readonly dotMaterial: THREE.MeshBasicMaterial;
  private readonly instancedDots: THREE.InstancedMesh;

  private readonly apexRingGeometry: THREE.TorusGeometry;
  private readonly apexRingMaterial: THREE.MeshBasicMaterial;
  private readonly apexRing: THREE.Mesh;

  private readonly apexStemGeometry: THREE.CylinderGeometry;
  private readonly apexStemMaterial: THREE.MeshBasicMaterial;
  private readonly apexStem: THREE.Mesh;

  private readonly ringGeometry: THREE.TorusGeometry;
  private readonly ringMaterial: THREE.MeshBasicMaterial;
  private readonly landingRing: THREE.Mesh;

  private readonly blastContrastGeometry: THREE.TorusGeometry;
  private readonly blastContrastMaterial: THREE.MeshBasicMaterial;
  private readonly blastContrastRing: THREE.Mesh;

  private readonly blastRingGeometry: THREE.TorusGeometry;
  private readonly blastRingMaterial: THREE.MeshBasicMaterial;
  private readonly blastRing: THREE.Mesh;

  private readonly targetBeaconGeometry: THREE.CylinderGeometry;
  private readonly targetBeaconMaterial: THREE.MeshBasicMaterial;
  private readonly targetBeacon: THREE.Mesh;

  private readonly cursorReticleGroup: THREE.Group;
  private readonly cursorRingGeometry: THREE.TorusGeometry;
  private readonly cursorRingMaterial: THREE.MeshBasicMaterial;
  private readonly cursorRing: THREE.Mesh;
  private readonly cursorPipGeometry: THREE.SphereGeometry;
  private readonly cursorPipMaterial: THREE.MeshBasicMaterial;
  private readonly cursorPip: THREE.Mesh;

  private readonly ghostDotGeometry: THREE.SphereGeometry;
  private readonly ghostDotMaterial: THREE.MeshBasicMaterial;
  private readonly ghostDots: THREE.InstancedMesh;

  private readonly ghostRingGeometry: THREE.TorusGeometry;
  private readonly ghostRingMaterial: THREE.MeshBasicMaterial;
  private readonly ghostLandingRing: THREE.Mesh;
  private readonly scratchForgeColor = new THREE.Color();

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
  private readonly grapplePulseGeometry: THREE.SphereGeometry;
  private readonly grapplePulseMaterial: THREE.MeshBasicMaterial;
  private readonly grapplePulseBead: THREE.Mesh;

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
  private readonly arcColorStart = new THREE.Color(0x38f5ff);
  private readonly arcColorEnd = new THREE.Color(0xfbbf24);
  private readonly arcColorPulse = new THREE.Color(0xffffff);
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

    // Dark contrast halo layer behind arc dots so even short 17% arcs pop sharply on bright grass/snow
    this.haloDotGeometry = new THREE.SphereGeometry(0.215, 8, 6);
    this.haloDotMaterial = new THREE.MeshBasicMaterial({
      color: 0x071320,
      transparent: true,
      opacity: 0.54,
      depthWrite: false,
    });
    this.instancedDotHalos = new THREE.InstancedMesh(
      this.haloDotGeometry,
      this.haloDotMaterial,
      MAX_ARC_DOTS,
    );
    this.instancedDotHalos.name = "trajectory_arc_dot_halos";
    this.instancedDotHalos.count = 0;
    this.instancedDotHalos.frustumCulled = false;
    this.instancedDotHalos.renderOrder = 1;
    this.group.add(this.instancedDotHalos);

    this.dotGeometry = new THREE.SphereGeometry(0.155, 10, 8);
    this.dotMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.98,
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
    this.instancedDots.renderOrder = 2;
    this.group.add(this.instancedDots);

    // Subtle arc apex marker + altitude drop-stem for immediate 3D cliff clearance reading
    this.apexRingGeometry = new THREE.TorusGeometry(0.26, 0.032, 8, 22);
    this.apexRingMaterial = new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    this.apexRing = new THREE.Mesh(this.apexRingGeometry, this.apexRingMaterial);
    this.apexRing.name = "trajectory_apex_ring";
    this.apexRing.visible = false;
    this.apexRing.quaternion.copy(this.flatQuat);
    this.group.add(this.apexRing);

    this.apexStemGeometry = new THREE.CylinderGeometry(0.018, 0.024, 1, 6, 1, true);
    this.apexStemGeometry.translate(0, 0.5, 0);
    this.apexStemMaterial = new THREE.MeshBasicMaterial({
      color: 0x38f5ff,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.apexStem = new THREE.Mesh(this.apexStemGeometry, this.apexStemMaterial);
    this.apexStem.name = "trajectory_apex_drop_stem";
    this.apexStem.visible = false;
    this.group.add(this.apexStem);

    this.ringGeometry = new THREE.TorusGeometry(0.44, 0.062, 8, 28);
    this.ringMaterial = new THREE.MeshBasicMaterial({
      color: 0x38f5ff,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
    });
    this.landingRing = new THREE.Mesh(this.ringGeometry, this.ringMaterial);
    this.landingRing.name = "trajectory_landing_ring";
    this.landingRing.visible = false;
    this.landingRing.renderOrder = 2;
    this.landingRing.quaternion.copy(this.flatQuat);
    this.group.add(this.landingRing);

    this.blastContrastGeometry = new THREE.TorusGeometry(1.0, 0.062, 8, 44);
    this.blastContrastMaterial = new THREE.MeshBasicMaterial({
      color: 0x071320,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
    });
    this.blastContrastRing = new THREE.Mesh(
      this.blastContrastGeometry,
      this.blastContrastMaterial,
    );
    this.blastContrastRing.name = "trajectory_blast_contrast_ring";
    this.blastContrastRing.visible = false;
    this.blastContrastRing.renderOrder = 1;
    this.blastContrastRing.quaternion.copy(this.flatQuat);
    this.group.add(this.blastContrastRing);

    this.blastRingGeometry = new THREE.TorusGeometry(1.0, 0.036, 8, 44);
    this.blastRingMaterial = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.86,
      depthWrite: false,
    });
    this.blastRing = new THREE.Mesh(
      this.blastRingGeometry,
      this.blastRingMaterial,
    );
    this.blastRing.name = "trajectory_blast_ring";
    this.blastRing.visible = false;
    this.blastRing.renderOrder = 2;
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

    // 3D Tabletop cursor hover reticle (visible while idle when cursorTarget is supplied)
    this.cursorReticleGroup = new THREE.Group();
    this.cursorReticleGroup.name = "trajectory_cursor_reticle";
    this.cursorReticleGroup.visible = false;

    this.cursorRingGeometry = new THREE.TorusGeometry(0.56, 0.048, 8, 28);
    this.cursorRingMaterial = new THREE.MeshBasicMaterial({
      color: 0x38f5ff,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
    });
    this.cursorRing = new THREE.Mesh(
      this.cursorRingGeometry,
      this.cursorRingMaterial,
    );
    this.cursorRing.name = "trajectory_cursor_reticle_ring";
    this.cursorRing.quaternion.copy(this.flatQuat);
    this.cursorReticleGroup.add(this.cursorRing);

    this.cursorPipGeometry = new THREE.SphereGeometry(0.11, 8, 6);
    this.cursorPipMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    this.cursorPip = new THREE.Mesh(
      this.cursorPipGeometry,
      this.cursorPipMaterial,
    );
    this.cursorPip.name = "trajectory_cursor_reticle_pip";
    this.cursorReticleGroup.add(this.cursorPip);
    this.group.add(this.cursorReticleGroup);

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

    this.grapplePulseGeometry = new THREE.SphereGeometry(0.11, 8, 6);
    this.grapplePulseMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    this.grapplePulseBead = new THREE.Mesh(
      this.grapplePulseGeometry,
      this.grapplePulseMaterial,
    );
    this.grapplePulseBead.name = "grapple_pulse_bead";
    this.grapplePreviewGroup.add(this.grapplePulseBead);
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
   * Re-sample the honest live-wind trajectory arc (partial sightline while idle, full arc + apex
   * + landing/blast rings while stretching or aiming Seeker Firefly), optional 3D Tabletop cursor
   * hover reticle, Last-Shot Crater Flag, Gale Scatter cone, or Vine Grapple latch marker.
   */
  public update(
    world: SdfWorld,
    params: TrajectoryPreviewParams,
    wind: Vec3,
    extended: boolean,
    visible: boolean,
    ghostParams?: TrajectoryPreviewParams | null,
    _legacyWalls?: readonly unknown[],
    shooterId?: string,
    arcScale = 1.0,
    carveMultiplier = 1.0,
    cursorTarget?: TrajectoryCursorTarget | null,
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
    const resolvedCursorTarget =
      cursorTarget !== undefined ? cursorTarget : (params.cursorTarget ?? null);
    const elapsedSec = Number.isFinite(params.elapsedSec)
      ? (params.elapsedSec ?? 0)
      : 0;

    if (params.gadgetId === "quake_club") {
      this.hideBallisticArcs();
      this.grapplePreviewGroup.visible = false;
      this.cursorReticleGroup.visible = false;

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
      this.cursorReticleGroup.visible = false;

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

      const latchColor = hit.isPod ? GRAPPLE_POD_COLOR : GRAPPLE_TERRAIN_COLOR;
      this.grappleBeamMaterial.color.setHex(latchColor);
      this.grappleRingMaterial.color.setHex(latchColor);
      this.grapplePulseMaterial.color.setHex(hit.isPod ? 0xfef08a : 0xa7f3d0);

      // Animate a luminous travelling energy bead from shooter to grapple latch point
      const pulseT = (elapsedSec * 2.2) % 1.0;
      this.grapplePulseBead.position.set(
        params.origin.x + dx * pulseT,
        params.origin.y + dy * pulseT,
        params.origin.z + dz * pulseT,
      );
      this.grapplePulseBead.scale.setScalar(
        0.95 + Math.sin(pulseT * Math.PI) * 0.45,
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

    // 2. Optional 3D Tabletop Hover Reticle (while idle, gives crisp tactile feedback on ground/rival/pod)
    let cursorReticleVisible = false;
    if (
      !isFullArc &&
      resolvedCursorTarget &&
      isFiniteVec3(resolvedCursorTarget.point)
    ) {
      const kind = resolvedCursorTarget.kind;
      const isEnemyHover =
        kind === "enemy" || kind === "rival" || kind === "boss";
      const isPodHover = kind === "pod";
      this.cursorRingMaterial.color.setHex(
        isEnemyHover ? 0xfb7185 : isPodHover ? 0xfacc15 : 0x38f5ff,
      );
      this.cursorPipMaterial.color.setHex(
        isEnemyHover ? 0xfef08a : isPodHover ? 0xfef9c3 : 0xe0f2fe,
      );
      this.alignMeshToSurface(
        this.cursorReticleGroup,
        world,
        resolvedCursorTarget.point,
        0.1,
        0.08,
      );
      const hoverPulse =
        1.0 + Math.sin(elapsedSec * (isEnemyHover ? 7.5 : 4.2)) * 0.08;
      const baseScale =
        (isEnemyHover ? 1.25 : 1.0) * (1.0 + (safeArcScale - 1.0) * 0.65);
      this.cursorReticleGroup.scale.setScalar(baseScale * hoverPulse);
      this.cursorReticleGroup.visible = true;
      cursorReticleVisible = true;
    } else {
      this.cursorReticleGroup.visible = false;
    }

    // 3. Persistent Last-Shot Crater Flag (exact world impact from previous turn) vs optional legacy ghost arc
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

    this.group.visible =
      activeCount > 0 ||
      ghostCount > 0 ||
      hasLastShotFlag ||
      cursorReticleVisible;
  }

  /** Dispose all Three.js geometries, materials, and instanced GPU buffers cleanly. */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.instancedDotHalos.dispose();
    this.instancedDots.dispose();
    this.ghostDots.dispose();
    this.haloDotGeometry.dispose();
    this.haloDotMaterial.dispose();
    this.dotGeometry.dispose();
    this.dotMaterial.dispose();
    this.apexRingGeometry.dispose();
    this.apexRingMaterial.dispose();
    this.apexStemGeometry.dispose();
    this.apexStemMaterial.dispose();
    this.ringGeometry.dispose();
    this.ringMaterial.dispose();
    this.blastContrastGeometry.dispose();
    this.blastContrastMaterial.dispose();
    this.blastRingGeometry.dispose();
    this.blastRingMaterial.dispose();
    this.targetBeaconGeometry.dispose();
    this.targetBeaconMaterial.dispose();
    this.cursorRingGeometry.dispose();
    this.cursorRingMaterial.dispose();
    this.cursorPipGeometry.dispose();
    this.cursorPipMaterial.dispose();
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
    this.grapplePulseGeometry.dispose();
    this.grapplePulseMaterial.dispose();
    this.cursorReticleGroup.clear();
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
    this.instancedDotHalos.count = 0;
    this.instancedDots.count = 0;
    this.apexRing.visible = false;
    this.apexStem.visible = false;
    this.landingRing.visible = false;
    this.blastContrastRing.visible = false;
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
    this.cursorReticleGroup.visible = false;
    this.scatterConeGroup.visible = false;
    this.grapplePreviewGroup.visible = false;
  }

  private buildArcCacheKey(
    world: SdfWorld,
    params: TrajectoryPreviewParams,
    samplePower: number,
    windTag: string,
    extended: boolean,
    shooterId?: string,
  ): string {
    const dt = params.droneTarget;
    const droneKey = dt
      ? `${Math.round(dt.x * 200)},${Math.round(dt.y * 200)},${Math.round(dt.z * 200)}`
      : "";
    const spdKey = Math.round((params.speedMultiplier ?? 1.0) * 1000);
    return `${world.seed}|${world.theme}|${world.mapScale}|${world.carveRev}|${world.getCarveLogReadonly().length}|${params.gadgetId}|${Math.round(params.origin.x * 200)},${Math.round(params.origin.y * 200)},${Math.round(params.origin.z * 200)}|${Math.round(params.direction.x * 1000)},${Math.round(params.direction.y * 1000)},${Math.round(params.direction.z * 1000)}|${Math.round(samplePower * 1000)}|${windTag}|${droneKey}|${extended ? 1 : 0}|${Math.round((params.waterLevel ?? -999) * 100)}|${spdKey}|${shooterId ?? ""}`;
  }

  private getCachedLiveArc(
    world: SdfWorld,
    params: TrajectoryPreviewParams,
    samplePower: number,
    wind: Vec3,
    extended: boolean,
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
      params.waterLevel,
      params.speedMultiplier,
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
    shooterId?: string,
  ): Vec3[] {
    const windTag = `${Math.round(wind.x * 100)},${Math.round(wind.y * 100)},${Math.round(wind.z * 100)}`;
    const key = this.buildArcCacheKey(
      world,
      params,
      params.power,
      windTag,
      extended,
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
      params.waterLevel,
      params.speedMultiplier,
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
      this.instancedDotHalos.count = 0;
      this.instancedDots.count = 0;
      this.apexRing.visible = false;
      this.apexStem.visible = false;
      this.landingRing.visible = false;
      this.blastContrastRing.visible = false;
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

    const gadgetDef = GADGET_CATALOG[params.gadgetId];
    const isOverdrive = Boolean(gadgetDef?.isOverdrive);
    const landing = points[fullCount - 1];
    const hitSolid = liveArc.landingHitSolid;
    const safeWater = params.waterLevel ?? DEFAULT_WATER_LEVEL;
    const outOfIslandBounds =
      landing !== undefined &&
      (landing.x <= 0.6 ||
        landing.x >= world.worldWidth - 0.6 ||
        landing.z <= 0.6 ||
        landing.z >= world.worldDepth - 0.6);
    const landsInWater =
      isFullArc &&
      landing !== undefined &&
      !hitSolid &&
      (landing.y <= safeWater + 0.22 || outOfIslandBounds);
    // True GPS homing lock ONLY on Seeker Firefly with active droneTarget
    const targetLocked =
      isFullArc &&
      params.gadgetId === "seeker_firefly" &&
      params.droneTarget !== undefined;

    const sweetSpotFlare =
      isFullArc && Boolean(params.inSweetSpot) && !landsInWater && !targetLocked;

    const forgeTier = Math.max(1, Math.min(5, Math.floor(params.forgeTier ?? 1)));
    const forgeRuneHex =
      forgeTier >= 5
        ? 0xf5c469
        : forgeTier === 4
          ? 0xc084fc
          : forgeTier === 3
            ? 0x38bdf8
            : forgeTier === 2
              ? 0x34d399
              : null;

    // Pick vibrant start->end gradient colors per mode (keeps per-dot luminance punchy over green grass)
    if (!isFullArc) {
      if (isOverdrive) {
        this.arcColorStart.setHex(0xfde047);
        this.arcColorEnd.setHex(0xf97316);
      } else if (forgeRuneHex !== null) {
        this.scratchForgeColor.setHex(forgeRuneHex);
        this.arcColorStart.setHex(0xe2f8ff).lerp(this.scratchForgeColor, 0.52);
        this.arcColorEnd.setHex(forgeRuneHex);
      } else {
        this.arcColorStart.setHex(0x67f8ff);
        this.arcColorEnd.setHex(0x0ea5e9);
      }
    } else if (targetLocked) {
      this.arcColorStart.setHex(0xfef08a);
      this.arcColorEnd.setHex(0xfb7185);
    } else if (landsInWater) {
      this.arcColorStart.setHex(0xfdba74);
      this.arcColorEnd.setHex(0xf43f5e);
    } else if (sweetSpotFlare) {
      // Tactile solar-gold flare celebrating exact [82%–90%] Perfect Launch charge timing (honest physics, no oracle!)
      this.arcColorStart.setHex(0xfef08a);
      this.arcColorEnd.setHex(0xf59e0b);
    } else if (isOverdrive) {
      this.arcColorStart.setHex(0xfef08a);
      this.arcColorEnd.setHex(0xf97316);
    } else {
      // Crisp electric cyan at muzzle warming into golden-amber / hot coral at high stretch power
      const warmT = clamp((params.power - 0.55) / 0.45, 0, 1);
      this.arcColorStart.copy(this.arcColorLow).lerp(this.arcColorHigh, warmT * 0.32);
      this.arcColorEnd.setHex(0xfbbf24).lerp(this.arcColorLow, (1 - warmT) * 0.45);
      if (forgeRuneHex !== null) {
        this.scratchForgeColor.setHex(forgeRuneHex);
        this.arcColorStart.lerp(this.scratchForgeColor, 0.42);
      }
    }

    const minDotDist = Math.max(0, params.minDotDistanceM ?? 0);
    const denom = Math.max(1, dotCount - 1);
    const scaleNorm = clamp((arcScale - 1.0) / 1.4, 0, 1);
    const dotScaleBoost = arcScale * (isFullArc ? 1.22 : 1.0);
    const elapsedSec = Number.isFinite(params.elapsedSec)
      ? (params.elapsedSec ?? 0)
      : 0;
    this.dotMaterial.color.setHex(0xffffff);
    this.dotMaterial.opacity = isFullArc ? 0.98 : 0.82 + scaleNorm * 0.12;
    this.haloDotMaterial.opacity = isFullArc ? 0.58 : 0.44;

    const minDotDistSq = minDotDist * minDotDist;
    this.lastRenderedArcPoints = [];
    let written = 0;
    let apexPt: Vec3 | null = null;
    for (let i = 0; i < dotCount; i++) {
      const pt = points[i];
      if (!pt) {
        continue;
      }
      this.lastRenderedArcPoints.push(pt);
      if (isFullArc && (!apexPt || pt.y > apexPt.y)) {
        apexPt = pt;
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
      let scale: number;
      let pulseGlow = 0;
      if (isFullArc) {
        pulseGlow = Math.max(
          0,
          Math.sin(progress * Math.PI * 5.0 - elapsedSec * 12.0),
        );
        const marchWave = 1.0 + pulseGlow * 0.34;
        scale = (1.1 - progress * 0.42) * dotScaleBoost * marchWave;
      } else {
        // Smooth tapering idle aiming guide that fades cleanly toward its tip
        const taper = 1.0 - progress * 0.68;
        pulseGlow = Math.max(
          0,
          Math.sin(progress * Math.PI * 3.0 - elapsedSec * 5.5),
        );
        const gentleWave = 1.0 + pulseGlow * 0.16;
        scale = taper * dotScaleBoost * gentleWave;
      }
      this.dummy.position.set(pt.x, pt.y, pt.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(scale);
      this.dummy.updateMatrix();
      this.instancedDots.setMatrixAt(written, this.dummy.matrix);
      this.instancedDotHalos.setMatrixAt(written, this.dummy.matrix);

      // Per-instance luminous gradient + white-hot travelling wave highlight
      this.arcColorScratch
        .copy(this.arcColorStart)
        .lerp(this.arcColorEnd, progress)
        .lerp(this.arcColorPulse, pulseGlow * (isFullArc ? 0.55 : 0.3));
      this.instancedDots.setColorAt(written, this.arcColorScratch);
      written += 1;
    }

    this.instancedDots.count = written;
    this.instancedDots.instanceMatrix.needsUpdate = true;
    if (this.instancedDots.instanceColor) {
      this.instancedDots.instanceColor.needsUpdate = true;
    }
    this.instancedDotHalos.count = written;
    this.instancedDotHalos.instanceMatrix.needsUpdate = true;

    if (!isFullArc) {
      // Idle aiming guide: show direction & live wind bend only — hide landing, apex, & blast rings
      this.apexRing.visible = false;
      this.apexStem.visible = false;
      this.landingRing.visible = false;
      this.blastContrastRing.visible = false;
      this.blastRing.visible = false;
      this.targetBeacon.visible = false;
      this.lastLandingDistanceMeters = null;
      this.lastLandingPoint = null;
      this.lastTargetLocked = false;
      this.lastLandingInWater = false;
      return dotCount;
    }

    if (landing && fullCount >= 2) {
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

      // Subtle apex peak ring + altitude drop-stem for immediate 3D cliff clearance readability
      const minApexClearanceY = Math.max(params.origin.y, landing.y) + 1.8;
      if (apexPt && apexPt.y >= minApexClearanceY) {
        this.apexRing.position.set(apexPt.x, apexPt.y, apexPt.z);
        this.apexRing.scale.setScalar(1.0 + scaleNorm * 0.7);
        this.apexRingMaterial.color.copy(this.arcColorStart).lerp(this.arcColorPulse, 0.45);
        this.apexRing.visible = true;

        const groundBelowApex =
          world.getSurfaceY(apexPt.x, apexPt.z) ?? safeWater;
        const stemBottomY = Math.max(safeWater, groundBelowApex);
        const stemHeight = apexPt.y - stemBottomY;
        if (stemHeight > 0.8) {
          this.apexStem.position.set(apexPt.x, stemBottomY, apexPt.z);
          this.apexStem.scale.set(
            1.0 + scaleNorm * 0.5,
            stemHeight,
            1.0 + scaleNorm * 0.5,
          );
          this.apexStemMaterial.color.copy(this.arcColorStart);
          this.apexStem.visible = true;
        } else {
          this.apexStem.visible = false;
        }
      } else {
        this.apexRing.visible = false;
        this.apexStem.visible = false;
      }

      const previewRadii = computePreviewBlastRadius(
        params.gadgetId,
        world.mapScale,
        carveMultiplier,
      );
      const visualBlastRadius = Math.max(1.1, previewRadii.visualRadius);

      this.lastTargetLocked = targetLocked;
      this.lastLandingInWater = landsInWater;

      if (targetLocked) {
        this.ringMaterial.color.setHex(0xfb7185);
      } else if (landsInWater) {
        this.ringMaterial.color.setHex(0xfb923c);
      } else if (sweetSpotFlare) {
        this.ringMaterial.color.setHex(0xfde047);
      } else if (isOverdrive) {
        this.ringMaterial.color.setHex(0xfbbf24);
      } else {
        this.ringMaterial.color.copy(this.arcColorEnd);
      }

      const ringPulse = targetLocked
        ? 1.0 + Math.sin(elapsedSec * 9.5) * 0.08
        : sweetSpotFlare
          ? 1.0 + Math.sin(elapsedSec * 12.0) * 0.065
          : 1.0 + Math.sin(elapsedSec * 4.5) * 0.035;
      this.blastRingMaterial.color.setHex(
        targetLocked
          ? 0xfb7185
          : sweetSpotFlare
            ? 0xfef08a
            : isOverdrive
              ? 0xfb7185
              : landsInWater
                ? 0xfb923c
                : 0xfbbf24,
      );
      this.blastRingMaterial.opacity =
        targetLocked || sweetSpotFlare
          ? 0.96
          : 0.86 + scaleNorm * 0.12;
      this.blastRing.position.copy(this.landingRing.position);
      this.blastRing.quaternion.copy(this.landingRing.quaternion);
      this.blastRing.scale.set(
        visualBlastRadius * ringPulse,
        visualBlastRadius * ringPulse,
        1.0 + scaleNorm * 1.8,
      );
      this.blastRing.visible = true;

      this.blastContrastRing.position.copy(this.landingRing.position);
      this.blastContrastRing.quaternion.copy(this.landingRing.quaternion);
      this.blastContrastRing.scale.set(
        visualBlastRadius * ringPulse,
        visualBlastRadius * ringPulse,
        1.0 + scaleNorm * 1.8,
      );
      this.blastContrastRing.visible = true;

      this.targetBeaconMaterial.color.setHex(
        targetLocked
          ? 0xfb7185
          : sweetSpotFlare || isOverdrive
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
      this.apexRing.visible = false;
      this.apexStem.visible = false;
      this.landingRing.visible = false;
      this.blastContrastRing.visible = false;
      this.blastRing.visible = false;
      this.targetBeacon.visible = false;
      this.lastLandingDistanceMeters = null;
      this.lastLandingPoint = null;
      this.lastTargetLocked = false;
      this.lastLandingInWater = false;
    }

    return dotCount;
  }

  /**
   * Render a crisp preview for an armed Species Signature Skill (drill tunnel, 3-quill fan,
   * bouncing scrap cluster, siege boulder arc, roll line, or updraft blast radius).
   */
  public previewSpeciesSkill(
    world: SdfWorld,
    params: {
      skillId: SpeciesSkillId;
      origin: Vec3;
      direction: Vec3;
      power?: number;
      wind?: Vec3;
      waterLevel?: number;
      species: SpeciesId;
      equipped: Partial<Record<HardpointSlot, MutationId>>;
      arcScale?: number;
    },
  ): number {
    this.scatterConeGroup.visible = false;
    this.grapplePreviewGroup.visible = false;
    this.cursorReticleGroup.visible = false;

    const preview = sampleSpeciesSkillPreviewPoints(world, params);
    const points = preview.path;
    const dotCount = Math.min(points.length, MAX_ARC_DOTS);
    if (dotCount === 0) {
      this.hideBallisticArcs();
      this.group.visible = false;
      return 0;
    }

    const arcScale = params.arcScale ?? 1.0;
    const denom = Math.max(1, dotCount - 1);
    for (let i = 0; i < dotCount; i++) {
      const pt = points[i];
      if (!pt) continue;
      const progress = i / denom;
      const scale = (1.12 - progress * 0.45) * arcScale;
      this.dummy.position.set(pt.x, pt.y, pt.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(scale);
      this.dummy.updateMatrix();
      this.instancedDots.setMatrixAt(i, this.dummy.matrix);
      this.dummy.scale.setScalar(scale * 1.48);
      this.dummy.updateMatrix();
      this.instancedDotHalos.setMatrixAt(i, this.dummy.matrix);
      this.arcColorScratch.setHex(progress > 0.7 ? 0xfacc15 : 0x38bdf8);
      this.instancedDots.setColorAt(i, this.arcColorScratch);
    }
    this.instancedDots.count = dotCount;
    this.instancedDots.instanceMatrix.needsUpdate = true;
    if (this.instancedDots.instanceColor) {
      this.instancedDots.instanceColor.needsUpdate = true;
    }
    this.instancedDotHalos.count = dotCount;
    this.instancedDotHalos.instanceMatrix.needsUpdate = true;

    const landing =
      preview.impactPoints[preview.impactPoints.length - 1] ??
      points[dotCount - 1];
    if (landing) {
      this.landingRing.visible = true;
      this.alignMeshToSurface(this.landingRing, world, landing, 0.1, 0.06);
      this.blastRing.visible = true;
      this.blastRing.scale.setScalar(Math.max(0.5, preview.blastRadius));
      this.alignMeshToSurface(this.blastRing, world, landing, 0.08, 0.04);
      this.lastLandingPoint = { ...landing };
    }
    this.group.visible = true;
    return dotCount;
  }

  private applyLegacyGhostArc(
    world: SdfWorld,
    params: TrajectoryPreviewParams,
    wind: Vec3,
    extended: boolean,
    shooterId?: string,
    arcScale = 1.0,
  ): number {
    const points = this.getCachedGhostArc(
      world,
      params,
      wind,
      extended,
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
