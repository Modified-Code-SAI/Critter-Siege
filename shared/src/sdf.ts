import { compactCarveLog } from "./carveCompactor.js";
import { getBiomeMapSpec, getGuildForTheme } from "./catalog.js";
import { distToSegment3DScalars, isFiniteVec3 } from "./math.js";
import type {
  CarveOp,
  DestructibleBridgeState,
  HazardType,
  MapScale,
  SdfDimensions,
  StaircaseRun,
  ThemeId,
  UpdraftZone,
  Vec3,
  WatchtowerAnchor,
  WaterfallAnchor,
} from "./types.js";
import { createSeededRng } from "./rng.js";

/** Sculpted SDF voxel grid & chunk geometry presets for 2p Duel (60m) vs 4p Grand (144m). */
export const SDF_PRESETS = {
  duel: {
    nx: 80,
    ny: 36,
    nz: 80,
    voxelSize: 0.75,
    chunkSize: 16,
  },
  grand: {
    nx: 128,
    ny: 44,
    nz: 128,
    voxelSize: 1.125,
    chunkSize: 16,
  },
} as const satisfies Record<MapScale, SdfDimensions>;

/** Backward-compatible 60m Duel voxel grid & chunk geometry constants. */
export const SDF_DIMS = SDF_PRESETS.duel;

/** Chunk index triple identifying a single terrain chunk in the SDF grid. */
export interface ChunkCoord {
  cx: number;
  cy: number;
  cz: number;
}

/** Deterministic world placement specification for an interactive environmental hazard. */
export interface HazardPlacement {
  type: HazardType;
  position: Vec3;
  radius: number;
}

const OUTSIDE_AIR_VALUE = 2.0;
const BORDER_AIR_MIN = 1.5;

/** Format a deterministic map key for a chunk coordinate. */
export function chunkKey(cx: number, cy: number, cz: number): string {
  return `${cx},${cy},${cz}`;
}

/** Polynomial smooth minimum for organic sculpted SDF unions. */
function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/** Polynomial smooth maximum for organic sculpted SDF intersections/subtractions. */
function smax(a: number, b: number, k: number): number {
  return -smin(-a, -b, k);
}

function sdSphere(
  px: number,
  py: number,
  pz: number,
  cx: number,
  cy: number,
  cz: number,
  r: number,
): number {
  const dx = px - cx;
  const dy = py - cy;
  const dz = pz - cz;
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - r;
}

function sdEllipsoid(
  px: number,
  py: number,
  pz: number,
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  rz: number,
): number {
  const qx = (px - cx) / rx;
  const qy = (py - cy) / ry;
  const qz = (pz - cz) / rz;
  const k0 = Math.sqrt(qx * qx + qy * qy + qz * qz);
  if (k0 < 1e-6) {
    return -Math.min(rx, ry, rz);
  }
  const ex = qx / rx;
  const ey = qy / ry;
  const ez = qz / rz;
  const k1 = Math.sqrt(ex * ex + ey * ey + ez * ez);
  return (k0 * (k0 - 1.0)) / Math.max(k1, 1e-6);
}

function sdTaperedPlateau(
  px: number,
  py: number,
  pz: number,
  cx: number,
  cz: number,
  bottomY: number,
  topY: number,
  bottomRadius: number,
  topRadius: number,
  bevel: number,
): number {
  const h = Math.max(0.2, topY - bottomY);
  const t = Math.max(0, Math.min(1, (py - bottomY) / h));
  const midRadius = Math.max(topRadius * 1.12, bottomRadius);
  let rAtY: number;
  if (t < 0.26) {
    const u = t / 0.26;
    const smoothU = u * u * (3 - 2 * u);
    const baseFlareR = Math.max(bottomRadius * 1.08, midRadius * 0.78);
    rAtY = baseFlareR + (midRadius - baseFlareR) * smoothU;
  } else {
    const u = (t - 0.26) / 0.74;
    const smoothU = u * u * (3 - 2 * u);
    rAtY = midRadius + (topRadius * 0.92 - midRadius) * smoothU;
  }
  const dx = px - cx;
  const dz = pz - cz;
  const radial = Math.sqrt(dx * dx + dz * dz) - Math.max(0.1, rAtY - bevel);
  const halfH = Math.max(0.1, h * 0.5 - bevel);
  const midY = (bottomY + topY) * 0.5;
  const vertical = Math.abs(py - midY) - halfH;
  const outX = Math.max(radial, 0);
  const outY = Math.max(vertical, 0);
  return (
    Math.sqrt(outX * outX + outY * outY) +
    Math.min(Math.max(radial, vertical), 0) -
    bevel
  );
}

/**
 * Smooth sculpted destructible bastion wall / ridge fin between two XZ anchors,
 * featuring tapered sandstone flanks and a thinner central breach seam.
 */
function sdBastionWall(
  px: number,
  py: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  bottomY: number,
  topY: number,
  baseHalfThick: number,
  topHalfThick: number,
  bevel: number,
  seamPinchDepth = 0.22,
  organicWarp = 0,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  const t =
    lenSq > 1e-8
      ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq))
      : 0;
  let cx = ax + dx * t;
  let cz = az + dz * t;

  const h = Math.max(0.4, topY - bottomY);
  const v = Math.max(0, Math.min(1, (py - bottomY) / h));
  const smoothV = v * v * (3 - 2 * v);

  let flankExtra = 0;
  let ridgeWave = 0;
  let crestDrop = 0;
  let tipTaper = 1.0;
  if (organicWarp > 0) {
    const innerFade = Math.min(1, Math.max(0, (t - 0.28) / 0.24));
    const invLen = lenSq > 1e-8 ? 1 / Math.sqrt(lenSq) : 0;
    const perpX = -dz * invLen;
    const perpZ = dx * invLen;
    const flankWave =
      organicWarp *
      innerFade *
      (Math.sin(t * Math.PI * 2.4 + (ax + az) * 0.13) * 0.65 +
        Math.cos(t * Math.PI * 4.8 - (ax - az) * 0.09) * 0.3);
    cx += perpX * flankWave;
    cz += perpZ * flankWave;
    ridgeWave = organicWarp * innerFade * Math.sin(t * Math.PI * 3.0 + ax * 0.11) * 0.35;
    if (t > 0.7) {
      const tipT = (t - 0.7) / 0.3;
      crestDrop = tipT * tipT * (topY - bottomY) * 0.44;
      tipTaper = 1.0 - tipT * tipT * 0.36;
    }
    const strataStep =
      innerFade *
      Math.sin(v * Math.PI * 5.0 + Math.sin(t * 7.0) * 0.85) *
      0.26 *
      organicWarp;
    const flareFrac = py < 2.6 ? (2.6 - py) / 2.6 : 0;
    const coastFlare = innerFade * flareFrac * flareFrac * organicWarp * 1.45;
    flankExtra = strataStep + coastFlare;
  }

  const rdx = px - cx;
  const rdz = pz - cz;
  const distXZ = Math.sqrt(rdx * rdx + rdz * rdz);

  const seamFactor = 1.0 - seamPinchDepth * Math.sin(t * Math.PI);
  const halfThick =
    ((baseHalfThick + (topHalfThick - baseHalfThick) * smoothV) * seamFactor +
      flankExtra) *
    tipTaper;

  // Gentle organic ridge crest profile peaking slightly near the inner buttress & tips
  const crestWave = Math.sin(t * Math.PI * 2.0) * 0.35 + ridgeWave;
  const effTopY = topY + crestWave - crestDrop;
  const effH = Math.max(0.4, effTopY - bottomY);
  const midY = (bottomY + effTopY) * 0.5;

  const horiz = distXZ - Math.max(0.25, halfThick - bevel);
  const halfH = Math.max(0.25, effH * 0.5 - bevel);
  const vert = Math.abs(py - midY) - halfH;
  const outX = Math.max(horiz, 0);
  const outY = Math.max(vert, 0);
  return (
    Math.sqrt(outX * outX + outY * outY) +
    Math.min(Math.max(horiz, vert), 0) -
    bevel
  );
}

function sdStoneArch(
  px: number,
  py: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  baseY: number,
  apexY: number,
  width: number,
  thickness: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const span = Math.sqrt(dx * dx + dz * dz);
  if (span < 1e-5) {
    return sdSphere(px, py, pz, ax, apexY, az, thickness);
  }
  const ux = dx / span;
  const uz = dz / span;
  const proj = (px - ax) * ux + (pz - az) * uz;
  const t = Math.max(0, Math.min(1, proj / span));
  const clampedProj = t * span;
  const cx = ax + ux * clampedProj;
  const cz = az + uz * clampedProj;
  const archY = baseY + 4 * t * (1 - t) * (apexY - baseY);

  const rdx = px - cx;
  const rdz = pz - cz;
  const distXZ = Math.sqrt(rdx * rdx + rdz * rdz);
  const distY = Math.abs(py - archY);
  const nx = distXZ / Math.max(0.2, width);
  const ny = distY / Math.max(0.2, thickness);
  const normDist = Math.sqrt(nx * nx + ny * ny);
  return (normDist - 1.0) * Math.min(width, thickness);
}

/**
 * Compute a gentle horizontal sedimentary strata terrace perturbation
 * that keeps the SDF smooth and outward-facing (>99.5% normals) while adding
 * chiseled cliff shelf variation.
 */
function strataCliffRipple(
  x: number,
  y: number,
  z: number,
  invHScale: number,
  amplitude: number,
  bandFreq = 0.28,
): number {
  const sy = y * invHScale;
  const shelf = Math.sin(sy * bandFreq * Math.PI * 2.0);
  const angular = Math.cos(x * 0.22 + z * 0.16) * Math.sin(z * 0.21 - x * 0.14);
  return (shelf * 0.65 + angular * 0.35) * amplitude;
}

/**
 * Vaulted flat-floor arched cave tunnel SDF between 3D endpoints A and B.
 * Negative inside the carved cave passage, positive outside (use `smax(d, -sdArchedTunnel(...), k)`).
 */
function sdArchedTunnel(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  radius: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const lenSq = abx * abx + aby * aby + abz * abz;
  const t =
    lenSq > 1e-8
      ? Math.max(
          0,
          Math.min(
            1,
            ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / lenSq,
          ),
        )
      : 0;
  const cx = ax + abx * t;
  const cy = ay + aby * t;
  const cz = az + abz * t;
  const horiz = Math.hypot(px - cx, pz - cz);
  const dy = py - cy;
  const floorCut = -(dy + radius * 0.55);
  const archDist = Math.hypot(horiz, Math.max(0, dy) * 0.92) - radius;
  return Math.max(archDist, floorCut);
}

/** Deterministic 3D smooth value noise sampler seeded via Mulberry32. */
function createValueNoise3D(seed: number): (x: number, y: number, z: number) => number {
  const rng = createSeededRng(seed ^ 0x9e3779b9);
  const perm = new Uint8Array(256);
  const vals = new Float32Array(256);

  for (let i = 0; i < 256; i++) {
    perm[i] = i;
    vals[i] = rng() * 2 - 1;
  }
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = perm[i] ?? 0;
    perm[i] = perm[j] ?? 0;
    perm[j] = tmp;
  }

  return (x: number, y: number, z: number): number => {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const z0 = Math.floor(z);
    const fx = x - x0;
    const fy = y - y0;
    const fz = z - z0;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const uz = fz * fz * (3 - 2 * fz);

    const xi0 = x0 & 255;
    const xi1 = (x0 + 1) & 255;
    const yi0 = y0 & 255;
    const yi1 = (y0 + 1) & 255;
    const zi0 = z0 & 255;
    const zi1 = (z0 + 1) & 255;

    const hx0 = perm[xi0] ?? 0;
    const hx1 = perm[xi1] ?? 0;
    const hy00 = perm[(hx0 + yi0) & 255] ?? 0;
    const hy10 = perm[(hx1 + yi0) & 255] ?? 0;
    const hy01 = perm[(hx0 + yi1) & 255] ?? 0;
    const hy11 = perm[(hx1 + yi1) & 255] ?? 0;

    const c000 = vals[perm[(hy00 + zi0) & 255] ?? 0] ?? 0;
    const c100 = vals[perm[(hy10 + zi0) & 255] ?? 0] ?? 0;
    const c010 = vals[perm[(hy01 + zi0) & 255] ?? 0] ?? 0;
    const c110 = vals[perm[(hy11 + zi0) & 255] ?? 0] ?? 0;
    const c001 = vals[perm[(hy00 + zi1) & 255] ?? 0] ?? 0;
    const c101 = vals[perm[(hy10 + zi1) & 255] ?? 0] ?? 0;
    const c011 = vals[perm[(hy01 + zi1) & 255] ?? 0] ?? 0;
    const c111 = vals[perm[(hy11 + zi1) & 255] ?? 0] ?? 0;

    const x00 = c000 + (c100 - c000) * ux;
    const x10 = c010 + (c110 - c010) * ux;
    const x01 = c001 + (c101 - c001) * ux;
    const x11 = c011 + (c111 - c011) * ux;

    const y0v = x00 + (x10 - x00) * uy;
    const y1v = x01 + (x11 - x01) * uy;

    return y0v + (y1v - y0v) * uz;
  };
}

interface ThemeJitter {
  westHeight: number;
  eastHeight: number;
  archBoost: number;
  northShift: number;
  southShift: number;
}

interface ThemeLayoutContext {
  cx: number;
  cz: number;
  halfSpan: number;
  invHalfSpan: number;
  worldHeight: number;
  wScale: number;
  hScale: number;
  invHScale: number;
  isGrand: boolean;
  bottomY: number;
  spawnTopY: number;
  wallTopY: number;
  centralPeakY: number;
  tunnelY: number;
  noiseAmp: number;
  bevel: number;
  wallBaseThick: number;
  wallTopThick: number;
  wallBevel: number;
  passY: number;
  passRadius: number;
  unionK: number;
  wallBottomY: number;
  plugBaseHalfThick: number;
  plugTopHalfThick: number;
  plugBevel: number;
  plugSpan: number;
  plugTopY: number;
  plugBound: number;
  wx: (nu: number) => number;
  wz: (nv: number) => number;
}

function evalGatePlugs(
  x: number,
  y: number,
  z: number,
  ctx: ThemeLayoutContext,
  passOffset: number,
): number {
  const {
    cx,
    cz,
    halfSpan,
    wallBottomY,
    plugBaseHalfThick,
    plugTopHalfThick,
    plugBevel,
    plugSpan,
    plugTopY,
    plugBound,
  } = ctx;
  const dxCenter = Math.abs(x - cx);
  const dzCenter = Math.abs(z - cz);
  if (y > plugTopY + 2.5 || (dxCenter > plugBound && dzCenter > plugBound)) {
    return 10.0;
  }
  let best = 10.0;
  const offsetWorld = passOffset * halfSpan;
  if (dxCenter <= plugBound) {
    const nZ = cz - offsetWorld;
    const sZ = cz + offsetWorld;
    const nPlug = sdBastionWall(
      x,
      y,
      z,
      cx,
      nZ - plugSpan,
      cx,
      nZ + plugSpan,
      wallBottomY,
      plugTopY,
      plugBaseHalfThick,
      plugTopHalfThick,
      plugBevel,
      0.06,
    );
    const sPlug = sdBastionWall(
      x,
      y,
      z,
      cx,
      sZ - plugSpan,
      cx,
      sZ + plugSpan,
      wallBottomY,
      plugTopY,
      plugBaseHalfThick,
      plugTopHalfThick,
      plugBevel,
      0.06,
    );
    best = Math.min(best, nPlug, sPlug);
  }
  if (dzCenter <= plugBound) {
    const wX = cx - offsetWorld;
    const eX = cx + offsetWorld;
    const wPlug = sdBastionWall(
      x,
      y,
      z,
      wX - plugSpan,
      cz,
      wX + plugSpan,
      cz,
      wallBottomY,
      plugTopY,
      plugBaseHalfThick,
      plugTopHalfThick,
      plugBevel,
      0.06,
    );
    const ePlug = sdBastionWall(
      x,
      y,
      z,
      eX - plugSpan,
      cz,
      eX + plugSpan,
      cz,
      wallBottomY,
      plugTopY,
      plugBaseHalfThick,
      plugTopHalfThick,
      plugBevel,
      0.06,
    );
    best = Math.min(best, wPlug, ePlug);
  }
  return best;
}

