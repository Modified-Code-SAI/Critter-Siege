import { afterEach, describe, expect, it, vi } from "vitest";
import {
  KO_SCENARIO_IDS,
  SPECIES_SKILL_IDS,
  type CritterState,
  type MatchState,
  type OverdriveGadgetId,
  type StandardGadgetId,
  type ThemeId,
} from "@critter/shared";
import { AmbienceEngine } from "../src/audio/ambienceEngine.js";
import {
  SarcasticAnnouncer,
  type AnnouncerAudioPlayer,
  type AnnouncerCaption,
} from "../src/audio/announcer.js";
import { createSoftClipCurve, deterministicJitter } from "../src/audio/audioUtils.js";
import {
  deriveMusicGameplayContext,
  type MusicGameplayInput,
} from "../src/audio/musicContextMapper.js";
import { createStudioAudioBus } from "../src/audio/musicEffects.js";
import { MusicEngine } from "../src/audio/musicEngine.js";
import { AcousticVoiceBank } from "../src/audio/musicInstruments.js";
import {
  MOOD_TARGET_BPM,
  computeStemMixTargets,
  createDefaultMusicContext,
  getChordForBar,
} from "../src/audio/musicTheory.js";
import { SynthAudio } from "../src/audio/synthAudio.js";
import { SpeciesVoiceBank } from "../src/audio/voiceBarks.js";

interface ScheduledTargetCall {
  target: number;
  startTime: number;
  timeConstant: number;
}

interface MockParam {
  value: number;
  setTargetCalls: ScheduledTargetCall[];
  setValueAtTime: ReturnType<typeof vi.fn>;
  linearRampToValueAtTime: ReturnType<typeof vi.fn>;
  exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
  setTargetAtTime: ReturnType<typeof vi.fn>;
  cancelScheduledValues: ReturnType<typeof vi.fn>;
  cancelAndHoldAtTime: ReturnType<typeof vi.fn>;
}

