#!/usr/bin/env node
/**
 * Deterministic Sculpted Stylized AAA Fallback GLB Builder
 *
 * Generates high-craft, multi-part, PBR-textured binary glTF 2.0 (.glb) assets
 * matching the Critter Siege studio concept plates so the game ships immediately
 * while Google Colab Hunyuan3D + UniRig GPU jobs complete asynchronously:
 *
 *  1. client/public/models/ironback_boss.glb
 *     Ironback Tortoise Dreadnought (~3.4m tall, ~4.8m long, bottom-center pivot y=0, +Z forward)
 *     Named articulated nodes: body, head, turret_left, turret_right, rune_seams,
 *     leg_fl, leg_fr, leg_bl, leg_br
 *     Baked animation clips: Idle, Barrage, Slam, Stagger
 *
 *  2. client/public/models/props/fortress_watchtower.glb
 *     Multi-tier sandstone base + bolted oak timber tower + crenellated parapet +
 *     ladder + watch canopy + dual teal/amber guild pennant poles (~5.5m tall, min.y=0)
 *
 *  3. client/public/models/props/rope_bridge_post.glb
 *     Twin bolted oak gatehouse pilings on carved stone plinths + brass winch drum
 *     with wound hemp rope + wrought-iron warm lantern bracket (~2.6m tall, min.y=0)
 *
 * Idempotent: re-running produces deterministic GLBs.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const MODELS_DIR = path.join(REPO_ROOT, "client", "public", "models");
const PROPS_DIR = path.join(MODELS_DIR, "props");

const GLB_MAGIC = 0x46546c67; // "glTF"
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"

const COMP_UNSIGNED_SHORT = 5123;
const COMP_UNSIGNED_INT = 5125;
const COMP_FLOAT = 5126;

const TARGET_ARRAY_BUFFER = 34962;
const TARGET_ELEMENT_ARRAY_BUFFER = 34963;

// ── Deterministic Noise & Math Helpers ───────────────────────────────────────

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function clampByte(v) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function hash2D(ix, iy, seed) {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function tileValueNoise(u, v, freqX, freqY, seed) {
  const x = (((u % 1) + 1) % 1) * freqX;
  const y = (((v % 1) + 1) % 1) * freqY;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = (x0 + 1) % freqX;
  const y1 = (y0 + 1) % freqY;
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const n00 = hash2D(x0, y0, seed);
  const n10 = hash2D(x1, y0, seed);
  const n01 = hash2D(x0, y1, seed);
  const n11 = hash2D(x1, y1, seed);
  return n00 + (n10 - n00) * sx + (n01 + (n11 - n01) * sx - (n00 + (n10 - n00) * sx)) * sy;
}

function fbmTile(u, v, fx, fy, seed, octaves = 3) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let curX = fx;
  let curY = fy;
  for (let o = 0; o < octaves; o++) {
    sum += tileValueNoise(u, v, curX, curY, seed + o * 101) * amp;
    norm += amp;
    amp *= 0.5;
    curX *= 2;
    curY *= 2;
  }
  return sum / norm;
}

function eulerToQuat(rx, ry, rz) {
  const c1 = Math.cos(rx * 0.5);
  const s1 = Math.sin(rx * 0.5);
  const c2 = Math.cos(ry * 0.5);
  const s2 = Math.sin(ry * 0.5);
  const c3 = Math.cos(rz * 0.5);
  const s3 = Math.sin(rz * 0.5);
  const qx = s1 * c2 * c3 + c1 * s2 * s3;
  const qy = c1 * s2 * c3 - s1 * c2 * s3;
  const qz = c1 * c2 * s3 + s1 * s2 * c3;
  const qw = c1 * c2 * c3 - s1 * s2 * s3;
  const len = Math.hypot(qx, qy, qz, qw) || 1;
  return [qx / len, qy / len, qz / len, qw / len];
}

// ── Pure-Node PNG Encoder (8-bit RGBA, Deterministic) ────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function paintPng(width, height, pixelFn) {
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const [r, g, b, a = 255] = pixelFn(u, v, x, y);
      const off = (y * width + x) * 4;
      rgba[off] = clampByte(r);
      rgba[off + 1] = clampByte(g);
      rgba[off + 2] = clampByte(b);
      rgba[off + 3] = clampByte(a);
    }
  }
  return encodePngRgba(width, height, rgba);
}

// ── Procedural Painted PBR Textures (128x128 crisp stylized painterly) ───────

function paintSandstoneMasonryPng() {
  return paintPng(128, 128, (u, v) => {
    const rows = 6;
    const cols = 4;
    const row = Math.floor(v * rows);
    const staggerU = (u * cols + (row % 2) * 0.5) % 1;
    const cellV = (v * rows) % 1;
    const edgeDist = Math.min(cellV, 1 - cellV, staggerU, 1 - staggerU);
    const mortar = edgeDist < 0.065 ? 0.58 + (edgeDist / 0.065) * 0.32 : 1.0;
    const bx = Math.floor((u * cols + (row % 2) * 0.5) % cols);
    const blockTone = 0.88 + hash2D(bx, row, 107) * 0.2;
    const rock = fbmTile(u, v, 8, 8, 113, 3);
    const moss = fbmTile(u, v, 5, 5, 127, 3);
    const shade = clamp((0.78 + rock * 0.24) * mortar * blockTone, 0.42, 1.08);
    let r = 216 * shade;
    let g = 188 * shade;
    let b = 142 * shade;
    if (moss > 0.62 && edgeDist < 0.14) {
      const m = clamp((moss - 0.62) * 3.0, 0, 0.72);
      r = r * (1 - m) + 96 * m;
      g = g * (1 - m) + 128 * m;
      b = b * (1 - m) + 64 * m;
    }
    return [r, g, b, 255];
  });
}

function paintBoltedOakPng() {
  return paintPng(128, 128, (u, v) => {
    const plank = Math.floor(u * 4);
    const edge = Math.min((u * 4) % 1, 1 - ((u * 4) % 1));
    const seam = edge < 0.05 ? 0.56 : 1.0;
    const grain = fbmTile(u * 2.0 + plank * 0.21, v * 0.5, 8, 20, 211, 3);
    const fibers = Math.sin((u * 30 + grain * 4.8) * Math.PI) * 0.09;
    const tint = 0.9 + hash2D(plank, 3, 223) * 0.16;
    const s = clamp((0.8 + grain * 0.24 + fibers) * seam * tint, 0.44, 1.05);
    return [154 * s, 104 * s, 62 * s, 255];
  });
}

function paintRivetedBronzePng() {
  return paintPng(128, 128, (u, v) => {
    const hammer = fbmTile(u, v, 10, 10, 307, 3);
    const patina = fbmTile(u, v, 6, 6, 313, 3);
    const panelEdge = Math.min((u * 2) % 1, 1 - ((u * 2) % 1), (v * 2) % 1, 1 - ((v * 2) % 1));
    const bevel = panelEdge < 0.05 ? 0.62 : panelEdge < 0.09 ? 1.12 : 1.0;
    // Rivet dots near edges
    const ru = ((u * 8) % 1) - 0.5;
    const rv = ((v * 8) % 1) - 0.5;
    const rDist = Math.hypot(ru, rv);
    const nearSeam = panelEdge > 0.09 && panelEdge < 0.19;
    const rivet = nearSeam && rDist < 0.22 ? (rDist < 0.13 ? 1.2 : 0.68) : 1.0;
    const s = clamp((0.76 + hammer * 0.28) * bevel * rivet, 0.4, 1.18);
    let r = 182 * s;
    let g = 136 * s;
    let b = 74 * s;
    if (patina > 0.66) {
      const p = clamp((patina - 0.66) * 2.2, 0, 0.45);
      r = r * (1 - p) + 84 * p;
      g = g * (1 - p) + 126 * p;
      b = b * (1 - p) + 104 * p;
    }
    return [r, g, b, 255];
  });
}

function paintIronMetalPng() {
  return paintPng(128, 128, (u, v) => {
    const forge = fbmTile(u, v, 12, 12, 401, 3);
    const rust = fbmTile(u, v, 7, 7, 409, 2);
    const s = clamp(0.72 + forge * 0.32, 0.45, 1.08);
    let r = 92 * s;
    let g = 96 * s;
    let b = 102 * s;
    if (rust > 0.64) {
      const m = clamp((rust - 0.64) * 2.5, 0, 0.42);
      r = r * (1 - m) + 142 * m;
      g = g * (1 - m) + 86 * m;
      b = b * (1 - m) + 52 * m;
    }
    return [r, g, b, 255];
  });
}

function paintCarapaceScutePng() {
  return paintPng(128, 128, (u, v) => {
    const cellU = (u * 3) % 1;
    const cellV = (v * 3) % 1;
    const d = Math.hypot(cellU - 0.5, cellV - 0.5);
    const ridge = d > 0.44 ? 0.56 : 0.86 + (0.44 - d) * 0.45;
    const rock = fbmTile(u, v, 9, 9, 503, 3);
    const moss = fbmTile(u, v, 6, 6, 521, 3);
    const s = clamp(ridge * (0.76 + rock * 0.28), 0.4, 1.1);
    let r = 138 * s;
    let g = 132 * s;
    let b = 108 * s;
    if (moss > 0.56) {
      const m = clamp((moss - 0.56) * 2.4, 0, 0.62);
      r = r * (1 - m) + 92 * m;
      g = g * (1 - m) + 124 * m;
      b = b * (1 - m) + 64 * m;
    }
    return [r, g, b, 255];
  });
}

function paintTortoiseScalePng() {
  return paintPng(128, 128, (u, v) => {
    const rows = 8;
    const cols = 8;
    const rIdx = Math.floor(v * rows);
    const cu = (u * cols + (rIdx % 2) * 0.5) % 1;
    const cv = (v * rows) % 1;
    const dist = Math.hypot((cu - 0.5) * 1.15, (cv - 0.5) * 1.15);
    const scaleShade = dist > 0.46 ? 0.48 : 0.82 + (0.46 - dist) * 0.65;
    const moss = fbmTile(u, v, 6, 6, 617, 3);
    const tone = 0.86 + hash2D(Math.floor(u * cols), rIdx, 619) * 0.24;
    const s = clamp(scaleShade * tone, 0.38, 1.12);
    const r = (118 - moss * 18) * s;
    const g = (132 + moss * 14) * s;
    const b = (84 - moss * 12) * s;
    return [r, g, b, 255];
  });
}

function paintMoltenRunePng() {
  return paintPng(128, 128, (u, v) => {
    const glow = fbmTile(u, v, 8, 8, 733, 3);
    const pulse = 0.78 + 0.22 * Math.sin(u * Math.PI * 12) * Math.cos(v * Math.PI * 8);
    const core = clamp(0.75 + glow * 0.35 * pulse, 0.55, 1.0);
    return [255 * core, 178 * core, 48 * core, 255];
  });
}

function paintHempRopePng() {
  return paintPng(128, 128, (u, v) => {
    const twist = Math.sin((u * 14 + v * 28) * Math.PI);
    const fiber = fbmTile(u, v, 16, 16, 811, 2);
    const s = clamp(0.76 + twist * 0.16 + fiber * 0.14, 0.46, 1.08);
    return [198 * s, 166 * s, 114 * s, 255];
  });
}

function paintGuildPennantPng() {
  return paintPng(128, 128, (u, v) => {
    const weave = fbmTile(u, v, 18, 18, 919, 2);
    const s = 0.88 + weave * 0.16;
    // Diagonal split teal & warm amber guild banner with cream chevron border
    const border = v < 0.12 || v > 0.88 || u < 0.08;
    if (border) {
      return [238 * s, 176 * s, 54 * s, 255];
    }
    const diag = u * 0.65 + v;
    if (Math.abs(diag - 0.82) < 0.07) {
      return [246 * s, 224 * s, 152 * s, 255];
    }
    if (diag < 0.82) {
      return [38 * s, 148 * s, 146 * s, 255]; // Teal guild field
    }
    return [228 * s, 152 * s, 44 * s, 255]; // Amber guild field
  });
}

function paintLanternGlowPng() {
  return paintPng(64, 64, (u, v) => {
    const d = Math.hypot(u - 0.5, v - 0.5);
    const k = clamp(1.0 - d * 0.85, 0.45, 1.0);
    return [255 * k, 214 * k, 118 * k, 255];
  });
}

function paintStuccoWallPng() {
  return paintPng(128, 128, (u, v) => {
    const plaster = fbmTile(u, v, 8, 8, 947, 3);
    const speckles = fbmTile(u, v, 24, 24, 953, 2);
    const s = clamp(0.84 + plaster * 0.18 + (speckles - 0.5) * 0.08, 0.62, 1.06);
    return [222 * s, 206 * s, 172 * s, 255];
  });
}

// ── Mesh Geometry Sculpting Builders ─────────────────────────────────────────

function makeEmptyMesh() {
  return { pos: [], nrm: [], uv: [], idx: [] };
}

function pushVertex(m, px, py, pz, nx, ny, nz, u, v) {
  const i = m.pos.length / 3;
  m.pos.push(px, py, pz);
  const nl = Math.hypot(nx, ny, nz) || 1;
  m.nrm.push(nx / nl, ny / nl, nz / nl);
  m.uv.push(u, v);
  return i;
}

function pushTri(m, a, b, c) {
  m.idx.push(a, b, c);
}

function pushQuad(m, a, b, c, d) {
  m.idx.push(a, b, c, a, c, d);
}

function transformMesh(m, fn) {
  const out = makeEmptyMesh();
  const vCount = m.pos.length / 3;
  for (let i = 0; i < vCount; i++) {
    const res = fn(
      m.pos[i * 3],
      m.pos[i * 3 + 1],
      m.pos[i * 3 + 2],
      m.nrm[i * 3],
      m.nrm[i * 3 + 1],
      m.nrm[i * 3 + 2],
      m.uv[i * 2],
      m.uv[i * 2 + 1],
    );
    pushVertex(out, res[0], res[1], res[2], res[3], res[4], res[5], res[6], res[7]);
  }
  out.idx = m.idx.slice();
  return out;
}

function applyTranslateRotateScale(m, tx = 0, ty = 0, tz = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  const cx = Math.cos(rx), sxr = Math.sin(rx);
  const cy = Math.cos(ry), syr = Math.sin(ry);
  const cz = Math.cos(rz), szr = Math.sin(rz);

  function rotVec(x, y, z) {
    // X then Y then Z
    const y1 = y * cx - z * sxr;
    const z1 = y * sxr + z * cx;
    const x2 = x * cy + z1 * syr;
    const z2 = -x * syr + z1 * cy;
    const x3 = x2 * cz - y1 * szr;
    const y3 = x2 * szr + y1 * cz;
    return [x3, y3, z2];
  }

  return transformMesh(m, (px, py, pz, nx, ny, nz, u, v) => {
    const [rxp, ryp, rzp] = rotVec(px * sx, py * sy, pz * sz);
    const [rxn, ryn, rzn] = rotVec(nx / (sx || 1), ny / (sy || 1), nz / (sz || 1));
    return [rxp + tx, ryp + ty, rzp + tz, rxn, ryn, rzn, u, v];
  });
}

function mergeMeshes(list) {
  const out = makeEmptyMesh();
  for (const m of list) {
    if (!m || m.pos.length === 0) continue;
    const base = out.pos.length / 3;
    for (let i = 0; i < m.pos.length; i++) out.pos.push(m.pos[i]);
    for (let i = 0; i < m.nrm.length; i++) out.nrm.push(m.nrm[i]);
    for (let i = 0; i < m.uv.length; i++) out.uv.push(m.uv[i]);
    for (let i = 0; i < m.idx.length; i++) out.idx.push(m.idx[i] + base);
  }
  return out;
}

function recomputeFlatOrSmoothNormals(m, smooth = true) {
  if (!smooth) {
    // Flat face normals per triangle (creates unshared verts only if requested)
    const out = makeEmptyMesh();
    for (let t = 0; t < m.idx.length; t += 3) {
      const i0 = m.idx[t], i1 = m.idx[t + 1], i2 = m.idx[t + 2];
      const ax = m.pos[i0 * 3], ay = m.pos[i0 * 3 + 1], az = m.pos[i0 * 3 + 2];
      const bx = m.pos[i1 * 3], by = m.pos[i1 * 3 + 1], bz = m.pos[i1 * 3 + 2];
      const cx = m.pos[i2 * 3], cy = m.pos[i2 * 3 + 1], cz = m.pos[i2 * 3 + 2];
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const v0 = pushVertex(out, ax, ay, az, nx, ny, nz, m.uv[i0 * 2], m.uv[i0 * 2 + 1]);
      const v1 = pushVertex(out, bx, by, bz, nx, ny, nz, m.uv[i1 * 2], m.uv[i1 * 2 + 1]);
      const v2 = pushVertex(out, cx, cy, cz, nx, ny, nz, m.uv[i2 * 2], m.uv[i2 * 2 + 1]);
      pushTri(out, v0, v1, v2);
    }
    return out;
  }
  const vCount = m.pos.length / 3;
  const acc = new Float64Array(vCount * 3);
  for (let t = 0; t < m.idx.length; t += 3) {
    const i0 = m.idx[t], i1 = m.idx[t + 1], i2 = m.idx[t + 2];
    const ax = m.pos[i0 * 3], ay = m.pos[i0 * 3 + 1], az = m.pos[i0 * 3 + 2];
    const bx = m.pos[i1 * 3], by = m.pos[i1 * 3 + 1], bz = m.pos[i1 * 3 + 2];
    const cx = m.pos[i2 * 3], cy = m.pos[i2 * 3 + 1], cz = m.pos[i2 * 3 + 2];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    for (const vi of [i0, i1, i2]) {
      acc[vi * 3] += nx;
      acc[vi * 3 + 1] += ny;
      acc[vi * 3 + 2] += nz;
    }
  }
  for (let i = 0; i < vCount; i++) {
    const nx = acc[i * 3], ny = acc[i * 3 + 1], nz = acc[i * 3 + 2];
    const len = Math.hypot(nx, ny, nz) || 1;
    m.nrm[i * 3] = nx / len;
    m.nrm[i * 3 + 1] = ny / len;
    m.nrm[i * 3 + 2] = nz / len;
  }
  return m;
}

/** Chamfered / beveled block (zero harsh razor edges, crisp UV projection). */
function createBeveledBox(w, h, d, bevel = 0.03, uvScale = 0.8) {
  const m = makeEmptyMesh();
  const hw = w * 0.5;
  const hh = h * 0.5;
  const hd = d * 0.5;
  const b = Math.min(bevel, hw * 0.35, hh * 0.35, hd * 0.35);

  // Build using an extruded 8-point chamfered octagon along Y with top/bottom bevel caps
  const ringProfile = [
    [-hw + b, -hd],
    [hw - b, -hd],
    [hw, -hd + b],
    [hw, hd - b],
    [hw - b, hd],
    [-hw + b, hd],
    [-hw, hd - b],
    [-hw, -hd + b],
  ];
  const yLevels = [
    { y: -hh, inset: b },
    { y: -hh + b, inset: 0 },
    { y: hh - b, inset: 0 },
    { y: hh, inset: b },
  ];

  // Perimeter arc lengths for clean UVs
  const ringPts = yLevels.map((lv) => {
    const scaleX = hw > 1e-4 ? (hw - lv.inset) / hw : 1;
    const scaleZ = hd > 1e-4 ? (hd - lv.inset) / hd : 1;
    return ringProfile.map(([x, z]) => [x * scaleX, lv.y, z * scaleZ]);
  });

  // Side strips (flat quads for crisp stonework/timber edges)
  const n = ringProfile.length;
  for (let ly = 0; ly < yLevels.length - 1; ly++) {
    const aRing = ringPts[ly];
    const bRing = ringPts[ly + 1];
    let uAcc = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const p0 = aRing[i], p1 = aRing[j], p2 = bRing[j], p3 = bRing[i];
      const segLen = Math.hypot(p1[0] - p0[0], p1[2] - p0[2]);
      const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
      const e2x = p3[0] - p0[0], e2y = p3[1] - p0[1], e2z = p3[2] - p0[2];
      const nx = e2y * e1z - e2z * e1y;
      const ny = e2z * e1x - e2x * e1z;
      const nz = e2x * e1y - e2y * e1x;
      const u0 = uAcc * uvScale;
      const u1 = (uAcc + segLen) * uvScale;
      const v0 = (p0[1] + hh) * uvScale;
      const v1 = (p3[1] + hh) * uvScale;
      const i0 = pushVertex(m, p0[0], p0[1], p0[2], nx, ny, nz, u0, v0);
      const i1 = pushVertex(m, p1[0], p1[1], p1[2], nx, ny, nz, u1, v0);
      const i2 = pushVertex(m, p2[0], p2[1], p2[2], nx, ny, nz, u1, v1);
      const i3 = pushVertex(m, p3[0], p3[1], p3[2], nx, ny, nz, u0, v1);
      // Outward winding check (dot with midpoint from center)
      const mx = (p0[0] + p1[0] + p2[0] + p3[0]) * 0.25;
      const my = (p0[1] + p1[1] + p2[1] + p3[1]) * 0.25;
      const mz = (p0[2] + p1[2] + p2[2] + p3[2]) * 0.25;
      if (nx * mx + ny * my + nz * mz >= 0) {
        pushQuad(m, i0, i3, i2, i1);
      } else {
        // Flip normal + winding
        for (const vi of [i0, i1, i2, i3]) {
          m.nrm[vi * 3] = -m.nrm[vi * 3];
          m.nrm[vi * 3 + 1] = -m.nrm[vi * 3 + 1];
          m.nrm[vi * 3 + 2] = -m.nrm[vi * 3 + 2];
        }
        pushQuad(m, i0, i1, i2, i3);
      }
      uAcc += segLen;
    }
  }

  // Top cap (+Y)
  const topRing = ringPts[ringPts.length - 1];
  const topC = pushVertex(m, 0, hh, 0, 0, 1, 0, 0.5, 0.5);
  const topIds = topRing.map(([x, y, z]) =>
    pushVertex(m, x, y, z, 0, 1, 0, 0.5 + x * uvScale * 0.5, 0.5 + z * uvScale * 0.5),
  );
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    pushTri(m, topC, topIds[j], topIds[i]);
  }

  // Bottom cap (-Y)
  const botRing = ringPts[0];
  const botC = pushVertex(m, 0, -hh, 0, 0, -1, 0, 0.5, 0.5);
  const botIds = botRing.map(([x, y, z]) =>
    pushVertex(m, x, y, z, 0, -1, 0, 0.5 + x * uvScale * 0.5, 0.5 + z * uvScale * 0.5),
  );
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    pushTri(m, botC, botIds[i], botIds[j]);
  }

  return m;
}

