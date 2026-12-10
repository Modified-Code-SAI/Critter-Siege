import { clamp, isUtilityGadget } from "@critter/shared";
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
  onSelectGadgetIndex: (index: number) => void;
  onToggleOverviewZoom: () => void;
  onCursorAim?: (clientX: number, clientY: number) => void;
  onToggleArcMode?: () => void;
  onChargeStart?: (gadgetId: GadgetId) => void;
  onTapFireHint?: () => void;
  /** Optional tactile audio/haptic callback fired whenever Hold-to-Stretch peaks at 100% (`true`) or bottoms at 15% (`false`). */
  onChargeTurnaround?: (isHighPeak: boolean) => void;
}

/** Per-frame polled movement, aim, backflip, and Hold-to-Stretch charge snapshot. */
export interface MovementInput {
  forward: number;
  right: number;
  jumpPressed: boolean;
  backflipPressed: boolean;
  glideHeld: boolean;
  yaw: number;
  pitch: number;
  /** Active launch power while stretching (`chargePower`) or `DEFAULT_AIM_POWER` when idle. */
  aimPower: number;
  distanceAdjustDir: -1 | 0 | 1;
  charging: boolean;
  /** Live sweeping launch power while holding Fire; equals `aimPower` when idle. */
  chargePower: number;
  /** True whenever actively stretching a ballistic shot (via LMB, Enter/R, Gamepad RT, or HUD HOLD TO FIRE). */
  lmbCharging: boolean;
  /** Legacy compatibility field (always false — Gold Notch sweet spot removed). */
  inSweetSpot: boolean;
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

/** Structural subset of Document required by InputController for visibility events. */
export interface InputDocumentTarget {
  readonly hidden?: boolean;
  readonly visibilityState?: string;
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

/** Callback for orbiting/zooming the Tabletop or Spectator camera smoothly. */
export type TabletopOrbitHandler = (
  deltaYaw: number,
  deltaPitch: number,
  deltaZoom: number,
) => void;

export const MIN_AIM_POWER = 0.15;
export const MAX_AIM_POWER = 1.0;
export const DEFAULT_AIM_POWER = 0.58;
export const CHARGE_SWEEP_RATE = 0.38;
export const OPTIC_VISOR_SWEEP_MULT = 0.7;
export const MIN_BALLISTIC_RELEASE_SEC = 0.09;
export const CHARGE_PEAK_DWELL_SEC = 0.095;

const MIN_PITCH = -0.85;
const MAX_PITCH = 1.15;

const KEY_ORBIT_SPEED_RAD = 2.15;
const TABLETOP_ORBIT_SENSITIVITY = 0.0065;
const DOUBLE_TAP_SPACE_WINDOW_SEC = 0.28;
const LMB_TURN_BUFFER_SEC = 0.18;
const MAX_MOUSE_DELTA_PX = 48;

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

/** Returns true for gadgets that fire immediately on click (utilities, Gale Scatter, and fixed-speed Seeker Firefly). */
export function isInstantFireGadget(gadgetId: GadgetId): boolean {
  return (
    isUtilityGadget(gadgetId) ||
    gadgetId === "quake_club" ||
    gadgetId === "seeker_firefly"
  );
}

/**
 * Returns true for variable-range ballistic gadgets that use Hold-to-Stretch firing
 * (all artillery & Overdrive weapons except instant utilities, Gale Scatter, and Seeker Firefly).
 */
export function isChargeFireGadget(
  gadgetId: GadgetId,
  _seekerLocked = false,
): boolean {
  return !isInstantFireGadget(gadgetId);
}

/**
 * Unified Tabletop keyboard & mouse controller for Critter Siege (zero Pointer Lock):
 * - Cursor stays visible at all times. Moving the mouse over the canvas steers aim via
 *   `onCursorAim` both while idle AND live mid-stretch (frozen while holding HUD `ui` FIRE
 *   or right-dragging to orbit, and ignoring non-canvas HUD hover when idle).
 * - Left-Click fires instant gadgets immediately, or begins Hold-to-Stretch immediately on
 *   ballistic gadgets (with a `0.09s` accidental-tap guard invoking `onTapFireHint`, `0.095s`
 *   peak/floor turnaround dwell, and `0.18s` turn-start hold buffer).
 * - Right-Click cancels active charge without orbiting, or Right-Drags to orbit the island when idle.
 * - Middle-Click & `C` toggle `FLAT` / `HIGH LOB` cleanly (even mid-stretch without resetting power).
 * - Scroll Wheel zooms the Tabletop camera; `Q`/`E` rotate the camera; `Tab` toggles overview zoom; `Esc` cancels charge.
 */
export class InputController {
  private readonly canvas: InputCanvasTarget;
  private readonly globalTarget: InputGlobalTarget | null;
  private readonly docTarget: InputDocumentTarget | null;
  private readonly callbacks: InputCallbacks;
  private tabletopOrbitHandler: TabletopOrbitHandler | null;

