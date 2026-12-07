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
}

const LOOPING_STATES = new Set<CritterAnimState>(["idle", "walk", "aim"]);
const ONE_SHOT_STATES = new Set<CritterAnimState>([
  "jump",
  "fire_recoil",
  "hit_react",
  "ko_tumble",
]);

const X_AXIS = new THREE.Vector3(1, 0, 0);

function findHeadBone(root: THREE.Object3D): THREE.Object3D | null {
  let found: THREE.Object3D | null = null;
  root.traverse((obj) => {
    if (found) {
      return;
    }
    const lower = obj.name.toLowerCase();
    if (lower === "head" || lower.endsWith("_head")) {
      found = obj;
    }
  });
  return found;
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
 * (`jump`/`fire_recoil`/`hit_react`/`ko_tumble`), additive head-bone aim-pitch tracking,
 * and deterministic GPU/mixer teardown.
 */
export class CritterAnimator {
  private readonly root: THREE.Object3D;
  private readonly mixer: THREE.AnimationMixer;
  private readonly actions = new Map<CritterAnimState, THREE.AnimationAction>();
  private readonly durations = new Map<CritterAnimState, number>();
  private readonly headBone: THREE.Object3D | null;
  private readonly headPitchQuat = new THREE.Quaternion();

  private currentState: CritterAnimState = "idle";
  private activeAction: THREE.AnimationAction | null = null;
  private oneShotState: CritterAnimState | null = null;
  private oneShotRemainingSec = 0;
  private koLocked = false;
  private smoothedHeadPitch = 0;
  private disposed = false;

  public constructor(
    root: THREE.Object3D,
    clips: readonly THREE.AnimationClip[],
  ) {
    this.root = root;
    this.mixer = new THREE.AnimationMixer(root);
    this.headBone = findHeadBone(root);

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

    const idleAction = this.actions.get("idle") ?? this.actions.values().next().value ?? null;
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
    this.transitionTo("idle", 0.14, true);
  }

  /** Advance mixer playback, state transitions, and additive head aim-pitch tracking. */
  public update(dtSec: number, input: CritterAnimatorInput): void {
    if (this.disposed) {
      return;
    }
    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.1)) : 0;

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

    // Subtle additive head-bone pitch tracking so the active critter looks where it aims
    // (guarded by activeAction so a zero-clip model never accumulates per-frame rotations)
    if (this.headBone && this.activeAction) {
      const targetPitch =
        input.isActive && input.alive && Number.isFinite(input.aimPitch)
          ? Math.max(-0.55, Math.min(0.65, input.aimPitch))
          : 0;
      const lerpAlpha = Math.min(1, safeDt * 12);
      this.smoothedHeadPitch += (targetPitch - this.smoothedHeadPitch) * lerpAlpha;
      if (Math.abs(this.smoothedHeadPitch) > 0.002) {
        // Negative X rotation pitches +Z forward gaze upward
        this.headPitchQuat.setFromAxisAngle(X_AXIS, -this.smoothedHeadPitch * 0.52);
        this.headBone.quaternion.multiply(this.headPitchQuat);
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