function createThemeEvaluator(
  theme: ThemeId,
  ctx: ThemeLayoutContext,
  j: ThemeJitter,
  noise: (nx: number, ny: number, nz: number) => number,
): (x: number, y: number, z: number) => number {
  const {
    cx,
    cz,
    halfSpan,
    invHalfSpan,
    worldHeight,
    hScale,
    invHScale,
    isGrand,
    bottomY,
    spawnTopY,
    wallTopY,
    centralPeakY,
    tunnelY,
    noiseAmp,
    bevel,
    wallBaseThick,
    wallTopThick,
    wallBevel,
    passY,
    passRadius,
    unionK,
    wallBottomY,
    wx,
    wz,
  } = ctx;

  if (theme === "emerald_spire") {
    const basinBotR = 0.22 * halfSpan;
    const basinTopR = 0.35 * halfSpan;
    const basinMaxR = Math.max(basinBotR, basinTopR * 1.12) + 0.25;
    const nwX = wx(-0.6 + j.northShift * 0.03);
    const nwZ = wz(-0.6);
    const nwTopY = spawnTopY + j.westHeight * 0.45;
    const neX = wx(0.6 + j.southShift * 0.03);
    const neZ = wz(-0.6);
    const neTopY = spawnTopY + 0.25 + j.eastHeight * 0.45;
    const swX = wx(-0.6 - j.southShift * 0.025);
    const swZ = wz(0.6);
    const swTopY = spawnTopY + 0.15 + j.eastHeight * 0.35;
    const seX = wx(0.6 - j.northShift * 0.025);
    const seZ = wz(0.6);
    const seTopY = spawnTopY + 0.35 + j.westHeight * 0.35;

    const coveTop = Math.max(bottomY + 1.3, worldHeight * 0.13);
    const terraceTop = worldHeight * 0.24;
    const coveBotY = bottomY - 0.15;
    const coveBotR = 0.15 * halfSpan;
    const coveTopR = 0.2 * halfSpan;
    const coveMaxR = Math.max(coveBotR, coveTopR * 1.12) + 0.25;
    const coveBevel = bevel * 0.7;
    const nwCoveX = wx(-0.34);
    const nwCoveZ = wz(-0.34);
    const seCoveX = wx(0.34);
    const seCoveZ = wz(0.34);

    const terBotR = 0.14 * halfSpan;
    const terTopR = 0.2 * halfSpan;
    const terMaxR = Math.max(terBotR, terTopR * 1.12) + 0.25;
    const terBevel = bevel * 0.8;
    const neTerX = wx(0.35);
    const neTerZ = wz(-0.35);
    const swTerX = wx(-0.35);
    const swTerZ = wz(0.35);

    const spireTopY = centralPeakY + j.archBoost * 0.35;
    const spireBotR = 0.175 * halfSpan;
    const spireTopR = 0.2 * halfSpan;
    const spireMaxR = Math.max(spireBotR, spireTopR * 1.12) + 0.25;
    const apronBotR = 0.22 * halfSpan;
    const apronTopR = 0.27 * halfSpan;
    const apronMaxR = Math.max(apronBotR, apronTopR * 1.12) + 0.25;
    const apronBevel = bevel * 0.65;

    const wallOrganicWarp = isGrand ? 1.55 : 1.05;
    const wallMaxT = Math.max(wallBaseThick, wallTopThick) + 0.5 + (isGrand ? 3.5 : 2.4);
    const nWallZ0 = wz(-0.08);
    const nWallZ1 = wz(-1.07);
    const nWallTopY = wallTopY + j.westHeight * 0.25;
    const sWallZ0 = wz(0.08);
    const sWallZ1 = wz(1.07);
    const sWallTopY = wallTopY + j.eastHeight * 0.25;
    const wWallX0 = wx(-0.08);
    const wWallX1 = wx(-1.07);
    const wWallTopY = wallTopY + j.eastHeight * 0.2;
    const eWallX0 = wx(0.08);
    const eWallX1 = wx(1.07);
    const eWallTopY = wallTopY + j.westHeight * 0.2;

    const archWidth = isGrand ? 3.8 : 2.05;
    const archThick = isGrand ? 2.2 : 1.3;
    const archLip = Math.max(archWidth, archThick) / Math.min(archWidth, archThick);
    const archMinX = wx(-0.54) - archWidth;
    const archMaxX = wx(0.54) + archWidth;
    const archMinZ = wz(-0.54) - archWidth;
    const archMaxZ = wz(0.54) + archWidth;
    const archAx = wx(-0.54);
    const archBx = wx(0.54);
    const archAz = wz(-0.54);
    const archBz = wz(0.54);
    const archBaseY = spawnTopY + 1.0;
    const archApexA = centralPeakY - 0.5;
    const archApexB = centralPeakY - 0.7;

    const kCove = unionK * 0.75;
    const kTer = unionK * 0.8;
    const kSpire = unionK * 0.9;
    const kApron = unionK * 0.65;
    const kWall = unionK * 0.7;
    const kArch = unionK * 0.55;
    const spireTunnelR = isGrand ? 3.8 : 2.3;
    const spireTunX0 = wx(-0.34);
    const spireTunX1 = wx(0.34);
    const spireTunZ0 = wz(-0.34);
    const spireTunZ1 = wz(0.34);
    const spireTunK = isGrand ? 1.1 : 0.65;
    const coveCaveR = isGrand ? 2.6 : 1.55;
    const coveCaveLowY = coveTop + (isGrand ? 1.2 : 0.75);
    const coveCaveMidY = tunnelY + (isGrand ? 1.4 : 0.85);
    const nwCaveX0 = wx(-0.36);
    const nwCaveZ0 = wz(-0.36);
    const nwCaveX1 = wx(-0.14);
    const nwCaveZ1 = wz(-0.14);
    const seCaveX0 = wx(0.36);
    const seCaveZ0 = wz(0.36);
    const seCaveX1 = wx(0.14);
    const seCaveZ1 = wz(0.14);
    const passX0 = wx(-0.2);
    const passX1 = wx(0.2);
    const passZ0 = wz(-0.2);
    const passZ1 = wz(0.2);
    const nPassZ = wz(-0.58);
    const sPassZ = wz(0.58);
    const wPassX = wx(-0.58);
    const ePassX = wx(0.58);
    const plugK = isGrand ? 0.5 : 0.35;

    return (x: number, y: number, z: number): number => {
      const u = (x - cx) * invHalfSpan;
      const v = (z - cz) * invHalfSpan;
      const yNorm = y * invHScale;
      const organicNoise =
        (noise(u * 3.4, yNorm * 0.15, v * 3.4) * 0.72 +
          noise(u * 7.6 + 17.3, yNorm * 0.29 + 5.1, v * 7.6 - 11.7) * 0.28) *
        noiseAmp;

      let d = smin(
        sdTaperedPlateau(x, y, z, nwX, nwZ, bottomY, nwTopY, basinBotR, basinTopR, bevel),
        sdTaperedPlateau(x, y, z, neX, neZ, bottomY, neTopY, basinBotR, basinTopR, bevel),
        unionK,
      );
      {
        const m = d + unionK > 0 ? d + unionK : 0;
        if (
          Math.abs(x - swX) <= basinMaxR + m &&
          Math.abs(z - swZ) <= basinMaxR + m &&
          y >= bottomY - 0.25 - m &&
          y <= swTopY + 0.25 + m
        ) {
          d = smin(d, sdTaperedPlateau(x, y, z, swX, swZ, bottomY, swTopY, basinBotR, basinTopR, bevel), unionK);
        }
      }
      {
        const m = d + unionK > 0 ? d + unionK : 0;
        if (
          Math.abs(x - seX) <= basinMaxR + m &&
          Math.abs(z - seZ) <= basinMaxR + m &&
          y >= bottomY - 0.25 - m &&
          y <= seTopY + 0.25 + m
        ) {
          d = smin(d, sdTaperedPlateau(x, y, z, seX, seZ, bottomY, seTopY, basinBotR, basinTopR, bevel), unionK);
        }
      }
      {
        const m = d + kCove > 0 ? d + kCove : 0;
        if (y >= coveBotY - 0.25 - m && y <= coveTop + 0.25 + m) {
          if (Math.abs(x - nwCoveX) <= coveMaxR + m && Math.abs(z - nwCoveZ) <= coveMaxR + m) {
            d = smin(d, sdTaperedPlateau(x, y, z, nwCoveX, nwCoveZ, coveBotY, coveTop, coveBotR, coveTopR, coveBevel), kCove);
          }
          const m2 = d + kCove > 0 ? d + kCove : 0;
          if (Math.abs(x - seCoveX) <= coveMaxR + m2 && Math.abs(z - seCoveZ) <= coveMaxR + m2) {
            d = smin(d, sdTaperedPlateau(x, y, z, seCoveX, seCoveZ, coveBotY, coveTop, coveBotR, coveTopR, coveBevel), kCove);
          }
        }
      }
      {
        const m = d + kTer > 0 ? d + kTer : 0;
        if (y >= bottomY - 0.25 - m && y <= terraceTop + 0.25 + m) {
          if (Math.abs(x - neTerX) <= terMaxR + m && Math.abs(z - neTerZ) <= terMaxR + m) {
            d = smin(d, sdTaperedPlateau(x, y, z, neTerX, neTerZ, bottomY, terraceTop, terBotR, terTopR, terBevel), kTer);
          }
          const m2 = d + kTer > 0 ? d + kTer : 0;
          if (Math.abs(x - swTerX) <= terMaxR + m2 && Math.abs(z - swTerZ) <= terMaxR + m2) {
            d = smin(d, sdTaperedPlateau(x, y, z, swTerX, swTerZ, bottomY, terraceTop, terBotR, terTopR, terBevel), kTer);
          }
        }
      }
      {
        const m = d + kSpire > 0 ? d + kSpire : 0;
        if (
          Math.abs(x - cx) <= spireMaxR + m &&
          Math.abs(z - cz) <= spireMaxR + m &&
          y >= bottomY - 0.25 - m &&
          y <= spireTopY + 0.25 + m
        ) {
          d = smin(d, sdTaperedPlateau(x, y, z, cx, cz, bottomY, spireTopY, spireBotR, spireTopR, bevel), kSpire);
        }
      }
      {
        const m = d + kApron > 0 ? d + kApron : 0;
        if (
          Math.abs(x - cx) <= apronMaxR + m &&
          Math.abs(z - cz) <= apronMaxR + m &&
          y >= coveBotY - 0.25 - m &&
          y <= coveTop + 0.25 + m
        ) {
          d = smin(d, sdTaperedPlateau(x, y, z, cx, cz, coveBotY, coveTop, apronBotR, apronTopR, apronBevel), kApron);
        }
      }
      {
        const m = d + kWall > 0 ? d + kWall : 0;
        if (Math.abs(x - cx) <= wallMaxT + m && z >= nWallZ1 - wallMaxT - m && z <= nWallZ0 + wallMaxT + m && y >= wallBottomY - 0.5 - m && y <= nWallTopY + 0.5 + m) {
          d = smin(d, sdBastionWall(x, y, z, cx, nWallZ0, cx, nWallZ1, wallBottomY, nWallTopY, wallBaseThick, wallTopThick, wallBevel, 0.22, wallOrganicWarp), kWall);
        }
      }
      {
        const m = d + kWall > 0 ? d + kWall : 0;
        if (Math.abs(x - cx) <= wallMaxT + m && z >= sWallZ0 - wallMaxT - m && z <= sWallZ1 + wallMaxT + m && y >= wallBottomY - 0.5 - m && y <= sWallTopY + 0.5 + m) {
          d = smin(d, sdBastionWall(x, y, z, cx, sWallZ0, cx, sWallZ1, wallBottomY, sWallTopY, wallBaseThick, wallTopThick, wallBevel, 0.22, wallOrganicWarp), kWall);
        }
      }
      {
        const m = d + kWall > 0 ? d + kWall : 0;
        if (Math.abs(z - cz) <= wallMaxT + m && x >= wWallX1 - wallMaxT - m && x <= wWallX0 + wallMaxT + m && y >= wallBottomY - 0.5 - m && y <= wWallTopY + 0.5 + m) {
          d = smin(d, sdBastionWall(x, y, z, wWallX0, cz, wWallX1, cz, wallBottomY, wWallTopY, wallBaseThick, wallTopThick, wallBevel, 0.22, wallOrganicWarp), kWall);
        }
      }
      {
        const m = d + kWall > 0 ? d + kWall : 0;
        if (Math.abs(z - cz) <= wallMaxT + m && x >= eWallX0 - wallMaxT - m && x <= eWallX1 + wallMaxT + m && y >= wallBottomY - 0.5 - m && y <= eWallTopY + 0.5 + m) {
          d = smin(d, sdBastionWall(x, y, z, eWallX0, cz, eWallX1, cz, wallBottomY, eWallTopY, wallBaseThick, wallTopThick, wallBevel, 0.22, wallOrganicWarp), kWall);
        }
      }
      {
        const m = (d + kArch > 0 ? d + kArch : 0) * archLip;
        if (
          x >= archMinX - m &&
          x <= archMaxX + m &&
          z >= archMinZ - m &&
          z <= archMaxZ + m &&
          y >= archBaseY - archThick - m &&
          y <= archApexA + archThick + m
        ) {
          d = smin(d, sdStoneArch(x, y, z, archAx, archAz, archBx, archBz, archBaseY, archApexA, archWidth, archThick), kArch);
          const m2 = (d + kArch > 0 ? d + kArch : 0) * archLip;
          if (y <= archApexB + archThick + m2) {
            d = smin(d, sdStoneArch(x, y, z, archAx, archBz, archBx, archAz, archBaseY, archApexB, archWidth, archThick), kArch);
          }
        }
      }
      {
        const cm = spireTunK - d > 0 ? spireTunK - d : 0;
        const pad = spireTunnelR + cm;
        if (
          Math.abs(y - tunnelY) <= pad &&
          Math.abs(z - cz) <= pad &&
          x >= spireTunX0 - pad &&
          x <= spireTunX1 + pad
        ) {
          const spireTunnel =
            distToSegment3DScalars(x, y, z, spireTunX0, tunnelY, cz, spireTunX1, tunnelY, cz) -
            spireTunnelR;
          d = smax(d, -spireTunnel, spireTunK);
        }
        const cmNS = spireTunK - d > 0 ? spireTunK - d : 0;
        const padNS = spireTunnelR + cmNS;
        if (
          Math.abs(y - tunnelY) <= padNS &&
          Math.abs(x - cx) <= padNS &&
          z >= spireTunZ0 - padNS &&
          z <= spireTunZ1 + padNS
        ) {
          const spireTunnelNS = sdArchedTunnel(
            x,
            y,
            z,
            cx,
            tunnelY,
            spireTunZ0,
            cx,
            tunnelY,
            spireTunZ1,
            spireTunnelR * 0.92,
          );
          d = smax(d, -spireTunnelNS, spireTunK);
        }
        const cmCove = 0.65 - d > 0 ? 0.65 - d : 0;
        const padCove = coveCaveR + cmCove;
        if (y >= coveCaveLowY - padCove && y <= coveCaveMidY + padCove) {
          if (
            x >= nwCaveX0 - padCove &&
            x <= nwCaveX1 + padCove &&
            z >= nwCaveZ0 - padCove &&
            z <= nwCaveZ1 + padCove
          ) {
            const nwCave = sdArchedTunnel(
              x,
              y,
              z,
              nwCaveX0,
              coveCaveLowY,
              nwCaveZ0,
              nwCaveX1,
              coveCaveMidY,
              nwCaveZ1,
              coveCaveR,
            );
            d = smax(d, -nwCave, 0.65);
          }
          if (
            x >= seCaveX1 - padCove &&
            x <= seCaveX0 + padCove &&
            z >= seCaveZ1 - padCove &&
            z <= seCaveZ0 + padCove
          ) {
            const seCave = sdArchedTunnel(
              x,
              y,
              z,
              seCaveX0,
              coveCaveLowY,
              seCaveZ0,
              seCaveX1,
              coveCaveMidY,
              seCaveZ1,
              coveCaveR,
            );
            d = smax(d, -seCave, 0.65);
          }
        }
      }
      {
        const cm = 0.65 - d > 0 ? 0.65 - d : 0;
        const pad = passRadius + cm;
        if (Math.abs(y - passY) <= pad) {
          if (Math.abs(z - nPassZ) <= pad && x >= passX0 - pad && x <= passX1 + pad) {
            d = smax(d, -(distToSegment3DScalars(x, y, z, passX0, passY, nPassZ, passX1, passY, nPassZ) - passRadius), 0.65);
          }
          const cm2 = 0.65 - d > 0 ? 0.65 - d : 0;
          const pad2 = passRadius + cm2;
          if (Math.abs(z - sPassZ) <= pad2 && x >= passX0 - pad2 && x <= passX1 + pad2) {
            d = smax(d, -(distToSegment3DScalars(x, y, z, passX0, passY, sPassZ, passX1, passY, sPassZ) - passRadius), 0.65);
          }
          const cm3 = 0.65 - d > 0 ? 0.65 - d : 0;
          const pad3 = passRadius + cm3;
          if (Math.abs(x - wPassX) <= pad3 && z >= passZ0 - pad3 && z <= passZ1 + pad3) {
            d = smax(d, -(distToSegment3DScalars(x, y, z, wPassX, passY, passZ0, wPassX, passY, passZ1) - passRadius), 0.65);
          }
          const cm4 = 0.65 - d > 0 ? 0.65 - d : 0;
          const pad4 = passRadius + cm4;
          if (Math.abs(x - ePassX) <= pad4 && z >= passZ0 - pad4 && z <= passZ1 + pad4) {
            d = smax(d, -(distToSegment3DScalars(x, y, z, ePassX, passY, passZ0, ePassX, passY, passZ1) - passRadius), 0.65);
          }
        }
      }
      d = smin(d, evalGatePlugs(x, y, z, ctx, 0.58), plugK);

      const radialNorm = Math.sqrt(u * u + v * v);
      const wallAxisRelief = Math.max(
        0,
        1 - Math.min(Math.abs(u), Math.abs(v)) / 0.18,
      );
      const skirtStart = 0.94 + wallAxisRelief * 0.14;
      const skirtCut =
        wallBottomY - y + Math.max(0, radialNorm - skirtStart) * halfSpan * 0.28;
      d = smax(d, skirtCut, 0.85);
      return d + organicNoise;
    };
  }

  if (theme === "canyon_arch") {
    const mesaBaseTop = worldHeight * 0.475;
    const mainRx = 0.94 * halfSpan;
    const mainRz = 0.95 * halfSpan;
    const headRx = 0.33 * halfSpan;
    const headRz = 0.31 * halfSpan;
    const headBevel = bevel * 0.9;
    const nwHeadX = wx(-0.66);
    const nwHeadZ = wz(-0.62);
    const nwHeadTop = mesaBaseTop - 0.35 * hScale + j.westHeight * 0.3 * hScale;
    const neHeadX = wx(0.66);
    const neHeadZ = wz(-0.62);
    const neHeadTop = mesaBaseTop + 0.35 * hScale + j.eastHeight * 0.3 * hScale;
    const swHeadX = wx(-0.66);
    const swHeadZ = wz(0.62);
    const swHeadTop = mesaBaseTop - 0.25 * hScale + j.eastHeight * 0.25 * hScale;
    const seHeadX = wx(0.66);
    const seHeadZ = wz(0.62);
    const seHeadTop = mesaBaseTop + 0.3 * hScale + j.westHeight * 0.25 * hScale;
    const headK = unionK * 0.85;

    const balconyY = worldHeight * 0.3;
    const invUpperSpan = 1 / (worldHeight * 0.12);
    const floorY = bottomY + 1.15;
    const invLowerSpan = 1 / Math.max(0.5, balconyY - floorY);
    const gorgeK = isGrand ? 1.15 : 0.7;
    const abyssK = isGrand ? 0.9 : 0.55;
    const abyssW = 0.078 * halfSpan;

    const alcoveRX = 0.11 * halfSpan;
    const alcoveRY = 0.085 * worldHeight;
    const alcoveRZ = 0.13 * halfSpan;
    const alcoveY = worldHeight * 0.25;
    const wAlcX = wx(CANYON_WEST_ALCOVE_U);
    const wAlcZ = wz(0.14);
    const eAlcX = wx(CANYON_EAST_ALCOVE_U);
    const eAlcZ = wz(-0.14);
    const alcoveK = isGrand ? 1.0 : 0.65;
    const alcoveLip =
      Math.max(alcoveRX, alcoveRY, alcoveRZ) / Math.min(alcoveRX, alcoveRY, alcoveRZ);
    const canyonCaveR = isGrand ? 3.0 : 1.8;
    const canyonCaveLowY = worldHeight * 0.23;
    const canyonCaveMidY = worldHeight * 0.34;
    const wCaveX1 = wx(CANYON_WEST_ALCOVE_U - 0.24);
    const wCaveZ1 = wz(-0.14);
    const eCaveX1 = wx(CANYON_EAST_ALCOVE_U + 0.24);
    const eCaveZ1 = wz(0.14);

    const butteBotR = 0.24 * halfSpan;
    const butteTopR = 0.21 * halfSpan;
    const butteMaxR = Math.max(butteBotR, butteTopR * 1.12) + 0.25;
    const butteBevel = bevel * 0.85;
    const wButteX = wx(-0.62);
    const wButteZ = wz(0.02);
    const wButteTop = worldHeight * 0.68 + j.westHeight * 0.25 * hScale;
    const eButteX = wx(0.62);
    const eButteZ = wz(-0.02);
    const eButteTop = worldHeight * 0.7 + j.eastHeight * 0.25 * hScale;

    const spurBotR = 0.16 * halfSpan;
    const spurTopR = 0.14 * halfSpan;
    const spurMaxR = Math.max(spurBotR, spurTopR * 1.12) + 0.25;
    const spurBevel = bevel * 0.75;
    const wSpurX = wx(-0.88);
    const wSpurZ = wz(0.0);
    const wSpurTop = worldHeight * 0.61 + j.westHeight * 0.2 * hScale;
    const eSpurX = wx(0.88);
    const eSpurZ = wz(0.0);
    const eSpurTop = worldHeight * 0.62 + j.eastHeight * 0.2 * hScale;

    const shBotY = mesaBaseTop - 1.4 * hScale;
    const shBotR = 0.15 * halfSpan;
    const shTopR = 0.13 * halfSpan;
    const shMaxR = Math.max(shBotR, shTopR * 1.12) + 0.25;
    const wShX = wx(-0.34);
    const wShZ = wz(0.24);
    const wShTop = worldHeight * 0.62 + j.eastHeight * 0.2 * hScale;
    const eShX = wx(0.34);
    const eShZ = wz(-0.24);
    const eShTop = worldHeight * 0.63 + j.westHeight * 0.2 * hScale;

    const cragBaseT = isGrand ? 4.3 : 2.15;
    const cragTopT = isGrand ? 2.5 : 1.3;
    const cragMaxT = Math.max(cragBaseT, cragTopT) + 0.5;
    const cragBottomY = mesaBaseTop - 1.8 * hScale;
    const cragTopY = worldHeight * 0.62;
    const cragBevel = wallBevel * 0.8;
    const nwCragAx = wx(-0.5), nwCragAz = wz(-0.84), nwCragBx = wx(-0.48), nwCragBz = wz(-0.42);
    const nwCragTop = cragTopY + j.westHeight * 0.2 * hScale;
    const neCragAx = wx(0.38), neCragAz = wz(-0.84), neCragBx = wx(0.36), neCragBz = wz(-0.46);
    const neCragTop = cragTopY + 0.3 * hScale + j.eastHeight * 0.2 * hScale;
    const swCragAx = wx(-0.38), swCragAz = wz(0.84), swCragBx = wx(-0.36), swCragBz = wz(0.46);
    const swCragTop = cragTopY + j.eastHeight * 0.2 * hScale;
    const seCragAx = wx(0.5), seCragAz = wz(0.84), seCragBx = wx(0.48), seCragBz = wz(0.42);
    const seCragTop = cragTopY + 0.25 * hScale + j.westHeight * 0.2 * hScale;

    const kButte = unionK * 0.75;
    const kSpur = unionK * 0.65;
    const kCrag = unionK * 0.55;
    const kArch = unionK * 0.5;

    const archW = isGrand ? 4.3 : 2.15;
    const archT = isGrand ? 2.1 : 1.25;
    const archLip = Math.max(archW, archT) / Math.min(archW, archT);
    const nArchAx = wx(-0.52), nArchBx = wx(0.18), nArchZ = wz(-0.38);
    const sArchAx = wx(-0.18), sArchBx = wx(0.52), sArchZ = wz(0.38);
    const archBaseY = mesaBaseTop - 0.35 * hScale;
    const nArchApex = worldHeight * 0.6 + j.archBoost * 0.22 * hScale;
    const sArchApex = worldHeight * 0.61 - j.archBoost * 0.22 * hScale;

    return (x: number, y: number, z: number): number => {
      const u = (x - cx) * invHalfSpan;
      const v = (z - cz) * invHalfSpan;
      const yNorm = y * invHScale;
      const organicNoise =
        (noise(u * 3.4, yNorm * 0.15, v * 3.4) * 0.72 +
          noise(u * 7.6 + 17.3, yNorm * 0.29 + 5.1, v * 7.6 - 11.7) * 0.28) *
        noiseAmp;

      const vAngle = v * Math.PI * 0.95;
      const canyonU = 0.22 * Math.sin(vAngle);
      const canyonSlope = 0.22 * Math.PI * 0.95 * Math.cos(vAngle);
      const canyonDist =
        (Math.abs(u - canyonU) / Math.sqrt(1.0 + canyonSlope * canyonSlope)) *
        halfSpan;

      const rawSide = (u - canyonU) * 5.0;
      const sideBlend = rawSide / (1.0 + Math.abs(rawSide));
      const eastWeight = 0.5 + 0.5 * sideBlend;
      const mesaTopY =
        mesaBaseTop +
        sideBlend * 0.38 * hScale +
        ((1 - eastWeight) * j.westHeight + eastWeight * j.eastHeight) *
          0.32 *
          hScale;

      let d = sdRoundedSlab(x, y, z, cx, cz, bottomY, mesaTopY, mainRx, mainRz, bevel, 0.16);
      d = smin(d, sdRoundedSlab(x, y, z, nwHeadX, nwHeadZ, bottomY, nwHeadTop, headRx, headRz, headBevel, 0.18), headK);
      d = smin(d, sdRoundedSlab(x, y, z, neHeadX, neHeadZ, bottomY, neHeadTop, headRx, headRz, headBevel, 0.18), headK);
      d = smin(d, sdRoundedSlab(x, y, z, swHeadX, swHeadZ, bottomY, swHeadTop, headRx, headRz, headBevel, 0.18), headK);
      d = smin(d, sdRoundedSlab(x, y, z, seHeadX, seHeadZ, bottomY, seHeadTop, headRx, headRz, headBevel, 0.18), headK);

      const upperT = Math.max(0, Math.min(1, (y - balconyY) * invUpperSpan));
      const upperSmooth = upperT * upperT * (3 - 2 * upperT);
      const lowerT = Math.max(0, Math.min(1, (y - floorY) * invLowerSpan));
      const lowerSmooth = lowerT * lowerT * (3 - 2 * lowerT);
      const gorgeHalfW = (0.15 + 0.045 * lowerSmooth + 0.075 * upperSmooth) * halfSpan;
      d = smax(d, Math.min(gorgeHalfW - canyonDist, y - floorY), gorgeK);
      d = smax(d, abyssW - canyonDist, abyssK);

      {
        const cm = (alcoveK - d > 0 ? alcoveK - d : 0) * alcoveLip;
        if (Math.abs(y - alcoveY) <= alcoveRY + cm) {
          if (Math.abs(x - wAlcX) <= alcoveRX + cm && Math.abs(z - wAlcZ) <= alcoveRZ + cm) {
            d = smax(d, -sdEllipsoid(x, y, z, wAlcX, alcoveY, wAlcZ, alcoveRX, alcoveRY, alcoveRZ), alcoveK);
          }
          const cm2 = (alcoveK - d > 0 ? alcoveK - d : 0) * alcoveLip;
          if (Math.abs(x - eAlcX) <= alcoveRX + cm2 && Math.abs(z - eAlcZ) <= alcoveRZ + cm2) {
            d = smax(d, -sdEllipsoid(x, y, z, eAlcX, alcoveY, eAlcZ, alcoveRX, alcoveRY, alcoveRZ), alcoveK);
          }
        }
      }

      {
        const m = d + kButte > 0 ? d + kButte : 0;
        if (Math.abs(x - wButteX) <= butteMaxR + m && Math.abs(z - wButteZ) <= butteMaxR + m && y >= bottomY - 0.25 - m && y <= wButteTop + 0.25 + m) {
          d = smin(d, sdTaperedPlateau(x, y, z, wButteX, wButteZ, bottomY, wButteTop, butteBotR, butteTopR, butteBevel), kButte);
        }
      }
      {
        const m = d + kSpur > 0 ? d + kSpur : 0;
        if (Math.abs(x - wSpurX) <= spurMaxR + m && Math.abs(z - wSpurZ) <= spurMaxR + m && y >= bottomY - 0.25 - m && y <= wSpurTop + 0.25 + m) {
          d = smin(d, sdTaperedPlateau(x, y, z, wSpurX, wSpurZ, bottomY, wSpurTop, spurBotR, spurTopR, spurBevel), kSpur);
        }
      }
      {
        const m = d + kSpur > 0 ? d + kSpur : 0;
        if (Math.abs(x - wShX) <= shMaxR + m && Math.abs(z - wShZ) <= shMaxR + m && y >= shBotY - 0.25 - m && y <= wShTop + 0.25 + m) {
          d = smin(d, sdTaperedPlateau(x, y, z, wShX, wShZ, shBotY, wShTop, shBotR, shTopR, spurBevel), kSpur);
        }
      }
      {
        const m = d + kButte > 0 ? d + kButte : 0;
        if (Math.abs(x - eButteX) <= butteMaxR + m && Math.abs(z - eButteZ) <= butteMaxR + m && y >= bottomY - 0.25 - m && y <= eButteTop + 0.25 + m) {
          d = smin(d, sdTaperedPlateau(x, y, z, eButteX, eButteZ, bottomY, eButteTop, butteBotR, butteTopR, butteBevel), kButte);
        }
      }
      {
        const m = d + kSpur > 0 ? d + kSpur : 0;
        if (Math.abs(x - eSpurX) <= spurMaxR + m && Math.abs(z - eSpurZ) <= spurMaxR + m && y >= bottomY - 0.25 - m && y <= eSpurTop + 0.25 + m) {
          d = smin(d, sdTaperedPlateau(x, y, z, eSpurX, eSpurZ, bottomY, eSpurTop, spurBotR, spurTopR, spurBevel), kSpur);
        }
      }
      {
        const m = d + kSpur > 0 ? d + kSpur : 0;
        if (Math.abs(x - eShX) <= shMaxR + m && Math.abs(z - eShZ) <= shMaxR + m && y >= shBotY - 0.25 - m && y <= eShTop + 0.25 + m) {
          d = smin(d, sdTaperedPlateau(x, y, z, eShX, eShZ, shBotY, eShTop, shBotR, shTopR, spurBevel), kSpur);
        }
      }
      {
        const m = d + kCrag > 0 ? d + kCrag : 0;
        if (y >= cragBottomY - 0.5 - m && y <= Math.max(nwCragTop, neCragTop, swCragTop, seCragTop) + 0.5 + m) {
          if (x >= nwCragAx - cragMaxT - m && x <= nwCragBx + cragMaxT + m && z >= nwCragAz - cragMaxT - m && z <= nwCragBz + cragMaxT + m) {
            d = smin(d, sdBastionWall(x, y, z, nwCragAx, nwCragAz, nwCragBx, nwCragBz, cragBottomY, nwCragTop, cragBaseT, cragTopT, cragBevel, 0.08), kCrag);
          }
          const m2 = d + kCrag > 0 ? d + kCrag : 0;
          if (x >= neCragBx - cragMaxT - m2 && x <= neCragAx + cragMaxT + m2 && z >= neCragAz - cragMaxT - m2 && z <= neCragBz + cragMaxT + m2) {
            d = smin(d, sdBastionWall(x, y, z, neCragAx, neCragAz, neCragBx, neCragBz, cragBottomY, neCragTop, cragBaseT, cragTopT, cragBevel, 0.08), kCrag);
          }
          const m3 = d + kCrag > 0 ? d + kCrag : 0;
          if (x >= swCragAx - cragMaxT - m3 && x <= swCragBx + cragMaxT + m3 && z >= swCragBz - cragMaxT - m3 && z <= swCragAz + cragMaxT + m3) {
            d = smin(d, sdBastionWall(x, y, z, swCragAx, swCragAz, swCragBx, swCragBz, cragBottomY, swCragTop, cragBaseT, cragTopT, cragBevel, 0.08), kCrag);
          }
          const m4 = d + kCrag > 0 ? d + kCrag : 0;
          if (x >= seCragBx - cragMaxT - m4 && x <= seCragAx + cragMaxT + m4 && z >= seCragBz - cragMaxT - m4 && z <= seCragAz + cragMaxT + m4) {
            d = smin(d, sdBastionWall(x, y, z, seCragAx, seCragAz, seCragBx, seCragBz, cragBottomY, seCragTop, cragBaseT, cragTopT, cragBevel, 0.08), kCrag);
          }
        }
      }
      {
        const m = (d + kArch > 0 ? d + kArch : 0) * archLip;
        if (Math.abs(z - nArchZ) <= archW + m && x >= nArchAx - archW - m && x <= nArchBx + archW + m && y >= archBaseY - archT - m && y <= nArchApex + archT + m) {
          d = smin(d, sdStoneArch(x, y, z, nArchAx, nArchZ, nArchBx, nArchZ, archBaseY, nArchApex, archW, archT), kArch);
        }
      }
      {
        const m = (d + kArch > 0 ? d + kArch : 0) * archLip;
        if (Math.abs(z - sArchZ) <= archW + m && x >= sArchAx - archW - m && x <= sArchBx + archW + m && y >= archBaseY - archT - m && y <= sArchApex + archT + m) {
          d = smin(d, sdStoneArch(x, y, z, sArchAx, sArchZ, sArchBx, sArchZ, archBaseY, sArchApex, archW, archT), kArch);
        }
      }
      {
        const cm = alcoveK - d > 0 ? alcoveK - d : 0;
        const pad = canyonCaveR + cm;
        if (y >= canyonCaveLowY - pad && y <= canyonCaveMidY + pad) {
          if (
            x >= Math.min(wAlcX, wCaveX1) - pad &&
            x <= Math.max(wAlcX, wCaveX1) + pad &&
            z >= Math.min(wAlcZ, wCaveZ1) - pad &&
            z <= Math.max(wAlcZ, wCaveZ1) + pad
          ) {
            const wCave = sdArchedTunnel(
              x,
              y,
              z,
              wAlcX,
              canyonCaveLowY,
              wAlcZ,
              wCaveX1,
              canyonCaveMidY,
              wCaveZ1,
              canyonCaveR,
            );
            d = smax(d, -wCave, alcoveK);
          }
          if (
            x >= Math.min(eAlcX, eCaveX1) - pad &&
            x <= Math.max(eAlcX, eCaveX1) + pad &&
            z >= Math.min(eAlcZ, eCaveZ1) - pad &&
            z <= Math.max(eAlcZ, eCaveZ1) + pad
          ) {
            const eCave = sdArchedTunnel(
              x,
              y,
              z,
              eAlcX,
              canyonCaveLowY,
              eAlcZ,
              eCaveX1,
              canyonCaveMidY,
              eCaveZ1,
              canyonCaveR,
            );
            d = smax(d, -eCave, alcoveK);
          }
        }
      }

      const radialNorm = Math.sqrt(u * u + v * v);
      const skirtCut =
        wallBottomY - y + Math.max(0, radialNorm - 0.96) * halfSpan * 0.34;
      d = smax(d, skirtCut, 0.85);
      // Angular horizontal redrock canyon strata steps (crisp mesa bands matching canyon reference craft)
      const cliffBand = Math.max(0, Math.min(1, (mesaBaseTop - 1.1 - y) * 0.4));
      const strata = cliffBand > 0.01 ? strataCliffRipple(x, y, z, invHScale, isGrand ? 0.28 : 0.18, 0.28) * cliffBand : 0;
      return d + organicNoise + strata;
    };
  }

  if (theme === "mountain_spine") {
    const peakCeiling = worldHeight - 2.6 * hScale;
    const peakBevel = bevel * 0.8;
    const peakK = unionK * 0.72;
    const prePeaks = SPINE_PEAKS.map((pk) => {
      const jitterVal =
        pk.jitterKind === 0
          ? j.westHeight
          : pk.jitterKind === 1
            ? j.eastHeight
            : j.archBoost;
      const botR = pk.botR * halfSpan;
      const topR = pk.topR * halfSpan;
      return {
        x: wx(pk.u),
        z: wz(pk.v),
        topY: Math.min(peakCeiling, worldHeight * pk.heightFrac + jitterVal * 0.25 * hScale),
        botR,
        topR,
        maxR: Math.max(botR, topR * 1.12) + 0.25,
      };
    });

    const nwTerraceTop = worldHeight * 0.34 + j.westHeight * 0.28 * hScale;
    const seTerraceTop = worldHeight * 0.37 + j.eastHeight * 0.28 * hScale;
    const swTerraceTop = worldHeight * 0.31 + j.eastHeight * 0.25 * hScale;
    const neTerraceTop = worldHeight * 0.41 + j.westHeight * 0.25 * hScale;
    const nwRibX = wx(-0.52), nwRibZ = wz(-0.5), nwRibBot = bottomY;
    const seRibX = wx(0.52), seRibZ = wz(0.5), seRibBot = bottomY;
    const swRibX = wx(-0.64), swRibZ = wz(0.46);
    const neRibX = wx(0.64), neRibZ = wz(-0.46);
    const ribRx1 = 0.27 * halfSpan, ribRz1 = 0.26 * halfSpan;
    const ribRx2 = 0.26 * halfSpan, ribRz2 = 0.27 * halfSpan;

    const nwRootAx = wx(SPINE_NW_ROOT[0]), nwRootAz = wz(SPINE_NW_ROOT[1]), nwRootAy = worldHeight * 0.22;
    const nwRootBx = wx(-0.5), nwRootBz = wz(-0.48), nwRootBy = nwTerraceTop - 1.2 * hScale;
    const seRootAx = wx(SPINE_SE_ROOT[0]), seRootAz = wz(SPINE_SE_ROOT[1]), seRootAy = worldHeight * 0.23;
    const seRootBx = wx(0.5), seRootBz = wz(0.48), seRootBy = seTerraceTop - 1.2 * hScale;
    const rootW = 0.16 * halfSpan, rootT = worldHeight * 0.11;

    const nwSpurAx = wx(SPINE_NW_SPUR_BASE[0]), nwSpurAz = wz(SPINE_NW_SPUR_BASE[1]);
    const nwSpurBx = wx(-0.74), nwSpurBz = wz(-0.02);
    const nwSpurTop = worldHeight * 0.56 + j.westHeight * 0.2 * hScale;
    const seSpurAx = wx(SPINE_SE_SPUR_BASE[0]), seSpurAz = wz(SPINE_SE_SPUR_BASE[1]);
    const seSpurBx = wx(0.74), seSpurBz = wz(0.02);
    const seSpurTop = worldHeight * 0.58 + j.eastHeight * 0.2 * hScale;
    const spurBaseT = isGrand ? 4.8 : 2.5;
    const spurTopT = isGrand ? 2.7 : 1.45;
    const spurMaxT = Math.max(spurBaseT, spurTopT) + 0.5;
    const spurBevel = wallBevel * 0.85;

    const flankW = isGrand ? 3.5 : 1.9;
    const flankT = isGrand ? 1.9 : 1.15;
    const flankLift = 1.6 * hScale;
    const flankLip = Math.max(flankW, flankT) / Math.min(flankW, flankT);
    const nwSwAx = wx(-0.56), nwSwAz = wz(-0.38), nwSwAy = nwTerraceTop - 0.5 * hScale;
    const nwSwBx = wx(-0.62), nwSwBz = wz(0.34), nwSwBy = swTerraceTop - 0.4 * hScale;
    const seNeAx = wx(0.56), seNeAz = wz(0.38), seNeAy = seTerraceTop - 0.5 * hScale;
    const seNeBx = wx(0.62), seNeBz = wz(-0.34), seNeBy = neTerraceTop - 0.4 * hScale;

    const kRib = unionK * 0.8;
    const kRoot = unionK * 0.7;
    const kSpur = unionK * 0.65;
    const kFlank = unionK * 0.45;

    const swTunY = worldHeight * 0.2, swTunR = isGrand ? 3.4 : 2.1, swTunK = isGrand ? 0.9 : 0.55;
    const swTunAx = wx(SPINE_SW_TUN_A[0]), swTunAz = wz(SPINE_SW_TUN_A[1]);
    const swTunBx = wx(SPINE_SW_TUN_B[0]), swTunBz = wz(SPINE_SW_TUN_B[1]);

    const midTunY = worldHeight * 0.23, midTunR = isGrand ? 3.7 : 2.25, midTunK = isGrand ? 0.95 : 0.6;
    const midTunAx = wx(SPINE_MID_TUN_A[0]), midTunAz = wz(SPINE_MID_TUN_A[1]);
    const midTunBx = wx(SPINE_MID_TUN_B[0]), midTunBz = wz(SPINE_MID_TUN_B[1]);

    const neTunY = worldHeight * 0.27, neTunR = isGrand ? 3.25 : 2.0, neTunK = isGrand ? 0.85 : 0.55;
    const neTunAx = wx(SPINE_NE_TUN_A[0]), neTunAz = wz(SPINE_NE_TUN_A[1]);
    const neTunBx = wx(SPINE_NE_TUN_B[0]), neTunBz = wz(SPINE_NE_TUN_B[1]);

    const spineCoreR = isGrand ? 2.9 : 1.75;
    const swMidX = (swTunAx + swTunBx) * 0.5;
    const swMidZ = (swTunAz + swTunBz) * 0.5;
    const midMidX = (midTunAx + midTunBx) * 0.5;
    const midMidZ = (midTunAz + midTunBz) * 0.5;
    const neMidX = (neTunAx + neTunBx) * 0.5;
    const neMidZ = (neTunAz + neTunBz) * 0.5;

    return (x: number, y: number, z: number): number => {
      const u = (x - cx) * invHalfSpan;
      const v = (z - cz) * invHalfSpan;
      const yNorm = y * invHScale;
      const organicNoise =
        (noise(u * 3.4, yNorm * 0.15, v * 3.4) * 0.72 +
          noise(u * 7.6 + 17.3, yNorm * 0.29 + 5.1, v * 7.6 - 11.7) * 0.28) *
        noiseAmp;

      const along = (u - v) * Math.SQRT1_2;
      const rawCross = (u + v) * Math.SQRT1_2;
      const spineAngle = along * Math.PI * 1.05;
      const cross = rawCross - 0.14 * Math.sin(spineAngle);
      const spineSlope = 0.14 * Math.PI * 1.05 * Math.cos(spineAngle);
      const crossDist =
        (Math.abs(cross) / Math.sqrt(1.0 + spineSlope * spineSlope)) * halfSpan;

      const spineTopY = worldHeight * (0.49 - 0.11 * Math.min(1.0, along * along));
      const spineH = Math.max(1.0, spineTopY - bottomY);
      const spineT = Math.max(0, Math.min(1, (y - bottomY) / spineH));
      const spineSmoothT = spineT * spineT * (3 - 2 * spineT);
      const spineHalfW = (0.31 - 0.16 * spineSmoothT) * halfSpan;
      const spineAlongTrim = (Math.abs(along) - 1.0) * halfSpan;
      const spineHoriz = Math.max(crossDist - spineHalfW, spineAlongTrim);
      const spineMidY = (bottomY + spineTopY) * 0.5;
      const spineVert = Math.abs(y - spineMidY) - spineH * 0.5;
      const spineOutX = Math.max(spineHoriz, 0);
      const spineOutY = Math.max(spineVert, 0);
      let d =
        Math.sqrt(spineOutX * spineOutX + spineOutY * spineOutY) +
        Math.min(Math.max(spineHoriz, spineVert), 0);

      for (let i = 0; i < prePeaks.length; i++) {
        const pk = prePeaks[i];
        if (!pk) continue;
        const m = d + peakK > 0 ? d + peakK : 0;
        if (
          Math.abs(x - pk.x) <= pk.maxR + m &&
          Math.abs(z - pk.z) <= pk.maxR + m &&
          y >= bottomY - 0.25 - m &&
          y <= pk.topY + 0.25 + m
        ) {
          d = smin(d, sdTaperedPlateau(x, y, z, pk.x, pk.z, bottomY, pk.topY, pk.botR, pk.topR, peakBevel), peakK);
        }
      }

      d = smin(d, sdRoundedSlab(x, y, z, nwRibX, nwRibZ, nwRibBot, nwTerraceTop, ribRx1, ribRz1, peakBevel, 0.06), kRib);
      d = smin(d, sdRoundedSlab(x, y, z, seRibX, seRibZ, seRibBot, seTerraceTop, ribRx1, ribRz1, peakBevel, 0.06), kRib);
      d = smin(d, sdRoundedSlab(x, y, z, swRibX, swRibZ, bottomY, swTerraceTop, ribRx2, ribRz2, peakBevel, 0.06), kRib);
      d = smin(d, sdRoundedSlab(x, y, z, neRibX, neRibZ, bottomY, neTerraceTop, ribRx2, ribRz2, peakBevel, 0.06), kRib);
      d = smin(d, sdRampArch(x, y, z, nwRootAx, nwRootAy, nwRootAz, nwRootBx, nwRootBy, nwRootBz, rootW, rootT, 0.0), kRoot);
      d = smin(d, sdRampArch(x, y, z, seRootAx, seRootAy, seRootAz, seRootBx, seRootBy, seRootBz, rootW, rootT, 0.0), kRoot);

      {
        const m = d + kSpur > 0 ? d + kSpur : 0;
        if (
          x >= Math.min(nwSpurAx, nwSpurBx) - spurMaxT - m &&
          x <= Math.max(nwSpurAx, nwSpurBx) + spurMaxT + m &&
          z >= Math.min(nwSpurAz, nwSpurBz) - spurMaxT - m &&
          z <= Math.max(nwSpurAz, nwSpurBz) + spurMaxT + m &&
          y >= bottomY - 0.5 - m &&
          y <= nwSpurTop + 0.5 + m
        ) {
          d = smin(d, sdBastionWall(x, y, z, nwSpurAx, nwSpurAz, nwSpurBx, nwSpurBz, bottomY, nwSpurTop, spurBaseT, spurTopT, spurBevel, 0.12), kSpur);
        }
      }
      {
        const m = d + kSpur > 0 ? d + kSpur : 0;
        if (
          x >= Math.min(seSpurAx, seSpurBx) - spurMaxT - m &&
          x <= Math.max(seSpurAx, seSpurBx) + spurMaxT + m &&
          z >= Math.min(seSpurAz, seSpurBz) - spurMaxT - m &&
          z <= Math.max(seSpurAz, seSpurBz) + spurMaxT + m &&
          y >= bottomY - 0.5 - m &&
          y <= seSpurTop + 0.5 + m
        ) {
          d = smin(d, sdBastionWall(x, y, z, seSpurAx, seSpurAz, seSpurBx, seSpurBz, bottomY, seSpurTop, spurBaseT, spurTopT, spurBevel, 0.12), kSpur);
        }
      }
      {
        const m = (d + kFlank > 0 ? d + kFlank : 0) * flankLip;
        if (x >= nwSwBx - flankW - m && x <= nwSwAx + flankW + m && z >= nwSwAz - flankW - m && z <= nwSwBz + flankW + m) {
          d = smin(d, sdRampArch(x, y, z, nwSwAx, nwSwAy, nwSwAz, nwSwBx, nwSwBy, nwSwBz, flankW, flankT, flankLift), kFlank);
        }
      }
      {
        const m = (d + kFlank > 0 ? d + kFlank : 0) * flankLip;
        if (x >= seNeAx - flankW - m && x <= seNeBx + flankW + m && z >= seNeBz - flankW - m && z <= seNeAz + flankW + m) {
          d = smin(d, sdRampArch(x, y, z, seNeAx, seNeAy, seNeAz, seNeBx, seNeBy, seNeBz, flankW, flankT, flankLift), kFlank);
        }
      }

      {
        const pad = swTunR + (swTunK - d > 0 ? swTunK - d : 0);
        if (Math.abs(y - swTunY) <= pad) {
          const swTunnel = distToSegment3DScalars(x, y, z, swTunAx, swTunY, swTunAz, swTunBx, swTunY, swTunBz) - swTunR;
          d = smax(d, -swTunnel, swTunK);
        }
      }
      {
        const pad = midTunR + (midTunK - d > 0 ? midTunK - d : 0);
        if (Math.abs(y - midTunY) <= pad) {
          const midTunnel = distToSegment3DScalars(x, y, z, midTunAx, midTunY, midTunAz, midTunBx, midTunY, midTunBz) - midTunR;
          d = smax(d, -midTunnel, midTunK);
        }
      }
      {
        const pad = neTunR + (neTunK - d > 0 ? neTunK - d : 0);
        if (Math.abs(y - neTunY) <= pad) {
          const neTunnel = distToSegment3DScalars(x, y, z, neTunAx, neTunY, neTunAz, neTunBx, neTunY, neTunBz) - neTunR;
          d = smax(d, -neTunnel, neTunK);
        }
      }
      {
        const pad = spineCoreR + (midTunK - d > 0 ? midTunK - d : 0);
        if (y >= swTunY - pad && y <= neTunY + pad) {
          if (
            x >= Math.min(swMidX, midMidX) - pad &&
            x <= Math.max(swMidX, midMidX) + pad &&
            z >= Math.min(swMidZ, midMidZ) - pad &&
            z <= Math.max(swMidZ, midMidZ) + pad
          ) {
            const coreSW = sdArchedTunnel(
              x,
              y,
              z,
              swMidX,
              swTunY,
              swMidZ,
              midMidX,
              midTunY,
              midMidZ,
              spineCoreR,
            );
            d = smax(d, -coreSW, midTunK);
          }
          if (
            x >= Math.min(midMidX, neMidX) - pad &&
            x <= Math.max(midMidX, neMidX) + pad &&
            z >= Math.min(midMidZ, neMidZ) - pad &&
            z <= Math.max(midMidZ, neMidZ) + pad
          ) {
            const coreNE = sdArchedTunnel(
              x,
              y,
              z,
              midMidX,
              midTunY,
              midMidZ,
              neMidX,
              neTunY,
              neMidZ,
              spineCoreR,
            );
            d = smax(d, -coreNE, midTunK);
          }
        }
      }

      const radialNorm = Math.sqrt(u * u + v * v);
      const skirtCut =
        wallBottomY - y + Math.max(0, radialNorm - 0.96) * halfSpan * 0.36;
      d = smax(d, skirtCut, 0.8);
      // Faceted granite alpine cliff ledges along steep flanks (keeps summit plateau clean)
      const cliffBand = Math.max(0, Math.min(1, (worldHeight * 0.46 - y) * 0.36));
      const strata = cliffBand > 0.01 ? strataCliffRipple(x, y, z, invHScale, isGrand ? 0.24 : 0.16, 0.25) * cliffBand : 0;
      return d + organicNoise + strata;
    };
  }

  // 'twin_pillars'
  const deck1TopY = worldHeight * 0.21;
  const deck2BottomY = worldHeight * 0.49;
  const deck2TopY = worldHeight * 0.6;
  const plazaRx = 0.66 * halfSpan;
  const plazaRz = 0.44 * halfSpan;
  const plazaBevel = bevel * 0.85;
  const wingRx = 0.31 * halfSpan;
  const wingRz = 0.28 * halfSpan;
  const wingBevel = bevel * 0.8;
  const nwWingX = wx(-0.62), nwWingZ = wz(-0.58), nwWingTop = deck1TopY + 0.25 * hScale + j.westHeight * 0.2 * hScale;
  const neWingX = wx(0.62), neWingZ = wz(-0.58), neWingTop = deck1TopY + 0.35 * hScale + j.eastHeight * 0.2 * hScale;
  const swWingX = wx(-0.62), swWingZ = wz(0.58), swWingTop = deck1TopY + 0.2 * hScale + j.eastHeight * 0.2 * hScale;
  const seWingX = wx(0.62), seWingZ = wz(0.58), seWingTop = deck1TopY + 0.3 * hScale + j.westHeight * 0.2 * hScale;
  const kWing = unionK * 0.75;

  const northWellZ = wz(-0.58);
  const southWellZ = wz(0.58);
  const outerWellR = 0.23 * halfSpan;
  const centerWellR = 0.1 * halfSpan;
  const outerWellK = isGrand ? 0.9 : 0.55;
  const centerWellK = isGrand ? 0.75 : 0.45;

  const pillarR = 0.092 * halfSpan;
  const pillarMaxR = pillarR * 1.3 + 0.25;
  const pillarBevel = isGrand ? 0.75 : 0.48;
  const pillarTopY = deck2BottomY + 0.9 * hScale;
  const pillarK = unionK * 0.55;
  const prePillars = TWIN_SUPPORT_PILLARS.map(([pu, pv]) => ({ x: wx(pu), z: wz(pv) }));

  const obeliskR = 0.095 * halfSpan;
  const obeliskMaxR = obeliskR * 1.3 + 0.25;
  const obeliskTopY = worldHeight * 0.72 + j.archBoost * 0.2 * hScale;
  const obAx = wx(0.16), obAz = wz(-0.15);
  const obBx = wx(-0.16), obBz = wz(0.15);
  const obK = unionK * 0.5;

  const westDeckTopY = deck2TopY + j.westHeight * 0.22 * hScale;
  const eastDeckTopY = deck2TopY + j.eastHeight * 0.22 * hScale;
  const wDeckX = wx(-0.44), wDeckZ = wz(-0.04);
  const eDeckX = wx(0.44), eDeckZ = wz(0.04);
  const deckRx = 0.29 * halfSpan, deckRz = 0.36 * halfSpan, deckBevel = bevel * 0.65;
  const deckK = unionK * 0.6;

  const parapetH = worldHeight * 0.73;
  const parapetBot = deck2BottomY + 0.4 * hScale;
  const parapetBaseT = isGrand ? 3.2 : 1.7;
  const parapetTopT = isGrand ? 2.1 : 1.15;
  const parapetMaxT = Math.max(parapetBaseT, parapetTopT) + 0.5;
  const parapetBevel = wallBevel * 0.65;
  const wParaX = wx(-0.24), wParaZ0 = wz(-0.36), wParaZ1 = wz(-0.14);
  const eParaX = wx(0.24), eParaZ0 = wz(0.14), eParaZ1 = wz(0.36);
  const paraK = unionK * 0.4;

  const gateColR = 0.085 * halfSpan;
  const gateColMaxR = gateColR * 1.3 + 0.25;
  const gateColTop = worldHeight * 0.52;
  const neGateX = wx(0.42), neGateZ = wz(-0.48);
  const swGateX = wx(-0.42), swGateZ = wz(0.48);
  const gateK = unionK * 0.45;

  const bridgeAx = wx(-0.26), bridgeAz = wz(-0.02), bridgeBx = wx(0.26), bridgeBz = wz(0.02);
  const bridgeBaseY = deck2TopY - 0.4 * hScale;
  const bridgeApexY = worldHeight * 0.69 + j.archBoost * 0.18 * hScale;
  const bridgeW = isGrand ? 4.2 : 2.2;
  const bridgeT = isGrand ? 2.1 : 1.35;
  const bridgeLip = Math.max(bridgeW, bridgeT) / Math.min(bridgeW, bridgeT);

  const rampW = isGrand ? 3.8 : 2.05;
  const rampT = isGrand ? 2.0 : 1.2;
  const rampLift = 1.1 * hScale;
  const rampLip = Math.max(rampW, rampT) / Math.min(rampW, rampT);
  const nRampAx = wx(0.62), nRampAy = deck1TopY - 0.1 * hScale, nRampAz = wz(-0.56);
  const nRampBx = wx(0.56), nRampBy = eastDeckTopY - 0.35 * hScale, nRampBz = wz(-0.14);
  const sRampAx = wx(-0.62), sRampAy = deck1TopY - 0.1 * hScale, sRampAz = wz(0.56);
  const sRampBx = wx(-0.56), sRampBy = westDeckTopY - 0.35 * hScale, sRampBz = wz(0.14);
  const rampK = unionK * 0.5;
  const tpCaveY = worldHeight * 0.125;
  const tpCaveR = isGrand ? 2.1 : 1.25;
  const tpCaveK = isGrand ? 0.65 : 0.4;
  const tpNwX0 = wx(-0.48), tpNwX1 = wx(-0.22), tpNwZ = wz(-0.4);
  const tpSeX0 = wx(0.22), tpSeX1 = wx(0.48), tpSeZ = wz(0.4);

  return (x: number, y: number, z: number): number => {
    const u = (x - cx) * invHalfSpan;
    const v = (z - cz) * invHalfSpan;
    const yNorm = y * invHScale;
    const organicNoise =
      (noise(u * 3.4, yNorm * 0.15, v * 3.4) * 0.72 +
        noise(u * 7.6 + 17.3, yNorm * 0.29 + 5.1, v * 7.6 - 11.7) * 0.28) *
      noiseAmp;

    let d = sdRoundedSlab(x, y, z, cx, cz, bottomY, deck1TopY, plazaRx, plazaRz, plazaBevel, 0.18);
    d = smin(d, sdRoundedSlab(x, y, z, nwWingX, nwWingZ, bottomY, nwWingTop, wingRx, wingRz, wingBevel, 0.2), kWing);
    d = smin(d, sdRoundedSlab(x, y, z, neWingX, neWingZ, bottomY, neWingTop, wingRx, wingRz, wingBevel, 0.2), kWing);
    d = smin(d, sdRoundedSlab(x, y, z, swWingX, swWingZ, bottomY, swWingTop, wingRx, wingRz, wingBevel, 0.2), kWing);
    d = smin(d, sdRoundedSlab(x, y, z, seWingX, seWingZ, bottomY, seWingTop, wingRx, wingRz, wingBevel, 0.2), kWing);

    const dxWell = x - cx;
    const dzNorthWell = z - northWellZ;
    const dzSouthWell = z - southWellZ;
    const dzCenterWell = z - cz;
    const dxWell2 = dxWell * dxWell;
    d = smax(d, -(Math.sqrt(dxWell2 + dzNorthWell * dzNorthWell) - outerWellR), outerWellK);
    d = smax(d, -(Math.sqrt(dxWell2 + dzSouthWell * dzSouthWell) - outerWellR), outerWellK);
    d = smax(d, -(Math.sqrt(dxWell2 + dzCenterWell * dzCenterWell) - centerWellR), centerWellK);

    for (let i = 0; i < prePillars.length; i++) {
      const p = prePillars[i];
      if (!p) continue;
      const m = d + pillarK > 0 ? d + pillarK : 0;
      if (
        Math.abs(x - p.x) <= pillarMaxR + m &&
        Math.abs(z - p.z) <= pillarMaxR + m &&
        y >= bottomY - 0.25 - m &&
        y <= pillarTopY + 0.25 + m
      ) {
        d = smin(d, sdCylinderPillar(x, y, z, p.x, p.z, bottomY, pillarTopY, pillarR, pillarBevel, 0.14), pillarK);
      }
    }

    {
      const m = d + obK > 0 ? d + obK : 0;
      if (Math.abs(x - obAx) <= obeliskMaxR + m && Math.abs(z - obAz) <= obeliskMaxR + m && y >= bottomY - 0.25 - m && y <= obeliskTopY + 0.25 + m) {
        d = smin(d, sdCylinderPillar(x, y, z, obAx, obAz, bottomY, obeliskTopY, obeliskR, pillarBevel, 0.18), obK);
      }
    }
    {
      const m = d + obK > 0 ? d + obK : 0;
      if (Math.abs(x - obBx) <= obeliskMaxR + m && Math.abs(z - obBz) <= obeliskMaxR + m && y >= bottomY - 0.25 - m && y <= obeliskTopY + 0.25 + m) {
        d = smin(d, sdCylinderPillar(x, y, z, obBx, obBz, bottomY, obeliskTopY, obeliskR, pillarBevel, 0.18), obK);
      }
    }

    d = smin(d, sdRoundedSlab(x, y, z, wDeckX, wDeckZ, deck2BottomY, westDeckTopY, deckRx, deckRz, deckBevel, 0.2), deckK);
    d = smin(d, sdRoundedSlab(x, y, z, eDeckX, eDeckZ, deck2BottomY, eastDeckTopY, deckRx, deckRz, deckBevel, 0.2), deckK);

    {
      const m = d + paraK > 0 ? d + paraK : 0;
      if (y >= parapetBot - 0.5 - m && y <= parapetH + 0.5 + m) {
        if (Math.abs(x - wParaX) <= parapetMaxT + m && z >= wParaZ0 - parapetMaxT - m && z <= wParaZ1 + parapetMaxT + m) {
          d = smin(d, sdBastionWall(x, y, z, wParaX, wParaZ0, wParaX, wParaZ1, parapetBot, parapetH, parapetBaseT, parapetTopT, parapetBevel, 0.06), paraK);
        }
        const m2 = d + paraK > 0 ? d + paraK : 0;
        if (Math.abs(x - eParaX) <= parapetMaxT + m2 && z >= eParaZ0 - parapetMaxT - m2 && z <= eParaZ1 + parapetMaxT + m2) {
          d = smin(d, sdBastionWall(x, y, z, eParaX, eParaZ0, eParaX, eParaZ1, parapetBot, parapetH, parapetBaseT, parapetTopT, parapetBevel, 0.06), paraK);
        }
      }
    }
    {
      const m = d + gateK > 0 ? d + gateK : 0;
      if (Math.abs(x - neGateX) <= gateColMaxR + m && Math.abs(z - neGateZ) <= gateColMaxR + m && y >= bottomY - 0.25 - m && y <= gateColTop + 0.25 + m) {
        d = smin(d, sdCylinderPillar(x, y, z, neGateX, neGateZ, bottomY, gateColTop, gateColR, pillarBevel, 0.15), gateK);
      }
    }
    {
      const m = d + gateK > 0 ? d + gateK : 0;
      if (Math.abs(x - swGateX) <= gateColMaxR + m && Math.abs(z - swGateZ) <= gateColMaxR + m && y >= bottomY - 0.25 - m && y <= gateColTop + 0.25 + m) {
        d = smin(d, sdCylinderPillar(x, y, z, swGateX, swGateZ, bottomY, gateColTop, gateColR, pillarBevel, 0.15), gateK);
      }
    }
    {
      const m = (d + gateK > 0 ? d + gateK : 0) * bridgeLip;
      if (x >= bridgeAx - bridgeW - m && x <= bridgeBx + bridgeW + m && z >= bridgeAz - bridgeW - m && z <= bridgeBz + bridgeW + m && y >= bridgeBaseY - bridgeT - m && y <= bridgeApexY + bridgeT + m) {
        d = smin(d, sdStoneArch(x, y, z, bridgeAx, bridgeAz, bridgeBx, bridgeBz, bridgeBaseY, bridgeApexY, bridgeW, bridgeT), gateK);
      }
    }
    {
      const m = (d + rampK > 0 ? d + rampK : 0) * rampLip;
      if (x >= nRampBx - rampW - m && x <= nRampAx + rampW + m && z >= nRampAz - rampW - m && z <= nRampBz + rampW + m) {
        d = smin(d, sdRampArch(x, y, z, nRampAx, nRampAy, nRampAz, nRampBx, nRampBy, nRampBz, rampW, rampT, rampLift), rampK);
      }
    }
    {
      const m = (d + rampK > 0 ? d + rampK : 0) * rampLip;
      if (x >= sRampAx - rampW - m && x <= sRampBx + rampW + m && z >= sRampBz - rampW - m && z <= sRampAz + rampW + m) {
        d = smin(d, sdRampArch(x, y, z, sRampAx, sRampAy, sRampAz, sRampBx, sRampBy, sRampBz, rampW, rampT, rampLift), rampK);
      }
    }
    {
      const pad = tpCaveR + (tpCaveK - d > 0 ? tpCaveK - d : 0);
      if (Math.abs(y - tpCaveY) <= pad) {
        if (Math.abs(z - tpNwZ) <= pad && x >= tpNwX0 - pad && x <= tpNwX1 + pad) {
          const nwVault = sdArchedTunnel(
            x,
            y,
            z,
            tpNwX0,
            tpCaveY,
            tpNwZ,
            tpNwX1,
            tpCaveY,
            tpNwZ,
            tpCaveR,
          );
          d = smax(d, -nwVault, tpCaveK);
        }
        if (Math.abs(z - tpSeZ) <= pad && x >= tpSeX0 - pad && x <= tpSeX1 + pad) {
          const seVault = sdArchedTunnel(
            x,
            y,
            z,
            tpSeX0,
            tpCaveY,
            tpSeZ,
            tpSeX1,
            tpCaveY,
            tpSeZ,
            tpCaveR,
          );
          d = smax(d, -seVault, tpCaveK);
        }
      }
    }

    // Sweeping limestone coastal strata steps (keeps plaza tops & sky-decks level)
    const lowerCliffBand = y < deck1TopY - 0.85 ? 1.0 : y > deck2BottomY + 0.7 && y < deck2TopY - 0.85 ? 0.75 : 0.0;
    const strata = lowerCliffBand > 0.01 ? strataCliffRipple(x, y, z, invHScale, (isGrand ? 0.22 : 0.14) * lowerCliffBand, 0.26) : 0;
    return d + organicNoise + strata;
  };
}

