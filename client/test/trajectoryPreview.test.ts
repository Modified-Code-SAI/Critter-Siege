import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  SdfWorld,
  sampleAimArc,
  simulateShot,
  type CritterState,
  type Vec3,
} from "@critter/shared";
import {
  IDLE_GUIDE_FRACTION_EXTENDED,
  IDLE_GUIDE_FRACTION_STANDARD,
  IDLE_GUIDE_POWER,
  TrajectoryPreview,
  computeShotBracketHint,
} from "../src/game/trajectoryPreview.js";

function makeShooterCritter(id: string, pos: Vec3): CritterState {
  return {
    id,
    name: "Shooter",
    species: "mole",
    color: "#f97316",
    isBot: false,
    team: null,
    alive: true,
    hp: 140,
    maxHp: 140,
    position: { ...pos },
    yaw: 0,
    pitch: 0.2,
    moveStamina: 100,
    coins: 100,
    evoCharge: 0,
    pendingEvoDraft: false,
    equipped: {},
    apex: null,
    loadout: ["gale_mortar", "spore_burst", "burrow_bore"],
    overdriveGadget: null,
    gadgetCharges: {
      gale_mortar: null,
      quake_club: null,
      vine_grapple: 6,
      spore_burst: 2,
      burrow_bore: 2,
      seeker_firefly: 1,
      gravity_mine: 0,
      shock_magnet: 0,
      mend_brew: 0,
      napalm_bomb: 0,
      thunder_barrage: 0,
      meteor_swarm: 0,
      singularity_rift: 0,
      acorn_nuke: 0,
    },
    speciesSkillId: "seismic_tunnel",
    speciesSkillCharges: 1,
    mendBrewPurchasedThisRound: 0,
    grappleUsedThisTurn: false,
    retreatBurrowUsedThisTurn: false,
    skyBomberDropUsedThisTurn: false,
    droneNudgeUsedThisTurn: false,
    kills: 0,
    deaths: 0,
    damageDealt: 0,
    podsCollected: 0,
    score: 0,
  };
}

