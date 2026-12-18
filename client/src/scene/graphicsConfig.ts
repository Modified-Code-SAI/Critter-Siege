export type GraphicsQuality = "low" | "medium" | "high" | "ultra";

export interface GraphicsQualityPreset {
  readonly quality: GraphicsQuality;
  readonly postProcessingEnabled: boolean;
  readonly bloomEnabled: boolean;
  readonly bloomStrength: number;
  readonly bloomRadius: number;
  readonly bloomThreshold: number;
  readonly cinematicGradeEnabled: boolean;
  readonly shadowMapSize: number;
  readonly shadowsEnabled: boolean;
  readonly maxPixelRatio: number;
  readonly maxExplosionLights: number;
  readonly debrisMultiplier: number;
  readonly oceanSegments: number;
  readonly volumetricSunEnabled: boolean;
  readonly ambientWildlifeEnabled: boolean;
  readonly dioramaBlurStrength: number;
  readonly ditherEnabled: boolean;
}

export const GRAPHICS_PRESETS: Readonly<
  Record<GraphicsQuality, GraphicsQualityPreset>
> = Object.freeze({
  low: Object.freeze({
    quality: "low",
    postProcessingEnabled: false,
    bloomEnabled: false,
    bloomStrength: 0,
    bloomRadius: 0,
    bloomThreshold: 1.0,
    cinematicGradeEnabled: false,
    shadowMapSize: 512,
    shadowsEnabled: false,
    maxPixelRatio: 1,
    maxExplosionLights: 1,
    debrisMultiplier: 0.5,
    oceanSegments: 40,
    volumetricSunEnabled: false,
    ambientWildlifeEnabled: false,
    dioramaBlurStrength: 0,
    ditherEnabled: false,
  }),
  medium: Object.freeze({
    quality: "medium",
    postProcessingEnabled: true,
    bloomEnabled: true,
    bloomStrength: 0.28,
    bloomRadius: 0.42,
    bloomThreshold: 0.9,
    cinematicGradeEnabled: true,
    shadowMapSize: 1024,
    shadowsEnabled: true,
    maxPixelRatio: 1.5,
    maxExplosionLights: 2,
    debrisMultiplier: 0.8,
    oceanSegments: 68,
    volumetricSunEnabled: true,
    ambientWildlifeEnabled: false,
    dioramaBlurStrength: 0,
    ditherEnabled: true,
  }),
  high: Object.freeze({
    quality: "high",
    postProcessingEnabled: true,
    bloomEnabled: true,
    bloomStrength: 0.35,
    bloomRadius: 0.52,
    bloomThreshold: 0.88,
    cinematicGradeEnabled: true,
    shadowMapSize: 2048,
    shadowsEnabled: true,
    maxPixelRatio: 2,
    maxExplosionLights: 3,
    debrisMultiplier: 1.0,
    oceanSegments: 96,
    volumetricSunEnabled: true,
    ambientWildlifeEnabled: true,
    dioramaBlurStrength: 0,
    ditherEnabled: true,
  }),
  ultra: Object.freeze({
    quality: "ultra",
    postProcessingEnabled: true,
    bloomEnabled: true,
    bloomStrength: 0.42,
    bloomRadius: 0.62,
    bloomThreshold: 0.86,
    cinematicGradeEnabled: true,
    shadowMapSize: 2048,
    shadowsEnabled: true,
    maxPixelRatio: 2,
    maxExplosionLights: 4,
    debrisMultiplier: 1.25,
    oceanSegments: 128,
    volumetricSunEnabled: true,
    ambientWildlifeEnabled: true,
    dioramaBlurStrength: 0.22,
    ditherEnabled: true,
  }),
});

/** Type guard verifying an unknown value is a valid GraphicsQuality tier. */
export function isGraphicsQuality(v: unknown): v is GraphicsQuality {
  return v === "low" || v === "medium" || v === "high" || v === "ultra";
}

/** Return the GraphicsQualityPreset matching `quality` (defaults safely to `"high"`). */
export function getGraphicsPreset(
  quality: GraphicsQuality,
): GraphicsQualityPreset {
  return GRAPHICS_PRESETS[quality] ?? GRAPHICS_PRESETS.high;
}

/** Resolve the initial quality preset based on whether software WebGL was detected. */
export function resolveDefaultGraphicsQuality(
  isSoftwareGl: boolean,
): GraphicsQuality {
  return isSoftwareGl ? "low" : "high";
}

