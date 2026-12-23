import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  SdfWorld,
  computePreviewBlastRadius,
  type CritterState,
  type ImpactEvent,
  type MatchState,
  type OverdriveGadgetId,
  type StandardGadgetId,
  type Vec3,
} from "@critter/shared";
import { CameraRig } from "../src/game/cameraRig.js";
import {
  InputController,
  isEditableTarget,
  type InputCallbacks,
  type InputCanvasTarget,
  type InputDocumentTarget,
  type InputGlobalTarget,
} from "../src/game/inputController.js";
import { buildScatterPlaybackState } from "../src/game/scatterPlayback.js";
import { TrajectoryPreview } from "../src/game/trajectoryPreview.js";
import { TutorialStore } from "../src/game/tutorialCoach.js";
import {
  HudController,
  sanitizeCssColor,
  type HudCallbacks,
  type LobbySelectionState,
} from "../src/ui/hud.js";
import type { PlayerProfile } from "../src/profile/progression.js";

// ── Shared Event Bus for InputController tests ───────────────────────────────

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
      for (const fn of set) {
        if (typeof fn === "function") {
          fn(event);
        } else {
          fn.handleEvent(event);
        }
      }
    },
  };
}

function createInputHarness(): {
  controller: InputController;
  canvasBus: EventBus;
  windowBus: EventBus;
  docBus: EventBus;
  firedPowers: number[];
  selectedIndices: number[];
  utilityCalls: () => number;
  overviewZoomCalls: () => number;
  toggleArcCalls: () => number;
} {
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
  const selectedIndices: number[] = [];
  let utilityCount = 0;
  let overviewCount = 0;
  let arcCount = 0;

  const callbacks: InputCallbacks = {
    onFire: (p) => firedPowers.push(p),
    onUtility: () => {
      utilityCount += 1;
    },
    onRetreatBurrow: () => undefined,
    onDroneNudge: () => undefined,
    onSelectGadgetIndex: (idx) => selectedIndices.push(idx),
    onToggleOverviewZoom: () => {
      overviewCount += 1;
    },
    onToggleArcMode: () => {
      arcCount += 1;
    },
  };

  const controller = new InputController(
    mockCanvas,
    callbacks,
    undefined,
    mockWindow,
    mockDoc,
  );
  controller.setCanAct(true, true, false);
  controller.setAim(0, 0.32);

  return {
    controller,
    canvasBus,
    windowBus,
    docBus,
    firedPowers,
    selectedIndices,
    utilityCalls: () => utilityCount,
    overviewZoomCalls: () => overviewCount,
    toggleArcCalls: () => arcCount,
  };
}

// ── Minimal Pure-Node DOM Stub for HudController verification ────────────────

class MockClassList {
  private readonly classes = new Set<string>();

  public setFromString(raw: string): void {
    this.classes.clear();
    for (const token of raw.split(/\s+/)) {
      if (token) this.classes.add(token);
    }
  }

  public toString(): string {
    return Array.from(this.classes).join(" ");
  }

  public add(...tokens: string[]): void {
    for (const t of tokens) {
      if (t) this.classes.add(t);
    }
  }

  public remove(...tokens: string[]): void {
    for (const t of tokens) {
      this.classes.delete(t);
    }
  }

  public contains(token: string): boolean {
    return this.classes.has(token);
  }

  public toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.classes.has(token)) {
        this.classes.delete(token);
        return false;
      }
      this.classes.add(token);
      return true;
    }
    if (force) {
      this.classes.add(token);
      return true;
    }
    this.classes.delete(token);
    return false;
  }
}

class MockStyle {
  private readonly props = new Map<string, string>();
  public zIndex = "";
  public width = "";
  public left = "";
  public top = "";
  public transform = "";
  public opacity = "";
  public borderColor = "";
  public strokeDashoffset = "";
  public transformWriteCount = 0;

  public setProperty(name: string, value: string): void {
    this.props.set(name, value);
  }

  public getPropertyValue(name: string): string {
    return this.props.get(name) ?? "";
  }
}

class MockElement {
  public readonly tagName: string;
  public readonly classList = new MockClassList();
  public readonly style = new MockStyle();
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: MockElement[] = [];
  public readonly listeners = new Map<string, Set<EventListener>>();
  public parentElement: MockElement | null = null;
  public textContent = "";
  public title = "";
  public disabled = false;
  public src = "";
  public alt = "";
  public value = "";
  public offsetWidth = 100;
  public isConnected = true;
  private _innerHTML = "";
  private readonly refCache = new Map<string, MockElement>();
  private readonly attrElCache = new Map<string, MockElement>();

  public constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get className(): string {
    return this.classList.toString();
  }

  public set className(val: string) {
    this.classList.setFromString(val);
  }

  public get innerHTML(): string {
    return this._innerHTML;
  }

  public set innerHTML(val: string) {
    this._innerHTML = val;
    this.children.length = 0;
    this.refCache.clear();
    this.attrElCache.clear();

    // Parse data-ref markers along with their opening tag attributes (role, aria-*, etc.)
    const tagRe = /<([a-zA-Z0-9-]+)([^>]*data-ref="([^"]+)"[^>]*)>/g;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(val)) !== null) {
      const tag = m[1] ?? "div";
      const attrsRaw = m[2] ?? "";
      const refName = m[3];
      if (refName && !this.refCache.has(refName)) {
        const stub = new MockElement(tag);
        stub.dataset.ref = refName;
        const attrRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
        let am: RegExpExecArray | null;
        while ((am = attrRe.exec(attrsRaw)) !== null) {
          const aName = am[1];
          const aVal = am[2] ?? "";
          if (aName) {
            stub.setAttribute(aName, aVal);
          }
        }
        this.refCache.set(refName, stub);
      }
    }
    const camRe = /data-cam="([^"]+)"/g;
    while ((m = camRe.exec(val)) !== null) {
      const cam = m[1];
      if (cam) {
        const stub = new MockElement("button");
        stub.dataset.cam = cam;
        this.attrElCache.set(`[data-cam="${cam}"]`, stub);
      }
    }
    const pauseRe = /data-pause-action="([^"]+)"/g;
    while ((m = pauseRe.exec(val)) !== null) {
      const act = m[1];
      if (act) {
        const stub = new MockElement("button");
        stub.dataset.pauseAction = act;
        this.attrElCache.set(`[data-pause-action="${act}"]`, stub);
      }
    }
  }

  public get firstElementChild(): MockElement | null {
    return this.children[0] ?? null;
  }

  public appendChild(child: MockElement): MockElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentElement) {
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(type: string, listener: EventListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  public removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  public dispatch(type: string, event: Event): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const listener of set) {
      listener(event);
    }
  }

  public getBoundingClientRect(): {
    left: number;
    right: number;
    top: number;
    bottom: number;
    width: number;
    height: number;
  } {
    return { left: 400, right: 1000, top: 92, bottom: 260, width: 600, height: 168 };
  }

  public querySelector(selector: string): MockElement | null {
    const refMatch = /^\[data-ref="([^"]+)"\]$/.exec(selector);
    if (refMatch?.[1]) {
      const hit = this.refCache.get(refMatch[1]);
      if (hit) return hit;
    }
    const attrHit = this.attrElCache.get(selector);
    if (attrHit) return attrHit;
    if (selector.startsWith(".")) {
      const cls = selector.slice(1);
      if (this.classList.contains(cls)) return this;
    }
    for (const child of this.children) {
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }

  public querySelectorAll(_selector: string): MockElement[] {
    return [];
  }
}

