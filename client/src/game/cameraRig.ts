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
  /** Optional world-space landing/cursor lead point to subtly frame long stretching shots. */
  aimLeadPoint?: Vec3 | null;
  /** Optional normalized hold-to-stretch charge tension in [0..1] for subtle FOV focus pull. */
  chargeRatio?: number;
  /** True while broadcast Final-KO Chipcam slow-motion is active (engages dramatic kill-cam orbit). */
  chipcamActive?: boolean;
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

const KILL_CAM_ORBIT_SPEED = 0.62;
const MAX_AIM_LEAD_HORIZ_M = 5.4;
const MAX_AIM_LEAD_VERT_M = 2.0;
const MAX_CHARGE_FOV_PULL_DEG = 4.2;
const KILL_CAM_FOV_PULL_DEG = 4.5;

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

function shortestAngleDiff(from: number, to: number): number {
  const diff = (to - from) % (Math.PI * 2);
  if (diff > Math.PI) return diff - Math.PI * 2;
  if (diff < -Math.PI) return diff + Math.PI * 2;
  return diff;
}

/**
 * Unified Tabletop Three.js camera rig for Critter Siege with smart critter-focused
 * diorama framing, smooth angular orbit & zoom from combat close-up to full-island overview,
 * dynamic hold-to-stretch aim-lead & FOV tension, trauma-based directional screen shake,
 * SDF cliff clearance guard, dramatic automatic Projectile Shot Cam + Kill-Cam orbit,
 * KO Spectator Drone, and panoramic Round 5 Flood Cam.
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
  private smoothedTabletopYaw = Math.PI * 0.25;
  private tabletopPitch = TABLETOP_DEFAULT_PITCH;
  private smoothedTabletopPitch = TABLETOP_DEFAULT_PITCH;
  private tabletopZoom = TABLETOP_DEFAULT_ZOOM;
  private smoothedTabletopZoom = TABLETOP_DEFAULT_ZOOM;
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
  private readonly targetShotTravelDir = new THREE.Vector3(0, 0, 1);
  private hasLastShotPos = false;
  private shotCamEntrySec = 0;
  private smoothedShotArmFrac = 1.0;
  private shotBankRoll = 0;
  private killCamOrbitAngle = 0;
  private baseFov = DEFAULT_FOV;
  private currentFov = DEFAULT_FOV;

  private shakeScale = 1.0;
  private shakeIntensity = 0;
  private shakeDurationSec = 0;
  private shakeElapsedSec = 0;
  private shakePhase = 0;
  private readonly shakeRecoilOffset = new THREE.Vector3();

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
    this.shotCamEntrySec = 0;
    this.smoothedShotArmFrac = 1.0;
    this.tabletopYaw = Math.PI * 0.25;
    this.smoothedTabletopYaw = Math.PI * 0.25;
    this.tabletopPitch = TABLETOP_DEFAULT_PITCH;
    this.smoothedTabletopPitch = TABLETOP_DEFAULT_PITCH;
    this.tabletopZoom = TABLETOP_DEFAULT_ZOOM;
    this.smoothedTabletopZoom = TABLETOP_DEFAULT_ZOOM;
    this.shotBankRoll = 0;
    this.killCamOrbitAngle = 0;
    this.shakeIntensity = 0;
    this.shakeDurationSec = 0;
    this.shakeElapsedSec = 0;
    this.shakeRecoilOffset.set(0, 0, 0);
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

  /** Set the screen-shake intensity multiplier (0..1; 0 disables shake, recoil, banking, and FOV kicks). */
  public setShakeScale(scale: number): void {
    const safeScale = clamp(finiteOr(scale, 1.0), 0, 1);
    this.shakeScale = safeScale;
    if (safeScale <= 0) {
      this.shakeIntensity = 0;
      this.shakeDurationSec = 0;
      this.shakeElapsedSec = 0;
      this.shakeRecoilOffset.set(0, 0, 0);
      this.shotBankRoll = 0;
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
    this.smoothedTabletopYaw += dYaw;
    this.tabletopPitch = clamp(
      this.tabletopPitch + dPitch,
      TABLETOP_MIN_PITCH,
      TABLETOP_MAX_PITCH,
    );
    this.smoothedTabletopPitch = clamp(
      this.smoothedTabletopPitch + dPitch,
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
      if (!this.initialized) {
        this.smoothedTabletopYaw = this.tabletopYaw;
      }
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

  /** Return the current world-space focus/look-at point (used for stabilized sun shadows and Bayer terrain dithering). */
  public getFocusPosition(): Vec3 {
    return {
      x: this.currentLookAt.x,
      y: this.currentLookAt.y,
      z: this.currentLookAt.z,
    };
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
    this.shotCamEntrySec = 0;
    this.smoothedShotArmFrac = 1.0;
    if (!active) {
      this.killCamOrbitAngle = 0;
    }
    if (
      active &&
      initialDir &&
      Number.isFinite(initialDir.x) &&
      Number.isFinite(initialDir.z)
    ) {
      const horizLen = Math.hypot(initialDir.x, initialDir.z);
      if (horizLen > 1e-3) {
        const nx = initialDir.x / horizLen;
        const nz = initialDir.z / horizLen;
        this.shotTravelDir.set(nx, 0, nz);
        this.targetShotTravelDir.set(nx, 0, nz);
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

  /**
   * Additive trauma-based screen shake with optional world-space directional blast recoil impulse.
   * Respects `shakeScale === 0` (complete no-op when screen shake is disabled).
   */
  public addShake(intensity: number, dir?: Vec3): void {
    if (this.shakeScale <= 0) {
      return;
    }
    const raw = finiteOr(intensity, 0);
    if (raw <= 0) {
      return;
    }
    const scaled = clamp(raw * this.shakeScale, 0, 1.5);
    const remaining =
      this.shakeDurationSec > 0
        ? Math.max(0, 1 - this.shakeElapsedSec / this.shakeDurationSec)
        : 0;
    const combined = Math.min(1.5, this.shakeIntensity * remaining + scaled);
    const duration = clamp(0.22 + scaled * 0.34, 0.16, 0.95);
    this.shakeIntensity = combined;
    this.shakeDurationSec = Math.max(
      this.shakeDurationSec - this.shakeElapsedSec,
      duration,
    );
    this.shakeElapsedSec = 0;

    if (
      dir &&
      Number.isFinite(dir.x) &&
      Number.isFinite(dir.y) &&
      Number.isFinite(dir.z)
    ) {
      const len = Math.hypot(dir.x, dir.y, dir.z);
      if (len > 1e-4) {
        const kick = Math.min(0.85, scaled * 0.55);
        this.shakeRecoilOffset.x = clamp(
          this.shakeRecoilOffset.x + (dir.x / len) * kick,
          -1.1,
          1.1,
        );
        this.shakeRecoilOffset.y = clamp(
          this.shakeRecoilOffset.y + (dir.y / len) * kick * 0.65,
          -0.8,
          0.8,
        );
        this.shakeRecoilOffset.z = clamp(
          this.shakeRecoilOffset.z + (dir.z / len) * kick,
          -1.1,
          1.1,
        );
      }
    }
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
    const chargeRatio = clamp(finiteOr(ctx.chargeRatio ?? 0, 0), 0, 1);
    const chipcamActive = Boolean(ctx.chipcamActive);

    // Leaving RESOLVING into RETREAT or ACTIVE clears shot_cam once shotPos is null
    if (
      this.prevPhase === "RESOLVING" &&
      (ctx.phase === "RETREAT" || ctx.phase === "ACTIVE")
    ) {
      if (ctx.shotPos === null) {
        this.shotCamActive = false;
        this.hasLastShotPos = false;
        this.killCamOrbitAngle = 0;
      }
    } else if (
      this.shotCamActive &&
      ctx.shotPos === null &&
      ctx.phase !== "RESOLVING"
    ) {
      this.shotCamActive = false;
      this.hasLastShotPos = false;
      this.killCamOrbitAngle = 0;
    }
    this.prevPhase = ctx.phase;
    this.lastLocalAlive = ctx.localAlive;

    const prevMode = this.lastUpdatedMode ?? this.mode;
    this.mode = this.resolveMode(ctx);

    // Gentle celebratory victory orbit around the liberated island & hero on MATCH_OVER
    // (automatically suppressed when Reduced Motion zeroes shakeScale)
    if (
      ctx.phase === "MATCH_OVER" &&
      this.mode !== "shot_cam" &&
      this.mode !== "flood_cam" &&
      this.shakeScale > 0 &&
      safeDt > 0
    ) {
      this.tabletopYaw += safeDt * 0.22;
    }

    const snapImmediate = !this.initialized;
    if (snapImmediate) {
      this.smoothedTabletopYaw = this.tabletopYaw;
      this.smoothedTabletopPitch = this.tabletopPitch;
      this.smoothedTabletopZoom = this.tabletopZoom;
    } else if (safeDt > 0) {
      // Smooth angular orbit so turn-start swings arc gracefully around the diorama instead of chord-cutting
      const orbitAlpha = 1 - Math.exp(-7.5 * safeDt);
      const yawDiff = shortestAngleDiff(this.smoothedTabletopYaw, this.tabletopYaw);
      this.smoothedTabletopYaw += yawDiff * orbitAlpha;
      this.smoothedTabletopPitch +=
        (this.tabletopPitch - this.smoothedTabletopPitch) * orbitAlpha;
      const zoomAlpha = 1 - Math.exp(-9.5 * safeDt);
      this.smoothedTabletopZoom +=
        (this.tabletopZoom - this.smoothedTabletopZoom) * zoomAlpha;
    }

    let dampRate = 9.5;
    let targetFov = this.baseFov;

    if (this.mode === "flood_cam") {
      dampRate = 4.5;
      this.shotBankRoll *= Math.exp(-10 * safeDt);
      this.computeFloodCamPose(ctx.world, safeDt, targetY, ctx.waterLevel);
    } else if (this.mode === "shot_cam") {
      if (prevMode !== "shot_cam") {
        this.shotCamEntrySec = 0;
      } else {
        this.shotCamEntrySec += safeDt;
      }
      // Responsive smooth entry glide during first 0.32s, then steady buttery tracking
      dampRate = chipcamActive
        ? 8.5
        : this.shotCamEntrySec < 0.32
          ? 16.0
          : 11.5;
      if (chipcamActive && this.shakeScale > 0) {
        targetFov = clamp(
          this.baseFov - KILL_CAM_FOV_PULL_DEG * this.shakeScale,
          44,
          90,
        );
      }
      this.computeShotCamPose(ctx.shotPos, ctx.world, safeDt, chipcamActive);
    } else if (this.mode === "spectator_drone") {
      dampRate = 8.5;
      this.shotBankRoll *= Math.exp(-10 * safeDt);
      this.computeSpectatorDronePose(ctx.world);
    } else {
      dampRate = prevMode === "shot_cam" ? 7.5 : 10.0;
      this.shotBankRoll *= Math.exp(-10 * safeDt);
      if (chargeRatio > 0.01 && this.shakeScale > 0) {
        const pull =
          MAX_CHARGE_FOV_PULL_DEG *
          Math.pow(chargeRatio, 1.15) *
          this.shakeScale;
        targetFov = clamp(this.baseFov - pull, 45, 90);
      }
      this.computeTabletopPose(
        targetX,
        targetY,
        targetZ,
        ctx.world,
        ctx.aimLeadPoint ?? null,
        chargeRatio,
      );
    }

    if (snapImmediate) {
      this.currentPos.copy(this.desiredPos);
      this.currentLookAt.copy(this.desiredLookAt);
      this.initialized = true;
    } else if (
      this.mode === "shot_cam" &&
      prevMode !== "shot_cam" &&
      this.currentPos.distanceTo(this.desiredPos) > 22.0
    ) {
      // Only fast-approach when transitioning from zoomed-out full-island overview (>22m away)
      // so normal combat shots glide smoothly into Shot Cam without snapping.
      this.currentPos.lerp(this.desiredPos, 0.82);
      this.currentLookAt.lerp(this.desiredLookAt, 0.85);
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
      const posAlpha = safeDt > 0 ? 1 - Math.exp(-dampRate * safeDt) : 1;
      const lookAlpha =
        this.mode === "shot_cam" && prevMode !== "shot_cam"
          ? Math.min(1, posAlpha * 1.35)
          : posAlpha;
      this.currentPos.lerp(this.desiredPos, posAlpha);
      this.currentLookAt.lerp(this.desiredLookAt, lookAlpha);

      if (
        (this.mode === "tabletop" || this.mode === "shot_cam") &&
        ctx.world.isSolid(
          this.currentPos.x,
          this.currentPos.y,
          this.currentPos.z,
        )
      ) {
        // Lift gently over solid terrain ridges rather than snapping instantaneously
        const surfY = ctx.world.getSurfaceY(
          this.currentPos.x,
          this.currentPos.z,
        );
        if (surfY !== null && !ctx.world.isSolid(this.currentPos.x, surfY + 2.4, this.currentPos.z)) {
          this.currentPos.y = Math.max(this.currentPos.y, surfY + 2.4);
        } else {
          this.currentPos.lerp(this.desiredPos, 0.65);
          if (
            ctx.world.isSolid(
              this.currentPos.x,
              this.currentPos.y,
              this.currentPos.z,
            )
          ) {
            this.currentPos.copy(this.desiredPos);
          }
        }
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

    // Decay directional blast recoil smoothly
    if (this.shakeRecoilOffset.lengthSq() > 1e-6) {
      const recoilDecay = Math.exp(-14 * safeDt);
      this.shakeRecoilOffset.multiplyScalar(recoilDecay);
      if (this.shakeRecoilOffset.lengthSq() <= 1e-6) {
        this.shakeRecoilOffset.set(0, 0, 0);
      }
    }

    let shakeRollRad = 0;
    this.camera.position.copy(this.currentPos);
    if (
      (this.shakeIntensity > 0 && this.shakeDurationSec > 0) ||
      this.shakeRecoilOffset.lengthSq() > 1e-6
    ) {
      let sx = this.shakeRecoilOffset.x;
      let sy = this.shakeRecoilOffset.y;
      let sz = this.shakeRecoilOffset.z;

      if (this.shakeIntensity > 0 && this.shakeDurationSec > 0) {
        this.shakeElapsedSec += safeDt;
        if (this.shakeElapsedSec >= this.shakeDurationSec) {
          this.shakeIntensity = 0;
          this.shakeDurationSec = 0;
          this.shakeElapsedSec = 0;
        } else {
          const remain = 1 - this.shakeElapsedSec / this.shakeDurationSec;
          // Trauma-squared curve gives crisp initial percussive punch + silky settle
          const amp = this.shakeIntensity * remain * remain;
          this.shakePhase += safeDt * 58;
          const p = this.shakePhase;
          sx +=
            (Math.sin(p * 1.13) * 0.68 + Math.sin(p * 2.41 + 0.7) * 0.32) * amp;
          sy +=
            (Math.cos(p * 1.47) * 0.65 + Math.sin(p * 2.89 + 1.9) * 0.35) *
            amp *
            0.72;
          sz +=
            (Math.sin(p * 0.89 + 1.3) * 0.7 +
              Math.cos(p * 2.17 + 0.4) * 0.3) *
            amp *
            0.65;
          shakeRollRad =
            (Math.sin(p * 1.73 + 0.5) * 0.7 + Math.cos(p * 3.11) * 0.3) *
            Math.min(0.038, amp * 0.026);
        }
      }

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

    this.camera.lookAt(this.currentLookAt);
    const totalRoll = shakeRollRad + this.shotBankRoll;
    if (Math.abs(totalRoll) > 1e-4) {
      this.camera.rotateZ(totalRoll);
    }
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
    aimLeadPoint: Vec3 | null,
    chargeRatio: number,
  ): void {
    const zoom = this.smoothedTabletopZoom;
    const minDist = world.mapScale === "grand" ? 16.0 : 14.0;
    const maxDist = Math.max(52.0, world.worldWidth * 0.9);
    const effectiveDist = minDist + (maxDist - minDist) * Math.pow(zoom, 1.35);

    const centerY = world.worldHeight * 0.25;
    const isPortrait = this.camera.aspect < 0.9;
    const isGrand = world.mapScale === "grand";
    const centerBlend = isPortrait
      ? 0.04 + zoom * 0.12
      : isGrand
        ? 0.06 + zoom * zoom * 0.72
        : 0.22 + zoom * 0.56;
    const critterY = ty + 1.0;

    let anchorX = tx + (world.centerX - tx) * centerBlend;
    let anchorY = critterY + (centerY - critterY) * centerBlend;
    let anchorZ = tz + (world.centerZ - tz) * centerBlend;

    // Subtle dynamic framing lead toward the stretching landing zone so distant targets stay framed
    if (
      aimLeadPoint &&
      chargeRatio > 0.02 &&
      Number.isFinite(aimLeadPoint.x) &&
      Number.isFinite(aimLeadPoint.y) &&
      Number.isFinite(aimLeadPoint.z)
    ) {
      const zoomFade = clamp(1 - zoom * 0.72, 0.2, 1.0);
      const smoothCharge = chargeRatio * chargeRatio * (3 - 2 * chargeRatio);
      const leadWeight = 0.24 * smoothCharge * zoomFade;
      let leadDx = (aimLeadPoint.x - anchorX) * leadWeight;
      let leadDz = (aimLeadPoint.z - anchorZ) * leadWeight;
      const leadHoriz = Math.hypot(leadDx, leadDz);
      if (leadHoriz > MAX_AIM_LEAD_HORIZ_M) {
        const s = MAX_AIM_LEAD_HORIZ_M / leadHoriz;
        leadDx *= s;
        leadDz *= s;
      }
      const leadDy = clamp(
        (aimLeadPoint.y - anchorY) * leadWeight * 0.6,
        -MAX_AIM_LEAD_VERT_M,
        MAX_AIM_LEAD_VERT_M,
      );
      anchorX += leadDx;
      anchorY += leadDy;
      anchorZ += leadDz;
    }

    const cosP = Math.cos(this.smoothedTabletopPitch);
    const sinP = Math.sin(this.smoothedTabletopPitch);
    const posX =
      anchorX + Math.sin(this.smoothedTabletopYaw) * cosP * effectiveDist;
    let posY = anchorY + sinP * effectiveDist;
    const posZ =
      anchorZ + Math.cos(this.smoothedTabletopYaw) * cosP * effectiveDist;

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
    const cosP = Math.cos(this.smoothedTabletopPitch);
    const sinP = Math.sin(this.smoothedTabletopPitch);
    const centerX = world.centerX;
    const centerY = world.worldHeight * 0.25;
    const centerZ = world.centerZ;
    const minDist = world.mapScale === "grand" ? 26.0 : 20.0;
    const maxDist = Math.max(58.0, world.worldWidth * 1.08);
    const effectiveDist =
      minDist + (maxDist - minDist) * Math.pow(this.smoothedTabletopZoom, 1.2);

    const posX =
      centerX + Math.sin(this.smoothedTabletopYaw) * cosP * effectiveDist;
    let posY = centerY + sinP * effectiveDist;
    const posZ =
      centerZ + Math.cos(this.smoothedTabletopYaw) * cosP * effectiveDist;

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

  private computeShotCamPose(
    shotPos: Vec3 | null,
    world: SdfWorld,
    dtSec: number,
    chipcamActive: boolean,
  ): void {
    let targetBankRoll = 0;
    if (shotPos !== null) {
      const sx = finiteOr(shotPos.x, this.lastShotPos.x);
      const sy = finiteOr(shotPos.y, this.lastShotPos.y);
      const sz = finiteOr(shotPos.z, this.lastShotPos.z);

      if (this.hasLastShotPos) {
        const dx = sx - this.lastShotPos.x;
        const dz = sz - this.lastShotPos.z;
        const horizLen = Math.hypot(dx, dz);
        if (horizLen > 1e-3) {
          const nx = dx / horizLen;
          const nz = dz / horizLen;
          // Signed horizontal turn rate drives subtle flight banking roll
          const crossY =
            this.shotTravelDir.x * nz - this.shotTravelDir.z * nx;
          targetBankRoll = clamp(
            -crossY * 0.14 * this.shakeScale,
            -0.055,
            0.055,
          );
          this.targetShotTravelDir.set(nx, 0, nz);
        }
      }
      this.lastShotPos.set(sx, sy, sz);
      this.hasLastShotPos = true;
    }

    // Smoothly align travel direction so Scatter bounces & Seeker curves sweep cleanly
    const dirAlpha = dtSec > 0 ? 1 - Math.exp(-8.5 * dtSec) : 1;
    this.shotTravelDir.lerp(this.targetShotTravelDir, dirAlpha);
    const dirLen = Math.hypot(this.shotTravelDir.x, this.shotTravelDir.z);
    if (dirLen > 1e-4) {
      this.shotTravelDir.x /= dirLen;
      this.shotTravelDir.z /= dirLen;
    }
    const bankAlpha = dtSec > 0 ? 1 - Math.exp(-9.0 * dtSec) : 1;
    this.shotBankRoll += (targetBankRoll - this.shotBankRoll) * bankAlpha;

    // Dramatic Kill-Cam slow orbit & zoom-in during broadcast Chipcam slow-mo
    let backDist = 5.2;
    let sideOffset = 1.6;
    let liftY = 2.8;
    let dirX = this.shotTravelDir.x;
    let dirZ = this.shotTravelDir.z;
    if (chipcamActive) {
      this.killCamOrbitAngle += dtSec * KILL_CAM_ORBIT_SPEED;
      const cosA = Math.cos(this.killCamOrbitAngle);
      const sinA = Math.sin(this.killCamOrbitAngle);
      dirX = this.shotTravelDir.x * cosA - this.shotTravelDir.z * sinA;
      dirZ = this.shotTravelDir.x * sinA + this.shotTravelDir.z * cosA;
      backDist = 3.9;
      sideOffset = 1.1;
      liftY = 2.2;
    } else {
      this.killCamOrbitAngle = 0;
    }

    // Slight right/back elevated cinematic framing behind the projectile
    const sideX = -dirZ;
    const sideZ = dirX;

    const idealX = this.lastShotPos.x - dirX * backDist + sideX * sideOffset;
    const idealY = Math.max(3.2, this.lastShotPos.y + liftY);
    const idealZ = this.lastShotPos.z - dirZ * backDist + sideZ * sideOffset;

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
        // Smoothly extend spring arm back toward 1.0 when obstacle clears (eliminates jerky pop-out)
        const recoverAlpha = dtSec > 0 ? 1 - Math.exp(-6.5 * dtSec) : 1;
        this.smoothedShotArmFrac += (1.0 - this.smoothedShotArmFrac) * recoverAlpha;
        const f = clamp(this.smoothedShotArmFrac, 0.32, 1.0);
        const sx = this.lastShotPos.x + rayDx * f;
        const sy = this.lastShotPos.y + rayDy * f;
        const sz = this.lastShotPos.z + rayDz * f;
        if (this.isClearVantage(world, sx, sy, sz, SHOT_CAM_SDF_CLEARANCE)) {
          this.desiredPos.set(sx, sy, sz);
        } else {
          this.smoothedShotArmFrac = 1.0;
          this.desiredPos.set(idealX, idealY, idealZ);
        }
        return;
      }

      if (obstructedDist !== null && rayLen > 1e-4) {
        const safeDist = obstructedDist - SHOT_CAM_PULLBACK_MARGIN;
        if (safeDist >= SHOT_CAM_MIN_ARM) {
          const targetFrac = clamp(safeDist / rayLen, 0.32, 1.0);
          // Snap-free rapid pull-in so cliffs never occlude the projectile
          const pullAlpha = dtSec > 0 ? 1 - Math.exp(-24.0 * dtSec) : 1;
          this.smoothedShotArmFrac = Math.min(
            targetFrac,
            this.smoothedShotArmFrac + (targetFrac - this.smoothedShotArmFrac) * pullAlpha,
          );
          const cx = this.lastShotPos.x + rayDx * this.smoothedShotArmFrac;
          const cy = this.lastShotPos.y + rayDy * this.smoothedShotArmFrac;
          const cz = this.lastShotPos.z + rayDz * this.smoothedShotArmFrac;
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
