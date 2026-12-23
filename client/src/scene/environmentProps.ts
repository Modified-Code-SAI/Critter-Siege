import * as THREE from "three";
import {
  clamp01,
  createSeededRng,
  sampleBridgeDeckY,
  type DestructibleBridgeState,
  type GuildId,
  type HazardState,
  type SdfWorld,
  type ThemeId,
  type Vec3,
  type WatchtowerAnchor,
} from "@critter/shared";
import {
  getCachedPropModel,
  loadPropModel,
  type PropLandmarkKind,
} from "./modelLoader.js";
import {
  disposeObjectTree,
  drawTiledCanvas,
  getSharedGlowTexture,
  isFiniteVec3,
} from "./vfxShared.js";

const ZERO_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);
const ALPINE_FROST_TINT = new THREE.Color(0xdcf0ff);

/** Signature cloth pennant colors per Archipelago Guild mounted on fortress watchtowers. */
export const GUILD_PENNANT_COLORS: Readonly<Record<GuildId, number>> = {
  burrow_engineers: 0xf59e0b,
  ridge_raiders: 0xea580c,
  canopy_flyers: 0x10b981,
  ironback_citadel: 0xd97706,
};

interface BiomePropPalette {
  readonly pineHueBase: number;
  readonly pineHueSpan: number;
  readonly pineSat: number;
  readonly pineLightBase: number;
  readonly pineTopFrostTint: number;
  readonly oakHueBase: number;
  readonly oakHueSpan: number;
  readonly oakSat: number;
  readonly oakLightBase: number;
  readonly shrubHueBase: number;
  readonly shrubHueStep: number;
  readonly shrubSat: number;
  readonly shrubLightBase: number;
  readonly tuftColorHex: number;
  readonly mossCapColorHex: number;
  readonly boulderWarmHue: number;
  readonly boulderWarmSat: number;
  readonly boulderWarmLight: number;
  readonly boulderCoolHue: number;
  readonly boulderCoolSat: number;
  readonly boulderCoolLight: number;
  readonly boulderWarmRatio: number;
  readonly flowerPalette: readonly number[];
  readonly gnarledPineNeedleHex: number;
}

const BIOME_PROP_PALETTES: Readonly<Record<ThemeId, BiomePropPalette>> = {
  emerald_spire: {
    pineHueBase: 0.25,
    pineHueSpan: 0.05,
    pineSat: 0.42,
    pineLightBase: 0.3,
    pineTopFrostTint: 0,
    oakHueBase: 0.2,
    oakHueSpan: 0.05,
    oakSat: 0.42,
    oakLightBase: 0.36,
    shrubHueBase: 0.21,
    shrubHueStep: 0.012,
    shrubSat: 0.44,
    shrubLightBase: 0.35,
    tuftColorHex: 0x8d944a,
    mossCapColorHex: 0x7e8846,
    boulderWarmHue: 0.07,
    boulderWarmSat: 0.34,
    boulderWarmLight: 0.52,
    boulderCoolHue: 0.58,
    boulderCoolSat: 0.12,
    boulderCoolLight: 0.5,
    boulderWarmRatio: 0.48,
    flowerPalette: [0xffd84a, 0xff7062, 0x6ce5ff, 0xd896ff],
    gnarledPineNeedleHex: 0x529264,
  },
  canyon_arch: {
    pineHueBase: 0.15,
    pineHueSpan: 0.05,
    pineSat: 0.52,
    pineLightBase: 0.41,
    pineTopFrostTint: 0,
    oakHueBase: 0.13,
    oakHueSpan: 0.06,
    oakSat: 0.54,
    oakLightBase: 0.46,
    shrubHueBase: 0.16,
    shrubHueStep: 0.013,
    shrubSat: 0.48,
    shrubLightBase: 0.45,
    tuftColorHex: 0xb0a44c,
    mossCapColorHex: 0x959448,
    boulderWarmHue: 0.045,
    boulderWarmSat: 0.48,
    boulderWarmLight: 0.48,
    boulderCoolHue: 0.08,
    boulderCoolSat: 0.32,
    boulderCoolLight: 0.54,
    boulderWarmRatio: 0.8,
    flowerPalette: [0xffc83d, 0xff6440, 0xfff0a8, 0xf276b8],
    gnarledPineNeedleHex: 0x8c8d48,
  },
  twin_pillars: {
    pineHueBase: 0.42,
    pineHueSpan: 0.05,
    pineSat: 0.52,
    pineLightBase: 0.36,
    pineTopFrostTint: 0,
    oakHueBase: 0.37,
    oakHueSpan: 0.06,
    oakSat: 0.5,
    oakLightBase: 0.45,
    shrubHueBase: 0.39,
    shrubHueStep: 0.013,
    shrubSat: 0.5,
    shrubLightBase: 0.44,
    tuftColorHex: 0x4cb584,
    mossCapColorHex: 0x4c9e7e,
    boulderWarmHue: 0.54,
    boulderWarmSat: 0.1,
    boulderWarmLight: 0.6,
    boulderCoolHue: 0.58,
    boulderCoolSat: 0.16,
    boulderCoolLight: 0.52,
    boulderWarmRatio: 0.15,
    flowerPalette: [0xf6fff8, 0x74eaff, 0xffe46b, 0xff8a7a],
    gnarledPineNeedleHex: 0x3f8f78,
  },
  mountain_spine: {
    pineHueBase: 0.49,
    pineHueSpan: 0.05,
    pineSat: 0.44,
    pineLightBase: 0.35,
    pineTopFrostTint: 0.28,
    oakHueBase: 0.43,
    oakHueSpan: 0.05,
    oakSat: 0.4,
    oakLightBase: 0.44,
    shrubHueBase: 0.45,
    shrubHueStep: 0.012,
    shrubSat: 0.42,
    shrubLightBase: 0.42,
    tuftColorHex: 0x529c7e,
    mossCapColorHex: 0x689a8c,
    boulderWarmHue: 0.59,
    boulderWarmSat: 0.1,
    boulderWarmLight: 0.62,
    boulderCoolHue: 0.6,
    boulderCoolSat: 0.14,
    boulderCoolLight: 0.54,
    boulderWarmRatio: 0.12,
    flowerPalette: [0xf4f9ff, 0xa89cff, 0x74d4ff, 0xffe994],
    gnarledPineNeedleHex: 0x427c72,
  },
};

const BIOME_CLIFF_BUTTRESS_COLORS: Readonly<Record<ThemeId, number>> = {
  emerald_spire: 0xe6b482,
  canyon_arch: 0xc86440,
  twin_pillars: 0x8995a0,
  mountain_spine: 0x8692a4,
};

function getBiomePropPalette(theme: ThemeId): BiomePropPalette {
  return BIOME_PROP_PALETTES[theme] ?? BIOME_PROP_PALETTES.emerald_spire;
}

/** Result of 4-point cardinal perimeter footing validation for wide set-piece landmarks. */
export interface LandmarkFootingResult {
  readonly supported: boolean;
  readonly minY: number;
}

/**
 * Verify 4-point cardinal perimeter terrain support around a candidate landmark position
 * so wide landmarks (watchtower, ruin_arch, gnarled_pine) never overhang sheer cliff rims.
 */
export function hasSolidLandmarkFooting(
  world: SdfWorld,
  pos: Vec3,
  radius = 1.15,
): LandmarkFootingResult {
  if (!isFiniteVec3(pos) || !Number.isFinite(radius) || radius <= 0) {
    return { supported: false, minY: pos.y };
  }
  const offsets: ReadonlyArray<readonly [number, number]> = [
    [radius, 0],
    [-radius, 0],
    [0, radius],
    [0, -radius],
  ];
  let minY = pos.y;
  for (const [ox, oz] of offsets) {
    const px = pos.x + ox;
    const pz = pos.z + oz;
    const sy = world.getSurfaceY(px, pz);
    if (sy === null || !Number.isFinite(sy)) {
      return { supported: false, minY };
    }
    if (Math.abs(sy - pos.y) > 0.65) {
      return { supported: false, minY };
    }
    const n = world.sampleNormal(px, sy, pz);
    if (!Number.isFinite(n.y) || n.y < 0.58) {
      return { supported: false, minY };
    }
    if (sy < minY) {
      minY = sy;
    }
  }
  return { supported: true, minY };
}

interface InstancedBinding {
  mesh: THREE.InstancedMesh;
  index: number;
  savedMatrix?: THREE.Matrix4;
  occlusionAttr?: THREE.InstancedBufferAttribute;
}

/** Optional configuration for {@link EnvironmentProps}. */
export interface EnvironmentPropsOptions {
  readonly ambientWildlifeEnabled?: boolean;
  readonly shadowsEnabled?: boolean;
}

const PROP_BAYER_4X4_GLSL = `float propBayer4x4( vec2 fragCoord ) {
  int bx = int( mod( floor( fragCoord.x ), 4.0 ) );
  int by = int( mod( floor( fragCoord.y ), 4.0 ) );
  int bIdx = by * 4 + bx;
  if ( bIdx == 0 ) return 0.0 / 16.0;
  if ( bIdx == 1 ) return 8.0 / 16.0;
  if ( bIdx == 2 ) return 2.0 / 16.0;
  if ( bIdx == 3 ) return 10.0 / 16.0;
  if ( bIdx == 4 ) return 12.0 / 16.0;
  if ( bIdx == 5 ) return 4.0 / 16.0;
  if ( bIdx == 6 ) return 14.0 / 16.0;
  if ( bIdx == 7 ) return 6.0 / 16.0;
  if ( bIdx == 8 ) return 3.0 / 16.0;
  if ( bIdx == 9 ) return 11.0 / 16.0;
  if ( bIdx == 10 ) return 1.0 / 16.0;
  if ( bIdx == 11 ) return 9.0 / 16.0;
  if ( bIdx == 12 ) return 15.0 / 16.0;
  if ( bIdx == 13 ) return 7.0 / 16.0;
  if ( bIdx == 14 ) return 13.0 / 16.0;
  return 5.0 / 16.0;
}`;

function attachOcclusionAttribute(
  geometry: THREE.BufferGeometry,
  count: number,
): THREE.InstancedBufferAttribute {
  const arr = new Float32Array(count);
  arr.fill(1.0);
  const attr = new THREE.InstancedBufferAttribute(arr, 1);
  attr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("aOcclusion", attr);
  return attr;
}

function applyInstancedOcclusionDitherShader(
  material: THREE.MeshStandardMaterial,
  cacheTag: string,
): void {
  material.customProgramCacheKey = (): string => cacheTag;
  material.onBeforeCompile = (shader): void => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute float aOcclusion;
varying float vPropOcclusion;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
vPropOcclusion = aOcclusion;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying float vPropOcclusion;
${PROP_BAYER_4X4_GLSL}`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
if ( vPropOcclusion < 0.99 ) {
  if ( vPropOcclusion <= 0.02 || vPropOcclusion < propBayer4x4( gl_FragCoord.xy ) ) {
    discard;
  }
}`,
      );
  };
}

function applyLandmarkOcclusionDitherShader(
  material: THREE.MeshStandardMaterial,
  occlusionUniform: { value: number },
  cacheTag: string,
): void {
  material.userData.occlusionUniform = occlusionUniform;
  material.customProgramCacheKey = (): string => cacheTag;
  material.onBeforeCompile = (shader): void => {
    shader.uniforms.uLandmarkOcclusion = occlusionUniform;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform float uLandmarkOcclusion;
${PROP_BAYER_4X4_GLSL}`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
if ( uLandmarkOcclusion < 0.99 ) {
  if ( uLandmarkOcclusion <= 0.02 || uLandmarkOcclusion < propBayer4x4( gl_FragCoord.xy ) ) {
    discard;
  }
}`,
      );
  };
}

function createContactShadowTexture(): THREE.Texture {
  if (typeof document !== "undefined") {
    const size = 64;
    const half = size * 0.5;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
      grad.addColorStop(0.0, "rgba(18, 28, 38, 0.72)");
      grad.addColorStop(0.42, "rgba(18, 28, 38, 0.42)");
      grad.addColorStop(0.75, "rgba(18, 28, 38, 0.14)");
      grad.addColorStop(1.0, "rgba(18, 28, 38, 0.0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
      const tex = new THREE.CanvasTexture(canvas);
      tex.needsUpdate = true;
      return tex;
    }
  }
  const size = 16;
  const data = new Uint8Array(size * size * 4);
  const c = (size - 1) * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot((x - c) / c, (y - c) / c);
      const gauss = Math.exp(-d * d * 3.2);
      const idx = (y * size + x) * 4;
      data[idx] = 18;
      data[idx + 1] = 28;
      data[idx + 2] = 38;
      data[idx + 3] = Math.round(clamp01(gauss) * 185);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** Metadata describing a scenery prop undermined when its supporting terrain is carved away. */
export interface CollapsedPropInfo {
  kind: "tree" | "watchtower" | "ruin_arch" | "boulder" | "shrub";
  position: Vec3;
  scale: number;
  color: number;
  rotationY: number;
}

interface TrackedPropAnchor {
  category: "tree" | "flora" | "boulder" | "landmark";
  collapseKind: CollapsedPropInfo["kind"];
  pos: Vec3;
  scale: number;
  color: number;
  rotationY: number;
  visible: boolean;
  aimHidden?: boolean;
  bindings: InstancedBinding[];
  landmarkGroup?: THREE.Group;
  landmarkOcclusionUniform?: { value: number };
  contactShadowIndex?: number;
  glbKind?: PropLandmarkKind;
}

interface HazardVisual {
  type: HazardState["type"];
  group: THREE.Group;
  pulseMaterials: THREE.MeshStandardMaterial[];
  warningRing?: THREE.Mesh;
  steamPuffs?: THREE.Mesh[];
  glowHalo?: THREE.Sprite;
  glowBaseScale?: number;
  groundPool?: THREE.Mesh;
  groundPoolBaseOpacity?: number;
  phaseOffset: number;
}

interface WindSwayOptions {
  minY: number;
  heightSpan: number;
  amp: number;
  freq: number;
  baseSway: number;
}

/** Quantitative scenery & hazard counts for diagnostics and tests. */
export interface EnvironmentPropCounts {
  trees: number;
  flora: number;
  boulders: number;
  landmarks: number;
  activeHazards: number;
}

/** Query describing active over-the-shoulder camera and critter position for strict camera-to-critter prop clearing. */
export interface AimOcclusionQuery {
  readonly cameraPos: Vec3;
  readonly critterPos: Vec3;
}

/** Lightweight 2D spatial hash grid for O(1) average placement spacing queries on Duel & Grand islands. */
class SpatialGrid2D {
  private readonly cellSize: number;
  private readonly buckets = new Map<number, Vec3[]>();

  public constructor(cellSize: number) {
    this.cellSize = Math.max(0.5, cellSize);
  }

  public insert(pos: Vec3): void {
    const cx = Math.floor(pos.x / this.cellSize);
    const cz = Math.floor(pos.z / this.cellSize);
    const key = ((cx + 4096) << 14) ^ (cz + 4096);
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = [];
      this.buckets.set(key, bucket);
    }
    bucket.push(pos);
  }

  public isClear(pos: Vec3, minDist: number): boolean {
    const minSq = minDist * minDist;
    const span = Math.ceil(minDist / this.cellSize);
    const cx0 = Math.floor(pos.x / this.cellSize);
    const cz0 = Math.floor(pos.z / this.cellSize);
    for (let dx = -span; dx <= span; dx++) {
      for (let dz = -span; dz <= span; dz++) {
        const key = ((cx0 + dx + 4096) << 14) ^ (cz0 + dz + 4096);
        const bucket = this.buckets.get(key);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const item = bucket[i];
          if (item && distSq3(pos, item) < minSq) {
            return false;
          }
        }
      }
    }
    return true;
  }
}

/**
 * Determine whether a scenery prop at `propPos` is strictly wedged between the camera
 * and the critter's back/pivot (`critterPos.y + 0.9`).
 * Props ahead of the critter and ground flora always stay visible.
 */
export function shouldHidePropForAim(
  propPos: Vec3,
  category: "tree" | "flora" | "boulder" | "landmark",
  query: AimOcclusionQuery,
): boolean {
  if (category === "flora") {
    return false;
  }
  if (
    !isFiniteVec3(propPos) ||
    !isFiniteVec3(query.cameraPos) ||
    !isFiniteVec3(query.critterPos)
  ) {
    return false;
  }

  const ax = query.cameraPos.x;
  const ay = query.cameraPos.y;
  const az = query.cameraPos.z;

  const hx = query.critterPos.x;
  const hy = query.critterPos.y + 0.9;
  const hz = query.critterPos.z;

  const abx = hx - ax;
  const aby = hy - ay;
  const abz = hz - az;
  const segLen = Math.hypot(abx, aby, abz);
  if (segLen <= 1e-4) {
    return false;
  }

  const ux = abx / segLen;
  const uy = aby / segLen;
  const uz = abz / segLen;

  let maxHeight: number;
  let radius: number;
  if (category === "tree") {
    maxHeight = 4.6;
    radius = 2.2;
  } else if (category === "landmark") {
    maxHeight = 5.0;
    radius = 2.4;
  } else {
    maxHeight = 1.6;
    radius = 1.6;
  }

  const midY = propPos.y + maxHeight * 0.5;
  const rawProj =
    (propPos.x - ax) * ux + (midY - ay) * uy + (propPos.z - az) * uz;

  const minProj = -0.8;
  const maxProj = segLen > 0.35 ? segLen - 0.25 : segLen;
  if (rawProj < minProj || rawProj > maxProj) {
    return false;
  }

  const clampedProj = Math.max(0, Math.min(maxProj, rawProj));
  const cx = ax + ux * clampedProj;
  const cy = ay + uy * clampedProj;
  const cz = az + uz * clampedProj;

  const py = Math.max(propPos.y, Math.min(propPos.y + maxHeight, cy));
  const exactProj =
    (propPos.x - ax) * ux + (py - ay) * uy + (propPos.z - az) * uz;
  if (exactProj < minProj || exactProj > maxProj) {
    return false;
  }

  const dist = Math.hypot(propPos.x - cx, py - cy, propPos.z - cz);
  return dist <= radius;
}

/**
 * Bake a smooth vertical vertex-color AO gradient onto `geometry` using its Y bounds
 * so foliage crowns have cool shaded undersides & sunlit tips, and trunks/rocks feel grounded.
 */
function bakeVerticalVertexGradient(
  geometry: THREE.BufferGeometry,
  bottomRgb: readonly [number, number, number],
  topRgb: readonly [number, number, number],
): void {
  const pos = geometry.getAttribute("position");
  if (!(pos instanceof THREE.BufferAttribute) || pos.count === 0) {
    return;
  }

  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const spanY = Math.max(1e-5, maxY - minY);
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const t = clamp01((pos.getY(i) - minY) / spanY);
    const smoothT = t * t * (3.0 - 2.0 * t);
    colors[i * 3] = clamp01(
      bottomRgb[0] + (topRgb[0] - bottomRgb[0]) * smoothT,
    );
    colors[i * 3 + 1] = clamp01(
      bottomRgb[1] + (topRgb[1] - bottomRgb[1]) * smoothT,
    );
    colors[i * 3 + 2] = clamp01(
      bottomRgb[2] + (topRgb[2] - bottomRgb[2]) * smoothT,
    );
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
}

/**
 * Deterministically displace boulder vertices along their normalized direction
 * so shared rocks read as weathered sculpted stone rather than uniform polyhedra.
 */
function perturbBoulderGeometry(geometry: THREE.BufferGeometry): void {
  const pos = geometry.getAttribute("position");
  if (!(pos instanceof THREE.BufferAttribute) || pos.count === 0) {
    return;
  }

  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const len = Math.hypot(vx, vy, vz);
    if (len < 1e-6) {
      continue;
    }
    const nx = vx / len;
    const ny = vy / len;
    const nz = vz / len;

    const waveA = Math.sin(nx * 3.7 + ny * 2.9 - nz * 4.1) * 0.12;
    const waveB = Math.cos(nz * 5.3 - nx * 4.4 + ny * 3.1) * 0.065;
    const ridge = Math.sin((nx - nz) * 6.1 + ny * 2.2) * 0.035;
    const flatBase = ny < -0.22 ? 1.0 + (ny + 0.22) * 0.18 : 1.0;
    const scale = Math.max(0.72, (1.0 + waveA + waveB + ridge) * flatBase);

    pos.setXYZ(i, vx * scale, vy * scale, vz * scale);
  }

  pos.needsUpdate = true;
  geometry.computeVertexNormals();
}

/**
 * Build a fuller 5-blade splayed tapered grass cluster (BufferGeometry, zero BoxGeometry)
 * anchored at y = 0 with grounded dark-base-to-sunlit-tip vertex colors.
 */
function createSculptedGrassTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const bladeSpecs: ReadonlyArray<{
    angle: number;
    height: number;
    lean: number;
    width: number;
    offset: number;
  }> = [
    { angle: 0.14, height: 0.5, lean: 0.18, width: 0.072, offset: 0.024 },
    { angle: 1.38, height: 0.44, lean: 0.2, width: 0.066, offset: 0.032 },
    { angle: 2.66, height: 0.47, lean: 0.17, width: 0.07, offset: 0.026 },
    { angle: 3.92, height: 0.39, lean: 0.21, width: 0.062, offset: 0.034 },
    { angle: 5.18, height: 0.42, lean: 0.15, width: 0.064, offset: 0.028 },
  ];

  const baseColor: readonly [number, number, number] = [0.46, 0.62, 0.42];
  const midColor: readonly [number, number, number] = [0.74, 0.88, 0.62];
  const tipColor: readonly [number, number, number] = [0.98, 1.0, 0.78];

  const pushVert = (
    x: number,
    y: number,
    z: number,
    rgb: readonly [number, number, number],
  ): number => {
    const idx = positions.length / 3;
    positions.push(x, y, z);
    colors.push(rgb[0], rgb[1], rgb[2]);
    return idx;
  };

  for (const blade of bladeSpecs) {
    const dirX = Math.cos(blade.angle);
    const dirZ = Math.sin(blade.angle);
    const sideX = -dirZ;
    const sideZ = dirX;

    const bx = dirX * blade.offset;
    const bz = dirZ * blade.offset;
    const mx = bx + dirX * blade.lean * 0.42;
    const my = blade.height * 0.54;
    const mz = bz + dirZ * blade.lean * 0.42;
    const tx = bx + dirX * blade.lean;
    const ty = blade.height;
    const tz = bz + dirZ * blade.lean;

    const w0 = blade.width * 0.5;
    const w1 = blade.width * 0.32;
    const fold = blade.width * 0.22;

    // Slight V-fold along center spine gives natural 3D light catch from all camera angles
    const bL = pushVert(bx - sideX * w0, 0, bz - sideZ * w0, baseColor);
    const bC = pushVert(bx + dirX * fold, 0, bz + dirZ * fold, baseColor);
    const bR = pushVert(bx + sideX * w0, 0, bz + sideZ * w0, baseColor);

    const mL = pushVert(mx - sideX * w1, my, mz - sideZ * w1, midColor);
    const mC = pushVert(
      mx + dirX * (fold * 0.7),
      my,
      mz + dirZ * (fold * 0.7),
      midColor,
    );
    const mR = pushVert(mx + sideX * w1, my, mz + sideZ * w1, midColor);

    const tip = pushVert(tx, ty, tz, tipColor);

    // Lower left & right quads + upper left & right tapered tip triangles
    indices.push(
      bL,
      bC,
      mC,
      bL,
      mC,
      mL,
      bC,
      bR,
      mR,
      bC,
      mR,
      mC,
      mL,
      mC,
      tip,
      mC,
      mR,
      tip,
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Create 3 shared hand-painted storybook 256x256 CanvasTextures (32x32 DataTexture headless fallback)
 * for foliage canopies, bark trunks, and chiseled boulders. Owned & disposed once by EnvironmentProps.
 */
function createHandPaintedPropTextures(): {
  foliagePaintTexture: THREE.Texture;
  barkPaintTexture: THREE.Texture;
  rockPaintTexture: THREE.Texture;
} {
  const configure = (tex: THREE.Texture): THREE.Texture => {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  };

  if (typeof document !== "undefined") {
    const size = 256;
    const foliageCanvas = document.createElement("canvas");
    foliageCanvas.width = size;
    foliageCanvas.height = size;
    const barkCanvas = document.createElement("canvas");
    barkCanvas.width = size;
    barkCanvas.height = size;
    const rockCanvas = document.createElement("canvas");
    rockCanvas.width = size;
    rockCanvas.height = size;

    const fCtx = foliageCanvas.getContext("2d");
    const bCtx = barkCanvas.getContext("2d");
    const rCtx = rockCanvas.getContext("2d");

    if (fCtx && bCtx && rCtx) {
      // 1. Hand-painted gouache leafy dapple clusters (softened shadow tones for clean painterly canopies)
      const fRng = createSeededRng(0x5f31a7);
      fCtx.fillStyle = "#9fd082";
      fCtx.fillRect(0, 0, size, size);

      const washPalette: readonly string[] = [
        "#5f947c",
        "#70a686",
        "#9fd080",
        "#b6dd8e",
        "#d8ef97",
      ];
      for (let i = 0; i < 42; i++) {
        const x = fRng() * size;
        const y = fRng() * size;
        const rx = 20 + fRng() * 34;
        const ry = 14 + fRng() * 24;
        const angle = fRng() * Math.PI;
        const color = washPalette[Math.floor(fRng() * washPalette.length)] ?? "#9fd080";
        const alpha = 0.2 + fRng() * 0.18;
        drawTiledCanvas(size, x, y, Math.max(rx, ry) + 4, (dx, dy) => {
          fCtx.save();
          fCtx.translate(dx, dy);
          fCtx.rotate(angle);
          fCtx.globalAlpha = alpha;
          fCtx.fillStyle = color;
          fCtx.beginPath();
          fCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
          fCtx.fill();
          fCtx.restore();
        });
      }

      const leafPalette: readonly string[] = [
        "#5f947c",
        "#72aa84",
        "#8dc47e",
        "#a4d484",
        "#c5e68e",
        "#e8f5a2",
      ];
      for (let i = 0; i < 210; i++) {
        const x = fRng() * size;
        const y = fRng() * size;
        const len = 8 + fRng() * 16;
        const wid = 4 + fRng() * 8;
        const angle = fRng() * Math.PI * 2;
        const color = leafPalette[Math.floor(fRng() * leafPalette.length)] ?? "#a4d484";
        const alpha = 0.32 + fRng() * 0.3;
        drawTiledCanvas(size, x, y, len + 4, (dx, dy) => {
          fCtx.save();
          fCtx.translate(dx, dy);
          fCtx.rotate(angle);
          fCtx.globalAlpha = alpha;
          fCtx.fillStyle = color;
          fCtx.beginPath();
          fCtx.ellipse(0, 0, len * 0.5, wid * 0.5, 0, 0, Math.PI * 2);
          fCtx.fill();
          fCtx.restore();
        });
      }
      fCtx.globalAlpha = 1.0;

      // 2. Warm hand-painted vertical bark grain ridges, burnt-sienna strokes & dark wood crevices
      const bRng = createSeededRng(0x8c24d1);
      bCtx.fillStyle = "#9b6440";
      bCtx.fillRect(0, 0, size, size);

      const barkStripes: readonly string[] = [
        "#7d482a",
        "#9f6540",
        "#b87c4f",
        "#c98e5e",
        "#8a5030",
      ];
      const ridgeCount = 16;
      for (let r = 0; r < ridgeCount; r++) {
        const baseX = (r / ridgeCount) * size;
        const col = barkStripes[r % barkStripes.length] ?? "#9f6540";
        const ridgeW = size / ridgeCount + 4;
        bCtx.fillStyle = col;
        bCtx.globalAlpha = 0.68;
        bCtx.beginPath();
        for (let step = 0; step <= 32; step++) {
          const v = step / 32;
          const y = v * size;
          const wobble =
            Math.sin(v * Math.PI * 2 * 2 + r * 1.4) * 4.5 +
            Math.cos(v * Math.PI * 2 * 4 - r * 2.1) * 2.0;
          const x = baseX + wobble;
          if (step === 0) {
            bCtx.moveTo(x, y);
          } else {
            bCtx.lineTo(x, y);
          }
        }
        for (let step = 32; step >= 0; step--) {
          const v = step / 32;
          const y = v * size;
          const wobble =
            Math.sin(v * Math.PI * 2 * 2 + r * 1.4) * 4.5 +
            Math.cos(v * Math.PI * 2 * 4 - r * 2.1) * 2.0;
          bCtx.lineTo(baseX + wobble + ridgeW, y);
        }
        bCtx.closePath();
        bCtx.fill();
      }

      // Vertical sunlit grain highlights & deep painted bark crevices
      for (let r = 0; r < ridgeCount; r++) {
        const baseX = (r / ridgeCount) * size;
        for (const ox of [-size, 0, size]) {
          // Sunlit warm ridge edge
          bCtx.save();
          bCtx.strokeStyle = "#deb181";
          bCtx.lineWidth = 2.4;
          bCtx.globalAlpha = 0.56;
          bCtx.beginPath();
          for (let step = 0; step <= 32; step++) {
            const v = step / 32;
            const y = v * size;
            const x =
              baseX +
              ox +
              3.2 +
              Math.sin(v * Math.PI * 2 * 2 + r * 1.4) * 4.5 +
              Math.cos(v * Math.PI * 2 * 4 - r * 2.1) * 2.0;
            if (step === 0) bCtx.moveTo(x, y);
            else bCtx.lineTo(x, y);
          }
          bCtx.stroke();

          // Dark recessed wood crevice
          bCtx.strokeStyle = "#3f2113";
          bCtx.lineWidth = r % 3 === 0 ? 3.2 : 2.1;
          bCtx.globalAlpha = 0.85;
          bCtx.beginPath();
          for (let step = 0; step <= 32; step++) {
            const v = step / 32;
            const y = v * size;
            const x =
              baseX +
              ox +
              Math.sin(v * Math.PI * 2 * 2 + r * 1.4) * 4.5 +
              Math.cos(v * Math.PI * 2 * 4 - r * 2.1) * 2.0;
            if (step === 0) bCtx.moveTo(x, y);
            else bCtx.lineTo(x, y);
          }
          bCtx.stroke();
          bCtx.restore();
        }
      }

      // Subtle painted bark chips & wood knot accents
      for (let i = 0; i < 45; i++) {
        const x = bRng() * size;
        const y = bRng() * size;
        const rx = 2.5 + bRng() * 4.5;
        const ry = 10 + bRng() * 20;
        const tone = i % 3 === 0 ? "#d9a976" : i % 2 === 0 ? "#69381f" : "#ae6f44";
        drawTiledCanvas(size, x, y, ry + 4, (dx, dy) => {
          bCtx.save();
          bCtx.globalAlpha = 0.34;
          bCtx.fillStyle = tone;
          bCtx.beginPath();
          bCtx.ellipse(dx, dy, rx, ry, 0, 0, Math.PI * 2);
          bCtx.fill();
          bCtx.restore();
        });
      }
      bCtx.globalAlpha = 1.0;

      // 3. Hand-painted chiseled stone facets, warm ochre/cream edge highlights & hairline fissures
      const rRng = createSeededRng(0x3a91e5);
      rCtx.fillStyle = "#b4aba0";
      rCtx.fillRect(0, 0, size, size);

      const facetColors: readonly string[] = [
        "#d8c39f",
        "#c9b18d",
        "#b9b0a6",
        "#9d968e",
        "#828a96",
        "#e6d5b4",
      ];
      for (let i = 0; i < 95; i++) {
        const x = rRng() * size;
        const y = rRng() * size;
        const rad = 14 + rRng() * 28;
        const sides = 5 + Math.floor(rRng() * 3);
        const rot = rRng() * Math.PI * 2;
        const fill = facetColors[Math.floor(rRng() * facetColors.length)] ?? "#b9b0a6";
        const alpha = 0.34 + rRng() * 0.3;

        drawTiledCanvas(size, x, y, rad + 6, (dx, dy) => {
          rCtx.save();
          rCtx.translate(dx, dy);
          rCtx.rotate(rot);
          rCtx.globalAlpha = alpha;
          rCtx.fillStyle = fill;
          rCtx.beginPath();
          for (let s = 0; s < sides; s++) {
            const a = (s / sides) * Math.PI * 2;
            const rScale = 0.72 + ((s * 37 + i) % 5) * 0.08;
            const vx = Math.cos(a) * rad * rScale;
            const vy = Math.sin(a) * rad * rScale;
            if (s === 0) rCtx.moveTo(vx, vy);
            else rCtx.lineTo(vx, vy);
          }
          rCtx.closePath();
          rCtx.fill();

          // Subtle painted stone facet edge glint (softened to avoid Voronoi cobweb lines)
          if (i % 2 === 0) {
            rCtx.globalAlpha = 0.08;
            rCtx.strokeStyle = "#f2e5cb";
            rCtx.lineWidth = 1.1;
            rCtx.stroke();
          }
          rCtx.restore();
        });
      }

      // Layered painterly horizontal sedimentary sandstone strata brush bands
      const strataColors: readonly string[] = [
        "#d8b382",
        "#ebd2ab",
        "#a88462",
        "#c9a278",
      ];
      for (let s = 0; s < 18; s++) {
        const baseY = ((s + rRng() * 0.7) / 18) * size;
        const bandH = 6 + rRng() * 12;
        const strataFill = strataColors[s % strataColors.length] ?? "#c9a278";
        const strataAlpha = 0.14 + rRng() * 0.08;
        const wavePhase = rRng() * Math.PI * 2;
        const waveAmp = 2.0 + rRng() * 4.0;
        rCtx.save();
        rCtx.globalAlpha = strataAlpha;
        rCtx.fillStyle = strataFill;
        rCtx.beginPath();
        for (let step = 0; step <= 24; step++) {
          const u = step / 24;
          const x = u * size;
          const y = baseY + Math.sin(u * Math.PI * 2 + wavePhase) * waveAmp;
          if (step === 0) rCtx.moveTo(x, y);
          else rCtx.lineTo(x, y);
        }
        for (let step = 24; step >= 0; step--) {
          const u = step / 24;
          const x = u * size;
          const y =
            baseY +
            bandH +
            Math.sin(u * Math.PI * 2 + wavePhase + 0.6) * waveAmp;
          rCtx.lineTo(x, y);
        }
        rCtx.closePath();
        rCtx.fill();
        rCtx.restore();
      }

      // Crisp dark hairline stone fissure cracks + subtle cream highlight lip
      for (let i = 0; i < 28; i++) {
        const x = rRng() * size;
        const y = rRng() * size;
        const angle = rRng() * Math.PI * 2;
        const len1 = 16 + rRng() * 26;
        const len2 = 12 + rRng() * 22;
        const bend = (rRng() - 0.5) * 0.9;
        const margin = len1 + len2 + 6;

        drawTiledCanvas(size, x, y, margin, (dx, dy) => {
          const x1 = dx + Math.cos(angle) * len1;
          const y1 = dy + Math.sin(angle) * len1;
          const x2 = x1 + Math.cos(angle + bend) * len2;
          const y2 = y1 + Math.sin(angle + bend) * len2;

          rCtx.save();
          rCtx.lineCap = "round";
          rCtx.strokeStyle = "#f0e1c4";
          rCtx.lineWidth = 1.6;
          rCtx.globalAlpha = 0.24;
          rCtx.beginPath();
          rCtx.moveTo(dx + 1.4, dy + 1.4);
          rCtx.lineTo(x1 + 1.4, y1 + 1.4);
          rCtx.lineTo(x2 + 1.4, y2 + 1.4);
          rCtx.stroke();

          rCtx.strokeStyle = "#5c4e44";
          rCtx.lineWidth = 1.4;
          rCtx.globalAlpha = 0.22;
          rCtx.beginPath();
          rCtx.moveTo(dx, dy);
          rCtx.lineTo(x1, y1);
          rCtx.lineTo(x2, y2);
          rCtx.stroke();
          rCtx.restore();
        });
      }
      rCtx.globalAlpha = 1.0;

      return {
        foliagePaintTexture: configure(new THREE.CanvasTexture(foliageCanvas)),
        barkPaintTexture: configure(new THREE.CanvasTexture(barkCanvas)),
        rockPaintTexture: configure(new THREE.CanvasTexture(rockCanvas)),
      };
    }
  }

  // Compact deterministic 32x32 DataTexture fallback for headless Node / Vitest
  const size = 32;
  const foliageData = new Uint8Array(size * size * 4);
  const barkData = new Uint8Array(size * size * 4);
  const rockData = new Uint8Array(size * size * 4);
  const tau = Math.PI * 2;

  for (let py = 0; py < size; py++) {
    const v = py / size;
    for (let px = 0; px < size; px++) {
      const u = px / size;
      const idx = (py * size + px) * 4;

      const leafWave =
        0.5 +
        0.3 * Math.sin(u * tau * 3 + Math.cos(v * tau * 3)) +
        0.2 * Math.cos(v * tau * 5 - u * tau * 2);
      foliageData[idx] = Math.round(clamp01(0.38 + leafWave * 0.52) * 255);
      foliageData[idx + 1] = Math.round(clamp01(0.56 + leafWave * 0.4) * 255);
      foliageData[idx + 2] = Math.round(clamp01(0.42 + leafWave * 0.22) * 255);
      foliageData[idx + 3] = 255;

      const barkGroove = 0.5 + 0.5 * Math.sin(u * tau * 6 + Math.sin(v * tau * 2) * 0.8);
      barkData[idx] = Math.round(clamp01(0.42 + barkGroove * 0.4) * 255);
      barkData[idx + 1] = Math.round(clamp01(0.25 + barkGroove * 0.28) * 255);
      barkData[idx + 2] = Math.round(clamp01(0.15 + barkGroove * 0.18) * 255);
      barkData[idx + 3] = 255;

      const stoneFacet =
        0.5 + 0.35 * Math.sin(u * tau * 4 + v * tau * 3) * Math.cos(v * tau * 4 - u * tau * 2);
      rockData[idx] = Math.round(clamp01(0.58 + stoneFacet * 0.32) * 255);
      rockData[idx + 1] = Math.round(clamp01(0.55 + stoneFacet * 0.3) * 255);
      rockData[idx + 2] = Math.round(clamp01(0.5 + stoneFacet * 0.28) * 255);
      rockData[idx + 3] = 255;
    }
  }

  return {
    foliagePaintTexture: configure(
      new THREE.DataTexture(foliageData, size, size, THREE.RGBAFormat),
    ),
    barkPaintTexture: configure(
      new THREE.DataTexture(barkData, size, size, THREE.RGBAFormat),
    ),
    rockPaintTexture: configure(
      new THREE.DataTexture(rockData, size, size, THREE.RGBAFormat),
    ),
  };
}

function createWoodPlankTexture(): THREE.Texture {
  const configure = (tex: THREE.Texture): THREE.Texture => {
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  };
  if (typeof document !== "undefined") {
    const w = 256;
    const h = 128;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const rng = createSeededRng(0x88b431);
      ctx.fillStyle = "#8a623c";
      ctx.fillRect(0, 0, w, h);
      // Horizontal weathered oak timber grain fibers
      for (let i = 0; i < 64; i++) {
        const y = rng() * h;
        const shade = 0.72 + rng() * 0.45;
        const r = Math.min(255, Math.round(138 * shade));
        const g = Math.min(255, Math.round(98 * shade));
        const b = Math.min(255, Math.round(62 * shade));
        ctx.fillStyle = `rgba(${r},${g},${b},${(0.28 + rng() * 0.35).toFixed(2)})`;
        ctx.fillRect(0, y, w, 1.5 + rng() * 3.0);
      }
      // Subtle bevel edge shadows around plank perimeter
      ctx.fillStyle = "rgba(38, 24, 14, 0.38)";
      ctx.fillRect(0, 0, w, 7);
      ctx.fillRect(0, h - 7, w, 7);
      ctx.fillRect(0, 0, 8, h);
      ctx.fillRect(w - 8, 0, 8, h);
      // Highlight inner top lip
      ctx.fillStyle = "rgba(218, 178, 128, 0.22)";
      ctx.fillRect(8, 7, w - 16, 4);
      // Forged iron nail studs at both ends
      const nails: ReadonlyArray<readonly [number, number]> = [
        [24, 28],
        [24, h - 28],
        [w - 24, 28],
        [w - 24, h - 28],
      ];
      for (const [nx, ny] of nails) {
        ctx.fillStyle = "#2d2a28";
        ctx.beginPath();
        ctx.arc(nx, ny, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#6c6864";
        ctx.beginPath();
        ctx.arc(nx - 1, ny - 1, 1.6, 0, Math.PI * 2);
        ctx.fill();
      }
      return configure(new THREE.CanvasTexture(canvas));
    }
  }
  const size = 16;
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const shade = 0.85 + 0.15 * Math.sin(Math.floor(i / size) * 1.3);
    data[i * 4] = Math.round(138 * shade);
    data[i * 4 + 1] = Math.round(98 * shade);
    data[i * 4 + 2] = Math.round(62 * shade);
    data[i * 4 + 3] = 255;
  }
  return configure(new THREE.DataTexture(data, size, size, THREE.RGBAFormat));
}

function createCharredSoilTexture(): THREE.Texture {
  const configure = (tex: THREE.Texture): THREE.Texture => {
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  };
  if (typeof document !== "undefined") {
    const size = 128;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const half = size * 0.5;
      const grad = ctx.createRadialGradient(half, half, 4, half, half, half - 2);
      grad.addColorStop(0.0, "rgba(24, 16, 10, 0.96)");
      grad.addColorStop(0.42, "rgba(38, 26, 16, 0.88)");
      grad.addColorStop(0.72, "rgba(56, 40, 24, 0.42)");
      grad.addColorStop(1.0, "rgba(56, 40, 24, 0.0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
      const rng = createSeededRng(0x41d2e7);
      // Organic radial scorch cracks & subtle warm ember flecks
      for (let i = 0; i < 16; i++) {
        const a = rng() * Math.PI * 2;
        const r0 = 6 + rng() * 14;
        const r1 = r0 + 14 + rng() * 24;
        ctx.strokeStyle = i % 5 === 0 ? "rgba(180, 72, 24, 0.45)" : "rgba(16, 10, 6, 0.65)";
        ctx.lineWidth = i % 5 === 0 ? 1.5 : 2.0;
        ctx.beginPath();
        ctx.moveTo(half + Math.cos(a) * r0, half + Math.sin(a) * r0);
        ctx.lineTo(half + Math.cos(a + 0.08) * r1, half + Math.sin(a + 0.08) * r1);
        ctx.stroke();
      }
      return configure(new THREE.CanvasTexture(canvas));
    }
  }
  const size = 16;
  const data = new Uint8Array(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const dx = (px + 0.5) / size - 0.5;
      const dy = (py + 0.5) / size - 0.5;
      const d = Math.hypot(dx, dy) * 2.0;
      const a = Math.max(0, 1.0 - d);
      const idx = (py * size + px) * 4;
      data[idx] = 28;
      data[idx + 1] = 20;
      data[idx + 2] = 14;
      data[idx + 3] = Math.round(a * a * 245);
    }
  }
  return configure(new THREE.DataTexture(data, size, size, THREE.RGBAFormat));
}

/**
 * Replace a landmark group's procedural fallback children with a loaded GLB prop clone,
 * cleanly disposing the superseded procedural meshes while protecting cached GLB buffers.
 */
export function attachLandmarkGlb(
  landmarkGroup: THREE.Group,
  glbClone: THREE.Group,
): void {
  for (let i = landmarkGroup.children.length - 1; i >= 0; i--) {
    const child = landmarkGroup.children[i];
    if (!child) continue;
    landmarkGroup.remove(child);
    disposeObjectTree(child);
  }
  landmarkGroup.add(glbClone);
}

/** Kick off an async GLB prop load for a landmark group with stale-load protection. */
export function loadLandmarkGlbIntoGroup(
  kind: PropLandmarkKind,
  landmarkGroup: THREE.Group,
  isStillValid: () => boolean,
  onAttached?: () => void,
): void {
  void loadPropModel(kind).then((clone) => {
    if (!clone) {
      return;
    }
    if (!isStillValid()) {
      if (clone.userData.isCachedGlbClone !== true) {
        disposeObjectTree(clone);
      }
      return;
    }
    attachLandmarkGlb(landmarkGroup, clone);
    onAttached?.();
  });
}

