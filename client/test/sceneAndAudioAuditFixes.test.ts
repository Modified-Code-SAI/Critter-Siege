import * as THREE from "three";
import { SdfWorld, type HazardState } from "@critter/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  anchorAndCancelParam,
  generatePinkNoiseChannel,
  getSafeCurrentTime,
  getSafeSampleRate,
  safeClamp,
} from "../src/audio/audioUtils.js";
import {
  SarcasticAnnouncer,
  getAnnouncerClipUrl,
  type SpeechSynthesisLike,
  type SpeechUtteranceLike,
} from "../src/audio/announcer.js";
import { createStudioAudioBus } from "../src/audio/musicEffects.js";
import { MusicEngine } from "../src/audio/musicEngine.js";
import { AcousticVoiceBank } from "../src/audio/musicInstruments.js";
import {
  GenerativePhrasePlanner,
  getBiomePalette,
  getChordForBar,
} from "../src/audio/musicTheory.js";
import { SynthAudio } from "../src/audio/synthAudio.js";
import { CritterRig } from "../src/scene/critterMesh.js";
import { EnvironmentProps } from "../src/scene/environmentProps.js";
import {
  clearModelCache,
  getCachedSpeciesModel,
  loadPropModel,
  loadSpeciesModel,
} from "../src/scene/modelLoader.js";
import { parseChunkKey } from "../src/scene/terrainMeshWorker.js";
import { VfxSystem } from "../src/scene/vfx.js";
import {
  blendThemeRoundColor,
  createOceanShaderMaterial,
  getThemeAtmosphere,
} from "../src/scene/worldScene.js";

interface MockParam {
  value: number;
  setValueAtTime: ReturnType<typeof vi.fn>;
  linearRampToValueAtTime: ReturnType<typeof vi.fn>;
  exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
  setTargetAtTime: ReturnType<typeof vi.fn>;
  cancelScheduledValues: ReturnType<typeof vi.fn>;
  cancelAndHoldAtTime?: ReturnType<typeof vi.fn>;
}

