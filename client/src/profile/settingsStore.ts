import { clamp } from "@critter/shared";
import {
  isGraphicsQuality,
  type GraphicsQuality,
} from "../scene/graphicsConfig.js";
import type { StorageLike } from "./progression.js";

export type { StorageLike };

/** LocalStorage key for persisting user graphics, audio, control, and accessibility settings. */
export const SETTINGS_STORAGE_KEY = "critter_siege_settings_v1";

/** Colorblind-safe HUD & telemetry palette presets. */
export type ColorblindMode =
  | "none"
  | "deuteranopia"
  | "protanopia"
  | "tritanopia";

/** Ordered catalog of supported colorblind modes. */
export const COLORBLIND_MODES: readonly ColorblindMode[] = [
  "none",
  "deuteranopia",
  "protanopia",
  "tritanopia",
] as const;

/** Supported aiming control schemes in Settings > Controls. */
export type AimControlMode = "cursor" | "drag" | "keyboard";

/** Ordered catalog of supported aim control modes. */
export const AIM_CONTROL_MODES: readonly AimControlMode[] = [
  "cursor",
  "drag",
  "keyboard",
] as const;

/** Supported subtitle/caption size tiers in Accessibility settings. */
export type SubtitleSize = "sm" | "md" | "lg";

/** Ordered catalog of supported subtitle size tiers. */
export const SUBTITLE_SIZES: readonly SubtitleSize[] = [
  "sm",
  "md",
  "lg",
] as const;

/** Supported studio dynamic-range mastering presets in Audio settings. */
export type AudioDynamicRangePreset =
  | "home_theater"
  | "tv"
  | "headphones"
  | "night";

/** Ordered catalog of supported audio dynamic-range presets. */
export const AUDIO_DYNAMIC_RANGE_PRESETS: readonly AudioDynamicRangePreset[] = [
  "home_theater",
  "tv",
  "headphones",
  "night",
] as const;

/** All user-remappable gameplay keyboard, mouse, and wheel actions (38 total). */
export type BindableAction =
  // Movement (6)
  | "moveForward"
  | "moveBack"
  | "moveLeft"
  | "moveRight"
  | "jump"
  | "backflip"
  // Aiming & Targeting (8)
  | "aimLeft"
  | "aimRight"
  | "aimUp"
  | "aimDown"
  | "targetLock"
  | "toggleArc"
  | "toggleArcAlt"
  | "cancelAim"
  // Firing & Abilities (14)
  | "fire"
  | "fireAlt"
  | "speciesSkill"
  | "useUtility"
  | "retreatBurrow"
  | "retreatBrace"
  | "endRetreat"
  | "slot1"
  | "slot2"
  | "slot3"
  | "slot4"
  | "slot5"
  | "slot6"
  | "slot7"
  // Camera & UI (10)
  | "orbitCamera"
  | "orbitLeft"
  | "orbitRight"
  | "zoomIn"
  | "zoomOut"
  | "overviewZoom"
  | "droneNudge"
  | "openArmory"
  | "toggleTutorial"
  | "pause";

/** Ordered list of all 38 remappable actions for UI rendering and sanitization. */
export const BINDABLE_ACTIONS: readonly BindableAction[] = [
  // Movement (6)
  "moveForward",
  "moveBack",
  "moveLeft",
  "moveRight",
  "jump",
  "backflip",
  // Aiming & Targeting (8)
  "aimLeft",
  "aimRight",
  "aimUp",
  "aimDown",
  "targetLock",
  "toggleArc",
  "toggleArcAlt",
  "cancelAim",
  // Firing & Abilities (14)
  "fire",
  "fireAlt",
  "speciesSkill",
  "useUtility",
  "retreatBurrow",
  "retreatBrace",
  "endRetreat",
  "slot1",
  "slot2",
  "slot3",
  "slot4",
  "slot5",
  "slot6",
  "slot7",
  // Camera & UI (10)
  "orbitCamera",
  "orbitLeft",
  "orbitRight",
  "zoomIn",
  "zoomOut",
  "overviewZoom",
  "droneNudge",
  "openArmory",
  "toggleTutorial",
  "pause",
] as const;

