#!/usr/bin/env node
/**
 * Deterministic 6-Species Rigged GLB + Textured Landmark Prop Asset Pipeline
 *
 * Upgrades:
 *  - 4 existing sculpted hero GLBs (mole, norway_rat, badger, glider_squirrel):
 *    preserves original sculpted geometry, UVs/normals, and embedded painted albedo
 *    textures; attaches a 7-bone hierarchical armature (root -> pelvis -> spine -> head,
 *    left_limb, right_limb, tail), smooth normalized JOINTS_0/WEIGHTS_0 skinning,
 *    column-major inverseBindMatrices, and 7 baked glTF 2.0 skeletal AnimationClips.
 *  - 2 unlockable hero GLBs (hedgehog, armadillo):
 *    generates smooth multi-part sculpted geometry with UVs, procedural painted 256x256
 *    PNG albedo atlas textures, identical 7-bone armature, and all 7 AnimationClips.
 *  - 3 Blender landmark prop GLBs (watchtower, ruin_arch, gnarled_pine):
 *    preserves existing multi-mesh Blender geometry and embeds procedural painted PNG
 *    PBR albedo textures (with box-projected UV fallback if TEXCOORD_0 is absent).
 *
 * Idempotent: re-running produces bit-identical GLBs.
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

// ── Deterministic PRNG & Value Noise ─────────────────────────────────────────

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2D(ix, iy, seed) {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function tileValueNoise(u, v, freqX, freqY, seed) {
  const x = ((u % 1) + 1) % 1 * freqX;
  const y = ((v % 1) + 1) % 1 * freqY;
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
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function fbmTile(u, v, baseFreqX, baseFreqY, seed, octaves = 3) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = baseFreqX;
  let fy = baseFreqY;
  for (let o = 0; o < octaves; o++) {
    sum += tileValueNoise(u, v, fx, fy, seed + o * 97) * amp;
    norm += amp;
    amp *= 0.5;
    fx *= 2;
    fy *= 2;
  }
  return sum / norm;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function clampByte(v) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

// ── Pure-Node PNG Encoder (8-bit RGBA) ───────────────────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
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
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // non-interlaced

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function paintTexture(width, height, pixelFn) {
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

// ── GLB Reader / Writer & Buffer Builder ─────────────────────────────────────

function readGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  if (magic !== GLB_MAGIC || version !== GLB_VERSION) {
    throw new Error(`Invalid GLB header in ${filePath}`);
  }
  let offset = 12;
  let json = null;
  let bin = Buffer.alloc(0);
  while (offset + 8 <= buf.length) {
    const chunkLen = buf.readUInt32LE(offset);
    const chunkType = buf.readUInt32LE(offset + 4);
    const chunkData = buf.subarray(offset + 8, offset + 8 + chunkLen);
    if (chunkType === CHUNK_JSON) {
      json = JSON.parse(chunkData.toString("utf8").trim());
    } else if (chunkType === CHUNK_BIN) {
      bin = Buffer.from(chunkData);
    }
    offset += 8 + chunkLen;
  }
  if (!json) {
    throw new Error(`Missing JSON chunk in ${filePath}`);
  }
  return { json, bin };
}

function writeGlb(filePath, gltfJson, binBuf) {
  const jsonRaw = Buffer.from(JSON.stringify(gltfJson), "utf8");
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

const TYPE_NUM_COMPONENTS = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT4: 16,
};

function readAccessorTypedArray(json, bin, accessorIdx) {
  const acc = json.accessors[accessorIdx];
  const bv = json.bufferViews[acc.bufferView];
  const numComp = TYPE_NUM_COMPONENTS[acc.type];
  const byteOffset = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const stride = bv.byteStride ?? 0;

  let Ctor;
  let elemBytes;
  if (acc.componentType === COMP_FLOAT) {
    Ctor = Float32Array;
    elemBytes = 4;
  } else if (acc.componentType === COMP_UNSIGNED_SHORT) {
    Ctor = Uint16Array;
    elemBytes = 2;
  } else if (acc.componentType === COMP_UNSIGNED_INT) {
    Ctor = Uint32Array;
    elemBytes = 4;
  } else {
    throw new Error(`Unsupported componentType ${acc.componentType}`);
  }

  const totalElems = acc.count * numComp;
  const out = new Ctor(totalElems);
  const packedBytes = numComp * elemBytes;

  if (stride === 0 || stride === packedBytes) {
    const slice = bin.subarray(byteOffset, byteOffset + totalElems * elemBytes);
    const copied = Buffer.from(slice);
    const view = new Ctor(copied.buffer, copied.byteOffset, totalElems);
    out.set(view);
  } else {
    for (let i = 0; i < acc.count; i++) {
      const base = byteOffset + i * stride;
      for (let c = 0; c < numComp; c++) {
        const off = base + c * elemBytes;
        if (acc.componentType === COMP_FLOAT) {
          out[i * numComp + c] = bin.readFloatLE(off);
        } else if (acc.componentType === COMP_UNSIGNED_SHORT) {
          out[i * numComp + c] = bin.readUInt16LE(off);
        } else {
          out[i * numComp + c] = bin.readUInt32LE(off);
        }
      }
    }
  }
  return out;
}

class BinaryBuilder {
  constructor() {
    this.chunks = [];
    this.byteLength = 0;
    this.bufferViews = [];
    this.accessors = [];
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
    const bv = {
      buffer: 0,
      byteOffset,
      byteLength: raw.length,
    };
    if (target !== undefined) {
      bv.target = target;
    }
    const idx = this.bufferViews.length;
    this.bufferViews.push(bv);
    return idx;
  }

  appendAccessor(typedArray, type, componentType, target, computeMinMax = false) {
    const numComp = TYPE_NUM_COMPONENTS[type];
    const count = typedArray.length / numComp;
    const bvIdx = this.appendRaw(typedArray, target);
    const acc = {
      bufferView: bvIdx,
      componentType,
      count,
      type,
    };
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

  finish() {
    const pad = (4 - (this.byteLength % 4)) % 4;
    if (pad > 0) {
      this.chunks.push(Buffer.alloc(pad, 0));
      this.byteLength += pad;
    }
    return Buffer.concat(this.chunks);
  }
}

// ── Math Helpers (Euler XYZ -> Normalized Quaternion) ────────────────────────

function eulerToQuat(rx, ry, rz) {
  const c1 = Math.cos(rx * 0.5);
  const s1 = Math.sin(rx * 0.5);
  const c2 = Math.cos(ry * 0.5);
  const s2 = Math.sin(ry * 0.5);
  const c3 = Math.cos(rz * 0.5);
  const s3 = Math.sin(rz * 0.5);

  // XYZ intrinsic order
  const qx = s1 * c2 * c3 + c1 * s2 * s3;
  const qy = c1 * s2 * c3 - s1 * c2 * s3;
  const qz = c1 * c2 * s3 + s1 * s2 * c3;
  const qw = c1 * c2 * c3 - s1 * s2 * s3;
  const len = Math.hypot(qx, qy, qz, qw) || 1;
  return [qx / len, qy / len, qz / len, qw / len];
}

// ── 7-Bone Armature, Smooth Skinning, and 7 Baked AnimationClips ─────────────

const BONE_NAMES = [
  "root",
  "pelvis",
  "spine",
  "head",
  "left_limb",
  "right_limb",
  "tail",
];

function computeBoundingBox(positions) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return {
    minX, minY, minZ,
    maxX, maxY, maxZ,
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
    cz: (minZ + maxZ) * 0.5,
    w: Math.max(0.1, maxX - minX),
    h: Math.max(0.1, maxY - minY),
    d: Math.max(0.1, maxZ - minZ),
  };
}

function buildSkeletonData(bbox) {
  const { minY, cx, cz, w, h, d } = bbox;
  const worldPos = [
    [0, minY, 0], // 0: root
    [cx, minY + h * 0.34, cz], // 1: pelvis
    [cx, minY + h * 0.57, cz + d * 0.02], // 2: spine
    [cx, minY + h * 0.78, cz + d * 0.08], // 3: head
    [cx - w * 0.26, minY + h * 0.22, cz + d * 0.04], // 4: left_limb
    [cx + w * 0.26, minY + h * 0.22, cz + d * 0.04], // 5: right_limb
    [cx, minY + h * 0.30, cz - d * 0.32], // 6: tail
  ];

  const parentIdx = [-1, 0, 1, 2, 1, 1, 1];
  const childrenMap = [[1], [2, 4, 5, 6], [3], [], [], [], []];

  const nodes = BONE_NAMES.map((name, i) => {
    const p = parentIdx[i];
    const wp = worldPos[i];
    const pp = p >= 0 ? worldPos[p] : [0, 0, 0];
    const localT = [wp[0] - pp[0], wp[1] - pp[1], wp[2] - pp[2]];
    const node = {
      name,
      translation: localT,
    };
    if (childrenMap[i].length > 0) {
      node.children = childrenMap[i];
    }
    return node;
  });

  // Column-major MAT4 inverseBindMatrices: translate(-wx, -wy, -wz)
  const ibm = new Float32Array(BONE_NAMES.length * 16);
  for (let i = 0; i < BONE_NAMES.length; i++) {
    const [wx, wy, wz] = worldPos[i];
    const off = i * 16;
    ibm[off + 0] = 1;
    ibm[off + 5] = 1;
    ibm[off + 10] = 1;
    ibm[off + 12] = -wx;
    ibm[off + 13] = -wy;
    ibm[off + 14] = -wz;
    ibm[off + 15] = 1;
  }

  return { nodes, worldPos, ibm };
}

function computeSkinWeights(positions, bbox, worldPos) {
  const vCount = positions.length / 3;
  const joints = new Uint16Array(vCount * 4);
  const weights = new Float32Array(vCount * 4);

  const { minY, cx, cz, w, h, d } = bbox;
  const invHalfW = 2 / Math.max(0.1, w);
  const invH = 1 / Math.max(0.1, h);
  const invHalfD = 2 / Math.max(0.1, d);

  const sigmaPelvis = Math.max(0.18, h * 0.24);
  const sigmaSpine = Math.max(0.18, h * 0.22);
  const sigmaHead = Math.max(0.16, h * 0.22);
  const sigmaLimb = Math.max(0.14, Math.min(w, h) * 0.26);
  const sigmaTail = Math.max(0.14, d * 0.28);

  const scores = new Float64Array(7);
  const order = [0, 1, 2, 3, 4, 5, 6];

  for (let i = 0; i < vCount; i++) {
    const vx = positions[i * 3];
    const vy = positions[i * 3 + 1];
    const vz = positions[i * 3 + 2];

    const nx = (vx - cx) * invHalfW; // roughly -1..1
    const ny = (vy - minY) * invH; // 0..1
    const nz = (vz - cz) * invHalfD; // roughly -1..1

    const d2 = (b) => {
      const dx = vx - worldPos[b][0];
      const dy = vy - worldPos[b][1];
      const dz = vz - worldPos[b][2];
      return dx * dx + dy * dy + dz * dz;
    };

    // Root weight is tiny baseline near floor contact center so limbs drive foot stride smoothly
    scores[0] = ny < 0.04 ? 0.08 : 0.0001;

    // Pelvis: central lower-mid torso
    const pelvisZone = Math.exp(-Math.pow((ny - 0.34) / 0.24, 2));
    scores[1] = 1.1 * Math.exp(-d2(1) / (2 * sigmaPelvis * sigmaPelvis)) + 0.35 * pelvisZone;

    // Spine: mid-upper torso
    const spineZone = Math.exp(-Math.pow((ny - 0.58) / 0.20, 2));
    scores[2] = 1.25 * Math.exp(-d2(2) / (2 * sigmaSpine * sigmaSpine)) + 0.45 * spineZone;

    // Head: upper crown & snout
    const headMask = clamp((ny - 0.56) / 0.24, 0, 1);
    const headSmooth = headMask * headMask * (3 - 2 * headMask);
    scores[3] =
      (1.65 * Math.exp(-d2(3) / (2 * sigmaHead * sigmaHead)) + 0.55 * headSmooth) *
      (0.15 + 0.85 * headSmooth);

    // Left / Right limbs: lower lateral paws & legs
    const lowMask = clamp((0.48 - ny) / 0.28, 0, 1);
    const leftMask = clamp((-nx - 0.1) / 0.45, 0, 1);
    const rightMask = clamp((nx - 0.1) / 0.45, 0, 1);
    scores[4] =
      (1.45 * Math.exp(-d2(4) / (2 * sigmaLimb * sigmaLimb)) + 0.65 * lowMask * leftMask) *
      (lowMask * (0.2 + 0.8 * leftMask));
    scores[5] =
      (1.45 * Math.exp(-d2(5) / (2 * sigmaLimb * sigmaLimb)) + 0.65 * lowMask * rightMask) *
      (lowMask * (0.2 + 0.8 * rightMask));

    // Tail: rear protrusion (-Z)
    const rearMask = clamp((-nz - 0.35) / 0.45, 0, 1);
    const tailVertMask = clamp(1 - Math.abs(ny - 0.34) / 0.42, 0, 1);
    scores[6] =
      (1.5 * Math.exp(-d2(6) / (2 * sigmaTail * sigmaTail)) + 0.8 * rearMask * tailVertMask) *
      (rearMask * (0.25 + 0.75 * tailVertMask));

    // Sort descending and keep top 4 influences
    order.sort((a, b) => scores[b] - scores[a]);

    let sum = 0;
    const topJ = [0, 0, 0, 0];
    const topW = [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) {
      const boneIdx = order[k];
      const wVal = Math.max(0, scores[boneIdx]);
      topJ[k] = boneIdx;
      topW[k] = wVal;
      sum += wVal;
    }

    if (sum <= 1e-8) {
      topJ[0] = 1;
      topW[0] = 1;
      topW[1] = topW[2] = topW[3] = 0;
    } else {
      for (let k = 0; k < 4; k++) {
        topW[k] /= sum;
      }
    }

    // Store as float32 and adjust dominant weight so float32 sum === 1.0
    const f1 = Math.fround(topW[1]);
    const f2 = Math.fround(topW[2]);
    const f3 = Math.fround(topW[3]);
    const f0 = Math.fround(1.0 - (f1 + f2 + f3));

    joints[i * 4 + 0] = topJ[0];
    joints[i * 4 + 1] = topJ[1];
    joints[i * 4 + 2] = topJ[2];
    joints[i * 4 + 3] = topJ[3];

    weights[i * 4 + 0] = Math.max(0, f0);
    weights[i * 4 + 1] = f1;
    weights[i * 4 + 2] = f2;
    weights[i * 4 + 3] = f3;
  }

  return { joints, weights };
}

function addAnimClip(builder, animations, name, times, tracks) {
  const inputIdx = builder.appendAccessor(
    new Float32Array(times),
    "SCALAR",
    COMP_FLOAT,
    undefined,
    true,
  );
  const samplers = [];
  const channels = [];

  for (const track of tracks) {
    let values;
    let accType;
    if (track.path === "rotation") {
      values = new Float32Array(track.keyframes.length * 4);
      for (let i = 0; i < track.keyframes.length; i++) {
        const [rx, ry, rz] = track.keyframes[i];
        const [qx, qy, qz, qw] = eulerToQuat(rx, ry, rz);
        values[i * 4 + 0] = qx;
        values[i * 4 + 1] = qy;
        values[i * 4 + 2] = qz;
        values[i * 4 + 3] = qw;
      }
      accType = "VEC4";
    } else {
      values = new Float32Array(track.keyframes.length * 3);
      for (let i = 0; i < track.keyframes.length; i++) {
        const [tx, ty, tz] = track.keyframes[i];
        values[i * 3 + 0] = tx;
        values[i * 3 + 1] = ty;
        values[i * 3 + 2] = tz;
      }
      accType = "VEC3";
    }

    const outputIdx = builder.appendAccessor(values, accType, COMP_FLOAT, undefined, false);
    const samplerIdx = samplers.length;
    samplers.push({
      input: inputIdx,
      interpolation: "LINEAR",
      output: outputIdx,
    });
    channels.push({
      sampler: samplerIdx,
      target: {
        node: track.node,
        path: track.path,
      },
    });
  }

  animations.push({ name, channels, samplers });
}

function buildAll7Animations(builder, pelvisBaseT) {
  const animations = [];
  const [px, py, pz] = pelvisBaseT;
  const pt = (dx, dy, dz) => [px + dx, py + dy, pz + dz];

  // 1. idle (2.4s loop): gentle breathing spine/head sway + friendly tail wag
  addAnimClip(builder, animations, "idle", [0.0, 0.6, 1.2, 1.8, 2.4], [
    {
      node: 1,
      path: "translation",
      keyframes: [pt(0, 0, 0), pt(0, 0.015, 0), pt(0, 0, 0), pt(0, -0.012, 0), pt(0, 0, 0)],
    },
    {
      node: 2,
      path: "rotation",
      keyframes: [
        [0.0, 0.0, 0.0],
        [0.035, 0.04, 0.025],
        [0.0, 0.0, 0.0],
        [-0.025, -0.04, -0.025],
        [0.0, 0.0, 0.0],
      ],
    },
    {
      node: 3,
      path: "rotation",
      keyframes: [
        [0.0, 0.0, 0.0],
        [-0.03, 0.09, 0.03],
        [0.02, 0.0, 0.0],
        [-0.02, -0.09, -0.03],
        [0.0, 0.0, 0.0],
      ],
    },
    {
      node: 6,
      path: "rotation",
      keyframes: [
        [0.04, 0.0, 0.0],
        [0.07, 0.24, 0.06],
        [0.04, 0.0, 0.0],
        [0.07, -0.24, -0.06],
        [0.04, 0.0, 0.0],
      ],
    },
  ]);

  // 2. walk (0.64s loop): alternating limb stride + pelvis bob + spine counter-twist + tail bounce
  addAnimClip(builder, animations, "walk", [0.0, 0.16, 0.32, 0.48, 0.64], [
    {
      node: 1,
      path: "translation",
      keyframes: [pt(0, 0, 0), pt(0, 0.048, 0), pt(0, 0, 0), pt(0, 0.048, 0), pt(0, 0, 0)],
    },
    {
      node: 1,
      path: "rotation",
      keyframes: [
        [0.03, 0.0, 0.0],
        [0.05, 0.07, 0.06],
        [0.03, 0.0, 0.0],
        [0.05, -0.07, -0.06],
        [0.03, 0.0, 0.0],
      ],
    },
    {
      node: 2,
      path: "rotation",
      keyframes: [
        [0.08, 0.0, 0.0],
        [0.11, -0.14, -0.04],
        [0.08, 0.0, 0.0],
        [0.11, 0.14, 0.04],
        [0.08, 0.0, 0.0],
      ],
    },
    {
      node: 3,
      path: "rotation",
      keyframes: [
        [-0.04, 0.0, 0.0],
        [-0.07, 0.08, 0.03],
        [-0.04, 0.0, 0.0],
        [-0.07, -0.08, -0.03],
        [-0.04, 0.0, 0.0],
      ],
    },
    {
      node: 4,
      path: "rotation",
      keyframes: [
        [0.0, 0.0, 0.0],
        [0.44, 0.0, 0.06],
        [0.0, 0.0, 0.0],
        [-0.42, 0.0, -0.04],
        [0.0, 0.0, 0.0],
      ],
    },
    {
      node: 5,
      path: "rotation",
      keyframes: [
        [0.0, 0.0, 0.0],
        [-0.42, 0.0, 0.04],
        [0.0, 0.0, 0.0],
        [0.44, 0.0, -0.06],
        [0.0, 0.0, 0.0],
      ],
    },
    {
      node: 6,
      path: "rotation",
      keyframes: [
        [0.08, 0.0, 0.0],
        [0.18, 0.28, 0.08],
        [0.06, 0.0, 0.0],
        [0.18, -0.28, -0.08],
        [0.08, 0.0, 0.0],
      ],
    },
  ]);

  // 3. jump (0.65s one-shot): tucked launch crouch -> mid-air stretch -> landing anticipation
  addAnimClip(builder, animations, "jump", [0.0, 0.1, 0.26, 0.46, 0.65], [
    {
      node: 1,
      path: "translation",
      keyframes: [
        pt(0, -0.07, 0),
        pt(0, 0.07, 0.02),
        pt(0, 0.09, 0),
        pt(0, 0.02, 0),
        pt(0, -0.05, 0),
      ],
    },
    {
      node: 2,
      path: "rotation",
      keyframes: [
        [0.24, 0, 0],
        [-0.18, 0, 0],
        [-0.08, 0, 0],
        [0.12, 0, 0],
        [0.18, 0, 0],
      ],
    },
    {
      node: 3,
      path: "rotation",
      keyframes: [
        [-0.16, 0, 0],
        [-0.14, 0, 0],
        [0.04, 0, 0],
        [0.14, 0, 0],
        [0.06, 0, 0],
      ],
    },
    {
      node: 4,
      path: "rotation",
      keyframes: [
        [0.35, 0, 0.12],
        [-0.48, 0, 0.16],
        [-0.22, 0, 0.22],
        [0.28, 0, 0.1],
        [0.22, 0, 0.06],
      ],
    },
    {
      node: 5,
      path: "rotation",
      keyframes: [
        [0.35, 0, -0.12],
        [-0.48, 0, -0.16],
        [-0.22, 0, -0.22],
        [0.28, 0, -0.1],
        [0.22, 0, -0.06],
      ],
    },
    {
      node: 6,
      path: "rotation",
      keyframes: [
        [-0.15, 0, 0],
        [-0.36, 0, 0],
        [0.12, 0, 0],
        [0.26, 0, 0],
        [0.1, 0, 0],
      ],
    },
  ]);

  // 4. aim (1.6s loop): braced stance + forward lean + focused head posture
  addAnimClip(builder, animations, "aim", [0.0, 0.8, 1.6], [
    {
      node: 1,
      path: "translation",
      keyframes: [pt(0, -0.04, -0.02), pt(0, -0.032, -0.02), pt(0, -0.04, -0.02)],
    },
    {
      node: 2,
      path: "rotation",
      keyframes: [
        [0.14, -0.12, 0.02],
        [0.16, -0.11, 0.02],
        [0.14, -0.12, 0.02],
      ],
    },
    {
      node: 3,
      path: "rotation",
      keyframes: [
        [-0.08, 0.12, -0.02],
        [-0.06, 0.11, -0.02],
        [-0.08, 0.12, -0.02],
      ],
    },
    {
      node: 4,
      path: "rotation",
      keyframes: [
        [0.16, 0, 0.18],
        [0.16, 0, 0.18],
        [0.16, 0, 0.18],
      ],
    },
    {
      node: 5,
      path: "rotation",
      keyframes: [
        [-0.16, 0, -0.18],
        [-0.16, 0, -0.18],
        [-0.16, 0, -0.18],
      ],
    },
    {
      node: 6,
      path: "rotation",
      keyframes: [
        [-0.08, 0.04, 0],
        [-0.06, -0.04, 0],
        [-0.08, 0.04, 0],
      ],
    },
  ]);

  // 5. fire_recoil (0.34s one-shot): snappy backward spine/head kick + recovery
  addAnimClip(builder, animations, "fire_recoil", [0.0, 0.06, 0.18, 0.34], [
    {
      node: 1,
      path: "translation",
      keyframes: [pt(0, -0.02, 0), pt(0, -0.05, -0.07), pt(0, 0.01, 0.01), pt(0, 0, 0)],
    },
    {
      node: 2,
      path: "rotation",
      keyframes: [
        [0.1, 0, 0],
        [-0.36, -0.08, 0],
        [0.08, 0.02, 0],
        [0, 0, 0],
      ],
    },
    {
      node: 3,
      path: "rotation",
      keyframes: [
        [0, 0, 0],
        [-0.24, 0.06, 0],
        [0.05, 0, 0],
        [0, 0, 0],
      ],
    },
    {
      node: 4,
      path: "rotation",
      keyframes: [
        [0, 0, 0.1],
        [0.32, 0, 0.24],
        [0.06, 0, 0.12],
        [0, 0, 0],
      ],
    },
    {
      node: 5,
      path: "rotation",
      keyframes: [
        [0, 0, -0.1],
        [0.32, 0, -0.24],
        [0.06, 0, -0.12],
        [0, 0, 0],
      ],
    },
    {
      node: 6,
      path: "rotation",
      keyframes: [
        [0, 0, 0],
        [0.32, 0, 0],
        [-0.06, 0, 0],
        [0, 0, 0],
      ],
    },
  ]);

  // 6. hit_react (0.40s one-shot): sharp flinch pitch-back + head shake + settle
  addAnimClip(builder, animations, "hit_react", [0.0, 0.07, 0.18, 0.29, 0.40], [
    {
      node: 1,
      path: "translation",
      keyframes: [
        pt(0, 0, 0),
        pt(0, -0.05, -0.06),
        pt(0, -0.02, -0.02),
        pt(0, 0, 0),
        pt(0, 0, 0),
      ],
    },
    {
      node: 2,
      path: "rotation",
      keyframes: [
        [0, 0, 0],
        [-0.42, 0.16, 0.14],
        [-0.18, -0.12, -0.08],
        [-0.05, 0.04, 0.02],
        [0, 0, 0],
      ],
    },
    {
      node: 3,
      path: "rotation",
      keyframes: [
        [0, 0, 0],
        [-0.3, 0.28, -0.16],
        [0.06, -0.24, 0.14],
        [0.02, 0.09, -0.04],
        [0, 0, 0],
      ],
    },
    {
      node: 4,
      path: "rotation",
      keyframes: [
        [0, 0, 0],
        [-0.36, 0, 0.3],
        [-0.12, 0, 0.14],
        [0, 0, 0.04],
        [0, 0, 0],
      ],
    },
    {
      node: 5,
      path: "rotation",
      keyframes: [
        [0, 0, 0],
        [-0.36, 0, -0.3],
        [-0.12, 0, -0.14],
        [0, 0, -0.04],
        [0, 0, 0],
      ],
    },
  ]);

  // 7. ko_tumble (0.60s one-shot): dramatic spin/collapse flop
  addAnimClip(builder, animations, "ko_tumble", [0.0, 0.15, 0.34, 0.48, 0.60], [
    {
      node: 1,
      path: "translation",
      keyframes: [
        pt(0, 0, 0),
        pt(0, 0.14, -0.06),
        pt(0, 0.05, -0.14),
        pt(0, -0.12, -0.18),
        pt(0, -0.16, -0.2),
      ],
    },
    {
      node: 1,
      path: "rotation",
      keyframes: [
        [0, 0, 0],
        [-0.52, 0.65, 0.45],
        [-1.08, 1.35, 1.02],
        [-1.42, 1.55, 1.32],
        [-1.5, 1.6, 1.42],
      ],
    },
    {
      node: 2,
      path: "rotation",
      keyframes: [
        [0, 0, 0],
        [-0.38, -0.22, 0.2],
        [0.24, 0.3, -0.22],
        [0.14, 0.12, -0.08],
        [0.1, 0.08, -0.05],
      ],
    },
    {
      node: 3,
      path: "rotation",
      keyframes: [
        [0, 0, 0],
        [-0.45, 0.35, -0.28],
        [0.32, -0.4, 0.3],
        [0.25, -0.2, 0.22],
        [0.22, -0.18, 0.2],
      ],
    },
    {
      node: 4,
      path: "rotation",
      keyframes: [
        [0, 0, 0],
        [-0.65, 0, 0.55],
        [0.52, 0, 0.72],
        [0.35, 0, 0.6],
        [0.28, 0, 0.54],
      ],
    },
    {
      node: 5,
      path: "rotation",
      keyframes: [
        [0, 0, 0],
        [0.58, 0, -0.55],
        [-0.48, 0, -0.72],
        [-0.32, 0, -0.6],
        [-0.25, 0, -0.54],
      ],
    },
    {
      node: 6,
      path: "rotation",
      keyframes: [
        [0, 0, 0],
        [0.45, 0.4, 0],
        [-0.35, -0.45, 0],
        [-0.2, -0.2, 0],
        [-0.15, -0.15, 0],
      ],
    },
  ]);

  return animations;
}

function buildRiggedHeroGlb({
  speciesName,
  meshName,
  positions,
  normals,
  uvs,
  indices,
  imageBytes,
  imageMimeType,
  roughnessFactor = 0.78,
  metallicFactor = 0.04,
  materialName = "CritterMaterial",
}) {
  const bbox = computeBoundingBox(positions);
  const { nodes: boneNodes, worldPos, ibm } = buildSkeletonData(bbox);
  const { joints, weights } = computeSkinWeights(positions, bbox, worldPos);

  const builder = new BinaryBuilder();

  const posAcc = builder.appendAccessor(positions, "VEC3", COMP_FLOAT, TARGET_ARRAY_BUFFER, true);
  const normAcc = builder.appendAccessor(normals, "VEC3", COMP_FLOAT, TARGET_ARRAY_BUFFER, false);
  const uvAcc = builder.appendAccessor(uvs, "VEC2", COMP_FLOAT, TARGET_ARRAY_BUFFER, false);
  const jointsAcc = builder.appendAccessor(joints, "VEC4", COMP_UNSIGNED_SHORT, TARGET_ARRAY_BUFFER, false);
  const weightsAcc = builder.appendAccessor(weights, "VEC4", COMP_FLOAT, TARGET_ARRAY_BUFFER, false);

  const idxComp = indices instanceof Uint32Array ? COMP_UNSIGNED_INT : COMP_UNSIGNED_SHORT;
  const idxAcc = builder.appendAccessor(indices, "SCALAR", idxComp, TARGET_ELEMENT_ARRAY_BUFFER, false);

  const ibmAcc = builder.appendAccessor(ibm, "MAT4", COMP_FLOAT, undefined, false);
  const imgBv = builder.appendRaw(imageBytes, undefined);

  const pelvisBaseT = boneNodes[1].translation;
  const animations = buildAll7Animations(builder, pelvisBaseT);

  const binBuf = builder.finish();

  const meshNodeIdx = boneNodes.length; // 7
  const nodes = [
    ...boneNodes,
    {
      name: meshName,
      mesh: 0,
      skin: 0,
    },
  ];

  const gltf = {
    asset: {
      generator: "Critter Siege Rigged Asset Pipeline v1.0",
      version: "2.0",
    },
    scene: 0,
    scenes: [
      {
        name: "Scene",
        nodes: [0, meshNodeIdx],
      },
    ],
    nodes,
    meshes: [
      {
        name: meshName,
        primitives: [
          {
            attributes: {
              POSITION: posAcc,
              NORMAL: normAcc,
              TEXCOORD_0: uvAcc,
              JOINTS_0: jointsAcc,
              WEIGHTS_0: weightsAcc,
            },
            indices: idxAcc,
            material: 0,
          },
        ],
      },
    ],
    skins: [
      {
        name: `${speciesName}_armature`,
        inverseBindMatrices: ibmAcc,
        skeleton: 0,
        joints: [0, 1, 2, 3, 4, 5, 6],
      },
    ],
    animations,
    materials: [
      {
        name: materialName,
        pbrMetallicRoughness: {
          baseColorTexture: { index: 0 },
          metallicFactor,
          roughnessFactor,
        },
      },
    ],
    textures: [
      {
        sampler: 0,
        source: 0,
      },
    ],
    images: [
      {
        bufferView: imgBv,
        mimeType: imageMimeType,
        name: `${speciesName}_albedo`,
      },
    ],
    samplers: [
      {
        magFilter: 9729,
        minFilter: 9987,
        wrapS: 10497,
        wrapT: 10497,
      },
    ],
    accessors: builder.accessors,
    bufferViews: builder.bufferViews,
    buffers: [
      {
        byteLength: binBuf.length,
      },
    ],
  };

  return { gltf, binBuf };
}

// ── Upgrade Existing 4 Sculpted Hero GLBs (Idempotent) ───────────────────────

function upgradeExistingHeroGlb(speciesName) {
  const filePath = path.join(MODELS_DIR, `${speciesName}.glb`);
  const { json, bin } = readGlb(filePath);

  const mesh = json.meshes?.[0];
  if (!mesh || !mesh.primitives?.[0]) {
    throw new Error(`No mesh primitive in ${filePath}`);
  }
  const prim = mesh.primitives[0];
  const positions = readAccessorTypedArray(json, bin, prim.attributes.POSITION);
  const normals = readAccessorTypedArray(json, bin, prim.attributes.NORMAL);
  const uvs = readAccessorTypedArray(json, bin, prim.attributes.TEXCOORD_0);
  const indices = readAccessorTypedArray(json, bin, prim.indices);

  const imgDef = json.images?.[0];
  if (!imgDef || imgDef.bufferView === undefined) {
    throw new Error(`Missing embedded image in ${filePath}`);
  }
  const imgBv = json.bufferViews[imgDef.bufferView];
  const imgOffset = imgBv.byteOffset ?? 0;
  const imageBytes = Buffer.from(bin.subarray(imgOffset, imgOffset + imgBv.byteLength));
  const imageMimeType = imgDef.mimeType ?? "image/jpeg";

  const mat = json.materials?.[prim.material ?? 0];
  const roughnessFactor = mat?.pbrMetallicRoughness?.roughnessFactor ?? 0.85;
  const metallicFactor = mat?.pbrMetallicRoughness?.metallicFactor ?? 0.0;
  const materialName = mat?.name ?? "Material_0";

  const { gltf, binBuf } = buildRiggedHeroGlb({
    speciesName,
    meshName: `${speciesName}_body`,
    positions,
    normals,
    uvs,
    indices,
    imageBytes,
    imageMimeType,
    roughnessFactor,
    metallicFactor,
    materialName,
  });

  const outBytes = writeGlb(filePath, gltf, binBuf);
  console.log(
    `[hero-upgrade] ${speciesName}.glb -> ${outBytes} bytes (${positions.length / 3} verts, 7 bones, 7 clips)`,
  );
}

// ── Smooth Sculpted Geometry Builder for Hedgehog & Armadillo ────────────────

class SculptMeshBuilder {
  constructor() {
    this.positions = [];
    this.normals = [];
    this.uvs = [];
    this.indices = [];
  }

  _rotateVec(x, y, z, rx, ry, rz) {
    // Rotate X -> Y -> Z
    let y1 = y * Math.cos(rx) - z * Math.sin(rx);
    let z1 = y * Math.sin(rx) + z * Math.cos(rx);
    let x1 = x;

    let x2 = x1 * Math.cos(ry) + z1 * Math.sin(ry);
    let z2 = -x1 * Math.sin(ry) + z1 * Math.cos(ry);
    let y2 = y1;

    let x3 = x2 * Math.cos(rz) - y2 * Math.sin(rz);
    let y3 = x2 * Math.sin(rz) + y2 * Math.cos(rz);
    let z3 = z2;
    return [x3, y3, z3];
  }

  _alignUpToDir(x, y, z, dir) {
    // Rotate (0, 1, 0) onto unit vector dir
    const ux = dir[0], uy = dir[1], uz = dir[2];
    if (uy > 0.9999) return [x, y, z];
    if (uy < -0.9999) return [x, -y, -z];
    // axis = up x dir = (uz, 0, -ux)
    const ax = uz;
    const az = -ux;
    const aLen = Math.hypot(ax, az) || 1;
    const kx = ax / aLen;
    const kz = az / aLen;
    const angle = Math.acos(clamp(uy, -1, 1));
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    // Rodrigues formula with ky = 0
    const dot = kx * x + kz * z;
    const cx = -kz * y;
    const cy = kz * x - kx * z;
    const cz = kx * y;
    return [
      x * c + cx * s + kx * dot * (1 - c),
      y * c + cy * s,
      z * c + cz * s + kz * dot * (1 - c),
    ];
  }

  addEllipsoid(cx, cy, cz, rx, ry, rz, segU, segV, uvRect, rot = [0, 0, 0], deform = null) {
    const baseVertex = this.positions.length / 3;
    const [u0, v0, u1, v1] = uvRect;

    for (let iv = 0; iv <= segV; iv++) {
      const fv = iv / segV;
      const phi = fv * Math.PI;
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);

      for (let iu = 0; iu <= segU; iu++) {
        const fu = iu / segU;
        const theta = fu * Math.PI * 2;
        const sinT = Math.sin(theta);
        const cosT = Math.cos(theta);

        let lx = sinP * cosT * rx;
        let ly = cosP * ry;
        let lz = sinP * sinT * rz;

        if (deform) {
          [lx, ly, lz] = deform(lx, ly, lz, fu, fv);
        }

        const [px, py, pz] = this._rotateVec(lx, ly, lz, rot[0], rot[1], rot[2]);
        const nx0 = (sinP * cosT) / Math.max(0.01, rx);
        const ny0 = cosP / Math.max(0.01, ry);
        const nz0 = (sinP * sinT) / Math.max(0.01, rz);
        const [rnx, rny, rnz] = this._rotateVec(nx0, ny0, nz0, rot[0], rot[1], rot[2]);
        const nLen = Math.hypot(rnx, rny, rnz) || 1;

        this.positions.push(cx + px, cy + py, cz + pz);
        this.normals.push(rnx / nLen, rny / nLen, rnz / nLen);
        this.uvs.push(u0 + fu * (u1 - u0), v0 + fv * (v1 - v0));
      }
    }

    const row = segU + 1;
    for (let iv = 0; iv < segV; iv++) {
      for (let iu = 0; iu < segU; iu++) {
        const a = baseVertex + iv * row + iu;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        // Outward CCW winding
        this.indices.push(a, b, c);
        this.indices.push(b, d, c);
      }
    }
  }

  addOrientedCone(baseX, baseY, baseZ, rBot, rTop, height, segU, segV, uvRect, dir) {
    const baseVertex = this.positions.length / 3;
    const [u0, v0, u1, v1] = uvRect;
    const dLen = Math.hypot(dir[0], dir[1], dir[2]) || 1;
    const uDir = [dir[0] / dLen, dir[1] / dLen, dir[2] / dLen];

    for (let iv = 0; iv <= segV; iv++) {
      const fv = iv / segV;
      // Smooth rounded tip at top
      const r = rBot * (1 - fv) + rTop * fv;
      const ly = fv * height;
      const slope = (rBot - rTop) / Math.max(0.01, height);

      for (let iu = 0; iu <= segU; iu++) {
        const fu = iu / segU;
        const theta = fu * Math.PI * 2;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);

        const lx = cosT * r;
        const lz = sinT * r;
        const [px, py, pz] = this._alignUpToDir(lx, ly, lz, uDir);

        const [nx, ny, nz] = this._alignUpToDir(cosT, slope, sinT, uDir);
        const nLen = Math.hypot(nx, ny, nz) || 1;

        this.positions.push(baseX + px, baseY + py, baseZ + pz);
        this.normals.push(nx / nLen, ny / nLen, nz / nLen);
        this.uvs.push(u0 + fu * (u1 - u0), v0 + fv * (v1 - v0));
      }
    }

    const row = segU + 1;
    for (let iv = 0; iv < segV; iv++) {
      for (let iu = 0; iu < segU; iu++) {
        const a = baseVertex + iv * row + iu;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        this.indices.push(a, c, b);
        this.indices.push(b, c, d);
      }
    }
  }

  addCarapaceBand(cx, cy, cz, majorRx, majorRy, tubeRz, tubeThick, arcStart, arcEnd, segArc, segTube, uvRect) {
    const baseVertex = this.positions.length / 3;
    const [u0, v0, u1, v1] = uvRect;

    for (let ia = 0; ia <= segArc; ia++) {
      const fa = ia / segArc;
      const ang = arcStart + fa * (arcEnd - arcStart);
      // Centerline along arch in XY plane
      const ax = Math.cos(ang) * majorRx;
      const ay = Math.sin(ang) * majorRy;
      // Outward radial normal in XY plane
      const ox0 = Math.cos(ang) / Math.max(0.01, majorRx);
      const oy0 = Math.sin(ang) / Math.max(0.01, majorRy);
      const oLen = Math.hypot(ox0, oy0) || 1;
      const ox = ox0 / oLen;
      const oy = oy0 / oLen;

      // Taper thickness gently at lower flank edges
      const edgeTaper = 0.65 + 0.35 * Math.sin(fa * Math.PI);

      for (let it = 0; it <= segTube; it++) {
        const ft = it / segTube;
        const tAng = ft * Math.PI * 2;
        const cosT = Math.cos(tAng);
        const sinT = Math.sin(tAng);

        const radialOff = cosT * tubeThick * edgeTaper;
        const zOff = sinT * tubeRz * edgeTaper;

        const px = cx + ax + ox * radialOff;
        const py = cy + ay + oy * radialOff;
        const pz = cz + zOff;

        const nx = ox * cosT;
        const ny = oy * cosT;
        const nz = sinT;
        const nLen = Math.hypot(nx, ny, nz) || 1;

        this.positions.push(px, py, pz);
        this.normals.push(nx / nLen, ny / nLen, nz / nLen);
        this.uvs.push(u0 + fa * (u1 - u0), v0 + ft * (v1 - v0));
      }
    }

    const row = segTube + 1;
    for (let ia = 0; ia < segArc; ia++) {
      for (let it = 0; it < segTube; it++) {
        const a = baseVertex + ia * row + it;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        this.indices.push(a, b, c);
        this.indices.push(b, d, c);
      }
    }
  }

  addSweptTail(points, radii, segRing, uvRect) {
    const baseVertex = this.positions.length / 3;
    const [u0, v0, u1, v1] = uvRect;
    const nPts = points.length;

    for (let i = 0; i < nPts; i++) {
      const fv = i / (nPts - 1);
      const p = points[i];
      const prev = points[Math.max(0, i - 1)];
      const next = points[Math.min(nPts - 1, i + 1)];
      const tx = next[0] - prev[0];
      const ty = next[1] - prev[1];
      const tz = next[2] - prev[2];
      const tLen = Math.hypot(tx, ty, tz) || 1;
      const utx = tx / tLen, uty = ty / tLen, utz = tz / tLen;

      // Right vector = cross(tangent, up)
      let rx = uty * 0 - utz * 1;
      let ry = utz * 0 - utx * 0;
      let rz = utx * 1 - uty * 0;
      // Simplify: cross(t, (0,1,0)) = (-tz, 0, tx)
      rx = -utz;
      ry = 0;
      rz = utx;
      let rLen = Math.hypot(rx, ry, rz);
      if (rLen < 1e-4) {
        rx = 1; ry = 0; rz = 0; rLen = 1;
      }
      rx /= rLen; ry /= rLen; rz /= rLen;

      // Local up = cross(right, tangent)
      const ux = ry * utz - rz * uty;
      const uy = rz * utx - rx * utz;
      const uz = rx * uty - ry * utx;

      const rad = radii[i];
      for (let j = 0; j <= segRing; j++) {
        const fu = j / segRing;
        const ang = fu * Math.PI * 2;
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        const nx = rx * c + ux * s;
        const ny = ry * c + uy * s;
        const nz = rz * c + uz * s;
        const nLen = Math.hypot(nx, ny, nz) || 1;

        this.positions.push(p[0] + nx * rad, p[1] + ny * rad, p[2] + nz * rad);
        this.normals.push(nx / nLen, ny / nLen, nz / nLen);
        this.uvs.push(u0 + fu * (u1 - u0), v0 + fv * (v1 - v0));
      }
    }

    const row = segRing + 1;
    for (let i = 0; i < nPts - 1; i++) {
      for (let j = 0; j < segRing; j++) {
        const a = baseVertex + i * row + j;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        this.indices.push(a, b, c);
        this.indices.push(b, d, c);
      }
    }
  }

  finalizeNormalized(targetHeight) {
    const pos = new Float32Array(this.positions);
    const norm = new Float32Array(this.normals);
    const uv = new Float32Array(this.uvs);

    const bbox = computeBoundingBox(pos);
    const scale = targetHeight / Math.max(0.01, bbox.h);
    for (let i = 0; i < pos.length; i += 3) {
      pos[i] = (pos[i] - bbox.cx) * scale;
      pos[i + 1] = (pos[i + 1] - bbox.minY) * scale;
      pos[i + 2] = (pos[i + 2] - bbox.cz) * scale;
    }

    const vCount = pos.length / 3;
    const indices =
      vCount <= 65535 ? new Uint16Array(this.indices) : new Uint32Array(this.indices);
    return { positions: pos, normals: norm, uvs: uv, indices };
  }
}

// ── Build Quill Hedgehog (hedgehog.glb) ──────────────────────────────────────

function paintHedgehogAtlas() {
  // 256x256 2x2 UV atlas:
  // Top-left  [0..0.5, 0..0.5]: Warm chestnut/sandy-cream belly & face fur
  // Top-right [0.5..1, 0..0.5]: Charcoal/amber/cream banded dorsal quills
  // Bot-left  [0..0.5, 0.5..1]: Warm chestnut paws, ears, & soft snout
  // Bot-right [0.5..1, 0.5..1]: Glossy dark espresso eyes/nose + highlight sheen
  return paintTexture(256, 256, (u, v) => {
    const grain = fbmTile(u, v, 16, 16, 101, 3);
    const fine = fbmTile(u, v, 32, 32, 202, 2);

    if (u < 0.5 && v < 0.5) {
      // Face & warm cream belly
      const lu = u * 2;
      const lv = v * 2;
      const furStripe = Math.sin(lu * Math.PI * 18 + grain * 4) * 0.04;
      const shade = 0.88 + 0.16 * grain + furStripe - lv * 0.08;
      return [232 * shade, 202 * shade, 164 * shade, 255];
    }
    if (u >= 0.5 && v < 0.5) {
      // Banded dorsal quills: v runs base (0) -> tip (1)
      const lv = v * 2;
      const lu = (u - 0.5) * 2;
      const ridge = Math.sin(lu * Math.PI * 16) * 0.06;
      let r, g, b;
      if (lv < 0.28) {
        // Dark chestnut base
        r = 78; g = 52; b = 36;
      } else if (lv < 0.54) {
        // Rich charcoal band
        r = 46; g = 34; b = 28;
      } else if (lv < 0.78) {
        // Warm golden-amber band
        r = 186; g = 132; b = 68;
      } else {
        // Pale cream sharp quill tip
        r = 236; g = 218; b = 184;
      }
      const mod = 0.9 + grain * 0.18 + ridge;
      return [r * mod, g * mod, b * mod, 255];
    }
    if (u < 0.5 && v >= 0.5) {
      // Paws, ears & warm russet body flanks
      const mod = 0.86 + grain * 0.2 + fine * 0.06;
      return [142 * mod, 96 * mod, 66 * mod, 255];
    }
    // Glossy obsidian eyes & nose button
    const lu = (u - 0.5) * 2;
    const lv = (v - 0.5) * 2;
    const specDist = Math.hypot(lu - 0.34, lv - 0.32);
    if (specDist < 0.16) {
      return [245, 248, 255, 255];
    }
    const sheen = 0.85 + fine * 0.2;
    return [30 * sheen, 24 * sheen, 26 * sheen, 255];
  });
}

function createHedgehogGlb() {
  const UV_FACE = [0.02, 0.02, 0.48, 0.48];
  const UV_QUILL = [0.52, 0.02, 0.98, 0.48];
  const UV_BODY = [0.02, 0.52, 0.48, 0.98];
  const UV_EYE = [0.52, 0.52, 0.98, 0.98];

  const b = new SculptMeshBuilder();

  // Main plump woodland back & torso shell
  b.addEllipsoid(0, 0.46, -0.05, 0.38, 0.36, 0.42, 22, 16, UV_BODY);
  // Warm sandy-cream tummy & chest
  b.addEllipsoid(0, 0.42, 0.14, 0.29, 0.28, 0.28, 18, 14, UV_FACE);
  // Expressive rounded face dome
  b.addEllipsoid(0, 0.64, 0.22, 0.25, 0.23, 0.26, 18, 14, UV_FACE);
  // Tapered snout pointing +Z
  b.addOrientedCone(0, 0.62, 0.36, 0.13, 0.032, 0.26, 16, 6, UV_FACE, [0, -0.08, 1]);
  // Glossy dark button nose
  b.addEllipsoid(0, 0.60, 0.62, 0.048, 0.042, 0.046, 12, 10, UV_EYE);

  // Expressive eyes
  for (const side of [-1, 1]) {
    b.addEllipsoid(side * 0.135, 0.71, 0.41, 0.052, 0.056, 0.046, 12, 10, UV_EYE);
    // Cute rounded woodland ears
    b.addEllipsoid(side * 0.22, 0.82, 0.20, 0.075, 0.085, 0.038, 12, 10, UV_BODY, [0.1, side * 0.25, side * -0.18]);
    b.addEllipsoid(side * 0.22, 0.82, 0.22, 0.048, 0.058, 0.024, 10, 8, UV_FACE, [0.1, side * 0.25, side * -0.18]);
    // Tucked rounded forepaws
    b.addEllipsoid(side * 0.29, 0.36, 0.24, 0.095, 0.082, 0.115, 12, 10, UV_BODY, [0.25, side * -0.2, 0]);
    // Sturdy rounded hind feet (grounded at y=0)
    b.addEllipsoid(side * 0.21, 0.08, 0.04, 0.115, 0.08, 0.165, 14, 10, UV_BODY);
  }

  // Tiny stubby tail at -Z
  b.addEllipsoid(0, 0.24, -0.46, 0.075, 0.068, 0.095, 10, 8, UV_BODY);

  // Rich multi-tier fanned sculpted dorsal quill crest (35 smooth tapered quills)
  const quillRings = [
    { elev: 0.26, count: 7, len: 0.29, baseR: 0.056, yOff: 0.56 },
    { elev: 0.64, count: 10, len: 0.33, baseR: 0.058, yOff: 0.54 },
    { elev: 1.04, count: 10, len: 0.31, baseR: 0.056, yOff: 0.50 },
    { elev: 1.42, count: 8, len: 0.27, baseR: 0.052, yOff: 0.44 },
  ];
  for (const ring of quillRings) {
    for (let i = 0; i < ring.count; i++) {
      const frac = ring.count > 1 ? i / (ring.count - 1) - 0.5 : 0;
      const az = frac * 2.25;
      const dx = Math.sin(az) * Math.sin(ring.elev);
      const dy = Math.cos(ring.elev) * 0.92 + 0.14;
      const dz = -Math.cos(az) * Math.sin(ring.elev) - 0.32;
      const len = Math.hypot(dx, dy, dz) || 1;
      const dir = [dx / len, dy / len, dz / len];
      const bx = dir[0] * 0.30;
      const by = ring.yOff + dir[1] * 0.28;
      const bz = -0.08 + dir[2] * 0.30;
      b.addOrientedCone(bx, by, bz, ring.baseR, 0.008, ring.len, 10, 4, UV_QUILL, dir);
    }
  }

  const meshData = b.finalizeNormalized(1.12);
  const png = paintHedgehogAtlas();
  const { gltf, binBuf } = buildRiggedHeroGlb({
    speciesName: "hedgehog",
    meshName: "hedgehog_body",
    ...meshData,
    imageBytes: png,
    imageMimeType: "image/png",
    roughnessFactor: 0.76,
    metallicFactor: 0.04,
    materialName: "HedgehogMaterial",
  });
  const filePath = path.join(MODELS_DIR, "hedgehog.glb");
  const outBytes = writeGlb(filePath, gltf, binBuf);
  console.log(
    `[hero-create] hedgehog.glb -> ${outBytes} bytes (${meshData.positions.length / 3} verts, 7 bones, 7 clips)`,
  );
}

// ── Build Plated Armadillo (armadillo.glb) ───────────────────────────────────

function paintArmadilloAtlas() {
  // 256x256 2x2 UV atlas:
  // Top-left  [0..0.5, 0..0.5]: Terracotta/ochre scalloped dorsal carapace plates
  // Top-right [0.5..1, 0..0.5]: Warm sand/buff underbelly & snout skin
  // Bot-left  [0..0.5, 0.5..1]: Banded armored tail & pale ivory digging claws
  // Bot-right [0.5..1, 0.5..1]: Glossy obsidian eyes & nose tip
  return paintTexture(256, 256, (u, v) => {
    const grain = fbmTile(u, v, 16, 16, 303, 3);
    const fine = fbmTile(u, v, 32, 32, 404, 2);

    if (u < 0.5 && v < 0.5) {
      // Terracotta/ochre scalloped carapace armor with carved horizontal scale cells
      const lu = u * 2;
      const lv = v * 2;
      const cellU = (lu * 10) % 1;
      const cellV = (lv * 4) % 1;
      const seam =
        cellU < 0.09 || cellU > 0.91 || cellV < 0.1 || cellV > 0.9 ? 0.72 : 1.0;
      const bandTint = Math.floor(lv * 4) % 2 === 0 ? 1.0 : 0.88;
      const mod = (0.86 + grain * 0.22 + fine * 0.06) * seam * bandTint;
      return [204 * mod, 126 * mod, 78 * mod, 255];
    }
    if (u >= 0.5 && v < 0.5) {
      // Warm sandy underbelly & ears
      const mod = 0.88 + grain * 0.18;
      return [222 * mod, 186 * mod, 146 * mod, 255];
    }
    if (u < 0.5 && v >= 0.5) {
      // Banded armored tail / claws (v switches between banded ochre and ivory claw band)
      const lv = (v - 0.5) * 2;
      if (lv > 0.72) {
        // Pale ivory claws
        const mod = 0.92 + fine * 0.1;
        return [240 * mod, 228 * mod, 202 * mod, 255];
      }
      const ringBand = Math.sin(lv * Math.PI * 14) > 0 ? 1.0 : 0.78;
      const mod = (0.88 + grain * 0.18) * ringBand;
      return [186 * mod, 118 * mod, 74 * mod, 255];
    }
    // Eyes & nose
    const lu = (u - 0.5) * 2;
    const lv = (v - 0.5) * 2;
    if (Math.hypot(lu - 0.34, lv - 0.32) < 0.16) {
      return [246, 248, 255, 255];
    }
    return [28, 22, 20, 255];
  });
}

function createArmadilloGlb() {
  const UV_PLATE = [0.02, 0.02, 0.48, 0.48];
  const UV_BELLY = [0.52, 0.02, 0.98, 0.48];
  const UV_TAIL = [0.02, 0.52, 0.48, 0.84];
  const UV_CLAW = [0.02, 0.88, 0.48, 0.98];
  const UV_EYE = [0.52, 0.52, 0.98, 0.98];

  const b = new SculptMeshBuilder();

  // Warm sand underbody
  b.addEllipsoid(0, 0.36, 0.0, 0.35, 0.28, 0.42, 20, 14, UV_BELLY);

  // Scapular front dome + pelvic rear dome armor shields
  b.addEllipsoid(0, 0.48, 0.22, 0.35, 0.28, 0.22, 18, 12, UV_PLATE);
  b.addEllipsoid(0, 0.47, -0.25, 0.36, 0.30, 0.24, 18, 12, UV_PLATE);

  // 5 overlapping scalloped curved dorsal carapace armor bands
  const bandZs = [-0.20, -0.10, 0.0, 0.10, 0.20];
  for (let i = 0; i < bandZs.length; i++) {
    const zOff = bandZs[i];
    const archFactor = 1.0 - Math.abs(zOff) * 0.45;
    b.addCarapaceBand(
      0,
      0.43,
      zOff,
      0.38 * archFactor,
      0.36 * archFactor,
      0.072,
      0.068,
      -0.14,
      Math.PI + 0.14,
      20,
      10,
      UV_PLATE,
    );
  }

  // Armored head shield + tapered snout pointing +Z
  b.addEllipsoid(0, 0.58, 0.38, 0.22, 0.19, 0.24, 16, 12, UV_PLATE);
  b.addOrientedCone(0, 0.54, 0.50, 0.125, 0.038, 0.28, 14, 6, UV_BELLY, [0, -0.16, 1]);
  // Snout nose tip
  b.addEllipsoid(0, 0.50, 0.78, 0.042, 0.036, 0.04, 10, 8, UV_EYE);

  // Eyes + tall alert pointed armadillo ears
  for (const side of [-1, 1]) {
    b.addEllipsoid(side * 0.125, 0.62, 0.54, 0.044, 0.048, 0.04, 10, 8, UV_EYE);
    b.addOrientedCone(
      side * 0.16,
      0.70,
      0.34,
      0.068,
      0.014,
      0.28,
      12,
      5,
      UV_BELLY,
      [side * 0.32, 0.92, -0.12],
    );
    // Stout digging forelimbs + 3 curved ivory claws
    b.addEllipsoid(side * 0.32, 0.28, 0.22, 0.105, 0.135, 0.12, 12, 10, UV_BELLY, [0.22, 0, side * -0.15]);
    for (let c = -1; c <= 1; c++) {
      b.addOrientedCone(
        side * (0.31 + c * 0.036),
        0.18,
        0.31,
        0.022,
        0.005,
        0.13,
        8,
        3,
        UV_CLAW,
        [side * 0.06, -0.35, 0.93],
      );
    }
    // Sturdy hind legs & feet grounded at y=0
    b.addEllipsoid(side * 0.24, 0.10, -0.14, 0.125, 0.10, 0.17, 14, 10, UV_BELLY);
  }

  // Tapered curved banded armored tail extending -Z
  b.addSweptTail(
    [
      [0, 0.30, -0.40],
      [0, 0.26, -0.58],
      [0, 0.28, -0.76],
      [0, 0.36, -0.92],
      [0, 0.45, -1.03],
    ],
    [0.105, 0.088, 0.068, 0.044, 0.016],
    12,
    UV_TAIL,
  );

  const meshData = b.finalizeNormalized(1.08);
  const png = paintArmadilloAtlas();
  const { gltf, binBuf } = buildRiggedHeroGlb({
    speciesName: "armadillo",
    meshName: "armadillo_body",
    ...meshData,
    imageBytes: png,
    imageMimeType: "image/png",
    roughnessFactor: 0.62,
    metallicFactor: 0.12,
    materialName: "ArmadilloMaterial",
  });
  const filePath = path.join(MODELS_DIR, "armadillo.glb");
  const outBytes = writeGlb(filePath, gltf, binBuf);
  console.log(
    `[hero-create] armadillo.glb -> ${outBytes} bytes (${meshData.positions.length / 3} verts, 7 bones, 7 clips)`,
  );
}

// ── Procedural Painted PNG Textures for the 3 Blender Landmark Props ─────────

function paintWoodPlankTexture() {
  // Bright neutral-warm timber grain so baseColorTexture * baseColorFactor keeps rich wood hue
  return paintTexture(256, 256, (u, v) => {
    const plankIdx = Math.floor(u * 6);
    const plankEdge = Math.min((u * 6) % 1, 1 - ((u * 6) % 1));
    const seam = plankEdge < 0.045 ? 0.68 : 1.0;
    const grain = fbmTile(u * 2.5 + plankIdx * 0.17, v * 0.6, 8, 24, 501, 3);
    const rings = Math.sin((u * 24 + grain * 5.2) * Math.PI) * 0.08;
    const shade = clamp((0.86 + grain * 0.22 + rings) * seam, 0.52, 1.0);
    return [255 * shade, 246 * shade, 234 * shade, 255];
  });
}

function paintRoofShingleTexture() {
  return paintTexture(256, 256, (u, v) => {
    const row = Math.floor(v * 10);
    const staggerU = (u * 8 + (row % 2) * 0.5) % 1;
    const cellV = (v * 10) % 1;
    const seam = cellV < 0.08 || staggerU < 0.05 ? 0.72 : 1.0;
    const noise = fbmTile(u, v, 12, 12, 509, 3);
    const tileVar = 0.9 + hash2D(Math.floor(u * 8), row, 513) * 0.16;
    const shade = clamp((0.82 + noise * 0.22) * seam * tileVar, 0.55, 1.0);
    return [255 * shade, 240 * shade, 228 * shade, 255];
  });
}

function paintLimestoneBlockTexture() {
  return paintTexture(256, 256, (u, v) => {
    const row = Math.floor(v * 6);
    const staggerU = (u * 4 + (row % 2) * 0.5) % 1;
    const cellV = (v * 6) % 1;
    const mortar = cellV < 0.07 || staggerU < 0.05 ? 0.66 : 1.0;
    const rock = fbmTile(u, v, 10, 10, 601, 3);
    const grit = fbmTile(u, v, 28, 28, 607, 2);
    const blockTint = 0.88 + hash2D(Math.floor(u * 4 + (row % 2) * 0.5), row, 613) * 0.18;
    const shade = clamp((0.8 + rock * 0.2 + grit * 0.08) * mortar * blockTint, 0.52, 1.0);
    return [252 * shade, 250 * shade, 242 * shade, 255];
  });
}

function paintMossStoneTexture() {
  return paintTexture(256, 256, (u, v) => {
    const rock = fbmTile(u, v, 10, 10, 701, 3);
    const mossMask = fbmTile(u, v, 6, 6, 709, 3);
    const base = 0.78 + rock * 0.26;
    if (mossMask > 0.52) {
      const m = clamp((mossMask - 0.52) / 0.32, 0, 1);
      const r = 240 * base * (1 - m * 0.24);
      const g = 252 * base;
      const b = 232 * base * (1 - m * 0.28);
      return [r, g, b, 255];
    }
    return [246 * base, 246 * base, 238 * base, 255];
  });
}

function paintPineBarkTexture() {
  return paintTexture(256, 256, (u, v) => {
    const ridge = Math.sin(u * Math.PI * 22 + fbmTile(u, v, 6, 12, 801, 3) * 5.0);
    const fissure = ridge < -0.35 ? 0.64 : 0.86 + ridge * 0.14;
    const rough = fbmTile(u, v, 16, 24, 809, 3);
    const shade = clamp(fissure * (0.86 + rough * 0.24), 0.48, 1.0);
    return [254 * shade, 242 * shade, 228 * shade, 255];
  });
}

function paintPineNeedleTexture() {
  return paintTexture(256, 256, (u, v) => {
    const tuft = fbmTile(u, v, 14, 14, 901, 3);
    const needles = Math.sin((u * 40 + v * 16 + tuft * 6) * Math.PI) * 0.1;
    const dapple = fbmTile(u, v, 8, 8, 907, 2);
    const shade = clamp(0.82 + tuft * 0.22 + needles + (dapple - 0.5) * 0.14, 0.56, 1.0);
    return [238 * shade, 255 * shade, 236 * shade, 255];
  });
}

function generateBoxProjectedUVs(positions, normals) {
  const vCount = positions.length / 3;
  const uvs = new Float32Array(vCount * 2);
  for (let i = 0; i < vCount; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const nx = Math.abs(normals ? normals[i * 3] : 0);
    const ny = Math.abs(normals ? normals[i * 3 + 1] : 1);
    const nz = Math.abs(normals ? normals[i * 3 + 2] : 0);
    if (ny >= nx && ny >= nz) {
      uvs[i * 2] = x * 0.5;
      uvs[i * 2 + 1] = z * 0.5;
    } else if (nx >= ny && nx >= nz) {
      uvs[i * 2] = z * 0.5;
      uvs[i * 2 + 1] = y * 0.5;
    } else {
      uvs[i * 2] = x * 0.5;
      uvs[i * 2 + 1] = y * 0.5;
    }
  }
  return uvs;
}

function upgradePropGlb(propName, materialTextureMap) {
  const filePath = path.join(PROPS_DIR, `${propName}.glb`);
  const { json, bin } = readGlb(filePath);

  const builder = new BinaryBuilder();
  const newMeshes = [];

  for (const mesh of json.meshes ?? []) {
    const newPrims = [];
    for (const prim of mesh.primitives ?? []) {
      const pos = readAccessorTypedArray(json, bin, prim.attributes.POSITION);
      const norm =
        prim.attributes.NORMAL !== undefined
          ? readAccessorTypedArray(json, bin, prim.attributes.NORMAL)
          : null;
      const uv =
        prim.attributes.TEXCOORD_0 !== undefined
          ? readAccessorTypedArray(json, bin, prim.attributes.TEXCOORD_0)
          : generateBoxProjectedUVs(pos, norm);
      const idx =
        prim.indices !== undefined ? readAccessorTypedArray(json, bin, prim.indices) : null;

      const attrs = {
        POSITION: builder.appendAccessor(pos, "VEC3", COMP_FLOAT, TARGET_ARRAY_BUFFER, true),
      };
      if (norm) {
        attrs.NORMAL = builder.appendAccessor(norm, "VEC3", COMP_FLOAT, TARGET_ARRAY_BUFFER, false);
      }
      attrs.TEXCOORD_0 = builder.appendAccessor(uv, "VEC2", COMP_FLOAT, TARGET_ARRAY_BUFFER, false);

      const newPrim = { attributes: attrs };
      if (idx) {
        const idxComp = idx instanceof Uint32Array ? COMP_UNSIGNED_INT : COMP_UNSIGNED_SHORT;
        newPrim.indices = builder.appendAccessor(
          idx,
          "SCALAR",
          idxComp,
          TARGET_ELEMENT_ARRAY_BUFFER,
          false,
        );
      }
      if (prim.material !== undefined) {
        newPrim.material = prim.material;
      }
      newPrims.push(newPrim);
    }
    newMeshes.push({ name: mesh.name, primitives: newPrims });
  }

  // Embed unique procedural PNG textures for this prop's materials
  const images = [];
  const textures = [];
  const texIndexByKey = new Map();

  for (const [key, pngFn] of Object.entries(materialTextureMap.textures)) {
    const pngBytes = pngFn();
    const bvIdx = builder.appendRaw(pngBytes, undefined);
    const imgIdx = images.length;
    images.push({
      bufferView: bvIdx,
      mimeType: "image/png",
      name: `${propName}_${key}`,
    });
    const texIdx = textures.length;
    textures.push({
      sampler: 0,
      source: imgIdx,
    });
    texIndexByKey.set(key, texIdx);
  }

  const newMaterials = (json.materials ?? []).map((mat) => {
    const copy = structuredClone(mat);
    const texKey = materialTextureMap.byMaterialName[mat.name];
    if (texKey && texIndexByKey.has(texKey)) {
      if (!copy.pbrMetallicRoughness) {
        copy.pbrMetallicRoughness = {};
      }
      copy.pbrMetallicRoughness.baseColorTexture = {
        index: texIndexByKey.get(texKey),
      };
    } else if (copy.pbrMetallicRoughness?.baseColorTexture) {
      delete copy.pbrMetallicRoughness.baseColorTexture;
    }
    return copy;
  });

  const binBuf = builder.finish();
  const gltf = {
    asset: {
      generator: "Critter Siege Prop Texture Pipeline v1.0",
      version: "2.0",
    },
    ...(json.extensionsUsed ? { extensionsUsed: json.extensionsUsed } : {}),
    scene: json.scene ?? 0,
    scenes: json.scenes,
    nodes: json.nodes,
    meshes: newMeshes,
    materials: newMaterials,
    textures,
    images,
    samplers: [
      {
        magFilter: 9729,
        minFilter: 9987,
        wrapS: 10497,
        wrapT: 10497,
      },
    ],
    accessors: builder.accessors,
    bufferViews: builder.bufferViews,
    buffers: [
      {
        byteLength: binBuf.length,
      },
    ],
  };

  const outBytes = writeGlb(filePath, gltf, binBuf);
  console.log(
    `[prop-upgrade] props/${propName}.glb -> ${outBytes} bytes (${newMeshes.length} meshes, ${textures.length} textures)`,
  );
}

// ── Main Execution ───────────────────────────────────────────────────────────

function main() {
  console.log("Building Critter Siege Milestone 4 Rigged Hero & Textured Prop GLBs...");

  // 1. Upgrade 4 existing sculpted hero GLBs with 7-bone rig + skinning + 7 AnimationClips
  for (const species of ["mole", "norway_rat", "badger", "glider_squirrel"]) {
    upgradeExistingHeroGlb(species);
  }

  // 2. Create sculpted, textured, rigged GLBs for the 2 unlockable species
  createHedgehogGlb();
  createArmadilloGlb();

  // 3. Upgrade 3 Blender landmark prop GLBs with embedded painted procedural PNG textures
  upgradePropGlb("watchtower", {
    textures: {
      wood: paintWoodPlankTexture,
      roof: paintRoofShingleTexture,
      stone: paintLimestoneBlockTexture,
      moss_stone: paintMossStoneTexture,
    },
    byMaterialName: {
      Wood: "wood",
      Roof: "roof",
      Stone: "stone",
      MossStone: "moss_stone",
    },
  });

  upgradePropGlb("ruin_arch", {
    textures: {
      limestone: paintLimestoneBlockTexture,
      moss_stone: paintMossStoneTexture,
    },
    byMaterialName: {
      ArchStone: "limestone",
      ArchMoss: "moss_stone",
    },
  });

  upgradePropGlb("gnarled_pine", {
    textures: {
      bark: paintPineBarkTexture,
      needles: paintPineNeedleTexture,
    },
    byMaterialName: {
      Bark: "bark",
      PineDark: "needles",
      PineMid: "needles",
      PineBright: "needles",
    },
  });

  // Ensure mulberry32 is exercised deterministically for sanity if needed
  const rng = mulberry32(42);
  void rng();

  console.log("All 9 GLB assets built cleanly!");
}

main();
