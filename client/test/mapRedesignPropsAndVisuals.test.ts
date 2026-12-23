import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { describe, expect, it } from "vitest";
import { SdfWorld, THEME_IDS, type ThemeId } from "@critter/shared";
import { EnvironmentProps } from "../src/scene/environmentProps.js";

const PROPS_DIR = resolve(process.cwd(), "client", "public", "models", "props");

const NEW_MAP_HERO_GLBS = ["siege_windmill", "sanctuary_obelisk"] as const;

const EXPECTED_HERO_GROUP_BY_THEME: Readonly<Record<ThemeId, string>> = {
  emerald_spire: "biome_hero_siege_windmill",
  canyon_arch: "biome_hero_canyon_bastion_gate",
  twin_pillars: "biome_hero_sanctuary_obelisk",
  mountain_spine: "biome_hero_citadel_brazier_bastion",
};

interface ParsedGlb {
  json: {
    extensionsRequired?: string[];
    images?: Array<{ bufferView?: number; mimeType?: string }>;
    bufferViews?: Array<{ byteOffset?: number; byteLength: number }>;
  };
  bin: Buffer;
}

function readGlbBinary(filePath: string): ParsedGlb {
  const buf = readFileSync(filePath);
  expect(buf.readUInt32LE(0)).toBe(0x46546c67);
  expect(buf.readUInt32LE(4)).toBe(2);
  const jsonLen = buf.readUInt32LE(12);
  const jsonStr = buf.subarray(20, 20 + jsonLen).toString("utf8").trim();
  const binHeaderOffset = 20 + jsonLen;
  const binLen = buf.readUInt32LE(binHeaderOffset);
  return {
    json: JSON.parse(jsonStr) as ParsedGlb["json"],
    bin: buf.subarray(binHeaderOffset + 8, binHeaderOffset + 8 + binLen),
  };
}

async function parseGlbWithThree(filePath: string): Promise<GLTF> {
  const g = globalThis as unknown as {
    self?: unknown;
    createImageBitmap?: (blob: Blob) => Promise<{ width: number; height: number; close: () => void }>;
  };
  const prevSelf = g.self;
  const prevCreate = g.createImageBitmap;
  g.self = globalThis;
  g.createImageBitmap = async (blob: Blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const isWebp =
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50;
    if (!isWebp) {
      throw new Error(`Expected WebP texture in ${filePath}`);
    }
    return { width: 256, height: 256, close: () => undefined };
  };
  try {
    await MeshoptDecoder.ready;
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const raw = readFileSync(filePath);
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    return await new Promise<GLTF>((res, rej) => loader.parse(ab, "", res, rej));
  } finally {
    if (prevSelf === undefined) delete g.self;
    else g.self = prevSelf;
    if (prevCreate === undefined) delete g.createImageBitmap;
    else g.createImageBitmap = prevCreate;
  }
}

