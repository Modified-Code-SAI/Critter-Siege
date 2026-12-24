import {
  GADGET_CATALOG,
  type BallisticArcMode,
  type GadgetId,
  type MatchState,
  type WindDriftReadout,
} from "@critter/shared";
import type { CameraMode } from "./cameraRig.js";

/** Storage key dedicated to tutorial coach preferences & walkthrough progress. */
export const TUTORIAL_STORAGE_KEY = "critter_siege_tutorial_v2";

/** Real HUD control highlighted with a glowing spotlight ring + "CLICK HERE" pointer. */
export type TutorialSpotlightTarget =
  | "rival_badge"
  | "arc_btn"
  | "weapon_slots"
  | "launch_btn"
  | "none";

/** Ordered hands-on Tabletop steps guiding any player from cursor aiming to launching their first shot. */
export type TutorialStepId =
  | "aim_rival"
  | "try_lob"
  | "switch_weapon"
  | "fire_launch";

/** Discrete in-match player actions observed to auto-complete tutorial steps. */
export type TutorialAction =
  | "aim_rival"
  | "toggle_arc"
  | "switch_weapon_or_armory"
  | "fire_shot";

/** Direct one-click button actions rendered inside the big bold top tutorial banner. */
export type TutorialBannerCommand =
  | "pick_nearest_enemy"
  | "toggle_arc"
  | "select_mortar"
  | "select_scatter"
  | "select_grapple"
  | "power_down"
  | "power_up"
  | "fire_now";

/** Clickable action button displayed inside the tutorial banner. */
export interface TutorialActionButton {
  command: TutorialBannerCommand;
  label: string;
  primary: boolean;
}

/** Static blueprint for one bold, glanceable guided tutorial step. */
export interface TutorialStep {
  id: TutorialStepId;
  headline: string;
  subline: string;
  spotlight: TutorialSpotlightTarget;
  pointerLabel: string;
  action: TutorialAction;
  buttons: readonly TutorialActionButton[];
}

/** Persistent tutorial toggle & walkthrough state snapshot. */
export interface TutorialState {
  enabled: boolean;
  walkthroughCompleted: boolean;
  currentStepIndex: number;
  completedSteps: readonly TutorialStepId[];
}

/** Minimal storage interface for browser localStorage or pure Node unit tests. */
export interface TutorialStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Live per-frame match telemetry fed into `getCompactWeaponCue`. */
export interface LiveShotContext {
  gadgetId: GadgetId;
  cameraMode: CameraMode;
  arcMode: BallisticArcMode;
  windSpeed: number;
  windDrift: WindDriftReadout | null;
  aimTargetLocked: boolean;
  aimLandsInWater: boolean;
  /** Optional upwind-aware check: true when the wind-drift halo itself lands over water. */
  windHaloOverWater?: boolean;
  dronePingActive: boolean;
  seekerHomingLocked: boolean;
  anyRivalGuarded: boolean;
  isMyTurn: boolean;
  phase: MatchState["phase"];
}

/** Visual accent tone for the post-walkthrough 1-line bold weapon cue. */
export type WeaponCueTone = "ready" | "warn" | "wind" | "homing" | "info";

/** Big 1-line bold weapon cue shown after walkthrough completion while Tutorial is ON. */
export interface CompactWeaponCue {
  gadgetId: GadgetId;
  gadgetName: string;
  tone: WeaponCueTone;
  headline: string;
  quickButtons: readonly TutorialActionButton[];
}

