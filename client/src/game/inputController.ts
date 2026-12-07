import { clamp, isUtilityGadget } from "@critter/shared";
import * as THREE from "three";
import type { GadgetId, Vec3 } from "@critter/shared";
import {
  BINDABLE_ACTIONS,
  type KeybindMap,
} from "../profile/settingsStore.js";

/** Callbacks invoked by InputController for discrete gameplay actions. */
export interface InputCallbacks {
  onFire: (power: number, perfectLaunch?: boolean) => void;
  onUtility: () => void;
  onRetreatBurrow: () => void;
  onDroneNudge: (dir: Vec3) => void;
  onDronePing: (point: Vec3 | null, rayOrigin: Vec3, rayDir: Vec3) => void;
  onSelectGadgetIndex: (index: number) => void;
  onToggleDrone: () => void;
  onFirstPersonChange: (active: boolean) => void;
  onToggleArcMode?: () => void;
  onChargeStart?: (gadgetId: GadgetId) => void;
}

/** Per-frame polled movement, aim, backflip, charge, and visor-zoom snapshot. */
export interface MovementInput {
  forward: number;
  right: number;
  jumpPressed: boolean;
  backflipPressed: boolean;
  glideHeld: boolean;
  yaw: number;
  pitch: number;
  /** Player's dialed Target Notch in [MIN_AIM_POWER, MAX_AIM_POWER] — preserved across charge & cancel. */
  aimPower: number;
  distanceAdjustDir: -1 | 0 | 1;
  charging: boolean;
  /** Live sweeping launch needle while charging; equals aimPower when idle. */
  chargePower: number;
  /** True whenever actively sweeping a ballistic launch charge (via LMB, Enter/R, or HUD hold button). */
  lmbCharging: boolean;
  /** True while charging and chargePower lies within ±PERFECT_LAUNCH_TOLERANCE of dialed aimPower. */
  inSweetSpot: boolean;
  /** True while holding RMB for smooth Optic Visor zoom. */
  rmbZooming: boolean;
}

/** Structural subset of HTMLElement required by InputController for canvas events. */
export interface InputCanvasTarget {
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  getBoundingClientRect(): {
    left: number;
    top: number;
    width: number;
    height: number;
  };
  requestPointerLock?: () => void | Promise<void>;
}

/** Structural subset of Window required by InputController for global key/mouse events. */
export interface InputGlobalTarget {
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
}

/** Structural subset of Document required by InputController for Pointer Lock events. */
export interface InputDocumentTarget {
  readonly pointerLockElement: unknown;
  readonly hidden?: boolean;
  readonly visibilityState?: string;
  exitPointerLock?: () => void;
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
}

/** Optional callback for orbiting/zooming the drone camera during drone mode. */
export type DroneOrbitHandler = (
  deltaYaw: number,
  deltaPitch: number,
  deltaZoom: number,
) => void;

export const MIN_AIM_POWER = 0.15;
export const MAX_AIM_POWER = 1.0;
export const DEFAULT_AIM_POWER = 0.58;
export const POWER_ADJUST_RATE = 0.68;
export const WHEEL_POWER_STEP = 0.04;
export const CHARGE_SWEEP_RATE = 0.52;
export const PERFECT_LAUNCH_TOLERANCE = 0.03;
export const UNLOCKED_CHARGE_HOLD_SEC = 0.10;
export const VISOR_AIM_SENSITIVITY_MULT = 0.55;
export const DRONE_FINE_YAW_RATE = 1.15;
export const DRONE_FINE_PITCH_RATE = 0.78;
export const DRONE_FINE_POWER_RATE = 0.52;

const MIN_PITCH = -0.85;
const MAX_PITCH = 1.15;

const AIM_SENSITIVITY = 0.0044;
const KEY_TURN_SPEED_RAD = 2.15;
const DRONE_ORBIT_SENSITIVITY = 0.0065;
const DRAG_THRESHOLD_PX = 6;
const DOUBLE_TAP_SPACE_WINDOW_SEC = 0.28;
const MAX_LOCKED_DELTA_PX = 220;
const MAX_UNLOCKED_DELTA_PX = 48;
const WHEEL_FEEDBACK_DURATION_SEC = 0.18;

const DIGIT_TO_INDEX: Readonly<Record<string, number>> = {
  Digit1: 0,
  Digit2: 1,
  Digit3: 2,
  Digit4: 3,
  Digit5: 4,
  Digit6: 5,
  Digit7: 6,
};

/** Return true when the DOM event target is an editable form control or contentEditable region. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") {
    return false;
  }
  const tagName =
    "tagName" in target && typeof target.tagName === "string"
      ? target.tagName.toUpperCase()
      : "";
  if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
    return true;
  }
  if (
    "isContentEditable" in target &&
    typeof target.isContentEditable === "boolean"
  ) {
    return target.isContentEditable;
  }
  return false;
}

/** Returns true for gadgets that trigger immediately without distance dialing (utilities + Gale Scatter). */
export function isInstantFireGadget(gadgetId: GadgetId): boolean {
  return isUtilityGadget(gadgetId) || gadgetId === "quake_club";
}

/**
 * Returns true for gadgets that use the Charge-to-Notch launch sweep meter
 * (all ballistic artillery except instant utilities, Gale Scatter, and GPS-locked Seeker Firefly).
 */
export function isChargeFireGadget(
  gadgetId: GadgetId,
  seekerLocked = false,
): boolean {
  if (isInstantFireGadget(gadgetId)) {
    return false;
  }
  if (gadgetId === "seeker_firefly" && seekerLocked) {
    return false;
  }
  return true;
}

/**
 * Unified Charge-to-Notch keyboard + mouse controller for Critter Siege ("Read, Dial, Execute").
 * - Dial your Target Notch (`aimPower`) with Mouse Wheel, `[`/`]`, or `-`/`+` (never reset on charge/cancel).
 * - Hold LMB (or `Enter` / `KeyR` / HUD LAUNCH button) to sweep `chargePower` smoothly at `CHARGE_SWEEP_RATE`
 *   and release to launch; releasing within `±PERFECT_LAUNCH_TOLERANCE` of `aimPower` triggers Perfect Launch (+10% dmg).
 * - Press RMB or `Escape` while charging to cancel cleanly without firing.
 * - Hold Right-Click smoothly zooms into First-Person Optic Visor (`0.55x` precision aim); `V` toggles sticky Visor.
 * - Press `C` or Middle-Click to toggle High-Lob vs Flat-Shot arc trajectories.
 * - Drone Recon (`Tab`) supports scouting, waypoint pinging, and direct firing exclusively for `seeker_firefly`.
 */
