import { GADGET_CATALOG } from "./catalog.js";
import { clamp, directionFromYawPitch } from "./math.js";
import {
  GALE_SCATTER_REACH,
  GRAVITY,
  getGravityScale,
  getLaunchSpeedBounds,
  powerFromLaunchSpeed,
  simulateAimLandingPoint,
} from "./physics.js";
import type { SdfWorld } from "./sdf.js";
import type { GadgetId, MapScale, Vec3 } from "./types.js";

/** Trajectory elevation preference: low flat direct shot vs high arcing mortar lob. */
export type BallisticArcMode = "direct" | "lob";

/** Input parameters for deterministic wind-compensated ballistic aim solving. */
export interface BallisticSolveOptions {
  origin: Vec3;
  target: Vec3;
  gadgetId: GadgetId;
  wind: Vec3;
  arcMode: BallisticArcMode;
  waterLevel?: number;
  /** Optional launch speed multiplier (e.g. 1.12 for Quill Hedgehog passive). */
  speedMultiplier?: number;
  /** When true, automatically tries the alternate arc mode if the requested mode is blocked or out of range. */
  allowFallbackArcMode?: boolean;
}

/** Result returned by solveBallisticAim() with verified terrain-checked landing accuracy. */
export interface BallisticSolveResult {
  yaw: number;
  pitch: number;
  power: number;
  arcModeUsed: BallisticArcMode;
  landingPoint: Vec3;
  errorMeters: number;
  solved: boolean;
}

const SOLVER_MIN_POWER = 0.15;
const SOLVER_MAX_POWER = 1.0;
const SOLVER_MIN_PITCH = -0.82;
const SOLVER_MAX_PITCH = 1.14;
const DIRECT_MAX_PITCH = 0.68;
const LOB_MIN_PITCH = 0.62;
const SOLVED_ERROR_THRESHOLD_M = 1.8;

interface AnalyticalCandidate {
  t: number;
  yaw: number;
  pitch: number;
  power: number;
  score: number;
}

/** Return the clean preset elevation pitch (radians) for a given arc mode and gadget. */
export function getArcPresetPitch(
  arcMode: BallisticArcMode,
  gadgetId: GadgetId,
): number {
  if (gadgetId === "burrow_bore") {
    return arcMode === "lob" ? 0.44 : 0.12;
  }
  if (gadgetId === "seeker_firefly") {
    return arcMode === "lob" ? 0.62 : 0.3;
  }
  return arcMode === "lob" ? 0.96 : 0.32;
}

function solveAnalyticalForTime(
  origin: Vec3,
  target: Vec3,
  t: number,
  wx: number,
  wy: number,
  wz: number,
  gravity: number,
  gadgetId: GadgetId,
  mapScale: MapScale,
  speedMultiplier = 1.0,
): {
  yaw: number;
  pitch: number;
  rawPitch: number;
  power: number;
  rawPower: number;
} | null {
  if (!Number.isFinite(t) || t <= 0.05) {
    return null;
  }
  // Match sampleAimArc's semi-implicit Euler step (SIM_DT = 0.025): sum_{k=1..N} k*dt^2 = 0.5 * t * (t + dt)
  const halfT2 = 0.5 * t * (t + 0.025);
  const vx = (target.x - origin.x - wx * halfT2) / t;
  const vy = (target.y - origin.y - (wy - gravity) * halfT2) / t;
  const vz = (target.z - origin.z - wz * halfT2) / t;
  const speed = Math.hypot(vx, vy, vz);
  if (!Number.isFinite(speed) || speed < 1e-4) {
    return null;
  }
  const rawPower = powerFromLaunchSpeed(
    gadgetId,
    speed,
    mapScale,
    speedMultiplier,
  );
  const horizSpeed = Math.hypot(vx, vz);
  const yaw = Math.atan2(vx, vz);
  const rawPitch = Math.atan2(vy, Math.max(1e-5, horizSpeed));
  return {
    yaw,
    pitch: clamp(rawPitch, SOLVER_MIN_PITCH, SOLVER_MAX_PITCH),
    rawPitch,
    power: clamp(rawPower, SOLVER_MIN_POWER, SOLVER_MAX_POWER),
    rawPower,
  };
}

