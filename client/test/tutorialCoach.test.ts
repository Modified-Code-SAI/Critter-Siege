import { GADGET_CATALOG, type GadgetId } from "@critter/shared";
import { describe, expect, it } from "vitest";
import {
  getCompactWeaponCue,
  shouldFreezeSoloTurnClock,
  TUTORIAL_STEPS,
  TUTORIAL_STORAGE_KEY,
  TutorialStore,
  type LiveShotContext,
  type TutorialStorageLike,
} from "../src/game/tutorialCoach.js";

function createMemoryStorage(): TutorialStorageLike & {
  data: Map<string, string>;
} {
  const data = new Map<string, string>();
  return {
    data,
    getItem(key: string): string | null {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      data.set(key, value);
    },
  };
}

function makeBaseContext(
  overrides: Partial<LiveShotContext> = {},
): LiveShotContext {
  return {
    gadgetId: "gale_mortar",
    cameraMode: "tabletop",
    arcMode: "direct",
    windSpeed: 1.0,
    windDrift: { totalMeters: 0.4, lateralMeters: 0.2, rangeMeters: 0.2 },
    aimTargetLocked: false,
    aimLandsInWater: false,
    dronePingActive: false,
    seekerHomingLocked: false,
    anyRivalGuarded: false,
    isMyTurn: true,
    phase: "ACTIVE",
    ...overrides,
  };
}

describe("TutorialStore & 4-Step Tabletop Guided Walkthrough", () => {
  it("defaults to ON at Step 1 and persists toggle, progress, skip, and replay in storage", () => {
    const storage = createMemoryStorage();
    const store = new TutorialStore(storage);

    expect(store.isEnabled()).toBe(true);
    expect(store.isWalkthroughCompleted()).toBe(false);
    expect(store.getCurrentStepIndex()).toBe(0);
    expect(store.getActiveStep()?.id).toBe("aim_rival");
    expect(TUTORIAL_STEPS.length).toBe(4);

    // Every guided step has a spotlight target, big headline, at least 1 clickable button, and zero Drone/Visor jargon
    for (const step of TUTORIAL_STEPS) {
      expect(step.headline.length).toBeGreaterThan(8);
      expect(step.subline.length).toBeGreaterThan(10);
      expect(step.spotlight).not.toBe("none");
      expect(step.buttons.length).toBeGreaterThanOrEqual(1);
      const text = `${step.headline} ${step.subline}`.toLowerCase();
      expect(text).not.toContain("drone");
      expect(text).not.toContain("visor");
    }

    expect(store.toggleEnabled()).toBe(false);
    expect(store.getActiveStep()).toBeNull();
    expect(storage.data.has(TUTORIAL_STORAGE_KEY)).toBe(true);

    // Reloading from storage restores OFF preference cleanly
    const reloaded = new TutorialStore(storage);
    expect(reloaded.isEnabled()).toBe(false);
    expect(reloaded.setEnabled(true)).toBe(true);
    expect(reloaded.getActiveStep()?.id).toBe("aim_rival");

    // Skip moves straight to compact 1-line weapon cues while keeping Tutorial ON
    reloaded.skipWalkthrough();
    expect(reloaded.isEnabled()).toBe(true);
    expect(reloaded.isWalkthroughCompleted()).toBe(true);
    expect(reloaded.getActiveStep()).toBeNull();

    // Replay restarts cleanly from Step 1
    reloaded.replayWalkthrough();
    expect(reloaded.isEnabled()).toBe(true);
    expect(reloaded.isWalkthroughCompleted()).toBe(false);
    expect(reloaded.getCurrentStepIndex()).toBe(0);
    expect(reloaded.getSnapshot().completedSteps).toEqual([]);
  });

  it("auto-advances through all 4 guided Tabletop steps and transitions cleanly into walkthroughCompleted", () => {
    const storage = createMemoryStorage();
    const store = new TutorialStore(storage);

    expect(store.recordAction("aim_rival")).toBe(true);
    expect(store.getActiveStep()?.id).toBe("try_lob");

    expect(store.recordAction("toggle_arc")).toBe(true);
    expect(store.getActiveStep()?.id).toBe("switch_weapon");

    expect(store.recordAction("switch_weapon_or_armory")).toBe(true);
    expect(store.getActiveStep()?.id).toBe("fire_launch");

    expect(store.recordAction("fire_shot")).toBe(true);
    expect(store.isWalkthroughCompleted()).toBe(true);
    expect(store.getActiveStep()).toBeNull();
    expect(store.getSnapshot().completedSteps).toHaveLength(4);

    // Manual step back re-opens walkthrough on prior step
    store.prevStep();
    expect(store.isWalkthroughCompleted()).toBe(false);
    expect(store.getCurrentStepIndex()).toBe(2);
    store.nextStep();
    expect(store.getCurrentStepIndex()).toBe(3);
    store.nextStep();
    expect(store.isWalkthroughCompleted()).toBe(true);
  });

  it("recovers gracefully from corrupted or legacy 6-step storage payloads", () => {
    const storage = createMemoryStorage();
    storage.setItem(TUTORIAL_STORAGE_KEY, "{not-valid-json");
    const store = new TutorialStore(storage);
    expect(store.isEnabled()).toBe(true);
    expect(store.isWalkthroughCompleted()).toBe(false);
    expect(store.getCurrentStepIndex()).toBe(0);

    // Legacy out-of-range step index clamps cleanly
    storage.setItem(
      TUTORIAL_STORAGE_KEY,
      JSON.stringify({
        enabled: true,
        walkthroughCompleted: false,
        currentStepIndex: 5,
        completedSteps: ["open_drone", "try_lob"],
      }),
    );
    const migrated = new TutorialStore(storage);
    expect(migrated.getCurrentStepIndex()).toBe(3);
    expect(migrated.getSnapshot().completedSteps).toEqual(["try_lob"]);
  });
});

