import * as THREE from "three";
import {
  clamp01,
  clamp,
  SDF_DIMS,
  type SdfWorld,
  type ThemeId,
  type Vec3,
} from "@critter/shared";
import { disposeObjectTree } from "./vfxShared.js";
import {
  getGraphicsPreset,
  resolveDefaultGraphicsQuality,
  type GraphicsQuality,
} from "./graphicsConfig.js";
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
const SHORELINE_TEX_RES = 128;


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
    skyZenith: 0x1a72d4,
    skyMid: 0x6ec6fa,
    skyHorizon: 0xffe9c4,
    oceanBounce: 0x1a95b8,
    sunColor: 0xffe6be,
    sunIntensity: 2.48,
    sunOffset: { x: 1.25, y: 1.65, z: 0.95 },
    sunCoreColor: 0xfff8de,
    sunHaloColor: 0xffd27a,
    hemiSkyColor: 0x9ce0ff,
    hemiGroundColor: 0x2f5a6e,
    hemiIntensity: 0.36,
    fillColor: 0x4ca8e8,
    fillIntensity: 0.2,
    fogColor: 0xdbeeff,
    cloudHighlight: 0xfff8e6,
    cloudShadow: 0x7ca2cc,
    oceanShallow: 0x1ed8d4,
    oceanMid: 0x0c88ba,
    oceanDeep: 0x0a3d80,
    oceanFoam: 0xefffff,
    isletRockColor: 0x8b7e78,
    isletGrassColor: 0x5c9c64,
    isletPineColor: 0x3b7652,
  },
  canyon_arch: {
    theme: "canyon_arch",
    skyZenith: 0x225eb8,
    skyMid: 0x76b4ea,
    skyHorizon: 0xffd49e,
    oceanBounce: 0x26859b,
    sunColor: 0xffd096,
    sunIntensity: 2.58,
    sunOffset: { x: 1.48, y: 1.32, z: 0.78 },
    sunCoreColor: 0xfff2d2,
    sunHaloColor: 0xffb35c,
    hemiSkyColor: 0xb6dbff,
    hemiGroundColor: 0x484f72,
    hemiIntensity: 0.34,
    fillColor: 0x5c9ce0,
    fillIntensity: 0.2,
    fogColor: 0xf4dec8,
    cloudHighlight: 0xffeed2,
    cloudShadow: 0x8984b0,
    oceanShallow: 0x22c8bd,
    oceanMid: 0x107a9e,
    oceanDeep: 0x0c3c6b,
    oceanFoam: 0xfff9ef,
    isletRockColor: 0xa67456,
    isletGrassColor: 0x7a9652,
    isletPineColor: 0x486e46,
  },
  twin_pillars: {
    theme: "twin_pillars",
    skyZenith: 0x1465c8,
    skyMid: 0x5ec9f5,
    skyHorizon: 0xdff6ff,
    oceanBounce: 0x1999bd,
    sunColor: 0xffeed2,
    sunIntensity: 2.46,
    sunOffset: { x: 1.05, y: 1.82, z: 1.12 },
    sunCoreColor: 0xfffdf0,
    sunHaloColor: 0xffe49c,
    hemiSkyColor: 0x94e0ff,
    hemiGroundColor: 0x295970,
    hemiIntensity: 0.38,
    fillColor: 0x52b6ec,
    fillIntensity: 0.18,
    fogColor: 0xd6f0ff,
    cloudHighlight: 0xfff9ea,
    cloudShadow: 0x739fc8,
    oceanShallow: 0x20e0da,
    oceanMid: 0x0b90c6,
    oceanDeep: 0x08408a,
    oceanFoam: 0xf2ffff,
    isletRockColor: 0x828488,
    isletGrassColor: 0x54a068,
    isletPineColor: 0x347458,
  },
  mountain_spine: {
    theme: "mountain_spine",
    skyZenith: 0x1b4fa8,
    skyMid: 0x6eaee6,
    skyHorizon: 0xe6effa,
    oceanBounce: 0x24739e,
    sunColor: 0xffeccd,
    sunIntensity: 2.4,
    sunOffset: { x: 1.18, y: 1.55, z: -1.05 },
    sunCoreColor: 0xfffbee,
    sunHaloColor: 0xffdfa0,
    hemiSkyColor: 0xaed8ff,
    hemiGroundColor: 0x354e70,
    hemiIntensity: 0.4,
    fillColor: 0x6ba6ea,
    fillIntensity: 0.22,
    fogColor: 0xdce8f6,
    cloudHighlight: 0xfff8ec,
    cloudShadow: 0x7892bf,
    oceanShallow: 0x2cc2c8,
    oceanMid: 0x1477ab,
    oceanDeep: 0x0a3469,
    oceanFoam: 0xf0f9ff,
    isletRockColor: 0x737d8c,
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
  tmpR: Float32Array;
  tmpG: Float32Array;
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
  const ySub = Math.max(minY, Math.min(maxY, safeWaterY - 1.1));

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
      const dSub = world.sample(sx, ySub, sz) + edgeDist;
      const dShore = Math.min(dSurf, dSub);

      rawR[rowOffset + ix] = clamp01((dShore + 2.0) / 11.0);
      rawG[rowOffset + ix] = clamp01((dSub + 2.0) / 13.0);
    }
  }

  const tmpR = canReuse ? scratch.tmpR : new Float32Array(texelCount);
  const tmpG = canReuse ? scratch.tmpG : new Float32Array(texelCount);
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
      const outIdx = (mid + ix) * 4;
      rgba[outIdx] = Math.round(clamp01(rBlur) * 255);
      rgba[outIdx + 1] = Math.round(clamp01(gBlur) * 255);
      rgba[outIdx + 2] = 255;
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

