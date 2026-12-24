import * as THREE from "three";
import {
  chunkKey,
  createSeededRng,
  meshChunkSurfaceNets,
  type CarveOp,
  type ChunkMeshData,
  type SdfWorld,
  type ThemeId,
  type Vec3,
} from "@critter/shared";
import type { GraphicsQuality } from "./graphicsConfig.js";
import { parseChunkKey } from "./terrainMeshWorker.js";
import { TerrainMeshWorkerClient } from "./terrainMeshWorkerClient.js";
import { drawTiledCanvas as drawTiled } from "./vfxShared.js";

const UV_SCALE = 0.24;
const HIGH_PAINT_TEX_SIZE = 2048;
const MED_PAINT_TEX_SIZE = 1024;
const LOW_PAINT_TEX_SIZE = 512;
const SW_PAINT_TEX_SIZE = 256;
const HEADLESS_TEX_SIZE = 64;
const MAX_RELIEF_TEX_SIZE = 512;

export interface TerrainRendererOptions {
  readonly isSoftwareGl?: boolean;
  readonly maxAnisotropy?: number;
  readonly quality?: GraphicsQuality;
}

/**
 * Resolve painterly terrain canvas synthesis resolution from GraphicsQuality, software GL flag,
 * and DOM availability (`2048` desktop High/Ultra, `1024` Medium, `512` Low, `256` software GL, `64` headless).
 */
export function resolveTerrainTextureResolution(
  quality?: GraphicsQuality,
  isSoftwareGl = false,
  hasDocument: boolean = typeof document !== "undefined",
): number {
  if (!hasDocument) {
    return HEADLESS_TEX_SIZE;
  }
  if (isSoftwareGl) {
    return SW_PAINT_TEX_SIZE;
  }
  switch (quality) {
    case "low":
      return LOW_PAINT_TEX_SIZE;
    case "medium":
      return MED_PAINT_TEX_SIZE;
    case "high":
    case "ultra":
    default:
      return HIGH_PAINT_TEX_SIZE;
  }
}

interface TerrainBiomePalette {
  readonly grassSeed: number;
  readonly cliffSeed: number;
  readonly detailSeedOffset: number;
  readonly strataBands: number;
  readonly normalStrength: number;
  readonly grassBase: string;
  readonly grassWashes: readonly string[];
  readonly grassDabs: readonly string[];
  readonly grassShadow: string;
  readonly grassBladeSun: string;
  readonly grassBladeSunTip: string;
  readonly grassBladeShade: string;
  readonly grassBladeShadeTip: string;
  readonly cloverLeafA: string;
  readonly cloverLeafB: string;
  readonly cloverDot: string;
  readonly cliffBase: string;
  readonly strataPalette: readonly string[];
  readonly cliffBrushTones: readonly string[];
  readonly seamShadow: string;
  readonly seamHighlight: string;
  readonly seamCrack: string;
  readonly jointHighlight: string;
  readonly jointCrack: string;
  readonly jointChip: string;
  readonly headlessGrassRgb: readonly [number, number, number];
  readonly headlessCliffRgb: readonly [number, number, number];
}

const TERRAIN_BIOME_PALETTES: Readonly<Record<ThemeId, TerrainBiomePalette>> = {
  emerald_spire: {
    grassSeed: 104729,
    cliffSeed: 209713,
    detailSeedOffset: 1.3,
    strataBands: 8,
    normalStrength: 1.55,
    grassBase: "#9ea252",
    grassWashes: [
      "#c8bc68",
      "#b4ac58",
      "#9ea252",
      "#848e4c",
      "#647448",
      "#76844b",
    ],
    grassDabs: [
      "#d2c672",
      "#c4b864",
      "#aba654",
      "#92994f",
      "#78844a",
      "#5f6e44",
      "#4f603d",
    ],
    grassShadow: "#4a5a3a",
    grassBladeSun: "#d4c872",
    grassBladeSunTip: "#ece296",
    grassBladeShade: "#98a054",
    grassBladeShadeTip: "#b6ba64",
    cloverLeafA: "#a6ab58",
    cloverLeafB: "#768248",
    cloverDot: "#f4f6b8",
    cliffBase: "#c4814e",
    strataPalette: [
      "#d7a464",
      "#c47c4b",
      "#cf9458",
      "#a45a3a",
      "#dfb677",
      "#b56942",
      "#cc8b52",
      "#9d5437",
    ],
    cliffBrushTones: [
      "#e9c88c",
      "#d8a463",
      "#c17847",
      "#9f5536",
      "#824129",
      "#e3ba7c",
    ],
    seamShadow: "#6f3a24",
    seamHighlight: "#f2d69f",
    seamCrack: "#3b2016",
    jointHighlight: "#efd098",
    jointCrack: "#412418",
    jointChip: "#3a1f14",
    headlessGrassRgb: [0.54, 0.76, 0.46],
    headlessCliffRgb: [0.82, 0.54, 0.34],
  },
  canyon_arch: {
    grassSeed: 154859,
    cliffSeed: 263911,
    detailSeedOffset: 4.1,
    strataBands: 10,
    normalStrength: 1.85,
    grassBase: "#b5a65c",
    grassWashes: [
      "#e2d07c",
      "#cab566",
      "#b5a65c",
      "#8d9254",
      "#6c7a4d",
      "#9ea05a",
    ],
    grassDabs: [
      "#e6d586",
      "#d5be6c",
      "#b8a45b",
      "#959852",
      "#74824e",
      "#5d6d46",
      "#c9ad64",
    ],
    grassShadow: "#5b5836",
    grassBladeSun: "#e8d688",
    grassBladeSunTip: "#f8eab0",
    grassBladeShade: "#b5b064",
    grassBladeShadeTip: "#d2c87a",
    cloverLeafA: "#c8bf6c",
    cloverLeafB: "#899452",
    cloverDot: "#ffe29a",
    cliffBase: "#b85535",
    strataPalette: [
      "#d97848",
      "#bc5032",
      "#e69f62",
      "#943924",
      "#cc633a",
      "#a8432a",
      "#df8852",
      "#832e1e",
    ],
    cliffBrushTones: [
      "#f0b87c",
      "#db7b4a",
      "#b94d30",
      "#913622",
      "#6e2518",
      "#e89a5e",
    ],
    seamShadow: "#5e2214",
    seamHighlight: "#f6c88e",
    seamCrack: "#32120b",
    jointHighlight: "#f2be84",
    jointCrack: "#38150e",
    jointChip: "#2d100a",
    headlessGrassRgb: [0.72, 0.65, 0.36],
    headlessCliffRgb: [0.76, 0.35, 0.22],
  },
  twin_pillars: {
    grassSeed: 192837,
    cliffSeed: 318271,
    detailSeedOffset: 7.4,
    strataBands: 7,
    normalStrength: 1.65,
    grassBase: "#68b584",
    grassWashes: [
      "#b6e69c",
      "#90d490",
      "#68b584",
      "#4d987c",
      "#326d6a",
      "#408474",
    ],
    grassDabs: [
      "#c4eeaa",
      "#9edda0",
      "#76c28a",
      "#59a682",
      "#3f8476",
      "#2d6462",
      "#84cf92",
    ],
    grassShadow: "#285858",
    grassBladeSun: "#bce8a2",
    grassBladeSunTip: "#ddf8c4",
    grassBladeShade: "#7bc790",
    grassBladeShadeTip: "#a0dca6",
    cloverLeafA: "#96db9a",
    cloverLeafB: "#4e9a7e",
    cloverDot: "#e6fff8",
    cliffBase: "#7a8691",
    strataPalette: [
      "#94a0aa",
      "#73808c",
      "#a6b0b6",
      "#586470",
      "#86929c",
      "#64707c",
      "#9ca6ae",
      "#4b5662",
    ],
    cliffBrushTones: [
      "#bec6cc",
      "#94a0aa",
      "#75828e",
      "#596572",
      "#414c58",
      "#aeb8be",
    ],
    seamShadow: "#394450",
    seamHighlight: "#ced6dc",
    seamCrack: "#202730",
    jointHighlight: "#c8d2d8",
    jointCrack: "#262f38",
    jointChip: "#1d242c",
    headlessGrassRgb: [0.42, 0.72, 0.54],
    headlessCliffRgb: [0.5, 0.54, 0.59],
  },
  mountain_spine: {
    grassSeed: 246813,
    cliffSeed: 374923,
    detailSeedOffset: 10.9,
    strataBands: 9,
    normalStrength: 1.75,
    grassBase: "#6a9e7e",
    grassWashes: [
      "#bdd6ca",
      "#96beaa",
      "#6a9e7e",
      "#50806e",
      "#375e5c",
      "#78ab90",
    ],
    grassDabs: [
      "#cde2d8",
      "#a6c9b8",
      "#7db094",
      "#5e9078",
      "#467466",
      "#335756",
      "#8ebca4",
    ],
    grassShadow: "#2c4c4e",
    grassBladeSun: "#bdd8cc",
    grassBladeSunTip: "#e4f2ee",
    grassBladeShade: "#82b49a",
    grassBladeShadeTip: "#a8d0bc",
    cloverLeafA: "#9cc8b2",
    cloverLeafB: "#548872",
    cloverDot: "#f2f8ff",
    cliffBase: "#788496",
    strataPalette: [
      "#9aa6b8",
      "#707d90",
      "#b0bac8",
      "#535f72",
      "#8592a6",
      "#626f82",
      "#a3aebe",
      "#465162",
    ],
    cliffBrushTones: [
      "#cad4e0",
      "#9aa6b8",
      "#748094",
      "#586478",
      "#3f4858",
      "#b6c0ce",
    ],
    seamShadow: "#384152",
    seamHighlight: "#d4dce8",
    seamCrack: "#1e2430",
    jointHighlight: "#ccd6e4",
    jointCrack: "#242b38",
    jointChip: "#1a202a",
    headlessGrassRgb: [0.44, 0.64, 0.52],
    headlessCliffRgb: [0.48, 0.53, 0.62],
  },
};

function getTerrainBiomePalette(theme: ThemeId): TerrainBiomePalette {
  return TERRAIN_BIOME_PALETTES[theme] ?? TERRAIN_BIOME_PALETTES.emerald_spire;
}

/**
 * Deterministically derive a seamless toroidal tangent-space RGBA normal map from a
 * heightfield RGBA buffer (using the R channel) via a 3x3 Sobel gradient operator.
 * Oriented for WebGL OpenGL flipY = true UV convention (+py goes down canvas = -v,
 * so -dh/dv = +dy and upward-facing rock ledges encode ny > 128).
 */
