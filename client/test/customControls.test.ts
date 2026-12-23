import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SdfWorld,
  type CritterState,
  type OverdriveGadgetId,
  type StandardGadgetId,
} from "@critter/shared";
import {
  CHARGE_SWEEP_RATE,
  InputController,
  MIN_AIM_POWER,
  MIN_BALLISTIC_RELEASE_SEC,
  type InputCallbacks,
  type InputCanvasTarget,
  type InputDocumentTarget,
  type InputGlobalTarget,
} from "../src/game/inputController.js";
import { resolveTabletopCursorTarget } from "../src/game/tabletopAim.js";
import {
  AIM_CONTROL_MODES,
  BINDABLE_ACTIONS,
  DEFAULT_KEYBINDS,
  SETTINGS_STORAGE_KEY,
  SettingsStore,
  createDefaultSettings,
  formatKeyCodeLabel,
  isAimControlMode,
  isValidKeyCode,
  type AimControlMode,
  type BindableAction,
  type KeybindMap,
  type StorageLike,
} from "../src/profile/settingsStore.js";
import { SettingsModal } from "../src/ui/settingsModal.js";

function createMemoryStorage(initial?: Record<string, string>): StorageLike {
  const data = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem(key: string): string | null {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      data.set(key, value);
    },
  };
}

interface EventBus {
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void;
  dispatch(type: string, event: Event): void;
  listenerCount(type?: string): number;
}

function createEventBus(): EventBus {
  const store = new Map<string, Set<EventListenerOrEventListenerObject>>();
  return {
    addEventListener(type, listener): void {
      let set = store.get(type);
      if (!set) {
        set = new Set();
        store.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener): void {
      store.get(type)?.delete(listener);
    },
    dispatch(type, event): void {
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
    listenerCount(type?: string): number {
      if (type !== undefined) {
        return store.get(type)?.size ?? 0;
      }
      let total = 0;
      for (const set of store.values()) {
        total += set.size;
      }
      return total;
    },
  };
}

// Minimal Fake DOM matching SettingsModal's browser surface for deterministic headless tests
class FakeClassList {
  private readonly items = new Set<string>();
  public add(...tokens: string[]): void {
    for (const token of tokens) {
      if (token) this.items.add(token);
    }
  }
  public remove(...tokens: string[]): void {
    for (const token of tokens) {
      this.items.delete(token);
    }
  }
  public contains(token: string): boolean {
    return this.items.has(token);
  }
  public setFromString(raw: string): void {
    this.items.clear();
    for (const token of raw.split(/\s+/)) {
      if (token) this.items.add(token);
    }
  }
}

class FakeStyle {
  private readonly props = new Map<string, string>();
  public setProperty(name: string, value: string): void {
    this.props.set(name, value);
  }
  public getPropertyValue(name: string): string {
    return this.props.get(name) ?? "";
  }
}

class FakeElement {
  public readonly tagName: string;
  public readonly ownerDocument: FakeDocument;
  public readonly classList = new FakeClassList();
  public readonly style = new FakeStyle();
  public readonly children: FakeElement[] = [];
  public parentNode: FakeElement | null = null;
  public hidden = false;
  public open = false;
  public value = "";
  public checked = false;
  public min = "";
  public max = "";
  public tabIndex = 0;
  public textContent = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<EventListener>>();

  public constructor(tagName: string, doc: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = doc;
  }

  public set className(val: string) {
    this.attrs.set("class", val);
    this.classList.setFromString(val);
  }

  public get className(): string {
    return this.attrs.get("class") ?? "";
  }

  public set innerHTML(html: string) {
    this.children.length = 0;
    parseHtmlInto(this, html, this.ownerDocument);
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

  public setAttribute(name: string, val: string): void {
    this.attrs.set(name, val);
    if (name === "class") this.classList.setFromString(val);
    if (name === "value") this.value = val;
    if (name === "min") this.min = val;
    if (name === "max") this.max = val;
    if (name === "open") this.open = true;
    if (name === "hidden") this.hidden = true;
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "open") this.open = false;
    if (name === "hidden") this.hidden = false;
  }

  public showModal(): void {
    this.open = true;
    this.attrs.set("open", "");
  }

  public close(): void {
    this.open = false;
    this.attrs.delete("open");
    this.dispatchEvent("close");
  }

  public focus(): void {
    // No-op in headless test DOM
  }

  public getBoundingClientRect(): {
    left: number;
    top: number;
    width: number;
    height: number;
  } {
    return { left: 100, top: 100, width: 600, height: 500 };
  }

  public addEventListener(
    type: string,
    fn: EventListener,
    options?: boolean | AddEventListenerOptions,
  ): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
    if (typeof options === "object" && options?.signal) {
      options.signal.addEventListener("abort", () => {
        set?.delete(fn);
      });
    }
  }

  public removeEventListener(type: string, fn: EventListener): void {
    this.listeners.get(type)?.delete(fn);
  }

  public dispatchEvent(type: string, props: Record<string, unknown> = {}): {
    defaultPrevented: boolean;
    propagationStopped: boolean;
  } {
    let defaultPrevented = false;
    let propagationStopped = false;
    const ev = {
      type,
      target: this,
      preventDefault: () => {
        defaultPrevented = true;
      },
      stopPropagation: () => {
        propagationStopped = true;
      },
      stopImmediatePropagation: () => {
        propagationStopped = true;
      },
      ...props,
    };
    for (const fn of Array.from(this.listeners.get(type) ?? [])) {
      fn(ev as unknown as Event);
    }
    return { defaultPrevented, propagationStopped };
  }

  public querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const attrMatch = /^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/.exec(selector);
    const classMatch = /^\.([a-zA-Z0-9_-]+)$/.exec(selector);
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        let matched = false;
        if (attrMatch) {
          matched = child.getAttribute(attrMatch[1] ?? "") === attrMatch[2];
        } else if (classMatch) {
          matched = child.classList.contains(classMatch[1] ?? "");
        } else {
          matched = child.tagName === selector.toUpperCase();
        }
        if (matched) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

class FakeDocument {
  public readonly documentElement: FakeElement;
  public readonly defaultView: EventBus;

  public constructor() {
    this.documentElement = new FakeElement("html", this);
    this.defaultView = createEventBus();
  }

  public createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
}

function parseHtmlInto(
  root: FakeElement,
  html: string,
  doc: FakeDocument,
): void {
  const stack: FakeElement[] = [root];
  const voidTags = new Set(["input", "img", "br", "hr"]);
  const tagRe = /<\/?([a-zA-Z0-9-]+)([^>]*)>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html)) !== null) {
    const full = match[0];
    const tagName = (match[1] ?? "").toLowerCase();
    const attrsRaw = match[2] ?? "";
    if (full.startsWith("</")) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const el = doc.createElement(tagName);
    const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrRe.exec(attrsRaw)) !== null) {
      const key = attrMatch[1];
      if (!key || key === "/") continue;
      const val = attrMatch[2] ?? "";
      el.setAttribute(key, val);
    }
    const parent = stack[stack.length - 1];
    parent?.appendChild(el);
    const selfClosing = full.endsWith("/>") || voidTags.has(tagName);
    if (!selfClosing) {
      stack.push(el);
    }
  }
}

function assertNoIllegalDuplicateBinds(keybinds: KeybindMap): void {
  const owners = new Map<string, BindableAction[]>();
  for (const action of BINDABLE_ACTIONS) {
    const code = keybinds[action];
    expect(isValidKeyCode(code)).toBe(true);
    const list = owners.get(code) ?? [];
    list.push(action);
    owners.set(code, list);
  }
  for (const [code, actions] of owners.entries()) {
    if (actions.length > 1) {
      const sorted = actions.slice().sort();
      const allowed =
        (code === "Mouse2" &&
          JSON.stringify(sorted) === '["cancelAim","orbitCamera"]') ||
        (code === "KeyB" &&
          JSON.stringify(sorted) === '["openArmory","retreatBrace"]') ||
        (code === "KeyX" &&
          JSON.stringify(sorted) === '["droneNudge","endRetreat"]');
      expect(allowed).toBe(true);
    }
  }
}

function createInputHarness() {
  const canvasBus = createEventBus();
  const windowBus = createEventBus();
  const docBus = createEventBus();
  const docState = { hidden: false, visibilityState: "visible" };

  const mockCanvas: InputCanvasTarget = {
    addEventListener: (t, l, o) => canvasBus.addEventListener(t, l, o),
    removeEventListener: (t, l, o) => canvasBus.removeEventListener(t, l, o),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
  };
  const mockWindow: InputGlobalTarget = {
    addEventListener: (t, l, o) => windowBus.addEventListener(t, l, o),
    removeEventListener: (t, l, o) => windowBus.removeEventListener(t, l, o),
  };
  const mockDoc: InputDocumentTarget = {
    get hidden() {
      return docState.hidden;
    },
    get visibilityState() {
      return docState.visibilityState;
    },
    addEventListener: (t, l, o) => docBus.addEventListener(t, l, o),
    removeEventListener: (t, l, o) => docBus.removeEventListener(t, l, o),
  };

  const fired: number[] = [];
  const selectedSlots: number[] = [];
  const cursorAims: Array<{ x: number; y: number }> = [];
  const orbits: Array<{ yaw: number; pitch: number; zoom: number }> = [];
  const counts = {
    utility: 0,
    burrow: 0,
    nudge: 0,
    overview: 0,
    arc: 0,
    tapHint: 0,
    speciesSkill: 0,
    targetLock: 0,
    endRetreat: 0,
  };

  const callbacks: InputCallbacks = {
    onFire: (p) => fired.push(p),
    onUtility: () => {
      counts.utility += 1;
    },
    onRetreatBurrow: () => {
      counts.burrow += 1;
    },
    onDroneNudge: () => {
      counts.nudge += 1;
    },
    onSelectGadgetIndex: (i) => selectedSlots.push(i),
    onToggleOverviewZoom: () => {
      counts.overview += 1;
    },
    onCursorAim: (x, y) => cursorAims.push({ x, y }),
    onToggleArcMode: () => {
      counts.arc += 1;
    },
    onTapFireHint: () => {
      counts.tapHint += 1;
    },
    onSpeciesSkill: () => {
      counts.speciesSkill += 1;
    },
    onTargetLock: () => {
      counts.targetLock += 1;
    },
    onEndRetreat: () => {
      counts.endRetreat += 1;
    },
  };

  const controller = new InputController(
    mockCanvas,
    callbacks,
    (yaw, pitch, zoom) => orbits.push({ yaw, pitch, zoom }),
    mockWindow,
    mockDoc,
  );
  controller.setCanAct(true, true, false);
  controller.setAim(0, 0.3);

  return {
    controller,
    mockCanvas,
    canvasBus,
    windowBus,
    docBus,
    docState,
    fired,
    selectedSlots,
    cursorAims,
    orbits,
    counts,
  };
}