/** Revolved lathe mesh from profile [{ r, y, v? }] around Y axis. */
function createLathe(profile, radialSegs = 16, opts = {}) {
  const {
    capTop = true,
    capBottom = true,
    uvRepeatU = 1,
    sculptFn = null,
    smooth = true,
  } = opts;
  const m = makeEmptyMesh();
  const rings = [];

  for (let p = 0; p < profile.length; p++) {
    const pt = profile[p];
    const vCoord = pt.v ?? p / Math.max(1, profile.length - 1);
    const ring = [];
    for (let s = 0; s <= radialSegs; s++) {
      const uFrac = s / radialSegs;
      const ang = uFrac * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      let x = ca * pt.r;
      let y = pt.y;
      let z = sa * pt.r;
      if (sculptFn) {
        [x, y, z] = sculptFn(x, y, z, ang, vCoord, p);
      }
      ring.push(pushVertex(m, x, y, z, ca, 0, sa, uFrac * uvRepeatU, vCoord));
    }
    rings.push(ring);
  }

  for (let p = 0; p < rings.length - 1; p++) {
    for (let s = 0; s < radialSegs; s++) {
      const a = rings[p][s];
      const b = rings[p][s + 1];
      const c = rings[p + 1][s + 1];
      const d = rings[p + 1][s];
      pushQuad(m, a, d, c, b);
    }
  }

  if (capBottom && profile[0].r > 1e-4) {
    const y0 = profile[0].y;
    const cIdx = pushVertex(m, 0, y0, 0, 0, -1, 0, 0.5, 0.5);
    const r0 = [];
    for (let s = 0; s < radialSegs; s++) {
      const ang = (s / radialSegs) * Math.PI * 2;
      let x = Math.cos(ang) * profile[0].r;
      let y = y0;
      let z = Math.sin(ang) * profile[0].r;
      if (sculptFn) [x, y, z] = sculptFn(x, y, z, ang, 0, 0);
      r0.push(pushVertex(m, x, y, z, 0, -1, 0, 0.5 + 0.45 * Math.cos(ang), 0.5 + 0.45 * Math.sin(ang)));
    }
    for (let s = 0; s < radialSegs; s++) {
      pushTri(m, cIdx, r0[s], r0[(s + 1) % radialSegs]);
    }
  }

  if (capTop && profile[profile.length - 1].r > 1e-4) {
    const last = profile[profile.length - 1];
    const cIdx = pushVertex(m, 0, last.y, 0, 0, 1, 0, 0.5, 0.5);
    const rN = [];
    for (let s = 0; s < radialSegs; s++) {
      const ang = (s / radialSegs) * Math.PI * 2;
      let x = Math.cos(ang) * last.r;
      let y = last.y;
      let z = Math.sin(ang) * last.r;
      if (sculptFn) [x, y, z] = sculptFn(x, y, z, ang, 1, profile.length - 1);
      rN.push(pushVertex(m, x, y, z, 0, 1, 0, 0.5 + 0.45 * Math.cos(ang), 0.5 + 0.45 * Math.sin(ang)));
    }
    for (let s = 0; s < radialSegs; s++) {
      pushTri(m, cIdx, rN[(s + 1) % radialSegs], rN[s]);
    }
  }

  return recomputeFlatOrSmoothNormals(m, smooth);
}

