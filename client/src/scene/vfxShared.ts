import * as THREE from "three";
import { clamp01, type Vec3 } from "@critter/shared";

const FORWARD_Z = new THREE.Vector3(0, 0, 1);
const UP_Y = new THREE.Vector3(0, 1, 0);

export type DynamicParticlePoolKind =
  | "shockwave"
  | "flashDome"
  | "energyBeam"
  | "grappleBeam";

export interface DynamicParticle {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  velocity: THREE.Vector3;
  spin: THREE.Vector3;
  gravity: number;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  baseScaleVec: THREE.Vector3;
  baseOpacity: number;
  kind: "shockwave" | "beam";
  easeOut: boolean;
  poolKind: DynamicParticlePoolKind;
}

export interface PooledInstanceSlot {
  active: boolean;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  rotation: THREE.Euler;
  spin: THREE.Vector3;
  gravity: number;
  drag: number;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  baseScaleVec: THREE.Vector3;
  alignToVelocity: boolean;
  easeOut: boolean;
  hasColorLerp: boolean;
  startColor: THREE.Color;
  endColor: THREE.Color;
}

export interface InstancedParticlePool {
  mesh: THREE.InstancedMesh;
  slots: PooledInstanceSlot[];
  cursor: number;
}

export interface PooledSpriteSlot {
  active: boolean;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  gravity: number;
  drag: number;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  scale: number;
  baseOpacity: number;
  opacity: number;
  rotation: number;
  rotationSpeed: number;
  easeOut: boolean;
  hasColorLerp: boolean;
  startColor: THREE.Color;
  endColor: THREE.Color;
  color: THREE.Color;
}

export interface SpriteParticlePool {
  mesh: THREE.InstancedMesh;
  posAttr: THREE.InstancedBufferAttribute;
  dataAttr: THREE.InstancedBufferAttribute;
  colorAttr: THREE.InstancedBufferAttribute;
  slots: PooledSpriteSlot[];
  cursor: number;
}

export function disposeMaterial(
  material: THREE.Material | THREE.Material[],
): void {
  if (Array.isArray(material)) {
    for (const item of material) {
      item.dispose();
    }
    return;
  }
  material.dispose();
}

/**
 * Dispose every unique {@link THREE.Skeleton} (`boneTexture` GPU DataTexture) owned by
 * {@link THREE.SkinnedMesh} instances inside `root` without touching shared geometry/materials.
 */
export function disposeSkeletons(root: THREE.Object3D): void {
  const skeletons = new Set<THREE.Skeleton>();
  root.traverse((obj) => {
    if (obj instanceof THREE.SkinnedMesh && obj.skeleton) {
      skeletons.add(obj.skeleton);
    }
  });
  for (const skeleton of skeletons) {
    skeleton.dispose();
  }
}

export function disposeObjectTree(root: THREE.Object3D): void {
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  const skeletons = new Set<THREE.Skeleton>();
  const addGeo = (geo: THREE.BufferGeometry): void => {
    if (geo.userData?.isSharedPropAsset !== true) {
      geos.add(geo);
    }
  };
  const addMat = (material: THREE.Material | THREE.Material[]): void => {
    if (Array.isArray(material)) {
      for (const item of material) {
        if (item.userData?.isSharedPropAsset !== true) {
          mats.add(item);
        }
      }
      return;
    }
    if (material.userData?.isSharedPropAsset !== true) {
      mats.add(material);
    }
  };

  const walk = (node: THREE.Object3D): void => {
    if (node.userData.isCachedGlbClone === true) {
      // Cached GLB templates own shared geometry/materials/textures, but SkeletonUtils.clone
      // allocates a per-instance Skeleton whose GPU boneTexture must still be disposed.
      disposeSkeletons(node);
      return;
    }
    if (node instanceof THREE.SkinnedMesh && node.skeleton) {
      skeletons.add(node.skeleton);
    }
    if (node instanceof THREE.InstancedMesh) {
      node.dispose();
      addGeo(node.geometry);
      addMat(node.material);
    } else if (
      node instanceof THREE.Mesh ||
      node instanceof THREE.Line ||
      node instanceof THREE.Points
    ) {
      addGeo(node.geometry);
      addMat(node.material);
    } else if (node instanceof THREE.Sprite) {
      // Never dispose Three.js's shared static THREE.Sprite._geometry
      addMat(node.material);
    }
    for (const child of node.children) {
      walk(child);
    }
  };
  walk(root);

  for (const skel of skeletons) {
    skel.dispose();
  }
  for (const g of geos) {
    g.dispose();
  }
  for (const m of mats) {
    m.dispose();
  }
}