describe("shouldFreezeSoloTurnClock", () => {
  it("freezes ONLY in solo sandbox mode during local player's ACTIVE turn while walkthrough is active", () => {
    const store = new TutorialStore(null);
    const activeState = store.getSnapshot();

    expect(
      shouldFreezeSoloTurnClock({
        isSandbox: true,
        tutorialState: activeState,
        isMyTurn: true,
        phase: "ACTIVE",
      }),
    ).toBe(true);

    // Never freezes online multiplayer rooms
    expect(
      shouldFreezeSoloTurnClock({
        isSandbox: false,
        tutorialState: activeState,
        isMyTurn: true,
        phase: "ACTIVE",
      }),
    ).toBe(false);

    // Never freezes rival turns or non-ACTIVE phases
    expect(
      shouldFreezeSoloTurnClock({
        isSandbox: true,
        tutorialState: activeState,
        isMyTurn: false,
        phase: "ACTIVE",
      }),
    ).toBe(false);
    expect(
      shouldFreezeSoloTurnClock({
        isSandbox: true,
        tutorialState: activeState,
        isMyTurn: true,
        phase: "RETREAT",
      }),
    ).toBe(false);

    // Unfreezes once walkthrough is completed or Tutorial is toggled OFF
    store.skipWalkthrough();
    expect(
      shouldFreezeSoloTurnClock({
        isSandbox: true,
        tutorialState: store.getSnapshot(),
        isMyTurn: true,
        phase: "ACTIVE",
      }),
    ).toBe(false);

    store.replayWalkthrough();
    store.setEnabled(false);
    expect(
      shouldFreezeSoloTurnClock({
        isSandbox: true,
        tutorialState: store.getSnapshot(),
        isMyTurn: true,
        phase: "ACTIVE",
      }),
    ).toBe(false);
  });
});

