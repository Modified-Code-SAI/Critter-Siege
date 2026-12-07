import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { SdfWorld, type ThemeId } from "@critter/shared";
import {
  GRAPHICS_PRESETS,
  getGraphicsPreset,
  isGraphicsQuality,
  resolveDefaultGraphicsQuality,
  type GraphicsQuality,
} from "../src/scene/graphicsConfig.js";
import {
  CINEMATIC_GRADE_SHADER,
  PostProcessingPipeline,
} from "../src/scene/postProcessing.js";
import { ExplosionLightPool } from "../src/scene/vfxPools.js";
import { VfxSystem } from "../src/scene/vfx.js";
import {
  TerrainRenderer,
  buildSobelNormalMapData,
} from "../src/scene/terrainRenderer.js";
import {
  EnvironmentProps,
  type CollapsedPropInfo,
} from "../src/scene/environmentProps.js";

function createMockWebGlRenderer(): THREE.WebGLRenderer {
  const mock = {
    getContext: () => null,
    getDrawingBufferSize: (target: THREE.Vector2) => target.set(1280, 720),
    getPixelRatio: () => 1,
    setRenderTarget: vi.fn(),
    render: vi.fn(),
    capabilities: { isWebGL2: false },
  };
  return mock as unknown as THREE.WebGLRenderer;
}

