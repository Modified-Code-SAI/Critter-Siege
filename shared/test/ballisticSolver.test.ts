import { describe, expect, it } from "vitest";
import {
  GRAVITY,
  SdfWorld,
  computeLaunchSpeed,
  computeWindDriftReadout,
  estimateWindDriftZone,
  getArcPresetPitch,
  getLaunchSpeedBounds,
  powerFromLaunchSpeed,
  sampleAimArc,
  sampleCalmAimArc,
  solveBallisticAim,
  type Vec3,
} from "../src/index.js";

describe("ballisticSolver", () => {
  it("solves accurate wind-compensated direct and high-lob mortar shots on a Duel island", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const spawns = world.findSpawnPoints(2);
    expect(spawns.length).toBe(2);
    const shooter = spawns[0];
    const enemy = spawns[1];
    expect(shooter).toBeDefined();
    expect(enemy).toBeDefined();
    if (!shooter || !enemy) return;
    const origin: Vec3 = { x: shooter.x, y: shooter.y + 0.6, z: shooter.z };
    const target: Vec3 = { x: enemy.x, y: enemy.y + 0.3, z: enemy.z };

    const wind: Vec3 = { x: 2.8, y: 0, z: -1.9 };
    const directRes = solveBallisticAim(world, {
      origin,
      target,
      gadgetId: "gale_mortar",
      wind,
      arcMode: "direct",
      waterLevel: 1.5,
      allowFallbackArcMode: true,
    });
    expect(directRes.solved).toBe(true);
    expect(directRes.errorMeters).toBeLessThan(2.0);
    expect(directRes.power).toBeGreaterThanOrEqual(0.15);
    expect(directRes.power).toBeLessThanOrEqual(1.0);

    const lobRes = solveBallisticAim(world, {
      origin,
      target,
      gadgetId: "gale_mortar",
      wind,
      arcMode: "lob",
      waterLevel: 1.5,
    });
    expect(lobRes.solved).toBe(true);
    expect(lobRes.errorMeters).toBeLessThan(2.0);
    // Lob arc should launch noticeably steeper than direct when direct didn't need lob fallback
    if (directRes.arcModeUsed === "direct") {
      expect(lobRes.pitch).toBeGreaterThan(directRes.pitch);
    }
  });

  it("solves long-range Grand island shots with crosswind and handles Burrow Bore low gravity", () => {
    const world = new SdfWorld(77, "canyon_arch", "grand");
    const spawns = world.findSpawnPoints(4);
    expect(spawns.length).toBeGreaterThanOrEqual(2);
    const shooter = spawns[0];
    if (!shooter) return;
    // Pick the nearest rival spawn (within Grand mortar max ballistic reach ~95m)
    const rival = spawns
      .slice(1)
      .sort(
        (a, b) =>
          Math.hypot(a.x - shooter.x, a.z - shooter.z) -
          Math.hypot(b.x - shooter.x, b.z - shooter.z),
      )[0];
    if (!rival) return;
    const origin: Vec3 = { x: shooter.x, y: shooter.y + 0.6, z: shooter.z };
    const target: Vec3 = { x: rival.x, y: rival.y + 0.25, z: rival.z };

    const mortarRes = solveBallisticAim(world, {
      origin,
      target,
      gadgetId: "spore_burst",
      wind: { x: -3.2, y: 0, z: 2.1 },
      arcMode: "lob",
      waterLevel: 1.8,
      allowFallbackArcMode: true,
    });
    expect(mortarRes.solved).toBe(true);
    expect(mortarRes.errorMeters).toBeLessThan(2.4);

    const boreRes = solveBallisticAim(world, {
      origin,
      target,
      gadgetId: "burrow_bore",
      wind: { x: 4.0, y: 0, z: 4.0 },
      arcMode: "direct",
      waterLevel: 1.8,
      allowFallbackArcMode: true,
    });
    expect(Number.isFinite(boreRes.yaw)).toBe(true);
    expect(Number.isFinite(boreRes.pitch)).toBe(true);
    expect(boreRes.power).toBeGreaterThanOrEqual(0.15);
    expect(boreRes.power).toBeLessThanOrEqual(1.0);
  });

  it("handles out-of-range targets gracefully and returns sensible preset pitches", () => {
    const world = new SdfWorld(13, "twin_pillars", "duel");
    const origin: Vec3 = { x: 10, y: 12, z: 10 };
    const farTarget: Vec3 = { x: 250, y: 12, z: 250 };

    const res = solveBallisticAim(world, {
      origin,
      target: farTarget,
      gadgetId: "gale_mortar",
      wind: { x: 0, y: 0, z: 0 },
      arcMode: "direct",
      allowFallbackArcMode: true,
    });
    expect(res.solved).toBe(false);
    expect(res.power).toBe(1.0);
    expect(Number.isFinite(res.yaw)).toBe(true);

    expect(getArcPresetPitch("lob", "gale_mortar")).toBeGreaterThan(
      getArcPresetPitch("direct", "gale_mortar"),
    );
    expect(getArcPresetPitch("lob", "burrow_bore")).toBeGreaterThan(
      getArcPresetPitch("direct", "burrow_bore"),
    );
  });

  it("Drone calm-air rough solve visibly drifts under real crosswind while Seeker Firefly ignores wind", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const spawns = world.findSpawnPoints(2);
    const shooter = spawns[0];
    const enemy = spawns[1];
    expect(shooter).toBeDefined();
    expect(enemy).toBeDefined();
    if (!shooter || !enemy) return;

    const origin: Vec3 = { x: shooter.x, y: shooter.y + 0.6, z: shooter.z };
    const target: Vec3 = { x: enemy.x, y: enemy.y + 0.3, z: enemy.z };
    const dx = target.x - origin.x;
    const dz = target.z - origin.z;
    const len = Math.hypot(dx, dz) || 1;
    // Perpendicular 3.4 m/s crosswind
    const crosswind: Vec3 = {
      x: (-dz / len) * 3.4,
      y: 0,
      z: (dx / len) * 3.4,
    };

    const calmEstimate = solveBallisticAim(world, {
      origin,
      target,
      gadgetId: "gale_mortar",
      wind: { x: 0, y: 0, z: 0 },
      arcMode: "lob",
      waterLevel: 1.5,
      allowFallbackArcMode: true,
    });
    expect(calmEstimate.solved).toBe(true);

    const cosP = Math.cos(calmEstimate.pitch);
    const aimDir: Vec3 = {
      x: Math.sin(calmEstimate.yaw) * cosP,
      y: Math.sin(calmEstimate.pitch),
      z: Math.cos(calmEstimate.yaw) * cosP,
    };
    const windyArc = sampleAimArc(
      world,
      {
        gadgetId: "gale_mortar",
        origin,
        direction: aimDir,
        power: calmEstimate.power,
        waterLevel: 1.5,
      },
      crosswind,
      true,
    );
    const windyLanding = windyArc[windyArc.length - 1];
    expect(windyLanding).toBeDefined();
    if (windyLanding) {
      const driftFromTarget = Math.hypot(
        windyLanding.x - target.x,
        windyLanding.z - target.z,
      );
      // Unadjusted calm-air estimate MUST drift noticeably downwind so players still compensate manually!
      expect(driftFromTarget).toBeGreaterThan(2.5);
    }

    // Seeker Firefly ignores crosswind completely and locks onto target
    const seekerSol = solveBallisticAim(world, {
      origin,
      target,
      gadgetId: "seeker_firefly",
      wind: crosswind,
      arcMode: "direct",
      waterLevel: 1.5,
    });
    expect(seekerSol.solved).toBe(true);
    expect(seekerSol.errorMeters).toBeLessThan(2.0);
  });

  it("computeWindDriftReadout projects lateral right/left drift and forward push/pull accurately", () => {
    // Facing -Z (standard camera forward): right-hand vector is +X, forward is -Z
    const aimNorth: Vec3 = { x: 0, y: 0.3, z: -1 };
    const calm: Vec3 = { x: 30, y: 8, z: 20 };

    // Wind pushes shell +4m in X (to shooter's RIGHT) and -2.5m in Z (tailwind PUSH farther forward)
    const rightTailwind = computeWindDriftReadout(
      aimNorth,
      { x: 34, y: 8, z: 17.5 },
      calm,
    );
    expect(rightTailwind.lateralMeters).toBeCloseTo(4.0, 4);
    expect(rightTailwind.rangeMeters).toBeCloseTo(2.5, 4);
    expect(rightTailwind.totalMeters).toBeCloseTo(Math.hypot(4.0, 2.5), 4);

    // Facing +Z: right-hand vector is -X, forward is +Z
    // Wind pushes shell +3m in X (to shooter's LEFT -> -3.0) and -1.5m in Z (headwind PULL -> -1.5)
    const leftHeadwind = computeWindDriftReadout(
      { x: 0, y: 0.2, z: 1 },
      { x: 33, y: 8, z: 18.5 },
      calm,
    );
    expect(leftHeadwind.lateralMeters).toBeCloseTo(-3.0, 4);
    expect(leftHeadwind.rangeMeters).toBeCloseTo(-1.5, 4);
    expect(leftHeadwind.calmLandingPoint).toEqual(calm);
  });

  it("computeLaunchSpeed and powerFromLaunchSpeed form an exact linear-range kinetic-energy inverse", () => {
    for (const mapScale of ["duel", "grand"] as const) {
      for (const gadgetId of ["gale_mortar", "burrow_bore"] as const) {
        const { min, max } = getLaunchSpeedBounds(gadgetId, mapScale);
        for (const p of [0.1, 0.25, 0.5, 0.75, 1.0]) {
          const speed = computeLaunchSpeed(gadgetId, p, mapScale);
          const expected = Math.sqrt(min * min + p * (max * max - min * min));
          expect(speed).toBeCloseTo(expected, 6);
          expect(powerFromLaunchSpeed(gadgetId, speed, mapScale)).toBeCloseTo(
            p,
            6,
          );
        }

        // Uniform horizontal range progression at 45 deg: R(p) = v(p)^2 / g
        const ranges = [0.2, 0.4, 0.6, 0.8, 1.0].map((p) => {
          const v = computeLaunchSpeed(gadgetId, p, mapScale);
          return (v * v) / GRAVITY;
        });
        const step0 = (ranges[1] ?? 0) - (ranges[0] ?? 0);
        for (let i = 1; i < ranges.length - 1; i++) {
          const step = (ranges[i + 1] ?? 0) - (ranges[i] ?? 0);
          expect(step).toBeCloseTo(step0, 5);
        }
      }

      // Fixed-speed Seeker Firefly returns min speed and 0.5 inverse power
      const seekerBounds = getLaunchSpeedBounds("seeker_firefly", mapScale);
      expect(computeLaunchSpeed("seeker_firefly", 0.2, mapScale)).toBe(
        seekerBounds.min,
      );
      expect(computeLaunchSpeed("seeker_firefly", 1.0, mapScale)).toBe(
        seekerBounds.min,
      );
      expect(
        powerFromLaunchSpeed("seeker_firefly", seekerBounds.min, mapScale),
      ).toBe(0.5);
    }
  });

  it("sampleCalmAimArc returns zero-wind points and exact flightTimeSec matching sampleAimArc", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const spawns = world.findSpawnPoints(2);
    const shooter = spawns[0];
    expect(shooter).toBeDefined();
    if (!shooter) return;

    const params = {
      gadgetId: "gale_mortar" as const,
      origin: { x: shooter.x, y: shooter.y + 0.6, z: shooter.z },
      direction: { x: 0.6, y: 0.65, z: 0.46 },
      power: 0.6,
      waterLevel: 1.5,
    };
    const zeroWindArc = sampleAimArc(
      world,
      params,
      { x: 0, y: 0, z: 0 },
      false,
    );
    const calmRes = sampleCalmAimArc(world, params, false);
    expect(calmRes.points).toEqual(zeroWindArc);
    expect(calmRes.flightTimeSec).toBeGreaterThan(0.2);
    expect(calmRes.flightTimeSec).toBeLessThanOrEqual(5.5);
    // flightTimeSec is aligned to 0.025s SIM_DT steps
    const steps = Math.round(calmRes.flightTimeSec / 0.025);
    expect(calmRes.flightTimeSec).toBeCloseTo(steps * 0.025, 4);

    // Instant Gale Scatter has 0 ballistic flight time
    const scatterCalm = sampleCalmAimArc(
      world,
      { ...params, gadgetId: "quake_club" },
      false,
    );
    expect(scatterCalm.flightTimeSec).toBe(0);
    expect(scatterCalm.points.length).toBeGreaterThan(2);
  });

  it("estimateWindDriftZone computes Euler drift, 50% Optic Visor tightening, and cardinal relative wind angles", () => {
    // Facing -Z: forward = (0, 0, -1), right = (1, 0, 0)
    const aimNorth: Vec3 = { x: 0, y: 0.3, z: -1 };
    const t = 2.0;
    const halfT2 = 0.5 * t * (t + 0.025); // 2.025

    // Pure right crosswind (+X = 2.0 m/s^2)
    const rightWind: Vec3 = { x: 2.0, y: 0, z: 0 };
    const noVisor = estimateWindDriftZone(aimNorth, t, rightWind, true, false);
    const withVisor = estimateWindDriftZone(aimNorth, t, rightWind, true, true);

    expect(noVisor.driftVec.x).toBeCloseTo(2.0 * halfT2, 5);
    expect(noVisor.driftVec.y).toBe(0);
    expect(noVisor.driftVec.z).toBeCloseTo(0, 5);
    expect(noVisor.driftMeters).toBeCloseTo(2.0 * halfT2, 5);
    expect(noVisor.lateralMeters).toBeCloseTo(2.0 * halfT2, 5);
    expect(noVisor.rangeMeters).toBeCloseTo(0, 5);
    expect(noVisor.relativeWindAngleRad).toBeCloseTo(Math.PI / 2, 5);

    // Optic Visor tightens uncertainty halo by ~50% (0.28x clamped [0.85, 2.4] vs 0.58x clamped [1.4, 4.5])
    expect(noVisor.uncertaintyRadius).toBeCloseTo(noVisor.driftMeters * 0.58, 5);
    expect(withVisor.uncertaintyRadius).toBeCloseTo(
      withVisor.driftMeters * 0.28,
      5,
    );
    expect(withVisor.uncertaintyRadius).toBeLessThan(
      noVisor.uncertaintyRadius * 0.55,
    );

    // Pure left crosswind (-X) -> -PI/2
    const leftCross = estimateWindDriftZone(
      aimNorth,
      t,
      { x: -2.0, y: 0, z: 0 },
      true,
      false,
    );
    expect(leftCross.lateralMeters).toBeCloseTo(-2.0 * halfT2, 5);
    expect(leftCross.relativeWindAngleRad).toBeCloseTo(-Math.PI / 2, 5);

    // Pure tailwind (-Z when facing -Z) -> 0 rad, positive rangeMeters
    const tailwind = estimateWindDriftZone(
      aimNorth,
      t,
      { x: 0, y: 0, z: -2.0 },
      true,
      false,
    );
    expect(tailwind.rangeMeters).toBeCloseTo(2.0 * halfT2, 5);
    expect(tailwind.lateralMeters).toBeCloseTo(0, 5);
    expect(tailwind.relativeWindAngleRad).toBeCloseTo(0, 5);

    // Pure headwind (+Z when facing -Z) -> ±PI rad, negative rangeMeters
    const headwind = estimateWindDriftZone(
      aimNorth,
      t,
      { x: 0, y: 0, z: 2.0 },
      true,
      false,
    );
    expect(headwind.rangeMeters).toBeCloseTo(-2.0 * halfT2, 5);
    expect(Math.abs(headwind.relativeWindAngleRad)).toBeCloseTo(Math.PI, 5);

    // Wind-immune gadget returns zero drift & zero uncertainty while preserving relative wind angle
    const immune = estimateWindDriftZone(aimNorth, t, rightWind, false, false);
    expect(immune.driftMeters).toBe(0);
    expect(immune.uncertaintyRadius).toBe(0);
    expect(immune.driftVec).toEqual({ x: 0, y: 0, z: 0 });
    expect(immune.relativeWindAngleRad).toBeCloseTo(Math.PI / 2, 5);

    // Tiny drift (< 0.15m) collapses uncertaintyRadius to 0
    const tiny = estimateWindDriftZone(
      aimNorth,
      0.1,
      { x: 0.5, y: 0, z: 0 },
      true,
      false,
    );
    expect(tiny.driftMeters).toBeLessThan(0.15);
    expect(tiny.uncertaintyRadius).toBe(0);
  });
});
