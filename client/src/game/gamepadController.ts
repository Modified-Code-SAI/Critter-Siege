import { clamp } from "@critter/shared";

/** Structural subset of the standard GamepadButton API for headless testing. */
export interface GamepadButtonLike {
  readonly pressed: boolean;
  readonly value?: number;
}

/** Structural subset of the standard GamepadHapticActuator API for dual-rumble haptics. */
export interface GamepadHapticActuatorLike {
  playEffect?: (
    type: "dual-rumble",
    params?: {
      startDelay?: number;
      duration?: number;
      strongMagnitude?: number;
      weakMagnitude?: number;
    },
  ) => unknown;
}

/** Structural subset of the standard Gamepad API for headless testing. */
export interface GamepadLike {
  readonly connected: boolean;
  readonly axes: readonly number[];
  readonly buttons: readonly (GamepadButtonLike | undefined)[];
  readonly id?: string;
  readonly index?: number;
  readonly vibrationActuator?: GamepadHapticActuatorLike | null;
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
  /** Rising edge of Face-X (button 2): focus/cycle next rival target. */
  cycleRivalPressed: boolean;
  /** Rising edge of View/Select (button 8) or R3 (button 11): toggle Overview Zoom. */
  toggleOverviewZoomPressed: boolean;
  /** Rising edge of Face-Y (button 3): Signature Species Skill. */
  speciesSkillPressed: boolean;
  /** Rising edge of Face-X (button 2): Retreat Brace during RETREAT phase. */
  retreatBracePressed: boolean;
  /** Rising edge of View/Select (button 8): End Retreat early. */
  endRetreatPressed: boolean;
  /** Rising edge of D-Pad Up (button 12): Open Tactical Armory. */
  openArmoryPressed: boolean;
}

/** Per-frame menu/modal navigation edges polled from D-pad, Left Stick, A/B, and LB/RB. */
export interface GamepadMenuNavState {
  readonly connected: boolean;
  readonly navUp: boolean;
  readonly navDown: boolean;
  readonly navLeft: boolean;
  readonly navRight: boolean;
  readonly confirmPressed: boolean;
  readonly backPressed: boolean;
  readonly tabPrevPressed: boolean;
  readonly tabNextPressed: boolean;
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
const BTN_X = 2;
const BTN_Y = 3;
const BTN_LB = 4;
const BTN_RB = 5;
const BTN_LT = 6;
const BTN_RT = 7;
const BTN_SELECT = 8;
const BTN_START = 9;
const BTN_R3 = 11;
const BTN_DPAD_UP = 12;
const BTN_DPAD_DOWN = 13;
const BTN_DPAD_LEFT = 14;
const BTN_DPAD_RIGHT = 15;
const MENU_REPEAT_INITIAL_SEC = 0.32;
const MENU_REPEAT_INTERVAL_SEC = 0.14;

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
  const dz = clamp(
    Number.isFinite(deadzone) ? deadzone : DEFAULT_DEADZONE,
    MIN_DEADZONE,
    MAX_DEADZONE,
  );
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

/**
 * Apply a smooth precision aim response curve (`0.35*m + 0.65*m^3`) so gentle stick tilts
 * give surgical long-range aiming control while full deflection preserves snappy turn speed.
 */
export function applyAimResponseCurve(
  x: number,
  y: number,
): { x: number; y: number } {
  const mag = Math.hypot(x, y);
  if (mag <= 1e-6) {
    return { x: 0, y: 0 };
  }
  const curved = clamp(mag * (0.35 + 0.65 * mag * mag), 0, 1);
  const scale = curved / mag;
  return { x: x * scale, y: y * scale };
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
    cycleRivalPressed: false,
    toggleOverviewZoomPressed: false,
    speciesSkillPressed: false,
    retreatBracePressed: false,
    endRetreatPressed: false,
    openArmoryPressed: false,
  };
}

/**
 * Pure, testable Gamepad API poller for Critter Siege with configurable radial deadzone,
 * precision-curved right-stick aiming (or LT + right-stick Tabletop camera orbit), RT hold-to-stretch
 * & release fire, LB/RB gadget cycle, double-tap A backflip, Y Flat/Lob arc toggle,
 * X rival cycle, Select/R3 overview zoom, B Retreat Burrow / cancel, Start Pause, and dual-rumble haptics.
 */
