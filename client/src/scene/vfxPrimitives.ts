import * as THREE from "three";
import {
  emitInstanceFromPool,
  emitSpriteFromPool,
  type DynamicMeshFreePool,
  type ExplosionLightPool,
} from "./vfxPools.js";
import type {
  DynamicParticle,
  InstancedParticlePool,
  SpriteParticlePool,
} from "./vfxShared.js";

const UP_Y = new THREE.Vector3(0, 1, 0);

export const ROCK_SHARD_PALETTE: readonly number[] = [
  0xb96c43,
  0x9a5938,
  0x7a7673,
  0xc98b5b,
  0x5e6268,
];

export interface VfxSharedGeometries {
  shardDodeca: THREE.DodecahedronGeometry;
  shardTetra: THREE.TetrahedronGeometry;
  droplet: THREE.SphereGeometry;
  flashSphere: THREE.SphereGeometry;
  shockRing: THREE.TorusGeometry;
  spark: THREE.OctahedronGeometry;
  ribbon: THREE.CylinderGeometry;
  grappleBeam: THREE.CylinderGeometry;
  energyBeam: THREE.CylinderGeometry;
  hookCollar: THREE.CylinderGeometry;
  hookShankRing: THREE.TorusGeometry;
  hookProngCurve: THREE.TubeGeometry;
  hookProngTip: THREE.ConeGeometry;
  droneBeaconPillar: THREE.CylinderGeometry;
}

export interface VfxPrimitiveContext {
  readonly particleGroup: THREE.Group;
  readonly particles: DynamicParticle[];
  readonly dynamicPool: DynamicMeshFreePool;
  readonly sharedGeos: VfxSharedGeometries;
  readonly dodecaShardPool: InstancedParticlePool;
  readonly tetraShardPool: InstancedParticlePool;
  readonly sparkPool: InstancedParticlePool;
  readonly dropletPool: InstancedParticlePool;
  readonly glowSpritePool: SpriteParticlePool;
  readonly smokeSpritePool: SpriteParticlePool;
  readonly blastLight: ExplosionLightPool;
  readonly dummyObj: THREE.Object3D;
  readonly scratchColor: THREE.Color;
  readonly tempVec: THREE.Vector3;
  readonly tempDir: THREE.Vector3;
  readonly tempQuat: THREE.Quaternion;
  readonly nextRand: () => number;
}

export interface ShockwaveRingOptions {
  x: number;
  y: number;
  z: number;
  color: number;
  opacity?: number;
  additive?: boolean;
  maxAge: number;
  startScale: number;
  endScale: number;
  vx?: number;
  vy?: number;
  vz?: number;
  rotX?: number;
  rotZ?: number;
  spinY?: number;
  quaternion?: THREE.Quaternion;
  easeOut?: boolean;
}

export function spawnShockwaveRing(
  ctx: VfxPrimitiveContext,
  opts: ShockwaveRingOptions,
): void {
  const opacity = opts.opacity ?? 0.94;
  const p = ctx.dynamicPool.acquire("shockwave", ctx.sharedGeos.shockRing);
  p.material.color.setHex(opts.color);
  p.material.opacity = opacity;
  p.material.blending =
    opts.additive === false ? THREE.NormalBlending : THREE.AdditiveBlending;

  p.mesh.position.set(opts.x, opts.y, opts.z);
  if (opts.quaternion) {
    p.mesh.quaternion.copy(opts.quaternion);
  } else {
    p.mesh.rotation.set(opts.rotX ?? Math.PI * 0.5, 0, opts.rotZ ?? 0);
  }
  p.mesh.scale.setScalar(opts.startScale);
  p.velocity.set(opts.vx ?? 0, opts.vy ?? 0.2, opts.vz ?? 0);
  p.spin.set(0, opts.spinY ?? 0, 0);
  p.gravity = 0;
  p.age = 0;
  p.maxAge = opts.maxAge;
  p.startScale = opts.startScale;
  p.endScale = opts.endScale;
  p.baseScaleVec.set(1, 1, 1);
  p.baseOpacity = opacity;
  p.kind = "shockwave";
  p.easeOut = opts.easeOut !== false;

  ctx.particleGroup.add(p.mesh);
  ctx.particles.push(p);
}

