import * as THREE from "three";
import type {
  DynamicParticle,
  DynamicParticlePoolKind,
  InstancedParticlePool,
  PooledInstanceSlot,
  PooledSpriteSlot,
  SpriteParticlePool,
} from "./vfxShared.js";

export const INSTANCE_POOL_CAPACITY_HW = 256;
export const INSTANCE_POOL_CAPACITY_SW = 128;
export const GLOW_SPRITE_POOL_CAPACITY_HW = 80;
export const GLOW_SPRITE_POOL_CAPACITY_SW = 40;
export const SMOKE_SPRITE_POOL_CAPACITY_HW = 96;
export const SMOKE_SPRITE_POOL_CAPACITY_SW = 48;

const ZERO_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);
const WHITE_COLOR = new THREE.Color(0xffffff);
const UP_Y = new THREE.Vector3(0, 1, 0);
const SCRATCH_VEL_DIR = new THREE.Vector3();
const SCRATCH_QUAT = new THREE.Quaternion();
const SCRATCH_LERP_COLOR = new THREE.Color();

export interface InstanceEmitConfig {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  spinX: number;
  spinY: number;
  spinZ: number;
  gravity: number;
  drag?: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  sx: number;
  sy: number;
  sz: number;
  colorHex: number;
  endColorHex?: number;
  alignToVelocity?: boolean;
  easeOut?: boolean;
}

export interface SpriteEmitConfig {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  drag?: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  colorHex: number;
  endColorHex?: number;
  baseOpacity: number;
  rotationSpeed: number;
  easeOut?: boolean;
}

export function createInstancedPool(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  capacity: number,
  name: string,
  castShadow: boolean,
): InstancedParticlePool {
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = name;
  mesh.castShadow = castShadow;
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;

  const slots: PooledInstanceSlot[] = [];
  for (let i = 0; i < capacity; i++) {
    mesh.setMatrixAt(i, ZERO_MATRIX);
    mesh.setColorAt(i, WHITE_COLOR);
    slots.push({
      active: false,
      position: new THREE.Vector3(),
      velocity: new THREE.Vector3(),
      rotation: new THREE.Euler(),
      spin: new THREE.Vector3(),
      gravity: 0,
      drag: 0,
      age: 0,
      maxAge: 1,
      startScale: 1,
      endScale: 0.1,
      baseScaleVec: new THREE.Vector3(1, 1, 1),
      alignToVelocity: false,
      easeOut: false,
      hasColorLerp: false,
      startColor: new THREE.Color(0xffffff),
      endColor: new THREE.Color(0xffffff),
    });
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) {
    mesh.instanceColor.needsUpdate = true;
  }

  return { mesh, slots, cursor: 0 };
}

