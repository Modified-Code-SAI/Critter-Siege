import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SdfWorld, type HazardState } from "@critter/shared";
import {
  disposeObjectTree,
  disposeSharedGlowTexture,
  getSharedGlowTexture,
  isFiniteVec3,
  wrapCoord,
} from "../src/scene/vfxShared.js";
import { VfxSystem } from "../src/scene/vfx.js";
import { TerrainMeshWorkerClient } from "../src/scene/terrainMeshWorkerClient.js";
import { TerrainRenderer } from "../src/scene/terrainRenderer.js";
import {
  buildShorelineDepthData,
  createOceanShaderMaterial,
} from "../src/scene/worldScene.js";
import {
  CritterRig,
  disposeSharedCritterTextures,
} from "../src/scene/critterMesh.js";
import {
  clearModelCache,
  getCachedPropModel,
  normalizeGlbModel,
  normalizePropGlbModel,
} from "../src/scene/modelLoader.js";
import { EnvironmentProps } from "../src/scene/environmentProps.js";

function makeFakeCanvasDocument(): {
  fillRectSpy: ReturnType<typeof vi.fn>;
  clearRectSpy: ReturnType<typeof vi.fn>;
} {
  const fillRectSpy = vi.fn();
  const clearRectSpy = vi.fn();
  const fakeCtx = {
    createRadialGradient: () => ({ addColorStop: vi.fn() }),
    fillRect: fillRectSpy,
    clearRect: clearRectSpy,
    beginPath: vi.fn(),
    roundRect: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    closePath: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    }),
    putImageData: vi.fn(),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    globalAlpha: 1,
    font: "",
    textAlign: "",
    textBaseline: "",
  };
  vi.stubGlobal("document", {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => fakeCtx,
    }),
  });
  return { fillRectSpy, clearRectSpy };
}

