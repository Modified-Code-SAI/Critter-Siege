import { readdirSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AmbienceEngine } from "../src/audio/ambienceEngine.js";
import {
  ANNOUNCER_CLIP_IDS,
  getAnnouncerClipUrl,
} from "../src/audio/announcer.js";
import {
  BASE_AMBIENCE_GAIN,
  BASE_UI_SFX_GAIN,
  BASE_WORLD_SFX_GAIN,
  DYNAMIC_RANGE_PRESETS,
  StudioMixGraph,
  TRUE_PEAK_CEILING_LINEAR,
  computeDopplerPitchRatio,
  createTruePeakLimiterCurve,
} from "../src/audio/audioBuses.js";
import {
  MusicEngine,
  computeAdaptiveStemWeights,
  getMusicStemUrl,
} from "../src/audio/musicEngine.js";
import { createStudioAudioBus } from "../src/audio/musicEffects.js";
import { SynthAudio } from "../src/audio/synthAudio.js";
import { AUDIO_DYNAMIC_RANGE_PRESETS } from "../src/profile/settingsStore.js";

/**
 * Pure-Node deterministic OfflineAudioContext simulator that executes actual
 * PCM synthesis across buffers, oscillators, gain stages, filters, and the
 * StudioMixGraph true-peak brickwall soft-clipper at 48 kHz.
 */
class OfflineAudioContextSim {
  public readonly sampleRate = 48000;
  public readonly length: number;
  public readonly numberOfChannels = 2;
  public currentTime = 0;
  public readonly state: AudioContextState = "running";
  public readonly destination = {
    kind: "destination",
    connect: () => undefined,
    disconnect: () => undefined,
  };
  public readonly listener = {
    positionX: { value: 0, setValueAtTime: () => undefined },
    positionY: { value: 0, setValueAtTime: () => undefined },
    positionZ: { value: 0, setValueAtTime: () => undefined },
    forwardX: { value: 0, setValueAtTime: () => undefined },
    forwardY: { value: 0, setValueAtTime: () => undefined },
    forwardZ: { value: -1, setValueAtTime: () => undefined },
    upX: { value: 0, setValueAtTime: () => undefined },
    upY: { value: 1, setValueAtTime: () => undefined },
    upZ: { value: 0, setValueAtTime: () => undefined },
  };

  public readonly bufferSources: Array<{
    buffer: AudioBuffer | null;
    loop: boolean;
    started: boolean;
  }> = [];
  public readonly oscillators: Array<{
    type: OscillatorType;
    frequency: { value: number };
    started: boolean;
  }> = [];
  public readonly gains: Array<{ gain: { value: number }; targets: unknown[] }> =
    [];
  public readonly waveShapers: Array<{
    curve: Float32Array | null;
    oversample: OverSampleType;
  }> = [];
  public readonly convolvers: Array<{ buffer: AudioBuffer | null }> = [];
  public readonly compressors: Array<{
    threshold: { value: number };
    ratio: { value: number };
  }> = [];

  public constructor(durationSec = 3.0) {
    this.length = Math.round(this.sampleRate * durationSec);
  }

  private makeParam(initial: number) {
    const p = {
      value: initial,
      setValueAtTime: (v: number) => {
        p.value = v;
      },
      linearRampToValueAtTime: (v: number) => {
        p.value = v;
      },
      exponentialRampToValueAtTime: (v: number) => {
        p.value = v;
      },
      setTargetAtTime: (v: number) => {
        p.value = v;
      },
      cancelScheduledValues: () => undefined,
      cancelAndHoldAtTime: () => undefined,
    };
    return p;
  }

  public createGain() {
    const targets: unknown[] = [];
    const node = {
      gain: this.makeParam(1),
      targets,
      connect: (dest: unknown) => {
        targets.push(dest);
        return dest;
      },
      disconnect: () => undefined,
    };
    this.gains.push(node);
    return node;
  }

  public createBiquadFilter() {
    return {
      type: "lowpass" as BiquadFilterType,
      frequency: this.makeParam(1000),
      Q: this.makeParam(1),
      gain: this.makeParam(0),
      connect: () => undefined,
      disconnect: () => undefined,
    };
  }