/** Draw a 2D canvas shape with automatic 3x3 periodic wrapping so procedural tiles stay seamless. */
export function drawTiledCanvas(
  size: number,
  x: number,
  y: number,
  margin: number,
  drawFn: (dx: number, dy: number) => void,
): void {
  const oxList: number[] = [0];
  if (x < margin) {
    oxList.push(size);
  } else if (x > size - margin) {
    oxList.push(-size);
  }

  const oyList: number[] = [0];
  if (y < margin) {
    oyList.push(size);
  } else if (y > size - margin) {
    oyList.push(-size);
  }

  for (const ox of oxList) {
    for (const oy of oyList) {
      drawFn(x + ox, y + oy);
    }
  }
}

export function disposeObjectMaterialsOnly(root: THREE.Object3D): void {
  const mats = new Set<THREE.Material>();
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
      if (Array.isArray(obj.material)) {
        for (const item of obj.material) {
          mats.add(item);
        }
      } else {
        mats.add(obj.material);
      }
    } else if (obj instanceof THREE.Sprite) {
      mats.add(obj.material);
    }
  });
  for (const m of mats) {
    m.dispose();
  }
}

export function buildOrthonormalBasis(
  dir: THREE.Vector3,
  outRight: THREE.Vector3,
  outUp: THREE.Vector3,
): void {
  const ref = Math.abs(dir.y) > 0.92 ? FORWARD_Z : UP_Y;
  outRight.crossVectors(dir, ref).normalize();
  outUp.crossVectors(outRight, dir).normalize();
}

export function isFiniteVec3(v: Vec3 | null | undefined): v is Vec3 {
  return (
    v !== null &&
    v !== undefined &&
    Number.isFinite(v.x) &&
    Number.isFinite(v.y) &&
    Number.isFinite(v.z)
  );
}

export function wrapCoord(v: number, min: number, max: number): number {
  const safeMin = Number.isFinite(min) ? min : 0;
  const span = max - safeMin;
  if (!Number.isFinite(span) || span <= 0 || !Number.isFinite(v)) {
    return safeMin;
  }
  if (v < safeMin) {
    return max - ((safeMin - v) % span);
  }
  if (v > max) {
    return safeMin + ((v - safeMin) % span);
  }
  return v;
}

/** Per-material dynamic Fresnel rim & silhouette hit-flash uniforms for critter meshes. */
export interface CritterRimUniforms {
  uRimColor: { value: THREE.Color };
  uRimStrength: { value: number };
  uRimPower: { value: number };
  uHitFlash: { value: number };
  uHitFlashColor: { value: THREE.Color };
}

/** Retrieve the dynamic rim/hit-flash uniform bundle attached by {@link applyCritterRimShader}. */
export function getCritterRimUniforms(
  mat: THREE.Material,
): CritterRimUniforms | null {
  const raw: unknown = mat.userData?.critterRimUniforms;
  if (raw && typeof raw === "object" && "uRimStrength" in raw) {
    return raw as CritterRimUniforms;
  }
  return null;
}

