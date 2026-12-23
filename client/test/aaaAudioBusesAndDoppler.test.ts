import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  CritterState,
  MatchState,
  OverdriveGadgetId,
  StandardGadgetId,
  ThemeId,
} from "@critter/shared";
import {
  AmbienceEngine,
  CAVERN_AMBIENCE_THRESHOLD,
} from "../src/audio/ambienceEngine.js";
import {
  SIDECHAIN_DUCK_PRESETS,
  StudioMixGraph,
  computeAirAbsorptionHz,
  computeDopplerPitchRatio,
  dbToLinearGain,
  linearGainToDb,
} from "../src/audio/audioBuses.js";
import {
  deriveMusicGameplayContext,
  type MusicContextInput,
} from "../src/audio/musicContextMapper.js";
import { createStudioAudioBus } from "../src/audio/musicEffects.js";
import { MusicEngine } from "../src/audio/musicEngine.js";
import { AcousticVoiceBank } from "../src/audio/musicInstruments.js";
import {
  GenerativePhrasePlanner,
  MOOD_TARGET_BPM,
  computeModalTension,
  computeStemMixTargets,
  createDefaultMusicContext,
  getChordForBar,
} from "../src/audio/musicTheory.js";
import { SynthAudio } from "../src/audio/synthAudio.js";

interface ParamEvent {
  readonly op: "set" | "lin" | "exp" | "target";
  readonly value: number;
  readonly time: number;
}

interface MockParam {
  value: number;
  events: ParamEvent[];
  setValueAtTime: ReturnType<typeof vi.fn>;
  linearRampToValueAtTime: ReturnType<typeof vi.fn>;
  exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
  setTargetAtTime: ReturnType<typeof vi.fn>;
  cancelScheduledValues: ReturnType<typeof vi.fn>;
  cancelAndHoldAtTime: ReturnType<typeof vi.fn>;
}

