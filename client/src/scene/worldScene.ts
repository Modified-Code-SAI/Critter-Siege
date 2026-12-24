import * as THREE from "three";
import {
  clamp01,
  clamp,
  SDF_DIMS,
  type LightingMoodId,
  type SdfWorld,
  type ThemeId,
  type Vec3,
  type WeatherModeId,
} from "@critter/shared";
import { disposeObjectTree } from "./vfxShared.js";
import {
  getGraphicsPreset,
  resolveDefaultGraphicsQuality,
  type GraphicsQuality,
} from "./graphicsConfig.js";
import {
  createVolumetricSunShaftMaterial,
  getLightingMoodProfile,
} from "./atmosphereMoods.js";
import { WeatherAndWildlifeSystem } from "./weatherAndWildlife.js";
import {
  BackgroundGagsSystem,
  type BackgroundGagKind,
} from "./backgroundGags.js";
import { PostProcessingPipeline } from "./postProcessing.js";

const DEFAULT_WORLD_SPAN_X = SDF_DIMS.nx * SDF_DIMS.voxelSize;
const DEFAULT_WORLD_SPAN_Y = SDF_DIMS.ny * SDF_DIMS.voxelSize;
const DEFAULT_WORLD_SPAN_Z = SDF_DIMS.nz * SDF_DIMS.voxelSize;
const DEFAULT_WORLD_HALF = Math.max(DEFAULT_WORLD_SPAN_X, DEFAULT_WORLD_SPAN_Z) * 0.5;
const DEFAULT_ISLAND_CENTER = new THREE.Vector3(
  DEFAULT_WORLD_SPAN_X * 0.5,
  8.0,
  DEFAULT_WORLD_SPAN_Z * 0.5,
);
const DEFAULT_WATER_LEVEL = 2.0;
const FOG_COLOR_HEX = 0xdbeeff;
const DUEL_FOG_DENSITY = 0.0038;
const GRAND_FOG_DENSITY = 0.0022;
const BASE_OCEAN_SPAN = 420;
const BASE_CLOUD_RADIUS = DEFAULT_WORLD_SPAN_X * 1.12;
const BASE_SKY_RADIUS = Math.max(260, DEFAULT_WORLD_HALF * 9.5);
const SHADOW_MAP_SIZE = 2048;
const GRAND_FOCUS_SHADOW_HALF = 46.0;
const SHORELINE_TEX_RES = 256;


interface AtmosphereKeyframe {
  readonly zenith: THREE.Color;
  readonly midSky: THREE.Color;
  readonly horizon: THREE.Color;
  readonly oceanBounce: THREE.Color;
  readonly sunColor: THREE.Color;
  readonly sunIntensity: number;
  readonly hemiSky: THREE.Color;
  readonly hemiGround: THREE.Color;
  readonly hemiIntensity: number;
  readonly fillColor: THREE.Color;
  readonly fillIntensity: number;
  readonly fogColor: THREE.Color;
}

const ATMOSPHERE_MORNING: AtmosphereKeyframe = {
  zenith: new THREE.Color(0x1e76cf),
  midSky: new THREE.Color(0x74c8f8),
  horizon: new THREE.Color(0xffe8c2),
  oceanBounce: new THREE.Color(0x1b92b5),
  sunColor: new THREE.Color(0xffebd0),
  sunIntensity: 2.2,
  hemiSky: new THREE.Color(0xa8e6ff),
  hemiGround: new THREE.Color(0x7a7b4c),
  hemiIntensity: 0.98,
  fillColor: new THREE.Color(0x88d4ff),
  fillIntensity: 0.52,
  fogColor: new THREE.Color(FOG_COLOR_HEX),
};

const ATMOSPHERE_AFTERNOON: AtmosphereKeyframe = {
  zenith: new THREE.Color(0x2254a4),
  midSky: new THREE.Color(0x8ea7db),
  horizon: new THREE.Color(0xffc17a),
  oceanBounce: new THREE.Color(0x1c6f94),
  sunColor: new THREE.Color(0xffd296),
  sunIntensity: 2.35,
  hemiSky: new THREE.Color(0xffd9b0),
  hemiGround: new THREE.Color(0x76643f),
  hemiIntensity: 0.92,
  fillColor: new THREE.Color(0x9bb8e8),
  fillIntensity: 0.48,
  fogColor: new THREE.Color(0xf4d8ba),
};

const ATMOSPHERE_SUNSET_STORM: AtmosphereKeyframe = {
  zenith: new THREE.Color(0x192356),
  midSky: new THREE.Color(0x6b467a),
  horizon: new THREE.Color(0xff7a4d),
  oceanBounce: new THREE.Color(0x173e62),
  sunColor: new THREE.Color(0xff9a62),
  sunIntensity: 2.5,
  hemiSky: new THREE.Color(0xd48e98),
  hemiGround: new THREE.Color(0x554238),
  hemiIntensity: 0.86,
  fillColor: new THREE.Color(0x6c88c4),
  fillIntensity: 0.44,
  fogColor: new THREE.Color(0xc89382),
};

const OCEAN_SHALLOW_STORM = new THREE.Color(0x138896);
const OCEAN_MID_STORM = new THREE.Color(0x0a4f78);
const OCEAN_DEEP_STORM = new THREE.Color(0x071e46);
const STORM_FOG_TINT = new THREE.Color(0x4a5b74);
const CLOUD_AFTERNOON_TINT = new THREE.Color(0xffe7cb);
const CLOUD_SUNSET_TINT = new THREE.Color(0xf2a58e);
const CLOUD_STORM_TINT = new THREE.Color(0x6e7d92);
const CLOUD_SKY_BOUNCE_TINT = new THREE.Color(0xcce6ff);
const CLOUD_EMISSIVE_AFTERNOON = new THREE.Color(0xf4d2b4);
const CLOUD_EMISSIVE_SUNSET = new THREE.Color(0xc98b98);
const CLOUD_EMISSIVE_STORM = new THREE.Color(0x46556e);
const SUN_CORE_SUNSET = new THREE.Color(0xffb578);
const SUN_HALO_SUNSET = new THREE.Color(0xff7248);

/** Dynamically scaled visual parameters computed for a 60m Duel or 144m Grand world. */
export interface WorldSceneMetrics {
  worldSize: number;
  oceanSpan: number;
  shadowHalf: number;
  fogDensity: number;
  cloudRadius: number;
  isletMinDist: number;
  isletMaxDist: number;
}

/** Curated sunlit sky, lighting, cloud, distant-islet, and ocean palette tailored per biome. */
export interface ThemeAtmosphere {
  theme: ThemeId;
  skyZenith: number;
  skyMid: number;
  skyHorizon: number;
  oceanBounce: number;
  sunColor: number;
  sunIntensity: number;
  sunOffset: { x: number; y: number; z: number };
  sunCoreColor: number;
  sunHaloColor: number;
  hemiSkyColor: number;
  hemiGroundColor: number;
  hemiIntensity: number;
  fillColor: number;
  fillIntensity: number;
  fogColor: number;
  cloudHighlight: number;
  cloudShadow: number;
  oceanShallow: number;
  oceanMid: number;
  oceanDeep: number;
  oceanFoam: number;
  isletRockColor: number;
  isletGrassColor: number;
  isletPineColor: number;
}

const THEME_ATMOSPHERES: Readonly<Record<ThemeId, ThemeAtmosphere>> = {
  emerald_spire: {
    theme: "emerald_spire",
    skyZenith: 0x0f56c2,
    skyMid: 0x42b4f6,
    skyHorizon: 0xffe4b2,
    oceanBounce: 0x128cb8,
    sunColor: 0xffdca0,
    sunIntensity: 2.86,
    sunOffset: { x: 1.46, y: 1.38, z: 0.94 },
    sunCoreColor: 0xfff2da,
    sunHaloColor: 0xffc966,
    hemiSkyColor: 0x8cd8ff,
    hemiGroundColor: 0x3b5856,
    hemiIntensity: 0.56,
    fillColor: 0x459ce6,
    fillIntensity: 0.34,
    fogColor: 0xffe1ae,
    cloudHighlight: 0xfffaf0,
    cloudShadow: 0x6f98c8,
    oceanShallow: 0x1ae2dc,
    oceanMid: 0x0a84ba,
    oceanDeep: 0x07367a,
    oceanFoam: 0xeef6f4,
    isletRockColor: 0xa8876a,
    isletGrassColor: 0x56a452,
    isletPineColor: 0x246238,
  },
  canyon_arch: {
    theme: "canyon_arch",
    skyZenith: 0x1b4fb0,
    skyMid: 0x6ea8e6,
    skyHorizon: 0xffc98e,
    oceanBounce: 0x227c94,
    sunColor: 0xffc682,
    sunIntensity: 2.84,
    sunOffset: { x: 1.54, y: 1.24, z: 0.80 },
    sunCoreColor: 0xfff0d4,
    sunHaloColor: 0xffa84c,
    hemiSkyColor: 0xaad4ff,
    hemiGroundColor: 0x6b4534,
    hemiIntensity: 0.38,
    fillColor: 0x5594dc,
    fillIntensity: 0.22,
    fogColor: 0xffcb92,
    cloudHighlight: 0xfff2e0,
    cloudShadow: 0x7e78a8,
    oceanShallow: 0x1ed0c4,
    oceanMid: 0x0d769c,
    oceanDeep: 0x093564,
    oceanFoam: 0xf4eee4,
    isletRockColor: 0xb8704c,
    isletGrassColor: 0x78944e,
    isletPineColor: 0x446a42,
  },
  twin_pillars: {
    theme: "twin_pillars",
    skyZenith: 0x0e58c4,
    skyMid: 0x4cc4f6,
    skyHorizon: 0xdaf4ff,
    oceanBounce: 0x1594ba,
    sunColor: 0xffebd0,
    sunIntensity: 2.74,
    sunOffset: { x: 1.22, y: 1.56, z: 1.12 },
    sunCoreColor: 0xf8f6ea,
    sunHaloColor: 0xffdf90,
    hemiSkyColor: 0x8ad8ff,
    hemiGroundColor: 0x24526a,
    hemiIntensity: 0.42,
    fillColor: 0x4cb0ea,
    fillIntensity: 0.22,
    fogColor: 0xd8f3ff,
    cloudHighlight: 0xfdfaf2,
    cloudShadow: 0x6896c2,
    oceanShallow: 0x1ce6e0,
    oceanMid: 0x098ac2,
    oceanDeep: 0x073a82,
    oceanFoam: 0xecf6f5,
    isletRockColor: 0x86929c,
    isletGrassColor: 0x4ea064,
    isletPineColor: 0x2e7054,
  },
  mountain_spine: {
    theme: "mountain_spine",
    skyZenith: 0x14449c,
    skyMid: 0x5ea2e0,
    skyHorizon: 0xe2ecfa,
    oceanBounce: 0x1e6b98,
    sunColor: 0xffe8c4,
    sunIntensity: 2.68,
    sunOffset: { x: 1.32, y: 1.38, z: -1.08 },
    sunCoreColor: 0xf6f2e4,
    sunHaloColor: 0xffd894,
    hemiSkyColor: 0xa0d0ff,
    hemiGroundColor: 0x4e5a68,
    hemiIntensity: 0.52,
    fillColor: 0x8db0d4,
    fillIntensity: 0.34,
    fogColor: 0xe6effa,
    cloudHighlight: 0xfaf6ee,
    cloudShadow: 0x7892bf,
    oceanShallow: 0x2cc2c8,
    oceanMid: 0x1477ab,
    oceanDeep: 0x0a3469,
    oceanFoam: 0xe8eff2,
    isletRockColor: 0x7a8ea8,
    isletGrassColor: 0x4f8c66,
    isletPineColor: 0x2c5e4b,
  },
};

/** Return the curated sunlit atmosphere palette for any island biome theme. */
export function getThemeAtmosphere(theme: ThemeId): ThemeAtmosphere {
  const palette = THEME_ATMOSPHERES[theme] ?? THEME_ATMOSPHERES.emerald_spire;
  return {
    ...palette,
    sunOffset: { ...palette.sunOffset },
  };
}

/**
 * Blend a biome theme color across Round 1-5 progression (`rp` in [0, 1]) toward afternoon
 * and sunset-storm keyframes while retaining >= 38% biome theme identity even at Round 5.
 * Writes directly into `out` using `scratch` with zero `THREE.Color` allocations.
 */
export function blendThemeRoundColor(
  out: THREE.Color,
  scratch: THREE.Color,
  themeHex: number,
  afternoonCol: THREE.Color,
  sunsetCol: THREE.Color,
  roundProgress: number,
): THREE.Color {
  const rp = clamp01(Number.isFinite(roundProgress) ? roundProgress : 0);
  out.setHex(themeHex);
  if (rp <= 0.0001) {
    return out;
  }
  if (rp <= 0.5) {
    out.lerp(afternoonCol, rp * 0.76);
  } else {
    scratch.copy(afternoonCol).lerp(sunsetCol, (rp - 0.5) * 2);
    const shiftWeight = 0.38 + (rp - 0.5) * 0.48;
    out.lerp(scratch, shiftWeight);
  }
  return out;
}

/** Optional reusable scratch buffers for zero-allocation `buildShorelineDepthData()` calls. */
export interface ShorelineScratchBuffers {
  rawR: Float32Array;
  rawG: Float32Array;
  rawB?: Float32Array;
  tmpR: Float32Array;
  tmpG: Float32Array;
  tmpB?: Float32Array;
  outRgba: Uint8Array;
}

/** Optional configuration for `WorldScene`. */
export interface WorldSceneOptions {
  readonly preserveDrawingBuffer?: boolean;
  readonly onContextRestored?: () => void;
  readonly initialQuality?: GraphicsQuality;
}

/** Compute ocean, sun-shadow, fog, cloud, and distant-islet metrics for any world width. */
export function computeWorldSceneMetrics(worldSize: number): WorldSceneMetrics {
  const safeSize =
    Number.isFinite(worldSize) && worldSize > 0 ? worldSize : DEFAULT_WORLD_SPAN_X;
  return {
    worldSize: safeSize,
    oceanSpan: Math.max(420, safeSize * 4.5),
    shadowHalf: safeSize * 0.62,
    fogDensity: safeSize > 90 ? GRAND_FOG_DENSITY : DUEL_FOG_DENSITY,
    cloudRadius: Math.max(36, safeSize * 1.12),
    isletMinDist: safeSize * 1.15,
    isletMaxDist: safeSize * 1.6,
  };
}

/** Read-only rendering telemetry exposed by WorldScene.getSceneStats() and look-dev inspect helpers. */
export interface WorldSceneStats {
  readonly drawCalls: number;
  readonly triangles: number;
  readonly geometries: number;
  readonly textures: number;
  readonly effectivePixelRatio: number;
  readonly activeQuality: GraphicsQuality;
  readonly fogReliefEnabled: boolean;
  readonly shadowMapSize: number;
}

/** Comfort lighting/fog relief values applied when fog relief toggle is enabled. */
export interface FogReliefParameters {
  readonly fogDensity: number;
  readonly hemiIntensity: number;
  readonly fillIntensity: number;
  readonly environmentIntensity: number;
  readonly groundWarmBlend: number;
}

const FOG_RELIEF_WARM_GROUND = new THREE.Color(0x9c8b68);
const SHADOW_SNAP_WORLD_UP = new THREE.Vector3(0, 1, 0);
const SHADOW_SNAP_RIGHT = new THREE.Vector3();
const SHADOW_SNAP_UP = new THREE.Vector3();
const SHADOW_SNAP_SUN_N = new THREE.Vector3();
const SHADOW_SNAP_FOCUS = new THREE.Vector3();

/**
 * Compute comfort-mode fog/darkness relief parameters: halves fog density and lifts
 * hemisphere shadow fill, fill light, ambient warmth, and IBL environment intensity.
 */
export function computeFogReliefParameters(
  baseFogDensity: number,
  baseHemiIntensity: number,
  baseFillIntensity: number,
  enabled: boolean,
): FogReliefParameters {
  const safeFog = Number.isFinite(baseFogDensity) && baseFogDensity >= 0
    ? baseFogDensity
    : DUEL_FOG_DENSITY;
  const safeHemi = Number.isFinite(baseHemiIntensity) && baseHemiIntensity >= 0
    ? baseHemiIntensity
    : 0.36;
  const safeFill = Number.isFinite(baseFillIntensity) && baseFillIntensity >= 0
    ? baseFillIntensity
    : 0.2;
  if (!enabled) {
    return {
      fogDensity: safeFog,
      hemiIntensity: safeHemi,
      fillIntensity: safeFill,
      environmentIntensity: 0.36,
      groundWarmBlend: 0,
    };
  }
  return {
    fogDensity: safeFog * 0.5,
    hemiIntensity: Math.max(0.62, safeHemi * 1.42),
    fillIntensity: Math.max(0.32, safeFill * 1.35),
    environmentIntensity: 0.54,
    groundWarmBlend: 0.34,
  };
}

/**
 * Quantize a directional sun shadow target in light-view texel units
 * (`texelSize = (2 * shadowHalf) / shadowMapSize`) so tabletop camera panning/orbiting
 * produces strictly zero shadow-edge shimmer.
 */
export function quantizeShadowTargetInLightSpace(
  focus: Vec3,
  sunDir: THREE.Vector3,
  shadowHalf: number,
  shadowMapSize: number,
  out: THREE.Vector3 = new THREE.Vector3(),
): THREE.Vector3 {
  const safeHalf = Number.isFinite(shadowHalf) && shadowHalf > 1 ? shadowHalf : 32;
  const safeMapSize = Math.max(
    256,
    Number.isFinite(shadowMapSize) ? Math.floor(shadowMapSize) : SHADOW_MAP_SIZE,
  );
  const texelSize = (safeHalf * 2) / safeMapSize;

  SHADOW_SNAP_SUN_N.copy(sunDir);
  if (SHADOW_SNAP_SUN_N.lengthSq() < 1e-6) {
    SHADOW_SNAP_SUN_N.set(0.5, 0.7, 0.5).normalize();
  } else {
    SHADOW_SNAP_SUN_N.normalize();
  }

  SHADOW_SNAP_RIGHT.crossVectors(SHADOW_SNAP_WORLD_UP, SHADOW_SNAP_SUN_N);
  if (SHADOW_SNAP_RIGHT.lengthSq() < 1e-6) {
    SHADOW_SNAP_RIGHT.set(1, 0, 0);
  } else {
    SHADOW_SNAP_RIGHT.normalize();
  }
  SHADOW_SNAP_UP.crossVectors(SHADOW_SNAP_SUN_N, SHADOW_SNAP_RIGHT).normalize();

  SHADOW_SNAP_FOCUS.set(
    Number.isFinite(focus.x) ? focus.x : 0,
    Number.isFinite(focus.y) ? focus.y : 0,
    Number.isFinite(focus.z) ? focus.z : 0,
  );

  const rx = SHADOW_SNAP_FOCUS.dot(SHADOW_SNAP_RIGHT);
  const ry = SHADOW_SNAP_FOCUS.dot(SHADOW_SNAP_UP);
  const rz = SHADOW_SNAP_FOCUS.dot(SHADOW_SNAP_SUN_N);

  const snappedRx = Math.round(rx / texelSize) * texelSize;
  const snappedRy = Math.round(ry / texelSize) * texelSize;

  return out
    .set(0, 0, 0)
    .addScaledVector(SHADOW_SNAP_RIGHT, snappedRx)
    .addScaledVector(SHADOW_SNAP_UP, snappedRy)
    .addScaledVector(SHADOW_SNAP_SUN_N, rz);
}


/**
 * Sample the SDF waterline and submerged shelf into a smoothed RGBA lookup buffer
 * (`R` = shoreline proximity: 0 inside solid rock, ~0.18 at coastline, 1.0 at >= 9m open water;
 *  `G` = submerged seabed proximity for turquoise cove shallows).
 */
export function buildShorelineDepthData(
  world: SdfWorld,
  waterLevel: number,
  resolution = SHORELINE_TEX_RES,
  scratch?: ShorelineScratchBuffers,
): Uint8Array {
  const res = Math.max(
    4,
    Math.min(512, Math.floor(Number.isFinite(resolution) ? resolution : SHORELINE_TEX_RES)),
  );
  const safeWaterY = Number.isFinite(waterLevel) ? waterLevel : DEFAULT_WATER_LEVEL;
  const worldW = Math.max(1, world.worldWidth);
  const worldD = Math.max(1, world.worldDepth);
  const vs = Math.max(0.05, world.dims.voxelSize);

  // Stay inside the non-border interior of the SDF voxel grid so BORDER_AIR_MIN (1.5m)
  // never clamps true open-ocean distances down to 1.5m near world edges or the keel floor.
  const minX = vs * 2.0;
  const maxX = Math.max(minX, (world.dims.nx - 3.001) * vs);
  const minZ = vs * 2.0;
  const maxZ = Math.max(minZ, (world.dims.nz - 3.001) * vs);
  const minY = vs * 2.0;
  const maxY = Math.max(minY, (world.dims.ny - 3.001) * vs);

  const ySurf = Math.max(minY, Math.min(maxY, safeWaterY + 0.15));
  const ySubShallow = Math.max(minY, Math.min(maxY, safeWaterY - 0.85));
  const ySubDeep = Math.max(minY, Math.min(maxY, safeWaterY - 2.35));

  const texelCount = res * res;
  const canReuse =
    scratch !== undefined &&
    scratch.rawR.length === texelCount &&
    scratch.rawG.length === texelCount &&
    scratch.tmpR.length === texelCount &&
    scratch.tmpG.length === texelCount &&
    scratch.outRgba.length === texelCount * 4;

  const rawR = canReuse ? scratch.rawR : new Float32Array(texelCount);
  const rawG = canReuse ? scratch.rawG : new Float32Array(texelCount);
  const rawB =
    canReuse && scratch.rawB && scratch.rawB.length === texelCount
      ? scratch.rawB
      : new Float32Array(texelCount);

  for (let iz = 0; iz < res; iz++) {
    const wz = ((iz + 0.5) / res) * worldD;
    const sz = Math.max(minZ, Math.min(maxZ, wz));
    const dzEdge = wz - sz;
    const rowOffset = iz * res;

    for (let ix = 0; ix < res; ix++) {
      const wx = ((ix + 0.5) / res) * worldW;
      const sx = Math.max(minX, Math.min(maxX, wx));
      const dxEdge = wx - sx;
      const edgeDist = Math.hypot(dxEdge, dzEdge);

      const dSurf = world.sample(sx, ySurf, sz) + edgeDist;
      const dSubShallow = world.sample(sx, ySubShallow, sz) + edgeDist;
      const dSubDeep = world.sample(sx, ySubDeep, sz) + edgeDist;
      const dShore = Math.min(dSurf, dSubShallow);
      const multiDepthShelf = dSubShallow * 0.58 + dSubDeep * 0.42;
      const shelfSlope = clamp01(0.5 + (dSubDeep - dSurf) * 0.28);

      rawR[rowOffset + ix] = clamp01((dShore + 2.0) / 11.0);
      rawG[rowOffset + ix] = clamp01((multiDepthShelf + 2.0) / 14.0);
      rawB[rowOffset + ix] = shelfSlope;
    }
  }

  const tmpR = canReuse ? scratch.tmpR : new Float32Array(texelCount);
  const tmpG = canReuse ? scratch.tmpG : new Float32Array(texelCount);
  const tmpB =
    canReuse && scratch.tmpB && scratch.tmpB.length === texelCount
      ? scratch.tmpB
      : new Float32Array(texelCount);
  for (let iz = 0; iz < res; iz++) {
    const rowOffset = iz * res;
    for (let ix = 0; ix < res; ix++) {
      const left = ix > 0 ? ix - 1 : 0;
      const right = ix + 1 < res ? ix + 1 : res - 1;
      tmpR[rowOffset + ix] =
        ((rawR[rowOffset + left] ?? 1) +
          (rawR[rowOffset + ix] ?? 1) +
          (rawR[rowOffset + right] ?? 1)) /
        3;
      tmpG[rowOffset + ix] =
        ((rawG[rowOffset + left] ?? 1) +
          (rawG[rowOffset + ix] ?? 1) +
          (rawG[rowOffset + right] ?? 1)) /
        3;
      tmpB[rowOffset + ix] =
        ((rawB[rowOffset + left] ?? 1) +
          (rawB[rowOffset + ix] ?? 1) +
          (rawB[rowOffset + right] ?? 1)) /
        3;
    }
  }

  const rgba = canReuse ? scratch.outRgba : new Uint8Array(texelCount * 4);
  for (let iz = 0; iz < res; iz++) {
    const up = (iz > 0 ? iz - 1 : 0) * res;
    const mid = iz * res;
    const down = (iz + 1 < res ? iz + 1 : res - 1) * res;
    for (let ix = 0; ix < res; ix++) {
      const rBlur =
        ((tmpR[up + ix] ?? 1) + (tmpR[mid + ix] ?? 1) + (tmpR[down + ix] ?? 1)) / 3;
      const gBlur =
        ((tmpG[up + ix] ?? 1) + (tmpG[mid + ix] ?? 1) + (tmpG[down + ix] ?? 1)) / 3;
      const bBlur =
        ((tmpB[up + ix] ?? 1) + (tmpB[mid + ix] ?? 1) + (tmpB[down + ix] ?? 1)) / 3;
      const outIdx = (mid + ix) * 4;
      rgba[outIdx] = Math.round(clamp01(rBlur) * 255);
      rgba[outIdx + 1] = Math.round(clamp01(gBlur) * 255);
      rgba[outIdx + 2] = Math.round(clamp01(bBlur) * 255);
      rgba[outIdx + 3] = 255;
    }
  }

  return rgba;
}

interface CloudCluster {
  x: number;
  baseY: number;
  z: number;
  scale: number;
  speed: number;
  bobPhase: number;
}

interface DistantIslet {
  angle: number;
  distT: number;
  dist: number;
  baseScale: number;
  visualScale: number;
  baseY: number;
  bobPhase: number;
  rotY: number;
}

const SKY_VERTEX_SHADER = `
varying vec3 vWorldDir;
void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldDir = normalize(position);
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const SKY_FRAGMENT_SHADER = `
uniform vec3 uZenithColor;
uniform vec3 uMidSkyColor;
uniform vec3 uHorizonColor;
uniform vec3 uOceanBounceColor;
uniform vec3 uSunDir;
uniform vec2 uWindVec;
uniform float uTime;
uniform float uDuskFactor;
uniform float uFloodFactor;
uniform float uAuroraFactor;
uniform float uLightningFlash;
varying vec3 vWorldDir;

float skyHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float skyNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = skyHash(i);
  float b = skyHash(i + vec2(1.0, 0.0));
  float c = skyHash(i + vec2(0.0, 1.0));
  float d = skyHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float skyFbm(vec2 p) {
  float v = 0.0;
  float amp = 0.54;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += amp * skyNoise(p);
    p = rot * p * 2.06 + vec2(17.3, 9.2);
    amp *= 0.48;
  }
  return v;
}