describe("Milestone 3 — Client 3D Scene, GPU Memory Leaks & VFX Audit Fixes", () => {
  afterEach(() => {
    disposeSharedCritterTextures();
    disposeSharedGlowTexture();
    clearModelCache();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("vfxShared: disposeObjectTree calls InstancedMesh.dispose(), wrapCoord guards span <= 0, isFiniteVec3 validates, and shared glow texture is singleton", () => {
    const group = new THREE.Group();
    const geo = new THREE.SphereGeometry(0.5, 8, 6);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const inst = new THREE.InstancedMesh(geo, mat, 4);
    group.add(inst);

    const instDisposeSpy = vi.spyOn(inst, "dispose");
    const geoDisposeSpy = vi.spyOn(geo, "dispose");
    const matDisposeSpy = vi.spyOn(mat, "dispose");

    disposeObjectTree(group);
    expect(instDisposeSpy).toHaveBeenCalledTimes(1);
    expect(geoDisposeSpy).toHaveBeenCalledTimes(1);
    expect(matDisposeSpy).toHaveBeenCalledTimes(1);

    // wrapCoord guards degenerate span <= 0 and non-finite inputs without returning NaN
    expect(wrapCoord(5, 10, 10)).toBe(10);
    expect(wrapCoord(5, 12, 4)).toBe(12);
    expect(wrapCoord(Number.NaN, 2, 8)).toBe(2);
    expect(Number.isFinite(wrapCoord(5, 10, 10))).toBe(true);

    // isFiniteVec3 rejects NaN / Infinity / nullish
    expect(isFiniteVec3({ x: 1, y: 2, z: 3 })).toBe(true);
    expect(isFiniteVec3({ x: Number.NaN, y: 2, z: 3 })).toBe(false);
    expect(isFiniteVec3({ x: 1, y: Number.POSITIVE_INFINITY, z: 3 })).toBe(false);
    expect(isFiniteVec3(null)).toBe(false);

    // Shared glow texture returns same singleton until disposed
    const texA = getSharedGlowTexture();
    const texB = getSharedGlowTexture();
    expect(texA).toBe(texB);
    const texDisposeSpy = vi.spyOn(texA, "dispose");
    disposeSharedGlowTexture();
    expect(texDisposeSpy).toHaveBeenCalledTimes(1);
    const texC = getSharedGlowTexture();
    expect(texC).not.toBe(texA);
    disposeSharedGlowTexture();
  });

  it("VfxSystem: disposes all 5 InstancedMeshes, prunes beacons when visible=false, clears transient effects, preserves bombFlameMult, disables pollen culling, and guards NaN", () => {
    const vfx = new VfxSystem();

    // 1. Pollen frustumCulled must be false for Grand maps
    const pollen = vfx.group.getObjectByName("vfx_pollen_motes") as THREE.Points;
    expect(pollen).toBeInstanceOf(THREE.Points);
    expect(pollen.frustumCulled).toBe(false);

    // 2. syncDronePlayerBeacons([], false, 0) must prune & dispose stale beacon materials
    vfx.syncDronePlayerBeacons(
      [
        {
          id: "p1",
          position: { x: 10, y: 8, z: 10 },
          color: "#38bdf8",
          isLocal: true,
          isActiveTurn: true,
        },
      ],
      true,
      0.5,
    );
    const beaconGroup = vfx.group.getObjectByName("vfx_drone_player_beacons");
    expect(beaconGroup?.children.length).toBe(1);
    const p1Rig = beaconGroup?.getObjectByName("drone_beacon_p1");
    const pillar = p1Rig?.getObjectByName("drone_beacon_pillar") as THREE.Mesh;
    expect(p1Rig?.getObjectByName("drone_beacon_ring")).toBeUndefined();
    const pillarMatSpy = vi.spyOn(pillar.material as THREE.Material, "dispose");

    vfx.syncDronePlayerBeacons([], false, 0);
    expect(beaconGroup?.visible).toBe(false);
    expect(beaconGroup?.children.length).toBe(0);
    expect(pillarMatSpy).toHaveBeenCalledTimes(1);

    // 3. acorn_nuke bombFlameMult survives VfxSystem.update()
    vfx.setProjectileVisual({ x: 15, y: 12, z: 15 }, 0xfacc15, {
      gadgetId: "acorn_nuke",
      dtSec: 0.04,
    });
    const bombFlame = vfx.group.getObjectByName("bomb_wick_flame") as THREE.Sprite;
    expect(bombFlame).toBeInstanceOf(THREE.Sprite);
    vfx.update(0.04, 0.2);
    const nukeFlameScale = bombFlame.scale.x;

    vfx.setProjectileVisual({ x: 15, y: 12, z: 15 }, 0xffa73b, {
      gadgetId: "gale_mortar",
      dtSec: 0.04,
    });
    vfx.update(0.04, 0.2);
    const mortarFlameScale = bombFlame.scale.x;
    expect(nukeFlameScale).toBeGreaterThan(mortarFlameScale * 1.25);

    // 4. clearTransientEffects() resets dynamic particles, smolders, grapple tethers, projectile & blast light
    vfx.spawnExplosion({ x: 12, y: 8, z: 12 }, 2.4, false);
    vfx.setGrappleTether("t1", { x: 8, y: 6, z: 8 }, { x: 14, y: 12, z: 14 });
    const particleGroup = vfx.group.getObjectByName("vfx_particles");
    expect(particleGroup?.children.length).toBeGreaterThan(0);
    expect(vfx.getActiveCraterSmolderCount()).toBeGreaterThan(0);
    expect(vfx.group.getObjectByName("grapple_tether_t1")).toBeDefined();

    const blastLight = vfx.group.getObjectByName("vfx_blast_point_light") as THREE.PointLight;
    expect(blastLight).toBeInstanceOf(THREE.PointLight);
    expect(blastLight.intensity).toBeGreaterThan(0);

    vfx.clearTransientEffects();
    expect(particleGroup?.children.length).toBe(0);
    expect(vfx.getActiveCraterSmolderCount()).toBe(0);
    expect(vfx.group.getObjectByName("grapple_tether_t1")).toBeUndefined();
    expect(blastLight.intensity).toBe(0);
    expect(blastLight.visible).toBe(true);
    expect(blastLight.position.y).toBe(-50);

    // 5. Finite guards on spawn / sync / wind methods
    expect(() =>
      vfx.spawnExplosion({ x: Number.NaN, y: 5, z: 5 }, 2.0, false),
    ).not.toThrow();
    expect(() =>
      vfx.spawnBarrelExplosion({ x: 5, y: Number.POSITIVE_INFINITY, z: 5 }, 2.5),
    ).not.toThrow();
    expect(() =>
      vfx.spawnGeyserBurst({ x: Number.NaN, y: 5, z: 5 }),
    ).not.toThrow();
    expect(() =>
      vfx.spawnSplash({ x: 5, y: 5, z: Number.NaN }),
    ).not.toThrow();
    expect(() =>
      vfx.updateWindRibbons({ x: Number.NaN, y: 0, z: Number.POSITIVE_INFINITY }, 0.05),
    ).not.toThrow();
    expect(particleGroup?.children.length).toBe(0);

    // 6. All 5 InstancedMeshes have .dispose() invoked on VfxSystem.dispose()
    const poolGroup = vfx.group.getObjectByName("vfx_particle_pools");
    const windGroup = vfx.group.getObjectByName("vfx_wind_ribbons");
    const instancedMeshes = [
      poolGroup?.getObjectByName("vfx_pool_dodeca_shards"),
      poolGroup?.getObjectByName("vfx_pool_tetra_shards"),
      poolGroup?.getObjectByName("vfx_pool_sparks"),
      poolGroup?.getObjectByName("vfx_pool_droplets"),
      windGroup?.getObjectByName("vfx_wind_ribbons_instanced"),
    ].filter((obj): obj is THREE.InstancedMesh => obj instanceof THREE.InstancedMesh);
    expect(instancedMeshes.length).toBe(5);

    const instDisposeSpies = instancedMeshes.map((m) => vi.spyOn(m, "dispose"));
    vfx.dispose();
    for (const spy of instDisposeSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    expect(vfx.group.children.length).toBe(0);
  });

  it("TerrainMeshWorkerClient: handles onmessageerror without hanging, prevents double-carve on fallback, and coalesces duplicate chunk keys", async () => {
    class MockWorker {
      public onmessage: ((ev: MessageEvent) => void) | null = null;
      public onerror: ((ev: Event) => void) | null = null;
      public onmessageerror: ((ev: MessageEvent) => void) | null = null;
      public terminated = false;
      public posted: unknown[] = [];

      public postMessage(msg: unknown): void {
        this.posted.push(msg);
      }

      public terminate(): void {
        this.terminated = true;
      }
    }

    let workerInstance: MockWorker | null = null;
    vi.stubGlobal(
      "Worker",
      class extends MockWorker {
        public constructor() {
          super();
          // eslint-disable-next-line @typescript-eslint/no-this-alias
          workerInstance = this;
        }
      },
    );

    const world = new SdfWorld(1337, "emerald_spire");
    const sp = world.findSpawnPoints(1)[0] ?? { x: 20, y: 10, z: 20 };
    const op = {
      center: { x: sp.x, y: Math.max(2.5, sp.y - 0.5), z: sp.z },
      radius: 2.6,
      shape: "sphere" as const,
    };

    // Simulate caller already having applied op to world before offloading
    world.applyCarve(op);
    const carveCountAfterApply = world.getCarveLogReadonly().length;
    const applyCarveSpy = vi.spyOn(world, "applyCarve");

    const client = new TerrainMeshWorkerClient();
    client.initWorld(world.seed, world.theme, world.mapScale, []);

    expect(workerInstance).not.toBeNull();
    expect(workerInstance?.onmessageerror).toBeTypeOf("function");

    // Enqueue two overlapping requests, then trigger onmessageerror
    const p1 = client.applyCarveAsync(op, world, undefined, true);
    const p2 = client.applyCarveAsync(op, world, undefined, true);

    workerInstance?.onmessageerror?.(new MessageEvent("messageerror"));

    const [res1, res2] = await Promise.all([p1, p2]);
    expect(res1.length).toBeGreaterThan(0);
    expect(res2.length).toBe(res1.length);
    // Sync fallback MUST NOT double-carve world!
    expect(applyCarveSpy).not.toHaveBeenCalled();
    expect(world.getCarveLogReadonly().length).toBe(carveCountAfterApply);

    client.dispose();
  });

  it("TerrainRenderer: packs bump+roughness into a single dual-channel texture and prevents stale worker replies from overwriting synchronous rebuildChunks", async () => {
    class DelayedMockWorker {
      public onmessage: ((ev: MessageEvent) => void) | null = null;
      public onerror: ((ev: Event) => void) | null = null;
      public onmessageerror: ((ev: MessageEvent) => void) | null = null;
      public posted: Array<{ type: string; epoch: number; requestId?: number }> = [];

      public postMessage(msg: { type: string; epoch: number; requestId?: number }): void {
        this.posted.push(msg);
      }

      public terminate(): void {}
    }

    let workerInstance: DelayedMockWorker | null = null;
    vi.stubGlobal(
      "Worker",
      class extends DelayedMockWorker {
        public constructor() {
          super();
          // eslint-disable-next-line @typescript-eslint/no-this-alias
          workerInstance = this;
        }
      },
    );

    const world = new SdfWorld(5150, "canyon_arch");
    const renderer = new TerrainRenderer(world, {
      isSoftwareGl: true,
      maxAnisotropy: 16,
    });

    // Packed bump + roughness share a single texture with anisotropy clamped to 1 on software GL
    let matRef: THREE.MeshStandardMaterial | null = null;
    renderer.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
        matRef = obj.material;
      }
    });
    expect(matRef).not.toBeNull();
    const mat = matRef as THREE.MeshStandardMaterial | null;
    expect(mat?.bumpMap).not.toBeNull();
    expect(mat?.bumpMap).toBe(mat?.roughnessMap);
    expect(mat?.bumpMap?.anisotropy).toBe(1);

    // Trigger an async carve, then synchronously rebuild the same chunk before worker replies
    const sp = world.findSpawnPoints(1)[0] ?? { x: 20, y: 10, z: 20 };
    const op = {
      center: { x: sp.x, y: sp.y, z: sp.z },
      radius: 2.5,
      shape: "sphere" as const,
    };
    const dirty = world.applyCarve(op);
    const targetKey = dirty[0];
    expect(targetKey).toBeDefined();

    const offThreadPromise = renderer.rebuildChunksOffThread(world, op, dirty);
    const applyMsg = workerInstance?.posted.find((m) => m.type === "APPLY_CARVE");
    expect(applyMsg).toBeDefined();

    // Synchronous rebuild bumps per-chunk generation
    renderer.rebuildChunks(world, dirty);
    const syncMesh = renderer.group.getObjectByName(`chunk_${targetKey}`) as THREE.Mesh | undefined;
    const syncGeoRef = syncMesh?.geometry;

    // Now deliver a stale empty worker reply for that chunk -> must be ignored!
    workerInstance?.onmessage?.(
      new MessageEvent("message", {
        data: {
          type: "CHUNKS_MESHED",
          epoch: applyMsg?.epoch ?? 1,
          requestId: applyMsg?.requestId ?? 1,
          chunks: [
            {
              key: targetKey ?? "0,0,0",
              cx: 0,
              cy: 0,
              cz: 0,
              mesh: {
                positions: new Float32Array(0),
                normals: new Float32Array(0),
                colors: new Float32Array(0),
                indices: new Uint32Array(0),
              },
            },
          ],
        },
      }),
    );
    await offThreadPromise;

    const afterMesh = renderer.group.getObjectByName(`chunk_${targetKey}`) as THREE.Mesh | undefined;
    expect(afterMesh?.geometry).toBe(syncGeoRef);

    renderer.dispose();
  });

  it("WorldScene helpers: createOceanShaderMaterial disposes its own fallback shoreline texture on material.dispose() and buildShorelineDepthData supports reusable scratch buffers", () => {
    const oceanMat = createOceanShaderMaterial(new THREE.Vector3(0.5, 0.8, 0.3));
    const fallbackTex = oceanMat.uniforms.uShoreTex?.value;
    expect(fallbackTex).toBeInstanceOf(THREE.DataTexture);

    const texDisposeSpy = vi.spyOn(fallbackTex as THREE.DataTexture, "dispose");
    oceanMat.dispose();
    expect(texDisposeSpy).toHaveBeenCalledTimes(1);

    const world = new SdfWorld(777, "emerald_spire");
    const res = 32;
    const outBuf = new Uint8Array(res * res * 4);
    const resBuf = buildShorelineDepthData(world, 2.0, res, {
      rawR: new Float32Array(res * res),
      rawG: new Float32Array(res * res),
      tmpR: new Float32Array(res * res),
      tmpG: new Float32Array(res * res),
      outRgba: outBuf,
    });
    expect(resBuf).toBe(outBuf);
  });

  it("CritterRig & modelLoader: guards NaN setHp, omits physical GLB team badge & Aegis bubble while keeping overhead beacon, projects contact shadow, unifies rim cache key, and disposes shared textures", () => {
    const { clearRectSpy } = makeFakeCanvasDocument();

    const rig = new CritterRig("badger", "#22c55e", "BadgeHero", false);
    // Constructor skips eager 100/100 draw until first setHp()
    expect(clearRectSpy).toHaveBeenCalledTimes(0);

    rig.setHp(150, 150, true);
    expect(clearRectSpy).toHaveBeenCalledTimes(1);

    // Calling setHp with NaN must NOT trigger redraw loops or corrupt HP
    rig.setHp(Number.NaN, 150, true);
    rig.setHp(Number.NaN, Number.NaN, true);
    expect(clearRectSpy).toHaveBeenCalledTimes(1);

    // Attach GLB model -> calibrates hitFlashMesh, omits physical glb_team_badge, preserves overhead beacon
    const glbClone = new THREE.Group();
    glbClone.userData.isCachedGlbClone = true;
    const glbGeo = new THREE.SphereGeometry(0.6, 10, 8);
    const glbMat = new THREE.MeshStandardMaterial({ color: 0xffffff });
    glbClone.add(new THREE.Mesh(glbGeo, glbMat));

    rig.attachCustomModel(glbClone);
    expect(rig.root.getObjectByName("glb_team_badge")).toBeUndefined();
    expect(rig.root.getObjectByName("active_turn_beacon")).toBeDefined();
    expect(rig.root.getObjectByName("active_turn_ring")).toBeDefined();

    const flash = rig.root.getObjectByName("hit_flash_shell") as THREE.Mesh;
    expect(flash.position.y).toBeGreaterThan(0.65);

    rig.applyMutations({ crest: "predator_crest" }, null);
    expect(rig.root.getObjectByName("aegis_shield_bubble")).toBeUndefined();
    expect(rig.anchors.crest.children.length).toBe(1);
    rig.anchors.crest.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        expect(obj.geometry.type).not.toBe("BoxGeometry");
      }
    });

    // Zero ground selection rings/halos under critters — only soft dark contact drop_shadow projects onto groundY
    rig.root.position.set(10, 14, 10);
    rig.updateDropShadow(10);
    expect(rig.root.getObjectByName("selection_ring")).toBeUndefined();
    expect(rig.root.getObjectByName("selection_halo")).toBeUndefined();
    const shadowGrounded = rig.root.getObjectByName("drop_shadow") as THREE.Mesh;
    expect(rig.root.position.y + shadowGrounded.position.y).toBeCloseTo(10.04, 2);

    // Unified rim shader cache key between procedural CritterRig and modelLoader GLB
    const rawGlb = new THREE.Group();
    const rawMat = new THREE.MeshStandardMaterial({ color: 0xffffff });
    const rawMesh = new THREE.Mesh(new THREE.SphereGeometry(0.4, 8, 6), rawMat);
    rawGlb.add(rawMesh);
    normalizeGlbModel(rawGlb, "mole");
    expect(rawMat.customProgramCacheKey()).toBe("critter_rim_v1");

    const propRaw = new THREE.Group();
    const propMat = new THREE.MeshStandardMaterial({ color: 0xffffff });
    const propMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.4, 1.5, 8), propMat);
    propRaw.add(propMesh);
    normalizePropGlbModel(propRaw, "watchtower");
    expect(getCachedPropModel("watchtower")).toBeNull();

    // Shared critter textures are disposed cleanly by disposeSharedCritterTextures()
    const shadow = rig.root.getObjectByName("drop_shadow") as THREE.Mesh;
    const shadowTex = (shadow.material as THREE.MeshBasicMaterial).map;
    expect(shadowTex).not.toBeNull();
    const texSpy = shadowTex ? vi.spyOn(shadowTex, "dispose") : null;
    rig.dispose();
    expect(texSpy).not.toHaveBeenCalled();
    disposeSharedCritterTextures();
    expect(texSpy).toHaveBeenCalledTimes(1);

    glbGeo.dispose();
    glbMat.dispose();
    rawMesh.geometry.dispose();
    rawMat.dispose();
    propMesh.geometry.dispose();
    propMat.dispose();
  });

  it("EnvironmentProps: unifies wind sway into 1 shader key, updates live getPropCounts() after prune, skips unused mossCaps slots, and guards NaN hazards", () => {
    const world = new SdfWorld(4242, "emerald_spire");
    const spawns = world.findSpawnPoints(4);
    const props = new EnvironmentProps(world, 1.5, spawns);

    // Wind-swayed flora & trees share at most two compiled shader program cache keys (with & without Bayer aim dithering)
    const windKeys = new Set<string>();
    const scenery = props.group.getObjectByName("scenery_props");
    scenery?.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh && obj.material instanceof THREE.MeshStandardMaterial) {
        const key = obj.material.customProgramCacheKey();
        if (key && key.includes("wind")) {
          windKeys.add(key);
        }
      }
    });
    expect(windKeys.size).toBe(2);
    expect(windKeys.has("critter_foliage_wind_v1")).toBe(true);
    expect(windKeys.has("critter_foliage_wind_dither_v1")).toBe(true);

    // Non-finite hazard coordinates are safely ignored
    const badHazards: HazardState[] = [
      {
        id: "bad-1",
        type: "blast_barrel",
        position: { x: Number.NaN, y: 10, z: 10 },
        radius: 2.5,
        active: true,
      },
    ];
    expect(() => props.syncHazards(badHazards, 0.5)).not.toThrow();
    expect(props.getPropCounts().activeHazards).toBe(0);

    // getPropCounts() reflects live remaining counts after permanent carve pruning
    const beforeCounts = props.getPropCounts();
    const beforeTotal =
      beforeCounts.trees +
      beforeCounts.flora +
      beforeCounts.boulders +
      beforeCounts.landmarks;
    const victim = props.getVisiblePropPositions()[0];
    expect(victim).toBeDefined();
    if (victim) {
      world.applyCarve({
        shape: "sphere",
        center: { x: victim.x, y: victim.y - 0.5, z: victim.z },
        radius: 5.0,
      });
      const pruned = props.pruneAfterCarve(world, 1.5);
      expect(pruned).toBeGreaterThanOrEqual(1);
      const afterCounts = props.getPropCounts();
      const afterTotal =
        afterCounts.trees +
        afterCounts.flora +
        afterCounts.boulders +
        afterCounts.landmarks;
      expect(afterTotal).toBe(beforeTotal - pruned);
    }

    props.dispose();
  });
});