export interface FlashDomeOptions {
  x: number;
  y: number;
  z: number;
  color: number;
  opacity: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  vy?: number;
  scaleY?: number;
  easeOut?: boolean;
}

export function spawnFlashDome(
  ctx: VfxPrimitiveContext,
  opts: FlashDomeOptions,
): void {
  const p = ctx.dynamicPool.acquire("flashDome", ctx.sharedGeos.flashSphere);
  p.material.color.setHex(opts.color);
  p.material.opacity = opts.opacity;
  p.material.blending = THREE.AdditiveBlending;

  const sy = opts.scaleY ?? 1;
  p.mesh.position.set(opts.x, opts.y, opts.z);
  p.mesh.scale.set(opts.startScale, opts.startScale * sy, opts.startScale);
  p.velocity.set(0, opts.vy ?? 0.3, 0);
  p.spin.set(0, 0, 0);
  p.gravity = 0;
  p.age = 0;
  p.maxAge = opts.maxAge;
  p.startScale = opts.startScale;
  p.endScale = opts.endScale;
  p.baseScaleVec.set(1, sy, 1);
  p.baseOpacity = opts.opacity;
  p.kind = "shockwave";
  p.easeOut = opts.easeOut !== false;

  ctx.particleGroup.add(p.mesh);
  ctx.particles.push(p);
}

export interface EnergyBeamOptions {
  from: THREE.Vector3;
  to: THREE.Vector3;
  outerColor: number;
  coreColor: number;
  outerOpacity: number;
  coreOpacity: number;
  outerStartScale: number;
  outerEndScale: number;
  coreStartScale: number;
  coreEndScale: number;
  outerMaxAge: number;
  coreMaxAge: number;
  geometry: THREE.CylinderGeometry;
  additive?: boolean;
  outerLenPad?: number;
  coreLenPad?: number;
}

export function spawnEnergyBeam(
  ctx: VfxPrimitiveContext,
  opts: EnergyBeamOptions,
): boolean {
  const delta = ctx.tempVec.subVectors(opts.to, opts.from);
  const len = delta.length();
  if (!Number.isFinite(len) || len < 0.05) {
    return false;
  }
  const dir = ctx.tempDir.copy(delta).divideScalar(len);
  const quat = ctx.tempQuat.setFromUnitVectors(UP_Y, dir);
  const midX = (opts.from.x + opts.to.x) * 0.5;
  const midY = (opts.from.y + opts.to.y) * 0.5;
  const midZ = (opts.from.z + opts.to.z) * 0.5;
  const additive = opts.additive !== false;
  const poolKind =
    opts.geometry === ctx.sharedGeos.grappleBeam ? "grappleBeam" : "energyBeam";

  const layers: ReadonlyArray<{
    color: number;
    opacity: number;
    startScale: number;
    endScale: number;
    maxAge: number;
    lenPad: number;
  }> = [
    {
      color: opts.outerColor,
      opacity: opts.outerOpacity,
      startScale: opts.outerStartScale,
      endScale: opts.outerEndScale,
      maxAge: opts.outerMaxAge,
      lenPad: opts.outerLenPad ?? 0,
    },
    {
      color: opts.coreColor,
      opacity: opts.coreOpacity,
      startScale: opts.coreStartScale,
      endScale: opts.coreEndScale,
      maxAge: opts.coreMaxAge,
      lenPad: opts.coreLenPad ?? 0,
    },
  ];

  for (const layer of layers) {
    const p = ctx.dynamicPool.acquire(poolKind, opts.geometry);
    p.material.color.setHex(layer.color);
    p.material.opacity = layer.opacity;
    p.material.blending = additive
      ? THREE.AdditiveBlending
      : THREE.NormalBlending;

    const beamLen = len + layer.lenPad;
    p.mesh.position.set(midX, midY, midZ);
    p.mesh.quaternion.copy(quat);
    p.mesh.scale.set(layer.startScale, beamLen, layer.startScale);
    p.velocity.set(0, 0, 0);
    p.spin.set(0, 0, 0);
    p.gravity = 0;
    p.age = 0;
    p.maxAge = layer.maxAge;
    p.startScale = layer.startScale;
    p.endScale = layer.endScale;
    p.baseScaleVec.set(1, beamLen, 1);
    p.baseOpacity = layer.opacity;
    p.kind = "beam";
    p.easeOut = false;

    ctx.particleGroup.add(p.mesh);
    ctx.particles.push(p);
  }
  return true;
}