/** Sculpted ellipsoid / dome with custom surface relief callback. */
function createSculptedSphere(rx, ry, rz, rings = 12, segs = 16, sculptFn = null) {
  const m = makeEmptyMesh();
  const grid = [];
  for (let r = 0; r <= rings; r++) {
    const v = r / rings;
    const phi = v * Math.PI;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    const row = [];
    for (let s = 0; s <= segs; s++) {
      const u = s / segs;
      const theta = u * Math.PI * 2;
      let x = sinP * Math.cos(theta) * rx;
      let y = cosP * ry;
      let z = sinP * Math.sin(theta) * rz;
      if (sculptFn) {
        [x, y, z] = sculptFn(x, y, z, u, v, theta, phi);
      }
      row.push(pushVertex(m, x, y, z, x / (rx || 1), y / (ry || 1), z / (rz || 1), u * 2, v * 2));
    }
    grid.push(row);
  }
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segs; s++) {
      const a = grid[r][s];
      const b = grid[r + 1][s];
      const c = grid[r + 1][s + 1];
      const d = grid[r][s + 1];
      if (r > 0) pushTri(m, a, d, b);
      if (r < rings - 1) pushTri(m, d, c, b);
    }
  }
  return recomputeFlatOrSmoothNormals(m, true);
}

/** Swept tube along a 3D polyline with variable radius & optional twist. */
function createTube(points, radiusFn, radialSegs = 8, capEnds = true) {
  const m = makeEmptyMesh();
  const rings = [];
  let prevUp = [0, 1, 0];

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const pPrev = points[Math.max(0, i - 1)];
    const pNext = points[Math.min(points.length - 1, i + 1)];
    let tx = pNext[0] - pPrev[0];
    let ty = pNext[1] - pPrev[1];
    let tz = pNext[2] - pPrev[2];
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl;
    ty /= tl;
    tz /= tl;

    if (Math.abs(tx * prevUp[0] + ty * prevUp[1] + tz * prevUp[2]) > 0.94) {
      prevUp = [1, 0, 0];
    }
    // side = normalize(cross(tangent, up))
    let sx = ty * prevUp[2] - tz * prevUp[1];
    let sy = tz * prevUp[0] - tx * prevUp[2];
    let sz = tx * prevUp[1] - ty * prevUp[0];
    const sl = Math.hypot(sx, sy, sz) || 1;
    sx /= sl;
    sy /= sl;
    sz /= sl;
    // binormal = cross(side, tangent)
    const bx = sy * tz - sz * ty;
    const by = sz * tx - sx * tz;
    const bz = sx * ty - sy * tx;
    prevUp = [bx, by, bz];

    const t = i / Math.max(1, points.length - 1);
    const rad = typeof radiusFn === "function" ? radiusFn(t, i) : radiusFn;
    const ring = [];
    for (let s = 0; s <= radialSegs; s++) {
      const ang = (s / radialSegs) * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const nx = sx * ca + bx * sa;
      const ny = sy * ca + by * sa;
      const nz = sz * ca + bz * sa;
      ring.push(
        pushVertex(
          m,
          p[0] + nx * rad,
          p[1] + ny * rad,
          p[2] + nz * rad,
          nx,
          ny,
          nz,
          s / radialSegs,
          t * 3,
        ),
      );
    }
    rings.push(ring);
  }

  for (let i = 0; i < rings.length - 1; i++) {
    for (let s = 0; s < radialSegs; s++) {
      pushQuad(m, rings[i][s], rings[i + 1][s], rings[i + 1][s + 1], rings[i][s + 1]);
    }
  }

  if (capEnds && rings.length >= 2) {
    const startP = points[0];
    const endP = points[points.length - 1];
    const c0 = pushVertex(m, startP[0], startP[1], startP[2], 0, -1, 0, 0.5, 0.5);
    const c1 = pushVertex(m, endP[0], endP[1], endP[2], 0, 1, 0, 0.5, 0.5);
    for (let s = 0; s < radialSegs; s++) {
      pushTri(m, c0, rings[0][s + 1], rings[0][s]);
      pushTri(m, c1, rings[rings.length - 1][s], rings[rings.length - 1][s + 1]);
    }
  }

  return recomputeFlatOrSmoothNormals(m, true);
}

/** Toothed mechanical brass gear wheel centered on Z axis. */
function createGear(innerR, outerR, teeth, thickness) {
  const m = makeEmptyMesh();
  const segs = teeth * 4;
  const hz = thickness * 0.5;
  const ringPts = [];
  for (let i = 0; i < segs; i++) {
    const ang = (i / segs) * Math.PI * 2;
    const isTooth = i % 4 === 1 || i % 4 === 2;
    const r = isTooth ? outerR : innerR;
    ringPts.push([Math.cos(ang) * r, Math.sin(ang) * r]);
  }
  // Front & back faces
  const fC = pushVertex(m, 0, 0, hz, 0, 0, 1, 0.5, 0.5);
  const bC = pushVertex(m, 0, 0, -hz, 0, 0, -1, 0.5, 0.5);
  const fIds = ringPts.map(([x, y]) => pushVertex(m, x, y, hz, 0, 0, 1, 0.5 + x, 0.5 + y));
  const bIds = ringPts.map(([x, y]) => pushVertex(m, x, y, -hz, 0, 0, -1, 0.5 + x, 0.5 + y));
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    pushTri(m, fC, fIds[i], fIds[j]);
    pushTri(m, bC, bIds[j], bIds[i]);
    // Side tooth edge
    const [x0, y0] = ringPts[i];
    const [x1, y1] = ringPts[j];
    const dx = x1 - x0, dy = y1 - y0;
    const nx = dy, ny = -dx;
    const s0 = pushVertex(m, x0, y0, -hz, nx, ny, 0, i / segs, 0);
    const s1 = pushVertex(m, x1, y1, -hz, nx, ny, 0, (i + 1) / segs, 0);
    const s2 = pushVertex(m, x1, y1, hz, nx, ny, 0, (i + 1) / segs, 1);
    const s3 = pushVertex(m, x0, y0, hz, nx, ny, 0, i / segs, 1);
    pushQuad(m, s0, s1, s2, s3);
  }
  return m;
}

/** Rippled swallowtail guild pennant mesh extending along +X from pole at x=0. */
function createSwallowtailPennant(length = 0.82, height = 0.36, segsX = 8) {
  const m = makeEmptyMesh();
  const topIds = [];
  const midIds = [];
  const botIds = [];
  for (let i = 0; i <= segsX; i++) {
    const t = i / segsX;
    const x = t * length;
    const zWave = Math.sin(t * Math.PI * 2.1) * 0.08 * t;
    const taper = 1.0 - t * 0.16;
    const halfH = height * 0.5 * taper;
    const midX = i === segsX ? x - length * 0.22 : x;
    topIds.push(pushVertex(m, x, halfH, zWave, 0, 0, 1, t, 0));
    midIds.push(pushVertex(m, midX, 0, zWave * 1.1, 0, 0, 1, t * 0.9, 0.5));
    botIds.push(pushVertex(m, x, -halfH, zWave, 0, 0, 1, t, 1));
  }
  // Both front and back faces for double-sided visibility without backface culling issues
  for (let i = 0; i < segsX; i++) {
    pushQuad(m, topIds[i], midIds[i], midIds[i + 1], topIds[i + 1]);
    pushQuad(m, midIds[i], botIds[i], botIds[i + 1], midIds[i + 1]);
    // Back face
    pushQuad(m, topIds[i + 1], midIds[i + 1], midIds[i], topIds[i]);
    pushQuad(m, midIds[i + 1], botIds[i + 1], botIds[i], midIds[i]);
  }
  return recomputeFlatOrSmoothNormals(m, true);
}

// ── GLB Binary Builder & Writer ──────────────────────────────────────────────

const TYPE_NUM_COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

class GlbBuilder {
  constructor() {
    this.chunks = [];
    this.byteLength = 0;
    this.bufferViews = [];
    this.accessors = [];
    this.images = [];
    this.textures = [];
    this.materials = [];
    this.meshes = [];
    this.nodes = [];
    this.animations = [];
  }

