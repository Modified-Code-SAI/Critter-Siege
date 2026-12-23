import { clamp, createSeededRng } from "@critter/shared";
import type { Vec3 } from "@critter/shared";
import type { AudioDynamicRangePreset } from "../profile/settingsStore.js";
import {
  anchorAndCancelParam,
  createSoftClipCurve,
  expRamp,
  getSafeCurrentTime,
  getSafeSampleRate,
  safeClamp,
  setParamImmediate,
  setParamSmooth,
  setParamValue,
} from "./audioUtils.js";

/** Default world SFX bus scalar ahead of master/sfx user volumes (calibrated for -24 +/- 2 LKFS). */
export const BASE_WORLD_SFX_GAIN = 0.38;

/** Default crisp UI/cockpit foley bus scalar ahead of master/ui user volumes. */
export const BASE_UI_SFX_GAIN = 0.4;

/** Default isolated island ambience bus scalar ahead of master/ambience user volumes. */
export const BASE_AMBIENCE_GAIN = 0.34;

/** True-peak brickwall soft-clipping ceiling (-1.0 dBTP linear = 0.891, -2.0 dBTP target = 0.794). */
export const TRUE_PEAK_CEILING_LINEAR = 0.891;
export const TRUE_PEAK_TARGET_LINEAR = 0.794;

/** Maximum subterranean cavern reverb/echo wet send level on worldBus. */
export const CAVERN_REVERB_MAX_WET = 0.28;

/** Studio dynamic-range compressor & gain calibration presets. */
export interface DynamicRangePresetSpec {
  readonly id: AudioDynamicRangePreset;
  readonly label: string;
  readonly thresholdDb: number;
  readonly kneeDb: number;
  readonly ratio: number;
  readonly attackSec: number;
  readonly releaseSec: number;
  readonly makeupGain: number;
}

export const DYNAMIC_RANGE_PRESETS: Readonly<
  Record<AudioDynamicRangePreset, DynamicRangePresetSpec>
> = {
  home_theater: {
    id: "home_theater",
    label: "Home Theater",
    thresholdDb: -10,
    kneeDb: 6,
    ratio: 2.2,
    attackSec: 0.02,
    releaseSec: 0.32,
    makeupGain: 1.0,
  },
  tv: {
    id: "tv",
    label: "TV Speakers",
    thresholdDb: -16,
    kneeDb: 6,
    ratio: 3.2,
    attackSec: 0.012,
    releaseSec: 0.24,
    makeupGain: 1.12,
  },
  headphones: {
    id: "headphones",
    label: "Headphones 3D",
    thresholdDb: -14,
    kneeDb: 6,
    ratio: 2.6,
    attackSec: 0.015,
    releaseSec: 0.28,
    makeupGain: 1.04,
  },
  night: {
    id: "night",
    label: "Night Mode",
    thresholdDb: -22,
    kneeDb: 4,
    ratio: 5.5,
    attackSec: 0.006,
    releaseSec: 0.18,
    makeupGain: 1.28,
  },
};

const CAVERN_IR_CACHE = new WeakMap<AudioContext, AudioBuffer>();

/** Generate a deterministic 2.2s stereo cavern impulse response buffer (cached per AudioContext). */
function getOrCreateCavernImpulseResponse(
  ctx: AudioContext,
): AudioBuffer | null {
  const cached = CAVERN_IR_CACHE.get(ctx);
  if (cached) return cached;
  const optionalCtx = ctx as Partial<AudioContext>;
  if (typeof optionalCtx.createBuffer !== "function") {
    return null;
  }
  const sr = getSafeSampleRate(ctx);
  const length = Math.max(256, Math.round(sr * 2.2));
  let buf: AudioBuffer;
  try {
    buf = optionalCtx.createBuffer(2, length, sr);
  } catch {
    return null;
  }
  const left = buf.getChannelData(0);
  const right = buf.getChannelData(1);
  if (!left || !right || left.length === 0 || right.length === 0) {
    return null;
  }
  const rngL = createSeededRng(0x43415645);
  const rngR = createSeededRng(0x4543484f);

  // Discrete early stone cavern slap reflections (30ms..110ms)
  const taps: ReadonlyArray<readonly [number, number, number]> = [
    [0.032, 0.42, 0.28],
    [0.048, -0.26, 0.39],
    [0.071, 0.29, -0.24],
    [0.096, -0.18, -0.22],
  ];
  for (const [sec, gL, gR] of taps) {
    const idx = Math.floor(sec * sr);
    if (idx < length) {
      left[idx] = (left[idx] ?? 0) + gL;
      right[idx] = (right[idx] ?? 0) + gR;
    }
  }

  let lpL = 0;
  let lpR = 0;
  let peak = 0;
  const predelay = Math.floor(0.025 * sr);
  for (let i = predelay; i < length; i++) {
    const u = (i - predelay) / Math.max(1, length - predelay);
    const env = Math.exp(-3.4 * u);
    const nL = rngL() * 2 - 1;
    const nR = rngR() * 2 - 1;
    lpL += 0.18 * (nL * env - lpL);
    lpR += 0.18 * (nR * env - lpR);
    left[i] = (left[i] ?? 0) + lpL * 0.52;
    right[i] = (right[i] ?? 0) + lpR * 0.52;
    peak = Math.max(peak, Math.abs(left[i] ?? 0), Math.abs(right[i] ?? 0));
  }
  if (peak > 1e-4) {
    const scale = 0.62 / peak;
    for (let i = 0; i < length; i++) {
      left[i] = (left[i] ?? 0) * scale;
      right[i] = (right[i] ?? 0) * scale;
    }
  }
  CAVERN_IR_CACHE.set(ctx, buf);
  return buf;
}