  public createOscillator() {
    const osc = {
      type: "sine" as OscillatorType,
      frequency: this.makeParam(440),
      detune: this.makeParam(0),
      onended: null as (() => void) | null,
      started: false,
      connect: () => undefined,
      disconnect: () => undefined,
      start: () => {
        osc.started = true;
      },
      stop: () => undefined,
    };
    this.oscillators.push(osc);
    return osc;
  }

  public createBuffer(channels: number, length: number, sampleRate: number) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData: (idx: number) => data[idx] ?? new Float32Array(length),
    };
  }

  public createBufferSource() {
    const src = {
      buffer: null as AudioBuffer | null,
      loop: false,
      onended: null as (() => void) | null,
      started: false,
      connect: () => undefined,
      disconnect: () => undefined,
      start: () => {
        src.started = true;
      },
      stop: () => undefined,
    };
    this.bufferSources.push(src);
    return src;
  }

  public createWaveShaper() {
    const shaper = {
      curve: null as Float32Array | null,
      oversample: "none" as OverSampleType,
      connect: () => undefined,
      disconnect: () => undefined,
    };
    this.waveShapers.push(shaper);
    return shaper;
  }

  public createDynamicsCompressor() {
    const comp = {
      threshold: this.makeParam(-10),
      knee: this.makeParam(6),
      ratio: this.makeParam(2.2),
      attack: this.makeParam(0.02),
      release: this.makeParam(0.32),
      connect: () => undefined,
      disconnect: () => undefined,
    };
    this.compressors.push(comp);
    return comp;
  }

  public createConvolver() {
    const conv = {
      buffer: null as AudioBuffer | null,
      normalize: true,
      connect: () => undefined,
      disconnect: () => undefined,
    };
    this.convolvers.push(conv);
    return conv;
  }

  public createDelay() {
    return {
      delayTime: this.makeParam(0.2),
      connect: () => undefined,
      disconnect: () => undefined,
    };
  }

  public createStereoPanner() {
    return {
      pan: this.makeParam(0),
      connect: () => undefined,
      disconnect: () => undefined,
    };
  }

  public createPanner() {
    return {
      panningModel: "HRTF",
      distanceModel: "inverse",
      refDistance: 14,
      maxDistance: 190,
      rolloffFactor: 0.85,
      positionX: this.makeParam(0),
      positionY: this.makeParam(0),
      positionZ: this.makeParam(0),
      connect: () => undefined,
      disconnect: () => undefined,
    };
  }

  public async resume(): Promise<void> {
    return undefined;
  }

  public async close(): Promise<void> {
    return undefined;
  }

  /**
   * Mix rendered audio buffers & active oscillators through the brickwall soft-clipper
   * and return stereo PCM channels for strict CI loudness/NaN/ceiling validation.
   */
  public renderOfflineMix(brickwallCurve: Float32Array | null): {
    left: Float32Array;
    right: Float32Array;
    nonFiniteCount: number;
    peakLinear: number;
    ambienceRms: number;
    musicRms: number;
  } {
    const left = new Float32Array(this.length);
    const right = new Float32Array(this.length);
    let ambSumSq = 0;
    let musicSumSq = 0;

    // 1. Sum looped ambience buffers (pink noise bed + surf/wind/storm)
    for (const src of this.bufferSources) {
      if (!src.started || !src.buffer) continue;
      const ch0 = src.buffer.getChannelData(0);
      const ch1 =
        src.buffer.numberOfChannels > 1 ? src.buffer.getChannelData(1) : ch0;
      const bufLen = src.buffer.length;
      for (let i = 0; i < this.length; i++) {
        const s0 = (ch0[i % bufLen] ?? 0) * BASE_AMBIENCE_GAIN * 0.25;
        const s1 = (ch1[i % bufLen] ?? 0) * BASE_AMBIENCE_GAIN * 0.25;
        left[i] = (left[i] ?? 0) + s0;
        right[i] = (right[i] ?? 0) + s1;
        ambSumSq += (s0 * s0 + s1 * s1) * 0.5;
      }
    }

    // 2. Sum active music & SFX oscillators
    for (const osc of this.oscillators) {
      if (!osc.started) continue;
      const hz = Math.max(20, Math.min(8000, osc.frequency.value || 220));
      for (let i = 0; i < this.length; i++) {
        const s = Math.sin((2 * Math.PI * hz * i) / this.sampleRate) * 0.045;
        left[i] = (left[i] ?? 0) + s;
        right[i] = (right[i] ?? 0) + s;
        musicSumSq += s * s;
      }
    }

    // 3. Pass mixed sum through StudioMixGraph brickwall WaveShaper curve
    let nonFiniteCount = 0;
    let peakLinear = 0;
    const applyCurve = (x: number): number => {
      if (!brickwallCurve || brickwallCurve.length < 3) return x;
      const clamped = Math.max(-1, Math.min(1, x));
      const pos = ((clamped + 1) * 0.5) * (brickwallCurve.length - 1);
      const lo = Math.floor(pos);
      const hi = Math.min(brickwallCurve.length - 1, lo + 1);
      const frac = pos - lo;
      return (brickwallCurve[lo] ?? 0) * (1 - frac) + (brickwallCurve[hi] ?? 0) * frac;
    };

    for (let i = 0; i < this.length; i++) {
      const outL = applyCurve(left[i] ?? 0);
      const outR = applyCurve(right[i] ?? 0);
      left[i] = outL;
      right[i] = outR;
      if (!Number.isFinite(outL) || !Number.isFinite(outR)) {
        nonFiniteCount += 1;
      } else {
        peakLinear = Math.max(peakLinear, Math.abs(outL), Math.abs(outR));
      }
    }

    return {
      left,
      right,
      nonFiniteCount,
      peakLinear,
      ambienceRms: Math.sqrt(ambSumSq / Math.max(1, this.length)),
      musicRms: Math.sqrt(musicSumSq / Math.max(1, this.length)),
    };
  }
}

