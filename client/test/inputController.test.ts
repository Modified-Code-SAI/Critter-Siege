import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  GADGET_CATALOG,
  SdfWorld,
  type GadgetId,
  type OverdriveGadgetId,
} from "@critter/shared";
import {
  CHARGE_SWEEP_RATE,
  DEFAULT_AIM_POWER,
  InputController,
  MAX_AIM_POWER,
  MIN_AIM_POWER,
  MIN_BALLISTIC_RELEASE_SEC,
  OPTIC_VISOR_SWEEP_MULT,
  isChargeFireGadget,
  isInstantFireGadget,
  type InputCallbacks,
  type InputCanvasTarget,
  type InputDocumentTarget,
  type InputGlobalTarget,
  type TabletopOrbitHandler,
} from "../src/game/inputController.js";
import { TrajectoryPreview } from "../src/game/trajectoryPreview.js";
import { DEFAULT_KEYBINDS } from "../src/profile/settingsStore.js";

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
  mockCanvas: InputCanvasTarget;
  canvasBus: EventBus;
  windowBus: EventBus;
  docBus: EventBus;
  firedPowers: number[];
  firedEvents: FiredEvent[];
  selectedIndices: number[];
  cursorAims: Array<{ x: number; y: number }>;
  tabletopOrbits: Array<{ yaw: number; pitch: number; zoom: number }>;
  getUtilityCalls: () => number;
  getBurrowCalls: () => number;
  getNudgeCalls: () => number;
  getOverviewZoomCalls: () => number;
  getToggleArcCalls: () => number;
  getTapFireHints: () => number;
}

function createHarness(): Harness {
  const canvasBus = createEventBus();
  const windowBus = createEventBus();
  const docBus = createEventBus();

  const mockCanvas: InputCanvasTarget = {
    addEventListener: (t, l) => canvasBus.addEventListener(t, l),
    removeEventListener: (t, l) => canvasBus.removeEventListener(t, l),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  };
  const mockWindow: InputGlobalTarget = {
    addEventListener: (t, l) => windowBus.addEventListener(t, l),
    removeEventListener: (t, l) => windowBus.removeEventListener(t, l),
  };
  const mockDoc: InputDocumentTarget = {
    addEventListener: (t, l) => docBus.addEventListener(t, l),
    removeEventListener: (t, l) => docBus.removeEventListener(t, l),
  };

  const firedPowers: number[] = [];
  const firedEvents: FiredEvent[] = [];
  const selectedIndices: number[] = [];
  const cursorAims: Array<{ x: number; y: number }> = [];
  const tabletopOrbits: Array<{ yaw: number; pitch: number; zoom: number }> = [];
  let utilityCalls = 0;
  let burrowCalls = 0;
  let nudgeCalls = 0;
  let overviewZoomCalls = 0;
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
    onSelectGadgetIndex: (idx) => selectedIndices.push(idx),
    onToggleOverviewZoom: () => {
      overviewZoomCalls += 1;
    },
    onCursorAim: (x, y) => {
      cursorAims.push({ x, y });
    },
    onToggleArcMode: () => {
      toggleArcCalls += 1;
    },
    onTapFireHint: () => {
      tapFireHints += 1;
    },
  };

  const orbitHandler: TabletopOrbitHandler = (yaw, pitch, zoom) => {
    tabletopOrbits.push({ yaw, pitch, zoom });
  };

  const controller = new InputController(
    mockCanvas,
    callbacks,
    orbitHandler,
    mockWindow,
    mockDoc,
  );
  controller.setCanAct(true, true, false);
  controller.setAim(0, 0.32);

  return {
    controller,
    mockCanvas,
    canvasBus,
    windowBus,
    docBus,
    firedPowers,
    firedEvents,
    selectedIndices,
    cursorAims,
    tabletopOrbits,
    getUtilityCalls: () => utilityCalls,
    getBurrowCalls: () => burrowCalls,
    getNudgeCalls: () => nudgeCalls,
    getOverviewZoomCalls: () => overviewZoomCalls,
    getToggleArcCalls: () => toggleArcCalls,
    getTapFireHints: () => tapFireHints,
  };
}