  appendRaw(buf, target) {
    const pad = (4 - (this.byteLength % 4)) % 4;
    if (pad > 0) {
      this.chunks.push(Buffer.alloc(pad, 0));
      this.byteLength += pad;
    }
    const byteOffset = this.byteLength;
    const raw = Buffer.isBuffer(buf)
      ? buf
      : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
    this.chunks.push(raw);
    this.byteLength += raw.length;
    const bv = { buffer: 0, byteOffset, byteLength: raw.length };
    if (target !== undefined) bv.target = target;
    const idx = this.bufferViews.length;
    this.bufferViews.push(bv);
    return idx;
  }

  appendAccessor(typedArray, type, componentType, target, computeMinMax = false) {
    const numComp = TYPE_NUM_COMPONENTS[type];
    const count = typedArray.length / numComp;
    const bvIdx = this.appendRaw(typedArray, target);
    const acc = { bufferView: bvIdx, componentType, count, type };
    if (computeMinMax && count > 0) {
      const min = new Array(numComp).fill(Infinity);
      const max = new Array(numComp).fill(-Infinity);
      for (let i = 0; i < count; i++) {
        for (let c = 0; c < numComp; c++) {
          const val = typedArray[i * numComp + c];
          if (val < min[c]) min[c] = val;
          if (val > max[c]) max[c] = val;
        }
      }
      acc.min = min;
      acc.max = max;
    }
    const idx = this.accessors.length;
    this.accessors.push(acc);
    return idx;
  }

  addTexture(name, pngBytes, mimeType = "image/png") {
    const bvIdx = this.appendRaw(pngBytes, undefined);
    const imgIdx = this.images.length;
    this.images.push({ bufferView: bvIdx, mimeType, name });
    const texIdx = this.textures.length;
    this.textures.push({ sampler: 0, source: imgIdx });
    return texIdx;
  }

  addMaterial({
    name,
    baseColorTexture,
    baseColorFactor = [1, 1, 1, 1],
    metallicFactor = 0.05,
    roughnessFactor = 0.78,
    emissiveTexture = undefined,
    emissiveFactor = undefined,
    doubleSided = false,
  }) {
    const mat = {
      name,
      pbrMetallicRoughness: {
        baseColorFactor,
        metallicFactor,
        roughnessFactor,
      },
    };
    if (baseColorTexture !== undefined) {
      mat.pbrMetallicRoughness.baseColorTexture = { index: baseColorTexture };
    }
    if (emissiveTexture !== undefined) {
      mat.emissiveTexture = { index: emissiveTexture };
    }
    if (emissiveFactor !== undefined) {
      mat.emissiveFactor = emissiveFactor;
    }
    if (doubleSided) {
      mat.doubleSided = true;
    }
    const idx = this.materials.length;
    this.materials.push(mat);
    return idx;
  }

  /** Add a glTF mesh containing one or more { geo, material } primitives. */
  addMesh(name, primitivesSpec) {
    const primitives = [];
    for (const { geo, material } of primitivesSpec) {
      if (!geo || geo.pos.length === 0 || geo.idx.length === 0) continue;
      const vCount = geo.pos.length / 3;
      const posArr = new Float32Array(geo.pos);
      const nrmArr = new Float32Array(geo.nrm);
      const uvArr = new Float32Array(geo.uv);
      const useU32 = vCount > 65535;
      const idxArr = useU32 ? new Uint32Array(geo.idx) : new Uint16Array(geo.idx);

      const posAcc = this.appendAccessor(posArr, "VEC3", COMP_FLOAT, TARGET_ARRAY_BUFFER, true);
      const nrmAcc = this.appendAccessor(nrmArr, "VEC3", COMP_FLOAT, TARGET_ARRAY_BUFFER, false);
      const uvAcc = this.appendAccessor(uvArr, "VEC2", COMP_FLOAT, TARGET_ARRAY_BUFFER, false);
      const idxAcc = this.appendAccessor(
        idxArr,
        "SCALAR",
        useU32 ? COMP_UNSIGNED_INT : COMP_UNSIGNED_SHORT,
        TARGET_ELEMENT_ARRAY_BUFFER,
        false,
      );
      primitives.push({
        attributes: {
          POSITION: posAcc,
          NORMAL: nrmAcc,
          TEXCOORD_0: uvAcc,
        },
        indices: idxAcc,
        material,
      });
    }
    const idx = this.meshes.length;
    this.meshes.push({ name, primitives });
    return idx;
  }

  addNode(spec) {
    const idx = this.nodes.length;
    this.nodes.push(spec);
    return idx;
  }

  addAnimation(name, times, tracks) {
    const inputAcc = this.appendAccessor(new Float32Array(times), "SCALAR", COMP_FLOAT, undefined, true);
    const samplers = [];
    const channels = [];
    for (const track of tracks) {
      let arr;
      let accType;
      if (track.path === "rotation") {
        arr = new Float32Array(track.keyframes.length * 4);
        for (let i = 0; i < track.keyframes.length; i++) {
          const [rx, ry, rz] = track.keyframes[i];
          const [qx, qy, qz, qw] = eulerToQuat(rx, ry, rz);
          arr[i * 4 + 0] = qx;
          arr[i * 4 + 1] = qy;
          arr[i * 4 + 2] = qz;
          arr[i * 4 + 3] = qw;
        }
        accType = "VEC4";
      } else {
        arr = new Float32Array(track.keyframes.length * 3);
        for (let i = 0; i < track.keyframes.length; i++) {
          const [x, y, z] = track.keyframes[i];
          arr[i * 3 + 0] = x;
          arr[i * 3 + 1] = y;
          arr[i * 3 + 2] = z;
        }
        accType = "VEC3";
      }
      const outAcc = this.appendAccessor(arr, accType, COMP_FLOAT, undefined, false);
      const sIdx = samplers.length;
      samplers.push({ input: inputAcc, interpolation: "LINEAR", output: outAcc });
      channels.push({ sampler: sIdx, target: { node: track.node, path: track.path } });
    }
    this.animations.push({ name, channels, samplers });
  }

  writeGlb(filePath, rootNodes, generator = "Critter Siege AAA Sculpted Asset Builder v1.0") {
    const pad = (4 - (this.byteLength % 4)) % 4;
    if (pad > 0) {
      this.chunks.push(Buffer.alloc(pad, 0));
      this.byteLength += pad;
    }
    const binBuf = Buffer.concat(this.chunks);

    const gltf = {
      asset: { generator, version: "2.0" },
      scene: 0,
      scenes: [{ name: "Scene", nodes: rootNodes }],
      nodes: this.nodes,
      meshes: this.meshes,
      materials: this.materials,
      textures: this.textures,
      images: this.images,
      samplers: [
        { magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 },
      ],
      accessors: this.accessors,
      bufferViews: this.bufferViews,
      buffers: [{ byteLength: binBuf.length }],
    };
    if (this.animations.length > 0) {
      gltf.animations = this.animations;
    }

    const jsonRaw = Buffer.from(JSON.stringify(gltf), "utf8");
    const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
    const jsonChunk = Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]);

    const binPad = (4 - (binBuf.length % 4)) % 4;
    const binChunk = Buffer.concat([binBuf, Buffer.alloc(binPad, 0x00)]);

    const totalLen = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
    const header = Buffer.alloc(12);
    header.writeUInt32LE(GLB_MAGIC, 0);
    header.writeUInt32LE(GLB_VERSION, 4);
    header.writeUInt32LE(totalLen, 8);

    const jsonHdr = Buffer.alloc(8);
    jsonHdr.writeUInt32LE(jsonChunk.length, 0);
    jsonHdr.writeUInt32LE(CHUNK_JSON, 4);

    const binHdr = Buffer.alloc(8);
    binHdr.writeUInt32LE(binChunk.length, 0);
    binHdr.writeUInt32LE(CHUNK_BIN, 4);

    const out = Buffer.concat([header, jsonHdr, jsonChunk, binHdr, binChunk]);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, out);
    return out.length;
  }
}

// ── 1. Ironback Tortoise Dreadnought Boss (`ironback_boss.glb`) ──────────────