export function buildSobelNormalMapData(
  heightRgba: Uint8Array,
  size: number,
  strength = 1.7,
): Uint8Array {
  const safeSize = Math.max(2, Math.floor(Number.isFinite(size) ? size : 2));
  const safeStrength =
    Number.isFinite(strength) && strength > 0 ? strength : 1.7;
  const out = new Uint8Array(safeSize * safeSize * 4);

  const sampleH = (x: number, y: number): number => {
    const wx = ((x % safeSize) + safeSize) % safeSize;
    const wy = ((y % safeSize) + safeSize) % safeSize;
    return (heightRgba[(wy * safeSize + wx) * 4] ?? 128) / 255;
  };

  for (let py = 0; py < safeSize; py++) {
    for (let px = 0; px < safeSize; px++) {
      const tl = sampleH(px - 1, py - 1);
      const t = sampleH(px, py - 1);
      const tr = sampleH(px + 1, py - 1);
      const l = sampleH(px - 1, py);
      const r = sampleH(px + 1, py);
      const bl = sampleH(px - 1, py + 1);
      const b = sampleH(px, py + 1);
      const br = sampleH(px + 1, py + 1);

      const dx = tr + 2 * r + br - (tl + 2 * l + bl);
      const dy = bl + 2 * b + br - (tl + 2 * t + tr);

      const nx = -dx * safeStrength;
      const ny = dy * safeStrength;
      const nz = 1.0;
      const invLen = 1 / Math.hypot(nx, ny, nz);

      const outIdx = (py * safeSize + px) * 4;
      out[outIdx] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
      out[outIdx + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
      out[outIdx + 2] = Math.round((nz * invLen * 0.5 + 0.5) * 255);
      out[outIdx + 3] = 255;
    }
  }

  return out;
}

/** Smooth isotropic periodic organic height sample in [0, 1] for turf, soil, sand & snow. */
function sampleOrganicGroundHeight(
  u: number,
  v: number,
  seedOffset: number,
): number {
  const tau = Math.PI * 2;
  const a = u * tau;
  const b = v * tau;
  const s1 = seedOffset * 1.13;
  const s2 = seedOffset * 1.91 + 0.7;
  const s3 = seedOffset * 2.63 - 1.2;

  // Symmetric domain-warped broad turf mounds (isotropic X/Y gradients, zero masonry seams)
  const warpX =
    Math.sin(b * 2 + s1) * 0.36 + Math.cos(a * 2 - b * 2 + s2) * 0.18;
  const warpY =
    Math.sin(a * 2 - s1) * 0.36 + Math.cos(b * 2 + a * 2 - s2) * 0.18;

  const broad =
    Math.sin(a * 2 + warpX + s1) * Math.cos(b * 2 + warpY - s1) * 0.24 +
    Math.sin(a * 3 + b * 2 + s2) * 0.095 +
    Math.cos(b * 3 - a * 2 + s2) * 0.095;

  // Medium organic grass clumps and rolling coastal sand ripples
  const clump =
    Math.sin(a * 4 - b * 3 + s3) * 0.068 +
    Math.cos(b * 4 + a * 3 - s3) * 0.068 +
    Math.sin(a * 5 + b * 5 + s1 * 1.4) * Math.cos(a * 5 - b * 5 + s2) * 0.055;

  // Gentle fine pebble & turf micro-grain (continuous periodic harmonics, zero sharp spikes)
  const fine =
    Math.sin(a * 7 - b * 6 + s2 * 1.7) * 0.03 +
    Math.cos(b * 7 + a * 6 - s1 * 1.3) * 0.03 +
    Math.sin(a * 9 + b * 8 - s3 * 0.8) * 0.016 +
    Math.cos(b * 9 - a * 8 + s1 * 0.9) * 0.016;

  return Math.max(0, Math.min(1, 0.5 + broad + clump + fine));
}

/**
 * Deterministically generate a seamless toroidal single-channel organic ground relief buffer
 * for channel B of the packed terrain relief texture (smooth isotropic turf/soil/sand height
 * with zero horizontal strata seams or vertical masonry joints).
 */
export function buildOrganicGroundHeightData(
  size: number,
  seedOffset: number,
): Uint8Array {
  const safeSize = Math.max(2, Math.floor(Number.isFinite(size) ? size : 2));
  const safeSeed = Number.isFinite(seedOffset) ? seedOffset : 0;
  const out = new Uint8Array(safeSize * safeSize);

  for (let py = 0; py < safeSize; py++) {
    const v = py / safeSize;
    for (let px = 0; px < safeSize; px++) {
      const u = px / safeSize;
      out[py * safeSize + px] = Math.round(
        sampleOrganicGroundHeight(u, v, safeSeed) * 255,
      );
    }
  }

  return out;
}

/** Deterministic seamless 2D periodic micro-noise in [0, 1] for crisp tileable cliff grain. */
function samplePeriodicDetail(u: number, v: number, seedOffset: number): number {
  const tau = Math.PI * 2;
  const a = u * tau;
  const b = v * tau;

  // Soft undulating sedimentary rock grain + organic stone speckles
  const strata =
    Math.sin(b * 3 + Math.sin(a * 2 + seedOffset) * 0.72) * 0.2 +
    Math.sin(b * 7 - Math.cos(a * 3 - seedOffset) * 0.55) * 0.12;
  const organic =
    Math.sin(a * 5 + b * 4 + seedOffset) * Math.cos(a * 4 - b * 6) * 0.22 +
    Math.sin(a * 11 - b * 9 + seedOffset * 1.7) * 0.13 +
    Math.cos(a * 17 + b * 15 - seedOffset * 0.9) * 0.09;

  // Fine periodic mineral grain
  const ix = Math.floor(u * 64) & 63;
  const iy = Math.floor(v * 64) & 63;
  const h =
    Math.sin(ix * 127.1 + iy * 311.7 + seedOffset * 74.7) * 43758.5453123;
  const grain = (h - Math.floor(h) - 0.5) * 0.18;

  return Math.max(0, Math.min(1, 0.5 + strata + organic + grain));
}

/** Build deterministic uneven sedimentary strata band offsets in [0, 1] for natural rock layering. */
function buildStrataBandOffsets(
  rng: () => number,
  strataCount: number,
): number[] {
  const weights: number[] = [];
  let sum = 0;
  for (let i = 0; i < strataCount; i++) {
    const w = 0.62 + rng() * 0.86;
    weights.push(w);
    sum += w;
  }
  const offsets: number[] = [0];
  let acc = 0;
  for (let i = 0; i < strataCount; i++) {
    acc += (weights[i] ?? 1) / Math.max(sum, 0.001);
    offsets.push(i === strataCount - 1 ? 1 : acc);
  }
  return offsets;
}

/** Seamless undulating geological sedimentary strata seam Y position (in pixels). */
function sampleGeologicalStrataPx(
  band: number,
  u: number,
  size: number,
  bandOffsets: readonly number[],
  seedOffset: number,
): number {
  const strataCount = Math.max(1, bandOffsets.length - 1);
  const tau = Math.PI * 2;
  const cycle = Math.floor(band / strataCount);
  const wrappedBand = ((band % strataCount) + strataCount) % strataCount;
  const baseFrac = bandOffsets[wrappedBand] ?? wrappedBand / strataCount;
  const baseY = (cycle + baseFrac) * size;
  const wave =
    Math.sin(u * tau * 1 + wrappedBand * 2.15 + seedOffset) * (size * 0.022) +
    Math.cos(u * tau * 2 - wrappedBand * 1.65 + seedOffset * 0.7) *
      (size * 0.013) +
    Math.sin(u * tau * 4 + wrappedBand * 3.05 - seedOffset * 0.45) *
      (size * 0.0052);
  return baseY + wave;
}

interface CragFracturePoint {
  readonly dx: number;
  readonly dy: number;
}

interface CragFractureSpec {
  readonly originX: number;
  readonly originY: number;
  readonly points: readonly CragFracturePoint[];
  readonly branchFromIdx: number;
  readonly branchPoints: readonly CragFracturePoint[];
  readonly width: number;
  readonly prominence: number;
  readonly margin: number;
}

/** Generate sparse irregular angled geological rock crag fissures (zero brick masonry grid). */
function buildCliffCragSpecs(
  rng: () => number,
  size: number,
  strataCount: number,
): CragFractureSpec[] {
  const crags: CragFractureSpec[] = [];
  const count = Math.max(9, Math.min(14, strataCount + 3));

  for (let i = 0; i < count; i++) {
    const originX = rng() * size;
    const originY = rng() * size;
    // Always angled diagonally (24°–62° from vertical) to evoke natural tectonic rock cleavage
    const tiltDir = rng() < 0.5 ? -1 : 1;
    const baseAngle = Math.PI * 0.5 + tiltDir * (0.42 + rng() * 0.66);
    const segCount = 3 + Math.floor(rng() * 3);
    const totalLen = size * (0.14 + rng() * 0.17);
    const segLen = totalLen / segCount;

    const points: CragFracturePoint[] = [{ dx: 0, dy: 0 }];
    let curX = 0;
    let curY = 0;
    let maxRadius = 10;

    for (let s = 0; s < segCount; s++) {
      const jitter = (rng() - 0.5) * 0.52;
      const segAngle = baseAngle + jitter;
      const stepLen = segLen * (0.75 + rng() * 0.5);
      curX += Math.cos(segAngle) * stepLen;
      curY += Math.sin(segAngle) * stepLen;
      points.push({ dx: curX, dy: curY });
      maxRadius = Math.max(maxRadius, Math.hypot(curX, curY) + 10);
    }

    // Optional short acute secondary cleavage fork on ~45% of fractures
    const branchPoints: CragFracturePoint[] = [];
    const branchFromIdx = Math.max(1, Math.floor(points.length * 0.5));
    if (rng() < 0.48) {
      const forkAnchor = points[branchFromIdx] ?? { dx: 0, dy: 0 };
      const forkAngle = baseAngle + -tiltDir * (0.48 + rng() * 0.42);
      const forkLen = totalLen * (0.28 + rng() * 0.22);
      const fx1 = forkAnchor.dx + Math.cos(forkAngle) * forkLen * 0.52;
      const fy1 = forkAnchor.dy + Math.sin(forkAngle) * forkLen * 0.52;
      const fx2 =
        fx1 + Math.cos(forkAngle + (rng() - 0.5) * 0.35) * forkLen * 0.55;
      const fy2 =
        fy1 + Math.sin(forkAngle + (rng() - 0.5) * 0.35) * forkLen * 0.55;
      branchPoints.push(
        { dx: forkAnchor.dx, dy: forkAnchor.dy },
        { dx: fx1, dy: fy1 },
        { dx: fx2, dy: fy2 },
      );
      maxRadius = Math.max(maxRadius, Math.hypot(fx2, fy2) + 10);
    }

    crags.push({
      originX,
      originY,
      points,
      branchFromIdx,
      branchPoints,
      width: (size / 512) * (1.45 + rng() * 1.05),
      prominence: 0.62 + rng() * 0.38,
      margin: maxRadius,
    });
  }

  return crags;
}

/** Bake a seamless hand-painted biome meadow/turf texture (up to 2048x2048) with tufts and accents. */
function paintGrassCanvas(
  canvas: HTMLCanvasElement,
  palette: TerrainBiomePalette,
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return;
  }
  const size = canvas.width;
  const pxScale = size / 512;
  const rng = createSeededRng(palette.grassSeed);

  ctx.fillStyle = palette.grassBase;
  ctx.fillRect(0, 0, size, size);

  // Layer 1: Broad organic biome turf washes
  const washColors = palette.grassWashes;
  for (let i = 0; i < 64; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const rx = (36 + rng() * 62) * pxScale;
    const ry = (22 + rng() * 44) * pxScale;
    const angle = rng() * Math.PI;
    const color =
      washColors[Math.floor(rng() * washColors.length)] ?? palette.grassBase;
    const alpha = 0.2 + rng() * 0.2;
    const margin = Math.max(rx, ry) + 6 * pxScale;

    drawTiled(size, x, y, margin, (dx, dy) => {
      ctx.save();
      ctx.translate(dx, dy);
      ctx.rotate(angle);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });
  }

  // Layer 2: Directional layered gouache brush dabs creating painterly meadow texture
  const dabColors = palette.grassDabs;
  for (let i = 0; i < 230; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const len = (16 + rng() * 34) * pxScale;
    const wid = (6 + rng() * 12) * pxScale;
    const angle = (rng() - 0.5) * 1.15 - 0.25;
    const color =
      dabColors[Math.floor(rng() * dabColors.length)] ?? palette.grassBase;
    const alpha = 0.28 + rng() * 0.26;
    const margin = len + 6 * pxScale;

    drawTiled(size, x, y, margin, (dx, dy) => {
      ctx.save();
      ctx.translate(dx, dy);
      ctx.rotate(angle);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(0, 0, len * 0.5, wid * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });
  }

  // Layer 3: Crisp hand-painted grass-blade tufts with soft cool base shadows
  for (let i = 0; i < 210; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const blades = 3 + Math.floor(rng() * 3);
    const scale = (0.78 + rng() * 0.65) * pxScale;
    const isSunlit = rng() > 0.42;
    const bladeMain = isSunlit ? palette.grassBladeSun : palette.grassBladeShade;
    const bladeTip = isSunlit
      ? palette.grassBladeSunTip
      : palette.grassBladeShadeTip;
    const margin = 24 * scale;

    drawTiled(size, x, y, margin, (dx, dy) => {
      ctx.save();
      ctx.translate(dx, dy);
      ctx.globalAlpha = 0.26;
      ctx.fillStyle = palette.grassShadow;
      ctx.beginPath();
      ctx.ellipse(0, 2 * scale, 7.5 * scale, 3.2 * scale, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 0.54;
      ctx.lineCap = "round";
      for (let b = 0; b < blades; b++) {
        const spread = (b - (blades - 1) * 0.5) * 4.4 * scale;
        const height = (9 + ((b * 7 + i) % 5) * 2.1) * scale;
        const lean = spread * 1.35 + (isSunlit ? 1.8 : -1.4) * scale;
        ctx.strokeStyle = b === 1 ? bladeTip : bladeMain;
        ctx.lineWidth = (2.1 - b * 0.15) * scale;
        ctx.beginPath();
        ctx.moveTo(spread * 0.4, 1.5 * scale);
        ctx.quadraticCurveTo(
          spread * 0.7 + lean * 0.35,
          -height * 0.55,
          lean,
          -height,
        );
        ctx.stroke();
      }
      ctx.restore();
    });
  }

  // Layer 4: Tiny storybook clover leaf clusters & biome ground accents
  for (let i = 0; i < 58; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const clusterScale = (0.8 + rng() * 0.55) * pxScale;
    const rot = rng() * Math.PI * 2;
    const hasAccentDot = rng() > 0.55;
    const margin = 16 * clusterScale;

    drawTiled(size, x, y, margin, (dx, dy) => {
      ctx.save();
      ctx.translate(dx, dy);
      ctx.rotate(rot);
      ctx.globalAlpha = 0.46;
      for (let leaf = 0; leaf < 3; leaf++) {
        const a = (leaf * Math.PI * 2) / 3;
        ctx.fillStyle = leaf === 0 ? palette.cloverLeafA : palette.cloverLeafB;
        ctx.beginPath();
        ctx.ellipse(
          Math.cos(a) * 3.8 * clusterScale,
          Math.sin(a) * 3.8 * clusterScale,
          3.4 * clusterScale,
          2.6 * clusterScale,
          a,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
      if (hasAccentDot) {
        ctx.globalAlpha = 0.78;
        ctx.fillStyle = palette.cloverDot;
        ctx.beginPath();
        ctx.arc(0, 0, 1.7 * clusterScale, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    });
  }

  ctx.globalAlpha = 1.0;
}

/**
 * Bake 512x512 seamless natural sculpted geological rock strata albedo + matching relief
 * bump & roughness maps (organic wavy sedimentary shelves, weathered polygonal rock facets,
 * and sparse irregular diagonal crag fractures — zero rectangular brick masonry grid).
 */
function paintCliffAndReliefCanvases(
  cliffCanvas: HTMLCanvasElement,
  bumpCanvas: HTMLCanvasElement,
  roughCanvas: HTMLCanvasElement,
  palette: TerrainBiomePalette,
): void {
  const cliffCtx = cliffCanvas.getContext("2d");
  const bumpCtx = bumpCanvas.getContext("2d");
  const roughCtx = roughCanvas.getContext("2d");
  if (!cliffCtx || !bumpCtx || !roughCtx) {
    return;
  }

  const size = cliffCanvas.width;
  const pxScale = size / 512;
  const strataCount = palette.strataBands;
  const rng = createSeededRng(palette.cliffSeed);
  const bandOffsets = buildStrataBandOffsets(rng, strataCount);
  const crags = buildCliffCragSpecs(rng, size, strataCount);

  // 1. Seed base fine geological stone grain into bump & roughness pixel buffers
  const bumpImg = bumpCtx.createImageData(size, size);
  const roughImg = roughCtx.createImageData(size, size);
  for (let py = 0; py < size; py++) {
    const v = py / size;
    for (let px = 0; px < size; px++) {
      const u = px / size;
      const idx = (py * size + px) * 4;
      const h = samplePeriodicDetail(u, v, palette.detailSeedOffset);
      const bumpByte = Math.round((0.5 + h * 0.34) * 255);
      bumpImg.data[idx] = bumpByte;
      bumpImg.data[idx + 1] = bumpByte;
      bumpImg.data[idx + 2] = bumpByte;
      bumpImg.data[idx + 3] = 255;

      const r = samplePeriodicDetail(u, v, palette.detailSeedOffset + 8.4);
      const roughByte = Math.round((0.68 + r * 0.24) * 255);
      roughImg.data[idx] = roughByte;
      roughImg.data[idx + 1] = roughByte;
      roughImg.data[idx + 2] = roughByte;
      roughImg.data[idx + 3] = 255;
    }
  }
  bumpCtx.putImageData(bumpImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);

  // 2. Fill undulating organic sedimentary rock strata bands across cliff albedo & gentle relief steps
  const strataPalette = palette.strataPalette;
  const steps = 64;
  cliffCtx.fillStyle = palette.cliffBase;
  cliffCtx.fillRect(0, 0, size, size);

  for (let band = -1; band <= strataCount; band++) {
    const color =
      strataPalette[
        ((band % strataPalette.length) + strataPalette.length) %
          strataPalette.length
      ] ?? palette.cliffBase;

    const traceBandPath = (ctx: CanvasRenderingContext2D): void => {
      ctx.beginPath();
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const x = u * size;
        const y = sampleGeologicalStrataPx(
          band,
          u,
          size,
          bandOffsets,
          palette.detailSeedOffset,
        );
        if (s === 0) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
      }
      for (let s = steps; s >= 0; s--) {
        const u = s / steps;
        const x = u * size;
        const y = sampleGeologicalStrataPx(
          band + 1,
          u,
          size,
          bandOffsets,
          palette.detailSeedOffset,
        );
        ctx.lineTo(x, y);
      }
      ctx.closePath();
    };

    cliffCtx.fillStyle = color;
    traceBandPath(cliffCtx);
    cliffCtx.fill();

    // Subtle elevation step between geological strata layers for natural sculpted rock depth
    bumpCtx.save();
    bumpCtx.globalAlpha = 0.16;
    bumpCtx.fillStyle =
      ((band % 3) + 3) % 3 === 0
        ? "#dcdcdc"
        : ((band % 3) + 3) % 3 === 1
          ? "#a8a8a8"
          : "#888888";
    traceBandPath(bumpCtx);
    bumpCtx.fill();
    bumpCtx.restore();
  }

  // 3. Broad painterly mineral strata washes & sculpted angular weathered rock facets
  const brushTones = palette.cliffBrushTones;
  for (let i = 0; i < 165; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const rx = (22 + rng() * 52) * pxScale;
    const ry = (5.5 + rng() * 13) * pxScale;
    const angle = (rng() - 0.5) * 0.28;
    const tone =
      brushTones[Math.floor(rng() * brushTones.length)] ?? palette.cliffBase;
    const alpha = 0.14 + rng() * 0.2;
    const margin = rx + 8;

    drawTiled(size, x, y, margin, (dx, dy) => {
      cliffCtx.save();
      cliffCtx.translate(dx, dy);
      cliffCtx.rotate(angle);
      cliffCtx.globalAlpha = alpha;
      cliffCtx.fillStyle = tone;
      cliffCtx.beginPath();
      cliffCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      cliffCtx.fill();
      cliffCtx.restore();

      bumpCtx.save();
      bumpCtx.translate(dx, dy);
      bumpCtx.rotate(angle);
      bumpCtx.globalAlpha = 0.12;
      bumpCtx.fillStyle = i % 2 === 0 ? "#dedede" : "#6c6c6c";
      bumpCtx.beginPath();
      bumpCtx.ellipse(0, 0, rx * 0.82, ry * 0.72, 0, 0, Math.PI * 2);
      bumpCtx.fill();
      bumpCtx.restore();
    });
  }

  // Sculpted weathered angular rock facets (4-5 sided beveled rock planes for crisp sunlit depth)
  for (let i = 0; i < 68; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const radX = (15 + rng() * 28) * pxScale;
    const radY = (9 + rng() * 18) * pxScale;
    const rot = (rng() - 0.5) * 0.65;
    const sides = rng() < 0.5 ? 4 : 5;
    const isRaised = i % 2 === 0;
    const facetTone =
      brushTones[
        isRaised
          ? Math.floor(rng() * 2)
          : 2 + Math.floor(rng() * Math.max(1, brushTones.length - 2))
      ] ?? palette.cliffBase;
    const facetAlpha = 0.14 + rng() * 0.15;
    const verts: Array<{ px: number; py: number }> = [];
    for (let v = 0; v < sides; v++) {
      const a = (v / sides) * Math.PI * 2 + (rng() - 0.5) * 0.36;
      const rJitter = 0.72 + rng() * 0.44;
      verts.push({
        px: Math.cos(a) * radX * rJitter,
        py: Math.sin(a) * radY * rJitter,
      });
    }
    const margin = Math.max(radX, radY) * 1.35 + 6;

    drawTiled(size, x, y, margin, (dx, dy) => {
      const drawPoly = (ctx: CanvasRenderingContext2D): void => {
        ctx.beginPath();
        for (let v = 0; v < verts.length; v++) {
          const pt = verts[v];
          if (!pt) continue;
          if (v === 0) {
            ctx.moveTo(pt.px, pt.py);
          } else {
            ctx.lineTo(pt.px, pt.py);
          }
        }
        ctx.closePath();
        ctx.fill();
      };

      cliffCtx.save();
      cliffCtx.translate(dx, dy);
      cliffCtx.rotate(rot);
      cliffCtx.globalAlpha = facetAlpha;
      cliffCtx.fillStyle = facetTone;
      drawPoly(cliffCtx);
      cliffCtx.restore();

      bumpCtx.save();
      bumpCtx.translate(dx, dy);
      bumpCtx.rotate(rot);
      bumpCtx.globalAlpha = 0.16;
      bumpCtx.fillStyle = isRaised ? "#dfdfdf" : "#6a6a6a";
      drawPoly(bumpCtx);
      bumpCtx.restore();
    });
  }

  const strokeStrataArc = (
    ctx: CanvasRenderingContext2D,
    band: number,
    uStart: number,
    uEnd: number,
    yOffsetPx: number,
    strokeStyle: string,
    lineWidth: number,
    alpha: number,
  ): void => {
    const segs = Math.max(6, Math.round((uEnd - uStart) * steps));
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (let s = 0; s <= segs; s++) {
      const u = uStart + ((uEnd - uStart) * s) / segs;
      const x = u * size;
      const y =
        sampleGeologicalStrataPx(
          band,
          u,
          size,
          bandOffsets,
          palette.detailSeedOffset,
        ) + yOffsetPx;
      if (s === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();
  };

  // 4. Organic broken sedimentary rock shelves: soft continuous bedding transitions + tapered weathered ledges
  for (let band = -1; band <= strataCount + 1; band++) {
    const wrappedBand = ((band % strataCount) + strataCount) % strataCount;
    const isPrimaryShelf = wrappedBand % 2 === 0;
    const baseProm = isPrimaryShelf ? 0.78 : 0.42;

    // Gentle full-width weathered strata bedding tone shift
    strokeStrataArc(
      cliffCtx,
      band,
      0,
      1,
      -3.4 * pxScale,
      palette.seamShadow,
      4.4 * pxScale,
      0.24 * baseProm,
    );
    strokeStrataArc(
      cliffCtx,
      band,
      0,
      1,
      3.0 * pxScale,
      palette.seamHighlight,
      3.0 * pxScale,
      0.42 * baseProm,
    );
    strokeStrataArc(
      bumpCtx,
      band,
      0,
      1,
      3.4 * pxScale,
      "#e6e6e6",
      3.8 * pxScale,
      0.46 * baseProm,
    );
    strokeStrataArc(
      bumpCtx,
      band,
      0,
      1,
      -3.0 * pxScale,
      "#949494",
      3.0 * pxScale,
      0.3 * baseProm,
    );

    // Tapered intermittent weathered rock-shelf crevices (breaks up mechanical horizontal striping)
    const ledgeCount = isPrimaryShelf ? 3 : 2;
    const phaseShift = ((wrappedBand * 0.37) % 1 + 1) % 1;
    for (let l = 0; l < ledgeCount; l++) {
      const u0 = phaseShift + l / ledgeCount;
      const arcSpan = isPrimaryShelf ? 0.24 : 0.19;
      const u1 = u0 + arcSpan;
      const drawArcSpan = (start: number, end: number): void => {
        strokeStrataArc(
          cliffCtx,
          band,
          start,
          end,
          -3.6 * pxScale,
          palette.seamShadow,
          4.8 * pxScale,
          0.36 * baseProm,
        );
        strokeStrataArc(
          cliffCtx,
          band,
          start,
          end,
          3.2 * pxScale,
          palette.seamHighlight,
          3.2 * pxScale,
          0.62 * baseProm,
        );
        strokeStrataArc(
          cliffCtx,
          band,
          start,
          end,
          0,
          palette.seamCrack,
          2.4 * pxScale,
          0.62 * baseProm,
        );

        strokeStrataArc(
          bumpCtx,
          band,
          start,
          end,
          3.6 * pxScale,
          "#f0f0f0",
          4.0 * pxScale,
          0.74 * baseProm,
        );
        strokeStrataArc(
          bumpCtx,
          band,
          start,
          end,
          0,
          "#202020",
          3.4 * pxScale,
          0.8 * baseProm,
        );

        strokeStrataArc(
          roughCtx,
          band,
          start,
          end,
          3.4 * pxScale,
          "#b0b0b0",
          3.2 * pxScale,
          0.42 * baseProm,
        );
        strokeStrataArc(
          roughCtx,
          band,
          start,
          end,
          0,
          "#eeeeee",
          4.0 * pxScale,
          0.68 * baseProm,
        );
      };

      // Wrap seamlessly across u = 0..1 boundary
      drawArcSpan(u0, u1);
      if (u1 > 1) {
        drawArcSpan(u0 - 1, u1 - 1);
      }
      if (u0 < 0) {
        drawArcSpan(u0 + 1, u1 + 1);
      }
    }
  }

  // 5. Sparse irregular angled geological crag fractures + sunlit bevel ridges + weathered fracture recesses
  const tracePolyline = (
    ctx: CanvasRenderingContext2D,
    ox: number,
    oy: number,
    pts: readonly CragFracturePoint[],
    shiftX: number,
    shiftY: number,
  ): void => {
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i];
      if (!pt) continue;
      const px = ox + pt.dx + shiftX;
      const py = oy + pt.dy + shiftY;
      if (i === 0) {
        ctx.moveTo(px, py);
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();
  };

  for (const crag of crags) {
    drawTiled(size, crag.originX, crag.originY, crag.margin, (ox, oy) => {
      const bevelOff = 2.4 * pxScale;
      const bendPt = crag.points[crag.branchFromIdx] ?? { dx: 0, dy: 0 };

      // Cliff albedo: sunlit diagonal edge bevel + jagged fissure + subtle weathered bend shadow
      cliffCtx.save();
      cliffCtx.lineCap = "round";
      cliffCtx.lineJoin = "round";

      cliffCtx.strokeStyle = palette.jointHighlight;
      cliffCtx.lineWidth = crag.width * 0.95;
      cliffCtx.globalAlpha = 0.44 * crag.prominence;
      tracePolyline(cliffCtx, ox, oy, crag.points, bevelOff, bevelOff * 0.55);

      cliffCtx.strokeStyle = palette.jointCrack;
      cliffCtx.lineWidth = crag.width;
      cliffCtx.globalAlpha = 0.16 * crag.prominence;
      tracePolyline(cliffCtx, ox, oy, crag.points, 0, 0);

      if (crag.branchPoints.length >= 2) {
        cliffCtx.lineWidth = crag.width * 0.68;
        cliffCtx.globalAlpha = 0.11 * crag.prominence;
        tracePolyline(cliffCtx, ox, oy, crag.branchPoints, 0, 0);
      }

      cliffCtx.fillStyle = palette.jointChip;
      cliffCtx.globalAlpha = 0.12 * crag.prominence;
      cliffCtx.beginPath();
      cliffCtx.ellipse(
        ox + bendPt.dx,
        oy + bendPt.dy,
        crag.width * 1.4,
        crag.width * 0.85,
        0.5,
        0,
        Math.PI * 2,
      );
      cliffCtx.fill();
      cliffCtx.restore();

      // Bump heightfield: crisp sunlit crag edge + carved fissure
      bumpCtx.save();
      bumpCtx.lineCap = "round";
      bumpCtx.lineJoin = "round";
      bumpCtx.strokeStyle = "#eaeaea";
      bumpCtx.lineWidth = crag.width * 1.15;
      bumpCtx.globalAlpha = 0.6 * crag.prominence;
      tracePolyline(bumpCtx, ox, oy, crag.points, bevelOff * 1.15, bevelOff * 0.6);

      bumpCtx.strokeStyle = "#222222";
      bumpCtx.lineWidth = crag.width * 1.2;
      bumpCtx.globalAlpha = 0.76 * crag.prominence;
      tracePolyline(bumpCtx, ox, oy, crag.points, 0, 0);

      if (crag.branchPoints.length >= 2) {
        bumpCtx.lineWidth = crag.width * 0.8;
        bumpCtx.globalAlpha = 0.58 * crag.prominence;
        tracePolyline(bumpCtx, ox, oy, crag.branchPoints, 0, 0);
      }
      bumpCtx.restore();

      // Roughness: matte dusty interior along rock crevices
      roughCtx.save();
      roughCtx.lineCap = "round";
      roughCtx.lineJoin = "round";
      roughCtx.strokeStyle = "#ebebeb";
      roughCtx.lineWidth = crag.width * 1.25;
      roughCtx.globalAlpha = 0.62 * crag.prominence;
      tracePolyline(roughCtx, ox, oy, crag.points, 0, 0);
      roughCtx.restore();
    });
  }

  // 6. Irregular angular sedimentary rock outcrops (zero brick-wall mortar grids!)
  const outcropCount = 24;
  for (let i = 0; i < outcropCount; i++) {
    const cx0 = rng() * size;
    const cy0 = rng() * size;
    const w = size * (0.18 + rng() * 0.24);
    const h = size * (0.07 + rng() * 0.11);
    const vertCount = 5 + (i % 3);
    const pts: Array<{ dx: number; dy: number }> = [];
    for (let v = 0; v < vertCount; v++) {
      const ang = (v / vertCount) * Math.PI * 2 + (rng() - 0.5) * 0.28;
      const radJit = 0.78 + rng() * 0.36;
      pts.push({
        dx: Math.cos(ang) * w * 0.5 * radJit,
        dy: Math.sin(ang) * h * 0.5 * radJit,
      });
    }
    const tone =
      brushTones[Math.floor(rng() * brushTones.length)] ?? palette.cliffBase;
    const alpha = 0.18 + rng() * 0.12;
    const margin = Math.max(w, h) * 0.65 + 8;

    const traceOutcrop = (
      ctx: CanvasRenderingContext2D,
      ox: number,
      oy: number,
    ): void => {
      ctx.beginPath();
      for (let v = 0; v < pts.length; v++) {
        const pt = pts[v];
        if (!pt) continue;
        if (v === 0) ctx.moveTo(ox + pt.dx, oy + pt.dy);
        else ctx.lineTo(ox + pt.dx, oy + pt.dy);
      }
      ctx.closePath();
    };

    drawTiled(size, cx0, cy0, margin, (ox, oy) => {
      cliffCtx.save();
      cliffCtx.globalAlpha = alpha;
      cliffCtx.fillStyle = tone;
      traceOutcrop(cliffCtx, ox, oy);
      cliffCtx.fill();

      // Soft sunlit upper-shelf bevel (no dark brick borders)
      cliffCtx.globalAlpha = 0.34;
      cliffCtx.strokeStyle = palette.seamHighlight;
      cliffCtx.lineWidth = Math.max(1.2, 2.2 * pxScale);
      cliffCtx.beginPath();
      cliffCtx.moveTo(ox - w * 0.34, oy - h * 0.36);
      cliffCtx.lineTo(ox + w * 0.32, oy - h * 0.3);
      cliffCtx.stroke();

      // Soft shadowed underside undercut
      cliffCtx.globalAlpha = 0.24;
      cliffCtx.strokeStyle = palette.seamShadow;
      cliffCtx.lineWidth = Math.max(1.4, 2.8 * pxScale);
      cliffCtx.beginPath();
      cliffCtx.moveTo(ox - w * 0.3, oy + h * 0.34);
      cliffCtx.lineTo(ox + w * 0.32, oy + h * 0.3);
      cliffCtx.stroke();
      cliffCtx.restore();

      // Gentle stepped rock relief in bump heightfield (zero dark mortar outline)
      bumpCtx.save();
      bumpCtx.globalAlpha = 0.16;
      bumpCtx.fillStyle = i % 2 === 0 ? "#dcdcdc" : "#b8b8b8";
      traceOutcrop(bumpCtx, ox, oy);
      bumpCtx.fill();
      bumpCtx.restore();
    });
  }

  cliffCtx.globalAlpha = 1.0;
  bumpCtx.globalAlpha = 1.0;
  roughCtx.globalAlpha = 1.0;
}

/**
 * Paint a seamless hand-laid mossy cobblestone & dusty dirt trail texture
 * matching Critter Siege diorama reference walkways (Ref 01, 02, 03).
 */
function paintPathCanvas(
  pathCanvas: HTMLCanvasElement,
  palette: TerrainBiomePalette,
): void {
  const ctx = pathCanvas.getContext("2d");
  if (!ctx) return;
  const size = pathCanvas.width;
  const rng = createSeededRng(palette.grassSeed ^ 0x7a1c3f);

  // Seamless periodic Voronoi irregular cracked flagstone slabs (~91% stone fill, tight 8-10% earthy mortar seams)
  const cells = 7;
  const seedsX = new Float32Array(cells * cells);
  const seedsY = new Float32Array(cells * cells);
  const cellTint = new Float32Array(cells * cells);
  const cellScale = new Float32Array(cells * cells);
  for (let gy = 0; gy < cells; gy++) {
    for (let gx = 0; gx < cells; gx++) {
      const idx = gy * cells + gx;
      seedsX[idx] = (gx + 0.14 + rng() * 0.72) / cells;
      seedsY[idx] = (gy + 0.14 + rng() * 0.72) / cells;
      cellTint[idx] = rng();
      cellScale[idx] = 0.88 + rng() * 0.24;
    }
  }

  const hexToRgb = (hex: string): [number, number, number] => {
    const clean = hex.replace("#", "");
    const n = Number.parseInt(clean, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const stoneRgb: ReadonlyArray<[number, number, number]> = [
    hexToRgb(palette.seamHighlight),
    [186, 170, 142],
    [164, 150, 126],
    [148, 138, 118],
    [176, 162, 136],
    [136, 127, 111],
  ];
  const mortarRgb: [number, number, number] = [74, 62, 44];
  const mossRgb: [number, number, number] = hexToRgb(palette.cloverLeafA);

  const img = ctx.createImageData(size, size);
  const data = img.data;
  const mortarWidth = 0.0155; // Tight ~8-10% mortar joint between interlocked slabs
  const bevelWidth = 0.032;

  for (let py = 0; py < size; py++) {
    const v = py / size;
    const baseGy = Math.floor(v * cells);
    for (let px = 0; px < size; px++) {
      const u = px / size;
      const baseGx = Math.floor(u * cells);

      let d1 = 999;
      let d2 = 999;
      let bestIdx = 0;

      for (let oy = -1; oy <= 1; oy++) {
        const gy = (baseGy + oy + cells) % cells;
        const wrapY = baseGy + oy < 0 ? -1 : baseGy + oy >= cells ? 1 : 0;
        for (let ox = -1; ox <= 1; ox++) {
          const gx = (baseGx + ox + cells) % cells;
          const wrapX = baseGx + ox < 0 ? -1 : baseGx + ox >= cells ? 1 : 0;
          const idx = gy * cells + gx;
          const sx = (seedsX[idx] ?? 0) + wrapX;
          const sy = (seedsY[idx] ?? 0) + wrapY;
          const dx = u - sx;
          const dy = v - sy;
          const wScale = cellScale[idx] ?? 1;
          const d = Math.hypot(dx, dy) * wScale;
          if (d < d1) {
            d2 = d1;
            d1 = d;
            bestIdx = idx;
          } else if (d < d2) {
            d2 = d;
          }
        }
      }

      const grain = samplePeriodicDetail(u, v, palette.detailSeedOffset + 13.7);
      const edgeWarp = grain * 0.0045;
      const edgeDist = Math.max(0, d2 - d1 + edgeWarp);
      const outIdx = (py * size + px) * 4;

      if (edgeDist < mortarWidth) {
        const mossMask = Math.max(0, Math.min(1, samplePeriodicDetail(u, v, palette.detailSeedOffset + 29.1) * 1.4 - 0.15));
        const dirtVar = 0.85 + grain * 0.25;
        data[outIdx] = Math.round((mortarRgb[0] * (1 - mossMask * 0.45) + mossRgb[0] * mossMask * 0.45) * dirtVar);
        data[outIdx + 1] = Math.round((mortarRgb[1] * (1 - mossMask * 0.45) + mossRgb[1] * mossMask * 0.45) * dirtVar);
        data[outIdx + 2] = Math.round((mortarRgb[2] * (1 - mossMask * 0.45) + mossRgb[2] * mossMask * 0.45) * dirtVar);
        data[outIdx + 3] = 255;
      } else {
        const tIdx = Math.floor((cellTint[bestIdx] ?? 0) * stoneRgb.length) % stoneRgb.length;
        const base = stoneRgb[tIdx] ?? [168, 154, 128];
        const edgeShade = edgeDist < bevelWidth ? 0.84 + ((edgeDist - mortarWidth) / (bevelWidth - mortarWidth)) * 0.16 : 1.0;
        const chipNoise = 0.88 + grain * 0.24;
        const mult = edgeShade * chipNoise;
        data[outIdx] = Math.min(255, Math.max(0, Math.round(base[0] * mult)));
        data[outIdx + 1] = Math.min(255, Math.max(0, Math.round(base[1] * mult)));
        data[outIdx + 2] = Math.min(255, Math.max(0, Math.round(base[2] * mult)));
        data[outIdx + 3] = 255;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  ctx.globalAlpha = 1.0;
}

interface ProceduralTerrainTextures {
  grassPaintTexture: THREE.Texture;
  cliffPaintTexture: THREE.Texture;
  pathPaintTexture: THREE.Texture;
  reliefTexture: THREE.Texture;
  normalTexture: THREE.DataTexture;
  grassMeanLinear: THREE.Vector3;
  resolution: number;
}

interface CachedCanvasTerrainSource {
  readonly kind: "canvas";
  readonly grassCanvas: HTMLCanvasElement;
  readonly cliffCanvas: HTMLCanvasElement;
  readonly pathCanvas: HTMLCanvasElement;
  readonly reliefData: Uint8Array;
  readonly normalData: Uint8Array;
  readonly grassMeanLinear: readonly [number, number, number];
  readonly reliefSize: number;
  readonly resolution: number;
}

interface CachedHeadlessTerrainSource {
  readonly kind: "headless";
  readonly grassData: Uint8Array;
  readonly cliffData: Uint8Array;
  readonly pathData: Uint8Array;
  readonly reliefData: Uint8Array;
  readonly normalData: Uint8Array;
  readonly grassMeanLinear: readonly [number, number, number];
  readonly resolution: number;
}

type CachedTerrainSource =
  | CachedCanvasTerrainSource
  | CachedHeadlessTerrainSource;

const MAX_TERRAIN_SOURCE_CACHE = 2;
const terrainSourceCache = new Map<string, CachedTerrainSource>();

function srgbScalarToLinear(c: number): number {
  const safe = Math.max(0, Math.min(1, c));
  return safe <= 0.04045 ? safe / 12.92 : Math.pow((safe + 0.055) / 1.055, 2.4);
}

function computeGrassMeanLinearFromBytes(
  rgba: Uint8ClampedArray | Uint8Array,
  size: number,
  fallbackSrgb: readonly [number, number, number],
): readonly [number, number, number] {
  const totalPx = size * size;
  if (rgba.length < totalPx * 4 || totalPx <= 0) {
    return [
      Math.max(0.04, srgbScalarToLinear(fallbackSrgb[0])),
      Math.max(0.04, srgbScalarToLinear(fallbackSrgb[1])),
      Math.max(0.04, srgbScalarToLinear(fallbackSrgb[2])),
    ];
  }
  const stride = Math.max(1, Math.floor(totalPx / 256));
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;
  for (let px = 0; px < totalPx; px += stride) {
    const i = px * 4;
    sumR += srgbScalarToLinear((rgba[i] ?? 128) / 255);
    sumG += srgbScalarToLinear((rgba[i + 1] ?? 128) / 255);
    sumB += srgbScalarToLinear((rgba[i + 2] ?? 128) / 255);
    count += 1;
  }
  if (count === 0) {
    return [0.25, 0.45, 0.18];
  }
  return [
    Math.max(0.04, sumR / count),
    Math.max(0.04, sumG / count),
    Math.max(0.04, sumB / count),
  ];
}

function insertTerrainSourceLru(key: string, source: CachedTerrainSource): void {
  if (terrainSourceCache.has(key)) {
    terrainSourceCache.delete(key);
  }
  while (terrainSourceCache.size >= MAX_TERRAIN_SOURCE_CACHE) {
    const oldestKey = terrainSourceCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    const evicted = terrainSourceCache.get(oldestKey);
    terrainSourceCache.delete(oldestKey);
    if (evicted && evicted.kind === "canvas") {
      evicted.grassCanvas.width = 0;
      evicted.grassCanvas.height = 0;
      evicted.cliffCanvas.width = 0;
      evicted.cliffCanvas.height = 0;
    }
  }
  terrainSourceCache.set(key, source);
}

/** Clear cached synthesized terrain source canvases/buffers (useful for tests & low-memory cleanup). */
export function clearTerrainTextureCache(): void {
  for (const entry of terrainSourceCache.values()) {
    if (entry.kind === "canvas") {
      entry.grassCanvas.width = 0;
      entry.grassCanvas.height = 0;
      entry.cliffCanvas.width = 0;
      entry.cliffCanvas.height = 0;
    }
  }
  terrainSourceCache.clear();
}

/** Return current number of cached biome terrain source entries (capped at 2 via LRU). */
export function getTerrainTextureCacheSize(): number {
  return terrainSourceCache.size;
}

function buildHeadlessHeightData(
  size: number,
  palette: TerrainBiomePalette,
): { grassData: Uint8Array; cliffData: Uint8Array; reliefData: Uint8Array } {
  const grassData = new Uint8Array(size * size * 4);
  const cliffData = new Uint8Array(size * size * 4);
  const reliefData = new Uint8Array(size * size * 4);
  const groundHeightBytes = buildOrganicGroundHeightData(
    size,
    palette.detailSeedOffset,
  );
  const [gR, gG, gB] = palette.headlessGrassRgb;
  const [cR, cG, cB] = palette.headlessCliffRgb;

  for (let py = 0; py < size; py++) {
    const v = py / size;
    for (let px = 0; px < size; px++) {
      const u = px / size;
      const idx = (py * size + px) * 4;

      const grassDab = samplePeriodicDetail(
        u,
        v,
        palette.detailSeedOffset + 1.8,
      );
      const grassMul = 0.72 + grassDab * 0.54;
      grassData[idx] = Math.round(Math.min(1, gR * grassMul) * 255);
      grassData[idx + 1] = Math.round(Math.min(1, gG * grassMul) * 255);
      grassData[idx + 2] = Math.round(Math.min(1, gB * grassMul) * 255);
      grassData[idx + 3] = 255;

      const wavyV =
        (v +
          Math.sin(u * Math.PI * 2 * 2 + palette.detailSeedOffset) * 0.02 +
          1) %
        1;
      const strataBand = (wavyV * palette.strataBands) % 1;
      const isSeam = strataBand < 0.08 || strataBand > 0.94;
      const cliffDab = samplePeriodicDetail(
        u,
        v,
        palette.detailSeedOffset + 5.1,
      );
      const seamMult = isSeam ? 0.42 : 0.85 + cliffDab * 0.25;
      cliffData[idx] = Math.round(Math.min(1, cR * seamMult) * 255);
      cliffData[idx + 1] = Math.round(Math.min(1, cG * seamMult) * 255);
      cliffData[idx + 2] = Math.round(Math.min(1, cB * seamMult) * 255);
      cliffData[idx + 3] = 255;

      const h = samplePeriodicDetail(u, v, palette.detailSeedOffset);
      const bumpVal = isSeam ? 0.14 : 0.5 + h * 0.42;
      const bumpByte = Math.round(bumpVal * 255);
      const roughByte = Math.round(
        (0.68 +
          samplePeriodicDetail(u, v, palette.detailSeedOffset + 8.4) * 0.28) *
          255,
      );
      // Tri-channel packed relief: R = cliff bump height, G = roughness, B = organic ground height
      reliefData[idx] = bumpByte;
      reliefData[idx + 1] = roughByte;
      reliefData[idx + 2] = groundHeightBytes[py * size + px] ?? 128;
      reliefData[idx + 3] = 255;
    }
  }

  return { grassData, cliffData, reliefData };
}

function getOrBuildTerrainSource(
  theme: ThemeId,
  texSize: number,
): CachedTerrainSource {
  const palette = getTerrainBiomePalette(theme);
  const hasDoc = typeof document !== "undefined";
  const cacheKey = `${theme}:${hasDoc ? texSize : HEADLESS_TEX_SIZE}`;
  const cached = terrainSourceCache.get(cacheKey);
  if (cached) {
    // Refresh MRU order
    terrainSourceCache.delete(cacheKey);
    terrainSourceCache.set(cacheKey, cached);
    return cached;
  }

  if (hasDoc) {
    const grassCanvas = document.createElement("canvas");
    grassCanvas.width = texSize;
    grassCanvas.height = texSize;

    const cliffCanvas = document.createElement("canvas");
    cliffCanvas.width = texSize;
    cliffCanvas.height = texSize;

    // Synthesize relief & normal pixel maps at <= 512px for blazing-fast 2K albedo startup
    const reliefSize = Math.min(texSize, MAX_RELIEF_TEX_SIZE);
    const bumpCanvas = document.createElement("canvas");
    bumpCanvas.width = reliefSize;
    bumpCanvas.height = reliefSize;

    const roughCanvas = document.createElement("canvas");
    roughCanvas.width = reliefSize;
    roughCanvas.height = reliefSize;

    const grassCtx = grassCanvas.getContext("2d");
    const cliffCtx = cliffCanvas.getContext("2d");
    const bumpCtx = bumpCanvas.getContext("2d");
    const roughCtx = roughCanvas.getContext("2d");

    if (grassCtx && cliffCtx && bumpCtx && roughCtx) {
      paintGrassCanvas(grassCanvas, palette);
      if (reliefSize === texSize) {
        paintCliffAndReliefCanvases(cliffCanvas, bumpCanvas, roughCanvas, palette);
      } else {
        // Paint full-res 1K/2K cliff albedo into cliffCanvas + reliefSize bump/rough canvases
        const lowCliffCanvas = document.createElement("canvas");
        lowCliffCanvas.width = reliefSize;
        lowCliffCanvas.height = reliefSize;
        paintCliffAndReliefCanvases(
          lowCliffCanvas,
          bumpCanvas,
          roughCanvas,
          palette,
        );
        // Scale up crisp strata + brush layers directly onto full-res cliffCanvas and layer fine brushwork
        cliffCtx.drawImage(lowCliffCanvas, 0, 0, texSize, texSize);
        const hiRng = createSeededRng(palette.cliffSeed ^ 0x51a7);
        const hiPxScale = texSize / 512;
        const brushTones = palette.cliffBrushTones;
        for (let i = 0; i < 140; i++) {
          const x = hiRng() * texSize;
          const y = hiRng() * texSize;
          const rx = (12 + hiRng() * 26) * hiPxScale;
          const ry = (3.5 + hiRng() * 8) * hiPxScale;
          const angle = (hiRng() - 0.5) * 0.35;
          const tone =
            brushTones[Math.floor(hiRng() * brushTones.length)] ?? palette.cliffBase;
          drawTiled(texSize, x, y, rx + 4 * hiPxScale, (dx, dy) => {
            cliffCtx.save();
            cliffCtx.translate(dx, dy);
            cliffCtx.rotate(angle);
            cliffCtx.globalAlpha = 0.14 + hiRng() * 0.14;
            cliffCtx.fillStyle = tone;
            cliffCtx.beginPath();
            cliffCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
            cliffCtx.fill();
            cliffCtx.restore();
          });
        }
        cliffCtx.globalAlpha = 1.0;
      }

      const bumpImg =
        typeof bumpCtx.getImageData === "function"
          ? bumpCtx.getImageData(0, 0, reliefSize, reliefSize)
          : null;
      const roughImg =
        typeof roughCtx.getImageData === "function"
          ? roughCtx.getImageData(0, 0, reliefSize, reliefSize)
          : null;

      let reliefData: Uint8Array;
      let finalReliefSize: number;
      if (bumpImg && roughImg) {
        finalReliefSize = reliefSize;
        reliefData = new Uint8Array(reliefSize * reliefSize * 4);
        const bData = bumpImg.data;
        const rData = roughImg.data;
        const groundHeightBytes = buildOrganicGroundHeightData(
          reliefSize,
          palette.detailSeedOffset,
        );
        for (let pxIdx = 0; pxIdx < reliefSize * reliefSize; pxIdx++) {
          const i = pxIdx * 4;
          reliefData[i] = bData[i] ?? 128;
          reliefData[i + 1] = rData[i + 1] ?? 204;
          reliefData[i + 2] = groundHeightBytes[pxIdx] ?? 128;
          reliefData[i + 3] = 255;
        }
      } else {
        finalReliefSize = HEADLESS_TEX_SIZE;
        reliefData = buildHeadlessHeightData(HEADLESS_TEX_SIZE, palette).reliefData;
      }

      const normalData = buildSobelNormalMapData(
        reliefData,
        finalReliefSize,
        palette.normalStrength,
      );
      const grassImg =
        typeof grassCtx.getImageData === "function"
          ? grassCtx.getImageData(0, 0, texSize, texSize)
          : null;
      const grassMeanLinear = grassImg
        ? computeGrassMeanLinearFromBytes(
            grassImg.data,
            texSize,
            palette.headlessGrassRgb,
          )
        : ([
            Math.max(0.04, srgbScalarToLinear(palette.headlessGrassRgb[0])),
            Math.max(0.04, srgbScalarToLinear(palette.headlessGrassRgb[1])),
            Math.max(0.04, srgbScalarToLinear(palette.headlessGrassRgb[2])),
          ] as const);
      const pathCanvas = document.createElement("canvas");
      pathCanvas.width = reliefSize;
      pathCanvas.height = reliefSize;
      paintPathCanvas(pathCanvas, palette);

      const source: CachedCanvasTerrainSource = {
        kind: "canvas",
        grassCanvas,
        cliffCanvas,
        pathCanvas,
        reliefData,
        normalData,
        grassMeanLinear,
        reliefSize: finalReliefSize,
        resolution: texSize,
      };
      insertTerrainSourceLru(cacheKey, source);
      return source;
    }
  }

  // Headless Node / Vitest fallback using compact deterministic 64x64 biome DataTextures
  const size = HEADLESS_TEX_SIZE;
  const { grassData, cliffData, reliefData } = buildHeadlessHeightData(
    size,
    palette,
  );
  const pathData = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const o = i * 4;
    const cob = (i % 7 === 0 || Math.floor(i / size) % 7 === 0) ? 0.62 : 1.0;
    pathData[o] = Math.round(182 * cob);
    pathData[o + 1] = Math.round(166 * cob);
    pathData[o + 2] = Math.round(138 * cob);
    pathData[o + 3] = 255;
  }
  const normalData = buildSobelNormalMapData(
    reliefData,
    size,
    palette.normalStrength,
  );
  const grassMeanLinear = computeGrassMeanLinearFromBytes(
    grassData,
    size,
    palette.headlessGrassRgb,
  );
  const source: CachedHeadlessTerrainSource = {
    kind: "headless",
    grassData,
    cliffData,
    pathData,
    reliefData,
    normalData,
    grassMeanLinear,
    resolution: size,
  };
  insertTerrainSourceLru(cacheKey, source);
  return source;
}

function createProceduralDetailTextures(
  theme: ThemeId,
  options?: TerrainRendererOptions,
): ProceduralTerrainTextures {
  const isSw = options?.isSoftwareGl === true;
  const targetAnisotropy = isSw
    ? 1
    : Math.min(4, Math.max(1, Math.floor(options?.maxAnisotropy ?? 4)));
  const texSize = resolveTerrainTextureResolution(options?.quality, isSw);
  const source = getOrBuildTerrainSource(theme, texSize);

  const configure = <T extends THREE.Texture>(tex: T, isSrgb: boolean): T => {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1, 1);
    tex.flipY = true;
    tex.anisotropy = targetAnisotropy;
    if (isSrgb) {
      tex.colorSpace = THREE.SRGBColorSpace;
    }
    tex.needsUpdate = true;
    return tex;
  };

  const makeDataTex = (
    bytes: Uint8Array,
    size: number,
    isSrgb: boolean,
    withMipmaps: boolean,
  ): THREE.DataTexture => {
    const tex = new THREE.DataTexture(bytes, size, size, THREE.RGBAFormat);
    if (withMipmaps) {
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.generateMipmaps = true;
    }
    return configure(tex, isSrgb);
  };

  const grassMeanLinear = new THREE.Vector3(
    source.grassMeanLinear[0],
    source.grassMeanLinear[1],
    source.grassMeanLinear[2],
  );

  if (source.kind === "canvas") {
    return {
      grassPaintTexture: configure(
        new THREE.CanvasTexture(source.grassCanvas),
        true,
      ),
      cliffPaintTexture: configure(
        new THREE.CanvasTexture(source.cliffCanvas),
        true,
      ),
      pathPaintTexture: configure(
        new THREE.CanvasTexture(source.pathCanvas),
        true,
      ),
      reliefTexture: makeDataTex(
        source.reliefData,
        source.reliefSize,
        false,
        true,
      ),
      normalTexture: makeDataTex(
        source.normalData,
        source.reliefSize,
        false,
        true,
      ),
      grassMeanLinear,
      resolution: source.resolution,
    };
  }

  return {
    grassPaintTexture: makeDataTex(
      source.grassData,
      source.resolution,
      true,
      false,
    ),
    cliffPaintTexture: makeDataTex(
      source.cliffData,
      source.resolution,
      true,
      false,
    ),
    pathPaintTexture: makeDataTex(
      source.pathData,
      source.resolution,
      true,
      false,
    ),
    reliefTexture: makeDataTex(
      source.reliefData,
      source.resolution,
      false,
      false,
    ),
    normalTexture: makeDataTex(
      source.normalData,
      source.resolution,
      false,
      true,
    ),
    grassMeanLinear,
    resolution: source.resolution,
  };
}

/**
 * Compute world-space box-projected (triplanar-style) UVs from vertex positions & normals
 * so flat grass hilltops and steep sandstone cliffs both display crisp zero-stretch micro-detail.
 */
function buildBoxProjectedUvs(
  positions: Float32Array,
  normals: Float32Array,
): Float32Array {
  const vertCount = positions.length / 3;
  const uvs = new Float32Array(vertCount * 2);

  for (let i = 0; i < vertCount; i++) {
    const px = positions[i * 3] ?? 0;
    const py = positions[i * 3 + 1] ?? 0;
    const pz = positions[i * 3 + 2] ?? 0;

    const ax = Math.abs(normals[i * 3] ?? 0);
    const ay = Math.abs(normals[i * 3 + 1] ?? 1);
    const az = Math.abs(normals[i * 3 + 2] ?? 0);

    if (ay >= ax && ay >= az) {
      uvs[i * 2] = px * UV_SCALE;
      uvs[i * 2 + 1] = pz * UV_SCALE;
    } else if (ax >= az) {
      uvs[i * 2] = pz * UV_SCALE;
      uvs[i * 2 + 1] = py * UV_SCALE;
    } else {
      uvs[i * 2] = px * UV_SCALE;
      uvs[i * 2 + 1] = py * UV_SCALE;
    }
  }

  return uvs;
}

const DEFAULT_WATER_LEVEL = 2.0;
const DEFAULT_SUN_DIR = new THREE.Vector3(1.25, 1.65, 0.95).normalize();
const MAX_ACTIVE_CRATERS = 8;
const CRATER_HEAT_DECAY_RATE = 0.14;

/**
 * Chunked Three.js Surface Nets renderer for sculpted Critter Siege SDF islands.
 * Uses hand-painted storybook gouache grass & dual-scale carved sandstone triplanar textures,
 * signed Whiteout/UDN cliff normal mapping, scalloped mossy cliff-lip overhangs, animated
 * underwater seabed caustics, decaying cooling blast-crater embers, warm-vs-cool stylized
 * shadow contrast, and wet shoreline shading via MeshStandardMaterial onBeforeCompile.
 */
export class TerrainRenderer {
  public readonly group: THREE.Group;

  private activeTheme: ThemeId;
  private activeQuality: GraphicsQuality | undefined;
  private textureResolution: number;
  private readonly options: TerrainRendererOptions | undefined;
  private grassPaintTexture: THREE.Texture;
  private cliffPaintTexture: THREE.Texture;
  private pathPaintTexture: THREE.Texture;
  private reliefTexture: THREE.Texture;
  private normalTexture: THREE.DataTexture;
  private readonly grassPaintUniform: { value: THREE.Texture };
  private readonly cliffPaintUniform: { value: THREE.Texture };
  private readonly pathPaintUniform: { value: THREE.Texture };
  private readonly grassMeanLinearUniform: { value: THREE.Vector3 };
  private readonly waterLevelUniform: { value: number } = {
    value: DEFAULT_WATER_LEVEL,
  };
  private readonly sunDirUniform: { value: THREE.Vector3 } = {
    value: DEFAULT_SUN_DIR.clone(),
  };
  private readonly timeUniform: { value: number } = { value: 0 };
  private readonly windVecUniform: { value: THREE.Vector2 } = {
    value: new THREE.Vector2(1.8, 0.8),
  };
  private readonly cloudShadowStrengthUniform: { value: number } = {
    value: 0.24,
  };
  private readonly surfaceWetnessUniform: { value: number } = {
    value: 0.0,
  };
  private readonly camPosUniform: { value: THREE.Vector3 } = {
    value: new THREE.Vector3(),
  };
  private readonly focusPosUniform: { value: THREE.Vector3 } = {
    value: new THREE.Vector3(),
  };
  private readonly occludeEnabledUniform: { value: number } = { value: 0 };
  private readonly occludeRadiusUniform: { value: number } = { value: 1.15 };
  private readonly caveCutawayTargetUniform: { value: THREE.Vector3 } = {
    value: new THREE.Vector3(),
  };
  private readonly caveCutawayStrengthUniform: { value: number } = { value: 0 };
  private targetCaveCutawayStrength = 0;
  private readonly craterPosRadUniform: { value: THREE.Vector4[] } = {
    value: Array.from(
      { length: MAX_ACTIVE_CRATERS },
      () => new THREE.Vector4(0, -999, 0, 0),
    ),
  };
  private readonly craterHeatUniform: { value: number[] } = {
    value: new Array<number>(MAX_ACTIVE_CRATERS).fill(0),
  };
  private nextCraterSlot = 0;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly chunkMeshes: Map<string, THREE.Mesh> = new Map();
  private readonly chunkGenerations: Map<string, number> = new Map();
  private nextChunkGen = 1;
  private readonly meshWorker = new TerrainMeshWorkerClient();

  public constructor(world: SdfWorld, options?: TerrainRendererOptions) {
    this.group = new THREE.Group();
    this.group.name = "terrain_chunks";
    this.activeTheme = world.theme;
    this.activeQuality = options?.quality;
    this.options = options;

    const textures = createProceduralDetailTextures(this.activeTheme, options);
    this.textureResolution = textures.resolution;
    this.grassPaintTexture = textures.grassPaintTexture;
    this.cliffPaintTexture = textures.cliffPaintTexture;
    this.pathPaintTexture = textures.pathPaintTexture;
    this.reliefTexture = textures.reliefTexture;
    this.normalTexture = textures.normalTexture;
    this.grassPaintUniform = { value: this.grassPaintTexture };
    this.cliffPaintUniform = { value: this.cliffPaintTexture };
    this.pathPaintUniform = { value: this.pathPaintTexture };
    this.grassMeanLinearUniform = { value: textures.grassMeanLinear };

    this.material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      roughnessMap: this.reliefTexture,
      bumpMap: this.reliefTexture,
      bumpScale: 0.24,
      normalMap: this.normalTexture,
      normalScale: new THREE.Vector2(0.58, 0.58),
      metalness: 0.0,
      envMapIntensity: 0.42,
    });
    this.material.userData.uGrassMeanLinear = this.grassMeanLinearUniform;
    this.material.customProgramCacheKey = (): string =>
      "critter_terrain_triplanar_v1";
    this.material.onBeforeCompile = (shader): void => {
      shader.uniforms.uGrassPaintMap = this.grassPaintUniform;
      shader.uniforms.uCliffPaintMap = this.cliffPaintUniform;
      shader.uniforms.uPathPaintMap = this.pathPaintUniform;
      shader.uniforms.uGrassMeanLinear = this.grassMeanLinearUniform;
      shader.uniforms.uWaterLevel = this.waterLevelUniform;
      shader.uniforms.uSunDir = this.sunDirUniform;
      shader.uniforms.uTime = this.timeUniform;
      shader.uniforms.uWindVec = this.windVecUniform;
      shader.uniforms.uCloudShadowStrength = this.cloudShadowStrengthUniform;
      shader.uniforms.uSurfaceWetness = this.surfaceWetnessUniform;
      shader.uniforms.uCamPos = this.camPosUniform;
      shader.uniforms.uFocusPos = this.focusPosUniform;
      shader.uniforms.uOccludeEnabled = this.occludeEnabledUniform;
      shader.uniforms.uOccludeRadius = this.occludeRadiusUniform;
      shader.uniforms.uCaveCutawayTarget = this.caveCutawayTargetUniform;
      shader.uniforms.uCaveCutawayStrength = this.caveCutawayStrengthUniform;
      shader.uniforms.uCraterPosRad = this.craterPosRadUniform;
      shader.uniforms.uCraterHeat = this.craterHeatUniform;

      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
attribute float aScorch;
attribute float aPathMask;
varying vec3 vTerrainWorldPos;
varying vec3 vTerrainWorldNormal;
varying float vTerrainScorch;
varying float vTerrainPathMask;`,
        )
        .replace(
          "#include <worldpos_vertex>",
          `#include <worldpos_vertex>
vec4 terrainWorldPos4 = modelMatrix * vec4( transformed, 1.0 );
vTerrainWorldPos = terrainWorldPos4.xyz;
vTerrainWorldNormal = normalize( mat3( modelMatrix ) * objectNormal );
vTerrainScorch = aScorch;
vTerrainPathMask = aPathMask;`,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
uniform sampler2D uGrassPaintMap;
uniform sampler2D uCliffPaintMap;
uniform sampler2D uPathPaintMap;
uniform vec3 uGrassMeanLinear;
uniform float uWaterLevel;
uniform vec3 uSunDir;
uniform float uTime;
uniform vec2 uWindVec;
uniform float uCloudShadowStrength;
uniform float uSurfaceWetness;
uniform vec3 uCamPos;
uniform vec3 uFocusPos;
uniform float uOccludeEnabled;
uniform float uOccludeRadius;
uniform vec3 uCaveCutawayTarget;
uniform float uCaveCutawayStrength;
uniform vec4 uCraterPosRad[${MAX_ACTIVE_CRATERS}];
uniform float uCraterHeat[${MAX_ACTIVE_CRATERS}];
varying vec3 vTerrainWorldPos;
varying vec3 vTerrainWorldNormal;
varying float vTerrainScorch;
varying float vTerrainPathMask;

float bayer4x4( vec2 fragCoord ) {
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
}`,
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
// 4x4 Bayer ordered screen-door camera-obstruction dithering so cliffs/arches never hide the active critter
if ( uOccludeEnabled > 0.5 ) {
  vec3 occSeg = uFocusPos - uCamPos;
  float occSegLen = length( occSeg );
  if ( occSegLen > 2.5 ) {
    float occT = dot( vTerrainWorldPos - uCamPos, occSeg ) / ( occSegLen * occSegLen );
    float distToFocus = occSegLen * ( 1.0 - occT );
    if ( occT > 0.16 && occT < 0.88 && distToFocus > 1.65 ) {
      vec3 occClosest = uCamPos + occSeg * occT;
      float occPerp = length( vTerrainWorldPos - occClosest );
      if ( occPerp < uOccludeRadius ) {
        float radialFade = 1.0 - smoothstep( 0.35, uOccludeRadius, occPerp );
        float endFade = smoothstep( 0.16, 0.28, occT ) * ( 1.0 - smoothstep( 0.74, 0.88, occT ) );
        float occCut = clamp( radialFade * endFade * 0.62, 0.0, 0.62 );
        if ( occCut > bayer4x4( gl_FragCoord.xy ) + 0.02 ) {
          discard;
        }
      }
    }
  }
}
// 4x4 Bayer cave-roof cutaway dithering when active critter enters an enclosed tunnel
if ( uCaveCutawayStrength > 0.01 ) {
  float roofHeight = vTerrainWorldPos.y - uCaveCutawayTarget.y;
  float roofRad = length( vTerrainWorldPos.xz - uCaveCutawayTarget.xz );
  if ( roofHeight > 0.55 && roofRad < 3.8 ) {
    float heightMask = smoothstep( 0.55, 1.45, roofHeight );
    float radMask = 1.0 - smoothstep( 1.25, 3.8, roofRad );
    float caveCut = clamp( heightMask * radMask * uCaveCutawayStrength * 0.88, 0.0, 0.88 );
    if ( caveCut > bayer4x4( gl_FragCoord.xy ) + 0.02 ) {
      discard;
    }
  }
}
vec3 triN = normalize( vTerrainWorldNormal );
vec3 triW = pow( max( abs( triN ), vec3( 1e-4 ) ), vec3( 4.0 ) );
triW /= max( triW.x + triW.y + triW.z, 1e-4 );
vec2 wallAbs = abs( triN.xz );
float wallAbsSum = wallAbs.x + wallAbs.y;
vec2 wallDir = wallAbsSum > 0.001 ? ( wallAbs / max( wallAbsSum, 1e-4 ) ) : vec2( 0.5, 0.5 );
vec2 wallW = pow( max( wallDir, vec2( 1e-4 ) ), vec2( 4.0 ) );
wallW /= max( wallW.x + wallW.y, 1e-4 );
float wallSideMask = 1.0 - smoothstep( 0.78, 0.96, abs( triN.y ) );
float triScale = 0.16;
vec2 triUvX = vTerrainWorldPos.zy * triScale;
vec2 triUvY = vTerrainWorldPos.xz * triScale;
vec2 triUvZ = vTerrainWorldPos.xy * triScale;

#ifdef USE_BUMPMAP
  vec3 triBR_X = texture2D( bumpMap, triUvX ).rgb;
  vec3 triBR_Y = texture2D( bumpMap, triUvY ).rgb;
  vec3 triBR_Z = texture2D( bumpMap, triUvZ ).rgb;
  float triCliffHeight = triBR_X.r * wallW.x + triBR_Z.r * wallW.y;
  float triGroundHeight = triBR_Y.b;
  float triRough = triBR_X.g * triW.x + triBR_Y.g * triW.y + triBR_Z.g * triW.z;
#else
  float triCliffHeight = 0.5;
  float triGroundHeight = 0.5;
  float triRough = 0.85;
#endif

// Anti-tiling dual-scale hand-painted meadow grass & vertical triplanar geological cliff rock
vec2 macroGrassUv = mat2( 0.8, -0.6, 0.6, 0.8 ) * ( triUvY * 0.41 );
vec3 grassPaintFine = texture2D( uGrassPaintMap, triUvY ).rgb;
vec3 grassPaintMacro = texture2D( uGrassPaintMap, macroGrassUv ).rgb;
float macroBlend = 0.34 + 0.16 * sin( vTerrainWorldPos.x * 0.14 - vTerrainWorldPos.z * 0.13 );
vec3 grassPaint = mix( grassPaintFine, grassPaintMacro, macroBlend );

vec3 cliffPaintX = texture2D( uCliffPaintMap, triUvX ).rgb;
vec3 cliffPaintZ = texture2D( uCliffPaintMap, triUvZ ).rgb;
vec3 cliffWallPaintFine = cliffPaintX * wallW.x + cliffPaintZ * wallW.y;
vec3 cliffMacroX = texture2D( uCliffPaintMap, triUvX * 0.39 + vec2( 0.27, 0.13 ) ).rgb;
vec3 cliffMacroZ = texture2D( uCliffPaintMap, triUvZ * 0.39 + vec2( 0.19, 0.31 ) ).rgb;
vec3 cliffWallPaintMacro = cliffMacroX * wallW.x + cliffMacroZ * wallW.y;
float cliffMacroBlend = 0.24 + 0.14 * sin( vTerrainWorldPos.y * 0.18 + vTerrainWorldPos.x * 0.09 - vTerrainWorldPos.z * 0.08 );
vec3 cliffWallPaint = mix( cliffWallPaintFine, cliffWallPaintMacro, cliffMacroBlend );

// Preserve raw vertex luminance & chroma before richness curve to separate true blast scorch from dark crevice AO
vec3 rawVertexCol = diffuseColor.rgb;
float rawVertexLum = dot( rawVertexCol, vec3( 0.299, 0.587, 0.114 ) );
float rawMaxCh = max( rawVertexCol.r, max( rawVertexCol.g, rawVertexCol.b ) );
float rawMinCh = min( rawVertexCol.r, min( rawVertexCol.g, rawVertexCol.b ) );
float rawSat = ( rawMaxCh - rawMinCh ) / max( rawMaxCh, 0.001 );
// True charred blast scorch from permanent SDF aScorch attribute + desaturated vertex darks
float scorchDetect = ( 1.0 - smoothstep( 0.15, 0.34, rawVertexLum ) ) * ( 1.0 - smoothstep( 0.18, 0.42, rawSat ) * 0.65 );
float persistentScorch = clamp( max( vTerrainScorch, scorchDetect ), 0.0, 1.0 );
float unscorchedMask = clamp( 1.0 - persistentScorch, 0.0, 1.0 );
float snowMask = smoothstep( 0.78, 0.90, rawMinCh )
  * smoothstep( 0.45, 0.68, triN.y );

// Evaluate recent blast crater ring buffer strictly for glowing fresh-ember heat decay & instant pre-remesh ash
float freshCraterEmber = 0.0;
float freshCraterAsh = 0.0;
for ( int ci = 0; ci < ${MAX_ACTIVE_CRATERS}; ci++ ) {
  vec4 cpr = uCraterPosRad[ci];
  float cHeat = uCraterHeat[ci];
  if ( cpr.w > 0.05 && cHeat > 0.005 ) {
    float cDist = length( vTerrainWorldPos - cpr.xyz );
    float normR = cDist / max( cpr.w, 0.25 );
    float scorchCore = 1.0 - smoothstep( 0.65, 1.18, normR );
    float scorchRim = ( 1.0 - smoothstep( 0.95, 1.42, normR ) ) * 0.42;
    freshCraterAsh = max( freshCraterAsh, clamp( scorchCore * 0.85 + scorchRim, 0.0, 0.92 ) * min( 1.0, cHeat * 3.0 ) );
    float innerGlow = 1.0 - smoothstep( 0.55, 1.08, normR );
    freshCraterEmber = max( freshCraterEmber, innerGlow * cHeat );
  }
}
float combinedScorch = clamp( max( persistentScorch, freshCraterAsh ), 0.0, 1.0 );
unscorchedMask = clamp( 1.0 - combinedScorch, 0.0, 1.0 );

// Height-lerped scalloped mossy cliff-lip overhang & clean material masks (grass / sand / snow / crater floor vs steep cliff)
float aboveShore = smoothstep( uWaterLevel + 0.85, uWaterLevel + 1.75, vTerrainWorldPos.y );
float lipWave =
  sin( vTerrainWorldPos.x * 0.85 ) * cos( vTerrainWorldPos.z * 0.85 ) * 0.135 +
  sin( ( vTerrainWorldPos.x + vTerrainWorldPos.z ) * 1.65 ) * 0.045;
float heightCreviceShift = ( triCliffHeight - 0.5 ) * 0.14;
float scallopedNy = triN.y + lipWave * aboveShore + heightCreviceShift;
float grassMask = smoothstep( 0.46, 0.66, scallopedNy ) * aboveShore * ( 1.0 - snowMask ) * unscorchedMask;
float sandMask = smoothstep( 0.42, 0.64, triN.y ) * ( 1.0 - aboveShore );
float groundFlatMask = clamp( max( smoothstep( 0.46, 0.68, scallopedNy ), sandMask ), 0.0, 1.0 );
float cliffMask = 1.0 - groundFlatMask;
float mossLipMask =
  smoothstep( 0.36, 0.49, scallopedNy ) *
  ( 1.0 - smoothstep( 0.52, 0.68, scallopedNy ) ) *
  aboveShore *
  ( 1.0 - snowMask ) *
  unscorchedMask;
float lipShadowMask =
  smoothstep( 0.16, 0.34, scallopedNy ) *
  ( 1.0 - smoothstep( 0.36, 0.50, scallopedNy ) ) *
  aboveShore *
  unscorchedMask;

// Exact piecewise IEC 61966-2-1 sRGB-to-Linear vertex color decode
vec3 rawSrgbSafe = max( diffuseColor.rgb, vec3( 0.0 ) );
vec3 srgbLinLow = rawSrgbSafe / 12.92;
vec3 srgbLinHigh = pow( max( ( rawSrgbSafe + 0.055 ) / 1.055, vec3( 1e-4 ) ), vec3( 2.4 ) );
diffuseColor.rgb = mix( srgbLinLow, srgbLinHigh, step( vec3( 0.04045 ), rawSrgbSafe ) );

// Painterly meadow gouache + per-biome linear grass normalization + dappled warm-sunlit vs cool-teal shadow wave
float dappleWave =
  sin( vTerrainWorldPos.x * 0.22 + sin( vTerrainWorldPos.z * 0.18 ) * 1.35 ) *
  cos( vTerrainWorldPos.z * 0.21 - cos( vTerrainWorldPos.x * 0.16 ) * 1.15 );
float sunDapple = smoothstep( -0.68, 0.72, dappleWave );
vec3 dappleTint = mix( vec3( 0.84, 0.90, 0.94 ), vec3( 1.22, 1.06, 0.78 ), sunDapple );
vec3 grassPaintFactor = clamp( grassPaint / max( uGrassMeanLinear, vec3( 0.04 ) ), 0.48, 1.62 );
vec3 paintedGrassCol = diffuseColor.rgb * mix( vec3( 1.0 ), grassPaintFactor, 0.60 ) * dappleTint;
paintedGrassCol = mix( paintedGrassCol, grassPaint * 1.12 * dappleTint, 0.62 * ( 1.0 - snowMask ) );

// Height-lerped worn flagstone & dusty dirt walkway blending (grass & moss tuck into mortar seams first)
vec3 pathCobbleCol = texture2D( uPathPaintMap, triUvY * 2.1 ).rgb;
float cobbleLum = dot( pathCobbleCol, vec3( 0.299, 0.587, 0.114 ) );
float pathMask = clamp( vTerrainPathMask * smoothstep( 0.56, 0.78, triN.y ) * aboveShore * unscorchedMask * ( 1.0 - snowMask * 0.7 ), 0.0, 1.0 );
float hA = triGroundHeight + ( 1.0 - pathMask );
float hB = cobbleLum * 1.2 + pathMask;
float maxH = max( hA, hB ) - 0.14;
float wA = max( 0.0, hA - maxH );
float wB = max( 0.0, hB - maxH );
float pathBlend = clamp( wB / max( 0.0001, wA + wB ), 0.0, 1.0 ) * smoothstep( 0.04, 0.28, pathMask );
paintedGrassCol = mix( paintedGrassCol, pathCobbleCol * dappleTint, pathBlend * 0.78 );

// Organic horizontal ground shading for meadow, sandy beaches, snow caps & flat scorched craters (zero cliff strata)
float groundGrain = 0.84 + triGroundHeight * 0.30;
vec3 sandRipples = diffuseColor.rgb * mix( 0.90, 1.10, triGroundHeight ) * mix( vec3( 0.97, 0.98, 1.02 ), vec3( 1.04, 1.01, 0.94 ), sunDapple );
vec3 scorchedGroundCol = diffuseColor.rgb * groundGrain * vec3( 0.82, 0.78, 0.75 );
vec3 snowCol = diffuseColor.rgb * ( 0.93 + triGroundHeight * 0.14 );
vec3 organicGroundCol = mix( sandRipples, paintedGrassCol, aboveShore );
organicGroundCol = mix( scorchedGroundCol, organicGroundCol, unscorchedMask );
organicGroundCol = mix( organicGroundCol, snowCol, snowMask );

// Painterly sculpted geological rock strata on steep cliffs (smooth stone underside on flat cave/arch roofs)
float cliffPaintLum = dot( cliffWallPaint, vec3( 0.299, 0.587, 0.114 ) );
float cliffRelief = clamp( cliffPaintLum / 0.30, 0.30, 1.44 );
vec3 cliffChroma = clamp( ( cliffWallPaint / max( cliffPaintLum, 0.02 ) ) * 0.52 + 0.48, 0.62, 1.40 );
vec3 paintedCliffCol = diffuseColor.rgb * cliffRelief * mix( vec3( 1.0 ), cliffChroma, 0.52 * unscorchedMask );
paintedCliffCol = mix( paintedCliffCol, cliffWallPaint * 1.14, 0.22 * unscorchedMask * ( 1.0 - snowMask ) );
paintedCliffCol = mix( diffuseColor.rgb * ( 0.90 + triGroundHeight * 0.20 ), paintedCliffCol, wallSideMask );
// Subtle coastal talus/salt-bleached rock transition right above waterline
float coastalTalus = ( 1.0 - aboveShore ) * wallSideMask * smoothstep( uWaterLevel + 0.15, uWaterLevel + 1.15, vTerrainWorldPos.y );
paintedCliffCol = mix( paintedCliffCol, paintedCliffCol * vec3( 1.06, 1.04, 0.98 ), coastalTalus * 0.28 );

diffuseColor.rgb = mix( paintedCliffCol, organicGroundCol, groundFlatMask );

// Subtle height-lerped scree crevice darkening + permanent/fresh crater ash
float screeCrevice = ( 1.0 - smoothstep( 0.26, 0.54, triCliffHeight ) ) * cliffMask * wallSideMask * unscorchedMask;
diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.62, 0.60, 0.58 ), screeCrevice * 0.55 );
diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.42, 0.38, 0.36 ), combinedScorch * 0.68 );

// Scalloped mossy lip accent + crisp cool overhang shadow band tucked right below the grass rim
diffuseColor.rgb = mix(
  diffuseColor.rgb,
  paintedGrassCol * vec3( 0.86, 1.06, 0.78 ),
  mossLipMask * 0.55
);
diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.70, 0.76, 0.86 ), lipShadowMask * 0.68 );
diffuseColor.rgb += vec3( 0.04, 0.05, 0.06 ) * snowMask * ( triGroundHeight - 0.35 );

// Warm-vs-cool stylized shadow contrast: cool teal-indigo crevices & overhangs vs golden sunlit crests
vec3 sunDirN = normalize( uSunDir );
float sunFacing = clamp( dot( triN, sunDirN ), 0.0, 1.0 );
float overhangCool = clamp( ( 1.0 - smoothstep( -0.32, 0.24, triN.y ) ) + ( 1.0 - sunFacing ) * 0.42, 0.0, 1.0 );
float creviceCool = 1.0 - smoothstep( 0.20, 0.52, rawVertexLum );
float coolShadowWeight = clamp( max( overhangCool * 0.84, creviceCool * 0.68 ), 0.0, 1.0 );
diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.76, 0.88, 1.04 ), coolShadowWeight * 0.72 );
float sunlitCrest = grassMask * smoothstep( 0.34, 0.90, sunFacing ) * ( 1.0 - snowMask * 0.6 );
diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 1.12, 1.08, 0.86 ), sunlitCrest );
// Subtle sunlit botanical rim-lip sheen where meadow turf crowns steep rocky overhangs
float rimGrass = grassMask * smoothstep( 0.35, 0.72, triN.y ) * ( 1.0 - smoothstep( 0.72, 0.96, triN.y ) ) * sunFacing;
diffuseColor.rgb += vec3( 0.045, 0.06, 0.015 ) * rimGrass * ( 1.0 - snowMask );

// Drifting world-space cloud shadows gliding naturally across island meadows & cliffs
if ( uCloudShadowStrength > 0.01 ) {
  vec2 cloudDrift = uWindVec * ( uTime * 0.085 );
  vec2 csUv = vTerrainWorldPos.xz * 0.048 - cloudDrift;
  float csA = sin( csUv.x * 1.45 + cos( csUv.y * 1.15 ) * 1.35 );
  float csB = cos( csUv.y * 1.35 - sin( csUv.x * 1.25 ) * 1.2 );
  float cloudMask = smoothstep( 0.14, 0.78, ( csA * csB ) * 0.5 + 0.5 );
  float shadowAmt = clamp( uCloudShadowStrength, 0.0, 0.42 ) * cloudMask * ( 0.45 + 0.55 * sunFacing );
  diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.74, 0.82, 0.94 ), shadowAmt );
}