interface MockBufferSource {
  buffer: AudioBuffer | null;
  loop: boolean;
  onended: (() => void) | null;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

interface MockOscillator {
  type: OscillatorType;
  frequency: MockParam;
  detune: MockParam;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

function makeMockParam(initial = 1, withHold = false): MockParam {
  const param: MockParam = {
    value: initial,
    setValueAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
    linearRampToValueAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
    exponentialRampToValueAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
    setTargetAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
    cancelScheduledValues: vi.fn(),
  };
  if (withHold) {
    param.cancelAndHoldAtTime = vi.fn();
  }
  return param;
}

function createAudioContextHarness(options?: {
  withHold?: boolean;
  sampleRate?: number;
}): {
  ctx: AudioContext;
  closeSpy: ReturnType<typeof vi.fn>;
  oscillators: MockOscillator[];
  bufferSources: MockBufferSource[];
  createdBuffers: Array<{ channels: number; length: number; sampleRate: number }>;
  gains: Array<{ gain: MockParam }>;
  decodeSpy: ReturnType<typeof vi.fn>;
  advanceTime: (dt: number) => void;
} {
  let currentTime = 1.0;
  const sampleRate = options?.sampleRate ?? 44100;
  const withHold = options?.withHold ?? false;
  const closeSpy = vi.fn(() => Promise.resolve());
  const oscillators: MockOscillator[] = [];
  const bufferSources: MockBufferSource[] = [];
  const createdBuffers: Array<{ channels: number; length: number; sampleRate: number }> =
    [];
  const gains: Array<{ gain: MockParam }> = [];
  const decodeSpy = vi.fn((data: ArrayBuffer) =>
    Promise.resolve({
      duration: 1.5,
      length: Math.max(1, data.byteLength),
      numberOfChannels: 1,
      sampleRate,
      getChannelData: () => new Float32Array(Math.max(1, data.byteLength)),
    } as unknown as AudioBuffer),
  );

  const ctx = {
    get currentTime(): number {
      return currentTime;
    },
    sampleRate,
    state: "running" as AudioContextState,
    destination: { connect: vi.fn(), disconnect: vi.fn() },
    resume: vi.fn(() => Promise.resolve()),
    close: closeSpy,
    decodeAudioData: decodeSpy,
    createGain: vi.fn(() => {
      const node = {
        gain: makeMockParam(1, withHold),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      gains.push(node);
      return node;
    }),
    createBiquadFilter: vi.fn(() => ({
      type: "lowpass" as BiquadFilterType,
      frequency: makeMockParam(1000, withHold),
      Q: makeMockParam(1, withHold),
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createOscillator: vi.fn(() => {
      const osc: MockOscillator = {
        type: "sine",
        frequency: makeMockParam(440, withHold),
        detune: makeMockParam(0, withHold),
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      oscillators.push(osc);
      return osc;
    }),
    createBuffer: vi.fn((channels: number, length: number, rate: number) => {
      createdBuffers.push({ channels, length, sampleRate: rate });
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate: rate,
        duration: length / rate,
        getChannelData: (c: number) => data[c] ?? data[0] ?? new Float32Array(length),
      };
    }),
    createBufferSource: vi.fn(() => {
      const src: MockBufferSource = {
        buffer: null,
        loop: false,
        onended: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      bufferSources.push(src);
      return src;
    }),
  } as unknown as AudioContext;

  return {
    ctx,
    closeSpy,
    oscillators,
    bufferSources,
    createdBuffers,
    gains,
    decodeSpy,
    advanceTime: (dt: number) => {
      currentTime += dt;
    },
  };
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve();
  }
}

describe("Part A — Audio Audit Fixes", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("audioUtils provides safe clamping, finite context helpers, deterministic pink noise, and click-free anchorAndCancelParam", () => {
    expect(safeClamp(Number.NaN, 0, 1, 0.5)).toBe(0.5);
    expect(safeClamp(undefined, 0, 1, 0.25)).toBe(0.25);
    expect(safeClamp(5, 0, 1, 0.5)).toBe(1);

    const badCtx = {
      currentTime: Number.NaN,
      sampleRate: -1,
    } as unknown as AudioContext;
    expect(getSafeCurrentTime(badCtx)).toBe(0);
    expect(getSafeSampleRate(badCtx)).toBe(44100);

    // Deterministic pink noise channel
    const pinkA = generatePinkNoiseChannel(128, 0x123456);
    const pinkB = generatePinkNoiseChannel(128, 0x123456);
    expect(pinkA).toEqual(pinkB);

    // anchorAndCancelParam prefers cancelAndHoldAtTime when available
    const holdParam = makeMockParam(0.7, true);
    anchorAndCancelParam(holdParam as unknown as AudioParam, 2.5, 1.0);
    expect(holdParam.cancelAndHoldAtTime).toHaveBeenCalledWith(2.5);
    expect(holdParam.cancelScheduledValues).not.toHaveBeenCalled();

    // Otherwise calls cancelScheduledValues + setValueAtTime anchor
    const fallbackParam = makeMockParam(0.65, false);
    anchorAndCancelParam(fallbackParam as unknown as AudioParam, 3.0, 1.0);
    expect(fallbackParam.cancelScheduledValues).toHaveBeenCalledWith(3.0);
    expect(fallbackParam.setValueAtTime).toHaveBeenCalledWith(0.65, 3.0);
  });

  it("MusicEngine closes previously owned AudioContext on reattach to a shared context", () => {
    vi.useFakeTimers();
    const owned = createAudioContextHarness();
    const shared = createAudioContextHarness();
    let sharedCtx: AudioContext | null = null;

    vi.stubGlobal(
      "AudioContext",
      function MockOwnedAudioContext(): AudioContext {
        return owned.ctx;
      },
    );

    const engine = new MusicEngine(() => sharedCtx);
    engine.start();
    expect(owned.closeSpy).not.toHaveBeenCalled();

    // Now supply a shared context -> attachToContext closes the previously owned AudioContext
    sharedCtx = shared.ctx;
    engine.playStinger("ko");
    expect(owned.closeSpy).toHaveBeenCalledTimes(1);
    expect(shared.closeSpy).not.toHaveBeenCalled();

    engine.dispose();
  });

  it("SynthAudio guards playStinger() and setMusicMuted(false) before user gesture", () => {
    const audioCtorSpy = vi.fn();
    vi.stubGlobal("AudioContext", audioCtorSpy);
    vi.stubGlobal("navigator", {
      userActivation: { hasBeenActive: false },
    });

    const audio = new SynthAudio();
    audio.playStinger("ko");
    audio.setMusicMuted(true);
    audio.setMusicMuted(false);

    expect(audioCtorSpy).not.toHaveBeenCalled();
    audio.dispose();
  });

  it("musicEffects.duck() anchors duckGain before ramping on both hold and fallback AudioParams", () => {
    for (const withHold of [true, false]) {
      const harness = createAudioContextHarness({ withHold });
      const bus = createStudioAudioBus(harness.ctx);
      bus.duck(0.4, 0.5);

      const duckParam = bus.duckGain.gain as unknown as MockParam;
      if (withHold) {
        expect(duckParam.cancelAndHoldAtTime).toHaveBeenCalled();
      } else {
        expect(duckParam.cancelScheduledValues).toHaveBeenCalled();
        expect(duckParam.setValueAtTime).toHaveBeenCalled();
      }
      bus.dispose();
    }
  });

  it("SynthAudio allocates a 2.0s looped noise buffer so long filtered-noise SFX never truncate", () => {
    const harness = createAudioContextHarness({ sampleRate: 44100 });
    vi.stubGlobal(
      "AudioContext",
      function MockCtx(): AudioContext {
        return harness.ctx;
      },
    );

    const audio = new SynthAudio();
    audio.playFloodRumble();

    const noiseBuf = harness.createdBuffers.find(
      (b) => b.channels === 1 && b.length === 44100 * 2,
    );
    expect(noiseBuf).toBeDefined();

    const loopedNoiseSources = harness.bufferSources.filter((s) => s.loop);
    expect(loopedNoiseSources.length).toBeGreaterThanOrEqual(1);

    audio.dispose();
  });

  it("SynthAudio announcer player LRU-caps decodedBuffers at 24 entries", async () => {
    const harness = createAudioContextHarness();
    vi.stubGlobal(
      "AudioContext",
      function MockCtx(): AudioContext {
        return harness.ctx;
      },
    );
    const fetchSpy = vi.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(64)),
      } as unknown as Response),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const audio = new SynthAudio();
    const player = audio.createAnnouncerAudioPlayer();

    // Load 25 distinct clips (clip_00 .. clip_24) -> clip_00 is evicted
    for (let i = 0; i < 25; i++) {
      player.play(getAnnouncerClipUrl(`clip_${i}`, "/"));
      await flushMicrotasks();
    }
    expect(fetchSpy).toHaveBeenCalledTimes(25);
    expect(harness.decodeSpy).toHaveBeenCalledTimes(25);

    // Replaying clip_24 (MRU) hits cache -> zero extra fetch/decode
    player.play(getAnnouncerClipUrl("clip_24", "/"));
    await flushMicrotasks();
    expect(fetchSpy).toHaveBeenCalledTimes(25);
    expect(harness.decodeSpy).toHaveBeenCalledTimes(25);

    // Replaying clip_00 (evicted oldest) fetches and decodes again
    player.play(getAnnouncerClipUrl("clip_00", "/"));
    await flushMicrotasks();
    expect(fetchSpy).toHaveBeenCalledTimes(26);
    expect(harness.decodeSpy).toHaveBeenCalledTimes(26);

    audio.dispose();
  });

  it("createBrowserAudioPlayer releases HTMLAudioElements on stop()/dispose() and speakWithTts drops overlapping non-high lines", () => {
    const createdElements: Array<{
      src: string;
      preload: string;
      volume: number;
      currentTime: number;
      paused: boolean;
      ended: boolean;
      onended: (() => void) | null;
      play: ReturnType<typeof vi.fn>;
      pause: ReturnType<typeof vi.fn>;
      load: ReturnType<typeof vi.fn>;
    }> = [];

    class FakeAudioElement {
      public src: string;
      public preload = "";
      public volume = 1;
      public currentTime = 0;
      public paused = false;
      public ended = false;
      public onended: (() => void) | null = null;
      public play = vi.fn(() => Promise.resolve());
      public pause = vi.fn(() => {
        this.paused = true;
      });
      public load = vi.fn();

      public constructor(url: string) {
        this.src = url;
        createdElements.push(this);
      }
    }

    vi.stubGlobal("Audio", FakeAudioElement);

    let clockMs = 10_000;
    const browserAnnouncer = new SarcasticAnnouncer({
      now: () => clockMs,
      seed: 101,
    });

    browserAnnouncer.announce("match_start", { round: 1 });
    expect(createdElements.length).toBe(1);
    const el = createdElements[0];
    expect(el?.onended).not.toBeNull();

    browserAnnouncer.dispose();
    expect(el?.onended).toBeNull();
    expect(el?.pause).toHaveBeenCalled();
    expect(el?.src).toBe("");
    expect(el?.load).toHaveBeenCalledTimes(1);

    // Browser TTS path: non-high priority line while speechInFlight is dropped; high priority interrupts
    const spoken: SpeechUtteranceLike[] = [];
    const speakSpy = vi.fn((u: SpeechUtteranceLike) => spoken.push(u));
    const cancelSpy = vi.fn();
    const speech: SpeechSynthesisLike = {
      speak: speakSpy,
      cancel: cancelSpy,
      speaking: true,
    };

    const ttsAnnouncer = new SarcasticAnnouncer({
      speechSynthesis: speech,
      createUtterance: (text) => ({
        text,
        rate: 1,
        pitch: 1,
        volume: 1,
        voice: null,
      }),
      now: () => clockMs,
      seed: 202,
    });

    // While speech.speaking === true, a non-high line is dropped from TTS queue (still emits caption)
    const dropped = ttsAnnouncer.announce("whiff", { actor: "Diggs" });
    expect(dropped).not.toBeNull();
    expect(speakSpy).toHaveBeenCalledTimes(0);

    // High-priority KO cancels active speech and speaks immediately
    clockMs += 3000;
    const ko = ttsAnnouncer.announce("ko", { actor: "Diggs", target: "Pip" });
    expect(ko).not.toBeNull();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(speakSpy).toHaveBeenCalledTimes(1);

    ttsAnnouncer.dispose();
  });

  it("AcousticVoiceBank fades out active pads on abrupt transitions and stops all tracked voices on stopAll()", () => {
    const harness = createAudioContextHarness();
    const bus = createStudioAudioBus(harness.ctx);
    const bank = new AcousticVoiceBank();
    const chord = getChordForBar("emerald_spire", "battle", 0);

    bank.playPadChord(bus, chord.padNotes, 1.0, 4.0, 0.25);
    const padOscCount = harness.oscillators.length;
    expect(padOscCount).toBeGreaterThanOrEqual(8);

    // Fading out active pads schedules early stop on every pad oscillator
    const stopsBeforeFade = harness.oscillators.reduce(
      (sum, o) => sum + o.stop.mock.calls.length,
      0,
    );
    bank.fadeOutActivePads(0.25);
    const stopsAfterFade = harness.oscillators.reduce(
      (sum, o) => sum + o.stop.mock.calls.length,
      0,
    );
    expect(stopsAfterFade).toBe(stopsBeforeFade + padOscCount);

    // Cello + flute voices stopped cleanly by stopAll()
    const oscBeforeLong = harness.oscillators.length;
    bank.playCelloNote(bus, chord.rootMidi, 1.0, 3.0, 0.25);
    bank.playFluteNote(bus, 74, 1.0, 2.0, 0.7, null);
    const addedLongOscs = harness.oscillators.length - oscBeforeLong;
    expect(addedLongOscs).toBeGreaterThanOrEqual(5);

    const stopsBeforeStopAll = harness.oscillators.reduce(
      (sum, o) => sum + o.stop.mock.calls.length,
      0,
    );
    bank.stopAll();
    const stopsAfterStopAll = harness.oscillators.reduce(
      (sum, o) => sum + o.stop.mock.calls.length,
      0,
    );
    expect(stopsAfterStopAll).toBe(stopsBeforeStopAll + addedLongOscs);

    bank.dispose();
    bus.dispose();
  });

  it("musicTheory avoids double attenuation in planStep, prevents calm cello overlap, and fixes Lydian IV flute clashes", () => {
    // 1. No double attenuation in planStep for !isMyTurn / isShotFlight
    const plannerA = new GenerativePhrasePlanner(777);
    const plannerB = new GenerativePhrasePlanner(777);
    for (let bar = 0; bar < 4; bar++) {
      for (let step = 0; step < 16; step++) {
        const myTurn = plannerA.planStep("emerald_spire", "battle", bar, step, true, false);
        const rivalFlight = plannerB.planStep("emerald_spire", "battle", bar, step, false, true);
        expect(rivalFlight.frameDrumGain).toBe(myTurn.frameDrumGain);
        expect(rivalFlight.shakerGain).toBe(myTurn.shakerGain);
        expect(rivalFlight.timpaniGain).toBe(myTurn.timpaniGain);
        expect(rivalFlight.fluteVelocity).toBe(myTurn.fluteVelocity);
      }
    }

    // 2. Calm cello never schedules durationSteps=16 at step 0 when step 8 also has a note
    const calmPlanner = new GenerativePhrasePlanner(42);
    let sawBeat3Calm = false;
    for (let bar = 0; bar < 40; bar++) {
      const step0 = calmPlanner.planStep("emerald_spire", "lobby", bar, 0, true, false);
      const step8 = calmPlanner.planStep("emerald_spire", "lobby", bar, 8, true, false);
      if (step8.celloMidi !== null) {
        sawBeat3Calm = true;
        expect(step0.celloDurationSteps).toBe(8);
      } else {
        expect(step0.celloDurationSteps).toBe(16);
      }
    }
    expect(sawBeat3Calm).toBe(true);

    // 3. Lydian IV flute scales belong strictly to G Lydian / Bb Lydian (no b9 / +1 semitone clash above chord root)
    const pc = (midi: number): number => ((midi % 12) + 12) % 12;
    const isFlatNineClash = (note: number, root: number): boolean =>
      (((note - root) % 12) + 12) % 12 === 1;

    const gLydianPcs = new Set([7, 9, 11, 1, 2, 4, 6]);
    const gMaj7Sharp11 = getBiomePalette("emerald_spire").calmChords[4];
    expect(gMaj7Sharp11?.name).toBe("Gmaj7#11");
    for (const note of gMaj7Sharp11?.melodyScale ?? []) {
      expect(gLydianPcs.has(pc(note))).toBe(true);
      expect(isFlatNineClash(note, gMaj7Sharp11?.rootMidi ?? 43)).toBe(false);
    }

    const bbLydianPcs = new Set([10, 0, 2, 4, 5, 7, 9]);
    const bbMaj7Sharp11 = getBiomePalette("twin_pillars").calmChords[4];
    expect(bbMaj7Sharp11?.name).toBe("Bbmaj7#11");
    for (const note of bbMaj7Sharp11?.melodyScale ?? []) {
      expect(bbLydianPcs.has(pc(note))).toBe(true);
      expect(isFlatNineClash(note, bbMaj7Sharp11?.rootMidi ?? 46)).toBe(false);
    }
  });
});

describe("Part B — Scene Audit Fixes", () => {
  afterEach(() => {
    clearModelCache();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("CritterRig normalizes bodyGroup.rotation.x to 0 at backflip completion (zero 360-degree reverse-spin glitch)", () => {
    const rig = new CritterRig("mole", "#f97316", "Flipper", false);
    const bodyGroup = rig.root.getObjectByName("body_group");
    expect(bodyGroup).toBeInstanceOf(THREE.Group);

    rig.triggerBackflip();
    // Advance through the full 0.55s backflip (6 steps of 0.1s)
    for (let i = 0; i < 6; i++) {
      rig.updateAnimation(0.1, false, 0, true, 0);
    }
    // At completion rotation.x must be 0 (not -2*pi)
    expect(Math.abs(bodyGroup?.rotation.x ?? 99)).toBeLessThan(0.01);

    // Next normal frame must stay near 0, never spinning backwards toward -2*pi
    rig.updateAnimation(0.05, false, 0, true, 0);
    expect(Math.abs(bodyGroup?.rotation.x ?? 99)).toBeLessThan(0.05);

    rig.dispose();
  });

  it("CritterRig shares dropShadow/selectionHalo textures across rigs and sets hp_bar_sprite renderOrder to 10", () => {
    const fakeCtx = {
      createRadialGradient: () => ({ addColorStop: vi.fn() }),
      fillRect: vi.fn(),
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillText: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textAlign: "",
      textBaseline: "",
    };
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => fakeCtx,
      }),
    });

    const rigA = new CritterRig("badger", "#22c55e", "A", false);
    const rigB = new CritterRig("mole", "#38bdf8", "B", false);

    const shadowA = rigA.root.getObjectByName("drop_shadow") as THREE.Mesh;
    const shadowB = rigB.root.getObjectByName("drop_shadow") as THREE.Mesh;
    const haloA = rigA.root.getObjectByName("selection_halo") as THREE.Mesh;
    const haloB = rigB.root.getObjectByName("selection_halo") as THREE.Mesh;
    const hpSpriteA = rigA.root.getObjectByName("hp_bar_sprite") as THREE.Sprite;

    const shadowTexA = (shadowA.material as THREE.MeshBasicMaterial).map;
    const shadowTexB = (shadowB.material as THREE.MeshBasicMaterial).map;
    const haloTexA = (haloA.material as THREE.MeshBasicMaterial).map;
    const haloTexB = (haloB.material as THREE.MeshBasicMaterial).map;

    expect(shadowTexA).not.toBeNull();
    expect(shadowTexA).toBe(shadowTexB);
    expect(haloTexA).not.toBeNull();
    expect(haloTexA).toBe(haloTexB);
    expect(hpSpriteA.renderOrder).toBe(10);

    // Disposing rigA must NOT dispose the shared module textures
    const shadowDisposeSpy = shadowTexA ? vi.spyOn(shadowTexA, "dispose") : null;
    const haloDisposeSpy = haloTexA ? vi.spyOn(haloTexA, "dispose") : null;
    rigA.dispose();
    expect(shadowDisposeSpy).not.toHaveBeenCalled();
    expect(haloDisposeSpy).not.toHaveBeenCalled();

    rigB.dispose();
  });

