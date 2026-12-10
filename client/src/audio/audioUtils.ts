import { clamp, createSeededRng } from "@critter/shared";

/** Minimum positive gain target for WebAudio exponential ramps (which reject <= 0). */
export const MIN_EXP_GAIN = 0.0001;

const DEFAULT_SAMPLE_RATE = 44100;

/** Clamp a numeric value safely, returning `fallback` for undefined or non-finite inputs. */
export function safeClamp(
  value: number | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return clamp(value, min, max);
}

/** Read a finite, non-negative `currentTime` from an AudioContext (or 0 in mocks). */
export function getSafeCurrentTime(ctx: AudioContext): number {
  const t = ctx.currentTime;
  return Number.isFinite(t) && t >= 0 ? t : 0;
}

/** Read a safe integer sampleRate from an AudioContext within [8000, 192000]. */
export function getSafeSampleRate(
  ctx: AudioContext,
  fallback = DEFAULT_SAMPLE_RATE,
): number {
  const raw = ctx.sampleRate;
  return Number.isFinite(raw) && raw >= 8000 && raw <= 192000
    ? Math.round(raw)
    : fallback;
}

/** Directly assign an AudioParam value safely without throwing in constrained mocks. */
export function setParamValue(param: AudioParam, value: number): void {
  const safeVal = Number.isFinite(value) ? value : 0;
  try {
    param.value = safeVal;
  } catch {
    // Ignore constrained mock AudioParam errors
  }
}

/** Schedule an immediate AudioParam value at `now` with safe direct-assignment fallback. */
export function setParamImmediate(
  param: AudioParam,
  value: number,
  now: number,
): void {
  const safeVal = Number.isFinite(value) ? value : 0;
  const safeNow = Number.isFinite(now) && now >= 0 ? now : 0;
  try {
    if (typeof param.setValueAtTime === "function") {
      param.setValueAtTime(safeVal, safeNow);
      return;
    }
  } catch {
    // Fallback to direct property assignment below
  }
  setParamValue(param, safeVal);
}

/** Smoothly approach `target` with `setTargetAtTime`, falling back to direct assignment. */
export function setParamSmooth(
  param: AudioParam,
  target: number,
  now: number,
  timeConstantSec: number,
): void {
  const safeTarget = Number.isFinite(target) ? target : 0;
  const safeNow = Number.isFinite(now) && now >= 0 ? now : 0;
  const safeTc =
    Number.isFinite(timeConstantSec) && timeConstantSec > 0
      ? clamp(timeConstantSec, 0.005, 5.0)
      : 0.25;
  try {
    if (typeof param.setTargetAtTime === "function") {
      param.setTargetAtTime(safeTarget, safeNow, safeTc);
      return;
    }
  } catch {
    // Fallback to direct property assignment below
  }
  setParamValue(param, safeTarget);
}

/** Schedule a linear ramp on an AudioParam, falling back to `setParamImmediate`. */
export function linearRamp(
  param: AudioParam,
  value: number,
  endTime: number,
): void {
  const safeVal = Number.isFinite(value) ? value : 0;
  const safeEnd = Number.isFinite(endTime) && endTime >= 0 ? endTime : 0;
  try {
    if (typeof param.linearRampToValueAtTime === "function") {
      param.linearRampToValueAtTime(safeVal, safeEnd);
      return;
    }
  } catch {
    // Fallback below
  }
  setParamImmediate(param, safeVal, safeEnd);
}

/** Schedule an exponential ramp on an AudioParam with positive floor and safe fallback. */
export function expRamp(
  param: AudioParam,
  value: number,
  endTime: number,
): void {
  const safeVal = Math.max(MIN_EXP_GAIN, Number.isFinite(value) ? value : MIN_EXP_GAIN);
  const safeEnd = Number.isFinite(endTime) && endTime >= 0 ? endTime : 0;
  try {
    if (typeof param.exponentialRampToValueAtTime === "function") {
      param.exponentialRampToValueAtTime(safeVal, safeEnd);
      return;
    }
  } catch {
    // Fallback below
  }
  setParamImmediate(param, safeVal, safeEnd);
}

/**
 * Click-free AudioParam interruption helper: uses `cancelAndHoldAtTime(now)` when
 * supported, otherwise cancels future scheduled values and anchors the current
 * value at `now` with `setValueAtTime` before any new ramp starts.
 */