/** Mapping from every bindable gameplay action to a KeyboardEvent.code, MouseN, or WheelUp/WheelDown string. */
export interface KeybindMap extends Record<BindableAction, string> {
  moveForward: string;
  moveBack: string;
  moveLeft: string;
  moveRight: string;
  jump: string;
  backflip: string;
  aimLeft: string;
  aimRight: string;
  aimUp: string;
  aimDown: string;
  targetLock: string;
  toggleArc: string;
  toggleArcAlt: string;
  cancelAim: string;
  fire: string;
  fireAlt: string;
  speciesSkill: string;
  useUtility: string;
  retreatBurrow: string;
  retreatBrace: string;
  endRetreat: string;
  slot1: string;
  slot2: string;
  slot3: string;
  slot4: string;
  slot5: string;
  slot6: string;
  slot7: string;
  orbitCamera: string;
  orbitLeft: string;
  orbitRight: string;
  zoomIn: string;
  zoomOut: string;
  overviewZoom: string;
  droneNudge: string;
  openArmory: string;
  toggleTutorial: string;
  pause: string;
}

/** Standard default Critter Siege unified keyboard, mouse, and wheel bindings. */
export const DEFAULT_KEYBINDS: Readonly<KeybindMap> = Object.freeze({
  // Movement (6)
  moveForward: "KeyW",
  moveBack: "KeyS",
  moveLeft: "KeyA",
  moveRight: "KeyD",
  jump: "Space",
  backflip: "KeyZ",
  // Aiming & Targeting (8)
  aimLeft: "ArrowLeft",
  aimRight: "ArrowRight",
  aimUp: "ArrowUp",
  aimDown: "ArrowDown",
  targetLock: "KeyT",
  toggleArc: "KeyC",
  toggleArcAlt: "Mouse1",
  cancelAim: "Mouse2",
  // Firing & Abilities (14)
  fire: "Mouse0",
  fireAlt: "Enter",
  speciesSkill: "KeyV",
  useUtility: "KeyG",
  retreatBurrow: "KeyF",
  retreatBrace: "KeyB",
  endRetreat: "KeyX",
  slot1: "Digit1",
  slot2: "Digit2",
  slot3: "Digit3",
  slot4: "Digit4",
  slot5: "Digit5",
  slot6: "Digit6",
  slot7: "Digit7",
  // Camera & UI (10)
  orbitCamera: "Mouse2",
  orbitLeft: "KeyQ",
  orbitRight: "KeyE",
  zoomIn: "WheelUp",
  zoomOut: "WheelDown",
  overviewZoom: "Tab",
  droneNudge: "KeyX",
  openArmory: "KeyB",
  toggleTutorial: "F1",
  pause: "KeyP",
});

/**
 * Extended fallback key-code pool so all 38 actions can always receive a unique
 * non-colliding code even when arbitrary custom bindings occupy default slots.
 */
const SPARE_KEY_CODES: readonly string[] = [
  ...new Set([
    ...Object.values(DEFAULT_KEYBINDS),
    "KeyH",
    "KeyI",
    "KeyJ",
    "KeyK",
    "KeyL",
    "KeyM",
    "KeyN",
    "KeyO",
    "KeyR",
    "KeyU",
    "KeyY",
    "F2",
    "F3",
    "F4",
    "Digit8",
    "Digit9",
    "Digit0",
    "Mouse3",
    "Mouse4",
    "Semicolon",
    "Quote",
    "Comma",
    "Period",
    "Slash",
    "Backslash",
    "BracketLeft",
    "BracketRight",
    "Minus",
    "Equal",
    "Backquote",
  ]),
];