function buildIronbackBossGlb() {
  const b = new GlbBuilder();

  const texCarapace = b.addTexture("ironback_carapace", paintCarapaceScutePng());
  const texBronze = b.addTexture("ironback_bronze", paintRivetedBronzePng());
  const texStone = b.addTexture("ironback_stone", paintSandstoneMasonryPng());
  const texScales = b.addTexture("ironback_scales", paintTortoiseScalePng());
  const texRunes = b.addTexture("ironback_runes", paintMoltenRunePng());
  const texIron = b.addTexture("ironback_iron", paintIronMetalPng());

  const matCarapace = b.addMaterial({
    name: "IronbackCarapace",
    baseColorTexture: texCarapace,
    metallicFactor: 0.08,
    roughnessFactor: 0.82,
  });
  const matBronze = b.addMaterial({
    name: "IronbackBronze",
    baseColorTexture: texBronze,
    metallicFactor: 0.42,
    roughnessFactor: 0.46,
  });
  const matStone = b.addMaterial({
    name: "IronbackBattlementStone",
    baseColorTexture: texStone,
    metallicFactor: 0.04,
    roughnessFactor: 0.88,
  });
  const matScales = b.addMaterial({
    name: "IronbackScales",
    baseColorTexture: texScales,
    metallicFactor: 0.04,
    roughnessFactor: 0.78,
  });
  const matRunes = b.addMaterial({
    name: "IronbackMoltenRunes",
    baseColorTexture: texRunes,
    emissiveTexture: texRunes,
    emissiveFactor: [1.0, 0.58, 0.14],
    metallicFactor: 0.1,
    roughnessFactor: 0.35,
  });
  const matIron = b.addMaterial({
    name: "IronbackDarkIron",
    baseColorTexture: texIron,
    metallicFactor: 0.35,
    roughnessFactor: 0.56,
  });

  // Body pivot sits at y = 1.40 so shell bottom hovers ~0.68m above ground and legs root cleanly at y = 0.
  const BODY_Y = 1.40;

  // --- BODY: Domed stone-and-moss carapace + lower plastron + riveted bronze skirt + battlements + ladders + tail ---
  const carapaceDome = createSculptedSphere(1.74, 1.18, 2.02, 14, 24, (x, y, z, u, v, theta, phi) => {
    // Flatten lower hemisphere into sturdy tortoise plastron base
    if (y < -0.18) {
      y = -0.18 + (y + 0.18) * 0.38;
    }
    // Faceted polygonal scute bosses on upper dome
    if (y > -0.05) {
      const scute = Math.abs(Math.sin(theta * 5.0)) * Math.sin(phi * 3.0);
      const scale = 1.0 + 0.045 * scute;
      x *= scale;
      z *= scale;
      y += 0.03 * scute;
    }
    return [x, y, z];
  });

  // Lower belly plastron shield
  const plastron = applyTranslateRotateScale(
    createBeveledBox(2.25, 0.36, 2.65, 0.12, 0.6),
    0, -0.44, 0.04,
  );

  // Riveted bronze carapace skirt armor plates ringing the perimeter
  const bronzeParts = [];
  const plateCount = 14;
  for (let i = 0; i < plateCount; i++) {
    const ang = (i / plateCount) * Math.PI * 2;
    const px = Math.sin(ang) * 1.66;
    const pz = Math.cos(ang) * 1.94;
    const plate = applyTranslateRotateScale(
      createBeveledBox(0.62, 0.44, 0.16, 0.03, 1.1),
      px, -0.08, pz,
      -0.28, ang, 0,
    );
    bronzeParts.push(plate);
  }

  // Brass steam exhaust pipes arching out of upper shell flanks
  for (const side of [-1, 1]) {
    const pipe = createTube(
      [
        [side * 1.02, 0.56, 0.48],
        [side * 1.26, 0.72, 0.42],
        [side * 1.38, 0.58, 0.35],
        [side * 1.36, 0.28, 0.30],
      ],
      0.065,
      8,
    );
    bronzeParts.push(pipe);

    const rearPipe = createTube(
      [
        [side * 0.96, 0.52, -0.68],
        [side * 1.24, 0.68, -0.78],
        [side * 1.32, 0.45, -0.84],
      ],
      0.055,
      8,
    );
    bronzeParts.push(rearPipe);
  }

  // Crenellated sandstone fortress battlements & corner bastion watch-turrets atop carapace rim
  const stoneParts = [];
  // Front & side parapet walls + merlons
  const wallPositions = [
    // Front ridge crest above neck
    { x: 0, y: 0.68, z: 1.16, w: 1.26, h: 0.36, d: 0.24, ry: 0, merlons: 4 },
    // Left flank curtain wall
    { x: -1.36, y: 0.34, z: -0.18, w: 1.56, h: 0.42, d: 0.22, ry: Math.PI * 0.5, merlons: 5 },
    // Right flank curtain wall
    { x: 1.36, y: 0.34, z: -0.18, w: 1.56, h: 0.42, d: 0.22, ry: Math.PI * 0.5, merlons: 5 },
    // Rear fortress rampart
    { x: 0, y: 0.38, z: -1.52, w: 1.72, h: 0.42, d: 0.24, ry: 0, merlons: 5 },
  ];
  for (const wp of wallPositions) {
    stoneParts.push(
      applyTranslateRotateScale(createBeveledBox(wp.w, wp.h, wp.d, 0.025, 1.2), wp.x, wp.y, wp.z, 0, wp.ry, 0),
    );
    for (let m = 0; m < wp.merlons; m++) {
      const f = wp.merlons > 1 ? (m / (wp.merlons - 1) - 0.5) * (wp.w - 0.22) : 0;
      const mx = wp.x + Math.cos(wp.ry) * f;
      const mz = wp.z - Math.sin(wp.ry) * f;
      stoneParts.push(
        applyTranslateRotateScale(
          createBeveledBox(0.18, 0.16, wp.d * 1.04, 0.02, 1.2),
          mx, wp.y + wp.h * 0.5 + 0.07, mz,
          0, wp.ry, 0,
        ),
      );
    }
  }
  // 4 mini corner bastion towers anchored to carapace flanks
  const bastions = [
    [-1.34, 0.44, 0.66],
    [1.34, 0.44, 0.66],
    [-1.22, 0.40, -1.24],
    [1.22, 0.40, -1.24],
  ];
  for (const [bx, by, bz] of bastions) {
    stoneParts.push(applyTranslateRotateScale(createBeveledBox(0.46, 0.66, 0.46, 0.03, 1.1), bx, by, bz));
    // 4 corner merlons on each mini-bastion
    for (const dx of [-0.16, 0.16]) {
      for (const dz of [-0.16, 0.16]) {
        stoneParts.push(
          applyTranslateRotateScale(createBeveledBox(0.13, 0.14, 0.13, 0.015, 1.2), bx + dx, by + 0.39, bz + dz),
        );
      }
    }
  }

  // Wrought-iron siege ladders leaning up left & right shell flanks
  const ironParts = [];
  for (const side of [-1, 1]) {
    for (const dz of [-0.12, 0.12]) {
      ironParts.push(
        applyTranslateRotateScale(
          createBeveledBox(0.035, 0.88, 0.035, 0.008),
          side * 1.38, 0.42, 0.12 + dz,
          0, 0, side * 0.34,
        ),
      );
    }
    for (let r = 0; r < 5; r++) {
      const f = (r / 4 - 0.5) * 0.72;
      ironParts.push(
        applyTranslateRotateScale(
          createBeveledBox(0.03, 0.03, 0.26, 0.006),
          side * (1.38 - f * 0.34), 0.42 + f * 0.94, 0.12,
        ),
      );
    }
  }

  // Chunky armored tortoise tail at -Z
  const tailGeo = createTube(
    [
      [0, -0.30, -1.65],
      [0, -0.34, -2.02],
      [0, -0.38, -2.35],
    ],
    (t) => 0.34 * (1 - t * 0.78),
    10,
  );

  const bodyMeshIdx = b.addMesh("body_mesh", [
    { geo: mergeMeshes([carapaceDome, plastron]), material: matCarapace },
    { geo: mergeMeshes(bronzeParts), material: matBronze },
    { geo: mergeMeshes(stoneParts), material: matStone },
    { geo: mergeMeshes(ironParts), material: matIron },
    { geo: tailGeo, material: matScales },
  ]);

  // --- RUNE SEAMS: Glowing molten amber seams along shell ridge and scute joints ---
  const runeParts = [];
  // Upper crown ring rune seam
  const crownPts = [];
  for (let i = 0; i <= 20; i++) {
    const a = (i / 20) * Math.PI * 2;
    crownPts.push([Math.cos(a) * 1.18, 0.74, Math.sin(a) * 1.38]);
  }
  runeParts.push(createTube(crownPts, 0.048, 6, false));
  // 6 radiating scute seam veins descending the dome
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.3;
    const ca = Math.cos(a), sa = Math.sin(a);
    runeParts.push(
      createTube(
        [
          [ca * 0.65, 1.02, sa * 0.76],
          [ca * 1.16, 0.74, sa * 1.36],
          [ca * 1.54, 0.24, sa * 1.80],
        ],
        0.042,
        6,
      ),
    );
  }
  // Dual glowing turret furnace socket collars
  for (const side of [-1, 1]) {
    const fPts = [];
    for (let i = 0; i <= 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      fPts.push([side * 0.68 + Math.cos(a) * 0.42, 0.96, 0.16 + Math.sin(a) * 0.42]);
    }
    runeParts.push(createTube(fPts, 0.055, 6, false));
  }
  const runeMeshIdx = b.addMesh("rune_seams_mesh", [
    { geo: mergeMeshes(runeParts), material: matRunes },
  ]);

  // --- HEAD: Sculpted armored tortoise head + neck collar + glowing amber eyes (+Z forward) ---
  const neckGeo = createTube(
    [
      [0, 0.0, -0.18],
      [0, -0.02, 0.18],
      [0, 0.02, 0.48],
    ],
    (t) => 0.48 - t * 0.08,
    12,
  );
  const skullGeo = applyTranslateRotateScale(
    createSculptedSphere(0.46, 0.39, 0.56, 10, 14, (x, y, z) => {
      // Taper snout forward (+Z) and flatten underside jaw
      if (z > 0.1) {
        const t = (z - 0.1) / 0.46;
        x *= 1 - t * 0.28;
        y -= t * 0.06;
      }
      if (y < -0.15) y = -0.15 + (y + 0.15) * 0.45;
      return [x, y, z];
    }),
    0, 0.06, 0.52,
  );
  const beakGeo = applyTranslateRotateScale(
    createBeveledBox(0.32, 0.22, 0.24, 0.05),
    0, -0.05, 0.96,
    0.26, 0, 0,
  );
  const browL = applyTranslateRotateScale(createBeveledBox(0.24, 0.10, 0.30, 0.03), -0.24, 0.23, 0.66, 0.18, -0.18, -0.22);
  const browR = applyTranslateRotateScale(createBeveledBox(0.24, 0.10, 0.30, 0.03), 0.24, 0.23, 0.66, 0.18, 0.18, 0.22);
  const neckCollar = applyTranslateRotateScale(
    createLathe(
      [
        { r: 0.56, y: -0.20 },
        { r: 0.60, y: 0.0 },
        { r: 0.54, y: 0.20 },
      ],
      14,
    ),
    0, 0.0, -0.04,
    Math.PI * 0.5, 0, 0,
  );
  const eyeL = applyTranslateRotateScale(createSculptedSphere(0.085, 0.065, 0.085, 6, 8), -0.28, 0.13, 0.74);
  const eyeR = applyTranslateRotateScale(createSculptedSphere(0.085, 0.065, 0.085, 6, 8), 0.28, 0.13, 0.74);

  const headMeshIdx = b.addMesh("head_mesh", [
    { geo: mergeMeshes([neckGeo, skullGeo, beakGeo, browL, browR]), material: matScales },
    { geo: neckCollar, material: matBronze },
    { geo: mergeMeshes([eyeL, eyeR]), material: matRunes },
  ]);

  // --- TURRETS: Symmetrical Brass Mortar Turrets with toothed elevation gears & furnace glow ---
  function buildTurretMesh(sideSign) {
    // Base gimbal drum
    const baseRing = createLathe(
      [
        { r: 0.46, y: 0.0 },
        { r: 0.44, y: 0.14 },
        { r: 0.38, y: 0.24 },
      ],
      14,
    );
    // Twin vertical trunnion cheeks
    const cheekL = applyTranslateRotateScale(createBeveledBox(0.11, 0.56, 0.54, 0.02), -0.28, 0.42, -0.02);
    const cheekR = applyTranslateRotateScale(createBeveledBox(0.11, 0.56, 0.54, 0.02), 0.28, 0.42, -0.02);
    // Toothed brass elevation gears on outer cheeks
    const gearL = applyTranslateRotateScale(createGear(0.17, 0.22, 10, 0.06), -0.36, 0.48, -0.02, 0, Math.PI * 0.5, 0);
    const gearR = applyTranslateRotateScale(createGear(0.17, 0.22, 10, 0.06), 0.36, 0.48, -0.02, 0, Math.PI * 0.5, 0);

    // Flared brass mortar barrel pitched upward ~36 deg toward +Z (aiming forward & high)
    const barrelLathe = createLathe(
      [
        { r: 0.27, y: -0.30 },
        { r: 0.29, y: -0.10 },
        { r: 0.24, y: 0.18 },
        { r: 0.22, y: 0.54 },
        { r: 0.27, y: 0.63 }, // reinforced muzzle ring
        { r: 0.27, y: 0.74 },
        { r: 0.20, y: 0.75 }, // inner lip
        { r: 0.18, y: 0.48 }, // recessed bore
      ],
      16,
      { capTop: true, capBottom: true },
    );
    const barrelPitched = applyTranslateRotateScale(
      barrelLathe,
      0, 0.56, 0.16,
      Math.PI * 0.30, // pitches barrel up & forward (+Z, +Y) so max.y reaches ~3.40m
      sideSign * 0.08,
      0,
    );
    // Steam feed pipe curving along turret breech
    const breechPipe = createTube(
      [
        [sideSign * 0.16, 0.22, -0.26],
        [sideSign * 0.18, 0.64, -0.30],
        [sideSign * 0.06, 0.76, -0.06],
      ],
      0.042,
      7,
    );
    // Glowing furnace ember vent inside gimbal throat
    const emberCore = applyTranslateRotateScale(createSculptedSphere(0.18, 0.12, 0.18, 6, 10), 0, 0.24, 0.06);

    return b.addMesh(sideSign < 0 ? "turret_left_mesh" : "turret_right_mesh", [
      { geo: mergeMeshes([baseRing, cheekL, cheekR, gearL, gearR, barrelPitched, breechPipe]), material: matBronze },
      { geo: emberCore, material: matRunes },
    ]);
  }
  const turretLeftMeshIdx = buildTurretMesh(-1);
  const turretRightMeshIdx = buildTurretMesh(1);

  // --- LEGS: 4 Stout Armored Columnar Tortoise Legs rooted cleanly at world y = 0 ---
  // Each leg node pivot sits at y_local = -0.32 relative to body (world y = 1.08),
  // so leg geometry spans y = 0.16 down to y = -1.08 (world y = 0.00 exact!).
  function buildLegMesh(name, sideSign, frontSign) {
    const legCol = createLathe(
      [
        { r: 0.44, y: -1.08 }, // wide planted foot sole (world y = 0.00)
        { r: 0.42, y: -0.82 },
        { r: 0.37, y: -0.45 },
        { r: 0.40, y: -0.10 },
        { r: 0.44, y: 0.16 }, // upper hip socket
      ],
      14,
    );
    // Riveted hexagonal bronze knee-buckler shield on front/outer face
    const kneeShield = applyTranslateRotateScale(
      createBeveledBox(0.46, 0.44, 0.14, 0.06, 1.2),
      sideSign * 0.16, -0.44, frontSign * 0.36,
      0.12 * frontSign, sideSign * 0.42 * frontSign, 0,
    );
    // 4 heavy curved horn claws planted flush above y = -1.08 (world y >= 0.00)
    const claws = [];
    for (let c = 0; c < 4; c++) {
      const spread = (c - 1.5) * 0.36;
      const baseAng = (frontSign > 0 ? 0 : Math.PI) + spread * frontSign + sideSign * 0.18;
      const dx = Math.sin(baseAng);
      const dz = Math.cos(baseAng);
      const claw = createTube(
        [
          [dx * 0.34, -0.94, dz * 0.34],
          [dx * 0.46, -0.98, dz * 0.46],
          [dx * 0.54, -1.045, dz * 0.54],
        ],
        (t) => 0.072 * (1 - t * 0.72),
        6,
      );
      claws.push(claw);
    }
    return b.addMesh(`${name}_mesh`, [
      { geo: legCol, material: matScales },
      { geo: kneeShield, material: matBronze },
      { geo: mergeMeshes(claws), material: matStone },
    ]);
  }

  const legFLMesh = buildLegMesh("leg_fl", -1, 1);
  const legFRMesh = buildLegMesh("leg_fr", 1, 1);
  const legBLMesh = buildLegMesh("leg_bl", -1, -1);
  const legBRMesh = buildLegMesh("leg_br", 1, -1);

  // Assemble articulated scene node hierarchy
  const runeNode = b.addNode({ name: "rune_seams", mesh: runeMeshIdx, translation: [0, 0, 0] });
  const headNode = b.addNode({ name: "head", mesh: headMeshIdx, translation: [0, -0.26, 1.48] });
  const turretLNode = b.addNode({ name: "turret_left", mesh: turretLeftMeshIdx, translation: [-0.68, 0.90, 0.16] });
  const turretRNode = b.addNode({ name: "turret_right", mesh: turretRightMeshIdx, translation: [0.68, 0.90, 0.16] });
  const legFLNode = b.addNode({ name: "leg_fl", mesh: legFLMesh, translation: [-1.18, -0.32, 1.12] });
  const legFRNode = b.addNode({ name: "leg_fr", mesh: legFRMesh, translation: [1.18, -0.32, 1.12] });
  const legBLNode = b.addNode({ name: "leg_bl", mesh: legBLMesh, translation: [-1.14, -0.32, -1.04] });
  const legBRNode = b.addNode({ name: "leg_br", mesh: legBRMesh, translation: [1.14, -0.32, -1.04] });

  const bodyNode = b.addNode({
    name: "body",
    mesh: bodyMeshIdx,
    translation: [0, BODY_Y, 0],
    children: [
      runeNode,
      headNode,
      turretLNode,
      turretRNode,
      legFLNode,
      legFRNode,
      legBLNode,
      legBRNode,
    ],
  });

  // --- 4 Baked Animation Clips: Idle, Barrage, Slam, Stagger ---
  // 1. Idle (2.8s loop)
  b.addAnimation("Idle", [0.0, 0.7, 1.4, 2.1, 2.8], [
    {
      node: bodyNode,
      path: "translation",
      keyframes: [[0, BODY_Y, 0], [0, BODY_Y + 0.04, 0], [0, BODY_Y, 0], [0, BODY_Y - 0.03, 0], [0, BODY_Y, 0]],
    },
    {
      node: headNode,
      path: "rotation",
      keyframes: [[0, 0, 0], [-0.05, 0.14, 0.02], [0.02, 0, 0], [-0.04, -0.14, -0.02], [0, 0, 0]],
    },
    {
      node: turretLNode,
      path: "rotation",
      keyframes: [[0, 0, 0], [-0.04, 0.06, 0], [0, 0, 0], [0.03, -0.05, 0], [0, 0, 0]],
    },
    {
      node: turretRNode,
      path: "rotation",
      keyframes: [[0, 0, 0], [0.03, -0.06, 0], [0, 0, 0], [-0.04, 0.05, 0], [0, 0, 0]],
    },
    {
      node: runeNode,
      path: "scale",
      keyframes: [[1, 1, 1], [1.008, 1.01, 1.008], [1, 1, 1], [0.996, 0.996, 0.996], [1, 1, 1]],
    },
  ]);

  // 2. Barrage (1.2s): alternating dual turret mortar recoil + braced body crouch
  b.addAnimation("Barrage", [0.0, 0.22, 0.45, 0.72, 0.96, 1.2], [
    {
      node: bodyNode,
      path: "translation",
      keyframes: [
        [0, BODY_Y, 0],
        [0, BODY_Y - 0.10, -0.06],
        [0, BODY_Y - 0.04, 0],
        [0, BODY_Y - 0.11, -0.06],
        [0, BODY_Y - 0.03, 0],
        [0, BODY_Y, 0],
      ],
    },
    {
      node: turretLNode,
      path: "rotation",
      keyframes: [[0, 0, 0], [-0.28, -0.06, 0], [0.06, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]],
    },
    {
      node: turretRNode,
      path: "rotation",
      keyframes: [[0, 0, 0], [0, 0, 0], [0.05, 0, 0], [-0.28, 0.06, 0], [0.06, 0, 0], [0, 0, 0]],
    },
    {
      node: headNode,
      path: "rotation",
      keyframes: [[0, 0, 0], [-0.18, 0, 0], [-0.08, 0, 0], [-0.20, 0, 0], [-0.06, 0, 0], [0, 0, 0]],
    },
  ]);

  // 3. Slam (1.4s): seismic front rear-up -> heavy ground slam shock
  b.addAnimation("Slam", [0.0, 0.35, 0.62, 0.80, 1.05, 1.4], [
    {
      node: bodyNode,
      path: "translation",
      keyframes: [
        [0, BODY_Y, 0],
        [0, BODY_Y + 0.34, -0.14],
        [0, BODY_Y + 0.42, -0.16],
        [0, BODY_Y - 0.18, 0.10],
        [0, BODY_Y - 0.06, 0.03],
        [0, BODY_Y, 0],
      ],
    },
    {
      node: bodyNode,
      path: "rotation",
      keyframes: [[0, 0, 0], [-0.26, 0, 0], [-0.30, 0, 0], [0.12, 0, 0], [0.04, 0, 0], [0, 0, 0]],
    },
    {
      node: legFLNode,
      path: "rotation",
      keyframes: [[0, 0, 0], [-0.52, 0, 0.18], [-0.58, 0, 0.20], [0.14, 0, -0.05], [0, 0, 0], [0, 0, 0]],
    },
    {
      node: legFRNode,
      path: "rotation",
      keyframes: [[0, 0, 0], [-0.52, 0, -0.18], [-0.58, 0, -0.20], [0.14, 0, 0.05], [0, 0, 0], [0, 0, 0]],
    },
    {
      node: headNode,
      path: "rotation",
      keyframes: [[0, 0, 0], [-0.22, 0, 0], [-0.26, 0, 0], [0.18, 0, 0], [0.05, 0, 0], [0, 0, 0]],
    },
  ]);

  // 4. Stagger (1.1s): turret break / critical hit recoil & recovery
  b.addAnimation("Stagger", [0.0, 0.18, 0.44, 0.74, 1.1], [
    {
      node: bodyNode,
      path: "rotation",
      keyframes: [[0, 0, 0], [-0.18, 0.10, 0.12], [-0.08, -0.12, -0.10], [-0.04, 0.05, 0.04], [0, 0, 0]],
    },
    {
      node: bodyNode,
      path: "translation",
      keyframes: [[0, BODY_Y, 0], [0, BODY_Y - 0.12, -0.16], [0, BODY_Y - 0.08, -0.08], [0, BODY_Y - 0.03, -0.02], [0, BODY_Y, 0]],
    },
    {
      node: headNode,
      path: "rotation",
      keyframes: [[0, 0, 0], [-0.28, 0.34, -0.16], [0.14, -0.32, 0.16], [0.06, 0.12, -0.06], [0, 0, 0]],
    },
    {
      node: turretLNode,
      path: "rotation",
      keyframes: [[0, 0, 0], [0.22, -0.16, 0.18], [0.14, 0.10, -0.12], [0.05, 0, 0.04], [0, 0, 0]],
    },
    {
      node: turretRNode,
      path: "rotation",
      keyframes: [[0, 0, 0], [0.22, 0.16, -0.18], [0.14, -0.10, 0.12], [0.05, 0, -0.04], [0, 0, 0]],
    },
  ]);

  const outPath = path.join(MODELS_DIR, "ironback_boss.glb");
  const bytes = b.writeGlb(outPath, [bodyNode]);
  console.log(`[aaa-build] ironback_boss.glb -> ${bytes} bytes (9 articulated nodes, 4 animation clips)`);
}

