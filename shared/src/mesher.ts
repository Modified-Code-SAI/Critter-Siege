import { clamp01, distToSegment3DScalars, smoothstep } from "./math.js";
import type { SdfWorld } from "./sdf.js";
import type { CarveOp, Vec3 } from "./types.js";

const REUSABLE_CHUNK_SLAB = new Float32Array(24 * 24 * 24);
const REUSABLE_CELL_TO_VERT = new Int32Array(20 * 20 * 20);
const REUSABLE_CORNERS = new Float64Array(8);
const REUSABLE_RGB = new Float64Array(3);
const REUSABLE_NORMAL: Vec3 = { x: 0, y: 1, z: 0 };

// Growable reusable typed scratch buffers eliminating boxed number[] GC spikes per chunk build
let scratchPositions = new Float32Array(4096 * 3);
let scratchNormals = new Float32Array(4096 * 3);
let scratchColors = new Float32Array(4096 * 3);
let scratchIndices = new Uint32Array(8192 * 3);

function ensureVertexScratchCapacity(neededFloats: number): void {
  if (neededFloats <= scratchPositions.length) {
    return;
  }
  let nextCap = scratchPositions.length;
  while (nextCap < neededFloats) {
    nextCap *= 2;
  }
  const nextPos = new Float32Array(nextCap);
  nextPos.set(scratchPositions);
  scratchPositions = nextPos;
  const nextNorm = new Float32Array(nextCap);
  nextNorm.set(scratchNormals);
  scratchNormals = nextNorm;
  const nextCol = new Float32Array(nextCap);
  nextCol.set(scratchColors);
  scratchColors = nextCol;
}

function ensureIndexScratchCapacity(neededIndices: number): void {
  if (neededIndices <= scratchIndices.length) {
    return;
  }
  let nextCap = scratchIndices.length;
  while (nextCap < neededIndices) {
    nextCap *= 2;
  }
  const nextIdx = new Uint32Array(nextCap);
  nextIdx.set(scratchIndices);
  scratchIndices = nextIdx;
}

/** Indexed smooth triangle mesh buffers produced for a single terrain chunk. */
export interface ChunkMeshData {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
}

const CORNER_X = new Uint8Array([0, 1, 0, 1, 0, 1, 0, 1]);
const CORNER_Y = new Uint8Array([0, 0, 1, 1, 0, 0, 1, 1]);
const CORNER_Z = new Uint8Array([0, 0, 0, 0, 1, 1, 1, 1]);

const EDGE_C0 = new Uint8Array([
  // X-aligned edges
  0, 2, 4, 6,
  // Y-aligned edges
  0, 1, 4, 5,
  // Z-aligned edges
  0, 1, 2, 3,
]);

const EDGE_C1 = new Uint8Array([
  // X-aligned edges
  1, 3, 5, 7,
  // Y-aligned edges
  2, 3, 6, 7,
  // Z-aligned edges
  4, 5, 6, 7,
]);

/** Precomputed 12-bit mask of sign-changing cube edges for each 8-corner occupancy mask. */
const CELL_EDGE_MASK = new Uint16Array(256);
for (let m = 1; m < 255; m++) {
  let bits = 0;
  for (let e = 0; e < 12; e++) {
    const a = EDGE_C0[e] ?? 0;
    const b = EDGE_C1[e] ?? 0;
    if (((m >> a) & 1) !== ((m >> b) & 1)) {
      bits |= 1 << e;
    }
  }
  CELL_EDGE_MASK[m] = bits;
}

function sampleCreviceOcclusionTap(
  world: SdfWorld,
  x: number,
  y: number,
  z: number,
  expectedDist: number,
  minIx: number,
  maxIx: number,
  minIy: number,
  maxIy: number,
  minIz: number,
  maxIz: number,
): number {
  if (
    x <= minIx ||
    x >= maxIx ||
    y <= minIy ||
    y >= maxIy ||
    z <= minIz ||
    z >= maxIz
  ) {
    return 0;
  }
  const sampled = world.sample(x, y, z);
  if (!Number.isFinite(sampled) || sampled >= expectedDist) {
    return 0;
  }
  return clamp01((expectedDist - sampled) / expectedDist);
}

