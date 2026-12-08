import * as THREE from "three";
import {
  GRAVITY,
  SDF_DIMS,
  computeCritterStats,
  computeMaxMoveDistance,
  computeRetreatMoveDistance,
  type CritterState,
  type MatchState,
  type SdfWorld,
  type Vec3,
} from "@critter/shared";

const MOVE_SYNC_INTERVAL_MS = 66; // ~15 Hz smooth movement sync
const AUTO_HOP_MAX_STEP_M = 1.0;
const BACKFLIP_JUMP_MULT = 1.48;
const BACKFLIP_BACKWARD_SPEED = 3.8;
const BACKFLIP_GRACE_SEC = 0.32;
const COYOTE_TIME_SEC = 0.11;
const JUMP_BUFFER_SEC = 0.12;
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
): number | null {
  const startY = Math.min(world.worldHeight - 1.5, refY + 1.3);
  const endY = Math.max(0.5, refY - 1.6);
  const hitY = bisectVerticalGroundY(world, x, z, startY, endY, 0.2);
  if (hitY !== null) {
    return hitY;
  }

  const topY = world.getSurfaceY(x, z);
  if (topY !== null && topY <= refY + AUTO_HOP_MAX_STEP_M + 0.05) {
    return topY;
  }
  return null;
}

export function findDropShadowGroundY(
  world: SdfWorld,
  x: number,
  z: number,
  refY: number,
  waterLevel: number,
): number | null {
  const startY = Math.min(world.worldHeight - 1.0, refY + 0.35);
  const endY = Math.max(0.4, waterLevel);
  return bisectVerticalGroundY(world, x, z, startY, endY, 0.25);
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
}

/**
 * Authoritative client-side kinematic movement controller (WASD + Auto-Hop + Double-Tap Space
 * Backflip + Glide + 15 Hz move sync) with online mid-air anti-rubberband tolerance,
 * single-report drowning gate, and airborne momentum preservation when stamina hits 0.
 */
export class LocalMovementController {
  public readonly pos = new THREE.Vector3(WORLD_CENTER_X, 10, WORLD_CENTER_Z);
  public readonly vel = new THREE.Vector3(0, 0, 0);
  public grounded = true;
  public timeSinceGroundedSec = 0;
  public jumpBufferSec = 0;
  public backflipUsedThisJump = false;
  public turnKey = "";
  public moveStamina = 100;
  public staminaSpentToastShown = false;
  private drownReportedThisFall = false;
  private lastMoveSyncMs = 0;
  public readonly lastSyncedPos = new THREE.Vector3(
    WORLD_CENTER_X,
    10,
    WORLD_CENTER_Z,
  );
  private lastSyncedYaw = 0;

  public snapTo(pos: Vec3, grounded = true, moveStamina?: number): void {
    this.pos.set(pos.x, pos.y, pos.z);
    this.vel.set(0, 0, 0);
    this.grounded = grounded;
    this.timeSinceGroundedSec = 0;
    this.backflipUsedThisJump = false;
    this.drownReportedThisFall = false;
    this.lastSyncedPos.copy(this.pos);
    if (moveStamina !== undefined) {
      this.moveStamina = moveStamina;
    }
  }

  public launchGeyser(isGrand: boolean): void {
    this.grounded = false;
    this.vel.y = isGrand ? 13.5 : 10.5;
    this.drownReportedThisFall = false;
  }

  public resetForRound(): void {
    this.turnKey = "";
    this.jumpBufferSec = 0;
    this.drownReportedThisFall = false;
  }

  /**
   * Reconcile authoritative server critter state against client-predicted local kinematics.
   * Returns true if a brand-new local control turn just started (for turn banner / initial yaw).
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

    // While airborne (jump, backflip, or geyser) in online play, vertical RTT lag easily exceeds 2.8m.
    // Once move stamina hits 0 while grounded, snap tightly (> 0.05m) so preview origin and server
    // applyFire muzzle stay 100% locked together.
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
      this.snapTo(
        localCritter.position,
        !keepAirborne,
        localCritter.moveStamina,
      );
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
  ): void {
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

    if (Math.abs(totalDx) > 1e-6 || Math.abs(totalDz) > 1e-6) {
      const nextX = Math.max(
        1.8,
        Math.min(world.worldWidth - 1.8, this.pos.x + totalDx),
      );
      const nextZ = Math.max(
        1.8,
        Math.min(world.worldDepth - 1.8, this.pos.z + totalDz),
      );

      if (this.grounded) {
        const groundY = findLocalGroundY(world, nextX, nextZ, this.pos.y);
        if (groundY !== null) {
          const stepUp = groundY - this.pos.y;
          const normal = world.sampleNormal(nextX, groundY, nextZ);
          const minWalkNormal =
            stepUp > 0.22
              ? stats.slopeCling
                ? 0.28
                : 0.42
              : stats.slopeCling
                ? 0.34
                : 0.54;
          const hasHeadroom = world.sample(nextX, groundY + 0.65, nextZ) > -0.05;

          if (
            stepUp <= AUTO_HOP_MAX_STEP_M &&
            normal.y >= minWalkNormal &&
            hasHeadroom
          ) {
            this.pos.set(nextX, groundY, nextZ);
          }
        } else {
          this.pos.x = nextX;
          this.pos.z = nextZ;
          this.grounded = false;
        }
      } else {
        if (!world.isSolid(nextX, this.pos.y + 0.55, nextZ)) {
          this.pos.x = nextX;
          this.pos.z = nextZ;
        }
      }

      const movedDxz = Math.hypot(this.pos.x - prevX, this.pos.z - prevZ);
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
      this.vel.y = stats.jumpImpulse;
      this.grounded = false;
      hooks.onPlayJump();
    }

    if (!this.grounded) {
      const airDrag = Math.exp(-2.2 * dtSec);
      this.vel.x *= airDrag;
      this.vel.z *= airDrag;
      this.vel.y -= GRAVITY * dtSec;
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
          );
          if (landingY !== null && this.pos.y <= landingY + 0.08) {
            const impactVy = Math.abs(this.vel.y);
            this.pos.y = landingY;
            this.vel.set(0, 0, 0);
            this.grounded = true;
            this.timeSinceGroundedSec = 0;
            this.backflipUsedThisJump = false;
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
      const supportY = findLocalGroundY(world, this.pos.x, this.pos.z, this.pos.y);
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
        nowMs - this.lastMoveSyncMs >= MOVE_SYNC_INTERVAL_MS)
    ) {
      this.lastMoveSyncMs = nowMs;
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
