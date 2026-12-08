import { clamp } from "@critter/shared";

/** Structural subset of the standard GamepadButton API for headless testing. */
export interface GamepadButtonLike {
  readonly pressed: boolean;
  readonly value?: number;
}

/** Structural subset of the standard Gamepad API for headless testing. */
export interface GamepadLike {
  readonly connected: boolean;
  readonly axes: readonly number[];
  readonly buttons: readonly (GamepadButtonLike | undefined)[];
  readonly id?: string;
  readonly index?: number;
}

/** Function returning active connected Gamepads (defaults to navigator.getGamepads). */
export type GamepadProvider = () => readonly (GamepadLike | null | undefined)[];

/** Per-frame polled state produced by {@link GamepadController}. */
export interface GamepadFrameState {
  connected: boolean;
  active: boolean;
  moveForward: number;
  moveRight: number;
  aimDeltaYaw: number;
  aimDeltaPitch: number;
  jumpPressed: boolean;
  backflipPressed: boolean;
  glideHeld: boolean;
  orbitCameraHeld: boolean;
  fireChargeHeld: boolean;
  fireChargeStarted: boolean;
  fireChargeReleased: boolean;
  gadgetCycleDelta: -1 | 0 | 1;
  powerDelta: number;
  toggleArcPressed: boolean;
  retreatBurrowPressed: boolean;
  cancelChargePressed: boolean;
  pausePressed: boolean;
}

const DEFAULT_DEADZONE = 0.16;
const MIN_DEADZONE = 0.05;
const MAX_DEADZONE = 0.35;
const TRIGGER_THRESHOLD = 0.35;
const DOUBLE_TAP_A_WINDOW_SEC = 0.28;
const STICK_AIM_YAW_RATE = 2.6;
const STICK_AIM_PITCH_RATE = 1.9;
const DPAD_PITCH_RATE = 1.15;

// Standard W3C Gamepad mapping indices
const BTN_A = 0;
const BTN_B = 1;
const BTN_Y = 3;
const BTN_LB = 4;
const BTN_RB = 5;
const BTN_LT = 6;
const BTN_RT = 7;
const BTN_START = 9;
const BTN_DPAD_UP = 12;
const BTN_DPAD_DOWN = 13;

function defaultGamepadProvider(): readonly (GamepadLike | null | undefined)[] {
  if (
    typeof navigator === "undefined" ||
    typeof navigator.getGamepads !== "function"
  ) {
    return [];
  }
  try {
    return navigator.getGamepads();
  } catch {
    return [];
  }
}

function isButtonDown(
  pad: GamepadLike,
  index: number,
  analogThreshold = 0.5,
): boolean {
  const btn = pad.buttons[index];
  if (!btn) return false;
  if (typeof btn.value === "number" && Number.isFinite(btn.value)) {
    return btn.pressed || btn.value >= analogThreshold;
  }
  return Boolean(btn.pressed);
}

/** Apply radial deadzone with smooth linear rescaling outside the deadzone radius. */
export function applyRadialDeadzone(
  rawX: number,
  rawY: number,
  deadzone: number,
): { x: number; y: number } {
  const x = Number.isFinite(rawX) ? clamp(rawX, -1, 1) : 0;
  const y = Number.isFinite(rawY) ? clamp(rawY, -1, 1) : 0;
  const dz = clamp(Number.isFinite(deadzone) ? deadzone : DEFAULT_DEADZONE, MIN_DEADZONE, MAX_DEADZONE);
  const mag = Math.hypot(x, y);
  if (mag <= dz || mag <= 1e-6) {
    return { x: 0, y: 0 };
  }
  const scaledMag = clamp((mag - dz) / (1 - dz), 0, 1);
  return {
    x: (x / mag) * scaledMag,
    y: (y / mag) * scaledMag,
  };
}

