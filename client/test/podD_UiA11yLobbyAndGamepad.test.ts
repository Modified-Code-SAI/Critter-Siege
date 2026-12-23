import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  GADGET_IDS,
  type GadgetId,
  type MatchState,
  SdfWorld,
} from "@critter/shared";
import { GamepadController } from "../src/game/gamepadController.js";
import { formatNumber, t } from "../src/i18n/index.js";
import type { PlayerProfile } from "../src/profile/progression.js";
import { SettingsStore } from "../src/profile/settingsStore.js";
import {
  LobbyShowcaseController,
  type LobbyShowcaseServices,
} from "../src/scene/lobbyShowcaseController.js";
import { CritterRigSync } from "../src/scene/critterRigSync.js";
import { CodexDialog } from "../src/ui/codexDialog.js";
import { GauntletHudController } from "../src/ui/gauntletHud.js";
import {
  checkDeckFontFloor,
  computeSafeZoneRect,
  planFit,
} from "../src/ui/hudFitPlanner.js";
import { renderLobbyBladeHtml } from "../src/ui/lobbyBlade.js";
import { SettingsModal } from "../src/ui/settingsModal.js";
import { buildDailySiegePuzzle } from "../src/game/dailySiegePuzzle.js";

const STUB_ACCENTS = Object.fromEntries(
  GADGET_IDS.map((id) => [id, "#d4a14e"]),
) as Record<GadgetId, string>;
const STUB_EFFECTS = Object.fromEntries(
  GADGET_IDS.map((id) => [id, "Tactical"]),
) as Record<GadgetId, string>;

function makeTestProfile(overrides: Partial<PlayerProfile> = {}): PlayerProfile {
  return {
    displayName: "Captain",
    selectedSpecies: "mole",
    selectedColor: "#f97316",
    essence: 240,
    xp: 0,
    unlockedSpecies: ["mole", "norway_rat", "badger"],
    unlockedCosmetics: [],
    unlockedBonusGadgets: [],
    unlockedAchievements: [],
    matchesPlayed: 0,
    wins: 0,
    gauntletClears: 0,
    dailyWins: 0,
    ...overrides,
  };
}

interface StubElement {
  tagName: string;
  ownerDocument: StubDocument;
  children: StubElement[];
  parentElement: StubElement | null;
  innerHTML: string;
  textContent: string;
  value: string;
  checked: boolean;
  hidden: boolean;
  disabled: boolean;
  open: boolean;
  tabIndex: number;
  dataset: Record<string, string>;
  style: {
    setProperty: (k: string, v: string) => void;
    getPropertyValue: (k: string) => string;
    width: string;
  };
  classList: {
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    toggle: (c: string, force?: boolean) => void;
    contains: (c: string) => boolean;
  };
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  hasAttribute: (k: string) => boolean;
  appendChild: (child: StubElement) => StubElement;
  remove: () => void;
  addEventListener: (type: string, fn: (e: unknown) => void) => void;
  removeEventListener: (type: string, fn: (e: unknown) => void) => void;
  dispatchEvent: (ev: string | { type: string }) => boolean;
  focus: ReturnType<typeof vi.fn>;
  showModal: () => void;
  close: () => void;
  querySelector: (sel: string) => StubElement | null;
  querySelectorAll: () => StubElement[];
  contains: (other: unknown) => boolean;
}

interface StubDocument {
  activeElement: StubElement | null;
  documentElement: {
    setAttribute: (k: string, v: string) => void;
    getAttribute: (k: string) => string | null;
    style: {
      setProperty: (k: string, v: string) => void;
      getPropertyValue: (k: string) => string;
    };
  };
  createElement: (tag: string) => StubElement;
}