/**
 * Create a smooth soft-clipping brickwall limiter WaveShaper curve whose output never
 * exceeds `TRUE_PEAK_CEILING_LINEAR` (0.891 = -1.0 dBTP) and knee-tames above -2.0 dBTP.
 */
export function createTruePeakLimiterCurve(samples = 513): Float32Array {
  const n = Math.max(17, samples | 1);
  const curve = new Float32Array(n);
  const knee = TRUE_PEAK_TARGET_LINEAR;
  const ceiling = TRUE_PEAK_CEILING_LINEAR;
  const span = ceiling - knee;
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    const ax = Math.abs(x);
    if (ax <= knee) {
      curve[i] = x;
    } else {
      const excess = (ax - knee) / Math.max(1e-4, span);
      const shaped = knee + span * Math.tanh(excess);
      curve[i] = Math.sign(x) * Math.min(ceiling, shaped);
    }
  }
  return curve;
}

/**
 * Effective speed of sound in Critter Siege arena world units per second,
 * tuned so artillery shells (14..45 u/s) yield cinematic yet natural Doppler shifts.
 */
export const SPEED_OF_SOUND_UNITS_PER_SEC = 110;

const DUCK_ATTACK_SEC = 0.018;
const MIN_DUCK_LINEAR_GAIN = 0.06;

export interface SidechainDuckPreset {
  readonly depthDb: number;
  readonly holdSec: number;
  readonly releaseSec: number;
}

/** Studio-calibrated sidechain ducking presets for impacts, Overdrive, boss cues, and announcer. */
export const SIDECHAIN_DUCK_PRESETS = {
  heavyImpact: { depthDb: -4.8, holdSec: 0.24, releaseSec: 0.42 },
  superImpact: { depthDb: -5.5, holdSec: 0.42, releaseSec: 0.65 },
  nukeImpact: { depthDb: -6.0, holdSec: 0.85, releaseSec: 0.85 },
  overdrive: { depthDb: -5.0, holdSec: 0.5, releaseSec: 0.6 },
  announcer: { depthDb: -4.0, holdSec: 1.8, releaseSec: 0.48 },
  bossRoar: { depthDb: -5.2, holdSec: 0.55, releaseSec: 0.6 },
} as const satisfies Record<string, SidechainDuckPreset>;

export interface StudioMixGraphOptions {
  readonly masterVolume?: number;
  readonly sfxVolume?: number;
  readonly uiVolume?: number;
  readonly ambienceVolume?: number;
  readonly dynamicRangePreset?: AudioDynamicRangePreset;
  readonly muted?: boolean;
}

export interface SpatialVoiceBusOptions {
  readonly spatialEnabled?: boolean;
  readonly refDistance?: number;
  readonly maxDistance?: number;
  readonly rolloffFactor?: number;
}

export interface SpatialVoiceBusResult {
  readonly input: AudioNode;
  readonly panner: PannerNode | null;
  readonly airFilter: BiquadFilterNode | null;
  readonly nodes: AudioNode[];
}

interface ActiveSidechainDuck {
  readonly targetGain: number;
  readonly holdEndTime: number;
  readonly releaseSec: number;
}

function isFiniteVec3(v: Vec3 | null | undefined): v is Vec3 {
  return (
    v !== null &&
    v !== undefined &&
    Number.isFinite(v.x) &&
    Number.isFinite(v.y) &&
    Number.isFinite(v.z)
  );
}

/** Convert decibels (e.g. -6 dB -> ~0.501) to a finite positive linear gain scalar. */
export function dbToLinearGain(db: number): number {
  const safeDb = safeClamp(db, -60, 12, 0);
  return Math.pow(10, safeDb / 20);
}

