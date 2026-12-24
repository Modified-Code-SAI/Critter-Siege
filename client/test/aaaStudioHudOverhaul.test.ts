import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BOSS_NAME,
  BOSS_SOLO_MAX_HP,
  BOSS_TURRET_MAX_HP,
  ENEMY_ARCHETYPE_IDS,
  GAUNTLET_MAX_STAGES,
  GUILD_IDS,
  getGauntletStageSpec,
  type BossState,
  type CritterState,
  type GauntletRunState,
  type MatchState,
} from "@critter/shared";
import {
  ACHIEVEMENT_CATALOG,
  type PlayerProfile,
} from "../src/profile/progression.js";
import {
  SETTINGS_STORAGE_KEY,
  SettingsStore,
  createDefaultSettings,
  type StorageLike,
} from "../src/profile/settingsStore.js";
import { CodexDialog, CODEX_TABS } from "../src/ui/codexDialog.js";
import {
  ContextPromptController,
  countWordsInText,
  resolveCritterShapeMarker,
} from "../src/ui/gameplayHud.js";
import {
  HudController,
  type HudCallbacks,
  type LobbySelectionState,
} from "../src/ui/hud.js";
import {
  getAchievementSvgIcon,
  getArchetypeSvgIcon,
  getBossSvgIcon,
  getBossTurretSvgIcon,
  getBraceSvgIcon,
  getGuildSvgIcon,
  getModeSvgIcon,
  getShapeMarkerSvg,
  type LobbyModeIconId,
  type ShapeMarkerKind,
} from "../src/ui/icons.js";
import { ONBOARDING_BEATS } from "../src/ui/onboardingCoach.js";
import {
  SettingsModal,
  applyAccessibilitySettingsToDom,
} from "../src/ui/settingsModal.js";

const EMOJI_RE = /\p{Extended_Pictographic}/u;

// ── Lightweight Pure-Node DOM Harness (supports <dialog>, textContent, innerHTML, events) ──

class TestClassList {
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
  public setFromString(cls: string): void {
    this.set.clear();
    for (const p of cls.split(/\s+/)) if (p) this.set.add(p);
  }
  public toString(): string {
    return Array.from(this.set).join(" ");
  }
}

class TestStyle {
  private readonly props = new Map<string, string>();
  public width = "";
  public left = "";
  public top = "";
  public transform = "";
  public opacity = "";
  public borderColor = "";
  public strokeDashoffset = "";
  public zIndex = "";
  public setProperty(k: string, v: string): void {
    this.props.set(k, v);
  }
  public getPropertyValue(k: string): string {
    return this.props.get(k) ?? "";
  }
  public removeProperty(k: string): void {
    this.props.delete(k);
  }
}

class TestElement {
  public readonly tagName: string;
  public readonly ownerDocument: TestDocument;
  public readonly classList = new TestClassList();
  public readonly style = new TestStyle();
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: TestElement[] = [];
  public parentElement: TestElement | null = null;
  public id = "";
  public title = "";
  public value = "";
  public src = "";
  public alt = "";
  public checked = false;
  public disabled = false;
  public inert = false;
  public hidden = false;
  public tabIndex = 0;
  public open = false;
  public isConnected = true;
  public showModalCalls = 0;
  public closeCalls = 0;
  private _textContent = "";
  private _innerHTML = "";
  private readonly listeners = new Map<string, Set<(ev: Event) => void>>();

  public constructor(tag: string, ownerDocument: TestDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
  }

  public get className(): string {
    return this.classList.toString();
  }
  public set className(v: string) {
    this.classList.setFromString(v);
    this.attributes.set("class", v);
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this.children.map((c) => c.textContent).join(" ");
  }
  public set textContent(v: string) {
    this._textContent = v;
    this.children.length = 0;
  }

  public get innerHTML(): string {
    return this._innerHTML;
  }
  public set innerHTML(html: string) {
    this._innerHTML = html;
    this._textContent = "";
    this.children.length = 0;
    parseHtml(html, this, this.ownerDocument);
  }

  public get firstElementChild(): TestElement | null {
    return this.children[0] ?? null;
  }