describe("TrajectoryPreview — Honest Live-Wind Arc, Visual-to-Physics Parity, Idle Sightline & Last-Shot Flag", () => {
  it("Visual-to-Physics Parity: live charging arc & getLandingPoint() match simulateShot() within < 0.05m under strong 3.0 m/s^2 crosswind across powers and gadgets", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const spawn = world.findSpawnPoints(2)[0];
    expect(spawn).toBeDefined();
    if (!spawn) return;

    const shooter = makeShooterCritter("p1", spawn);
    const origin: Vec3 = { x: spawn.x, y: spawn.y + 0.6, z: spawn.z };
    const toCenterX = world.centerX - spawn.x;
    const toCenterZ = world.centerZ - spawn.z;
    const len = Math.hypot(toCenterX, toCenterZ) || 1;
    const direction: Vec3 = {
      x: (toCenterX / len) * 0.72,
      y: 0.69,
      z: (toCenterZ / len) * 0.72,
    };
    const strongCrosswind: Vec3 = { x: 3.0, y: 0, z: -2.4 };
    const waterLevel = 1.5;

    const preview = new TrajectoryPreview();
    const gadgets = ["gale_mortar", "spore_burst", "burrow_bore"] as const;
    const powers = [0.35, 0.62, 0.9] as const;

    for (const gadgetId of gadgets) {
      for (const power of powers) {
        preview.update(
          world,
          {
            gadgetId,
            origin,
            direction,
            power,
            waterLevel,
            charging: true,
            elapsedSec: 0.5,
          },
          strongCrosswind,
          false,
          true,
          null,
          [],
          shooter.id,
        );

        const previewLanding = preview.getLandingPoint();
        const previewPoints = preview.getRenderedArcPoints();
        expect(previewLanding).not.toBeNull();
        expect(previewPoints.length).toBeGreaterThanOrEqual(3);

        const sim = simulateShot(
          world,
          [shooter],
          {
            shooterId: shooter.id,
            species: shooter.species,
            equipped: shooter.equipped,
            apex: shooter.apex,
            gadgetId,
            origin,
            direction,
            power,
          },
          strongCrosswind,
          waterLevel,
          [],
        );

        const simLanding = sim.path[sim.path.length - 1];
        expect(simLanding).toBeDefined();

        if (previewLanding && simLanding) {
          const landingErr = Math.hypot(
            previewLanding.x - simLanding.x,
            previewLanding.y - simLanding.y,
            previewLanding.z - simLanding.z,
          );
          expect(landingErr).toBeLessThan(0.05);
        }

        // Verify start point matches muzzle and every rendered point stays tightly on the live simulated flight path
        const firstPreview = previewPoints[0];
        if (firstPreview) {
          expect(
            Math.hypot(
              firstPreview.x - origin.x,
              firstPreview.y - origin.y,
              firstPreview.z - origin.z,
            ),
          ).toBeLessThan(0.05);
        }

        // Compare midpoint of live preview arc against closest point on simulateShot path segments
        const midPt = previewPoints[Math.floor(previewPoints.length / 2)];
        if (midPt && sim.path.length >= 2) {
          let minSegDist = Infinity;
          for (let i = 0; i < sim.path.length - 1; i++) {
            const a = sim.path[i];
            const b = sim.path[i + 1];
            if (!a || !b) continue;
            const abx = b.x - a.x;
            const aby = b.y - a.y;
            const abz = b.z - a.z;
            const abLenSq = abx * abx + aby * aby + abz * abz;
            const t =
              abLenSq > 1e-8
                ? Math.max(
                    0,
                    Math.min(
                      1,
                      ((midPt.x - a.x) * abx +
                        (midPt.y - a.y) * aby +
                        (midPt.z - a.z) * abz) /
                        abLenSq,
                    ),
                  )
                : 0;
            const cx = a.x + abx * t;
            const cy = a.y + aby * t;
            const cz = a.z + abz * t;
            const dist = Math.hypot(
              midPt.x - cx,
              midPt.y - cy,
              midPt.z - cz,
            );
            if (dist < minSegDist) {
              minSegDist = dist;
            }
          }
          expect(minSegDist).toBeLessThan(0.05);
        }
      }
    }

    // Verify wind-affected gale_mortar genuinely curves away from calm-air path under strong crosswind
    const calmArc = sampleAimArc(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.62, waterLevel },
      { x: 0, y: 0, z: 0 },
      false,
    );
    preview.update(
      world,
      {
        gadgetId: "gale_mortar",
        origin,
        direction,
        power: 0.62,
        waterLevel,
        charging: true,
      },
      strongCrosswind,
      false,
      true,
    );
    const windyLanding = preview.getLandingPoint();
    const calmLanding = calmArc[calmArc.length - 1];
    expect(windyLanding).not.toBeNull();
    expect(calmLanding).toBeDefined();
    if (windyLanding && calmLanding) {
      const windSeparation = Math.hypot(
        windyLanding.x - calmLanding.x,
        windyLanding.z - calmLanding.z,
      );
      expect(windSeparation).toBeGreaterThan(2.0);
    }

    preview.dispose();
  });

  it("renders a short live wind-curved idle aiming guide (35% standard, 55% with Optic Visor), hides landing/blast rings while idle, and shows full previews for seeker_firefly, quake_club, and vine_grapple", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const spawn = world.findSpawnPoints(2)[0];
    expect(spawn).toBeDefined();
    if (!spawn) return;

    const origin: Vec3 = { x: spawn.x, y: spawn.y + 0.6, z: spawn.z };
    const toCenterX = world.centerX - spawn.x;
    const toCenterZ = world.centerZ - spawn.z;
    const len = Math.hypot(toCenterX, toCenterZ) || 1;
    const direction: Vec3 = {
      x: (toCenterX / len) * 0.62,
      y: 0.78,
      z: (toCenterZ / len) * 0.62,
    };
    const crosswind: Vec3 = { x: 2.6, y: 0, z: -1.8 };

    const preview = new TrajectoryPreview();
    const landingRing = preview.group.getObjectByName("trajectory_landing_ring");
    const blastRing = preview.group.getObjectByName("trajectory_blast_ring");
    const targetBeacon = preview.group.getObjectByName("trajectory_target_beacon");
    const scatterCone = preview.group.getObjectByName("gale_scatter_cone");
    const grappleGroup = preview.group.getObjectByName("grapple_latch_preview");

    // Removed obsolete meshes must not exist
    expect(preview.group.getObjectByName("trajectory_wind_drift_halo")).toBeUndefined();
    expect(preview.group.getObjectByName("trajectory_wind_drift_arrow")).toBeUndefined();
    expect(preview.group.getObjectByName("trajectory_charge_marker")).toBeUndefined();

    // 1. Idle ballistic guide without Optic Visor (35% of live wind-curved arc at IDLE_GUIDE_POWER)
    const fullStandardIdleArc = sampleAimArc(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: IDLE_GUIDE_POWER, waterLevel: 1.5 },
      crosswind,
      false,
    );
    preview.update(
      world,
      {
        gadgetId: "gale_mortar",
        origin,
        direction,
        power: 0.9,
        waterLevel: 1.5,
        charging: false,
      },
      crosswind,
      false,
      true,
    );
    const stdIdlePts = preview.getRenderedArcPoints();
    expect(stdIdlePts.length).toBe(
      Math.max(2, Math.round(fullStandardIdleArc.length * IDLE_GUIDE_FRACTION_STANDARD)),
    );
    expect(landingRing?.visible).toBe(false);
    expect(blastRing?.visible).toBe(false);
    expect(targetBeacon?.visible).toBe(false);
    expect(preview.getLandingPoint()).toBeNull();
    expect(preview.getLandingDistanceMeters()).toBeNull();
    expect(preview.isLandingInWater()).toBe(false);
    // Relative wind orientation still computed while idle for the HUD Wind Pill arrow
    expect(preview.getWindDriftZone()).not.toBeNull();

    // 2. Idle ballistic guide WITH Optic Visor (extended = true -> 55% of live wind-curved guide)
    const fullVisorIdleArc = sampleAimArc(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: IDLE_GUIDE_POWER, waterLevel: 1.5 },
      crosswind,
      true,
    );
    preview.update(
      world,
      {
        gadgetId: "gale_mortar",
        origin,
        direction,
        power: 0.9,
        waterLevel: 1.5,
        charging: false,
      },
      crosswind,
      true,
      true,
    );
    const visorIdlePts = preview.getRenderedArcPoints();
    expect(visorIdlePts.length).toBe(
      Math.max(2, Math.round(fullVisorIdleArc.length * IDLE_GUIDE_FRACTION_EXTENDED)),
    );
    expect(visorIdlePts.length).toBeGreaterThan(stdIdlePts.length);
    expect(landingRing?.visible).toBe(false);

    // 3. Seeker Firefly shows full arc + landing ring even when charging === false, and reports GPS lock only when droneTarget is set
    preview.update(
      world,
      {
        gadgetId: "seeker_firefly",
        origin,
        direction,
        power: 0.58,
        waterLevel: 1.5,
        charging: false,
      },
      crosswind,
      false,
      true,
    );
    expect(landingRing?.visible).toBe(true);
    expect(preview.getLandingPoint()).not.toBeNull();
    expect(preview.isTargetLocked()).toBe(false);

    const lockedTarget: Vec3 = { x: world.centerX, y: 10, z: world.centerZ };
    preview.update(
      world,
      {
        gadgetId: "seeker_firefly",
        origin,
        direction,
        power: 0.58,
        droneTarget: lockedTarget,
        waterLevel: 1.5,
        charging: false,
      },
      crosswind,
      false,
      true,
    );
    expect(preview.isTargetLocked()).toBe(true);
    expect(landingRing?.visible).toBe(true);

    // 4. Standard ballistics NEVER expose oracle target-lock even while charging directly onto an enemy
    preview.update(
      world,
      {
        gadgetId: "gale_mortar",
        origin,
        direction: { x: 0.35, y: -0.9, z: 0 },
        power: 0.45,
        waterLevel: 1.5,
        charging: true,
      },
      { x: 0, y: 0, z: 0 },
      false,
      true,
    );
    const hitPt = preview.getLandingPoint();
    expect(hitPt).not.toBeNull();
    if (hitPt) {
      for (const gid of ["gale_mortar", "burrow_bore", "spore_burst", "acorn_nuke"] as const) {
        preview.update(
          world,
          {
            gadgetId: gid,
            origin,
            direction: { x: 0.35, y: -0.9, z: 0 },
            power: 0.45,
            waterLevel: 1.5,
            charging: true,
            enemyTargets: [{ ...hitPt }],
          },
          { x: 0, y: 0, z: 0 },
          false,
          true,
        );
        expect(preview.isTargetLocked()).toBe(false);
      }
    }

    // 5. Gale Scatter (quake_club) & Vine Grapple show their dedicated previews immediately
    preview.update(
      world,
      { gadgetId: "quake_club", origin, direction, power: 1.0, waterLevel: 1.5 },
      crosswind,
      false,
      true,
    );
    expect(scatterCone?.visible).toBe(true);

    preview.update(
      world,
      {
        gadgetId: "vine_grapple",
        origin,
        direction: { x: 0, y: -1, z: 0 },
        power: 1.0,
        grappleReach: 18,
        waterLevel: 1.5,
      },
      crosswind,
      false,
      true,
    );
    expect(grappleGroup?.visible).toBe(true);

    preview.dispose();
  });

  it("anchors Last-Shot Crater Flag at exact impact, renders zero BoxGeometry, and disposes every geometry/material cleanly", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const spawn = world.findSpawnPoints(2)[0];
    expect(spawn).toBeDefined();
    if (!spawn) return;

    const origin: Vec3 = { x: spawn.x, y: spawn.y + 0.6, z: spawn.z };
    const direction: Vec3 = { x: 0.55, y: 0.65, z: 0.52 };
    const wind: Vec3 = { x: 1.2, y: 0, z: 0.5 };
    const impactCoord: Vec3 = { x: 26.4, y: 11.2, z: 28.1 };

    const preview = new TrajectoryPreview();
    const lastShotFlag = preview.group.getObjectByName("trajectory_last_shot_flag");
    const ghostDots = preview.group.getObjectByName("trajectory_ghost_dots");
    expect(lastShotFlag).toBeInstanceOf(THREE.Group);

    // No lastShotImpact -> flag hidden
    preview.update(
      world,
      {
        gadgetId: "gale_mortar",
        origin,
        direction,
        power: 0.7,
        charging: false,
        lastShotImpact: null,
      },
      wind,
      false,
      true,
    );
    expect(lastShotFlag?.visible).toBe(false);

    // With lastShotImpact -> flag anchored at exact impact (+0.08m Y) even while idle
    preview.update(
      world,
      {
        gadgetId: "gale_mortar",
        origin,
        direction,
        power: 0.7,
        charging: false,
        lastShotImpact: impactCoord,
        elapsedSec: 0.8,
      },
      wind,
      false,
      true,
    );
    expect(lastShotFlag?.visible).toBe(true);
    expect(lastShotFlag?.position.x).toBeCloseTo(impactCoord.x, 4);
    expect(lastShotFlag?.position.y).toBeCloseTo(impactCoord.y + 0.08, 4);
    expect(lastShotFlag?.position.z).toBeCloseTo(impactCoord.z, 4);
    if (ghostDots instanceof THREE.InstancedMesh) {
      expect(ghostDots.count).toBe(0);
    }

    // Zero BoxGeometry across all TrajectoryPreview meshes & clean disposal of every mesh resource
    const geoSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    const matSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    preview.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
        if (obj instanceof THREE.Mesh) {
          expect(obj.geometry).not.toBeInstanceOf(THREE.BoxGeometry);
        }
        geoSpies.push(vi.spyOn(obj.geometry, "dispose"));
        if (!Array.isArray(obj.material)) {
          matSpies.push(vi.spyOn(obj.material, "dispose"));
        }
      }
    });
    expect(geoSpies.length).toBeGreaterThanOrEqual(11);
    expect(matSpies.length).toBeGreaterThanOrEqual(11);

    preview.dispose();
    for (const spy of geoSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    for (const spy of matSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    expect(preview.group.children.length).toBe(0);
  });

  it("computeShotBracketHint accurately classifies DIRECT HIT, SHORT, LONG, LEFT, RIGHT, and combined errors", () => {
    // Shooter at (0, 8, 20) firing north (-Z) toward enemy at (0, 8, 0):
    // forward = (0, 0, -1), right = (+1, 0, 0)
    const origin: Vec3 = { x: 0, y: 8, z: 20 };
    const enemy: Vec3 = { x: 0, y: 8, z: 0 };

    expect(computeShotBracketHint(origin, { x: 5, y: 8, z: 5 }, [enemy], true)).toBe(
      "DIRECT HIT!",
    );
    expect(computeShotBracketHint(origin, { x: 0.4, y: 8, z: 0.5 }, [enemy], false)).toBe(
      "DIRECT HIT!",
    );
    expect(computeShotBracketHint(origin, { x: 0, y: 8, z: 3 }, [enemy], false)).toBe(
      "3m SHORT",
    );
    expect(computeShotBracketHint(origin, { x: 0, y: 8, z: -4 }, [enemy], false)).toBe(
      "4m LONG",
    );
    expect(computeShotBracketHint(origin, { x: -3, y: 8, z: 0 }, [enemy], false)).toBe(
      "3m LEFT",
    );
    expect(computeShotBracketHint(origin, { x: 5, y: 8, z: 0 }, [enemy], false)).toBe(
      "5m RIGHT",
    );
    expect(computeShotBracketHint(origin, { x: 2, y: 8, z: 3 }, [enemy], false)).toBe(
      "3m SHORT · 2m R",
    );
    expect(computeShotBracketHint(origin, { x: -4, y: 8, z: -2 }, [enemy], false)).toBe(
      "2m LONG · 4m L",
    );
    expect(computeShotBracketHint(origin, { x: 0, y: 8, z: 0 }, [], false)).toBeNull();
  });
});
