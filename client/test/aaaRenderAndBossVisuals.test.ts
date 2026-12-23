import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MatchEngine,
  SdfWorld,
  sampleBridgeDeckY,
  type BossPhase,
  type BossState,
  type DestructibleBridgeState,
  type GuildId,
  type WatchtowerAnchor,
} from "@critter/shared";
import {
  AdaptiveQualityGovernor,
  getGraphicsPreset,
} from "../src/scene/graphicsConfig.js";
import {
  clearModelCache,
  getBossModelUrl,
  getPropModelUrl,
  getSharedGltfLoader,
  getSharedMeshoptDecoder,
  isBossModelRequested,
  normalizeBossGlbModel,
  normalizePropGlbModel,
  preloadAllPropModels,
  preloadAllSpeciesModels,
} from "../src/scene/modelLoader.js";
import {
  OCEAN_FRAGMENT_SHADER,
  computeFogReliefParameters,
  installSceneInspectHelpers,
  quantizeShadowTargetInLightSpace,
} from "../src/scene/worldScene.js";
import {
  TerrainRenderer,
  clearTerrainTextureCache,
  resolveTerrainTextureResolution,
} from "../src/scene/terrainRenderer.js";
import {
  FoliageCardField,
  createCrossedCardGeometry,
  getFoliageSpriteUrl,
  resolveFoliageCardBudget,
} from "../src/scene/foliageCards.js";
import {
  EnvironmentProps,
  GUILD_PENNANT_COLORS,
} from "../src/scene/environmentProps.js";
import {
  BOSS_PHASE_RUNE_COLORS,
  BossRenderer,
} from "../src/scene/bossRenderer.js";
import { PostProcessingPipeline } from "../src/scene/postProcessing.js";
import {
  REFRACTION_SHOCKWAVE_FRAGMENT_SHADER,
  VfxManager,
  VfxSystem,
} from "../src/scene/vfx.js";
import { CameraRig } from "../src/game/cameraRig.js";
import {
  ShotPlaybackController,
  type ShotPlaybackServices,
} from "../src/game/shotPlaybackController.js";

const MODELS_DIR = resolve(process.cwd(), "client", "public", "models");

function createMockWebGlRenderer(): THREE.WebGLRenderer {
  return {
    getContext: () => null,
    getDrawingBufferSize: (target: THREE.Vector2) => target.set(1280, 720),
    getPixelRatio: () => 1,
    setRenderTarget: vi.fn(),
    render: vi.fn(),
    capabilities: { isWebGL2: false },
  } as unknown as THREE.WebGLRenderer;
}

async function parseRealGlbWithThree(filePath: string): Promise<GLTF> {
  const g = globalThis as unknown as {
    self?: unknown;
    createImageBitmap?: (blob: Blob) => Promise<{ width: number; height: number; close: () => void }>;
  };
  const prevSelf = g.self;
  const prevCreateImageBitmap = g.createImageBitmap;
  g.self = globalThis;
  g.createImageBitmap = async (blob: Blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const isPng =
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    const isWebp =
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50;
    if (!isPng && !isWebp) {
      throw new Error(`Expected PNG or WebP texture in ${filePath}`);
    }
    return { width: 128, height: 128, close: () => undefined };
  };

  try {
    await MeshoptDecoder.ready;
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const raw = readFileSync(filePath);
    const arrayBuffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    return await new Promise<GLTF>((resolveGltf, rejectGltf) => {
      loader.parse(arrayBuffer, "", resolveGltf, rejectGltf);
    });
  } finally {
    if (prevSelf === undefined) {
      delete g.self;
    } else {
      g.self = prevSelf;
    }
    if (prevCreateImageBitmap === undefined) {
      delete g.createImageBitmap;
    } else {
      g.createImageBitmap = prevCreateImageBitmap;
    }
  }
}