/** Ordered 4-step hands-on Tabletop shooting walkthrough designed for instant visual clarity. */
export const TUTORIAL_STEPS: readonly TutorialStep[] = [
  {
    id: "aim_rival",
    headline: "POINT AT A RIVAL TO AIM",
    subline:
      "Move your mouse toward any rival across the island or click their floating tag to turn straight toward them.",
    spotlight: "rival_badge",
    pointerLabel: "AIM / CLICK RIVAL",
    action: "aim_rival",
    buttons: [
      {
        command: "pick_nearest_enemy",
        label: "Face Nearest Rival",
        primary: true,
      },
    ],
  },
  {
    id: "try_lob",
    headline: "TRY HIGH LOB TO CLEAR CLIFFS",
    subline:
      "Click FLAT / HIGH LOB below (or press C) to switch between fast Flat shots and High Lob over hills.",
    spotlight: "arc_btn",
    pointerLabel: "CLICK HERE",
    action: "toggle_arc",
    buttons: [
      {
        command: "toggle_arc",
        label: "Switch High Lob / Flat",
        primary: true,
      },
    ],
  },
  {
    id: "switch_weapon",
    headline: "TRY ANOTHER WEAPON SLOT",
    subline:
      "Click Scatter (2) or Grapple (3) in the bottom bar — your cursor stays visible anytime!",
    spotlight: "weapon_slots",
    pointerLabel: "PICK WEAPON",
    action: "switch_weapon_or_armory",
    buttons: [
      { command: "select_scatter", label: "Try Scatter (2)", primary: true },
      { command: "select_grapple", label: "Try Grapple (3)", primary: false },
    ],
  },
  {
    id: "fire_launch",
    headline: "HOLD TO STRETCH, RELEASE TO SHOOT!",
    subline:
      "Hold Left-Click or HOLD TO FIRE, steer gently with your mouse for wind, and release on target!",
    spotlight: "launch_btn",
    pointerLabel: "HOLD TO FIRE!",
    action: "fire_shot",
    buttons: [
      { command: "select_mortar", label: "Mortar (1)", primary: false },
      { command: "fire_now", label: "Quick Test Shot", primary: true },
    ],
  },
];

interface StaticCompactWeaponCue {
  shortName: string;
  bestLine: string;
  quickButtons: readonly TutorialActionButton[];
}

const WEAPON_ONE_LINERS: Readonly<Record<GadgetId, StaticCompactWeaponCue>> = {
  gale_mortar: {
    shortName: "MORTAR",
    bestLine:
      "Point at a rival → Hold Left-Click or FIRE to stretch the glowing ring → Steer for wind & release!",
    quickButtons: [
      { command: "toggle_arc", label: "Lob / Flat", primary: false },
      { command: "fire_now", label: "QUICK SHOT", primary: true },
    ],
  },
  quake_club: {
    shortName: "SCATTER",
    bestLine:
      "Walk close (≤ 6m, ignores wind) → Point at a rival & click to blast them toward the sea!",
    quickButtons: [
      { command: "fire_now", label: "FIRE BLAST", primary: true },
    ],
  },
  vine_grapple: {
    shortName: "GRAPPLE (FREE)",
    bestLine:
      "Point at a green cliff ledge or gold Evo Pod → Click to zip without ending your turn!",
    quickButtons: [
      { command: "fire_now", label: "ZIP GRAPPLE", primary: true },
    ],
  },
  spore_burst: {
    shortName: "CLUSTER",
    bestLine:
      "Use High Lob → Hold FIRE to drop right onto slopes so 5 bomblets rain on rivals!",
    quickButtons: [
      { command: "toggle_arc", label: "High Lob", primary: false },
      { command: "fire_now", label: "QUICK SHOT", primary: true },
    ],
  },
  burrow_bore: {
    shortName: "DRILL (NO WIND)",
    bestLine:
      "Point right at the cliff hiding your rival → Hold FIRE to drill STRAIGHT through rock!",
    quickButtons: [
      { command: "fire_now", label: "DRILL NOW", primary: true },
    ],
  },
  seeker_firefly: {
    shortName: "FIREFLY (HOMING)",
    bestLine:
      "Hover or click any rival tag for wind-proof HOMING LOCK → Click to launch!",
    quickButtons: [
      {
        command: "pick_nearest_enemy",
        label: "Lock Nearest Rival",
        primary: false,
      },
      { command: "fire_now", label: "LAUNCH MISSILE", primary: true },
    ],
  },
  gravity_mine: {
    shortName: "VORTEX MINE",
    bestLine:
      "Use High Lob → Hold FIRE to land behind a rival near a cliff edge and yank them seaward!",
    quickButtons: [
      { command: "toggle_arc", label: "High Lob", primary: false },
      { command: "fire_now", label: "QUICK SHOT", primary: true },
    ],
  },
  shock_magnet: {
    shortName: "MAGNET",
    bestLine:
      "Hold FIRE to stick onto rock beside perched rivals and jolt them off cliffs!",
    quickButtons: [
      { command: "toggle_arc", label: "Lob / Flat", primary: false },
      { command: "fire_now", label: "QUICK SHOT", primary: true },
    ],
  },
  tactical_nuke: {
    shortName: "TAC-NUKE",
    bestLine:
      "Lob onto enemy clusters for a mushroom-cloud blast and big knockback — watch the wind!",
    quickButtons: [
      { command: "toggle_arc", label: "Lob / Flat", primary: false },
      { command: "fire_now", label: "LAUNCH", primary: true },
    ],
  },
  mend_brew: {
    shortName: "MEND BREW (FREE)",
    bestLine: "Click HEAL +45 HP — keeps your turn so you can still shoot!",
    quickButtons: [
      { command: "fire_now", label: "HEAL +45 HP", primary: true },
    ],
  },
  napalm_bomb: {
    shortName: "NAPALM",
    bestLine:
      "Hold FIRE to stretch the arc over rivals and blanket the ridge in 6 fireballs!",
    quickButtons: [
      { command: "toggle_arc", label: "Lob / Flat", primary: false },
      { command: "fire_now", label: "QUICK SHOT", primary: true },
    ],
  },
  thunder_barrage: {
    shortName: "THUNDER",
    bestLine:
      "Point at clustered rivals → Hold FIRE to stretch onto them → Unleash 5 bolts!",
    quickButtons: [
      { command: "toggle_arc", label: "Lob / Flat", primary: false },
      { command: "fire_now", label: "QUICK SHOT", primary: true },
    ],
  },
  meteor_swarm: {
    shortName: "METEORS",
    bestLine:
      "Use High Lob → Hold FIRE to drop 7 flaming sky-boulders across enemy cliffs!",
    quickButtons: [
      { command: "toggle_arc", label: "High Lob", primary: false },
      { command: "fire_now", label: "QUICK SHOT", primary: true },
    ],
  },
  singularity_rift: {
    shortName: "RIFT",
    bestLine:
      "Keep safe distance → Hold FIRE to drop between rivals and yank everyone inward!",
    quickButtons: [
      { command: "toggle_arc", label: "Lob / Flat", primary: false },
      { command: "fire_now", label: "QUICK SHOT", primary: true },
    ],
  },
  acorn_nuke: {
    shortName: "ACORN NUKE",
    bestLine:
      "Hold FIRE to stretch far from yourself → Release → Sprint to solid rock!",
    quickButtons: [
      { command: "toggle_arc", label: "Lob / Flat", primary: false },
      { command: "fire_now", label: "LAUNCH NUKE", primary: true },
    ],
  },
};

