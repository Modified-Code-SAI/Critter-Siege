import { clamp } from "@critter/shared";
import type { SpeciesId } from "@critter/shared";
import {
  MIN_EXP_GAIN,
  deterministicJitter,
  expRamp,
  getSafeCurrentTime,
  linearRamp,
  setParamImmediate,
  setParamValue,
} from "./audioUtils.js";

/** Expressive gameplay vocalization trigger categories for Critter Siege species. */
export type VoiceBarkKind =
  | "jump"
  | "fire"
  | "hit"
  | "ko"
  | "victory"
  | "emote"
  | "turn"
  | "charge";

/** Acoustic vocal tract & timbre signature distinguishing each species' procedural voice. */
export interface SpeciesVoiceProfile {
  readonly baseHz: number;
  readonly formant1Hz: number;
  readonly formant2Hz: number;
  readonly formantQ: number;
  readonly oscType: OscillatorType;
  readonly noiseMix: number;
  readonly noiseCenterHz: number;
  readonly trillHz: number;
  readonly clickTransient: boolean;
  readonly tempoScale: number;
}

/** Distinct formant-filtered vocal profiles for all 6 Critter Siege species. */
export const SPECIES_VOICE_PROFILES: Readonly<
  Record<SpeciesId, SpeciesVoiceProfile>
> = {
  // Warm low nasal burrow grunt/chuckle
  mole: {
    baseHz: 155,
    formant1Hz: 420,
    formant2Hz: 1080,
    formantQ: 3.4,
    oscType: "triangle",
    noiseMix: 0.22,
    noiseCenterHz: 740,
    trillHz: 0,
    clickTransient: false,
    tempoScale: 1.08,
  },
  // Quick sharp high-pitched squeak/chirp
  norway_rat: {
    baseHz: 860,
    formant1Hz: 1650,
    formant2Hz: 2950,
    formantQ: 4.2,
    oscType: "sine",
    noiseMix: 0.08,
    noiseCenterHz: 2800,
    trillHz: 22,
    clickTransient: false,
    tempoScale: 0.82,
  },
  // Gravelly baritone snarl/huff
  badger: {
    baseHz: 118,
    formant1Hz: 360,
    formant2Hz: 920,
    formantQ: 2.8,
    oscType: "sawtooth",
    noiseMix: 0.34,
    noiseCenterHz: 620,
    trillHz: 0,
    clickTransient: false,
    tempoScale: 1.15,
  },
  // Bright fluttering trilled chatter
  glider_squirrel: {
    baseHz: 620,
    formant1Hz: 1420,
    formant2Hz: 2680,
    formantQ: 3.8,
    oscType: "triangle",
    noiseMix: 0.12,
    noiseCenterHz: 2400,
    trillHz: 32,
    clickTransient: false,
    tempoScale: 0.86,
  },
  // Snappy prickly snuffle/huff
  hedgehog: {
    baseHz: 340,
    formant1Hz: 880,
    formant2Hz: 1950,
    formantQ: 3.5,
    oscType: "triangle",
    noiseMix: 0.38,
    noiseCenterHz: 1850,
    trillHz: 14,
    clickTransient: false,
    tempoScale: 0.92,
  },
  // Resonant hollow percussive click-grunt
  armadillo: {
    baseHz: 210,
    formant1Hz: 540,
    formant2Hz: 1320,
    formantQ: 4.5,
    oscType: "square",
    noiseMix: 0.26,
    noiseCenterHz: 1150,
    trillHz: 0,
    clickTransient: true,
    tempoScale: 1.0,
  },
};

interface BarkSyllable {
  readonly offsetSec: number;
  readonly durationSec: number;
  readonly pitchStartMult: number;
  readonly pitchEndMult: number;
  readonly gain: number;
  readonly noiseBurst: number;
}