export class InputController {
  private readonly canvas: InputCanvasTarget;
  private readonly globalTarget: InputGlobalTarget | null;
  private readonly docTarget: InputDocumentTarget | null;
  private readonly camera: THREE.Camera;
  private readonly callbacks: InputCallbacks;
  private droneOrbitHandler: DroneOrbitHandler | null;

  private readonly keysHeld = new Set<string>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private raycastTargets: readonly THREE.Object3D[] = [];

  private gameplayActive = true;
  private canMove = false;
  private canFire = false;
  private isDroneMode = false;
  private selectedGadget: GadgetId = "gale_mortar";
  private seekerLocked = false;

  private yaw = 0;
  private pitch = 0.18;
  private jumpQueued = false;
  private backflipQueued = false;
  private spaceTapCooldownSec = 0;

  private aimPower = DEFAULT_AIM_POWER;
  private wheelAdjustDir: -1 | 0 | 1 = 0;
  private wheelAdjustTimerSec = 0;

  // Unified Charge-to-Notch launch state (never mutates dialed aimPower)
  private lmbHeld = false;
  private lmbStartedLocked = false;
  private lmbHoldSec = 0;
  private chargeActive = false;
  private chargeSource: "lmb" | "key" | "ui" | null = null;
  private chargeKeyCode: string | null = null;
  private chargePower = DEFAULT_AIM_POWER;
  private chargeDir: 1 | -1 = 1;
  private lmbChargeCancelled = false;
  private lmbActionConsumed = false;

  // Optic Visor sticky toggle (V) + Hold-RMB zoom state
  private firstPersonToggled = false;
  private rmbHeld = false;
  private rmbZoomActive = false;
  private lastEffectiveFirstPerson = false;

  private mmbHeld = false;
  private pointerLastX = 0;
  private pointerLastY = 0;
  private pointerDownX = 0;
  private pointerDownY = 0;
  private pointerDragDist = 0;

  private sensitivityMult = 1.0;
  private invertY = false;
  private keybinds: KeybindMap = {
    moveForward: "KeyW",
    moveBack: "KeyS",
    moveLeft: "KeyA",
    moveRight: "KeyD",
    jump: "Space",
    fire: "Enter",
    toggleDrone: "Tab",
    toggleArc: "KeyC",
    retreatBurrow: "KeyF",
    openArmory: "KeyB",
    pause: "KeyP",
  };

  private disposed = false;

  private readonly onCanvasMouseDownBound: EventListener;
  private readonly onCanvasWheelBound: EventListener;
  private readonly onCanvasContextMenuBound: EventListener;
  private readonly onWindowKeyDownBound: EventListener;
  private readonly onWindowKeyUpBound: EventListener;
  private readonly onPointerMoveBound: EventListener;
  private readonly onWindowMouseUpBound: EventListener;
  private readonly onWindowBlurBound: EventListener;
  private readonly onPointerLockChangeBound: EventListener;
  private readonly onVisibilityChangeBound: EventListener;

  public constructor(
    canvas: InputCanvasTarget,
    camera: THREE.Camera,
    callbacks: InputCallbacks,
    droneOrbitHandler?: DroneOrbitHandler,
    globalTarget?: InputGlobalTarget | null,
    docTarget?: InputDocumentTarget | null,
  ) {
    this.canvas = canvas;
    this.camera = camera;
    this.callbacks = callbacks;
    this.droneOrbitHandler = droneOrbitHandler ?? null;
    this.globalTarget =
      globalTarget !== undefined
        ? globalTarget
        : typeof window !== "undefined"
          ? window
          : null;
    this.docTarget =
      docTarget !== undefined
        ? docTarget
        : typeof document !== "undefined"
          ? document
          : null;

    this.onCanvasMouseDownBound = (event) => this.handleCanvasMouseDown(event);
    this.onCanvasWheelBound = (event) => this.handleCanvasWheel(event);
    this.onCanvasContextMenuBound = (event) => this.handleContextMenu(event);
    this.onWindowKeyDownBound = (event) => this.handleKeyDown(event);
    this.onWindowKeyUpBound = (event) => this.handleKeyUp(event);
    this.onPointerMoveBound = (event) => this.handlePointerMove(event);
    this.onWindowMouseUpBound = (event) => this.handleWindowMouseUp(event);
    this.onWindowBlurBound = () => this.handleWindowBlur();
    this.onPointerLockChangeBound = () => this.handlePointerLockChange();
    this.onVisibilityChangeBound = () => {
      if (
        this.docTarget?.hidden === true ||
        this.docTarget?.visibilityState === "hidden"
      ) {
        this.handleWindowBlur();
      }
    };

    this.canvas.addEventListener("mousedown", this.onCanvasMouseDownBound);
    this.canvas.addEventListener("wheel", this.onCanvasWheelBound, {
      passive: false,
    });
    this.canvas.addEventListener("contextmenu", this.onCanvasContextMenuBound);

    if (this.globalTarget) {
      this.globalTarget.addEventListener("keydown", this.onWindowKeyDownBound);
      this.globalTarget.addEventListener("keyup", this.onWindowKeyUpBound);
      this.globalTarget.addEventListener("mousemove", this.onPointerMoveBound);
      this.globalTarget.addEventListener("mouseup", this.onWindowMouseUpBound);
      this.globalTarget.addEventListener("blur", this.onWindowBlurBound);
    } else {
      this.canvas.addEventListener("mousemove", this.onPointerMoveBound);
      this.canvas.addEventListener("mouseup", this.onWindowMouseUpBound);
    }

    if (this.docTarget) {
      this.docTarget.addEventListener(
        "pointerlockchange",
        this.onPointerLockChangeBound,
      );
      this.docTarget.addEventListener(
        "visibilitychange",
        this.onVisibilityChangeBound,
      );
    }
  }

  /** Return true when Pointer Lock free mouse-look is currently active on the playfield canvas. */
  public isPointerLocked(): boolean {
    return (
      this.docTarget !== null &&
      this.docTarget.pointerLockElement === (this.canvas as unknown)
    );
  }

  /** Cleanly release Pointer Lock so the player immediately regains a visible cursor for UI/Drone clicks. */
  public exitPointerLock(): void {
    if (
      this.isPointerLocked() &&
      this.docTarget &&
      typeof this.docTarget.exitPointerLock === "function"
    ) {
      try {
        this.docTarget.exitPointerLock();
      } catch {
        // Safe cleanup if browser already released lock
      }
    }
  }

