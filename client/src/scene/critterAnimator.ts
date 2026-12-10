import * as THREE from "three";

/** All 7 skeletal animation states baked into every Critter Siege rigged hero GLB. */
export type CritterAnimState =
  | "idle"
  | "walk"
  | "jump"
  | "aim"
  | "fire_recoil"
  | "hit_react"
  | "ko_tumble";

/** Per-frame locomotion, combat, and aiming telemetry driving {@link CritterAnimator}. */
export interface CritterAnimatorInput {
  moving: boolean;
  airborne: boolean;
  isActive: boolean;
  alive: boolean;
  aimPitch: number;
  chargeRatio?: number;
  hpRatio?: number;
}

const LOOPING_STATES = new Set<CritterAnimState>(["idle", "walk", "aim"]);
const ONE_SHOT_STATES = new Set<CritterAnimState>([
  "jump",
  "fire_recoil",
  "hit_react",
  "ko_tumble",
]);

const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

interface RigBones {
  pelvis: THREE.Object3D | null;
  spine: THREE.Object3D | null;
  head: THREE.Object3D | null;
  leftLimb: THREE.Object3D | null;
  rightLimb: THREE.Object3D | null;
  tail: THREE.Object3D | null;
}

function findRigBones(root: THREE.Object3D): RigBones {
  const bones: RigBones = {
    pelvis: null,
    spine: null,
    head: null,
    leftLimb: null,
    rightLimb: null,
    tail: null,
  };
  root.traverse((obj) => {
    const lower = obj.name.toLowerCase();
    if (!bones.pelvis && (lower === "pelvis" || lower.endsWith("_pelvis"))) {
      bones.pelvis = obj;
    } else if (!bones.spine && (lower === "spine" || lower.endsWith("_spine"))) {
      bones.spine = obj;
    } else if (!bones.head && (lower === "head" || lower.endsWith("_head"))) {
      bones.head = obj;
    } else if (
      !bones.leftLimb &&
      (lower === "left_limb" || lower.endsWith("_left_limb"))
    ) {
      bones.leftLimb = obj;
    } else if (
      !bones.rightLimb &&
      (lower === "right_limb" || lower.endsWith("_right_limb"))
    ) {
      bones.rightLimb = obj;
    } else if (!bones.tail && (lower === "tail" || lower.endsWith("_tail"))) {
      bones.tail = obj;
    }
  });
  return bones;
}

function normalizeClipStateName(name: string): CritterAnimState | null {
  const key = name.trim().toLowerCase();
  if (
    key === "idle" ||
    key === "walk" ||
    key === "jump" ||
    key === "aim" ||
    key === "fire_recoil" ||
    key === "hit_react" ||
    key === "ko_tumble"
  ) {
    return key;
  }
  return null;
}

/**
 * Skeletal {@link THREE.AnimationMixer} state machine for rigged Critter Siege hero GLBs.
 * Manages smooth cross-faded locomotion (`idle`/`walk`/`aim`), prioritized one-shots
 * (`jump`/`fire_recoil`/`hit_react`/`ko_tumble`), expressive multi-bone additive layers
 * (aim-pitch tracking, charge-coil posture, low-HP fatigue, shield-block brace, victory cheer),
 * and deterministic GPU/mixer teardown.
 */
export class CritterAnimator {
  private readonly root: THREE.Object3D;
  private readonly mixer: THREE.AnimationMixer;
  private readonly actions = new Map<CritterAnimState, THREE.AnimationAction>();
  private readonly durations = new Map<CritterAnimState, number>();
  private readonly bones: RigBones;
  private readonly headBone: THREE.Object3D | null;
  private readonly tempQuatA = new THREE.Quaternion();
  private readonly tempQuatB = new THREE.Quaternion();

  private currentState: CritterAnimState = "idle";
  private activeAction: THREE.AnimationAction | null = null;
  private oneShotState: CritterAnimState | null = null;
  private oneShotRemainingSec = 0;
  private koLocked = false;
  private smoothedHeadPitch = 0;
  private smoothedChargeRatio = 0;
  private celebrationTimerSec = 0;
  private shieldBlockTimerSec = 0;
  private elapsedSec = 0;
  private disposed = false;