function evaluateCandidateOnWorld(
  world: SdfWorld,
  opts: BallisticSolveOptions,
  yaw: number,
  pitch: number,
  power: number,
): { landingPoint: Vec3; errorMeters: number } {
  const dir = directionFromYawPitch(yaw, pitch);
  let landingPoint = simulateAimLandingPoint(
    world,
    {
      gadgetId: opts.gadgetId,
      origin: opts.origin,
      direction: dir,
      power,
      ...(opts.gadgetId === "seeker_firefly" ? { droneTarget: opts.target } : {}),
      ...(opts.waterLevel !== undefined ? { waterLevel: opts.waterLevel } : {}),
      ...(opts.speedMultiplier !== undefined
        ? { speedMultiplier: opts.speedMultiplier }
        : {}),
    },
    opts.wind,
    opts.waterLevel,
    opts.speedMultiplier,
  );
  // spore_burst splits in mid-air after bouncing and rains 5 bomblets straight down onto the ground beneath it
  if (
    opts.gadgetId === "spore_burst" &&
    !world.isSolid(landingPoint.x, landingPoint.y, landingPoint.z)
  ) {
    const surfY = world.getSurfaceY(landingPoint.x, landingPoint.z);
    const minWater = opts.waterLevel ?? 1.5;
    if (surfY !== null && surfY <= landingPoint.y + 0.5 && surfY > minWater) {
      landingPoint = { x: landingPoint.x, y: surfY + 0.1, z: landingPoint.z };
    }
  }
  const errorMeters = Math.hypot(
    landingPoint.x - opts.target.x,
    landingPoint.y - opts.target.y,
    landingPoint.z - opts.target.z,
  );
  return { landingPoint, errorMeters };
}