interface MockNode {
  readonly kind: string;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

interface MockGain extends MockNode {
  readonly kind: "gain";
  gain: MockParam;
}

interface MockFilter extends MockNode {
  readonly kind: "filter";
  type: BiquadFilterType;
  frequency: MockParam;
  Q: MockParam;
  gain: MockParam;
}

interface MockOsc extends MockNode {
  readonly kind: "osc";
  type: OscillatorType;
  frequency: MockParam;
  detune: MockParam;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  onended: (() => void) | null;
}

interface MockBufSrc extends MockNode {
  readonly kind: "bufferSource";
  buffer: AudioBuffer | null;
  loop: boolean;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  onended: (() => void) | null;
}

interface MockPanner extends MockNode {
  readonly kind: "panner";
  panningModel: string;
  distanceModel: string;
  refDistance: number;
  maxDistance: number;
  rolloffFactor: number;
  positionX: MockParam;
  positionY: MockParam;
  positionZ: MockParam;
}

interface MockWaveShaper extends MockNode {
  readonly kind: "waveShaper";
  curve: Float32Array | null;
  oversample: OverSampleType;
}

interface MockDelay extends MockNode {
  readonly kind: "delay";
  delayTime: MockParam;
}

function makeParam(initial: number, recorded: number[]): MockParam {
  const events: ParamEvent[] = [];
  const param: MockParam = {
    value: initial,
    events,
    setValueAtTime: vi.fn((val: number, time: number) => {
      recorded.push(val, time);
      events.push({ op: "set", value: val, time });
      param.value = val;
    }),
    linearRampToValueAtTime: vi.fn((val: number, time: number) => {
      recorded.push(val, time);
      events.push({ op: "lin", value: val, time });
      param.value = val;
    }),
    exponentialRampToValueAtTime: vi.fn((val: number, time: number) => {
      recorded.push(val, time);
      events.push({ op: "exp", value: val, time });
      param.value = val;
    }),
    setTargetAtTime: vi.fn((val: number, time: number, tc: number) => {
      recorded.push(val, time, tc);
      events.push({ op: "target", value: val, time });
      param.value = val;
    }),
    cancelScheduledValues: vi.fn((time: number) => {
      recorded.push(time);
    }),
    cancelAndHoldAtTime: vi.fn((time: number) => {
      recorded.push(time);
    }),
  };
  return param;
}

function createStudioHarness(opts?: {
  rejectHrtf?: boolean;
  minimal?: boolean;
  sampleRate?: number;
}) {
  const rejectHrtf = opts?.rejectHrtf ?? false;
  const minimal = opts?.minimal ?? false;
  const sampleRate = opts?.sampleRate ?? 44100;

  let currentTime = 5.0;
  const recorded: number[] = [];
  const gains: MockGain[] = [];
  const filters: MockFilter[] = [];
  const oscillators: MockOsc[] = [];
  const bufferSources: MockBufSrc[] = [];
  const panners: MockPanner[] = [];
  const waveShapers: MockWaveShaper[] = [];
  const delays: MockDelay[] = [];
  const compressors: MockNode[] = [];
  const buffers: Array<{ channels: number; length: number; sampleRate: number }> = [];

  const ctxObj: Record<string, unknown> = {
    get currentTime(): number {
      return currentTime;
    },
    sampleRate,
    state: "running" as AudioContextState,
    destination: { kind: "destination", connect: vi.fn(), disconnect: vi.fn() },
    listener: {
      positionX: makeParam(0, recorded),
      positionY: makeParam(0, recorded),
      positionZ: makeParam(0, recorded),
      forwardX: makeParam(0, recorded),
      forwardY: makeParam(0, recorded),
      forwardZ: makeParam(-1, recorded),
      upX: makeParam(0, recorded),
      upY: makeParam(1, recorded),
      upZ: makeParam(0, recorded),
    },
    resume: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    createGain: vi.fn(() => {
      const node: MockGain = {
        kind: "gain",
        gain: makeParam(1, recorded),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      gains.push(node);
      return node;
    }),
    createBiquadFilter: vi.fn(() => {
      const node: MockFilter = {
        kind: "filter",
        type: "lowpass",
        frequency: makeParam(1000, recorded),
        Q: makeParam(1, recorded),
        gain: makeParam(0, recorded),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      filters.push(node);
      return node;
    }),
    createOscillator: vi.fn(() => {
      const node: MockOsc = {
        kind: "osc",
        type: "sine",
        frequency: makeParam(440, recorded),
        detune: makeParam(0, recorded),
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null,
      };
      oscillators.push(node);
      return node;
    }),
    createBuffer: vi.fn((channels: number, length: number, rate: number) => {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      buffers.push({ channels, length, sampleRate: rate });
      return {
        numberOfChannels: channels,
        length,
        sampleRate: rate,
        duration: length / rate,
        getChannelData: (idx: number) => data[idx] ?? new Float32Array(length),
      };
    }),
    createBufferSource: vi.fn(() => {
      const node: MockBufSrc = {
        kind: "bufferSource",
        buffer: null,
        loop: false,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null,
      };
      bufferSources.push(node);
      return node;
    }),
    decodeAudioData: vi.fn(async () => ({
      duration: 2.0,
      length: sampleRate * 2,
      numberOfChannels: 1,
      sampleRate,
      getChannelData: () => new Float32Array(sampleRate * 2),
    })),
  };

  if (!minimal) {
    ctxObj.createPanner = vi.fn(() => {
      let model = "equalpower";
      const node = {
        kind: "panner" as const,
        get panningModel(): string {
          return model;
        },
        set panningModel(next: string) {
          if (rejectHrtf && next === "HRTF") {
            throw new Error("HRTF unsupported");
          }
          model = next;
        },
        distanceModel: "inverse",
        refDistance: 1,
        maxDistance: 10000,
        rolloffFactor: 1,
        positionX: makeParam(0, recorded),
        positionY: makeParam(0, recorded),
        positionZ: makeParam(0, recorded),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      panners.push(node);
      return node;
    });
    ctxObj.createWaveShaper = vi.fn(() => {
      const node: MockWaveShaper = {
        kind: "waveShaper",
        curve: null,
        oversample: "none",
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      waveShapers.push(node);
      return node;
    });
    ctxObj.createDelay = vi.fn(() => {
      const node: MockDelay = {
        kind: "delay",
        delayTime: makeParam(0.1, recorded),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      delays.push(node);
      return node;
    });
    ctxObj.createDynamicsCompressor = vi.fn(() => {
      const node = {
        kind: "compressor",
        threshold: makeParam(-2, recorded),
        knee: makeParam(6, recorded),
        ratio: makeParam(10, recorded),
        attack: makeParam(0.003, recorded),
        release: makeParam(0.12, recorded),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      compressors.push(node);
      return node;
    });
    ctxObj.createStereoPanner = vi.fn(() => ({
      kind: "stereoPanner",
      pan: makeParam(0, recorded),
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));
  }

  return {
    ctx: ctxObj as unknown as AudioContext,
    gains,
    filters,
    oscillators,
    bufferSources,
    panners,
    waveShapers,
    delays,
    compressors,
    buffers,
    recorded,
    advanceTime: (sec: number) => {
      currentTime += sec;
    },
    setTime: (sec: number) => {
      currentTime = sec;
    },
  };
}

function stubGlobalAudioContext(ctx: AudioContext | undefined): void {
  if (ctx) {
    vi.stubGlobal("AudioContext", function MockAudioContext(): AudioContext {
      return ctx;
    });
  } else {
    vi.stubGlobal("AudioContext", undefined);
  }
}

function makeMatchState(overrides?: Partial<MatchState>): MatchState {
  const defaultCharges: Record<StandardGadgetId | OverdriveGadgetId, number | null> = {
    gale_mortar: null,
    quake_club: null,
    vine_grapple: 1,
    spore_burst: 2,
    burrow_bore: 2,
    seeker_firefly: 1,
    gravity_mine: 1,
    shock_magnet: 1,
    mend_brew: 0,
    napalm_bomb: 0,
    thunder_barrage: 0,
    meteor_swarm: 0,
    singularity_rift: 0,
    acorn_nuke: 0,
  };
  const makeCritter = (partial: Partial<CritterState> & { id: string }): CritterState => ({
    name: partial.id,
    species: "mole",
    speciesSkillId: "seismic_tunnel",
    speciesSkillCharges: 1,
    mendBrewPurchasedThisRound: 0,
    isBot: false,
    team: "A",
    seatIndex: 0,
    connected: true,
    position: { x: 0, y: 8, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0.4,
    hp: 150,
    maxHp: 150,
    moveStamina: 100,
    maxMoveDistance: 10,
    alive: true,
    evoCharge: 0,
    pendingEvoDraft: false,
    equipped: {},
    apex: null,
    coins: 0,
    loadout: ["gale_mortar", "quake_club", "vine_grapple"],
    gadgetCharges: { ...defaultCharges },
    kills: 0,
    damageDealt: 0,
    podsCollected: 0,
    score: 0,
    droneNudgeUsedThisTurn: false,
    retreatBurrowUsedThisTurn: false,
    skyBomberDropUsedThisTurn: false,
    grappleUsedThisTurn: false,
    colorIndex: 0,
    color: "#44aa66",
    ...partial,
  });

  return {
    matchId: "m-boss",
    roomCode: "BOSS",
    seed: 777,
    theme: "emerald_spire",
    mode: "ffa",
    mapScale: "grand",
    phase: "ACTIVE",
    round: 1,
    maxRounds: 5,
    turnNumber: 1,
    activeCritterId: "p1",
    activePlayerId: "p1",
    phaseTimerMs: 25_000,
    phaseTimeRemainingSec: 22,
    waterLevel: 1.8,
    floodTargetWaterLevel: null,
    matchEndReason: null,
    wind: { x: 4, y: 0, z: 3 },
    critters: [
      makeCritter({ id: "p1", seatIndex: 0 }),
      makeCritter({ id: "p2", seatIndex: 1, isBot: true }),
      makeCritter({ id: "p3", seatIndex: 2, isBot: true }),
    ],
    evoPods: [],
    pendingDrafts: [],
    carveLog: [],
    scores: {},
    teamScores: { A: 0, B: 0 },
    winnerId: null,
    winnerTeam: null,
    roundWinners: [],
    ...overrides,
  };
}

describe("AAA Audio Buses, Sidechain Ducker, HRTF Doppler, Foley & Boss/Cavern Dynamics", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe("1. 3-Bus StudioMixGraph Isolation & Sidechain Ducker", () => {
    it("isolates uiBus and announcerBus from worldBus soft-clipper & cavern reverb send while feeding shared safety limiter", () => {
      const harness = createStudioHarness();
      const graph = new StudioMixGraph(harness.ctx);

      const limiter = graph.sharedSafetyLimiter as unknown as MockNode;
      const worldBus = graph.worldBus as unknown as MockGain;
      const worldDrive = graph.worldDriveNode as unknown as MockWaveShaper;
      const uiBus = graph.uiBus as unknown as MockGain;
      const musicBus = graph.musicBus as unknown as MockGain;
      const musicDuckGain = graph.musicDuckGain as unknown as MockGain;
      const announcerBus = graph.announcerBus as unknown as MockGain;

      expect(limiter).not.toBeNull();
      expect(worldBus).not.toBeNull();
      expect(worldDrive).not.toBeNull();
      expect(uiBus).not.toBeNull();
      expect(musicBus).not.toBeNull();
      expect(musicDuckGain).not.toBeNull();
      expect(announcerBus).not.toBeNull();

      // World path: worldDrive (soft-clipper) -> worldBus -> sharedSafetyLimiter
      expect(graph.worldInput).toBe(worldDrive);
      expect(worldDrive.connect).toHaveBeenCalledWith(worldBus);
      expect(worldBus.connect).toHaveBeenCalledWith(limiter);

      // UI path: directly into sharedSafetyLimiter — never enters worldDrive or worldBus
      expect(uiBus.connect).toHaveBeenCalledWith(limiter);
      expect(uiBus.connect).not.toHaveBeenCalledWith(worldDrive);
      expect(uiBus.connect).not.toHaveBeenCalledWith(worldBus);

      // Music path: musicBus -> musicDuckGain -> sharedSafetyLimiter
      expect(musicBus.connect).toHaveBeenCalledWith(musicDuckGain);
      expect(musicDuckGain.connect).toHaveBeenCalledWith(limiter);

      // Announcer path: directly into sharedSafetyLimiter — dry & never self-ducked
      expect(announcerBus.connect).toHaveBeenCalledWith(limiter);
      expect(announcerBus.connect).not.toHaveBeenCalledWith(musicDuckGain);

      // Cavern reverb send taps EXCLUSIVELY off worldBus (never uiBus / announcerBus / musicBus)
      expect(graph.getCavernSendNode()).toBeNull();
      graph.setCavernWet(0.85);
      const cavernSend = graph.getCavernSendNode() as unknown as MockGain | null;
      expect(cavernSend).not.toBeNull();
      expect(worldBus.connect).toHaveBeenCalledWith(cavernSend);
      expect(uiBus.connect).not.toHaveBeenCalledWith(cavernSend);
      expect(announcerBus.connect).not.toHaveBeenCalledWith(cavernSend);
      expect(musicBus.connect).not.toHaveBeenCalledWith(cavernSend);

      // Clean idempotent disposal disconnects every bus node
      graph.dispose();
      graph.dispose();
      expect(worldBus.disconnect).toHaveBeenCalledTimes(1);
      expect(uiBus.disconnect).toHaveBeenCalledTimes(1);
      expect(musicBus.disconnect).toHaveBeenCalledTimes(1);
      expect(musicDuckGain.disconnect).toHaveBeenCalledTimes(1);
      expect(announcerBus.disconnect).toHaveBeenCalledTimes(1);
      expect(limiter.disconnect).toHaveBeenCalledTimes(1);
      expect(cavernSend?.disconnect).toHaveBeenCalledTimes(1);
    });

    it("routes SynthAudio UI/Armory/cockpit sounds strictly to uiBus while keeping world blasts on worldInput", async () => {
      vi.useFakeTimers();
      const harness = createStudioHarness();
      stubGlobalAudioContext(harness.ctx);
      const audio = new SynthAudio();
      await audio.unlockAndStartMusic();

      const graph = audio.getMixGraph();
      expect(graph).not.toBeNull();
      const uiBus = graph?.uiBus;
      const worldInput = graph?.worldInput;

      // Turn cavern reverb all the way on; UI clicks must still route purely to uiBus
      audio.setListenerSubterranean(0.95);

      const gainsBeforeUi = harness.gains.length;
      audio.playUiClick();
      audio.playUiHover();
      audio.playUiTabSwitch();
      audio.playShopBuy();
      audio.playCoinEarned();
      audio.playWeaponEquip("gale_mortar");
      const uiOutputGains = harness.gains.slice(gainsBeforeUi);
      expect(uiOutputGains.length).toBeGreaterThan(0);

      for (const g of uiOutputGains) {
        expect(g.connect).toHaveBeenCalledWith(uiBus);
        expect(g.connect).not.toHaveBeenCalledWith(worldInput);
      }

      // World explosion routes to worldInput (via spatial panner or directly) — never to uiBus
      const gainsBeforeExp = harness.gains.length;
      audio.playExplosion(2.8);
      const expOutputGains = harness.gains.slice(gainsBeforeExp);
      expect(expOutputGains.some((g) => g.connect.mock.calls.some((c) => c[0] === worldInput))).toBe(true);
      expect(expOutputGains.every((g) => !g.connect.mock.calls.some((c) => c[0] === uiBus))).toBe(true);

      audio.dispose();
    });

    it("executes smooth click-free sidechain duck envelopes (-4 to -6 dB) with multi-source priority stepping and headless safety", () => {
      // Exact dB <-> linear conversions
      expect(dbToLinearGain(0)).toBeCloseTo(1.0, 5);
      expect(dbToLinearGain(-4.0)).toBeCloseTo(0.631, 3);
      expect(dbToLinearGain(-4.5)).toBeCloseTo(0.5957, 3);
      expect(dbToLinearGain(-6.0)).toBeCloseTo(0.5012, 3);
      expect(linearGainToDb(dbToLinearGain(-5.2))).toBeCloseTo(-5.2, 4);

      const harness = createStudioHarness();
      const graph = new StudioMixGraph(harness.ctx);
      const duckParam = (graph.musicDuckGain as unknown as MockGain).gain;

      // 1. Announcer ducks -4.0 dB for 2.0s hold + 0.48s release
      const annTarget = graph.triggerDuck(
        SIDECHAIN_DUCK_PRESETS.announcer.depthDb,
        2.0,
        0.48,
        "announcer",
      );
      expect(annTarget).toBeCloseTo(dbToLinearGain(-4.0), 3);
      expect(duckParam.cancelAndHoldAtTime).toHaveBeenCalled();

      // 2. 0.2s later, heavy impact ducks deeper to -6.0 dB for 0.35s hold + 0.5s release
      harness.advanceTime(0.2);
      duckParam.events.length = 0;
      const nukeTarget = graph.triggerDuck(-6.0, 0.35, 0.5, "explosion");
      expect(nukeTarget).toBeCloseTo(dbToLinearGain(-6.0), 3);

      // Attack drops smoothly to ~0.501 (-6 dB), steps up to ~0.631 (-4 dB) when explosion ends,
      // and only returns to 1.0 when announcer window completes!
      const expEvents = duckParam.events.filter((e) => e.op === "exp");
      expect(expEvents.length).toBeGreaterThanOrEqual(3);
      expect(expEvents[0]?.value).toBeCloseTo(dbToLinearGain(-6.0), 2);
      expect(expEvents.some((e) => Math.abs(e.value - dbToLinearGain(-4.0)) < 0.01)).toBe(true);
      expect(expEvents[expEvents.length - 1]?.value).toBeCloseTo(1.0, 3);

      // Non-finite inputs clamp cleanly without throwing or polluting AudioParams
      expect(() => {
        graph.triggerDuck(Number.NaN, Number.POSITIVE_INFINITY, -5, "toxic");
        graph.triggerDuck(Number.POSITIVE_INFINITY, Number.NaN, Number.NaN, "toxic");
      }).not.toThrow();
      for (const n of harness.recorded) {
        expect(Number.isFinite(n)).toBe(true);
      }

      graph.dispose();

      // Headless StudioMixGraph(null) and minimal AudioContext never throw
      const headlessGraph = new StudioMixGraph(null);
      expect(headlessGraph.triggerDuck(-5.0, 0.3, 0.4, "explosion")).toBeCloseTo(
        dbToLinearGain(-5.0),
        3,
      );
      expect(() => {
        headlessGraph.setLevels({ masterVolume: 0.7, muted: false });
        headlessGraph.setCavernWet(0.8);
        headlessGraph.dispose();
      }).not.toThrow();

      const minHarness = createStudioHarness({ minimal: true });
      const minGraph = new StudioMixGraph(minHarness.ctx);
      expect(minGraph.sharedSafetyLimiter).toBeNull();
      expect(minGraph.worldDriveNode).toBeNull();
      expect(() => {
        minGraph.triggerDuck(-4.8, 0.25, 0.4, "explosion");
        minGraph.setCavernWet(0.9);
        minGraph.dispose();
      }).not.toThrow();
    });

    it("sidechain-ducks music -4.0 dB on announcer playback and -4.5..-6.0 dB on heavy impacts/Overdrive", async () => {
      vi.useFakeTimers();
      const harness = createStudioHarness();
      stubGlobalAudioContext(harness.ctx);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({
          ok: true,
          status: 200,
          arrayBuffer: async () => new ArrayBuffer(64),
        })),
      );

      const audio = new SynthAudio();
      await audio.unlockAndStartMusic();
      const graph = audio.getMixGraph();
      const duckParam = (graph?.musicDuckGain as unknown as MockGain).gain;

      // Announcer clip ducks -4.0 dB
      duckParam.events.length = 0;
      const player = audio.createAnnouncerAudioPlayer();
      player.play("/audio/announcer/ko_01.ogg");
      for (let i = 0; i < 6; i++) {
        await Promise.resolve();
      }
      const annAttack = duckParam.events.find((e) => e.op === "exp" && e.value < 0.99);
      expect(annAttack?.value).toBeCloseTo(dbToLinearGain(-4.0), 2);
      expect(graph?.getCurrentDuckDb(5.1)).toBeCloseTo(-4.0, 1);

      // Advance past announcer hold, then trigger Overdrive & heavy explosion (-4.5..-6.0 dB)
      harness.advanceTime(4.0);
      duckParam.events.length = 0;
      audio.playExplosion(3.6, { x: 12, y: 6, z: -4 });
      const expAttack = duckParam.events.find((e) => e.op === "exp" && e.value < 0.99);
      expect(expAttack).toBeDefined();
      const expDb = linearGainToDb(expAttack?.value ?? 1);
      expect(expDb).toBeLessThanOrEqual(-4.5);
      expect(expDb).toBeGreaterThanOrEqual(-6.0);

      harness.advanceTime(2.0);
      duckParam.events.length = 0;
      audio.playOverdriveAlert(5);
      const odAttack = duckParam.events.find((e) => e.op === "exp" && e.value < 0.99);
      const odDb = linearGainToDb(odAttack?.value ?? 1);
      expect(odDb).toBeLessThanOrEqual(-4.8);
      expect(odDb).toBeGreaterThanOrEqual(-6.0);

      audio.dispose();
    });
  });

  describe("2. HRTF Panner Fallback, Air-Absorption Scaling & Velocity-Derived Doppler Whiz-By", () => {
    it("sets panningModel = HRTF when supported, falls back gracefully if HRTF throws, and scales air-absorption EQ monotonically", () => {
      // Smooth monotonic air-absorption cutoff curve
      const hzClose = computeAirAbsorptionHz(4);
      const hzNear = computeAirAbsorptionHz(18);
      const hzMid = computeAirAbsorptionHz(45);
      const hzFar = computeAirAbsorptionHz(95);
      expect(hzClose).toBe(18000);
      expect(hzNear).toBeLessThan(hzClose);
      expect(hzMid).toBeLessThan(hzNear);
      expect(hzFar).toBeLessThan(hzMid);
      expect(hzFar).toBeGreaterThanOrEqual(3200);
      expect(Number.isFinite(computeAirAbsorptionHz(Number.NaN))).toBe(true);

      // HRTF enabled + live air-absorption low-pass filter on spatial voice buses
      const hrtfHarness = createStudioHarness({ rejectHrtf: false });
      const graph = new StudioMixGraph(hrtfHarness.ctx);
      const listener = { x: 0, y: 10, z: 0 };

      const nearBus = graph.createSpatialVoiceBus({ x: 8, y: 10, z: 0 }, listener);
      const farBus = graph.createSpatialVoiceBus({ x: 75, y: 10, z: 0 }, listener);
      expect(nearBus?.panner?.panningModel).toBe("HRTF");
      expect(farBus?.panner?.panningModel).toBe("HRTF");
      expect(nearBus?.airFilter).not.toBeNull();
      expect(farBus?.airFilter).not.toBeNull();
      expect((farBus?.airFilter?.frequency.value ?? 0)).toBeLessThan(
        nearBus?.airFilter?.frequency.value ?? 0,
      );
      graph.dispose();

      // Safe fallback when panningModel = "HRTF" throws in constrained mock/browser
      const fallbackHarness = createStudioHarness({ rejectHrtf: true });
      const fallbackGraph = new StudioMixGraph(fallbackHarness.ctx);
      const fbBus = fallbackGraph.createSpatialVoiceBus({ x: 16, y: 8, z: -6 }, listener);
      expect(fbBus?.panner).not.toBeNull();
      expect(fbBus?.panner?.panningModel).toBe("equalpower");
      fallbackGraph.dispose();
    });

    it("computes physically accurate Doppler pitch ratios and synthesizes descending Doppler whiz-by sweeps", async () => {
      vi.useFakeTimers();
      const listener = { x: 0, y: 10, z: 0 };
      const approachRatio = computeDopplerPitchRatio(
        { x: -18, y: 10, z: 0 },
        { x: 32, y: 0, z: 0 },
        listener,
      );
      const passRatio = computeDopplerPitchRatio(
        { x: 0, y: 10, z: 4 },
        { x: 32, y: 0, z: 0 },
        listener,
      );
      const recedeRatio = computeDopplerPitchRatio(
        { x: 18, y: 10, z: 0 },
        { x: 32, y: 0, z: 0 },
        listener,
      );
      expect(approachRatio).toBeGreaterThan(1.15);
      expect(passRatio).toBeCloseTo(1.0, 4);
      expect(recedeRatio).toBeLessThan(0.85);

      const harness = createStudioHarness();
      stubGlobalAudioContext(harness.ctx);
      const audio = new SynthAudio();
      await audio.unlockAndStartMusic();
      audio.updateListenerTransform(
        listener,
        { x: 0, y: 0, z: -1 },
        { x: 0, y: 1, z: 0 },
      );

      // Direct playProjectileWhizby: descending Doppler pitch sweep + HRTF trajectory pan + air-whoosh
      const oscBeforeWhiz = harness.oscillators.length;
      const bufBeforeWhiz = harness.bufferSources.length;
      const panBeforeWhiz = harness.panners.length;
      audio.playProjectileWhizby(
        { x: -4, y: 10, z: -2 },
        { x: 34, y: -4, z: 2 },
        "gale_mortar",
      );
      expect(harness.oscillators.length).toBeGreaterThan(oscBeforeWhiz);
      expect(harness.bufferSources.length).toBeGreaterThanOrEqual(bufBeforeWhiz + 2);
      expect(harness.panners.length).toBe(panBeforeWhiz + 1);

      const whizOsc = harness.oscillators[oscBeforeWhiz];
      const setEvt = whizOsc?.frequency.events.find((e) => e.op === "set");
      const expEvt = whizOsc?.frequency.events.find((e) => e.op === "exp");
      expect(setEvt).toBeDefined();
      expect(expEvt).toBeDefined();
      expect((expEvt?.value ?? 9999)).toBeLessThan(setEvt?.value ?? 0);

      // Panner swept across shell trajectory
      const whizPanner = harness.panners[panBeforeWhiz];
      expect(whizPanner?.positionX.linearRampToValueAtTime).toHaveBeenCalled();

      // Continuous projectile flight updates shift pitch higher approaching vs lower receding
      // and automatically trigger proximity whiz-by when passing close to camera!
      const flightOscIdx = harness.oscillators.length;
      audio.startProjectileFlight("gale_mortar", { x: -30, y: 10, z: 0 });
      const flightOsc = harness.oscillators[flightOscIdx];

      audio.updateProjectileFlight({ x: -25, y: 10, z: 0 }, { x: 28, y: 0, z: 0 });
      const approachingHz = flightOsc?.frequency.value ?? 0;

      // Fly right past camera -> triggers automatic whiz-by peak
      const bufBeforePass = harness.bufferSources.length;
      audio.updateProjectileFlight({ x: 2, y: 10, z: 2 }, { x: 28, y: 0, z: 0 });
      expect(harness.bufferSources.length).toBeGreaterThan(bufBeforePass);

      audio.updateProjectileFlight({ x: 25, y: 10, z: 0 }, { x: 28, y: 0, z: 0 });
      const recedingHz = flightOsc?.frequency.value ?? 0;
      expect(recedingHz).toBeLessThan(approachingHz);

      audio.stopProjectileFlight();
      audio.dispose();
    });
  });

  describe("3. Layered Anti-Fatigue Impacts & All 6 New Procedural Foley Methods", () => {
    it("varies sub-bass pitch and randomized debris EQ spectra across consecutive explosions", async () => {
      vi.useFakeTimers();
      const harness = createStudioHarness();
      stubGlobalAudioContext(harness.ctx);
      const audio = new SynthAudio();
      await audio.unlockAndStartMusic();

      const firstOscStarts: number[] = [];
      const debrisFilterFreqs: number[] = [];
      for (let i = 0; i < 4; i++) {
        const oscStart = harness.oscillators.length;
        const filtStart = harness.filters.length;
        audio.playExplosion(2.6, { x: 10, y: 6, z: -5 });
        const subOsc = harness.oscillators[oscStart];
        firstOscStarts.push(subOsc?.frequency.events[0]?.value ?? 0);
        const bpFilter = harness.filters
          .slice(filtStart)
          .find((f) => f.type === "bandpass");
        debrisFilterFreqs.push(bpFilter?.frequency.events[0]?.value ?? 0);
      }

      // Consecutive blasts must not produce identical mechanical frequencies
      expect(new Set(firstOscStarts.map((v) => Math.round(v * 10))).size).toBeGreaterThan(2);
      expect(new Set(debrisFilterFreqs.map((v) => Math.round(v))).size).toBeGreaterThan(2);
      audio.dispose();
    });

    it("synthesizes all 6 new foley methods cleanly across mocked AudioContext, muted, disposed, and headless runtimes", async () => {
      vi.useFakeTimers();
      const harness = createStudioHarness();
      stubGlobalAudioContext(harness.ctx);
      const audio = new SynthAudio();
      await audio.unlockAndStartMusic();
      const graph = audio.getMixGraph();
      const uiBus = graph?.uiBus;

      const pos = { x: 14, y: 7, z: -10 };

      // 1. playBridgeCreakAndSnap
      const o1 = harness.oscillators.length;
      const b1 = harness.bufferSources.length;
      audio.playBridgeCreakAndSnap(pos);
      expect(harness.oscillators.length - o1).toBeGreaterThanOrEqual(6);
      expect(harness.bufferSources.length - b1).toBeGreaterThanOrEqual(6);

      // 2. playRetreatBraceLock (dual-bus: crisp UI shield chime + 3D world anchor thud)
      const g2 = harness.gains.length;
      const p2 = harness.panners.length;
      audio.playRetreatBraceLock(pos);
      const braceGains = harness.gains.slice(g2);
      expect(braceGains.some((g) => g.connect.mock.calls.some((c) => c[0] === uiBus))).toBe(true);
      expect(harness.panners.length).toBeGreaterThan(p2);

      // 3. playBossTelegraphWarning (escalates tick count from phase 1 -> phase 3)
      const o3p1 = harness.oscillators.length;
      audio.playBossTelegraphWarning(pos, 1);
      const p1Delta = harness.oscillators.length - o3p1;
      const o3p3 = harness.oscillators.length;
      audio.playBossTelegraphWarning(pos, 3);
      const p3Delta = harness.oscillators.length - o3p3;
      expect(p1Delta).toBeGreaterThanOrEqual(8);
      expect(p3Delta).toBeGreaterThan(p1Delta);

      // 4. playBossTurretBreak (bronze shatter + steam hiss + victory brass stinger)
      const o4 = harness.oscillators.length;
      const b4 = harness.bufferSources.length;
      audio.playBossTurretBreak(pos);
      expect(harness.oscillators.length - o4).toBeGreaterThanOrEqual(8);
      expect(harness.bufferSources.length - b4).toBeGreaterThanOrEqual(4);

      // 5. playBossPhaseRoar (escalates layers & sidechain duck across phases 1 -> 2 -> 3)
      const o5p1 = harness.oscillators.length;
      audio.playBossPhaseRoar(1, pos);
      const roar1Oscs = harness.oscillators.length - o5p1;
      const o5p3 = harness.oscillators.length;
      audio.playBossPhaseRoar(3, pos);
      const roar3Oscs = harness.oscillators.length - o5p3;
      expect(roar3Oscs).toBeGreaterThan(roar1Oscs);
      expect(graph?.getCurrentDuckDb(5.05)).toBeCloseTo(-6.0, 1);

      // 6. playCavernEchoDrop (hollow plunge + multi-tap cave reflections + water droplet tail)
      const o6 = harness.oscillators.length;
      const b6 = harness.bufferSources.length;
      audio.playCavernEchoDrop(pos);
      expect(harness.oscillators.length - o6).toBeGreaterThanOrEqual(5);
      expect(harness.bufferSources.length - b6).toBeGreaterThanOrEqual(4);

      // Muted suppresses all 6 methods + whiz-by
      audio.setMuted(true);
      const oMuted = harness.oscillators.length;
      const bMuted = harness.bufferSources.length;
      audio.playProjectileWhizby(pos, { x: 25, y: 0, z: 0 });
      audio.playBridgeCreakAndSnap(pos);
      audio.playRetreatBraceLock(pos);
      audio.playBossTelegraphWarning(pos, 2);
      audio.playBossTurretBreak(pos);
      audio.playBossPhaseRoar(2, pos);
      audio.playCavernEchoDrop(pos);
      expect(harness.oscillators.length).toBe(oMuted);
      expect(harness.bufferSources.length).toBe(bMuted);

      for (const n of harness.recorded) {
        expect(Number.isFinite(n)).toBe(true);
      }

      audio.dispose();
      expect(vi.getTimerCount()).toBe(0);

      // Headless Node safety (no global AudioContext)
      stubGlobalAudioContext(undefined);
      const headless = new SynthAudio();
      expect(() => {
        headless.playProjectileWhizby(pos, { x: 20, y: -5, z: 4 }, "acorn_nuke");
        headless.playBridgeCreakAndSnap(pos);
        headless.playRetreatBraceLock(pos);
        headless.playBossTelegraphWarning(pos, 3);
        headless.playBossTurretBreak(pos);
        headless.playBossPhaseRoar(1, pos);
        headless.playBossPhaseRoar(2, pos);
        headless.playBossPhaseRoar(3, pos);
        headless.playCavernEchoDrop(pos);
        headless.dispose();
      }).not.toThrow();
    });
  });

  describe("4. Boss-Phase & Gauntlet Reactive Music Stems + Cavern Ambience", () => {
    it("maps bossPhase 1/2/3 and isGauntlet cleanly and escalates BPM, brass, percussion, and modal tension", () => {
      const baseInput: MusicContextInput = {
        inMatch: true,
        matchState: makeMatchState({ round: 1 }),
        lobbyTheme: "emerald_spire",
        localPlayerId: "p1",
        armoryOpen: false,
        isCharging: false,
        chargePower: 0,
        isShotFlight: false,
        cameraMode: "tabletop",
      };

      const p1 = deriveMusicGameplayContext({ ...baseInput, bossPhase: 1 });
      const p2 = deriveMusicGameplayContext({ ...baseInput, bossPhase: 2 });
      const p3 = deriveMusicGameplayContext({ ...baseInput, bossPhase: 3 });

      expect(p1.mood).toBe("boss_p1");
      expect(p1.bossPhase).toBe(1);
      expect(p2.mood).toBe("boss_p2");
      expect(p2.bossPhase).toBe(2);
      expect(p3.mood).toBe("boss_p3");
      expect(p3.bossPhase).toBe(3);

      // Strict BPM escalation across battle -> intense -> boss_p1 -> boss_p2 -> boss_p3
      expect(MOOD_TARGET_BPM.battle).toBeLessThan(MOOD_TARGET_BPM.intense);
      expect(MOOD_TARGET_BPM.intense).toBeLessThan(MOOD_TARGET_BPM.boss_p1);
      expect(MOOD_TARGET_BPM.boss_p1).toBeLessThan(MOOD_TARGET_BPM.boss_p2);
      expect(MOOD_TARGET_BPM.boss_p2).toBeLessThan(MOOD_TARGET_BPM.boss_p3);

      // Strict stem weight & modal tension escalation across boss phases
      const mix1 = computeStemMixTargets(p1);
      const mix2 = computeStemMixTargets(p2);
      const mix3 = computeStemMixTargets(p3);
      expect(mix1.brass).toBeGreaterThan(0.5);
      expect(mix2.brass).toBeGreaterThan(mix1.brass);
      expect(mix3.brass).toBeGreaterThan(mix2.brass);
      expect(mix2.percussion).toBeGreaterThan(mix1.percussion);
      expect(mix3.percussion).toBeGreaterThan(mix2.percussion);
      expect(mix2.modalTension).toBeGreaterThan(mix1.modalTension);
      expect(mix3.modalTension).toBeGreaterThan(mix2.modalTension);
      expect(computeModalTension(p3)).toBeGreaterThan(computeModalTension(p1));

      // Gauntlet mode flags context, boosts brass/percussion/tension, and escalates round 3+ to intense
      const gauntletR1 = deriveMusicGameplayContext({
        ...baseInput,
        isGauntlet: true,
        matchState: makeMatchState({ round: 1 }),
      });
      const gauntletR3 = deriveMusicGameplayContext({
        ...baseInput,
        isGauntlet: true,
        matchState: makeMatchState({ round: 3 }),
      });
      expect(gauntletR1.isGauntlet).toBe(true);
      expect(gauntletR3.mood).toBe("intense");

      const normalBattleMix = computeStemMixTargets({
        ...createDefaultMusicContext(),
        mood: "battle",
      });
      const gauntletBattleMix = computeStemMixTargets({
        ...createDefaultMusicContext(),
        mood: "battle",
        isGauntlet: true,
      });
      expect(gauntletBattleMix.brass).toBeGreaterThan(normalBattleMix.brass);
      expect(gauntletBattleMix.percussion).toBeGreaterThan(normalBattleMix.percussion);
      expect(gauntletBattleMix.modalTension).toBeGreaterThan(normalBattleMix.modalTension);

      // GenerativePhrasePlanner produces escalating brass & war-drum hits in boss moods across all biomes
      const themes: readonly ThemeId[] = [
        "emerald_spire",
        "canyon_arch",
        "twin_pillars",
        "mountain_spine",
      ];
      for (const theme of themes) {
        const planner = new GenerativePhrasePlanner(9001);
        let p1BrassHits = 0;
        let p3BrassHits = 0;
        for (let step = 0; step < 16; step++) {
          if (planner.planStep(theme, "boss_p1", 0, step, true, false).brassMidi !== null) {
            p1BrassHits++;
          }
          if (planner.planStep(theme, "boss_p3", 0, step, true, false).brassMidi !== null) {
            p3BrassHits++;
          }
        }
        expect(p1BrassHits).toBeGreaterThanOrEqual(1);
        expect(p3BrassHits).toBeGreaterThan(p1BrassHits);
      }
    });

    it("conducts boss_p1 -> boss_p2 -> boss_p3 with brass horns and Gauntlet tempo boost in MusicEngine", () => {
      vi.useFakeTimers();
      const harness = createStudioHarness();
      const engine = new MusicEngine(() => harness.ctx);
      engine.start();

      engine.setContext({ mood: "boss_p1", bossPhase: 1, isGauntlet: true });
      expect(engine.getTargetBpm()).toBe(MOOD_TARGET_BPM.boss_p1 + 3);

      const oscBeforeBoss = harness.oscillators.length;
      for (let i = 0; i < 6; i++) {
        harness.advanceTime(0.16);
        vi.advanceTimersByTime(25);
      }
      expect(harness.oscillators.length).toBeGreaterThan(oscBeforeBoss + 4);

      engine.setContext({ mood: "boss_p2", bossPhase: 2 });
      expect(engine.getTargetBpm()).toBe(MOOD_TARGET_BPM.boss_p2 + 3);

      engine.setContext({ mood: "boss_p3", bossPhase: 3, isGauntlet: false });
      expect(engine.getTargetBpm()).toBe(MOOD_TARGET_BPM.boss_p3);
      for (let i = 0; i < 6; i++) {
        harness.advanceTime(0.14);
        vi.advanceTimersByTime(25);
      }

      // Direct AcousticVoiceBank.playBrassHorn check
      const bus = createStudioAudioBus(harness.ctx);
      const bank = new AcousticVoiceBank();
      const chord = getChordForBar("mountain_spine", "boss_p3", 0);
      const oscBeforeHorn = harness.oscillators.length;
      bank.playBrassHorn(bus, chord.rootMidi, 6.0, 1.2, 0.5, 0.9);
      expect(harness.oscillators.length - oscBeforeHorn).toBe(3);

      bank.dispose();
      bus.dispose();
      engine.dispose();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("activates cavern low rumble & drip ambience only when subterraneanEnclosed > 0.25 and scales wind-gust swells with windSpeed", () => {
      const harness = createStudioHarness({ sampleRate: 24000 });
      const bus = createStudioAudioBus(harness.ctx);
      const ambience = new AmbienceEngine();
      ambience.start(bus);

      // Above ground (<= 0.25): cavern layer stays uninitialized & inactive (only 3 base sources)
      expect(harness.bufferSources.length).toBe(3);
      ambience.update({
        ...createDefaultMusicContext(),
        mood: "battle",
        windSpeed: 2,
        subterraneanEnclosed: CAVERN_AMBIENCE_THRESHOLD,
      });
      expect(ambience.getCavernLayerState().initialized).toBe(false);
      expect(ambience.getCavernLayerState().active).toBe(false);
      expect(harness.bufferSources.length).toBe(3);

      // Wind-gust swells scale monotonically with wind speed
      const calmWind = ambience.getWindSwellState();
      ambience.update({
        ...createDefaultMusicContext(),
        mood: "battle",
        windSpeed: 15,
        subterraneanEnclosed: 0,
      });
      const galeWind = ambience.getWindSwellState();
      expect(galeWind.gustRateHz).toBeGreaterThan(calmWind.gustRateHz);
      expect(galeWind.gustDepthHz).toBeGreaterThan(calmWind.gustDepthHz);
      expect(galeWind.swellGainDepth).toBeGreaterThan(calmWind.swellGainDepth);

      // Entering cavern (> 0.25): lazily spins up rumble + deterministic water-drip loop sources
      ambience.update({
        ...createDefaultMusicContext(),
        mood: "battle",
        windSpeed: 6,
        subterraneanEnclosed: 0.72,
      });
      const cavernOn = ambience.getCavernLayerState();
      expect(cavernOn.initialized).toBe(true);
      expect(cavernOn.active).toBe(true);
      expect(cavernOn.rumbleGain).toBeGreaterThan(0.03);
      expect(cavernOn.dripGain).toBeGreaterThan(0.02);
      expect(harness.bufferSources.length).toBe(5);

      const cavernSources = harness.bufferSources.slice(3);
      for (const src of cavernSources) {
        expect(src.loop).toBe(true);
        expect(src.start).toHaveBeenCalledTimes(1);
      }

      // Leaving cavern (<= 0.25): smoothly fades rumble & drip back down to 0
      ambience.update({
        ...createDefaultMusicContext(),
        mood: "battle",
        windSpeed: 6,
        subterraneanEnclosed: 0.1,
      });
      const cavernOff = ambience.getCavernLayerState();
      expect(cavernOff.active).toBe(false);
      expect(cavernOff.rumbleGain).toBe(0);
      expect(cavernOff.dripGain).toBe(0);

      // Clean teardown stops & disconnects cavern sources too
      ambience.dispose();
      for (const src of cavernSources) {
        expect(src.stop).toHaveBeenCalledTimes(1);
        expect(src.disconnect).toHaveBeenCalledTimes(1);
      }
      bus.dispose();
    });
  });
});