export function emitInstanceFromPool(
  pool: InstancedParticlePool,
  cfg: InstanceEmitConfig,
  nextRand: () => number,
  dummyObj: THREE.Object3D,
  scratchColor: THREE.Color,
): void {
  const cap = pool.slots.length;
  if (cap === 0) return;

  let chosenIdx = -1;
  for (let step = 0; step < cap; step++) {
    const idx = (pool.cursor + step) % cap;
    const candidate = pool.slots[idx];
    if (candidate && !candidate.active) {
      chosenIdx = idx;
      break;
    }
  }
  if (chosenIdx < 0) {
    chosenIdx = pool.cursor % cap;
  }
  pool.cursor = (chosenIdx + 1) % cap;

  const slot = pool.slots[chosenIdx];
  if (!slot) return;

  slot.active = true;
  slot.position.set(cfg.x, cfg.y, cfg.z);
  slot.velocity.set(cfg.vx, cfg.vy, cfg.vz);
  slot.rotation.set(
    nextRand() * Math.PI,
    nextRand() * Math.PI,
    nextRand() * Math.PI,
  );
  slot.spin.set(cfg.spinX, cfg.spinY, cfg.spinZ);
  slot.gravity = cfg.gravity;
  slot.drag = cfg.drag ?? 0;
  slot.age = 0;
  slot.maxAge = Math.max(0.05, cfg.maxAge);
  slot.startScale = cfg.startScale;
  slot.endScale = cfg.endScale;
  slot.baseScaleVec.set(cfg.sx, cfg.sy, cfg.sz);
  slot.alignToVelocity = cfg.alignToVelocity === true;
  slot.easeOut = cfg.easeOut === true;
  slot.startColor.setHex(cfg.colorHex);
  if (cfg.endColorHex !== undefined) {
    slot.hasColorLerp = true;
    slot.endColor.setHex(cfg.endColorHex);
  } else {
    slot.hasColorLerp = false;
  }

  dummyObj.position.copy(slot.position);
  let stretchY = 1;
  if (slot.alignToVelocity) {
    const speedSq = slot.velocity.lengthSq();
    if (speedSq > 1e-4) {
      const spd = Math.sqrt(speedSq);
      SCRATCH_VEL_DIR.copy(slot.velocity).divideScalar(spd);
      SCRATCH_QUAT.setFromUnitVectors(UP_Y, SCRATCH_VEL_DIR);
      dummyObj.quaternion.copy(SCRATCH_QUAT);
      stretchY = Math.min(5.5, 1.15 + spd * 0.22);
    } else {
      dummyObj.rotation.copy(slot.rotation);
    }
  } else {
    dummyObj.rotation.copy(slot.rotation);
  }
  dummyObj.scale.set(
    cfg.sx * cfg.startScale,
    cfg.sy * cfg.startScale * stretchY,
    cfg.sz * cfg.startScale,
  );
  dummyObj.updateMatrix();
  pool.mesh.setMatrixAt(chosenIdx, dummyObj.matrix);
  scratchColor.setHex(cfg.colorHex);
  pool.mesh.setColorAt(chosenIdx, scratchColor);
  pool.mesh.instanceMatrix.needsUpdate = true;
  if (pool.mesh.instanceColor) {
    pool.mesh.instanceColor.needsUpdate = true;
  }
}

export function updateInstancedPool(
  pool: InstancedParticlePool,
  dtSec: number,
  dummyObj: THREE.Object3D,
): void {
  if (dtSec <= 0) return;
  let dirty = false;
  let colorDirty = false;
  for (let i = 0; i < pool.slots.length; i++) {
    const slot = pool.slots[i];
    if (!slot || !slot.active) {
      continue;
    }
    slot.age += dtSec;
    if (slot.age >= slot.maxAge) {
      slot.active = false;
      pool.mesh.setMatrixAt(i, ZERO_MATRIX);
      dirty = true;
      continue;
    }

    const frac = slot.age / slot.maxAge;
    slot.velocity.y -= slot.gravity * dtSec;
    if (slot.drag > 0) {
      const damp = Math.exp(-slot.drag * dtSec);
      slot.velocity.multiplyScalar(damp);
    }
    slot.position.addScaledVector(slot.velocity, dtSec);

    const tScale = slot.easeOut ? 1 - Math.pow(1 - frac, 3) : frac;
    const s = slot.startScale + (slot.endScale - slot.startScale) * tScale;

    dummyObj.position.copy(slot.position);
    let stretchY = 1;
    if (slot.alignToVelocity) {
      const speedSq = slot.velocity.lengthSq();
      if (speedSq > 1e-4) {
        const spd = Math.sqrt(speedSq);
        SCRATCH_VEL_DIR.copy(slot.velocity).divideScalar(spd);
        SCRATCH_QUAT.setFromUnitVectors(UP_Y, SCRATCH_VEL_DIR);
        dummyObj.quaternion.copy(SCRATCH_QUAT);
        stretchY = Math.min(5.5, 1.15 + spd * 0.22);
      } else {
        dummyObj.rotation.copy(slot.rotation);
      }
    } else {
      slot.rotation.x += slot.spin.x * dtSec;
      slot.rotation.y += slot.spin.y * dtSec;
      slot.rotation.z += slot.spin.z * dtSec;
      dummyObj.rotation.copy(slot.rotation);
    }

    dummyObj.scale.set(
      slot.baseScaleVec.x * s,
      slot.baseScaleVec.y * s * stretchY,
      slot.baseScaleVec.z * s,
    );
    dummyObj.updateMatrix();
    pool.mesh.setMatrixAt(i, dummyObj.matrix);
    dirty = true;

    if (slot.hasColorLerp) {
      SCRATCH_LERP_COLOR.copy(slot.startColor).lerp(slot.endColor, frac);
      pool.mesh.setColorAt(i, SCRATCH_LERP_COLOR);
      colorDirty = true;
    }
  }

  if (dirty) {
    pool.mesh.instanceMatrix.needsUpdate = true;
  }
  if (colorDirty && pool.mesh.instanceColor) {
    pool.mesh.instanceColor.needsUpdate = true;
  }
}