  public constructor(
    root: THREE.Object3D,
    clips: readonly THREE.AnimationClip[],
  ) {
    this.root = root;
    this.mixer = new THREE.AnimationMixer(root);
    this.bones = findRigBones(root);
    this.headBone = this.bones.head;

    for (const clip of clips) {
      const state = normalizeClipStateName(clip.name);
      if (!state || this.actions.has(state)) {
        continue;
      }
      const action = this.mixer.clipAction(clip);
      if (LOOPING_STATES.has(state)) {
        action.setLoop(THREE.LoopRepeat, Infinity);
        action.clampWhenFinished = false;
      } else if (ONE_SHOT_STATES.has(state)) {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      }
      this.actions.set(state, action);
      this.durations.set(state, Math.max(0.15, clip.duration));
    }

    const idleAction =
      this.actions.get("idle") ?? this.actions.values().next().value ?? null;
    if (idleAction) {
      idleAction.reset();
      idleAction.play();
      this.activeAction = idleAction;
      this.currentState = this.actions.has("idle")
        ? "idle"
        : (this.actions.keys().next().value ?? "idle");
    }
  }

  /** Return the currently active animation state. */
  public getState(): CritterAnimState {
    return this.currentState;
  }

  /** Return the resolved head bone used for additive aim-pitch tracking, if present. */
  public getHeadBone(): THREE.Object3D | null {
    return this.headBone;
  }

  /** Return true if a clip for `state` was indexed by this animator. */
  public hasClip(state: CritterAnimState): boolean {
    return this.actions.has(state);
  }

  /** Trigger the snappy weapon-launch recoil one-shot animation. */
  public triggerFireRecoil(): void {
    if (this.disposed || this.koLocked) {
      return;
    }
    this.startOneShot("fire_recoil", 0.08);
  }

  /** Trigger the damage impact flinch one-shot animation. */
  public triggerHitReact(): void {
    if (this.disposed || this.koLocked) {
      return;
    }
    this.startOneShot("hit_react", 0.08);
  }

  /** Trigger a brief defensive brace overlay when an Aegis Shield blocks damage. */
  public triggerShieldBlock(): void {
    if (this.disposed || this.koLocked) {
      return;
    }
    this.shieldBlockTimerSec = 0.44;
  }

  /** Trigger a celebratory arm-raise cheer & tail wag overlay on round/match victory. */
  public triggerVictoryCelebration(): void {
    if (this.disposed || this.koLocked) {
      return;
    }
    this.celebrationTimerSec = 1.65;
  }

  /** Trigger the tucked launch jump one-shot animation (yields to hit/recoil/KO). */
  public triggerJump(): void {
    if (this.disposed || this.koLocked) {
      return;
    }
    if (
      this.oneShotState === "hit_react" ||
      this.oneShotState === "fire_recoil"
    ) {
      return;
    }
    this.startOneShot("jump", 0.12);
  }

  /** Lock the rig into the KO collapse tumble animation until respawned. */
  public triggerKo(): void {
    if (this.disposed || this.koLocked) {
      return;
    }
    this.koLocked = true;
    this.celebrationTimerSec = 0;
    this.shieldBlockTimerSec = 0;
    this.oneShotState = "ko_tumble";
    this.oneShotRemainingSec = this.durations.get("ko_tumble") ?? 0.6;
    this.transitionTo("ko_tumble", 0.12, true);
  }

  /** Clear KO state on round respawn and return smoothly to idle. */
  public resetAlive(): void {
    if (this.disposed) {
      return;
    }
    this.koLocked = false;
    this.oneShotState = null;
    this.oneShotRemainingSec = 0;
    this.smoothedHeadPitch = 0;
    this.smoothedChargeRatio = 0;
    this.celebrationTimerSec = 0;
    this.shieldBlockTimerSec = 0;
    this.transitionTo("idle", 0.14, true);
  }

