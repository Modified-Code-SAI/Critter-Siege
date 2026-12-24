import { clamp, createSeededRng } from "@critter/shared";
import {
  generatePinkNoiseChannel,
  getSafeCurrentTime,
  getSafeSampleRate,
  safeClamp,
  setParamImmediate,
  setParamSmooth,
} from "./audioUtils.js";
import type { StudioAudioBus } from "./musicEffects.js";
import type { MusicGameplayContext } from "./musicTypes.js";

const NOISE_DURATION_SEC = 3;
const CAVERN_DRIP_DURATION_SEC = 4;
const PINK_NOISE_LEFT_SEED = 0x53757266; // deterministic sky-island surf/wind seed (L)
const PINK_NOISE_RIGHT_SEED = 0x57696e64; // deterministic sky-island surf/wind seed (R)
const LOOP_CROSSFADE_SEC = 0.18;

/** Enclosure threshold above which the subterranean cavern rumble & drip ambience layer engages. */
export const CAVERN_AMBIENCE_THRESHOLD = 0.25;

interface PinkStereoPcm {
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly length: number;
}

// Deterministic pink-weighted stereo PCM cached per sampleRate (zero Math.random())
const PINK_PCM_CACHE = new Map<number, PinkStereoPcm>();

// Deterministic cavern water-drip mono PCM cached per sampleRate
const CAVERN_DRIP_PCM_CACHE = new Map<number, Float32Array>();

// Per-AudioContext AudioBuffer caches keyed by sampleRate so buffers reuse cleanly & auto-GC
const AUDIO_BUFFER_CACHE = new WeakMap<AudioContext, Map<number, AudioBuffer>>();
const CAVERN_DRIP_BUFFER_CACHE = new WeakMap<AudioContext, Map<number, AudioBuffer>>();

function safeStartBufferSource(
  source: AudioBufferSourceNode,
  when: number,
  offsetSec: number,
): void {
  const safeWhen = Number.isFinite(when) && when >= 0 ? when : 0;
  const safeOffset = Number.isFinite(offsetSec) && offsetSec >= 0 ? offsetSec : 0;
  try {
    source.start(safeWhen, safeOffset);
    return;
  } catch {
    // Fallback for constrained mocks that accept only 1 argument
  }
  try {
    source.start(safeWhen);
  } catch {
    // Ignore start failure in constrained environments
  }
}

function getOrCreatePinkStereoPcm(sampleRate: number): PinkStereoPcm {
  const cached = PINK_PCM_CACHE.get(sampleRate);
  if (cached) {
    return cached;
  }

  const length = Math.max(512, Math.round(sampleRate * NOISE_DURATION_SEC));
  const crossfadeLen = Math.min(
    Math.floor(length * 0.1),
    Math.max(64, Math.round(sampleRate * LOOP_CROSSFADE_SEC)),
  );
  // Warmup prefix lets the pink filter settle before sample 0
  const warmupLen = Math.min(2048, Math.max(256, Math.round(sampleRate * 0.05)));
  const totalLen = warmupLen + length + crossfadeLen;

  const rawL = generatePinkNoiseChannel(totalLen, PINK_NOISE_LEFT_SEED);
  const rawR = generatePinkNoiseChannel(totalLen, PINK_NOISE_RIGHT_SEED);

  const left = new Float32Array(length);
  const right = new Float32Array(length);

  // Copy core body and apply equal-power cosine/sine crossfade from extra tail over head
  for (let i = 0; i < length; i++) {
    let sL = rawL[warmupLen + i] ?? 0;
    let sR = rawR[warmupLen + i] ?? 0;

    if (i < crossfadeLen) {
      const phase = ((i + 0.5) / crossfadeLen) * (Math.PI * 0.5);
      const fadeIn = Math.sin(phase);
      const fadeOut = Math.cos(phase);
      const tailL = rawL[warmupLen + length + i] ?? 0;
      const tailR = rawR[warmupLen + length + i] ?? 0;
      sL = sL * fadeIn + tailL * fadeOut;
      sR = sR * fadeIn + tailR * fadeOut;
    }

    // Natural mid/side stereo blend for open sky-island width without phase hollowing
    const mid = (sL + sR) * 0.5;
    const side = (sL - sR) * 0.5;
    left[i] = mid * 0.72 + side * 0.56;
    right[i] = mid * 0.72 - side * 0.56;
  }

  // Normalize peak to balanced 0.72 headroom
  let peak = 0;
  for (let i = 0; i < length; i++) {
    const aL = Math.abs(left[i] ?? 0);
    const aR = Math.abs(right[i] ?? 0);
    if (aL > peak) peak = aL;
    if (aR > peak) peak = aR;
  }
  if (peak > 0.0001) {
    const scale = 0.72 / peak;
    for (let i = 0; i < length; i++) {
      left[i] = (left[i] ?? 0) * scale;
      right[i] = (right[i] ?? 0) * scale;
    }
  }

  const pcm: PinkStereoPcm = { left, right, length };
  PINK_PCM_CACHE.set(sampleRate, pcm);
  return pcm;
}

function getOrCreatePinkNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
  const sampleRate = getSafeSampleRate(ctx);

  let perCtxMap = AUDIO_BUFFER_CACHE.get(ctx);
  if (perCtxMap) {
    const existing = perCtxMap.get(sampleRate);
    if (existing) {
      return existing;
    }
  }

  const optionalCtx = ctx as Partial<AudioContext>;
  if (typeof optionalCtx.createBuffer !== "function") {
    return null;
  }

  const pcm = getOrCreatePinkStereoPcm(sampleRate);
  let buffer: AudioBuffer | null = null;
  let channels = 2;

  try {
    buffer = optionalCtx.createBuffer(2, pcm.length, sampleRate);
  } catch {
    channels = 1;
    try {
      buffer = optionalCtx.createBuffer(1, pcm.length, sampleRate);
    } catch {
      return null;
    }
  }

  if (channels === 2) {
    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.getChannelData(1);
    ch0.set(pcm.left.subarray(0, ch0.length));
    ch1.set(pcm.right.subarray(0, ch1.length));
  } else {
    const ch0 = buffer.getChannelData(0);
    const limit = Math.min(ch0.length, pcm.length);
    for (let i = 0; i < limit; i++) {
      ch0[i] = ((pcm.left[i] ?? 0) + (pcm.right[i] ?? 0)) * 0.5;
    }
  }

  if (!perCtxMap) {
    perCtxMap = new Map<number, AudioBuffer>();
    AUDIO_BUFFER_CACHE.set(ctx, perCtxMap);
  }
  perCtxMap.set(sampleRate, buffer);
  return buffer;
}

/**
 * Synthesize a deterministic 4-second cavern water-drip loop buffer containing sparse,
 * pitch-rising resonant cave droplet plips with subtle echo reflections (zero Math.random()).
 */
function getOrCreateCavernDripPcm(sampleRate: number): Float32Array {
  const cached = CAVERN_DRIP_PCM_CACHE.get(sampleRate);
  if (cached) {
    return cached;
  }

  const length = Math.max(512, Math.round(sampleRate * CAVERN_DRIP_DURATION_SEC));
  const out = new Float32Array(length);

  // [startSec, startHz, endHz, durationSec, amplitude]
  const drops: ReadonlyArray<readonly [number, number, number, number, number]> = [
    [0.42, 860, 1520, 0.055, 0.55],
    [0.57, 820, 1340, 0.045, 0.18], // subtle cave reflection
    [1.88, 1020, 1780, 0.048, 0.48],
    [2.04, 960, 1540, 0.04, 0.15],
    [3.15, 760, 1380, 0.06, 0.6],
    [3.32, 720, 1210, 0.05, 0.2],
  ];

  for (const [startSec, f0, f1, durSec, amp] of drops) {
    const startIdx = Math.floor(startSec * sampleRate);
    const dropLen = Math.max(16, Math.floor(durSec * sampleRate));
    let phase = 0;
    for (let i = 0; i < dropLen; i++) {
      const idx = startIdx + i;
      if (idx >= length) break;
      const u = i / dropLen;
      const freq = f0 + (f1 - f0) * Math.pow(u, 0.72);
      phase += (2 * Math.PI * freq) / sampleRate;
      const env = Math.sin(Math.min(1, u * 6) * Math.PI * 0.5) * Math.exp(-5.4 * u);
      out[idx] = (out[idx] ?? 0) + Math.sin(phase) * env * amp;
    }
  }

  CAVERN_DRIP_PCM_CACHE.set(sampleRate, out);
  return out;
}

function getOrCreateCavernDripBuffer(ctx: AudioContext): AudioBuffer | null {
  const sampleRate = getSafeSampleRate(ctx);
  let perCtxMap = CAVERN_DRIP_BUFFER_CACHE.get(ctx);
  if (perCtxMap) {
    const existing = perCtxMap.get(sampleRate);
    if (existing) {
      return existing;
    }
  }

  const optionalCtx = ctx as Partial<AudioContext>;
  if (typeof optionalCtx.createBuffer !== "function") {
    return null;
  }

  const pcm = getOrCreateCavernDripPcm(sampleRate);
  let buffer: AudioBuffer;
  try {
    buffer = optionalCtx.createBuffer(1, pcm.length, sampleRate);
  } catch {
    return null;
  }
  const ch0 = buffer.getChannelData(0);
  ch0.set(pcm.subarray(0, ch0.length));

  if (!perCtxMap) {
    perCtxMap = new Map<number, AudioBuffer>();
    CAVERN_DRIP_BUFFER_CACHE.set(ctx, perCtxMap);
  }
  perCtxMap.set(sampleRate, buffer);
  return buffer;
}

export interface CavernLayerState {
  readonly initialized: boolean;
  readonly active: boolean;
  readonly rumbleGain: number;
  readonly dripGain: number;
}

export interface WindSwellState {
  readonly gustRateHz: number;
  readonly gustDepthHz: number;
  readonly swellGainDepth: number;
}

/**
 * Procedural Living Island Ambience Engine:
 * Runs 3 continuous looped pink-noise soundscape layers into `bus.ambienceIn`
 * plus a lazy subterranean cavern rumble & water-drip layer when `subterraneanEnclosed > 0.25`:
 *   1. Ocean Surf — lowpassed surf with slow ~0.12 Hz breathing wave LFO
 *   2. Live Island Wind — resonant bandpass gusts & wind-speed-scaled amplitude swells
 *   3. Storm & Final Deluge Wash — whisper-quiet early, swelling through late rounds & Final Flood
 *   4. Subterranean Cavern Depth — low chamber rumble & resonant cave drips when underground
 */