describe("Wave 2 AAA Rendering, Foliage Cards, Destructible Bridges, Boss & Hit-Stop", () => {
  afterEach(() => {
    clearModelCache();
    clearTerrainTextureCache();
    vi.unstubAllGlobals();
  });

  describe("1. Shared MeshoptDecoder + Lazy Boss/Prop Streaming", () => {
    it("wires MeshoptDecoder, fortress/bridge props & boss URLs, and never eagerly downloads boss during preload", () => {
      expect(getPropModelUrl("fortress_watchtower")).toBe(
        "/models/props/fortress_watchtower.glb",
      );
      expect(getPropModelUrl("rope_bridge_post")).toBe(
        "/models/props/rope_bridge_post.glb",
      );
      expect(getBossModelUrl()).toBe("/models/ironback_boss.glb");

      const headlessLoader = getSharedGltfLoader();
      expect(headlessLoader).toBeInstanceOf(GLTFLoader);
      expect(headlessLoader.meshoptDecoder).toBe(getSharedMeshoptDecoder());

      // Cold-boot species & prop preloads must NOT eagerly stream ironback_boss.glb
      clearModelCache();
      vi.stubGlobal("window", {});
      vi.stubGlobal("fetch", vi.fn());
      const browserLoader = getSharedGltfLoader();
      expect(browserLoader.meshoptDecoder).toBe(MeshoptDecoder);

      expect(isBossModelRequested()).toBe(false);
      preloadAllSpeciesModels();
      preloadAllPropModels();
      expect(isBossModelRequested()).toBe(false);
    });

    it("parses and normalizes real ironback_boss.glb, fortress_watchtower.glb, and rope_bridge_post.glb cleanly", async () => {
      const bossGltf = await parseRealGlbWithThree(
        resolve(MODELS_DIR, "ironback_boss.glb"),
      );
      const bossNorm = normalizeBossGlbModel(bossGltf.scene, bossGltf.animations);
      const bossBox = new THREE.Box3().setFromObject(bossNorm);
      expect(Math.abs(bossBox.min.y)).toBeLessThan(0.05);
      expect(bossBox.max.y).toBeGreaterThan(2.5);
      const clipNames = (
        (bossNorm.userData.animations as THREE.AnimationClip[]) ?? []
      ).map((c) => c.name);
      expect(clipNames).toEqual(
        expect.arrayContaining(["Idle", "Walk", "Run", "PoseStress"]),
      );

      for (const kind of ["fortress_watchtower", "rope_bridge_post"] as const) {
        const propGltf = await parseRealGlbWithThree(
          resolve(MODELS_DIR, "props", `${kind}.glb`),
        );
        const propNorm = normalizePropGlbModel(propGltf.scene, kind);
        const propBox = new THREE.Box3().setFromObject(propNorm);
        expect(Math.abs(propBox.min.y)).toBeLessThan(0.05);
        expect(propBox.max.y).toBeGreaterThan(2.0);
      }
    });
  });

  describe("2. AdaptiveQualityGovernor Rolling 90-Frame DPR Scaling", () => {
    it("steps 3D DPR down smoothly under load with hysteresis, recovers under headroom, and clamps to [0.65, 1.0]", () => {
      const gov = new AdaptiveQualityGovernor({
        isMobile: false,
        windowSize: 90,
        cooldownFrames: 30,
      });
      const highPreset = getGraphicsPreset("high");
      expect(gov.getScaleFactor()).toBe(1.0);
      expect(gov.getEffectivePixelRatio(2, highPreset)).toBe(2.0);

      // Ignore invalid or tab-backgrounded outlier frames
      gov.recordFrame(Number.NaN);
      gov.recordFrame(-5);
      gov.recordFrame(2500);
      expect(gov.getMetrics().sampleCount).toBe(0);

      // Feed 260 slow frames (26ms > 16.6ms desktop target) -> steps down smoothly to minScale 0.65
      for (let i = 0; i < 260; i++) {
        gov.recordFrame(26.0);
      }
      const downMetrics = gov.getMetrics();
      expect(downMetrics.dprScale).toBeGreaterThanOrEqual(0.65);
      expect(downMetrics.dprScale).toBeLessThan(0.8);
      expect(downMetrics.stepDownCount).toBeGreaterThanOrEqual(3);
      expect(gov.getEffectivePixelRatio(2, highPreset)).toBeCloseTo(
        2.0 * downMetrics.dprScale,
        3,
      );

      // Feed 400 fast frames (10ms < 16.6ms * 0.84) -> recovers back up cleanly
      for (let i = 0; i < 400; i++) {
        gov.recordFrame(10.0);
      }
      const recovered = gov.getMetrics();
      expect(recovered.dprScale).toBeGreaterThan(downMetrics.dprScale);
      expect(recovered.dprScale).toBeLessThanOrEqual(1.0);
      expect(recovered.stepUpCount).toBeGreaterThanOrEqual(1);

      // Mobile governor uses 33ms target so 25ms frames do NOT trigger unnecessary step-downs
      const mobileGov = new AdaptiveQualityGovernor({ isMobile: true });
      for (let i = 0; i < 120; i++) {
        mobileGov.recordFrame(25.0);
      }
      expect(mobileGov.getScaleFactor()).toBe(1.0);
    });
  });

  describe("3. WorldScene Texel-Snapped Sun Shadows, Beer-Lambert/Voronoi Ocean & Fog Relief", () => {
    it("quantizes directional shadow target in light-space texel units with zero sub-texel shimmer", () => {
      const sunDir = new THREE.Vector3(1.25, 1.65, 0.95).normalize();
      const shadowHalf = 46;
      const mapSize = 2048;
      const texelSize = (shadowHalf * 2) / mapSize; // ~0.0449m

      // Tiny sub-texel camera jitter (< 1/4 texel) snaps to the exact same light-space texel
      const base = quantizeShadowTargetInLightSpace(
        { x: 30.0, y: 8.0, z: 30.0 },
        sunDir,
        shadowHalf,
        mapSize,
      );
      const jittered = quantizeShadowTargetInLightSpace(
        { x: 30.0 + texelSize * 0.15, y: 8.0, z: 30.0 + texelSize * 0.12 },
        sunDir,
        shadowHalf,
        mapSize,
      );
      expect(jittered.distanceTo(base)).toBeLessThan(0.02);

      // Verify projection of snapped target onto light-space Right/Up axes is an integer multiple of texelSize
      const right = new THREE.Vector3()
        .crossVectors(new THREE.Vector3(0, 1, 0), sunDir)
        .normalize();
      const up = new THREE.Vector3().crossVectors(sunDir, right).normalize();
      const panned = quantizeShadowTargetInLightSpace(
        { x: 42.37, y: 10.2, z: 26.81 },
        sunDir,
        shadowHalf,
        mapSize,
      );
      const rxTexels = panned.dot(right) / texelSize;
      const ryTexels = panned.dot(up) / texelSize;
      expect(Math.abs(rxTexels - Math.round(rxTexels))).toBeLessThan(1e-4);
      expect(Math.abs(ryTexels - Math.round(ryTexels))).toBeLessThan(1e-4);
    });

    it("includes Beer-Lambert absorption, Voronoi shallow caustics, and double-band lapping foam in OCEAN_FRAGMENT_SHADER", () => {
      expect(OCEAN_FRAGMENT_SHADER).toContain("beerLambertTransmittance");
      expect(OCEAN_FRAGMENT_SHADER).toContain("oceanVoronoiCaustics");
      expect(OCEAN_FRAGMENT_SHADER).toContain("innerFoamBand");
      expect(OCEAN_FRAGMENT_SHADER).toContain("outerFoamBand");
    });

    it("halves fog density & lifts hemisphere fill in computeFogReliefParameters and installs/removes scene inspect helpers", () => {
      const off = computeFogReliefParameters(0.0038, 0.36, 0.22, false);
      const on = computeFogReliefParameters(0.0038, 0.36, 0.22, true);
      expect(on.fogDensity).toBeCloseTo(off.fogDensity * 0.5, 6);
      expect(on.hemiIntensity).toBeGreaterThan(off.hemiIntensity * 1.3);
      expect(on.fillIntensity).toBeGreaterThan(off.fillIntensity * 1.2);
      expect(on.environmentIntensity).toBeGreaterThan(off.environmentIntensity);
      expect(on.groundWarmBlend).toBeGreaterThan(0.2);

      const host: Record<string, unknown> = {};
      const cleanup = installSceneInspectHelpers(
        {
          getSceneStats: () => ({
            drawCalls: 42,
            triangles: 18500,
            geometries: 18,
            textures: 12,
            effectivePixelRatio: 1.5,
            activeQuality: "high",
            fogReliefEnabled: true,
            shadowMapSize: 2048,
          }),
          getGraphicsQuality: () => "high",
          getSunDirection: () => new THREE.Vector3(0.5, 0.7, 0.5).normalize(),
          isFogReliefEnabled: () => true,
          isDioramaBlurEnabled: () => false,
        },
        host,
      );
      expect(host.__critterSceneInspect).toBeDefined();
      const handle = host.__critterSceneInspect as {
        getSceneStats: () => { drawCalls: number; fogReliefEnabled: boolean };
        isDioramaBlurEnabled: () => boolean;
      };
      expect(handle.getSceneStats().drawCalls).toBe(42);
      expect(handle.getSceneStats().fogReliefEnabled).toBe(true);
      expect(handle.isDioramaBlurEnabled()).toBe(false);
      cleanup();
      expect(host.__critterSceneInspect).toBeUndefined();
    });
  });

  describe("4. 2K Terrain Resolution Tiers, 4x4 Bayer Camera-Obstruction Dithering & CameraRig.getFocusPosition", () => {
    it("resolves 2048/1024/512/256/64 terrain canvas tiers and wires Bayer 4x4 screen-door occlusion uniforms", () => {
      expect(resolveTerrainTextureResolution("ultra", false, true)).toBe(2048);
      expect(resolveTerrainTextureResolution("high", false, true)).toBe(2048);
      expect(resolveTerrainTextureResolution("medium", false, true)).toBe(1024);
      expect(resolveTerrainTextureResolution("low", false, true)).toBe(512);
      expect(resolveTerrainTextureResolution("ultra", true, true)).toBe(256);
      expect(resolveTerrainTextureResolution("ultra", false, false)).toBe(64);

      const world = new SdfWorld(4242, "emerald_spire");
      const renderer = new TerrainRenderer(world, { quality: "high" });
      expect(renderer.getTextureResolution()).toBe(64); // Headless Node fallback

      let terrainMat: THREE.MeshStandardMaterial | null = null;
      renderer.group.traverse((obj) => {
        if (
          obj instanceof THREE.Mesh &&
          obj.material instanceof THREE.MeshStandardMaterial
        ) {
          terrainMat = obj.material;
        }
      });
      expect(terrainMat).not.toBeNull();
      const mat = terrainMat as unknown as THREE.MeshStandardMaterial;
      expect(mat.customProgramCacheKey()).toBe("critter_terrain_triplanar_v1");

      const mockShader = {
        uniforms: {} as Record<string, THREE.IUniform>,
        vertexShader: "#include <common>\n#include <worldpos_vertex>\n",
        fragmentShader: [
          "#include <common>",
          "#include <color_fragment>",
          "#include <roughnessmap_fragment>",
          "#include <emissivemap_fragment>",
          "#include <normal_fragment_maps>",
        ].join("\n"),
      };
      mat.onBeforeCompile(
        mockShader as unknown as THREE.WebGLProgramParametersWithUniforms,
        createMockWebGlRenderer(),
      );

      expect(mockShader.uniforms.uCamPos).toBeDefined();
      expect(mockShader.uniforms.uFocusPos).toBeDefined();
      expect(mockShader.uniforms.uOccludeEnabled).toBeDefined();
      expect(mockShader.fragmentShader).toContain("bayer4x4");
      expect(mockShader.fragmentShader).toContain("discard;");

      renderer.updateCameraOcclusion(
        { x: 12, y: 18, z: 4 },
        { x: 24, y: 10, z: 24 },
        true,
      );
      const occ = renderer.getCameraOcclusionState();
      expect(occ.enabled).toBe(true);
      expect(occ.camPos).toEqual({ x: 12, y: 18, z: 4 });
      expect(occ.focusPos).toEqual({ x: 24, y: 10, z: 24 });

      // Invalid coords disable occlusion safely
      renderer.updateCameraOcclusion(
        { x: Number.NaN, y: 18, z: 4 },
        { x: 24, y: 10, z: 24 },
        true,
      );
      expect(renderer.getCameraOcclusionState().enabled).toBe(false);

      // CameraRig.getFocusPosition() returns finite world focus coordinates
      const rig = new CameraRig(16 / 9);
      rig.update({
        dtSec: 0.05,
        world,
        targetPos: { x: 30, y: 10, z: 28 },
        yaw: 0,
        pitch: 0.2,
        phase: "AIM",
        shotPos: null,
        localAlive: true,
        waterLevel: 1.5,
      });
      const focus = rig.getFocusPosition();
      expect(Number.isFinite(focus.x)).toBe(true);
      expect(Number.isFinite(focus.y)).toBe(true);
      expect(Number.isFinite(focus.z)).toBe(true);
      expect(focus.x).toBeGreaterThan(0);

      renderer.dispose();
    });
  });

  describe("5. 1-Draw-Call Wind-Swayed FoliageCardField & Crater Clearing", () => {
    it("scales density by preset, bends normals upward, injects wind/SSS shaders, and clears cards inside blast craters", () => {
      expect(resolveFoliageCardBudget("low")).toBe(96);
      expect(resolveFoliageCardBudget("medium")).toBe(180);
      expect(resolveFoliageCardBudget("high")).toBe(380);
      expect(resolveFoliageCardBudget("ultra")).toBe(560);
      expect(resolveFoliageCardBudget("ultra", { isSoftwareGl: true })).toBe(0);
      expect(resolveFoliageCardBudget("high", { isHeadless: true })).toBe(0);
      expect(getFoliageSpriteUrl("grass_tuft")).toBe("/sprites/grass_tuft.webp");
      expect(getFoliageSpriteUrl("pine_shrub")).toBe("/sprites/pine_shrub.webp");

      // Crossed card geometry bends normals upward (no dark X-seams)
      const starGeo = createCrossedCardGeometry("star3", 0.8, 0.6);
      const nAttr = starGeo.getAttribute("normal") as THREE.BufferAttribute;
      for (let i = 0; i < nAttr.count; i++) {
        expect(nAttr.getY(i)).toBeGreaterThan(0.9);
      }
      starGeo.dispose();

      const world = new SdfWorld(4242, "emerald_spire");
      const lowField = new FoliageCardField(world, { quality: "low" });
      expect(lowField.getCardCounts().active).toBeGreaterThan(0);
      expect(lowField.getCardCounts().active).toBeLessThanOrEqual(96);
      expect(lowField.getCardCounts().drawCalls).toBeGreaterThanOrEqual(1);
      expect(lowField.getCardCounts().drawCalls).toBeLessThanOrEqual(4);
      lowField.dispose();

      const field = new FoliageCardField(world, { quality: "high" });
      const counts = field.getCardCounts();
      expect(counts.active).toBeGreaterThan(40);
      expect(counts.active).toBeLessThanOrEqual(380);
      expect(counts.drawCalls).toBeGreaterThanOrEqual(1);
      expect(counts.drawCalls).toBeLessThanOrEqual(4);

      // Verify alphaTest, zero BoxGeometry, and wind sway + sun SSS shader injection
      let verifiedShader = false;
      field.group.traverse((obj) => {
        if (obj instanceof THREE.InstancedMesh) {
          expect(obj.geometry.type).not.toBe("BoxGeometry");
          expect(obj.castShadow).toBe(false);
          expect(obj.receiveShadow).toBe(true);
          const mat = obj.material as THREE.MeshStandardMaterial;
          expect(mat.alphaTest).toBeGreaterThan(0.3);
          const mockShader = {
            uniforms: {} as Record<string, THREE.IUniform>,
            vertexShader: "#include <common>\n#include <begin_vertex>\n",
            fragmentShader: "#include <common>\n#include <opaque_fragment>\n",
          };
          mat.onBeforeCompile(
            mockShader as unknown as THREE.WebGLProgramParametersWithUniforms,
            createMockWebGlRenderer(),
          );
          expect(mockShader.vertexShader).toContain("uv.y * uv.y");
          expect(mockShader.fragmentShader).toContain("uFoliageSunDir");
          verifiedShader = true;
        }
      });
      expect(verifiedShader).toBe(true);

      field.updateWind({ x: 4.5, y: 0, z: -2.0 }, 1.25);
      field.setSunDirection(new THREE.Vector3(0.6, 0.8, 0.4));

      // Clear foliage inside a blast crater centered directly on an active card
      const activePositions = field.getActiveCardPositions();
      const targetCard = activePositions[0];
      expect(targetCard).toBeDefined();
      if (targetCard) {
        const beforeActive = field.getCardCounts().active;
        const cleared = field.clearInCrater(targetCard, 3.2);
        expect(cleared).toBeGreaterThanOrEqual(1);
        expect(field.getCardCounts().active).toBe(beforeActive - cleared);
        // Clearing same spot again clears 0
        expect(field.clearInCrater(targetCard, 3.2)).toBe(0);
      }

      field.dispose();
      expect(field.getCardCounts().active).toBe(0);
    });
  });

  describe("6. Destructible Rope Bridges & Multi-Tier Guild Watchtowers", () => {
    it("renders catenary bridges & guild watchtowers with zero BoxGeometry and animates bridge collapse cleanly", () => {
      const world = new SdfWorld(4242, "twin_pillars");
      const props = new EnvironmentProps(world, 1.5, []);

      const bridge: DestructibleBridgeState = {
        id: "bridge-main",
        start: { x: 18, y: 9.5, z: 24 },
        end: { x: 34, y: 9.5, z: 24 },
        width: 2.2,
        hp: 60,
        maxHp: 60,
        intact: true,
        seed: 777,
      };
      const guilds: readonly GuildId[] = [
        "burrow_engineers",
        "ridge_raiders",
        "canopy_flyers",
        "ironback_citadel",
      ];
      const watchtowers: WatchtowerAnchor[] = guilds.map((guild, idx) => ({
        id: `wt-${guild}`,
        position: { x: 14 + idx * 9, y: 10, z: 16 },
        yaw: idx * 0.7,
        guild,
      }));

      expect(props.syncBridges([bridge], 0.5)).toEqual([]);
      props.syncWatchtowers(watchtowers, 0.5);

      expect(props.getBridgeCounts()).toEqual({
        total: 1,
        intact: 1,
        collapsing: 0,
      });
      expect(props.getWatchtowerCount()).toBe(4);

      // Verify planks follow sampleBridgeDeckY and strictly zero BoxGeometry across entire EnvironmentProps tree
      const midPlank = props.group.getObjectByName("bridge_plank_14") ?? props.group.getObjectByName("bridge_plank_6");
      expect(midPlank).toBeInstanceOf(THREE.Mesh);
      if (midPlank instanceof THREE.Mesh) {
        expect(Math.abs(midPlank.position.y - sampleBridgeDeckY(bridge, 0.5))).toBeLessThan(0.5);
      }

      for (const guild of guilds) {
        const pennant = props.group.getObjectByName(`guild_pennant_${guild}_0`);
        expect(pennant).toBeInstanceOf(THREE.Mesh);
        if (
          pennant instanceof THREE.Mesh &&
          pennant.material instanceof THREE.MeshStandardMaterial
        ) {
          expect(pennant.material.color.getHex()).toBe(GUILD_PENNANT_COLORS[guild]);
        }
      }

      props.group.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          expect(obj.geometry.type).not.toBe("BoxGeometry");
        }
      });

      // Collapse the bridge -> snaps intact ropes, shows snapped drooping ropes, launches tumbling planks
      const collapsedBridge: DestructibleBridgeState = {
        ...bridge,
        hp: 0,
        intact: false,
        collapsedAtTurn: 3,
      };
      const newlyCollapsed = props.syncBridges([collapsedBridge], 1.0);
      expect(newlyCollapsed.length).toBe(1);
      expect(props.getBridgeCounts()).toEqual({
        total: 1,
        intact: 0,
        collapsing: 1,
      });

      const bridgeObj = props.group.getObjectByName("bridge_bridge-main");
      expect(bridgeObj?.getObjectByName("bridge_intact_ropes")?.visible).toBe(false);
      expect(bridgeObj?.getObjectByName("bridge_snapped_ropes")?.visible).toBe(true);
      expect(bridgeObj?.getObjectByName("bridge_collapse_debris")?.visible).toBe(true);

      // Advance collapse animation 3.0s -> planks tumble down & collapse finishes cleanly
      const startY = midPlank ? midPlank.position.y : 0;
      for (let i = 0; i < 60; i++) {
        props.updateBridges(0.05, 1.0 + i * 0.05);
      }
      if (midPlank) {
        expect(midPlank.position.y).toBeLessThan(startY - 5.0);
      }
      expect(props.getBridgeCounts().collapsing).toBe(0);

      props.dispose();
      expect(props.getBridgeCounts().total).toBe(0);
      expect(props.getWatchtowerCount()).toBe(0);
    });
  });

  describe("7. BossRenderer Ironback Dreadnought Rig, Phase Glow & Colorblind-Safe Telegraphs", () => {
    it("lazy-streams only on BossState, aims turrets independently, plays all 4 clips, drives phase glow & vulnerable shimmer, and renders shape-coded telegraphs", async () => {
      const renderer = new BossRenderer();
      // Cold construction must NOT request ironback_boss.glb
      expect(isBossModelRequested()).toBe(false);
      expect(renderer.getVisualState().visible).toBe(false);

      // Attach real parsed ironback_boss.glb -> BossRenderer mounts articulated turrets & rune_seams overlays cleanly
      const gltf = await parseRealGlbWithThree(
        resolve(MODELS_DIR, "ironback_boss.glb"),
      );
      const bossClone = normalizeBossGlbModel(gltf.scene, gltf.animations);
      renderer.attachBossGlb(bossClone);
      expect(renderer.getVisualState().usingGlb).toBe(true);
      expect(renderer.group.getObjectByName("turret_left")).toBeDefined();
      expect(renderer.group.getObjectByName("turret_right")).toBeDefined();
      expect(renderer.group.getObjectByName("rune_seams")).toBeDefined();

      renderer.triggerHitFlash(1.2);
      expect(renderer.getHitFlashRemainingSec()).toBeGreaterThan(0.1);

      const boss: BossState = {
        id: "boss-ironback-1",
        name: "Ironback Dreadnought",
        position: { x: 30, y: 10, z: 30 },
        yaw: 0,
        radius: 2.2,
        hp: 360,
        maxHp: 360,
        phase: 1,
        alive: true,
        leftTurretHp: 90,
        leftTurretMaxHp: 90,
        rightTurretHp: 90,
        rightTurretMaxHp: 90,
        vulnerable: false,
        staggeredTurns: 0,
        telegraphs: [
          {
            id: "tele-mortar",
            kind: "mortar_barrage",
            position: { x: 42, y: 10, z: 36 },
            radius: 3.4,
            turnsRemaining: 1,
          },
          {
            id: "tele-slam",
            kind: "seismic_slam",
            position: { x: 22, y: 10, z: 35 },
            radius: 4.2,
            turnsRemaining: 1,
          },
        ],
      };

      // Sync Phase 1 with active telegraphs -> tracks turrets independently + switches to Slam
      for (let i = 0; i < 12; i++) {
        renderer.sync(boss, 0.05, i * 0.05);
      }
      const stateP1 = renderer.getVisualState();
      expect(stateP1.visible).toBe(true);
      expect(stateP1.activeAnimation).toBe("Slam");
      expect(stateP1.phase).toBe(1);
      expect(stateP1.runeColorHex).toBe(BOSS_PHASE_RUNE_COLORS[1]);
      expect(stateP1.activeTelegraphCount).toBe(2);
      expect(stateP1.leftTurretYaw).toBeGreaterThan(0.2);
      expect(stateP1.rightTurretYaw).toBeLessThan(-0.2);

      // Verify distinct geometric notches per telegraph kind + cross-hatch comfort toggle
      const mortarTele = renderer.group.getObjectByName("boss_telegraph_tele-mortar");
      const slamTele = renderer.group.getObjectByName("boss_telegraph_tele-slam");
      expect(
        mortarTele?.getObjectByName("telegraph_geometric_notches")?.children.length,
      ).toBe(4);
      expect(
        slamTele?.getObjectByName("telegraph_geometric_notches")?.children.length,
      ).toBe(8);
      expect(
        mortarTele?.getObjectByName("telegraph_crosshatch_disc")?.visible,
      ).toBe(false);
      renderer.setShapeCodedMarkers(true);
      expect(
        mortarTele?.getObjectByName("telegraph_crosshatch_disc")?.visible,
      ).toBe(true);

      // Phase 2 & 3 rune glow + turret destruction triggers Stagger + vulnerable golden shimmer
      for (const phase of [2, 3] as readonly BossPhase[]) {
        const nextBoss: BossState = {
          ...boss,
          phase,
          leftTurretHp: 0,
          rightTurretHp: phase === 3 ? 0 : boss.rightTurretHp,
          vulnerable: phase === 3,
          staggeredTurns: phase === 3 ? 1 : 0,
        };
        renderer.sync(nextBoss, 0.05, 1.5 + phase * 0.2);
        const snap = renderer.getVisualState();
        expect(snap.runeColorHex).toBe(BOSS_PHASE_RUNE_COLORS[phase]);
        expect(snap.leftTurretBroken).toBe(true);
        if (phase === 3) {
          expect(snap.rightTurretBroken).toBe(true);
          expect(snap.vulnerableShimmerActive).toBe(true);
          expect(snap.activeAnimation).toBe("Stagger");
        }
      }

      // Explicitly verify Barrage & Idle transitions work cleanly
      renderer.triggerAction("Barrage", 0.5);
      expect(renderer.getActiveAnimation()).toBe("Barrage");
      renderer.triggerAction("Idle", 0);
      expect(renderer.getActiveAnimation()).toBe("Idle");

      // Null boss hides boss & clears telegraphs cleanly
      renderer.sync(null, 0.05, 3.0);
      expect(renderer.getVisualState().visible).toBe(false);
      expect(renderer.getVisualState().activeTelegraphCount).toBe(0);

      renderer.dispose();
    });
  });

  describe("8. Hit-Stop Freeze Frames, Radial Refraction Shockwaves, Velocity Sparks & Comfort Blur Toggle", () => {
    it("enforces deterministic 45-90ms hit-stop on VfxSystem/VfxManager & ShotPlaybackController, spawns pooled refraction rings & velocity sparks, and toggles diorama blur", () => {
      expect(VfxManager).toBe(VfxSystem);
      expect(REFRACTION_SHOCKWAVE_FRAGMENT_SHADER).toContain("uProgress");
      expect(REFRACTION_SHOCKWAVE_FRAGMENT_SHADER).toContain("chromaticOuter");

      const vfx = new VfxSystem();
      const poolGroup = vfx.group.getObjectByName("vfx_particle_pools");
      const initialPoolChildren = poolGroup?.children.length ?? 0;

      // Spawn explosion -> spawns pooled radial refraction ring + velocity sparks
      vfx.spawnExplosion({ x: 20, y: 8, z: 20 }, 2.6, false);
      vfx.spawnVelocitySparkBurst({ x: 20, y: 8, z: 20 }, 16);
      expect(vfx.getActiveRefractionShockwaveCount()).toBeGreaterThanOrEqual(1);
      expect(vfx.getActiveSparkCount()).toBeGreaterThanOrEqual(10);
      expect(poolGroup?.children.length).toBe(initialPoolChildren);

      // Hit-stop clamps low/high positive values into [45, 90] ms and freezes VFX progression
      vfx.triggerHitStop(20);
      expect(vfx.getHitStopRemainingMs()).toBe(45);
      vfx.triggerHitStop(250);
      expect(vfx.getHitStopRemainingMs()).toBe(90);
      expect(vfx.isHitStopActive()).toBe(true);

      const ringBefore = vfx.getActiveRefractionShockwaveCount();
      // 45ms step consumes half of 90ms freeze without advancing effects
      vfx.update(0.045, 0.045);
      expect(vfx.isHitStopActive()).toBe(true);
      expect(vfx.getActiveRefractionShockwaveCount()).toBe(ringBefore);

      // Another 50ms finishes freeze; subsequent updates drain all rings & sparks cleanly
      vfx.update(0.05, 0.095);
      expect(vfx.isHitStopActive()).toBe(false);
      for (let i = 0; i < 40; i++) {
        vfx.update(0.05, 0.1 + i * 0.05);
      }
      expect(vfx.getActiveRefractionShockwaveCount()).toBe(0);
      expect(vfx.getActiveSparkCount()).toBe(0);
      vfx.dispose();

      // ShotPlaybackController standalone triggerHitStop clamps [45, 90] ms & drains cleanly
      const engine = new MatchEngine({
        seed: 1337,
        theme: "emerald_spire",
        players: [
          { id: "p1", name: "Tester", color: "#f97316", species: "mole" },
          { id: "p2", name: "Rival", color: "#38bdf8", species: "badger", isBot: true },
        ],
      });
      const world = engine.world;
      const state = engine.getSnapshot();
      const controller = new ShotPlaybackController({
        getWorld: () => world,
        getLocalPlayerId: () => "p1",
        getAimPower: () => 0.8,
        getGadgetColor: () => 0xffaa00,
        vfx: new VfxSystem({ isSoftwareGl: true }),
        audio: {} as ShotPlaybackServices["audio"],
        announcer: {} as ShotPlaybackServices["announcer"],
        cameraRig: new CameraRig(16 / 9),
        hud: {} as ShotPlaybackServices["hud"],
        chipcam: {} as ShotPlaybackServices["chipcam"],
        rigSync: {} as ShotPlaybackServices["rigSync"],
        spawnWorldPopup: vi.fn(),
        flushPendingCarves: vi.fn(),
        applyBoreSlices: vi.fn(),
        flushDirtyShoreline: vi.fn(),
        syncLocalPosAfterHit: vi.fn(),
        dispatchDeferredEvent: vi.fn(),
      });
      controller.triggerHitStop(10);
      expect(controller.getHitStopRemainingMs()).toBe(45);
      controller.triggerHitStop(140);
      expect(controller.getHitStopRemainingMs()).toBe(90);
      expect(controller.isHitStopActive()).toBe(true);
      expect(controller.getHitStopScale()).toBe(0);
      controller.advance(0.05, 0.05, state);
      expect(controller.isHitStopActive()).toBe(true);
      controller.advance(0.05, 0.05, state);
      expect(controller.isHitStopActive()).toBe(false);
      expect(controller.getHitStopScale()).toBe(1);

      // Comfort blur toggle immediately zeroes diorama blur on Ultra quality
      const pipeline = new PostProcessingPipeline(
        createMockWebGlRenderer(),
        new THREE.Scene(),
        getGraphicsPreset("ultra"),
        1280,
        720,
        2,
        false,
      );
      pipeline.setAtmosphereGrade({ dioramaFocus: 1.0 });
      expect(pipeline.isDioramaBlurEnabled()).toBe(true);
      expect(pipeline.getEffectiveDioramaBlur()).toBeGreaterThan(0);

      pipeline.setDioramaBlurEnabled(false);
      expect(pipeline.isDioramaBlurEnabled()).toBe(false);
      expect(pipeline.getEffectiveDioramaBlur()).toBe(0);

      pipeline.setDioramaBlurEnabled(true);
      expect(pipeline.getEffectiveDioramaBlur()).toBeGreaterThan(0);
      pipeline.dispose();
    });
  });
});