/** Persistent client user settings across Graphics, Audio, Controls, and Accessibility. */
export interface UserSettings {
  graphicsQuality: GraphicsQuality;
  fov: number;
  screenShakeScale: number;
  reducedEffects: boolean;
  /** Disable UI transitions, keyframe pulses, and title lobby sway/parallax (default false). */
  reducedMotion: boolean;
  /** Toggle tilt-shift diorama / motion blur post-processing (default true). */
  dioramaBlurEnabled: boolean;
  /** Reduce valley mist haze & lift deep shadow brightness for visual clarity (default false). */
  fogReliefEnabled: boolean;
  masterVolume: number;
  sfxVolume: number;
  musicVolume: number;
  ambienceVolume: number;
  uiVolume: number;
  announcerVolume: number;
  audioDynamicRange: AudioDynamicRangePreset;
  spatialAudioEnabled: boolean;
  aimControlMode: AimControlMode;
  targetSnapAssist: boolean;
  mouseSensitivity: number;
  invertY: boolean;
  gamepadDeadzone: number;
  keybinds: KeybindMap;
  colorblindMode: ColorblindMode;
  uiScale: number;
  highContrastHud: boolean;
  visualSoundCues: boolean;
  subtitleSize: SubtitleSize;
  subtitleOpacity: number;
  /** Pair team/enemy/boss markers & telegraphs with distinct geometric shapes (circle, triangle, diamond, square) + cross-hatched danger accents. */
  shapeCodedMarkers: boolean;
}

const FOV_MIN = 50;
const FOV_MAX = 85;
const SENSITIVITY_MIN = 0.3;
const SENSITIVITY_MAX = 2.5;
const DEADZONE_MIN = 0.05;
const DEADZONE_MAX = 0.35;
const UI_SCALE_MIN = 0.8;
const UI_SCALE_MAX = 1.5;
const SUBTITLE_OPACITY_MIN = 0.4;
const SUBTITLE_OPACITY_MAX = 1.0;

const SAFE_KEY_CODE_RE = /^[A-Za-z0-9_]{1,32}$/;

function createMemoryFallbackStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
  };
}

function resolveDefaultStorage(): StorageLike {
  try {
    if (
      typeof globalThis !== "undefined" &&
      "localStorage" in globalThis &&
      globalThis.localStorage !== undefined &&
      globalThis.localStorage !== null
    ) {
      return globalThis.localStorage;
    }
  } catch {
    // Restricted storage environment (e.g. private iframe / headless Node)
  }
  return createMemoryFallbackStorage();
}

/** Type guard verifying an unknown value is a supported ColorblindMode. */
export function isColorblindMode(value: unknown): value is ColorblindMode {
  return (
    value === "none" ||
    value === "deuteranopia" ||
    value === "protanopia" ||
    value === "tritanopia"
  );
}

/** Type guard verifying an unknown value is a supported AimControlMode. */
export function isAimControlMode(value: unknown): value is AimControlMode {
  return value === "cursor" || value === "drag" || value === "keyboard";
}

/** Type guard verifying an unknown value is a supported SubtitleSize. */
export function isSubtitleSize(value: unknown): value is SubtitleSize {
  return value === "sm" || value === "md" || value === "lg";
}

/** Type guard verifying an unknown value is a supported AudioDynamicRangePreset. */
export function isAudioDynamicRangePreset(
  value: unknown,
): value is AudioDynamicRangePreset {
  return (
    value === "home_theater" ||
    value === "tv" ||
    value === "headphones" ||
    value === "night"
  );
}

/** Return true if `code` is a valid non-empty keyboard, mouse, or wheel binding string. */
export function isValidKeyCode(code: unknown): code is string {
  return typeof code === "string" && SAFE_KEY_CODE_RE.test(code.trim());
}

/**
 * Contextual sharing allowlist:
 * - `cancelAim` (while stretching) & `orbitCamera` (when idle) share `Mouse2`
 * - `retreatBrace` (RETREAT) & `openArmory` (ACTIVE/DRAFT) share `KeyB`
 * - `droneNudge` (KO Spectator) & `endRetreat` (RETREAT) share `KeyX`
 */
