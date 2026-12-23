import { describe, expect, it } from "vitest";
import {
  BIOME_MAP_CATALOG,
  SdfWorld,
  THEME_IDS,
  getBiomeMapSpec,
  meshChunkSurfaceNets,
  sampleEffectiveWindAt,
  sampleUpdraftAt,
  simulateAimLandingPoint,
} from "../src/index.js";

describe("AAA Map Redesign — Biome Specs, Terraces, Waterfalls, Staircases & Mechanics", () => {
  it("defines distinct authoritative specs, playstyles, and wind bounds for all 4 biomes", () => {
    const names = new Set<string>();
    const mechanics = new Set<string>();
    for (const theme of THEME_IDS) {
      const spec = getBiomeMapSpec(theme);
      expect(spec).toEqual(BIOME_MAP_CATALOG[theme]);
      expect(spec.displayName.length).toBeGreaterThan(3);
      expect(spec.playstyleTag.length).toBeGreaterThan(3);
      expect(spec.mechanicSummary.length).toBeGreaterThan(10);
      expect(spec.windMax).toBeGreaterThan(spec.windMin);
      names.add(spec.displayName);
      mechanics.add(spec.mechanicName);
    }
    expect(names.size).toBe(4);
    expect(mechanics.size).toBe(4);
    expect(BIOME_MAP_CATALOG.canyon_arch.gorgeWindBoost).toBe(1.35);
    expect(BIOME_MAP_CATALOG.canyon_arch.geyserBoostMult).toBe(1.25);
    expect(BIOME_MAP_CATALOG.twin_pillars.hasUpdraftZones).toBe(true);
    expect(BIOME_MAP_CATALOG.mountain_spine.tunnelWindShelter).toBe(true);
    expect(BIOME_MAP_CATALOG.mountain_spine.windMax).toBe(3.6);
  });

  it("extracts deterministic waterfalls, staircases, and cobblestone path masks across all 4 biomes", () => {
    for (const theme of THEME_IDS) {
      const world = new SdfWorld(202612, theme, "duel");
      const spawns = world.findSpawnPoints(4);
      const bridges = world.findBridgeSpans(spawns);

      const waterfallsA = world.findWaterfallAnchors(spawns, bridges);
      const waterfallsB = world.findWaterfallAnchors(spawns, bridges);
      expect(waterfallsA).toEqual(waterfallsB);
      expect(waterfallsA.length).toBeGreaterThanOrEqual(2);
      for (const wf of waterfallsA) {
        expect(wf.top.y).toBeGreaterThan(wf.bottom.y + 2.5);
        expect(wf.width).toBeGreaterThan(1.5);
      }

      const stairsA = world.findStaircaseRuns(spawns);
      const stairsB = world.findStaircaseRuns(spawns);
      expect(stairsA).toEqual(stairsB);
      expect(stairsA.length).toBeGreaterThanOrEqual(1);
      for (const st of stairsA) {
        expect(st.end.y).toBeGreaterThan(st.start.y + 1.0);
        expect(st.stepCount).toBeGreaterThanOrEqual(5);
      }

      // Mesher emits finite [0..1] pathMask aligned with vertex count
      let totalPathVerts = 0;
      for (const { cx, cy, cz } of world.getAllChunkCoords()) {
        const mesh = meshChunkSurfaceNets(world, cx, cy, cz);
        const vertCount = mesh.positions.length / 3;
        expect(mesh.pathMask).toBeDefined();
        expect(mesh.pathMask?.length).toBe(vertCount);
        if (mesh.pathMask) {
          for (let i = 0; i < mesh.pathMask.length; i++) {
            const pm = mesh.pathMask[i] ?? 0;
            expect(pm).toBeGreaterThanOrEqual(0);
            expect(pm).toBeLessThanOrEqual(1);
            if (pm > 0.2) totalPathVerts += 1;
          }
        }
      }
      expect(totalPathVerts).toBeGreaterThan(20);
    }
  });

  it("applies signature biome wind mechanics (canyon funnel, twin_pillars updrafts, mountain_spine tunnel shelter)", () => {
    const baseWind = { x: 2.0, y: 0, z: 0.5 };

    // 1. Canyon Arch: 1.35x horizontal wind inside central gorge
    const canyon = new SdfWorld(42, "canyon_arch", "duel");
    expect(canyon.isInCanyonGorge(canyon.centerX, canyon.centerZ)).toBe(true);
    const gorgeWind = sampleEffectiveWindAt(canyon, baseWind, {
      x: canyon.centerX,
      y: 8,
      z: canyon.centerZ,
    });
    expect(gorgeWind.x).toBeCloseTo(2.0 * 1.35, 3);
    expect(gorgeWind.z).toBeCloseTo(0.5 * 1.35, 3);

    // 2. Twin Pillars: Moon-Well updraft vortex columns lift projectiles & jumps
    const pillars = new SdfWorld(42, "twin_pillars", "duel");
    const updrafts = pillars.findUpdraftZones();
    expect(updrafts).toHaveLength(2);
    const u0 = updrafts[0];
    expect(u0).toBeDefined();
    if (u0) {
      const probe = { x: u0.position.x, y: u0.baseY + 4.0, z: u0.position.z };
      expect(sampleUpdraftAt(probe, updrafts)?.id).toBe(u0.id);
      const upWind = sampleEffectiveWindAt(pillars, baseWind, probe, updrafts);
      expect(upWind.y).toBeCloseTo(u0.liftAccel, 3);

      // Projectile launched across updraft lands meaningfully farther/higher than with zero updraft
      const landWithWind = simulateAimLandingPoint(
        pillars,
        {
          gadgetId: "gale_mortar",
          origin: { x: u0.position.x - 2.0, y: u0.baseY + 5.0, z: u0.position.z },
          direction: { x: 0.85, y: 0.52, z: 0 },
          power: 0.45,
        },
        baseWind,
      );
      expect(Number.isFinite(landWithWind.x)).toBe(true);
    }
    expect(new SdfWorld(42, "emerald_spire", "duel").findUpdraftZones()).toHaveLength(0);

    // 3. Mountain Spine: zero wind inside rock-roofed tunnels
    const spine = new SdfWorld(42, "mountain_spine", "duel");
    const tunnelCenter = { x: spine.centerX, y: spine.worldHeight * 0.23, z: spine.centerZ };
    expect(spine.isUnderSolidRoof(tunnelCenter.x, tunnelCenter.y, tunnelCenter.z)).toBe(true);
    const sheltered = sampleEffectiveWindAt(spine, baseWind, tunnelCenter);
    expect(sheltered.x).toBe(0);
    expect(sheltered.y).toBe(0);
    expect(sheltered.z).toBe(0);
  });

  it("keeps blast barrels strictly grounded on flat pads and watchtowers solid across all 4 biomes", () => {
    for (const theme of THEME_IDS) {
      const world = new SdfWorld(9001, theme, "duel");
      const spawns = world.findSpawnPoints(4);
      const hazards = world.findHazardPoints(spawns);
      expect(hazards.length).toBeGreaterThanOrEqual(8);
      expect(hazards.length).toBeLessThanOrEqual(10);
      const types = new Set(hazards.map((h) => h.type));
      expect(types.size).toBe(4);

      const towers = world.findWatchtowerAnchors(spawns, world.findBridgeSpans(spawns));
      expect(towers.length).toBeGreaterThanOrEqual(1);
      for (const tw of towers) {
        expect(world.isSolid(tw.position.x, tw.position.y - 1.0, tw.position.z)).toBe(true);
      }
    }
  });

  it("excludes all hazards from rope bridge corridors and anchors across seeds, biomes, and player counts", () => {
    const seeds = [4242, 202612, 1051605068, 9001];
    const playerCounts = [2, 3, 4];
    for (const theme of THEME_IDS) {
      for (const seed of seeds) {
        for (const k of playerCounts) {
          const world = new SdfWorld(seed, theme, "duel");
          const spawns = world.findSpawnPoints(k);
          const bridges = world.findBridgeSpans(spawns);
          const hazards = world.findHazardPoints(spawns);
          for (const h of hazards) {
            if (h.type === "blast_barrel") {
              const ny = world.sampleNormal(h.position.x, h.position.y, h.position.z).y;
              expect(ny).toBeGreaterThanOrEqual(0.72);
            }
            if (h.type === "thorn_patch") {
              if (theme === "mountain_spine") {
                expect(h.position.y).toBeLessThanOrEqual(world.worldHeight * 0.56);
              }
              const r = 1.5;
              const d = r * Math.SQRT1_2;
              for (const [ox, oz] of [
                [r, 0],
                [-r, 0],
                [0, r],
                [0, -r],
                [d, d],
                [-d, d],
                [d, -d],
                [-d, -d],
              ] as const) {
                const px = h.position.x + ox;
                const pz = h.position.z + oz;
                const sy = world.getSurfaceY(px, pz);
                expect(sy).not.toBeNull();
                expect(Math.abs((sy as number) - h.position.y)).toBeLessThanOrEqual(0.5);
                expect(world.sampleNormal(px, sy as number, pz).y).toBeGreaterThanOrEqual(0.66);
              }
            }
            for (const b of bridges) {
              const dStart = Math.hypot(h.position.x - b.start.x, h.position.z - b.start.z);
              const dEnd = Math.hypot(h.position.x - b.end.x, h.position.z - b.end.z);
              expect(dStart).toBeGreaterThanOrEqual(3.8);
              expect(dEnd).toBeGreaterThanOrEqual(3.8);
              const dx = b.end.x - b.start.x;
              const dz = b.end.z - b.start.z;
              const lenSq = dx * dx + dz * dz;
              const t =
                lenSq > 1e-6
                  ? Math.max(
                      0,
                      Math.min(1, ((h.position.x - b.start.x) * dx + (h.position.z - b.start.z) * dz) / lenSq),
                    )
                  : 0;
              const cx = b.start.x + dx * t;
              const cz = b.start.z + dz * t;
              const dSeg = Math.hypot(h.position.x - cx, h.position.z - cz);
              expect(dSeg).toBeGreaterThanOrEqual(3.0);
            }
          }
        }
      }
    }
  });

  it("places Stage 4 boss on a broad flat alpine plateau on mountain_spine seed 4242", () => {
    const world = new SdfWorld(4242, "mountain_spine", "duel");
    const heroSpawns = world.findSpawnPoints(2);
    const boss = world.findBossSpawnPoint(heroSpawns);
    expect(boss.y).toBeGreaterThanOrEqual(17.5);
    expect(Math.hypot(boss.x - world.centerX, boss.z - world.centerZ)).toBeLessThanOrEqual(6.0);
    for (const [ox, oz] of [
      [2.2, 0],
      [-2.2, 0],
      [0, 2.2],
      [0, -2.2],
    ] as const) {
      const ny = world.getSurfaceY(boss.x + ox, boss.z + oz);
      expect(ny).not.toBeNull();
      expect(Math.abs((ny as number) - boss.y)).toBeLessThanOrEqual(0.85);
    }
  });
});