function createEmptyGamepadFrame(connected = false): GamepadFrameState {
  return {
    connected,
    active: false,
    moveForward: 0,
    moveRight: 0,
    aimDeltaYaw: 0,
    aimDeltaPitch: 0,
    jumpPressed: false,
    backflipPressed: false,
    glideHeld: false,
    orbitCameraHeld: false,
    fireChargeHeld: false,
    fireChargeStarted: false,
    fireChargeReleased: false,
    gadgetCycleDelta: 0,
    powerDelta: 0,
    toggleArcPressed: false,
    retreatBurrowPressed: false,
    cancelChargePressed: false,
    pausePressed: false,
  };
}

/**
 * Pure, testable Gamepad API poller for Critter Siege with configurable radial deadzone,
 * smooth right-stick aiming (or LT + right-stick Tabletop camera orbit), RT hold-to-stretch
 * & release fire, LB/RB gadget cycle, double-tap A backflip, Y Flat/Lob arc toggle,
 * B Retreat Burrow / cancel, and Start Pause.
 */
export class GamepadController {
  private readonly getGamepads: GamepadProvider;
  private deadzone = DEFAULT_DEADZONE;
  private sensitivity = 1.0;
  private invertY = false;

  private prevA = false;
  private prevB = false;
  private prevY = false;
  private prevLB = false;
  private prevRB = false;
  private prevRT = false;
  private prevStart = false;
  private aDoubleTapWindowSec = 0;

  public constructor(getGamepads?: GamepadProvider) {
    this.getGamepads = getGamepads ?? defaultGamepadProvider;
  }

  /** Configure stick radial deadzone (clamped to 0.05..0.35). */
  public setDeadzone(deadzone: number): void {
    if (Number.isFinite(deadzone)) {
      this.deadzone = clamp(deadzone, MIN_DEADZONE, MAX_DEADZONE);
    }
  }

  /** Return active stick radial deadzone. */
  public getDeadzone(): number {
    return this.deadzone;
  }

  /** Configure right-stick aim sensitivity multiplier (clamped to 0.3..2.5). */
  public setSensitivity(mult: number): void {
    if (Number.isFinite(mult)) {
      this.sensitivity = clamp(mult, 0.3, 2.5);
    }
  }

  /** Enable or disable right-stick Y-axis pitch inversion. */
  public setInvertY(invert: boolean): void {
    this.invertY = Boolean(invert);
  }

  /** Reset tracked edge states (e.g., on match restart or pause transition). */
  public reset(): void {
    this.prevA = false;
    this.prevB = false;
    this.prevY = false;
    this.prevLB = false;
    this.prevRB = false;
    this.prevRT = false;
    this.prevStart = false;
    this.aDoubleTapWindowSec = 0;
  }

