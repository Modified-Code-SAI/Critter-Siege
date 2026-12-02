import { describe, expect, it } from "vitest";
import {
  SdfWorld,
  clamp,
  clamp01,
  compactCarveLog,
  distToHorizontalSegment,
  distToSegment3D,
  isCarveSubsumedBySphere,
  lerp,
  normalizeVec3OrFallback,
  parseServerMessage,
  smoothstep,
  type CarveOp,
} from "../src/index.js";

describe("shared audit upgrades: math, carve compaction, SdfWorld air-cull & protocol", () => {
  it("evaluates unified math helpers deterministically including NaN and zero-vector edge cases", () => {
    expect(clamp(15, 0, 10)).toBe(10);
    expect(clamp(-3, 0, 10)).toBe(0);
    expect(clamp(Number.NaN, 2, 8)).toBe(2);
    expect(clamp01(1.8)).toBe(1);
    expect(clamp01(-0.4)).toBe(0);
    expect(clamp01(Number.NaN)).toBe(0);
    expect(lerp(10, 20, 0.25)).toBe(12.5);
    expect(smoothstep(0, 10, 5)).toBeCloseTo(0.5, 5);

    const fallback = normalizeVec3OrFallback({ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
    expect(fallback).toEqual({ x: 0, y: 1, z: 0 });

    const seg2d = distToHorizontalSegment(
      { x: 5, y: 99, z: 3 },
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 0, z: 0 },
    );
    expect(seg2d).toBeCloseTo(3, 5);

    const seg3d = distToSegment3D(
      { x: 5, y: 4, z: 3 },
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 0, z: 0 },
    );
    expect(seg3d).toBeCloseTo(5, 5);
  });

  it("culls zero-voxel open-air & duplicate carves in SdfWorld.applyCarve while compacting subsumed spheres", () => {
    const world = new SdfWorld(404, "emerald_spire");
    const spawn = world.findSpawnPoints(1)[0];
    expect(spawn).toBeDefined();
    if (!spawn) return;

    // 1. Open-sky blast well above terrain modifies 0 solid/near-surface voxels -> skipped in carveLog
    const skyOp: CarveOp = {
      center: { x: spawn.x, y: world.worldHeight + 20, z: spawn.z },
      radius: 2.0,
      shape: "sphere",
    };
    expect(world.applyCarve(skyOp)).toEqual([]);
    expect(world.getCarveLog()).toHaveLength(0);

    // 2. Real subterranean blast modifies voxels -> recorded once
    const rockOp: CarveOp = {
      center: { x: spawn.x, y: Math.max(2.5, spawn.y - 1.5), z: spawn.z },
      radius: 3.0,
      shape: "sphere",
    };
    const dirty1 = world.applyCarve(rockOp);
    expect(dirty1.length).toBeGreaterThan(0);
    expect(world.getCarveLog()).toHaveLength(1);

    // 3. Identical repeat carve at already-excavated crater modifies 0 additional voxels -> culled!
    const dirty2 = world.applyCarve(rockOp);
    expect(dirty2).toEqual([]);
    expect(world.getCarveLog()).toHaveLength(1);

    // 4. compactCarveLog drops earlier smaller spheres engulfed by a larger sphere
    const small: CarveOp = {
      center: { x: 20, y: 6, z: 20 },
      radius: 1.5,
      shape: "sphere",
    };
    const large: CarveOp = {
      center: { x: 20.2, y: 6, z: 20 },
      radius: 4.5,
      shape: "sphere",
    };
    expect(isCarveSubsumedBySphere(large, small)).toBe(true);
    expect(compactCarveLog([small, large])).toEqual([large]);
  });

  it("strictly validates ServerMessage payloads and rejects malformed wire objects", () => {
    expect(parseServerMessage(null)).toBeNull();
    expect(parseServerMessage({ type: "ERROR", message: "missing code" })).toBeNull();
    expect(
      parseServerMessage({ type: "ERROR", code: "BAD_TURN", message: "Not your turn" }),
    ).toEqual({
      type: "ERROR",
      code: "BAD_TURN",
      message: "Not your turn",
    });
    expect(parseServerMessage({ type: "ENGINE_EVENTS", events: "nope" })).toBeNull();
    expect(parseServerMessage({ type: "ENGINE_EVENTS", events: [] })).toEqual({
      type: "ENGINE_EVENTS",
      events: [],
    });
  });
});
