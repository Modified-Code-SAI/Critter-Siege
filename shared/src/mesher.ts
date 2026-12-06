import { clamp01, smoothstep } from "./math.js";
import type { SdfWorld } from "./sdf.js";
import type { CarveOp } from "./types.js";

const REUSABLE_CHUNK_SLAB = new Float32Array(24 * 24 * 24);
const REUSABLE_CELL_TO_VERT = new Int32Array(20 * 20 * 20);

/** Indexed smooth triangle mesh buffers produced for a single terrain chunk. */
export interface ChunkMeshData {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
}

const CORNER_OFFSETS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [1, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [0, 1, 1],
  [1, 1, 1],
];

const CUBE_EDGES: ReadonlyArray<readonly [number, number]> = [
  // X-aligned edges
  [0, 1],
  [2, 3],
  [4, 5],
  [6, 7],
  // Y-aligned edges
  [0, 2],
  [1, 3],
  [4, 6],
  [5, 7],
  // Z-aligned edges
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];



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
  // Taps outside the interior voxel bounds enter the forced air border -> zero occlusion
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
    const ax = op.center.x;
    const ay = op.center.y;
    const az = op.center.z;
    const abx = op.end.x - ax;
    const aby = op.end.y - ay;
    const abz = op.end.z - az;
    const abLenSq = abx * abx + aby * aby + abz * abz;
    if (abLenSq > 1e-8) {
      const t = clamp01(
        ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / abLenSq,
      );
      const cx = ax + abx * t;
      const cy = ay + aby * t;
      const cz = az + abz * t;
      return Math.hypot(px - cx, py - cy, pz - cz) - op.radius;
    }
  }
  return (
    Math.hypot(px - op.center.x, py - op.center.y, pz - op.center.z) - op.radius
  );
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

function pickTerrainColor(
  worldX: number,
  worldY: number,
  worldZ: number,
  normalY: number,
  theme: SdfWorld["theme"],
  worldHeight: number,
): readonly [number, number, number] {
  // Deterministic world-space organic color variation for sculpted natural biomes
  const patch =
    Math.sin(worldX * 0.17 + Math.cos(worldZ * 0.15) * 1.4) *
    Math.cos(worldZ * 0.19 - worldX * 0.07);
  const micro = Math.sin(worldX * 0.43 - worldZ * 0.39 + worldY * 0.31);

  // Deep cool slate rock strictly on true overhangs, arch undersides, and cave roofs
  if (normalY < -0.10) {
    const shade = patch * 0.035 + micro * 0.02;
    return [
      clamp01(0.35 + shade),
      clamp01(0.39 + shade),
      clamp01(0.45 + shade * 1.15),
    ];
  }

  // Sunlit alpine snow-dusted summit caps on Mountain Spine high peaks
  if (theme === "mountain_spine" && worldY > worldHeight * 0.56 && normalY > 0.52) {
    const glint = patch * 0.025 + micro * 0.015;
    return [
      clamp01(0.89 + glint),
      clamp01(0.93 + glint),
      clamp01(0.97 + glint),
    ];
  }

  // Warm golden sandy cove shoreline near the waterline
  if (worldY <= 3.0 && normalY > 0.45) {
    const ripple = patch * 0.035 + micro * 0.02;
    return [
      clamp01(0.89 + ripple),
      clamp01(0.79 + ripple * 0.9),
      clamp01(0.54 + ripple * 0.65),
    ];
  }

  // Sunlit lush emerald meadow grass on flat tops with subtle warm/cool patches
  if (normalY > 0.66 && worldY > 3.0) {
    const altGlow = Math.min(0.06, Math.max(0, (worldY - 6.0) * 0.005));
    const warmCool = patch * 0.055 + micro * 0.022;
    if (theme === "mountain_spine") {
      // Crisp pine-alpine emerald meadow on Mountain Spine terraces
      return [
        clamp01(0.24 + warmCool * 0.9 + altGlow * 0.5),
        clamp01(0.66 + warmCool * 0.45 + altGlow),
        clamp01(0.30 - warmCool * 0.4 + altGlow * 0.4),
      ];
    }
    return [
      clamp01(0.28 + warmCool * 1.1 + altGlow * 0.6),
      clamp01(0.72 + warmCool * 0.45 + altGlow),
      clamp01(0.22 - warmCool * 0.55 + altGlow * 0.3),
    ];
  }

  // Crisp mossy transition rim between meadow tops and steep cliffs
  if (normalY > 0.48 && normalY <= 0.66) {
    const mossMix = patch * 0.04 + micro * 0.02;
    return [
      clamp01(0.42 + mossMix),
      clamp01(0.62 + mossMix * 0.5),
      clamp01(0.26 - mossMix * 0.3),
    ];
  }

  // Stratified cliff bands (cool granite/slate on Mountain Spine, warm sandstone elsewhere)
  const strata =
    Math.sin(worldY * 1.4 + patch * 0.35) * 0.065 +
    Math.sin(worldY * 3.1 + micro * 0.25) * 0.025;
  const cliffTone = patch * 0.035;
  if (theme === "mountain_spine") {
    return [
      clamp01(0.52 + strata * 0.8 + cliffTone),
      clamp01(0.56 + strata * 0.78 + cliffTone),
      clamp01(0.62 + strata * 0.72 + cliffTone),
    ];
  }
  return [
    clamp01(0.77 + strata + cliffTone),
    clamp01(0.48 + strata * 0.78 + cliffTone * 0.6),
    clamp01(0.29 + strata * 0.52 + cliffTone * 0.35),
  ];
}