// ── 2. Fortress Watchtower (`props/fortress_watchtower.glb`) ─────────────────

function buildFortressWatchtowerGlb() {
  const b = new GlbBuilder();

  const texStone = b.addTexture("fw_stone", paintSandstoneMasonryPng());
  const texOak = b.addTexture("fw_oak", paintBoltedOakPng());
  const texIron = b.addTexture("fw_iron", paintIronMetalPng());
  const texBronze = b.addTexture("fw_bronze", paintRivetedBronzePng());
  const texStucco = b.addTexture("fw_stucco", paintStuccoWallPng());
  const texPennant = b.addTexture("fw_pennant", paintGuildPennantPng());
  const texLantern = b.addTexture("fw_lantern", paintLanternGlowPng());
  const texRope = b.addTexture("fw_rope", paintHempRopePng());

  const matStone = b.addMaterial({ name: "TowerSandstone", baseColorTexture: texStone, roughnessFactor: 0.88, metallicFactor: 0.03 });
  const matOak = b.addMaterial({ name: "TowerOakTimber", baseColorTexture: texOak, roughnessFactor: 0.80, metallicFactor: 0.05 });
  const matIron = b.addMaterial({ name: "TowerWroughtIron", baseColorTexture: texIron, roughnessFactor: 0.56, metallicFactor: 0.35 });
  const matBronze = b.addMaterial({ name: "TowerBrassTrim", baseColorTexture: texBronze, roughnessFactor: 0.46, metallicFactor: 0.42 });
  const matStucco = b.addMaterial({ name: "TowerPlasterWall", baseColorTexture: texStucco, roughnessFactor: 0.90, metallicFactor: 0.02 });
  const matPennant = b.addMaterial({ name: "TowerGuildPennant", baseColorTexture: texPennant, roughnessFactor: 0.72, metallicFactor: 0.04, doubleSided: true });
  const matLantern = b.addMaterial({ name: "TowerLanternGlow", baseColorTexture: texLantern, emissiveTexture: texLantern, emissiveFactor: [1.0, 0.72, 0.25], roughnessFactor: 0.3 });
  const matRope = b.addMaterial({ name: "TowerHempRope", baseColorTexture: texRope, roughnessFactor: 0.92, metallicFactor: 0.02 });

  const stoneParts = [];
  const oakParts = [];
  const ironParts = [];
  const bronzeParts = [];
  const stuccoParts = [];
  const pennantParts = [];
  const lanternParts = [];
  const ropeParts = [];

  // TIER 1: Tapered chamfered sandstone base (y = 0.0 .. 1.62m)
  stoneParts.push(applyTranslateRotateScale(createBeveledBox(2.26, 0.32, 2.26, 0.08, 0.9), 0, 0.16, 0));
  stoneParts.push(applyTranslateRotateScale(createBeveledBox(2.08, 1.04, 2.08, 0.14, 0.9), 0, 0.82, 0));
  stoneParts.push(applyTranslateRotateScale(createBeveledBox(2.18, 0.26, 2.18, 0.06, 0.9), 0, 1.48, 0));

  // Stepped entry threshold & arched doorway on +Z face
  stoneParts.push(applyTranslateRotateScale(createBeveledBox(0.84, 0.12, 0.34, 0.02), 0, 0.06, 1.24));
  stoneParts.push(applyTranslateRotateScale(createBeveledBox(0.70, 0.10, 0.24, 0.02), 0, 0.17, 1.18));
  stoneParts.push(applyTranslateRotateScale(createBeveledBox(0.84, 0.92, 0.20, 0.06), 0, 0.66, 1.04));
  oakParts.push(applyTranslateRotateScale(createBeveledBox(0.56, 0.78, 0.12, 0.03), 0, 0.58, 1.09));
  ironParts.push(applyTranslateRotateScale(createBeveledBox(0.54, 0.06, 0.14, 0.01), 0, 0.74, 1.10));
  ironParts.push(applyTranslateRotateScale(createBeveledBox(0.54, 0.06, 0.14, 0.01), 0, 0.42, 1.10));

  // Twin base wall lanterns + coiled ropes at doorway corners
  for (const sx of [-1, 1]) {
    ironParts.push(applyTranslateRotateScale(createBeveledBox(0.08, 0.06, 0.22, 0.01), sx * 0.54, 0.88, 1.12));
    lanternParts.push(applyTranslateRotateScale(createBeveledBox(0.12, 0.18, 0.12, 0.02), sx * 0.54, 0.76, 1.20));
    ironParts.push(applyTranslateRotateScale(createBeveledBox(0.16, 0.05, 0.16, 0.01), sx * 0.54, 0.87, 1.20));
    const coil = [];
    for (let i = 0; i <= 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      coil.push([sx * 0.72 + Math.cos(a) * 0.14, 0.05, 1.16 + Math.sin(a) * 0.14]);
    }
    ropeParts.push(createTube(coil, 0.045, 6, false));
  }

  // TIER 2: Bolted oak timber mid-tower (y = 1.60 .. 3.66m)
  // Core plaster-stone tower walls
  stuccoParts.push(applyTranslateRotateScale(createBeveledBox(1.56, 2.04, 1.56, 0.04, 1.0), 0, 2.62, 0));

  // 4 stout corner timber posts + iron brackets
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      oakParts.push(applyTranslateRotateScale(createBeveledBox(0.24, 2.16, 0.24, 0.03), sx * 0.82, 2.66, sz * 0.82));
      // Lower, mid, upper iron brackets
      for (const by of [1.74, 2.66, 3.54]) {
        ironParts.push(applyTranslateRotateScale(createBeveledBox(0.28, 0.18, 0.28, 0.02), sx * 0.82, by, sz * 0.82));
      }
      // Diagonal corbel knee braces supporting parapet deck
      oakParts.push(
        applyTranslateRotateScale(createBeveledBox(0.16, 0.62, 0.16, 0.02), sx * 0.98, 3.54, sz * 0.98, -sz * 0.42, 0, sx * 0.42),
      );
    }
  }

  // Horizontal timber rails & X-bracing on all 4 faces
  for (let face = 0; face < 4; face++) {
    const ry = face * Math.PI * 0.5;
    for (const hy of [1.70, 2.66, 3.58]) {
      oakParts.push(applyTranslateRotateScale(createBeveledBox(1.66, 0.16, 0.16, 0.02), 0, hy, 0, 0, ry, 0));
      // Offset onto face Z
      oakParts[oakParts.length - 1] = applyTranslateRotateScale(
        createBeveledBox(1.66, 0.15, 0.14, 0.02),
        Math.sin(ry) * 0.82, hy, Math.cos(ry) * 0.82,
        0, ry, 0,
      );
    }
    // Two X-brace panels (lower & upper) on each face
    for (const by of [2.18, 3.12]) {
      for (const diag of [-1, 1]) {
        oakParts.push(
          applyTranslateRotateScale(
            createBeveledBox(1.68, 0.12, 0.10, 0.015),
            Math.sin(ry) * 0.80, by, Math.cos(ry) * 0.80,
            0, ry, diag * 0.54,
          ),
        );
      }
      // Riveted iron center gusset plate
      ironParts.push(
        applyTranslateRotateScale(
          createBeveledBox(0.22, 0.22, 0.13, 0.015),
          Math.sin(ry) * 0.82, by, Math.cos(ry) * 0.82,
          0, ry, Math.PI * 0.25,
        ),
      );
    }
  }

  // Cantilevered wooden side balcony (+X side at y = 2.42m) + railing + hoist arm + ladder to y = 0
  oakParts.push(applyTranslateRotateScale(createBeveledBox(0.84, 0.12, 1.24, 0.02), 1.24, 2.42, 0.0));
  // Balcony support struts
  for (const bz of [-0.46, 0.46]) {
    oakParts.push(applyTranslateRotateScale(createBeveledBox(0.76, 0.10, 0.10, 0.015), 1.12, 2.12, bz, 0, 0, 0.64));
  }
  // Balcony railing posts & top bar
  for (const bz of [-0.54, 0.0, 0.54]) {
    oakParts.push(applyTranslateRotateScale(createBeveledBox(0.08, 0.52, 0.08, 0.01), 1.58, 2.72, bz));
  }
  oakParts.push(applyTranslateRotateScale(createBeveledBox(0.10, 0.08, 1.22, 0.015), 1.58, 2.98, 0.0));
  // Hoist arm & pulley rope above balcony
  oakParts.push(applyTranslateRotateScale(createBeveledBox(0.68, 0.10, 0.10, 0.015), 1.20, 3.44, -0.36));
  ropeParts.push(createTube([[1.44, 3.40, -0.36], [1.44, 2.58, -0.36]], 0.025, 6));

  // Angled wooden ladder descending from balcony (+X, +Z edge) all the way flush to y = 0.00!
  const ladderLen = 2.62;
  const ladderTilt = 0.22;
  for (const dz of [-0.22, 0.22]) {
    oakParts.push(
      applyTranslateRotateScale(
        createBeveledBox(0.07, ladderLen, 0.07, 0.01),
        1.52 + Math.sin(ladderTilt) * (ladderLen * 0.5) - 0.12,
        ladderLen * 0.5 * Math.cos(ladderTilt) + 0.016,
        0.58 + dz,
        0, 0, ladderTilt,
      ),
    );
  }
  const rungCount = 8;
  for (let r = 0; r < rungCount; r++) {
    const f = (r + 0.5) / rungCount;
    const ryPos = f * ladderLen * Math.cos(ladderTilt);
    const rxPos = 1.52 + (1 - f) * Math.sin(ladderTilt) * ladderLen - 0.12;
    oakParts.push(
      applyTranslateRotateScale(createBeveledBox(0.06, 0.05, 0.48, 0.01), rxPos, ryPos, 0.58),
    );
  }

  // TIER 3: Overhanging timber deck + crenellated sandstone parapet (y = 3.66 .. 4.46m)
  oakParts.push(applyTranslateRotateScale(createBeveledBox(2.34, 0.22, 2.34, 0.04), 0, 3.77, 0));
  // 4 perimeter parapet walls + merlons
  for (let face = 0; face < 4; face++) {
    const ry = face * Math.PI * 0.5;
    const dist = 1.02;
    stoneParts.push(
      applyTranslateRotateScale(
        createBeveledBox(2.26, 0.42, 0.26, 0.03, 1.1),
        Math.sin(ry) * dist, 4.09, Math.cos(ry) * dist,
        0, ry, 0,
      ),
    );
    // 4 merlons per side
    for (let m = 0; m < 4; m++) {
      const f = (m / 3 - 0.5) * 1.84;
      const mx = Math.sin(ry) * dist + Math.cos(ry) * f;
      const mz = Math.cos(ry) * dist - Math.sin(ry) * f;
      stoneParts.push(
        applyTranslateRotateScale(createBeveledBox(0.32, 0.22, 0.28, 0.025, 1.1), mx, 4.40, mz, 0, ry, 0),
      );
    }
  }
  // Brass corner reinforcement caps on parapet corners
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      bronzeParts.push(applyTranslateRotateScale(createBeveledBox(0.32, 0.26, 0.32, 0.02), sx * 1.06, 3.84, sz * 1.06));
      bronzeParts.push(applyTranslateRotateScale(createBeveledBox(0.34, 0.12, 0.34, 0.02), sx * 1.04, 4.52, sz * 1.04));
    }
  }

  // Watch-shelter timber canopy atop parapet + weathervane (y = 3.90 .. 5.44m)
  for (const sx of [-0.52, 0.16]) {
    for (const sz of [-0.52, 0.16]) {
      oakParts.push(applyTranslateRotateScale(createBeveledBox(0.10, 0.96, 0.10, 0.015), sx, 4.38, sz));
    }
  }
  oakParts.push(applyTranslateRotateScale(createBeveledBox(1.04, 0.10, 1.04, 0.02), -0.18, 4.92, -0.18, 0.24, 0, 0));
  // Wrought-iron weathervane spire
  ironParts.push(applyTranslateRotateScale(createLathe([{ r: 0.025, y: 0 }, { r: 0.018, y: 0.48 }], 8), -0.18, 4.96, -0.18));
  ironParts.push(applyTranslateRotateScale(createBeveledBox(0.46, 0.04, 0.04, 0.008), -0.18, 5.36, -0.18));
  ironParts.push(applyTranslateRotateScale(createBeveledBox(0.14, 0.12, 0.03, 0.005), 0.02, 5.36, -0.18));

  // Dual teal/amber guild pennant poles rising to ~5.50m at opposite corners!
  const poleSpecs = [
    { x: -1.04, z: 1.04, ry: 0.25 },
    { x: 1.04, z: -1.04, ry: -0.35 },
  ];
  for (const ps of poleSpecs) {
    oakParts.push(
      applyTranslateRotateScale(createLathe([{ r: 0.04, y: 0 }, { r: 0.028, y: 0.92 }], 8), ps.x, 4.54, ps.z),
    );
    bronzeParts.push(applyTranslateRotateScale(createSculptedSphere(0.055, 0.055, 0.055, 6, 8), ps.x, 5.48, ps.z));
    pennantParts.push(
      applyTranslateRotateScale(createSwallowtailPennant(0.76, 0.34, 8), ps.x, 5.22, ps.z, 0, ps.ry, 0),
    );
  }

  const meshIdx = b.addMesh("fortress_watchtower", [
    { geo: mergeMeshes(stoneParts), material: matStone },
    { geo: mergeMeshes(oakParts), material: matOak },
    { geo: mergeMeshes(ironParts), material: matIron },
    { geo: mergeMeshes(bronzeParts), material: matBronze },
    { geo: mergeMeshes(stuccoParts), material: matStucco },
    { geo: mergeMeshes(pennantParts), material: matPennant },
    { geo: mergeMeshes(lanternParts), material: matLantern },
    { geo: mergeMeshes(ropeParts), material: matRope },
  ]);

  const rootNode = b.addNode({ name: "fortress_watchtower_root", mesh: meshIdx });
  const outPath = path.join(PROPS_DIR, "fortress_watchtower.glb");
  const bytes = b.writeGlb(outPath, [rootNode]);
  console.log(`[aaa-build] props/fortress_watchtower.glb -> ${bytes} bytes (~5.5m tall, 8 PBR materials)`);
}