function canShareKeybind(
  a: BindableAction,
  b: BindableAction,
  code: string,
): boolean {
  if (a === b) return true;
  if (
    code === "Mouse2" &&
    ((a === "cancelAim" && b === "orbitCamera") ||
      (a === "orbitCamera" && b === "cancelAim"))
  ) {
    return true;
  }
  if (
    code === "KeyB" &&
    ((a === "retreatBrace" && b === "openArmory") ||
      (a === "openArmory" && b === "retreatBrace"))
  ) {
    return true;
  }
  if (
    code === "KeyX" &&
    ((a === "droneNudge" && b === "endRetreat") ||
      (a === "endRetreat" && b === "droneNudge"))
  ) {
    return true;
  }
  return false;
}

/** Format a key, mouse, or wheel code (e.g. `"KeyW"`, `"Mouse0"`, `"WheelUp"`) into a clean label. */
export function formatKeyCodeLabel(code: string): string {
  const trimmed = code.trim();
  if (trimmed.startsWith("Key") && trimmed.length === 4) {
    return trimmed.slice(3).toUpperCase();
  }
  if (trimmed.startsWith("Digit") && trimmed.length === 6) {
    return trimmed.slice(5);
  }
  switch (trimmed) {
    case "Mouse0":
      return "Left Click";
    case "Mouse1":
      return "Middle Click";
    case "Mouse2":
      return "Right Click";
    case "Mouse3":
      return "Mouse 4";
    case "Mouse4":
      return "Mouse 5";
    case "WheelUp":
      return "Scroll Up";
    case "WheelDown":
      return "Scroll Down";
    case "Space":
      return "Space";
    case "Enter":
      return "Enter";
    case "Tab":
      return "Tab";
    case "ShiftLeft":
    case "ShiftRight":
      return "Shift";
    case "ControlLeft":
    case "ControlRight":
      return "Ctrl";
    case "AltLeft":
    case "AltRight":
      return "Alt";
    case "Backspace":
      return "Bksp";
    case "ArrowUp":
      return "↑";
    case "ArrowDown":
      return "↓";
    case "ArrowLeft":
      return "←";
    case "ArrowRight":
      return "→";
    case "BracketLeft":
      return "[";
    case "BracketRight":
      return "]";
    case "Minus":
      return "-";
    case "Equal":
      return "=";
    case "Backquote":
      return "`";
    default: {
      if (/^F([1-9]|1[0-2])$/.test(trimmed)) {
        return trimmed;
      }
      const mouseMatch = /^Mouse(\d+)$/.exec(trimmed);
      if (mouseMatch && mouseMatch[1] !== undefined) {
        return `Mouse ${Number(mouseMatch[1]) + 1}`;
      }
      return trimmed || "?";
    }
  }
}

/** Create a fresh copy of the default UserSettings. */
export function createDefaultSettings(
  defaultQuality: GraphicsQuality = "high",
): UserSettings {
  return {
    graphicsQuality: isGraphicsQuality(defaultQuality) ? defaultQuality : "high",
    fov: 62,
    screenShakeScale: 1.0,
    reducedEffects: false,
    reducedMotion: false,
    dioramaBlurEnabled: true,
    fogReliefEnabled: false,
    masterVolume: 0.85,
    sfxVolume: 0.9,
    musicVolume: 0.65,
    ambienceVolume: 0.8,
    uiVolume: 0.85,
    announcerVolume: 0.95,
    audioDynamicRange: "home_theater",
    spatialAudioEnabled: true,
    aimControlMode: "cursor",
    targetSnapAssist: true,
    mouseSensitivity: 1.0,
    invertY: false,
    gamepadDeadzone: 0.16,
    keybinds: { ...DEFAULT_KEYBINDS },
    colorblindMode: "none",
    uiScale: 1.0,
    highContrastHud: false,
    visualSoundCues: false,
    subtitleSize: "md",
    subtitleOpacity: 0.85,
    shapeCodedMarkers: true,
  };
}