/** Convert a positive linear gain scalar (e.g. 0.5 -> ~-6.02 dB) to decibels. */
export function linearGainToDb(gain: number): number {
  const safeGain = safeClamp(gain, 1e-4, 4, 1);
  return 20 * Math.log10(safeGain);
}

/**
 * Compute smooth high-frequency air-absorption low-pass cutoff (Hz) as a function of
 * listener-to-source distance: open 18 kHz up close, tapering smoothly to warm 3.2 kHz
 * across far cross-island distances.
 */
export function computeAirAbsorptionHz(distance: number): number {
  const d = safeClamp(distance, 0, 250, 0);
  if (d <= 6) {
    return 18000;
  }
  const norm = clamp((d - 6) / 94, 0, 1);
  return Math.round(18000 * Math.pow(3200 / 18000, Math.pow(norm, 0.85)));
}

/**
 * Compute physically-grounded velocity-relative Doppler pitch ratio (`f_obs / f_0`).
 * Returns > 1.0 when approaching the listener, 1.0 at closest pass, and < 1.0 when receding,
 * clamped safely to `[0.58, 1.52]` for any finite/non-finite inputs.
 */
export function computeDopplerPitchRatio(
  sourcePos: Vec3,
  sourceVel: Vec3,
  listenerPos: Vec3 | null | undefined,
  listenerVel?: Vec3 | null,
  speedOfSound = SPEED_OF_SOUND_UNITS_PER_SEC,
): number {
  if (
    !isFiniteVec3(sourcePos) ||
    !isFiniteVec3(sourceVel) ||
    !isFiniteVec3(listenerPos)
  ) {
    return 1.0;
  }
  const c = safeClamp(speedOfSound, 30, 600, SPEED_OF_SOUND_UNITS_PER_SEC);
  const dx = sourcePos.x - listenerPos.x;
  const dy = sourcePos.y - listenerPos.y;
  const dz = sourcePos.z - listenerPos.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 1e-4) {
    return 1.0;
  }

  const lvx = isFiniteVec3(listenerVel) ? listenerVel.x : 0;
  const lvy = isFiniteVec3(listenerVel) ? listenerVel.y : 0;
  const lvz = isFiniteVec3(listenerVel) ? listenerVel.z : 0;

  const rvx = sourceVel.x - lvx;
  const rvy = sourceVel.y - lvy;
  const rvz = sourceVel.z - lvz;

  // Radial speed approaching listener: positive when closing in, negative when receding
  const vApproach = -((rvx * dx + rvy * dy + rvz * dz) / dist);
  const clampedApproach = clamp(vApproach, -c * 0.65, c * 0.45);
  return clamp(c / (c - clampedApproach), 0.58, 1.52);
}

/**
 * Write 3D coordinates onto a PannerNode supporting both AudioParam properties
 * (`positionX/Y/Z`) and legacy `setPosition(x, y, z)`.
 */
export function applyPannerPosition(
  panner: PannerNode,
  pos: Vec3,
  now: number,
): void {
  if (!isFiniteVec3(pos)) {
    return;
  }
  if (panner.positionX && panner.positionY && panner.positionZ) {
    setParamImmediate(panner.positionX, pos.x, now);
    setParamImmediate(panner.positionY, pos.y, now);
    setParamImmediate(panner.positionZ, pos.z, now);
  } else if (typeof panner.setPosition === "function") {
    panner.setPosition(pos.x, pos.y, pos.z);
  }
}

/**
 * 3-Bus Studio Mix Graph + Sidechain Ducker for Critter Siege.
 *
 * Signal topology feeding the shared safety limiter (`outputBus`):
 * - `worldBus` (via optional soft-clipper `worldDriveNode`): 3D spatialized `HRTF` SFX,
 *   distance air-absorption EQ, and lazy cavern reverb/echo send (`cavernReverbSend`).
 * - `uiBus`: Crisp non-spatial UI/cockpit foley completely isolated from cavern reverb
 *   and explosion soft-clipping.
 * - `musicBus` -> `musicDuckGain` (sidechain ducking gain node) -> `outputBus`.
 * - `announcerBus` -> `outputBus` (dry broadcast booth channel; triggers -4.0 dB music duck).
 *
 * Fully headless-safe when constructed with `ctx = null` or constrained mock AudioContexts.
 */
