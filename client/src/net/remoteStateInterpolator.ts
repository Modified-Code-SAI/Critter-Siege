import type { MatchState, Vec3 } from "@critter/shared";

/** Minimal world-space pose interpolated for remote online critters. */
export interface CritterPose {
  position: Vec3;
  velocity: Vec3;
  yaw: number;
  pitch: number;
}

/** Optional tuning knobs for deterministic remote critter pose interpolation. */
export interface RemoteStateInterpolatorOptions {
  /** Render delay behind incoming snapshots (ms) to absorb network jitter. Defaults to 100ms. */
  interpolationDelayMs?: number;
  /** Maximum bounded dead-reckoning window (ms) when a snapshot arrives late. Defaults to 140ms. */
  maxExtrapolationMs?: number;
  /** Euclidean distance threshold (m) above which poses snap cleanly (teleports / respawns). Defaults to 12m. */
  snapDistanceM?: number;
  /** Maximum buffered snapshot samples retained per critter. Defaults to 16. */
  maxHistoryPerCritter?: number;
}

interface PoseSample {
  timestampMs: number;
  pose: CritterPose;
  alive: boolean;
}

const DEFAULT_INTERPOLATION_DELAY_MS = 100;
const DEFAULT_MAX_EXTRAPOLATION_MS = 140;
const DEFAULT_SNAP_DISTANCE_M = 12.0;
const DEFAULT_MAX_HISTORY_PER_CRITTER = 16;
const MAX_EXTRAPOLATION_DISTANCE_M = 2.0;

function cloneVec3(v: Vec3): Vec3 {
  return { x: v.x, y: v.y, z: v.z };
}

function clonePose(pose: CritterPose): CritterPose {
  return {
    position: cloneVec3(pose.position),
    velocity: cloneVec3(pose.velocity),
    yaw: pose.yaw,
    pitch: pose.pitch,
  };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 1;
  }
  return Math.max(0, Math.min(1, value));
}

/**
 * Interpolate two radian angles along the shortest circular arc so remote critters
 * turning across ±π never spin 350 degrees in the wrong direction.
 */
export function interpolateAngleShortestArc(
  fromRad: number,
  toRad: number,
  alpha: number,
): number {
  const t = clamp01(alpha);
  const start = Number.isFinite(fromRad) ? fromRad : 0;
  const end = Number.isFinite(toRad) ? toRad : start;
  let delta = (end - start) % (Math.PI * 2);
  if (delta > Math.PI) {
    delta -= Math.PI * 2;
  } else if (delta < -Math.PI) {
    delta += Math.PI * 2;
  }
  return start + delta * t;
}

/**
 * Deterministically blend two authoritative critter poses by `alpha` in `[0, 1]`.
 * Automatically snaps to `to` when displacement exceeds `snapDistanceM` (e.g. Vine Grapple,
 * water rescue, or Gauntlet island transition) so critters never glide through solid terrain.
 */
export function interpolateCritterPose(
  from: CritterPose,
  to: CritterPose,
  alpha: number,
  options?: { snapDistanceM?: number },
): CritterPose {
  const t = clamp01(alpha);
  const snapDist = Math.max(
    0.5,
    options?.snapDistanceM ?? DEFAULT_SNAP_DISTANCE_M,
  );
  const dx = to.position.x - from.position.x;
  const dy = to.position.y - from.position.y;
  const dz = to.position.z - from.position.z;
  if (Math.hypot(dx, dy, dz) >= snapDist) {
    return clonePose(to);
  }
  return {
    position: {
      x: from.position.x + dx * t,
      y: from.position.y + dy * t,
      z: from.position.z + dz * t,
    },
    velocity: {
      x: from.velocity.x + (to.velocity.x - from.velocity.x) * t,
      y: from.velocity.y + (to.velocity.y - from.velocity.y) * t,
      z: from.velocity.z + (to.velocity.z - from.velocity.z) * t,
    },
    yaw: interpolateAngleShortestArc(from.yaw, to.yaw, t),
    pitch: from.pitch + (to.pitch - from.pitch) * t,
  };
}