function cloneSettings(settings: UserSettings): UserSettings {
  return {
    ...settings,
    keybinds: { ...settings.keybinds },
  };
}

function clampFinite(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return clamp(value, min, max);
}

function sanitizeKeybinds(
  raw: unknown,
  fallback: KeybindMap,
): KeybindMap {
  const result: KeybindMap = { ...fallback };
  if (!raw || typeof raw !== "object") {
    return result;
  }
  const normalized: Record<string, unknown> = {
    ...(raw as Record<string, unknown>),
  };

  // Legacy migration: persisted profiles from before unified mouse bindings stored
  // `fire: "Enter"` without `fireAlt`. Migrate cleanly to `fire: "Mouse0", fireAlt: "Enter"`.
  if (
    normalized["fireAlt"] === undefined &&
    typeof normalized["fire"] === "string" &&
    normalized["fire"].trim() === "Enter"
  ) {
    normalized["fire"] = DEFAULT_KEYBINDS.fire;
    normalized["fireAlt"] = "Enter";
  }

  const owners = new Map<string, BindableAction[]>();
  const assigned = new Set<BindableAction>();

  const canAssign = (action: BindableAction, code: string): boolean => {
    const existing = owners.get(code);
    if (!existing || existing.length === 0) {
      return true;
    }
    return existing.every((owner) => canShareKeybind(action, owner, code));
  };

  const claim = (action: BindableAction, code: string): void => {
    result[action] = code;
    assigned.add(action);
    const list = owners.get(code);
    if (list) {
      list.push(action);
    } else {
      owners.set(code, [action]);
    }
  };

  // Pass 1: claim explicitly persisted/migrated bindings (including legacy `toggleDrone` -> `overviewZoom`)
  for (const action of BINDABLE_ACTIONS) {
    const candidate =
      normalized[action] !== undefined
        ? normalized[action]
        : action === "overviewZoom"
          ? normalized["toggleDrone"]
          : undefined;
    if (isValidKeyCode(candidate)) {
      const clean = candidate.trim();
      if (canAssign(action, clean)) {
        claim(action, clean);
      }
    }
  }

  // Pass 2: preserve non-colliding fallback / default bindings for all remaining actions
  // before allocating from SPARE_KEY_CODES so a single collision cannot domino-steal later defaults.
  for (const action of BINDABLE_ACTIONS) {
    if (assigned.has(action)) {
      continue;
    }
    const preferred = fallback[action];
    if (canAssign(action, preferred)) {
      claim(action, preferred);
      continue;
    }
    const defCode = DEFAULT_KEYBINDS[action];
    if (canAssign(action, defCode)) {
      claim(action, defCode);
    }
  }

  // Pass 3: assign any still-unassigned colliding actions from the extended spare pool
  for (const action of BINDABLE_ACTIONS) {
    if (assigned.has(action)) {
      continue;
    }
    const spare = SPARE_KEY_CODES.find((code) => canAssign(action, code));
    if (spare !== undefined) {
      claim(action, spare);
    }
  }
  return result;
}

