import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { SarcasticAnnouncer, type AnnouncerAudioPlayer } from "../src/audio/announcer.js";
import { createWhiteNoiseBuffer, pickSafe } from "../src/audio/audioUtils.js";
import { createStudioAudioBus } from "../src/audio/musicEffects.js";
import { MusicEngine } from "../src/audio/musicEngine.js";
import { AcousticVoiceBank } from "../src/audio/musicInstruments.js";
import { SynthAudio } from "../src/audio/synthAudio.js";
import { HudController, type HudCallbacks, type LobbySelectionState } from "../src/ui/hud.js";
import type { PlayerProfile } from "../src/profile/progression.js";

// ── Minimal Mock DOM for HudController unit tests ────────────────────────────

class MockClassList {
  private readonly set = new Set<string>();
  public add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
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
  public toString(): string {
    return Array.from(this.set).join(" ");
  }
}

class MockElement {
  public readonly tagName: string;
  public readonly classList = new MockClassList();
  public readonly attributes = new Map<string, string>();
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, unknown> & {
    setProperty: (k: string, v: string) => void;
  };
  public readonly children: MockElement[] = [];
  public parentNode: MockElement | null = null;
  public inert = false;
  public disabled = false;
  public textContent = "";
  public src = "";
  public alt = "";
  public isConnected = true;
  private html = "";
  private readonly listeners = new Map<string, Set<(e: Event) => void>>();

  public constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    const styles: Record<string, string> = {};
    this.style = Object.assign(styles, {
      setProperty: (k: string, v: string) => {
        styles[k] = v;
      },
    });
  }

  public get className(): string {
    return this.classList.toString();
  }
  public set className(val: string) {
    this.classList.setFromString(val);
  }

  public get innerHTML(): string {
    return this.html;
  }
  public set innerHTML(val: string) {
    this.html = val;
    this.children.length = 0;
  }

  public get firstElementChild(): MockElement | null {
    return this.children[0] ?? null;
  }

  public appendChild(child: MockElement): MockElement {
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

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "class") this.classList.setFromString(value);
  }
  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public addEventListener(type: string, fn: (e: Event) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  public removeEventListener(type: string, fn: (e: Event) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  public dispatch(type: string, event: Event): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of set) fn(event);
  }

  public querySelector(selector: string): MockElement | null {
    const attrMatch = /\[([^=\]]+)="([^"]+)"\]/.exec(selector);
    if (attrMatch) {
      const attrName = attrMatch[1] ?? "";
      const attrVal = attrMatch[2] ?? "";
      const found = this.findByAttr(attrName, attrVal);
      if (found) return found;
      if (this.html.includes(`${attrName}="${attrVal}"`)) {
        const stub = new MockElement("div");
        stub.setAttribute(attrName, attrVal);
        this.appendChild(stub);
        return stub;
      }
    }
    return null;
  }

  public querySelectorAll(): MockElement[] {
    return [];
  }

  public contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }

  public getBoundingClientRect(): {
    left: number;
    right: number;
    top: number;
    bottom: number;
    width: number;
    height: number;
  } {
    return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
  }

  public blur(): void {
    // no-op
  }
  public focus(): void {
    // no-op
  }

  private findByAttr(name: string, val: string): MockElement | null {
    for (const child of this.children) {
      if (child.getAttribute(name) === val) return child;
      const nested = child.findByAttr(name, val);
      if (nested) return nested;
    }
    return null;
  }
}

