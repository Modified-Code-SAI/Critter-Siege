import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SdfWorld,
  type CritterState,
  type MatchState,
  type ShotSimulationResult,
  type SpeciesId,
  type Vec3,
} from "@critter/shared";
import {
  SPECIES_VOICE_PROFILES,
  SpeciesVoiceBank,
  VOICE_BARK_GLOBAL_COOLDOWN_MS,
  VOICE_BARK_KIND_COOLDOWN_MS,
  type VoiceBarkKind,
} from "../src/audio/voiceBarks.js";
import { SynthAudio } from "../src/audio/synthAudio.js";
import {
  ShotPlaybackController,
  type ShotPlaybackServices,
} from "../src/game/shotPlaybackController.js";
import { CritterAnimator } from "../src/scene/critterAnimator.js";
import { CritterRig } from "../src/scene/critterMesh.js";
import {
  clearModelCache,
  cloneSpeciesTemplate,
  getSpeciesAnimations,
  normalizeGlbModel,
} from "../src/scene/modelLoader.js";

const MODELS_DIR = resolve(process.cwd(), "client", "public", "models");

const ALL_SPECIES: readonly SpeciesId[] = [
  "mole",
  "norway_rat",
  "badger",
  "glider_squirrel",
  "hedgehog",
  "armadillo",
];

const ALL_PROPS = [
  "watchtower",
  "ruin_arch",
  "gnarled_pine",
  "fortress_watchtower",
  "rope_bridge_post",
] as const;

const REQUIRED_ANTIMESHY_CLIPS = ["Idle", "Walk", "Run", "PoseStress"] as const;

const ALL_BARK_KINDS: readonly VoiceBarkKind[] = [
  "jump",
  "fire",
  "hit",
  "ko",
  "victory",
  "emote",
];

interface ParsedGlbChunks {
  json: {
    asset?: { version?: string };
    extensionsUsed?: string[];
    extensionsRequired?: string[];
    nodes?: Array<{ name?: string; children?: number[]; mesh?: number; skin?: number }>;
    meshes?: Array<{
      name?: string;
      primitives: Array<{ attributes: Record<string, number>; indices?: number }>;
    }>;
    skins?: Array<{ joints: number[]; inverseBindMatrices?: number; skeleton?: number }>;
    animations?: Array<{ name?: string; channels: unknown[]; samplers: unknown[] }>;
    textures?: unknown[];
    images?: Array<{ bufferView?: number; mimeType?: string }>;
    accessors?: Array<{
      bufferView?: number;
      byteOffset?: number;
      componentType: number;
      count: number;
      type: string;
    }>;
    bufferViews?: Array<{ byteOffset?: number; byteLength: number }>;
  };
  bin: Buffer;
}

function readGlbBinary(filePath: string): ParsedGlbChunks {
  const buf = readFileSync(filePath);
  expect(buf.readUInt32LE(0)).toBe(0x46546c67); // "glTF"
  expect(buf.readUInt32LE(4)).toBe(2);
  expect(buf.readUInt32LE(8)).toBe(buf.length);

  const jsonLen = buf.readUInt32LE(12);
  const jsonType = buf.readUInt32LE(16);
  expect(jsonType).toBe(0x4e4f534a); // "JSON"
  expect(jsonLen % 4).toBe(0);

  const jsonStr = buf.subarray(20, 20 + jsonLen).toString("utf8").trim();
  const binHeaderOffset = 20 + jsonLen;
  const binLen = buf.readUInt32LE(binHeaderOffset);
  const binType = buf.readUInt32LE(binHeaderOffset + 4);
  expect(binType).toBe(0x004e4942); // "BIN\0"
  expect(binLen % 4).toBe(0);

  const bin = buf.subarray(binHeaderOffset + 8, binHeaderOffset + 8 + binLen);
  return {
    json: JSON.parse(jsonStr) as ParsedGlbChunks["json"],
    bin,
  };
}