void main() {
  vec3 dir = normalize(vWorldDir);
  vec3 sunDir = normalize(uSunDir);
  float h = dir.y;

  // Rayleigh vertical sky dome gradient + crisp azure upper sky above warm golden coastal horizon
  vec3 col;
  if (h >= 0.0) {
    float lowMix = smoothstep(0.0, 0.14, h);
    float highMix = smoothstep(0.10, 0.68, h);
    col = mix(uHorizonColor, uMidSkyColor, lowMix);
    col = mix(col, uZenithColor, highMix);
  } else {
    float belowMix = 1.0 - smoothstep(-0.35, 0.0, h);
    col = mix(uHorizonColor, uOceanBounceColor, belowMix);
  }

  // Physically inspired Mie forward-scattering golden horizon glow + crisp solar aureole
  float sunDot = max(dot(dir, sunDir), 0.0);
  float horizonBelt = pow(max(1e-4, 1.0 - clamp(abs(h), 0.0, 1.0)), 4.0);
  float mieScatter = pow(max(1e-4, sunDot), 2.5) * horizonBelt * (0.36 + uDuskFactor * 0.24);
  float warmGlow = pow(max(1e-4, sunDot), 5.5) * (0.18 + uDuskFactor * 0.14);
  float sunHalo = pow(max(1e-4, sunDot), 22.0) * 0.36 * (1.0 - uFloodFactor * 0.45);
  vec3 scatterTint = mix(uHorizonColor, vec3(1.0, 0.86, 0.60), 0.58);
  col += scatterTint * (mieScatter + warmGlow) * (1.0 - uFloodFactor * 0.38);
  col += vec3(1.0, 0.96, 0.86) * sunHalo;

  // Stereographic zenith starfield & alpine moon emerging in twilight dusk / Aurora Summit
  if (max(uDuskFactor, uAuroraFactor) > 0.24 && h > 0.14) {
    vec2 starCoord = (dir.xz / max(max(0.0, dir.y) + 0.35, 1e-4)) * 125.0;
    vec2 starGrid = floor(starCoord);
    vec2 starCell = fract(starCoord) - 0.5;
    float starSeed = skyHash(starGrid);
    if (starSeed > 0.986) {
      float starDist = length(starCell);
      float starPoint = 1.0 - smoothstep(0.06, 0.28, starDist);
      float twinkle = 0.6 + 0.4 * sin(uTime * 2.4 + starSeed * 90.0);
      float nightWeight = max(uDuskFactor, uAuroraFactor * 0.92);
      float starMask = smoothstep(0.24, 0.92, nightWeight) * smoothstep(0.14, 0.58, h) * (1.0 - uFloodFactor * 0.72);
      col += vec3(0.92, 0.95, 1.0) * starMask * starPoint * twinkle * 0.66;
    }

    // Subtle luminous alpine moon disc opposite the sun during twilight dusk & Aurora Summit finale
    float moonNight = smoothstep(0.32, 0.88, max(uDuskFactor, uAuroraFactor));
    if (moonNight > 0.01) {
      vec3 moonDir = normalize(vec3(-uSunDir.x, max(0.36, uSunDir.y * 0.58), -uSunDir.z));
      float moonDot = max(dot(dir, moonDir), 0.0);
      float moonDisc = smoothstep(0.9986, 0.99935, moonDot);
      float moonHalo = pow(max(1e-4, moonDot), 42.0) * 0.34;
      col += (vec3(0.92, 0.96, 1.0) * moonDisc * 0.85 + vec3(0.68, 0.82, 0.98) * moonHalo) * moonNight * (1.0 - uFloodFactor * 0.65);

      // Occasional poetic shooting-star meteor gliding gently across twilight & aurora starfields (~11s cadence)
      float meteorCycle = mod(uTime, 11.5);
      if (meteorCycle < 1.35 && h > 0.22) {
        float mEpoch = floor(uTime / 11.5);
        float mProg = meteorCycle / 1.35;
        vec2 mCoord = dir.xz / max(h + 0.35, 1e-4);
        vec2 mOrigin = vec2(skyHash(vec2(mEpoch, 1.7)) * 1.4 - 0.7, skyHash(vec2(mEpoch, 5.3)) * 1.1 - 0.55);
        vec2 mVel = normalize(vec2(0.82, 0.36 + skyHash(vec2(mEpoch, 9.1)) * 0.35));
        vec2 mHead = mOrigin + mVel * (mProg * 0.68);
        vec2 mRel = mCoord - mHead;
        float along = dot(mRel, -mVel);
        float perp = length(mRel + mVel * along);
        float trailMask = smoothstep(0.0, 0.014, along) * (1.0 - smoothstep(0.014, 0.16, along));
        float lineCore = 1.0 - smoothstep(0.002, 0.008, perp);
        float env = sin(mProg * 3.14159265);
        col += vec3(0.95, 0.97, 1.0) * lineCore * trailMask * env * moonNight * (1.0 - uFloodFactor * 0.8) * 0.92;
      }
    }
  }

  // Organic multi-octave FBM backlit sky clouds & sunlit silver-lining wisps coupled to wind
  if (h > 0.035) {
    vec2 windDrift = (length(uWindVec) > 0.05 ? normalize(uWindVec) : vec2(0.86, 0.32)) * (0.014 + length(uWindVec) * 0.0028);
    vec2 skyUv = dir.xz / max(h + 0.22, 1e-4);
    vec2 uvA = skyUv * 1.15 - windDrift * uTime;
    vec2 uvB = skyUv * 2.35 - windDrift * uTime * 1.45 + vec2(4.2, -2.8);
    float nA = skyFbm(uvA);
    float nB = skyFbm(uvB);
    float cloudDensity = smoothstep(0.46 - uFloodFactor * 0.14, 0.82 - uFloodFactor * 0.10, nA * 0.68 + nB * 0.32);
    float altMask = smoothstep(0.035, 0.20, h) * (1.0 - smoothstep(0.38, 0.96, h));

    // Sunlit silver-lining rim when clouds pass near the solar forward-scatter cone
    float silverLining = pow(max(1e-4, sunDot), 4.0) * smoothstep(0.15, 0.65, cloudDensity) * (1.0 - cloudDensity * 0.45);
    vec3 cloudBaseCol = mix(vec3(0.92, 0.94, 0.96), mix(uHorizonColor, vec3(0.96, 0.90, 0.78), 0.5), 0.38 + uDuskFactor * 0.4);
    cloudBaseCol = mix(cloudBaseCol, vec3(0.32, 0.38, 0.48), uFloodFactor * 0.62);
    cloudBaseCol += vec3(0.96, 0.90, 0.76) * silverLining * 0.52 * (1.0 - uFloodFactor * 0.55);
    col = mix(col, cloudBaseCol, cloudDensity * altMask * (0.34 + uFloodFactor * 0.24));
  }

  // Animated alpine Aurora Borealis curtain ribbons for Act IV Aurora Summit finale
  if (uAuroraFactor > 0.02 && h > 0.06) {
    vec2 aurUv = dir.xz / max(h + 0.35, 1e-4);
    float waveA = sin(aurUv.x * 2.1 + uTime * 0.28 + sin(aurUv.y * 1.4 - uTime * 0.18) * 1.6);
    float waveB = cos(aurUv.x * 3.8 - uTime * 0.22 + aurUv.y * 1.8);
    float ribbon = smoothstep(0.28, 0.92, 0.5 + 0.32 * waveA + 0.18 * waveB);
    float curtainAlt = smoothstep(0.08, 0.26, h) * (1.0 - smoothstep(0.42, 0.82, h));
    float shimmer = 0.65 + 0.35 * sin(aurUv.x * 9.0 + uTime * 0.9);
    vec3 aurCol = mix(vec3(0.14, 0.94, 0.68), vec3(0.56, 0.36, 0.98), smoothstep(0.20, 0.58, h));
    col += aurCol * ribbon * curtainAlt * shimmer * uAuroraFactor * 0.62;
  }

  // Subtle slow distant stormfront sheet-lightning cloud illumination (never strobing)
  if (uLightningFlash > 0.01 && h > 0.02) {
    float boltGlow = smoothstep(0.02, 0.35, h) * (1.0 - smoothstep(0.45, 0.95, h));
    col += vec3(0.55, 0.72, 0.95) * boltGlow * uLightningFlash * 0.26;
  }

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const SUN_CORONA_VERTEX_SHADER = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SUN_CORONA_FRAGMENT_SHADER = `
uniform vec3 uCoreColor;
uniform vec3 uHaloColor;
uniform float uTime;
uniform float uOpacity;
varying vec2 vUv;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;

  float angle = atan(p.y, p.x);
  float rayA = 0.5 + 0.5 * sin(angle * 7.0 + uTime * 0.32);
  float rayB = 0.5 + 0.5 * cos(angle * 11.0 - uTime * 0.24);
  float rays = (0.72 + 0.28 * (rayA * 0.6 + rayB * 0.4)) * pow(max(1e-4, clamp(1.0 - r, 0.0, 1.0)), 2.1);

  float disc = 1.0 - smoothstep(0.14, 0.24, r);
  float innerGlow = exp(-r * r * 11.0);
  float outerCorona = pow(max(1e-4, clamp(1.0 - r, 0.0, 1.0)), 3.0) * 0.65;

  vec3 col = uHaloColor * (outerCorona + rays * 0.42) + uCoreColor * (innerGlow * 1.15 + disc * 1.35);
  float alpha = clamp((disc + innerGlow * 0.9 + outerCorona * 0.6 + rays * 0.26) * uOpacity, 0.0, 1.0);
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const IBL_SKY_FRAGMENT_SHADER = `
uniform vec3 uZenithColor;
uniform vec3 uMidSkyColor;
uniform vec3 uHorizonColor;
uniform vec3 uOceanBounceColor;
uniform vec3 uGroundBounceColor;
uniform vec3 uSunDir;
varying vec3 vWorldDir;

void main() {
  vec3 dir = normalize(vWorldDir);
  float h = dir.y;

  vec3 col;
  if (h >= 0.0) {
    float lowMix = smoothstep(0.0, 0.28, h);
    float highMix = smoothstep(0.22, 0.88, h);
    col = mix(uHorizonColor, uMidSkyColor, lowMix);
    col = mix(col, uZenithColor, highMix);
  } else {
    float belowMix = 1.0 - smoothstep(-0.45, 0.0, h);
    vec3 bounceCol = mix(uOceanBounceColor, uGroundBounceColor, 0.45);
    col = mix(uHorizonColor * 0.88, bounceCol, belowMix);
  }

  float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
  col += vec3(1.0, 0.93, 0.78) * (pow(max(1e-4, sunDot), 8.0) * 0.42 + pow(max(1e-4, sunDot), 48.0) * 0.9);
  gl_FragColor = vec4(col, 1.0);
}
`;

/** Custom GLSL vertex shader for wind-coupled multi-directional Gerstner ocean waves. */
export const OCEAN_VERTEX_SHADER = `
uniform float uTime;
uniform float uWaveAmp;
uniform float uWaveSpeed;
uniform vec2 uWindVec;
varying vec3 vWorldPos;
varying vec3 vWaveNormal;
varying float vWaveCrest;

void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  float wx = worldPos.x;
  float wz = worldPos.z;
  float windSpeed = length(uWindVec);
  vec2 wDir1 = windSpeed > 0.05 ? (uWindVec / windSpeed) : vec2(0.84, 0.54);
  vec2 wDir2 = normalize(vec2(-wDir1.y * 0.78 + wDir1.x * 0.62, wDir1.x * 0.78 + wDir1.y * 0.62));
  vec2 wDir3 = normalize(vec2(wDir1.x * 0.68 + wDir1.y * 0.73, -wDir1.x * 0.73 + wDir1.y * 0.68));
  vec2 wDir4 = normalize(vec2(-wDir1.x * 0.45 + wDir1.y * 0.89, -wDir1.x * 0.89 - wDir1.y * 0.45));

  float windBoost = 1.0 + clamp(windSpeed * 0.065, 0.0, 0.65);
  float amp = uWaveAmp * windBoost;
  float t = uTime * uWaveSpeed * (1.0 + clamp(windSpeed * 0.04, 0.0, 0.45));

  float k1 = 0.175;
  float k2 = 0.145;
  float k3 = 0.245;
  float k4 = 0.34;

  float p1 = dot(vec2(wx, wz), wDir1) * k1 - t * 1.48;
  float p2 = dot(vec2(wx, wz), wDir2) * k2 - t * 1.18;
  float p3 = dot(vec2(wx, wz), wDir3) * k3 - t * 1.82;
  float p4 = dot(vec2(wx, wz), wDir4) * k4 - t * 2.25;

  float a1 = 0.14 * amp;
  float a2 = 0.105 * amp;
  float a3 = 0.065 * amp;
  float a4 = 0.036 * amp;

  // Gerstner horizontal orbital pinch + vertical swell for sculpted stylized crests
  vec2 horizDisp =
    wDir1 * (cos(p1) * a1 * 0.42) +
    wDir2 * (cos(p2) * a2 * 0.36) +
    wDir3 * (cos(p3) * a3 * 0.30);
  float disp = sin(p1) * a1 + sin(p2) * a2 + sin(p3) * a3 + sin(p4) * a4;

  worldPos.x += horizDisp.x;
  worldPos.z += horizDisp.y;
  worldPos.y += disp;

  vec2 dH =
    wDir1 * (cos(p1) * a1 * k1) +
    wDir2 * (cos(p2) * a2 * k2) +
    wDir3 * (cos(p3) * a3 * k3) +
    wDir4 * (cos(p4) * a4 * k4);

  vWaveNormal = normalize(vec3(-dH.x * 2.35, 1.0, -dH.y * 2.35));
  vWorldPos = worldPos.xyz;
  vWaveCrest = clamp(disp * 2.35 + 0.5 + max(0.0, amp - 1.0) * 0.14, 0.0, 1.0);

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

/** Custom GLSL fragment shader for Beer-Lambert shallow-to-deep absorption, Voronoi shallow caustics, dynamic sky reflection, backlit SSS & double-band coastal surf foam. */
export const OCEAN_FRAGMENT_SHADER = `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec2 uWindVec;
uniform vec2 uIslandCenter;
uniform float uIslandScale;
uniform vec3 uShallowColor;
uniform vec3 uMidColor;
uniform vec3 uDeepColor;
uniform vec3 uFoamColor;
uniform vec3 uFogColor;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec3 uSunColor;
uniform float uFogDensity;
uniform sampler2D uShoreTex;
uniform vec2 uWorldOrigin;
uniform vec2 uWorldSpan;
uniform float uHasShoreTex;
uniform float uCloudShadowStrength;
uniform float uAuroraFactor;
uniform float uSurfaceWetness;

varying vec3 vWorldPos;
varying vec3 vWaveNormal;
varying float vWaveCrest;

vec2 oceanHash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

// Fast 3x3 animated Voronoi cellular caustics for luminous shallow cove reefs
float oceanVoronoiCaustics(vec2 p, float t) {
  vec2 n = floor(p);
  vec2 f = fract(p);
  float md1 = 8.0;
  float md2 = 8.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 h = oceanHash22(n + g);
      vec2 o = 0.5 + 0.42 * sin(t * 1.45 + 6.2831 * h);
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < md1) {
        md2 = md1;
        md1 = d;
      } else if (d < md2) {
        md2 = d;
      }
    }
  }
  float edge = sqrt(md2) - sqrt(md1);
  return 1.0 - smoothstep(0.015, 0.24, edge);
}

void main() {
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);
  float camDist = length(cameraPosition - vWorldPos);

  float windSpeed = length(uWindVec);
  vec2 windDir = windSpeed > 0.05 ? (uWindVec / max(windSpeed, 1e-4)) : vec2(0.84, 0.54);
  vec2 windDrift = windDir * (uTime * (0.48 + clamp(windSpeed * 0.08, 0.0, 0.75)));

  // Dual-octave wind-advected micro-ripple normal perturbation (distance-damped to prevent moiré banding)
  float rippleFade = 1.0 - smoothstep(18.0, 62.0, camDist);
  float r2Fade = rippleFade * rippleFade;
  vec2 rp1 = vWorldPos.xz - windDrift * 1.4;
  vec2 rp2 = vWorldPos.xz + vec2(-windDrift.y, windDrift.x) * 1.9;
  float r1x = cos(rp1.x * 0.78 + rp1.y * 0.34 + uTime * 1.9) * 0.03 * rippleFade;
  float r1z = sin(rp1.y * 0.82 - rp1.x * 0.28 - uTime * 1.7) * 0.03 * rippleFade;
  float r2x = cos(rp2.x * 1.42 - rp2.y * 1.12 - uTime * 2.4) * 0.015 * r2Fade;
  float r2z = sin(rp2.y * 1.35 + rp2.x * 1.18 + uTime * 2.2) * 0.015 * r2Fade;
  vec3 N = normalize(vWaveNormal + vec3(r1x + r2x, 0.0, r1z + r2z));

  // Sample SDF shoreline proximity texture (falling back cleanly to radial gradient when unavailable)
  float distFromCenter = length(vWorldPos.xz - uIslandCenter);
  float spanScale = max(0.5, uIslandScale);
  float normDist = distFromCenter / spanScale;
  float radialShallowToMid = smoothstep(14.0, 42.0, normDist);
  float midToDeep = smoothstep(38.0, 118.0, normDist);

  float useSdf = step(0.5, uHasShoreTex);
  vec2 shoreUv = (vWorldPos.xz - uWorldOrigin) / max(uWorldSpan, vec2(1.0));
  float uvFade =
    smoothstep(0.0, 0.035, shoreUv.x) *
    (1.0 - smoothstep(0.965, 1.0, shoreUv.x)) *
    smoothstep(0.0, 0.035, shoreUv.y) *
    (1.0 - smoothstep(0.965, 1.0, shoreUv.y));
  vec4 shoreTexel = texture2D(uShoreTex, clamp(shoreUv, 0.004, 0.996));
  float shoreProx = mix(1.0, shoreTexel.r, uvFade);
  float seabedProx = mix(1.0, shoreTexel.g, uvFade);
  float seabedSlope = mix(0.5, shoreTexel.b, uvFade);

  // Multi-depth Beer-Lambert optical absorption: shallow turquoise cove -> mid cerulean -> deep cobalt
  float sdfOpticalDepth = max(0.0, (min(shoreProx, seabedProx) - 0.13) * 10.2 + (seabedSlope - 0.5) * 1.4);
  float radialOpticalDepth = max(0.0, (normDist - 12.0) * 0.14);
  float waterDepth = mix(radialOpticalDepth, sdfOpticalDepth * 0.88 + radialOpticalDepth * 0.22, useSdf);
  vec3 beerLambertTransmittance = exp(-waterDepth * vec3(0.48, 0.17, 0.068));
  float shallowFactor = clamp(beerLambertTransmittance.r * 0.55 + beerLambertTransmittance.g * 0.45, 0.0, 1.0);
  float shallowToMid = clamp(1.0 - shallowFactor, 0.0, 1.0);
  float deepAbsorption = clamp(1.0 - beerLambertTransmittance.b, 0.0, 1.0);

  vec3 waterCol = mix(uShallowColor, uMidColor, shallowToMid);
  waterCol = mix(waterCol, uDeepColor, clamp(max(midToDeep, deepAbsorption * 0.80), 0.0, 1.0));

  // Animated Voronoi cellular shallow caustics + secondary wave-interference shimmer near island shores
  vec2 caPos = vWorldPos.xz - windDrift * 0.35;
  float causticA = sin(caPos.x * 0.58 + uTime * 1.65 + sin(caPos.y * 0.44));
  float causticB = cos(caPos.y * 0.54 - uTime * 1.40 + cos(caPos.x * 0.39));
  float foamRipple = (causticA * 0.55 + causticB * 0.45) * 0.024;
  float shoreDist = shoreProx + foamRipple;
  float causticShallowMask = mix(
    1.0 - shallowToMid,
    (1.0 - smoothstep(0.12, 0.66, shoreDist)) * smoothstep(0.04, 0.16, shoreDist),
    useSdf
  );
  if (causticShallowMask > 0.01) {
    float voronoiA = oceanVoronoiCaustics(caPos * 0.34, uTime);
    float voronoiB = oceanVoronoiCaustics(caPos * 0.52 + vec2(4.1, -2.7), -uTime * 0.82);
    float causticNet = clamp(voronoiA * 0.68 + voronoiB * 0.45, 0.0, 1.0);
    // Luminous crystal-cove shallow reef bounce & sparkling coastal water translucency
    waterCol += mix(vec3(0.24, 0.62, 0.58), uShallowColor * 0.84, 0.58) * causticNet * causticShallowMask * 0.92;
    waterCol += uShallowColor * causticShallowMask * 0.14 * (1.0 - uCloudShadowStrength * 0.5);
  }

  // Drifting world-space cloud shadows gliding smoothly across ocean waves & coves
  if (uCloudShadowStrength > 0.01) {
    vec2 cUv = vWorldPos.xz * 0.026 - windDrift * 0.095;
    float cWave =
      sin(cUv.x * 1.7 + cos(cUv.y * 1.3 + 0.6) * 1.4) *
      cos(cUv.y * 1.5 - sin(cUv.x * 1.1) * 1.2);
    float cloudShade = smoothstep(0.12, 0.78, cWave * 0.5 + 0.5);
    waterCol *= mix(1.0, 1.0 - clamp(uCloudShadowStrength, 0.0, 0.42) * 0.72, cloudShade);
  }

  // Backlit subsurface scattering (SSS) turquoise-emerald glow through sunlit wave crests (distance-damped)
  float farWaveDamp = 1.0 - smoothstep(16.0, 50.0, camDist);
  vec3 sssLightDir = normalize(L + N * 0.45);
  float backLight = pow(max(1e-4, clamp(dot(V, -sssLightDir), 0.0, 1.0)), 2.8);
  float crestHeightMask = smoothstep(0.58, 1.0, vWaveCrest) * farWaveDamp;
  vec3 sssColor = mix(uShallowColor, vec3(0.20, 0.88, 0.80), 0.42);
  waterCol += sssColor * (crestHeightMask * (0.08 + backLight * 0.26) + backLight * (1.0 - midToDeep) * 0.10 * farWaveDamp);

  // Sky-synced Fresnel reflection calibrated in linear HDR [0.015 .. 0.14] grazing boost (zero washed-out white)
  vec3 R = reflect(-V, N);
  float reflH = clamp(R.y, 0.0, 1.0);
  vec3 skyRefl = mix(uSkyHorizon, uSkyZenith, smoothstep(0.0, 0.72, reflH));
  float reflSunDot = max(dot(R, L), 0.0);
  skyRefl += uSunColor * pow(max(1e-4, reflSunDot), 18.0) * 0.24;
  float fresnelCurve = pow(max(1e-4, clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0)), 3.8);
  float fresnelReflect = mix(0.015, 0.14, fresnelCurve);
  waterCol = mix(waterCol, skyRefl, fresnelReflect);

  // Shimmering Aurora Borealis ocean water reflections during arctic Summit missions (visible from tabletop angle!)
  if (uAuroraFactor > 0.01) {
    vec2 aUv = vWorldPos.xz * 0.065;
    float aWaveA = sin(aUv.x * 1.4 + uTime * 0.55 + sin(aUv.y * 0.9 - uTime * 0.32) * 1.8);
    float aWaveB = cos(aUv.y * 1.2 - uTime * 0.42 + cos(aUv.x * 1.1) * 1.4);
    float aRibbon = smoothstep(0.32, 0.96, aWaveA * 0.55 + aWaveB * 0.45);
    vec3 aCol = mix(vec3(0.14, 0.95, 0.72), vec3(0.54, 0.42, 0.98), clamp(0.5 + 0.5 * aWaveB, 0.0, 1.0));
    waterCol += aCol * aRibbon * uAuroraFactor * (0.14 + fresnelCurve * 0.28);
  }

  // Concentric stormfront raindrop splash ripples across nearby waves when raining
  if (uSurfaceWetness > 0.08 && camDist < 68.0) {
    vec2 rCell = floor(vWorldPos.xz * 0.52);
    vec2 rLocal = fract(vWorldPos.xz * 0.52) - 0.5;
    vec2 rRand = oceanHash22(rCell);
    float rPhase = fract(uTime * 1.65 + rRand.x * 6.2831);
    float rDist = length(rLocal - (rRand - 0.5) * 0.36);
    float ring = (1.0 - smoothstep(0.015, 0.055, abs(rDist - rPhase * 0.42))) * (1.0 - rPhase);
    float rainFade = 1.0 - smoothstep(26.0, 66.0, camDist);
    waterCol += vec3(0.55, 0.76, 0.88) * ring * uSurfaceWetness * rainFade * 0.38;
  }

  // Crisp AgX-calibrated sunlit specular glints & warm golden-hour sun glitter path (grazing-damped to prevent horizon moiré)
  vec3 H = normalize(L + V);
  float grazeDamp = smoothstep(0.08, 0.35, max(dot(N, V), 0.0));
  float specBroad = pow(max(1e-4, max(dot(N, H), 0.0)), 56.0) * 0.28 * grazeDamp;
  float specGlint = pow(max(1e-4, max(dot(N, H), 0.0)), 240.0) * 0.85 * rippleFade;
  float lowSunFactor = (1.0 - smoothstep(0.24, 0.58, L.y)) * smoothstep(0.04, 0.18, L.y);
  float goldenPath = pow(max(1e-4, max(dot(N, H), 0.0)), 28.0) * lowSunFactor * 0.34 * grazeDamp;
  waterCol += mix(vec3(0.92, 0.88, 0.78), uSunColor, 0.55) * (specBroad + specGlint) + uSunColor * goldenPath;

  // Crisp animated double-band shoreline lapping foam (metric-accurate across 60m Duel & 144m Grand)
  float worldFoamFreq = mix(0.75, 0.42, clamp((spanScale - 1.0) / 1.4, 0.0, 1.0));
  float shoreWaveRadial = sin(distFromCenter * worldFoamFreq - uTime * 2.2 + causticA * 1.4);
  float radialLagoonFoam = smoothstep(0.72, 0.96, shoreWaveRadial) *
    (1.0 - smoothstep(16.0, 36.0, normDist)) * 0.40;
  float radialSurfDelta = (normDist - 26.5) / 5.5;
  float radialSurfBand = exp(-(radialSurfDelta * radialSurfDelta)) *
    smoothstep(0.25, 0.9, sin(distFromCenter * 1.1 - uTime * 2.6 + causticB * 1.8) * 0.5 + 0.5);
  float radialFoam = radialLagoonFoam + radialSurfBand * 0.50;

  float foamLaceRaw = 0.68 + 0.32 * sin(vWorldPos.x * 1.35 + vWorldPos.z * 1.25 - uTime * 2.1);
  float foamLace = mix(0.86, foamLaceRaw, 1.0 - smoothstep(22.0, 72.0, camDist));
  float lapOffsetA = sin(uTime * 2.4 + causticA * 1.35) * 0.018;
  float lapOffsetB = sin(uTime * 1.85 - causticB * 1.55 + 1.9) * 0.024;
  // Band 1: crisp inner contact waterline foam hugging cliffs & sandy coves
  float innerFoamBand = (1.0 - smoothstep(0.165, 0.245, shoreDist + lapOffsetA)) * smoothstep(0.05, 0.135, shoreDist);
  // Band 2: rhythmic outer lapping surf ring pulsing inward toward shore (distance-damped to prevent wide white bands)
  float outerBandPos = abs(shoreDist - (0.30 + lapOffsetB));
  float outerFoamBand = (1.0 - smoothstep(0.016, 0.054, outerBandPos)) *
    smoothstep(0.16, 0.24, shoreProx) * (1.0 - smoothstep(0.42, 0.58, shoreProx)) * (0.32 + 0.68 * farWaveDamp);
  float trailingSurf = smoothstep(0.60, 0.94, sin(shoreProx * 24.0 + uTime * 2.6 + causticA * 1.4) * 0.5 + 0.5) *
    smoothstep(0.22, 0.34, shoreProx) * (1.0 - smoothstep(0.48, 0.70, shoreProx)) * 0.28 * farWaveDamp;
  float sdfFoam = clamp((innerFoamBand * 0.92 + outerFoamBand * 0.62 + trailingSurf) * foamLace, 0.0, 0.88);

  float whitecapBreakup = 0.5 + 0.5 * (sin(vWorldPos.x * 0.92 + vWorldPos.z * 0.57) * cos(vWorldPos.z * 0.83 - vWorldPos.x * 0.41));
  float whitecapBoost = 0.06 + clamp(windSpeed * 0.014, 0.0, 0.06);
  float crestFroth = smoothstep(0.84, 1.0, vWaveCrest) * whitecapBoost * foamLace * whitecapBreakup * farWaveDamp;
  float foamMask = clamp(mix(radialFoam * farWaveDamp, sdfFoam, useSdf) + crestFroth, 0.0, 0.88);
  waterCol = mix(waterCol, min(uFoamColor, vec3(0.94)), foamMask);

  // Subtle bioluminescent sapphire-cyan tide glow & silver-pearl moonlight glitter path during Twilight Dusk & Aurora Summit
  float twilightFactor = clamp(uAuroraFactor * 0.85 + (1.0 - smoothstep(0.16, 0.42, L.y)) * 0.55, 0.0, 1.0);
  if (twilightFactor > 0.05) {
    float bioPulse = 0.65 + 0.35 * sin(vWorldPos.x * 0.9 - vWorldPos.z * 0.7 + uTime * 2.4);
    float bioBand = clamp(innerFoamBand + outerFoamBand * 0.55, 0.0, 1.0) * useSdf * farWaveDamp;
    vec3 bioColor = mix(vec3(0.16, 0.78, 0.96), vec3(0.24, 0.96, 0.78), clamp(uAuroraFactor, 0.0, 1.0));
    waterCol += bioColor * bioBand * bioPulse * twilightFactor * 0.46;

    vec3 moonL = normalize(vec3(-L.x, max(0.36, L.y * 0.58), -L.z));
    vec3 moonH = normalize(moonL + V);
    float moonDot = max(dot(N, moonH), 0.0);
    float moonPath = pow(max(1e-4, moonDot), 34.0) * 0.24 * grazeDamp;
    float moonGlint = pow(max(1e-4, moonDot), 180.0) * 0.58 * rippleFade;
    waterCol += vec3(0.76, 0.88, 1.0) * (moonPath + moonGlint) * twilightFactor * (1.0 - foamMask * 0.7);
  }

  // Exponential atmospheric distance fog + seamless outer horizon sky blend (zero hard ocean edge)
  float fogDist = camDist * uFogDensity;
  float fogFactor = 1.0 - exp(-(fogDist * fogDist));
  float horizonFade = smoothstep(145.0, 225.0, normDist);
  vec3 farFogCol = mix(uFogColor, uSkyHorizon, horizonFade * 0.65);
  waterCol = mix(waterCol, farFogCol, clamp(max(fogFactor, horizonFade * 0.88), 0.0, 1.0));

  // Smooth shoreline alpha feathering at wet beach contact + crystal-clear translucent shallow cove clarity
  float shoreContactFeather = smoothstep(0.03, 0.16, shoreProx);
  float shoreAlpha = mix(0.24, 0.94, smoothstep(0.16, 0.56, shoreProx)) * mix(0.62, 1.0, shoreContactFeather);
  float radialAlpha = mix(0.76, 0.96, shallowToMid);
  float baseAlpha = mix(radialAlpha, shoreAlpha, useSdf);
  float alpha = clamp(mix(baseAlpha, 0.95, foamMask * 0.64), 0.22, 0.98);
  gl_FragColor = vec4(waterCol, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const WATERFALL_VERTEX_SHADER = `
varying vec2 vUv;
void main() {
  vUv = uv;
  vec4 mvPos = vec4(position, 1.0);
  #ifdef USE_INSTANCING
    mvPos = instanceMatrix * mvPos;
  #endif
  gl_Position = projectionMatrix * modelViewMatrix * mvPos;
}
`;

const WATERFALL_FRAGMENT_SHADER = `
uniform float uTime;
uniform vec3 uWaterColor;
uniform vec3 uFoamColor;
varying vec2 vUv;

void main() {
  vec2 d = (vUv - 0.5) * 2.0;
  float r = length(d);
  float angle = atan(d.y, d.x);
  // Animated concentric coastal surf ring around distant sea-stack bases (zero hard disc edges)
  float ripple = sin(angle * 7.0 + uTime * 1.15) * 0.045 + cos(angle * 11.0 - uTime * 0.85) * 0.025;
  float rWob = r + ripple;
  float innerFade = smoothstep(0.46, 0.6, rWob);
  float outerFade = 1.0 - smoothstep(0.74, 0.96, rWob);
  float ringMask = innerFade * outerFade;
  float waveA = 0.5 + 0.5 * sin(rWob * 24.0 - uTime * 2.1 + angle * 2.0);
  float waveB = 0.5 + 0.5 * cos(rWob * 16.0 - uTime * 1.45 - angle * 3.0);
  float foamBand = smoothstep(0.36, 0.86, waveA * 0.55 + waveB * 0.45 + (1.0 - smoothstep(0.42, 0.72, rWob)) * 0.35);
  vec3 col = mix(uWaterColor, uFoamColor, foamBand * 0.82);
  float alpha = ringMask * (0.36 + foamBand * 0.48);
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Build a plane geometry whose vertex density is radially concentrated near the central
 * island coastline (~2.6x finer coastal wave resolution) while spanning the full ocean horizon.
 */
export function buildRadialConcentratedOceanGeometry(
  span: number,
  segments: number,
): THREE.PlaneGeometry {
  const safeSpan = Number.isFinite(span) && span > 0 ? span : BASE_OCEAN_SPAN;
  const safeSegs = Math.max(8, Math.min(192, Math.floor(Number.isFinite(segments) ? segments : 96)));
  const geo = new THREE.PlaneGeometry(safeSpan, safeSpan, safeSegs, safeSegs);
  const pos = geo.getAttribute("position");
  const half = safeSpan * 0.5;
  if (pos instanceof THREE.BufferAttribute && half > 0) {
    for (let i = 0; i < pos.count; i++) {
      const nx = pos.getX(i) / half;
      const ny = pos.getY(i) / half;
      const warpX = Math.sign(nx) * (0.38 * Math.abs(nx) + 0.62 * Math.pow(Math.abs(nx), 2.15));
      const warpY = Math.sign(ny) * (0.38 * Math.abs(ny) + 0.62 * Math.pow(Math.abs(ny), 2.15));
      pos.setXY(i, warpX * half, warpY * half);
    }
    pos.needsUpdate = true;
    geo.computeBoundingSphere();
  }
  return geo;
}

function createFallbackShorelineTexture(): THREE.DataTexture {
  const data = new Uint8Array([255, 255, 255, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** Construct the custom GLSL stylized ocean ShaderMaterial. */
export function createOceanShaderMaterial(
  sunDir: THREE.Vector3,
): THREE.ShaderMaterial {
  const fallbackShoreTex = createFallbackShorelineTexture();
  const mat = new THREE.ShaderMaterial({
    vertexShader: OCEAN_VERTEX_SHADER,
    fragmentShader: OCEAN_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uWaveAmp: { value: 1.0 },
      uWaveSpeed: { value: 1.0 },
      uSunDir: { value: sunDir.clone().normalize() },
      uWindVec: { value: new THREE.Vector2(1.8, 0.8) },
      uIslandCenter: {
        value: new THREE.Vector2(DEFAULT_ISLAND_CENTER.x, DEFAULT_ISLAND_CENTER.z),
      },
      uIslandScale: { value: 1.0 },
      uShallowColor: { value: new THREE.Color(0x1ed8d4) },
      uMidColor: { value: new THREE.Color(0x0c88ba) },
      uDeepColor: { value: new THREE.Color(0x0a3d80) },
      uFoamColor: { value: new THREE.Color(0xefffff) },
      uFogColor: { value: new THREE.Color(FOG_COLOR_HEX) },
      uSkyZenith: { value: new THREE.Color(0x1a72d4) },
      uSkyHorizon: { value: new THREE.Color(0xffe9c4) },
      uSunColor: { value: new THREE.Color(0xffe6be) },
      uFogDensity: { value: DUEL_FOG_DENSITY },
      uShoreTex: { value: fallbackShoreTex },
      uWorldOrigin: { value: new THREE.Vector2(0, 0) },
      uWorldSpan: {
        value: new THREE.Vector2(DEFAULT_WORLD_SPAN_X, DEFAULT_WORLD_SPAN_Z),
      },
      uHasShoreTex: { value: 0.0 },
      uCloudShadowStrength: { value: 0.24 },
      uAuroraFactor: { value: 0.0 },
      uSurfaceWetness: { value: 0.0 },
    },
  });
  mat.addEventListener("dispose", () => {
    fallbackShoreTex.dispose();
  });
  return mat;
}

/**
 * Sculpt a cumulus puff geometry with flattened cloud base and subtle organic billowing lobes
 * so drifting 3D clouds read as sunlit painterly clusters rather than bare stretched spheres.
 */
function buildSculptedCloudPuffGeometry(): THREE.SphereGeometry {
  const geo = new THREE.SphereGeometry(1.0, 12, 9);
  const pos = geo.getAttribute("position");
  if (pos instanceof THREE.BufferAttribute) {
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      // Soften cloud underside billowing so cumulus banks read painterly rather than flat-bottomed
      if (y < 0) {
        const billow = 1.0 + 0.06 * Math.cos(x * 2.9 - z * 3.1);
        y *= 0.72 * billow;
      } else {
        const lobe = 1.0 + 0.09 * Math.sin(x * 3.4 + z * 2.7);
        x *= lobe;
        z *= lobe;
        y *= 1.06;
      }
      pos.setXYZ(i, x, y, z);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  }
  return geo;
}

/**
 * Build a monumental coastal rock sea-arch geometry (exact homage to Reference Plate 02's
 * right-side stone arch framing distant sea-stacks and turquoise ocean).
 */
function buildSculptedSeaArchGeometry(): THREE.BufferGeometry {
  const geo = new THREE.TorusGeometry(1.0, 0.34, 8, 18, Math.PI);
  const pos = geo.getAttribute("position");
  const colors = new Float32Array((pos?.count ?? 0) * 3);
  if (pos instanceof THREE.BufferAttribute) {
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const n = 1.0 + 0.16 * Math.sin(x * 3.1 + y * 2.3) + 0.09 * Math.cos(z * 4.5 - x * 2.7);
      // Broaden arch legs as they plunge into ocean water and flatten the upper span gently
      const legFlare = y < 0.35 ? 1.0 + (0.35 - y) * 0.95 : 1.0;
      x *= 1.38 * n;
      y *= 1.18 * (y > 0.72 ? 0.92 : 1.0);
      z *= 1.55 * n * legFlare;
      pos.setXYZ(i, x, y, z);
      const normY = clamp01(y / 1.25);
      const tTop = clamp01((normY - 0.65) / 0.35);
      const strataBand = 0.88 + 0.14 * Math.sin(normY * 22.0 + Math.cos(x * 3.0) * 0.8);
      const cr = (0.38 + (0.86 - 0.38) * clamp01(normY * 1.4) + (0.58 - 0.86) * tTop) * strataBand;
      const cg = (0.42 + (0.78 - 0.42) * clamp01(normY * 1.4) + (0.72 - 0.78) * tTop) * strataBand;
      const cb = (0.48 + (0.70 - 0.48) * clamp01(normY * 1.4) + (0.56 - 0.70) * tTop) * strataBand;
      colors[i * 3] = Math.min(1, cr);
      colors[i * 3 + 1] = Math.min(1, cg);
      colors[i * 3 + 2] = Math.min(1, cb);
    }
    pos.needsUpdate = true;
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  }
  return geo;
}

/**
 * Create a cached painterly stratified rock texture for distant coastal sea-stacks
 * (safe in headless Node Vitest via document guard).
 */
function createIsletRockStrataTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") {
    return null;
  }
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return null;
  }

  // Neutral cool-stone luminance gradient so each biome's isletRockColor cleanly drives rock hue
  const grad = ctx.createLinearGradient(0, 0, 0, size);
  grad.addColorStop(0.0, "#e2e4e6");
  grad.addColorStop(0.24, "#d0d3d6");
  grad.addColorStop(0.68, "#b4b8be");
  grad.addColorStop(0.86, "#848a92");
  grad.addColorStop(1.0, "#5a626b");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Layered neutral sedimentary strata bands with subtle undulation
  let seed = 1337;
  const rand = (): number => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let b = 0; b < 22; b++) {
    const by = (b / 22) * size;
    const bh = 4 + rand() * 10;
    const s = b > 17 ? Math.floor(86 + rand() * 34) : Math.floor(172 + rand() * 58);
    ctx.fillStyle = `rgba(${s},${s},${s},${(0.18 + rand() * 0.22).toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(0, by);
    for (let x = 0; x <= size; x += 16) {
      ctx.lineTo(x, by + Math.sin((x / size) * Math.PI * 2 + b * 0.9) * (2.5 + rand() * 1.5));
    }
    ctx.lineTo(size, by + bh);
    ctx.lineTo(0, by + bh);
    ctx.closePath();
    ctx.fill();
  }

  // Soft vertical erosion cracks and painterly stone mottling
  for (let c = 0; c < 34; c++) {
    const cx = rand() * size;
    const cy = rand() * size * 0.9;
    const ch = 18 + rand() * 58;
    ctx.strokeStyle = `rgba(52,56,62,${(0.08 + rand() * 0.14).toFixed(3)})`;
    ctx.lineWidth = 1.0 + rand() * 1.6;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + (rand() - 0.5) * 6, cy + ch * 0.5);
    ctx.lineTo(cx + (rand() - 0.5) * 8, cy + ch);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 1.5);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Create a crisp woven canvas sail emblem texture (Vanguard crimson-gold stripe or
 * Ironback dark-iron chevron) for distant horizon naval vessels.
 */
function createHorizonSailTexture(isIronback: boolean): THREE.CanvasTexture | null {
  if (typeof document === "undefined") {
    return null;
  }
  const w = 128;
  const h = 128;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return null;
  }

  // Warm sun-bleached canvas cloth or dark armored Ironback sailcloth
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  if (isIronback) {
    bg.addColorStop(0, "#3a353b");
    bg.addColorStop(0.55, "#28242b");
    bg.addColorStop(1, "#1e1b22");
  } else {
    bg.addColorStop(0, "#f7eed8");
    bg.addColorStop(0.6, "#ead8b6");
    bg.addColorStop(1, "#d5bc92");
  }
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle horizontal cloth seam stitching
  ctx.strokeStyle = isIronback
    ? "rgba(255,255,255,0.06)"
    : "rgba(92,68,42,0.12)";
  ctx.lineWidth = 1.5;
  for (let y = 24; y < h; y += 26) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  if (isIronback) {
    // Crimson-amber Ironback blockade chevron insignia
    ctx.fillStyle = "#b91c1c";
    ctx.beginPath();
    ctx.moveTo(22, 34);
    ctx.lineTo(64, 58);
    ctx.lineTo(106, 34);
    ctx.lineTo(106, 52);
    ctx.lineTo(64, 78);
    ctx.lineTo(22, 52);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(32, 74);
    ctx.lineTo(64, 94);
    ctx.lineTo(96, 74);
    ctx.stroke();
  } else {
    // Vanguard crimson horizontal band + golden compass star
    ctx.fillStyle = "#9f2b2b";
    ctx.fillRect(0, 22, w, 16);
    ctx.fillStyle = "#d99b26";
    ctx.fillRect(0, 40, w, 4);

    ctx.fillStyle = "#b87a1c";
    ctx.beginPath();
    ctx.arc(64, 78, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#f7eed8";
    ctx.beginPath();
    ctx.arc(64, 78, 9, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Sculpt a curved wooden boat hull geometry with zero BoxGeometry (pinched bow & stern keel).
 */
function buildSculptedShipHullGeometry(): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(1.15, 0.72, 6.4, 12, 5, false);
  geo.rotateX(Math.PI * 0.5);
  const pos = geo.getAttribute("position");
  if (pos instanceof THREE.BufferAttribute) {
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      const z = pos.getZ(i);
      const t = clamp(z / 3.2, -1, 1);
      // Taper cleanly to a pointed prow (+Z) and slightly fuller curved stern (-Z)
      const bowPinch = t > 0 ? Math.pow(1 - t * 0.94, 0.72) : Math.pow(1 + t * 0.68, 0.65);
      x *= 1.32 * Math.max(0.08, bowPinch);
      // Flatten upper deck & raise curved prow sheer
      const sheer = t * t * 0.44 + (t > 0 ? t * 0.24 : 0);
      y = (y > 0 ? y * 0.42 : y * 0.92) + sheer;
      pos.setXYZ(i, x, y, z);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  }
  return geo;
}

/**
 * Build a gently wind-billowed curved canvas sail geometry.
 */
function buildBillowedSailGeometry(): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(4.2, 4.5, 6, 5);
  const pos = geo.getAttribute("position");
  if (pos instanceof THREE.BufferAttribute) {
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const u = (x / 4.2) + 0.5;
      const v = (y / 4.5) + 0.5;
      // Smooth wind-filled belly pushing forward along +Z
      const belly = Math.sin(clamp01(u) * Math.PI) * Math.sin(clamp01(v) * Math.PI) * 0.88;
      // Slight trapezoidal taper toward the upper yardarm
      const topTaper = 1.0 - clamp01(v) * 0.16;
      pos.setXYZ(i, x * topTaper, y, belly);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  }
  return geo;
}

/**
 * Create a soft feathered V-wake alpha texture for horizon sailing vessels.
 */
function createShipWakeTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") {
    return null;
  }
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.clearRect(0, 0, 64, 128);
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0.0, "rgba(238,248,252,0.52)");
  grad.addColorStop(0.45, "rgba(225,244,250,0.24)");
  grad.addColorStop(1.0, "rgba(225,244,250,0.0)");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(26, 0);
  ctx.lineTo(38, 0);
  ctx.lineTo(62, 126);
  ctx.lineTo(48, 126);
  ctx.lineTo(32, 34);
  ctx.lineTo(16, 126);
  ctx.lineTo(2, 126);
  ctx.closePath();
  ctx.fill();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createAirshipEnvelopeTexture(
  isIronback: boolean,
): THREE.CanvasTexture | null {
  if (typeof document === "undefined") {
    return null;
  }
  const w = 128;
  const h = 128;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const stripes = 8;
  const stripeW = w / stripes;
  for (let i = 0; i < stripes; i++) {
    const even = i % 2 === 0;
    ctx.fillStyle = isIronback
      ? even
        ? "#353945"
        : "#6e2329"
      : even
        ? "#f4e7c6"
        : "#1e6e58";
    ctx.fillRect(i * stripeW, 0, stripeW + 1, h);
    ctx.fillStyle = "rgba(18, 22, 30, 0.24)";
    ctx.fillRect(i * stripeW, 0, 1.5, h);
  }
  ctx.fillStyle = isIronback ? "#9a6b32" : "#d4a14e";
  ctx.fillRect(0, h * 0.46, w, h * 0.08);
  ctx.fillStyle = "rgba(255, 240, 196, 0.42)";
  ctx.fillRect(0, h * 0.46, w, 2);
  ctx.fillStyle = isIronback ? "#7c5224" : "#b58536";
  ctx.fillRect(0, h * 0.22, w, h * 0.035);
  ctx.fillRect(0, h * 0.74, w, h * 0.035);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function buildSculptedAirshipEnvelopeGeometry(): THREE.BufferGeometry {
  const pts = [
    new THREE.Vector2(0.01, -4.6),
    new THREE.Vector2(0.55, -4.15),
    new THREE.Vector2(1.18, -3.1),
    new THREE.Vector2(1.66, -1.6),
    new THREE.Vector2(1.92, 0.0),
    new THREE.Vector2(1.86, 1.55),
    new THREE.Vector2(1.48, 2.95),
    new THREE.Vector2(0.84, 3.92),
    new THREE.Vector2(0.24, 4.42),
    new THREE.Vector2(0.01, 4.58),
  ];
  const geo = new THREE.LatheGeometry(pts, 18);
  geo.rotateX(Math.PI * 0.5);
  geo.computeVertexNormals();
  return geo;
}

interface HorizonVessel {
  group: THREE.Group;
  sailMesh: THREE.Mesh;
  pennantMesh: THREE.Mesh;
  lanternMat: THREE.MeshBasicMaterial;
  angle: number;
  orbitSpeed: number;
  distRatio: number;
  dist: number;
  bobPhase: number;
  scale: number;
}

interface HorizonAirship {
  group: THREE.Group;
  propellerGroup: THREE.Group;
  pennantMesh: THREE.Mesh;
  searchlightPivot: THREE.Group;
  searchlightMat: THREE.MeshBasicMaterial;
  lanternMat: THREE.MeshBasicMaterial;
  angle: number;
  orbitSpeed: number;
  distRatio: number;
  dist: number;
  baseY: number;
  bobPhase: number;
  scale: number;
}

interface CoastalBuoy {
  group: THREE.Group;
  lanternMat: THREE.MeshBasicMaterial;
  foamMesh: THREE.Mesh;
  angle: number;
  distPad: number;
  phase: number;
}

/**
 * Build a sculpted coastal sea-stack rock formation geometry (terraced coastal islands
 * and mesas with horizontal strata ledges and organic summit plateaus, zero pointed putty cones).
 */
function buildSculptedIsletRockGeometry(): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(0.86, 1.56, 1.78, 24, 14);
  const pos = geo.getAttribute("position");
  const colors = new Float32Array((pos?.count ?? 0) * 3);
  if (pos instanceof THREE.BufferAttribute) {
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i) + 0.06;
      let z = pos.getZ(i);
      const r = Math.hypot(x, z);
      const normY = clamp01((y + 0.83) / 1.78);
      const angle = Math.atan2(z, x);
      // Tiered horizontal strata ledges & broad coastal cliff buttresses
      const strataLedge =
        1.0 +
        0.13 * Math.sin(normY * Math.PI * 4.0) +
        0.05 * Math.cos(normY * Math.PI * 9.0 + angle * 0.5);
      const buttress =
        1.0 +
        0.26 * Math.cos(angle * 3.0 + 0.6) +
        0.12 * Math.sin(angle * 5.0 - normY * 2.2);
      const baseFlare = normY < 0.34 ? 1.0 + (0.34 - normY) * 0.72 : 1.0;
      if (r > 1e-4) {
        x *= buttress * strataLedge * baseFlare;
        z *= buttress * strataLedge * baseFlare * 0.92;
      }
      // Gentle organic terraced summit plateau instead of a spiked cone
      if (normY > 0.84) {
        const flatT = (normY - 0.84) / 0.16;
        y = y - flatT * 0.05 + Math.sin(angle * 2.0 + 0.5) * 0.06 + Math.cos(angle * 3.0 - 0.3) * 0.04;
      }
      pos.setXYZ(i, x, y, z);

      // Neutral luminance rock strata so each biome's isletRockColor cleanly drives cliff hue
      const strataBand = 0.84 + 0.18 * Math.sin(normY * 24.0 + angle * 1.1);
      const tMid = clamp01((normY - 0.12) / 0.34);
      const tTop = clamp01((normY - 0.84) / 0.16);
      const lum = (0.34 + (0.94 - 0.34) * tMid) * strataBand;
      const wetCool = normY < 0.20 ? (0.20 - normY) / 0.20 : 0;
      let cr = lum * (1.0 - wetCool * 0.14);
      let cg = lum * (1.0 - wetCool * 0.04);
      let cb = lum * (1.0 + wetCool * 0.10);
      // Subtle mossy cap tint only on flat summit rim
      cr = cr + (0.68 - cr) * tTop * 0.55;
      cg = cg + (0.86 - cg) * tTop * 0.55;
      cb = cb + (0.66 - cb) * tTop * 0.55;
      colors[i * 3] = Math.min(1, cr);
      colors[i * 3 + 1] = Math.min(1, cg);
      colors[i * 3 + 2] = Math.min(1, cb);
    }
    pos.needsUpdate = true;
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  }
  return geo;
}

/** Build a merged 1-draw-call crisp tiered windswept coastal conifer grove (zero pillow blobs). */
function buildSculptedIsletPineGeometry(): THREE.BufferGeometry {
  const parts: Array<{ pos: Float32Array; col: Float32Array }> = [];
  const trunkSpecs: ReadonlyArray<{ ox: number; oz: number; h: number; rBot: number }> = [
    { ox: -0.22, oz: 0.10, h: 1.05, rBot: 0.15 },
    { ox: 0.34, oz: -0.18, h: 0.86, rBot: 0.13 },
  ];
  for (const tr of trunkSpecs) {
    const trunkRaw = new THREE.CylinderGeometry(tr.rBot * 0.55, tr.rBot, tr.h, 7, 1);
    const trunk = trunkRaw.toNonIndexed();
    trunkRaw.dispose();
    const tPosAttr = trunk.getAttribute("position");
    const tPos = new Float32Array(tPosAttr.count * 3);
    const tCol = new Float32Array(tPosAttr.count * 3);
    for (let i = 0; i < tPosAttr.count; i++) {
      const ty = tPosAttr.getY(i) + tr.h * 0.42;
      tPos[i * 3] = tPosAttr.getX(i) + tr.ox + (ty > 0.35 ? (ty - 0.35) * 0.16 : 0);
      tPos[i * 3 + 1] = ty;
      tPos[i * 3 + 2] = tPosAttr.getZ(i) + tr.oz;
      tCol[i * 3] = 0.36;
      tCol[i * 3 + 1] = 0.24;
      tCol[i * 3 + 2] = 0.15;
    }
    trunk.dispose();
    parts.push({ pos: tPos, col: tCol });
  }

  const boughs: ReadonlyArray<{
    ox: number;
    oy: number;
    oz: number;
    r: number;
    h: number;
    tierIdx: number;
  }> = [
    // Primary wind-sculpted conifer
    { ox: -0.20, oy: 0.90, oz: 0.10, r: 0.78, h: 0.68, tierIdx: 0 },
    { ox: -0.14, oy: 1.32, oz: 0.08, r: 0.62, h: 0.64, tierIdx: 1 },
    { ox: -0.08, oy: 1.72, oz: 0.06, r: 0.46, h: 0.60, tierIdx: 2 },
    // Companion smaller coastal pine offsetting silhouette
    { ox: 0.36, oy: 0.76, oz: -0.18, r: 0.58, h: 0.56, tierIdx: 3 },
    { ox: 0.40, oy: 1.12, oz: -0.20, r: 0.42, h: 0.52, tierIdx: 4 },
  ];
  for (const bough of boughs) {
    const coneRaw = new THREE.ConeGeometry(bough.r, bough.h, 10, 2);
    const cone = coneRaw.toNonIndexed();
    coneRaw.dispose();
    const pAttr = cone.getAttribute("position");
    const pPos = new Float32Array(pAttr.count * 3);
    const pCol = new Float32Array(pAttr.count * 3);
    for (let i = 0; i < pAttr.count; i++) {
      const vx = pAttr.getX(i);
      const vy = pAttr.getY(i);
      const vz = pAttr.getZ(i);
      const angle = Math.atan2(vz, vx);
      const normY = clamp01(vy / Math.max(0.05, bough.h) + 0.5);
      // Serrated wavy conifer bough hem strongest along lower skirt
      const hemWeight = 1.0 - normY * 0.75;
      const scallop =
        1.0 +
        (0.22 * Math.sin(angle * 5.0 + bough.tierIdx * 1.4) +
          0.10 * Math.cos(angle * 7.0 - bough.tierIdx * 0.9)) *
          hemWeight;
      const droop = -0.09 * Math.abs(Math.sin(angle * 5.0 + bough.tierIdx * 1.4)) * hemWeight;
      pPos[i * 3] = vx * scallop + bough.ox + normY * 0.08;
      pPos[i * 3 + 1] = vy + bough.oy + droop;
      pPos[i * 3 + 2] = vz * scallop + bough.oz;
      // Deep cool-emerald undersides (0.28..0.44) -> bright sunlit upper tips (0.96..1.14)
      const tipT = clamp01(normY * 0.9 + (bough.tierIdx === 2 || bough.tierIdx === 4 ? 0.14 : 0));
      pCol[i * 3] = 0.28 + (0.96 - 0.28) * tipT;
      pCol[i * 3 + 1] = 0.44 + (1.14 - 0.44) * tipT;
      pCol[i * 3 + 2] = 0.36 + (0.86 - 0.36) * tipT;
    }
    cone.dispose();
    parts.push({ pos: pPos, col: pCol });
  }

  let totalFloats = 0;
  for (const part of parts) {
    totalFloats += part.pos.length;
  }
  const mergedPos = new Float32Array(totalFloats);
  const mergedCol = new Float32Array(totalFloats);
  let cursor = 0;
  for (const part of parts) {
    mergedPos.set(part.pos, cursor);
    mergedCol.set(part.col, cursor);
    cursor += part.pos.length;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(mergedPos, 3));
  merged.setAttribute("color", new THREE.BufferAttribute(mergedCol, 3));
  merged.computeVertexNormals();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Bake luminous sunlit top-to-airy-sky-bounce underside vertex colors onto cloud puff geometry
 * so clouds read fluffy and sunlit rather than dark storm-grey beneath directional shadows.
 */
export function bakeCloudPuffVertexColors(
  geometry: THREE.SphereGeometry,
  highlightHex: number,
  shadowHex: number,
): void {
  const posAttr = geometry.getAttribute("position");
  const count = posAttr.count;
  const warmCreamLift = new THREE.Color(0xfffaf0);
  const airySkyBounce = new THREE.Color(0xb6d6f5);
  const topColor = new THREE.Color(highlightHex).lerp(warmCreamLift, 0.25);
  const bottomColor = new THREE.Color(shadowHex).lerp(airySkyBounce, 0.58);
  const blended = new THREE.Color();

  let colorAttr = geometry.getAttribute("color");
  if (!(colorAttr instanceof THREE.BufferAttribute) || colorAttr.count !== count) {
    colorAttr = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    geometry.setAttribute("color", colorAttr);
  }

  for (let i = 0; i < count; i++) {
    const ny = posAttr.getY(i);
    const t = clamp01((ny + 1.0) * 0.5);
    const smoothT = t * t * (3.0 - 2.0 * t);
    const stylizedT = Math.pow(Math.max(smoothT, 0.001), 0.78);
    blended.copy(bottomColor).lerp(topColor, stylizedT);
    colorAttr.setXYZ(i, blended.r, blended.g, blended.b);
  }
  colorAttr.needsUpdate = true;
}

/** Construct the shared stylized cloud material with soft sky-scatter emissive bounce. */
export function createCloudMaterial(
  cloudShadowHex: number,
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xfff6e5,
    vertexColors: true,
    emissive: new THREE.Color(cloudShadowHex).lerp(new THREE.Color(0xa6bfd9), 0.45),
    emissiveIntensity: 0.34,
    roughness: 0.94,
    metalness: 0.0,
  });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
varying float vCloudLocalY;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
vCloudLocalY = clamp(position.y * 0.55 + 0.5, 0.0, 1.0);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying float vCloudLocalY;`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
vec3 cShadow = vec3(0.62, 0.72, 0.84);
vec3 cSun = vec3(1.0, 0.95, 0.86);
diffuseColor.rgb *= mix(cShadow, cSun, smoothstep(0.08, 0.88, vCloudLocalY));`,
      );
  };
  mat.customProgramCacheKey = () => "critter_painterly_cumulus_v1";
  return mat;
}

const PAINTERLY_CLOUD_CARD_VERTEX_SHADER = `
attribute float aCloudSeed;
varying vec2 vUv;
varying float vSeed;
varying float vViewDist;

void main() {
  vUv = uv;
  vSeed = aCloudSeed;

  // Camera-facing billboard extracted directly from viewMatrix (zero gimbal flip)
  vec3 worldCenter = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  float sx = length(instanceMatrix[0].xyz);
  float sy = length(instanceMatrix[1].xyz);
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 worldPos = worldCenter + camRight * (position.x * sx) + camUp * (position.y * sy);

  vec4 mvPosition = viewMatrix * vec4(worldPos, 1.0);
  vViewDist = length(mvPosition.xyz);
  gl_Position = projectionMatrix * mvPosition;
}
`;

const PAINTERLY_CLOUD_CARD_FRAGMENT_SHADER = `
uniform float uTime;
uniform vec3 uHighlightColor;
uniform vec3 uShadowColor;
uniform vec3 uSunRimColor;
uniform vec3 uHorizonColor;
uniform float uOpacity;

varying vec2 vUv;
varying float vSeed;
varying float vViewDist;

float ccHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float ccNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = ccHash(i);
  float b = ccHash(i + vec2(1.0, 0.0));
  float c = ccHash(i + vec2(0.0, 1.0));
  float d = ccHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float ccFbm(vec2 p) {
  float v = 0.0;
  float amp = 0.52;
  for (int i = 0; i < 3; i++) {
    v += ccNoise(p) * amp;
    p = p * 2.07 + vec2(4.3, 1.9);
    amp *= 0.48;
  }
  return v;
}

float ccLobe(vec2 p, vec2 c, vec2 r) {
  vec2 d = (p - c) / max(vec2(0.05), r);
  float dist2 = dot(d, d);
  return max(0.0, 1.0 - dist2);
}

void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  float s = vSeed * 6.2831853;
  float j1 = sin(s) * 0.14;
  float j2 = cos(s * 1.7) * 0.12;
  float j3 = sin(s * 2.3 + 1.1) * 0.10;

  // Soft painterly 8-lobe billowing cumulus silhouette with soft billowy underside
  float lobes = 0.0;
  lobes = max(lobes, ccLobe(p, vec2(-0.02 + j1 * 0.5, 0.14 + abs(j2) * 0.4), vec2(0.46, 0.48)));
  lobes = max(lobes, ccLobe(p, vec2(-0.36 + j2 * 0.4, 0.0 + j3 * 0.25), vec2(0.39, 0.36)));
  lobes = max(lobes, ccLobe(p, vec2(0.36 + j3 * 0.5, 0.02 + j1 * 0.22), vec2(0.41, 0.38)));
  lobes = max(lobes, ccLobe(p, vec2(-0.58, -0.10), vec2(0.28, 0.24)));
  lobes = max(lobes, ccLobe(p, vec2(0.58, -0.10), vec2(0.30, 0.25)));
  lobes = max(lobes, ccLobe(p, vec2(0.18 + j1 * 0.3, 0.28), vec2(0.30, 0.30)));
  lobes = max(lobes, ccLobe(p, vec2(-0.24, -0.26), vec2(0.36, 0.34)));
  lobes = max(lobes, ccLobe(p, vec2(0.26, -0.24), vec2(0.38, 0.34)));

  vec2 nUv = p * 2.35 + vec2(vSeed * 13.7 + uTime * 0.015, vSeed * 5.3);
  float fbm = ccFbm(nUv);
  float baseWave = -0.80 + (fbm - 0.5) * 0.36 + sin(p.x * 4.5 + s) * 0.12;
  float baseSoft = smoothstep(baseWave, baseWave + 0.54, p.y);
  float density = lobes * baseSoft + (fbm - 0.46) * 0.52 * smoothstep(0.02, 0.40, lobes);

  // Guaranteed smooth quad-edge vignette so card borders never clip
  float edgeX = smoothstep(0.0, 0.16, vUv.x) * (1.0 - smoothstep(0.84, 1.0, vUv.x));
  float edgeY = smoothstep(0.0, 0.16, vUv.y) * (1.0 - smoothstep(0.84, 1.0, vUv.y));
  float edgeMask = edgeX * edgeY;

  // Smooth near-camera mist dissolve so aiming or shot-cam cameras never white out inside a cloud bank
  float nearFade = smoothstep(18.0, 44.0, vViewDist);

  float alpha = smoothstep(0.10, 0.56, density) * edgeMask * nearFade * uOpacity;
  if (alpha < 0.01) discard;

  // Painterly backlit sunlit cumulus crown -> warm peach/sky-lavender soft base
  float upShade = clamp(p.y * 0.68 + 0.52 + (fbm - 0.5) * 0.34, 0.0, 1.0);
  float coreShade = smoothstep(0.18, 0.78, density);
  vec3 col = mix(uShadowColor, uHighlightColor, smoothstep(0.12, 0.84, upShade * 0.78 + coreShade * 0.26));

  float sunLift = pow(max(1e-4, clamp(upShade + 0.12, 0.0, 1.0)), 1.6);
  float rimFactor = (1.0 - smoothstep(0.35, 0.86, density)) * smoothstep(0.55, 0.96, sunLift);
  col += uSunRimColor * rimFactor * 0.28;

  // Gentle aerial-perspective haze toward far horizon so distant banks stay luminous cream
  float haze = smoothstep(85.0, 265.0, vViewDist) * 0.26;
  col = mix(col, uHorizonColor, haze);

  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function createPainterlyCloudCardMaterial(
  atm: ThemeAtmosphere,
): THREE.ShaderMaterial {
  const mat = new THREE.ShaderMaterial({
    vertexShader: PAINTERLY_CLOUD_CARD_VERTEX_SHADER,
    fragmentShader: PAINTERLY_CLOUD_CARD_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    uniforms: {
      uTime: { value: 0 },
      uHighlightColor: { value: new THREE.Color(atm.cloudHighlight).lerp(new THREE.Color(0xfffaf0), 0.32) },
      uShadowColor: { value: new THREE.Color(atm.cloudShadow).lerp(new THREE.Color(0xb8d4f0), 0.42) },
      uSunRimColor: { value: new THREE.Color(atm.sunHaloColor) },
      uHorizonColor: { value: new THREE.Color(atm.skyHorizon) },
      uOpacity: { value: 0.84 },
    },
  });
  mat.userData.excludeFromGtao = true;
  return mat;
}

/** Smoothly tint cloud albedo and sky-bounce emissive across Round 1-5 and Final Flood storm. */
export function applyCloudAtmosphereToMaterial(
  cloudMat: THREE.MeshStandardMaterial,
  cloudShadowHex: number,
  roundProgress: number,
  floodIntensity: number,
  scratchColor: THREE.Color = new THREE.Color(),
): void {
  const rp = clamp01(Number.isFinite(roundProgress) ? roundProgress : 0);
  const flood = clamp01(Number.isFinite(floodIntensity) ? floodIntensity : 0);

  blendThemeRoundColor(
    cloudMat.color,
    scratchColor,
    0xffffff,
    CLOUD_AFTERNOON_TINT,
    CLOUD_SUNSET_TINT,
    rp,
  ).lerp(CLOUD_STORM_TINT, flood * 0.62);

  const phaseWeight = rp <= 0.5 ? rp * 2 : (rp - 0.5) * 2;
  cloudMat.emissive.setHex(cloudShadowHex).lerp(CLOUD_SKY_BOUNCE_TINT, 0.55);
  if (rp <= 0.5) {
    cloudMat.emissive.lerp(CLOUD_EMISSIVE_AFTERNOON, phaseWeight * 0.42);
  } else {
    scratchColor.copy(cloudMat.emissive).lerp(CLOUD_EMISSIVE_AFTERNOON, 0.42);
    cloudMat.emissive
      .copy(scratchColor)
      .lerp(CLOUD_EMISSIVE_SUNSET, phaseWeight * 0.58);
  }
  cloudMat.emissive.lerp(CLOUD_EMISSIVE_STORM, flood * 0.72);
  cloudMat.emissiveIntensity = clamp(0.28 - rp * 0.05 - flood * 0.13, 0.08, 0.32);
}

/**
 * Sunlit floating sky-island Three.js scene with theme-tailored atmospheres, procedural
 * PMREM sky-ground IBL, focus-snapped 2048x2048 soft shadows, progressive Round 1-5
 * animated cirrus sky dome with glowing sun orb, backlit vertex-colored cloud clusters,
 * multi-tiered distant floating islets, and SDF-hugging custom GLSL stylized ocean with
 * coastal surf foam and churning flood waves.
 */
function presetAllowsSoftwareShadows(
  quality: GraphicsQuality,
  presetShadowsEnabled: boolean,
  isSoftwareGl: boolean,
): boolean {
  if (!presetShadowsEnabled) {
    return false;
  }
  return !isSoftwareGl || quality === "high" || quality === "ultra";
}

function detectSoftwareWebGl(): boolean {
  if (typeof document === "undefined") {
    return false;
  }
  try {
    const probeCanvas = document.createElement("canvas");
    const gl =
      probeCanvas.getContext("webgl2") ?? probeCanvas.getContext("webgl");
    if (!gl) {
      return false;
    }
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

function shouldPreserveDrawingBuffer(explicit?: boolean): boolean {
  if (explicit === true) {
    return true;
  }
  if (typeof window === "undefined" || !window.location?.search) {
    return false;
  }
  try {
    const params = new URLSearchParams(window.location.search);
    return (
      params.get("preserveBuffer") === "1" ||
      params.get("preserveDrawingBuffer") === "1"
    );
  } catch {
    return false;
  }
}

export class WorldScene {
  public readonly scene: THREE.Scene;
  public readonly renderer: THREE.WebGLRenderer;
  public readonly isSoftwareGl: boolean;

  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly lobbyHeroKeyLight: THREE.PointLight;
  private readonly lobbyHeroRimLight: THREE.PointLight;
  private readonly skyDome: THREE.Mesh;
  private readonly skyMat: THREE.ShaderMaterial;
  private readonly sunOrbGroup: THREE.Group;
  private readonly sunCoronaMesh: THREE.Mesh;
  private readonly sunCoronaMat: THREE.ShaderMaterial;
  private readonly sunCoreMat: THREE.MeshBasicMaterial;
  private readonly sunHaloMat: THREE.MeshBasicMaterial;
  private readonly currentSunDir = new THREE.Vector3(1.25, 1.65, 0.95).normalize();
  private readonly windVec = new THREE.Vector2(1.8, 0.8);
  private readonly cloudsRoot: THREE.Group;
  private readonly clouds: CloudCluster[] = [];
  private cloudInstancedMesh!: THREE.InstancedMesh;
  private readonly cloudDummy = new THREE.Object3D();
  private readonly cloudPuffGeo: THREE.SphereGeometry;
  private readonly cloudMat: THREE.MeshStandardMaterial;
  private readonly cloudCardGeo: THREE.PlaneGeometry;
  private readonly cloudCardMat: THREE.ShaderMaterial;
  private readonly distantIsletsRoot: THREE.Group;
  private readonly distantIslets: DistantIslet[] = [];
  private readonly horizonFleetRoot: THREE.Group;
  private readonly horizonVessels: HorizonVessel[] = [];
  private readonly horizonAirshipsRoot: THREE.Group;
  private readonly horizonAirships: HorizonAirship[] = [];
  private readonly horizonTextures: THREE.CanvasTexture[] = [];
  private readonly coastalBuoysRoot: THREE.Group;
  private readonly coastalBuoys: CoastalBuoy[] = [];
  private isletRockInstanced!: THREE.InstancedMesh;
  private isletGrassInstanced!: THREE.InstancedMesh;
  private isletPineInstanced!: THREE.InstancedMesh;
  private isletWaterfallInstanced!: THREE.InstancedMesh;
  private isletBeaconInstanced!: THREE.InstancedMesh;
  private isletBeaconMat!: THREE.MeshBasicMaterial;
  private readonly isletWaterfallMat: THREE.ShaderMaterial;
  private readonly isletParentDummy = new THREE.Object3D();
  private readonly isletPartDummy = new THREE.Object3D();
  private readonly isletPartMatScratch = new THREE.Matrix4();
  private readonly isletRockTexture: THREE.CanvasTexture | null;
  private readonly isletRockMat: THREE.MeshStandardMaterial;
  private readonly isletGrassMat: THREE.MeshStandardMaterial;
  private readonly isletPineMat: THREE.MeshStandardMaterial;
  private readonly waterGroup: THREE.Group;
  private readonly oceanMesh: THREE.Mesh;
  private readonly oceanMat: THREE.ShaderMaterial;
  private currentOceanSegments: number;
  private readonly appendedToContainer: boolean;

  private readonly islandCenter = DEFAULT_ISLAND_CENTER.clone();
  private readonly lastShadowFocus = DEFAULT_ISLAND_CENTER.clone();
  private sunOffsetOverride: Vec3 | null = null;
  private readonly sunDirScratch = new THREE.Vector3();
  private readonly sunOffsetScratch = new THREE.Vector3();
  private readonly snappedTargetScratch = new THREE.Vector3();
  private readonly atmColorScratch = new THREE.Color();
  private readonly atmFogScratch = new THREE.Color();
  private readonly atmBlendScratch = new THREE.Color();
  private readonly gradeShadowScratch = new THREE.Color();
  private readonly gradeHighlightScratch = new THREE.Color();

  private readonly shoreScratch: ShorelineScratchBuffers = {
    rawR: new Float32Array(SHORELINE_TEX_RES * SHORELINE_TEX_RES),
    rawG: new Float32Array(SHORELINE_TEX_RES * SHORELINE_TEX_RES),
    rawB: new Float32Array(SHORELINE_TEX_RES * SHORELINE_TEX_RES),
    tmpR: new Float32Array(SHORELINE_TEX_RES * SHORELINE_TEX_RES),
    tmpG: new Float32Array(SHORELINE_TEX_RES * SHORELINE_TEX_RES),
    tmpB: new Float32Array(SHORELINE_TEX_RES * SHORELINE_TEX_RES),
    outRgba: new Uint8Array(SHORELINE_TEX_RES * SHORELINE_TEX_RES * 4),
  };

  private readonly postProcessing: PostProcessingPipeline;
  private readonly weatherAndWildlife: WeatherAndWildlifeSystem;
  private readonly backgroundGags: BackgroundGagsSystem;
  private readonly sunBeamsGroup: THREE.Group;
  private readonly sunBeamMat: THREE.ShaderMaterial;
  private lightingMood: LightingMoodId | null = null;
  private lanternGlowIntensity = 0.65;
  private cloudShadowStrength = 0.24;
  private graphicsQuality: GraphicsQuality;
  private currentShadowMapSize: number = SHADOW_MAP_SIZE;
  private effectivePixelRatio = 1;
  private baseFogDensity = DUEL_FOG_DENSITY;
  private fogReliefEnabled = false;
  private viewportWidth = 1280;
  private viewportHeight = 720;
  private activeTheme: ThemeId = "emerald_spire";
  private lastIblKey = "";
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private persistentShoreTex: THREE.DataTexture | null = null;
  private configuredWorldW = DEFAULT_WORLD_SPAN_X;
  private configuredWorldD = DEFAULT_WORLD_SPAN_Z;
  private shadowDirty = true;
  private worldHalf = DEFAULT_WORLD_HALF;
  private duelShadowHalf = computeWorldSceneMetrics(DEFAULT_WORLD_SPAN_X).shadowHalf;
  private worldScale = 1.0;
  private skyScale = 1.0;
  private cloudRadiusScale = 1.0;
  private cloudYOffset = 0;
  private lastElapsedSec = 0;
  private waterLevel = DEFAULT_WATER_LEVEL;
  private targetWaterLevel = DEFAULT_WATER_LEVEL;
  private currentRound = 1;
  private currentMaxRounds = 5;
  private floodIntensity = 0;
  private lobbyDioramaFocus = 0;
  private contextLost = false;
  private onContextRestoredCb: (() => void) | null = null;
  private readonly onContextLostBound: (e: Event) => void;
  private readonly onContextRestoredBound: () => void;

  public constructor(container: HTMLElement, options?: WorldSceneOptions) {
    const initialAtm = getThemeAtmosphere(this.activeTheme);
    this.onContextRestoredCb = options?.onContextRestored ?? null;
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(initialAtm.fogColor, DUEL_FOG_DENSITY);
    this.scene.environmentIntensity = 0.36;

    const isCanvas =
      typeof HTMLCanvasElement !== "undefined" &&
      container instanceof HTMLCanvasElement;

    this.isSoftwareGl = detectSoftwareWebGl();
    const preserveBuffer = shouldPreserveDrawingBuffer(
      options?.preserveDrawingBuffer,
    );

    try {
      this.renderer = new THREE.WebGLRenderer({
        ...(isCanvas ? { canvas: container } : {}),
        antialias: !this.isSoftwareGl,
        preserveDrawingBuffer: preserveBuffer,
        powerPreference: "high-performance",
      });
    } catch (err) {
      if (!isCanvas && typeof document !== "undefined") {
        const notice = document.createElement("div");
        notice.style.cssText =
          "position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#0c1726;color:#e2e8f0;font:600 16px/1.5 system-ui,sans-serif;padding:24px;text-align:center;";
        notice.textContent =
          "Critter Siege requires WebGL hardware or browser 3D acceleration. Please enable WebGL and reload.";
        container.appendChild(notice);
      }
      throw new Error(
        `Unable to initialize WebGLRenderer: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    this.graphicsQuality =
      options?.initialQuality ?? resolveDefaultGraphicsQuality(this.isSoftwareGl);
    const initialPreset = getGraphicsPreset(this.graphicsQuality);
    this.currentShadowMapSize = initialPreset.shadowMapSize;

    const initialShadows =
      presetAllowsSoftwareShadows(this.graphicsQuality, initialPreset.shadowsEnabled, this.isSoftwareGl);
    const initialDpr =
      typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const initialPixelRatio = this.isSoftwareGl
      ? 1
      : Math.min(initialDpr, initialPreset.maxPixelRatio);
    this.effectivePixelRatio = initialPixelRatio;

    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = initialShadows;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.setPixelRatio(initialPixelRatio);

    const width = Math.max(1, container.clientWidth || 1280);
    const height = Math.max(1, container.clientHeight || 720);
    this.viewportWidth = width;
    this.viewportHeight = height;
    this.renderer.setSize(width, height, true);

    if (!isCanvas) {
      this.renderer.domElement.style.display = "block";
      this.renderer.domElement.style.width = "100%";
      this.renderer.domElement.style.height = "100%";
      container.appendChild(this.renderer.domElement);
      this.appendedToContainer = true;
    } else {
      this.appendedToContainer = false;
    }

    this.onContextLostBound = (e: Event) => {
      e.preventDefault();
      this.contextLost = true;
    };
    this.onContextRestoredBound = () => {
      this.contextLost = false;
      this.lastIblKey = "";
      this.applyAtmosphere();
      this.onContextRestoredCb?.();
    };
    this.renderer.domElement.addEventListener(
      "webglcontextlost",
      this.onContextLostBound,
    );
    this.renderer.domElement.addEventListener(
      "webglcontextrestored",
      this.onContextRestoredBound,
    );

    // Theme-tailored hemisphere + warm directional sun (2048x2048 soft shadows) + cool sky fill
    this.hemiLight = new THREE.HemisphereLight(
      initialAtm.hemiSkyColor,
      initialAtm.hemiGroundColor,
      initialAtm.hemiIntensity,
    );
    this.scene.add(this.hemiLight);

    const initialMetrics = computeWorldSceneMetrics(DEFAULT_WORLD_SPAN_X);
    this.sunLight = new THREE.DirectionalLight(
      initialAtm.sunColor,
      initialAtm.sunIntensity,
    );
    const initialSunOffset = this.computeSunOffsetVector(initialAtm);
    this.sunLight.position.copy(this.islandCenter).add(initialSunOffset);
    this.sunLight.target.position.copy(this.islandCenter);
    this.sunLight.castShadow = initialShadows;
    this.sunLight.shadow.mapSize.set(
      this.currentShadowMapSize,
      this.currentShadowMapSize,
    );
    this.sunLight.shadow.camera.near = 4;
    this.sunLight.shadow.camera.far = Math.max(140, initialMetrics.worldSize * 3.2);
    this.sunLight.shadow.camera.left = -initialMetrics.shadowHalf;
    this.sunLight.shadow.camera.right = initialMetrics.shadowHalf;
    this.sunLight.shadow.camera.top = initialMetrics.shadowHalf;
    this.sunLight.shadow.camera.bottom = -initialMetrics.shadowHalf;
    this.updateSunShadowBias();
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.fillLight = new THREE.DirectionalLight(
      initialAtm.fillColor,
      initialAtm.fillIntensity,
    );
    this.fillLight.position.set(
      this.islandCenter.x - this.worldHalf * 1.1,
      Math.max(20, this.worldHalf * 0.9),
      this.islandCenter.z - this.worldHalf * 1.0,
    );
    this.scene.add(this.fillLight);

    // Subtle hero key + cool rim accent lights kept permanently visible (constant light pool; parked at y=-50, intensity=0)
    this.lobbyHeroKeyLight = new THREE.PointLight(0xffe6bd, 0, 12, 1.4);
    this.lobbyHeroKeyLight.visible = true;
    this.lobbyHeroKeyLight.position.set(0, -50, 0);
    this.lobbyHeroRimLight = new THREE.PointLight(0x7dd3fc, 0, 11, 1.5);
    this.lobbyHeroRimLight.visible = true;
    this.lobbyHeroRimLight.position.set(0, -50, 0);
    this.scene.add(this.lobbyHeroKeyLight, this.lobbyHeroRimLight);

    // Stylized sunlit sky-gradient dome with organic FBM sunlit clouds + twilight stars
    const sunDir = initialSunOffset.clone().normalize();
    this.currentSunDir.copy(sunDir);
    const skyGeo = new THREE.SphereGeometry(BASE_SKY_RADIUS, 32, 22);
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uZenithColor: { value: new THREE.Color(initialAtm.skyZenith) },
        uMidSkyColor: { value: new THREE.Color(initialAtm.skyMid) },
        uHorizonColor: { value: new THREE.Color(initialAtm.skyHorizon) },
        uOceanBounceColor: { value: new THREE.Color(initialAtm.oceanBounce) },
        uSunDir: { value: sunDir.clone() },
        uWindVec: { value: this.windVec.clone() },
        uTime: { value: 0 },
        uDuskFactor: { value: 0 },
        uFloodFactor: { value: 0 },
        uAuroraFactor: { value: 0 },
        uLightningFlash: { value: 0 },
      },
    });
    this.skyDome = new THREE.Mesh(skyGeo, this.skyMat);
    this.skyDome.name = "sky_gradient_dome";
    this.skyDome.position.copy(this.islandCenter);
    this.scene.add(this.skyDome);

    this.sunOrbGroup = new THREE.Group();
    this.sunOrbGroup.name = "sun_orb_group";
    this.sunOrbGroup.position
      .copy(this.islandCenter)
      .addScaledVector(sunDir, BASE_SKY_RADIUS * 0.84);

    this.sunCoreMat = new THREE.MeshBasicMaterial({
      color: initialAtm.sunCoreColor,
      fog: false,
    });
    this.sunHaloMat = new THREE.MeshBasicMaterial({
      color: initialAtm.sunHaloColor,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
      fog: false,
    });
    this.sunCoronaMat = new THREE.ShaderMaterial({
      vertexShader: SUN_CORONA_VERTEX_SHADER,
      fragmentShader: SUN_CORONA_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      uniforms: {
        uCoreColor: { value: new THREE.Color(initialAtm.sunCoreColor) },
        uHaloColor: { value: new THREE.Color(initialAtm.sunHaloColor) },
        uTime: { value: 0 },
        uOpacity: { value: 0.92 },
      },
    });
    const sunCoreMesh = new THREE.Mesh(
      new THREE.SphereGeometry(6.8, 16, 12),
      this.sunCoreMat,
    );
    const sunHaloMesh = new THREE.Mesh(
      new THREE.SphereGeometry(12.2, 16, 12),
      this.sunHaloMat,
    );
    this.sunCoronaMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(54, 54),
      this.sunCoronaMat,
    );
    this.sunCoronaMesh.name = "sun_volumetric_corona";
    this.sunCoronaMesh.visible =
      initialPreset.volumetricSunEnabled &&
      (!this.isSoftwareGl ||
        this.graphicsQuality === "high" ||
        this.graphicsQuality === "ultra");
    this.sunOrbGroup.add(sunCoreMesh, sunHaloMesh, this.sunCoronaMesh);
    this.scene.add(this.sunOrbGroup);

    // Shared materials for smooth painterly multi-tiered distant coastal islands + cascading waterfalls
    this.isletRockTexture = createIsletRockStrataTexture();
    this.isletRockMat = new THREE.MeshStandardMaterial({
      color: initialAtm.isletRockColor,
      map: this.isletRockTexture ?? undefined,
      bumpMap: this.isletRockTexture ?? undefined,
      bumpScale: 0.16,
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.0,
      flatShading: false,
    });
    this.isletGrassMat = new THREE.MeshStandardMaterial({
      color: initialAtm.isletGrassColor,
      roughness: 0.92,
      metalness: 0.0,
      flatShading: false,
    });
    this.isletPineMat = new THREE.MeshStandardMaterial({
      color: initialAtm.isletPineColor,
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.0,
      flatShading: false,
    });
    this.isletWaterfallMat = new THREE.ShaderMaterial({
      vertexShader: WATERFALL_VERTEX_SHADER,
      fragmentShader: WATERFALL_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uWaterColor: { value: new THREE.Color(initialAtm.oceanShallow) },
        uFoamColor: { value: new THREE.Color(initialAtm.oceanFoam) },
      },
    });
    this.distantIsletsRoot = new THREE.Group();
    this.distantIsletsRoot.name = "distant_floating_islets";
    this.distantIsletsRoot.position.set(this.islandCenter.x, 0, this.islandCenter.z);
    this.buildDistantIslets();
    this.scene.add(this.distantIsletsRoot);

    // Patrolling Shattered Archipelago horizon naval fleet (Vanguard skiffs & Ironback blockade barge)
    this.horizonFleetRoot = new THREE.Group();
    this.horizonFleetRoot.name = "horizon_naval_fleet";
    this.horizonFleetRoot.position.set(this.islandCenter.x, 0, this.islandCenter.z);
    this.buildHorizonFleet();
    this.horizonFleetRoot.visible = initialPreset.ambientWildlifeEnabled;
    this.scene.add(this.horizonFleetRoot);

    // High-altitude Guild Courier Airships & Scout Dirigibles cruising along distant cloud lanes (zero BoxGeometry)
    this.horizonAirshipsRoot = new THREE.Group();
    this.horizonAirshipsRoot.name = "horizon_guild_airships";
    this.horizonAirshipsRoot.position.set(this.islandCenter.x, 0, this.islandCenter.z);
    this.buildHorizonAirships();
    this.horizonAirshipsRoot.visible = initialPreset.ambientWildlifeEnabled;
    this.scene.add(this.horizonAirshipsRoot);

    // 4 gently bobbing coastal harbor channel buoys along the island shoals (zero BoxGeometry)
    this.coastalBuoysRoot = new THREE.Group();
    this.coastalBuoysRoot.name = "coastal_harbor_buoys";
    this.coastalBuoysRoot.position.set(this.islandCenter.x, 0, this.islandCenter.z);
    this.buildCoastalBuoys();
    this.coastalBuoysRoot.visible = initialPreset.ambientWildlifeEnabled;
    this.scene.add(this.coastalBuoysRoot);

    // Periodic interactive comedic background vignettes (sea monster chomp, whale buoy launch, blimp drop, etc.)
    this.backgroundGags = new BackgroundGagsSystem();
    this.backgroundGags.group.position.set(this.islandCenter.x, 0, this.islandCenter.z);
    this.backgroundGags.setEnabled(initialPreset.ambientWildlifeEnabled);
    this.scene.add(this.backgroundGags.group);

    // Keep sculpted cloud puff geo/mat exported & exercised for atmosphere tests, while rendering soft painterly feathered sky cards (S2-02)
    this.cloudPuffGeo = buildSculptedCloudPuffGeometry();
    bakeCloudPuffVertexColors(
      this.cloudPuffGeo,
      initialAtm.cloudHighlight,
      initialAtm.cloudShadow,
    );
    this.cloudMat = createCloudMaterial(initialAtm.cloudShadow);
    this.cloudCardGeo = new THREE.PlaneGeometry(1.0, 1.0, 1, 1);
    this.cloudCardMat = createPainterlyCloudCardMaterial(initialAtm);
    this.cloudsRoot = new THREE.Group();
    this.cloudsRoot.name = "cloud_clusters";
    this.cloudsRoot.position.set(this.islandCenter.x, 0, this.islandCenter.z);
    this.buildClouds();
    this.scene.add(this.cloudsRoot);

    // Custom GLSL wind-coupled Gerstner stylized ocean with radial coastal vertex concentration
    this.waterGroup = new THREE.Group();
    this.waterGroup.name = "ocean_group";
    this.waterGroup.position.set(
      this.islandCenter.x,
      this.waterLevel,
      this.islandCenter.z,
    );

    this.currentOceanSegments = this.isSoftwareGl
      ? 36
      : initialPreset.oceanSegments;
    const oceanGeo = buildRadialConcentratedOceanGeometry(
      BASE_OCEAN_SPAN,
      this.currentOceanSegments,
    );
    this.oceanMat = createOceanShaderMaterial(sunDir);
    this.applyOceanPalette(initialAtm, sunDir);
    this.oceanMesh = new THREE.Mesh(oceanGeo, this.oceanMat);
    this.oceanMesh.name = "turquoise_shader_ocean";
    this.oceanMesh.rotation.x = -Math.PI * 0.5;
    this.oceanMesh.renderOrder = -1;
    this.waterGroup.add(this.oceanMesh);
    this.scene.add(this.waterGroup);

    // Volumetric crepuscular sunbeam shafts slicing diagonally across the sunlit island (disabled cleanly on Low tier)
    this.sunBeamMat = createVolumetricSunShaftMaterial(initialAtm.sunHaloColor, 0.088);
    this.sunBeamsGroup = new THREE.Group();
    this.sunBeamsGroup.name = "volumetric_sunbeam_shafts";
    const shaftGeo = new THREE.PlaneGeometry(7.5, 42, 1, 1);
    const shaftOffsets: ReadonlyArray<readonly [number, number, number, number]> = [
      [-10, 17, -6, 0.2],
      [2, 19, -9, 0.9],
      [12, 16, 4, 1.5],
      [-5, 18, 10, 2.2],
      [6, 20, -1, 2.8],
    ];
    for (const [ox, oy, oz, rotY] of shaftOffsets) {
      const m1 = new THREE.Mesh(shaftGeo, this.sunBeamMat);
      m1.position.set(ox, oy, oz);
      m1.rotation.set(0.32, rotY, -0.34);
      m1.renderOrder = 3;
      const m2 = new THREE.Mesh(shaftGeo, this.sunBeamMat);
      m2.position.set(ox, oy, oz);
      m2.rotation.set(0.32, rotY + Math.PI * 0.5, -0.34);
      m2.renderOrder = 3;
      this.sunBeamsGroup.add(m1, m2);
    }
    this.sunBeamsGroup.position.set(this.islandCenter.x, 0, this.islandCenter.z);
    this.sunBeamsGroup.visible =
      initialPreset.volumetricSunEnabled &&
      (!this.isSoftwareGl ||
        this.graphicsQuality === "high" ||
        this.graphicsQuality === "ultra");
    this.scene.add(this.sunBeamsGroup);

    // Monotonic-phase weather particles + soaring coastal seabirds & shallow reef fish
    this.weatherAndWildlife = new WeatherAndWildlifeSystem();
    this.weatherAndWildlife.configureBounds(
      this.islandCenter.x,
      this.islandCenter.y,
      this.islandCenter.z,
      DEFAULT_WORLD_SPAN_X,
    );
    this.weatherAndWildlife.setWildlifeEnabled(
      initialPreset.ambientWildlifeEnabled,
      this.graphicsQuality === "low",
    );
    this.weatherAndWildlife.setDefaultForTheme(this.activeTheme);
    this.scene.add(this.weatherAndWildlife.group);

    // Defensive post-processing pipeline (selective bloom + linear cinematic grade & dither)
    this.postProcessing = new PostProcessingPipeline(
      this.renderer,
      this.scene,
      initialPreset,
      this.viewportWidth,
      this.viewportHeight,
      initialPixelRatio,
      this.isSoftwareGl,
    );

    // Build initial procedural PMREM sky-ground IBL + biome color grading
    this.applyAtmosphere();
  }

  /** Apply a GraphicsQuality preset to pixel ratio, directional shadows, ocean density, sun corona, and post-processing. */
  public setGraphicsQuality(quality: GraphicsQuality): void {
    this.graphicsQuality = quality;
    const preset = getGraphicsPreset(quality);

    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const targetPixelRatio = this.isSoftwareGl
      ? 1
      : Math.min(dpr, preset.maxPixelRatio);
    this.effectivePixelRatio = targetPixelRatio;
    this.renderer.setPixelRatio(targetPixelRatio);

    const shadowsEnabled = presetAllowsSoftwareShadows(
      quality,
      preset.shadowsEnabled,
      this.isSoftwareGl,
    );
    this.renderer.shadowMap.enabled = shadowsEnabled;
    this.sunLight.castShadow = shadowsEnabled;

    if (this.currentShadowMapSize !== preset.shadowMapSize) {
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
      this.currentShadowMapSize = preset.shadowMapSize;
      this.sunLight.shadow.mapSize.set(
        preset.shadowMapSize,
        preset.shadowMapSize,
      );
      this.sunLight.shadow.needsUpdate = true;
      this.shadowDirty = true;
    }
    this.updateSunShadowBias();
    this.renderer.shadowMap.needsUpdate = true;

    this.sunCoronaMesh.visible =
      preset.volumetricSunEnabled && (!this.isSoftwareGl || quality === "high" || quality === "ultra");
    this.sunBeamsGroup.visible = this.sunCoronaMesh.visible;
    this.weatherAndWildlife.setWildlifeEnabled(
      preset.ambientWildlifeEnabled,
      quality === "low",
    );
    this.horizonFleetRoot.visible = preset.ambientWildlifeEnabled;
    this.horizonAirshipsRoot.visible = preset.ambientWildlifeEnabled;
    this.coastalBuoysRoot.visible = preset.ambientWildlifeEnabled;
    this.backgroundGags.setEnabled(preset.ambientWildlifeEnabled);
    this.sunHaloMat.opacity = this.sunCoronaMesh.visible
      ? Math.max(0.1, 0.24 * (1 - this.floodIntensity * 0.55))
      : Math.max(0.16, 0.34 * (1 - this.floodIntensity * 0.5));

    const targetOceanSegs = this.isSoftwareGl ? 36 : preset.oceanSegments;
    if (this.currentOceanSegments !== targetOceanSegs) {
      this.currentOceanSegments = targetOceanSegs;
      const nextGeo = buildRadialConcentratedOceanGeometry(
        BASE_OCEAN_SPAN,
        targetOceanSegs,
      );
      this.oceanMesh.geometry.dispose();
      this.oceanMesh.geometry = nextGeo;
    }

    this.postProcessing.applyPreset(
      preset,
      this.viewportWidth,
      this.viewportHeight,
      targetPixelRatio,
    );
  }

  /** Return the currently active GraphicsQuality tier. */
  public getGraphicsQuality(): GraphicsQuality {
    return this.graphicsQuality;
  }

  /** Smoothly apply an adaptive 3D pixel ratio (from AdaptiveQualityGovernor) without changing HTML UI scale. */
  public setAdaptivePixelRatio(pixelRatio: number): void {
    if (this.isSoftwareGl || !Number.isFinite(pixelRatio) || pixelRatio <= 0) {
      return;
    }
    const preset = getGraphicsPreset(this.graphicsQuality);
    const clamped = clamp(pixelRatio, 0.5, preset.maxPixelRatio);
    if (Math.abs(clamped - this.effectivePixelRatio) < 0.015) {
      return;
    }
    this.effectivePixelRatio = clamped;
    this.renderer.setPixelRatio(clamped);
    this.postProcessing.resize(this.viewportWidth, this.viewportHeight, clamped);
  }

  /** Comfort toggle that halves atmospheric fog density and lifts hemisphere shadow fill + ambient warmth. */
  public setFogRelief(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.fogReliefEnabled === next) {
      return;
    }
    this.fogReliefEnabled = next;
    this.applyAtmosphere();
  }

  /** Return whether the fog/darkness visibility comfort toggle is currently enabled. */
  public isFogReliefEnabled(): boolean {
    return this.fogReliefEnabled;
  }

  /** Comfort toggle to enable or completely suppress peripheral tilt-shift diorama blur. */
  public setDioramaBlurEnabled(enabled: boolean): void {
    this.postProcessing.setDioramaBlurEnabled(enabled);
  }

  /** Return whether peripheral tilt-shift diorama blur is currently permitted. */
  public isDioramaBlurEnabled(): boolean {
    return this.postProcessing.isDioramaBlurEnabled();
  }

  /** Return read-only WebGL draw-call, triangle, pixel-ratio, and quality stats for diagnostics/look-dev. */
  public getSceneStats(): WorldSceneStats {
    const info = this.renderer.info;
    return {
      drawCalls: info?.render?.calls ?? 0,
      triangles: info?.render?.triangles ?? 0,
      geometries: info?.memory?.geometries ?? 0,
      textures: info?.memory?.textures ?? 0,
      effectivePixelRatio: this.effectivePixelRatio,
      activeQuality: this.graphicsQuality,
      fogReliefEnabled: this.fogReliefEnabled,
      shadowMapSize: this.currentShadowMapSize,
    };
  }

  /** Couple ocean Gerstner swells, sky FBM cloud drift, and 3D drifting cloud clusters to live match wind. */
  public setWind(wind: Vec3 | number): void {
    let wx = this.windVec.x;
    let wz = this.windVec.y;
    if (typeof wind === "number") {
      if (!Number.isFinite(wind)) {
        return;
      }
      wx = clamp(wind, -25, 25);
      wz = clamp(wind * 0.28, -25, 25);
    } else if (wind && typeof wind === "object") {
      if (!Number.isFinite(wind.x) || !Number.isFinite(wind.z)) {
        return;
      }
      wx = clamp(wind.x, -25, 25);
      wz = clamp(wind.z, -25, 25);
    } else {
      return;
    }
    this.windVec.set(wx, wz);

    const skyWind = this.skyMat.uniforms.uWindVec;
    if (skyWind && skyWind.value instanceof THREE.Vector2) {
      skyWind.value.copy(this.windVec);
    }
    const oceanWind = this.oceanMat.uniforms.uWindVec;
    if (oceanWind && oceanWind.value instanceof THREE.Vector2) {
      oceanWind.value.copy(this.windVec);
    }
    this.weatherAndWildlife.setWind(wx, wz);
  }

  /** Apply an art-directed Campaign/Showcase lighting mood (`null` restores biome default daylight arc). */
  public setLightingMood(mood: LightingMoodId | null): void {
    this.lightingMood = mood;
    this.weatherAndWildlife.setNightMoodActive(
      mood === "twilight_dusk" || mood === "aurora_summit",
    );
    this.shadowDirty = true;
    this.lastIblKey = "";
    this.applyAtmosphere();
    this.setShadowFocus(this.lastShadowFocus);
  }

  /** Return the currently active lighting mood override (or null for default biome arc). */
  public getLightingMood(): LightingMoodId | null {
    return this.lightingMood;
  }

  /** Set the active monotonic-phase weather mode (`clear`, `breeze_pollen`, `heat_embers`, `rain_squall`, `alpine_snow`, `aurora_mist`). */
  public setWeatherMode(mode: WeatherModeId): void {
    this.weatherAndWildlife.setWeatherMode(mode);
  }

  /** Return active weather mode ID. */
  public getWeatherMode(): WeatherModeId {
    return this.weatherAndWildlife.getWeatherMode();
  }

  /** Return live stormfront lightning flash envelope (`0..1`) for thunder audio sync. */
  public getLightningFlash(): number {
    return this.weatherAndWildlife.getLightningFlash();
  }

  /** Return current mood-driven lantern & brazier warmth intensity multiplier for EnvironmentProps & Lobby. */
  public getLanternGlowIntensity(): number {
    return this.lanternGlowIntensity;
  }

  /** Return current drifting cloud shadow strength (`[0, 0.4]`) for terrain shader sync. */
  public getCloudShadowStrength(): number {
    return this.cloudShadowStrength;
  }

  /** Return active surface wetness (`0..1`, raised during rain_squall / flood) for terrain PBR sheen. */
  public getSurfaceWetness(): number {
    const rainWet =
      this.weatherAndWildlife.getWeatherMode() === "rain_squall" ? 0.62 : 0;
    return clamp(Math.max(rainWet, this.floodIntensity * 0.72), 0, 1);
  }

  /** Return live wind vector copy for terrain cloud-shadow sync. */
  public getWindVector(): { x: number; z: number } {
    return { x: this.windVec.x, z: this.windVec.y };
  }

  /** Return a defensive copy of the live normalized directional sunlight vector (tracks Round 1-5 sun arc). */
  public getSunDirection(): THREE.Vector3 {
    return this.currentSunDir.clone();
  }

  /** Position or disable subtle warm key + cool rim showcase lighting around the lobby hero critter. */
  public setLobbyHeroSpotlight(
    heroPos: Vec3 | null,
    cameraPos?: Vec3,
  ): void {
    if (
      !heroPos ||
      !Number.isFinite(heroPos.x) ||
      !Number.isFinite(heroPos.y) ||
      !Number.isFinite(heroPos.z)
    ) {
      this.lobbyHeroKeyLight.intensity = 0;
      this.lobbyHeroKeyLight.position.set(0, -50, 0);
      this.lobbyHeroRimLight.intensity = 0;
      this.lobbyHeroRimLight.position.set(0, -50, 0);
      this.setLobbyDioramaFocus(0);
      return;
    }

    let toCamX = 0.7;
    let toCamZ = 0.7;
    if (
      cameraPos &&
      Number.isFinite(cameraPos.x) &&
      Number.isFinite(cameraPos.z)
    ) {
      const dx = cameraPos.x - heroPos.x;
      const dz = cameraPos.z - heroPos.z;
      const len = Math.hypot(dx, dz);
      if (len > 0.05) {
        toCamX = dx / len;
        toCamZ = dz / len;
      }
    }
    const rightX = -toCamZ;
    const rightZ = toCamX;

    this.lobbyHeroKeyLight.position.set(
      heroPos.x + toCamX * 2.4 + rightX * 1.6,
      heroPos.y + 2.6,
      heroPos.z + toCamZ * 2.4 + rightZ * 1.6,
    );
    this.lobbyHeroKeyLight.intensity = 2.6;

    this.lobbyHeroRimLight.position.set(
      heroPos.x - toCamX * 2.1 - rightX * 1.4,
      heroPos.y + 2.3,
      heroPos.z - toCamZ * 2.1 - rightZ * 1.4,
    );
    this.lobbyHeroRimLight.intensity = 2.2;
  }

  /** Enable subtle tilt-shift diorama depth feathering in Lobby Showcase (`0` during active matches). */
  public setLobbyDioramaFocus(amount: number): void {
    if (!Number.isFinite(amount)) {
      return;
    }
    this.lobbyDioramaFocus = clamp(amount, 0, 1);
    this.postProcessing.setAtmosphereGrade({
      dioramaFocus: this.lobbyDioramaFocus,
    });
  }

  /** Trigger a decaying radial chromatic aberration punch on heavy impacts or Overdrives. */
  public triggerPostImpactPulse(intensity: number): void {
    this.postProcessing.triggerImpactPulse(intensity);
  }

  /** Smoothly adjust extra cinematic vignette strength (e.g. Shot Cam or Final-KO Chipcam). */
  public setCinematicVignette(amount: number): void {
    this.postProcessing.setCinematicVignette(amount);
  }

  /** Register or clear a callback invoked whenever WebGL context is restored. */
  public setOnContextRestored(cb: (() => void) | null): void {
    this.onContextRestoredCb = cb;
  }

  /** Switch sky, lights, fog, clouds, distant islets, ocean colors, and PMREM IBL to match `theme`. */
  public setTheme(theme: ThemeId): void {
    this.activeTheme = theme;
    const atm = getThemeAtmosphere(theme);

    const foamUniform = this.oceanMat.uniforms.uFoamColor;
    if (foamUniform && foamUniform.value instanceof THREE.Color) {
      foamUniform.value.setHex(atm.oceanFoam);
    }

    bakeCloudPuffVertexColors(
      this.cloudPuffGeo,
      atm.cloudHighlight,
      atm.cloudShadow,
    );

    this.shadowDirty = true;
    this.lastIblKey = "";
    this.weatherAndWildlife.setBiomeWildlifePalette(theme);
    if (!this.lightingMood) {
      this.weatherAndWildlife.setDefaultForTheme(theme);
    }
    this.applyAtmosphere();
    this.setShadowFocus(this.lastShadowFocus);
    this.updateIsletInstances(this.lastElapsedSec);
    this.updateHorizonFleet(this.lastElapsedSec);
    this.updateHorizonAirships(this.lastElapsedSec);

    this.coastalBuoysRoot.position.set(this.islandCenter.x, 0, this.islandCenter.z);
    this.updateCoastalBuoys(this.lastElapsedSec);
    this.backgroundGags.group.position.set(this.islandCenter.x, 0, this.islandCenter.z);
  }

  /** Recompute and upload the SDF-hugging shoreline lookup texture in-place (zero per-call GPU/CPU churn). */
  public updateShorelineFromWorld(world: SdfWorld, waterLevel: number): void {
    buildShorelineDepthData(
      world,
      waterLevel,
      SHORELINE_TEX_RES,
      this.shoreScratch,
    );

    if (!this.persistentShoreTex) {
      const tex = new THREE.DataTexture(
        this.shoreScratch.outRgba,
        SHORELINE_TEX_RES,
        SHORELINE_TEX_RES,
        THREE.RGBAFormat,
      );
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      this.persistentShoreTex = tex;
    }
    this.persistentShoreTex.needsUpdate = true;

    const shoreTexUniform = this.oceanMat.uniforms.uShoreTex;
    if (shoreTexUniform && shoreTexUniform.value !== this.persistentShoreTex) {
      shoreTexUniform.value = this.persistentShoreTex;
    }
    const originUniform = this.oceanMat.uniforms.uWorldOrigin;
    if (originUniform && originUniform.value instanceof THREE.Vector2) {
      originUniform.value.set(0, 0);
    }
    const spanUniform = this.oceanMat.uniforms.uWorldSpan;
    if (spanUniform && spanUniform.value instanceof THREE.Vector2) {
      spanUniform.value.set(
        Math.max(1, world.worldWidth),
        Math.max(1, world.worldDepth),
      );
    }
    const hasTexUniform = this.oceanMat.uniforms.uHasShoreTex;
    if (hasTexUniform) {
      hasTexUniform.value = 1.0;
    }
  }

  /**
   * Texel-snapped camera-tracked directional sun shadows: quantizes shadow target & light
   * position in light-view texel units (`(2 * shadowHalf) / shadowMapSize`) across both
   * Duel and Grand worlds so tabletop camera panning/orbiting produces ZERO shadow shimmer.
   */
  public updateStabilizedSunShadow(focusPos: Vec3): void {
    const fx = Number.isFinite(focusPos.x) ? focusPos.x : this.islandCenter.x;
    const fy = Number.isFinite(focusPos.y) ? focusPos.y : this.islandCenter.y;
    const fz = Number.isFinite(focusPos.z) ? focusPos.z : this.islandCenter.z;
    this.lastShadowFocus.set(fx, fy, fz);
    this.shadowDirty = false;

    const atm = THEME_ATMOSPHERES[this.activeTheme];
    const sunOffset = this.computeSunOffsetVector(atm);
    const sunDist = sunOffset.length();
    const sunDir = this.sunDirScratch.copy(sunOffset).normalize();

    const shadowHalf =
      this.worldHalf > 40 ? GRAND_FOCUS_SHADOW_HALF : this.duelShadowHalf * 1.26;

    const snapped = quantizeShadowTargetInLightSpace(
      { x: fx, y: fy, z: fz },
      sunDir,
      shadowHalf,
      this.currentShadowMapSize,
      this.snappedTargetScratch,
    );

    this.sunLight.target.position.copy(snapped);
    this.sunLight.position.copy(snapped).addScaledVector(sunDir, sunDist);

    const cam = this.sunLight.shadow.camera;
    if (
      cam.left !== -shadowHalf ||
      cam.right !== shadowHalf ||
      cam.top !== shadowHalf ||
      cam.bottom !== -shadowHalf
    ) {
      cam.left = -shadowHalf;
      cam.right = shadowHalf;
      cam.top = shadowHalf;
      cam.bottom = -shadowHalf;
      cam.updateProjectionMatrix();
    }
    this.sunLight.target.updateMatrixWorld();
  }

  /**
   * Focus and texel-snap directional sun shadows around `focus` (`shadowHalf = 46m` on 144m Grand
   * worlds and full-island texel-snapped shadow frustum on 60m Duel maps, zero shadow swimming).
   */
  public setShadowFocus(focus: Vec3): void {
    if (this.worldHalf <= 40 && !this.shadowDirty) {
      const fx = Number.isFinite(focus.x) ? focus.x : this.islandCenter.x;
      const fy = Number.isFinite(focus.y) ? focus.y : this.islandCenter.y;
      const fz = Number.isFinite(focus.z) ? focus.z : this.islandCenter.z;
      this.lastShadowFocus.set(fx, fy, fz);
      return;
    }
    this.updateStabilizedSunShadow(
      this.worldHalf > 40 ? focus : this.islandCenter,
    );
  }

  /**
   * Dynamically scale ocean plane, directional sun shadow bounds, fog density,
   * cloud radius, sky dome, and distant floating silhouette islets to `worldSize`.
   */
  public configureForWorldSize(
    worldSize: number,
    worldHeight?: number,
    worldDepth?: number,
  ): void {
    const safeW =
      Number.isFinite(worldSize) && worldSize > 0 ? worldSize : DEFAULT_WORLD_SPAN_X;
    const safeD =
      worldDepth !== undefined && Number.isFinite(worldDepth) && worldDepth > 0
        ? worldDepth
        : safeW;
    const safeH =
      worldHeight !== undefined && Number.isFinite(worldHeight) && worldHeight > 0
        ? worldHeight
        : safeW > 90
          ? 49.5
          : DEFAULT_WORLD_SPAN_Y;

    const spanXZ = Math.max(safeW, safeD);
    const metrics = computeWorldSceneMetrics(spanXZ);
    const atm = getThemeAtmosphere(this.activeTheme);

    const sizeChanged =
      Math.abs(safeW - this.configuredWorldW) > 0.01 ||
      Math.abs(safeD - this.configuredWorldD) > 0.01;
    this.configuredWorldW = safeW;
    this.configuredWorldD = safeD;

    this.worldHalf = spanXZ * 0.5;
    this.duelShadowHalf = metrics.shadowHalf;
    this.worldScale = this.worldHalf / DEFAULT_WORLD_HALF;
    this.islandCenter.set(safeW * 0.5, Math.max(8.0, safeH * 0.3), safeD * 0.5);
    this.cloudYOffset = Math.max(0, safeH - DEFAULT_WORLD_SPAN_Y) * 0.85;

    this.sunLight.shadow.camera.far = Math.max(140, spanXZ * 3.2);
    this.sunLight.shadow.camera.updateProjectionMatrix();
    this.shadowDirty = true;
    this.setShadowFocus(this.islandCenter);

    this.fillLight.position.set(
      this.islandCenter.x - this.worldHalf * 1.1,
      Math.max(20, this.worldHalf * 0.9),
      this.islandCenter.z - this.worldHalf * 1.0,
    );

    this.skyScale = Math.max(1.0, (metrics.oceanSpan * 0.68) / BASE_SKY_RADIUS);
    const sunDir = this.computeSunOffsetVector(atm).clone().normalize();
    this.currentSunDir.copy(sunDir);

    const skySunUniform = this.skyMat.uniforms.uSunDir;
    if (skySunUniform && skySunUniform.value instanceof THREE.Vector3) {
      skySunUniform.value.copy(sunDir);
    }
    const oceanSunUniform = this.oceanMat.uniforms.uSunDir;
    if (oceanSunUniform && oceanSunUniform.value instanceof THREE.Vector3) {
      oceanSunUniform.value.copy(sunDir);
    }

    this.skyDome.position.copy(this.islandCenter);
    this.skyDome.scale.setScalar(this.skyScale);
    this.sunOrbGroup.position
      .copy(this.islandCenter)
      .addScaledVector(sunDir, BASE_SKY_RADIUS * this.skyScale * 0.84);
    this.sunOrbGroup.scale.setScalar(this.skyScale);

    // Position distant floating silhouette islets cleanly at worldSize * 1.15 .. 1.6 (3 batched InstancedMeshes)
    this.distantIsletsRoot.position.set(this.islandCenter.x, 0, this.islandCenter.z);
    this.distantIsletsRoot.scale.set(1, 1, 1);
    const isletVisualScale = Math.max(1.0, (spanXZ / DEFAULT_WORLD_SPAN_X) * 0.85);
    for (const islet of this.distantIslets) {
      islet.dist =
        metrics.isletMinDist +
        islet.distT * (metrics.isletMaxDist - metrics.isletMinDist);
      islet.visualScale = islet.baseScale * isletVisualScale;
    }
    this.updateIsletInstances(this.lastElapsedSec);

    this.horizonFleetRoot.position.set(this.islandCenter.x, 0, this.islandCenter.z);
    for (const vessel of this.horizonVessels) {
      vessel.dist = Math.max(
        this.worldHalf + 18,
        metrics.isletMinDist * vessel.distRatio,
      );
      const scaleMult = Math.max(1.0, (spanXZ / DEFAULT_WORLD_SPAN_X) * 0.78);
      vessel.group.scale.setScalar(vessel.scale * scaleMult);
    }
    this.updateHorizonFleet(this.lastElapsedSec);

    this.horizonAirshipsRoot.position.set(this.islandCenter.x, 0, this.islandCenter.z);
    for (const ship of this.horizonAirships) {
      ship.dist = Math.max(
        this.worldHalf + 24,
        metrics.isletMinDist * ship.distRatio,
      );
      const airScaleMult = Math.max(1.0, (spanXZ / DEFAULT_WORLD_SPAN_X) * 0.82);
      ship.group.scale.setScalar(ship.scale * airScaleMult);
    }
    this.updateHorizonAirships(this.lastElapsedSec);

    this.coastalBuoysRoot.position.set(this.islandCenter.x, 0, this.islandCenter.z);
    this.updateCoastalBuoys(this.lastElapsedSec);
    this.backgroundGags.group.position.set(this.islandCenter.x, 0, this.islandCenter.z);

    const nextCloudScale = metrics.cloudRadius / BASE_CLOUD_RADIUS;
    const prevCloudScale = this.cloudRadiusScale > 0 ? this.cloudRadiusScale : 1.0;
    const posRatio = nextCloudScale / prevCloudScale;
    this.cloudRadiusScale = nextCloudScale;
    this.cloudsRoot.position.set(this.islandCenter.x, 0, this.islandCenter.z);
    this.cloudsRoot.scale.set(1, 1, 1);
    for (const cloud of this.clouds) {
      cloud.x *= posRatio;
      cloud.z *= posRatio;
    }
    this.updateCloudInstances(this.lastElapsedSec);

    this.waterGroup.position.set(
      this.islandCenter.x,
      this.waterLevel,
      this.islandCenter.z,
    );
    this.sunBeamsGroup.position.set(this.islandCenter.x, 0, this.islandCenter.z);
    const beamScale = Math.max(1.0, this.worldScale * 0.88);
    this.sunBeamsGroup.scale.set(beamScale, 1, beamScale);
    this.weatherAndWildlife.configureBounds(
      this.islandCenter.x,
      this.islandCenter.y,
      this.islandCenter.z,
      metrics.worldSize,
    );
    const oceanScale = metrics.oceanSpan / BASE_OCEAN_SPAN;
    this.oceanMesh.scale.set(oceanScale, oceanScale, 1);

    const centerUniform = this.oceanMat.uniforms.uIslandCenter;
    if (centerUniform && centerUniform.value instanceof THREE.Vector2) {
      centerUniform.value.set(this.islandCenter.x, this.islandCenter.z);
    }
    const scaleUniform = this.oceanMat.uniforms.uIslandScale;
    if (scaleUniform) {
      scaleUniform.value = this.worldScale;
    }

    // Reset stale shoreline mask & update uWorldSpan cleanly when switching Duel <-> Grand sizes
    if (sizeChanged) {
      const hasTexUniform = this.oceanMat.uniforms.uHasShoreTex;
      if (hasTexUniform) {
        hasTexUniform.value = 0.0;
      }
    }
    const spanUniform = this.oceanMat.uniforms.uWorldSpan;
    if (spanUniform && spanUniform.value instanceof THREE.Vector2) {
      spanUniform.value.set(safeW, safeD);
    }

    this.baseFogDensity = metrics.fogDensity;
    const relief = computeFogReliefParameters(
      this.baseFogDensity,
      this.hemiLight.intensity,
      this.fillLight.intensity,
      this.fogReliefEnabled,
    );
    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.density = relief.fogDensity;
    }
    const fogUniform = this.oceanMat.uniforms.uFogDensity;
    if (fogUniform) {
      fogUniform.value = relief.fogDensity;
    }
  }

  /** Set vertical ocean height (snaps immediately by default; smooth 60 FPS rise when immediate is false). */
  public setWaterLevel(y: number, immediate = true): void {
    if (!Number.isFinite(y)) {
      return;
    }
    this.targetWaterLevel = y;
    if (immediate || y < this.waterLevel - 1.5) {
      this.waterLevel = y;
      this.waterGroup.position.y = y;
    }
  }

  /** Set smooth 60 FPS target water elevation for rising warning tide and Round 5 Final Deluge. */
  public setWaterTargetLevel(y: number): void {
    this.setWaterLevel(y, false);
  }

  /** Shift daylight lighting, sun elevation arc, IBL, and sky-dome palette smoothly across Rounds 1-5. */
  public setRoundAtmosphere(round: number, maxRounds: number): void {
    this.setLobbyHeroSpotlight(null);
    this.currentRound = Number.isFinite(round) ? Math.max(1, Math.floor(round)) : 1;
    this.currentMaxRounds = Number.isFinite(maxRounds)
      ? Math.max(1, Math.floor(maxRounds))
      : 5;
    this.shadowDirty = true;
    this.applyAtmosphere();
    this.setShadowFocus(this.lastShadowFocus);
  }

  /** Scale churning ocean wave amplitude/speed and storm ocean/fog tint cleanly across 0..1 flood intensity. */
  public setFloodIntensity(intensity: number): void {
    this.floodIntensity = clamp(Number.isFinite(intensity) ? intensity : 0, 0, 1);
    this.applyAtmosphere();
  }

  /** Resize renderer viewport and post-processing targets cleanly. */
  public resize(width: number, height: number): void {
    const safeW = Math.max(1, Math.floor(Number.isFinite(width) ? width : 1));
    const safeH = Math.max(1, Math.floor(Number.isFinite(height) ? height : 1));
    this.viewportWidth = safeW;
    this.viewportHeight = safeH;
    this.renderer.setSize(safeW, safeH, true);
    this.postProcessing.resize(safeW, safeH, this.renderer.getPixelRatio());
  }

  /** Animate GLSL sky clouds, sun corona, ocean waves, waterfalls, smooth rising water level, distant islets, drifting clouds, and post-FX. */
  public update(dtSec: number, elapsedSec: number): void {
    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.1)) : 0;
    const t = Number.isFinite(elapsedSec) ? elapsedSec : 0;

    if (safeDt === 0) {
      return;
    }

    this.postProcessing.update(safeDt);

    // Smoothly interpolate vertical water elevation toward targetWaterLevel at 60 FPS
    if (Math.abs(this.targetWaterLevel - this.waterLevel) > 1e-4) {
      const alpha = 1 - Math.exp(-7 * safeDt);
      this.waterLevel += (this.targetWaterLevel - this.waterLevel) * alpha;
      this.waterGroup.position.y = this.waterLevel;
    }

    // Advance GPU sky FBM cloud drift, sun corona shimmer, waterfall cascade & ocean wave shader clocks
    const skyTimeUniform = this.skyMat.uniforms.uTime;
    if (skyTimeUniform) {
      skyTimeUniform.value = t;
    }
    const coronaTimeUniform = this.sunCoronaMat.uniforms.uTime;
    if (coronaTimeUniform) {
      coronaTimeUniform.value = t;
    }
    const oceanTimeUniform = this.oceanMat.uniforms.uTime;
    if (oceanTimeUniform) {
      oceanTimeUniform.value = t;
    }
    const wfTimeUniform = this.isletWaterfallMat.uniforms.uTime;
    if (wfTimeUniform) {
      wfTimeUniform.value = t;
    }
    const cloudTimeUniform = this.cloudCardMat.uniforms.uTime;
    if (cloudTimeUniform) {
      cloudTimeUniform.value = t;
    }
    const beamTimeUniform = this.sunBeamMat.uniforms.uTime;
    if (beamTimeUniform) {
      beamTimeUniform.value = t;
    }

    // Advance monotonic weather particles & soaring coastal seabirds / reef fish
    this.weatherAndWildlife.setWaterLevel(this.waterLevel);
    this.weatherAndWildlife.update(safeDt, t);
    const skyLightningUniform = this.skyMat.uniforms.uLightningFlash;
    if (skyLightningUniform) {
      skyLightningUniform.value = this.weatherAndWildlife.getLightningFlash();
    }

    this.lastElapsedSec = t;

    // Gentle vertical hover on batched distant silhouette floating islets & patrolling naval fleet
    this.updateIsletInstances(t);
    this.updateHorizonFleet(t);
    this.updateHorizonAirships(t);
    this.updateCoastalBuoys(t);
    this.backgroundGags.update(safeDt, t, {
      waterLevel: this.waterLevel,
      worldHalf: this.worldHalf,
      vessels: this.horizonVessels,
      airships: this.horizonAirships,
      buoys: this.coastalBuoys,
    });

    // Wind-coupled drifting clouds spanning the archipelago sky (1 batched InstancedMesh)
    const wrapHalf = DEFAULT_WORLD_HALF * 3.4 * this.cloudRadiusScale;
    const wrapMin = -wrapHalf;
    const wrapMax = wrapHalf;
    const windLen = this.windVec.length();
    const windDirX = windLen > 0.08 ? this.windVec.x / windLen : 0.92;
    const windDirZ = windLen > 0.08 ? this.windVec.y / windLen : 0.38;
    const windSpeedMult = clamp(0.85 + windLen * 0.16, 0.7, 2.4);
    const scaleMult = Math.max(1.0, this.cloudRadiusScale * 0.7) * windSpeedMult;

    for (const cloud of this.clouds) {
      cloud.x += cloud.speed * safeDt * scaleMult * windDirX;
      cloud.z += cloud.speed * safeDt * scaleMult * windDirZ * 0.65;
      if (cloud.x > wrapMax) cloud.x = wrapMin;
      else if (cloud.x < wrapMin) cloud.x = wrapMax;
      if (cloud.z > wrapMax) cloud.z = wrapMin;
      else if (cloud.z < wrapMin) cloud.z = wrapMax;
    }
    this.updateCloudInstances(t);
  }

  /** Trigger a specific background comedy vignette immediately (for QA/showcase or tests). */
  public triggerBackgroundGag(kind: BackgroundGagKind): void {
    this.backgroundGags.setEnabled(true);
    this.backgroundGags.triggerGag(kind, {
      waterLevel: this.waterLevel,
      worldHalf: this.worldHalf,
      vessels: this.horizonVessels,
      airships: this.horizonAirships,
      buoys: this.coastalBuoys,
    });
  }

  /** Return the currently playing background comedy vignette kind, if any. */
  public getActiveBackgroundGag(): BackgroundGagKind | null {
    return this.backgroundGags.getActiveGagKind();
  }

  /** Pre-compile active scene shaders cleanly ahead of combat so first ability fire never hitches. */
  public prewarmShaders(camera: THREE.Camera): void {
    if (this.contextLost) {
      return;
    }
    // Render one clean post-processed frame so active EffectComposer render-target shaders
    // warm up in the exact HDR pipeline format without triggering ANGLE D3D11 glGetProgramiv
    // warnings from Three.js renderer.compile() traversing hidden/unmounted pooled meshes.
    try {
      this.render(camera);
    } catch {
      // Ignore in headless/mocked WebGL unit tests
    }
  }

  /** Render the scene with the active Three.js camera (sky dome & sun corona centered on camera). */
  public render(camera: THREE.Camera): void {
    if (this.contextLost) {
      return;
    }
    this.skyDome.position.copy(camera.position);
    this.sunOrbGroup.position
      .copy(camera.position)
      .addScaledVector(this.currentSunDir, BASE_SKY_RADIUS * this.skyScale * 0.84);
    if (this.sunCoronaMesh.visible) {
      this.sunCoronaMesh.lookAt(camera.position);
    }
    if (!this.postProcessing.render(camera)) {
      this.renderer.render(this.scene, camera);
    }
  }

  /** Dispose all scene geometries, materials, textures, PMREM IBL, post-processing, shadow maps, and WebGL resources. */
  public dispose(): void {
    this.renderer.domElement.removeEventListener(
      "webglcontextlost",
      this.onContextLostBound,
    );
    this.renderer.domElement.removeEventListener(
      "webglcontextrestored",
      this.onContextRestoredBound,
    );
    this.onContextRestoredCb = null;
    this.postProcessing.dispose();
    if (this.envRenderTarget) {
      this.scene.environment = null;
      this.envRenderTarget.dispose();
      this.envRenderTarget = null;
    }

    this.skyDome.geometry.dispose();
    this.skyMat.dispose();
    this.scene.remove(this.skyDome);

    disposeObjectTree(this.sunOrbGroup);
    this.scene.remove(this.sunOrbGroup);

    disposeObjectTree(this.distantIsletsRoot);
    this.isletRockTexture?.dispose();
    this.scene.remove(this.distantIsletsRoot);
    this.distantIslets.length = 0;

    disposeObjectTree(this.horizonFleetRoot);
    disposeObjectTree(this.horizonAirshipsRoot);
    for (const tex of this.horizonTextures) {
      tex.dispose();
    }
    this.horizonTextures.length = 0;
    this.scene.remove(this.horizonFleetRoot);
    this.scene.remove(this.horizonAirshipsRoot);
    this.horizonVessels.length = 0;
    this.horizonAirships.length = 0;

    disposeObjectTree(this.coastalBuoysRoot);
    this.scene.remove(this.coastalBuoysRoot);
    this.coastalBuoys.length = 0;

    this.backgroundGags.dispose();
    this.scene.remove(this.backgroundGags.group);

    disposeObjectTree(this.cloudsRoot);
    this.cloudPuffGeo.dispose();
    this.cloudMat.dispose();
    this.cloudCardGeo.dispose();
    this.cloudCardMat.dispose();
    this.scene.remove(this.cloudsRoot);
    this.clouds.length = 0;

    disposeObjectTree(this.sunBeamsGroup);
    this.sunBeamMat.dispose();
    this.scene.remove(this.sunBeamsGroup);

    this.weatherAndWildlife.dispose();
    this.scene.remove(this.weatherAndWildlife.group);

    this.oceanMesh.geometry.dispose();
    this.oceanMat.dispose();
    if (this.persistentShoreTex) {
      this.persistentShoreTex.dispose();
      this.persistentShoreTex = null;
    }
    this.scene.remove(this.waterGroup);

    this.sunLight.shadow.map?.dispose();
    this.scene.remove(this.sunLight);
    this.scene.remove(this.sunLight.target);
    this.scene.remove(this.hemiLight);
    this.scene.remove(this.fillLight);
    this.scene.remove(this.lobbyHeroKeyLight);
    this.scene.remove(this.lobbyHeroRimLight);

    this.renderer.dispose();
    if (this.appendedToContainer && this.renderer.domElement.parentElement) {
      this.renderer.domElement.parentElement.removeChild(
        this.renderer.domElement,
      );
    }
  }

  private getRoundProgress(): number {
    const safeMax = Number.isFinite(this.currentMaxRounds)
      ? Math.max(1, Math.floor(this.currentMaxRounds))
      : 5;
    const safeRound = Number.isFinite(this.currentRound)
      ? clamp(Math.floor(this.currentRound), 1, safeMax)
      : 1;
    return safeMax <= 1 ? 0 : (safeRound - 1) / (safeMax - 1);
  }

  public setSunOffsetOverride(offset: Vec3 | null): void {
    this.sunOffsetOverride = offset ? { x: offset.x, y: offset.y, z: offset.z } : null;
  }

  private computeSunOffsetVector(atm: ThemeAtmosphere): THREE.Vector3 {
    if (this.sunOffsetOverride) {
      return this.sunOffsetScratch.set(
        this.worldHalf * this.sunOffsetOverride.x,
        Math.max(36, this.worldHalf * this.sunOffsetOverride.y),
        this.worldHalf * this.sunOffsetOverride.z,
      );
    }
    const rp = this.getRoundProgress();
    // Arc the sun gracefully lower & across azimuth from morning (R1) -> golden hour -> sunset (R5)
    const yawShift = rp * 0.48;
    const cosY = Math.cos(yawShift);
    const sinY = Math.sin(yawShift);
    const baseX = this.worldHalf * atm.sunOffset.x;
    const baseZ = this.worldHalf * atm.sunOffset.z;
    const rotX = baseX * cosY - baseZ * sinY;
    const rotZ = baseX * sinY + baseZ * cosY;
    const baseY = Math.max(36, this.worldHalf * atm.sunOffset.y);
    const arcY = Math.max(18, baseY * (1.0 - rp * 0.46));
    return this.sunOffsetScratch.set(rotX, arcY, rotZ);
  }

  private applyOceanPalette(atm: ThemeAtmosphere, sunDir: THREE.Vector3): void {
    const sunUniform = this.oceanMat.uniforms.uSunDir;
    if (sunUniform && sunUniform.value instanceof THREE.Vector3) {
      sunUniform.value.copy(sunDir);
    }
    const shallowUniform = this.oceanMat.uniforms.uShallowColor;
    if (shallowUniform && shallowUniform.value instanceof THREE.Color) {
      shallowUniform.value.setHex(atm.oceanShallow);
    }
    const midUniform = this.oceanMat.uniforms.uMidColor;
    if (midUniform && midUniform.value instanceof THREE.Color) {
      midUniform.value.setHex(atm.oceanMid);
    }
    const deepUniform = this.oceanMat.uniforms.uDeepColor;
    if (deepUniform && deepUniform.value instanceof THREE.Color) {
      deepUniform.value.setHex(atm.oceanDeep);
    }
    const foamUniform = this.oceanMat.uniforms.uFoamColor;
    if (foamUniform && foamUniform.value instanceof THREE.Color) {
      foamUniform.value.setHex(atm.oceanFoam);
    }
    const fogUniform = this.oceanMat.uniforms.uFogColor;
    if (fogUniform && fogUniform.value instanceof THREE.Color) {
      fogUniform.value.setHex(atm.fogColor);
    }
    const skyZenUniform = this.oceanMat.uniforms.uSkyZenith;
    if (skyZenUniform && skyZenUniform.value instanceof THREE.Color) {
      skyZenUniform.value.setHex(atm.skyZenith);
    }
    const skyHorUniform = this.oceanMat.uniforms.uSkyHorizon;
    if (skyHorUniform && skyHorUniform.value instanceof THREE.Color) {
      skyHorUniform.value.setHex(atm.skyHorizon);
    }
    const sunColUniform = this.oceanMat.uniforms.uSunColor;
    if (sunColUniform && sunColUniform.value instanceof THREE.Color) {
      sunColUniform.value.setHex(atm.sunColor);
    }
  }

  private rebuildEnvironmentMap(
    zenithCol: THREE.Color,
    midSkyCol: THREE.Color,
    horizonCol: THREE.Color,
    oceanBounceCol: THREE.Color,
    groundBounceCol: THREE.Color,
    sunCoreCol: THREE.Color,
    sunDir: THREE.Vector3,
  ): void {
    let pmremGenerator: THREE.PMREMGenerator | null = null;
    let envGeo: THREE.SphereGeometry | null = null;
    let envMat: THREE.ShaderMaterial | null = null;
    let sunDiscGeo: THREE.SphereGeometry | null = null;
    let sunDiscMat: THREE.MeshBasicMaterial | null = null;

    try {
      pmremGenerator = new THREE.PMREMGenerator(this.renderer);
      const envScene = new THREE.Scene();

      envGeo = new THREE.SphereGeometry(20, 24, 16);
      envMat = new THREE.ShaderMaterial({
        vertexShader: SKY_VERTEX_SHADER,
        fragmentShader: IBL_SKY_FRAGMENT_SHADER,
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          uZenithColor: { value: zenithCol.clone() },
          uMidSkyColor: { value: midSkyCol.clone() },
          uHorizonColor: { value: horizonCol.clone() },
          uOceanBounceColor: { value: oceanBounceCol.clone() },
          uGroundBounceColor: { value: groundBounceCol.clone() },
          uSunDir: { value: sunDir.clone().normalize() },
        },
      });
      envScene.add(new THREE.Mesh(envGeo, envMat));

      sunDiscGeo = new THREE.SphereGeometry(2.1, 12, 10);
      sunDiscMat = new THREE.MeshBasicMaterial({
        color: sunCoreCol.clone().multiplyScalar(2.2),
      });
      const sunDisc = new THREE.Mesh(sunDiscGeo, sunDiscMat);
      sunDisc.position.copy(sunDir).normalize().multiplyScalar(16);
      envScene.add(sunDisc);

      const nextTarget = pmremGenerator.fromScene(envScene, 0.04);
      const prevTarget = this.envRenderTarget;
      this.envRenderTarget = nextTarget;
      this.scene.environment = nextTarget.texture;
      prevTarget?.dispose();
    } catch {
      // Gracefully degrade when WebGL context is unavailable or headless
    } finally {
      envGeo?.dispose();
      envMat?.dispose();
      sunDiscGeo?.dispose();
      sunDiscMat?.dispose();
      pmremGenerator?.dispose();
    }
  }

  private applyAtmosphere(): void {
    const atm = THEME_ATMOSPHERES[this.activeTheme];
    const rp = this.getRoundProgress();
    const flood = clamp(
      Number.isFinite(this.floodIntensity) ? this.floodIntensity : 0,
      0,
      1,
    );

    const from = rp <= 0.5 ? ATMOSPHERE_MORNING : ATMOSPHERE_AFTERNOON;
    const to = rp <= 0.5 ? ATMOSPHERE_AFTERNOON : ATMOSPHERE_SUNSET_STORM;
    const localT = rp <= 0.5 ? rp * 2 : (rp - 0.5) * 2;

    const sunIntensity =
      from.sunIntensity + (to.sunIntensity - from.sunIntensity) * localT;
    const hemiIntensity =
      from.hemiIntensity + (to.hemiIntensity - from.hemiIntensity) * localT;
    const fillIntensity =
      from.fillIntensity + (to.fillIntensity - from.fillIntensity) * localT;
    const waveAmp = 1.0 + flood * 2.2;
    const waveSpeed = 1.0 + flood * 1.1;

    // Update live sun arc direction across Round 1-5
    const sunDir = this.sunDirScratch
      .copy(this.computeSunOffsetVector(atm))
      .normalize();
    this.currentSunDir.copy(sunDir);

    const skySunUniform = this.skyMat.uniforms.uSunDir;
    if (skySunUniform && skySunUniform.value instanceof THREE.Vector3) {
      skySunUniform.value.copy(sunDir);
    }
    const oceanSunUniform = this.oceanMat.uniforms.uSunDir;
    if (oceanSunUniform && oceanSunUniform.value instanceof THREE.Vector3) {
      oceanSunUniform.value.copy(sunDir);
    }
    const moodProfile = this.lightingMood
      ? getLightingMoodProfile(this.lightingMood)
      : null;
    const effectiveFlood = clamp(
      Math.max(flood, moodProfile ? moodProfile.stormCover * 0.85 : 0),
      0,
      1,
    );
    const effectiveDusk = moodProfile
      ? Math.max(rp, moodProfile.duskFactor)
      : rp;
    this.lanternGlowIntensity = moodProfile
      ? moodProfile.lanternGlowIntensity
      : clamp(0.62 + rp * 0.95 + effectiveFlood * 0.65, 0.45, 2.0);
    this.cloudShadowStrength = moodProfile
      ? moodProfile.cloudShadowStrength
      : clamp(0.24 + effectiveFlood * 0.12 - rp * 0.08, 0.1, 0.38);

    const duskUniform = this.skyMat.uniforms.uDuskFactor;
    if (duskUniform) {
      duskUniform.value = effectiveDusk;
    }
    const skyFloodUniform = this.skyMat.uniforms.uFloodFactor;
    if (skyFloodUniform) {
      skyFloodUniform.value = effectiveFlood;
    }
    const auroraUniform = this.skyMat.uniforms.uAuroraFactor;
    if (auroraUniform) {
      auroraUniform.value = moodProfile?.auroraFactor ?? 0;
    }
    const oceanCloudShadow = this.oceanMat.uniforms.uCloudShadowStrength;
    if (oceanCloudShadow) {
      oceanCloudShadow.value = this.cloudShadowStrength;
    }
    const beamColor = this.sunBeamMat.uniforms.uBeamColor;
    if (beamColor && beamColor.value instanceof THREE.Color) {
      const moodBeamHex =
        moodProfile?.id === "golden_hour"
          ? 0xffb866
          : moodProfile?.id === "twilight_dusk"
            ? 0xd2b8ff
            : moodProfile?.id === "aurora_summit"
              ? 0x5eead4
              : (moodProfile?.sunColorHex ?? atm.sunHaloColor);
      beamColor.value.setHex(moodBeamHex);
    }
    const beamOpacity = this.sunBeamMat.uniforms.uOpacity;
    if (beamOpacity) {
      const baseOp =
        moodProfile?.id === "golden_hour"
          ? 0.135
          : moodProfile?.id === "twilight_dusk"
            ? 0.088
            : moodProfile?.id === "aurora_summit"
              ? 0.072
              : 0.084;
      beamOpacity.value = clamp(
        baseOp * (1 - effectiveFlood * 0.72),
        0.015,
        0.15,
      );
    }

    // Layer progressive Round 1-5 atmosphere smoothly while retaining >= 38% biome theme identity
    const blendThemeColor = (
      out: THREE.Color,
      themeHex: number,
      afternoonCol: THREE.Color,
      sunsetCol: THREE.Color,
    ): THREE.Color =>
      blendThemeRoundColor(
        out,
        this.atmBlendScratch,
        themeHex,
        afternoonCol,
        sunsetCol,
        rp,
      );

    // Scale theme light intensities proportionally so PMREM IBL exposure stays balanced
    const sunScale = sunIntensity / ATMOSPHERE_MORNING.sunIntensity;
    const hemiScale = hemiIntensity / ATMOSPHERE_MORNING.hemiIntensity;
    const fillScale = fillIntensity / ATMOSPHERE_MORNING.fillIntensity;

    const zenithUniform = this.skyMat.uniforms.uZenithColor;
    if (zenithUniform && zenithUniform.value instanceof THREE.Color) {
      blendThemeColor(
        zenithUniform.value,
        atm.skyZenith,
        ATMOSPHERE_AFTERNOON.zenith,
        ATMOSPHERE_SUNSET_STORM.zenith,
      );
      if (moodProfile) {
        zenithUniform.value.lerp(
          this.atmColorScratch.setHex(moodProfile.zenithHex),
          moodProfile.blendWeight,
        );
      }
      if (effectiveFlood > 0) {
        zenithUniform.value.lerp(STORM_FOG_TINT, effectiveFlood * 0.25);
      }
    }
    const midSkyUniform = this.skyMat.uniforms.uMidSkyColor;
    if (midSkyUniform && midSkyUniform.value instanceof THREE.Color) {
      blendThemeColor(
        midSkyUniform.value,
        atm.skyMid,
        ATMOSPHERE_AFTERNOON.midSky,
        ATMOSPHERE_SUNSET_STORM.midSky,
      );
      if (moodProfile) {
        midSkyUniform.value.lerp(
          this.atmColorScratch.setHex(moodProfile.midSkyHex),
          moodProfile.blendWeight,
        );
      }
      if (effectiveFlood > 0) {
        midSkyUniform.value.lerp(STORM_FOG_TINT, effectiveFlood * 0.35);
      }
    }
    const horizonUniform = this.skyMat.uniforms.uHorizonColor;
    if (horizonUniform && horizonUniform.value instanceof THREE.Color) {
      blendThemeColor(
        horizonUniform.value,
        atm.skyHorizon,
        ATMOSPHERE_AFTERNOON.horizon,
        ATMOSPHERE_SUNSET_STORM.horizon,
      );
      if (moodProfile) {
        horizonUniform.value.lerp(
          this.atmColorScratch.setHex(moodProfile.horizonHex),
          moodProfile.blendWeight,
        );
      }
    }
    const oceanBounceUniform = this.skyMat.uniforms.uOceanBounceColor;
    if (oceanBounceUniform && oceanBounceUniform.value instanceof THREE.Color) {
      blendThemeColor(
        oceanBounceUniform.value,
        atm.oceanBounce,
        ATMOSPHERE_AFTERNOON.oceanBounce,
        ATMOSPHERE_SUNSET_STORM.oceanBounce,
      );
      if (moodProfile) {
        oceanBounceUniform.value.lerp(
          this.atmColorScratch.setHex(moodProfile.oceanBounceHex),
          moodProfile.blendWeight,
        );
      }
      if (effectiveFlood > 0) {
        oceanBounceUniform.value.lerp(OCEAN_DEEP_STORM, effectiveFlood * 0.45);
      }
    }

    blendThemeColor(
      this.sunLight.color,
      atm.sunColor,
      ATMOSPHERE_AFTERNOON.sunColor,
      ATMOSPHERE_SUNSET_STORM.sunColor,
    );
    if (moodProfile) {
      this.sunLight.color.lerp(
        this.atmColorScratch.setHex(moodProfile.sunColorHex),
        moodProfile.blendWeight,
      );
    }
    this.sunLight.intensity =
      atm.sunIntensity *
      sunScale *
      (moodProfile?.sunIntensityMult ?? 1.0) *
      (1 - effectiveFlood * 0.18);
    blendThemeColor(
      this.hemiLight.color,
      atm.hemiSkyColor,
      ATMOSPHERE_AFTERNOON.hemiSky,
      ATMOSPHERE_SUNSET_STORM.hemiSky,
    );
    blendThemeColor(
      this.hemiLight.groundColor,
      atm.hemiGroundColor,
      ATMOSPHERE_AFTERNOON.hemiGround,
      ATMOSPHERE_SUNSET_STORM.hemiGround,
    );
    if (moodProfile) {
      this.hemiLight.color.lerp(
        this.atmColorScratch.setHex(moodProfile.hemiSkyHex),
        moodProfile.blendWeight,
      );
      this.hemiLight.groundColor.lerp(
        this.atmColorScratch.setHex(moodProfile.hemiGroundHex),
        moodProfile.blendWeight,
      );
    }
    const baseHemiIntensity =
      atm.hemiIntensity * hemiScale * (moodProfile?.hemiIntensityMult ?? 1.0);
    const baseFillIntensity =
      atm.fillIntensity * fillScale * (moodProfile?.fillIntensityMult ?? 1.0);
    const relief = computeFogReliefParameters(
      this.baseFogDensity * (moodProfile?.fogDensityMult ?? 1.0),
      baseHemiIntensity,
      baseFillIntensity,
      this.fogReliefEnabled,
    );
    if (relief.groundWarmBlend > 0) {
      this.hemiLight.groundColor.lerp(
        FOG_RELIEF_WARM_GROUND,
        relief.groundWarmBlend,
      );
    }
    this.hemiLight.intensity = relief.hemiIntensity;
    this.scene.environmentIntensity = relief.environmentIntensity;
    blendThemeColor(
      this.fillLight.color,
      atm.fillColor,
      ATMOSPHERE_AFTERNOON.fillColor,
      ATMOSPHERE_SUNSET_STORM.fillColor,
    );
    this.fillLight.intensity = relief.fillIntensity;

    if (horizonUniform && horizonUniform.value instanceof THREE.Color) {
      if (midSkyUniform && midSkyUniform.value instanceof THREE.Color) {
        // Blend horizon fog slightly toward crisp azure mid-sky so distant turquoise ocean stays luminous
        this.atmFogScratch
          .copy(horizonUniform.value)
          .lerp(midSkyUniform.value, 0.28)
          .lerp(STORM_FOG_TINT, flood * 0.58);
      } else {
        this.atmFogScratch.copy(horizonUniform.value).lerp(STORM_FOG_TINT, flood * 0.58);
      }
    } else {
      blendThemeColor(
        this.atmFogScratch,
        atm.fogColor,
        ATMOSPHERE_AFTERNOON.fogColor,
        ATMOSPHERE_SUNSET_STORM.fogColor,
      ).lerp(STORM_FOG_TINT, flood * 0.58);
    }

    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.copy(this.atmFogScratch);
      this.scene.fog.density = relief.fogDensity;
    }
    const oceanFogDensityUniform = this.oceanMat.uniforms.uFogDensity;
    if (oceanFogDensityUniform) {
      oceanFogDensityUniform.value = relief.fogDensity;
    }

    const waveAmpUniform = this.oceanMat.uniforms.uWaveAmp;
    if (waveAmpUniform) {
      waveAmpUniform.value = waveAmp;
    }
    const waveSpeedUniform = this.oceanMat.uniforms.uWaveSpeed;
    if (waveSpeedUniform) {
      waveSpeedUniform.value = waveSpeed;
    }
    const shallowUniform = this.oceanMat.uniforms.uShallowColor;
    if (shallowUniform && shallowUniform.value instanceof THREE.Color) {
      this.atmColorScratch
        .setHex(atm.oceanShallow)
        .lerp(OCEAN_SHALLOW_STORM, flood);
      shallowUniform.value.copy(this.atmColorScratch);
    }
    const midUniform = this.oceanMat.uniforms.uMidColor;
    if (midUniform && midUniform.value instanceof THREE.Color) {
      this.atmColorScratch.setHex(atm.oceanMid).lerp(OCEAN_MID_STORM, flood);
      midUniform.value.copy(this.atmColorScratch);
    }
    const deepUniform = this.oceanMat.uniforms.uDeepColor;
    if (deepUniform && deepUniform.value instanceof THREE.Color) {
      this.atmColorScratch.setHex(atm.oceanDeep).lerp(OCEAN_DEEP_STORM, flood);
      deepUniform.value.copy(this.atmColorScratch);
    }
    const oceanFogUniform = this.oceanMat.uniforms.uFogColor;
    if (oceanFogUniform && oceanFogUniform.value instanceof THREE.Color) {
      oceanFogUniform.value.copy(this.atmFogScratch);
    }
    // Sync live sky zenith/horizon/sun colors into Ocean Fresnel reflection uniforms
    const oceanSkyZen = this.oceanMat.uniforms.uSkyZenith;
    if (
      oceanSkyZen &&
      oceanSkyZen.value instanceof THREE.Color &&
      zenithUniform &&
      zenithUniform.value instanceof THREE.Color
    ) {
      oceanSkyZen.value.copy(zenithUniform.value);
    }
    const oceanSkyHor = this.oceanMat.uniforms.uSkyHorizon;
    if (
      oceanSkyHor &&
      oceanSkyHor.value instanceof THREE.Color &&
      horizonUniform &&
      horizonUniform.value instanceof THREE.Color
    ) {
      oceanSkyHor.value.copy(horizonUniform.value);
    }
    const oceanSunCol = this.oceanMat.uniforms.uSunColor;
    if (oceanSunCol && oceanSunCol.value instanceof THREE.Color) {
      oceanSunCol.value.copy(this.sunLight.color);
    }
    const oceanAuroraU = this.oceanMat.uniforms.uAuroraFactor;
    if (oceanAuroraU) {
      oceanAuroraU.value = moodProfile ? moodProfile.auroraFactor : 0.0;
    }
    const oceanWetU = this.oceanMat.uniforms.uSurfaceWetness;
    if (oceanWetU) {
      oceanWetU.value = this.getSurfaceWetness();
    }
    const wfWater = this.isletWaterfallMat.uniforms.uWaterColor;
    if (wfWater && wfWater.value instanceof THREE.Color) {
      wfWater.value.setHex(atm.oceanShallow).lerp(OCEAN_SHALLOW_STORM, flood * 0.5);
    }
    const wfFoam = this.isletWaterfallMat.uniforms.uFoamColor;
    if (wfFoam && wfFoam.value instanceof THREE.Color) {
      wfFoam.value.setHex(atm.oceanFoam);
    }

    // Cohesive Round 1-5 & Final Flood storm tinting on clouds, sun orb + volumetric corona, and distant islets
    applyCloudAtmosphereToMaterial(
      this.cloudMat,
      atm.cloudShadow,
      rp,
      flood,
      this.atmBlendScratch,
    );
    const cHi = this.cloudCardMat.uniforms.uHighlightColor;
    if (cHi && cHi.value instanceof THREE.Color) {
      blendThemeRoundColor(
        cHi.value,
        this.atmBlendScratch,
        atm.cloudHighlight,
        CLOUD_AFTERNOON_TINT,
        CLOUD_SUNSET_TINT,
        rp,
      )
        .lerp(new THREE.Color(0xfffaf0), 0.28 * (1 - flood * 0.7))
        .lerp(CLOUD_STORM_TINT, flood * 0.58);
    }
    const cSh = this.cloudCardMat.uniforms.uShadowColor;
    if (cSh && cSh.value instanceof THREE.Color) {
      cSh.value
        .setHex(atm.cloudShadow)
        .lerp(CLOUD_SKY_BOUNCE_TINT, 0.44)
        .lerp(CLOUD_EMISSIVE_SUNSET, rp * 0.32)
        .lerp(CLOUD_EMISSIVE_STORM, flood * 0.65);
    }
    const cRim = this.cloudCardMat.uniforms.uSunRimColor;
    if (cRim && cRim.value instanceof THREE.Color) {
      cRim.value.copy(this.sunHaloMat.color);
    }
    const cHor = this.cloudCardMat.uniforms.uHorizonColor;
    if (cHor && cHor.value instanceof THREE.Color && horizonUniform && horizonUniform.value instanceof THREE.Color) {
      cHor.value.copy(horizonUniform.value);
    }
    const cOp = this.cloudCardMat.uniforms.uOpacity;
    if (cOp) {
      cOp.value = clamp(0.88 - flood * 0.14, 0.68, 0.92);
    }

    this.sunCoreMat.color
      .setHex(atm.sunCoreColor)
      .lerp(SUN_CORE_SUNSET, rp * 0.45)
      .lerp(STORM_FOG_TINT, flood * 0.42);
    this.sunHaloMat.color
      .setHex(atm.sunHaloColor)
      .lerp(SUN_HALO_SUNSET, rp * 0.55)
      .lerp(STORM_FOG_TINT, flood * 0.52);
    this.sunHaloMat.opacity = this.sunCoronaMesh.visible
      ? Math.max(0.1, 0.24 * (1 - flood * 0.55))
      : Math.max(0.18, 0.36 * (1 - flood * 0.5));

    const coronaCore = this.sunCoronaMat.uniforms.uCoreColor;
    if (coronaCore && coronaCore.value instanceof THREE.Color) {
      coronaCore.value.copy(this.sunCoreMat.color);
    }
    const coronaHalo = this.sunCoronaMat.uniforms.uHaloColor;
    if (coronaHalo && coronaHalo.value instanceof THREE.Color) {
      coronaHalo.value.copy(this.sunHaloMat.color);
    }
    const coronaOp = this.sunCoronaMat.uniforms.uOpacity;
    if (coronaOp) {
      coronaOp.value = Math.max(0.25, 0.92 * (1 - flood * 0.62));
    }

    const isletStormWeight = clamp(0.32 + flood * 0.2, 0.32, 0.52);
    this.isletRockMat.color
      .setHex(atm.isletRockColor)
      .lerp(this.atmFogScratch, isletStormWeight);
    this.isletGrassMat.color
      .setHex(atm.isletGrassColor)
      .lerp(this.atmFogScratch, isletStormWeight);
    this.isletPineMat.color
      .setHex(atm.isletPineColor)
      .lerp(this.atmFogScratch, isletStormWeight * 0.12);

    // Subtle atmospheric horizon rim bounce so distant coastal sea-stacks glow warmly in sunset/aurora moods
    const horizonRimLift =
      this.lightingMood === "aurora_summit"
        ? 0.22
        : this.lightingMood === "golden_hour" || this.lightingMood === "twilight_dusk"
          ? 0.18
          : this.activeTheme === "mountain_spine"
            ? 0.16
            : 0.1;
    this.isletRockMat.emissive.copy(this.atmFogScratch);
    this.isletRockMat.emissiveIntensity = horizonRimLift;
    this.isletGrassMat.emissive.copy(this.atmFogScratch);
    this.isletGrassMat.emissiveIntensity = horizonRimLift * 0.72;
    this.isletPineMat.emissive.copy(this.atmFogScratch);
    this.isletPineMat.emissiveIntensity = horizonRimLift * 0.48;

    // Sync PMREM IBL when theme, round, or quantized storm flood bucket changes (zero per-frame overhead)
    const floodBucket = Math.round(effectiveFlood * 4);
    const iblKey = `${this.activeTheme}:${this.lightingMood ?? "default"}:${this.currentRound}/${this.currentMaxRounds}:${floodBucket}`;
    if (
      iblKey !== this.lastIblKey &&
      zenithUniform?.value instanceof THREE.Color &&
      midSkyUniform?.value instanceof THREE.Color &&
      horizonUniform?.value instanceof THREE.Color &&
      oceanBounceUniform?.value instanceof THREE.Color
    ) {
      this.lastIblKey = iblKey;
      this.rebuildEnvironmentMap(
        zenithUniform.value,
        midSkyUniform.value,
        horizonUniform.value,
        oceanBounceUniform.value,
        this.hemiLight.groundColor,
        this.sunCoreMat.color,
        sunDir,
      );
    }

    // Drive biome + Round 1-5 + Flood adaptive color grading profile into PostProcessingPipeline
    const baseWarmth =
      this.activeTheme === "canyon_arch"
        ? 0.044
        : this.activeTheme === "mountain_spine"
          ? 0.008
          : this.activeTheme === "twin_pillars"
            ? 0.018
            : 0.028;
    const baseSat =
      this.activeTheme === "twin_pillars"
        ? 1.11
        : this.activeTheme === "emerald_spire"
          ? 1.08
          : this.activeTheme === "canyon_arch"
            ? 1.07
            : 1.04;
    const baseShadowHex =
      this.activeTheme === "canyon_arch"
        ? 0xf0eaf9
        : this.activeTheme === "mountain_spine"
          ? 0xe2eeff
          : this.activeTheme === "twin_pillars"
            ? 0xe6f7ff
            : 0xebf5ff;
    const baseHighlightHex =
      this.activeTheme === "canyon_arch"
        ? 0xfff3de
        : this.activeTheme === "mountain_spine"
          ? 0xf5faff
          : 0xfffaf0;

    this.gradeShadowScratch
      .setHex(baseShadowHex)
      .lerp(this.atmBlendScratch.setHex(0xd6d2ee), rp * 0.45)
      .lerp(this.atmColorScratch.setHex(0xc8d8ea), flood * 0.5);
    this.gradeHighlightScratch
      .setHex(baseHighlightHex)
      .lerp(this.atmBlendScratch.setHex(0xffe0bd), rp * 0.48)
      .lerp(this.atmColorScratch.setHex(0xdce6f2), flood * 0.45);

    if (moodProfile) {
      this.gradeShadowScratch.lerp(
        this.atmColorScratch.setHex(moodProfile.gradeShadowHex),
        moodProfile.blendWeight * 0.85,
      );
      this.gradeHighlightScratch.lerp(
        this.atmColorScratch.setHex(moodProfile.gradeHighlightHex),
        moodProfile.blendWeight * 0.85,
      );
    }

    this.postProcessing.setAtmosphereGrade({
      warmth: moodProfile
        ? moodProfile.gradeWarmth
        : baseWarmth + rp * 0.036 - effectiveFlood * 0.042,
      saturation: moodProfile
        ? moodProfile.gradeSaturation
        : baseSat + rp * 0.03 - effectiveFlood * 0.14,
      cavityContrast: moodProfile
        ? moodProfile.gradeCavityContrast
        : 0.11 + rp * 0.03 + effectiveFlood * 0.04,
      shadowTint: this.gradeShadowScratch,
      highlightTint: this.gradeHighlightScratch,
      dioramaFocus: this.lobbyDioramaFocus,
    });
  }

  private buildDistantIslets(): void {
    const initialMetrics = computeWorldSceneMetrics(DEFAULT_WORLD_SPAN_X);
    const specs: ReadonlyArray<{
      angle: number;
      distT: number;
      y: number;
      scale: number;
      phase: number;
      isArch?: boolean;
    }> = [
      // Near coastal ring (dramatic sea-stacks & monumental sea-arch framing player sightlines)
      { angle: 0.35, distT: 0.14, y: 1.15, scale: 1.18, phase: 0.4, isArch: true },
      { angle: 1.25, distT: 0.58, y: 1.55, scale: 1.38, phase: 1.7 },
      { angle: 2.15, distT: 0.24, y: 1.05, scale: 1.14, phase: 2.8 },
      { angle: 3.1, distT: 0.72, y: 1.95, scale: 1.52, phase: 3.9, isArch: true },
      { angle: 4.05, distT: 0.42, y: 1.3, scale: 1.24, phase: 4.6 },
      { angle: 5.05, distT: 0.1, y: 0.98, scale: 1.08, phase: 5.5 },
      { angle: 5.75, distT: 0.68, y: 1.65, scale: 1.32, phase: 1.1 },
      // Far aerial-perspective silhouette ring (massive coastal archipelago framing horizon)
      { angle: 0.82, distT: 1.38, y: 2.2, scale: 1.92, phase: 0.9 },
      { angle: 1.72, distT: 1.62, y: 2.6, scale: 2.18, phase: 2.1 },
      { angle: 2.68, distT: 1.44, y: 2.35, scale: 1.85, phase: 3.3 },
      { angle: 3.62, distT: 1.72, y: 2.8, scale: 2.25, phase: 4.2 },
      { angle: 4.55, distT: 1.32, y: 2.1, scale: 1.95, phase: 5.1 },
      { angle: 5.38, distT: 1.54, y: 2.45, scale: 2.08, phase: 0.6 },
      { angle: 6.08, distT: 1.68, y: 2.75, scale: 2.15, phase: 1.5 },
    ];

    // Batch multi-ridge sculpted coastal archipelago silhouettes + monumental sea-arches + surf rings
    const rockUnitGeo = buildSculptedIsletRockGeometry();
    const grassUnitGeo = buildSculptedSeaArchGeometry();
    const pineUnitGeo = buildSculptedIsletPineGeometry();
    const waterfallUnitGeo = new THREE.PlaneGeometry(1.0, 1.0, 1, 1);

    this.isletRockInstanced = new THREE.InstancedMesh(
      rockUnitGeo,
      this.isletRockMat,
      specs.length * 3,
    );
    this.isletRockInstanced.name = "distant_islets_rock_instanced";
    this.isletRockInstanced.frustumCulled = false;

    this.isletGrassInstanced = new THREE.InstancedMesh(
      grassUnitGeo,
      this.isletRockMat,
      specs.length * 2,
    );
    this.isletGrassInstanced.name = "distant_islets_arch_instanced";
    this.isletGrassInstanced.frustumCulled = false;

    this.isletPineInstanced = new THREE.InstancedMesh(
      pineUnitGeo,
      this.isletPineMat,
      specs.length * 4,
    );
    this.isletPineInstanced.name = "distant_islets_pine_instanced";
    this.isletPineInstanced.frustumCulled = false;

    this.isletWaterfallInstanced = new THREE.InstancedMesh(
      waterfallUnitGeo,
      this.isletWaterfallMat,
      specs.length,
    );
    this.isletWaterfallInstanced.name = "distant_islets_waterfalls_instanced";
    this.isletWaterfallInstanced.frustumCulled = false;

    const beaconGeo = new THREE.OctahedronGeometry(0.62, 1);
    this.isletBeaconMat = new THREE.MeshBasicMaterial({
      color: 0xffc864,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      fog: false,
    });
    this.isletBeaconMat.userData.excludeFromGtao = true;
    this.isletBeaconInstanced = new THREE.InstancedMesh(
      beaconGeo,
      this.isletBeaconMat,
      specs.length,
    );
    this.isletBeaconInstanced.name = "distant_islets_beacons_instanced";
    this.isletBeaconInstanced.frustumCulled = false;

    this.distantIsletsRoot.add(
      this.isletRockInstanced,
      this.isletGrassInstanced,
      this.isletPineInstanced,
      this.isletWaterfallInstanced,
      this.isletBeaconInstanced,
    );

    for (const sp of specs) {
      const dist =
        initialMetrics.isletMinDist +
        sp.distT * (initialMetrics.isletMaxDist - initialMetrics.isletMinDist);
      this.distantIslets.push({
        angle: sp.angle,
        distT: sp.distT,
        dist,
        baseScale: sp.scale,
        visualScale: sp.scale,
        baseY: sp.y,
        bobPhase: sp.phase,
        rotY: sp.phase * 0.7,
      });
    }

    this.updateIsletInstances(0);
  }

  private updateIsletInstances(elapsedSec: number): void {
    let rockIdx = 0;
    let grassIdx = 0;
    let pineIdx = 0;
    let wfIdx = 0;
    let beaconIdx = 0;
    const lanternGlow = this.getLanternGlowIntensity();
    const showBeacons = lanternGlow >= 1.02;
    this.isletBeaconInstanced.visible = showBeacons;
    if (showBeacons) {
      this.isletBeaconMat.opacity = clamp((lanternGlow - 0.92) * 0.78, 0.25, 0.88);
    }

    // Biome-distinct architectural silhouettes for distant parallax islands
    const isMesa = this.activeTheme === "canyon_arch";
    const isAlpine = this.activeTheme === "mountain_spine";
    const isSeaStacks = this.activeTheme === "twin_pillars";

    const rockWidthMult = isMesa ? 1.38 : isSeaStacks ? 0.68 : isAlpine ? 0.92 : 1.0;
    const rockHeightMult = isMesa ? 0.85 : isSeaStacks ? 1.52 : isAlpine ? 1.42 : 1.0;

    const writePart = (
      target: THREE.InstancedMesh,
      index: number,
      px: number,
      py: number,
      pz: number,
      rx: number,
      ry: number,
      rz: number,
      sx: number,
      sy: number,
      sz: number,
    ): void => {
      this.isletPartDummy.position.set(px, py, pz);
      this.isletPartDummy.rotation.set(rx, ry, rz);
      this.isletPartDummy.scale.set(sx, sy, sz);
      this.isletPartDummy.updateMatrix();
      this.isletPartMatScratch.multiplyMatrices(
        this.isletParentDummy.matrix,
        this.isletPartDummy.matrix,
      );
      target.setMatrixAt(index, this.isletPartMatScratch);
    };

    for (let i = 0; i < this.distantIslets.length; i++) {
      const islet = this.distantIslets[i];
      if (!islet) continue;
      // Anchor broad flared sea-stack columns deep below ocean waterline (zero floating eggs or cones)
      const y = this.waterLevel - 0.15;
      this.isletParentDummy.position.set(
        Math.cos(islet.angle) * islet.dist,
        y,
        Math.sin(islet.angle) * islet.dist,
      );
      this.isletParentDummy.rotation.set(0, islet.rotY, 0);
      this.isletParentDummy.scale.setScalar(0.92 + (islet.visualScale - 0.95) * 0.85);
      this.isletParentDummy.updateMatrix();

      // Deterministic per-islet variation: mix broad stepped coastal mesas, twin crags & bare sea-stacks
      const vHash = Math.sin(i * 12.9898 + 4.1414) * 0.5 + 0.5;
      const vKind = i % 3;
      const mainSX = (vKind === 0 ? 4.3 : vKind === 1 ? 3.5 : 3.9) * (0.86 + vHash * 0.28) * rockWidthMult;
      const mainSY = (vKind === 0 ? 3.9 : vKind === 1 ? 5.2 : 4.5) * (0.84 + (1 - vHash) * 0.34) * rockHeightMult;
      const mainSZ = mainSX * (0.82 + vHash * 0.22);
      const secSX = (vKind === 2 ? 3.3 : 2.75) * (0.82 + (1 - vHash) * 0.3) * rockWidthMult;
      const secSY = (vKind === 2 ? 3.7 : 2.95) * (0.78 + vHash * 0.36) * rockHeightMult;
      const secSZ = secSX * 0.88;
      const terSX = (vKind === 1 ? 2.25 : 2.65) * (0.82 + vHash * 0.28) * rockWidthMult;
      const terSY = (isSeaStacks ? 4.95 : vKind === 1 ? 3.85 : 2.45) * (0.82 + (1 - vHash) * 0.32) * rockHeightMult;
      const terSZ = terSX * 0.86;

      // 3 overlapping terraced coastal formations fused solidly below ocean waterline
      writePart(
        this.isletRockInstanced,
        rockIdx++,
        0,
        0.48,
        0,
        0,
        islet.rotY + i * 1.13,
        0,
        mainSX,
        mainSY,
        mainSZ,
      );
      writePart(
        this.isletRockInstanced,
        rockIdx++,
        -2.65 * rockWidthMult,
        0.15,
        1.05,
        0.02,
        islet.bobPhase + i * 0.77,
        -0.03,
        secSX,
        secSY,
        secSZ,
      );
      writePart(
        this.isletRockInstanced,
        rockIdx++,
        2.45 * rockWidthMult,
        0.26,
        -0.95,
        -0.02,
        islet.bobPhase * 1.4 + i * 1.61,
        0.03,
        terSX,
        terSY,
        terSZ,
      );

      // Monumental natural rock sea-arches framing twin_pillars, canyon_arch, and coastal vistas (Ref 02)
      const showArch =
        (this.activeTheme === "twin_pillars" || this.activeTheme === "canyon_arch"
          ? i % 3 === 0
          : i === 0 || i === 3 || i === 8) && !isAlpine;
      if (showArch) {
        writePart(
          this.isletGrassInstanced,
          grassIdx++,
          4.2 * rockWidthMult,
          -0.25,
          0.6,
          0,
          islet.bobPhase * 0.65,
          0,
          4.4 * rockWidthMult,
          5.2 * rockHeightMult,
          2.2 * rockWidthMult,
        );
      } else {
        writePart(this.isletGrassInstanced, grassIdx++, 0, -999, 0, 0, 0, 0, 0, 0, 0);
      }
      writePart(this.isletGrassInstanced, grassIdx++, 0, -999, 0, 0, 0, 0, 0, 0, 0);

      // Varied coastal canopy groves; leave 1-in-3 slender spire tips bare for natural sea-stack diversity
      writePart(
        this.isletPineInstanced,
        pineIdx++,
        -0.3 * rockWidthMult,
        0.48 + mainSY * 0.86,
        0.15,
        0,
        islet.bobPhase + i * 0.9,
        0,
        (1.38 + vHash * 0.34) * rockWidthMult,
        (1.32 + (1 - vHash) * 0.36) * rockHeightMult,
        (1.34 + vHash * 0.32) * rockWidthMult,
      );
      writePart(
        this.isletPineInstanced,
        pineIdx++,
        -2.6 * rockWidthMult,
        0.15 + secSY * 0.86,
        1.0,
        0,
        islet.bobPhase * 1.6 + i * 1.3,
        0,
        (1.12 + (1 - vHash) * 0.28) * rockWidthMult,
        (1.08 + vHash * 0.3) * rockHeightMult,
        (1.1 + (1 - vHash) * 0.28) * rockWidthMult,
      );
      if (vKind !== 1) {
        writePart(
          this.isletPineInstanced,
          pineIdx++,
          2.4 * rockWidthMult,
          0.26 + terSY * 0.86,
          -0.92,
          0,
          islet.bobPhase * 2.1 + i * 0.5,
          0,
          (1.18 + vHash * 0.3) * rockWidthMult,
          (1.2 + (1 - vHash) * 0.28) * rockHeightMult,
          (1.18 + vHash * 0.3) * rockWidthMult,
        );
      } else {
        writePart(this.isletPineInstanced, pineIdx++, 0, -999, 0, 0, 0, 0, 0, 0, 0);
      }
      writePart(this.isletPineInstanced, pineIdx++, 0, -999, 0, 0, 0, 0, 0, 0, 0);

      // Animated concentric coastal surf-foam ring flush on the ocean surface around each sea-stack base
      const parentScale = 0.92 + (islet.visualScale - 0.95) * 0.85;
      const ringLocalY = (this.waterLevel + 0.14 - y) / Math.max(0.25, parentScale);
      const surfBreath = 1.0 + 0.048 * Math.sin(elapsedSec * 1.15 + islet.bobPhase);
      writePart(
        this.isletWaterfallInstanced,
        wfIdx++,
        0,
        ringLocalY,
        0,
        -Math.PI * 0.5,
        0,
        0,
        19.2 * rockWidthMult * surfBreath,
        18.2 * rockWidthMult * surfBreath,
        1.0,
      );

      // Warm distant archipelago watch-fire / coastal lighthouse beacon atop alternating sea-stack summits
      if (showBeacons && i % 2 === 0) {
        const pulse = 0.82 + 0.28 * Math.sin(elapsedSec * 2.4 + i * 1.7);
        writePart(
          this.isletBeaconInstanced,
          beaconIdx++,
          0.15 * rockWidthMult,
          0.92 + mainSY * 0.96,
          0.12,
          0,
          elapsedSec * 0.6 + i,
          0,
          pulse,
          pulse * 1.18,
          pulse,
        );
      } else {
        writePart(this.isletBeaconInstanced, beaconIdx++, 0, -999, 0, 0, 0, 0, 0, 0, 0);
      }
    }

    this.isletRockInstanced.instanceMatrix.needsUpdate = true;
    this.isletGrassInstanced.instanceMatrix.needsUpdate = true;
    this.isletPineInstanced.instanceMatrix.needsUpdate = true;
    this.isletWaterfallInstanced.instanceMatrix.needsUpdate = true;
    this.isletBeaconInstanced.instanceMatrix.needsUpdate = true;
  }

  private buildHorizonFleet(): void {
    const initialMetrics = computeWorldSceneMetrics(DEFAULT_WORLD_SPAN_X);
    const hullGeo = buildSculptedShipHullGeometry();
    const cabinGeo = new THREE.CylinderGeometry(0.95, 1.05, 1.35, 10);
    const mastGeo = new THREE.CylinderGeometry(0.11, 0.16, 6.8, 8);
    const yardGeo = new THREE.CylinderGeometry(0.08, 0.08, 4.6, 8);
    const bowspritGeo = new THREE.CylinderGeometry(0.06, 0.11, 2.5, 6);
    const crowNestGeo = new THREE.TorusGeometry(0.32, 0.08, 6, 12);
    const sailGeo = buildBillowedSailGeometry();
    const pennantGeo = new THREE.ConeGeometry(0.24, 1.35, 4);
    const lanternGeo = new THREE.SphereGeometry(0.26, 8, 6);
    const wakeGeo = new THREE.PlaneGeometry(3.4, 8.2);

    const vanguardSailTex = createHorizonSailTexture(false);
    const ironbackSailTex = createHorizonSailTexture(true);
    const wakeTex = createShipWakeTexture();
    if (vanguardSailTex) this.horizonTextures.push(vanguardSailTex);
    if (ironbackSailTex) this.horizonTextures.push(ironbackSailTex);
    if (wakeTex) this.horizonTextures.push(wakeTex);

    const vanguardHullMat = new THREE.MeshStandardMaterial({
      color: 0x5c3c24,
      roughness: 0.86,
      metalness: 0.05,
    });
    const ironbackHullMat = new THREE.MeshStandardMaterial({
      color: 0x2f3540,
      roughness: 0.56,
      metalness: 0.45,
    });
    const timberMat = new THREE.MeshStandardMaterial({
      color: 0x704a2b,
      roughness: 0.88,
      metalness: 0.04,
    });
    const vanguardSailMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: vanguardSailTex ?? undefined,
      roughness: 0.84,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    const ironbackSailMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: ironbackSailTex ?? undefined,
      roughness: 0.78,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });
    const wakeMat = new THREE.MeshBasicMaterial({
      color: 0xeef8fc,
      map: wakeTex ?? undefined,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    wakeMat.userData.excludeFromGtao = true;

    const fleetSpecs: ReadonlyArray<{
      angle: number;
      orbitSpeed: number;
      distRatio: number;
      scale: number;
      bobPhase: number;
      isIronback: boolean;
    }> = [
      // Vanguard supply skiff visible across the open strait behind the Lobby Windmill & Emerald shores
      { angle: 0.78, orbitSpeed: 0.0085, distRatio: 0.84, scale: 1.08, bobPhase: 0.4, isIronback: false },
      // Ironback blockade barge patrolling the eastern maritime channel
      { angle: 2.35, orbitSpeed: -0.0068, distRatio: 0.92, scale: 1.26, bobPhase: 2.1, isIronback: true },
      // Vanguard scout brigantine framed across the southwest coastal horizon
      { angle: 3.92, orbitSpeed: 0.0072, distRatio: 0.86, scale: 1.04, bobPhase: 3.5, isIronback: false },
      // Ironback patrol cutter sweeping the northern archipelago sea lane
      { angle: 5.42, orbitSpeed: -0.0076, distRatio: 0.9, scale: 1.14, bobPhase: 5.1, isIronback: true },
    ];

    for (let i = 0; i < fleetSpecs.length; i++) {
      const sp = fleetSpecs[i];
      if (!sp) continue;
      const ship = new THREE.Group();
      ship.name = sp.isIronback
        ? `ironback_blockade_barge_${i}`
        : `vanguard_supply_skiff_${i}`;

      const hull = new THREE.Mesh(
        hullGeo,
        sp.isIronback ? ironbackHullMat : vanguardHullMat,
      );
      hull.position.y = 0.25;
      ship.add(hull);

      // Curved stern cabin quarterdeck
      const cabin = new THREE.Mesh(
        cabinGeo,
        sp.isIronback ? ironbackHullMat : timberMat,
      );
      cabin.position.set(0, 1.05, -1.65);
      cabin.scale.set(1.05, 0.82, 1.15);
      ship.add(cabin);

      // Tapered mast, yardarm, bowsprit & crow's nest
      const mast = new THREE.Mesh(mastGeo, timberMat);
      mast.position.set(0, 3.65, 0.2);
      ship.add(mast);

      const yard = new THREE.Mesh(yardGeo, timberMat);
      yard.rotation.z = Math.PI * 0.5;
      yard.position.set(0, 5.65, 0.35);
      ship.add(yard);

      const bowsprit = new THREE.Mesh(bowspritGeo, timberMat);
      bowsprit.rotation.x = Math.PI * 0.38;
      bowsprit.position.set(0, 1.35, 3.55);
      ship.add(bowsprit);

      const nest = new THREE.Mesh(crowNestGeo, timberMat);
      nest.rotation.x = Math.PI * 0.5;
      nest.position.set(0, 6.2, 0.2);
      ship.add(nest);

      // Billowing main canvas sail
      const sailMesh = new THREE.Mesh(
        sailGeo,
        sp.isIronback ? ironbackSailMat : vanguardSailMat,
      );
      sailMesh.position.set(0, 3.6, 0.55);
      ship.add(sailMesh);

      // Masthead pennant streaming in the ocean breeze
      const pennantMat = new THREE.MeshStandardMaterial({
        color: sp.isIronback ? 0xdc2626 : 0xf59e0b,
        roughness: 0.72,
        metalness: 0.05,
      });
      const pennantMesh = new THREE.Mesh(pennantGeo, pennantMat);
      pennantMesh.rotation.x = -Math.PI * 0.5;
      pennantMesh.position.set(0, 6.95, -0.55);
      ship.add(pennantMesh);

      // Warm stern brass cabin lantern glowing across dusk, stormfront & aurora waters
      const lanternMat = new THREE.MeshBasicMaterial({
        color: sp.isIronback ? 0xff7a3d : 0xffd57a,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      });
      lanternMat.userData.excludeFromGtao = true;
      const lantern = new THREE.Mesh(lanternGeo, lanternMat);
      lantern.position.set(0, 1.68, -2.75);
      ship.add(lantern);

      // Translucent foaming V-wake trailing astern on the water surface
      const wake = new THREE.Mesh(wakeGeo, wakeMat);
      wake.rotation.x = -Math.PI * 0.5;
      wake.position.set(0, 0.08, -6.5);
      ship.add(wake);

      ship.scale.setScalar(sp.scale);
      this.horizonFleetRoot.add(ship);

      this.horizonVessels.push({
        group: ship,
        sailMesh,
        pennantMesh,
        lanternMat,
        angle: sp.angle,
        orbitSpeed: sp.orbitSpeed,
        distRatio: sp.distRatio,
        dist: Math.max(
          this.worldHalf + 18,
          initialMetrics.isletMinDist * sp.distRatio,
        ),
        bobPhase: sp.bobPhase,
        scale: sp.scale,
      });
    }

    this.updateHorizonFleet(0);
  }

  private updateHorizonFleet(elapsedSec: number): void {
    if (!this.horizonFleetRoot.visible || this.horizonVessels.length === 0) {
      return;
    }
    const lanternGlow = this.getLanternGlowIntensity();
    const lanternAlpha = clamp(0.45 + (lanternGlow - 0.5) * 0.52, 0.35, 0.96);

    for (const v of this.horizonVessels) {
      const a = v.angle + elapsedSec * v.orbitSpeed;
      const x = Math.cos(a) * v.dist;
      const z = Math.sin(a) * v.dist;
      const bobY =
        this.waterLevel +
        0.04 +
        Math.sin(elapsedSec * 1.35 + v.bobPhase) * 0.22;
      v.group.position.set(x, bobY, z);

      // Face smoothly along tangent of orbital patrol path
      const dirSign = v.orbitSpeed >= 0 ? 1 : -1;
      const tangentX = -Math.sin(a) * dirSign;
      const tangentZ = Math.cos(a) * dirSign;
      v.group.rotation.y = Math.atan2(tangentX, tangentZ);
      // Gentle ocean pitch and roll rocking
      v.group.rotation.x = Math.sin(elapsedSec * 1.15 + v.bobPhase) * 0.042;
      v.group.rotation.z = Math.cos(elapsedSec * 0.92 + v.bobPhase * 1.4) * 0.055;

      // Subtle wind breathing on billowed sail & streaming masthead pennant
      const windPulse = 1.0 + Math.sin(elapsedSec * 2.1 + v.bobPhase) * 0.06;
      v.sailMesh.scale.set(1.0, 1.0, windPulse);
      v.pennantMesh.rotation.y = Math.sin(elapsedSec * 3.8 + v.bobPhase) * 0.24;
      v.lanternMat.opacity = lanternAlpha;
    }
  }

  private buildHorizonAirships(): void {
    const initialMetrics = computeWorldSceneMetrics(DEFAULT_WORLD_SPAN_X);
    const envelopeGeo = buildSculptedAirshipEnvelopeGeometry();
    const noseCapGeo = new THREE.ConeGeometry(0.46, 0.85, 12);
    noseCapGeo.rotateX(Math.PI * 0.5);
    const finGeo = new THREE.ConeGeometry(0.62, 2.35, 4);
    finGeo.scale(0.18, 1.0, 0.85);
    const gondolaPts = [
      new THREE.Vector2(0.01, -1.45),
      new THREE.Vector2(0.46, -1.1),
      new THREE.Vector2(0.56, 0.0),
      new THREE.Vector2(0.48, 1.1),
      new THREE.Vector2(0.01, 1.45),
    ];
    const gondolaGeo = new THREE.LatheGeometry(gondolaPts, 10);
    gondolaGeo.rotateX(Math.PI * 0.5);
    gondolaGeo.scale(1.0, 0.72, 1.0);
    const strutGeo = new THREE.CylinderGeometry(0.035, 0.035, 1.65, 6);
    const propHubGeo = new THREE.SphereGeometry(0.16, 8, 6);
    const propBladeGeo = new THREE.CylinderGeometry(0.08, 0.14, 1.05, 6);
    propBladeGeo.scale(1.0, 1.0, 0.22);
    const lanternGeo = new THREE.SphereGeometry(0.24, 8, 6);

    const vanguardEnvTex = createAirshipEnvelopeTexture(false);
    const ironbackEnvTex = createAirshipEnvelopeTexture(true);
    if (vanguardEnvTex) this.horizonTextures.push(vanguardEnvTex);
    if (ironbackEnvTex) this.horizonTextures.push(ironbackEnvTex);

    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xc89a45,
      roughness: 0.42,
      metalness: 0.74,
    });
    const timberMat = new THREE.MeshStandardMaterial({
      color: 0x623f24,
      roughness: 0.84,
      metalness: 0.08,
    });
    const ironHullMat = new THREE.MeshStandardMaterial({
      color: 0x333946,
      roughness: 0.52,
      metalness: 0.55,
    });

    const specs: ReadonlyArray<{
      angle: number;
      orbitSpeed: number;
      distRatio: number;
      baseY: number;
      scale: number;
      bobPhase: number;
      isIronback: boolean;
    }> = [
      // Vanguard Guild Sky-Courier cruising cleanly across the sunlit azure sky window between the Lobby Banner & Windmill
      { angle: 3.74, orbitSpeed: -0.0042, distRatio: 0.98, baseY: 28.5, scale: 0.96, bobPhase: 0.6, isIronback: false },
      // Ironback Reconnaissance Zeppelin patrolling the opposing horizon cloud lane
      { angle: 0.56, orbitSpeed: 0.0048, distRatio: 1.04, baseY: 31.5, scale: 1.08, bobPhase: 2.8, isIronback: true },
    ];

    for (let i = 0; i < specs.length; i++) {
      const sp = specs[i];
      if (!sp) continue;
      const ship = new THREE.Group();
      ship.name = sp.isIronback
        ? `ironback_scout_zeppelin_${i}`
        : `vanguard_sky_courier_${i}`;

      const envMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: (sp.isIronback ? ironbackEnvTex : vanguardEnvTex) ?? undefined,
        roughness: 0.76,
        metalness: sp.isIronback ? 0.14 : 0.04,
      });
      const envelope = new THREE.Mesh(envelopeGeo, envMat);
      ship.add(envelope);

      const nose = new THREE.Mesh(noseCapGeo, brassMat);
      nose.position.z = 4.65;
      ship.add(nose);

      const finMat = new THREE.MeshStandardMaterial({
        color: sp.isIronback ? 0x7f1d1d : 0x15803d,
        roughness: 0.74,
        metalness: 0.1,
      });
      for (let f = 0; f < 4; f++) {
        const fin = new THREE.Mesh(finGeo, finMat);
        const fAng = (f / 4) * Math.PI * 2;
        fin.position.set(Math.cos(fAng) * 1.15, Math.sin(fAng) * 1.15, -3.4);
        fin.rotation.z = fAng - Math.PI * 0.5;
        fin.rotation.x = -0.24;
        ship.add(fin);
      }

      const gondola = new THREE.Mesh(
        gondolaGeo,
        sp.isIronback ? ironHullMat : timberMat,
      );
      gondola.position.set(0, -2.55, 0.1);
      ship.add(gondola);

      for (const sx of [-0.42, 0.42]) {
        for (const sz of [-0.72, 0.85]) {
          const strut = new THREE.Mesh(strutGeo, brassMat);
          strut.position.set(sx * 1.35, -1.78, sz);
          strut.rotation.z = sx > 0 ? 0.24 : -0.24;
          ship.add(strut);
        }
      }

      const propellerGroup = new THREE.Group();
      propellerGroup.name = "airship_stern_propeller";
      propellerGroup.position.set(0, -2.55, -1.48);
      const hub = new THREE.Mesh(propHubGeo, brassMat);
      propellerGroup.add(hub);
      for (let b = 0; b < 3; b++) {
        const blade = new THREE.Mesh(propBladeGeo, brassMat);
        const bAng = (b / 3) * Math.PI * 2;
        blade.position.set(Math.cos(bAng) * 0.45, Math.sin(bAng) * 0.45, 0);
        blade.rotation.z = bAng + Math.PI * 0.5;
        propellerGroup.add(blade);
      }
      ship.add(propellerGroup);

      const lanternMat = new THREE.MeshBasicMaterial({
        color: sp.isIronback ? 0xff7043 : 0xffe082,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      });
      lanternMat.userData.excludeFromGtao = true;
      const lantern = new THREE.Mesh(lanternGeo, lanternMat);
      lantern.position.set(0, -2.72, 1.52);
      ship.add(lantern);

      // Sweeping Translucent Night/Twilight/Stormfront Reconnaissance Searchlight Beam (zero BoxGeometry)
      const searchlightPivot = new THREE.Group();
      searchlightPivot.name = "airship_searchlight_pivot";
      searchlightPivot.position.set(0, -2.85, 1.48);
      const beamGeo = new THREE.ConeGeometry(2.6, 13.5, 12, 1, true);
      beamGeo.translate(0, -6.75, 0);
      const searchlightMat = new THREE.MeshBasicMaterial({
        color: sp.isIronback ? 0xff9466 : 0xffe6a3,
        transparent: true,
        opacity: 0.13,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      searchlightMat.userData.excludeFromGtao = true;
      const beamMesh = new THREE.Mesh(beamGeo, searchlightMat);
      beamMesh.name = "airship_searchlight_cone";
      beamMesh.rotation.x = 0.24;
      searchlightPivot.add(beamMesh);
      searchlightPivot.visible = false;
      ship.add(searchlightPivot);

      // Fluttering Guild Silk Swallowtail Stern Pennant (zero BoxGeometry)
      const pennantGeo = new THREE.BufferGeometry();
      const pennantVerts = new Float32Array([
        0, 0.38, 0,
        0, -0.38, 0,
        0, 0.24, -1.6,
        0, -0.24, -1.6,
        0, 0.14, -3.1,
        0, 0.0, -2.55,
        0, -0.14, -3.1,
      ]);
      pennantGeo.setAttribute(
        "position",
        new THREE.BufferAttribute(pennantVerts, 3),
      );
      pennantGeo.setIndex([
        0, 1, 2,
        1, 3, 2,
        2, 5, 4,
        2, 3, 5,
        3, 6, 5,
      ]);
      pennantGeo.computeVertexNormals();
      const pennantMat = new THREE.MeshStandardMaterial({
        color: sp.isIronback ? 0xdc2626 : 0xf59e0b,
        emissive: sp.isIronback ? 0x450a0a : 0x78350f,
        emissiveIntensity: 0.22,
        roughness: 0.72,
        metalness: 0.05,
        side: THREE.DoubleSide,
      });
      const pennantMesh = new THREE.Mesh(pennantGeo, pennantMat);
      pennantMesh.name = "airship_guild_pennant";
      pennantMesh.position.set(0, 0.12, -4.55);
      ship.add(pennantMesh);

      ship.scale.setScalar(sp.scale);
      this.horizonAirshipsRoot.add(ship);

      this.horizonAirships.push({
        group: ship,
        propellerGroup,
        pennantMesh,
        searchlightPivot,
        searchlightMat,
        lanternMat,
        angle: sp.angle,
        orbitSpeed: sp.orbitSpeed,
        distRatio: sp.distRatio,
        dist: Math.max(
          this.worldHalf + 24,
          initialMetrics.isletMinDist * sp.distRatio,
        ),
        baseY: sp.baseY,
        bobPhase: sp.bobPhase,
        scale: sp.scale,
      });
    }

    this.updateHorizonAirships(0);
  }

  private updateHorizonAirships(elapsedSec: number): void {
    if (!this.horizonAirshipsRoot.visible || this.horizonAirships.length === 0) {
      return;
    }
    const lanternGlow = this.getLanternGlowIntensity();
    const lanternAlpha = clamp(0.42 + (lanternGlow - 0.5) * 0.55, 0.32, 0.98);

    for (const s of this.horizonAirships) {
      const a = s.angle + elapsedSec * s.orbitSpeed;
      const x = Math.cos(a) * s.dist;
      const z = Math.sin(a) * s.dist;
      const bobY = s.baseY + Math.sin(elapsedSec * 0.72 + s.bobPhase) * 1.15;
      s.group.position.set(x, bobY, z);

      const dirSign = s.orbitSpeed >= 0 ? 1 : -1;
      const tangentX = -Math.sin(a) * dirSign;
      const tangentZ = Math.cos(a) * dirSign;
      s.group.rotation.y = Math.atan2(tangentX, tangentZ);
      s.group.rotation.x = Math.sin(elapsedSec * 0.65 + s.bobPhase) * 0.032;
      s.group.rotation.z = Math.cos(elapsedSec * 0.52 + s.bobPhase) * 0.045;
      s.propellerGroup.rotation.z = elapsedSec * 9.5 + s.bobPhase;
      s.pennantMesh.rotation.y =
        Math.sin(elapsedSec * 4.4 + s.bobPhase) * 0.24;
      s.pennantMesh.rotation.z =
        Math.cos(elapsedSec * 3.1 + s.bobPhase) * 0.08;
      s.lanternMat.opacity = lanternAlpha;
      const showSearchlight = lanternGlow > 1.04;
      s.searchlightPivot.visible = showSearchlight;
      if (showSearchlight) {
        s.searchlightPivot.rotation.z =
          Math.sin(elapsedSec * 0.55 + s.bobPhase) * 0.34;
        s.searchlightPivot.rotation.x =
          Math.cos(elapsedSec * 0.41 + s.bobPhase) * 0.14;
        s.searchlightMat.opacity = clamp((lanternGlow - 1.0) * 0.19, 0.06, 0.18);
      }
    }
  }

  private buildCoastalBuoys(): void {
    const floatGeo = new THREE.CylinderGeometry(0.68, 0.56, 0.72, 12);
    const collarGeo = new THREE.TorusGeometry(0.68, 0.08, 6, 14);
    const towerGeo = new THREE.ConeGeometry(0.42, 1.55, 6);
    const lanternGeo = new THREE.SphereGeometry(0.22, 8, 6);
    const foamGeo = new THREE.RingGeometry(0.74, 1.25, 16);

    const ironMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.52,
      metalness: 0.42,
    });
    const foamMat = new THREE.MeshBasicMaterial({
      color: 0xeef8fc,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    foamMat.userData.excludeFromGtao = true;

    const specs: ReadonlyArray<{
      angle: number;
      distPad: number;
      phase: number;
      isStarboard: boolean;
    }> = [
      { angle: 0.55, distPad: 7.5, phase: 0.3, isStarboard: true },
      { angle: 2.08, distPad: 9.0, phase: 1.9, isStarboard: false },
      { angle: 3.68, distPad: 8.2, phase: 3.4, isStarboard: true },
      { angle: 5.22, distPad: 8.8, phase: 4.8, isStarboard: false },
    ];

    for (let i = 0; i < specs.length; i++) {
      const sp = specs[i];
      if (!sp) continue;
      const g = new THREE.Group();
      g.name = `coastal_buoy_${i}`;

      const bodyMat = new THREE.MeshStandardMaterial({
        color: sp.isStarboard ? 0x0f766e : 0x9f1239,
        roughness: 0.62,
        metalness: 0.18,
      });
      const base = new THREE.Mesh(floatGeo, bodyMat);
      base.position.y = 0.22;
      g.add(base);

      const collar = new THREE.Mesh(collarGeo, ironMat);
      collar.rotation.x = Math.PI * 0.5;
      collar.position.y = 0.52;
      g.add(collar);

      const tower = new THREE.Mesh(towerGeo, ironMat);
      tower.position.y = 1.25;
      g.add(tower);

      const lanternMat = new THREE.MeshBasicMaterial({
        color: sp.isStarboard ? 0x6ee7b7 : 0xfda4af,
        transparent: true,
        opacity: 0.82,
        depthWrite: false,
      });
      lanternMat.userData.excludeFromGtao = true;
      const lantern = new THREE.Mesh(lanternGeo, lanternMat);
      lantern.position.y = 2.12;
      g.add(lantern);

      const foamMesh = new THREE.Mesh(foamGeo, foamMat);
      foamMesh.rotation.x = -Math.PI * 0.5;
      foamMesh.position.y = 0.05;
      g.add(foamMesh);

      this.coastalBuoysRoot.add(g);
      this.coastalBuoys.push({
        group: g,
        lanternMat,
        foamMesh,
        angle: sp.angle,
        distPad: sp.distPad,
        phase: sp.phase,
      });
    }
    this.updateCoastalBuoys(0);
  }

  private updateCoastalBuoys(elapsedSec: number): void {
    if (!this.coastalBuoysRoot.visible || this.coastalBuoys.length === 0) {
      return;
    }
    const lanternGlow = this.getLanternGlowIntensity();
    const baseR = this.worldHalf + 6.5;
    for (const b of this.coastalBuoys) {
      const r = baseR + b.distPad * Math.max(1.0, this.worldScale * 0.72);
      const bx = Math.cos(b.angle) * r;
      const bz = Math.sin(b.angle) * r;
      const bob = Math.sin(elapsedSec * 1.85 + b.phase) * 0.16;
      b.group.position.set(bx, this.waterLevel + bob, bz);
      b.group.rotation.x = Math.sin(elapsedSec * 1.45 + b.phase) * 0.12;
      b.group.rotation.z = Math.cos(elapsedSec * 1.28 + b.phase * 1.3) * 0.14;
      const pulse = 0.55 + 0.45 * Math.sin(elapsedSec * 2.6 + b.phase * 2.1);
      b.lanternMat.opacity = clamp(0.35 + pulse * 0.55 * lanternGlow, 0.3, 0.98);
      const foamScale = 0.92 + 0.14 * Math.sin(elapsedSec * 1.9 + b.phase);
      b.foamMesh.scale.set(foamScale, foamScale, 1);
    }
  }

  private buildClouds(): void {
    const span = Math.max(24, DEFAULT_WORLD_HALF * 2.2);
    // S2-06: Asymmetric painterly cumulus banks staggered across 3 varied altitude bands (zero flat marshmallow row!)
    const cloudSpecs: ReadonlyArray<{
      ox: number;
      y: number;
      oz: number;
      scale: number;
      speed: number;
      phase: number;
    }> = [
      // Mid-low drifting wisps framing distant sea arches
      { ox: -span * 1.35, y: 21, oz: -span * 1.05, scale: 2.55, speed: 0.85, phase: 0.2 },
      { ox: span * 1.28, y: 23, oz: -span * 0.65, scale: 2.15, speed: 0.95, phase: 2.3 },
      { ox: -span * 1.4, y: 26, oz: span * 0.85, scale: 2.75, speed: 0.72, phase: 3.1 },
      { ox: span * 1.15, y: 22, oz: span * 1.05, scale: 2.3, speed: 0.88, phase: 5.2 },
      // Mid-high sunlit cumulus puffs
      { ox: span * 0.22, y: 38, oz: -span * 1.35, scale: 3.15, speed: 0.65, phase: 1.4 },
      { ox: -span * 0.15, y: 46, oz: span * 1.25, scale: 3.35, speed: 0.58, phase: 4.0 },
      { ox: -span * 0.72, y: 42, oz: -span * 0.15, scale: 2.05, speed: 0.78, phase: 1.9 },
      { ox: span * 1.42, y: 50, oz: span * 0.28, scale: 2.95, speed: 0.68, phase: 2.8 },
      // Monumental far horizon cumulus towers
      { ox: -span * 1.95, y: 28, oz: -span * 1.75, scale: 4.15, speed: 0.42, phase: 0.7 },
      { ox: span * 1.85, y: 33, oz: -span * 1.8, scale: 4.45, speed: 0.38, phase: 2.5 },
      { ox: -span * 0.42, y: 36, oz: -span * 2.15, scale: 4.8, speed: 0.35, phase: 3.7 },
      { ox: span * 2.05, y: 24, oz: span * 1.55, scale: 3.65, speed: 0.44, phase: 4.9 },
      { ox: -span * 2.0, y: 31, oz: span * 1.75, scale: 4.25, speed: 0.4, phase: 1.2 },
      { ox: span * 0.32, y: 52, oz: span * 2.2, scale: 4.6, speed: 0.36, phase: 5.6 },
      // Extra sweeping sunlit horizon cumulus banks (Ref 01/02)
      { ox: -span * 1.15, y: 30, oz: -span * 2.25, scale: 4.5, speed: 0.34, phase: 0.9 },
      { ox: span * 1.2, y: 34, oz: -span * 2.15, scale: 4.7, speed: 0.36, phase: 2.1 },
      { ox: -span * 2.3, y: 29, oz: -span * 0.2, scale: 4.35, speed: 0.39, phase: 3.3 },
      { ox: span * 2.35, y: 31, oz: -span * 0.35, scale: 4.4, speed: 0.37, phase: 4.6 },
    ];

    const totalCards = cloudSpecs.length * 2;
    const seeds = new Float32Array(totalCards);
    for (let i = 0; i < totalCards; i++) {
      seeds[i] = ((i * 0.61803398875 + 0.17) % 1.0);
    }
    this.cloudCardGeo.setAttribute(
      "aCloudSeed",
      new THREE.InstancedBufferAttribute(seeds, 1),
    );
    this.cloudInstancedMesh = new THREE.InstancedMesh(
      this.cloudCardGeo,
      this.cloudCardMat,
      totalCards,
    );
    this.cloudInstancedMesh.name = "cloud_puffs_instanced";
    this.cloudInstancedMesh.frustumCulled = false;
    this.cloudInstancedMesh.renderOrder = -2;
    this.cloudsRoot.add(this.cloudInstancedMesh);

    for (const spec of cloudSpecs) {
      this.clouds.push({
        x: spec.ox,
        baseY: spec.y,
        z: spec.oz,
        scale: spec.scale,
        speed: spec.speed,
        bobPhase: spec.phase,
      });
    }

    this.updateCloudInstances(0);
  }

  private updateCloudInstances(elapsedSec: number): void {
    const puffUniformScale = Math.max(1.0, Math.sqrt(this.cloudRadiusScale));
    // Smoothly loft clouds that drift across the central combat dome so aiming vistas never get obscured
    const domeClearRadius = Math.max(36, this.worldHalf * 1.25);
    let idx = 0;
    let cloudIdx = 0;
    for (const cloud of this.clouds) {
      cloudIdx += 1;
      const radialDist = Math.hypot(cloud.x, cloud.z);
      const domeFrac = clamp01(1.0 - radialDist / domeClearRadius);
      const domeLift = domeFrac * domeFrac * 18.0;
      const cy =
        cloud.baseY +
        this.cloudYOffset +
        domeLift +
        Math.sin(elapsedSec * 0.45 + cloud.bobPhase) * 0.35;
      const clusterScale = cloud.scale * puffUniformScale;
      const wMain = (15.2 + 2.8 * Math.sin(cloudIdx * 1.9)) * clusterScale;
      const hMain = wMain * (0.54 + 0.08 * Math.cos(cloudIdx * 2.3));

      // Main broad sunlit cumulus bank
      this.cloudDummy.position.set(cloud.x, cy, cloud.z);
      this.cloudDummy.rotation.set(0, 0, 0);
      this.cloudDummy.scale.set(wMain, hMain, 1);
      this.cloudDummy.updateMatrix();
      this.cloudInstancedMesh.setMatrixAt(idx++, this.cloudDummy.matrix);

      // Soft staggered secondary billow wisp slightly offset for layered atmospheric depth
      const offAngle = cloud.bobPhase * 1.3;
      this.cloudDummy.position.set(
        cloud.x + Math.cos(offAngle) * wMain * 0.34,
        cy - hMain * 0.14 + Math.sin(cloudIdx * 2.7) * hMain * 0.18,
        cloud.z + Math.sin(offAngle) * wMain * 0.22,
      );
      this.cloudDummy.rotation.set(0, 0, 0);
      this.cloudDummy.scale.set(wMain * 0.72, hMain * 0.68, 1);
      this.cloudDummy.updateMatrix();
      this.cloudInstancedMesh.setMatrixAt(idx++, this.cloudDummy.matrix);
    }
    this.cloudInstancedMesh.instanceMatrix.needsUpdate = true;
  }

  private updateSunShadowBias(): void {
    const scale = 2048 / Math.max(512, this.currentShadowMapSize);
    this.sunLight.shadow.bias = -0.00045 * Math.sqrt(scale);
    this.sunLight.shadow.normalBias = 0.04 * Math.min(2.5, scale);
  }
}

/** Read-only look-dev / agent scene inspection interface attached only when explicitly enabled. */
export interface SceneInspectHandle {
  readonly getSceneStats: () => WorldSceneStats;
  readonly getGraphicsQuality: () => GraphicsQuality;
  readonly getSunDirection: () => Vec3;
  readonly isFogReliefEnabled: () => boolean;
  readonly isDioramaBlurEnabled: () => boolean;
}

/**
 * Attach a read-only look-dev / agent inspection hook (`__critterSceneInspect`) onto `target`
 * (defaults to `window` if present) without polluting standard player mode.
 * Returns a cleanup callback that removes the handle cleanly.
 */
export function installSceneInspectHelpers(
  worldScene: Pick<
    WorldScene,
    | "getSceneStats"
    | "getGraphicsQuality"
    | "getSunDirection"
    | "isFogReliefEnabled"
    | "isDioramaBlurEnabled"
  >,
  target?: Record<string, unknown>,
): () => void {
  const host =
    target ??
    (typeof window !== "undefined"
      ? (window as unknown as Record<string, unknown>)
      : null);
  if (!host) {
    return () => {};
  }
  const handle: SceneInspectHandle = Object.freeze({
    getSceneStats: () => worldScene.getSceneStats(),
    getGraphicsQuality: () => worldScene.getGraphicsQuality(),
    getSunDirection: () => {
      const d = worldScene.getSunDirection();
      return { x: d.x, y: d.y, z: d.z };
    },
    isFogReliefEnabled: () => worldScene.isFogReliefEnabled(),
    isDioramaBlurEnabled: () => worldScene.isDioramaBlurEnabled(),
  });
  host.__critterSceneInspect = handle;
  return () => {
    if (host.__critterSceneInspect === handle) {
      delete host.__critterSceneInspect;
    }
  };
}