const BARK_PATTERNS: Readonly<Record<VoiceBarkKind, readonly BarkSyllable[]>> = {
  jump: [
    {
      offsetSec: 0,
      durationSec: 0.13,
      pitchStartMult: 0.92,
      pitchEndMult: 1.38,
      gain: 0.24,
      noiseBurst: 0.45,
    },
  ],
  fire: [
    {
      offsetSec: 0,
      durationSec: 0.16,
      pitchStartMult: 1.18,
      pitchEndMult: 0.84,
      gain: 0.28,
      noiseBurst: 0.75,
    },
  ],
  hit: [
    {
      offsetSec: 0,
      durationSec: 0.08,
      pitchStartMult: 1.48,
      pitchEndMult: 1.06,
      gain: 0.3,
      noiseBurst: 0.65,
    },
    {
      offsetSec: 0.075,
      durationSec: 0.11,
      pitchStartMult: 1.12,
      pitchEndMult: 0.72,
      gain: 0.22,
      noiseBurst: 0.4,
    },
  ],
  ko: [
    {
      offsetSec: 0,
      durationSec: 0.16,
      pitchStartMult: 1.24,
      pitchEndMult: 0.86,
      gain: 0.3,
      noiseBurst: 0.55,
    },
    {
      offsetSec: 0.14,
      durationSec: 0.24,
      pitchStartMult: 0.84,
      pitchEndMult: 0.42,
      gain: 0.26,
      noiseBurst: 0.45,
    },
  ],
  victory: [
    {
      offsetSec: 0,
      durationSec: 0.11,
      pitchStartMult: 0.96,
      pitchEndMult: 1.18,
      gain: 0.24,
      noiseBurst: 0.35,
    },
    {
      offsetSec: 0.12,
      durationSec: 0.12,
      pitchStartMult: 1.16,
      pitchEndMult: 1.36,
      gain: 0.27,
      noiseBurst: 0.35,
    },
    {
      offsetSec: 0.25,
      durationSec: 0.18,
      pitchStartMult: 1.34,
      pitchEndMult: 1.56,
      gain: 0.3,
      noiseBurst: 0.4,
    },
  ],
  emote: [
    {
      offsetSec: 0,
      durationSec: 0.11,
      pitchStartMult: 0.98,
      pitchEndMult: 1.28,
      gain: 0.25,
      noiseBurst: 0.5,
    },
    {
      offsetSec: 0.125,
      durationSec: 0.13,
      pitchStartMult: 1.22,
      pitchEndMult: 0.94,
      gain: 0.24,
      noiseBurst: 0.45,
    },
  ],
  turn: [
    {
      offsetSec: 0,
      durationSec: 0.09,
      pitchStartMult: 0.95,
      pitchEndMult: 1.22,
      gain: 0.2,
      noiseBurst: 0.35,
    },
  ],
  charge: [
    {
      offsetSec: 0,
      durationSec: 0.14,
      pitchStartMult: 0.88,
      pitchEndMult: 1.04,
      gain: 0.18,
      noiseBurst: 0.6,
    },
  ],
};

export const VOICE_BARK_GLOBAL_COOLDOWN_MS = 260;
export const VOICE_BARK_KIND_COOLDOWN_MS = 450;

function defaultNowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

/**
 * Procedural formant-filtered vocal synthesizer for Critter Siege's 6 species with
 * built-in global and per-kind cooldown throttling so AoE multi-hits never spam barks.
 */
export class SpeciesVoiceBank {
  private readonly getNowMs: () => number;
  private readonly globalCooldownMs: number;
  private readonly kindCooldownMs: number;
  private lastGlobalPlayMs = -Infinity;
  private readonly lastKindPlayMs = new Map<VoiceBarkKind, number>();
  private noiseCursorSec = 0;
  private playCounter = 0;

  public constructor(opts?: {
    nowMs?: () => number;
    globalCooldownMs?: number;
    kindCooldownMs?: number;
  }) {
    this.getNowMs = opts?.nowMs ?? defaultNowMs;
    this.globalCooldownMs = opts?.globalCooldownMs ?? VOICE_BARK_GLOBAL_COOLDOWN_MS;
    this.kindCooldownMs = opts?.kindCooldownMs ?? VOICE_BARK_KIND_COOLDOWN_MS;
  }

  /** Return true if a bark of `kind` is allowed under current global and per-kind cooldowns. */
  public canPlay(kind: VoiceBarkKind, nowMs?: number): boolean {
    const t = nowMs ?? this.getNowMs();
    if (t - this.lastGlobalPlayMs < this.globalCooldownMs) {
      return false;
    }
    const lastKind = this.lastKindPlayMs.get(kind) ?? -Infinity;
    if (t - lastKind < this.kindCooldownMs) {
      return false;
    }
    return true;
  }