function createDomStub() {
  const attrs = new Map<string, string>();
  const styleMap = new Map<string, string>();

  function makeEl(tagName: string): StubElement {
    const elAttrs = new Map<string, string>();
    const elStyle = new Map<string, string>();
    const listeners = new Map<string, Array<(e: unknown) => void>>();
    const classSet = new Set<string>();
    const el: StubElement = {
      tagName: tagName.toUpperCase(),
      get ownerDocument() {
        return doc;
      },
      children: [],
      parentElement: null,
      innerHTML: "",
      textContent: "",
      value: "",
      checked: false,
      hidden: false,
      disabled: false,
      open: false,
      tabIndex: 0,
      dataset: {},
      style: {
        setProperty: (k: string, v: string) => elStyle.set(k, v),
        getPropertyValue: (k: string) => elStyle.get(k) ?? "",
        get width() {
          return elStyle.get("width") ?? "";
        },
        set width(v: string) {
          elStyle.set("width", v);
        },
      },
      classList: {
        add: (...cls: string[]) => cls.forEach((c) => classSet.add(c)),
        remove: (...cls: string[]) => cls.forEach((c) => classSet.delete(c)),
        toggle: (c: string, force?: boolean) => {
          if (force === undefined) {
            if (classSet.has(c)) classSet.delete(c);
            else classSet.add(c);
          } else if (force) classSet.add(c);
          else classSet.delete(c);
        },
        contains: (c: string) => classSet.has(c),
      },
      setAttribute: (k: string, v: string) => {
        elAttrs.set(k, String(v));
        if (k === "open") el.open = true;
      },
      getAttribute: (k: string) => elAttrs.get(k) ?? null,
      removeAttribute: (k: string) => {
        elAttrs.delete(k);
        if (k === "open") el.open = false;
      },
      hasAttribute: (k: string) => elAttrs.has(k),
      appendChild: (child: StubElement) => {
        child.parentElement = el;
        el.children.push(child);
        return child;
      },
      remove: () => {
        if (el.parentElement) {
          el.parentElement.children = el.parentElement.children.filter(
            (c) => c !== el,
          );
        }
      },
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      removeEventListener: (type: string, fn: (e: unknown) => void) => {
        const list = listeners.get(type) ?? [];
        listeners.set(
          type,
          list.filter((f) => f !== fn),
        );
      },
      dispatchEvent: (ev: string | { type: string }) => {
        const type = typeof ev === "string" ? ev : ev.type;
        const payload = typeof ev === "string" ? { type } : ev;
        for (const fn of listeners.get(type) ?? []) {
          fn(payload);
        }
        return true;
      },
      focus: vi.fn(() => {
        doc.activeElement = el;
      }),
      showModal: () => {
        el.open = true;
      },
      close: () => {
        el.open = false;
        el.dispatchEvent({ type: "close" });
      },
      querySelector: (sel: string): StubElement | null => {
        const attrMatch = /\[([^=\]]+)="([^"]+)"\]/.exec(sel);
        if (attrMatch) {
          const k = attrMatch[1];
          const v = attrMatch[2];
          if (k && v) {
            if (elAttrs.get(k) === v) return el;
            const marker = `${k}="${v}"`;
            if (el.innerHTML.includes(marker)) {
              const proxy = makeEl("div");
              proxy.setAttribute(k, v);
              return proxy;
            }
          }
        }
        for (const child of el.children) {
          const found = child.querySelector(sel);
          if (found) return found;
        }
        return null;
      },
      querySelectorAll: () => [],
      contains: (other: unknown) => el === other || el.children.includes(other as StubElement),
    };
    return el;
  }

  const doc: StubDocument = {
    activeElement: null,
    documentElement: {
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      style: {
        setProperty: (k: string, v: string) => styleMap.set(k, v),
        getPropertyValue: (k: string) => styleMap.get(k) ?? "",
      },
    },
    createElement: (tag: string) => makeEl(tag),
  };

  return { doc, root: makeEl("div"), attrs, styleMap };
}

