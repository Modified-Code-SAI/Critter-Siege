import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { CritterState, MatchState } from "@critter/shared";
import { DEFAULT_KEYBINDS } from "../src/profile/settingsStore.js";
import type { PlayerProfile } from "../src/profile/progression.js";
import {
  HudController,
  type HudCallbacks,
  type LobbySelectionState,
} from "../src/ui/hud.js";
import { getEmoteUiIcon, getUiIcon, UI_ICON_NAMES } from "../src/ui/icons.js";
import { TouchControls } from "../src/ui/touchControls.js";

class MockClassList {
  private readonly set = new Set<string>();
  public add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
  }
  public remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }
  public toggle(token: string, force?: boolean): boolean {
    if (force === true) {
      this.set.add(token);
      return true;
    }
    if (force === false) {
      this.set.delete(token);
      return false;
    }
    if (this.set.has(token)) {
      this.set.delete(token);
      return false;
    }
    this.set.add(token);
    return true;
  }
  public contains(token: string): boolean {
    return this.set.has(token);
  }
  public toString(): string {
    return Array.from(this.set).join(" ");
  }
  public setFromString(value: string): void {
    this.set.clear();
    for (const part of value.split(/\s+/)) {
      if (part) this.set.add(part);
    }
  }
}

class MockElement {
  public readonly tagName: string;
  public readonly classList = new MockClassList();
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> & {
    setProperty: (k: string, v: string) => void;
    removeProperty: (k: string) => void;
  };
  public readonly children: MockElement[] = [];
  public parentElement: MockElement | null = null;
  public id = "";
  public title = "";
  public value = "";
  public src = "";
  public alt = "";
  public disabled = false;
  public inert = false;
  public isConnected = true;
  public ownerDocument: unknown = null;
  private attrs = new Map<string, string>();
  private _innerHTML = "";
  private _textContent = "";
  private listeners = new Map<string, Set<(ev: Event) => void>>();