export class AmbienceEngine {
  private running = false;
  private disposed = false;
  private bus: StudioAudioBus | null = null;
  private lastContext: MusicGameplayContext | null = null;

  private sources: AudioBufferSourceNode[] = [];
  private oscillators: OscillatorNode[] = [];
  private nodes: AudioNode[] = [];

  // Layer 1: Ocean Surf
  private oceanFilter: BiquadFilterNode | null = null;
  private oceanGain: GainNode | null = null;
  private oceanLfo: OscillatorNode | null = null;
  private oceanLfoDepth: GainNode | null = null;

  // Layer 2: Live Island Wind
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private windGustLfo: OscillatorNode | null = null;
  private windGustDepth: GainNode | null = null;
  private windSlowDepth: GainNode | null = null;
  private windSwellGainDepth: GainNode | null = null;

  // Layer 3: Storm & Final Deluge Wash
  private stormBandFilter: BiquadFilterNode | null = null;
  private stormLowFilter: BiquadFilterNode | null = null;
  private stormGain: GainNode | null = null;

  // Layer 4 (Lazy): Cavern-Depth Low Rumble & Subterranean Drips (subterraneanEnclosed > 0.25)
  private cavernRumbleFilter: BiquadFilterNode | null = null;
  private cavernRumbleGain: GainNode | null = null;
  private cavernDripFilter: BiquadFilterNode | null = null;
  private cavernDripGain: GainNode | null = null;
  private cavernInitialized = false;
  private cavernActive = false;

  private lastGustRateHz = 0.19;
  private lastGustDepthHz = 26;
  private lastSwellGainDepth = 0.006;
  private wildlifeTimerId: ReturnType<typeof setInterval> | null = null;
  private wildlifeRng = createSeededRng(0x77696c64);

  public start(bus: StudioAudioBus): void {
    if (this.disposed) {
      return;
    }
    if (this.running) {
      if (this.bus === bus) {
        return;
      }
      this.stop();
    }

    const ctx = bus.ctx;
    const pinkBuffer = getOrCreatePinkNoiseBuffer(ctx);
    if (!pinkBuffer) {
      return;
    }

    const now = getSafeCurrentTime(ctx);
    const trackNode = <T extends AudioNode>(node: T): T => {
      this.nodes.push(node);
      return node;
    };

    try {
      // --- Layer 1: Ocean Surf (slow breathing wave swells) ---
      const oceanSource = trackNode(ctx.createBufferSource());
      oceanSource.buffer = pinkBuffer;
      oceanSource.loop = true;

      const oceanFilter = trackNode(ctx.createBiquadFilter());
      oceanFilter.type = "lowpass";
      setParamImmediate(oceanFilter.frequency, 330, now);
      setParamImmediate(oceanFilter.Q, 0.65, now);

      const oceanGain = trackNode(ctx.createGain());
      setParamImmediate(oceanGain.gain, 0.135, now);

      const oceanLfo = trackNode(ctx.createOscillator());
      oceanLfo.type = "sine";
      setParamImmediate(oceanLfo.frequency, 0.12, now);

      const oceanLfoDepth = trackNode(ctx.createGain());
      setParamImmediate(oceanLfoDepth.gain, 0.036, now);

      oceanSource.connect(oceanFilter);
      oceanFilter.connect(oceanGain);
      oceanGain.connect(bus.ambienceIn);

      oceanLfo.connect(oceanLfoDepth);
      oceanLfoDepth.connect(oceanGain.gain);

      // --- Layer 2: Live Island Wind (gusts & swells tied to windSpeed & Drone Recon) ---
      const windSource = trackNode(ctx.createBufferSource());
      windSource.buffer = pinkBuffer;
      windSource.loop = true;

      const windFilter = trackNode(ctx.createBiquadFilter());
      windFilter.type = "bandpass";
      setParamImmediate(windFilter.frequency, 380, now);
      setParamImmediate(windFilter.Q, 1.45, now);

      const windGain = trackNode(ctx.createGain());
      setParamImmediate(windGain.gain, 0.038, now);

      const windGustLfo = trackNode(ctx.createOscillator());
      windGustLfo.type = "sine";
      setParamImmediate(windGustLfo.frequency, 0.19, now);

      const windGustDepth = trackNode(ctx.createGain());
      setParamImmediate(windGustDepth.gain, 26, now);

      // Second incommensurate slow swell LFO (0.073 Hz) so gusts breathe organically without cycling
      const windSlowLfo = trackNode(ctx.createOscillator());
      windSlowLfo.type = "sine";
      setParamImmediate(windSlowLfo.frequency, 0.073, now);

      const windSlowDepth = trackNode(ctx.createGain());
      setParamImmediate(windSlowDepth.gain, 16, now);

      // Amplitude swell modulation scaled cleanly with wind speed (reuses windSlowLfo -> zero extra oscs)
      const windSwellGainDepth = trackNode(ctx.createGain());
      setParamImmediate(windSwellGainDepth.gain, 0.006, now);

      windSource.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(bus.ambienceIn);

      windGustLfo.connect(windGustDepth);
      windGustDepth.connect(windFilter.frequency);
      windSlowLfo.connect(windSlowDepth);
      windSlowDepth.connect(windFilter.frequency);
      windSlowLfo.connect(windSwellGainDepth);
      windSwellGainDepth.connect(windGain.gain);

      // --- Layer 3: Storm & Final Deluge Wash ---
      const stormSource = trackNode(ctx.createBufferSource());
      stormSource.buffer = pinkBuffer;
      stormSource.loop = true;

      const stormBandFilter = trackNode(ctx.createBiquadFilter());
      stormBandFilter.type = "bandpass";
      setParamImmediate(stormBandFilter.frequency, 640, now);
      setParamImmediate(stormBandFilter.Q, 0.85, now);

      const stormLowFilter = trackNode(ctx.createBiquadFilter());
      stormLowFilter.type = "lowpass";
      setParamImmediate(stormLowFilter.frequency, 1550, now);
      setParamImmediate(stormLowFilter.Q, 0.65, now);

      const stormGain = trackNode(ctx.createGain());
      setParamImmediate(stormGain.gain, 0.002, now);

      stormSource.connect(stormBandFilter);
      stormBandFilter.connect(stormLowFilter);
      stormLowFilter.connect(stormGain);
      stormGain.connect(bus.ambienceIn);

      // Start all 3 buffer sources at staggered loop offsets to eliminate comb filtering
      safeStartBufferSource(oceanSource, now, 0);
      safeStartBufferSource(windSource, now, 0.97);
      safeStartBufferSource(stormSource, now, 1.93);

      oceanLfo.start(now);
      windGustLfo.start(now);
      windSlowLfo.start(now);

      this.sources.push(oceanSource, windSource, stormSource);
      this.oscillators.push(oceanLfo, windGustLfo, windSlowLfo);

      this.oceanFilter = oceanFilter;
      this.oceanGain = oceanGain;
      this.oceanLfo = oceanLfo;
      this.oceanLfoDepth = oceanLfoDepth;
      this.windFilter = windFilter;
      this.windGain = windGain;
      this.windGustLfo = windGustLfo;
      this.windGustDepth = windGustDepth;
      this.windSlowDepth = windSlowDepth;
      this.windSwellGainDepth = windSwellGainDepth;
      this.stormBandFilter = stormBandFilter;
      this.stormLowFilter = stormLowFilter;
      this.stormGain = stormGain;

      this.bus = bus;
      this.running = true;

      if (this.wildlifeTimerId === null && typeof setInterval === "function") {
        this.wildlifeTimerId = setInterval(() => {
          this.triggerBiomeWildlifeOneShot();
        }, 7500);
      }

      if (this.lastContext) {
        this.update(this.lastContext);
      }
    } catch {
      this.cleanupGraph();
    }
  }

