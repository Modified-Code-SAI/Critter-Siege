import * as THREE from "three";
import {
  clamp,
  SDF_DIMS,
  type SdfWorld,
  type TurnPhase,
  type Vec3,
} from "@critter/shared";

/** Supported camera perspective modes for Critter Siege gameplay. */
export type CameraMode =
  | "tabletop"
  | "shot_cam"
  | "spectator_drone"
  | "flood_cam";

/** Per-frame context passed to CameraRig.update(). */
export interface CameraUpdateContext {
  targetPos: Vec3;
  yaw: number;
  pitch: number;
  phase: TurnPhase;
  localAlive: boolean;
  shotPos: Vec3 | null;
  world: SdfWorld;
  dtSec: number;
  waterLevel?: number;
}

const DEFAULT_FOV = 64;
const CAMERA_NEAR = 0.1;
const CAMERA_FAR = 1100;

export const TABLETOP_MIN_PITCH = 0.32;
export const TABLETOP_MAX_PITCH = 1.28;
export const TABLETOP_DEFAULT_PITCH = 0.64;
export const TABLETOP_DEFAULT_ZOOM = 0.34;
export const TABLETOP_OVERVIEW_ZOOM = 0.86;
const TABLETOP_OVERVIEW_THRESHOLD = 0.6;
const TABLETOP_ZOOM_STEP_DIVISOR = 30.0;
const TABLETOP_CLIFF_CLEARANCE = 0.6;

const FLOOD_CAM_RADIUS_RATIO = 0.72;
const FLOOD_CAM_HEIGHT_RATIO = 0.72;
const FLOOD_CAM_ORBIT_SPEED = 0.28;
const FLOOD_CAM_WATER_CLEARANCE = 8.0;

const SHOT_CAM_RAY_STEP = 0.25;
const SHOT_CAM_PULLBACK_MARGIN = 0.45;
const SHOT_CAM_SDF_CLEARANCE = 0.28;
const SHOT_CAM_MIN_ARM = 1.8;

const SHOT_VANTAGE_BACK_DISTANCES: readonly number[] = [
  3.5, 5.5, 7.5, 10, 13, 17, 22, 28,
];
const SHOT_VANTAGE_LIFTS: readonly number[] = [2, 4, 6, 9, 12, 16, 20, 26];
const SHOT_VANTAGE_FLANK_DISTANCES: readonly number[] = [5, 8, 12, 16, 22];
const SHOT_VANTAGE_FLANK_SIGNS: readonly number[] = [1, -1];

const DEFAULT_ISLAND_CENTER = new THREE.Vector3(
  SDF_DIMS.nx * SDF_DIMS.voxelSize * 0.5,
  SDF_DIMS.ny * SDF_DIMS.voxelSize * 0.25,
  SDF_DIMS.nz * SDF_DIMS.voxelSize * 0.5,
);

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/**
 * Unified Tabletop Three.js camera rig for Critter Siege with smart critter-focused
 * diorama framing, smooth zoom from combat close-up to full-island overview, SDF cliff
 * clearance guard, dramatic automatic Projectile Shot Cam, KO Spectator Drone, and
 * panoramic Round 5 Flood Cam.
 */
export class CameraRig {
  public readonly camera: THREE.PerspectiveCamera;

  private mode: CameraMode = "tabletop";
  private lastUpdatedMode: CameraMode | null = null;
  private spectatorOverride = false;
  private shotCamActive = false;
  private prevPhase: TurnPhase | null = null;
  private lastLocalAlive = true;
  private initialized = false;

  private tabletopYaw = Math.PI * 0.25;
  private tabletopPitch = TABLETOP_DEFAULT_PITCH;
  private tabletopZoom = TABLETOP_DEFAULT_ZOOM;
  private floodOrbitYaw = Math.PI * 0.25;

