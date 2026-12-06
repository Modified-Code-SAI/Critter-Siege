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
  DEFAULT_AIM_POWER,
  DRONE_FINE_PITCH_RATE,
  DRONE_FINE_POWER_RATE,
  DRONE_FINE_YAW_RATE,
  HOLD_CHARGE_SWEEP_RATE,
  HOLD_CHARGE_THRESHOLD_SEC,
  InputController,
  MAX_AIM_POWER,
  MIN_AIM_POWER,
  POWER_ADJUST_RATE,
  VISOR_AIM_SENSITIVITY_MULT,
  WHEEL_POWER_STEP,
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

interface Harness {
  controller: InputController;
  canvasBus: EventBus;
  windowBus: EventBus;
  docBus: EventBus;
  firedPowers: number[];
  selectedIndices: number[];
  fpStates: boolean[];
  dronePings: Vec3[];
  droneOrbits: Array<{ yaw: number; pitch: number; zoom: number }>;
  getUtilityCalls: () => number;
  getBurrowCalls: () => number;
  getNudgeCalls: () => number;
  getToggleDroneCalls: () => number;
  getToggleArcCalls: () => number;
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
  const selectedIndices: number[] = [];
  const fpStates: boolean[] = [];
  const dronePings: Vec3[] = [];
  const droneOrbits: Array<{ yaw: number; pitch: number; zoom: number }> = [];
  let utilityCalls = 0;
  let burrowCalls = 0;
  let nudgeCalls = 0;
  let toggleDroneCalls = 0;
  let toggleArcCalls = 0;

  const callbacks: InputCallbacks = {
    onFire: (p) => firedPowers.push(p),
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
    selectedIndices,
    fpStates,
    dronePings,
    droneOrbits,
    getUtilityCalls: () => utilityCalls,
    getBurrowCalls: () => burrowCalls,
    getNudgeCalls: () => nudgeCalls,
    getToggleDroneCalls: () => toggleDroneCalls,
    getToggleArcCalls: () => toggleArcCalls,
    getPointerLockRequests: () => pointerLockRequests,
    setPointerLocked: (locked: boolean) => {
      lockedEl = locked ? mockCanvas : null;
      docBus.dispatch("pointerlockchange", {} as Event);
    },
  };
}