/** Shared warm sunlit rim-light & silhouette hit-flash shader hook unified across procedural & GLB critter materials. */
export function applyCritterRimShader(
  mat: THREE.MeshStandardMaterial,
  envMapIntensity = 1.0,
): CritterRimUniforms {
  const uniforms: CritterRimUniforms = {
    uRimColor: { value: new THREE.Color(1.0, 0.95, 0.84) },
    uRimStrength: { value: 0.24 },
    uRimPower: { value: 3.1 },
    uHitFlash: { value: 0.0 },
    uHitFlashColor: { value: new THREE.Color(1.0, 0.96, 0.84) },
  };
  mat.userData.critterRimUniforms = uniforms;
  mat.envMapIntensity = envMapIntensity;
  mat.customProgramCacheKey = (): string => "critter_rim_v1";
  mat.onBeforeCompile = (shader): void => {
    shader.uniforms.uRimColor = uniforms.uRimColor;
    shader.uniforms.uRimStrength = uniforms.uRimStrength;
    shader.uniforms.uRimPower = uniforms.uRimPower;
    shader.uniforms.uHitFlash = uniforms.uHitFlash;
    shader.uniforms.uHitFlashColor = uniforms.uHitFlashColor;
    shader.fragmentShader =
      `uniform vec3 uRimColor;\nuniform float uRimStrength;\nuniform float uRimPower;\nuniform float uHitFlash;\nuniform vec3 uHitFlashColor;\n` +
      shader.fragmentShader
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>\nroughnessFactor = max( roughnessFactor, 0.88 );`,
        )
        .replace(
          "#include <metalnessmap_fragment>",
          `#include <metalnessmap_fragment>\nmetalnessFactor = min( metalnessFactor, 0.04 );`,
        )
        .replace(
          "#include <opaque_fragment>",
          `float rimDot = clamp( 1.0 - max( dot( normalize( normal ), normalize( vViewPosition ) ), 0.0 ), 0.0, 1.0 );
float rim = pow( max( 1e-4, rimDot ), uRimPower ) * uRimStrength;
outgoingLight += uRimColor * rim;
outgoingLight = mix( outgoingLight, uHitFlashColor * 1.45, clamp( uHitFlash, 0.0, 0.88 ) );
#include <opaque_fragment>`,
        );
  };
  return uniforms;
}

/**
 * Shallow-clone a MeshStandardMaterial on a cached GLB critter instance so each critter
 * owns independent rim/hit-flash uniforms while still sharing all GPU textures & geometries.
 */
export function cloneCritterMaterialWithRim(
  mat: THREE.MeshStandardMaterial,
): { material: THREE.MeshStandardMaterial; uniforms: CritterRimUniforms } {
  const cloned = mat.clone();
  cloned.userData = { ...mat.userData, isPerInstanceCritterMat: true };
  const uniforms = applyCritterRimShader(
    cloned,
    Number.isFinite(mat.envMapIntensity) ? mat.envMapIntensity : 1.05,
  );
  return { material: cloned, uniforms };
}

/** Dispose only per-instance cloned critter materials without touching shared GLB textures or geometry. */
export function disposePerInstanceCritterMaterials(root: THREE.Object3D): void {
  const mats = new Set<THREE.Material>();
  const collect = (m: THREE.Material): void => {
    if (m.userData?.isPerInstanceCritterMat === true) {
      mats.add(m);
    }
  };
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      if (Array.isArray(obj.material)) {
        for (const item of obj.material) {
          collect(item);
        }
      } else {
        collect(obj.material);
      }
    }
  });
  for (const m of mats) {
    m.dispose();
  }
}

let sharedGlowTexture: THREE.Texture | null = null;

/** Return the shared singleton radial glow texture used across VFX & EnvironmentProps. */
export function getSharedGlowTexture(): THREE.Texture {
  if (!sharedGlowTexture) {
    sharedGlowTexture = createGlowTexture();
  }
  return sharedGlowTexture;
}

/** Dispose the shared singleton radial glow texture during app teardown. */
export function disposeSharedGlowTexture(): void {
  if (sharedGlowTexture) {
    sharedGlowTexture.dispose();
    sharedGlowTexture = null;
  }
}