  public update(ctx: MusicGameplayContext): void {
    this.lastContext = { ...ctx };

    if (this.disposed || !this.running || !this.bus) {
      return;
    }

    const now = getSafeCurrentTime(this.bus.ctx);

    // Review Focus #5: strictly sanitize all telemetry before touching any AudioParam
    const windSpeed = safeClamp(ctx.windSpeed, 0, 18, 0);
    const waterLevel = safeClamp(ctx.waterLevel, 0, 24, 1.5);
    const floodIntensity = safeClamp(ctx.floodIntensity, 0, 1, 0);
    const round = safeClamp(ctx.round, 1, 99, 1);
    const maxRounds = safeClamp(ctx.maxRounds, 1, 99, 5);
    const isDroneView = Boolean(ctx.isDroneView);
    const enclosed = safeClamp(ctx.subterraneanEnclosed, 0, 1, 0);
    const cavernActive = enclosed > CAVERN_AMBIENCE_THRESHOLD;
    const cavernNorm = cavernActive
      ? clamp(
          (enclosed - CAVERN_AMBIENCE_THRESHOLD) / (1 - CAVERN_AMBIENCE_THRESHOLD),
          0,
          1,
        )
      : 0;
    const surfaceDamp = 1 - cavernNorm * 0.32;

    const windNorm = windSpeed / 18;
    const waterNorm = waterLevel / 24;
    const isLateRound = round >= Math.max(2, maxRounds - 1);

    // Biome-specific acoustic shaping so each island sounds distinct
    const biomeProfile =
      ctx.theme === "canyon_arch"
        ? {
            oceanFreqOffset: -20,
            oceanGainScale: 0.85,
            windFreqOffset: 55,
            windQOffset: 0.55,
            windGainScale: 1.1,
            stormFreqOffset: -70,
          }
        : ctx.theme === "twin_pillars"
          ? {
              oceanFreqOffset: 42,
              oceanGainScale: 1.16,
              windFreqOffset: 80,
              windQOffset: 0.12,
              windGainScale: 1.04,
              stormFreqOffset: 65,
            }
          : ctx.theme === "mountain_spine"
            ? {
                oceanFreqOffset: -30,
                oceanGainScale: 0.8,
                windFreqOffset: 145,
                windQOffset: 0.42,
                windGainScale: 1.16,
                stormFreqOffset: 110,
              }
            : {
                // emerald_spire: lush sheltered woodland breeze & gentle valley surf
                oceanFreqOffset: 0,
                oceanGainScale: 1.0,
                windFreqOffset: 0,
                windQOffset: 0,
                windGainScale: 1.0,
                stormFreqOffset: 0,
              };

    // 1. Ocean Surf: deepens & rises with waterLevel / flood, pulls back subtly in Drone Recon / caves
    const oceanPresence = clamp(waterNorm * 0.78 + floodIntensity * 0.42, 0, 1);
    const oceanFreqTarget = clamp(
      305 + oceanPresence * 205 + biomeProfile.oceanFreqOffset - (isDroneView ? 25 : 0),
      280,
      520,
    );
    const oceanMoodScale =
      ctx.mood === "shop"
        ? 0.84
        : ctx.mood === "victory" || ctx.mood === "defeat"
          ? 0.88
          : 1.0;
    const oceanDroneScale = isDroneView ? 0.74 : 1.0;
    const oceanGainTarget = clamp(
      (0.12 + oceanPresence * 0.15) *
        oceanMoodScale *
        oceanDroneScale *
        biomeProfile.oceanGainScale *
        surfaceDamp,
      0.06,
      0.3,
    );
    const oceanLfoDepthTarget = clamp(oceanGainTarget * 0.28, 0.015, 0.075);
    const oceanLfoRateTarget = clamp(0.115 + oceanPresence * 0.04, 0.09, 0.18);

    if (this.oceanFilter) {
      setParamSmooth(this.oceanFilter.frequency, oceanFreqTarget, now, 0.45);
    }
    if (this.oceanGain) {
      setParamSmooth(this.oceanGain.gain, oceanGainTarget, now, 0.45);
    }
    if (this.oceanLfoDepth) {
      setParamSmooth(this.oceanLfoDepth.gain, oceanLfoDepthTarget, now, 0.45);
    }
    if (this.oceanLfo) {
      setParamSmooth(this.oceanLfo.frequency, oceanLfoRateTarget, now, 0.6);
    }

    // 2. Live Island Wind: scales frequency, gain, gust rate & amplitude swells cleanly with windSpeed
    const snowWindBoost = ctx.weatherMode === "alpine_snow" ? 140 : 0;
    const windBaseFreq =
      320 + windNorm * 650 + biomeProfile.windFreqOffset + snowWindBoost;
    const windFreqTarget = clamp(
      windBaseFreq + (isDroneView ? 280 : 0),
      320,
      1380,
    );
    const windQTarget = clamp(
      (isDroneView ? 1.15 + windNorm * 0.65 : 1.35 + windNorm * 1.1) +
        biomeProfile.windQOffset +
        (ctx.weatherMode === "alpine_snow" ? 0.22 : 0),
      1.0,
      2.6,
    );
    const windMoodScale = ctx.mood === "shop" ? 0.82 : 1.0;
    const windGainTarget = clamp(
      ((0.024 + Math.pow(windNorm, 0.85) * 0.14) *
        windMoodScale *
        biomeProfile.windGainScale +
        (isDroneView ? 0.028 : 0)) *
        surfaceDamp,
      0.015,
      0.22,
    );
    const windGustRateTarget = clamp(0.14 + windNorm * 0.2 + (isDroneView ? 0.04 : 0), 0.12, 0.4);
    const windGustDepthTarget = clamp(
      18 + windNorm * 78 + (isDroneView ? 18 : 0),
      15,
      115,
    );
    const windSlowDepthTarget = clamp(12 + windNorm * 52, 10, 72);
    const windSwellGainTarget = clamp(
      Math.min(windGainTarget * 0.34, 0.004 + Math.pow(windNorm, 0.9) * 0.044),
      0.003,
      0.05,
    );

    this.lastGustRateHz = windGustRateTarget;
    this.lastGustDepthHz = windGustDepthTarget;
    this.lastSwellGainDepth = windSwellGainTarget;

    if (this.windFilter) {
      setParamSmooth(this.windFilter.frequency, windFreqTarget, now, 0.28);
      setParamSmooth(this.windFilter.Q, windQTarget, now, 0.32);
    }
    if (this.windGain) {
      setParamSmooth(this.windGain.gain, windGainTarget, now, 0.28);
    }
    if (this.windGustLfo) {
      setParamSmooth(this.windGustLfo.frequency, windGustRateTarget, now, 0.45);
    }
    if (this.windGustDepth) {
      setParamSmooth(this.windGustDepth.gain, windGustDepthTarget, now, 0.35);
    }
    if (this.windSlowDepth) {
      setParamSmooth(this.windSlowDepth.gain, windSlowDepthTarget, now, 0.38);
    }
    if (this.windSwellGainDepth) {
      setParamSmooth(this.windSwellGainDepth.gain, windSwellGainTarget, now, 0.35);
    }

    // 3. Storm & Final Deluge Wash: whisper-quiet early, rises late/intense/boss, peaks in Final Flood
    const isBossMood =
      ctx.mood === "boss_p1" || ctx.mood === "boss_p2" || ctx.mood === "boss_p3";
    let stormGainTarget: number;
    if (
      (ctx.mood === "lobby" || ctx.mood === "shop") &&
      floodIntensity < 0.05
    ) {
      stormGainTarget = 0.002;
    } else if (ctx.mood === "flood") {
      stormGainTarget = clamp(0.115 + floodIntensity * 0.115, 0.09, 0.24);
    } else if (ctx.mood === "victory" || ctx.mood === "defeat") {
      stormGainTarget = clamp(0.003 + floodIntensity * 0.04, 0.002, 0.06);
    } else if (ctx.mood === "intense" || isBossMood || isLateRound) {
      const lateBoost = isLateRound ? 0.024 : 0;
      const intenseBoost =
        ctx.mood === "boss_p3"
          ? 0.048
          : ctx.mood === "boss_p2"
            ? 0.036
            : ctx.mood === "boss_p1" || ctx.mood === "intense"
              ? 0.026
              : 0;
      stormGainTarget = clamp(
        0.028 + lateBoost + intenseBoost + floodIntensity * 0.11 + windNorm * 0.015,
        0.02,
        0.21,
      );
    } else {
      stormGainTarget = clamp(
        0.002 + floodIntensity * 0.14 + Math.max(0, windNorm - 0.45) * 0.018,
        0.002,
        0.16,
      );
    }
    if (ctx.weatherMode === "rain_squall" && ctx.mood !== "lobby") {
      stormGainTarget = Math.max(stormGainTarget, 0.072 * surfaceDamp);
    }

    const stormEnergy = clamp((stormGainTarget - 0.002) / 0.22, 0, 1);
    const rainBrightLift = ctx.weatherMode === "rain_squall" ? 240 : 0;
    const stormBandFreqTarget = clamp(
      620 + stormEnergy * 480 + biomeProfile.stormFreqOffset + rainBrightLift,
      580,
      1420,
    );
    const stormLowFreqTarget = clamp(
      1500 + stormEnergy * 1100 + biomeProfile.stormFreqOffset + rainBrightLift * 1.6,
      1300,
      3100,
    );

    if (this.stormBandFilter) {
      setParamSmooth(
        this.stormBandFilter.frequency,
        stormBandFreqTarget,
        now,
        0.48,
      );
    }
    if (this.stormLowFilter) {
      setParamSmooth(
        this.stormLowFilter.frequency,
        stormLowFreqTarget,
        now,
        0.48,
      );
    }
    if (this.stormGain) {
      setParamSmooth(this.stormGain.gain, stormGainTarget, now, 0.52);
    }

    // 4. Lazy Subterranean Cavern Depth Rumble & Water-Drip Layer (subterraneanEnclosed > 0.25)
    this.cavernActive = cavernActive;
    if (cavernActive && !this.cavernInitialized) {
      this.initCavernLayer(this.bus, now);
    }
    if (this.cavernInitialized) {
      const rumbleGainTarget = cavernActive
        ? clamp(0.022 + cavernNorm * 0.088, 0.02, 0.11)
        : 0;
      const rumbleFreqTarget = clamp(138 - cavernNorm * 46, 85, 145);
      const dripGainTarget = cavernActive
        ? clamp(0.014 + cavernNorm * 0.056, 0.012, 0.07)
        : 0;

      if (this.cavernRumbleFilter) {
        setParamSmooth(this.cavernRumbleFilter.frequency, rumbleFreqTarget, now, 0.42);
      }
      if (this.cavernRumbleGain) {
        setParamSmooth(this.cavernRumbleGain.gain, rumbleGainTarget, now, 0.35);
      }
      if (this.cavernDripGain) {
        setParamSmooth(this.cavernDripGain.gain, dripGainTarget, now, 0.35);
      }
    }
  }

