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
  | "drone_btn"
  | "drone_rival_badge"
  | "arc_btn"
  | "visor_btn"
  | "weapon_slots"
  | "launch_btn"
  | "none";

/** Ordered hands-on steps that guide any player from Turn 1 scouting to launching their first shot. */
export type TutorialStepId =
  | "open_drone"
  | "pick_enemy"
  | "try_lob"
  | "try_visor"
  | "switch_weapon"
  | "fire_launch";

/** Discrete in-match player actions observed to auto-complete tutorial steps. */
export type TutorialAction =
  | "open_drone"
  | "drone_target"
  | "toggle_arc"
  | "open_visor"
  | "switch_weapon_or_armory"
  | "fire_shot";

/** Direct one-click button actions rendered inside the big bold top tutorial banner. */
export type TutorialBannerCommand =
  | "open_drone"
  | "pick_nearest_enemy"
  | "toggle_arc"
  | "open_visor"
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

/** Ordered 6-step hands-on shooting walkthrough designed for instant visual clarity. */
export const TUTORIAL_STEPS: readonly TutorialStep[] = [
  {
    id: "open_drone",
    headline: "OPEN DRONE TO SPOT ENEMIES",
    subline: "Click the glowing Drone button up top (or press Tab) to see the whole island.",
    spotlight: "drone_btn",
    pointerLabel: "CLICK DRONE",
    action: "open_drone",
    buttons: [
      { command: "open_drone", label: "Open Drone View", primary: true },
    ],
  },
  {
    id: "pick_enemy",
    headline: "CLICK ANY ENEMY BADGE TO PIN",
    subline: "Tap a rival tag to pin them and align your bearing—then read the wind and launch!",
    spotlight: "drone_rival_badge",
    pointerLabel: "CLICK ENEMY",
    action: "drone_target",
    buttons: [
      { command: "pick_nearest_enemy", label: "Pin Nearest Enemy", primary: true },
    ],
  },
  {
    id: "try_lob",
    headline: "TRY HIGH LOB TO CLEAR CLIFFS",
    subline: "Click the glowing Arc button (C) below to switch between High Lob over hills and Flat direct shots.",
    spotlight: "arc_btn",
    pointerLabel: "CLICK HERE",
    action: "toggle_arc",
    buttons: [
      { command: "toggle_arc", label: "Switch High Lob / Flat", primary: true },
    ],
  },
  {
    id: "try_visor",
    headline: "ZOOM IN TO CHECK THE WIND",
    subline: "Click Visor (or hold Right-Click) to zoom in and see how far the wind pushes your shot.",
    spotlight: "visor_btn",
    pointerLabel: "CLICK VISOR",
    action: "open_visor",
    buttons: [
      { command: "open_visor", label: "Open Optic Visor", primary: true },
    ],
  },
  {
    id: "switch_weapon",
    headline: "TRY ANOTHER WEAPON SLOT",
    subline: "Click Scatter (2) or Grapple (3) in the bottom bar to see how different weapons aim.",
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
    headline: "HOLD LAUNCH & RELEASE ON GOLD NOTCH!",
    subline: "Hold LMB (or Hold LAUNCH) and release on the gold notch for a +10% Perfect Launch!",
    spotlight: "launch_btn",
    pointerLabel: "HOLD TO FIRE!",
    action: "fire_shot",
    buttons: [
      { command: "select_mortar", label: "Mortar (1)", primary: false },
      { command: "power_down", label: "− Power", primary: false },
      { command: "power_up", label: "+ Power", primary: false },
      { command: "fire_now", label: "Quick Fire (No Bonus)", primary: true },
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
    bestLine: "Pin rival in Drone → Read wind arrow → Hold & release on gold notch!",
    quickButtons: [
      { command: "open_drone", label: "Drone", primary: false },
      { command: "toggle_arc", label: "Lob / Flat", primary: false },
      { command: "fire_now", label: "LAUNCH", primary: true },
    ],
  },
  quake_club: {
    shortName: "SCATTER",
    bestLine: "Walk close (≤ 5m, ignores wind) → Blast enemy toward ocean!",
    quickButtons: [
      { command: "fire_now", label: "BLAST NOW", primary: true },
    ],
  },
  vine_grapple: {
    shortName: "GRAPPLE (FREE)",
    bestLine: "Aim at green cliff or gold Evo Pod → Click to zip without ending turn!",
    quickButtons: [
      { command: "fire_now", label: "ZIP NOW", primary: true },
    ],
  },
  spore_burst: {
    shortName: "CLUSTER",
    bestLine: "Use High Lob → Drop right onto slopes so 5 bomblets rain on foes",
    quickButtons: [
      { command: "toggle_arc", label: "High Lob", primary: false },
      { command: "fire_now", label: "LAUNCH", primary: true },
    ],
  },
  burrow_bore: {
    shortName: "DRILL (NO WIND)",
    bestLine: "Use Flat shot → Aim STRAIGHT through the cliff hiding your enemy!",
    quickButtons: [
      { command: "toggle_arc", label: "Flat Shot", primary: false },
      { command: "fire_now", label: "DRILL NOW", primary: true },
    ],
  },
  seeker_firefly: {
    shortName: "FIREFLY (HOMING)",
    bestLine: "Open Drone → Click any rival for wind-proof HOMING LOCK → LAUNCH!",
    quickButtons: [
      { command: "open_drone", label: "Drone Lock", primary: false },
      { command: "fire_now", label: "LAUNCH", primary: true },
    ],
  },
  gravity_mine: {
    shortName: "VORTEX MINE",
    bestLine: "Lob just behind a rival near a cliff edge to yank them seaward!",
    quickButtons: [
      { command: "toggle_arc", label: "High Lob", primary: false },
      { command: "fire_now", label: "LAUNCH", primary: true },
    ],
  },
  prism_wall: {
    shortName: "PRISM WALL (FREE)",
    bestLine: "Place one-way cover first—your shots pass through, enemies shatter it!",
    quickButtons: [
      { command: "fire_now", label: "PLACE WALL", primary: true },
    ],
  },
  shock_magnet: {
    shortName: "MAGNET",
    bestLine: "Stick onto rock beside perched rivals to jolt them off cliffs!",
    quickButtons: [
      { command: "open_drone", label: "Drone", primary: false },
      { command: "fire_now", label: "LAUNCH", primary: true },
    ],
  },
  mend_brew: {
    shortName: "MEND BREW (FREE)",
    bestLine: "Click HEAL NOW for +45 HP—keeps your turn so you can still shoot!",
    quickButtons: [
      { command: "fire_now", label: "HEAL +45 HP", primary: true },
    ],
  },
  napalm_bomb: {
    shortName: "NAPALM",
    bestLine: "Use Drone + High Lob upwind to blanket rivals in 6 fireballs!",
    quickButtons: [
      { command: "open_drone", label: "Drone", primary: false },
      { command: "fire_now", label: "LAUNCH", primary: true },
    ],
  },
  thunder_barrage: {
    shortName: "THUNDER",
    bestLine: "Spot clustered enemies in Drone → Aim upwind → Unleash 5 bolts!",
    quickButtons: [
      { command: "open_drone", label: "Drone", primary: false },
      { command: "fire_now", label: "LAUNCH", primary: true },
    ],
  },
  meteor_swarm: {
    shortName: "METEORS",
    bestLine: "Use High Lob over enemy stone to carve huge drop-offs into the sea!",
    quickButtons: [
      { command: "toggle_arc", label: "High Lob", primary: false },
      { command: "fire_now", label: "LAUNCH", primary: true },
    ],
  },
  singularity_rift: {
    shortName: "RIFT",
    bestLine: "Keep safe distance → Drop between rivals to yank everyone inward!",
    quickButtons: [
      { command: "open_drone", label: "Drone", primary: false },
      { command: "fire_now", label: "LAUNCH", primary: true },
    ],
  },
  acorn_nuke: {
    shortName: "ACORN NUKE",
    bestLine: "Check safe distance & wind in Drone → LAUNCH → Sprint to solid rock!",
    quickButtons: [
      { command: "open_drone", label: "Drone", primary: false },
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
 * Stores ON/OFF preference and 6-step guided walkthrough completion in localStorage.
 */
export class TutorialStore {
  private readonly storage: TutorialStorageLike | null;
  private enabled = true;
  private walkthroughCompleted = false;
  private currentStepIndex = 0;
  private completed = new Set<TutorialStepId>();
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

  /** Restart the 6-step guided walkthrough from Step 1 and ensure Tutorial is ON. */
  public replayWalkthrough(): void {
    this.enabled = true;
    this.walkthroughCompleted = false;
    this.completed.clear();
    this.currentStepIndex = 0;
    this.save();
  }

  /**
   * Record a real player action. Marks the matching guided step complete and
   * advances cleanly to the next incomplete step (or finishes the walkthrough
   * once all 6 steps—or the final Launch climax—are done).
   * Returns true if state changed.
   */
  public recordAction(action: TutorialAction): boolean {
    if (this.walkthroughCompleted) {
      return false;
    }
    const matchIndex = TUTORIAL_STEPS.findIndex((step) => step.action === action);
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
 * 6-step guided walkthrough whenever Tutorial stays ON.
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
      headline: "RIVAL TURN — Open Drone to scout your next target!",
      quickButtons:
        ctx.cameraMode === "drone_recon"
          ? []
          : [{ command: "open_drone", label: "Scout Drone", primary: false }],
    };
  }

  if (ctx.gadgetId === "seeker_firefly") {
    if (ctx.seekerHomingLocked) {
      return {
        gadgetId: ctx.gadgetId,
        gadgetName: def.name,
        tone: "homing",
        headline: "HOMING LOCK READY (No Wind!) — Hit LAUNCH now!",
        quickButtons: [{ command: "fire_now", label: "LAUNCH NOW!", primary: true }],
      };
    }
    return {
      gadgetId: ctx.gadgetId,
      gadgetName: def.name,
      tone: "warn",
      headline:
        ctx.cameraMode === "drone_recon"
          ? "FIREFLY: Click any enemy badge for wind-proof HOMING LOCK!"
          : "FIREFLY: Open Drone & click any rival for HOMING LOCK!",
      quickButtons:
        ctx.cameraMode === "drone_recon"
          ? [{ command: "pick_nearest_enemy", label: "Lock Nearest Rival", primary: true }]
          : [{ command: "open_drone", label: "Open Drone", primary: true }],
    };
  }

  if (
    ctx.gadgetId === "mend_brew" ||
    ctx.gadgetId === "prism_wall" ||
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

  const effectivelyInWater =
    ctx.windHaloOverWater !== undefined
      ? ctx.windHaloOverWater
      : ctx.aimLandsInWater;
  if (effectivelyInWater) {
    return {
      gadgetId: ctx.gadgetId,
      gadgetName: def.name,
      tone: "warn",
      headline:
        ctx.arcMode === "direct"
          ? "WATER SPLASH! Adjust power or switch to High Lob!"
          : "WATER SPLASH! Tap − / + Power to land on solid ground!",
      quickButtons: [
        { command: "power_down", label: "− Power", primary: false },
        { command: "power_up", label: "+ Power", primary: false },
        { command: "toggle_arc", label: "Lob / Flat", primary: true },
      ],
    };
  }

  const driftM = ctx.windDrift?.totalMeters ?? 0;
  if (def.windAffected && driftM >= 1.2) {
    const lat = ctx.windDrift?.lateralMeters ?? 0;
    const nudge =
      Math.abs(lat) >= 0.8
        ? lat > 0
          ? "Aim slightly LEFT (upwind)"
          : "Aim slightly RIGHT (upwind)"
        : "Tweak Range for wind";
    return {
      gadgetId: ctx.gadgetId,
      gadgetName: def.name,
      tone: "wind",
      headline: `${base.shortName}: Wind pushes ~${driftM.toFixed(1)}m — ${nudge} & release on gold notch`,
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