function sanitizeSettingsRecord(
  raw: Record<string, unknown>,
  base: UserSettings,
): UserSettings {
  return {
    graphicsQuality: isGraphicsQuality(raw.graphicsQuality)
      ? raw.graphicsQuality
      : base.graphicsQuality,
    fov: Math.round(clampFinite(raw.fov, FOV_MIN, FOV_MAX, base.fov)),
    screenShakeScale: clampFinite(
      raw.screenShakeScale,
      0,
      1,
      base.screenShakeScale,
    ),
    reducedEffects:
      typeof raw.reducedEffects === "boolean"
        ? raw.reducedEffects
        : base.reducedEffects,
    reducedMotion:
      typeof raw.reducedMotion === "boolean"
        ? raw.reducedMotion
        : base.reducedMotion,
    dioramaBlurEnabled:
      typeof raw.dioramaBlurEnabled === "boolean"
        ? raw.dioramaBlurEnabled
        : base.dioramaBlurEnabled,
    fogReliefEnabled:
      typeof raw.fogReliefEnabled === "boolean"
        ? raw.fogReliefEnabled
        : base.fogReliefEnabled,
    masterVolume: clampFinite(raw.masterVolume, 0, 1, base.masterVolume),
    sfxVolume: clampFinite(raw.sfxVolume, 0, 1, base.sfxVolume),
    musicVolume: clampFinite(raw.musicVolume, 0, 1, base.musicVolume),
    ambienceVolume: clampFinite(raw.ambienceVolume, 0, 1, base.ambienceVolume),
    uiVolume: clampFinite(raw.uiVolume, 0, 1, base.uiVolume),
    announcerVolume: clampFinite(
      raw.announcerVolume,
      0,
      1,
      base.announcerVolume,
    ),
    audioDynamicRange: isAudioDynamicRangePreset(raw.audioDynamicRange)
      ? raw.audioDynamicRange
      : base.audioDynamicRange,
    spatialAudioEnabled:
      typeof raw.spatialAudioEnabled === "boolean"
        ? raw.spatialAudioEnabled
        : base.spatialAudioEnabled,
    aimControlMode: isAimControlMode(raw.aimControlMode)
      ? raw.aimControlMode
      : base.aimControlMode,
    targetSnapAssist:
      typeof raw.targetSnapAssist === "boolean"
        ? raw.targetSnapAssist
        : base.targetSnapAssist,
    mouseSensitivity: clampFinite(
      raw.mouseSensitivity,
      SENSITIVITY_MIN,
      SENSITIVITY_MAX,
      base.mouseSensitivity,
    ),
    invertY: typeof raw.invertY === "boolean" ? raw.invertY : base.invertY,
    gamepadDeadzone: clampFinite(
      raw.gamepadDeadzone,
      DEADZONE_MIN,
      DEADZONE_MAX,
      base.gamepadDeadzone,
    ),
    keybinds:
      raw.keybinds !== undefined
        ? sanitizeKeybinds(raw.keybinds, base.keybinds)
        : { ...base.keybinds },
    colorblindMode: isColorblindMode(raw.colorblindMode)
      ? raw.colorblindMode
      : base.colorblindMode,
    uiScale: clampFinite(raw.uiScale, UI_SCALE_MIN, UI_SCALE_MAX, base.uiScale),
    highContrastHud:
      typeof raw.highContrastHud === "boolean"
        ? raw.highContrastHud
        : base.highContrastHud,
    visualSoundCues:
      typeof raw.visualSoundCues === "boolean"
        ? raw.visualSoundCues
        : base.visualSoundCues,
    subtitleSize: isSubtitleSize(raw.subtitleSize)
      ? raw.subtitleSize
      : base.subtitleSize,
    subtitleOpacity: clampFinite(
      raw.subtitleOpacity,
      SUBTITLE_OPACITY_MIN,
      SUBTITLE_OPACITY_MAX,
      base.subtitleOpacity,
    ),
    shapeCodedMarkers:
      typeof raw.shapeCodedMarkers === "boolean"
        ? raw.shapeCodedMarkers
        : base.shapeCodedMarkers,
  };
}

/**
 * Resilient local settings store for Critter Siege with automatic clamping,
 * keybind conflict swapping, and pub/sub updates.
 */
export class SettingsStore {
  private readonly storage: StorageLike;
  private readonly defaultQuality: GraphicsQuality;
  private readonly listeners = new Set<(settings: UserSettings) => void>();
  private settings: UserSettings;

  public constructor(
    storage?: StorageLike,
    defaultQuality: GraphicsQuality = "high",
  ) {
    this.storage = storage ?? resolveDefaultStorage();
    this.defaultQuality = isGraphicsQuality(defaultQuality)
      ? defaultQuality
      : "high";
    this.settings = this.loadFromStorage();
  }