/**
 * 4-tap baked SDF hemisphere & sky-openness occlusion factor in [0.56, 1.0]
 * so arches, overhangs, caves, canyons, and blast craters receive grounded cavity shading.
 */
function computeSdfCreviceAo(
  world: SdfWorld,
  wx: number,
  wy: number,
  wz: number,
  nx: number,
  ny: number,
  nz: number,
  vs: number,
  minIx: number,
  maxIx: number,
  minIy: number,
  maxIy: number,
  minIz: number,
  maxIz: number,
): number {
  const d1 = 0.95 * vs;
  const d2 = 2.2 * vs;
  const d3 = 3.8 * vs;
  const d4 = 2.5 * vs;

  const occ1 = sampleCreviceOcclusionTap(
    world,
    wx + nx * d1,
    wy + ny * d1,
    wz + nz * d1,
    d1,
    minIx,
    maxIx,
    minIy,
    maxIy,
    minIz,
    maxIz,
  );
  const occ2 = sampleCreviceOcclusionTap(
    world,
    wx + nx * d2,
    wy + ny * d2,
    wz + nz * d2,
    d2,
    minIx,
    maxIx,
    minIy,
    maxIy,
    minIz,
    maxIz,
  );
  const occ3 = sampleCreviceOcclusionTap(
    world,
    wx + nx * d3,
    wy + ny * d3,
    wz + nz * d3,
    d3,
    minIx,
    maxIx,
    minIy,
    maxIy,
    minIz,
    maxIz,
  );
  const occ4 = sampleCreviceOcclusionTap(
    world,
    wx,
    wy + d4,
    wz,
    d4,
    minIx,
    maxIx,
    minIy,
    maxIy,
    minIz,
    maxIz,
  );

  const totalOcc = occ1 * 0.32 + occ2 * 0.26 + occ3 * 0.2 + occ4 * 0.22;
  return Math.max(0.56, Math.min(1.0, 1.0 - totalOcc * 0.52));
}

function signedDistanceToCarveSurface(
  px: number,
  py: number,
  pz: number,
  op: CarveOp,
): number {
  if (op.shape === "capsule" && op.end) {
    return (
      distToSegment3DScalars(
        px,
        py,
        pz,
        op.center.x,
        op.center.y,
        op.center.z,
        op.end.x,
        op.end.y,
        op.end.z,
      ) - op.radius
    );
  }
  const dx = px - op.center.x;
  const dy = py - op.center.y;
  const dz = pz - op.center.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - op.radius;
}

function filterChunkCarves(
  allCarves: readonly CarveOp[],
  chunkMinX: number,
  chunkMaxX: number,
  chunkMinY: number,
  chunkMaxY: number,
  chunkMinZ: number,
  chunkMaxZ: number,
): CarveOp[] {
  const result: CarveOp[] = [];
  for (const op of allCarves) {
    const pad = Math.max(0.1, op.radius) + 2.2;
    let opMinX = op.center.x;
    let opMaxX = op.center.x;
    let opMinY = op.center.y;
    let opMaxY = op.center.y;
    let opMinZ = op.center.z;
    let opMaxZ = op.center.z;

    if (op.shape === "capsule" && op.end) {
      opMinX = Math.min(opMinX, op.end.x);
      opMaxX = Math.max(opMaxX, op.end.x);
      opMinY = Math.min(opMinY, op.end.y);
      opMaxY = Math.max(opMaxY, op.end.y);
      opMinZ = Math.min(opMinZ, op.end.z);
      opMaxZ = Math.max(opMaxZ, op.end.z);
    }

    if (
      opMaxX + pad < chunkMinX ||
      opMinX - pad > chunkMaxX ||
      opMaxY + pad < chunkMinY ||
      opMinY - pad > chunkMaxY ||
      opMaxZ + pad < chunkMinZ ||
      opMinZ - pad > chunkMaxZ
    ) {
      continue;
    }
    result.push(op);
  }
  return result;
}