describe("InputController — Unified Tabletop Cursor Aim, Right-Drag Orbit & Hold-to-Stretch", () => {
  it("aims via canvas hover (ignoring non-canvas HUD hover when idle), steers live mid-stretch, freezes cursor aim during UI fire button hold, and guards quick taps (< 0.09s)", () => {
    const h = createHarness();
    expect(h.controller.getAimPower()).toBeCloseTo(DEFAULT_AIM_POWER, 5);

    // 1. Canvas hover invokes onCursorAim; non-canvas HUD element hover while idle is ignored
    h.windowBus.dispatch("mousemove", {
      clientX: 320,
      clientY: 210,
      target: h.mockCanvas,
    } as unknown as Event);
    expect(h.cursorAims).toEqual([{ x: 320, y: 210 }]);

    h.windowBus.dispatch("mousemove", {
      clientX: 50,
      clientY: 580,
      target: { tagName: "BUTTON" },
    } as unknown as Event);
    expect(h.cursorAims).toEqual([{ x: 320, y: 210 }]);

    // 2. Scroll wheel always zooms the Tabletop camera
    let prevented = false;
    h.canvasBus.dispatch("wheel", {
      deltaY: -120,
      preventDefault: () => {
        prevented = true;
      },
    } as unknown as Event);
    expect(prevented).toBe(true);
    expect(h.tabletopOrbits.length).toBe(1);
    expect(h.tabletopOrbits[0]?.zoom).toBeLessThan(0);

    // 3. Quick Left-Click tap (< MIN_BALLISTIC_RELEASE_SEC = 0.09s) guards accidental 15% dud and triggers onTapFireHint
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    const quickTapSnap = h.controller.update(MIN_BALLISTIC_RELEASE_SEC * 0.5);
    expect(quickTapSnap.lmbCharging).toBe(true);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.firedPowers).toEqual([]);
    expect(h.getTapFireHints()).toBe(1);

    // 4. Holding LMB immediately sweeps at CHARGE_SWEEP_RATE (0.38/s), allows live mid-stretch steering across the window, and fires exact chargePower
    h.cursorAims.length = 0;
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 410, clientY: 290 } as unknown as Event);
    const holdSnap = h.controller.update(0.2);
    expect(holdSnap.lmbCharging).toBe(true);
    expect(holdSnap.chargePower).toBeCloseTo(
      MIN_AIM_POWER + CHARGE_SWEEP_RATE * 0.2,
      4,
    );
    expect(holdSnap.aimPower).toBeCloseTo(holdSnap.chargePower, 5);

    // Moving mouse mid-stretch continues to steer cursor aim cleanly (even if pointer crosses non-canvas edge)
    h.windowBus.dispatch("mousemove", {
      clientX: 445,
      clientY: 275,
      target: { tagName: "DIV" },
    } as unknown as Event);
    expect(h.cursorAims).toEqual([
      { x: 410, y: 290 },
      { x: 445, y: 275 },
    ]);

    // Keyboard Q/E smoothly orbit the Tabletop camera even mid-stretch
    const orbitsBeforeQ = h.tabletopOrbits.length;
    h.windowBus.dispatch("keydown", { code: "KeyQ", repeat: false } as unknown as Event);
    const afterQSnap = h.controller.update(0.15);
    h.windowBus.dispatch("keyup", { code: "KeyQ" } as unknown as Event);
    expect(h.tabletopOrbits.length).toBe(orbitsBeforeQ + 1);
    expect(h.tabletopOrbits[orbitsBeforeQ]?.yaw).toBeGreaterThan(0.2);

    h.windowBus.dispatch("mouseup", { button: 0, clientX: 445, clientY: 275 } as unknown as Event);
    expect(h.firedPowers.length).toBe(1);
    expect(h.firedPowers[0]).toBeCloseTo(afterQSnap.chargePower, 5);
    expect(h.firedEvents[0]?.perfectLaunch).toBe(false);

    // 5. Holding bottom HUD FIRE button ("ui" charge source) freezes cursor aim so hovering bottom HUD never yanks aim!
    h.cursorAims.length = 0;
    h.controller.startUiFireCharge();
    expect(h.controller.getChargeSource()).toBe("ui");
    h.windowBus.dispatch("mousemove", {
      clientX: 600,
      clientY: 590,
      target: h.mockCanvas,
    } as unknown as Event);
    expect(h.cursorAims).toEqual([]);
    const uiSnap = h.controller.update(0.2);
    h.controller.releaseUiFireCharge();
    expect(h.firedPowers.length).toBe(2);
    expect(h.firedPowers[1]).toBeCloseTo(uiSnap.chargePower, 4);

    // 6. Optic Visor steady charge slows sweep speed by 0.70x
    h.controller.setSteadyCharge(true);
    expect(h.controller.isSteadyCharge()).toBe(true);
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    const steadySnap = h.controller.update(0.2);
    expect(steadySnap.lmbCharging).toBe(true);
    expect(steadySnap.chargePower).toBeCloseTo(
      MIN_AIM_POWER + CHARGE_SWEEP_RATE * OPTIC_VISOR_SWEEP_MULT * 0.2,
      4,
    );
    h.controller.cancelCharge();

    // 7. setAimPower clamps out-of-range values and ignores NaN/Infinity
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

  it("orbits Tabletop camera on Right-Drag when idle, cancels charge WITHOUT orbiting on Right-Click mid-stretch, keeps charge alive on mid-stretch C / MMB arc toggle, bounces at 1.0, and cancels on Escape", () => {
    const h = createHarness();

    // 1. Right-Drag when idle orbits Tabletop camera cleanly without calling onCursorAim
    h.cursorAims.length = 0;
    const orbitsBeforeRmb = h.tabletopOrbits.length;
    h.canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.controller.isRightDragging()).toBe(true);
    h.windowBus.dispatch("mousemove", { clientX: 360, clientY: 320, target: h.mockCanvas } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 2, clientX: 360, clientY: 320 } as unknown as Event);
    expect(h.controller.isRightDragging()).toBe(false);
    expect(h.tabletopOrbits.length).toBe(orbitsBeforeRmb + 1);
    expect(h.cursorAims).toEqual([]);

    // 2. Press RMB while charging -> cancels charge cleanly and ignores orbit for that press!
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    h.controller.update(0.2);
    const orbitsBeforeCancel = h.tabletopOrbits.length;
    h.canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.controller.update(0).lmbCharging).toBe(false);
    expect(h.controller.isRightDragging()).toBe(false);
    h.windowBus.dispatch("mousemove", { clientX: 320, clientY: 330, target: h.mockCanvas } as unknown as Event);
    expect(h.tabletopOrbits.length).toBe(orbitsBeforeCancel);
    h.windowBus.dispatch("mouseup", { button: 2, clientX: 320, clientY: 330 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 320, clientY: 330 } as unknown as Event);
    expect(h.firedEvents).toEqual([]);

    // 3. Pressing C or Middle-Click mid-stretch toggles FLAT / HIGH LOB WITHOUT cancelling or resetting active charge!
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    const beforeToggleSnap = h.controller.update(0.25);
    expect(beforeToggleSnap.lmbCharging).toBe(true);
    const powerBeforeToggle = beforeToggleSnap.chargePower;

    h.windowBus.dispatch("keydown", { code: "KeyC", repeat: false } as unknown as Event);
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
    expect(h.getToggleArcCalls()).toBe(2);
    const afterToggleSnap = h.controller.update(0);
    expect(afterToggleSnap.lmbCharging).toBe(true);
    expect(afterToggleSnap.chargePower).toBeCloseTo(powerBeforeToggle, 5);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(h.firedEvents.length).toBe(1);
    expect(h.firedEvents[0]?.power).toBeCloseTo(powerBeforeToggle, 5);

    // 4. Escape cancels an active charge cleanly, calls preventDefault(), and does NOT call preventDefault() when idle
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

    // 5. Holding past MAX_AIM_POWER smoothly bounces back downward at CHARGE_SWEEP_RATE
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    for (let i = 0; i < 12; i++) {
      h.controller.update(0.2);
    }
    const bouncedSnap = h.controller.update(0.1);
    expect(bouncedSnap.lmbCharging).toBe(true);
    expect(bouncedSnap.distanceAdjustDir).toBe(-1);
    expect(bouncedSnap.chargePower).toBeLessThan(MAX_AIM_POWER);
    h.controller.cancelCharge();

    // 6. Simultaneous keyboard Enter charge + LMB click MUST NOT reset active keyboard chargePower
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
    expect(h.firedEvents.length).toBe(1);
    h.windowBus.dispatch("keyup", { code: "Enter" } as unknown as Event);
    expect(h.firedEvents.length).toBe(2);
    expect(h.firedEvents[1]?.power).toBeCloseTo(powerBeforeLmbClick, 5);

    h.controller.dispose();
  });

  it("supports Enter/custom keyboard fireAlt hold-to-stretch, instant Seeker Firefly / utilities / Gale Scatter, Overdrive Hold-to-Stretch, and Tab overview zoom", () => {
    const h = createHarness();

    // Tab invokes onToggleOverviewZoom and prevents browser focus cycling
    let tabPrevented = false;
    h.windowBus.dispatch("keydown", {
      code: "Tab",
      repeat: false,
      preventDefault: () => {
        tabPrevented = true;
      },
    } as unknown as Event);
    expect(tabPrevented).toBe(true);
    expect(h.getOverviewZoomCalls()).toBe(1);

    // Bare ShiftLeft / ShiftRight and Shift+? must NEVER fire
    h.windowBus.dispatch("keydown", { code: "ShiftLeft", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "ShiftRight", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", {
      code: "Slash",
      key: "?",
      shiftKey: true,
      repeat: false,
    } as unknown as Event);
    expect(h.firedEvents).toEqual([]);

    // Keyboard Enter quick tap (< 0.09s) triggers tap-fire hint without shooting a dud
    let enterPrevented = false;
    h.windowBus.dispatch("keydown", {
      code: "Enter",
      repeat: false,
      preventDefault: () => {
        enterPrevented = true;
      },
    } as unknown as Event);
    expect(enterPrevented).toBe(true);
    h.controller.update(0.04);
    h.windowBus.dispatch("keyup", { code: "Enter" } as unknown as Event);
    expect(h.firedEvents).toEqual([]);
    expect(h.getTapFireHints()).toBe(1);

    // Keyboard Enter held >= 0.09s fires cleanly at exact chargePower
    h.windowBus.dispatch("keydown", { code: "Enter", repeat: false } as unknown as Event);
    h.controller.update(0.25);
    const enterSnap = h.controller.update(0.25);
    expect(enterSnap.lmbCharging).toBe(true);
    h.windowBus.dispatch("keyup", { code: "Enter" } as unknown as Event);
    expect(h.firedEvents.length).toBe(1);
    expect(h.firedEvents[0]?.power).toBeCloseTo(MIN_AIM_POWER + CHARGE_SWEEP_RATE * 0.5, 4);

    // Custom keyboard rebind (fireAlt -> KeyR) hold-to-stretch & release-to-fire (ignored inside INPUT elements)
    h.controller.setKeybinds({ ...DEFAULT_KEYBINDS, fireAlt: "KeyR" });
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
    h.controller.setKeybinds(DEFAULT_KEYBINDS);

    // Tutorial triggerUiFire() fires immediately at DEFAULT_AIM_POWER without tap guard
    h.controller.triggerUiFire();
    expect(h.firedEvents.length).toBe(3);
    expect(h.firedEvents[2]?.power).toBeCloseTo(DEFAULT_AIM_POWER, 5);

    // Seeker Firefly is ALWAYS instant-fire (calling onCursorAim first on click!)
    expect(isInstantFireGadget("seeker_firefly")).toBe(true);
    expect(isChargeFireGadget("seeker_firefly", false)).toBe(false);
    expect(isChargeFireGadget("seeker_firefly", true)).toBe(false);
    h.controller.setSelectedGadget("seeker_firefly");
    h.cursorAims.length = 0;
    const beforeSeeker = h.firedEvents.length;
    h.canvasBus.dispatch("mousedown", { button: 0, clientX: 512, clientY: 240 } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 0, clientX: 512, clientY: 240 } as unknown as Event);
    expect(h.cursorAims).toEqual([{ x: 512, y: 240 }]);
    expect(h.firedEvents.length).toBe(beforeSeeker + 1);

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
      const odSnap = h.controller.update(0.15);
      expect(odSnap.lmbCharging).toBe(true);
      h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
      expect(h.firedEvents.length).toBe(countBefore + 1);
      expect(h.firedEvents[countBefore]?.power).toBeCloseTo(odSnap.chargePower, 5);
    }

    // Utility gadgets (vine_grapple, mend_brew) invoke onUtility immediately
    const utilities: GadgetId[] = ["vine_grapple", "mend_brew"];
    const fireCountBeforeUtils = h.firedEvents.length;
    for (const utilId of utilities) {
      expect(isInstantFireGadget(utilId)).toBe(true);
      expect(isChargeFireGadget(utilId, false)).toBe(false);
      h.controller.setSelectedGadget(utilId);
      const utilBefore = h.getUtilityCalls();
      h.windowBus.dispatch("keydown", { code: "Enter", repeat: false } as unknown as Event);
      h.canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
      h.windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
      h.controller.startUiFireCharge();
      h.controller.releaseUiFireCharge();
      expect(h.getUtilityCalls()).toBe(utilBefore + 3);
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

  it("preserves Space jump/backflip/glide in Tabletop mode, and restricts KO Spectator mode to orbit/zoom/KeyN drone nudge cleanly", () => {
    const h = createHarness();

    // Space jump -> hold glide -> double-tap backflip in Tabletop mode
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

    // KO Spectator Drone mode: blocks WASD, fire, and cursor aim, while Right-Drag, Wheel, Q/E, and KeyN wind nudge work cleanly
    h.controller.setCanAct(false, false, true);
    h.cursorAims.length = 0;
    const orbitsBeforeSpec = h.tabletopOrbits.length;

    h.windowBus.dispatch("mousemove", { clientX: 300, clientY: 200, target: h.mockCanvas } as unknown as Event);
    expect(h.cursorAims).toEqual([]);

    h.canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    h.windowBus.dispatch("mousemove", { clientX: 450, clientY: 320, target: h.mockCanvas } as unknown as Event);
    h.windowBus.dispatch("mouseup", { button: 2, clientX: 450, clientY: 320 } as unknown as Event);
    expect(h.tabletopOrbits.length).toBeGreaterThan(orbitsBeforeSpec);

    const orbitsBeforeWheel = h.tabletopOrbits.length;
    h.canvasBus.dispatch("wheel", { deltaY: 120, preventDefault: () => undefined } as unknown as Event);
    expect(h.tabletopOrbits.length).toBe(orbitsBeforeWheel + 1);
    expect(h.tabletopOrbits[orbitsBeforeWheel]?.zoom).toBeGreaterThan(0);

    h.windowBus.dispatch("keydown", { code: "KeyW", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "Space", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "KeyX", repeat: false } as unknown as Event);
    expect(h.getNudgeCalls()).toBe(0);
    h.windowBus.dispatch("keydown", { code: "KeyN", repeat: false } as unknown as Event);
    h.controller.triggerUiFire();
    const specSnap = h.controller.update(0.1);
    expect(specSnap.forward).toBe(0);
    expect(specSnap.jumpPressed).toBe(false);
    expect(h.firedPowers).toEqual([]);
    expect(h.getNudgeCalls()).toBe(1);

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
      null,
      undefined,
      undefined,
      1.55,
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
      null,
      undefined,
      undefined,
      2.35,
    );
    const longDist = preview.getLandingDistanceMeters();
    expect(longDist ?? 0).toBeGreaterThan((shortDist ?? 0) + 4);
    expect(blastRing?.scale.x).toBeCloseTo(GADGET_CATALOG.acorn_nuke.carveRadius, 3);
    expect(landingRing?.scale.x).toBeGreaterThan(1.5);

    // Idle mode (charging: false) still shows short wind-curved preview guide while hiding full landing ring
    preview.update(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: DEFAULT_AIM_POWER, waterLevel: 1.5, charging: false },
      { x: 0, y: 0, z: 0 },
      false,
      true,
    );
    expect(preview.group.visible).toBe(true);

    // Hidden mode clears cleanly
    preview.update(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.5, waterLevel: 1.5, charging: true },
      { x: 0, y: 0, z: 0 },
      false,
      false,
    );
    expect(preview.group.visible).toBe(false);
    expect(preview.getLandingDistanceMeters()).toBeNull();
    expect(preview.getLandingPoint()).toBeNull();

    preview.dispose();
  });
});
