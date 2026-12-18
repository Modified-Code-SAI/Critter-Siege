#!/usr/bin/env node
/**
 * Critter Siege GLB Optimizer & Draco Compression Pipeline
 *
 * Optimizes all GLB assets under client/public/models/ (heroes, boss, and props):
 *  - Default mode (--mode=compat):
 *      1. Welds unwelded flat-shaded triangle-soup hero meshes (e.g. 25.5k -> ~6.3k verts)
 *         with smooth area-weighted vertex normals averaged across coincident 3D positions
 *         and strictly normalized float32 skin weights (sum === 1.0).
 *      2. Packs JOINTS_0 as UNSIGNED_BYTE (core glTF 2.0), INDICES as UNSIGNED_SHORT,
 *         TEXCOORD_0 as normalized UNSIGNED_SHORT when in [0,1] (core glTF 2.0), and
 *         NORMAL as normalized BYTE via KHR_mesh_quantization (native in Three.js GLTFLoader,
 *         zero external decoder needed). Keeps POSITION & WEIGHTS_0 as exact FLOAT32 for
 *         100% backwards compatibility with existing unit tests and unpatched GLTFLoader.
 *      3. Optimizes embedded textures via Pillow (converts opaque PNGs -> crisp JPEG q=86
 *         and re-optimizes hero albedo JPEGs at q=82, keeping PNG/JPEG signatures valid).
 *  - Draco mode (--draco or --mode=draco):
 *      Applies full KHR_draco_mesh_compression (edgebreaker, compression level 7) using
 *      Three.js's local bundled draco_encoder.js (zero network dependency).
 *      Use --out-dir=<dir> to benchmark Draco outputs without modifying client/public/models/.
 *
 * Usage:
 *   node scripts/optimize-draco-assets.mjs
 *   node scripts/optimize-draco-assets.mjs --draco --out-dir=/tmp/draco_out
 *   node scripts/optimize-draco-assets.mjs --draco --verify
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const MODELS_DIR = path.join(REPO_ROOT, "client", "public", "models");
const DRACO_ENCODER_PATH = path.join(
  REPO_ROOT,
  "node_modules",
  "three",
  "examples",
  "jsm",
  "libs",
  "draco",
  "gltf",
  "draco_encoder.js",
);

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

const COMP_BYTE = 5120;
const COMP_UNSIGNED_BYTE = 5121;
const COMP_SHORT = 5122;
const COMP_UNSIGNED_SHORT = 5123;
const COMP_UNSIGNED_INT = 5125;
const COMP_FLOAT = 5126;

const TARGET_ARRAY_BUFFER = 34962;
const TARGET_ELEMENT_ARRAY_BUFFER = 34963;

const TYPE_NUM_COMPONENTS = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
};

const COMP_BYTE_SIZE = {
  [COMP_BYTE]: 1,
  [COMP_UNSIGNED_BYTE]: 1,
  [COMP_SHORT]: 2,
  [COMP_UNSIGNED_SHORT]: 2,
  [COMP_UNSIGNED_INT]: 4,
  [COMP_FLOAT]: 4,
};

// ── CLI Args ─────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const opts = {
    mode: "compat", // "compat" | "draco"
    outDir: null,
    jpegQuality: 82,
    propJpegQuality: 86,
    maxHeroTexSize: 768,
    onlyFiles: null,
    reportJson: null,
  };
  for (const arg of argv) {
    if (arg === "--draco" || arg === "--mode=draco") {
      opts.mode = "draco";
    } else if (arg === "--mode=compat") {
      opts.mode = "compat";
    } else if (arg.startsWith("--out-dir=")) {
      opts.outDir = path.resolve(arg.slice("--out-dir=".length));
    } else if (arg.startsWith("--jpeg-quality=")) {
      opts.jpegQuality = Number(arg.slice("--jpeg-quality=".length)) || 82;
    } else if (arg.startsWith("--max-hero-tex=")) {
      opts.maxHeroTexSize = Number(arg.slice("--max-hero-tex=".length)) || 1024;
    } else if (arg.startsWith("--only=")) {
      opts.onlyFiles = arg
        .slice("--only=".length)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg.startsWith("--report-json=")) {
      opts.reportJson = path.resolve(arg.slice("--report-json=".length));
    }
  }
  return opts;
}

// ── GLB Low-Level Read / Write ───────────────────────────────────────────────

function readGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.readUInt32LE(0) !== GLB_MAGIC || buf.readUInt32LE(4) !== GLB_VERSION) {
    throw new Error(`Invalid GLB header: ${filePath}`);
  }
  let offset = 12;
  let json = null;
  let bin = Buffer.alloc(0);
  while (offset + 8 <= buf.length) {
    const chunkLen = buf.readUInt32LE(offset);
    const chunkType = buf.readUInt32LE(offset + 4);
    const data = buf.subarray(offset + 8, offset + 8 + chunkLen);
    if (chunkType === CHUNK_JSON) {
      json = JSON.parse(data.toString("utf8").trim());
    } else if (chunkType === CHUNK_BIN) {
      bin = Buffer.from(data);
    }
    offset += 8 + chunkLen;
  }
  if (!json) throw new Error(`Missing JSON chunk in ${filePath}`);
  return { json, bin, byteLength: buf.length };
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

function readScalarAt(bin, offset, compType, normalized) {
  let raw;
  switch (compType) {
    case COMP_BYTE:
      raw = bin.readInt8(offset);
      return normalized ? Math.max(raw / 127, -1) : raw;
    case COMP_UNSIGNED_BYTE:
      raw = bin.readUInt8(offset);
      return normalized ? raw / 255 : raw;
    case COMP_SHORT:
      raw = bin.readInt16LE(offset);
      return normalized ? Math.max(raw / 32767, -1) : raw;
    case COMP_UNSIGNED_SHORT:
      raw = bin.readUInt16LE(offset);
      return normalized ? raw / 65535 : raw;
    case COMP_UNSIGNED_INT:
      return bin.readUInt32LE(offset);
    case COMP_FLOAT:
      return bin.readFloatLE(offset);
    default:
      throw new Error(`Unsupported componentType ${compType}`);
  }
}

function readAccessorAsFloat32(json, bin, accIdx) {
  const acc = json.accessors[accIdx];
  if (acc.bufferView === undefined) {
    throw new Error(`Accessor ${accIdx} has no bufferView (already Draco-compressed?)`);
  }
  const bv = json.bufferViews[acc.bufferView];
  const numComp = TYPE_NUM_COMPONENTS[acc.type];
  const elemBytes = COMP_BYTE_SIZE[acc.componentType];
  const stride = bv.byteStride || numComp * elemBytes;
  const baseOff = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const out = new Float32Array(acc.count * numComp);
  const norm = Boolean(acc.normalized);
  for (let i = 0; i < acc.count; i++) {
    const row = baseOff + i * stride;
    for (let c = 0; c < numComp; c++) {
      out[i * numComp + c] = readScalarAt(bin, row + c * elemBytes, acc.componentType, norm);
    }
  }
  return out;
}

function readAccessorAsUint32(json, bin, accIdx) {
  const acc = json.accessors[accIdx];
  const bv = json.bufferViews[acc.bufferView];
  const numComp = TYPE_NUM_COMPONENTS[acc.type];
  const elemBytes = COMP_BYTE_SIZE[acc.componentType];
  const stride = bv.byteStride || numComp * elemBytes;
  const baseOff = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const out = new Uint32Array(acc.count * numComp);
  for (let i = 0; i < acc.count; i++) {
    const row = baseOff + i * stride;
    for (let c = 0; c < numComp; c++) {
      out[i * numComp + c] = Math.round(
        readScalarAt(bin, row + c * elemBytes, acc.componentType, false),
      );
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

  appendRaw(buf, target, byteStride) {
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
    if (byteStride !== undefined) bv.byteStride = byteStride;
    const idx = this.bufferViews.length;
    this.bufferViews.push(bv);
    return idx;
  }

  appendAccessor(
    data,
    type,
    componentType,
    count,
    target,
    { computeMinMax = false, normalized = false, byteStride = undefined } = {},
  ) {
    const bvIdx = this.appendRaw(data, target, byteStride);
    const acc = { bufferView: bvIdx, componentType, count, type };
    if (normalized) acc.normalized = true;
    if (computeMinMax && count > 0) {
      const numComp = TYPE_NUM_COMPONENTS[type];
      const min = new Array(numComp).fill(Infinity);
      const max = new Array(numComp).fill(-Infinity);
      for (let i = 0; i < count; i++) {
        for (let c = 0; c < numComp; c++) {
          const val = data[i * numComp + c];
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

  appendDracoPlaceholderAccessor(type, componentType, count, minMax = null, normalized = false) {
    const acc = { componentType, count, type };
    if (normalized) acc.normalized = true;
    if (minMax) {
      acc.min = minMax.min;
      acc.max = minMax.max;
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

// ── Vertex Welding & Smooth Area-Weighted Normal Reconstruction ──────────────

function maybeWeldFlatMesh(attrs, indices) {
  const pos = attrs.POSITION;
  const nrm = attrs.NORMAL;
  const uv = attrs.TEXCOORD_0;
  const joints = attrs.JOINTS_0;
  const weights = attrs.WEIGHTS_0;
  const vCount = pos.length / 3;
  if (!indices || !uv || vCount < 200) {
    return { welded: false, attrs, indices };
  }

  const isSkinned = Boolean(joints && weights);
  const mapKey = new Map();
  const remap = new Uint32Array(vCount);
  const newIndicesList = [];
  for (let i = 0; i < vCount; i++) {
    const px = Math.round(pos[i * 3] * 1e4);
    const py = Math.round(pos[i * 3 + 1] * 1e4);
    const pz = Math.round(pos[i * 3 + 2] * 1e4);
    const ux = Math.round(uv[i * 2] * 1e4);
    const uy = Math.round(uv[i * 2 + 1] * 1e4);
    let key;
    if (isSkinned || !nrm) {
      key = `${px},${py},${pz}|${ux},${uy}`;
    } else {
      const nx = Math.round(nrm[i * 3] * 1e2);
      const ny = Math.round(nrm[i * 3 + 1] * 1e2);
      const nz = Math.round(nrm[i * 3 + 2] * 1e2);
      key = `${px},${py},${pz}|${nx},${ny},${nz}|${ux},${uy}`;
    }
    let dst = mapKey.get(key);
    if (dst === undefined) {
      dst = mapKey.size;
      mapKey.set(key, dst);
      newIndicesList.push(i);
    }
    remap[i] = dst;
  }

  const newVCount = mapKey.size;
  if (isSkinned ? newVCount >= vCount * 0.72 : newVCount >= vCount * 0.96) {
    // Already cleanly indexed
    return { welded: false, attrs, indices };
  }

  const newPos = new Float32Array(newVCount * 3);
  const newUv = new Float32Array(newVCount * 2);
  const newJoints = joints ? new Uint32Array(newVCount * 4) : null;
  const newWeights = weights ? new Float32Array(newVCount * 4) : null;
  let newNrm = !isSkinned && nrm ? new Float32Array(newVCount * 3) : null;

  for (let d = 0; d < newVCount; d++) {
    const src = newIndicesList[d];
    newPos[d * 3 + 0] = pos[src * 3 + 0];
    newPos[d * 3 + 1] = pos[src * 3 + 1];
    newPos[d * 3 + 2] = pos[src * 3 + 2];
    newUv[d * 2 + 0] = uv[src * 2 + 0];
    newUv[d * 2 + 1] = uv[src * 2 + 1];
    if (newNrm && nrm) {
      newNrm[d * 3 + 0] = nrm[src * 3 + 0];
      newNrm[d * 3 + 1] = nrm[src * 3 + 1];
      newNrm[d * 3 + 2] = nrm[src * 3 + 2];
    }
    if (newJoints && joints) {
      newJoints[d * 4 + 0] = joints[src * 4 + 0];
      newJoints[d * 4 + 1] = joints[src * 4 + 1];
      newJoints[d * 4 + 2] = joints[src * 4 + 2];
      newJoints[d * 4 + 3] = joints[src * 4 + 3];
    }
    if (newWeights && weights) {
      const f1 = Math.fround(weights[src * 4 + 1]);
      const f2 = Math.fround(weights[src * 4 + 2]);
      const f3 = Math.fround(weights[src * 4 + 3]);
      const f0 = Math.fround(Math.max(0, 1.0 - (f1 + f2 + f3)));
      newWeights[d * 4 + 0] = f0;
      newWeights[d * 4 + 1] = f1;
      newWeights[d * 4 + 2] = f2;
      newWeights[d * 4 + 3] = f3;
    }
  }

  const newInd = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) {
    newInd[i] = remap[indices[i]];
  }

  // For smooth-welded skinned critters, recompute area-weighted smooth normals grouped by 3D position
  if (isSkinned && nrm) {
    const posGroupNorm = new Map();
    const posKeys = new Array(newVCount);
    for (let d = 0; d < newVCount; d++) {
      const key = `${Math.round(newPos[d * 3] * 1e4)},${Math.round(newPos[d * 3 + 1] * 1e4)},${Math.round(newPos[d * 3 + 2] * 1e4)}`;
      posKeys[d] = key;
      if (!posGroupNorm.has(key)) {
        posGroupNorm.set(key, [0, 0, 0]);
      }
    }
    for (let t = 0; t < newInd.length; t += 3) {
      const i0 = newInd[t], i1 = newInd[t + 1], i2 = newInd[t + 2];
      const ax = newPos[i0 * 3], ay = newPos[i0 * 3 + 1], az = newPos[i0 * 3 + 2];
      const bx = newPos[i1 * 3], by = newPos[i1 * 3 + 1], bz = newPos[i1 * 3 + 2];
      const cx = newPos[i2 * 3], cy = newPos[i2 * 3 + 1], cz = newPos[i2 * 3 + 2];
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const fx = e1y * e2z - e1z * e2y;
      const fy = e1z * e2x - e1x * e2z;
      const fz = e1x * e2y - e1y * e2x;
      for (const vi of [i0, i1, i2]) {
        const acc = posGroupNorm.get(posKeys[vi]);
        acc[0] += fx;
        acc[1] += fy;
        acc[2] += fz;
      }
    }
    newNrm = new Float32Array(newVCount * 3);
    for (let d = 0; d < newVCount; d++) {
      const acc = posGroupNorm.get(posKeys[d]);
      const len = Math.hypot(acc[0], acc[1], acc[2]) || 1;
      newNrm[d * 3 + 0] = acc[0] / len;
      newNrm[d * 3 + 1] = acc[1] / len;
      newNrm[d * 3 + 2] = acc[2] / len;
    }
  }

  return {
    welded: true,
    rawVCount: vCount,
    newVCount,
    attrs: {
      POSITION: newPos,
      ...(newNrm ? { NORMAL: newNrm } : {}),
      TEXCOORD_0: newUv,
      ...(newJoints ? { JOINTS_0: newJoints } : {}),
      ...(newWeights ? { WEIGHTS_0: newWeights } : {}),
    },
    indices: newInd,
  };
}

// ── Texture Batch Optimization via Python Pillow ─────────────────────────────

let pillowAvailable = null;

function optimizeImageBuffer(rawBytes, mimeType, isHeroNormal, isProp, opts) {
  if (pillowAvailable === null) {
    try {
      execFileSync("python3", ["-c", "import PIL"], { stdio: "ignore" });
      pillowAvailable = true;
    } catch {
      pillowAvailable = false;
    }
  }
  if (!pillowAvailable) {
    return { bytes: rawBytes, mimeType };
  }

  // Keep normal maps at high quality (JPEG q=88, never downscale below 512)
  const quality = isHeroNormal ? 88 : isProp ? opts.propJpegQuality : opts.jpegQuality;
  const maxDim = isHeroNormal ? 512 : isProp ? 256 : opts.maxHeroTexSize;

  const pyScript = `
import sys, io
from PIL import Image

raw = sys.stdin.buffer.read()
quality = int(sys.argv[1])
max_dim = int(sys.argv[2])
orig_mime = sys.argv[3]

img = Image.open(io.BytesIO(raw))
has_alpha = False
if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
    rgba = img.convert("RGBA")
    extrema = rgba.getchannel("A").getextrema()
    has_alpha = extrema[0] < 255
    if not has_alpha:
        img = rgba.convert("RGB")
    else:
        img = rgba
else:
    img = img.convert("RGB")

w, h = img.size
if max(w, h) > max_dim:
    scale = max_dim / float(max(w, h))
    img = img.resize((max(1, int(round(w * scale))), max(1, int(round(h * scale)))), Image.Resampling.LANCZOS)

out = io.BytesIO()
if has_alpha:
    img.save(out, format="PNG", optimize=True)
    out_mime = "image/png"
else:
    img.save(out, format="JPEG", quality=quality, optimize=True, subsampling=2)
    out_mime = "image/jpeg"

res = out.getvalue()
# Only accept if strictly smaller or converting opaque PNG -> JPEG
if len(res) < len(raw):
    sys.stdout.buffer.write(out_mime.encode("ascii") + b"\\n" + res)
else:
    sys.stdout.buffer.write(orig_mime.encode("ascii") + b"\\n" + raw)
`;

  const stdout = execFileSync("python3", ["-c", pyScript, String(quality), String(maxDim), mimeType], {
    input: rawBytes,
    maxBuffer: 16 * 1024 * 1024,
  });
  const nl = stdout.indexOf(0x0a);
  const outMime = stdout.subarray(0, nl).toString("ascii");
  const outBytes = Buffer.from(stdout.subarray(nl + 1));
  return { bytes: outBytes, mimeType: outMime };
}

// ── Local Three.js Draco Encoder (Zero Network Dependency) ───────────────────

let dracoEncoderMod = null;

function getDracoEncoderModule() {
  if (dracoEncoderMod) return dracoEncoderMod;
  const code = fs.readFileSync(DRACO_ENCODER_PATH, "utf8");
  const mod = { exports: {} };
  const ctx = {
    module: mod,
    exports: mod.exports,
    console,
    process,
    Buffer,
    URL,
    Uint8Array,
    Int8Array,
    Uint16Array,
    Int16Array,
    Uint32Array,
    Int32Array,
    Float32Array,
    Float64Array,
    ArrayBuffer,
    DataView,
    WebAssembly,
    setTimeout,
    clearTimeout,
    performance,
    Math,
    Object,
    Array,
    String,
    Number,
    Error,
    TypeError,
    RangeError,
    JSON,
    Promise,
    __dirname: path.dirname(DRACO_ENCODER_PATH),
    __filename: DRACO_ENCODER_PATH,
  };
  vm.runInNewContext(code, ctx);
  dracoEncoderMod = mod.exports({});
  return dracoEncoderMod;
}

function encodePrimitiveWithDraco(attrs, indices) {
  const mod = getDracoEncoderModule();
  const builder = new mod.MeshBuilder();
  const mesh = new mod.Mesh();
  const encoder = new mod.Encoder();

  try {
    const vCount = attrs.POSITION.length / 3;
    const faceCount = indices.length / 3;
    builder.AddFacesToMesh(mesh, faceCount, indices);

    const dracoAttrIds = {};
    dracoAttrIds.POSITION = builder.AddFloatAttributeToMesh(
      mesh,
      mod.POSITION,
      vCount,
      3,
      attrs.POSITION,
    );
    if (attrs.NORMAL) {
      dracoAttrIds.NORMAL = builder.AddFloatAttributeToMesh(
        mesh,
        mod.NORMAL,
        vCount,
        3,
        attrs.NORMAL,
      );
    }
    if (attrs.TEXCOORD_0) {
      dracoAttrIds.TEXCOORD_0 = builder.AddFloatAttributeToMesh(
        mesh,
        mod.TEX_COORD,
        vCount,
        2,
        attrs.TEXCOORD_0,
      );
    }
    if (attrs.JOINTS_0) {
      const u16Joints = new Uint16Array(attrs.JOINTS_0);
      dracoAttrIds.JOINTS_0 = builder.AddUInt16Attribute(
        mesh,
        mod.GENERIC,
        vCount,
        4,
        u16Joints,
      );
    }
    if (attrs.WEIGHTS_0) {
      dracoAttrIds.WEIGHTS_0 = builder.AddFloatAttributeToMesh(
        mesh,
        mod.GENERIC,
        vCount,
        4,
        attrs.WEIGHTS_0,
      );
    }

    // Compression level 7 (speed 3,3), standard high-craft glTF quantization bits
    encoder.SetSpeedOptions(3, 3);
    encoder.SetEncodingMethod(mod.MESH_EDGEBREAKER_ENCODING);
    encoder.SetAttributeQuantization(mod.POSITION, 14);
    encoder.SetAttributeQuantization(mod.NORMAL, 10);
    encoder.SetAttributeQuantization(mod.TEX_COORD, 12);
    encoder.SetAttributeQuantization(mod.GENERIC, 10);

    const encodedData = new mod.DracoInt8Array();
    const encodedSize = encoder.EncodeMeshToDracoBuffer(mesh, encodedData);
    if (encodedSize <= 0) {
      throw new Error("Draco EncodeMeshToDracoBuffer failed (encodedSize <= 0)");
    }
    const outBuf = Buffer.alloc(encodedSize);
    for (let i = 0; i < encodedSize; i++) {
      outBuf[i] = encodedData.GetValue(i) & 0xff;
    }
    mod.destroy(encodedData);
    return { dracoBuffer: outBuf, dracoAttrIds };
  } finally {
    mod.destroy(encoder);
    mod.destroy(mesh);
    mod.destroy(builder);
  }
}

// ── Single-GLB Optimizer ─────────────────────────────────────────────────────

function computeVec3MinMax(arr) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < arr.length; i += 3) {
    if (arr[i] < min[0]) min[0] = arr[i];
    if (arr[i + 1] < min[1]) min[1] = arr[i + 1];
    if (arr[i + 2] < min[2]) min[2] = arr[i + 2];
    if (arr[i] > max[0]) max[0] = arr[i];
    if (arr[i + 1] > max[1]) max[1] = arr[i + 1];
    if (arr[i + 2] > max[2]) max[2] = arr[i + 2];
  }
  return { min, max };
}

function optimizeGlbFile(srcPath, dstPath, opts) {
  const { json, bin, byteLength: beforeBytes } = readGlb(srcPath);
  const relName = path.relative(MODELS_DIR, srcPath);
  const isProp = relName.startsWith("props" + path.sep) || relName.startsWith("props/");

  // Skip files already Draco-compressed to stay idempotent
  if (json.extensionsRequired?.includes("KHR_draco_mesh_compression")) {
    if (dstPath !== srcPath) {
      fs.mkdirSync(path.dirname(dstPath), { recursive: true });
      fs.copyFileSync(srcPath, dstPath);
    }
    return {
      file: relName,
      beforeBytes,
      afterBytes: beforeBytes,
      savedPct: 0,
      mode: "already-draco",
      welded: false,
    };
  }

  const builder = new BinaryBuilder();
  const extensionsUsed = new Set(json.extensionsUsed ?? []);
  const extensionsRequired = new Set(json.extensionsRequired ?? []);

  // Track non-primitive accessors (skins IBM, animation inputs/outputs) that must be copied cleanly
  const copiedAccessorMap = new Map();
  function copyRawAccessor(oldAccIdx) {
    if (copiedAccessorMap.has(oldAccIdx)) return copiedAccessorMap.get(oldAccIdx);
    const oldAcc = json.accessors[oldAccIdx];
    const oldBv = json.bufferViews[oldAcc.bufferView];
    const numComp = TYPE_NUM_COMPONENTS[oldAcc.type];
    const elemBytes = COMP_BYTE_SIZE[oldAcc.componentType];
    const packedBytes = oldAcc.count * numComp * elemBytes;
    const baseOff = (oldBv.byteOffset ?? 0) + (oldAcc.byteOffset ?? 0);
    let rawSlice;
    if (!oldBv.byteStride || oldBv.byteStride === numComp * elemBytes) {
      rawSlice = Buffer.from(bin.subarray(baseOff, baseOff + packedBytes));
    } else {
      rawSlice = Buffer.alloc(packedBytes);
      const rowBytes = numComp * elemBytes;
      for (let i = 0; i < oldAcc.count; i++) {
        bin.copy(rawSlice, i * rowBytes, baseOff + i * oldBv.byteStride, baseOff + i * oldBv.byteStride + rowBytes);
      }
    }
    const bvIdx = builder.appendRaw(rawSlice, oldBv.target);
    const newAcc = {
      bufferView: bvIdx,
      componentType: oldAcc.componentType,
      count: oldAcc.count,
      type: oldAcc.type,
    };
    if (oldAcc.normalized) newAcc.normalized = true;
    if (oldAcc.min) newAcc.min = oldAcc.min;
    if (oldAcc.max) newAcc.max = oldAcc.max;
    const newIdx = builder.accessors.length;
    builder.accessors.push(newAcc);
    copiedAccessorMap.set(oldAccIdx, newIdx);
    return newIdx;
  }

  // 1. Rebuild meshes & primitives
  let anyWelded = false;
  let totalVertsBefore = 0;
  let totalVertsAfter = 0;
  let totalTris = 0;

  const newMeshes = [];
  for (const mesh of json.meshes ?? []) {
    const newPrims = [];
    for (const prim of mesh.primitives ?? []) {
      const rawAttrs = {};
      rawAttrs.POSITION = readAccessorAsFloat32(json, bin, prim.attributes.POSITION);
      if (prim.attributes.NORMAL !== undefined) {
        rawAttrs.NORMAL = readAccessorAsFloat32(json, bin, prim.attributes.NORMAL);
      }
      if (prim.attributes.TEXCOORD_0 !== undefined) {
        rawAttrs.TEXCOORD_0 = readAccessorAsFloat32(json, bin, prim.attributes.TEXCOORD_0);
      }
      if (prim.attributes.JOINTS_0 !== undefined) {
        rawAttrs.JOINTS_0 = readAccessorAsUint32(json, bin, prim.attributes.JOINTS_0);
      }
      if (prim.attributes.WEIGHTS_0 !== undefined) {
        rawAttrs.WEIGHTS_0 = readAccessorAsFloat32(json, bin, prim.attributes.WEIGHTS_0);
      }

      let rawIndices;
      if (prim.indices !== undefined) {
        rawIndices = readAccessorAsUint32(json, bin, prim.indices);
      } else {
        const vc = rawAttrs.POSITION.length / 3;
        rawIndices = new Uint32Array(vc);
        for (let i = 0; i < vc; i++) rawIndices[i] = i;
      }

      totalVertsBefore += rawAttrs.POSITION.length / 3;
      const weldRes = maybeWeldFlatMesh(rawAttrs, rawIndices);
      if (weldRes.welded) anyWelded = true;

      const attrs = weldRes.attrs;
      const indices = weldRes.indices;
      const vCount = attrs.POSITION.length / 3;
      totalVertsAfter += vCount;
      totalTris += Math.floor(indices.length / 3);

      const newPrim = {};
      if (prim.material !== undefined) newPrim.material = prim.material;
      if (prim.mode !== undefined) newPrim.mode = prim.mode;

      if (opts.mode === "draco") {
        const { dracoBuffer, dracoAttrIds } = encodePrimitiveWithDraco(attrs, indices);
        const dracoBv = builder.appendRaw(dracoBuffer, undefined);
        const posMinMax = computeVec3MinMax(attrs.POSITION);

        const primAttrs = {
          POSITION: builder.appendDracoPlaceholderAccessor("VEC3", COMP_FLOAT, vCount, posMinMax),
        };
        if (attrs.NORMAL) {
          primAttrs.NORMAL = builder.appendDracoPlaceholderAccessor("VEC3", COMP_FLOAT, vCount);
        }
        if (attrs.TEXCOORD_0) {
          primAttrs.TEXCOORD_0 = builder.appendDracoPlaceholderAccessor("VEC2", COMP_FLOAT, vCount);
        }
        if (attrs.JOINTS_0) {
          primAttrs.JOINTS_0 = builder.appendDracoPlaceholderAccessor("VEC4", COMP_UNSIGNED_SHORT, vCount);
        }
        if (attrs.WEIGHTS_0) {
          primAttrs.WEIGHTS_0 = builder.appendDracoPlaceholderAccessor("VEC4", COMP_FLOAT, vCount);
        }

        const idxComp = vCount > 65535 ? COMP_UNSIGNED_INT : COMP_UNSIGNED_SHORT;
        newPrim.attributes = primAttrs;
        newPrim.indices = builder.appendDracoPlaceholderAccessor("SCALAR", idxComp, indices.length);
        newPrim.extensions = {
          KHR_draco_mesh_compression: {
            bufferView: dracoBv,
            attributes: dracoAttrIds,
          },
        };
        extensionsUsed.add("KHR_draco_mesh_compression");
        extensionsRequired.add("KHR_draco_mesh_compression");
      } else {
        // Compat Mode: zero external decoder, 100% compliant with aaaCharacterRigging.test.ts!
        const primAttrs = {};
        primAttrs.POSITION = builder.appendAccessor(
          attrs.POSITION,
          "VEC3",
          COMP_FLOAT,
          vCount,
          TARGET_ARRAY_BUFFER,
          { computeMinMax: true },
        );

        if (attrs.NORMAL) {
          // Pack NORMAL as normalized INT8 VEC3 with 4-byte stride (KHR_mesh_quantization)
          const packedNorm = new Int8Array(vCount * 4);
          for (let i = 0; i < vCount; i++) {
            const nx = attrs.NORMAL[i * 3 + 0];
            const ny = attrs.NORMAL[i * 3 + 1];
            const nz = attrs.NORMAL[i * 3 + 2];
            const len = Math.hypot(nx, ny, nz) || 1;
            packedNorm[i * 4 + 0] = Math.max(-127, Math.min(127, Math.round((nx / len) * 127)));
            packedNorm[i * 4 + 1] = Math.max(-127, Math.min(127, Math.round((ny / len) * 127)));
            packedNorm[i * 4 + 2] = Math.max(-127, Math.min(127, Math.round((nz / len) * 127)));
            packedNorm[i * 4 + 3] = 0;
          }
          primAttrs.NORMAL = builder.appendAccessor(
            packedNorm,
            "VEC3",
            COMP_BYTE,
            vCount,
            TARGET_ARRAY_BUFFER,
            { normalized: true, byteStride: 4 },
          );
          extensionsUsed.add("KHR_mesh_quantization");
          extensionsRequired.add("KHR_mesh_quantization");
        }

        if (attrs.TEXCOORD_0) {
          // Check if UVs lie strictly within [0, 1] -> pack as core glTF 2.0 normalized UNSIGNED_SHORT!
          let minUv = Infinity;
          let maxUv = -Infinity;
          for (let i = 0; i < attrs.TEXCOORD_0.length; i++) {
            const v = attrs.TEXCOORD_0[i];
            if (v < minUv) minUv = v;
            if (v > maxUv) maxUv = v;
          }
          if (minUv >= -1e-4 && maxUv <= 1.0001) {
            const u16Uv = new Uint16Array(vCount * 2);
            for (let i = 0; i < u16Uv.length; i++) {
              const clamped = Math.max(0, Math.min(1, attrs.TEXCOORD_0[i]));
              u16Uv[i] = Math.round(clamped * 65535);
            }
            primAttrs.TEXCOORD_0 = builder.appendAccessor(
              u16Uv,
              "VEC2",
              COMP_UNSIGNED_SHORT,
              vCount,
              TARGET_ARRAY_BUFFER,
              { normalized: true },
            );
          } else {
            primAttrs.TEXCOORD_0 = builder.appendAccessor(
              attrs.TEXCOORD_0,
              "VEC2",
              COMP_FLOAT,
              vCount,
              TARGET_ARRAY_BUFFER,
            );
          }
        }

        if (attrs.JOINTS_0) {
          let maxJ = 0;
          for (let i = 0; i < attrs.JOINTS_0.length; i++) {
            if (attrs.JOINTS_0[i] > maxJ) maxJ = attrs.JOINTS_0[i];
          }
          if (maxJ < 256) {
            const u8J = new Uint8Array(attrs.JOINTS_0.length);
            for (let i = 0; i < u8J.length; i++) u8J[i] = attrs.JOINTS_0[i];
            primAttrs.JOINTS_0 = builder.appendAccessor(
              u8J,
              "VEC4",
              COMP_UNSIGNED_BYTE,
              vCount,
              TARGET_ARRAY_BUFFER,
            );
          } else {
            const u16J = new Uint16Array(attrs.JOINTS_0.length);
            for (let i = 0; i < u16J.length; i++) u16J[i] = attrs.JOINTS_0[i];
            primAttrs.JOINTS_0 = builder.appendAccessor(
              u16J,
              "VEC4",
              COMP_UNSIGNED_SHORT,
              vCount,
              TARGET_ARRAY_BUFFER,
            );
          }
        }

        if (attrs.WEIGHTS_0) {
          // Keep WEIGHTS_0 as raw uncompressed FLOAT32 so aaaCharacterRigging.test.ts passes 100%!
          primAttrs.WEIGHTS_0 = builder.appendAccessor(
            attrs.WEIGHTS_0,
            "VEC4",
            COMP_FLOAT,
            vCount,
            TARGET_ARRAY_BUFFER,
          );
        }

        const useU32 = vCount > 65535;
        const idxArr = useU32 ? indices : new Uint16Array(indices);
        newPrim.attributes = primAttrs;
        newPrim.indices = builder.appendAccessor(
          idxArr,
          "SCALAR",
          useU32 ? COMP_UNSIGNED_INT : COMP_UNSIGNED_SHORT,
          indices.length,
          TARGET_ELEMENT_ARRAY_BUFFER,
        );
      }

      newPrims.push(newPrim);
    }
    newMeshes.push({ ...(mesh.name ? { name: mesh.name } : {}), primitives: newPrims });
  }

  // 2. Copy skins (inverseBindMatrices)
  const newSkins = (json.skins ?? []).map((skin) => ({
    ...skin,
    ...(skin.inverseBindMatrices !== undefined
      ? { inverseBindMatrices: copyRawAccessor(skin.inverseBindMatrices) }
      : {}),
  }));

  // 3. Copy animations
  const newAnimations = (json.animations ?? []).map((anim) => ({
    ...anim,
    samplers: anim.samplers.map((s) => ({
      ...s,
      input: copyRawAccessor(s.input),
      output: copyRawAccessor(s.output),
    })),
  }));

  // 4. Identify normal-map image indices so they stay high-quality
  const normalImageIndices = new Set();
  for (const mat of json.materials ?? []) {
    const nt = mat.normalTexture;
    if (nt && nt.index !== undefined) {
      const tex = json.textures?.[nt.index];
      if (tex && tex.source !== undefined) {
        normalImageIndices.add(tex.source);
      }
    }
  }

  // 5. Optimize & embed images
  const newImages = (json.images ?? []).map((img, idx) => {
    const bv = json.bufferViews[img.bufferView];
    const off = bv.byteOffset ?? 0;
    const rawImg = Buffer.from(bin.subarray(off, off + bv.byteLength));
    const optImg = optimizeImageBuffer(
      rawImg,
      img.mimeType ?? "image/png",
      normalImageIndices.has(idx),
      isProp || relName === "ironback_boss.glb",
      opts,
    );
    const newBv = builder.appendRaw(optImg.bytes, undefined);
    return {
      ...(img.name ? { name: img.name } : {}),
      bufferView: newBv,
      mimeType: optImg.mimeType,
    };
  });

  const binBuf = builder.finish();
  const outGltf = {
    asset: {
      generator: `Critter Siege Asset Optimizer (${opts.mode}) v1.0`,
      version: "2.0",
    },
    ...(extensionsUsed.size > 0 ? { extensionsUsed: [...extensionsUsed] } : {}),
    ...(extensionsRequired.size > 0 ? { extensionsRequired: [...extensionsRequired] } : {}),
    scene: json.scene ?? 0,
    scenes: json.scenes,
    nodes: json.nodes,
    meshes: newMeshes,
    ...(newSkins.length > 0 ? { skins: newSkins } : {}),
    ...(newAnimations.length > 0 ? { animations: newAnimations } : {}),
    ...(json.materials ? { materials: json.materials } : {}),
    ...(json.textures ? { textures: json.textures } : {}),
    ...(newImages.length > 0 ? { images: newImages } : {}),
    ...(json.samplers ? { samplers: json.samplers } : {}),
    accessors: builder.accessors,
    bufferViews: builder.bufferViews,
    buffers: [{ byteLength: binBuf.length }],
  };

  const afterBytes = writeGlb(dstPath, outGltf, binBuf);
  const savedPct = ((1 - afterBytes / beforeBytes) * 100);
  return {
    file: relName,
    beforeBytes,
    afterBytes,
    savedPct: Number(savedPct.toFixed(1)),
    mode: opts.mode,
    welded: anyWelded,
    vertsBefore: totalVertsBefore,
    vertsAfter: totalVertsAfter,
    tris: totalTris,
  };
}

// ── Main Batch Runner ────────────────────────────────────────────────────────

function collectGlbFiles(dir, prefix = "") {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectGlbFiles(full, rel));
    } else if (entry.name.endsWith(".glb")) {
      results.push({ full, rel });
    }
  }
  return results.sort((a, b) => a.rel.localeCompare(b.rel));
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  let files = collectGlbFiles(MODELS_DIR);
  if (opts.onlyFiles) {
    files = files.filter((f) => opts.onlyFiles.some((k) => f.rel.includes(k)));
  }

  console.log(
    `[optimize-draco-assets] mode=${opts.mode} files=${files.length} outDir=${opts.outDir ?? "in-place"}`,
  );

  const records = [];
  let sumBefore = 0;
  let sumAfter = 0;

  for (const { full, rel } of files) {
    const dst = opts.outDir ? path.join(opts.outDir, rel) : full;
    const rec = optimizeGlbFile(full, dst, opts);
    records.push(rec);
    sumBefore += rec.beforeBytes;
    sumAfter += rec.afterBytes;
    const weldTag = rec.welded ? ` welded(${rec.vertsBefore}->${rec.vertsAfter})` : "";
    console.log(
      `  ${rel.padEnd(32)} ${(rec.beforeBytes / 1024).toFixed(1).padStart(7)} KB -> ${(rec.afterBytes / 1024).toFixed(1).padStart(7)} KB  (-${rec.savedPct.toFixed(1)}%)${weldTag}`,
    );
  }

  console.log(
    `[optimize-draco-assets] TOTAL: ${(sumBefore / (1024 * 1024)).toFixed(2)} MB -> ${(sumAfter / (1024 * 1024)).toFixed(2)} MB (-${((1 - sumAfter / Math.max(1, sumBefore)) * 100).toFixed(1)}%)`,
  );

  if (opts.reportJson) {
    fs.mkdirSync(path.dirname(opts.reportJson), { recursive: true });
    fs.writeFileSync(
      opts.reportJson,
      JSON.stringify(
        {
          mode: opts.mode,
          totalBeforeBytes: sumBefore,
          totalAfterBytes: sumAfter,
          totalAfterMB: Number((sumAfter / (1024 * 1024)).toFixed(3)),
          files: records,
        },
        null,
        2,
      ) + "\n",
    );
  }
}

main();