function emitQuad(
  indices: number[],
  positions: number[],
  a: number,
  b: number,
  c: number,
  d: number,
  flipWinding: boolean,
): void {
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
      indices.push(a, b, c, a, c, d);
    } else {
      indices.push(a, c, b, a, d, c);
    }
  } else if (!flipWinding) {
    indices.push(a, b, d, b, c, d);
  } else {
    indices.push(a, d, b, b, d, c);
  }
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
  const firstSolid = world.getValue(startX, startY, startZ) < 0;
  let hasSignChange = false;
  for (let sz = 0; sz < slabD; sz++) {
    const gz = startZ + sz;
    const zBase = sz * slabWH;
    for (let sy = 0; sy < slabH; sy++) {
      const gy = startY + sy;
      let slabIdx = zBase + sy * slabW;
      for (let sx = 0; sx < slabW; sx++) {
        const val = world.getValue(startX + sx, gy, gz);
        slab[slabIdx++] = val;
        if ((val < 0) !== firstSolid) {
          hasSignChange = true;
        }
      }
    }
  }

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

  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const corners = new Float64Array(8);
  const minIx = vs * 2.0;
  const maxIx = (nx - 3.0) * vs;
  const minIy = vs * 2.0;
  const maxIy = (ny - 3.0) * vs;
  const minIz = vs * 2.0;
  const maxIz = (nz - 3.0) * vs;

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
      : [];
  const hasNearbyCarves = nearbyCarves.length > 0;

  // Pass 1: Place one smooth dual vertex inside every sign-changing cell reading directly from slab[]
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

        for (let e = 0; e < 12; e++) {
          const edge = CUBE_EDGES[e];
          if (!edge) {
            continue;
          }
          const idx0 = edge[0];
          const idx1 = edge[1];
          const v0 = corners[idx0] ?? 2.0;
          const v1 = corners[idx1] ?? 2.0;
          if ((v0 < 0) === (v1 < 0)) {
            continue;
          }
          const denom = v0 - v1;
          const rawT = Math.abs(denom) > 1e-6 ? v0 / denom : 0.5;
          const t = rawT <= 0 ? 0 : rawT >= 1 ? 1 : rawT === rawT ? rawT : 0.5;
          const p0 = CORNER_OFFSETS[idx0];
          const p1 = CORNER_OFFSETS[idx1];
          if (!p0 || !p1) {
            continue;
          }
          sumX += p0[0] + (p1[0] - p0[0]) * t;
          sumY += p0[1] + (p1[1] - p0[1]) * t;
          sumZ += p0[2] + (p1[2] - p0[2]) * t;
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

        const normal = world.sampleNormal(wx, wy, wz);
        const rgb = pickTerrainColor(
          wx,
          wy,
          wz,
          normal.y,
          world.theme,
          world.worldHeight,
        );
        let r = rgb[0];
        let g = rgb[1];
        let b = rgb[2];

        if (hasNearbyCarves) {
          let bestAbsDist = Number.POSITIVE_INFINITY;
          let bestSignedDist = Number.POSITIVE_INFINITY;
          for (const op of nearbyCarves) {
            const d = signedDistanceToCarveSurface(wx, wy, wz, op);
            const ad = Math.abs(d);
            if (ad < bestAbsDist) {
              bestAbsDist = ad;
              bestSignedDist = d;
            }
          }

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
        r = clamp01(r * ao * (1.0 - shadowAmt * 0.1));
        g = clamp01(g * ao * (1.0 - shadowAmt * 0.03));
        b = clamp01(b * Math.min(1.0, ao * (1.0 + shadowAmt * 0.14)));

        const vertIdx = positions.length / 3;
        positions.push(wx, wy, wz);
        normals.push(normal.x, normal.y, normal.z);
        colors.push(r, g, b);

        cellToVert[lx + rowOffset] = vertIdx;
      }
    }
  }

  // Pass 2: Emit outward-facing quads across sign-changing interior +X, +Y, +Z edges using slab[]
  const ownedCountX = ownedEndX - startX;
  const ownedCountY = ownedEndY - startY;
  const ownedCountZ = ownedEndZ - startZ;
  const cellStrideZ = sizeX * sizeY;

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
              emitQuad(indices, positions, a, b, c, d, v0 >= 0);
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
              emitQuad(indices, positions, a, b, c, d, v0 >= 0);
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
              emitQuad(indices, positions, a, b, c, d, v0 >= 0);
            }
          }
        }
      }
    }
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    indices: new Uint32Array(indices),
  };
}