interface MockNodeBase {
  kind: string;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

interface MockGainNode extends MockNodeBase {
  kind: "gain";
  gain: MockParam;
}

interface MockFilterNode extends MockNodeBase {
  kind: "filter";
  type: BiquadFilterType;
  frequency: MockParam;
  Q: MockParam;
  gain: MockParam;
}

interface MockOscNode extends MockNodeBase {
  kind: "osc";
  type: OscillatorType;
  frequency: MockParam;
  detune: MockParam;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  onended: (() => void) | null;
}

interface MockBufferSourceNode extends MockNodeBase {
  kind: "bufferSource";
  buffer: AudioBuffer | null;
  loop: boolean;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  onended: (() => void) | null;
}

interface MockPannerNode extends MockNodeBase {
  kind: "panner";
  panningModel: string;
  distanceModel: string;
  refDistance: number;
  maxDistance: number;
  rolloffFactor: number;
  positionX: MockParam;
  positionY: MockParam;
  positionZ: MockParam;
}

interface MockWaveShaperNode extends MockNodeBase {
  kind: "waveShaper";
  curve: Float32Array | null;
  oversample: OverSampleType;
}

function makeParam(initial: number): MockParam {
  const setTargetCalls: ScheduledTargetCall[] = [];
  const param: MockParam = {
    value: initial,
    setTargetCalls,
    setValueAtTime: vi.fn((val: number) => {
      param.value = val;
    }),
    linearRampToValueAtTime: vi.fn((val: number) => {
      param.value = val;
    }),
    exponentialRampToValueAtTime: vi.fn((val: number) => {
      param.value = val;
    }),
    setTargetAtTime: vi.fn((target: number, startTime: number, tc: number) => {
      setTargetCalls.push({ target, startTime, timeConstant: tc });
      param.value = target;
    }),
    cancelScheduledValues: vi.fn(),
    cancelAndHoldAtTime: vi.fn(),
  };
  return param;
}

function createFullMockAudioHarness() {
  const gains: MockGainNode[] = [];
  const filters: MockFilterNode[] = [];
  const oscillators: MockOscNode[] = [];
  const bufferSources: MockBufferSourceNode[] = [];
  const panners: MockPannerNode[] = [];
  const stereoPanners: MockNodeBase[] = [];
  const waveShapers: MockWaveShaperNode[] = [];
  const compressors: MockNodeBase[] = [];

  const ctxObj = {
    currentTime: 10.0,
    sampleRate: 44100,
    state: "running" as AudioContextState,
    destination: { kind: "destination", connect: vi.fn(), disconnect: vi.fn() },
    listener: {
      positionX: makeParam(0),
      positionY: makeParam(0),
      positionZ: makeParam(0),
      forwardX: makeParam(0),
      forwardY: makeParam(0),
      forwardZ: makeParam(-1),
      upX: makeParam(0),
      upY: makeParam(1),
      upZ: makeParam(0),
    },
    resume: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    createGain: vi.fn(() => {
      const node: MockGainNode = {
        kind: "gain",
        gain: makeParam(1),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      gains.push(node);
      return node;
    }),
    createBiquadFilter: vi.fn(() => {
      const node: MockFilterNode = {
        kind: "filter",
        type: "lowpass",
        frequency: makeParam(1000),
        Q: makeParam(1),
        gain: makeParam(0),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      filters.push(node);
      return node;
    }),
    createOscillator: vi.fn(() => {
      const node: MockOscNode = {
        kind: "osc",
        type: "sine",
        frequency: makeParam(440),
        detune: makeParam(0),
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null,
      };
      oscillators.push(node);
      return node;
    }),
    createBuffer: vi.fn((channels: number, length: number, sampleRate: number) => {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        getChannelData: (idx: number) => data[idx] ?? new Float32Array(length),
      };
    }),
    createBufferSource: vi.fn(() => {
      const node: MockBufferSourceNode = {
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
    createPanner: vi.fn(() => {
      const node: MockPannerNode = {
        kind: "panner",
        panningModel: "equalpower",
        distanceModel: "inverse",
        refDistance: 1,
        maxDistance: 10000,
        rolloffFactor: 1,
        positionX: makeParam(0),
        positionY: makeParam(0),
        positionZ: makeParam(0),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      panners.push(node);
      return node;
    }),
    createStereoPanner: vi.fn(() => {
      const node = {
        kind: "stereoPanner",
        pan: makeParam(0),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      stereoPanners.push(node);
      return node;
    }),
    createWaveShaper: vi.fn(() => {
      const node: MockWaveShaperNode = {
        kind: "waveShaper",
        curve: null,
        oversample: "none",
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      waveShapers.push(node);
      return node;
    }),
    createDynamicsCompressor: vi.fn(() => {
      const node = {
        kind: "compressor",
        threshold: makeParam(-2),
        knee: makeParam(6),
        ratio: makeParam(10),
        attack: makeParam(0.003),
        release: makeParam(0.12),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      compressors.push(node);
      return node;
    }),
    decodeAudioData: vi.fn(async () => ({
      duration: 2.2,
      length: 97020,
      numberOfChannels: 1,
      sampleRate: 44100,
      getChannelData: () => new Float32Array(97020),
    })),
  };

  return {
    ctx: ctxObj as unknown as AudioContext,
    raw: ctxObj,
    gains,
    filters,
    oscillators,
    bufferSources,
    panners,
    stereoPanners,
    waveShapers,
    compressors,
  };
}

const origAudioContext = (globalThis as Record<string, unknown>).AudioContext;

function stubAudioContext(ctx: AudioContext | undefined): void {
  if (ctx) {
    const MockCtor = function MockCtor(this: unknown): AudioContext {
      return ctx;
    };
    (globalThis as Record<string, unknown>).AudioContext = MockCtor;
  } else {
    delete (globalThis as Record<string, unknown>).AudioContext;
  }
}

function createMinimalMatchState(overrides?: Partial<MatchState>): MatchState {
  const defaultCharges: Record<
    StandardGadgetId | OverdriveGadgetId,
    number | null
  > = {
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
    matchId: "m-aaa",
    roomCode: "AAA1",
    seed: 123,
    theme: "emerald_spire",
    mode: "ffa",
    mapScale: "duel",
    phase: "ACTIVE",
    round: 2,
    maxRounds: 5,
    turnNumber: 3,
    activeCritterId: "p1",
    activePlayerId: "p1",
    phaseTimerMs: 25_000,
    phaseTimeRemainingSec: 20,
    waterLevel: 1.8,
    floodTargetWaterLevel: null,
    matchEndReason: null,
    wind: { x: 3, y: 0, z: 2 },
    critters: [
      makeCritter({
        id: "p1",
        name: "Digby",
        species: "mole",
        team: "A",
        seatIndex: 0,
        color: "#44aa66",
      }),
      makeCritter({
        id: "p2",
        name: "Pip",
        species: "norway_rat",
        speciesSkillId: "scrap_barrage",
        team: "B",
        seatIndex: 1,
        color: "#cc5544",
        isBot: true,
        position: { x: 18, y: 8, z: 0 },
        yaw: Math.PI,
      }),
    ],
    evoPods: [],
    pendingDrafts: [],
    carveLog: [],
    scores: { p1: 0, p2: 0 },
    teamScores: { A: 0, B: 0 },
    winnerId: null,
    winnerTeam: null,
    roundWinners: [],
    ...overrides,
  };
}

describe("AAA Audio Upgrade Suite", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    if (origAudioContext !== undefined) {
      (globalThis as Record<string, unknown>).AudioContext = origAudioContext;
    } else {
      delete (globalThis as Record<string, unknown>).AudioContext;
    }
  });

  describe("DSP helpers & multi-source priority ducking ledger", () => {
    it("generates monotonic odd-symmetric soft-clip curves and bounded deterministic jitter", () => {
      const curve = createSoftClipCurve(1.6, 129);
      expect(curve.length).toBe(129);
      expect(curve[0]).toBeCloseTo(-1, 4);
      expect(curve[64]).toBeCloseTo(0, 5);
      expect(curve[128]).toBeCloseTo(1, 4);
      for (let i = 1; i < curve.length; i++) {
        expect(curve[i] ?? 0).toBeGreaterThanOrEqual(curve[i - 1] ?? -2);
      }

      const samples = new Set<number>();
      for (let i = 0; i < 8; i++) {
        const j = deterministicJitter(0x12345678, i, 0.06);
        expect(Math.abs(j)).toBeLessThanOrEqual(0.06);
        samples.add(j);
      }
      expect(samples.size).toBeGreaterThan(4);
    });

    it("preserves a longer announcer duck when a shorter explosion duck overlaps and partially ducks ambience", () => {
      const harness = createFullMockAudioHarness();
      const bus = createStudioAudioBus(harness.ctx);
      const duckParam = bus.duckGain.gain as unknown as MockParam;

      // 1. Announcer begins a 4.0s duck (depth 0.32 -> 0.68) at t=10.0
      bus.duck(0.32, 4.0, "announcer");
      // 2. 0.2s later, an explosion fires a deeper 0.55s duck (depth 0.50 -> 0.50)
      harness.raw.currentTime = 10.2;
      duckParam.setTargetCalls.length = 0;
      bus.duck(0.5, 0.55, "explosion");

      // Immediate drop should hit 0.50 (max depth), step to 0.68 when explosion ends,
      // and only return to 1.0 when the announcer window expires (~12.88s).
      const targets = duckParam.setTargetCalls.map((c) => Number(c.target.toFixed(2)));
      expect(targets[0]).toBe(0.5);
      expect(targets).toContain(0.68);
      expect(targets[targets.length - 1]).toBe(1);
      const stepToAnnouncer = duckParam.setTargetCalls.find(
        (c) => Math.abs(c.target - 0.68) < 0.01,
      );
      const finalReturn = duckParam.setTargetCalls[duckParam.setTargetCalls.length - 1];
      expect(stepToAnnouncer).toBeDefined();
      expect(finalReturn).toBeDefined();
      expect((finalReturn?.startTime ?? 0)).toBeGreaterThan(
        (stepToAnnouncer?.startTime ?? 0) + 1.5,
      );

      // Ambience duck gain also dipped gently (around 1 - 0.5*0.45 = 0.775)
      const ambDuckNode = harness.gains.find((g) =>
        g.gain.setTargetCalls.some((c) => c.target > 0.7 && c.target < 0.85),
      );
      expect(ambDuckNode).toBeDefined();

      bus.dispose();
    });
  });

  describe("SynthAudio AAA contracts: flight audio, charge tension, UI/equip/turn/foley & tabletop acoustics", () => {
    it("supports full projectile flight lifecycle with Doppler pitch modulation and clean teardown", async () => {
      const harness = createFullMockAudioHarness();
      stubAudioContext(harness.ctx);
      const audio = new SynthAudio();
      await audio.unlockAndStartMusic();

      // WaveShaper soft-clipper attaches ahead of worldBus + true-peak brickwall limiter at output
      expect(harness.waveShapers.length).toBeGreaterThanOrEqual(2);
      expect(harness.waveShapers[0]?.curve).not.toBeNull();
      expect(harness.waveShapers[1]?.curve).not.toBeNull();

      const gadgets = [
        "gale_mortar",
        "spore_burst",
        "burrow_bore",
        "seeker_firefly",
        "napalm_bomb",
        "meteor_swarm",
        "singularity_rift",
        "acorn_nuke",
      ];
      for (const id of gadgets) {
        const oscBefore = harness.oscillators.length;
        audio.startProjectileFlight(id, { x: 4, y: 12, z: -6 });
        expect(harness.oscillators.length).toBeGreaterThan(oscBefore);
        const flightOsc = harness.oscillators[oscBefore];

        // Rising velocity vs plunging velocity should shift whistle frequency downward on dive
        audio.updateProjectileFlight({ x: 8, y: 18, z: -4 }, { x: 10, y: 14, z: 0 });
        const climbingHz = flightOsc?.frequency.value ?? 0;
        audio.updateProjectileFlight({ x: 16, y: 9, z: 2 }, { x: 10, y: -18, z: 0 });
        const divingHz = flightOsc?.frequency.value ?? 0;
        expect(divingHz).toBeLessThan(climbingHz);

        audio.stopProjectileFlight();
        expect(flightOsc?.stop).toHaveBeenCalled();
        flightOsc?.onended?.();
        expect(flightOsc?.disconnect).toHaveBeenCalled();
      }

      audio.dispose();
      expect(harness.waveShapers[0]?.disconnect).toHaveBeenCalled();
    });

    it("drives continuous hold-to-stretch charge tension with quartile detents and peak ticks", async () => {
      const harness = createFullMockAudioHarness();
      stubAudioContext(harness.ctx);
      const audio = new SynthAudio();
      await audio.unlockAndStartMusic();

      const oscBefore = harness.oscillators.length;
      audio.updateChargeTension(0.15, true);
      const tensionOsc = harness.oscillators[oscBefore];
      expect(tensionOsc).toBeDefined();
      const lowHz = tensionOsc?.frequency.value ?? 0;

      // Sweeping across 25% -> 50% -> 75% -> 95% rises pitch and triggers quartile detents
      audio.updateChargeTension(0.55, true);
      audio.updateChargeTension(0.96, true);
      expect((tensionOsc?.frequency.value ?? 0)).toBeGreaterThan(lowHz);
      expect(harness.oscillators.length).toBeGreaterThan(oscBefore + 1);

      audio.playChargePeakTick(true);
      audio.playChargePeakTick(false);
      audio.playChargeTick(0.75);

      // Releasing stops and cleans up continuous tension voice
      audio.updateChargeTension(0.96, false);
      expect(tensionOsc?.stop).toHaveBeenCalled();
      tensionOsc?.onended?.();
      expect(tensionOsc?.disconnect).toHaveBeenCalled();

      audio.dispose();
    });

    it("synthesizes UI hover/tab, weapon equip, turn start, footsteps, landings, spatial splashBoing & tabletop air-absorption", async () => {
      vi.useFakeTimers();
      const harness = createFullMockAudioHarness();
      stubAudioContext(harness.ctx);
      const audio = new SynthAudio();
      await audio.unlockAndStartMusic();

      // Tabletop listener far from cross-island explosion (> 24u) activates air-absorption LP + makeup gain
      audio.updateListenerTransform(
        { x: 0, y: 38, z: 48 },
        { x: 0, y: -0.6, z: -0.8 },
        { x: 0, y: 1, z: 0 },
      );
      const filtersBeforeExp = harness.filters.length;
      audio.playExplosion(2.6, { x: 20, y: 6, z: -22 });
      expect(harness.filters.length).toBeGreaterThan(filtersBeforeExp);

      // UI hover debounces rapid triggers inside 45ms
      const oscBeforeHover = harness.oscillators.length;
      audio.playUiHover();
      const afterFirstHover = harness.oscillators.length;
      expect(afterFirstHover).toBeGreaterThan(oscBeforeHover);
      audio.playUiHover();
      expect(harness.oscillators.length).toBe(afterFirstHover);
      vi.advanceTimersByTime(60);
      audio.playUiHover();
      expect(harness.oscillators.length).toBeGreaterThan(afterFirstHover);

      // Tab switch, weapon equip across archetypes, turn start, footsteps, landings, spatial splashBoing
      expect(() => {
        audio.playUiClick();
        audio.playUiTabSwitch();
        audio.playWeaponEquip("gale_mortar");
        audio.playWeaponEquip("vine_grapple");
        audio.playWeaponEquip("burrow_bore");
        audio.playWeaponEquip("seeker_firefly");
        audio.playWeaponEquip("mend_brew");
        audio.playWeaponEquip("quake_club");
        audio.playWeaponEquip("acorn_nuke");
        audio.playTurnStart(true);
        audio.playTurnStart(false);
        audio.playTurnStinger(true);
        audio.playFootstep("grass", { x: 2, y: 5, z: 3 });
        vi.advanceTimersByTime(140);
        audio.playFootstep("rock", { x: 3, y: 5, z: 4 });
        vi.advanceTimersByTime(140);
        audio.playFootstep("snow", { x: 4, y: 5, z: 5 });
        vi.advanceTimersByTime(140);
        audio.playFootstep("water", { x: 5, y: 5, z: 6 });
        audio.playLanding(11, { x: 5, y: 5, z: 6 });
        audio.playSplashBoing({ x: 10, y: 1.8, z: -8 });
        for (const scenario of KO_SCENARIO_IDS) {
          audio.playKoComedySfx(scenario, { x: 8, y: 4, z: 8 });
        }
        for (const skillId of SPECIES_SKILL_IDS) {
          audio.playSpeciesSkill(skillId, { x: 6, y: 5, z: 6 });
        }
      }).not.toThrow();

      // Headless safety for all new APIs
      audio.dispose();
      expect(vi.getTimerCount()).toBe(0);

      stubAudioContext(undefined);
      const headless = new SynthAudio();
      expect(() => {
        headless.startProjectileFlight("gale_mortar", { x: 0, y: 5, z: 0 });
        headless.updateProjectileFlight({ x: 1, y: 6, z: 0 }, { x: 5, y: -4, z: 0 });
        headless.stopProjectileFlight();
        headless.updateChargeTension(0.5, true);
        headless.updateChargeTension(0.5, false);
        headless.playChargePeakTick(true);
        headless.playUiHover();
        headless.playUiTabSwitch();
        headless.playWeaponEquip("gale_mortar");
        headless.playTurnStart(true);
        headless.playFootstep("grass", { x: 0, y: 0, z: 0 });
        headless.playLanding(8, { x: 0, y: 0, z: 0 });
        headless.playSplashBoing({ x: 0, y: 0, z: 0 });
        for (const scenario of KO_SCENARIO_IDS) {
          headless.playKoComedySfx(scenario, { x: 0, y: 0, z: 0 });
        }
        for (const skillId of SPECIES_SKILL_IDS) {
          headless.playSpeciesSkill(skillId, { x: 0, y: 0, z: 0 });
        }
        headless.dispose();
      }).not.toThrow();
    });

    it("applies broadcast vocal EQ in WebAudio announcer player when filters are supported", async () => {
      const harness = createFullMockAudioHarness();
      stubAudioContext(harness.ctx);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({
          ok: true,
          status: 200,
          arrayBuffer: async () => new ArrayBuffer(64),
        })),
      );

      const audio = new SynthAudio();
      const player = audio.createAnnouncerAudioPlayer();
      player.play("/audio/announcer/ko_01.ogg");
      for (let i = 0; i < 6; i++) {
        await Promise.resolve();
      }

      const hp = harness.filters.find((f) => f.type === "highpass" && f.frequency.value === 85);
      const presence = harness.filters.find(
        (f) => f.type === "peaking" && f.frequency.value === 3200,
      );
      expect(hp).toBeDefined();
      expect(presence).toBeDefined();

      // Stopping disconnects both vocal EQ filters cleanly
      player.stop();
      expect(hp?.disconnect).toHaveBeenCalled();
      expect(presence?.disconnect).toHaveBeenCalled();
      audio.dispose();
    });
  });

  describe("Biome-reactive Ambience, Adaptive Overdrive Music, Voice Barks & Announcer Queue", () => {
    it("differentiates ambience acoustics across all 4 biomes and runs dual incommensurate wind LFOs", () => {
      const harness = createFullMockAudioHarness();
      const bus = createStudioAudioBus(harness.ctx);
      const ambience = new AmbienceEngine();
      ambience.start(bus);

      // Dual wind LFOs (0.19 Hz + 0.073 Hz) + 1 ocean LFO (0.12 Hz) = 3 oscillators
      expect(harness.oscillators.length).toBe(3);
      expect(
        harness.oscillators.some((o) => Math.abs(o.frequency.value - 0.073) < 0.005),
      ).toBe(true);

      const themes: ThemeId[] = [
        "emerald_spire",
        "canyon_arch",
        "twin_pillars",
        "mountain_spine",
      ];
      const windFreqByTheme = new Map<ThemeId, number>();
      const windQByTheme = new Map<ThemeId, number>();
      const oceanFreqByTheme = new Map<ThemeId, number>();

      const oceanFilter = harness.filters.find((f) => f.type === "lowpass" && f.frequency.value === 330);
      const windFilter = harness.filters.find((f) => f.type === "bandpass" && f.frequency.value === 380);
      expect(oceanFilter).toBeDefined();
      expect(windFilter).toBeDefined();

      for (const theme of themes) {
        ambience.update({
          ...createDefaultMusicContext(),
          mood: "battle",
          theme,
          windSpeed: 8,
          waterLevel: 3,
        });
        windFreqByTheme.set(theme, windFilter?.frequency.value ?? 0);
        windQByTheme.set(theme, windFilter?.Q.value ?? 0);
        oceanFreqByTheme.set(theme, oceanFilter?.frequency.value ?? 0);
      }

      // Canyon Arch has stronger hollow resonance Q; Mountain Spine has higher icy wind freq; Twin Pillars brighter surf
      expect(windQByTheme.get("canyon_arch") ?? 0).toBeGreaterThan(
        windQByTheme.get("emerald_spire") ?? 0,
      );
      expect(windFreqByTheme.get("mountain_spine") ?? 0).toBeGreaterThan(
        windFreqByTheme.get("emerald_spire") ?? 0,
      );
      expect(oceanFreqByTheme.get("twin_pillars") ?? 0).toBeGreaterThan(
        oceanFreqByTheme.get("mountain_spine") ?? 0,
      );

      ambience.dispose();
      bus.dispose();
    });

    it("escalates mood, stem energy, and BPM when overdriveActive is true and cleans up voice routing nodes", () => {
      const state = createMinimalMatchState({ round: 2, overdriveGrantedRound: 2 });
      const input: MusicGameplayInput = {
        inMatch: true,
        matchState: state,
        lobbyTheme: "emerald_spire",
        localPlayerId: "p1",
        armoryOpen: false,
        isCharging: false,
        chargePower: 0,
        isShotFlight: false,
        cameraMode: "tabletop",
      };

      const derived = deriveMusicGameplayContext(input);
      expect(derived.overdriveActive).toBe(true);
      expect(derived.mood).toBe("intense");

      const normalTargets = computeStemMixTargets({
        ...createDefaultMusicContext(),
        mood: "battle",
      });
      const odTargets = computeStemMixTargets({
        ...createDefaultMusicContext(),
        mood: "battle",
        overdriveActive: true,
      });
      expect(odTargets.percussion).toBeGreaterThan(normalTargets.percussion);
      expect(odTargets.cello).toBeGreaterThan(normalTargets.cello);
      expect(odTargets.filterHz).toBeGreaterThan(normalTargets.filterHz);

      const engine = new MusicEngine();
      engine.setContext({ mood: "intense", overdriveActive: true });
      expect(engine.getTargetBpm()).toBe(MOOD_TARGET_BPM.intense + 4);
      engine.dispose();

      // AcousticVoiceBank disconnects per-note routing/panner nodes on onended
      const harness = createFullMockAudioHarness();
      const bus = createStudioAudioBus(harness.ctx);
      const bank = new AcousticVoiceBank();
      const chord = getChordForBar("emerald_spire", "intense", 0);
      const pannersBefore = harness.stereoPanners.length;
      const oscBefore = harness.oscillators.length;
      bank.playPluckNote(bus, 62, 10.0, 0.8, 0.3);
      const noteOsc = harness.oscillators[oscBefore];
      const notePanner = harness.stereoPanners[pannersBefore];
      expect(notePanner).toBeDefined();
      noteOsc?.onended?.();
      expect(notePanner?.disconnect).toHaveBeenCalled();

      // Transition fill schedules cleanly
      expect(() => bank.playTransitionFill(bus, chord, 10.1, 0.8)).not.toThrow();
      bank.dispose();
      bus.dispose();
    });

    it("adds organic jitter and turn/charge barks to SpeciesVoiceBank", () => {
      const harness = createFullMockAudioHarness();
      let nowMs = 1000;
      const bank = new SpeciesVoiceBank({ nowMs: () => nowMs });
      const dest = harness.ctx.createGain();

      expect(bank.playBark(harness.ctx, dest, null, "mole", "turn", nowMs)).toBe(true);
      nowMs += 600;
      expect(bank.playBark(harness.ctx, dest, null, "badger", "charge", nowMs)).toBe(true);
      nowMs += 600;

      const oscIdx1 = harness.oscillators.length;
      expect(bank.playBark(harness.ctx, dest, null, "norway_rat", "jump", nowMs)).toBe(true);
      const freq1 = harness.oscillators[oscIdx1]?.frequency.value ?? 0;

      nowMs += 600;
      const oscIdx2 = harness.oscillators.length;
      expect(bank.playBark(harness.ctx, dest, null, "norway_rat", "jump", nowMs)).toBe(true);
      const freq2 = harness.oscillators[oscIdx2]?.frequency.value ?? 0;

      expect(freq1).toBeGreaterThan(0);
      expect(freq2).toBeGreaterThan(0);
      expect(freq1).not.toBe(freq2);
    });

    it("defers colliding high-priority announcer callouts in a 1-slot queue while letting match_end cut immediately", () => {
      vi.useFakeTimers();
      let clockMs = 10_000;
      let playing = false;
      const captions: AnnouncerCaption[] = [];
      const playedUrls: string[] = [];
      const stopSpy = vi.fn(() => {
        playing = false;
      });
      const player: AnnouncerAudioPlayer = {
        play: vi.fn((url: string, _onFallback?: () => void, onStarted?: (dur: number) => void) => {
          playing = true;
          playedUrls.push(url);
          onStarted?.(1.0);
        }),
        stop: stopSpy,
        isPlaying: () => playing,
      };

      const announcer = new SarcasticAnnouncer({
        audioPlayer: player,
        speechSynthesis: null,
        onCaption: (c) => captions.push(c),
        now: () => clockMs,
      });

      // 1. High-priority super_weapon_fired begins playing
      const first = announcer.announce("super_weapon_fired", {
        actor: "Digby",
        gadgetId: "acorn_nuke",
      });
      expect(first).not.toBeNull();
      expect(playedUrls.length).toBe(1);

      // 2. 250ms later, high-priority ko arrives while super_weapon_fired is mid-sentence -> queued cleanly
      clockMs += 250;
      const deferred = announcer.announce("ko", {
        actor: "Digby",
        target: "Pip",
        weapon: "Acorn Nuke",
      });
      expect(deferred).toBeNull();
      expect(playedUrls.length).toBe(1);

      // 3. After the brief beat elapses, the deferred KO fires automatically
      clockMs += 800;
      vi.advanceTimersByTime(800);
      expect(playedUrls.length).toBe(2);
      expect(captions.length).toBe(2);
      expect(captions[1]?.clipId).toMatch(/^ko_/);

      // 4. Terminal match_end always cuts immediately (never deferred)
      clockMs += 150;
      const finalCap = announcer.announce("match_end", { winner: "Digby" });
      expect(finalCap).not.toBeNull();
      expect(playedUrls.length).toBe(3);

      announcer.dispose();
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