function solveSingleArcMode(
  world: SdfWorld,
  opts: BallisticSolveOptions,
  arcMode: BallisticArcMode,
): BallisticSolveResult {
  const { origin, target, gadgetId, wind } = opts;
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const dz = target.z - origin.z;
  const horizDist = Math.hypot(dx, dz);

  // Special case: Gale Scatter (quake_club) fires an instant cone blast directly along aim ray
  if (gadgetId === "quake_club") {
    const yaw = Math.atan2(dx, dz);
    const rawPitch = Math.atan2(dy, Math.max(1e-5, horizDist));
    const pitch = clamp(rawPitch, SOLVER_MIN_PITCH, SOLVER_MAX_PITCH);
    const power = 0.85;
    const totalDist = Math.hypot(dx, dy, dz);
    const dir = directionFromYawPitch(yaw, pitch);
    const reachDist = Math.min(totalDist, GALE_SCATTER_REACH);
    const landingPoint: Vec3 = {
      x: origin.x + dir.x * reachDist,
      y: origin.y + dir.y * reachDist,
      z: origin.z + dir.z * reachDist,
    };
    const errorMeters = Math.hypot(
      landingPoint.x - target.x,
      landingPoint.y - target.y,
      landingPoint.z - target.z,
    );
    return {
      yaw,
      pitch,
      power,
      arcModeUsed: "direct",
      landingPoint,
      errorMeters,
      solved:
        totalDist <= GALE_SCATTER_REACH &&
        errorMeters <= SOLVED_ERROR_THRESHOLD_M,
    };
  }

  // Special case: Seeker Firefly homes onto droneTarget automatically
  if (gadgetId === "seeker_firefly") {
    const yaw = Math.atan2(dx, dz);
    const pitch = getArcPresetPitch(arcMode, gadgetId);
    const maxSpan = world.mapScale === "grand" ? 110 : 52;
    const power = clamp(horizDist / maxSpan, 0.35, 0.85);
    const evalRes = evaluateCandidateOnWorld(world, opts, yaw, pitch, power);
    return {
      yaw,
      pitch,
      power,
      arcModeUsed: arcMode,
      landingPoint: evalRes.landingPoint,
      errorMeters: evalRes.errorMeters,
      solved: evalRes.errorMeters <= SOLVED_ERROR_THRESHOLD_M + 1.5,
    };
  }

  const gadget = GADGET_CATALOG[gadgetId];
  const gravScale = getGravityScale(gadgetId);
  const gravity = GRAVITY * gravScale;
  const wx = gadget.windAffected && Number.isFinite(wind.x) ? wind.x : 0;
  const wy = gadget.windAffected && Number.isFinite(wind.y) ? wind.y : 0;
  const wz = gadget.windAffected && Number.isFinite(wind.z) ? wind.z : 0;
  const speedMult = opts.speedMultiplier ?? 1.0;
  const { max: maxSpd } = getLaunchSpeedBounds(
    gadgetId,
    world.mapScale,
    speedMult,
  );

  // Sweep flight times analytically to gather valid direct or lob trajectories
  const maxFlightSec =
    gadgetId === "burrow_bore"
      ? world.mapScale === "grand"
        ? 4.2
        : 3.0
      : world.mapScale === "grand"
        ? 7.8
        : 5.4;
  const sampleCount = 44;
  const matching: AnalyticalCandidate[] = [];
  const allValid: AnalyticalCandidate[] = [];

  for (let i = 0; i < sampleCount; i++) {
    const frac = i / (sampleCount - 1);
    const t = 0.22 + frac * (maxFlightSec - 0.22);
    const sol = solveAnalyticalForTime(
      origin,
      target,
      t,
      wx,
      wy,
      wz,
      gravity,
      gadgetId,
      world.mapScale,
      speedMult,
    );
    if (!sol) continue;
    if (
      sol.rawPower < SOLVER_MIN_POWER - 0.03 ||
      sol.rawPower > SOLVER_MAX_POWER + 0.03
    ) {
      continue;
    }
    if (
      sol.rawPitch < SOLVER_MIN_PITCH - 0.06 ||
      sol.rawPitch > SOLVER_MAX_PITCH + 0.06
    ) {
      continue;
    }

    const desiredPitch =
      arcMode === "lob"
        ? gadgetId === "burrow_bore"
          ? 0.42
          : 0.94
        : gadgetId === "burrow_bore"
          ? 0.1
          : 0.34;
    const pitchDist = Math.abs(sol.pitch - desiredPitch);
    const edgePenalty =
      sol.power < 0.18 || sol.power > 0.98 ? 0.35 : 0;
    const candidate: AnalyticalCandidate = {
      t,
      yaw: sol.yaw,
      pitch: sol.pitch,
      power: sol.power,
      score: pitchDist + edgePenalty,
    };
    allValid.push(candidate);

    const pitchFitsMode =
      gadgetId === "burrow_bore"
        ? arcMode === "lob"
          ? sol.pitch >= 0.22
          : sol.pitch <= 0.32
        : arcMode === "lob"
          ? sol.pitch >= LOB_MIN_PITCH
          : sol.pitch <= DIRECT_MAX_PITCH;
    if (pitchFitsMode) {
      matching.push(candidate);
    }
  }

  const pool = matching.length > 0 ? matching : allValid;
  pool.sort((a, b) => a.score - b.score);

  // Pick up to 8 well-spread candidates (best score + highest clearance angles to clear ridges/arches)
  const finalists: AnalyticalCandidate[] = [];
  for (const cand of pool) {
    if (finalists.length >= 6) break;
    if (
      finalists.length < 2 ||
      finalists.every((f) => Math.abs(f.pitch - cand.pitch) >= 0.08)
    ) {
      finalists.push(cand);
    }
  }
  if (pool.length > 0) {
    const byHighestPitch = [...pool].sort((a, b) => b.pitch - a.pitch);
    for (const highCand of byHighestPitch) {
      if (finalists.length >= 8) break;
      if (finalists.every((f) => Math.abs(f.pitch - highCand.pitch) >= 0.08)) {
        finalists.push(highCand);
      }
    }
  }
  const firstFinalist = finalists[0];
  if (!firstFinalist) {
    // Target is outside ballistic reach — aim wind-compensated maximum-range arc toward target
    const fallbackT = clamp(horizDist / Math.max(12, maxSpd * 0.72), 1.4, maxFlightSec * 0.75);
    const compX = dx - 0.5 * wx * fallbackT * fallbackT;
    const compZ = dz - 0.5 * wz * fallbackT * fallbackT;
    const yaw = Math.atan2(compX, compZ);
    const pitch =
      arcMode === "lob"
        ? clamp(0.84 + Math.atan2(dy, Math.max(8, horizDist)) * 0.35, 0.65, 1.08)
        : clamp(0.58 + Math.atan2(dy, Math.max(8, horizDist)) * 0.45, 0.22, 0.78);
    const power = SOLVER_MAX_POWER;
    const evalRes = evaluateCandidateOnWorld(world, opts, yaw, pitch, power);
    return {
      yaw,
      pitch,
      power,
      arcModeUsed: arcMode,
      landingPoint: evalRes.landingPoint,
      errorMeters: evalRes.errorMeters,
      solved: evalRes.errorMeters <= SOLVED_ERROR_THRESHOLD_M,
    };
  }

  let bestCand = firstFinalist;
  let bestEval = evaluateCandidateOnWorld(
    world,
    opts,
    bestCand.yaw,
    bestCand.pitch,
    bestCand.power,
  );
  for (let i = 1; i < finalists.length; i++) {
    const c = finalists[i];
    if (!c) continue;
    const ev = evaluateCandidateOnWorld(world, opts, c.yaw, c.pitch, c.power);
    if (ev.errorMeters < bestEval.errorMeters - 0.05) {
      bestCand = c;
      bestEval = ev;
    }
  }

  // Residual correction to eliminate discrete Euler integration drift (and spore_burst bounce offset)
  let refinedYaw = bestCand.yaw;
  let refinedPitch = bestCand.pitch;
  let refinedPower = bestCand.power;
  let refinedEval = bestEval;
  let virtualTarget: Vec3 = { ...target };

  // For spore_burst, also probe shortened pre-bounce landing targets so the post-bounce canister lands on target
  if (gadgetId === "spore_burst" && refinedEval.errorMeters > SOLVED_ERROR_THRESHOLD_M && horizDist > 6.0) {
    const ux = dx / horizDist;
    const uz = dz / horizDist;
    for (const pullback of [3.5, 6.5, 9.5]) {
      if (pullback >= horizDist - 2.0) continue;
      const preTarget: Vec3 = {
        x: target.x - ux * pullback,
        y: target.y,
        z: target.z - uz * pullback,
      };
      const preSol = solveAnalyticalForTime(
        origin,
        preTarget,
        bestCand.t,
        wx,
        wy,
        wz,
        gravity,
        gadgetId,
        world.mapScale,
        speedMult,
      );
      if (!preSol) continue;
      const preEval = evaluateCandidateOnWorld(
        world,
        opts,
        preSol.yaw,
        preSol.pitch,
        preSol.power,
      );
      if (preEval.errorMeters < refinedEval.errorMeters) {
        refinedYaw = preSol.yaw;
        refinedPitch = preSol.pitch;
        refinedPower = preSol.power;
        refinedEval = preEval;
        virtualTarget = preTarget;
      }
    }
  }

  const maxRefineIters = gadgetId === "spore_burst" ? 5 : 2;
  const maxRefineResidual = gadgetId === "spore_burst" ? 18.0 : 8.0;

  for (let iter = 0; iter < maxRefineIters && refinedEval.errorMeters > 0.25; iter++) {
    const errX = target.x - refinedEval.landingPoint.x;
    const errY = target.y - refinedEval.landingPoint.y;
    const errZ = target.z - refinedEval.landingPoint.z;
    // Skip residual push if the shell clearly hit an intervening ridge far short of target
    if (Math.hypot(errX, errY, errZ) > maxRefineResidual) {
      break;
    }
    let improved = false;
    for (const gain of gadgetId === "spore_burst" ? [0.75, 0.4] : [0.85]) {
      const nextVirtual: Vec3 = {
        x: virtualTarget.x + errX * gain,
        y: virtualTarget.y + errY * Math.min(0.55, gain),
        z: virtualTarget.z + errZ * gain,
      };
      const nextSol = solveAnalyticalForTime(
        origin,
        nextVirtual,
        bestCand.t,
        wx,
        wy,
        wz,
        gravity,
        gadgetId,
        world.mapScale,
        speedMult,
      );
      if (!nextSol) continue;
      const nextEval = evaluateCandidateOnWorld(
        world,
        opts,
        nextSol.yaw,
        nextSol.pitch,
        nextSol.power,
      );
      if (nextEval.errorMeters < refinedEval.errorMeters) {
        refinedYaw = nextSol.yaw;
        refinedPitch = nextSol.pitch;
        refinedPower = nextSol.power;
        refinedEval = nextEval;
        virtualTarget = nextVirtual;
        improved = true;
        break;
      }
    }
    if (!improved) {
      break;
    }
  }

  return {
    yaw: refinedYaw,
    pitch: refinedPitch,
    power: refinedPower,
    arcModeUsed: arcMode,
    landingPoint: refinedEval.landingPoint,
    errorMeters: refinedEval.errorMeters,
    solved: refinedEval.errorMeters <= SOLVED_ERROR_THRESHOLD_M,
  };
}

