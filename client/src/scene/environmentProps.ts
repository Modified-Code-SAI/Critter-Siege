import * as THREE from "three";
import {
  clamp01,
  createSeededRng,
  sampleBridgeDeckY,
  type DestructibleBridgeState,
  type GuildId,
  type HazardState,
  type SdfWorld,
  type StaircaseRun,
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

/**
 * Verify 8-point perimeter terrain support (cardinals + diagonals) so wide stone arches
 * and hero centerpieces never hover over sheer cliff rims or narrow ridges.
 */
export function hasStrictLandmarkFooting(
  world: SdfWorld,
  pos: Vec3,
  radius: number,
  maxDeltaY = 0.55,
  minNormalY = 0.62,
): LandmarkFootingResult {
  if (!isFiniteVec3(pos) || !Number.isFinite(radius) || radius <= 0) {
    return { supported: false, minY: pos.y };
  }
  const d = radius * Math.SQRT1_2;
  const offsets: ReadonlyArray<readonly [number, number]> = [
    [radius, 0],
    [-radius, 0],
    [0, radius],
    [0, -radius],
    [d, d],
    [-d, d],
    [d, -d],
    [-d, -d],
  ];
  let minY = pos.y;
  for (const [ox, oz] of offsets) {
    const px = pos.x + ox;
    const pz = pos.z + oz;
    const sy = world.getSurfaceY(px, pz);
    if (sy === null || !Number.isFinite(sy)) {
      return { supported: false, minY };
    }
    if (Math.abs(sy - pos.y) > maxDeltaY) {
      return { supported: false, minY };
    }
    const n = world.sampleNormal(px, sy, pz);
    if (!Number.isFinite(n.y) || n.y < minNormalY) {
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
  steamPuffs?: Array<THREE.Mesh | THREE.Sprite>;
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

    const waveA = Math.sin(nx * 3.7 + ny * 2.9 - nz * 4.1) * 0.14;
    const waveB = Math.cos(nz * 5.3 - nx * 4.4 + ny * 3.1) * 0.075;
    const ridge = Math.sin((nx - nz) * 6.1 + ny * 2.2) * 0.045;
    const strataLedge = Math.sin(ny * 10.5 + nx * 2.2) * 0.036;
    const microChisel = Math.cos((nx + ny) * 8.4 - nz * 7.2) * 0.018;
    const flatBase = ny < -0.22 ? 1.0 + (ny + 0.22) * 0.24 : 1.0;
    const crownFlatten = ny > 0.62 ? 1.0 - (ny - 0.62) * 0.22 : 1.0;
    const scale = Math.max(
      0.68,
      (1.0 + waveA + waveB + ridge + strataLedge + microChisel) * flatBase * crownFlatten,
    );

    pos.setXYZ(i, vx * scale, vy * scale, vz * scale);
  }

  pos.needsUpdate = true;
  geometry.computeVertexNormals();

  // Polyhedra like DodecahedronGeometry are non-indexed (unique vertices per triangle),
  // which forces flat per-triangle normals. Weld coincident vertices via spatial hash
  // to produce buttery-smooth hand-sculpted granite shading while preserving geometry.type!
  const normAttr = geometry.getAttribute("normal");
  if (!geometry.index && normAttr instanceof THREE.BufferAttribute && normAttr.count === pos.count) {
    const accum = new Map<string, [number, number, number]>();
    const keys = new Array<string>(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const kx = Math.round(pos.getX(i) * 500);
      const ky = Math.round(pos.getY(i) * 500);
      const kz = Math.round(pos.getZ(i) * 500);
      const key = `${kx},${ky},${kz}`;
      keys[i] = key;
      const entry = accum.get(key);
      const nx = normAttr.getX(i);
      const ny = normAttr.getY(i);
      const nz = normAttr.getZ(i);
      if (entry) {
        entry[0] += nx;
        entry[1] += ny;
        entry[2] += nz;
      } else {
        accum.set(key, [nx, ny, nz]);
      }
    }
    for (let i = 0; i < pos.count; i++) {
      const key = keys[i];
      if (!key) continue;
      const entry = accum.get(key);
      if (!entry) continue;
      const len = Math.hypot(entry[0], entry[1], entry[2]);
      if (len > 1e-6) {
        normAttr.setXYZ(i, entry[0] / len, entry[1] / len, entry[2] / len);
      }
    }
    normAttr.needsUpdate = true;
  }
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
  readonly fireflies?: readonly THREE.Mesh[];
  readonly phase: number;
}

/** Build a smooth swept-wing soaring gull silhouette (zero harsh origami triangles, zero BoxGeometry). */
function createSoaringBirdGeometry(): THREE.BufferGeometry {
  const positions = new Float32Array([
    // Slender tapered fuselage (nose to waist)
    0, 0.03, 0.36, -0.055, 0.005, -0.02, 0.055, 0.005, -0.02,
    // Aft fuselage taper
    -0.055, 0.005, -0.02, 0, 0.02, -0.24, 0.055, 0.005, -0.02,
    // Subtle forked tail fan
    0, 0.02, -0.18, -0.12, 0.03, -0.36, 0, 0.015, -0.28,
    0, 0.02, -0.18, 0, 0.015, -0.28, 0.12, 0.03, -0.36,
    // Left arched inner wing
    0, 0.03, 0.16, -0.44, 0.13, 0.06, -0.04, 0.01, -0.14,
    -0.44, 0.13, 0.06, -0.36, 0.11, -0.14, -0.04, 0.01, -0.14,
    // Left swept mid & outer primary wingtip
    -0.44, 0.13, 0.06, -0.78, 0.11, -0.08, -0.36, 0.11, -0.14,
    -0.78, 0.11, -0.08, -1.04, 0.04, -0.30, -0.64, 0.08, -0.18,
    // Right arched inner wing
    0, 0.03, 0.16, 0.04, 0.01, -0.14, 0.44, 0.13, 0.06,
    0.44, 0.13, 0.06, 0.04, 0.01, -0.14, 0.36, 0.11, -0.14,
    // Right swept mid & outer primary wingtip
    0.44, 0.13, 0.06, 0.36, 0.11, -0.14, 0.78, 0.11, -0.08,
    0.78, 0.11, -0.08, 0.64, 0.08, -0.18, 1.04, 0.04, -0.30,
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

/**
 * Merge copies of a base BufferGeometry transformed by `matrices` into a single
 * static BufferGeometry (1 draw call, preserves normals/UVs, avoids polluting
 * InstancedMesh filters that target sculpted grass tufts).
 */
function bakeMatricesIntoSingleGeometry(
  baseGeo: THREE.BufferGeometry,
  matrices: readonly THREE.Matrix4[],
): THREE.BufferGeometry {
  const srcPos = baseGeo.getAttribute("position");
  const srcNorm = baseGeo.getAttribute("normal");
  const srcUv = baseGeo.getAttribute("uv");
  const srcIndex = baseGeo.getIndex();
  const vertCount = srcPos.count;
  const idxCount = srcIndex ? srcIndex.count : vertCount;
  const totalVerts = vertCount * matrices.length;
  const totalIndices = idxCount * matrices.length;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const indices = totalVerts > 65535
    ? new Uint32Array(totalIndices)
    : new Uint16Array(totalIndices);

  const tmpPos = new THREE.Vector3();
  const tmpNorm = new THREE.Vector3();
  const normalMat = new THREE.Matrix3();

  for (let m = 0; m < matrices.length; m++) {
    const mat = matrices[m];
    if (!mat) continue;
    normalMat.getNormalMatrix(mat);
    const vBase = m * vertCount;
    const iBase = m * idxCount;
    for (let v = 0; v < vertCount; v++) {
      tmpPos.fromBufferAttribute(srcPos, v).applyMatrix4(mat);
      positions[(vBase + v) * 3] = tmpPos.x;
      positions[(vBase + v) * 3 + 1] = tmpPos.y;
      positions[(vBase + v) * 3 + 2] = tmpPos.z;
      if (srcNorm) {
        tmpNorm.fromBufferAttribute(srcNorm, v).applyMatrix3(normalMat).normalize();
        normals[(vBase + v) * 3] = tmpNorm.x;
        normals[(vBase + v) * 3 + 1] = tmpNorm.y;
        normals[(vBase + v) * 3 + 2] = tmpNorm.z;
      }
      if (srcUv) {
        uvs[(vBase + v) * 2] = srcUv.getX(v);
        uvs[(vBase + v) * 2 + 1] = srcUv.getY(v);
      }
    }
    if (srcIndex) {
      for (let i = 0; i < idxCount; i++) {
        indices[iBase + i] = srcIndex.getX(i) + vBase;
      }
    } else {
      for (let i = 0; i < idxCount; i++) {
        indices[iBase + i] = vBase + i;
      }
    }
  }

  baseGeo.dispose();
  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  if (srcNorm) merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  else merged.computeVertexNormals();
  if (srcUv) merged.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  merged.computeBoundingSphere();
  return merged;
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
  readonly pennants: THREE.Mesh[];
  readonly plankMaterial: THREE.MeshStandardMaterial;
  readonly span: number;
  readonly yaw: number;
  readonly midPoint: THREE.Vector3;
  intact: boolean;
  collapsing: boolean;
  collapseAge: number;
  lastHpRatio: number;
  readonly seed: number;
  readonly start: Vec3;
  readonly end: Vec3;
  readonly width: number;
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
  beaconPivot?: THREE.Group;
  beaconMat?: THREE.ShaderMaterial;
  beaconPhase?: number;
  weathervaneArrow?: THREE.Group;
  weathervanePhase?: number;
  bellPivot?: THREE.Group;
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
  private readonly archRunes: Array<{
    crystal: THREE.Mesh;
    mat: THREE.MeshStandardMaterial;
    halo: THREE.Sprite;
    pool: THREE.Mesh;
    baseY: number;
    phase: number;
  }> = [];
  private lanternMoodMultiplier = 1.0;
  private readonly windmillRotors: Array<{ group: THREE.Object3D; phase: number }> = [];
  private readonly windmillHearths: Array<{
    halo: THREE.Sprite;
    pool: THREE.Mesh;
    phase: number;
  }> = [];
  private readonly obeliskCrowns: Array<{
    crystal: THREE.Mesh;
    mat: THREE.MeshStandardMaterial;
    outerRing: THREE.Mesh;
    innerRing: THREE.Mesh;
    halo: THREE.Sprite;
    baseY: number;
    phase: number;
  }> = [];
  private readonly waterfallUniforms: Array<{ value: number }> = [];
  private readonly waterfallMists: Array<{
    sprite: THREE.Sprite;
    baseX: number;
    baseY: number;
    baseZ: number;
    nx: number;
    nz: number;
    baseW: number;
    baseH: number;
    phase: number;
  }> = [];
  private readonly fireUniforms: Array<{ value: number }> = [];
  private readonly updraftUniforms: Array<{ value: number }> = [];
  private readonly updraftVortices: Array<{ group: THREE.Group; phase: number; baseY: number }> = [];
  private readonly brazierFlames: Array<{ mesh: THREE.Object3D; halo: THREE.Sprite; pool: THREE.Mesh; phase: number }> = [];
  private readonly windmillSmokeWisps: Array<{
    sprite: THREE.Sprite;
    baseX: number;
    baseY: number;
    baseZ: number;
    cosInvYaw: number;
    sinInvYaw: number;
    phase: number;
  }> = [];
  private readonly citadelEmberSparks: Array<{
    mesh: THREE.Mesh;
    baseY: number;
    phase: number;
  }> = [];
  private heroCenterpiecePos: Vec3 | null = null;
  private heroCenterpieceYaw = 0;
  private firstWaterfallAnchor: { top: Vec3; normal: Vec3 } | null = null;
  private staircaseStepPositions: Vec3[] = [];
  private placedStairRuns: StaircaseRun[] = [];
  private landmarkExclusionPoints: Vec3[] = [];
  private activeTheme: ThemeId = "emerald_spire";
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

  /** Return the world-space footing coordinates of the active biome hero centerpiece, if placed. */
  public getHeroCenterpiecePos(): Vec3 | null {
    return this.heroCenterpiecePos ? { ...this.heroCenterpiecePos } : null;
  }

  /** Return the placed Y-axis facing yaw (radians) of the active biome hero centerpiece. */
  public getHeroCenterpieceYaw(): number {
    return this.heroCenterpieceYaw;
  }

  /** Dynamically scale lantern crystals, glow halos, and brazier ground pools to match Time-of-Day & Mood. */
  public setLanternGlowIntensity(multiplier: number): void {
    if (Number.isFinite(multiplier)) {
      this.lanternMoodMultiplier = Math.max(0.35, Math.min(2.4, multiplier));
    }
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

    const moodMult = this.lanternMoodMultiplier;

    // Subtle organic hearth flicker on lantern crystals, glow halos, and ground light pools
    for (const lantern of this.lanternFlickers) {
      if (!lantern.halo.parent || !lantern.halo.parent.visible) {
        continue;
      }
      const flk =
        0.88 +
        0.08 * Math.sin(t * 5.8 + lantern.phase) +
        0.04 * Math.sin(t * 13.4 + lantern.phase * 2.1);
      lantern.crystalMat.emissiveIntensity =
        1.55 * flk * Math.min(1.65, 0.72 + moodMult * 0.45);
      const haloScale =
        1.82 *
        (0.94 + (flk - 0.88) * 0.85) *
        Math.min(1.45, 0.78 + moodMult * 0.34);
      lantern.halo.scale.set(haloScale, haloScale, 1);
      if (lantern.groundPool.material instanceof THREE.MeshBasicMaterial) {
        lantern.groundPool.material.opacity = Math.min(0.82, 0.44 * flk * moodMult);
      }
      if (lantern.fireflies) {
        const showFlies = moodMult >= 0.72;
        for (let fi = 0; fi < lantern.fireflies.length; fi++) {
          const fly = lantern.fireflies[fi];
          if (!fly) continue;
          fly.visible = showFlies;
          if (!showFlies) continue;
          const ang = t * (1.8 + fi * 0.75) + lantern.phase + fi * 3.1;
          const r = 0.28 + 0.14 * Math.sin(t * 2.4 + fi * 2.0 + lantern.phase);
          fly.position.set(
            0.5 + Math.cos(ang) * r,
            1.92 + Math.sin(t * 3.1 + fi * 1.9 + lantern.phase) * 0.18,
            Math.sin(ang) * r,
          );
          const pulse = 0.75 + 0.45 * Math.sin(t * 7.2 + fi * 2.5 + lantern.phase);
          fly.scale.setScalar(pulse);
        }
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
      // Align rooftop forged-brass weathervane cleanly into TRUE world wind direction
      if (wt.weathervaneArrow && wt.alive) {
        const localWindYaw = windYaw - wt.group.rotation.y;
        const gustOsc =
          Math.sin(t * (2.6 + Math.min(3.5, windSpeed * 0.45)) + (wt.weathervanePhase ?? 0)) *
          Math.min(0.18, 0.04 + windSpeed * 0.025);
        wt.weathervaneArrow.rotation.y = localWindYaw + gustOsc;
      }
      if (wt.bellPivot && wt.alive) {
        const bellSway =
          Math.sin(t * (2.9 + Math.min(2.4, windSpeed * 0.4)) + (wt.weathervanePhase ?? 0) * 1.4) *
          Math.min(0.24, 0.04 + windSpeed * 0.042);
        wt.bellPivot.rotation.z = bellSway;
      }
      // Sweep soft golden Watchtower Lighthouse Beacon Beam during Dusk, Stormfront, Golden Hour & Aurora moods
      if (wt.beaconPivot && wt.beaconMat) {
        const showBeacon = wt.alive && moodMult > 1.04;
        wt.beaconPivot.visible = showBeacon;
        if (showBeacon) {
          wt.beaconPivot.rotation.y = t * 0.42 + (wt.beaconPhase ?? 0);
          const opU = wt.beaconMat.uniforms.uOpacity;
          if (opU) {
            opU.value = Math.min(0.32, (moodMult - 1.02) * 0.28);
          }
        }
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

    // Spin emerald_spire Siege Windmill sails proportional to live coastal wind
    const sailSpeed = 0.55 + Math.min(2.4, windSpeed * 0.42);
    for (const rotor of this.windmillRotors) {
      rotor.group.rotation.z = t * sailSpeed + rotor.phase;
    }

    // Pulse warm Siege Windmill hanging balcony lantern glow & doorway pool with mood
    for (const hearth of this.windmillHearths) {
      const flk =
        0.88 +
        0.08 * Math.sin(t * 5.2 + hearth.phase) +
        0.04 * Math.sin(t * 11.7 + hearth.phase * 1.9);
      const hScale = 1.24 * (0.94 + (flk - 0.88) * 0.85) * Math.min(1.42, 0.78 + moodMult * 0.34);
      hearth.halo.scale.set(hScale, hScale, 1);
      if (hearth.halo.material instanceof THREE.SpriteMaterial) {
        hearth.halo.material.opacity = Math.min(0.46, 0.22 * flk * Math.min(1.5, 0.65 + moodMult * 0.45));
      }
      if (hearth.pool.material instanceof THREE.MeshBasicMaterial) {
        hearth.pool.material.opacity = Math.min(0.48, 0.2 * flk * moodMult);
      }
    }

    // Levitate & counter-rotate sanctuary_obelisk Arcane Gyro-Rings & Crown Crystals
    for (const ob of this.obeliskCrowns) {
      const bob = Math.sin(t * 1.9 + ob.phase) * 0.22;
      const pulse = 0.8 + 0.2 * Math.sin(t * 3.4 + ob.phase * 1.4);
      ob.crystal.position.y = ob.baseY + bob;
      ob.crystal.rotation.y = t * 0.72 + ob.phase;
      ob.outerRing.position.y = ob.baseY + bob;
      ob.outerRing.rotation.set(
        0.58 + Math.sin(t * 0.65 + ob.phase) * 0.25,
        t * 0.85 + ob.phase,
        0.32,
      );
      ob.innerRing.position.y = ob.baseY + bob;
      ob.innerRing.rotation.set(
        -0.74,
        -t * 1.22 + ob.phase * 1.3,
        0.48 + Math.cos(t * 0.8 + ob.phase) * 0.25,
      );
      ob.mat.emissiveIntensity =
        1.15 * pulse * Math.min(1.85, 0.72 + moodMult * 0.56);
      ob.halo.position.y = ob.baseY + bob;
      const hScale = 1.65 * (0.94 + 0.1 * pulse) * Math.min(1.38, 0.8 + moodMult * 0.34);
      ob.halo.scale.set(hScale, hScale, 1);
    }

    // Advance animated plunging island waterfall cascades, billowing spray plumes, brazier fire & updraft wind ribbons
    for (const wfTime of this.waterfallUniforms) {
      wfTime.value = t;
    }
    for (const wm of this.waterfallMists) {
      const cyc = (t * 0.42 + wm.phase) % 1;
      const puffGrow = 0.72 + cyc * 0.68;
      wm.sprite.position.set(
        wm.baseX + wm.nx * cyc * 0.9 + Math.sin(t * 1.4 + wm.phase * 6.0) * 0.35,
        wm.baseY + cyc * 1.75,
        wm.baseZ + wm.nz * cyc * 0.9 + Math.cos(t * 1.2 + wm.phase * 6.0) * 0.35,
      );
      wm.sprite.scale.set(wm.baseW * puffGrow, wm.baseH * puffGrow, 1);
      if (wm.sprite.material instanceof THREE.SpriteMaterial) {
        wm.sprite.material.opacity = Math.sin(cyc * Math.PI) * 0.36;
      }
    }
    for (const ft of this.fireUniforms) {
      ft.value = t;
    }
    for (const ut of this.updraftUniforms) {
      ut.value = t;
    }

    // Spiral Twin Pillars updraft wind-vortex columns smoothly upward
    for (const uv of this.updraftVortices) {
      uv.group.rotation.y = t * 1.15 + uv.phase;
      uv.group.position.y = uv.baseY + Math.sin(t * 1.8 + uv.phase) * 0.2;
    }

    // Drift cozy Siege Windmill chimney wood-smoke wisps gently downwind (world-wind rotated into landmark local frame)
    for (const sw of this.windmillSmokeWisps) {
      const cyc = (t * 0.24 + sw.phase) % 1;
      const driftScale = Math.min(2.6, 0.55 + windSpeed * 0.36);
      const worldDirX = windSpeed > 0.1 ? wx / windSpeed : 0.8;
      const worldDirZ = windSpeed > 0.1 ? wz / windSpeed : 0.4;
      const localDirX = worldDirX * sw.cosInvYaw - worldDirZ * sw.sinInvYaw;
      const localDirZ = worldDirX * sw.sinInvYaw + worldDirZ * sw.cosInvYaw;
      sw.sprite.position.set(
        sw.baseX + localDirX * cyc * driftScale + Math.sin(t * 1.1 + sw.phase * 6.2) * 0.18,
        sw.baseY + cyc * 2.45,
        sw.baseZ + localDirZ * cyc * driftScale + Math.cos(t * 0.95 + sw.phase * 5.4) * 0.18,
      );
      const puff = 0.55 + cyc * 1.25;
      sw.sprite.scale.set(puff, puff, 1);
      if (sw.sprite.material instanceof THREE.SpriteMaterial) {
        sw.sprite.material.opacity = Math.sin(cyc * Math.PI) * 0.22;
      }
    }

    // Flicker mountain_spine Citadel Brazier forge fires scaled by mood darkness
    for (const bf of this.brazierFlames) {
      const f = 0.88 + 0.12 * Math.sin(t * 7.2 + bf.phase) + 0.05 * Math.cos(t * 15.1 + bf.phase * 1.7);
      const hs = 2.9 * (0.92 + (f - 0.88) * 0.9) * Math.min(1.4, 0.8 + moodMult * 0.3);
      bf.halo.scale.set(hs, hs, 1);
      if (bf.pool.material instanceof THREE.MeshBasicMaterial) {
        bf.pool.material.opacity = Math.min(0.84, 0.44 * f * moodMult);
      }
    }

    // Rise glowing iron-forge ember sparks from Citadel Brazier cauldron
    for (const em of this.citadelEmberSparks) {
      const cyc = (t * 0.58 + em.phase) % 1;
      const swirlAng = t * 2.4 + em.phase * 12.0;
      const swirlR = 0.22 + cyc * 0.45;
      em.mesh.position.set(
        Math.cos(swirlAng) * swirlR,
        em.baseY + cyc * 2.65,
        Math.sin(swirlAng) * swirlR,
      );
      const s = Math.sin(cyc * Math.PI) * (0.65 + 0.35 * Math.sin(t * 8.0 + em.phase * 9.0));
      em.mesh.scale.setScalar(Math.max(0.001, s));
    }

    // Pulse and gently hover carved arcane runestone keystones suspended inside ruin_arch crowns
    for (const ar of this.archRunes) {
      if (!ar.crystal.parent || !ar.crystal.parent.visible) {
        continue;
      }
      const wave = 0.5 + 0.5 * Math.sin(t * 2.1 + ar.phase);
      ar.crystal.position.y = ar.baseY + Math.sin(t * 1.65 + ar.phase) * 0.065;
      ar.crystal.rotation.y = t * 0.72 + ar.phase;
      ar.mat.emissiveIntensity = (0.78 + wave * 0.52) * Math.min(1.85, 0.65 + moodMult * 0.62);
      const hs = (0.96 + wave * 0.18) * Math.min(1.55, 0.75 + moodMult * 0.45);
      ar.halo.scale.set(hs, hs, 1);
      if (ar.pool.material instanceof THREE.MeshBasicMaterial) {
        ar.pool.material.opacity = Math.min(0.62, (0.22 + wave * 0.1) * moodMult);
      }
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
    this.activeTheme = world.theme;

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

    const isClearOfOverhead = (
      p: Vec3,
      minXZ: number,
      maxAbove: number,
    ): boolean => {
      const minSq = minXZ * minXZ;
      for (const av of avoidPoints) {
        if (av.y < p.y - 1.5 || av.y > p.y + maxAbove) continue;
        const dx = p.x - av.x;
        const dz = p.z - av.z;
        if (dx * dx + dz * dz < minSq) {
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

    // Place biome hero centerpiece FIRST, then staircases BEFORE decorative landmarks so neither crowds the other (S2-01, S2-02, S2-03, S3-04)
    this.buildBiomeHeroCenterpiece(world, avoidPoints);
    const heroPos = this.heroCenterpiecePos;
    const stairAvoid = heroPos ? [...avoidPoints, heroPos] : avoidPoints;
    this.buildStoneStaircases(world, stairAvoid, []);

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
      if (
        world.theme === "mountain_spine" &&
        kind === "lantern" &&
        (spot.pos.y > world.worldHeight * 0.42 ||
          (heroPos && Math.hypot(spot.pos.x - heroPos.x, spot.pos.z - heroPos.z) < 7.5) ||
          !hasStrictLandmarkFooting(world, spot.pos, 1.5, 0.35, 0.80).supported)
      ) {
        continue;
      }
      if (
        heroPos &&
        Math.hypot(spot.pos.x - heroPos.x, spot.pos.z - heroPos.z) <
          (kind === "lantern" ? 4.2 : 7.2)
      ) {
        continue;
      }
      const stairMinDist = kind === "lantern" ? 2.4 : 3.4;
      if (
        this.staircaseStepPositions.some(
          (s) => Math.hypot(spot.pos.x - s.x, spot.pos.z - s.z) < stairMinDist,
        )
      ) {
        continue;
      }
      if (!isClearOfAvoid(spot.pos, kind === "lantern" ? 3.4 : 5.2)) continue;
      if (
        (kind === "ruin_arch" || kind === "watchtower") &&
        !isClearOfOverhead(spot.pos, 5.2, 8.0)
      ) {
        continue;
      }
      if (kind === "gnarled_pine" && !isClearOfOverhead(spot.pos, 4.6, 7.5)) {
        continue;
      }
      let footingMinY = spot.pos.y;
      if (kind === "ruin_arch") {
        const footing =
          world.theme === "mountain_spine"
            ? hasStrictLandmarkFooting(world, spot.pos, 1.45, 0.55, 0.66)
            : hasStrictLandmarkFooting(world, spot.pos, 2.0, 0.42, 0.74);
        if (!footing.supported) continue;
        if (
          world.sample(spot.pos.x, spot.pos.y + 2.2, spot.pos.z) <= 0.25 ||
          world.sample(spot.pos.x + 1.6, spot.pos.y + 1.8, spot.pos.z) <= 0.1 ||
          world.sample(spot.pos.x - 1.6, spot.pos.y + 1.8, spot.pos.z) <= 0.1 ||
          world.sample(spot.pos.x, spot.pos.y + 1.8, spot.pos.z + 1.6) <= 0.1 ||
          world.sample(spot.pos.x, spot.pos.y + 1.8, spot.pos.z - 1.6) <= 0.1
        ) {
          continue;
        }
        footingMinY = footing.minY;
      } else if (kind === "watchtower") {
        const footing = hasStrictLandmarkFooting(world, spot.pos, 1.75, 0.5, 0.74);
        if (!footing.supported) continue;
        footingMinY = footing.minY;
      } else if (kind === "gnarled_pine") {
        const footing = hasStrictLandmarkFooting(world, spot.pos, 1.55, 0.5, 0.72);
        if (!footing.supported) continue;
        footingMinY = footing.minY;
      }
      placedLandmarks.insert(spot.pos);
      this.landmarkExclusionPoints.push({ ...spot.pos });
      landmarkSpots.push({
        pos: spot.pos,
        kind,
        rotY: rng() * Math.PI * 2,
        footingMinY,
      });
    }
    // Fill any remaining scenic ridge slots strictly with slim lanterns (cap mountain_spine so pinnacles stay clean, S3-06)
    if (landmarkSpots.length < maxLandmarks) {
      let lanternCount = landmarkSpots.filter((lm) => lm.kind === "lantern").length;
      const maxLanterns = world.theme === "mountain_spine" ? 2 : maxLandmarks;
      for (const spot of ridgeFirst) {
        if (landmarkSpots.length >= maxLandmarks || lanternCount >= maxLanterns) break;
        if (spot.normalY < 0.72 || spot.pos.y < 3.2) continue;
        if (world.theme === "mountain_spine" && spot.pos.y > world.worldHeight * 0.42) {
          continue;
        }
        const lanternHeroClear = world.theme === "mountain_spine" ? 7.5 : 4.2;
        if (heroPos && Math.hypot(spot.pos.x - heroPos.x, spot.pos.z - heroPos.z) < lanternHeroClear) {
          continue;
        }
        if (
          this.staircaseStepPositions.some(
            (s) => Math.hypot(spot.pos.x - s.x, spot.pos.z - s.z) < 2.4,
          )
        ) {
          continue;
        }
        if (!isClearOfAvoid(spot.pos, 3.3)) continue;
        if (!placedLandmarks.isClear(spot.pos, landmarkMinDist)) continue;
        if (
          world.theme === "mountain_spine"
            ? !hasStrictLandmarkFooting(world, spot.pos, 1.5, 0.35, 0.80).supported
            : !hasStrictLandmarkFooting(world, spot.pos, 1.1, 0.42, 0.76).supported
        ) {
          continue;
        }
        placedLandmarks.insert(spot.pos);
        landmarkSpots.push({
          pos: spot.pos,
          kind: "lantern",
          rotY: rng() * Math.PI * 2,
          footingMinY: spot.pos.y,
        });
        lanternCount += 1;
      }
    }

    // Tree scatter follows hero centerpiece, staircases, and landmarks so maxTrees fills cleanly
    const isTreeClear = (pos: Vec3): boolean => {
      if (heroPos && Math.hypot(pos.x - heroPos.x, pos.z - heroPos.z) < 7.0) {
        return false;
      }
      for (const s of this.staircaseStepPositions) {
        if (Math.hypot(pos.x - s.x, pos.z - s.z) < 2.8) {
          return false;
        }
      }
      return true;
    };

    // 2. Pick multi-tier pine & oak trees on broad sunlit grassy tops (6.0m spawn clearance avoids mobile occlusion)
    const pineSpots: Array<{ pos: Vec3; scale: number; rotY: number; tint: number }> = [];
    const oakSpots: Array<{ pos: Vec3; scale: number; rotY: number; tint: number }> = [];
    for (const spot of spots) {
      if (pineSpots.length + oakSpots.length >= maxTrees) break;
      if (!spot.isGrass || spot.pos.y < 3.5) continue;
      if (world.sample(spot.pos.x, spot.pos.y + 3.2, spot.pos.z) <= 0.1) continue;
      if (!isClearOfAvoid(spot.pos, 6.0)) continue;
      if (!isClearOfOverhead(spot.pos, 4.8, 7.5)) continue;
      if (!isTreeClear(spot.pos)) continue;
      if (!hasStrictLandmarkFooting(world, spot.pos, 1.35, 0.55, 0.68).supported) continue;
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
      if (spot.normalY < 0.78) continue;
      if (!hasStrictLandmarkFooting(world, spot.pos, 1.15, 0.42, 0.72).supported) continue;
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

    // 4. Pick lush grass tufts, flowering shrubs & wildflower clusters (strict upright footing so zero shrubs hang off sheer cliffs!)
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
      if (spot.normalY < 0.78 || spot.pos.y < 3.0) continue;
      if (!isClearOfAvoid(spot.pos, 2.65)) continue;
      if (!placedLandmarks.isClear(spot.pos, 1.5)) continue;
      if (!placedBoulders.isClear(spot.pos, 1.2)) continue;

      const kind = rng() > 0.45 ? "shrub" : "tuft";
      if (kind === "shrub") {
        let shrubFootOk = true;
        for (const [fx, fz] of [[0.85, 0], [-0.85, 0], [0, 0.85], [0, -0.85]] as const) {
          const fsy = world.getSurfaceY(spot.pos.x + fx, spot.pos.z + fz);
          if (fsy === null || Math.abs(fsy - spot.pos.y) > 0.55) {
            shrubFootOk = false;
            break;
          }
        }
        if (!shrubFootOk) continue;
      }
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
    // S3-04 & S2-02: Filter loose boulders clear of the hero centerpiece plinth and stone staircase steps
    const clearBoulders = boulderSpots.filter((b) => {
      if (heroPos && Math.hypot(b.pos.x - heroPos.x, b.pos.z - heroPos.z) < 4.0) {
        return false;
      }
      for (const s of this.staircaseStepPositions) {
        if (Math.hypot(b.pos.x - s.x, b.pos.z - s.z) < 2.2) {
          return false;
        }
      }
      return true;
    });
    this.buildInstancedBoulders(clearBoulders, world.theme);
    this.buildCliffButtresses(world, waterLevel, rng, isClearOfAvoid);
    this.buildSubmergedReefBoulders(world, waterLevel, rng);
    this.buildIslandWaterfalls(
      world,
      avoidPoints,
      landmarkSpots.filter((lm) => lm.kind !== "lantern"),
    );
    this.buildUpdraftVortexColumns(world);
    this.buildSiegeSupplyClusters(world, landmarkSpots, waterLevel, rng);
    this.buildCliffIvyAndRailings(world, waterLevel, rng);
    this.buildTunnelPortals(world, waterLevel, rng, isClearOfAvoid);
    // S2-02 & S3-06: Suppress foliage tufts/shrubs inside staircase footprints and hero centerpiece plinths
    const clearFloraSpots = floraSpots.filter(
      (f) =>
        (!heroPos || Math.hypot(f.pos.x - heroPos.x, f.pos.z - heroPos.z) >= 4.2) &&
        this.staircaseStepPositions.every(
          (s) => Math.hypot(f.pos.x - s.x, f.pos.z - s.z) >= 2.0,
        ),
    );
    this.buildInstancedFlora(clearFloraSpots, world.theme);
    const clearLandmarks =
      this.staircaseStepPositions.length > 0
        ? landmarkSpots.filter(
            (lm) =>
              lm.kind !== "lantern" ||
              this.staircaseStepPositions.every(
                (s) => Math.hypot(lm.pos.x - s.x, lm.pos.z - s.z) >= 2.2,
              ),
          )
        : landmarkSpots;
    this.buildLandmarks(clearLandmarks, world.theme);
    this.buildAmbientWildlife(world, rng);
    this.buildLowTierContactShadows();

    this.treeCount = pineSpots.length + oakSpots.length;
    this.boulderCount = boulderSpots.length;
    this.floraCount = clearFloraSpots.length;
    this.landmarkCount = clearLandmarks.length;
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
      let py = hazard.position.y;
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
              const candA = {
                x: bv.midPoint.x + fwdX * along + rgtX * (side * 2.4),
                z: bv.midPoint.z + fwdZ * along + rgtZ * (side * 2.4),
              };
              const candB = {
                x: bv.midPoint.x + fwdX * along + rgtX * (-side * 2.4),
                z: bv.midPoint.z + fwdZ * along + rgtZ * (-side * 2.4),
              };
              const isSolidSpot = (cx: number, cz: number): boolean => {
                if (!this.lastWorld) return true;
                const sy = this.lastWorld.getSurfaceY(cx, cz);
                return (
                  sy !== null &&
                  Math.abs(sy - hazard.position.y) <= 1.2 &&
                  this.lastWorld.sampleNormal(cx, sy, cz).y >= 0.65
                );
              };
              if (isSolidSpot(candA.x, candA.z)) {
                px = candA.x;
                pz = candA.z;
              } else if (isSolidSpot(candB.x, candB.z)) {
                px = candB.x;
                pz = candB.z;
              }
              break;
            }
          }
        }
      }
      // S2-03: Snap hazards strictly to verified solid ground surface Y so barrels never float in arch openings
      if (this.lastWorld) {
        const sy = this.lastWorld.getSurfaceY(px, pz);
        if (sy !== null && Math.abs(sy - hazard.position.y) <= 0.85) {
          py = sy;
        }
      }
      const yOff = hazard.type === "blast_barrel" ? -0.14 : 0;
      visual.group.position.set(px, py + yOff, pz);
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
      if (
        visual !== undefined &&
        (visual.seed !== bridge.seed ||
          Math.abs(visual.start.x - bridge.start.x) > 1e-2 ||
          Math.abs(visual.start.y - bridge.start.y) > 1e-2 ||
          Math.abs(visual.start.z - bridge.start.z) > 1e-2 ||
          Math.abs(visual.end.x - bridge.end.x) > 1e-2 ||
          Math.abs(visual.end.y - bridge.end.y) > 1e-2 ||
          Math.abs(visual.end.z - bridge.end.z) > 1e-2 ||
          Math.abs(visual.width - bridge.width) > 1e-2)
      ) {
        this.bridgesGroup.remove(visual.group);
        disposeObjectTree(visual.group);
        this.bridgeVisuals.delete(bridge.id);
        visual = undefined;
      }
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
    const windHeading = Math.atan2(
      -this.windVecUniform.value.y,
      Math.abs(this.windVecUniform.value.x) < 1e-3 &&
        Math.abs(this.windVecUniform.value.y) < 1e-3
        ? 1
        : this.windVecUniform.value.x,
    );

    for (const visual of this.bridgeVisuals.values()) {
      // Gently stream & flutter bridge entry gate swallowtail pennants in O(1) with real island wind
      for (let pi = 0; pi < visual.pennants.length; pi++) {
        const penn = visual.pennants[pi];
        if (!penn) continue;
        const flutter =
          Math.sin(t * (4.6 + windMag * 5.2) + visual.seed * 0.7 + pi * 1.9) *
          (0.14 + windMag * 0.16);
        penn.rotation.y = windHeading - visual.yaw + flutter;
      }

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
    this.archRunes.length = 0;
    this.windmillRotors.length = 0;
    this.windmillHearths.length = 0;
    this.obeliskCrowns.length = 0;
    this.waterfallUniforms.length = 0;
    this.waterfallMists.length = 0;
    this.fireUniforms.length = 0;
    this.updraftUniforms.length = 0;
    this.updraftVortices.length = 0;
    this.brazierFlames.length = 0;
    this.windmillSmokeWisps.length = 0;
    this.citadelEmberSparks.length = 0;
    this.heroCenterpiecePos = null;
    this.heroCenterpieceYaw = 0;
    this.firstWaterfallAnchor = null;
    this.staircaseStepPositions = [];
    this.placedStairRuns = [];
    this.landmarkExclusionPoints = [];
    this.anchors.length = 0;
    this.occludableAnchors.length = 0;
    this.cliffButtresses = [];
    this.treeCount = 0;
    this.floraCount = 0;
    this.boulderCount = 0;
    this.landmarkCount = 0;
  }

  /** Return placed staircase step, landmark, and hero centerpiece positions so FoliageCards clears them cleanly. */
  public getFoliageExclusionPoints(): Vec3[] {
    const out: Vec3[] = [
      ...this.staircaseStepPositions,
      ...this.landmarkExclusionPoints,
    ];
    if (this.heroCenterpiecePos) {
      out.push({ ...this.heroCenterpiecePos });
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        out.push({
          x: this.heroCenterpiecePos.x + Math.cos(a) * 2.0,
          y: this.heroCenterpiecePos.y,
          z: this.heroCenterpiecePos.z + Math.sin(a) * 2.0,
        });
      }
    }
    return out;
  }

  /** Return the first placed waterfall top-lip anchor and outward normal for verification framing. */
  public getFirstWaterfallAnchor(): { top: Vec3; normal: Vec3 } | null {
    return this.firstWaterfallAnchor
      ? {
          top: { ...this.firstWaterfallAnchor.top },
          normal: { ...this.firstWaterfallAnchor.normal },
        }
      : null;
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
        baseY: Math.max(world.worldHeight * 1.28, 34.0) + rng() * 9.0,
        speed: (0.14 + rng() * 0.14) * (i % 2 === 0 ? 1 : -1),
        phase: rng() * Math.PI * 2,
        flapSpeed: 3.4 + rng() * 2.2,
        scale: 0.36 + rng() * 0.2,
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

    const rockGeo = new THREE.DodecahedronGeometry(0.56, 2);
    perturbBoulderGeometry(rockGeo);
    bakeVerticalVertexGradient(rockGeo, [0.58, 0.62, 0.68], [1.02, 1.0, 0.94]);
    const rockOcclusion = attachOcclusionAttribute(rockGeo, count);
    const rockMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.rockPaintTexture,
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.0,
      flatShading: false,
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
      const mossGeo = new THREE.SphereGeometry(0.42, isAlpine ? 8 : 10, isAlpine ? 5 : 7);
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
        roughness: isAlpine ? 0.28 : 0.88,
        metalness: 0.0,
        flatShading: isAlpine,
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
    // Sparse odd-clustered base talus rock wedges (keeps crisp chiseled triplanar cliffs unobstructed!)
    if (world.theme === "emerald_spire") {
      return;
    }
    const isGrand = world.mapScale === "grand";
    const step = isGrand ? 5.5 : 3.8;
    const minSpacing = isGrand ? 7.5 : 5.2;
    const maxCount = isGrand ? 48 : 30;
    const margin = 2.0;
    const maxY = waterLevel + 1.8;
    const minY = waterLevel + 0.25;
    const grid = new SpatialGrid2D(minSpacing);
    const tunnelKeepouts = this.detectEmeraldSpireTunnelMouths(world);

    const isClearOfTunnels = (px: number, py: number, pz: number): boolean => {
      for (const m of tunnelKeepouts) {
        if (Math.hypot(px - m.x, pz - m.z) < m.archR + 4.8 && Math.abs(py - m.y) < m.archR + 3.8) {
          return false;
        }
      }
      return true;
    };

    const specs: Array<{
      x: number;
      z: number;
      centerY: number;
      sx: number;
      sy: number;
      sz: number;
      rotY: number;
      supportPos: Vec3;
      tintJitter: number;
      hueJitter: number;
    }> = [];

    for (let x = margin; x <= world.worldWidth - margin && specs.length < maxCount; x += step) {
      for (let z = margin; z <= world.worldDepth - margin && specs.length < maxCount; z += step) {
        const jx = x + (rng() - 0.5) * 2.2;
        const jz = z + (rng() - 0.5) * 2.2;
        for (let y = minY; y <= maxY; y += 2.2) {
          if (Math.abs(world.sample(jx, y, jz)) >= 0.85) continue;
          const n = world.sampleNormal(jx, y, jz);
          // Reject underside cliff overhangs so boulders never hang detached beneath cantilevered shelves (S2-07)
          if (n.y < -0.15 || Math.abs(n.y) >= 0.36) continue;
          const hLen = Math.hypot(n.x, n.z);
          if (hLen <= 0.8) continue;
          const nx = n.x / hLen;
          const nz = n.z / hLen;
          const supportPos: Vec3 = { x: jx - nx * 1.15, y, z: jz - nz * 1.15 };
          if (world.sample(supportPos.x, supportPos.y, supportPos.z) >= -0.15) continue;
          // Require solid rock footing underneath above waterline
          if (
            y > waterLevel + 1.5 &&
            world.sample(jx - nx * 0.65, y - 2.0, jz - nz * 0.65) >= -0.15
          ) {
            continue;
          }
          if (!isClearOfAvoid({ x: jx, y, z: jz }, 4.6)) continue;
          if (!isClearOfTunnels(jx, y, jz)) continue;
          const pos2d: Vec3 = { x: jx, y: 0, z: jz };
          if (!grid.isClear(pos2d, minSpacing)) continue;
          grid.insert(pos2d);
          const sx = 1.45 + rng() * 1.25;
          const sy = 1.65 + rng() * 1.55;
          const sz = 1.2 + rng() * 0.9;
          specs.push({
            x: jx - nx * 0.75,
            z: jz - nz * 0.75,
            centerY: y - sy * 0.28,
            sx,
            sy,
            sz,
            rotY: Math.atan2(nx, nz) + (rng() - 0.5) * 0.5,
            supportPos,
            tintJitter: (rng() - 0.5) * 0.14,
            hueJitter: (rng() - 0.5) * 0.03,
          });
          break;
        }
      }
    }

    const count = specs.length;
    if (count === 0) return;

    const geo = new THREE.DodecahedronGeometry(1.0, 1);
    perturbBoulderGeometry(geo);
    geo.computeVertexNormals();
    bakeVerticalVertexGradient(geo, [0.82, 0.8, 0.78], [1.14, 1.06, 0.94]);
    attachOcclusionAttribute(geo, count);

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.rockPaintTexture,
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.0,
      flatShading: true,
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
      dummy.rotation.set(0.08 * (rng() - 0.5), sp.rotY, 0.08 * (rng() - 0.5));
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

  private buildSubmergedReefBoulders(
    world: SdfWorld,
    waterLevel: number,
    rng: () => number,
  ): void {
    const isGrand = world.mapScale === "grand";
    const maxCount = isGrand ? 56 : 36;
    const step = isGrand ? 4.8 : 3.2;
    const specs: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; rotY: number; tint: number }> = [];

    for (let x = 2.0; x <= world.worldWidth - 2.0 && specs.length < maxCount; x += step) {
      for (let z = 2.0; z <= world.worldDepth - 2.0 && specs.length < maxCount; z += step) {
        const jx = x + (rng() - 0.5) * 2.1;
        const jz = z + (rng() - 0.5) * 2.1;
        const dWater = world.sample(jx, waterLevel + 0.15, jz);
        // Sit snugly in the translucent turquoise surf zone just offshore of cliffs
        if (dWater < 0.8 || dWater > 4.6) continue;
        const base = 0.65 + rng() * 1.15;
        specs.push({
          x: jx,
          y: waterLevel - 0.65 + rng() * 0.82,
          z: jz,
          sx: base * (0.9 + rng() * 0.45),
          sy: base * (0.52 + rng() * 0.36),
          sz: base * (0.9 + rng() * 0.45),
          rotY: rng() * Math.PI * 2,
          tint: rng(),
        });
      }
    }
    if (specs.length === 0) return;

    const geo = new THREE.DodecahedronGeometry(1.0, 1);
    perturbBoulderGeometry(geo);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.rockPaintTexture,
      roughness: 0.58,
      metalness: 0.0,
      flatShading: true,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, specs.length);
    mesh.name = "submerged_reef_boulders";
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();
    const baseHex = BIOME_CLIFF_BUTTRESS_COLORS[world.theme] ?? 0xb89674;
    for (let i = 0; i < specs.length; i++) {
      const sp = specs[i];
      if (!sp) continue;
      dummy.position.set(sp.x, sp.y, sp.z);
      dummy.rotation.set(0, sp.rotY, 0);
      dummy.scale.set(sp.sx, sp.sy, sp.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      col.setHex(baseHex).offsetHSL(0, -0.05, (sp.tint - 0.5) * 0.14);
      mesh.setColorAt(i, col);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.sceneryGroup.add(mesh);
  }

  private buildIslandWaterfalls(
    world: SdfWorld,
    spawns: readonly Vec3[],
    landmarks: ReadonlyArray<{ pos: Vec3 }> = [],
  ): void {
    const rawAnchors = world.findWaterfallAnchors([]);
    if (rawAnchors.length === 0) return;

    // Filter waterfalls clear of wide landmarks, hero centerpiece, bridges, and spawns (with fallback so coastal falls always render)
    const heroPos = this.heroCenterpiecePos;
    const bridgeSpans = world.findBridgeSpans(spawns);
    const distToSeg2D = (px: number, pz: number, ax: number, az: number, bx: number, bz: number): number => {
      const dx = bx - ax;
      const dz = bz - az;
      const lenSq = dx * dx + dz * dz;
      const t = lenSq > 1e-6 ? clamp01(((px - ax) * dx + (pz - az) * dz) / lenSq) : 0;
      return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
    };
    const strictAnchors = rawAnchors.filter((wf) => {
      const clearLm = landmarks.every(
        (lm) => Math.hypot(wf.top.x - lm.pos.x, wf.top.z - lm.pos.z) >= 4.8,
      );
      if (!clearLm) return false;
      if (heroPos && Math.hypot(wf.top.x - heroPos.x, wf.top.z - heroPos.z) < 5.5) {
        return false;
      }
      const clearBridge = bridgeSpans.every(
        (b) => distToSeg2D(wf.top.x, wf.top.z, b.start.x, b.start.z, b.end.x, b.end.z) >= 4.8,
      );
      if (!clearBridge) return false;
      const clearSpawns = spawns.every(
        (sp) => Math.hypot(wf.top.x - sp.x, wf.top.z - sp.z) >= 3.4,
      );
      if (!clearSpawns) return false;
      return true;
    });
    const anchors =
      strictAnchors.length > 0
        ? strictAnchors
        : rawAnchors
            .filter(
              (wf) =>
                (!heroPos || Math.hypot(wf.top.x - heroPos.x, wf.top.z - heroPos.z) >= 4.6) &&
                bridgeSpans.every(
                  (b) =>
                    distToSeg2D(wf.top.x, wf.top.z, b.start.x, b.start.z, b.end.x, b.end.z) >= 4.0,
                ),
            )
            .slice(0, 1);
    if (anchors.length === 0) return;

    const wfTimeUniform = { value: 0 };
    this.waterfallUniforms.push(wfTimeUniform);

    const cascadeMat = new THREE.ShaderMaterial({
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        varying vec2 vUv;
        float wfHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float wfNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = wfHash(i);
          float b = wfHash(i + vec2(1.0, 0.0));
          float c = wfHash(i + vec2(0.0, 1.0));
          float d = wfHash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }
        void main() {
          float flow = vUv.y * 5.6 + uTime * 2.8;
          float n1 = wfNoise(vec2(vUv.x * 7.0, flow));
          float n2 = wfNoise(vec2(vUv.x * 13.0 + 3.1, flow * 1.45));
          float foamBand = smoothstep(0.28, 0.86, n1 * 0.58 + n2 * 0.42);
          float topLip = smoothstep(0.84, 1.0, vUv.y) * 0.72;
          float splashBot = (1.0 - smoothstep(0.0, 0.28, vUv.y)) * 0.9;
          float sideFade = smoothstep(0.0, 0.32, vUv.x) * (1.0 - smoothstep(0.68, 1.0, vUv.x));
          // S2-03: Wavy noise-broken soft crest fade (zero razor-straight horizontal white cutoff!)
          float cLo = 0.78 - n1 * 0.05;
          float cHi = 0.98 - n2 * 0.03;
          float crestFade = 1.0 - smoothstep(cLo, cHi, vUv.y);
          vec3 deepTurq = vec3(0.14, 0.72, 0.86);
          vec3 froth = vec3(0.92, 0.98, 1.0);
          vec3 col = mix(deepTurq, froth, clamp(foamBand * 0.74 + topLip + splashBot, 0.0, 1.0));
          // Subtle sunlit prism rainbow mist refract shimmer hovering inside waterfall plunge spray
          float mistZone = (1.0 - smoothstep(0.06, 0.34, vUv.y)) * smoothstep(0.18, 0.82, vUv.x);
          float prismT = clamp((vUv.x - 0.2) * 1.6 + sin(uTime * 0.8) * 0.08, 0.0, 1.0);
          vec3 prismCol = vec3(
            0.55 + 0.45 * sin(prismT * 6.2831),
            0.55 + 0.45 * sin(prismT * 6.2831 + 2.094),
            0.55 + 0.45 * sin(prismT * 6.2831 + 4.188)
          );
          col += prismCol * mistZone * 0.16;
          float alpha = sideFade * crestFade * (0.62 + foamBand * 0.30 + topLip * 0.25 + splashBot * 0.28);
          gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.95));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: { uTime: wfTimeUniform },
    });
    cascadeMat.userData.excludeFromGtao = true;

    // Organic aerated fBM whitewater foam pool (zero concentric bullseye sine rings!)
    const ringMat = new THREE.ShaderMaterial({
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        varying vec2 vUv;
        float plHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float plNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = plHash(i);
          float b = plHash(i + vec2(1.0, 0.0));
          float c = plHash(i + vec2(0.0, 1.0));
          float d = plHash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }
        void main() {
          vec2 q = (vUv - 0.5) * 2.0;
          float r = length(q);
          float ang = atan(q.y, q.x);
          vec2 drift = q * 3.1 + vec2(cos(ang), sin(ang)) * (-uTime * 0.65);
          float fbm = plNoise(drift) * 0.55 + plNoise(drift * 2.15 + 4.3) * 0.30 + plNoise(drift * 4.2 - 1.7) * 0.15;
          float core = (1.0 - smoothstep(0.0, 0.52, r)) * 0.88;
          float lacy = smoothstep(0.38, 0.78, fbm) * (1.0 - smoothstep(0.28, 0.98, r)) * 0.72;
          float alpha = clamp(core + lacy, 0.0, 0.88);
          vec3 col = mix(vec3(0.48, 0.86, 0.92), vec3(0.93, 0.98, 0.99), clamp(core * 0.85 + fbm * 0.45, 0.0, 1.0));
          gl_FragColor = vec4(col, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      uniforms: { uTime: wfTimeUniform },
    });
    ringMat.userData.excludeFromGtao = true;

    const mistMat = new THREE.SpriteMaterial({
      map: this.glowTexture,
      color: 0xe6f6f8,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });

    for (const wf of anchors) {
      if (!this.firstWaterfallAnchor) {
        this.firstWaterfallAnchor = {
          top: { ...wf.top },
          normal: { ...wf.normal },
        };
      }
      const group = new THREE.Group();
      group.name = `island_${wf.id}`;
      const dropH = Math.max(2.0, wf.top.y - wf.bottom.y);
      const effWidth = Math.max(wf.width * 1.18, world.mapScale === "grand" ? 3.8 : 2.6);
      const yaw = Math.atan2(wf.normal.x, wf.normal.z);

      // Convex arched half-barrel trough cascade + crossed inner core ribbons (zero 1px oblique hairlines!)
      const sheetGeo = new THREE.PlaneGeometry(effWidth, dropH, 10, 12);
      const pos = sheetGeo.getAttribute("position");
      if (pos instanceof THREE.BufferAttribute) {
        for (let i = 0; i < pos.count; i++) {
          const px = pos.getX(i);
          const py = pos.getY(i);
          const frac = (dropH * 0.5 - py) / dropH; // 0 at lip, 1 at ocean
          const archOut = Math.sin(frac * Math.PI * 0.5) * 1.15;
          const u = px / Math.max(0.1, effWidth);
          const barrel = Math.cos(u * Math.PI) * effWidth * 0.36;
          // Roll the upper crest smoothly back into the cliff rim
          const roll = frac < 0.18 ? 1.0 - frac / 0.18 : 0.0;
          pos.setZ(i, archOut + barrel - roll * roll * 0.72);
        }
        pos.needsUpdate = true;
        sheetGeo.computeVertexNormals();
      }
      const sheet = new THREE.Mesh(sheetGeo, cascadeMat);
      sheet.position.set(
        wf.top.x + wf.normal.x * 0.24,
        wf.bottom.y + dropH * 0.5,
        wf.top.z + wf.normal.z * 0.24,
      );
      sheet.rotation.y = yaw;
      sheet.renderOrder = 2;

      const coreGeo = new THREE.PlaneGeometry(effWidth * 0.68, dropH, 4, 10);
      const cpos = coreGeo.getAttribute("position");
      if (cpos instanceof THREE.BufferAttribute) {
        for (let i = 0; i < cpos.count; i++) {
          const py = cpos.getY(i);
          const frac = (dropH * 0.5 - py) / dropH;
          const roll = frac < 0.18 ? 1.0 - frac / 0.18 : 0.0;
          cpos.setZ(i, Math.sin(frac * Math.PI * 0.5) * 1.05 + effWidth * 0.16 - roll * roll * 0.65);
        }
        cpos.needsUpdate = true;
        coreGeo.computeVertexNormals();
      }
      for (const ribAngle of [-0.42, 0.42] as const) {
        const rib = new THREE.Mesh(coreGeo, cascadeMat);
        rib.position.set(
          wf.top.x + wf.normal.x * 0.32,
          wf.bottom.y + dropH * 0.5,
          wf.top.z + wf.normal.z * 0.32,
        );
        rib.rotation.y = yaw + ribAngle;
        rib.renderOrder = 2;
        group.add(rib);
      }

      const plungePool = new THREE.Mesh(
        new THREE.PlaneGeometry(effWidth * 2.55, effWidth * 2.55),
        ringMat,
      );
      plungePool.rotation.x = -Math.PI * 0.5;
      plungePool.position.set(
        wf.bottom.x + wf.normal.x * 0.42,
        wf.bottom.y + 0.14,
        wf.bottom.z + wf.normal.z * 0.42,
      );
      plungePool.renderOrder = 1;

      // Flush horizontal spring/weir pool sitting on solid ground right behind the spill lip
      const weirX = wf.top.x - wf.normal.x * 0.42;
      const weirZ = wf.top.z - wf.normal.z * 0.42;
      const weirSy = world.getSurfaceY(weirX, weirZ);
      if (weirSy !== null && Math.abs(weirSy - wf.top.y) <= 0.55) {
        const crestWeir = new THREE.Mesh(
          new THREE.PlaneGeometry(effWidth * 0.95, effWidth * 0.72),
          ringMat,
        );
        crestWeir.rotation.order = "YXZ";
        crestWeir.rotation.set(-Math.PI * 0.5, yaw, 0);
        crestWeir.position.set(weirX, weirSy + 0.05, weirZ);
        crestWeir.renderOrder = 1;
        group.add(crestWeir);
      }

      // 3 softly rising, billowing plunge spray mist puffs animated continuously in updateWind()
      for (let mIdx = 0; mIdx < 3; mIdx++) {
        const puffMat = mistMat.clone();
        const mist = new THREE.Sprite(puffMat);
        const mx = wf.bottom.x + wf.normal.x * (0.45 + mIdx * 0.22);
        const my = wf.bottom.y + 0.72;
        const mz = wf.bottom.z + wf.normal.z * (0.45 + mIdx * 0.22);
        const bw = effWidth * (1.75 + mIdx * 0.24);
        const bh = effWidth * (1.15 + mIdx * 0.16);
        mist.position.set(mx, my, mz);
        mist.scale.set(bw, bh, 1);
        group.add(mist);
        this.waterfallMists.push({
          sprite: mist,
          baseX: mx,
          baseY: my,
          baseZ: mz,
          nx: wf.normal.x,
          nz: wf.normal.z,
          baseW: bw,
          baseH: bh,
          phase: mIdx / 3 + (wf.top.x * 0.13) % 1,
        });
      }

      group.add(sheet, plungePool);
      this.sceneryGroup.add(group);
    }
  }

  private isStaircaseRunClear(
    world: SdfWorld,
    r: StaircaseRun,
    avoidPoints: readonly Vec3[],
    heroPos: Vec3 | null,
    landmarks: ReadonlyArray<{ pos: Vec3 }>,
  ): boolean {
    const dx = r.end.x - r.start.x;
    const dz = r.end.z - r.start.z;
    const len = Math.max(0.5, Math.hypot(dx, dz));
    const rx = -dz / len;
    const rz = dx / len;
    const halfW = r.width * 0.48;
    for (const t of [0, 0.25, 0.5, 0.75, 1] as const) {
      const px = r.start.x + dx * t;
      const pz = r.start.z + dz * t;
      if (heroPos && Math.hypot(px - heroPos.x, pz - heroPos.z) < 5.2) {
        return false;
      }
      if (avoidPoints.some((av) => Math.hypot(px - av.x, pz - av.z) < 3.8)) {
        return false;
      }
      if (landmarks.some((lm) => Math.hypot(px - lm.pos.x, pz - lm.pos.z) < 3.0)) {
        return false;
      }
    }
    for (let s = 0; s < r.stepCount; s++) {
      const t = (s + 0.5) / r.stepCount;
      const px = r.start.x + dx * t;
      const pz = r.start.z + dz * t;
      const surfY = world.getSurfaceY(px, pz) ?? r.start.y + (r.end.y - r.start.y) * t;
      const lSy = world.getSurfaceY(px + rx * halfW, pz + rz * halfW);
      const rSy = world.getSurfaceY(px - rx * halfW, pz - rz * halfW);
      if (
        lSy === null ||
        rSy === null ||
        Math.abs(lSy - surfY) > 0.58 ||
        Math.abs(rSy - surfY) > 0.58
      ) {
        return false;
      }
    }
    return true;
  }

  private buildStoneStaircases(
    world: SdfWorld,
    spawns: readonly Vec3[],
    landmarks: ReadonlyArray<{ pos: Vec3 }> = [],
  ): void {
    const runs = world
      .findStaircaseRuns(spawns)
      .filter((r) => this.isStaircaseRunClear(world, r, spawns, this.heroCenterpiecePos, landmarks));
    this.placedStairRuns = runs;
    if (runs.length === 0) return;

    let totalSteps = 0;
    for (const r of runs) totalSteps += r.stepCount;
    if (totalSteps === 0) return;

    // Deep beveled stone riser blocks plunging into the terrain slope (zero floating thin slabs, zero BoxGeometry!)
    const stepGeo = createBeveledPlankGeometry(1.0, 0.92, 0.64, 0.045);
    const stepMat = new THREE.MeshStandardMaterial({
      color:
        world.theme === "canyon_arch"
          ? 0xc89a78
          : world.theme === "mountain_spine"
            ? 0x9aa4b2
            : 0xc2b9a5,
      map: this.rockPaintTexture,
      roughness: 0.9,
      metalness: 0.0,
    });
    const dummy = new THREE.Object3D();
    const stepMatrices: THREE.Matrix4[] = [];
    for (const r of runs) {
      const dx = r.end.x - r.start.x;
      const dz = r.end.z - r.start.z;
      const yaw = Math.atan2(dx, dz);
      for (let s = 0; s < r.stepCount; s++) {
        const t = (s + 0.5) / r.stepCount;
        const px = r.start.x + dx * t;
        const pz = r.start.z + dz * t;
        const surfY = world.getSurfaceY(px, pz) ?? (r.start.y + (r.end.y - r.start.y) * t);
        this.staircaseStepPositions.push({ x: px, y: surfY, z: pz });
        dummy.position.set(px, surfY - 0.38, pz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(r.width, 1.0, 1.0);
        dummy.updateMatrix();
        stepMatrices.push(dummy.matrix.clone());
      }
    }
    if (stepMatrices.length === 0) {
      stepGeo.dispose();
      stepMat.dispose();
      return;
    }
    const stairsMesh = new THREE.Mesh(
      bakeMatricesIntoSingleGeometry(stepGeo, stepMatrices),
      stepMat,
    );
    stairsMesh.name = "stone_staircases";
    stairsMesh.castShadow = true;
    stairsMesh.receiveShadow = true;
    this.sceneryGroup.add(stairsMesh);
  }

  private buildUpdraftVortexColumns(world: SdfWorld): void {
    const zones = world.findUpdraftZones();
    if (zones.length === 0) return;

    const upTimeUniform = { value: 0 };
    this.updraftUniforms.push(upTimeUniform);

    // S3-02: Soft feathered swirling wind-ribbon shader (replaces bare solid cyan torus rings)
    const ribbonMat = new THREE.ShaderMaterial({
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        varying vec2 vUv;
        void main() {
          float spiralA = sin((vUv.x * 12.56637) - vUv.y * 14.0 - uTime * 3.8);
          float spiralB = cos((vUv.x * 6.28318) - vUv.y * 8.5 - uTime * 2.4);
          float streak = smoothstep(0.32, 0.94, spiralA * 0.62 + spiralB * 0.38);
          float vFade = smoothstep(0.0, 0.22, vUv.y) * (1.0 - smoothstep(0.76, 1.0, vUv.y));
          float alpha = streak * vFade * 0.42;
          vec3 col = mix(vec3(0.45, 0.88, 0.92), vec3(0.92, 0.99, 0.98), smoothstep(0.45, 0.95, streak));
          gl_FragColor = vec4(col, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: { uTime: upTimeUniform },
    });
    ribbonMat.userData.excludeFromGtao = true;

    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if (!z) continue;
      const group = new THREE.Group();
      group.name = `updraft_vortex_${z.id}`;
      const baseY = z.baseY + 2.0;
      group.position.set(z.position.x, baseY, z.position.z);

      const height = 10.5;
      const outer = new THREE.Mesh(
        new THREE.CylinderGeometry(z.radius * 0.92, z.radius * 0.68, height, 20, 1, true),
        ribbonMat,
      );
      outer.position.y = height * 0.5;
      const inner = new THREE.Mesh(
        new THREE.CylinderGeometry(z.radius * 0.58, z.radius * 0.42, height * 0.88, 16, 1, true),
        ribbonMat,
      );
      inner.position.y = height * 0.44;
      inner.rotation.y = Math.PI * 0.5;
      group.add(outer, inner);
      this.sceneryGroup.add(group);
      this.updraftVortices.push({ group, phase: i * 1.7, baseY });
    }
  }

  private buildSiegeSupplyClusters(
    world: SdfWorld,
    landmarks: ReadonlyArray<{ pos: Vec3; kind: string }>,
    waterLevel: number,
    rng: () => number,
  ): void {
    // S2-06: Framed wood-plank + diagonal brace + forged iron corner-strap crate texture (zero plain brown cubes!)
    let ownedCrateTex: THREE.CanvasTexture | null = null;
    if (typeof document !== "undefined") {
      const c = document.createElement("canvas");
      c.width = 128;
      c.height = 128;
      const ctx = c.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#8a5f38";
        ctx.fillRect(0, 0, 128, 128);
        for (let i = 0; i < 6; i++) {
          ctx.fillStyle = i % 2 === 0 ? "#9d7044" : "#7b5330";
          ctx.fillRect(8, 8 + i * 19, 112, 17);
          ctx.fillStyle = "#4b321b";
          ctx.fillRect(8, 25 + i * 19, 112, 2);
        }
        // Diagonal timber cross brace
        ctx.strokeStyle = "#b08252";
        ctx.lineWidth = 14;
        ctx.beginPath();
        ctx.moveTo(14, 14);
        ctx.lineTo(114, 114);
        ctx.stroke();
        // Outer frame rails
        ctx.strokeStyle = "#694526";
        ctx.lineWidth = 14;
        ctx.strokeRect(7, 7, 114, 114);
        // Forged dark-iron corner brackets & rivets
        ctx.fillStyle = "#353942";
        for (const [bx, by] of [[0, 0], [108, 0], [0, 108], [108, 108]] as const) {
          ctx.fillRect(bx, by, 20, 20);
          ctx.fillStyle = "#6b7280";
          ctx.fillRect(bx + 7, by + 7, 6, 6);
          ctx.fillStyle = "#353942";
        }
      }
      ownedCrateTex = new THREE.CanvasTexture(c);
      ownedCrateTex.colorSpace = THREE.SRGBColorSpace;
    }
    const crateTex: THREE.Texture = ownedCrateTex ?? this.woodPlankTexture;
    const crateGeo = createBeveledPlankGeometry(0.68, 0.62, 0.68, 0.045);
    // Assign clean [0..1] planar UVs per face normal so the crate texture frames every side crisply
    const cp = crateGeo.getAttribute("position");
    const cn = crateGeo.getAttribute("normal");
    const cuv = crateGeo.getAttribute("uv");
    if (cp && cn && cuv) {
      for (let v = 0; v < cp.count; v++) {
        const ax = Math.abs(cn.getX(v));
        const ay = Math.abs(cn.getY(v));
        const az = Math.abs(cn.getZ(v));
        const px = cp.getX(v) / 0.68 + 0.5;
        const py = cp.getY(v) / 0.62 + 0.5;
        const pz = cp.getZ(v) / 0.68 + 0.5;
        if (ay >= ax && ay >= az) cuv.setXY(v, px, pz);
        else if (ax >= az) cuv.setXY(v, pz, py);
        else cuv.setXY(v, px, py);
      }
      cuv.needsUpdate = true;
    }

    // S3-02: Bulged wooden stave barrel with forged-iron hoops & rivets (zero plain brown cylinders!)
    let ownedBarrelTex: THREE.CanvasTexture | null = null;
    if (typeof document !== "undefined") {
      const bc = document.createElement("canvas");
      bc.width = 128;
      bc.height = 128;
      const bctx = bc.getContext("2d");
      if (bctx) {
        // Vertical dark-oak staves with crisp recessed plank seams
        for (let i = 0; i < 12; i++) {
          const sx = i * (128 / 12);
          bctx.fillStyle = i % 2 === 0 ? "#8e5f36" : "#784e2b";
          bctx.fillRect(sx, 0, Math.ceil(128 / 12), 128);
          bctx.fillStyle = "#3e2715";
          bctx.fillRect(sx, 0, 2, 128);
        }
        // Subtle wood-grain horizontal wear bands
        bctx.fillStyle = "rgba(42, 24, 10, 0.14)";
        bctx.fillRect(0, 44, 128, 3);
        bctx.fillRect(0, 82, 128, 2);
        // 3 dark forged-iron barrel hoops with metallic rivets + end rim bands
        for (const [hy, hh] of [[2, 9], [28, 10], [88, 10], [117, 9]] as const) {
          bctx.fillStyle = "#2d323b";
          bctx.fillRect(0, hy, 128, hh);
          bctx.fillStyle = "#4d5563";
          bctx.fillRect(0, hy + 1, 128, 2);
          for (let r = 8; r < 128; r += 20) {
            bctx.fillStyle = "#818996";
            bctx.fillRect(r, hy + Math.floor(hh * 0.4), 3, 3);
          }
        }
      }
      ownedBarrelTex = new THREE.CanvasTexture(bc);
      ownedBarrelTex.colorSpace = THREE.SRGBColorSpace;
      ownedBarrelTex.wrapS = THREE.RepeatWrapping;
    }
    const barrelTex: THREE.Texture = ownedBarrelTex ?? this.woodPlankTexture;
    const caskProfile = [
      new THREE.Vector2(0.0, -0.36),
      new THREE.Vector2(0.24, -0.36),
      new THREE.Vector2(0.27, -0.31),
      new THREE.Vector2(0.32, -0.14),
      new THREE.Vector2(0.335, 0.0),
      new THREE.Vector2(0.32, 0.14),
      new THREE.Vector2(0.27, 0.31),
      new THREE.Vector2(0.24, 0.36),
      new THREE.Vector2(0.0, 0.36),
    ];
    const caskGeo = new THREE.LatheGeometry(caskProfile, 12);
    const crateMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: crateTex,
      roughness: 0.85,
      metalness: 0.08,
    });
    const caskMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: barrelTex,
      roughness: 0.78,
      metalness: 0.16,
    });

    const waterfalls = world.findWaterfallAnchors([]);
    const maxClusters = Math.min(4, landmarks.length);
    const dummy = new THREE.Object3D();
    const crateMatrices: THREE.Matrix4[] = [];
    const caskMatrices: THREE.Matrix4[] = [];

    // Skip index 0 on emerald_spire so foreground Title Screen watchtower pad stays uncluttered
    const startIdx = world.theme === "emerald_spire" && landmarks.length > 1 ? 1 : 0;
    for (let i = startIdx; i < maxClusters; i++) {
      const lm = landmarks[i];
      if (!lm) continue;
      const baseAngle = rng() * Math.PI * 2;
      for (let k = 0; k < 3; k++) {
        const a = baseAngle + k * 0.75;
        const dist = 2.0 + (k === 1 ? 0.5 : 0.1);
        const px = lm.pos.x + Math.cos(a) * dist;
        const pz = lm.pos.z + Math.sin(a) * dist;
        const sy = world.getSurfaceY(px, pz);
        if (sy === null || sy <= waterLevel + 1.0) continue;
        if (Math.abs(sy - lm.pos.y) > 0.75) continue;
        // S2-04: Strictly reject sheer cliff edges & waterfall rims so crates never overhang open air
        if (world.sampleNormal(px, sy, pz).y < 0.84) continue;
        let allCornersSolid = true;
        for (const [ox, oz] of [[-0.48, -0.48], [0.48, -0.48], [-0.48, 0.48], [0.48, 0.48]] as const) {
          const cy = world.getSurfaceY(px + ox, pz + oz);
          if (cy === null || Math.abs(cy - sy) > 0.42) {
            allCornersSolid = false;
            break;
          }
        }
        if (!allCornersSolid) continue;
        if (waterfalls.some((wf) => Math.hypot(px - wf.top.x, pz - wf.top.z) < 4.5)) continue;
        dummy.position.set(px, sy + (k === 2 ? 0.34 : 0.28), pz);
        dummy.rotation.set(0, rng() * Math.PI, 0);
        const s = 0.85 + rng() * 0.25;
        dummy.scale.set(s, s, s);
        dummy.updateMatrix();
        if (k === 2) {
          caskMatrices.push(dummy.matrix.clone());
        } else {
          crateMatrices.push(dummy.matrix.clone());
        }
      }
    }

    if (crateMatrices.length > 0) {
      const crates = new THREE.Mesh(
        bakeMatricesIntoSingleGeometry(crateGeo, crateMatrices),
        crateMat,
      );
      crates.name = "siege_supply_crates";
      crates.castShadow = true;
      crates.receiveShadow = true;
      this.sceneryGroup.add(crates);
    } else {
      crateGeo.dispose();
      crateMat.dispose();
      ownedCrateTex?.dispose();
    }
    if (caskMatrices.length > 0) {
      const casks = new THREE.InstancedMesh(caskGeo, caskMat, caskMatrices.length);
      casks.name = "siege_supply_casks";
      casks.castShadow = true;
      casks.receiveShadow = true;
      caskMatrices.forEach((m, idx) => casks.setMatrixAt(idx, m));
      casks.instanceMatrix.needsUpdate = true;
      this.sceneryGroup.add(casks);
    } else {
      caskGeo.dispose();
      caskMat.dispose();
      ownedBarrelTex?.dispose();
    }
  }

  private buildBiomeHeroCenterpiece(
    world: SdfWorld,
    avoidPoints: readonly Vec3[],
  ): void {
    const heroKind: PropLandmarkKind =
      world.theme === "emerald_spire"
        ? "siege_windmill"
        : world.theme === "canyon_arch"
          ? "canyon_bastion_gate"
          : world.theme === "twin_pillars"
            ? "sanctuary_obelisk"
            : "citadel_brazier_bastion";

    // Pick highest wide flat plateau clear of spawns for the biome signature centerpiece
    const step = world.mapScale === "grand" ? 3.5 : 1.5;
    const margin = world.mapScale === "grand" ? 10.0 : 6.0;
    const focalU =
      world.theme === "emerald_spire"
        ? 0.42
        : world.theme === "canyon_arch"
          ? 0.36
          : world.theme === "twin_pillars"
            ? 0.22
            : 0.28;
    const focalV =
      world.theme === "emerald_spire"
        ? 0.08
        : world.theme === "canyon_arch"
          ? 0.24
          : world.theme === "twin_pillars"
            ? 0.22
            : 0.22;
    const halfSpan = world.worldWidth * 0.44;
    const focalX = world.centerX + focalU * halfSpan;
    const focalZ = world.centerZ + focalV * halfSpan;

    let bestPos: Vec3 | null = null;
    const searchBest = (
      minElev: number,
      minNormalY: number,
      footR: number,
      maxDrop: number,
      minRingNormalY: number,
      minAvoidDist: number,
    ): Vec3 | null => {
      let found: Vec3 | null = null;
      let bestScore = -Infinity;
      for (let x = margin; x <= world.worldWidth - margin; x += step) {
        for (let z = margin; z <= world.worldDepth - margin; z += step) {
          const sy = world.getSurfaceY(x, z);
          if (sy === null || sy < minElev) continue;
          const n = world.sampleNormal(x, sy, z);
          if (n.y < minNormalY) continue;
          if (
            world.theme === "mountain_spine" &&
            sy > world.worldHeight * 0.62 &&
            Math.hypot(x - world.centerX, z - world.centerZ) <
              (world.mapScale === "grand" ? 11.0 : 5.5)
          ) {
            continue;
          }
          // S2-01/S2-04: strict 8-point flat cliff-setback footing matched to actual scaled plinth radius
          const footing = hasStrictLandmarkFooting(
            world,
            { x, y: sy, z },
            footR,
            maxDrop,
            minRingNormalY,
          );
          if (!footing.supported) continue;
          const clearAvoid = avoidPoints.every(
            (av) => Math.hypot(x - av.x, z - av.z) >= minAvoidDist,
          );
          if (!clearAvoid) continue;
          const score =
            sy * (world.theme === "canyon_arch" ? 2.2 : 1.1) +
            n.y * 4.0 -
            Math.hypot(x - focalX, z - focalZ) * 0.42 -
            Math.hypot(x - world.centerX, z - world.centerZ) * 0.16;
          if (score > bestScore) {
            bestScore = score;
            found = { x, y: sy, z };
          }
        }
      }
      return found;
    };
    const tier1MinElev =
      world.theme === "canyon_arch"
        ? world.worldHeight * 0.46
        : world.theme === "emerald_spire"
          ? world.worldHeight * 0.36
          : world.worldHeight * 0.28;
    const isBastionHero =
      heroKind === "citadel_brazier_bastion" || heroKind === "canyon_bastion_gate";
    const minFootR = isBastionHero ? 2.35 : 1.9;
    bestPos =
      searchBest(tier1MinElev, 0.8, minFootR, 0.55, 0.66, 6.2) ??
      searchBest(world.worldHeight * 0.22, 0.76, minFootR, 0.68, 0.62, 5.0) ??
      searchBest(world.worldHeight * 0.14, 0.72, minFootR, 0.78, 0.6, 4.0) ??
      searchBest(
        world.worldHeight * 0.12,
        0.68,
        Math.max(2.1, minFootR - 0.15),
        0.85,
        0.58,
        3.2,
      );
    if (!bestPos) return;
    this.heroCenterpiecePos = { ...bestPos };

    const group = new THREE.Group();
    group.name = `biome_hero_${heroKind}`;
    group.position.set(bestPos.x, bestPos.y - 0.14, bestPos.z);
    const heroScale =
      heroKind === "siege_windmill" || heroKind === "sanctuary_obelisk"
        ? 1.28
        : heroKind === "canyon_bastion_gate"
          ? 1.22
          : 1.18;
    group.scale.setScalar(heroScale);
    let heroYaw =
      heroKind === "siege_windmill"
        ? Math.PI * 0.25
        : Math.atan2(world.centerX - bestPos.x, world.centerZ - bestPos.z);
    if (heroKind === "canyon_bastion_gate") {
      // S2-02: Face doorway toward lowest-occlusion open plaza approach clear of rising ridges and hazards
      const baseYaw = Math.atan2(world.centerX - bestPos.x, world.centerZ - bestPos.z);
      let chosenYaw = baseYaw;
      let lowestOcc = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 8; i++) {
        const ang = baseYaw + (i * Math.PI) / 4;
        const fx = Math.sin(ang);
        const fz = Math.cos(ang);
        let maxAbove = -99;
        let terrainOk = true;
        for (const dist of [2.5, 4.5, 6.5] as const) {
          const sx = bestPos.x + fx * dist;
          const sz = bestPos.z + fz * dist;
          const sy = world.getSurfaceY(sx, sz);
          if (sy === null) {
            terrainOk = false;
            maxAbove = Math.max(maxAbove, 2.0);
          } else {
            maxAbove = Math.max(maxAbove, sy - bestPos.y);
            if (sy > bestPos.y + 0.55) terrainOk = false;
          }
        }
        const ax = bestPos.x + fx * 4.5;
        const az = bestPos.z + fz * 4.5;
        const clearHaz = avoidPoints.every(
          (av) => Math.hypot(ax - av.x, az - av.z) >= 3.2,
        );
        if (terrainOk && clearHaz) {
          chosenYaw = ang;
          break;
        }
        if (maxAbove < lowestOcc) {
          lowestOcc = maxAbove;
          chosenYaw = ang;
        }
      }
      heroYaw = chosenYaw;
    }
    group.rotation.y = heroYaw;
    this.heroCenterpieceYaw = heroYaw;

    const bodyGroup = new THREE.Group();
    bodyGroup.name = "hero_centerpiece_body";
    group.add(bodyGroup);

    const hasGlb = heroKind === "siege_windmill" || heroKind === "sanctuary_obelisk";
    const cached = hasGlb ? getCachedPropModel(heroKind) : null;
    if (cached) {
      bodyGroup.add(cached);
    } else {
      if (hasGlb) {
        loadLandmarkGlbIntoGroup(
          heroKind,
          bodyGroup,
          () => group.parent === this.sceneryGroup,
        );
      }
      if (heroKind === "canyon_bastion_gate") {
        // S2-03: Sculpted zero-BoxGeometry crenellated Redrock Siege Gatehouse matching citadel_brazier_bastion craft
        const redStoneMat = new THREE.MeshStandardMaterial({
          color: 0xb85e3c,
          map: this.rockPaintTexture,
          roughness: 0.9,
          metalness: 0.0,
          flatShading: true,
        });
        const trimOchreMat = new THREE.MeshStandardMaterial({
          color: 0x9c4d32,
          map: this.rockPaintTexture,
          roughness: 0.88,
          metalness: 0.0,
          flatShading: true,
        });
        const sandstoneMat = new THREE.MeshStandardMaterial({
          color: 0xd4a47a,
          map: this.rockPaintTexture,
          roughness: 0.88,
          metalness: 0.0,
          flatShading: true,
        });
        const timberMat = new THREE.MeshStandardMaterial({
          color: 0x6e472a,
          map: this.woodPlankTexture,
          roughness: 0.86,
          metalness: 0.0,
        });
        const ironMat = new THREE.MeshStandardMaterial({
          color: 0x2f343c,
          roughness: 0.48,
          metalness: 0.8,
          flatShading: true,
        });
        const recessDarkMat = new THREE.MeshStandardMaterial({
          color: 0x1a1513,
          roughness: 0.96,
          metalness: 0.0,
        });
        const coalMat = new THREE.MeshStandardMaterial({
          color: 0x1e1715,
          emissive: 0xd9480f,
          emissiveIntensity: 0.72,
          roughness: 0.94,
          metalness: 0.0,
          flatShading: true,
        });

        // Stepped battered redrock stone plinth
        const plinthStep = new THREE.Mesh(
          new THREE.CylinderGeometry(1.62, 1.98, 0.72, 8),
          trimOchreMat,
        );
        plinthStep.position.y = 0.36;
        plinthStep.castShadow = true;
        plinthStep.receiveShadow = true;

        // Faceted octagonal masonry shaft
        const baseTower = new THREE.Mesh(
          new THREE.CylinderGeometry(1.38, 1.6, 2.38, 8),
          redStoneMat,
        );
        baseTower.position.y = 1.9;
        baseTower.castShadow = true;
        baseTower.receiveShadow = true;

        // 8 protruding vertical ashlar corner pilasters + 8 projecting timber corbels + 8 beveled crenellation merlons
        const pilasterGeo = createBeveledPlankGeometry(0.28, 2.42, 0.24, 0.035);
        const corbelGeo = createBeveledPlankGeometry(0.2, 0.34, 0.42, 0.025);
        const merlonGeo = createBeveledPlankGeometry(0.46, 0.56, 0.34, 0.04);
        for (let m = 0; m < 8; m++) {
          const ang = (m / 8) * Math.PI * 2 + Math.PI / 8;
          const pilaster = new THREE.Mesh(pilasterGeo, trimOchreMat);
          pilaster.position.set(Math.sin(ang) * 1.44, 1.92, Math.cos(ang) * 1.44);
          pilaster.rotation.y = ang;
          pilaster.castShadow = true;
          pilaster.receiveShadow = true;
          bodyGroup.add(pilaster);

          const corbel = new THREE.Mesh(corbelGeo, timberMat);
          corbel.position.set(Math.sin(ang) * 1.42, 2.98, Math.cos(ang) * 1.42);
          corbel.rotation.y = ang;
          corbel.castShadow = true;
          bodyGroup.add(corbel);

          const mAng = (m / 8) * Math.PI * 2;
          const merlon = new THREE.Mesh(merlonGeo, sandstoneMat);
          merlon.position.set(Math.sin(mAng) * 1.5, 3.74, Math.cos(mAng) * 1.5);
          merlon.rotation.y = mAng;
          merlon.castShadow = true;
          merlon.receiveShadow = true;
          bodyGroup.add(merlon);
        }

        // Corbeled upper battlement collar & recessed timber floor deck
        const collar = new THREE.Mesh(
          new THREE.CylinderGeometry(1.7, 1.44, 0.36, 8),
          trimOchreMat,
        );
        collar.position.y = 3.24;
        collar.castShadow = true;
        collar.receiveShadow = true;
        const deck = new THREE.Mesh(
          new THREE.CylinderGeometry(1.42, 1.38, 0.14, 8),
          timberMat,
        );
        deck.position.y = 3.44;
        deck.receiveShadow = true;

        // Twin bolted forged-iron reinforcing bands
        for (const bandY of [1.28, 2.52]) {
          const ironBand = new THREE.Mesh(
            new THREE.TorusGeometry(bandY > 2 ? 1.43 : 1.54, 0.065, 6, 16),
            ironMat,
          );
          ironBand.rotation.x = Math.PI * 0.5;
          ironBand.position.y = bandY;
          bodyGroup.add(ironBand);
        }

        // Outward-facing recessed arched wooden siege gate (+Z face)
        const gateJambGeo = createBeveledPlankGeometry(0.24, 1.42, 0.36, 0.03);
        const leftJamb = new THREE.Mesh(gateJambGeo, sandstoneMat);
        leftJamb.position.set(-0.56, 0.72, 1.52);
        leftJamb.castShadow = true;
        const rightJamb = new THREE.Mesh(gateJambGeo, sandstoneMat);
        rightJamb.position.set(0.56, 0.72, 1.52);
        rightJamb.castShadow = true;

        const archOuter = new THREE.Mesh(
          new THREE.TorusGeometry(0.56, 0.15, 6, 12, Math.PI),
          sandstoneMat,
        );
        archOuter.position.set(0, 1.36, 1.56);
        archOuter.castShadow = true;
        const archKeystone = new THREE.Mesh(
          createBeveledPlankGeometry(0.26, 0.32, 0.34, 0.03),
          sandstoneMat,
        );
        archKeystone.position.set(0, 1.94, 1.58);
        archKeystone.castShadow = true;

        const oakDoor = new THREE.Mesh(
          createBeveledPlankGeometry(0.98, 1.48, 0.16, 0.03),
          timberMat,
        );
        oakDoor.position.set(0, 0.76, 1.46);
        oakDoor.castShadow = true;
        oakDoor.receiveShadow = true;
        const doorSeam = new THREE.Mesh(
          createBeveledPlankGeometry(0.06, 1.44, 0.2, 0.01),
          ironMat,
        );
        doorSeam.position.set(0, 0.76, 1.48);
        const hingeGeo = createBeveledPlankGeometry(0.88, 0.09, 0.22, 0.015);
        for (const hy of [0.42, 1.12]) {
          const hinge = new THREE.Mesh(hingeGeo, ironMat);
          hinge.position.set(0, hy, 1.47);
          bodyGroup.add(hinge);
        }

        // 4 recessed dark arrow-slit embrasure windows with chamfered sandstone sills
        const slitGeo = createBeveledPlankGeometry(0.18, 0.62, 0.12, 0.015);
        const sillGeo = createBeveledPlankGeometry(0.32, 0.1, 0.22, 0.02);
        for (const wAng of [Math.PI * 0.5, -Math.PI * 0.5, Math.PI * 0.75, -Math.PI * 0.75]) {
          const slit = new THREE.Mesh(slitGeo, recessDarkMat);
          slit.position.set(Math.sin(wAng) * 1.46, 2.08, Math.cos(wAng) * 1.46);
          slit.rotation.y = wAng;
          const sill = new THREE.Mesh(sillGeo, sandstoneMat);
          sill.position.set(Math.sin(wAng) * 1.49, 1.74, Math.cos(wAng) * 1.49);
          sill.rotation.y = wAng;
          bodyGroup.add(slit, sill);
        }

        // Cross-braced timber siege crane truss on top deck
        const cranePost = new THREE.Mesh(
          new THREE.CylinderGeometry(0.12, 0.15, 2.25, 7),
          timberMat,
        );
        cranePost.position.set(0.92, 4.48, 0.22);
        cranePost.castShadow = true;
        const craneArm = new THREE.Mesh(
          createBeveledPlankGeometry(2.38, 0.18, 0.18, 0.025),
          timberMat,
        );
        craneArm.position.set(1.72, 5.38, 0.22);
        craneArm.rotation.z = 0.14;
        craneArm.castShadow = true;
        const craneStrut = new THREE.Mesh(
          createBeveledPlankGeometry(1.42, 0.12, 0.12, 0.02),
          timberMat,
        );
        craneStrut.position.set(1.42, 4.86, 0.22);
        craneStrut.rotation.z = 0.72;
        craneStrut.castShadow = true;
        const rope = new THREE.Mesh(
          new THREE.CylinderGeometry(0.028, 0.028, 1.55, 5),
          new THREE.MeshStandardMaterial({ color: 0xc4a472, roughness: 0.96, metalness: 0.0 }),
        );
        rope.position.set(2.58, 4.58, 0.22);
        const hook = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.032, 6, 10, Math.PI * 1.4), ironMat);
        hook.position.set(2.58, 3.74, 0.22);
        hook.rotation.z = Math.PI * 0.7;

        // Parapet ember brazier bowl opposite the crane
        const bowlProf = [
          new THREE.Vector2(0.02, 0.0),
          new THREE.Vector2(0.24, 0.0),
          new THREE.Vector2(0.46, 0.22),
          new THREE.Vector2(0.5, 0.36),
          new THREE.Vector2(0.42, 0.36),
          new THREE.Vector2(0.34, 0.18),
          new THREE.Vector2(0.02, 0.14),
        ];
        const brazier = new THREE.Mesh(new THREE.LatheGeometry(bowlProf, 10), ironMat);
        brazier.position.set(-0.78, 3.48, 0.62);
        brazier.castShadow = true;
        const ember = new THREE.Mesh(new THREE.DodecahedronGeometry(0.24, 0), coalMat);
        ember.position.set(-0.78, 3.72, 0.62);
        ember.scale.set(1.2, 0.65, 1.2);

        // Textured heraldic canyon banner (zero flat untextured orange flag!)
        const pennantTex = this.getOrCreateHeraldicPennantTexture("ridge_raiders", 0xe68a2e);
        const flagPole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.068, 2.5, 6), timberMat);
        flagPole.position.set(-0.96, 4.65, -0.35);
        flagPole.castShadow = true;
        const flagCloth = new THREE.Mesh(
          createSwallowtailClothGeometry(1.42, 0.68, 6),
          new THREE.MeshStandardMaterial({
            color: 0xe68a2e,
            map: pennantTex,
            roughness: 0.9,
            metalness: 0.0,
            side: THREE.DoubleSide,
          }),
        );
        flagCloth.position.set(-0.96, 5.52, -0.35);
        flagCloth.castShadow = true;

        bodyGroup.add(
          plinthStep,
          baseTower,
          collar,
          deck,
          leftJamb,
          rightJamb,
          archOuter,
          archKeystone,
          oakDoor,
          doorSeam,
          cranePost,
          craneArm,
          craneStrut,
          rope,
          hook,
          brazier,
          ember,
          flagPole,
          flagCloth,
        );
      } else if (heroKind === "citadel_brazier_bastion") {
        // S2-01: Sculpted octagonal alpine granite battlement bastion + riveted iron rings + open hammered-iron cauldron
        const graniteMat = new THREE.MeshStandardMaterial({
          color: 0x7a8594,
          map: this.rockPaintTexture,
          roughness: 0.9,
          metalness: 0.0,
          flatShading: true,
        });
        const trimStoneMat = new THREE.MeshStandardMaterial({
          color: 0x9aa4b2,
          map: this.rockPaintTexture,
          roughness: 0.86,
          metalness: 0.0,
          flatShading: true,
        });
        const ironMat = new THREE.MeshStandardMaterial({
          color: 0x2d323a,
          roughness: 0.48,
          metalness: 0.82,
          flatShading: true,
        });
        const coalMat = new THREE.MeshStandardMaterial({
          color: 0x1c1716,
          emissive: 0xd9480f,
          emissiveIntensity: 0.68,
          roughness: 0.95,
          metalness: 0.0,
          flatShading: true,
        });

        const basePlinth = new THREE.Mesh(new THREE.CylinderGeometry(1.52, 1.84, 0.72, 8), trimStoneMat);
        basePlinth.position.y = 0.36;
        basePlinth.castShadow = true;
        basePlinth.receiveShadow = true;

        const body = new THREE.Mesh(new THREE.CylinderGeometry(1.26, 1.48, 2.55, 8), graniteMat);
        body.position.y = 1.92;
        body.castShadow = true;
        body.receiveShadow = true;

        const collar = new THREE.Mesh(new THREE.CylinderGeometry(1.58, 1.32, 0.42, 8), trimStoneMat);
        collar.position.y = 3.36;
        collar.castShadow = true;
        collar.receiveShadow = true;

        // 8 beveled stone crenellation merlons around parapet crown
        const merlonGeo = createBeveledPlankGeometry(0.46, 0.56, 0.34, 0.04);
        for (let m = 0; m < 8; m++) {
          const ang = (m / 8) * Math.PI * 2;
          const merlon = new THREE.Mesh(merlonGeo, trimStoneMat);
          merlon.position.set(Math.sin(ang) * 1.42, 3.82, Math.cos(ang) * 1.42);
          merlon.rotation.y = ang;
          merlon.castShadow = true;
          merlon.receiveShadow = true;
          bodyGroup.add(merlon);
        }

        // 4 vertical beveled trim-stone pilasters for masonry relief (S3-03)
        const bPilasterGeo = createBeveledPlankGeometry(0.28, 2.55, 0.22, 0.035);
        for (let p = 0; p < 4; p++) {
          const ang = (p / 4) * Math.PI * 2 + Math.PI / 4;
          const pil = new THREE.Mesh(bPilasterGeo, trimStoneMat);
          pil.position.set(Math.sin(ang) * 1.34, 1.92, Math.cos(ang) * 1.34);
          pil.rotation.y = ang;
          pil.castShadow = true;
          pil.receiveShadow = true;
          bodyGroup.add(pil);
        }

        // Riveted forged-iron reinforcing bands
        for (const bandY of [1.25, 2.55]) {
          const band = new THREE.Mesh(new THREE.TorusGeometry(bandY > 2 ? 1.35 : 1.44, 0.065, 6, 16), ironMat);
          band.rotation.x = Math.PI * 0.5;
          band.position.y = bandY;
          bodyGroup.add(band);
        }

        // Open fluted hammered-iron fire cauldron bowl via LatheGeometry
        const bowlProfile = [
          new THREE.Vector2(0.02, 0.0),
          new THREE.Vector2(0.46, 0.0),
          new THREE.Vector2(0.86, 0.28),
          new THREE.Vector2(1.06, 0.68),
          new THREE.Vector2(1.14, 0.84),
          new THREE.Vector2(0.96, 0.84),
          new THREE.Vector2(0.76, 0.38),
          new THREE.Vector2(0.02, 0.28),
        ];
        const cauldron = new THREE.Mesh(new THREE.LatheGeometry(bowlProfile, 12), ironMat);
        cauldron.position.y = 3.55;
        cauldron.castShadow = true;
        cauldron.receiveShadow = true;

        // Glowing charred coal ember bed nestled inside the bowl
        const coalGeo = new THREE.DodecahedronGeometry(0.24, 0);
        for (let c = 0; c < 7; c++) {
          const ang = (c / 7) * Math.PI * 2;
          const r = c === 0 ? 0 : 0.42;
          const coal = new THREE.Mesh(coalGeo, coalMat);
          coal.position.set(Math.cos(ang) * r, 4.18 + (c === 0 ? 0.14 : 0.04), Math.sin(ang) * r);
          coal.scale.set(1.25, 0.72, 1.15);
          bodyGroup.add(coal);
        }

        bodyGroup.add(basePlinth, body, collar, cauldron);
      } else {
        // Sculpted immediate placeholder inside bodyGroup until lazy GLB resolves
        const baseMat = new THREE.MeshStandardMaterial({
          color: world.theme === "twin_pillars" ? 0xc6c0ae : 0x9b9282,
          map: this.rockPaintTexture,
          roughness: 0.9,
          metalness: 0.0,
        });
        const towerBase = new THREE.Mesh(
          new THREE.CylinderGeometry(1.15, 1.5, 3.6, 8),
          baseMat,
        );
        towerBase.position.y = 1.8;
        towerBase.castShadow = true;
        towerBase.receiveShadow = true;
        bodyGroup.add(towerBase);
      }
    }

    // S2-01/S2-04: Footprint-matched biome stone foundation skirt anchored deep into terrain slopes
    const isBastionPlinth =
      heroKind === "citadel_brazier_bastion" || heroKind === "canyon_bastion_gate";
    const heroPlinthHex: Record<ThemeId, number> = {
      emerald_spire: 0x9c8e7c,
      canyon_arch: 0xa45c3c,
      twin_pillars: 0x7b8594,
      mountain_spine: 0x707b8b,
    };
    const plinth = new THREE.Mesh(
      this.getOrCreateSharedGeo(
        isBastionPlinth ? "hero_foundation_plinth_bastion" : "hero_foundation_plinth_tower",
        () =>
          isBastionPlinth
            ? new THREE.CylinderGeometry(1.8, 1.96, 2.04, 8)
            : new THREE.CylinderGeometry(1.38, 1.72, 1.55, 8),
      ),
      this.getOrCreateSharedMat(`hero_foundation_plinth_${world.theme}`, () =>
        new THREE.MeshStandardMaterial({
          color: heroPlinthHex[world.theme],
          map: this.rockPaintTexture,
          roughness: 0.92,
          metalness: 0.0,
          flatShading: true,
        }),
      ),
    );
    plinth.name = "hero_foundation_plinth";
    plinth.position.y = isBastionPlinth ? -0.98 : -0.74;
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    group.add(plinth);

    // Biome-specific live animated attachments (siblings on group, preserved after GLB swap!)
    if (heroKind === "siege_windmill") {
      const rotor = new THREE.Group();
      rotor.name = "windmill_sail_rotor";
      rotor.position.set(0, 4.48, 1.58);
      const sparMat = new THREE.MeshStandardMaterial({ color: 0x5c3c22, map: this.woodPlankTexture, roughness: 0.88, metalness: 0.0 });
      const hubIronMat = new THREE.MeshStandardMaterial({ color: 0x2e333b, roughness: 0.48, metalness: 0.82 });

      // Procedural wooden-lattice + stitched sun-bleached linen sail texture (guarded for Node Vitest!)
      let ownedSailTex: THREE.CanvasTexture | null = null;
      if (typeof document !== "undefined") {
        const sc = document.createElement("canvas");
        sc.width = 256;
        sc.height = 512;
        const sctx = sc.getContext("2d");
        if (sctx) {
          // Warm woven cream linen backing
          sctx.fillStyle = "#e6d6b5";
          sctx.fillRect(0, 0, 256, 512);
          sctx.fillStyle = "rgba(148, 122, 82, 0.14)";
          for (let y = 0; y < 512; y += 8) sctx.fillRect(0, y, 256, 2);
          for (let x = 0; x < 256; x += 10) sctx.fillRect(x, 0, 2, 512);
          // Subtle sunlit weathering toward bottom edge
          sctx.fillStyle = "rgba(124, 92, 52, 0.14)";
          sctx.fillRect(0, 440, 256, 72);
          // Stitched vertical cloth panel seams
          sctx.strokeStyle = "rgba(102, 74, 42, 0.42)";
          sctx.lineWidth = 3;
          sctx.setLineDash([8, 6]);
          for (const vx of [86, 170]) {
            sctx.beginPath();
            sctx.moveTo(vx, 0);
            sctx.lineTo(vx, 512);
            sctx.stroke();
          }
          sctx.setLineDash([]);
          // Dark oak perimeter lattice rails + 6 horizontal battens + 2 vertical muntins
          sctx.fillStyle = "#5c3c22";
          sctx.fillRect(0, 0, 256, 18);
          sctx.fillRect(0, 494, 256, 18);
          sctx.fillRect(0, 0, 16, 512);
          sctx.fillRect(240, 0, 16, 512);
          for (const vx of [82, 166]) sctx.fillRect(vx, 0, 10, 512);
          for (let b = 1; b <= 6; b++) {
            const by = Math.round((b / 7) * 512) - 6;
            sctx.fillRect(0, by, 256, 12);
            // Iron lashing knots at intersections
            sctx.fillStyle = "#2b2f36";
            for (const lx of [8, 87, 171, 248]) {
              sctx.fillRect(lx - 5, by + 1, 10, 10);
            }
            sctx.fillStyle = "#5c3c22";
          }
        }
        ownedSailTex = new THREE.CanvasTexture(sc);
        ownedSailTex.colorSpace = THREE.SRGBColorSpace;
      }
      const canvasMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: ownedSailTex ?? this.woodPlankTexture,
        roughness: 0.92,
        metalness: 0.0,
        side: THREE.DoubleSide,
      });

      // 3D wooden hub boss + forged-iron center axle cap
      const hubBoss = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.36, 0.38, 10), sparMat);
      hubBoss.rotation.x = Math.PI * 0.5;
      hubBoss.castShadow = true;
      const hubCap = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.46, 8), hubIronMat);
      hubCap.rotation.x = Math.PI * 0.5;
      rotor.add(hubBoss, hubCap);

      const sparGeo = createBeveledPlankGeometry(0.14, 2.2, 0.14, 0.02);
      const outerRailGeo = createBeveledPlankGeometry(0.08, 1.62, 0.08, 0.015);
      const battenGeo = createBeveledPlankGeometry(0.78, 0.075, 0.085, 0.012);
      const sailGeo = new THREE.PlaneGeometry(0.74, 1.58);
      for (let b = 0; b < 4; b++) {
        const blade = new THREE.Group();
        blade.rotation.z = (b * Math.PI) / 2;
        const spar = new THREE.Mesh(sparGeo, sparMat);
        spar.position.y = 1.1;
        spar.castShadow = true;
        const outerRail = new THREE.Mesh(outerRailGeo, sparMat);
        outerRail.position.set(0.77, 1.26, 0.05);
        outerRail.castShadow = true;
        const cloth = new THREE.Mesh(sailGeo, canvasMat);
        cloth.position.set(0.4, 1.26, 0.04);
        cloth.castShadow = true;
        blade.add(spar, outerRail, cloth);
        for (let r = 0; r < 4; r++) {
          const batten = new THREE.Mesh(battenGeo, sparMat);
          batten.position.set(0.4, 0.58 + r * 0.4, 0.07);
          blade.add(batten);
        }
        rotor.add(blade);
      }
      group.add(rotor);
      this.windmillRotors.push({ group: rotor, phase: bestPos.x * 0.21 });

      // Warm flickering glow halo nestled inside the Windmill's balcony iron lantern + doorway light pool
      const hearthHalo = this.createGlowHaloSprite(0xffb44c, 1.24, 0.24);
      hearthHalo.name = "windmill_hearth_halo";
      hearthHalo.position.set(0.0, 2.74, 1.62);
      const hearthPool = new THREE.Mesh(
        new THREE.CircleGeometry(1.55, 18),
        new THREE.MeshBasicMaterial({
          map: this.glowTexture,
          color: 0xffb852,
          transparent: true,
          opacity: 0.22,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
        }),
      );
      hearthPool.name = "windmill_hearth_pool";
      hearthPool.rotation.x = -Math.PI * 0.5;
      hearthPool.position.set(0.0, 0.06, 1.65);
      group.add(hearthHalo, hearthPool);
      this.windmillHearths.push({
        halo: hearthHalo,
        pool: hearthPool,
        phase: bestPos.z * 0.31,
      });

      // Soft cozy Ghibli cottage chimney wood-smoke wisps rising gently from the Siege Windmill roof peak
      for (let wi = 0; wi < 4; wi++) {
        const smokeMat = new THREE.SpriteMaterial({
          map: this.glowTexture,
          color: 0xe6dfd6,
          transparent: true,
          opacity: 0.18,
          depthWrite: false,
        });
        const wisp = new THREE.Sprite(smokeMat);
        wisp.name = `windmill_chimney_smoke_${wi}`;
        wisp.position.set(0.0, 6.22, -0.18);
        wisp.scale.set(0.7, 0.7, 1);
        wisp.renderOrder = 3;
        group.add(wisp);
        this.windmillSmokeWisps.push({
          sprite: wisp,
          baseX: 0.0,
          baseY: 6.22,
          baseZ: -0.18,
          cosInvYaw: Math.cos(heroYaw),
          sinInvYaw: Math.sin(heroYaw),
          phase: wi / 4 + ((bestPos.x * 0.17) % 1),
        });
      }
    } else if (heroKind === "sanctuary_obelisk") {
      const isCanyon = this.activeTheme === "canyon_arch";
      const crownHex = isCanyon ? 0xffb84c : 0x38f2ff;
      const ringHex = isCanyon ? 0xf59e0b : 0x28c7c2;
      const baseY = 4.95;

      const crystalMat = new THREE.MeshStandardMaterial({
        color: crownHex,
        emissive: crownHex,
        emissiveIntensity: 1.15,
        roughness: 0.22,
        metalness: 0.18,
      });
      const crystal = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.42, 0),
        crystalMat,
      );
      crystal.name = "obelisk_crown_crystal";
      crystal.position.y = baseY;
      crystal.scale.set(0.76, 1.48, 0.76);

      const ringMat = new THREE.MeshStandardMaterial({
        color: 0xd9a84e,
        emissive: ringHex,
        emissiveIntensity: 0.55,
        roughness: 0.34,
        metalness: 0.82,
      });
      const outerRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.96, 0.048, 8, 28),
        ringMat,
      );
      outerRing.name = "obelisk_gyro_outer";
      outerRing.position.y = baseY;
      outerRing.rotation.set(0.58, 0, 0.32);

      const innerRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.68, 0.036, 8, 24),
        ringMat,
      );
      innerRing.name = "obelisk_gyro_inner";
      innerRing.position.y = baseY;
      innerRing.rotation.set(-0.74, 0, 0.48);

      const runeHalo = this.createGlowHaloSprite(crownHex, 1.68, 0.28);
      runeHalo.name = "obelisk_crown_halo";
      runeHalo.position.y = baseY;

      group.add(crystal, outerRing, innerRing, runeHalo);
      this.obeliskCrowns.push({
        crystal,
        mat: crystalMat,
        outerRing,
        innerRing,
        halo: runeHalo,
        baseY,
        phase: bestPos.x * 0.27,
      });
    } else if (heroKind === "citadel_brazier_bastion") {
      // S2-01: Custom GLSL multi-tongue flickering fire shader on 3 crossed flame cards (zero flat orange cone!)
      const fireTimeUniform = { value: 0 };
      this.fireUniforms.push(fireTimeUniform);
      const fireMat = new THREE.ShaderMaterial({
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform float uTime;
          varying vec2 vUv;
          float fHash(vec2 p) {
            return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
          }
          float fNoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(fHash(i), fHash(i + vec2(1.0, 0.0)), f.x),
              mix(fHash(i + vec2(0.0, 1.0)), fHash(i + vec2(1.0, 1.0)), f.x),
              f.y
            );
          }
          void main() {
            vec2 q = vec2((vUv.x - 0.5) * 2.0, vUv.y);
            float n = fNoise(vec2(q.x * 3.8, q.y * 4.2 - uTime * 5.2)) * 0.65
                    + fNoise(vec2(q.x * 7.5 + 2.1, q.y * 8.0 - uTime * 8.4)) * 0.35;
            float sway = (n - 0.5) * 0.42 * smoothstep(0.05, 0.9, q.y);
            float width = mix(0.82, 0.08, pow(max(1e-4, q.y), 0.72));
            float dist = abs(q.x + sway) / max(0.05, width);
            float shape = (1.0 - smoothstep(0.28, 1.0, dist)) * smoothstep(0.0, 0.16, q.y) * (1.0 - smoothstep(0.55, 1.0, q.y));
            float intensity = shape * (0.72 + n * 0.55);
            if (intensity < 0.04) discard;
            vec3 core = vec3(1.0, 0.84, 0.34);
            vec3 mid = vec3(1.0, 0.42, 0.06);
            vec3 tip = vec3(0.76, 0.10, 0.03);
            vec3 col = mix(tip, mid, smoothstep(0.18, 0.55, intensity));
            col = mix(col, core, smoothstep(0.58, 0.92, intensity) * (1.0 - q.y * 0.6));
            gl_FragColor = vec4(col * 1.12, clamp(intensity, 0.0, 0.95));
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }
        `,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: { uTime: fireTimeUniform },
      });
      fireMat.userData.excludeFromGtao = true;

      const flameGroup = new THREE.Group();
      flameGroup.name = "brazier_fire_plume";
      flameGroup.position.y = 4.98;
      const flameGeo = new THREE.PlaneGeometry(1.85, 2.05, 4, 6);
      for (let k = 0; k < 3; k++) {
        const card = new THREE.Mesh(flameGeo, fireMat);
        card.rotation.y = (k * Math.PI) / 3;
        card.renderOrder = 3;
        flameGroup.add(card);
      }

      const halo = this.createGlowHaloSprite(0xff9b28, 2.6, 0.44);
      halo.position.y = 4.95;
      const pool = this.createGroundLightPool(0xff8e2b, 3.8, 0.34);
      pool.position.y = 0.08;
      group.add(flameGroup, halo, pool);
      this.brazierFlames.push({ mesh: flameGroup, halo, pool, phase: bestPos.z * 0.33 });

      // 8 rising glowing forge ember motes swirling skyward from the alpine Citadel Brazier
      const emberGeo = this.getOrCreateSharedGeo(
        "citadel_brazier_ember",
        () => new THREE.OctahedronGeometry(0.068, 0),
      );
      const emberMat = new THREE.MeshBasicMaterial({
        color: 0xffc857,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      emberMat.userData.excludeFromGtao = true;
      for (let ei = 0; ei < 8; ei++) {
        const spark = new THREE.Mesh(emberGeo, emberMat);
        spark.name = `citadel_brazier_ember_${ei}`;
        spark.position.set(0, 5.15, 0);
        spark.renderOrder = 4;
        group.add(spark);
        this.citadelEmberSparks.push({
          mesh: spark,
          baseY: 5.15,
          phase: ei / 8 + ((bestPos.x * 0.13) % 1),
        });
      }
    }

    this.sceneryGroup.add(group);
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
      const flowerGeo = new THREE.OctahedronGeometry(0.135, 0);
      const flowerMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: 0x3b2408,
        emissiveIntensity: 0.36,
        roughness: 0.48,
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
          : sp.kind === "ruin_arch"
            ? Math.max(sp.pos.y - 0.35, sp.footingMinY - 0.24)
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
          const wtSkirtHex: Record<ThemeId, number> = {
            emerald_spire: 0x9c8e7c,
            canyon_arch: 0xa45c3c,
            twin_pillars: 0x7b8594,
            mountain_spine: 0x707b8b,
          };
          const skirtMat = this.getOrCreateSharedMat(
            `watchtower_foundation_skirt_${theme}`,
            () =>
              new THREE.MeshStandardMaterial({
                color: wtSkirtHex[theme],
                map: this.rockPaintTexture,
                roughness: 0.92,
                metalness: 0.0,
                flatShading: true,
              }),
          );
          const skirt = new THREE.Mesh(
            this.getOrCreateSharedGeo(
              "watchtower_short_skirt",
              () => new THREE.CylinderGeometry(1.22, 1.5, 1.25, 8),
            ),
            skirtMat,
          );
          skirt.name = "watchtower_foundation_skirt";
          skirt.position.y = -0.54;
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

        const lanternHalo = this.createGlowHaloSprite(0xffad3b, 0.92, 0.44);
        lanternHalo.position.set(0.5, 1.92, 0);

        const lanternPool = this.createGroundLightPool(0xffb84d, 2.05, 0.42);
        lanternPool.position.set(0.38, 0.06, 0);

        // Two warm Studio Ghibli golden lantern fireflies orbiting around each lamp crystal at dusk/night
        const fireflyGeo = this.getOrCreateSharedGeo(
          "landmark_lantern_firefly_oct",
          () => new THREE.OctahedronGeometry(0.032, 0),
        );
        const fireflyMat = new THREE.MeshBasicMaterial({
          color: 0xffe484,
          transparent: true,
          opacity: 0.9,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const flyA = new THREE.Mesh(fireflyGeo, fireflyMat);
        flyA.position.set(0.75, 1.96, 0.14);
        flyA.renderOrder = 5;
        const flyB = new THREE.Mesh(fireflyGeo, fireflyMat);
        flyB.position.set(0.28, 1.88, -0.18);
        flyB.renderOrder = 5;

        group.add(
          footing,
          post,
          arm,
          roof,
          crystal,
          cageBase,
          lanternHalo,
          lanternPool,
          flyA,
          flyB,
        );
        this.lanternFlickers.push({
          group,
          crystalMat: glowMat,
          halo: lanternHalo,
          groundPool: lanternPool,
          fireflies: [flyA, flyB],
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

      if (sp.kind === "ruin_arch") {
        // Suspended biome-attuned glowing arcane runestone keystone beneath every stone arch crown
        const runeHexByTheme: Readonly<Record<ThemeId, number>> = {
          emerald_spire: 0x5eead4,
          canyon_arch: 0xffb443,
          twin_pillars: 0x38bdf8,
          mountain_spine: 0x64f5d6,
        };
        const runeHex = runeHexByTheme[theme] ?? 0x5eead4;
        const runeY = 1.96;
        const runeMat = new THREE.MeshStandardMaterial({
          color: 0xf0fbff,
          emissive: runeHex,
          emissiveIntensity: 1.28,
          roughness: 0.2,
          metalness: 0.15,
        });
        const bronzeRingMat = this.getOrCreateSharedMat(
          "ruin_arch_rune_cradle_bronze",
          () =>
            new THREE.MeshStandardMaterial({
              color: 0x5a4c3a,
              roughness: 0.56,
              metalness: 0.68,
            }),
        );
        const cradle = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "ruin_arch_rune_cradle",
            () => new THREE.TorusGeometry(0.28, 0.028, 6, 16),
          ),
          bronzeRingMat,
        );
        cradle.name = "ruin_arch_rune_cradle";
        cradle.position.set(0, runeY, 0);

        const crystal = new THREE.Mesh(
          this.getOrCreateSharedGeo(
            "ruin_arch_rune_crystal",
            () => new THREE.OctahedronGeometry(0.145, 0),
          ),
          runeMat,
        );
        crystal.name = "ruin_arch_rune_keystone";
        crystal.position.set(0, runeY, 0);
        crystal.scale.set(1.05, 1.78, 0.76);

        const runeHalo = this.createGlowHaloSprite(runeHex, 1.32, 0.54);
        runeHalo.position.set(0, runeY, 0);

        const runePool = this.createGroundLightPool(runeHex, 2.05, 0.34);
        runePool.position.set(0, 0.08, 0);

        group.add(cradle, crystal, runeHalo, runePool);
        this.archRunes.push({
          crystal,
          mat: runeMat,
          halo: runeHalo,
          pool: runePool,
          baseY: runeY,
          phase: i * 1.7 + sp.pos.x * 0.23,
        });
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
          () => new THREE.TorusGeometry(0.58, 0.024, 8, 24),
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

      const groundPool = this.createGroundLightPool(0xff7a1a, 1.05, 0.18);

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

      // S3-03: Clustered volcanic vent stones instead of a smooth flat grey torus donut
      const stoneGeo = this.getOrCreateSharedGeo(
        "hazard_geyser_stone",
        () => new THREE.DodecahedronGeometry(0.28, 0),
      );
      const rim = new THREE.Group();
      rim.name = "hazard_geyser_stones";
      for (let s = 0; s < 6; s++) {
        const ang = (s / 6) * Math.PI * 2 + 0.2;
        const st = new THREE.Mesh(stoneGeo, rockMat);
        st.position.set(Math.cos(ang) * 0.72, 0.34, Math.sin(ang) * 0.72);
        st.scale.set(1.12 + (s % 2) * 0.22, 0.78 + (s % 3) * 0.18, 0.92);
        st.rotation.set(s * 0.4, ang, s * 0.25);
        st.castShadow = true;
        st.receiveShadow = true;
        rim.add(st);
      }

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

      // S3-03: Soft feathered translucent steam wisp sprites (zero opaque white spheres!)
      const steamPuffs: Array<THREE.Mesh | THREE.Sprite> = [];
      for (let i = 0; i < 4; i++) {
        const puff = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: this.glowTexture,
            color: 0xdcf7fa,
            transparent: true,
            opacity: 0.4,
            depthWrite: false,
            blending: THREE.NormalBlending,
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
    mossClump.scale.set(1.12, 0.22, 1.06);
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
        () => new THREE.CircleGeometry(1.12, 24),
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
      const rK = k % 2 === 0 ? 0.46 : 0.74;
      knot.position.set(Math.cos(a) * rK, 0.16 + (k % 2) * 0.09, Math.sin(a) * rK);
      knot.scale.set(1.3, 0.78, 1.15);
      knot.castShadow = true;
      group.add(knot);
    }

    const glowHalo = this.createGlowHaloSprite(0xd97706, 0.62, 0.14);
    glowHalo.position.y = 0.36;

    const groundPool = this.createGroundLightPool(0x9a3412, 0.95, 0.1);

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
          const s = 0.85 + cycle * 1.65;
          puff.scale.set(s, s, 1);
          if (
            puff.material instanceof THREE.MeshBasicMaterial ||
            puff.material instanceof THREE.SpriteMaterial
          ) {
            puff.material.opacity = Math.sin(cycle * Math.PI) * 0.46;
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
        if (maxSurfY > baseY - 0.12 && maxSurfY < baseY + 1.35) {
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
    const bridgePennants: THREE.Mesh[] = [];
    const pennantPoleGeo = this.getOrCreateSharedGeo(
      "bridge_pennant_pole",
      () => new THREE.CylinderGeometry(0.028, 0.036, 0.88, 6),
    );
    const pennantClothGeo = this.getOrCreateSharedGeo(
      "bridge_pennant_cloth",
      () => createSwallowtailClothGeometry(0.66, 0.28, 5),
    );
    const pennantPoleMat = this.getOrCreateSharedMat(
      "bridge_pennant_pole_mat",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0x7c5438,
          roughness: 0.86,
          metalness: 0.04,
        }),
    );
    const pennantColorHex =
      this.activeTheme === "canyon_arch"
        ? 0xea580c
        : this.activeTheme === "twin_pillars"
          ? 0x10b981
          : this.activeTheme === "mountain_spine"
            ? 0x38bdf8
            : 0xd97706;
    const pennantMat = this.getOrCreateSharedMat(
      `bridge_pennant_mat_${this.activeTheme}`,
      () =>
        new THREE.MeshStandardMaterial({
          color: pennantColorHex,
          roughness: 0.78,
          metalness: 0.04,
          side: THREE.DoubleSide,
        }),
    );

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

      // Sibling decor group survives async GLB swap cleanly & anchors strictly onto rope_bridge_post.glb's centered stone pinnacle (x=0, maxY=2.60)
      const postDecor = new THREE.Group();
      postDecor.name = `${sp.name}_decor`;
      postDecor.position.set(sp.pos.x, sp.postY, sp.pos.z);
      postDecor.rotation.y = sp.rotY;
      const lanternHalo = this.createGlowHaloSprite(0xffbe55, 0.96, 0.42);
      lanternHalo.name = "bridge_entry_lantern_halo";
      lanternHalo.position.set(0, 2.15, 0.34);

      // Sculpted Forged-Brass Hanging Bridge Entry Lantern centered inside the warm halo (zero BoxGeometry)
      const bridgeLantern = new THREE.Group();
      bridgeLantern.name = "bridge_entry_lantern";
      bridgeLantern.position.set(0, 2.15, 0.34);
      const blArmGeo = this.getOrCreateSharedGeo(
        "bridge_lantern_arm",
        () => {
          const g = new THREE.CylinderGeometry(0.022, 0.026, 0.36, 5);
          g.rotateX(Math.PI * 0.5);
          return g;
        },
      );
      const blGlassGeo = this.getOrCreateSharedGeo(
        "bridge_lantern_glass",
        () => new THREE.CylinderGeometry(0.095, 0.075, 0.19, 6),
      );
      const blRoofGeo = this.getOrCreateSharedGeo(
        "bridge_lantern_roof",
        () => new THREE.ConeGeometry(0.145, 0.12, 6),
      );
      const blIronMat = this.getOrCreateSharedMat(
        "wt_hanging_lantern_cap",
        () =>
          new THREE.MeshStandardMaterial({
            color: 0x3b4048,
            roughness: 0.56,
            metalness: 0.68,
          }),
      );
      const blGlassMat = this.getOrCreateSharedMat(
        "wt_hanging_lantern_glass",
        () =>
          new THREE.MeshStandardMaterial({
            color: 0xf4cf82,
            emissive: 0xffaa33,
            emissiveIntensity: 0.92,
            roughness: 0.35,
            metalness: 0.0,
          }),
      );
      const blArm = new THREE.Mesh(blArmGeo, blIronMat);
      blArm.position.set(0, 0.15, -0.17);
      const blGlass = new THREE.Mesh(blGlassGeo, blGlassMat);
      const blRoof = new THREE.Mesh(blRoofGeo, blIronMat);
      blRoof.position.y = 0.14;
      bridgeLantern.add(blArm, blGlass, blRoof);

      const pennantPole = new THREE.Mesh(pennantPoleGeo, pennantPoleMat);
      pennantPole.position.set(0, 2.74, 0);
      const pennantCloth = new THREE.Mesh(pennantClothGeo, pennantMat);
      pennantCloth.name = "bridge_entry_pennant";
      pennantCloth.position.set(0, 2.98, 0);
      pennantCloth.rotation.y = 0.35;
      postDecor.add(lanternHalo, bridgeLantern, pennantPole, pennantCloth);
      bridgePennants.push(pennantCloth);
      group.add(postDecor);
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
      const slopePitch = Math.max(
        -0.36,
        Math.min(0.36, -Math.atan2(slopeDy, Math.max(0.05, (nextT - prevT) * span))),
      );
      const tiltX = slopePitch + (rng() - 0.5) * 0.04;
      const tiltZ = (rng() - 0.5) * 0.05;
      const rotY = yaw + (rng() - 0.5) * 0.04;

      const mesh = new THREE.Mesh(plankGeo, plankMat);
      mesh.name = `bridge_plank_${i}`;
      mesh.position.set(px, py, pz);
      mesh.rotation.order = "YXZ";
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
      pennants: bridgePennants,
      plankMaterial: plankMat,
      span,
      yaw,
      midPoint,
      intact: bridge.intact,
      collapsing: false,
      collapseAge: 0,
      lastHpRatio: bridge.maxHp > 0 ? clamp01(bridge.hp / bridge.maxHp) : 1,
      seed: bridge.seed,
      start: { ...bridge.start },
      end: { ...bridge.end },
      width: bridge.width,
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

  private buildCliffIvyAndRailings(
    world: SdfWorld,
    waterLevel: number,
    rng: () => number,
  ): void {
    const isGrand = world.mapScale === "grand";
    // 1. Trailing cliff ivy vines draped cleanly over upper cliff lips (emerald_spire, twin_pillars, canyon_arch)
    if (world.theme !== "mountain_spine") {
      const step = isGrand ? 6.0 : 4.2;
      const maxIvy = isGrand ? 48 : 30;
      const ivySpecs: Array<{ x: number; y: number; z: number; yaw: number; scale: number }> = [];
      for (let x = 3.0; x <= world.worldWidth - 3.0 && ivySpecs.length < maxIvy; x += step) {
        for (let z = 3.0; z <= world.worldDepth - 3.0 && ivySpecs.length < maxIvy; z += step) {
          const sy = world.getSurfaceY(x, z);
          if (sy === null || sy < waterLevel + 3.2) continue;
          const n = world.sampleNormal(x, sy, z);
          if (n.y < 0.72) continue;
          // Detect nearby cliff rim edge
          const probe = 1.65;
          for (const [dx, dz] of [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
          ] as const) {
            const ny = world.getSurfaceY(x + dx * probe, z + dz * probe);
            if (ny === null || ny < sy - 2.6) {
              ivySpecs.push({
                x: x + dx * 0.95,
                y: sy - 0.85,
                z: z + dz * 0.95,
                yaw: Math.atan2(dx, dz),
                scale: 0.85 + rng() * 0.55,
              });
              break;
            }
          }
        }
      }
      if (ivySpecs.length > 0) {
        // Rock-hugging mossy vine clump clusters (replaces flat floating ribbon planes!)
        const ivyGeo = new THREE.DodecahedronGeometry(0.28, 0);
        const ivyMat = new THREE.MeshStandardMaterial({
          color: world.theme === "canyon_arch" ? 0x6f8746 : 0x458843,
          map: this.foliagePaintTexture,
          roughness: 0.92,
          metalness: 0.0,
        });
        const clumpsPerSpot = 3;
        const ivyMesh = new THREE.InstancedMesh(
          ivyGeo,
          ivyMat,
          ivySpecs.length * clumpsPerSpot,
        );
        ivyMesh.name = "cliff_hanging_ivy";
        ivyMesh.castShadow = false;
        ivyMesh.receiveShadow = true;
        const dummy = new THREE.Object3D();
        let idx = 0;
        for (let i = 0; i < ivySpecs.length; i++) {
          const sp = ivySpecs[i];
          if (!sp) continue;
          const dx = Math.sin(sp.yaw);
          const dz = Math.cos(sp.yaw);
          for (let c = 0; c < clumpsPerSpot; c++) {
            const drop = c * 0.24 * sp.scale;
            const s = sp.scale * (1.0 - c * 0.22);
            dummy.position.set(
              sp.x - dx * 0.57 + (rng() - 0.5) * 0.24,
              sp.y + 0.69 - drop,
              sp.z - dz * 0.57 + (rng() - 0.5) * 0.24,
            );
            dummy.rotation.set(rng() * 0.5, sp.yaw + c * 0.9, rng() * 0.5);
            dummy.scale.set(s * 1.15, s * 0.78, s * 0.72);
            dummy.updateMatrix();
            ivyMesh.setMatrixAt(idx++, dummy.matrix);
          }
        }
        ivyMesh.count = idx;
        ivyMesh.instanceMatrix.needsUpdate = true;
        this.sceneryGroup.add(ivyMesh);
      }
    }

    // 2. Weathered timber rope-post overlook railings matching exact surviving stone staircases (S2-02)
    const stairs = this.placedStairRuns;
    if (stairs.length > 0) {
      const postGeo = new THREE.CylinderGeometry(0.075, 0.1, 1.15, 6);
      const postMat = new THREE.MeshStandardMaterial({
        color: 0x6f4e32,
        map: this.barkPaintTexture,
        roughness: 0.92,
        metalness: 0.0,
      });
      const ropeMat = new THREE.MeshStandardMaterial({
        color: 0xc2a270,
        roughness: 0.96,
        metalness: 0.0,
      });
      const postMatrices: THREE.Matrix4[] = [];
      const dummy = new THREE.Object3D();
      for (const st of stairs) {
        const dx = st.end.x - st.start.x;
        const dz = st.end.z - st.start.z;
        const len = Math.max(0.5, Math.hypot(dx, dz));
        const rx = -dz / len;
        const rz = dx / len;
        const halfW = st.width * 0.54;
        for (const side of [-1, 1] as const) {
          const p0x = st.start.x + rx * halfW * side;
          const p0z = st.start.z + rz * halfW * side;
          const p1x = st.end.x + rx * halfW * side;
          const p1z = st.end.z + rz * halfW * side;
          const midX = (p0x + p1x) * 0.5;
          const midZ = (p0z + p1z) * 0.5;
          const p0y = world.getSurfaceY(p0x, p0z);
          const midY = world.getSurfaceY(midX, midZ);
          const p1y = world.getSurfaceY(p1x, p1z);
          if (p0y === null || midY === null || p1y === null) continue;
          const expectedMidY = (st.start.y + st.end.y) * 0.5;
          if (
            Math.abs(p0y - st.start.y) > 0.45 ||
            Math.abs(midY - expectedMidY) > 0.45 ||
            Math.abs(p1y - st.end.y) > 0.45
          ) {
            continue;
          }
          if (
            world.sampleNormal(p0x, p0y, p0z).y < 0.7 ||
            world.sampleNormal(midX, midY, midZ).y < 0.7 ||
            world.sampleNormal(p1x, p1y, p1z).y < 0.7
          ) {
            continue;
          }
          if (
            !world.isSolid(p0x, p0y - 0.55, p0z) ||
            !world.isSolid(midX, midY - 0.55, midZ) ||
            !world.isSolid(p1x, p1y - 0.55, p1z)
          ) {
            continue;
          }
          dummy.position.set(p0x, p0y + 0.32, p0z);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          postMatrices.push(dummy.matrix.clone());
          if (len > 2.6) {
            dummy.position.set(midX, midY + 0.32, midZ);
            dummy.updateMatrix();
            postMatrices.push(dummy.matrix.clone());
          }
          dummy.position.set(p1x, p1y + 0.32, p1z);
          dummy.updateMatrix();
          postMatrices.push(dummy.matrix.clone());

          const curve = new THREE.CatmullRomCurve3([
            new THREE.Vector3(p0x, p0y + 0.78, p0z),
            new THREE.Vector3(midX, midY + (len > 2.6 ? 0.78 : 0.62), midZ),
            new THREE.Vector3(p1x, p1y + 0.78, p1z),
          ]);
          const cord = new THREE.Mesh(new THREE.TubeGeometry(curve, 8, 0.022, 5, false), ropeMat);
          this.sceneryGroup.add(cord);
        }
      }
      if (postMatrices.length > 0) {
        const posts = new THREE.InstancedMesh(postGeo, postMat, postMatrices.length);
        posts.name = "stair_rope_posts";
        posts.castShadow = true;
        postMatrices.forEach((m, i) => posts.setMatrixAt(i, m));
        posts.instanceMatrix.needsUpdate = true;
        this.sceneryGroup.add(posts);
      }
    }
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

    // Permanent short biome-matched stone foundation skirt beneath watchtowers so corners never hang down sheer cliffs
    const wtSkirtHex: Record<ThemeId, number> = {
      emerald_spire: 0x9c8e7c,
      canyon_arch: 0xa45c3c,
      twin_pillars: 0x7b8594,
      mountain_spine: 0x707b8b,
    };
    const wtSkirtMat = this.getOrCreateSharedMat(
      `watchtower_foundation_skirt_${this.activeTheme}`,
      () =>
        new THREE.MeshStandardMaterial({
          color: wtSkirtHex[this.activeTheme],
          map: this.rockPaintTexture,
          roughness: 0.92,
          metalness: 0.0,
          flatShading: true,
        }),
    );
    const wtSkirt = new THREE.Mesh(
      this.getOrCreateSharedGeo(
        "watchtower_short_skirt",
        () => new THREE.CylinderGeometry(1.1, 1.38, 1.35, 8),
      ),
      wtSkirtMat,
    );
    wtSkirt.name = "watchtower_foundation_skirt";
    wtSkirt.position.y = -0.64;
    wtSkirt.rotation.y = Math.PI / 8;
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

    // Sweeping soft volumetric Watchtower Lighthouse Beacon Beam (visible during dusk/stormfront/aurora)
    const beaconPivot = new THREE.Group();
    beaconPivot.name = "watchtower_beacon_pivot";
    beaconPivot.position.set(0, 4.92, 0);
    beaconPivot.visible = false;
    const beaconGeo = this.getOrCreateSharedGeo("watchtower_beacon_cone", () => {
      const g = new THREE.ConeGeometry(1.38, 7.8, 16, 1, true);
      g.translate(0, -3.9, 0);
      g.rotateX(Math.PI * 0.5);
      return g;
    });
    const beaconMat = new THREE.ShaderMaterial({
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vNormalView;
        varying vec3 vViewPos;
        void main() {
          vUv = uv;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vViewPos = -mvPos.xyz;
          vNormalView = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vUv;
        varying vec3 vNormalView;
        varying vec3 vViewPos;
        void main() {
          vec3 V = normalize(vViewPos);
          float edgeSoft = pow(max(1e-4, abs(dot(normalize(vNormalView), V))), 1.45);
          // vUv.y = 1 at apex near lantern, 0 at far wide mouth
          float axialFade = smoothstep(0.0, 0.78, vUv.y) * (1.0 - smoothstep(0.92, 1.0, vUv.y));
          float alpha = edgeSoft * axialFade * uOpacity;
          if (alpha < 0.008) discard;
          gl_FragColor = vec4(uColor, clamp(alpha, 0.0, 0.36));
        }
      `,
      uniforms: {
        uColor: { value: new THREE.Color(0xffe19c) },
        uOpacity: { value: 0.22 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    beaconMat.userData.excludeFromGtao = true;
    const beaconMesh = new THREE.Mesh(beaconGeo, beaconMat);
    beaconMesh.name = "watchtower_beacon_beam";
    beaconMesh.rotation.x = 0.14;
    beaconMesh.renderOrder = 5;
    beaconPivot.add(beaconMesh);
    group.add(beaconPivot);
    visual.beaconPivot = beaconPivot;
    visual.beaconMat = beaconMat;
    visual.beaconPhase = anchor.position.x * 0.37 + anchor.position.z * 0.29;

    // Sculpted Forged-Brass Rooftop Nautical Weathervane (sockets flush into both GLB & fallback apex at y=5.38; zero BoxGeometry)
    const vaneRoot = new THREE.Group();
    vaneRoot.name = "watchtower_weathervane";
    vaneRoot.position.set(0, 5.38, 0);
    const vaneSpindleGeo = this.getOrCreateSharedGeo(
      "wt_vane_spindle",
      () => new THREE.CylinderGeometry(0.024, 0.045, 0.88, 7),
    );
    const vaneCollarGeo = this.getOrCreateSharedGeo(
      "wt_vane_collar",
      () => new THREE.CylinderGeometry(0.095, 0.14, 0.16, 8),
    );
    const vaneCrossGeo = this.getOrCreateSharedGeo(
      "wt_vane_crossbar",
      () => new THREE.CylinderGeometry(0.014, 0.014, 0.56, 6),
    );
    const vaneBeadGeo = this.getOrCreateSharedGeo(
      "wt_vane_bead",
      () => new THREE.SphereGeometry(0.036, 7, 6),
    );
    const vaneShaftGeo = this.getOrCreateSharedGeo(
      "wt_vane_shaft",
      () => {
        const g = new THREE.CylinderGeometry(0.016, 0.016, 0.94, 6);
        g.rotateZ(-Math.PI * 0.5);
        return g;
      },
    );
    const vaneHeadGeo = this.getOrCreateSharedGeo(
      "wt_vane_head",
      () => {
        const g = new THREE.ConeGeometry(0.085, 0.28, 6);
        g.rotateZ(-Math.PI * 0.5);
        return g;
      },
    );
    const vaneTailGeo = this.getOrCreateSharedGeo(
      "wt_vane_tail",
      () => {
        const g = new THREE.ConeGeometry(0.16, 0.32, 4);
        g.scale(0.18, 1.0, 1.0);
        g.rotateZ(Math.PI * 0.5);
        return g;
      },
    );
    const vaneTailMat = this.getOrCreateSharedMat(
      "wt_vane_tail_mat",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0xc2410c,
          emissive: 0x431407,
          emissiveIntensity: 0.18,
          roughness: 0.42,
          metalness: 0.65,
        }),
    );

    const collarMesh = new THREE.Mesh(vaneCollarGeo, finialMat);
    collarMesh.position.y = 0.06;
    const spindleMesh = new THREE.Mesh(vaneSpindleGeo, finialMat);
    spindleMesh.position.y = 0.44;
    const topOrb = new THREE.Mesh(vaneBeadGeo, finialMat);
    topOrb.position.y = 0.9;
    const crossNS = new THREE.Mesh(vaneCrossGeo, finialMat);
    crossNS.rotation.x = Math.PI * 0.5;
    crossNS.position.y = 0.36;
    const crossEW = new THREE.Mesh(vaneCrossGeo, finialMat);
    crossEW.rotation.z = Math.PI * 0.5;
    crossEW.position.y = 0.36;
    vaneRoot.add(collarMesh, spindleMesh, topOrb, crossNS, crossEW);

    const arrowPivot = new THREE.Group();
    arrowPivot.name = "watchtower_weathervane_arrow";
    arrowPivot.position.y = 0.68;
    const shaftMesh = new THREE.Mesh(vaneShaftGeo, finialMat);
    const headMesh = new THREE.Mesh(vaneHeadGeo, finialMat);
    headMesh.position.x = 0.52;
    const tailMesh = new THREE.Mesh(vaneTailGeo, vaneTailMat);
    tailMesh.position.x = -0.38;
    arrowPivot.add(shaftMesh, headMesh, tailMesh);
    vaneRoot.add(arrowPivot);
    group.add(vaneRoot);
    visual.weathervaneArrow = arrowPivot;
    visual.weathervanePhase = anchor.position.x * 0.51 - anchor.position.z * 0.33;

    // Pair of warm hanging brass deck lanterns (Ref 01 & 03, NormalBlending halo — zero AdditiveBlending)
    const lanternGlassMat = this.getOrCreateSharedMat(
      "wt_hanging_lantern_glass",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0xf4cf82,
          emissive: 0xffaa33,
          emissiveIntensity: 0.92,
          roughness: 0.35,
          metalness: 0.0,
        }),
    );
    const lanternCapMat = this.getOrCreateSharedMat(
      "wt_hanging_lantern_cap",
      () =>
        new THREE.MeshStandardMaterial({
          color: 0x3b4048,
          roughness: 0.56,
          metalness: 0.68,
        }),
    );
    const lanternBodyGeo = this.getOrCreateSharedGeo(
      "wt_hanging_lantern_body",
      () => new THREE.CylinderGeometry(0.11, 0.09, 0.22, 6),
    );
    const lanternRoofGeo = this.getOrCreateSharedGeo(
      "wt_hanging_lantern_roof",
      () => new THREE.ConeGeometry(0.16, 0.14, 6),
    );
    const bracketGeo = this.getOrCreateSharedGeo(
      "wt_hanging_lantern_arm",
      () => new THREE.CylinderGeometry(0.028, 0.028, 0.46, 5),
    );
    const chainGeo = this.getOrCreateSharedGeo(
      "wt_hanging_lantern_chain",
      () => new THREE.CylinderGeometry(0.012, 0.012, 0.16, 4),
    );
    for (const side of [-1, 1] as const) {
      const arm = new THREE.Mesh(bracketGeo, lanternCapMat);
      arm.rotation.z = Math.PI * 0.5;
      arm.position.set(side * 0.98, 3.22, 0.32);
      const chain = new THREE.Mesh(chainGeo, lanternCapMat);
      chain.position.set(side * 1.18, 3.17, 0.32);
      const glass = new THREE.Mesh(lanternBodyGeo, lanternGlassMat);
      glass.position.set(side * 1.18, 2.98, 0.32);
      const cap = new THREE.Mesh(lanternRoofGeo, lanternCapMat);
      cap.position.set(side * 1.18, 3.13, 0.32);
      const haloMat = new THREE.SpriteMaterial({
        map: this.glowTexture,
        color: 0xffc668,
        transparent: true,
        opacity: 0.32,
        depthWrite: false,
        blending: THREE.NormalBlending,
      });
      const halo = new THREE.Sprite(haloMat);
      halo.scale.set(0.75, 0.75, 1);
      halo.position.set(side * 1.18, 2.98, 0.32);
      group.add(arm, chain, glass, cap, halo);
    }

    // Sculpted Forged-Brass Coastal Lookout Alarm Bell mounted on front deck beam (zero BoxGeometry)
    const bellRoot = new THREE.Group();
    bellRoot.name = "watchtower_lookout_bell";
    bellRoot.position.set(0, 3.22, 0.92);
    const bellArmGeo = this.getOrCreateSharedGeo(
      "wt_bell_arm",
      () => {
        const g = new THREE.CylinderGeometry(0.026, 0.032, 0.48, 6);
        g.rotateX(Math.PI * 0.5);
        return g;
      },
    );
    const bellCupGeo = this.getOrCreateSharedGeo(
      "wt_bell_cup",
      () => {
        const pts = [
          new THREE.Vector2(0.015, 0.0),
          new THREE.Vector2(0.065, -0.02),
          new THREE.Vector2(0.092, -0.09),
          new THREE.Vector2(0.115, -0.2),
          new THREE.Vector2(0.158, -0.27),
          new THREE.Vector2(0.145, -0.285),
          new THREE.Vector2(0.102, -0.21),
        ];
        return new THREE.LatheGeometry(pts, 10);
      },
    );
    const bellClapperGeo = this.getOrCreateSharedGeo(
      "wt_bell_clapper",
      () => new THREE.SphereGeometry(0.036, 7, 6),
    );
    const bellArm = new THREE.Mesh(bellArmGeo, lanternCapMat);
    bellArm.position.set(0, 0, 0.06);
    const bellPivot = new THREE.Group();
    bellPivot.position.set(0, -0.02, 0.24);
    const bellCup = new THREE.Mesh(bellCupGeo, finialMat);
    const bellClapper = new THREE.Mesh(bellClapperGeo, lanternCapMat);
    bellClapper.position.set(0, -0.28, 0);
    bellPivot.add(bellCup, bellClapper);
    bellRoot.add(bellArm, bellPivot);
    group.add(bellRoot);
    visual.bellPivot = bellPivot;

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