  it("modelLoader.getCachedSpeciesModel returns null before load and clearModelCache invalidates cleanly", async () => {
    expect(getCachedSpeciesModel("mole")).toBeNull();
    await expect(loadSpeciesModel("mole")).resolves.toBeNull();
    await expect(loadPropModel("watchtower")).resolves.toBeNull();
    clearModelCache();
    expect(getCachedSpeciesModel("mole")).toBeNull();
  });

  it("VfxSystem batches wind ribbons into 1 InstancedMesh, avoids double-disposing sharedGeos, and scales bomb wick sparks", () => {
    const vfx = new VfxSystem();

    // 1. Wind ribbons are batched into a single InstancedMesh with count === 22
    const windGroup = vfx.group.getObjectByName("vfx_wind_ribbons");
    expect(windGroup).toBeInstanceOf(THREE.Group);
    expect(windGroup?.children.length).toBe(1);
    const windInstanced = windGroup?.getObjectByName("vfx_wind_ribbons_instanced");
    expect(windInstanced).toBeInstanceOf(THREE.InstancedMesh);
    if (windInstanced instanceof THREE.InstancedMesh) {
      expect(windInstanced.count).toBe(22);
    }

    // 2. Scaled acorn_nuke bomb emits wick trail sparks further from center than 1.0x gale_mortar
    const poolGroup = vfx.group.getObjectByName("vfx_particle_pools");
    const sparkMesh = poolGroup?.getObjectByName(
      "vfx_pool_sparks",
    ) as THREE.InstancedMesh;
    expect(sparkMesh).toBeInstanceOf(THREE.InstancedMesh);

    const mat = new THREE.Matrix4();
    const pos = new THREE.Vector3();

    vfx.setProjectileVisual({ x: 10, y: 10, z: 10 }, 0xffa500, {
      gadgetId: "gale_mortar",
      dtSec: 0,
    });
    sparkMesh.getMatrixAt(0, mat);
    pos.setFromMatrixPosition(mat);
    const mortarDist = pos.distanceTo(new THREE.Vector3(10, 10, 10));

    vfx.setProjectileVisual(null);
    vfx.setProjectileVisual({ x: 30, y: 10, z: 30 }, 0xfacc15, {
      gadgetId: "acorn_nuke",
      dtSec: 0,
    });
    sparkMesh.getMatrixAt(2, mat);
    pos.setFromMatrixPosition(mat);
    const nukeDist = pos.distanceTo(new THREE.Vector3(30, 10, 30));
    expect(nukeDist).toBeGreaterThan(mortarDist * 1.25);

    // 3. Pooled sharedGeos (dodeca, tetra, spark, droplet) are disposed strictly ONCE on vfx.dispose()
    const dodecaMesh = poolGroup?.getObjectByName(
      "vfx_pool_dodeca_shards",
    ) as THREE.InstancedMesh;
    const tetraMesh = poolGroup?.getObjectByName(
      "vfx_pool_tetra_shards",
    ) as THREE.InstancedMesh;
    const dropletMesh = poolGroup?.getObjectByName(
      "vfx_pool_droplets",
    ) as THREE.InstancedMesh;

    const geoSpies = [
      vi.spyOn(dodecaMesh.geometry, "dispose"),
      vi.spyOn(tetraMesh.geometry, "dispose"),
      vi.spyOn(sparkMesh.geometry, "dispose"),
      vi.spyOn(dropletMesh.geometry, "dispose"),
    ];

    vfx.dispose();
    for (const spy of geoSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
  });

  it("WorldScene ocean sets depthWrite=false and blendThemeRoundColor preserves >=38% biome tint through Round 5", () => {
    const oceanMat = createOceanShaderMaterial(new THREE.Vector3(1, 1, 1));
    expect(oceanMat.depthWrite).toBe(false);
    if (oceanMat.uniforms.uShoreTex?.value instanceof THREE.DataTexture) {
      oceanMat.uniforms.uShoreTex.value.dispose();
    }
    oceanMat.dispose();

    const afternoon = new THREE.Color(0x8ea7db);
    const sunset = new THREE.Color(0x6b467a);
    const outA = new THREE.Color();
    const outB = new THREE.Color();
    const scratch = new THREE.Color();

    const emerald = getThemeAtmosphere("emerald_spire");
    const canyon = getThemeAtmosphere("canyon_arch");

    // Round 5 (rp = 1.0): emerald_spire and canyon_arch must remain visibly distinct
    blendThemeRoundColor(outA, scratch, emerald.skyHorizon, afternoon, sunset, 1.0);
    blendThemeRoundColor(outB, scratch, canyon.skyHorizon, afternoon, sunset, 1.0);
    const diff =
      Math.abs(outA.r - outB.r) +
      Math.abs(outA.g - outB.g) +
      Math.abs(outA.b - outB.b);
    expect(diff).toBeGreaterThan(0.02);

    // Continuity at rp = 0.5 boundary
    const leftMid = blendThemeRoundColor(
      new THREE.Color(),
      scratch,
      emerald.skyZenith,
      afternoon,
      sunset,
      0.5,
    );
    const rightMid = blendThemeRoundColor(
      new THREE.Color(),
      scratch,
      emerald.skyZenith,
      afternoon,
      sunset,
      0.5001,
    );
    expect(leftMid.r).toBeCloseTo(rightMid.r, 3);
    expect(leftMid.g).toBeCloseTo(rightMid.g, 3);
    expect(leftMid.b).toBeCloseTo(rightMid.b, 3);
  });

  it("EnvironmentProps partitions flora InstancedMeshes to exact active counts (zero wasted ZERO_MATRIX slots) and shares hazard materials/geometries", () => {
    const world = new SdfWorld(4242, "emerald_spire");
    const spawns = world.findSpawnPoints(4);
    const props = new EnvironmentProps(world, 1.5, spawns);

    const scenery = props.group.getObjectByName("scenery_props");
    const floraMeshes: THREE.InstancedMesh[] = [];
    scenery?.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh && !obj.castShadow) {
        if (
          obj.geometry.type === "IcosahedronGeometry" ||
          obj.geometry.type === "BufferGeometry" ||
          obj.geometry.type === "OctahedronGeometry"
        ) {
          floraMeshes.push(obj);
        }
      }
    });
    expect(floraMeshes.length).toBe(3);