describe("getCompactWeaponCue", () => {
  it("provides a crisp 1-line bold Tabletop cue for every single gadget in GADGET_CATALOG with zero stale Drone/Visor wording", () => {
    const allGadgets = Object.keys(GADGET_CATALOG) as GadgetId[];
    expect(allGadgets.length).toBeGreaterThanOrEqual(14);

    for (const gadgetId of allGadgets) {
      const cue = getCompactWeaponCue(makeBaseContext({ gadgetId }));
      expect(cue.gadgetId).toBe(gadgetId);
      expect(cue.gadgetName).toBe(GADGET_CATALOG[gadgetId].name);
      expect(cue.headline.length).toBeGreaterThan(15);
      expect(cue.quickButtons.length).toBeGreaterThanOrEqual(1);
      expect(cue.headline.toLowerCase()).not.toContain("drone");
      expect(cue.headline.toLowerCase()).not.toContain("visor");
    }
  });

  it("adapts the 1-line cue to Retreat, Rival Turn, Seeker Homing Lock, Water Warning, and Strong Wind in Tabletop language", () => {
    const aimStep = TUTORIAL_STEPS.find((s) => s.id === "aim_rival");
    const fireLaunchStep = TUTORIAL_STEPS.find((s) => s.id === "fire_launch");
    expect(aimStep?.headline).toContain("POINT AT A RIVAL");
    expect(fireLaunchStep?.headline).toBe("HOLD TO STRETCH, RELEASE TO SHOOT!");
    expect(fireLaunchStep?.subline).toContain("Hold Left-Click");

    // Verify ZERO obsolete Gold Notch, Scroll Range, Drone, or Visor jargon remains in walkthrough steps
    for (const step of TUTORIAL_STEPS) {
      const combined = `${step.headline} ${step.subline}`.toLowerCase();
      expect(combined).not.toContain("gold notch");
      expect(combined).not.toContain("scroll range");
      expect(combined).not.toContain("+10% perfect launch");
      expect(combined).not.toContain("drone");
      expect(combined).not.toContain("visor");
    }

    const retreat = getCompactWeaponCue(makeBaseContext({ phase: "RETREAT" }));
    expect(retreat.tone).toBe("ready");
    expect(retreat.headline).toContain("RETREAT");

    const rival = getCompactWeaponCue(makeBaseContext({ isMyTurn: false }));
    expect(rival.tone).toBe("info");
    expect(rival.headline).toContain("RIVAL TURN");
    expect(rival.headline).toContain("Right-Drag");
    expect(rival.quickButtons).toEqual([]);

    const seekerUnlocked = getCompactWeaponCue(
      makeBaseContext({
        gadgetId: "seeker_firefly",
        seekerHomingLocked: false,
      }),
    );
    expect(seekerUnlocked.tone).toBe("warn");
    expect(seekerUnlocked.headline).toContain("HOMING LOCK");
    expect(seekerUnlocked.headline.toLowerCase()).not.toContain("drone");

    const seekerLocked = getCompactWeaponCue(
      makeBaseContext({
        gadgetId: "seeker_firefly",
        seekerHomingLocked: true,
      }),
    );
    expect(seekerLocked.tone).toBe("homing");
    expect(seekerLocked.headline).toContain("HOMING LOCK READY");

    const water = getCompactWeaponCue(
      makeBaseContext({ aimLandsInWater: true, arcMode: "direct" }),
    );
    expect(water.tone).toBe("warn");
    expect(water.headline).toContain("WATER SPLASH");

    const noOracleLock = getCompactWeaponCue(
      makeBaseContext({ aimTargetLocked: true, anyRivalGuarded: true }),
    );
    expect(noOracleLock.headline).not.toContain("TARGET IN BLAST ZONE");
    expect(noOracleLock.headline).not.toContain("TARGET LOCKED");
    expect(noOracleLock.headline.toLowerCase()).not.toContain("gold notch");
    expect(noOracleLock.headline).toContain("Hold Left-Click or FIRE");

    const windy = getCompactWeaponCue(
      makeBaseContext({
        windSpeed: 2.8,
        windDrift: null,
      }),
    );
    expect(windy.tone).toBe("wind");
    expect(windy.headline).toContain("Strong wind (2.8 m/s)");
  });
});