/** Projected wind-drift telemetry comparing a wind-curved landing point to a calm-air landing point. */
export interface WindDriftReadout {
  /** Signed lateral drift in meters along the shooter's right-hand axis (+right, -left). */
  lateralMeters: number;
  /** Signed range shift in meters along the shooter's forward aim axis (+tailwind push, -headwind pull). */
  rangeMeters: number;
  /** Total horizontal wind drift distance in meters. */
  totalMeters: number;
  /** Calm-air landing coordinates (without wind) for 3D Optic Visor reference placement. */
  calmLandingPoint: Vec3;
}

/**
 * Project the horizontal wind displacement `(windLanding - calmLanding)` onto the
 * shooter's forward aim axis (`rangeMeters`) and right-hand axis (`lateralMeters`).
 */
export function computeWindDriftReadout(
  aimDirection: Vec3,
  windLandingPoint: Vec3,
  calmLandingPoint: Vec3,
): WindDriftReadout {
  const driftX = windLandingPoint.x - calmLandingPoint.x;
  const driftZ = windLandingPoint.z - calmLandingPoint.z;
  const totalMeters = Math.hypot(driftX, driftZ);

  const horizLen = Math.hypot(aimDirection.x, aimDirection.z);
  if (horizLen < 1e-4) {
    return {
      lateralMeters: 0,
      rangeMeters: 0,
      totalMeters,
      calmLandingPoint: { ...calmLandingPoint },
    };
  }

  const fwdX = aimDirection.x / horizLen;
  const fwdZ = aimDirection.z / horizLen;
  // Right-handed Y-up basis: right = forward × up = (-fwdZ, 0, fwdX)
  const rightX = -fwdZ;
  const rightZ = fwdX;

  return {
    lateralMeters: driftX * rightX + driftZ * rightZ,
    rangeMeters: driftX * fwdX + driftZ * fwdZ,
    totalMeters,
    calmLandingPoint: { ...calmLandingPoint },
  };
}