  /** Return a defensive copy of the current user settings. */
  public get(): UserSettings {
    return cloneSettings(this.settings);
  }

  /** Apply a partial settings update, sanitize & clamp all values, persist, and notify subscribers. */
  public update(patch: Partial<UserSettings>): UserSettings {
    const merged: Record<string, unknown> = {
      ...this.settings,
      ...patch,
      keybinds: patch.keybinds
        ? { ...this.settings.keybinds, ...patch.keybinds }
        : this.settings.keybinds,
    };
    this.settings = sanitizeSettingsRecord(merged, this.settings);
    this.saveToStorage();
    const snapshot = cloneSettings(this.settings);
    this.notify(snapshot);
    return snapshot;
  }

  /**
   * Bind `action` to `code`. If another non-shareable action already uses `code`,
   * cleanly swap that action to `action`'s previous code (or an unused spare code if
   * `prevCode` is still legally held by a contextually shared partner such as `orbitCamera`).
   */
  public setKeybind(action: BindableAction, code: string): UserSettings {
    if (!isValidKeyCode(code)) {
      return cloneSettings(this.settings);
    }
    const cleanCode = code.trim();
    const prevCode = this.settings.keybinds[action];
    if (prevCode === cleanCode) {
      return cloneSettings(this.settings);
    }

    const nextKeybinds: KeybindMap = { ...this.settings.keybinds };
    const conflicts = BINDABLE_ACTIONS.filter(
      (other) =>
        other !== action &&
        nextKeybinds[other] === cleanCode &&
        !canShareKeybind(action, other, cleanCode),
    );

    nextKeybinds[action] = cleanCode;

    const isCodeSafeFor = (target: BindableAction, candidate: string): boolean =>
      BINDABLE_ACTIONS.every(
        (other) =>
          other === target ||
          nextKeybinds[other] !== candidate ||
          canShareKeybind(target, other, candidate),
      );

    for (const other of conflicts) {
      if (isCodeSafeFor(other, prevCode)) {
        nextKeybinds[other] = prevCode;
      } else {
        const spare = SPARE_KEY_CODES.find((c) => isCodeSafeFor(other, c));
        if (spare !== undefined) {
          nextKeybinds[other] = spare;
        }
      }
    }

    this.settings = {
      ...this.settings,
      keybinds: nextKeybinds,
    };
    this.saveToStorage();
    const snapshot = cloneSettings(this.settings);
    this.notify(snapshot);
    return snapshot;
  }

  /** Reset all settings (including keybinds) back to defaults, persist, and notify subscribers. */
  public resetDefaults(): UserSettings {
    this.settings = createDefaultSettings(this.defaultQuality);
    this.saveToStorage();
    const snapshot = cloneSettings(this.settings);
    this.notify(snapshot);
    return snapshot;
  }

  /** Subscribe to settings changes. Returns an unsubscribe callback. */
  public subscribe(fn: (s: UserSettings) => void): () => void {
    this.listeners.add(fn);
    return (): void => {
      this.listeners.delete(fn);
    };
  }

  private notify(snapshot: UserSettings): void {
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(cloneSettings(snapshot));
      } catch {
        // Isolate subscriber errors so all other listeners still receive updates
      }
    }
  }

  private loadFromStorage(): UserSettings {
    const defaults = createDefaultSettings(this.defaultQuality);
    try {
      const raw = this.storage.getItem(SETTINGS_STORAGE_KEY);
      if (!raw) {
        return defaults;
      }
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return defaults;
      }
      return sanitizeSettingsRecord(parsed as Record<string, unknown>, defaults);
    } catch {
      return defaults;
    }
  }

  private saveToStorage(): void {
    try {
      this.storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // Keep in-memory settings authoritative when quota or private storage blocks writes
    }
  }
}
