import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { SdfWorld, sampleAimArc, type Vec3 } from "@critter/shared";
import {
  TrajectoryPreview,
  computeShotBracketHint,
} from "../src/game/trajectoryPreview.js";

describe("TrajectoryPreview Milestone 3 — Calm-Air Arc, Wind-Drift Halo, Charge Pulse & Last-Shot Flag", () => {
  it("renders Calm-Air primary arc matching zero-wind landing even under strong 3.0 m/s^2 crosswind", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const spawn = world.findSpawnPoints(2)[0];
    expect(spawn).toBeDefined();
    if (!spawn) return;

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

    const expectedZeroWindArc = sampleAimArc(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.62, waterLevel: 1.5 },
      { x: 0, y: 0, z: 0 },
      false,
    );
    const expectedCalmLanding = expectedZeroWindArc[expectedZeroWindArc.length - 1];
    expect(expectedCalmLanding).toBeDefined();

    const preview = new TrajectoryPreview();
    preview.update(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.62, waterLevel: 1.5 },
      strongCrosswind,
      false,
      true,
    );

    const previewLanding = preview.getLandingPoint();
    expect(previewLanding).not.toBeNull();
    if (previewLanding && expectedCalmLanding) {
      expect(previewLanding.x).toBeCloseTo(expectedCalmLanding.x, 4);
      expect(previewLanding.y).toBeCloseTo(expectedCalmLanding.y, 4);
      expect(previewLanding.z).toBeCloseTo(expectedCalmLanding.z, 4);
    }

    preview.dispose();
  });

  it("keeps isTargetLocked() false for standard ballistics (gale_mortar, burrow_bore) even with enemies on the landing point, and true only for GPS-locked seeker_firefly", () => {
    const world = new SdfWorld(77, "emerald_spire", "duel");
    const spawn = world.findSpawnPoints(2)[0];
    expect(spawn).toBeDefined();
    if (!spawn) return;

    const origin: Vec3 = { x: spawn.x, y: spawn.y + 0.6, z: spawn.z };
    const direction: Vec3 = { x: 0.35, y: -0.9, z: 0 };

    const preview = new TrajectoryPreview();
    preview.update(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.45, waterLevel: 1.5 },
      { x: 0, y: 0, z: 0 },
      false,
      true,
    );
    const landing = preview.getLandingPoint();
    expect(landing).not.toBeNull();
    if (!landing) return;

    // Even with an enemy standing directly on the landing point, gale_mortar and burrow_bore never report target lock
    for (const gadgetId of ["gale_mortar", "burrow_bore", "spore_burst", "acorn_nuke"] as const) {
      preview.update(
        world,
        {
          gadgetId,
          origin,
          direction,
          power: 0.45,
          waterLevel: 1.5,
          enemyTargets: [{ ...landing }],
        },
        { x: 0, y: 0, z: 0 },
        false,
        true,
      );
      expect(preview.isTargetLocked()).toBe(false);
    }

    // Seeker Firefly without droneTarget -> false; with droneTarget -> true
    preview.update(
      world,
      {
        gadgetId: "seeker_firefly",
        origin,
        direction: { x: 0.5, y: 0.5, z: 0.5 },
        power: 0.5,
        waterLevel: 1.5,
        enemyTargets: [{ ...landing }],
      },
      { x: 0, y: 0, z: 0 },
      false,
      true,
    );
    expect(preview.isTargetLocked()).toBe(false);

    preview.update(
      world,
      {
        gadgetId: "seeker_firefly",
        origin,
        direction: { x: 0.5, y: 0.5, z: 0.5 },
        power: 0.5,
        droneTarget: landing,
        waterLevel: 1.5,
      },
      { x: 0, y: 0, z: 0 },
      false,
      true,
    );
    expect(preview.isTargetLocked()).toBe(true);

    preview.dispose();
  });

  it("displays Wind-Drift Halo & Arrow for wind-affected weapons, tightens ~50% with Optic Visor, and hides for wind-immune burrow_bore", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const spawn = world.findSpawnPoints(2)[0];
    expect(spawn).toBeDefined();
    if (!spawn) return;

    const origin: Vec3 = { x: spawn.x, y: spawn.y + 0.6, z: spawn.z };
    const toCenterX = world.centerX - spawn.x;
    const toCenterZ = world.centerZ - spawn.z;
    const len = Math.hypot(toCenterX, toCenterZ) || 1;
    const direction: Vec3 = {
      x: (toCenterX / len) * 0.55,
      y: 0.84,
      z: (toCenterZ / len) * 0.55,
    };
    const breeze: Vec3 = { x: 2.6, y: 0, z: -1.8 };

    const preview = new TrajectoryPreview();
    const halo = preview.group.getObjectByName("trajectory_wind_drift_halo");
    const arrow = preview.group.getObjectByName("trajectory_wind_drift_arrow");
    expect(halo).toBeInstanceOf(THREE.Mesh);
    expect(arrow).toBeInstanceOf(THREE.Group);

    // Without Optic Visor (extended = false)
    preview.update(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.85, waterLevel: 1.5 },
      breeze,
      false,
      true,
    );
    expect(halo?.visible).toBe(true);
    expect(arrow?.visible).toBe(true);
    const noVisorRadius = halo?.scale.x ?? 0;
    const noVisorZone = preview.getWindDriftZone();
    expect(noVisorZone).not.toBeNull();
    expect(noVisorZone?.driftMeters ?? 0).toBeGreaterThan(3.5);
    expect(preview.getWindDriftReadout()).not.toBeNull();

    // With Optic Visor (extended = true): Halo uncertainty radius tightens by ~50%
    preview.update(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.85, waterLevel: 1.5 },
      breeze,
      true,
      true,
    );
    expect(halo?.visible).toBe(true);
    expect(arrow?.visible).toBe(true);
    const visorRadius = halo?.scale.x ?? 0;
    expect(visorRadius).toBeGreaterThan(0);
    expect(visorRadius).toBeLessThan(noVisorRadius * 0.55);

    // Wind-immune weapon (burrow_bore) hides both Halo and Arrow cleanly
    preview.update(
      world,
      { gadgetId: "burrow_bore", origin, direction, power: 0.65, waterLevel: 1.5 },
      breeze,
      false,
      true,
    );
    expect(halo?.visible).toBe(false);
    expect(arrow?.visible).toBe(false);
    expect(preview.getWindDriftReadout()).toBeNull();

    preview.dispose();
  });

  it("moves glowing Charge Bead along the arc while charging, turns gold (0xfde047) in Sweet Spot, and anchors Last-Shot Crater Flag at exact impact", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const spawn = world.findSpawnPoints(2)[0];
    expect(spawn).toBeDefined();
    if (!spawn) return;

    const origin: Vec3 = { x: spawn.x, y: spawn.y + 0.6, z: spawn.z };
    const direction: Vec3 = { x: 0.55, y: 0.65, z: 0.52 };
    const wind: Vec3 = { x: 1.2, y: 0, z: 0.5 };

    const preview = new TrajectoryPreview();
    const chargeBead = preview.group.getObjectByName("trajectory_charge_marker");
    const lastShotFlag = preview.group.getObjectByName("trajectory_last_shot_flag");
    const ghostDots = preview.group.getObjectByName("trajectory_ghost_dots");
    expect(chargeBead).toBeInstanceOf(THREE.Mesh);
    expect(lastShotFlag).toBeInstanceOf(THREE.Group);

    // Not charging & no lastShotImpact -> both hidden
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
    expect(chargeBead?.visible).toBe(false);
    expect(lastShotFlag?.visible).toBe(false);

    // Charging below Target Notch -> bead rides along arc in cyan (0x38f5ff)
    preview.update(
      world,
      {
        gadgetId: "gale_mortar",
        origin,
        direction,
        power: 0.7,
        charging: true,
        chargePower: 0.35,
        inSweetSpot: false,
        elapsedSec: 0.4,
      },
      wind,
      false,
      true,
    );
    expect(chargeBead?.visible).toBe(true);
    const earlyPos = chargeBead?.position.clone();
    if (
      chargeBead instanceof THREE.Mesh &&
      chargeBead.material instanceof THREE.MeshBasicMaterial
    ) {
      expect(chargeBead.material.color.getHex()).toBe(0x38f5ff);
    }

    // Charging inside Sweet Spot -> bead moves farther along arc and flares gold (0xfde047)
    const impactCoord: Vec3 = { x: 26.4, y: 11.2, z: 28.1 };
    preview.update(
      world,
      {
        gadgetId: "gale_mortar",
        origin,
        direction,
        power: 0.7,
        charging: true,
        chargePower: 0.7,
        inSweetSpot: true,
        lastShotImpact: impactCoord,
        elapsedSec: 0.8,
      },
      wind,
      false,
      true,
    );
    expect(chargeBead?.visible).toBe(true);
    if (earlyPos && chargeBead) {
      expect(chargeBead.position.distanceTo(earlyPos)).toBeGreaterThan(0.5);
    }
    if (
      chargeBead instanceof THREE.Mesh &&
      chargeBead.material instanceof THREE.MeshBasicMaterial
    ) {
      expect(chargeBead.material.color.getHex()).toBe(0xfde047);
    }

    // Overcharging past power + 0.03 -> warm coral-amber (0xfb7185)
    preview.update(
      world,
      {
        gadgetId: "gale_mortar",
        origin,
        direction,
        power: 0.7,
        charging: true,
        chargePower: 0.9,
        inSweetSpot: false,
        lastShotImpact: impactCoord,
        elapsedSec: 1.0,
      },
      wind,
      false,
      true,
    );
    if (
      chargeBead instanceof THREE.Mesh &&
      chargeBead.material instanceof THREE.MeshBasicMaterial
    ) {
      expect(chargeBead.material.color.getHex()).toBe(0xfb7185);
    }

    // Last-Shot Crater Flag anchors at exact impact coordinates (+0.08m Y) and keeps ghostDots count = 0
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
    expect(geoSpies.length).toBeGreaterThanOrEqual(15);
    expect(matSpies.length).toBeGreaterThanOrEqual(15);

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
