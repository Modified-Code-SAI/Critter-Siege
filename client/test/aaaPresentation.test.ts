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
  buildOrganicGroundHeightData,
  buildSobelNormalMapData,
} from "../src/scene/terrainRenderer.js";
import {
  EnvironmentProps,
  type CollapsedPropInfo,
} from "../src/scene/environmentProps.js";
import {
  applyCloudAtmosphereToMaterial,
  bakeCloudPuffVertexColors,
  createCloudMaterial,
  getThemeAtmosphere,
} from "../src/scene/worldScene.js";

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

      expect(GRAPHICS_PRESETS.low.postProcessingEnabled).toBe(true);
      expect(GRAPHICS_PRESETS.low.bloomEnabled).toBe(false);
      expect(GRAPHICS_PRESETS.low.cinematicGradeEnabled).toBe(true);
      expect(GRAPHICS_PRESETS.low.ditherEnabled).toBe(true);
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
        expect(p.bloomThreshold).toBeCloseTo(0.95, 2);
        expect(p.bloomStrength).toBeGreaterThanOrEqual(0.08);
        expect(p.bloomStrength).toBeLessThanOrEqual(0.18);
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

      // Lowering budget immediately parks excess lights in the constant pool (visible=true, intensity=0, y=-50)
      pool.setMaxLights(2);
      expect(pool.getMaxLights()).toBe(2);
      expect(pool.getActiveLightCount()).toBe(2);
      expect(pool.lights[2]?.visible).toBe(true);
      expect(pool.lights[2]?.intensity).toBe(0);
      expect(pool.lights[2]?.position.y).toBe(-50);
      expect(pool.lights[3]?.visible).toBe(true);
      expect(pool.lights[3]?.intensity).toBe(0);
      expect(pool.lights[3]?.position.y).toBe(-50);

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

    it("orients Sobel Y-normals for WebGL flipY=true UV convention so upward-facing rock ledges have ny > 128", () => {
      const size = 8;
      // Rising Y-ramp: height increases as canvas row py increases (lower worldY rises out of groove -> top bevel faces +Y up)
      const risingYRamp = new Uint8Array(size * size * 4);
      // Falling Y-ramp: height decreases as canvas row py increases (upper overhang lip faces -Y down)
      const fallingYRamp = new Uint8Array(size * size * 4);
      for (let y = 0; y < size; y++) {
        const riseH = Math.round((y / (size - 1)) * 255);
        const fallH = 255 - riseH;
        for (let x = 0; x < size; x++) {
          const idx = (y * size + x) * 4;
          risingYRamp[idx] = riseH;
          risingYRamp[idx + 1] = riseH;
          risingYRamp[idx + 2] = 255;
          risingYRamp[idx + 3] = 255;

          fallingYRamp[idx] = fallH;
          fallingYRamp[idx + 1] = fallH;
          fallingYRamp[idx + 2] = 255;
          fallingYRamp[idx + 3] = 255;
        }
      }

      const risingNormals = buildSobelNormalMapData(risingYRamp, size, 1.8);
      const fallingNormals = buildSobelNormalMapData(fallingYRamp, size, 1.8);
      const midIdx = (4 * size + 4) * 4;

      // Rising toward +py (downward on canvas) = upward-facing ledge in WebGL flipY=true -> ny > 128
      expect(risingNormals[midIdx]).toBe(128);
      expect(risingNormals[midIdx + 1]).toBeGreaterThan(128);
      expect(risingNormals[midIdx + 2]).toBeGreaterThan(128);
      expect(risingNormals[midIdx + 3]).toBe(255);

      // Falling toward +py = downward-facing overhang lip -> ny < 128
      expect(fallingNormals[midIdx]).toBe(128);
      expect(fallingNormals[midIdx + 1]).toBeLessThan(128);
      expect(fallingNormals[midIdx + 2]).toBeGreaterThan(128);
      expect(fallingNormals[midIdx + 3]).toBe(255);
    });

    it("builds smooth isotropic organic ground micro-height data with zero sharp masonry seam spikes", () => {
      const size = 64;
      const groundA = buildOrganicGroundHeightData(size, 1.3);
      const groundB = buildOrganicGroundHeightData(size, 1.3);
      const groundC = buildOrganicGroundHeightData(size, 7.4);

      expect(groundA).toBeInstanceOf(Uint8Array);
      expect(groundA.length).toBe(size * size);
      expect(groundA).toEqual(groundB);
      expect(groundA).not.toEqual(groundC);

      let minH = 255;
      let maxH = 0;
      let sumDx = 0;
      let sumDy = 0;
      let maxJump = 0;
      for (let y = 0; y < size; y++) {
        const ny = (y + 1) % size;
        for (let x = 0; x < size; x++) {
          const nx = (x + 1) % size;
          const h = groundA[y * size + x] ?? 0;
          const hx = groundA[y * size + nx] ?? 0;
          const hy = groundA[ny * size + x] ?? 0;
          if (h < minH) minH = h;
          if (h > maxH) maxH = h;
          const dx = Math.abs(hx - h);
          const dy = Math.abs(hy - h);
          sumDx += dx;
          sumDy += dy;
          if (dx > maxJump) maxJump = dx;
          if (dy > maxJump) maxJump = dy;
        }
      }

      // Rich organic range, isotropic X/Y gradients, and smooth continuous relief (zero harsh brick seams)
      expect(minH).toBeLessThan(100);
      expect(maxH).toBeGreaterThan(155);
      expect(sumDx).toBeGreaterThan(0);
      expect(sumDy).toBeGreaterThan(0);
      const isotropyRatio = Math.max(sumDx, sumDy) / Math.min(sumDx, sumDy);
      expect(isotropyRatio).toBeLessThan(1.35);
      expect(maxJump).toBeLessThan(50);
    });

    it("sets flipY=true on relief/normal DataTextures, packs organic ground relief in channel B, and masks triplanar cliff normals by cliffMask", () => {
      const world = new SdfWorld(4242, "canyon_arch");
      const renderer = new TerrainRenderer(world);

      let matRef: THREE.MeshStandardMaterial | null = null;
      renderer.group.traverse((obj) => {
        if (
          obj instanceof THREE.Mesh &&
          obj.material instanceof THREE.MeshStandardMaterial
        ) {
          matRef = obj.material;
        }
      });
      expect(matRef).not.toBeNull();
      const mat = matRef as unknown as THREE.MeshStandardMaterial;

      expect(mat.bumpMap?.flipY).toBe(true);
      expect(mat.normalMap?.flipY).toBe(true);
      expect(mat.normalScale.x).toBeCloseTo(0.58, 2);
      expect(mat.normalScale.y).toBeCloseTo(0.58, 2);

      // Verify channel B holds dedicated smooth organic ground height distinct from cliff channel R
      expect(mat.bumpMap).toBeInstanceOf(THREE.DataTexture);
      const reliefImg = (mat.bumpMap as THREE.DataTexture).image as {
        data: Uint8Array;
        width: number;
        height: number;
      };
      const w = reliefImg.width;
      const h = reliefImg.height;
      let minB = 255;
      let maxB = 0;
      let maxJumpR = 0;
      let maxJumpB = 0;
      let diffCount = 0;
      for (let y = 0; y < h; y++) {
        const ny = (y + 1) % h;
        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 4;
          const idxDown = (ny * w + x) * 4;
          const rVal = reliefImg.data[idx] ?? 0;
          const bVal = reliefImg.data[idx + 2] ?? 0;
          const rDown = reliefImg.data[idxDown] ?? 0;
          const bDown = reliefImg.data[idxDown + 2] ?? 0;
          if (bVal < minB) minB = bVal;
          if (bVal > maxB) maxB = bVal;
          if (Math.abs(rDown - rVal) > maxJumpR) maxJumpR = Math.abs(rDown - rVal);
          if (Math.abs(bDown - bVal) > maxJumpB) maxJumpB = Math.abs(bDown - bVal);
          if (Math.abs(rVal - bVal) > 10) diffCount += 1;
        }
      }
      expect(minB).toBeLessThan(100);
      expect(maxB).toBeGreaterThan(155);
      expect(diffCount).toBeGreaterThan(w * h * 0.25);
      expect(maxJumpB).toBeLessThan(50);
      expect(maxJumpR).toBeGreaterThan(maxJumpB);

      // Inspect compiled shader injections via onBeforeCompile hook
      const mockShader = {
        uniforms: {} as Record<string, THREE.IUniform>,
        vertexShader: "#include <common>\n#include <worldpos_vertex>\n",
        fragmentShader: [
          "#include <common>",
          "#include <color_fragment>",
          "#include <roughnessmap_fragment>",
          "#include <normal_fragment_maps>",
        ].join("\n"),
      };
      mat.onBeforeCompile(
        mockShader as unknown as THREE.WebGLProgramParametersWithUniforms,
        createMockWebGlRenderer(),
      );

      // Fragment shader must NOT apply global box-UV vNormalMapUv; must use cliffMask-gated triplanar normal mapping
      expect(mockShader.fragmentShader).not.toContain("vNormalMapUv");
      expect(mockShader.fragmentShader).toContain("cliffMask");
      expect(mockShader.fragmentShader).toContain("groundFlatMask");
      expect(mockShader.fragmentShader).toContain("sandMask");
      expect(mockShader.fragmentShader).toContain("vec2 wallW =");
      expect(mockShader.fragmentShader).toContain("wallSideMask");
      expect(mockShader.fragmentShader).not.toContain("wallWeightSum");
      expect(mockShader.fragmentShader).not.toContain("wallNormSum");
      expect(mockShader.fragmentShader).toContain("triGroundHeight");
      expect(mockShader.fragmentShader).toContain("triCliffHeight");
      expect(mockShader.fragmentShader).toContain("texture2D( normalMap, triUvX )");
      expect(mockShader.fragmentShader).toContain("texture2D( normalMap, triUvZ )");
      expect(mockShader.fragmentShader).toContain("macroGrassUv");
      expect(mockShader.fragmentShader).not.toContain("cliffPaintY");

      // Also ensure flipY=true persists across setTheme swaps
      renderer.setTheme("twin_pillars");
      expect(mat.bumpMap?.flipY).toBe(true);
      expect(mat.normalMap?.flipY).toBe(true);

      renderer.dispose();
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

  describe("Stylized Clouds sky-bounce lighting & luminous undersides", () => {
    it("bakes bright luminous cloud undersides (minB > 0.55) across all 4 biomes and eases sky-bounce emissive cleanly into storm", () => {
      const themes: readonly ThemeId[] = [
        "emerald_spire",
        "canyon_arch",
        "twin_pillars",
        "mountain_spine",
      ];

      for (const theme of themes) {
        const atm = getThemeAtmosphere(theme);
        const geo = new THREE.SphereGeometry(1.0, 10, 8);
        bakeCloudPuffVertexColors(geo, atm.cloudHighlight, atm.cloudShadow);

        const posAttr = geo.getAttribute("position") as THREE.BufferAttribute;
        const colAttr = geo.getAttribute("color") as THREE.BufferAttribute;
        expect(colAttr).toBeInstanceOf(THREE.BufferAttribute);

        let minB = Number.POSITIVE_INFINITY;
        let topLum = 0;
        let topCount = 0;
        let bottomLum = 0;
        let bottomCount = 0;
        for (let i = 0; i < posAttr.count; i++) {
          const y = posAttr.getY(i);
          const r = colAttr.getX(i);
          const g = colAttr.getY(i);
          const b = colAttr.getZ(i);
          if (b < minB) minB = b;
          const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          if (y > 0.7) {
            topLum += lum;
            topCount += 1;
          } else if (y < -0.7) {
            bottomLum += lum;
            bottomCount += 1;
          }
        }

        // Underside cloud shadow stays bright & airy sky-blue/lavender (zero dark storm-grey belly)
        expect(minB).toBeGreaterThan(0.55);
        expect(topCount).toBeGreaterThan(0);
        expect(bottomCount).toBeGreaterThan(0);
        expect(topLum / topCount).toBeGreaterThan(bottomLum / bottomCount);

        const cloudMat = createCloudMaterial(atm.cloudShadow);
        expect(cloudMat.emissiveIntensity).toBeGreaterThan(0.2);
        expect(cloudMat.emissive.b).toBeGreaterThan(0.5);

        // Round 1 sunlit sky vs Round 5 Final Flood storm easing
        const scratch = new THREE.Color();
        applyCloudAtmosphereToMaterial(cloudMat, atm.cloudShadow, 0, 0, scratch);
        const sunlitIntensity = cloudMat.emissiveIntensity;
        const sunlitEmissiveLum =
          cloudMat.emissive.r * 0.2126 +
          cloudMat.emissive.g * 0.7152 +
          cloudMat.emissive.b * 0.0722;

        applyCloudAtmosphereToMaterial(cloudMat, atm.cloudShadow, 1, 1, scratch);
        const stormIntensity = cloudMat.emissiveIntensity;
        const stormEmissiveLum =
          cloudMat.emissive.r * 0.2126 +
          cloudMat.emissive.g * 0.7152 +
          cloudMat.emissive.b * 0.0722;

        expect(sunlitIntensity).toBeGreaterThanOrEqual(0.24);
        expect(stormIntensity).toBeLessThan(sunlitIntensity);
        expect(stormIntensity).toBeGreaterThanOrEqual(0.08);
        expect(stormIntensity).toBeLessThanOrEqual(0.14);
        expect(stormEmissiveLum).toBeLessThan(sunlitEmissiveLum);

        geo.dispose();
        cloudMat.dispose();
      }
    });
  });
});