async function parseRealGlbWithThree(filePath: string): Promise<GLTF> {
  const g = globalThis as unknown as {
    self?: unknown;
    createImageBitmap?: (blob: Blob) => Promise<{ width: number; height: number; close: () => void }>;
  };
  const prevSelf = g.self;
  const prevCreateImageBitmap = g.createImageBitmap;
  g.self = globalThis;
  g.createImageBitmap = async (blob: Blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const isPng =
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    const isWebp =
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50;
    if (!isPng && !isWebp) {
      throw new Error(`Invalid embedded texture image signature in ${filePath}`);
    }
    return { width: 256, height: 256, close: () => undefined };
  };

  try {
    await MeshoptDecoder.ready;
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const raw = readFileSync(filePath);
    const arrayBuffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    return await new Promise<GLTF>((resolveGltf, rejectGltf) => {
      loader.parse(arrayBuffer, "", resolveGltf, rejectGltf);
    });
  } finally {
    if (prevSelf === undefined) {
      delete g.self;
    } else {
      g.self = prevSelf;
    }
    if (prevCreateImageBitmap === undefined) {
      delete g.createImageBitmap;
    } else {
      g.createImageBitmap = prevCreateImageBitmap;
    }
  }
}

// ── Minimal Mock WebAudio Context for Species Voice Bark Tests ───────────────

interface VoiceMockParam {
  value: number;
  setValueAtTime: ReturnType<typeof vi.fn>;
  linearRampToValueAtTime: ReturnType<typeof vi.fn>;
  exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
  setTargetAtTime: ReturnType<typeof vi.fn>;
}

interface VoiceMockHarness {
  ctx: AudioContext;
  oscillators: Array<{ type: OscillatorType; startFreq: number }>;
  filters: Array<{ type: BiquadFilterType; freq: number }>;
  bufferSources: number;
  panners: number;
}

function makeVoiceParam(initial = 1): VoiceMockParam {
  const p: VoiceMockParam = {
    value: initial,
    setValueAtTime: vi.fn((v: number) => {
      p.value = v;
    }),
    linearRampToValueAtTime: vi.fn((v: number) => {
      p.value = v;
    }),
    exponentialRampToValueAtTime: vi.fn((v: number) => {
      p.value = v;
    }),
    setTargetAtTime: vi.fn((v: number) => {
      p.value = v;
    }),
  };
  return p;
}