describe("Milestone 1: AAA Presentation Pass", () => {
  describe("graphicsConfig presets & validation", () => {
    it("defines all 4 quality tiers with expected budgets and selective bloom thresholds", () => {
      const tiers: readonly GraphicsQuality[] = ["low", "medium", "high", "ultra"];
      for (const tier of tiers) {
        const preset = getGraphicsPreset(tier);
        expect(preset.quality).toBe(tier);
        expect(preset).toBe(GRAPHICS_PRESETS[tier]);
      }

      expect(GRAPHICS_PRESETS.low.postProcessingEnabled).toBe(false);
      expect(GRAPHICS_PRESETS.low.bloomEnabled).toBe(false);
      expect(GRAPHICS_PRESETS.low.shadowsEnabled).toBe(false);
      expect(GRAPHICS_PRESETS.low.shadowMapSize).toBe(512);
      expect(GRAPHICS_PRESETS.low.maxPixelRatio).toBe(1);
      expect(GRAPHICS_PRESETS.low.maxExplosionLights).toBe(1);
      expect(GRAPHICS_PRESETS.low.debrisMultiplier).toBe(0.5);

      expect(GRAPHICS_PRESETS.medium.postProcessingEnabled).toBe(true);
      expect(GRAPHICS_PRESETS.medium.shadowMapSize).toBe(1024);
      expect(GRAPHICS_PRESETS.medium.maxPixelRatio).toBe(1.5);
      expect(GRAPHICS_PRESETS.medium.maxExplosionLights).toBe(2);
      expect(GRAPHICS_PRESETS.medium.debrisMultiplier).toBe(0.8);

      expect(GRAPHICS_PRESETS.high.postProcessingEnabled).toBe(true);
      expect(GRAPHICS_PRESETS.high.shadowMapSize).toBe(2048);
      expect(GRAPHICS_PRESETS.high.maxPixelRatio).toBe(2);
      expect(GRAPHICS_PRESETS.high.maxExplosionLights).toBe(3);
      expect(GRAPHICS_PRESETS.high.debrisMultiplier).toBe(1.0);

      expect(GRAPHICS_PRESETS.ultra.postProcessingEnabled).toBe(true);
      expect(GRAPHICS_PRESETS.ultra.shadowMapSize).toBe(2048);
      expect(GRAPHICS_PRESETS.ultra.maxPixelRatio).toBe(2);
      expect(GRAPHICS_PRESETS.ultra.maxExplosionLights).toBe(4);
      expect(GRAPHICS_PRESETS.ultra.debrisMultiplier).toBe(1.25);

      for (const tier of ["medium", "high", "ultra"] as const) {
        const p = GRAPHICS_PRESETS[tier];
        expect(p.bloomThreshold).toBeGreaterThanOrEqual(0.86);
        expect(p.bloomThreshold).toBeLessThanOrEqual(0.9);
        expect(p.bloomStrength).toBeGreaterThanOrEqual(0.28);
        expect(p.bloomStrength).toBeLessThanOrEqual(0.42);
      }
    });

    it("resolves default quality based on software GL detection and validates values strictly", () => {
      expect(resolveDefaultGraphicsQuality(true)).toBe("low");
      expect(resolveDefaultGraphicsQuality(false)).toBe("high");

      expect(isGraphicsQuality("low")).toBe(true);
      expect(isGraphicsQuality("medium")).toBe(true);
      expect(isGraphicsQuality("high")).toBe(true);
      expect(isGraphicsQuality("ultra")).toBe(true);
      expect(isGraphicsQuality("potato")).toBe(false);
      expect(isGraphicsQuality(null)).toBe(false);
      expect(isGraphicsQuality(undefined)).toBe(false);
      expect(isGraphicsQuality(42)).toBe(false);
    });
  });

  describe("PostProcessingPipeline graceful fallback, impact pulse & vignette", () => {
    it("falls back cleanly on low quality, software GL, or headless/mocked WebGL renderers", () => {
      const mockRenderer = createMockWebGlRenderer();
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera();

      const lowPipeline = new PostProcessingPipeline(
        mockRenderer,
        scene,
        getGraphicsPreset("low"),
        1280,
        720,
        1,
        false,
      );
      expect(lowPipeline.isActive()).toBe(false);
      expect(lowPipeline.render(camera)).toBe(false);
      lowPipeline.dispose();

      const swPipeline = new PostProcessingPipeline(
        mockRenderer,
        scene,
        getGraphicsPreset("ultra"),
        1280,
        720,
        2,
        true,
      );
      expect(swPipeline.isActive()).toBe(false);
      expect(swPipeline.render(camera)).toBe(false);
      swPipeline.dispose();

      // Headless renderer with getContext() === null must degrade gracefully even on ultra
      const headlessUltra = new PostProcessingPipeline(
        mockRenderer,
        scene,
        getGraphicsPreset("ultra"),
        1280,
        720,
        2,
        false,
      );
      expect(headlessUltra.isActive()).toBe(false);
      expect(headlessUltra.render(camera)).toBe(false);
      expect(() => headlessUltra.resize(1920, 1080, 2)).not.toThrow();
      expect(() => headlessUltra.dispose()).not.toThrow();
    });

    it("decays impact chromatic aberration pulses and smoothly interpolates cinematic vignette", () => {
      expect(CINEMATIC_GRADE_SHADER.uniforms.uVignette).toBeDefined();
      expect(CINEMATIC_GRADE_SHADER.uniforms.uChromatic).toBeDefined();
      expect(CINEMATIC_GRADE_SHADER.uniforms.uCavityContrast).toBeDefined();
      expect(CINEMATIC_GRADE_SHADER.uniforms.uSaturation).toBeDefined();
      expect(CINEMATIC_GRADE_SHADER.uniforms.uWarmth).toBeDefined();

      const pipeline = new PostProcessingPipeline(
        createMockWebGlRenderer(),
        new THREE.Scene(),
        getGraphicsPreset("high"),
        1280,
        720,
        1,
        false,
      );

      // NaN / negative intensities are safely ignored
      pipeline.triggerImpactPulse(Number.NaN);
      pipeline.triggerImpactPulse(-2);
      expect(pipeline.getImpactPulse()).toBe(0);

      // Peak clamping + decay
      pipeline.triggerImpactPulse(4.0);
      expect(pipeline.getImpactPulse()).toBeCloseTo(1.5, 4);
      const peak = pipeline.getImpactPulse();

      pipeline.update(0.1);
      expect(pipeline.getImpactPulse()).toBeLessThan(peak);
      expect(pipeline.getImpactPulse()).toBeGreaterThan(0);

      for (let i = 0; i < 30; i++) {
        pipeline.update(0.1);
      }
      expect(pipeline.getImpactPulse()).toBe(0);

      // Smooth cinematic vignette rise and return
      const baseVignette = pipeline.getEffectiveVignette();
      pipeline.setCinematicVignette(0.3);
      pipeline.update(0.05);
      expect(pipeline.getEffectiveVignette()).toBeGreaterThan(baseVignette);
      for (let i = 0; i < 20; i++) {
        pipeline.update(0.05);
      }
      expect(pipeline.getEffectiveVignette()).toBeCloseTo(baseVignette + 0.3, 2);

      pipeline.setCinematicVignette(Number.NaN);
      expect(pipeline.getEffectiveVignette()).toBeCloseTo(baseVignette + 0.3, 2);

      pipeline.dispose();
      expect(pipeline.getImpactPulse()).toBe(0);
      expect(pipeline.getEffectiveVignette()).toBeCloseTo(baseVignette, 4);
    });
  });

  describe("ExplosionLightPool multi-light illumination & slot recycling", () => {
    it("supports up to 4 concurrent dynamic lights and clamps setMaxLights cleanly", () => {
      const pool = new ExplosionLightPool(3);
      expect(pool.getMaxLights()).toBe(3);
      expect(pool.getActiveLightCount()).toBe(0);

      pool.trigger(1, 2, 3, 0xff6600, 8.0, 16, 0.5);
      pool.trigger(4, 2, 6, 0x38f2ff, 6.0, 14, 0.5);
      pool.trigger(8, 2, 9, 0xfacc15, 10.0, 20, 0.5);
      expect(pool.getActiveLightCount()).toBe(3);

      // Upgrading budget to 4 allows a 4th simultaneous light
      pool.setMaxLights(99);
      expect(pool.getMaxLights()).toBe(4);
      pool.trigger(12, 2, 12, 0xc084fc, 9.0, 18, 0.5);
      expect(pool.getActiveLightCount()).toBe(4);

      // Lowering budget immediately turns off excess lights
      pool.setMaxLights(2);
      expect(pool.getMaxLights()).toBe(2);
      expect(pool.getActiveLightCount()).toBe(2);
      expect(pool.lights[2]?.visible).toBe(false);
      expect(pool.lights[3]?.visible).toBe(false);

      // Floor clamping to 1
      pool.setMaxLights(0);
      expect(pool.getMaxLights()).toBe(1);
      expect(pool.getActiveLightCount()).toBe(1);

      pool.dispose();
      expect(pool.getActiveLightCount()).toBe(0);
    });

    it("steals the dimmest active slot (breaking ties by oldest) when busy", () => {
      const pool = new ExplosionLightPool(2);

      // Slot 0: dim (intensity 3), Slot 1: bright (intensity 10)
      pool.trigger(10, 5, 10, 0xff0000, 3.0, 14, 0.6);
      pool.trigger(20, 5, 20, 0x00ff00, 10.0, 14, 0.6);
      expect(pool.getActiveLightCount()).toBe(2);

      // 3rd trigger must steal Slot 0 (dimmest) while keeping Slot 1 bright at (20,5,20)
      pool.trigger(30, 5, 30, 0x0000ff, 9.0, 16, 0.6);
      expect(pool.lights[0]?.position.x).toBe(30);
      expect(pool.lights[0]?.color.getHex()).toBe(0x0000ff);
      expect(pool.lights[1]?.position.x).toBe(20);
      expect(pool.lights[1]?.color.getHex()).toBe(0x00ff00);

      // Equal intensity tie -> must steal oldest (Slot 1 was triggered before Slot 0's re-trigger)
      pool.reset();
      pool.trigger(1, 1, 1, 0xff1111, 8.0, 14, 0.5);
      pool.trigger(2, 1, 2, 0x11ff11, 8.0, 14, 0.5);
      pool.trigger(3, 1, 3, 0x1111ff, 8.0, 14, 0.5);
      expect(pool.lights[0]?.position.x).toBe(3);
      expect(pool.lights[1]?.position.x).toBe(2);

      // Quadratic decay turns lights off after duration elapses
      pool.update(0.25);
      expect(pool.lights[0]?.intensity).toBeCloseTo(2.0, 2);
      pool.update(0.3);
      expect(pool.getActiveLightCount()).toBe(0);

      pool.dispose();
    });

    it("wires setMaxExplosionLights and setDebrisMultiplier on VfxSystem cleanly", () => {
      const vfx = new VfxSystem({ isSoftwareGl: false });
      expect(vfx.getMaxExplosionLights()).toBe(3);
      expect(vfx.getDebrisMultiplier()).toBe(1.0);

      vfx.setMaxExplosionLights(4);
      vfx.setDebrisMultiplier(1.25);
      expect(vfx.getMaxExplosionLights()).toBe(4);
      expect(vfx.getDebrisMultiplier()).toBe(1.25);

      vfx.spawnExplosion({ x: 10, y: 8, z: 10 }, 2.2);
      vfx.spawnExplosion({ x: 16, y: 8, z: 14 }, 2.4, true);
      vfx.spawnExplosion({ x: 22, y: 8, z: 18 }, 2.0);
      vfx.spawnExplosion({ x: 28, y: 8, z: 22 }, 2.6);
      expect(vfx.getActiveExplosionLightCount()).toBe(4);

      vfx.dispose();
    });
  });

  describe("TerrainRenderer Sobel normal maps & 4 biome theme texture sets", () => {
    it("generates valid tangent-space Sobel normal maps from heightfields", () => {
      const size = 8;
      // Flat heightfield -> neutral (128, 128, 255) tangent normal everywhere
      const flat = new Uint8Array(size * size * 4);
      for (let i = 0; i < flat.length; i += 4) {
        flat[i] = 128;
        flat[i + 1] = 128;
        flat[i + 2] = 255;
        flat[i + 3] = 255;
      }
      const flatNormals = buildSobelNormalMapData(flat, size, 2.5);
      expect(flatNormals.length).toBe(size * size * 4);
      for (let i = 0; i < flatNormals.length; i += 4) {
        expect(flatNormals[i]).toBe(128);
        expect(flatNormals[i + 1]).toBe(128);
        expect(flatNormals[i + 2]).toBe(255);
        expect(flatNormals[i + 3]).toBe(255);
      }

      // Sloped horizontal ramp -> non-neutral X normals, strictly positive Z (>128)
      const ramp = new Uint8Array(size * size * 4);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const idx = (y * size + x) * 4;
          const h = Math.round((x / (size - 1)) * 255);
          ramp[idx] = h;
          ramp[idx + 1] = h;
          ramp[idx + 2] = 255;
          ramp[idx + 3] = 255;
        }
      }
      const rampNormals = buildSobelNormalMapData(ramp, size, 2.5);
      const midIdx = (4 * size + 4) * 4;
      expect(rampNormals[midIdx]).toBeLessThan(128);
      expect(rampNormals[midIdx + 2]).toBeGreaterThan(128);
      expect(rampNormals[midIdx + 3]).toBe(255);
    });

    it("switches cleanly across all 4 biome themes, disposes swapped textures, and preserves packed bump/roughness + normalMap", () => {
      const world = new SdfWorld(4242, "emerald_spire");
      const renderer = new TerrainRenderer(world);

      const getMaterial = (): THREE.MeshStandardMaterial => {
        let found: THREE.MeshStandardMaterial | null = null;
        renderer.group.traverse((obj) => {
          if (
            obj instanceof THREE.Mesh &&
            obj.material instanceof THREE.MeshStandardMaterial
          ) {
            found = obj.material;
          }
        });
        if (!found) {
          throw new Error("Expected terrain MeshStandardMaterial");
        }
        return found;
      };

      const mat = getMaterial();
      expect(renderer.getTheme()).toBe("emerald_spire");
      expect(mat.normalMap).toBeInstanceOf(THREE.DataTexture);
      expect(mat.bumpMap).not.toBeNull();
      expect(mat.bumpMap).toBe(mat.roughnessMap);

      const initialNormal = mat.normalMap as THREE.Texture;
      const initialRelief = mat.bumpMap as THREE.Texture;
      const disposeNormalSpy = vi.spyOn(initialNormal, "dispose");
      const disposeReliefSpy = vi.spyOn(initialRelief, "dispose");

      // Same theme is a no-op
      renderer.setTheme("emerald_spire");
      expect(disposeNormalSpy).not.toHaveBeenCalled();

      const seenNormalMaps = new Set<THREE.Texture>([initialNormal]);
      const themes: readonly ThemeId[] = [
        "canyon_arch",
        "twin_pillars",
        "mountain_spine",
      ];
      for (const theme of themes) {
        renderer.setTheme(theme);
        expect(renderer.getTheme()).toBe(theme);
        expect(mat.normalMap).not.toBeNull();
        expect(mat.bumpMap).toBe(mat.roughnessMap);
        if (mat.normalMap) {
          seenNormalMaps.add(mat.normalMap);
        }
      }

      // Old textures were disposed on swap and every theme built a fresh normal map
      expect(disposeNormalSpy).toHaveBeenCalledTimes(1);
      expect(disposeReliefSpy).toHaveBeenCalledTimes(1);
      expect(seenNormalMaps.size).toBe(4);

      const finalNormal = mat.normalMap as THREE.Texture;
      const finalRelief = mat.bumpMap as THREE.Texture;
      const finalNormalDispose = vi.spyOn(finalNormal, "dispose");
      const finalReliefDispose = vi.spyOn(finalRelief, "dispose");
      const matDispose = vi.spyOn(mat, "dispose");

      renderer.dispose();
      expect(finalNormalDispose).toHaveBeenCalledTimes(1);
      expect(finalReliefDispose).toHaveBeenCalledTimes(1);
      expect(matDispose).toHaveBeenCalledTimes(1);
    });
  });

  describe("EnvironmentProps collapse tracking & VfxSystem.spawnPropCollapseDebris", () => {
    it("returns CollapsedPropInfo[] when terrain under props is carved away and spawns collapse debris safely", () => {
      const world = new SdfWorld(4242, "emerald_spire");
      const spawns = world.findSpawnPoints(4);
      const props = new EnvironmentProps(world, 1.5, spawns);

      const visibleBefore = props.getVisiblePropPositions();
      expect(visibleBefore.length).toBeGreaterThan(0);

      // Carve a crater directly under the first few visible props
      const targetPos = visibleBefore[0];
      expect(targetPos).toBeDefined();
      if (!targetPos) {
        return;
      }
      world.applyCarve({
        shape: "sphere",
        center: { x: targetPos.x, y: targetPos.y - 0.2, z: targetPos.z },
        radius: 4.5,
      });

      const collapsed = props.pruneUnderminedProps(world, 1.5);
      expect(collapsed.length).toBeGreaterThan(0);
      for (const item of collapsed) {
        expect(["tree", "watchtower", "ruin_arch", "boulder", "shrub"]).toContain(
          item.kind,
        );
        expect(Number.isFinite(item.position.x)).toBe(true);
        expect(Number.isFinite(item.position.y)).toBe(true);
        expect(Number.isFinite(item.position.z)).toBe(true);
        expect(item.scale).toBeGreaterThan(0);
        expect(Number.isFinite(item.rotationY)).toBe(true);
      }

      // Calling again with no new carves returns an empty array
      expect(props.pruneUnderminedProps(world, 1.5)).toEqual([]);

      // Spawning debris for real collapsed props + all 5 explicit kinds + bad inputs must not throw
      const vfx = new VfxSystem({ isSoftwareGl: false });
      const allKinds: CollapsedPropInfo[] = [
        ...collapsed,
        {
          kind: "tree",
          position: { x: 10, y: 8, z: 10 },
          scale: 1.1,
          color: 0x4f9d5a,
          rotationY: 0.4,
        },
        {
          kind: "watchtower",
          position: { x: 14, y: 9, z: 12 },
          scale: 1.0,
          color: 0xb98a64,
          rotationY: 1.2,
        },
        {
          kind: "ruin_arch",
          position: { x: 18, y: 9, z: 14 },
          scale: 1.0,
          color: 0xd9cebc,
          rotationY: 2.1,
        },
        {
          kind: "boulder",
          position: { x: 22, y: 7, z: 16 },
          scale: 0.85,
          color: 0x8e867c,
          rotationY: 0.8,
        },
        {
          kind: "shrub",
          position: { x: 25, y: 7, z: 18 },
          scale: 0.75,
          color: 0x62b844,
          rotationY: 0.2,
        },
        {
          kind: "tree",
          position: { x: Number.NaN, y: 5, z: 5 },
          scale: 1.0,
          color: 0x4f9d5a,
          rotationY: 0,
        },
      ];

      expect(() => vfx.spawnPropCollapseDebris([])).not.toThrow();
      expect(() => vfx.spawnPropCollapseDebris(allKinds)).not.toThrow();
      expect(() => vfx.update(0.05, 1.0)).not.toThrow();

      vfx.dispose();
      props.dispose();
    });
  });
});