// ── 3. Rope Bridge Post (`props/rope_bridge_post.glb`) ───────────────────────

function buildRopeBridgePostGlb() {
  const b = new GlbBuilder();

  const texStone = b.addTexture("rbp_stone", paintSandstoneMasonryPng());
  const texOak = b.addTexture("rbp_oak", paintBoltedOakPng());
  const texIron = b.addTexture("rbp_iron", paintIronMetalPng());
  const texBronze = b.addTexture("rbp_bronze", paintRivetedBronzePng());
  const texRope = b.addTexture("rbp_rope", paintHempRopePng());
  const texLantern = b.addTexture("rbp_lantern", paintLanternGlowPng());

  const matStone = b.addMaterial({ name: "BridgePostStone", baseColorTexture: texStone, roughnessFactor: 0.88, metallicFactor: 0.03 });
  const matOak = b.addMaterial({ name: "BridgePostOak", baseColorTexture: texOak, roughnessFactor: 0.82, metallicFactor: 0.04 });
  const matIron = b.addMaterial({ name: "BridgePostIron", baseColorTexture: texIron, roughnessFactor: 0.56, metallicFactor: 0.36 });
  const matBronze = b.addMaterial({ name: "BridgePostBrass", baseColorTexture: texBronze, roughnessFactor: 0.44, metallicFactor: 0.45 });
  const matRope = b.addMaterial({ name: "BridgePostRope", baseColorTexture: texRope, roughnessFactor: 0.92, metallicFactor: 0.02 });
  const matLantern = b.addMaterial({ name: "BridgePostLanternGlow", baseColorTexture: texLantern, emissiveTexture: texLantern, emissiveFactor: [1.0, 0.72, 0.24], roughnessFactor: 0.28 });

  const stoneParts = [];
  const oakParts = [];
  const ironParts = [];
  const bronzeParts = [];
  const ropeParts = [];
  const lanternParts = [];

  // 1. Carved Stone Plinth Foundation (y = 0.00 .. 0.46m)
  // Center connecting stone threshold slabs
  for (let i = -1; i <= 1; i++) {
    stoneParts.push(applyTranslateRotateScale(createBeveledBox(0.36, 0.20, 0.58, 0.035), i * 0.35, 0.10, 0));
  }
  // Twin heavier stone plinth pedestals under each oak piling
  for (const sx of [-0.58, 0.58]) {
    stoneParts.push(applyTranslateRotateScale(createBeveledBox(0.54, 0.24, 0.64, 0.04), sx, 0.12, 0));
    stoneParts.push(applyTranslateRotateScale(createBeveledBox(0.42, 0.26, 0.46, 0.04), sx, 0.33, 0));
    // Heavy bolted iron anchor L-brackets pinned to ground (flush at y = 0.00)
    for (const sz of [-1, 1]) {
      ironParts.push(applyTranslateRotateScale(createBeveledBox(0.14, 0.30, 0.06, 0.01), sx, 0.16, sz * 0.32));
      ironParts.push(applyTranslateRotateScale(createBeveledBox(0.16, 0.04, 0.16, 0.008), sx, 0.02, sz * 0.38));
    }
  }

  // 2. Twin Bolted Oak Gatehouse Pilings (y = 0.42 .. 2.60m)
  for (const sx of [-0.58, 0.58]) {
    const h = sx < 0 ? 2.18 : 2.08; // slight organic artisanal height asymmetry (max = 2.60m)
    oakParts.push(applyTranslateRotateScale(createBeveledBox(0.32, h, 0.32, 0.04, 0.9), sx, 0.42 + h * 0.5, 0));
    // Lower & upper riveted iron strap collars
    ironParts.push(applyTranslateRotateScale(createBeveledBox(0.36, 0.16, 0.36, 0.02), sx, 1.18, 0));
    ironParts.push(applyTranslateRotateScale(createBeveledBox(0.36, 0.18, 0.36, 0.02), sx, 0.42 + h - 0.24, 0));
  }

  // Horizontal mortise-and-tenon oak crossbeam + central stone keystone + diagonal knee braces
  oakParts.push(applyTranslateRotateScale(createBeveledBox(1.82, 0.20, 0.22, 0.03), 0, 2.00, 0));
  stoneParts.push(applyTranslateRotateScale(createBeveledBox(0.24, 0.28, 0.26, 0.035), 0, 2.00, 0));
  for (const sx of [-1, 1]) {
    oakParts.push(applyTranslateRotateScale(createBeveledBox(0.56, 0.13, 0.14, 0.02), sx * 0.32, 1.72, 0, 0, 0, sx * 0.76));
  }

  // 3. Brass Winch Drum Assembly with Wound Hemp Rope (y = 0.86m)
  const winchY = 0.86;
  // Iron axle shaft + pillow-block bearings bolted onto pilings
  ironParts.push(
    applyTranslateRotateScale(createLathe([{ r: 0.065, y: -0.78 }, { r: 0.065, y: 0.88 }], 10), 0, winchY, 0, 0, 0, Math.PI * 0.5),
  );
  for (const sx of [-0.58, 0.58]) {
    ironParts.push(applyTranslateRotateScale(createBeveledBox(0.38, 0.24, 0.18, 0.02), sx, winchY, 0));
  }
  // Twin flanged riveted brass end-discs
  for (const dx of [-0.30, 0.30]) {
    bronzeParts.push(
      applyTranslateRotateScale(
        createLathe(
          [
            { r: 0.30, y: -0.035 },
            { r: 0.31, y: 0.0 },
            { r: 0.30, y: 0.035 },
          ],
          18,
        ),
        dx, winchY, 0,
        0, 0, Math.PI * 0.5,
      ),
    );
  }
  // Multi-coil wound hemp rope barrel on the drum
  const coils = 8;
  for (let c = 0; c < coils; c++) {
    const cx = -0.24 + (c / (coils - 1)) * 0.48;
    const coilPts = [];
    for (let s = 0; s <= 16; s++) {
      const a = (s / 16) * Math.PI * 2;
      coilPts.push([cx, winchY + Math.cos(a) * 0.21, Math.sin(a) * 0.21]);
    }
    ropeParts.push(createTube(coilPts, 0.042, 6, false));
  }
  // Twin trailing bridge anchor lead ropes draping down smoothly
  ropeParts.push(
    createTube(
      [
        [-0.18, winchY + 0.18, 0.14],
        [-0.44, 0.56, 0.48],
        [-0.78, 0.20, 0.72],
        [-1.08, 0.05, 0.86],
      ],
      0.038,
      7,
    ),
  );
  ropeParts.push(
    createTube(
      [
        [0.18, winchY + 0.18, -0.14],
        [0.44, 0.56, -0.46],
        [0.78, 0.20, -0.68],
        [1.06, 0.05, -0.82],
      ],
      0.038,
      7,
    ),
  );
  // Side iron winch crank arm + turned oak grip (+X outside piling)
  ironParts.push(applyTranslateRotateScale(createBeveledBox(0.06, 0.34, 0.06, 0.01), 0.88, winchY - 0.14, 0.08, 0.5, 0, 0));
  oakParts.push(
    applyTranslateRotateScale(createLathe([{ r: 0.036, y: 0 }, { r: 0.044, y: 0.18 }], 8), 0.90, winchY - 0.28, 0.16, 0, 0, -Math.PI * 0.5),
  );

  // 4. Ornate Wrought-Iron Warm Lantern Bracket on +X piling (y = 1.88m)
  ironParts.push(applyTranslateRotateScale(createBeveledBox(0.05, 0.44, 0.12, 0.01), 0.76, 1.84, 0));
  ironParts.push(
    createTube(
      [
        [0.76, 2.00, 0],
        [0.98, 2.02, 0],
        [1.16, 2.06, 0],
        [1.22, 2.12, 0],
      ],
      0.024,
      6,
    ),
  );
  // Decorative underside scroll curl
  ironParts.push(
    createTube(
      [
        [0.76, 1.72, 0],
        [0.88, 1.86, 0],
        [1.04, 1.98, 0],
      ],
      0.018,
      6,
    ),
  );
  // Hanging bronze hexagonal lantern hood + warm glowing amber glass + base cap
  ironParts.push(createTube([[1.14, 2.04, 0], [1.14, 1.88, 0]], 0.016, 6));
  bronzeParts.push(
    applyTranslateRotateScale(
      createLathe([{ r: 0.16, y: 0 }, { r: 0.12, y: 0.08 }, { r: 0.03, y: 0.14 }], 6),
      1.14, 1.76, 0,
    ),
  );
  lanternParts.push(
    applyTranslateRotateScale(
      createLathe([{ r: 0.095, y: 0 }, { r: 0.125, y: 0.24 }], 6),
      1.14, 1.52, 0,
    ),
  );
  bronzeParts.push(
    applyTranslateRotateScale(
      createLathe([{ r: 0.07, y: 0 }, { r: 0.115, y: 0.06 }], 6),
      1.14, 1.46, 0,
    ),
  );

  const meshIdx = b.addMesh("rope_bridge_post", [
    { geo: mergeMeshes(stoneParts), material: matStone },
    { geo: mergeMeshes(oakParts), material: matOak },
    { geo: mergeMeshes(ironParts), material: matIron },
    { geo: mergeMeshes(bronzeParts), material: matBronze },
    { geo: mergeMeshes(ropeParts), material: matRope },
    { geo: mergeMeshes(lanternParts), material: matLantern },
  ]);

  const rootNode = b.addNode({ name: "rope_bridge_post_root", mesh: meshIdx });
  const outPath = path.join(PROPS_DIR, "rope_bridge_post.glb");
  const bytes = b.writeGlb(outPath, [rootNode]);
  console.log(`[aaa-build] props/rope_bridge_post.glb -> ${bytes} bytes (~2.6m tall, 6 PBR materials)`);
}

function main() {
  console.log("Building Critter Siege AAA Sculpted Fallback GLBs...");
  buildIronbackBossGlb();
  buildFortressWatchtowerGlb();
  buildRopeBridgePostGlb();
  console.log("Done building 3 sculpted AAA fallback GLBs!");
}

main();