  private readonly currentPos = new THREE.Vector3(
    DEFAULT_ISLAND_CENTER.x,
    22,
    DEFAULT_ISLAND_CENTER.z + 32,
  );
  private readonly currentLookAt = DEFAULT_ISLAND_CENTER.clone();
  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredLookAt = new THREE.Vector3();
  private readonly lastShotPos = DEFAULT_ISLAND_CENTER.clone();
  private readonly shotTravelDir = new THREE.Vector3(0, 0, 1);
  private hasLastShotPos = false;
  private baseFov = DEFAULT_FOV;
  private currentFov = DEFAULT_FOV;

  private shakeScale = 1.0;
  private shakeIntensity = 0;
  private shakeDurationSec = 0;
  private shakeElapsedSec = 0;
  private shakePhase = 0;

  private fovKickDelta = 0;
  private fovKickDurationSec = 0;
  private fovKickElapsedSec = 0;

  public constructor(aspect = 16 / 9) {
    const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
    this.camera = new THREE.PerspectiveCamera(
      DEFAULT_FOV,
      safeAspect,
      CAMERA_NEAR,
      CAMERA_FAR,
    );
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLookAt);
  }

  /** Reset transient match camera state so Match 2+ snaps cleanly onto the new island instead of swooping from Match 1 coordinates. */
  public resetForNewMatch(): void {
    this.initialized = false;
    this.lastUpdatedMode = null;
    this.spectatorOverride = false;
    this.shotCamActive = false;
    this.prevPhase = null;
    this.lastLocalAlive = true;
    this.hasLastShotPos = false;
    this.tabletopYaw = Math.PI * 0.25;
    this.tabletopPitch = TABLETOP_DEFAULT_PITCH;
    this.tabletopZoom = TABLETOP_DEFAULT_ZOOM;
    this.shakeIntensity = 0;
    this.shakeDurationSec = 0;
    this.shakeElapsedSec = 0;
    this.fovKickDelta = 0;
    this.fovKickDurationSec = 0;
    this.fovKickElapsedSec = 0;
    this.mode = "tabletop";
    this.currentFov = this.baseFov;
    if (Math.abs(this.camera.fov - this.baseFov) > 0.01) {
      this.camera.fov = this.baseFov;
      this.camera.updateProjectionMatrix();
    }
  }

  /** Set the base Tabletop / Shot Cam field of view in degrees (clamped to 50..85). */
  public setBaseFov(fov: number): void {
    const safeFov = clamp(finiteOr(fov, DEFAULT_FOV), 50, 85);
    this.baseFov = safeFov;
    this.currentFov = safeFov;
    const finalFov = clamp(this.currentFov + this.getFovKickOffset(), 40, 95);
    if (Math.abs(this.camera.fov - finalFov) > 0.01) {
      this.camera.fov = finalFov;
      this.camera.updateProjectionMatrix();
    }
  }

  /** Return the configured base field of view in degrees. */
  public getBaseFov(): number {
    return this.baseFov;
  }

  /** Set the screen-shake intensity multiplier (0..1; 0 disables shake and FOV kicks). */
  public setShakeScale(scale: number): void {
    const safeScale = clamp(finiteOr(scale, 1.0), 0, 1);
    this.shakeScale = safeScale;
    if (safeScale <= 0) {
      this.shakeIntensity = 0;
      this.shakeDurationSec = 0;
      this.shakeElapsedSec = 0;
      this.fovKickDelta = 0;
      this.fovKickDurationSec = 0;
      this.fovKickElapsedSec = 0;
    }
  }

  /** Return the configured screen-shake intensity multiplier (0..1). */
  public getShakeScale(): number {
    return this.shakeScale;
  }

  /** Return the currently active camera mode. */
  public getMode(): CameraMode {
    return this.mode;
  }

  /** Orbit and zoom the Tabletop or Spectator Drone camera smoothly around the island. */
  public orbitTabletop(deltaYaw: number, deltaPitch: number, deltaZoom = 0): void {
    const dYaw = finiteOr(deltaYaw, 0);
    const dPitch = finiteOr(deltaPitch, 0);
    const dZoom = finiteOr(deltaZoom, 0);
    this.tabletopYaw += dYaw;
    this.tabletopPitch = clamp(
      this.tabletopPitch + dPitch,
      TABLETOP_MIN_PITCH,
      TABLETOP_MAX_PITCH,
    );
    this.tabletopZoom = clamp(
      this.tabletopZoom + dZoom / TABLETOP_ZOOM_STEP_DIVISOR,
      0,
      1,
    );
  }

  /** Smoothly toggle Tabletop zoom between default Combat Zoom (0.34) and Full-Island Overview (0.86) without changing camera mode. */
  public toggleOverviewZoom(): void {
    this.tabletopZoom =
      this.tabletopZoom >= TABLETOP_OVERVIEW_THRESHOLD
        ? TABLETOP_DEFAULT_ZOOM
        : TABLETOP_OVERVIEW_ZOOM;
  }

  /** Orient the Tabletop camera to an inviting 3/4 diorama angle behind the critter's facing direction (`aimYaw`). */
  public orientTabletopBehind(aimYaw: number): void {
    if (Number.isFinite(aimYaw)) {
      this.tabletopYaw = aimYaw + Math.PI + 0.3;
    }
  }

  /** Return the camera-relative horizontal forward yaw so WASD walks cleanly aligned with screen directions. */
  public getMoveReferenceYaw(): number {
    return this.tabletopYaw + Math.PI;
  }

  /** Return the normalized Tabletop zoom factor in [0..1] (used to scale trajectory arc dots cleanly). */
  public getZoomNormalized(): number {
    return this.tabletopZoom;
  }

  /** Return the current Tabletop orbit pitch in radians (0.32..1.28). */
  public getTabletopPitch(): number {
    return this.tabletopPitch;
  }

  /** Return the current Tabletop orbit yaw in radians. */
  public getTabletopYaw(): number {
    return this.tabletopYaw;
  }

  /** Force or clear dead-player spectator drone mode. */
  public setSpectatorOverride(isDeadSpectator: boolean): void {
    this.spectatorOverride = isDeadSpectator;
    this.syncImmediateMode();
  }

  /** Force or clear temporary projectile shot-cam mode, optionally seeding horizontal travel direction. */
  public setShotCamActive(active: boolean, initialDir?: Vec3): void {
    this.shotCamActive = active;
    this.hasLastShotPos = false;
    if (
      active &&
      initialDir &&
      Number.isFinite(initialDir.x) &&
      Number.isFinite(initialDir.z)
    ) {
      const horizLen = Math.hypot(initialDir.x, initialDir.z);
      if (horizLen > 1e-3) {
        this.shotTravelDir.set(
          initialDir.x / horizLen,
          0,
          initialDir.z / horizLen,
        );
      }
    }
    this.syncImmediateMode();
  }

  /** Trigger brief decaying tactical camera screen-shake (scaled to blast radius and user shakeScale). */
  public triggerShake(intensity: number, durationSec = 0.32): void {
    const scaled = finiteOr(intensity, 0) * this.shakeScale;
    const safeIntensity = clamp(scaled, 0, 1.5);
    const safeDuration = clamp(finiteOr(durationSec, 0.32), 0.05, 1.2);
    if (safeIntensity <= 0) {
      return;
    }
    this.shakeIntensity = Math.min(
      1.5,
      Math.max(this.shakeIntensity, safeIntensity),
    );
    this.shakeDurationSec = Math.max(
      this.shakeDurationSec - this.shakeElapsedSec,
      safeDuration,
    );
    this.shakeElapsedSec = 0;
  }

  /** Trigger a brief decaying kinetic FOV punch on heavy launches, explosions, and Overdrive impacts. */
  public triggerFovKick(deltaFov: number, durationSec = 0.26): void {
    if (this.shakeScale <= 0) {
      return;
    }
    const safeDelta = clamp(finiteOr(deltaFov, 0) * this.shakeScale, -10, 14);
    const safeDuration = clamp(finiteOr(durationSec, 0.26), 0.06, 0.9);
    if (Math.abs(safeDelta) < 0.1) {
      return;
    }
    if (Math.abs(safeDelta) >= Math.abs(this.fovKickDelta)) {
      this.fovKickDelta = safeDelta;
    }
    this.fovKickDurationSec = Math.max(
      this.fovKickDurationSec - this.fovKickElapsedSec,
      safeDuration,
    );
    this.fovKickElapsedSec = 0;
  }

  /** Return the current instantaneous FOV kick offset in degrees (used by tests). */
  public getFovKickOffset(): number {
    if (
      this.fovKickDurationSec <= 0 ||
      this.fovKickElapsedSec >= this.fovKickDurationSec
    ) {
      return 0;
    }
    const remain = 1 - this.fovKickElapsedSec / this.fovKickDurationSec;
    return this.fovKickDelta * remain * remain;
  }

  /** Update viewport aspect ratio cleanly. */
  public resize(aspect: number): void {
    if (!Number.isFinite(aspect) || aspect <= 0) {
      return;
    }
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  /** Advance active camera mode priority, SDF clearance guards, damping, and projection FOV. */
  public update(ctx: CameraUpdateContext): void {
    const safeDt = clamp(finiteOr(ctx.dtSec, 0.016), 0, 0.25);
    const centerY = ctx.world.worldHeight * 0.25;
    const targetX = finiteOr(ctx.targetPos.x, ctx.world.centerX);
    const targetY = finiteOr(ctx.targetPos.y, centerY);
    const targetZ = finiteOr(ctx.targetPos.z, ctx.world.centerZ);

    // Leaving RESOLVING into RETREAT or ACTIVE clears shot_cam once shotPos is null
    if (
      this.prevPhase === "RESOLVING" &&
      (ctx.phase === "RETREAT" || ctx.phase === "ACTIVE")
    ) {
      if (ctx.shotPos === null) {
        this.shotCamActive = false;
        this.hasLastShotPos = false;
      }
    } else if (
      this.shotCamActive &&
      ctx.shotPos === null &&
      ctx.phase !== "RESOLVING"
    ) {
      this.shotCamActive = false;
      this.hasLastShotPos = false;
    }
    this.prevPhase = ctx.phase;
    this.lastLocalAlive = ctx.localAlive;

    const prevMode = this.lastUpdatedMode ?? this.mode;
    this.mode = this.resolveMode(ctx);

    const snapImmediate = !this.initialized;
    let dampRate = 9.5;
    const targetFov = this.baseFov;

    if (this.mode === "flood_cam") {
      dampRate = 4.5;
      this.computeFloodCamPose(ctx.world, safeDt, targetY, ctx.waterLevel);
    } else if (this.mode === "shot_cam") {
      dampRate = 13.5;
      this.computeShotCamPose(ctx.shotPos, ctx.world);
    } else if (this.mode === "spectator_drone") {
      dampRate = 8.5;
      this.computeSpectatorDronePose(ctx.world);
    } else {
      dampRate = prevMode === "shot_cam" ? 7.5 : 10.0;
      this.computeTabletopPose(targetX, targetY, targetZ, ctx.world);
    }

    if (snapImmediate) {
      this.currentPos.copy(this.desiredPos);
      this.currentLookAt.copy(this.desiredLookAt);
      this.initialized = true;
    } else if (
      this.mode === "shot_cam" &&
      prevMode !== "shot_cam" &&
      this.currentPos.distanceTo(this.desiredPos) > 16.0
    ) {
      this.currentPos.lerp(this.desiredPos, 0.82);
      this.currentLookAt.copy(this.desiredLookAt);
      if (
        ctx.world.isSolid(
          this.currentPos.x,
          this.currentPos.y,
          this.currentPos.z,
        )
      ) {
        this.currentPos.copy(this.desiredPos);
      }
    } else {
      const alpha = safeDt > 0 ? 1 - Math.exp(-dampRate * safeDt) : 1;
      this.currentPos.lerp(this.desiredPos, alpha);
      this.currentLookAt.lerp(this.desiredLookAt, alpha);

      if (
        (this.mode === "tabletop" || this.mode === "shot_cam") &&
        ctx.world.isSolid(
          this.currentPos.x,
          this.currentPos.y,
          this.currentPos.z,
        )
      ) {
        this.currentPos.copy(this.desiredPos);
      }
    }

    // Final hard safety guard: tabletop & shot_cam may never end up inside solid SDF rock
    if (
      this.mode === "tabletop" &&
      ctx.world.sample(
        this.currentPos.x,
        this.currentPos.y,
        this.currentPos.z,
      ) < TABLETOP_CLIFF_CLEARANCE
    ) {
      const surfY = ctx.world.getSurfaceY(
        this.currentPos.x,
        this.currentPos.z,
      );
      if (surfY !== null) {
        this.currentPos.y = Math.max(this.currentPos.y, surfY + 2.4);
      }
      if (
        ctx.world.isSolid(
          this.currentPos.x,
          this.currentPos.y,
          this.currentPos.z,
        )
      ) {
        this.currentPos.y = Math.max(
          this.currentPos.y,
          ctx.world.worldHeight + 4.0,
        );
      }
    } else if (
      this.mode === "shot_cam" &&
      ctx.world.isSolid(
        this.currentPos.x,
        this.currentPos.y,
        this.currentPos.z,
      )
    ) {
      this.currentPos.y = Math.max(
        this.currentPos.y,
        ctx.world.worldHeight + 4.0,
      );
    }

    // Hard safety guard in flood_cam: never dip beneath the rising deluge crest
    if (this.mode === "flood_cam") {
      const safeWater =
        ctx.waterLevel !== undefined && Number.isFinite(ctx.waterLevel)
          ? ctx.waterLevel
          : 2.0;
      const minFloodCamY = safeWater + FLOOD_CAM_WATER_CLEARANCE;
      if (this.currentPos.y < minFloodCamY) {
        this.currentPos.y = minFloodCamY;
      }
    }

    let fovKick = 0;
    if (this.fovKickDurationSec > 0) {
      this.fovKickElapsedSec += safeDt;
      if (this.fovKickElapsedSec >= this.fovKickDurationSec) {
        this.fovKickDelta = 0;
        this.fovKickDurationSec = 0;
        this.fovKickElapsedSec = 0;
      } else {
        const remain = 1 - this.fovKickElapsedSec / this.fovKickDurationSec;
        fovKick = this.fovKickDelta * remain * remain;
      }
    }

    const fovAlpha =
      snapImmediate ? 1 : safeDt > 0 ? 1 - Math.exp(-14 * safeDt) : 1;
    const baseNextFov =
      this.currentFov + (targetFov - this.currentFov) * fovAlpha;
    this.currentFov =
      Math.abs(baseNextFov - targetFov) > 0.01 ? baseNextFov : targetFov;
    const finalFov = clamp(this.currentFov + fovKick, 40, 95);
    if (Math.abs(finalFov - this.camera.fov) > 0.01) {
      this.camera.fov = finalFov;
      this.camera.updateProjectionMatrix();
    }

    this.camera.position.copy(this.currentPos);
    if (this.shakeIntensity > 0 && this.shakeDurationSec > 0) {
      this.shakeElapsedSec += safeDt;
      if (this.shakeElapsedSec >= this.shakeDurationSec) {
        this.shakeIntensity = 0;
        this.shakeDurationSec = 0;
        this.shakeElapsedSec = 0;
      } else {
        const remain = 1 - this.shakeElapsedSec / this.shakeDurationSec;
        const amp = this.shakeIntensity * remain * remain;
        this.shakePhase += safeDt * 58;
        const sx = Math.sin(this.shakePhase * 1.13) * amp;
        const sy = Math.cos(this.shakePhase * 1.47) * amp * 0.72;
        const sz = Math.sin(this.shakePhase * 0.89 + 1.3) * amp * 0.65;
        this.camera.position.set(
          this.currentPos.x + sx,
          this.currentPos.y + sy,
          this.currentPos.z + sz,
        );
        if (
          (this.mode === "tabletop" || this.mode === "shot_cam") &&
          ctx.world.isSolid(
            this.camera.position.x,
            this.camera.position.y,
            this.camera.position.z,
          )
        ) {
          this.camera.position.copy(this.currentPos);
        }
      }
    }
    this.camera.lookAt(this.currentLookAt);
    this.lastUpdatedMode = this.mode;
  }

  private resolveMode(ctx: CameraUpdateContext): CameraMode {
    if (ctx.phase === "FINAL_FLOOD") {
      return "flood_cam";
    }
    if (ctx.shotPos !== null || this.shotCamActive) {
      return "shot_cam";
    }
    if ((!ctx.localAlive && ctx.phase !== "LOBBY") || this.spectatorOverride) {
      return "spectator_drone";
    }
    return "tabletop";
  }

  private syncImmediateMode(): void {
    if (this.prevPhase === "FINAL_FLOOD") {
      this.mode = "flood_cam";
    } else if (this.shotCamActive) {
      this.mode = "shot_cam";
    } else if (
      (!this.lastLocalAlive &&
        this.prevPhase !== null &&
        this.prevPhase !== "LOBBY") ||
      this.spectatorOverride
    ) {
      this.mode = "spectator_drone";
    } else {
      this.mode = "tabletop";
    }
    const effectiveFov = this.currentFov + this.getFovKickOffset();
    if (Math.abs(this.camera.fov - effectiveFov) > 0.01) {
      this.camera.fov = effectiveFov;
      this.camera.updateProjectionMatrix();
    }
  }

  private computeTabletopPose(
    tx: number,
    ty: number,
    tz: number,
    world: SdfWorld,
  ): void {
    const minDist = world.mapScale === "grand" ? 16.0 : 14.0;
    const maxDist = Math.max(52.0, world.worldWidth * 0.9);
    const effectiveDist =
      minDist + (maxDist - minDist) * Math.pow(this.tabletopZoom, 1.35);

    const centerY = world.worldHeight * 0.25;
    const centerBlend = 0.22 + this.tabletopZoom * 0.56;
    const critterY = ty + 1.0;

    const anchorX = tx + (world.centerX - tx) * centerBlend;
    const anchorY = critterY + (centerY - critterY) * centerBlend;
    const anchorZ = tz + (world.centerZ - tz) * centerBlend;

    const cosP = Math.cos(this.tabletopPitch);
    const sinP = Math.sin(this.tabletopPitch);
    const posX = anchorX + Math.sin(this.tabletopYaw) * cosP * effectiveDist;
    let posY = anchorY + sinP * effectiveDist;
    const posZ = anchorZ + Math.cos(this.tabletopYaw) * cosP * effectiveDist;

    // SDF cliff clearance guard so close Tabletop orbits never clip inside solid rock
    if (world.sample(posX, posY, posZ) < TABLETOP_CLIFF_CLEARANCE) {
      const surfY = world.getSurfaceY(posX, posZ);
      if (surfY !== null) {
        posY = Math.max(posY, surfY + 2.4);
      }
      let lifts = 0;
      while (
        world.sample(posX, posY, posZ) < TABLETOP_CLIFF_CLEARANCE &&
        lifts < 16
      ) {
        posY += 1.2;
        lifts += 1;
      }
    }

    this.desiredPos.set(posX, posY, posZ);
    this.desiredLookAt.set(anchorX, anchorY, anchorZ);
  }

  private computeSpectatorDronePose(world: SdfWorld): void {
    const cosP = Math.cos(this.tabletopPitch);
    const sinP = Math.sin(this.tabletopPitch);
    const centerX = world.centerX;
    const centerY = world.worldHeight * 0.25;
    const centerZ = world.centerZ;
    const minDist = world.mapScale === "grand" ? 26.0 : 20.0;
    const maxDist = Math.max(58.0, world.worldWidth * 1.08);
    const effectiveDist =
      minDist + (maxDist - minDist) * Math.pow(this.tabletopZoom, 1.2);

    const posX = centerX + Math.sin(this.tabletopYaw) * cosP * effectiveDist;
    let posY = centerY + sinP * effectiveDist;
    const posZ = centerZ + Math.cos(this.tabletopYaw) * cosP * effectiveDist;

    if (world.sample(posX, posY, posZ) < TABLETOP_CLIFF_CLEARANCE) {
      const surfY = world.getSurfaceY(posX, posZ);
      if (surfY !== null) {
        posY = Math.max(posY, surfY + 2.4);
      }
    }

    this.desiredPos.set(posX, posY, posZ);
    this.desiredLookAt.set(centerX, centerY, centerZ);
  }

  private computeFloodCamPose(
    world: SdfWorld,
    dtSec: number,
    targetY: number,
    waterLevel?: number,
  ): void {
    this.floodOrbitYaw += dtSec * FLOOD_CAM_ORBIT_SPEED;

    const worldSpan = Math.max(world.worldWidth, world.worldDepth);
    const radius = worldSpan * FLOOD_CAM_RADIUS_RATIO;
    const safeWater =
      waterLevel !== undefined && Number.isFinite(waterLevel)
        ? waterLevel
        : 2.0;

    const elevatedY = Math.max(
      world.worldHeight * FLOOD_CAM_HEIGHT_RATIO,
      targetY + 12.0,
      safeWater + FLOOD_CAM_WATER_CLEARANCE + 1.5,
    );
    const lookY = Math.max(world.worldHeight * 0.28, safeWater + 1.0);

    this.desiredPos.set(
      world.centerX + Math.sin(this.floodOrbitYaw) * radius,
      elevatedY,
      world.centerZ + Math.cos(this.floodOrbitYaw) * radius,
    );
    this.desiredLookAt.set(world.centerX, lookY, world.centerZ);
  }

  private isClearVantage(
    world: SdfWorld,
    x: number,
    y: number,
    z: number,
    clearance: number,
  ): boolean {
    return world.sample(x, y, z) >= Math.max(0, clearance);
  }

  private computeShotCamPose(shotPos: Vec3 | null, world: SdfWorld): void {
    if (shotPos !== null) {
      const sx = finiteOr(shotPos.x, this.lastShotPos.x);
      const sy = finiteOr(shotPos.y, this.lastShotPos.y);
      const sz = finiteOr(shotPos.z, this.lastShotPos.z);

      if (this.hasLastShotPos) {
        const dx = sx - this.lastShotPos.x;
        const dz = sz - this.lastShotPos.z;
        const horizLen = Math.hypot(dx, dz);
        if (horizLen > 1e-3) {
          this.shotTravelDir.set(dx / horizLen, 0, dz / horizLen);
        }
      }
      this.lastShotPos.set(sx, sy, sz);
      this.hasLastShotPos = true;
    }

    // Slight right/back elevated cinematic framing behind the projectile
    const sideX = -this.shotTravelDir.z;
    const sideZ = this.shotTravelDir.x;

    const idealX =
      this.lastShotPos.x - this.shotTravelDir.x * 5.2 + sideX * 1.6;
    const idealY = Math.max(3.2, this.lastShotPos.y + 2.8);
    const idealZ =
      this.lastShotPos.z - this.shotTravelDir.z * 5.2 + sideZ * 1.6;

    this.desiredLookAt.copy(this.lastShotPos);

    const shotInsideRock = world.isSolid(
      this.lastShotPos.x,
      this.lastShotPos.y,
      this.lastShotPos.z,
    );

    if (!shotInsideRock) {
      const rayDx = idealX - this.lastShotPos.x;
      const rayDy = idealY - this.lastShotPos.y;
      const rayDz = idealZ - this.lastShotPos.z;
      const rayLen = Math.hypot(rayDx, rayDy, rayDz);

      let obstructedDist: number | null = null;
      if (rayLen > 1e-4) {
        const ux = rayDx / rayLen;
        const uy = rayDy / rayLen;
        const uz = rayDz / rayLen;
        for (
          let dist = SHOT_CAM_RAY_STEP;
          dist <= rayLen;
          dist += SHOT_CAM_RAY_STEP
        ) {
          const px = this.lastShotPos.x + ux * dist;
          const py = this.lastShotPos.y + uy * dist;
          const pz = this.lastShotPos.z + uz * dist;
          if (world.sample(px, py, pz) < SHOT_CAM_SDF_CLEARANCE) {
            obstructedDist = dist;
            break;
          }
        }
      }

      if (
        obstructedDist === null &&
        this.isClearVantage(world, idealX, idealY, idealZ, SHOT_CAM_SDF_CLEARANCE)
      ) {
        this.desiredPos.set(idealX, idealY, idealZ);
        return;
      }

      if (obstructedDist !== null && rayLen > 1e-4) {
        const safeDist = obstructedDist - SHOT_CAM_PULLBACK_MARGIN;
        if (safeDist >= SHOT_CAM_MIN_ARM) {
          const frac = safeDist / rayLen;
          const cx = this.lastShotPos.x + rayDx * frac;
          const cy = this.lastShotPos.y + rayDy * frac;
          const cz = this.lastShotPos.z + rayDz * frac;
          if (this.isClearVantage(world, cx, cy, cz, SHOT_CAM_SDF_CLEARANCE)) {
            this.desiredPos.set(cx, cy, cz);
            return;
          }
        }
      }
    }

    // Projectile is inside solid rock (e.g. Burrow Bore tunneling) or default offset is blocked:
    // find the nearest open-air vantage outside the cliff looking back at lastShotPos.
    const found =
      this.findOpenAirShotVantage(
        world,
        idealX,
        idealY,
        idealZ,
        sideX,
        sideZ,
        SHOT_CAM_SDF_CLEARANCE,
      ) ||
      this.findOpenAirShotVantage(
        world,
        idealX,
        idealY,
        idealZ,
        sideX,
        sideZ,
        0,
      );

    if (!found) {
      this.desiredPos.set(
        idealX,
        Math.max(idealY, world.worldHeight + 4.0),
        idealZ,
      );
    }
  }

  private findOpenAirShotVantage(
    world: SdfWorld,
    idealX: number,
    idealY: number,
    idealZ: number,
    sideX: number,
    sideZ: number,
    clearance: number,
  ): boolean {
    const isClear = (x: number, y: number, z: number): boolean =>
      this.isClearVantage(world, x, y, z, clearance);

    // 1. Back out along reverse travel direction + upward lift (outside tunnel entrance)
    for (const d of SHOT_VANTAGE_BACK_DISTANCES) {
      const bx = this.lastShotPos.x - this.shotTravelDir.x * d + sideX * 1.6;
      const by = Math.max(3.2, this.lastShotPos.y + 2.2 + d * 0.35);
      const bz = this.lastShotPos.z - this.shotTravelDir.z * d + sideZ * 1.6;
      if (isClear(bx, by, bz)) {
        this.desiredPos.set(bx, by, bz);
        return true;
      }

      const rx = this.lastShotPos.x - this.shotTravelDir.x * d;
      const ry = Math.max(3.2, this.lastShotPos.y + 1.8 + d * 0.2);
      const rz = this.lastShotPos.z - this.shotTravelDir.z * d;
      if (isClear(rx, ry, rz)) {
        this.desiredPos.set(rx, ry, rz);
        return true;
      }
    }

    // 2. Lift cleanly above the cliff crest at idealX/idealZ
    const surfY = world.getSurfaceY(idealX, idealZ);
    if (surfY !== null) {
      const crestY = Math.max(idealY, surfY + 3.2);
      if (isClear(idealX, crestY, idealZ)) {
        this.desiredPos.set(idealX, crestY, idealZ);
        return true;
      }
    }
    for (const lift of SHOT_VANTAGE_LIFTS) {
      if (isClear(idealX, idealY + lift, idealZ)) {
        this.desiredPos.set(idealX, idealY + lift, idealZ);
        return true;
      }
    }

    // 3. Sideways open-air flanks
    for (const d of SHOT_VANTAGE_FLANK_DISTANCES) {
      const fy = Math.max(3.2, this.lastShotPos.y + 3.0 + d * 0.25);
      for (const sign of SHOT_VANTAGE_FLANK_SIGNS) {
        const fx =
          this.lastShotPos.x + sideX * d * sign - this.shotTravelDir.x * 2.5;
        const fz =
          this.lastShotPos.z + sideZ * d * sign - this.shotTravelDir.z * 2.5;
        if (isClear(fx, fy, fz)) {
          this.desiredPos.set(fx, fy, fz);
          return true;
        }
      }
    }

    return false;
  }
}