export class GamepadController {
  private readonly getGamepads: GamepadProvider;
  private deadzone = DEFAULT_DEADZONE;
  private sensitivity = 1.0;
  private invertY = false;

  private prevA = false;
  private prevB = false;
  private prevX = false;
  private prevY = false;
  private prevLB = false;
  private prevRB = false;
  private prevRT = false;
  private prevStart = false;
  private prevOverview = false;
  private prevSelect = false;
  private prevDpadUp = false;
  private aDoubleTapWindowSec = 0;

  private menuLastDir: "up" | "down" | "left" | "right" | null = null;
  private menuRepeatCooldownSec = 0;
  private menuPrevConfirm = false;
  private menuPrevBack = false;
  private menuPrevLB = false;
  private menuPrevRB = false;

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

  /** Trigger safe dual-rumble haptic feedback on the active connected gamepad (headless no-op if unsupported). */
  public triggerRumble(
    strong: number,
    weak: number,
    durationMs: number,
  ): void {
    const safeStrong = clamp(Number.isFinite(strong) ? strong : 0, 0, 1);
    const safeWeak = clamp(Number.isFinite(weak) ? weak : 0, 0, 1);
    const safeDuration = clamp(
      Number.isFinite(durationMs) ? Math.round(durationMs) : 0,
      0,
      1500,
    );
    if (safeDuration <= 0 || (safeStrong <= 0 && safeWeak <= 0)) {
      return;
    }
    const pad = this.findConnectedPad();
    const actuator = pad?.vibrationActuator;
    if (!actuator || typeof actuator.playEffect !== "function") {
      return;
    }
    try {
      const maybePromise = actuator.playEffect("dual-rumble", {
        startDelay: 0,
        duration: safeDuration,
        strongMagnitude: safeStrong,
        weakMagnitude: safeWeak,
      });
      if (
        maybePromise &&
        typeof (maybePromise as Promise<unknown>).catch === "function"
      ) {
        void (maybePromise as Promise<unknown>).catch(() => undefined);
      }
    } catch {
      // Ignore unsupported actuator implementations gracefully
    }
  }

  /** Reset tracked edge states (e.g., on match restart or pause transition). */
  public reset(): void {
    this.prevA = false;
    this.prevB = false;
    this.prevX = false;
    this.prevY = false;
    this.prevLB = false;
    this.prevRB = false;
    this.prevRT = false;
    this.prevStart = false;
    this.prevOverview = false;
    this.prevSelect = false;
    this.prevDpadUp = false;
    this.aDoubleTapWindowSec = 0;
    this.menuLastDir = null;
    this.menuRepeatCooldownSec = 0;
    this.menuPrevConfirm = false;
    this.menuPrevBack = false;
    this.menuPrevLB = false;
    this.menuPrevRB = false;
  }

  private findConnectedPad(): GamepadLike | null {
    const pads = this.getGamepads();
    for (let i = 0; i < pads.length; i++) {
      const candidate = pads[i];
      if (candidate && candidate.connected) {
        return candidate;
      }
    }
    return null;
  }