const CANYON_WEST_ALCOVE_U = 0.22 * Math.sin(0.14 * Math.PI * 0.95) - 0.25;
const CANYON_EAST_ALCOVE_U = 0.22 * Math.sin(-0.14 * Math.PI * 0.95) + 0.25;

function spineNormUV(along: number, cross: number): readonly [number, number] {
  const rc = cross + 0.14 * Math.sin(along * Math.PI * 1.05);
  return [(along + rc) * Math.SQRT1_2, (rc - along) * Math.SQRT1_2];
}

interface SpinePeakSpec {
  readonly u: number;
  readonly v: number;
  readonly heightFrac: number;
  readonly botR: number;
  readonly topR: number;
  readonly jitterKind: 0 | 1 | 2;
}

const SPINE_PEAKS: readonly SpinePeakSpec[] = (
  [
    [-0.74, 0.6, 0.165, 0.08, 0],
    [-0.37, 0.68, 0.18, 0.088, 1],
    [0.0, 0.73, 0.225, 0.14, 2],
    [0.37, 0.69, 0.18, 0.088, 0],
    [0.74, 0.61, 0.165, 0.08, 1],
  ] as const
).map(([along, heightFrac, botR, topR, jitterKind]) => {
  const [u, v] = spineNormUV(along, 0);
  return { u, v, heightFrac, botR, topR, jitterKind };
});