function createVoiceAudioHarness(): VoiceMockHarness {
  const harness: VoiceMockHarness = {
    ctx: null as unknown as AudioContext,
    oscillators: [],
    filters: [],
    bufferSources: 0,
    panners: 0,
  };

  const ctxObj: Record<string, unknown> = {
    currentTime: 0.5,
    sampleRate: 44100,
    state: "running",
    destination: { connect: vi.fn(), disconnect: vi.fn() },
    resume: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    createGain: vi.fn(() => ({
      gain: makeVoiceParam(1),
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createDynamicsCompressor: vi.fn(() => ({
      threshold: makeVoiceParam(-6),
      knee: makeVoiceParam(12),
      ratio: makeVoiceParam(8),
      attack: makeVoiceParam(0.003),
      release: makeVoiceParam(0.15),
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createBiquadFilter: vi.fn(() => {
      const freqParam = makeVoiceParam(1000);
      const record = { type: "lowpass" as BiquadFilterType, freq: 1000 };
      harness.filters.push(record);
      const filterObj = {
        get type(): BiquadFilterType {
          return record.type;
        },
        set type(v: BiquadFilterType) {
          record.type = v;
        },
        frequency: {
          ...freqParam,
          setValueAtTime: vi.fn((val: number) => {
            record.freq = val;
            freqParam.value = val;
          }),
        },
        Q: makeVoiceParam(1),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      return filterObj;
    }),
    createOscillator: vi.fn(() => {
      const record = { type: "sine" as OscillatorType, startFreq: 440 };
      harness.oscillators.push(record);
      const freqParam = makeVoiceParam(440);
      return {
        get type(): OscillatorType {
          return record.type;
        },
        set type(v: OscillatorType) {
          record.type = v;
        },
        frequency: {
          ...freqParam,
          setValueAtTime: vi.fn((val: number) => {
            record.startFreq = val;
            freqParam.value = val;
          }),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null as (() => void) | null,
      };
    }),
    createBuffer: vi.fn((channels: number, length: number, sampleRate: number) => {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        getChannelData: (idx: number) => data[idx] ?? new Float32Array(length),
      };
    }),
    createBufferSource: vi.fn(() => {
      harness.bufferSources += 1;
      return {
        buffer: null,
        loop: false,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null as (() => void) | null,
      };
    }),
    createPanner: vi.fn(() => {
      harness.panners += 1;
      return {
        panningModel: "HRTF",
        distanceModel: "inverse",
        refDistance: 14,
        maxDistance: 190,
        rolloffFactor: 0.85,
        positionX: makeVoiceParam(0),
        positionY: makeVoiceParam(0),
        positionZ: makeVoiceParam(0),
        setPosition: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
    }),
  };

  harness.ctx = ctxObj as unknown as AudioContext;
  return harness;
}

describe("Milestone 4: Rigged 6-Species GLB Pipeline, Skeletal Animator & Voice Barks", () => {
  afterEach(() => {
    clearModelCache();
    vi.restoreAllMocks();
  });

  it("audits all 12 Profile A GLBs (6 species + boss + 5 props) on disk for Meshopt, lossless WebP normals/ORM, zero JPEG, and valid rigging", () => {
    const verifyProfileAGlb = (filePath: string, expectRig: boolean): ParsedGlbChunks["json"] => {
      const { json, bin } = readGlbBinary(filePath);
      expect(json.asset?.version).toBe("2.0");
      expect(json.extensionsUsed ?? []).toContain("EXT_meshopt_compression");
      expect(json.extensionsRequired ?? []).toContain("EXT_meshopt_compression");
      expect(json.extensionsUsed ?? []).toContain("EXT_texture_webp");
      expect(json.textures?.length ?? 0).toBeGreaterThanOrEqual(3);
      expect(json.images?.length ?? 0).toBeGreaterThanOrEqual(3);

      const images = json.images ?? [];
      for (const img of images) {
        expect(img.mimeType).toBe("image/webp");
        expect(img.mimeType).not.toBe("image/jpeg");
      }

      // Verify normal and orm images are lossless VP8L WebP
      for (const mapName of ["normal", "orm"]) {
        const img = images.find((i) => (i as { name?: string }).name === mapName);
        expect(img).toBeDefined();
        if (img?.bufferView !== undefined) {
          const bv = json.bufferViews?.[img.bufferView];
          expect(bv).toBeDefined();
          if (bv) {
            const start = bv.byteOffset ?? 0;
            const header = bin.subarray(start + 12, start + 16).toString("ascii");
            expect(header).toBe("VP8L");
          }
        }
      }

      const prim = json.meshes?.[0]?.primitives[0];
      expect(prim).toBeDefined();
      expect(prim?.attributes.POSITION).toBeDefined();
      expect(prim?.attributes.NORMAL).toBeDefined();
      expect(prim?.attributes.TEXCOORD_0).toBeDefined();

      if (expectRig) {
        expect(json.skins?.length ?? 0).toBeGreaterThanOrEqual(1);
        const skin = json.skins?.[0];
        expect(skin?.joints.length ?? 0).toBeGreaterThanOrEqual(10);
        expect(skin?.inverseBindMatrices).toBeDefined();
        expect(prim?.attributes.JOINTS_0).toBeDefined();
        expect(prim?.attributes.WEIGHTS_0).toBeDefined();

        const animNames = (json.animations ?? []).map((a) => a.name);
        for (const reqClip of REQUIRED_ANTIMESHY_CLIPS) {
          expect(animNames).toContain(reqClip);
        }
      }
      return json;
    };

    for (const species of ALL_SPECIES) {
      const json = verifyProfileAGlb(resolve(MODELS_DIR, `${species}.glb`), true);
      const skin = json.skins?.[0];
      const jointNames = (skin?.joints ?? []).map((idx) => json.nodes?.[idx]?.name ?? "");
      expect(jointNames).toContain("Hips");
      expect(jointNames).toContain("Spine");
      expect(jointNames).toContain("Head");
    }

    verifyProfileAGlb(resolve(MODELS_DIR, "ironback_boss.glb"), true);

    for (const prop of ALL_PROPS) {
      verifyProfileAGlb(resolve(MODELS_DIR, "props", `${prop}.glb`), false);
    }
  });

  it("parses all 12 Profile A GLBs through real Three.js GLTFLoader + MeshoptDecoder with normalized skin weights and baked PBR maps", async () => {
    for (const species of ALL_SPECIES) {
      const gltf = await parseRealGlbWithThree(resolve(MODELS_DIR, `${species}.glb`));
      let skinnedCount = 0;
      let boneCount = 0;
      let pbrMatCount = 0;
      gltf.scene.traverse((obj) => {
        if (obj instanceof THREE.SkinnedMesh) {
          skinnedCount += 1;
          expect(obj.skeleton.bones.length).toBeGreaterThanOrEqual(10);

          const weightsAttr = obj.geometry.getAttribute("skinWeight") as THREE.BufferAttribute | undefined;
          expect(weightsAttr).toBeDefined();
          if (weightsAttr) {
            const stride = Math.max(1, Math.floor(weightsAttr.count / 120));
            for (let i = 0; i < weightsAttr.count; i += stride) {
              const sum =
                weightsAttr.getX(i) +
                weightsAttr.getY(i) +
                weightsAttr.getZ(i) +
                weightsAttr.getW(i);
              expect(Math.abs(sum - 1.0)).toBeLessThan(1e-3);
            }
          }

          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            if (mat instanceof THREE.MeshStandardMaterial && mat.map && mat.normalMap && mat.roughnessMap) {
              pbrMatCount += 1;
            }
          }
        }
        if (obj instanceof THREE.Bone) {
          boneCount += 1;
        }
      });

      expect(skinnedCount).toBeGreaterThanOrEqual(1);
      expect(boneCount).toBeGreaterThanOrEqual(10);
      expect(pbrMatCount).toBeGreaterThanOrEqual(1);
      const animNames = gltf.animations.map((c) => c.name);
      for (const reqClip of REQUIRED_ANTIMESHY_CLIPS) {
        expect(animNames).toContain(reqClip);
      }

      gltf.scene.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(gltf.scene);
      expect(Math.abs(box.min.y)).toBeLessThan(0.05);
      expect(box.max.y).toBeGreaterThan(1.0);
    }

    for (const prop of ALL_PROPS) {
      const propGltf = await parseRealGlbWithThree(
        resolve(MODELS_DIR, "props", `${prop}.glb`),
      );
      let propPbrMeshes = 0;
      propGltf.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            if (mat instanceof THREE.MeshStandardMaterial && mat.map && mat.normalMap) {
              propPbrMeshes += 1;
            }
          }
        }
      });
      expect(propPbrMeshes).toBeGreaterThanOrEqual(1);
    }
  });

  it("isolates cloned skeletons via SkeletonUtils.clone across two same-species CritterRigs and parents anchors onto skeletal bones", async () => {
    const gltf = await parseRealGlbWithThree(resolve(MODELS_DIR, "hedgehog.glb"));
    const template = normalizeGlbModel(gltf.scene, "hedgehog", gltf.animations);
    expect(getSpeciesAnimations(template).length).toBeGreaterThanOrEqual(4);

    const cloneA = cloneSpeciesTemplate(template);
    const cloneB = cloneSpeciesTemplate(template);

    const rigA = new CritterRig("hedgehog", "#f97316", "SpikyA", false);
    const rigB = new CritterRig("hedgehog", "#38bdf8", "SpikyB", false);
    rigA.attachCustomModel(cloneA);
    rigB.attachCustomModel(cloneB);

    const animA = rigA.getAnimator();
    const animB = rigB.getAnimator();
    expect(animA).not.toBeNull();
    expect(animB).not.toBeNull();
    expect(animA).not.toBe(animB);

    const headA = animA?.getHeadBone();
    const headB = animB?.getHeadBone();
    expect(headA).not.toBeNull();
    expect(headB).not.toBeNull();
    expect(headA).not.toBe(headB);

    // Hardpoints & weapon anchors parent directly onto resolved skeletal bones
    expect(rigA.anchors.crest.parent).toBe(headA);
    expect(rigA.anchors.back.parent).toBe(animA?.getRigBones().spine);

    let meshA: THREE.SkinnedMesh | null = null;
    let meshB: THREE.SkinnedMesh | null = null;
    cloneA.traverse((obj) => {
      if (obj instanceof THREE.SkinnedMesh) meshA = obj;
    });
    cloneB.traverse((obj) => {
      if (obj instanceof THREE.SkinnedMesh) meshB = obj;
    });
    expect(meshA).not.toBeNull();
    expect(meshB).not.toBeNull();
    const skinnedA = meshA as unknown as THREE.SkinnedMesh;
    const skinnedB = meshB as unknown as THREE.SkinnedMesh;
    const skelA = skinnedA.skeleton;
    const skelB = skinnedB.skeleton;
    expect(skelA).not.toBeNull();
    expect(skelB).not.toBeNull();
    expect(skelA).not.toBe(skelB);

    // Calibrated hedgehog crest anchor world Y should sit properly above head on the 1.35m GLB
    rigA.root.updateMatrixWorld(true);
    const crestWorldPos = new THREE.Vector3();
    rigA.anchors.crest.getWorldPosition(crestWorldPos);
    expect(crestWorldPos.y).toBeGreaterThan(0.9);

    // Mutating rigA via fire_recoil + aim pitch must leave rigB's skeleton untouched
    const initialHeadBQuat = headB?.quaternion.clone();
    rigA.triggerFireRecoil(1.2);
    rigA.updateAnimation(0.06, false, 0, true, 0.5);
    expect(animA?.getState()).toBe("fire_recoil");
    expect(animB?.getState()).toBe("idle");
    if (headB && initialHeadBQuat) {
      expect(headB.quaternion.angleTo(initialHeadBQuat)).toBeLessThan(1e-5);
    }

    // Disposing rigA must dispose skelA's GPU boneTexture while leaving sibling rigB's
    // skeleton and shared template geometry/material intact.
    const skelADisposeSpy = vi.spyOn(skelA, "dispose");
    const skelBDisposeSpy = vi.spyOn(skelB, "dispose");
    const sharedGeoDisposeSpy = vi.spyOn(skinnedA.geometry, "dispose");
    const sharedMat = Array.isArray(skinnedA.material)
      ? skinnedA.material[0]
      : skinnedA.material;
    const sharedMatDisposeSpy = sharedMat ? vi.spyOn(sharedMat, "dispose") : null;

    rigA.dispose();
    expect(skelADisposeSpy).toHaveBeenCalledTimes(1);
    expect(skelBDisposeSpy).not.toHaveBeenCalled();
    expect(sharedGeoDisposeSpy).not.toHaveBeenCalled();
    if (sharedMatDisposeSpy) {
      expect(sharedMatDisposeSpy).not.toHaveBeenCalled();
    }

    // Replacing rigB's custom model disposes skelB, and attaching onto an already-disposed rig disposes immediately
    const cloneC = cloneSpeciesTemplate(template);
    let skelC: THREE.Skeleton | null = null;
    cloneC.traverse((obj) => {
      if (obj instanceof THREE.SkinnedMesh) skelC = obj.skeleton;
    });
    const skelCDisposeSpy = skelC ? vi.spyOn(skelC as THREE.Skeleton, "dispose") : null;
    rigB.attachCustomModel(cloneC);
    expect(skelBDisposeSpy).toHaveBeenCalledTimes(1);
    expect(skelCDisposeSpy).not.toHaveBeenCalled();

    rigB.dispose();
    expect(skelCDisposeSpy).toHaveBeenCalledTimes(1);

    const lateClone = cloneSpeciesTemplate(template);
    let lateSkel: THREE.Skeleton | null = null;
    lateClone.traverse((obj) => {
      if (obj instanceof THREE.SkinnedMesh) lateSkel = obj.skeleton;
    });
    const lateSkelSpy = lateSkel ? vi.spyOn(lateSkel as THREE.Skeleton, "dispose") : null;
    rigB.attachCustomModel(lateClone);
    expect(lateSkelSpy).toHaveBeenCalledTimes(1);
    expect(sharedGeoDisposeSpy).not.toHaveBeenCalled();
  });

  it("drives CritterAnimator states with SkinTokens/LBS4 clips + cubic procedural overlays, additive head aim-pitch tracking, and clean dispose", async () => {
    const gltf = await parseRealGlbWithThree(resolve(MODELS_DIR, "armadillo.glb"));
    const template = normalizeGlbModel(gltf.scene, "armadillo", gltf.animations);
    const clone = cloneSpeciesTemplate(template);
    const animator = new CritterAnimator(clone, getSpeciesAnimations(clone));

    expect(animator.hasClip("idle")).toBe(true);
    expect(animator.hasClip("walk")).toBe(true);
    expect(animator.hasClip("hit_react")).toBe(true); // Mapped from PoseStress
    expect(animator.getState()).toBe("idle");

    // idle -> walk
    animator.update(0.05, {
      moving: true,
      airborne: false,
      isActive: true,
      alive: true,
      aimPitch: 0,
    });
    expect(animator.getState()).toBe("walk");

    // walk -> jump
    animator.triggerJump();
    animator.update(0.05, {
      moving: false,
      airborne: true,
      isActive: true,
      alive: true,
      aimPitch: 0,
    });
    expect(animator.getState()).toBe("jump");

    // Capture neutral head orientation at aimPitch=0, then apply upward aimPitch -> head bone rotates relative to neutral
    for (let i = 0; i < 6; i++) {
      animator.update(0.08, {
        moving: false,
        airborne: false,
        isActive: true,
        alive: true,
        aimPitch: 0,
      });
    }
    const headBone = animator.getHeadBone();
    expect(headBone).not.toBeNull();
    const neutralHeadQuat = headBone ? headBone.quaternion.clone() : new THREE.Quaternion();

    for (let i = 0; i < 10; i++) {
      animator.update(0.08, {
        moving: false,
        airborne: false,
        isActive: true,
        alive: true,
        aimPitch: 0.55,
      });
    }
    expect(animator.getState()).toBe("aim");
    expect(headBone ? headBone.quaternion.angleTo(neutralHeadQuat) : 0).toBeGreaterThan(0.15);

    // fire_recoil one-shot plays and recovers back to aim
    animator.triggerFireRecoil();
    expect(animator.getState()).toBe("fire_recoil");
    for (let i = 0; i < 6; i++) {
      animator.update(0.08, {
        moving: false,
        airborne: false,
        isActive: true,
        alive: true,
        aimPitch: 0.2,
      });
    }
    expect(animator.getState()).toBe("aim");

    // hit_react one-shot plays and recovers back to idle when inactive
    animator.triggerHitReact();
    expect(animator.getState()).toBe("hit_react");
    for (let i = 0; i < 7; i++) {
      animator.update(0.08, {
        moving: false,
        airborne: false,
        isActive: false,
        alive: true,
        aimPitch: 0,
      });
    }
    expect(animator.getState()).toBe("idle");

    // KO locks into ko_tumble until respawn
    animator.triggerKo();
    expect(animator.getState()).toBe("ko_tumble");
    animator.update(0.08, {
      moving: true,
      airborne: false,
      isActive: true,
      alive: false,
      aimPitch: 0,
    });
    expect(animator.getState()).toBe("ko_tumble");

    animator.resetAlive();
    expect(animator.getState()).toBe("idle");

    animator.dispose();
    // Calling update after dispose is a safe no-op
    expect(() =>
      animator.update(0.05, {
        moving: true,
        airborne: false,
        isActive: true,
        alive: true,
        aimPitch: 0.3,
      }),
    ).not.toThrow();
  });

  it("synthesizes distinct voice barks for all 6 species x 6 bark kinds, enforces cooldown throttling, and respects spatial/mute controls", () => {
    // 1. All 6 species have distinct fundamental pitch and formant signatures
    const baseFreqs = new Set(ALL_SPECIES.map((s) => SPECIES_VOICE_PROFILES[s].baseHz));
    const formants = new Set(
      ALL_SPECIES.map(
        (s) => `${SPECIES_VOICE_PROFILES[s].formant1Hz}:${SPECIES_VOICE_PROFILES[s].formant2Hz}`,
      ),
    );
    expect(baseFreqs.size).toBe(6);
    expect(formants.size).toBe(6);

    // 2. SpeciesVoiceBank synthesizes all 36 combinations cleanly and enforces cooldowns
    let fakeClockMs = 1000;
    const bank = new SpeciesVoiceBank({ nowMs: () => fakeClockMs });
    const harness = createVoiceAudioHarness();
    const dest = harness.ctx.createGain();
    const noiseBuf = harness.ctx.createBuffer(1, 44100, 44100);

    for (const species of ALL_SPECIES) {
      for (const kind of ALL_BARK_KINDS) {
        fakeClockMs += 600;
        const beforeOsc = harness.oscillators.length;
        const played = bank.playBark(harness.ctx, dest, noiseBuf, species, kind);
        expect(played).toBe(true);
        expect(harness.oscillators.length).toBeGreaterThan(beforeOsc);
      }
    }

    // Global cooldown (260ms) blocks immediate AoE spam even across different kinds
    bank.resetCooldowns();
    fakeClockMs = 5000;
    expect(bank.playBark(harness.ctx, dest, noiseBuf, "badger", "hit")).toBe(true);
    fakeClockMs += VOICE_BARK_GLOBAL_COOLDOWN_MS - 40;
    expect(bank.playBark(harness.ctx, dest, noiseBuf, "mole", "ko")).toBe(false);

    // After global cooldown passes, a different kind is allowed while same kind waits for 450ms
    fakeClockMs += 60;
    expect(bank.playBark(harness.ctx, dest, noiseBuf, "mole", "hit")).toBe(false);
    expect(bank.playBark(harness.ctx, dest, noiseBuf, "mole", "ko")).toBe(true);

    fakeClockMs += VOICE_BARK_KIND_COOLDOWN_MS;
    expect(bank.playBark(harness.ctx, dest, noiseBuf, "mole", "hit")).toBe(true);

    // 3. SynthAudio.playSpeciesBark integrates with AudioContext, 3D PannerNode, mute & headless
    const audioHeadless = new SynthAudio();
    expect(() =>
      audioHeadless.playSpeciesBark("armadillo", "victory", { x: 10, y: 5, z: 12 }),
    ).not.toThrow();
    audioHeadless.dispose();

    const g = globalThis as unknown as { AudioContext?: unknown };
    const prevAudioCtx = g.AudioContext;
    const synthHarness = createVoiceAudioHarness();
    g.AudioContext = vi.fn(function MockAudioContext() {
      return synthHarness.ctx;
    });
    try {
      const audio = new SynthAudio();
      // Muted -> no-ops without spawning oscillators/panners
      audio.setMuted(true);
      audio.playSpeciesBark("glider_squirrel", "emote", { x: 12, y: 8, z: 14 });
      expect(synthHarness.oscillators.length).toBe(0);
      expect(synthHarness.panners).toBe(0);

      // Unmuted + spatial enabled -> routes through 3D PannerNode
      audio.setMuted(false);
      audio.setSpatialAudioEnabled(true);
      audio.playSpeciesBark("glider_squirrel", "emote", { x: 12, y: 8, z: 14 });
      expect(synthHarness.panners).toBe(1);
      expect(synthHarness.oscillators.length).toBeGreaterThan(0);

      // Spatial disabled -> skips PannerNode creation
      const pannersBefore = synthHarness.panners;
      const nowSpy = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 2000);
      audio.setSpatialAudioEnabled(false);
      audio.playSpeciesBark("hedgehog", "victory", { x: 20, y: 8, z: 10 });
      expect(synthHarness.panners).toBe(pannersBefore);
      nowSpy.mockRestore();

      audio.dispose();
    } finally {
      if (prevAudioCtx === undefined) {
        delete g.AudioContext;
      } else {
        g.AudioContext = prevAudioCtx;
      }
    }
  });

  it("guards head-bone additive pitch on zero-clip rigs and prioritizes KO barks over earlier non-KO hits on multi-hit AoE blasts", () => {
    // 1. Zero-clip rig must never accumulate head-bone pitch rotations across frames
    const root = new THREE.Group();
    const head = new THREE.Bone();
    head.name = "head";
    root.add(head);
    const noClipAnimator = new CritterAnimator(root, []);
    const identityQuat = new THREE.Quaternion();
    for (let i = 0; i < 10; i++) {
      noClipAnimator.update(0.05, {
        moving: false,
        airborne: false,
        isActive: true,
        alive: true,
        aimPitch: 0.6,
      });
    }
    expect(head.quaternion.angleTo(identityQuat)).toBeLessThan(1e-6);
    noClipAnimator.dispose();

    // 2. Multi-hit AoE where target 0 takes non-lethal damage and target 1 is KO'd
    // must prioritize the KO species bark instead of letting target 0 consume the cooldown
    const world = new SdfWorld(77, "emerald_spire", "duel");
    const barkCalls: Array<{ species: SpeciesId; kind: VoiceBarkKind }> = [];
    const services: ShotPlaybackServices = {
      getWorld: () => world,
      getLocalPlayerId: () => "shooter",
      getAimPower: () => 0.7,
      getDronePing: () => null,
      getGadgetColor: () => 0xffa73b,
      vfx: {
        setProjectileVisual: vi.fn(),
        clearScatterBomblets: vi.fn(),
        spawnExplosion: vi.fn(),
        spawnSplash: vi.fn(),
      } as unknown as ShotPlaybackServices["vfx"],
      audio: {
        playLaunch: vi.fn(),
        playExplosion: vi.fn(),
        playSplash: vi.fn(),
        playStinger: vi.fn(),
        playAirhorn: vi.fn(),
        playHitConfirm: vi.fn(),
        playDirectHit: vi.fn(),
        playSpeciesBark: vi.fn((species: SpeciesId, kind: VoiceBarkKind) => {
          barkCalls.push({ species, kind });
        }),
      } as unknown as ShotPlaybackServices["audio"],
      announcer: {
        announce: vi.fn(),
      } as unknown as ShotPlaybackServices["announcer"],
      cameraRig: {
        setShotCamActive: vi.fn(),
        triggerShake: vi.fn(),
        triggerFovKick: vi.fn(),
      } as unknown as ShotPlaybackServices["cameraRig"],
      hud: {
        triggerHitmarker: vi.fn(),
        triggerDamageVignette: vi.fn(),
        pushCombatFeed: vi.fn(),
        showToast: vi.fn(),
        setChipcamActive: vi.fn(),
      } as unknown as ShotPlaybackServices["hud"],
      chipcam: {
        triggerSlowMo: vi.fn(),
        isActive: () => false,
        getTimeScale: () => 1,
      } as unknown as ShotPlaybackServices["chipcam"],
      rigSync: {
        get: () => undefined,
        getLivePosition: (c: CritterState) => c.position,
        collectLivePositions: () => new Map<string, Vec3>(),
      } as unknown as ShotPlaybackServices["rigSync"],
      spawnWorldPopup: vi.fn(),
      flushPendingCarves: vi.fn(),
      applyBoreSlices: vi.fn(),
      flushDirtyShoreline: vi.fn(),
      syncLocalPosAfterHit: vi.fn(),
      dispatchDeferredEvent: vi.fn(),
    };

    const makeCritter = (
      id: string,
      species: SpeciesId,
      hp: number,
      alive: boolean,
    ): CritterState =>
      ({
        id,
        name: id,
        species,
        team: "A",
        color: "#f97316",
        hp,
        maxHp: 100,
        alive,
        position: { x: 20, y: 10, z: 20 },
        velocity: { x: 0, y: 0, z: 0 },
        yaw: 0,
        pitch: 0,
        evoEnergy: 0,
        equipped: {},
        apex: null,
        moveStamina: 100,
        isBot: false,
      }) as unknown as CritterState;

    const matchState = {
      phase: "RETREAT",
      mode: "ffa",
      waterLevel: 1.8,
      critters: [
        makeCritter("shooter", "mole", 100, true),
        makeCritter("nonKoTarget", "norway_rat", 68, true),
        makeCritter("koTarget", "armadillo", 0, false),
      ],
    } as unknown as MatchState;

    const sim: ShotSimulationResult = {
      gadgetId: "gale_mortar",
      durationSec: 0.3,
      path: [
        { x: 15, y: 10, z: 15 },
        { x: 20, y: 10, z: 20 },
      ],
      impacts: [
        {
          position: { x: 20, y: 10, z: 20 },
          time: 0.3,
          damageRadius: 4.5,
          baseDamage: 65,
          carveOp: null,
        },
      ],
      carveOps: [],
      hits: [
        {
          critterId: "nonKoTarget",
          damage: 32,
          knockback: { x: 0, y: 2, z: 0 },
          newPosition: { x: 20, y: 10, z: 20 },
          shieldAbsorbed: false,
          drowned: false,
          knockedOut: false,
        },
        {
          critterId: "koTarget",
          damage: 65,
          knockback: { x: 0, y: 3, z: 0 },
          newPosition: { x: 21, y: 10, z: 20 },
          shieldAbsorbed: false,
          drowned: false,
          knockedOut: true,
        },
      ],
    };

    const ctrl = new ShotPlaybackController(services);
    ctrl.beginShot({
      shooterId: "shooter",
      gadgetId: "gale_mortar",
      simulation: sim,
      matchState,
      hasBatchRoundEnd: false,
    });
    // Fire bark fired on launch
    expect(barkCalls).toEqual([{ species: "mole", kind: "fire" }]);
    barkCalls.length = 0;

    // Advance to impact arrival
    ctrl.advance(0.35, 0.35, matchState);
    expect(barkCalls).toEqual([{ species: "armadillo", kind: "ko" }]);
  });
});