export function clearInstancedPool(pool: InstancedParticlePool): void {
  let dirty = false;
  for (let i = 0; i < pool.slots.length; i++) {
    const slot = pool.slots[i];
    if (slot && slot.active) {
      slot.active = false;
      slot.age = 0;
      pool.mesh.setMatrixAt(i, ZERO_MATRIX);
      dirty = true;
    }
  }
  pool.cursor = 0;
  if (dirty) {
    pool.mesh.instanceMatrix.needsUpdate = true;
  }
}

export function countActivePoolSlots(pool: InstancedParticlePool): number {
  let count = 0;
  for (let i = 0; i < pool.slots.length; i++) {
    if (pool.slots[i]?.active) {
      count += 1;
    }
  }
  return count;
}

const BILLBOARD_VERTEX_SHADER = `
attribute vec3 aBillboardPos;
attribute vec4 aBillboardData;
attribute vec3 aBillboardColor;

varying vec2 vUv;
varying vec3 vColor;
varying float vOpacity;
varying float vLifeFrac;

void main() {
  vUv = uv;
  vColor = aBillboardColor;
  vOpacity = aBillboardData.z;
  vLifeFrac = aBillboardData.w;

  float scale = aBillboardData.x;
  if ( scale <= 0.0005 || vOpacity <= 0.001 ) {
    gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
    return;
  }

  float rot = aBillboardData.y;
  float c = cos( rot );
  float s = sin( rot );
  vec2 rotated = vec2(
    position.x * c - position.y * s,
    position.x * s + position.y * c
  ) * scale;

  vec3 camRight = vec3( viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0] );
  vec3 camUp = vec3( viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1] );
  vec3 worldPos = aBillboardPos + camRight * rotated.x + camUp * rotated.y;

  gl_Position = projectionMatrix * viewMatrix * vec4( worldPos, 1.0 );
}
`;