  /** Return current subterranean cavern rumble/drip layer state. */
  public getCavernLayerState(): CavernLayerState {
    return {
      initialized: this.cavernInitialized,
      active: this.cavernActive,
      rumbleGain: this.cavernRumbleGain?.gain.value ?? 0,
      dripGain: this.cavernDripGain?.gain.value ?? 0,
    };
  }

  /** Return current wind-speed-scaled gust rate, filter modulation depth, and amplitude swell depth. */
  public getWindSwellState(): WindSwellState {
    return {
      gustRateHz: this.lastGustRateHz,
      gustDepthHz: this.lastGustDepthHz,
      swellGainDepth: this.lastSwellGainDepth,
    };
  }

  public stop(): void {
    if (!this.running) {
      return;
    }
    this.cleanupGraph();
  }

  public isRunning(): boolean {
    return this.running;
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.stop();
    this.disposed = true;
    this.lastContext = null;
  }

  private initCavernLayer(bus: StudioAudioBus, now: number): void {
    const ctx = bus.ctx;
    const pinkBuffer = getOrCreatePinkNoiseBuffer(ctx);
    const dripBuffer = getOrCreateCavernDripBuffer(ctx);
    if (!pinkBuffer) {
      return;
    }

    const createdSources: AudioBufferSourceNode[] = [];
    const createdNodes: AudioNode[] = [];
    const trackCavern = <T extends AudioNode>(node: T): T => {
      createdNodes.push(node);
      return node;
    };

    try {
      // Deep low-pass subterranean chamber rumble
      const rumbleSource = trackCavern(ctx.createBufferSource());
      rumbleSource.buffer = pinkBuffer;
      rumbleSource.loop = true;

      const rumbleFilter = trackCavern(ctx.createBiquadFilter());
      rumbleFilter.type = "lowpass";
      setParamImmediate(rumbleFilter.frequency, 125, now);
      setParamImmediate(rumbleFilter.Q, 1.85, now);

      const rumbleGain = trackCavern(ctx.createGain());
      setParamImmediate(rumbleGain.gain, 0, now);

      rumbleSource.connect(rumbleFilter);
      rumbleFilter.connect(rumbleGain);
      rumbleGain.connect(bus.ambienceIn);
      safeStartBufferSource(rumbleSource, now, 1.41);
      createdSources.push(rumbleSource);

      // Subtle resonant cave water-drip loop
      let dripFilter: BiquadFilterNode | null = null;
      let dripGain: GainNode | null = null;
      if (dripBuffer) {
        const dripSource = trackCavern(ctx.createBufferSource());
        dripSource.buffer = dripBuffer;
        dripSource.loop = true;

        dripFilter = trackCavern(ctx.createBiquadFilter());
        dripFilter.type = "bandpass";
        setParamImmediate(dripFilter.frequency, 1180, now);
        setParamImmediate(dripFilter.Q, 2.2, now);

        dripGain = trackCavern(ctx.createGain());
        setParamImmediate(dripGain.gain, 0, now);

        dripSource.connect(dripFilter);
        dripFilter.connect(dripGain);
        dripGain.connect(bus.ambienceIn);
        safeStartBufferSource(dripSource, now, 0.25);
        createdSources.push(dripSource);
      }

      this.sources.push(...createdSources);
      this.nodes.push(...createdNodes);
      this.cavernRumbleFilter = rumbleFilter;
      this.cavernRumbleGain = rumbleGain;
      this.cavernDripFilter = dripFilter;
      this.cavernDripGain = dripGain;
      this.cavernInitialized = true;
    } catch {
      for (const src of createdSources) {
        try {
          src.stop();
        } catch {
          // Ignore stop errors on partial init
        }
      }
      for (const node of createdNodes) {
        try {
          node.disconnect();
        } catch {
          // Ignore disconnect errors on partial init
        }
      }
      this.cavernInitialized = false;
    }
  }

