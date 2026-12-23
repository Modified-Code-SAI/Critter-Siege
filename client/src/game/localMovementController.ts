import * as THREE from "three";
import {
  GEYSER_LAUNCH_HEIGHT,
  GRAVITY,
  GRAND_GEYSER_LAUNCH_HEIGHT,
  SDF_DIMS,
  computeCritterStats,
  computeMaxMoveDistance,
  computeRetreatMoveDistance,
  getBiomeMapSpec,
  sampleBridgeSupport,
  sampleUpdraftAt,
  sampleWatchtowerSupport,
  type CritterState,
  type DestructibleBridgeState,
  type MatchState,
  type SdfWorld,
  type ThemeId,
  type UpdraftZone,
  type Vec3,
  type WatchtowerAnchor,
} from "@critter/shared";

export const FIXED_SIM_DT = 1 / 60;
const MAX_FRAME_DT_SEC = 0.1;
const MAX_SIM_STEPS = 6;
const HARD_SYNC_TELEPORT_M = 8.0;
const MOVE_SYNC_INTERVAL_MS = 66; // ~15 Hz smooth movement sync
const AUTO_HOP_MAX_STEP_M = 1.0;
const BACKFLIP_JUMP_MULT = 1.48;
const BACKFLIP_BACKWARD_SPEED = 3.8;
const BACKFLIP_GRACE_SEC = 0.32;
const COYOTE_TIME_SEC = 0.11;
const JUMP_BUFFER_SEC = 0.12;
const FOOTSTEP_STRIDE_M = 1.55;
const WORLD_CENTER_X = SDF_DIMS.nx * SDF_DIMS.voxelSize * 0.5;
const WORLD_CENTER_Z = SDF_DIMS.nz * SDF_DIMS.voxelSize * 0.5;