const BILLBOARD_FRAGMENT_SHADER = `
uniform sampler2D uTexture;
uniform float uAdditive;

varying vec2 vUv;
varying vec3 vColor;
varying float vOpacity;
varying float vLifeFrac;

float bbHash( vec2 p ) {
  return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453123 );
}

float bbNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  vec2 u = f * f * ( 3.0 - 2.0 * f );
  float a = bbHash( i );
  float b = bbHash( i + vec2( 1.0, 0.0 ) );
  float c = bbHash( i + vec2( 0.0, 1.0 ) );
  float d = bbHash( i + vec2( 1.0, 1.0 ) );
  return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );
}

float bbFbm( vec2 p ) {
  float v = 0.0;
  float amp = 0.52;
  for ( int i = 0; i < 3; i++ ) {
    v += amp * bbNoise( p );
    p = p * 2.08 + vec2( 11.7, 7.3 );
    amp *= 0.48;
  }
  return v;
}

void main() {
  if ( vOpacity <= 0.002 ) discard;

  vec4 tex = texture2D( uTexture, vUv );
  vec2 centered = vUv - 0.5;
  float radialDist = length( centered ) * 2.0;

  // Noise-eroded animated fire & smoke dissolution
  vec2 noiseUv = vUv * 3.8 + vec2( vLifeFrac * 0.45, -vLifeFrac * 1.15 );
  float n = bbFbm( noiseUv );
  float erodeThreshold = mix( 0.06, 0.68, clamp( vLifeFrac, 0.0, 1.0 ) );
  float erosion = smoothstep( erodeThreshold, erodeThreshold + 0.30, n * 0.72 + ( 1.0 - radialDist ) * 0.44 );

  float baseAlpha = tex.a * vOpacity;
  float finalAlpha = uAdditive > 0.5
    ? baseAlpha * mix( 0.72, 1.0, erosion )
    : baseAlpha * erosion;
  if ( finalAlpha <= 0.004 ) discard;

  vec3 col = vColor * tex.rgb;
  if ( uAdditive > 0.5 ) {
    // Hot incandescent core boost on additive fire/spark billboards
    float coreHot = ( 1.0 - smoothstep( 0.0, 0.65, radialDist ) ) * ( 1.0 - clamp( vLifeFrac, 0.0, 1.0 ) * 0.65 );
    col += vec3( 0.55, 0.38, 0.14 ) * coreHot;
  } else {
    // Subtle sunlit top-to-cool-shadow depth on billowing smoke plumes
    float topLit = smoothstep( 0.15, 0.90, vUv.y );
    col *= mix( 0.82, 1.12, topLit );
  }

  gl_FragColor = vec4( col, clamp( finalAlpha, 0.0, 1.0 ) );
}
`;