/** Configuration options for the rolling-window AdaptiveQualityGovernor. */
export interface AdaptiveQualityGovernorOptions {
  /** Override mobile viewport/device detection (defaults to desktop 60Hz target <= 16.6ms; mobile targets <= 33ms). */
  readonly isMobile?: boolean;
  /** Override frame-time budget in milliseconds (defaults to 16.6ms desktop / 33.0ms mobile). */
  readonly targetFrameMs?: number;
  /** Rolling frame sample window length (defaults to 90 frames). */
  readonly windowSize?: number;
  /** Minimum 3D DPR scale factor in [0.5, 1.0] (defaults to 0.65). */
  readonly minScale?: number;
  /** Maximum 3D DPR scale factor (defaults to 1.0). */
  readonly maxScale?: number;
  /** Step size when lowering 3D DPR under load (defaults to 0.07). */
  readonly stepDown?: number;
  /** Step size when recovering 3D DPR under headroom (defaults to 0.05). */
  readonly stepUp?: number;
  /** Hysteresis cooldown frames after any scale transition to prevent thrashing (defaults to 75). */
  readonly cooldownFrames?: number;
}

/** Live telemetry snapshot exposed by AdaptiveQualityGovernor.getMetrics(). */
export interface AdaptiveQualityMetrics {
  readonly averageFrameMs: number;
  readonly p95FrameMs: number;
  readonly targetFrameMs: number;
  readonly dprScale: number;
  readonly sampleCount: number;
  readonly windowSize: number;
  readonly isMobile: boolean;
  readonly stepDownCount: number;
  readonly stepUpCount: number;
  readonly cooldownRemaining: number;
}

const DEFAULT_DESKTOP_TARGET_MS = 16.6;
const DEFAULT_MOBILE_TARGET_MS = 33.0;
const DEFAULT_WINDOW_SIZE = 90;
const DEFAULT_MIN_SCALE = 0.65;
const DEFAULT_MAX_SCALE = 1.0;
const DEFAULT_STEP_DOWN = 0.07;
const DEFAULT_STEP_UP = 0.05;
const DEFAULT_COOLDOWN_FRAMES = 75;
const MIN_SAMPLES_BEFORE_ADAPT = 30;
const STEP_DOWN_HYSTERESIS_RATIO = 1.12;
const STEP_UP_HYSTERESIS_RATIO = 0.84;