function isValidStepId(value: unknown): value is TutorialStepId {
  return TUTORIAL_STEPS.some((step) => step.id === value);
}

/**
 * Pure predicate deciding when the solo Play-vs-Bots turn timer should wait
 * so beginners never feel rushed during guided tutorial steps.
 * Never freezes online multiplayer rooms.
 */
export function shouldFreezeSoloTurnClock(params: {
  isSandbox: boolean;
  tutorialState: TutorialState;
  isMyTurn: boolean;
  phase: MatchState["phase"];
}): boolean {
  return (
    params.isSandbox &&
    params.tutorialState.enabled &&
    !params.tutorialState.walkthroughCompleted &&
    params.isMyTurn &&
    params.phase === "ACTIVE"
  );
}

/**
 * Pure, framework-free tutorial state & persistence manager.
 * Stores ON/OFF preference and 4-step Tabletop walkthrough completion in localStorage.
 */
export class TutorialStore {
  private readonly storage: TutorialStorageLike | null;
  private enabled = true;
  private walkthroughCompleted = false;
  private currentStepIndex = 0;
  private completed = new Set<TutorialStepId>();
  private rivalHoverDwellSec = 0;
  private cachedSnapshot: TutorialState | null = null;

  public constructor(storage?: TutorialStorageLike | null) {
    if (storage !== undefined) {
      this.storage = storage;
    } else {
      let resolved: TutorialStorageLike | null = null;
      try {
        if (typeof window !== "undefined" && window.localStorage) {
          resolved = window.localStorage;
        }
      } catch {
        resolved = null;
      }
      this.storage = resolved;
    }
    this.load();
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean): boolean {
    this.enabled = enabled;
    this.save();
    return this.enabled;
  }

  public toggleEnabled(): boolean {
    return this.setEnabled(!this.enabled);
  }

  public isWalkthroughCompleted(): boolean {
    return this.walkthroughCompleted;
  }

  public getCurrentStepIndex(): number {
    return this.currentStepIndex;
  }

  public getActiveStep(): TutorialStep | null {
    if (!this.enabled || this.walkthroughCompleted) {
      return null;
    }
    return TUTORIAL_STEPS[this.currentStepIndex] ?? null;
  }