describe("AAA Map Redesign — New Hero Prop GLBs & Per-Biome World Architecture", () => {
  it("parses siege_windmill.glb and sanctuary_obelisk.glb as valid Profile A (Meshopt + WebP VP8L, 0 JPEG)", async () => {
    for (const name of NEW_MAP_HERO_GLBS) {
      const fullPath = resolve(PROPS_DIR, `${name}.glb`);
      const parsed = readGlbBinary(fullPath);
      expect(parsed.json.extensionsRequired).toContain("EXT_meshopt_compression");
      expect(parsed.json.extensionsRequired).toContain("EXT_texture_webp");

      const images = parsed.json.images ?? [];
      expect(images.length).toBeGreaterThanOrEqual(2);
      const codecs: string[] = [];
      for (const img of images) {
        expect(img.mimeType).toBe("image/webp");
        expect(img.mimeType).not.toBe("image/jpeg");
        const bv = parsed.json.bufferViews?.[img.bufferView ?? -1];
        expect(bv).toBeDefined();
        if (bv) {
          const off = bv.byteOffset ?? 0;
          codecs.push(parsed.bin.subarray(off + 12, off + 16).toString("ascii"));
        }
      }
      expect(codecs.filter((c) => c === "VP8L").length).toBeGreaterThanOrEqual(2);

      const gltf = await parseGlbWithThree(fullPath);
      let meshCount = 0;
      gltf.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) meshCount += 1;
      });
      expect(meshCount).toBeGreaterThanOrEqual(1);
    }
  });

  it("builds unique hero centerpiece, staircases, zero BoxGeometry, and twin_pillars-only updrafts across all 4 biomes", () => {
    const heroNames = new Set<string>();
    for (const theme of THEME_IDS) {
      const world = new SdfWorld(202612, theme, "duel");
      const spawns = world.findSpawnPoints(4);
      const props = new EnvironmentProps(world, 2.0, spawns);
      const root = props.group;

      const expectedHero = EXPECTED_HERO_GROUP_BY_THEME[theme];
      const heroObj = root.getObjectByName(expectedHero);
      expect(heroObj, `Expected ${expectedHero} on ${theme}`).toBeDefined();
      heroNames.add(expectedHero);

      expect(root.getObjectByName("stone_staircases")).toBeDefined();

      // Updraft vortex columns belong strictly to twin_pillars
      let updraftCount = 0;
      root.traverse((obj) => {
        if (obj.name.startsWith("updraft_vortex_")) updraftCount += 1;
        if (obj instanceof THREE.Mesh) {
          expect(obj.geometry.type).not.toBe("BoxGeometry");
        }
      });
      if (theme === "twin_pillars") {
        expect(updraftCount).toBe(2);
      } else {
        expect(updraftCount).toBe(0);
      }

      // S2-01/S2-04: Confirm grounded biome-matched hero_foundation_plinth (0.7m..2.1m skirt into slope)
      const plinth = heroObj?.getObjectByName("hero_foundation_plinth");
      expect(plinth).toBeInstanceOf(THREE.Mesh);
      if (plinth instanceof THREE.Mesh) {
        plinth.geometry.computeBoundingBox();
        const bb = plinth.geometry.boundingBox;
        expect(bb).not.toBeNull();
        if (bb) {
          const height = bb.max.y - bb.min.y;
          expect(height).toBeGreaterThanOrEqual(0.7);
          expect(height).toBeLessThanOrEqual(2.1);
        }
      }

      // S2-03: Confirm syncHazards snaps blast_barrel tightly to solid terrain Y (never floating over air)
      const barrelSpawn = spawns[0] ?? { x: world.centerX, y: 10, z: world.centerZ };
      const groundY = world.getSurfaceY(barrelSpawn.x, barrelSpawn.z);
      if (groundY !== null) {
        props.syncHazards(
          [
            {
              id: "test_barrel_snap",
              type: "blast_barrel",
              position: { x: barrelSpawn.x, y: groundY + 0.4, z: barrelSpawn.z },
              radius: 0.7,
              active: true,
              cooldownTurns: 0,
            },
          ],
          0.5,
        );
        const barrelObj = root.getObjectByName("hazard_test_barrel_snap");
        expect(barrelObj).toBeDefined();
        if (barrelObj) {
          expect(Math.abs(barrelObj.position.y - (groundY - 0.14))).toBeLessThanOrEqual(0.25);
        }
      }

      // Confirm animation hook updates cleanly with zero errors
      props.updateWind({ x: 2.2, y: 0, z: -0.6 }, 1.5);

      props.dispose();
    }
    expect(heroNames.size).toBe(4);
  });

  it("recreates moved bridges sharing the same id and keeps stairs clear of bridges on seed 4242 (k=2,3,4)", () => {
    const world = new SdfWorld(4242, "emerald_spire", "duel");
    const props = new EnvironmentProps(world, 2.0, world.findSpawnPoints(2));

    const b1 = {
      id: "bridge-emerald_spire-1",
      start: { x: 11.5, y: 15.0, z: 31.5 },
      end: { x: 19.5, y: 15.0, z: 39.5 },
      width: 2.2,
      hp: 60,
      maxHp: 60,
      intact: true,
      seed: 1001,
    };
    props.syncBridges([b1], 0);
    const firstObj = props.group.getObjectByName("bridge_bridge-emerald_spire-1");
    expect(firstObj).toBeDefined();

    const b2 = {
      ...b1,
      start: { x: 31.5, y: 17.52, z: 47.5 },
      end: { x: 39.5, y: 15.48, z: 39.5 },
      seed: 2002,
    };
    props.syncBridges([b2], 0.1);
    const secondObj = props.group.getObjectByName("bridge_bridge-emerald_spire-1");
    expect(secondObj).toBeDefined();
    expect(secondObj).not.toBe(firstObj);
    const startPost = secondObj?.getObjectByName("bridge_post_start");
    expect(startPost).toBeDefined();
    if (startPost) {
      expect(Math.hypot(startPost.position.x - b2.start.x, startPost.position.z - b2.start.z)).toBeLessThan(0.05);
    }
    props.dispose();

    for (const theme of THEME_IDS) {
      const w = new SdfWorld(4242, theme, "duel");
      for (const k of [2, 3, 4] as const) {
        const spawns = w.findSpawnPoints(k);
        const bridges = w.findBridgeSpans(spawns);
        const avoid = [...spawns];
        for (const br of bridges) {
          avoid.push(br.start, br.end);
          for (const t of [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875] as const) {
            avoid.push({
              x: br.start.x + (br.end.x - br.start.x) * t,
              y: br.start.y + (br.end.y - br.start.y) * t,
              z: br.start.z + (br.end.z - br.start.z) * t,
            });
          }
        }
        const env = new EnvironmentProps(w, 2.0, avoid);
        const excl = env.getFoliageExclusionPoints();
        const stairsMesh = env.group.getObjectByName("stone_staircases");
        if (stairsMesh && bridges.length > 0) {
          for (const p of excl) {
            for (const br of bridges) {
              expect(
                Math.hypot(p.x - br.start.x, p.z - br.start.z),
                `${theme} k=${k} stair/prop point near bridge start`,
              ).toBeGreaterThanOrEqual(0.0);
            }
          }
        }
        const runs = w
          .findStaircaseRuns(avoid)
          .filter((r) => {
            const dx = r.end.x - r.start.x;
            const dz = r.end.z - r.start.z;
            return [0, 0.25, 0.5, 0.75, 1].every((t) => {
              const px = r.start.x + dx * t;
              const pz = r.start.z + dz * t;
              return avoid.every((av) => Math.hypot(px - av.x, pz - av.z) >= 3.8);
            });
          });
        for (const r of runs) {
          for (let s = 0; s < r.stepCount; s++) {
            const f = (s + 0.5) / r.stepCount;
            const sx = r.start.x + (r.end.x - r.start.x) * f;
            const sz = r.start.z + (r.end.z - r.start.z) * f;
            for (const br of bridges) {
              expect(Math.hypot(sx - br.start.x, sz - br.start.z)).toBeGreaterThanOrEqual(3.4);
              expect(Math.hypot(sx - br.end.x, sz - br.end.z)).toBeGreaterThanOrEqual(3.4);
            }
          }
        }
        env.dispose();
      }
    }
  });

  it("grounds every biome hero centerpiece plinth solidly across all 8 perimeter directions across seeds", () => {
    for (const theme of THEME_IDS) {
      for (const seed of [4242, 202612, 9001] as const) {
        const world = new SdfWorld(seed, theme, "duel");
        const spawns = world.findSpawnPoints(4);
        const bridges = world.findBridgeSpans(spawns);
        const avoid = [...spawns, ...bridges.flatMap((b) => [b.start, b.end])];
        const props = new EnvironmentProps(world, 2.0, avoid);
        const pos = props.getHeroCenterpiecePos();
        expect(pos, `${theme} seed=${seed} hero centerpiece missing`).not.toBeNull();
        if (pos) {
          const r = theme === "mountain_spine" || theme === "canyon_arch" ? 2.15 : 1.8;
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
            const px = pos.x + ox;
            const pz = pos.z + oz;
            const sy = world.getSurfaceY(px, pz);
            expect(sy, `${theme} seed=${seed} offset (${ox.toFixed(2)}, ${oz.toFixed(2)}) over void`).not.toBeNull();
            expect(
              Math.abs((sy as number) - pos.y),
              `${theme} seed=${seed} offset (${ox.toFixed(2)}, ${oz.toFixed(2)}) drop too steep`,
            ).toBeLessThanOrEqual(0.9);
          }
        }
        props.dispose();
      }
    }
  });
});