export function createSpritePool(
  texture: THREE.Texture,
  capacity: number,
  additive: boolean,
  parent: THREE.Group,
): SpriteParticlePool {
  const geo = new THREE.PlaneGeometry(1, 1, 1, 1);
  const posArray = new Float32Array(capacity * 3);
  const dataArray = new Float32Array(capacity * 4);
  const colorArray = new Float32Array(capacity * 3);

  for (let i = 0; i < capacity; i++) {
    posArray[i * 3] = 0;
    posArray[i * 3 + 1] = -999;
    posArray[i * 3 + 2] = 0;
    colorArray[i * 3] = 1;
    colorArray[i * 3 + 1] = 1;
    colorArray[i * 3 + 2] = 1;
  }

  const posAttr = new THREE.InstancedBufferAttribute(posArray, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  const dataAttr = new THREE.InstancedBufferAttribute(dataArray, 4);
  dataAttr.setUsage(THREE.DynamicDrawUsage);
  const colorAttr = new THREE.InstancedBufferAttribute(colorArray, 3);
  colorAttr.setUsage(THREE.DynamicDrawUsage);

  geo.setAttribute("aBillboardPos", posAttr);
  geo.setAttribute("aBillboardData", dataAttr);
  geo.setAttribute("aBillboardColor", colorAttr);

  const mat = new THREE.ShaderMaterial({
    vertexShader: BILLBOARD_VERTEX_SHADER,
    fragmentShader: BILLBOARD_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: {
      uTexture: { value: texture },
      uAdditive: { value: additive ? 1.0 : 0.0 },
    },
  });

  const mesh = new THREE.InstancedMesh(geo, mat, capacity);
  mesh.name = additive ? "vfx_pool_glow_billboards" : "vfx_pool_smoke_billboards";
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;
  parent.add(mesh);

  const slots: PooledSpriteSlot[] = [];
  for (let i = 0; i < capacity; i++) {
    slots.push({
      active: false,
      position: new THREE.Vector3(0, -999, 0),
      velocity: new THREE.Vector3(),
      gravity: 0,
      drag: 0,
      age: 0,
      maxAge: 1,
      startScale: 1,
      endScale: 1,
      scale: 0,
      baseOpacity: 1,
      opacity: 0,
      rotation: 0,
      rotationSpeed: 0,
      easeOut: false,
      hasColorLerp: false,
      startColor: new THREE.Color(0xffffff),
      endColor: new THREE.Color(0xffffff),
      color: new THREE.Color(0xffffff),
    });
  }
  return { mesh, posAttr, dataAttr, colorAttr, slots, cursor: 0 };
}

function writeBillboardSlotAttributes(
  pool: SpriteParticlePool,
  index: number,
  slot: PooledSpriteSlot,
  lifeFrac: number,
): void {
  pool.posAttr.setXYZ(index, slot.position.x, slot.position.y, slot.position.z);
  pool.dataAttr.setXYZW(index, slot.scale, slot.rotation, slot.opacity, lifeFrac);
  pool.colorAttr.setXYZ(index, slot.color.r, slot.color.g, slot.color.b);
}

export function emitSpriteFromPool(
  pool: SpriteParticlePool,
  cfg: SpriteEmitConfig,
  nextRand: () => number,
): void {
  const cap = pool.slots.length;
  if (cap === 0) return;

  let chosenIdx = -1;
  for (let step = 0; step < cap; step++) {
    const idx = (pool.cursor + step) % cap;
    const candidate = pool.slots[idx];
    if (candidate && !candidate.active) {
      chosenIdx = idx;
      break;
    }
  }
  if (chosenIdx < 0) {
    chosenIdx = pool.cursor % cap;
  }
  pool.cursor = (chosenIdx + 1) % cap;

  const slot = pool.slots[chosenIdx];
  if (!slot) return;

  slot.active = true;
  slot.position.set(cfg.x, cfg.y, cfg.z);
  slot.velocity.set(cfg.vx, cfg.vy, cfg.vz);
  slot.gravity = cfg.gravity;
  slot.drag = cfg.drag ?? 0;
  slot.age = 0;
  slot.maxAge = Math.max(0.05, cfg.maxAge);
  slot.startScale = cfg.startScale;
  slot.endScale = cfg.endScale;
  slot.scale = cfg.startScale;
  slot.baseOpacity = cfg.baseOpacity;
  slot.opacity = cfg.baseOpacity;
  slot.rotation = nextRand() * Math.PI * 2;
  slot.rotationSpeed = cfg.rotationSpeed;
  slot.easeOut = cfg.easeOut === true;
  slot.startColor.setHex(cfg.colorHex);
  slot.color.copy(slot.startColor);
  if (cfg.endColorHex !== undefined) {
    slot.hasColorLerp = true;
    slot.endColor.setHex(cfg.endColorHex);
  } else {
    slot.hasColorLerp = false;
  }

  writeBillboardSlotAttributes(pool, chosenIdx, slot, 0);
  pool.posAttr.needsUpdate = true;
  pool.dataAttr.needsUpdate = true;
  pool.colorAttr.needsUpdate = true;
}

export function updateSpritePool(pool: SpriteParticlePool, dtSec: number): void {
  if (dtSec <= 0) return;
  let dirty = false;
  for (let i = 0; i < pool.slots.length; i++) {
    const slot = pool.slots[i];
    if (!slot || !slot.active) {
      continue;
    }
    slot.age += dtSec;
    if (slot.age >= slot.maxAge) {
      slot.active = false;
      slot.scale = 0;
      slot.opacity = 0;
      slot.position.set(0, -999, 0);
      writeBillboardSlotAttributes(pool, i, slot, 1);
      dirty = true;
      continue;
    }

    const frac = slot.age / slot.maxAge;
    slot.velocity.y -= slot.gravity * dtSec;
    if (slot.drag > 0) {
      const damp = Math.exp(-slot.drag * dtSec);
      slot.velocity.multiplyScalar(damp);
    }
    slot.position.addScaledVector(slot.velocity, dtSec);
    const tScale = slot.easeOut ? 1 - Math.pow(1 - frac, 3) : frac;
    slot.scale = slot.startScale + (slot.endScale - slot.startScale) * tScale;
    slot.rotation += slot.rotationSpeed * dtSec;
    const fade = (1.0 - frac) * (1.0 - frac * 0.35);
    slot.opacity = Math.max(0, slot.baseOpacity * fade);
    if (slot.hasColorLerp) {
      slot.color
        .copy(slot.startColor)
        .lerp(slot.endColor, Math.min(1, frac * 1.15));
    }
    writeBillboardSlotAttributes(pool, i, slot, frac);
    dirty = true;
  }

  if (dirty) {
    pool.posAttr.needsUpdate = true;
    pool.dataAttr.needsUpdate = true;
    pool.colorAttr.needsUpdate = true;
  }
}

export function clearSpritePool(pool: SpriteParticlePool): void {
  let dirty = false;
  for (let i = 0; i < pool.slots.length; i++) {
    const slot = pool.slots[i];
    if (slot && slot.active) {
      slot.active = false;
      slot.age = 0;
      slot.scale = 0;
      slot.opacity = 0;
      slot.position.set(0, -999, 0);
      writeBillboardSlotAttributes(pool, i, slot, 1);
      dirty = true;
    }
  }
  pool.cursor = 0;
  if (dirty) {
    pool.posAttr.needsUpdate = true;
    pool.dataAttr.needsUpdate = true;
    pool.colorAttr.needsUpdate = true;
  }
}

/**
 * Free-list recycler for dynamic shockwave rings, flash domes, and energy/grapple beams.
 * Eliminates per-blast Mesh/Material/Vector3 allocations and mid-match WebGL dispose churn
 * while keeping `vfx_particles` child count strictly equal to live active effects.
 */
export class DynamicMeshFreePool {
  private readonly pools: Record<DynamicParticlePoolKind, DynamicParticle[]> = {
    shockwave: [],
    flashDome: [],
    energyBeam: [],
    grappleBeam: [],
  };
  private readonly maxPerKind: number;

  public constructor(maxPerKind = 36) {
    this.maxPerKind = Math.max(8, maxPerKind);
  }

  public acquire(
    poolKind: DynamicParticlePoolKind,
    geometry: THREE.BufferGeometry,
  ): DynamicParticle {
    const bucket = this.pools[poolKind];
    const reused = bucket.pop();
    if (reused) {
      reused.age = 0;
      reused.gravity = 0;
      reused.velocity.set(0, 0, 0);
      reused.spin.set(0, 0, 0);
      reused.baseScaleVec.set(1, 1, 1);
      reused.mesh.scale.set(1, 1, 1);
      reused.mesh.rotation.set(0, 0, 0);
      reused.mesh.quaternion.identity();
      reused.mesh.visible = true;
      return reused;
    }

    const material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geometry, material);
    return {
      mesh,
      material,
      velocity: new THREE.Vector3(),
      spin: new THREE.Vector3(),
      gravity: 0,
      age: 0,
      maxAge: 0.4,
      startScale: 1,
      endScale: 1,
      baseScaleVec: new THREE.Vector3(1, 1, 1),
      baseOpacity: 1,
      kind: poolKind === "energyBeam" || poolKind === "grappleBeam" ? "beam" : "shockwave",
      easeOut: true,
      poolKind,
    };
  }

  public release(p: DynamicParticle): void {
    const bucket = this.pools[p.poolKind];
    if (bucket.length < this.maxPerKind) {
      p.mesh.visible = false;
      p.material.opacity = 0;
      bucket.push(p);
    } else {
      p.material.dispose();
    }
  }

  public getPooledCount(): number {
    return (
      this.pools.shockwave.length +
      this.pools.flashDome.length +
      this.pools.energyBeam.length +
      this.pools.grappleBeam.length
    );
  }

  public dispose(): void {
    for (const bucket of Object.values(this.pools)) {
      for (const p of bucket) {
        p.material.dispose();
      }
      bucket.length = 0;
    }
  }
}

