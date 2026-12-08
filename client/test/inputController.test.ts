import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  GADGET_CATALOG,
  SdfWorld,
  type GadgetId,
  type OverdriveGadgetId,
  type Vec3,
} from "@critter/shared";
import {
  CHARGE_SWEEP_RATE,
  DEFAULT_AIM_POWER,
  DRONE_FINE_PITCH_RATE,
  DRONE_FINE_YAW_RATE,
  HOLD_TO_CHARGE_DELAY_SEC,
  InputController,
  MAX_AIM_POWER,
  MIN_AIM_POWER,
  MIN_BALLISTIC_RELEASE_SEC,
  OPTIC_VISOR_SWEEP_MULT,
  VISOR_AIM_SENSITIVITY_MULT,
  isChargeFireGadget,
  isInstantFireGadget,
  type DroneOrbitHandler,
  type InputCallbacks,
  type InputCanvasTarget,
  type InputDocumentTarget,
  type InputGlobalTarget,
} from "../src/game/inputController.js";
import { TrajectoryPreview } from "../src/game/trajectoryPreview.js";

interface EventBus {
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  dispatch(type: string, event: Event): void;
  listenerCount(): number;
}

function createEventBus(): EventBus {
  const store = new Map<string, Set<EventListenerOrEventListenerObject>>();
  return {
    addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
      let set = store.get(type);
      if (!set) {
        set = new Set();
        store.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
      store.get(type)?.delete(listener);
    },
    dispatch(type: string, event: Event): void {
      const set = store.get(type);
      if (!set) {
        return;
      }
      for (const fn of set) {
        if (typeof fn === "function") {
          fn(event);
        } else {
          fn.handleEvent(event);
        }
      }
    },
    listenerCount(): number {
      let total = 0;
      for (const set of store.values()) {
        total += set.size;
      }
      return total;
    },
  };
}

interface FiredEvent {
  power: number;
  perfectLaunch: boolean;
}

interface Harness {
  controller: InputController;
  canvasBus: EventBus;
  windowBus: EventBus;
  docBus: EventBus;
  firedPowers: number[];
  firedEvents: FiredEvent[];
  selectedIndices: number[];
  fpStates: boolean[];
  dronePings: Vec3[];
  droneOrbits: Array<{ yaw: number; pitch: number; zoom: number }>;
  getUtilityCalls: () => number;
  getBurrowCalls: () => number;
  getNudgeCalls: () => number;
  getToggleDroneCalls: () => number;
  getToggleArcCalls: () => number;
  getTapFireHints: () => number;
  getPointerLockRequests: () => number;
  setPointerLocked: (locked: boolean) => void;
}

function createHarness(): Harness {
  const canvasBus = createEventBus();
  const windowBus = createEventBus();
  const docBus = createEventBus();

  let pointerLockRequests = 0;
  let lockedEl: unknown = null;

  const mockCanvas: InputCanvasTarget = {
    addEventListener: (t, l) => canvasBus.addEventListener(t, l),
    removeEventListener: (t, l) => canvasBus.removeEventListener(t, l),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    requestPointerLock: () => {
      pointerLockRequests += 1;
    },
  };
  const mockWindow: InputGlobalTarget = {
    addEventListener: (t, l) => windowBus.addEventListener(t, l),
    removeEventListener: (t, l) => windowBus.removeEventListener(t, l),
  };
  const mockDoc: InputDocumentTarget = {
    get pointerLockElement() {
      return lockedEl;
    },
    exitPointerLock: () => {
      lockedEl = null;
      docBus.dispatch("pointerlockchange", {} as Event);
    },
    addEventListener: (t, l) => docBus.addEventListener(t, l),
    removeEventListener: (t, l) => docBus.removeEventListener(t, l),
  };

  const firedPowers: number[] = [];
  const firedEvents: FiredEvent[] = [];
  const selectedIndices: number[] = [];
  const fpStates: boolean[] = [];
  const dronePings: Vec3[] = [];
  const droneOrbits: Array<{ yaw: number; pitch: number; zoom: number }> = [];
  let utilityCalls = 0;
  let burrowCalls = 0;
  let nudgeCalls = 0;
  let toggleDroneCalls = 0;
  let toggleArcCalls = 0;
  let tapFireHints = 0;

  const callbacks: InputCallbacks = {
    onFire: (p, perfectLaunch) => {
      firedPowers.push(p);
      firedEvents.push({ power: p, perfectLaunch: Boolean(perfectLaunch) });
    },
    onUtility: () => {
      utilityCalls += 1;
    },
    onRetreatBurrow: () => {
      burrowCalls += 1;
    },
    onDroneNudge: () => {
      nudgeCalls += 1;
    },
    onDronePing: (pt) => {
      if (pt) {
        dronePings.push(pt);
      }
    },
    onSelectGadgetIndex: (idx) => selectedIndices.push(idx),
    onToggleDrone: () => {
      toggleDroneCalls += 1;
    },
    onFirstPersonChange: (active) => fpStates.push(active),
    onToggleArcMode: () => {
      toggleArcCalls += 1;
    },
    onTapFireHint: () => {
      tapFireHints += 1;
    },
  };

  const droneOrbitHandler: DroneOrbitHandler = (yaw, pitch, zoom) => {
    droneOrbits.push({ yaw, pitch, zoom });
  };

  const camera = new THREE.PerspectiveCamera(64, 800 / 600, 0.1, 200);
  camera.position.set(12, 16, 22);
  camera.lookAt(12, 5, 12);
  camera.updateMatrixWorld();

  const controller = new InputController(
    mockCanvas,
    camera,
    callbacks,
    droneOrbitHandler,
    mockWindow,
    mockDoc,
  );
  controller.setCanAct(true, true, false);
  controller.setAim(0, 0.18);

  return {
    controller,
    canvasBus,
    windowBus,
    docBus,
    firedPowers,
    firedEvents,
    selectedIndices,
    fpStates,
    dronePings,
    droneOrbits,
    getUtilityCalls: () => utilityCalls,
    getBurrowCalls: () => burrowCalls,
    getNudgeCalls: () => nudgeCalls,
    getToggleDroneCalls: () => toggleDroneCalls,
    getToggleArcCalls: () => toggleArcCalls,
    getTapFireHints: () => tapFireHints,
    getPointerLockRequests: () => pointerLockRequests,
    setPointerLocked: (locked: boolean) => {
      lockedEl = locked ? mockCanvas : null;
      docBus.dispatch("pointerlockchange", {} as Event);
    },
  };
}