// Wet coastal shoreline band (uWaterLevel - 0.35 .. uWaterLevel + 0.95) + storm rain surface wetness
float wetBand =
  smoothstep( uWaterLevel - 0.35, uWaterLevel + 0.05, vTerrainWorldPos.y ) *
  ( 1.0 - smoothstep( uWaterLevel + 0.25, uWaterLevel + 0.95, vTerrainWorldPos.y ) );
float submergedWet = 1.0 - smoothstep( uWaterLevel - 0.35, uWaterLevel + 0.05, vTerrainWorldPos.y );
float stormRainWet = clamp( uSurfaceWetness * smoothstep( 0.15, 0.85, triN.y ), 0.0, 0.85 );
float wetness = clamp( max( max( wetBand, submergedWet * 0.95 ), stormRainWet ), 0.0, 1.0 );
diffuseColor.rgb *= mix( 1.0, 0.76, wetness );
// Subtle rain-slicked sky glint & animated micro-puddle ripples on flat wet stone/terraces during stormfront squalls
if ( uSurfaceWetness > 0.08 ) {
  vec3 viewDirW = normalize( uCamPos - vTerrainWorldPos );
  vec3 halfSky = normalize( viewDirW + normalize( uSunDir * 0.35 + vec3( 0.0, 1.0, 0.0 ) ) );
  float wetGlint = pow( max( 1e-4, max( dot( triN, halfSky ), 0.0 ) ), 24.0 ) * uSurfaceWetness;
  diffuseColor.rgb += vec3( 0.14, 0.20, 0.28 ) * wetGlint * ( 0.45 + 0.55 * wetness );
  if ( groundFlatMask > 0.45 && snowMask < 0.2 ) {
    vec2 pCell = floor( vTerrainWorldPos.xz * 0.72 );
    vec2 pLoc = fract( vTerrainWorldPos.xz * 0.72 ) - 0.5;
    float pHash = fract( sin( dot( pCell, vec2( 127.1, 311.7 ) ) ) * 43758.5453 );
    float pPhase = fract( uTime * 1.45 + pHash * 6.2831 );
    float pDist = length( pLoc );
    float pRing = ( 1.0 - smoothstep( 0.018, 0.065, abs( pDist - pPhase * 0.38 ) ) ) * ( 1.0 - pPhase );
    float pFade = smoothstep( 0.45, 0.78, groundFlatMask ) * ( 1.0 - snowMask ) * uSurfaceWetness;
    diffuseColor.rgb += vec3( 0.22, 0.34, 0.46 ) * pRing * pFade * 0.42;
  }
}