const CLOUD_PUFF_OFFSETS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 0.35, 0, 2.2],
  [-2.1, -0.1, 0.3, 1.65],
  [2.2, -0.05, -0.2, 1.75],
  [-0.9, 0.45, -1.1, 1.45],
  [1.1, 0.25, 1.1, 1.4],
];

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

  // Rayleigh vertical sky dome gradient + soft atmospheric horizon belt
  vec3 col;
  if (h >= 0.0) {
    float lowMix = smoothstep(0.0, 0.24, h);
    float highMix = smoothstep(0.18, 0.86, h);
    col = mix(uHorizonColor, uMidSkyColor, lowMix);
    col = mix(col, uZenithColor, highMix);
  } else {
    float belowMix = smoothstep(0.0, -0.35, h);
    col = mix(uHorizonColor, uOceanBounceColor, belowMix);
  }

  // Physically inspired Mie forward-scattering golden horizon glow + crisp solar aureole
  float sunDot = max(dot(dir, sunDir), 0.0);
  float horizonBelt = pow(1.0 - clamp(abs(h), 0.0, 1.0), 4.0);
  float mieScatter = pow(sunDot, 2.5) * horizonBelt * (0.36 + uDuskFactor * 0.24);
  float warmGlow = pow(sunDot, 5.5) * (0.18 + uDuskFactor * 0.14);
  float sunHalo = pow(sunDot, 22.0) * 0.36 * (1.0 - uFloodFactor * 0.45);
  vec3 scatterTint = mix(uHorizonColor, vec3(1.0, 0.86, 0.60), 0.58);
  col += scatterTint * (mieScatter + warmGlow) * (1.0 - uFloodFactor * 0.38);
  col += vec3(1.0, 0.96, 0.86) * sunHalo;

  // Subtle twilight stars emerging in upper zenith during Round 5 sunset / storm breaks
  if (uDuskFactor > 0.28 && h > 0.22) {
    vec2 starGrid = floor(dir.xz / (h + 0.12) * 58.0);
    float starSeed = skyHash(starGrid);
    if (starSeed > 0.986) {
      float twinkle = 0.6 + 0.4 * sin(uTime * 2.4 + starSeed * 90.0);
      float starMask = smoothstep(0.28, 0.95, uDuskFactor) * smoothstep(0.22, 0.65, h) * (1.0 - uFloodFactor * 0.75);
      col += vec3(0.95, 0.96, 1.0) * starMask * twinkle * 0.48;
    }
  }

  // Organic multi-octave FBM backlit sky clouds & sunlit silver-lining wisps coupled to wind
  if (h > 0.035) {
    vec2 windDrift = (length(uWindVec) > 0.05 ? normalize(uWindVec) : vec2(0.86, 0.32)) * (0.014 + length(uWindVec) * 0.0028);
    vec2 skyUv = dir.xz / (h + 0.22);
    vec2 uvA = skyUv * 1.15 - windDrift * uTime;
    vec2 uvB = skyUv * 2.35 - windDrift * uTime * 1.45 + vec2(4.2, -2.8);
    float nA = skyFbm(uvA);
    float nB = skyFbm(uvB);
    float cloudDensity = smoothstep(0.46 - uFloodFactor * 0.14, 0.82 - uFloodFactor * 0.10, nA * 0.68 + nB * 0.32);
    float altMask = smoothstep(0.035, 0.20, h) * smoothstep(0.96, 0.38, h);

    // Sunlit silver-lining rim when clouds pass near the solar forward-scatter cone
    float silverLining = pow(sunDot, 4.0) * smoothstep(0.15, 0.65, cloudDensity) * (1.0 - cloudDensity * 0.45);
    vec3 cloudBaseCol = mix(vec3(0.95, 0.97, 1.0), mix(uHorizonColor, vec3(1.0, 0.92, 0.78), 0.5), 0.38 + uDuskFactor * 0.4);
    cloudBaseCol = mix(cloudBaseCol, vec3(0.32, 0.38, 0.48), uFloodFactor * 0.62);
    cloudBaseCol += vec3(1.0, 0.93, 0.78) * silverLining * 0.52 * (1.0 - uFloodFactor * 0.55);
    col = mix(col, cloudBaseCol, cloudDensity * altMask * (0.34 + uFloodFactor * 0.24));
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
  float rays = (0.72 + 0.28 * (rayA * 0.6 + rayB * 0.4)) * pow(clamp(1.0 - r, 0.0, 1.0), 2.1);

  float disc = smoothstep(0.24, 0.14, r);
  float innerGlow = exp(-r * r * 11.0);
  float outerCorona = pow(clamp(1.0 - r, 0.0, 1.0), 3.0) * 0.65;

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
    float belowMix = smoothstep(0.0, -0.45, h);
    vec3 bounceCol = mix(uOceanBounceColor, uGroundBounceColor, 0.45);
    col = mix(uHorizonColor * 0.88, bounceCol, belowMix);
  }

  float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
  col += vec3(1.0, 0.93, 0.78) * (pow(sunDot, 8.0) * 0.42 + pow(sunDot, 48.0) * 0.9);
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
  return smoothstep(0.24, 0.015, edge);
}