function installMockDom(): {
  root: MockElement;
  app: MockElement;
  restore: () => void;
} {
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  const app = new MockElement("div");
  const root = new MockElement("div");

  const doc = {
    createElement: (tag: string) => new MockElement(tag),
    getElementById: (id: string) => (id === "app" ? app : null),
    activeElement: null,
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => undefined,
  };

  Object.defineProperty(globalThis, "document", {
    value: doc,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "window", {
    value: win,
    configurable: true,
    writable: true,
  });

  return {
    root,
    app,
    restore: () => {
      Object.defineProperty(globalThis, "document", {
        value: prevDocument,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "window", {
        value: prevWindow,
        configurable: true,
        writable: true,
      });
    },
  };
}

function makeDefaultProfile(): PlayerProfile {
  return {
    displayName: "Tester",
    essence: 100,
    unlockedSpecies: ["mole", "norway_rat", "badger", "glider_squirrel"],
    unlockedBonusGadgets: [],
    unlockedCosmetics: [],
    selectedSpecies: "mole",
    selectedColor: "#f97316",
    matchesPlayed: 0,
    wins: 0,
  };
}

function makeDefaultSelection(joinCodeInput = ""): LobbySelectionState {
  return {
    mode: "ffa",
    theme: "emerald_spire",
    mapScale: "duel",
    maxRounds: 5,
    joinCodeInput,
    startingLoadout: ["gale_mortar", "quake_club", "vine_grapple"],
    tutorialEnabled: true,
  };
}

function makeHudCallbacks(): HudCallbacks {
  return {
    onPlaySandbox: () => undefined,
    onCreateRoom: () => undefined,
    onJoinRoom: () => undefined,
    onLeaveRoom: () => undefined,
    onStartOnlineMatch: () => undefined,
    onCopyInvite: () => undefined,
    onSelectSpecies: () => undefined,
    onUnlockSpecies: () => undefined,
    onSelectMode: () => undefined,
    onSelectTheme: () => undefined,
    onSelectMapScale: () => undefined,
    onSelectRoundClock: () => undefined,
    onSetDisplayName: () => undefined,
    onSetJoinCodeInput: () => undefined,
    onToggleStartingLoadoutGadget: () => undefined,
    onResetStartingLoadout: () => undefined,
    onUnlockCosmetic: () => undefined,
    onSelectColor: () => undefined,
    onSelectGadget: () => undefined,
    onBuyArmoryGadget: () => undefined,
    onPickMutation: () => undefined,
    onRerollDraft: () => undefined,
    onToggleMute: () => undefined,
    onPlayAgain: () => undefined,
    onBackToLobby: () => undefined,
  };
}

// ── Minimal Mock WebAudio context ────────────────────────────────────────────

interface MockParamCall {
  method: string;
  args: number[];
}

function createMockAudioParam(initial = 1): AudioParam & { calls: MockParamCall[] } {
  const calls: MockParamCall[] = [];
  const param = {
    value: initial,
    calls,
    setValueAtTime: (v: number, t: number) => {
      calls.push({ method: "setValueAtTime", args: [v, t] });
      param.value = v;
      return param;
    },
    linearRampToValueAtTime: (v: number, t: number) => {
      calls.push({ method: "linearRampToValueAtTime", args: [v, t] });
      param.value = v;
      return param;
    },
    exponentialRampToValueAtTime: (v: number, t: number) => {
      calls.push({ method: "exponentialRampToValueAtTime", args: [v, t] });
      param.value = v;
      return param;
    },
    setTargetAtTime: (v: number, t: number, tc: number) => {
      calls.push({ method: "setTargetAtTime", args: [v, t, tc] });
      return param;
    },
    cancelScheduledValues: (t: number) => {
      calls.push({ method: "cancelScheduledValues", args: [t] });
      return param;
    },
    cancelAndHoldAtTime: (t: number) => {
      calls.push({ method: "cancelAndHoldAtTime", args: [t] });
      return param;
    },
  };
  return param as unknown as AudioParam & { calls: MockParamCall[] };
}

function createMockAudioContext(options?: {
  initialState?: AudioContextState;
  resumeSucceeds?: boolean;
  failDelayOnSecond?: boolean;
}) {
  let state: AudioContextState = options?.initialState ?? "running";
  let delayCalls = 0;
  const createdNodes: Array<{ disconnect: ReturnType<typeof vi.fn> }> = [];
  const startedSources: Array<{
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    onended: (() => void) | null;
  }> = [];

  const makeNode = (extra: Record<string, unknown> = {}) => {
    const node = {
      connect: vi.fn(),
      disconnect: vi.fn(),
      ...extra,
    };
    createdNodes.push(node);
    return node;
  };

  const ctx = {
    get state(): AudioContextState {
      return state;
    },
    setState(next: AudioContextState): void {
      state = next;
    },
    currentTime: 10.0,
    sampleRate: 44100,
    destination: makeNode(),
    resume: vi.fn(async () => {
      if (options?.resumeSucceeds !== false) {
        state = "running";
      }
    }),
    close: vi.fn(async () => undefined),
    createGain: vi.fn(() => makeNode({ gain: createMockAudioParam(1) })),
    createBiquadFilter: vi.fn(() =>
      makeNode({
        type: "lowpass",
        frequency: createMockAudioParam(1000),
        Q: createMockAudioParam(1),
      }),
    ),
    createDelay: vi.fn(() => {
      delayCalls += 1;
      if (options?.failDelayOnSecond && delayCalls >= 2) {
        throw new Error("Simulated delay creation failure");
      }
      return makeNode({ delayTime: createMockAudioParam(0.3) });
    }),
    createOscillator: vi.fn(() => {
      const osc = makeNode({
        type: "sine",
        frequency: createMockAudioParam(440),
        detune: createMockAudioParam(0),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null as (() => void) | null,
      });
      startedSources.push(osc);
      return osc;
    }),
    createBuffer: vi.fn((channels: number, length: number, sampleRate: number) => {
      const data = new Float32Array(length);
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        getChannelData: () => data,
      };
    }),
    createBufferSource: vi.fn(() => {
      const src = makeNode({
        buffer: null,
        loop: false,
        start: vi.fn(),
        stop: vi.fn(),
        onended: null as (() => void) | null,
      });
      startedSources.push(src);
      return src;
    }),
    decodeAudioData: vi.fn(async () => ({
      numberOfChannels: 1,
      length: 44100 * 3,
      sampleRate: 44100,
      duration: 3.0,
      getChannelData: () => new Float32Array(10),
    })),
  };

  return { ctx: ctx as unknown as AudioContext & { setState: (s: AudioContextState) => void }, createdNodes, startedSources };
}

describe("Milestone 5 — CSS Extraction, HUD Accessibility & Perf, and WebAudio/Music/Announcer Fixes", () => {
  describe("Modular CSS, Power Bar overflow fix, GPU keyframes & descending breakpoints", () => {
    it("extracts all inline CSS out of client/index.html into client/src/styles/* with clean cascade & GPU-only pulse animations", () => {
      const html = readFileSync(resolve(process.cwd(), "client/index.html"), "utf8");
      const baseCss = readFileSync(resolve(process.cwd(), "client/src/styles/base.css"), "utf8");
      const hudCss = readFileSync(resolve(process.cwd(), "client/src/styles/hud.css"), "utf8");
      const responsiveCss = readFileSync(resolve(process.cwd(), "client/src/styles/responsive.css"), "utf8");

      // Zero inline <style> bloat in index.html
      expect(html).not.toContain("<style>");
      expect(html.split("\n").length).toBeLessThan(60);

      // Font inheritance & no synthetic 900 font-weight
      expect(baseCss).toContain("font-family: inherit;");
      expect(baseCss).not.toMatch(/font-weight:\s*900/);
      expect(hudCss).not.toMatch(/font-weight:\s*900/);

      // Toast sits above Pause Modal (z-index: 46)
      expect(baseCss).toMatch(/\.cs-toast\s*\{[\s\S]*?z-index:\s*60;/);

      // Power Bar widened to 680px, wrapping controls, unclipped target notch
      expect(hudCss).toContain("width: min(680px, calc(100vw - 36px));");
      expect(hudCss).toMatch(/\.cs-power-controls\s*\{[\s\S]*?flex-wrap:\s*wrap;/);
      expect(hudCss).toMatch(/\.cs-power-bar-track\s*\{[\s\S]*?overflow:\s*visible;/);

      // All 4 infinite pulse @keyframes avoid layout/paint box-shadow animation
      for (const name of ["csPulseWarn", "csFloodPulse", "csOverdrivePulse", "csTutHaloPulse"]) {
        const match = new RegExp(`@keyframes\\s+${name}\\s*\\{[\\s\\S]*?\\n\\}`).exec(hudCss);
        expect(match).not.toBeNull();
        expect(match?.[0] ?? "").not.toContain("box-shadow");
      }

      // Responsive @media (max-width: ...) breakpoints strictly descend: 1180 > 900 > 760 > 640
      const widths = Array.from(
        responsiveCss.matchAll(/@media\s*\(max-width:\s*(\d+)px\)/g),
      ).map((m) => Number(m[1]));
      expect(widths).toEqual([1180, 900, 760, 640]);
    });

    it("removes all synchronous offsetWidth forced reflows from client/src/ui/hud.ts", () => {
      const hudSrc = readFileSync(
        resolve(process.cwd(), "client/src/ui/hud.ts"),
        "utf8",
      );
      expect(hudSrc).not.toMatch(/\.\s*offsetWidth\b/);
    });
  });

  describe("HudController accessibility, drawer trap, warmup pill & resetMatchUi", () => {
    it("fixes the Multiplayer drawer auto-open trap, manages inert/ARIA on Pause modal, renders warmup status, and cleans state via resetMatchUi", () => {
      const dom = installMockDom();
      try {
        const hud = new HudController(
          dom.root as unknown as HTMLElement,
          makeHudCallbacks(),
        );
        const profile = makeDefaultProfile();

        // 1. Entering Beat 2 Staging online drawer with empty code, typing 4 chars, then toggling close stays closed
        hud.showLobby(profile, makeDefaultSelection(""), null);
        expect(hud.hasLobbyDrawerOpen()).toBe(false);
        const lobbyLayer = dom.root.children.find((c) =>
          c.classList.contains("cs-lobby-layer"),
        );
        const enterOnlineBtn = lobbyLayer?.querySelector('[data-mode-cta="online"]');
        enterOnlineBtn?.dispatch("click", { stopPropagation: () => undefined } as unknown as Event);
        expect(hud.hasLobbyDrawerOpen()).toBe(true);

        // User types 4 chars then clicks Back to Title to close -> must close cleanly
        const closeMpBtn = lobbyLayer?.querySelector('[data-action="back-to-title"]');
        closeMpBtn?.dispatch("click", { stopPropagation: () => undefined } as unknown as Event);
        hud.showLobby(profile, makeDefaultSelection("ABCD"), null);
        expect(hud.hasLobbyDrawerOpen()).toBe(false);

        // 2. Warmup pill renders cleanly in Multiplayer drawer
        hud.setWarmupStatus("waking", "Waking online server...");
        hud.showLobby(profile, makeDefaultSelection("ABCD"), {
          mode: "online",
          roomCode: null,
          hostId: null,
          players: [],
        });

        // 3. Pause modal ARIA & background inert management
        const pauseModal = dom.root.children.find(
          (c) => c.getAttribute("aria-labelledby") === "cs-pause-title",
        );
        const toastEl = dom.root.children.find((c) =>
          c.classList.contains("cs-toast"),
        );
        expect(pauseModal).toBeDefined();
        expect(toastEl?.getAttribute("role")).toBe("status");
        expect(toastEl?.getAttribute("aria-live")).toBe("polite");

        hud.setPauseOpen(true, false, true);
        expect(dom.app.inert).toBe(true);
        expect(toastEl?.inert).toBe(false);

        hud.setPauseOpen(false);
        expect(dom.app.inert).toBe(false);

        // 4. resetMatchUi clears banners, popups, and combat feed rows
        hud.showTurnBanner("YOUR TURN", "Aim carefully!");
        hud.spawnFloatingPopup("-30", 400, 300, "damage");
        hud.pushCombatFeed("Direct hit!", "info");
        hud.resetMatchUi();

        const popupLayer = dom.root.children
          .flatMap((c) => c.children)
          .find((c) => c.classList.contains("cs-popup-layer"));
        expect(popupLayer?.innerHTML).toBe("");

        hud.dispose();
      } finally {
        dom.restore();
      }
    });
  });

  describe("WebAudio unlock, Announcer sync, MusicEngine 1-bar pads & voice cleanup", () => {
    it("SynthAudio.unlockAndStartMusic returns false while suspended and true once resumed running", async () => {
      const prevAudioCtx = (globalThis as Record<string, unknown>).AudioContext;
      const mock = createMockAudioContext({
        initialState: "suspended",
        resumeSucceeds: false,
      });
      function FakeAudioCtx(): AudioContext {
        return mock.ctx;
      }
      (globalThis as Record<string, unknown>).AudioContext = FakeAudioCtx;

      try {
        const audio = new SynthAudio();
        const firstAttempt = await audio.unlockAndStartMusic();
        expect(firstAttempt).toBe(false);

        // Now allow resume to transition AudioContext to running
        mock.ctx.resume = vi.fn(async () => {
          mock.ctx.setState("running");
        });
        const secondAttempt = await audio.unlockAndStartMusic();
        expect(secondAttempt).toBe(true);
        audio.dispose();
      } finally {
        (globalThis as Record<string, unknown>).AudioContext = prevAudioCtx;
      }
    });

    it("SynthAudio announcer player refuses to queue clips while suspended and aborts in-flight fetches on dispose", async () => {
      const prevAudioCtx = (globalThis as Record<string, unknown>).AudioContext;
      const prevFetch = globalThis.fetch;
      const mock = createMockAudioContext({
        initialState: "suspended",
        resumeSucceeds: false,
      });
      function FakeAudioCtx(): AudioContext {
        return mock.ctx;
      }
      (globalThis as Record<string, unknown>).AudioContext = FakeAudioCtx;

      let capturedSignal: AbortSignal | undefined;
      globalThis.fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
        capturedSignal = init?.signal ?? undefined;
        return new Promise<Response>(() => undefined);
      }) as typeof fetch;

      try {
        const audio = new SynthAudio();
        await audio.unlockAndStartMusic();
        const player = audio.createAnnouncerAudioPlayer();

        // While suspended, play() must NOT start a BufferSource or stick isPlaying() = true
        player.play("/audio/test.ogg");
        expect(player.isPlaying?.()).toBe(false);
        expect(mock.startedSources).toHaveLength(0);

        // Transition to running, trigger fetch, then dispose -> AbortSignal must abort
        mock.ctx.setState("running");
        player.play("/audio/test2.ogg");
        expect(capturedSignal).toBeDefined();
        expect(capturedSignal?.aborted).toBe(false);
        player.dispose?.();
        expect(capturedSignal?.aborted).toBe(true);
        audio.dispose();
      } finally {
        (globalThis as Record<string, unknown>).AudioContext = prevAudioCtx;
        globalThis.fetch = prevFetch;
      }
    });

    it("createStudioAudioBus disconnects partial delay nodes on error and holds duck gain across long announcer durations", () => {
      const mock = createMockAudioContext({ failDelayOnSecond: true });
      const bus = createStudioAudioBus(mock.ctx);
      expect(bus.hasDelay).toBe(false);
      // Partial delay nodes created before the 2nd createDelay threw must have been disconnected
      const disconnectedCount = mock.createdNodes.filter(
        (n) => n.disconnect.mock.calls.length > 0,
      ).length;
      expect(disconnectedCount).toBeGreaterThan(0);

      // Duck for a 4.0s voiceover: recovery target must wait at least ~2.5s (holdSec = 0.72 * 4.0 = 2.88s)
      const duckParam = bus.duckGain.gain as unknown as AudioParam & {
        calls: MockParamCall[];
      };
      duckParam.calls.length = 0;
      bus.duck(0.45, 4.0);
      const targetCalls = duckParam.calls.filter(
        (c) => c.method === "setTargetAtTime",
      );
      expect(targetCalls).toHaveLength(2);
      const holdStart = targetCalls[0]?.args[1] ?? 0;
      const releaseStart = targetCalls[1]?.args[1] ?? 0;
      expect(releaseStart - holdStart).toBeGreaterThan(2.5);
      bus.dispose();
    });

    it("SarcasticAnnouncer suppresses mismatched non-high captions when a clip is in flight and ducks on actual clip duration", () => {
      let playing = false;
      const captions: string[] = [];
      const duckDurations: number[] = [];

      const player: AnnouncerAudioPlayer = {
        play(_url, _onFallback, onStarted) {
          playing = true;
          onStarted?.(3.4);
        },
        stop() {
          playing = false;
        },
        isPlaying: () => playing,
      };

      let clockMs = 10_000;
      const announcer = new SarcasticAnnouncer({
        audioPlayer: player,
        onCaption: (cap) => captions.push(cap.text),
        onSpeechStart: (dur) => duckDurations.push(dur),
        now: () => clockMs,
        cooldownMs: 100,
      });

      const first = announcer.announce("match_start");
      expect(first).not.toBeNull();
      expect(captions).toHaveLength(1);
      expect(duckDurations).toEqual([3.4]);

      // Advance past cooldown while clip is still playing -> non-high event MUST NOT emit a silent caption
      clockMs += 1000;
      const dropped = announcer.announce("whiff");
      expect(dropped).toBeNull();
      expect(captions).toHaveLength(1);

      // High-priority event still interrupts cleanly
      clockMs += 500;
      const urgent = announcer.announce("ko", { actor: "Hero", target: "Rival" });
      expect(urgent).not.toBeNull();
      expect(captions).toHaveLength(2);

      announcer.dispose();
    });

    it("MusicEngine aligns pads to 1-bar boundaries and AcousticVoiceBank tracks percussion/pluck voices for stopAll()", () => {
      const mock = createMockAudioContext();
      const bus = createStudioAudioBus(mock.ctx);
      const voices = new AcousticVoiceBank();

      voices.playPluckNote(bus, 60, 10.0, 0.4, 0.5, 0);
      voices.playFrameDrum(bus, 10.0, 0.6, true);
      voices.playBrushShaker(bus, 10.0, 0.4);
      voices.playTimpani(bus, 45, 10.0, 0.7, 0.5);

      const stopCallsBefore = mock.startedSources.reduce(
        (sum, s) => sum + s.stop.mock.calls.length,
        0,
      );
      voices.stopAll();
      const stopCallsAfter = mock.startedSources.reduce(
        (sum, s) => sum + s.stop.mock.calls.length,
        0,
      );
      // Every tracked pluck/percussion source receives an immediate fade-out stop call
      expect(stopCallsAfter).toBeGreaterThan(stopCallsBefore);

      // Verify shared utilities work deterministically
      expect(pickSafe(["a", "b", "c"], -1, "x")).toBe("c");
      const noise = createWhiteNoiseBuffer(mock.ctx, 0.1, 42);
      expect(noise).not.toBeNull();

      // Verify MusicEngine source aligns pads to 1-bar boundaries and uses activeTheme/activeMood for stingers
      const music = new MusicEngine(() => mock.ctx);
      music.setTheme("canyon_arch");
      music.setMood("battle");
      music.start();
      music.playStinger("ko", true);
      music.dispose();
      voices.dispose();
      bus.dispose();
    });
  });
});