export class StudioMixGraph {
  public readonly ctx: AudioContext | null;
  public readonly sharedSafetyLimiter: DynamicsCompressorNode | null = null;
  public readonly brickwallLimiter: WaveShaperNode | null = null;
  public readonly masterMakeupGain: GainNode | null = null;
  public readonly outputBus: AudioNode | null = null;
  public readonly worldBus: GainNode | null = null;
  public readonly worldDriveNode: WaveShaperNode | null = null;
  public readonly worldInput: AudioNode | null = null;
  public readonly uiBus: GainNode | null = null;
  public readonly musicBus: GainNode | null = null;
  public readonly musicDuckGain: GainNode | null = null;
  public readonly announcerBus: GainNode | null = null;
  public readonly ambienceBus: GainNode | null = null;

  private masterVolume: number;
  private sfxVolume: number;
  private uiVolume: number;
  private ambienceVolume: number;
  private dynamicRangePreset: AudioDynamicRangePreset;
  private muted: boolean;
  private cavernWet = 0;
  private disposed = false;

  private cavernSend: GainNode | null = null;
  private cavernNodes: AudioNode[] = [];
  private readonly activeDucks = new Map<string, ActiveSidechainDuck>();

  public constructor(
    ctx: AudioContext | null,
    options?: StudioMixGraphOptions,
  ) {
    this.ctx = ctx;
    this.masterVolume = safeClamp(options?.masterVolume, 0, 1, 1.0);
    this.sfxVolume = safeClamp(options?.sfxVolume, 0, 1, 1.0);
    this.uiVolume = safeClamp(options?.uiVolume, 0, 1, 1.0);
    this.ambienceVolume = safeClamp(options?.ambienceVolume, 0, 1, 0.8);
    this.dynamicRangePreset = options?.dynamicRangePreset ?? "home_theater";
    this.muted = Boolean(options?.muted);

    if (!ctx) {
      return;
    }

    const optionalCtx = ctx as Partial<AudioContext>;
    const presetSpec =
      DYNAMIC_RANGE_PRESETS[this.dynamicRangePreset] ??
      DYNAMIC_RANGE_PRESETS.home_theater;

    // 1. Shared master safety limiter + brickwall true-peak shaper (-2.0 dBTP target, -1.0 dBTP ceiling)
    let brickwall: WaveShaperNode | null = null;
    if (typeof optionalCtx.createWaveShaper === "function") {
      try {
        brickwall = optionalCtx.createWaveShaper();
        brickwall.curve = createTruePeakLimiterCurve(513) as Float32Array<ArrayBuffer>;
        brickwall.oversample = "2x";
        brickwall.connect(ctx.destination);
      } catch {
        brickwall = null;
      }
    }
    this.brickwallLimiter = brickwall;
    const postLimiterTarget: AudioNode = brickwall ?? ctx.destination;

    let limiter: DynamicsCompressorNode | null = null;
    if (typeof optionalCtx.createDynamicsCompressor === "function") {
      try {
        limiter = optionalCtx.createDynamicsCompressor();
        setParamValue(limiter.threshold, presetSpec.thresholdDb);
        setParamValue(limiter.knee, presetSpec.kneeDb);
        setParamValue(limiter.ratio, presetSpec.ratio);
        setParamValue(limiter.attack, presetSpec.attackSec);
        setParamValue(limiter.release, presetSpec.releaseSec);
        limiter.connect(postLimiterTarget);
      } catch {
        limiter = null;
      }
    }
    const outputBus: AudioNode = limiter ?? postLimiterTarget;
    this.sharedSafetyLimiter = limiter;
    this.outputBus = outputBus;

    // 2. World SFX Bus (created first -> gains[0] for full mixer backwards compatibility)
    const worldBus = ctx.createGain();
    setParamValue(worldBus.gain, this.computeWorldGain());
    worldBus.connect(outputBus);
    this.worldBus = worldBus;

    // Gentle tanh soft-clipper exclusively ahead of worldBus for warm punch on heavy blasts
    let worldDrive: WaveShaperNode | null = null;
    if (typeof optionalCtx.createWaveShaper === "function") {
      try {
        worldDrive = optionalCtx.createWaveShaper();
        worldDrive.curve = createSoftClipCurve(1.45, 257) as Float32Array<ArrayBuffer>;
        worldDrive.oversample = "2x";
        worldDrive.connect(worldBus);
      } catch {
        worldDrive = null;
      }
    }
    this.worldDriveNode = worldDrive;
    this.worldInput = worldDrive ?? worldBus;

    // 3. UI / Cockpit Bus (direct to outputBus — strictly isolated from cavern reverb & worldDrive)
    const uiBus = ctx.createGain();
    setParamValue(uiBus.gain, this.computeUiGain());
    uiBus.connect(outputBus);
    this.uiBus = uiBus;

    // 4. Music Bus -> Sidechain Ducking Gain -> Shared Safety Limiter
    const musicBus = ctx.createGain();
    setParamValue(musicBus.gain, 1.0);
    const musicDuckGain = ctx.createGain();
    setParamValue(musicDuckGain.gain, 1.0);
    musicBus.connect(musicDuckGain);
    musicDuckGain.connect(outputBus);
    this.musicBus = musicBus;
    this.musicDuckGain = musicDuckGain;

    // 5. Announcer Bus (dry broadcast channel direct to outputBus — never self-ducked, no cavern echo)
    const announcerBus = ctx.createGain();
    setParamValue(announcerBus.gain, this.muted ? 0 : 1.0);
    announcerBus.connect(outputBus);
    this.announcerBus = announcerBus;

    // 6. Isolated Ambience Bus (direct to outputBus — decoupled from music sidechain ducking)
    const ambienceBus = ctx.createGain();
    setParamValue(ambienceBus.gain, this.computeAmbienceGain());
    ambienceBus.connect(outputBus);
    this.ambienceBus = ambienceBus;
  }