void main() {
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);
  float camDist = length(cameraPosition - vWorldPos);

  float windSpeed = length(uWindVec);
  vec2 windDir = windSpeed > 0.05 ? (uWindVec / windSpeed) : vec2(0.84, 0.54);
  vec2 windDrift = windDir * (uTime * (0.48 + clamp(windSpeed * 0.08, 0.0, 0.75)));

  // Dual-octave wind-advected micro-ripple normal perturbation for crisp sparkling sun glints
  float rippleFade = 1.0 - smoothstep(42.0, 185.0, camDist);
  vec2 rp1 = vWorldPos.xz - windDrift * 1.4;
  vec2 rp2 = vWorldPos.xz + vec2(-windDrift.y, windDrift.x) * 1.9;
  float r1x = cos(rp1.x * 1.55 + rp1.y * 0.58 + uTime * 2.1) * 0.050;
  float r1z = sin(rp1.y * 1.62 - rp1.x * 0.46 - uTime * 1.9) * 0.050;
  float r2x = cos(rp2.x * 3.15 - rp2.y * 2.15 - uTime * 3.1) * 0.028;
  float r2z = sin(rp2.y * 2.95 + rp2.x * 2.35 + uTime * 2.8) * 0.028;
  vec3 N = normalize(vWaveNormal + vec3((r1x + r2x) * rippleFade, 0.0, (r1z + r2z) * rippleFade));

  // Sample SDF shoreline proximity texture (falling back cleanly to radial gradient when unavailable)
  float distFromCenter = length(vWorldPos.xz - uIslandCenter);
  float normDist = distFromCenter / max(0.5, uIslandScale);
  float radialShallowToMid = smoothstep(14.0, 42.0, normDist);
  float midToDeep = smoothstep(38.0, 118.0, normDist);

  float useSdf = step(0.5, uHasShoreTex);
  vec2 shoreUv = (vWorldPos.xz - uWorldOrigin) / max(vec2(1.0), uWorldSpan);
  float uvFade =
    smoothstep(0.0, 0.035, shoreUv.x) *
    smoothstep(1.0, 0.965, shoreUv.x) *
    smoothstep(0.0, 0.035, shoreUv.y) *
    smoothstep(1.0, 0.965, shoreUv.y);
  vec4 shoreTexel = texture2D(uShoreTex, clamp(shoreUv, 0.004, 0.996));
  float shoreProx = mix(1.0, shoreTexel.r, uvFade);
  float seabedProx = mix(1.0, shoreTexel.g, uvFade);

  // Depth-aware exponential Beer-Lambert absorption: shallow turquoise -> mid cerulean -> deep cobalt
  float sdfOpticalDepth = max(0.0, (min(shoreProx, seabedProx) - 0.14) * 9.5);
  float radialOpticalDepth = max(0.0, (normDist - 12.0) * 0.14);
  float waterDepth = mix(radialOpticalDepth, sdfOpticalDepth * 0.85 + radialOpticalDepth * 0.25, useSdf);
  vec3 beerLambertTransmittance = exp(-waterDepth * vec3(0.46, 0.16, 0.065));
  float shallowFactor = clamp(beerLambertTransmittance.r * 0.55 + beerLambertTransmittance.g * 0.45, 0.0, 1.0);
  float shallowToMid = clamp(1.0 - shallowFactor, 0.0, 1.0);
  float deepAbsorption = clamp(1.0 - beerLambertTransmittance.b, 0.0, 1.0);

  vec3 waterCol = mix(uShallowColor, uMidColor, shallowToMid);
  waterCol = mix(waterCol, uDeepColor, clamp(max(midToDeep, deepAbsorption * 0.78), 0.0, 1.0));

  // Animated Voronoi cellular shallow caustics + secondary wave-interference shimmer near island shores
  vec2 caPos = vWorldPos.xz - windDrift * 0.35;
  float causticA = sin(caPos.x * 0.58 + uTime * 1.65 + sin(caPos.y * 0.44));
  float causticB = cos(caPos.y * 0.54 - uTime * 1.40 + cos(caPos.x * 0.39));
  float foamRipple = (causticA * 0.55 + causticB * 0.45) * 0.028;
  float shoreDist = shoreProx + foamRipple;
  float causticShallowMask = mix(
    1.0 - shallowToMid,
    (1.0 - smoothstep(0.14, 0.60, shoreDist)) * smoothstep(0.05, 0.18, shoreDist),
    useSdf
  );
  if (causticShallowMask > 0.01) {
    float voronoiA = oceanVoronoiCaustics(caPos * 0.34, uTime);
    float voronoiB = oceanVoronoiCaustics(caPos * 0.52 + vec2(4.1, -2.7), -uTime * 0.82);
    float causticNet = clamp(voronoiA * 0.68 + voronoiB * 0.45, 0.0, 1.0);
    waterCol += mix(vec3(0.24, 0.52, 0.48), uShallowColor * 0.72, 0.5) * causticNet * causticShallowMask * 0.78;
  }

  // Backlit subsurface scattering (SSS) turquoise-emerald glow through sunlit wave crests
  vec3 sssLightDir = normalize(L + N * 0.45);
  float backLight = pow(clamp(dot(V, -sssLightDir), 0.0, 1.0), 2.8);
  float crestHeightMask = smoothstep(0.50, 1.0, vWaveCrest);
  vec3 sssColor = mix(uShallowColor, vec3(0.22, 0.96, 0.86), 0.42);
  waterCol += sssColor * (crestHeightMask * (0.14 + backLight * 0.42) + backLight * (1.0 - midToDeep) * 0.16);

  // True dynamic sky-dome reflection Fresnel (reflects live morning/afternoon/sunset/storm sky)
  vec3 R = reflect(-V, N);
  float reflH = clamp(R.y, 0.0, 1.0);
  vec3 skyRefl = mix(uSkyHorizon, uSkyZenith, smoothstep(0.0, 0.72, reflH));
  float reflSunDot = max(dot(R, L), 0.0);
  skyRefl += uSunColor * pow(reflSunDot, 16.0) * 0.42;
  float fresnel = 0.04 + 0.96 * pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 3.6);
  waterCol = mix(waterCol, skyRefl, fresnel * 0.52);

  // Crisp sunlit specular glints & molten sun glitter path
  vec3 H = normalize(L + V);
  float specBroad = pow(max(dot(N, H), 0.0), 56.0) * 0.46;
  float specGlint = pow(max(dot(N, H), 0.0), 260.0) * 1.65;
  waterCol += mix(vec3(1.0, 0.96, 0.86), uSunColor, 0.55) * (specBroad + specGlint);

  // Crisp animated double-band white shoreline lapping foam + open-sea wind whitecaps
  float shoreWaveRadial = sin(distFromCenter * 0.75 - uTime * 2.2 + causticA * 1.4);
  float radialLagoonFoam = smoothstep(0.72, 0.96, shoreWaveRadial) *
    (1.0 - smoothstep(16.0, 36.0, normDist)) * 0.42;
  float radialSurfDelta = (normDist - 26.5) / 5.5;
  float radialSurfBand = exp(-(radialSurfDelta * radialSurfDelta)) *
    smoothstep(0.25, 0.9, sin(distFromCenter * 1.1 - uTime * 2.6 + causticB * 1.8) * 0.5 + 0.5);
  float radialFoam = radialLagoonFoam + radialSurfBand * 0.54;

  float foamLace = 0.68 + 0.32 * sin(vWorldPos.x * 2.25 + vWorldPos.z * 2.05 - uTime * 2.35);
  float lapOffsetA = sin(uTime * 2.4 + causticA * 1.35) * 0.022;
  float lapOffsetB = sin(uTime * 1.85 - causticB * 1.55 + 1.9) * 0.028;
  // Band 1: crisp inner contact waterline foam hugging cliffs & beaches
  float innerFoamBand = (1.0 - smoothstep(0.17, 0.255, shoreDist + lapOffsetA)) * smoothstep(0.04, 0.135, shoreDist);
  // Band 2: rhythmic outer lapping surf ring pulsing inward toward shore
  float outerBandPos = abs(shoreDist - (0.31 + lapOffsetB));
  float outerFoamBand = (1.0 - smoothstep(0.018, 0.058, outerBandPos)) *
    smoothstep(0.16, 0.24, shoreProx) * (1.0 - smoothstep(0.42, 0.60, shoreProx));
  float trailingSurf = smoothstep(0.60, 0.94, sin(shoreProx * 24.0 + uTime * 2.6 + causticA * 1.4) * 0.5 + 0.5) *
    smoothstep(0.22, 0.34, shoreProx) * (1.0 - smoothstep(0.48, 0.72, shoreProx)) * 0.44;
  float sdfFoam = clamp((innerFoamBand * 0.95 + outerFoamBand * 0.78 + trailingSurf) * foamLace, 0.0, 0.96);

  float whitecapBoost = 0.14 + clamp(windSpeed * 0.03, 0.0, 0.22);
  float crestFroth = smoothstep(0.82, 1.0, vWaveCrest) * whitecapBoost * foamLace;
  float foamMask = clamp(mix(radialFoam, sdfFoam, useSdf) + crestFroth, 0.0, 0.95);
  waterCol = mix(waterCol, uFoamColor, foamMask);

  // Exponential atmospheric distance fog + seamless outer horizon sky blend (zero hard ocean edge)
  float fogDist = camDist * uFogDensity;
  float fogFactor = 1.0 - exp(-(fogDist * fogDist));
  float horizonFade = smoothstep(145.0, 225.0, normDist);
  vec3 farFogCol = mix(uFogColor, uSkyHorizon, horizonFade * 0.55);
  waterCol = mix(waterCol, farFogCol, clamp(max(fogFactor, horizonFade * 0.85), 0.0, 1.0));

  // Translucent turquoise shoreline fade letting sunlit sandy coves + seabed caustics peek through
  float shoreAlpha = mix(0.68, 0.97, smoothstep(0.15, 0.56, shoreProx));
  float radialAlpha = mix(0.86, 0.98, shallowToMid);
  float baseAlpha = mix(radialAlpha, shoreAlpha, useSdf);
  float alpha = clamp(mix(baseAlpha, 0.97, foamMask * 0.68), 0.66, 0.98);
  gl_FragColor = vec4(waterCol, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const WATERFALL_VERTEX_SHADER = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const WATERFALL_FRAGMENT_SHADER = `
uniform float uTime;
uniform vec3 uWaterColor;
uniform vec3 uFoamColor;
varying vec2 vUv;

void main() {
  float scroll = vUv.y * 3.8 + uTime * 1.45;
  float streakA = 0.5 + 0.5 * sin(vUv.x * 16.0 + sin(scroll * 2.1) * 0.9);
  float streakB = 0.5 + 0.5 * cos(vUv.x * 26.0 - scroll * 3.4);
  float froth = smoothstep(0.35, 0.88, streakA * 0.6 + streakB * 0.4);
  float edgeMask = smoothstep(0.0, 0.22, vUv.x) * smoothstep(1.0, 0.78, vUv.x);
  float vertMask = smoothstep(0.0, 0.28, vUv.y) * smoothstep(1.0, 0.86, vUv.y);
  vec3 col = mix(uWaterColor, uFoamColor, froth * 0.72 + (1.0 - vUv.y) * 0.35);
  float alpha = edgeMask * vertMask * (0.48 + froth * 0.36);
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
    },
  });
  mat.addEventListener("dispose", () => {
    fallbackShoreTex.dispose();
  });
  return mat;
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
  return new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    emissive: new THREE.Color(cloudShadowHex).lerp(CLOUD_SKY_BOUNCE_TINT, 0.55),
    emissiveIntensity: 0.28,
    roughness: 0.92,
    metalness: 0.0,
  });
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
  private readonly distantIsletsRoot: THREE.Group;
  private readonly distantIslets: DistantIslet[] = [];
  private isletRockInstanced!: THREE.InstancedMesh;
  private isletGrassInstanced!: THREE.InstancedMesh;
  private isletPineInstanced!: THREE.InstancedMesh;
  private isletWaterfallInstanced!: THREE.InstancedMesh;
  private readonly isletWaterfallMat: THREE.ShaderMaterial;
  private readonly isletParentDummy = new THREE.Object3D();
  private readonly isletPartDummy = new THREE.Object3D();
  private readonly isletPartMatScratch = new THREE.Matrix4();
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
    tmpR: new Float32Array(SHORELINE_TEX_RES * SHORELINE_TEX_RES),
    tmpG: new Float32Array(SHORELINE_TEX_RES * SHORELINE_TEX_RES),
    outRgba: new Uint8Array(SHORELINE_TEX_RES * SHORELINE_TEX_RES * 4),
  };

  private readonly postProcessing: PostProcessingPipeline;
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

    const initialShadows = !this.isSoftwareGl && initialPreset.shadowsEnabled;
    const initialDpr =
      typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const initialPixelRatio = this.isSoftwareGl
      ? 1
      : Math.min(initialDpr, initialPreset.maxPixelRatio);
    this.effectivePixelRatio = initialPixelRatio;

    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.shadowMap.enabled = initialShadows;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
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
    this.sunLight.shadow.bias = -0.00045;
    this.sunLight.shadow.normalBias = 0.04;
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

    // Subtle hero key + cool rim accent lights strictly active during Lobby Showcase framing
    this.lobbyHeroKeyLight = new THREE.PointLight(0xffe6bd, 0, 12, 1.4);
    this.lobbyHeroKeyLight.visible = false;
    this.lobbyHeroRimLight = new THREE.PointLight(0x7dd3fc, 0, 11, 1.5);
    this.lobbyHeroRimLight.visible = false;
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
    this.sunCoronaMesh.visible = !this.isSoftwareGl && initialPreset.volumetricSunEnabled;
    this.sunOrbGroup.add(sunCoreMesh, sunHaloMesh, this.sunCoronaMesh);
    this.scene.add(this.sunOrbGroup);

    // Shared materials for biome-distinct multi-tiered distant silhouette floating islets + cascading waterfalls
    this.isletRockMat = new THREE.MeshStandardMaterial({
      color: initialAtm.isletRockColor,
      roughness: 0.94,
      metalness: 0.02,
      flatShading: true,
    });
    this.isletGrassMat = new THREE.MeshStandardMaterial({
      color: initialAtm.isletGrassColor,
      roughness: 0.92,
      metalness: 0.0,
      flatShading: true,
    });
    this.isletPineMat = new THREE.MeshStandardMaterial({
      color: initialAtm.isletPineColor,
      roughness: 0.9,
      metalness: 0.0,
      flatShading: true,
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

    // Shared backlit vertex-colored cloud geometry & material across all drifting clusters
    this.cloudPuffGeo = new THREE.SphereGeometry(1.0, 10, 8);
    bakeCloudPuffVertexColors(
      this.cloudPuffGeo,
      initialAtm.cloudHighlight,
      initialAtm.cloudShadow,
    );
    this.cloudMat = createCloudMaterial(initialAtm.cloudShadow);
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

    const shadowsEnabled = !this.isSoftwareGl && preset.shadowsEnabled;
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
    this.renderer.shadowMap.needsUpdate = true;

    this.sunCoronaMesh.visible = !this.isSoftwareGl && preset.volumetricSunEnabled;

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
      this.lobbyHeroKeyLight.visible = false;
      this.lobbyHeroKeyLight.intensity = 0;
      this.lobbyHeroRimLight.visible = false;
      this.lobbyHeroRimLight.intensity = 0;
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
    this.lobbyHeroKeyLight.visible = true;

    this.lobbyHeroRimLight.position.set(
      heroPos.x - toCamX * 2.1 - rightX * 1.4,
      heroPos.y + 2.3,
      heroPos.z - toCamZ * 2.1 - rightZ * 1.4,
    );
    this.lobbyHeroRimLight.intensity = 2.2;
    this.lobbyHeroRimLight.visible = true;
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
    this.applyAtmosphere();
    this.setShadowFocus(this.lastShadowFocus);
    this.updateIsletInstances(this.lastElapsedSec);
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
      this.worldHalf > 40 ? GRAND_FOCUS_SHADOW_HALF : this.duelShadowHalf;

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

    this.lastElapsedSec = t;

    // Gentle vertical hover on batched distant silhouette floating islets
    this.updateIsletInstances(t);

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
    this.scene.remove(this.distantIsletsRoot);
    this.distantIslets.length = 0;

    disposeObjectTree(this.cloudsRoot);
    this.scene.remove(this.cloudsRoot);
    this.clouds.length = 0;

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

  private computeSunOffsetVector(atm: ThemeAtmosphere): THREE.Vector3 {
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
    const duskUniform = this.skyMat.uniforms.uDuskFactor;
    if (duskUniform) {
      duskUniform.value = rp;
    }
    const skyFloodUniform = this.skyMat.uniforms.uFloodFactor;
    if (skyFloodUniform) {
      skyFloodUniform.value = flood;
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
      if (flood > 0) {
        zenithUniform.value.lerp(STORM_FOG_TINT, flood * 0.25);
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
      if (flood > 0) {
        midSkyUniform.value.lerp(STORM_FOG_TINT, flood * 0.35);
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
    }
    const oceanBounceUniform = this.skyMat.uniforms.uOceanBounceColor;
    if (oceanBounceUniform && oceanBounceUniform.value instanceof THREE.Color) {
      blendThemeColor(
        oceanBounceUniform.value,
        atm.oceanBounce,
        ATMOSPHERE_AFTERNOON.oceanBounce,
        ATMOSPHERE_SUNSET_STORM.oceanBounce,
      );
      if (flood > 0) {
        oceanBounceUniform.value.lerp(OCEAN_DEEP_STORM, flood * 0.45);
      }
    }

    blendThemeColor(
      this.sunLight.color,
      atm.sunColor,
      ATMOSPHERE_AFTERNOON.sunColor,
      ATMOSPHERE_SUNSET_STORM.sunColor,
    );
    this.sunLight.intensity = atm.sunIntensity * sunScale * (1 - flood * 0.16);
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
    const baseHemiIntensity = atm.hemiIntensity * hemiScale;
    const baseFillIntensity = atm.fillIntensity * fillScale;
    const relief = computeFogReliefParameters(
      this.baseFogDensity,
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

    blendThemeColor(
      this.atmFogScratch,
      atm.fogColor,
      ATMOSPHERE_AFTERNOON.fogColor,
      ATMOSPHERE_SUNSET_STORM.fogColor,
    ).lerp(STORM_FOG_TINT, flood * 0.58);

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

    this.sunCoreMat.color
      .setHex(atm.sunCoreColor)
      .lerp(SUN_CORE_SUNSET, rp * 0.45)
      .lerp(STORM_FOG_TINT, flood * 0.42);
    this.sunHaloMat.color
      .setHex(atm.sunHaloColor)
      .lerp(SUN_HALO_SUNSET, rp * 0.55)
      .lerp(STORM_FOG_TINT, flood * 0.52);
    this.sunHaloMat.opacity = Math.max(0.1, 0.24 * (1 - flood * 0.55));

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

    const isletStormWeight = flood * 0.45 + rp * 0.16;
    this.isletRockMat.color
      .setHex(atm.isletRockColor)
      .lerp(this.atmFogScratch, isletStormWeight);
    this.isletGrassMat.color
      .setHex(atm.isletGrassColor)
      .lerp(this.atmFogScratch, isletStormWeight);
    this.isletPineMat.color
      .setHex(atm.isletPineColor)
      .lerp(this.atmFogScratch, isletStormWeight);

    // Sync PMREM IBL when theme, round, or quantized storm flood bucket changes (zero per-frame overhead)
    const floodBucket = Math.round(flood * 4);
    const iblKey = `${this.activeTheme}:${this.currentRound}/${this.currentMaxRounds}:${floodBucket}`;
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
          ? 1.09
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

    this.postProcessing.setAtmosphereGrade({
      warmth: baseWarmth + rp * 0.036 - flood * 0.042,
      saturation: baseSat + rp * 0.03 - flood * 0.14,
      cavityContrast: 0.09 + rp * 0.03 + flood * 0.04,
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
    }> = [
      { angle: 0.35, distT: 0.12, y: 12, scale: 1.3, phase: 0.4 },
      { angle: 1.25, distT: 0.62, y: 18, scale: 1.65, phase: 1.7 },
      { angle: 2.15, distT: 0.25, y: 10, scale: 1.15, phase: 2.8 },
      { angle: 3.1, distT: 0.96, y: 21, scale: 1.85, phase: 3.9 },
      { angle: 4.05, distT: 0.48, y: 14, scale: 1.4, phase: 4.6 },
      { angle: 5.05, distT: 0.05, y: 9, scale: 1.1, phase: 5.5 },
      { angle: 5.75, distT: 0.78, y: 16, scale: 1.55, phase: 1.1 },
    ];

    // Batch all distant islet meshes + cascading waterfalls into 4 InstancedMeshes
    const rockUnitGeo = new THREE.ConeGeometry(1.0, 1.0, 7);
    const grassUnitGeo = new THREE.IcosahedronGeometry(1.0, 1);
    const pineUnitGeo = new THREE.ConeGeometry(1.0, 1.0, 7);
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
      this.isletGrassMat,
      specs.length * 2,
    );
    this.isletGrassInstanced.name = "distant_islets_grass_instanced";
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

    this.distantIsletsRoot.add(
      this.isletRockInstanced,
      this.isletGrassInstanced,
      this.isletPineInstanced,
      this.isletWaterfallInstanced,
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

    // Biome-distinct architectural silhouettes for distant parallax islands
    const isMesa = this.activeTheme === "canyon_arch";
    const isAlpine = this.activeTheme === "mountain_spine";
    const isSeaStacks = this.activeTheme === "twin_pillars";
    const showWaterfalls =
      this.activeTheme === "emerald_spire" || this.activeTheme === "twin_pillars";

    const rockWidthMult = isMesa ? 1.38 : isSeaStacks ? 0.68 : isAlpine ? 0.92 : 1.0;
    const rockHeightMult = isMesa ? 0.85 : isSeaStacks ? 1.52 : isAlpine ? 1.42 : 1.0;
    const grassFlatMult = isMesa ? 0.48 : isAlpine ? 1.65 : isSeaStacks ? 0.78 : 1.0;
    const pineHeightMult = isMesa ? 0.42 : isAlpine ? 1.32 : isSeaStacks ? 0.85 : 1.0;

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
      const y = islet.baseY + Math.sin(elapsedSec * 0.35 + islet.bobPhase) * 0.45;
      this.isletParentDummy.position.set(
        Math.cos(islet.angle) * islet.dist,
        y,
        Math.sin(islet.angle) * islet.dist,
      );
      this.isletParentDummy.rotation.set(0, islet.rotY, 0);
      this.isletParentDummy.scale.setScalar(islet.visualScale);
      this.isletParentDummy.updateMatrix();

      // 3 rock tiers shaped per biome (wide mesas, towering sea stacks, jagged alpine spires, or sanctuary crags)
      writePart(
        this.isletRockInstanced,
        rockIdx++,
        0,
        -4.9 * rockHeightMult,
        0,
        Math.PI,
        0,
        0,
        5.6 * rockWidthMult,
        11.2 * rockHeightMult,
        5.6 * rockWidthMult,
      );
      writePart(
        this.isletRockInstanced,
        rockIdx++,
        -2.5 * rockWidthMult,
        isAlpine ? 2.4 : -2.9 * rockHeightMult,
        1.3,
        isAlpine ? 0.08 : Math.PI - 0.14,
        islet.bobPhase,
        0.18,
        3.2 * rockWidthMult,
        7.6 * rockHeightMult,
        3.2 * rockWidthMult,
      );
      writePart(
        this.isletRockInstanced,
        rockIdx++,
        1.1 * rockWidthMult,
        isSeaStacks ? 1.8 : -9.2 * rockHeightMult,
        -0.8,
        isSeaStacks ? 0.05 : Math.PI,
        0,
        0,
        2.1 * rockWidthMult,
        (isSeaStacks ? 9.4 : 5.6) * rockHeightMult,
        2.1 * rockWidthMult,
      );

      // 2 crown tiers: mesa plateau / snow ridge / mossy knoll
      writePart(
        this.isletGrassInstanced,
        grassIdx++,
        0,
        0.75,
        0,
        0,
        0,
        0,
        5.8 * 1.08 * rockWidthMult,
        5.8 * 0.36 * grassFlatMult,
        5.8 * rockWidthMult,
      );
      writePart(
        this.isletGrassInstanced,
        grassIdx++,
        -1.3 * rockWidthMult,
        isMesa ? 1.45 : 1.85,
        0.8,
        0,
        0,
        0,
        3.1 * 1.05 * rockWidthMult,
        3.1 * 0.45 * grassFlatMult,
        3.1 * 0.95 * rockWidthMult,
      );

      // 4 canopy/spire silhouettes
      writePart(
        this.isletPineInstanced,
        pineIdx++,
        1.35 * rockWidthMult,
        2.5 + 0.85 * pineHeightMult,
        -0.55,
        0,
        0,
        0,
        1.55,
        3.2 * pineHeightMult,
        1.55,
      );
      writePart(
        this.isletPineInstanced,
        pineIdx++,
        1.35 * rockWidthMult,
        2.9 + 2.25 * pineHeightMult,
        -0.55,
        0,
        0,
        0,
        1.05,
        2.5 * pineHeightMult,
        1.05,
      );
      writePart(
        this.isletPineInstanced,
        pineIdx++,
        -1.75 * rockWidthMult,
        2.4 + 0.95 * pineHeightMult,
        0.95,
        0,
        0,
        0,
        1.55 * 0.76,
        3.2 * 0.76 * pineHeightMult,
        1.55 * 0.76,
      );
      writePart(
        this.isletPineInstanced,
        pineIdx++,
        -1.75 * rockWidthMult,
        2.8 + 1.9 * pineHeightMult,
        0.95,
        0,
        0,
        0,
        1.05 * 0.74,
        2.5 * 0.74 * pineHeightMult,
        1.05 * 0.74,
      );

      // Cascading translucent waterfall ribbons pouring off sanctuary & coastal cliffs
      if (showWaterfalls && i % 2 === 0) {
        const faceCenterYaw = Math.atan2(-Math.cos(islet.angle), -Math.sin(islet.angle)) - islet.rotY;
        writePart(
          this.isletWaterfallInstanced,
          wfIdx++,
          Math.sin(faceCenterYaw) * 3.4,
          -6.2,
          Math.cos(faceCenterYaw) * 3.4,
          0,
          faceCenterYaw,
          0,
          1.65,
          14.0,
          1.0,
        );
      } else {
        writePart(this.isletWaterfallInstanced, wfIdx++, 0, -999, 0, 0, 0, 0, 0, 0, 0);
      }
    }

    this.isletRockInstanced.instanceMatrix.needsUpdate = true;
    this.isletGrassInstanced.instanceMatrix.needsUpdate = true;
    this.isletPineInstanced.instanceMatrix.needsUpdate = true;
    this.isletWaterfallInstanced.instanceMatrix.needsUpdate = true;
  }

  private buildClouds(): void {
    const span = Math.max(24, DEFAULT_WORLD_HALF * 2.2);
    const cloudSpecs: ReadonlyArray<{
      ox: number;
      y: number;
      oz: number;
      scale: number;
      speed: number;
      phase: number;
    }> = [
      { ox: -span * 1.15, y: 31, oz: -span * 0.95, scale: 1.9, speed: 0.85, phase: 0.2 },
      { ox: span * 0.15, y: 35, oz: -span * 1.25, scale: 2.2, speed: 0.65, phase: 1.4 },
      { ox: span * 1.1, y: 30, oz: -span * 0.55, scale: 1.75, speed: 0.95, phase: 2.3 },
      { ox: -span * 1.3, y: 34, oz: span * 0.75, scale: 2.05, speed: 0.72, phase: 3.1 },
      { ox: -span * 0.1, y: 38, oz: span * 1.2, scale: 2.3, speed: 0.58, phase: 4.0 },
      { ox: span * 1.05, y: 32, oz: span * 0.95, scale: 1.85, speed: 0.88, phase: 5.2 },
      { ox: -span * 0.65, y: 36, oz: -span * 0.1, scale: 1.7, speed: 0.78, phase: 1.9 },
      { ox: span * 1.35, y: 39, oz: span * 0.25, scale: 2.1, speed: 0.68, phase: 2.8 },
    ];

    const totalPuffs = cloudSpecs.length * CLOUD_PUFF_OFFSETS.length;
    this.cloudInstancedMesh = new THREE.InstancedMesh(
      this.cloudPuffGeo,
      this.cloudMat,
      totalPuffs,
    );
    this.cloudInstancedMesh.name = "cloud_puffs_instanced";
    this.cloudInstancedMesh.frustumCulled = false;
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
    let idx = 0;
    for (const cloud of this.clouds) {
      const cy =
        cloud.baseY +
        this.cloudYOffset +
        Math.sin(elapsedSec * 0.45 + cloud.bobPhase) * 0.35;
      const clusterScale = cloud.scale * puffUniformScale;
      for (const puff of CLOUD_PUFF_OFFSETS) {
        this.cloudDummy.position.set(
          cloud.x + puff[0] * clusterScale,
          cy + puff[1] * clusterScale,
          cloud.z + puff[2] * clusterScale,
        );
        this.cloudDummy.rotation.set(0, 0, 0);
        this.cloudDummy.scale.set(
          puff[3] * 1.15 * clusterScale,
          puff[3] * 0.72 * clusterScale,
          puff[3] * clusterScale,
        );
        this.cloudDummy.updateMatrix();
        this.cloudInstancedMesh.setMatrixAt(idx, this.cloudDummy.matrix);
        idx += 1;
      }
    }
    this.cloudInstancedMesh.instanceMatrix.needsUpdate = true;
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