export interface RadialSparkBurstOptions {
  x: number;
  y: number;
  z: number;
  count: number;
  offsetR?: number;
  angleJitter?: number;
  speedMin: number;
  speedRange: number;
  vyMin: number;
  vyRange: number;
  elevMin?: number;
  elevRange?: number;
  spin?: readonly [number, number, number];
  gravity: number;
  drag?: number;
  maxAgeMin: number;
  maxAgeRange: number;
  startScale: number;
  endScale: number;
  scaleVec?: readonly [number, number, number];
  alignToVelocity?: boolean;
  colorAt: (index: number) => number;
  endColorAt?: (index: number) => number;
}

export function spawnRadialSparkBurst(
  ctx: VfxPrimitiveContext,
  opts: RadialSparkBurstOptions,
): void {
  const jitter = opts.angleJitter ?? 0.35;
  const offsetR = opts.offsetR ?? 0;
  const spin = opts.spin ?? [10, 12, 9];
  const scaleVec = opts.scaleVec ?? [1, 1, 1];
  const useElev = opts.elevMin !== undefined && opts.elevRange !== undefined;

  for (let i = 0; i < opts.count; i++) {
    const a = (i / opts.count) * Math.PI * 2 + ctx.nextRand() * jitter;
    const spd = opts.speedMin + ctx.nextRand() * opts.speedRange;
    let vx: number;
    let vy: number;
    let vz: number;
    if (useElev) {
      const elev =
        (opts.elevMin ?? 0.2) + ctx.nextRand() * (opts.elevRange ?? 0.8);
      vx = Math.cos(a) * Math.cos(elev) * spd;
      vy = Math.sin(elev) * spd + opts.vyMin;
      vz = Math.sin(a) * Math.cos(elev) * spd;
    } else {
      vx = Math.cos(a) * spd;
      vy = opts.vyMin + ctx.nextRand() * opts.vyRange;
      vz = Math.sin(a) * spd;
    }

    emitInstanceFromPool(
      ctx.sparkPool,
      {
        x: opts.x + (offsetR > 0 ? Math.cos(a) * offsetR : 0),
        y: opts.y,
        z: opts.z + (offsetR > 0 ? Math.sin(a) * offsetR : 0),
        vx,
        vy,
        vz,
        spinX: spin[0],
        spinY: spin[1],
        spinZ: spin[2],
        gravity: opts.gravity,
        drag: opts.drag ?? 1.4,
        maxAge: opts.maxAgeMin + ctx.nextRand() * opts.maxAgeRange,
        startScale: opts.startScale,
        endScale: opts.endScale,
        sx: scaleVec[0],
        sy: scaleVec[1],
        sz: scaleVec[2],
        colorHex: opts.colorAt(i),
        ...(opts.endColorAt ? { endColorHex: opts.endColorAt(i) } : {}),
        alignToVelocity: opts.alignToVelocity !== false,
      },
      ctx.nextRand,
      ctx.dummyObj,
      ctx.scratchColor,
    );
  }
}

export interface RadialShardBurstOptions {
  x: number;
  y: number;
  z: number;
  count: number;
  offsetR?: number;
  yJitter?: number;
  uniformTheta?: boolean;
  angleJitter?: number;
  elevMin: number;
  elevRange: number;
  speedMin: number;
  speedRange: number;
  speedMult?: number;
  horizMult?: number;
  vyBoost: number;
  spinRange: number;
  gravity: number;
  maxAgeMin: number;
  maxAgeRange: number;
  startScale: number;
  endScale: number;
  sxMin: number;
  sxRange: number;
  syMin: number;
  syRange: number;
  szMin: number;
  szRange: number;
  poolAt: (index: number) => InstancedParticlePool;
  colorAt: (index: number) => number;
}