  /** Update master, world SFX, UI, ambience, dynamic-range preset, and mute levels smoothly across all buses. */
  public setLevels(params: {
    readonly masterVolume?: number;
    readonly sfxVolume?: number;
    readonly uiVolume?: number;
    readonly ambienceVolume?: number;
    readonly dynamicRangePreset?: AudioDynamicRangePreset;
    readonly muted?: boolean;
  }): void {
    if (this.disposed) {
      return;
    }
    if (params.masterVolume !== undefined) {
      this.masterVolume = safeClamp(params.masterVolume, 0, 1, this.masterVolume);
    }
    if (params.sfxVolume !== undefined) {
      this.sfxVolume = safeClamp(params.sfxVolume, 0, 1, this.sfxVolume);
    }
    if (params.uiVolume !== undefined) {
      this.uiVolume = safeClamp(params.uiVolume, 0, 1, this.uiVolume);
    }
    if (params.ambienceVolume !== undefined) {
      this.ambienceVolume = safeClamp(
        params.ambienceVolume,
        0,
        1,
        this.ambienceVolume,
      );
    }
    if (params.dynamicRangePreset !== undefined) {
      this.setDynamicRangePreset(params.dynamicRangePreset);
    }
    if (params.muted !== undefined) {
      this.muted = Boolean(params.muted);
    }

    if (!this.ctx) {
      return;
    }
    const now = getSafeCurrentTime(this.ctx);
    if (this.worldBus) {
      setParamSmooth(this.worldBus.gain, this.computeWorldGain(), now, 0.015);
    }
    if (this.uiBus) {
      setParamSmooth(this.uiBus.gain, this.computeUiGain(), now, 0.015);
    }
    if (this.ambienceBus) {
      setParamSmooth(
        this.ambienceBus.gain,
        this.computeAmbienceGain(),
        now,
        0.025,
      );
    }
    if (this.announcerBus) {
      setParamSmooth(this.announcerBus.gain, this.muted ? 0 : 1.0, now, 0.015);
    }
    if (this.cavernSend) {
      const targetWet = this.muted ? 0 : this.cavernWet * CAVERN_REVERB_MAX_WET;
      setParamSmooth(this.cavernSend.gain, targetWet, now, 0.05);
    }
  }

  /** Switch between the 4 studio dynamic-range mastering presets (Home Theater, TV, Headphones, Night). */
  public setDynamicRangePreset(preset: AudioDynamicRangePreset): void {
    if (this.disposed || !(preset in DYNAMIC_RANGE_PRESETS)) {
      return;
    }
    this.dynamicRangePreset = preset;
    const spec = DYNAMIC_RANGE_PRESETS[preset];
    if (this.sharedSafetyLimiter && this.ctx) {
      const now = getSafeCurrentTime(this.ctx);
      setParamSmooth(this.sharedSafetyLimiter.threshold, spec.thresholdDb, now, 0.05);
      setParamSmooth(this.sharedSafetyLimiter.knee, spec.kneeDb, now, 0.05);
      setParamSmooth(this.sharedSafetyLimiter.ratio, spec.ratio, now, 0.05);
      setParamSmooth(this.sharedSafetyLimiter.attack, spec.attackSec, now, 0.05);
      setParamSmooth(this.sharedSafetyLimiter.release, spec.releaseSec, now, 0.05);
    }
    if (this.ctx) {
      const now = getSafeCurrentTime(this.ctx);
      if (this.worldBus) {
        setParamSmooth(this.worldBus.gain, this.computeWorldGain(), now, 0.03);
      }
      if (this.ambienceBus) {
        setParamSmooth(this.ambienceBus.gain, this.computeAmbienceGain(), now, 0.03);
      }
    }
  }