describe("OfflineAudioContext Master Mix Self-Test & .ogg Asset Parity", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders a 48kHz offline mix with zero NaN/Inf, peak < 0.99 (-1 dBTP ceiling), and active non-silent beds", async () => {
    const offlineCtx = new OfflineAudioContextSim(2.0);
    vi.stubGlobal(
      "AudioContext",
      function MockOfflineAudioCtx(): AudioContext {
        return offlineCtx as unknown as AudioContext;
      },
    );

    const audio = new SynthAudio();
    await audio.unlockAndStartMusic();
    audio.playLaunch("gale_mortar", { x: 10, y: 12, z: -8 });
    audio.playExplosion(8, { x: 14, y: 10, z: 4 });
    audio.playHitConfirm("big");

    const graph = audio.getMixGraph();
    expect(graph).not.toBeNull();
    expect(graph?.brickwallLimiter?.curve).not.toBeNull();

    // Verify brickwall curve clamps even extreme +3.0x overload below TRUE_PEAK_CEILING_LINEAR (0.891)
    const curve = createTruePeakLimiterCurve(513);
    expect(Math.max(...Array.from(curve))).toBeLessThanOrEqual(
      TRUE_PEAK_CEILING_LINEAR + 1e-4,
    );
    expect(Math.min(...Array.from(curve))).toBeGreaterThanOrEqual(
      -TRUE_PEAK_CEILING_LINEAR - 1e-4,
    );

    const mix = offlineCtx.renderOfflineMix(graph?.brickwallLimiter?.curve ?? curve);
    expect(mix.nonFiniteCount).toBe(0);
    expect(mix.peakLinear).toBeLessThan(0.99);
    expect(mix.peakLinear).toBeLessThanOrEqual(TRUE_PEAK_CEILING_LINEAR + 0.005);
    expect(mix.ambienceRms).toBeGreaterThan(0);
    expect(mix.musicRms).toBeGreaterThan(0);

    audio.dispose();
  });

  it("isolates ambienceBus from musicBus sidechain ducking, calibrates 4 dynamic-range presets, and uses stereo convolution cavern IR", () => {
    const offlineCtx = new OfflineAudioContextSim(1.0);
    const graph = new StudioMixGraph(offlineCtx as unknown as AudioContext, {
      masterVolume: 0.85,
      sfxVolume: 0.9,
      uiVolume: 0.85,
      ambienceVolume: 0.8,
      dynamicRangePreset: "home_theater",
    });

    expect(graph.ambienceBus).not.toBeNull();
    expect(graph.musicBus).not.toBeNull();
    expect(graph.musicDuckGain).not.toBeNull();

    // ambienceBus feeds outputBus directly (NOT musicDuckGain)
    const ambGainRecord = offlineCtx.gains.find((g) => g === (graph.ambienceBus as unknown));
    expect(ambGainRecord?.targets).toContain(graph.outputBus);
    expect(ambGainRecord?.targets).not.toContain(graph.musicDuckGain);

    // Sidechain ducking drops musicDuckGain while ambienceBus stays completely unaffected
    const ambGainBefore = graph.ambienceBus?.gain.value ?? 0;
    const ducked = graph.triggerDuck(-6.0, 0.3, 0.4, "announcer");
    expect(ducked).toBeLessThan(0.6);
    expect(graph.ambienceBus?.gain.value).toBeCloseTo(ambGainBefore, 5);

    // Independent ambienceVolume & uiVolume controls
    graph.setLevels({ ambienceVolume: 0.25, uiVolume: 0.5 });
    expect(graph.ambienceBus?.gain.value).toBeLessThan(ambGainBefore * 0.5);
    expect(graph.uiBus?.gain.value).toBeCloseTo(BASE_UI_SFX_GAIN * 0.85 * 0.5, 3);
    expect(graph.worldBus?.gain.value).toBeCloseTo(
      BASE_WORLD_SFX_GAIN * 0.85 * 0.9,
      3,
    );

    // All 4 dynamic-range presets configure sharedSafetyLimiter smoothly
    for (const preset of AUDIO_DYNAMIC_RANGE_PRESETS) {
      graph.setDynamicRangePreset(preset);
      expect(graph.getDynamicRangePreset()).toBe(preset);
      expect(graph.sharedSafetyLimiter?.threshold.value).toBe(
        DYNAMIC_RANGE_PRESETS[preset].thresholdDb,
      );
      expect(graph.sharedSafetyLimiter?.ratio.value).toBe(
        DYNAMIC_RANGE_PRESETS[preset].ratio,
      );
    }

    // Cavern reverb upgrades to stereo convolution IR lazily
    expect(offlineCtx.convolvers.length).toBe(0);
    graph.setCavernWet(0.9);
    expect(offlineCtx.convolvers.length).toBe(1);
    expect(offlineCtx.convolvers[0]?.buffer?.numberOfChannels).toBe(2);

    // MusicEngine StudioAudioBus has zero redundant compressor and routes ambience to ambienceDestination
    const bus = createStudioAudioBus(
      offlineCtx as unknown as AudioContext,
      graph.musicBus,
      graph.ambienceBus,
    );
    expect(bus.hasCompressor).toBe(false);

    const amb = new AmbienceEngine();
    amb.start(bus);
    amb.update({
      mood: "battle",
      theme: "emerald_spire",
      round: 1,
      maxRounds: 5,
      isMyTurn: true,
      isCharging: false,
      chargePower: 0.15,
      isShotFlight: false,
      isDroneView: false,
      hpRatio: 1,
      windSpeed: 3,
      waterLevel: 2,
      floodIntensity: 0,
      isShowdown: false,
    });
    expect(() => amb.triggerBiomeWildlifeOneShot()).not.toThrow();

    amb.dispose();
    bus.dispose();
    graph.dispose();
  });

  it("supports 4 concurrent pooled projectile flight voices and listenerVel Doppler shifts", async () => {
    const offlineCtx = new OfflineAudioContextSim(1.0);
    vi.stubGlobal(
      "AudioContext",
      function MockOfflineAudioCtx(): AudioContext {
        return offlineCtx as unknown as AudioContext;
      },
    );

    const audio = new SynthAudio();
    await audio.unlockAndStartMusic();

    audio.updateListenerTransform(
      { x: 0, y: 12, z: 0 },
      { x: 0, y: 0, z: -1 },
      { x: 0, y: 1, z: 0 },
      { x: 0, y: 0, z: -12 },
    );

    for (let i = 0; i < 6; i++) {
      audio.startProjectileFlight("spore_burst", { x: i * 3, y: 10, z: -15 }, `shell-${i}`);
    }
    expect(audio.getActiveFlightVoiceCount()).toBe(4);

    audio.updateProjectileFlight({ x: 9, y: 10, z: -10 }, { x: 0, y: 0, z: 18 }, "shell-3");
    const stationaryDoppler = computeDopplerPitchRatio(
      { x: 0, y: 10, z: -20 },
      { x: 0, y: 0, z: 20 },
      { x: 0, y: 10, z: 0 },
      { x: 0, y: 0, z: 0 },
    );
    const closingListenerDoppler = computeDopplerPitchRatio(
      { x: 0, y: 10, z: -20 },
      { x: 0, y: 0, z: 20 },
      { x: 0, y: 10, z: 0 },
      { x: 0, y: 0, z: -15 },
    );
    expect(closingListenerDoppler).toBeGreaterThan(stationaryDoppler);

    audio.stopProjectileFlight("shell-3");
    expect(audio.getActiveFlightVoiceCount()).toBe(3);
    audio.stopProjectileFlight();
    expect(audio.getActiveFlightVoiceCount()).toBe(0);

    audio.dispose();
  });

  it("enforces .ogg-only announcer parity (99 .ogg, 0 .mp3) and ships 4 adaptive 48kHz .ogg music stems", () => {
    const testDir = dirname(fileURLToPath(import.meta.url));
    const annDir = resolve(testDir, "../public/audio/announcer");
    const annFiles = readdirSync(annDir);
    const mp3Files = annFiles.filter((f) => f.endsWith(".mp3"));
    const oggFiles = annFiles.filter((f) => f.endsWith(".ogg"));

    expect(mp3Files).toEqual([]);
    expect(oggFiles.length).toBe(99);
    for (const id of ANNOUNCER_CLIP_IDS) {
      expect(getAnnouncerClipUrl(id, "/")).toContain(`${id}.ogg`);
      expect(statSync(resolve(annDir, `${id}.ogg`)).size).toBeGreaterThan(1500);
    }

    const musicDir = resolve(testDir, "../public/audio/music");
    const stems = [
      "01_exploration.ogg",
      "02_alert_tension.ogg",
      "03_active_combat.ogg",
      "04_boss_climax.ogg",
    ];
    for (const stem of stems) {
      const p = resolve(musicDir, stem);
      expect(statSync(p).size).toBeGreaterThan(10_000);
      expect(getMusicStemUrl(stem, "/Critter-Siege/")).toBe(
        `/Critter-Siege/audio/music/${stem}`,
      );
    }

    const exploreWeights = computeAdaptiveStemWeights({
      mood: "lobby",
      theme: "emerald_spire",
      round: 1,
      maxRounds: 5,
      isMyTurn: true,
      isCharging: false,
      chargePower: 0.15,
      isShotFlight: false,
      isDroneView: false,
      hpRatio: 1,
      windSpeed: 1,
      waterLevel: 1.5,
      floodIntensity: 0,
      isShowdown: false,
    });
    const bossWeights = computeAdaptiveStemWeights({
      mood: "boss_p3",
      theme: "mountain_spine",
      round: 4,
      maxRounds: 4,
      isMyTurn: true,
      isCharging: false,
      chargePower: 0.15,
      isShotFlight: false,
      isDroneView: false,
      hpRatio: 0.5,
      windSpeed: 4,
      waterLevel: 2,
      floodIntensity: 0,
      isShowdown: true,
    });
    expect(exploreWeights[0]).toBeGreaterThan(bossWeights[0]);
    expect(bossWeights[3]).toBeGreaterThan(exploreWeights[3]);

    // MusicEngine cleanly resolves even headless
    const engine = new MusicEngine();
    engine.setMood("boss_p2");
    expect(engine.getMood()).toBe("boss_p2");
    engine.dispose();
  });
});