const SPINE_NW_ROOT = spineNormUV(-0.04, -0.14);
const SPINE_SE_ROOT = spineNormUV(0.04, 0.14);
const SPINE_NW_SPUR_BASE = spineNormUV(-0.37, -0.04);
const SPINE_SE_SPUR_BASE = spineNormUV(0.37, 0.04);
const SPINE_SW_TUN_A = spineNormUV(-0.37, -0.44);
const SPINE_SW_TUN_B = spineNormUV(-0.37, 0.44);
const SPINE_MID_TUN_A = spineNormUV(0.0, -0.48);
const SPINE_MID_TUN_B = spineNormUV(0.0, 0.48);
const SPINE_NE_TUN_A = spineNormUV(0.37, -0.44);
const SPINE_NE_TUN_B = spineNormUV(0.37, 0.44);

const TWIN_SUPPORT_PILLARS: ReadonlyArray<readonly [number, number]> = [
  [-0.58, -0.26],
  [-0.3, -0.24],
  [-0.58, 0.18],
  [-0.3, 0.2],
  [0.3, -0.2],
  [0.58, -0.18],
  [0.3, 0.24],
  [0.58, 0.26],
];

/**
 * Smooth sculpted cylindrical stone pillar with subtle organic waist taper,
 * zero-trig algebraic fluting, and smoothly flared base & capital rings.
 */
function sdCylinderPillar(
  px: number,
  py: number,
  pz: number,
  cx: number,
  cz: number,
  bottomY: number,
  topY: number,
  radius: number,
  bevel: number,
  waistPinch = 0.14,
): number {
  const h = Math.max(0.4, topY - bottomY);
  const t = Math.max(0, Math.min(1, (py - bottomY) / h));
  const flare = 1.0 - waistPinch * 4.0 * t * (1.0 - t);
  const baseT = Math.max(0, Math.min(1, (0.2 - t) * 5.0));
  const capT = Math.max(0, Math.min(1, (t - 0.8) * 5.0));
  const baseFlare = baseT * baseT * (3 - 2 * baseT) * 0.22;
  const capFlare = capT * capT * (3 - 2 * capT) * 0.24;
  const dx = px - cx;
  const dz = pz - cz;
  const dx2 = dx * dx;
  const dz2 = dz * dz;
  const rSq = dx2 + dz2;
  const flute =
    rSq > 1e-6
      ? 1.0 + 0.03 * (((dx2 - dz2) * (dx2 - dz2)) / (rSq * rSq) - 0.5)
      : 1.0;
  const effR = Math.max(
    0.25,
    radius * (flare + baseFlare + capFlare) * flute - bevel,
  );
  const radial = Math.sqrt(rSq) - effR;
  const midY = (bottomY + topY) * 0.5;
  const halfH = Math.max(0.25, h * 0.5 - bevel);
  const vert = Math.abs(py - midY) - halfH;
  const outX = Math.max(radial, 0);
  const outY = Math.max(vert, 0);
  return (
    Math.sqrt(outX * outX + outY * outY) +
    Math.min(Math.max(radial, vert), 0) -
    bevel
  );
}

/**
 * Smooth elliptical stone slab / sky-deck with flat walkable top and
 * tapered sculpted underside for floating citadels, mesas, and cantilevered terraces.
 */
function sdRoundedSlab(
  px: number,
  py: number,
  pz: number,
  cx: number,
  cz: number,
  bottomY: number,
  topY: number,
  rx: number,
  rz: number,
  bevel: number,
  undersideTaper = 0.2,
): number {
  const h = Math.max(0.4, topY - bottomY);
  const t = Math.max(0, Math.min(1, (py - bottomY) / h));
  const smoothT = t * t * (3 - 2 * t);
  const scale = 1.0 - undersideTaper * (1.0 - smoothT);
  const effRx = Math.max(0.35, rx * scale - bevel);
  const effRz = Math.max(0.35, rz * scale - bevel);
  const qx = (px - cx) / effRx;
  const qz = (pz - cz) / effRz;
  const k0 = Math.sqrt(qx * qx + qz * qz);
  let radial: number;
  if (k0 < 1e-6) {
    radial = -Math.min(effRx, effRz);
  } else {
    const ex = qx / effRx;
    const ez = qz / effRz;
    radial = (k0 * (k0 - 1.0)) / Math.max(Math.sqrt(ex * ex + ez * ez), 1e-6);
  }
  const midY = (bottomY + topY) * 0.5;
  const halfH = Math.max(0.2, h * 0.5 - bevel);
  const vert = Math.abs(py - midY) - halfH;
  const outX = Math.max(radial, 0);
  const outY = Math.max(vert, 0);
  return (
    Math.sqrt(outX * outX + outY * outY) +
    Math.min(Math.max(radial, vert), 0) -
    bevel
  );
}

/**
 * Smooth sculpted sloped stone ramp / curved ridge causeway connecting two 3D points
 * with optional upward arch lift.
 */
function sdRampArch(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  width: number,
  thickness: number,
  archLift = 0.0,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const span = Math.sqrt(dx * dx + dz * dz);
  if (span < 1e-5) {
    return sdSphere(px, py, pz, ax, (ay + by) * 0.5, az, thickness);
  }
  const ux = dx / span;
  const uz = dz / span;
  const proj = (px - ax) * ux + (pz - az) * uz;
  const t = Math.max(0, Math.min(1, proj / span));
  const cx = ax + ux * (t * span);
  const cz = az + uz * (t * span);
  const smoothT = t * t * (3 - 2 * t);
  const pathY = ay + (by - ay) * smoothT + 4 * t * (1 - t) * archLift;
  const rdx = px - cx;
  const rdz = pz - cz;
  const distXZ = Math.sqrt(rdx * rdx + rdz * rdz);
  const distY = Math.abs(py - pathY);
  const nx = distXZ / Math.max(0.2, width);
  const ny = distY / Math.max(0.2, thickness);
  return (Math.sqrt(nx * nx + ny * ny) - 1.0) * Math.min(width, thickness);
}

/**
 * Deterministic 3D Signed Distance Field sculpted sky-island terrain world.
 * Sign convention: negative (< 0) = solid rock/earth, positive (> 0) = air, 0 = smooth surface.
 */
export class SdfWorld {
  public readonly seed: number;
  public readonly theme: ThemeId;
  public readonly mapScale: MapScale;
  public readonly dims: SdfDimensions;
  public readonly worldWidth: number;
  public readonly worldHeight: number;
  public readonly worldDepth: number;
  public readonly centerX: number;
  public readonly centerZ: number;

  private readonly chunksX: number;
  private readonly chunksY: number;
  private readonly chunksZ: number;
  private readonly values: Float32Array;
  private readonly carveLog: CarveOp[] = [];
  private _carveRev = 0;

  /** Monotonic revision counter incremented whenever a carve mutates solid SDF terrain. */
  public get carveRev(): number {
    return this._carveRev;
  }

  public constructor(
    seed: number,
    theme: ThemeId,
    mapScale: MapScale = "duel",
  ) {
    this.seed = seed;
    this.theme = theme;
    this.mapScale = mapScale;
    const preset = SDF_PRESETS[mapScale];
    this.dims = { ...preset };
    this.worldWidth = preset.nx * preset.voxelSize;
    this.worldHeight = preset.ny * preset.voxelSize;
    this.worldDepth = preset.nz * preset.voxelSize;
    this.centerX = this.worldWidth * 0.5;
    this.centerZ = this.worldDepth * 0.5;
    this.chunksX = Math.ceil(preset.nx / preset.chunkSize);
    this.chunksY = Math.ceil(preset.ny / preset.chunkSize);
    this.chunksZ = Math.ceil(preset.nz / preset.chunkSize);
    this.values = new Float32Array(preset.nx * preset.ny * preset.nz);
    this.generateTerrain();
  }

  /** Read raw SDF grid value at integer voxel index, returning +2.0 outside bounds. */
  public getValue(ix: number, iy: number, iz: number): number {
    const { nx, ny, nz } = this.dims;
    if (!(ix >= 0 && ix < nx && iy >= 0 && iy < ny && iz >= 0 && iz < nz)) {
      return OUTSIDE_AIR_VALUE;
    }
    const x = Math.trunc(ix);
    const y = Math.trunc(iy);
    const z = Math.trunc(iz);
    const idx = x + nx * (y + ny * z);
    return this.values[idx] ?? OUTSIDE_AIR_VALUE;
  }

  /** Copy a contiguous 3D voxel slab into `out` and return true if any sign change occurs. */
  public copyChunkSlab(
    startX: number,
    startY: number,
    startZ: number,
    slabW: number,
    slabH: number,
    slabD: number,
    out: Float32Array,
  ): boolean {
    const { nx, ny, nz } = this.dims;
    const vals = this.values;
    const slabWH = slabW * slabH;
    const inBounds =
      startX >= 0 &&
      startY >= 0 &&
      startZ >= 0 &&
      startX + slabW <= nx &&
      startY + slabH <= ny &&
      startZ + slabD <= nz;

    const firstVal = inBounds
      ? (vals[startX + nx * (startY + ny * startZ)] ?? OUTSIDE_AIR_VALUE)
      : this.getValue(startX, startY, startZ);
    const firstSolid = firstVal < 0;
    let hasSignChange = false;

    if (inBounds) {
      for (let sz = 0; sz < slabD; sz++) {
        const gz = startZ + sz;
        const zBase = sz * slabWH;
        const gridZBase = ny * gz;
        for (let sy = 0; sy < slabH; sy++) {
          let slabIdx = zBase + sy * slabW;
          let gridIdx = startX + nx * (startY + sy + gridZBase);
          for (let sx = 0; sx < slabW; sx++) {
            const val = vals[gridIdx++] ?? OUTSIDE_AIR_VALUE;
            out[slabIdx++] = val;
            if ((val < 0) !== firstSolid) {
              hasSignChange = true;
            }
          }
        }
      }
      return hasSignChange;
    }

    for (let sz = 0; sz < slabD; sz++) {
      const gz = startZ + sz;
      const zBase = sz * slabWH;
      for (let sy = 0; sy < slabH; sy++) {
        const gy = startY + sy;
        let slabIdx = zBase + sy * slabW;
        for (let sx = 0; sx < slabW; sx++) {
          const val = this.getValue(startX + sx, gy, gz);
          out[slabIdx++] = val;
          if ((val < 0) !== firstSolid) {
            hasSignChange = true;
          }
        }
      }
    }
    return hasSignChange;
  }

  /** Trilinearly sample the SDF in world meters, returning +2.0 outside bounds. */
  public sample(x: number, y: number, z: number): number {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      return OUTSIDE_AIR_VALUE;
    }
    const { nx, ny, nz, voxelSize } = this.dims;
    const gx = x / voxelSize;
    const gy = y / voxelSize;
    const gz = z / voxelSize;

    if (gx < 0 || gy < 0 || gz < 0 || gx >= nx || gy >= ny || gz >= nz) {
      return OUTSIDE_AIR_VALUE;
    }

    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const z0 = Math.floor(gz);
    const fx = gx - x0;
    const fy = gy - y0;
    const fz = gz - z0;

    let c000: number;
    let c100: number;
    let c010: number;
    let c110: number;
    let c001: number;
    let c101: number;
    let c011: number;
    let c111: number;

    if (
      x0 >= 0 &&
      x0 < nx - 1 &&
      y0 >= 0 &&
      y0 < ny - 1 &&
      z0 >= 0 &&
      z0 < nz - 1
    ) {
      const vals = this.values;
      const strideZ = nx * ny;
      const base = x0 + nx * (y0 + ny * z0);
      const baseY1 = base + nx;
      const baseZ1 = base + strideZ;
      const baseY1Z1 = baseZ1 + nx;
      c000 = vals[base] ?? OUTSIDE_AIR_VALUE;
      c100 = vals[base + 1] ?? OUTSIDE_AIR_VALUE;
      c010 = vals[baseY1] ?? OUTSIDE_AIR_VALUE;
      c110 = vals[baseY1 + 1] ?? OUTSIDE_AIR_VALUE;
      c001 = vals[baseZ1] ?? OUTSIDE_AIR_VALUE;
      c101 = vals[baseZ1 + 1] ?? OUTSIDE_AIR_VALUE;
      c011 = vals[baseY1Z1] ?? OUTSIDE_AIR_VALUE;
      c111 = vals[baseY1Z1 + 1] ?? OUTSIDE_AIR_VALUE;
    } else {
      c000 = this.getValue(x0, y0, z0);
      c100 = this.getValue(x0 + 1, y0, z0);
      c010 = this.getValue(x0, y0 + 1, z0);
      c110 = this.getValue(x0 + 1, y0 + 1, z0);
      c001 = this.getValue(x0, y0, z0 + 1);
      c101 = this.getValue(x0 + 1, y0, z0 + 1);
      c011 = this.getValue(x0, y0 + 1, z0 + 1);
      c111 = this.getValue(x0 + 1, y0 + 1, z0 + 1);
    }