export function spawnRadialShardBurst(
  ctx: VfxPrimitiveContext,
  opts: RadialShardBurstOptions,
): void {
  const offsetR = opts.offsetR ?? 0;
  const yJitter = opts.yJitter ?? 0;
  const speedMult = opts.speedMult ?? 1;
  const horizMult = opts.horizMult ?? 1;
  const angleJitter = opts.angleJitter ?? 0.35;

  for (let i = 0; i < opts.count; i++) {
    const theta = opts.uniformTheta
      ? (i / opts.count) * Math.PI * 2 + ctx.nextRand() * angleJitter
      : ctx.nextRand() * Math.PI * 2;
    const elev = opts.elevMin + ctx.nextRand() * opts.elevRange;
    const speed =
      (opts.speedMin + ctx.nextRand() * opts.speedRange) * speedMult;

    emitInstanceFromPool(
      opts.poolAt(i),
      {
        x: opts.x + (offsetR > 0 ? Math.cos(theta) * offsetR : 0),
        y: opts.y + (yJitter > 0 ? ctx.nextRand() * yJitter : 0),
        z: opts.z + (offsetR > 0 ? Math.sin(theta) * offsetR : 0),
        vx: Math.cos(theta) * Math.cos(elev) * speed * horizMult,
        vy: Math.sin(elev) * speed + opts.vyBoost,
        vz: Math.sin(theta) * Math.cos(elev) * speed * horizMult,
        spinX: (ctx.nextRand() - 0.5) * opts.spinRange,
        spinY: (ctx.nextRand() - 0.5) * opts.spinRange,
        spinZ: (ctx.nextRand() - 0.5) * opts.spinRange,
        gravity: opts.gravity,
        drag: 0.45,
        maxAge: opts.maxAgeMin + ctx.nextRand() * opts.maxAgeRange,
        startScale: opts.startScale,
        endScale: opts.endScale,
        sx: opts.sxMin + ctx.nextRand() * opts.sxRange,
        sy: opts.syMin + ctx.nextRand() * opts.syRange,
        sz: opts.szMin + ctx.nextRand() * opts.szRange,
        colorHex: opts.colorAt(i),
      },
      ctx.nextRand,
      ctx.dummyObj,
      ctx.scratchColor,
    );
  }
}

export interface RadialSmokeBurstOptions {
  x: number;
  y: number;
  z: number;
  count: number;
  angleJitter?: number;
  spreadMin: number;
  spreadRange: number;
  yJitter?: number;
  yStep?: number;
  horizSpeedMin: number;
  horizSpeedRange: number;
  vyMin: number;
  vyRange: number;
  gravity: number;
  drag?: number;
  maxAgeMin: number;
  maxAgeRange: number;
  startScale: number;
  endScale: number;
  baseOpacity: number;
  rotSpeedRange: number;
  easeOut?: boolean;
  colorAt: (index: number) => number;
  endColorAt?: (index: number) => number;
}

export function spawnRadialSmokeBurst(
  ctx: VfxPrimitiveContext,
  opts: RadialSmokeBurstOptions,
): void {
  const angleJitter = opts.angleJitter ?? 0.5;
  const yJitter = opts.yJitter ?? 0;
  const yStep = opts.yStep ?? 0;

  for (let i = 0; i < opts.count; i++) {
    const angle = (i / opts.count) * Math.PI * 2 + ctx.nextRand() * angleJitter;
    const spread = opts.spreadMin + ctx.nextRand() * opts.spreadRange;
    const hSpd = opts.horizSpeedMin + ctx.nextRand() * opts.horizSpeedRange;

    emitSpriteFromPool(
      ctx.smokeSpritePool,
      {
        x: opts.x + Math.cos(angle) * spread,
        y: opts.y + i * yStep + (yJitter > 0 ? ctx.nextRand() * yJitter : 0),
        z: opts.z + Math.sin(angle) * spread,
        vx: Math.cos(angle) * hSpd,
        vy: opts.vyMin + ctx.nextRand() * opts.vyRange,
        vz: Math.sin(angle) * hSpd,
        gravity: opts.gravity,
        drag: opts.drag ?? 1.15,
        maxAge: opts.maxAgeMin + ctx.nextRand() * opts.maxAgeRange,
        startScale: opts.startScale,
        endScale: opts.endScale,
        colorHex: opts.colorAt(i),
        ...(opts.endColorAt ? { endColorHex: opts.endColorAt(i) } : {}),
        baseOpacity: opts.baseOpacity,
        rotationSpeed: (ctx.nextRand() - 0.5) * opts.rotSpeedRange,
        easeOut: opts.easeOut !== false,
      },
      ctx.nextRand,
    );
  }
}