/** Single pooled transient PointLight for dynamic crater illumination during explosions. */
export class TransientBlastLight {
  public readonly light: THREE.PointLight;
  private remainingSec = 0;
  private durationSec = 0.45;
  private peakIntensity = 0;

  public constructor() {
    this.light = new THREE.PointLight(0xff9b38, 0, 18, 2);
    this.light.name = "vfx_blast_point_light";
    this.light.visible = true;
    this.light.position.set(0, -50, 0);
  }

  public trigger(
    x: number,
    y: number,
    z: number,
    colorHex: number,
    peakIntensity: number,
    distance: number,
    durationSec: number,
  ): void {
    this.light.position.set(x, y, z);
    this.light.color.setHex(colorHex);
    this.light.distance = Math.max(4, distance);
    this.peakIntensity = Math.max(0.5, peakIntensity);
    this.durationSec = Math.max(0.08, durationSec);
    this.remainingSec = this.durationSec;
    this.light.intensity = this.peakIntensity;
  }

  public update(dtSec: number): void {
    if (this.remainingSec <= 0 || dtSec <= 0) {
      return;
    }
    this.remainingSec = Math.max(0, this.remainingSec - dtSec);
    const frac = this.remainingSec / this.durationSec;
    const intensity = this.peakIntensity * frac * frac;
    if (intensity <= 0.01) {
      this.reset();
    } else {
      this.light.intensity = intensity;
    }
  }

