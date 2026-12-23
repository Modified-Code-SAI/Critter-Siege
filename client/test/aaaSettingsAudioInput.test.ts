import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SdfWorld } from "@critter/shared";
import { SynthAudio } from "../src/audio/synthAudio.js";
import { CameraRig } from "../src/game/cameraRig.js";
import {
  GamepadController,
  applyRadialDeadzone,
  type GamepadButtonLike,
  type GamepadLike,
} from "../src/game/gamepadController.js";
import {
  InputController,
  type InputCallbacks,
  type InputCanvasTarget,
  type InputDocumentTarget,
  type InputGlobalTarget,
} from "../src/game/inputController.js";
import {
  BINDABLE_ACTIONS,
  DEFAULT_KEYBINDS,
  SETTINGS_STORAGE_KEY,
  SettingsStore,
  createDefaultSettings,
  formatKeyCodeLabel,
  type StorageLike,
} from "../src/profile/settingsStore.js";
import { HudController, type HudCallbacks } from "../src/ui/hud.js";
import {
  SettingsModal,
  applyAccessibilitySettingsToDom,
} from "../src/ui/settingsModal.js";

// ── Shared Storage & Event Bus Helpers ───────────────────────────────────────

function createMemoryStorage(initial?: Record<string, string>): StorageLike & {
  map: Map<string, string>;
} {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, val) => {
      map.set(key, val);
    },
  };
}

interface EventBus {
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  dispatch(type: string, event: Event): void;
}