describe("InputController — Always-Visible Cursor + Aim & Hold-to-Stretch controls", () => {
  it("defaults to Cursor Mode (never locks pointer), supports Left-Drag & Right-Drag look, guards quick taps with onTapFireHint, and stretches smoothly on stationary hold", () => {
    const h = createHarness();
    expect(h.controller.isFreeLookPointerLock()).toBe(false);
    expect(h.controller.getAimPower()).toBeCloseTo(DEFAULT_AIM_POWER, 5);

    // Scroll wheel outside Drone is a clean no-op (no hidden power-notch dialing)
    let prevented = false;
    h.canvasBus.dispatch("wheel", {
      deltaY: -120,
      preventDefault: () => {
        prevented = true;
      },
    } as unknown as Event);
    expect(prevented).toBe(false);
    expect(h.controller.getAimPower()).toBeCloseTo(DEFAULT_AIM_POWER, 5);

    // Quick stationary Left-Click tap (< 0.12s) on ballistic weapon NEVER requests pointer lock, NEVER fires a 15% dud, and triggers onTapFireHint
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    const quickTapSnap = h.controller.update(0.05);
    expect(quickTapSnap.lmbCharging).toBe(false);
    expect(quickTapSnap.inSweetSpot).toBe(false);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.getPointerLockRequests()).toBe(0);
    expect(h.firedPowers).toEqual([]);
    expect(h.getTapFireHints()).toBe(1);

    // Left-Drag (>= 6px) smoothly rotates yaw & pitch without firing OR triggering tap-fire hint
    const yawBeforeLmbDrag = h.controller.update(0).yaw;
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mousemove", { clientX: 460, clientY: 280 } as unknown as Event);
    const dragSnap = h.controller.update(0.25);
    expect(dragSnap.lmbCharging).toBe(false);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 460, clientY: 280 } as unknown as Event);
    expect(h.controller.update(0).yaw).not.toBeCloseTo(yawBeforeLmbDrag, 3);
    expect(h.firedPowers).toEqual([]);
    expect(h.getTapFireHints()).toBe(1);
    expect(h.getPointerLockRequests()).toBe(0);

    // Right-Drag smoothly rotates yaw & pitch without zooming Visor (Visor is toggled via V in Cursor Mode)
    const yawBeforeRmbDrag = h.controller.update(0).yaw;
    h.canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mousemove", { clientX: 340, clientY: 320 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 2, clientX: 340, clientY: 320 } as unknown as Event);
    expect(h.controller.update(0).yaw).not.toBeCloseTo(yawBeforeRmbDrag, 3);
    expect(h.fpStates).toEqual([]);
    expect(h.getPointerLockRequests()).toBe(0);

    // Stationary Left-Hold (>= HOLD_TO_CHARGE_DELAY_SEC = 0.12s) stretches at CHARGE_SWEEP_RATE (0.38/s),
    // freezes unlocked drag jitter while charging, allows Q/E upwind turning, and fires exact live chargePower
    h.controller.setAim(0, 0.2);
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.controller.update(HOLD_TO_CHARGE_DELAY_SEC);
    const holdStart = h.controller.update(0.2);
    expect(holdStart.lmbCharging).toBe(true);
    expect(holdStart.inSweetSpot).toBe(false);
    expect(holdStart.chargePower).toBeCloseTo(
      MIN_AIM_POWER + CHARGE_SWEEP_RATE * 0.2,
      4,
    );
    expect(holdStart.aimPower).toBeCloseTo(holdStart.chargePower, 5);

    // Hand jitter during unlocked hold does NOT shift aim
    const yawWhileCharging = holdStart.yaw;
    h.windowBus.dispatch("mousemove", { clientX: 425, clientY: 315 } as unknown as Event);
    expect(h.controller.update(0).yaw).toBeCloseTo(yawWhileCharging, 5);

    // Keyboard Q/E smooth turning STILL works while stretching to steer into crosswind
    h.windowBus.dispatch("keydown", { code: "KeyQ", repeat: false } as unknown as Event);
    const turnedSnap = h.controller.update(0.15);
    h.windowBus.dispatch("keyup", { code: "KeyQ" } as unknown as Event);
    expect(turnedSnap.yaw).toBeGreaterThan(yawWhileCharging + 0.15);

    h.windowBus.dispatch("mouseup", { button: 0, clientX: 425, clientY: 315 } as unknown as Event);
    expect(h.firedPowers.length).toBe(1);
    expect(h.firedPowers[0]).toBeCloseTo(turnedSnap.chargePower, 5);
    expect(h.firedEvents[0]?.perfectLaunch).toBe(false);

    // Optic Visor steady charge slows sweep speed by 0.70x (0.266/s)
    h.controller.setSteadyCharge(true);
    expect(h.controller.isSteadyCharge()).toBe(true);
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.controller.update(HOLD_TO_CHARGE_DELAY_SEC);
    const steadySnap = h.controller.update(0.2);
    expect(steadySnap.lmbCharging).toBe(true);
    expect(steadySnap.chargePower).toBeCloseTo(
      MIN_AIM_POWER + CHARGE_SWEEP_RATE * OPTIC_VISOR_SWEEP_MULT * 0.2,
      4,
    );
    h.controller.cancelCharge();

    // setAimPower clamps out-of-range values and ignores NaN/Infinity
    h.controller.setAimPower(9.5);
    expect(h.controller.getAimPower()).toBe(MAX_AIM_POWER);
    h.controller.setAimPower(-2.0);
    expect(h.controller.getAimPower()).toBe(MIN_AIM_POWER);
    h.controller.setAimPower(0.61);
    h.controller.setAimPower(Number.NaN);
    h.controller.setAimPower(Number.POSITIVE_INFINITY);
    expect(h.controller.getAimPower()).toBeCloseTo(0.61, 5);

    h.controller.dispose();
  });

  it("supports optional Free-Look Mouse Lock mode (FPS style), bounces at 1.0, guards quick taps (< 0.10s), and cancels cleanly on RMB or Escape", () => {
    const h = createHarness();
    h.controller.setFreeLookPointerLock(true);
    expect(h.controller.isFreeLookPointerLock()).toBe(true);

    // Clicking canvas requests Pointer Lock in optional Free-Look mode
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.getPointerLockRequests()).toBe(1);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);

    // Engage lock -> mouse moves aim freely, Hold-RMB zooms Visor with 0.55x precision sensitivity
    h.setPointerLocked(true);
    const yaw0 = h.controller.update(0).yaw;
    h.windowBus.dispatch("mousemove", { movementX: 100, movementY: 0 } as unknown as Event);
    const normalDelta = Math.abs(h.controller.update(0).yaw - yaw0);

    h.canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.fpStates).toEqual([true]);
    expect(h.controller.update(0).rmbZooming).toBe(true);
    const yawVisor0 = h.controller.update(0).yaw;
    h.windowBus.dispatch("mousemove", { movementX: 100, movementY: 0 } as unknown as Event);
    const visorDelta = Math.abs(h.controller.update(0).yaw - yawVisor0);
    expect(visorDelta).toBeCloseTo(normalDelta * VISOR_AIM_SENSITIVITY_MULT, 5);
    h.windowBus.dispatch("mouseup", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.fpStates).toEqual([true, false]);

    // Locked LMB quick tap (< MIN_BALLISTIC_RELEASE_SEC = 0.10s) cancels safely and invokes onTapFireHint instead of firing a 15% dud
    const hintsBefore = h.getTapFireHints();
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    const quickLockedSnap = h.controller.update(MIN_BALLISTIC_RELEASE_SEC * 0.5);
    expect(quickLockedSnap.lmbCharging).toBe(true);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.firedEvents).toEqual([]);
    expect(h.getTapFireHints()).toBe(hintsBefore + 1);

    // Locked LMB hold >= 0.10s sweeps at 0.38/s and fires exact chargePower with perfectLaunch === false
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    const midSnap = h.controller.update(0.25);
    expect(midSnap.lmbCharging).toBe(true);
    expect(midSnap.inSweetSpot).toBe(false);
    expect(midSnap.chargePower).toBeCloseTo(MIN_AIM_POWER + CHARGE_SWEEP_RATE * 0.25, 4);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.firedEvents.length).toBe(1);
    expect(h.firedEvents[0]?.power).toBeCloseTo(midSnap.chargePower, 5);
    expect(h.firedEvents[0]?.perfectLaunch).toBe(false);

    // Press RMB while charging -> cancels cleanly without zooming Visor or firing
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.controller.update(0.2);
    const fpCountBefore = h.fpStates.length;
    h.canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.fpStates.length).toBe(fpCountBefore);
    expect(h.controller.update(0).lmbCharging).toBe(false);
    h.windowBus.dispatch("mouseup", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.firedEvents.length).toBe(1);

    // Escape cancels an active charge cleanly, calls preventDefault(), and does NOT call preventDefault() when idle
    let idleEscPrevented = false;
    h.windowBus.dispatch("keydown", {
      code: "Escape",
      repeat: false,
      preventDefault: () => {
        idleEscPrevented = true;
      },
    } as unknown as Event);
    expect(idleEscPrevented).toBe(false);

    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.controller.update(0.2);
    let cancelEscPrevented = false;
    h.windowBus.dispatch("keydown", {
      code: "Escape",
      repeat: false,
      preventDefault: () => {
        cancelEscPrevented = true;
      },
    } as unknown as Event);
    expect(cancelEscPrevented).toBe(true);
    expect(h.controller.update(0).lmbCharging).toBe(false);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.firedEvents.length).toBe(1);

    // Holding past MAX_AIM_POWER smoothly bounces back downward at CHARGE_SWEEP_RATE
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    for (let i = 0; i < 12; i++) {
      h.controller.update(0.2);
    }
    const bouncedSnap = h.controller.update(0.1);
    expect(bouncedSnap.lmbCharging).toBe(true);
    expect(bouncedSnap.distanceAdjustDir).toBe(-1);
    expect(bouncedSnap.chargePower).toBeLessThan(MAX_AIM_POWER);
    h.controller.cancelCharge();

    // Disabling Free-Look Mouse Lock exits existing pointer lock cleanly
    h.controller.setFreeLookPointerLock(false);
    expect(h.controller.isPointerLocked()).toBe(false);

    // Mid-press Pointer Lock promotion -> Escape exiting Pointer Lock MUST cancel active LMB charge without firing
    h.controller.setFreeLookPointerLock(true);
    const firesBeforeMidPress = h.firedEvents.length;
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.setPointerLocked(true);
    const promotedSnap = h.controller.update(0.15);
    expect(promotedSnap.lmbCharging).toBe(true);
    // Browser intercepts Escape to release Pointer Lock (pointerlockchange -> unlocked without keydown)
    h.setPointerLocked(false);
    expect(h.controller.update(0).lmbCharging).toBe(false);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.firedEvents.length).toBe(firesBeforeMidPress);

    // Simultaneous keyboard Enter charge + locked LMB click MUST NOT reset active keyboard chargePower
    h.setPointerLocked(true);
    h.windowBus.dispatch("keydown", { code: "Enter", repeat: false } as unknown as Event);
    const keyMidSnap = h.controller.update(0.25);
    expect(keyMidSnap.lmbCharging).toBe(true);
    const powerBeforeLmbClick = keyMidSnap.chargePower;
    expect(powerBeforeLmbClick).toBeGreaterThan(MIN_AIM_POWER + 0.05);
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    const afterLmbClickSnap = h.controller.update(0);
    expect(afterLmbClickSnap.lmbCharging).toBe(true);
    expect(afterLmbClickSnap.chargePower).toBeCloseTo(powerBeforeLmbClick, 5);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.firedEvents.length).toBe(firesBeforeMidPress);
    h.windowBus.dispatch("keyup", { code: "Enter" } as unknown as Event);
    expect(h.firedEvents.length).toBe(firesBeforeMidPress + 1);
    expect(h.firedEvents[firesBeforeMidPress]?.power).toBeCloseTo(powerBeforeLmbClick, 5);

    h.controller.dispose();
  });

  it("supports sticky V Optic Visor toggle, C / MMB Arc Mode toggle, Enter/KeyR & HUD hold-to-stretch with 0.10s tap guard, and instant Seeker Firefly / utilities / Gale Scatter", () => {
    const h = createHarness();

    // Sticky V toggles Optic Visor cleanly in default Cursor Mode
    h.windowBus.dispatch("keydown", { code: "KeyV", repeat: false } as unknown as Event);
    expect(h.fpStates).toEqual([true]);
    h.windowBus.dispatch("keydown", { code: "KeyV", repeat: false } as unknown as Event);
    expect(h.fpStates).toEqual([true, false]);

    // KeyC and Middle-Click toggle Flat vs High Lob arc mode cleanly
    h.windowBus.dispatch("keydown", { code: "KeyC", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "KeyC", repeat: true } as unknown as Event);
    let mmbPrevented = false;
    h.canvasBus.dispatch("mousedown", {
      button: 1,
      clientX: 400,
      clientY: 300,
      preventDefault: () => {
        mmbPrevented = true;
      },
    } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 1, clientX: 400, clientY: 300 } as unknown as Event);
    expect(mmbPrevented).toBe(true);
    expect(h.getToggleArcCalls()).toBe(2);

    // Bare ShiftLeft / ShiftRight and Shift+? must NEVER fire the active weapon
    h.windowBus.dispatch("keydown", { code: "ShiftLeft", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "ShiftRight", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", {
      code: "Slash",
      key: "?",
      shiftKey: true,
      repeat: false,
    } as unknown as Event);
    expect(h.firedEvents).toEqual([]);

    // Keyboard Enter quick tap (< 0.10s) triggers tap-fire hint without shooting a 15% dud
    let enterPrevented = false;
    h.windowBus.dispatch("keydown", {
      code: "Enter",
      repeat: false,
      preventDefault: () => {
        enterPrevented = true;
      },
    } as unknown as Event);
    expect(enterPrevented).toBe(true);
    h.controller.update(0.05);
    h.windowBus.dispatch("keyup", { code: "Enter" } as unknown as Event);
    expect(h.firedEvents).toEqual([]);
    expect(h.getTapFireHints()).toBe(1);

    // Keyboard Enter held >= 0.10s fires cleanly at exact chargePower
    h.windowBus.dispatch("keydown", { code: "Enter", repeat: false } as unknown as Event);
    h.controller.update(0.25);
    const enterSnap = h.controller.update(0.25);
    expect(enterSnap.lmbCharging).toBe(true);
    expect(enterSnap.inSweetSpot).toBe(false);
    h.windowBus.dispatch("keyup", { code: "Enter" } as unknown as Event);
    expect(h.firedEvents.length).toBe(1);
    expect(h.firedEvents[0]?.power).toBeCloseTo(MIN_AIM_POWER + CHARGE_SWEEP_RATE * 0.5, 4);
    expect(h.firedEvents[0]?.perfectLaunch).toBe(false);

    // KeyR hold-to-stretch & release-to-fire (and ignored inside INPUT elements)
    h.windowBus.dispatch("keydown", {
      code: "KeyR",
      repeat: false,
      target: { tagName: "INPUT" },
    } as unknown as Event);
    expect(h.controller.update(0).lmbCharging).toBe(false);

    h.windowBus.dispatch("keydown", { code: "KeyR", repeat: false } as unknown as Event);
    const rSnap = h.controller.update(0.2);
    expect(rSnap.lmbCharging).toBe(true);
    h.windowBus.dispatch("keyup", { code: "KeyR" } as unknown as Event);
    expect(h.firedEvents.length).toBe(2);
    expect(h.firedEvents[1]?.power).toBeCloseTo(rSnap.chargePower, 5);
    expect(h.firedEvents[1]?.perfectLaunch).toBe(false);

    // HUD startUiFireCharge / releaseUiFireCharge: quick tap (< 0.10s) shows hint, hold >= 0.10s fires!
    h.controller.startUiFireCharge();
    h.controller.update(0.04);
    h.controller.releaseUiFireCharge();
    expect(h.firedEvents.length).toBe(2);
    expect(h.getTapFireHints()).toBe(2);

    h.controller.startUiFireCharge();
    const uiSnap = h.controller.update(0.25);
    expect(uiSnap.lmbCharging).toBe(true);
    h.controller.releaseUiFireCharge();
    expect(h.firedEvents.length).toBe(3);
    expect(h.firedEvents[2]?.power).toBeCloseTo(uiSnap.chargePower, 4);
    expect(h.firedEvents[2]?.perfectLaunch).toBe(false);

    // Tutorial triggerUiFire() fires immediately at DEFAULT_AIM_POWER without tap guard
    h.controller.triggerUiFire();
    expect(h.firedEvents.length).toBe(4);
    expect(h.firedEvents[3]?.power).toBeCloseTo(DEFAULT_AIM_POWER, 5);
    expect(h.firedEvents[3]?.perfectLaunch).toBe(false);

    // Seeker Firefly is ALWAYS instant-fire (speed is fixed regardless of power)
    expect(isInstantFireGadget("seeker_firefly")).toBe(true);
    expect(isChargeFireGadget("seeker_firefly", false)).toBe(false);
    expect(isChargeFireGadget("seeker_firefly", true)).toBe(false);
    h.controller.setSelectedGadget("seeker_firefly");
    const beforeSeeker = h.firedEvents.length;
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.firedEvents.length).toBe(beforeSeeker + 1);
    expect(h.firedEvents[beforeSeeker]?.perfectLaunch).toBe(false);

    // All 5 Overdrive weapons use Hold-to-Stretch
    const overdriveWeapons: OverdriveGadgetId[] = [
      "napalm_bomb",
      "thunder_barrage",
      "meteor_swarm",
      "singularity_rift",
      "acorn_nuke",
    ];
    for (const gadgetId of overdriveWeapons) {
      expect(isInstantFireGadget(gadgetId)).toBe(false);
      expect(isChargeFireGadget(gadgetId, false)).toBe(true);
      h.controller.setSelectedGadget(gadgetId);
      const countBefore = h.firedEvents.length;
      h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
      h.controller.update(HOLD_TO_CHARGE_DELAY_SEC);
      const odSnap = h.controller.update(0.15);
      expect(odSnap.lmbCharging).toBe(true);
      h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
      expect(h.firedEvents.length).toBe(countBefore + 1);
      expect(h.firedEvents[countBefore]?.power).toBeCloseTo(odSnap.chargePower, 5);
    }

    // Utility gadgets (vine_grapple, prism_wall, mend_brew) invoke onUtility immediately
    const utilities: GadgetId[] = ["vine_grapple", "prism_wall", "mend_brew"];
    const fireCountBeforeUtils = h.firedEvents.length;
    for (const utilId of utilities) {
      expect(isInstantFireGadget(utilId)).toBe(true);
      expect(isChargeFireGadget(utilId, false)).toBe(false);
      h.controller.setSelectedGadget(utilId);
      const utilBefore = h.getUtilityCalls();
      h.windowBus.dispatch("keydown", { code: "ShiftLeft", repeat: false } as unknown as Event);
      h.windowBus.dispatch("keydown", { code: "Enter", repeat: false } as unknown as Event);
      h.windowBus.dispatch("keydown", { code: "KeyR", repeat: false } as unknown as Event);
      h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
      h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
      h.controller.startUiFireCharge();
      h.controller.releaseUiFireCharge();
      expect(h.getUtilityCalls()).toBe(utilBefore + 4);
    }
    expect(h.firedEvents.length).toBe(fireCountBeforeUtils);

    // Quake Club (Gale Scatter) fires immediately at MAX_AIM_POWER (1.0)
    h.controller.setSelectedGadget("quake_club");
    const beforeScatterCount = h.firedEvents.length;
    h.controller.startUiFireCharge();
    h.controller.releaseUiFireCharge();
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.firedEvents.length).toBe(beforeScatterCount + 2);
    expect(h.firedEvents[beforeScatterCount]?.power).toBe(MAX_AIM_POWER);
    expect(h.firedEvents[beforeScatterCount + 1]?.power).toBe(MAX_AIM_POWER);

    // Cannot fire when canFire is false
    h.controller.setSelectedGadget("gale_mortar");
    h.controller.setCanAct(true, false, false);
    const finalFireCount = h.firedEvents.length;
    h.windowBus.dispatch("keydown", { code: "Enter", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keyup", { code: "Enter" } as unknown as Event);
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.controller.triggerUiFire();
    expect(h.firedEvents.length).toBe(finalFireCount);

    h.controller.dispose();
  });

  it("maps Digit1..Digit7 hotbar keys including Digit7 -> Overdrive slot index 6", () => {
    const h = createHarness();
    const codes = ["Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7"];
    for (const code of codes) {
      h.windowBus.dispatch("keydown", { code, repeat: false } as unknown as Event);
    }
    expect(h.selectedIndices).toEqual([0, 1, 2, 3, 4, 5, 6]);
    h.controller.dispose();
  });

  it("preserves Space jump/backflip/glide outside Drone, and restricts Drone Recon direct firing strictly to Seeker Firefly", () => {
    const h = createHarness();

    // Space jump -> hold glide -> double-tap backflip outside Drone
    h.windowBus.dispatch("keydown", { code: "Space", repeat: false } as unknown as Event);
    const jumpSnap = h.controller.update(0.05);
    expect(jumpSnap.jumpPressed).toBe(true);
    expect(jumpSnap.backflipPressed).toBe(false);
    expect(jumpSnap.glideHeld).toBe(true);
    h.windowBus.dispatch("keyup", { code: "Space" } as unknown as Event);

    h.controller.update(0.08);
    h.windowBus.dispatch("keydown", { code: "Space", repeat: false } as unknown as Event);
    const backflipSnap = h.controller.update(0.016);
    expect(backflipSnap.backflipPressed).toBe(true);
    expect(backflipSnap.jumpPressed).toBe(false);
    h.windowBus.dispatch("keyup", { code: "Space" } as unknown as Event);

    // Drone Recon mode: drag orbits camera, click raycasts target/ping, wheel zooms
    const targetPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(30, 30),
      new THREE.MeshBasicMaterial(),
    );
    targetPlane.rotation.x = -Math.PI * 0.5;
    targetPlane.position.set(12, 5, 12);
    targetPlane.updateMatrixWorld();

    h.controller.setRaycastTargets([targetPlane]);
    h.controller.setAim(0.25, 0.3);
    h.controller.setCanAct(true, true, true);
    expect(h.controller.isPointerLocked()).toBe(false);

    // Drag orbits drone without pinging
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mousemove", { clientX: 450, clientY: 330 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 450, clientY: 330 } as unknown as Event);
    expect(h.droneOrbits.length).toBeGreaterThan(0);
    expect(h.dronePings.length).toBe(0);

    // Clean click (< 6px drag) raycasts target for Drone waypoint ping
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.dronePings.length).toBe(1);
    expect(h.dronePings[0]?.y).toBeCloseTo(5, 1);

    // Wheel zooms drone camera
    const orbitsBeforeWheel = h.droneOrbits.length;
    h.canvasBus.dispatch("wheel", { deltaY: 120, preventDefault: () => undefined } as unknown as Event);
    expect(h.droneOrbits.length).toBe(orbitsBeforeWheel + 1);
    expect(h.droneOrbits[orbitsBeforeWheel]?.zoom).toBeGreaterThan(0);

    // Fine-tuning facing in Drone Recon: A/D yaw, W/S pitch
    h.windowBus.dispatch("keydown", { code: "KeyA", repeat: false } as unknown as Event);
    const leftSnap = h.controller.update(0.2);
    expect(leftSnap.yaw).toBeCloseTo(0.25 + DRONE_FINE_YAW_RATE * 0.2, 5);
    h.windowBus.dispatch("keyup", { code: "KeyA" } as unknown as Event);

    h.windowBus.dispatch("keydown", { code: "KeyW", repeat: false } as unknown as Event);
    const pitchUp = h.controller.update(0.2);
    expect(pitchUp.pitch).toBeCloseTo(0.3 + DRONE_FINE_PITCH_RATE * 0.2, 5);
    h.windowBus.dispatch("keyup", { code: "KeyW" } as unknown as Event);

    // Standard ballistic weapons (gale_mortar) CANNOT direct-fire from Drone Recon via Space/Enter/KeyR/HUD hold
    h.controller.setSelectedGadget("gale_mortar");
    h.windowBus.dispatch("keydown", { code: "Space", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keyup", { code: "Space" } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "Enter", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keyup", { code: "Enter" } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "KeyR", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keyup", { code: "KeyR" } as unknown as Event);
    h.controller.startUiFireCharge();
    h.controller.releaseUiFireCharge();
    expect(h.firedPowers).toEqual([]);

    // Seeker Firefly CAN fire directly from Drone Recon via Space, Enter, KeyR, and HUD hold button
    h.controller.setSelectedGadget("seeker_firefly");
    h.windowBus.dispatch("keydown", { code: "Space", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keyup", { code: "Space" } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "Enter", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keyup", { code: "Enter" } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "KeyR", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keyup", { code: "KeyR" } as unknown as Event);
    h.controller.startUiFireCharge();
    h.controller.releaseUiFireCharge();
    expect(h.firedPowers.length).toBe(4);
    expect(h.firedPowers[0]).toBeCloseTo(DEFAULT_AIM_POWER, 5);

    // Spectator Drone (canFire=false) must NOT fire or alter aim even for seeker_firefly
    h.controller.setCanAct(false, false, true);
    const specBefore = h.controller.update(0);
    h.windowBus.dispatch("keydown", { code: "KeyA", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "Space", repeat: false } as unknown as Event);
    h.controller.triggerUiFire();
    const specAfter = h.controller.update(0.2);
    expect(specAfter.yaw).toBeCloseTo(specBefore.yaw, 5);
    expect(h.firedPowers.length).toBe(4);

    targetPlane.geometry.dispose();
    (targetPlane.material as THREE.Material).dispose();
    h.controller.dispose();
    expect(h.canvasBus.listenerCount()).toBe(0);
    expect(h.windowBus.listenerCount()).toBe(0);
    expect(h.docBus.listenerCount()).toBe(0);
  });

  it("renders full-flight TrajectoryPreview 3D Ground Target Bullseye while charging, scales blast ring, and clears cleanly when idle or hidden", () => {
    const world = new SdfWorld(42, "emerald_spire");
    const spawn = world.findSpawnPoints(2)[0];
    expect(spawn).toBeDefined();
    if (!spawn) return;

    const preview = new TrajectoryPreview();
    preview.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        expect(obj.geometry).not.toBeInstanceOf(THREE.BoxGeometry);
      }
    });

    const origin = { x: spawn.x, y: spawn.y + 0.6, z: spawn.z };
    const toCenterX = world.centerX - spawn.x;
    const toCenterZ = world.centerZ - spawn.z;
    const len = Math.hypot(toCenterX, toCenterZ) || 1;
    const direction = {
      x: (toCenterX / len) * 0.78,
      y: 0.62,
      z: (toCenterZ / len) * 0.78,
    };

    preview.update(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.35, waterLevel: 1.5, charging: true },
      { x: 0, y: 0, z: 0 },
      false,
      true,
    );
    const shortDist = preview.getLandingDistanceMeters();
    const landingPt = preview.getLandingPoint();
    expect(shortDist).not.toBeNull();
    expect(shortDist ?? 0).toBeGreaterThan(2);
    expect(landingPt).not.toBeNull();

    const landingRing = preview.group.getObjectByName("trajectory_landing_ring");
    const blastRing = preview.group.getObjectByName("trajectory_blast_ring");
    const targetBeacon = preview.group.getObjectByName("trajectory_target_beacon");
    expect(landingRing?.visible).toBe(true);
    expect(blastRing?.visible).toBe(true);
    expect(targetBeacon?.visible).toBe(true);
    expect(blastRing?.scale.x).toBeCloseTo(GADGET_CATALOG.gale_mortar.carveRadius, 3);

    // Stretching power higher sweeps landing bullseye farther across the island, and Acorn Nuke scales blast ring to 7.5m
    preview.update(
      world,
      { gadgetId: "acorn_nuke", origin, direction, power: 0.9, waterLevel: 1.5, charging: true },
      { x: 0, y: 0, z: 0 },
      true,
      true,
    );
    const farDist = preview.getLandingDistanceMeters();
    expect(farDist).not.toBeNull();
    expect(farDist ?? 0).toBeGreaterThan((shortDist ?? 0) + 5);
    expect(blastRing?.scale.x).toBeCloseTo(GADGET_CATALOG.acorn_nuke.carveRadius, 3);

    // Drone view scales bullseye & beacon cleanly while charging and resets in normal view
    preview.update(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.6, waterLevel: 1.5, charging: true },
      { x: 0, y: 0, z: 0 },
      false,
      true,
      null,
      undefined,
      undefined,
      true,
    );
    expect(landingRing?.scale.x ?? 0).toBeGreaterThan(1.2);
    expect(targetBeacon?.scale.y ?? 0).toBeGreaterThan(2.0);

    preview.update(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.6, waterLevel: 1.5, charging: true },
      { x: 0, y: 0, z: 0 },
      false,
      true,
      null,
      undefined,
      undefined,
      false,
    );
    expect(landingRing?.scale.x).toBeCloseTo(1.0, 5);
    expect(targetBeacon?.scale.y).toBeCloseTo(1.0, 5);

    // Hiding clears bullseye, landingPoint, and landing distance cleanly
    preview.update(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.5, charging: true },
      { x: 0, y: 0, z: 0 },
      false,
      false,
    );
    expect(preview.getLandingDistanceMeters()).toBeNull();
    expect(preview.getLandingPoint()).toBeNull();
    expect(blastRing?.visible).toBe(false);
    expect(targetBeacon?.visible).toBe(false);

    expect(() => preview.dispose()).not.toThrow();
  });
});
