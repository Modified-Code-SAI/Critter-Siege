import * as THREE from "three";
import {
  clamp,
  SdfWorld,
  type HazardState,
  type SpeciesId,
  type ThemeId,
  type Vec3,
} from "@critter/shared";
import type { CameraRig } from "../game/cameraRig.js";
import type { PlayerProfile } from "../profile/progression.js";
import { CritterRig } from "./critterMesh.js";
import type { CritterRigSync } from "./critterRigSync.js";
import type { EnvironmentProps } from "./environmentProps.js";
import { loadSpeciesModel } from "./modelLoader.js";
import type { TerrainRenderer } from "./terrainRenderer.js";
import type { VfxSystem } from "./vfx.js";
import { disposeObjectTree, getSharedGlowTexture } from "./vfxShared.js";
import { createMultiplicativeLightPoolMaterial } from "./atmosphereMoods.js";
import type { WorldScene } from "./worldScene.js";

const LOBBY_SHOWCASE_SPECIES: readonly {
  species: SpeciesId;
  color: string;
  label: string;
}[] = [
  { species: "mole", color: "#f97316", label: "Tunnel Mole" },
  { species: "norway_rat", color: "#38bdf8", label: "Norway Rat" },
  { species: "badger", color: "#22c55e", label: "Ridge Badger" },
  { species: "glider_squirrel", color: "#a855f7", label: "Glider Squirrel" },
  { species: "armadillo", color: "#f59e0b", label: "Iron Armadillo" },
  { species: "hedgehog", color: "#ec4899", label: "Quill Hedgehog" },
];

export interface LobbyShowcaseServices {
  getWorld: () => SdfWorld;
  setWorld: (world: SdfWorld) => void;
  getThemeSunDirection: (theme: ThemeId) => THREE.Vector3;
  worldScene: WorldScene;
  terrainRenderer: TerrainRenderer;
  environmentProps: EnvironmentProps;
  vfx: VfxSystem;
  cameraRig: CameraRig;
  rigSync: CritterRigSync;
  onShorelineBaked: (waterLevel: number) => void;
  onThemeApplied: (theme: ThemeId) => void;
}

/**
 * Pick the highest-scoring elevated sunlit overlook with an open vista backdrop
 * and unobstructed left/right foreground camera frustum across all 4 biomes.
 */