    // Every slot in every partitioned flora InstancedMesh must be non-zero (zero wasted instances)
    const mat = new THREE.Matrix4();
    let shrubAndTuftTotal = 0;
    for (const mesh of floraMeshes) {
      if (
        mesh.geometry.type === "IcosahedronGeometry" ||
        mesh.geometry.type === "BufferGeometry"
      ) {
        shrubAndTuftTotal += mesh.count;
      }
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, mat);
        const e = mat.elements;
        const scaleSum =
          Math.abs(e[0] ?? 0) + Math.abs(e[5] ?? 0) + Math.abs(e[10] ?? 0);
        expect(scaleSum).toBeGreaterThan(0.01);
      }
    }
    expect(shrubAndTuftTotal).toBe(props.getPropCounts().flora);

    // Hazards reuse materials and geometries without redundant .clone() calls
    const hazards: HazardState[] = [
      { id: "h1", type: "blast_barrel", position: { x: 20, y: 8, z: 20 }, radius: 2.5, active: true },
      { id: "h2", type: "steam_geyser", position: { x: 24, y: 8, z: 20 }, radius: 2.0, active: true },
      { id: "h3", type: "spark_mine", position: { x: 28, y: 8, z: 20 }, radius: 2.0, active: true },
      { id: "h4", type: "thorn_patch", position: { x: 32, y: 8, z: 20 }, radius: 2.0, active: true },
    ];
    props.syncHazards(hazards, 0.5);

    const barrelGroup = props.group.getObjectByName("hazard_h1");
    const barrelHoops: THREE.Mesh[] = [];
    barrelGroup?.traverse((o) => {
      if (o instanceof THREE.Mesh && o.geometry.type === "TorusGeometry") {
        barrelHoops.push(o);
      }
    });
    // Both hoops share the exact same geometry & material (warningRing is the 3rd TorusGeometry)
    const sharedHoops = barrelHoops.filter(
      (h) => h.material instanceof THREE.MeshStandardMaterial,
    );
    expect(sharedHoops.length).toBe(2);
    expect(sharedHoops[0]?.geometry).toBe(sharedHoops[1]?.geometry);
    expect(sharedHoops[0]?.material).toBe(sharedHoops[1]?.material);

    props.dispose();
  });

  it("parseChunkKey parses valid integer coordinates and rejects malformed keys", () => {
    expect(parseChunkKey("1,2,3")).toEqual({ key: "1,2,3", cx: 1, cy: 2, cz: 3 });
    expect(parseChunkKey("-1,0,4")).toEqual({ key: "-1,0,4", cx: -1, cy: 0, cz: 4 });
    expect(parseChunkKey("1,2")).toBeNull();
    expect(parseChunkKey("1,2.5,3")).toBeNull();
    expect(parseChunkKey("a,b,c")).toBeNull();
  });
});
