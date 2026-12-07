import * as THREE from "three";
import type {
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
  maxAge: number;
  startScale: number;
  endScale: number;
  sx: number;
  sy: number;
  sz: number;
  colorHex: number;
}

export interface SpriteEmitConfig {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  colorHex: number;
  baseOpacity: number;
  rotationSpeed: number;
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
      age: 0,
      maxAge: 1,
      startScale: 1,
      endScale: 0.1,
      baseScaleVec: new THREE.Vector3(1, 1, 1),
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
  slot.age = 0;
  slot.maxAge = Math.max(0.05, cfg.maxAge);
  slot.startScale = cfg.startScale;
  slot.endScale = cfg.endScale;
  slot.baseScaleVec.set(cfg.sx, cfg.sy, cfg.sz);

  dummyObj.position.copy(slot.position);
  dummyObj.rotation.copy(slot.rotation);
  dummyObj.scale.set(
    cfg.sx * cfg.startScale,
    cfg.sy * cfg.startScale,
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
    slot.position.addScaledVector(slot.velocity, dtSec);
    slot.rotation.x += slot.spin.x * dtSec;
    slot.rotation.y += slot.spin.y * dtSec;
    slot.rotation.z += slot.spin.z * dtSec;

    const s = slot.startScale + (slot.endScale - slot.startScale) * frac;
    dummyObj.position.copy(slot.position);
    dummyObj.rotation.copy(slot.rotation);
    dummyObj.scale.set(
      slot.baseScaleVec.x * s,
      slot.baseScaleVec.y * s,
      slot.baseScaleVec.z * s,
    );
    dummyObj.updateMatrix();
    pool.mesh.setMatrixAt(i, dummyObj.matrix);
    dirty = true;
  }

  if (dirty) {
    pool.mesh.instanceMatrix.needsUpdate = true;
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

export function createSpritePool(
  texture: THREE.Texture,
  capacity: number,
  additive: boolean,
  parent: THREE.Group,
): SpriteParticlePool {
  const slots: PooledSpriteSlot[] = [];
  for (let i = 0; i < capacity; i++) {
    const mat = new THREE.SpriteMaterial({
      map: texture,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      ...(additive ? { blending: THREE.AdditiveBlending } : {}),
    });
    const sprite = new THREE.Sprite(mat);
    sprite.visible = false;
    sprite.frustumCulled = false;
    parent.add(sprite);
    slots.push({
      active: false,
      sprite,
      velocity: new THREE.Vector3(),
      gravity: 0,
      age: 0,
      maxAge: 1,
      startScale: 1,
      endScale: 1,
      baseOpacity: 1,
      rotationSpeed: 0,
    });
  }
  return { slots, cursor: 0 };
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
  slot.velocity.set(cfg.vx, cfg.vy, cfg.vz);
  slot.gravity = cfg.gravity;
  slot.age = 0;
  slot.maxAge = Math.max(0.05, cfg.maxAge);
  slot.startScale = cfg.startScale;
  slot.endScale = cfg.endScale;
  slot.baseOpacity = cfg.baseOpacity;
  slot.rotationSpeed = cfg.rotationSpeed;

  slot.sprite.visible = true;
  slot.sprite.position.set(cfg.x, cfg.y, cfg.z);
  slot.sprite.scale.set(cfg.startScale, cfg.startScale, 1);
  slot.sprite.material.color.setHex(cfg.colorHex);
  slot.sprite.material.opacity = cfg.baseOpacity;
  slot.sprite.material.rotation = nextRand() * Math.PI * 2;
}

export function updateSpritePool(pool: SpriteParticlePool, dtSec: number): void {
  if (dtSec <= 0) return;
  for (const slot of pool.slots) {
    if (!slot.active) {
      continue;
    }
    slot.age += dtSec;
    if (slot.age >= slot.maxAge) {
      slot.active = false;
      slot.sprite.visible = false;
      slot.sprite.material.opacity = 0;
      continue;
    }

    const frac = slot.age / slot.maxAge;
    slot.velocity.y -= slot.gravity * dtSec;
    slot.sprite.position.addScaledVector(slot.velocity, dtSec);
    const s = slot.startScale + (slot.endScale - slot.startScale) * frac;
    slot.sprite.scale.set(s, s, 1);
    slot.sprite.material.rotation += slot.rotationSpeed * dtSec;
    const fade = (1.0 - frac) * (1.0 - frac * 0.35);
    slot.sprite.material.opacity = Math.max(0, slot.baseOpacity * fade);
  }
}

export function clearSpritePool(pool: SpriteParticlePool): void {
  for (const slot of pool.slots) {
    if (slot.active) {
      slot.active = false;
      slot.age = 0;
      slot.sprite.visible = false;
      slot.sprite.material.opacity = 0;
    }
  }
  pool.cursor = 0;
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
    this.light.visible = false;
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
    this.light.visible = true;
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
    this.light.visible = false;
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
      light.visible = false;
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
    chosen.light.visible = true;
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
    slot.light.visible = false;
  }
}