  public constructor(tagName: string, ownerDoc: unknown = null) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDoc;
    const styleObj: Record<string, string> = {};
    this.style = Object.assign(styleObj, {
      setProperty: (k: string, v: string) => {
        styleObj[k] = v;
      },
      removeProperty: (k: string) => {
        Reflect.deleteProperty(styleObj, k);
      },
    });
  }

  public get className(): string {
    return this.classList.toString();
  }
  public set className(val: string) {
    this.classList.setFromString(val);
  }
  public get textContent(): string {
    return this._textContent;
  }
  public set textContent(val: string) {
    this._textContent = val;
  }
  public get innerHTML(): string {
    return this._innerHTML;
  }
  public set innerHTML(html: string) {
    this._innerHTML = html;
    this.children.length = 0;
    const tagRe =
      /<(div|span|button|input|img|aside|section|header|footer|h1|h2|h3|p|table|thead|tbody|tr|th|td|kbd|svg|circle|line|strong)\b([^>]*)>/gi;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(html)) !== null) {
      const tag = m[1] ?? "div";
      const attrStr = m[2] ?? "";
      const child = new MockElement(tag, this.ownerDocument);
      const attrRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
      let a: RegExpExecArray | null;
      while ((a = attrRe.exec(attrStr)) !== null) {
        const k = a[1] ?? "";
        const v = a[2] ?? "";
        if (k === "class") {
          child.className = v;
        } else if (k === "id") {
          child.id = v;
        } else if (k === "value") {
          child.value = v;
        } else if (k === "title") {
          child.title = v;
        } else if (k.startsWith("data-")) {
          const camel = k
            .slice(5)
            .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
          child.dataset[camel] = v;
          child.attrs.set(k, v);
        } else {
          child.attrs.set(k, v);
        }
      }
      child.parentElement = this;
      this.children.push(child);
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
  public contains(node: unknown): boolean {
    if (node === this) return true;
    for (const c of this.children) {
      if (c.contains(node)) return true;
    }
    return false;
  }
  public setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
    if (k.startsWith("data-")) {
      const camel = k
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = v;
    }
  }
  public getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  public blur(): void {
    // no-op
  }
  public focus(): void {
    // no-op
  }
  public getBoundingClientRect(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  public addEventListener(type: string, fn: (ev: Event) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  public removeEventListener(type: string, fn: (ev: Event) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  public dispatch(type: string, ev: Partial<Event> = {}): void {
    const event = {
      type,
      target: this,
      currentTarget: this,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
      ...ev,
    } as unknown as Event;
    for (const fn of this.listeners.get(type) ?? []) {
      fn(event);
    }
  }
  public matchesSelector(sel: string): boolean {
    if (sel.startsWith(".")) {
      return this.classList.contains(sel.slice(1));
    }
    const attrMatch = /^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(sel);
    if (attrMatch) {
      const key = attrMatch[1] ?? "";
      const expected = attrMatch[2];
      const val = this.attrs.get(key);
      return expected !== undefined ? val === expected : val !== undefined;
    }
    return false;
  }
  public closest(sel: string): MockElement | null {
    if (this.matchesSelector(sel)) return this;
    let cur: MockElement | null = this.parentElement;
    while (cur) {
      if (cur.matchesSelector(sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  public querySelector(sel: string): MockElement | null {
    for (const c of this.children) {
      if (c.matchesSelector(sel)) return c;
      const nested = c.querySelector(sel);
      if (nested) return nested;
    }
    return null;
  }
  public querySelectorAll(sel: string): MockElement[] {
    const out: MockElement[] = [];
    for (const c of this.children) {
      if (c.matchesSelector(sel)) out.push(c);
      out.push(...c.querySelectorAll(sel));
    }
    return out;
  }
}

function installMockDom(): {
  root: MockElement;
  restore: () => void;
} {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const appEl = new MockElement("div");
  appEl.id = "app";
  const mockDoc = {
    activeElement: null as unknown,
    documentElement: new MockElement("html"),
    createElement: (tag: string) => new MockElement(tag, mockDoc),
    getElementById: (id: string) => (id === "app" ? appEl : null),
    querySelector: () => null,
  };
  const mockWin = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
  };
  (mockDoc as Record<string, unknown>).defaultView = mockWin;
  (globalThis as Record<string, unknown>).document = mockDoc;
  (globalThis as Record<string, unknown>).window = mockWin;
  const root = new MockElement("div", mockDoc);
  return {
    root,
    restore: () => {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
    },
  };
}

function makeHudCallbacks(): HudCallbacks {
  return {
    onNameChange: () => undefined,
    onColorChange: () => undefined,
    onSelectSpecies: () => undefined,
    onUnlockSpecies: () => undefined,
    onSelectBonusGadget: () => undefined,
    onUnlockBonusGadget: () => undefined,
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
    onPickMutation: () => undefined,
    onRerollDraft: () => undefined,
    onToggleMute: () => undefined,
    onPlayAgain: () => undefined,
    onBackToLobby: () => undefined,
  };
}

function makeCritter(overrides: Partial<CritterState> = {}): CritterState {
  return {
    id: "p1",
    name: "Hero",
    species: "mole",
    team: null,
    isBot: false,
    color: "#38bdf8",
    alive: true,
    hp: 140,
    maxHp: 140,
    position: { x: 20, y: 8, z: 20 },
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0.25,
    evoCharge: 40,
    pendingEvoDraft: false,
    equipped: { back: null, legs: null, offense: null, crest: null },
    apex: null,
    loadout: ["gale_mortar", "quake_club", "seeker_firefly"],
    overdriveGadget: null,
    gadgetCharges: {
      gale_mortar: null,
      quake_club: 3,
      vine_grapple: 0,
      spore_burst: 0,
      burrow_bore: 0,
      seeker_firefly: 2,
      gravity_mine: 0,
      shock_magnet: 0,
      tactical_nuke: 0,
      mend_brew: 0,
      napalm_bomb: 0,
      thunder_barrage: 0,
      meteor_swarm: 0,
      singularity_rift: 0,
      acorn_nuke: 0,
    },
    coins: 50,
    moveStamina: 100,
    speciesSkillId: "seismic_tunnel",
    speciesSkillCharges: 1,
    mendBrewPurchasedThisRound: 0,
    grappleUsedThisTurn: false,
    retreatBurrowUsedThisTurn: false,
    skyBomberDropUsedThisTurn: false,
    droneNudgeUsedThisTurn: false,
    score: 120,
    kills: 2,
    damageDealt: 185,
    podsCollected: 1,
    ...overrides,
  };
}

function makeMatchState(overrides: Partial<MatchState> = {}): MatchState {
  return {
    matchId: "m-ui-1",
    roomCode: "TEST",
    mode: "ffa",
    theme: "emerald_spire",
    mapScale: "duel",
    seed: 101,
    round: 1,
    maxRounds: 5,
    turnNumber: 1,
    phase: "ACTIVE",
    phaseTimeRemainingSec: 30,
    activePlayerId: "p1",
    activeCritterId: "p1",
    turnOrder: ["p1", "p2"],
    wind: { x: 3.5, y: 0, z: 0 },
    waterLevel: 1.8,
    carveLog: [],
    critters: [
      makeCritter({ id: "p1", name: "Digby", kills: 2, score: 220, damageDealt: 210 }),
      makeCritter({ id: "p2", name: "Bramble", color: "#fb7185", kills: 1, score: 110, damageDealt: 120 }),
    ],
    evoPods: [],
    hazards: [],
    pendingDrafts: [],
    winnerId: null,
    winnerTeam: null,
    ...overrides,
  };
}

function makeProfile(): PlayerProfile {
  return {
    displayName: "Captain",
    selectedSpecies: "mole",
    selectedColor: "#f97316",
    essence: 240,
    unlockedSpecies: ["mole", "norway_rat", "badger", "glider_squirrel"],
    unlockedCosmetics: [],
    unlockedBonusGadgets: [],
    matchesPlayed: 4,
    wins: 2,
  };
}

function makeSelection(): LobbySelectionState {
  return {
    theme: "emerald_spire",
    gameMode: "ffa",
    mapScale: "auto",
    maxRounds: 5,
    botCount: 3,
    botDifficulty: "tactical",
    bonusGadget: null,
    startingLoadout: ["gale_mortar", "quake_club", "vine_grapple"],
    joinCodeInput: "",
    tutorialEnabled: true,
  };
}

describe("AAA UI/UX, HUD Ergonomics, Scale Isolation & Copy Polish", () => {
  it("isolates --cs-ui-scale zoom off #hud-root, layers drone-overlay below game-layer, fixes dead .cs-hotbar-slot, and updates README.md", () => {
    const baseCss = readFileSync(resolve(process.cwd(), "client/src/styles/base.css"), "utf8");
    const hudCss = readFileSync(resolve(process.cwd(), "client/src/styles/hud.css"), "utf8");
    const responsiveCss = readFileSync(resolve(process.cwd(), "client/src/styles/responsive.css"), "utf8");
    const readme = readFileSync(resolve(process.cwd(), "README.md"), "utf8");

    // #hud-root itself must NOT use CSS zoom; planFit & 16:9 safezone isolate scaling cleanly
    const hudRootRule = /#hud-root\s*\{[^}]*\}/.exec(baseCss)?.[0] ?? "";
    expect(hudRootRule).not.toContain("zoom:");
    expect(baseCss).not.toContain("zoom:");
    expect(baseCss).toContain("[data-aaa-hud-safezone]");
    expect(baseCss).toContain("--hud-fit");

    // Floating rival tags sit strictly behind HUD menus & help/emote overlays
    expect(hudCss).toMatch(/\.cs-drone-overlay\s*\{[\s\S]*?z-index:\s*6;/);
    expect(hudCss).toMatch(/\.cs-game-layer\s*\{[\s\S]*?z-index:\s*12;/);
    expect(hudCss).toMatch(/\.cs-help-card\s*\{[\s\S]*?z-index:\s*34;/);
    expect(hudCss).toMatch(/\.cs-emote-bar\s*\{[\s\S]*?z-index:\s*34;/);

    // Dead .cs-hotbar-slot removed and replaced by .cs-dock-slot
    expect(responsiveCss).not.toContain(".cs-hotbar-slot");
    expect(responsiveCss).toContain(".cs-dock-slot");

    // README.md accurately documents unified Tabletop View & current controls
    expect(readme).toContain("Tabletop View");
    expect(readme).toContain("Right-Drag");
    expect(readme).toContain("`H` Quick Emotes");
    expect(readme).not.toContain("four camera perspectives");
    expect(readme).not.toContain("Free Mouse-Look");
  });

  it("provides a distinct multi-tone emote icon separate from broadcast_mic while preserving UI_ICON_NAMES length", () => {
    expect(UI_ICON_NAMES).toHaveLength(24);
    const emoteSvg = getEmoteUiIcon(16);
    const micSvg = getUiIcon("broadcast_mic", 16);
    expect(emoteSvg).toContain("<svg ");
    expect(emoteSvg).toContain('width="16"');
    expect(emoteSvg).not.toBe(micSvg);
  });

  it("wires unified top-stack, mutually exclusive Help/Emote popovers, dynamic keybinds, camera-aligned wind, and clean Seeker charges", () => {
    const dom = installMockDom();
    try {
      const hud = new HudController(
        dom.root as unknown as HTMLElement,
        makeHudCallbacks(),
      );
      const gameLayer = dom.root.children.find((c) =>
        c.classList.contains("cs-game-layer"),
      );
      const topStack = gameLayer?.querySelector(".cs-top-stack");
      expect(topStack).not.toBeNull();
      expect(topStack?.querySelector(".cs-flood-alert")).not.toBeNull();
      expect(topStack?.querySelector(".cs-shotcam-badge")).not.toBeNull();
      expect(topStack?.querySelector(".cs-tutorial-banner")).not.toBeNull();
      expect(topStack?.querySelector(".cs-emote-callout")).not.toBeNull();

      // Emote toggle uses distinct speech-bubble SVG (not broadcast_mic) and [H] hotkey
      const emoteBtn = gameLayer?.querySelector('[data-ref="emote-toggle"]');
      expect(emoteBtn?.title).toContain("(H)");
      expect(emoteBtn?.innerHTML).not.toContain(getUiIcon("broadcast_mic", 16));

      // Mutual exclusion between Help Card and Emote Bar + standings obscuring
      const standings = gameLayer?.querySelector(".cs-standings-panel");
      hud.setHelpCardOpen(true);
      expect(hud.isHelpCardOpen()).toBe(true);
      expect(standings?.classList.contains("cs-standings-obscured")).toBe(true);
      hud.setEmoteBarOpen(true);
      expect(hud.isEmoteBarOpen()).toBe(true);
      expect(hud.isHelpCardOpen()).toBe(false);
      expect(standings?.classList.contains("cs-standings-obscured")).toBe(true);
      hud.setEmoteBarOpen(false);
      expect(standings?.classList.contains("cs-standings-obscured")).toBe(false);

      // Dynamic keybind hydration updates Quick Controls, Arc button, Armory button, and Pause footer
      hud.setKeybinds({
        ...DEFAULT_KEYBINDS,
        toggleArc: "KeyV",
        openArmory: "KeyI",
        pause: "KeyO",
      });
      const helpCard = gameLayer?.querySelector(".cs-help-card");
      expect(helpCard?.innerHTML).toContain("<kbd>V</kbd>");
      expect(helpCard?.innerHTML).toContain("<kbd>I</kbd>");
      expect(helpCard?.innerHTML).toContain("<kbd>H</kbd> Emotes");

      const state = makeMatchState({ turnNumber: 2 });
      hud.updateGameHud({
        matchState: state,
        localPlayerId: "p1",
        cameraMode: "tabletop",
        cameraYawRad: Math.PI / 2,
        selectedGadget: "gale_mortar",
        charging: true,
        lmbCharging: true,
        chargePower: 0.65,
        lastShotPower: 0.64,
        arcMode: "lob",
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        essenceBreakdown: null,
      });

      const arcBtn = gameLayer?.querySelector('[data-ref="arc-mode-btn"]');
      expect(arcBtn?.textContent).toBe("HIGH LOB · V");
      const armoryKbd = gameLayer?.querySelector('[data-ref="armory-kbd"]');
      expect(armoryKbd?.textContent).toBe("I");

      // Power bar proximity glow near lastShotPower & auto-retired idle look hint on Turn 2+
      const powerWrap = gameLayer?.querySelector('[data-ref="power-bar-wrap"]');
      expect(powerWrap?.classList.contains("cs-power-near-last")).toBe(true);
      const lookHint = gameLayer?.querySelector('[data-ref="look-hint"]');
      expect(lookHint?.classList.contains("cs-hidden")).toBe(true);

      // Camera-aligned wind arrow (wind +X = +90deg minus cameraYaw 90deg = 0deg) + gale tier
      const windWidget = gameLayer?.querySelector('[data-ref="wind-widget"]');
      const windArrow = gameLayer?.querySelector('[data-ref="wind-arrow"]');
      expect(windWidget?.dataset.strength).toBe("gale");
      expect(windArrow?.style.transform).toBe("rotate(0.0deg)");

      // In-match toast routes to bottom-right tray so it never overlaps Tutorial Banner
      hud.showToast("Direct hit!", "success");
      const toastEl = dom.root.children.find((c) =>
        c.classList.contains("cs-toast"),
      );
      expect(toastEl?.classList.contains("cs-toast-in-match")).toBe(true);

      // Seeker Firefly slot displays real charge count ("2"), never stale "PING"
      const hotbar = gameLayer?.querySelector('[data-ref="hotbar"]');
      expect(hotbar?.innerHTML).not.toContain(">PING<");
      expect(hotbar?.innerHTML).toContain("[I]");

      hud.dispose();
    } finally {
      dom.restore();
    }
  });

  it("separates overlapping floating rival tags, staggers simultaneous popups with crit tiers, and renders itemized Match Over Essence + Lobby Showcase", () => {
    const dom = installMockDom();
    try {
      const hud = new HudController(
        dom.root as unknown as HTMLElement,
        makeHudCallbacks(),
      );

      // 1. Beat 1 Title -> Beat 2 Staging starts with Match Rules collapsed for 1280x720 fit + Hero Showcase Card
      hud.showLobby(makeProfile(), makeSelection(), null);
      const lobbyLayer = dom.root.children.find((c) =>
        c.classList.contains("cs-lobby-layer"),
      );
      lobbyLayer?.querySelector('[data-mode-cta="skirmish"]')?.dispatch("click");
      expect(lobbyLayer?.innerHTML).toContain("cs-rules-summary-btn");
      expect(lobbyLayer?.innerHTML).toContain("cs-hero-stats");
      expect(lobbyLayer?.innerHTML).toContain("Excavator");
      const rulesBody = lobbyLayer?.querySelector(".cs-rules-body");
      expect(rulesBody?.classList.contains("cs-hidden")).toBe(true);

      // Clicking Rules toggle expands Match Rules cleanly
      const rulesBtn = lobbyLayer?.querySelector('[data-action="toggle-rules"]');
      rulesBtn?.dispatch("click");
      const expandedBody = lobbyLayer?.querySelector(".cs-rules-body");
      expect(expandedBody?.classList.contains("cs-hidden")).toBe(false);

      // 2. Two rival markers projecting to the exact same (x, y) get de-overlapped cleanly
      const state = makeMatchState();
      hud.updateGameHud({
        matchState: state,
        localPlayerId: "p1",
        cameraMode: "tabletop",
        selectedGadget: "gale_mortar",
        charging: false,
        chargePower: 0.5,
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        essenceBreakdown: null,
        droneMarkers: [
          {
            id: "p2",
            name: "Bramble",
            speciesName: "Badger",
            color: "#fb7185",
            hp: 120,
            team: null,
            isLocal: false,
            isActiveTurn: false,
            openingGuarded: false,
            screenX: 600,
            screenY: 320,
            offscreen: false,
            edgeAngleRad: 0,
            distanceMeters: 22,
          },
          {
            id: "p3",
            name: "Pip",
            speciesName: "Rat",
            color: "#38bdf8",
            hp: 95,
            team: null,
            isLocal: false,
            isActiveTurn: false,
            openingGuarded: false,
            screenX: 600,
            screenY: 320,
            offscreen: false,
            edgeAngleRad: 0,
            distanceMeters: 25,
          },
        ],
      });

      const droneOverlay = dom.root.children.find((c) =>
        c.classList.contains("cs-drone-overlay"),
      );
      const markers = droneOverlay?.querySelectorAll(".cs-drone-marker") ?? [];
      expect(markers).toHaveLength(2);
      expect(markers[0]?.style.transform).not.toBe(markers[1]?.style.transform);

      // 3. Anti-stack staggered popups & automatic crit/big tiers + showCombatCallout
      hud.spawnFloatingPopup("-82", 500, 300, "damage");
      hud.spawnFloatingPopup("+20 Coins", 500, 300, "event");
      const gameLayer = dom.root.children.find((c) =>
        c.classList.contains("cs-game-layer"),
      );
      const popupLayer = gameLayer?.querySelector(".cs-popup-layer");
      expect(popupLayer?.children).toHaveLength(2);
      expect(popupLayer?.children[0]?.classList.contains("cs-float-crit")).toBe(true);
      expect(popupLayer?.children[1]?.style.left).not.toBe(
        popupLayer?.children[0]?.style.left,
      );

      hud.showCombatCallout("DIRECT HIT!", "38m MORTAR SHOT", "crit");
      const callout = gameLayer?.querySelector(".cs-combat-callout");
      expect(callout?.classList.contains("cs-hidden")).toBe(false);
      expect(callout?.dataset.tone).toBe("crit");

      // 4. Match Over modal displays #1/#2 rank medals and itemized Essence breakdown chips
      hud.updateGameHud({
        matchState: makeMatchState({ phase: "MATCH_OVER", winnerId: "p1" }),
        localPlayerId: "p1",
        cameraMode: "tabletop",
        selectedGadget: "gale_mortar",
        charging: false,
        chargePower: 0.5,
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        essenceBreakdown: {
          finishedBonus: 20,
          koBonus: 30,
          kos: 2,
          podBonus: 10,
          pods: 1,
          winBonus: 30,
          totalEarned: 90,
          newBalance: 330,
        },
      });
      const modals = dom.root.children.filter((c) =>
        c.classList.contains("cs-modal-backdrop"),
      );
      const matchOver = modals[3];
      expect(matchOver?.innerHTML).toContain("#1");
      expect(matchOver?.innerHTML).toContain("Match +20");
      expect(matchOver?.innerHTML).toContain("KOs ×2 (+30)");
      expect(matchOver?.innerHTML).toContain("Evo Pods ×1 (+10)");
      expect(matchOver?.innerHTML).toContain("Victory +30");

      hud.dispose();
    } finally {
      dom.restore();
    }
  });

  it("supports drag-off-to-cancel gesture on TouchControls FIRE button", () => {
    const dom = installMockDom();
    try {
      const onStart = vi.fn();
      const onRelease = vi.fn();
      const onCancel = vi.fn();
      const touch = new TouchControls(dom.root as unknown as HTMLElement, {
        onAimDelta: () => undefined,
        onJump: () => undefined,
        onToggleArcMode: () => undefined,
        onToggleOverviewZoom: () => undefined,
        onFireChargeStart: onStart,
        onFireChargeRelease: onRelease,
        onFireChargeCancel: onCancel,
      });
      touch.setEnabledForGameplay(true, true, true);
      const fireBtn = dom.root.querySelector('[data-ref="touch-fire"]');
      expect(fireBtn).not.toBeNull();
      if (!fireBtn) return;
      fireBtn.getBoundingClientRect = () => ({
        left: 700,
        right: 780,
        top: 500,
        bottom: 560,
        width: 80,
        height: 60,
      });

      fireBtn.dispatch("pointerdown", {
        pointerId: 7,
        clientX: 740,
        clientY: 530,
      } as Partial<PointerEvent>);
      expect(onStart).toHaveBeenCalledTimes(1);

      // Drag 100px away from button -> enters visual CANCEL state
      fireBtn.dispatch("pointermove", {
        pointerId: 7,
        clientX: 580,
        clientY: 530,
      } as Partial<PointerEvent>);
      expect(fireBtn.classList.contains("cs-touch-cancelling")).toBe(true);
      expect(fireBtn.textContent).toBe("CANCEL");

      // Release outside -> cancels cleanly instead of firing
      fireBtn.dispatch("pointerup", {
        pointerId: 7,
        clientX: 580,
        clientY: 530,
      } as Partial<PointerEvent>);
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(onRelease).toHaveBeenCalledTimes(0);
      expect(fireBtn.textContent).toBe("FIRE");

      touch.dispose();
    } finally {
      dom.restore();
    }
  });

  it("renders Wave 2B online RTT ping pill, End Retreat action, Lobby Career Rank & spectator count, and Match Over Host Rematch + Rank-Up + Achievements", () => {
    const dom = installMockDom();
    try {
      const onRematchLobby = vi.fn();
      const onEndRetreat = vi.fn();
      const hud = new HudController(dom.root as unknown as HTMLElement, {
        ...makeHudCallbacks(),
        onRematchLobby,
        onEndRetreat,
      });

      // 1. Lobby Career Rank pill + Online Room spectatorCount chip
      hud.showLobby(
        { ...makeProfile(), xp: 400 },
        makeSelection(),
        {
          mode: "online",
          roomCode: "W2BZ",
          hostId: "p1",
          localPlayerId: "p1",
          gameMode: "ffa",
          theme: "emerald_spire",
          players: [],
          spectatorCount: 2,
        },
      );
      const lobbyLayer = dom.root.children.find((c) =>
        c.classList.contains("cs-lobby-layer"),
      );
      expect(lobbyLayer?.innerHTML).toContain("Lv.3");
      expect(lobbyLayer?.innerHTML).toContain("2 Watching");

      // 2. Live online RTT ping pill + End Retreat skip button
      hud.updateGameHud({
        matchState: makeMatchState({ phase: "RETREAT" }),
        localPlayerId: "p1",
        cameraMode: "tabletop",
        selectedGadget: "gale_mortar",
        charging: false,
        chargePower: 0.2,
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        essenceBreakdown: null,
        onlineRttMs: 42,
        canEndRetreat: true,
      });
      const gameLayer = dom.root.children.find((c) =>
        c.classList.contains("cs-game-layer"),
      );
      const rttPill = gameLayer?.querySelector('[data-ref="rtt-pill"]');
      expect(rttPill?.classList.contains("cs-hidden")).toBe(false);
      expect(rttPill?.textContent).toBe("42ms");
      expect(rttPill?.dataset.tier).toBe("ok");

      const endRetreatBtn = gameLayer?.querySelector('[data-ref="end-retreat-btn"]');
      expect(endRetreatBtn?.classList.contains("cs-hidden")).toBe(false);
      endRetreatBtn?.dispatch("click");
      expect(onEndRetreat).toHaveBeenCalledTimes(1);

      // 3. Match Over Host Rematch button + Rank-Up + Newly Unlocked Achievements
      hud.updateGameHud({
        matchState: makeMatchState({ phase: "MATCH_OVER", winnerId: "p1" }),
        localPlayerId: "p1",
        cameraMode: "tabletop",
        selectedGadget: "gale_mortar",
        charging: false,
        chargePower: 0.2,
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        canRematchOnlineHost: true,
        essenceBreakdown: {
          finishedBonus: 20,
          koBonus: 30,
          kos: 2,
          podBonus: 10,
          pods: 1,
          winBonus: 30,
          bonusEssence: 25,
          xpEarned: 180,
          totalEarned: 115,
          newBalance: 355,
          rankBefore: {
            level: 2,
            title: "Burrow Scout",
            xp: 220,
            currentLevelXp: 150,
            nextLevelXp: 350,
            progress: 0.35,
          },
          rankAfter: {
            level: 3,
            title: "Mortar Sapper",
            xp: 400,
            currentLevelXp: 350,
            nextLevelXp: 650,
            progress: 0.1667,
          },
          newlyUnlockedAchievements: [
            {
              id: "first_win",
              name: "Island Champion",
              description: "Win your first match.",
              rewardEssence: 25,
              xpReward: 100,
              icon: "🏆",
            },
          ],
        },
      });
      const modals = dom.root.children.filter((c) =>
        c.classList.contains("cs-modal-backdrop"),
      );
      const matchOver = modals[3];
      expect(matchOver?.innerHTML).toContain("RANK UP!");
      expect(matchOver?.innerHTML).toContain("Island Champion");
      expect(matchOver?.innerHTML).toContain("Rematch in Lobby");
      const rematchBtn = matchOver?.querySelector('[data-action="rematch-lobby"]');
      rematchBtn?.dispatch("click");
      expect(onRematchLobby).toHaveBeenCalledTimes(1);

      hud.dispose();
    } finally {
      dom.restore();
    }
  });
});