function pickTerrainColorInto(
  worldX: number,
  worldY: number,
  worldZ: number,
  normalY: number,
  theme: SdfWorld["theme"],
  worldHeight: number,
  outRgb: Float64Array,
): void {
  // Deterministic world-space organic color variation for sculpted natural biomes
  const patch =
    Math.sin(worldX * 0.17 + Math.cos(worldZ * 0.15) * 1.4) *
    Math.cos(worldZ * 0.19 - worldX * 0.07);
  const micro = Math.sin(worldX * 0.43 - worldZ * 0.39 + worldY * 0.31);

  // Deep cool slate rock strictly on true overhangs, arch undersides, and cave roofs
  if (normalY < -0.10) {
    const shade = patch * 0.035 + micro * 0.02;
    outRgb[0] = clamp01(0.35 + shade);
    outRgb[1] = clamp01(0.39 + shade);
    outRgb[2] = clamp01(0.45 + shade * 1.15);
    return;
  }

  // Sunlit alpine snow-dusted summit caps on Mountain Spine high peaks
  if (theme === "mountain_spine" && worldY > worldHeight * 0.56 && normalY > 0.52) {
    const glint = patch * 0.025 + micro * 0.015;
    outRgb[0] = clamp01(0.89 + glint);
    outRgb[1] = clamp01(0.93 + glint);
    outRgb[2] = clamp01(0.97 + glint);
    return;
  }

  // Warm golden sandy cove shoreline near the waterline
  if (worldY <= 3.0 && normalY > 0.45) {
    const ripple = patch * 0.035 + micro * 0.02;
    outRgb[0] = clamp01(0.89 + ripple);
    outRgb[1] = clamp01(0.79 + ripple * 0.9);
    outRgb[2] = clamp01(0.54 + ripple * 0.65);
    return;
  }

  // Sunlit biome meadow grass on flat tops with subtle warm/cool patches
  if (normalY > 0.66 && worldY > 3.0) {
    const altGlow = Math.min(0.06, Math.max(0, (worldY - 6.0) * 0.005));
    const warmCool = patch * 0.055 + micro * 0.022;
    if (theme === "mountain_spine") {
      // Crisp pine-alpine emerald meadow on Mountain Spine terraces
      outRgb[0] = clamp01(0.24 + warmCool * 0.9 + altGlow * 0.5);
      outRgb[1] = clamp01(0.66 + warmCool * 0.45 + altGlow);
      outRgb[2] = clamp01(0.3 - warmCool * 0.4 + altGlow * 0.4);
      return;
    }
    if (theme === "canyon_arch") {
      // Warm sunlit golden-olive savanna turf harmonized with Canyon Arch
      outRgb[0] = clamp01(0.56 + warmCool * 1.0 + altGlow * 0.6);
      outRgb[1] = clamp01(0.64 + warmCool * 0.55 + altGlow * 0.8);
      outRgb[2] = clamp01(0.26 - warmCool * 0.45 + altGlow * 0.25);
      return;
    }
    if (theme === "twin_pillars") {
      // Lush sea-breeze coastal meadow harmonized with Twin Pillars
      outRgb[0] = clamp01(0.24 + warmCool * 0.85 + altGlow * 0.5);
      outRgb[1] = clamp01(0.68 + warmCool * 0.5 + altGlow);
      outRgb[2] = clamp01(0.4 - warmCool * 0.35 + altGlow * 0.55);
      return;
    }
    // Vibrant warm emerald meadow on Emerald Spire
    outRgb[0] = clamp01(0.28 + warmCool * 1.1 + altGlow * 0.6);
    outRgb[1] = clamp01(0.72 + warmCool * 0.45 + altGlow);
    outRgb[2] = clamp01(0.22 - warmCool * 0.55 + altGlow * 0.3);
    return;
  }

  // Biome-harmonized mossy transition rim between meadow tops and steep cliffs
  if (normalY > 0.48 && normalY <= 0.66) {
    const mossMix = patch * 0.04 + micro * 0.02;
    if (theme === "canyon_arch") {
      outRgb[0] = clamp01(0.62 + mossMix);
      outRgb[1] = clamp01(0.54 + mossMix * 0.55);
      outRgb[2] = clamp01(0.25 - mossMix * 0.25);
      return;
    }
    if (theme === "twin_pillars") {
      outRgb[0] = clamp01(0.35 + mossMix * 0.8);
      outRgb[1] = clamp01(0.62 + mossMix * 0.55);
      outRgb[2] = clamp01(0.46 - mossMix * 0.2);
      return;
    }
    if (theme === "mountain_spine") {
      outRgb[0] = clamp01(0.36 + mossMix * 0.8);
      outRgb[1] = clamp01(0.58 + mossMix * 0.5);
      outRgb[2] = clamp01(0.4 - mossMix * 0.2);
      return;
    }
    outRgb[0] = clamp01(0.42 + mossMix);
    outRgb[1] = clamp01(0.62 + mossMix * 0.5);
    outRgb[2] = clamp01(0.26 - mossMix * 0.3);
    return;
  }

  // Stratified biome cliff bands harmonized with TerrainRenderer biome palettes
  const strata =
    Math.sin(worldY * 1.4 + patch * 0.35) * 0.065 +
    Math.sin(worldY * 3.1 + micro * 0.25) * 0.025;
  const cliffTone = patch * 0.035;
  if (theme === "mountain_spine") {
    outRgb[0] = clamp01(0.52 + strata * 0.8 + cliffTone);
    outRgb[1] = clamp01(0.56 + strata * 0.78 + cliffTone);
    outRgb[2] = clamp01(0.62 + strata * 0.72 + cliffTone);
    return;
  }
  if (theme === "twin_pillars") {
    outRgb[0] = clamp01(0.52 + strata * 0.8 + cliffTone);
    outRgb[1] = clamp01(0.57 + strata * 0.78 + cliffTone);
    outRgb[2] = clamp01(0.63 + strata * 0.72 + cliffTone);
    return;
  }
  if (theme === "canyon_arch") {
    outRgb[0] = clamp01(0.76 + strata * 1.05 + cliffTone);
    outRgb[1] = clamp01(0.36 + strata * 0.68 + cliffTone * 0.55);
    outRgb[2] = clamp01(0.22 + strata * 0.45 + cliffTone * 0.3);
    return;
  }
  outRgb[0] = clamp01(0.77 + strata + cliffTone);
  outRgb[1] = clamp01(0.48 + strata * 0.78 + cliffTone * 0.6);
  outRgb[2] = clamp01(0.29 + strata * 0.52 + cliffTone * 0.35);
}