function detectMobileDevice(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  const ua = typeof navigator.userAgent === "string" ? navigator.userAgent : "";
  if (/Android|iPhone|iPad|iPod|Mobile|Tablet/i.test(ua)) {
    return true;
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    try {
      return window.matchMedia("(pointer: coarse)").matches;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Rolling 90-frame adaptive 3D DPR resolution governor.
 * Keeps crisp HTML UI at native browser resolution while smoothly stepping the Three.js
 * renderer pixel-ratio scale factor within `[0.65, 1.0] * preset.maxPixelRatio` using
 * asymmetric hysteresis and cooldown frames to prevent resolution thrashing.
 */
export class AdaptiveQualityGovernor {
  private readonly isMobile: boolean;
  private readonly targetFrameMs: number;
  private readonly windowSize: number;
  private readonly minScale: number;
  private readonly maxScale: number;
  private readonly stepDown: number;
  private readonly stepUp: number;
  private readonly cooldownFrames: number;

  private readonly samples: Float32Array;
  private readonly scratchSorted: Float32Array;
  private writeIndex = 0;
  private sampleCount = 0;
  private sampleSum = 0;

  private dprScale: number;
  private cooldownRemaining = 0;
  private stepDownCount = 0;
  private stepUpCount = 0;

  public constructor(options?: AdaptiveQualityGovernorOptions) {
    this.isMobile = options?.isMobile ?? detectMobileDevice();
    const defaultTarget = this.isMobile
      ? DEFAULT_MOBILE_TARGET_MS
      : DEFAULT_DESKTOP_TARGET_MS;
    this.targetFrameMs =
      options?.targetFrameMs !== undefined &&
      Number.isFinite(options.targetFrameMs) &&
      options.targetFrameMs > 4
        ? options.targetFrameMs
        : defaultTarget;
    this.windowSize =
      options?.windowSize !== undefined &&
      Number.isFinite(options.windowSize) &&
      options.windowSize >= 10
        ? Math.floor(options.windowSize)
        : DEFAULT_WINDOW_SIZE;
    this.minScale =
      options?.minScale !== undefined && Number.isFinite(options.minScale)
        ? Math.max(0.5, Math.min(1.0, options.minScale))
        : DEFAULT_MIN_SCALE;
    this.maxScale =
      options?.maxScale !== undefined && Number.isFinite(options.maxScale)
        ? Math.max(this.minScale, Math.min(1.0, options.maxScale))
        : DEFAULT_MAX_SCALE;
    this.stepDown =
      options?.stepDown !== undefined &&
      Number.isFinite(options.stepDown) &&
      options.stepDown > 0.005
        ? options.stepDown
        : DEFAULT_STEP_DOWN;
    this.stepUp =
      options?.stepUp !== undefined &&
      Number.isFinite(options.stepUp) &&
      options.stepUp > 0.005
        ? options.stepUp
        : DEFAULT_STEP_UP;
    this.cooldownFrames =
      options?.cooldownFrames !== undefined &&
      Number.isFinite(options.cooldownFrames) &&
      options.cooldownFrames >= 0
        ? Math.floor(options.cooldownFrames)
        : DEFAULT_COOLDOWN_FRAMES;

    this.samples = new Float32Array(this.windowSize);
    this.scratchSorted = new Float32Array(this.windowSize);
    this.dprScale = this.maxScale;
  }

  /**
   * Record one rendered frame duration in milliseconds and smoothly adjust the 3D DPR scale
   * factor when rolling average crosses hysteresis thresholds outside cooldown.
   */
  public recordFrame(dtMs: number): number {
    if (!Number.isFinite(dtMs) || dtMs <= 0 || dtMs > 1000) {
      return this.dprScale;
    }
    const clampedMs = Math.max(0.5, Math.min(250, dtMs));

    if (this.sampleCount < this.windowSize) {
      this.samples[this.writeIndex] = clampedMs;
      this.sampleSum += clampedMs;
      this.sampleCount += 1;
    } else {
      const evicted = this.samples[this.writeIndex] ?? 0;
      this.samples[this.writeIndex] = clampedMs;
      this.sampleSum += clampedMs - evicted;
    }
    this.writeIndex = (this.writeIndex + 1) % this.windowSize;

    if (this.cooldownRemaining > 0) {
      this.cooldownRemaining -= 1;
      return this.dprScale;
    }

    const minNeeded = Math.min(this.windowSize, MIN_SAMPLES_BEFORE_ADAPT);
    if (this.sampleCount < minNeeded) {
      return this.dprScale;
    }

    const avgMs = this.sampleSum / this.sampleCount;
    const highThreshold = this.targetFrameMs * STEP_DOWN_HYSTERESIS_RATIO;
    const lowThreshold = this.targetFrameMs * STEP_UP_HYSTERESIS_RATIO;

    if (avgMs > highThreshold && this.dprScale > this.minScale + 1e-4) {
      this.dprScale = Math.max(
        this.minScale,
        Number((this.dprScale - this.stepDown).toFixed(4)),
      );
      this.stepDownCount += 1;
      this.cooldownRemaining = this.cooldownFrames;
    } else if (
      avgMs < lowThreshold &&
      this.dprScale < this.maxScale - 1e-4 &&
      this.sampleCount >= Math.min(this.windowSize, Math.max(minNeeded, 45))
    ) {
      this.dprScale = Math.min(
        this.maxScale,
        Number((this.dprScale + this.stepUp).toFixed(4)),
      );
      this.stepUpCount += 1;
      this.cooldownRemaining = Math.round(this.cooldownFrames * 1.35);
    }

    return this.dprScale;
  }

  /** Return the current adaptive 3D DPR scale factor in `[minScale, maxScale]`. */
  public getScaleFactor(): number {
    return this.dprScale;
  }

  /**
   * Compute the effective Three.js renderer pixel ratio from native `devicePixelRatio`
   * and the active `GraphicsQualityPreset`, scaled by the adaptive governor factor.
   */
  public getEffectivePixelRatio(
    devicePixelRatio: number,
    preset: GraphicsQualityPreset,
  ): number {
    const safeDpr =
      Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
        ? devicePixelRatio
        : 1;
    const baseCap = Math.min(safeDpr, preset.maxPixelRatio);
    return Math.max(0.5, Number((baseCap * this.dprScale).toFixed(4)));
  }

  /** Return rolling frame-time and adaptive scaling telemetry. */
  public getMetrics(): AdaptiveQualityMetrics {
    const count = this.sampleCount;
    const averageFrameMs = count > 0 ? this.sampleSum / count : 0;
    let p95FrameMs = 0;
    if (count > 0) {
      const slice = this.scratchSorted.subarray(0, count);
      for (let i = 0; i < count; i++) {
        slice[i] = this.samples[i] ?? 0;
      }
      slice.sort();
      const p95Idx = Math.min(count - 1, Math.floor((count - 1) * 0.95));
      p95FrameMs = slice[p95Idx] ?? averageFrameMs;
    }
    return {
      averageFrameMs,
      p95FrameMs,
      targetFrameMs: this.targetFrameMs,
      dprScale: this.dprScale,
      sampleCount: count,
      windowSize: this.windowSize,
      isMobile: this.isMobile,
      stepDownCount: this.stepDownCount,
      stepUpCount: this.stepUpCount,
      cooldownRemaining: this.cooldownRemaining,
    };
  }

  /** Reset rolling frame history and restore full 3D DPR scale factor. */
  public reset(): void {
    this.samples.fill(0);
    this.writeIndex = 0;
    this.sampleCount = 0;
    this.sampleSum = 0;
    this.dprScale = this.maxScale;
    this.cooldownRemaining = 0;
    this.stepDownCount = 0;
    this.stepUpCount = 0;
  }
}
