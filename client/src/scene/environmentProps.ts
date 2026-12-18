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
    pineHueBase: 0.34,
    pineHueSpan: 0.06,
    pineSat: 0.56,
    pineLightBase: 0.34,
    pineTopFrostTint: 0,
    oakHueBase: 0.25,
    oakHueSpan: 0.08,
    oakSat: 0.56,
    oakLightBase: 0.45,
    shrubHueBase: 0.27,
    shrubHueStep: 0.014,
    shrubSat: 0.58,
    shrubLightBase: 0.43,
    tuftColorHex: 0x62b844,
    mossCapColorHex: 0x62ab4c,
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

          // Warm cream chiseled edge glint on sunlit stone facet
          if (i % 2 === 0) {
            rCtx.globalAlpha = 0.5;
            rCtx.strokeStyle = "#f2e5cb";
            rCtx.lineWidth = 2.0;
            rCtx.stroke();
          }
          rCtx.restore();
        });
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
          rCtx.lineWidth = 2.1;
          rCtx.globalAlpha = 0.55;
          rCtx.beginPath();
          rCtx.moveTo(dx + 1.8, dy + 1.8);
          rCtx.lineTo(x1 + 1.8, y1 + 1.8);
          rCtx.lineTo(x2 + 1.8, y2 + 1.8);
          rCtx.stroke();

          rCtx.strokeStyle = "#463d38";
          rCtx.lineWidth = 1.9;
          rCtx.globalAlpha = 0.82;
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
  private readonly foliagePaintTexture: THREE.Texture;
  private readonly barkPaintTexture: THREE.Texture;
  private readonly rockPaintTexture: THREE.Texture;
  private readonly windTimeUniform: { value: number } = { value: 0 };
  private readonly windVecUniform: { value: THREE.Vector2 } = {
    value: new THREE.Vector2(1.0, 0.35),
  };
  private readonly sunDirUniform: { value: THREE.Vector3 } = {
    value: new THREE.Vector3(1.25, 1.65, 0.95).normalize(),
  };

  private readonly anchors: TrackedPropAnchor[] = [];
  private readonly occludableAnchors: TrackedPropAnchor[] = [];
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
  private readonly aimDirtyMeshes = new Set<THREE.InstancedMesh>();
  private readonly pruneDirtyMeshes = new Set<THREE.InstancedMesh>();

  private treeCount = 0;
  private floraCount = 0;
  private boulderCount = 0;
  private landmarkCount = 0;

  public constructor(
    world: SdfWorld,
    waterLevel = 1.5,
    avoidPoints: readonly Vec3[] = [],
  ) {
    this.group = new THREE.Group();
    this.group.name = "environment_props";

    this.sceneryGroup = new THREE.Group();
    this.sceneryGroup.name = "scenery_props";
    this.group.add(this.sceneryGroup);

    this.hazardGroup = new THREE.Group();
    this.hazardGroup.name = "interactive_hazards";
    this.group.add(this.hazardGroup);

    this.wildlifeGroup = new THREE.Group();
    this.wildlifeGroup.name = "ambient_wildlife";
    this.group.add(this.wildlifeGroup);

    this.bridgesGroup = new THREE.Group();
    this.bridgesGroup.name = "destructible_bridges";
    this.group.add(this.bridgesGroup);

    this.watchtowersGroup = new THREE.Group();
    this.watchtowersGroup.name = "fortress_watchtowers";
    this.group.add(this.watchtowersGroup);

    this.glowTexture = getSharedGlowTexture();
    const paintTextures = createHandPaintedPropTextures();
    this.foliagePaintTexture = paintTextures.foliagePaintTexture;
    this.barkPaintTexture = paintTextures.barkPaintTexture;
    this.rockPaintTexture = paintTextures.rockPaintTexture;

    this.rebuild(world, waterLevel, avoidPoints);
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
    const maxLandmarks = isGrand ? 22 : 10;
    const maxTrees = isGrand ? 90 : 38;
    const maxBoulders = isGrand ? 95 : 45;
    const maxFlora = isGrand ? 220 : 120;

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
      "lantern",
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

    // 2. Pick multi-tier pine & oak trees on broad sunlit grassy tops
    const pineSpots: Array<{ pos: Vec3; scale: number; rotY: number; tint: number }> = [];
    const oakSpots: Array<{ pos: Vec3; scale: number; rotY: number; tint: number }> = [];
    for (const spot of spots) {
      if (pineSpots.length + oakSpots.length >= maxTrees) break;
      if (!spot.isGrass || spot.pos.y < 3.5) continue;
      if (world.sample(spot.pos.x, spot.pos.y + 3.2, spot.pos.z) <= 0.1) continue;
      if (!isClearOfAvoid(spot.pos, 3.1)) continue;
      if (!placedLandmarks.isClear(spot.pos, 3.2)) continue;
      if (!placedTrees.isClear(spot.pos, isGrand ? 3.8 : 2.9)) continue;

      placedTrees.insert(spot.pos);
      const entry = {
        pos: spot.pos,
        scale: 0.78 + rng() * 0.56,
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

    this.buildInstancedPines(pineSpots, world.theme);
    this.buildInstancedOaks(oakSpots, world.theme);
    this.buildInstancedBoulders(boulderSpots, world.theme);
    this.buildInstancedFlora(floraSpots, world.theme);
    this.buildLandmarks(landmarkSpots, world.theme);
    this.buildAmbientWildlife(world, rng);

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

      visual.group.position.set(
        hazard.position.x,
        hazard.position.y,
        hazard.position.z,
      );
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
        if (anchor.landmarkGroup) {
          anchor.landmarkGroup.visible = false;
          this.sceneryGroup.remove(anchor.landmarkGroup);
          disposeObjectTree(anchor.landmarkGroup);
          anchor.landmarkGroup.clear();
        }
      }
    }

    for (const mesh of dirtyMeshes) {
      mesh.instanceMatrix.needsUpdate = true;
    }

    return { totalPruned: pruned, collapsed };
  }

  /**
   * Temporarily hide obstructing trees, boulders, and landmarks along the active aim sightline
   * (without affecting permanent carve visibility or prop counts) and restore them once clear.
   */
  public updateAimOcclusion(query: AimOcclusionQuery | null): number {
    const dirtyMeshes = this.aimDirtyMeshes;
    dirtyMeshes.clear();
    let hiddenCount = 0;

    for (const anchor of this.occludableAnchors) {
      if (!anchor.visible) {
        continue;
      }

      const shouldHide =
        query !== null &&
        shouldHidePropForAim(anchor.pos, anchor.category, query);
      const currentlyHidden = anchor.aimHidden === true;

      if (shouldHide && !currentlyHidden) {
        for (const binding of anchor.bindings) {
          if (!binding.savedMatrix) {
            const saved = new THREE.Matrix4();
            binding.mesh.getMatrixAt(binding.index, saved);
            binding.savedMatrix = saved;
          }
          binding.mesh.setMatrixAt(binding.index, ZERO_MATRIX);
          dirtyMeshes.add(binding.mesh);
        }
        if (anchor.landmarkGroup) {
          anchor.landmarkGroup.visible = false;
        }
        anchor.aimHidden = true;
      } else if (!shouldHide && currentlyHidden) {
        for (const binding of anchor.bindings) {
          if (binding.savedMatrix) {
            binding.mesh.setMatrixAt(binding.index, binding.savedMatrix);
            dirtyMeshes.add(binding.mesh);
          }
        }
        if (anchor.landmarkGroup) {
          anchor.landmarkGroup.visible = true;
        }
        anchor.aimHidden = false;
      }

      if (anchor.aimHidden === true) {
        hiddenCount += 1;
      }
    }

    for (const mesh of dirtyMeshes) {
      mesh.instanceMatrix.needsUpdate = true;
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

      visual.group.position.set(wt.position.x, wt.position.y - 0.12, wt.position.z);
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
    this.clearScenery();
    this.clearBridges();
    this.clearWatchtowers();
    for (const visual of this.hazardVisuals.values()) {
      this.hazardGroup.remove(visual.group);
      disposeObjectTree(visual.group);
    }
    this.hazardVisuals.clear();
    // Note: glowTexture is a shared singleton disposed by disposeSharedGlowTexture() on app teardown
    this.foliagePaintTexture.dispose();
    this.barkPaintTexture.dispose();
    this.rockPaintTexture.dispose();
  }

  private clearScenery(): void {
    disposeObjectTree(this.sceneryGroup);
    this.sceneryGroup.clear();
    disposeObjectTree(this.wildlifeGroup);
    this.wildlifeGroup.clear();
    this.skyBirdsInstanced = null;
    this.skyBirds.length = 0;
    this.lanternFlickers.length = 0;
    this.anchors.length = 0;
    this.occludableAnchors.length = 0;
    this.treeCount = 0;
    this.floraCount = 0;
    this.boulderCount = 0;
    this.landmarkCount = 0;
  }

  private buildAmbientWildlife(world: SdfWorld, rng: () => number): void {
    const birdCount = world.mapScale === "grand" ? 10 : 7;
    const birdGeo = createSoaringBirdGeometry();
    const plumageHex =
      world.theme === "canyon_arch"
        ? 0xd6a674
        : world.theme === "mountain_spine"
          ? 0xe8f1fa
          : 0xfffdf8;
    const birdMat = new THREE.MeshStandardMaterial({
      color: plumageHex,
      emissive: plumageHex,
      emissiveIntensity: 0.12,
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
      const orbitR = span * (0.28 + rng() * 0.34);
      const spec: SkyBirdSpec = {
        centerX: world.centerX + (rng() - 0.5) * span * 0.28,
        centerZ: world.centerZ + (rng() - 0.5) * span * 0.28,
        radius: orbitR,
        baseY: world.worldHeight * (0.58 + rng() * 0.28) + 4.0,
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

    material.customProgramCacheKey = (): string => "critter_foliage_wind_v1";
    material.onBeforeCompile = (shader): void => {
      shader.uniforms.uWindTime = this.windTimeUniform;
      shader.uniforms.uWindVec = this.windVecUniform;
      shader.uniforms.uWindParams = windParamsUniform;
      shader.uniforms.uWindBaseSway = windBaseSwayUniform;
      shader.uniforms.uFoliageSunDir = this.sunDirUniform;

      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
uniform float uWindTime;
uniform vec2 uWindVec;
uniform vec4 uWindParams;
uniform float uWindBaseSway;
varying float vFoliageHeightT;`,
        )
        .replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
#ifdef USE_INSTANCING
  vec3 windAnchor = instanceMatrix[3].xyz;
#else
  vec3 windAnchor = modelMatrix[3].xyz;
#endif
float windSpeed = length( uWindVec );
vec2 windDir = windSpeed > 0.001 ? ( uWindVec / windSpeed ) : vec2( 0.86, 0.51 );
float windMag = clamp( 0.45 + windSpeed * 0.14, 0.35, 1.65 );
float windPhase = uWindTime * uWindParams.w + windAnchor.x * 0.27 + windAnchor.z * 0.23;
float windWave = sin( windPhase ) + 0.35 * sin( windPhase * 2.13 + windAnchor.x * 0.11 );
float swayH = clamp( ( position.y - uWindParams.x ) / uWindParams.y, 0.0, 1.0 );
vFoliageHeightT = swayH;
float swayWeight = mix( uWindBaseSway, 1.0, swayH * swayH );
vec2 swayXZ = ( windDir * ( 0.32 + windWave * 0.68 ) + vec2( -windDir.y, windDir.x ) * cos( windPhase * 0.85 ) * 0.24 ) * ( uWindParams.z * windMag * swayWeight );
#ifdef USE_INSTANCING
  float windRLen = length( instanceMatrix[0].xyz );
  float windFLen = length( instanceMatrix[2].xyz );
  if ( windRLen > 0.0001 && windFLen > 0.0001 ) {
    vec3 worldSway = vec3( swayXZ.x, 0.0, swayXZ.y );
    transformed.x += dot( worldSway, instanceMatrix[0].xyz / windRLen );
    transformed.z += dot( worldSway, instanceMatrix[2].xyz / windFLen );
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
varying float vFoliageHeightT;`,
        )
        .replace(
          "#include <opaque_fragment>",
          `vec3 fViewN = normalize( vViewPosition );
vec3 fSunView = normalize( ( viewMatrix * vec4( uFoliageSunDir, 0.0 ) ).xyz );
float fBack = pow( clamp( dot( fViewN, -fSunView ), 0.0, 1.0 ), 2.6 );
float fRim = pow( 1.0 - max( dot( normalize( normal ), fViewN ), 0.0 ), 2.2 );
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
    const trunkMat = new THREE.MeshStandardMaterial({
      color: isMesa ? 0x9c6e4e : 0xb68b67,
      map: this.barkPaintTexture,
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.02,
    });
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, count);
    trunks.castShadow = true;
    trunks.receiveShadow = true;

    // Biome-sculpted 3-tier coniferous silhouettes (all sharing 1 wind-swayed foliage material)
    const rScale = isMesa ? 1.24 : isAlpine ? 0.82 : isCoastal ? 0.88 : 1.0;
    const hScale = isMesa ? 0.68 : isAlpine ? 1.28 : isCoastal ? 1.15 : 1.0;
    const tier1Geo = new THREE.ConeGeometry(1.18 * rScale, 1.65 * hScale, 8);
    const tier2Geo = new THREE.ConeGeometry(0.92 * rScale, 1.45 * hScale, 8);
    const tier3Geo = new THREE.ConeGeometry(0.62 * rScale, 1.25 * hScale, 7);
    bakeVerticalVertexGradient(tier1Geo, [0.56, 0.72, 0.78], [1.06, 1.04, 0.88]);
    bakeVerticalVertexGradient(tier2Geo, [0.56, 0.72, 0.78], [1.06, 1.04, 0.88]);
    bakeVerticalVertexGradient(tier3Geo, [0.56, 0.72, 0.78], [1.06, 1.04, 0.88]);

    // Share ONE wind-swayed painterly foliage material across all 3 pine canopy tiers
    const foliageMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.foliagePaintTexture,
      vertexColors: true,
      roughness: 0.84,
      metalness: 0.02,
      flatShading: true,
    });
    this.applyWindSway(foliageMat, {
      minY: -0.85,
      heightSpan: 1.7,
      amp: 0.085,
      freq: 1.75,
      baseSway: 0.34,
    });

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
          { mesh: trunks, index: i },
          { mesh: tier1, index: i },
          { mesh: tier2, index: i },
          { mesh: tier3, index: i },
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
    const trunkMat = new THREE.MeshStandardMaterial({
      color: isAlpineBirch ? 0xd9d2c7 : isPalm ? 0xb48a62 : 0xc29570,
      map: this.barkPaintTexture,
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.02,
    });
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, count);
    trunks.castShadow = true;
    trunks.receiveShadow = true;

    const crownMainGeo = new THREE.IcosahedronGeometry(1.05, 1);
    const crownSideGeo = new THREE.IcosahedronGeometry(0.76, 1);
    bakeVerticalVertexGradient(crownMainGeo, [0.56, 0.72, 0.78], [1.06, 1.04, 0.88]);
    bakeVerticalVertexGradient(crownSideGeo, [0.56, 0.72, 0.78], [1.06, 1.04, 0.88]);

    // Share ONE lush smooth painterly wind-swayed leaf material across all 3 canopy crowns
    const leafMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.foliagePaintTexture,
      vertexColors: true,
      roughness: 0.82,
      metalness: 0.02,
      flatShading: false,
    });
    this.applyWindSway(leafMat, {
      minY: -1.05,
      heightSpan: 2.1,
      amp: isPalm ? 0.13 : 0.085,
      freq: isPalm ? 1.55 : 1.75,
      baseSway: 0.34,
    });

    const crownMain = new THREE.InstancedMesh(crownMainGeo, leafMat, count);
    const crownSideA = new THREE.InstancedMesh(crownSideGeo, leafMat, count);
    const crownSideB = new THREE.InstancedMesh(crownSideGeo, leafMat, count);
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
          { mesh: trunks, index: i },
          { mesh: crownMain, index: i },
          { mesh: crownSideA, index: i },
          { mesh: crownSideB, index: i },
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
    const rockMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.rockPaintTexture,
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.05,
      flatShading: true,
    });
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
    if (mossyTotal > 0) {
      const mossGeo = new THREE.SphereGeometry(0.42, isAlpine ? 6 : 8, isAlpine ? 4 : 6);
      bakeVerticalVertexGradient(
        mossGeo,
        isAlpine ? [0.76, 0.9, 1.0] : [0.56, 0.72, 0.78],
        isAlpine ? [1.0, 1.0, 1.0] : [1.06, 1.04, 0.88],
      );
      const mossMat = new THREE.MeshStandardMaterial({
        color: isAlpine ? 0xdbf4ff : palette.mossCapColorHex,
        map: isAlpine ? null : this.foliagePaintTexture,
        emissive: isAlpine ? 0x2c6896 : 0x000000,
        emissiveIntensity: isAlpine ? 0.24 : 0,
        vertexColors: true,
        roughness: isAlpine ? 0.28 : 0.9,
        metalness: isAlpine ? 0.14 : 0.02,
        flatShading: isAlpine || isCanyon,
      });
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

      const bindings: InstancedBinding[] = [{ mesh: rocks, index: i }];
      if (sp.mossy && mossCaps) {
        dummy.position.set(
          sp.pos.x,
          sp.pos.y + sp.sy * (isAlpine ? 0.64 : 0.56),
          sp.pos.z,
        );
        dummy.rotation.set(isAlpine ? 0.15 : 0, sp.rotY, isAlpine ? -0.1 : 0);
        dummy.scale.set(
          sp.sx * (isAlpine ? 0.62 : 0.92),
          sp.sy * (isAlpine ? 0.78 : isCanyon ? 0.24 : 0.32),
          sp.sz * (isAlpine ? 0.62 : 0.92),
        );
        dummy.updateMatrix();
        mossCaps.setMatrixAt(mossIdx, dummy.matrix);
        bindings.push({ mesh: mossCaps, index: mossIdx });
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
      bakeVerticalVertexGradient(shrubGeo, [0.56, 0.72, 0.78], [1.06, 1.04, 0.88]);
      const shrubMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: this.foliagePaintTexture,
        vertexColors: true,
        roughness: 0.86,
        metalness: 0.02,
        flatShading: false,
      });
      this.applyWindSway(shrubMat, {
        minY: -0.42,
        heightSpan: 0.84,
        amp: 0.045,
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
        metalness: 0.02,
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
        dummy.position.set(sp.pos.x, sp.pos.y + 0.22 * s, sp.pos.z);
        dummy.rotation.set(0, sp.rotY, 0);
        dummy.scale.set(1.22 * s, 0.74 * s, 1.18 * s);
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
        const yOff = sp.kind === "shrub" ? 0.34 * s : 0.24 * s;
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
      }

      if (sp.kind === "lantern") {
        const woodMat = new THREE.MeshStandardMaterial({
          color: 0xb48562,
          map: this.barkPaintTexture,
          roughness: 0.86,
          metalness: 0.05,
        });
        const ironMat = new THREE.MeshStandardMaterial({
          color: 0x3b424d,
          roughness: 0.52,
          metalness: 0.65,
        });
        const glowMat = new THREE.MeshStandardMaterial({
          color: 0xffe49e,
          emissive: 0xffa62b,
          emissiveIntensity: 1.45,
          roughness: 0.25,
          metalness: 0.1,
        });

        const post = new THREE.Mesh(
          new THREE.CylinderGeometry(0.08, 0.13, 2.35, 7),
          woodMat,
        );
        post.position.y = 1.12;
        post.castShadow = true;

        const footing = new THREE.Mesh(
          new THREE.CylinderGeometry(0.22, 0.3, 0.24, 7),
          ironMat,
        );
        footing.position.y = 0.08;

        const arm = new THREE.Mesh(
          new THREE.CylinderGeometry(0.036, 0.044, 0.65, 6),
          ironMat,
        );
        arm.position.set(0.24, 2.22, 0);
        arm.rotation.z = -Math.PI * 0.38;

        const roof = new THREE.Mesh(
          new THREE.ConeGeometry(0.22, 0.2, 6),
          ironMat,
        );
        roof.position.set(0.48, 2.18, 0);

        const crystal = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.16, 0),
          glowMat,
        );
        crystal.position.set(0.48, 1.98, 0);

        const lanternHalo = this.createGlowHaloSprite(0xffbe55, 1.48, 0.72);
        lanternHalo.position.set(0.48, 1.98, 0);

        const lanternPool = this.createGroundLightPool(0xffc857, 1.65, 0.38);
        lanternPool.position.set(0.36, 0.06, 0);

        group.add(post, footing, arm, roof, crystal, lanternHalo, lanternPool);
        this.lanternFlickers.push({
          crystalMat: glowMat,
          halo: lanternHalo,
          groundPool: lanternPool,
          phase: i * 1.9 + sp.pos.x * 0.3,
        });
      } else if (!attachedCachedGlb && sp.kind === "watchtower") {
        const timberMat = new THREE.MeshStandardMaterial({
          color: 0xb98a64,
          map: this.barkPaintTexture,
          roughness: 0.88,
          metalness: 0.04,
          flatShading: true,
        });
        const roofMat = new THREE.MeshStandardMaterial({
          color: 0x9b3c2d,
          roughness: 0.82,
          metalness: 0.05,
          flatShading: true,
        });
        const base = new THREE.Mesh(
          new THREE.CylinderGeometry(0.62, 0.78, 2.6, 7),
          timberMat,
        );
        base.position.y = 1.3;
        base.castShadow = true;
        base.receiveShadow = true;

        const deck = new THREE.Mesh(
          new THREE.CylinderGeometry(0.95, 0.82, 0.35, 8),
          timberMat,
        );
        deck.position.y = 2.75;
        deck.castShadow = true;

        const roof = new THREE.Mesh(
          new THREE.ConeGeometry(1.15, 1.15, 8),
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
          metalness: 0.02,
          flatShading: true,
        });
        const needleMat = new THREE.MeshStandardMaterial({
          color: palette.gnarledPineNeedleHex,
          map: this.foliagePaintTexture,
          roughness: 0.84,
          metalness: 0.02,
          flatShading: true,
        });
        const trunk = new THREE.Mesh(
          new THREE.CylinderGeometry(0.16, 0.34, 2.1, 7),
          barkMat,
        );
        trunk.position.y = 1.0;
        trunk.rotation.z = 0.14;
        trunk.castShadow = true;

        const canopyA = new THREE.Mesh(
          new THREE.ConeGeometry(1.35, 1.75, 8),
          needleMat,
        );
        canopyA.position.set(0.18, 2.25, 0);
        canopyA.castShadow = true;

        const canopyB = new THREE.Mesh(
          new THREE.ConeGeometry(0.92, 1.35, 7),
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
          metalness: 0.04,
          flatShading: true,
        });
        const base = new THREE.Mesh(
          new THREE.CylinderGeometry(0.46, 0.56, 0.34, 8),
          stoneMat,
        );
        base.position.y = 0.14;
        base.castShadow = true;
        base.receiveShadow = true;

        const shaft = new THREE.Mesh(
          new THREE.CylinderGeometry(0.28, 0.35, 2.05, 8),
          stoneMat,
        );
        shaft.position.y = 1.24;
        shaft.castShadow = true;
        shaft.receiveShadow = true;

        const collar = new THREE.Mesh(
          new THREE.TorusGeometry(0.32, 0.06, 7, 16),
          stoneMat,
        );
        collar.rotation.x = Math.PI * 0.5;
        collar.position.y = 2.1;

        const cap = new THREE.Mesh(
          new THREE.CylinderGeometry(0.44, 0.3, 0.26, 8),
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
      // Bulging sculpted explosive barrel via LatheGeometry + forged hoops + glowing core, halo & ground pool
      const profile = [
        new THREE.Vector2(0.01, 0.0),
        new THREE.Vector2(0.4, 0.0),
        new THREE.Vector2(0.48, 0.32),
        new THREE.Vector2(0.52, 0.62),
        new THREE.Vector2(0.48, 0.92),
        new THREE.Vector2(0.4, 1.18),
        new THREE.Vector2(0.01, 1.18),
      ];
      const barrelMat = new THREE.MeshStandardMaterial({
        color: 0xc93524,
        emissive: 0x6b1408,
        emissiveIntensity: 0.45,
        roughness: 0.52,
        metalness: 0.22,
      });
      pulseMaterials.push(barrelMat);

      const body = new THREE.Mesh(new THREE.LatheGeometry(profile, 14), barrelMat);
      body.castShadow = true;
      body.receiveShadow = true;

      const hoopMat = new THREE.MeshStandardMaterial({
        color: 0x2c3038,
        roughness: 0.42,
        metalness: 0.75,
      });
      const hoopGeo = new THREE.TorusGeometry(0.49, 0.038, 8, 20);
      const lowHoop = new THREE.Mesh(hoopGeo, hoopMat);
      lowHoop.rotation.x = Math.PI * 0.5;
      lowHoop.position.y = 0.28;

      const highHoop = new THREE.Mesh(hoopGeo, hoopMat);
      highHoop.rotation.x = Math.PI * 0.5;
      highHoop.position.y = 0.88;

      const coreMat = new THREE.MeshStandardMaterial({
        color: 0xffc845,
        emissive: 0xff6214,
        emissiveIntensity: 1.5,
        roughness: 0.22,
        metalness: 0.1,
      });
      pulseMaterials.push(coreMat);

      const emberTop = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), coreMat);
      emberTop.position.y = 1.24;

      const glowHalo = this.createGlowHaloSprite(0xff8424, 1.35, 0.72);
      glowHalo.position.y = 1.24;

      const warningRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.74, 0.032, 8, 24),
        new THREE.MeshBasicMaterial({
          color: 0xff7b29,
          transparent: true,
          opacity: 0.58,
          depthWrite: false,
        }),
      );
      warningRing.rotation.x = Math.PI * 0.5;
      warningRing.position.y = 0.08;

      const groundPool = this.createGroundLightPool(0xff8c28, 1.8, 0.42);

      group.add(body, lowHoop, highHoop, emberTop, glowHalo, warningRing, groundPool);
      return {
        type: hazard.type,
        group,
        pulseMaterials,
        warningRing,
        glowHalo,
        glowBaseScale: 1.35,
        groundPool,
        groundPoolBaseOpacity: 0.42,
        phaseOffset,
      };
    }

    if (hazard.type === "steam_geyser") {
      // Sculpted volcanic geothermal vent + glowing spring pool + cyan halo, ground pool & rising steam puffs
      const rockMat = new THREE.MeshStandardMaterial({
        color: 0x76828e,
        map: this.rockPaintTexture,
        roughness: 0.9,
        metalness: 0.08,
        flatShading: true,
      });
      const mound = new THREE.Mesh(
        new THREE.CylinderGeometry(0.68, 1.15, 0.42, 10),
        rockMat,
      );
      mound.position.y = 0.18;
      mound.castShadow = true;
      mound.receiveShadow = true;

      const rim = new THREE.Mesh(
        new THREE.TorusGeometry(0.76, 0.22, 8, 18),
        rockMat,
      );
      rim.rotation.x = Math.PI * 0.5;
      rim.position.y = 0.34;

      const poolMat = new THREE.MeshStandardMaterial({
        color: 0x7ef9ff,
        emissive: 0x1fd8f0,
        emissiveIntensity: 1.2,
        roughness: 0.18,
        metalness: 0.1,
      });
      pulseMaterials.push(poolMat);

      const pool = new THREE.Mesh(
        new THREE.CylinderGeometry(0.62, 0.62, 0.08, 14),
        poolMat,
      );
      pool.position.y = 0.32;

      const glowHalo = this.createGlowHaloSprite(0x46f0ff, 1.85, 0.48);
      glowHalo.position.y = 0.44;

      const groundPool = this.createGroundLightPool(0x32f0ff, 2.1, 0.38);

      const puffGeo = new THREE.SphereGeometry(0.3, 10, 8);
      const steamPuffs: THREE.Mesh[] = [];
      for (let i = 0; i < 4; i++) {
        const puff = new THREE.Mesh(
          puffGeo,
          new THREE.MeshBasicMaterial({
            color: 0xe8ffff,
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
      // Sculpted proximity Spark Mine: dark metallic dome + pulsing crimson LED beacon + crimson halo + glowing sensor ring + fiery ground pool
      const hullMat = new THREE.MeshStandardMaterial({
        color: 0x262d38,
        roughness: 0.36,
        metalness: 0.78,
      });
      const baseRing = new THREE.Mesh(
        new THREE.CylinderGeometry(0.48, 0.58, 0.18, 14),
        hullMat,
      );
      baseRing.position.y = 0.09;
      baseRing.castShadow = true;
      baseRing.receiveShadow = true;

      const dome = new THREE.Mesh(
        new THREE.SphereGeometry(0.44, 14, 10),
        hullMat,
      );
      dome.name = "spark_mine_dome";
      dome.scale.set(1.0, 0.56, 1.0);
      dome.position.y = 0.21;
      dome.castShadow = true;
      dome.receiveShadow = true;

      const collarMat = new THREE.MeshStandardMaterial({
        color: 0x3b4454,
        roughness: 0.34,
        metalness: 0.82,
      });
      const ledCollar = new THREE.Mesh(
        new THREE.TorusGeometry(0.16, 0.036, 8, 16),
        collarMat,
      );
      ledCollar.rotation.x = Math.PI * 0.5;
      ledCollar.position.y = 0.44;

      const beaconMat = new THREE.MeshStandardMaterial({
        color: 0xff3b5c,
        emissive: 0xff1744,
        emissiveIntensity: 1.9,
        roughness: 0.16,
        metalness: 0.1,
      });
      pulseMaterials.push(beaconMat);

      const beacon = new THREE.Mesh(
        new THREE.SphereGeometry(0.135, 12, 10),
        beaconMat,
      );
      beacon.name = "spark_mine_beacon";
      beacon.position.y = 0.51;

      const glowHalo = this.createGlowHaloSprite(0xff2954, 1.18, 0.78);
      glowHalo.position.y = 0.52;

      const prongMat = new THREE.MeshStandardMaterial({
        color: 0x525d70,
        emissive: 0xb91c1c,
        emissiveIntensity: 0.45,
        roughness: 0.34,
        metalness: 0.76,
      });
      pulseMaterials.push(prongMat);

      const prongGeo = new THREE.ConeGeometry(0.06, 0.24, 6);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const prong = new THREE.Mesh(prongGeo, prongMat);
        prong.position.set(Math.cos(a) * 0.44, 0.31, Math.sin(a) * 0.44);
        prong.rotation.set(Math.sin(a) * 0.78, -a, -Math.cos(a) * 0.78);
        prong.castShadow = true;
        group.add(prong);
      }

      const warningRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.88, 0.038, 8, 28),
        new THREE.MeshBasicMaterial({
          color: 0xff4769,
          transparent: true,
          opacity: 0.64,
          depthWrite: false,
        }),
      );
      warningRing.name = "spark_mine_ring";
      warningRing.rotation.x = Math.PI * 0.5;
      warningRing.position.y = 0.08;

      const groundPool = this.createGroundLightPool(0xff3824, 2.2, 0.48);

      group.add(baseRing, dome, ledCollar, beacon, glowHalo, warningRing, groundPool);
      return {
        type: hazard.type,
        group,
        pulseMaterials,
        warningRing,
        glowHalo,
        glowBaseScale: 1.18,
        groundPool,
        groundPoolBaseOpacity: 0.48,
        phaseOffset,
      };
    }

    // 'thorn_patch': Tangled bramble vine coils + sharp conical thorns + glowing magenta spores, halo & ground pool
    const vineMat = new THREE.MeshStandardMaterial({
      color: 0x3b1f3d,
      roughness: 0.85,
      metalness: 0.05,
    });
    const outerCoil = new THREE.Mesh(
      new THREE.TorusGeometry(0.95, 0.11, 8, 22),
      vineMat,
    );
    outerCoil.rotation.x = Math.PI * 0.5;
    outerCoil.position.y = 0.12;
    outerCoil.castShadow = true;

    const innerCoil = new THREE.Mesh(
      new THREE.TorusGeometry(0.55, 0.09, 7, 18),
      vineMat,
    );
    innerCoil.rotation.set(Math.PI * 0.42, 0.4, 0.25);
    innerCoil.position.y = 0.22;

    const thornMat = new THREE.MeshStandardMaterial({
      color: 0x6c246e,
      emissive: 0x420a48,
      emissiveIntensity: 0.4,
      roughness: 0.6,
      metalness: 0.15,
    });
    const sporeMat = new THREE.MeshStandardMaterial({
      color: 0xff62e8,
      emissive: 0xe61fd6,
      emissiveIntensity: 1.35,
      roughness: 0.25,
      metalness: 0.1,
    });
    pulseMaterials.push(sporeMat);

    const thornGeo = new THREE.ConeGeometry(0.11, 0.72, 6);
    const budGeo = new THREE.OctahedronGeometry(0.11, 0);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const rad = i % 2 === 0 ? 0.92 : 0.46;
      const thorn = new THREE.Mesh(thornGeo, thornMat);
      thorn.position.set(Math.cos(a) * rad, 0.34, Math.sin(a) * rad);
      thorn.rotation.set(Math.sin(a) * 0.38, -a, -Math.cos(a) * 0.38);
      thorn.castShadow = true;
      group.add(thorn);

      if (i % 2 === 0) {
        const bud = new THREE.Mesh(budGeo, sporeMat);
        bud.position.set(Math.cos(a) * (rad * 0.85), 0.52, Math.sin(a) * (rad * 0.85));
        group.add(bud);
      }
    }

    const glowHalo = this.createGlowHaloSprite(0xf248e6, 1.72, 0.52);
    glowHalo.position.y = 0.48;

    const groundPool = this.createGroundLightPool(0xe048ff, 1.9, 0.35);

    group.add(outerCoil, innerCoil, glowHalo, groundPool);
    return {
      type: hazard.type,
      group,
      pulseMaterials,
      glowHalo,
      glowBaseScale: 1.72,
      groundPool,
      groundPoolBaseOpacity: 0.35,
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
        const base = visual.glowBaseScale ?? 1.35;
        const s = base * (0.88 + pulse * 0.28);
        visual.glowHalo.scale.set(s, s, 1);
        visual.glowHalo.material.opacity = 0.48 + pulse * 0.36;
      }
      this.pulseGroundPool(visual, pulse);
      return;
    }

    if (visual.type === "spark_mine") {
      const pulse = 0.5 + 0.5 * Math.sin(phase * 2.1);
      const coreMat = visual.pulseMaterials[0];
      const prongMat = visual.pulseMaterials[1];
      if (coreMat) {
        coreMat.emissiveIntensity = 1.15 + pulse * 1.35;
      }
      if (prongMat) {
        prongMat.emissiveIntensity = 0.45 + pulse * 0.75;
      }
      if (visual.warningRing) {
        const ringScale = 0.9 + pulse * 0.28;
        visual.warningRing.scale.set(ringScale, ringScale, 1);
      }
      if (visual.glowHalo) {
        const base = visual.glowBaseScale ?? 1.18;
        const s = base * (0.84 + pulse * 0.38);
        visual.glowHalo.scale.set(s, s, 1);
        visual.glowHalo.material.opacity = 0.44 + pulse * 0.46;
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
    const midPoint = new THREE.Vector3(
      (bridge.start.x + bridge.end.x) * 0.5,
      sampleBridgeDeckY(bridge, 0.5),
      (bridge.start.z + bridge.end.z) * 0.5,
    );

    const rng = createSeededRng((bridge.seed ^ 0x92c41b) >>> 0);

    // 1. Twin anchor gatehouse posts at start & end (rope_bridge_post.glb with sculpted zero-Box fallback)
    const anchorSpecs: ReadonlyArray<{
      name: string;
      pos: Vec3;
      rotY: number;
    }> = [
      { name: "bridge_post_start", pos: bridge.start, rotY: yaw },
      { name: "bridge_post_end", pos: bridge.end, rotY: yaw + Math.PI },
    ];
    for (const sp of anchorSpecs) {
      const postHolder = new THREE.Group();
      postHolder.name = sp.name;
      postHolder.position.set(sp.pos.x, sp.pos.y - 0.14, sp.pos.z);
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
      color: 0xbd8d61,
      map: this.barkPaintTexture,
      roughness: 0.88,
      metalness: 0.03,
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
      const py = sampleBridgeDeckY(bridge, t) - 0.04;
      const pz = bridge.start.z + dz * t;
      const nextT = Math.min(1, t + 0.02);
      const prevT = Math.max(0, t - 0.02);
      const slopeDy =
        sampleBridgeDeckY(bridge, nextT) - sampleBridgeDeckY(bridge, prevT);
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
    const intactRopeGroup = new THREE.Group();
    intactRopeGroup.name = "bridge_intact_ropes";
    const ropeMat = new THREE.MeshStandardMaterial({
      color: 0xc9a873,
      roughness: 0.94,
      metalness: 0.02,
    });
    const curveSegs = Math.max(12, Math.min(28, plankCount));
    const railHeight = 1.05;
    for (const side of [-1, 1] as const) {
      const topPts: THREE.Vector3[] = [];
      const botPts: THREE.Vector3[] = [];
      for (let s = 0; s <= curveSegs; s++) {
        const t = s / curveSegs;
        const deckY = sampleBridgeDeckY(bridge, t);
        const railExtraSag = 4 * t * (1 - t) * Math.min(0.42, span * 0.024);
        const cx = bridge.start.x + dx * t + rightX * (side * (halfWidth + 0.08));
        const cz = bridge.start.z + dz * t + rightZ * (side * (halfWidth + 0.08));
        topPts.push(new THREE.Vector3(cx, deckY + railHeight - railExtraSag, cz));
        botPts.push(new THREE.Vector3(cx, deckY - 0.05, cz));
      }
      const topCurve = new THREE.CatmullRomCurve3(topPts);
      const botCurve = new THREE.CatmullRomCurve3(botPts);
      const topRail = new THREE.Mesh(
        new THREE.TubeGeometry(topCurve, curveSegs, 0.048, 6, false),
        ropeMat,
      );
      topRail.castShadow = true;
      const botCable = new THREE.Mesh(
        new THREE.TubeGeometry(botCurve, curveSegs, 0.036, 5, false),
        ropeMat,
      );
      intactRopeGroup.add(topRail, botCable);

      // Vertical hemp hanger cords tying handrail down to deck cables
      const hangerCount = Math.max(4, Math.floor(span / 1.8));
      const hangerGeo = new THREE.CylinderGeometry(0.018, 0.018, 1.0, 5);
      for (let h = 1; h < hangerCount; h++) {
        const t = h / hangerCount;
        const deckY = sampleBridgeDeckY(bridge, t);
        const railExtraSag = 4 * t * (1 - t) * Math.min(0.42, span * 0.024);
        const topY = deckY + railHeight - railExtraSag;
        const hLen = Math.max(0.25, topY - deckY);
        const cx = bridge.start.x + dx * t + rightX * (side * (halfWidth + 0.08));
        const cz = bridge.start.z + dz * t + rightZ * (side * (halfWidth + 0.08));
        const cord = new THREE.Mesh(hangerGeo, ropeMat);
        cord.position.set(cx, deckY + hLen * 0.5, cz);
        cord.scale.set(1, hLen, 1);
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
    const stoneMat = new THREE.MeshStandardMaterial({
      color: 0xc2b29a,
      map: this.rockPaintTexture,
      roughness: 0.9,
      metalness: 0.03,
      flatShading: true,
    });
    const oakMat = new THREE.MeshStandardMaterial({
      color: 0xa4744e,
      map: this.barkPaintTexture,
      roughness: 0.86,
      metalness: 0.04,
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xc29248,
      roughness: 0.44,
      metalness: 0.55,
    });
    const glowMat = new THREE.MeshStandardMaterial({
      color: 0xffe49e,
      emissive: 0xffa62b,
      emissiveIntensity: 1.35,
      roughness: 0.28,
    });

    const postOffset = Math.max(0.65, halfWidth + 0.08);
    const plinthGeo = new THREE.CylinderGeometry(0.28, 0.36, 0.42, 8);
    const pilingGeo = new THREE.CylinderGeometry(0.15, 0.19, 2.2, 8);
    const collarGeo = new THREE.TorusGeometry(0.18, 0.035, 6, 12);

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
    group.position.set(anchor.position.x, anchor.position.y - 0.12, anchor.position.z);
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

    // Sibling fluttering guild-colored cloth pennants (preserved even after GLB swaps in!)
    const pennantGroup = new THREE.Group();
    pennantGroup.name = "watchtower_guild_pennants";
    const pennantHex = GUILD_PENNANT_COLORS[anchor.guild] ?? 0xf59e0b;
    const pennantMat = new THREE.MeshStandardMaterial({
      color: pennantHex,
      emissive: pennantHex,
      emissiveIntensity: 0.14,
      roughness: 0.68,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    const poleMat = new THREE.MeshStandardMaterial({
      color: 0x7c5438,
      roughness: 0.86,
      metalness: 0.05,
    });
    const finialMat = new THREE.MeshStandardMaterial({
      color: 0xd9a74a,
      roughness: 0.38,
      metalness: 0.62,
    });

    const clothGeo = createSwallowtailClothGeometry(0.95, 0.42, 6);
    const poleGeo = new THREE.CylinderGeometry(0.032, 0.044, 1.12, 7);
    const finialGeo = new THREE.SphereGeometry(0.065, 8, 6);

    const pennantOffsets: ReadonlyArray<{ x: number; z: number; rotY: number; phase: number }> = [
      { x: -1.04, z: 1.04, rotY: 0.22, phase: anchor.position.x * 0.41 },
      { x: 1.04, z: -1.04, rotY: -0.35, phase: anchor.position.z * 0.53 + 1.9 },
    ];
    for (let i = 0; i < pennantOffsets.length; i++) {
      const po = pennantOffsets[i];
      if (!po) continue;
      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.set(po.x, 5.05, po.z);
      const finial = new THREE.Mesh(finialGeo, finialMat);
      finial.position.set(po.x, 5.64, po.z);
      const cloth = new THREE.Mesh(clothGeo, pennantMat);
      cloth.name = `guild_pennant_${anchor.guild}_${i}`;
      cloth.position.set(po.x, 5.32, po.z);
      cloth.rotation.y = po.rotY;
      cloth.castShadow = true;
      pennantGroup.add(pole, finial, cloth);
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
    const stoneMat = new THREE.MeshStandardMaterial({
      color: 0xd0be9f,
      map: this.rockPaintTexture,
      roughness: 0.88,
      metalness: 0.04,
      flatShading: true,
    });
    const timberMat = new THREE.MeshStandardMaterial({
      color: 0xa67852,
      map: this.barkPaintTexture,
      roughness: 0.84,
      metalness: 0.05,
      flatShading: true,
    });
    const roofMat = new THREE.MeshStandardMaterial({
      color: 0x8f3a2c,
      roughness: 0.8,
      metalness: 0.06,
      flatShading: true,
    });

    // Tier 1: tapered octagonal sandstone foundation
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(1.18, 1.38, 1.65, 8),
      stoneMat,
    );
    base.position.y = 0.825;
    base.castShadow = true;
    base.receiveShadow = true;

    // Tier 2: timber-framed shaft with 4 corner pilings
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.95, 1.08, 2.05, 8),
      timberMat,
    );
    shaft.position.y = 2.65;
    shaft.castShadow = true;
    shaft.receiveShadow = true;

    const strutGeo = new THREE.CylinderGeometry(0.11, 0.13, 2.15, 7);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
      const strut = new THREE.Mesh(strutGeo, timberMat);
      strut.position.set(Math.cos(a) * 1.02, 2.65, Math.sin(a) * 1.02);
      strut.castShadow = true;
      bodyGroup.add(strut);
    }

    // Tier 3: overhanging deck + crenellated parapet ring + watch canopy
    const deck = new THREE.Mesh(
      new THREE.CylinderGeometry(1.42, 1.18, 0.36, 8),
      timberMat,
    );
    deck.position.y = 3.82;
    deck.castShadow = true;
    deck.receiveShadow = true;

    const parapet = new THREE.Mesh(
      new THREE.TorusGeometry(1.24, 0.18, 6, 8),
      stoneMat,
    );
    parapet.rotation.x = Math.PI * 0.5;
    parapet.position.y = 4.18;
    parapet.castShadow = true;

    const canopy = new THREE.Mesh(
      new THREE.ConeGeometry(1.25, 0.95, 8),
      roofMat,
    );
    canopy.position.y = 5.05;
    canopy.castShadow = true;

    bodyGroup.add(base, shaft, deck, parapet, canopy);
  }
}
