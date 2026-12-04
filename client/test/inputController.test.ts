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
  InputController,
  MAX_AIM_POWER,
  MIN_AIM_POWER,
  POWER_ADJUST_RATE,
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
    getPointerLockRequests: () => pointerLockRequests,
    setPointerLocked: (locked: boolean) => {
      lockedEl = locked ? mockCanvas : null;
      docBus.dispatch("pointerlockchange", {} as Event);
    },
  };
}

describe("InputController manual distance dial and unified firing", () => {
  it("dials aimPower up with Hold RMB to 1.0, down with Hold LMB to 0.15, holds steady when both held, and persists on release", () => {
    const h = createHarness();
    expect(h.controller.getAimPower()).toBeCloseTo(DEFAULT_AIM_POWER, 5);

    // Hold RMB for 0.2s -> increases by POWER_ADJUST_RATE * 0.2
    h.canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    const upSnap = h.controller.update(0.2);
    expect(upSnap.distanceAdjustDir).toBe(1);
    expect(upSnap.charging).toBe(true);
    expect(upSnap.aimPower).toBeCloseTo(DEFAULT_AIM_POWER + POWER_ADJUST_RATE * 0.2, 4);
    expect(upSnap.chargePower).toBeCloseTo(upSnap.aimPower, 6);

    // Continue holding RMB -> clamps cleanly at MAX_AIM_POWER (1.0)
    for (let i = 0; i < 10; i++) {
      h.controller.update(0.2);
    }
    expect(h.controller.getAimPower()).toBe(MAX_AIM_POWER);

    // Holding BOTH LMB and RMB simultaneously holds steady
    h.controller.setAimPower(0.64);
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    const bothSnap = h.controller.update(0.2);
    expect(bothSnap.distanceAdjustDir).toBe(0);
    expect(bothSnap.charging).toBe(false);
    expect(bothSnap.aimPower).toBeCloseTo(0.64, 5);
    expect(bothSnap.chargePower).toBeCloseTo(0.64, 5);

    // Release RMB while LMB stays held -> decreases aimPower down to MIN_AIM_POWER (0.15)
    h.windowBus.dispatch("mouseup", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    const downSnap = h.controller.update(0.2);
    expect(downSnap.distanceAdjustDir).toBe(-1);
    expect(downSnap.charging).toBe(true);
    expect(downSnap.aimPower).toBeCloseTo(0.64 - POWER_ADJUST_RATE * 0.2, 4);
    expect(downSnap.chargePower).toBeCloseTo(downSnap.aimPower, 6);

    for (let i = 0; i < 10; i++) {
      h.controller.update(0.2);
    }
    expect(h.controller.getAimPower()).toBe(MIN_AIM_POWER);

    // Release LMB -> persists exact dialed aimPower and never misfires
    h.controller.setAimPower(0.73);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    const idleSnap = h.controller.update(0.2);
    expect(idleSnap.distanceAdjustDir).toBe(0);
    expect(idleSnap.charging).toBe(false);
    expect(idleSnap.aimPower).toBeCloseTo(0.73, 5);
    expect(idleSnap.chargePower).toBeCloseTo(0.73, 5);
    expect(h.firedPowers).toEqual([]);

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

  it("dials and fires identically whether Pointer Lock is active OR unlocked with zero swallowed clicks", () => {
    const h = createHarness();
    expect(POWER_ADJUST_RATE).toBe(0.68);
    expect(h.controller.isPointerLocked()).toBe(false);

    // 1. Unlocked RMB dial works immediately on the very first click while requesting pointer lock non-blockingly
    h.canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.getPointerLockRequests()).toBe(1);
    const unlockedUp = h.controller.update(0.2);
    expect(unlockedUp.distanceAdjustDir).toBe(1);
    expect(unlockedUp.aimPower).toBeCloseTo(DEFAULT_AIM_POWER + POWER_ADJUST_RATE * 0.2, 4);

    // Unlocked mousemove while actively dialing distance smoothly aims yaw/pitch while clamping large deltas to [-48, 48]
    const yawBefore = unlockedUp.yaw;
    const pitchBefore = unlockedUp.pitch;
    h.windowBus.dispatch("mousemove", { clientX: 520, clientY: 220 } as unknown as Event);
    const afterUnlockedMove = h.controller.update(0);
    expect(afterUnlockedMove.yaw).toBeCloseTo(yawBefore - 48 * 0.0044, 5);
    expect(afterUnlockedMove.pitch).toBeCloseTo(pitchBefore + 48 * 0.0044, 5);
    h.windowBus.dispatch("mouseup", { button: 2, clientX: 520, clientY: 220 } as unknown as Event);

    // 2. Unlocked Middle-Click fires immediately with exact dialed aimPower (never swallowed!)
    let mmbPrevented = false;
    h.canvasBus.dispatch("mousedown", {
      button: 1,
      clientX: 400,
      clientY: 300,
      preventDefault: () => {
        mmbPrevented = true;
      },
    } as unknown as Event);
    expect(mmbPrevented).toBe(true);
    expect(h.firedPowers.length).toBe(1);
    expect(h.firedPowers[0]).toBeCloseTo(unlockedUp.aimPower, 4);
    h.windowBus.dispatch("mouseup", { button: 1, clientX: 400, clientY: 300 } as unknown as Event);

    // 3. Locked RMB dial + simultaneous mouse-look aims yaw/pitch smoothly while dialing
    h.setPointerLocked(true);
    expect(h.controller.isPointerLocked()).toBe(true);
    h.controller.setAimPower(0.5);
    const lockedStartSnap = h.controller.update(0);
    h.canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mousemove", { movementX: 30, movementY: -20 } as unknown as Event);
    const lockedDial = h.controller.update(0.2);
    expect(lockedDial.distanceAdjustDir).toBe(1);
    expect(lockedDial.aimPower).toBeCloseTo(0.5 + POWER_ADJUST_RATE * 0.2, 4);
    expect(lockedDial.yaw).toBeLessThan(lockedStartSnap.yaw);
    expect(lockedDial.pitch).toBeGreaterThan(lockedStartSnap.pitch);
    h.windowBus.dispatch("mouseup", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);

    // 4. Unlocked drag during RETREAT (!canFire) smoothly orbits camera
    h.setPointerLocked(false);
    h.controller.setCanAct(true, false, false);
    const retreatYawBefore = h.controller.update(0).yaw;
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mousemove", { clientX: 460, clientY: 290 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 460, clientY: 290 } as unknown as Event);
    expect(h.controller.update(0).yaw).not.toBeCloseTo(retreatYawBefore, 3);

    h.controller.dispose();
  });

  it("preserves dialed aimPower across Pointer Lock loss and never blocks firing", () => {
    const h = createHarness();
    h.setPointerLocked(true);
    h.controller.setAimPower(0.42);

    // Dial up while locked
    h.canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    h.controller.update(0.2);
    h.controller.update(0.2);
    const dialed = h.controller.getAimPower();
    expect(dialed).toBeCloseTo(0.42 + POWER_ADJUST_RATE * 0.4, 4);

    // Drop Pointer Lock suddenly (e.g. Escape key or browser focus blip)
    h.setPointerLocked(false);
    expect(h.controller.isPointerLocked()).toBe(false);
    expect(h.controller.getAimPower()).toBeCloseTo(dialed, 5);
    h.windowBus.dispatch("mouseup", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.controller.getAimPower()).toBeCloseTo(dialed, 5);

    // Firing immediately after losing lock still works with exact dialed power
    h.windowBus.dispatch("keydown", { code: "ShiftLeft", repeat: false } as unknown as Event);
    expect(h.firedPowers.length).toBe(1);
    expect(h.firedPowers[0]).toBeCloseTo(dialed, 5);

    h.controller.dispose();
  });

  it("fires reliably via ShiftLeft, ShiftRight, Enter, Middle-Click, and triggerUiFire() for ballistic, Overdrive, melee, and utility gadgets", () => {
    const h = createHarness();
    h.controller.setAimPower(0.77);

    // ShiftLeft (non-repeat only)
    h.windowBus.dispatch("keydown", { code: "ShiftLeft", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "ShiftLeft", repeat: true } as unknown as Event);
    h.windowBus.dispatch("keyup", { code: "ShiftLeft" } as unknown as Event);
    expect(h.firedPowers).toEqual([0.77]);

    // ShiftRight
    h.windowBus.dispatch("keydown", { code: "ShiftRight", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "ShiftRight", repeat: true } as unknown as Event);
    expect(h.firedPowers).toEqual([0.77, 0.77]);

    // Enter (calls preventDefault when canFire)
    let enterPrevented = false;
    h.windowBus.dispatch("keydown", {
      code: "Enter",
      repeat: false,
      preventDefault: () => {
        enterPrevented = true;
      },
    } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "Enter", repeat: true } as unknown as Event);
    h.windowBus.dispatch("keyup", { code: "Enter" } as unknown as Event);
    expect(enterPrevented).toBe(true);
    expect(h.firedPowers).toEqual([0.77, 0.77, 0.77]);

    // Middle-Click (calls preventDefault)
    let mmbPrevented = false;
    h.canvasBus.dispatch("mousedown", {
      button: 1,
      clientX: 300,
      clientY: 250,
      preventDefault: () => {
        mmbPrevented = true;
      },
    } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 1, clientX: 300, clientY: 250 } as unknown as Event);
    expect(mmbPrevented).toBe(true);
    expect(h.firedPowers).toEqual([0.77, 0.77, 0.77, 0.77]);

    // triggerUiFire() + legacy startUiFireCharge() / releaseUiFireCharge() + ergonomic KeyR
    h.controller.triggerUiFire();
    h.controller.startUiFireCharge();
    h.controller.releaseUiFireCharge();
    h.windowBus.dispatch("keydown", { code: "KeyR", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "KeyR", repeat: true } as unknown as Event);
    h.windowBus.dispatch("keydown", {
      code: "KeyR",
      repeat: false,
      target: { tagName: "INPUT" },
    } as unknown as Event);
    h.windowBus.dispatch("keyup", { code: "KeyR" } as unknown as Event);
    expect(h.firedPowers).toEqual([0.77, 0.77, 0.77, 0.77, 0.77, 0.77, 0.77]);

    // Seeker Firefly and all 5 Overdrive weapons use exact dialed aimPower and do NOT fire on Left-Click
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
      expect(h.firedPowers.length).toBe(countBefore);
      h.windowBus.dispatch("keydown", { code: "KeyR", repeat: false } as unknown as Event);
      expect(h.firedPowers.length).toBe(countBefore + 1);
      expect(h.firedPowers[countBefore]).toBeCloseTo(0.84, 5);
    }

    // Utility gadgets (vine_grapple, prism_wall, mend_brew) invoke onUtility across Shift, Enter, KeyR, MMB, LMB, and triggerUiFire
    const utilities: GadgetId[] = ["vine_grapple", "prism_wall", "mend_brew"];
    const fireCountBeforeUtils = h.firedPowers.length;
    for (const utilId of utilities) {
      expect(isInstantFireGadget(utilId)).toBe(true);
      h.controller.setSelectedGadget(utilId);
      const utilBefore = h.getUtilityCalls();
      h.windowBus.dispatch("keydown", { code: "ShiftLeft", repeat: false } as unknown as Event);
      h.windowBus.dispatch("keydown", { code: "Enter", repeat: false } as unknown as Event);
      h.windowBus.dispatch("keydown", { code: "KeyR", repeat: false } as unknown as Event);
      h.canvasBus.dispatch("mousedown", { button: 1, clientX: 400, clientY: 300 } as unknown as Event);
      h.windowBus.dispatch("mouseup", { button: 1, clientX: 400, clientY: 300 } as unknown as Event);
      h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
      h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
      h.controller.triggerUiFire();
      expect(h.getUtilityCalls()).toBe(utilBefore + 6);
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
    h.windowBus.dispatch("keydown", { code: "KeyR", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "Enter", repeat: false } as unknown as Event);
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.canvasBus.dispatch("mousedown", { button: 1, clientX: 400, clientY: 300 } as unknown as Event);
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

  it("preserves Space jump/backflip/glide, V First-Person Visor toggle (never RMB), and Drone click-to-ping & drag-orbit", () => {
    const h = createHarness();

    // RMB NEVER toggles First-Person Visor whether unlocked or locked
    h.canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    h.setPointerLocked(true);
    h.canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.fpStates).toEqual([]);

    // V cleanly toggles First-Person Visor
    h.windowBus.dispatch("keydown", { code: "KeyV", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "KeyV", repeat: false } as unknown as Event);
    expect(h.fpStates).toEqual([true, false]);

    // Space jump -> hold glide -> double-tap backflip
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

    // Drone Recon mode: drag orbits camera, click raycasts ping, wheel zooms, and MMB/Shift do not fire
    const targetPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(30, 30),
      new THREE.MeshBasicMaterial(),
    );
    targetPlane.rotation.x = -Math.PI * 0.5;
    targetPlane.position.set(12, 5, 12);
    targetPlane.updateMatrixWorld();

    h.controller.setRaycastTargets([targetPlane]);
    h.controller.setCanAct(true, true, true);
    expect(h.controller.isPointerLocked()).toBe(false);

    // Drag orbits drone without pinging
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mousemove", { clientX: 450, clientY: 330 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 450, clientY: 330 } as unknown as Event);
    expect(h.droneOrbits.length).toBeGreaterThan(0);
    expect(h.dronePings.length).toBe(0);

    // Clean click (< 6px drag) raycasts ping
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.dronePings.length).toBe(1);
    expect(h.dronePings[0]?.y).toBeCloseTo(5, 1);

    // Wheel zooms drone
    const orbitsBeforeWheel = h.droneOrbits.length;
    h.canvasBus.dispatch("wheel", { deltaY: 120, preventDefault: () => undefined } as unknown as Event);
    expect(h.droneOrbits.length).toBe(orbitsBeforeWheel + 1);
    expect(h.droneOrbits[orbitsBeforeWheel]?.zoom).toBeGreaterThan(0);

    // Firing inputs are blocked while in Drone Recon mode
    h.canvasBus.dispatch("mousedown", { button: 1, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "ShiftLeft", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "Enter", repeat: false } as unknown as Event);
    h.controller.triggerUiFire();
    expect(h.firedPowers).toEqual([]);

    targetPlane.geometry.dispose();
    (targetPlane.material as THREE.Material).dispose();
    h.controller.dispose();
    expect(h.canvasBus.listenerCount()).toBe(0);
    expect(h.windowBus.listenerCount()).toBe(0);
    expect(h.docBus.listenerCount()).toBe(0);
  });

  it("renders full-flight TrajectoryPreview 3D Ground Target Bullseye (inner ring + blast radius ring + vertical beacon) and tracks horizontal landing distance", () => {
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
      { gadgetId: "gale_mortar", origin, direction, power: 0.35, waterLevel: 1.5 },
      { x: 0, y: 0, z: 0 },
      false,
      true,
    );
    const shortDist = preview.getLandingDistanceMeters();
    expect(shortDist).not.toBeNull();
    expect(shortDist ?? 0).toBeGreaterThan(2);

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

    // Hiding clears bullseye and landing distance cleanly
    preview.update(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.5 },
      { x: 0, y: 0, z: 0 },
      false,
      false,
    );
    expect(preview.getLandingDistanceMeters()).toBeNull();
    expect(blastRing?.visible).toBe(false);
    expect(targetBeacon?.visible).toBe(false);

    expect(() => preview.dispose()).not.toThrow();
  });

  it("allows fine-tuning aim yaw, pitch, and power while in Drone Recon on your turn and blocks aim tuning in Spectator Drone", () => {
    const h = createHarness();
    h.controller.setAim(0.25, 0.3);
    h.controller.setAimPower(0.5);
    h.controller.setCanAct(true, true, true);

    // KeyA / ArrowLeft rotates yaw left (+); KeyD / ArrowRight rotates yaw right (-)
    h.windowBus.dispatch("keydown", { code: "KeyA", repeat: false } as unknown as Event);
    const leftSnap = h.controller.update(0.2);
    expect(leftSnap.yaw).toBeCloseTo(0.25 + DRONE_FINE_YAW_RATE * 0.2, 5);
    expect(leftSnap.forward).toBe(0);
    expect(leftSnap.right).toBe(0);
    h.windowBus.dispatch("keyup", { code: "KeyA" } as unknown as Event);

    h.windowBus.dispatch("keydown", { code: "ArrowRight", repeat: false } as unknown as Event);
    const rightSnap = h.controller.update(0.2);
    expect(rightSnap.yaw).toBeCloseTo(0.25, 5);
    h.windowBus.dispatch("keyup", { code: "ArrowRight" } as unknown as Event);

    // KeyW raises pitch; KeyS lowers pitch
    h.windowBus.dispatch("keydown", { code: "KeyW", repeat: false } as unknown as Event);
    const pitchUp = h.controller.update(0.2);
    expect(pitchUp.pitch).toBeCloseTo(0.3 + DRONE_FINE_PITCH_RATE * 0.2, 5);
    h.windowBus.dispatch("keyup", { code: "KeyW" } as unknown as Event);

    h.windowBus.dispatch("keydown", { code: "KeyS", repeat: false } as unknown as Event);
    const pitchDown = h.controller.update(0.2);
    expect(pitchDown.pitch).toBeCloseTo(0.3, 5);
    h.windowBus.dispatch("keyup", { code: "KeyS" } as unknown as Event);

    // ArrowUp / Equal dials power up; ArrowDown / Minus dials power down; holding both holds steady
    h.windowBus.dispatch("keydown", { code: "ArrowUp", repeat: false } as unknown as Event);
    const powUp = h.controller.update(0.2);
    expect(powUp.distanceAdjustDir).toBe(1);
    expect(powUp.charging).toBe(true);
    expect(powUp.aimPower).toBeCloseTo(0.5 + DRONE_FINE_POWER_RATE * 0.2, 5);

    h.windowBus.dispatch("keydown", { code: "ArrowDown", repeat: false } as unknown as Event);
    const bothHeld = h.controller.update(0.2);
    expect(bothHeld.distanceAdjustDir).toBe(0);
    expect(bothHeld.aimPower).toBeCloseTo(powUp.aimPower, 5);
    h.windowBus.dispatch("keyup", { code: "ArrowUp" } as unknown as Event);

    const powDown = h.controller.update(0.2);
    expect(powDown.distanceAdjustDir).toBe(-1);
    expect(powDown.aimPower).toBeCloseTo(0.5, 5);
    h.windowBus.dispatch("keyup", { code: "ArrowDown" } as unknown as Event);

    // Equal (+) increases power, preserved after exiting Drone Recon via Tab to fire
    h.windowBus.dispatch("keydown", { code: "Equal", repeat: false } as unknown as Event);
    const tuned = h.controller.update(0.25);
    h.windowBus.dispatch("keyup", { code: "Equal" } as unknown as Event);
    expect(tuned.aimPower).toBeCloseTo(0.5 + DRONE_FINE_POWER_RATE * 0.25, 5);

    h.controller.setCanAct(true, true, false);
    h.windowBus.dispatch("keydown", { code: "ShiftLeft", repeat: false } as unknown as Event);
    expect(h.firedPowers.length).toBe(1);
    expect(h.firedPowers[0]).toBeCloseTo(tuned.aimPower, 5);

    // Spectator Drone (canFire=false, isDroneMode=true) must NOT alter yaw/pitch/power
    h.controller.setCanAct(false, false, true);
    const specBefore = h.controller.update(0);
    h.windowBus.dispatch("keydown", { code: "KeyA", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "KeyW", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "ArrowUp", repeat: false } as unknown as Event);
    const specAfter = h.controller.update(0.2);
    expect(specAfter.yaw).toBeCloseTo(specBefore.yaw, 5);
    expect(specAfter.pitch).toBeCloseTo(specBefore.pitch, 5);
    expect(specAfter.aimPower).toBeCloseTo(specBefore.aimPower, 5);
    expect(specAfter.distanceAdjustDir).toBe(0);

    h.controller.dispose();
  });

  it("scales TrajectoryPreview landing bullseye and target beacon for overhead legibility in Drone Recon view and resets in normal view", () => {
    const world = new SdfWorld(42, "emerald_spire");
    const spawn = world.findSpawnPoints(2)[0];
    expect(spawn).toBeDefined();
    if (!spawn) return;

    const preview = new TrajectoryPreview();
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
      { gadgetId: "gale_mortar", origin, direction, power: 0.6, waterLevel: 1.5 },
      { x: 0, y: 0, z: 0 },
      false,
      true,
      null,
      undefined,
      undefined,
      true,
    );

    const landingRing = preview.group.getObjectByName("trajectory_landing_ring");
    const blastRing = preview.group.getObjectByName("trajectory_blast_ring");
    const targetBeacon = preview.group.getObjectByName("trajectory_target_beacon");
    expect(preview.group.visible).toBe(true);
    expect(landingRing?.visible).toBe(true);
    expect(blastRing?.visible).toBe(true);
    expect(targetBeacon?.visible).toBe(true);
    expect(landingRing?.scale.x ?? 0).toBeGreaterThan(1.2);
    expect(targetBeacon?.scale.y ?? 0).toBeGreaterThan(2.0);
    expect(preview.getLandingDistanceMeters()).not.toBeNull();

    // Switching back to normal view restores standard 1.0 beacon & landing ring scale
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

    preview.dispose();
  });
});