  /** Play a subtle, non-intrusive biome-specific wildlife ambience one-shot (bird/hawk/gull/crow). */
  public triggerBiomeWildlifeOneShot(): void {
    if (
      this.disposed ||
      !this.running ||
      !this.bus ||
      this.cavernActive
    ) {
      return;
    }
    const ctx = this.bus.ctx;
    const context = this.lastContext;
    if (!context || context.floodIntensity > 0.65) {
      return;
    }
    const now = getSafeCurrentTime(ctx);
    const theme = context.theme;

    try {
      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      setParamImmediate(filter.Q, 2.6, now);

      const gain = ctx.createGain();
      setParamImmediate(gain.gain, 0.0008, now);
      filter.connect(gain);
      gain.connect(this.bus.ambienceIn);

      if (context.weatherMode === "aurora_mist") {
        // Ethereal crystalline aurora wind-chime triad shimmer
        const auroraHz = [1046.5, 1318.5, 1568.0];
        auroraHz.forEach((hz, idx) => {
          const t0 = now + idx * 0.14;
          const osc = ctx.createOscillator();
          osc.type = "sine";
          setParamImmediate(osc.frequency, hz * (0.99 + this.wildlifeRng() * 0.02), t0);
          setParamImmediate(filter.frequency, 1480, t0);
          gain.gain.setValueAtTime(0.0008, t0);
          gain.gain.linearRampToValueAtTime(0.016, t0 + 0.05);
          gain.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.55);
          osc.connect(filter);
          if (idx === auroraHz.length - 1) {
            osc.onended = () => {
              try {
                osc.disconnect();
                filter.disconnect();
                gain.disconnect();
              } catch {
                // Safe cleanup
              }
            };
          }
          osc.start(t0);
          osc.stop(t0 + 0.58);
        });
      } else if (
        context.lightingMood === "twilight_dusk" &&
        context.weatherMode !== "rain_squall" &&
        this.wildlifeRng() < 0.55
      ) {
        // Serene 3-pulse evening twilight meadow cricket trill matching fireflies & sky-lanterns
        const baseHz = 4080 + this.wildlifeRng() * 220;
        for (let i = 0; i < 3; i++) {
          const t0 = now + i * 0.075;
          const osc = ctx.createOscillator();
          osc.type = "sine";
          setParamImmediate(osc.frequency, baseHz, t0);
          setParamImmediate(filter.frequency, 4150, t0);
          gain.gain.setValueAtTime(0.0005, t0);
          gain.gain.linearRampToValueAtTime(0.011, t0 + 0.012);
          gain.gain.exponentialRampToValueAtTime(0.0005, t0 + 0.055);
          osc.connect(filter);
          if (i === 2) {
            osc.onended = () => {
              try {
                osc.disconnect();
                filter.disconnect();
                gain.disconnect();
              } catch {
                // Safe cleanup
              }
            };
          }
          osc.start(t0);
          osc.stop(t0 + 0.06);
        }
      } else if (
        (theme === "emerald_spire" || theme === "twin_pillars") &&
        this.wildlifeRng() < 0.35
      ) {
        // Distant maritime bronze harbor buoy bell tolling softly over island waves
        const bellPartials = [261.63, 523.25, 659.25];
        filter.type = "lowpass";
        setParamImmediate(filter.frequency, 920, now);
        setParamImmediate(filter.Q, 1.2, now);
        bellPartials.forEach((hz, idx) => {
          const osc = ctx.createOscillator();
          osc.type = idx === 0 ? "sine" : "triangle";
          setParamImmediate(osc.frequency, hz * (0.992 + this.wildlifeRng() * 0.016), now);
          const peak = idx === 0 ? 0.017 : idx === 1 ? 0.009 : 0.005;
          gain.gain.setValueAtTime(0.0006, now);
          gain.gain.linearRampToValueAtTime(peak, now + 0.025);
          gain.gain.exponentialRampToValueAtTime(0.0006, now + 0.92);
          osc.connect(filter);
          if (idx === bellPartials.length - 1) {
            osc.onended = () => {
              try {
                osc.disconnect();
                filter.disconnect();
                gain.disconnect();
              } catch {
                // Safe cleanup
              }
            };
          }
          osc.start(now);
          osc.stop(now + 0.96);
        });
      } else if (theme === "canyon_arch") {
        // Distant desert canyon hawk cry (descending whistle)
        const osc = ctx.createOscillator();
        osc.type = "triangle";
        const f0 = 1950 + this.wildlifeRng() * 240;
        setParamImmediate(osc.frequency, f0, now);
        osc.frequency.exponentialRampToValueAtTime(f0 * 0.56, now + 0.34);
        setParamImmediate(filter.frequency, 1750, now);
        gain.gain.linearRampToValueAtTime(0.022, now + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.36);
        osc.connect(filter);
        osc.onended = () => {
          try {
            osc.disconnect();
            filter.disconnect();
            gain.disconnect();
          } catch {
            // Safe cleanup
          }
        };
        osc.start(now);
        osc.stop(now + 0.38);
      } else if (theme === "twin_pillars") {
        // Coastal gull double-call
        for (let i = 0; i < 2; i++) {
          const t0 = now + i * 0.19;
          const osc = ctx.createOscillator();
          osc.type = "sine";
          const f0 = 1320 + this.wildlifeRng() * 180;
          setParamImmediate(osc.frequency, f0, t0);
          osc.frequency.exponentialRampToValueAtTime(f0 * 0.72, t0 + 0.13);
          setParamImmediate(filter.frequency, 1450, t0);
          gain.gain.setValueAtTime(0.0008, t0);
          gain.gain.linearRampToValueAtTime(0.018, t0 + 0.025);
          gain.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.14);
          osc.connect(filter);
          if (i === 1) {
            osc.onended = () => {
              try {
                osc.disconnect();
                filter.disconnect();
                gain.disconnect();
              } catch {
                // Safe cleanup
              }
            };
          }
          osc.start(t0);
          osc.stop(t0 + 0.15);
        }
      } else if (theme === "mountain_spine") {
        // High-altitude wind chime / alpine crow call
        const osc = ctx.createOscillator();
        osc.type = "sawtooth";
        const f0 = 580 + this.wildlifeRng() * 90;
        setParamImmediate(osc.frequency, f0, now);
        osc.frequency.exponentialRampToValueAtTime(f0 * 0.84, now + 0.18);
        setParamImmediate(filter.frequency, 1100, now);
        gain.gain.linearRampToValueAtTime(0.016, now + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.2);
        osc.connect(filter);
        osc.onended = () => {
          try {
            osc.disconnect();
            filter.disconnect();
            gain.disconnect();
          } catch {
            // Safe cleanup
          }
        };
        osc.start(now);
        osc.stop(now + 0.22);
      } else {
        // emerald_spire: sunlit woodland 2-note songbird chirp
        const notes = [2180 + this.wildlifeRng() * 240, 2740 + this.wildlifeRng() * 220];
        notes.forEach((hz, idx) => {
          const t0 = now + idx * 0.11;
          const osc = ctx.createOscillator();
          osc.type = "sine";
          setParamImmediate(osc.frequency, hz, t0);
          osc.frequency.exponentialRampToValueAtTime(hz * 1.14, t0 + 0.07);
          setParamImmediate(filter.frequency, 2400, t0);
          gain.gain.setValueAtTime(0.0008, t0);
          gain.gain.linearRampToValueAtTime(0.018, t0 + 0.016);
          gain.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.08);
          osc.connect(filter);
          if (idx === notes.length - 1) {
            osc.onended = () => {
              try {
                osc.disconnect();
                filter.disconnect();
                gain.disconnect();
              } catch {
                // Safe cleanup
              }
            };
          }
          osc.start(t0);
          osc.stop(t0 + 0.09);
        });
      }
    } catch {
      // Safe fallback in restricted AudioContext mocks
    }
  }

  private cleanupGraph(): void {
    if (this.wildlifeTimerId !== null) {
      clearInterval(this.wildlifeTimerId);
      this.wildlifeTimerId = null;
    }
    for (const src of this.sources) {
      try {
        src.stop();
      } catch {
        // Ignore already-stopped source errors during teardown
      }
    }
    for (const osc of this.oscillators) {
      try {
        osc.stop();
      } catch {
        // Ignore already-stopped oscillator errors during teardown
      }
    }
    for (const node of this.nodes) {
      try {
        node.disconnect();
      } catch {
        // Ignore disconnect errors during teardown
      }
    }

    this.sources = [];
    this.oscillators = [];
    this.nodes = [];

    this.oceanFilter = null;
    this.oceanGain = null;
    this.oceanLfo = null;
    this.oceanLfoDepth = null;
    this.windFilter = null;
    this.windGain = null;
    this.windGustLfo = null;
    this.windGustDepth = null;
    this.windSlowDepth = null;
    this.windSwellGainDepth = null;
    this.stormBandFilter = null;
    this.stormLowFilter = null;
    this.stormGain = null;
    this.cavernRumbleFilter = null;
    this.cavernRumbleGain = null;
    this.cavernDripFilter = null;
    this.cavernDripGain = null;
    this.cavernInitialized = false;
    this.cavernActive = false;

    this.bus = null;
    this.running = false;
  }
}