  public reset(): void {
    this.remainingSec = 0;
    this.peakIntensity = 0;
    this.light.intensity = 0;
    this.light.position.set(0, -50, 0);
  }

  public dispose(): void {
    this.reset();
    this.light.dispose();
  }
}

interface ExplosionLightSlot {
  readonly light: THREE.PointLight;
  active: boolean;
  remainingSec: number;
  durationSec: number;
  peakIntensity: number;
  triggerSeq: number;
}

/**
 * Multi-light dynamic PointLight pool (1..4 concurrent lights) for illuminating
 * simultaneous crater blasts, Meteor Swarm impacts, Scatter Bombs, and Blast Barrel chains.
 * When all active slots are occupied, recycles the dimmest (ties broken by oldest) slot.
 */
export class ExplosionLightPool {
  public static readonly MAX_CAPACITY = 4;

  public readonly group: THREE.Group;
  public readonly lights: readonly THREE.PointLight[];

  private readonly slots: ExplosionLightSlot[] = [];
  private maxLights: number;
  private nextTriggerSeq = 1;

  public constructor(initialMaxLights = 3) {
    this.group = new THREE.Group();
    this.group.name = "vfx_explosion_light_pool";
    this.maxLights = ExplosionLightPool.clampLightCount(initialMaxLights);

    const lights: THREE.PointLight[] = [];
    for (let i = 0; i < ExplosionLightPool.MAX_CAPACITY; i++) {
      const light = new THREE.PointLight(0xff9b38, 0, 18, 2);
      light.name = i === 0 ? "vfx_blast_point_light" : `vfx_blast_point_light_${i}`;
      light.visible = true;
      light.position.set(0, -50, 0);
      this.group.add(light);
      lights.push(light);
      this.slots.push({
        light,
        active: false,
        remainingSec: 0,
        durationSec: 0.45,
        peakIntensity: 0,
        triggerSeq: 0,
      });
    }
    this.lights = lights;
  }

  private static clampLightCount(count: number): number {
    if (!Number.isFinite(count)) {
      return 3;
    }
    return Math.max(
      1,
      Math.min(ExplosionLightPool.MAX_CAPACITY, Math.floor(count)),
    );
  }