function emitQuad(
  indexOffset: number,
  positions: Float32Array,
  a: number,
  b: number,
  c: number,
  d: number,
  flipWinding: boolean,
): number {
  ensureIndexScratchCapacity(indexOffset + 6);
  const ax = positions[a * 3] ?? 0;
  const ay = positions[a * 3 + 1] ?? 0;
  const az = positions[a * 3 + 2] ?? 0;
  const bx = positions[b * 3] ?? 0;
  const by = positions[b * 3 + 1] ?? 0;
  const bz = positions[b * 3 + 2] ?? 0;
  const cx = positions[c * 3] ?? 0;
  const cy = positions[c * 3 + 1] ?? 0;
  const cz = positions[c * 3 + 2] ?? 0;
  const dx = positions[d * 3] ?? 0;
  const dy = positions[d * 3 + 1] ?? 0;
  const dz = positions[d * 3 + 2] ?? 0;

  const diagAC = (cx - ax) * (cx - ax) + (cy - ay) * (cy - ay) + (cz - az) * (cz - az);
  const diagBD = (dx - bx) * (dx - bx) + (dy - by) * (dy - by) + (dz - bz) * (dz - bz);

  if (diagAC <= diagBD) {
    if (!flipWinding) {
      scratchIndices[indexOffset] = a;
      scratchIndices[indexOffset + 1] = b;
      scratchIndices[indexOffset + 2] = c;
      scratchIndices[indexOffset + 3] = a;
      scratchIndices[indexOffset + 4] = c;
      scratchIndices[indexOffset + 5] = d;
    } else {
      scratchIndices[indexOffset] = a;
      scratchIndices[indexOffset + 1] = c;
      scratchIndices[indexOffset + 2] = b;
      scratchIndices[indexOffset + 3] = a;
      scratchIndices[indexOffset + 4] = d;
      scratchIndices[indexOffset + 5] = c;
    }
  } else if (!flipWinding) {
    scratchIndices[indexOffset] = a;
    scratchIndices[indexOffset + 1] = b;
    scratchIndices[indexOffset + 2] = d;
    scratchIndices[indexOffset + 3] = b;
    scratchIndices[indexOffset + 4] = c;
    scratchIndices[indexOffset + 5] = d;
  } else {
    scratchIndices[indexOffset] = a;
    scratchIndices[indexOffset + 1] = d;
    scratchIndices[indexOffset + 2] = b;
    scratchIndices[indexOffset + 3] = b;
    scratchIndices[indexOffset + 4] = d;
    scratchIndices[indexOffset + 5] = c;
  }
  return indexOffset + 6;
}