/**
 * Deterministic timestamped snapshot buffer that smoothly interpolates remote critter
 * movement and orientation across jittery WebSocket snapshot arrivals with bounded
 * velocity-damped dead reckoning and automatic stage/round reset detection.
 */
export class RemoteStateInterpolator {
  private readonly interpolationDelayMs: number;
  private readonly maxExtrapolationMs: number;
  private readonly snapDistanceM: number;
  private readonly maxHistoryPerCritter: number;
  private readonly tracks = new Map<string, PoseSample[]>();
  private activeWorldKey: string | null = null;
  private clockOffsetMs: number | null = null;

  public constructor(options?: RemoteStateInterpolatorOptions) {
    this.interpolationDelayMs = Math.max(
      0,
      options?.interpolationDelayMs ?? DEFAULT_INTERPOLATION_DELAY_MS,
    );
    this.maxExtrapolationMs = Math.max(
      0,
      options?.maxExtrapolationMs ?? DEFAULT_MAX_EXTRAPOLATION_MS,
    );
    this.snapDistanceM = Math.max(
      0.5,
      options?.snapDistanceM ?? DEFAULT_SNAP_DISTANCE_M,
    );
    this.maxHistoryPerCritter = Math.max(
      2,
      Math.floor(
        options?.maxHistoryPerCritter ?? DEFAULT_MAX_HISTORY_PER_CRITTER,
      ),
    );
  }

  /** Record all critter poses from an authoritative `MatchState` snapshot (skew-safe when `serverTimeMs` is supplied). */
  public pushSnapshot(
    state: MatchState,
    receivedAtMs: number,
    serverTimeMs?: number,
  ): void {
    const worldKey = `${state.matchId}:${state.round}:${state.theme}`;
    if (this.activeWorldKey !== null && this.activeWorldKey !== worldKey) {
      this.tracks.clear();
    }
    this.activeWorldKey = worldKey;

    let sampleTimeMs = receivedAtMs;
    if (typeof serverTimeMs === "number" && Number.isFinite(serverTimeMs)) {
      const measuredOffset = serverTimeMs - receivedAtMs;
      if (this.clockOffsetMs === null) {
        this.clockOffsetMs = measuredOffset;
      } else {
        this.clockOffsetMs += (measuredOffset - this.clockOffsetMs) * 0.12;
      }
      sampleTimeMs = serverTimeMs - this.clockOffsetMs;
    }

    const liveIds = new Set<string>();
    for (const critter of state.critters) {
      liveIds.add(critter.id);
      this.pushPoseInternal(
        critter.id,
        {
          position: critter.position,
          velocity: critter.velocity,
          yaw: critter.yaw,
          pitch: critter.pitch,
        },
        sampleTimeMs,
        critter.alive,
      );
    }

    for (const trackedId of Array.from(this.tracks.keys())) {
      if (!liveIds.has(trackedId)) {
        this.tracks.delete(trackedId);
      }
    }
  }

  /** Record a single remote critter pose sample at `receivedAtMs`. */
  public pushPose(
    critterId: string,
    pose: CritterPose,
    receivedAtMs: number,
    alive = true,
  ): void {
    this.pushPoseInternal(critterId, pose, receivedAtMs, alive);
  }