  /** Set the active concurrent PointLight budget (clamped to 1..4). Immediately disables excess slots. */
  public setMaxLights(count: number): void {
    this.maxLights = ExplosionLightPool.clampLightCount(count);
    for (let i = this.maxLights; i < this.slots.length; i++) {
      const slot = this.slots[i];
      if (slot && slot.active) {
        this.resetSlot(slot);
      }
    }
  }

  /** Return the current active PointLight budget (1..4). */
  public getMaxLights(): number {
    return this.maxLights;
  }

  /** Count how many pooled PointLights are currently illuminated. */
  public getActiveLightCount(): number {
    let count = 0;
    for (let i = 0; i < this.maxLights; i++) {
      if (this.slots[i]?.active) {
        count += 1;
      }
    }
    return count;
  }

  /** Trigger a dynamic blast light, stealing the dimmest/oldest slot when all budgeted slots are busy. */
  public trigger(
    x: number,
    y: number,
    z: number,
    colorHex: number,
    peakIntensity: number,
    distance: number,
    durationSec: number,
  ): void {
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(z)
    ) {
      return;
    }

    let chosen: ExplosionLightSlot | null = null;
    for (let i = 0; i < this.maxLights; i++) {
      const slot = this.slots[i];
      if (slot && !slot.active) {
        chosen = slot;
        break;
      }
    }

    if (!chosen) {
      // Recycle the dimmest active slot (break ties by oldest triggerSeq)
      for (let i = 0; i < this.maxLights; i++) {
        const slot = this.slots[i];
        if (!slot) continue;
        if (!chosen) {
          chosen = slot;
          continue;
        }
        const curI = slot.light.intensity;
        const bestI = chosen.light.intensity;
        if (
          curI < bestI - 1e-4 ||
          (Math.abs(curI - bestI) <= 1e-4 && slot.triggerSeq < chosen.triggerSeq)
        ) {
          chosen = slot;
        }
      }
    }

    if (!chosen) {
      return;
    }

    chosen.active = true;
    chosen.triggerSeq = this.nextTriggerSeq++;
    chosen.light.position.set(x, y, z);
    chosen.light.color.setHex(colorHex);
    chosen.light.distance = Math.max(
      4,
      Number.isFinite(distance) ? distance : 16,
    );
    chosen.peakIntensity = Math.max(
      0.5,
      Number.isFinite(peakIntensity) ? peakIntensity : 4.0,
    );
    chosen.durationSec = Math.max(
      0.08,
      Number.isFinite(durationSec) ? durationSec : 0.42,
    );
    chosen.remainingSec = chosen.durationSec;
    chosen.light.intensity = chosen.peakIntensity;
  }

  /** Advance quadratic decay across all active blast PointLights. */
  public update(dtSec: number): void {
    if (!Number.isFinite(dtSec) || dtSec <= 0) {
      return;
    }
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      if (!slot || !slot.active) {
        continue;
      }
      slot.remainingSec = Math.max(0, slot.remainingSec - dtSec);
      const frac = slot.remainingSec / slot.durationSec;
      const intensity = slot.peakIntensity * frac * frac;
      if (intensity <= 0.01) {
        this.resetSlot(slot);
      } else {
        slot.light.intensity = intensity;
      }
    }
  }

  /** Turn off and reset all pooled PointLights immediately. */
  public reset(): void {
    for (const slot of this.slots) {
      this.resetSlot(slot);
    }
  }

  /** Reset and dispose all pooled PointLights cleanly. */
  public dispose(): void {
    for (const slot of this.slots) {
      this.resetSlot(slot);
      slot.light.dispose();
    }
    this.group.clear();
  }

  private resetSlot(slot: ExplosionLightSlot): void {
    slot.active = false;
    slot.remainingSec = 0;
    slot.peakIntensity = 0;
    slot.light.intensity = 0;
    slot.light.position.set(0, -50, 0);
  }
}

