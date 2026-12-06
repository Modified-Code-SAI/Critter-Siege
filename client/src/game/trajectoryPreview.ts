import * as THREE from "three";
import {
  computePreviewBlastRadius,
  computeWindDriftReadout,
  GADGET_CATALOG,
  GALE_SCATTER_CONE_MIN_DOT,
  GALE_SCATTER_REACH,
  sampleAimArc,
  sampleGrappleTarget,
  type EvoPodState,
  type GadgetId,
  type PrismWallState,
  type SdfWorld,
  type Vec3,
  type WindDriftReadout,
} from "@critter/shared";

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
  /** True while actively holding LMB to sweep-charge power (amplifies marching energy wave). */
  charging?: boolean;
  /** Compute wind-drift telemetry vs calm air (used in First-Person Optic Visor or with Optic Visor mutation). */
  computeWindDrift?: boolean;
  /** Show the translucent 3D calm-air reference ring (unlocked by the Optic Visor Crest mutation). */
  showCalmAirAnchor?: boolean;
}

const MAX_ARC_DOTS = 64;
const DEFAULT_GRAPPLE_REACH = 18;
const DEFAULT_WATER_LEVEL = 1.5;
const ZERO_WIND: Vec3 = { x: 0, y: 0, z: 0 };
const SCATTER_CONE_RADIUS =
  GALE_SCATTER_REACH * Math.tan(Math.acos(GALE_SCATTER_CONE_MIN_DOT));
const SCATTER_RAY_COUNT = 5;
const GRAPPLE_TERRAIN_COLOR = 0x34d399;
const GRAPPLE_POD_COLOR = 0xfacc15;
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const LOCAL_FORWARD = new THREE.Vector3(0, 0, 1);