  /** Pure read-only snapshot of current aim angles without consuming queued jump/backflip or mutating charge state. */
  public getAim(): { yaw: number; pitch: number } {
    return { yaw: this.yaw, pitch: this.pitch };
  }

  /** Return the current persisted aim distance power in [MIN_AIM_POWER, MAX_AIM_POWER]. */
  public getAimPower(): number {
    return this.aimPower;
  }

  /** Set the manual aim distance power, clamped to [MIN_AIM_POWER, MAX_AIM_POWER]. */
  public setAimPower(power: number): void {
    if (Number.isFinite(power)) {
      this.aimPower = clamp(power, MIN_AIM_POWER, MAX_AIM_POWER);
    }
  }

  /** Adjust manual aim distance power by a delta (used by Gamepad D-pad / Touch controls). */
  public adjustAimPower(deltaPower: number): void {
    if (!Number.isFinite(deltaPower) || deltaPower === 0 || this.chargeActive) {
      return;
    }
    this.aimPower = clamp(this.aimPower + deltaPower, MIN_AIM_POWER, MAX_AIM_POWER);
  }

  /** Set pointer/mouse aim sensitivity multiplier (clamped to 0.3..2.5). */
  public setSensitivity(mult: number): void {
    if (Number.isFinite(mult)) {
      this.sensitivityMult = clamp(mult, 0.3, 2.5);
    }
  }

  /** Return the current mouse sensitivity multiplier. */
  public getSensitivity(): number {
    return this.sensitivityMult;
  }

  /** Enable or disable vertical pitch inversion for mouse aiming. */
  public setInvertY(invert: boolean): void {
    this.invertY = Boolean(invert);
  }

  /** Return whether vertical pitch inversion is enabled. */
  public isInvertY(): boolean {
    return this.invertY;
  }

  /** Apply a new custom keyboard binding map while preserving Arrow-key & mouse defaults. */
  public setKeybinds(keybinds: KeybindMap): void {
    this.keybinds = { ...keybinds };
  }

  /** Return a defensive copy of the active keyboard binding map. */
  public getKeybinds(): KeybindMap {
    return { ...this.keybinds };
  }

  /** Apply an external yaw/pitch aim delta (e.g. from Gamepad right stick or Touch drag pad). */
  public applyExternalAimDelta(deltaYaw: number, deltaPitch: number): void {
    if (this.disposed || !this.gameplayActive) {
      return;
    }
    if (this.isDroneMode) {
      const dYaw = Number.isFinite(deltaYaw) ? deltaYaw : 0;
      const dPitch = Number.isFinite(deltaPitch) ? deltaPitch : 0;
      if (dYaw !== 0 || dPitch !== 0) {
        this.droneOrbitHandler?.(dYaw, -dPitch, 0);
      }
      return;
    }
    if (Number.isFinite(deltaYaw)) {
      this.yaw += deltaYaw;
    }
    if (Number.isFinite(deltaPitch)) {
      this.pitch = clamp(this.pitch + deltaPitch, MIN_PITCH, MAX_PITCH);
    }
  }

  /** Return true when Optic Visor is active via sticky `V` toggle or Hold-RMB zoom. */
  public isFirstPersonActive(): boolean {
    return !this.isDroneMode && (this.firstPersonToggled || this.rmbZoomActive);
  }

  /** Pure read-only check for whether a ballistic Charge-to-Notch sweep is currently active. */
  public isCharging(): boolean {
    return this.chargeActive;
  }

  /** Fire the currently selected gadget immediately for automated/tutorial one-click fire (never awards Perfect Launch). */
  public triggerUiFire(): void {
    this.fireCurrentGadget();
  }

  /**
   * Begin Charge-to-Notch sweep from the on-screen HUD LAUNCH button.
   * Fires immediately for instant gadgets (utilities, Gale Scatter, GPS-locked Seeker Firefly).
   */
  public startUiFireCharge(): void {
    if (this.disposed || !this.canFire) {
      return;
    }
    if (this.isDroneMode) {
      if (this.selectedGadget === "seeker_firefly") {
        this.fireCurrentGadget();
      }
      return;
    }
    if (!isChargeFireGadget(this.selectedGadget, this.seekerLocked)) {
      this.fireCurrentGadget();
      return;
    }
    this.beginCharge("ui");
  }

  /** Release an active HUD LAUNCH button charge and fire at the live chargePower (checking Perfect Launch). */
  public releaseUiFireCharge(): void {
    if (this.chargeActive && this.chargeSource === "ui") {
      this.releaseChargeAndFire();
    }
  }

  /** Stop any active launch charge or RMB visor zoom cleanly while leaving dialed aimPower intact. */
  public cancelCharge(): void {
    this.resetPointerAndChargeState(true);
  }

  /** Enable or suspend gameplay keyboard/hotkey handling (e.g. false in Lobby, Pause, Armory, Draft, MatchOver). */
  public setGameplayActive(active: boolean): void {
    const next = Boolean(active);
    if (this.gameplayActive === next) {
      return;
    }
    this.gameplayActive = next;
    if (!next) {
      this.keysHeld.clear();
      this.cancelCharge();
    }
  }

  /** Sync external HUD camera-mode changes so pressing V or holding RMB always toggles cleanly. */
  public syncFirstPerson(active: boolean): void {
    this.firstPersonToggled = active;
    if (!active) {
      this.rmbZoomActive = false;
    }
    this.lastEffectiveFirstPerson = this.isFirstPersonActive();
  }

  /** Configure whether the local player can move, fire, or is in drone/spectator mode. */
  public setCanAct(
    canMove: boolean,
    canFire: boolean,
    isDroneMode: boolean,
  ): void {
    const enteringDrone = isDroneMode && !this.isDroneMode;
    this.canMove = canMove;
    this.canFire = canFire;
    this.isDroneMode = isDroneMode;

    if (enteringDrone) {
      this.exitPointerLock();
      this.cancelCharge();
    }
    if (!this.canFire && this.chargeActive) {
      this.clearChargeState();
      if (this.lmbHeld) {
        this.lmbChargeCancelled = true;
      }
    }
    if (!this.canMove && !this.canFire && this.rmbZoomActive) {
      this.rmbZoomActive = false;
      this.syncEffectiveFirstPerson(true);
    }
    if (!this.canMove || this.isDroneMode) {
      this.jumpQueued = false;
      this.backflipQueued = false;
      this.spaceTapCooldownSec = 0;
    }
  }

  /** Provide terrain meshes used for Drone Recon click-to-aim & ping raycasting. */
  public setRaycastTargets(meshes: readonly THREE.Object3D[]): void {
    this.raycastTargets = meshes;
  }