/**
 * Extract a smooth Dual Surface Nets triangle mesh for chunk (cx, cy, cz).
 * Overlaps 1 cell on high borders so adjacent chunks stitch seamlessly with zero cracks.
 */
export function meshChunkSurfaceNets(
  world: SdfWorld,
  cx: number,
  cy: number,
  cz: number,
): ChunkMeshData {
  const { nx, ny, nz, voxelSize: vs, chunkSize: cs } = world.dims;
  const maxCellLimitX = nx - 2;
  const maxCellLimitY = ny - 2;
  const maxCellLimitZ = nz - 2;

  const startX = cx * cs;
  const startY = cy * cs;
  const startZ = cz * cs;

  if (
    !Number.isInteger(cx) ||
    !Number.isInteger(cy) ||
    !Number.isInteger(cz) ||
    startX < 0 ||
    startY < 0 ||
    startZ < 0 ||
    startX > maxCellLimitX ||
    startY > maxCellLimitY ||
    startZ > maxCellLimitZ
  ) {
    return {
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      colors: new Float32Array(0),
      indices: new Uint32Array(0),
    };
  }

  // Owned cells: [start .. ownedEnd - 1]; vertex cells include +1 high-border overlap
  const ownedEndX = Math.min(startX + cs, nx - 1);
  const ownedEndY = Math.min(startY + cs, ny - 1);
  const ownedEndZ = Math.min(startZ + cs, nz - 1);

  const maxCellX = Math.min(ownedEndX, maxCellLimitX);
  const maxCellY = Math.min(ownedEndY, maxCellLimitY);
  const maxCellZ = Math.min(ownedEndZ, maxCellLimitZ);

  const sizeX = maxCellX - startX + 1;
  const sizeY = maxCellY - startY + 1;
  const sizeZ = maxCellZ - startZ + 1;

  const slabW = sizeX + 1;
  const slabH = sizeY + 1;
  const slabD = sizeZ + 1;
  const slabWH = slabW * slabH;
  const neededSlab = slabWH * slabD;
  const slab =
    neededSlab <= REUSABLE_CHUNK_SLAB.length
      ? REUSABLE_CHUNK_SLAB
      : new Float32Array(neededSlab);

  // Single-pass contiguous chunk slab fetch + simultaneous empty-chunk early-out
  const hasSignChange = world.copyChunkSlab(
    startX,
    startY,
    startZ,
    slabW,
    slabH,
    slabD,
    slab,
  );

  if (!hasSignChange) {
    return {
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      colors: new Float32Array(0),
      indices: new Uint32Array(0),
    };
  }

  const totalCells = sizeX * sizeY * sizeZ;
  const cellToVert =
    totalCells <= REUSABLE_CELL_TO_VERT.length
      ? REUSABLE_CELL_TO_VERT
      : new Int32Array(totalCells);
  cellToVert.fill(-1, 0, totalCells);

  const allCarves = world.getCarveLogReadonly();
  const nearbyCarves =
    allCarves.length > 0
      ? filterChunkCarves(
          allCarves,
          startX * vs,
          (maxCellX + 1) * vs,
          startY * vs,
          (maxCellY + 1) * vs,
          startZ * vs,
          (maxCellZ + 1) * vs,
        )
      : EMPTY_CARVES;

  const vertCount = extractSurfaceVertices(
    world,
    slab,
    cellToVert,
    startX,
    startY,
    startZ,
    sizeX,
    sizeY,
    sizeZ,
    slabW,
    slabWH,
    vs,
    vs * 2.0,
    (nx - 3.0) * vs,
    vs * 2.0,
    (ny - 3.0) * vs,
    vs * 2.0,
    (nz - 3.0) * vs,
    nearbyCarves,
  );

  const indexCount = emitSurfaceQuads(
    slab,
    cellToVert,
    sizeX,
    sizeY,
    sizeZ,
    slabW,
    slabWH,
    ownedEndX - startX,
    ownedEndY - startY,
    ownedEndZ - startZ,
  );

  const floatLen = vertCount * 3;
  return {
    positions: scratchPositions.slice(0, floatLen),
    normals: scratchNormals.slice(0, floatLen),
    colors: scratchColors.slice(0, floatLen),
    indices: scratchIndices.slice(0, indexCount),
  };
}

