import * as THREE from "three";
import { clamp01, type Vec3 } from "@critter/shared";

const FORWARD_Z = new THREE.Vector3(0, 0, 1);
const UP_Y = new THREE.Vector3(0, 1, 0);

export interface DynamicParticle {
  mesh: THREE.Mesh;
  material: THREE.Material;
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
}

export interface PooledInstanceSlot {
  active: boolean;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  rotation: THREE.Euler;
  spin: THREE.Vector3;
  gravity: number;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  baseScaleVec: THREE.Vector3;
}

export interface InstancedParticlePool {
  mesh: THREE.InstancedMesh;
  slots: PooledInstanceSlot[];
  cursor: number;
}

export interface PooledSpriteSlot {
  active: boolean;
  sprite: THREE.Sprite;
  velocity: THREE.Vector3;
  gravity: number;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  baseOpacity: number;
  rotationSpeed: number;
}

export interface SpriteParticlePool {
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
  const addMat = (material: THREE.Material | THREE.Material[]): void => {
    if (Array.isArray(material)) {
      for (const item of material) {
        mats.add(item);
      }
      return;
    }
    mats.add(material);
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
      geos.add(node.geometry);
      addMat(node.material);
    } else if (
      node instanceof THREE.Mesh ||
      node instanceof THREE.Line ||
      node instanceof THREE.Points
    ) {
      geos.add(node.geometry);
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

/** Shared warm sunlit rim-light shader hook unified across procedural & GLB critter materials. */
export function applyCritterRimShader(
  mat: THREE.MeshStandardMaterial,
  envMapIntensity = 1.0,
): void {
  mat.envMapIntensity = envMapIntensity;
  mat.customProgramCacheKey = (): string => "critter_rim_v1";
  mat.onBeforeCompile = (shader): void => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <opaque_fragment>",
      `float rimDot = clamp( 1.0 - max( dot( normalize( normal ), normalize( vViewPosition ) ), 0.0 ), 0.0, 1.0 );
float rim = pow( rimDot, 3.1 ) * 0.24;
outgoingLight += vec3( 1.0, 0.95, 0.84 ) * rim;
#include <opaque_fragment>`,
    );
  };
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