  /** Advance manually to the next step (wraps to completing walkthrough on final step). */
  public nextStep(): void {
    if (this.currentStepIndex >= TUTORIAL_STEPS.length - 1) {
      this.walkthroughCompleted = true;
    } else {
      this.currentStepIndex += 1;
    }
    this.save();
  }

  /** Step backward to review the previous guided step. */
  public prevStep(): void {
    this.walkthroughCompleted = false;
    this.currentStepIndex = Math.max(0, this.currentStepIndex - 1);
    this.save();
  }

  /** Skip straight into the compact 1-line bold Weapon Cue mode while keeping Tutorial ON. */
  public skipWalkthrough(): void {
    this.walkthroughCompleted = true;
    this.save();
  }

  /** Restart the 4-step guided Tabletop walkthrough from Step 1 and ensure Tutorial is ON. */
  public replayWalkthrough(): void {
    this.enabled = true;
    this.walkthroughCompleted = false;
    this.completed.clear();
    this.rivalHoverDwellSec = 0;
    this.currentStepIndex = 0;
    this.save();
  }

  /**
   * Accumulate deliberate mouse hover dwell over a rival (~0.25s) before completing Step 1 (`aim_rival`)
   * so an accidental 1-frame cursor sweep never skips Step 1 before the player can read it.
   */
  public recordHoverAimRival(dtSec: number, hoveringRival: boolean): boolean {
    if (this.walkthroughCompleted || !hoveringRival) {
      this.rivalHoverDwellSec = 0;
      return false;
    }
    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.25)) : 0;
    this.rivalHoverDwellSec += safeDt;
    if (this.rivalHoverDwellSec >= 0.25) {
      this.rivalHoverDwellSec = 0;
      return this.recordAction("aim_rival");
    }
    return false;
  }

  /**
   * Record a real player action. Marks the matching guided step complete and
   * advances cleanly to the next incomplete step (or finishes the walkthrough
   * once all 4 steps—or the final Launch climax—are done).
   * Returns true if state changed.
   */
  public recordAction(action: TutorialAction): boolean {
    if (this.walkthroughCompleted) {
      return false;
    }
    const matchIndex = TUTORIAL_STEPS.findIndex(
      (step) => step.action === action,
    );
    if (matchIndex < 0) {
      return false;
    }
    const step = TUTORIAL_STEPS[matchIndex];
    if (!step) {
      return false;
    }
    const wasCompleted = this.completed.has(step.id);
    if (wasCompleted && matchIndex !== this.currentStepIndex) {
      return false;
    }
    this.completed.add(step.id);

    if (matchIndex === this.currentStepIndex) {
      const nextIncomplete = TUTORIAL_STEPS.findIndex(
        (item, idx) => idx > matchIndex && !this.completed.has(item.id),
      );
      if (nextIncomplete >= 0) {
        this.currentStepIndex = nextIncomplete;
      } else {
        const firstIncomplete = TUTORIAL_STEPS.findIndex(
          (item) => !this.completed.has(item.id),
        );
        if (firstIncomplete >= 0 && step.id !== "fire_launch") {
          this.currentStepIndex = firstIncomplete;
        } else {
          this.walkthroughCompleted = true;
        }
      }
    } else if (this.completed.size >= TUTORIAL_STEPS.length) {
      this.walkthroughCompleted = true;
    }

    this.save();
    return true;
  }

  public getSnapshot(): TutorialState {
    if (this.cachedSnapshot !== null) {
      return this.cachedSnapshot;
    }
    const completedSteps: TutorialStepId[] = [];
    for (const step of TUTORIAL_STEPS) {
      if (this.completed.has(step.id)) {
        completedSteps.push(step.id);
      }
    }
    this.cachedSnapshot = {
      enabled: this.enabled,
      walkthroughCompleted: this.walkthroughCompleted,
      currentStepIndex: this.currentStepIndex,
      completedSteps,
    };
    return this.cachedSnapshot;
  }

  private load(): void {
    this.cachedSnapshot = null;
    if (!this.storage) {
      return;
    }
    try {
      const raw = this.storage.getItem(TUTORIAL_STORAGE_KEY);
      if (!raw) {
        return;
      }
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") {
        return;
      }
      const record = parsed as Record<string, unknown>;
      if (typeof record["enabled"] === "boolean") {
        this.enabled = record["enabled"];
      }
      if (typeof record["walkthroughCompleted"] === "boolean") {
        this.walkthroughCompleted = record["walkthroughCompleted"];
      }
      if (
        typeof record["currentStepIndex"] === "number" &&
        Number.isFinite(record["currentStepIndex"])
      ) {
        this.currentStepIndex = Math.max(
          0,
          Math.min(
            TUTORIAL_STEPS.length - 1,
            Math.floor(record["currentStepIndex"]),
          ),
        );
      }
      if (Array.isArray(record["completedSteps"])) {
        this.completed.clear();
        for (const item of record["completedSteps"]) {
          if (isValidStepId(item)) {
            this.completed.add(item);
          }
        }
      }
    } catch {
      // Ignore malformed storage gracefully
    }
  }

  private save(): void {
    this.cachedSnapshot = null;
    if (!this.storage) {
      return;
    }
    try {
      this.storage.setItem(
        TUTORIAL_STORAGE_KEY,
        JSON.stringify(this.getSnapshot()),
      );
    } catch {
      // Ignore storage quota / private-mode write failures
    }
  }
}