function distSq3(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

interface SkyBirdSpec {
  readonly centerX: number;
  readonly centerZ: number;
  readonly radius: number;
  readonly baseY: number;
  readonly speed: number;
  readonly phase: number;
  readonly flapSpeed: number;
  readonly scale: number;
}

interface LanternFlickerRef {
  readonly group: THREE.Group;
  readonly crystalMat: THREE.MeshStandardMaterial;
  readonly halo: THREE.Sprite;
  readonly groundPool: THREE.Mesh;
  readonly phase: number;
}

/** Build a lightweight stylized soaring sky-bird (V-wing gull/hawk BufferGeometry, zero BoxGeometry). */
function createSoaringBirdGeometry(): THREE.BufferGeometry {
  const positions = new Float32Array([
    // Slender body keel
    0, 0.04, 0.42,
    -0.08, 0.0, -0.35,
    0.08, 0.0, -0.35,
    // Left inner wing
    0, 0.03, 0.22,
    -0.55, 0.14, 0.02,
    -0.05, 0.01, -0.22,
    // Left outer wingtip
    -0.55, 0.14, 0.02,
    -1.05, 0.06, -0.22,
    -0.48, 0.08, -0.18,
    // Right inner wing
    0, 0.03, 0.22,
    0.05, 0.01, -0.22,
    0.55, 0.14, 0.02,
    // Right outer wingtip
    0.55, 0.14, 0.02,
    0.48, 0.08, -0.18,
    1.05, 0.06, -0.22,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

/** Build a chamfered wooden beam/plank BufferGeometry (zero BoxGeometry). */
function createBeveledPlankGeometry(
  width: number,
  height: number,
  depth: number,
  bevel = 0.02,
): THREE.BufferGeometry {
  const hw = width * 0.5;
  const hh = height * 0.5;
  const hd = depth * 0.5;
  const b = Math.min(bevel, hw * 0.28, hh * 0.35, hd * 0.28);

  const ring: ReadonlyArray<readonly [number, number]> = [
    [-hw + b, -hd],
    [hw - b, -hd],
    [hw, -hd + b],
    [hw, hd - b],
    [hw - b, hd],
    [-hw + b, hd],
    [-hw, hd - b],
    [-hw, -hd + b],
  ];
  const n = ring.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const pushVert = (x: number, y: number, z: number, u: number, v: number): number => {
    const idx = positions.length / 3;
    positions.push(x, y, z);
    uvs.push(u, v);
    return idx;
  };

  // Bottom and top octagonal rims
  const bot: number[] = [];
  const top: number[] = [];
  for (let i = 0; i < n; i++) {
    const pt = ring[i] ?? [0, 0];
    const u = i / n;
    bot.push(pushVert(pt[0], -hh, pt[1], u, 0));
    top.push(pushVert(pt[0], hh, pt[1], u, 1));
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const b0 = bot[i] ?? 0;
    const b1 = bot[j] ?? 0;
    const t0 = top[i] ?? 0;
    const t1 = top[j] ?? 0;
    indices.push(b0, t0, t1, b0, t1, b1);
  }

  // Top & bottom caps
  const topCenter = pushVert(0, hh, 0, 0.5, 0.5);
  const botCenter = pushVert(0, -hh, 0, 0.5, 0.5);
  const topCap: number[] = [];
  const botCap: number[] = [];
  for (let i = 0; i < n; i++) {
    const pt = ring[i] ?? [0, 0];
    const u = 0.5 + (hw > 1e-4 ? (pt[0] / hw) * 0.45 : 0);
    const v = 0.5 + (hd > 1e-4 ? (pt[1] / hd) * 0.45 : 0);
    topCap.push(pushVert(pt[0], hh, pt[1], u, v));
    botCap.push(pushVert(pt[0], -hh, pt[1], u, v));
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    indices.push(topCenter, topCap[j] ?? 0, topCap[i] ?? 0);
    indices.push(botCenter, botCap[i] ?? 0, botCap[j] ?? 0);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Build a multi-segment swallowtail guild pennant BufferGeometry extending along +X from x = 0. */
function createSwallowtailClothGeometry(
  length = 0.92,
  height = 0.4,
  segs = 6,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const u = i / segs;
    const x = u * length;
    const halfH = height * 0.5 * (1 - u * 0.34);
    const notch = i === segs ? -length * 0.14 : 0;
    const zWave = Math.sin(u * Math.PI * 1.6) * 0.045 * u;
    positions.push(x, halfH, zWave);
    uvs.push(u, 1);
    positions.push(x + notch, 0, zWave * 0.85);
    uvs.push(u, 0.5);
    positions.push(x, -halfH, zWave);
    uvs.push(u, 0);
  }
  for (let i = 0; i < segs; i++) {
    const r0 = i * 3;
    const r1 = (i + 1) * 3;
    indices.push(r0, r0 + 1, r1 + 1, r0, r1 + 1, r1);
    indices.push(r0 + 1, r0 + 2, r1 + 2, r0 + 1, r1 + 2, r1 + 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

interface BridgePlankRuntime {
  readonly mesh: THREE.Mesh;
  readonly basePos: THREE.Vector3;
  readonly baseRotY: number;
  readonly baseTiltX: number;
  readonly baseTiltZ: number;
  readonly spanT: number;
  readonly velocity: THREE.Vector3;
  readonly angularVel: THREE.Vector3;
}

interface BridgeCollapseDebris {
  readonly mesh: THREE.Mesh;
  readonly velocity: THREE.Vector3;
  readonly angularVel: THREE.Vector3;
  age: number;
  maxAge: number;
}

interface BridgeVisual {
  readonly id: string;
  readonly group: THREE.Group;
  readonly intactDeckGroup: THREE.Group;
  readonly intactRopeGroup: THREE.Group;
  readonly snappedRopeGroup: THREE.Group;
  readonly leftSnappedPivot: THREE.Group;
  readonly rightSnappedPivot: THREE.Group;
  readonly debrisGroup: THREE.Group;
  readonly planks: BridgePlankRuntime[];
  readonly debris: BridgeCollapseDebris[];
  readonly plankMaterial: THREE.MeshStandardMaterial;
  readonly span: number;
  readonly yaw: number;
  readonly midPoint: THREE.Vector3;
  intact: boolean;
  collapsing: boolean;
  collapseAge: number;
  lastHpRatio: number;
  readonly seed: number;
}

interface WatchtowerPennantRef {
  readonly mesh: THREE.Mesh;
  readonly baseRotY: number;
  readonly phase: number;
}

interface WatchtowerVisual {
  readonly id: string;
  readonly guild: GuildId;
  readonly group: THREE.Group;
  readonly bodyGroup: THREE.Group;
  readonly pennants: WatchtowerPennantRef[];
  alive: boolean;
}

/** Quantitative diagnostics for destructible rope bridges. */
export interface BridgeVisualCounts {
  readonly total: number;
  readonly intact: number;
  readonly collapsing: number;
}

/**
 * Lush instanced 3D scenery (wind-swayed biome-authentic trees, backlit foliage SSS,
 * sculpted grass tufts, flowering shrubs, organically weathered boulders, ancient stone ruins,
 * flickering lanterns, soaring sky-birds), destructible rope suspension bridges, guild fortress
 * watchtowers, AND animated 3D visuals for interactive environmental hazards with carve pruning.
 */
export class EnvironmentProps {
  public readonly group: THREE.Group;

  private readonly sceneryGroup: THREE.Group;
  private readonly hazardGroup: THREE.Group;
  private readonly wildlifeGroup: THREE.Group;
  private readonly bridgesGroup: THREE.Group;
  private readonly watchtowersGroup: THREE.Group;
  private readonly glowTexture: THREE.Texture;
  private readonly contactShadowTexture: THREE.Texture;
  private readonly contactShadowGeo: THREE.PlaneGeometry;
  private readonly contactShadowMat: THREE.MeshBasicMaterial;
  private contactShadowsMesh: THREE.InstancedMesh | null = null;
  private shadowsEnabled = true;
  private ambientWildlifeEnabled = true;
  private readonly sharedGeos = new Map<string, THREE.BufferGeometry>();
  private readonly sharedMats = new Map<string, THREE.Material>();
  private readonly pennantTextures = new Map<string, THREE.Texture>();
  private readonly foliagePaintTexture: THREE.Texture;
  private readonly barkPaintTexture: THREE.Texture;
  private readonly rockPaintTexture: THREE.Texture;
  private readonly woodPlankTexture: THREE.Texture;
  private readonly charredSoilTexture: THREE.Texture;
  private readonly windTimeUniform: { value: number } = { value: 0 };
  private readonly windVecUniform: { value: THREE.Vector2 } = {
    value: new THREE.Vector2(1.0, 0.35),
  };
  private readonly sunDirUniform: { value: THREE.Vector3 } = {
    value: new THREE.Vector3(1.25, 1.65, 0.95).normalize(),
  };

  private readonly anchors: TrackedPropAnchor[] = [];
  private readonly occludableAnchors: TrackedPropAnchor[] = [];
  private cliffButtresses: Array<{
    mesh: THREE.InstancedMesh;
    index: number;
    supportPos: Vec3;
    visible: boolean;
  }> = [];
  private readonly lanternFlickers: LanternFlickerRef[] = [];
  private readonly skyBirds: SkyBirdSpec[] = [];
  private skyBirdsInstanced: THREE.InstancedMesh | null = null;
  private readonly birdDummy = new THREE.Object3D();
  private readonly hazardVisuals = new Map<string, HazardVisual>();
  private readonly activeHazardIds = new Set<string>();
  private readonly bridgeVisuals = new Map<string, BridgeVisual>();
  private readonly activeBridgeIds = new Set<string>();
  private readonly watchtowerVisuals = new Map<string, WatchtowerVisual>();
  private readonly activeWatchtowerIds = new Set<string>();
  private lastBridgeUpdateSec = 0;
  private lastWorld: SdfWorld | null = null;
  private readonly aimDirtyAttrs = new Set<THREE.InstancedBufferAttribute>();
  private readonly pruneDirtyMeshes = new Set<THREE.InstancedMesh>();

  private treeCount = 0;
  private floraCount = 0;
  private boulderCount = 0;
  private landmarkCount = 0;

  public constructor(
    world: SdfWorld,
    waterLevel = 1.5,
    avoidPoints: readonly Vec3[] = [],
    options?: EnvironmentPropsOptions,
  ) {
    this.group = new THREE.Group();
    this.group.name = "environment_props";

    this.ambientWildlifeEnabled = options?.ambientWildlifeEnabled ?? true;
    this.shadowsEnabled = options?.shadowsEnabled ?? true;

    this.sceneryGroup = new THREE.Group();
    this.sceneryGroup.name = "scenery_props";
    this.group.add(this.sceneryGroup);

    this.hazardGroup = new THREE.Group();
    this.hazardGroup.name = "interactive_hazards";
    this.group.add(this.hazardGroup);

    this.wildlifeGroup = new THREE.Group();
    this.wildlifeGroup.name = "ambient_wildlife";
    this.wildlifeGroup.visible = this.ambientWildlifeEnabled;
    this.group.add(this.wildlifeGroup);

    this.bridgesGroup = new THREE.Group();
    this.bridgesGroup.name = "destructible_bridges";
    this.group.add(this.bridgesGroup);

    this.watchtowersGroup = new THREE.Group();
    this.watchtowersGroup.name = "fortress_watchtowers";
    this.group.add(this.watchtowersGroup);

    this.glowTexture = getSharedGlowTexture();
    this.contactShadowTexture = createContactShadowTexture();
    this.contactShadowGeo = new THREE.PlaneGeometry(1, 1);
    this.contactShadowGeo.rotateX(-Math.PI * 0.5);
    this.contactShadowGeo.userData.isSharedPropAsset = true;
    this.contactShadowMat = new THREE.MeshBasicMaterial({
      map: this.contactShadowTexture,
      color: 0xffffff,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    this.contactShadowMat.userData.isSharedPropAsset = true;

    const paintTextures = createHandPaintedPropTextures();
    this.foliagePaintTexture = paintTextures.foliagePaintTexture;
    this.barkPaintTexture = paintTextures.barkPaintTexture;
    this.rockPaintTexture = paintTextures.rockPaintTexture;
    this.woodPlankTexture = createWoodPlankTexture();
    this.charredSoilTexture = createCharredSoilTexture();

    this.rebuild(world, waterLevel, avoidPoints);
  }

  /** Enable or disable soaring ambient sky-birds (mirrors graphicsConfig.ambientWildlifeEnabled). */
  public setAmbientWildlifeEnabled(enabled: boolean): void {
    this.ambientWildlifeEnabled = Boolean(enabled);
    this.wildlifeGroup.visible = this.ambientWildlifeEnabled;
  }

  /** Return whether ambient wildlife (sky-birds) is currently enabled. */
  public isAmbientWildlifeEnabled(): boolean {
    return this.ambientWildlifeEnabled;
  }

  /**
   * Toggle Low-tier multiplicative Gaussian contact shadow decals under trees, boulders, and
   * landmarks whenever directional shadow maps are disabled (`shadowsEnabled === false`).
   */
  public setShadowsEnabled(enabled: boolean): void {
    this.shadowsEnabled = Boolean(enabled);
    if (this.contactShadowsMesh) {
      this.contactShadowsMesh.visible = !this.shadowsEnabled;
    }
  }

  /** Return whether low-tier contact shadow decals are currently visible. */
  public areContactShadowsVisible(): boolean {
    return this.contactShadowsMesh !== null && this.contactShadowsMesh.visible;
  }

  /** Update normalized sun direction driving backlit subsurface translucency on foliage canopies. */
  public setSunDirection(dir: THREE.Vector3): void {
    if (
      !Number.isFinite(dir.x) ||
      !Number.isFinite(dir.y) ||
      !Number.isFinite(dir.z) ||
      dir.lengthSq() < 1e-6
    ) {
      return;
    }
    this.sunDirUniform.value.copy(dir).normalize();
  }

  /** Advance GPU vertex-shader wind sway, warm lantern hearth flicker, and soaring ambient sky-birds. */
  public updateWind(wind: Vec3, elapsedSec: number): void {
    const t = Number.isFinite(elapsedSec) ? elapsedSec : this.windTimeUniform.value;
    if (Number.isFinite(elapsedSec)) {
      this.windTimeUniform.value = elapsedSec;
    }
    const wx = Number.isFinite(wind.x) ? wind.x : 0;
    const wz = Number.isFinite(wind.z) ? wind.z : 0;
    this.windVecUniform.value.set(wx, wz);

    // Subtle organic hearth flicker on lantern crystals, glow halos, and ground light pools
    for (const lantern of this.lanternFlickers) {
      if (!lantern.halo.parent || !lantern.halo.parent.visible) {
        continue;
      }
      const flk =
        0.88 +
        0.08 * Math.sin(t * 5.8 + lantern.phase) +
        0.04 * Math.sin(t * 13.4 + lantern.phase * 2.1);
      lantern.crystalMat.emissiveIntensity = 1.42 * flk;
      const haloScale = 1.48 * (0.94 + (flk - 0.88) * 0.85);
      lantern.halo.scale.set(haloScale, haloScale, 1);
      if (lantern.groundPool.material instanceof THREE.MeshBasicMaterial) {
        lantern.groundPool.material.opacity = 0.36 * flk;
      }
    }

    // Soaring ambient sky-birds circling high above the island ridges
    if (this.skyBirdsInstanced && this.skyBirds.length > 0) {
      for (let i = 0; i < this.skyBirds.length; i++) {
        const b = this.skyBirds[i];
        if (!b) continue;
        const angle = t * b.speed + b.phase;
        const px = b.centerX + Math.cos(angle) * b.radius;
        const pz = b.centerZ + Math.sin(angle) * b.radius;
        const py = b.baseY + Math.sin(t * 0.75 + b.phase * 1.3) * 1.4;
        const headingYaw = Math.atan2(-Math.sin(angle), Math.cos(angle));
        const wingBeat = Math.sin(t * b.flapSpeed + b.phase * 2.7);
        const bankRoll = 0.22 + wingBeat * 0.14;
        const wingScaleY = 0.75 + wingBeat * 0.55;

        this.birdDummy.position.set(px, py, pz);
        this.birdDummy.rotation.set(0.05 * Math.cos(t + b.phase), headingYaw, bankRoll);
        this.birdDummy.scale.set(b.scale, b.scale * wingScaleY, b.scale);
        this.birdDummy.updateMatrix();
        this.skyBirdsInstanced.setMatrixAt(i, this.birdDummy.matrix);
      }
      this.skyBirdsInstanced.instanceMatrix.needsUpdate = true;
    }

    // Flutter watchtower guild cloth pennants dynamically with live wind
    const windSpeed = Math.hypot(wx, wz);
    const windYaw = windSpeed > 0.1 ? Math.atan2(-wz, wx) : 0.25;
    const flutterAmp = Math.min(0.42, 0.14 + windSpeed * 0.035);
    const flutterFreq = 4.6 + Math.min(5.0, windSpeed * 0.55);
    for (const wt of this.watchtowerVisuals.values()) {
      for (const p of wt.pennants) {
        const wave = Math.sin(t * flutterFreq + p.phase);
        const ripple = Math.cos(t * flutterFreq * 1.7 + p.phase * 1.4);
        p.mesh.rotation.y =
          p.baseRotY + (windYaw - p.baseRotY) * 0.35 + wave * flutterAmp;
        p.mesh.rotation.z = ripple * 0.08;
      }
    }

    // Advance rope bridge catenary wind sway & tumbling plank collapse animations
    const dtEst =
      this.lastBridgeUpdateSec > 0 && t > this.lastBridgeUpdateSec
        ? Math.min(0.1, t - this.lastBridgeUpdateSec)
        : 0.016;
    this.lastBridgeUpdateSec = t;
    if (this.bridgeVisuals.size > 0) {
      this.updateBridges(dtEst, t);
    }
  }

  /** Rebuild all deterministic instanced scenery for a new world, round, or theme. */
  public rebuild(
    world: SdfWorld,
    waterLevel = 1.5,
    avoidPoints: readonly Vec3[] = [],
  ): void {
    this.lastWorld = world;
    this.clearScenery();

    const rng = createSeededRng(world.seed ^ 0x4a7b2c);
    const placedTrees = new SpatialGrid2D(4.0);
    const placedLandmarks = new SpatialGrid2D(6.0);
    const placedBoulders = new SpatialGrid2D(3.0);

    const isClearOfAvoid = (p: Vec3, minDist: number): boolean => {
      const minSq = minDist * minDist;
      for (const av of avoidPoints) {
        if (distSq3(p, av) < minSq) {
          return false;
        }
      }
      return true;
    };

    interface SurfaceSpot {
      pos: Vec3;
      normalY: number;
      isGrass: boolean;
      isRock: boolean;
      order: number;
    }

    const worldMaxX = world.worldWidth;
    const worldMaxZ = world.worldDepth;
    const isGrand = world.mapScale === "grand";
    const margin = isGrand ? 6.0 : 4.5;
    const gridStep = isGrand ? 2.4 : 1.35;
    const jitter = isGrand ? 1.4 : 0.9;
    const isBrowserRuntime = typeof window !== "undefined";
    const maxLandmarks = isGrand ? 30 : 18;
    const maxTrees = isBrowserRuntime ? (isGrand ? 18 : 10) : isGrand ? 36 : 10;
    const maxBoulders = isGrand ? 120 : 60;
    const maxFlora = isGrand ? 180 : 96;

    const spots: SurfaceSpot[] = [];
    for (let x = margin; x <= worldMaxX - margin; x += gridStep) {
      for (let z = margin; z <= worldMaxZ - margin; z += gridStep) {
        const jx = x + (rng() - 0.5) * jitter;
        const jz = z + (rng() - 0.5) * jitter;
        const sy = world.getSurfaceY(jx, jz);
        if (sy === null || sy <= waterLevel + 0.65) {
          continue;
        }
        const n = world.sampleNormal(jx, sy, jz);
        if (n.y < 0.48) {
          continue;
        }
        if (
          world.sample(jx, sy + 0.9, jz) <= 0.05 ||
          !world.isSolid(jx, sy - 0.65, jz)
        ) {
          continue;
        }
        spots.push({
          pos: { x: jx, y: sy, z: jz },
          normalY: n.y,
          isGrass: n.y >= 0.68 && sy > 3.1,
          isRock: n.y >= 0.48 && n.y <= 0.86,
          order: rng(),
        });
      }
    }

    spots.sort((a, b) => b.order - a.order);

    // 1. Pick scenic ridge & bridge-head landmarks with 4-point perimeter footing verification for wide props
    const landmarkSpots: Array<{
      pos: Vec3;
      kind: "lantern" | PropLandmarkKind;
      rotY: number;
      footingMinY: number;
    }> = [];
    const landmarkKindCycle: ReadonlyArray<"lantern" | PropLandmarkKind> = [
      "watchtower",
      "ruin_arch",
      "gnarled_pine",
      "gnarled_pine",
      "lantern",
      "gnarled_pine",
    ];
    // Prefer higher scenic ridges & bridge heads for the hero set-piece landmarks
    const ridgeFirst = [...spots].sort(
      (a, b) => b.pos.y - a.pos.y + (b.order - a.order) * 3.5,
    );
    const landmarkMinDist = isGrand ? 8.6 : 6.2;
    for (const spot of ridgeFirst) {
      if (landmarkSpots.length >= maxLandmarks) break;
      if (spot.normalY < 0.72 || spot.pos.y < 3.2) continue;
      if (!isClearOfAvoid(spot.pos, 3.3)) continue;
      if (!placedLandmarks.isClear(spot.pos, landmarkMinDist)) continue;
      const kind =
        landmarkKindCycle[landmarkSpots.length % landmarkKindCycle.length] ??
        "ruin_arch";
      let footingMinY = spot.pos.y;
      if (kind !== "lantern") {
        const footing = hasSolidLandmarkFooting(world, spot.pos, 1.15);
        if (!footing.supported) {
          continue;
        }
        footingMinY = footing.minY;
      }
      placedLandmarks.insert(spot.pos);
      landmarkSpots.push({
        pos: spot.pos,
        kind,
        rotY: rng() * Math.PI * 2,
        footingMinY,
      });
    }
    // Fill any remaining scenic ridge slots strictly with slim lanterns (never wide overhanging landmarks)
    if (landmarkSpots.length < maxLandmarks) {
      for (const spot of ridgeFirst) {
        if (landmarkSpots.length >= maxLandmarks) break;
        if (spot.normalY < 0.72 || spot.pos.y < 3.2) continue;
        if (!isClearOfAvoid(spot.pos, 3.3)) continue;
        if (!placedLandmarks.isClear(spot.pos, landmarkMinDist)) continue;
        placedLandmarks.insert(spot.pos);
        landmarkSpots.push({
          pos: spot.pos,
          kind: "lantern",
          rotY: rng() * Math.PI * 2,
          footingMinY: spot.pos.y,
        });
      }
    }

    // 2. Pick multi-tier pine & oak trees on broad sunlit grassy tops (6.0m spawn clearance avoids mobile occlusion)
    const pineSpots: Array<{ pos: Vec3; scale: number; rotY: number; tint: number }> = [];
    const oakSpots: Array<{ pos: Vec3; scale: number; rotY: number; tint: number }> = [];
    for (const spot of spots) {
      if (pineSpots.length + oakSpots.length >= maxTrees) break;
      if (!spot.isGrass || spot.pos.y < 3.5) continue;
      if (world.sample(spot.pos.x, spot.pos.y + 3.2, spot.pos.z) <= 0.1) continue;
      if (!isClearOfAvoid(spot.pos, 6.0)) continue;
      if (!placedLandmarks.isClear(spot.pos, 3.8)) continue;
      if (!placedTrees.isClear(spot.pos, isGrand ? 5.2 : 4.2)) continue;

      placedTrees.insert(spot.pos);
      const entry = {
        pos: spot.pos,
        scale: isBrowserRuntime ? 0.62 + rng() * 0.43 : 0.78 + rng() * 0.56,
        rotY: rng() * Math.PI * 2,
        tint: rng(),
      };
      if ((pineSpots.length + oakSpots.length) % 5 < 3) {
        pineSpots.push(entry);
      } else {
        oakSpots.push(entry);
      }
    }

    // 3. Pick sculpted mossy boulders across cliff rims, coves, and meadows
    const boulderSpots: Array<{
      pos: Vec3;
      sx: number;
      sy: number;
      sz: number;
      rotX: number;
      rotY: number;
      rotZ: number;
      tint: number;
      mossy: boolean;
    }> = [];
    for (const spot of spots) {
      if (boulderSpots.length >= maxBoulders) break;
      if (!isClearOfAvoid(spot.pos, 2.8)) continue;
      if (!placedLandmarks.isClear(spot.pos, 2.4)) continue;
      if (!placedTrees.isClear(spot.pos, 1.9)) continue;
      if (!placedBoulders.isClear(spot.pos, isGrand ? 2.9 : 2.2)) continue;

      placedBoulders.insert(spot.pos);
      const base = 0.52 + rng() * 0.72;
      boulderSpots.push({
        pos: spot.pos,
        sx: base * (0.85 + rng() * 0.5),
        sy: base * (0.62 + rng() * 0.42),
        sz: base * (0.85 + rng() * 0.5),
        rotX: (rng() - 0.5) * 0.35,
        rotY: rng() * Math.PI * 2,
        rotZ: (rng() - 0.5) * 0.35,
        tint: rng(),
        mossy: spot.pos.y > 3.2 && rng() > 0.25,
      });
    }

    // 4. Pick lush grass tufts, flowering shrubs & wildflower clusters
    const floraSpots: Array<{
      pos: Vec3;
      scale: number;
      rotY: number;
      kind: "shrub" | "tuft";
      flowerColorIdx: number;
      hasFlowers: boolean;
    }> = [];
    for (const spot of spots) {
      if (floraSpots.length >= maxFlora) break;
      if (spot.normalY < 0.62 || spot.pos.y < 3.0) continue;
      if (!isClearOfAvoid(spot.pos, 2.65)) continue;
      if (!placedLandmarks.isClear(spot.pos, 1.5)) continue;
      if (!placedBoulders.isClear(spot.pos, 1.2)) continue;

      const kind = rng() > 0.45 ? "shrub" : "tuft";
      floraSpots.push({
        pos: spot.pos,
        scale: 0.65 + rng() * 0.65,
        rotY: rng() * Math.PI * 2,
        kind,
        flowerColorIdx: Math.floor(rng() * 4),
        hasFlowers: rng() > 0.38,
      });
    }

    if (isBrowserRuntime) {
      // Browser runtime: use cohesive sculpted AntiMeshy gnarled_pine.glb clones (zero lollipop/pancake trees)
      this.buildSculptedTrees([...pineSpots, ...oakSpots], world.theme);
    } else {
      this.buildInstancedPines(pineSpots, world.theme);
      this.buildInstancedOaks(oakSpots, world.theme);
    }
    this.buildInstancedBoulders(boulderSpots, world.theme);
    this.buildCliffButtresses(world, waterLevel, rng, isClearOfAvoid);
    this.buildTunnelPortals(world, waterLevel, rng, isClearOfAvoid);
    this.buildInstancedFlora(floraSpots, world.theme);
    this.buildLandmarks(landmarkSpots, world.theme);
    this.buildAmbientWildlife(world, rng);
    this.buildLowTierContactShadows();

    this.treeCount = pineSpots.length + oakSpots.length;
    this.boulderCount = boulderSpots.length;
    this.floraCount = floraSpots.length;
    this.landmarkCount = landmarkSpots.length;
  }

  /**
   * Synchronize and animate live 3D hazard visuals (pulsing Blast Barrels,
   * Spark Mines, bubbling Thermal Steam Geysers, and glowing Bramble Thorn Patches).
   * Detonated/inactive hazards are removed and GPU-disposed cleanly.
   */
  public syncHazards(
    hazards: readonly HazardState[],
    elapsedSec: number,
  ): void {
    const t = Number.isFinite(elapsedSec) ? elapsedSec : 0;
    const activeIds = this.activeHazardIds;
    activeIds.clear();

    for (const hazard of hazards) {
      if (!hazard.active || !isFiniteVec3(hazard.position)) {
        continue;
      }
      activeIds.add(hazard.id);

      let visual = this.hazardVisuals.get(hazard.id);
      if (!visual || visual.type !== hazard.type) {
        if (visual) {
          this.hazardGroup.remove(visual.group);
          disposeObjectTree(visual.group);
        }
        visual = this.createHazardVisual(hazard);
        this.hazardVisuals.set(hazard.id, visual);
        this.hazardGroup.add(visual.group);
      }

      let px = hazard.position.x;
      let pz = hazard.position.z;
      if (hazard.type === "spark_mine") {
        for (const bv of this.bridgeVisuals.values()) {
          if (!bv.intact) continue;
          const distMid = Math.hypot(px - bv.midPoint.x, pz - bv.midPoint.z);
          if (distMid <= bv.span * 0.52 + 1.2) {
            const bx = px - bv.midPoint.x;
            const bz = pz - bv.midPoint.z;
            const fwdX = Math.sin(bv.yaw);
            const fwdZ = Math.cos(bv.yaw);
            const rgtX = Math.cos(bv.yaw);
            const rgtZ = -Math.sin(bv.yaw);
            const along = bx * fwdX + bz * fwdZ;
            const across = bx * rgtX + bz * rgtZ;
            if (Math.abs(along) <= bv.span * 0.5 + 1.0 && Math.abs(across) < 2.2) {
              const side = across >= 0 ? 1 : -1;
              px = bv.midPoint.x + fwdX * along + rgtX * (side * 2.4);
              pz = bv.midPoint.z + fwdZ * along + rgtZ * (side * 2.4);
              break;
            }
          }
        }
      }
      const yOff = hazard.type === "blast_barrel" ? -0.14 : 0;
      visual.group.position.set(px, hazard.position.y + yOff, pz);
      this.animateHazardVisual(visual, t);
    }

    for (const [id, visual] of this.hazardVisuals.entries()) {
      if (!activeIds.has(id)) {
        this.hazardGroup.remove(visual.group);
        disposeObjectTree(visual.group);
        this.hazardVisuals.delete(id);
      }
    }
  }

  /**
   * Hide any scenery prop whose supporting terrain was carved away or submerged,
   * returning CollapsedPropInfo entries for every prop undermined by terrain carving.
   */
  public pruneUnderminedProps(
    world: SdfWorld,
    waterLevel: number,
  ): CollapsedPropInfo[] {
    return this.pruneInternal(world, waterLevel).collapsed;
  }

  /**
   * Hide any scenery prop whose supporting terrain was carved away or submerged
   * so no tree, shrub, boulder, or ruin ever floats in mid-air.
   */
  public pruneAfterCarve(world: SdfWorld, waterLevel: number): number {
    return this.pruneInternal(world, waterLevel).totalPruned;
  }

  private pruneInternal(
    world: SdfWorld,
    waterLevel: number,
  ): { totalPruned: number; collapsed: CollapsedPropInfo[] } {
    let pruned = 0;
    const collapsed: CollapsedPropInfo[] = [];
    const dirtyMeshes = this.pruneDirtyMeshes;
    dirtyMeshes.clear();

    for (const anchor of this.anchors) {
      if (!anchor.visible) {
        continue;
      }
      const submerged = anchor.pos.y <= waterLevel + 0.05;
      let supportLost =
        world.sample(anchor.pos.x, anchor.pos.y - 0.45, anchor.pos.z) > 0.05;

      // Wide landmarks also check 4 cardinal perimeter footing points so craters never leave half a tower floating
      if (!supportLost && anchor.category === "landmark" && anchor.glbKind) {
        const r = 0.9;
        const yCheck = anchor.pos.y - 0.55;
        let missingCorners = 0;
        if (world.sample(anchor.pos.x + r, yCheck, anchor.pos.z) > 0.12) missingCorners += 1;
        if (world.sample(anchor.pos.x - r, yCheck, anchor.pos.z) > 0.12) missingCorners += 1;
        if (world.sample(anchor.pos.x, yCheck, anchor.pos.z + r) > 0.12) missingCorners += 1;
        if (world.sample(anchor.pos.x, yCheck, anchor.pos.z - r) > 0.12) missingCorners += 1;
        if (missingCorners >= 2) {
          supportLost = true;
        }
      }

      if (submerged || supportLost) {
        anchor.visible = false;
        anchor.aimHidden = false;
        pruned += 1;
        if (supportLost) {
          collapsed.push({
            kind: anchor.collapseKind,
            position: { ...anchor.pos },
            scale: anchor.scale,
            color: anchor.color,
            rotationY: anchor.rotationY,
          });
        }
        if (anchor.category === "tree") {
          this.treeCount = Math.max(0, this.treeCount - 1);
        } else if (anchor.category === "flora") {
          this.floraCount = Math.max(0, this.floraCount - 1);
        } else if (anchor.category === "boulder") {
          this.boulderCount = Math.max(0, this.boulderCount - 1);
        } else {
          this.landmarkCount = Math.max(0, this.landmarkCount - 1);
        }
        for (const binding of anchor.bindings) {
          binding.mesh.setMatrixAt(binding.index, ZERO_MATRIX);
          dirtyMeshes.add(binding.mesh);
        }
        if (
          this.contactShadowsMesh &&
          anchor.contactShadowIndex !== undefined
        ) {
          this.contactShadowsMesh.setMatrixAt(
            anchor.contactShadowIndex,
            ZERO_MATRIX,
          );
          dirtyMeshes.add(this.contactShadowsMesh);
        }
        if (anchor.landmarkGroup) {
          const prunedGroup = anchor.landmarkGroup;
          for (let li = this.lanternFlickers.length - 1; li >= 0; li--) {
            if (this.lanternFlickers[li]?.group === prunedGroup) {
              this.lanternFlickers.splice(li, 1);
            }
          }
          prunedGroup.visible = false;
          this.sceneryGroup.remove(prunedGroup);
          disposeObjectTree(prunedGroup);
          prunedGroup.clear();
        }
      }
    }

    for (const buttress of this.cliffButtresses) {
      if (!buttress.visible) continue;
      if (
        world.sample(
          buttress.supportPos.x,
          buttress.supportPos.y,
          buttress.supportPos.z,
        ) > 0.15
      ) {
        buttress.visible = false;
        buttress.mesh.setMatrixAt(buttress.index, ZERO_MATRIX);
        dirtyMeshes.add(buttress.mesh);
      }
    }

    for (const mesh of dirtyMeshes) {
      mesh.instanceMatrix.needsUpdate = true;
    }

    return { totalPruned: pruned, collapsed };
  }

  /**
   * Smoothly 4x4 Bayer-dither obstructing trees, boulders, and landmarks along the active aim
   * sightline (without mutating instance matrices or permanent carve visibility) and restore cleanly.
   */
  public updateAimOcclusion(query: AimOcclusionQuery | null): number {
    const dirtyAttrs = this.aimDirtyAttrs;
    dirtyAttrs.clear();
    let hiddenCount = 0;

    for (const anchor of this.occludableAnchors) {
      if (!anchor.visible) {
        continue;
      }

      const shouldHide =
        query !== null &&
        shouldHidePropForAim(anchor.pos, anchor.category, query);
      const currentlyHidden = anchor.aimHidden === true;

      if (shouldHide !== currentlyHidden) {
        const nextOcc = shouldHide ? 0.14 : 1.0;
        for (const binding of anchor.bindings) {
          if (binding.occlusionAttr) {
            binding.occlusionAttr.setX(binding.index, nextOcc);
            dirtyAttrs.add(binding.occlusionAttr);
          }
        }
        if (anchor.landmarkOcclusionUniform) {
          anchor.landmarkOcclusionUniform.value = nextOcc;
        }
        if (anchor.landmarkGroup && anchor.glbKind) {
          // Loaded GLB clones do not inject uLandmarkOcclusion uniform; fade cleanly via visibility only if no uniform
          if (!anchor.landmarkOcclusionUniform) {
            anchor.landmarkGroup.visible = !shouldHide;
          } else {
            // Update any GLB mesh materials cloned onto this landmark group
            anchor.landmarkGroup.traverse((obj) => {
              if (
                obj instanceof THREE.Mesh &&
                obj.userData.isCachedGlbClone === true
              ) {
                obj.visible = !shouldHide;
              }
            });
          }
        }
        anchor.aimHidden = shouldHide;
      }

      if (anchor.aimHidden === true) {
        hiddenCount += 1;
      }
    }

    for (const attr of dirtyAttrs) {
      attr.needsUpdate = true;
    }

    return hiddenCount;
  }

  /**
   * Synchronize walkable, explosion-destructible rope suspension bridges with authoritative match state.
   * Renders twin rope_bridge_post anchor pilings, braided hemp rope rails, and catenary wooden planks,
   * and triggers snapping-rope + tumbling-plank + splinter/dust collapse animation on `intact: true -> false`.
   * Returns any bridges that newly collapsed during this sync call.
   */
  public syncBridges(
    bridges: readonly DestructibleBridgeState[],
    elapsedSec?: number,
  ): DestructibleBridgeState[] {
    const t =
      elapsedSec !== undefined && Number.isFinite(elapsedSec)
        ? elapsedSec
        : this.windTimeUniform.value;
    const activeIds = this.activeBridgeIds;
    activeIds.clear();
    const newlyCollapsed: DestructibleBridgeState[] = [];

    for (const bridge of bridges) {
      if (!isFiniteVec3(bridge.start) || !isFiniteVec3(bridge.end)) {
        continue;
      }
      activeIds.add(bridge.id);

      let visual = this.bridgeVisuals.get(bridge.id);
      if (!visual) {
        visual = this.createBridgeVisual(bridge);
        this.bridgeVisuals.set(bridge.id, visual);
        this.bridgesGroup.add(visual.group);
      }

      const hpRatio =
        bridge.maxHp > 0 ? clamp01(bridge.hp / bridge.maxHp) : bridge.intact ? 1 : 0;
      visual.lastHpRatio = hpRatio;

      if (visual.intact && !bridge.intact) {
        visual.intact = false;
        this.triggerBridgeCollapse(visual);
        newlyCollapsed.push(bridge);
      } else if (!visual.intact && bridge.intact) {
        // Re-create cleanly if a round resets a bridge with the same ID
        this.bridgesGroup.remove(visual.group);
        disposeObjectTree(visual.group);
        visual = this.createBridgeVisual(bridge);
        this.bridgeVisuals.set(bridge.id, visual);
        this.bridgesGroup.add(visual.group);
      } else if (visual.intact) {
        // Subtle charred tint darkening when a bridge is damaged prior to snapping
        const damageTint = 0.62 + hpRatio * 0.38;
        visual.plankMaterial.color.setRGB(
          0.74 * damageTint,
          0.55 * damageTint,
          0.38 * damageTint,
        );
      }
    }

    for (const [id, visual] of this.bridgeVisuals.entries()) {
      if (!activeIds.has(id)) {
        this.bridgesGroup.remove(visual.group);
        disposeObjectTree(visual.group);
        this.bridgeVisuals.delete(id);
      }
    }

    if (elapsedSec !== undefined && Number.isFinite(elapsedSec)) {
      const dt =
        this.lastBridgeUpdateSec > 0 && t > this.lastBridgeUpdateSec
          ? Math.min(0.1, t - this.lastBridgeUpdateSec)
          : 0.016;
      this.lastBridgeUpdateSec = t;
      this.updateBridges(dt, t);
    }

    return newlyCollapsed;
  }

  /** Advance rope bridge wind sway and active bridge-collapse tumbling planks, severed ropes & debris. */
  public updateBridges(dtSec: number, elapsedSec: number): void {
    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.1)) : 0;
    const t = Number.isFinite(elapsedSec) ? elapsedSec : 0;
    const windMag = clamp01(this.windVecUniform.value.length() / 10);

    for (const visual of this.bridgeVisuals.values()) {
      if (visual.intact) {
        const damageTremor = visual.lastHpRatio < 0.7 ? (1 - visual.lastHpRatio) * 0.05 : 0;
        const swayAmp = (0.045 + windMag * 0.075) * Math.min(1.5, visual.span * 0.12);
        for (const plank of visual.planks) {
          const midWeight = 4 * plank.spanT * (1 - plank.spanT);
          const swayWave = Math.sin(t * 2.15 + visual.seed * 0.13 + plank.spanT * 3.1);
          const tremor =
            damageTremor > 0
              ? Math.sin(t * 18.0 + plank.spanT * 19.0) * damageTremor * midWeight
              : 0;
          plank.mesh.position.set(
            plank.basePos.x,
            plank.basePos.y + swayWave * swayAmp * 0.35 * midWeight + tremor,
            plank.basePos.z,
          );
          plank.mesh.rotation.set(
            plank.baseTiltX + swayWave * 0.04 * midWeight,
            plank.baseRotY,
            plank.baseTiltZ + swayWave * (0.045 + windMag * 0.04) * midWeight,
          );
        }
        continue;
      }

      if (!visual.collapsing) {
        continue;
      }

      visual.collapseAge += safeDt;

      // Severed ropes swing rapidly downward from both anchor posts with damped pendulum bounce
      const dropProgress = Math.min(1, visual.collapseAge / 0.55);
      const easeDrop = 1 - Math.pow(1 - dropProgress, 3);
      const pendSwing =
        Math.sin(visual.collapseAge * 6.5) * Math.exp(-visual.collapseAge * 1.45) * 0.24;
      visual.leftSnappedPivot.rotation.x = easeDrop * (Math.PI * 0.44) + pendSwing;
      visual.rightSnappedPivot.rotation.x = easeDrop * (Math.PI * 0.44) - pendSwing;

      // Tumbling planks fall freely into the chasm under gravity
      let anyPlankVisible = false;
      for (const plank of visual.planks) {
        if (!plank.mesh.visible) continue;
        plank.velocity.y -= 18.5 * safeDt;
        plank.mesh.position.addScaledVector(plank.velocity, safeDt);
        plank.mesh.rotation.x += plank.angularVel.x * safeDt;
        plank.mesh.rotation.y += plank.angularVel.y * safeDt;
        plank.mesh.rotation.z += plank.angularVel.z * safeDt;
        if (visual.collapseAge > 2.2) {
          plank.mesh.visible = false;
        } else {
          anyPlankVisible = true;
        }
      }

      // Splinter chips & dust puffs burst outward and fade cleanly
      let anyDebrisAlive = false;
      for (const piece of visual.debris) {
        if (!piece.mesh.visible) continue;
        piece.age += safeDt;
        if (piece.age >= piece.maxAge) {
          piece.mesh.visible = false;
          continue;
        }
        anyDebrisAlive = true;
        const frac = piece.age / piece.maxAge;
        const isDust = piece.mesh.name === "bridge_dust_puff";
        if (isDust) {
          piece.mesh.position.addScaledVector(piece.velocity, safeDt);
          const s = 0.65 + frac * 2.1;
          piece.mesh.scale.setScalar(s);
          if (piece.mesh.material instanceof THREE.MeshBasicMaterial) {
            piece.mesh.material.opacity = (1 - frac) * 0.52;
          }
        } else {
          piece.velocity.y -= 16.0 * safeDt;
          piece.mesh.position.addScaledVector(piece.velocity, safeDt);
          piece.mesh.rotation.x += piece.angularVel.x * safeDt;
          piece.mesh.rotation.y += piece.angularVel.y * safeDt;
          piece.mesh.rotation.z += piece.angularVel.z * safeDt;
          const s = Math.max(0.15, 1 - frac * 0.75);
          piece.mesh.scale.setScalar(s);
        }
      }

      if (!anyPlankVisible && !anyDebrisAlive && visual.collapseAge >= 2.4) {
        visual.collapsing = false;
        visual.intactDeckGroup.visible = false;
        visual.debrisGroup.visible = false;
      }
    }
  }

  /**
   * Synchronize authoritative fortress watchtowers with `fortress_watchtower.glb` (or multi-tier
   * sculpted fallback with zero BoxGeometry) plus fluttering guild-colored cloth pennants.
   */
  public syncWatchtowers(
    watchtowers: readonly WatchtowerAnchor[],
    elapsedSec?: number,
  ): void {
    const activeIds = this.activeWatchtowerIds;
    activeIds.clear();

    for (const wt of watchtowers) {
      if (!isFiniteVec3(wt.position)) {
        continue;
      }
      activeIds.add(wt.id);

      let visual = this.watchtowerVisuals.get(wt.id);
      if (!visual || visual.guild !== wt.guild) {
        if (visual) {
          visual.alive = false;
          this.watchtowersGroup.remove(visual.group);
          disposeObjectTree(visual.group);
        }
        visual = this.createWatchtowerVisual(wt);
        this.watchtowerVisuals.set(wt.id, visual);
        this.watchtowersGroup.add(visual.group);
      }

      visual.group.position.set(wt.position.x, wt.position.y - 0.18, wt.position.z);
      visual.group.rotation.y = Number.isFinite(wt.yaw) ? wt.yaw : 0;
    }

    for (const [id, visual] of this.watchtowerVisuals.entries()) {
      if (!activeIds.has(id)) {
        visual.alive = false;
        this.watchtowersGroup.remove(visual.group);
        disposeObjectTree(visual.group);
        this.watchtowerVisuals.delete(id);
      }
    }

    if (elapsedSec !== undefined && Number.isFinite(elapsedSec)) {
      const t = elapsedSec;
      for (const wt of this.watchtowerVisuals.values()) {
        for (const p of wt.pennants) {
          p.mesh.rotation.y = p.baseRotY + Math.sin(t * 5.2 + p.phase) * 0.2;
        }
      }
    }
  }

  /** Return live counts of tracked, intact, and collapsing destructible bridges. */
  public getBridgeCounts(): BridgeVisualCounts {
    let intact = 0;
    let collapsing = 0;
    for (const b of this.bridgeVisuals.values()) {
      if (b.intact) intact += 1;
      if (b.collapsing) collapsing += 1;
    }
    return {
      total: this.bridgeVisuals.size,
      intact,
      collapsing,
    };
  }

  /** Return count of currently synced authoritative fortress watchtowers. */
  public getWatchtowerCount(): number {
    return this.watchtowerVisuals.size;
  }

  /** Remove and GPU-dispose all synced rope bridges. */
  public clearBridges(): void {
    for (const visual of this.bridgeVisuals.values()) {
      this.bridgesGroup.remove(visual.group);
      disposeObjectTree(visual.group);
    }
    this.bridgeVisuals.clear();
  }

  /** Remove and GPU-dispose all synced fortress watchtowers. */
  public clearWatchtowers(): void {
    for (const visual of this.watchtowerVisuals.values()) {
      visual.alive = false;
      this.watchtowersGroup.remove(visual.group);
      disposeObjectTree(visual.group);
    }
    this.watchtowerVisuals.clear();
  }

  /** Return current scenery & active hazard counts. */
  public getPropCounts(): EnvironmentPropCounts {
    return {
      trees: this.treeCount,
      flora: this.floraCount,
      boulders: this.boulderCount,
      landmarks: this.landmarkCount,
      activeHazards: this.hazardVisuals.size,
    };
  }

  /** Return positions of all currently visible scenery anchors (useful for verification tests). */
  public getVisiblePropPositions(): Vec3[] {
    const result: Vec3[] = [];
    for (const a of this.anchors) {
      if (a.visible) {
        result.push({ ...a.pos });
      }
    }
    return result;
  }

  /** Dispose all instanced scenery meshes, bridges, watchtowers, wildlife, landmarks, hazards, and shared textures cleanly. */
  public dispose(): void {
    this.lastWorld = null;
    this.clearScenery();
    this.clearBridges();
    this.clearWatchtowers();
    for (const visual of this.hazardVisuals.values()) {
      this.hazardGroup.remove(visual.group);
      disposeObjectTree(visual.group);
    }
    this.hazardVisuals.clear();
    for (const geo of this.sharedGeos.values()) {
      geo.dispose();
    }
    this.sharedGeos.clear();
    for (const mat of this.sharedMats.values()) {
      mat.dispose();
    }
    this.sharedMats.clear();
    for (const tex of this.pennantTextures.values()) {
      tex.dispose();
    }
    this.pennantTextures.clear();
    this.contactShadowGeo.dispose();
    this.contactShadowMat.dispose();
    this.contactShadowTexture.dispose();
    // Note: glowTexture is a shared singleton disposed by disposeSharedGlowTexture() on app teardown
    this.foliagePaintTexture.dispose();
    this.barkPaintTexture.dispose();
    this.rockPaintTexture.dispose();
    this.woodPlankTexture.dispose();
    this.charredSoilTexture.dispose();
  }

  private clearScenery(): void {
    disposeObjectTree(this.sceneryGroup);
    this.sceneryGroup.clear();
    this.contactShadowsMesh = null;
    disposeObjectTree(this.wildlifeGroup);
    this.wildlifeGroup.clear();
    this.skyBirdsInstanced = null;
    this.skyBirds.length = 0;
    this.lanternFlickers.length = 0;
    this.anchors.length = 0;
    this.occludableAnchors.length = 0;
    this.cliffButtresses = [];
    this.treeCount = 0;
    this.floraCount = 0;
    this.boulderCount = 0;
    this.landmarkCount = 0;
  }

  private getOrCreateHeraldicPennantTexture(
    guild: GuildId,
    hexColor: number,
  ): THREE.Texture {
    const cached = this.pennantTextures.get(guild);
    if (cached) {
      return cached;
    }
    if (typeof document !== "undefined") {
      const w = 128;
      const h = 64;
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        // Neutral white-lit linen base so material.color carries the exact guild pennant hex tint
        void hexColor;
        ctx.fillStyle = "#e8e4dc";
        ctx.fillRect(0, 0, w, h);

        // Woven linen weft & warp grain
        ctx.fillStyle = "rgba(18, 12, 8, 0.14)";
        for (let x = 0; x < w; x += 4) {
          ctx.fillRect(x, 0, 1, h);
        }
        ctx.fillStyle = "rgba(255, 255, 255, 0.14)";
        for (let y = 0; y < h; y += 4) {
          ctx.fillRect(0, y, w, 1);
        }

        // Cream/gold heraldic cross-stripes & weathered bottom hem
        ctx.fillStyle = "rgba(255, 252, 240, 0.96)";
        ctx.fillRect(0, 7, w, 5);
        ctx.fillRect(0, h - 12, w, 5);
        ctx.fillStyle = "rgba(28, 18, 12, 0.30)";
        ctx.fillRect(0, 0, 10, h);
        ctx.fillStyle = "rgba(28, 18, 12, 0.25)";
        ctx.beginPath();
        ctx.moveTo(w - 22, 0);
        ctx.lineTo(w, 0);
        ctx.lineTo(w, h);
        ctx.lineTo(w - 22, h);
        ctx.closePath();
        ctx.fill();

        // Central guild diamond emblem
        ctx.fillStyle = "rgba(255, 252, 242, 0.98)";
        ctx.beginPath();
        ctx.moveTo(42, h * 0.5);
        ctx.lineTo(54, h * 0.5 - 12);
        ctx.lineTo(66, h * 0.5);
        ctx.lineTo(54, h * 0.5 + 12);
        ctx.closePath();
        ctx.fill();

        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.needsUpdate = true;
        this.pennantTextures.set(guild, tex);
        return tex;
      }
    }
    const data = new Uint8Array([
      (hexColor >> 16) & 0xff,
      (hexColor >> 8) & 0xff,
      hexColor & 0xff,
      255,
    ]);
    const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    this.pennantTextures.set(guild, tex);
    return tex;
  }

  private getOrCreateSharedGeo(
    key: string,
    factory: () => THREE.BufferGeometry,
  ): THREE.BufferGeometry {
    let geo = this.sharedGeos.get(key);
    if (!geo) {
      geo = factory();
      geo.userData.isSharedPropAsset = true;
      this.sharedGeos.set(key, geo);
    }
    return geo;
  }

  private getOrCreateSharedMat<T extends THREE.Material>(
    key: string,
    factory: () => T,
  ): T {
    let mat = this.sharedMats.get(key);
    if (!mat) {
      mat = factory();
      mat.userData.isSharedPropAsset = true;
      this.sharedMats.set(key, mat);
    }
    return mat as T;
  }

  private buildLowTierContactShadows(): void {
    const targets: Array<{ anchor: TrackedPropAnchor; radius: number }> = [];
    for (const anchor of this.anchors) {
      if (anchor.category === "flora") continue;
      let radius = 1.4;
      if (anchor.category === "tree") {
        radius = Math.max(1.4, anchor.scale * 2.25);
      } else if (anchor.category === "boulder") {
        radius = Math.max(0.95, anchor.scale * 1.45);
      } else if (anchor.category === "landmark") {
        radius = anchor.glbKind ? 2.65 : 1.1;
      }
      targets.push({ anchor, radius });
    }
    if (targets.length === 0) {
      return;
    }
    const inst = new THREE.InstancedMesh(
      this.contactShadowGeo,
      this.contactShadowMat,
      targets.length,
    );
    inst.name = "low_tier_contact_shadows";
    inst.castShadow = false;
    inst.receiveShadow = false;
    inst.frustumCulled = false;
    inst.visible = !this.shadowsEnabled;

    const dummy = new THREE.Object3D();
    for (let i = 0; i < targets.length; i++) {
      const entry = targets[i];
      if (!entry) continue;
      dummy.position.set(
        entry.anchor.pos.x,
        entry.anchor.pos.y + 0.04,
        entry.anchor.pos.z,
      );
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(entry.radius, 1, entry.radius);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
      entry.anchor.contactShadowIndex = i;
    }
    inst.instanceMatrix.needsUpdate = true;
    this.contactShadowsMesh = inst;
    this.sceneryGroup.add(inst);
  }

  private buildAmbientWildlife(world: SdfWorld, rng: () => number): void {
    const birdCount = world.mapScale === "grand" ? 10 : 7;
    const birdGeo = createSoaringBirdGeometry();
    const plumageHex =
      world.theme === "canyon_arch"
        ? 0xd6a674
        : world.theme === "mountain_spine"
          ? 0xdce6f0
          : 0xdce4ec;
    const birdMat = new THREE.MeshStandardMaterial({
      color: plumageHex,
      emissive: plumageHex,
      emissiveIntensity: 0.04,
      roughness: 0.72,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    const inst = new THREE.InstancedMesh(birdGeo, birdMat, birdCount);
    inst.name = "ambient_sky_birds";
    inst.castShadow = false;
    inst.receiveShadow = false;
    inst.frustumCulled = false;

    const span = Math.max(world.worldWidth, world.worldDepth);
    for (let i = 0; i < birdCount; i++) {
      const orbitR = span * (0.46 + rng() * 0.28);
      const spec: SkyBirdSpec = {
        centerX: world.centerX + (rng() - 0.5) * span * 0.28,
        centerZ: world.centerZ + (rng() - 0.5) * span * 0.28,
        radius: orbitR,
        baseY: Math.max(world.worldHeight * 0.72, 19.5) + rng() * 6.0,
        speed: (0.14 + rng() * 0.14) * (i % 2 === 0 ? 1 : -1),
        phase: rng() * Math.PI * 2,
        flapSpeed: 3.4 + rng() * 2.2,
        scale: 0.55 + rng() * 0.38,
      };
      this.skyBirds.push(spec);
      const angle = spec.phase;
      this.birdDummy.position.set(
        spec.centerX + Math.cos(angle) * spec.radius,
        spec.baseY,
        spec.centerZ + Math.sin(angle) * spec.radius,
      );
      this.birdDummy.rotation.set(0, Math.atan2(-Math.sin(angle), Math.cos(angle)), 0.2);
      this.birdDummy.scale.setScalar(spec.scale);
      this.birdDummy.updateMatrix();
      inst.setMatrixAt(i, this.birdDummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    this.skyBirdsInstanced = inst;
    this.wildlifeGroup.add(inst);
  }

  private registerAnchor(anchor: TrackedPropAnchor): void {
    this.anchors.push(anchor);
    if (anchor.category !== "flora") {
      this.occludableAnchors.push(anchor);
    }
  }

  private applyWindSway(
    material: THREE.MeshStandardMaterial,
    opts: WindSwayOptions,
    enableOcclusionDither = false,
  ): void {
    // Single uniform-driven wind-sway + backlit foliage SSS shader shared across trees, shrubs, tufts & blossoms
    const windParamsUniform = {
      value: new THREE.Vector4(
        opts.minY,
        Math.max(0.05, opts.heightSpan),
        opts.amp,
        opts.freq,
      ),
    };
    const windBaseSwayUniform = { value: opts.baseSway };

    material.customProgramCacheKey = (): string =>
      enableOcclusionDither
        ? "critter_foliage_wind_dither_v1"
        : "critter_foliage_wind_v1";
    material.onBeforeCompile = (shader): void => {
      shader.uniforms.uWindTime = this.windTimeUniform;
      shader.uniforms.uWindVec = this.windVecUniform;
      shader.uniforms.uWindParams = windParamsUniform;
      shader.uniforms.uWindBaseSway = windBaseSwayUniform;
      shader.uniforms.uFoliageSunDir = this.sunDirUniform;

      const occlusionVertDecl = enableOcclusionDither
        ? `\nattribute float aOcclusion;\nvarying float vPropOcclusion;`
        : "";
      const occlusionVertAssign = enableOcclusionDither
        ? `\nvPropOcclusion = aOcclusion;`
        : "";
      const occlusionFragDecl = enableOcclusionDither
        ? `\nvarying float vPropOcclusion;\n${PROP_BAYER_4X4_GLSL}`
        : "";
      const occlusionFragCheck = enableOcclusionDither
        ? `#include <color_fragment>\nif ( vPropOcclusion < 0.99 ) {\n  if ( vPropOcclusion <= 0.02 || vPropOcclusion < propBayer4x4( gl_FragCoord.xy ) ) {\n    discard;\n  }\n}`
        : "#include <color_fragment>";

      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
uniform float uWindTime;
uniform vec2 uWindVec;
uniform vec4 uWindParams;
uniform float uWindBaseSway;
varying float vFoliageHeightT;${occlusionVertDecl}`,
        )
        .replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>${occlusionVertAssign}
#ifdef USE_INSTANCING
  vec3 windAnchor = instanceMatrix[3].xyz;
#else
  vec3 windAnchor = modelMatrix[3].xyz;
#endif
float windSpeed = length( uWindVec );
vec2 windDir = windSpeed > 0.001 ? ( uWindVec / max( windSpeed, 1e-4 ) ) : vec2( 0.86, 0.51 );
float windMag = clamp( 0.45 + windSpeed * 0.14, 0.35, 1.65 );
float windPhase = uWindTime * uWindParams.w + windAnchor.x * 0.27 + windAnchor.z * 0.23;
float windWave = sin( windPhase ) + 0.35 * sin( windPhase * 2.13 + windAnchor.x * 0.11 );
float swayH = clamp( ( position.y - uWindParams.x ) / max( uWindParams.y, 1e-4 ), 0.0, 1.0 );
vFoliageHeightT = swayH;
float swayWeight = mix( uWindBaseSway, 1.0, swayH * swayH );
vec2 swayXZ = ( windDir * ( 0.32 + windWave * 0.68 ) + vec2( -windDir.y, windDir.x ) * cos( windPhase * 0.85 ) * 0.24 ) * ( uWindParams.z * windMag * swayWeight );
#ifdef USE_INSTANCING
  float windRLen = length( instanceMatrix[0].xyz );
  float windFLen = length( instanceMatrix[2].xyz );
  if ( windRLen > 0.0001 && windFLen > 0.0001 ) {
    vec3 worldSway = vec3( swayXZ.x, 0.0, swayXZ.y );
    transformed.x += dot( worldSway, instanceMatrix[0].xyz / max( windRLen, 1e-4 ) );
    transformed.z += dot( worldSway, instanceMatrix[2].xyz / max( windFLen, 1e-4 ) );
  }
#else
  transformed.x += swayXZ.x;
  transformed.z += swayXZ.y;
#endif`,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
uniform vec3 uFoliageSunDir;
varying float vFoliageHeightT;${occlusionFragDecl}`,
        )
        .replace("#include <color_fragment>", occlusionFragCheck)
        .replace(
          "#include <opaque_fragment>",
          `vec3 fViewN = normalize( vViewPosition );
vec3 fSunView = normalize( ( viewMatrix * vec4( uFoliageSunDir, 0.0 ) ).xyz );
float fBack = pow( max( 1e-4, clamp( dot( fViewN, -fSunView ), 0.0, 1.0 ) ), 2.6 );
float fRim = pow( max( 1e-4, 1.0 - max( dot( normalize( normal ), fViewN ), 0.0 ) ), 2.2 );
float fSss = ( fBack * 0.42 + fRim * 0.18 ) * ( 0.35 + 0.65 * vFoliageHeightT );
outgoingLight += diffuseColor.rgb * vec3( 1.15, 1.18, 0.72 ) * fSss;
#include <opaque_fragment>`,
        );
    };
  }

  private createGlowHaloSprite(
    colorHex: number,
    scale: number,
    opacity: number,
  ): THREE.Sprite {
    const mat = new THREE.SpriteMaterial({
      map: this.glowTexture,
      color: colorHex,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(scale, scale, 1);
    return sprite;
  }

  private createGroundLightPool(
    colorHex: number,
    radius: number,
    opacity: number,
  ): THREE.Mesh {
    const geo = new THREE.CircleGeometry(radius, 24);
    const mat = new THREE.MeshBasicMaterial({
      map: this.glowTexture,
      color: colorHex,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const pool = new THREE.Mesh(geo, mat);
    pool.rotation.x = -Math.PI * 0.5;
    pool.position.y = 0.06;
    pool.castShadow = false;
    pool.receiveShadow = false;
    return pool;
  }

  private buildSculptedTrees(
    spots: ReadonlyArray<{ pos: Vec3; scale: number; rotY: number; tint: number }>,
    theme: ThemeId,
  ): void {
    const palette = getBiomePropPalette(theme);
    for (let i = 0; i < spots.length; i++) {
      const sp = spots[i];
      if (!sp) continue;

      const group = new THREE.Group();
      group.name = `sculpted_pine_${i}`;
      group.position.set(sp.pos.x, sp.pos.y - 0.08, sp.pos.z);
      group.rotation.set(
        (sp.tint - 0.5) * 0.06,
        sp.rotY,
        (0.5 - sp.tint) * 0.05,
      );
      group.scale.setScalar(sp.scale);

      const landmarkOcclusionUniform = { value: 1.0 };
      const cached = getCachedPropModel("gnarled_pine");
      const attachedCachedGlb = cached !== null;
      if (cached) {
        group.add(cached);
      } else {
        // Slim tapered fallback swapped out cleanly the moment gnarled_pine.glb loads
        const barkMat = new THREE.MeshStandardMaterial({
          color: 0x7c5a3e,
          map: this.barkPaintTexture,
          roughness: 0.92,
          metalness: 0.0,
        });
        const needleMat = new THREE.MeshStandardMaterial({
          color: palette.gnarledPineNeedleHex,
          map: this.foliagePaintTexture,
          roughness: 0.86,
          metalness: 0.0,
          flatShading: true,
        });
        applyLandmarkOcclusionDitherShader(
          barkMat,
          landmarkOcclusionUniform,
          "critter_tree_fallback_bark",
        );
        applyLandmarkOcclusionDitherShader(
          needleMat,
          landmarkOcclusionUniform,
          "critter_tree_fallback_needle",
        );
        const trunk = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_gp_trunk",
            () => new THREE.CylinderGeometry(0.16, 0.34, 2.1, 7),
          ),
          barkMat,
        );
        trunk.position.y = 1.0;
        trunk.castShadow = true;
        const bough = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_gp_bough_fb",
            () => new THREE.IcosahedronGeometry(0.95, 1),
          ),
          needleMat,
        );
        bough.position.set(0.08, 2.35, 0);
        bough.scale.set(1.25, 0.42, 1.15);
        bough.castShadow = true;
        group.add(trunk, bough);
      }

      this.sceneryGroup.add(group);
      const anchor: TrackedPropAnchor = {
        category: "tree",
        collapseKind: "tree",
        pos: { ...sp.pos },
        scale: sp.scale,
        color: palette.gnarledPineNeedleHex,
        rotationY: sp.rotY,
        visible: true,
        bindings: [],
        landmarkGroup: group,
        landmarkOcclusionUniform,
        glbKind: "gnarled_pine",
      };
      this.registerAnchor(anchor);

      if (!attachedCachedGlb) {
        loadLandmarkGlbIntoGroup(
          "gnarled_pine",
          group,
          () => anchor.visible && group.parent === this.sceneryGroup,
          () => {
            group.visible = anchor.visible && anchor.aimHidden !== true;
          },
        );
      }
    }
  }

  private buildInstancedPines(
    spots: ReadonlyArray<{ pos: Vec3; scale: number; rotY: number; tint: number }>,
    theme: ThemeId,
  ): void {
    const count = spots.length;
    if (count === 0) return;
    const palette = getBiomePropPalette(theme);
    const isMesa = theme === "canyon_arch";
    const isCoastal = theme === "twin_pillars";
    const isAlpine = theme === "mountain_spine";

    const trunkGeo = new THREE.CylinderGeometry(
      isAlpine ? 0.1 : 0.11,
      isMesa ? 0.28 : 0.24,
      isAlpine ? 1.65 : isMesa ? 1.25 : 1.45,
      7,
    );
    bakeVerticalVertexGradient(trunkGeo, [0.66, 0.64, 0.62], [1.0, 1.0, 0.98]);
    const trunkOcclusion = attachOcclusionAttribute(trunkGeo, count);
    const trunkMat = new THREE.MeshStandardMaterial({
      color: isMesa ? 0x9c6e4e : 0xb68b67,
      map: this.barkPaintTexture,
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.0,
    });
    applyInstancedOcclusionDitherShader(
      trunkMat,
      `critter_prop_dither_trunk_${theme}`,
    );
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, count);
    trunks.castShadow = true;
    trunks.receiveShadow = true;

    // Biome-sculpted layered gnarled evergreen boughs (zero sharp 3-cone geometric stacks)
    const rScale = isMesa ? 1.24 : isAlpine ? 0.86 : isCoastal ? 0.92 : 1.04;
    const hScale = isMesa ? 0.56 : isAlpine ? 0.96 : isCoastal ? 0.86 : 0.72;
    const tier1Geo = new THREE.IcosahedronGeometry(1.08 * rScale, 1);
    const tier2Geo = new THREE.IcosahedronGeometry(0.84 * rScale, 1);
    const tier3Geo = new THREE.IcosahedronGeometry(0.56 * rScale, 1);
    perturbBoulderGeometry(tier1Geo);
    perturbBoulderGeometry(tier2Geo);
    perturbBoulderGeometry(tier3Geo);
    tier1Geo.scale(1.18, 0.48 * hScale, 1.06);
    tier2Geo.scale(1.08, 0.44 * hScale, 1.02);
    tier3Geo.scale(0.95, 0.46 * hScale, 0.92);
    bakeVerticalVertexGradient(tier1Geo, [0.56, 0.72, 0.78], [1.06, 1.04, 0.88]);
    bakeVerticalVertexGradient(tier2Geo, [0.56, 0.72, 0.78], [1.06, 1.04, 0.88]);
    bakeVerticalVertexGradient(tier3Geo, [0.56, 0.72, 0.78], [1.06, 1.04, 0.88]);
    const tier1Occlusion = attachOcclusionAttribute(tier1Geo, count);
    const tier2Occlusion = attachOcclusionAttribute(tier2Geo, count);
    const tier3Occlusion = attachOcclusionAttribute(tier3Geo, count);

    // Share ONE wind-swayed painterly foliage material across all 3 pine canopy tiers
    const foliageMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.foliagePaintTexture,
      vertexColors: true,
      roughness: 0.84,
      metalness: 0.0,
      flatShading: true,
    });
    this.applyWindSway(
      foliageMat,
      {
        minY: -0.85,
        heightSpan: 1.7,
        amp: 0.085,
        freq: 1.75,
        baseSway: 0.34,
      },
      true,
    );

    const tier1 = new THREE.InstancedMesh(tier1Geo, foliageMat, count);
    const tier2 = new THREE.InstancedMesh(tier2Geo, foliageMat, count);
    const tier3 = new THREE.InstancedMesh(tier3Geo, foliageMat, count);
    for (const m of [tier1, tier2, tier3]) {
      m.castShadow = true;
      m.receiveShadow = true;
    }

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    for (let i = 0; i < count; i++) {
      const sp = spots[i];
      if (!sp) continue;
      const s = sp.scale;
      const lean = isMesa ? 0.14 : isCoastal ? 0.08 : 0;

      dummy.position.set(sp.pos.x, sp.pos.y + 0.62 * s, sp.pos.z);
      dummy.rotation.set(lean * 0.4, sp.rotY, lean);
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);

      dummy.position.set(sp.pos.x, sp.pos.y + (isMesa ? 1.28 : 1.55) * s, sp.pos.z);
      dummy.rotation.set(lean * 0.25, sp.rotY, lean * 0.5);
      dummy.updateMatrix();
      tier1.setMatrixAt(i, dummy.matrix);

      dummy.position.set(
        sp.pos.x + Math.cos(sp.rotY) * (isMesa ? 0.22 * s : 0),
        sp.pos.y + (isMesa ? 1.88 : isAlpine ? 2.55 : 2.38) * s,
        sp.pos.z + Math.sin(sp.rotY) * (isMesa ? 0.22 * s : 0),
      );
      dummy.rotation.set(0, sp.rotY + 0.45, lean * 0.35);
      dummy.updateMatrix();
      tier2.setMatrixAt(i, dummy.matrix);

      dummy.position.set(
        sp.pos.x + Math.cos(sp.rotY) * (isMesa ? 0.32 * s : 0),
        sp.pos.y + (isMesa ? 2.38 : isAlpine ? 3.45 : 3.12) * s,
        sp.pos.z + Math.sin(sp.rotY) * (isMesa ? 0.32 * s : 0),
      );
      dummy.rotation.set(0, sp.rotY + 0.9, 0);
      dummy.updateMatrix();
      tier3.setMatrixAt(i, dummy.matrix);

      const hShift = palette.pineHueBase + sp.tint * palette.pineHueSpan;
      color.setHSL(hShift, palette.pineSat, palette.pineLightBase + sp.tint * 0.07);
      tier1.setColorAt(i, color);
      color.setHSL(
        hShift - 0.01,
        Math.min(1, palette.pineSat + 0.02),
        palette.pineLightBase + 0.06 + sp.tint * 0.07,
      );
      tier2.setColorAt(i, color);
      color.setHSL(
        hShift - 0.02,
        Math.min(1, palette.pineSat + 0.04),
        palette.pineLightBase + 0.13 + sp.tint * 0.07,
      );
      if (palette.pineTopFrostTint > 0) {
        color.lerp(ALPINE_FROST_TINT, palette.pineTopFrostTint);
      }
      tier3.setColorAt(i, color);

      this.registerAnchor({
        category: "tree",
        collapseKind: "tree",
        pos: { ...sp.pos },
        scale: s,
        color: color.getHex(),
        rotationY: sp.rotY,
        visible: true,
        bindings: [
          { mesh: trunks, index: i, occlusionAttr: trunkOcclusion },
          { mesh: tier1, index: i, occlusionAttr: tier1Occlusion },
          { mesh: tier2, index: i, occlusionAttr: tier2Occlusion },
          { mesh: tier3, index: i, occlusionAttr: tier3Occlusion },
        ],
      });
    }

    for (const m of [trunks, tier1, tier2, tier3]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) {
        m.instanceColor.needsUpdate = true;
      }
      this.sceneryGroup.add(m);
    }
  }

  private buildInstancedOaks(
    spots: ReadonlyArray<{ pos: Vec3; scale: number; rotY: number; tint: number }>,
    theme: ThemeId,
  ): void {
    const count = spots.length;
    if (count === 0) return;
    const palette = getBiomePropPalette(theme);
    const isAcacia = theme === "canyon_arch";
    const isPalm = theme === "twin_pillars";
    const isAlpineBirch = theme === "mountain_spine";

    const trunkGeo = new THREE.CylinderGeometry(
      isPalm ? 0.1 : 0.15,
      isPalm ? 0.22 : 0.28,
      isPalm ? 2.65 : isAcacia ? 2.15 : 1.65,
      8,
    );
    bakeVerticalVertexGradient(trunkGeo, [0.66, 0.64, 0.62], [1.0, 1.0, 0.98]);
    const oakTrunkOcclusion = attachOcclusionAttribute(trunkGeo, count);
    const trunkMat = new THREE.MeshStandardMaterial({
      color: isAlpineBirch ? 0xd9d2c7 : isPalm ? 0xb48a62 : 0xc29570,
      map: this.barkPaintTexture,
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.0,
    });
    applyInstancedOcclusionDitherShader(
      trunkMat,
      `critter_prop_dither_oak_trunk_${theme}`,
    );
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, count);
    trunks.castShadow = true;
    trunks.receiveShadow = true;

    const crownMainGeo = new THREE.IcosahedronGeometry(1.05, 1);
    const crownSideGeoA = new THREE.IcosahedronGeometry(0.76, 1);
    const crownSideGeoB = new THREE.IcosahedronGeometry(0.76, 1);
    perturbBoulderGeometry(crownMainGeo);
    perturbBoulderGeometry(crownSideGeoA);
    perturbBoulderGeometry(crownSideGeoB);
    crownMainGeo.scale(1.16, 0.62, 1.04);
    crownSideGeoA.scale(1.12, 0.56, 0.98);
    crownSideGeoB.scale(1.06, 0.58, 1.02);
    bakeVerticalVertexGradient(crownMainGeo, [0.56, 0.72, 0.78], [1.06, 1.04, 0.88]);
    bakeVerticalVertexGradient(crownSideGeoA, [0.56, 0.72, 0.78], [1.06, 1.04, 0.88]);
    bakeVerticalVertexGradient(crownSideGeoB, [0.56, 0.72, 0.78], [1.06, 1.04, 0.88]);
    const crownMainOcclusion = attachOcclusionAttribute(crownMainGeo, count);
    const crownSideAOcclusion = attachOcclusionAttribute(crownSideGeoA, count);
    const crownSideBOcclusion = attachOcclusionAttribute(crownSideGeoB, count);

    // Share ONE lush smooth painterly wind-swayed leaf material across all 3 canopy crowns
    const leafMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.foliagePaintTexture,
      vertexColors: true,
      roughness: 0.82,
      metalness: 0.0,
      flatShading: false,
    });
    this.applyWindSway(
      leafMat,
      {
        minY: -1.05,
        heightSpan: 2.1,
        amp: isPalm ? 0.13 : 0.085,
        freq: isPalm ? 1.55 : 1.75,
        baseSway: 0.34,
      },
      true,
    );

    const crownMain = new THREE.InstancedMesh(crownMainGeo, leafMat, count);
    const crownSideA = new THREE.InstancedMesh(crownSideGeoA, leafMat, count);
    const crownSideB = new THREE.InstancedMesh(crownSideGeoB, leafMat, count);
    for (const m of [crownMain, crownSideA, crownSideB]) {
      m.castShadow = true;
      m.receiveShadow = true;
    }

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    for (let i = 0; i < count; i++) {
      const sp = spots[i];
      if (!sp) continue;
      const s = sp.scale;
      const cosR = Math.cos(sp.rotY);
      const sinR = Math.sin(sp.rotY);

      if (isPalm) {
        // Leaning coastal palm silhouette with arching elongated frond sprays
        const leanTilt = 0.24;
        const topX = sp.pos.x + cosR * 0.52 * s;
        const topZ = sp.pos.z + sinR * 0.52 * s;

        dummy.position.set(
          sp.pos.x + cosR * 0.24 * s,
          sp.pos.y + 1.24 * s,
          sp.pos.z + sinR * 0.24 * s,
        );
        dummy.rotation.set(sinR * leanTilt, sp.rotY, -cosR * leanTilt);
        dummy.scale.set(s, s, s);
        dummy.updateMatrix();
        trunks.setMatrixAt(i, dummy.matrix);

        dummy.position.set(topX, sp.pos.y + 2.52 * s, topZ);
        dummy.rotation.set(0.18, sp.rotY, 0.14);
        dummy.scale.set(1.52 * s, 0.34 * s, 0.58 * s);
        dummy.updateMatrix();
        crownMain.setMatrixAt(i, dummy.matrix);

        dummy.position.set(topX + cosR * 0.35 * s, sp.pos.y + 2.42 * s, topZ + sinR * 0.35 * s);
        dummy.rotation.set(-0.22, sp.rotY + Math.PI * 0.34, 0.24);
        dummy.scale.set(1.65 * s, 0.28 * s, 0.55 * s);
        dummy.updateMatrix();
        crownSideA.setMatrixAt(i, dummy.matrix);

        dummy.position.set(topX - cosR * 0.25 * s, sp.pos.y + 2.45 * s, topZ - sinR * 0.25 * s);
        dummy.rotation.set(0.24, sp.rotY - Math.PI * 0.34, -0.2);
        dummy.scale.set(1.6 * s, 0.28 * s, 0.55 * s);
        dummy.updateMatrix();
        crownSideB.setMatrixAt(i, dummy.matrix);
      } else if (isAcacia) {
        // Flat-topped sunlit savanna/mesa acacia umbrella silhouette
        dummy.position.set(sp.pos.x, sp.pos.y + 0.98 * s, sp.pos.z);
        dummy.rotation.set(0.08, sp.rotY, -0.1);
        dummy.scale.set(s, s, s);
        dummy.updateMatrix();
        trunks.setMatrixAt(i, dummy.matrix);

        dummy.position.set(sp.pos.x, sp.pos.y + 2.28 * s, sp.pos.z);
        dummy.rotation.set(0.04, sp.rotY, 0.04);
        dummy.scale.set(1.55 * s, 0.38 * s, 1.48 * s);
        dummy.updateMatrix();
        crownMain.setMatrixAt(i, dummy.matrix);

        dummy.position.set(
          sp.pos.x + cosR * 0.88 * s,
          sp.pos.y + 2.08 * s,
          sp.pos.z + sinR * 0.88 * s,
        );
        dummy.rotation.set(0, sp.rotY, 0);
        dummy.scale.set(1.22 * s, 0.34 * s, 1.18 * s);
        dummy.updateMatrix();
        crownSideA.setMatrixAt(i, dummy.matrix);

        dummy.position.set(
          sp.pos.x - cosR * 0.82 * s,
          sp.pos.y + 2.16 * s,
          sp.pos.z - sinR * 0.82 * s,
        );
        dummy.rotation.set(0, sp.rotY, 0);
        dummy.scale.set(1.15 * s, 0.32 * s, 1.12 * s);
        dummy.updateMatrix();
        crownSideB.setMatrixAt(i, dummy.matrix);
      } else {
        // Storybook oak (emerald_spire) / frost-kissed sub-alpine birch (mountain_spine)
        dummy.position.set(sp.pos.x, sp.pos.y + 0.75 * s, sp.pos.z);
        dummy.rotation.set(0, sp.rotY, 0);
        dummy.scale.set(s, s, s);
        dummy.updateMatrix();
        trunks.setMatrixAt(i, dummy.matrix);

        dummy.position.set(sp.pos.x, sp.pos.y + 2.18 * s, sp.pos.z);
        dummy.rotation.set(0.15, sp.rotY, 0.1);
        dummy.scale.set(
          (isAlpineBirch ? 0.94 : 1.12) * s,
          (isAlpineBirch ? 1.06 : 0.88) * s,
          (isAlpineBirch ? 0.94 : 1.08) * s,
        );
        dummy.updateMatrix();
        crownMain.setMatrixAt(i, dummy.matrix);

        dummy.position.set(
          sp.pos.x + cosR * 0.72 * s,
          sp.pos.y + 1.88 * s,
          sp.pos.z + sinR * 0.72 * s,
        );
        dummy.scale.set(0.95 * s, 0.82 * s, 0.95 * s);
        dummy.updateMatrix();
        crownSideA.setMatrixAt(i, dummy.matrix);

        dummy.position.set(
          sp.pos.x - cosR * 0.65 * s,
          sp.pos.y + 1.98 * s,
          sp.pos.z - sinR * 0.62 * s,
        );
        dummy.scale.set(0.9 * s, 0.8 * s, 0.9 * s);
        dummy.updateMatrix();
        crownSideB.setMatrixAt(i, dummy.matrix);
      }

      const hue = palette.oakHueBase + sp.tint * palette.oakHueSpan;
      color.setHSL(hue, palette.oakSat, palette.oakLightBase + sp.tint * 0.08);
      if (isAlpineBirch) {
        color.lerp(ALPINE_FROST_TINT, 0.22);
      }
      crownMain.setColorAt(i, color);
      color.setHSL(
        hue + 0.02,
        Math.max(0.1, palette.oakSat - 0.02),
        palette.oakLightBase - 0.05 + sp.tint * 0.07,
      );
      crownSideA.setColorAt(i, color);
      color.setHSL(
        hue - 0.02,
        Math.min(1, palette.oakSat + 0.05),
        palette.oakLightBase + 0.06 + sp.tint * 0.08,
      );
      crownSideB.setColorAt(i, color);

      this.registerAnchor({
        category: "tree",
        collapseKind: "tree",
        pos: { ...sp.pos },
        scale: s,
        color: color.getHex(),
        rotationY: sp.rotY,
        visible: true,
        bindings: [
          { mesh: trunks, index: i, occlusionAttr: oakTrunkOcclusion },
          { mesh: crownMain, index: i, occlusionAttr: crownMainOcclusion },
          { mesh: crownSideA, index: i, occlusionAttr: crownSideAOcclusion },
          { mesh: crownSideB, index: i, occlusionAttr: crownSideBOcclusion },
        ],
      });
    }

    for (const m of [trunks, crownMain, crownSideA, crownSideB]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) {
        m.instanceColor.needsUpdate = true;
      }
      this.sceneryGroup.add(m);
    }
  }

  private buildInstancedBoulders(
    spots: ReadonlyArray<{
      pos: Vec3;
      sx: number;
      sy: number;
      sz: number;
      rotX: number;
      rotY: number;
      rotZ: number;
      tint: number;
      mossy: boolean;
    }>,
    theme: ThemeId,
  ): void {
    const count = spots.length;
    if (count === 0) return;
    const palette = getBiomePropPalette(theme);
    const isAlpine = theme === "mountain_spine";
    const isCanyon = theme === "canyon_arch";

    const rockGeo = new THREE.DodecahedronGeometry(0.56, 1);
    perturbBoulderGeometry(rockGeo);
    bakeVerticalVertexGradient(rockGeo, [0.64, 0.68, 0.74], [1.0, 1.0, 0.96]);
    const rockOcclusion = attachOcclusionAttribute(rockGeo, count);
    const rockMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.rockPaintTexture,
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.0,
      flatShading: true,
    });
    applyInstancedOcclusionDitherShader(
      rockMat,
      `critter_prop_dither_rock_${theme}`,
    );
    const rocks = new THREE.InstancedMesh(rockGeo, rockMat, count);
    rocks.castShadow = true;
    rocks.receiveShadow = true;

    // Only allocate cap slots for actually mossy/frosted boulders (zero wasted degenerate instances)
    let mossyTotal = 0;
    for (let i = 0; i < count; i++) {
      if (spots[i]?.mossy) {
        mossyTotal += 1;
      }
    }

    let mossCaps: THREE.InstancedMesh | null = null;
    let mossOcclusion: THREE.InstancedBufferAttribute | undefined;
    if (mossyTotal > 0) {
      const mossGeo = new THREE.SphereGeometry(0.42, isAlpine ? 6 : 8, isAlpine ? 4 : 6);
      bakeVerticalVertexGradient(
        mossGeo,
        isAlpine ? [0.76, 0.9, 1.0] : [0.56, 0.72, 0.78],
        isAlpine ? [1.0, 1.0, 1.0] : [1.06, 1.04, 0.88],
      );
      mossOcclusion = attachOcclusionAttribute(mossGeo, mossyTotal);
      const mossMat = new THREE.MeshStandardMaterial({
        color: isAlpine ? 0xdbf4ff : palette.mossCapColorHex,
        map: isAlpine ? null : this.foliagePaintTexture,
        emissive: isAlpine ? 0x2c6896 : 0x000000,
        emissiveIntensity: isAlpine ? 0.24 : 0,
        vertexColors: true,
        roughness: isAlpine ? 0.28 : 0.9,
        metalness: 0.0,
        flatShading: isAlpine || isCanyon,
      });
      applyInstancedOcclusionDitherShader(
        mossMat,
        `critter_prop_dither_moss_${theme}`,
      );
      mossCaps = new THREE.InstancedMesh(mossGeo, mossMat, mossyTotal);
      mossCaps.receiveShadow = true;
    }

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let mossIdx = 0;

    for (let i = 0; i < count; i++) {
      const sp = spots[i];
      if (!sp) continue;

      dummy.position.set(sp.pos.x, sp.pos.y + sp.sy * 0.28, sp.pos.z);
      dummy.rotation.set(sp.rotX, sp.rotY, sp.rotZ);
      dummy.scale.set(sp.sx, sp.sy, sp.sz);
      dummy.updateMatrix();
      rocks.setMatrixAt(i, dummy.matrix);

      // Biome-harmonized weathered boulder tinting
      if (sp.tint < palette.boulderWarmRatio) {
        color.setHSL(
          palette.boulderWarmHue,
          palette.boulderWarmSat,
          palette.boulderWarmLight + sp.tint * 0.14,
        );
      } else {
        color.setHSL(
          palette.boulderCoolHue,
          palette.boulderCoolSat,
          palette.boulderCoolLight + sp.tint * 0.12,
        );
      }
      rocks.setColorAt(i, color);

      const bindings: InstancedBinding[] = [
        { mesh: rocks, index: i, occlusionAttr: rockOcclusion },
      ];
      if (sp.mossy && mossCaps) {
        dummy.position.set(
          sp.pos.x,
          sp.pos.y + sp.sy * (isAlpine ? 0.54 : 0.42),
          sp.pos.z,
        );
        dummy.rotation.set(isAlpine ? 0.15 : 0, sp.rotY, isAlpine ? -0.1 : 0);
        dummy.scale.set(
          sp.sx * (isAlpine ? 0.56 : 0.64),
          sp.sy * (isAlpine ? 0.58 : 0.22),
          sp.sz * (isAlpine ? 0.56 : 0.64),
        );
        dummy.updateMatrix();
        mossCaps.setMatrixAt(mossIdx, dummy.matrix);
        bindings.push({
          mesh: mossCaps,
          index: mossIdx,
          ...(mossOcclusion ? { occlusionAttr: mossOcclusion } : {}),
        });
        mossIdx += 1;
      }

      this.registerAnchor({
        category: "boulder",
        collapseKind: "boulder",
        pos: { ...sp.pos },
        scale: (sp.sx + sp.sy + sp.sz) / 3,
        color: color.getHex(),
        rotationY: sp.rotY,
        visible: true,
        bindings,
      });
    }

    rocks.instanceMatrix.needsUpdate = true;
    if (rocks.instanceColor) rocks.instanceColor.needsUpdate = true;
    this.sceneryGroup.add(rocks);
    if (mossCaps) {
      mossCaps.instanceMatrix.needsUpdate = true;
      this.sceneryGroup.add(mossCaps);
    }
  }

  private buildCliffButtresses(
    world: SdfWorld,
    waterLevel: number,
    rng: () => number,
    isClearOfAvoid: (pos: Vec3, radius: number) => boolean,
  ): void {
    const isGrand = world.mapScale === "grand";
    const step = isGrand ? 2.4 : 1.6;
    const minSpacing = isGrand ? 2.8 : 2.0;
    const maxCount = isGrand ? 300 : 220;
    const margin = 1.5;
    const maxY = world.worldHeight * 0.54;
    const minY = waterLevel + 1.4;
    const grid = new SpatialGrid2D(minSpacing);

    // Pre-compute emerald_spire tunnel mouths so cliff columns frame openings instead of blocking them
    const tunnelKeepouts = this.detectEmeraldSpireTunnelMouths(world);

    const isClearOfTunnels = (px: number, py: number, pz: number): boolean => {
      for (const m of tunnelKeepouts) {
        if (Math.hypot(px - m.x, pz - m.z) < m.archR + 4.6 && Math.abs(py - m.y) < m.archR + 3.8) {
          return false;
        }
      }
      return true;
    };

    interface ButtressSpec {
      x: number;
      z: number;
      nx: number;
      nz: number;
      centerY: number;
      sx: number;
      sy: number;
      sz: number;
      supportPos: Vec3;
      tintJitter: number;
      hueJitter: number;
    }

    const candidates: Array<{
      x: number;
      y: number;
      z: number;
      nx: number;
      nz: number;
      localTopY: number;
      order: number;
    }> = [];

    for (let x = margin; x <= world.worldWidth - margin; x += step) {
      for (let z = margin; z <= world.worldDepth - margin; z += step) {
        for (let y = minY; y <= maxY; y += 2.4) {
          if (Math.abs(world.sample(x, y, z)) >= 0.78) continue;
          const n = world.sampleNormal(x, y, z);
          if (Math.abs(n.y) >= 0.34) continue;
          const hLen = Math.hypot(n.x, n.z);
          if (hLen <= 0.84) continue;
          const nx = n.x / hLen;
          const nz = n.z / hLen;
          const supportPos: Vec3 = { x: x - nx * 1.35, y, z: z - nz * 1.35 };
          if (world.sample(supportPos.x, supportPos.y, supportPos.z) >= -0.25) {
            continue;
          }
          if (world.sample(x + nx * 1.75, y, z + nz * 1.75) <= 0.35) {
            continue;
          }
          if (!isClearOfAvoid({ x, y, z }, 4.6)) continue;
          if (!isClearOfTunnels(x, y, z)) continue;
          const localTopY = world.getSurfaceY(x - nx * 1.2, z - nz * 1.2);
          if (localTopY === null || localTopY <= waterLevel + 2.8) continue;
          candidates.push({ x, y, z, nx, nz, localTopY, order: rng() });
        }
      }
    }

    candidates.sort((a, b) => b.order - a.order);

    const specs: ButtressSpec[] = [];
    for (const c of candidates) {
      if (specs.length >= maxCount) break;
      const pos2d: Vec3 = { x: c.x, y: 0, z: c.z };
      if (!grid.isClear(pos2d, minSpacing)) continue;

      const waterFloor = waterLevel - 2.2;
      const maxCliffH = c.localTopY - 0.35 - waterFloor;
      if (maxCliffH < 3.0) continue;
      const sy = maxCliffH * (0.78 + rng() * 0.22);
      const centerY = waterFloor + sy * 0.5;
      const sx = 3.2 + rng() * 2.2;
      const sz = 1.9 + rng() * 1.2;
      const embed = 0.58 * sz;

      grid.insert(pos2d);
      specs.push({
        x: c.x - c.nx * embed,
        z: c.z - c.nz * embed,
        nx: c.nx,
        nz: c.nz,
        centerY,
        sx,
        sy,
        sz,
        supportPos: { x: c.x - c.nx * 1.35, y: c.y, z: c.z - c.nz * 1.35 },
        tintJitter: (rng() - 0.5) * 0.14,
        hueJitter: (rng() - 0.5) * 0.03,
      });
    }

    const count = specs.length;
    if (count === 0) return;

    const geo = new THREE.CylinderGeometry(0.82, 1.24, 1.0, 10, 12);
    const pos = geo.getAttribute("position");
    if (pos instanceof THREE.BufferAttribute) {
      for (let i = 0; i < pos.count; i++) {
        const vx = pos.getX(i);
        const vy = pos.getY(i);
        const vz = pos.getZ(i);
        const r = Math.hypot(vx, vz);
        if (r > 1e-4) {
          const tY = vy + 0.5;
          const yRing = Math.round(tY * 12);
          const angle = Math.atan2(vz, vx);
          const ridge =
            Math.cos(angle * 3.0) * 0.11 +
            Math.sin(angle * 5.0 + yRing * 1.9) * 0.06;
          const strataStep = yRing % 2 === 0 ? 0.11 : -0.06;
          const topTaper =
            tY > 0.9 ? 1.0 - ((tY - 0.9) / 0.1) * 0.34 : 1.0;
          const scaleR = Math.max(0.45, (1.0 + ridge + strataStep) * topTaper);
          pos.setX(i, vx * scaleR);
          pos.setZ(i, vz * scaleR);
        } else if (vy > 0.45) {
          pos.setY(i, vy + 0.04);
        }
      }
      pos.needsUpdate = true;
    }
    geo.computeVertexNormals();
    bakeVerticalVertexGradient(geo, [0.88, 0.84, 0.8], [1.14, 1.06, 0.94]);
    attachOcclusionAttribute(geo, count);

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.rockPaintTexture,
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.0,
      flatShading: false,
    });
    applyInstancedOcclusionDitherShader(
      mat,
      `critter_prop_dither_cliff_${world.theme}`,
    );

    const mesh = new THREE.InstancedMesh(geo, mat, count);
    mesh.name = "cliff_buttresses";
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    const baseHex = BIOME_CLIFF_BUTTRESS_COLORS[world.theme] ?? 0xc98856;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    for (let i = 0; i < count; i++) {
      const sp = specs[i];
      if (!sp) continue;
      dummy.position.set(sp.x, sp.centerY, sp.z);
      dummy.rotation.set(0, Math.atan2(sp.nx, sp.nz), 0);
      dummy.scale.set(sp.sx, sp.sy, sp.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);

      color.setHex(baseHex);
      color.offsetHSL(sp.hueJitter, 0, sp.tintJitter);
      mesh.setColorAt(i, color);

      this.cliffButtresses.push({
        mesh,
        index: i,
        supportPos: sp.supportPos,
        visible: true,
      });
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.sceneryGroup.add(mesh);
  }

  private detectEmeraldSpireTunnelMouths(
    world: SdfWorld,
  ): Array<{ x: number; y: number; z: number; nx: number; nz: number; archR: number }> {
    if (world.theme !== "emerald_spire") {
      return [];
    }
    const isGrand = world.mapScale === "grand";
    const cx = world.centerX;
    const cz = world.centerZ;
    const halfSpan = Math.min(world.worldWidth, world.worldDepth) * 0.5;
    const wx = (u: number): number => cx + u * halfSpan;
    const wz = (v: number): number => cz + v * halfSpan;

    // Match shared/src/sdf.ts emerald_spire tunnel geometry directly
    const coveTop = world.worldHeight * 0.34;
    const spawnTopY = world.worldHeight * 0.50;
    const tunnelY = spawnTopY - (isGrand ? 4.2 : 2.5);
    const passY = spawnTopY - (isGrand ? 4.6 : 2.8);
    const passR = isGrand ? 3.2 : 1.9;
    const spireTunnelR = isGrand ? 3.8 : 2.3;
    const coveCaveR = isGrand ? 2.6 : 1.55;
    const coveCaveMidY = tunnelY + (isGrand ? 1.4 : 0.85);
    const coveCaveLowY = coveTop + (isGrand ? 1.2 : 0.75);
    const invSqrt2 = 1 / Math.SQRT2;

    const specs: ReadonlyArray<{
      ox: number;
      oy: number;
      oz: number;
      dx: number;
      dz: number;
      maxDist: number;
      archR: number;
    }> = [
      // 4 outer bastion passes
      { ox: cx, oy: passY, oz: wz(-0.58), dx: 1, dz: 0, maxDist: halfSpan * 0.36, archR: passR },
      { ox: cx, oy: passY, oz: wz(0.58), dx: 1, dz: 0, maxDist: halfSpan * 0.36, archR: passR },
      { ox: wx(-0.58), oy: passY, oz: cz, dx: 0, dz: 1, maxDist: halfSpan * 0.36, archR: passR },
      { ox: wx(0.58), oy: passY, oz: cz, dx: 0, dz: 1, maxDist: halfSpan * 0.36, archR: passR },
      // 2 central spire tunnels
      { ox: cx, oy: tunnelY, oz: cz, dx: 1, dz: 0, maxDist: halfSpan * 0.44, archR: spireTunnelR },
      { ox: cx, oy: tunnelY, oz: cz, dx: 0, dz: 1, maxDist: halfSpan * 0.44, archR: spireTunnelR * 0.92 },
      // NW & SE diagonal cove caves (facing outward toward coves)
      { ox: wx(-0.25), oy: (coveCaveLowY + coveCaveMidY) * 0.5, oz: wz(-0.25), dx: -invSqrt2, dz: -invSqrt2, maxDist: halfSpan * 0.32, archR: coveCaveR },
      { ox: wx(0.25), oy: (coveCaveLowY + coveCaveMidY) * 0.5, oz: wz(0.25), dx: invSqrt2, dz: invSqrt2, maxDist: halfSpan * 0.32, archR: coveCaveR },
    ];

    const mouths: Array<{ x: number; y: number; z: number; nx: number; nz: number; archR: number }> = [];
    const seen = new SpatialGrid2D(4.5);
    for (const sp of specs) {
      for (const sgn of [-1, 1] as const) {
        const dirX = sp.dx * sgn;
        const dirZ = sp.dz * sgn;
        let sawRoof = false;
        for (let d = 0.8; d <= sp.maxDist; d += 0.8) {
          const px = sp.ox + dirX * d;
          const pz = sp.oz + dirZ * d;
          if (px < 2 || pz < 2 || px > world.worldWidth - 2 || pz > world.worldDepth - 2) break;
          const core = world.sample(px, sp.oy, pz);
          const roof = world.sample(px, sp.oy + sp.archR * 1.15, pz);
          if (roof < -0.1) {
            sawRoof = true;
          } else if (sawRoof && roof > 0.15 && core > 0.1) {
            const cliffNormal = world.sampleNormal(
              px - dirX * 0.6,
              sp.oy + sp.archR * 0.9,
              pz - dirZ * 0.6,
            );
            if (Math.abs(cliffNormal.y) >= 0.55) {
              continue;
            }
            if (world.sample(px - dirX * 2.2, sp.oy, pz - dirZ * 2.2) <= 0.2) {
              continue;
            }
            const localTopY = world.getSurfaceY(px - dirX * 1.4, pz - dirZ * 1.4);
            if (localTopY === null || localTopY < sp.oy + sp.archR * 0.95 + 0.85) {
              continue;
            }
            if (seen.isClear({ x: px, y: 0, z: pz }, 4.5)) {
              seen.insert({ x: px, y: 0, z: pz });
              mouths.push({
                x: px - dirX * 1.05,
                y: sp.oy - sp.archR * 0.48,
                z: pz - dirZ * 1.05,
                nx: dirX,
                nz: dirZ,
                archR: sp.archR,
              });
            }
            break;
          }
        }
      }
    }
    return mouths;
  }

  private buildTunnelPortals(
    world: SdfWorld,
    waterLevel: number,
    rng: () => number,
    isClearOfAvoid: (p: Vec3, minDist: number) => boolean,
  ): void {
    const portals = this.detectEmeraldSpireTunnelMouths(world).filter(
      (p) => p.y >= waterLevel - 1.5 && isClearOfAvoid({ x: p.x, y: p.y, z: p.z }, 1.2),
    );
    if (portals.length === 0) return;

    const stoneMat = new THREE.MeshStandardMaterial({
      color: 0xa49684,
      map: this.rockPaintTexture,
      roughness: 0.92,
      metalness: 0.0,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x7b7166,
      map: this.rockPaintTexture,
      roughness: 0.94,
      metalness: 0.0,
    });
    const darkVoidMat = new THREE.MeshStandardMaterial({
      color: 0x14171c,
      roughness: 1.0,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    const unitPierGeo = new THREE.CylinderGeometry(0.92, 1.08, 1.0, 7);
    const unitPlinthGeo = new THREE.CylinderGeometry(1.12, 1.18, 1.0, 7);
    const unitVoussoirGeo = new THREE.CylinderGeometry(0.76, 1.02, 1.0, 6);
    const unitVoidVaultGeo = new THREE.CircleGeometry(1.0, 18, 0, Math.PI);
    const unitVoidRectGeo = new THREE.PlaneGeometry(1.0, 1.0);

    const portalGroup = new THREE.Group();
    portalGroup.name = "tunnel_masonry_portals";
    for (let i = 0; i < portals.length; i++) {
      const p = portals[i];
      if (!p) continue;
      const arch = new THREE.Group();
      arch.name = `tunnel_portal_${i}`;
      arch.position.set(p.x, p.y, p.z);
      arch.rotation.y = Math.atan2(p.nx, p.nz) + (rng() - 0.5) * 0.03;

      const archSpan = p.archR * 0.86;
      const pierH = p.archR * 0.44;
      const pierR = p.archR * 0.2;

      const voidVault = new THREE.Mesh(unitVoidVaultGeo, darkVoidMat);
      voidVault.scale.set(archSpan * 0.94, archSpan * 0.88 * 0.94, 1);
      voidVault.position.set(0, pierH, -0.22);
      const voidDoor = new THREE.Mesh(unitVoidRectGeo, darkVoidMat);
      voidDoor.scale.set(archSpan * 1.88, Math.max(0.2, pierH), 1);
      voidDoor.position.set(0, pierH * 0.5, -0.22);
      arch.add(voidVault, voidDoor);

      for (const side of [-1, 1] as const) {
        const pier = new THREE.Mesh(unitPierGeo, stoneMat);
        pier.scale.set(pierR, pierH, pierR * 1.15);
        pier.position.set(side * archSpan, pierH * 0.5, 0);
        pier.castShadow = true;
        pier.receiveShadow = true;
        const plinth = new THREE.Mesh(unitPlinthGeo, trimMat);
        plinth.scale.set(pierR * 1.28, pierR * 0.72, pierR * 1.38);
        plinth.position.set(side * archSpan, pierR * 0.22, 0.14);
        const cap = new THREE.Mesh(unitPlinthGeo, trimMat);
        cap.scale.set(pierR * 1.24, pierR * 0.58, pierR * 1.34);
        cap.position.set(side * archSpan, pierH + pierR * 0.16, 0.1);
        arch.add(pier, plinth, cap);
      }

      // 11 tapered hexagonal stone voussoir arch wedges with oversized keystone framing every cave mouth
      const wedges = 11;
      for (let w = 0; w < wedges; w++) {
        const t = w / (wedges - 1);
        const ang = Math.PI * (0.04 + t * 0.92);
        const isKeystone = w === Math.floor(wedges / 2);
        const wedge = new THREE.Mesh(unitVoussoirGeo, isKeystone ? trimMat : stoneMat);
        const rad = archSpan * 0.99;
        wedge.scale.set(
          pierR * (isKeystone ? 1.18 : 0.95),
          pierR * (isKeystone ? 1.65 : 1.38),
          pierR * (isKeystone ? 1.48 : 1.28),
        );
        wedge.position.set(
          Math.cos(ang) * rad,
          pierH + Math.sin(ang) * rad * 0.88,
          isKeystone ? 0.22 : 0.08,
        );
        wedge.rotation.z = ang - Math.PI * 0.5;
        wedge.castShadow = true;
        wedge.receiveShadow = true;
        arch.add(wedge);
      }
      portalGroup.add(arch);
    }
    this.sceneryGroup.add(portalGroup);
  }

  private buildInstancedFlora(
    spots: ReadonlyArray<{
      pos: Vec3;
      scale: number;
      rotY: number;
      kind: "shrub" | "tuft";
      flowerColorIdx: number;
      hasFlowers: boolean;
    }>,
    theme: ThemeId,
  ): void {
    const count = spots.length;
    if (count === 0) return;
    const palette = getBiomePropPalette(theme);

    // Partition by flora type up front so every InstancedMesh is sized to its exact active count
    // (zero wasted ZERO_MATRIX degenerate vertex-shader slots).
    let shrubTotal = 0;
    let tuftTotal = 0;
    let flowerTotal = 0;
    for (let i = 0; i < count; i++) {
      const sp = spots[i];
      if (!sp) continue;
      if (sp.kind === "shrub") {
        shrubTotal += 1;
      } else {
        tuftTotal += 1;
      }
      if (sp.hasFlowers) {
        flowerTotal += 1;
      }
    }

    let shrubs: THREE.InstancedMesh | null = null;
    if (shrubTotal > 0) {
      const shrubGeo = new THREE.IcosahedronGeometry(0.42, 1);
      perturbBoulderGeometry(shrubGeo);
      shrubGeo.scale(1.05, 0.85, 1.02);
      bakeVerticalVertexGradient(shrubGeo, [0.46, 0.58, 0.58], [1.0, 0.98, 0.84]);
      const shrubMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: this.foliagePaintTexture,
        vertexColors: true,
        roughness: 0.9,
        metalness: 0.0,
        flatShading: false,
      });
      this.applyWindSway(shrubMat, {
        minY: -0.42,
        heightSpan: 0.84,
        amp: 0.04,
        freq: 2.25,
        baseSway: 0.0,
      });
      shrubs = new THREE.InstancedMesh(shrubGeo, shrubMat, shrubTotal);
      shrubs.castShadow = false;
      shrubs.receiveShadow = true;
    }

    let tufts: THREE.InstancedMesh | null = null;
    if (tuftTotal > 0) {
      const tuftGeo = createSculptedGrassTuftGeometry();
      const tuftMat = new THREE.MeshStandardMaterial({
        color: palette.tuftColorHex,
        vertexColors: true,
        roughness: 0.86,
        metalness: 0.0,
        side: THREE.DoubleSide,
      });
      this.applyWindSway(tuftMat, {
        minY: 0.0,
        heightSpan: 0.48,
        amp: 0.095,
        freq: 2.65,
        baseSway: 0.0,
      });
      tufts = new THREE.InstancedMesh(tuftGeo, tuftMat, tuftTotal);
      tufts.castShadow = false;
      tufts.receiveShadow = true;
    }

    let flowers: THREE.InstancedMesh | null = null;
    if (flowerTotal > 0) {
      const flowerGeo = new THREE.OctahedronGeometry(0.11, 0);
      const flowerMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: 0x2a1a05,
        emissiveIntensity: 0.25,
        roughness: 0.55,
        metalness: 0.0,
      });
      // Sway blossoms together with their host shrubs & grass tufts so flowers never float rigidly detached
      this.applyWindSway(flowerMat, {
        minY: -0.11,
        heightSpan: 0.22,
        amp: 0.048,
        freq: 2.35,
        baseSway: 0.65,
      });
      flowers = new THREE.InstancedMesh(flowerGeo, flowerMat, flowerTotal);
      flowers.castShadow = false;
      flowers.receiveShadow = true;
    }

    const flowerPalette = palette.flowerPalette;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let shrubIdx = 0;
    let tuftIdx = 0;
    let flowerIdx = 0;

    for (let i = 0; i < count; i++) {
      const sp = spots[i];
      if (!sp) continue;
      const s = sp.scale;
      const bindings: InstancedBinding[] = [];

      if (sp.kind === "shrub" && shrubs) {
        // Seat rounded bush deeply into turf so it emerges organically with zero floating pancake gap
        dummy.position.set(sp.pos.x, sp.pos.y + 0.06 * s, sp.pos.z);
        dummy.rotation.set(0, sp.rotY, 0);
        dummy.scale.set(0.86 * s, 0.68 * s, 0.86 * s);
        dummy.updateMatrix();
        shrubs.setMatrixAt(shrubIdx, dummy.matrix);

        color.setHSL(
          palette.shrubHueBase + (i % 7) * palette.shrubHueStep,
          palette.shrubSat,
          palette.shrubLightBase + (i % 5) * 0.03,
        );
        shrubs.setColorAt(shrubIdx, color);
        bindings.push({ mesh: shrubs, index: shrubIdx });
        shrubIdx += 1;
      } else if (tufts) {
        dummy.position.set(sp.pos.x, sp.pos.y - 0.02 * s, sp.pos.z);
        dummy.rotation.set(0, sp.rotY, 0);
        dummy.scale.set(1.18 * s, 1.05 * s, 1.18 * s);
        dummy.updateMatrix();
        tufts.setMatrixAt(tuftIdx, dummy.matrix);
        bindings.push({ mesh: tufts, index: tuftIdx });
        tuftIdx += 1;
      }

      if (sp.hasFlowers && flowers) {
        // Flattened nestled blossom cap perched snugly on shrub or grass tuft
        const yOff = 0.16 * s;
        dummy.position.set(
          sp.pos.x + Math.cos(sp.rotY) * 0.12 * s,
          sp.pos.y + yOff,
          sp.pos.z + Math.sin(sp.rotY) * 0.12 * s,
        );
        dummy.rotation.set(0.12, sp.rotY, 0.08);
        dummy.scale.set(1.12 * s, 0.46 * s, 1.12 * s);
        dummy.updateMatrix();
        flowers.setMatrixAt(flowerIdx, dummy.matrix);

        color.setHex(
          flowerPalette[sp.flowerColorIdx % flowerPalette.length] ?? 0xffd84a,
        );
        flowers.setColorAt(flowerIdx, color);
        bindings.push({ mesh: flowers, index: flowerIdx });
        flowerIdx += 1;
      }

      this.registerAnchor({
        category: "flora",
        collapseKind: "shrub",
        pos: { ...sp.pos },
        scale: s,
        color: sp.kind === "shrub" ? color.getHex() : palette.tuftColorHex,
        rotationY: sp.rotY,
        visible: true,
        bindings,
      });
    }

    for (const m of [shrubs, tufts, flowers]) {
      if (!m) continue;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      this.sceneryGroup.add(m);
    }
  }

  private buildLandmarks(
    spots: ReadonlyArray<{
      pos: Vec3;
      kind: "lantern" | PropLandmarkKind;
      rotY: number;
      footingMinY: number;
    }>,
    theme: ThemeId,
  ): void {
    const palette = getBiomePropPalette(theme);
    for (let i = 0; i < spots.length; i++) {
      const sp = spots[i];
      if (!sp) continue;

      const group = new THREE.Group();
      group.name = `${sp.kind}_${i}`;
      const groundedY =
        sp.kind === "lantern"
          ? sp.pos.y - 0.04
          : Math.max(
              sp.pos.y - 0.35,
              Math.min(sp.pos.y - 0.14, sp.footingMinY - 0.06),
            );
      group.position.set(sp.pos.x, groundedY, sp.pos.z);
      group.rotation.y = sp.rotY;

      let glbKind: PropLandmarkKind | undefined;
      let attachedCachedGlb = false;

      if (sp.kind !== "lantern") {
        glbKind = sp.kind;
        const cached = getCachedPropModel(glbKind);
        if (cached) {
          group.add(cached);
          attachedCachedGlb = true;
        }
        if (sp.kind === "watchtower") {
          const skirtMat = this.getOrCreateSharedMat(
            "watchtower_foundation_skirt",
            () =>
              new THREE.MeshStandardMaterial({
                color: 0x9b9284,
                map: this.rockPaintTexture,
                roughness: 0.92,
                metalness: 0.0,
              }),
          );
          const skirt = new THREE.Mesh(
            this.getOrCreateSharedGeo(
              "watchtower_foundation_skirt",
              () => new THREE.CylinderGeometry(1.18, 1.44, 2.2, 8),
            ),
            skirtMat,
          );
          skirt.name = "watchtower_foundation_skirt";
          skirt.position.y = -1.04;
          skirt.castShadow = true;
          skirt.receiveShadow = true;
          group.add(skirt);
        }
      }

      const landmarkOcclusionUniform = { value: 1.0 };

      if (sp.kind === "lantern") {
        const plinthMat = new THREE.MeshStandardMaterial({
          color: 0x8f877b,
          map: this.rockPaintTexture,
          roughness: 0.92,
          metalness: 0.0,
        });
        const ironMat = new THREE.MeshStandardMaterial({
          color: 0x3e444c,
          roughness: 0.62,
          metalness: 0.65,
        });
        const copperMat = new THREE.MeshStandardMaterial({
          color: 0x5c6e62,
          roughness: 0.56,
          metalness: 0.42,
        });
        const glowMat = new THREE.MeshStandardMaterial({
          color: 0xe6bf7a,
          emissive: 0xff9b26,
          emissiveIntensity: 0.72,
          roughness: 0.38,
          metalness: 0.0,
        });
        applyLandmarkOcclusionDitherShader(
          plinthMat,
          landmarkOcclusionUniform,
          "critter_landmark_dither_plinth",
        );
        applyLandmarkOcclusionDitherShader(
          ironMat,
          landmarkOcclusionUniform,
          "critter_landmark_dither_iron",
        );
        applyLandmarkOcclusionDitherShader(
          copperMat,
          landmarkOcclusionUniform,
          "critter_landmark_dither_copper",
        );

        const footing = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_lantern_plinth",
            () => new THREE.CylinderGeometry(0.24, 0.34, 0.32, 6),
          ),
          plinthMat,
        );
        footing.position.y = 0.14;
        footing.castShadow = true;
        footing.receiveShadow = true;

        const post = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_lantern_post",
            () => new THREE.CylinderGeometry(0.062, 0.095, 2.2, 8),
          ),
          ironMat,
        );
        post.position.y = 1.24;
        post.castShadow = true;

        const armCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(0, 2.02, 0),
          new THREE.Vector3(0.18, 2.34, 0),
          new THREE.Vector3(0.46, 2.28, 0),
          new THREE.Vector3(0.5, 2.12, 0),
        ]);
        const arm = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_lantern_arm_curved",
            () => new THREE.TubeGeometry(armCurve, 12, 0.032, 6, false),
          ),
          ironMat,
        );

        const roof = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_lantern_roof_hex",
            () => new THREE.ConeGeometry(0.24, 0.22, 6),
          ),
          copperMat,
        );
        roof.position.set(0.5, 2.12, 0);
        roof.castShadow = true;

        const crystal = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_lantern_glass_hex",
            () => new THREE.CylinderGeometry(0.12, 0.09, 0.24, 6),
          ),
          glowMat,
        );
        crystal.position.set(0.5, 1.92, 0);

        const cageBase = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_lantern_cage_base",
            () => new THREE.CylinderGeometry(0.11, 0.06, 0.08, 6),
          ),
          ironMat,
        );
        cageBase.position.set(0.5, 1.78, 0);

        const lanternHalo = this.createGlowHaloSprite(0xffab3b, 0.68, 0.26);
        lanternHalo.position.set(0.5, 1.92, 0);

        const lanternPool = this.createGroundLightPool(0xffbe55, 1.35, 0.24);
        lanternPool.position.set(0.38, 0.06, 0);

        group.add(
          footing,
          post,
          arm,
          roof,
          crystal,
          cageBase,
          lanternHalo,
          lanternPool,
        );
        this.lanternFlickers.push({
          group,
          crystalMat: glowMat,
          halo: lanternHalo,
          groundPool: lanternPool,
          phase: i * 1.9 + sp.pos.x * 0.3,
        });
      } else if (!attachedCachedGlb && sp.kind === "watchtower") {
        const timberMat = new THREE.MeshStandardMaterial({
          color: 0x8f7a68,
          map: this.barkPaintTexture,
          roughness: 0.92,
          metalness: 0.0,
          flatShading: false,
        });
        const roofMat = new THREE.MeshStandardMaterial({
          color: 0x6f675f,
          map: this.rockPaintTexture,
          roughness: 0.9,
          metalness: 0.0,
          flatShading: false,
        });
        applyLandmarkOcclusionDitherShader(
          timberMat,
          landmarkOcclusionUniform,
          "critter_landmark_dither_wt_timber",
        );
        applyLandmarkOcclusionDitherShader(
          roofMat,
          landmarkOcclusionUniform,
          "critter_landmark_dither_wt_roof",
        );
        const base = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_wt_base",
            () => new THREE.CylinderGeometry(0.62, 0.78, 2.6, 7),
          ),
          timberMat,
        );
        base.position.y = 1.3;
        base.castShadow = true;
        base.receiveShadow = true;

        const deck = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_wt_deck",
            () => new THREE.CylinderGeometry(0.95, 0.82, 0.35, 8),
          ),
          timberMat,
        );
        deck.position.y = 2.75;
        deck.castShadow = true;

        const roof = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_wt_roof",
            () => new THREE.ConeGeometry(1.15, 1.15, 8),
          ),
          roofMat,
        );
        roof.position.y = 3.55;
        roof.castShadow = true;

        group.add(base, deck, roof);
      } else if (!attachedCachedGlb && sp.kind === "gnarled_pine") {
        const barkMat = new THREE.MeshStandardMaterial({
          color: 0xa67c58,
          map: this.barkPaintTexture,
          roughness: 0.92,
          metalness: 0.0,
          flatShading: true,
        });
        const needleMat = new THREE.MeshStandardMaterial({
          color: palette.gnarledPineNeedleHex,
          map: this.foliagePaintTexture,
          roughness: 0.84,
          metalness: 0.0,
          flatShading: true,
        });
        applyLandmarkOcclusionDitherShader(
          barkMat,
          landmarkOcclusionUniform,
          "critter_landmark_dither_gp_bark",
        );
        applyLandmarkOcclusionDitherShader(
          needleMat,
          landmarkOcclusionUniform,
          "critter_landmark_dither_gp_needle",
        );
        const trunk = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_gp_trunk",
            () => new THREE.CylinderGeometry(0.16, 0.34, 2.1, 7),
          ),
          barkMat,
        );
        trunk.position.y = 1.0;
        trunk.rotation.z = 0.14;
        trunk.castShadow = true;

        const canopyA = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_gp_canopyA",
            () => new THREE.ConeGeometry(1.35, 1.75, 8),
          ),
          needleMat,
        );
        canopyA.position.set(0.18, 2.25, 0);
        canopyA.castShadow = true;

        const canopyB = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_gp_canopyB",
            () => new THREE.ConeGeometry(0.92, 1.35, 7),
          ),
          needleMat,
        );
        canopyB.position.set(0.28, 3.2, 0);
        canopyB.castShadow = true;

        group.add(trunk, canopyA, canopyB);
      } else if (!attachedCachedGlb) {
        const stoneMat = new THREE.MeshStandardMaterial({
          color: 0xd9cebc,
          map: this.rockPaintTexture,
          roughness: 0.88,
          metalness: 0.0,
          flatShading: true,
        });
        applyLandmarkOcclusionDitherShader(
          stoneMat,
          landmarkOcclusionUniform,
          "critter_landmark_dither_stone",
        );
        const base = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_ruin_base",
            () => new THREE.CylinderGeometry(0.46, 0.56, 0.34, 8),
          ),
          stoneMat,
        );
        base.position.y = 0.14;
        base.castShadow = true;
        base.receiveShadow = true;

        const shaft = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_ruin_shaft",
            () => new THREE.CylinderGeometry(0.28, 0.35, 2.05, 8),
          ),
          stoneMat,
        );
        shaft.position.y = 1.24;
        shaft.castShadow = true;
        shaft.receiveShadow = true;

        const collar = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_ruin_collar",
            () => new THREE.TorusGeometry(0.32, 0.06, 7, 16),
          ),
          stoneMat,
        );
        collar.rotation.x = Math.PI * 0.5;
        collar.position.y = 2.1;

        const cap = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "landmark_ruin_cap",
            () => new THREE.CylinderGeometry(0.44, 0.3, 0.26, 8),
          ),
          stoneMat,
        );
        cap.position.y = 2.34;
        cap.rotation.z = 0.08;
        cap.castShadow = true;

        group.add(base, shaft, collar, cap);
      }

      const collapseKind: CollapsedPropInfo["kind"] =
        sp.kind === "watchtower" || sp.kind === "lantern"
          ? "watchtower"
          : sp.kind === "gnarled_pine"
            ? "tree"
            : "ruin_arch";
      const collapseColor =
        sp.kind === "watchtower"
          ? 0xb98a64
          : sp.kind === "lantern"
            ? 0xb48562
            : sp.kind === "gnarled_pine"
              ? palette.gnarledPineNeedleHex
              : 0xd9cebc;
      this.sceneryGroup.add(group);
      const anchor: TrackedPropAnchor = {
        category: "landmark",
        collapseKind,
        pos: { ...sp.pos },
        scale: 1.0,
        color: collapseColor,
        rotationY: sp.rotY,
        visible: true,
        bindings: [],
        landmarkGroup: group,
        landmarkOcclusionUniform,
        ...(glbKind ? { glbKind } : {}),
      };
      this.registerAnchor(anchor);

      if (glbKind && !attachedCachedGlb) {
        loadLandmarkGlbIntoGroup(
          glbKind,
          group,
          () => anchor.visible && group.parent === this.sceneryGroup,
          () => {
            group.visible = anchor.visible && anchor.aimHidden !== true;
          },
        );
      }
    }
  }

  private createHazardVisual(hazard: HazardState): HazardVisual {
    const group = new THREE.Group();
    group.name = `hazard_${hazard.id}`;
    const pulseMaterials: THREE.MeshStandardMaterial[] = [];
    const phaseOffset =
      (hazard.position.x * 0.7 + hazard.position.z * 0.5) % (Math.PI * 2);

    if (hazard.type === "blast_barrel") {
      // Weathered crimson-stained oak gunpowder barrel + dark forged iron hoops + recessed iron bung & braided wick
      const barrelGeo = this.getOrCreateSharedGeo("hazard_barrel_body", () => {
        const profile = [
          new THREE.Vector2(0.01, 0.0),
          new THREE.Vector2(0.4, 0.0),
          new THREE.Vector2(0.48, 0.32),
          new THREE.Vector2(0.52, 0.62),
          new THREE.Vector2(0.48, 0.92),
          new THREE.Vector2(0.4, 1.18),
          new THREE.Vector2(0.01, 1.18),
        ];
        return new THREE.LatheGeometry(profile, 14);
      });
      const barrelMat = new THREE.MeshStandardMaterial({
        color: 0x9e2a1f,
        map: this.barkPaintTexture,
        emissive: 0x3b0d06,
        emissiveIntensity: 0.12,
        roughness: 0.78,
        metalness: 0.0,
      });
      pulseMaterials.push(barrelMat);

      const body = new THREE.Mesh(barrelGeo, barrelMat);
      body.castShadow = true;
      body.receiveShadow = true;

      const hoopMat = this.getOrCreateSharedMat(
        "hazard_barrel_hoop",
        () =>
          new THREE.MeshStandardMaterial({
            color: 0x3a3f46,
            roughness: 0.52,
            metalness: 0.72,
          }),
      );
      const hoopGeo = this.getOrCreateSharedGeo(
        "hazard_barrel_hoop",
        () => new THREE.TorusGeometry(0.49, 0.036, 8, 20),
      );
      const lowHoop = new THREE.Mesh(hoopGeo, hoopMat);
      lowHoop.rotation.x = Math.PI * 0.5;
      lowHoop.position.y = 0.28;

      const highHoop = new THREE.Mesh(hoopGeo, hoopMat);
      highHoop.rotation.x = Math.PI * 0.5;
      highHoop.position.y = 0.88;

      const bung = new THREE.Mesh(
        this.getOrCreateSharedGeo(
          "hazard_barrel_bung",
          () => new THREE.CylinderGeometry(0.11, 0.13, 0.06, 8),
        ),
        hoopMat,
      );
      bung.position.y = 1.19;

      const fuseGeo = this.getOrCreateSharedGeo("hazard_barrel_fuse", () => {
        const fuseCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(0, 1.2, 0),
          new THREE.Vector3(0.05, 1.32, 0.03),
          new THREE.Vector3(0.13, 1.39, 0.07),
        ]);
        return new THREE.TubeGeometry(fuseCurve, 8, 0.024, 6, false);
      });
      const fuseMat = this.getOrCreateSharedMat(
        "hazard_barrel_fuse",
        () =>
          new THREE.MeshStandardMaterial({
            color: 0xb59b70,
            roughness: 0.94,
            metalness: 0.0,
          }),
      );
      const fuse = new THREE.Mesh(fuseGeo, fuseMat);

      const coreMat = new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: 0xff6214,
        emissiveIntensity: 1.1,
        roughness: 0.28,
        metalness: 0.0,
      });
      pulseMaterials.push(coreMat);

      const emberTop = new THREE.Mesh(
        this.getOrCreateSharedGeo(
          "hazard_barrel_ember",
          () => new THREE.SphereGeometry(0.045, 8, 6),
        ),
        coreMat,
      );
      emberTop.position.set(0.13, 1.39, 0.07);

      const glowHalo = this.createGlowHaloSprite(0xff8424, 0.38, 0.35);
      glowHalo.position.set(0.13, 1.39, 0.07);

      const warningRing = new THREE.Mesh(
        this.getOrCreateSharedGeo(
          "hazard_barrel_ring",
          () => new THREE.TorusGeometry(0.7, 0.024, 8, 24),
        ),
        new THREE.MeshBasicMaterial({
          color: 0xc2410c,
          transparent: true,
          opacity: 0.34,
          depthWrite: false,
        }),
      );
      warningRing.rotation.x = Math.PI * 0.5;
      warningRing.position.y = 0.07;

      const groundPool = this.createGroundLightPool(0xff7a1a, 1.45, 0.18);

      group.add(body, lowHoop, highHoop, bung, fuse, emberTop, glowHalo, warningRing, groundPool);
      return {
        type: hazard.type,
        group,
        pulseMaterials,
        warningRing,
        glowHalo,
        glowBaseScale: 0.38,
        groundPool,
        groundPoolBaseOpacity: 0.18,
        phaseOffset,
      };
    }

    if (hazard.type === "steam_geyser") {
      // Sculpted volcanic geothermal vent + glowing spring pool + cyan halo, ground pool & rising steam puffs
      const rockMat = this.getOrCreateSharedMat(
        "hazard_geyser_rock",
        () =>
          new THREE.MeshStandardMaterial({
            color: 0x76828e,
            map: this.rockPaintTexture,
            roughness: 0.9,
            metalness: 0.0,
            flatShading: true,
          }),
      );
      const mound = new THREE.Mesh(
        this.getOrCreateSharedGeo(
          "hazard_geyser_mound",
          () => new THREE.CylinderGeometry(0.68, 1.15, 0.42, 10),
        ),
        rockMat,
      );
      mound.position.y = 0.18;
      mound.castShadow = true;
      mound.receiveShadow = true;

      const rim = new THREE.Mesh(
        this.getOrCreateSharedGeo(
          "hazard_geyser_rim",
          () => new THREE.TorusGeometry(0.76, 0.22, 8, 18),
        ),
        rockMat,
      );
      rim.rotation.x = Math.PI * 0.5;
      rim.position.y = 0.34;

      const poolMat = new THREE.MeshStandardMaterial({
        color: 0x78e8ee,
        emissive: 0x1fd8f0,
        emissiveIntensity: 1.2,
        roughness: 0.18,
        metalness: 0.0,
      });
      pulseMaterials.push(poolMat);

      const pool = new THREE.Mesh(
        this.getOrCreateSharedGeo(
          "hazard_geyser_pool",
          () => new THREE.CylinderGeometry(0.62, 0.62, 0.08, 14),
        ),
        poolMat,
      );
      pool.position.y = 0.32;

      const glowHalo = this.createGlowHaloSprite(0x46f0ff, 1.85, 0.48);
      glowHalo.position.y = 0.44;

      const groundPool = this.createGroundLightPool(0x32f0ff, 2.1, 0.38);

      const puffGeo = this.getOrCreateSharedGeo(
        "hazard_geyser_puff",
        () => new THREE.SphereGeometry(0.3, 10, 8),
      );
      const steamPuffs: THREE.Mesh[] = [];
      for (let i = 0; i < 4; i++) {
        const puff = new THREE.Mesh(
          puffGeo,
          new THREE.MeshBasicMaterial({
            color: 0xe2f0f0,
            transparent: true,
            opacity: 0.55,
            depthWrite: false,
          }),
        );
        puff.position.y = 0.55 + i * 0.55;
        group.add(puff);
        steamPuffs.push(puff);
      }

      group.add(mound, rim, pool, glowHalo, groundPool);
      return {
        type: hazard.type,
        group,
        pulseMaterials,
        steamPuffs,
        glowHalo,
        glowBaseScale: 1.85,
        groundPool,
        groundPoolBaseOpacity: 0.38,
        phaseOffset,
      };
    }

    if (hazard.type === "spark_mine") {
      // Riveted weathered slate-iron artillery mine with brass contact horns & crossed top guard cage
      const hullMat = this.getOrCreateSharedMat(
        "hazard_mine_hull",
        () =>
          new THREE.MeshStandardMaterial({
            color: 0x56606c,
            map: this.rockPaintTexture,
            roughness: 0.62,
            metalness: 0.38,
          }),
      );
      const baseRing = new THREE.Mesh(
        this.getOrCreateSharedGeo(
          "hazard_mine_base",
          () => new THREE.CylinderGeometry(0.46, 0.54, 0.12, 8),
        ),
        hullMat,
      );
      baseRing.position.y = 0.06;
      baseRing.castShadow = true;
      baseRing.receiveShadow = true;

      const dome = new THREE.Mesh(
        this.getOrCreateSharedGeo("hazard_mine_naval_casing", () => {
          const pts = [
            new THREE.Vector2(0.0, 0.0),
            new THREE.Vector2(0.44, 0.0),
            new THREE.Vector2(0.47, 0.12),
            new THREE.Vector2(0.44, 0.26),
            new THREE.Vector2(0.36, 0.39),
            new THREE.Vector2(0.24, 0.45),
            new THREE.Vector2(0.12, 0.47),
            new THREE.Vector2(0.0, 0.47),
          ];
          return new THREE.LatheGeometry(pts, 16);
        }),
        hullMat,
      );
      dome.name = "spark_mine_dome";
      dome.position.y = 0.1;
      dome.castShadow = true;
      dome.receiveShadow = true;

      const collarMat = this.getOrCreateSharedMat(
        "hazard_mine_collar",
        () =>
          new THREE.MeshStandardMaterial({
            color: 0x9c7b3b,
            roughness: 0.5,
            metalness: 0.64,
          }),
      );
      const ledCollar = new THREE.Mesh(
        this.getOrCreateSharedGeo(
          "hazard_mine_collar",
          () => new THREE.TorusGeometry(0.445, 0.036, 8, 16),
        ),
        collarMat,
      );
      ledCollar.rotation.x = Math.PI * 0.5;
      ledCollar.position.y = 0.29;

      // Crossed cast-iron top guard-cage arches protecting the recessed deep-ruby detonator core
      const guardGeo = this.getOrCreateSharedGeo(
        "hazard_mine_guard_arch",
        () => new THREE.TorusGeometry(0.32, 0.028, 6, 18, Math.PI),
      );
      const guardA = new THREE.Mesh(guardGeo, hullMat);
      guardA.position.y = 0.36;
      const guardB = new THREE.Mesh(guardGeo, hullMat);
      guardB.position.y = 0.36;
      guardB.rotation.y = Math.PI * 0.5;
      guardA.castShadow = true;
      guardB.castShadow = true;
      group.add(guardA, guardB);

      const beaconMat = new THREE.MeshStandardMaterial({
        color: 0x3b2824,
        emissive: 0xef2812,
        emissiveIntensity: 0.55,
        roughness: 0.38,
        metalness: 0.32,
      });
      pulseMaterials.push(beaconMat);

      const bezelRing = new THREE.Mesh(
        this.getOrCreateSharedGeo(
          "hazard_mine_lens_bezel",
          () => new THREE.TorusGeometry(0.095, 0.022, 6, 14),
        ),
        collarMat,
      );
      bezelRing.rotation.x = Math.PI * 0.5;
      bezelRing.position.y = 0.57;
      group.add(bezelRing);

      const beacon = new THREE.Mesh(
        this.getOrCreateSharedGeo(
          "hazard_mine_lens",
          () => new THREE.CylinderGeometry(0.075, 0.088, 0.036, 12),
        ),
        beaconMat,
      );
      beacon.name = "spark_mine_beacon";
      beacon.position.y = 0.56;

      const glowHalo = this.createGlowHaloSprite(0xef3b18, 0.2, 0.16);
      glowHalo.position.y = 0.59;

      const prongMat = new THREE.MeshStandardMaterial({
        color: 0x8f713a,
        emissive: 0x421406,
        emissiveIntensity: 0.12,
        roughness: 0.56,
        metalness: 0.58,
      });
      pulseMaterials.push(prongMat);

      const prongGeo = this.getOrCreateSharedGeo(
        "hazard_mine_prong",
        () => new THREE.CylinderGeometry(0.034, 0.058, 0.24, 6),
      );
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const prong = new THREE.Mesh(prongGeo, prongMat);
        prong.position.set(Math.cos(a) * 0.43, 0.34, Math.sin(a) * 0.43);
        prong.rotation.set(Math.sin(a) * 0.85, -a, -Math.cos(a) * 0.85);
        prong.castShadow = true;
        group.add(prong);
      }

      const warningRing = new THREE.Mesh(
        this.getOrCreateSharedGeo(
          "hazard_mine_ring",
          () => new THREE.TorusGeometry(0.84, 0.022, 8, 28),
        ),
        new THREE.MeshBasicMaterial({
          color: 0xc86416,
          transparent: true,
          opacity: 0.2,
          depthWrite: false,
        }),
      );
      warningRing.name = "spark_mine_ring";
      warningRing.rotation.x = Math.PI * 0.5;
      warningRing.position.y = 0.08;

      const groundPool = this.createGroundLightPool(0xc85212, 1.3, 0.12);

      group.add(baseRing, dome, ledCollar, beacon, glowHalo, warningRing, groundPool);
      return {
        type: hazard.type,
        group,
        pulseMaterials,
        warningRing,
        glowHalo,
        glowBaseScale: 0.2,
        groundPool,
        groundPoolBaseOpacity: 0.12,
        phaseOffset,
      };
    }

    // 'thorn_patch': Gnarled weathered olive-brown organic bramble vine arches + matte thorns + mossy clump (zero purple ring)
    const vineMat = this.getOrCreateSharedMat(
      "hazard_thorn_vine",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0x2e261c,
          map: this.barkPaintTexture,
          roughness: 0.92,
          metalness: 0.0,
        }),
    );
    const caneGeo = this.getOrCreateSharedGeo("hazard_thorn_cane", () => {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-0.78, 0.02, -0.08),
        new THREE.Vector3(-0.42, 0.34, 0.14),
        new THREE.Vector3(0.05, 0.44, -0.1),
        new THREE.Vector3(0.46, 0.28, 0.16),
        new THREE.Vector3(0.82, 0.02, -0.04),
      ]);
      return new THREE.TubeGeometry(curve, 14, 0.024, 7, false);
    });
    for (let i = 0; i < 4; i++) {
      const cane = new THREE.Mesh(caneGeo, vineMat);
      cane.rotation.y = (i / 4) * Math.PI + (i % 2) * 0.28;
      cane.scale.set(
        0.92 + (i % 2) * 0.18,
        0.85 + ((i + 1) % 3) * 0.16,
        0.9 + (i % 3) * 0.12,
      );
      cane.castShadow = true;
      cane.receiveShadow = true;
      group.add(cane);
    }

    const mossBaseMat = this.getOrCreateSharedMat(
      "hazard_thorn_moss",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0x4d432e,
          map: this.foliagePaintTexture,
          roughness: 0.94,
          metalness: 0.0,
          flatShading: true,
        }),
    );
    const mossClump = new THREE.Mesh(
      this.getOrCreateSharedGeo(
        "hazard_thorn_moss_clump",
        () => new THREE.IcosahedronGeometry(0.55, 1),
      ),
      mossBaseMat,
    );
    mossClump.scale.set(1.35, 0.22, 1.25);
    mossClump.position.y = 0.08;
    mossClump.receiveShadow = true;

    const thornMat = this.getOrCreateSharedMat(
      "hazard_thorn_cone",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0x4c3b2c,
          emissive: 0x1a0e06,
          emissiveIntensity: 0.1,
          roughness: 0.88,
          metalness: 0.0,
        }),
    );
    const sporeMat = new THREE.MeshStandardMaterial({
      color: 0xd97706,
      emissive: 0xea580c,
      emissiveIntensity: 0.95,
      roughness: 0.68,
      metalness: 0.0,
    });
    pulseMaterials.push(sporeMat);

    const thornGeo = this.getOrCreateSharedGeo(
      "hazard_thorn_cone",
      () => new THREE.ConeGeometry(0.085, 0.56, 6),
    );
    const budGeo = this.getOrCreateSharedGeo(
      "hazard_thorn_bud",
      () => new THREE.OctahedronGeometry(0.075, 0),
    );
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const rad = i % 2 === 0 ? 0.72 : 0.38;
      const thorn = new THREE.Mesh(thornGeo, thornMat);
      thorn.position.set(Math.cos(a) * rad, 0.26, Math.sin(a) * rad);
      thorn.rotation.set(Math.sin(a) * 0.42, -a, -Math.cos(a) * 0.42);
      thorn.castShadow = true;
      group.add(thorn);

      if (i % 2 === 0) {
        const bud = new THREE.Mesh(budGeo, sporeMat);
        bud.position.set(Math.cos(a) * (rad * 0.85), 0.36, Math.sin(a) * (rad * 0.85));
        group.add(bud);
      }
    }

    const soilDecalMat = this.getOrCreateSharedMat(
      "hazard_thorn_soil_decal",
      () =>
        new THREE.MeshBasicMaterial({
          color: 0xffffff,
          map: this.charredSoilTexture,
          transparent: true,
          opacity: 0.96,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
        }),
    );
    const soilDecal = new THREE.Mesh(
      this.getOrCreateSharedGeo(
        "hazard_thorn_soil_circle",
        () => new THREE.CircleGeometry(1.75, 28),
      ),
      soilDecalMat,
    );
    soilDecal.rotation.x = -Math.PI * 0.5;
    soilDecal.position.y = 0.03;
    group.add(soilDecal);

    const knotGeo = this.getOrCreateSharedGeo(
      "hazard_thorn_knot",
      () => new THREE.IcosahedronGeometry(0.19, 1),
    );
    const knotMat = this.getOrCreateSharedMat(
      "hazard_thorn_knot_mat",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0x263b22,
          map: this.foliagePaintTexture,
          roughness: 0.94,
          metalness: 0.0,
          flatShading: true,
        }),
    );
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + 0.25;
      const knot = new THREE.Mesh(knotGeo, knotMat);
      const rK = k % 2 === 0 ? 0.56 : 0.88;
      knot.position.set(Math.cos(a) * rK, 0.16 + (k % 2) * 0.09, Math.sin(a) * rK);
      knot.scale.set(1.3, 0.78, 1.15);
      knot.castShadow = true;
      group.add(knot);
    }

    const glowHalo = this.createGlowHaloSprite(0xd97706, 0.62, 0.14);
    glowHalo.position.y = 0.36;

    const groundPool = this.createGroundLightPool(0x9a3412, 1.15, 0.1);

    group.add(mossClump, glowHalo, groundPool);
    return {
      type: hazard.type,
      group,
      pulseMaterials,
      glowHalo,
      glowBaseScale: 0.62,
      groundPool,
      groundPoolBaseOpacity: 0.1,
      phaseOffset,
    };
  }

  private pulseGroundPool(visual: HazardVisual, pulseVal: number): void {
    if (!visual.groundPool) return;
    const s = 0.92 + pulseVal * 0.18;
    visual.groundPool.scale.set(s, s, 1);
    if (visual.groundPool.material instanceof THREE.MeshBasicMaterial) {
      const baseOp = visual.groundPoolBaseOpacity ?? 0.4;
      visual.groundPool.material.opacity = baseOp * (0.72 + pulseVal * 0.52);
    }
  }

  private animateHazardVisual(visual: HazardVisual, elapsedSec: number): void {
    const phase = elapsedSec * 3.6 + visual.phaseOffset;

    if (visual.type === "blast_barrel") {
      const pulse = 0.5 + 0.5 * Math.sin(phase * 1.4);
      const bodyMat = visual.pulseMaterials[0];
      const coreMat = visual.pulseMaterials[1];
      if (bodyMat) {
        bodyMat.emissiveIntensity = 0.3 + pulse * 0.55;
      }
      if (coreMat) {
        coreMat.emissiveIntensity = 1.0 + pulse * 1.1;
      }
      if (visual.warningRing) {
        const ringScale = 0.92 + pulse * 0.24;
        visual.warningRing.scale.set(ringScale, ringScale, 1);
      }
      if (visual.glowHalo) {
        const base = visual.glowBaseScale ?? 0.38;
        const s = base * (0.88 + pulse * 0.24);
        visual.glowHalo.scale.set(s, s, 1);
        visual.glowHalo.material.opacity = 0.24 + pulse * 0.22;
      }
      this.pulseGroundPool(visual, pulse);
      return;
    }

    if (visual.type === "spark_mine") {
      const pulse = 0.5 + 0.5 * Math.sin(phase * 2.1);
      const coreMat = visual.pulseMaterials[0];
      const prongMat = visual.pulseMaterials[1];
      if (coreMat) {
        coreMat.emissiveIntensity = 0.34 + pulse * 0.42;
      }
      if (prongMat) {
        prongMat.emissiveIntensity = 0.1 + pulse * 0.16;
      }
      if (visual.warningRing) {
        const ringScale = 0.92 + pulse * 0.18;
        visual.warningRing.scale.set(ringScale, ringScale, 1);
      }
      if (visual.glowHalo) {
        const base = visual.glowBaseScale ?? 0.42;
        const s = base * (0.88 + pulse * 0.22);
        visual.glowHalo.scale.set(s, s, 1);
        visual.glowHalo.material.opacity = 0.16 + pulse * 0.14;
      }
      this.pulseGroundPool(visual, pulse);
      return;
    }

    if (visual.type === "steam_geyser") {
      const pulse = 0.5 + 0.5 * Math.sin(phase);
      const poolMat = visual.pulseMaterials[0];
      if (poolMat) {
        poolMat.emissiveIntensity = 0.95 + Math.sin(phase) * 0.35;
      }
      if (visual.glowHalo) {
        const base = visual.glowBaseScale ?? 1.85;
        const s = base * (0.92 + pulse * 0.18);
        visual.glowHalo.scale.set(s, s, 1);
        visual.glowHalo.material.opacity = 0.34 + pulse * 0.22;
      }
      this.pulseGroundPool(visual, pulse);
      if (visual.steamPuffs) {
        const count = visual.steamPuffs.length;
        for (let i = 0; i < count; i++) {
          const puff = visual.steamPuffs[i];
          if (!puff) continue;
          const cycle = (elapsedSec * 0.75 + i / count + visual.phaseOffset * 0.1) % 1;
          const swirlAngle = cycle * Math.PI * 2 + i * 1.7;
          const spread = cycle * 0.34;
          puff.position.set(
            Math.cos(swirlAngle) * spread,
            0.42 + cycle * 2.55,
            Math.sin(swirlAngle) * spread,
          );
          const s = 0.45 + cycle * 1.15;
          puff.scale.setScalar(s);
          if (puff.material instanceof THREE.MeshBasicMaterial) {
            puff.material.opacity = Math.sin(cycle * Math.PI) * 0.58;
          }
        }
      }
      return;
    }

    const sporePulse = 0.5 + 0.5 * Math.sin(phase * 1.15);
    const sporeMat = visual.pulseMaterials[0];
    if (sporeMat) {
      sporeMat.emissiveIntensity = 0.85 + Math.sin(phase * 1.15) * 0.55;
    }
    if (visual.glowHalo) {
      const base = visual.glowBaseScale ?? 1.72;
      const s = base * (0.9 + sporePulse * 0.22);
      visual.glowHalo.scale.set(s, s, 1);
      visual.glowHalo.material.opacity = 0.34 + sporePulse * 0.28;
    }
    this.pulseGroundPool(visual, sporePulse);
  }

  private createBridgeVisual(bridge: DestructibleBridgeState): BridgeVisual {
    const group = new THREE.Group();
    group.name = `bridge_${bridge.id}`;

    const dx = bridge.end.x - bridge.start.x;
    const dz = bridge.end.z - bridge.start.z;
    const span = Math.max(1.5, Math.hypot(dx, dz));
    const yaw = Math.atan2(dx, dz);
    const dirX = dx / span;
    const dirZ = dz / span;
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);
    const halfWidth = Math.max(0.65, bridge.width * 0.5);
    // Keep bridge planks & ropes riding cleanly above lateral turf across abutments and mounds
    const sampleRawVisualDeckY = (t: number): number => {
      const clampedT = Math.max(0, Math.min(1, t));
      const baseY = sampleBridgeDeckY(bridge, clampedT);
      if (this.lastWorld) {
        const cx = bridge.start.x + dx * clampedT;
        const cz = bridge.start.z + dz * clampedT;
        let maxSurfY = Number.NEGATIVE_INFINITY;
        for (const lat of [-halfWidth * 0.85, 0, halfWidth * 0.85] as const) {
          const surfY = this.lastWorld.getSurfaceY(
            cx + rightX * lat,
            cz + rightZ * lat,
          );
          if (surfY !== null && surfY > maxSurfY) {
            maxSurfY = surfY;
          }
        }
        if (maxSurfY > baseY - 0.12 && maxSurfY < baseY + 3.2) {
          return Math.max(baseY, maxSurfY + 0.24);
        }
      }
      return baseY;
    };
    const sampleVisualDeckY = (t: number): number => {
      const rawT = sampleRawVisualDeckY(t);
      const avg =
        0.25 * sampleRawVisualDeckY(t - 0.04) +
        0.5 * rawT +
        0.25 * sampleRawVisualDeckY(t + 0.04);
      return Math.max(rawT, avg);
    };

    const midPoint = new THREE.Vector3(
      (bridge.start.x + bridge.end.x) * 0.5,
      sampleVisualDeckY(0.5),
      (bridge.start.z + bridge.end.z) * 0.5,
    );

    const rng = createSeededRng((bridge.seed ^ 0x92c41b) >>> 0);

    // 1. Twin anchor gatehouse posts at start & end (rope_bridge_post.glb with sculpted zero-Box fallback)
    const anchorSpecs: ReadonlyArray<{
      name: string;
      pos: Vec3;
      rotY: number;
      postY: number;
    }> = [
      {
        name: "bridge_post_start",
        pos: bridge.start,
        rotY: yaw,
        postY: sampleVisualDeckY(0) - 0.14,
      },
      {
        name: "bridge_post_end",
        pos: bridge.end,
        rotY: yaw + Math.PI,
        postY: sampleVisualDeckY(1) - 0.14,
      },
    ];
    for (const sp of anchorSpecs) {
      const postHolder = new THREE.Group();
      postHolder.name = sp.name;
      postHolder.position.set(sp.pos.x, sp.postY, sp.pos.z);
      postHolder.rotation.y = sp.rotY;
      const cached = getCachedPropModel("rope_bridge_post");
      if (cached) {
        postHolder.add(cached);
      } else {
        this.buildBridgePostFallback(postHolder, halfWidth);
        loadLandmarkGlbIntoGroup(
          "rope_bridge_post",
          postHolder,
          () => group.parent === this.bridgesGroup,
        );
      }
      group.add(postHolder);
    }

    // 2. Catenary suspended wooden planks aligned cleanly to sampleBridgeDeckY
    const intactDeckGroup = new THREE.Group();
    intactDeckGroup.name = "bridge_deck_planks";
    const plankMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.woodPlankTexture,
      roughness: 0.86,
      metalness: 0.0,
    });
    const plankCount = Math.max(8, Math.min(34, Math.round(span / 0.52)));
    const plankDepth = Math.min(0.46, (span / plankCount) * 0.84);
    const plankGeo = createBeveledPlankGeometry(
      halfWidth * 2.02,
      0.1,
      plankDepth,
      0.018,
    );
    const planks: BridgePlankRuntime[] = [];

    for (let i = 0; i < plankCount; i++) {
      const t = (i + 0.5) / plankCount;
      const px = bridge.start.x + dx * t;
      const py = sampleVisualDeckY(t) - 0.04;
      const pz = bridge.start.z + dz * t;
      const nextT = Math.min(1, t + 0.02);
      const prevT = Math.max(0, t - 0.02);
      const slopeDy = sampleVisualDeckY(nextT) - sampleVisualDeckY(prevT);
      const slopePitch = -Math.atan2(slopeDy, Math.max(0.05, (nextT - prevT) * span));
      const tiltX = slopePitch + (rng() - 0.5) * 0.04;
      const tiltZ = (rng() - 0.5) * 0.05;
      const rotY = yaw + (rng() - 0.5) * 0.04;

      const mesh = new THREE.Mesh(plankGeo, plankMat);
      mesh.name = `bridge_plank_${i}`;
      mesh.position.set(px, py, pz);
      mesh.rotation.set(tiltX, rotY, tiltZ);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      intactDeckGroup.add(mesh);

      planks.push({
        mesh,
        basePos: new THREE.Vector3(px, py, pz),
        baseRotY: rotY,
        baseTiltX: tiltX,
        baseTiltZ: tiltZ,
        spanT: t,
        velocity: new THREE.Vector3(),
        angularVel: new THREE.Vector3(),
      });
    }
    group.add(intactDeckGroup);

    // 3. Braided hemp suspension rope handrails, lower deck cables, and vertical hanger cords
    //    clamped directly to sculpted rope_bridge_post rings (t in 0.02..0.98) so ropes never pierce grass
    const intactRopeGroup = new THREE.Group();
    intactRopeGroup.name = "bridge_intact_ropes";
    const ropeMat = new THREE.MeshStandardMaterial({
      color: 0xc4a472,
      roughness: 0.98,
      metalness: 0.0,
    });
    const bollardMat = new THREE.MeshStandardMaterial({
      color: 0x62462d,
      map: this.barkPaintTexture,
      roughness: 0.92,
      metalness: 0.0,
    });
    const ferruleMat = new THREE.MeshStandardMaterial({
      color: 0x3b3e44,
      roughness: 0.58,
      metalness: 0.62,
    });
    const bollardGeo = new THREE.CylinderGeometry(0.14, 0.17, 1.08, 7);
    const ferruleGeo = new THREE.TorusGeometry(0.15, 0.025, 6, 12);
    const hangerCount = Math.max(3, Math.floor(plankCount / 3));
    const curveSegs = Math.max(12, Math.min(28, plankCount));
    const railHeight = 0.85;
    const subSteps = 6;
    for (const side of [-1, 1] as const) {
      const topPts: THREE.Vector3[] = [];
      const botPts: THREE.Vector3[] = [];
      for (let h = 0; h < hangerCount; h++) {
        for (let s = h === 0 ? 0 : 1; s <= subSteps; s++) {
          const u = s / subSteps;
          const t = 0.06 + ((h + u) / hangerCount) * 0.88;
          const deckY = sampleVisualDeckY(t);
          const railExtraSag = 4 * t * (1 - t) * Math.min(0.28, span * 0.018);
          const postDroop = 4 * u * (1 - u) * 0.11;
          const cx = bridge.start.x + dx * t + rightX * (side * (halfWidth * 0.72));
          const cz = bridge.start.z + dz * t + rightZ * (side * (halfWidth * 0.72));
          topPts.push(
            new THREE.Vector3(
              cx,
              Math.max(deckY + 0.34, deckY + railHeight - railExtraSag - postDroop),
              cz,
            ),
          );
          botPts.push(new THREE.Vector3(cx, deckY + 0.08, cz));
        }
      }
      const topCurve = new THREE.CatmullRomCurve3(topPts);
      const botCurve = new THREE.CatmullRomCurve3(botPts);
      const topRail = new THREE.Mesh(
        new THREE.TubeGeometry(topCurve, hangerCount * 10, 0.022, 8, false),
        ropeMat,
      );
      topRail.castShadow = true;
      const botCable = new THREE.Mesh(
        new THREE.TubeGeometry(botCurve, curveSegs, 0.018, 6, false),
        ropeMat,
      );
      intactRopeGroup.add(topRail, botCable);

      // Chamfered timber abutment bollards with iron ferrule caps anchoring both rope ends
      for (const tEnd of [0.06, 0.94] as const) {
        const endDeckY = sampleVisualDeckY(tEnd);
        const bx = bridge.start.x + dx * tEnd + rightX * (side * (halfWidth * 0.72));
        const bz = bridge.start.z + dz * tEnd + rightZ * (side * (halfWidth * 0.72));
        const bollard = new THREE.Mesh(bollardGeo, bollardMat);
        bollard.position.set(bx, endDeckY + 0.44, bz);
        bollard.castShadow = true;
        bollard.receiveShadow = true;
        const ferrule = new THREE.Mesh(ferruleGeo, ferruleMat);
        ferrule.rotation.x = Math.PI * 0.5;
        ferrule.position.set(bx, endDeckY + 0.85, bz);
        intactRopeGroup.add(bollard, ferrule);
      }

      // Vertical timber stanchion posts tying handrail down to deck cables (every ~3rd plank)
      const hangerGeo = new THREE.CylinderGeometry(0.032, 0.04, 1.0, 6);
      for (let h = 0; h <= hangerCount; h++) {
        const t = 0.06 + (h / hangerCount) * 0.88;
        const deckY = sampleVisualDeckY(t);
        const railExtraSag = 4 * t * (1 - t) * Math.min(0.28, span * 0.018);
        const topY = Math.max(deckY + 0.34, deckY + railHeight - railExtraSag);
        const botY = deckY + 0.08;
        const hLen = Math.max(0.22, topY - botY);
        const cx = bridge.start.x + dx * t + rightX * (side * (halfWidth * 0.72));
        const cz = bridge.start.z + dz * t + rightZ * (side * (halfWidth * 0.72));
        const cord = new THREE.Mesh(hangerGeo, bollardMat);
        cord.position.set(cx, botY + hLen * 0.5, cz);
        cord.scale.set(1, hLen, 1);
        cord.castShadow = true;
        intactRopeGroup.add(cord);
      }
    }
    group.add(intactRopeGroup);

    // 4. Snapped hanging rope halves pivoted at start and end posts (shown on collapse)
    const snappedRopeGroup = new THREE.Group();
    snappedRopeGroup.name = "bridge_snapped_ropes";
    snappedRopeGroup.visible = !bridge.intact;

    const snappedLen = Math.min(3.8, span * 0.36);
    const buildSnappedPivot = (
      anchorPos: Vec3,
      facingYaw: number,
      name: string,
    ): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.name = name;
      pivot.position.set(anchorPos.x, anchorPos.y + railHeight, anchorPos.z);
      pivot.rotation.y = facingYaw;
      for (const side of [-1, 1] as const) {
        const stubPts = [
          new THREE.Vector3(side * (halfWidth + 0.08), 0, 0),
          new THREE.Vector3(side * (halfWidth + 0.04), -0.18, snappedLen * 0.38),
          new THREE.Vector3(side * (halfWidth - 0.06), -0.52, snappedLen * 0.72),
          new THREE.Vector3(side * (halfWidth + 0.02), -0.96, snappedLen),
        ];
        const stubCurve = new THREE.CatmullRomCurve3(stubPts);
        const stub = new THREE.Mesh(
          new THREE.TubeGeometry(stubCurve, 8, 0.042, 6, false),
          ropeMat,
        );
        pivot.add(stub);
      }
      if (!bridge.intact) {
        pivot.rotation.x = Math.PI * 0.44;
      }
      return pivot;
    };

    const leftSnappedPivot = buildSnappedPivot(
      bridge.start,
      yaw,
      "bridge_snapped_left",
    );
    const rightSnappedPivot = buildSnappedPivot(
      bridge.end,
      yaw + Math.PI,
      "bridge_snapped_right",
    );
    snappedRopeGroup.add(leftSnappedPivot, rightSnappedPivot);
    group.add(snappedRopeGroup);

    const debrisGroup = new THREE.Group();
    debrisGroup.name = "bridge_collapse_debris";
    debrisGroup.visible = false;
    group.add(debrisGroup);

    if (!bridge.intact) {
      intactDeckGroup.visible = false;
      intactRopeGroup.visible = false;
    }

    // Keep unused unit direction lint-clean by storing normalized tangent on userData
    group.userData.bridgeDir = { x: dirX, z: dirZ };

    return {
      id: bridge.id,
      group,
      intactDeckGroup,
      intactRopeGroup,
      snappedRopeGroup,
      leftSnappedPivot,
      rightSnappedPivot,
      debrisGroup,
      planks,
      debris: [],
      plankMaterial: plankMat,
      span,
      yaw,
      midPoint,
      intact: bridge.intact,
      collapsing: false,
      collapseAge: 0,
      lastHpRatio: bridge.maxHp > 0 ? clamp01(bridge.hp / bridge.maxHp) : 1,
      seed: bridge.seed,
    };
  }

  private triggerBridgeCollapse(visual: BridgeVisual): void {
    visual.collapsing = true;
    visual.collapseAge = 0;
    visual.intactRopeGroup.visible = false;
    visual.snappedRopeGroup.visible = true;
    visual.leftSnappedPivot.rotation.x = 0;
    visual.rightSnappedPivot.rotation.x = 0;
    visual.debrisGroup.visible = true;

    const rng = createSeededRng((visual.seed ^ 0x5c31e9) >>> 0);
    const perpX = Math.cos(visual.yaw);
    const perpZ = -Math.sin(visual.yaw);

    // Launch each plank outward/downward into the chasm with chaotic tumble
    for (const plank of visual.planks) {
      plank.mesh.visible = true;
      const centerWeight = 1 - Math.abs(plank.spanT - 0.5) * 1.6;
      const sideKick = (rng() - 0.5) * 4.2;
      plank.velocity.set(
        perpX * sideKick + (rng() - 0.5) * 1.8,
        1.2 + Math.max(0, centerWeight) * 2.6 + rng() * 1.4,
        perpZ * sideKick + (rng() - 0.5) * 1.8,
      );
      plank.angularVel.set(
        (rng() - 0.5) * 9.5,
        (rng() - 0.5) * 5.2,
        (rng() - 0.5) * 9.5,
      );
    }

    // Spawn splinter wood chips + billowing chasm dust puffs along the snapped bridge span
    disposeObjectTree(visual.debrisGroup);
    visual.debrisGroup.clear();
    visual.debris.length = 0;

    const splinterGeo = createBeveledPlankGeometry(0.32, 0.05, 0.09, 0.01);
    const splinterMat = new THREE.MeshStandardMaterial({
      color: 0xa67449,
      roughness: 0.9,
      metalness: 0.02,
    });
    const dustGeo = new THREE.SphereGeometry(0.42, 8, 6);

    for (let i = 0; i < 14; i++) {
      const pIdx = Math.floor((i / 14) * visual.planks.length);
      const anchor = visual.planks[pIdx]?.basePos ?? visual.midPoint;
      const chip = new THREE.Mesh(splinterGeo, splinterMat);
      chip.name = "bridge_splinter";
      chip.position.set(
        anchor.x + (rng() - 0.5) * 0.8,
        anchor.y + 0.1 + rng() * 0.4,
        anchor.z + (rng() - 0.5) * 0.8,
      );
      chip.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
      visual.debrisGroup.add(chip);
      visual.debris.push({
        mesh: chip,
        velocity: new THREE.Vector3(
          (rng() - 0.5) * 6.5,
          2.6 + rng() * 4.2,
          (rng() - 0.5) * 6.5,
        ),
        angularVel: new THREE.Vector3(
          (rng() - 0.5) * 14,
          (rng() - 0.5) * 14,
          (rng() - 0.5) * 14,
        ),
        age: 0,
        maxAge: 1.15 + rng() * 0.65,
      });
    }

    for (let i = 0; i < 6; i++) {
      const pIdx = Math.floor(((i + 0.5) / 6) * visual.planks.length);
      const anchor = visual.planks[pIdx]?.basePos ?? visual.midPoint;
      const dustMat = new THREE.MeshBasicMaterial({
        color: 0xd8cbb6,
        transparent: true,
        opacity: 0.52,
        depthWrite: false,
      });
      const puff = new THREE.Mesh(dustGeo, dustMat);
      puff.name = "bridge_dust_puff";
      puff.position.set(
        anchor.x + (rng() - 0.5) * 0.6,
        anchor.y + 0.25,
        anchor.z + (rng() - 0.5) * 0.6,
      );
      visual.debrisGroup.add(puff);
      visual.debris.push({
        mesh: puff,
        velocity: new THREE.Vector3(
          (rng() - 0.5) * 1.4,
          1.1 + rng() * 1.0,
          (rng() - 0.5) * 1.4,
        ),
        angularVel: new THREE.Vector3(),
        age: 0,
        maxAge: 0.95 + rng() * 0.45,
      });
    }
  }

  private buildBridgePostFallback(
    holder: THREE.Group,
    halfWidth: number,
  ): void {
    const stoneMat = this.getOrCreateSharedMat(
      "bridge_post_stone",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0xc2b29a,
          map: this.rockPaintTexture,
          roughness: 0.9,
          metalness: 0.0,
          flatShading: true,
        }),
    );
    const oakMat = this.getOrCreateSharedMat(
      "bridge_post_oak",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0xa4744e,
          map: this.barkPaintTexture,
          roughness: 0.86,
          metalness: 0.0,
        }),
    );
    const brassMat = this.getOrCreateSharedMat(
      "bridge_post_brass",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0xd9a74a,
          roughness: 0.36,
          metalness: 0.9,
        }),
    );
    const glowMat = this.getOrCreateSharedMat(
      "bridge_post_glow",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0xede09e,
          emissive: 0xffa62b,
          emissiveIntensity: 1.35,
          roughness: 0.28,
          metalness: 0.0,
        }),
    );

    const postOffset = Math.max(0.65, halfWidth + 0.08);
    const plinthGeo = this.getOrCreateSharedGeo(
      "bridge_post_plinth",
      () => new THREE.CylinderGeometry(0.28, 0.36, 0.42, 8),
    );
    const pilingGeo = this.getOrCreateSharedGeo(
      "bridge_post_piling",
      () => new THREE.CylinderGeometry(0.15, 0.19, 2.2, 8),
    );
    const collarGeo = this.getOrCreateSharedGeo(
      "bridge_post_collar",
      () => new THREE.TorusGeometry(0.18, 0.035, 6, 12),
    );

    for (const side of [-1, 1] as const) {
      const px = side * postOffset;
      const plinth = new THREE.Mesh(plinthGeo, stoneMat);
      plinth.position.set(px, 0.21, 0);
      plinth.castShadow = true;
      plinth.receiveShadow = true;

      const piling = new THREE.Mesh(pilingGeo, oakMat);
      piling.position.set(px, 1.38, 0);
      piling.castShadow = true;
      piling.receiveShadow = true;

      const collar = new THREE.Mesh(collarGeo, brassMat);
      collar.rotation.x = Math.PI * 0.5;
      collar.position.set(px, 2.25, 0);

      holder.add(plinth, piling, collar);
    }

    const crossbeam = new THREE.Mesh(
      createBeveledPlankGeometry(postOffset * 2 + 0.55, 0.2, 0.22, 0.03),
      oakMat,
    );
    crossbeam.position.set(0, 2.18, 0);
    crossbeam.castShadow = true;

    const lantern = new THREE.Mesh(new THREE.OctahedronGeometry(0.14, 0), glowMat);
    lantern.position.set(postOffset + 0.36, 1.88, 0);

    holder.add(crossbeam, lantern);
  }

  private createWatchtowerVisual(anchor: WatchtowerAnchor): WatchtowerVisual {
    const group = new THREE.Group();
    group.name = `fortress_watchtower_${anchor.id}`;
    group.position.set(anchor.position.x, anchor.position.y - 0.18, anchor.position.z);
    group.rotation.y = Number.isFinite(anchor.yaw) ? anchor.yaw : 0;

    const bodyGroup = new THREE.Group();
    bodyGroup.name = "watchtower_body";
    group.add(bodyGroup);

    const visual: WatchtowerVisual = {
      id: anchor.id,
      guild: anchor.guild,
      group,
      bodyGroup,
      pennants: [],
      alive: true,
    };

    const cached = getCachedPropModel("fortress_watchtower");
    if (cached) {
      bodyGroup.add(cached);
    } else {
      this.buildFortressWatchtowerFallback(bodyGroup);
      loadLandmarkGlbIntoGroup(
        "fortress_watchtower",
        bodyGroup,
        () => visual.alive && group.parent === this.watchtowersGroup,
      );
    }

    // Permanent stone foundation skirt beneath watchtowers so corners never overhang steep slopes
    const wtSkirtMat = this.getOrCreateSharedMat(
      "watchtower_foundation_skirt",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0x9b9284,
          map: this.rockPaintTexture,
          roughness: 0.92,
          metalness: 0.0,
        }),
    );
    const wtSkirt = new THREE.Mesh(
      this.getOrCreateSharedGeo(
        "watchtower_foundation_skirt",
        () => new THREE.CylinderGeometry(1.38, 1.62, 2.8, 8),
      ),
      wtSkirtMat,
    );
    wtSkirt.name = "watchtower_foundation_skirt";
    wtSkirt.position.y = -1.32;
    wtSkirt.castShadow = true;
    wtSkirt.receiveShadow = true;
    group.add(wtSkirt);

    // Sibling fluttering guild-colored cloth pennants (preserved even after GLB swaps in!)
    const pennantGroup = new THREE.Group();
    pennantGroup.name = "watchtower_guild_pennants";
    const pennantHex = GUILD_PENNANT_COLORS[anchor.guild] ?? 0xf59e0b;
    const pennantTex = this.getOrCreateHeraldicPennantTexture(anchor.guild, pennantHex);
    const pennantMat = new THREE.MeshStandardMaterial({
      color: pennantHex,
      map: pennantTex,
      emissive: pennantHex,
      emissiveIntensity: 0.04,
      roughness: 0.9,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    const poleMat = this.getOrCreateSharedMat(
      "watchtower_pole",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0x7c5438,
          roughness: 0.86,
          metalness: 0.0,
        }),
    );
    const finialMat = this.getOrCreateSharedMat(
      "watchtower_finial",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0xd9a74a,
          roughness: 0.32,
          metalness: 0.92,
        }),
    );

    const clothGeo = this.getOrCreateSharedGeo(
      "watchtower_cloth",
      () => createSwallowtailClothGeometry(0.95, 0.42, 6),
    );
    const poleGeo = this.getOrCreateSharedGeo(
      "watchtower_pole",
      () => new THREE.CylinderGeometry(0.032, 0.044, 1.12, 7),
    );
    const finialGeo = this.getOrCreateSharedGeo(
      "watchtower_finial",
      () => new THREE.SphereGeometry(0.065, 8, 6),
    );

    const pennantOffsets: ReadonlyArray<{ x: number; z: number; rotY: number; phase: number }> = [
      { x: -0.84, z: 0.84, rotY: 0.22, phase: anchor.position.x * 0.41 },
      { x: 0.84, z: -0.84, rotY: -0.35, phase: anchor.position.z * 0.53 + 1.9 },
    ];
    for (let i = 0; i < pennantOffsets.length; i++) {
      const po = pennantOffsets[i];
      if (!po) continue;
      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.set(po.x, 3.75, po.z);
      const finial = new THREE.Mesh(finialGeo, finialMat);
      finial.position.set(po.x, 4.34, po.z);
      const cloth = new THREE.Mesh(clothGeo, pennantMat);
      cloth.name = `guild_pennant_${anchor.guild}_${i}`;
      cloth.position.set(po.x, 4.04, po.z);
      cloth.rotation.y = po.rotY;
      cloth.castShadow = true;
      const grommetGeo = this.getOrCreateSharedGeo(
        "watchtower_grommet",
        () => new THREE.TorusGeometry(0.048, 0.012, 6, 10),
      );
      const grommetTop = new THREE.Mesh(grommetGeo, finialMat);
      grommetTop.rotation.x = Math.PI * 0.5;
      grommetTop.position.set(po.x, 4.18, po.z);
      const grommetBot = new THREE.Mesh(grommetGeo, finialMat);
      grommetBot.rotation.x = Math.PI * 0.5;
      grommetBot.position.set(po.x, 3.9, po.z);
      pennantGroup.add(pole, finial, grommetTop, grommetBot, cloth);
      visual.pennants.push({
        mesh: cloth,
        baseRotY: po.rotY,
        phase: po.phase,
      });
    }
    group.add(pennantGroup);

    return visual;
  }

  private buildFortressWatchtowerFallback(bodyGroup: THREE.Group): void {
    const stoneMat = this.getOrCreateSharedMat(
      "fortress_wt_stone",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0xd0be9f,
          map: this.rockPaintTexture,
          roughness: 0.88,
          metalness: 0.0,
          flatShading: true,
        }),
    );
    const timberMat = this.getOrCreateSharedMat(
      "fortress_wt_timber",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0xa67852,
          map: this.barkPaintTexture,
          roughness: 0.84,
          metalness: 0.0,
          flatShading: true,
        }),
    );
    const roofMat = this.getOrCreateSharedMat(
      "fortress_wt_roof",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0x6f675f,
          map: this.rockPaintTexture,
          roughness: 0.9,
          metalness: 0.0,
          flatShading: false,
        }),
    );

    // Tier 1: tapered octagonal sandstone foundation
    const base = new THREE.Mesh(
      this.getOrCreateSharedGeo(
        "fortress_wt_base",
        () => new THREE.CylinderGeometry(1.18, 1.38, 1.65, 8),
      ),
      stoneMat,
    );
    base.position.y = 0.825;
    base.castShadow = true;
    base.receiveShadow = true;

    // Tier 2: timber-framed shaft with 4 corner pilings
    const shaft = new THREE.Mesh(
      this.getOrCreateSharedGeo(
        "fortress_wt_shaft",
        () => new THREE.CylinderGeometry(0.95, 1.08, 2.05, 8),
      ),
      timberMat,
    );
    shaft.position.y = 2.65;
    shaft.castShadow = true;
    shaft.receiveShadow = true;

    const strutGeo = this.getOrCreateSharedGeo(
      "fortress_wt_strut",
      () => new THREE.CylinderGeometry(0.11, 0.13, 2.15, 7),
    );
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
      const strut = new THREE.Mesh(strutGeo, timberMat);
      strut.position.set(Math.cos(a) * 1.02, 2.65, Math.sin(a) * 1.02);
      strut.castShadow = true;
      bodyGroup.add(strut);
    }

    // Tier 3: overhanging deck + crenellated parapet ring + watch canopy
    const deck = new THREE.Mesh(
      this.getOrCreateSharedGeo(
        "fortress_wt_deck",
        () => new THREE.CylinderGeometry(1.42, 1.18, 0.36, 8),
      ),
      timberMat,
    );
    deck.position.y = 3.82;
    deck.castShadow = true;
    deck.receiveShadow = true;

    const parapet = new THREE.Mesh(
      this.getOrCreateSharedGeo(
        "fortress_wt_parapet",
        () => new THREE.TorusGeometry(1.24, 0.18, 6, 8),
      ),
      stoneMat,
    );
    parapet.rotation.x = Math.PI * 0.5;
    parapet.position.y = 4.18;
    parapet.castShadow = true;

    const canopy = new THREE.Mesh(
      this.getOrCreateSharedGeo(
        "fortress_wt_canopy",
        () => new THREE.ConeGeometry(1.25, 0.95, 8),
      ),
      roofMat,
    );
    canopy.position.y = 5.05;
    canopy.castShadow = true;

    bodyGroup.add(base, shaft, deck, parapet, canopy);
  }
}