  /** Sync currently selected gadget so utility gadgets, Gale Scatter, and Seeker Firefly trigger appropriately. */
  public setSelectedGadget(gadgetId: GadgetId): void {
    if (this.selectedGadget !== gadgetId && this.chargeActive) {
      this.clearChargeState();
      if (this.lmbHeld) {
        this.lmbChargeCancelled = true;
      }
    }
    this.selectedGadget = gadgetId;
  }

  /** Sync whether Seeker Firefly currently has an active Drone GPS lock (enables instant-click fire). */
  public setSeekerLocked(locked: boolean): void {
    this.seekerLocked = Boolean(locked);
  }

  /** Sync current aim yaw/pitch (e.g., when starting a new turn or after Drone click auto-aim). */
  public setAim(yaw: number, pitch: number): void {
    if (Number.isFinite(yaw)) {
      this.yaw = yaw;
    }
    if (Number.isFinite(pitch)) {
      this.pitch = clamp(pitch, MIN_PITCH, MAX_PITCH);
    }
  }

  /** Attach or replace the drone camera orbit handler. */
  public setDroneOrbitHandler(handler: DroneOrbitHandler | null): void {
    this.droneOrbitHandler = handler;
  }

  /** Advance hold-to-charge sweep, keyboard power dial, Q/E turning, double-tap Space timer, and return movement/aim snapshot. */
  public update(dtSec: number): MovementInput {
    const safeDt = Number.isFinite(dtSec)
      ? Math.max(0, Math.min(dtSec, 0.25))
      : 0;

    if (this.spaceTapCooldownSec > 0) {
      this.spaceTapCooldownSec = Math.max(0, this.spaceTapCooldownSec - safeDt);
    }
    if (this.wheelAdjustTimerSec > 0) {
      this.wheelAdjustTimerSec = Math.max(0, this.wheelAdjustTimerSec - safeDt);
      if (this.wheelAdjustTimerSec <= 0) {
        this.wheelAdjustDir = 0;
      }
    }

    // Smooth Q (left) / E (right) keyboard camera turning (only when not rebound to a gameplay action)
    const canTurnQ = !this.isCodeBound("KeyQ");
    const canTurnE = !this.isCodeBound("KeyE");
    const turnDir =
      (canTurnQ && this.keysHeld.has("KeyQ") ? 1 : 0) -
      (canTurnE && this.keysHeld.has("KeyE") ? 1 : 0);
    if (turnDir !== 0 && safeDt > 0) {
      if (this.isDroneMode) {
        this.droneOrbitHandler?.(turnDir * KEY_TURN_SPEED_RAD * safeDt, 0, 0);
      } else if (this.canMove || this.canFire) {
        const sensMult = this.isFirstPersonActive()
          ? VISOR_AIM_SENSITIVITY_MULT
          : 1.0;
        this.yaw += turnDir * KEY_TURN_SPEED_RAD * sensMult * safeDt;
      }
    }

    let distanceAdjustDir: -1 | 0 | 1 = 0;

    if (this.canFire && this.isDroneMode && safeDt > 0) {
      // Tactical Drone Recon shot fine-tuning: Move Left/Right yaw, Move Forward/Back pitch, Up/Down or [/] or +/- power
      const fineYawDir =
        (this.keysHeld.has(this.keybinds.moveLeft) || this.keysHeld.has("ArrowLeft") ? 1 : 0) -
        (this.keysHeld.has(this.keybinds.moveRight) || this.keysHeld.has("ArrowRight") ? 1 : 0);
      if (fineYawDir !== 0) {
        this.yaw += fineYawDir * DRONE_FINE_YAW_RATE * safeDt;
      }

      const finePitchDir =
        (this.keysHeld.has(this.keybinds.moveForward) ? 1 : 0) -
        (this.keysHeld.has(this.keybinds.moveBack) ? 1 : 0);
      if (finePitchDir !== 0) {
        this.pitch = clamp(
          this.pitch + finePitchDir * DRONE_FINE_PITCH_RATE * safeDt,
          MIN_PITCH,
          MAX_PITCH,
        );
      }

      if (!isInstantFireGadget(this.selectedGadget)) {
        const incHeld =
          this.keysHeld.has("ArrowUp") ||
          this.keysHeld.has("Equal") ||
          this.keysHeld.has("NumpadAdd") ||
          this.keysHeld.has("BracketRight");
        const decHeld =
          this.keysHeld.has("ArrowDown") ||
          this.keysHeld.has("Minus") ||
          this.keysHeld.has("NumpadSubtract") ||
          this.keysHeld.has("BracketLeft");
        if (incHeld && !decHeld) {
          distanceAdjustDir = 1;
          this.aimPower = clamp(
            this.aimPower + DRONE_FINE_POWER_RATE * safeDt,
            MIN_AIM_POWER,
            MAX_AIM_POWER,
          );
        } else if (decHeld && !incHeld) {
          distanceAdjustDir = -1;
          this.aimPower = clamp(
            this.aimPower - DRONE_FINE_POWER_RATE * safeDt,
            MIN_AIM_POWER,
            MAX_AIM_POWER,
          );
        }
      }
    } else if (
      this.canFire &&
      !this.isDroneMode &&
      !isInstantFireGadget(this.selectedGadget)
    ) {
      const usesChargeMeter = isChargeFireGadget(
        this.selectedGadget,
        this.seekerLocked,
      );

      // 1. Unified Charge-to-Notch sweep (active from locked LMB, stationary unlocked LMB >= 0.10s, Enter/R, or HUD hold)
      if (this.chargeActive) {
        if (!usesChargeMeter) {
          this.clearChargeState();
        } else {
          this.advanceChargeSweep(safeDt);
          distanceAdjustDir = this.chargeDir;
        }
      } else if (
        usesChargeMeter &&
        this.lmbHeld &&
        !this.lmbStartedLocked &&
        !this.lmbChargeCancelled &&
        !this.lmbActionConsumed
      ) {
        // Unlocked stillness guard: orbiting by dragging >= DRAG_THRESHOLD_PX never charges
        if (this.pointerDragDist < DRAG_THRESHOLD_PX && safeDt > 0) {
          this.lmbHoldSec += safeDt;
          if (this.lmbHoldSec >= UNLOCKED_CHARGE_HOLD_SEC) {
            const excessDt = this.lmbHoldSec - UNLOCKED_CHARGE_HOLD_SEC;
            this.beginCharge("lmb");
            this.advanceChargeSweep(excessDt);
            distanceAdjustDir = this.chargeDir;
          }
        }
      }

      // 2. Trackpad-friendly keyboard power dial keys ([ / ] and - / +) for Target Notch
      if (!this.chargeActive && safeDt > 0) {
        const incHeld =
          this.keysHeld.has("BracketRight") ||
          this.keysHeld.has("Equal") ||
          this.keysHeld.has("NumpadAdd");
        const decHeld =
          this.keysHeld.has("BracketLeft") ||
          this.keysHeld.has("Minus") ||
          this.keysHeld.has("NumpadSubtract");
        if (incHeld && !decHeld) {
          distanceAdjustDir = 1;
          this.aimPower = clamp(
            this.aimPower + POWER_ADJUST_RATE * safeDt,
            MIN_AIM_POWER,
            MAX_AIM_POWER,
          );
        } else if (decHeld && !incHeld) {
          distanceAdjustDir = -1;
          this.aimPower = clamp(
            this.aimPower - POWER_ADJUST_RATE * safeDt,
            MIN_AIM_POWER,
            MAX_AIM_POWER,
          );
        }
      }

      // 3. Brief HUD/audio indicator after Scroll Wheel notch adjustments
      if (distanceAdjustDir === 0 && this.wheelAdjustDir !== 0) {
        distanceAdjustDir = this.wheelAdjustDir;
      }
    } else if (this.chargeActive) {
      this.clearChargeState();
    }

    const dialing = this.chargeActive || distanceAdjustDir !== 0;

    let forward = 0;
    let right = 0;
    let jumpPressed = false;
    let backflipPressed = false;
    let glideHeld = false;

    if (this.canMove && !this.isDroneMode) {
      if (
        this.keysHeld.has(this.keybinds.moveForward) ||
        this.keysHeld.has("ArrowUp")
      ) {
        forward += 1;
      }
      if (
        this.keysHeld.has(this.keybinds.moveBack) ||
        this.keysHeld.has("ArrowDown")
      ) {
        forward -= 1;
      }
      if (
        this.keysHeld.has(this.keybinds.moveRight) ||
        this.keysHeld.has("ArrowRight")
      ) {
        right += 1;
      }
      if (
        this.keysHeld.has(this.keybinds.moveLeft) ||
        this.keysHeld.has("ArrowLeft")
      ) {
        right -= 1;
      }
      jumpPressed = this.jumpQueued;
      backflipPressed = this.backflipQueued;
      this.jumpQueued = false;
      this.backflipQueued = false;
      glideHeld = this.keysHeld.has(this.keybinds.jump);
    } else {
      this.jumpQueued = false;
      this.backflipQueued = false;
    }

    const effectiveChargePower = this.chargeActive
      ? this.chargePower
      : this.aimPower;
    const inSweetSpot =
      this.chargeActive &&
      Math.abs(this.chargePower - this.aimPower) <= PERFECT_LAUNCH_TOLERANCE;

    return {
      forward,
      right,
      jumpPressed,
      backflipPressed,
      glideHeld,
      yaw: this.yaw,
      pitch: this.pitch,
      aimPower: this.aimPower,
      distanceAdjustDir,
      charging: dialing,
      chargePower: effectiveChargePower,
      lmbCharging: this.chargeActive,
      inSweetSpot,
      rmbZooming: this.rmbZoomActive,
    };
  }

