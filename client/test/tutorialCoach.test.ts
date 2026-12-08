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
    cameraMode: "over_shoulder",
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

describe("TutorialStore & 6-Step Guided Walkthrough", () => {
  it("defaults to ON at Step 1 and persists toggle, progress, skip, and replay in storage", () => {
    const storage = createMemoryStorage();
    const store = new TutorialStore(storage);

    expect(store.isEnabled()).toBe(true);
    expect(store.isWalkthroughCompleted()).toBe(false);
    expect(store.getCurrentStepIndex()).toBe(0);
    expect(store.getActiveStep()?.id).toBe("open_drone");
    expect(TUTORIAL_STEPS.length).toBe(6);

    // Every guided step has a spotlight target, big headline, and at least 1 clickable banner button
    for (const step of TUTORIAL_STEPS) {
      expect(step.headline.length).toBeGreaterThan(8);
      expect(step.subline.length).toBeGreaterThan(10);
      expect(step.spotlight).not.toBe("none");
      expect(step.buttons.length).toBeGreaterThanOrEqual(1);
    }

    expect(store.toggleEnabled()).toBe(false);
    expect(store.getActiveStep()).toBeNull();
    expect(storage.data.has(TUTORIAL_STORAGE_KEY)).toBe(true);

    // Reloading from storage restores OFF preference cleanly
    const reloaded = new TutorialStore(storage);
    expect(reloaded.isEnabled()).toBe(false);
    expect(reloaded.setEnabled(true)).toBe(true);
    expect(reloaded.getActiveStep()?.id).toBe("open_drone");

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

  it("auto-advances through all 6 guided steps and transitions cleanly into walkthroughCompleted", () => {
    const storage = createMemoryStorage();
    const store = new TutorialStore(storage);

    expect(store.recordAction("open_drone")).toBe(true);
    expect(store.getActiveStep()?.id).toBe("pick_enemy");

    expect(store.recordAction("drone_target")).toBe(true);
    expect(store.getActiveStep()?.id).toBe("try_lob");

    expect(store.recordAction("toggle_arc")).toBe(true);
    expect(store.getActiveStep()?.id).toBe("try_visor");

    expect(store.recordAction("open_visor")).toBe(true);
    expect(store.getActiveStep()?.id).toBe("switch_weapon");

    expect(store.recordAction("switch_weapon_or_armory")).toBe(true);
    expect(store.getActiveStep()?.id).toBe("fire_launch");

    expect(store.recordAction("fire_shot")).toBe(true);
    expect(store.isWalkthroughCompleted()).toBe(true);
    expect(store.getActiveStep()).toBeNull();
    expect(store.getSnapshot().completedSteps).toHaveLength(6);

    // Manual step back re-opens walkthrough on prior step
    store.prevStep();
    expect(store.isWalkthroughCompleted()).toBe(false);
    expect(store.getCurrentStepIndex()).toBe(4);
    store.nextStep();
    expect(store.getCurrentStepIndex()).toBe(5);
    store.nextStep();
    expect(store.isWalkthroughCompleted()).toBe(true);
  });

  it("recovers gracefully from corrupted storage payloads", () => {
    const storage = createMemoryStorage();
    storage.setItem(TUTORIAL_STORAGE_KEY, "{not-valid-json");
    const store = new TutorialStore(storage);
    expect(store.isEnabled()).toBe(true);
    expect(store.isWalkthroughCompleted()).toBe(false);
    expect(store.getCurrentStepIndex()).toBe(0);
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
  it("provides a crisp 1-line bold cue for every single gadget in GADGET_CATALOG", () => {
    const allGadgets = Object.keys(GADGET_CATALOG) as GadgetId[];
    expect(allGadgets.length).toBeGreaterThanOrEqual(15);

    for (const gadgetId of allGadgets) {
      const cue = getCompactWeaponCue(makeBaseContext({ gadgetId }));
      expect(cue.gadgetId).toBe(gadgetId);
      expect(cue.gadgetName).toBe(GADGET_CATALOG[gadgetId].name);
      expect(cue.headline.length).toBeGreaterThan(15);
      expect(cue.quickButtons.length).toBeGreaterThanOrEqual(1);
    }
  });

  it("adapts the 1-line cue to Retreat, Rival Turn, Seeker Homing Lock, Water Warning, and Strong Wind with plain Hold-to-Stretch language", () => {
    const pickEnemyStep = TUTORIAL_STEPS.find((s) => s.id === "pick_enemy");
    const fireLaunchStep = TUTORIAL_STEPS.find((s) => s.id === "fire_launch");
    expect(pickEnemyStep?.headline).toContain("FACE THEM");
    expect(fireLaunchStep?.headline).toBe("HOLD FIRE TO STRETCH, RELEASE TO SHOOT!");
    expect(fireLaunchStep?.subline).toContain("Hold Left-Click");
    expect(fireLaunchStep?.subline).toContain("glowing ring");

    // Verify ZERO obsolete Gold Notch or Scroll Range jargon remains in walkthrough steps
    for (const step of TUTORIAL_STEPS) {
      const combined = `${step.headline} ${step.subline}`.toLowerCase();
      expect(combined).not.toContain("gold notch");
      expect(combined).not.toContain("scroll range");
      expect(combined).not.toContain("+10% perfect launch");
    }

    const retreat = getCompactWeaponCue(makeBaseContext({ phase: "RETREAT" }));
    expect(retreat.tone).toBe("ready");
    expect(retreat.headline).toContain("RETREAT");

    const rival = getCompactWeaponCue(makeBaseContext({ isMyTurn: false }));
    expect(rival.tone).toBe("info");
    expect(rival.headline).toContain("RIVAL TURN");
    expect(rival.quickButtons[0]?.command).toBe("open_drone");

    const seekerUnlocked = getCompactWeaponCue(
      makeBaseContext({
        gadgetId: "seeker_firefly",
        seekerHomingLocked: false,
      }),
    );
    expect(seekerUnlocked.tone).toBe("warn");
    expect(seekerUnlocked.headline).toContain("HOMING LOCK");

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

    // Even if aimTargetLocked were passed true for gale_mortar, no oracle TARGET LOCKED / gold notch jargon appears
    const noOracleLock = getCompactWeaponCue(
      makeBaseContext({ aimTargetLocked: true, anyRivalGuarded: true }),
    );
    expect(noOracleLock.headline).not.toContain("TARGET IN BLAST ZONE");
    expect(noOracleLock.headline).not.toContain("TARGET LOCKED");
    expect(noOracleLock.headline.toLowerCase()).not.toContain("gold notch");
    expect(noOracleLock.headline).toContain("Hold FIRE");

    const windy = getCompactWeaponCue(
      makeBaseContext({
        windSpeed: 2.8,
        windDrift: null,
      }),
    );
    expect(windy.tone).toBe("wind");
    expect(windy.headline).toContain("Strong wind (2.8 m/s)");
    expect(windy.headline).toContain("glowing ring");
  });
});