describe("Pod D — Anti-SaaS Title, planFit 16:9 Clamp, Gauntlet Gating, Focus Return & Gamepad Nav", () => {
  it("clamps ultrawide 5120x1440 HUD safe zone to [1280, 0, 2560, 1440] and passes Deck >=12px font floor", () => {
    const safe = computeSafeZoneRect(5120, 1440);
    expect(safe.clamped).toBe(true);
    expect(safe.rect).toEqual([1280, 0, 2560, 1440]);

    const deckFit = planFit({ viewportW: 1280, viewportH: 800, uiScale: 1 });
    expect(deckFit.fit).toBe(1);
    const fontCheck = checkDeckFontFloor({
      baseFontPx: 12,
      fit: deckFit.fit,
      uiScale: 1,
      textScale: 1,
    });
    expect(fontCheck.passesRecommended).toBe(true);
    expect(fontCheck.effectivePx).toBe(12);
  });

  it("allows Solo Online & Quick-Match Gauntlet launch with players.length >= 1 while FFA keeps >= 2", () => {
    const baseParams = {
      profile: makeTestProfile(),
      selection: {
        theme: "emerald_spire" as const,
        gameMode: "gauntlet" as const,
        botCount: 1,
        bonusGadget: null,
        startingLoadout: ["gale_mortar" as const],
        joinCodeInput: "",
      },
      flags: {
        stagingOpen: true,
        selectedTitleMode: "online" as const,
        rulesExpanded: false,
        multiplayerOpen: true,
        shopOpen: false,
        loadoutOpen: false,
        publicRooms: [],
        publicRoomsError: null,
        multiplayerError: null,
        warmupStatus: { state: "ready" as const, detail: "Ready" },
        dailyPuzzle: buildDailySiegePuzzle("2026-12-22", "Captain"),
      },
      getSpeciesPortraitUrl: () => "/portraits/mole.png",
      gadgetAccents: STUB_ACCENTS,
      gadgetConciseEffect: STUB_EFFECTS,
    };

    const soloGauntlet = renderLobbyBladeHtml({
      ...baseParams,
      onlineLobby: {
        mode: "online",
        roomCode: "GNT1",
        playerId: "p1",
        hostId: "p1",
        gameMode: "gauntlet",
        theme: "emerald_spire",
        mapScale: "auto",
        maxRounds: 5,
        botCount: 1,
        botDifficulty: "tactical",
        isPublic: false,
        connected: true,
        error: null,
        bonusGadget: null,
        players: [
          {
            id: "p1",
            name: "SoloHost",
            species: "mole",
            team: 0,
            color: "#f97316",
            isBot: false,
            connected: true,
            ready: true,
          },
        ],
      },
    });
    expect(soloGauntlet.html).toContain("Launch Match (1)");
    expect(soloGauntlet.html).not.toMatch(/data-action="start-online"[^>]*disabled/);

    const soloFfa = renderLobbyBladeHtml({
      ...baseParams,
      onlineLobby: {
        mode: "online",
        roomCode: "FFA1",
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
            name: "SoloHost",
            species: "mole",
            team: 0,
            color: "#f97316",
            isBot: false,
            connected: true,
            ready: true,
          },
        ],
      },
    });
    expect(soloFfa.html).toContain("Need 2+ Players (1)");
    expect(soloFfa.html).toMatch(/data-action="start-online"[^>]*disabled/);
  });

  it("gates Gauntlet Advance strictly to host + pendingDrafts === 0, renders 4-Island strip, and updates Boss HUD in-place", () => {
    const { doc, root } = createDomStub();
    const topParent = doc.createElement("div");
    const gameParent = doc.createElement("div");
    root.appendChild(topParent);
    root.appendChild(gameParent);

    const gauntletHud = new GauntletHudController(
      topParent as unknown as HTMLElement,
      gameParent as unknown as HTMLElement,
    );
    const state = {
      seed: 1,
      theme: "emerald_spire",
      mode: "gauntlet",
      mapScale: "duel",
      phase: "ROUND_DRAFT",
      phaseTimeRemainingSec: 15,
      round: 1,
      maxRounds: 5,
      turnNumber: 1,
      activePlayerId: "p1",
      wind: { x: 0, y: 0, z: 0 },
      waterLevel: -6,
      critters: [],
      pods: [],
      hazards: [],
      pendingDrafts: [{ playerId: "p2", choices: [] }],
      roundScores: [],
      winnerId: null,
      winnerTeam: null,
      gauntlet: {
        stageIndex: 2,
        maxStages: 4,
        stageTitle: "Coral Bastion",
        runComplete: false,
        persistentCoins: { p1: 90 },
        persistentMutations: {},
      },
      boss: {
        id: "boss-1",
        name: "Ironback Dreadnought",
        hp: 300,
        maxHp: 300,
        phase: 1,
        alive: true,
        vulnerable: false,
        leftTurretHp: 80,
        leftTurretMaxHp: 80,
        rightTurretHp: 80,
        rightTurretMaxHp: 80,
        telegraphs: [],
      },
    } as unknown as MatchState;

    gauntletHud.update(state, null, {
      gauntletStageCleared: true,
      isHost: true,
    });
    expect(topParent.children[0]?.innerHTML).toContain('data-arch-stage="4"');
    expect(gameParent.children[0]?.innerHTML).not.toContain('data-action="gauntlet-advance"');

    state.pendingDrafts = [];
    gauntletHud.update(state, null, {
      gauntletStageCleared: true,
      isHost: false,
    });
    expect(gameParent.children[0]?.innerHTML).not.toContain('data-action="gauntlet-advance"');

    gauntletHud.update(state, null, {
      gauntletStageCleared: true,
      isHost: true,
    });
    expect(gameParent.children[0]?.innerHTML).toContain('data-action="gauntlet-advance"');

    const bossHudEl = topParent.children[1];
    expect(bossHudEl).toBeDefined();
    if (bossHudEl && state.boss) {
      const initialHtmlRef = bossHudEl.innerHTML;
      expect(initialHtmlRef).toContain('data-ref="boss-hp-trail"');
      state.boss.hp = 180;
      gauntletHud.update(state, null, { isHost: true });
      expect(bossHudEl.innerHTML).toBe(initialHtmlRef);
    }

    gauntletHud.dispose();
  });

  it("hot-swaps selected hero in LobbyShowcaseController without rigSync.clear() and honors reducedMotion + swoop", () => {
    const world = new SdfWorld(4242, "emerald_spire", "duel");
    const rigSync = new CritterRigSync(new THREE.Scene());
    const clearSpy = vi.spyOn(rigSync, "clear");
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 200);
    const services: LobbyShowcaseServices = {
      getWorld: () => world,
      setWorld: () => {},
      getThemeSunDirection: () => new THREE.Vector3(0.5, 0.8, 0.3),
      worldScene: {
        configureForWorldSize: () => {},
        setTheme: () => {},
        setSunDirection: () => {},
        setWind: () => {},
        setLobbyHeroSpotlight: () => {},
        setLobbyDioramaFocus: () => {},
      } as unknown as LobbyShowcaseServices["worldScene"],
      terrainRenderer: {
        setTheme: () => {},
        setSunDirection: () => {},
        rebuildFromWorld: () => {},
        update: () => {},
      } as unknown as LobbyShowcaseServices["terrainRenderer"],
      environmentProps: {
        setSunDirection: () => {},
        rebuild: () => {},
        syncHazards: () => {},
        updateWind: () => {},
        updateAimOcclusion: () => {},
      } as unknown as LobbyShowcaseServices["environmentProps"],
      vfx: {
        setWorldBounds: () => {},
        updateWindRibbons: () => {},
      } as unknown as LobbyShowcaseServices["vfx"],
      cameraRig: { camera: cam } as unknown as LobbyShowcaseServices["cameraRig"],
      rigSync,
      onShorelineBaked: () => {},
      onThemeApplied: () => {},
    };

    const ctrl = new LobbyShowcaseController(services);
    ctrl.spawnShowcaseCritters(makeTestProfile({ selectedSpecies: "mole" }));
    expect(clearSpy).toHaveBeenCalledTimes(1);

    ctrl.swapSelectedHero(makeTestProfile({ selectedSpecies: "badger" }));
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(rigSync.get("preview-hero")?.species).toBe("badger");

    ctrl.setReducedMotion(true);
    ctrl.startSwoopToPlay({ x: 10, y: 12, z: 14 }, { x: 0, y: 5, z: 0 });
    expect(ctrl.isSwooping()).toBe(false);
    expect(cam.position.x).toBeCloseTo(10, 3);
  });

  it("saves and restores focus on SettingsModal/CodexDialog close and exposes Backup/A11y/Audio controls", () => {
    const { doc, root } = createDomStub();
    const openerBtn = doc.createElement("button");
    doc.activeElement = openerBtn;

    const store = new SettingsStore(null, "high");
    const onExport = vi.fn(() => "CS1.TESTTOKEN");
    const settingsModal = new SettingsModal(root as unknown as HTMLElement, {
      store,
      onExportProfileCode: onExport,
    });
    settingsModal.open();
    expect(settingsModal.isOpen()).toBe(true);
    settingsModal.close();
    expect(openerBtn.focus).toHaveBeenCalled();

    const codex = new CodexDialog(root as unknown as HTMLElement);
    doc.activeElement = openerBtn;
    openerBtn.focus.mockClear();
    codex.open();
    codex.close();
    expect(openerBtn.focus).toHaveBeenCalled();

    const dialogEl = settingsModal.getDialogElement();
    expect(dialogEl.innerHTML).toContain('data-tab="backup"');
    expect(dialogEl.innerHTML).toContain('data-ref="set-reduced-motion"');
    expect(dialogEl.innerHTML).toContain('data-ref="set-ambience-vol"');
    expect(dialogEl.innerHTML).toContain('data-ref="set-dynamic-range"');
    expect(dialogEl.innerHTML).toContain('data-ref="set-subtitle-size"');

    settingsModal.dispose();
    codex.dispose();
  });

  it("polls Gamepad menu navigation (D-pad, A confirm, B back, LB/RB tabs) & new combat bindings", () => {
    const gp = new GamepadController();
    const makePad = (buttonsPressed: number[]) => ({
      id: "Xbox Wireless Controller",
      connected: true,
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 16 }, (_, idx) => ({
        pressed: buttonsPressed.includes(idx),
        value: buttonsPressed.includes(idx) ? 1 : 0,
      })),
    });

    const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    try {
      Object.defineProperty(globalThis, "navigator", {
        value: { getGamepads: () => [makePad([0, 3, 2, 8, 12])] },
        configurable: true,
      });
      const nav1 = gp.pollMenuNav(0.016);
      expect(nav1.confirmPressed).toBe(true);
      expect(nav1.navUp).toBe(true);

      const frame = gp.poll(0.016, 0.16);
      expect(frame.speciesSkillPressed).toBe(true);
      expect(frame.retreatBracePressed).toBe(true);
      expect(frame.endRetreatPressed).toBe(true);
      expect(frame.openArmoryPressed).toBe(true);

      Object.defineProperty(globalThis, "navigator", {
        value: { getGamepads: () => [makePad([0, 1, 5])] },
        configurable: true,
      });
      const nav2 = gp.pollMenuNav(0.016);
      expect(nav2.confirmPressed).toBe(false);
      expect(nav2.backPressed).toBe(true);
      expect(nav2.tabNextPressed).toBe(true);
    } finally {
      if (prevNav) {
        Object.defineProperty(globalThis, "navigator", prevNav);
      }
    }
  });

  it("exposes i18n translations and zero sub-12px font rules across all CSS files", () => {
    expect(t("title.mode.gauntlet")).toBe("ARCHIPELAGO GAUNTLET");
    expect(t("onboarding.beat.move", { key: "WASD" })).toBe("1. MOVE (WASD)");
    expect(formatNumber(1250)).toContain("1");

    const cssFiles = ["base.css", "lobby.css", "hud.css", "modals.css", "responsive.css"];
    for (const file of cssFiles) {
      const css = readFileSync(resolve(process.cwd(), `client/src/styles/${file}`), "utf8");
      const matches = [...css.matchAll(/font-size:\s*([0-9]+(?:\.[0-9]+)?)px/g)];
      for (const m of matches) {
        expect(Number(m[1])).toBeGreaterThanOrEqual(12);
      }
    }
  });
});