  /** Detach all canvas, window, and document event listeners cleanly. */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    this.exitPointerLock();

    this.canvas.removeEventListener("mousedown", this.onCanvasMouseDownBound);
    this.canvas.removeEventListener("wheel", this.onCanvasWheelBound);
    this.canvas.removeEventListener(
      "contextmenu",
      this.onCanvasContextMenuBound,
    );

    if (this.globalTarget) {
      this.globalTarget.removeEventListener(
        "keydown",
        this.onWindowKeyDownBound,
      );
      this.globalTarget.removeEventListener("keyup", this.onWindowKeyUpBound);
      this.globalTarget.removeEventListener(
        "mousemove",
        this.onPointerMoveBound,
      );
      this.globalTarget.removeEventListener(
        "mouseup",
        this.onWindowMouseUpBound,
      );
      this.globalTarget.removeEventListener("blur", this.onWindowBlurBound);
    } else {
      this.canvas.removeEventListener("mousemove", this.onPointerMoveBound);
      this.canvas.removeEventListener("mouseup", this.onWindowMouseUpBound);
    }

    if (this.docTarget) {
      this.docTarget.removeEventListener(
        "pointerlockchange",
        this.onPointerLockChangeBound,
      );
      this.docTarget.removeEventListener(
        "visibilitychange",
        this.onVisibilityChangeBound,
      );
    }