function createEventBus(): EventBus {
  const store = new Map<string, Set<EventListenerOrEventListenerObject>>();
  return {
    addEventListener(type, listener) {
      let set = store.get(type);
      if (!set) {
        set = new Set();
        store.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      store.get(type)?.delete(listener);
    },
    dispatch(type, event) {
      const set = store.get(type);
      if (!set) return;
      for (const fn of Array.from(set)) {
        if (typeof fn === "function") {
          fn(event);
        } else {
          fn.handleEvent(event);
        }
      }
    },
  };
}

// ── Mock WebAudio Context with Spatial Panner, Listener & Delay ──────────────

interface MockAudioParam {
  value: number;
  setValueAtTime: ReturnType<typeof vi.fn>;
  linearRampToValueAtTime: ReturnType<typeof vi.fn>;
  exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
  setTargetAtTime: ReturnType<typeof vi.fn>;
  cancelScheduledValues: ReturnType<typeof vi.fn>;
}

interface MockPannerNode {
  panningModel: string;
  distanceModel: string;
  refDistance: number;
  maxDistance: number;
  rolloffFactor: number;
  positionX?: MockAudioParam;
  positionY?: MockAudioParam;
  positionZ?: MockAudioParam;
  setPosition: ReturnType<typeof vi.fn>;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

interface MockGainNode {
  gain: MockAudioParam;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

interface MockAudioHarness {
  ctx: AudioContext;
  gains: MockGainNode[];
  panners: MockPannerNode[];
  delays: Array<{ delayTime: MockAudioParam; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }>;
  oscillators: number;
  bufferSources: number;
  listenerPosParams?: { x: MockAudioParam; y: MockAudioParam; z: MockAudioParam };
  listenerFwdParams?: { x: MockAudioParam; y: MockAudioParam; z: MockAudioParam };
  listenerUpParams?: { x: MockAudioParam; y: MockAudioParam; z: MockAudioParam };
  legacySetPosition: ReturnType<typeof vi.fn>;
  legacySetOrientation: ReturnType<typeof vi.fn>;
}

function makeParam(initial: number): MockAudioParam {
  const param: MockAudioParam = {
    value: initial,
    setValueAtTime: vi.fn((val: number) => {
      param.value = val;
    }),
    linearRampToValueAtTime: vi.fn((val: number) => {
      param.value = val;
    }),
    exponentialRampToValueAtTime: vi.fn((val: number) => {
      param.value = val;
    }),
    setTargetAtTime: vi.fn((val: number) => {
      param.value = val;
    }),
    cancelScheduledValues: vi.fn(),
  };
  return param;
}

function createSpatialAudioHarness(opts?: {
  legacyListener?: boolean;
  includePanner?: boolean;
  includeDelay?: boolean;
}): MockAudioHarness {
  const legacyListener = opts?.legacyListener ?? false;
  const includePanner = opts?.includePanner ?? true;
  const includeDelay = opts?.includeDelay ?? true;

  const gains: MockGainNode[] = [];
  const panners: MockPannerNode[] = [];
  const delays: MockAudioHarness["delays"] = [];
  const legacySetPosition = vi.fn();
  const legacySetOrientation = vi.fn();

  const listenerPosParams = legacyListener
    ? undefined
    : { x: makeParam(0), y: makeParam(0), z: makeParam(0) };
  const listenerFwdParams = legacyListener
    ? undefined
    : { x: makeParam(0), y: makeParam(0), z: makeParam(-1) };
  const listenerUpParams = legacyListener
    ? undefined
    : { x: makeParam(0), y: makeParam(1), z: makeParam(0) };

  const harness: MockAudioHarness = {
    ctx: null as unknown as AudioContext,
    gains,
    panners,
    delays,
    oscillators: 0,
    bufferSources: 0,
    listenerPosParams,
    listenerFwdParams,
    listenerUpParams,
    legacySetPosition,
    legacySetOrientation,
  };

  const ctxObj: Record<string, unknown> = {
    currentTime: 1.0,
    sampleRate: 44100,
    state: "running",
    destination: { connect: vi.fn(), disconnect: vi.fn() },
    listener: legacyListener
      ? {
          setPosition: legacySetPosition,
          setOrientation: legacySetOrientation,
        }
      : {
          positionX: listenerPosParams?.x,
          positionY: listenerPosParams?.y,
          positionZ: listenerPosParams?.z,
          forwardX: listenerFwdParams?.x,
          forwardY: listenerFwdParams?.y,
          forwardZ: listenerFwdParams?.z,
          upX: listenerUpParams?.x,
          upY: listenerUpParams?.y,
          upZ: listenerUpParams?.z,
        },
    resume: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    createGain: vi.fn(() => {
      const node: MockGainNode = {
        gain: makeParam(1),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      gains.push(node);
      return node;
    }),
    createBiquadFilter: vi.fn(() => ({
      type: "lowpass",
      frequency: makeParam(1000),
      Q: makeParam(1),
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createOscillator: vi.fn(() => {
      harness.oscillators += 1;
      return {
        type: "sine",
        frequency: makeParam(440),
        detune: makeParam(0),
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null,
      };
    }),
    createBuffer: vi.fn((channels: number, length: number, sampleRate: number) => {
      const chans = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        getChannelData: (idx: number) => chans[idx] ?? new Float32Array(length),
      };
    }),
    createBufferSource: vi.fn(() => {
      harness.bufferSources += 1;
      return {
        buffer: null,
        loop: false,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null,
      };
    }),
    createDynamicsCompressor: vi.fn(() => ({
      threshold: makeParam(-2),
      knee: makeParam(6),
      ratio: makeParam(10),
      attack: makeParam(0.003),
      release: makeParam(0.12),
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    decodeAudioData: vi.fn(async () => ({
      duration: 1.5,
      length: 66150,
      numberOfChannels: 1,
      sampleRate: 44100,
      getChannelData: () => new Float32Array(66150),
    })),
  };

  if (includePanner) {
    ctxObj.createPanner = vi.fn(() => {
      const node: MockPannerNode = {
        panningModel: "equalpower",
        distanceModel: "inverse",
        refDistance: 1,
        maxDistance: 10000,
        rolloffFactor: 1,
        positionX: makeParam(0),
        positionY: makeParam(0),
        positionZ: makeParam(0),
        setPosition: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      panners.push(node);
      return node;
    });
  }

  if (includeDelay) {
    ctxObj.createDelay = vi.fn(() => {
      const node = {
        delayTime: makeParam(0),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      delays.push(node);
      return node;
    });
  }

  harness.ctx = ctxObj as unknown as AudioContext;
  return harness;
}

const origAudioContext = (globalThis as Record<string, unknown>).AudioContext;

function stubAudioContext(ctx: AudioContext | undefined): void {
  if (ctx) {
    const MockAudioContext = function MockAudioContext(this: unknown): AudioContext {
      return ctx;
    };
    (globalThis as Record<string, unknown>).AudioContext = MockAudioContext;
  } else {
    delete (globalThis as Record<string, unknown>).AudioContext;
  }
}

// ── Lightweight Fake DOM for SettingsModal Tests in Node ─────────────────────

class FakeStyle {
  private readonly props = new Map<string, string>();
  public setProperty(name: string, value: string): void {
    this.props.set(name, value);
  }
  public getPropertyValue(name: string): string {
    return this.props.get(name) ?? "";
  }
}

class FakeClassList {
  private readonly set = new Set<string>();
  public add(...tokens: string[]): void {
    for (const t of tokens) {
      if (t) this.set.add(t);
    }
  }
  public remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }
  public toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token);
        return false;
      }
      this.set.add(token);
      return true;
    }
    if (force) {
      this.set.add(token);
      return true;
    }
    this.set.delete(token);
    return false;
  }
  public contains(token: string): boolean {
    return this.set.has(token);
  }
  public setFromString(cls: string): void {
    this.set.clear();
    for (const part of cls.split(/\s+/)) {
      if (part) this.set.add(part);
    }
  }
}

class FakeElement {
  public readonly tagName: string;
  public readonly ownerDocument: FakeDocument;
  public readonly children: FakeElement[] = [];
  public readonly style = new FakeStyle();
  public readonly classList = new FakeClassList();
  public readonly attributes = new Map<string, string>();
  public readonly dataset: Record<string, string> = {};
  public parentNode: FakeElement | null = null;
  public textContent = "";
  public value = "";
  public min = "";
  public max = "";
  public step = "";
  public checked = false;
  public disabled = false;
  public inert = false;
  public hidden = false;
  public tabIndex = 0;
  public open = false;
  public focused = false;
  public showModalCalls = 0;
  public closeCalls = 0;

  private readonly bus = createEventBus();

  public constructor(tag: string, ownerDocument: FakeDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
  }

  public get className(): string {
    return this.attributes.get("class") ?? "";
  }
  public set className(val: string) {
    this.attributes.set("class", val);
    this.classList.setFromString(val);
  }

  public get id(): string {
    return this.attributes.get("id") ?? "";
  }
  public set id(val: string) {
    this.attributes.set("id", val);
  }

  public setAttribute(name: string, val: string): void {
    this.attributes.set(name, val);
    if (name === "class") this.classList.setFromString(val);
    if (name === "value") this.value = val;
    if (name === "min") this.min = val;
    if (name === "max") this.max = val;
    if (name === "step") this.step = val;
    if (name === "hidden") this.hidden = true;
    if (name === "tabindex") this.tabIndex = Number(val);
    if (name === "open") this.open = true;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "open") this.open = false;
    if (name === "hidden") this.hidden = false;
  }

  public appendChild(child: FakeElement): FakeElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  public addEventListener(
    type: string,
    fn: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void {
    const signal =
      typeof options === "object" && options !== null ? options.signal : undefined;
    if (signal?.aborted) {
      return;
    }
    this.bus.addEventListener(type, fn);
    if (signal) {
      signal.addEventListener(
        "abort",
        () => {
          this.bus.removeEventListener(type, fn);
        },
        { once: true },
      );
    }
  }

  public removeEventListener(type: string, fn: EventListenerOrEventListenerObject): void {
    this.bus.removeEventListener(type, fn);
  }

  public dispatchEvent(type: string, extra?: Record<string, unknown>): void {
    const ev = {
      type,
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault(): void {
        this.defaultPrevented = true;
      },
      stopPropagation(): void {
        // no-op
      },
      ...extra,
    } as unknown as Event;
    this.bus.dispatch(type, ev);
  }

  public focus(): void {
    this.focused = true;
    this.ownerDocument.activeElement = this;
  }

  public blur(): void {
    this.focused = false;
  }

  public contains(other: unknown): boolean {
    if (other === this) return true;
    for (const child of this.children) {
      if (child.contains(other)) return true;
    }
    return false;
  }

  public showModal(): void {
    this.showModalCalls += 1;
    this.open = true;
    this.attributes.set("open", "");
  }

  public close(): void {
    this.closeCalls += 1;
    this.open = false;
    this.attributes.delete("open");
    this.dispatchEvent("close");
  }

  public getBoundingClientRect(): {
    left: number;
    top: number;
    width: number;
    height: number;
  } {
    return { left: 100, top: 100, width: 500, height: 400 };
  }

  public set innerHTML(html: string) {
    this.children.length = 0;
    parseHtmlInto(html, this, this.ownerDocument);
  }

  public querySelector(selector: string): FakeElement | null {
    const all = this.querySelectorAll(selector);
    return all[0] ?? null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(",").map((s) => s.trim()).filter(Boolean);
    const matchesPart = (el: FakeElement, part: string): boolean => {
      if (part === "dialog[open]") {
        return el.tagName === "DIALOG" && (el.open || el.hasAttribute("open"));
      }
      if (part.startsWith("button")) {
        return el.tagName === "BUTTON" && !el.hasAttribute("disabled");
      }
      if (part.startsWith("input")) {
        return el.tagName === "INPUT" && !el.hasAttribute("disabled");
      }
      if (part.startsWith("select")) {
        return el.tagName === "SELECT" && !el.hasAttribute("disabled");
      }
      const attrMatch = /^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/.exec(part);
      if (attrMatch) {
        const attrName = attrMatch[1];
        const attrVal = attrMatch[2];
        return attrName !== undefined && el.getAttribute(attrName) === attrVal;
      }
      if (part.startsWith(".")) {
        return el.classList.contains(part.slice(1));
      }
      return false;
    };

    const out: FakeElement[] = [];
    const stack: FakeElement[] = [...this.children];
    while (stack.length > 0) {
      const cur = stack.shift();
      if (!cur) continue;
      if (parts.some((p) => matchesPart(cur, p))) {
        out.push(cur);
      }
      stack.push(...cur.children);
    }
    return out;
  }

  public querySelectorAllByAttr(attrName: string): FakeElement[] {
    const out: FakeElement[] = [];
    const stack: FakeElement[] = [...this.children];
    while (stack.length > 0) {
      const cur = stack.shift();
      if (!cur) continue;
      if (cur.hasAttribute(attrName)) {
        out.push(cur);
      }
      stack.push(...cur.children);
    }
    return out;
  }
}

function parseHtmlInto(
  html: string,
  root: FakeElement,
  doc: FakeDocument,
): void {
  const tokenRe = /<\/([a-zA-Z0-9-]+)>|<([a-zA-Z0-9-]+)([^>]*?)(\/?)>/g;
  const voidTags = new Set(["input", "img", "br", "hr"]);
  const stack: FakeElement[] = [root];
  let match: RegExpExecArray | null = null;

  while ((match = tokenRe.exec(html)) !== null) {
    const closingTag = match[1];
    const openingTag = match[2];
    const attrStr = match[3] ?? "";
    const selfClose = match[4] === "/";

    if (closingTag) {
      if (stack.length > 1) {
        stack.pop();
      }
      continue;
    }
    if (!openingTag) continue;

    const el = doc.createElement(openingTag);
    const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
    let am: RegExpExecArray | null = null;
    while ((am = attrRe.exec(attrStr)) !== null) {
      const name = am[1];
      const val = am[2] ?? "";
      if (name) {
        el.setAttribute(name, val);
      }
    }

    const parent = stack[stack.length - 1];
    parent?.appendChild(el);
    if (!selfClose && !voidTags.has(openingTag.toLowerCase())) {
      stack.push(el);
    }
  }
}

class FakeDocument {
  public readonly documentElement: FakeElement;
  public readonly body: FakeElement;
  public readonly defaultView: EventBus;
  public activeElement: FakeElement | null = null;
  private readonly byId = new Map<string, FakeElement>();

  public constructor() {
    this.documentElement = new FakeElement("html", this);
    this.body = new FakeElement("body", this);
    this.documentElement.appendChild(this.body);
    this.defaultView = createEventBus();
  }

  public createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  public registerById(id: string, el: FakeElement): void {
    el.id = id;
    this.byId.set(id, el);
  }

  public getElementById(id: string): FakeElement | null {
    return this.byId.get(id) ?? null;
  }

  public querySelector(selector: string): FakeElement | null {
    return this.documentElement.querySelector(selector);
  }
}

// ── Tests ────────────────────────────────────────────────────────────────────

afterEach(() => {
  vi.useRealTimers();
  if (origAudioContext !== undefined) {
    (globalThis as Record<string, unknown>).AudioContext = origAudioContext;
  } else {
    delete (globalThis as Record<string, unknown>).AudioContext;
  }
});

describe("Milestone 2: Settings, Multi-Bus Spatial Audio, Gamepad & Accessibility", () => {
  describe("1. SettingsStore persistence, clamping, keybind swap & pub/sub", () => {
    it("persists to critter_siege_settings_v1, clamps out-of-range values, and notifies subscribers", () => {
      const storage = createMemoryStorage();
      const store = new SettingsStore(storage, "high");

      const initial = store.get();
      expect(initial.graphicsQuality).toBe("high");
      expect(initial.fov).toBe(62);
      expect(initial.screenShakeScale).toBe(1.0);
      expect(initial.masterVolume).toBe(0.85);
      expect(initial.sfxVolume).toBe(0.9);
      expect(initial.musicVolume).toBe(0.65);
      expect(initial.announcerVolume).toBe(0.95);
      expect(initial.spatialAudioEnabled).toBe(true);
      expect(initial.mouseSensitivity).toBe(1.0);
      expect(initial.invertY).toBe(false);
      expect(initial.gamepadDeadzone).toBe(0.16);
      expect(initial.colorblindMode).toBe("none");
      expect(initial.uiScale).toBe(1.0);
      expect(initial.keybinds).toEqual(DEFAULT_KEYBINDS);

      const snapshots: number[] = [];
      const unsub = store.subscribe((s) => snapshots.push(s.fov));

      const clamped = store.update({
        fov: 140,
        screenShakeScale: -2,
        masterVolume: 5,
        sfxVolume: -0.5,
        mouseSensitivity: 9.9,
        gamepadDeadzone: 0.01,
        uiScale: 2.4,
        colorblindMode: "deuteranopia",
        highContrastHud: true,
        visualSoundCues: true,
        invertY: true,
      });

      expect(clamped.fov).toBe(85);
      expect(clamped.screenShakeScale).toBe(0);
      expect(clamped.masterVolume).toBe(1);
      expect(clamped.sfxVolume).toBe(0);
      expect(clamped.mouseSensitivity).toBe(2.5);
      expect(clamped.gamepadDeadzone).toBe(0.05);
      expect(clamped.uiScale).toBe(1.5);
      expect(clamped.colorblindMode).toBe("deuteranopia");
      expect(clamped.highContrastHud).toBe(true);
      expect(clamped.visualSoundCues).toBe(true);
      expect(snapshots).toEqual([85]);
      expect(storage.map.has(SETTINGS_STORAGE_KEY)).toBe(true);

      // Re-instantiating from same storage restores persisted values
      const reloaded = new SettingsStore(storage, "low").get();
      expect(reloaded.fov).toBe(85);
      expect(reloaded.colorblindMode).toBe("deuteranopia");
      expect(reloaded.highContrastHud).toBe(true);

      // Legacy saved JSON with freeLookPointerLock + toggleDrone migrates cleanly to overviewZoom
      const legacyStorage = createMemoryStorage({
        [SETTINGS_STORAGE_KEY]: JSON.stringify({
          freeLookPointerLock: true,
          keybinds: { toggleDrone: "KeyO" },
        }),
      });
      const migrated = new SettingsStore(legacyStorage, "high").get();
      expect(migrated.keybinds.overviewZoom).toBe("KeyO");
      expect("freeLookPointerLock" in migrated).toBe(false);

      // Unsubscribe stops future notifications
      unsub();
      store.update({ fov: 55 });
      expect(snapshots).toEqual([85]);
    });

    it("swaps keybinds cleanly on conflict, resets defaults, and recovers from corrupt/restricted storage", () => {
      const storage = createMemoryStorage();
      const store = new SettingsStore(storage);

      // Swapping moveForward ("KeyW") to "KeyS" (moveBack) swaps moveBack to "KeyW"
      const swapped = store.setKeybind("moveForward", "KeyS");
      expect(swapped.keybinds.moveForward).toBe("KeyS");
      expect(swapped.keybinds.moveBack).toBe("KeyW");

      // Non-conflicting rebind updates only target action
      const custom = store.setKeybind("toggleArc", "KeyH");
      expect(custom.keybinds.toggleArc).toBe("KeyH");
      expect(custom.keybinds.moveForward).toBe("KeyS");

      // Invalid key code is ignored safely
      const unchanged = store.setKeybind("fire", "  bad key! ");
      expect(unchanged.keybinds.fire).toBe(DEFAULT_KEYBINDS.fire);

      // Reset defaults restores all bindings and values
      const reset = store.resetDefaults();
      expect(reset).toEqual(createDefaultSettings("high"));
      expect(formatKeyCodeLabel("KeyW")).toBe("W");
      expect(formatKeyCodeLabel("ArrowUp")).toBe("↑");

      // Corrupt JSON falls back cleanly to defaults
      const corruptStorage = createMemoryStorage({
        [SETTINGS_STORAGE_KEY]: "{broken-json",
      });
      expect(new SettingsStore(corruptStorage).get()).toEqual(
        createDefaultSettings("high"),
      );

      // Throwing storage never throws during load or update
      const throwingStorage: StorageLike = {
        getItem: () => {
          throw new Error("denied");
        },
        setItem: () => {
          throw new Error("quota");
        },
      };
      const restricted = new SettingsStore(throwingStorage);
      expect(() => restricted.update({ fov: 72 })).not.toThrow();
      expect(restricted.get().fov).toBe(72);
    });

    it("binds Q/E to orbitLeft/orbitRight, allows contextual Mouse2 sharing between cancelAim & orbitCamera, and deduplicates partial/duplicate corrupt keybind JSON", () => {
      expect(DEFAULT_KEYBINDS.toggleArc).toBe("KeyC");
      expect(DEFAULT_KEYBINDS.retreatBurrow).toBe("KeyF");
      expect(DEFAULT_KEYBINDS.orbitLeft).toBe("KeyQ");
      expect(DEFAULT_KEYBINDS.orbitRight).toBe("KeyE");
      expect(DEFAULT_KEYBINDS.cancelAim).toBe("Mouse2");
      expect(DEFAULT_KEYBINDS.orbitCamera).toBe("Mouse2");
      const defaultVals = Object.values(DEFAULT_KEYBINDS);
      // 38 actions with 3 allowlisted contextual shares (Mouse2, KeyB, KeyX) -> 35 distinct codes
      expect(new Set(defaultVals).size).toBe(BINDABLE_ACTIONS.length - 3);

      const assertNoIllegalDuplicates = (keybinds: Record<string, string>): void => {
        const owners = new Map<string, string[]>();
        for (const [act, code] of Object.entries(keybinds)) {
          const list = owners.get(code) ?? [];
          list.push(act);
          owners.set(code, list);
        }
        for (const [code, acts] of owners.entries()) {
          if (acts.length > 1) {
            const sorted = acts.slice().sort();
            const isAllowed =
              (code === "Mouse2" &&
                JSON.stringify(sorted) === '["cancelAim","orbitCamera"]') ||
              (code === "KeyB" &&
                JSON.stringify(sorted) === '["openArmory","retreatBrace"]') ||
              (code === "KeyX" &&
                JSON.stringify(sorted) === '["droneNudge","endRetreat"]');
            expect(isAllowed).toBe(true);
          }
        }
      };

      // Partial corrupt JSON where moveForward collides with default moveBack ("KeyS")
      const partialStorage = createMemoryStorage({
        [SETTINGS_STORAGE_KEY]: JSON.stringify({
          keybinds: { moveForward: "KeyS" },
        }),
      });
      const partialLoaded = new SettingsStore(partialStorage).get();
      expect(partialLoaded.keybinds.moveForward).toBe("KeyS");
      expect(new Set(Object.values(partialLoaded.keybinds)).size).toBe(
        BINDABLE_ACTIONS.length - 3,
      );
      assertNoIllegalDuplicates(partialLoaded.keybinds);

      // Explicit duplicate JSON across multiple actions deduplicates every single action cleanly
      const dupStorage = createMemoryStorage({
        [SETTINGS_STORAGE_KEY]: JSON.stringify({
          keybinds: {
            moveForward: "KeyS",
            moveBack: "KeyS",
            jump: "KeyS",
            fire: "KeyS",
          },
        }),
      });
      const dupLoaded = new SettingsStore(dupStorage).get();
      expect(new Set(Object.values(dupLoaded.keybinds)).size).toBe(
        BINDABLE_ACTIONS.length - 3,
      );
      assertNoIllegalDuplicates(dupLoaded.keybinds);
    });
  });

  describe("2. SynthAudio multi-bus mixer, 3D spatial PannerNode, listener & hybrid foley", () => {
    it("mixes master, SFX, music, and announcer volumes independently of mute toggles", async () => {
      vi.useFakeTimers();
      const harness = createSpatialAudioHarness();
      stubAudioContext(harness.ctx);

      const audio = new SynthAudio();
      const announcerPlayer = audio.createAnnouncerAudioPlayer();
      const setVolSpy = vi.fn();
      const origSetVol = announcerPlayer.setVolume;
      announcerPlayer.setVolume = (v: number) => {
        setVolSpy(v);
        origSetVol?.(v);
      };

      await audio.unlockAndStartMusic();

      const sfxBus = harness.gains[0];
      expect(sfxBus).toBeDefined();
      expect(sfxBus?.gain.value).toBeCloseTo(0.38, 3);

      audio.setMasterVolume(0.5);
      audio.setSfxVolume(0.8);
      audio.setMusicVolume(0.4);
      audio.setAnnouncerVolume(0.6);

      // Effective SFX = 0.38 * 0.5 * 0.8 = 0.152
      expect(sfxBus?.gain.value).toBeCloseTo(0.152, 3);
      // Announcer synced with master * announcer = 0.5 * 0.6 = 0.3
      expect(setVolSpy).toHaveBeenLastCalledWith(0.3);

      // Mute zeroes SFX bus, unmuting restores the custom 0.152 volume
      audio.setMuted(true);
      expect(sfxBus?.gain.value).toBe(0);
      audio.setMuted(false);
      expect(sfxBus?.gain.value).toBeCloseTo(0.152, 3);

      audio.dispose();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("creates 3D PannerNodes for world-positioned SFX, updates AudioListener (modern & legacy), synthesizes prop collapse foley, and routes subterranean echo", async () => {
      vi.useFakeTimers();
      const harness = createSpatialAudioHarness({ includePanner: true, includeDelay: true });
      stubAudioContext(harness.ctx);

      const audio = new SynthAudio();
      await audio.unlockAndStartMusic();

      // Modern AudioListener AudioParam update
      audio.updateListenerTransform(
        { x: 10, y: 5, z: -8 },
        { x: 0, y: 0, z: -2 },
        { x: 0, y: 3, z: 0 },
      );
      expect(harness.listenerPosParams?.x.value).toBe(10);
      expect(harness.listenerPosParams?.y.value).toBe(5);
      expect(harness.listenerPosParams?.z.value).toBe(-8);
      expect(harness.listenerFwdParams?.z.value).toBeCloseTo(-1, 4);
      expect(harness.listenerUpParams?.y.value).toBeCloseTo(1, 4);

      // Spatial explosion creates a PannerNode with inverse distance model & coordinates
      const bufBeforeExp = harness.bufferSources;
      audio.playExplosion(2.5, { x: 24, y: 8, z: -12 });
      expect(harness.panners.length).toBe(1);
      const panner = harness.panners[0];
      expect(panner?.distanceModel).toBe("inverse");
      expect(panner?.refDistance).toBe(14);
      expect(panner?.maxDistance).toBe(190);
      expect(panner?.rolloffFactor).toBe(0.85);
      expect(panner?.positionX?.value).toBe(24);
      expect(panner?.positionY?.value).toBe(8);
      expect(panner?.positionZ?.value).toBe(-12);
      // Rock-crumble/gravel cascade adds multi-layer noise buffers (>= 3 noise bursts)
      expect(harness.bufferSources - bufBeforeExp).toBeGreaterThanOrEqual(3);

      // Disabling spatial audio routes directly to sfxBus without creating PannerNodes
      audio.setSpatialAudioEnabled(false);
      audio.playFire("gale_mortar", { x: 12, y: 4, z: 6 });
      expect(harness.panners.length).toBe(1);

      // Hybrid foley for wood, stone, and foliage prop collapses
      audio.setSpatialAudioEnabled(true);
      const bufBeforeFoley = harness.bufferSources;
      audio.playPropCollapse("wood", { x: 5, y: 6, z: 7 });
      audio.playPropCollapse("stone", { x: -4, y: 3, z: 9 });
      audio.playPropCollapse("foliage", { x: 1, y: 2, z: 3 });
      expect(harness.panners.length).toBe(4);
      expect(harness.bufferSources - bufBeforeFoley).toBeGreaterThanOrEqual(8);

      // Subterranean cavity echo send activates lazily when enclosed > 0
      const delaysBeforeSub = harness.delays.length;
      audio.setListenerSubterranean(0.75);
      expect(audio.getListenerSubterranean()).toBe(0.75);
      expect(harness.delays.length).toBeGreaterThan(delaysBeforeSub);

      audio.dispose();
      expect(vi.getTimerCount()).toBe(0);
      expect(panner?.disconnect).toHaveBeenCalled();

      // Legacy AudioListener fallback (setPosition / setOrientation)
      const legacyHarness = createSpatialAudioHarness({ legacyListener: true });
      stubAudioContext(legacyHarness.ctx);
      const legacyAudio = new SynthAudio();
      await legacyAudio.unlockAndStartMusic();
      legacyAudio.updateListenerTransform(
        { x: 1, y: 2, z: 3 },
        { x: 1, y: 0, z: 0 },
        { x: 0, y: 1, z: 0 },
      );
      expect(legacyHarness.legacySetPosition).toHaveBeenCalledWith(1, 2, 3);
      expect(legacyHarness.legacySetOrientation).toHaveBeenCalledWith(1, 0, 0, 0, 1, 0);
      legacyAudio.dispose();

      // Headless fallback without WebAudio never throws
      stubAudioContext(undefined);
      const headless = new SynthAudio();
      expect(() => {
        headless.setMasterVolume(0.7);
        headless.setSfxVolume(0.5);
        headless.setMusicVolume(0.4);
        headless.setAnnouncerVolume(0.8);
        headless.updateListenerTransform(
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 0, z: -1 },
          { x: 0, y: 1, z: 0 },
        );
        headless.setListenerSubterranean(0.9);
        headless.playExplosion(2.4, { x: 5, y: 5, z: 5 });
        headless.playPropCollapse("wood", { x: 1, y: 2, z: 3 });
        headless.dispose();
      }).not.toThrow();
    });
  });

  describe("3. InputController sensitivity, invertY, custom keybinds & CameraRig FOV/shake", () => {
    it("applies sensitivity scaling, invertY orbit flip, Q/E camera orbit, and custom keybind remaps while preserving Arrow keys", () => {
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

      let arcToggles = 0;
      let overviewToggles = 0;
      let burrowCalls = 0;
      const fired: number[] = [];
      const orbits: Array<{ yaw: number; pitch: number; zoom: number }> = [];

      const callbacks: InputCallbacks = {
        onFire: (p) => fired.push(p),
        onUtility: () => undefined,
        onRetreatBurrow: () => {
          burrowCalls += 1;
        },
        onDroneNudge: () => undefined,
        onSelectGadgetIndex: () => undefined,
        onToggleOverviewZoom: () => {
          overviewToggles += 1;
        },
        onToggleArcMode: () => {
          arcToggles += 1;
        },
      };

      const input = new InputController(
        mockCanvas,
        callbacks,
        (dy, dp, dz) => orbits.push({ yaw: dy, pitch: dp, zoom: dz }),
        mockWindow,
        mockDoc,
      );
      input.setCanAct(true, true, false);
      input.setAim(0, 0);

      // Right-Drag Sensitivity 2.0 doubles orbit delta compared to 1.0
      input.setSensitivity(1.0);
      canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
      windowBus.dispatch("mousemove", { clientX: 410, clientY: 310 } as unknown as Event);
      windowBus.dispatch("mouseup", { button: 2, clientX: 410, clientY: 310 } as unknown as Event);
      const baseOrbit = orbits[orbits.length - 1];
      expect(baseOrbit).toBeDefined();

      input.setSensitivity(2.0);
      canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
      windowBus.dispatch("mousemove", { clientX: 410, clientY: 310 } as unknown as Event);
      windowBus.dispatch("mouseup", { button: 2, clientX: 410, clientY: 310 } as unknown as Event);
      const doubleOrbit = orbits[orbits.length - 1];
      expect(doubleOrbit?.yaw).toBeCloseTo((baseOrbit?.yaw ?? 0) * 2, 5);
      expect(doubleOrbit?.pitch).toBeCloseTo((baseOrbit?.pitch ?? 0) * 2, 5);

      // InvertY flips vertical right-drag orbit pitch sign
      input.setInvertY(true);
      canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
      windowBus.dispatch("mousemove", { clientX: 400, clientY: 310 } as unknown as Event);
      windowBus.dispatch("mouseup", { button: 2, clientX: 400, clientY: 310 } as unknown as Event);
      const invOrbit = orbits[orbits.length - 1];
      expect(invOrbit?.pitch).toBeLessThan(0);

      // Default SettingsStore keybinds leave Q/E Tabletop camera orbit functional out of the box
      input.setKeybinds(DEFAULT_KEYBINDS);
      const orbitsBeforeQ = orbits.length;
      windowBus.dispatch("keydown", { code: "KeyQ", repeat: false } as unknown as Event);
      input.update(0.2);
      windowBus.dispatch("keyup", { code: "KeyQ" } as unknown as Event);
      expect(orbits.length).toBe(orbitsBeforeQ + 1);
      expect(orbits[orbitsBeforeQ]?.yaw).toBeGreaterThan(0.2);

      // Custom keybinds remap movement, overviewZoom, arc, burrow, and fire
      input.setKeybinds({
        ...DEFAULT_KEYBINDS,
        moveForward: "KeyI",
        overviewZoom: "KeyO",
        toggleArc: "KeyH",
        retreatBurrow: "KeyU",
        fire: "KeyJ",
      });

      windowBus.dispatch("keydown", { code: "KeyW", repeat: false } as unknown as Event);
      expect(input.update(0.016).forward).toBe(0);
      windowBus.dispatch("keyup", { code: "KeyW" } as unknown as Event);

      windowBus.dispatch("keydown", { code: "KeyI", repeat: false } as unknown as Event);
      expect(input.update(0.016).forward).toBe(1);
      windowBus.dispatch("keyup", { code: "KeyI" } as unknown as Event);

      // Arrow keys default to smooth keyboard aiming (aimUp adjusts pitch, does NOT walk forward)
      input.setInvertY(false);
      input.setAim(0, 0.2);
      windowBus.dispatch("keydown", { code: "ArrowUp", repeat: false } as unknown as Event);
      const arrowAimSnap = input.update(0.1);
      expect(arrowAimSnap.forward).toBe(0);
      expect(arrowAimSnap.pitch).toBeGreaterThan(0.2);
      windowBus.dispatch("keyup", { code: "ArrowUp" } as unknown as Event);

      windowBus.dispatch("keydown", { code: "KeyO", repeat: false } as unknown as Event);
      windowBus.dispatch("keydown", { code: "KeyH", repeat: false } as unknown as Event);
      windowBus.dispatch("keydown", { code: "KeyU", repeat: false } as unknown as Event);
      expect(overviewToggles).toBe(1);
      expect(arcToggles).toBe(1);
      expect(burrowCalls).toBe(1);

      windowBus.dispatch("keydown", { code: "KeyJ", repeat: false } as unknown as Event);
      expect(input.isCharging()).toBe(true);
      input.update(0.1);
      windowBus.dispatch("keyup", { code: "KeyJ" } as unknown as Event);
      expect(fired.length).toBe(1);

      input.dispose();
    });

    it("updates CameraRig FOV and scales/disables screen shake via setBaseFov and setShakeScale", () => {
      const rig = new CameraRig(16 / 9);
      const world = new SdfWorld(7, "emerald_spire", "duel");

      rig.setBaseFov(78);
      expect(rig.getBaseFov()).toBe(78);
      expect(rig.camera.fov).toBeCloseTo(78, 2);

      // Clamps out-of-range FOV to [50, 85]
      rig.setBaseFov(120);
      expect(rig.getBaseFov()).toBe(85);
      rig.setBaseFov(20);
      expect(rig.getBaseFov()).toBe(50);

      // Zero shakeScale suppresses shake & FOV kicks completely
      rig.setShakeScale(0);
      expect(rig.getShakeScale()).toBe(0);
      rig.triggerShake(1.2, 0.5);
      rig.triggerFovKick(8.0, 0.4);
      expect(rig.getFovKickOffset()).toBe(0);

      rig.update({
        targetPos: { x: world.centerX, y: 10, z: world.centerZ },
        yaw: 0,
        pitch: 0.1,
        phase: "ACTIVE",
        localAlive: true,
        shotPos: null,
        world,
        dtSec: 0.016,
      });
      expect(rig.camera.fov).toBeCloseTo(50, 2);
    });
  });

  describe("4. GamepadController deadzone, sticks, triggers, cycling & edge detection", () => {
    function makePad(
      axes: number[],
      pressedIndices: number[] = [],
      analogOverrides?: Record<number, number>,
    ): GamepadLike {
      const buttons: GamepadButtonLike[] = Array.from({ length: 16 }, (_, idx) => {
        const val = analogOverrides?.[idx] ?? (pressedIndices.includes(idx) ? 1 : 0);
        return { pressed: pressedIndices.includes(idx) || val >= 0.5, value: val };
      });
      return { connected: true, axes, buttons };
    }

    it("filters values inside deadzone and rescales smooth motion outside deadzone", () => {
      expect(applyRadialDeadzone(0.1, -0.1, 0.2)).toEqual({ x: 0, y: 0 });
      const outside = applyRadialDeadzone(0.6, 0, 0.2);
      expect(outside.x).toBeCloseTo(0.5, 4);
      expect(outside.y).toBeCloseTo(0, 4);
    });

    it("handles stick move/aim, RT charge-release, LB/RB cycling, D-Pad pitch aim, double-tap A backflip, B burrow/cancel, Y drone, and Start pause", () => {
      let currentPad: GamepadLike | null = null;
      const gp = new GamepadController(() => (currentPad ? [currentPad] : []));
      gp.setDeadzone(0.2);

      // Disconnected frame
      expect(gp.poll(0.016).connected).toBe(false);

      // Inside deadzone -> zero move/aim
      currentPad = makePad([0.1, -0.1, 0.05, 0.05]);
      const deadFrame = gp.poll(0.016);
      expect(deadFrame.connected).toBe(true);
      expect(deadFrame.moveForward).toBe(0);
      expect(deadFrame.aimDeltaYaw).toBe(0);

      // Left stick forward/right + Right stick aim + LT orbitCameraHeld + RB cycle + Y toggleArcPressed + Start pause + D-Pad Up pitch
      currentPad = makePad([0.8, -0.6, 0.5, -0.5], [3, 5, 9, 12], { 6: 0.9, 7: 0.85 });
      const f1 = gp.poll(0.1, false);
      expect(f1.moveRight).toBeGreaterThan(0.5);
      expect(f1.moveForward).toBeGreaterThan(0.3);
      expect(f1.aimDeltaYaw).toBeLessThan(0);
      expect(f1.aimDeltaPitch).toBeGreaterThan(0);
      expect(f1.orbitCameraHeld).toBe(true);
      expect(f1.fireChargeStarted).toBe(true);
      expect(f1.fireChargeHeld).toBe(true);
      expect(f1.gadgetCycleDelta).toBe(1);
      expect(f1.toggleArcPressed).toBe(true);
      expect(f1.pausePressed).toBe(true);
      expect(f1.powerDelta).toBe(0);

      // D-Pad Up/Down alone gently adjusts aimDeltaPitch (never dials power)
      currentPad = makePad([0, 0, 0, 0], [12]);
      const dpadUpFrame = gp.poll(0.1, false);
      expect(dpadUpFrame.aimDeltaPitch).toBeGreaterThan(0);
      expect(dpadUpFrame.powerDelta).toBe(0);

      currentPad = makePad([0, 0, 0, 0], [13]);
      const dpadDownFrame = gp.poll(0.1, false);
      expect(dpadDownFrame.aimDeltaPitch).toBeLessThan(0);
      expect(dpadDownFrame.powerDelta).toBe(0);

      // Restore buttons held so next frame verifies no re-fired rising edges
      currentPad = makePad([0.8, -0.6, 0.5, -0.5], [3, 5, 9, 12], { 6: 0.9, 7: 0.85 });
      gp.poll(0.016, true);

      // Holding same buttons does NOT re-fire rising edges
      const f2 = gp.poll(0.1, true);
      expect(f2.fireChargeStarted).toBe(false);
      expect(f2.gadgetCycleDelta).toBe(0);
      expect(f2.toggleArcPressed).toBe(false);
      expect(f2.pausePressed).toBe(false);

      // Releasing RT triggers fireChargeReleased; LB cycles -1
      currentPad = makePad([0, 0, 0, 0], [4], { 7: 0 });
      const f3 = gp.poll(0.016, true);
      expect(f3.fireChargeReleased).toBe(true);
      expect(f3.gadgetCycleDelta).toBe(-1);

      // B while charging cancels charge; B while not charging triggers retreatBurrow
      currentPad = makePad([0, 0, 0, 0], [1]);
      const bCancel = gp.poll(0.016, true);
      expect(bCancel.cancelChargePressed).toBe(true);
      expect(bCancel.retreatBurrowPressed).toBe(false);

      currentPad = makePad([0, 0, 0, 0], []);
      gp.poll(0.016, false);
      currentPad = makePad([0, 0, 0, 0], [1]);
      const bBurrow = gp.poll(0.016, false);
      expect(bBurrow.retreatBurrowPressed).toBe(true);
      expect(bBurrow.cancelChargePressed).toBe(false);

      // Double-tap A while stationary triggers backflip
      currentPad = makePad([0, 0, 0, 0], [0]);
      const aTap1 = gp.poll(0.05, false);
      expect(aTap1.jumpPressed).toBe(true);
      expect(aTap1.backflipPressed).toBe(false);
      currentPad = makePad([0, 0, 0, 0], []);
      gp.poll(0.05, false);
      currentPad = makePad([0, 0, 0, 0], [0]);
      const aTap2 = gp.poll(0.05, false);
      expect(aTap2.backflipPressed).toBe(true);
    });
  });

  describe("5. SettingsModal native <dialog>, tabs, sliders, keybinds & DOM accessibility sync", () => {
    it("uses native <dialog closedby='any'>, switches 4 tabs via click & keyboard, updates sliders, and syncs accessibility attributes", () => {
      const doc = new FakeDocument();
      const parent = doc.createElement("div");
      const store = new SettingsStore(createMemoryStorage());
      const openEvents: boolean[] = [];

      const modal = new SettingsModal(parent as unknown as HTMLElement, {
        store,
        onOpenChange: (open) => openEvents.push(open),
      });

      const dialog = modal.getDialogElement() as unknown as FakeElement;
      expect(dialog.tagName).toBe("DIALOG");
      expect(dialog.getAttribute("closedby")).toBe("any");
      expect(dialog.getAttribute("aria-labelledby")).toBe("cs-settings-title");
      // Modern Web Guidance: no redundant role="dialog" or aria-modal on native <dialog>
      expect(dialog.hasAttribute("role")).toBe(false);
      expect(dialog.hasAttribute("aria-modal")).toBe(false);

      modal.open();
      expect(modal.isOpen()).toBe(true);
      expect(dialog.showModalCalls).toBe(1);
      expect(openEvents).toEqual([true]);

      // Tab keyboard navigation: ArrowRight -> audio, End -> accessibility, Home -> graphics
      const tablist = dialog.querySelector('[role="tablist"]');
      expect(tablist).not.toBeNull();
      tablist?.dispatchEvent("keydown", { key: "ArrowRight" });
      expect(modal.getActiveTab()).toBe("audio");
      expect(dialog.querySelector('[data-tab="audio"]')?.getAttribute("aria-selected")).toBe("true");
      expect(dialog.querySelector('[data-panel="audio"]')?.hidden).toBe(false);
      expect(dialog.querySelector('[data-panel="graphics"]')?.hidden).toBe(true);

      tablist?.dispatchEvent("keydown", { key: "End" });
      expect(modal.getActiveTab()).toBe("backup");
      tablist?.dispatchEvent("keydown", { key: "ArrowLeft" });
      expect(modal.getActiveTab()).toBe("accessibility");
      tablist?.dispatchEvent("keydown", { key: "Home" });
      expect(modal.getActiveTab()).toBe("graphics");

      // Slider update syncs store + CSS progress custom properties
      const fovSlider = dialog.querySelector('[data-ref="set-fov"]');
      expect(fovSlider).not.toBeNull();
      if (fovSlider) {
        fovSlider.value = "74";
        fovSlider.dispatchEvent("input");
        expect(store.get().fov).toBe(74);
        expect(fovSlider.style.getPropertyValue("--control-value")).toBe("74");
        expect(fovSlider.style.getPropertyValue("--attr-min")).toBe("50");
        expect(fovSlider.style.getPropertyValue("--attr-max")).toBe("85");
      }

      // Interactive keybind remapper: Escape cancels without closing, KeyZ updates store
      const arcBindBtn = dialog.querySelector('[data-bind-action="toggleArc"]');
      arcBindBtn?.dispatchEvent("click");
      expect(arcBindBtn?.textContent).toBe("Press key…");
      doc.defaultView.dispatch("keydown", {
        code: "Escape",
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(modal.isOpen()).toBe(true);
      expect(store.get().keybinds.toggleArc).toBe(DEFAULT_KEYBINDS.toggleArc);

      arcBindBtn?.dispatchEvent("click");
      doc.defaultView.dispatch("keydown", {
        code: "KeyZ",
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(store.get().keybinds.toggleArc).toBe("KeyZ");
      expect(arcBindBtn?.textContent).toBe("Z");

      // Obsolete FPS Free-Look Mouse Lock switch is completely removed, while overviewZoom rebind & Reset Defaults work cleanly
      expect(dialog.querySelector('[data-ref="set-free-look"]')).toBeNull();
      expect(dialog.querySelector('[data-bind-action="overviewZoom"]')).not.toBeNull();
      dialog.querySelector('[data-ref="settings-reset"]')?.dispatchEvent("click");
      expect(store.get().keybinds.toggleArc).toBe(DEFAULT_KEYBINDS.toggleArc);

      // Accessibility controls sync data-colorblind, data-high-contrast, and --cs-ui-scale onto documentElement
      store.update({
        colorblindMode: "protanopia",
        highContrastHud: true,
        uiScale: 1.15,
        visualSoundCues: true,
      });
      expect(doc.documentElement.getAttribute("data-colorblind")).toBe("protanopia");
      expect(doc.documentElement.getAttribute("data-high-contrast")).toBe("1");
      expect(doc.documentElement.style.getPropertyValue("--cs-ui-scale")).toBe("1.15");

      // Pure helper also works standalone
      applyAccessibilitySettingsToDom(
        { colorblindMode: "tritanopia", highContrastHud: false, uiScale: 0.9 },
        doc as unknown as Document,
      );
      expect(doc.documentElement.getAttribute("data-colorblind")).toBe("tritanopia");
      expect(doc.documentElement.getAttribute("data-high-contrast")).toBe("0");
      expect(doc.documentElement.style.getPropertyValue("--cs-ui-scale")).toBe("0.90");

      modal.close();
      expect(modal.isOpen()).toBe(false);
      expect(dialog.closeCalls).toBe(1);
      expect(openEvents).toEqual([true, false]);

      // Post-dispose events on detached dialog elements must NOT mutate SettingsStore
      const fovBeforeDispose = store.get().fov;
      modal.dispose();
      if (fovSlider) {
        fovSlider.value = "52";
        fovSlider.dispatchEvent("input");
      }
      dialog.querySelector('[data-ref="settings-reset"]')?.dispatchEvent("click");
      expect(store.get().fov).toBe(fovBeforeDispose);
    });

    it("does not steal Tab focus from an open native <dialog open> when Pause Modal is also open", () => {
      const origDoc = (globalThis as Record<string, unknown>).document;
      const origWin = (globalThis as Record<string, unknown>).window;
      const doc = new FakeDocument();
      const appEl = doc.createElement("div");
      doc.registerById("app", appEl);
      doc.body.appendChild(appEl);
      const hudRoot = doc.createElement("div");
      doc.body.appendChild(hudRoot);

      (globalThis as Record<string, unknown>).document = doc;
      (globalThis as Record<string, unknown>).window = doc.defaultView;

      try {
        const hudCallbacks: HudCallbacks = {
          onNameChange: () => undefined,
          onColorChange: () => undefined,
          onSelectSpecies: () => undefined,
          onUnlockSpecies: () => undefined,
          onStartingLoadoutChange: () => undefined,
          onThemeChange: () => undefined,
          onGameModeChange: () => undefined,
          onBotCountChange: () => undefined,
          onPlaySandbox: () => undefined,
          onCreateRoom: () => undefined,
          onJoinRoom: () => undefined,
          onStartOnlineMatch: () => undefined,
          onLeaveRoom: () => undefined,
          onCopyInviteLink: () => undefined,
          onSelectGadget: () => undefined,
          onBuyAbility: () => undefined,
          onPickMutation: () => undefined,
          onRerollDraft: () => undefined,
          onToggleMute: () => undefined,
          onToggleMusicMute: () => undefined,
          onPlayAgain: () => undefined,
          onBackToLobby: () => undefined,
        };
        const hud = new HudController(
          hudRoot as unknown as HTMLElement,
          hudCallbacks,
        );
        const store = new SettingsStore(createMemoryStorage());
        const modal = new SettingsModal(hudRoot as unknown as HTMLElement, {
          store,
        });

        // Open Pause Modal (activates HudController focus trap) AND open native <dialog> SettingsModal
        hud.setPauseOpen(true, false, true);
        modal.open();
        const dialog = modal.getDialogElement() as unknown as FakeElement;
        const fovSlider = dialog.querySelector('[data-ref="set-fov"]');
        fovSlider?.focus();
        expect(doc.activeElement).toBe(fovSlider);

        let preventedWhileDialogOpen = false;
        doc.defaultView.dispatch("keydown", {
          key: "Tab",
          shiftKey: false,
          preventDefault: () => {
            preventedWhileDialogOpen = true;
          },
        } as unknown as Event);

        expect(preventedWhileDialogOpen).toBe(false);
        expect(doc.activeElement).toBe(fovSlider);

        // Once <dialog> closes, Pause Modal Tab focus trap resumes cleanly
        modal.close();
        doc.activeElement = null;
        let preventedAfterDialogClose = false;
        doc.defaultView.dispatch("keydown", {
          key: "Tab",
          shiftKey: false,
          preventDefault: () => {
            preventedAfterDialogClose = true;
          },
        } as unknown as Event);
        expect(preventedAfterDialogClose).toBe(true);

        modal.dispose();
        hud.dispose();
      } finally {
        if (origDoc !== undefined) {
          (globalThis as Record<string, unknown>).document = origDoc;
        } else {
          delete (globalThis as Record<string, unknown>).document;
        }
        if (origWin !== undefined) {
          (globalThis as Record<string, unknown>).window = origWin;
        } else {
          delete (globalThis as Record<string, unknown>).window;
        }
      }
    });

    it("enforces Modern Web Guidance modal scroll containment and separate vendor slider pseudo-elements in CSS", () => {
      const modalsCss = readFileSync(
        resolve(process.cwd(), "client/src/styles/modals.css"),
        "utf8",
      );
      expect(modalsCss).toContain("dialog:modal");
      expect(modalsCss).toContain("overscroll-behavior: contain");
      expect(modalsCss).toContain("dialog::backdrop");
      expect(modalsCss).toContain("overflow: hidden");
      expect(modalsCss).toContain("::-webkit-slider-runnable-track");
      expect(modalsCss).toContain("::-moz-range-progress");
      expect(modalsCss).not.toMatch(/::-webkit-slider-thumb\s*,\s*::-moz-range-thumb/);

      const baseCss = readFileSync(
        resolve(process.cwd(), "client/src/styles/base.css"),
        "utf8",
      );
      expect(baseCss).toContain('[data-colorblind="deuteranopia"]');
      expect(baseCss).toContain('[data-colorblind="protanopia"]');
      expect(baseCss).toContain('[data-colorblind="tritanopia"]');
      expect(baseCss).toContain('[data-high-contrast="1"]');
      expect(baseCss).toContain("--cs-ui-scale");
    });
  });
});