const EMPTY_CARVES: readonly CarveOp[] = [];

function applyCarveScorchInto(
  nearbyCarves: readonly CarveOp[],
  wx: number,
  wy: number,
  wz: number,
  outRgb: Float64Array,
): void {
  let bestAbsDist = Number.POSITIVE_INFINITY;
  let bestSignedDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < nearbyCarves.length; i++) {
    const op = nearbyCarves[i];
    if (!op) {
      continue;
    }
    const d = signedDistanceToCarveSurface(wx, wy, wz, op);
    const ad = Math.abs(d);
    if (ad < bestAbsDist) {
      bestAbsDist = ad;
      bestSignedDist = d;
    }
  }

  let r = outRgb[0] ?? 0.5;
  let g = outRgb[1] ?? 0.5;
  let b = outRgb[2] ?? 0.5;

  if (bestAbsDist < 1.15) {
    const charWeight = (1.0 - smoothstep(0.32, 1.15, bestAbsDist)) * 0.86;
    r += (0.19 - r) * charWeight;
    g += (0.17 - g) * charWeight;
    b += (0.16 - b) * charWeight;
  }
  if (bestSignedDist > 0.85 && bestSignedDist < 1.95) {
    const rimWeight =
      smoothstep(0.85, 1.18, bestSignedDist) *
      (1.0 - smoothstep(1.38, 1.95, bestSignedDist)) *
      0.46;
    r += (0.42 - r) * rimWeight;
    g += (0.34 - g) * rimWeight;
    b += (0.27 - b) * rimWeight;
  }

  outRgb[0] = r;
  outRgb[1] = g;
  outRgb[2] = b;
}