  /** Advance mixer playback, state transitions, and expressive additive bone layers. */
  public update(dtSec: number, input: CritterAnimatorInput): void {
    if (this.disposed) {
      return;
    }
    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.1)) : 0;
    this.elapsedSec += safeDt;

    if (!input.alive) {
      if (!this.koLocked) {
        this.triggerKo();
      }
      this.mixer.update(safeDt);
      return;
    }

    if (this.koLocked) {
      this.resetAlive();
    }

    if (this.oneShotState !== null) {
      this.oneShotRemainingSec = Math.max(0, this.oneShotRemainingSec - safeDt);
      if (this.oneShotRemainingSec <= 0) {
        // Hold jump pose while still airborne, otherwise settle back to locomotion/idle
        if (this.oneShotState !== "jump" || !input.airborne) {
          this.oneShotState = null;
        }
      }
    }

    if (this.celebrationTimerSec > 0) {
      this.celebrationTimerSec = Math.max(0, this.celebrationTimerSec - safeDt);
    }
    if (this.shieldBlockTimerSec > 0) {
      this.shieldBlockTimerSec = Math.max(0, this.shieldBlockTimerSec - safeDt);
    }

    if (this.oneShotState === null) {
      let desired: CritterAnimState;
      if (input.airborne) {
        desired = "jump";
      } else if (input.moving) {
        desired = "walk";
      } else if (input.isActive) {
        desired = "aim";
      } else {
        desired = "idle";
      }

      if (desired !== this.currentState) {
        this.transitionTo(desired, desired === "jump" ? 0.12 : 0.15, false);
      }
    }

    this.mixer.update(safeDt);

    // Guarded by activeAction so a zero-clip model never accumulates per-frame rotations
    if (!this.activeAction) {
      return;
    }

    const targetCharge =
      input.isActive &&
      input.alive &&
      Number.isFinite(input.chargeRatio) &&
      (input.chargeRatio ?? 0) > 0
        ? Math.max(0, Math.min(1, input.chargeRatio ?? 0))
        : 0;
    const chargeAlpha = Math.min(1, safeDt * 14);
    this.smoothedChargeRatio +=
      (targetCharge - this.smoothedChargeRatio) * chargeAlpha;

    // 1. Additive head & subtle spine aim-pitch tracking
    const targetPitch =
      input.isActive && input.alive && Number.isFinite(input.aimPitch)
        ? Math.max(-0.55, Math.min(0.65, input.aimPitch))
        : 0;
    const lerpAlpha = Math.min(1, safeDt * 12);
    this.smoothedHeadPitch += (targetPitch - this.smoothedHeadPitch) * lerpAlpha;
    if (this.headBone && Math.abs(this.smoothedHeadPitch) > 0.002) {
      // Negative X rotation pitches +Z forward gaze upward
      this.tempQuatA.setFromAxisAngle(X_AXIS, -this.smoothedHeadPitch * 0.52);
      this.headBone.quaternion.multiply(this.tempQuatA);
    }

    // 2. Expressive charge-coil tension during hold-to-stretch aiming
    if (this.smoothedChargeRatio > 0.015 && this.oneShotState === null) {
      const c = this.smoothedChargeRatio;
      const tremor =
        c > 0.72
          ? Math.sin(this.elapsedSec * 46) * (c - 0.72) * 0.16
          : 0;
      if (this.bones.spine) {
        // Coil back slightly and tense into the shot
        this.tempQuatA.setFromAxisAngle(X_AXIS, -c * 0.22 - this.smoothedHeadPitch * 0.16);
        this.tempQuatB.setFromAxisAngle(Z_AXIS, tremor);
        this.bones.spine.quaternion.multiply(this.tempQuatA).multiply(this.tempQuatB);
      }
      if (this.bones.leftLimb) {
        this.tempQuatA.setFromAxisAngle(Z_AXIS, c * 0.26);
        this.bones.leftLimb.quaternion.multiply(this.tempQuatA);
      }
      if (this.bones.rightLimb) {
        this.tempQuatA.setFromAxisAngle(Z_AXIS, -c * 0.26);
        this.bones.rightLimb.quaternion.multiply(this.tempQuatA);
      }
      if (this.bones.tail) {
        this.tempQuatA.setFromAxisAngle(X_AXIS, -c * 0.28 + tremor * 1.4);
        this.bones.tail.quaternion.multiply(this.tempQuatA);
      }
    }

    // 3. Low-HP (<30%) hunched panting fatigue when idle/standing
    const hpRatio = Number.isFinite(input.hpRatio) ? (input.hpRatio ?? 1) : 1;
    if (hpRatio > 0 && hpRatio < 0.32 && !input.moving && !input.airborne) {
      const fatigue = (0.32 - hpRatio) / 0.32;
      const pant = Math.sin(this.elapsedSec * 7.8) * 0.065 * fatigue;
      if (this.bones.spine) {
        this.tempQuatA.setFromAxisAngle(X_AXIS, 0.16 * fatigue + pant);
        this.bones.spine.quaternion.multiply(this.tempQuatA);
      }
      if (this.headBone) {
        this.tempQuatA.setFromAxisAngle(X_AXIS, 0.12 * fatigue - pant * 0.6);
        this.headBone.quaternion.multiply(this.tempQuatA);
      }
    }

    // 4. Shield-block brace overlay
    if (this.shieldBlockTimerSec > 0) {
      const frac = this.shieldBlockTimerSec / 0.44;
      const pulse = Math.sin(frac * Math.PI);
      if (this.bones.spine) {
        this.tempQuatA.setFromAxisAngle(X_AXIS, -0.24 * pulse);
        this.bones.spine.quaternion.multiply(this.tempQuatA);
      }
      if (this.bones.leftLimb) {
        this.tempQuatA.setFromAxisAngle(X_AXIS, -0.45 * pulse);
        this.bones.leftLimb.quaternion.multiply(this.tempQuatA);
      }
      if (this.bones.rightLimb) {
        this.tempQuatA.setFromAxisAngle(X_AXIS, -0.45 * pulse);
        this.bones.rightLimb.quaternion.multiply(this.tempQuatA);
      }
    }

    // 5. Victory celebration cheer overlay
    if (this.celebrationTimerSec > 0) {
      const env = Math.min(1, this.celebrationTimerSec / 0.35);
      const wave = Math.sin(this.elapsedSec * 14.0);
      if (this.bones.spine) {
        this.tempQuatA.setFromAxisAngle(Z_AXIS, wave * 0.12 * env);
        this.bones.spine.quaternion.multiply(this.tempQuatA);
      }
      if (this.headBone) {
        this.tempQuatA.setFromAxisAngle(X_AXIS, -0.18 * env + Math.abs(wave) * 0.1 * env);
        this.headBone.quaternion.multiply(this.tempQuatA);
      }
      if (this.bones.leftLimb) {
        this.tempQuatA.setFromAxisAngle(Z_AXIS, (0.55 + wave * 0.25) * env);
        this.bones.leftLimb.quaternion.multiply(this.tempQuatA);
      }
      if (this.bones.rightLimb) {
        this.tempQuatA.setFromAxisAngle(Z_AXIS, -(0.55 - wave * 0.25) * env);
        this.bones.rightLimb.quaternion.multiply(this.tempQuatA);
      }
      if (this.bones.tail) {
        this.tempQuatA.setFromAxisAngle(Y_AXIS, Math.sin(this.elapsedSec * 20.0) * 0.42 * env);
        this.bones.tail.quaternion.multiply(this.tempQuatA);
      }
    }
  }

  /** Stop all actions and uncache root bindings from Three.js AnimationMixer. */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.root);
    this.actions.clear();
    this.durations.clear();
    this.activeAction = null;
  }

  private startOneShot(state: CritterAnimState, fadeSec: number): void {
    this.oneShotState = state;
    this.oneShotRemainingSec = this.durations.get(state) ?? 0.38;
    this.transitionTo(state, fadeSec, true);
  }

  private transitionTo(
    nextState: CritterAnimState,
    fadeSec: number,
    forceRestart: boolean,
  ): void {
    const nextAction = this.actions.get(nextState);
    this.currentState = nextState;
    if (!nextAction) {
      return;
    }

    if (this.activeAction === nextAction && !forceRestart) {
      return;
    }

    nextAction.reset();
    nextAction.enabled = true;
    nextAction.setEffectiveTimeScale(1);
    nextAction.setEffectiveWeight(1);
    nextAction.play();

    if (this.activeAction && this.activeAction !== nextAction) {
      this.activeAction.crossFadeTo(nextAction, fadeSec, false);
    }

    this.activeAction = nextAction;
  }
}