function makeCritter(
  overrides: Partial<CritterState> & { id: string },
): CritterState {
  const defaultCharges: Record<
    StandardGadgetId | OverdriveGadgetId,
    number | null
  > = {
    gale_mortar: null,
    quake_club: null,
    vine_grapple: 6,
    spore_burst: 2,
    burrow_bore: 2,
    seeker_firefly: 1,
    gravity_mine: 1,
    shock_magnet: 1,
    mend_brew: 1,
    napalm_bomb: 0,
    thunder_barrage: 0,
    meteor_swarm: 0,
    singularity_rift: 0,
    acorn_nuke: 0,
  };

  return {
    name: overrides.id,
    species: "mole",
    isBot: false,
    team: null,
    seatIndex: 0,
    connected: true,
    position: { x: 20, y: 10, z: 20 },
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    hp: 150,
    maxHp: 150,
    moveStamina: 100,
    maxMoveDistance: 14,
    alive: true,
    evoCharge: 0,
    pendingEvoDraft: false,
    equipped: {},
    apex: null,
    coins: 0,
    loadout: ["gale_mortar", "quake_club", "vine_grapple"],
    gadgetCharges: defaultCharges,
    speciesSkillId: "seismic_tunnel",
    speciesSkillCharges: 1,
    mendBrewPurchasedThisRound: 0,
    kills: 0,
    damageDealt: 0,
    podsCollected: 0,
    score: 0,
    droneNudgeUsedThisTurn: false,
    retreatBurrowUsedThisTurn: false,
    skyBomberDropUsedThisTurn: false,
    grappleUsedThisTurn: false,
    colorIndex: 0,
    color: "#38bdf8",
    ...overrides,
  };
}