  /** Clear cooldown timers (used on match reset or in tests). */
  public resetCooldowns(): void {
    this.lastGlobalPlayMs = -Infinity;
    this.lastKindPlayMs.clear();
  }

  /**
   * Synthesize a species-distinct formant-filtered vocal bark into `destination`.
   * Returns `true` when playback was scheduled, or `false` when throttled by cooldowns.
   */
  public playBark(
    ctx: AudioContext,
    destination: AudioNode,
    noiseBuffer: AudioBuffer | null,
    species: SpeciesId,
    kind: VoiceBarkKind,
    nowMs?: number,
  ): boolean {
    const tMs = nowMs ?? this.getNowMs();
    if (!this.canPlay(kind, tMs)) {
      return false;
    }
    this.lastGlobalPlayMs = tMs;
    this.lastKindPlayMs.set(kind, tMs);

    const baseProfile = SPECIES_VOICE_PROFILES[species];
    const seq = this.playCounter++;
    const pitchScale = 1 + deterministicJitter(0x4241524b, seq, 0.058);
    const formantScale = 1 + deterministicJitter(0x464f524d, seq, 0.045);
    const tempoJitter = 1 + deterministicJitter(0x54454d50, seq, 0.05);
    const profile: SpeciesVoiceProfile = {
      ...baseProfile,
      baseHz: clamp(baseProfile.baseHz * pitchScale, 55, 3400),
      formant1Hz: clamp(baseProfile.formant1Hz * formantScale, 160, 4400),
      formant2Hz: clamp(baseProfile.formant2Hz * formantScale, 320, 5600),
      tempoScale: baseProfile.tempoScale * tempoJitter,
    };
    const syllables = BARK_PATTERNS[kind];
    const now = getSafeCurrentTime(ctx);

    for (const syl of syllables) {
      const startTime = now + syl.offsetSec * profile.tempoScale;
      const dur = Math.max(0.05, syl.durationSec * profile.tempoScale);
      this.playFormantSyllable(ctx, destination, profile, syl, startTime, dur);

      if (noiseBuffer && profile.noiseMix > 0.02 && syl.noiseBurst > 0) {
        this.playBreathNoise(
          ctx,
          destination,
          noiseBuffer,
          profile,
          syl.gain * profile.noiseMix * syl.noiseBurst,
          startTime,
          dur * 0.85,
        );
      }

      if (profile.clickTransient) {
        this.playShellClick(ctx, destination, profile, startTime, syl.gain * 0.55);
      }
    }

    return true;
  }

  private playFormantSyllable(
    ctx: AudioContext,
    destination: AudioNode,
    profile: SpeciesVoiceProfile,
    syl: BarkSyllable,
    startTime: number,
    durationSec: number,
  ): void {
    const osc = ctx.createOscillator();
    osc.type = profile.oscType;

    const fStart = clamp(profile.baseHz * syl.pitchStartMult, 55, 3600);
    const fEnd = clamp(profile.baseHz * syl.pitchEndMult, 55, 3600);
    setParamImmediate(osc.frequency, fStart, startTime);
    expRamp(osc.frequency, fEnd, startTime + durationSec);

    // Optional rapid vibrato/trill for chattering species (squirrel, rat, hedgehog)
    let lfo: OscillatorNode | null = null;
    let lfoGain: GainNode | null = null;
    if (profile.trillHz > 0) {
      lfo = ctx.createOscillator();
      lfoGain = ctx.createGain();
      lfo.type = "sine";
      setParamImmediate(lfo.frequency, profile.trillHz, startTime);
      setParamValue(lfoGain.gain, Math.min(85, profile.baseHz * 0.14));
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);
    }

    // Dual parallel vocal tract formant bandpass filters (F1 + F2)
    const f1 = ctx.createBiquadFilter();
    f1.type = "bandpass";
    setParamValue(f1.Q, profile.formantQ);
    setParamImmediate(f1.frequency, profile.formant1Hz, startTime);
    expRamp(
      f1.frequency,
      clamp(profile.formant1Hz * (syl.pitchEndMult / Math.max(0.2, syl.pitchStartMult)), 160, 4800),
      startTime + durationSec,
    );

    const f2 = ctx.createBiquadFilter();
    f2.type = "bandpass";
    setParamValue(f2.Q, profile.formantQ * 1.15);
    setParamImmediate(f2.frequency, profile.formant2Hz, startTime);