function selectHeroShowcaseIndex(
  world: SdfWorld,
  spawns: readonly Vec3[],
): number {
  if (spawns.length <= 1) {
    return 0;
  }
  let bestIdx = 0;
  let bestScore = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < spawns.length; i++) {
    const p = spawns[i];
    if (!p) continue;
    const toCenterX = world.centerX - p.x;
    const toCenterZ = world.centerZ - p.z;
    const len = Math.hypot(toCenterX, toCenterZ);
    const dirX = len > 0.1 ? toCenterX / len : 0.7;
    const dirZ = len > 0.1 ? toCenterZ / len : -0.7;
    const rightX = -dirZ;
    const rightZ = dirX;

    // Reward elevation and flat solid ground
    const n = world.sampleNormal(p.x, p.y, p.z);
    let score = p.y * 1.45 + n.y * 2.5;

    // Check open vista behind hero (toward island center) so no cliff wall crowds the backdrop
    const midBgY = world.getSurfaceY(p.x + dirX * 7.5, p.z + dirZ * 7.5) ?? 0;
    const farBgY = world.getSurfaceY(p.x + dirX * 14.0, p.z + dirZ * 14.0) ?? 0;
    const cliffWallPenalty =
      Math.max(0, midBgY - (p.y + 1.6)) * 2.4 +
      Math.max(0, farBgY - (p.y + 3.2)) * 1.2;
    score -= cliffWallPenalty;

    // Check camera side and left/right peripheral frustum rays so no rock column or arch pillar grazes lens edges
    const camX = p.x - dirX * 3.85 + rightX * 0.35;
    const camZ = p.z - dirZ * 3.85 + rightZ * 0.35;
    const camY = p.y + 1.54;
    const camSideY = world.getSurfaceY(camX, camZ) ?? 0;
    score -= Math.max(0, camSideY - (p.y + 1.0)) * 3.5;

    const frustumProbes: ReadonlyArray<readonly [number, number]> = [
      [camX + rightX * 2.2, camZ + rightZ * 2.2],
      [camX - rightX * 2.2, camZ - rightZ * 2.2],
      [camX + dirX * 1.6 + rightX * 2.4, camZ + dirZ * 1.6 + rightZ * 2.4],
      [camX + dirX * 1.6 - rightX * 2.4, camZ + dirZ * 1.6 - rightZ * 2.4],
    ];
    for (const [fx, fz] of frustumProbes) {
      const sdfClearance = world.sample(fx, camY, fz);
      if (sdfClearance < 1.8) {
        score -= (1.8 - sdfClearance) * 6.5;
      }
      const surfY = world.getSurfaceY(fx, fz) ?? 0;
      if (surfY > p.y + 0.9) {
        score -= (surfY - (p.y + 0.9)) * 3.2;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Manages the live 3D lobby showcase island, preview hazards, heroic close-up vista framing,
 * rim-lit hero presentation, smooth biome camera transitions, and interactive pointer tracking.
 */
export class LobbyShowcaseController {
  public previewTheme: ThemeId = "emerald_spire";
  public previewHazards: HazardState[] = [];
  public heroPos: Vec3 = { x: 30, y: 10, z: 30 };

  private lastCamGroundQx = Number.NaN;
  private lastCamGroundQz = Number.NaN;
  private cachedCamGroundY = 0;

  private pointerOffsetX = 0;
  private pointerOffsetY = 0;
  private hasExplicitPointer = false;
  private smoothPointerX = 0;
  private smoothPointerY = 0;
  private reducedMotion = false;
  private viewportAspect = 16 / 9;

  private cachedWorldSpawns: Vec3[] = [];
  private cachedHeroIdx = 0;
  private cachedBgSpecies: SpeciesId[] = [];

  private swoopActive = false;
  private swoopElapsed = 0;
  private swoopDuration = 0.85;
  private readonly swoopStartPos = new THREE.Vector3();
  private readonly swoopStartLookAt = new THREE.Vector3();
  private readonly swoopEndPos = new THREE.Vector3();
  private readonly swoopEndLookAt = new THREE.Vector3();
  private readonly swoopScratchLookAt = new THREE.Vector3();

  private readonly currentCamPos = new THREE.Vector3();
  private readonly currentLookAt = new THREE.Vector3();
  private readonly targetCamPos = new THREE.Vector3();
  private readonly targetLookAt = new THREE.Vector3();
  private cameraInitialized = false;

  // Cinematic Golden-Hour Lobby Campfire Brazier & Heraldic Guild War Standard Diorama (zero BoxGeometry)
  private dioramaGroup: THREE.Group | null = null;
  private artilleryStackGroup: THREE.Group | null = null;
  private brazierFlameMat: THREE.ShaderMaterial | null = null;
  private brazierEmberMotes: THREE.Mesh[] = [];
  private brazierSmokeWisps: THREE.Sprite[] = [];
  private lobbyFireflies: THREE.Mesh[] = [];
  private brazierGlowSprite: THREE.Sprite | null = null;
  private brazierPoolMat: THREE.ShaderMaterial | null = null;
  private bannerClothMesh: THREE.Mesh | null = null;
  private bannerBasePositions: Float32Array | null = null;
  private bannerTexture: THREE.Texture | null = null;
  private bannerSpecies: SpeciesId = "mole";
  private bannerBaseRotY = 0;

  // Celebratory hero species-switch hop flourish & expanding guild pedestal pulse ring
  private heroSwapFlourishSec = 0;
  private lastHeroSaluteMs = -Infinity;
  private heroSwapRingMesh: THREE.Mesh | null = null;
  private heroSwapRingMat: THREE.MeshBasicMaterial | null = null;

  private readonly svc: LobbyShowcaseServices;

  public constructor(services: LobbyShowcaseServices) {
    this.svc = services;
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      this.reducedMotion = true;
    }
  }

  public setReducedMotion(reduced: boolean): void {
    this.reducedMotion = Boolean(reduced);
  }

  /** Show or hide the Lobby Campfire Brazier & Guild Banner diorama (hidden automatically during matches). */
  public setDioramaVisible(visible: boolean): void {
    if (this.dioramaGroup) {
      this.dioramaGroup.visible = Boolean(visible);
    }
    if (this.artilleryStackGroup) {
      this.artilleryStackGroup.visible = Boolean(visible);
    }
  }

  /** Dispose lobby diorama campfire & banner resources cleanly. */
  public disposeDiorama(): void {
    if (this.artilleryStackGroup) {
      this.artilleryStackGroup.removeFromParent();
      disposeObjectTree(this.artilleryStackGroup);
      this.artilleryStackGroup = null;
    }
    if (this.dioramaGroup) {
      this.dioramaGroup.removeFromParent();
      disposeObjectTree(this.dioramaGroup);
      this.dioramaGroup = null;
      this.brazierFlameMat = null;
      this.brazierEmberMotes = [];
      this.brazierSmokeWisps = [];
      this.lobbyFireflies = [];
      this.brazierGlowSprite = null;
      this.brazierPoolMat = null;
      this.bannerClothMesh = null;
      this.bannerBasePositions = null;
      if (this.bannerTexture) {
        this.bannerTexture.dispose();
        this.bannerTexture = null;
      }
      this.heroSwapRingMesh = null;
      this.heroSwapRingMat = null;
    }
  }

  private createHeraldicBannerTexture(
    species: SpeciesId = "mole",
  ): THREE.Texture | null {
    if (typeof document === "undefined") {
      return null;
    }
    const w = 256;
    const h = 384;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.clearRect(0, 0, w, h);

    // Swallowtail Guild Standard silhouette path (forked bottom tips)
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(8, 0);
    ctx.lineTo(w - 8, 0);
    ctx.lineTo(w - 8, h - 10);
    ctx.lineTo(w * 0.5, h - 88);
    ctx.lineTo(8, h - 10);
    ctx.closePath();
    ctx.clip();

    // Archipelago Guild tapestry palette matched dynamically to the active Commander species
    const palettes: Readonly<Record<SpeciesId, readonly [string, string, string, string]>> = {
      mole: ["#7f1d1d", "#991b1b", "#6b1418", "#450a0a"],
      badger: ["#7c2d12", "#9a3412", "#6c2410", "#431407"],
      glider_squirrel: ["#064e3b", "#047857", "#065f46", "#022c22"],
      norway_rat: ["#1e3a8a", "#1d4ed8", "#1e40af", "#172554"],
      hedgehog: ["#701a75", "#86198f", "#581c87", "#3b0764"],
      armadillo: ["#312e81", "#4338ca", "#1e1b4b", "#0f172a"],
    };
    const pal = palettes[species] ?? palettes.mole;
    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, pal[0]);
    bg.addColorStop(0.45, pal[1]);
    bg.addColorStop(0.85, pal[2]);
    bg.addColorStop(1, pal[3]);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle woven linen cloth grain & diagonal heraldic stripe
    ctx.strokeStyle = "rgba(255, 224, 168, 0.06)";
    ctx.lineWidth = 2;
    for (let x = 10; x < w - 10; x += 8) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    ctx.fillStyle = "rgba(15, 23, 42, 0.22)";
    ctx.fillRect(0, 0, w, 34);

    // Outer hammered gold filigree double border
    ctx.strokeStyle = "#e6b85c";
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(20, 12);
    ctx.lineTo(w - 20, 12);
    ctx.lineTo(w - 20, h - 26);
    ctx.lineTo(w * 0.5, h - 102);
    ctx.lineTo(20, h - 26);
    ctx.closePath();
    ctx.stroke();

    ctx.strokeStyle = "rgba(254, 240, 138, 0.55)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(30, 22);
    ctx.lineTo(w - 30, 22);
    ctx.lineTo(w - 30, h - 38);
    ctx.lineTo(w * 0.5, h - 114);
    ctx.lineTo(30, h - 38);
    ctx.closePath();
    ctx.stroke();

    // Center Vanguard Archipelago Compass-Rose & Crossed Mortar Emblem
    const cx = w * 0.5;
    const cy = 148;
    ctx.fillStyle = "rgba(14, 20, 34, 0.58)";
    ctx.beginPath();
    ctx.arc(cx, cy, 62, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#f5c469";
    ctx.lineWidth = 5;
    ctx.stroke();

    // 8-point nautical compass star
    ctx.fillStyle = "#f5c469";
    for (let i = 0; i < 8; i++) {
      const ang = (i * Math.PI) / 4;
      const outerR = i % 2 === 0 ? 54 : 34;
      const innerR = 14;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * outerR, cy + Math.sin(ang) * outerR);
      ctx.lineTo(cx + Math.cos(ang + 0.32) * innerR, cy + Math.sin(ang + 0.32) * innerR);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx + Math.cos(ang - 0.32) * innerR, cy + Math.sin(ang - 0.32) * innerR);
      ctx.closePath();
      ctx.fill();
    }
    // Center emerald gem medallion
    ctx.fillStyle = "#22c55e";
    ctx.beginPath();
    ctx.arc(cx, cy, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#fef3c7";
    ctx.lineWidth = 3;
    ctx.stroke();

    // Three golden chevron siege bars below emblem
    ctx.strokeStyle = "#f5c469";
    ctx.lineWidth = 5;
    for (let i = 0; i < 2; i++) {
      const yOff = 232 + i * 18;
      ctx.beginPath();
      ctx.moveTo(cx - 42, yOff - 10);
      ctx.lineTo(cx, yOff + 8);
      ctx.lineTo(cx + 42, yOff - 10);
      ctx.stroke();
    }
    ctx.restore();

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private createVolumetricFireMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      uniforms: {
        uTime: { value: 0 },
      },
      vertexShader: `
        uniform float uTime;
        varying vec2 vUv;
        void main() {
          vUv = uv;
          vec3 p = position;
          float sway = sin(uTime * 6.8 + p.y * 5.2 + p.x * 4.0) * 0.075 * uv.y;
          p.x += sway;
          p.z += cos(uTime * 5.4 + p.y * 4.4) * 0.055 * uv.y;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        varying vec2 vUv;
        float fireHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float fireNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(fireHash(i), fireHash(i + vec2(1.0, 0.0)), u.x),
            mix(fireHash(i + vec2(0.0, 1.0)), fireHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        void main() {
          vec2 uv = vUv;
          float xCentered = (uv.x - 0.5) * 2.0;
          float n1 = fireNoise(vec2(uv.x * 4.2, uv.y * 3.8 - uTime * 3.6));
          float n2 = fireNoise(vec2(uv.x * 8.4 + 3.1, uv.y * 7.0 - uTime * 5.8));
          float turb = (n1 * 0.65 + n2 * 0.35) - 0.48;
          float widthAtH = mix(0.92, 0.05, pow(max(1e-4, uv.y), 0.72));
          float d = abs(xCentered + turb * 0.48 * uv.y) / max(0.08, widthAtH);
          float baseIn = smoothstep(0.0, 0.12, uv.y);
          float tipOut = 1.0 - smoothstep(0.62, 1.0, uv.y + turb * 0.24);
          float shape = (1.0 - smoothstep(0.42, 1.0, d)) * baseIn * tipOut;
          float core = (1.0 - smoothstep(0.0, 0.58, d)) * (1.0 - smoothstep(0.06, 0.66, uv.y)) * baseIn;
          vec3 outerCol = vec3(0.96, 0.24, 0.03);
          vec3 midCol = vec3(1.0, 0.58, 0.08);
          vec3 coreCol = vec3(1.0, 0.95, 0.62);
          vec3 col = mix(outerCol, midCol, clamp(shape * 1.25, 0.0, 1.0));
          col = mix(col, coreCol, clamp(core * 1.35, 0.0, 1.0));
          float alpha = clamp(shape * 0.96 + core * 0.35, 0.0, 0.98);
          if (alpha < 0.03) discard;
          gl_FragColor = vec4(col * 1.28, alpha);
        }
      `,
    });
  }

  private ensureLobbyDiorama(world: SdfWorld): void {
    const scene = this.svc.worldScene?.scene;
    if (!scene) return;
    if (!this.dioramaGroup) {
      const group = new THREE.Group();
      group.name = "lobby_campfire_diorama";

      const ironMat = new THREE.MeshStandardMaterial({
        color: 0x303644,
        roughness: 0.52,
        metalness: 0.76,
      });
      const brassMat = new THREE.MeshStandardMaterial({
        color: 0xd9a64c,
        roughness: 0.32,
        metalness: 0.85,
      });
      const coalMat = new THREE.MeshStandardMaterial({
        color: 0x260f08,
        emissive: 0xff4c08,
        emissiveIntensity: 2.1,
        roughness: 0.9,
        metalness: 0.0,
      });

      // Sculpted hammered-iron tripod & lathe-turned Siege Brazier (zero BoxGeometry)
      const brazier = new THREE.Group();
      brazier.name = "lobby_siege_brazier";
      const bowlProfile = [
        new THREE.Vector2(0.0, 0.28),
        new THREE.Vector2(0.18, 0.30),
        new THREE.Vector2(0.28, 0.42),
        new THREE.Vector2(0.45, 0.62),
        new THREE.Vector2(0.49, 0.72),
        new THREE.Vector2(0.43, 0.74),
        new THREE.Vector2(0.36, 0.60),
      ];
      const bowl = new THREE.Mesh(
        new THREE.LatheGeometry(bowlProfile, 18),
        ironMat,
      );
      bowl.castShadow = true;
      bowl.receiveShadow = true;

      const brassRim = new THREE.Mesh(
        new THREE.TorusGeometry(0.46, 0.036, 10, 24),
        brassMat,
      );
      brassRim.rotation.x = Math.PI * 0.5;
      brassRim.position.y = 0.71;

      const lowerRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.26, 0.025, 8, 18),
        brassMat,
      );
      lowerRing.rotation.x = Math.PI * 0.5;
      lowerRing.position.y = 0.24;

      // 3 forged splayed tripod legs
      for (let i = 0; i < 3; i++) {
        const ang = (i * Math.PI * 2) / 3 + 0.4;
        const leg = new THREE.Mesh(
          new THREE.CylinderGeometry(0.032, 0.044, 0.62, 8),
          ironMat,
        );
        leg.position.set(Math.cos(ang) * 0.26, 0.28, Math.sin(ang) * 0.26);
        leg.rotation.z = -Math.cos(ang) * 0.28;
        leg.rotation.x = Math.sin(ang) * 0.28;
        leg.castShadow = true;
        brazier.add(leg);
      }

      // Clustered glowing charcoal ember bed (organic irregular stones, not a flat disc)
      const emberBed = new THREE.Group();
      emberBed.position.y = 0.66;
      for (let i = 0; i < 7; i++) {
        const ang = (i * Math.PI * 2) / 7;
        const rad = i === 0 ? 0 : 0.16 + (i % 2) * 0.06;
        const coal = new THREE.Mesh(
          new THREE.DodecahedronGeometry(i === 0 ? 0.15 : 0.105, 0),
          coalMat,
        );
        coal.position.set(Math.cos(ang) * rad, i === 0 ? 0.04 : 0.01, Math.sin(ang) * rad);
        coal.scale.set(1.15, 0.65, 1.0);
        coal.rotation.set(i * 0.7, i * 1.2, i * 0.4);
        emberBed.add(coal);
      }

      // Volumetric GLSL crossed animated flame ribbons (true stylized fire, zero flat cone!)
      const fireMat = this.createVolumetricFireMaterial();
      this.brazierFlameMat = fireMat;
      const flameGeo = new THREE.PlaneGeometry(0.76, 0.98, 4, 8);
      const flameA = new THREE.Mesh(flameGeo, fireMat);
      flameA.position.set(0, 1.12, 0);
      flameA.renderOrder = 4;
      const flameB = new THREE.Mesh(flameGeo, fireMat);
      flameB.position.set(0, 1.12, 0);
      flameB.rotation.y = Math.PI * 0.5;
      flameB.renderOrder = 4;
      const flameC = new THREE.Mesh(flameGeo, fireMat);
      flameC.position.set(0, 1.08, 0);
      flameC.rotation.y = Math.PI * 0.25;
      flameC.scale.set(0.78, 0.82, 0.78);
      flameC.renderOrder = 4;

      // 6 rising glowing ember spark motes drifting upward from the brazier
      const sparkGeo = new THREE.SphereGeometry(0.022, 6, 5);
      const sparkMat = new THREE.MeshBasicMaterial({
        color: 0xffc966,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      this.brazierEmberMotes = [];
      for (let i = 0; i < 6; i++) {
        const mote = new THREE.Mesh(sparkGeo, sparkMat);
        mote.position.set(0, 0.85 + i * 0.14, 0);
        mote.renderOrder = 5;
        brazier.add(mote);
        this.brazierEmberMotes.push(mote);
      }

      // 6 subtle golden twilight fireflies drifting lazily over the cobblestone terrace
      const flyGeo = new THREE.OctahedronGeometry(0.026, 0);
      const flyMat = new THREE.MeshBasicMaterial({
        color: 0xffe885,
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      this.lobbyFireflies = [];
      for (let i = 0; i < 6; i++) {
        const fly = new THREE.Mesh(flyGeo, flyMat);
        fly.name = `lobby_firefly_${i}`;
        fly.renderOrder = 5;
        group.add(fly);
        this.lobbyFireflies.push(fly);
      }

      const glowTex = getSharedGlowTexture();
      const spriteMat = new THREE.SpriteMaterial({
        ...(glowTex ? { map: glowTex } : {}),
        color: 0xff9b32,
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const halo = new THREE.Sprite(spriteMat);
      halo.position.set(0, 0.98, 0);
      halo.scale.set(2.25, 2.25, 1);
      this.brazierGlowSprite = halo;

      // 4 softly rising campfire wood-smoke wisps drifting above the brazier flames
      this.brazierSmokeWisps = [];
      for (let i = 0; i < 4; i++) {
        const wispMat = new THREE.SpriteMaterial({
          ...(glowTex ? { map: glowTex } : {}),
          color: 0x8f8780,
          transparent: true,
          opacity: 0.16,
          depthWrite: false,
        });
        const wisp = new THREE.Sprite(wispMat);
        wisp.name = `lobby_brazier_smoke_${i}`;
        wisp.position.set(0, 1.3 + i * 0.35, 0);
        wisp.scale.set(0.55, 0.55, 1);
        wisp.renderOrder = 3;
        brazier.add(wisp);
        this.brazierSmokeWisps.push(wisp);
      }

      // Multiplicative Gaussian warm hearth light pool (zero hard disc edge, 100% Low-tier mood survival!)
      const poolMat = createMultiplicativeLightPoolMaterial(0xff9c3b, 0.92);
      this.brazierPoolMat = poolMat;
      const hearthPool = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 5.2), poolMat);
      hearthPool.rotation.x = -Math.PI * 0.5;
      hearthPool.position.y = 0.05;
      hearthPool.renderOrder = 1;

      brazier.add(
        bowl,
        brassRim,
        lowerRing,
        emberBed,
        flameA,
        flameB,
        flameC,
        halo,
        hearthPool,
      );
      group.add(brazier);

      // Tall brass-capped Heraldic Guild War Standard planted behind the brazier
      const bannerGroup = new THREE.Group();
      bannerGroup.name = "lobby_guild_banner";
      bannerGroup.position.set(-0.72, 0, -0.68);
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.036, 0.048, 2.65, 10),
        ironMat,
      );
      pole.position.y = 1.32;
      pole.castShadow = true;
      const poleCollar = new THREE.Mesh(
        new THREE.TorusGeometry(0.056, 0.018, 8, 16),
        brassMat,
      );
      poleCollar.rotation.x = Math.PI * 0.5;
      poleCollar.position.y = 2.34;
      const finial = new THREE.Mesh(new THREE.OctahedronGeometry(0.115, 0), brassMat);
      finial.position.y = 2.72;
      const crossbar = new THREE.Mesh(
        new THREE.CylinderGeometry(0.024, 0.024, 0.84, 8),
        brassMat,
      );
      crossbar.rotation.z = Math.PI * 0.5;
      crossbar.position.set(0.36, 2.34, 0);
      const capTip = new THREE.Mesh(new THREE.SphereGeometry(0.042, 8, 6), brassMat);
      capTip.position.set(0.79, 2.34, 0);

      const bannerTex = this.createHeraldicBannerTexture(this.bannerSpecies);
      this.bannerTexture = bannerTex;
      const clothMat = new THREE.MeshStandardMaterial({
        ...(bannerTex ? { map: bannerTex, alphaTest: 0.35 } : { color: 0x991b1b }),
        emissive: 0x300a08,
        emissiveIntensity: 0.22,
        roughness: 0.84,
        metalness: 0.08,
        side: THREE.DoubleSide,
      });
      const clothGeo = new THREE.PlaneGeometry(0.78, 1.28, 10, 14);
      const posAttr = clothGeo.getAttribute("position");
      if (posAttr instanceof THREE.BufferAttribute) {
        this.bannerBasePositions = new Float32Array(posAttr.array);
      }
      const cloth = new THREE.Mesh(clothGeo, clothMat);
      cloth.position.set(0.38, 1.69, 0);
      cloth.castShadow = true;
      this.bannerClothMesh = cloth;
      bannerGroup.add(pole, poleCollar, finial, crossbar, capTip, cloth);
      group.add(bannerGroup);

      this.dioramaGroup = group;
      scene.add(group);

      // Sculpted Cast-Iron Mortar Shell Pyramid & Coiled Hemp Siege Rope beside Windmill doorstep (zero BoxGeometry)
      const stackGroup = new THREE.Group();
      stackGroup.name = "lobby_artillery_stack";
      const hempMat = new THREE.MeshStandardMaterial({
        color: 0xb69562,
        roughness: 0.92,
        metalness: 0.02,
      });
      const shellIronMat = new THREE.MeshStandardMaterial({
        color: 0x2a313b,
        roughness: 0.44,
        metalness: 0.72,
      });
      const ropeCoilGeo = new THREE.TorusGeometry(0.29, 0.044, 8, 20);
      const ropeLower = new THREE.Mesh(ropeCoilGeo, hempMat);
      ropeLower.rotation.x = Math.PI * 0.5;
      ropeLower.position.set(0, 0.044, 0);
      ropeLower.castShadow = true;
      ropeLower.receiveShadow = true;
      const ropeUpper = new THREE.Mesh(ropeCoilGeo, hempMat);
      ropeUpper.rotation.x = Math.PI * 0.5;
      ropeUpper.position.set(0.01, 0.11, -0.01);
      ropeUpper.scale.set(0.88, 0.88, 0.9);
      ropeUpper.castShadow = true;
      stackGroup.add(ropeLower, ropeUpper);

      const shellGeo = new THREE.SphereGeometry(0.135, 14, 10);
      const fuseCollarGeo = new THREE.CylinderGeometry(0.036, 0.044, 0.042, 8);
      const bandGeo = new THREE.TorusGeometry(0.136, 0.011, 6, 16);
      const fuseCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0.145, 0),
        new THREE.Vector3(0.035, 0.21, 0.02),
        new THREE.Vector3(0.088, 0.225, 0.042),
      ]);
      const fuseGeo = new THREE.TubeGeometry(fuseCurve, 8, 0.0085, 6, false);
      const shellBasePos: ReadonlyArray<readonly [number, number, number]> = [
        [0, 0.15, 0.155],
        [-0.14, 0.15, -0.09],
        [0.14, 0.15, -0.09],
        [0, 0.355, 0.0],
      ];
      for (let s = 0; s < shellBasePos.length; s++) {
        const sp = shellBasePos[s];
        if (!sp) continue;
        const shell = new THREE.Mesh(shellGeo, shellIronMat);
        shell.position.set(sp[0], sp[1], sp[2]);
        shell.castShadow = true;
        shell.receiveShadow = true;
        const collar = new THREE.Mesh(fuseCollarGeo, brassMat);
        collar.position.set(0, 0.135, 0);
        shell.add(collar);
        if (s === shellBasePos.length - 1) {
          const band = new THREE.Mesh(bandGeo, brassMat);
          band.rotation.x = Math.PI * 0.5;
          const fuse = new THREE.Mesh(fuseGeo, hempMat);
          shell.add(band, fuse);
        }
        stackGroup.add(shell);
      }

      // Sculpted telescoping Forged-Brass Coastal Siege Spyglass resting beside the mortar shells (zero BoxGeometry)
      const spyglass = new THREE.Group();
      spyglass.name = "lobby_brass_spyglass";
      const leatherGripMat = new THREE.MeshStandardMaterial({
        color: 0x5c361e,
        roughness: 0.82,
        metalness: 0.06,
      });
      const lensMat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0c4a6e,
        emissiveIntensity: 0.45,
        roughness: 0.14,
        metalness: 0.28,
      });
      const barrelOuter = new THREE.Mesh(
        new THREE.CylinderGeometry(0.056, 0.048, 0.24, 10),
        leatherGripMat,
      );
      const barrelMid = new THREE.Mesh(
        new THREE.CylinderGeometry(0.044, 0.039, 0.16, 10),
        brassMat,
      );
      barrelMid.position.y = -0.18;
      const barrelEye = new THREE.Mesh(
        new THREE.CylinderGeometry(0.033, 0.029, 0.11, 10),
        brassMat,
      );
      barrelEye.position.y = -0.29;
      const frontRim = new THREE.Mesh(
        new THREE.TorusGeometry(0.057, 0.009, 6, 14),
        brassMat,
      );
      frontRim.rotation.x = Math.PI * 0.5;
      frontRim.position.y = 0.12;
      const midRim = new THREE.Mesh(
        new THREE.TorusGeometry(0.049, 0.0075, 6, 14),
        brassMat,
      );
      midRim.rotation.x = Math.PI * 0.5;
      midRim.position.y = -0.115;
      const lensCap = new THREE.Mesh(
        new THREE.CylinderGeometry(0.049, 0.049, 0.012, 12),
        lensMat,
      );
      lensCap.position.y = 0.122;
      spyglass.add(barrelOuter, barrelMid, barrelEye, frontRim, midRim, lensCap);
      spyglass.position.set(-0.34, 0.072, 0.14);
      spyglass.rotation.set(Math.PI * 0.46, 0.28, -0.52);
      for (const part of spyglass.children) {
        part.castShadow = true;
        part.receiveShadow = true;
      }
      stackGroup.add(spyglass);

      this.artilleryStackGroup = stackGroup;
      scene.add(stackGroup);
    }

    // Position the Siege Brazier cleanly to the hero's front-left on solid terrace ground
    const toCenterX = world.centerX - this.heroPos.x;
    const toCenterZ = world.centerZ - this.heroPos.z;
    const len = Math.hypot(toCenterX, toCenterZ);
    const dirX = len > 0.1 ? toCenterX / len : 0.7;
    const dirZ = len > 0.1 ? toCenterZ / len : -0.7;
    const rightX = -dirZ;
    const rightZ = dirX;

    const bx = this.heroPos.x - rightX * 1.48 + dirX * 0.32;
    const bz = this.heroPos.z - rightZ * 1.48 + dirZ * 0.32;
    const by = world.getSurfaceY(bx, bz);
    if (by !== null && Math.abs(by - this.heroPos.y) <= 1.2) {
      this.dioramaGroup.position.set(bx, by, bz);
      this.bannerBaseRotY = Math.atan2(dirX, dirZ) + 0.35;
      this.dioramaGroup.rotation.y = this.bannerBaseRotY;
      this.dioramaGroup.visible = true;
    } else {
      this.dioramaGroup.visible = false;
    }

    if (this.artilleryStackGroup) {
      const sx = this.heroPos.x + rightX * 1.14 + dirX * 0.16;
      const sz = this.heroPos.z + rightZ * 1.14 + dirZ * 0.16;
      const sy = world.getSurfaceY(sx, sz);
      if (sy !== null && Math.abs(sy - this.heroPos.y) <= 0.75) {
        this.artilleryStackGroup.position.set(sx, sy, sz);
        this.artilleryStackGroup.rotation.y = Math.atan2(dirX, dirZ) - 0.4;
        this.artilleryStackGroup.visible = true;
      } else {
        this.artilleryStackGroup.visible = false;
      }
    }
  }

  public isReducedMotion(): boolean {
    return this.reducedMotion;
  }

  public setViewportAspect(width: number, height: number): void {
    if (!Number.isFinite(width) || !Number.isFinite(height) || height <= 0) {
      return;
    }
    this.viewportAspect = clamp(width / height, 0.35, 4.5);
  }

  public startSwoopToPlay(
    targetPos: Vec3,
    targetLookAt: Vec3,
    durationSec = 0.85,
  ): void {
    const startPos = this.cameraInitialized
      ? this.currentCamPos
      : this.svc.cameraRig.camera.position;
    const startLook = this.cameraInitialized
      ? this.currentLookAt
      : this.targetLookAt;
    this.swoopStartPos.copy(startPos);
    this.swoopStartLookAt.copy(startLook);
    this.swoopEndPos.set(targetPos.x, targetPos.y, targetPos.z);
    this.swoopEndLookAt.set(targetLookAt.x, targetLookAt.y, targetLookAt.z);
    this.swoopElapsed = 0;
    this.swoopDuration = this.reducedMotion ? 0 : Math.max(0.05, durationSec);
    if (this.swoopDuration <= 0) {
      this.swoopActive = false;
      this.svc.cameraRig.camera.position.copy(this.swoopEndPos);
      this.svc.cameraRig.camera.lookAt(this.swoopEndLookAt);
      return;
    }
    this.swoopActive = true;
  }

  public isSwooping(): boolean {
    return this.swoopActive;
  }

  public cancelSwoop(): void {
    this.swoopActive = false;
    this.swoopElapsed = 0;
  }

  public updateSwoopToPlay(dtSec: number): boolean {
    if (!this.swoopActive) {
      return false;
    }
    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.1)) : 0.016;
    if (this.reducedMotion || this.swoopDuration <= 0) {
      this.swoopActive = false;
      this.svc.cameraRig.camera.position.copy(this.swoopEndPos);
      this.svc.cameraRig.camera.lookAt(this.swoopEndLookAt);
      return false;
    }
    this.swoopElapsed += safeDt;
    const rawT = clamp(this.swoopElapsed / this.swoopDuration, 0, 1);
    const eased = 1 - Math.pow(1 - rawT, 3);
    this.svc.cameraRig.camera.position.lerpVectors(
      this.swoopStartPos,
      this.swoopEndPos,
      eased,
    );
    this.swoopScratchLookAt.lerpVectors(
      this.swoopStartLookAt,
      this.swoopEndLookAt,
      eased,
    );
    this.svc.cameraRig.camera.lookAt(this.swoopScratchLookAt);
    if (rawT >= 1) {
      this.swoopActive = false;
      return false;
    }
    return true;
  }

  /** Set normalized pointer parallax offset (`nx`, `ny` in `[-1, 1]`) for interactive hero inspection. */
  public setPointerOffset(nx: number, ny: number): void {
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
      return;
    }
    this.pointerOffsetX = clamp(nx, -1, 1);
    this.pointerOffsetY = clamp(ny, -1, 1);
    this.hasExplicitPointer = true;
  }

  public applyPreviewWorld(
    theme: ThemeId,
    rebuildTerrain: boolean,
    profile: PlayerProfile,
    elapsedSec: number,
  ): void {
    this.previewTheme = theme;
    this.swoopActive = false;
    this.swoopElapsed = 0;
    this.svc.onThemeApplied(theme);
    if (rebuildTerrain) {
      this.svc.setWorld(new SdfWorld(4242, theme, "duel"));
      this.cameraInitialized = false;
    }
    const world = this.svc.getWorld();
    this.lastCamGroundQx = Number.NaN;
    this.lastCamGroundQz = Number.NaN;

    this.svc.worldScene.configureForWorldSize(
      world.worldWidth,
      world.worldHeight,
      world.worldDepth,
    );
    this.svc.worldScene.setTheme(world.theme);
    this.svc.terrainRenderer.setTheme(world.theme);
    const sunDir =
      typeof this.svc.worldScene.getSunDirection === "function"
        ? this.svc.worldScene.getSunDirection()
        : this.svc.getThemeSunDirection(world.theme);
    this.svc.terrainRenderer.setSunDirection(sunDir);
    if (typeof this.svc.environmentProps.setSunDirection === "function") {
      this.svc.environmentProps.setSunDirection(sunDir);
    }
    this.svc.vfx.setWorldBounds(
      world.worldWidth,
      world.worldHeight,
      world.worldDepth,
    );
    if (rebuildTerrain) {
      this.svc.terrainRenderer.rebuildAll(world);
    }
    this.svc.terrainRenderer.setWaterLevel(1.8);
    this.svc.worldScene.setWaterLevel(1.8);
    this.svc.worldScene.updateShorelineFromWorld(world, 1.8);
    this.svc.onShorelineBaked(1.8);

    const previewSpawns = world.findSpawnPoints(LOBBY_SHOWCASE_SPECIES.length);
    this.previewHazards = world
      .findHazardPoints(previewSpawns)
      .map((p, idx) => ({
        id: `preview-haz-${idx + 1}`,
        type: p.type,
        position: { ...p.position },
        radius: p.radius,
        active: true,
      }));

    // Reserve a clear foreground corridor around the lobby camera & its left/right peripheral frustum
    // so no landmark pillar, ruin arch, boulder, or tree ever grazes the camera lens edges.
    const heroIdx = selectHeroShowcaseIndex(world, previewSpawns);
    const previewHero = previewSpawns[heroIdx] ?? previewSpawns[0];
    const camAvoidPoints: Vec3[] = [];
    if (previewHero) {
      const toCenterX = world.centerX - previewHero.x;
      const toCenterZ = world.centerZ - previewHero.z;
      const len = Math.hypot(toCenterX, toCenterZ);
      const dirX = len > 0.1 ? toCenterX / len : 0.7;
      const dirZ = len > 0.1 ? toCenterZ / len : -0.7;
      const rightX = -dirZ;
      const rightZ = dirX;
      const camX = previewHero.x - dirX * 3.85 + rightX * 0.35;
      const camZ = previewHero.z - dirZ * 3.85 + rightZ * 0.35;
      const pushClearance = (ax: number, az: number): void => {
        const surfY = world.getSurfaceY(ax, az);
        if (surfY !== null && Number.isFinite(surfY)) {
          camAvoidPoints.push({ x: ax, y: surfY, z: az });
          if (Math.abs(surfY - previewHero.y) > 1.2) {
            camAvoidPoints.push({ x: ax, y: previewHero.y, z: az });
          }
        } else {
          camAvoidPoints.push({ x: ax, y: previewHero.y, z: az });
        }
      };
      pushClearance(camX, camZ);
      pushClearance(camX + rightX * 2.6, camZ + rightZ * 2.6);
      pushClearance(camX - rightX * 2.6, camZ - rightZ * 2.6);
      pushClearance(
        previewHero.x - dirX * 1.9 + rightX * 1.6,
        previewHero.z - dirZ * 1.9 + rightZ * 1.6,
      );
      pushClearance(
        previewHero.x - dirX * 1.9 - rightX * 1.6,
        previewHero.z - dirZ * 1.9 - rightZ * 1.6,
      );
    }

    const basePreviewAvoid: Vec3[] = [
      ...previewSpawns,
      ...this.previewHazards.map((h) => h.position),
      ...camAvoidPoints,
    ];
    const previewBridges = world.findBridgeSpans(basePreviewAvoid);
    const previewAvoidWithBridges: Vec3[] = [...basePreviewAvoid];
    for (const bridge of previewBridges) {
      previewAvoidWithBridges.push(bridge.start, bridge.end);
      for (const t of [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875] as const) {
        previewAvoidWithBridges.push({
          x: bridge.start.x + (bridge.end.x - bridge.start.x) * t,
          y: bridge.start.y + (bridge.end.y - bridge.start.y) * t,
          z: bridge.start.z + (bridge.end.z - bridge.start.z) * t,
        });
      }
    }
    this.svc.environmentProps.rebuild(world, 1.8, previewAvoidWithBridges);
    this.svc.environmentProps.syncHazards(this.previewHazards, elapsedSec);

    this.spawnShowcaseCritters(profile);
  }

  public spawnShowcaseCritters(profile: PlayerProfile): void {
    this.svc.rigSync.clear();
    const world = this.svc.getWorld();
    const spawns = world.findSpawnPoints(LOBBY_SHOWCASE_SPECIES.length);
    const heroIdx = selectHeroShowcaseIndex(world, spawns);
    const heroPos = spawns[heroIdx] ??
      spawns[0] ?? {
        x: world.centerX - 10,
        y: 10,
        z: world.centerZ + 10,
      };
    this.heroPos = { ...heroPos };
    this.cachedWorldSpawns = spawns.map((s) => ({ ...s }));
    this.cachedHeroIdx = heroIdx;
    this.cachedBgSpecies = [];

    // Lazy-preload only the selected hero species GLB on lobby entry instead of eagerly fetching all species
    void loadSpeciesModel(profile.selectedSpecies);

    const heroRig = new CritterRig(
      profile.selectedSpecies,
      profile.selectedColor,
      profile.displayName,
    );
    heroRig.root.position.set(heroPos.x, heroPos.y, heroPos.z);
    const heroHp = heroRig.root.getObjectByName("hp_bar_sprite");
    if (heroHp) {
      heroHp.visible = false;
    }
    heroRig.updateDropShadow(heroPos.y);
    heroRig.setForgeTierVisual(this.resolveHighestForgeTier(profile));
    this.svc.rigSync.setRig("preview-hero", heroRig);

    const remainingSpawns = spawns.filter((_, idx) => idx !== heroIdx);
    const others = LOBBY_SHOWCASE_SPECIES.filter(
      (s) => s.species !== profile.selectedSpecies,
    );
    for (let i = 0; i < others.length; i++) {
      const spec = others[i];
      if (!spec) continue;
      this.cachedBgSpecies.push(spec.species);
      const pos = remainingSpawns[i] ?? {
        x: world.centerX - 6 + i * 4,
        y: 10,
        z: world.centerZ,
      };
      const rig = new CritterRig(spec.species, spec.color, spec.label);
      rig.root.position.set(pos.x, pos.y, pos.z);
      rig.root.rotation.y = Math.atan2(
        world.centerX - pos.x,
        world.centerZ - pos.z,
      );
      const hpBar = rig.root.getObjectByName("hp_bar_sprite");
      if (hpBar) {
        hpBar.visible = false;
      }
      rig.updateDropShadow(pos.y);
      this.svc.rigSync.setRig(`preview-${i}`, rig);
    }
  }

  /** Trigger a playful celebratory hop, guild spark burst & pedestal ring when the player clicks the Lobby Hero. */
  public triggerHeroSalute(species: SpeciesId): boolean {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (now - this.lastHeroSaluteMs < 650) {
      return false;
    }
    this.lastHeroSaluteMs = now;
    if (!this.reducedMotion) {
      this.heroSwapFlourishSec = 0.64;
      const specMeta = LOBBY_SHOWCASE_SPECIES.find((s) => s.species === species);
      const accentColor = new THREE.Color(specMeta?.color ?? "#f59e0b");
      if (typeof this.svc.vfx.spawnVelocitySparkBurst === "function") {
        this.svc.vfx.spawnVelocitySparkBurst(
          { x: this.heroPos.x, y: this.heroPos.y + 0.62, z: this.heroPos.z },
          16,
          { colorHex: accentColor.getHex(), endColorHex: 0xfde68a },
        );
      }
      if (this.dioramaGroup) {
        if (!this.heroSwapRingMesh) {
          const ringGeo = new THREE.RingGeometry(0.52, 0.72, 32);
          ringGeo.rotateX(-Math.PI * 0.5);
          const ringMat = new THREE.MeshBasicMaterial({
            color: accentColor,
            transparent: true,
            opacity: 0,
            depthWrite: false,
            side: THREE.DoubleSide,
          });
          ringMat.userData.excludeFromGtao = true;
          const ring = new THREE.Mesh(ringGeo, ringMat);
          ring.name = "lobby_hero_swap_ring";
          ring.renderOrder = 4;
          this.dioramaGroup.add(ring);
          this.heroSwapRingMesh = ring;
          this.heroSwapRingMat = ringMat;
        }
        if (this.heroSwapRingMat) {
          this.heroSwapRingMat.color.copy(accentColor);
        }
      }
    }
    return true;
  }

  /** Update the live Lobby showcase hero's 3D shoulder mortar sheen after Siege Forge upgrades. */
  public syncHeroForgeVisual(profile: PlayerProfile): void {
    const heroRig = this.svc.rigSync.get("preview-hero");
    if (heroRig && typeof heroRig.setForgeTierVisual === "function") {
      heroRig.setForgeTierVisual(this.resolveHighestForgeTier(profile));
    }
  }

  private resolveHighestForgeTier(profile: PlayerProfile): number {
    let best = 1;
    const levels = profile.forgeLevels ?? {};
    for (const tier of Object.values(levels)) {
      if (typeof tier === "number" && Number.isFinite(tier) && tier > best) {
        best = tier;
      }
    }
    return best;
  }

  /**
   * Hot-swap the foreground hero rig when changing species/color in the lobby
   * without tearing down all 5 background showcase critters.
   */
  public swapSelectedHero(profile: PlayerProfile): void {
    const existingHero = this.svc.rigSync.get("preview-hero");
    if (!existingHero || this.cachedBgSpecies.length === 0) {
      this.spawnShowcaseCritters(profile);
      return;
    }

    const world = this.svc.getWorld();
    const prevHeroSpecies = existingHero.species;
    void loadSpeciesModel(profile.selectedSpecies);

    const heroRig = new CritterRig(
      profile.selectedSpecies,
      profile.selectedColor,
      profile.displayName,
    );
    heroRig.root.position.set(this.heroPos.x, this.heroPos.y, this.heroPos.z);
    const heroHp = heroRig.root.getObjectByName("hp_bar_sprite");
    if (heroHp) {
      heroHp.visible = false;
    }
    heroRig.updateDropShadow(this.heroPos.y);
    heroRig.setForgeTierVisual(this.resolveHighestForgeTier(profile));
    this.svc.rigSync.setRig("preview-hero", heroRig);

    if (this.bannerSpecies !== profile.selectedSpecies) {
      this.bannerSpecies = profile.selectedSpecies;
      if (this.bannerClothMesh) {
        const nextTex = this.createHeraldicBannerTexture(this.bannerSpecies);
        if (nextTex) {
          const mat = this.bannerClothMesh.material;
          if (mat instanceof THREE.MeshStandardMaterial) {
            this.bannerTexture?.dispose();
            this.bannerTexture = nextTex;
            mat.map = nextTex;
            mat.needsUpdate = true;
          } else {
            nextTex.dispose();
          }
        }
      }
    }

    if (prevHeroSpecies !== profile.selectedSpecies) {
      if (!this.reducedMotion) {
        this.heroSwapFlourishSec = 0.72;
        const specMeta = LOBBY_SHOWCASE_SPECIES.find(
          (s) => s.species === profile.selectedSpecies,
        );
        const accentColor = new THREE.Color(specMeta?.color ?? "#f59e0b");
        if (typeof this.svc.vfx.spawnVelocitySparkBurst === "function") {
          this.svc.vfx.spawnVelocitySparkBurst(
            { x: this.heroPos.x, y: this.heroPos.y + 0.55, z: this.heroPos.z },
            14,
            { colorHex: accentColor.getHex(), endColorHex: 0xfde68a },
          );
        }
        if (this.dioramaGroup) {
          if (!this.heroSwapRingMesh) {
            const ringGeo = new THREE.RingGeometry(0.52, 0.72, 32);
            ringGeo.rotateX(-Math.PI * 0.5);
            const ringMat = new THREE.MeshBasicMaterial({
              color: accentColor,
              transparent: true,
              opacity: 0,
              depthWrite: false,
              side: THREE.DoubleSide,
            });
            ringMat.userData.excludeFromGtao = true;
            const ring = new THREE.Mesh(ringGeo, ringMat);
            ring.name = "lobby_hero_swap_ring";
            ring.renderOrder = 4;
            this.dioramaGroup.add(ring);
            this.heroSwapRingMesh = ring;
            this.heroSwapRingMat = ringMat;
          }
          if (this.heroSwapRingMat) {
            this.heroSwapRingMat.color.copy(accentColor);
          }
        }
      }
      const swapSlot = this.cachedBgSpecies.indexOf(profile.selectedSpecies);
      const prevSpec = LOBBY_SHOWCASE_SPECIES.find(
        (s) => s.species === prevHeroSpecies,
      );
      if (swapSlot >= 0 && prevSpec) {
        const remainingSpawns = this.cachedWorldSpawns.filter(
          (_, idx) => idx !== this.cachedHeroIdx,
        );
        const pos = remainingSpawns[swapSlot] ?? {
          x: world.centerX - 6 + swapSlot * 4,
          y: 10,
          z: world.centerZ,
        };
        const bgRig = new CritterRig(
          prevSpec.species,
          prevSpec.color,
          prevSpec.label,
        );
        bgRig.root.position.set(pos.x, pos.y, pos.z);
        bgRig.root.rotation.y = Math.atan2(
          world.centerX - pos.x,
          world.centerZ - pos.z,
        );
        const hpBar = bgRig.root.getObjectByName("hp_bar_sprite");
        if (hpBar) {
          hpBar.visible = false;
        }
        bgRig.updateDropShadow(pos.y);
        this.cachedBgSpecies[swapSlot] = prevSpec.species;
        this.svc.rigSync.setRig(`preview-${swapSlot}`, bgRig);
      }
    }
  }

  public updateBackdrop(
    dtSec: number,
    elapsedSec: number,
    pointerX: number,
    pointerY: number,
  ): Vec3 {
    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.1)) : 0.016;
    const t = this.reducedMotion
      ? 0
      : Number.isFinite(elapsedSec)
        ? elapsedSec
        : 0;
    const world = this.svc.getWorld();

    const previewWind: Vec3 = { x: 2.4, y: 0, z: 1.1 };
    if (typeof this.svc.worldScene.setWind === "function") {
      this.svc.worldScene.setWind(previewWind);
    }
    if (!this.reducedMotion) {
      if (typeof this.svc.terrainRenderer.update === "function") {
        this.svc.terrainRenderer.update(safeDt, t);
      }
      this.svc.vfx.updateWindRibbons(previewWind, safeDt);
      this.svc.environmentProps.updateWind(previewWind, t);
      this.svc.environmentProps.syncHazards(this.previewHazards, t);
    }

    const activePx = this.reducedMotion
      ? 0
      : this.hasExplicitPointer
        ? this.pointerOffsetX
        : Number.isFinite(pointerX)
          ? clamp(pointerX, -1, 1)
          : 0;
    const activePy = this.reducedMotion
      ? 0
      : this.hasExplicitPointer
        ? this.pointerOffsetY
        : Number.isFinite(pointerY)
          ? clamp(pointerY, -1, 1)
          : 0;
    const ptrAlpha = this.reducedMotion ? 1 : 1 - Math.exp(-6.5 * safeDt);
    this.smoothPointerX += (activePx - this.smoothPointerX) * ptrAlpha;
    this.smoothPointerY += (activePy - this.smoothPointerY) * ptrAlpha;

    const hero = this.heroPos;
    const toCenterX = world.centerX - hero.x;
    const toCenterZ = world.centerZ - hero.z;
    const toCenterLen = Math.hypot(toCenterX, toCenterZ);
    const baseDirX = toCenterLen > 0.1 ? toCenterX / toCenterLen : 0.7;
    const baseDirZ = toCenterLen > 0.1 ? toCenterZ / toCenterLen : -0.7;

    const sway = this.reducedMotion
      ? 0
      : Math.sin(t * 0.22) * 0.18 + this.smoothPointerX * 0.18;
    const cosS = Math.cos(sway);
    const sinS = Math.sin(sway);
    const dirX = baseDirX * cosS - baseDirZ * sinS;
    const dirZ = baseDirX * sinS + baseDirZ * cosS;

    const rightX = -dirZ;
    const rightZ = dirX;

    // Adaptive viewport framing:
    // - Portrait mobile (< 1.0): center hero cleanly above bottom dock
    // - Ultrawide (>= 2.2, e.g. 5120x1440): pull back slightly to frame right-third vista
    // - Standard 16:9 (1280x720..1440p): exact 3.85m hero stage at right third (x ~= 0.65)
    const isPortrait = this.viewportAspect < 1.0;
    const isUltrawide = this.viewportAspect >= 2.2;
    const camDist = isPortrait ? 4.65 : isUltrawide ? 4.35 : 3.85;
    const camRightPull = isPortrait ? 0.08 : isUltrawide ? 0.42 : 0.35;
    const lookRightOffset = isPortrait ? -0.06 : isUltrawide ? -1.12 : -0.92;
    const camHeightLift = isPortrait ? 1.62 : 1.54;
    const camBob = this.reducedMotion ? 0 : Math.sin(t * 0.42) * 0.08;

    const camX = hero.x - dirX * camDist + rightX * camRightPull;
    const camZ = hero.z - dirZ * camDist + rightZ * camRightPull;
    const rawCamY =
      hero.y + camHeightLift + camBob - this.smoothPointerY * 0.18;

    // Quantized surface height lookup avoids per-frame full SDF column raymarches when camera is steady
    const qx = Math.round(camX * 2);
    const qz = Math.round(camZ * 2);
    if (qx !== this.lastCamGroundQx || qz !== this.lastCamGroundQz) {
      this.lastCamGroundQx = qx;
      this.lastCamGroundQz = qz;
      this.cachedCamGroundY = world.getSurfaceY(camX, camZ) ?? 0;
    }
    const camY = Math.max(rawCamY, this.cachedCamGroundY + 1.35);

    this.targetCamPos.set(camX, camY, camZ);
    this.targetLookAt.set(
      hero.x + rightX * lookRightOffset + dirX * 1.15,
      hero.y + 0.96,
      hero.z + rightZ * lookRightOffset + dirZ * 1.15,
    );

    if (!this.cameraInitialized || this.reducedMotion) {
      this.currentCamPos.copy(this.targetCamPos);
      this.currentLookAt.copy(this.targetLookAt);
      this.cameraInitialized = true;
    } else {
      const camAlpha = 1 - Math.exp(-5.5 * safeDt);
      this.currentCamPos.lerp(this.targetCamPos, camAlpha);
      this.currentLookAt.lerp(this.targetLookAt, camAlpha);
    }

    if (!this.swoopActive) {
      this.svc.cameraRig.camera.position.copy(this.currentCamPos);
      this.svc.cameraRig.camera.lookAt(this.currentLookAt);
    }

    if (typeof this.svc.environmentProps.updateAimOcclusion === "function") {
      this.svc.environmentProps.updateAimOcclusion({
        cameraPos: {
          x: this.currentCamPos.x,
          y: this.currentCamPos.y,
          z: this.currentCamPos.z,
        },
        critterPos: hero,
      });
    }

    // Rich warm key + sky-blue rim showcase lighting + gentle lobby diorama depth focus
    if (typeof this.svc.worldScene.setLobbyHeroSpotlight === "function") {
      this.svc.worldScene.setLobbyHeroSpotlight(hero, {
        x: this.currentCamPos.x,
        y: this.currentCamPos.y,
        z: this.currentCamPos.z,
      });
    }
    if (typeof this.svc.worldScene.setLobbyDioramaFocus === "function") {
      this.svc.worldScene.setLobbyDioramaFocus(0.55);
    }

    // Sync drifting cloud shadows, storm wetness & lantern warmth across terrain and props
    if (
      typeof this.svc.terrainRenderer.setWeatherAtmosphere === "function" &&
      typeof this.svc.worldScene.getCloudShadowStrength === "function"
    ) {
      this.svc.terrainRenderer.setWeatherAtmosphere(
        previewWind.x,
        previewWind.z,
        this.svc.worldScene.getCloudShadowStrength(),
        this.svc.worldScene.getSurfaceWetness(),
      );
    }
    if (
      typeof this.svc.environmentProps.setLanternGlowIntensity === "function" &&
      typeof this.svc.worldScene.getLanternGlowIntensity === "function"
    ) {
      this.svc.environmentProps.setLanternGlowIntensity(
        Math.max(1.15, this.svc.worldScene.getLanternGlowIntensity()),
      );
    }

    // Animate Lobby Campfire Brazier volumetric GLSL fire, rising embers, hearth pool & cloth ripple
    this.ensureLobbyDiorama(world);
    if (this.dioramaGroup && this.dioramaGroup.visible) {
      const flk =
        0.9 + 0.08 * Math.sin(t * 7.1) + 0.04 * Math.cos(t * 14.3);
      const fireTime = this.brazierFlameMat?.uniforms.uTime;
      if (fireTime) {
        fireTime.value = t;
      }
      for (let i = 0; i < this.brazierEmberMotes.length; i++) {
        const mote = this.brazierEmberMotes[i];
        if (!mote) continue;
        const cycle = (t * 0.55 + i * 0.167) % 1;
        const swirl = t * 1.9 + i * 1.45;
        const rad = 0.08 + cycle * 0.26;
        mote.position.set(
          Math.cos(swirl) * rad,
          0.78 + cycle * 1.05,
          Math.sin(swirl) * rad,
        );
        const s = Math.sin(cycle * Math.PI) * 1.15;
        mote.scale.setScalar(Math.max(0.01, s));
      }
      for (let i = 0; i < this.lobbyFireflies.length; i++) {
        const fly = this.lobbyFireflies[i];
        if (!fly) continue;
        const ang = t * (0.42 + (i % 3) * 0.14) + i * 1.08;
        const rad = 1.15 + (i % 3) * 0.52 + Math.sin(t * 1.1 + i * 2.1) * 0.24;
        fly.position.set(
          Math.cos(ang) * rad + 0.55,
          0.65 + (i % 3) * 0.42 + Math.sin(t * 1.65 + i * 1.7) * 0.28,
          Math.sin(ang) * rad,
        );
        const blink = 0.35 + 0.85 * Math.pow(0.5 + 0.5 * Math.sin(t * 2.9 + i * 2.3), 2);
        fly.scale.setScalar(blink);
      }
      if (this.brazierGlowSprite) {
        const hs = 2.25 * flk;
        this.brazierGlowSprite.scale.set(hs, hs, 1);
      }
      for (let i = 0; i < this.brazierSmokeWisps.length; i++) {
        const wisp = this.brazierSmokeWisps[i];
        if (!wisp) continue;
        const cyc = (t * 0.28 + i * 0.25) % 1;
        wisp.position.set(
          Math.sin(t * 1.1 + i * 1.9) * (0.08 + cyc * 0.28) + cyc * 0.32,
          1.22 + cyc * 1.55,
          Math.cos(t * 0.9 + i * 1.5) * (0.08 + cyc * 0.22),
        );
        const wScale = 0.42 + cyc * 0.95;
        wisp.scale.set(wScale, wScale, 1);
        if (wisp.material instanceof THREE.SpriteMaterial) {
          wisp.material.opacity = Math.sin(cyc * Math.PI) * 0.17;
        }
      }
      const uTime = this.brazierPoolMat?.uniforms.uTime;
      if (uTime) {
        uTime.value = t;
      }
      if (this.bannerClothMesh && this.bannerBasePositions) {
        const pos = this.bannerClothMesh.geometry.getAttribute("position");
        if (pos instanceof THREE.BufferAttribute) {
          for (let i = 0; i < pos.count; i++) {
            const bx = this.bannerBasePositions[i * 3] ?? 0;
            const by = this.bannerBasePositions[i * 3 + 1] ?? 0;
            const bz = this.bannerBasePositions[i * 3 + 2] ?? 0;
            // Pin top seam to crossbar (by near +0.64), billow smoothly down toward swallowtail tips
            const hang = clamp((0.64 - by) / 1.28, 0, 1);
            const ripple =
              Math.sin(t * 3.9 - hang * 5.2 + bx * 3.1) * 0.075 * hang * hang +
              Math.cos(t * 2.5 - bx * 4.2) * 0.025 * hang;
            pos.setXYZ(i, bx, by, bz + ripple);
          }
          pos.needsUpdate = true;
          this.bannerClothMesh.geometry.computeVertexNormals();
        }
      }
    }

    // Grounded heroic 3/4 stance with subtle breathing sway, interactive pointer turn & species-switch flourish
    if (this.heroSwapFlourishSec > 0) {
      this.heroSwapFlourishSec = Math.max(0, this.heroSwapFlourishSec - safeDt);
    }
    const heroRig = this.svc.rigSync.get("preview-hero");
    if (heroRig) {
      const faceCamYaw = Math.atan2(
        this.currentCamPos.x - hero.x,
        this.currentCamPos.z - hero.z,
      );
      const swapProgress =
        this.heroSwapFlourishSec > 0
          ? 1 - this.heroSwapFlourishSec / 0.72
          : 1;
      const flourishHop =
        !this.reducedMotion && this.heroSwapFlourishSec > 0
          ? Math.sin(swapProgress * Math.PI) * 0.24
          : 0;
      const flourishTurn =
        !this.reducedMotion && this.heroSwapFlourishSec > 0
          ? Math.sin(swapProgress * Math.PI * 2) * 0.34
          : 0;
      const heroInspectTurn = this.reducedMotion
        ? -0.24
        : -0.24 + Math.sin(t * 0.55) * 0.12 + this.smoothPointerX * 0.38 + flourishTurn;
      heroRig.root.position.set(hero.x, hero.y + flourishHop, hero.z);
      heroRig.root.rotation.y = faceCamYaw + heroInspectTurn;

      if (this.heroSwapRingMesh && this.heroSwapRingMat) {
        if (!this.reducedMotion && this.heroSwapFlourishSec > 0) {
          this.heroSwapRingMesh.visible = true;
          this.heroSwapRingMesh.position.set(hero.x, hero.y + 0.08, hero.z);
          const easeOut = 1 - (1 - swapProgress) * (1 - swapProgress);
          const ringScale = 0.78 + easeOut * 1.25;
          this.heroSwapRingMesh.scale.setScalar(ringScale);
          this.heroSwapRingMat.opacity = Math.max(0, (1 - swapProgress) * 0.78);
        } else {
          this.heroSwapRingMesh.visible = false;
          this.heroSwapRingMat.opacity = 0;
        }
      }
    }

    const animDt = this.reducedMotion ? 0 : safeDt;
    for (const rig of this.svc.rigSync.rigs.values()) {
      rig.updateAnimation(animDt, false, 0, false);
    }

    return this.heroPos;
  }
}