describe("Milestone 2 — Fully Customizable Player Controls", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("Suite 1: SettingsStore — All 36 Bindings, Aim Preferences, Formatting & Persistence", () => {
    it("exports all 38 frozen BINDABLE_ACTIONS, exact DEFAULT_KEYBINDS, AimControlMode, and targetSnapAssist defaults", () => {
      expect(BINDABLE_ACTIONS).toHaveLength(38);
      expect(Object.keys(DEFAULT_KEYBINDS)).toHaveLength(38);
      expect(AIM_CONTROL_MODES).toEqual(["cursor", "drag", "keyboard"]);

      expect(DEFAULT_KEYBINDS).toEqual({
        moveForward: "KeyW",
        moveBack: "KeyS",
        moveLeft: "KeyA",
        moveRight: "KeyD",
        jump: "Space",
        backflip: "KeyZ",
        aimLeft: "ArrowLeft",
        aimRight: "ArrowRight",
        aimUp: "ArrowUp",
        aimDown: "ArrowDown",
        targetLock: "KeyT",
        toggleArc: "KeyC",
        toggleArcAlt: "Mouse1",
        cancelAim: "Mouse2",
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

      const defaults = createDefaultSettings();
      expect(defaults.aimControlMode).toBe("cursor");
      expect(defaults.targetSnapAssist).toBe(true);
      assertNoIllegalDuplicateBinds(defaults.keybinds);
    });

    it("validates AimControlMode, key codes, and formats mouse/wheel/keyboard labels cleanly", () => {
      expect(isAimControlMode("cursor")).toBe(true);
      expect(isAimControlMode("drag")).toBe(true);
      expect(isAimControlMode("keyboard")).toBe(true);
      expect(isAimControlMode("telepathy")).toBe(false);
      expect(isAimControlMode("")).toBe(false);
      expect(isAimControlMode(null)).toBe(false);
      expect(isAimControlMode(123)).toBe(false);

      expect(formatKeyCodeLabel("Mouse0")).toBe("Left Click");
      expect(formatKeyCodeLabel("Mouse1")).toBe("Middle Click");
      expect(formatKeyCodeLabel("Mouse2")).toBe("Right Click");
      expect(formatKeyCodeLabel("Mouse3")).toBe("Mouse 4");
      expect(formatKeyCodeLabel("Mouse4")).toBe("Mouse 5");
      expect(formatKeyCodeLabel("Mouse5")).toBe("Mouse 6");
      expect(formatKeyCodeLabel("WheelUp")).toBe("Scroll Up");
      expect(formatKeyCodeLabel("WheelDown")).toBe("Scroll Down");
      expect(formatKeyCodeLabel("KeyV")).toBe("V");
      expect(formatKeyCodeLabel("Digit1")).toBe("1");
      expect(formatKeyCodeLabel("ArrowUp")).toBe("↑");
      expect(formatKeyCodeLabel("Space")).toBe("Space");
      expect(formatKeyCodeLabel("Enter")).toBe("Enter");
      expect(formatKeyCodeLabel("Tab")).toBe("Tab");

      expect(isValidKeyCode("Mouse0")).toBe(true);
      expect(isValidKeyCode("Mouse4")).toBe(true);
      expect(isValidKeyCode("WheelUp")).toBe(true);
      expect(isValidKeyCode("WheelDown")).toBe(true);
      expect(isValidKeyCode("KeyV")).toBe(true);
      expect(isValidKeyCode("")).toBe(false);
      expect(isValidKeyCode("   ")).toBe(false);
      expect(isValidKeyCode("<script>alert(1)</script>")).toBe(false);
      expect(isValidKeyCode("A".repeat(40))).toBe(false);
    });

    it("persists aimControlMode, targetSnapAssist, and custom mouse/wheel/keyboard binds across reloads with defensive cloning", () => {
      const storage = createMemoryStorage();
      const store = new SettingsStore(storage);
      const notifications: AimControlMode[] = [];
      store.subscribe((snap) => {
        notifications.push(snap.aimControlMode);
        snap.keybinds.fire = "KeyH"; // mutating snapshot must not affect store
      });

      store.update({ aimControlMode: "drag", targetSnapAssist: false });
      store.setKeybind("fire", "Mouse1");
      store.setKeybind("zoomIn", "WheelDown");
      store.setKeybind("speciesSkill", "KeyU");

      expect(store.get().keybinds.fire).toBe("Mouse1");
      expect(notifications).toEqual(["drag", "drag", "drag", "drag"]);

      const reloaded = new SettingsStore(storage).get();
      expect(reloaded.aimControlMode).toBe("drag");
      expect(reloaded.targetSnapAssist).toBe(false);
      expect(reloaded.keybinds.fire).toBe("Mouse1");
      expect(reloaded.keybinds.toggleArcAlt).toBe("Mouse0");
      expect(reloaded.keybinds.zoomIn).toBe("WheelDown");
      expect(reloaded.keybinds.zoomOut).toBe("WheelUp");
      expect(reloaded.keybinds.speciesSkill).toBe("KeyU");
      assertNoIllegalDuplicateBinds(reloaded.keybinds);

      const reset = store.resetDefaults();
      expect(reset.aimControlMode).toBe("cursor");
      expect(reset.targetSnapAssist).toBe(true);
      expect(reset.keybinds).toEqual(DEFAULT_KEYBINDS);
    });
  });

  describe("Suite 2: SettingsStore — Contextual Mouse2 Sharing, Conflict Swaps, Legacy Migrations & Sanitization", () => {
    it("allows cancelAim & orbitCamera to share Mouse2 without clobbering, and resolves all conflict-swap edge cases cleanly", () => {
      const store = new SettingsStore(createMemoryStorage());

      // Rebinding cancelAim away from Mouse2 leaves orbitCamera on Mouse2
      let s = store.setKeybind("cancelAim", "KeyR");
      expect(s.keybinds.cancelAim).toBe("KeyR");
      expect(s.keybinds.orbitCamera).toBe("Mouse2");

      // Rebinding cancelAim back onto Mouse2 preserves orbitCamera === Mouse2
      s = store.setKeybind("cancelAim", "Mouse2");
      expect(s.keybinds.cancelAim).toBe("Mouse2");
      expect(s.keybinds.orbitCamera).toBe("Mouse2");
      assertNoIllegalDuplicateBinds(s.keybinds);

      // Standard non-allowlisted conflict swap: jump ("Space") -> "KeyW" swaps moveForward to "Space"
      s = store.setKeybind("jump", "KeyW");
      expect(s.keybinds.jump).toBe("KeyW");
      expect(s.keybinds.moveForward).toBe("Space");
      assertNoIllegalDuplicateBinds(s.keybinds);

      // Edge case A: binding a 3rd non-shareable action ("fire": "Mouse0") onto "Mouse2" while both
      // cancelAim & orbitCamera hold "Mouse2" evicts both cleanly without illegal duplicates!
      s = store.setKeybind("fire", "Mouse2");
      expect(s.keybinds.fire).toBe("Mouse2");
      expect(s.keybinds.cancelAim).not.toBe("Mouse2");
      expect(s.keybinds.orbitCamera).not.toBe("Mouse2");
      assertNoIllegalDuplicateBinds(s.keybinds);

      // Edge case B: reset to defaults, then bind cancelAim (currently sharing Mouse2 with orbitCamera)
      // onto "KeyS" (currently moveBack). orbitCamera MUST stay "Mouse2" and moveBack MUST get a clean
      // unused spare key (NOT "Mouse2"!).
      store.resetDefaults();
      s = store.setKeybind("cancelAim", "KeyS");
      expect(s.keybinds.cancelAim).toBe("KeyS");
      expect(s.keybinds.orbitCamera).toBe("Mouse2");
      expect(s.keybinds.moveBack).not.toBe("Mouse2");
      expect(s.keybinds.moveBack).not.toBe("KeyS");
      assertNoIllegalDuplicateBinds(s.keybinds);

      // No-op when binding action to its own current code emits 0 notifications
      let calls = 0;
      store.subscribe(() => {
        calls += 1;
      });
      store.setKeybind("cancelAim", "KeyS");
      expect(calls).toBe(0);
    });

    it("migrates legacy fire:'Enter' (without fireAlt) + toggleDrone:'KeyQ' cleanly, while preserving intentional fire:'Enter' when fireAlt is present", () => {
      const legacyStorage = createMemoryStorage({
        [SETTINGS_STORAGE_KEY]: JSON.stringify({
          keybinds: {
            fire: "Enter",
            moveForward: "KeyW",
            toggleDrone: "KeyQ",
          },
        }),
      });
      const migrated = new SettingsStore(legacyStorage).get();
      expect(migrated.keybinds.fire).toBe("Mouse0");
      expect(migrated.keybinds.fireAlt).toBe("Enter");
      expect(migrated.keybinds.overviewZoom).toBe("KeyQ");
      expect(migrated.keybinds.orbitLeft).toBe("Tab");
      expect(migrated.keybinds.orbitRight).toBe("KeyE");
      expect(migrated.keybinds.zoomIn).toBe("WheelUp");
      expect(migrated.keybinds.zoomOut).toBe("WheelDown");
      assertNoIllegalDuplicateBinds(migrated.keybinds);

      // Explicit fire: "Enter" WITH explicit fireAlt: "KeyJ" MUST NOT trigger legacy migration
      const explicitStorage = createMemoryStorage({
        [SETTINGS_STORAGE_KEY]: JSON.stringify({
          keybinds: {
            fire: "Enter",
            fireAlt: "KeyJ",
          },
        }),
      });
      const explicit = new SettingsStore(explicitStorage).get();
      expect(explicit.keybinds.fire).toBe("Enter");
      expect(explicit.keybinds.fireAlt).toBe("KeyJ");
      assertNoIllegalDuplicateBinds(explicit.keybinds);
    });

    it("preserves all non-colliding defaults without domino-cascade on partial conflicting keybinds", () => {
      // Partial override: jump -> KeyW should only relocate moveForward -> Space and leave all other defaults intact
      const jumpCollision = new SettingsStore(
        createMemoryStorage({
          [SETTINGS_STORAGE_KEY]: JSON.stringify({
            keybinds: { jump: "KeyW" },
          }),
        }),
      ).get();
      expect(jumpCollision.keybinds.jump).toBe("KeyW");
      expect(jumpCollision.keybinds.moveForward).toBe("Space");
      expect(jumpCollision.keybinds.moveBack).toBe("KeyS");
      expect(jumpCollision.keybinds.moveLeft).toBe("KeyA");
      expect(jumpCollision.keybinds.moveRight).toBe("KeyD");
      for (const action of BINDABLE_ACTIONS) {
        if (action !== "jump" && action !== "moveForward") {
          expect(jumpCollision.keybinds[action]).toBe(DEFAULT_KEYBINDS[action]);
        }
      }
      assertNoIllegalDuplicateBinds(jumpCollision.keybinds);

      // Partial override: pause -> KeyW should only relocate moveForward -> KeyP and preserve all other 34 defaults
      const pauseCollision = new SettingsStore(
        createMemoryStorage({
          [SETTINGS_STORAGE_KEY]: JSON.stringify({
            keybinds: { pause: "KeyW" },
          }),
        }),
      ).get();
      expect(pauseCollision.keybinds.pause).toBe("KeyW");
      expect(pauseCollision.keybinds.moveForward).toBe("KeyP");
      expect(pauseCollision.keybinds.moveBack).toBe("KeyS");
      expect(pauseCollision.keybinds.moveLeft).toBe("KeyA");
      expect(pauseCollision.keybinds.moveRight).toBe("KeyD");
      expect(pauseCollision.keybinds.orbitRight).toBe("KeyE");
      expect(pauseCollision.keybinds.zoomIn).toBe("WheelUp");
      expect(pauseCollision.keybinds.zoomOut).toBe("WheelDown");
      for (const action of BINDABLE_ACTIONS) {
        if (action !== "pause" && action !== "moveForward") {
          expect(pauseCollision.keybinds[action]).toBe(DEFAULT_KEYBINDS[action]);
        }
      }
      assertNoIllegalDuplicateBinds(pauseCollision.keybinds);
    });

    it("sanitizes corrupt JSON, out-of-range values, invalid aimControlMode/snapAssist, XSS codes, and 36-way collisions", () => {
      expect(
        new SettingsStore(
          createMemoryStorage({ [SETTINGS_STORAGE_KEY]: "{bad" }),
        ).get(),
      ).toEqual(createDefaultSettings());

      expect(
        new SettingsStore(
          createMemoryStorage({ [SETTINGS_STORAGE_KEY]: "[1,2,3]" }),
        ).get(),
      ).toEqual(createDefaultSettings());

      const badValues = new SettingsStore(
        createMemoryStorage({
          [SETTINGS_STORAGE_KEY]: JSON.stringify({
            fov: 999,
            mouseSensitivity: 99,
            gamepadDeadzone: -5,
            uiScale: 4.5,
            aimControlMode: "telepathy",
            targetSnapAssist: "yes",
            keybinds: {
              fire: "<script>alert(1)</script>",
              jump: "",
            },
          }),
        }),
      ).get();
      expect(badValues.fov).toBe(85);
      expect(badValues.mouseSensitivity).toBe(2.5);
      expect(badValues.gamepadDeadzone).toBe(0.05);
      expect(badValues.uiScale).toBe(1.5);
      expect(badValues.aimControlMode).toBe("cursor");
      expect(badValues.targetSnapAssist).toBe(true);
      expect(badValues.keybinds.fire).toBe("Mouse0");
      expect(badValues.keybinds.jump).toBe("Space");
      assertNoIllegalDuplicateBinds(badValues.keybinds);

      // 36-way collision stress test: every action set to "KeyW"
      const allSame: Record<string, string> = {};
      for (const action of BINDABLE_ACTIONS) {
        allSame[action] = "KeyW";
      }
      const stress = new SettingsStore(
        createMemoryStorage({
          [SETTINGS_STORAGE_KEY]: JSON.stringify({ keybinds: allSame }),
        }),
      ).get();
      assertNoIllegalDuplicateBinds(stress.keybinds);
    });
  });

  describe("Suite 3: SettingsModal — Controls Tab DOM, Unified Key/Mouse/Wheel Capture, Click Suppression & Cleanup", () => {
    it("renders aimControlMode, targetSnapAssist, and all 36 bind buttons, and syncs edits bidirectionally", () => {
      const doc = new FakeDocument();
      const parent = doc.createElement("div");
      const store = new SettingsStore(createMemoryStorage());
      const modal = new SettingsModal(parent as unknown as HTMLElement, {
        store,
      });
      const dialog = modal.getDialogElement() as unknown as FakeElement;

      const aimSelect = dialog.querySelector('[data-ref="set-aim-mode"]');
      const snapCheck = dialog.querySelector('[data-ref="set-snap-assist"]');
      expect(aimSelect).not.toBeNull();
      expect(snapCheck).not.toBeNull();
      expect(aimSelect?.value).toBe("cursor");
      expect(snapCheck?.checked).toBe(true);

      const optionValues = (aimSelect?.querySelectorAll("option") ?? []).map(
        (opt) => opt.getAttribute("value"),
      );
      expect(optionValues).toEqual(["cursor", "drag", "keyboard"]);

      // All 36 BindableActions have a unique [data-bind-action] button with formatted label
      for (const action of BINDABLE_ACTIONS) {
        const btn = dialog.querySelector(`[data-bind-action="${action}"]`);
        expect(btn).not.toBeNull();
        expect(btn?.textContent).toBe(formatKeyCodeLabel(DEFAULT_KEYBINDS[action]));
      }

      // Mutating controls updates store
      if (aimSelect) {
        aimSelect.value = "keyboard";
        aimSelect.dispatchEvent("change");
      }
      if (snapCheck) {
        snapCheck.checked = false;
        snapCheck.dispatchEvent("change");
      }
      expect(store.get().aimControlMode).toBe("keyboard");
      expect(store.get().targetSnapAssist).toBe(false);

      // External store update syncs back into modal
      store.resetDefaults();
      expect(aimSelect?.value).toBe("cursor");
      expect(snapCheck?.checked).toBe(true);

      modal.dispose();
    });

    it("captures keyboard, mouse buttons (0..4), and scroll wheel with button-specific click suppression, Escape cancel, and leak-free dispose", () => {
      vi.useFakeTimers();
      const doc = new FakeDocument();
      const parent = doc.createElement("div");
      const store = new SettingsStore(createMemoryStorage());
      const modal = new SettingsModal(parent as unknown as HTMLElement, {
        store,
      });
      modal.open("controls");
      const dialog = modal.getDialogElement() as unknown as FakeElement;

      // 1. Keyboard capture on speciesSkill -> KeyU
      const skillBtn = dialog.querySelector('[data-bind-action="speciesSkill"]');
      skillBtn?.dispatchEvent("click");
      expect(skillBtn?.textContent).toBe("Press key…");
      expect(skillBtn?.getAttribute("aria-pressed")).toBe("true");
      doc.defaultView.dispatch("keydown", {
        code: "KeyU",
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(store.get().keybinds.speciesSkill).toBe("KeyU");
      expect(skillBtn?.textContent).toBe("U");
      expect(doc.defaultView.listenerCount()).toBe(0);

      // 2. Middle-click capture on fire -> Mouse1 MUST suppress auxclick, NOT click (so immediate left-click on zoomIn works!)
      const fireBtn = dialog.querySelector('[data-bind-action="fire"]');
      const zoomInBtn = dialog.querySelector('[data-bind-action="zoomIn"]');
      fireBtn?.dispatchEvent("click");
      doc.defaultView.dispatch("mousedown", {
        button: 1,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(store.get().keybinds.fire).toBe("Mouse1");
      expect(fireBtn?.textContent).toBe("Middle Click");
      // click listener MUST NOT be armed after middle-click
      expect(doc.defaultView.listenerCount("click")).toBe(0);
      expect(doc.defaultView.listenerCount("auxclick")).toBe(1);

      // Immediately clicking zoomIn (left-click mousedown + click) starts listening on zoomIn!
      doc.defaultView.dispatch("mousedown", { button: 0 } as unknown as Event);
      expect(doc.defaultView.listenerCount("auxclick")).toBe(0);
      zoomInBtn?.dispatchEvent("click");
      expect(zoomInBtn?.getAttribute("aria-pressed")).toBe("true");

      // Zero-delta wheel is ignored; positive deltaY captures WheelDown
      doc.defaultView.dispatch("wheel", {
        deltaY: 0,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(zoomInBtn?.getAttribute("aria-pressed")).toBe("true");

      doc.defaultView.dispatch("wheel", {
        deltaY: 120,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(store.get().keybinds.zoomIn).toBe("WheelDown");
      expect(zoomInBtn?.textContent).toBe("Scroll Down");

      // Negative deltaY captures WheelUp
      const zoomOutBtn = dialog.querySelector('[data-bind-action="zoomOut"]');
      zoomOutBtn?.dispatchEvent("click");
      doc.defaultView.dispatch("wheel", {
        deltaY: -120,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(store.get().keybinds.zoomOut).toBe("WheelUp");

      // 3. Left-click (button 0) capture arms click suppressor so paired click is swallowed
      fireBtn?.dispatchEvent("click");
      doc.defaultView.dispatch("mousedown", {
        button: 0,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(store.get().keybinds.fire).toBe("Mouse0");
      expect(doc.defaultView.listenerCount("click")).toBe(1);
      let clickPrevented = false;
      doc.defaultView.dispatch("click", {
        preventDefault: () => {
          clickPrevented = true;
        },
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(clickPrevented).toBe(true);
      expect(doc.defaultView.listenerCount("click")).toBe(0);

      // 4. Right-click (button 2) capture prevents contextmenu both during & immediately after capture
      const targetLockBtn = dialog.querySelector('[data-bind-action="targetLock"]');
      targetLockBtn?.dispatchEvent("click");
      let ctxDuring = false;
      doc.defaultView.dispatch("contextmenu", {
        preventDefault: () => {
          ctxDuring = true;
        },
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(ctxDuring).toBe(true);

      doc.defaultView.dispatch("mousedown", {
        button: 2,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(store.get().keybinds.targetLock).toBe("Mouse2");
      let ctxAfter = false;
      doc.defaultView.dispatch("contextmenu", {
        preventDefault: () => {
          ctxAfter = true;
        },
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(ctxAfter).toBe(true);

      // Side mouse buttons Mouse3 & Mouse4
      const backflipBtn = dialog.querySelector('[data-bind-action="backflip"]');
      backflipBtn?.dispatchEvent("click");
      doc.defaultView.dispatch("mousedown", {
        button: 3,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(store.get().keybinds.backflip).toBe("Mouse3");
      expect(backflipBtn?.textContent).toBe("Mouse 4");

      // 5. Escape cancels capture AND shields follow-up <dialog> "cancel" event without closing modal
      skillBtn?.dispatchEvent("click");
      doc.defaultView.dispatch("keydown", {
        code: "Escape",
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      const cancelRes = dialog.dispatchEvent("cancel");
      expect(cancelRes.defaultPrevented).toBe(true);
      expect(modal.isOpen()).toBe(true);
      expect(store.get().keybinds.speciesSkill).toBe("KeyU");

      // 6. Disposing while actively listening & armed cleans up all window listeners and timers
      skillBtn?.dispatchEvent("click");
      expect(doc.defaultView.listenerCount()).toBeGreaterThan(0);
      modal.dispose();
      expect(doc.defaultView.listenerCount()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("leaks zero window listeners after Mouse1-4 capture, exits listening cleanly on same-input/invalid codes, and prevents backdrop light-dismiss during mouse capture", () => {
      vi.useFakeTimers();
      const doc = new FakeDocument();
      const parent = doc.createElement("div");
      const store = new SettingsStore(createMemoryStorage());
      const modal = new SettingsModal(parent as unknown as HTMLElement, {
        store,
      });
      modal.open("controls");
      const dialog = modal.getDialogElement() as unknown as FakeElement;

      const moveFwdBtn = dialog.querySelector('[data-bind-action="moveForward"]');
      const fireBtn = dialog.querySelector('[data-bind-action="fire"]');
      const zoomInBtn = dialog.querySelector('[data-bind-action="zoomIn"]');

      // 1. Defect 2 regression: Mouse1, Mouse3, Mouse4 + auxclick and Mouse2 + auxclick + contextmenu leave ZERO window listeners
      for (const btn of [1, 3, 4] as const) {
        moveFwdBtn?.dispatchEvent("click");
        doc.defaultView.dispatch("mousedown", {
          button: btn,
          preventDefault: () => undefined,
          stopPropagation: () => undefined,
        } as unknown as Event);
        expect(store.get().keybinds.moveForward).toBe(`Mouse${btn}`);
        doc.defaultView.dispatch("auxclick", {
          button: btn,
          preventDefault: () => undefined,
          stopPropagation: () => undefined,
        } as unknown as Event);
        expect(doc.defaultView.listenerCount()).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
      }

      moveFwdBtn?.dispatchEvent("click");
      doc.defaultView.dispatch("mousedown", {
        button: 2,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(store.get().keybinds.moveForward).toBe("Mouse2");
      doc.defaultView.dispatch("auxclick", {
        button: 2,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      doc.defaultView.dispatch("contextmenu", {
        button: 2,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(doc.defaultView.listenerCount()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);

      // Reset to defaults before same-input & invalid-code tests
      store.resetDefaults();

      // 2. Defect 3 regression: same-input rebind (KeyW, Mouse0, WheelUp) & invalid keycode cleanly exit listening state
      moveFwdBtn?.dispatchEvent("click");
      expect(moveFwdBtn?.getAttribute("aria-pressed")).toBe("true");
      doc.defaultView.dispatch("keydown", {
        code: "KeyW",
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(moveFwdBtn?.getAttribute("aria-pressed")).toBe("false");
      expect(moveFwdBtn?.classList.contains("cs-keybind-listening")).toBe(false);
      expect(moveFwdBtn?.textContent).toBe("W");
      expect(doc.defaultView.listenerCount()).toBe(0);

      fireBtn?.dispatchEvent("click");
      expect(fireBtn?.getAttribute("aria-pressed")).toBe("true");
      doc.defaultView.dispatch("mousedown", {
        button: 0,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      doc.defaultView.dispatch("click", {
        button: 0,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(fireBtn?.getAttribute("aria-pressed")).toBe("false");
      expect(fireBtn?.classList.contains("cs-keybind-listening")).toBe(false);
      expect(fireBtn?.textContent).toBe("Left Click");
      expect(doc.defaultView.listenerCount()).toBe(0);

      zoomInBtn?.dispatchEvent("click");
      expect(zoomInBtn?.getAttribute("aria-pressed")).toBe("true");
      doc.defaultView.dispatch("wheel", {
        deltaY: -120,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(zoomInBtn?.getAttribute("aria-pressed")).toBe("false");
      expect(zoomInBtn?.classList.contains("cs-keybind-listening")).toBe(false);
      expect(zoomInBtn?.textContent).toBe("Scroll Up");
      expect(doc.defaultView.listenerCount()).toBe(0);

      moveFwdBtn?.dispatchEvent("click");
      expect(moveFwdBtn?.getAttribute("aria-pressed")).toBe("true");
      doc.defaultView.dispatch("keydown", {
        code: "Bad-Key!",
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(moveFwdBtn?.getAttribute("aria-pressed")).toBe("false");
      expect(moveFwdBtn?.classList.contains("cs-keybind-listening")).toBe(false);
      expect(moveFwdBtn?.textContent).toBe("W");
      expect(doc.defaultView.listenerCount()).toBe(0);

      // 3. Defect 4 regression: Safari fallback (!supportsNativeClosedBy) outside click during mouse capture binds Mouse0 without closing modal
      moveFwdBtn?.dispatchEvent("click");
      dialog.dispatchEvent("pointerdown", { clientX: 10, clientY: 10 });
      doc.defaultView.dispatch("mousedown", {
        button: 0,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      dialog.dispatchEvent("pointerup", { clientX: 10, clientY: 10 });
      doc.defaultView.dispatch("click", {
        button: 0,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(store.get().keybinds.moveForward).toBe("Mouse0");
      expect(modal.isOpen()).toBe(true);
      expect(doc.defaultView.listenerCount()).toBe(0);

      // Normal outside backdrop click AFTER capture still closes dialog cleanly
      dialog.dispatchEvent("pointerdown", { clientX: 10, clientY: 10 });
      dialog.dispatchEvent("pointerup", { clientX: 10, clientY: 10 });
      expect(modal.isOpen()).toBe(false);
      expect(doc.defaultView.listenerCount()).toBe(0);

      modal.close();
      modal.dispose();
      expect(doc.defaultView.listenerCount()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("suspends closedby='any' during listening & Mouse0 holds, ignores stale async close events, clears isOpen() on dispose(), and resets Safari backdrop flag across close/open", () => {
      vi.useFakeTimers();
      const doc = new FakeDocument();
      const parent = doc.createElement("div");
      const store = new SettingsStore(createMemoryStorage());
      const openChanges: boolean[] = [];
      const modal = new SettingsModal(parent as unknown as HTMLElement, {
        store,
        onOpenChange: (open) => openChanges.push(open),
      });
      modal.open("controls");
      const dialog = modal.getDialogElement() as unknown as FakeElement;
      const moveFwdBtn = dialog.querySelector('[data-bind-action="moveForward"]');
      const backflipBtn = dialog.querySelector('[data-bind-action="backflip"]');
      const skillBtn = dialog.querySelector('[data-bind-action="speciesSkill"]');

      expect(dialog.getAttribute("closedby")).toBe("any");

      // 1a. BUG A regression (quick outside Mouse0 click): closedby switches to "closerequest" across pointerup, restores to "any" on click
      moveFwdBtn?.dispatchEvent("click");
      expect(dialog.getAttribute("closedby")).toBe("closerequest");
      dialog.dispatchEvent("pointerdown", { clientX: 10, clientY: 10 });
      doc.defaultView.dispatch("mousedown", {
        button: 0,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(store.get().keybinds.moveForward).toBe("Mouse0");
      expect(dialog.getAttribute("closedby")).toBe("closerequest");
      doc.defaultView.dispatch("pointerup", { clientX: 10, clientY: 10 } as unknown as Event);
      // Still "closerequest" during Chromium pointerup default handler & cancelable "cancel" is prevented
      expect(dialog.getAttribute("closedby")).toBe("closerequest");
      expect(dialog.dispatchEvent("cancel").defaultPrevented).toBe(true);
      doc.defaultView.dispatch("click", {
        button: 0,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(dialog.getAttribute("closedby")).toBe("any");
      expect(modal.isOpen()).toBe(true);
      expect(doc.defaultView.listenerCount()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);

      // 1b. BUG A regression (500ms outside Mouse0 hold): closedby stays "closerequest" past 400ms until pointerup + click
      backflipBtn?.dispatchEvent("click");
      expect(dialog.getAttribute("closedby")).toBe("closerequest");
      dialog.dispatchEvent("pointerdown", { clientX: 10, clientY: 10 });
      doc.defaultView.dispatch("mousedown", {
        button: 0,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(store.get().keybinds.backflip).toBe("Mouse0");
      vi.advanceTimersByTime(500);
      // After 500ms hold, closedby MUST STILL be "closerequest" and "cancel" MUST be prevented
      expect(dialog.getAttribute("closedby")).toBe("closerequest");
      expect(dialog.dispatchEvent("cancel").defaultPrevented).toBe(true);
      doc.defaultView.dispatch("pointerup", { clientX: 10, clientY: 10 } as unknown as Event);
      expect(dialog.getAttribute("closedby")).toBe("closerequest");
      expect(dialog.dispatchEvent("cancel").defaultPrevented).toBe(true);
      doc.defaultView.dispatch("click", {
        button: 0,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(dialog.getAttribute("closedby")).toBe("any");
      expect(modal.isOpen()).toBe(true);
      expect(doc.defaultView.listenerCount()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);

      // 1c. BUG A regression (500ms hold + drag-off with no paired click): fallback timer cleans up after pointerup
      skillBtn?.dispatchEvent("click");
      doc.defaultView.dispatch("mousedown", {
        button: 0,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      vi.advanceTimersByTime(500);
      expect(dialog.getAttribute("closedby")).toBe("closerequest");
      doc.defaultView.dispatch("pointerup", { clientX: 250, clientY: 250 } as unknown as Event);
      vi.advanceTimersByTime(400);
      expect(dialog.getAttribute("closedby")).toBe("any");
      expect(modal.isOpen()).toBe(true);
      expect(doc.defaultView.listenerCount()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);

      // Keyboard & wheel capture restore closedby="any" immediately
      skillBtn?.dispatchEvent("click");
      expect(dialog.getAttribute("closedby")).toBe("closerequest");
      doc.defaultView.dispatch("keydown", {
        code: "KeyV",
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(dialog.getAttribute("closedby")).toBe("any");

      // 2. BUG B regression: Chromium async "close" event arriving after synchronous close() -> open() is ignored
      openChanges.length = 0;
      modal.close();
      modal.open("audio");
      expect(openChanges).toEqual([false, true]);
      expect(dialog.open).toBe(true);
      // Simulate Chromium's queued async "close" task firing while dialog is already reopened
      dialog.dispatchEvent("close");
      expect(modal.isOpen()).toBe(true);
      expect(openChanges).toEqual([false, true]);

      // 3. BUG D regression: Safari stale backdropPointerDownOutside does not close reopened modal
      modal.selectTab("controls");
      dialog.dispatchEvent("pointerdown", { clientX: 10, clientY: 10 });
      modal.close();
      modal.open("controls");
      dialog.dispatchEvent("pointerup", { clientX: 10, clientY: 10 });
      expect(modal.isOpen()).toBe(true);
      // Genuine idle outside click still closes cleanly
      dialog.dispatchEvent("pointerdown", { clientX: 10, clientY: 10 });
      dialog.dispatchEvent("pointerup", { clientX: 10, clientY: 10 });
      expect(modal.isOpen()).toBe(false);

      // 4. BUG C regression: dispose() while open permanently leaves isOpen() === false
      modal.open("controls");
      expect(modal.isOpen()).toBe(true);
      modal.dispose();
      expect(modal.isOpen()).toBe(false);
      expect(dialog.open).toBe(false);
      expect(doc.defaultView.listenerCount()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);

      // Fallback dispose() when dialog.close is absent also leaves isOpen() === false
      const modalNoClose = new SettingsModal(parent as unknown as HTMLElement, {
        store,
      });
      const dialogNoClose = modalNoClose.getDialogElement() as unknown as FakeElement;
      (dialogNoClose as unknown as { close?: unknown }).close = undefined;
      modalNoClose.open("controls");
      expect(modalNoClose.isOpen()).toBe(true);
      modalNoClose.dispose();
      expect(modalNoClose.isOpen()).toBe(false);
      expect(dialogNoClose.open).toBe(false);
    });

    it("cleans up immediately on pointercancel/window blur during Mouse0 capture and suppresses auxclick/contextmenu on >400ms Mouse1/Mouse2 holds", () => {
      vi.useFakeTimers();
      const doc = new FakeDocument();
      const parent = doc.createElement("div");
      const store = new SettingsStore(createMemoryStorage());
      const modal = new SettingsModal(parent as unknown as HTMLElement, {
        store,
      });
      modal.open("controls");
      const dialog = modal.getDialogElement() as unknown as FakeElement;
      const jumpBtn = dialog.querySelector('[data-bind-action="jump"]');
      const doneBtn = dialog.querySelector('[data-ref="settings-done"]');

      // 1a. Mouse0 capture terminated by pointercancel clears all listeners/timers, restores closedby="any", allows Escape & Done
      jumpBtn?.dispatchEvent("click");
      expect(dialog.getAttribute("closedby")).toBe("closerequest");
      dialog.dispatchEvent("pointerdown", { clientX: 10, clientY: 10 });
      doc.defaultView.dispatch("mousedown", {
        button: 0,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(store.get().keybinds.jump).toBe("Mouse0");
      expect(dialog.getAttribute("closedby")).toBe("closerequest");
      expect(doc.defaultView.listenerCount()).toBeGreaterThan(0);

      doc.defaultView.dispatch("pointercancel", {} as unknown as Event);
      expect(dialog.getAttribute("closedby")).toBe("any");
      expect(doc.defaultView.listenerCount()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      // Escape ("cancel") is NOT prevented and Done button click closes the modal
      expect(dialog.dispatchEvent("cancel").defaultPrevented).toBe(false);
      doneBtn?.dispatchEvent("click");
      expect(modal.isOpen()).toBe(false);

      // 1b. Mouse0 capture terminated by window blur clears all listeners/timers, restores closedby="any", allows Escape & Done
      modal.open("controls");
      expect(modal.isOpen()).toBe(true);
      store.resetDefaults();
      jumpBtn?.dispatchEvent("click");
      doc.defaultView.dispatch("mousedown", {
        button: 0,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(store.get().keybinds.jump).toBe("Mouse0");
      expect(dialog.getAttribute("closedby")).toBe("closerequest");
      expect(doc.defaultView.listenerCount()).toBeGreaterThan(0);

      doc.defaultView.dispatch("blur", {} as unknown as Event);
      expect(dialog.getAttribute("closedby")).toBe("any");
      expect(doc.defaultView.listenerCount()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(dialog.dispatchEvent("cancel").defaultPrevented).toBe(false);
      doneBtn?.dispatchEvent("click");
      expect(modal.isOpen()).toBe(false);

      // 2a. Mouse2 capture held for 550ms (Windows order: mousedown -> 550ms -> pointerup -> auxclick + contextmenu)
      modal.open("controls");
      store.resetDefaults();
      jumpBtn?.dispatchEvent("click");
      doc.defaultView.dispatch("mousedown", {
        button: 2,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(store.get().keybinds.jump).toBe("Mouse2");
      // Advancing 550ms mid-hold MUST NOT expire auxclick/contextmenu suppression
      vi.advanceTimersByTime(550);
      expect(doc.defaultView.listenerCount("auxclick")).toBe(1);
      expect(doc.defaultView.listenerCount("contextmenu")).toBe(1);
      expect(vi.getTimerCount()).toBe(0);

      doc.defaultView.dispatch("pointerup", { clientX: 10, clientY: 10 } as unknown as Event);
      expect(vi.getTimerCount()).toBe(1);
      let auxPrevented = false;
      doc.defaultView.dispatch("auxclick", {
        button: 2,
        preventDefault: () => {
          auxPrevented = true;
        },
        stopPropagation: () => undefined,
      } as unknown as Event);
      let ctxPrevented = false;
      doc.defaultView.dispatch("contextmenu", {
        button: 2,
        preventDefault: () => {
          ctxPrevented = true;
        },
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(auxPrevented).toBe(true);
      expect(ctxPrevented).toBe(true);
      expect(dialog.getAttribute("closedby")).toBe("any");
      expect(doc.defaultView.listenerCount()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);

      // 2b. Mouse1 capture held for 550ms (mousedown -> 550ms -> pointerup -> auxclick)
      jumpBtn?.dispatchEvent("click");
      doc.defaultView.dispatch("mousedown", {
        button: 1,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(store.get().keybinds.jump).toBe("Mouse1");
      vi.advanceTimersByTime(550);
      expect(doc.defaultView.listenerCount("auxclick")).toBe(1);
      expect(vi.getTimerCount()).toBe(0);

      doc.defaultView.dispatch("pointerup", { clientX: 10, clientY: 10 } as unknown as Event);
      let midAuxPrevented = false;
      doc.defaultView.dispatch("auxclick", {
        button: 1,
        preventDefault: () => {
          midAuxPrevented = true;
        },
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(midAuxPrevented).toBe(true);
      expect(dialog.getAttribute("closedby")).toBe("any");
      expect(doc.defaultView.listenerCount()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);

      modal.dispose();
      expect(doc.defaultView.listenerCount()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("Suite 4: InputController — Aim Modes, Smooth Keyboard Aim, All 36 Actions & Edge Cases", () => {
    it("supports cursor, drag, and keyboard AimControlModes with smooth keyboard aiming", () => {
      const h = createInputHarness();
      expect(h.controller.getAimControlMode()).toBe("cursor");

      // 1. "cursor" mode: passive canvas hover calls onCursorAim
      h.windowBus.dispatch("mousemove", {
        clientX: 300,
        clientY: 200,
        target: h.mockCanvas,
      } as unknown as Event);
      expect(h.cursorAims).toEqual([{ x: 300, y: 200 }]);

      // 2. "drag" mode: passive hover produces 0 cursorAims & 0 yaw/pitch delta; primary drag steers both
      h.cursorAims.length = 0;
      h.controller.setAimControlMode("drag");
      expect(h.controller.getAimControlMode()).toBe("drag");
      h.controller.setAim(0.4, 0.25);

      h.windowBus.dispatch("mousemove", {
        clientX: 400,
        clientY: 250,
        target: h.mockCanvas,
      } as unknown as Event);
      expect(h.cursorAims).toEqual([]);
      expect(h.controller.getAim()).toEqual({ yaw: 0.4, pitch: 0.25 });

      h.canvasBus.dispatch("mousedown", {
        button: 0,
        clientX: 400,
        clientY: 250,
        target: h.mockCanvas,
      } as unknown as Event);
      h.windowBus.dispatch("mousemove", {
        clientX: 460,
        clientY: 210,
        target: h.mockCanvas,
      } as unknown as Event);
      const afterDrag = h.controller.getAim();
      expect(afterDrag.yaw).toBeLessThan(0.4);
      expect(afterDrag.pitch).toBeGreaterThan(0.25);
      expect(h.cursorAims.length).toBeGreaterThanOrEqual(2);
      h.windowBus.dispatch("mouseup", {
        button: 0,
        clientX: 460,
        clientY: 210,
      } as unknown as Event);

      // 3. "keyboard" mode: disables mouse cursor aim on mousedown & mousemove while orbit & wheel still work
      h.cursorAims.length = 0;
      h.controller.setAimControlMode("keyboard");
      h.controller.setAim(0, 0.3);

      h.windowBus.dispatch("mousemove", {
        clientX: 500,
        clientY: 300,
        target: h.mockCanvas,
      } as unknown as Event);
      h.canvasBus.dispatch("mousedown", {
        button: 0,
        clientX: 500,
        clientY: 300,
        target: h.mockCanvas,
      } as unknown as Event);
      h.windowBus.dispatch("mousemove", {
        clientX: 550,
        clientY: 280,
        target: h.mockCanvas,
      } as unknown as Event);
      h.windowBus.dispatch("mouseup", {
        button: 0,
        clientX: 550,
        clientY: 280,
      } as unknown as Event);
      expect(h.cursorAims).toEqual([]);
      expect(h.controller.getAim()).toEqual({ yaw: 0, pitch: 0.3 });

      // Orbit drag & wheel zoom still work in keyboard mode
      const orbitsBefore = h.orbits.length;
      h.canvasBus.dispatch("mousedown", {
        button: 2,
        clientX: 500,
        clientY: 300,
      } as unknown as Event);
      h.windowBus.dispatch("mousemove", {
        clientX: 530,
        clientY: 310,
      } as unknown as Event);
      h.windowBus.dispatch("mouseup", {
        button: 2,
        clientX: 530,
        clientY: 310,
      } as unknown as Event);
      h.canvasBus.dispatch("wheel", {
        deltaY: -120,
        preventDefault: () => undefined,
      } as unknown as Event);
      expect(h.orbits.length).toBe(orbitsBefore + 2);

      // Smooth keyboard aiming (ArrowLeft/Right/Up/Down): scales with sensitivity, honors invertY, clamps pitch, and NEVER walks!
      h.controller.setSensitivity(1.5);
      h.controller.setInvertY(false);
      h.windowBus.dispatch("keydown", { code: "ArrowLeft", repeat: false } as unknown as Event);
      h.windowBus.dispatch("keydown", { code: "ArrowUp", repeat: false } as unknown as Event);
      const aimSnap1 = h.controller.update(0.2);
      expect(aimSnap1.forward).toBe(0);
      expect(aimSnap1.right).toBe(0);
      expect(aimSnap1.yaw).toBeGreaterThan(0.5);
      expect(aimSnap1.pitch).toBeGreaterThan(0.6);
      h.windowBus.dispatch("keyup", { code: "ArrowLeft" } as unknown as Event);
      h.windowBus.dispatch("keyup", { code: "ArrowUp" } as unknown as Event);

      // InvertY flips aimUp pitch direction and pitch clamps cleanly within [-0.85, 1.15]
      h.controller.setInvertY(true);
      const pitchBeforeInv = h.controller.getAim().pitch;
      h.windowBus.dispatch("keydown", { code: "ArrowUp", repeat: false } as unknown as Event);
      for (let i = 0; i < 10; i++) h.controller.update(0.2);
      expect(h.controller.getAim().pitch).toBeLessThan(pitchBeforeInv);
      expect(h.controller.getAim().pitch).toBeGreaterThanOrEqual(-0.85);
      h.windowBus.dispatch("keyup", { code: "ArrowUp" } as unknown as Event);

      h.controller.dispose();
    });

    it("supports full rebinding across all gameplay actions (mouse, keyboard, wheel), decoupled cancelAim/orbitCamera, and turn-start hold buffer", () => {
      const h = createInputHarness();
      const customBinds: KeybindMap = {
        ...DEFAULT_KEYBINDS,
        fire: "KeyM",
        fireAlt: "Mouse3",
        speciesSkill: "KeyU",
        targetLock: "KeyY",
        endRetreat: "KeyO",
        backflip: "KeyJ",
        useUtility: "Mouse4",
        retreatBurrow: "KeyL",
        droneNudge: "KeyK",
        cancelAim: "KeyH",
        orbitCamera: "Mouse1",
        zoomIn: "Equal",
        zoomOut: "Minus",
        slot1: "KeyQ",
        slot2: "KeyE",
        slot3: "KeyR",
        slot4: "KeyT",
        slot5: "KeyF",
        slot6: "KeyG",
        slot7: "KeyV",
        orbitLeft: "BracketLeft",
        orbitRight: "BracketRight",
      };
      h.controller.setKeybinds(customBinds);

      // Old defaults MUST NOT trigger rebound actions
      h.windowBus.dispatch("keydown", { code: "KeyV", repeat: false } as unknown as Event); // now slot7, not speciesSkill
      h.windowBus.dispatch("keydown", { code: "KeyT", repeat: false } as unknown as Event); // now slot4, not targetLock
      h.windowBus.dispatch("keydown", { code: "Digit1", repeat: false } as unknown as Event);
      h.canvasBus.dispatch("mousedown", { button: 0, clientX: 100, clientY: 100 } as unknown as Event);
      h.controller.update(0.2);
      h.windowBus.dispatch("mouseup", { button: 0, clientX: 100, clientY: 100 } as unknown as Event);
      expect(h.counts.speciesSkill).toBe(0);
      expect(h.counts.targetLock).toBe(0);
      expect(h.fired).toEqual([]);
      expect(h.selectedSlots).toEqual([6, 3]);
      h.selectedSlots.length = 0;

      // Rebound slot1..slot7
      for (const code of ["KeyQ", "KeyE", "KeyR", "KeyT", "KeyF", "KeyG", "KeyV"]) {
        h.windowBus.dispatch("keydown", { code, repeat: false } as unknown as Event);
      }
      expect(h.selectedSlots).toEqual([0, 1, 2, 3, 4, 5, 6]);

      // Rebound speciesSkill, targetLock, retreatBurrow, droneNudge, dedicated backflip
      h.windowBus.dispatch("keydown", { code: "KeyU", repeat: false } as unknown as Event);
      h.windowBus.dispatch("keydown", { code: "KeyY", repeat: false } as unknown as Event);
      h.windowBus.dispatch("keydown", { code: "KeyL", repeat: false } as unknown as Event);
      h.windowBus.dispatch("keydown", { code: "KeyK", repeat: false } as unknown as Event);
      h.windowBus.dispatch("keydown", { code: "KeyJ", repeat: false } as unknown as Event);
      const bfSnap = h.controller.update(0.016);
      expect(h.counts.speciesSkill).toBe(1);
      expect(h.counts.targetLock).toBe(1);
      expect(h.counts.burrow).toBe(1);
      expect(h.counts.nudge).toBe(1);
      expect(bfSnap.backflipPressed).toBe(true);

      // Rebound endRetreat works in RETREAT phase (canMove=true, canFire=false) and ignores old KeyX
      h.controller.setCanAct(true, false, false);
      h.windowBus.dispatch("keydown", { code: "KeyX", repeat: false } as unknown as Event);
      expect(h.counts.endRetreat).toBe(0);
      h.windowBus.dispatch("keydown", { code: "KeyO", repeat: false } as unknown as Event);
      expect(h.counts.endRetreat).toBe(1);
      h.controller.setCanAct(true, true, false);

      // Rebound keyboard fire ("KeyM") Hold-to-Stretch + tap guard
      h.windowBus.dispatch("keydown", { code: "KeyM", repeat: false } as unknown as Event);
      h.controller.update(MIN_BALLISTIC_RELEASE_SEC * 0.5);
      h.windowBus.dispatch("keyup", { code: "KeyM" } as unknown as Event);
      expect(h.fired).toEqual([]);
      expect(h.counts.tapHint).toBe(1);

      h.windowBus.dispatch("keydown", { code: "KeyM", repeat: false } as unknown as Event);
      const kmSnap = h.controller.update(0.2);
      expect(kmSnap.charging).toBe(true);
      expect(kmSnap.chargePower).toBeCloseTo(
        MIN_AIM_POWER + CHARGE_SWEEP_RATE * 0.2,
        4,
      );
      h.windowBus.dispatch("keyup", { code: "KeyM" } as unknown as Event);
      expect(h.fired).toHaveLength(1);

      // Rebound mouse fireAlt ("Mouse3") Hold-to-Stretch + decoupled cancelAim ("KeyH") + decoupled orbitCamera ("Mouse1")
      h.canvasBus.dispatch("mousedown", { button: 3, clientX: 200, clientY: 200 } as unknown as Event);
      h.controller.update(0.2);
      expect(h.controller.isCharging()).toBe(true);
      // Orbiting with Mouse1 mid-stretch does NOT cancel charge when decoupled from cancelAim
      const orbitsBeforeMid = h.orbits.length;
      h.canvasBus.dispatch("mousedown", { button: 1, clientX: 200, clientY: 200 } as unknown as Event);
      expect(h.controller.isRightDragging()).toBe(true);
      h.windowBus.dispatch("mousemove", { clientX: 240, clientY: 200 } as unknown as Event);
      h.windowBus.dispatch("mouseup", { button: 1, clientX: 240, clientY: 200 } as unknown as Event);
      expect(h.orbits.length).toBeGreaterThan(orbitsBeforeMid);
      expect(h.controller.isCharging()).toBe(true);

      // Rebound cancelAim ("KeyH") cancels Mouse3 charge cleanly so releasing Mouse3 does NOT misfire
      h.windowBus.dispatch("keydown", { code: "KeyH", repeat: false } as unknown as Event);
      expect(h.controller.isCharging()).toBe(false);
      h.windowBus.dispatch("mouseup", { button: 3, clientX: 240, clientY: 200 } as unknown as Event);
      expect(h.fired).toHaveLength(1);

      // Mouse4 bound to useUtility cancels active charge and invokes onUtility
      h.canvasBus.dispatch("mousedown", { button: 3, clientX: 200, clientY: 200 } as unknown as Event);
      h.controller.update(0.15);
      expect(h.controller.isCharging()).toBe(true);
      h.canvasBus.dispatch("mousedown", { button: 4, clientX: 200, clientY: 200 } as unknown as Event);
      expect(h.controller.isCharging()).toBe(false);
      expect(h.counts.utility).toBe(1);
      h.windowBus.dispatch("mouseup", { button: 4 } as unknown as Event);
      h.windowBus.dispatch("mouseup", { button: 3 } as unknown as Event);
      expect(h.fired).toHaveLength(1);

      // Keyboard-rebound zoomIn ("Equal") / zoomOut ("Minus") work, while unbound wheel does NOT zoom
      const orbitsBeforeZoom = h.orbits.length;
      h.canvasBus.dispatch("wheel", { deltaY: -120 } as unknown as Event);
      expect(h.orbits.length).toBe(orbitsBeforeZoom);
      h.windowBus.dispatch("keydown", { code: "Equal", repeat: false } as unknown as Event);
      h.windowBus.dispatch("keydown", { code: "Minus", repeat: false } as unknown as Event);
      expect(h.orbits[orbitsBeforeZoom]?.zoom).toBeLessThan(0);
      expect(h.orbits[orbitsBeforeZoom + 1]?.zoom).toBeGreaterThan(0);

      // Turn-start hold buffer works for keyboard fire ("KeyM") pressed <= 0.18s before canFire turns true
      h.controller.setCanAct(true, false, false);
      h.windowBus.dispatch("keydown", { code: "KeyM", repeat: false } as unknown as Event);
      expect(h.controller.isCharging()).toBe(false);
      h.controller.setCanAct(true, true, false);
      h.controller.update(0.05);
      expect(h.controller.isCharging()).toBe(true);
      h.controller.update(0.15);
      h.windowBus.dispatch("keyup", { code: "KeyM" } as unknown as Event);
      expect(h.fired).toHaveLength(2);

      // Blur / visibilitychange / modifier combos / dispose cleanup
      h.windowBus.dispatch("keydown", { code: "KeyM", ctrlKey: true, repeat: false } as unknown as Event);
      expect(h.controller.isCharging()).toBe(false);

      h.windowBus.dispatch("keydown", { code: "KeyM", repeat: false } as unknown as Event);
      expect(h.controller.isCharging()).toBe(true);
      h.docState.hidden = true;
      h.docState.visibilityState = "hidden";
      h.docBus.dispatch("visibilitychange", {} as unknown as Event);
      expect(h.controller.isCharging()).toBe(false);

      h.controller.dispose();
      expect(h.canvasBus.listenerCount()).toBe(0);
      expect(h.windowBus.listenerCount()).toBe(0);
      expect(h.docBus.listenerCount()).toBe(0);
    });

    it("cancels buffered turn-start fire via cancelAim/Escape, supports keyboard orbitCamera, guards mid-charge wheel fire, and activates dragAimHeld on buffered turn start", () => {
      const h = createInputHarness();

      // 1. Defect 5a regression: shared Mouse2 cancelAim cancels 0.18s turn-start buffered fire without orbiting or firing
      h.controller.setCanAct(false, false, false);
      h.canvasBus.dispatch("mousedown", { button: 0, clientX: 100, clientY: 100 } as unknown as Event);
      h.controller.update(0.05);
      h.canvasBus.dispatch("mousedown", { button: 2, clientX: 100, clientY: 100 } as unknown as Event);
      expect(h.controller.isRightDragging()).toBe(false);
      const orbitsBeforeCancel = h.orbits.length;
      h.windowBus.dispatch("mousemove", { clientX: 140, clientY: 120 } as unknown as Event);
      expect(h.orbits.length).toBe(orbitsBeforeCancel);
      h.controller.setCanAct(true, true, false);
      h.controller.update(0.05);
      expect(h.controller.isCharging()).toBe(false);
      expect(h.controller.isRightDragging()).toBe(false);
      h.windowBus.dispatch("mouseup", { button: 2, clientX: 140, clientY: 120 } as unknown as Event);
      h.windowBus.dispatch("mouseup", { button: 0, clientX: 140, clientY: 120 } as unknown as Event);
      expect(h.fired).toEqual([]);
      expect(h.counts.tapHint).toBe(0);

      // 2. Defect 5b regression: rebound keyboard cancelAim ("KeyY") cancels buffered fire
      h.controller.setKeybinds({ ...DEFAULT_KEYBINDS, cancelAim: "KeyY" });
      h.controller.setCanAct(false, false, false);
      h.canvasBus.dispatch("mousedown", { button: 0, clientX: 100, clientY: 100 } as unknown as Event);
      h.controller.update(0.05);
      h.windowBus.dispatch("keydown", { code: "KeyY", repeat: false } as unknown as Event);
      h.windowBus.dispatch("keyup", { code: "KeyY" } as unknown as Event);
      h.controller.setCanAct(true, true, false);
      h.controller.update(0.05);
      expect(h.controller.isCharging()).toBe(false);
      h.windowBus.dispatch("mouseup", { button: 0, clientX: 100, clientY: 100 } as unknown as Event);
      expect(h.fired).toEqual([]);

      // 3. Defect 5c regression: Escape cancels buffered fire (with preventDefault) while idle Escape does NOT call preventDefault
      let idleEscPrevented = false;
      h.windowBus.dispatch("keydown", {
        code: "Escape",
        repeat: false,
        preventDefault: () => {
          idleEscPrevented = true;
        },
      } as unknown as Event);
      expect(idleEscPrevented).toBe(false);

      h.controller.setCanAct(false, false, false);
      h.canvasBus.dispatch("mousedown", { button: 0, clientX: 100, clientY: 100 } as unknown as Event);
      h.controller.update(0.05);
      let bufEscPrevented = false;
      h.windowBus.dispatch("keydown", {
        code: "Escape",
        repeat: false,
        preventDefault: () => {
          bufEscPrevented = true;
        },
      } as unknown as Event);
      expect(bufEscPrevented).toBe(true);
      h.controller.setCanAct(true, true, false);
      h.controller.update(0.05);
      expect(h.controller.isCharging()).toBe(false);
      h.windowBus.dispatch("mouseup", { button: 0, clientX: 100, clientY: 100 } as unknown as Event);
      expect(h.fired).toEqual([]);

      // 4. Defect 6 regression: keyboard-bound orbitCamera ("KeyB") orbits smoothly on pointer move and clears on keyup
      h.controller.setKeybinds({ ...DEFAULT_KEYBINDS, orbitCamera: "KeyB", openArmory: "KeyO" });
      h.windowBus.dispatch("mousemove", { clientX: 100, clientY: 100 } as unknown as Event);
      const orbitsBeforeKeyOrbit = h.orbits.length;
      h.windowBus.dispatch("keydown", { code: "KeyB", repeat: false } as unknown as Event);
      expect(h.controller.isRightDragging()).toBe(true);
      h.windowBus.dispatch("mousemove", { clientX: 125, clientY: 115 } as unknown as Event);
      expect(h.orbits.length).toBe(orbitsBeforeKeyOrbit + 1);
      expect(h.orbits[orbitsBeforeKeyOrbit]?.yaw).toBeLessThan(0);
      h.windowBus.dispatch("keyup", { code: "KeyB" } as unknown as Event);
      expect(h.controller.isRightDragging()).toBe(false);
      h.windowBus.dispatch("mousemove", { clientX: 160, clientY: 140 } as unknown as Event);
      expect(h.orbits.length).toBe(orbitsBeforeKeyOrbit + 1);

      // 5. Defect 7 regression: wheel-bound fireAlt ("WheelUp") scrolled mid-charge does NOT double-fire
      h.controller.setKeybinds({ ...DEFAULT_KEYBINDS, fireAlt: "WheelUp", zoomIn: "Equal" });
      h.canvasBus.dispatch("mousedown", { button: 0, clientX: 200, clientY: 200 } as unknown as Event);
      h.controller.update(0.15);
      expect(h.controller.isCharging()).toBe(true);
      h.canvasBus.dispatch("wheel", { deltaY: -100, preventDefault: () => undefined } as unknown as Event);
      expect(h.fired).toHaveLength(0);
      expect(h.controller.isCharging()).toBe(true);
      h.windowBus.dispatch("mouseup", { button: 0, clientX: 200, clientY: 200 } as unknown as Event);
      expect(h.fired).toHaveLength(1);
      // Scrolling wheel-bound fireAlt when idle still fires once cleanly
      h.canvasBus.dispatch("wheel", { deltaY: -100, preventDefault: () => undefined } as unknown as Event);
      expect(h.fired).toHaveLength(2);

      // 6. Defect 8 regression: "drag" aim mode + 0.18s turn-start hold buffer activates dragAimHeld on turn start
      h.controller.setKeybinds(DEFAULT_KEYBINDS);
      h.controller.setAimControlMode("drag");
      h.controller.setAim(0, 0.3);
      h.cursorAims.length = 0;
      h.controller.setCanAct(false, false, false);
      h.canvasBus.dispatch("mousedown", { button: 0, clientX: 300, clientY: 300 } as unknown as Event);
      h.controller.update(0.05);
      h.controller.setCanAct(true, true, false);
      h.controller.update(0.05);
      expect(h.controller.isCharging()).toBe(true);
      h.windowBus.dispatch("mousemove", { clientX: 330, clientY: 280, target: h.mockCanvas } as unknown as Event);
      expect(h.cursorAims).toEqual([{ x: 330, y: 280 }]);
      expect(h.controller.getAim().yaw).toBeLessThan(0);
      expect(h.controller.getAim().pitch).toBeGreaterThan(0.3);
      h.controller.update(0.1);
      h.windowBus.dispatch("mouseup", { button: 0, clientX: 330, clientY: 280 } as unknown as Event);
      expect(h.fired).toHaveLength(3);

      h.controller.dispose();
    });

    it("resets pointerPosInitialized on setGameplayActive(false)/blur and cancels buffered fire when speciesSkill or useUtility triggers", () => {
      const h = createInputHarness();

      // 1. BUG 1 regression: setGameplayActive(false) resets pointerPosInitialized so keyboard orbitCamera has zero stale jump
      h.controller.setKeybinds({
        ...DEFAULT_KEYBINDS,
        orbitCamera: "KeyB",
        openArmory: "KeyO",
      });
      h.windowBus.dispatch("mousemove", { clientX: 100, clientY: 100 } as unknown as Event);
      h.controller.setGameplayActive(false);
      h.controller.setGameplayActive(true);
      h.windowBus.dispatch("keydown", { code: "KeyB", repeat: false } as unknown as Event);
      expect(h.controller.isRightDragging()).toBe(true);
      const orbitsAfterResume = h.orbits.length;
      // First mousemove at far-away coordinates (898, 600) re-anchors without jumping
      h.windowBus.dispatch("mousemove", { clientX: 898, clientY: 600 } as unknown as Event);
      expect(h.orbits.length).toBe(orbitsAfterResume);
      // Second 2px leftward move orbits smoothly in the exact expected direction (positive yaw, zero pitch)
      h.windowBus.dispatch("mousemove", { clientX: 896, clientY: 600 } as unknown as Event);
      expect(h.orbits.length).toBe(orbitsAfterResume + 1);
      expect(h.orbits[orbitsAfterResume]?.yaw).toBeGreaterThan(0);
      expect(h.orbits[orbitsAfterResume]?.yaw).toBeLessThan(0.05);
      expect(h.orbits[orbitsAfterResume]?.pitch).toBe(0);
      h.windowBus.dispatch("keyup", { code: "KeyB" } as unknown as Event);

      // Same regression across window blur
      h.windowBus.dispatch("blur", {} as unknown as Event);
      h.windowBus.dispatch("keydown", { code: "KeyB", repeat: false } as unknown as Event);
      const orbitsAfterBlur = h.orbits.length;
      h.windowBus.dispatch("mousemove", { clientX: 200, clientY: 150 } as unknown as Event);
      expect(h.orbits.length).toBe(orbitsAfterBlur);
      h.windowBus.dispatch("mousemove", { clientX: 199, clientY: 150 } as unknown as Event);
      expect(h.orbits.length).toBe(orbitsAfterBlur + 1);
      expect(h.orbits[orbitsAfterBlur]?.yaw).toBeGreaterThan(0);
      expect(h.orbits[orbitsAfterBlur]?.yaw).toBeLessThan(0.05);
      expect(h.orbits[orbitsAfterBlur]?.pitch).toBe(0);
      h.windowBus.dispatch("keyup", { code: "KeyB" } as unknown as Event);

      // 2. BUG 2 regression: speciesSkill cancels turn-start fireBufferCode so next update() does not auto-charge
      h.controller.setKeybinds(DEFAULT_KEYBINDS);
      h.controller.setCanAct(false, false, false);
      h.canvasBus.dispatch("mousedown", { button: 0, clientX: 200, clientY: 200 } as unknown as Event);
      h.controller.update(0.04);
      h.controller.setCanAct(true, true, false);
      h.windowBus.dispatch("keydown", { code: "KeyV", repeat: false } as unknown as Event);
      h.windowBus.dispatch("keyup", { code: "KeyV" } as unknown as Event);
      expect(h.counts.speciesSkill).toBe(1);
      h.controller.update(0.05);
      expect(h.controller.isCharging()).toBe(false);
      h.windowBus.dispatch("mouseup", { button: 0, clientX: 200, clientY: 200 } as unknown as Event);
      expect(h.fired).toEqual([]);

      // 3. BUG 2 regression: useUtility cancels turn-start fireBufferCode so next update() does not auto-charge
      h.controller.setCanAct(false, false, false);
      h.canvasBus.dispatch("mousedown", { button: 0, clientX: 200, clientY: 200 } as unknown as Event);
      h.controller.update(0.04);
      h.controller.setCanAct(true, true, false);
      h.windowBus.dispatch("keydown", { code: "KeyG", repeat: false } as unknown as Event);
      h.windowBus.dispatch("keyup", { code: "KeyG" } as unknown as Event);
      expect(h.counts.utility).toBe(1);
      h.controller.update(0.05);
      expect(h.controller.isCharging()).toBe(false);
      h.windowBus.dispatch("mouseup", { button: 0, clientX: 200, clientY: 200 } as unknown as Event);
      expect(h.fired).toEqual([]);

      h.controller.dispose();
    });

    it("supports standalone Control/Alt modifier bindings while blocking chorded shortcuts, and clears jump/backflip/double-tap state on setGameplayActive(false)", () => {
      const h = createInputHarness();
      h.controller.setKeybinds({
        ...DEFAULT_KEYBINDS,
        backflip: "ControlLeft",
        speciesSkill: "AltLeft",
        orbitCamera: "ControlRight",
        fireAlt: "AltRight",
      });

      // 1. Standalone ControlLeft (ctrlKey: true) triggers backflip and prevents default
      let ctrlLeftPrevented = false;
      h.windowBus.dispatch("keydown", {
        code: "ControlLeft",
        ctrlKey: true,
        altKey: false,
        metaKey: false,
        repeat: false,
        preventDefault: () => {
          ctrlLeftPrevented = true;
        },
      } as unknown as Event);
      expect(ctrlLeftPrevented).toBe(true);
      const ctrlSnap = h.controller.update(0.016);
      expect(ctrlSnap.backflipPressed).toBe(true);
      h.windowBus.dispatch("keyup", { code: "ControlLeft" } as unknown as Event);

      // 2. Standalone AltLeft (altKey: true) triggers speciesSkill and calls preventDefault() (no OS menu focus steal)
      let altLeftPrevented = false;
      h.windowBus.dispatch("keydown", {
        code: "AltLeft",
        ctrlKey: false,
        altKey: true,
        metaKey: false,
        repeat: false,
        preventDefault: () => {
          altLeftPrevented = true;
        },
      } as unknown as Event);
      expect(altLeftPrevented).toBe(true);
      expect(h.counts.speciesSkill).toBe(1);
      h.windowBus.dispatch("keyup", { code: "AltLeft" } as unknown as Event);

      // 3. Standalone ControlRight (ctrlKey: true) activates orbitCamera hold + smooth orbit on mousemove
      h.windowBus.dispatch("mousemove", { clientX: 200, clientY: 200 } as unknown as Event);
      const orbitsBefore = h.orbits.length;
      let ctrlRightPrevented = false;
      h.windowBus.dispatch("keydown", {
        code: "ControlRight",
        ctrlKey: true,
        altKey: false,
        metaKey: false,
        repeat: false,
        preventDefault: () => {
          ctrlRightPrevented = true;
        },
      } as unknown as Event);
      expect(ctrlRightPrevented).toBe(true);
      expect(h.controller.isRightDragging()).toBe(true);
      h.windowBus.dispatch("mousemove", { clientX: 220, clientY: 200 } as unknown as Event);
      expect(h.orbits.length).toBe(orbitsBefore + 1);
      h.windowBus.dispatch("keyup", { code: "ControlRight" } as unknown as Event);
      expect(h.controller.isRightDragging()).toBe(false);

      // 4. Standalone AltRight (altKey: true) charges and fires when bound to fireAlt
      h.windowBus.dispatch("keydown", {
        code: "AltRight",
        ctrlKey: false,
        altKey: true,
        metaKey: false,
        repeat: false,
        preventDefault: () => undefined,
      } as unknown as Event);
      h.controller.update(0.2);
      expect(h.controller.isCharging()).toBe(true);
      h.windowBus.dispatch("keyup", { code: "AltRight" } as unknown as Event);
      expect(h.fired).toHaveLength(1);

      // 5. Chorded browser shortcuts (Ctrl+R, Alt+KeyV, Meta+KeyZ, Ctrl+Alt) remain strictly blocked
      h.controller.setKeybinds(DEFAULT_KEYBINDS);
      let chordPrevented = false;
      h.windowBus.dispatch("keydown", {
        code: "KeyR",
        ctrlKey: true,
        altKey: false,
        metaKey: false,
        repeat: false,
        preventDefault: () => {
          chordPrevented = true;
        },
      } as unknown as Event);
      h.windowBus.dispatch("keydown", {
        code: "KeyV",
        ctrlKey: false,
        altKey: true,
        metaKey: false,
        repeat: false,
        preventDefault: () => {
          chordPrevented = true;
        },
      } as unknown as Event);
      h.windowBus.dispatch("keydown", {
        code: "KeyZ",
        ctrlKey: false,
        altKey: false,
        metaKey: true,
        repeat: false,
        preventDefault: () => {
          chordPrevented = true;
        },
      } as unknown as Event);
      h.windowBus.dispatch("keydown", {
        code: "ControlLeft",
        ctrlKey: true,
        altKey: true,
        metaKey: false,
        repeat: false,
        preventDefault: () => {
          chordPrevented = true;
        },
      } as unknown as Event);
      expect(chordPrevented).toBe(false);
      expect(h.counts.speciesSkill).toBe(1);
      expect(h.controller.update(0.016).backflipPressed).toBe(false);

      // 6. setGameplayActive(false) clears jumpQueued, backflipQueued, and spaceTapCooldownSec
      // Case A: queued backflip before pause does NOT produce phantom backflip on resume
      h.windowBus.dispatch("keydown", { code: "KeyZ", repeat: false } as unknown as Event);
      h.controller.setGameplayActive(false);
      h.controller.setGameplayActive(true);
      const afterBackflipResume = h.controller.update(0.016);
      expect(afterBackflipResume.backflipPressed).toBe(false);
      expect(afterBackflipResume.jumpPressed).toBe(false);

      // Case B: queued jump before pause does NOT produce phantom jump on resume
      h.windowBus.dispatch("keydown", { code: "Space", repeat: false } as unknown as Event);
      h.controller.setGameplayActive(false);
      h.controller.setGameplayActive(true);
      const afterJumpResume = h.controller.update(0.016);
      expect(afterJumpResume.jumpPressed).toBe(false);
      expect(afterJumpResume.backflipPressed).toBe(false);

      // Case C: stale double-tap Space cooldown is cleared by setGameplayActive(false),
      // so a single Space tap after resume produces a normal jump (NOT a backflip)
      h.windowBus.dispatch("keydown", { code: "Space", repeat: false } as unknown as Event);
      h.windowBus.dispatch("keyup", { code: "Space" } as unknown as Event);
      const firstJump = h.controller.update(0.016);
      expect(firstJump.jumpPressed).toBe(true);
      expect(firstJump.backflipPressed).toBe(false);

      h.controller.setGameplayActive(false);
      h.controller.setGameplayActive(true);
      h.windowBus.dispatch("keydown", { code: "Space", repeat: false } as unknown as Event);
      h.windowBus.dispatch("keyup", { code: "Space" } as unknown as Event);
      const resumeJump = h.controller.update(0.016);
      expect(resumeJump.jumpPressed).toBe(true);
      expect(resumeJump.backflipPressed).toBe(false);

      h.controller.dispose();
    });
  });

  describe("Suite 5: TabletopAim — snapAssist Toggle", () => {
    it("snaps to rivals by default / when snapAssist is true, and bypasses rival snap when snapAssist is false", () => {
      const world = new SdfWorld(77, "emerald_spire", "duel");
      const critters: CritterState[] = [
        makeCritter({ id: "me", name: "LocalMole", position: { x: 16, y: 10, z: 16 } }),
        makeCritter({ id: "rival", name: "RivalRat", position: { x: 36, y: 10, z: 36 } }),
      ];

      const defaultHit = resolveTabletopCursorTarget({
        world,
        rayOrigin: { x: 37.2, y: 30, z: 36 },
        rayDir: { x: 0, y: -1, z: 0 },
        fallbackPlaneY: 1.8,
        critters,
        localPlayerId: "me",
        selectedGadget: "gale_mortar",
      });
      expect(defaultHit?.hoveredEnemyId).toBe("rival");

      const enabledHit = resolveTabletopCursorTarget({
        world,
        rayOrigin: { x: 37.2, y: 30, z: 36 },
        rayDir: { x: 0, y: -1, z: 0 },
        fallbackPlaneY: 1.8,
        critters,
        localPlayerId: "me",
        selectedGadget: "gale_mortar",
        snapAssist: true,
      });
      expect(enabledHit?.hoveredEnemyId).toBe("rival");

      const disabledHit = resolveTabletopCursorTarget({
        world,
        rayOrigin: { x: 37.2, y: 30, z: 36 },
        rayDir: { x: 0, y: -1, z: 0 },
        fallbackPlaneY: 1.8,
        critters,
        localPlayerId: "me",
        selectedGadget: "gale_mortar",
        snapAssist: false,
      });
      expect(disabledHit).not.toBeNull();
      expect(disabledHit?.hoveredEnemyId).toBeNull();
      expect(disabledHit?.hoveredEnemyName).toBeNull();
      expect(disabledHit?.point.x).toBeCloseTo(37.2, 2);
    });
  });
});