  /** Return the active dynamic-range mastering preset. */
  public getDynamicRangePreset(): AudioDynamicRangePreset {
    return this.dynamicRangePreset;
  }

  /**
   * Modulate the subterranean cavern reverb/echo send tapped exclusively off `worldBus`.
   * Lazily initializes the feedback delay network on first underground exposure (> 0.01)
   * so above-ground matches incur zero idle DSP cost and `uiBus`/`announcerBus` stay bone-dry.
   */
  public setCavernWet(enclosed: number): void {
    if (this.disposed) {
      return;
    }
    const safeEnclosed = safeClamp(enclosed, 0, 1, 0);
    this.cavernWet = safeEnclosed;

    if (!this.ctx || !this.worldBus || !this.outputBus) {
      return;
    }

    if (safeEnclosed > 0.01 && !this.cavernSend) {
      this.initCavernReverbSend(this.ctx, this.worldBus, this.outputBus);
    }

    if (this.cavernSend) {
      const targetWet = this.muted ? 0 : safeEnclosed * CAVERN_REVERB_MAX_WET;
      setParamSmooth(
        this.cavernSend.gain,
        targetWet,
        getSafeCurrentTime(this.ctx),
        0.08,
      );
    }
  }

  /** Return current normalized cavern reverb/echo enclosure level (0..1). */
  public getCavernWet(): number {
    return this.cavernWet;
  }

  /** Return the cavern send GainNode (or null until underground exposure initializes it). */
  public getCavernSendNode(): GainNode | null {
    return this.cavernSend;
  }

  /**
   * Trigger a smooth, click-free sidechain duck on `musicDuckGain`.
   *
   * @param depthDb Attenuation depth in decibels (accepts negative e.g. `-4.5` or positive magnitude `4.5`; clamped to `[0, 24]` dB).
   * @param holdSec Duration in seconds to hold full duck attenuation before releasing (clamped `[0.02, 8.0]`).
   * @param releaseSec Exponential release ramp duration back toward unity (clamped `[0.04, 4.0]`).
   * @param source Logical sidechain source key so overlapping ducks (e.g. explosion + announcer) step cleanly without premature release.
   * @returns Effective linear target gain scheduled on `musicDuckGain` (or computed target when headless).
   */
  public triggerDuck(
    depthDb: number,
    holdSec = 0.24,
    releaseSec = 0.42,
    source = "default",
  ): number {
    if (this.disposed) {
      return 1.0;
    }

    const rawMag = Number.isFinite(depthDb) ? Math.abs(depthDb) : 4.5;
    const absDb = safeClamp(rawMag, 0, 24, 4.5);
    if (absDb < 0.05) {
      return this.getCurrentDuckLinearGain();
    }

    const safeHold = safeClamp(holdSec, 0.02, 8.0, 0.24);
    const safeRelease = safeClamp(releaseSec, 0.04, 4.0, 0.42);
    const targetGain = clamp(dbToLinearGain(-absDb), MIN_DUCK_LINEAR_GAIN, 1.0);
    const sourceKey = source && source.length > 0 ? source : "default";
    const now = this.ctx ? getSafeCurrentTime(this.ctx) : 0;

    // Prune completed duck windows
    for (const [key, entry] of this.activeDucks) {
      if (entry.holdEndTime <= now) {
        this.activeDucks.delete(key);
      }
    }

    const nextHoldEnd = now + DUCK_ATTACK_SEC + safeHold;
    const prev = this.activeDucks.get(sourceKey);
    this.activeDucks.set(sourceKey, {
      targetGain:
        prev && prev.holdEndTime > nextHoldEnd
          ? Math.min(prev.targetGain, targetGain)
          : targetGain,
      holdEndTime: prev ? Math.max(prev.holdEndTime, nextHoldEnd) : nextHoldEnd,
      releaseSec: prev ? Math.max(prev.releaseSec, safeRelease) : safeRelease,
    });

    const entries = Array.from(this.activeDucks.values());
    let deepestGain = 1.0;
    for (const entry of entries) {
      if (entry.targetGain < deepestGain) {
        deepestGain = entry.targetGain;
      }
    }

    if (!this.ctx || !this.musicDuckGain) {
      return deepestGain;
    }

    const gainParam = this.musicDuckGain.gain;
    const attackEnd = now + DUCK_ATTACK_SEC;

    // Click-free anchor -> smooth exponential attack -> flat hold -> stepped exponential release
    anchorAndCancelParam(gainParam, now, 1.0);
    expRamp(gainParam, deepestGain, attackEnd);

    const boundaries = Array.from(
      new Set(entries.map((e) => e.holdEndTime)),
    ).sort((a, b) => a - b);

    let currentLevel = deepestGain;
    for (const boundary of boundaries) {
      let nextLevel = 1.0;
      let releaseDur = 0.35;
      for (const entry of entries) {
        if (entry.holdEndTime > boundary + 1e-4) {
          if (entry.targetGain < nextLevel) {
            nextLevel = entry.targetGain;
          }
        } else if (Math.abs(entry.holdEndTime - boundary) <= 1e-4) {
          if (entry.releaseSec > releaseDur) {
            releaseDur = entry.releaseSec;
          }
        }
      }
      if (nextLevel > currentLevel + 1e-4 || nextLevel >= 0.999) {
        const holdTime = Math.max(attackEnd, boundary);
        setParamImmediate(gainParam, currentLevel, holdTime);
        expRamp(gainParam, nextLevel, holdTime + releaseDur);
        currentLevel = nextLevel;
      }
    }

    return deepestGain;
  }