    const f1Gain = ctx.createGain();
    const f2Gain = ctx.createGain();
    setParamValue(f1Gain.gain, 0.78);
    setParamValue(f2Gain.gain, 0.42);

    const env = ctx.createGain();
    const peak = clamp(syl.gain, 0.04, 0.48);
    const attack = Math.min(0.016, durationSec * 0.22);
    setParamImmediate(env.gain, MIN_EXP_GAIN, startTime);
    linearRamp(env.gain, peak, startTime + attack);
    expRamp(env.gain, MIN_EXP_GAIN, startTime + durationSec);

    osc.connect(f1);
    osc.connect(f2);
    f1.connect(f1Gain);
    f2.connect(f2Gain);
    f1Gain.connect(env);
    f2Gain.connect(env);
    env.connect(destination);

    osc.onended = () => {
      const nodes: AudioNode[] = [osc, f1, f2, f1Gain, f2Gain, env];
      if (lfo) nodes.push(lfo);
      if (lfoGain) nodes.push(lfoGain);
      for (const node of nodes) {
        try {
          node.disconnect();
        } catch {
          // Safe cleanup in restricted/mock environments
        }
      }
    };

    osc.start(startTime);
    osc.stop(startTime + durationSec + 0.015);
    if (lfo) {
      lfo.start(startTime);
      lfo.stop(startTime + durationSec + 0.015);
    }
  }

  private playBreathNoise(
    ctx: AudioContext,
    destination: AudioNode,
    noiseBuffer: AudioBuffer,
    profile: SpeciesVoiceProfile,
    peakGain: number,
    startTime: number,
    durationSec: number,
  ): void {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    setParamValue(filter.Q, 2.2);
    setParamImmediate(filter.frequency, profile.noiseCenterHz, startTime);
    expRamp(
      filter.frequency,
      Math.max(180, profile.noiseCenterHz * 0.72),
      startTime + durationSec,
    );

    const env = ctx.createGain();
    const safePeak = clamp(peakGain, 0.01, 0.32);
    setParamImmediate(env.gain, MIN_EXP_GAIN, startTime);
    linearRamp(env.gain, safePeak, startTime + Math.min(0.012, durationSec * 0.25));
    expRamp(env.gain, MIN_EXP_GAIN, startTime + durationSec);

    src.connect(filter);
    filter.connect(env);
    env.connect(destination);

    src.onended = () => {
      for (const node of [src, filter, env]) {
        try {
          node.disconnect();
        } catch {
          // Safe cleanup in restricted/mock environments
        }
      }
    };

    const bufDur =
      Number.isFinite(noiseBuffer.duration) && noiseBuffer.duration > 0.1
        ? noiseBuffer.duration
        : 2.0;
    const offset = this.noiseCursorSec % bufDur;
    this.noiseCursorSec = (this.noiseCursorSec + 0.29) % bufDur;
    src.start(startTime, offset);
    src.stop(startTime + durationSec + 0.01);
  }

  private playShellClick(
    ctx: AudioContext,
    destination: AudioNode,
    profile: SpeciesVoiceProfile,
    startTime: number,
    peakGain: number,
  ): void {
    // Hollow wooden/chitin knock transient for Plated Armadillo
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();

    osc.type = "triangle";
    setParamImmediate(osc.frequency, profile.formant2Hz * 0.85, startTime);
    expRamp(osc.frequency, profile.formant1Hz * 0.65, startTime + 0.032);

    filter.type = "bandpass";
    setParamValue(filter.Q, 5.2);
    setParamImmediate(filter.frequency, profile.formant2Hz * 0.78, startTime);

    setParamImmediate(env.gain, MIN_EXP_GAIN, startTime);
    linearRamp(env.gain, clamp(peakGain, 0.03, 0.28), startTime + 0.004);
    expRamp(env.gain, MIN_EXP_GAIN, startTime + 0.036);

    osc.connect(filter);
    filter.connect(env);
    env.connect(destination);

    osc.onended = () => {
      for (const node of [osc, filter, env]) {
        try {
          node.disconnect();
        } catch {
          // Safe cleanup in restricted/mock environments
        }
      }
    };

    osc.start(startTime);
    osc.stop(startTime + 0.042);
  }
}