export function anchorAndCancelParam(
  param: AudioParam,
  now: number,
  fallbackValue = 1.0,
): number {
  const safeNow = Number.isFinite(now) && now >= 0 ? now : 0;
  const currentVal = Number.isFinite(param.value) ? param.value : fallbackValue;

  try {
    if (typeof param.cancelAndHoldAtTime === "function") {
      param.cancelAndHoldAtTime(safeNow);
      return currentVal;
    }
  } catch {
    // Fall through to cancelScheduledValues + setValueAtTime
  }

  try {
    if (typeof param.cancelScheduledValues === "function") {
      param.cancelScheduledValues(safeNow);
    }
  } catch {
    // Ignore mock cancelScheduledValues edge errors
  }
  setParamImmediate(param, currentVal, safeNow);
  return currentVal;
}

/**
 * Generate deterministic, warm Paul Kellet 7-stage pink noise with gentle air smoothing
 * and a sub-20 Hz DC blocker.
 */
export function generatePinkNoiseChannel(
  totalSamples: number,
  seed: number,
): Float32Array {
  const length = Math.max(1, Math.floor(totalSamples));
  const rng = createSeededRng(seed);
  const out = new Float32Array(length);

  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;

  let lp = 0;
  let hpPrev = 0;
  let hpOut = 0;

  for (let i = 0; i < length; i++) {
    const white = rng() + rng() - 1;

    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.969 * b2 + white * 0.153852;
    b3 = 0.8665 * b3 + white * 0.3104856;
    b4 = 0.55 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.016898;
    const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
    b6 = white * 0.115926;

    lp += 0.38 * (pink - lp);

    hpOut = 0.996 * (hpOut + lp - hpPrev);
    hpPrev = lp;

    out[i] = hpOut;
  }

  return out;
}

interface WebkitAudioGlobal {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
}

/** Resolve the standard or WebKit AudioContext constructor safely across browser & headless runtimes. */
export function getAudioContextCtor(): (typeof AudioContext) | null {
  const scope = globalThis as unknown as WebkitAudioGlobal;
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

/** Safely index an array with modulo wrapping, returning `fallback` for empty arrays. */
export function pickSafe<T>(
  arr: readonly T[],
  index: number,
  fallback: T,
): T {
  const len = arr.length;
  if (len === 0) {
    return fallback;
  }
  const normalized = ((Math.floor(index) % len) + len) % len;
  return arr[normalized] ?? fallback;
}

/** Generate a deterministic mono white-noise AudioBuffer using a fast seeded LCG. */
export function createWhiteNoiseBuffer(
  ctx: AudioContext,
  durationSec = 2.0,
  seed = 0x51a9c3,
): AudioBuffer | null {
  try {
    const sampleRate = getSafeSampleRate(ctx);
    const length = Math.max(1, Math.floor(sampleRate * durationSec));
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    let state = seed >>> 0;
    for (let i = 0; i < length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      data[i] = (state / 0xffffffff) * 2 - 1;
    }
    return buffer;
  } catch {
    return null;
  }
}

/**
 * Build a smooth tanh soft-clip transfer curve for `WaveShaperNode` warmth.
 * Normalized near unity around 0 so low-level UI/foley stays transparent while
 * hot multi-layered explosions saturate gently instead of hard-clipping.
 */
export function createSoftClipCurve(drive = 1.55, samples = 257): Float32Array {
  const safeSamples = Math.max(33, Math.floor(samples));
  const safeDrive = safeClamp(drive, 0.5, 6.0, 1.55);
  const curve = new Float32Array(safeSamples);
  const norm = Math.tanh(safeDrive);
  for (let i = 0; i < safeSamples; i++) {
    const x = (i / (safeSamples - 1)) * 2 - 1;
    curve[i] = norm > 1e-4 ? Math.tanh(x * safeDrive) / norm : x;
  }
  return curve;
}

/**
 * Fast deterministic micro-variation in `[-amplitude, +amplitude]` without `Math.random()`,
 * used to prevent identical mechanical repetition across consecutive blasts, barks, and clicks.
 */
export function deterministicJitter(
  seed: number,
  counter: number,
  amplitude: number,
): number {
  const safeAmp = safeClamp(Math.abs(amplitude), 0, 1, 0);
  if (safeAmp <= 0) {
    return 0;
  }
  let h = ((seed >>> 0) ^ Math.imul((counter + 1) >>> 0, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  const unit = (h / 0xffffffff) * 2 - 1;
  return unit * safeAmp;
}