function installMockDocument(): {
  root: MockElement;
  restore: () => void;
} {
  const prevDoc = globalThis.document;
  const root = new MockElement("div");
  const mockDoc = {
    createElement: (tag: string) => new MockElement(tag),
  };
  (globalThis as unknown as { document: unknown }).document = mockDoc;
  return {
    root,
    restore: () => {
      (globalThis as unknown as { document: unknown }).document = prevDoc;
    },
  };
}

function makeCritter(overrides: Partial<CritterState> & { id: string }): CritterState {
  const defaultCharges: Record<StandardGadgetId | OverdriveGadgetId, number | null> = {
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
    position: { x: 30, y: 10, z: 30 },
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    hp: 240,
    maxHp: 240,
    moveStamina: 100,
    maxMoveDistance: 10,
    alive: true,
    evoCharge: 0,
    pendingEvoDraft: false,
    equipped: {},
    apex: null,
    coins: 50,
    loadout: ["gale_mortar", "quake_club", "vine_grapple"],
    gadgetCharges: defaultCharges,
    roundShieldRemaining: 0,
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

function makeHudCallbacks(): HudCallbacks {
  return {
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
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("Milestone 4 Audit Fixes — ScatterPlayback, InputController, TrajectoryPreview, CameraRig, TutorialStore & HUD", () => {
  it("scatterPlayback detects Z-axis-only wall rebounds accurately without dz0=0 bug", () => {
    const subImpact: ImpactEvent = {
      time: 1.2,
      position: { x: 10, y: 8, z: 2 },
      damageRadius: 2.9,
      baseDamage: 18,
      knockbackForce: 9,
      carveOp: null,
      isSubSpore: true,
    };

    // Pure Z-axis rebound (dx === 0, dy === 0, z reverses from +5 to -5 at index 2)
    const zBouncePath: Vec3[] = [
      { x: 10, y: 8, z: 0 },
      { x: 10, y: 8, z: 5 },
      { x: 10, y: 8, z: 10 },
      { x: 10, y: 8, z: 5 },
      { x: 10, y: 8, z: 2 },
    ];
    const bounceState = buildScatterPlaybackState(zBouncePath, [subImpact]);
    expect(bounceState).toBeDefined();
    expect(bounceState?.bouncePos).toEqual({ x: 10, y: 8, z: 10 });
    expect(bounceState?.bounceSec).not.toBeNull();
    expect(bounceState?.bounceSec ?? 0).toBeGreaterThan(0);

    // Straight Z-axis path with no rebound should NOT report a false bounce
    const straightZPath: Vec3[] = [
      { x: 10, y: 8, z: 0 },
      { x: 10, y: 8, z: 4 },
      { x: 10, y: 8, z: 8 },
      { x: 10, y: 8, z: 12 },
    ];
    const noBounceState = buildScatterPlaybackState(straightZPath, [subImpact]);
    expect(noBounceState).toBeDefined();
    expect(noBounceState?.bouncePos).toBeNull();
    expect(noBounceState?.bounceSec).toBeNull();
  });

  it("InputController ignores browser modifier combos, bare Shift / Shift+?, gates gameplayActive and KeyG, and supports isEditableTarget", () => {
    const h = createInputHarness();

    // 1. Browser modifier combos must never trigger gameplay actions
    h.windowBus.dispatch("keydown", { code: "KeyR", ctrlKey: true, repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "KeyR", metaKey: true, repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "Digit1", altKey: true, repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "KeyG", ctrlKey: true, repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "KeyC", metaKey: true, repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "Enter", altKey: true, repeat: false } as unknown as Event);
    expect(h.firedPowers).toEqual([]);
    expect(h.selectedIndices).toEqual([]);
    expect(h.utilityCalls()).toBe(0);
    expect(h.toggleArcCalls()).toBe(0);

    // 2. Bare ShiftLeft / ShiftRight and Shift + ? must NOT fire
    h.windowBus.dispatch("keydown", { code: "ShiftLeft", shiftKey: true, repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "ShiftRight", shiftKey: true, repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "Slash", key: "?", shiftKey: true, repeat: false } as unknown as Event);
    expect(h.firedPowers).toEqual([]);

    // 3. setGameplayActive(false) blocks Tab preventDefault, Digit1-7, KeyG, Enter, KeyR
    h.controller.setGameplayActive(false);
    let tabPrevented = false;
    h.windowBus.dispatch("keydown", {
      code: "Tab",
      repeat: false,
      preventDefault: () => {
        tabPrevented = true;
      },
    } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "Digit2", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "KeyG", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "Enter", repeat: false } as unknown as Event);
    h.windowBus.dispatch("keydown", { code: "KeyR", repeat: false } as unknown as Event);
    expect(tabPrevented).toBe(false);
    expect(h.overviewZoomCalls()).toBe(0);
    expect(h.selectedIndices).toEqual([]);
    expect(h.utilityCalls()).toBe(0);
    expect(h.firedPowers).toEqual([]);

    // Re-enabling gameplayActive restores controls
    h.controller.setGameplayActive(true);
    h.windowBus.dispatch("keydown", { code: "KeyG", repeat: false } as unknown as Event);
    expect(h.utilityCalls()).toBe(1);

    // 4. KeyG is gated on canFire
    h.controller.setCanAct(false, false, false);
    h.windowBus.dispatch("keydown", { code: "KeyG", repeat: false } as unknown as Event);
    expect(h.utilityCalls()).toBe(1);

    // 5. isEditableTarget handles contentEditable as well as form controls
    expect(isEditableTarget({ tagName: "INPUT" } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: "DIV", isContentEditable: true } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: "DIV", isContentEditable: false } as unknown as EventTarget)).toBe(false);

    h.controller.dispose();
  });

  it("TrajectoryPreview uses computePreviewBlastRadius (mapScale + carveMultiplier + weapon damageRadius) and caches static ghostDots matrices", () => {
    const duelWorld = new SdfWorld(42, "emerald_spire", "duel");
    const grandWorld = new SdfWorld(42, "emerald_spire", "grand");
    const duelSpawn = duelWorld.findSpawnPoints(2)[0];
    const grandSpawn = grandWorld.findSpawnPoints(2)[0];
    expect(duelSpawn).toBeDefined();
    expect(grandSpawn).toBeDefined();
    if (!duelSpawn || !grandSpawn) return;

    const preview = new TrajectoryPreview();
    const blastRing = preview.group.getObjectByName("trajectory_blast_ring");
    const ghostDots = preview.group.getObjectByName("trajectory_ghost_dots") as THREE.InstancedMesh | undefined;
    expect(blastRing).toBeDefined();
    expect(ghostDots).toBeDefined();
    if (!blastRing || !ghostDots) return;

    const makeAimDir = (world: SdfWorld, spawn: Vec3): Vec3 => {
      const dx = world.centerX - spawn.x;
      const dz = world.centerZ - spawn.z;
      const len = Math.hypot(dx, dz) || 1;
      return { x: (dx / len) * 0.78, y: 0.62, z: (dz / len) * 0.78 };
    };

    const duelOrigin = { x: duelSpawn.x, y: duelSpawn.y + 0.6, z: duelSpawn.z };
    const duelDir = makeAimDir(duelWorld, duelSpawn);

    // 1. carveMultiplier = 1.3 scales blastRing on duel world while charging
    preview.update(
      duelWorld,
      { gadgetId: "gale_mortar", origin: duelOrigin, direction: duelDir, power: 0.5, charging: true, elapsedSec: 0 },
      { x: 0, y: 0, z: 0 },
      false,
      true,
      null,
      undefined,
      undefined,
      1.0,
      1.3,
    );
    const expectedDuelBoosted = computePreviewBlastRadius("gale_mortar", "duel", 1.3);
    expect(blastRing.scale.x).toBeCloseTo(expectedDuelBoosted.visualRadius, 3);

    // 2. Grand mapScale applies 1.35x scaling cleanly while charging
    const grandOrigin = { x: grandSpawn.x, y: grandSpawn.y + 0.6, z: grandSpawn.z };
    const grandDir = makeAimDir(grandWorld, grandSpawn);
    preview.update(
      grandWorld,
      { gadgetId: "gale_mortar", origin: grandOrigin, direction: grandDir, power: 0.5, charging: true, elapsedSec: 0 },
      { x: 0, y: 0, z: 0 },
      false,
      true,
      null,
      undefined,
      undefined,
      1.0,
      1.0,
    );
    const expectedGrand = computePreviewBlastRadius("gale_mortar", "grand", 1.0);
    expect(blastRing.scale.x).toBeCloseTo(expectedGrand.visualRadius, 3);

    // 3. Overdrive ballistic weapons (e.g. singularity_rift) never expose oracle isTargetLocked even with an enemy nearby
    preview.update(
      duelWorld,
      { gadgetId: "singularity_rift", origin: duelOrigin, direction: duelDir, power: 0.5, charging: true, elapsedSec: 0 },
      { x: 0, y: 0, z: 0 },
      false,
      true,
    );
    const landing = preview.getLandingPoint();
    expect(landing).not.toBeNull();
    if (landing) {
      preview.update(
        duelWorld,
        {
          gadgetId: "singularity_rift",
          origin: duelOrigin,
          direction: duelDir,
          power: 0.5,
          charging: true,
          elapsedSec: 0,
          enemyTargets: [{ x: landing.x + 2.0, y: landing.y, z: landing.z }],
        },
        { x: 0, y: 0, z: 0 },
        false,
        true,
      );
      expect(preview.isTargetLocked()).toBe(false);
    }

    // 4. Ghost arc caching skips rewriting ghostDots matrices on identical params/arcScale/minDotDistanceM
    const ghostParams = {
      gadgetId: "gale_mortar" as const,
      origin: duelOrigin,
      direction: duelDir,
      power: 0.45,
      minDotDistanceM: 0.85,
    };
    preview.update(
      duelWorld,
      { gadgetId: "gale_mortar", origin: duelOrigin, direction: duelDir, power: 0.55, elapsedSec: 0.1 },
      { x: 0, y: 0, z: 0 },
      false,
      true,
      ghostParams,
      undefined,
      undefined,
      1.55,
    );
    expect(ghostDots.count).toBeGreaterThan(0);

    // Spy on setMatrixAt and track instanceMatrix.version to confirm cache hit skips matrix writes & uploads
    let matrixWrites = 0;
    const origSetMatrixAt = ghostDots.setMatrixAt.bind(ghostDots);
    ghostDots.setMatrixAt = (index: number, matrix: THREE.Matrix4): void => {
      matrixWrites += 1;
      origSetMatrixAt(index, matrix);
    };
    const versionBeforeHit = ghostDots.instanceMatrix.version;

    preview.update(
      duelWorld,
      { gadgetId: "gale_mortar", origin: duelOrigin, direction: duelDir, power: 0.55, elapsedSec: 0.25 },
      { x: 0, y: 0, z: 0 },
      false,
      true,
      ghostParams,
      undefined,
      undefined,
      1.55,
    );
    expect(matrixWrites).toBe(0);
    expect(ghostDots.instanceMatrix.version).toBe(versionBeforeHit);

    // Changing arcScale invalidates ghost render cache and rewrites matrices
    preview.update(
      duelWorld,
      { gadgetId: "gale_mortar", origin: duelOrigin, direction: duelDir, power: 0.55, elapsedSec: 0.3 },
      { x: 0, y: 0, z: 0 },
      false,
      true,
      ghostParams,
      undefined,
      undefined,
      2.35,
    );
    expect(matrixWrites).toBeGreaterThan(0);
    expect(ghostDots.instanceMatrix.version).toBeGreaterThan(versionBeforeHit);

    preview.dispose();
  });

  it("CameraRig preserves active fovKickOffset in syncImmediateMode and avoids sky teleport in underground tunnels", () => {
    const rig = new CameraRig(16 / 9);

    // 1. Trigger FOV kick then immediately activate shot cam -> kick must NOT be clobbered
    rig.triggerFovKick(7.0, 0.24);
    expect(rig.getFovKickOffset()).toBeCloseTo(7.0, 3);
    rig.setShotCamActive(true, { x: 0, y: 0, z: 1 });
    expect(rig.getMode()).toBe("shot_cam");
    expect(rig.camera.fov).toBeCloseTo(64 + 7.0, 2);

    // 2. Underground tunnel safety guard: over_shoulder steps toward pivot in open air instead of sky-teleporting
    const world = new SdfWorld(7, "emerald_spire", "duel");
    const cx = world.centerX;
    const cz = world.centerZ;
    const surfaceY = world.getSurfaceY(cx, cz) ?? 12;
    const tunnelY = Math.max(4.0, surfaceY - 4.5);

    // Carve an enclosed pocket/tunnel beneath solid rock
    world.applyCarve({
      shape: "sphere",
      center: { x: cx, y: tunnelY + 1.0, z: cz },
      radius: 2.2,
    });
    // Ensure roof above tunnel is solid and critter pivot is open air
    expect(world.isSolid(cx, tunnelY + 1.1, cz)).toBe(false);

    const tunnelRig = new CameraRig(16 / 9);
    // Prime camera outside tunnel, then damp into tunnel so currentPos would cross solid rock wall
    tunnelRig.update({
      targetPos: { x: cx, y: tunnelY, z: cz },
      yaw: 0,
      pitch: 0,
      phase: "ACTIVE",
      localAlive: true,
      shotPos: null,
      world,
      dtSec: 0.016,
    });
    // Step multiple frames rotating yaw inside the tunnel
    for (let i = 0; i < 12; i++) {
      tunnelRig.update({
        targetPos: { x: cx, y: tunnelY, z: cz },
        yaw: i * 0.55,
        pitch: 0.1,
        phase: "ACTIVE",
        localAlive: true,
        shotPos: null,
        world,
        dtSec: 0.016,
      });
      expect(tunnelRig.camera.position.y).toBeLessThan(world.worldHeight);
      expect(
        world.isSolid(
          tunnelRig.camera.position.x,
          tunnelRig.camera.position.y,
          tunnelRig.camera.position.z,
        ),
      ).toBe(false);
    }
  });

  it("TutorialStore caches getSnapshot() across calls and invalidates cleanly on state mutations", () => {
    const store = new TutorialStore(null);
    const snap1 = store.getSnapshot();
    const snap2 = store.getSnapshot();
    expect(snap1).toBe(snap2);

    store.recordAction("aim_rival");
    const snap3 = store.getSnapshot();
    expect(snap3).not.toBe(snap1);
    expect(snap3.currentStepIndex).toBe(1);
    expect(store.getSnapshot()).toBe(snap3);

    store.toggleEnabled();
    const snap4 = store.getSnapshot();
    expect(snap4).not.toBe(snap3);
    expect(snap4.enabled).toBe(false);
    expect(store.getSnapshot()).toBe(snap4);

    store.replayWalkthrough();
    const snap5 = store.getSnapshot();
    expect(snap5).not.toBe(snap4);
    expect(snap5.enabled).toBe(true);
    expect(snap5.currentStepIndex).toBe(0);
    expect(snap5.completedSteps).toEqual([]);
  });

  it("sanitizeCssColor blocks CSS injection payloads and HudController satisfies modal, pause-sync, showLobby reset, and CSS cleanup invariants", () => {
    // 1. sanitizeCssColor validation
    expect(sanitizeCssColor("#38bdf8")).toBe("#38bdf8");
    expect(sanitizeCssColor("  #FF00aa  ")).toBe("#FF00aa");
    expect(sanitizeCssColor("#ff0000;position:fixed;inset:0", "#f97316")).toBe("#f97316");
    expect(sanitizeCssColor("url(javascript:alert(1))")).toBe("#38bdf8");
    expect(sanitizeCssColor("#fff")).toBe("#38bdf8");
    expect(sanitizeCssColor("rgb(255,0,0)")).toBe("#38bdf8");
    expect(sanitizeCssColor("", "invalid-fallback")).toBe("#38bdf8");

    // 2. HudController DOM checks via minimal Node mock
    const dom = installMockDocument();
    try {
      let startChargeCalls = 0;
      let releaseChargeCalls = 0;
      let cancelChargeCalls = 0;
      const hud = new HudController(
        dom.root as unknown as HTMLElement,
        {
          ...makeHudCallbacks(),
          onStartFireCharge: () => {
            startChargeCalls += 1;
          },
          onReleaseFireCharge: () => {
            releaseChargeCalls += 1;
          },
          onUiFireCancel: () => {
            cancelChargeCalls += 1;
          },
        },
      );

      // Modals have role="dialog" and aria-modal="true"
      const modals = dom.root.children.filter((c) =>
        c.classList.contains("cs-modal-backdrop"),
      );
      expect(modals.length).toBe(4);
      for (const modal of modals) {
        expect(modal.getAttribute("role")).toBe("dialog");
        expect(modal.getAttribute("aria-modal")).toBe("true");
      }

      // Pause modal uses cs-modal-card (not undefined cs-modal) and syncTutorialEnabledUi keeps label synced
      hud.setPauseOpen(true, false, true);
      const pauseModal = modals[2];
      expect(pauseModal?.innerHTML).toContain("cs-modal-card cs-glass cs-pause-modal");
      expect(pauseModal?.innerHTML).not.toContain('class="cs-modal ');

      hud.syncTutorialEnabledUi(false);
      const pauseTutBtn = pauseModal?.querySelector('[data-pause-action="toggle-tutorial"]');
      expect(pauseTutBtn?.textContent).toBe("Tutorial Coach: OFF (Turn On)");

      // Quick Controls card reflects Unified Tabletop point-to-aim & Hold-to-Stretch controls (zero camera switcher / visor / drone clutter)
      const gameLayer = dom.root.children.find((c) =>
        c.classList.contains("cs-game-layer"),
      );
      expect(gameLayer?.querySelector(".cs-cam-switcher")).toBeNull();
      expect(dom.root.querySelector(".cs-visor-overlay")).toBeNull();
      expect(gameLayer?.querySelector(".cs-center-charge")).toBeNull();
      const helpCard = gameLayer?.children.find((c) =>
        c.classList.contains("cs-help-card"),
      );
      expect(helpCard?.innerHTML).toContain(
        "Hold <kbd>Left Click</kbd> / <kbd>Enter</kbd> Stretch &amp; Fire",
      );
      expect(helpCard?.innerHTML).not.toContain("Gold Notch");
      expect(helpCard?.innerHTML).not.toContain("Optic Visor");

      // Server-provided malicious color is sanitized in standings & match-over HTML
      const evilColor = "#ff0000;background-image:url(evil)";
      const c1 = makeCritter({ id: "p1", name: "Mole", color: evilColor, hp: 50, maxHp: 200, kills: 2, score: 100 });
      const c2 = makeCritter({ id: "p2", name: "Rat", color: "#22c55e", hp: 0, maxHp: 200, alive: false });
      const state: MatchState = {
        matchId: "m1",
        roomCode: "TEST",
        mode: "ffa",
        theme: "emerald_spire",
        mapScale: "duel",
        seed: 42,
        round: 1,
        maxRounds: 5,
        turnNumber: 2,
        phase: "MATCH_OVER",
        phaseTimeRemainingSec: 0,
        activePlayerId: "p1",
        activeCritterId: "p1",
        turnOrder: ["p1", "p2"],
        wind: { x: 1, y: 0, z: 0 },
        waterLevel: 1.8,
        carveLog: [],
        critters: [c1, c2],
        evoPods: [],
        hazards: [],
        pendingDrafts: [],
        winnerId: "p1",
        winnerTeam: null,
        matchEndReason: "elimination",
      };

      hud.updateGameHud({
        matchState: state,
        localPlayerId: "p1",
        cameraMode: "tabletop",
        selectedGadget: "gale_mortar",
        charging: false,
        chargePower: 0.58,
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        essenceBreakdown: null,
        compass: {
          rival: { bearingRad: 0.4, distanceM: 18, color: evilColor, label: "Rat" },
          evoPod: null,
        },
      });

      const matchOverModal = modals[3];
      expect(matchOverModal?.innerHTML).not.toContain("background-image");
      expect(matchOverModal?.innerHTML).toContain("#38bdf8");

      // showLobby() resets HP ghost / telemetry state and renders keyboard-accessible species cards
      const profile: PlayerProfile = {
        displayName: "Tester",
        selectedSpecies: "mole",
        selectedColor: "#f97316",
        essence: 100,
        unlockedSpecies: ["mole", "norway_rat", "badger", "glider_squirrel"],
        unlockedCosmetics: [],
        unlockedBonusGadgets: [],
        matchesPlayed: 1,
        wins: 1,
      };
      const selection: LobbySelectionState = {
        theme: "emerald_spire",
        gameMode: "ffa",
        botCount: 2,
        bonusGadget: null,
        startingLoadout: ["gale_mortar", "quake_club", "vine_grapple"],
        joinCodeInput: "",
      };
      hud.showLobby(profile, selection, {
        mode: "online",
        roomCode: "ROOM",
        hostId: "p1",
        playerId: "p1",
        gameMode: "ffa",
        theme: "emerald_spire",
        mapScale: "auto",
        maxRounds: 5,
        botCount: 0,
        botDifficulty: "tactical",
        isPublic: false,
        connected: true,
        error: null,
        bonusGadget: null,
        players: [],
      });
      const lobbyLayer = dom.root.children.find((c) =>
        c.classList.contains("cs-lobby-layer"),
      );
      expect(lobbyLayer?.innerHTML).toContain('role="button"');
      expect(lobbyLayer?.innerHTML).toContain('tabindex="0"');

      // Starting a fresh match after showLobby() snaps HP ghost cleanly (no stale 25% HP carry-over)
      const freshState: MatchState = {
        ...state,
        phase: "ACTIVE",
        wind: { x: 2.1, y: 0, z: 0 },
        critters: [makeCritter({ id: "p1", hp: 200, maxHp: 200 }), c2],
      };
      hud.updateGameHud({
        matchState: freshState,
        localPlayerId: "p1",
        cameraMode: "tabletop",
        selectedGadget: "gale_mortar",
        charging: true,
        lmbCharging: true,
        inSweetSpot: true,
        arcMode: "lob",
        aimPower: 0.72,
        chargePower: 0.71,
        aimDistanceMeters: 24,
        aimTargetLocked: true, // Even if true, gale_mortar MUST NOT show "· LOCK"
        lastShotPower: 0.64,
        lastShotBracketHint: "3m SHORT",
        windDriftZone: {
          driftVec: { x: 3.0, y: 0, z: 0 },
          driftMeters: 3.0,
          uncertaintyRadius: 1.74,
          lateralMeters: 3.0,
          rangeMeters: 0,
          relativeWindAngleRad: Math.PI / 2,
        },
        compass: {
          rival: { bearingRad: 0.4, distanceM: 18, color: "#22c55e", label: "Rat" },
          evoPod: { bearingRad: -0.2, distanceM: 14 },
        },
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        essenceBreakdown: null,
      });
      const hpGhost = gameLayer?.querySelector('[data-ref="bl-hp-ghost"]');
      expect(hpGhost?.classList.contains("cs-hp-ghost-snap")).toBe(true);

      // In Tabletop View, top compass hides redundant RIVAL pip and shows only POD pip when an Evo Pod exists
      const compassRival = gameLayer?.querySelector('[data-ref="compass-rival"]');
      const compassPod = gameLayer?.querySelector('[data-ref="compass-pod"]');
      expect(compassRival?.classList.contains("cs-hidden")).toBe(true);
      expect(compassPod?.classList.contains("cs-hidden")).toBe(false);

      const powerWrap = gameLayer?.querySelector('[data-ref="power-bar-wrap"]');
      const powerTrack = gameLayer?.querySelector('[data-ref="power-bar-track"]');
      const lastTick = gameLayer?.querySelector('[data-ref="power-last-tick"]');
      const bracketChip = gameLayer?.querySelector('[data-ref="power-bracket-chip"]');
      const windArrow = gameLayer?.querySelector('[data-ref="power-wind-arrow"]');
      const windText = gameLayer?.querySelector('[data-ref="power-wind-text"]');
      const powerPctEl = gameLayer?.querySelector('[data-ref="power-bar-pct"]');
      const powerLabelEl = gameLayer?.querySelector('[data-ref="power-bar-label"]');
      const arcModeBtn = gameLayer?.querySelector('[data-ref="arc-mode-btn"]');

      // Removed Gold Notch & scroll-chip elements must NOT exist
      expect(gameLayer?.querySelector('[data-ref="power-target-notch"]')).toBeNull();
      expect(gameLayer?.querySelector('[data-ref="power-sweet-band"]')).toBeNull();
      expect(gameLayer?.querySelector('[data-ref="power-dec"]')).toBeNull();
      expect(gameLayer?.querySelector('[data-ref="power-inc"]')).toBeNull();

      // Accessible progressbar & arc toggle aria-pressed semantics
      expect(powerTrack?.getAttribute("role")).toBe("progressbar");
      expect(powerTrack?.getAttribute("aria-label")).toBe("Shot launch power");
      expect(powerTrack?.getAttribute("aria-valuemin")).toBe("15");
      expect(powerTrack?.getAttribute("aria-valuemax")).toBe("100");
      expect(powerTrack?.getAttribute("aria-valuenow")).toBe("71");
      expect(arcModeBtn?.textContent).toBe("HIGH LOB · C");
      expect(arcModeBtn?.getAttribute("aria-pressed")).toBe("true");

      expect(powerWrap?.classList.contains("cs-power-lmb-charging")).toBe(true);
      expect(lastTick?.classList.contains("cs-hidden")).toBe(false);
      expect(lastTick?.style.left).toBe("64.0%");
      expect(bracketChip?.classList.contains("cs-hidden")).toBe(false);
      expect(bracketChip?.textContent).toBe("LAST 64% · 3m SHORT");
      expect(windArrow?.style.transform).toBe("rotate(90deg)");
      expect(windText?.textContent).toBe("2.1 m/s · RIGHT");
      expect(powerLabelEl?.textContent).toContain("RELEASE TO FIRE");
      expect(powerPctEl?.textContent).toContain("~24m · 71%");
      expect(powerPctEl?.textContent).not.toContain("LOCK");

      // Water splash warning while charging shows plain-English water alert
      hud.updateGameHud({
        matchState: freshState,
        localPlayerId: "p1",
        cameraMode: "tabletop",
        selectedGadget: "gale_mortar",
        charging: true,
        lmbCharging: true,
        chargePower: 0.85,
        aimDistanceMeters: 36,
        aimLandsInWater: true,
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        essenceBreakdown: null,
      });
      expect(powerWrap?.classList.contains("cs-power-water")).toBe(true);
      expect(powerLabelEl?.textContent).toContain("WATER SPLASH!");

      // GPS-locked Seeker Firefly shows "· HOMING LOCK" and "NO WIND" pill
      hud.updateGameHud({
        matchState: freshState,
        localPlayerId: "p1",
        cameraMode: "tabletop",
        selectedGadget: "seeker_firefly",
        charging: false,
        lmbCharging: false,
        inSweetSpot: false,
        aimPower: 0.58,
        chargePower: 0.58,
        aimDistanceMeters: 30,
        aimTargetLocked: true,
        seekerHomingLocked: true,
        lastShotPower: null,
        lastShotBracketHint: null,
        windDriftZone: {
          driftVec: { x: 0, y: 0, z: 0 },
          driftMeters: 0,
          uncertaintyRadius: 0,
          lateralMeters: 0,
          rangeMeters: 0,
          relativeWindAngleRad: Math.PI / 2,
        },
        muted: false,
        musicMuted: false,
        dronePingActive: true,
        essenceBreakdown: null,
      });
      expect(powerWrap?.classList.contains("cs-power-locked")).toBe(true);
      expect(powerPctEl?.textContent).toContain("· HOMING LOCK");
      expect(windText?.textContent).toBe("NO WIND");
      expect(lastTick?.classList.contains("cs-hidden")).toBe(true);
      expect(bracketChip?.classList.contains("cs-hidden")).toBe(true);

      // Automatic SHOT CAM shows sleek top SHOT CAM badge, hides floating tags, and smoothly tucks bottom HUD dock
      const shotCamBadge = gameLayer?.querySelector(".cs-shotcam-badge");
      const bottomLeft = gameLayer?.querySelector(".cs-bottom-left");
      const bottomCenter = gameLayer?.querySelector(".cs-bottom-center");
      const droneOverlay = dom.root.children.find((c) => c.classList.contains("cs-drone-overlay"));
      const droneBadge = droneOverlay?.querySelector('[data-ref="drone-badge"]');

      expect(shotCamBadge?.classList.contains("cs-hidden")).toBe(true);
      expect(droneOverlay?.classList.contains("cs-hidden")).toBe(false);
      expect(droneBadge?.classList.contains("cs-hidden")).toBe(true);

      hud.updateGameHud({
        matchState: { ...freshState, phase: "RESOLVING" },
        localPlayerId: "p1",
        cameraMode: "shot_cam",
        selectedGadget: "gale_mortar",
        charging: false,
        chargePower: 0.58,
        canFire: false,
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        essenceBreakdown: null,
      });
      expect(shotCamBadge?.classList.contains("cs-hidden")).toBe(false);
      expect(bottomLeft?.classList.contains("cs-shotcam-tucked")).toBe(true);
      expect(bottomCenter?.classList.contains("cs-shotcam-tucked")).toBe(true);
      expect(droneOverlay?.classList.contains("cs-hidden")).toBe(true);

      // KO spectator_drone shows compact SPECTATOR badge and hides holdFireBtnEl
      const holdFireBtn = gameLayer?.querySelector('[data-ref="hold-fire"]');
      const holdFireLabel = gameLayer?.querySelector('[data-ref="hold-fire-label"]');
      hud.updateGameHud({
        matchState: freshState,
        localPlayerId: "p1",
        cameraMode: "spectator_drone",
        selectedGadget: "gale_mortar",
        charging: false,
        chargePower: 0.58,
        canFire: true,
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        essenceBreakdown: null,
      });
      expect(holdFireBtn?.classList.contains("cs-hidden")).toBe(true);
      expect(droneBadge?.classList.contains("cs-hidden")).toBe(false);
      expect(droneBadge?.textContent).toContain("SPECTATOR");

      hud.updateGameHud({
        matchState: freshState,
        localPlayerId: "p1",
        cameraMode: "tabletop",
        selectedGadget: "seeker_firefly",
        charging: false,
        chargePower: 0.58,
        canFire: true,
        muted: false,
        musicMuted: false,
        dronePingActive: true,
        seekerHomingLocked: true,
        essenceBreakdown: null,
      });
      expect(holdFireBtn?.classList.contains("cs-hidden")).toBe(false);
      expect(holdFireLabel?.textContent).toBe("LAUNCH MISSILE");

      // pulseFireButtonHint applies subtle attention pulse class cleanly
      hud.pulseFireButtonHint();
      expect(holdFireBtn?.classList.contains("cs-fire-hint-pulse")).toBe(true);

      // pointercancel on holdFireBtnEl cancels charge cleanly via onUiFireCancel and NEVER fires via onReleaseFireCharge
      holdFireBtn?.dispatch("pointerdown", {
        button: 0,
        pointerId: 1,
        stopPropagation: () => undefined,
        preventDefault: () => undefined,
      } as unknown as Event);
      expect(startChargeCalls).toBe(1);
      holdFireBtn?.dispatch("pointercancel", {
        button: 0,
        pointerId: 1,
        stopPropagation: () => undefined,
      } as unknown as Event);
      expect(cancelChargeCalls).toBe(1);
      expect(releaseChargeCalls).toBe(0);

      // Dragging pointer > 56px outside holdFireBtnEl on pointerup cancels cleanly instead of firing
      if (holdFireBtn) {
        (holdFireBtn as unknown as { getBoundingClientRect: () => { left: number; right: number; top: number; bottom: number; width: number; height: number } }).getBoundingClientRect = () => ({
          left: 500,
          right: 660,
          top: 600,
          bottom: 666,
          width: 160,
          height: 66,
        });
        holdFireBtn.dispatch("pointerdown", {
          button: 0,
          pointerId: 2,
          clientX: 580,
          clientY: 630,
          stopPropagation: () => undefined,
          preventDefault: () => undefined,
        } as unknown as Event);
        holdFireBtn.dispatch("pointerup", {
          button: 0,
          pointerId: 2,
          clientX: 580,
          clientY: 520, // 80px above button rect (> 56px)
          stopPropagation: () => undefined,
        } as unknown as Event);
        expect(cancelChargeCalls).toBe(2);
        expect(releaseChargeCalls).toBe(0);
      }

      hud.dispose();
    } finally {
      dom.restore();
    }

    // 3. Modular client/src/styles/*.css & client/index.html CSS cleanup checks
    const cssBundle = [
      "client/index.html",
      "client/src/styles/base.css",
      "client/src/styles/lobby.css",
      "client/src/styles/hud.css",
      "client/src/styles/modals.css",
      "client/src/styles/responsive.css",
    ]
      .map((rel) => readFileSync(resolve(process.cwd(), rel), "utf8"))
      .join("\n");
    expect(cssBundle).not.toMatch(/^\s*\.cs-dot\s*\{/m);
    expect(cssBundle).not.toContain(".cs-scoreboard td .cs-dot");
    expect(
      (cssBundle.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)/g) ?? [])
        .length,
    ).toBe(1);
    expect((cssBundle.match(/^\s*\.cs-visor-reticle\s*\{/gm) ?? []).length).toBe(0);
    expect((cssBundle.match(/^\s*\.cs-cam-switcher\s*\{/gm) ?? []).length).toBe(0);
    expect((cssBundle.match(/^\s*\.cs-center-charge\s*\{/gm) ?? []).length).toBe(0);
    expect((cssBundle.match(/^\s*\.cs-drone-bracket\s*\{/gm) ?? []).length).toBe(0);
    expect((cssBundle.match(/^\s*\.cs-shotcam-badge\s*\{/gm) ?? []).length).toBe(1);
    expect((cssBundle.match(/^\s*\.cs-draft-footer\s*\{/gm) ?? []).length).toBe(1);
    expect((cssBundle.match(/^\s*\.cs-scoreboard th\s*\{/gm) ?? []).length).toBe(1);
    expect((cssBundle.match(/^\s*\.cs-loadout-toggle\s*\{/gm) ?? []).length).toBe(1);
  });

  it("gates online Launch Match on all connected humans being Ready, shows server mismatch alerts, auto-closes Armory on round start, and guards legacy mutations", () => {
    const dom = installMockDocument();
    const prevWin = (globalThis as Record<string, unknown>).window;
    const appEl = new MockElement("div");
    (globalThis.document as unknown as { getElementById?: (id: string) => unknown }).getElementById =
      (id: string) => (id === "app" ? appEl : null);
    (globalThis as Record<string, unknown>).window = {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      innerWidth: 1280,
      innerHeight: 720,
    };

    try {
      const armoryChanges: boolean[] = [];
      const hud = new HudController(dom.root as unknown as HTMLElement, {
        onNameChange: () => undefined,
        onColorChange: () => undefined,
        onSelectSpecies: () => undefined,
        onUnlockSpecies: () => undefined,
        onThemeChange: () => undefined,
        onGameModeChange: () => undefined,
        onBotCountChange: () => undefined,
        onPlaySandbox: () => undefined,
        onCreateRoom: () => undefined,
        onJoinRoom: () => undefined,
        onStartOnlineMatch: () => undefined,
        onLeaveRoom: () => undefined,
        onCopyInviteLink: () => undefined,
        onCameraModeChange: () => undefined,
        onSelectGadget: () => undefined,
        onPickMutation: () => undefined,
        onRerollDraft: () => undefined,
        onToggleMute: () => undefined,
        onPlayAgain: () => undefined,
        onBackToLobby: () => undefined,
        onArmoryOpenChange: (open) => armoryChanges.push(open),
      });

      const baseProfile = {
        displayName: "Host",
        essence: 0,
        unlockedSpecies: ["mole", "badger"] as ("mole" | "badger")[],
        unlockedBonusGadgets: [],
        unlockedCosmetics: [],
        selectedSpecies: "mole" as const,
        selectedColor: "#f97316",
        matchesPlayed: 0,
        wins: 0,
        totalKos: 0,
        totalPodsCollected: 0,
        totalDamageDealt: 0,
        perfectLaunches: 0,
        ringOutKos: 0,
        longShotHits: 0,
        barrelChainHits: 0,
        xp: 0,
        unlockedAchievements: [],
        dailyChallenge: {
          dateKey: "2026-12-12",
          challengeId: "kos_3" as const,
          progress: 0,
          claimed: false,
        },
      };
      const baseSelection = {
        theme: "emerald_spire" as const,
        gameMode: "ffa" as const,
        mapScale: "auto" as const,
        maxRounds: 5 as const,
        botCount: 0,
        botDifficulty: "tactical" as const,
        isPublic: false,
        bonusGadget: null,
        startingLoadout: ["gale_mortar", "quake_club"] as ("gale_mortar" | "quake_club")[],
        joinCodeInput: "",
      };

      // 1. Mismatch banner renders inside active online room & Launch Match stays disabled until all humans (including host) are Ready
      hud.setWarmupStatus(
        "mismatch",
        "Server outdated (legacy) — redeploy multiplayer server",
      );
      hud.showLobby(baseProfile, baseSelection, {
        mode: "online",
        roomCode: "WXYZ",
        playerId: "p1",
        hostId: "p1",
        gameMode: "ffa",
        theme: "emerald_spire",
        mapScale: "auto",
        maxRounds: 5,
        botCount: 0,
        botDifficulty: "tactical",
        isPublic: false,
        connected: true,
        error: null,
        bonusGadget: null,
        players: [
          {
            id: "p1",
            name: "Host",
            species: "mole",
            team: 0,
            color: "#f97316",
            isBot: false,
            connected: true,
            ready: false,
          },
          {
            id: "p2",
            name: "Guest",
            species: "badger",
            team: 1,
            color: "#38bdf8",
            isBot: false,
            connected: true,
            ready: true,
          },
        ],
      });

      const lobbyLayer = dom.root.children[0];
      expect(lobbyLayer).toBeDefined();
      if (!lobbyLayer) return;
      expect(lobbyLayer.innerHTML).toContain('data-state="mismatch"');
      expect(lobbyLayer.innerHTML).toContain("Waiting on Ready (1/2)");
      expect(lobbyLayer.innerHTML).toContain("Waiting on: You");
      expect(lobbyLayer.innerHTML).toMatch(
        /data-action="start-online"[^>]*disabled/,
      );

      // Once host is also Ready, Launch Match unlocks!
      hud.showLobby(baseProfile, baseSelection, {
        mode: "online",
        roomCode: "WXYZ",
        playerId: "p1",
        hostId: "p1",
        gameMode: "ffa",
        theme: "emerald_spire",
        mapScale: "auto",
        maxRounds: 5,
        botCount: 0,
        botDifficulty: "tactical",
        isPublic: false,
        connected: true,
        error: null,
        bonusGadget: null,
        players: [
          {
            id: "p1",
            name: "Host",
            species: "mole",
            team: 0,
            color: "#f97316",
            isBot: false,
            connected: true,
            ready: true,
          },
          {
            id: "p2",
            name: "Guest",
            species: "badger",
            team: 1,
            color: "#38bdf8",
            isBot: false,
            connected: true,
            ready: true,
          },
        ],
      });
      expect(lobbyLayer.innerHTML).toContain("Launch Match (2)");
      expect(lobbyLayer.innerHTML).not.toMatch(
        /data-action="start-online"[^>]*disabled/,
      );

      // 2. ROUND_DRAFT with an unknown legacy mutation ID must NOT throw, and opening Armory clears armoryModal.inert
      const c1 = makeCritter({ id: "p1", name: "Host", coins: 80 });
      const c2 = makeCritter({ id: "p2", name: "Guest", coins: 80 });
      const draftState: MatchState = {
        matchId: "m-ready-armory-test",
        roomCode: "WXYZ",
        seed: 777,
        theme: "emerald_spire",
        mode: "ffa",
        mapScale: "duel",
        phase: "ROUND_DRAFT",
        round: 1,
        maxRounds: 5,
        turnNumber: 4,
        activeCritterId: null,
        activePlayerId: null,
        phaseTimerMs: 18000,
        phaseTimeRemainingSec: 18,
        waterLevel: 1.5,
        floodTargetWaterLevel: null,
        matchEndReason: null,
        wind: { x: 1.0, y: 0, z: 0 },
        critters: [c1, c2],
        evoPods: [],
        hazards: [],
        pendingDrafts: [
          {
            playerId: "p1",
            options: ["bramble_shell" as unknown as "rocket_pack"],
            cards: [
              {
                mutationId: "bramble_shell" as unknown as "rocket_pack",
                slot: "back",
              },
            ],
            requiresSlotSwap: false,
            rerollsRemaining: 0,
          },
        ],
        carveLog: [],
        scores: { p1: 2, p2: 0 },
        teamScores: { A: 0, B: 0 },
        winnerId: null,
        winnerTeam: null,
        roundWinners: ["p1"],
      };

      const baseFrame = {
        matchState: draftState,
        localPlayerId: "p1",
        cameraMode: "tabletop" as const,
        selectedGadget: "gale_mortar" as const,
        charging: false,
        chargePower: 0,
        inSweetSpot: false,
        muted: false,
        armoryOpen: false,
        dronePingActive: false,
        essenceBreakdown: null,
        showQuickStartHint: false,
        compass: { rival: null, evoPod: null },
      };

      expect(() => hud.updateGameHud(baseFrame)).not.toThrow();

      // Open Armory over Draft modal -> armoryModal must be visible and NOT inert
      hud.setArmoryOpen(true);
      const hudAny = hud as unknown as {
        draftModal: MockElement;
        armoryModal: MockElement;
        gameLayer: MockElement;
      };
      expect(hud.isArmoryOpen()).toBe(true);
      expect(hudAny.armoryModal.classList.contains("cs-hidden")).toBe(false);
      expect(hudAny.armoryModal.getAttribute("inert")).toBeNull();
      expect(hudAny.draftModal.getAttribute("inert")).toBe("");

      // 3. Transition ROUND_DRAFT -> Round 2 ACTIVE auto-closes Armory (even if stale frame.armoryOpen is true!) and clears inert on #app & gameLayer
      const round2State: MatchState = {
        ...draftState,
        phase: "ACTIVE",
        round: 2,
        activePlayerId: "p1",
        activeCritterId: "p1",
        pendingDrafts: [],
      };
      hud.updateGameHud({
        ...baseFrame,
        matchState: round2State,
        armoryOpen: true,
      });
      expect(hud.isArmoryOpen()).toBe(false);
      expect(hudAny.armoryModal.classList.contains("cs-hidden")).toBe(true);
      expect(hudAny.draftModal.classList.contains("cs-hidden")).toBe(true);
      expect(appEl.getAttribute("inert")).toBeNull();
      expect(hudAny.gameLayer.getAttribute("inert")).toBeNull();
      expect(armoryChanges[armoryChanges.length - 1]).toBe(false);

      // 4. Hiding draftModal during shotPlaybackActive clears inert & re-displays draftModal cleanly once playback ends
      hud.updateGameHud({ ...baseFrame, matchState: draftState, armoryOpen: false });
      expect(hudAny.draftModal.classList.contains("cs-hidden")).toBe(false);
      expect(hudAny.gameLayer.getAttribute("inert")).toBe("");

      hud.updateGameHud({
        ...baseFrame,
        matchState: draftState,
        armoryOpen: false,
        shotPlaybackActive: true,
      });
      expect(hudAny.draftModal.classList.contains("cs-hidden")).toBe(true);
      expect(hudAny.gameLayer.getAttribute("inert")).toBeNull();

      hud.updateGameHud({
        ...baseFrame,
        matchState: draftState,
        armoryOpen: false,
        shotPlaybackActive: false,
      });
      expect(hudAny.draftModal.classList.contains("cs-hidden")).toBe(false);

      // 5. Legacy server mode (supportsReadyCheck: false) hides Ready Up / WAIT / kick / transfer and unlocks Launch Match (2) for host
      hud.setWarmupStatus(
        "mismatch",
        "Server outdated (legacy) — redeploy multiplayer server",
      );
      hud.showLobby(baseProfile, baseSelection, {
        mode: "online",
        roomCode: "SKTR",
        playerId: "p1",
        hostId: "p1",
        gameMode: "ffa",
        theme: "emerald_spire",
        mapScale: "auto",
        maxRounds: 5,
        botCount: 0,
        botDifficulty: "tactical",
        isPublic: false,
        supportsReadyCheck: false,
        connected: true,
        error: null,
        bonusGadget: null,
        players: [
          {
            id: "p1",
            name: "ModCode",
            species: "glider_squirrel",
            team: 0,
            color: "#f97316",
            isBot: false,
            connected: true,
            ready: false,
          },
          {
            id: "p2",
            name: "Billybob",
            species: "armadillo",
            team: 1,
            color: "#38bdf8",
            isBot: false,
            connected: true,
            ready: false,
          },
        ],
      });
      expect(lobbyLayer.innerHTML).toContain('data-state="mismatch"');
      expect(lobbyLayer.innerHTML).toContain("Launch Match (2)");
      expect(lobbyLayer.innerHTML).not.toMatch(
        /data-action="start-online"[^>]*disabled/,
      );
      expect(lobbyLayer.innerHTML).not.toContain('data-action="toggle-ready"');
      expect(lobbyLayer.innerHTML).not.toContain(">WAIT<");
      expect(lobbyLayer.innerHTML).not.toContain("data-kick-player");
      expect(lobbyLayer.innerHTML).not.toContain("data-transfer-host");
      expect(lobbyLayer.innerHTML).not.toContain('data-action="toggle-visibility"');
      expect(lobbyLayer.innerHTML).toMatch(/data-max-rounds="3"[^>]*disabled/);
      expect(lobbyLayer.innerHTML).toMatch(/data-max-rounds="10"[^>]*disabled/);
      expect(lobbyLayer.innerHTML).toContain(
        "Legacy server — redeploy for KO-only rounds, flat 150 HP &amp; Ready Up (host can launch directly; Play vs Bots uses latest rules).",
      );

      // Non-host in legacy room sees legacy wait note without Ready Up button
      hud.showLobby(baseProfile, baseSelection, {
        mode: "online",
        roomCode: "SKTR",
        playerId: "p2",
        hostId: "p1",
        gameMode: "ffa",
        theme: "emerald_spire",
        mapScale: "auto",
        maxRounds: 5,
        botCount: 0,
        botDifficulty: "tactical",
        isPublic: false,
        supportsReadyCheck: false,
        connected: true,
        error: null,
        bonusGadget: null,
        players: [
          {
            id: "p1",
            name: "ModCode",
            species: "glider_squirrel",
            team: 0,
            color: "#f97316",
            isBot: false,
            connected: true,
            ready: false,
          },
          {
            id: "p2",
            name: "Billybob",
            species: "armadillo",
            team: 1,
            color: "#38bdf8",
            isBot: false,
            connected: true,
            ready: false,
          },
        ],
      });
      expect(lobbyLayer.innerHTML).not.toContain('data-action="toggle-ready"');
      expect(lobbyLayer.innerHTML).toContain(
        "Legacy server — redeploy for KO-only rounds &amp; flat 150 HP (waiting for host to launch...).",
      );

      // Top telemetry pill on Cycle 9+ stays OVERDRIVE! (never RISING TIDE)
      hud.updateGameHud({
        matchState: {
          ...round2State,
          turnNumber: 17, // Cycle 9 in a 2p match
          overdriveGrantedRound: round2State.round,
        },
        localPlayerId: "p1",
        selectedGadget: "gale_mortar",
        cameraMode: "tabletop",
        aimPower: 0.5,
        isCharging: false,
        muted: false,
      });
      expect(hudAny.topRoundCycleEl.textContent).toBe("OVERDRIVE!");
      expect(hudAny.topRoundCycleEl.classList.contains("cs-rt-urgent")).toBe(false);

      // 6. Active match HUD with retired legacy gadget, mutation, and apex IDs must render without throwing
      const legacyCritter = makeCritter({
        id: "p1",
        name: "ModCode",
        loadout: [
          "gale_mortar",
          "prism_wall" as unknown as StandardGadgetId,
        ],
        equipped: {
          back: "bramble_shell" as unknown as "rocket_pack",
        },
        apex: "bastion_tank" as unknown as "blitz_raider",
      });
      const legacyActiveState: MatchState = {
        ...round2State,
        critters: [legacyCritter, c2],
      };
      expect(() =>
        hud.updateGameHud({
          ...baseFrame,
          matchState: legacyActiveState,
          armoryOpen: false,
        }),
      ).not.toThrow();

      hud.dispose();
    } finally {
      (globalThis as Record<string, unknown>).window = prevWin;
      dom.restore();
    }
  });
});