describe("InputController Hybrid Modern Artillery controls", () => {
  it("dials power smoothly via Scroll Wheel and [/] or -/+ keys and fires immediately on quick Left-Click", () => {
    const h = createHarness();
    expect(h.controller.getAimPower()).toBeCloseTo(DEFAULT_AIM_POWER, 5);

    // Scroll wheel up increases power by WHEEL_POWER_STEP; scroll down decreases
    let prevented = false;
    h.canvasBus.dispatch("wheel", {
      deltaY: -120,
      preventDefault: () => {
        prevented = true;
      },
    } as unknown as Event);
    expect(prevented).toBe(true);
    expect(h.controller.getAimPower()).toBeCloseTo(
      DEFAULT_AIM_POWER + WHEEL_POWER_STEP,
      5,
    );
    const wheelSnap = h.controller.update(0.05);
    expect(wheelSnap.distanceAdjustDir).toBe(1);

    h.canvasBus.dispatch("wheel", {
      deltaY: 120,
      preventDefault: () => undefined,
    } as unknown as Event);
    expect(h.controller.getAimPower()).toBeCloseTo(DEFAULT_AIM_POWER, 5);

    // BracketRight / BracketLeft keyboard power dialing works cleanly for trackpad users
    h.windowBus.dispatch("keydown", { code: "BracketRight", repeat: false } as unknown as Event);
    const upSnap = h.controller.update(0.2);
    expect(upSnap.distanceAdjustDir).toBe(1);
    expect(upSnap.aimPower).toBeCloseTo(DEFAULT_AIM_POWER + POWER_ADJUST_RATE * 0.2, 4);
    h.windowBus.dispatch("keyup", { code: "BracketRight" } as unknown as Event);

    h.windowBus.dispatch("keydown", { code: "BracketLeft", repeat: false } as unknown as Event);
    const downSnap = h.controller.update(0.2);
    expect(downSnap.distanceAdjustDir).toBe(-1);
    expect(downSnap.aimPower).toBeCloseTo(DEFAULT_AIM_POWER, 4);
    h.windowBus.dispatch("keyup", { code: "BracketLeft" } as unknown as Event);

    // Quick LMB tap (< HOLD_CHARGE_THRESHOLD_SEC, no drag) fires immediately at exact dialed power
    h.controller.setAimPower(0.73);
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.controller.update(0.05);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.firedPowers.length).toBe(1);
    expect(h.firedPowers[0]).toBeCloseTo(0.73, 5);

    // Unlocked LMB camera drag (>= 6px) orbits view smoothly and NEVER accidentally fires on release
    const yawBeforeDrag = h.controller.update(0).yaw;
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mousemove", { clientX: 460, clientY: 310 } as unknown as Event);
    h.controller.update(0.25);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 460, clientY: 310 } as unknown as Event);
    expect(h.controller.update(0).yaw).not.toBeCloseTo(yawBeforeDrag, 3);
    expect(h.firedPowers.length).toBe(1);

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

  it("supports Hold-LMB-to-Charge sweep with ping-pong bounce, Release-to-Fire, and RMB Cancel restoring pre-dialed power", () => {
    const h = createHarness();
    h.setPointerLocked(true);
    h.controller.setAimPower(0.72);

    // Hold LMB past HOLD_CHARGE_THRESHOLD_SEC -> starts sweeping up from MIN_AIM_POWER
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    const earlySnap = h.controller.update(0.1);
    expect(earlySnap.lmbCharging).toBe(false);
    expect(earlySnap.aimPower).toBeCloseTo(0.72, 5);

    const startChargeSnap = h.controller.update(HOLD_CHARGE_THRESHOLD_SEC);
    expect(startChargeSnap.lmbCharging).toBe(true);
    expect(startChargeSnap.charging).toBe(true);
    expect(startChargeSnap.aimPower).toBeGreaterThanOrEqual(MIN_AIM_POWER);
    expect(startChargeSnap.aimPower).toBeLessThan(0.5);

    // Continue charging -> sweeps upward by HOLD_CHARGE_SWEEP_RATE * dt
    const midCharge = h.controller.update(0.2);
    expect(midCharge.lmbCharging).toBe(true);
    expect(midCharge.aimPower).toBeCloseTo(
      startChargeSnap.aimPower + HOLD_CHARGE_SWEEP_RATE * 0.2,
      4,
    );

    // Press RMB while charging -> cancels charge cleanly, restores pre-dialed 0.72, and does NOT zoom visor or fire!
    h.canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.fpStates).toEqual([]);
    expect(h.controller.getAimPower()).toBeCloseTo(0.72, 5);
    h.windowBus.dispatch("mouseup", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.firedPowers).toEqual([]);

    // Hold LMB again -> charge up and release -> fires at the exact charged power!
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.controller.update(HOLD_CHARGE_THRESHOLD_SEC + 0.02);
    const chargedSnap = h.controller.update(0.25);
    expect(chargedSnap.lmbCharging).toBe(true);
    const expectedFirePower = chargedSnap.aimPower;
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.firedPowers.length).toBe(1);
    expect(h.firedPowers[0]).toBeCloseTo(expectedFirePower, 5);

    // Holding past MAX_AIM_POWER smoothly bounces back downward
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    for (let i = 0; i < 12; i++) {
      h.controller.update(0.15);
    }
    const bouncedSnap = h.controller.update(0.15);
    expect(bouncedSnap.lmbCharging).toBe(true);
    expect(bouncedSnap.distanceAdjustDir).toBe(-1);
    h.controller.cancelCharge();
    expect(h.controller.update(0).lmbCharging).toBe(false);

    h.controller.dispose();
  });

  it("supports Hold-RMB smooth Optic Visor zoom with precision sensitivity alongside sticky V toggle and C / MMB Arc Mode toggle", () => {
    const h = createHarness();
    h.setPointerLocked(true);

    // Measure normal mouse-look sensitivity
    const yaw0 = h.controller.update(0).yaw;
    h.windowBus.dispatch("mousemove", { movementX: 100, movementY: 0 } as unknown as Event);
    const normalDelta = Math.abs(h.controller.update(0).yaw - yaw0);

    // Hold RMB -> enters Optic Visor zoom with reduced precision sensitivity (0.55x)
    h.canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.fpStates).toEqual([true]);
    expect(h.controller.update(0).rmbZooming).toBe(true);

    const yawVisor0 = h.controller.update(0).yaw;
    h.windowBus.dispatch("mousemove", { movementX: 100, movementY: 0 } as unknown as Event);
    const visorDelta = Math.abs(h.controller.update(0).yaw - yawVisor0);
    expect(visorDelta).toBeCloseTo(normalDelta * VISOR_AIM_SENSITIVITY_MULT, 5);

    // Release RMB -> returns smoothly to Over-the-Shoulder
    h.windowBus.dispatch("mouseup", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.fpStates).toEqual([true, false]);
    expect(h.controller.update(0).rmbZooming).toBe(false);

    // Sticky V toggle keeps Visor active even after holding & releasing RMB
    h.windowBus.dispatch("keydown", { code: "KeyV", repeat: false } as unknown as Event);
    expect(h.fpStates).toEqual([true, false, true]);
    h.canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.fpStates).toEqual([true, false, true]);
    h.windowBus.dispatch("keydown", { code: "KeyV", repeat: false } as unknown as Event);
    expect(h.fpStates).toEqual([true, false, true, false]);

    // KeyC and Middle-Click toggle High-Lob vs Flat-Shot arc mode cleanly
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

    h.controller.dispose();
  });

  it("fires reliably via LMB, Enter, KeyR, and triggerUiFire() without misfiring on Shift or Shift+?", () => {
    const h = createHarness();
    h.controller.setAimPower(0.77);

    // Bare ShiftLeft / ShiftRight and Shift+? must NEVER fire the active weapon
    h.windowBus.dispatch("keydown", { code: "ShiftLeft", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "ShiftRight", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", {
      code: "Slash",
      key: "?",
      shiftKey: true,
      repeat: false,
    } as unknown as Event);
    expect(h.firedPowers).toEqual([]);

    // Enter / triggerUiFire / KeyR fire cleanly at dialed power
    let enterPrevented = false;
    h.windowBus.dispatch("keydown", {
      code: "Enter",
      repeat: false,
      preventDefault: () => {
        enterPrevented = true;
      },
    } as unknown as Event);
    expect(enterPrevented).toBe(true);
    h.controller.triggerUiFire();
    h.windowBus.dispatch("keydown", { code: "KeyR", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", {
      code: "KeyR",
      repeat: false,
      target: { tagName: "INPUT" },
    } as unknown as Event);
    expect(h.firedPowers).toEqual([0.77, 0.77, 0.77]);

    // Seeker Firefly and all 5 Overdrive weapons fire cleanly on LMB click at exact dialed power
    const overdriveAndBallistic: Array<GadgetId | OverdriveGadgetId> = [
      "seeker_firefly",
      "napalm_bomb",
      "thunder_barrage",
      "meteor_swarm",
      "singularity_rift",
      "acorn_nuke",
    ];
    for (const gadgetId of overdriveAndBallistic) {
      expect(isInstantFireGadget(gadgetId)).toBe(false);
      h.controller.setSelectedGadget(gadgetId);
      h.controller.setAimPower(0.84);
      const countBefore = h.firedPowers.length;
      h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
      h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
      expect(h.firedPowers.length).toBe(countBefore + 1);
      expect(h.firedPowers[countBefore]).toBeCloseTo(0.84, 5);
    }

    // Utility gadgets (vine_grapple, prism_wall, mend_brew) invoke onUtility on LMB, Enter, KeyR, and triggerUiFire (not bare Shift)
    const utilities: GadgetId[] = ["vine_grapple", "prism_wall", "mend_brew"];
    const fireCountBeforeUtils = h.firedPowers.length;
    for (const utilId of utilities) {
      expect(isInstantFireGadget(utilId)).toBe(true);
      h.controller.setSelectedGadget(utilId);
      const utilBefore = h.getUtilityCalls();
      h.windowBus.dispatch("keydown", { code: "ShiftLeft", repeat: false } as unknown as Event);
      h.windowBus.dispatch("keydown", { code: "Enter", repeat: false } as unknown as Event);
      h.windowBus.dispatch("keydown", { code: "KeyR", repeat: false } as unknown as Event);
      h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
      h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
      h.controller.triggerUiFire();
      expect(h.getUtilityCalls()).toBe(utilBefore + 4);
    }
    expect(h.firedPowers.length).toBe(fireCountBeforeUtils);

    // Quake Club (Gale Scatter) fires immediately at MAX_AIM_POWER (1.0) on both triggerUiFire and Left-Click
    h.controller.setSelectedGadget("quake_club");
    h.controller.setAimPower(0.32);
    const beforeScatterCount = h.firedPowers.length;
    h.controller.triggerUiFire();
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.firedPowers.length).toBe(beforeScatterCount + 2);
    expect(h.firedPowers[beforeScatterCount]).toBe(MAX_AIM_POWER);
    expect(h.firedPowers[beforeScatterCount + 1]).toBe(MAX_AIM_POWER);

    // Cannot fire when canFire is false
    h.controller.setCanAct(true, false, false);
    const finalFireCount = h.firedPowers.length;
    h.windowBus.dispatch("keydown", { code: "ShiftLeft", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "Enter", repeat: false } as unknown as Event);
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.controller.triggerUiFire();
    expect(h.firedPowers.length).toBe(finalFireCount);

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

  it("preserves Space jump/backflip/glide outside Drone, AND allows direct firing + click-to-aim + fine-tuning inside Drone Recon", () => {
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

    // Drone Recon mode: drag orbits camera, click raycasts target/ping, wheel zooms, and Space/Enter/Shift/LAUNCH fire directly!
    const targetPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(30, 30),
      new THREE.MeshBasicMaterial(),
    );
    targetPlane.rotation.x = -Math.PI * 0.5;
    targetPlane.position.set(12, 5, 12);
    targetPlane.updateMatrixWorld();

    h.controller.setRaycastTargets([targetPlane]);
    h.controller.setAim(0.25, 0.3);
    h.controller.setAimPower(0.62);
    h.controller.setCanAct(true, true, true);
    expect(h.controller.isPointerLocked()).toBe(false);

    // Drag orbits drone without pinging
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mousemove", { clientX: 450, clientY: 330 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 450, clientY: 330 } as unknown as Event);
    expect(h.droneOrbits.length).toBeGreaterThan(0);
    expect(h.dronePings.length).toBe(0);

    // Clean click (< 6px drag) raycasts target for Drone click-to-auto-aim & ping
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.dronePings.length).toBe(1);
    expect(h.dronePings[0]?.y).toBeCloseTo(5, 1);

    // Wheel still zooms drone camera
    const orbitsBeforeWheel = h.droneOrbits.length;
    h.canvasBus.dispatch("wheel", { deltaY: 120, preventDefault: () => undefined } as unknown as Event);
    expect(h.droneOrbits.length).toBe(orbitsBeforeWheel + 1);
    expect(h.droneOrbits[orbitsBeforeWheel]?.zoom).toBeGreaterThan(0);

    // Fine-tuning aim in Drone Recon: A/D yaw, W/S pitch, Up/Down power
    h.windowBus.dispatch("keydown", { code: "KeyA", repeat: false } as unknown as Event);
    const leftSnap = h.controller.update(0.2);
    expect(leftSnap.yaw).toBeCloseTo(0.25 + DRONE_FINE_YAW_RATE * 0.2, 5);
    h.windowBus.dispatch("keyup", { code: "KeyA" } as unknown as Event);

    h.windowBus.dispatch("keydown", { code: "KeyW", repeat: false } as unknown as Event);
    const pitchUp = h.controller.update(0.2);
    expect(pitchUp.pitch).toBeCloseTo(0.3 + DRONE_FINE_PITCH_RATE * 0.2, 5);
    h.windowBus.dispatch("keyup", { code: "KeyW" } as unknown as Event);

    h.windowBus.dispatch("keydown", { code: "ArrowUp", repeat: false } as unknown as Event);
    const powUp = h.controller.update(0.2);
    expect(powUp.aimPower).toBeCloseTo(0.62 + DRONE_FINE_POWER_RATE * 0.2, 5);
    h.windowBus.dispatch("keyup", { code: "ArrowUp" } as unknown as Event);

    // Direct firing right from Drone Recon via Space, Enter, and LAUNCH button (bare Shift does not fire)
    const expectedDronePower = powUp.aimPower;
    h.windowBus.dispatch("keydown", { code: "Space", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keyup", { code: "Space" } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "Enter", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "ShiftLeft", repeat: false } as unknown as Event);
    h.controller.triggerUiFire();
    expect(h.firedPowers.length).toBe(3);
    expect(h.firedPowers[0]).toBeCloseTo(expectedDronePower, 5);

    // Spectator Drone (canFire=false) must NOT fire or alter aim
    h.controller.setCanAct(false, false, true);
    const specBefore = h.controller.update(0);
    h.windowBus.dispatch("keydown", { code: "KeyA", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "Space", repeat: false } as unknown as Event);
    h.controller.triggerUiFire();
    const specAfter = h.controller.update(0.2);
    expect(specAfter.yaw).toBeCloseTo(specBefore.yaw, 5);
    expect(h.firedPowers.length).toBe(3);

    targetPlane.geometry.dispose();
    (targetPlane.material as THREE.Material).dispose();
    h.controller.dispose();
    expect(h.canvasBus.listenerCount()).toBe(0);
    expect(h.windowBus.listenerCount()).toBe(0);
    expect(h.docBus.listenerCount()).toBe(0);
  });

  it("renders full-flight TrajectoryPreview 3D Ground Target Bullseye, exposes landingPoint, and amplifies charge wave", () => {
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

    // Dialing power higher sweeps landing bullseye farther across the island, and Acorn Nuke scales blast ring to 7.5m
    preview.update(
      world,
      { gadgetId: "acorn_nuke", origin, direction, power: 0.9, waterLevel: 1.5 },
      { x: 0, y: 0, z: 0 },
      true,
      true,
    );
    const farDist = preview.getLandingDistanceMeters();
    expect(farDist).not.toBeNull();
    expect(farDist ?? 0).toBeGreaterThan((shortDist ?? 0) + 5);
    expect(blastRing?.scale.x).toBeCloseTo(GADGET_CATALOG.acorn_nuke.carveRadius, 3);

    // Drone view scales bullseye & beacon cleanly and resets in normal view
    preview.update(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.6, waterLevel: 1.5 },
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
      { gadgetId: "gale_mortar", origin, direction, power: 0.6, waterLevel: 1.5 },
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
      { gadgetId: "gale_mortar", origin, direction, power: 0.5 },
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