function extractSurfaceVertices(
  world: SdfWorld,
  slab: Float32Array,
  cellToVert: Int32Array,
  startX: number,
  startY: number,
  startZ: number,
  sizeX: number,
  sizeY: number,
  sizeZ: number,
  slabW: number,
  slabWH: number,
  vs: number,
  minIx: number,
  maxIx: number,
  minIy: number,
  maxIy: number,
  minIz: number,
  maxIz: number,
  nearbyCarves: readonly CarveOp[],
): number {
  const corners = REUSABLE_CORNERS;
  const hasNearbyCarves = nearbyCarves.length > 0;
  const theme = world.theme;
  const worldHeight = world.worldHeight;
  let vertCount = 0;

  for (let lz = 0; lz < sizeZ; lz++) {
    const z = startZ + lz;
    const slabZ0 = lz * slabWH;
    const slabZ1 = slabZ0 + slabWH;
    for (let ly = 0; ly < sizeY; ly++) {
      const y = startY + ly;
      const rowOffset = sizeX * (ly + sizeY * lz);
      const rowY0 = ly * slabW;
      const rowY1 = rowY0 + slabW;

      for (let lx = 0; lx < sizeX; lx++) {
        const c0 = slab[slabZ0 + rowY0 + lx] ?? 2.0;
        const c1 = slab[slabZ0 + rowY0 + lx + 1] ?? 2.0;
        const c2 = slab[slabZ0 + rowY1 + lx] ?? 2.0;
        const c3 = slab[slabZ0 + rowY1 + lx + 1] ?? 2.0;
        const c4 = slab[slabZ1 + rowY0 + lx] ?? 2.0;
        const c5 = slab[slabZ1 + rowY0 + lx + 1] ?? 2.0;
        const c6 = slab[slabZ1 + rowY1 + lx] ?? 2.0;
        const c7 = slab[slabZ1 + rowY1 + lx + 1] ?? 2.0;

        const mask =
          (c0 < 0 ? 1 : 0) |
          (c1 < 0 ? 2 : 0) |
          (c2 < 0 ? 4 : 0) |
          (c3 < 0 ? 8 : 0) |
          (c4 < 0 ? 16 : 0) |
          (c5 < 0 ? 32 : 0) |
          (c6 < 0 ? 64 : 0) |
          (c7 < 0 ? 128 : 0);

        if (mask === 0 || mask === 255) {
          continue;
        }

        corners[0] = c0;
        corners[1] = c1;
        corners[2] = c2;
        corners[3] = c3;
        corners[4] = c4;
        corners[5] = c5;
        corners[6] = c6;
        corners[7] = c7;

        let sumX = 0;
        let sumY = 0;
        let sumZ = 0;
        let edgeCount = 0;
        let edgeBits = CELL_EDGE_MASK[mask] ?? 0;

        while (edgeBits !== 0) {
          const lsb = edgeBits & -edgeBits;
          const e = 31 - Math.clz32(lsb);
          edgeBits ^= lsb;

          const idx0 = EDGE_C0[e] ?? 0;
          const idx1 = EDGE_C1[e] ?? 0;
          const v0 = corners[idx0] ?? 2.0;
          const v1 = corners[idx1] ?? 2.0;
          const denom = v0 - v1;
          const rawT = Math.abs(denom) > 1e-6 ? v0 / denom : 0.5;
          const t = rawT <= 0 ? 0 : rawT >= 1 ? 1 : rawT === rawT ? rawT : 0.5;

          const p0x = CORNER_X[idx0] ?? 0;
          const p0y = CORNER_Y[idx0] ?? 0;
          const p0z = CORNER_Z[idx0] ?? 0;
          sumX += p0x + ((CORNER_X[idx1] ?? 0) - p0x) * t;
          sumY += p0y + ((CORNER_Y[idx1] ?? 0) - p0y) * t;
          sumZ += p0z + ((CORNER_Z[idx1] ?? 0) - p0z) * t;
          edgeCount += 1;
        }

        if (edgeCount === 0) {
          continue;
        }

        const x = startX + lx;
        const invCount = 1 / edgeCount;
        const wx = (x + sumX * invCount) * vs;
        const wy = (y + sumY * invCount) * vs;
        const wz = (z + sumZ * invCount) * vs;

        if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) {
          continue;
        }

        world.sampleNormalInto(wx, wy, wz, REUSABLE_NORMAL);
        const normal = REUSABLE_NORMAL;
        pickTerrainColorInto(
          wx,
          wy,
          wz,
          normal.y,
          theme,
          worldHeight,
          REUSABLE_RGB,
        );

        if (hasNearbyCarves) {
          applyCarveScorchInto(nearbyCarves, wx, wy, wz, REUSABLE_RGB);
        }

        const ao = computeSdfCreviceAo(
          world,
          wx,
          wy,
          wz,
          normal.x,
          normal.y,
          normal.z,
          vs,
          minIx,
          maxIx,
          minIy,
          maxIy,
          minIz,
          maxIz,
        );
        const shadowAmt = 1.0 - ao;
        const r = clamp01((REUSABLE_RGB[0] ?? 0.5) * ao * (1.0 - shadowAmt * 0.1));
        const g = clamp01((REUSABLE_RGB[1] ?? 0.5) * ao * (1.0 - shadowAmt * 0.03));
        const b = clamp01(
          (REUSABLE_RGB[2] ?? 0.5) * Math.min(1.0, ao * (1.0 + shadowAmt * 0.14)),
        );

        const vertIdx = vertCount;
        const floatOff = vertCount * 3;
        ensureVertexScratchCapacity(floatOff + 3);
        scratchPositions[floatOff] = wx;
        scratchPositions[floatOff + 1] = wy;
        scratchPositions[floatOff + 2] = wz;
        scratchNormals[floatOff] = normal.x;
        scratchNormals[floatOff + 1] = normal.y;
        scratchNormals[floatOff + 2] = normal.z;
        scratchColors[floatOff] = r;
        scratchColors[floatOff + 1] = g;
        scratchColors[floatOff + 2] = b;
        vertCount += 1;

        cellToVert[lx + rowOffset] = vertIdx;
      }
    }
  }

  return vertCount;
}