/** Shared smooth radial glow texture for additive blast flashes, comet halos, and sparks. */
export function createGlowTexture(): THREE.Texture {
  if (typeof document !== "undefined") {
    const size = 64;
    const half = size * 0.5;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
      grad.addColorStop(0.0, "rgba(255, 255, 255, 1.0)");
      grad.addColorStop(0.24, "rgba(255, 255, 255, 0.78)");
      grad.addColorStop(0.54, "rgba(255, 255, 255, 0.24)");
      grad.addColorStop(0.84, "rgba(255, 255, 255, 0.04)");
      grad.addColorStop(1.0, "rgba(255, 255, 255, 0.0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
      const tex = new THREE.CanvasTexture(canvas);
      tex.needsUpdate = true;
      return tex;
    }
  }

  const size = 16;
  const data = new Uint8Array(size * size * 4);
  const center = (size - 1) * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot((x - center) / center, (y - center) / center);
      const alpha = Math.round(
        clamp01(Math.pow(Math.max(0, 1 - dist), 2.4)) * 255,
      );
      const idx = (y * size + x) * 4;
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = alpha;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** Shared multi-lobe billowing cloud puff radial texture for soft explosion smoke & geyser steam. */
export function createSmokeTexture(): THREE.Texture {
  if (typeof document !== "undefined") {
    const size = 96;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, size, size);
      const lobes: ReadonlyArray<readonly [number, number, number, number]> = [
        [0.5, 0.5, 0.42, 0.72],
        [0.37, 0.44, 0.28, 0.55],
        [0.64, 0.46, 0.27, 0.52],
        [0.48, 0.36, 0.26, 0.58],
        [0.54, 0.62, 0.28, 0.48],
      ];
      for (const [cx, cy, rad, peak] of lobes) {
        const px = cx * size;
        const py = cy * size;
        const pr = rad * size;
        const grad = ctx.createRadialGradient(px, py, pr * 0.08, px, py, pr);
        grad.addColorStop(0.0, `rgba(255, 255, 255, ${peak.toFixed(2)})`);
        grad.addColorStop(
          0.55,
          `rgba(242, 244, 248, ${(peak * 0.45).toFixed(2)})`,
        );
        grad.addColorStop(1.0, "rgba(230, 236, 242, 0.0)");
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, size, size);
      }
      const tex = new THREE.CanvasTexture(canvas);
      tex.needsUpdate = true;
      return tex;
    }
  }

  const size = 16;
  const data = new Uint8Array(size * size * 4);
  const center = (size - 1) * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot((x - center) / center, (y - center) / center);
      const puff = clamp01(1.0 - dist * dist);
      const idx = (y * size + x) * 4;
      data[idx] = 250;
      data[idx + 1] = 250;
      data[idx + 2] = 252;
      data[idx + 3] = Math.round(puff * 235);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** Shared crisp soft-edged round bokeh texture so ambient sunlit pollen motes never look square. */