// Micro-crystalline alpine snow diamond glints & warm sunlit canyon cliff strata rim bounce
if ( snowMask > 0.14 || cliffMask > 0.24 ) {
  vec3 viewW = normalize( uCamPos - vTerrainWorldPos );
  if ( snowMask > 0.14 ) {
    vec2 snowGrid = floor( vTerrainWorldPos.xz * 3.8 + vec2( vTerrainWorldPos.y * 2.1 ) );
    float snowHash = fract( sin( dot( snowGrid, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
    vec3 snowHalf = normalize( viewW + normalize( uSunDir ) );
    float snowSpec = pow( max( 1e-4, max( dot( triN, snowHalf ), 0.0 ) ), 28.0 );
    float glintMask = smoothstep( 0.86, 0.99, snowHash ) * snowSpec * ( 1.0 - wetness * 0.6 );
    diffuseColor.rgb += vec3( 0.42, 0.50, 0.62 ) * glintMask * snowMask;
  }
  if ( cliffMask > 0.24 ) {
    float rimGraz = pow( max( 1e-4, 1.0 - max( dot( triN, viewW ), 0.0 ) ), 2.6 );
    float warmStrata = rimGraz * sunFacing * cliffMask * ( 1.0 - snowMask ) * 0.16;
    diffuseColor.rgb += vec3( 0.32, 0.22, 0.14 ) * warmStrata;
  }
}

// Animated underwater sunlight caustics shimmering across shallow submerged sandy coves & reef rock
float subDepth = uWaterLevel + 0.30 - vTerrainWorldPos.y;
if ( subDepth > 0.0 ) {
  float depthFade = smoothstep( 0.0, 0.45, subDepth ) * ( 1.0 - smoothstep( 1.2, 4.8, subDepth ) );
  float upCatch = smoothstep( 0.15, 0.75, triN.y ) * ( 0.35 + 0.65 * sunFacing );
  vec2 cUv = vTerrainWorldPos.xz * 0.62;
  float ca1 = sin( cUv.x * 1.4 + uTime * 1.7 + sin( cUv.y * 1.15 - uTime * 1.1 ) );
  float ca2 = cos( cUv.y * 1.35 - uTime * 1.45 + cos( cUv.x * 1.25 + uTime * 0.95 ) );
  float causticNet = pow( max( 1e-4, clamp( 1.0 - abs( ca1 + ca2 ) * 0.55, 0.0, 1.0 ) ), 3.2 );
  diffuseColor.rgb += vec3( 0.20, 0.44, 0.42 ) * causticNet * depthFade * upCatch;
}`,
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `float roughnessFactor = roughness;
float biomeRough = mix( 0.76 + triRough * 0.14, 0.90 + ( triRough - 0.5 ) * 0.06, grassMask );
biomeRough = mix( biomeRough, 0.84 + ( triGroundHeight - 0.5 ) * 0.08, sandMask );
biomeRough = mix( biomeRough, 0.62 + triRough * 0.10, snowMask );
biomeRough = mix( biomeRough, 0.96, clamp( combinedScorch * 0.85, 0.0, 1.0 ) );
roughnessFactor = clamp( mix( biomeRough, 0.24, wetness ), 0.18, 0.98 );`,
        )
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
if ( freshCraterEmber > 0.01 ) {
  float veinPattern = smoothstep( 0.34, 0.84, 1.0 - triCliffHeight ) *
    ( 0.58 + 0.42 * sin( vTerrainWorldPos.x * 2.6 + vTerrainWorldPos.z * 2.2 - uTime * 2.8 ) );
  float crackLine = pow( max( 1e-4, veinPattern ), 1.65 );
  float pulse = 0.80 + 0.20 * sin( uTime * 4.5 + vTerrainWorldPos.x * 0.7 );
  vec3 emberCol = mix( vec3( 1.25, 0.28, 0.04 ), vec3( 2.15, 0.92, 0.22 ), crackLine );
  totalEmissiveRadiance += emberCol * freshCraterEmber * ( 0.34 + crackLine * 1.15 ) * pulse * ( 1.0 - wetness * 0.65 );
}`,
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#ifdef USE_NORMALMAP_TANGENTSPACE
  float wetNormalDamp = mix( 1.0, 0.45, wetness );
  float cliffNormWeight = cliffMask * wallSideMask;
  vec3 tNormX = texture2D( normalMap, triUvX ).xyz * 2.0 - 1.0;
  vec3 tNormZ = texture2D( normalMap, triUvZ ).xyz * 2.0 - 1.0;
  vec3 tNormY1 = texture2D( normalMap, triUvY * 1.35 ).xyz * 2.0 - 1.0;
  vec3 tNormY2 = texture2D( normalMap, ( mat2( 0.8, -0.6, 0.6, 0.8 ) * triUvY ) * 2.15 ).xyz * 2.0 - 1.0;
  vec3 tNormY = normalize( vec3( ( tNormY1.xy + tNormY2.xy ) * 0.5, 1.0 ) );

  tNormX.xy *= normalScale * 1.38 * wetNormalDamp;
  tNormZ.xy *= normalScale * 1.38 * wetNormalDamp;
  float groundNormStr = mix( 0.34, 0.48, sandMask ) * ( 1.0 - snowMask * 0.45 ) * wetNormalDamp;
  tNormY.xy *= normalScale * groundNormStr;

  float signX = triN.x >= 0.0 ? 1.0 : -1.0;
  float signY = triN.y >= 0.0 ? 1.0 : -1.0;
  float signZ = triN.z >= 0.0 ? 1.0 : -1.0;
  vec3 worldCliffX = vec3( triN.x, triN.y + tNormX.y, triN.z + tNormX.x * signX );
  vec3 worldCliffZ = vec3( triN.x + tNormZ.x * signZ, triN.y + tNormZ.y, triN.z );
  vec3 worldCliffN = normalize( worldCliffX * wallW.x + worldCliffZ * wallW.y );
  vec3 worldGroundN = normalize( vec3( triN.x + tNormY.x, triN.y, triN.z + tNormY.y * signY ) );
  vec3 blendedWorldN = normalize( mix( worldGroundN, worldCliffN, cliffNormWeight ) );
  vec3 triViewN = normalize( ( viewMatrix * vec4( blendedWorldN, 0.0 ) ).xyz );
  normal = normalize( mix( normal, triViewN, max( cliffNormWeight, groundFlatMask * 0.72 ) ) );
#endif
#ifdef USE_BUMPMAP
  float groundBumpScale = mix( 0.26, 0.36, sandMask ) * ( 1.0 - snowMask * 0.45 );
  float rockWallBumpMask = cliffMask * wallSideMask;
  float activeBumpH = mix( triGroundHeight, triCliffHeight, rockWallBumpMask );
  float activeBumpStr = mix( bumpScale * groundBumpScale, bumpScale * 0.42, rockWallBumpMask ) * mix( 1.0, 0.45, wetness );
  vec2 triGrad = vec2( dFdx( activeBumpH ), dFdy( activeBumpH ) ) * activeBumpStr;
  normal = perturbNormalArb( - vViewPosition, normal, triGrad, faceDirection );
#endif`,
        );
    };
    this.rebuildAll(world);
  }

  /** Sync drifting cloud shadow wind/strength and storm rain surface wetness into terrain shader. */
  public setWeatherAtmosphere(
    windX: number,
    windZ: number,
    cloudShadowStrength: number,
    surfaceWetness: number,
  ): void {
    if (Number.isFinite(windX) && Number.isFinite(windZ)) {
      this.windVecUniform.value.set(windX, windZ);
    }
    if (Number.isFinite(cloudShadowStrength)) {
      this.cloudShadowStrengthUniform.value = Math.max(
        0,
        Math.min(0.45, cloudShadowStrength),
      );
    }
    if (Number.isFinite(surfaceWetness)) {
      this.surfaceWetnessUniform.value = Math.max(
        0,
        Math.min(1, surfaceWetness),
      );
    }
  }

  /** Advance animated underwater seabed caustics, smooth cave-roof cutaway fade, and recent crater ember cooling. */
  public update(dtSec: number, elapsedSec: number): void {
    if (Number.isFinite(elapsedSec)) {
      this.timeUniform.value = elapsedSec;
    }
    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.2)) : 0;
    if (safeDt <= 0) {
      return;
    }
    const cutawayDiff =
      this.targetCaveCutawayStrength - this.caveCutawayStrengthUniform.value;
    if (Math.abs(cutawayDiff) > 0.002) {
      const alpha = 1 - Math.exp(-12 * safeDt);
      this.caveCutawayStrengthUniform.value += cutawayDiff * alpha;
    } else {
      this.caveCutawayStrengthUniform.value = this.targetCaveCutawayStrength;
    }
    const decay = Math.exp(-CRATER_HEAT_DECAY_RATE * safeDt);
    const heats = this.craterHeatUniform.value;
    for (let i = 0; i < heats.length; i++) {
      const h = heats[i] ?? 0;
      if (h > 0) {
        const next = h * decay;
        heats[i] = next < 0.008 ? 0 : next;
      }
    }
  }

  /**
   * Smoothly 4x4 Bayer-dither overhead cave/tunnel roofs open when the active critter enters
   * an enclosed cavern (`enclosed = true`) so the player always sees their critter cleanly.
   */
  public setCaveCutawayTarget(pos: Vec3 | null, enclosed: boolean): void {
    if (
      !enclosed ||
      !pos ||
      !Number.isFinite(pos.x) ||
      !Number.isFinite(pos.y) ||
      !Number.isFinite(pos.z)
    ) {
      this.targetCaveCutawayStrength = 0;
      return;
    }
    this.caveCutawayTargetUniform.value.set(pos.x, pos.y, pos.z);
    this.targetCaveCutawayStrength = 1;
  }

  /** Return current cave-roof cutaway state for diagnostics and unit tests. */
  public getCaveCutawayState(): {
    target: Vec3;
    targetStrength: number;
    currentStrength: number;
  } {
    return {
      target: {
        x: this.caveCutawayTargetUniform.value.x,
        y: this.caveCutawayTargetUniform.value.y,
        z: this.caveCutawayTargetUniform.value.z,
      },
      targetStrength: this.targetCaveCutawayStrength,
      currentStrength: this.caveCutawayStrengthUniform.value,
    };
  }

  /** Register a fresh explosion crater so its cavity displays charred ash and glowing cooling ember veins. */
  public registerBlastCrater(center: Vec3, radius: number): void {
    if (
      !Number.isFinite(center.x) ||
      !Number.isFinite(center.y) ||
      !Number.isFinite(center.z) ||
      !Number.isFinite(radius) ||
      radius <= 0
    ) {
      return;
    }
    const slot = this.nextCraterSlot % MAX_ACTIVE_CRATERS;
    this.nextCraterSlot = (this.nextCraterSlot + 1) % MAX_ACTIVE_CRATERS;
    const vec = this.craterPosRadUniform.value[slot];
    if (vec) {
      vec.set(center.x, center.y, center.z, Math.min(18, Math.max(0.5, radius)));
    }
    this.craterHeatUniform.value[slot] = 1.0;
  }

  /** Return count of currently glowing (hot) recent blast craters for diagnostics/tests. */
  public getActiveCraterCount(): number {
    let count = 0;
    for (const h of this.craterHeatUniform.value) {
      if (h > 0.01) {
        count += 1;
      }
    }
    return count;
  }

  /** Swap painted biome grass, cliff strata, packed relief, and Sobel normal maps cleanly. */
  public setTheme(theme: ThemeId): void {
    if (theme === this.activeTheme) {
      return;
    }
    this.activeTheme = theme;
    this.swapDetailTextures(theme, this.activeQuality);
  }

  /** Return the currently bound terrain biome theme. */
  public getTheme(): ThemeId {
    return this.activeTheme;
  }

  /** Update painterly terrain texture synthesis resolution for the active graphics quality tier. */
  public setGraphicsQuality(quality: GraphicsQuality): void {
    const nextRes = resolveTerrainTextureResolution(
      quality,
      this.options?.isSoftwareGl === true,
    );
    this.activeQuality = quality;
    if (nextRes === this.textureResolution) {
      return;
    }
    this.swapDetailTextures(this.activeTheme, quality);
  }

  /** Return the active terrain canvas synthesis resolution in pixels (64 / 256 / 512 / 1024 / 2048). */
  public getTextureResolution(): number {
    return this.textureResolution;
  }

  /**
   * Update 4x4 Bayer screen-door camera-obstruction dithering uniforms so cliffs, arches,
   * or rock walls between `camPos` and `focusPos` smoothly dither open around the active critter.
   */
  public updateCameraOcclusion(
    camPos: Vec3,
    focusPos: Vec3,
    enabled: boolean,
  ): void {
    if (
      !enabled ||
      !Number.isFinite(camPos.x) ||
      !Number.isFinite(camPos.y) ||
      !Number.isFinite(camPos.z) ||
      !Number.isFinite(focusPos.x) ||
      !Number.isFinite(focusPos.y) ||
      !Number.isFinite(focusPos.z)
    ) {
      this.occludeEnabledUniform.value = 0;
      return;
    }
    this.camPosUniform.value.set(camPos.x, camPos.y, camPos.z);
    this.focusPosUniform.value.set(focusPos.x, focusPos.y, focusPos.z);
    this.occludeEnabledUniform.value = 1;
  }

  /** Return current Bayer camera-obstruction dithering uniform state for diagnostics/tests. */
  public getCameraOcclusionState(): {
    camPos: Vec3;
    focusPos: Vec3;
    enabled: boolean;
  } {
    return {
      camPos: {
        x: this.camPosUniform.value.x,
        y: this.camPosUniform.value.y,
        z: this.camPosUniform.value.z,
      },
      focusPos: {
        x: this.focusPosUniform.value.x,
        y: this.focusPosUniform.value.y,
        z: this.focusPosUniform.value.z,
      },
      enabled: this.occludeEnabledUniform.value > 0.5,
    };
  }

  private swapDetailTextures(
    theme: ThemeId,
    quality: GraphicsQuality | undefined,
  ): void {
    const prevGrass = this.grassPaintTexture;
    const prevCliff = this.cliffPaintTexture;
    const prevPath = this.pathPaintTexture;
    const prevRelief = this.reliefTexture;
    const prevNormal = this.normalTexture;

    const next = createProceduralDetailTextures(theme, {
      ...this.options,
      ...(quality ? { quality } : {}),
    });
    this.textureResolution = next.resolution;
    this.grassPaintTexture = next.grassPaintTexture;
    this.cliffPaintTexture = next.cliffPaintTexture;
    this.pathPaintTexture = next.pathPaintTexture;
    this.reliefTexture = next.reliefTexture;
    this.normalTexture = next.normalTexture;

    this.grassPaintUniform.value = this.grassPaintTexture;
    this.cliffPaintUniform.value = this.cliffPaintTexture;
    this.pathPaintUniform.value = this.pathPaintTexture;
    this.grassMeanLinearUniform.value.copy(next.grassMeanLinear);
    this.material.roughnessMap = this.reliefTexture;
    this.material.bumpMap = this.reliefTexture;
    this.material.normalMap = this.normalTexture;

    prevGrass.dispose();
    prevCliff.dispose();
    prevPath.dispose();
    prevRelief.dispose();
    prevNormal.dispose();
  }

  /** Update the dynamic water height driving the glossy darkened wet-shoreline shader band. */
  public setWaterLevel(y: number): void {
    if (!Number.isFinite(y)) {
      return;
    }
    this.waterLevelUniform.value = y;
  }

  /** Update the normalized directional sunlight vector driving warm crest vs cool overhang tinting. */
  public setSunDirection(dir: THREE.Vector3): void {
    if (
      !Number.isFinite(dir.x) ||
      !Number.isFinite(dir.y) ||
      !Number.isFinite(dir.z)
    ) {
      return;
    }
    if (dir.lengthSq() < 1e-6) {
      return;
    }
    this.sunDirUniform.value.copy(dir).normalize();
  }

  /** Rebuild only the specified dirty chunk keys, disposing replaced BufferGeometries. */
  public rebuildChunks(world: SdfWorld, dirtyKeys: readonly string[]): void {
    const uniqueKeys = new Set<string>(dirtyKeys);
    for (const key of uniqueKeys) {
      const coord = parseChunkKey(key);
      if (!coord) {
        continue;
      }
      this.chunkGenerations.set(key, ++this.nextChunkGen);
      this.rebuildSingleChunk(world, coord.cx, coord.cy, coord.cz);
    }
  }

  private worldGeneration = 0;

  /** Offload single crater chunk meshing to the background Web Worker and swap BufferGeometries on arrival. */
  public async rebuildChunksOffThread(
    world: SdfWorld,
    op: CarveOp,
    dirtyKeysHint?: readonly string[],
  ): Promise<void> {
    this.registerBlastCrater(op.center, op.radius);
    const gen = this.worldGeneration;
    const dispatchChunkGen = ++this.nextChunkGen;
    const chunks = await this.meshWorker.applyCarveAsync(
      op,
      world,
      dirtyKeysHint,
      true,
    );
    if (gen !== this.worldGeneration) {
      return;
    }
    for (const item of chunks) {
      if ((this.chunkGenerations.get(item.key) ?? 0) > dispatchChunkGen) {
        continue;
      }
      this.chunkGenerations.set(item.key, dispatchChunkGen);
      this.applyChunkMeshData(item.key, item.mesh);
    }
  }

  /** Offload batched crater/tunnel CarveOps to the background Web Worker with generation safety. */
  public async rebuildCarvesOffThread(
    world: SdfWorld,
    ops: readonly CarveOp[],
    dirtyKeysHint?: readonly string[],
  ): Promise<void> {
    if (ops.length === 0) {
      return;
    }
    for (const op of ops) {
      this.registerBlastCrater(op.center, op.radius);
    }
    const gen = this.worldGeneration;
    const dispatchChunkGen = ++this.nextChunkGen;
    const chunks = await this.meshWorker.applyCarvesAsync(
      ops,
      world,
      dirtyKeysHint,
      true,
    );
    if (gen !== this.worldGeneration) {
      return;
    }
    for (const item of chunks) {
      if ((this.chunkGenerations.get(item.key) ?? 0) > dispatchChunkGen) {
        continue;
      }
      this.chunkGenerations.set(item.key, dispatchChunkGen);
      this.applyChunkMeshData(item.key, item.mesh);
    }
  }

  /** Dispose all existing chunk geometries and mesh every chunk of the SDF world. */
  public rebuildAll(world: SdfWorld): void {
    if (world.theme !== this.activeTheme) {
      this.setTheme(world.theme);
    }
    this.clearActiveCraters();
    this.worldGeneration += 1;
    this.chunkGenerations.clear();
    this.nextChunkGen += 1;
    this.meshWorker.initWorld(
      world.seed,
      world.theme,
      world.mapScale,
      world.getCarveLogReadonly(),
    );
    this.clearAllChunks();
    for (const coord of world.getAllChunkCoords()) {
      this.rebuildSingleChunk(world, coord.cx, coord.cy, coord.cz);
    }
  }

  /** Dispose all chunk geometries, procedural textures, normal maps, and the shared terrain material. */
  public dispose(): void {
    this.clearActiveCraters();
    this.worldGeneration += 1;
    this.chunkGenerations.clear();
    this.meshWorker.dispose();
    this.clearAllChunks();
    this.grassPaintTexture.dispose();
    this.cliffPaintTexture.dispose();
    this.pathPaintTexture.dispose();
    this.reliefTexture.dispose();
    this.normalTexture.dispose();
    this.material.dispose();
  }

  private clearActiveCraters(): void {
    this.nextCraterSlot = 0;
    for (let i = 0; i < MAX_ACTIVE_CRATERS; i++) {
      this.craterPosRadUniform.value[i]?.set(0, -999, 0, 0);
      this.craterHeatUniform.value[i] = 0;
    }
  }

  private clearAllChunks(): void {
    for (const mesh of this.chunkMeshes.values()) {
      this.group.remove(mesh);
      mesh.geometry.dispose();
    }
    this.chunkMeshes.clear();
  }

  private rebuildSingleChunk(
    world: SdfWorld,
    cx: number,
    cy: number,
    cz: number,
  ): void {
    const key = chunkKey(cx, cy, cz);
    const meshData = meshChunkSurfaceNets(world, cx, cy, cz);
    this.applyChunkMeshData(key, meshData);
  }

  public applyChunkMeshData(key: string, meshData: ChunkMeshData): void {
    const existing = this.chunkMeshes.get(key);

    if (meshData.indices.length === 0 || meshData.positions.length === 0) {
      if (existing) {
        this.group.remove(existing);
        existing.geometry.dispose();
        this.chunkMeshes.delete(key);
      }
      return;
    }

    const uvs = buildBoxProjectedUvs(meshData.positions, meshData.normals);
    const vertCount = meshData.positions.length / 3;
    const scorch =
      meshData.scorch && meshData.scorch.length === vertCount
        ? meshData.scorch
        : new Float32Array(vertCount);
    const pathMask =
      meshData.pathMask && meshData.pathMask.length === vertCount
        ? meshData.pathMask
        : new Float32Array(vertCount);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(meshData.positions, 3),
    );
    geometry.setAttribute(
      "normal",
      new THREE.BufferAttribute(meshData.normals, 3),
    );
    geometry.setAttribute(
      "color",
      new THREE.BufferAttribute(meshData.colors, 3),
    );
    geometry.setAttribute("aScorch", new THREE.BufferAttribute(scorch, 1));
    geometry.setAttribute("aPathMask", new THREE.BufferAttribute(pathMask, 1));
    geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(meshData.indices, 1));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();

    if (existing) {
      existing.geometry.dispose();
      existing.geometry = geometry;
      return;
    }

    const mesh = new THREE.Mesh(geometry, this.material);
    mesh.name = `chunk_${key}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);
    this.chunkMeshes.set(key, mesh);
  }
}