function emitSurfaceQuads(
  slab: Float32Array,
  cellToVert: Int32Array,
  sizeX: number,
  sizeY: number,
  sizeZ: number,
  slabW: number,
  slabWH: number,
  ownedCountX: number,
  ownedCountY: number,
  ownedCountZ: number,
): number {
  const cellStrideZ = sizeX * sizeY;
  let indexCount = 0;

  for (let lz = 0; lz < ownedCountZ; lz++) {
    const slabZ0 = lz * slabWH;
    const slabZ1 = slabZ0 + slabWH;
    const cellZ0 = lz * cellStrideZ;
    for (let ly = 0; ly < ownedCountY; ly++) {
      const rowY0 = ly * slabW;
      const rowY1 = rowY0 + slabW;
      const cellY0 = cellZ0 + ly * sizeX;
      for (let lx = 0; lx < ownedCountX; lx++) {
        const a = cellToVert[cellY0 + lx] ?? -1;
        if (a < 0) {
          continue;
        }

        // +X edge: (lx, ly+1, lz+1) -> (lx+1, ly+1, lz+1)
        if (ly + 1 < sizeY && lz + 1 < sizeZ) {
          const v0 = slab[slabZ1 + rowY1 + lx] ?? 2.0;
          const v1 = slab[slabZ1 + rowY1 + lx + 1] ?? 2.0;
          if ((v0 < 0) !== (v1 < 0)) {
            const b = cellToVert[cellY0 + sizeX + lx] ?? -1;
            const c = cellToVert[cellY0 + cellStrideZ + sizeX + lx] ?? -1;
            const d = cellToVert[cellY0 + cellStrideZ + lx] ?? -1;
            if (b >= 0 && c >= 0 && d >= 0) {
              indexCount = emitQuad(indexCount, scratchPositions, a, b, c, d, v0 >= 0);
            }
          }
        }

        // +Y edge: (lx+1, ly, lz+1) -> (lx+1, ly+1, lz+1)
        if (lx + 1 < sizeX && lz + 1 < sizeZ) {
          const v0 = slab[slabZ1 + rowY0 + lx + 1] ?? 2.0;
          const v1 = slab[slabZ1 + rowY1 + lx + 1] ?? 2.0;
          if ((v0 < 0) !== (v1 < 0)) {
            const b = cellToVert[cellY0 + cellStrideZ + lx] ?? -1;
            const c = cellToVert[cellY0 + cellStrideZ + lx + 1] ?? -1;
            const d = cellToVert[cellY0 + lx + 1] ?? -1;
            if (b >= 0 && c >= 0 && d >= 0) {
              indexCount = emitQuad(indexCount, scratchPositions, a, b, c, d, v0 >= 0);
            }
          }
        }

        // +Z edge: (lx+1, ly+1, lz) -> (lx+1, ly+1, lz+1)
        if (lx + 1 < sizeX && ly + 1 < sizeY) {
          const v0 = slab[slabZ0 + rowY1 + lx + 1] ?? 2.0;
          const v1 = slab[slabZ1 + rowY1 + lx + 1] ?? 2.0;
          if ((v0 < 0) !== (v1 < 0)) {
            const b = cellToVert[cellY0 + lx + 1] ?? -1;
            const c = cellToVert[cellY0 + sizeX + lx + 1] ?? -1;
            const d = cellToVert[cellY0 + sizeX + lx] ?? -1;
            if (b >= 0 && c >= 0 && d >= 0) {
              indexCount = emitQuad(indexCount, scratchPositions, a, b, c, d, v0 >= 0);
            }
          }
        }
      }
    }
  }

  return indexCount;
}