  /** Return the deepest currently active sidechain duck linear gain at `nowSec` (1.0 when idle). */
  public getCurrentDuckLinearGain(nowSec?: number): number {
    const now =
      nowSec !== undefined && Number.isFinite(nowSec)
        ? nowSec
        : this.ctx
          ? getSafeCurrentTime(this.ctx)
          : 0;
    let deepest = 1.0;
    for (const entry of this.activeDucks.values()) {
      if (entry.holdEndTime > now && entry.targetGain < deepest) {
        deepest = entry.targetGain;
      }
    }
    return deepest;
  }

  /** Return the deepest currently active sidechain duck attenuation in dB (0 dB when idle). */
  public getCurrentDuckDb(nowSec?: number): number {
    return linearGainToDb(this.getCurrentDuckLinearGain(nowSec));
  }

  /**
   * Create a 3D `HRTF` PannerNode + smooth distance air-absorption low-pass EQ chain
   * routed into `worldInput`. Falls back cleanly to `worldInput` when spatial audio is
   * disabled or when `createPanner` is unavailable in minimal mocks.
   */
  public createSpatialVoiceBus(
    worldPos: Vec3 | undefined,
    listenerPos: Vec3 | null,
    options?: SpatialVoiceBusOptions,
  ): SpatialVoiceBusResult | null {
    const fallback = this.worldInput ?? this.worldBus;
    const ctx = this.ctx;
    if (!ctx || !fallback) {
      return null;
    }

    const spatialEnabled = options?.spatialEnabled ?? true;
    const optionalCtx = ctx as Partial<AudioContext>;
    if (
      !spatialEnabled ||
      !isFiniteVec3(worldPos) ||
      typeof optionalCtx.createPanner !== "function"
    ) {
      return {
        input: fallback,
        panner: null,
        airFilter: null,
        nodes: [],
      };
    }

    const created: AudioNode[] = [];
    try {
      const panner = optionalCtx.createPanner();
      try {
        panner.panningModel = "HRTF";
      } catch {
        // Safe fallback to default panningModel in constrained mocks/runtimes
      }
      panner.distanceModel = "inverse";
      panner.refDistance = safeClamp(options?.refDistance, 1, 80, 14);
      panner.maxDistance = safeClamp(options?.maxDistance, 20, 600, 190);
      panner.rolloffFactor = safeClamp(options?.rolloffFactor, 0.1, 4, 0.85);

      const now = getSafeCurrentTime(ctx);
      applyPannerPosition(panner, worldPos, now);
      panner.connect(fallback);
      created.push(panner);

      let entry: AudioNode = panner;
      let airFilter: BiquadFilterNode | null = null;

      // Smooth distance air-absorption low-pass EQ + tabletop cross-island presence makeup
      if (
        isFiniteVec3(listenerPos) &&
        typeof optionalCtx.createBiquadFilter === "function"
      ) {
        try {
          const dist = Math.hypot(
            worldPos.x - listenerPos.x,
            worldPos.y - listenerPos.y,
            worldPos.z - listenerPos.z,
          );
          const airLp = optionalCtx.createBiquadFilter();
          airLp.type = "lowpass";
          setParamValue(airLp.Q, 0.7);
          setParamImmediate(airLp.frequency, computeAirAbsorptionHz(dist), now);
          airFilter = airLp;

          if (dist > 24) {
            const farNorm = clamp((dist - 24) / 76, 0, 1);
            const presenceMakeup = ctx.createGain();
            setParamValue(presenceMakeup.gain, clamp(1 + farNorm * 1.15, 1, 2.15));
            airLp.connect(presenceMakeup);
            presenceMakeup.connect(panner);
            created.push(airLp, presenceMakeup);
          } else {
            airLp.connect(panner);
            created.push(airLp);
          }
          entry = airLp;
        } catch {
          airFilter = null;
          entry = panner;
        }
      }

      return {
        input: entry,
        panner,
        airFilter,
        nodes: created,
      };
    } catch {
      for (const n of created) {
        try {
          n.disconnect();
        } catch {
          // Ignore partial cleanup errors
        }
      }
      return {
        input: fallback,
        panner: null,
        airFilter: null,
        nodes: [],
      };
    }
  }