  /** Poll the first connected standard gamepad and compute frame movement, aim, and rising/falling edges. */
  public poll(dtSec: number, isCharging = false): GamepadFrameState {
    const safeDt = Number.isFinite(dtSec) ? clamp(dtSec, 0, 0.25) : 0;
    if (this.aDoubleTapWindowSec > 0) {
      this.aDoubleTapWindowSec = Math.max(0, this.aDoubleTapWindowSec - safeDt);
    }

    const pad = this.findConnectedPad();

    if (!pad) {
      if (
        this.prevA ||
        this.prevB ||
        this.prevX ||
        this.prevY ||
        this.prevLB ||
        this.prevRB ||
        this.prevRT ||
        this.prevStart ||
        this.prevOverview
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
    const rightRaw = applyRadialDeadzone(
      pad.axes[2] ?? 0,
      pad.axes[3] ?? 0,
      this.deadzone,
    );
    const right = applyAimResponseCurve(rightRaw.x, rightRaw.y);

    const moveRight = left.x;
    const moveForward = left.y === 0 ? 0 : -left.y; // stick up is negative Y in Gamepad API

    const aimDeltaYaw =
      right.x === 0
        ? 0
        : -right.x * STICK_AIM_YAW_RATE * this.sensitivity * safeDt;
    const rawPitchSign = this.invertY ? 1 : -1;
    const stickPitch =
      right.y === 0
        ? 0
        : rawPitchSign *
          right.y *
          STICK_AIM_PITCH_RATE *
          this.sensitivity *
          safeDt;

    const aDown = isButtonDown(pad, BTN_A);
    const bDown = isButtonDown(pad, BTN_B);
    const xDown = isButtonDown(pad, BTN_X);
    const yDown = isButtonDown(pad, BTN_Y);
    const lbDown = isButtonDown(pad, BTN_LB);
    const rbDown = isButtonDown(pad, BTN_RB);
    const ltDown = isButtonDown(pad, BTN_LT, TRIGGER_THRESHOLD);
    const rtDown = isButtonDown(pad, BTN_RT, TRIGGER_THRESHOLD);
    const startDown = isButtonDown(pad, BTN_START);
    const selectDown = isButtonDown(pad, BTN_SELECT);
    const overviewDown = selectDown || isButtonDown(pad, BTN_R3);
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

    const cycleRivalPressed = xDown && !this.prevX;
    const toggleArcPressed = yDown && !this.prevY;
    const toggleOverviewZoomPressed = overviewDown && !this.prevOverview;
    const speciesSkillPressed = yDown && !this.prevY;
    const retreatBracePressed = xDown && !this.prevX;
    const endRetreatPressed = selectDown && !this.prevSelect;
    const openArmoryPressed = dpadUp && !this.prevDpadUp;
    const lbRising = lbDown && !this.prevLB;
    const rbRising = rbDown && !this.prevRB;
    const gadgetCycleDelta: -1 | 0 | 1 =
      rbRising && !lbRising ? 1 : lbRising && !rbRising ? -1 : 0;

    const fireChargeStarted = rtDown && !this.prevRT;
    const fireChargeReleased = !rtDown && this.prevRT;
    const pausePressed = startDown && !this.prevStart;

    this.prevA = aDown;
    this.prevB = bDown;
    this.prevX = xDown;
    this.prevY = yDown;
    this.prevLB = lbDown;
    this.prevRB = rbDown;
    this.prevRT = rtDown;
    this.prevStart = startDown;
    this.prevOverview = overviewDown;
    this.prevSelect = selectDown;
    this.prevDpadUp = dpadUp;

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
      pausePressed ||
      cycleRivalPressed ||
      toggleOverviewZoomPressed ||
      speciesSkillPressed ||
      retreatBracePressed ||
      endRetreatPressed ||
      openArmoryPressed;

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
      cycleRivalPressed,
      toggleOverviewZoomPressed,
      speciesSkillPressed,
      retreatBracePressed,
      endRetreatPressed,
      openArmoryPressed,
    };
  }

  /**
   * Poll D-pad / Left-Stick spatial navigation, A confirm, B back, and LB/RB tab edges
   * for Title, Lobby, Pause, Draft, Armory, Codex, and Settings menus.
   */
  public pollMenuNav(dtSec: number): GamepadMenuNavState {
    const safeDt = Number.isFinite(dtSec) ? clamp(dtSec, 0, 0.25) : 0;
    const pad = this.findConnectedPad();
    if (!pad) {
      this.menuLastDir = null;
      this.menuRepeatCooldownSec = 0;
      this.menuPrevConfirm = false;
      this.menuPrevBack = false;
      this.menuPrevLB = false;
      this.menuPrevRB = false;
      return {
        connected: false,
        navUp: false,
        navDown: false,
        navLeft: false,
        navRight: false,
        confirmPressed: false,
        backPressed: false,
        tabPrevPressed: false,
        tabNextPressed: false,
      };
    }

    const left = applyRadialDeadzone(
      pad.axes[0] ?? 0,
      pad.axes[1] ?? 0,
      Math.max(0.25, this.deadzone),
    );
    const upHeld = isButtonDown(pad, BTN_DPAD_UP) || left.y < -0.55;
    const downHeld = isButtonDown(pad, BTN_DPAD_DOWN) || left.y > 0.55;
    const leftHeld = isButtonDown(pad, BTN_DPAD_LEFT) || left.x < -0.55;
    const rightHeld = isButtonDown(pad, BTN_DPAD_RIGHT) || left.x > 0.55;

    let activeDir: "up" | "down" | "left" | "right" | null = null;
    if (upHeld && !downHeld) activeDir = "up";
    else if (downHeld && !upHeld) activeDir = "down";
    else if (leftHeld && !rightHeld) activeDir = "left";
    else if (rightHeld && !leftHeld) activeDir = "right";

    let navUp = false;
    let navDown = false;
    let navLeft = false;
    let navRight = false;

    if (activeDir === null) {
      this.menuLastDir = null;
      this.menuRepeatCooldownSec = 0;
    } else if (activeDir !== this.menuLastDir) {
      this.menuLastDir = activeDir;
      this.menuRepeatCooldownSec = MENU_REPEAT_INITIAL_SEC;
      navUp = activeDir === "up";
      navDown = activeDir === "down";
      navLeft = activeDir === "left";
      navRight = activeDir === "right";
    } else {
      this.menuRepeatCooldownSec -= safeDt;
      if (this.menuRepeatCooldownSec <= 0) {
        this.menuRepeatCooldownSec = MENU_REPEAT_INTERVAL_SEC;
        navUp = activeDir === "up";
        navDown = activeDir === "down";
        navLeft = activeDir === "left";
        navRight = activeDir === "right";
      }
    }

    const aDown = isButtonDown(pad, BTN_A);
    const bDown = isButtonDown(pad, BTN_B);
    const lbDown = isButtonDown(pad, BTN_LB);
    const rbDown = isButtonDown(pad, BTN_RB);

    const confirmPressed = aDown && !this.menuPrevConfirm;
    const backPressed = bDown && !this.menuPrevBack;
    const tabPrevPressed = lbDown && !this.menuPrevLB;
    const tabNextPressed = rbDown && !this.menuPrevRB;

    this.menuPrevConfirm = aDown;
    this.menuPrevBack = bDown;
    this.menuPrevLB = lbDown;
    this.menuPrevRB = rbDown;

    return {
      connected: true,
      navUp,
      navDown,
      navLeft,
      navRight,
      confirmPressed,
      backPressed,
      tabPrevPressed,
      tabNextPressed,
    };
  }

  /**
   * Apply a {@link GamepadMenuNavState} frame to any visible menu/modal container:
   * cycles focusable controls via D-pad / Left-Stick, switches `[role="tab"]` via LB/RB,
   * and activates the focused control on `A`. Returns `"back"` if `B` was pressed.
   */
  public applyMenuNavToContainer(
    container: HTMLElement | null | undefined,
    nav: GamepadMenuNavState,
    docRef?: Document | null,
  ): "none" | "moved" | "confirmed" | "tab_prev" | "tab_next" | "back" {
    if (!nav.connected) return "none";
    if (nav.backPressed) return "back";
    if (!container) return "none";

    if (nav.tabPrevPressed || nav.tabNextPressed) {
      const tabs = Array.from(
        container.querySelectorAll<HTMLElement>('[role="tab"]'),
      );
      if (tabs.length > 0) {
        const curIdx = Math.max(
          0,
          tabs.findIndex((t) => t.getAttribute("aria-selected") === "true"),
        );
        const delta = nav.tabNextPressed ? 1 : -1;
        const nextTab = tabs[(curIdx + delta + tabs.length) % tabs.length];
        if (nextTab) {
          nextTab.click();
          nextTab.focus?.();
          return nav.tabNextPressed ? "tab_next" : "tab_prev";
        }
      }
    }

    const focusables = Array.from(
      container.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), [role="button"]:not([aria-disabled="true"]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => !el.classList.contains("cs-hidden") && !el.hidden);

    if (focusables.length === 0) return "none";

    const doc = docRef ?? container.ownerDocument ?? null;
    const active = (doc?.activeElement as HTMLElement | null) ?? null;
    let idx = active ? focusables.indexOf(active) : -1;

    if (nav.confirmPressed) {
      const target = idx >= 0 ? focusables[idx] : focusables[0];
      target?.click?.();
      return "confirmed";
    }

    if (nav.navDown || nav.navRight) {
      idx = idx < 0 ? 0 : (idx + 1) % focusables.length;
      focusables[idx]?.focus?.();
      return "moved";
    }

    if (nav.navUp || nav.navLeft) {
      idx = idx <= 0 ? focusables.length - 1 : idx - 1;
      focusables[idx]?.focus?.();
      return "moved";
    }

    return "none";
  }
}
