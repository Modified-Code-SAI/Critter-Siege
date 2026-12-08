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

/** All user-remappable gameplay keyboard actions. */
export type BindableAction =
  | "moveForward"
  | "moveBack"
  | "moveLeft"
  | "moveRight"
  | "jump"
  | "fire"
  | "toggleDrone"
  | "toggleArc"
  | "retreatBurrow"
  | "openArmory"
  | "pause";

/** Ordered list of all remappable keyboard actions for UI rendering and sanitization. */
export const BINDABLE_ACTIONS: readonly BindableAction[] = [
  "moveForward",
  "moveBack",
  "moveLeft",
  "moveRight",
  "jump",
  "fire",
  "toggleDrone",
  "toggleArc",
  "retreatBurrow",
  "openArmory",
  "pause",
] as const;

/** Mapping from every bindable gameplay action to a KeyboardEvent.code string. */
export interface KeybindMap extends Record<BindableAction, string> {
  moveForward: string;
  moveBack: string;
  moveLeft: string;
  moveRight: string;
  jump: string;
  fire: string;
  toggleDrone: string;
  toggleArc: string;
  retreatBurrow: string;
  openArmory: string;
  pause: string;
}

/** Standard default Critter Siege keybindings. */
export const DEFAULT_KEYBINDS: Readonly<KeybindMap> = Object.freeze({
  moveForward: "KeyW",
  moveBack: "KeyS",
  moveLeft: "KeyA",
  moveRight: "KeyD",
  jump: "Space",
  fire: "Enter",
  toggleDrone: "Tab",
  toggleArc: "KeyC",
  retreatBurrow: "KeyF",
  openArmory: "KeyB",
  pause: "KeyP",
});

/** Persistent client user settings across Graphics, Audio, Controls, and Accessibility. */
export interface UserSettings {
  graphicsQuality: GraphicsQuality;
  fov: number;
  screenShakeScale: number;
  reducedEffects: boolean;
  masterVolume: number;
  sfxVolume: number;
  musicVolume: number;
  announcerVolume: number;
  spatialAudioEnabled: boolean;
  mouseSensitivity: number;
  invertY: boolean;
  freeLookPointerLock: boolean;
  gamepadDeadzone: number;
  keybinds: KeybindMap;
  colorblindMode: ColorblindMode;
  uiScale: number;
  highContrastHud: boolean;
  visualSoundCues: boolean;
}

const FOV_MIN = 50;
const FOV_MAX = 85;
const SENSITIVITY_MIN = 0.3;
const SENSITIVITY_MAX = 2.5;
const DEADZONE_MIN = 0.05;
const DEADZONE_MAX = 0.35;
const UI_SCALE_MIN = 0.85;
const UI_SCALE_MAX = 1.25;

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

/** Return true if `code` is a valid non-empty KeyboardEvent.code string suitable for binding. */
export function isValidKeyCode(code: unknown): code is string {
  return typeof code === "string" && SAFE_KEY_CODE_RE.test(code.trim());
}

/** Format a KeyboardEvent.code (e.g. `"KeyW"`, `"Space"`, `"ArrowUp"`) into a clean keycap label. */
export function formatKeyCodeLabel(code: string): string {
  const trimmed = code.trim();
  if (trimmed.startsWith("Key") && trimmed.length === 4) {
    return trimmed.slice(3).toUpperCase();
  }
  if (trimmed.startsWith("Digit") && trimmed.length === 6) {
    return trimmed.slice(5);
  }
  switch (trimmed) {
    case "Space":
      return "Space";
    case "Enter":
      return "Enter";
    case "Tab":
      return "Tab";
    case "ShiftLeft":
    case "ShiftRight":
      return "Shift";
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
    default:
      return trimmed || "?";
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
    masterVolume: 0.85,
    sfxVolume: 0.9,
    musicVolume: 0.65,
    announcerVolume: 0.95,
    spatialAudioEnabled: true,
    mouseSensitivity: 1.0,
    invertY: false,
    freeLookPointerLock: false,
    gamepadDeadzone: 0.16,
    keybinds: { ...DEFAULT_KEYBINDS },
    colorblindMode: "none",
    uiScale: 1.0,
    highContrastHud: false,
    visualSoundCues: false,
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
  const record = raw as Record<string, unknown>;
  const used = new Set<string>();
  const assigned = new Set<BindableAction>();
  for (const action of BINDABLE_ACTIONS) {
    const candidate = record[action];
    if (isValidKeyCode(candidate)) {
      const clean = candidate.trim();
      if (!used.has(clean)) {
        result[action] = clean;
        used.add(clean);
        assigned.add(action);
      }
    }
  }
  // Assign remaining/colliding actions cleanly using the first unused fallback or default key
  const defaultCodes = Object.values(DEFAULT_KEYBINDS);
  for (const action of BINDABLE_ACTIONS) {
    if (assigned.has(action)) {
      continue;
    }
    const preferred = fallback[action];
    if (!used.has(preferred)) {
      result[action] = preferred;
      used.add(preferred);
      continue;
    }
    const defCode = DEFAULT_KEYBINDS[action];
    if (!used.has(defCode)) {
      result[action] = defCode;
      used.add(defCode);
      continue;
    }
    const spare = defaultCodes.find((code) => !used.has(code));
    if (spare !== undefined) {
      result[action] = spare;
      used.add(spare);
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
    masterVolume: clampFinite(raw.masterVolume, 0, 1, base.masterVolume),
    sfxVolume: clampFinite(raw.sfxVolume, 0, 1, base.sfxVolume),
    musicVolume: clampFinite(raw.musicVolume, 0, 1, base.musicVolume),
    announcerVolume: clampFinite(
      raw.announcerVolume,
      0,
      1,
      base.announcerVolume,
    ),
    spatialAudioEnabled:
      typeof raw.spatialAudioEnabled === "boolean"
        ? raw.spatialAudioEnabled
        : base.spatialAudioEnabled,
    mouseSensitivity: clampFinite(
      raw.mouseSensitivity,
      SENSITIVITY_MIN,
      SENSITIVITY_MAX,
      base.mouseSensitivity,
    ),
    invertY: typeof raw.invertY === "boolean" ? raw.invertY : base.invertY,
    freeLookPointerLock:
      typeof raw.freeLookPointerLock === "boolean"
        ? raw.freeLookPointerLock
        : base.freeLookPointerLock,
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
   * Bind `action` to `code`. If another action already uses `code`,
   * cleanly swap that action to `action`'s previous key code so no binding is ever orphaned.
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
    for (const other of BINDABLE_ACTIONS) {
      if (other !== action && nextKeybinds[other] === cleanCode) {
        nextKeybinds[other] = prevCode;
      }
    }
    nextKeybinds[action] = cleanCode;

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