/**
 * Produce the crisp, big 1-line bold weapon cue shown after finishing the
 * 4-step Tabletop walkthrough whenever Tutorial stays ON.
 */
export function getCompactWeaponCue(ctx: LiveShotContext): CompactWeaponCue {
  const def = GADGET_CATALOG[ctx.gadgetId];
  const base = WEAPON_ONE_LINERS[ctx.gadgetId];

  if (ctx.phase === "RETREAT" && ctx.isMyTurn) {
    return {
      gadgetId: ctx.gadgetId,
      gadgetName: def.name,
      tone: "ready",
      headline: "RETREAT! Use WASD to duck behind stone cover!",
      quickButtons: [],
    };
  }

  if (!ctx.isMyTurn) {
    return {
      gadgetId: ctx.gadgetId,
      gadgetName: def.name,
      tone: "info",
      headline:
        "RIVAL TURN — Right-Drag to rotate or Scroll to zoom & scout your next shot!",
      quickButtons: [],
    };
  }

  if (ctx.gadgetId === "seeker_firefly") {
    if (ctx.seekerHomingLocked) {
      return {
        gadgetId: ctx.gadgetId,
        gadgetName: def.name,
        tone: "homing",
        headline: "HOMING LOCK READY (No Wind!) — Click to LAUNCH!",
        quickButtons: [
          { command: "fire_now", label: "LAUNCH NOW!", primary: true },
        ],
      };
    }
    return {
      gadgetId: ctx.gadgetId,
      gadgetName: def.name,
      tone: "warn",
      headline:
        "FIREFLY: Hover or click any rival tag for wind-proof HOMING LOCK!",
      quickButtons: [
        {
          command: "pick_nearest_enemy",
          label: "Lock Nearest Rival",
          primary: true,
        },
      ],
    };
  }

  if (
    ctx.gadgetId === "mend_brew" ||
    ctx.gadgetId === "vine_grapple" ||
    ctx.gadgetId === "quake_club"
  ) {
    return {
      gadgetId: ctx.gadgetId,
      gadgetName: def.name,
      tone: "ready",
      headline: `${base.shortName}: ${base.bestLine}`,
      quickButtons: base.quickButtons,
    };
  }

  if (ctx.aimLandsInWater) {
    return {
      gadgetId: ctx.gadgetId,
      gadgetName: def.name,
      tone: "warn",
      headline:
        ctx.arcMode === "direct"
          ? "WATER SPLASH! Switch to HIGH LOB (C) or release sooner!"
          : "WATER SPLASH! Release sooner or steer your mouse onto solid ground!",
      quickButtons: [
        { command: "toggle_arc", label: "Lob / Flat", primary: true },
      ],
    };
  }

  if (def.windAffected && ctx.windSpeed >= 1.5) {
    return {
      gadgetId: ctx.gadgetId,
      gadgetName: def.name,
      tone: "wind",
      headline: `${base.shortName}: Strong wind (${ctx.windSpeed.toFixed(1)} m/s) curves your arc — steer gently as you hold FIRE!`,
      quickButtons: base.quickButtons,
    };
  }

  return {
    gadgetId: ctx.gadgetId,
    gadgetName: def.name,
    tone: "info",
    headline: `${base.shortName}: ${base.bestLine}`,
    quickButtons: base.quickButtons,
  };
}