  /** Sample a smoothly interpolated pose for `critterId` at `renderTimeMs`. */
  public sample(critterId: string, renderTimeMs: number): CritterPose | null {
    const samples = this.tracks.get(critterId);
    if (!samples || samples.length === 0) {
      return null;
    }

    const targetTime = renderTimeMs - this.interpolationDelayMs;
    const first = samples[0];
    const last = samples[samples.length - 1];
    if (!first || !last) {
      return null;
    }

    if (samples.length === 1 || targetTime <= first.timestampMs) {
      return clonePose(first.pose);
    }

    if (targetTime <= last.timestampMs) {
      for (let i = 0; i < samples.length - 1; i++) {
        const a = samples[i];
        const b = samples[i + 1];
        if (!a || !b) continue;
        if (targetTime >= a.timestampMs && targetTime <= b.timestampMs) {
          if (!a.alive || !b.alive) {
            return clonePose(b.pose);
          }
          const span = b.timestampMs - a.timestampMs;
          const alpha = span > 0 ? (targetTime - a.timestampMs) / span : 1;
          return interpolateCritterPose(a.pose, b.pose, alpha, {
            snapDistanceM: this.snapDistanceM,
          });
        }
      }
      return clonePose(last.pose);
    }

    if (!last.alive || this.maxExtrapolationMs <= 0) {
      return clonePose(last.pose);
    }

    // Bounded damped dead-reckoning when a packet arrives late over jittery Wi-Fi/mobile links
    const extrapMs = Math.min(
      this.maxExtrapolationMs,
      Math.max(0, targetTime - last.timestampMs),
    );
    const dtSec = extrapMs / 1000;
    const damping = 1 - 0.5 * (extrapMs / this.maxExtrapolationMs);
    const rawDx = last.pose.velocity.x * dtSec * damping;
    const rawDy = last.pose.velocity.y * dtSec * damping;
    const rawDz = last.pose.velocity.z * dtSec * damping;
    const dispLen = Math.hypot(rawDx, rawDy, rawDz);
    const scale =
      dispLen > MAX_EXTRAPOLATION_DISTANCE_M && dispLen > 1e-6
        ? MAX_EXTRAPOLATION_DISTANCE_M / dispLen
        : 1;

    return {
      position: {
        x: last.pose.position.x + rawDx * scale,
        y: last.pose.position.y + rawDy * scale,
        z: last.pose.position.z + rawDz * scale,
      },
      velocity: cloneVec3(last.pose.velocity),
      yaw: last.pose.yaw,
      pitch: last.pose.pitch,
    };
  }

  /** Sample interpolated poses for every tracked remote critter (optionally omitting the local active critter). */
  public sampleAll(
    renderTimeMs: number,
    excludeCritterId?: string | null,
  ): Map<string, CritterPose> {
    const out = new Map<string, CritterPose>();
    for (const critterId of this.tracks.keys()) {
      if (excludeCritterId && critterId === excludeCritterId) {
        continue;
      }
      const sampled = this.sample(critterId, renderTimeMs);
      if (sampled) {
        out.set(critterId, sampled);
      }
    }
    return out;
  }

  /** Clear buffered history for one critter or all critters. */
  public clear(critterId?: string): void {
    if (critterId !== undefined) {
      this.tracks.delete(critterId);
      return;
    }
    this.tracks.clear();
    this.activeWorldKey = null;
  }

  private pushPoseInternal(
    critterId: string,
    pose: CritterPose,
    receivedAtMs: number,
    alive: boolean,
  ): void {
    const safeTs = Number.isFinite(receivedAtMs) ? receivedAtMs : 0;
    const list = this.tracks.get(critterId) ?? [];
    const nextSample: PoseSample = {
      timestampMs: safeTs,
      pose: clonePose(pose),
      alive,
    };

    const last = list[list.length - 1];
    if (!last || safeTs > last.timestampMs) {
      list.push(nextSample);
    } else if (safeTs === last.timestampMs) {
      list[list.length - 1] = nextSample;
    } else {
      // Out-of-order timestamp safety: insert in sorted position
      let insertIdx = list.length;
      while (insertIdx > 0 && (list[insertIdx - 1]?.timestampMs ?? 0) > safeTs) {
        insertIdx -= 1;
      }
      if (list[insertIdx]?.timestampMs === safeTs) {
        list[insertIdx] = nextSample;
      } else {
        list.splice(insertIdx, 0, nextSample);
      }
    }

    while (list.length > this.maxHistoryPerCritter) {
      list.shift();
    }
    this.tracks.set(critterId, list);
  }
}
