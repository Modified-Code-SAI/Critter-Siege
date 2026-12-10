import { clamp, clamp01 } from "@critter/shared";
import type { Vec3 } from "@critter/shared";

export const GRAPPLE_LAUNCH_DURATION_SEC = 0.2;
export const GRAPPLE_PULL_DURATION_SEC = 0.55;
export const GRAPPLE_LATCH_HOLD_SEC = 0.055;

export interface GrappleAnimOptions {
  /** Scale launch & pull durations proportionally with grapple distance (3m snappy, 18m weighty). */
  readonly scaleWithDistance?: boolean;
  /** Optional taut-latch anticipation beat in seconds before reel-in starts. */
  readonly latchHoldSec?: number;
}

export interface GrappleAnimState {
  readonly from: Vec3;
  readonly to: Vec3;
  readonly isPodPull: boolean;
  elapsedSec: number;
  readonly launchDurationSec: number;
  readonly latchHoldSec: number;
  readonly pullDurationSec: number;
  latchTriggered: boolean;
  arrivalTriggered: boolean;
}

export interface GrappleAnimFrame {
  readonly phase: "launch" | "pull" | "done";
  readonly critterPos: Vec3;
  readonly tetherFrom: Vec3;
  readonly tetherTo: Vec3;
  readonly justLatched: boolean;
  readonly justArrived: boolean;
  /** Distance-scaled landing squash & camera kick intensity in [0.45..1.25] (0 for pod pulls). */
  readonly arrivalIntensity: number;
  /** Normalized pull reel-in progress in [0..1]. */
  readonly pullProgress: number;
}

function cloneVec3(v: Vec3): Vec3 {
  return { x: v.x, y: v.y, z: v.z };
}

function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

/**
 * Create a two-stage Vine Grapple animation state (`launch` hook extension -> `pull` reel-in or pod retraction).
 * Pass `options.scaleWithDistance` / `options.latchHoldSec` for snappy distance-scaled timing and taut-latch pause.
 */
export function createGrappleAnimState(
  from: Vec3,
  to: Vec3,
  isPodPull = false,
  options?: GrappleAnimOptions,
): GrappleAnimState {
  const dist = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
  const scaleWithDist = Boolean(options?.scaleWithDistance);
  const launchDurationSec = scaleWithDist
    ? clamp(0.11 + dist * 0.007, 0.12, 0.24)
    : GRAPPLE_LAUNCH_DURATION_SEC;
  const pullDurationSec = scaleWithDist
    ? clamp(0.26 + dist * 0.02, 0.3, 0.62)
    : GRAPPLE_PULL_DURATION_SEC;
  const latchHoldSec =
    options?.latchHoldSec !== undefined && Number.isFinite(options.latchHoldSec)
      ? clamp(options.latchHoldSec, 0, 0.16)
      : 0;

  return {
    from: cloneVec3(from),
    to: cloneVec3(to),
    isPodPull,
    elapsedSec: 0,
    launchDurationSec,
    latchHoldSec,
    pullDurationSec,
    latchTriggered: false,
    arrivalTriggered: false,
  };
}

/** Convenience factory creating a snappy distance-scaled grapple animation with taut-latch anticipation beat. */
export function createScaledGrappleAnimState(
  from: Vec3,
  to: Vec3,
  isPodPull = false,
): GrappleAnimState {
  return createGrappleAnimState(from, to, isPodPull, {
    scaleWithDistance: true,
    latchHoldSec: GRAPPLE_LATCH_HOLD_SEC,
  });
}

/**
 * Advance a two-stage Vine Grapple animation by `dtSec` and compute the current
 * critter position, taut vine tether endpoints, and one-shot latch / arrival trigger flags.
 */
export function stepGrappleAnim(
  state: GrappleAnimState,
  dtSec: number,
): GrappleAnimFrame {
  const safeDt = Number.isFinite(dtSec) ? Math.max(0, dtSec) : 0;
  state.elapsedSec += safeDt;

  const launchDur = Math.max(1e-4, state.launchDurationSec);
  const holdDur = Math.max(0, state.latchHoldSec ?? 0);
  const pullDur = Math.max(1e-4, state.pullDurationSec);
  const pullStart = launchDur + holdDur;
  const totalDur = pullStart + pullDur;

  const dist = Math.hypot(
    state.to.x - state.from.x,
    state.to.y - state.from.y,
    state.to.z - state.from.z,
  );
  const arrivalIntensity = state.isPodPull
    ? 0
    : clamp(0.45 + dist * 0.045, 0.45, 1.25);

  if (state.elapsedSec < launchDur) {
    const t = clamp01(state.elapsedSec / launchDur);
    const eased = 1 - (1 - t) ** 3;
    return {
      phase: "launch",
      critterPos: cloneVec3(state.from),
      tetherFrom: cloneVec3(state.from),
      tetherTo: lerpVec3(state.from, state.to, eased),
      justLatched: false,
      justArrived: false,
      arrivalIntensity,
      pullProgress: 0,
    };
  }

  let justLatched = false;
  if (!state.latchTriggered) {
    state.latchTriggered = true;
    justLatched = true;
  }

  if (state.elapsedSec >= totalDur) {
    let justArrived = false;
    if (!state.arrivalTriggered) {
      state.arrivalTriggered = true;
      justArrived = true;
    }
    const finalPos = state.isPodPull
      ? cloneVec3(state.from)
      : cloneVec3(state.to);
    return {
      phase: "done",
      critterPos: finalPos,
      tetherFrom: cloneVec3(finalPos),
      tetherTo: cloneVec3(finalPos),
      justLatched,
      justArrived,
      arrivalIntensity,
      pullProgress: 1,
    };
  }

  // Optional taut-latch anticipation pause: tether snaps tight on target before critter launches
  if (state.elapsedSec < pullStart) {
    return {
      phase: "pull",
      critterPos: cloneVec3(state.from),
      tetherFrom: cloneVec3(state.from),
      tetherTo: cloneVec3(state.to),
      justLatched,
      justArrived: false,
      arrivalIntensity,
      pullProgress: 0,
    };
  }

  const rawT = clamp01((state.elapsedSec - pullStart) / pullDur);
  const u = rawT * rawT * (3 - 2 * rawT);

  if (state.isPodPull) {
    return {
      phase: "pull",
      critterPos: cloneVec3(state.from),
      tetherFrom: cloneVec3(state.from),
      tetherTo: lerpVec3(state.to, state.from, u),
      justLatched,
      justArrived: false,
      arrivalIntensity,
      pullProgress: rawT,
    };
  }

  const arcLift = Math.sin(rawT * Math.PI) * Math.min(1.15, dist * 0.085);
  const critterPos: Vec3 = {
    x: state.from.x + (state.to.x - state.from.x) * u,
    y: state.from.y + (state.to.y - state.from.y) * u + arcLift,
    z: state.from.z + (state.to.z - state.from.z) * u,
  };

  return {
    phase: "pull",
    critterPos,
    tetherFrom: cloneVec3(critterPos),
    tetherTo: cloneVec3(state.to),
    justLatched,
    justArrived: false,
    arrivalIntensity,
    pullProgress: rawT,
  };
}