  public appendChild(child: TestElement): TestElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  public contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }

  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
    if (k === "class") this.classList.setFromString(v);
    if (k === "id") this.id = v;
    if (k === "title") this.title = v;
    if (k === "value") this.value = v;
    if (k === "hidden") this.hidden = true;
    if (k === "disabled") this.disabled = true;
    if (k === "open") this.open = true;
    if (k === "tabindex") this.tabIndex = Number(v);
    if (k.startsWith("data-")) {
      const camel = k
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = v;
    }
  }

  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  public hasAttribute(k: string): boolean {
    return this.attributes.has(k);
  }
  public removeAttribute(k: string): void {
    this.attributes.delete(k);
    if (k === "open") this.open = false;
    if (k === "hidden") this.hidden = false;
    if (k === "disabled") this.disabled = false;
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
    this.dispatch("close");
  }

  public focus(): void {
    this.ownerDocument.activeElement = this;
  }
  public blur(): void {
    // no-op
  }
  public getBoundingClientRect() {
    return { left: 100, top: 100, right: 500, bottom: 400, width: 400, height: 300 };
  }

  public addEventListener(
    type: string,
    fn: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void {
    const signal =
      typeof options === "object" && options !== null ? options.signal : undefined;
    if (signal?.aborted) return;
    const wrapped = (ev: Event): void => {
      if (typeof fn === "function") fn(ev);
      else fn.handleEvent(ev);
    };
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(wrapped);
    if (signal) {
      signal.addEventListener("abort", () => set?.delete(wrapped), { once: true });
    }
  }

  public removeEventListener(type: string, fn: (ev: Event) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  public dispatch(type: string, extra: Record<string, unknown> = {}): void {
    const event = {
      type,
      target: this,
      currentTarget: this,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
      ...extra,
    } as unknown as Event;
    for (const fn of Array.from(this.listeners.get(type) ?? [])) {
      fn(event);
    }
  }

  public matchesSelector(sel: string): boolean {
    if (sel === "dialog[open]") {
      return this.tagName === "DIALOG" && (this.open || this.hasAttribute("open"));
    }
    if (sel.startsWith(".")) {
      return this.classList.contains(sel.slice(1));
    }
    const attrMatch = /^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(sel);
    if (attrMatch) {
      const k = attrMatch[1] ?? "";
      const expected = attrMatch[2];
      const val = this.attributes.get(k);
      return expected !== undefined ? val === expected : val !== undefined;
    }
    return this.tagName === sel.toUpperCase();
  }

  public closest(sel: string): TestElement | null {
    if (this.matchesSelector(sel)) return this;
    let cur = this.parentElement;
    while (cur) {
      if (cur.matchesSelector(sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  public querySelector(selector: string): TestElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  public querySelectorAll(selector: string): TestElement[] {
    const parts = selector
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const out: TestElement[] = [];
    const walk = (node: TestElement): void => {
      for (const c of node.children) {
        if (parts.some((p) => c.matchesSelector(p))) {
          out.push(c);
        }
        walk(c);
      }
    };
    walk(this);
    return out;
  }
}

function parseHtml(html: string, root: TestElement, doc: TestDocument): void {
  const tokenRe = /<\/([a-zA-Z0-9-]+)>|<([a-zA-Z0-9-]+)([^>]*?)(\/?)>|([^<]+)/g;
  const voidTags = new Set(["input", "img", "br", "hr"]);
  const stack: TestElement[] = [root];
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(html)) !== null) {
    const closeTag = m[1];
    const openTag = m[2];
    const attrStr = m[3] ?? "";
    const selfClose = m[4] === "/";
    const textChunk = m[5];

    if (textChunk !== undefined) {
      const cleaned = textChunk.replace(/\s+/g, " ").trim();
      if (cleaned) {
        const parent = stack[stack.length - 1];
        if (parent) {
          if (parent.children.length === 0) {
            const existing = parent.textContent;
            parent.textContent = existing ? `${existing} ${cleaned}` : cleaned;
          } else {
            const span = doc.createElement("span");
            span.textContent = cleaned;
            parent.appendChild(span);
          }
        }
      }
      continue;
    }

    if (closeTag) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (!openTag) continue;

    const el = doc.createElement(openTag);
    const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
    let am: RegExpExecArray | null;
    while ((am = attrRe.exec(attrStr)) !== null) {
      const k = am[1];
      const v = am[2] ?? "";
      if (k) el.setAttribute(k, v);
    }

    const parent = stack[stack.length - 1];
    parent?.appendChild(el);
    if (!selfClose && !voidTags.has(openTag.toLowerCase())) {
      stack.push(el);
    }
  }
}

class TestDocument {
  public readonly documentElement: TestElement;
  public readonly body: TestElement;
  public readonly appEl: TestElement;
  public activeElement: TestElement | null = null;
  public readonly defaultView: {
    innerWidth: number;
    innerHeight: number;
    addEventListener: () => void;
    removeEventListener: () => void;
    matchMedia: () => { matches: boolean };
    requestAnimationFrame: () => number;
    cancelAnimationFrame: () => void;
  };

  public constructor() {
    this.documentElement = new TestElement("html", this);
    this.body = new TestElement("body", this);
    this.appEl = new TestElement("div", this);
    this.appEl.id = "app";
    this.documentElement.appendChild(this.body);
    this.body.appendChild(this.appEl);
    this.defaultView = {
      innerWidth: 1280,
      innerHeight: 720,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => undefined,
    };
  }

  public createElement(tag: string): TestElement {
    return new TestElement(tag, this);
  }
  public getElementById(id: string): TestElement | null {
    return id === "app" ? this.appEl : null;
  }
  public querySelector(sel: string): TestElement | null {
    return this.documentElement.querySelector(sel);
  }
}

function installTestDom(): {
  doc: TestDocument;
  root: TestElement;
  restore: () => void;
} {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const doc = new TestDocument();
  const root = doc.createElement("div");
  doc.body.appendChild(root);
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = doc.defaultView;
  return {
    doc,
    root,
    restore: () => {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
    },
  };
}

function createMemoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

function makeHudCallbacks(overrides: Partial<HudCallbacks> = {}): HudCallbacks {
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
    ...overrides,
  };
}

function makeCritter(overrides: Partial<CritterState> = {}): CritterState {
  return {
    id: "p1",
    name: "Digby",
    species: "mole",
    team: "A",
    isBot: false,
    seatIndex: 0,
    connected: true,
    colorIndex: 0,
    color: "#38bdf8",
    alive: true,
    hp: 150,
    maxHp: 150,
    position: { x: 20, y: 8, z: 20 },
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0.25,
    evoCharge: 40,
    pendingEvoDraft: false,
    equipped: { back: "rocket_pack" },
    apex: null,
    loadout: ["gale_mortar", "quake_club", "vine_grapple"],
    overdriveGadget: null,
    gadgetCharges: {
      gale_mortar: null,
      quake_club: 3,
      vine_grapple: 2,
      spore_burst: 0,
      burrow_bore: 0,
      seeker_firefly: 0,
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
    maxMoveDistance: 10,
    roundShieldRemaining: 0,
    speciesSkillId: "seismic_tunnel",
    speciesSkillCharges: 1,
    mendBrewPurchasedThisRound: 0,
    grappleUsedThisTurn: false,
    retreatBurrowUsedThisTurn: false,
    skyBomberDropUsedThisTurn: false,
    droneNudgeUsedThisTurn: false,
    braced: false,
    score: 120,
    kills: 1,
    damageDealt: 140,
    podsCollected: 1,
    ...overrides,
  };
}

function makeMatchState(overrides: Partial<MatchState> = {}): MatchState {
  return {
    matchId: "m-studio-1",
    roomCode: "ARCH",
    mode: "ffa",
    theme: "emerald_spire",
    mapScale: "duel",
    seed: 2026,
    round: 1,
    maxRounds: 5,
    turnNumber: 2,
    phase: "ACTIVE",
    phaseTimerMs: 30_000,
    phaseTimeRemainingSec: 30,
    activePlayerId: "p1",
    activeCritterId: "p1",
    turnOrder: ["p1", "p2"],
    wind: { x: 2.4, y: 0, z: 0 },
    waterLevel: 1.8,
    floodTargetWaterLevel: null,
    carveLog: [],
    critters: [
      makeCritter({ id: "p1", name: "Digby", team: null }),
      makeCritter({
        id: "p2",
        name: "Bramble",
        color: "#fb7185",
        team: null,
        seatIndex: 1,
      }),
    ],
    evoPods: [],
    hazards: [],
    pendingDrafts: [],
    scores: { p1: 120, p2: 80 },
    teamScores: { A: 0, B: 0 },
    winnerId: null,
    winnerTeam: null,
    matchEndReason: null,
    roundWinners: [],
    ...overrides,
  };
}

function makeProfile(): PlayerProfile {
  return {
    displayName: "Captain",
    selectedSpecies: "mole",
    selectedColor: "#f97316",
    essence: 180,
    unlockedSpecies: ["mole", "norway_rat", "badger", "glider_squirrel"],
    unlockedCosmetics: [],
    unlockedBonusGadgets: [],
    matchesPlayed: 3,
    wins: 2,
    xp: 260,
  };
}

function makeSelection(): LobbySelectionState {
  return {
    theme: "emerald_spire",
    gameMode: "ffa",
    mapScale: "auto",
    maxRounds: 5,
    botCount: 2,
    botDifficulty: "tactical",
    bonusGadget: null,
    startingLoadout: ["gale_mortar", "quake_club", "vine_grapple"],
    joinCodeInput: "",
    tutorialEnabled: false,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("AAA Studio UI/UX Overhaul — Left-Blade Lobby, Minimal HUD, Gauntlet Boss Bar, Coach, Codex & Comfort Settings", () => {
  it("contains ZERO raw Unicode emojis across all UI & progression source files and provides unique vector SVGs", () => {
    const uiFiles = [
      "client/src/profile/progression.ts",
      "client/src/ui/icons.ts",
      "client/src/ui/hud.ts",
      "client/src/ui/lobbyBlade.ts",
      "client/src/ui/gameplayHud.ts",
      "client/src/ui/gauntletHud.ts",
      "client/src/ui/onboardingCoach.ts",
      "client/src/ui/codexDialog.ts",
      "client/src/ui/settingsModal.ts",
      "client/src/ui/touchControls.ts",
    ];
    for (const rel of uiFiles) {
      const content = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(EMOJI_RE.test(content), `Found Unicode emoji in ${rel}`).toBe(false);
    }

    // All 12 achievements map to unique vector SVGs without emojis
    const achSvgs = new Set(
      ACHIEVEMENT_CATALOG.map((a) => {
        expect(EMOJI_RE.test(a.icon)).toBe(false);
        const svg = getAchievementSvgIcon(a.id, 18);
        expect(svg).toContain("<svg ");
        expect(svg).toContain('aria-hidden="true"');
        return svg;
      }),
    );
    expect(achSvgs.size).toBe(12);

    // Standalone accessible SVG renders role="img" + <title> without aria-hidden
    const labeledGuildSvg = getGuildSvgIcon("ironback_citadel", 24, "Ironback Citadel");
    expect(labeledGuildSvg).toContain('role="img"');
    expect(labeledGuildSvg).toContain("<title>Ironback Citadel</title>");
    expect(labeledGuildSvg).not.toContain('aria-hidden="true"');

    // All 4 guilds, 3 archetypes, 6 lobby modes, boss, turrets, brace, and 4 shape markers are unique valid SVGs
    expect(new Set(GUILD_IDS.map((g) => getGuildSvgIcon(g, 20))).size).toBe(4);
    expect(
      new Set(ENEMY_ARCHETYPE_IDS.map((a) => getArchetypeSvgIcon(a, 16))).size,
    ).toBe(3);
    const modeIds: LobbyModeIconId[] = [
      "skirmish",
      "gauntlet",
      "online",
      "daily",
      "codex",
      "quick_match",
    ];
    expect(new Set(modeIds.map((m) => getModeSvgIcon(m, 18))).size).toBe(6);

    const shapes: ShapeMarkerKind[] = ["circle", "triangle", "diamond", "square"];
    expect(
      new Set(shapes.map((s) => getShapeMarkerSvg(s, { size: 14, color: "#38bdf8" })))
        .size,
    ).toBe(4);
    expect(getShapeMarkerSvg("square", { danger: true })).toContain("stroke=\"#0f172a\"");
    expect(getBraceSvgIcon(16)).toContain("<svg ");
    expect(getBossSvgIcon(22)).toContain("<svg ");
    expect(getBossTurretSvgIcon(true, 16)).not.toBe(getBossTurretSvgIcon(false, 16));
  });

  it("renders the Plate-6 Left-Blade Lobby with 4 primary modes, 1-click Quick Match, horizontal critter strip, and Guild Codex trigger", () => {
    const dom = installTestDom();
    try {
      const onPlaySandbox = vi.fn();
      const onStartGauntlet = vi.fn();
      const onQuickMatch = vi.fn();
      const onPlayDailyPuzzle = vi.fn();
      const onOpenCodex = vi.fn();

      const hud = new HudController(
        dom.root as unknown as HTMLElement,
        makeHudCallbacks({
          onPlaySandbox,
          onStartGauntlet,
          onQuickMatch,
          onPlayDailyPuzzle,
          onOpenCodex,
        }),
      );

      hud.showLobby(makeProfile(), makeSelection(), null);
      const lobby = dom.root.children[0];
      expect(lobby?.querySelector('[data-ref="lobby-blade"]')).not.toBeNull();
      expect(lobby?.querySelector('[data-lobby-beat="title"]')).not.toBeNull();
      expect(lobby?.querySelector('[data-ref="player-name"]')).toBeNull();
      expect(lobby?.querySelector('[data-mode-cta="skirmish"]')).not.toBeNull();
      expect(lobby?.querySelector('[data-mode-cta="gauntlet"]')).not.toBeNull();
      expect(lobby?.querySelector('[data-mode-cta="online"]')).not.toBeNull();
      expect(lobby?.querySelector('[data-mode-cta="daily"]')).not.toBeNull();

      // Entering Beat 2 Squad & Island Staging reveals the species strip and launch CTA
      lobby?.querySelector('[data-mode-cta="skirmish"]')?.dispatch("click");
      expect(lobby?.querySelector(".cs-species-strip")).not.toBeNull();
      lobby?.querySelector('[data-action="play-sandbox"]')?.dispatch("click");
      expect(onPlaySandbox).toHaveBeenCalledTimes(1);

      lobby?.querySelector('[data-action="back-to-title"]')?.dispatch("click");
      lobby?.querySelector('[data-mode-cta="gauntlet"]')?.dispatch("click");
      lobby?.querySelector('[data-action="start-gauntlet"]')?.dispatch("click");
      expect(onStartGauntlet).toHaveBeenCalledTimes(1);

      lobby?.querySelector('[data-action="back-to-title"]')?.dispatch("click");
      lobby?.querySelector('[data-action="quick-match"]')?.dispatch("click");
      expect(onQuickMatch).toHaveBeenCalledTimes(1);

      lobby?.querySelector('[data-mode-cta="daily"]')?.dispatch("click");
      lobby?.querySelector('[data-action="play-daily-puzzle"]')?.dispatch("click");
      expect(onPlayDailyPuzzle).toHaveBeenCalledTimes(1);

      expect(hud.isCodexOpen()).toBe(false);
      lobby?.querySelector('[data-action="open-codex"]')?.dispatch("click");
      expect(onOpenCodex).toHaveBeenCalledTimes(1);
      expect(hud.isCodexOpen()).toBe(true);

      hud.dispose();
    } finally {
      dom.restore();
    }
  });

  it("keeps active gameplay HUD <= 28 visible words, wires Retreat Brace CTA, delayed HP trail, shape-coded markers, and auto-fading 2-word context prompts", () => {
    vi.useFakeTimers();
    const dom = installTestDom();
    try {
      const onRetreatBrace = vi.fn();
      const hud = new HudController(
        dom.root as unknown as HTMLElement,
        makeHudCallbacks({ onRetreatBrace }),
      );

      const state = makeMatchState({ turnNumber: 2, phase: "ACTIVE" });
      hud.updateGameHud({
        matchState: state,
        localPlayerId: "p1",
        cameraMode: "tabletop",
        selectedGadget: "gale_mortar",
        charging: false,
        chargePower: 0.25,
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        essenceBreakdown: null,
        shapeCodedMarkers: true,
      });

      // Strict minimal gameplay chrome: <= 28 total visible words on active gameplay HUD
      const wordCount = hud.getGameplayHudWordCount();
      expect(wordCount).toBeGreaterThan(0);
      expect(wordCount).toBeLessThanOrEqual(28);

      const gameLayer = dom.root.children.find((c) =>
        c.classList.contains("cs-game-layer"),
      );

      // Circular SVG wind compass dial & delayed white HP trail class present
      expect(gameLayer?.querySelector(".cs-wind-dial-ring")).not.toBeNull();
      const hpTrail = gameLayer?.querySelector('[data-ref="bl-hp-ghost"]');
      expect(hpTrail?.classList.contains("hp-trail-fill")).toBe(true);

      // Damage drop removes snap class so white hit-damage trail lags smoothly
      const damaged = makeMatchState({
        turnNumber: 2,
        phase: "ACTIVE",
        critters: [
          makeCritter({ id: "p1", hp: 90, maxHp: 150, team: null }),
          makeCritter({ id: "p2", hp: 150, maxHp: 150, team: null, seatIndex: 1 }),
        ],
      });
      hud.updateGameHud({
        matchState: damaged,
        localPlayerId: "p1",
        cameraMode: "tabletop",
        selectedGadget: "gale_mortar",
        charging: false,
        chargePower: 0.25,
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        essenceBreakdown: null,
        shapeCodedMarkers: true,
      });
      expect(hpTrail?.classList.contains("cs-hp-ghost-snap")).toBe(false);
      expect(hpTrail?.style.width).toBe("60.0%");

      // Shape-coded geometric marker renders on local status pill
      const shapeBadge = gameLayer?.querySelector('[data-ref="bl-shape-marker"]');
      expect(shapeBadge?.classList.contains("cs-hidden")).toBe(false);
      expect(shapeBadge?.innerHTML).toContain('data-shape="circle"');

      // Shape resolver maps local -> circle, sniper -> diamond, demolisher -> square+danger
      expect(
        resolveCritterShapeMarker(
          { id: "e1", team: "B", archetype: "guild_sniper", seatIndex: 1 },
          "p1",
          "gauntlet",
        ).shape,
      ).toBe("diamond");
      expect(
        resolveCritterShapeMarker(
          { id: "e2", team: "B", archetype: "guild_demolisher", seatIndex: 2 },
          "p1",
          "gauntlet",
        ),
      ).toMatchObject({ shape: "square", danger: true });

      // Retreat phase exposes [B] BRACE CTA (-40% KB / -20% SPLASH)
      const retreatState = makeMatchState({ phase: "RETREAT", turnNumber: 2 });
      hud.updateGameHud({
        matchState: retreatState,
        localPlayerId: "p1",
        cameraMode: "tabletop",
        selectedGadget: "gale_mortar",
        charging: false,
        chargePower: 0.25,
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        essenceBreakdown: null,
        canRetreatBrace: true,
      });
      const braceBtn = gameLayer?.querySelector('[data-ref="retreat-brace-btn"]');
      expect(braceBtn?.classList.contains("cs-hidden")).toBe(false);
      expect(braceBtn?.textContent).toContain("-40% KB / -20% SPLASH");
      braceBtn?.dispatch("click");
      expect(onRetreatBrace).toHaveBeenCalledTimes(1);

      // Braced critter shows BRACED pill in bottom-left status cluster
      const bracedState = makeMatchState({
        phase: "RETREAT",
        critters: [
          makeCritter({ id: "p1", braced: true, team: null }),
          makeCritter({ id: "p2", team: null, seatIndex: 1 }),
        ],
      });
      hud.updateGameHud({
        matchState: bracedState,
        localPlayerId: "p1",
        cameraMode: "tabletop",
        selectedGadget: "gale_mortar",
        charging: false,
        chargePower: 0.25,
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        essenceBreakdown: null,
      });
      expect(
        gameLayer?.querySelector('[data-ref="bl-brace-badge"]')?.classList.contains("cs-hidden"),
      ).toBe(false);

      // Auto-fading 2-word ContextPromptController fades cleanly after 3.5s
      const promptHost = dom.doc.createElement("div");
      const promptCtrl = new ContextPromptController(promptHost as unknown as HTMLElement);
      promptCtrl.triggerPrompt("jump");
      expect(promptCtrl.getElement().classList.contains("cs-hidden")).toBe(false);
      expect(countWordsInText(promptCtrl.getElement().textContent)).toBeLessThanOrEqual(2);
      vi.advanceTimersByTime(3600);
      expect(promptCtrl.getElement().classList.contains("cs-hidden")).toBe(true);
      promptCtrl.dispose();

      hud.dispose();
    } finally {
      dom.restore();
    }
  });

  it("renders Archipelago Gauntlet Stage Header, Stage 4 Ironback Boss Bar (phase ticks, turrets, EXPOSED 1.35x, telegraphs), and Stage Clear Advance card", () => {
    const dom = installTestDom();
    try {
      const onGauntletAdvance = vi.fn();
      const hud = new HudController(
        dom.root as unknown as HTMLElement,
        makeHudCallbacks({ onGauntletAdvance }),
      );

      const stage4Spec = getGauntletStageSpec(4);
      const gauntlet: GauntletRunState = {
        stageIndex: 4,
        maxStages: GAUNTLET_MAX_STAGES,
        stageTitle: stage4Spec.stageTitle,
        persistentMutations: {
          p1: { back: "rocket_pack", crest: "predator_crest" },
        },
        persistentCoins: { p1: 75 },
        persistentLoadouts: { p1: ["gale_mortar", "quake_club", "vine_grapple"] },
        persistentStats: { p1: { kills: 6, damageDealt: 480, podsCollected: 3 } },
        bossDefeated: false,
        runComplete: false,
      };

      const boss: BossState = {
        id: "boss_ironback",
        name: BOSS_NAME,
        position: { x: 40, y: 12, z: 40 },
        yaw: 0,
        hp: 260,
        maxHp: BOSS_SOLO_MAX_HP,
        leftTurretHp: 0,
        leftTurretMaxHp: BOSS_TURRET_MAX_HP,
        rightTurretHp: 0,
        rightTurretMaxHp: BOSS_TURRET_MAX_HP,
        phase: 2,
        vulnerable: true,
        alive: true,
        telegraphs: [
          {
            id: "bt-1",
            kind: "mortar_barrage",
            center: { x: 25, y: 8, z: 25 },
            radius: 4.5,
            turnsRemaining: 1,
            damage: 32,
          },
          {
            id: "bt-2",
            kind: "mortar_barrage",
            center: { x: 30, y: 8, z: 28 },
            radius: 4.5,
            turnsRemaining: 1,
            damage: 32,
          },
        ],
        reinforcementSpawned: false,
      };

      const stage4State = makeMatchState({
        mode: "gauntlet",
        theme: "mountain_spine",
        gauntlet,
        boss,
        critters: [
          makeCritter({
            id: "p1",
            team: "A",
            equipped: { back: "rocket_pack", crest: "predator_crest" },
          }),
          makeCritter({
            id: "b1",
            team: "B",
            archetype: "guild_demolisher",
            isBot: true,
          }),
        ],
      });

      hud.updateGameHud({
        matchState: stage4State,
        localPlayerId: "p1",
        cameraMode: "tabletop",
        selectedGadget: "gale_mortar",
        charging: false,
        chargePower: 0.3,
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        essenceBreakdown: null,
        shapeCodedMarkers: true,
      });

      const gameLayer = dom.root.children.find((c) =>
        c.classList.contains("cs-game-layer"),
      );
      const header = gameLayer?.querySelector('[data-ref="gauntlet-header"]');
      expect(header?.classList.contains("cs-hidden")).toBe(false);
      expect(header?.textContent).toContain("STAGE 4/4");
      expect(header?.textContent).toContain("IRONBACK CITADEL");

      const bossHud = gameLayer?.querySelector('[data-ref="boss-hud"]');
      expect(bossHud?.classList.contains("cs-hidden")).toBe(false);
      expect(bossHud?.innerHTML).toContain(BOSS_NAME.toUpperCase());
      expect(bossHud?.querySelector('[data-phase-marker="66"]')).not.toBeNull();
      expect(bossHud?.querySelector('[data-phase-marker="33"]')).not.toBeNull();
      expect(bossHud?.querySelector('[data-ref="boss-turret-left"]')?.textContent).toContain("BROKEN");
      expect(bossHud?.querySelector('[data-ref="boss-turret-right"]')?.textContent).toContain("BROKEN");
      expect(bossHud?.querySelector('[data-ref="boss-vulnerable-badge"]')?.textContent).toContain("EXPOSED 1.35x");
      expect(bossHud?.querySelector('[data-ref="boss-telegraph-badge"]')?.textContent).toContain("MORTAR BARRAGE");
      expect(bossHud?.querySelector('[data-ref="boss-shape-marker"]')).not.toBeNull();

      // Inter-stage "ADVANCE TO NEXT ISLAND" card triggers onGauntletAdvance
      const stage1Spec = getGauntletStageSpec(1);
      const stage1ClearState = makeMatchState({
        mode: "gauntlet",
        phase: "ROUND_DRAFT",
        gauntlet: {
          stageIndex: 1,
          maxStages: GAUNTLET_MAX_STAGES,
          stageTitle: stage1Spec.stageTitle,
          persistentMutations: { p1: { back: "rocket_pack" } },
          persistentCoins: { p1: 85 },
          persistentLoadouts: { p1: ["gale_mortar"] },
          persistentStats: { p1: { kills: 2, damageDealt: 180, podsCollected: 1 } },
          bossDefeated: false,
          runComplete: false,
        },
        critters: [
          makeCritter({ id: "p1", team: "A", coins: 85 }),
          makeCritter({ id: "e1", team: "B", alive: false, hp: 0 }),
        ],
      });
      hud.updateGameHud({
        matchState: stage1ClearState,
        localPlayerId: "p1",
        cameraMode: "tabletop",
        selectedGadget: "gale_mortar",
        charging: false,
        chargePower: 0.2,
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        essenceBreakdown: null,
      });

      const clearCard = gameLayer?.querySelector('[data-ref="gauntlet-clear-card"]');
      expect(clearCard?.classList.contains("cs-hidden")).toBe(false);
      expect(clearCard?.textContent).toContain("ADVANCE TO NEXT ISLAND");
      clearCard?.querySelector('[data-action="gauntlet-advance"]')?.dispatch("click");
      expect(onGauntletAdvance).toHaveBeenCalledTimes(1);

      hud.dispose();
    } finally {
      dom.restore();
    }
  });

  it("steps cleanly through the 3-beat First-60-Second Onboarding Coach and supports instant dismiss", () => {
    const dom = installTestDom();
    try {
      const hud = new HudController(
        dom.root as unknown as HTMLElement,
        makeHudCallbacks(),
      );

      expect(ONBOARDING_BEATS).toHaveLength(3);
      const turn1State = makeMatchState({ turnNumber: 1, phase: "ACTIVE" });
      hud.updateGameHud({
        matchState: turn1State,
        localPlayerId: "p1",
        cameraMode: "tabletop",
        selectedGadget: "gale_mortar",
        charging: false,
        chargePower: 0.2,
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        essenceBreakdown: null,
      });

      const gameLayer = dom.root.children.find((c) =>
        c.classList.contains("cs-game-layer"),
      );
      const coachEl = gameLayer?.querySelector('[data-ref="onboarding-coach"]');
      expect(coachEl?.classList.contains("cs-hidden")).toBe(false);
      expect(coachEl?.querySelector('[data-ref="coach-label"]')?.textContent).toBe(
        "1. MOVE (WASD)",
      );

      expect(hud.recordOnboardingAction("move")).toBe(true);
      expect(coachEl?.querySelector('[data-ref="coach-label"]')?.textContent).toBe(
        "2. AIM & HOLD TO FIRE",
      );

      expect(hud.recordOnboardingAction("fire")).toBe(true);
      expect(coachEl?.querySelector('[data-ref="coach-label"]')?.textContent).toBe(
        "3. RETREAT OR BRACE (B)",
      );

      expect(hud.recordOnboardingAction("retreat_or_brace")).toBe(true);
      expect(hud.getOnboardingState().completed).toBe(true);
      expect(coachEl?.classList.contains("cs-hidden")).toBe(true);

      // Reset & test instant dismiss button
      hud.resetOnboardingCoach();
      hud.updateGameHud({
        matchState: turn1State,
        localPlayerId: "p1",
        cameraMode: "tabletop",
        selectedGadget: "gale_mortar",
        charging: false,
        chargePower: 0.2,
        muted: false,
        musicMuted: false,
        dronePingActive: false,
        essenceBreakdown: null,
      });
      expect(coachEl?.classList.contains("cs-hidden")).toBe(false);
      coachEl?.querySelector('[data-action="dismiss-onboarding"]')?.dispatch("click");
      expect(hud.getOnboardingState().dismissed).toBe(true);
      expect(coachEl?.classList.contains("cs-hidden")).toBe(true);

      hud.dispose();
    } finally {
      dom.restore();
    }
  });

  it("provides an optional native <dialog> Guild Codex with WAI-ARIA keyboard tab switching and zero redundant dialog ARIA", () => {
    const dom = installTestDom();
    try {
      const codex = new CodexDialog(dom.root as unknown as HTMLElement);
      const dialog = codex.getDialogElement() as unknown as TestElement;
      expect(dialog.tagName).toBe("DIALOG");
      expect(dialog.getAttribute("closedby")).toBe("any");
      expect(dialog.getAttribute("aria-labelledby")).toBe("cs-codex-title");
      expect(dialog.hasAttribute("role")).toBe(false);
      expect(dialog.hasAttribute("aria-modal")).toBe(false);

      expect(codex.isOpen()).toBe(false);
      codex.open();
      expect(codex.isOpen()).toBe(true);
      expect(dialog.showModalCalls).toBe(1);
      expect(CODEX_TABS).toEqual(["guilds", "elites", "boss"]);

      // All 4 guilds, 3 elites, and Ironback boss dossier rendered inside panels
      for (const gid of GUILD_IDS) {
        expect(dialog.querySelector(`[data-guild-id="${gid}"]`)).not.toBeNull();
      }
      for (const aid of ENEMY_ARCHETYPE_IDS) {
        expect(dialog.querySelector(`[data-archetype-id="${aid}"]`)).not.toBeNull();
      }
      expect(dialog.querySelector('[data-ref="codex-boss-dossier"]')).not.toBeNull();

      // Keyboard navigation across tabs
      const tablist = dialog.querySelector('[role="tablist"]');
      tablist?.dispatch("keydown", { key: "ArrowRight" });
      expect(codex.getActiveTab()).toBe("elites");
      expect(dialog.querySelector('[data-codex-panel="elites"]')?.hidden).toBe(false);
      expect(dialog.querySelector('[data-codex-panel="guilds"]')?.hidden).toBe(true);

      tablist?.dispatch("keydown", { key: "End" });
      expect(codex.getActiveTab()).toBe("boss");
      tablist?.dispatch("keydown", { key: "Home" });
      expect(codex.getActiveTab()).toBe("guilds");

      codex.close();
      expect(codex.isOpen()).toBe(false);
      codex.dispose();
    } finally {
      dom.restore();
    }
  });

  it("persists comfort/accessibility toggles (dioramaBlurEnabled, fogReliefEnabled, shapeCodedMarkers) in SettingsStore & SettingsModal and enforces Modern Web Guidance CSS", () => {
    const dom = installTestDom();
    try {
      const storage = createMemoryStorage();
      const store = new SettingsStore(storage, "high");

      expect(store.get().dioramaBlurEnabled).toBe(true);
      expect(store.get().fogReliefEnabled).toBe(false);
      expect(store.get().shapeCodedMarkers).toBe(true);

      const modal = new SettingsModal(dom.root as unknown as HTMLElement, {
        store,
      });
      const dialog = modal.getDialogElement() as unknown as TestElement;

      const blurCheck = dialog.querySelector('[data-ref="set-diorama-blur"]');
      const fogCheck = dialog.querySelector('[data-ref="set-fog-relief"]');
      const shapeCheck = dialog.querySelector('[data-ref="set-shape-markers"]');
      expect(blurCheck).not.toBeNull();
      expect(fogCheck).not.toBeNull();
      expect(shapeCheck).not.toBeNull();

      if (blurCheck && fogCheck && shapeCheck) {
        blurCheck.checked = false;
        blurCheck.dispatch("change");
        fogCheck.checked = true;
        fogCheck.dispatch("change");
        shapeCheck.checked = false;
        shapeCheck.dispatch("change");
      }

      expect(store.get().dioramaBlurEnabled).toBe(false);
      expect(store.get().fogReliefEnabled).toBe(true);
      expect(store.get().shapeCodedMarkers).toBe(false);
      expect(dom.doc.documentElement.getAttribute("data-diorama-blur")).toBe("0");
      expect(dom.doc.documentElement.getAttribute("data-fog-relief")).toBe("1");
      expect(dom.doc.documentElement.getAttribute("data-shape-markers")).toBe("0");

      // Reload from storage verifies persistence & sanitization
      expect(storage.map.has(SETTINGS_STORAGE_KEY)).toBe(true);
      const reloaded = new SettingsStore(storage, "high").get();
      expect(reloaded.dioramaBlurEnabled).toBe(false);
      expect(reloaded.fogReliefEnabled).toBe(true);
      expect(reloaded.shapeCodedMarkers).toBe(false);

      // Reset defaults restores comfort settings
      const reset = store.resetDefaults();
      expect(reset).toEqual(createDefaultSettings("high"));
      applyAccessibilitySettingsToDom(reset, dom.doc as unknown as Document);
      expect(dom.doc.documentElement.getAttribute("data-diorama-blur")).toBe("1");
      expect(dom.doc.documentElement.getAttribute("data-fog-relief")).toBe("0");
      expect(dom.doc.documentElement.getAttribute("data-shape-markers")).toBe("1");

      modal.dispose();

      // Verify self-hosted SIL OFL 1.1 fonts, CSP, focus ring, scoped reduced-motion, and 44px coarse pointer targets
      const indexHtml = readFileSync(resolve(process.cwd(), "client/index.html"), "utf8");
      const baseCss = readFileSync(resolve(process.cwd(), "client/src/styles/base.css"), "utf8");
      const lobbyCss = readFileSync(resolve(process.cwd(), "client/src/styles/lobby.css"), "utf8");
      const responsiveCss = readFileSync(
        resolve(process.cwd(), "client/src/styles/responsive.css"),
        "utf8",
      );

      expect(indexHtml).not.toContain("fonts.googleapis.com");
      expect(indexHtml).toContain("Content-Security-Policy");
      expect(baseCss).toContain("fredoka-latin.woff2");
      expect(baseCss).toContain("plus-jakarta-sans-latin.woff2");
      expect(baseCss).toContain("chakra-petch-600-latin.woff2");
      expect(baseCss).toContain("--font-telemetry");
      expect(baseCss).toContain("outline: 3px solid var(--brass-bright);");
      expect(lobbyCss).toContain("min(504px, calc(100vw - 32px))");
      expect(responsiveCss).toContain("@media (pointer: coarse)");
      expect(responsiveCss).toContain("min-height: 44px;");
      expect(responsiveCss).not.toContain("animation-duration: 0.01ms !important");
      expect(responsiveCss).toContain("@media (prefers-reduced-motion: reduce)");
    } finally {
      dom.restore();
    }
  });
});