/**
 * Glowing dotted cyan 3D wind-curved trajectory preview rendered via a single
 * InstancedMesh of smooth spheres plus a bold 3D Ground Target Bullseye
 * (inner bullseye ring + dynamic outer Blast Radius Ring + 1.5m vertical Target Pin Beacon),
 * alongside an optional translucent gold Last-Shot Ghost trajectory arc,
 * a Gale Scatter wide-cone wind-shotgun spread preview, and a Vine Grapple
 * latch beam & target ring preview.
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

  private readonly calmAirRingGeometry: THREE.TorusGeometry;
  private readonly calmAirRingMaterial: THREE.MeshBasicMaterial;
  private readonly calmAirRing: THREE.Mesh;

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
  private lastWindDrift: WindDriftReadout | null = null;
  private activeArcCache: { key: string; points: Vec3[] } | null = null;
  private ghostArcCache: { key: string; points: Vec3[] } | null = null;
  private calmArcCache: { key: string; points: Vec3[] } | null = null;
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

    // Translucent gold Last-Shot Ghost trajectory arc & landing ring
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

    // Translucent sky-cyan Optic Visor calm-air reference ring (shows zero-wind aim point)
    this.calmAirRingGeometry = new THREE.TorusGeometry(0.48, 0.036, 8, 28);
    this.calmAirRingMaterial = new THREE.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
    });
    this.calmAirRing = new THREE.Mesh(
      this.calmAirRingGeometry,
      this.calmAirRingMaterial,
    );
    this.calmAirRing.name = "trajectory_calm_air_ring";
    this.calmAirRing.visible = false;
    this.calmAirRing.quaternion.copy(this.flatQuat);
    this.group.add(this.calmAirRing);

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

  /** Return the horizontal distance in meters to the predicted ground/water landing point, or null when inactive. */
  public getLandingDistanceMeters(): number | null {
    return this.lastLandingDistanceMeters;
  }

  /** Return the predicted 3D landing coordinates of the active ballistic arc, or null when inactive. */
  public getLandingPoint(): Vec3 | null {
    return this.lastLandingPoint ? { ...this.lastLandingPoint } : null;
  }

  /** Return true when an enemy critter stands inside the predicted blast radius of the active arc. */
  public isTargetLocked(): boolean {
    return this.lastTargetLocked;
  }

  /** Return true when the predicted active ballistic arc splashes into water instead of solid land. */
  public isLandingInWater(): boolean {
    return this.lastLandingInWater;
  }

  /** Return live wind-drift telemetry comparing the active landing point to calm air, or null when inactive. */
  public getWindDriftReadout(): WindDriftReadout | null {
    return this.lastWindDrift
      ? {
          ...this.lastWindDrift,
          calmLandingPoint: { ...this.lastWindDrift.calmLandingPoint },
        }
      : null;
  }

  /**
   * Re-sample the wind-curved deterministic aim arc (and optional Last-Shot Ghost arc),
   * Gale Scatter wind-shotgun cone, or Vine Grapple latch target marker.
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
      } else if (world.isSolid(hit.target.x, hit.target.y, hit.target.z)) {
        const n = world.sampleNormal(hit.target.x, hit.target.y, hit.target.z);
        this.normalVec.set(n.x, n.y, n.z);
        if (this.normalVec.lengthSq() > 1e-4) {
          this.normalVec.normalize();
        } else {
          this.normalVec.copy(WORLD_UP);
        }
        this.grappleLatchRing.position.set(
          hit.target.x + this.normalVec.x * 0.08,
          hit.target.y + this.normalVec.y * 0.08,
          hit.target.z + this.normalVec.z * 0.08,
        );
        this.alignQuat.setFromUnitVectors(WORLD_UP, this.normalVec);
        this.grappleLatchRing.quaternion
          .copy(this.alignQuat)
          .multiply(this.flatQuat);
      } else {
        this.grappleLatchRing.position.set(
          hit.target.x,
          hit.target.y + 0.08,
          hit.target.z,
        );
        this.grappleLatchRing.quaternion.copy(this.flatQuat);
      }

      this.grapplePreviewGroup.visible = true;
      this.group.visible = true;
      return;
    }

    this.scatterConeGroup.visible = false;
    this.grapplePreviewGroup.visible = false;

    const activeCount = this.applyArc(
      world,
      params,
      wind,
      extended,
      this.instancedDots,
      this.landingRing,
      true,
      prismWalls,
      shooterId,
      droneView,
      carveMultiplier,
    );

    const ghostCount = ghostParams
      ? this.applyArc(
          world,
          ghostParams,
          wind,
          extended,
          this.ghostDots,
          this.ghostLandingRing,
          false,
          prismWalls,
          shooterId,
          droneView,
          carveMultiplier,
        )
      : 0;

    if (!ghostParams || ghostCount === 0) {
      this.ghostDots.count = 0;
      this.ghostLandingRing.visible = false;
      this.lastGhostRenderKey = "";
    }

    // Compute live wind-drift readout for First-Person Optic Visor and optional 3D calm-air reference ring
    const gadgetDef = GADGET_CATALOG[params.gadgetId];
    const windSpeed = Math.hypot(wind.x, wind.z);
    if (
      activeCount > 0 &&
      this.lastLandingPoint &&
      (params.computeWindDrift || params.showCalmAirAnchor) &&
      gadgetDef?.windAffected &&
      windSpeed >= 0.25
    ) {
      const calmPoints = this.getCachedAimArc(
        "calm",
        world,
        params,
        ZERO_WIND,
        extended,
        prismWalls,
        shooterId,
      );
      const calmLanding = calmPoints[calmPoints.length - 1];
      if (calmLanding && calmPoints.length >= 2) {
        const drift = computeWindDriftReadout(
          params.direction,
          this.lastLandingPoint,
          calmLanding,
        );
        this.lastWindDrift = drift;
        if (params.showCalmAirAnchor && drift.totalMeters >= 0.8) {
          this.calmAirRing.visible = true;
          this.calmAirRing.scale.setScalar(droneView ? 1.85 : 1.0);
          if (world.isSolid(calmLanding.x, calmLanding.y, calmLanding.z)) {
            const n = world.sampleNormal(
              calmLanding.x,
              calmLanding.y,
              calmLanding.z,
            );
            this.normalVec.set(n.x, n.y, n.z);
            if (this.normalVec.lengthSq() > 1e-4) {
              this.normalVec.normalize();
            } else {
              this.normalVec.copy(WORLD_UP);
            }
            this.calmAirRing.position.set(
              calmLanding.x + this.normalVec.x * 0.08,
              calmLanding.y + this.normalVec.y * 0.08,
              calmLanding.z + this.normalVec.z * 0.08,
            );
            this.alignQuat.setFromUnitVectors(WORLD_UP, this.normalVec);
            this.calmAirRing.quaternion
              .copy(this.alignQuat)
              .multiply(this.flatQuat);
          } else {
            this.calmAirRing.position.set(
              calmLanding.x,
              calmLanding.y + 0.06,
              calmLanding.z,
            );
            this.calmAirRing.quaternion.copy(this.flatQuat);
          }
        } else {
          this.calmAirRing.visible = false;
        }
      } else {
        this.lastWindDrift = null;
        this.calmAirRing.visible = false;
      }
    } else {
      this.lastWindDrift = null;
      this.calmAirRing.visible = false;
    }

    this.group.visible = activeCount > 0 || ghostCount > 0;
  }

  /** Dispose all Three.js geometries and materials cleanly. */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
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
    this.calmAirRingGeometry.dispose();
    this.calmAirRingMaterial.dispose();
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
    this.scatterConeGroup.clear();
    this.grapplePreviewGroup.clear();
    this.group.clear();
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
    this.lastWindDrift = null;
    this.ghostDots.count = 0;
    this.ghostLandingRing.visible = false;
    this.lastGhostRenderKey = "";
    this.calmAirRing.visible = false;
  }

  private hideAll(): void {
    this.group.visible = false;
    this.hideBallisticArcs();
    this.scatterConeGroup.visible = false;
    this.grapplePreviewGroup.visible = false;
  }

  private getCachedAimArc(
    slot: "active" | "ghost" | "calm",
    world: SdfWorld,
    params: TrajectoryPreviewParams,
    wind: Vec3,
    extended: boolean,
    prismWalls?: readonly PrismWallState[],
    shooterId?: string,
  ): Vec3[] {
    const dt = params.droneTarget;
    const droneKey = dt
      ? `${Math.round(dt.x * 200)},${Math.round(dt.y * 200)},${Math.round(dt.z * 200)}`
      : "";
    let wallKey = "";
    if (prismWalls && prismWalls.length > 0) {
      for (let i = 0; i < prismWalls.length; i++) {
        const w = prismWalls[i];
        if (w) {
          wallKey += `${i > 0 ? "," : ""}${w.id}`;
        }
      }
    }
    const key = `${world.seed}|${world.theme}|${world.mapScale}|${world.getCarveLogReadonly().length}|${params.gadgetId}|${Math.round(params.origin.x * 200)},${Math.round(params.origin.y * 200)},${Math.round(params.origin.z * 200)}|${Math.round(params.direction.x * 1000)},${Math.round(params.direction.y * 1000)},${Math.round(params.direction.z * 1000)}|${Math.round(params.power * 1000)}|${Math.round(wind.x * 100)},${Math.round(wind.y * 100)},${Math.round(wind.z * 100)}|${droneKey}|${extended ? 1 : 0}|${Math.round((params.waterLevel ?? -999) * 100)}|${wallKey}|${shooterId ?? ""}`;
    const existing =
      slot === "active"
        ? this.activeArcCache
        : slot === "ghost"
          ? this.ghostArcCache
          : this.calmArcCache;
    if (existing && existing.key === key) {
      return existing.points;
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
    const entry = { key, points };
    if (slot === "active") {
      this.activeArcCache = entry;
    } else if (slot === "ghost") {
      this.ghostArcCache = entry;
    } else {
      this.calmArcCache = entry;
    }
    return points;
  }

  private applyArc(
    world: SdfWorld,
    params: TrajectoryPreviewParams,
    wind: Vec3,
    extended: boolean,
    dotsMesh: THREE.InstancedMesh,
    ringMesh: THREE.Mesh,
    isActiveArc: boolean,
    prismWalls?: readonly PrismWallState[],
    shooterId?: string,
    droneView = false,
    carveMultiplier = 1.0,
  ): number {
    const points = this.getCachedAimArc(
      isActiveArc ? "active" : "ghost",
      world,
      params,
      wind,
      extended,
      prismWalls,
      shooterId,
    );
    const dotCount = Math.min(points.length, MAX_ARC_DOTS);

    if (dotCount === 0) {
      dotsMesh.count = 0;
      ringMesh.visible = false;
      if (isActiveArc) {
        this.blastRing.visible = false;
        this.targetBeacon.visible = false;
        this.lastLandingDistanceMeters = null;
        this.lastLandingPoint = null;
        this.lastTargetLocked = false;
        this.lastLandingInWater = false;
      } else {
        this.lastGhostRenderKey = "";
      }
      return 0;
    }

    const minDotDist = Math.max(0, params.minDotDistanceM ?? 0);
    if (!isActiveArc) {
      const ghostRenderKey = `${this.ghostArcCache?.key ?? ""}|${droneView ? 1 : 0}|${Math.round(minDotDist * 100)}`;
      if (ghostRenderKey === this.lastGhostRenderKey) {
        return dotCount;
      }
      this.lastGhostRenderKey = ghostRenderKey;
    }

    const denom = Math.max(1, dotCount - 1);
    const isChargingArc = isActiveArc && Boolean(params.charging);
    const dotScaleBoost =
      (droneView ? (isActiveArc ? 2.95 : 2.15) : 1.0) *
      (isChargingArc ? 1.18 : 1.0);
    const elapsedSec = Number.isFinite(params.elapsedSec) ? (params.elapsedSec ?? 0) : 0;
    if (isActiveArc) {
      this.dotMaterial.opacity = isChargingArc ? 0.98 : droneView ? 0.96 : 0.9;
    }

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
      // Smooth size taper + lively forward-traveling energy wave along active ballistic arc
      const waveFreq = isChargingArc ? 12.5 : 7.5;
      const waveAmp = isChargingArc ? 0.34 : 0.22;
      const marchWave = isActiveArc
        ? 1.0 + Math.max(0, Math.sin(progress * Math.PI * 5.0 - elapsedSec * waveFreq)) * waveAmp
        : 1.0;
      const scale = (1.08 - progress * 0.52) * dotScaleBoost * marchWave;
      this.dummy.position.set(pt.x, pt.y, pt.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(scale);
      this.dummy.updateMatrix();
      dotsMesh.setMatrixAt(written, this.dummy.matrix);
      written += 1;
    }

    dotsMesh.count = written;
    dotsMesh.instanceMatrix.needsUpdate = true;

    const landing = points[dotCount - 1];
    if (landing && dotCount >= 2) {
      const hitSolid = world.isSolid(landing.x, landing.y, landing.z);
      ringMesh.visible = true;
      ringMesh.scale.setScalar(droneView ? (isActiveArc ? 2.15 : 1.75) : 1.0);
      if (hitSolid) {
        const n = world.sampleNormal(landing.x, landing.y, landing.z);
        this.normalVec.set(n.x, n.y, n.z);
        if (this.normalVec.lengthSq() > 1e-4) {
          this.normalVec.normalize();
        } else {
          this.normalVec.copy(WORLD_UP);
        }
        ringMesh.position.set(
          landing.x + this.normalVec.x * 0.08,
          landing.y + this.normalVec.y * 0.08,
          landing.z + this.normalVec.z * 0.08,
        );
        this.alignQuat.setFromUnitVectors(WORLD_UP, this.normalVec);
        ringMesh.quaternion.copy(this.alignQuat).multiply(this.flatQuat);
      } else {
        ringMesh.position.set(landing.x, landing.y + 0.05, landing.z);
        ringMesh.quaternion.copy(this.flatQuat);
      }

      if (isActiveArc) {
        const gadgetDef = GADGET_CATALOG[params.gadgetId];
        const isOverdrive = Boolean(gadgetDef?.isOverdrive);
        const previewRadii = computePreviewBlastRadius(
          params.gadgetId,
          world.mapScale,
          carveMultiplier,
        );
        const visualBlastRadius = Math.max(1.1, previewRadii.visualRadius);
        const blastRadius = Math.max(1.4, previewRadii.damageRadius);
        const safeWater = params.waterLevel ?? DEFAULT_WATER_LEVEL;
        const outOfIslandBounds =
          landing.x <= 0.6 ||
          landing.x >= world.worldWidth - 0.6 ||
          landing.z <= 0.6 ||
          landing.z >= world.worldDepth - 0.6;
        const landsInWater =
          !hitSolid && (landing.y <= safeWater + 0.22 || outOfIslandBounds);

        let targetLocked = false;
        if (params.enemyTargets && params.enemyTargets.length > 0) {
          const checkRadiusSq = (blastRadius + 0.55) * (blastRadius + 0.55);
          for (const enemyPos of params.enemyTargets) {
            const dx = enemyPos.x - landing.x;
            const dy = enemyPos.y + 0.5 - landing.y;
            const dz = enemyPos.z - landing.z;
            if (dx * dx + dy * dy + dz * dz <= checkRadiusSq) {
              targetLocked = true;
              break;
            }
          }
        }
        this.lastTargetLocked = targetLocked;
        this.lastLandingInWater = landsInWater;

        const arcColor = targetLocked
          ? 0xfde047
          : isOverdrive
            ? 0xfbbf24
            : landsInWater
              ? 0xfb923c
              : 0x38f5ff;
        this.dotMaterial.color.setHex(arcColor);
        this.ringMaterial.color.setHex(targetLocked ? 0xfb7185 : arcColor);

        const ringPulse = targetLocked
          ? 1.0 + Math.sin(elapsedSec * 9.5) * 0.08
          : 1.0 + Math.sin(elapsedSec * 3.8) * 0.03;
        this.blastRingMaterial.color.setHex(
          targetLocked ? 0xfb7185 : isOverdrive ? 0xfb7185 : landsInWater ? 0xfb923c : 0xfbbf24,
        );
        this.blastRingMaterial.opacity = droneView
          ? 0.96
          : targetLocked
            ? 0.92
            : 0.78;
        this.blastRing.position.copy(ringMesh.position);
        this.blastRing.quaternion.copy(ringMesh.quaternion);
        this.blastRing.scale.set(
          visualBlastRadius * ringPulse,
          visualBlastRadius * ringPulse,
          droneView ? 3.2 : 1.0,
        );
        this.blastRing.visible = true;

        this.targetBeaconMaterial.color.setHex(
          targetLocked ? 0xfb7185 : isOverdrive ? 0xfde047 : landsInWater ? 0xfb923c : 0x38f5ff,
        );
        this.targetBeaconMaterial.opacity = droneView ? 0.9 : targetLocked ? 0.76 : 0.58;
        this.targetBeacon.position.set(
          ringMesh.position.x,
          ringMesh.position.y,
          ringMesh.position.z,
        );
        this.targetBeacon.scale.set(
          droneView ? 3.2 : targetLocked ? 1.25 : 1.0,
          droneView ? 8.8 : targetLocked ? 1.28 : 1.0,
          droneView ? 3.2 : targetLocked ? 1.25 : 1.0,
        );
        this.targetBeacon.visible = true;

        this.lastLandingDistanceMeters = Math.hypot(
          landing.x - params.origin.x,
          landing.z - params.origin.z,
        );
        this.lastLandingPoint = { x: landing.x, y: landing.y, z: landing.z };
      }
    } else {
      ringMesh.visible = false;
      if (isActiveArc) {
        this.blastRing.visible = false;
        this.targetBeacon.visible = false;
        this.lastLandingDistanceMeters = null;
        this.lastLandingPoint = null;
        this.lastTargetLocked = false;
        this.lastLandingInWater = false;
      }
    }

    return dotCount;
  }
}