    const x00 = c000 + (c100 - c000) * fx;
    const x10 = c010 + (c110 - c010) * fx;
    const x01 = c001 + (c101 - c001) * fx;
    const x11 = c011 + (c111 - c011) * fx;

    const y0v = x00 + (x10 - x00) * fy;
    const y1v = x01 + (x11 - x01) * fy;

    return y0v + (y1v - y0v) * fz;
  }

  /** Compute outward-pointing unit normal into an existing Vec3 without allocating. */
  public sampleNormalInto(x: number, y: number, z: number, out: Vec3): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      out.x = 0;
      out.y = 1;
      out.z = 0;
      return;
    }
    const eps = this.dims.voxelSize * 0.5;
    const dx = this.sample(x + eps, y, z) - this.sample(x - eps, y, z);
    const dy = this.sample(x, y + eps, z) - this.sample(x, y - eps, z);
    const dz = this.sample(x, y, z + eps) - this.sample(x, y, z - eps);
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (!Number.isFinite(len) || len < 1e-5) {
      out.x = 0;
      out.y = 1;
      out.z = 0;
      return;
    }
    out.x = dx / len;
    out.y = dy / len;
    out.z = dz / len;
  }

  /** Compute outward-pointing unit normal via central differences; never returns NaN. */
  public sampleNormal(x: number, y: number, z: number): Vec3 {
    const out: Vec3 = { x: 0, y: 1, z: 0 };
    this.sampleNormalInto(x, y, z, out);
    return out;
  }

  /** Returns true when world coordinate (x, y, z) lies inside solid rock/earth. */
  public isSolid(x: number, y: number, z: number): boolean {
    return this.sample(x, y, z) < 0;
  }

  /**
   * March segment `(a + eyeOffsetY) -> (b + eyeOffsetY)` in `0.45 * dims.voxelSize` steps.
   * Returns `false` immediately upon intersecting any solid rock (`sample < 0`).
   */
  public hasDirectLineOfSight(a: Vec3, b: Vec3, eyeOffsetY = 1.1): boolean {
    if (!isFiniteVec3(a) || !isFiniteVec3(b) || !Number.isFinite(eyeOffsetY)) {
      return false;
    }
    const ax = a.x;
    const ay = a.y + eyeOffsetY;
    const az = a.z;
    const bx = b.x;
    const by = b.y + eyeOffsetY;
    const bz = b.z;
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1e-5) {
      return this.sample(ax, ay, az) >= 0;
    }
    const step = 0.45 * this.dims.voxelSize;
    const steps = Math.max(1, Math.ceil(dist / step));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      if (this.sample(ax + dx * t, ay + dy * t, az + dz * t) < 0) {
        return false;
      }
    }
    return true;
  }

  /**
   * Smoothly subtract a sphere or capsule volume from the SDF within clamped interior bounds.
   * Records the carve op and returns deduplicated dirty chunk keys.
   */
  public applyCarve(op: CarveOp): string[] {
    if (
      !Number.isFinite(op.radius) ||
      op.radius <= 0 ||
      !isFiniteVec3(op.center)
    ) {
      return [];
    }

    const endPoint =
      op.shape === "capsule" && op.end && isFiniteVec3(op.end)
        ? { ...op.end }
        : undefined;

    const recorded: CarveOp = endPoint
      ? {
          center: { ...op.center },
          radius: op.radius,
          shape: op.shape,
          end: endPoint,
        }
      : {
          center: { ...op.center },
          radius: op.radius,
          shape: op.shape,
        };
    const { nx, ny, nz, voxelSize: vs } = this.dims;
    const pad = op.radius + vs * 2;
    const bx = endPoint ? endPoint.x : op.center.x;
    const by = endPoint ? endPoint.y : op.center.y;
    const bz = endPoint ? endPoint.z : op.center.z;

    const minX = Math.min(op.center.x, bx) - pad;
    const maxX = Math.max(op.center.x, bx) + pad;
    const minY = Math.min(op.center.y, by) - pad;
    const maxY = Math.max(op.center.y, by) + pad;
    const minZ = Math.min(op.center.z, bz) - pad;
    const maxZ = Math.max(op.center.z, bz) + pad;

    // Clamp strictly inside [1..nx-2, 1..ny-2, 1..nz-2] so boundary air shell stays intact
    const minIx = Math.max(1, Math.floor(minX / vs));
    const maxIx = Math.min(nx - 2, Math.ceil(maxX / vs));
    const minIy = Math.max(1, Math.floor(minY / vs));
    const maxIy = Math.min(ny - 2, Math.ceil(maxY / vs));
    const minIz = Math.max(1, Math.floor(minZ / vs));
    const maxIz = Math.min(nz - 2, Math.ceil(maxZ / vs));

    if (minIx > maxIx || minIy > maxIy || minIz > maxIz) {
      return [];
    }

    const isCapsule = op.shape === "capsule" && endPoint !== undefined;

    // Pre-scan the tight carve volume to verify at least one solid voxel (oldVal < 0) is carved.
    // Rejects open-air explosions inside grid bounds so air SDF gradients & carveLog stay unpolluted.
    const solidPad = op.radius;
    const sMinIx = Math.max(1, Math.floor((Math.min(op.center.x, bx) - solidPad) / vs));
    const sMaxIx = Math.min(nx - 2, Math.ceil((Math.max(op.center.x, bx) + solidPad) / vs));
    const sMinIy = Math.max(1, Math.floor((Math.min(op.center.y, by) - solidPad) / vs));
    const sMaxIy = Math.min(ny - 2, Math.ceil((Math.max(op.center.y, by) + solidPad) / vs));
    const sMinIz = Math.max(1, Math.floor((Math.min(op.center.z, bz) - solidPad) / vs));
    const sMaxIz = Math.min(nz - 2, Math.ceil((Math.max(op.center.z, bz) + solidPad) / vs));

    let touchedSolid = false;
    const radiusSq = op.radius * op.radius;
    outerSolidCheck: for (let iz = sMinIz; iz <= sMaxIz; iz++) {
      const wz = iz * vs;
      const dz = wz - op.center.z;
      for (let iy = sMinIy; iy <= sMaxIy; iy++) {
        const wy = iy * vs;
        const dy = wy - op.center.y;
        const rowBase = nx * (iy + ny * iz);
        for (let ix = sMinIx; ix <= sMaxIx; ix++) {
          const oldVal = this.values[ix + rowBase] ?? OUTSIDE_AIR_VALUE;
          if (oldVal >= 0) {
            continue;
          }
          const wx = ix * vs;
          if (isCapsule) {
            const dist = distToSegment3DScalars(
              wx,
              wy,
              wz,
              op.center.x,
              op.center.y,
              op.center.z,
              bx,
              by,
              bz,
            );
            if (dist < op.radius) {
              touchedSolid = true;
              break outerSolidCheck;
            }
          } else {
            const dx = wx - op.center.x;
            if (dx * dx + dy * dy + dz * dz < radiusSq) {
              touchedSolid = true;
              break outerSolidCheck;
            }
          }
        }
      }
    }

    if (!touchedSolid) {
      return [];
    }

    const dirtyChunks = new Set<string>();
    let modifiedAnyVoxel = false;

    for (let iz = minIz; iz <= maxIz; iz++) {
      const wz = iz * vs;
      for (let iy = minIy; iy <= maxIy; iy++) {
        const wy = iy * vs;
        const rowBase = nx * (iy + ny * iz);
        for (let ix = minIx; ix <= maxIx; ix++) {
          const wx = ix * vs;
          let dist: number;
          if (isCapsule) {
            dist = distToSegment3DScalars(
              wx,
              wy,
              wz,
              op.center.x,
              op.center.y,
              op.center.z,
              bx,
              by,
              bz,
            );
          } else {
            const dx = wx - op.center.x;
            const dy = wy - op.center.y;
            const dz = wz - op.center.z;
            dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          }
          const carvedVal = Math.fround(op.radius - dist);
          const idx = ix + rowBase;
          const oldVal = this.values[idx] ?? OUTSIDE_AIR_VALUE;
          if (carvedVal > oldVal) {
            this.values[idx] = carvedVal;
            modifiedAnyVoxel = true;
            this.markDirtyChunksForVoxel(ix, iy, iz, dirtyChunks);
          }
        }
      }
    }

    if (modifiedAnyVoxel) {
      this._carveRev += 1;
      this.carveLog.push(recorded);
      if (this.carveLog.length > 1 && recorded.shape === "sphere") {
        const compacted = compactCarveLog(this.carveLog);
        if (compacted.length < this.carveLog.length) {
          this.carveLog.length = 0;
          this.carveLog.push(...compacted);
        }
      }
    }

    return Array.from(dirtyChunks);
  }

  /** Erode outer island terrain beyond radiusFromCenter around world center for sudden-death ledge crumble. */
  public crumbleOuterRing(radiusFromCenter: number): string[] {
    if (!Number.isFinite(radiusFromCenter)) {
      return [];
    }
    const radius = Math.max(0, radiusFromCenter);
    const { nx, ny, nz, voxelSize: vs } = this.dims;
    const dirtyChunks = new Set<string>();

    for (let iz = 1; iz <= nz - 2; iz++) {
      const dz = iz * vs - this.centerZ;
      for (let iy = 1; iy <= ny - 2; iy++) {
        const rowBase = nx * (iy + ny * iz);
        for (let ix = 1; ix <= nx - 2; ix++) {
          const dx = ix * vs - this.centerX;
          const radial = Math.sqrt(dx * dx + dz * dz);
          const erodeVal = Math.fround(radial - radius);
          if (erodeVal <= -1.5) {
            continue;
          }
          const idx = ix + rowBase;
          const oldVal = this.values[idx] ?? OUTSIDE_AIR_VALUE;
          if (erodeVal > oldVal) {
            this.values[idx] = erodeVal;
            this.markDirtyChunksForVoxel(ix, iy, iz, dirtyChunks);
          }
        }
      }
    }

    if (dirtyChunks.size > 0) {
      this._carveRev += 1;
    }

    return Array.from(dirtyChunks);
  }

  /**
   * Scan top-down at (x, z) for the highest air-to-solid crossing and refine
   * with 4 binary search steps. Uses a fast direct voxel-layer bracket to skip
   * open-air trilinear samples while returning mathematically identical heights.
   * Returns null if the column is all air.
   */
  public getSurfaceY(x: number, z: number): number | null {
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      return null;
    }
    const { nx, ny, nz, voxelSize: vs } = this.dims;
    const maxX = (nx - 1) * vs;
    const maxZ = (nz - 1) * vs;
    if (x < 0 || x > maxX || z < 0 || z > maxZ) {
      return null;
    }

    const ix = Math.max(0, Math.min(nx - 2, Math.floor(x / vs)));
    const iz = Math.max(0, Math.min(nz - 2, Math.floor(z / vs)));
    const baseZ0 = ix + nx * ny * iz;
    const baseZ1 = baseZ0 + nx * ny;

    let firstNegIy = -1;
    for (let iy = ny - 2; iy >= 1; iy--) {
      const yOff = iy * nx;
      const v00 = this.values[baseZ0 + yOff] ?? OUTSIDE_AIR_VALUE;
      const v10 = this.values[baseZ0 + yOff + 1] ?? OUTSIDE_AIR_VALUE;
      const v01 = this.values[baseZ1 + yOff] ?? OUTSIDE_AIR_VALUE;
      const v11 = this.values[baseZ1 + yOff + 1] ?? OUTSIDE_AIR_VALUE;
      if (v00 < 0 || v10 < 0 || v01 < 0 || v11 < 0) {
        firstNegIy = iy;
        break;
      }
    }

    if (firstNegIy < 0) {
      return null;
    }

    const step = vs * 0.5;
    const maxY = (ny - 2) * vs;
    const minY = vs;
    const startY = Math.min(maxY, (firstNegIy + 1) * vs);

    let prevY = startY;
    let prevVal = this.sample(x, prevY, z);

    for (let y = startY - step; y >= minY; y -= step) {
      const currVal = this.sample(x, y, z);
      if (prevVal >= 0 && currVal < 0) {
        let lo = y;
        let hi = prevY;
        for (let iter = 0; iter < 4; iter++) {
          const mid = (lo + hi) * 0.5;
          if (this.sample(x, mid, z) < 0) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        return (lo + hi) * 0.5;
      }
      prevY = y;
      prevVal = currVal;
    }

    return null;
  }

  /**
   * Deterministically pick `count` well-separated walkable spawn points in the 4
   * sheltered quadrant basins (`>= 24m` apart on duel, `>= 52m` apart on grand),
   * guaranteeing `hasDirectLineOfSight(spawns[i], spawns[j], 1.1) === false` for
   * every pair among the primary 4 spawns.
   */
  public findSpawnPoints(count: number): Vec3[] {
    if (!Number.isFinite(count) || count <= 0) {
      return [];
    }
    const targetCount = Math.floor(count);
    const rng = createSeededRng(this.seed ^ 0x51a9c3);
    const isGrand = this.mapScale === "grand";
    const halfSpan = this.worldWidth * 0.44;
    const minSep = isGrand ? 54.5 : 24.5;
    const minBasinRadial = halfSpan * 0.55;
    const maxSafeRadial = isGrand ? 55.5 : 24.5;
    const maxBasinY = isGrand ? 21.0 : 12.2;
    const minBasinY = isGrand ? 11.0 : 7.0;
    const margin = isGrand ? 9.0 : 5.0;
    const step = isGrand ? 2.25 : 1.5;

    interface SpawnCandidate {
      pos: Vec3;
      quadrant: number;
      radial: number;
      inBasin: boolean;
      score: number;
    }

    const candidates: SpawnCandidate[] = [];

    for (let x = margin; x <= this.worldWidth - margin; x += step) {
      for (let z = margin; z <= this.worldDepth - margin; z += step) {
        const surfaceY = this.getSurfaceY(x, z);
        if (surfaceY === null || surfaceY < 4.0) {
          continue;
        }
        const normal = this.sampleNormal(x, surfaceY, z);
        if (normal.y < 0.65) {
          continue;
        }
        if (
          this.sample(x, surfaceY + 1.0, z) <= 0.1 ||
          this.sample(x, surfaceY + 2.0, z) <= 0.1 ||
          !this.isSolid(x, surfaceY - 1.5, z)
        ) {
          continue;
        }

        const footOff = isGrand ? 2.0 : 1.4;
        const stableFooting =
          this.isSolid(x + footOff, surfaceY - 1.0, z) &&
          this.isSolid(x - footOff, surfaceY - 1.0, z) &&
          this.isSolid(x, surfaceY - 1.0, z + footOff) &&
          this.isSolid(x, surfaceY - 1.0, z - footOff);

        const u = (x - this.centerX) / halfSpan;
        const v = (z - this.centerZ) / halfSpan;
        const radial = Math.hypot(x - this.centerX, z - this.centerZ);
        const quadrant =
          (x < this.centerX ? 0 : 1) + (z < this.centerZ ? 0 : 2);
        let inBasin: boolean;
        let distFromBasinIdeal: number;
        let heightCapForScore = maxBasinY;

        if (this.theme === "emerald_spire") {
          inBasin =
            Math.abs(u) >= 0.38 &&
            Math.abs(v) >= 0.38 &&
            radial >= minBasinRadial &&
            radial <= maxSafeRadial &&
            surfaceY >= minBasinY &&
            surfaceY <= maxBasinY;
          distFromBasinIdeal = Math.hypot(
            Math.abs(u) - 0.6,
            Math.abs(v) - 0.6,
          );
        } else if (this.theme === "canyon_arch") {
          const canyonMinY = this.worldHeight * 0.38;
          const canyonMaxY = this.worldHeight * 0.56;
          heightCapForScore = canyonMaxY;
          inBasin =
            Math.abs(u) >= 0.48 &&
            Math.abs(v) >= 0.42 &&
            radial >= halfSpan * 0.62 &&
            radial <= maxSafeRadial &&
            surfaceY >= canyonMinY &&
            surfaceY <= canyonMaxY;
          distFromBasinIdeal = Math.hypot(
            Math.abs(u) - 0.68,
            Math.abs(v) - 0.58,
          );
        } else if (this.theme === "twin_pillars") {
          const isUpperDeckQuad = quadrant === 0 || quadrant === 3;
          if (isUpperDeckQuad) {
            heightCapForScore = this.worldHeight * 0.66;
            inBasin =
              Math.abs(u) >= 0.32 &&
              Math.abs(u) <= 0.64 &&
              Math.abs(v) >= 0.14 &&
              Math.abs(v) <= 0.4 &&
              surfaceY >= this.worldHeight * 0.52 &&
              surfaceY <= this.worldHeight * 0.66;
            distFromBasinIdeal = Math.hypot(
              Math.abs(u) - 0.48,
              Math.abs(v) - 0.28,
            );
          } else {
            heightCapForScore = this.worldHeight * 0.3;
            inBasin =
              Math.abs(u) >= 0.48 &&
              Math.abs(v) >= 0.46 &&
              radial >= minBasinRadial &&
              radial <= maxSafeRadial &&
              surfaceY >= Math.max(4.2, this.worldHeight * 0.16) &&
              surfaceY <= this.worldHeight * 0.3;
            distFromBasinIdeal = Math.hypot(
              Math.abs(u) - 0.64,
              Math.abs(v) - 0.6,
            );
          }
        } else {
          // mountain_spine: 4 staggered cantilevered cliffside rib-terraces
          const spineMinY = this.worldHeight * 0.24;
          const spineMaxY = this.worldHeight * 0.48;
          heightCapForScore = spineMaxY;
          const isOuterRib = quadrant === 1 || quadrant === 2;
          const idealU = isOuterRib ? 0.64 : 0.52;
          const idealV = isOuterRib ? 0.46 : 0.5;
          inBasin =
            Math.abs(u) >= 0.36 &&
            Math.abs(v) >= 0.32 &&
            radial >= minBasinRadial &&
            radial <= maxSafeRadial &&
            surfaceY >= spineMinY &&
            surfaceY <= spineMaxY;
          distFromBasinIdeal = Math.hypot(
            Math.abs(u) - idealU,
            Math.abs(v) - idealV,
          );
        }

        // Prefer broad central flats inside each sheltered quadrant basin
        const basinCenterBonus = Math.max(0, 1.0 - distFromBasinIdeal * 2.2) * 8.0;
        const footingBonus = stableFooting ? 5.0 : 0.0;
        const score =
          (inBasin ? 30.0 : 0.0) +
          basinCenterBonus +
          normal.y * 4.0 +
          footingBonus +
          Math.min(surfaceY, heightCapForScore) * 0.35 +
          rng() * 0.35;

        candidates.push({
          pos: { x, y: surfaceY, z },
          quadrant,
          radial,
          inBasin,
          score,
        });
      }
    }

    if (candidates.length === 0) {
      return [];
    }

    candidates.sort((a, b) => b.score - a.score);

    const primaryTarget = Math.min(targetCount, 4);
    const basinPreferred = candidates.filter((c) => c.inBasin);
    const firstPool = basinPreferred.length > 0 ? basinPreferred : candidates;

    const runGreedyPrimary = (startCand: SpawnCandidate): Vec3[] => {
      const picked: Vec3[] = [{ ...startCand.pos }];
      const usedQuads = new Set<number>([startCand.quadrant]);

      while (picked.length < primaryTarget && picked.length < candidates.length) {
        let bestCandidate: SpawnCandidate | null = null;
        let bestMetric = -Infinity;

        const unusedQuadPool = candidates.filter(
          (c) => !usedQuads.has(c.quadrant),
        );
        const searchPool = unusedQuadPool.length > 0 ? unusedQuadPool : candidates;

        for (const cand of searchPool) {
          let minDist = Infinity;
          for (const existing of picked) {
            const d = Math.hypot(
              cand.pos.x - existing.x,
              cand.pos.y - existing.y,
              cand.pos.z - existing.z,
            );
            if (d < minDist) {
              minDist = d;
            }
          }
          if (minDist < 0.01) {
            continue;
          }
          const meetsSeparation = minDist >= minSep ? 120.0 : 0.0;
          const basinBonus = cand.inBasin ? 60.0 : 0.0;
          const safeInnerRing = cand.radial <= maxSafeRadial ? 25.0 : 0.0;
          const baseMetric =
            meetsSeparation +
            basinBonus +
            safeInnerRing +
            Math.min(minDist, minSep * 1.45) +
            cand.score * 0.35;
          // Exact lossless upper-bound prune: skip expensive LOS raycasts when even +500 cannot beat bestMetric
          if (baseMetric + 500.0 <= bestMetric) {
            continue;
          }
          let blocksAllLos = true;
          for (const existing of picked) {
            if (this.hasDirectLineOfSight(cand.pos, existing, 1.1)) {
              blocksAllLos = false;
              break;
            }
          }
          const metric = (blocksAllLos ? 500.0 : 0.0) + baseMetric;
          if (metric > bestMetric) {
            bestMetric = metric;
            bestCandidate = cand;
          }
        }

        if (!bestCandidate) {
          break;
        }
        picked.push({ ...bestCandidate.pos });
        usedQuads.add(bestCandidate.quadrant);
      }
      return picked;
    };

    const scorePrimarySet = (pts: readonly Vec3[]): number => {
      let minPair = Infinity;
      let losFailures = 0;
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          const a = pts[i];
          const b = pts[j];
          if (!a || !b) continue;
          const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
          if (d < minPair) minPair = d;
          if (this.hasDirectLineOfSight(a, b, 1.1)) {
            losFailures += 1;
          }
        }
      }
      const sepOk = pts.length < 2 || minPair >= minSep ? 1 : 0;
      return (losFailures === 0 ? 1000 : -losFailures * 500) + sepOk * 200 + Math.min(minPair, minSep * 1.5);
    };

    const first = firstPool[0];
    let selected: Vec3[] = first ? runGreedyPrimary(first) : [];

    // For non-emerald_spire distinct layouts, if greedy start missed any LOS/separation pair, try alternate quadrant starts
    if (this.theme !== "emerald_spire" && selected.length >= 2) {
      let bestSetScore = scorePrimarySet(selected);
      if (bestSetScore < 1200) {
        for (let q = 0; q < 4; q++) {
          const altStart = firstPool.find((c) => c.quadrant === q);
          if (!altStart || altStart === first) continue;
          const altSelected = runGreedyPrimary(altStart);
          const altScore = scorePrimarySet(altSelected);
          if (altScore > bestSetScore) {
            bestSetScore = altScore;
            selected = altSelected;
            if (bestSetScore >= 1200) break;
          }
        }
      }
    }

    // Extra points beyond 4 (Evo Pod drop zones including central high-ground spires & arches)
    while (selected.length < targetCount && selected.length < candidates.length) {
      let bestCandidate: SpawnCandidate | null = null;
      let bestMetric = -Infinity;

      for (const cand of candidates) {
        let minDist = Infinity;
        for (const existing of selected) {
          const d = Math.hypot(
            cand.pos.x - existing.x,
            cand.pos.y - existing.y,
            cand.pos.z - existing.z,
          );
          if (d < minDist) {
            minDist = d;
          }
        }
        if (minDist < 0.01) {
          continue;
        }
        const metric = minDist + cand.pos.y * 0.55 + cand.score * 0.1;
        if (metric > bestMetric) {
          bestMetric = metric;
          bestCandidate = cand;
        }
      }

      if (!bestCandidate) {
        break;
      }
      selected.push({ ...bestCandidate.pos });
    }

    return selected;
  }

  /**
   * Scan the current SDF density grid to find the tallest remaining solid surface height (in meters).
   * Used by Round 5's Stage 2 Ocean Deluge to guarantee water submerges every surviving peak.
   */
  public getHighestSolidY(): number {
    const { nx, ny, nz, voxelSize: vs } = this.dims;
    let highest = 0;

    for (let iy = ny - 2; iy >= 1; iy--) {
      let foundAtLayer = false;
      for (let iz = 1; iz < nz - 1; iz++) {
        const rowBase = nx * (iy + ny * iz);
        for (let ix = 1; ix < nx - 1; ix++) {
          const v = this.values[ix + rowBase] ?? OUTSIDE_AIR_VALUE;
          if (v < 0) {
            foundAtLayer = true;
            const above = this.values[ix + nx * (iy + 1 + ny * iz)] ?? OUTSIDE_AIR_VALUE;
            const denom = above - v;
            const frac = denom > 1e-6 ? Math.max(0, Math.min(1, -v / denom)) : 0;
            const y = (iy + frac) * vs;
            if (y > highest) {
              highest = y;
            }
          }
        }
      }
      if (foundAtLayer) {
        return Number(highest.toFixed(4));
      }
    }

    return 0;
  }

  /**
   * Find dry spawn points across a persistently carved multi-round island.
   * Starts with standard `findSpawnPoints(count)` above `waterLevel + 0.8`,
   * then progressively relaxes slope/clearance (`normal.y >= 0.35`), then picks
   * highest remaining solid terrain above `waterLevel + 0.3`, with an emergency fallback.
   */
  public findPersistentRoundSpawnPoints(
    count: number,
    waterLevel: number,
  ): Vec3[] {
    const targetCount = Math.max(0, Math.floor(count));
    if (targetCount === 0) {
      return [];
    }

    const selected: Vec3[] = this.findSpawnPoints(targetCount).filter(
      (pt) => pt.y > waterLevel + 0.8,
    );
    if (selected.length >= targetCount) {
      return selected.slice(0, targetCount);
    }

    const isGrand = this.mapScale === "grand";
    const margin = isGrand ? 6.0 : 3.5;
    const step = isGrand ? 2.6 : 1.5;

    const appendMaximallySeparated = (pool: readonly Vec3[], minDistFloor: number): void => {
      while (selected.length < targetCount && pool.length > 0) {
        let best: Vec3 | null = null;
        let bestScore = -Infinity;
        for (const cand of pool) {
          let minDist = Infinity;
          for (const existing of selected) {
            const d = Math.hypot(
              cand.x - existing.x,
              cand.y - existing.y,
              cand.z - existing.z,
            );
            if (d < minDist) {
              minDist = d;
            }
          }
          if (selected.length > 0 && minDist < minDistFloor) {
            continue;
          }
          const score =
            (selected.length === 0 ? 0 : Math.min(minDist, isGrand ? 40.0 : 20.0)) +
            cand.y * 0.45;
          if (score > bestScore) {
            bestScore = score;
            best = cand;
          }
        }
        if (!best) {
          break;
        }
        selected.push({ ...best });
      }
    };

    // Pass 2: progressively relaxed slope (normal.y >= 0.35) & clearance above waterLevel + 0.8
    const relaxedCandidates: Vec3[] = [];
    for (let x = margin; x <= this.worldWidth - margin; x += step) {
      for (let z = margin; z <= this.worldDepth - margin; z += step) {
        const surfaceY = this.getSurfaceY(x, z);
        if (surfaceY === null || surfaceY <= waterLevel + 0.8) {
          continue;
        }
        const normal = this.sampleNormal(x, surfaceY, z);
        if (normal.y < 0.35) {
          continue;
        }
        if (this.sample(x, surfaceY + 0.9, z) <= 0) {
          continue;
        }
        relaxedCandidates.push({ x, y: surfaceY, z });
      }
    }
    appendMaximallySeparated(relaxedCandidates, 1.4);

    // Pass 3: highest remaining solid voxels above waterLevel + 0.3
    if (selected.length < targetCount) {
      const solidFallback: Vec3[] = [];
      for (let x = margin; x <= this.worldWidth - margin; x += step) {
        for (let z = margin; z <= this.worldDepth - margin; z += step) {
          const surfaceY = this.getSurfaceY(x, z);
          if (surfaceY === null || surfaceY <= waterLevel + 0.3) {
            continue;
          }
          solidFallback.push({ x, y: surfaceY, z });
        }
      }
      solidFallback.sort((a, b) => b.y - a.y);
      appendMaximallySeparated(solidFallback, 1.0);
      // If still short due to tight remaining rock pillar, allow closer placement
      if (selected.length < targetCount) {
        appendMaximallySeparated(solidFallback, 0.2);
      }
    }

    // Pass 4: absolute emergency fallback if entire island was somehow vaporized
    while (selected.length < targetCount) {
      const idx = selected.length;
      const offset = idx === 0 ? 0 : (idx % 2 === 0 ? 1 : -1) * Math.ceil(idx / 2) * 1.2;
      selected.push({
        x: this.centerX + offset,
        y: waterLevel + 2.0,
        z: this.centerZ,
      });
    }

    return selected.slice(0, targetCount);
  }

  /**
   * Fast deterministic dry-surface probe sampler with minimum spacing and zero LOS raymarching.
   * Ideal for frequent mid-match Evo Pod air-drops and Water Rescue Parachute landings.
   */
  public findDrySurfacePoints(
    count: number,
    waterLevel: number,
    minSpacing?: number,
    salt = 0,
  ): Vec3[] {
    const targetCount = Math.max(0, Math.floor(count));
    if (targetCount === 0) {
      return [];
    }

    const isGrand = this.mapScale === "grand";
    const margin = isGrand ? 8.0 : 4.5;
    const spacing =
      minSpacing !== undefined && Number.isFinite(minSpacing) && minSpacing > 0
        ? minSpacing
        : isGrand
          ? 8.5
          : 4.5;
    const spacingSq = spacing * spacing;
    const spanX = Math.max(1.0, this.worldWidth - margin * 2);
    const spanZ = Math.max(1.0, this.worldDepth - margin * 2);
    const rng = createSeededRng((this.seed ^ 0x4b7d21 ^ (salt | 0)) >>> 0);
    const picked: Vec3[] = [];
    const tmpNormal: Vec3 = { x: 0, y: 1, z: 0 };

    const isFarEnough = (x: number, y: number, z: number, minDistSq: number): boolean => {
      for (const existing of picked) {
        const dx = x - existing.x;
        const dy = y - existing.y;
        const dz = z - existing.z;
        if (dx * dx + dy * dy + dz * dz < minDistSq) {
          return false;
        }
      }
      return true;
    };

    // Pass 1: Fast seeded random surface probes
    const maxProbes = Math.max(64, targetCount * 24);
    for (let i = 0; i < maxProbes && picked.length < targetCount; i++) {
      const x = margin + rng() * spanX;
      const z = margin + rng() * spanZ;
      const surfaceY = this.getSurfaceY(x, z);
      if (surfaceY === null || surfaceY <= waterLevel + 0.85) {
        continue;
      }
      this.sampleNormalInto(x, surfaceY, z, tmpNormal);
      if (tmpNormal.y < 0.45) {
        continue;
      }
      if (
        this.sample(x, surfaceY + 0.9, z) <= 0.05 ||
        !this.isSolid(x, surfaceY - 1.0, z)
      ) {
        continue;
      }
      if (!isFarEnough(x, surfaceY, z, spacingSq)) {
        continue;
      }
      picked.push({ x, y: surfaceY, z });
    }

    if (picked.length >= targetCount) {
      return picked;
    }

    // Pass 2: Coarse deterministic grid sweep for heavily carved islands
    const step = isGrand ? 5.25 : 3.0;
    const relaxedSpacingSq = Math.min(spacingSq * 0.25, 4.0);
    for (let x = margin; x <= this.worldWidth - margin && picked.length < targetCount; x += step) {
      for (let z = margin; z <= this.worldDepth - margin && picked.length < targetCount; z += step) {
        const surfaceY = this.getSurfaceY(x, z);
        if (surfaceY === null || surfaceY <= waterLevel + 0.4) {
          continue;
        }
        this.sampleNormalInto(x, surfaceY, z, tmpNormal);
        if (tmpNormal.y < 0.35 || this.sample(x, surfaceY + 0.8, z) <= 0) {
          continue;
        }
        if (!isFarEnough(x, surfaceY, z, relaxedSpacingSq)) {
          continue;
        }
        picked.push({ x, y: surfaceY, z });
      }
    }

    // Pass 3: Any remaining solid surface above waterLevel + 0.25
    if (picked.length < targetCount) {
      for (let x = margin; x <= this.worldWidth - margin && picked.length < targetCount; x += step) {
        for (let z = margin; z <= this.worldDepth - margin && picked.length < targetCount; z += step) {
          const surfaceY = this.getSurfaceY(x, z);
          if (surfaceY === null || surfaceY <= waterLevel + 0.25) {
            continue;
          }
          if (!isFarEnough(x, surfaceY, z, 0.25)) {
            continue;
          }
          picked.push({ x, y: surfaceY, z });
        }
      }
    }

    return picked;
  }

  /**
   * Deterministically place 8-10 interactive hazards on Duel (60m) and 14-18 hazards
   * on Grand (144m) across all 4 types (blast_barrel, spark_mine, steam_geyser, thorn_patch),
   * tucking Blast Barrels near destructible wall seams and Spark Mines in narrow passes.
   */
  public findHazardPoints(spawnPoints: readonly Vec3[]): HazardPlacement[] {
    const rng = createSeededRng(this.seed ^ 0x7c3e91);
    const isGrand = this.mapScale === "grand";
    const halfSpan = this.worldWidth * 0.44;
    const margin = isGrand ? 10.0 : 5.5;
    const step = isGrand ? 2.6 : 1.5;
    const spawnClearance = isGrand ? 5.2 : 4.2;
    const maxRadial = isGrand ? 61.5 : 25.5;

    interface HazardCandidate {
      pos: Vec3;
      radial: number;
      isWallSeam: boolean;
      isPassMine: boolean;
      isValleyLaunch: boolean;
      isShortcut: boolean;
      barrelPadOk: boolean;
      minePadOk: boolean;
      thornPadOk: boolean;
      jitter: number;
    }

    const candidates: HazardCandidate[] = [];
    const probeDist = isGrand ? 3.8 : 2.4;
    const bridgeSpans = this.findBridgeSpans(spawnPoints);
    const isClearOfBridges = (x: number, z: number): boolean => {
      for (const b of bridgeSpans) {
        const endpointClear = isGrand ? 4.4 : 3.8;
        if (
          Math.hypot(x - b.start.x, z - b.start.z) < endpointClear ||
          Math.hypot(x - b.end.x, z - b.end.z) < endpointClear
        ) {
          return false;
        }
        const dx = b.end.x - b.start.x;
        const dz = b.end.z - b.start.z;
        const lenSq = dx * dx + dz * dz;
        const t =
          lenSq > 1e-6
            ? Math.max(0, Math.min(1, ((x - b.start.x) * dx + (z - b.start.z) * dz) / lenSq))
            : 0;
        const cx = b.start.x + dx * t;
        const cz = b.start.z + dz * t;
        const segClear = Math.max(isGrand ? 3.6 : 3.0, b.width * 0.5 + 1.9);
        if (Math.hypot(x - cx, z - cz) < segClear) {
          return false;
        }
      }
      return true;
    };

    for (let x = margin; x <= this.worldWidth - margin; x += step) {
      for (let z = margin; z <= this.worldDepth - margin; z += step) {
        const surfaceY = this.getSurfaceY(x, z);
        if (surfaceY === null || surfaceY < 2.25) {
          continue;
        }
        const normal = this.sampleNormal(x, surfaceY, z);
        if (normal.y < 0.65) {
          continue;
        }
        if (
          this.sample(x, surfaceY + 1.0, z) <= 0.1 ||
          this.sample(x, surfaceY + 2.0, z) <= 0.1 ||
          !this.isSolid(x, surfaceY - 1.0, z)
        ) {
          continue;
        }

        let tooCloseToSpawn = false;
        for (const sp of spawnPoints) {
          if (Math.hypot(x - sp.x, surfaceY - sp.y, z - sp.z) < spawnClearance) {
            tooCloseToSpawn = true;
            break;
          }
        }
        if (tooCloseToSpawn) {
          continue;
        }

        const radial = Math.hypot(x - this.centerX, z - this.centerZ);
        if (radial > maxRadial) {
          continue;
        }

        let hasNearbyDrop = false;
        let hasNearbyHighCliff = false;
        const probes: ReadonlyArray<readonly [number, number]> = [
          [probeDist, 0],
          [-probeDist, 0],
          [0, probeDist],
          [0, -probeDist],
        ];
        for (const [dx, dz] of probes) {
          const ny = this.getSurfaceY(x + dx, z + dz);
          if (ny === null || ny <= surfaceY - 2.2) {
            hasNearbyDrop = true;
          }
          if (ny !== null && ny >= surfaceY + 2.6) {
            hasNearbyHighCliff = true;
          }
        }

        let clearSky = true;
        const skyLimit = isGrand ? 14.0 : 9.0;
        for (let h = 2.5; h <= skyLimit; h += 1.8) {
          if (this.isSolid(x, surfaceY + h, z)) {
            clearSky = false;
            break;
          }
        }

        const u = Math.abs((x - this.centerX) / halfSpan);
        const v = Math.abs((z - this.centerZ) / halfSpan);
        const nearAxisWall = Math.min(u, v) <= 0.28;
        const hasOpenFlank =
          this.sample(x + 1.8, surfaceY + 0.8, z) > 0.05 &&
          this.sample(x - 1.8, surfaceY + 0.8, z) > 0.05 &&
          this.sample(x, surfaceY + 0.8, z + 1.8) > 0.05 &&
          this.sample(x, surfaceY + 0.8, z - 1.8) > 0.05;
        const centerNormalY = this.sampleNormal(x, surfaceY, z).y;
        const hasFlatHazardFooting = (r: number, maxDrop: number, minNY: number): boolean => {
          for (const [ox, oz] of [
            [r, 0],
            [-r, 0],
            [0, r],
            [0, -r],
          ] as const) {
            const ny = this.getSurfaceY(x + ox, z + oz);
            if (ny === null || Math.abs(ny - surfaceY) > maxDrop) return false;
            if (this.sampleNormal(x + ox, ny, z + oz).y < minNY) return false;
          }
          return true;
        };

        const hasFlatThornFooting = (r: number, maxDrop: number, minNY: number): boolean => {
          const d = r * Math.SQRT1_2;
          for (const [ox, oz] of [
            [r, 0],
            [-r, 0],
            [0, r],
            [0, -r],
            [d, d],
            [-d, d],
            [d, -d],
            [-d, -d],
          ] as const) {
            const ny = this.getSurfaceY(x + ox, z + oz);
            if (ny === null || Math.abs(ny - surfaceY) > maxDrop) return false;
            if (this.sampleNormal(x + ox, ny, z + oz).y < minNY) return false;
          }
          return true;
        };

        const barrelPadOk =
          this.theme === "mountain_spine"
            ? centerNormalY >= 0.78 && hasFlatThornFooting(1.0, 0.48, 0.66)
            : centerNormalY >= 0.74 && hasFlatHazardFooting(0.85, 0.6, 0.6);
        const minePadOk =
          centerNormalY >= 0.74 && hasFlatHazardFooting(1.25, 0.65, 0.62);
        const thornPadOk =
          centerNormalY >= 0.78 &&
          (this.theme !== "mountain_spine" || surfaceY <= this.worldHeight * 0.54) &&
          hasFlatThornFooting(0.95, 0.4, 0.7) &&
          hasFlatThornFooting(1.55, 0.48, 0.68);

        const isWallSeam =
          hasOpenFlank &&
          surfaceY >= 3.8 &&
          barrelPadOk &&
          (nearAxisWall || hasNearbyHighCliff || hasNearbyDrop);
        const isPassMine =
          surfaceY >= 3.0 &&
          minePadOk &&
          (nearAxisWall || (radial >= halfSpan * 0.2 && radial <= halfSpan * 0.85));
        const isValleyLaunch =
          clearSky &&
          surfaceY >= 2.25 &&
          surfaceY <= (isGrand ? 18.0 : 11.2) &&
          (hasNearbyHighCliff || surfaceY <= (isGrand ? 15.0 : 8.8));
        const isShortcut =
          surfaceY >= 3.0 &&
          thornPadOk &&
          radial >= halfSpan * 0.22 &&
          radial <= halfSpan * 0.9;

        candidates.push({
          pos: { x, y: surfaceY, z },
          radial,
          isWallSeam,
          isPassMine,
          isValleyLaunch,
          isShortcut,
          barrelPadOk,
          minePadOk,
          thornPadOk,
          jitter: rng(),
        });
      }
    }

    const safeCandidates = candidates.filter((c) => isClearOfBridges(c.pos.x, c.pos.z));
    if (safeCandidates.length === 0) {
      return [];
    }

    const placed: HazardPlacement[] = [];

    const farEnough = (pos: Vec3, minDist: number): boolean => {
      for (const h of placed) {
        const d = Math.hypot(
          pos.x - h.position.x,
          pos.y - h.position.y,
          pos.z - h.position.z,
        );
        if (d < minDist) {
          return false;
        }
      }
      return true;
    };

    const pickFromPool = (
      pool: HazardCandidate[],
      type: HazardType,
      radius: number,
      count: number,
      minSpacing: number,
      preserveOrder = false,
    ): void => {
      const sorted = preserveOrder
        ? pool
        : [...pool].sort((a, b) => b.jitter - a.jitter);
      let added = 0;
      for (const cand of sorted) {
        if (added >= count) break;
        if (!farEnough(cand.pos, minSpacing)) continue;
        placed.push({ type, position: { ...cand.pos }, radius });
        added += 1;
      }
      if (added < count) {
        const fallback = [...safeCandidates].sort((a, b) => b.jitter - a.jitter);
        for (const cand of fallback) {
          if (added >= count) break;
          if (type === "blast_barrel" && this.theme === "mountain_spine" && !cand.barrelPadOk) continue;
          if (type === "thorn_patch" && !cand.thornPadOk) continue;
          if (!farEnough(cand.pos, Math.max(3.6, minSpacing * 0.6))) continue;
          placed.push({ type, position: { ...cand.pos }, radius });
          added += 1;
        }
      }
    };

    const spacingMult = isGrand ? 1.55 : 1.0;
    const biomeSpec = getBiomeMapSpec(this.theme);
    const targetBarrels = isGrand
      ? biomeSpec.barrelQuotaGrand
      : biomeSpec.barrelQuotaDuel;
    const targetMines = isGrand
      ? biomeSpec.mineQuotaGrand
      : biomeSpec.mineQuotaDuel;
    const maxTotalHazards = isGrand ? 18 : 10;
    const targetGeysers = isGrand ? 4 : 2;
    const targetThorns = Math.max(
      1,
      Math.min(isGrand ? 3 : 2, maxTotalHazards - targetBarrels - targetMines - targetGeysers),
    );

    const isFlatBarrelPad = (cand: HazardCandidate): boolean => {
      const n = this.sampleNormal(cand.pos.x, cand.pos.y, cand.pos.z);
      if (n.y < 0.78) return false;
      if (this.theme === "mountain_spine" && !cand.barrelPadOk) {
        return false;
      }
      const pOff = isGrand ? 1.1 : 0.85;
      for (const [ox, oz] of [
        [pOff, 0],
        [-pOff, 0],
        [0, pOff],
        [0, -pOff],
      ] as const) {
        const sy = this.getSurfaceY(cand.pos.x + ox, cand.pos.z + oz);
        if (sy === null || Math.abs(sy - cand.pos.y) > 0.55) {
          return false;
        }
      }
      return true;
    };

    const flatBarrelCandidates = safeCandidates.filter(isFlatBarrelPad);
    const barrelSource =
      flatBarrelCandidates.length >= targetBarrels
        ? flatBarrelCandidates
        : safeCandidates;

    // 1. Blast Barrels (radius 1.4): guarantee 1 volatile barrel near each theme's 4 signature chokepoints
    //    (emerald_spire keeps exact 4 destructible gate seams unchanged)
    const gateSeamAnchors: ReadonlyArray<readonly [number, number]> =
      this.theme === "emerald_spire"
        ? [
            [this.centerX, this.centerZ - 0.58 * halfSpan],
            [this.centerX, this.centerZ + 0.58 * halfSpan],
            [this.centerX - 0.58 * halfSpan, this.centerZ],
            [this.centerX + 0.58 * halfSpan, this.centerZ],
          ]
        : this.theme === "canyon_arch"
          ? [
              [this.centerX - 0.42 * halfSpan, this.centerZ - 0.38 * halfSpan],
              [this.centerX + 0.32 * halfSpan, this.centerZ - 0.38 * halfSpan],
              [this.centerX - 0.32 * halfSpan, this.centerZ + 0.38 * halfSpan],
              [this.centerX + 0.42 * halfSpan, this.centerZ + 0.38 * halfSpan],
            ]
          : this.theme === "twin_pillars"
            ? [
                [this.centerX - 0.28 * halfSpan, this.centerZ - 0.04 * halfSpan],
                [this.centerX + 0.28 * halfSpan, this.centerZ + 0.04 * halfSpan],
                [this.centerX + 0.56 * halfSpan, this.centerZ - 0.38 * halfSpan],
                [this.centerX - 0.56 * halfSpan, this.centerZ + 0.38 * halfSpan],
              ]
            : [
                // mountain_spine: central rib-tunnel mouths & curved flank ridge necks
                [this.centerX - 0.28 * halfSpan, this.centerZ - 0.24 * halfSpan],
                [this.centerX + 0.28 * halfSpan, this.centerZ + 0.24 * halfSpan],
                [this.centerX - 0.56 * halfSpan, this.centerZ - 0.02 * halfSpan],
                [this.centerX + 0.56 * halfSpan, this.centerZ + 0.02 * halfSpan],
              ];
    for (const [gx, gz] of gateSeamAnchors) {
      let bestGateCand: HazardCandidate | null = null;
      let bestGateScore = Infinity;
      for (const cand of barrelSource) {
        if (!farEnough(cand.pos, isGrand ? 5.0 : 3.6)) continue;
        const dSeam = Math.hypot(cand.pos.x - gx, cand.pos.z - gz);
        const score = dSeam - (cand.isWallSeam ? 1.2 : 0);
        if (score < bestGateScore) {
          bestGateScore = score;
          bestGateCand = cand;
        }
      }
      if (!bestGateCand && barrelSource !== safeCandidates) {
        for (const cand of safeCandidates) {
          if (!farEnough(cand.pos, isGrand ? 5.0 : 3.6)) continue;
          const dSeam = Math.hypot(cand.pos.x - gx, cand.pos.z - gz);
          const score = dSeam - (cand.isWallSeam ? 1.2 : 0);
          if (score < bestGateScore) {
            bestGateScore = score;
            bestGateCand = cand;
          }
        }
      }
      if (bestGateCand) {
        placed.push({
          type: "blast_barrel",
          position: { ...bestGateCand.pos },
          radius: 1.4,
        });
      }
    }

    // Add biome-specific chain-detonation partner barrels (e.g., Canyon Arch extra barrel chains)
    const barrelPool = barrelSource.filter((c) => c.isWallSeam);
    const jitterSortedCandidates = [...barrelSource].sort(
      (a, b) => b.jitter - a.jitter,
    );
    const partnerCount = Math.max(0, targetBarrels - placed.length);
    const primaryBarrels = placed.filter((h) => h.type === "blast_barrel");
    for (let pIdx = 0; pIdx < partnerCount; pIdx++) {
      const anchorBarrel = primaryBarrels[pIdx % Math.max(1, primaryBarrels.length)];
      if (!anchorBarrel) {
        pickFromPool(barrelPool, "blast_barrel", 1.4, 1, 4.5 * spacingMult);
        continue;
      }
      const partner = jitterSortedCandidates.find((c) => {
        const dAnchor = Math.hypot(
          c.pos.x - anchorBarrel.position.x,
          c.pos.y - anchorBarrel.position.y,
          c.pos.z - anchorBarrel.position.z,
        );
        if (dAnchor < 3.0 || dAnchor > 4.4) return false;
        return placed.every((other) => {
          if (other === anchorBarrel) return true;
          return (
            Math.hypot(
              c.pos.x - other.position.x,
              c.pos.y - other.position.y,
              c.pos.z - other.position.z,
            ) >= 4.2
          );
        });
      });
      if (partner) {
        placed.push({
          type: "blast_barrel",
          position: { ...partner.pos },
          radius: 1.4,
        });
      } else {
        pickFromPool(barrelPool, "blast_barrel", 1.4, 1, 4.5 * spacingMult);
      }
    }

    // 2. Spark Mines (radius 2.4) guarding narrow passes & dividing-wall approaches
    const minePool = safeCandidates.filter((c) => c.isPassMine);
    pickFromPool(
      minePool,
      "spark_mine",
      2.4,
      targetMines,
      6.4 * spacingMult,
    );

    // 3. Thermal Steam Geysers (radius 1.7) in valleys & beside tall walls for vertical flanking
    const geyserPool = safeCandidates
      .filter((c) => c.isValleyLaunch)
      .sort((a, b) => a.pos.y - b.pos.y + (b.jitter - a.jitter) * 3.0);
    pickFromPool(
      geyserPool,
      "steam_geyser",
      1.7,
      targetGeysers,
      6.2 * spacingMult,
      true,
    );

    // 4. Bramble Thorn Patches (radius 1.9) in canyon shortcuts & flanking routes
    const thornPool = safeCandidates.filter((c) => c.isShortcut);
    pickFromPool(
      thornPool,
      "thorn_patch",
      1.9,
      targetThorns,
      5.8 * spacingMult,
    );

    return placed.slice(0, maxTotalHazards);
  }

  /**
   * Deterministically find 1-2 walkable destructible rope-bridge spans on Duel (60m)
   * or 2-3 spans on Grand (144m), each firmly anchored on solid opposing cliff rims
   * across a real chasm drop and guaranteed clear of spawn points.
   */
  public findBridgeSpans(
    spawns: readonly Vec3[] = [],
  ): DestructibleBridgeState[] {
    const isGrand = this.mapScale === "grand";
    const halfSpan = this.worldWidth * 0.44;
    const targetCount = isGrand ? 3 : 2;
    const minSpan = isGrand ? 8.5 : 5.2;
    const maxSpan = isGrand ? 36.0 : 21.0;
    const maxDeltaY = isGrand ? 6.0 : 4.2;
    const spawnClearance = isGrand ? 4.2 : 3.0;
    const bridgeWidth = isGrand ? 3.0 : 2.2;
    const minBridgeSep = isGrand ? 11.0 : 7.0;
    const margin = isGrand ? 6.0 : 3.5;

    const wx = (u: number): number => this.centerX + u * halfSpan;
    const wz = (v: number): number => this.centerZ + v * halfSpan;

    const clearOfSpawns = (pt: Vec3): boolean => {
      for (const sp of spawns) {
        if (Math.hypot(pt.x - sp.x, pt.y - sp.y, pt.z - sp.z) < spawnClearance) {
          return false;
        }
      }
      return true;
    };

    const hasBridgeAnchorFooting = (ax: number, sy: number, az: number): boolean => {
      if (sy < 3.5 || !this.isSolid(ax, sy - 0.85, az)) return false;
      if (
        this.theme === "mountain_spine" &&
        sy > this.worldHeight * 0.62 &&
        Math.hypot(ax - this.centerX, az - this.centerZ) < (isGrand ? 11.0 : 5.5)
      ) {
        return false;
      }
      if (this.sampleNormal(ax, sy, az).y < 0.64) return false;
      const fR = 0.95;
      let solidCount = 0;
      for (const [fx, fz] of [
        [fR, 0],
        [-fR, 0],
        [0, fR],
        [0, -fR],
      ] as const) {
        const px = ax + fx;
        const pz = az + fz;
        const fsy = this.getSurfaceY(px, pz);
        if (
          fsy !== null &&
          Math.abs(fsy - sy) <= 0.78 &&
          this.isSolid(px, sy - 0.85, pz) &&
          this.sampleNormal(px, fsy, pz).y >= 0.6
        ) {
          solidCount += 1;
        }
      }
      return solidCount >= 3;
    };

    const refineAnchor = (targetX: number, targetZ: number): Vec3 | null => {
      const searchStep = isGrand ? 2.0 : 1.25;
      let best: Vec3 | null = null;
      let bestScore = -Infinity;
      for (let ox = -2; ox <= 2; ox++) {
        for (let oz = -2; oz <= 2; oz++) {
          const x = targetX + ox * searchStep;
          const z = targetZ + oz * searchStep;
          if (
            x < margin ||
            x > this.worldWidth - margin ||
            z < margin ||
            z > this.worldDepth - margin
          ) {
            continue;
          }
          const sy = this.getSurfaceY(x, z);
          if (sy === null || sy < 3.5) continue;
          if (
            this.sample(x, sy + 1.1, z) <= 0.05 ||
            this.sample(x, sy + 2.0, z) <= 0.05
          ) {
            continue;
          }
          if (!hasBridgeAnchorFooting(x, sy, z)) continue;
          const n = this.sampleNormal(x, sy, z);
          const pt: Vec3 = { x, y: sy, z };
          if (!clearOfSpawns(pt)) continue;
          const distPenalty = Math.hypot(ox, oz) * 0.65;
          const score = n.y * 4.0 + sy * 0.15 - distPenalty;
          if (score > bestScore) {
            bestScore = score;
            best = pt;
          }
        }
      }
      return best;
    };

    const pointToSegDistSq2D = (
      px: number,
      pz: number,
      ax: number,
      az: number,
      bx: number,
      bz: number,
    ): number => {
      const abx = bx - ax;
      const abz = bz - az;
      const lenSq = abx * abx + abz * abz;
      if (lenSq <= 1e-9) {
        return (px - ax) * (px - ax) + (pz - az) * (pz - az);
      }
      const t = Math.max(
        0,
        Math.min(1, ((px - ax) * abx + (pz - az) * abz) / lenSq),
      );
      const cx = ax + abx * t;
      const cz = az + abz * t;
      return (px - cx) * (px - cx) + (pz - cz) * (pz - cz);
    };

    const segmentDistance2D = (
      ax: number,
      az: number,
      bx: number,
      bz: number,
      cx: number,
      cz: number,
      dx: number,
      dz: number,
    ): number => {
      const orient = (
        ox: number,
        oz: number,
        px: number,
        pz: number,
        qx: number,
        qz: number,
      ): number => (px - ox) * (qz - oz) - (pz - oz) * (qx - ox);
      const onSeg = (
        sx: number,
        sz: number,
        ex: number,
        ez: number,
        qx: number,
        qz: number,
      ): boolean =>
        qx >= Math.min(sx, ex) - 1e-6 &&
        qx <= Math.max(sx, ex) + 1e-6 &&
        qz >= Math.min(sz, ez) - 1e-6 &&
        qz <= Math.max(sz, ez) + 1e-6;
      const o1 = orient(ax, az, bx, bz, cx, cz);
      const o2 = orient(ax, az, bx, bz, dx, dz);
      const o3 = orient(cx, cz, dx, dz, ax, az);
      const o4 = orient(cx, cz, dx, dz, bx, bz);
      if ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) {
        if ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0)) {
          return 0;
        }
      }
      if (Math.abs(o1) <= 1e-6 && onSeg(ax, az, bx, bz, cx, cz)) return 0;
      if (Math.abs(o2) <= 1e-6 && onSeg(ax, az, bx, bz, dx, dz)) return 0;
      if (Math.abs(o3) <= 1e-6 && onSeg(cx, cz, dx, dz, ax, az)) return 0;
      if (Math.abs(o4) <= 1e-6 && onSeg(cx, cz, dx, dz, bx, bz)) return 0;
      return Math.sqrt(
        Math.min(
          pointToSegDistSq2D(ax, az, cx, cz, dx, dz),
          pointToSegDistSq2D(bx, bz, cx, cz, dx, dz),
          pointToSegDistSq2D(cx, cz, ax, az, bx, bz),
          pointToSegDistSq2D(dx, dz, ax, az, bx, bz),
        ),
      );
    };

    const bridges: DestructibleBridgeState[] = [];

    const tryAddBridge = (
      a: Vec3,
      b: Vec3,
      requireStrictChasm: boolean,
    ): boolean => {
      const horizSpan = Math.hypot(b.x - a.x, b.z - a.z);
      if (horizSpan < minSpan || horizSpan > maxSpan) {
        return false;
      }
      if (Math.abs(a.y - b.y) > maxDeltaY) {
        return false;
      }

      const midX = (a.x + b.x) * 0.5;
      const midZ = (a.z + b.z) * 0.5;
      const perpX = -(b.z - a.z) / horizSpan;
      const perpZ = (b.x - a.x) / horizSpan;
      const latOff = bridgeWidth * 0.4;
      const maxSag = Math.min(0.85, horizSpan * 0.045);

      // Full-span deck & lateral-edge clearance check so bridges never burrow through turf or walls
      const spanFracs = [0.14, 0.2, 0.28, 0.38, 0.5, 0.62, 0.72, 0.8, 0.86] as const;
      for (const frac of spanFracs) {
        const px = a.x + (b.x - a.x) * frac;
        const py = a.y + (b.y - a.y) * frac;
        const pz = a.z + (b.z - a.z) * frac;
        const sag = 4 * frac * (1 - frac) * maxSag;
        const deckY = py - sag;
        if (
          this.isSolid(px, deckY + 0.35, pz) ||
          this.isSolid(px, deckY + 1.0, pz) ||
          this.isSolid(px, deckY + 1.8, pz)
        ) {
          return false;
        }
        if (frac >= 0.2 && frac <= 0.8) {
          const surfY = this.getSurfaceY(px, pz);
          if (surfY !== null && surfY > deckY + 0.25) {
            return false;
          }
          if (
            this.isSolid(px + perpX * latOff, deckY + 0.45, pz + perpZ * latOff) ||
            this.isSolid(px - perpX * latOff, deckY + 0.45, pz - perpZ * latOff)
          ) {
            return false;
          }
        }
        for (const sp of spawns) {
          if (Math.hypot(px - sp.x, py - sp.y, pz - sp.z) < spawnClearance * 0.85) {
            return false;
          }
        }
      }

      // Verify the bridge actually spans a real drop / chasm below midpoint AND at least one flank
      const dipThreshold = requireStrictChasm
        ? isGrand
          ? 2.0
          : 1.35
        : isGrand
          ? 1.1
          : 0.75;
      const hasDropAt = (frac: number): boolean => {
        const px = a.x + (b.x - a.x) * frac;
        const py = a.y + (b.y - a.y) * frac;
        const pz = a.z + (b.z - a.z) * frac;
        const deckY = py - 4 * frac * (1 - frac) * maxSag;
        const surf = this.getSurfaceY(px, pz);
        return (
          !this.isSolid(px, deckY - dipThreshold, pz) ||
          surf === null ||
          surf < deckY - dipThreshold
        );
      };
      if (!hasDropAt(0.5) || (!hasDropAt(0.35) && !hasDropAt(0.65))) {
        return false;
      }

      // Avoid midpoint crowding AND mathematically prevent 2D segment-segment X-intersections
      const minSegClearance = bridgeWidth * 1.9;
      for (const existing of bridges) {
        const exMidX = (existing.start.x + existing.end.x) * 0.5;
        const exMidZ = (existing.start.z + existing.end.z) * 0.5;
        if (Math.hypot(midX - exMidX, midZ - exMidZ) < minBridgeSep) {
          return false;
        }
        if (
          segmentDistance2D(
            a.x,
            a.z,
            b.x,
            b.z,
            existing.start.x,
            existing.start.z,
            existing.end.x,
            existing.end.z,
          ) < minSegClearance
        ) {
          return false;
        }
      }

      const idx = bridges.length;
      bridges.push({
        id: `bridge-${this.theme}-${idx + 1}`,
        start: {
          x: Number(a.x.toFixed(3)),
          y: Number(a.y.toFixed(3)),
          z: Number(a.z.toFixed(3)),
        },
        end: {
          x: Number(b.x.toFixed(3)),
          y: Number(b.y.toFixed(3)),
          z: Number(b.z.toFixed(3)),
        },
        width: bridgeWidth,
        hp: 60,
        maxHp: 60,
        intact: true,
        seed: (this.seed ^ Math.imul(idx + 1, 0x9e3779b1)) >>> 0,
      });
      return true;
    };

    // Pass 1: Biome-curated chasm crossings (normalized u,v pairs)
    const curatedPairs: ReadonlyArray<readonly [number, number, number, number]> =
      this.theme === "canyon_arch"
        ? [
            [-0.36, -0.02, 0.36, 0.02],
            [-0.4, -0.64, 0.4, -0.64],
            [-0.4, 0.64, 0.4, 0.64],
            [-0.36, 0.22, 0.36, 0.22],
            [-0.36, -0.22, 0.36, -0.22],
          ]
        : this.theme === "twin_pillars"
          ? [
              [-0.44, -0.58, 0.44, -0.58],
              [-0.44, 0.58, 0.44, 0.58],
              [-0.42, -0.28, 0.42, -0.28],
              [-0.42, 0.28, 0.42, 0.28],
            ]
          : this.theme === "mountain_spine"
            ? [
                [-0.56, -0.36, -0.58, 0.32],
                [0.56, 0.36, 0.58, -0.32],
                [-0.48, -0.44, -0.14, -0.18],
                [0.48, 0.44, 0.14, 0.18],
                [-0.54, 0.38, -0.16, 0.22],
                [0.54, -0.38, 0.16, -0.22],
              ]
            : [
                // emerald_spire: bridge quadrant ledges across lower coves & central spire moat
                [-0.52, -0.36, -0.18, -0.16],
                [0.52, 0.36, 0.18, 0.16],
                [0.52, -0.36, 0.18, -0.16],
                [-0.52, 0.36, -0.18, 0.16],
                [-0.48, -0.22, -0.48, 0.22],
                [0.48, -0.22, 0.48, 0.22],
              ];

    for (const [uA, vA, uB, vB] of curatedPairs) {
      if (bridges.length >= targetCount) break;
      const anchorA = refineAnchor(wx(uA), wz(vA));
      const anchorB = refineAnchor(wx(uB), wz(vB));
      if (anchorA && anchorB) {
        tryAddBridge(anchorA, anchorB, true);
      }
    }

    // Pass 2: Deterministic procedural chasm scanner fallback if fewer than targetCount found
    if (bridges.length < targetCount) {
      const rng = createSeededRng(this.seed ^ 0x6b41c2);
      const scanStep = isGrand ? 6.5 : 4.0;
      const rimPoints: Array<{ pos: Vec3; jitter: number }> = [];
      for (let x = margin; x <= this.worldWidth - margin; x += scanStep) {
        for (let z = margin; z <= this.worldDepth - margin; z += scanStep) {
          const sy = this.getSurfaceY(x, z);
          if (sy === null || sy < 3.5) continue;
          if (!hasBridgeAnchorFooting(x, sy, z)) continue;
          const pt: Vec3 = { x, y: sy, z };
          if (!clearOfSpawns(pt)) continue;
          rimPoints.push({ pos: pt, jitter: rng() });
        }
      }
      rimPoints.sort((a, b) => b.pos.y - a.pos.y + (b.jitter - a.jitter) * 2.0);
      const limited = rimPoints.slice(0, 48);
      for (const strict of [true, false]) {
        if (bridges.length >= targetCount) break;
        for (let i = 0; i < limited.length && bridges.length < targetCount; i++) {
          const a = limited[i];
          if (!a) continue;
          for (let j = i + 1; j < limited.length && bridges.length < targetCount; j++) {
            const b = limited[j];
            if (!b) continue;
            tryAddBridge(a.pos, b.pos, strict);
          }
        }
      }
    }

    return bridges;
  }

  /**
   * Deterministically place 1-2 elevated Fortress Watchtower anchors on stable flat
   * summit/mid terraces, clear of spawns and with unobstructed open sky above.
   */
  public findWatchtowerAnchors(
    spawns: readonly Vec3[] = [],
    bridges: readonly DestructibleBridgeState[] = [],
  ): WatchtowerAnchor[] {
    const isGrand = this.mapScale === "grand";
    const halfSpan = this.worldWidth * 0.44;
    const guild = getGuildForTheme(this.theme);
    const spawnClearance = isGrand ? 5.5 : 4.0;
    const minTowerSep = isGrand ? 22.0 : 12.0;
    const footOff = isGrand ? 2.4 : 1.55;
    const margin = isGrand ? 8.0 : 4.5;
    const step = isGrand ? 3.5 : 2.0;
    const minElevation = this.worldHeight * 0.28;
    const rng = createSeededRng(this.seed ^ 0x3e91a7);

    const preferredZones: ReadonlyArray<readonly [number, number]> =
      this.theme === "canyon_arch"
        ? [
            [-0.62, 0.02],
            [0.62, -0.02],
          ]
        : this.theme === "twin_pillars"
          ? [
              [-0.44, -0.04],
              [0.44, 0.04],
            ]
          : this.theme === "mountain_spine"
            ? [
                [-0.52, -0.5],
                [0.52, 0.5],
                [0.0, 0.0],
              ]
            : [
                // emerald_spire: central spire summit & elevated bastion terraces
                [0.0, 0.0],
                [0.35, -0.35],
                [-0.35, 0.35],
              ];

    interface TowerCandidate {
      pos: Vec3;
      score: number;
      flatPad: boolean;
    }
    const candidates: TowerCandidate[] = [];

    for (let x = margin; x <= this.worldWidth - margin; x += step) {
      for (let z = margin; z <= this.worldDepth - margin; z += step) {
        const sy = this.getSurfaceY(x, z);
        if (sy === null || sy < minElevation) continue;
        const n = this.sampleNormal(x, sy, z);
        if (n.y < 0.72) continue;

        // Solid foundation pad (never hangs in midair)
        if (
          !this.isSolid(x, sy - 1.0, z) ||
          !this.isSolid(x + footOff, sy - 1.2, z) ||
          !this.isSolid(x - footOff, sy - 1.2, z) ||
          !this.isSolid(x, sy - 1.2, z + footOff) ||
          !this.isSolid(x, sy - 1.2, z - footOff)
        ) {
          continue;
        }

        // Verify wide 8-point flat terrace surface so watchtower plinth sits flush away from cliff rims
        let flatPad = n.y >= 0.78;
        if (flatPad) {
          const footDiag = footOff * Math.SQRT1_2;
          for (const [ox, oz] of [
            [footOff, 0],
            [-footOff, 0],
            [0, footOff],
            [0, -footOff],
            [footDiag, footDiag],
            [-footDiag, footDiag],
            [footDiag, -footDiag],
            [-footDiag, -footDiag],
          ] as const) {
            const fy = this.getSurfaceY(x + ox, z + oz);
            if (
              fy === null ||
              Math.abs(fy - sy) > 0.58 ||
              !this.isSolid(x + ox, sy - 1.2, z + oz) ||
              this.sampleNormal(x + ox, fy, z + oz).y < 0.72
            ) {
              flatPad = false;
              break;
            }
          }
        }

        // Open headroom for ~5.5m watchtower structure
        if (
          this.isSolid(x, sy + 1.4, z) ||
          this.isSolid(x, sy + 3.0, z) ||
          this.isSolid(x, sy + 4.8, z)
        ) {
          continue;
        }

        let tooCloseToSpawn = false;
        for (const sp of spawns) {
          if (Math.hypot(x - sp.x, sy - sp.y, z - sp.z) < spawnClearance) {
            tooCloseToSpawn = true;
            break;
          }
        }
        if (tooCloseToSpawn) continue;

        let tooCloseToBridge = false;
        for (const b of bridges) {
          const bdx = b.end.x - b.start.x;
          const bdz = b.end.z - b.start.z;
          const bLenSq = bdx * bdx + bdz * bdz;
          const bt =
            bLenSq > 1e-6
              ? Math.max(
                  0,
                  Math.min(1, ((x - b.start.x) * bdx + (z - b.start.z) * bdz) / bLenSq),
                )
              : 0;
          const bx = b.start.x + bdx * bt;
          const bz = b.start.z + bdz * bt;
          if (Math.hypot(x - bx, z - bz) < 5.2) {
            tooCloseToBridge = true;
            break;
          }
        }
        if (tooCloseToBridge) continue;

        const u = (x - this.centerX) / halfSpan;
        const v = (z - this.centerZ) / halfSpan;
        let zoneBonus = 0;
        for (const [zu, zv] of preferredZones) {
          const dZone = Math.hypot(u - zu, v - zv);
          zoneBonus = Math.max(zoneBonus, Math.max(0, 1.0 - dZone * 2.4) * 14.0);
        }

        const score = sy * 1.15 + n.y * 5.0 + zoneBonus + (flatPad ? 12.0 : 0.0) + rng() * 0.4;
        candidates.push({ pos: { x, y: sy, z }, score, flatPad });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const preferredCandidates = candidates.filter((c) => c.flatPad);
    const candidatePool =
      preferredCandidates.length > 0 ? preferredCandidates : candidates;

    const anchors: WatchtowerAnchor[] = [];
    for (const cand of candidatePool) {
      if (anchors.length >= 2) break;
      const farFromPlaced = anchors.every(
        (existing) =>
          Math.hypot(
            cand.pos.x - existing.position.x,
            cand.pos.z - existing.position.z,
          ) >= minTowerSep,
      );
      if (!farFromPlaced) continue;
      const yaw = Math.atan2(
        this.centerX - cand.pos.x,
        this.centerZ - cand.pos.z,
      );
      anchors.push({
        id: `watchtower-${this.theme}-${anchors.length + 1}`,
        position: {
          x: Number(cand.pos.x.toFixed(3)),
          y: Number(cand.pos.y.toFixed(3)),
          z: Number(cand.pos.z.toFixed(3)),
        },
        yaw: Number(yaw.toFixed(4)),
        guild,
        hp: 70,
        maxHp: 70,
        intact: true,
      });
    }

    return anchors;
  }

  /**
   * Deterministically locate an elevated, well-supported citadel plateau for the
   * Ironback Tortoise Dreadnought boss, separated cleanly from hero spawn points.
   */
  public findBossSpawnPoint(heroSpawns: readonly Vec3[] = []): Vec3 {
    const isGrand = this.mapScale === "grand";
    const margin = isGrand ? 10.0 : 6.0;
    const step = isGrand ? 3.5 : 2.0;
    const footOff = isGrand ? 2.4 : 1.6;
    const minHeroSep = isGrand ? 26.0 : 15.0;

    const hasBroadBossPlateau = (
      x: number,
      sy: number,
      z: number,
      r: number,
      maxDrop: number,
      minRingNY: number,
    ): boolean => {
      const diag = r * Math.SQRT1_2;
      const ring: ReadonlyArray<readonly [number, number]> = [
        [r, 0],
        [-r, 0],
        [0, r],
        [0, -r],
        [diag, diag],
        [-diag, diag],
        [diag, -diag],
        [-diag, -diag],
      ];
      for (const [ox, oz] of ring) {
        const ny = this.getSurfaceY(x + ox, z + oz);
        if (ny === null || Math.abs(ny - sy) > maxDrop) {
          return false;
        }
        if (this.sampleNormal(x + ox, ny, z + oz).y < minRingNY) {
          return false;
        }
        if (!this.isSolid(x + ox * 0.55, sy - 0.9, z + oz * 0.55)) {
          return false;
        }
        if (this.isSolid(x + ox * 0.5, sy + 2.2, z + oz * 0.5)) {
          return false;
        }
      }
      return true;
    };

    const tiers: ReadonlyArray<{
      minCenterNY: number;
      useBroad: boolean;
      r: number;
      maxDrop: number;
      minRingNY: number;
    }> = [
      {
        minCenterNY: 0.78,
        useBroad: true,
        r: isGrand ? 3.2 : 2.35,
        maxDrop: 0.68,
        minRingNY: 0.66,
      },
      {
        minCenterNY: 0.72,
        useBroad: true,
        r: isGrand ? 2.8 : 1.95,
        maxDrop: 0.92,
        minRingNY: 0.58,
      },
      {
        minCenterNY: 0.62,
        useBroad: false,
        r: footOff,
        maxDrop: 0,
        minRingNY: 0,
      },
    ];

    for (const tier of tiers) {
      let best: Vec3 | null = null;
      let bestScore = -Infinity;

      for (let x = margin; x <= this.worldWidth - margin; x += step) {
        for (let z = margin; z <= this.worldDepth - margin; z += step) {
          const sy = this.getSurfaceY(x, z);
          if (sy === null || sy < this.worldHeight * 0.25) continue;
          const n = this.sampleNormal(x, sy, z);
          if (n.y < tier.minCenterNY) continue;
          if (!this.isSolid(x, sy - 1.2, z)) continue;
          if (tier.useBroad) {
            if (!hasBroadBossPlateau(x, sy, z, tier.r, tier.maxDrop, tier.minRingNY)) {
              continue;
            }
          } else if (
            !this.isSolid(x + footOff, sy - 1.4, z) ||
            !this.isSolid(x - footOff, sy - 1.4, z) ||
            !this.isSolid(x, sy - 1.4, z + footOff) ||
            !this.isSolid(x, sy - 1.4, z - footOff)
          ) {
            continue;
          }
          if (this.isSolid(x, sy + 2.0, z) || this.isSolid(x, sy + 4.0, z)) {
            continue;
          }
          let minDist = Infinity;
          for (const h of heroSpawns) {
            const d = Math.hypot(x - h.x, sy - h.y, z - h.z);
            if (d < minDist) minDist = d;
          }
          if (heroSpawns.length > 0 && minDist < minHeroSep) continue;

          const centerDist = Math.hypot(x - this.centerX, z - this.centerZ);
          const centerBonus = Math.max(0, 1.0 - centerDist / (this.worldWidth * 0.35)) * 18.0;
          const score =
            sy * 0.75 +
            centerBonus +
            n.y * 10.0 +
            Math.min(minDist, isGrand ? 55.0 : 28.0) * 0.25;
          if (score > bestScore) {
            bestScore = score;
            best = { x, y: sy, z };
          }
        }
      }

      if (best) {
        return {
          x: Number(best.x.toFixed(3)),
          y: Number(best.y.toFixed(3)),
          z: Number(best.z.toFixed(3)),
        };
      }
    }

    const fallbackY = this.getSurfaceY(this.centerX, this.centerZ) ?? this.worldHeight * 0.45;
    return {
      x: this.centerX,
      y: Number(fallbackY.toFixed(3)),
      z: this.centerZ,
    };
  }

  /**
   * True when `(x, y, z)` stands in open air directly beneath an intact solid rock roof
   * (drives `mountain_spine` wind-sheltered granite tunnels).
   */
  public isUnderSolidRoof(x: number, y: number, z: number): boolean {
    if (this.isSolid(x, y + 0.6, z)) {
      return false;
    }
    const maxY = this.worldHeight - 1.5;
    for (let h = 1.8; h <= 9.0; h += 1.2) {
      const probeY = y + h;
      if (probeY >= maxY) break;
      if (this.isSolid(x, probeY, z)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Deterministic central canyon crosswind corridor predicate for `canyon_arch`.
   */
  public isInCanyonGorge(x: number, z: number): boolean {
    if (this.theme !== "canyon_arch") {
      return false;
    }
    const halfSpan = this.worldWidth * 0.44;
    const u = (x - this.centerX) / halfSpan;
    const v = (z - this.centerZ) / halfSpan;
    if (Math.abs(v) > 1.02) return false;
    const canyonU = 0.22 * Math.sin(v * Math.PI * 0.95);
    return Math.abs(u - canyonU) < 0.34;
  }

  /**
   * Deterministic vertical updraft thermal wind-vortex columns for `twin_pillars`
   * beside the N/S Moon-Wells and lower colonnade shafts.
   */
  public findUpdraftZones(): UpdraftZone[] {
    if (this.theme !== "twin_pillars") {
      return [];
    }
    const isGrand = this.mapScale === "grand";
    const halfSpan = this.worldWidth * 0.44;
    const radius = isGrand ? 5.2 : 3.4;
    const baseY = 1.6;
    const topY = this.worldHeight * 0.78;
    const liftAccel = 9.5;
    const jumpBoostMult = 1.45;
    const coords: ReadonlyArray<readonly [number, number]> = isGrand
      ? [
          [0.0, -0.58],
          [0.0, 0.58],
          [-0.24, -0.44],
          [0.24, 0.44],
        ]
      : [
          [0.0, -0.58],
          [0.0, 0.58],
        ];
    return coords.map(([u, v], idx) => ({
      id: `updraft-twin_pillars-${idx + 1}`,
      position: {
        x: Number((this.centerX + u * halfSpan).toFixed(3)),
        y: baseY,
        z: Number((this.centerZ + v * halfSpan).toFixed(3)),
      },
      baseY,
      topY: Number(topY.toFixed(3)),
      radius,
      liftAccel,
      jumpBoostMult,
    }));
  }

  /**
   * Deterministically find 2-3 (Duel) or 3-4 (Grand) cliff-rim waterfall cascade anchors
   * plunging vertically from high rock ledges straight into open coastal water.
   */
  public findWaterfallAnchors(
    spawns: readonly Vec3[] = [],
    bridges: readonly DestructibleBridgeState[] = [],
  ): WaterfallAnchor[] {
    const isGrand = this.mapScale === "grand";
    const targetCount = isGrand ? 4 : 3;
    const waterY = 2.0;
    const minDrop = isGrand ? 4.8 : 3.2;
    const minSep = isGrand ? 18.0 : 10.5;
    const width = isGrand ? 4.2 : 2.75;
    const step = isGrand ? 3.5 : 2.25;
    const margin = isGrand ? 5.0 : 3.0;
    const rng = createSeededRng(this.seed ^ 0x5f2d8b);

    interface WfCand {
      top: Vec3;
      bottom: Vec3;
      normal: Vec3;
      score: number;
    }
    const candidates: WfCand[] = [];

    for (let x = margin; x <= this.worldWidth - margin; x += step) {
      for (let z = margin; z <= this.worldDepth - margin; z += step) {
        const sy = this.getSurfaceY(x, z);
        if (sy === null || sy < waterY + minDrop) continue;
        const topN = this.sampleNormal(x, sy, z);
        if (topN.y < 0.62) continue;

        const probeDists: readonly number[] = isGrand ? [3.8, 4.9] : [2.55, 3.65];
        for (const [dx, dz] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
          [0.707, 0.707],
          [-0.707, 0.707],
          [0.707, -0.707],
          [-0.707, -0.707],
        ] as const) {
          let found = false;
          for (const probeDist of probeDists) {
            const outX = x + dx * probeDist;
            const outZ = z + dz * probeDist;
            if (
              outX < 1.5 ||
              outX > this.worldWidth - 1.5 ||
              outZ < 1.5 ||
              outZ > this.worldDepth - 1.5
            ) {
              continue;
            }
            const outSy = this.getSurfaceY(outX, outZ);
            if (outSy !== null && outSy > waterY - 0.15) continue;
            // Ensure lateral flanks also drop cleanly into open water (prevents dry rock landings)
            const flankL = this.getSurfaceY(outX - dz * 0.9, outZ + dx * 0.9);
            const flankR = this.getSurfaceY(outX + dz * 0.9, outZ - dx * 0.9);
            if (
              (flankL !== null && flankL > waterY + 0.15) ||
              (flankR !== null && flankR > waterY + 0.15)
            ) {
              continue;
            }
            // Ensure clean air column along the cascade path
            const midX = x + dx * (probeDist * 0.78);
            const midZ = z + dz * (probeDist * 0.78);
            if (
              this.isSolid(midX, sy - 1.2, midZ) ||
              this.isSolid(midX, (sy + waterY) * 0.5, midZ)
            ) {
              continue;
            }

            const lipOffset = Math.min(probeDist * 0.55, isGrand ? 2.1 : 1.45);
            const lipX = x + dx * lipOffset;
            const lipZ = z + dz * lipOffset;
            const clearSpawns = spawns.every(
              (sp) => Math.hypot(lipX - sp.x, lipZ - sp.z) >= (isGrand ? 6.0 : 4.2),
            );
            if (!clearSpawns) continue;
            const clearBridges = bridges.every(
              (b) =>
                Math.hypot(lipX - b.start.x, lipZ - b.start.z) >= 4.0 &&
                Math.hypot(lipX - b.end.x, lipZ - b.end.z) >= 4.0,
            );
            if (!clearBridges) continue;

            // Slight preference for outer coastal faces so cascades showcase clearly in hero views
            const outwardBias =
              ((lipX - this.centerX) * dx + (lipZ - this.centerZ) * dz) /
              Math.max(1.0, this.worldWidth * 0.5);
            const score = (sy - waterY) * 0.55 + outwardBias * 3.0 + rng() * 0.8;
            candidates.push({
              top: {
                x: Number(lipX.toFixed(3)),
                y: Number((sy - 0.12).toFixed(3)),
                z: Number(lipZ.toFixed(3)),
              },
              bottom: {
                x: Number((x + dx * (probeDist * 0.96)).toFixed(3)),
                y: waterY,
                z: Number((z + dz * (probeDist * 0.96)).toFixed(3)),
              },
              normal: { x: Number(dx.toFixed(4)), y: 0, z: Number(dz.toFixed(4)) },
              score,
            });
            found = true;
            break;
          }
          if (found) break;
        }
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const result: WaterfallAnchor[] = [];
    for (const c of candidates) {
      if (result.length >= targetCount) break;
      const farEnough = result.every(
        (existing) =>
          Math.hypot(c.top.x - existing.top.x, c.top.z - existing.top.z) >= minSep,
      );
      if (!farEnough) continue;
      result.push({
        id: `waterfall-${this.theme}-${result.length + 1}`,
        top: c.top,
        bottom: c.bottom,
        normal: c.normal,
        width,
      });
    }
    return result;
  }

  /**
   * Deterministically find 2-4 walkable chiseled stone staircase links hugging real
   * sloping terrace transitions across the island (zero floating steps).
   */
  public findStaircaseRuns(spawns: readonly Vec3[] = []): StaircaseRun[] {
    const isGrand = this.mapScale === "grand";
    const targetCount = isGrand ? 4 : 3;
    const minRun = isGrand ? 5.2 : 3.4;
    const maxRun = isGrand ? 11.5 : 7.8;
    const minRise = isGrand ? 1.8 : 1.25;
    const maxRise = isGrand ? 5.5 : 3.8;
    const minSep = isGrand ? 16.0 : 9.5;
    const width = isGrand ? 2.55 : 1.85;
    const step = isGrand ? 3.5 : 2.2;
    const margin = isGrand ? 8.0 : 4.5;
    const waterY = 2.0;
    const rng = createSeededRng(this.seed ^ 0x2c7e13);

    interface StairCand {
      start: Vec3;
      end: Vec3;
      stepCount: number;
      score: number;
    }
    const candidates: StairCand[] = [];
    const dirs: ReadonlyArray<readonly [number, number]> = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [0.707, 0.707],
      [-0.707, 0.707],
      [0.707, -0.707],
      [-0.707, -0.707],
    ];

    const collectCandidates = (
      maxFlankDelta: number,
      maxStepJump: number,
      minNormalY: number,
      minSpawnClear: number,
    ): void => {
      for (let x = margin; x <= this.worldWidth - margin; x += step) {
        for (let z = margin; z <= this.worldDepth - margin; z += step) {
          const y0 = this.getSurfaceY(x, z);
          if (y0 === null || y0 < waterY + 1.0) continue;
          for (const [dx, dz] of dirs) {
            const runLen = (minRun + maxRun) * 0.5;
            const ex = x + dx * runLen;
            const ez = z + dz * runLen;
            if (
              ex < margin ||
              ex > this.worldWidth - margin ||
              ez < margin ||
              ez > this.worldDepth - margin
            ) {
              continue;
            }
            const y1 = this.getSurfaceY(ex, ez);
            if (y1 === null || y1 <= y0 + minRise || y1 > y0 + maxRise) continue;

            // Verify monotonic surface climb, clear headroom, gentle slopes, AND solid left/right flank footing
            let monotonic = true;
            let prevY = y0;
            const rx = -dz;
            const rz = dx;
            const halfFlank = width * 0.52;
            const samples = 10;
            for (let s = 0; s <= samples; s++) {
              const f = s / samples;
              const px = x + dx * runLen * f;
              const pz = z + dz * runLen * f;
              const py = s === 0 ? y0 : s === samples ? y1 : this.getSurfaceY(px, pz);
              if (py === null) {
                monotonic = false;
                break;
              }
              if (s > 0 && s < samples) {
                if (py < prevY - 0.35 || py > prevY + maxStepJump) {
                  monotonic = false;
                  break;
                }
                if (this.isSolid(px, py + 1.6, pz)) {
                  monotonic = false;
                  break;
                }
              }
              if (this.sampleNormal(px, py, pz).y < minNormalY) {
                monotonic = false;
                break;
              }
              const lx = px + rx * halfFlank;
              const lz = pz + rz * halfFlank;
              const rpx = px - rx * halfFlank;
              const rpz = pz - rz * halfFlank;
              const lSy = this.getSurfaceY(lx, lz);
              const rSy = this.getSurfaceY(rpx, rpz);
              if (
                lSy === null ||
                rSy === null ||
                Math.abs(lSy - py) > maxFlankDelta ||
                Math.abs(rSy - py) > maxFlankDelta ||
                this.sampleNormal(lx, lSy, lz).y < minNormalY - 0.04 ||
                this.sampleNormal(rpx, rSy, rpz).y < minNormalY - 0.04 ||
                !this.isSolid(lx, lSy - 0.65, lz) ||
                !this.isSolid(rpx, rSy - 0.65, rpz)
              ) {
                monotonic = false;
                break;
              }
              prevY = py;
            }
            if (!monotonic) continue;
            const midX = (x + ex) * 0.5;
            const midZ = (z + ez) * 0.5;
            const clearSpawns = spawns.every(
              (sp) =>
                Math.hypot(x - sp.x, z - sp.z) >= minSpawnClear &&
                Math.hypot(midX - sp.x, midZ - sp.z) >= minSpawnClear &&
                Math.hypot(ex - sp.x, ez - sp.z) >= minSpawnClear,
            );
            if (!clearSpawns) continue;

            const rise = y1 - y0;
            const stepCount = Math.max(5, Math.min(12, Math.round(rise / 0.36)));
            candidates.push({
              start: {
                x: Number(x.toFixed(3)),
                y: Number(y0.toFixed(3)),
                z: Number(z.toFixed(3)),
              },
              end: {
                x: Number(ex.toFixed(3)),
                y: Number(y1.toFixed(3)),
                z: Number(ez.toFixed(3)),
              },
              stepCount,
              score: rise * 1.4 - Math.abs(runLen / rise - 2.3) + rng() * 0.5,
            });
            break;
          }
        }
      }
    };

    collectCandidates(0.44, 0.85, 0.68, 3.4);
    if (candidates.length === 0) {
      collectCandidates(0.62, 1.05, 0.62, 3.0);
    }

    candidates.sort((a, b) => b.score - a.score);
    const result: StaircaseRun[] = [];
    for (const c of candidates) {
      if (result.length >= targetCount) break;
      const mx = (c.start.x + c.end.x) * 0.5;
      const mz = (c.start.z + c.end.z) * 0.5;
      const farEnough = result.every(
        (existing) =>
          Math.hypot(
            mx - (existing.start.x + existing.end.x) * 0.5,
            mz - (existing.start.z + existing.end.z) * 0.5,
          ) >= minSep,
      );
      if (!farEnough) continue;
      result.push({
        id: `stairs-${this.theme}-${result.length + 1}`,
        start: c.start,
        end: c.end,
        width,
        stepCount: c.stepCount,
      });
    }
    return result;
  }

  /**
   * Fast zero-allocation procedural [0..1] cobblestone/dirt trail mask for the mesher,
   * carving organic walkways across bastions, ridge crowns, and colonnade decks.
   */
  public samplePathMask(x: number, y: number, z: number): number {
    if (y <= 3.1) return 0;
    const halfSpan = this.worldWidth * 0.44;
    const u = (x - this.centerX) / halfSpan;
    const v = (z - this.centerZ) / halfSpan;
    const wobble = Math.sin(x * 0.42 + z * 0.31) * 0.045;
    let dist = 9.0;

    if (this.theme === "emerald_spire") {
      // Winding fortress ring walkway + cardinal gate causeways
      const r = Math.hypot(u, v);
      const ringD = Math.abs(r - 0.62 + wobble);
      const crossD = Math.min(Math.abs(u + wobble * 0.6), Math.abs(v - wobble * 0.6));
      dist = Math.min(ringD, crossD);
    } else if (this.theme === "canyon_arch") {
      // Twin mesa rim trails flanking the central S-curve canyon + arch approaches
      const canyonU = 0.22 * Math.sin(v * Math.PI * 0.95);
      const rimTrailW = Math.abs(u - (canyonU - 0.42) + wobble);
      const rimTrailE = Math.abs(u - (canyonU + 0.42) - wobble);
      const archCross = Math.min(Math.abs(v + 0.38 + wobble), Math.abs(v - 0.38 - wobble));
      dist = Math.min(rimTrailW, rimTrailE, archCross);
    } else if (this.theme === "twin_pillars") {
      // Sanctuary colonnade plaza cross + circular moon-well aprons
      const crossD = Math.min(Math.abs(v + wobble * 0.5), Math.abs(Math.abs(u) - 0.44 + wobble));
      const northRim = Math.abs(Math.hypot(u, v + 0.58) - 0.31);
      const southRim = Math.abs(Math.hypot(u, v - 0.58) - 0.31);
      dist = Math.min(crossD, northRim, southRim);
    } else {
      // mountain_spine: sweeping S-curve alpine ridge footpath + rib flank switchbacks
      const along = (u - v) * Math.SQRT1_2;
      const cross = (u + v) * Math.SQRT1_2 - 0.14 * Math.sin(along * Math.PI * 1.05);
      dist = Math.abs(cross + wobble * 0.8);
    }

    const halfWidth = this.mapScale === "grand" ? 0.095 : 0.115;
    if (dist >= halfWidth) return 0;
    const t = 1.0 - dist / halfWidth;
    return t * t * (3.0 - 2.0 * t);
  }

  /** Return a shallow copy of all applied carve operations. */
  public getCarveLog(): CarveOp[] {
    return this.carveLog.map((op) =>
      op.end
        ? {
            center: { ...op.center },
            radius: op.radius,
            shape: op.shape,
            end: { ...op.end },
          }
        : {
            center: { ...op.center },
            radius: op.radius,
            shape: op.shape,
          },
    );
  }

  /** Return a zero-copy readonly view of applied carve operations for hot meshing and read-only consumers. */
  public getCarveLogReadonly(): readonly CarveOp[] {
    return this.carveLog;
  }

  /** Return all chunk coordinates covering the SDF world (75 on Duel, 192 on Grand). */
  public getAllChunkCoords(): ChunkCoord[] {
    const coords: ChunkCoord[] = [];
    for (let cy = 0; cy < this.chunksY; cy++) {
      for (let cz = 0; cz < this.chunksZ; cz++) {
        for (let cx = 0; cx < this.chunksX; cx++) {
          coords.push({ cx, cy, cz });
        }
      }
    }
    return coords;
  }

  private generateTerrain(): void {
    const rng = createSeededRng(this.seed);
    const jitter: ThemeJitter = {
      westHeight: (rng() - 0.5) * 1.2,
      eastHeight: (rng() - 0.5) * 1.2,
      archBoost: (rng() - 0.5) * 1.0,
      northShift: (rng() - 0.5) * 1.4,
      southShift: (rng() - 0.5) * 1.4,
    };
    const noise = createValueNoise3D(this.seed);
    const { nx, ny, nz, voxelSize: vs } = this.dims;
    const isGrand = this.mapScale === "grand";
    const halfSpan = this.worldWidth * 0.44;
    const wScale = halfSpan / 26.4;
    const hScale = this.worldHeight / 27.0;
    const bottomY = isGrand ? 2.4 : 1.85;
    const spawnTopY = isGrand ? 16.0 : 9.1;
    const passY = this.worldHeight * 0.165;
    const passRadius = isGrand ? 2.55 : 1.55;
    const plugBaseHalfThick = isGrand ? 1.85 : 1.48;
    const cx = this.centerX;
    const cz = this.centerZ;
    const layout: ThemeLayoutContext = {
      cx,
      cz,
      halfSpan,
      invHalfSpan: 1 / halfSpan,
      worldHeight: this.worldHeight,
      wScale,
      hScale,
      invHScale: 1 / hScale,
      isGrand,
      bottomY,
      spawnTopY,
      wallTopY: spawnTopY + (isGrand ? 11.4 : 8.5),
      centralPeakY: this.worldHeight * 0.66,
      tunnelY: this.worldHeight * 0.2,
      noiseAmp: isGrand ? 0.56 : 0.4,
      bevel: 1.15 * Math.min(1.65, wScale * 0.6 + 0.4),
      wallBaseThick: isGrand ? 4.6 : 2.5,
      wallTopThick: isGrand ? 3.1 : 1.72,
      wallBevel: isGrand ? 1.1 : 0.75,
      passY,
      passRadius,
      unionK: isGrand ? 3.4 : 1.7,
      wallBottomY: Math.max(0.5, bottomY - 0.7),
      plugBaseHalfThick,
      plugTopHalfThick: isGrand ? 1.55 : 1.24,
      plugBevel: isGrand ? 0.55 : 0.42,
      plugSpan: passRadius * 1.25,
      plugTopY: passY + (isGrand ? 4.1 : 3.3),
      plugBound: plugBaseHalfThick + 2.5,
      wx: (nu: number): number => cx + nu * halfSpan,
      wz: (nv: number): number => cz + nv * halfSpan,
    };

    const evalTheme = createThemeEvaluator(this.theme, layout, jitter, noise);
    const values = this.values;

    for (let iz = 0; iz < nz; iz++) {
      const wz = iz * vs;
      const zBorder = iz <= 1 || iz >= nz - 2;
      for (let iy = 0; iy < ny; iy++) {
        const wy = iy * vs;
        const rowBase = nx * (iy + ny * iz);
        if (zBorder || iy <= 1 || iy >= ny - 2) {
          values.fill(BORDER_AIR_MIN, rowBase, rowBase + nx);
          continue;
        }
        values[rowBase] = BORDER_AIR_MIN;
        values[rowBase + 1] = BORDER_AIR_MIN;
        values[rowBase + nx - 2] = BORDER_AIR_MIN;
        values[rowBase + nx - 1] = BORDER_AIR_MIN;
        for (let ix = 2; ix < nx - 2; ix++) {
          const d = evalTheme(ix * vs, wy, wz);
          values[ix + rowBase] = Number.isFinite(d) ? d : BORDER_AIR_MIN;
        }
      }
    }
  }

  private markDirtyChunksForVoxel(
    ix: number,
    iy: number,
    iz: number,
    dirtyChunks: Set<string>,
  ): void {
    const cs = this.dims.chunkSize;
    const minCx = Math.max(0, Math.floor((ix - 2) / cs));
    const maxCx = Math.min(this.chunksX - 1, Math.floor((ix + 1) / cs));
    const minCy = Math.max(0, Math.floor((iy - 2) / cs));
    const maxCy = Math.min(this.chunksY - 1, Math.floor((iy + 1) / cs));
    const minCz = Math.max(0, Math.floor((iz - 2) / cs));
    const maxCz = Math.min(this.chunksZ - 1, Math.floor((iz + 1) / cs));

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        for (let cx = minCx; cx <= maxCx; cx++) {
          dirtyChunks.add(chunkKey(cx, cy, cz));
        }
      }
    }
  }
}