export function createBokehTexture(): THREE.Texture {
  if (typeof document !== "undefined") {
    const size = 32;
    const half = size * 0.5;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
      grad.addColorStop(0.0, "rgba(255, 255, 255, 1.0)");
      grad.addColorStop(0.55, "rgba(255, 252, 235, 0.85)");
      grad.addColorStop(0.82, "rgba(255, 240, 190, 0.28)");
      grad.addColorStop(1.0, "rgba(255, 235, 180, 0.0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
      const tex = new THREE.CanvasTexture(canvas);
      tex.needsUpdate = true;
      return tex;
    }
  }

  const size = 16;
  const data = new Uint8Array(size * size * 4);
  const center = (size - 1) * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot((x - center) / center, (y - center) / center);
      const softCircle = clamp01((1.0 - dist) * 2.2);
      const idx = (y * size + x) * 4;
      data[idx] = 255;
      data[idx + 1] = 252;
      data[idx + 2] = 235;
      data[idx + 3] = Math.round(softCircle * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural radial charred crater scorch decal texture with irregular ash fringes
 * and subtle ember-warm inner rim, with headless Node DataTexture fallback.
 */
export function createScorchDecalTexture(): THREE.Texture {
  if (typeof document !== "undefined") {
    const size = 128;
    const half = size * 0.5;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, size, size);
      // Primary radial soot disc
      const grad = ctx.createRadialGradient(half, half, 2, half, half, half - 4);
      grad.addColorStop(0.0, "rgba(18, 12, 10, 0.84)");
      grad.addColorStop(0.32, "rgba(28, 19, 15, 0.72)");
      grad.addColorStop(0.58, "rgba(42, 30, 24, 0.44)");
      grad.addColorStop(0.8, "rgba(52, 38, 30, 0.16)");
      grad.addColorStop(1.0, "rgba(40, 30, 24, 0.0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);

      // Irregular blast rays & ash splatters for organic crater aftermath
      for (let i = 0; i < 16; i++) {
        const angle = (i / 16) * Math.PI * 2 + (i % 3) * 0.14;
        const dist = half * (0.36 + ((i * 37) % 10) * 0.032);
        const rx = half + Math.cos(angle) * dist;
        const ry = half + Math.sin(angle) * dist;
        const rad = 8 + ((i * 19) % 11);
        const lobe = ctx.createRadialGradient(rx, ry, 1, rx, ry, rad);
        lobe.addColorStop(0.0, "rgba(24, 16, 13, 0.36)");
        lobe.addColorStop(1.0, "rgba(24, 16, 13, 0.0)");
        ctx.fillStyle = lobe;
        ctx.fillRect(rx - rad, ry - rad, rad * 2, rad * 2);
      }

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
      return tex;
    }
  }

  const size = 16;
  const data = new Uint8Array(size * size * 4);
  const center = (size - 1) * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot((x - center) / center, (y - center) / center);
      const alpha = clamp01(Math.pow(Math.max(0, 1.0 - dist), 1.7)) * 0.82;
      const idx = (y * size + x) * 4;
      data[idx] = 24;
      data[idx + 1] = 17;
      data[idx + 2] = 14;
      data[idx + 3] = Math.round(alpha * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Smooth vertical alpha-fade texture for elevated drone/tabletop player beacons so
 * beacons glow softly near the critter and dissolve cleanly into transparency well
 * before the top of the screen (never reading as a harsh opaque laser pillar).
 */
export function createSoftBeamFadeTexture(): THREE.Texture {
  if (typeof document !== "undefined") {
    const width = 16;
    const height = 128;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      // Canvas y=height maps to cylinder bottom (v=0), y=0 maps to cylinder top (v=1)
      const grad = ctx.createLinearGradient(0, height, 0, 0);
      grad.addColorStop(0.0, "rgba(0, 0, 0, 1)");
      grad.addColorStop(0.05, "rgba(185, 185, 185, 1)");
      grad.addColorStop(0.14, "rgba(145, 145, 145, 1)");
      grad.addColorStop(0.28, "rgba(55, 55, 55, 1)");
      grad.addColorStop(0.44, "rgba(8, 8, 8, 1)");
      grad.addColorStop(0.56, "rgba(0, 0, 0, 1)");
      grad.addColorStop(1.0, "rgba(0, 0, 0, 1)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
      const tex = new THREE.CanvasTexture(canvas);
      tex.needsUpdate = true;
      return tex;
    }
  }

  const width = 4;
  const height = 32;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    // DataTexture flipY=false -> row y=0 is v=0 (bottom), y=height-1 is v=1 (top)
    const v = y / (height - 1);
    let intensity = 0;
    if (v < 0.05) {
      intensity = (v / 0.05) * 0.72;
    } else if (v < 0.5) {
      const t = (v - 0.05) / 0.45;
      intensity = 0.72 * Math.pow(1 - t, 2.4);
    }
    const byte = Math.round(clamp01(intensity) * 255);
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      data[idx] = byte;
      data[idx + 1] = byte;
      data[idx + 2] = byte;
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}