  /** Disconnect every node owned by the StudioMixGraph cleanly (idempotent). */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.activeDucks.clear();

    const toDisconnect: Array<AudioNode | null> = [
      ...this.cavernNodes,
      this.worldDriveNode,
      this.worldBus,
      this.uiBus,
      this.musicBus,
      this.musicDuckGain,
      this.announcerBus,
      this.ambienceBus,
      this.sharedSafetyLimiter,
      this.brickwallLimiter,
    ];
    this.cavernSend = null;
    this.cavernNodes = [];

    for (const node of toDisconnect) {
      if (node && typeof node.disconnect === "function") {
        try {
          node.disconnect();
        } catch {
          // Safe cleanup in restricted environments
        }
      }
    }
  }

  private computeWorldGain(): number {
    if (this.muted) {
      return 0;
    }
    const makeup =
      DYNAMIC_RANGE_PRESETS[this.dynamicRangePreset]?.makeupGain ?? 1.0;
    return clamp(
      BASE_WORLD_SFX_GAIN * this.masterVolume * this.sfxVolume * makeup,
      0,
      1,
    );
  }

  private computeUiGain(): number {
    if (this.muted) {
      return 0;
    }
    return clamp(BASE_UI_SFX_GAIN * this.masterVolume * this.uiVolume, 0, 1);
  }

  private computeAmbienceGain(): number {
    if (this.muted) {
      return 0;
    }
    const makeup =
      DYNAMIC_RANGE_PRESETS[this.dynamicRangePreset]?.makeupGain ?? 1.0;
    return clamp(
      BASE_AMBIENCE_GAIN * this.masterVolume * this.ambienceVolume * makeup,
      0,
      1,
    );
  }

  private initCavernReverbSend(
    ctx: AudioContext,
    worldBus: GainNode,
    outputBus: AudioNode,
  ): void {
    const optionalCtx = ctx as Partial<AudioContext>;
    const created: AudioNode[] = [];
    try {
      const send = ctx.createGain();
      created.push(send);
      setParamValue(
        send.gain,
        this.muted ? 0 : this.cavernWet * CAVERN_REVERB_MAX_WET,
      );

      // Prefer lazy stereo cavern convolution IR; fall back to damped delay network in minimal mocks
      if (typeof optionalCtx.createConvolver === "function") {
        const ir = getOrCreateCavernImpulseResponse(ctx);
        if (ir) {
          const preHp = ctx.createBiquadFilter();
          preHp.type = "highpass";
          setParamValue(preHp.frequency, 130);
          setParamValue(preHp.Q, 0.7);
          const convolver = optionalCtx.createConvolver();
          convolver.normalize = true;
          convolver.buffer = ir;
          const dampLp = ctx.createBiquadFilter();
          dampLp.type = "lowpass";
          setParamValue(dampLp.frequency, 2800);
          setParamValue(dampLp.Q, 0.7);

          created.push(preHp, convolver, dampLp);
          worldBus.connect(send);
          send.connect(preHp);
          preHp.connect(convolver);
          convolver.connect(dampLp);
          dampLp.connect(outputBus);

          this.cavernSend = send;
          this.cavernNodes = created;
          return;
        }
      }

      if (typeof optionalCtx.createDelay !== "function") {
        send.disconnect();
        return;
      }

      const filter = ctx.createBiquadFilter();
      created.push(filter);
      filter.type = "lowpass";
      setParamValue(filter.frequency, 1150);
      setParamValue(filter.Q, 0.8);

      const delay = optionalCtx.createDelay(0.5);
      created.push(delay);
      setParamValue(delay.delayTime, 0.085);

      const feedback = ctx.createGain();
      created.push(feedback);
      setParamValue(feedback.gain, 0.24);

      worldBus.connect(send);
      send.connect(filter);
      filter.connect(delay);
      delay.connect(outputBus);
      delay.connect(feedback);
      feedback.connect(filter);

      this.cavernSend = send;
      this.cavernNodes = created;
    } catch {
      for (const n of created) {
        try {
          n.disconnect();
        } catch {
          // Ignore partial teardown errors
        }
      }
      this.cavernSend = null;
      this.cavernNodes = [];
    }
  }
}