export function bisectVerticalGroundY(
  world: SdfWorld,
  x: number,
  z: number,
  startY: number,
  endY: number,
  step: number,
): number | null {
  if (startY <= endY) {
    return null;
  }
  let prevY = startY;
  let prevVal = world.sample(x, prevY, z);

  for (let y = startY - step; y >= endY; y -= step) {
    const currVal = world.sample(x, y, z);
    if (prevVal >= 0 && currVal < 0) {
      let lo = y;
      let hi = prevY;
      for (let i = 0; i < 4; i++) {
        const mid = (lo + hi) * 0.5;
        if (world.sample(x, mid, z) < 0) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      return (lo + hi) * 0.5;
    }
    prevY = y;
    prevVal = currVal;
  }
  return null;
}

export function findLocalGroundY(
  world: SdfWorld,
  x: number,
  z: number,
  refY: number,
  bridges?: readonly DestructibleBridgeState[],
  watchtowers?: readonly WatchtowerAnchor[],
): number | null {
  const startY = Math.min(world.worldHeight - 1.5, refY + 1.3);
  const endY = Math.max(0.5, refY - 1.6);
  let bestY = bisectVerticalGroundY(world, x, z, startY, endY, 0.2);

  if (bestY === null) {
    const topY = world.getSurfaceY(x, z);
    if (topY !== null && topY <= refY + AUTO_HOP_MAX_STEP_M + 0.05) {
      bestY = topY;
    }
  }

  const bridgeSup = sampleBridgeSupport(x, z, bridges, refY);
  if (
    bridgeSup &&
    bridgeSup.y <= refY + AUTO_HOP_MAX_STEP_M + 0.35 &&
    (bestY === null || bridgeSup.y > bestY)
  ) {
    bestY = bridgeSup.y;
  }

  const towerSup = sampleWatchtowerSupport(x, z, watchtowers, refY);
  if (
    towerSup &&
    towerSup.y <= refY + AUTO_HOP_MAX_STEP_M + 0.35 &&
    (bestY === null || towerSup.y > bestY)
  ) {
    bestY = towerSup.y;
  }

  return bestY;
}

export function findDropShadowGroundY(
  world: SdfWorld,
  x: number,
  z: number,
  refY: number,
  waterLevel: number,
  bridges?: readonly DestructibleBridgeState[],
  watchtowers?: readonly WatchtowerAnchor[],
): number | null {
  const startY = Math.min(world.worldHeight - 1.0, refY + 0.35);
  const endY = Math.max(0.4, waterLevel);
  let bestY = bisectVerticalGroundY(world, x, z, startY, endY, 0.25);

  const bridgeSup = sampleBridgeSupport(x, z, bridges, refY);
  if (
    bridgeSup &&
    bridgeSup.y <= refY + 0.35 &&
    bridgeSup.y >= waterLevel &&
    (bestY === null || bridgeSup.y > bestY)
  ) {
    bestY = bridgeSup.y;
  }

  const towerSup = sampleWatchtowerSupport(x, z, watchtowers, refY);
  if (
    towerSup &&
    towerSup.y <= refY + 0.35 &&
    towerSup.y >= waterLevel &&
    (bestY === null || towerSup.y > bestY)
  ) {
    bestY = towerSup.y;
  }

  return bestY;
}

export interface LocalMovementHooks {
  onSendMove: (pos: Vec3, yaw: number, pitch: number, vel: Vec3) => void;
  onSpawnSplash: (pos: Vec3) => void;
  onPlaySplash: () => void;
  onPlayJump: () => void;
  onPlayBackflip: () => void;
  onTriggerBackflipAnim: (critterId: string) => void;
  onTriggerLandingSquash: (critterId: string, intensity: number) => void;
  onShowToast: (msg: string, tone: "info" | "success" | "error") => void;
  /** Optional stride-paced footstep callback (audio + dust puff) emitted every ~1.55m of grounded walking. */
  onFootstep?: (pos: Vec3) => void;
  /** Optional touchdown callback with vertical impact speed for landing audio & dust puffs. */
  onLanding?: (pos: Vec3, impactSpeed: number) => void;
}

/**
 * Authoritative client-side kinematic movement controller (WASD + Auto-Hop + Tangent Wall-Sliding
 * + Double-Tap Space Backflip + Variable Jump + Glide + 15 Hz move sync) with online mid-air
 * anti-rubberband tolerance, single-report drowning gate, and airborne momentum preservation
 * when stamina hits 0.
 */
export class LocalMovementController {
  public readonly pos = new THREE.Vector3(WORLD_CENTER_X, 10, WORLD_CENTER_Z);
  public readonly prevPos = new THREE.Vector3(
    WORLD_CENTER_X,
    10,
    WORLD_CENTER_Z,
  );
  public readonly renderPos = new THREE.Vector3(
    WORLD_CENTER_X,
    10,
    WORLD_CENTER_Z,
  );
  public readonly syncErrorOffset = new THREE.Vector3(0, 0, 0);
  public renderAlpha = 1;
  public readonly vel = new THREE.Vector3(0, 0, 0);
  public grounded = true;
  public timeSinceGroundedSec = 0;
  public jumpBufferSec = 0;
  public backflipUsedThisJump = false;
  public turnKey = "";
  public moveStamina = 100;
  public staminaSpentToastShown = false;
  /** Transient smoothed vertical step-up offset (damps smoothly to 0 after climbing crater lips). */
  public visualStepOffsetY = 0;
  private simAccumulatorSec = 0;
  private simElapsedMs = 0;
  private geyserLaunched = false;
  private latchedJumpPressed = false;
  private latchedBackflipPressed = false;
  private footstepDistAccum = 0;
  private drownReportedThisFall = false;
  private lastMoveSyncMs = 0;
  public readonly lastSyncedPos = new THREE.Vector3(
    WORLD_CENTER_X,
    10,
    WORLD_CENTER_Z,
  );
  private lastSyncedYaw = 0;

  /** Return smoothed interpolated visual X coordinate. */
  public getVisualX(): number {
    return this.renderPos.x;
  }

  /** Return smoothed interpolated visual Y coordinate (prevents abrupt single-frame pops on steep crater step-ups). */
  public getVisualY(): number {
    return this.renderPos.y + this.visualStepOffsetY;
  }

  /** Return smoothed interpolated visual Z coordinate. */
  public getVisualZ(): number {
    return this.renderPos.z;
  }

  /** Populate an output Vector3 with the current interpolated + error-smoothed visual pose. */
  public getRenderPosition(out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(this.getVisualX(), this.getVisualY(), this.getVisualZ());
  }

  public snapTo(pos: Vec3, grounded = true, moveStamina?: number): void {
    this.pos.set(pos.x, pos.y, pos.z);
    this.prevPos.copy(this.pos);
    this.renderPos.copy(this.pos);
    this.syncErrorOffset.set(0, 0, 0);
    this.renderAlpha = 1;
    this.simAccumulatorSec = 0;
    this.vel.set(0, 0, 0);
    this.grounded = grounded;
    this.geyserLaunched = false;
    this.latchedJumpPressed = false;
    this.latchedBackflipPressed = false;
    this.timeSinceGroundedSec = 0;
    this.backflipUsedThisJump = false;
    this.visualStepOffsetY = 0;
    this.footstepDistAccum = 0;
    this.drownReportedThisFall = false;
    this.lastSyncedPos.copy(this.pos);
    if (moveStamina !== undefined) {
      this.moveStamina = moveStamina;
    }
  }

  private cachedUpdraftsWorld: SdfWorld | null = null;
  private cachedUpdrafts: UpdraftZone[] = [];

  private getUpdrafts(world: SdfWorld): readonly UpdraftZone[] {
    if (this.cachedUpdraftsWorld !== world) {
      this.cachedUpdraftsWorld = world;
      this.cachedUpdrafts = world.findUpdraftZones();
    }
    return this.cachedUpdrafts;
  }

  public launchGeyser(isGrand: boolean, theme?: ThemeId): void {
    const geyserBoost = theme ? getBiomeMapSpec(theme).geyserBoostMult : 1.0;
    const targetHeight =
      (isGrand ? GRAND_GEYSER_LAUNCH_HEIGHT : GEYSER_LAUNCH_HEIGHT) * geyserBoost;
    this.grounded = false;
    this.geyserLaunched = true;
    this.vel.y = Math.sqrt(2 * GRAVITY * targetHeight);
    this.visualStepOffsetY = 0;
    this.drownReportedThisFall = false;
  }

  public resetForRound(): void {
    this.turnKey = "";
    this.jumpBufferSec = 0;
    this.simAccumulatorSec = 0;
    this.simElapsedMs = 0;
    this.lastMoveSyncMs = 0;
    this.geyserLaunched = false;
    this.latchedJumpPressed = false;
    this.latchedBackflipPressed = false;
    this.syncErrorOffset.set(0, 0, 0);
    this.visualStepOffsetY = 0;
    this.footstepDistAccum = 0;
    this.drownReportedThisFall = false;
  }

  /**
   * Reconcile authoritative server critter state against client-predicted local kinematics.
   * Uses exponential visual error smoothing on minor/moderate online drift and only hard-snaps
   * on turn transitions, remote control loss, or > 8m teleports (e.g. grapples/respawns).
   */
  public syncFromSnapshot(
    localCritter: CritterState,
    state: MatchState,
    isControlling: boolean,
    localGliding: boolean,
    freezeLocalPos: boolean,
  ): { startedNewTurn: boolean } {
    const nextTurnKey = `${state.round}:${state.turnNumber}:${state.phase}`;
    const dx = this.pos.x - localCritter.position.x;
    const dy = this.pos.y - localCritter.position.y;
    const dz = this.pos.z - localCritter.position.z;
    const horizDistSq = dx * dx + dz * dz;
    const totalDistSq = horizDistSq + dy * dy;

    const groundSnapTol =
      isControlling && localCritter.moveStamina <= 0 ? 0.05 : 2.8;
    const diverged = this.grounded
      ? totalDistSq > groundSnapTol * groundSnapTol
      : horizDistSq > 4.2 * 4.2 || Math.abs(dy) > 16.0;

    if (
      !freezeLocalPos &&
      (!isControlling || nextTurnKey !== this.turnKey || (!localGliding && diverged))
    ) {
      const keepAirborne =
        isControlling &&
        nextTurnKey === this.turnKey &&
        !this.grounded &&
        localCritter.position.y > state.waterLevel + 0.5;
      const isTurnChangeOrTeleport =
        !isControlling ||
        nextTurnKey !== this.turnKey ||
        totalDistSq > HARD_SYNC_TELEPORT_M * HARD_SYNC_TELEPORT_M;

      if (isTurnChangeOrTeleport) {
        this.snapTo(
          localCritter.position,
          !keepAirborne,
          localCritter.moveStamina,
        );
      } else {
        // Exponential visual error smoothing instead of jarring rubber-band pop
        const prevVisX = this.renderPos.x;
        const prevVisY = this.renderPos.y;
        const prevVisZ = this.renderPos.z;
        this.pos.set(
          localCritter.position.x,
          localCritter.position.y,
          localCritter.position.z,
        );
        this.prevPos.copy(this.pos);
        this.grounded = !keepAirborne;
        this.moveStamina = localCritter.moveStamina;
        this.lastSyncedPos.copy(this.pos);
        this.syncErrorOffset.set(
          prevVisX - this.pos.x,
          prevVisY - this.pos.y,
          prevVisZ - this.pos.z,
        );
        if (this.syncErrorOffset.lengthSq() > HARD_SYNC_TELEPORT_M * HARD_SYNC_TELEPORT_M) {
          this.syncErrorOffset.setLength(HARD_SYNC_TELEPORT_M);
        }
        this.renderPos.copy(this.pos).add(this.syncErrorOffset);
      }

      if (isControlling && nextTurnKey !== this.turnKey) {
        this.turnKey = nextTurnKey;
        this.staminaSpentToastShown = false;
        return { startedNewTurn: true };
      }
      return { startedNewTurn: false };
    }

    if (isControlling) {
      if (
        localCritter.moveStamina <= 0 ||
        localCritter.moveStamina < this.moveStamina - 6 ||
        (this.grounded && Math.abs(localCritter.moveStamina - this.moveStamina) > 4)
      ) {
        this.moveStamina = Math.min(this.moveStamina, localCritter.moveStamina);
      }
    }

    return { startedNewTurn: false };
  }

  public step(
    dtSec: number,
    nowMs: number,
    world: SdfWorld,
    critter: CritterState,
    stats: ReturnType<typeof computeCritterStats>,
    state: MatchState,
    forward: number,
    right: number,
    jumpPressed: boolean,
    backflipPressed: boolean,
    glideHeld: boolean,
    yaw: number,
    pitch: number,
    hooks: LocalMovementHooks,
    moveBasisYaw?: number,
    bridges?: readonly DestructibleBridgeState[],
    watchtowers?: readonly WatchtowerAnchor[],
  ): void {
    const safeFrameDt = Number.isFinite(dtSec)
      ? Math.max(0, Math.min(dtSec, MAX_FRAME_DT_SEC))
      : 0;
    if (safeFrameDt <= 0) {
      return;
    }

    if (jumpPressed) {
      this.latchedJumpPressed = true;
    }
    if (backflipPressed) {
      this.latchedBackflipPressed = true;
    }

    const activeBridges = bridges ?? state.bridges;
    const activeWatchtowers = watchtowers ?? state.watchtowers;

    this.simAccumulatorSec += safeFrameDt;
    let steps = 0;
    while (
      this.simAccumulatorSec + 1e-9 >= FIXED_SIM_DT &&
      steps < MAX_SIM_STEPS
    ) {
      this.simAccumulatorSec = Math.max(
        0,
        this.simAccumulatorSec - FIXED_SIM_DT,
      );
      this.prevPos.copy(this.pos);
      const stepJump = this.latchedJumpPressed;
      const stepBackflip = this.latchedBackflipPressed;
      this.latchedJumpPressed = false;
      this.latchedBackflipPressed = false;

      this.fixedStep(
        FIXED_SIM_DT,
        nowMs,
        world,
        critter,
        stats,
        state,
        forward,
        right,
        stepJump,
        stepBackflip,
        glideHeld,
        yaw,
        pitch,
        hooks,
        moveBasisYaw,
        activeBridges,
        activeWatchtowers,
      );
      steps += 1;
    }
    if (steps >= MAX_SIM_STEPS && this.simAccumulatorSec >= FIXED_SIM_DT) {
      this.simAccumulatorSec = 0;
    }

    this.renderAlpha = Math.max(
      0,
      Math.min(1, this.simAccumulatorSec / FIXED_SIM_DT),
    );
    if (this.syncErrorOffset.lengthSq() > 1e-6) {
      this.syncErrorOffset.multiplyScalar(Math.exp(-14 * safeFrameDt));
      if (this.syncErrorOffset.lengthSq() <= 1e-6) {
        this.syncErrorOffset.set(0, 0, 0);
      }
    }
    this.renderPos
      .lerpVectors(this.prevPos, this.pos, this.renderAlpha)
      .add(this.syncErrorOffset);
  }

  private fixedStep(
    dtSec: number,
    _nowMs: number,
    world: SdfWorld,
    critter: CritterState,
    stats: ReturnType<typeof computeCritterStats>,
    state: MatchState,
    forward: number,
    right: number,
    jumpPressed: boolean,
    backflipPressed: boolean,
    glideHeld: boolean,
    yaw: number,
    pitch: number,
    hooks: LocalMovementHooks,
    moveBasisYaw?: number,
    bridges?: readonly DestructibleBridgeState[],
    watchtowers?: readonly WatchtowerAnchor[],
  ): void {
    this.simElapsedMs += dtSec * 1000;
    const isRetreat = state.phase === "RETREAT";
    const speedMult = isRetreat ? stats.retreatRollBoost : 1.0;
    const moveSpeed = stats.moveSpeed * speedMult;

    const budgetDist = Math.max(
      1.0,
      isRetreat
        ? computeRetreatMoveDistance(
            state.mapScale,
            critter.species,
            critter.equipped,
          )
        : computeMaxMoveDistance(
            state.mapScale,
            critter.species,
            critter.equipped,
          ),
    );
    const staminaScale = isRetreat ? 40 : 100;

    if (this.grounded) {
      this.timeSinceGroundedSec = 0;
    } else {
      this.timeSinceGroundedSec += dtSec;
    }

    const basisYaw =
      moveBasisYaw !== undefined && Number.isFinite(moveBasisYaw)
        ? moveBasisYaw
        : yaw;

    let steerVx = 0;
    let steerVz = 0;
    if (forward !== 0 || right !== 0) {
      if (this.moveStamina > 0) {
        const fwdX = Math.sin(basisYaw);
        const fwdZ = Math.cos(basisYaw);
        const rightX = -Math.cos(basisYaw);
        const rightZ = Math.sin(basisYaw);
        steerVx = fwdX * forward + rightX * right;
        steerVz = fwdZ * forward + rightZ * right;
        const len = Math.hypot(steerVx, steerVz);
        if (len > 1e-4) {
          const control = this.grounded ? 1.0 : Math.max(0.45, stats.airControl);
          steerVx = (steerVx / len) * moveSpeed * control;
          steerVz = (steerVz / len) * moveSpeed * control;
        }
      } else if (state.phase === "ACTIVE" && !this.staminaSpentToastShown) {
        this.staminaSpentToastShown = true;
        hooks.onShowToast(
          "Move stamina spent — Aim, Grapple, or Fire!",
          "info",
        );
      }
    }

    const prevX = this.pos.x;
    const prevZ = this.pos.z;
    const remainingDist = Math.max(
      0,
      (this.moveStamina / staminaScale) * budgetDist,
    );

    // Gate active directional steering on remaining stamina, while always preserving
    // existing airborne horizontal momentum (backflip/jump velocity) so stamina hitting 0
    // mid-jump never freezes the critter dead in mid-air.
    let steerDx = 0;
    let steerDz = 0;
    if ((steerVx !== 0 || steerVz !== 0) && remainingDist > 1e-4) {
      steerDx = steerVx * dtSec;
      steerDz = steerVz * dtSec;
      const steerDist = Math.hypot(steerDx, steerDz);
      if (steerDist > remainingDist) {
        const scale = remainingDist / steerDist;
        steerDx *= scale;
        steerDz *= scale;
      }
    }

    const momentumDx = this.grounded ? 0 : this.vel.x * dtSec;
    const momentumDz = this.grounded ? 0 : this.vel.z * dtSec;
    const totalDx = steerDx + momentumDx;
    const totalDz = steerDz + momentumDz;
    const totalVx = this.grounded ? steerVx : steerVx + this.vel.x;
    const totalVz = this.grounded ? steerVz : steerVz + this.vel.z;

    const clampWorldX = (x: number): number =>
      Math.max(1.8, Math.min(world.worldWidth - 1.8, x));
    const clampWorldZ = (z: number): number =>
      Math.max(1.8, Math.min(world.worldDepth - 1.8, z));

    const tryGroundedStep = (
      candX: number,
      candZ: number,
    ): { ok: boolean; groundY: number | null; normal: Vec3 | null } => {
      const gx = clampWorldX(candX);
      const gz = clampWorldZ(candZ);
      const gY = findLocalGroundY(
        world,
        gx,
        gz,
        this.pos.y,
        bridges,
        watchtowers,
      );
      if (gY === null) {
        return { ok: true, groundY: null, normal: null };
      }
      const onStructure =
        sampleBridgeSupport(gx, gz, bridges, this.pos.y) !== null ||
        sampleWatchtowerSupport(gx, gz, watchtowers, this.pos.y) !== null;
      const stepUp = gY - this.pos.y;
      const normal = onStructure
        ? { x: 0, y: 1, z: 0 }
        : world.sampleNormal(gx, gY, gz);
      const minWalkNormal =
        stepUp > 0.22
          ? stats.slopeCling
            ? 0.28
            : 0.42
          : stats.slopeCling
            ? 0.34
            : 0.54;
      const hasHeadroom =
        onStructure || world.sample(gx, gY + 0.65, gz) > -0.05;
      if (
        stepUp <= AUTO_HOP_MAX_STEP_M &&
        normal.y >= minWalkNormal &&
        hasHeadroom
      ) {
        return { ok: true, groundY: gY, normal };
      }
      return { ok: false, groundY: gY, normal };
    };

    // Decay transient visual step-up smoothing smoothly toward 0
    if (Math.abs(this.visualStepOffsetY) > 1e-4) {
      this.visualStepOffsetY *= Math.exp(-18 * dtSec);
      if (Math.abs(this.visualStepOffsetY) <= 1e-4) {
        this.visualStepOffsetY = 0;
      }
    }

    if (Math.abs(totalDx) > 1e-6 || Math.abs(totalDz) > 1e-6) {
      const nextX = clampWorldX(this.pos.x + totalDx);
      const nextZ = clampWorldZ(this.pos.z + totalDz);

      if (this.grounded) {
        const primary = tryGroundedStep(nextX, nextZ);
        if (primary.ok) {
          if (primary.groundY !== null) {
            const stepUp = primary.groundY - this.pos.y;
            if (stepUp > 0.16) {
              this.visualStepOffsetY = Math.max(
                -0.85,
                this.visualStepOffsetY - stepUp,
              );
            }
            this.pos.set(nextX, primary.groundY, nextZ);
          } else {
            this.pos.x = nextX;
            this.pos.z = nextZ;
            this.grounded = false;
          }
        } else {
          // Wall-sliding along cliff/crater walls: first project onto horizontal wall tangent,
          // then fall back to single-axis X or Z slides so critters never glue dead against walls.
          let slid = false;
          if (primary.normal) {
            const hNormLen = Math.hypot(primary.normal.x, primary.normal.z);
            if (hNormLen > 1e-4) {
              const tx = -primary.normal.z / hNormLen;
              const tz = primary.normal.x / hNormLen;
              const tangentDot = totalDx * tx + totalDz * tz;
              if (Math.abs(tangentDot) > 1e-4) {
                const slideX = clampWorldX(this.pos.x + tx * tangentDot);
                const slideZ = clampWorldZ(this.pos.z + tz * tangentDot);
                const tangentTry = tryGroundedStep(slideX, slideZ);
                if (tangentTry.ok && tangentTry.groundY !== null) {
                  const stepUp = tangentTry.groundY - this.pos.y;
                  if (stepUp > 0.16) {
                    this.visualStepOffsetY = Math.max(
                      -0.85,
                      this.visualStepOffsetY - stepUp,
                    );
                  }
                  this.pos.set(slideX, tangentTry.groundY, slideZ);
                  slid = true;
                }
              }
            }
          }
          if (!slid) {
            const tryXFirst = Math.abs(totalDx) >= Math.abs(totalDz);
            const axisCandidates: ReadonlyArray<readonly [number, number]> =
              tryXFirst
                ? [
                    [nextX, this.pos.z],
                    [this.pos.x, nextZ],
                  ]
                : [
                    [this.pos.x, nextZ],
                    [nextX, this.pos.z],
                  ];
            for (const [ax, az] of axisCandidates) {
              if (
                Math.abs(ax - this.pos.x) < 1e-6 &&
                Math.abs(az - this.pos.z) < 1e-6
              ) {
                continue;
              }
              const axisTry = tryGroundedStep(ax, az);
              if (axisTry.ok && axisTry.groundY !== null) {
                const stepUp = axisTry.groundY - this.pos.y;
                if (stepUp > 0.16) {
                  this.visualStepOffsetY = Math.max(
                    -0.85,
                    this.visualStepOffsetY - stepUp,
                  );
                }
                this.pos.set(ax, axisTry.groundY, az);
                break;
              }
            }
          }
        }
      } else {
        if (!world.isSolid(nextX, this.pos.y + 0.55, nextZ)) {
          this.pos.x = nextX;
          this.pos.z = nextZ;
        } else {
          // Independent airborne X/Z wall-slide so jumping diagonally near cliffs keeps momentum
          let movedX = false;
          let movedZ = false;
          if (!world.isSolid(nextX, this.pos.y + 0.55, this.pos.z)) {
            this.pos.x = nextX;
            movedX = true;
          }
          if (!world.isSolid(this.pos.x, this.pos.y + 0.55, nextZ)) {
            this.pos.z = nextZ;
            movedZ = true;
          }
          if (!movedX) this.vel.x = 0;
          if (!movedZ) this.vel.z = 0;
        }
      }

      const movedDxz = Math.hypot(this.pos.x - prevX, this.pos.z - prevZ);
      if (this.grounded && movedDxz > 1e-4) {
        this.footstepDistAccum += movedDxz;
        if (this.footstepDistAccum >= FOOTSTEP_STRIDE_M) {
          this.footstepDistAccum %= FOOTSTEP_STRIDE_M;
          hooks.onFootstep?.({
            x: this.pos.x,
            y: this.pos.y,
            z: this.pos.z,
          });
        }
      }
      if (movedDxz > 1e-4 && this.moveStamina > 0) {
        const spent = (movedDxz / budgetDist) * staminaScale;
        this.moveStamina = Math.max(0, this.moveStamina - spent);
        if (this.moveStamina < 0.05) {
          this.moveStamina = 0;
          if (state.phase === "ACTIVE" && !this.staminaSpentToastShown) {
            this.staminaSpentToastShown = true;
            hooks.onShowToast(
              "Move stamina spent — Aim, Grapple, or Fire!",
              "info",
            );
          }
        }
      }
    }

    if (jumpPressed) {
      this.jumpBufferSec = JUMP_BUFFER_SEC;
    } else if (this.jumpBufferSec > 0) {
      this.jumpBufferSec = Math.max(0, this.jumpBufferSec - dtSec);
    }

    if (
      backflipPressed &&
      !this.backflipUsedThisJump &&
      (this.grounded || this.timeSinceGroundedSec <= BACKFLIP_GRACE_SEC)
    ) {
      this.jumpBufferSec = 0;
      this.backflipUsedThisJump = true;
      this.grounded = false;
      this.visualStepOffsetY = 0;
      this.vel.y = stats.jumpImpulse * BACKFLIP_JUMP_MULT;
      if (this.moveStamina > 0) {
        this.vel.x = -Math.sin(yaw) * BACKFLIP_BACKWARD_SPEED;
        this.vel.z = -Math.cos(yaw) * BACKFLIP_BACKWARD_SPEED;
      } else {
        this.vel.x = 0;
        this.vel.z = 0;
      }
      hooks.onTriggerBackflipAnim(critter.id);
      hooks.onPlayBackflip();
    } else if (
      this.jumpBufferSec > 0 &&
      (this.grounded || this.timeSinceGroundedSec <= COYOTE_TIME_SEC)
    ) {
      this.jumpBufferSec = 0;
      const updraft = sampleUpdraftAt(this.pos, this.getUpdrafts(world));
      this.vel.y = stats.jumpImpulse * (updraft ? updraft.jumpBoostMult : 1.0);
      this.grounded = false;
      this.visualStepOffsetY = 0;
      hooks.onPlayJump();
    }

    if (!this.grounded) {
      const airDrag = Math.exp(-2.2 * dtSec);
      this.vel.x *= airDrag;
      this.vel.z *= airDrag;
      // Variable jump height: releasing jump early during ascent applies extra gravity for crisp short-hops
      const shortHopMult =
        !glideHeld &&
        !this.backflipUsedThisJump &&
        !this.geyserLaunched &&
        this.vel.y > 2.6
          ? 1.55
          : 1.0;
      this.vel.y -= GRAVITY * shortHopMult * dtSec;
      const canGlide = stats.enablesGlide || stats.airControl >= 0.7;
      if (glideHeld && canGlide && this.vel.y < -2.6) {
        this.vel.y = -2.6;
      }
      const nextY = this.pos.y + this.vel.y * dtSec;
      if (
        this.vel.y > 0 &&
        world.isSolid(this.pos.x, nextY + 0.9, this.pos.z)
      ) {
        this.vel.y = 0;
      } else {
        this.pos.y = nextY;
        if (this.vel.y <= 0) {
          const landingY = findLocalGroundY(
            world,
            this.pos.x,
            this.pos.z,
            this.pos.y + 0.25,
            bridges,
            watchtowers,
          );
          if (landingY !== null && this.pos.y <= landingY + 0.08) {
            const impactVy = Math.abs(this.vel.y);
            this.pos.y = landingY;
            this.vel.set(0, 0, 0);
            this.grounded = true;
            this.geyserLaunched = false;
            this.timeSinceGroundedSec = 0;
            this.backflipUsedThisJump = false;
            this.visualStepOffsetY = 0;
            if (impactVy > 1.8) {
              hooks.onLanding?.(
                { x: this.pos.x, y: this.pos.y, z: this.pos.z },
                impactVy,
              );
            }
            if (impactVy > 2.2) {
              hooks.onTriggerLandingSquash(
                critter.id,
                Math.min(1.4, impactVy / 9),
              );
            }
          }
        }
      }
    } else {
      const supportY = findLocalGroundY(
        world,
        this.pos.x,
        this.pos.z,
        this.pos.y,
        bridges,
        watchtowers,
      );
      if (supportY === null || this.pos.y - supportY > 0.45) {
        this.grounded = false;
      } else {
        this.pos.y = supportY;
      }
    }

    const drowned = this.pos.y <= state.waterLevel;
    if (!drowned && this.pos.y > state.waterLevel + 0.25) {
      this.drownReportedThisFall = false;
    }
    const shouldReportDrown = drowned && !this.drownReportedThisFall;
    const posMoved = this.lastSyncedPos.distanceToSquared(this.pos) > 0.0008;
    const yawMoved = Math.abs(yaw - this.lastSyncedYaw) > 0.03;

    if (
      shouldReportDrown ||
      (!drowned &&
        (posMoved || yawMoved) &&
        this.simElapsedMs - this.lastMoveSyncMs >= MOVE_SYNC_INTERVAL_MS)
    ) {
      this.lastMoveSyncMs = this.simElapsedMs;
      this.lastSyncedPos.copy(this.pos);
      this.lastSyncedYaw = yaw;
      if (shouldReportDrown) {
        this.drownReportedThisFall = true;
        hooks.onSpawnSplash({
          x: this.pos.x,
          y: state.waterLevel,
          z: this.pos.z,
        });
        hooks.onPlaySplash();
      }
      hooks.onSendMove(
        { x: this.pos.x, y: this.pos.y, z: this.pos.z },
        yaw,
        pitch,
        { x: totalVx, y: this.vel.y, z: totalVz },
      );
    }
  }
}
