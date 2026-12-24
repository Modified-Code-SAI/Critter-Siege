import * as THREE from "three";
import {
  GALE_SCATTER_CONE_MIN_DOT,
  GALE_SCATTER_REACH,
  SDF_DIMS,
  clamp,
  type EvoPodState,
  type GadgetId,
  type Vec3,
} from "@critter/shared";
import {
  DynamicMeshFreePool,
  ExplosionLightPool,
  GLOW_SPRITE_POOL_CAPACITY_HW,
  GLOW_SPRITE_POOL_CAPACITY_SW,
  INSTANCE_POOL_CAPACITY_HW,
  INSTANCE_POOL_CAPACITY_SW,
  SMOKE_SPRITE_POOL_CAPACITY_HW,
  SMOKE_SPRITE_POOL_CAPACITY_SW,
  clearInstancedPool,
  clearSpritePool,
  countActivePoolSlots,
  createInstancedPool,
  createSpritePool,
  emitInstanceFromPool,
  emitSpriteFromPool,
  updateInstancedPool,
  updateSpritePool,
} from "./vfxPools.js";
import type { CollapsedPropInfo } from "./environmentProps.js";
import {
  ROCK_SHARD_PALETTE,
  spawnEnergyBeam,
  spawnFlashDome,
  spawnRadialShardBurst,
  spawnRadialSmokeBurst,
  spawnRadialSparkBurst,
  spawnShockwaveRing,
  type VfxPrimitiveContext,
  type VfxSharedGeometries,
} from "./vfxPrimitives.js";
import {
  ProjectileRibbonTrail,
  createBombVisual,
  createDrillVisual,
  createDroneLockReticle,
  createGravityMineVisual,
  createMissileVisual,
  createOrbProjectileVisual,
  createScatterBombletsVisual,
  createScatterCanisterVisual,
  createShockMagnetVisual,
  createTacticalNukeVisual,
  emitDrillTrail,
  emitFuseTrail,
  emitMissileTrail,
  emitProjectileSparkTrail,
  type TrailEmitContext,
} from "./vfxProjectiles.js";
import {
  buildOrthonormalBasis,
  createBokehTexture,
  createScorchDecalTexture,
  createSmokeTexture,
  createSoftBeamFadeTexture,
  disposeMaterial,
  disposeObjectMaterialsOnly,
  disposeObjectTree,
  getSharedGlowTexture,
  isFiniteVec3,
  wrapCoord,
  type DynamicParticle,
  type InstancedParticlePool,
  type SpriteParticlePool,
} from "./vfxShared.js";
import {
  createEvoPodVisual,
  createGrappleTetherVisual,
  type DroneBeaconVisual,
  type EvoPodVisual,
  type GrappleTetherVisual,
} from "./vfxWorldObjects.js";

export interface ProjectileVisualOptions {
  readonly gadgetId?: GadgetId;
  readonly direction?: Vec3;
  readonly boring?: boolean;
  readonly targetPos?: Vec3 | null;
  readonly dtSec?: number;
}

export interface ScatterBombletPose {
  readonly position: Vec3;
  readonly spinPhase?: number;
}

export interface DroneBeaconInput {
  readonly id: string;
  readonly position: Vec3;
  readonly color: string;
  readonly isLocal: boolean;
  readonly isActiveTurn: boolean;
}

export interface VfxSystemOptions {
  readonly isSoftwareGl?: boolean;
}

export interface VelocitySparkBurstOptions {
  readonly colorHex?: number;
  readonly endColorHex?: number;
  readonly speedMin?: number;
  readonly speedRange?: number;
  readonly gravity?: number;
}

export interface BossStrikeVfxEvent {
  readonly origin?: Vec3;
  readonly target?: Vec3;
  readonly targets?: readonly Vec3[];
  readonly strikeKind?: "mortar" | "seismic" | "overdrive";
  readonly radius?: number;
  readonly colorHex?: number;
}

/** Vertex shader for expanding radial blast refraction shockwave rings. */
export const REFRACTION_SHOCKWAVE_VERTEX_SHADER = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/** Fragment shader rendering an annular chromatic shockwave distortion shimmer ring. */
export const REFRACTION_SHOCKWAVE_FRAGMENT_SHADER = `
uniform float uProgress;
uniform vec3 uColor;
uniform float uOpacity;
varying vec2 vUv;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;

  float ringCenter = mix(0.28, 0.86, uProgress);
  float ringWidth = mix(0.22, 0.08, uProgress);
  float dist = abs(r - ringCenter);
  float coreBand = 1.0 - smoothstep(0.0, ringWidth, dist);
  float chromaticOuter = 1.0 - smoothstep(0.0, ringWidth * 1.15, abs(r - (ringCenter + 0.045)));
  float chromaticInner = 1.0 - smoothstep(0.0, ringWidth * 1.15, abs(r - (ringCenter - 0.045)));

  float ripple = 0.78 + 0.22 * sin(atan(p.y, p.x) * 14.0 + uProgress * 9.0);
  vec3 tint = uColor * coreBand * 1.15
    + vec3(0.45, 0.90, 1.0) * chromaticOuter * 0.55
    + vec3(1.0, 0.78, 0.36) * chromaticInner * 0.55;
  float fade = (1.0 - uProgress) * (1.0 - uProgress * 0.4);
  float alpha = clamp((coreBand * 0.75 + (chromaticOuter + chromaticInner) * 0.32) * ripple * fade * uOpacity, 0.0, 1.0);
  if (alpha <= 0.005) discard;
  gl_FragColor = vec4(tint, alpha);
}
`;

/** Vertex shader for the sculpted 3D stylized mushroom cloud (animated turbulent billowing displacement). */
export const MUSHROOM_CLOUD_VERTEX_SHADER = `
uniform float uProgress;
uniform float uTime;
varying vec3 vNormal;
varying vec3 vLocalPos;
varying float vHeat;

void main() {
  vLocalPos = position;
  float waveA = sin(position.y * 5.2 - uTime * 4.4 + position.x * 3.1);
  float waveB = cos(position.z * 4.7 + uTime * 3.6 - position.y * 3.8);
  float billow = (waveA * 0.5 + waveB * 0.5) * (0.06 + uProgress * 0.14);
  vec3 displaced = position + normal * billow;
  vNormal = normalize(normalMatrix * normal);
  vHeat = clamp(1.0 - uProgress * 0.92 + (waveA * 0.12), 0.0, 1.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
}
`;

