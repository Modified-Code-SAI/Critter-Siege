import { clamp } from "@critter/shared";
import type { Vec3 } from "@critter/shared";
import {
  anchorAndCancelParam,
  createSoftClipCurve,
  expRamp,
  getSafeCurrentTime,
  safeClamp,
  setParamImmediate,
  setParamSmooth,
  setParamValue,
} from "./audioUtils.js";

/** Default world SFX bus scalar ahead of master/sfx user volumes. */
export const BASE_WORLD_SFX_GAIN = 0.45;

/** Default crisp UI/cockpit foley bus scalar ahead of master/sfx user volumes. */
export const BASE_UI_SFX_GAIN = 0.45;

/** Maximum subterranean cavern reverb/echo wet send level on worldBus. */
export const CAVERN_REVERB_MAX_WET = 0.28;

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
  public readonly outputBus: AudioNode | null = null;
  public readonly worldBus: GainNode | null = null;
  public readonly worldDriveNode: WaveShaperNode | null = null;
  public readonly worldInput: AudioNode | null = null;
  public readonly uiBus: GainNode | null = null;
  public readonly musicBus: GainNode | null = null;
  public readonly musicDuckGain: GainNode | null = null;
  public readonly announcerBus: GainNode | null = null;

  private masterVolume: number;
  private sfxVolume: number;
  private uiVolume: number;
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
    this.muted = Boolean(options?.muted);

    if (!ctx) {
      return;
    }

    const optionalCtx = ctx as Partial<AudioContext>;

    // 1. Shared master safety limiter (prevents clipping across stacked blasts + brass + announcer)
    let limiter: DynamicsCompressorNode | null = null;
    if (typeof optionalCtx.createDynamicsCompressor === "function") {
      try {
        limiter = optionalCtx.createDynamicsCompressor();
        setParamValue(limiter.threshold, -2);
        setParamValue(limiter.knee, 6);
        setParamValue(limiter.ratio, 10);
        setParamValue(limiter.attack, 0.003);
        setParamValue(limiter.release, 0.12);
        limiter.connect(ctx.destination);
      } catch {
        limiter = null;
      }
    }
    const outputBus: AudioNode = limiter ?? ctx.destination;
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
  }

  /** Update master, world SFX, UI, and mute levels smoothly across all buses. */
  public setLevels(params: {
    readonly masterVolume?: number;
    readonly sfxVolume?: number;
    readonly uiVolume?: number;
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
    if (this.announcerBus) {
      setParamSmooth(this.announcerBus.gain, this.muted ? 0 : 1.0, now, 0.015);
    }
    if (this.cavernSend) {
      const targetWet = this.muted ? 0 : this.cavernWet * CAVERN_REVERB_MAX_WET;
      setParamSmooth(this.cavernSend.gain, targetWet, now, 0.05);
    }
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
      this.sharedSafetyLimiter,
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
    return clamp(BASE_WORLD_SFX_GAIN * this.masterVolume * this.sfxVolume, 0, 1);
  }

  private computeUiGain(): number {
    if (this.muted) {
      return 0;
    }
    return clamp(
      BASE_UI_SFX_GAIN * this.masterVolume * this.sfxVolume * this.uiVolume,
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
    if (typeof optionalCtx.createDelay !== "function") {
      return;
    }
    const created: AudioNode[] = [];
    try {
      const send = ctx.createGain();
      created.push(send);
      setParamValue(
        send.gain,
        this.muted ? 0 : this.cavernWet * CAVERN_REVERB_MAX_WET,
      );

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