    this.keysHeld.clear();
    this.raycastTargets = [];
    this.resetPointerAndChargeState(false);
    this.mmbHeld = false;
    this.jumpQueued = false;
    this.backflipQueued = false;
    this.spaceTapCooldownSec = 0;
    this.wheelAdjustDir = 0;
    this.wheelAdjustTimerSec = 0;
  }

  private resetPointerAndChargeState(emitFirstPersonSync: boolean): void {
    this.clearChargeState();
    this.lmbHeld = false;
    this.lmbStartedLocked = false;
    this.lmbHoldSec = 0;
    this.lmbChargeCancelled = false;
    this.lmbActionConsumed = false;
    this.rmbHeld = false;
    if (this.rmbZoomActive) {
      this.rmbZoomActive = false;
      if (emitFirstPersonSync) {
        this.syncEffectiveFirstPerson(true);
      }
    }
  }

  private beginCharge(
    source: "lmb" | "key" | "ui",
    keyCode: string | null = null,
  ): void {
    this.chargeActive = true;
    this.chargeSource = source;
    this.chargeKeyCode = keyCode;
    this.chargePower = MIN_AIM_POWER;
    this.chargeDir = 1;
    if (!this.disposed) {
      this.callbacks.onChargeStart?.(this.selectedGadget);
    }
  }

  private clearChargeState(): void {
    this.chargeActive = false;
    this.chargeSource = null;
    this.chargeKeyCode = null;
    this.chargePower = this.aimPower;
    this.chargeDir = 1;
  }

  private advanceChargeSweep(dtSec: number): void {
    if (!this.chargeActive || dtSec <= 0) {
      return;
    }
    let remaining = dtSec * CHARGE_SWEEP_RATE;
    while (remaining > 0) {
      if (this.chargeDir === 1) {
        const toTop = MAX_AIM_POWER - this.chargePower;
        if (remaining >= toTop) {
          this.chargePower = MAX_AIM_POWER;
          this.chargeDir = -1;
          remaining -= toTop;
        } else {
          this.chargePower += remaining;
          remaining = 0;
        }
      } else {
        const toBottom = this.chargePower - MIN_AIM_POWER;
        if (remaining >= toBottom) {
          this.chargePower = MIN_AIM_POWER;
          this.chargeDir = 1;
          remaining -= toBottom;
        } else {
          this.chargePower -= remaining;
          remaining = 0;
        }
      }
    }
    this.chargePower = clamp(this.chargePower, MIN_AIM_POWER, MAX_AIM_POWER);
  }

  private releaseChargeAndFire(): void {
    if (!this.chargeActive) {
      return;
    }
    const releasePower = clamp(this.chargePower, MIN_AIM_POWER, MAX_AIM_POWER);
    const perfectLaunch =
      Math.abs(releasePower - this.aimPower) <= PERFECT_LAUNCH_TOLERANCE;
    this.clearChargeState();
    if (!this.disposed && this.canFire && !this.isDroneMode) {
      this.callbacks.onFire(releasePower, perfectLaunch);
    }
  }

  private syncEffectiveFirstPerson(emit: boolean): void {
    const next = this.isFirstPersonActive();
    if (next !== this.lastEffectiveFirstPerson) {
      this.lastEffectiveFirstPerson = next;
      if (emit && !this.disposed) {
        this.callbacks.onFirstPersonChange(next);
      }
    }
  }

  private fireCurrentGadget(): void {
    if (this.disposed || !this.canFire) {
      return;
    }
    if (isUtilityGadget(this.selectedGadget)) {
      this.callbacks.onUtility();
    } else if (this.selectedGadget === "quake_club") {
      this.callbacks.onFire(MAX_AIM_POWER, false);
    } else {
      this.callbacks.onFire(
        clamp(this.aimPower, MIN_AIM_POWER, MAX_AIM_POWER),
        false,
      );
    }
  }

  private isCodeBound(code: string): boolean {
    for (const action of BINDABLE_ACTIONS) {
      if (this.keybinds[action] === code) {
        return true;
      }
    }
    return false;
  }

  private hasDirectionalMoveHeld(): boolean {
    return (
      this.keysHeld.has(this.keybinds.moveForward) ||
      this.keysHeld.has(this.keybinds.moveBack) ||
      this.keysHeld.has(this.keybinds.moveLeft) ||
      this.keysHeld.has(this.keybinds.moveRight) ||
      this.keysHeld.has("ArrowUp") ||
      this.keysHeld.has("ArrowDown") ||
      this.keysHeld.has("ArrowLeft") ||
      this.keysHeld.has("ArrowRight")
    );
  }

  private requestPointerLockSafe(): void {
    if (typeof this.canvas.requestPointerLock !== "function") {
      return;
    }
    try {
      const maybePromise = this.canvas.requestPointerLock();
      if (
        maybePromise &&
        typeof (maybePromise as Promise<void>).catch === "function"
      ) {
        void (maybePromise as Promise<void>).catch(() => undefined);
      }
    } catch {
      // Ignore pointer lock rejection in restricted/headless contexts
    }
  }

  private handlePointerLockChange(): void {
    if (this.disposed) {
      return;
    }
    const locked = this.isPointerLocked();
    if (!locked) {
      // Exiting Pointer Lock (e.g. via Escape, which browsers intercept before keydown)
      // cancels an active locked LMB charge cleanly while leaving dialed aimPower intact.
      if (this.chargeActive && this.chargeSource === "lmb" && this.lmbStartedLocked) {
        this.clearChargeState();
        if (this.lmbHeld) {
          this.lmbChargeCancelled = true;
        }
      }
      return;
    }

    // Keep lmbStartedLocked = false when Pointer Lock resolves mid-press so dragging across
    // acquisition still counts as an orbit drag (never misfiring on mouseup); stationary holds
    // still promote smoothly into Charge-to-Notch after UNLOCKED_CHARGE_HOLD_SEC.
  }

  private handleContextMenu(event: Event): void {
    event.preventDefault();
  }

  private handleCanvasMouseDown(event: Event): void {
    if (this.disposed || !this.gameplayActive) {
      return;
    }
    const mouse = event as MouseEvent;
    const button = typeof mouse.button === "number" ? mouse.button : 0;
    const cx = typeof mouse.clientX === "number" ? mouse.clientX : 0;
    const cy = typeof mouse.clientY === "number" ? mouse.clientY : 0;

    this.pointerLastX = cx;
    this.pointerLastY = cy;
    this.pointerDownX = cx;
    this.pointerDownY = cy;
    this.pointerDragDist = 0;
    const startedLocked = this.isPointerLocked();

    if (
      button === 1 &&
      !this.isDroneMode &&
      typeof mouse.preventDefault === "function"
    ) {
      mouse.preventDefault();
    }

    // Non-blocking Pointer Lock request on canvas click — never swallows fire or visor zoom!
    if (
      (button === 0 || button === 1 || button === 2) &&
      !startedLocked &&
      (this.canMove || this.canFire) &&
      !this.isDroneMode
    ) {
      this.requestPointerLockSafe();
    }

    // Right-Click: cancel active launch charge OR hold to smoothly zoom into Optic Visor
    if (button === 2) {
      this.rmbHeld = true;
      if (
        !this.isDroneMode &&
        (this.chargeActive ||
          (this.lmbHeld &&
            !this.lmbActionConsumed &&
            !this.lmbChargeCancelled &&
            this.canFire &&
            isChargeFireGadget(this.selectedGadget, this.seekerLocked)))
      ) {
        this.clearChargeState();
        this.lmbChargeCancelled = true;
        this.lmbHoldSec = 0;
        return;
      }
      if (!this.isDroneMode && (this.canMove || this.canFire)) {
        this.rmbZoomActive = true;
        this.syncEffectiveFirstPerson(true);
      }
      return;
    }

    // Middle-Click: toggle High-Lob vs Flat-Shot arc mode (when on turn)
    if (button === 1) {
      this.mmbHeld = true;
      if (this.canFire) {
        if (this.chargeActive) {
          this.clearChargeState();
          if (this.lmbHeld) {
            this.lmbChargeCancelled = true;
          }
        }
        this.callbacks.onToggleArcMode?.();
      }
      return;
    }

    if (button !== 0) {
      return;
    }

    this.lmbHeld = true;
    this.lmbStartedLocked = startedLocked;
    this.lmbHoldSec = 0;
    this.lmbChargeCancelled = false;
    this.lmbActionConsumed = false;

    if (this.canFire && !this.isDroneMode && startedLocked) {
      if (!isChargeFireGadget(this.selectedGadget, this.seekerLocked)) {
        // Instant-fire gadgets (utilities, Gale Scatter, GPS-locked Seeker Firefly) trigger immediately
        this.lmbActionConsumed = true;
        this.fireCurrentGadget();
      } else {
        // Ballistic gadgets immediately start smooth Charge-to-Notch sweep from MIN_AIM_POWER
        this.beginCharge("lmb");
      }
    }
  }

  private handlePointerMove(event: Event): void {
    if (this.disposed || !this.gameplayActive) {
      return;
    }
    const mouse = event as MouseEvent;
    const locked = this.isPointerLocked();
    const dragging = this.lmbHeld || this.rmbHeld || this.mmbHeld;

    if (!locked && !dragging) {
      if (
        typeof mouse.clientX === "number" &&
        typeof mouse.clientY === "number"
      ) {
        this.pointerLastX = mouse.clientX;
        this.pointerLastY = mouse.clientY;
      }
      return;
    }

    let dx = 0;
    let dy = 0;
    if (
      locked &&
      typeof mouse.movementX === "number" &&
      typeof mouse.movementY === "number"
    ) {
      dx = clamp(mouse.movementX, -MAX_LOCKED_DELTA_PX, MAX_LOCKED_DELTA_PX);
      dy = clamp(mouse.movementY, -MAX_LOCKED_DELTA_PX, MAX_LOCKED_DELTA_PX);
      if (dragging && !this.lmbStartedLocked) {
        this.pointerDragDist += Math.hypot(dx, dy);
      }
    } else if (
      typeof mouse.clientX === "number" &&
      typeof mouse.clientY === "number"
    ) {
      const rawDx = mouse.clientX - this.pointerLastX;
      const rawDy = mouse.clientY - this.pointerLastY;
      this.pointerLastX = mouse.clientX;
      this.pointerLastY = mouse.clientY;
      if (dragging) {
        this.pointerDragDist += Math.hypot(rawDx, rawDy);
      }
      dx = clamp(rawDx, -MAX_UNLOCKED_DELTA_PX, MAX_UNLOCKED_DELTA_PX);
      dy = clamp(rawDy, -MAX_UNLOCKED_DELTA_PX, MAX_UNLOCKED_DELTA_PX);
    }

    if (dx === 0 && dy === 0) {
      return;
    }

    if (this.isDroneMode) {
      const orbitSens = DRONE_ORBIT_SENSITIVITY * this.sensitivityMult;
      this.droneOrbitHandler?.(
        -dx * orbitSens,
        (this.invertY ? -dy : dy) * orbitSens,
        0,
      );
      return;
    }

    // Freeze unlocked drag-orbit while actively sweeping a launch charge so aim doesn't drift off target
    if (!locked && this.chargeActive) {
      return;
    }

    const sens =
      AIM_SENSITIVITY *
      this.sensitivityMult *
      (this.isFirstPersonActive() ? VISOR_AIM_SENSITIVITY_MULT : 1.0);
    const pitchDelta = this.invertY ? dy * sens : -dy * sens;
    this.yaw -= dx * sens;
    this.pitch = clamp(this.pitch + pitchDelta, MIN_PITCH, MAX_PITCH);
  }

  private handleWindowMouseUp(event: Event): void {
    if (this.disposed) {
      return;
    }
    const mouse = event as MouseEvent;
    const button = typeof mouse.button === "number" ? mouse.button : 0;

    if (button === 2 && this.rmbHeld) {
      this.rmbHeld = false;
      if (this.rmbZoomActive) {
        this.rmbZoomActive = false;
        this.syncEffectiveFirstPerson(true);
      }
      return;
    }

    if (button === 1) {
      this.mmbHeld = false;
      return;
    }

    if (button !== 0 || !this.lmbHeld) {
      return;
    }

    const wasChargingLmb = this.chargeActive && this.chargeSource === "lmb";
    const wasCancelled = this.lmbChargeCancelled;
    const wasConsumed = this.lmbActionConsumed;
    const startedLocked = this.lmbStartedLocked;
    this.lmbHeld = false;
    this.lmbStartedLocked = false;
    this.lmbHoldSec = 0;
    this.lmbChargeCancelled = false;
    this.lmbActionConsumed = false;

    const cx =
      typeof mouse.clientX === "number" ? mouse.clientX : this.pointerDownX;
    const cy =
      typeof mouse.clientY === "number" ? mouse.clientY : this.pointerDownY;
    const totalMove = Math.max(
      this.pointerDragDist,
      Math.hypot(cx - this.pointerDownX, cy - this.pointerDownY),
    );

    if (this.isDroneMode) {
      if (wasChargingLmb) {
        this.clearChargeState();
      }
      if (this.gameplayActive && totalMove < DRAG_THRESHOLD_PX) {
        this.tryDronePingRaycast(cx, cy);
      }
      return;
    }

    if (!this.gameplayActive || !this.canFire || wasConsumed || wasCancelled) {
      if (wasChargingLmb) {
        this.clearChargeState();
      }
      return;
    }

    if (wasChargingLmb) {
      this.releaseChargeAndFire();
      return;
    }

    // Unlocked clean click on instant-fire gadgets (utilities, Gale Scatter, GPS-locked Seeker Firefly)
    if (
      !isChargeFireGadget(this.selectedGadget, this.seekerLocked) &&
      (startedLocked || totalMove < DRAG_THRESHOLD_PX)
    ) {
      this.fireCurrentGadget();
    }
  }

  private handleCanvasWheel(event: Event): void {
    if (this.disposed || !this.gameplayActive) {
      return;
    }
    const wheel = event as WheelEvent;
    const deltaY = typeof wheel.deltaY === "number" ? wheel.deltaY : 0;
    if (deltaY === 0) {
      return;
    }

    if (this.isDroneMode) {
      if (typeof wheel.preventDefault === "function") {
        wheel.preventDefault();
      }
      this.droneOrbitHandler?.(0, 0, Math.sign(deltaY) * 1.8);
      return;
    }

    if (this.canFire && !isInstantFireGadget(this.selectedGadget)) {
      if (typeof wheel.preventDefault === "function") {
        wheel.preventDefault();
      }
      if (!this.chargeActive) {
        const dir: -1 | 1 = deltaY < 0 ? 1 : -1;
        this.aimPower = clamp(
          this.aimPower + dir * WHEEL_POWER_STEP,
          MIN_AIM_POWER,
          MAX_AIM_POWER,
        );
        this.wheelAdjustDir = dir;
        this.wheelAdjustTimerSec = WHEEL_FEEDBACK_DURATION_SEC;
      }
    }
  }

  private handleKeyDown(event: Event): void {
    if (this.disposed || isEditableTarget(event.target)) {
      return;
    }
    const key = event as KeyboardEvent;
    if (key.ctrlKey || key.metaKey || key.altKey) {
      return;
    }
    if (!this.gameplayActive) {
      return;
    }
    const code = typeof key.code === "string" ? key.code : "";
    if (!code) {
      return;
    }

    if (code === this.keybinds.toggleDrone) {
      if (typeof key.preventDefault === "function") {
        key.preventDefault();
      }
      if (!key.repeat) {
        this.callbacks.onToggleDrone();
      }
      return;
    }

    if (
      (code === this.keybinds.jump ||
        code === "Space" ||
        code === "ArrowUp" ||
        code === "ArrowDown" ||
        code === "ArrowLeft" ||
        code === "ArrowRight") &&
      (this.canMove || this.canFire) &&
      typeof key.preventDefault === "function"
    ) {
      key.preventDefault();
    }

    if (
      code === this.keybinds.fire &&
      this.canFire &&
      typeof key.preventDefault === "function"
    ) {
      key.preventDefault();
    }

    this.keysHeld.add(code);

    if (key.repeat) {
      return;
    }

    if (code === "Escape") {
      if (this.chargeActive) {
        if (typeof key.preventDefault === "function") {
          key.preventDefault();
        }
        this.clearChargeState();
        if (this.lmbHeld) {
          this.lmbChargeCancelled = true;
        }
      }
      return;
    }

    if (code === this.keybinds.jump) {
      if (this.isDroneMode) {
        if (this.canFire && this.selectedGadget === "seeker_firefly") {
          this.fireCurrentGadget();
        }
        return;
      }
      if (this.canMove) {
        if (this.spaceTapCooldownSec > 0 && !this.hasDirectionalMoveHeld()) {
          this.backflipQueued = true;
          this.jumpQueued = false;
          this.spaceTapCooldownSec = 0;
        } else {
          this.jumpQueued = true;
          this.spaceTapCooldownSec = DOUBLE_TAP_SPACE_WINDOW_SEC;
        }
      }
      return;
    }

    if (
      code === this.keybinds.fire ||
      (code === "KeyR" && !this.isCodeBound("KeyR"))
    ) {
      if (!this.canFire) {
        return;
      }
      if (this.isDroneMode) {
        if (this.selectedGadget === "seeker_firefly") {
          this.fireCurrentGadget();
        }
        return;
      }
      if (!isChargeFireGadget(this.selectedGadget, this.seekerLocked)) {
        this.fireCurrentGadget();
      } else if (!this.chargeActive) {
        this.beginCharge("key", code);
      }
      return;
    }

    if (
      code === this.keybinds.toggleArc ||
      (code === "KeyC" && !this.isCodeBound("KeyC"))
    ) {
      if (this.canFire) {
        if (this.chargeActive) {
          this.clearChargeState();
          if (this.lmbHeld) {
            this.lmbChargeCancelled = true;
          }
        }
        this.callbacks.onToggleArcMode?.();
      }
      return;
    }

    if (code === this.keybinds.retreatBurrow || (code === "KeyF" && !this.isCodeBound("KeyF"))) {
      if (this.canMove && !this.isDroneMode) {
        this.callbacks.onRetreatBurrow();
      }
      return;
    }

    if (code === "KeyV" && !this.isCodeBound("KeyV")) {
      if (this.isDroneMode) {
        return;
      }
      this.firstPersonToggled = !this.firstPersonToggled;
      if (!this.firstPersonToggled) {
        this.rmbZoomActive = false;
      }
      this.syncEffectiveFirstPerson(true);
      return;
    }

    const gadgetIdx = DIGIT_TO_INDEX[code];
    if (gadgetIdx !== undefined && !this.isCodeBound(code)) {
      this.callbacks.onSelectGadgetIndex(gadgetIdx);
      return;
    }

    if (code === "KeyX" && !this.isCodeBound("KeyX")) {
      this.callbacks.onDroneNudge({
        x: Math.sin(this.yaw),
        y: 0,
        z: Math.cos(this.yaw),
      });
      return;
    }

    if (code === "KeyG" && !this.isCodeBound("KeyG")) {
      if (this.canFire) {
        if (this.chargeActive) {
          this.clearChargeState();
          if (this.lmbHeld) {
            this.lmbChargeCancelled = true;
          }
        }
        this.callbacks.onUtility();
      }
    }
  }

  private handleKeyUp(event: Event): void {
    if (this.disposed) {
      return;
    }
    const key = event as KeyboardEvent;
    const code = typeof key.code === "string" ? key.code : "";
    if (!code) {
      return;
    }

    this.keysHeld.delete(code);

    if (
      this.chargeActive &&
      this.chargeSource === "key" &&
      this.chargeKeyCode === code
    ) {
      this.releaseChargeAndFire();
    }
  }

  private handleWindowBlur(): void {
    this.keysHeld.clear();
    this.resetPointerAndChargeState(true);
    this.mmbHeld = false;
    this.jumpQueued = false;
    this.backflipQueued = false;
    this.spaceTapCooldownSec = 0;
    this.wheelAdjustDir = 0;
    this.wheelAdjustTimerSec = 0;
  }

  private tryDronePingRaycast(clientX: number, clientY: number): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }

    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.ndc.set(ndcX, ndcY);

    this.raycaster.setFromCamera(this.ndc, this.camera);
    const hits =
      this.raycastTargets.length > 0
        ? this.raycaster.intersectObjects(
            this.raycastTargets as THREE.Object3D[],
            true,
          )
        : [];
    const firstHit = hits[0];
    const hitPoint: Vec3 | null = firstHit
      ? {
          x: firstHit.point.x,
          y: firstHit.point.y,
          z: firstHit.point.z,
        }
      : null;
    const rayOrigin: Vec3 = {
      x: this.raycaster.ray.origin.x,
      y: this.raycaster.ray.origin.y,
      z: this.raycaster.ray.origin.z,
    };
    const rayDir: Vec3 = {
      x: this.raycaster.ray.direction.x,
      y: this.raycaster.ray.direction.y,
      z: this.raycaster.ray.direction.z,
    };
    this.callbacks.onDronePing(hitPoint, rayOrigin, rayDir);
  }
}