  /** Poll the first connected standard gamepad and compute frame movement, aim, and rising/falling edges. */
  public poll(dtSec: number, isCharging = false): GamepadFrameState {
    const safeDt = Number.isFinite(dtSec) ? clamp(dtSec, 0, 0.25) : 0;
    if (this.aDoubleTapWindowSec > 0) {
      this.aDoubleTapWindowSec = Math.max(0, this.aDoubleTapWindowSec - safeDt);
    }

    const pads = this.getGamepads();
    let pad: GamepadLike | null = null;
    for (let i = 0; i < pads.length; i++) {
      const candidate = pads[i];
      if (candidate && candidate.connected) {
        pad = candidate;
        break;
      }
    }

    if (!pad) {
      if (
        this.prevA ||
        this.prevB ||
        this.prevY ||
        this.prevLB ||
        this.prevRB ||
        this.prevRT ||
        this.prevStart
      ) {
        this.reset();
      }
      return createEmptyGamepadFrame(false);
    }

    const left = applyRadialDeadzone(
      pad.axes[0] ?? 0,
      pad.axes[1] ?? 0,
      this.deadzone,
    );
    const right = applyRadialDeadzone(
      pad.axes[2] ?? 0,
      pad.axes[3] ?? 0,
      this.deadzone,
    );

    const moveRight = left.x;
    const moveForward = left.y === 0 ? 0 : -left.y; // stick up is negative Y in Gamepad API

    const aimDeltaYaw =
      right.x === 0 ? 0 : -right.x * STICK_AIM_YAW_RATE * this.sensitivity * safeDt;
    const rawPitchSign = this.invertY ? 1 : -1;
    const stickPitch =
      right.y === 0
        ? 0
        : rawPitchSign * right.y * STICK_AIM_PITCH_RATE * this.sensitivity * safeDt;

    const aDown = isButtonDown(pad, BTN_A);
    const bDown = isButtonDown(pad, BTN_B);
    const yDown = isButtonDown(pad, BTN_Y);
    const lbDown = isButtonDown(pad, BTN_LB);
    const rbDown = isButtonDown(pad, BTN_RB);
    const ltDown = isButtonDown(pad, BTN_LT, TRIGGER_THRESHOLD);
    const rtDown = isButtonDown(pad, BTN_RT, TRIGGER_THRESHOLD);
    const startDown = isButtonDown(pad, BTN_START);
    const dpadUp = isButtonDown(pad, BTN_DPAD_UP);
    const dpadDown = isButtonDown(pad, BTN_DPAD_DOWN);

    const dpadPitchDir = (dpadUp ? 1 : 0) - (dpadDown ? 1 : 0);
    const aimDeltaPitch = stickPitch + dpadPitchDir * DPAD_PITCH_RATE * safeDt;
    const powerDelta = 0;

    let jumpPressed = false;
    let backflipPressed = false;
    if (aDown && !this.prevA) {
      const stationary = Math.hypot(moveForward, moveRight) < 0.15;
      if (this.aDoubleTapWindowSec > 0 && stationary) {
        backflipPressed = true;
        this.aDoubleTapWindowSec = 0;
      } else {
        jumpPressed = true;
        this.aDoubleTapWindowSec = DOUBLE_TAP_A_WINDOW_SEC;
      }
    }

    const bRising = bDown && !this.prevB;
    const cancelChargePressed = bRising && (isCharging || this.prevRT);
    const retreatBurrowPressed = bRising && !cancelChargePressed;

    const toggleArcPressed = yDown && !this.prevY;
    const lbRising = lbDown && !this.prevLB;
    const rbRising = rbDown && !this.prevRB;
    const gadgetCycleDelta: -1 | 0 | 1 =
      rbRising && !lbRising ? 1 : lbRising && !rbRising ? -1 : 0;

    const fireChargeStarted = rtDown && !this.prevRT;
    const fireChargeReleased = !rtDown && this.prevRT;
    const pausePressed = startDown && !this.prevStart;

    this.prevA = aDown;
    this.prevB = bDown;
    this.prevY = yDown;
    this.prevLB = lbDown;
    this.prevRB = rbDown;
    this.prevRT = rtDown;
    this.prevStart = startDown;

    const active =
      moveForward !== 0 ||
      moveRight !== 0 ||
      aimDeltaYaw !== 0 ||
      aimDeltaPitch !== 0 ||
      jumpPressed ||
      backflipPressed ||
      aDown ||
      ltDown ||
      rtDown ||
      fireChargeReleased ||
      gadgetCycleDelta !== 0 ||
      powerDelta !== 0 ||
      toggleArcPressed ||
      retreatBurrowPressed ||
      cancelChargePressed ||
      pausePressed;

    return {
      connected: true,
      active,
      moveForward,
      moveRight,
      aimDeltaYaw,
      aimDeltaPitch,
      jumpPressed,
      backflipPressed,
      glideHeld: aDown,
      orbitCameraHeld: ltDown,
      fireChargeHeld: rtDown,
      fireChargeStarted,
      fireChargeReleased,
      gadgetCycleDelta,
      powerDelta,
      toggleArcPressed,
      retreatBurrowPressed,
      cancelChargePressed,
      pausePressed,
    };
  }
}