/** Fragment shader rendering an incandescent-to-sunlit-ash stylized 3D mushroom cloud with Fresnel rim glow. */
export const MUSHROOM_CLOUD_FRAGMENT_SHADER = `
uniform float uProgress;
uniform float uTime;
uniform vec3 uCoreColor;
uniform vec3 uSmokeColor;
uniform float uOpacity;
varying vec3 vNormal;
varying vec3 vLocalPos;
varying float vHeat;

void main() {
  vec3 n = normalize(vNormal);
  float upLight = clamp(n.y * 0.5 + 0.5, 0.0, 1.0);
  float fresnel = pow(max(1e-4, 1.0 - abs(n.z)), 1.9);
  float strata = 0.5 + 0.5 * sin(vLocalPos.y * 7.5 - uTime * 4.8 + vLocalPos.x * 3.4);
  float coolFactor = smoothstep(0.08, 0.82, uProgress);
  float emberMask = (1.0 - coolFactor) * (0.45 + 0.55 * strata);

  vec3 litSmoke = mix(uSmokeColor * 0.42, uSmokeColor * 1.08, smoothstep(0.12, 0.88, upLight));
  vec3 fieryCore = mix(uCoreColor, vec3(1.0, 0.96, 0.78), smoothstep(0.45, 0.95, vHeat * strata));
  vec3 col = mix(litSmoke, fieryCore, clamp(emberMask + fresnel * (1.0 - coolFactor) * 0.55, 0.0, 1.0));
  col += uCoreColor * fresnel * (1.0 - coolFactor * 0.75) * 0.38;

  float fadeIn = smoothstep(0.0, 0.09, uProgress);
  float fadeOut = 1.0 - smoothstep(0.68, 1.0, uProgress);
  float alpha = clamp(fadeIn * fadeOut * uOpacity, 0.0, 0.96);
  if (alpha <= 0.008) discard;
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const WORLD_SPAN_X = SDF_DIMS.nx * SDF_DIMS.voxelSize;
const WORLD_SPAN_Y = SDF_DIMS.ny * SDF_DIMS.voxelSize;
const WORLD_SPAN_Z = SDF_DIMS.nz * SDF_DIMS.voxelSize;
const POLLEN_MOTE_COUNT = 110;
const WIND_RIBBON_COUNT = 22;

const FORWARD_Z = new THREE.Vector3(0, 0, 1);
const UP_Y = new THREE.Vector3(0, 1, 0);
const GALE_SCATTER_CONE_TAN = Math.tan(Math.acos(GALE_SCATTER_CONE_MIN_DOT));
const GPS_LOCK_CYAN = new THREE.Color(0x38f5ff);
const GPS_LOCK_CRIMSON = new THREE.Color(0xff3b5c);
const DRONE_BEACON_GOLD_HEX = 0xfacc15;
const DRONE_BEACON_PILLAR_HEIGHT = 3.2;
const DRONE_BEACON_BASE_Y_OFFSET = 0.15;

interface WindRibbon {
  position: THREE.Vector3;
  speedFactor: number;
  phase: number;
}

interface CraterSmolder {
  x: number;
  y: number;
  z: number;
  radius: number;
  remainingSec: number;
  maxSec: number;
  emitCooldownSec: number;
  fiery: boolean;
}

interface ScorchDecalSlot {
  active: boolean;
  group: THREE.Group;
  sootMat: THREE.MeshBasicMaterial;
  emberMat: THREE.MeshBasicMaterial;
  emberAge: number;
  emberMaxAge: number;
}

interface RefractionRingSlot {
  active: boolean;
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
}

interface WaterCrownSlot {
  active: boolean;
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  age: number;
  maxAge: number;
  intensity: number;
}

interface BossMortarShellSlot {
  active: boolean;
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  origin: THREE.Vector3;
  target: THREE.Vector3;
  arcHeight: number;
  age: number;
  maxAge: number;
  radius: number;
  colorHex: number;
}

interface MushroomCloudSlot {
  active: boolean;
  group: THREE.Group;
  stemMesh: THREE.Mesh;
  capMesh: THREE.Mesh;
  torusSkirt: THREE.Mesh;
  wilsonRing: THREE.Mesh;
  baseDustRing: THREE.Mesh;
  cloudMat: THREE.ShaderMaterial;
  wilsonMat: THREE.MeshBasicMaterial;
  dustMat: THREE.MeshBasicMaterial;
  age: number;
  maxAge: number;
  baseScale: number;
}

const SCORCH_DECAL_POOL_CAPACITY_HW = 14;
const SCORCH_DECAL_POOL_CAPACITY_SW = 6;
const REFRACTION_POOL_CAPACITY_HW = 10;
const REFRACTION_POOL_CAPACITY_SW = 5;
const WATER_CROWN_POOL_CAPACITY = 6;
const BOSS_MORTAR_POOL_CAPACITY = 8;
const MUSHROOM_CLOUD_POOL_CAPACITY = 3;

/**
 * Stylized 3D VFX system for Critter Siege: pooled InstancedMesh jagged rock shards,
 * velocity-aligned glowing streak sparks, radial refraction shockwave distortion rings,
 * deterministic 45–90ms hit-stop freeze frames, additive billboard blast flashes & comet halos,
 * soft billowing smoke/steam plumes, pooled crater scorch decals, continuous tapered 3D
 * projectile ribbon trails, zero-allocation dynamic shockwave/dome/beam pool, dynamic blast
 * illumination lights, round bokeh pollen motes, parachuting Evo Pods, wind ribbons, and pings.
 */
export class VfxSystem {
  public readonly group: THREE.Group;

  private readonly particleGroup: THREE.Group;
  private readonly poolGroup: THREE.Group;
  private readonly scorchDecalGroup: THREE.Group;
  private readonly refractionRingGroup: THREE.Group;
  private readonly waterCrownGroup: THREE.Group;
  private readonly bossMortarGroup: THREE.Group;
  private readonly mushroomCloudGroup: THREE.Group;
  private readonly evoPodGroup: THREE.Group;
  private readonly windGroup: THREE.Group;
  private readonly pollenPoints: THREE.Points;
  private readonly pollenPhases: Float32Array;
  private readonly pollenSpeeds: Float32Array;
  private lastWind: Vec3 = { x: 1.0, y: 0, z: 0.4 };
  private lastRibbonWindX = Number.NaN;
  private lastRibbonWindY = Number.NaN;
  private lastRibbonWindZ = Number.NaN;
  private hitStopRemainingSec = 0;

  private readonly glowTexture: THREE.Texture;
  private readonly smokeTexture: THREE.Texture;
  private readonly bokehTexture: THREE.Texture;
  private readonly scorchDecalTexture: THREE.Texture;
  private readonly softBeamFadeTexture: THREE.Texture;
  private readonly scorchDecalGeo: THREE.CircleGeometry;
  private readonly scorchDecalSlots: ScorchDecalSlot[] = [];
  private scorchDecalCursor = 0;
  private readonly refractionRingGeo: THREE.PlaneGeometry;
  private readonly refractionSlots: RefractionRingSlot[] = [];
  private refractionCursor = 0;
  private readonly waterCrownGeo: THREE.LatheGeometry;
  private readonly waterCrownSlots: WaterCrownSlot[] = [];
  private waterCrownCursor = 0;
  private readonly bossMortarSlots: BossMortarShellSlot[] = [];
  private bossMortarCursor = 0;
  private readonly mushroomStemGeo: THREE.LatheGeometry;
  private readonly mushroomCapGeo: THREE.LatheGeometry;
  private readonly mushroomSkirtGeo: THREE.TorusGeometry;
  private readonly mushroomRingGeo: THREE.TorusGeometry;
  private readonly mushroomCloudSlots: MushroomCloudSlot[] = [];
  private mushroomCloudCursor = 0;
  private readonly sharedGeos: VfxSharedGeometries;

  private readonly dynamicPool: DynamicMeshFreePool;
  private readonly dodecaShardPool: InstancedParticlePool;
  private readonly tetraShardPool: InstancedParticlePool;
  private readonly sparkPool: InstancedParticlePool;
  private readonly dropletPool: InstancedParticlePool;
  private readonly glowSpritePool: SpriteParticlePool;
  private readonly smokeSpritePool: SpriteParticlePool;
  private readonly blastLight: ExplosionLightPool;
  private debrisMultiplier: number;

  private readonly windRibbonMaterial: THREE.MeshBasicMaterial;
  private readonly windRibbonInstanced: THREE.InstancedMesh;
  private readonly dummyObj = new THREE.Object3D();
  private readonly scratchColor = new THREE.Color();
  private readonly tempVec = new THREE.Vector3();
  private readonly tempDir = new THREE.Vector3();
  private readonly tempRight = new THREE.Vector3();
  private readonly tempUp = new THREE.Vector3();
  private readonly tempTarget = new THREE.Vector3();
  private readonly tempOrigin = new THREE.Vector3();
  private readonly tempForkEnd = new THREE.Vector3();
  private readonly tempQuat = new THREE.Quaternion();
  private readonly boltNodesScratch: THREE.Vector3[] = Array.from(
    { length: 10 },
    () => new THREE.Vector3(),
  );
  private readonly activeSyncIds = new Set<string>();

  private readonly particles: DynamicParticle[] = [];
  private readonly craterSmolders: CraterSmolder[] = [];
  private readonly evoPods = new Map<string, EvoPodVisual>();
  private readonly grappleTethers = new Map<string, GrappleTetherVisual>();
  private readonly windRibbons: WindRibbon[] = [];

  private readonly projectileRibbon: ProjectileRibbonTrail;
  private readonly projectileGroup: THREE.Group;
  private readonly projectileCoreMat: THREE.MeshStandardMaterial;
  private readonly projectileRingMat: THREE.MeshBasicMaterial;
  private readonly projectileHalo: THREE.Sprite;
  private readonly bombGroup: THREE.Group;
  private readonly bombFlameSprite: THREE.Sprite;
  private readonly bombFlameCoreSprite: THREE.Sprite;
  private readonly bombWickTipLocal = new THREE.Vector3(0.18, 0.45, 0.08);
  private readonly missileGroup: THREE.Group;
  private readonly missileThrusterSprite: THREE.Sprite;
  private readonly gpsLockBeam: THREE.Mesh;
  private readonly drillGroup: THREE.Group;
  private readonly drillSpinPivot: THREE.Group;
  private readonly drillThrusterSprite: THREE.Sprite;
  private readonly scatterCanisterGroup: THREE.Group;
  private readonly scatterFuseSprite: THREE.Sprite;
  private readonly scatterFuseCoreSprite: THREE.Sprite;
  private readonly scatterFuseTipLocal: THREE.Vector3;
  private readonly scatterBombletGroup: THREE.Group;
  private readonly scatterBomblets: THREE.Group[];
  private readonly scatterBombletLastPos: THREE.Vector3[];
  private readonly scatterBombletHasLastPos: boolean[];
  private readonly tacticalNukeGroup: THREE.Group;
  private readonly tacticalNukeCoreRing: THREE.Mesh;
  private readonly tacticalNukeThruster: THREE.Sprite;
  private readonly gravityMineGroup: THREE.Group;
  private readonly gravityMineRingA: THREE.Mesh;
  private readonly gravityMineRingB: THREE.Mesh;
  private readonly gravityMineHalo: THREE.Sprite;
  private readonly shockMagnetGroup: THREE.Group;
  private readonly shockMagnetArcRing: THREE.Mesh;
  private readonly shockMagnetHalo: THREE.Sprite;
  private readonly lastProjectilePosVec = new THREE.Vector3();
  private hasLastProjectilePos = false;
  private readonly lastProjectileDir = new THREE.Vector3(0, 1, 0);
  private trailEmitCounter = 0;
  private drillIsBoring = false;
  private bombRotatedThisTick = false;
  private bombFlameMult = 1.0;
  private bombSpinMult = 1.0;
  private scatterCanisterRotatedThisTick = false;
  private drillSpunThisTick = false;
  private flamePhase = 0;

  private readonly dronePingGroup: THREE.Group;
  private readonly droneOuterRing: THREE.Mesh;
  private readonly droneInnerRing: THREE.Mesh;
  private readonly droneLockReticleGroup: THREE.Group;
  private readonly droneLockInnerRing: THREE.Mesh;
  private readonly droneLockInnerMat: THREE.MeshBasicMaterial;
  private droneLockMode = false;
  private readonly droneBeaconGroup: THREE.Group;
  private readonly droneBeacons = new Map<string, DroneBeaconVisual>();

  private readonly primCtx: VfxPrimitiveContext;
  private readonly trailCtx: TrailEmitContext;

  private pseudoSeed = 1337;
  private worldSpanX = WORLD_SPAN_X;
  private worldSpanY = WORLD_SPAN_Y;
  private worldSpanZ = WORLD_SPAN_Z;

  public constructor(options?: VfxSystemOptions) {
    const isSoftwareGl = options?.isSoftwareGl === true;
    const instanceCap = isSoftwareGl
      ? INSTANCE_POOL_CAPACITY_SW
      : INSTANCE_POOL_CAPACITY_HW;
    const glowCap = isSoftwareGl
      ? GLOW_SPRITE_POOL_CAPACITY_SW
      : GLOW_SPRITE_POOL_CAPACITY_HW;
    const smokeCap = isSoftwareGl
      ? SMOKE_SPRITE_POOL_CAPACITY_SW
      : SMOKE_SPRITE_POOL_CAPACITY_HW;
    const scorchCap = isSoftwareGl
      ? SCORCH_DECAL_POOL_CAPACITY_SW
      : SCORCH_DECAL_POOL_CAPACITY_HW;
    const refractionCap = isSoftwareGl
      ? REFRACTION_POOL_CAPACITY_SW
      : REFRACTION_POOL_CAPACITY_HW;

    this.group = new THREE.Group();
    this.group.name = "vfx_system";

    this.particleGroup = new THREE.Group();
    this.particleGroup.name = "vfx_particles";
    this.group.add(this.particleGroup);

    this.poolGroup = new THREE.Group();
    this.poolGroup.name = "vfx_particle_pools";
    this.group.add(this.poolGroup);

    this.scorchDecalGroup = new THREE.Group();
    this.scorchDecalGroup.name = "vfx_scorch_decals";
    this.group.add(this.scorchDecalGroup);

    this.refractionRingGroup = new THREE.Group();
    this.refractionRingGroup.name = "vfx_refraction_rings";
    this.group.add(this.refractionRingGroup);

    this.waterCrownGroup = new THREE.Group();
    this.waterCrownGroup.name = "vfx_water_crowns";
    this.group.add(this.waterCrownGroup);

    this.bossMortarGroup = new THREE.Group();
    this.bossMortarGroup.name = "vfx_boss_mortars";
    this.group.add(this.bossMortarGroup);

    this.mushroomCloudGroup = new THREE.Group();
    this.mushroomCloudGroup.name = "vfx_mushroom_clouds";
    this.group.add(this.mushroomCloudGroup);

    this.evoPodGroup = new THREE.Group();
    this.evoPodGroup.name = "vfx_evo_pods";
    this.group.add(this.evoPodGroup);

    this.windGroup = new THREE.Group();
    this.windGroup.name = "vfx_wind_ribbons";
    this.group.add(this.windGroup);

    this.glowTexture = getSharedGlowTexture();
    this.smokeTexture = createSmokeTexture();
    this.bokehTexture = createBokehTexture();
    this.scorchDecalTexture = createScorchDecalTexture();
    this.softBeamFadeTexture = createSoftBeamFadeTexture();

    this.refractionRingGeo = new THREE.PlaneGeometry(2.0, 2.0, 1, 1);
    for (let i = 0; i < refractionCap; i++) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: REFRACTION_SHOCKWAVE_VERTEX_SHADER,
        fragmentShader: REFRACTION_SHOCKWAVE_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: {
          uProgress: { value: 0 },
          uColor: { value: new THREE.Color(0xffb84d) },
          uOpacity: { value: 0.85 },
        },
      });
      const mesh = new THREE.Mesh(this.refractionRingGeo, mat);
      mesh.name = `vfx_refraction_ring_${i}`;
      mesh.rotation.x = -Math.PI * 0.5;
      mesh.visible = false;
      mesh.renderOrder = 3;
      this.refractionRingGroup.add(mesh);
      this.refractionSlots.push({
        active: false,
        mesh,
        material: mat,
        age: 0,
        maxAge: 0.42,
        startScale: 0.5,
        endScale: 4.0,
      });
    }

    this.scorchDecalGeo = new THREE.CircleGeometry(1.0, 22);
    for (let i = 0; i < scorchCap; i++) {
      const decalGroup = new THREE.Group();
      decalGroup.name = `vfx_scorch_decal_${i}`;
      decalGroup.visible = false;

      // Subtle terrain-hugging ember/soot glow (permanent char now lives on SDF vertices!)
      const sootMat = new THREE.MeshBasicMaterial({
        map: this.scorchDecalTexture,
        color: 0xffffff,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
      });
      const sootMesh = new THREE.Mesh(this.scorchDecalGeo, sootMat);
      sootMesh.rotation.x = -Math.PI * 0.5;
      sootMesh.renderOrder = 1;

      const emberMat = new THREE.MeshBasicMaterial({
        map: this.glowTexture,
        color: 0xff6b1a,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -5,
      });
      const emberMesh = new THREE.Mesh(this.scorchDecalGeo, emberMat);
      emberMesh.rotation.x = -Math.PI * 0.5;
      emberMesh.position.y = 0.015;
      emberMesh.scale.setScalar(0.68);
      emberMesh.renderOrder = 2;

      decalGroup.add(sootMesh, emberMesh);
      this.scorchDecalGroup.add(decalGroup);
      this.scorchDecalSlots.push({
        active: false,
        group: decalGroup,
        sootMat,
        emberMat,
        emberAge: 0,
        emberMaxAge: 4.5,
      });
    }

    // Flared 3D sculpted water-crown / column mesh for ocean splashes
    const crownProfile = [
      new THREE.Vector2(0.18, 0.0),
      new THREE.Vector2(0.32, 0.14),
      new THREE.Vector2(0.46, 0.44),
      new THREE.Vector2(0.64, 0.84),
      new THREE.Vector2(0.84, 1.15),
    ];
    this.waterCrownGeo = new THREE.LatheGeometry(crownProfile, 16);
    for (let i = 0; i < WATER_CROWN_POOL_CAPACITY; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x9ef6ff,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.waterCrownGeo, mat);
      mesh.name = `vfx_water_crown_${i}`;
      mesh.visible = false;
      this.waterCrownGroup.add(mesh);
      this.waterCrownSlots.push({
        active: false,
        mesh,
        material: mat,
        age: 0,
        maxAge: 0.48,
        intensity: 1,
      });
    }

    // Zero-GC pooled sculpted 3D Mushroom Cloud assemblies for Tactical Nuke & Acorn Nuke
    this.mushroomStemGeo = new THREE.LatheGeometry(
      [
        new THREE.Vector2(0.01, 0.0),
        new THREE.Vector2(1.05, 0.05),
        new THREE.Vector2(0.62, 0.55),
        new THREE.Vector2(0.42, 1.55),
        new THREE.Vector2(0.48, 2.55),
        new THREE.Vector2(0.76, 3.25),
        new THREE.Vector2(0.01, 3.35),
      ],
      18,
    );
    this.mushroomCapGeo = new THREE.LatheGeometry(
      [
        new THREE.Vector2(0.01, 0.0),
        new THREE.Vector2(1.25, 0.02),
        new THREE.Vector2(1.88, 0.34),
        new THREE.Vector2(2.05, 0.78),
        new THREE.Vector2(1.78, 1.24),
        new THREE.Vector2(1.18, 1.58),
        new THREE.Vector2(0.45, 1.72),
        new THREE.Vector2(0.01, 1.75),
      ],
      20,
    );
    this.mushroomSkirtGeo = new THREE.TorusGeometry(1.48, 0.44, 10, 22);
    this.mushroomSkirtGeo.rotateX(Math.PI * 0.5);
    this.mushroomRingGeo = new THREE.TorusGeometry(1.15, 0.09, 8, 28);
    this.mushroomRingGeo.rotateX(Math.PI * 0.5);

    for (let i = 0; i < MUSHROOM_CLOUD_POOL_CAPACITY; i++) {
      const mGroup = new THREE.Group();
      mGroup.name = `vfx_mushroom_cloud_${i}`;
      mGroup.visible = false;

      const cloudMat = new THREE.ShaderMaterial({
        vertexShader: MUSHROOM_CLOUD_VERTEX_SHADER,
        fragmentShader: MUSHROOM_CLOUD_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: {
          uProgress: { value: 0 },
          uTime: { value: 0 },
          uCoreColor: { value: new THREE.Color(0xff7b1a) },
          uSmokeColor: { value: new THREE.Color(0xd6cfc7) },
          uOpacity: { value: 0.92 },
        },
      });
      cloudMat.userData.excludeFromGtao = true;

      const stemMesh = new THREE.Mesh(this.mushroomStemGeo, cloudMat);
      stemMesh.name = `mushroom_stem_${i}`;
      const capMesh = new THREE.Mesh(this.mushroomCapGeo, cloudMat);
      capMesh.name = `mushroom_cap_${i}`;
      capMesh.position.y = 2.95;
      const torusSkirt = new THREE.Mesh(this.mushroomSkirtGeo, cloudMat);
      torusSkirt.name = `mushroom_skirt_${i}`;
      torusSkirt.position.y = 2.95;

      const wilsonMat = new THREE.MeshBasicMaterial({
        color: 0xfef9e7,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      wilsonMat.userData.excludeFromGtao = true;
      const wilsonRing = new THREE.Mesh(this.mushroomRingGeo, wilsonMat);
      wilsonRing.name = `mushroom_wilson_ring_${i}`;
      wilsonRing.position.y = 2.25;

      const dustMat = new THREE.MeshBasicMaterial({
        color: 0xe7d8c5,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      dustMat.userData.excludeFromGtao = true;
      const baseDustRing = new THREE.Mesh(this.mushroomRingGeo, dustMat);
      baseDustRing.name = `mushroom_base_dust_${i}`;
      baseDustRing.position.y = 0.2;

      mGroup.add(stemMesh, capMesh, torusSkirt, wilsonRing, baseDustRing);
      this.mushroomCloudGroup.add(mGroup);
      this.mushroomCloudSlots.push({
        active: false,
        group: mGroup,
        stemMesh,
        capMesh,
        torusSkirt,
        wilsonRing,
        baseDustRing,
        cloudMat,
        wilsonMat,
        dustMat,
        age: 0,
        maxAge: 2.85,
        baseScale: 1.0,
      });
    }

    const ribbonGeo = new THREE.CylinderGeometry(0.02, 0.062, 4.6, 6, 1, true);
    ribbonGeo.rotateX(Math.PI * 0.5);
    const hookCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.06, 0.06),
      new THREE.Vector3(0, 0.14, 0.21),
      new THREE.Vector3(0, -0.02, 0.29),
      new THREE.Vector3(0, -0.15, 0.21),
    ]);

    this.sharedGeos = {
      shardDodeca: new THREE.DodecahedronGeometry(0.18, 0),
      shardTetra: new THREE.TetrahedronGeometry(0.18, 0),
      droplet: new THREE.SphereGeometry(0.11, 8, 6),
      flashSphere: new THREE.SphereGeometry(0.5, 16, 12),
      shockRing: new THREE.TorusGeometry(0.5, 0.06, 8, 28),
      spark: new THREE.OctahedronGeometry(0.085, 0),
      ribbon: ribbonGeo,
      grappleBeam: new THREE.CylinderGeometry(0.06, 0.06, 1.0, 8, 1, false),
      energyBeam: new THREE.CylinderGeometry(0.12, 0.12, 1.0, 8, 1, false),
      hookCollar: new THREE.CylinderGeometry(0.105, 0.082, 0.22, 10),
      hookShankRing: new THREE.TorusGeometry(0.082, 0.022, 6, 14),
      hookProngCurve: new THREE.TubeGeometry(hookCurve, 12, 0.024, 6, false),
      hookProngTip: new THREE.ConeGeometry(0.032, 0.13, 8),
      droneBeaconPillar: new THREE.CylinderGeometry(
        0.04,
        0.24,
        DRONE_BEACON_PILLAR_HEIGHT,
        12,
        1,
        true,
      ),
    };

    this.dynamicPool = new DynamicMeshFreePool(isSoftwareGl ? 18 : 42);

    const shardMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.85,
      metalness: 0.0,
      flatShading: true,
    });
    this.dodecaShardPool = createInstancedPool(
      this.sharedGeos.shardDodeca,
      shardMat,
      instanceCap,
      "vfx_pool_dodeca_shards",
      true,
    );
    this.tetraShardPool = createInstancedPool(
      this.sharedGeos.shardTetra,
      shardMat,
      instanceCap,
      "vfx_pool_tetra_shards",
      true,
    );

    const sparkMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.sparkPool = createInstancedPool(
      this.sharedGeos.spark,
      sparkMat,
      instanceCap,
      "vfx_pool_sparks",
      false,
    );

    const dropletMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.16,
      metalness: 0.0,
    });
    this.dropletPool = createInstancedPool(
      this.sharedGeos.droplet,
      dropletMat,
      instanceCap,
      "vfx_pool_droplets",
      false,
    );

    for (let i = 0; i < BOSS_MORTAR_POOL_CAPACITY; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xff6b1a,
        transparent: true,
        opacity: 0.95,
      });
      const mesh = new THREE.Mesh(this.sharedGeos.flashSphere, mat);
      mesh.name = `vfx_boss_mortar_shell_${i}`;
      mesh.visible = false;
      this.bossMortarGroup.add(mesh);
      this.bossMortarSlots.push({
        active: false,
        mesh,
        material: mat,
        origin: new THREE.Vector3(),
        target: new THREE.Vector3(),
        arcHeight: 8,
        age: 0,
        maxAge: 0.55,
        radius: 2.6,
        colorHex: 0xff5a1f,
      });
    }

    this.poolGroup.add(
      this.dodecaShardPool.mesh,
      this.tetraShardPool.mesh,
      this.sparkPool.mesh,
      this.dropletPool.mesh,
    );

    this.glowSpritePool = createSpritePool(
      this.glowTexture,
      glowCap,
      true,
      this.poolGroup,
    );
    this.smokeSpritePool = createSpritePool(
      this.smokeTexture,
      smokeCap,
      false,
      this.poolGroup,
    );

    this.blastLight = new ExplosionLightPool(isSoftwareGl ? 1 : 3);
    this.debrisMultiplier = isSoftwareGl ? 0.5 : 1.0;
    this.group.add(this.blastLight.group);

    this.projectileRibbon = new ProjectileRibbonTrail(isSoftwareGl ? 16 : 28);
    this.group.add(this.projectileRibbon.mesh);

    const randBound = (): number => this.nextRand();
    this.primCtx = {
      particleGroup: this.particleGroup,
      particles: this.particles,
      dynamicPool: this.dynamicPool,
      sharedGeos: this.sharedGeos,
      dodecaShardPool: this.dodecaShardPool,
      tetraShardPool: this.tetraShardPool,
      sparkPool: this.sparkPool,
      dropletPool: this.dropletPool,
      glowSpritePool: this.glowSpritePool,
      smokeSpritePool: this.smokeSpritePool,
      blastLight: this.blastLight,
      dummyObj: this.dummyObj,
      scratchColor: this.scratchColor,
      tempVec: this.tempVec,
      tempDir: this.tempDir,
      tempQuat: this.tempQuat,
      nextRand: randBound,
    };
    this.trailCtx = {
      sparkPool: this.sparkPool,
      glowSpritePool: this.glowSpritePool,
      smokeSpritePool: this.smokeSpritePool,
      dummyObj: this.dummyObj,
      scratchColor: this.scratchColor,
      nextRand: randBound,
    };

    // Batched translucent warm-tinted wind-stream ribbons (1 InstancedMesh)
    this.windRibbonMaterial = new THREE.MeshBasicMaterial({
      color: 0xfff5e4,
      transparent: true,
      opacity: 0.1,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.windRibbonInstanced = new THREE.InstancedMesh(
      this.sharedGeos.ribbon,
      this.windRibbonMaterial,
      WIND_RIBBON_COUNT,
    );
    this.windRibbonInstanced.name = "vfx_wind_ribbons_instanced";
    this.windRibbonInstanced.frustumCulled = false;
    this.windGroup.add(this.windRibbonInstanced);

    for (let i = 0; i < WIND_RIBBON_COUNT; i++) {
      const pos = new THREE.Vector3(
        2 + this.nextRand() * (WORLD_SPAN_X - 4),
        Math.max(5.5, WORLD_SPAN_Y * 0.26) + this.nextRand() * (WORLD_SPAN_Y * 0.56),
        2 + this.nextRand() * (WORLD_SPAN_Z - 4),
      );
      this.windRibbons.push({
        position: pos,
        speedFactor: 0.75 + this.nextRand() * 0.55,
        phase: this.nextRand() * Math.PI * 2,
      });
      this.dummyObj.position.copy(pos);
      this.dummyObj.quaternion.identity();
      this.dummyObj.scale.set(1, 1, 1);
      this.dummyObj.updateMatrix();
      this.windRibbonInstanced.setMatrixAt(i, this.dummyObj.matrix);
    }
    this.windRibbonInstanced.instanceMatrix.needsUpdate = true;

    // Drifting golden sunlit ambient pollen motes (frustumCulled=false for Grand maps)
    const pollenPositions = new Float32Array(POLLEN_MOTE_COUNT * 3);
    const pollenColors = new Float32Array(POLLEN_MOTE_COUNT * 3);
    this.pollenPhases = new Float32Array(POLLEN_MOTE_COUNT);
    this.pollenSpeeds = new Float32Array(POLLEN_MOTE_COUNT);

    for (let i = 0; i < POLLEN_MOTE_COUNT; i++) {
      pollenPositions[i * 3] = 4 + this.nextRand() * (WORLD_SPAN_X - 8);
      pollenPositions[i * 3 + 1] = 2.5 + this.nextRand() * (WORLD_SPAN_Y * 0.4 - 2.5);
      pollenPositions[i * 3 + 2] = 4 + this.nextRand() * (WORLD_SPAN_Z - 8);

      const warmMix = this.nextRand();
      pollenColors[i * 3] = 1.0;
      pollenColors[i * 3 + 1] = 0.91 + warmMix * 0.04;
      pollenColors[i * 3 + 2] = 0.69 + warmMix * 0.08;

      this.pollenPhases[i] = this.nextRand() * Math.PI * 2;
      this.pollenSpeeds[i] = 0.35 + this.nextRand() * 0.55;
    }

    const pollenGeo = new THREE.BufferGeometry();
    pollenGeo.setAttribute("position", new THREE.BufferAttribute(pollenPositions, 3));
    pollenGeo.setAttribute("color", new THREE.BufferAttribute(pollenColors, 3));
    pollenGeo.computeBoundingSphere();
    const pollenMat = new THREE.PointsMaterial({
      color: 0xffe8b0,
      size: 0.14,
      map: this.glowTexture,
      alphaTest: 0.01,
      vertexColors: true,
      transparent: true,
      opacity: 0.15,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.pollenPoints = new THREE.Points(pollenGeo, pollenMat);
    this.pollenPoints.name = "vfx_pollen_motes";
    this.pollenPoints.frustumCulled = false;
    this.group.add(this.pollenPoints);

    // Projectile visuals
    const orbBuilt = createOrbProjectileVisual(this.glowTexture);
    this.projectileGroup = orbBuilt.group;
    this.projectileCoreMat = orbBuilt.coreMat;
    this.projectileRingMat = orbBuilt.ringMat;
    this.projectileHalo = orbBuilt.halo;
    this.group.add(this.projectileGroup);

    const bombBuilt = createBombVisual(this.glowTexture, this.bombWickTipLocal);
    this.bombGroup = bombBuilt.group;
    this.bombFlameSprite = bombBuilt.flameSprite;
    this.bombFlameCoreSprite = bombBuilt.flameCoreSprite;
    this.bombGroup.visible = false;
    this.group.add(this.bombGroup);

    const missileBuilt = createMissileVisual(this.glowTexture);
    this.missileGroup = missileBuilt.group;
    this.missileThrusterSprite = missileBuilt.thrusterSprite;
    this.missileGroup.visible = false;
    this.group.add(this.missileGroup);

    this.gpsLockBeam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.028, 0.028, 1.0, 8, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x38f5ff,
        transparent: true,
        opacity: 0.36,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    this.gpsLockBeam.name = "vfx_gps_lock_beam";
    this.gpsLockBeam.visible = false;
    this.group.add(this.gpsLockBeam);

    const drillBuilt = createDrillVisual(this.glowTexture);
    this.drillGroup = drillBuilt.group;
    this.drillSpinPivot = drillBuilt.spinPivot;
    this.drillThrusterSprite = drillBuilt.thrusterSprite;
    this.drillGroup.visible = false;
    this.group.add(this.drillGroup);

    const scatterBuilt = createScatterCanisterVisual(this.glowTexture);
    this.scatterCanisterGroup = scatterBuilt.group;
    this.scatterFuseSprite = scatterBuilt.flameSprite;
    this.scatterFuseCoreSprite = scatterBuilt.flameCoreSprite;
    this.scatterFuseTipLocal = scatterBuilt.fuseTipLocal;
    this.scatterCanisterGroup.visible = false;
    this.group.add(this.scatterCanisterGroup);

    const bombletsBuilt = createScatterBombletsVisual(this.glowTexture);
    this.scatterBombletGroup = bombletsBuilt.group;
    this.scatterBomblets = bombletsBuilt.bomblets;
    this.scatterBombletLastPos = bombletsBuilt.bomblets.map(() => new THREE.Vector3());
    this.scatterBombletHasLastPos = bombletsBuilt.bomblets.map(() => false);
    this.group.add(this.scatterBombletGroup);

    const tacNukeBuilt = createTacticalNukeVisual(this.glowTexture);
    this.tacticalNukeGroup = tacNukeBuilt.group;
    this.tacticalNukeCoreRing = tacNukeBuilt.coreRing;
    this.tacticalNukeThruster = tacNukeBuilt.thrusterSprite;
    this.tacticalNukeGroup.visible = false;
    this.group.add(this.tacticalNukeGroup);

    const gravBuilt = createGravityMineVisual(this.glowTexture);
    this.gravityMineGroup = gravBuilt.group;
    this.gravityMineRingA = gravBuilt.ringA;
    this.gravityMineRingB = gravBuilt.ringB;
    this.gravityMineHalo = gravBuilt.halo;
    this.gravityMineGroup.visible = false;
    this.group.add(this.gravityMineGroup);

    const magnetBuilt = createShockMagnetVisual(this.glowTexture);
    this.shockMagnetGroup = magnetBuilt.group;
    this.shockMagnetArcRing = magnetBuilt.arcRing;
    this.shockMagnetHalo = magnetBuilt.halo;
    this.shockMagnetGroup.visible = false;
    this.group.add(this.shockMagnetGroup);

    // Drone ping + GPS target-lock crosshair reticle
    this.dronePingGroup = new THREE.Group();
    this.dronePingGroup.name = "vfx_drone_ping";
    this.dronePingGroup.visible = false;

    this.droneOuterRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.95, 0.05, 8, 32),
      new THREE.MeshBasicMaterial({
        color: 0x38f5ff,
        transparent: true,
        opacity: 0.88,
        depthWrite: false,
      }),
    );
    this.droneOuterRing.rotation.x = Math.PI * 0.5;
    this.droneOuterRing.position.y = 0.08;

    this.droneInnerRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.42, 0.04, 8, 24),
      new THREE.MeshBasicMaterial({
        color: 0xb8fcff,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
      }),
    );
    this.droneInnerRing.rotation.x = Math.PI * 0.5;
    this.droneInnerRing.position.y = 0.1;

    const pingBeam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.12, 3.2, 10, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x38f5ff,
        transparent: true,
        opacity: 0.32,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    pingBeam.position.y = 1.65;

    const reticleBuilt = createDroneLockReticle();
    this.droneLockReticleGroup = reticleBuilt.group;
    this.droneLockInnerRing = reticleBuilt.innerRing;
    this.droneLockInnerMat = reticleBuilt.innerMat;
    this.droneLockReticleGroup.visible = false;

    this.dronePingGroup.add(
      this.droneOuterRing,
      this.droneInnerRing,
      pingBeam,
      this.droneLockReticleGroup,
    );
    this.group.add(this.dronePingGroup);

    this.droneBeaconGroup = new THREE.Group();
    this.droneBeaconGroup.name = "vfx_drone_player_beacons";
    this.droneBeaconGroup.visible = false;
    this.group.add(this.droneBeaconGroup);
  }

  /** Configure the active dynamic PointLight pool budget (clamped to 1..4). */
  public setMaxExplosionLights(count: number): void {
    this.blastLight.setMaxLights(count);
  }

  /** Return the currently configured concurrent dynamic blast light budget. */
  public getMaxExplosionLights(): number {
    return this.blastLight.getMaxLights();
  }

  /** Return how many dynamic blast PointLights are currently illuminated. */
  public getActiveExplosionLightCount(): number {
    return this.blastLight.getActiveLightCount();
  }

  /** Scale procedural debris shard/collapse counts (clamped to 0.25..2.0). */
  public setDebrisMultiplier(mult: number): void {
    if (!Number.isFinite(mult)) {
      return;
    }
    this.debrisMultiplier = Math.max(0.25, Math.min(2.0, mult));
  }

  /** Return the current debris particle multiplier. */
  public getDebrisMultiplier(): number {
    return this.debrisMultiplier;
  }

  /**
   * Trigger a deterministic 45–90 ms hit-stop freeze-frame holding transient VFX simulation
   * (used on direct hits, sweet-spot launches, bridge collapses, boss turret breaks, and KOs).
   */
  public triggerHitStop(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs <= 0) {
      return;
    }
    const clampedSec = Math.max(45, Math.min(90, durationMs)) / 1000;
    this.hitStopRemainingSec = Math.max(this.hitStopRemainingSec, clampedSec);
  }

  /** Return true while a hit-stop freeze-frame is currently pausing VFX playback. */
  public isHitStopActive(): boolean {
    return this.hitStopRemainingSec > 0;
  }

  /** Return remaining hit-stop freeze duration in milliseconds (0 when inactive). */
  public getHitStopRemainingMs(): number {
    return Math.round(this.hitStopRemainingSec * 1000);
  }

  /** Spawn a pooled expanding radial shockwave refraction distortion ring at `position`. */
  public spawnRefractionShockwave(
    position: Vec3,
    radius: number,
    colorHex = 0xffb84d,
  ): void {
    if (!isFiniteVec3(position) || this.refractionSlots.length === 0) {
      return;
    }
    const safeRadius = Number.isFinite(radius)
      ? Math.max(0.8, Math.min(12.0, radius))
      : 2.0;
    const slot =
      this.refractionSlots[this.refractionCursor % this.refractionSlots.length];
    this.refractionCursor =
      (this.refractionCursor + 1) % this.refractionSlots.length;
    if (!slot) {
      return;
    }

    slot.active = true;
    slot.age = 0;
    slot.maxAge = Math.min(0.55, 0.34 + safeRadius * 0.035);
    slot.startScale = safeRadius * 0.36;
    slot.endScale = safeRadius * 2.45;
    slot.mesh.visible = true;
    slot.mesh.position.set(position.x, position.y + 0.14, position.z);
    slot.mesh.scale.setScalar(slot.startScale);

    const progU = slot.material.uniforms.uProgress;
    if (progU) progU.value = 0;
    const colU = slot.material.uniforms.uColor;
    if (colU && colU.value instanceof THREE.Color) {
      colU.value.setHex(colorHex);
    }
    const opU = slot.material.uniforms.uOpacity;
    if (opU) opU.value = 0.88;
  }

  /** Return count of currently expanding radial shockwave refraction distortion rings. */
  public getActiveRefractionShockwaveCount(): number {
    let count = 0;
    for (const slot of this.refractionSlots) {
      if (slot.active) count += 1;
    }
    return count;
  }

  /**
   * Emit a pooled burst of high-speed velocity-stretched glowing needle-streak sparks
   * (white-hot -> amber -> ember cooling) aligned dynamically along each spark's flight vector.
   */
  public spawnVelocitySparkBurst(
    position: Vec3,
    count = 16,
    options?: VelocitySparkBurstOptions,
  ): void {
    if (!isFiniteVec3(position)) {
      return;
    }
    const safeCount = Math.max(
      4,
      Math.round(
        Math.min(48, Math.max(1, Number.isFinite(count) ? count : 16)) *
          this.debrisMultiplier,
      ),
    );
    const baseColor = options?.colorHex ?? 0xfff6cc;
    const endColor = options?.endColorHex ?? 0xb91c1c;
    spawnRadialSparkBurst(this.primCtx, {
      x: position.x,
      y: position.y + 0.18,
      z: position.z,
      count: safeCount,
      offsetR: 0.14,
      angleJitter: 0.48,
      speedMin: options?.speedMin ?? 6.5,
      speedRange: options?.speedRange ?? 8.5,
      vyMin: 2.8,
      vyRange: 5.5,
      elevMin: 0.15,
      elevRange: 0.95,
      gravity: options?.gravity ?? 15.0,
      drag: 1.45,
      maxAgeMin: 0.28,
      maxAgeRange: 0.34,
      startScale: 1.15,
      endScale: 0.1,
      scaleVec: [0.52, 1.85, 0.52],
      alignToVelocity: true,
      colorAt: (i) =>
        i % 3 === 0 ? 0xffffff : i % 2 === 0 ? baseColor : 0xffa726,
      endColorAt: () => endColor,
    });
  }

  /** Return count of currently active velocity-stretched sparks in the instanced spark pool. */
  public getActiveSparkCount(): number {
    return countActivePoolSlots(this.sparkPool);
  }

  /**
   * Spawn physical collapse debris (tumbling wooden timbers, foliage clusters, fractured
   * masonry stones, and dust bursts) for scenery props undermined by terrain carving.
   */
  public spawnPropCollapseDebris(collapsed: readonly CollapsedPropInfo[]): void {
    if (collapsed.length === 0) {
      return;
    }
    const mult = this.debrisMultiplier;
    const maxProps = Math.max(1, Math.min(12, Math.round(10 * mult)));
    const limit = Math.min(collapsed.length, maxProps);

    const timberPalette: readonly number[] = [0x8c5935, 0x6e4226, 0xa66e43, 0x5c3720];
    const roofPalette: readonly number[] = [0x9b3c2d, 0xb85239, 0x823023];
    const masonryPalette: readonly number[] = [0xd6cbb8, 0xb5ab9a, 0x8e877e, 0x706c66];

    for (let pIdx = 0; pIdx < limit; pIdx++) {
      const prop = collapsed[pIdx];
      if (!prop || !isFiniteVec3(prop.position)) {
        continue;
      }
      const s =
        Number.isFinite(prop.scale) && prop.scale > 0
          ? Math.min(2.2, Math.max(0.45, prop.scale))
          : 1.0;
      const basePos = prop.position;
      const propColor = Number.isFinite(prop.color) ? prop.color : 0x88aa66;

      if (prop.kind === "tree") {
        const timberCount = Math.max(2, Math.round(5 * mult));
        spawnRadialShardBurst(this.primCtx, {
          x: basePos.x,
          y: basePos.y + 0.9 * s,
          z: basePos.z,
          count: timberCount,
          offsetR: 0.25 * s,
          yJitter: 0.7 * s,
          elevMin: 0.35,
          elevRange: 0.75,
          speedMin: 2.2,
          speedRange: 3.4,
          vyBoost: 1.6,
          spinRange: 10,
          gravity: 16.5,
          maxAgeMin: 0.95,
          maxAgeRange: 0.5,
          startScale: 1.0 * s,
          endScale: 0.22 * s,
          sxMin: 0.35,
          sxRange: 0.22,
          syMin: 1.45,
          syRange: 0.75,
          szMin: 0.35,
          szRange: 0.22,
          poolAt: () => this.dodecaShardPool,
          colorAt: (i) => timberPalette[i % timberPalette.length] ?? 0x8c5935,
        });

        const leafCount = Math.max(3, Math.round(8 * mult));
        spawnRadialShardBurst(this.primCtx, {
          x: basePos.x,
          y: basePos.y + 1.85 * s,
          z: basePos.z,
          count: leafCount,
          offsetR: 0.45 * s,
          yJitter: 0.85 * s,
          elevMin: 0.15,
          elevRange: 0.85,
          speedMin: 1.8,
          speedRange: 3.6,
          vyBoost: 1.2,
          spinRange: 14,
          gravity: 8.5,
          maxAgeMin: 1.0,
          maxAgeRange: 0.65,
          startScale: 1.15 * s,
          endScale: 0.18 * s,
          sxMin: 0.7,
          sxRange: 0.55,
          syMin: 0.45,
          syRange: 0.35,
          szMin: 0.7,
          szRange: 0.55,
          poolAt: () => this.tetraShardPool,
          colorAt: (i) => (i % 3 === 0 ? 0x6ab458 : propColor),
        });

        spawnRadialSmokeBurst(this.primCtx, {
          x: basePos.x,
          y: basePos.y + 0.5 * s,
          z: basePos.z,
          count: Math.max(1, Math.round(3 * mult)),
          spreadMin: 0.2,
          spreadRange: 0.45 * s,
          yJitter: 0.4,
          horizSpeedMin: 0.5,
          horizSpeedRange: 0.8,
          vyMin: 0.8,
          vyRange: 0.9,
          gravity: -0.25,
          maxAgeMin: 0.7,
          maxAgeRange: 0.35,
          startScale: 0.65 * s,
          endScale: 1.9 * s,
          baseOpacity: 0.4,
          rotSpeedRange: 1.0,
          colorAt: () => 0xcbbda8,
        });
      } else if (prop.kind === "watchtower") {
        const beamCount = Math.max(4, Math.round(9 * mult));
        spawnRadialShardBurst(this.primCtx, {
          x: basePos.x,
          y: basePos.y + 1.3 * s,
          z: basePos.z,
          count: beamCount,
          offsetR: 0.45 * s,
          yJitter: 1.2 * s,
          elevMin: 0.28,
          elevRange: 0.8,
          speedMin: 2.6,
          speedRange: 4.2,
          vyBoost: 2.0,
          spinRange: 12,
          gravity: 17.5,
          maxAgeMin: 1.05,
          maxAgeRange: 0.55,
          startScale: 1.15 * s,
          endScale: 0.24 * s,
          sxMin: 0.38,
          sxRange: 0.24,
          syMin: 1.65,
          syRange: 0.95,
          szMin: 0.38,
          szRange: 0.24,
          poolAt: (i) => (i % 4 === 0 ? this.tetraShardPool : this.dodecaShardPool),
          colorAt: (i) =>
            i % 3 === 0
              ? (roofPalette[i % roofPalette.length] ?? 0x9b3c2d)
              : (timberPalette[i % timberPalette.length] ?? 0x8c5935),
        });

        spawnRadialSmokeBurst(this.primCtx, {
          x: basePos.x,
          y: basePos.y + 0.7 * s,
          z: basePos.z,
          count: Math.max(2, Math.round(5 * mult)),
          spreadMin: 0.3,
          spreadRange: 0.65 * s,
          yJitter: 0.6,
          horizSpeedMin: 0.7,
          horizSpeedRange: 1.1,
          vyMin: 1.0,
          vyRange: 1.2,
          gravity: -0.35,
          maxAgeMin: 0.85,
          maxAgeRange: 0.45,
          startScale: 0.85 * s,
          endScale: 2.6 * s,
          baseOpacity: 0.48,
          rotSpeedRange: 1.2,
          colorAt: (i) => (i % 2 === 0 ? 0xd8cab6 : 0xb5a694),
        });
      } else if (prop.kind === "ruin_arch" || prop.kind === "boulder") {
        const isArch = prop.kind === "ruin_arch";
        const stoneCount = Math.max(3, Math.round((isArch ? 10 : 6) * mult));
        spawnRadialShardBurst(this.primCtx, {
          x: basePos.x,
          y: basePos.y + (isArch ? 1.15 : 0.42) * s,
          z: basePos.z,
          count: stoneCount,
          offsetR: (isArch ? 0.55 : 0.3) * s,
          yJitter: (isArch ? 1.1 : 0.35) * s,
          elevMin: 0.25,
          elevRange: 0.8,
          speedMin: 2.2,
          speedRange: 4.0,
          vyBoost: isArch ? 1.8 : 1.3,
          spinRange: 11,
          gravity: 19.0,
          maxAgeMin: 0.9,
          maxAgeRange: 0.5,
          startScale: (isArch ? 1.18 : 0.92) * s,
          endScale: 0.2 * s,
          sxMin: 0.65,
          sxRange: 0.65,
          syMin: 0.55,
          syRange: 0.55,
          szMin: 0.65,
          szRange: 0.65,
          poolAt: (i) => (i % 3 === 0 ? this.tetraShardPool : this.dodecaShardPool),
          colorAt: (i) =>
            i % 2 === 0
              ? propColor
              : (masonryPalette[i % masonryPalette.length] ?? 0xb5ab9a),
        });

        spawnRadialSmokeBurst(this.primCtx, {
          x: basePos.x,
          y: basePos.y + 0.35 * s,
          z: basePos.z,
          count: Math.max(1, Math.round((isArch ? 5 : 3) * mult)),
          spreadMin: 0.22,
          spreadRange: (isArch ? 0.65 : 0.4) * s,
          yJitter: 0.4,
          horizSpeedMin: 0.65,
          horizSpeedRange: 1.0,
          vyMin: 0.85,
          vyRange: 1.1,
          gravity: -0.3,
          maxAgeMin: 0.8,
          maxAgeRange: 0.4,
          startScale: (isArch ? 0.85 : 0.58) * s,
          endScale: (isArch ? 2.5 : 1.75) * s,
          baseOpacity: 0.46,
          rotSpeedRange: 1.1,
          colorAt: (i) => (i % 2 === 0 ? 0xdad2c4 : 0xb2aba0),
        });
      } else {
        // Shrub / grass tuft
        const bitCount = Math.max(2, Math.round(4 * mult));
        spawnRadialShardBurst(this.primCtx, {
          x: basePos.x,
          y: basePos.y + 0.28 * s,
          z: basePos.z,
          count: bitCount,
          offsetR: 0.2 * s,
          yJitter: 0.2 * s,
          elevMin: 0.3,
          elevRange: 0.8,
          speedMin: 1.6,
          speedRange: 2.8,
          vyBoost: 1.2,
          spinRange: 15,
          gravity: 10.0,
          maxAgeMin: 0.65,
          maxAgeRange: 0.4,
          startScale: 0.72 * s,
          endScale: 0.12 * s,
          sxMin: 0.55,
          sxRange: 0.45,
          syMin: 0.38,
          syRange: 0.32,
          szMin: 0.55,
          szRange: 0.45,
          poolAt: () => this.tetraShardPool,
          colorAt: (i) => (i % 2 === 0 ? propColor : 0x76c25e),
        });
      }
    }
  }

  /**
   * Spawn a multi-layered AAA blast: incandescent core flash dome, dual shockwave rings,
   * velocity-aligned cooling ember streak sparks, warm-to-soot billowing smoke, dynamic
   * blast light, pooled tumbling rock chunks, and a lingering crater scorch/ember decal.
   */
  public spawnExplosion(position: Vec3, radius: number, isPull = false): void {
    if (!isFiniteVec3(position)) {
      return;
    }
    const safeRadius = Number.isFinite(radius) ? Math.max(0.6, radius) : 1.6;
    const accentColor = isPull ? 0x38f2ff : 0xff8a2b;
    const coreColor = isPull ? 0xe0fbff : 0xfff6cc;

    this.blastLight.trigger(
      position.x,
      position.y + 0.85,
      position.z,
      accentColor,
      Math.min(11, 3.6 + safeRadius * 1.5),
      Math.max(13, safeRadius * 6.8),
      0.44,
    );

    // 1. White-hot incandescent core flash dome (snaps fast with ease-out)
    spawnFlashDome(this.primCtx, {
      x: position.x,
      y: position.y + 0.14,
      z: position.z,
      color: coreColor,
      opacity: 0.92,
      maxAge: 0.2,
      startScale: safeRadius * 0.42,
      endScale: safeRadius * 1.38,
      vy: 0.35,
      scaleY: 0.86,
      easeOut: true,
    });

    // 2. Primary horizontal shockwave ring + secondary tilted blast-skirt ring
    spawnShockwaveRing(this.primCtx, {
      x: position.x,
      y: position.y + 0.08,
      z: position.z,
      color: accentColor,
      opacity: 0.94,
      vy: 0.16,
      maxAge: 0.46,
      startScale: isPull ? safeRadius * 2.15 : 0.32,
      endScale: isPull ? 0.25 : safeRadius * 2.35,
      easeOut: true,
    });
    if (!isPull && safeRadius >= 1.1) {
      spawnShockwaveRing(this.primCtx, {
        x: position.x,
        y: position.y + 0.16,
        z: position.z,
        color: 0xffd27d,
        opacity: 0.68,
        rotX: Math.PI * 0.5 + 0.28,
        rotZ: (this.nextRand() - 0.5) * 0.55,
        vy: 0.38,
        maxAge: 0.36,
        startScale: 0.26,
        endScale: safeRadius * 1.85,
        easeOut: true,
      });
    }
    if (safeRadius >= 1.2) {
      this.spawnRefractionShockwave(position, safeRadius, accentColor);
    }

    // 3. Layered additive bloom flash sprites
    emitSpriteFromPool(
      this.glowSpritePool,
      {
        x: position.x,
        y: position.y + 0.18,
        z: position.z,
        vx: 0,
        vy: 0.5,
        vz: 0,
        gravity: 0,
        maxAge: 0.26,
        startScale: safeRadius * 1.2,
        endScale: safeRadius * 3.05,
        colorHex: coreColor,
        endColorHex: accentColor,
        baseOpacity: 0.96,
        rotationSpeed: 0,
        easeOut: true,
      },
      this.primCtx.nextRand,
    );
    emitSpriteFromPool(
      this.glowSpritePool,
      {
        x: position.x,
        y: position.y + 0.25,
        z: position.z,
        vx: 0,
        vy: 0.85,
        vz: 0,
        gravity: 0,
        maxAge: 0.42,
        startScale: safeRadius * 1.45,
        endScale: safeRadius * 3.55,
        colorHex: accentColor,
        endColorHex: isPull ? 0x0ea5e9 : 0x991b1b,
        baseOpacity: 0.68,
        rotationSpeed: 0,
        easeOut: true,
      },
      this.primCtx.nextRand,
    );

    // 4. Velocity-aligned incandescent ember streak sparks (cool from white-gold to deep ember)
    const sparkCount = Math.max(
      6,
      Math.round((10 + Math.min(10, Math.floor(safeRadius * 3.5))) * this.debrisMultiplier),
    );
    spawnRadialSparkBurst(this.primCtx, {
      x: position.x,
      y: position.y + 0.2,
      z: position.z,
      count: sparkCount,
      offsetR: 0.18,
      angleJitter: 0.42,
      speedMin: 4.4,
      speedRange: 6.4 * Math.min(1.5, safeRadius * 0.6),
      vyMin: 2.2,
      vyRange: 5.2,
      elevMin: 0.12,
      elevRange: 0.95,
      gravity: isPull ? 2.5 : 14.5,
      drag: 1.65,
      maxAgeMin: 0.34,
      maxAgeRange: 0.36,
      startScale: 1.15,
      endScale: 0.12,
      scaleVec: [0.68, 1.35, 0.68],
      alignToVelocity: true,
      colorAt: (i) =>
        isPull
          ? i % 2 === 0
            ? 0xe0fbff
            : 0x38bdf8
          : i % 3 === 0
            ? 0xfff7cc
            : i % 2 === 0
              ? 0xffb703
              : 0xff6b1a,
      endColorAt: () => (isPull ? 0x0284c7 : 0xb91c1c),
    });

    // 5. Warm-lit-to-soot billowing smoke plumes with exponential drag & ease-out bloom
    spawnRadialSmokeBurst(this.primCtx, {
      x: position.x,
      y: position.y + 0.18,
      z: position.z,
      count: 8,
      spreadMin: 0.28 * safeRadius * 0.42,
      spreadRange: 0.62 * safeRadius * 0.42,
      yJitter: 0.35,
      horizSpeedMin: 0.85,
      horizSpeedRange: 1.15,
      vyMin: 1.45,
      vyRange: 1.75,
      gravity: -0.55,
      drag: 1.35,
      maxAgeMin: 0.82,
      maxAgeRange: 0.42,
      startScale: 0.85 + safeRadius * 0.24,
      endScale: 2.9 + safeRadius * 0.58,
      baseOpacity: 0.6,
      rotSpeedRange: 1.25,
      easeOut: true,
      colorAt: (i) => (isPull ? 0xb4f3ff : i % 2 === 0 ? 0xffd7a8 : 0xb8a898),
      endColorAt: (i) => (isPull ? 0x38bdf8 : i % 2 === 0 ? 0x4b4644 : 0x353130),
    });

    const speedMult = Math.min(1.6, safeRadius * 0.65);
    const horizMult = isPull ? -0.4 : 1;
    const primaryShardCount = Math.max(
      4,
      Math.round((14 + Math.floor(this.nextRand() * 9)) * this.debrisMultiplier),
    );
    const secondaryShardCount = Math.max(
      2,
      Math.round(8 * this.debrisMultiplier),
    );
    spawnRadialShardBurst(this.primCtx, {
      x: position.x,
      y: position.y + 0.12,
      z: position.z,
      count: primaryShardCount,
      offsetR: 0.25,
      yJitter: 0.25,
      elevMin: 0.35,
      elevRange: 0.95,
      speedMin: 3.4,
      speedRange: 5.2,
      speedMult,
      horizMult,
      vyBoost: 2.4,
      spinRange: 14,
      gravity: 18.0,
      maxAgeMin: 0.85,
      maxAgeRange: 0.5,
      startScale: 1.0,
      endScale: 0.12,
      sxMin: 0.55,
      sxRange: 0.95,
      syMin: 0.45,
      syRange: 0.85,
      szMin: 0.5,
      szRange: 0.9,
      poolAt: (i) => (i % 3 === 0 ? this.tetraShardPool : this.dodecaShardPool),
      colorAt: (i) => ROCK_SHARD_PALETTE[i % ROCK_SHARD_PALETTE.length] ?? 0xb96c43,
    });

    spawnRadialShardBurst(this.primCtx, {
      x: position.x,
      y: position.y + 0.14,
      z: position.z,
      count: secondaryShardCount,
      offsetR: 0.2,
      yJitter: 0.25,
      elevMin: 0.4,
      elevRange: 0.95,
      speedMin: 4.2,
      speedRange: 6.0,
      speedMult,
      horizMult,
      vyBoost: 2.8,
      spinRange: 16,
      gravity: 18.5,
      maxAgeMin: 0.65,
      maxAgeRange: 0.45,
      startScale: 0.62,
      endScale: 0.08,
      sxMin: 0.45,
      sxRange: 0.65,
      syMin: 0.4,
      syRange: 0.55,
      szMin: 0.45,
      szRange: 0.6,
      poolAt: (i) => (i % 2 === 0 ? this.tetraShardPool : this.dodecaShardPool),
      colorAt: (i) => ROCK_SHARD_PALETTE[i % ROCK_SHARD_PALETTE.length] ?? 0xb96c43,
    });

    if (!isPull && safeRadius >= 1.2) {
      this.spawnScorchDecal(position, safeRadius * 0.92, safeRadius >= 2.6);
    }
    if (!isPull && safeRadius >= 1.5) {
      this.spawnCraterSmolder(position, safeRadius, 4.4, false);
    }
  }

  /** Stamp a pooled ground crater scorch decal with a cooling glowing ember core. */
  public spawnScorchDecal(
    position: Vec3,
    radius: number,
    fiery = false,
  ): void {
    if (!isFiniteVec3(position) || this.scorchDecalSlots.length === 0) {
      return;
    }
    const safeRadius = Number.isFinite(radius)
      ? Math.max(0.7, Math.min(7.5, radius))
      : 1.8;
    const slot =
      this.scorchDecalSlots[
        this.scorchDecalCursor % this.scorchDecalSlots.length
      ];
    this.scorchDecalCursor =
      (this.scorchDecalCursor + 1) % this.scorchDecalSlots.length;
    if (!slot) {
      return;
    }

    slot.active = true;
    slot.emberAge = 0;
    slot.emberMaxAge = fiery ? 6.5 : 4.2;
    slot.group.visible = true;
    slot.group.position.set(position.x, position.y + 0.025, position.z);
    slot.group.rotation.y = this.nextRand() * Math.PI * 2;
    slot.group.scale.setScalar(safeRadius);
    slot.sootMat.opacity = fiery ? 0.34 : 0.24;
    slot.emberMat.color.setHex(fiery ? 0xff4d1a : 0xff7b1a);
    slot.emberMat.opacity = fiery ? 0.76 : 0.52;
  }

  /** Return count of currently stamped visible crater scorch decals. */
  public getActiveScorchDecalCount(): number {
    let count = 0;
    for (const slot of this.scorchDecalSlots) {
      if (slot.active) count += 1;
    }
    return count;
  }

  /**
   * Spawn a crisp 3D directional muzzle flash burst, velocity-stretched launch sparks,
   * and a puff of propellant smoke at the weapon origin.
   */
  public spawnMuzzleFlash(
    origin: Vec3,
    dir: Vec3,
    color = 0xffb347,
    isOverdrive = false,
  ): void {
    if (!isFiniteVec3(origin)) {
      return;
    }
    const unitDir = this.resolveUnitDirection(dir, this.tempDir);
    buildOrthonormalBasis(unitDir, this.tempRight, this.tempUp);
    const flashColor = Number.isFinite(color) ? color : 0xffb347;
    const scaleMult = isOverdrive ? 1.55 : 1.0;

    const tipX = origin.x + unitDir.x * 0.45;
    const tipY = origin.y + unitDir.y * 0.45;
    const tipZ = origin.z + unitDir.z * 0.45;

    this.blastLight.trigger(
      tipX,
      tipY + 0.25,
      tipZ,
      flashColor,
      isOverdrive ? 7.5 : 4.2,
      isOverdrive ? 14 : 9,
      0.16,
    );

    const ringQuat = this.tempQuat.setFromUnitVectors(FORWARD_Z, unitDir);
    spawnShockwaveRing(this.primCtx, {
      x: tipX,
      y: tipY,
      z: tipZ,
      color: isOverdrive ? 0xfef08a : flashColor,
      opacity: 0.92,
      vx: unitDir.x * 2.2,
      vy: unitDir.y * 2.2,
      vz: unitDir.z * 2.2,
      quaternion: ringQuat,
      maxAge: 0.2,
      startScale: 0.16 * scaleMult,
      endScale: 0.95 * scaleMult,
      easeOut: true,
    });

    emitSpriteFromPool(
      this.glowSpritePool,
      {
        x: tipX,
        y: tipY,
        z: tipZ,
        vx: unitDir.x * 1.4,
        vy: unitDir.y * 1.4,
        vz: unitDir.z * 1.4,
        gravity: 0,
        maxAge: 0.15,
        startScale: 0.72 * scaleMult,
        endScale: 1.55 * scaleMult,
        colorHex: 0xfff8dc,
        endColorHex: flashColor,
        baseOpacity: 0.96,
        rotationSpeed: 0,
        easeOut: true,
      },
      this.primCtx.nextRand,
    );

    const sparkCount = isOverdrive ? 12 : 7;
    for (let i = 0; i < sparkCount; i++) {
      const a = (i / sparkCount) * Math.PI * 2 + this.nextRand() * 0.4;
      const spread = 0.22 + this.nextRand() * 0.46;
      const spd = (5.5 + this.nextRand() * 6.0) * scaleMult;
      const vx =
        (unitDir.x +
          this.tempRight.x * Math.cos(a) * spread +
          this.tempUp.x * Math.sin(a) * spread) *
        spd;
      const vy =
        (unitDir.y +
          this.tempRight.y * Math.cos(a) * spread +
          this.tempUp.y * Math.sin(a) * spread) *
        spd;
      const vz =
        (unitDir.z +
          this.tempRight.z * Math.cos(a) * spread +
          this.tempUp.z * Math.sin(a) * spread) *
        spd;

      emitInstanceFromPool(
        this.sparkPool,
        {
          x: tipX,
          y: tipY,
          z: tipZ,
          vx,
          vy,
          vz,
          spinX: 8,
          spinY: 8,
          spinZ: 8,
          gravity: 8.5,
          drag: 2.2,
          maxAge: 0.18 + this.nextRand() * 0.12,
          startScale: 0.95 * scaleMult,
          endScale: 0.08,
          sx: 0.65,
          sy: 1.35,
          sz: 0.65,
          colorHex: i % 2 === 0 ? 0xfff7cc : flashColor,
          endColorHex: 0xff5a1f,
          alignToVelocity: true,
        },
        this.primCtx.nextRand,
        this.dummyObj,
        this.scratchColor,
      );
    }

    // Brief propellant smoke puff
    for (let i = 0; i < (isOverdrive ? 4 : 2); i++) {
      const a = this.nextRand() * Math.PI * 2;
      const r = 0.2 + this.nextRand() * 0.35;
      emitSpriteFromPool(
        this.smokeSpritePool,
        {
          x: tipX,
          y: tipY,
          z: tipZ,
          vx: unitDir.x * 1.8 + this.tempRight.x * Math.cos(a) * r * 2.2,
          vy: unitDir.y * 1.8 + 0.55 + this.tempUp.y * Math.sin(a) * r * 2.2,
          vz: unitDir.z * 1.8 + this.tempRight.z * Math.cos(a) * r * 2.2,
          gravity: -0.35,
          drag: 2.0,
          maxAge: 0.42 + this.nextRand() * 0.2,
          startScale: 0.35 * scaleMult,
          endScale: 1.25 * scaleMult,
          colorHex: 0xf4eee4,
          endColorHex: 0x8f8880,
          baseOpacity: 0.44,
          rotationSpeed: (this.nextRand() - 0.5) * 1.6,
          easeOut: true,
        },
        this.primCtx.nextRand,
      );
    }
  }

  /** Spawn a crisp impact starburst & velocity sparks directly on a struck critter. */
  public spawnHitImpactBurst(
    pos: Vec3,
    intensity = 1,
    directHit = false,
  ): void {
    if (!isFiniteVec3(pos)) {
      return;
    }
    const clamped = Number.isFinite(intensity)
      ? Math.max(0.4, Math.min(1.8, intensity))
      : 1;
    const hitY = pos.y + 0.72;

    if (directHit) {
      spawnShockwaveRing(this.primCtx, {
        x: pos.x,
        y: hitY,
        z: pos.z,
        color: 0xfef08a,
        opacity: 0.96,
        vy: 0.1,
        rotX: Math.PI * 0.32,
        rotZ: 0.35,
        maxAge: 0.28,
        startScale: 0.2,
        endScale: 1.75 * clamped,
        easeOut: true,
      });
    }

    emitSpriteFromPool(
      this.glowSpritePool,
      {
        x: pos.x,
        y: hitY,
        z: pos.z,
        vx: 0,
        vy: 0.2,
        vz: 0,
        gravity: 0,
        maxAge: 0.2,
        startScale: 0.85 * clamped,
        endScale: (directHit ? 2.45 : 1.75) * clamped,
        colorHex: directHit ? 0xfff7cc : 0xffb347,
        endColorHex: 0xff4d1a,
        baseOpacity: 0.92,
        rotationSpeed: 0,
        easeOut: true,
      },
      this.primCtx.nextRand,
    );

    spawnRadialSparkBurst(this.primCtx, {
      x: pos.x,
      y: hitY,
      z: pos.z,
      count: directHit ? 14 : 8,
      speedMin: 3.6 * clamped,
      speedRange: 5.2 * clamped,
      vyMin: 1.8,
      vyRange: 3.8,
      elevMin: -0.1,
      elevRange: 1.0,
      gravity: 13.0,
      drag: 1.8,
      maxAgeMin: 0.24,
      maxAgeRange: 0.2,
      startScale: 1.05 * clamped,
      endScale: 0.1,
      scaleVec: [0.65, 1.35, 0.65],
      alignToVelocity: true,
      colorAt: (i) =>
        directHit && i % 2 === 0 ? 0xfff7cc : i % 2 === 0 ? 0xfbbf24 : 0xf97316,
      endColorAt: () => 0xdc2626,
    });
  }

  /** Spawn a luminous cyan hexagonal energy ripple when an Aegis Shield absorbs damage. */
  public spawnShieldBlockBurst(pos: Vec3): void {
    if (!isFiniteVec3(pos)) {
      return;
    }
    const cy = pos.y + 0.72;

    spawnFlashDome(this.primCtx, {
      x: pos.x,
      y: cy,
      z: pos.z,
      color: 0x67e8f9,
      opacity: 0.76,
      maxAge: 0.34,
      startScale: 0.78,
      endScale: 1.85,
      vy: 0.05,
      easeOut: true,
    });
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: cy,
      z: pos.z,
      color: 0x38f5ff,
      opacity: 0.95,
      vy: 0.08,
      rotX: Math.PI * 0.5,
      maxAge: 0.4,
      startScale: 0.45,
      endScale: 2.25,
      easeOut: true,
    });
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: cy,
      z: pos.z,
      color: 0xe0faff,
      opacity: 0.85,
      vy: 0.08,
      rotX: Math.PI * 0.25,
      rotZ: 0.55,
      spinY: 3.5,
      maxAge: 0.36,
      startScale: 0.42,
      endScale: 1.95,
      easeOut: true,
    });

    spawnRadialSparkBurst(this.primCtx, {
      x: pos.x,
      y: cy,
      z: pos.z,
      count: 14,
      offsetR: 0.45,
      speedMin: 3.2,
      speedRange: 4.4,
      vyMin: 1.4,
      vyRange: 2.8,
      gravity: 5.5,
      drag: 1.9,
      maxAgeMin: 0.32,
      maxAgeRange: 0.22,
      startScale: 1.0,
      endScale: 0.12,
      scaleVec: [0.7, 1.3, 0.7],
      alignToVelocity: true,
      colorAt: (i) => (i % 2 === 0 ? 0xe0faff : 0x38f5ff),
      endColorAt: () => 0x0284c7,
    });
  }

  /** Spawn a dramatic KO elimination starburst, rising soul/confetti pop, and colored shockwave. */
  public spawnKoBurst(pos: Vec3, color = 0xfef08a): void {
    if (!isFiniteVec3(pos)) {
      return;
    }
    const accent = Number.isFinite(color) ? color : 0xfef08a;
    const cy = pos.y + 0.72;

    this.blastLight.trigger(pos.x, cy + 0.5, pos.z, accent, 8.5, 16, 0.46);

    spawnFlashDome(this.primCtx, {
      x: pos.x,
      y: cy,
      z: pos.z,
      color: 0xfffbeb,
      opacity: 0.9,
      maxAge: 0.26,
      startScale: 0.55,
      endScale: 2.15,
      vy: 0.6,
      easeOut: true,
    });
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: cy,
      z: pos.z,
      color: accent,
      opacity: 0.96,
      vy: 0.35,
      maxAge: 0.52,
      startScale: 0.35,
      endScale: 3.2,
      easeOut: true,
    });
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: cy + 0.1,
      z: pos.z,
      color: 0xffffff,
      opacity: 0.86,
      vy: 0.65,
      rotX: Math.PI * 0.35,
      rotZ: 0.4,
      maxAge: 0.42,
      startScale: 0.3,
      endScale: 2.4,
      easeOut: true,
    });

    spawnRadialSparkBurst(this.primCtx, {
      x: pos.x,
      y: cy,
      z: pos.z,
      count: 20,
      speedMin: 4.5,
      speedRange: 6.5,
      vyMin: 3.2,
      vyRange: 5.5,
      elevMin: 0.15,
      elevRange: 1.0,
      gravity: 9.5,
      drag: 1.5,
      maxAgeMin: 0.48,
      maxAgeRange: 0.35,
      startScale: 1.35,
      endScale: 0.12,
      scaleVec: [0.75, 1.45, 0.75],
      alignToVelocity: true,
      colorAt: (i) => (i % 3 === 0 ? 0xffffff : i % 2 === 0 ? accent : 0xfef08a),
    });

    spawnRadialSmokeBurst(this.primCtx, {
      x: pos.x,
      y: cy,
      z: pos.z,
      count: 6,
      spreadMin: 0.2,
      spreadRange: 0.35,
      horizSpeedMin: 1.1,
      horizSpeedRange: 1.2,
      vyMin: 1.8,
      vyRange: 1.8,
      gravity: -0.6,
      drag: 1.4,
      maxAgeMin: 0.7,
      maxAgeRange: 0.32,
      startScale: 0.65,
      endScale: 2.25,
      baseOpacity: 0.52,
      rotSpeedRange: 1.5,
      easeOut: true,
      colorAt: () => 0xfef9c3,
      endColorAt: () => 0x94a3b8,
    });
  }

  /** Spawn an ascending prismatic helix burst when a critter equips a Mutation or Apex upgrade. */
  public spawnEvolutionBurst(pos: Vec3, color = 0x38f2ff): void {
    if (!isFiniteVec3(pos)) {
      return;
    }
    const accent = Number.isFinite(color) ? color : 0x38f2ff;

    this.blastLight.trigger(pos.x, pos.y + 1.0, pos.z, accent, 7.0, 14, 0.48);

    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.18,
      z: pos.z,
      color: accent,
      opacity: 0.94,
      vy: 2.2,
      maxAge: 0.52,
      startScale: 0.55,
      endScale: 2.35,
      easeOut: true,
    });
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.6,
      z: pos.z,
      color: 0xfef08a,
      opacity: 0.88,
      vy: 3.1,
      maxAge: 0.44,
      startScale: 0.45,
      endScale: 1.85,
      easeOut: true,
    });

    spawnRadialSparkBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.35,
      z: pos.z,
      count: 16,
      offsetR: 0.48,
      speedMin: 1.4,
      speedRange: 2.2,
      vyMin: 4.2,
      vyRange: 4.5,
      gravity: 3.5,
      drag: 1.2,
      maxAgeMin: 0.55,
      maxAgeRange: 0.35,
      startScale: 1.2,
      endScale: 0.1,
      scaleVec: [0.7, 1.4, 0.7],
      alignToVelocity: true,
      colorAt: (i) => (i % 3 === 0 ? 0xffffff : i % 2 === 0 ? accent : 0xfef08a),
    });
  }

  /** Spawn a celebratory golden-and-team-colored fountain burst for the round/match victor. */
  public spawnVictoryBurst(pos: Vec3, color = 0xfacc15): void {
    if (!isFiniteVec3(pos)) {
      return;
    }
    const accent = Number.isFinite(color) ? color : 0xfacc15;
    const cy = pos.y + 0.85;

    this.blastLight.trigger(pos.x, cy + 0.8, pos.z, 0xfef08a, 8.0, 16, 0.65);

    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.2,
      z: pos.z,
      color: 0xfacc15,
      opacity: 0.94,
      vy: 1.4,
      maxAge: 0.65,
      startScale: 0.45,
      endScale: 3.1,
      easeOut: true,
    });
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.45,
      z: pos.z,
      color: accent,
      opacity: 0.88,
      vy: 2.4,
      maxAge: 0.55,
      startScale: 0.38,
      endScale: 2.5,
      easeOut: true,
    });

    spawnRadialSparkBurst(this.primCtx, {
      x: pos.x,
      y: cy,
      z: pos.z,
      count: 24,
      offsetR: 0.25,
      speedMin: 2.6,
      speedRange: 4.8,
      vyMin: 5.8,
      vyRange: 5.5,
      gravity: 9.2,
      drag: 1.1,
      maxAgeMin: 0.75,
      maxAgeRange: 0.5,
      startScale: 1.3,
      endScale: 0.16,
      scaleVec: [0.85, 1.3, 0.85],
      alignToVelocity: true,
      colorAt: (i) =>
        i % 4 === 0
          ? 0xffffff
          : i % 3 === 0
            ? 0xfacc15
            : i % 2 === 0
              ? accent
              : 0x38bdf8,
    });
  }

  /** Spawn soft terrain takeoff/landing/footstep dust puffs beneath a critter's paws. */
  public spawnFootstepDust(pos: Vec3, intensity = 1): void {
    if (!isFiniteVec3(pos)) {
      return;
    }
    const clamped = Number.isFinite(intensity)
      ? Math.max(0.35, Math.min(2.0, intensity))
      : 1;
    const puffCount = clamped >= 1.15 ? 5 : 3;

    spawnRadialSmokeBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.08,
      z: pos.z,
      count: puffCount,
      spreadMin: 0.12 * clamped,
      spreadRange: 0.22 * clamped,
      horizSpeedMin: 0.75 * clamped,
      horizSpeedRange: 0.95 * clamped,
      vyMin: 0.45 * clamped,
      vyRange: 0.65 * clamped,
      gravity: -0.15,
      drag: 2.2,
      maxAgeMin: 0.36,
      maxAgeRange: 0.18,
      startScale: 0.28 * clamped,
      endScale: 0.95 * clamped,
      baseOpacity: Math.min(0.46, 0.32 * clamped),
      rotSpeedRange: 1.4,
      easeOut: true,
      colorAt: (i) => (i % 2 === 0 ? 0xd8cbb8 : 0xbca993),
    });

    if (clamped >= 1.1) {
      spawnShockwaveRing(this.primCtx, {
        x: pos.x,
        y: pos.y + 0.06,
        z: pos.z,
        color: 0xe6dac8,
        opacity: 0.45,
        additive: false,
        vy: 0.04,
        maxAge: 0.3,
        startScale: 0.22,
        endScale: 1.05 * clamped,
        easeOut: true,
      });
    }
  }

  /** Tier-1 anticipation: spawn inward-converging charge-gather sparks onto weapon/muzzle during wind-up. */
  public spawnChargeGatherVfx(
    origin: Vec3,
    colorHex = 0xfef08a,
    intensity = 1.0,
  ): void {
    if (!isFiniteVec3(origin)) {
      return;
    }
    const clamped = Number.isFinite(intensity) ? Math.max(0.4, Math.min(2.0, intensity)) : 1.0;
    const count = Math.max(4, Math.round(7 * clamped));
    const gatherR = 0.85 * clamped;
    for (let i = 0; i < count; i++) {
      const theta = (i / count) * Math.PI * 2 + this.nextRand() * 0.45;
      const elev = (this.nextRand() - 0.35) * 1.1;
      const px = origin.x + Math.cos(theta) * Math.cos(elev) * gatherR;
      const py = origin.y + Math.sin(elev) * gatherR;
      const pz = origin.z + Math.sin(theta) * Math.cos(elev) * gatherR;
      const speed = 2.8 + this.nextRand() * 1.4;
      emitInstanceFromPool(
        this.sparkPool,
        {
          x: px,
          y: py,
          z: pz,
          vx: ((origin.x - px) / Math.max(0.1, gatherR)) * speed,
          vy: ((origin.y - py) / Math.max(0.1, gatherR)) * speed,
          vz: ((origin.z - pz) / Math.max(0.1, gatherR)) * speed,
          spinX: 0,
          spinY: 0,
          spinZ: 0,
          gravity: 0,
          drag: 0,
          maxAge: 0.24,
          startScale: 0.85,
          endScale: 0.15,
          sx: 0.9,
          sy: 1.5,
          sz: 0.9,
          colorHex,
          alignToVelocity: true,
        },
        this.primCtx.nextRand,
        this.dummyObj,
        this.scratchColor,
      );
    }
    emitSpriteFromPool(
      this.glowSpritePool,
      {
        x: origin.x,
        y: origin.y,
        z: origin.z,
        vx: 0,
        vy: 0,
        vz: 0,
        gravity: 0,
        maxAge: 0.22,
        startScale: 0.45 * clamped,
        endScale: 1.05 * clamped,
        colorHex,
        baseOpacity: 0.68,
        rotationSpeed: 1.2,
        easeOut: true,
      },
      this.primCtx.nextRand,
    );
  }

  /** Spawn a collapsing warning telegraph ring + vertical sky-strike warning shaft ahead of sky-strike impacts. */
  public spawnStrikeTelegraph(
    pos: Vec3,
    radius = 2.6,
    color = 0xff5a1f,
  ): void {
    if (!isFiniteVec3(pos)) {
      return;
    }
    const safeRadius = Number.isFinite(radius)
      ? Math.max(0.8, Math.min(8.0, radius))
      : 2.6;
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.1,
      z: pos.z,
      color,
      opacity: 0.9,
      vy: 0.02,
      maxAge: 0.46,
      startScale: safeRadius * 1.9,
      endScale: 0.25,
      easeOut: false,
    });
    spawnEnergyBeam(this.primCtx, {
      from: this.tempOrigin.set(pos.x, pos.y + 0.1, pos.z),
      to: this.tempTarget.set(pos.x, pos.y + 18.0, pos.z),
      outerColor: color,
      coreColor: 0xfef08a,
      outerOpacity: 0.44,
      coreOpacity: 0.72,
      outerStartScale: 1.45,
      outerEndScale: 0.35,
      coreStartScale: 0.45,
      coreEndScale: 0.1,
      outerMaxAge: 0.46,
      coreMaxAge: 0.42,
      geometry: this.sharedGeos.energyBeam,
    });
  }

  /**
   * Play Ironback Dreadnought boss strike VFX: visible arcing molten mortar shells from `origin`
   * to each target + radial seismic shockwave ring and impact burst.
   */
  public playBossStrikeVfx(event: BossStrikeVfxEvent): void {
    const rawTargets: Vec3[] = [];
    if (event.targets && event.targets.length > 0) {
      for (const t of event.targets) {
        if (isFiniteVec3(t)) rawTargets.push(t);
      }
    } else if (isFiniteVec3(event.target)) {
      rawTargets.push(event.target);
    }
    const strikeKind = event.strikeKind ?? "mortar";
    const radius = Number.isFinite(event.radius) ? Math.max(1.4, event.radius ?? 2.8) : 2.8;
    const colorHex = event.colorHex ?? (strikeKind === "overdrive" ? 0xf59e0b : 0xff4d1a);
    const hasOrigin = isFiniteVec3(event.origin);

    if (hasOrigin && event.origin && (strikeKind === "seismic" || strikeKind === "overdrive")) {
      const o = event.origin;
      spawnShockwaveRing(this.primCtx, {
        x: o.x,
        y: o.y + 0.2,
        z: o.z,
        color: colorHex,
        opacity: 0.96,
        vy: 0.08,
        maxAge: 0.68,
        startScale: 1.2,
        endScale: radius * 3.4,
      });
      this.spawnRefractionShockwave(o, radius * 1.45, colorHex);
    }

    for (const target of rawTargets) {
      this.spawnStrikeTelegraph(target, radius, colorHex);
      if (hasOrigin && event.origin && this.bossMortarSlots.length > 0) {
        const slot =
          this.bossMortarSlots[this.bossMortarCursor % this.bossMortarSlots.length];
        this.bossMortarCursor =
          (this.bossMortarCursor + 1) % this.bossMortarSlots.length;
        if (slot) {
          const dist = Math.hypot(
            target.x - event.origin.x,
            target.z - event.origin.z,
          );
          slot.active = true;
          slot.origin.set(event.origin.x, event.origin.y + 1.8, event.origin.z);
          slot.target.set(target.x, target.y, target.z);
          slot.arcHeight = Math.max(5.5, Math.min(18.0, dist * 0.42));
          slot.age = 0;
          slot.maxAge = 0.46;
          slot.radius = radius;
          slot.colorHex = colorHex;
          slot.material.color.setHex(colorHex);
          slot.material.opacity = 0.95;
          slot.mesh.position.copy(slot.origin);
          slot.mesh.scale.setScalar(0.68);
          slot.mesh.visible = true;
          continue;
        }
      }
      this.spawnExplosion(target, radius, false);
    }
  }

  /** Register a lightweight lingering smoke & glowing ember emitter inside a fresh blast crater. */
  public spawnCraterSmolder(
    position: Vec3,
    radius: number,
    durationSec = 4.6,
    fiery = false,
  ): void {
    if (!isFiniteVec3(position)) {
      return;
    }
    const safeRadius = Number.isFinite(radius)
      ? Math.max(0.8, Math.min(8.0, radius))
      : 2.0;
    const safeDur = Number.isFinite(durationSec)
      ? Math.max(0.8, Math.min(10.0, durationSec))
      : 4.6;

    for (const existing of this.craterSmolders) {
      const dx = existing.x - position.x;
      const dy = existing.y - position.y;
      const dz = existing.z - position.z;
      if (dx * dx + dy * dy + dz * dz <= 1.44) {
        existing.radius = Math.max(existing.radius, safeRadius);
        existing.remainingSec = Math.max(existing.remainingSec, safeDur);
        existing.maxSec = Math.max(existing.maxSec, safeDur);
        existing.fiery = existing.fiery || fiery;
        return;
      }
    }
    if (this.craterSmolders.length >= 8) {
      this.craterSmolders.shift();
    }
    this.craterSmolders.push({
      x: position.x,
      y: position.y,
      z: position.z,
      radius: safeRadius,
      remainingSec: safeDur,
      maxSec: safeDur,
      emitCooldownSec: 0.14,
      fiery,
    });
  }

  /** Clear all active lingering crater smolder emitters. */
  public clearCraterSmolders(): void {
    this.craterSmolders.length = 0;
  }

  /** Number of currently active lingering crater smolder emitters. */
  public getActiveCraterSmolderCount(): number {
    return this.craterSmolders.length;
  }

  /** Clear all transient particles, pools, scorch decals, smolders, ribbon trail, grapple tethers, projectiles, and blast light. */
  public clearTransientEffects(): void {
    for (const p of this.particles) {
      this.disposeParticle(p);
    }
    this.particles.length = 0;
    this.craterSmolders.length = 0;

    for (const slot of this.scorchDecalSlots) {
      slot.active = false;
      slot.group.visible = false;
      slot.emberMat.opacity = 0;
    }
    this.scorchDecalCursor = 0;

    for (const slot of this.refractionSlots) {
      slot.active = false;
      slot.age = 0;
      slot.mesh.visible = false;
    }
    this.refractionCursor = 0;
    for (const slot of this.waterCrownSlots) {
      slot.active = false;
      slot.age = 0;
      slot.mesh.visible = false;
    }
    this.waterCrownCursor = 0;
    for (const slot of this.bossMortarSlots) {
      slot.active = false;
      slot.age = 0;
      slot.mesh.visible = false;
    }
    this.bossMortarCursor = 0;
    for (const slot of this.mushroomCloudSlots) {
      slot.active = false;
      slot.age = 0;
      slot.group.visible = false;
    }
    this.mushroomCloudCursor = 0;
    this.hitStopRemainingSec = 0;

    clearInstancedPool(this.dodecaShardPool);
    clearInstancedPool(this.tetraShardPool);
    clearInstancedPool(this.sparkPool);
    clearInstancedPool(this.dropletPool);
    clearSpritePool(this.glowSpritePool);
    clearSpritePool(this.smokeSpritePool);

    for (const tether of this.grappleTethers.values()) {
      this.group.remove(tether.group);
      disposeObjectMaterialsOnly(tether.group);
    }
    this.grappleTethers.clear();

    this.blastLight.reset();
    this.projectileRibbon.clear();
    this.setProjectileVisual(null);
    this.clearScatterBomblets();
  }

  /** Spawn a fiery crimson-amber Blast Barrel chain-explosion. */
  public spawnBarrelExplosion(position: Vec3, radius = 2.8): void {
    if (!isFiniteVec3(position)) {
      return;
    }
    const safeRadius = Number.isFinite(radius) ? Math.max(1.4, radius) : 2.8;
    this.spawnExplosion(position, safeRadius, false);
    this.spawnCraterSmolder(position, safeRadius * 1.1, 5.4, true);

    this.blastLight.trigger(
      position.x,
      position.y + 1.0,
      position.z,
      0xff4d1a,
      11.0,
      Math.max(18, safeRadius * 7.5),
      0.52,
    );

    spawnShockwaveRing(this.primCtx, {
      x: position.x,
      y: position.y + 0.22,
      z: position.z,
      color: 0xff3d1f,
      opacity: 0.95,
      vy: 0.55,
      maxAge: 0.56,
      startScale: 0.5,
      endScale: safeRadius * 2.8,
    });

    emitSpriteFromPool(
      this.glowSpritePool,
      {
        x: position.x,
        y: position.y + 0.45,
        z: position.z,
        vx: 0,
        vy: 1.4,
        vz: 0,
        gravity: 0,
        maxAge: 0.46,
        startScale: safeRadius * 1.45,
        endScale: safeRadius * 3.8,
        colorHex: 0xff5a1f,
        baseOpacity: 0.85,
        rotationSpeed: 0,
      },
      this.primCtx.nextRand,
    );

    spawnRadialSparkBurst(this.primCtx, {
      x: position.x,
      y: position.y + 0.4,
      z: position.z,
      count: 16,
      angleJitter: 0.4,
      speedMin: 4.2,
      speedRange: 5.8,
      vyMin: 4.5,
      vyRange: 5.5,
      spin: [8, 10, 7],
      gravity: 12.5,
      maxAgeMin: 0.65,
      maxAgeRange: 0.45,
      startScale: 1.55,
      endScale: 0.12,
      colorAt: (i) => (i % 2 === 0 ? 0xffc83b : 0xff4b1f),
    });
  }

  /** Round 1 Overdrive VFX — Napalm Firebomb. */
  public spawnNapalmBurst(pos: Vec3, radius: number): void {
    if (!isFiniteVec3(pos)) {
      return;
    }
    const safeRadius = Number.isFinite(radius) ? Math.max(0.8, radius) : 3.0;

    this.blastLight.trigger(
      pos.x,
      pos.y + 1.2,
      pos.z,
      0xff5514,
      10.5,
      Math.max(18, safeRadius * 7.0),
      0.58,
    );
    this.spawnScorchDecal(pos, safeRadius * 1.12, true);

    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.14,
      z: pos.z,
      color: 0xff4500,
      opacity: 0.94,
      vy: 0.25,
      maxAge: 0.68,
      startScale: 0.45,
      endScale: safeRadius * 2.75,
    });

    spawnFlashDome(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.35,
      z: pos.z,
      color: 0xff3b14,
      opacity: 0.72,
      maxAge: 0.58,
      startScale: safeRadius * 0.65,
      endScale: safeRadius * 2.1,
      vy: 1.8,
      scaleY: 1.15,
    });
    spawnFlashDome(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.35,
      z: pos.z,
      color: 0xffb703,
      opacity: 0.88,
      maxAge: 0.36,
      startScale: safeRadius * 0.48,
      endScale: safeRadius * 1.45,
      vy: 1.2,
      scaleY: 1.15,
    });

    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + this.nextRand() * 0.4;
      const spread = (0.15 + this.nextRand() * 0.55) * safeRadius * 0.55;
      emitSpriteFromPool(
        this.glowSpritePool,
        {
          x: pos.x + Math.cos(a) * spread,
          y: pos.y + 0.35 + i * 0.22,
          z: pos.z + Math.sin(a) * spread,
          vx: Math.cos(a) * (0.45 + this.nextRand() * 0.9),
          vy: 3.4 + this.nextRand() * 3.8,
          vz: Math.sin(a) * (0.45 + this.nextRand() * 0.9),
          gravity: -0.9,
          maxAge: 0.62 + this.nextRand() * 0.42,
          startScale: safeRadius * (0.75 + this.nextRand() * 0.35),
          endScale: safeRadius * (1.85 + this.nextRand() * 0.75),
          colorHex: i % 3 === 0 ? 0xfde047 : i % 2 === 0 ? 0xff5a1f : 0xdc2626,
          baseOpacity: 0.85,
          rotationSpeed: (this.nextRand() - 0.5) * 1.4,
        },
        this.primCtx.nextRand,
      );
    }

    spawnRadialSmokeBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.5,
      z: pos.z,
      count: 8,
      spreadMin: 0.25 * safeRadius * 0.5,
      spreadRange: 0.6 * safeRadius * 0.5,
      yJitter: 0.6,
      horizSpeedMin: 0.7,
      horizSpeedRange: 0.9,
      vyMin: 2.8,
      vyRange: 2.6,
      gravity: -0.75,
      maxAgeMin: 0.95,
      maxAgeRange: 0.55,
      startScale: 1.0 + safeRadius * 0.25,
      endScale: 3.2 + safeRadius * 0.65,
      baseOpacity: 0.62,
      rotSpeedRange: 1.2,
      colorAt: (i) => (i % 3 === 0 ? 0x5c2b1e : 0x2b2628),
    });

    spawnRadialSparkBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.35,
      z: pos.z,
      count: 18,
      offsetR: 0.3,
      speedMin: 3.8,
      speedRange: 6.4,
      vyMin: 4.6,
      vyRange: 6.5,
      spin: [9, 11, 8],
      gravity: 9.5,
      maxAgeMin: 0.65,
      maxAgeRange: 0.55,
      startScale: 1.45,
      endScale: 0.12,
      scaleVec: [1, 1.3, 1],
      colorAt: (i) => (i % 3 === 0 ? 0xfef08a : i % 2 === 0 ? 0xff6b1a : 0xef4444),
    });

    spawnRadialShardBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.2,
      z: pos.z,
      count: 8,
      elevMin: 0.2,
      elevRange: 0.6,
      speedMin: 3.6,
      speedRange: 5.2,
      vyBoost: 4.5,
      spinRange: 15,
      gravity: 18.0,
      maxAgeMin: 0.72,
      maxAgeRange: 0.4,
      startScale: 0.8,
      endScale: 0.1,
      sxMin: 0.65,
      sxRange: 0.55,
      syMin: 0.5,
      syRange: 0.55,
      szMin: 0.6,
      szRange: 0.55,
      poolAt: (i) => (i % 2 === 0 ? this.dodecaShardPool : this.tetraShardPool),
      colorAt: (i) => ROCK_SHARD_PALETTE[i % ROCK_SHARD_PALETTE.length] ?? 0x9a5938,
    });
  }

  /** Round 2 Overdrive VFX — Thunderhead Strike jagged vertical lightning bolt. */
  public spawnLightningBolt(pos: Vec3, radius: number): void {
    if (!isFiniteVec3(pos)) {
      return;
    }
    const safeRadius = Number.isFinite(radius) ? Math.max(0.8, radius) : 2.6;

    this.blastLight.trigger(
      pos.x,
      pos.y + 1.5,
      pos.z,
      0x7dd3fc,
      12.0,
      Math.max(20, safeRadius * 7.5),
      0.38,
    );

    const boltHeight = 26;
    const segments = 9;
    const nodes = this.boltNodesScratch;
    for (let i = 0; i <= segments; i++) {
      const frac = i / segments;
      const jitterWeight = i === 0 || i === segments ? 0 : Math.sin(frac * Math.PI);
      const node = nodes[i];
      if (node) {
        node.set(
          pos.x + (this.nextRand() - 0.5) * 3.1 * jitterWeight,
          pos.y + boltHeight * (1 - frac),
          pos.z + (this.nextRand() - 0.5) * 3.1 * jitterWeight,
        );
      }
    }

    const addBoltSegment = (
      a: THREE.Vector3,
      b: THREE.Vector3,
      widthMult: number,
      maxAge: number,
    ): void => {
      spawnEnergyBeam(this.primCtx, {
        from: a,
        to: b,
        outerColor: 0x38bdf8,
        coreColor: 0xf8fafc,
        outerOpacity: 0.92,
        coreOpacity: 0.98,
        outerStartScale: 1.55 * widthMult,
        outerEndScale: 0.15 * widthMult,
        coreStartScale: 0.62 * widthMult,
        coreEndScale: 0.08 * widthMult,
        outerMaxAge: maxAge,
        coreMaxAge: maxAge * 0.78,
        geometry: this.sharedGeos.energyBeam,
        outerLenPad: 0.14,
        coreLenPad: 0.1,
      });
    };

    for (let i = 0; i < segments; i++) {
      const a = nodes[i];
      const b = nodes[i + 1];
      if (!a || !b) continue;
      addBoltSegment(a, b, 1.0, 0.42);
      if (i === 3 || i === 6) {
        this.tempForkEnd.set(
          b.x + (this.nextRand() - 0.5) * 4.5,
          Math.max(pos.y + 0.5, b.y - (2.4 + this.nextRand() * 2.2)),
          b.z + (this.nextRand() - 0.5) * 4.5,
        );
        addBoltSegment(b, this.tempForkEnd, 0.52, 0.3);
      }
    }

    spawnFlashDome(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.35,
      z: pos.z,
      color: 0xe0f2fe,
      opacity: 0.96,
      maxAge: 0.28,
      startScale: safeRadius * 0.85,
      endScale: safeRadius * 2.2,
      vy: 0.3,
      scaleY: 0.85,
    });

    emitSpriteFromPool(
      this.glowSpritePool,
      {
        x: pos.x,
        y: pos.y + 0.4,
        z: pos.z,
        vx: 0,
        vy: 0.6,
        vz: 0,
        gravity: 0,
        maxAge: 0.34,
        startScale: safeRadius * 1.6,
        endScale: safeRadius * 4.2,
        colorHex: 0x7dd3fc,
        baseOpacity: 0.95,
        rotationSpeed: 0,
      },
      this.primCtx.nextRand,
    );
    emitSpriteFromPool(
      this.glowSpritePool,
      {
        x: pos.x,
        y: pos.y + boltHeight * 0.72,
        z: pos.z,
        vx: 0,
        vy: 0,
        vz: 0,
        gravity: 0,
        maxAge: 0.3,
        startScale: 2.8,
        endScale: 5.5,
        colorHex: 0xbae6fd,
        baseOpacity: 0.75,
        rotationSpeed: 0,
      },
      this.primCtx.nextRand,
    );

    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.16,
      z: pos.z,
      color: 0x38bdf8,
      opacity: 0.95,
      vy: 0.25,
      maxAge: 0.48,
      startScale: 0.35,
      endScale: safeRadius * 2.9,
    });
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.16,
      z: pos.z,
      color: 0xfef08a,
      opacity: 0.95,
      vy: 0.25,
      maxAge: 0.36,
      startScale: 0.35,
      endScale: safeRadius * 2.1,
    });

    spawnRadialSparkBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.25,
      z: pos.z,
      count: 20,
      speedMin: 5.2,
      speedRange: 7.8,
      vyMin: 3.4,
      vyRange: 6.0,
      spin: [12, 14, 11],
      gravity: 13.0,
      maxAgeMin: 0.34,
      maxAgeRange: 0.28,
      startScale: 1.4,
      endScale: 0.1,
      scaleVec: [0.85, 1.8, 0.85],
      colorAt: (i) => (i % 3 === 0 ? 0xfde047 : i % 2 === 0 ? 0x38bdf8 : 0xf8fafc),
    });

    spawnRadialSmokeBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.35,
      z: pos.z,
      count: 5,
      spreadMin: 0.5,
      spreadRange: 0,
      horizSpeedMin: 1.4,
      horizSpeedRange: 0,
      vyMin: 1.9,
      vyRange: 1.4,
      gravity: -0.45,
      maxAgeMin: 0.72,
      maxAgeRange: 0.3,
      startScale: 0.85,
      endScale: 2.5,
      baseOpacity: 0.45,
      rotSpeedRange: 1.4,
      colorAt: () => 0xcbe9ff,
    });
  }

  /** Round 3 Overdrive VFX — Meteor Swarm diagonal sky-streak + magma flash. */
  public spawnMeteorImpact(pos: Vec3, radius: number): void {
    if (!isFiniteVec3(pos)) {
      return;
    }
    const safeRadius = Number.isFinite(radius) ? Math.max(1.0, radius) : 3.2;

    this.blastLight.trigger(
      pos.x,
      pos.y + 1.2,
      pos.z,
      0xff7b1a,
      11.5,
      Math.max(20, safeRadius * 7.5),
      0.5,
    );
    this.spawnScorchDecal(pos, safeRadius * 1.15, true);

    const entryAzimuth = this.nextRand() * Math.PI * 2;
    const lateralDist = 10.5 + this.nextRand() * 4.0;
    const skyStart = this.tempOrigin.set(
      pos.x + Math.cos(entryAzimuth) * lateralDist,
      pos.y + 24.0,
      pos.z + Math.sin(entryAzimuth) * lateralDist,
    );
    const groundEnd = this.tempTarget.set(pos.x, pos.y + 0.15, pos.z);
    if (
      spawnEnergyBeam(this.primCtx, {
        from: skyStart,
        to: groundEnd,
        outerColor: 0xff5a1f,
        coreColor: 0xfef08a,
        outerOpacity: 0.86,
        coreOpacity: 0.96,
        outerStartScale: 2.4,
        outerEndScale: 0.2,
        coreStartScale: 0.95,
        coreEndScale: 0.1,
        outerMaxAge: 0.44,
        coreMaxAge: 0.3,
        geometry: this.sharedGeos.energyBeam,
      })
    ) {
      for (let i = 1; i <= 4; i++) {
        const frac = 0.45 + i * 0.12;
        emitSpriteFromPool(
          this.smokeSpritePool,
          {
            x: skyStart.x + (groundEnd.x - skyStart.x) * frac,
            y: skyStart.y + (groundEnd.y - skyStart.y) * frac,
            z: skyStart.z + (groundEnd.z - skyStart.z) * frac,
            vx: (this.nextRand() - 0.5) * 0.9,
            vy: 0.8 + this.nextRand() * 0.7,
            vz: (this.nextRand() - 0.5) * 0.9,
            gravity: -0.25,
            maxAge: 0.75 + this.nextRand() * 0.3,
            startScale: 0.95,
            endScale: 2.6,
            colorHex: i % 2 === 0 ? 0xff7b1a : 0x4b5563,
            baseOpacity: 0.52,
            rotationSpeed: (this.nextRand() - 0.5) * 1.2,
          },
          this.primCtx.nextRand,
        );
      }
    }

    spawnFlashDome(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.28,
      z: pos.z,
      color: 0xff8a1f,
      opacity: 0.92,
      maxAge: 0.46,
      startScale: safeRadius * 0.7,
      endScale: safeRadius * 2.25,
      vy: 0.7,
      scaleY: 0.9,
    });
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.16,
      z: pos.z,
      color: 0xf97316,
      opacity: 0.94,
      vy: 0.25,
      maxAge: 0.56,
      startScale: 0.45,
      endScale: safeRadius * 2.9,
    });

    emitSpriteFromPool(
      this.glowSpritePool,
      {
        x: pos.x,
        y: pos.y + 0.45,
        z: pos.z,
        vx: 0,
        vy: 0.9,
        vz: 0,
        gravity: 0,
        maxAge: 0.36,
        startScale: safeRadius * 1.4,
        endScale: safeRadius * 3.6,
        colorHex: 0xfde047,
        baseOpacity: 0.94,
        rotationSpeed: 0,
      },
      this.primCtx.nextRand,
    );

    spawnRadialShardBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.25,
      z: pos.z,
      count: 18,
      offsetR: 0.35,
      uniformTheta: true,
      elevMin: 0.42,
      elevRange: 0.85,
      speedMin: 5.5,
      speedRange: 7.5,
      vyBoost: 3.8,
      spinRange: 16,
      gravity: 18.5,
      maxAgeMin: 0.85,
      maxAgeRange: 0.5,
      startScale: 1.15,
      endScale: 0.2,
      sxMin: 0.75,
      sxRange: 0.85,
      syMin: 0.65,
      syRange: 0.75,
      szMin: 0.7,
      szRange: 0.8,
      poolAt: (i) => (i % 2 === 0 ? this.dodecaShardPool : this.tetraShardPool),
      colorAt: (i) =>
        i % 4 === 0
          ? 0xd9480f
          : (ROCK_SHARD_PALETTE[i % ROCK_SHARD_PALETTE.length] ?? 0x7a7673),
    });

    spawnRadialSparkBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.3,
      z: pos.z,
      count: 14,
      angleJitter: 0.4,
      speedMin: 4.6,
      speedRange: 6.8,
      vyMin: 4.5,
      vyRange: 6.0,
      spin: [10, 12, 9],
      gravity: 13.0,
      maxAgeMin: 0.55,
      maxAgeRange: 0.35,
      startScale: 1.5,
      endScale: 0.12,
      colorAt: (i) => (i % 2 === 0 ? 0xfbbf24 : 0xff5a1f),
    });

    spawnRadialSmokeBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.3,
      z: pos.z,
      count: 9,
      angleJitter: 0.45,
      spreadMin: 0.3 * safeRadius * 0.55,
      spreadRange: 0.65 * safeRadius * 0.55,
      yJitter: 0.5,
      horizSpeedMin: 1.1,
      horizSpeedRange: 1.4,
      vyMin: 2.2,
      vyRange: 2.4,
      gravity: -0.6,
      maxAgeMin: 1.0,
      maxAgeRange: 0.45,
      startScale: 1.2 + safeRadius * 0.25,
      endScale: 3.6 + safeRadius * 0.65,
      baseOpacity: 0.64,
      rotSpeedRange: 1.1,
      colorAt: (i) => (i % 3 === 0 ? 0x57534e : 0x374151),
    });
  }

  /** Round 4 Overdrive VFX — Singularity Rift (collapsing vortex pull or supernova blast). */
  public spawnSingularityPulse(pos: Vec3, radius: number, isPull: boolean): void {
    if (!isFiniteVec3(pos)) {
      return;
    }
    const safeRadius = Number.isFinite(radius) ? Math.max(1.0, radius) : 4.2;

    this.blastLight.trigger(
      pos.x,
      pos.y + 1.1,
      pos.z,
      isPull ? 0xc084fc : 0xe879f9,
      isPull ? 8.0 : 12.5,
      Math.max(18, safeRadius * 6.0),
      isPull ? 0.48 : 0.6,
    );

    if (isPull) {
      spawnShockwaveRing(this.primCtx, {
        x: pos.x,
        y: pos.y + 0.55,
        z: pos.z,
        color: 0xc084fc,
        opacity: 0.94,
        vy: 0,
        rotX: Math.PI * 0.5,
        rotZ: 0,
        spinY: 4.5,
        maxAge: 0.52,
        startScale: safeRadius * 2.8,
        endScale: 0.22,
      });
      spawnShockwaveRing(this.primCtx, {
        x: pos.x,
        y: pos.y + 0.55,
        z: pos.z,
        color: 0xe879f9,
        opacity: 0.94,
        vy: 0,
        rotX: Math.PI * 0.35,
        rotZ: 0.42,
        spinY: -5.2,
        maxAge: 0.46,
        startScale: safeRadius * 2.2,
        endScale: 0.22,
      });
      spawnFlashDome(this.primCtx, {
        x: pos.x,
        y: pos.y + 0.65,
        z: pos.z,
        color: 0x9333ea,
        opacity: 0.86,
        maxAge: 0.48,
        startScale: safeRadius * 1.45,
        endScale: 0.25,
        vy: 0,
      });

      emitSpriteFromPool(
        this.glowSpritePool,
        {
          x: pos.x,
          y: pos.y + 0.65,
          z: pos.z,
          vx: 0,
          vy: 0,
          vz: 0,
          gravity: 0,
          maxAge: 0.48,
          startScale: safeRadius * 2.5,
          endScale: 0.65,
          colorHex: 0xd946ef,
          baseOpacity: 0.9,
          rotationSpeed: 2.2,
        },
        this.primCtx.nextRand,
      );

      for (let i = 0; i < 20; i++) {
        const theta = (i / 20) * Math.PI * 2 + this.nextRand() * 0.25;
        const elev = (this.nextRand() - 0.3) * 0.7;
        const spawnR = safeRadius * (0.95 + this.nextRand() * 0.55);
        const sx = Math.cos(theta) * Math.cos(elev) * spawnR;
        const sy = Math.sin(elev) * spawnR + 0.5;
        const sz = Math.sin(theta) * Math.cos(elev) * spawnR;
        const dur = 0.36 + this.nextRand() * 0.16;
        emitInstanceFromPool(
          this.sparkPool,
          {
            x: pos.x + sx,
            y: pos.y + sy,
            z: pos.z + sz,
            vx: -sx / dur,
            vy: (0.6 - sy) / dur,
            vz: -sz / dur,
            spinX: 11,
            spinY: 13,
            spinZ: 9,
            gravity: 0,
            maxAge: dur,
            startScale: 1.35,
            endScale: 0.2,
            sx: 1,
            sy: 1,
            sz: 1,
            colorHex: i % 3 === 0 ? 0x38bdf8 : i % 2 === 0 ? 0xe879f9 : 0xa855f7,
          },
          this.primCtx.nextRand,
          this.dummyObj,
          this.scratchColor,
        );
      }
      return;
    }

    spawnFlashDome(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.4,
      z: pos.z,
      color: 0xd946ef,
      opacity: 0.76,
      maxAge: 0.62,
      startScale: 0.6,
      endScale: safeRadius * 2.5,
      vy: 0.35,
    });
    spawnFlashDome(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.4,
      z: pos.z,
      color: 0x38f5ff,
      opacity: 0.9,
      maxAge: 0.42,
      startScale: 0.5,
      endScale: safeRadius * 1.9,
      vy: 0.35,
    });
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.25,
      z: pos.z,
      color: 0xe879f9,
      opacity: 0.95,
      vy: 0.3,
      maxAge: 0.6,
      startScale: 0.4,
      endScale: safeRadius * 3.3,
    });
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.25,
      z: pos.z,
      color: 0x38bdf8,
      opacity: 0.95,
      vy: 0.3,
      maxAge: 0.5,
      startScale: 0.4,
      endScale: safeRadius * 2.7,
    });

    emitSpriteFromPool(
      this.glowSpritePool,
      {
        x: pos.x,
        y: pos.y + 0.5,
        z: pos.z,
        vx: 0,
        vy: 0.8,
        vz: 0,
        gravity: 0,
        maxAge: 0.44,
        startScale: safeRadius * 1.5,
        endScale: safeRadius * 4.4,
        colorHex: 0x7ef9ff,
        baseOpacity: 0.94,
        rotationSpeed: 0,
      },
      this.primCtx.nextRand,
    );

    spawnRadialSparkBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.45,
      z: pos.z,
      count: 24,
      angleJitter: 0.3,
      speedMin: 6.2,
      speedRange: 8.5,
      vyMin: 2.4,
      vyRange: 0,
      elevMin: 0.15,
      elevRange: 0.95,
      spin: [12, 14, 10],
      gravity: 8.5,
      maxAgeMin: 0.58,
      maxAgeRange: 0.42,
      startScale: 1.55,
      endScale: 0.12,
      scaleVec: [1, 1.4, 1],
      colorAt: (i) => (i % 3 === 0 ? 0xf8fafc : i % 2 === 0 ? 0x38bdf8 : 0xe879f9),
    });

    spawnRadialShardBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.3,
      z: pos.z,
      count: 14,
      uniformTheta: true,
      angleJitter: 0.4,
      elevMin: 0.35,
      elevRange: 0.9,
      speedMin: 5.4,
      speedRange: 6.8,
      vyBoost: 3.2,
      spinRange: 16,
      gravity: 17.5,
      maxAgeMin: 0.8,
      maxAgeRange: 0.45,
      startScale: 1.0,
      endScale: 0.15,
      sxMin: 0.65,
      sxRange: 0.7,
      syMin: 0.55,
      syRange: 0.65,
      szMin: 0.6,
      szRange: 0.7,
      poolAt: (i) => (i % 2 === 0 ? this.dodecaShardPool : this.tetraShardPool),
      colorAt: (i) =>
        i % 3 === 0
          ? 0xa855f7
          : (ROCK_SHARD_PALETTE[i % ROCK_SHARD_PALETTE.length] ?? 0x7a7673),
    });

    spawnRadialSmokeBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.4,
      z: pos.z,
      count: 7,
      angleJitter: 0.4,
      spreadMin: 0.6,
      spreadRange: 0,
      horizSpeedMin: 1.8,
      horizSpeedRange: 0,
      vyMin: 1.8,
      vyRange: 1.8,
      gravity: -0.45,
      maxAgeMin: 0.88,
      maxAgeRange: 0.38,
      startScale: 1.1,
      endScale: 3.4,
      baseOpacity: 0.5,
      rotSpeedRange: 1.4,
      colorAt: (i) => (i % 2 === 0 ? 0xd8b4fe : 0xa5f3fc),
    });
  }

  /** Trigger a pooled 3D animated stylized Mushroom Cloud at `pos`. */
  private triggerMushroomCloud(
    pos: Vec3,
    scale: number,
    maxAgeSec: number,
    coreColorHex = 0xff7b1a,
    smokeColorHex = 0xd6cfc7,
  ): void {
    if (this.mushroomCloudSlots.length === 0) return;
    const slot =
      this.mushroomCloudSlots[
        this.mushroomCloudCursor % this.mushroomCloudSlots.length
      ];
    this.mushroomCloudCursor =
      (this.mushroomCloudCursor + 1) % this.mushroomCloudSlots.length;
    if (!slot) return;

    slot.active = true;
    slot.age = 0;
    slot.maxAge = Math.max(1.2, maxAgeSec);
    slot.baseScale = Math.max(0.55, scale);
    slot.group.position.set(pos.x, pos.y - 0.1, pos.z);
    slot.group.rotation.y = this.nextRand() * Math.PI * 2;
    slot.group.scale.setScalar(slot.baseScale);
    slot.group.visible = true;

    const coreU = slot.cloudMat.uniforms.uCoreColor;
    if (coreU && coreU.value instanceof THREE.Color) {
      coreU.value.setHex(coreColorHex);
    }
    const smokeU = slot.cloudMat.uniforms.uSmokeColor;
    if (smokeU && smokeU.value instanceof THREE.Color) {
      smokeU.value.setHex(smokeColorHex);
    }
    const progU = slot.cloudMat.uniforms.uProgress;
    if (progU) progU.value = 0;
    slot.wilsonMat.opacity = 0;
    slot.dustMat.opacity = 0;
  }

  /** Return count of currently active 3D Mushroom Cloud animations (used by tests). */
  public getActiveMushroomCloudCount(): number {
    let count = 0;
    for (const slot of this.mushroomCloudSlots) {
      if (slot.active) count += 1;
    }
    return count;
  }

  /**
   * Standard Arsenal VFX — Tactical Nuke: crisp flash + ground Mach shockwave +
   * sculpted 3D animated Mushroom Cloud with Wilson condensation collar, rising embers, and shards.
   */
  public spawnTacticalNukeExplosion(pos: Vec3, radius = 3.9): void {
    if (!isFiniteVec3(pos)) {
      return;
    }
    const safeRadius = Number.isFinite(radius) ? Math.max(1.8, radius) : 3.9;
    const cloudScale = clamp(safeRadius * 0.34, 0.95, 1.55);

    this.triggerMushroomCloud(pos, cloudScale, 3.1, 0xff8c1a, 0xd8d1c7);

    this.blastLight.trigger(
      pos.x,
      pos.y + 1.6,
      pos.z,
      0xfef08a,
      13.0,
      Math.max(22, safeRadius * 6.8),
      0.72,
    );
    this.spawnScorchDecal(pos, safeRadius * 1.15, true);
    this.spawnCraterSmolder(pos, safeRadius * 1.15, 5.8, true);
    this.spawnRefractionShockwave(pos, safeRadius * 1.25, 0xbef264);

    spawnFlashDome(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.35,
      z: pos.z,
      color: 0xfffbeb,
      opacity: 0.95,
      maxAge: 0.38,
      startScale: safeRadius * 0.68,
      endScale: safeRadius * 2.1,
      vy: 0.9,
      scaleY: 0.95,
      easeOut: true,
    });
    spawnFlashDome(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.45,
      z: pos.z,
      color: 0xff7b1a,
      opacity: 0.72,
      maxAge: 0.72,
      startScale: safeRadius * 0.55,
      endScale: safeRadius * 1.9,
      vy: 2.1,
      scaleY: 1.05,
      easeOut: true,
    });

    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.16,
      z: pos.z,
      color: 0xfef08a,
      opacity: 0.95,
      vy: 0.18,
      maxAge: 0.76,
      startScale: 0.5,
      endScale: safeRadius * 3.15,
      easeOut: true,
    });
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.95,
      z: pos.z,
      color: 0xbef264,
      opacity: 0.86,
      vy: 2.0,
      maxAge: 0.88,
      startScale: 0.55,
      endScale: safeRadius * 2.35,
      easeOut: true,
    });

    // Billowing toroidal crown smoke & rising stem glow sprites layered onto the 3D mushroom
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + this.nextRand() * 0.25;
      const r = (1.1 + this.nextRand() * 1.1) * cloudScale;
      emitSpriteFromPool(
        this.smokeSpritePool,
        {
          x: pos.x + Math.cos(a) * r,
          y: pos.y + 3.2 * cloudScale + this.nextRand() * 0.8,
          z: pos.z + Math.sin(a) * r,
          vx: Math.cos(a) * 1.55,
          vy: 2.8 + this.nextRand() * 1.2,
          vz: Math.sin(a) * 1.55,
          gravity: -0.35,
          drag: 1.25,
          maxAge: 1.75 + this.nextRand() * 0.55,
          startScale: 1.65 * cloudScale,
          endScale: 4.2 * cloudScale,
          colorHex: i % 3 === 0 ? 0xffa94d : 0x52525b,
          endColorHex: 0x3f3f46,
          baseOpacity: 0.68,
          rotationSpeed: (this.nextRand() - 0.5) * 0.9,
          easeOut: true,
        },
        this.primCtx.nextRand,
      );
      if (i % 2 === 0) {
        emitSpriteFromPool(
          this.glowSpritePool,
          {
            x: pos.x + Math.cos(a) * r * 0.72,
            y: pos.y + 2.9 * cloudScale,
            z: pos.z + Math.sin(a) * r * 0.72,
            vx: Math.cos(a) * 1.1,
            vy: 3.1,
            vz: Math.sin(a) * 1.1,
            gravity: -0.35,
            maxAge: 1.2 + this.nextRand() * 0.4,
            startScale: 1.65 * cloudScale,
            endScale: 3.8 * cloudScale,
            colorHex: i % 4 === 0 ? 0xfde047 : 0xff6b1a,
            endColorHex: 0x9a3412,
            baseOpacity: 0.72,
            rotationSpeed: (this.nextRand() - 0.5) * 0.6,
            easeOut: true,
          },
          this.primCtx.nextRand,
        );
      }
    }

    spawnRadialShardBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.25,
      z: pos.z,
      count: 20,
      offsetR: 0.4,
      yJitter: 0.35,
      uniformTheta: true,
      angleJitter: 0.3,
      elevMin: 0.4,
      elevRange: 0.85,
      speedMin: 5.8,
      speedRange: 7.5,
      vyBoost: 4.2,
      spinRange: 16,
      gravity: 18.0,
      maxAgeMin: 0.9,
      maxAgeRange: 0.5,
      startScale: 1.1,
      endScale: 0.16,
      sxMin: 0.65,
      sxRange: 0.85,
      syMin: 0.6,
      syRange: 0.75,
      szMin: 0.6,
      szRange: 0.75,
      poolAt: (i) => (i % 2 === 0 ? this.dodecaShardPool : this.tetraShardPool),
      colorAt: (i) => ROCK_SHARD_PALETTE[i % ROCK_SHARD_PALETTE.length] ?? 0x9a5938,
    });

    spawnRadialSparkBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.35,
      z: pos.z,
      count: 20,
      angleJitter: 0.32,
      speedMin: 5.0,
      speedRange: 7.8,
      vyMin: 5.4,
      vyRange: 6.5,
      spin: [10, 12, 8],
      gravity: 10.5,
      maxAgeMin: 0.7,
      maxAgeRange: 0.45,
      startScale: 1.5,
      endScale: 0.12,
      scaleVec: [0.85, 1.45, 0.85],
      alignToVelocity: true,
      colorAt: (i) => (i % 3 === 0 ? 0xfef08a : i % 2 === 0 ? 0xbef264 : 0xff6b1a),
      endColorAt: () => 0xb91c1c,
    });
  }

  /** Standard Arsenal VFX — Gale Mortar: swirling emerald-gold cyclone-mortar crater detonation. */
  public spawnGaleMortarBurst(pos: Vec3, radius = 2.6): void {
    if (!isFiniteVec3(pos)) return;
    const safeRadius = Number.isFinite(radius) ? Math.max(1.0, radius) : 2.6;
    this.spawnExplosion(pos, safeRadius, false);
    this.spawnRefractionShockwave(pos, safeRadius * 1.05, 0x34d399);

    // Counter-tilted emerald-gold cyclone vortex shock rings spiraling upward from crater
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.25,
      z: pos.z,
      color: 0x34d399,
      opacity: 0.92,
      vy: 2.1,
      rotX: Math.PI * 0.42,
      rotZ: 0.24,
      spinY: 7.5,
      maxAge: 0.56,
      startScale: 0.35,
      endScale: safeRadius * 2.45,
      easeOut: true,
    });
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.5,
      z: pos.z,
      color: 0xfde047,
      opacity: 0.88,
      vy: 3.1,
      rotX: Math.PI * 0.58,
      rotZ: -0.22,
      spinY: -8.2,
      maxAge: 0.48,
      startScale: 0.3,
      endScale: safeRadius * 1.95,
      easeOut: true,
    });

    // Swirling wind-vortex emerald & gold ember tornado ribbons
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const tangentX = -Math.sin(a);
      const tangentZ = Math.cos(a);
      const radial = 0.45 + (i % 3) * 0.28;
      emitInstanceFromPool(
        this.sparkPool,
        {
          x: pos.x + Math.cos(a) * radial,
          y: pos.y + 0.25 + (i % 4) * 0.18,
          z: pos.z + Math.sin(a) * radial,
          vx: (Math.cos(a) * 2.8 + tangentX * 5.2),
          vy: 4.4 + this.nextRand() * 3.4,
          vz: (Math.sin(a) * 2.8 + tangentZ * 5.2),
          spinX: 8,
          spinY: 14,
          spinZ: 8,
          gravity: 5.8,
          drag: 1.4,
          maxAge: 0.48 + this.nextRand() * 0.28,
          startScale: 1.2,
          endScale: 0.1,
          sx: 0.72,
          sy: 1.55,
          sz: 0.72,
          colorHex: i % 2 === 0 ? 0x6ee7b7 : 0xfef08a,
          endColorHex: 0x059669,
          alignToVelocity: true,
        },
        this.primCtx.nextRand,
        this.dummyObj,
        this.scratchColor,
      );
    }
  }

  /** Standard Arsenal VFX — Scatter Bomb bomblet firework fragmentation cascade pop. */
  public spawnScatterBombletBurst(pos: Vec3, radius = 1.65, bombletIdx = 0): void {
    if (!isFiniteVec3(pos)) return;
    const safeRadius = Number.isFinite(radius) ? Math.max(0.85, radius) : 1.65;
    this.spawnExplosion(pos, safeRadius, false);

    const popColors: readonly number[] = [0xfbbf24, 0xf97316, 0xfb7185, 0xfde047, 0x38bdf8];
    const accent = popColors[bombletIdx % popColors.length] ?? 0xfbbf24;
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.22,
      z: pos.z,
      color: accent,
      opacity: 0.94,
      vy: 1.4,
      rotX: Math.PI * (0.36 + (bombletIdx % 3) * 0.14),
      rotZ: (bombletIdx % 2 === 0 ? 1 : -1) * 0.35,
      maxAge: 0.36,
      startScale: 0.22,
      endScale: safeRadius * 2.2,
      easeOut: true,
    });
    spawnRadialSparkBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.25,
      z: pos.z,
      count: 10,
      speedMin: 4.5,
      speedRange: 5.5,
      vyMin: 3.4,
      vyRange: 4.2,
      gravity: 11.5,
      drag: 1.5,
      maxAgeMin: 0.32,
      maxAgeRange: 0.22,
      startScale: 1.15,
      endScale: 0.1,
      scaleVec: [0.7, 1.4, 0.7],
      alignToVelocity: true,
      colorAt: (i) => (i % 2 === 0 ? accent : 0xfffbeb),
      endColorAt: () => 0xea580c,
    });
  }

  /** Standard Arsenal VFX — Burrow Bore eruptive rock-geyser & molten drill breach detonation. */
  public spawnBurrowBoreBreach(pos: Vec3, radius = 2.2): void {
    if (!isFiniteVec3(pos)) return;
    const safeRadius = Number.isFinite(radius) ? Math.max(1.0, radius) : 2.2;
    this.spawnExplosion(pos, safeRadius, false);
    this.spawnCraterSmolder(pos, safeRadius * 1.1, 4.6, true);

    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.18,
      z: pos.z,
      color: 0xff6b1a,
      opacity: 0.94,
      vy: 3.2,
      maxAge: 0.52,
      startScale: 0.4,
      endScale: safeRadius * 2.5,
      easeOut: true,
    });
    // Vertical geyser fountain of glowing magma sparks & shattered stone
    spawnRadialSparkBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.22,
      z: pos.z,
      count: 16,
      speedMin: 2.4,
      speedRange: 3.8,
      vyMin: 7.5,
      vyRange: 6.2,
      elevMin: 0.55,
      elevRange: 0.45,
      gravity: 15.5,
      drag: 1.1,
      maxAgeMin: 0.52,
      maxAgeRange: 0.34,
      startScale: 1.3,
      endScale: 0.12,
      scaleVec: [0.72, 1.55, 0.72],
      alignToVelocity: true,
      colorAt: (i) => (i % 3 === 0 ? 0xfef08a : 0xff6b1a),
      endColorAt: () => 0x991b1b,
    });
  }

  /** Standard Arsenal VFX — Seeker Firefly precision GPS plasma crosshair starburst. */
  public spawnSeekerFireflyBurst(pos: Vec3, radius = 2.0): void {
    if (!isFiniteVec3(pos)) return;
    const safeRadius = Number.isFinite(radius) ? Math.max(1.0, radius) : 2.0;
    this.spawnExplosion(pos, safeRadius * 0.88, false);
    this.spawnRefractionShockwave(pos, safeRadius * 1.15, 0x38f5ff);

    this.blastLight.trigger(pos.x, pos.y + 0.9, pos.z, 0x38f5ff, 9.5, 16, 0.38);

    // Crisscrossing 3D laser crosshair lock rings
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.35,
      z: pos.z,
      color: 0x38f5ff,
      opacity: 0.96,
      vy: 0.25,
      rotX: Math.PI * 0.5,
      maxAge: 0.46,
      startScale: 0.25,
      endScale: safeRadius * 2.55,
      easeOut: true,
    });
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.35,
      z: pos.z,
      color: 0xff3b5c,
      opacity: 0.92,
      vy: 0.25,
      rotX: 0,
      rotZ: Math.PI * 0.25,
      spinY: 6.5,
      maxAge: 0.42,
      startScale: 0.25,
      endScale: safeRadius * 2.15,
      easeOut: true,
    });
    spawnFlashDome(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.35,
      z: pos.z,
      color: 0x7ef9ff,
      opacity: 0.88,
      maxAge: 0.26,
      startScale: 0.45,
      endScale: safeRadius * 1.65,
      vy: 0.2,
      easeOut: true,
    });
    spawnRadialSparkBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.35,
      z: pos.z,
      count: 16,
      speedMin: 5.5,
      speedRange: 7.2,
      vyMin: 2.2,
      vyRange: 4.5,
      gravity: 7.5,
      drag: 1.6,
      maxAgeMin: 0.34,
      maxAgeRange: 0.24,
      startScale: 1.25,
      endScale: 0.1,
      scaleVec: [0.65, 1.65, 0.65],
      alignToVelocity: true,
      colorAt: (i) => (i % 3 === 0 ? 0xffffff : i % 2 === 0 ? 0x38f5ff : 0xf43f5e),
      endColorAt: () => 0x0284c7,
    });
  }

  /** Standard Arsenal VFX — Gravity Mine violet warp-implosion & snap vortex ring. */
  public spawnGravityMineBurst(pos: Vec3, radius = 2.2): void {
    if (!isFiniteVec3(pos)) return;
    const safeRadius = Number.isFinite(radius) ? Math.max(1.2, radius) : 2.2;
    this.spawnExplosion(pos, safeRadius, true);
    this.spawnRefractionShockwave(pos, safeRadius * 1.3, 0xc084fc);

    this.blastLight.trigger(pos.x, pos.y + 0.9, pos.z, 0xc084fc, 9.8, 18, 0.48);

    // Collapsing inward purple vortex ring + tilted cyan-magenta event horizon ring
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.45,
      z: pos.z,
      color: 0xc084fc,
      opacity: 0.96,
      vy: 0,
      rotX: Math.PI * 0.5,
      spinY: 6.2,
      maxAge: 0.44,
      startScale: safeRadius * 2.75,
      endScale: 0.2,
      easeOut: false,
    });
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.45,
      z: pos.z,
      color: 0x38f5ff,
      opacity: 0.9,
      vy: 0.1,
      rotX: Math.PI * 0.34,
      rotZ: 0.45,
      spinY: -7.5,
      maxAge: 0.48,
      startScale: safeRadius * 2.25,
      endScale: 0.18,
      easeOut: false,
    });
    // Inward-vacuuming violet gravity streaks
    for (let i = 0; i < 16; i++) {
      const theta = (i / 16) * Math.PI * 2 + this.nextRand() * 0.25;
      const elev = (this.nextRand() - 0.3) * 0.7;
      const spawnR = safeRadius * (1.1 + this.nextRand() * 0.55);
      const sx = Math.cos(theta) * Math.cos(elev) * spawnR;
      const sy = Math.sin(elev) * spawnR + 0.45;
      const sz = Math.sin(theta) * Math.cos(elev) * spawnR;
      const dur = 0.32 + this.nextRand() * 0.14;
      emitInstanceFromPool(
        this.sparkPool,
        {
          x: pos.x + sx,
          y: pos.y + sy,
          z: pos.z + sz,
          vx: -sx / dur,
          vy: (0.45 - sy) / dur,
          vz: -sz / dur,
          spinX: 10,
          spinY: 12,
          spinZ: 9,
          gravity: 0,
          drag: 0,
          maxAge: dur,
          startScale: 1.25,
          endScale: 0.12,
          sx: 0.65,
          sy: 1.75,
          sz: 0.65,
          colorHex: i % 2 === 0 ? 0xe879f9 : 0x38f5ff,
          alignToVelocity: true,
        },
        this.primCtx.nextRand,
        this.dummyObj,
        this.scratchColor,
      );
    }
  }

  /** Standard Arsenal VFX — Shock Magnet Tesla-cage electromagnetic discharge with jagged 3D arcs. */
  public spawnShockMagnetBurst(pos: Vec3, radius = 1.8): void {
    if (!isFiniteVec3(pos)) return;
    const safeRadius = Number.isFinite(radius) ? Math.max(1.0, radius) : 1.8;
    this.spawnExplosion(pos, safeRadius * 0.9, false);
    this.spawnRefractionShockwave(pos, safeRadius * 1.25, 0x60a5fa);

    this.blastLight.trigger(pos.x, pos.y + 0.9, pos.z, 0x38bdf8, 10.5, 18, 0.42);

    // 5 jagged radial 3D lightning forks leaping outward from the magnetized beacon
    const forkCount = 5;
    for (let f = 0; f < forkCount; f++) {
      const a = (f / forkCount) * Math.PI * 2 + this.nextRand() * 0.4;
      const reach = safeRadius * (1.45 + this.nextRand() * 0.55);
      const midX = pos.x + Math.cos(a) * reach * 0.5 + (this.nextRand() - 0.5) * 0.6;
      const midY = pos.y + 0.65 + this.nextRand() * 0.95;
      const midZ = pos.z + Math.sin(a) * reach * 0.5 + (this.nextRand() - 0.5) * 0.6;
      const endX = pos.x + Math.cos(a) * reach;
      const endY = pos.y + 0.25 + this.nextRand() * 0.65;
      const endZ = pos.z + Math.sin(a) * reach;

      spawnEnergyBeam(this.primCtx, {
        from: this.tempOrigin.set(pos.x, pos.y + 0.4, pos.z),
        to: this.tempTarget.set(midX, midY, midZ),
        outerColor: 0x38bdf8,
        coreColor: 0xfffbeb,
        outerOpacity: 0.92,
        coreOpacity: 0.98,
        outerStartScale: 1.05,
        outerEndScale: 0.14,
        coreStartScale: 0.4,
        coreEndScale: 0.06,
        outerMaxAge: 0.34,
        coreMaxAge: 0.28,
        geometry: this.sharedGeos.energyBeam,
      });
      spawnEnergyBeam(this.primCtx, {
        from: this.tempOrigin.set(midX, midY, midZ),
        to: this.tempTarget.set(endX, endY, endZ),
        outerColor: 0x60a5fa,
        coreColor: 0xe0f2fe,
        outerOpacity: 0.88,
        coreOpacity: 0.96,
        outerStartScale: 0.85,
        outerEndScale: 0.12,
        coreStartScale: 0.32,
        coreEndScale: 0.05,
        outerMaxAge: 0.32,
        coreMaxAge: 0.26,
        geometry: this.sharedGeos.energyBeam,
      });
    }

    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.32,
      z: pos.z,
      color: 0x38bdf8,
      opacity: 0.96,
      vy: 0.45,
      maxAge: 0.48,
      startScale: 0.3,
      endScale: safeRadius * 2.8,
      easeOut: true,
    });
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.65,
      z: pos.z,
      color: 0xfde047,
      opacity: 0.88,
      vy: 1.25,
      rotX: Math.PI * 0.38,
      maxAge: 0.42,
      startScale: 0.25,
      endScale: safeRadius * 2.2,
      easeOut: true,
    });
    spawnRadialSparkBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.4,
      z: pos.z,
      count: 18,
      speedMin: 5.2,
      speedRange: 7.4,
      vyMin: 2.5,
      vyRange: 5.0,
      gravity: 9.0,
      drag: 1.5,
      maxAgeMin: 0.32,
      maxAgeRange: 0.22,
      startScale: 1.2,
      endScale: 0.1,
      scaleVec: [0.65, 1.55, 0.65],
      alignToVelocity: true,
      colorAt: (i) => (i % 3 === 0 ? 0xfef08a : i % 2 === 0 ? 0x38bdf8 : 0xe0f2fe),
      endColorAt: () => 0x1d4ed8,
    });
  }

  /** Standard Arsenal VFX — Mend Brew herbal healing fountain with rising botanical aura rings & droplets. */
  public spawnMendBrewBurst(pos: Vec3): void {
    if (!isFiniteVec3(pos)) return;

    this.blastLight.trigger(pos.x, pos.y + 1.0, pos.z, 0x4ade80, 6.8, 12, 0.48);

    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.18,
      z: pos.z,
      color: 0x4ade80,
      opacity: 0.94,
      vy: 2.4,
      maxAge: 0.58,
      startScale: 0.45,
      endScale: 2.15,
      easeOut: true,
    });
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.55,
      z: pos.z,
      color: 0xfef08a,
      opacity: 0.86,
      vy: 3.1,
      maxAge: 0.48,
      startScale: 0.38,
      endScale: 1.7,
      easeOut: true,
    });

    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + this.nextRand() * 0.3;
      const r = 0.35 + this.nextRand() * 0.45;
      emitInstanceFromPool(
        this.dropletPool,
        {
          x: pos.x + Math.cos(a) * r,
          y: pos.y + 0.25 + this.nextRand() * 0.3,
          z: pos.z + Math.sin(a) * r,
          vx: Math.cos(a) * (0.9 + this.nextRand() * 1.1),
          vy: 3.6 + this.nextRand() * 2.8,
          vz: Math.sin(a) * (0.9 + this.nextRand() * 1.1),
          spinX: 0,
          spinY: 0,
          spinZ: 0,
          gravity: 5.5,
          maxAge: 0.58 + this.nextRand() * 0.28,
          startScale: 1.05,
          endScale: 0.15,
          sx: 0.95,
          sy: 1.35,
          sz: 0.95,
          colorHex: i % 3 === 0 ? 0xfef08a : i % 2 === 0 ? 0x4ade80 : 0x6ee7b7,
        },
        this.primCtx.nextRand,
        this.dummyObj,
        this.scratchColor,
      );
    }
    emitSpriteFromPool(
      this.glowSpritePool,
      {
        x: pos.x,
        y: pos.y + 0.85,
        z: pos.z,
        vx: 0,
        vy: 1.2,
        vz: 0,
        gravity: 0,
        maxAge: 0.45,
        startScale: 1.15,
        endScale: 2.65,
        colorHex: 0x86efac,
        endColorHex: 0x10b981,
        baseOpacity: 0.78,
        rotationSpeed: 0,
        easeOut: true,
      },
      this.primCtx.nextRand,
    );
  }

  /** Round 5 Overdrive VFX — Acorn Nuke blinding flash, mushroom cloud & shockwaves. */
  public spawnAcornNuke(pos: Vec3, radius: number): void {
    if (!isFiniteVec3(pos)) {
      return;
    }
    const safeRadius = Number.isFinite(radius) ? Math.max(1.6, radius) : 5.5;
    this.triggerMushroomCloud(pos, clamp(safeRadius * 0.35, 1.55, 2.35), 3.6, 0xff5a1f, 0xcbd5e1);

    this.blastLight.trigger(
      pos.x,
      pos.y + 2.2,
      pos.z,
      0xffe066,
      15.0,
      Math.max(28, safeRadius * 8.0),
      0.9,
    );
    this.spawnScorchDecal(pos, safeRadius * 1.28, true);
    this.spawnRefractionShockwave(pos, safeRadius * 1.35, 0xffe066);

    spawnFlashDome(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.5,
      z: pos.z,
      color: 0xfffbeb,
      opacity: 0.96,
      maxAge: 0.55,
      startScale: safeRadius * 0.9,
      endScale: safeRadius * 2.8,
      vy: 1.2,
      scaleY: 1.05,
    });
    spawnFlashDome(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.5,
      z: pos.z,
      color: 0xf59e0b,
      opacity: 0.78,
      maxAge: 0.95,
      startScale: safeRadius * 0.75,
      endScale: safeRadius * 2.4,
      vy: 2.6,
      scaleY: 1.05,
    });

    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.22,
      z: pos.z,
      color: 0xfef08a,
      opacity: 0.96,
      vy: 0.2,
      maxAge: 0.92,
      startScale: 0.65,
      endScale: safeRadius * 3.9,
    });
    spawnShockwaveRing(this.primCtx, {
      x: pos.x,
      y: pos.y + 1.4,
      z: pos.z,
      color: 0xff4500,
      opacity: 0.96,
      vy: 2.2,
      maxAge: 1.05,
      startScale: 0.65,
      endScale: safeRadius * 3.1,
    });

    emitSpriteFromPool(
      this.glowSpritePool,
      {
        x: pos.x,
        y: pos.y + 0.8,
        z: pos.z,
        vx: 0,
        vy: 1.4,
        vz: 0,
        gravity: 0,
        maxAge: 0.58,
        startScale: safeRadius * 2.2,
        endScale: safeRadius * 5.6,
        colorHex: 0xfff7cc,
        baseOpacity: 0.98,
        rotationSpeed: 0,
      },
      this.primCtx.nextRand,
    );

    // Towering mushroom cloud stem
    for (let i = 0; i < 8; i++) {
      const frac = i / 7;
      const jitterX = (this.nextRand() - 0.5) * 0.8;
      const jitterZ = (this.nextRand() - 0.5) * 0.8;
      // Expanding toroidal Mach stem collar around base of mushroom cloud
      if (i === 0 || i === 4) {
        spawnShockwaveRing(this.primCtx, {
          x: pos.x,
          y: pos.y + 1.2 + i * 0.75,
          z: pos.z,
          color: i === 0 ? 0xffb74d : 0xfff3c4,
          opacity: 0.88,
          vy: 2.4,
          maxAge: 1.15,
          startScale: 1.4,
          endScale: safeRadius * 2.5,
        });
      }
      emitSpriteFromPool(
        this.glowSpritePool,
        {
          x: pos.x + jitterX,
          y: pos.y + 0.5 + frac * 4.8,
          z: pos.z + jitterZ,
          vx: jitterX * 0.35,
          vy: 4.2 + frac * 2.8,
          vz: jitterZ * 0.35,
          gravity: -0.5,
          maxAge: 1.55 + this.nextRand() * 0.55,
          startScale: 1.7 + frac * 0.6,
          endScale: 3.4 + frac * 1.1,
          colorHex: i % 2 === 0 ? 0xff9f1c : 0xff5a1f,
          endColorHex: 0x7c2d12,
          baseOpacity: 0.88,
          rotationSpeed: (this.nextRand() - 0.5) * 0.8,
        },
        this.primCtx.nextRand,
      );
      emitSpriteFromPool(
        this.smokeSpritePool,
        {
          x: pos.x + jitterX * 1.1,
          y: pos.y + 0.4 + frac * 4.4,
          z: pos.z + jitterZ * 1.1,
          vx: jitterX * 0.45,
          vy: 3.6 + frac * 2.4,
          vz: jitterZ * 0.45,
          gravity: -0.45,
          maxAge: 1.95 + this.nextRand() * 0.6,
          startScale: 1.9 + frac * 0.5,
          endScale: 4.1 + frac * 1.2,
          colorHex: i % 2 === 0 ? 0x9a3412 : 0x451a03,
          endColorHex: 0x27272a,
          baseOpacity: 0.72,
          rotationSpeed: (this.nextRand() - 0.5) * 1.0,
        },
        this.primCtx.nextRand,
      );
    }

    // Mushroom cloud cap
    for (let i = 0; i < 14; i++) {
      const angle = (i / 14) * Math.PI * 2 + this.nextRand() * 0.3;
      const isCrownTop = i >= 10;
      const capDist = isCrownTop
        ? 0.4 + this.nextRand() * 1.2
        : 1.6 + this.nextRand() * 2.2;
      const capBaseY = pos.y + (isCrownTop ? 6.8 : 5.2) + this.nextRand() * 1.4;
      const capColor = i % 3 === 0 ? 0xdc2626 : i % 3 === 1 ? 0xf59e0b : 0x27272a;

      emitSpriteFromPool(
        this.smokeSpritePool,
        {
          x: pos.x + Math.cos(angle) * capDist,
          y: capBaseY,
          z: pos.z + Math.sin(angle) * capDist,
          vx: Math.cos(angle) * (isCrownTop ? 0.8 : 2.1 + this.nextRand() * 1.2),
          vy: (isCrownTop ? 5.2 : 4.1) + this.nextRand() * 1.6,
          vz: Math.sin(angle) * (isCrownTop ? 0.8 : 2.1 + this.nextRand() * 1.2),
          gravity: -0.4,
          maxAge: 2.1 + this.nextRand() * 0.75,
          startScale: 2.4 + this.nextRand() * 1.0,
          endScale: 6.2 + this.nextRand() * 2.2,
          colorHex: capColor,
          baseOpacity: 0.76,
          rotationSpeed: (this.nextRand() - 0.5) * 0.9,
        },
        this.primCtx.nextRand,
      );

      if (i % 2 === 0) {
        emitSpriteFromPool(
          this.glowSpritePool,
          {
            x: pos.x + Math.cos(angle) * capDist * 0.85,
            y: capBaseY + 0.3,
            z: pos.z + Math.sin(angle) * capDist * 0.85,
            vx: Math.cos(angle) * 1.6,
            vy: 4.5 + this.nextRand() * 1.5,
            vz: Math.sin(angle) * 1.6,
            gravity: -0.4,
            maxAge: 1.55 + this.nextRand() * 0.5,
            startScale: 2.2,
            endScale: 5.2,
            colorHex: i % 4 === 0 ? 0xfde047 : 0xff5a1f,
            baseOpacity: 0.72,
            rotationSpeed: (this.nextRand() - 0.5) * 0.7,
          },
          this.primCtx.nextRand,
        );
      }
    }

    spawnRadialShardBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.35,
      z: pos.z,
      count: 28,
      offsetR: 0.55,
      yJitter: 0.4,
      uniformTheta: true,
      angleJitter: 0.28,
      elevMin: 0.38,
      elevRange: 0.9,
      speedMin: 7.2,
      speedRange: 9.5,
      vyBoost: 5.2,
      spinRange: 18,
      gravity: 18.0,
      maxAgeMin: 1.05,
      maxAgeRange: 0.65,
      startScale: 1.25,
      endScale: 0.18,
      sxMin: 0.75,
      sxRange: 0.9,
      syMin: 0.65,
      syRange: 0.85,
      szMin: 0.7,
      szRange: 0.85,
      poolAt: (i) => (i % 2 === 0 ? this.dodecaShardPool : this.tetraShardPool),
      colorAt: (i) => ROCK_SHARD_PALETTE[i % ROCK_SHARD_PALETTE.length] ?? 0x9a5938,
    });

    spawnRadialSparkBurst(this.primCtx, {
      x: pos.x,
      y: pos.y + 0.45,
      z: pos.z,
      count: 24,
      angleJitter: 0.3,
      speedMin: 6.2,
      speedRange: 9.8,
      vyMin: 6.5,
      vyRange: 8.5,
      spin: [11, 13, 9],
      gravity: 11.0,
      maxAgeMin: 0.85,
      maxAgeRange: 0.65,
      startScale: 1.8,
      endScale: 0.14,
      scaleVec: [1, 1.4, 1],
      colorAt: (i) => (i % 3 === 0 ? 0xfef08a : i % 2 === 0 ? 0xff6b1a : 0xef4444),
    });
  }

  /** Spawn a pressurized vertical Thermal Steam Geyser eruption plume & sky-cyan launch ring. */
  public spawnGeyserBurst(position: Vec3): void {
    if (!isFiniteVec3(position)) {
      return;
    }

    spawnShockwaveRing(this.primCtx, {
      x: position.x,
      y: position.y + 0.15,
      z: position.z,
      color: 0x7ef9ff,
      opacity: 0.9,
      vy: 4.5,
      maxAge: 0.52,
      startScale: 0.55,
      endScale: 2.6,
    });

    emitSpriteFromPool(
      this.glowSpritePool,
      {
        x: position.x,
        y: position.y + 0.4,
        z: position.z,
        vx: 0,
        vy: 2.2,
        vz: 0,
        gravity: 0,
        maxAge: 0.36,
        startScale: 1.4,
        endScale: 3.1,
        colorHex: 0x6ef7ff,
        baseOpacity: 0.72,
        rotationSpeed: 0,
      },
      this.primCtx.nextRand,
    );

    spawnRadialSmokeBurst(this.primCtx, {
      x: position.x,
      y: position.y + 0.25,
      z: position.z,
      count: 12,
      angleJitter: 0.35,
      spreadMin: 0.25,
      spreadRange: 0,
      yStep: 0.12,
      horizSpeedMin: 0.4,
      horizSpeedRange: 0.9,
      vyMin: 7.5,
      vyRange: 5.5,
      gravity: 2.5,
      maxAgeMin: 0.72,
      maxAgeRange: 0.4,
      startScale: 1.05,
      endScale: 3.1,
      baseOpacity: 0.58,
      rotSpeedRange: 1.4,
      colorAt: (i) => (i % 3 === 0 ? 0xc2fbff : 0xf4ffff),
    });

    for (let i = 0; i < 10; i++) {
      const a = this.nextRand() * Math.PI * 2;
      emitInstanceFromPool(
        this.dropletPool,
        {
          x: position.x,
          y: position.y + 0.3,
          z: position.z,
          vx: Math.cos(a) * (1.2 + this.nextRand() * 1.8),
          vy: 9.5 + this.nextRand() * 5.0,
          vz: Math.sin(a) * (1.2 + this.nextRand() * 1.8),
          spinX: 0,
          spinY: 0,
          spinZ: 0,
          gravity: 15.0,
          maxAge: 0.75 + this.nextRand() * 0.35,
          startScale: 1.0,
          endScale: 0.2,
          sx: 1,
          sy: 1.4,
          sz: 1,
          colorHex: 0x76f7ff,
        },
        this.primCtx.nextRand,
        this.dummyObj,
        this.scratchColor,
      );
    }
  }

  /**
   * Spawn a turquoise ocean splash spray, 3D animated water-crown column, and surface foam ripple(s).
   * `intensity` scales geyser height, droplet volume, and adds a secondary concentric whitewater foam crown on big impacts/KOs.
   */
  public spawnSplash(position: Vec3, intensity = 1): void {
    if (!isFiniteVec3(position)) {
      return;
    }
    const scale = clamp(Number.isFinite(intensity) ? intensity : 1, 0.7, 2.1);

    if (this.waterCrownSlots.length > 0) {
      const slot =
        this.waterCrownSlots[this.waterCrownCursor % this.waterCrownSlots.length];
      this.waterCrownCursor =
        (this.waterCrownCursor + 1) % this.waterCrownSlots.length;
      if (slot) {
        slot.active = true;
        slot.age = 0;
        slot.maxAge = 0.48 + (scale - 1) * 0.14;
        slot.intensity = scale;
        slot.mesh.position.set(position.x, position.y + 0.02, position.z);
        slot.mesh.rotation.y = this.nextRand() * Math.PI * 2;
        slot.mesh.scale.set(0.65 * scale, 0.35 * scale, 0.65 * scale);
        slot.material.opacity = Math.min(0.92, 0.76 + (scale - 1) * 0.12);
        slot.mesh.visible = true;
      }
    }

    spawnShockwaveRing(this.primCtx, {
      x: position.x,
      y: position.y + 0.05,
      z: position.z,
      color: 0xe6ffff,
      opacity: 0.88,
      additive: false,
      vy: 0.02,
      maxAge: 0.72 + (scale - 1) * 0.16,
      startScale: 0.4 * scale,
      endScale: 3.1 * scale,
    });

    // Heavy shells & Ring-Out KO plunges emit a second expanding outer whitewater surf ring
    if (scale >= 1.25) {
      spawnShockwaveRing(this.primCtx, {
        x: position.x,
        y: position.y + 0.04,
        z: position.z,
        color: 0x99f6e4,
        opacity: 0.62,
        additive: false,
        vy: 0.015,
        maxAge: 0.94,
        startScale: 0.65 * scale,
        endScale: 4.35 * scale,
      });
    }

    spawnRadialSmokeBurst(this.primCtx, {
      x: position.x,
      y: position.y + 0.35 * scale,
      z: position.z,
      count: scale >= 1.35 ? 6 : 4,
      spreadMin: 0.35 * scale,
      spreadRange: 0.25 * scale,
      horizSpeedMin: 1.1 * scale,
      horizSpeedRange: 0.45 * scale,
      vyMin: 2.4 * scale,
      vyRange: 1.45 * scale,
      gravity: 3.5,
      maxAgeMin: 0.58 + (scale - 1) * 0.12,
      maxAgeRange: 0.08,
      startScale: 0.9 * scale,
      endScale: 2.35 * scale,
      baseOpacity: 0.52,
      rotSpeedRange: 0.8,
      colorAt: () => 0xdffeff,
    });

    const dropletCount = Math.min(26, Math.max(10, Math.round(14 * scale)));
    for (let i = 0; i < dropletCount; i++) {
      const angle = (i / dropletCount) * Math.PI * 2 + this.nextRand() * 0.35;
      const radialSpeed = (1.6 + this.nextRand() * 2.6) * (0.75 + 0.32 * scale);
      emitInstanceFromPool(
        this.dropletPool,
        {
          x: position.x,
          y: position.y + 0.08,
          z: position.z,
          vx: Math.cos(angle) * radialSpeed,
          vy: (4.2 + this.nextRand() * 3.4) * (0.72 + 0.36 * scale),
          vz: Math.sin(angle) * radialSpeed,
          spinX: 0,
          spinY: 0,
          spinZ: 0,
          gravity: 16.5,
          maxAge: 0.65 + this.nextRand() * 0.35,
          startScale: 0.92 + 0.18 * scale,
          endScale: 0.2,
          sx: 1,
          sy: 1.3,
          sz: 1,
          colorHex: i % 2 === 0 ? 0x62f2ff : 0xe4ffff,
        },
        this.primCtx.nextRand,
        this.dummyObj,
        this.scratchColor,
      );
    }
  }

  /** Spawn a glowing 3D emerald-cyan vine/rope tether beam between grapple origin and anchor. */
  public spawnGrappleBeam(from: Vec3, to: Vec3): void {
    if (!isFiniteVec3(from) || !isFiniteVec3(to)) {
      return;
    }
    const start = this.tempOrigin.set(from.x, from.y + 0.55, from.z);
    const end = this.tempTarget.set(to.x, to.y + 0.45, to.z);
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const dz = end.z - start.z;
    const dist = Math.hypot(dx, dy, dz);
    if (!Number.isFinite(dist) || dist < 0.1) {
      return;
    }

    spawnEnergyBeam(this.primCtx, {
      from: start,
      to: end,
      outerColor: 0x34d399,
      coreColor: 0xd1fae5,
      outerOpacity: 0.9,
      coreOpacity: 0.95,
      outerStartScale: 1.25,
      outerEndScale: 0.2,
      coreStartScale: 0.45,
      coreEndScale: 0.08,
      outerMaxAge: 0.68,
      coreMaxAge: 0.54,
      geometry: this.sharedGeos.grappleBeam,
      additive: false,
    });

    for (const pt of [start, end]) {
      spawnShockwaveRing(this.primCtx, {
        x: pt.x,
        y: pt.y,
        z: pt.z,
        color: 0x6ee7b7,
        opacity: 0.92,
        vy: 0.2,
        maxAge: 0.45,
        startScale: 0.35,
        endScale: 1.45,
      });
      emitSpriteFromPool(
        this.glowSpritePool,
        {
          x: pt.x,
          y: pt.y,
          z: pt.z,
          vx: 0,
          vy: 0.25,
          vz: 0,
          gravity: 0,
          maxAge: 0.32,
          startScale: 0.9,
          endScale: 1.85,
          colorHex: 0x6ee7b7,
          baseOpacity: 0.78,
          rotationSpeed: 0,
        },
        this.primCtx.nextRand,
      );
    }

    const sparkCount = Math.min(10, Math.max(4, Math.floor(dist / 2.2)));
    for (let i = 0; i < sparkCount; i++) {
      const frac = (i + 0.5) / sparkCount;
      emitInstanceFromPool(
        this.sparkPool,
        {
          x: start.x + dx * frac,
          y: start.y + dy * frac,
          z: start.z + dz * frac,
          vx: (this.nextRand() - 0.5) * 1.4,
          vy: 0.6 + this.nextRand() * 1.2,
          vz: (this.nextRand() - 0.5) * 1.4,
          spinX: 6,
          spinY: 7,
          spinZ: 5,
          gravity: 3.2,
          maxAge: 0.45 + this.nextRand() * 0.25,
          startScale: 1.15,
          endScale: 0.1,
          sx: 1,
          sy: 1,
          sz: 1,
          colorHex: i % 2 === 0 ? 0x34d399 : 0x5eead4,
        },
        this.primCtx.nextRand,
        this.dummyObj,
        this.scratchColor,
      );
    }
  }

  /** Maintain a live taut glowing 3D vine tether with sculpted 3-prong grappling hook claw head. */
  public setGrappleTether(id: string, from: Vec3 | null, to?: Vec3): void {
    const existing = this.grappleTethers.get(id);

    if (!from || !to || !isFiniteVec3(from) || !isFiniteVec3(to)) {
      if (existing) {
        this.group.remove(existing.group);
        disposeObjectMaterialsOnly(existing.group);
        this.grappleTethers.delete(id);
      }
      return;
    }

    const start = this.tempOrigin.set(from.x, from.y + 0.55, from.z);
    const end = this.tempTarget.set(to.x, to.y + 0.45, to.z);
    const delta = this.tempVec.subVectors(end, start);
    const dist = delta.length();
    if (!Number.isFinite(dist) || dist < 0.08) {
      this.setGrappleTether(id, null);
      return;
    }

    let tether = existing;
    if (!tether) {
      tether = createGrappleTetherVisual(id, this.sharedGeos);
      this.group.add(tether.group);
      this.grappleTethers.set(id, tether);
    }

    const dir = this.tempDir.copy(delta).divideScalar(dist);
    tether.group.position.copy(start).addScaledVector(delta, 0.5);
    tether.group.quaternion.setFromUnitVectors(UP_Y, dir);
    tether.outer.scale.set(1.15, dist, 1.15);
    tether.core.scale.set(0.42, dist, 0.42);
    tether.hookHead.position.set(0, dist * 0.5, 0);
  }

  /** Emit a crisp emerald/gold metallic latch spark burst + small shock ring. */
  public spawnGrappleLatchSpark(position: Vec3): void {
    if (!isFiniteVec3(position)) {
      return;
    }

    spawnShockwaveRing(this.primCtx, {
      x: position.x,
      y: position.y + 0.35,
      z: position.z,
      color: 0x6ee7b7,
      opacity: 0.94,
      vy: 0.15,
      maxAge: 0.34,
      startScale: 0.25,
      endScale: 1.38,
    });

    emitSpriteFromPool(
      this.glowSpritePool,
      {
        x: position.x,
        y: position.y + 0.35,
        z: position.z,
        vx: 0,
        vy: 0.2,
        vz: 0,
        gravity: 0,
        maxAge: 0.22,
        startScale: 0.65,
        endScale: 1.45,
        colorHex: 0xfde047,
        baseOpacity: 0.9,
        rotationSpeed: 0,
      },
      this.primCtx.nextRand,
    );

    spawnRadialSparkBurst(this.primCtx, {
      x: position.x,
      y: position.y + 0.35,
      z: position.z,
      count: 12,
      speedMin: 2.8,
      speedRange: 4.2,
      vyMin: 2.0,
      vyRange: 3.4,
      spin: [9, 11, 8],
      gravity: 11.5,
      maxAgeMin: 0.28,
      maxAgeRange: 0.2,
      startScale: 1.15,
      endScale: 0.1,
      colorAt: (i) => (i % 3 === 0 ? 0xfde047 : i % 2 === 0 ? 0x34d399 : 0x6ee7b7),
    });
  }

  /** Spray jagged rock shards, hot orange drill sparks, and warm dust plumes backward out of a Burrow Bore tunnel. */
  public spawnBoreDebris(position: Vec3, direction: Vec3): void {
    if (!isFiniteVec3(position)) {
      return;
    }
    const dir = this.resolveUnitDirection(direction, this.tempDir);
    buildOrthonormalBasis(dir, this.tempRight, this.tempUp);

    for (let i = 0; i < 7; i++) {
      const pool = i % 2 === 0 ? this.dodecaShardPool : this.tetraShardPool;
      const angle = (i / 7) * Math.PI * 2 + this.nextRand() * 0.5;
      const radial = 0.28 + this.nextRand() * 0.58;
      const speed = 3.8 + this.nextRand() * 4.6;
      const cosA = Math.cos(angle) * radial;
      const sinA = Math.sin(angle) * radial;
      emitInstanceFromPool(
        pool,
        {
          x: position.x - dir.x * 0.25,
          y: position.y - dir.y * 0.25,
          z: position.z - dir.z * 0.25,
          vx: (-dir.x + this.tempRight.x * cosA + this.tempUp.x * sinA) * speed,
          vy: (-dir.y + this.tempRight.y * cosA + this.tempUp.y * sinA) * speed + 1.6,
          vz: (-dir.z + this.tempRight.z * cosA + this.tempUp.z * sinA) * speed,
          spinX: (this.nextRand() - 0.5) * 18,
          spinY: (this.nextRand() - 0.5) * 18,
          spinZ: (this.nextRand() - 0.5) * 18,
          gravity: 17.5,
          maxAge: 0.52 + this.nextRand() * 0.34,
          startScale: 0.72,
          endScale: 0.1,
          sx: 0.55 + this.nextRand() * 0.65,
          sy: 0.45 + this.nextRand() * 0.55,
          sz: 0.5 + this.nextRand() * 0.6,
          colorHex: ROCK_SHARD_PALETTE[i % ROCK_SHARD_PALETTE.length] ?? 0x9a5938,
        },
        this.primCtx.nextRand,
        this.dummyObj,
        this.scratchColor,
      );
    }

    for (let i = 0; i < 9; i++) {
      const angle = this.nextRand() * Math.PI * 2;
      const radial = 0.35 + this.nextRand() * 0.72;
      const speed = 5.2 + this.nextRand() * 5.8;
      const cosA = Math.cos(angle) * radial;
      const sinA = Math.sin(angle) * radial;
      emitInstanceFromPool(
        this.sparkPool,
        {
          x: position.x - dir.x * 0.2,
          y: position.y - dir.y * 0.2,
          z: position.z - dir.z * 0.2,
          vx: (-dir.x + this.tempRight.x * cosA + this.tempUp.x * sinA) * speed,
          vy: (-dir.y + this.tempRight.y * cosA + this.tempUp.y * sinA) * speed + 1.1,
          vz: (-dir.z + this.tempRight.z * cosA + this.tempUp.z * sinA) * speed,
          spinX: 12,
          spinY: 14,
          spinZ: 10,
          gravity: 12.0,
          maxAge: 0.26 + this.nextRand() * 0.22,
          startScale: 1.15,
          endScale: 0.1,
          sx: 1,
          sy: 1,
          sz: 1,
          colorHex: i % 3 === 0 ? 0xfde047 : 0xff7b1a,
        },
        this.primCtx.nextRand,
        this.dummyObj,
        this.scratchColor,
      );
    }

    for (let i = 0; i < 4; i++) {
      const angle = (i / 4) * Math.PI * 2 + this.nextRand() * 0.6;
      const radial = 0.35 + this.nextRand() * 0.35;
      const speed = 1.6 + this.nextRand() * 1.4;
      const cosA = Math.cos(angle) * radial;
      const sinA = Math.sin(angle) * radial;
      emitSpriteFromPool(
        this.smokeSpritePool,
        {
          x: position.x - dir.x * 0.35,
          y: position.y - dir.y * 0.35,
          z: position.z - dir.z * 0.35,
          vx: (-dir.x + this.tempRight.x * cosA + this.tempUp.x * sinA) * speed,
          vy: (-dir.y + this.tempRight.y * cosA + this.tempUp.y * sinA) * speed + 0.9,
          vz: (-dir.z + this.tempRight.z * cosA + this.tempUp.z * sinA) * speed,
          gravity: -0.35,
          maxAge: 0.55 + this.nextRand() * 0.3,
          startScale: 0.55,
          endScale: 1.85,
          colorHex: i % 2 === 0 ? 0xc7a37e : 0x9e8268,
          baseOpacity: 0.5,
          rotationSpeed: (this.nextRand() - 0.5) * 1.4,
        },
        this.primCtx.nextRand,
      );
    }
  }

  /** Spawn a directional Gale Scatter wind-shotgun blast along `direction`. */
  public spawnWindShotgunBlast(
    origin: Vec3,
    direction: Vec3,
    reach = GALE_SCATTER_REACH,
  ): void {
    if (!isFiniteVec3(origin)) {
      return;
    }
    const safeReach =
      Number.isFinite(reach) && reach > 0.5 ? reach : GALE_SCATTER_REACH;
    const dir = this.resolveUnitDirection(direction, this.tempDir);
    buildOrthonormalBasis(dir, this.tempRight, this.tempUp);

    const ringQuat = this.tempQuat.setFromUnitVectors(FORWARD_Z, dir);
    const ringColors: readonly number[] = [0xe0faff, 0x7ef9ff, 0xfda4af, 0xf8fafc];

    for (let i = 0; i < 4; i++) {
      const frac = i / 3;
      const maxAge = 0.22 + frac * 0.2;
      const travelDist = safeReach * (0.5 + frac * 0.5);
      const speed = travelDist / maxAge;
      const coneEndRadius = travelDist * GALE_SCATTER_CONE_TAN;
      spawnShockwaveRing(this.primCtx, {
        x: origin.x + dir.x * (0.35 + frac * 0.4),
        y: origin.y + dir.y * (0.35 + frac * 0.4),
        z: origin.z + dir.z * (0.35 + frac * 0.4),
        color: ringColors[i] ?? 0xe0faff,
        opacity: 0.8 - frac * 0.12,
        vx: dir.x * speed,
        vy: dir.y * speed,
        vz: dir.z * speed,
        quaternion: ringQuat,
        maxAge,
        startScale: 0.38 + frac * 0.16,
        endScale: Math.max(1.25, coneEndRadius * 2.0),
      });
    }

    emitSpriteFromPool(
      this.glowSpritePool,
      {
        x: origin.x + dir.x * 0.45,
        y: origin.y + dir.y * 0.45,
        z: origin.z + dir.z * 0.45,
        vx: dir.x * 2.2,
        vy: dir.y * 2.2,
        vz: dir.z * 2.2,
        gravity: 0,
        maxAge: 0.2,
        startScale: 0.85,
        endScale: 2.1,
        colorHex: 0xbef8ff,
        baseOpacity: 0.78,
        rotationSpeed: 0,
      },
      this.primCtx.nextRand,
    );

    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2 + this.nextRand() * 0.32;
      const radialMag = (0.18 + this.nextRand() * 0.82) * GALE_SCATTER_CONE_TAN;
      const cosA = Math.cos(angle) * radialMag;
      const sinA = Math.sin(angle) * radialMag;
      const rawX = dir.x + this.tempRight.x * cosA + this.tempUp.x * sinA;
      const rawY = dir.y + this.tempRight.y * cosA + this.tempUp.y * sinA;
      const rawZ = dir.z + this.tempRight.z * cosA + this.tempUp.z * sinA;
      const norm = Math.hypot(rawX, rawY, rawZ) || 1;
      const speed = 13.5 + this.nextRand() * 11.5;

      emitInstanceFromPool(
        this.sparkPool,
        {
          x: origin.x + dir.x * 0.35,
          y: origin.y + dir.y * 0.35,
          z: origin.z + dir.z * 0.35,
          vx: (rawX / norm) * speed,
          vy: (rawY / norm) * speed,
          vz: (rawZ / norm) * speed,
          spinX: 6,
          spinY: 8,
          spinZ: 7,
          gravity: 0.6,
          maxAge: 0.2 + this.nextRand() * 0.18,
          startScale: 1.2,
          endScale: 0.14,
          sx: 0.75,
          sy: 0.75,
          sz: 1.9,
          colorHex: i % 4 === 0 ? 0xfda4af : i % 2 === 0 ? 0xffffff : 0x7ef9ff,
        },
        this.primCtx.nextRand,
        this.dummyObj,
        this.scratchColor,
      );
    }

    for (let i = 0; i < 6; i++) {
      const angle = (i / 6) * Math.PI * 2 + this.nextRand() * 0.5;
      const radialMag = (0.25 + this.nextRand() * 0.65) * GALE_SCATTER_CONE_TAN;
      const cosA = Math.cos(angle) * radialMag;
      const sinA = Math.sin(angle) * radialMag;
      const speed = 6.5 + this.nextRand() * 5.2;

      emitSpriteFromPool(
        this.smokeSpritePool,
        {
          x: origin.x + dir.x * 0.55,
          y: origin.y + dir.y * 0.55,
          z: origin.z + dir.z * 0.55,
          vx: (dir.x + this.tempRight.x * cosA + this.tempUp.x * sinA) * speed,
          vy: (dir.y + this.tempRight.y * cosA + this.tempUp.y * sinA) * speed + 0.45,
          vz: (dir.z + this.tempRight.z * cosA + this.tempUp.z * sinA) * speed,
          gravity: -0.4,
          maxAge: 0.36 + this.nextRand() * 0.2,
          startScale: 0.65,
          endScale: 2.25,
          colorHex: i % 3 === 0 ? 0xffe4e6 : 0xe8fcff,
          baseOpacity: 0.44,
          rotationSpeed: (this.nextRand() - 0.5) * 2.2,
        },
        this.primCtx.nextRand,
      );
    }
  }

  /** Spawn a crisp mid-air canister-split pop burst for the Scatter Bomb. */
  public spawnScatterSplit(position: Vec3): void {
    if (!isFiniteVec3(position)) {
      return;
    }

    emitSpriteFromPool(
      this.glowSpritePool,
      {
        x: position.x,
        y: position.y + 0.14,
        z: position.z,
        vx: 0,
        vy: 0.4,
        vz: 0,
        gravity: 0,
        maxAge: 0.24,
        startScale: 1.1,
        endScale: 2.85,
        colorHex: 0xfbbf24,
        baseOpacity: 0.96,
        rotationSpeed: 0,
      },
      this.primCtx.nextRand,
    );

    spawnShockwaveRing(this.primCtx, {
      x: position.x,
      y: position.y + 0.12,
      z: position.z,
      color: 0xf59e0b,
      opacity: 0.94,
      vy: 0.2,
      maxAge: 0.36,
      startScale: 0.32,
      endScale: 2.4,
    });

    spawnRadialSmokeBurst(this.primCtx, {
      x: position.x,
      y: position.y + 0.12,
      z: position.z,
      count: 4,
      angleJitter: 0.55,
      spreadMin: 0.18,
      spreadRange: 0,
      yJitter: 0.18,
      horizSpeedMin: 1.4,
      horizSpeedRange: 1.1,
      vyMin: 1.2,
      vyRange: 1.1,
      gravity: -0.35,
      maxAgeMin: 0.58,
      maxAgeRange: 0.25,
      startScale: 0.62,
      endScale: 1.85,
      baseOpacity: 0.58,
      rotSpeedRange: 1.5,
      colorAt: (i) => (i % 2 === 0 ? 0x3b4252 : 0x525a6b),
    });

    spawnRadialSparkBurst(this.primCtx, {
      x: position.x,
      y: position.y + 0.14,
      z: position.z,
      count: 10,
      speedMin: 3.8,
      speedRange: 4.6,
      vyMin: 2.6,
      vyRange: 3.8,
      spin: [10, 12, 9],
      gravity: 11.5,
      maxAgeMin: 0.34,
      maxAgeRange: 0.22,
      startScale: 1.25,
      endScale: 0.12,
      colorAt: (i) => (i % 3 === 0 ? 0xfde047 : i % 2 === 0 ? 0xf59e0b : 0xd97706),
    });
  }

  /** Spawn a metallic orange-gold bounce spark burst + light dust puffs. */
  public spawnScatterBounceSpark(position: Vec3): void {
    if (!isFiniteVec3(position)) {
      return;
    }

    spawnRadialSparkBurst(this.primCtx, {
      x: position.x,
      y: position.y + 0.1,
      z: position.z,
      count: 6,
      angleJitter: 0.45,
      speedMin: 2.4,
      speedRange: 3.2,
      vyMin: 2.2,
      vyRange: 2.6,
      spin: [9, 11, 8],
      gravity: 12.0,
      maxAgeMin: 0.24,
      maxAgeRange: 0.16,
      startScale: 1.05,
      endScale: 0.1,
      colorAt: (i) => (i % 2 === 0 ? 0xfbbf24 : 0xf97316),
    });

    spawnRadialSmokeBurst(this.primCtx, {
      x: position.x,
      y: position.y + 0.12,
      z: position.z,
      count: 2,
      angleJitter: 0.8,
      spreadMin: 0.14,
      spreadRange: 0,
      horizSpeedMin: 0.9,
      horizSpeedRange: 0,
      vyMin: 0.85,
      vyRange: 0.55,
      gravity: -0.2,
      maxAgeMin: 0.44,
      maxAgeRange: 0.18,
      startScale: 0.45,
      endScale: 1.35,
      baseOpacity: 0.44,
      rotSpeedRange: 1.2,
      colorAt: () => 0xd6c7b2,
    });
  }

  /** Synchronize color-coded Evo DNA, Coin Cache, and Super Gadget air-drop crates & parachutes. */
  public syncEvoPods(pods: readonly EvoPodState[], elapsedSec: number): void {
    const activeIds = this.activeSyncIds;
    activeIds.clear();
    const t = Number.isFinite(elapsedSec) ? elapsedSec : 0;

    for (const pod of pods) {
      if (pod.collected || !isFiniteVec3(pod.position)) {
        continue;
      }
      activeIds.add(pod.id);
      const kind = pod.kind ?? "evo_dna";

      let visual = this.evoPods.get(pod.id);
      if (!visual || visual.group.userData.podKind !== kind) {
        if (visual) {
          this.evoPodGroup.remove(visual.group);
          disposeObjectTree(visual.group);
        }
        visual = createEvoPodVisual(pod.id, kind, this.glowTexture);
        this.evoPods.set(pod.id, visual);
        this.evoPodGroup.add(visual.group);
      }

      const bob = pod.parachuting ? 0 : Math.sin(t * 3.4) * 0.12;
      visual.group.position.set(
        pod.position.x,
        pod.position.y + 0.34 + bob,
        pod.position.z,
      );
      visual.podCore.rotation.y = t * 1.8;
      if (visual.orbitShardsGroup) {
        visual.orbitShardsGroup.visible = !pod.parachuting;
        visual.orbitShardsGroup.rotation.y = -t * 2.35;
      }
      visual.parachuteGroup.visible = pod.parachuting;
      if (pod.parachuting) {
        visual.parachuteGroup.rotation.z = Math.sin(t * 2.6) * 0.14;
      }
      visual.beaconMesh.visible = !pod.parachuting;
      if (
        !pod.parachuting &&
        visual.beaconMesh.material instanceof THREE.MeshBasicMaterial
      ) {
        visual.beaconMesh.material.opacity = 0.22 + Math.sin(t * 4.0) * 0.1;
      }
      if (visual.groundPoolMesh) {
        visual.groundPoolMesh.visible = !pod.parachuting;
        if (!pod.parachuting) {
          visual.groundPoolMesh.position.y = -0.28 - bob;
          const poolPulse = 0.5 + 0.5 * Math.sin(t * 3.6);
          const poolScale = 0.92 + poolPulse * 0.16;
          visual.groundPoolMesh.scale.set(poolScale, poolScale, 1);
          if (visual.groundPoolMesh.material instanceof THREE.MeshBasicMaterial) {
            visual.groundPoolMesh.material.opacity = 0.28 + poolPulse * 0.2;
          }
        }
      }
    }

    for (const [id, visual] of this.evoPods.entries()) {
      if (!activeIds.has(id)) {
        this.evoPodGroup.remove(visual.group);
        disposeObjectTree(visual.group);
        this.evoPods.delete(id);
      }
    }
  }

  /** Resize atmospheric wind-ribbon and sunlit pollen bounds for Duel (60m) vs Grand (144m) worlds. */
  public setWorldBounds(
    worldWidth: number,
    worldHeight: number,
    worldDepth: number,
  ): void {
    const safeW = Number.isFinite(worldWidth) && worldWidth > 10 ? worldWidth : WORLD_SPAN_X;
    const safeH = Number.isFinite(worldHeight) && worldHeight > 10 ? worldHeight : WORLD_SPAN_Y;
    const safeD = Number.isFinite(worldDepth) && worldDepth > 10 ? worldDepth : WORLD_SPAN_Z;

    this.worldSpanX = safeW;
    this.worldSpanY = safeH;
    this.worldSpanZ = safeD;
    this.lastRibbonWindX = Number.NaN;

    for (let i = 0; i < this.windRibbons.length; i++) {
      const ribbon = this.windRibbons[i];
      if (!ribbon) continue;
      ribbon.position.set(
        2 + this.nextRand() * (safeW - 4),
        Math.max(5.5, safeH * 0.26) + this.nextRand() * (safeH * 0.56),
        2 + this.nextRand() * (safeD - 4),
      );
      this.dummyObj.position.copy(ribbon.position);
      this.dummyObj.quaternion.identity();
      this.dummyObj.scale.set(1, 1, 1);
      this.dummyObj.updateMatrix();
      this.windRibbonInstanced.setMatrixAt(i, this.dummyObj.matrix);
    }
    this.windRibbonInstanced.instanceMatrix.needsUpdate = true;

    const pollenPos = this.pollenPoints.geometry.getAttribute("position");
    if (pollenPos instanceof THREE.BufferAttribute) {
      for (let i = 0; i < POLLEN_MOTE_COUNT; i++) {
        pollenPos.setXYZ(
          i,
          4 + this.nextRand() * (safeW - 8),
          2.5 + this.nextRand() * Math.max(2.0, safeH * 0.4 - 2.5),
          4 + this.nextRand() * (safeD - 8),
        );
      }
      pollenPos.needsUpdate = true;
      this.pollenPoints.geometry.computeBoundingSphere();
    }
  }

  /** Animate sunlit white wind ribbons streaming in the exact 3D wind direction and speed. */
  public updateWindRibbons(wind: Vec3, dtSec: number): void {
    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.1)) : 0;
    const wx = isFiniteVec3(wind) ? wind.x : 0;
    const wy = isFiniteVec3(wind) ? wind.y : 0;
    const wz = isFiniteVec3(wind) ? wind.z : 0;
    this.lastWind = { x: wx, y: wy, z: wz };

    const windChanged =
      wx !== this.lastRibbonWindX ||
      wy !== this.lastRibbonWindY ||
      wz !== this.lastRibbonWindZ;
    if (safeDt === 0 && !windChanged) {
      return;
    }
    this.lastRibbonWindX = wx;
    this.lastRibbonWindY = wy;
    this.lastRibbonWindZ = wz;

    const speed = Math.hypot(wx, wy, wz);
    const hasWind = Number.isFinite(speed) && speed > 0.08;

    const dir = hasWind
      ? this.tempVec.set(wx / speed, wy / speed, wz / speed)
      : this.tempVec.set(1, 0, 0);
    const quat = this.tempQuat.setFromUnitVectors(FORWARD_Z, dir);
    const driftSpeed = hasWind ? Math.max(2.0, speed * 1.45) : 0.45;
    this.windRibbonMaterial.opacity = hasWind
      ? Math.min(0.03, 0.012 + speed * 0.005)
      : 0.008;
    const stretch = hasWind ? Math.min(1.05, 0.45 + speed * 0.09) : 0.35;

    const minY = Math.max(4.5, this.worldSpanY * 0.24);
    const maxY = this.worldSpanY * 0.88;

    for (let i = 0; i < this.windRibbons.length; i++) {
      const ribbon = this.windRibbons[i];
      if (!ribbon) continue;
      if (safeDt > 0) {
        ribbon.position.addScaledVector(
          dir,
          driftSpeed * ribbon.speedFactor * safeDt,
        );
        ribbon.position.x = wrapCoord(ribbon.position.x, -3, this.worldSpanX + 3);
        ribbon.position.y = wrapCoord(ribbon.position.y, minY, maxY);
        ribbon.position.z = wrapCoord(ribbon.position.z, -3, this.worldSpanZ + 3);
      }

      this.dummyObj.position.copy(ribbon.position);
      this.dummyObj.quaternion.copy(quat);
      this.dummyObj.scale.set(1, 1, stretch);
      this.dummyObj.updateMatrix();
      this.windRibbonInstanced.setMatrixAt(i, this.dummyObj.matrix);
    }
    this.windRibbonInstanced.instanceMatrix.needsUpdate = true;
  }

  /** Position the active 3D projectile visual and emit gadget-specific trails & continuous tapered ribbon. */
  public setProjectileVisual(
    position: Vec3 | null,
    gadgetColor?: number,
    options?: ProjectileVisualOptions,
  ): void {
    if (!position) {
      this.projectileGroup.visible = false;
      this.bombGroup.visible = false;
      this.missileGroup.visible = false;
      this.drillGroup.visible = false;
      this.scatterCanisterGroup.visible = false;
      this.tacticalNukeGroup.visible = false;
      this.gravityMineGroup.visible = false;
      this.shockMagnetGroup.visible = false;
      this.gpsLockBeam.visible = false;
      this.projectileRibbon.release();
      this.hasLastProjectilePos = false;
      this.trailEmitCounter = 0;
      this.drillIsBoring = false;
      this.bombRotatedThisTick = false;
      this.bombFlameMult = 1.0;
      this.bombSpinMult = 1.0;
      this.scatterCanisterRotatedThisTick = false;
      this.drillSpunThisTick = false;
      return;
    }

    const px = Number.isFinite(position.x) ? position.x : 0;
    const py = Number.isFinite(position.y) ? position.y : 0;
    const pz = Number.isFinite(position.z) ? position.z : 0;
    const safeDt =
      options?.dtSec !== undefined && Number.isFinite(options.dtSec)
        ? Math.max(0, Math.min(options.dtSec, 0.1))
        : 0;
    const gadgetId = options?.gadgetId;

    let fallbackDir: THREE.Vector3 | undefined;
    if (this.hasLastProjectilePos) {
      this.tempVec.set(
        px - this.lastProjectilePosVec.x,
        py - this.lastProjectilePosVec.y,
        pz - this.lastProjectilePosVec.z,
      );
      if (this.tempVec.lengthSq() > 1e-5) {
        fallbackDir = this.tempVec.normalize();
      }
    }

    const movedEnough =
      !this.hasLastProjectilePos ||
      this.lastProjectilePosVec.distanceToSquared(
        this.tempOrigin.set(px, py, pz),
      ) > 0.04;

    this.projectileGroup.visible = false;
    this.bombGroup.visible = false;
    this.missileGroup.visible = false;
    this.drillGroup.visible = false;
    this.scatterCanisterGroup.visible = false;
    this.tacticalNukeGroup.visible = false;
    this.gravityMineGroup.visible = false;
    this.shockMagnetGroup.visible = false;
    this.gpsLockBeam.visible = false;

    if (gadgetId === "tactical_nuke") {
      const dir = this.resolveUnitDirection(
        options?.direction,
        this.tempDir,
        fallbackDir ?? this.lastProjectileDir,
      );
      this.lastProjectileDir.copy(dir);
      this.tacticalNukeGroup.visible = true;
      this.tacticalNukeGroup.position.set(px, py, pz);
      this.tacticalNukeGroup.quaternion.setFromUnitVectors(UP_Y, dir);
      if (safeDt > 0) {
        this.tacticalNukeCoreRing.rotation.z += safeDt * 9.5;
        this.flamePhase += safeDt * 22.0;
      }
      const thrustScale = 0.92 + Math.sin(this.flamePhase) * 0.2;
      this.tacticalNukeThruster.scale.set(thrustScale, thrustScale, 1);

      this.projectileRibbon.pushSample(
        px - dir.x * 0.42,
        py - dir.y * 0.42,
        pz - dir.z * 0.42,
        0xfef08a,
        0x84cc16,
        0.28,
      );

      if (movedEnough) {
        this.trailEmitCounter += 1;
        emitSpriteFromPool(
          this.glowSpritePool,
          {
            x: px - dir.x * 0.44,
            y: py - dir.y * 0.44,
            z: pz - dir.z * 0.44,
            vx: -dir.x * 0.8,
            vy: 0.35,
            vz: -dir.z * 0.8,
            gravity: 0,
            maxAge: 0.28,
            startScale: 0.95,
            endScale: 0.2,
            colorHex: this.trailEmitCounter % 2 === 0 ? 0xbef264 : 0xfacc15,
            baseOpacity: 0.82,
            rotationSpeed: 0,
          },
          this.primCtx.nextRand,
        );
        if (this.trailEmitCounter % 2 === 0) {
          emitSpriteFromPool(
            this.smokeSpritePool,
            {
              x: px - dir.x * 0.5,
              y: py - dir.y * 0.5,
              z: pz - dir.z * 0.5,
              vx: (this.nextRand() - 0.5) * 0.5,
              vy: 0.45,
              vz: (this.nextRand() - 0.5) * 0.5,
              gravity: -0.18,
              maxAge: 0.58,
              startScale: 0.42,
              endScale: 1.45,
              colorHex: 0x71717a,
              baseOpacity: 0.45,
              rotationSpeed: (this.nextRand() - 0.5) * 1.4,
            },
            this.primCtx.nextRand,
          );
        }
        this.lastProjectilePosVec.set(px, py, pz);
        this.hasLastProjectilePos = true;
      }
      return;
    }

    if (gadgetId === "gravity_mine") {
      this.gravityMineGroup.visible = true;
      this.gravityMineGroup.position.set(px, py, pz);
      if (safeDt > 0) {
        this.gravityMineRingA.rotation.x += safeDt * 8.5;
        this.gravityMineRingA.rotation.y += safeDt * 6.0;
        this.gravityMineRingB.rotation.y -= safeDt * 9.5;
        this.gravityMineRingB.rotation.z += safeDt * 5.2;
      }
      this.projectileRibbon.pushSample(px, py, pz, 0xe879f9, 0x6b21a8, 0.24);
      if (movedEnough) {
        this.trailEmitCounter += 1;
        emitProjectileSparkTrail(
          this.trailCtx,
          px,
          py,
          pz,
          this.trailEmitCounter % 2 === 0 ? 0xd8b4fe : 0x38f5ff,
          true,
        );
        this.lastProjectilePosVec.set(px, py, pz);
        this.hasLastProjectilePos = true;
      }
      return;
    }

    if (gadgetId === "shock_magnet") {
      this.shockMagnetGroup.visible = true;
      this.shockMagnetGroup.position.set(px, py, pz);
      if (safeDt > 0) {
        this.shockMagnetGroup.rotation.x += safeDt * 7.8;
        this.shockMagnetGroup.rotation.z += safeDt * 5.4;
        this.shockMagnetArcRing.rotation.y += safeDt * 14.0;
      }
      this.projectileRibbon.pushSample(px, py, pz, 0xe0f2fe, 0x2563eb, 0.24);
      if (movedEnough) {
        this.trailEmitCounter += 1;
        emitProjectileSparkTrail(
          this.trailCtx,
          px,
          py,
          pz,
          this.trailEmitCounter % 2 === 0 ? 0x38bdf8 : 0xfde047,
          true,
        );
        this.lastProjectilePosVec.set(px, py, pz);
        this.hasLastProjectilePos = true;
      }
      return;
    }

    if (
      gadgetId === "gale_mortar" ||
      gadgetId === "napalm_bomb" ||
      gadgetId === "acorn_nuke"
    ) {
      const bombScale =
        gadgetId === "acorn_nuke" ? 1.52 : gadgetId === "napalm_bomb" ? 1.24 : 1.0;
      this.bombFlameMult =
        gadgetId === "acorn_nuke" ? 1.55 : gadgetId === "napalm_bomb" ? 1.32 : 1.0;
      this.bombSpinMult = gadgetId === "acorn_nuke" ? 0.72 : 1.0;

      this.bombGroup.visible = true;
      this.bombGroup.position.set(px, py, pz);
      this.bombGroup.scale.set(bombScale, bombScale, bombScale);
      if (safeDt > 0) {
        this.bombGroup.rotation.x += safeDt * 6.5 * this.bombSpinMult;
        this.bombGroup.rotation.z += safeDt * 4.2 * this.bombSpinMult;
        this.flamePhase += safeDt * 24.0;
        this.bombRotatedThisTick = true;
      }
      const flicker =
        (0.56 + Math.sin(this.flamePhase) * 0.14) * this.bombFlameMult;
      this.bombFlameSprite.scale.set(flicker, flicker * 1.12, 1);
      this.bombFlameCoreSprite.scale.set(flicker * 0.52, flicker * 0.58, 1);

      this.projectileRibbon.pushSample(
        px,
        py,
        pz,
        gadgetId === "acorn_nuke"
          ? 0xfffbeb
          : gadgetId === "napalm_bomb"
            ? 0xfef08a
            : 0xfde047,
        gadgetId === "acorn_nuke"
          ? 0xf59e0b
          : gadgetId === "napalm_bomb"
            ? 0xdc2626
            : 0xff6b1a,
        gadgetId === "acorn_nuke" ? 0.36 : gadgetId === "napalm_bomb" ? 0.28 : 0.18,
      );

      if (movedEnough) {
        this.trailEmitCounter += 1;
        this.tempVec
          .copy(this.bombWickTipLocal)
          .multiplyScalar(this.bombGroup.scale.x)
          .applyEuler(this.bombGroup.rotation)
          .add(this.tempOrigin.set(px, py, pz));
        emitFuseTrail(
          this.trailCtx,
          this.tempVec,
          this.trailEmitCounter % 2 === 0,
          0xfde047,
          0xff7b1a,
          0x646b78,
        );
        if (gadgetId === "gale_mortar" && this.trailEmitCounter % 2 === 0) {
          // Swirling emerald-gold gale slipstream sparks trailing behind the mortar shell
          const ang = this.trailEmitCounter * 1.15;
          emitInstanceFromPool(
            this.sparkPool,
            {
              x: px + Math.cos(ang) * 0.24,
              y: py + Math.sin(ang) * 0.24,
              z: pz + Math.sin(ang * 0.7) * 0.24,
              vx: Math.cos(ang) * 1.2,
              vy: 0.4 + Math.sin(ang) * 0.9,
              vz: Math.sin(ang) * 1.2,
              spinX: 6,
              spinY: 8,
              spinZ: 6,
              gravity: 1.5,
              drag: 2.2,
              maxAge: 0.28,
              startScale: 0.82,
              endScale: 0.08,
              sx: 0.65,
              sy: 1.35,
              sz: 0.65,
              colorHex: this.trailEmitCounter % 4 === 0 ? 0x6ee7b7 : 0xfef08a,
              endColorHex: 0x10b981,
              alignToVelocity: true,
            },
            this.primCtx.nextRand,
            this.dummyObj,
            this.scratchColor,
          );
        }
        if (gadgetId === "napalm_bomb" || gadgetId === "acorn_nuke") {
          const isNuke = gadgetId === "acorn_nuke";
          emitSpriteFromPool(
            this.glowSpritePool,
            {
              x: px,
              y: py,
              z: pz,
              vx: 0,
              vy: isNuke ? 0.5 : 0.45,
              vz: 0,
              gravity: 0,
              maxAge: isNuke ? 0.3 : 0.24,
              startScale: isNuke ? 1.45 : 1.05,
              endScale: isNuke ? 0.35 : 0.25,
              colorHex: isNuke ? 0xfacc15 : 0xff4500,
              baseOpacity: isNuke ? 0.88 : 0.78,
              rotationSpeed: 0,
            },
            this.primCtx.nextRand,
          );
        }
        this.lastProjectilePosVec.set(px, py, pz);
        this.hasLastProjectilePos = true;
      }
      return;
    }

    if (gadgetId === "spore_burst") {
      this.scatterCanisterGroup.visible = true;
      this.scatterCanisterGroup.position.set(px, py, pz);
      if (safeDt > 0) {
        this.scatterCanisterGroup.rotation.x += safeDt * 7.2;
        this.scatterCanisterGroup.rotation.z += safeDt * 4.8;
        this.flamePhase += safeDt * 24.0;
        this.scatterCanisterRotatedThisTick = true;
      }
      const flicker = 0.54 + Math.sin(this.flamePhase) * 0.14;
      this.scatterFuseSprite.scale.set(flicker, flicker * 1.12, 1);
      this.scatterFuseCoreSprite.scale.set(flicker * 0.5, flicker * 0.56, 1);

      this.projectileRibbon.pushSample(px, py, pz, 0xfef08a, 0xf97316, 0.2);

      if (movedEnough) {
        this.trailEmitCounter += 1;
        this.tempVec
          .copy(this.scatterFuseTipLocal)
          .applyEuler(this.scatterCanisterGroup.rotation)
          .add(this.tempOrigin.set(px, py, pz));
        emitFuseTrail(
          this.trailCtx,
          this.tempVec,
          this.trailEmitCounter % 2 === 0,
          0xfbbf24,
          0xf97316,
          0x5c6470,
        );
        this.lastProjectilePosVec.set(px, py, pz);
        this.hasLastProjectilePos = true;
      }
      return;
    }

    if (gadgetId === "seeker_firefly") {
      const dir = this.resolveUnitDirection(
        options?.direction,
        this.tempDir,
        fallbackDir ?? this.lastProjectileDir,
      );
      this.lastProjectileDir.copy(dir);
      this.missileGroup.visible = true;
      this.missileGroup.position.set(px, py, pz);
      this.missileGroup.quaternion.setFromUnitVectors(UP_Y, dir);

      this.projectileRibbon.pushSample(
        px - dir.x * 0.36,
        py - dir.y * 0.36,
        pz - dir.z * 0.36,
        0xe0faff,
        0x06b6d4,
        0.22,
      );

      const target = options?.targetPos;
      if (isFiniteVec3(target)) {
        const noseStart = this.tempOrigin.set(
          px + dir.x * 0.56,
          py + dir.y * 0.56,
          pz + dir.z * 0.56,
        );
        const lockEnd = this.tempTarget.set(target.x, target.y, target.z);
        const beamDelta = this.tempVec.subVectors(lockEnd, noseStart);
        const beamLen = beamDelta.length();
        if (Number.isFinite(beamLen) && beamLen > 0.12) {
          this.gpsLockBeam.visible = true;
          this.gpsLockBeam.position
            .copy(noseStart)
            .addScaledVector(beamDelta, 0.5);
          beamDelta.divideScalar(beamLen);
          this.gpsLockBeam.quaternion.setFromUnitVectors(UP_Y, beamDelta);
          this.gpsLockBeam.scale.set(1, beamLen, 1);
        }
      }

      if (movedEnough) {
        this.trailEmitCounter += 1;
        emitMissileTrail(this.trailCtx, px, py, pz, dir, this.trailEmitCounter);
        this.lastProjectilePosVec.set(px, py, pz);
        this.hasLastProjectilePos = true;
      }
      return;
    }

    if (gadgetId === "burrow_bore") {
      const dir = this.resolveUnitDirection(
        options?.direction,
        this.tempDir,
        fallbackDir ?? this.lastProjectileDir,
      );
      this.lastProjectileDir.copy(dir);
      this.drillIsBoring = Boolean(options?.boring);
      this.drillGroup.visible = true;
      this.drillGroup.position.set(px, py, pz);
      this.drillGroup.quaternion.setFromUnitVectors(UP_Y, dir);
      if (safeDt > 0) {
        this.drillSpinPivot.rotation.y += safeDt * (this.drillIsBoring ? 55 : 28);
        this.drillSpunThisTick = true;
      }
      const thrustScale = this.drillIsBoring ? 1.18 : 0.72;
      this.drillThrusterSprite.scale.set(thrustScale, thrustScale, 1);

      this.projectileRibbon.pushSample(
        px - dir.x * 0.34,
        py - dir.y * 0.34,
        pz - dir.z * 0.34,
        0xfde047,
        0xea580c,
        this.drillIsBoring ? 0.28 : 0.2,
      );

      if (movedEnough) {
        this.trailEmitCounter += 1;
        emitDrillTrail(
          this.trailCtx,
          px,
          py,
          pz,
          dir,
          this.drillIsBoring,
          this.trailEmitCounter,
        );
        this.lastProjectilePosVec.set(px, py, pz);
        this.hasLastProjectilePos = true;
      }
      return;
    }

    const isOverdriveComet =
      gadgetId === "thunder_barrage" ||
      gadgetId === "meteor_swarm" ||
      gadgetId === "singularity_rift";
    const cometScale =
      gadgetId === "meteor_swarm"
        ? 1.5
        : gadgetId === "singularity_rift"
          ? 1.42
          : gadgetId === "thunder_barrage"
            ? 1.32
            : 1.0;
    const color =
      gadgetId === "thunder_barrage"
        ? 0x38bdf8
        : gadgetId === "meteor_swarm"
          ? 0xff5a1f
          : gadgetId === "singularity_rift"
            ? 0xc084fc
            : (gadgetColor ?? 0xffb347);
    const ringColor =
      gadgetId === "thunder_barrage"
        ? 0xfef08a
        : gadgetId === "meteor_swarm"
          ? 0xfacc15
          : gadgetId === "singularity_rift"
            ? 0x38f5ff
            : color;

    this.projectileCoreMat.color.setHex(color);
    this.projectileCoreMat.emissive.setHex(color);
    this.projectileRingMat.color.setHex(ringColor);
    this.projectileHalo.material.color.setHex(color);

    this.projectileGroup.visible = true;
    this.projectileGroup.position.set(px, py, pz);
    this.projectileGroup.scale.set(cometScale, cometScale, cometScale);

    this.projectileRibbon.pushSample(
      px,
      py,
      pz,
      ringColor,
      color,
      isOverdriveComet ? 0.32 : 0.2,
    );

    if (movedEnough) {
      this.trailEmitCounter += 1;
      emitProjectileSparkTrail(
        this.trailCtx,
        px,
        py,
        pz,
        color,
        this.trailEmitCounter % 2 === 0,
      );
      if (isOverdriveComet) {
        emitSpriteFromPool(
          this.glowSpritePool,
          {
            x: px,
            y: py,
            z: pz,
            vx: (this.nextRand() - 0.5) * 0.6,
            vy: 0.35,
            vz: (this.nextRand() - 0.5) * 0.6,
            gravity: 0,
            maxAge: 0.28,
            startScale: 1.25 * cometScale * 0.8,
            endScale: 0.25,
            colorHex: ringColor,
            baseOpacity: 0.85,
            rotationSpeed: 0,
          },
          this.primCtx.nextRand,
        );
        if (gadgetId === "meteor_swarm") {
          emitSpriteFromPool(
            this.smokeSpritePool,
            {
              x: px,
              y: py,
              z: pz,
              vx: (this.nextRand() - 0.5) * 0.6,
              vy: 0.5,
              vz: (this.nextRand() - 0.5) * 0.6,
              gravity: -0.2,
              maxAge: 0.52,
              startScale: 0.55,
              endScale: 1.55,
              colorHex: 0x4b5563,
              baseOpacity: 0.48,
              rotationSpeed: (this.nextRand() - 0.5) * 1.2,
            },
            this.primCtx.nextRand,
          );
        }
      }
      this.lastProjectilePosVec.set(px, py, pz);
      this.hasLastProjectilePos = true;
    }
  }

  /** Synchronize the 5 pooled 3D iron mini-bomblets fanned out by Scatter Bomb after split. */
  public syncScatterBomblets(
    poses: readonly (ScatterBombletPose | null)[],
    dtSec = 0,
  ): void {
    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.1)) : 0;

    for (let i = 0; i < this.scatterBomblets.length; i++) {
      const bomblet = this.scatterBomblets[i];
      if (!bomblet) continue;
      const pose = i < poses.length ? poses[i] : null;
      if (!pose || !isFiniteVec3(pose.position)) {
        bomblet.visible = false;
        this.scatterBombletHasLastPos[i] = false;
        continue;
      }

      const px = pose.position.x;
      const py = pose.position.y;
      const pz = pose.position.z;
      bomblet.visible = true;
      bomblet.position.set(px, py, pz);

      if (pose.spinPhase !== undefined && Number.isFinite(pose.spinPhase)) {
        bomblet.rotation.set(
          pose.spinPhase,
          pose.spinPhase * 0.72,
          pose.spinPhase * 0.54,
        );
      } else if (safeDt > 0) {
        bomblet.rotation.x += safeDt * 9.5;
        bomblet.rotation.z += safeDt * 6.4;
      }

      const lastPos = this.scatterBombletLastPos[i];
      const hasLast = this.scatterBombletHasLastPos[i] === true;
      const moved =
        !hasLast ||
        !lastPos ||
        lastPos.distanceToSquared(this.tempOrigin.set(px, py, pz)) > 0.08;
      if (moved) {
        this.trailEmitCounter += 1;
        if (this.trailEmitCounter % 2 === 0) {
          emitInstanceFromPool(
            this.sparkPool,
            {
              x: px + (this.nextRand() - 0.5) * 0.06,
              y: py + 0.12 + (this.nextRand() - 0.5) * 0.06,
              z: pz + (this.nextRand() - 0.5) * 0.06,
              vx: (this.nextRand() - 0.5) * 1.6,
              vy: 0.7 + this.nextRand() * 1.1,
              vz: (this.nextRand() - 0.5) * 1.6,
              spinX: 8,
              spinY: 9,
              spinZ: 7,
              gravity: 6.0,
              maxAge: 0.18 + this.nextRand() * 0.1,
              startScale: 0.72,
              endScale: 0.08,
              sx: 1,
              sy: 1,
              sz: 1,
              colorHex: this.trailEmitCounter % 4 === 0 ? 0xfde047 : 0xf97316,
            },
            this.primCtx.nextRand,
            this.dummyObj,
            this.scratchColor,
          );
        }
        if (lastPos) {
          lastPos.set(px, py, pz);
          this.scatterBombletHasLastPos[i] = true;
        }
      }
    }
  }

  /** Hide all 5 Scatter Bomb mini-bomblets and reset their tracked trail positions. */
  public clearScatterBomblets(): void {
    for (let i = 0; i < this.scatterBomblets.length; i++) {
      const bomblet = this.scatterBomblets[i];
      if (bomblet) {
        bomblet.visible = false;
      }
      this.scatterBombletHasLastPos[i] = false;
    }
  }

  /** Show or hide the glowing cyan Drone Recon ground target ring or GPS target-lock crosshair. */
  public setDronePing(position: Vec3 | null, lockedMode?: boolean): void {
    if (!position) {
      this.dronePingGroup.visible = false;
      this.droneLockMode = false;
      this.droneLockReticleGroup.visible = false;
      return;
    }
    const px = Number.isFinite(position.x) ? position.x : 0;
    const py = Number.isFinite(position.y) ? position.y : 0;
    const pz = Number.isFinite(position.z) ? position.z : 0;
    this.dronePingGroup.visible = true;
    this.dronePingGroup.position.set(px, py, pz);

    this.droneLockMode = Boolean(lockedMode);
    this.droneLockReticleGroup.visible = this.droneLockMode;
    this.droneOuterRing.visible = !this.droneLockMode;
    this.droneInnerRing.visible = !this.droneLockMode;
  }

  /** Synchronize vertical 3D player light beams (gold for local YOU, team color for rivals; zero ground rings). */
  public syncDronePlayerBeacons(
    beacons: readonly DroneBeaconInput[],
    visible: boolean,
    elapsedSec: number,
  ): void {
    this.droneBeaconGroup.visible = visible;

    const seen = this.activeSyncIds;
    seen.clear();

    if (!visible) {
      // Always prune stale/removed beacon IDs & dispose their materials even when hidden
      for (let i = 0; i < beacons.length; i++) {
        const beacon = beacons[i];
        if (beacon && isFiniteVec3(beacon.position)) {
          seen.add(beacon.id);
        }
      }
      for (const [id, visual] of this.droneBeacons.entries()) {
        if (!seen.has(id)) {
          this.droneBeaconGroup.remove(visual.group);
          visual.pillarMat.dispose();
          this.droneBeacons.delete(id);
        }
      }
      return;
    }

    const t = Number.isFinite(elapsedSec) ? elapsedSec : 0;
    for (let i = 0; i < beacons.length; i++) {
      const beacon = beacons[i];
      if (!beacon || !isFiniteVec3(beacon.position)) {
        continue;
      }

      seen.add(beacon.id);
      let visual = this.droneBeacons.get(beacon.id);
      if (!visual) {
        const rig = new THREE.Group();
        rig.name = `drone_beacon_${beacon.id}`;

        const pillarMat = new THREE.MeshBasicMaterial({
          color: 0xffffff,
          alphaMap: this.softBeamFadeTexture,
          transparent: true,
          opacity: 0.14,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const pillar = new THREE.Mesh(
          this.sharedGeos.droneBeaconPillar,
          pillarMat,
        );
        pillar.name = "drone_beacon_pillar";
        pillar.position.y =
          DRONE_BEACON_BASE_Y_OFFSET + DRONE_BEACON_PILLAR_HEIGHT * 0.5;
        pillar.frustumCulled = false;

        rig.add(pillar);
        this.droneBeaconGroup.add(rig);
        visual = { group: rig, pillar, pillarMat };
        this.droneBeacons.set(beacon.id, visual);
      }

      visual.group.position.set(
        beacon.position.x,
        beacon.position.y,
        beacon.position.z,
      );

      if (beacon.isLocal) {
        visual.pillarMat.color.setHex(DRONE_BEACON_GOLD_HEX);
      } else {
        visual.pillarMat.color.set(beacon.color);
      }

      const wave = Math.sin(t * (beacon.isActiveTurn ? 5.2 : 3.0));
      const pulse = 0.5 + 0.5 * wave;

      if (beacon.isLocal) {
        const widthScale = beacon.isActiveTurn ? 1.12 : 1.04;
        visual.pillar.scale.set(widthScale, 1, widthScale);
        visual.pillarMat.opacity = 0.36 + pulse * 0.1;
      } else {
        const pillarWidth = beacon.isActiveTurn ? 1.04 : 0.92;
        visual.pillar.scale.set(pillarWidth, 1, pillarWidth);
        visual.pillarMat.opacity = beacon.isActiveTurn
          ? 0.3 + pulse * 0.08
          : 0.26 + pulse * 0.08;
      }
    }

    for (const [id, visual] of this.droneBeacons.entries()) {
      if (!seen.has(id)) {
        this.droneBeaconGroup.remove(visual.group);
        visual.pillarMat.dispose();
        this.droneBeacons.delete(id);
      }
    }
  }

  /** Advance active VFX particle lifetimes, pooled shards/sprites, scorch embers, ribbon fade, sunlit pollen drift, and cleanup. */
  public update(dtSec: number, elapsedSec: number): void {
    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.1)) : 0;
    const t = Number.isFinite(elapsedSec) ? elapsedSec : 0;

    // Deterministic 45–90 ms hit-stop freeze-frame pauses VFX particle/projectile motion cleanly
    if (this.hitStopRemainingSec > 0) {
      this.hitStopRemainingSec = Math.max(0, this.hitStopRemainingSec - safeDt);
      return;
    }

    if (safeDt > 0) {
      const pollenPos = this.pollenPoints.geometry.getAttribute("position");
      if (pollenPos instanceof THREE.BufferAttribute) {
        const wx = this.lastWind.x * 0.22;
        const wz = this.lastWind.z * 0.22;
        for (let i = 0; i < POLLEN_MOTE_COUNT; i++) {
          const phase = this.pollenPhases[i] ?? 0;
          const spd = this.pollenSpeeds[i] ?? 0.5;
          let x =
            pollenPos.getX(i) + (wx + Math.sin(t * 0.7 + phase) * 0.35) * spd * safeDt;
          let y = pollenPos.getY(i) + Math.cos(t * 0.9 + phase * 1.3) * 0.28 * safeDt;
          let z =
            pollenPos.getZ(i) + (wz + Math.cos(t * 0.65 + phase) * 0.35) * spd * safeDt;

          x = wrapCoord(x, 3, this.worldSpanX - 3);
          y = wrapCoord(y, 2.5, Math.max(4.5, this.worldSpanY * 0.4));
          z = wrapCoord(z, 3, this.worldSpanZ - 3);
          pollenPos.setXYZ(i, x, y, z);
        }
        pollenPos.needsUpdate = true;
      }

      // Cool glowing ember rings inside stamped crater scorch decals
      for (const slot of this.scorchDecalSlots) {
        if (!slot.active || slot.emberMat.opacity <= 0.005) {
          continue;
        }
        slot.emberAge += safeDt;
        const frac = Math.min(1, slot.emberAge / slot.emberMaxAge);
        const emberGlow = Math.pow(1 - frac, 1.8) * (0.85 + 0.15 * Math.sin(t * 6.5));
        slot.emberMat.opacity = emberGlow > 0.01 ? emberGlow * 0.62 : 0;
      }

      // Advance expanding radial shockwave refraction distortion rings
      for (const slot of this.refractionSlots) {
        if (!slot.active) {
          continue;
        }
        slot.age += safeDt;
        if (slot.age >= slot.maxAge) {
          slot.active = false;
          slot.mesh.visible = false;
          continue;
        }
        const frac = slot.age / slot.maxAge;
        const ease = 1 - Math.pow(1 - frac, 3);
        const s = slot.startScale + (slot.endScale - slot.startScale) * ease;
        slot.mesh.scale.setScalar(s);
        const progU = slot.material.uniforms.uProgress;
        if (progU) {
          progU.value = ease;
        }
      }

      // Advance 3D animated splash water-crown columns
      for (const slot of this.waterCrownSlots) {
        if (!slot.active) {
          continue;
        }
        slot.age += safeDt;
        if (slot.age >= slot.maxAge) {
          slot.active = false;
          slot.mesh.visible = false;
          continue;
        }
        const frac = slot.age / slot.maxAge;
        const ease = 1 - Math.pow(1 - frac, 2);
        const s = slot.intensity || 1;
        const radialScale = (0.65 + ease * 1.45) * (0.82 + 0.28 * s);
        const heightScale =
          (Math.sin(Math.min(1, frac * 1.15) * Math.PI) * 1.75 + 0.15) * s;
        slot.mesh.scale.set(radialScale, heightScale, radialScale);
        slot.material.opacity = Math.max(0, 0.78 * (1 - frac) * (1 - frac * 0.3));
      }

      // Advance pooled 3D stylized Mushroom Clouds (rising stem -> blooming cap -> Wilson ring -> graceful fade)
      for (const slot of this.mushroomCloudSlots) {
        if (!slot.active) {
          continue;
        }
        slot.age += safeDt;
        if (slot.age >= slot.maxAge) {
          slot.active = false;
          slot.group.visible = false;
          continue;
        }
        const frac = clamp(slot.age / slot.maxAge, 0, 1);
        const riseEase = 1 - Math.pow(1 - Math.min(1, frac / 0.34), 3);
        const bloomEase = 1 - Math.pow(1 - Math.min(1, Math.max(0, (frac - 0.06) / 0.58)), 2.4);
        const fadeOut = 1 - Math.max(0, (frac - 0.68) / 0.32);

        const stemH = 0.2 + riseEase * 0.96 + frac * 0.14;
        const stemW = 0.65 + bloomEase * 0.48;
        slot.stemMesh.scale.set(stemW, stemH, stemW);

        const capY = 0.85 + riseEase * 2.35 + frac * 0.72;
        const capW = 0.32 + bloomEase * 1.18;
        const capH = 0.28 + bloomEase * 0.92;
        slot.capMesh.position.y = capY;
        slot.capMesh.scale.set(capW, capH, capW);
        slot.capMesh.rotation.y = frac * 0.65;

        slot.torusSkirt.position.y = capY + 0.05;
        const skirtW = 0.25 + bloomEase * 1.12;
        slot.torusSkirt.scale.set(skirtW, 0.3 + bloomEase * 0.72, skirtW);
        slot.torusSkirt.rotation.y = -frac * 0.95;

        // Crisp Wilson condensation ring snaps around the stem neck at frac 0.08..0.55
        const wilsonPhase = clamp((frac - 0.07) / 0.48, 0, 1);
        slot.wilsonRing.position.y = 0.75 + riseEase * 1.55 + wilsonPhase * 0.45;
        const wScale = 0.55 + wilsonPhase * 2.15;
        slot.wilsonRing.scale.set(wScale, 0.55 + (1 - wilsonPhase) * 0.55, wScale);
        slot.wilsonMat.opacity =
          wilsonPhase > 0 && wilsonPhase < 1
            ? Math.sin(wilsonPhase * Math.PI) * 0.62
            : 0;

        // Expanding base Mach dust skirt ring
        const dustPhase = clamp(frac / 0.52, 0, 1);
        const dScale = 0.65 + dustPhase * 2.7;
        slot.baseDustRing.scale.set(dScale, 0.4 + (1 - dustPhase) * 0.5, dScale);
        slot.dustMat.opacity =
          dustPhase < 1 ? (1 - dustPhase) * (1 - dustPhase) * 0.52 : 0;

        const progU = slot.cloudMat.uniforms.uProgress;
        if (progU) progU.value = frac;
        const timeU = slot.cloudMat.uniforms.uTime;
        if (timeU) timeU.value = t;
        const opU = slot.cloudMat.uniforms.uOpacity;
        if (opU) opU.value = 0.92 * fadeOut;
      }

      // Advance arcing molten boss mortar shells and detonate cleanly on target arrival
      for (const slot of this.bossMortarSlots) {
        if (!slot.active) {
          continue;
        }
        slot.age += safeDt;
        const frac = Math.min(1, slot.age / slot.maxAge);
        const px = slot.origin.x + (slot.target.x - slot.origin.x) * frac;
        const pz = slot.origin.z + (slot.target.z - slot.origin.z) * frac;
        const py =
          slot.origin.y +
          (slot.target.y - slot.origin.y) * frac +
          4 * frac * (1 - frac) * slot.arcHeight;
        slot.mesh.position.set(px, py, pz);
        emitSpriteFromPool(
          this.glowSpritePool,
          {
            x: px,
            y: py,
            z: pz,
            vx: 0,
            vy: 0.4,
            vz: 0,
            gravity: 0,
            maxAge: 0.24,
            startScale: 0.95,
            endScale: 0.2,
            colorHex: slot.colorHex,
            baseOpacity: 0.76,
            rotationSpeed: 0,
          },
          this.primCtx.nextRand,
        );
        if (frac >= 1) {
          slot.active = false;
          slot.mesh.visible = false;
          this.spawnExplosion(slot.target, slot.radius, false);
        }
      }
    }

    // Advance shockwave rings, flash domes & beams (O(1) swap-and-pop removal & pool recycle)
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      if (!p) continue;
      p.age += safeDt;
      if (p.age >= p.maxAge) {
        this.disposeParticle(p);
        const lastIdx = this.particles.length - 1;
        if (i !== lastIdx) {
          const lastItem = this.particles[lastIdx];
          if (lastItem) {
            this.particles[i] = lastItem;
          }
        }
        this.particles.pop();
        continue;
      }

      const frac = p.age / p.maxAge;
      p.velocity.y -= p.gravity * safeDt;
      p.mesh.position.addScaledVector(p.velocity, safeDt);
      p.mesh.rotation.x += p.spin.x * safeDt;
      p.mesh.rotation.y += p.spin.y * safeDt;
      p.mesh.rotation.z += p.spin.z * safeDt;

      const tScale = p.easeOut ? 1 - Math.pow(1 - frac, 3) : frac;
      const s = p.startScale + (p.endScale - p.startScale) * tScale;
      if (p.kind === "beam") {
        p.mesh.scale.set(
          p.baseScaleVec.x * s,
          p.baseScaleVec.y,
          p.baseScaleVec.z * s,
        );
      } else {
        p.mesh.scale.set(
          p.baseScaleVec.x * s,
          p.baseScaleVec.y * s,
          p.baseScaleVec.z * s,
        );
      }

      const fade = (1 - frac) * (1 - frac * 0.35);
      p.material.opacity = Math.max(0, p.baseOpacity * fade);
    }

    updateInstancedPool(this.dodecaShardPool, safeDt, this.dummyObj);
    updateInstancedPool(this.tetraShardPool, safeDt, this.dummyObj);
    updateInstancedPool(this.sparkPool, safeDt, this.dummyObj);
    updateInstancedPool(this.dropletPool, safeDt, this.dummyObj);
    this.blastLight.update(safeDt);
    this.projectileRibbon.update(safeDt);

    if (this.craterSmolders.length > 0 && safeDt > 0) {
      const windDriftX = this.lastWind.x * 0.24;
      const windDriftZ = this.lastWind.z * 0.24;
      for (let i = this.craterSmolders.length - 1; i >= 0; i--) {
        const sm = this.craterSmolders[i];
        if (!sm) continue;
        sm.remainingSec -= safeDt;
        if (sm.remainingSec <= 0) {
          const lastIdx = this.craterSmolders.length - 1;
          if (i !== lastIdx) {
            const lastSm = this.craterSmolders[lastIdx];
            if (lastSm) {
              this.craterSmolders[i] = lastSm;
            }
          }
          this.craterSmolders.pop();
          continue;
        }
        sm.emitCooldownSec -= safeDt;
        if (sm.emitCooldownSec <= 0) {
          const lifeFrac = Math.max(0, Math.min(1, sm.remainingSec / sm.maxSec));
          sm.emitCooldownSec = (sm.fiery ? 0.22 : 0.34) + this.nextRand() * 0.16;
          const angle = this.nextRand() * Math.PI * 2;
          const radial = this.nextRand() * sm.radius * 0.42;
          emitSpriteFromPool(
            this.smokeSpritePool,
            {
              x: sm.x + Math.cos(angle) * radial,
              y: sm.y + 0.12,
              z: sm.z + Math.sin(angle) * radial,
              vx: windDriftX + (this.nextRand() - 0.5) * 0.4,
              vy: 0.9 + this.nextRand() * 0.65,
              vz: windDriftZ + (this.nextRand() - 0.5) * 0.4,
              gravity: -0.25,
              maxAge: 1.05 + this.nextRand() * 0.45,
              startScale: 0.48 + sm.radius * 0.12,
              endScale: 1.85 + sm.radius * 0.28,
              colorHex: sm.fiery ? 0x564b47 : 0x8d837c,
              baseOpacity: (sm.fiery ? 0.38 : 0.26) * lifeFrac,
              rotationSpeed: (this.nextRand() - 0.5) * 0.8,
            },
            this.primCtx.nextRand,
          );
          if (sm.fiery || this.nextRand() < 0.45) {
            emitSpriteFromPool(
              this.glowSpritePool,
              {
                x: sm.x + Math.cos(angle) * radial * 0.8,
                y: sm.y + 0.14,
                z: sm.z + Math.sin(angle) * radial * 0.8,
                vx: windDriftX * 0.7 + (this.nextRand() - 0.5) * 0.75,
                vy: 1.45 + this.nextRand() * 1.15,
                vz: windDriftZ * 0.7 + (this.nextRand() - 0.5) * 0.75,
                gravity: -0.1,
                maxAge: 0.65 + this.nextRand() * 0.35,
                startScale: 0.22 + sm.radius * 0.04,
                endScale: 0.05,
                colorHex: sm.fiery ? 0xff7b29 : 0xffb347,
                baseOpacity: 0.75 * lifeFrac,
                rotationSpeed: 0,
              },
              this.primCtx.nextRand,
            );
          }
        }
      }
    }

    updateSpritePool(this.glowSpritePool, safeDt);
    updateSpritePool(this.smokeSpritePool, safeDt);

    if (this.projectileGroup.visible) {
      this.projectileGroup.rotation.y += safeDt * 7.5;
      this.projectileGroup.rotation.x += safeDt * 4.5;
      const haloPulse = 1.45 + Math.sin(t * 18.0) * 0.22;
      this.projectileHalo.scale.set(haloPulse, haloPulse, 1);
    }

    if (this.bombGroup.visible) {
      if (!this.bombRotatedThisTick) {
        this.bombGroup.rotation.x += safeDt * 6.5 * this.bombSpinMult;
        this.bombGroup.rotation.z += safeDt * 4.2 * this.bombSpinMult;
      }
      this.bombRotatedThisTick = false;
      const flicker =
        (0.56 + Math.sin(t * 28.0) * 0.14 + Math.cos(t * 41.0) * 0.06) *
        this.bombFlameMult;
      this.bombFlameSprite.scale.set(flicker, flicker * 1.15, 1);
      this.bombFlameCoreSprite.scale.set(flicker * 0.5, flicker * 0.56, 1);
    }

    if (this.scatterCanisterGroup.visible) {
      if (!this.scatterCanisterRotatedThisTick) {
        this.scatterCanisterGroup.rotation.x += safeDt * 7.2;
        this.scatterCanisterGroup.rotation.z += safeDt * 4.8;
      }
      this.scatterCanisterRotatedThisTick = false;
      const flicker = 0.54 + Math.sin(t * 28.0) * 0.14 + Math.cos(t * 41.0) * 0.06;
      this.scatterFuseSprite.scale.set(flicker, flicker * 1.15, 1);
      this.scatterFuseCoreSprite.scale.set(flicker * 0.5, flicker * 0.56, 1);
    }

    if (this.missileGroup.visible) {
      const thrustPulse = 0.74 + Math.sin(t * 26.0) * 0.16;
      this.missileThrusterSprite.scale.set(thrustPulse, thrustPulse, 1);
      if (
        this.gpsLockBeam.visible &&
        this.gpsLockBeam.material instanceof THREE.MeshBasicMaterial
      ) {
        this.gpsLockBeam.material.opacity = 0.3 + Math.sin(t * 14.0) * 0.12;
      }
    }

    if (this.drillGroup.visible) {
      if (!this.drillSpunThisTick) {
        this.drillSpinPivot.rotation.y += safeDt * (this.drillIsBoring ? 55 : 28);
      }
      this.drillSpunThisTick = false;
      const baseThrust = this.drillIsBoring ? 1.15 : 0.72;
      const drillPulse = baseThrust + Math.sin(t * 24.0) * 0.14;
      this.drillThrusterSprite.scale.set(drillPulse, drillPulse, 1);
    }

    if (this.tacticalNukeGroup.visible) {
      this.tacticalNukeCoreRing.rotation.z += safeDt * 9.5;
      const nukePulse = 0.92 + Math.sin(t * 24.0) * 0.2;
      this.tacticalNukeThruster.scale.set(nukePulse, nukePulse, 1);
    }

    if (this.gravityMineGroup.visible) {
      this.gravityMineRingA.rotation.x += safeDt * 7.5;
      this.gravityMineRingB.rotation.y -= safeDt * 8.5;
      const gPulse = 1.38 + Math.sin(t * 16.0) * 0.18;
      this.gravityMineHalo.scale.set(gPulse, gPulse, 1);
    }

    if (this.shockMagnetGroup.visible) {
      this.shockMagnetArcRing.rotation.y += safeDt * 12.0;
      const mPulse = 1.24 + Math.sin(t * 22.0) * 0.18;
      this.shockMagnetHalo.scale.set(mPulse, mPulse, 1);
    }

    if (this.dronePingGroup.visible) {
      if (this.droneLockMode && this.droneLockReticleGroup.visible) {
        this.droneLockReticleGroup.rotation.y += safeDt * 2.6;
        const lockPulse = 0.5 + 0.5 * Math.sin(t * 9.0);
        const innerScale = 0.88 + lockPulse * 0.24;
        this.droneLockInnerRing.scale.set(innerScale, innerScale, 1);
        this.droneLockInnerMat.color
          .copy(GPS_LOCK_CYAN)
          .lerp(GPS_LOCK_CRIMSON, lockPulse);
      } else {
        const pulse = 1.0 + Math.sin(t * 5.2) * 0.12;
        this.droneOuterRing.scale.set(pulse, pulse, 1);
        this.droneInnerRing.rotation.z = t * 2.4;
      }
    }
  }

  /** Dispose all active particles, InstancedMeshes, pools, scorch decals, ribbon trail, textures, Evo Pods, ribbons, markers, and shared geometries. */
  public dispose(): void {
    for (const p of this.particles) {
      this.disposeParticle(p);
    }
    this.particles.length = 0;
    this.dynamicPool.dispose();
    this.craterSmolders.length = 0;

    for (const slot of this.scorchDecalSlots) {
      slot.sootMat.dispose();
      slot.emberMat.dispose();
    }
    this.scorchDecalSlots.length = 0;
    this.scorchDecalGroup.clear();
    this.scorchDecalGeo.dispose();

    for (const slot of this.refractionSlots) {
      slot.material.dispose();
    }
    this.refractionSlots.length = 0;
    this.refractionRingGroup.clear();
    this.refractionRingGeo.dispose();

    for (const slot of this.waterCrownSlots) {
      slot.material.dispose();
    }
    this.waterCrownSlots.length = 0;
    this.waterCrownGroup.clear();
    this.waterCrownGeo.dispose();

    for (const slot of this.bossMortarSlots) {
      slot.material.dispose();
    }
    this.bossMortarSlots.length = 0;
    this.bossMortarGroup.clear();

    for (const slot of this.mushroomCloudSlots) {
      slot.cloudMat.dispose();
      slot.wilsonMat.dispose();
      slot.dustMat.dispose();
    }
    this.mushroomCloudSlots.length = 0;
    this.mushroomCloudGroup.clear();
    this.mushroomStemGeo.dispose();
    this.mushroomCapGeo.dispose();
    this.mushroomSkirtGeo.dispose();
    this.mushroomRingGeo.dispose();

    this.hitStopRemainingSec = 0;

    this.projectileRibbon.dispose();

    // Dispose all 4 particle InstancedMesh instance buffers & pooled materials (sharedGeos disposed once below)
    this.dodecaShardPool.mesh.dispose();
    this.tetraShardPool.mesh.dispose();
    this.sparkPool.mesh.dispose();
    this.dropletPool.mesh.dispose();
    disposeObjectMaterialsOnly(this.poolGroup);
    this.poolGroup.clear();

    this.blastLight.dispose();

    for (const tether of this.grappleTethers.values()) {
      this.group.remove(tether.group);
      disposeObjectMaterialsOnly(tether.group);
    }
    this.grappleTethers.clear();

    for (const visual of this.evoPods.values()) {
      this.evoPodGroup.remove(visual.group);
      disposeObjectTree(visual.group);
    }
    this.evoPods.clear();

    // Dispose wind ribbon InstancedMesh instance buffer + material
    this.windRibbonInstanced.dispose();
    this.windGroup.remove(this.windRibbonInstanced);
    this.windRibbonMaterial.dispose();
    this.windRibbons.length = 0;

    this.pollenPoints.geometry.dispose();
    disposeMaterial(this.pollenPoints.material);

    this.clearScatterBomblets();
    disposeObjectTree(this.projectileGroup);
    disposeObjectTree(this.bombGroup);
    disposeObjectTree(this.missileGroup);
    disposeObjectTree(this.drillGroup);
    disposeObjectTree(this.scatterCanisterGroup);
    disposeObjectTree(this.scatterBombletGroup);
    disposeObjectTree(this.tacticalNukeGroup);
    disposeObjectTree(this.gravityMineGroup);
    disposeObjectTree(this.shockMagnetGroup);
    disposeObjectTree(this.gpsLockBeam);
    disposeObjectTree(this.dronePingGroup);

    for (const visual of this.droneBeacons.values()) {
      this.droneBeaconGroup.remove(visual.group);
      visual.pillarMat.dispose();
    }
    this.droneBeacons.clear();

    this.group.clear();

    this.sharedGeos.shardDodeca.dispose();
    this.sharedGeos.shardTetra.dispose();
    this.sharedGeos.droplet.dispose();
    this.sharedGeos.flashSphere.dispose();
    this.sharedGeos.shockRing.dispose();
    this.sharedGeos.spark.dispose();
    this.sharedGeos.ribbon.dispose();
    this.sharedGeos.grappleBeam.dispose();
    this.sharedGeos.energyBeam.dispose();
    this.sharedGeos.hookCollar.dispose();
    this.sharedGeos.hookShankRing.dispose();
    this.sharedGeos.hookProngCurve.dispose();
    this.sharedGeos.hookProngTip.dispose();
    this.sharedGeos.droneBeaconPillar.dispose();

    // Note: glowTexture is a shared singleton disposed by disposeSharedGlowTexture() on app teardown
    this.smokeTexture.dispose();
    this.bokehTexture.dispose();
    this.scorchDecalTexture.dispose();
    this.softBeamFadeTexture.dispose();
  }

  private disposeParticle(p: DynamicParticle): void {
    this.particleGroup.remove(p.mesh);
    this.dynamicPool.release(p);
  }

  private resolveUnitDirection(
    direction: Vec3 | undefined,
    out: THREE.Vector3,
    fallback?: THREE.Vector3,
  ): THREE.Vector3 {
    if (isFiniteVec3(direction)) {
      const len = Math.hypot(direction.x, direction.y, direction.z);
      if (len > 1e-5) {
        return out.set(direction.x / len, direction.y / len, direction.z / len);
      }
    }
    if (fallback && fallback.lengthSq() > 1e-8) {
      return out.copy(fallback).normalize();
    }
    return out.set(0, 1, 0);
  }

  private nextRand(): number {
    this.pseudoSeed = (this.pseudoSeed * 1664525 + 1013904223) >>> 0;
    return this.pseudoSeed / 0x100000000;
  }
}

export { VfxSystem as VfxManager };