  private readonly keysHeld = new Set<string>();

  private gameplayActive = true;
  private canMove = false;
  private canFire = false;
  private isSpectatorMode = false;
  private selectedGadget: GadgetId = "gale_mortar";
  private seekerLocked = false;
  private steadyCharge = false;

  private yaw = 0;
  private pitch = 0.32;
  private jumpQueued = false;
  private backflipQueued = false;
  private spaceTapCooldownSec = 0;

  private aimPower = DEFAULT_AIM_POWER;

  // Unified Hold-to-Stretch launch state
  private lmbHeld = false;
  private lmbBufferSec = 0;
  private chargeActive = false;
  private chargeSource: "lmb" | "key" | "ui" | null = null;
  private chargeKeyCode: string | null = null;
  private chargePower = DEFAULT_AIM_POWER;
  private chargeDir: 1 | -1 = 1;
  private chargeDwellSec = 0;
  private chargeElapsedSec = 0;
  private lmbChargeCancelled = false;
  private lmbActionConsumed = false;

  private rmbHeld = false;
  private rmbCancelledCharge = false;
  private pointerLastX = 0;
  private pointerLastY = 0;

  private sensitivityMult = 1.0;
  private invertY = false;
  private keybinds: KeybindMap = {
    moveForward: "KeyW",
    moveBack: "KeyS",
    moveLeft: "KeyA",
    moveRight: "KeyD",
    jump: "Space",
    fire: "Enter",
    overviewZoom: "Tab",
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
  private readonly onVisibilityChangeBound: EventListener;

  public constructor(
    canvas: InputCanvasTarget,
    callbacks: InputCallbacks,
    tabletopOrbitHandler?: TabletopOrbitHandler,
    globalTarget?: InputGlobalTarget | null,
    docTarget?: InputDocumentTarget | null,
  ) {
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.tabletopOrbitHandler = tabletopOrbitHandler ?? null;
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
        "visibilitychange",
        this.onVisibilityChangeBound,
      );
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

  /** Adjust manual aim distance power by a delta (used by Gamepad / Touch controls). */
  public adjustAimPower(deltaPower: number): void {
    if (!Number.isFinite(deltaPower) || deltaPower === 0 || this.chargeActive) {
      return;
    }
    this.aimPower = clamp(
      this.aimPower + deltaPower,
      MIN_AIM_POWER,
      MAX_AIM_POWER,
    );
  }

  /** Set orbit/aim sensitivity multiplier (clamped to 0.3..2.5). */
  public setSensitivity(mult: number): void {
    if (Number.isFinite(mult)) {
      this.sensitivityMult = clamp(mult, 0.3, 2.5);
    }
  }

  /** Return the current orbit/aim sensitivity multiplier. */
  public getSensitivity(): number {
    return this.sensitivityMult;
  }

  /** Enable or disable vertical pitch inversion for right-drag camera orbit. */
  public setInvertY(invert: boolean): void {
    this.invertY = Boolean(invert);
  }

  /** Return whether vertical pitch inversion is enabled. */
  public isInvertY(): boolean {
    return this.invertY;
  }

  /** Enable or disable Optic Visor steady Launch Charge (-30% sweep speed). */
  public setSteadyCharge(enabled: boolean): void {
    this.steadyCharge = Boolean(enabled);
  }

  /** Return true when Optic Visor steady Launch Charge slowdown is active. */
  public isSteadyCharge(): boolean {
    return this.steadyCharge;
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
    if (this.isSpectatorMode) {
      const dYaw = Number.isFinite(deltaYaw) ? deltaYaw : 0;
      const dPitch = Number.isFinite(deltaPitch) ? deltaPitch : 0;
      if (dYaw !== 0 || dPitch !== 0) {
        this.tabletopOrbitHandler?.(dYaw, -dPitch, 0);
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

  /** Pure read-only check for whether a ballistic Hold-to-Stretch charge sweep is currently active. */
  public isCharging(): boolean {
    return this.chargeActive;
  }

  /** Return the current charge input source (`"lmb" | "key" | "ui" | null`). */
  public getChargeSource(): "lmb" | "key" | "ui" | null {
    return this.chargeSource;
  }

  /** Return true while the player is actively right-dragging to orbit the Tabletop camera. */
  public isRightDragging(): boolean {
    return this.rmbHeld && !this.rmbCancelledCharge;
  }

  /** Fire the currently selected gadget immediately for automated/tutorial one-click fire. */
  public triggerUiFire(): void {
    this.fireCurrentGadget();
  }

  /**
   * Begin Hold-to-Stretch sweep from the on-screen HUD HOLD TO FIRE button or Gamepad RT.
   * Fires immediately for instant gadgets (utilities, Gale Scatter, Seeker Firefly).
   */
  public startUiFireCharge(): void {
    if (this.disposed || !this.canFire || this.isSpectatorMode) {
      return;
    }
    if (!isChargeFireGadget(this.selectedGadget, this.seekerLocked)) {
      this.fireCurrentGadget();
      return;
    }
    if (!this.chargeActive) {
      this.beginCharge("ui");
    }
  }

  /** Release an active HUD HOLD TO FIRE button charge and fire at the live chargePower. */
  public releaseUiFireCharge(): void {
    if (this.chargeActive && this.chargeSource === "ui") {
      this.releaseChargeAndFire();
    }
  }

  /** Stop any active launch charge cleanly. */
  public cancelCharge(): void {
    this.resetPointerAndChargeState();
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

  /** Configure whether the local player can move, fire, or is in KO spectator drone mode. */
  public setCanAct(
    canMove: boolean,
    canFire: boolean,
    isSpectatorMode: boolean,
  ): void {
    const enteringSpectator = isSpectatorMode && !this.isSpectatorMode;
    this.canMove = canMove;
    this.canFire = canFire;
    this.isSpectatorMode = isSpectatorMode;

    if (enteringSpectator) {
      this.cancelCharge();
    }
    if (!this.canFire && this.chargeActive) {
      this.clearChargeState();
      if (this.lmbHeld) {
        this.lmbChargeCancelled = true;
      }
    }
    if (!this.canMove || this.isSpectatorMode) {
      this.jumpQueued = false;
      this.backflipQueued = false;
      this.spaceTapCooldownSec = 0;
    }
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

  /** Sync whether Seeker Firefly currently has an active GPS homing lock. */
  public setSeekerLocked(locked: boolean): void {
    this.seekerLocked = Boolean(locked);
  }

  /** Sync current aim yaw/pitch (e.g., from Tabletop cursor aim, turn start, or rival pill click). */
  public setAim(yaw: number, pitch: number): void {
    if (Number.isFinite(yaw)) {
      this.yaw = yaw;
    }
    if (Number.isFinite(pitch)) {
      this.pitch = clamp(pitch, MIN_PITCH, MAX_PITCH);
    }
  }

  /** Attach or replace the Tabletop/Spectator camera orbit handler. */
  public setTabletopOrbitHandler(handler: TabletopOrbitHandler | null): void {
    this.tabletopOrbitHandler = handler;
  }

  /** Advance hold-to-stretch charge sweep, Q/E camera orbit, double-tap Space timer, and return movement/aim snapshot. */
  public update(dtSec: number): MovementInput {
    const safeDt = Number.isFinite(dtSec)
      ? Math.max(0, Math.min(dtSec, 0.25))
      : 0;

    if (this.spaceTapCooldownSec > 0) {
      this.spaceTapCooldownSec = Math.max(0, this.spaceTapCooldownSec - safeDt);
    }

    // Smooth Q (left) / E (right) Tabletop camera orbit (works anytime — idle, walking, or charging)
    if (this.gameplayActive && safeDt > 0) {
      const canOrbitQ = !this.isCodeBound("KeyQ");
      const canOrbitE = !this.isCodeBound("KeyE");
      const orbitDir =
        (canOrbitQ && this.keysHeld.has("KeyQ") ? 1 : 0) -
        (canOrbitE && this.keysHeld.has("KeyE") ? 1 : 0);
      if (orbitDir !== 0) {
        this.tabletopOrbitHandler?.(
          orbitDir * KEY_ORBIT_SPEED_RAD * safeDt,
          0,
          0,
        );
      }
    }

    if (this.lmbBufferSec > 0) {
      this.lmbBufferSec = Math.max(0, this.lmbBufferSec - safeDt);
      if (
        this.lmbHeld &&
        !this.lmbChargeCancelled &&
        !this.lmbActionConsumed &&
        !this.chargeActive &&
        this.gameplayActive &&
        this.canFire &&
        !this.isSpectatorMode
      ) {
        this.lmbBufferSec = 0;
        if (isChargeFireGadget(this.selectedGadget, this.seekerLocked)) {
          this.beginCharge("lmb");
        }
      }
    }

    let distanceAdjustDir: -1 | 0 | 1 = 0;

    if (
      this.canFire &&
      !this.isSpectatorMode &&
      !isInstantFireGadget(this.selectedGadget)
    ) {
      const usesChargeMeter = isChargeFireGadget(
        this.selectedGadget,
        this.seekerLocked,
      );
      if (this.chargeActive) {
        if (!usesChargeMeter) {
          this.clearChargeState();
        } else {
          this.advanceChargeSweep(safeDt);
          distanceAdjustDir = this.chargeDir;
        }
      }
    } else if (this.chargeActive) {
      this.clearChargeState();
    }

    let forward = 0;
    let right = 0;
    let jumpPressed = false;
    let backflipPressed = false;
    let glideHeld = false;

    if (this.canMove && !this.isSpectatorMode) {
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

    const effectivePower = this.chargeActive ? this.chargePower : this.aimPower;

    return {
      forward,
      right,
      jumpPressed,
      backflipPressed,
      glideHeld,
      yaw: this.yaw,
      pitch: this.pitch,
      aimPower: effectivePower,
      distanceAdjustDir,
      charging: this.chargeActive,
      chargePower: effectivePower,
      lmbCharging: this.chargeActive,
      inSweetSpot: false,
    };
  }

  /** Detach all canvas, window, and document event listeners cleanly. */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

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
        "visibilitychange",
        this.onVisibilityChangeBound,
      );
    }

    this.keysHeld.clear();
    this.resetPointerAndChargeState();
    this.jumpQueued = false;
    this.backflipQueued = false;
    this.spaceTapCooldownSec = 0;
  }

  private resetPointerAndChargeState(): void {
    this.clearChargeState();
    this.lmbHeld = false;
    this.lmbBufferSec = 0;
    this.lmbChargeCancelled = false;
    this.lmbActionConsumed = false;
    this.rmbHeld = false;
    this.rmbCancelledCharge = false;
  }

  private beginCharge(
    source: "lmb" | "key" | "ui",
    keyCode: string | null = null,
    initialElapsedSec = 0,
  ): void {
    this.chargeActive = true;
    this.chargeSource = source;
    this.chargeKeyCode = keyCode;
    this.chargePower = MIN_AIM_POWER;
    this.chargeDir = 1;
    this.chargeDwellSec = 0;
    this.chargeElapsedSec = Math.max(0, initialElapsedSec);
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
    this.chargeDwellSec = 0;
    this.chargeElapsedSec = 0;
  }

  private advanceChargeSweep(dtSec: number): void {
    if (!this.chargeActive || dtSec <= 0) {
      return;
    }
    this.chargeElapsedSec += dtSec;
    const sweepRate =
      CHARGE_SWEEP_RATE * (this.steadyCharge ? OPTIC_VISOR_SWEEP_MULT : 1.0);
    let remainingSec = dtSec;
    let safety = 0;
    while (remainingSec > 1e-7 && safety < 16) {
      safety += 1;
      // Intentional brief dwell at 100% max / 15% min so max-power releases feel crisp
      if (this.chargeDwellSec > 0) {
        const spentDwell = Math.min(this.chargeDwellSec, remainingSec);
        this.chargeDwellSec -= spentDwell;
        remainingSec -= spentDwell;
        continue;
      }
      const deltaPower = remainingSec * sweepRate;
      if (this.chargeDir === 1) {
        const toTop = MAX_AIM_POWER - this.chargePower;
        if (deltaPower >= toTop) {
          this.chargePower = MAX_AIM_POWER;
          this.chargeDir = -1;
          this.chargeDwellSec = CHARGE_PEAK_DWELL_SEC;
          remainingSec -= toTop / sweepRate;
          if (!this.disposed) {
            this.callbacks.onChargeTurnaround?.(true);
          }
        } else {
          this.chargePower += deltaPower;
          remainingSec = 0;
        }
      } else {
        const toBottom = this.chargePower - MIN_AIM_POWER;
        if (deltaPower >= toBottom) {
          this.chargePower = MIN_AIM_POWER;
          this.chargeDir = 1;
          this.chargeDwellSec = CHARGE_PEAK_DWELL_SEC;
          remainingSec -= toBottom / sweepRate;
          if (!this.disposed) {
            this.callbacks.onChargeTurnaround?.(false);
          }
        } else {
          this.chargePower -= deltaPower;
          remainingSec = 0;
        }
      }
    }
    this.chargePower = clamp(this.chargePower, MIN_AIM_POWER, MAX_AIM_POWER);
  }

  private releaseChargeAndFire(): void {
    if (!this.chargeActive) {
      return;
    }
    if (this.chargeElapsedSec < MIN_BALLISTIC_RELEASE_SEC) {
      this.clearChargeState();
      if (!this.disposed && this.canFire && !this.isSpectatorMode) {
        this.callbacks.onTapFireHint?.();
      }
      return;
    }
    const releasePower = clamp(this.chargePower, MIN_AIM_POWER, MAX_AIM_POWER);
    this.clearChargeState();
    if (!this.disposed && this.canFire && !this.isSpectatorMode) {
      this.callbacks.onFire(releasePower, false);
    }
  }

  private fireCurrentGadget(): void {
    if (this.disposed || !this.canFire || this.isSpectatorMode) {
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

    // Right-Click: cancel active launch charge (ignoring orbit for this press), or begin Right-Drag Tabletop orbit
    if (button === 2) {
      this.rmbHeld = true;
      if (this.chargeActive) {
        this.clearChargeState();
        if (this.lmbHeld) {
          this.lmbChargeCancelled = true;
        }
        this.rmbCancelledCharge = true;
        return;
      }
      this.rmbCancelledCharge = false;
      return;
    }

    // Middle-Click: toggle FLAT / HIGH LOB arc mode cleanly (even mid-stretch!)
    if (button === 1) {
      if (typeof mouse.preventDefault === "function") {
        mouse.preventDefault();
      }
      if (this.canFire && !this.isSpectatorMode) {
        this.callbacks.onToggleArcMode?.();
      }
      return;
    }

    if (button !== 0 || this.isSpectatorMode) {
      return;
    }

    this.lmbHeld = true;
    this.lmbChargeCancelled = false;
    this.lmbActionConsumed = false;

    if (this.canFire) {
      this.lmbBufferSec = 0;
      if (Number.isFinite(cx) && Number.isFinite(cy)) {
        this.callbacks.onCursorAim?.(cx, cy);
      }
      if (!isChargeFireGadget(this.selectedGadget, this.seekerLocked)) {
        // Instant-fire gadgets (utilities, Gale Scatter, Seeker Firefly) trigger immediately
        this.lmbActionConsumed = true;
        this.fireCurrentGadget();
      } else if (!this.chargeActive) {
        // Ballistic gadgets immediately start Hold-to-Stretch sweep from MIN_AIM_POWER
        this.beginCharge("lmb");
      }
    } else {
      // Brief turn-start hold buffer so pressing LMB slightly before turn handoff feels seamless
      this.lmbBufferSec = LMB_TURN_BUFFER_SEC;
    }
  }

  private handlePointerMove(event: Event): void {
    if (this.disposed || !this.gameplayActive) {
      return;
    }
    const mouse = event as MouseEvent;
    if (
      typeof mouse.clientX !== "number" ||
      typeof mouse.clientY !== "number" ||
      !Number.isFinite(mouse.clientX) ||
      !Number.isFinite(mouse.clientY)
    ) {
      return;
    }

    const cx = mouse.clientX;
    const cy = mouse.clientY;
    const rawDx = cx - this.pointerLastX;
    const rawDy = cy - this.pointerLastY;
    this.pointerLastX = cx;
    this.pointerLastY = cy;

    // Right-Drag smoothly orbits the Tabletop / Spectator camera without modifying critter aim
    if (this.rmbHeld && !this.rmbCancelledCharge) {
      const dx = clamp(rawDx, -MAX_MOUSE_DELTA_PX, MAX_MOUSE_DELTA_PX);
      const dy = clamp(rawDy, -MAX_MOUSE_DELTA_PX, MAX_MOUSE_DELTA_PX);
      if (dx !== 0 || dy !== 0) {
        const orbitSens = TABLETOP_ORBIT_SENSITIVITY * this.sensitivityMult;
        this.tabletopOrbitHandler?.(
          -dx * orbitSens,
          (this.invertY ? -dy : dy) * orbitSens,
          0,
        );
      }
      return;
    }

    // Freeze cursor aim while holding the bottom HUD HOLD TO FIRE button, or while KO'd spectating
    if (
      this.isSpectatorMode ||
      this.chargeSource === "ui" ||
      (!this.canFire && !this.canMove)
    ) {
      return;
    }

    // When idle (not actively stretching via LMB/keyboard), ignore hover over non-canvas HUD panels
    const target = event.target as unknown;
    if (
      !this.chargeActive &&
      target !== null &&
      target !== undefined &&
      target !== (this.canvas as unknown)
    ) {
      return;
    }

    this.callbacks.onCursorAim?.(cx, cy);
  }

  private handleWindowMouseUp(event: Event): void {
    if (this.disposed) {
      return;
    }
    const mouse = event as MouseEvent;
    const button = typeof mouse.button === "number" ? mouse.button : 0;

    if (button === 2) {
      this.rmbHeld = false;
      this.rmbCancelledCharge = false;
      return;
    }

    if (button !== 0 || !this.lmbHeld) {
      return;
    }

    const wasChargingLmb = this.chargeActive && this.chargeSource === "lmb";
    const wasCancelled = this.lmbChargeCancelled;
    const wasConsumed = this.lmbActionConsumed;
    this.lmbHeld = false;
    this.lmbBufferSec = 0;
    this.lmbChargeCancelled = false;
    this.lmbActionConsumed = false;

    if (
      !this.gameplayActive ||
      !this.canFire ||
      this.isSpectatorMode ||
      wasConsumed ||
      wasCancelled
    ) {
      if (wasChargingLmb) {
        this.clearChargeState();
      }
      return;
    }

    if (wasChargingLmb) {
      this.releaseChargeAndFire();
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
    if (typeof wheel.preventDefault === "function") {
      wheel.preventDefault();
    }
    this.tabletopOrbitHandler?.(0, 0, Math.sign(deltaY) * 1.8);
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

    if (code === this.keybinds.overviewZoom) {
      if (typeof key.preventDefault === "function") {
        key.preventDefault();
      }
      if (!key.repeat) {
        this.callbacks.onToggleOverviewZoom();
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
      if (this.canMove && !this.isSpectatorMode) {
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
      if (!this.canFire || this.isSpectatorMode) {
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
      if (this.canFire && !this.isSpectatorMode) {
        this.callbacks.onToggleArcMode?.();
      }
      return;
    }

    if (
      code === this.keybinds.retreatBurrow ||
      (code === "KeyF" && !this.isCodeBound("KeyF"))
    ) {
      if (this.canMove && !this.isSpectatorMode) {
        this.callbacks.onRetreatBurrow();
      }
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
      if (this.canFire && !this.isSpectatorMode) {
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
    this.resetPointerAndChargeState();
    this.jumpQueued = false;
    this.backflipQueued = false;
    this.spaceTapCooldownSec = 0;
  }
}