/** Estimated downwind drift corridor and shooter-relative wind telemetry for calm-air aiming. */
export interface WindDriftZone {
  /** Estimated horizontal wind displacement vector (`0.5 * wind * t * (t + 0.025)`, `y = 0`). */
  driftVec: Vec3;
  /** Magnitude of horizontal wind displacement in meters. */
  driftMeters: number;
  /** Uncertainty halo radius in meters (tightened by 50% when Optic Visor is equipped). */
  uncertaintyRadius: number;
  /** Signed lateral drift in meters along shooter's right-hand axis (+right, -left). */
  lateralMeters: number;
  /** Signed range drift in meters along shooter's forward aim axis (+tailwind, -headwind). */
  rangeMeters: number;
  /** Horizontal wind angle relative to shooter forward XZ vector (0 = tailwind, +PI/2 = right, -PI/2 = left, ±PI = headwind). */
  relativeWindAngleRad: number;
}

/**
 * Pure estimator for the downwind drift corridor projected from a calm-air trajectory's
 * flight duration (`calmFlightSec`). Uses the exact semi-implicit Euler wind integral
 * `0.5 * wind * t * (t + 0.025)` without revealing the wind-solved landing pixel.
 */
export function estimateWindDriftZone(
  aimDirection: Vec3,
  calmFlightSec: number,
  wind: Vec3,
  windAffected: boolean,
  hasOpticVisor: boolean,
): WindDriftZone {
  const wx = Number.isFinite(wind.x) ? wind.x : 0;
  const wz = Number.isFinite(wind.z) ? wind.z : 0;
  const aimX = Number.isFinite(aimDirection.x) ? aimDirection.x : 0;
  const aimZ = Number.isFinite(aimDirection.z) ? aimDirection.z : 0;
  const horizLen = Math.hypot(aimX, aimZ);
  const windHoriz = Math.hypot(wx, wz);

  let fwdX = 0;
  let fwdZ = 0;
  let rightX = 0;
  let rightZ = 0;
  let relativeWindAngleRad = 0;

  if (horizLen >= 1e-4) {
    fwdX = aimX / horizLen;
    fwdZ = aimZ / horizLen;
    // Right-handed Y-up basis: right = forward × up = (-fwdZ, 0, fwdX)
    rightX = -fwdZ;
    rightZ = fwdX;
    if (windHoriz >= 1e-6) {
      const windFwd = wx * fwdX + wz * fwdZ;
      const windRight = wx * rightX + wz * rightZ;
      relativeWindAngleRad = Math.atan2(windRight, windFwd);
    }
  }

  if (!windAffected || !Number.isFinite(calmFlightSec) || calmFlightSec <= 0) {
    return {
      driftVec: { x: 0, y: 0, z: 0 },
      driftMeters: 0,
      uncertaintyRadius: 0,
      lateralMeters: 0,
      rangeMeters: 0,
      relativeWindAngleRad,
    };
  }

  const halfT2 = 0.5 * calmFlightSec * (calmFlightSec + 0.025);
  const driftX = wx * halfT2;
  const driftZ = wz * halfT2;
  const driftMeters = Math.hypot(driftX, driftZ);

  const uncertaintyRadius =
    driftMeters < 0.15
      ? 0
      : hasOpticVisor
        ? clamp(driftMeters * 0.28, 0.85, 2.4)
        : clamp(driftMeters * 0.58, 1.4, 4.5);

  return {
    driftVec: { x: driftX, y: 0, z: driftZ },
    driftMeters,
    uncertaintyRadius,
    lateralMeters: horizLen >= 1e-4 ? driftX * rightX + driftZ * rightZ : 0,
    rangeMeters: horizLen >= 1e-4 ? driftX * fwdX + driftZ * fwdZ : 0,
    relativeWindAngleRad,
  };
}

/**
 * Deterministic, terrain-aware 3D wind-compensated ballistic aim solver.
 * Solves exact `(yaw, pitch, power)` to land a ballistic shell on `target` in either
 * `"direct"` (low flat fast shot) or `"lob"` (high mortar arc over ridges/cliffs) mode.
 */
export function solveBallisticAim(
  world: SdfWorld,
  opts: BallisticSolveOptions,
): BallisticSolveResult {
  const primary = solveSingleArcMode(world, opts, opts.arcMode);
  if (!opts.allowFallbackArcMode || primary.solved) {
    return primary;
  }
  const alternateMode: BallisticArcMode =
    opts.arcMode === "direct" ? "lob" : "direct";
  const alternate = solveSingleArcMode(world, opts, alternateMode);
  return alternate.errorMeters + 0.35 < primary.errorMeters
    ? alternate
    : primary;
}
