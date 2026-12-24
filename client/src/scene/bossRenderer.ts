import * as THREE from "three";
import {
  clamp,
  getBossTurretPositions,
  type BossPhase,
  type BossState,
  type BossTelegraphKind,
  type BossTelegraphZone,
  type Vec3,
} from "@critter/shared";
import {
  getCachedBossModel,
  getSpeciesAnimations,
  loadBossModel,
} from "./modelLoader.js";
import {
  disposeObjectTree,
  getSharedGlowTexture,
  isFiniteVec3,
} from "./vfxShared.js";

/** Named Ironback Dreadnought animation clip identifiers matching `ironback_boss.glb`. */
export type BossAnimationName = "Idle" | "Barrage" | "Slam" | "Stagger";

/** Phase-driven glowing carapace rune seam colors (Phase 1 gold -> 2 fiery amber -> 3 crimson overdrive). */
export const BOSS_PHASE_RUNE_COLORS: Readonly<Record<BossPhase, number>> = {
  1: 0xffb830,
  2: 0xff6a1a,
  3: 0xff1e38,
};

/** Distinct bombardment telegraph ring accent colors per Boss strike archetype. */
export const BOSS_TELEGRAPH_COLORS: Readonly<Record<BossTelegraphKind, number>> = {
  mortar_barrage: 0xff8424,
  seismic_slam: 0xf43f5e,
  overdrive_salvo: 0xfacc15,
};

const BOSS_RUNE_RING_VERTEX_SHADER = `
varying vec2 vLocalPos;
void main() {
  vLocalPos = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const BOSS_RUNE_RING_FRAGMENT_SHADER = `
uniform vec3 uColor;
uniform float uTime;
uniform float uOpacity;
uniform float uInnerR;
uniform float uOuterR;
uniform float uSegments;
varying vec2 vLocalPos;

void main() {
  float r = length(vLocalPos);
  float bandT = clamp((r - uInnerR) / max(0.001, uOuterR - uInnerR), 0.0, 1.0);
  // Soft Gaussian radial feather so the ring never reads as a hard solid sticker on snow
  float distMid = abs(bandT - 0.5) * 2.0;
  float radialSoft = 1.0 - smoothstep(0.18, 1.0, distMid);

  // Rotating arcane rune ticks & crisp inner/outer rim accents
  float ang = atan(vLocalPos.y, vLocalPos.x);
  float waveA = sin(ang * uSegments + uTime * 1.6);
  float glyphDash = smoothstep(0.08, 0.52, waveA);
  float fineTick = smoothstep(0.65, 0.92, sin(ang * (uSegments * 2.0) - uTime * 0.9));
  float rimLines = (1.0 - smoothstep(0.0, 0.16, abs(bandT - 0.16)))
                 + (1.0 - smoothstep(0.0, 0.16, abs(bandT - 0.84)));

  float pattern = clamp(glyphDash * 0.72 + fineTick * 0.34 + rimLines * 0.55, 0.0, 1.0);
  float alpha = radialSoft * (0.28 + 0.72 * pattern) * uOpacity;
  if (alpha < 0.015) discard;

  // Deep molten bronze-slate edge contrast so glowing amber/gold runes pop even on bright white snow
  vec3 deepBorder = uColor * 0.34 + vec3(0.08, 0.05, 0.03);
  vec3 brightCore = mix(uColor, vec3(1.0, 0.95, 0.78), 0.38);
  vec3 finalRgb = mix(deepBorder, brightCore, clamp(pattern * 0.85 + radialSoft * 0.25, 0.0, 1.0));
  gl_FragColor = vec4(finalRgb, clamp(alpha, 0.0, 0.92));
}
`;

function createBossRuneRingMaterial(
  colorHex: number,
  innerR: number,
  outerR: number,
  segments: number,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: BOSS_RUNE_RING_VERTEX_SHADER,
    fragmentShader: BOSS_RUNE_RING_FRAGMENT_SHADER,
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uTime: { value: 0 },
      uOpacity: { value: 0.78 },
      uInnerR: { value: innerR },
      uOuterR: { value: outerR },
      uSegments: { value: segments },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    polygonOffset: true,
    polygonOffsetFactor: -3,
  });
}

interface TelegraphVisual {
  readonly id: string;
  readonly kind: BossTelegraphKind;
  readonly radius: number;
  readonly group: THREE.Group;
  readonly outerRing: THREE.Mesh;
  readonly innerFill: THREE.Mesh;
  readonly pulseRing: THREE.Mesh;
  readonly hatchDisc: THREE.Mesh;
  readonly shapeNotches: THREE.Group;
  readonly verticalBeacon: THREE.Mesh;
  readonly elevatedRing: THREE.Mesh;
}

interface TurretSmokePuff {
  readonly mesh: THREE.Mesh;
  readonly phase: number;
  readonly side: "left" | "right";
}

/** Diagnostic visual state snapshot exposed by BossRenderer.getVisualState(). */
export interface BossVisualSnapshot {
  readonly visible: boolean;
  readonly usingGlb: boolean;
  readonly glbRequested: boolean;
  readonly activeAnimation: BossAnimationName;
  readonly phase: BossPhase;
  readonly runeColorHex: number;
  readonly vulnerableShimmerActive: boolean;
  readonly leftTurretBroken: boolean;
  readonly rightTurretBroken: boolean;
  readonly leftTurretYaw: number;
  readonly rightTurretYaw: number;
  readonly activeTelegraphCount: number;
  readonly shapeCodedMarkers: boolean;
}

function shortestAngleDelta(from: number, to: number): number {
  const diff = (to - from) % (Math.PI * 2);
  if (diff > Math.PI) return diff - Math.PI * 2;
  if (diff < -Math.PI) return diff + Math.PI * 2;
  return diff;
}

/** Build a procedural diagonal cross-hatch pattern texture for colorblind-safe bombardment telegraph zones. */
function createCrossHatchTexture(): THREE.Texture {
  const size = 64;
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, size, size);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
      ctx.lineWidth = 5;
      for (let i = -size; i < size * 2; i += 16) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i + size, size);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(i + size, 0);
        ctx.lineTo(i, size);
        ctx.stroke();
      }
      const tex = new THREE.CanvasTexture(canvas);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(3, 3);
      tex.needsUpdate = true;
      return tex;
    }
  }

  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d1 = (x + y) % 16;
      const d2 = ((x - y) % 16 + 16) % 16;
      const onLine = d1 < 3 || d2 < 3;
      const idx = (y * size + x) * 4;
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = onLine ? 225 : 0;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Clone materials on an attached GLB boss clone so per-boss phase rune emissives and
 * charred broken turret shaders never mutate the shared cached template materials.
 */
function clonePerInstanceBossMaterials(root: THREE.Object3D): THREE.Material[] {
  const clonedMap = new Map<THREE.Material, THREE.Material>();
  const created: THREE.Material[] = [];

  const getClone = (mat: THREE.Material): THREE.Material => {
    const existing = clonedMap.get(mat);
    if (existing) return existing;
    const copy = mat.clone();
    copy.userData = { ...mat.userData, isBossInstanceMat: true };
    clonedMap.set(mat, copy);
    created.push(copy);
    return copy;
  };

  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      if (Array.isArray(obj.material)) {
        obj.material = obj.material.map(getClone);
      } else if (obj.material) {
        obj.material = getClone(obj.material);
      }
    }
  });

  return created;
}

/**
 * Lazy-streamed 3D renderer for the Stage 4 Archipelago Gauntlet Boss ("Ironback Dreadnought").
 *
 * - Never streams `ironback_boss.glb` during Skirmish cold boot; streams strictly on first
 *   non-null `BossState` sync, backed by an immediate sculpted zero-BoxGeometry procedural fallback.
 * - Independently aims `turret_left` / `turret_right` toward active bombardment targets and
 *   slumps/smokes broken turrets when HP hits 0.
 * - Drives `AnimationMixer` clips (`Idle`, `Barrage`, `Slam`, `Stagger`), phase-colored
 *   `rune_seams` glow (Phase 1 gold -> 2 amber -> 3 crimson), golden vulnerable shimmer, and
 *   3D glowing ground-ring bombardment telegraphs with colorblind-safe geometric notches & optional cross-hatch.
 */
export class BossRenderer {
  public readonly group: THREE.Group;

  private readonly bossRoot: THREE.Group;
  private readonly modelHolder: THREE.Group;
  private readonly effectsGroup: THREE.Group;
  private readonly telegraphsGroup: THREE.Group;
  private readonly vulnerableHaloRing: THREE.Mesh;
  private readonly vulnerableHaloMat: THREE.MeshBasicMaterial;
  private readonly vulnerableGlowSprite: THREE.Sprite;
  private readonly actAuraRing: THREE.Mesh;
  private readonly actAuraMat: THREE.ShaderMaterial;
  private readonly phaseInnerRing: THREE.Mesh;
  private readonly phaseInnerMat: THREE.ShaderMaterial;
  private readonly phaseOrbs: THREE.Mesh[] = [];
  private readonly phaseOrbMat: THREE.MeshBasicMaterial;
  private readonly phaseEmbers: THREE.Mesh[] = [];
  private readonly phaseEmberMat: THREE.MeshBasicMaterial;
  private readonly turretSmokePuffs: TurretSmokePuff[] = [];
  private readonly telegraphVisuals = new Map<string, TelegraphVisual>();
  private readonly activeTelegraphIds = new Set<string>();
  private readonly crossHatchTexture: THREE.Texture;

  private bodyNode: THREE.Object3D | null = null;
  private headNode: THREE.Object3D | null = null;
  private turretLeftNode: THREE.Object3D | null = null;
  private turretRightNode: THREE.Object3D | null = null;
  private runeSeamsNode: THREE.Object3D | null = null;
  private legFLNode: THREE.Object3D | null = null;
  private legFRNode: THREE.Object3D | null = null;

  private runeMaterials: THREE.MeshStandardMaterial[] = [];
  private carapaceMaterials: THREE.MeshStandardMaterial[] = [];
  private leftTurretMaterials: THREE.MeshStandardMaterial[] = [];
  private rightTurretMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly savedTurretColors = new Map<
    THREE.MeshStandardMaterial,
    THREE.Color
  >();
  private ownedClonedMaterials: THREE.Material[] = [];

  private mixer: THREE.AnimationMixer | null = null;
  private readonly actions = new Map<BossAnimationName, THREE.AnimationAction>();
  private activeAnimation: BossAnimationName = "Idle";
  private actionHoldTimerSec = 0;

  private usingGlb = false;
  private glbLoadTriggered = false;
  private disposed = false;

  private currentPhase: BossPhase = 1;
  private currentRuneHex: number = BOSS_PHASE_RUNE_COLORS[1];
  private leftTurretBroken = false;
  private rightTurretBroken = false;
  private leftTurretYaw = 0;
  private rightTurretYaw = 0;
  private vulnerableActive = false;
  private shapeCodedMarkers = false;
  private lastTelegraphSignature = "";
  private baseBodyY = 1.4;
  private hitFlashTimerSec = 0;
  private hitFlashIntensity = 1;
  private readonly runeColorScratch = new THREE.Color();
  private readonly goldShimmerColor = new THREE.Color(0xffe066);
  private readonly hitFlashColor = new THREE.Color(0xfff4d6);

  public constructor() {
    this.group = new THREE.Group();
    this.group.name = "ironback_boss_system";

    this.bossRoot = new THREE.Group();
    this.bossRoot.name = "ironback_boss_root";
    this.bossRoot.visible = false;
    this.group.add(this.bossRoot);

    this.modelHolder = new THREE.Group();
    this.modelHolder.name = "ironback_boss_model_holder";
    this.bossRoot.add(this.modelHolder);

    this.effectsGroup = new THREE.Group();
    this.effectsGroup.name = "ironback_boss_effects";
    this.bossRoot.add(this.effectsGroup);

    this.telegraphsGroup = new THREE.Group();
    this.telegraphsGroup.name = "ironback_boss_telegraphs";
    this.group.add(this.telegraphsGroup);

    this.crossHatchTexture = createCrossHatchTexture();

    // Golden vulnerable shimmer ring + halo (revealed when both turrets break)
    this.vulnerableHaloMat = new THREE.MeshBasicMaterial({
      color: 0xe6be3c,
      transparent: true,
      opacity: 0.78,
      blending: THREE.NormalBlending,
      depthWrite: false,
    });
    this.vulnerableHaloRing = new THREE.Mesh(
      new THREE.TorusGeometry(2.65, 0.095, 8, 36),
      this.vulnerableHaloMat,
    );
    this.vulnerableHaloRing.name = "boss_vulnerable_shimmer_ring";
    this.vulnerableHaloRing.rotation.x = Math.PI * 0.5;
    this.vulnerableHaloRing.position.y = 0.25;
    this.vulnerableHaloRing.visible = false;

    const haloSpriteMat = new THREE.SpriteMaterial({
      map: getSharedGlowTexture(),
      color: 0xe8c852,
      transparent: true,
      opacity: 0.56,
      blending: THREE.NormalBlending,
      depthWrite: false,
    });
    this.vulnerableGlowSprite = new THREE.Sprite(haloSpriteMat);
    this.vulnerableGlowSprite.name = "boss_vulnerable_glow";
    this.vulnerableGlowSprite.position.set(0, 2.2, 0);
    this.vulnerableGlowSprite.scale.set(5.4, 5.4, 1);
    this.vulnerableGlowSprite.visible = false;

    // Signature Act Boss ground arcane rune ring (custom GLSL, NormalBlending so it pops even on snow!)
    this.actAuraMat = createBossRuneRingMaterial(0xffb830, 2.28, 2.95, 12.0);
    this.actAuraRing = new THREE.Mesh(
      new THREE.RingGeometry(2.28, 2.95, 48),
      this.actAuraMat,
    );
    this.actAuraRing.name = "boss_act_aura_ring";
    this.actAuraRing.rotation.x = -Math.PI * 0.5;
    this.actAuraRing.position.y = 0.24;
    this.actAuraRing.renderOrder = 3;

    // Counter-rotating Phase 2/3 inner arcane rune ring & 4 orbiting elemental power orbs
    this.phaseInnerMat = createBossRuneRingMaterial(0xff6a1a, 1.65, 2.12, 8.0);
    this.phaseInnerRing = new THREE.Mesh(
      new THREE.RingGeometry(1.65, 2.12, 36),
      this.phaseInnerMat,
    );
    this.phaseInnerRing.name = "boss_phase_inner_ring";
    this.phaseInnerRing.rotation.x = -Math.PI * 0.5;
    this.phaseInnerRing.position.y = 0.28;
    this.phaseInnerRing.visible = false;
    this.phaseInnerRing.renderOrder = 3;

    this.phaseOrbMat = new THREE.MeshBasicMaterial({
      color: 0xffb830,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const orbGeo = new THREE.OctahedronGeometry(0.22, 0);
    for (let i = 0; i < 4; i++) {
      const orb = new THREE.Mesh(orbGeo, this.phaseOrbMat);
      orb.name = `boss_phase_orb_${i}`;
      orb.visible = false;
      orb.renderOrder = 4;
      this.effectsGroup.add(orb);
      this.phaseOrbs.push(orb);
    }

    // 6 swirling rising magma/crimson ember sparks ascending around the carapace in Phase 2/3
    const emberGeo = new THREE.OctahedronGeometry(0.085, 0);
    this.phaseEmberMat = new THREE.MeshBasicMaterial({
      color: 0xff7b24,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    for (let i = 0; i < 6; i++) {
      const em = new THREE.Mesh(emberGeo, this.phaseEmberMat);
      em.name = `boss_phase_ember_${i}`;
      em.visible = false;
      em.renderOrder = 4;
      this.effectsGroup.add(em);
      this.phaseEmbers.push(em);
    }

    this.effectsGroup.add(
      this.vulnerableHaloRing,
      this.vulnerableGlowSprite,
      this.actAuraRing,
      this.phaseInnerRing,
    );

    // Rising smoke puffs for destroyed left/right turret sockets
    const puffGeo = new THREE.SphereGeometry(0.28, 8, 6);
    for (const side of ["left", "right"] as const) {
      for (let i = 0; i < 4; i++) {
        const puffMat = new THREE.MeshBasicMaterial({
          color: i % 2 === 0 ? 0x3b3634 : 0x564e4a,
          transparent: true,
          opacity: 0,
          depthWrite: false,
        });
        const puff = new THREE.Mesh(puffGeo, puffMat);
        puff.name = `boss_turret_smoke_${side}_${i}`;
        puff.visible = false;
        this.effectsGroup.add(puff);
        this.turretSmokePuffs.push({
          mesh: puff,
          phase: i * 0.25 + (side === "right" ? 0.13 : 0),
          side,
        });
      }
    }

    // Build immediate sculpted zero-BoxGeometry procedural fallback (zero network calls in constructor)
    this.buildProceduralFallback();
  }

  /** Toggle colorblind-safe high-contrast cross-hatch pattern & geometric emblems on bombardment telegraphs. */
  public setShapeCodedMarkers(enabled: boolean): void {
    this.shapeCodedMarkers = Boolean(enabled);
    for (const tv of this.telegraphVisuals.values()) {
      tv.hatchDisc.visible = this.shapeCodedMarkers;
    }
  }

  /** Return whether high-contrast cross-hatch shape-coded telegraph markers are currently enabled. */
  public isShapeCodedMarkersEnabled(): boolean {
    return this.shapeCodedMarkers;
  }

  /** Trigger a punchy brief emissive hit-flash across the boss carapace & turrets when damaged. */
  public triggerHitFlash(intensity = 1): void {
    if (this.disposed) {
      return;
    }
    const clamped = Number.isFinite(intensity)
      ? Math.max(0.4, Math.min(1.6, intensity))
      : 1;
    this.hitFlashIntensity = clamped;
    this.hitFlashTimerSec = 0.18;
  }

  /** Return remaining hit-flash timer seconds (used by tests & diagnostics). */
  public getHitFlashRemainingSec(): number {
    return this.hitFlashTimerSec;
  }

  /** Explicitly trigger a boss animation clip (`Idle`, `Barrage`, `Slam`, `Stagger`) with smooth crossfade. */
  public triggerAction(
    clip: BossAnimationName,
    holdDurationSec = 1.15,
  ): void {
    this.setAnimationState(clip, holdDurationSec);
  }

  /** Return the currently active boss animation clip name. */
  public getActiveAnimation(): BossAnimationName {
    return this.activeAnimation;
  }

  /** Attach an externally loaded/parsed `ironback_boss.glb` clone (used both by lazy loader and unit tests). */
  public attachBossGlb(glbClone: THREE.Group): void {
    if (this.disposed) {
      return;
    }
    this.teardownCurrentModel();
    this.ownedClonedMaterials = clonePerInstanceBossMaterials(glbClone);
    this.mountArticulatedOverlaysIfNeeded(glbClone);
    this.modelHolder.add(glbClone);
    this.usingGlb = true;
    this.bindArticulatedNodes(glbClone);
    this.setupAnimationMixer(glbClone);
  }

  /**
   * Synchronize the Ironback Dreadnought rig, phase glow, turret tracking, broken turret damage,
   * animation clips, and 3D glowing ground-ring bombardment telegraphs with authoritative `BossState`.
   */
  public sync(
    boss: BossState | null | undefined,
    dtSec: number,
    elapsedSec: number,
  ): void {
    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.1)) : 0;
    const t = Number.isFinite(elapsedSec) ? elapsedSec : 0;

    if (!boss || !boss.alive || !isFiniteVec3(boss.position)) {
      this.bossRoot.visible = false;
      this.syncTelegraphs([], t);
      return;
    }

    // Lazy-stream ironback_boss.glb strictly on first live Boss encounter (never during Skirmish cold boot)
    if (!this.usingGlb && !this.glbLoadTriggered) {
      this.glbLoadTriggered = true;
      const cached = getCachedBossModel();
      if (cached) {
        this.attachBossGlb(cached);
      } else {
        void loadBossModel().then((clone) => {
          if (!clone || this.disposed) {
            return;
          }
          this.attachBossGlb(clone);
        });
      }
    }

    this.bossRoot.visible = true;
    this.bossRoot.position.set(boss.position.x, boss.position.y, boss.position.z);
    this.bossRoot.rotation.y = Number.isFinite(boss.yaw) ? boss.yaw : 0;

    const prevLeftBroken = this.leftTurretBroken;
    const prevRightBroken = this.rightTurretBroken;
    this.leftTurretBroken = boss.leftTurretHp <= 0;
    this.rightTurretBroken = boss.rightTurretHp <= 0;
    this.currentPhase = boss.phase;
    this.vulnerableActive = Boolean(boss.vulnerable);

    // Trigger Stagger automatically when a turret breaks or boss is staggered
    const turretJustBroke =
      (!prevLeftBroken && this.leftTurretBroken) ||
      (!prevRightBroken && this.rightTurretBroken);
    const teleSignature = boss.telegraphs
      .map((z) => `${z.id}:${z.kind}:${z.turnsRemaining}`)
      .join("|");
    const telegraphsChanged =
      teleSignature.length > 0 && teleSignature !== this.lastTelegraphSignature;
    this.lastTelegraphSignature = teleSignature;

    if (turretJustBroke || boss.staggeredTurns > 0) {
      this.setAnimationState("Stagger", 1.15);
    } else if (telegraphsChanged) {
      const hasSlam = boss.telegraphs.some((z) => z.kind === "seismic_slam");
      this.setAnimationState(hasSlam ? "Slam" : "Barrage", 1.25);
    } else if (this.actionHoldTimerSec > 0) {
      this.actionHoldTimerSec = Math.max(0, this.actionHoldTimerSec - safeDt);
      if (this.actionHoldTimerSec <= 0 && this.activeAnimation !== "Idle") {
        this.setAnimationState("Idle", 0);
      }
    }

    if (this.hitFlashTimerSec > 0) {
      this.hitFlashTimerSec = Math.max(0, this.hitFlashTimerSec - safeDt);
    }

    // Advance GLB AnimationMixer or procedural articulation
    if (this.mixer && this.actions.size > 0) {
      this.mixer.update(safeDt);
    } else {
      this.animateProceduralFallback(t);
    }

    // Independent turret yaw tracking toward active bombardment telegraphs + broken turret slumping
    this.updateTurretTrackingAndDamage(boss, safeDt, t);

    // Phase-driven rune_seams glow (Phase 1 gold -> 2 fiery amber -> 3 crimson overdrive) + vulnerable shimmer + hit flash
    this.updatePhaseAndVulnerableVisuals(boss, t);

    // 3D glowing ground-ring bombardment telegraphs with colorblind-safe geometric notches
    this.syncTelegraphs(boss.telegraphs, t);
  }

  /** Return live diagnostic snapshot for tests & look-dev inspection. */
  public getVisualState(): BossVisualSnapshot {
    return {
      visible: this.bossRoot.visible,
      usingGlb: this.usingGlb,
      glbRequested: this.glbLoadTriggered,
      activeAnimation: this.activeAnimation,
      phase: this.currentPhase,
      runeColorHex: this.currentRuneHex,
      vulnerableShimmerActive: this.vulnerableHaloRing.visible,
      leftTurretBroken: this.leftTurretBroken,
      rightTurretBroken: this.rightTurretBroken,
      leftTurretYaw: this.leftTurretYaw,
      rightTurretYaw: this.rightTurretYaw,
      activeTelegraphCount: this.telegraphVisuals.size,
      shapeCodedMarkers: this.shapeCodedMarkers,
    };
  }

  /** Hide boss & clear all active telegraph rings (e.g. between matches / stages). */
  public clear(): void {
    this.bossRoot.visible = false;
    this.leftTurretBroken = false;
    this.rightTurretBroken = false;
    this.vulnerableActive = false;
    this.hitFlashTimerSec = 0;
    this.vulnerableHaloRing.visible = false;
    this.vulnerableGlowSprite.visible = false;
    this.lastTelegraphSignature = "";
    this.actionHoldTimerSec = 0;
    this.setAnimationState("Idle", 0);
    for (const mat of [...this.leftTurretMaterials, ...this.rightTurretMaterials]) {
      const saved = this.savedTurretColors.get(mat);
      if (saved) {
        mat.color.copy(saved);
      }
      mat.emissive.setHex(0x000000);
      mat.emissiveIntensity = 0;
    }
    for (const mat of this.carapaceMaterials) {
      mat.emissive.setHex(0x000000);
      mat.emissiveIntensity = 0;
    }
    if (this.turretLeftNode) {
      this.turretLeftNode.rotation.set(0, 0, 0);
    }
    if (this.turretRightNode) {
      this.turretRightNode.rotation.set(0, 0, 0);
    }
    for (const puff of this.turretSmokePuffs) {
      puff.mesh.visible = false;
    }
    this.syncTelegraphs([], 0);
  }

  /** Dispose all boss meshes, materials, mixer resources, telegraph rings, and shared cross-hatch texture. */
  public dispose(): void {
    this.disposed = true;
    this.clear();
    this.teardownCurrentModel();
    disposeObjectTree(this.effectsGroup);
    this.effectsGroup.clear();
    this.turretSmokePuffs.length = 0;
    for (const tv of this.telegraphVisuals.values()) {
      this.telegraphsGroup.remove(tv.group);
      disposeObjectTree(tv.group);
    }
    this.telegraphVisuals.clear();
    this.crossHatchTexture.dispose();
    this.group.clear();
  }

  private teardownCurrentModel(): void {
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer = null;
    }
    this.actions.clear();
    for (const m of this.ownedClonedMaterials) {
      m.dispose();
    }
    this.ownedClonedMaterials = [];
    disposeObjectTree(this.modelHolder);
    this.modelHolder.clear();
    this.bodyNode = null;
    this.headNode = null;
    this.turretLeftNode = null;
    this.turretRightNode = null;
    this.runeSeamsNode = null;
    this.legFLNode = null;
    this.legFRNode = null;
    this.runeMaterials = [];
    this.carapaceMaterials = [];
    this.leftTurretMaterials = [];
    this.rightTurretMaterials = [];
    this.savedTurretColors.clear();
  }

  private buildArticulatedBronzeTurret(
    name: "turret_left" | "turret_right",
    position: readonly [number, number, number],
    bronzeMat: THREE.MeshStandardMaterial,
    scale = 1.0,
  ): THREE.Group {
    const tGroup = new THREE.Group();
    tGroup.name = name;
    tGroup.position.set(position[0], position[1], position[2]);
    tGroup.scale.setScalar(scale);

    // Aged patinated cast-bronze barrel & armored dark wrought-iron hardware
    const tMat = bronzeMat.clone();
    tMat.color.setHex(0x8e6b3e);
    tMat.roughness = 0.52;
    tMat.metalness = 0.68;
    const ironMat = new THREE.MeshStandardMaterial({
      color: 0x2c3038,
      roughness: 0.48,
      metalness: 0.78,
    });
    const boreMat = new THREE.MeshStandardMaterial({
      color: 0x08070a,
      roughness: 0.96,
      metalness: 0.0,
    });
    const ventMat = new THREE.MeshStandardMaterial({
      color: 0xb45309,
      emissive: 0xff6b1a,
      emissiveIntensity: 0.55,
      roughness: 0.35,
      metalness: 0.2,
    });
    this.ownedClonedMaterials.push(tMat, ironMat, boreMat, ventMat);

    // Armored octagonal barbette plinth + riveted iron base flange seated deep into carapace
    const plinth = new THREE.Mesh(
      new THREE.CylinderGeometry(0.36, 0.48, 0.26, 8),
      ironMat,
    );
    plinth.position.y = 0.06;
    plinth.castShadow = true;
    plinth.receiveShadow = true;

    const baseCollar = new THREE.Mesh(
      new THREE.TorusGeometry(0.4, 0.048, 7, 16),
      tMat,
    );
    baseCollar.rotation.x = Math.PI * 0.5;
    baseCollar.position.y = 0.16;

    // Twin trunnion cheek brackets flanking the breech + pivot axle
    const cheekGeo = new THREE.CylinderGeometry(0.11, 0.15, 0.42, 6);
    const leftCheek = new THREE.Mesh(cheekGeo, ironMat);
    leftCheek.position.set(-0.27, 0.31, -0.02);
    leftCheek.scale.set(0.75, 1.0, 1.35);
    leftCheek.castShadow = true;
    const rightCheek = new THREE.Mesh(cheekGeo, ironMat);
    rightCheek.position.set(0.27, 0.31, -0.02);
    rightCheek.scale.set(0.75, 1.0, 1.35);
    rightCheek.castShadow = true;
    const trunnionAxle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.06, 0.06, 0.68, 8),
      ironMat,
    );
    trunnionAxle.rotation.z = Math.PI * 0.5;
    trunnionAxle.position.set(0, 0.4, 0.02);

    // Stepped open-throat cast-bronze mortar barrel (LatheGeometry with inner hollow lip)
    const barrelPivot = new THREE.Group();
    barrelPivot.name = `${name}_barrel_pivot`;
    barrelPivot.position.set(0, 0.4, 0.02);
    barrelPivot.rotation.x = Math.PI * 0.27;

    const barrelProfile = [
      new THREE.Vector2(0.01, -0.3),
      new THREE.Vector2(0.22, -0.3),
      new THREE.Vector2(0.29, -0.14),
      new THREE.Vector2(0.27, 0.14),
      new THREE.Vector2(0.23, 0.38),
      new THREE.Vector2(0.22, 0.56),
      new THREE.Vector2(0.29, 0.64),
      new THREE.Vector2(0.29, 0.72),
      new THREE.Vector2(0.2, 0.72),
      new THREE.Vector2(0.18, 0.5),
      new THREE.Vector2(0.01, 0.48),
    ];
    const barrel = new THREE.Mesh(
      new THREE.LatheGeometry(barrelProfile, 16),
      tMat,
    );
    barrel.castShadow = true;
    barrel.receiveShadow = true;

    // Dark recessed hollow bore disk inside flared muzzle crown
    const hollowBore = new THREE.Mesh(
      new THREE.CircleGeometry(0.19, 14),
      boreMat,
    );
    hollowBore.rotation.x = -Math.PI * 0.5;
    hollowBore.position.y = 0.51;

    // Two dark riveted wrought-iron reinforcing barrel bands
    const bandLow = new THREE.Mesh(
      new THREE.TorusGeometry(0.278, 0.032, 7, 16),
      ironMat,
    );
    bandLow.rotation.x = Math.PI * 0.5;
    bandLow.position.y = 0.06;

    const bandMid = new THREE.Mesh(
      new THREE.TorusGeometry(0.238, 0.028, 7, 16),
      ironMat,
    );
    bandMid.rotation.x = Math.PI * 0.5;
    bandMid.position.y = 0.38;

    // Subtle ember breech vent matching carapace rune seams
    const ventRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.24, 0.02, 6, 14),
      ventMat,
    );
    ventRing.rotation.x = Math.PI * 0.5;
    ventRing.position.y = -0.2;

    barrelPivot.add(barrel, hollowBore, bandLow, bandMid, ventRing);
    tGroup.add(plinth, baseCollar, leftCheek, rightCheek, trunnionAxle, barrelPivot);
    return tGroup;
  }

  private mountArticulatedOverlaysIfNeeded(glbRoot: THREE.Object3D): void {
    const hasTurrets =
      Boolean(glbRoot.getObjectByName("turret_left")) &&
      Boolean(glbRoot.getObjectByName("turret_right"));
    const hasRuneSeams = Boolean(glbRoot.getObjectByName("rune_seams"));
    if (hasTurrets && hasRuneSeams) {
      return;
    }

    glbRoot.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(glbRoot);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const safeW = Number.isFinite(size.x) && size.x > 0.4 ? size.x : 3.8;
    const safeH = Number.isFinite(size.y) && size.y > 0.4 ? size.y : 3.5;
    const safeD = Number.isFinite(size.z) && size.z > 0.4 ? size.z : 4.2;
    const turretMountY = (Number.isFinite(box.min.y) ? box.min.y : 0) + safeH * 0.65;
    const turretOffsetX = safeW * 0.29;
    const turretOffsetZ = center.z + safeD * 0.04;
    const turretScale = clamp(safeH / 3.5, 0.7, 1.15);

    if (!hasTurrets) {
      const bronzeMat = new THREE.MeshStandardMaterial({
        color: 0xb68646,
        roughness: 0.4,
        metalness: 0.72,
      });
      if (!glbRoot.getObjectByName("turret_left")) {
        glbRoot.add(
          this.buildArticulatedBronzeTurret(
            "turret_left",
            [center.x - turretOffsetX, turretMountY, turretOffsetZ],
            bronzeMat,
            turretScale,
          ),
        );
      }
      if (!glbRoot.getObjectByName("turret_right")) {
        glbRoot.add(
          this.buildArticulatedBronzeTurret(
            "turret_right",
            [center.x + turretOffsetX, turretMountY, turretOffsetZ],
            bronzeMat,
            turretScale,
          ),
        );
      }
      bronzeMat.dispose();
    }

    if (!hasRuneSeams) {
      const runeMat = new THREE.MeshStandardMaterial({
        color: BOSS_PHASE_RUNE_COLORS[1],
        emissive: BOSS_PHASE_RUNE_COLORS[1],
        emissiveIntensity: 1.25,
        roughness: 0.25,
        metalness: 0.1,
      });
      this.ownedClonedMaterials.push(runeMat);
      const runeSeams = new THREE.Group();
      runeSeams.name = "rune_seams";
      const minY = Number.isFinite(box.min.y) ? box.min.y : 0;
      const rx = safeW * 0.36;
      const rzRatio = safeD / safeW;

      const runeRingA = new THREE.Mesh(
        new THREE.TorusGeometry(rx, 0.045 * turretScale, 6, 24),
        runeMat,
      );
      runeRingA.rotation.x = Math.PI * 0.5;
      runeRingA.scale.set(1.0, clamp(rzRatio * 0.92, 0.8, 1.3), 1.0);
      runeRingA.position.set(center.x, minY + safeH * 0.62, center.z);

      const runeRingB = new THREE.Mesh(
        new THREE.TorusGeometry(rx * 0.62, 0.04 * turretScale, 6, 20),
        runeMat,
      );
      runeRingB.rotation.x = Math.PI * 0.5;
      runeRingB.scale.set(1.0, clamp(rzRatio * 0.92, 0.8, 1.3), 1.0);
      runeRingB.position.set(center.x, minY + safeH * 0.82, center.z);

      runeSeams.add(runeRingA, runeRingB);
      glbRoot.add(runeSeams);
    }
  }

  private buildProceduralFallback(): void {
    this.teardownCurrentModel();
    this.usingGlb = false;

    const root = new THREE.Group();
    root.name = "procedural_ironback_boss";

    const carapaceMat = new THREE.MeshStandardMaterial({
      color: 0x6f7466,
      roughness: 0.78,
      metalness: 0.14,
      flatShading: true,
    });
    const bronzeMat = new THREE.MeshStandardMaterial({
      color: 0xb68646,
      roughness: 0.42,
      metalness: 0.52,
    });
    const scaleMat = new THREE.MeshStandardMaterial({
      color: 0x5c6e46,
      roughness: 0.84,
      metalness: 0.06,
    });
    const runeMat = new THREE.MeshStandardMaterial({
      color: BOSS_PHASE_RUNE_COLORS[1],
      emissive: BOSS_PHASE_RUNE_COLORS[1],
      emissiveIntensity: 1.25,
      roughness: 0.25,
      metalness: 0.1,
    });

    const body = new THREE.Group();
    body.name = "body";
    body.position.set(0, 1.4, 0);

    // Sculpted domed tortoise dreadnought carapace (zero BoxGeometry)
    const shell = new THREE.Mesh(
      new THREE.SphereGeometry(2.1, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.58),
      carapaceMat,
    );
    shell.scale.set(0.98, 0.72, 1.18);
    shell.position.y = -0.18;
    shell.castShadow = true;
    shell.receiveShadow = true;

    const belly = new THREE.Mesh(
      new THREE.CylinderGeometry(1.72, 1.54, 0.65, 14),
      scaleMat,
    );
    belly.position.y = -0.35;
    belly.castShadow = true;

    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(1.88, 0.18, 8, 22),
      bronzeMat,
    );
    rim.rotation.x = Math.PI * 0.5;
    rim.scale.set(1.0, 1.16, 1.0);
    rim.position.y = -0.12;
    body.add(shell, belly, rim);

    // Glowing rune_seams lattice around the upper dome
    const runeSeams = new THREE.Group();
    runeSeams.name = "rune_seams";
    const runeRingA = new THREE.Mesh(
      new THREE.TorusGeometry(1.38, 0.055, 6, 20),
      runeMat,
    );
    runeRingA.rotation.x = Math.PI * 0.5;
    runeRingA.scale.set(1.0, 1.15, 1.0);
    runeRingA.position.y = 0.52;
    const runeRingB = new THREE.Mesh(
      new THREE.TorusGeometry(0.84, 0.05, 6, 16),
      runeMat,
    );
    runeRingB.rotation.x = Math.PI * 0.5;
    runeRingB.scale.set(1.0, 1.15, 1.0);
    runeRingB.position.y = 0.96;
    runeSeams.add(runeRingA, runeRingB);
    body.add(runeSeams);

    // Armored tortoise head extending toward +Z
    const head = new THREE.Group();
    head.name = "head";
    head.position.set(0, -0.26, 1.55);
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.62, 12, 10), scaleMat);
    skull.scale.set(0.95, 0.78, 1.25);
    skull.castShadow = true;
    const helm = new THREE.Mesh(
      new THREE.SphereGeometry(0.65, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.5),
      bronzeMat,
    );
    helm.position.y = 0.08;
    const eyeGeo = new THREE.SphereGeometry(0.11, 8, 6);
    const eyeL = new THREE.Mesh(eyeGeo, runeMat);
    eyeL.position.set(-0.34, 0.08, 0.45);
    const eyeR = new THREE.Mesh(eyeGeo, runeMat);
    eyeR.position.set(0.34, 0.08, 0.45);
    head.add(skull, helm, eyeL, eyeR);
    body.add(head);

    // Dual top-mounted destructible brass mortar turrets
    body.add(
      this.buildArticulatedBronzeTurret("turret_left", [-1.16, 0.96, 0.18], bronzeMat),
      this.buildArticulatedBronzeTurret("turret_right", [1.16, 0.96, 0.18], bronzeMat),
    );

    // 4 stout columnar tortoise legs grounded flush to y = 0
    const legSpecs: ReadonlyArray<{ name: string; x: number; z: number }> = [
      { name: "leg_fl", x: -1.18, z: 1.12 },
      { name: "leg_fr", x: 1.18, z: 1.12 },
      { name: "leg_bl", x: -1.14, z: -1.04 },
      { name: "leg_br", x: 1.14, z: -1.04 },
    ];
    const legGeo = new THREE.CylinderGeometry(0.42, 0.46, 1.18, 10);
    for (const ls of legSpecs) {
      const legGroup = new THREE.Group();
      legGroup.name = ls.name;
      legGroup.position.set(ls.x, -0.32, ls.z);
      const col = new THREE.Mesh(legGeo, scaleMat);
      col.position.y = -0.49;
      col.castShadow = true;
      col.receiveShadow = true;
      legGroup.add(col);
      body.add(legGroup);
    }

    root.add(body);
    this.modelHolder.add(root);
    this.bindArticulatedNodes(root);
  }

  private bindArticulatedNodes(root: THREE.Object3D): void {
    this.bodyNode = root.getObjectByName("body") ?? null;
    this.headNode = root.getObjectByName("head") ?? null;
    this.turretLeftNode = root.getObjectByName("turret_left") ?? null;
    this.turretRightNode = root.getObjectByName("turret_right") ?? null;
    this.runeSeamsNode = root.getObjectByName("rune_seams") ?? null;
    this.legFLNode = root.getObjectByName("leg_fl") ?? null;
    this.legFRNode = root.getObjectByName("leg_fr") ?? null;
    this.baseBodyY = this.bodyNode ? this.bodyNode.position.y : 1.4;

    const collectStdMats = (
      node: THREE.Object3D | null,
      out: Set<THREE.MeshStandardMaterial>,
    ): void => {
      if (!node) return;
      node.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (m instanceof THREE.MeshStandardMaterial) {
              out.add(m);
            }
          }
        }
      });
    };

    const runeSet = new Set<THREE.MeshStandardMaterial>();
    collectStdMats(this.runeSeamsNode, runeSet);
    // Also detect any emissive rune material embedded on body/head meshes in GLB
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (
            m instanceof THREE.MeshStandardMaterial &&
            (/rune/i.test(m.name) ||
              (m.emissive.r > 0.45 && m.emissive.g > 0.2))
          ) {
            runeSet.add(m);
          }
        }
      }
    });
    this.runeMaterials = Array.from(runeSet);

    const leftSet = new Set<THREE.MeshStandardMaterial>();
    const rightSet = new Set<THREE.MeshStandardMaterial>();
    collectStdMats(this.turretLeftNode, leftSet);
    collectStdMats(this.turretRightNode, rightSet);
    this.leftTurretMaterials = Array.from(leftSet).filter((m) => !runeSet.has(m));
    this.rightTurretMaterials = Array.from(rightSet).filter((m) => !runeSet.has(m));
    this.savedTurretColors.clear();
    for (const m of [...this.leftTurretMaterials, ...this.rightTurretMaterials]) {
      this.savedTurretColors.set(m, m.color.clone());
    }

    const bodySet = new Set<THREE.MeshStandardMaterial>();
    const carapaceRoot = this.bodyNode ?? root;
    carapaceRoot.traverse((obj) => {
      if (
        obj === this.turretLeftNode ||
        obj === this.turretRightNode ||
        obj === this.runeSeamsNode
      ) {
        return;
      }
      if (obj instanceof THREE.Mesh) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (
            m instanceof THREE.MeshStandardMaterial &&
            !runeSet.has(m) &&
            !leftSet.has(m) &&
            !rightSet.has(m)
          ) {
            bodySet.add(m);
          }
        }
      }
    });
    this.carapaceMaterials = Array.from(bodySet);
  }

  private setupAnimationMixer(glbClone: THREE.Group): void {
    const clips = getSpeciesAnimations(glbClone);
    if (clips.length === 0) {
      return;
    }
    this.mixer = new THREE.AnimationMixer(glbClone);
    this.actions.clear();

    const clipNames: readonly BossAnimationName[] = [
      "Idle",
      "Barrage",
      "Slam",
      "Stagger",
    ];
    for (const clip of clips) {
      const matched = clipNames.find(
        (n) => n.toLowerCase() === clip.name.trim().toLowerCase(),
      );
      if (!matched) continue;
      const action = this.mixer.clipAction(clip);
      if (matched === "Idle") {
        action.setLoop(THREE.LoopRepeat, Infinity);
      } else {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = false;
      }
      this.actions.set(matched, action);
    }

    // Fallback mapping for AntiMeshy SkinTokens clips (Idle / Walk / Run / PoseStress)
    const fallbackMap: ReadonlyArray<readonly [BossAnimationName, readonly string[]]> = [
      ["Barrage", ["walk", "run"]],
      ["Slam", ["run", "walk"]],
      ["Stagger", ["posestress", "pose_stress"]],
    ];
    for (const [targetName, candidates] of fallbackMap) {
      if (this.actions.has(targetName)) continue;
      const clip = clips.find((c) =>
        candidates.includes(c.name.trim().toLowerCase()),
      );
      if (clip) {
        const action = this.mixer.clipAction(clip);
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = false;
        this.actions.set(targetName, action);
      }
    }

    const idle = this.actions.get("Idle");
    if (idle) {
      idle.reset().play();
      this.activeAnimation = "Idle";
    }
  }

  private setAnimationState(
    next: BossAnimationName,
    holdDurationSec: number,
  ): void {
    const prev = this.activeAnimation;
    this.activeAnimation = next;
    if (holdDurationSec > 0) {
      this.actionHoldTimerSec = Math.max(this.actionHoldTimerSec, holdDurationSec);
    } else if (next === "Idle") {
      this.actionHoldTimerSec = 0;
    }

    if (!this.mixer || this.actions.size === 0) {
      return;
    }
    const nextAction = this.actions.get(next);
    if (!nextAction) {
      return;
    }
    if (prev === next && next === "Idle") {
      return;
    }
    const prevAction = this.actions.get(prev);
    nextAction.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).play();
    if (prevAction && prevAction !== nextAction) {
      prevAction.crossFadeTo(nextAction, 0.22, false);
    }
  }

  private animateProceduralFallback(t: number): void {
    if (!this.bodyNode) return;
    if (this.activeAnimation === "Stagger") {
      const shake = Math.sin(t * 22.0) * 0.14;
      this.bodyNode.position.y = this.baseBodyY - 0.12;
      this.bodyNode.rotation.set(-0.1, shake, shake * 0.8);
      if (this.headNode) {
        this.headNode.rotation.set(-0.22, -shake * 1.6, 0);
      }
      return;
    }
    if (this.activeAnimation === "Slam") {
      const lift = Math.max(0, Math.sin(t * 5.4));
      this.bodyNode.position.y = this.baseBodyY + lift * 0.34 - 0.06;
      this.bodyNode.rotation.set(-lift * 0.24, 0, 0);
      if (this.legFLNode) this.legFLNode.rotation.x = -lift * 0.45;
      if (this.legFRNode) this.legFRNode.rotation.x = -lift * 0.45;
      return;
    }
    if (this.activeAnimation === "Barrage") {
      const recoil = Math.abs(Math.sin(t * 8.5)) * 0.1;
      this.bodyNode.position.y = this.baseBodyY - recoil;
      this.bodyNode.rotation.set(0.03, 0, 0);
      return;
    }
    // Idle breathing + scanning head
    this.bodyNode.position.y = this.baseBodyY + Math.sin(t * 2.2) * 0.045;
    this.bodyNode.rotation.set(0, 0, 0);
    if (this.headNode) {
      this.headNode.rotation.set(
        Math.sin(t * 1.4) * 0.04,
        Math.sin(t * 0.9) * 0.16,
        0,
      );
    }
    if (this.legFLNode) this.legFLNode.rotation.x = 0;
    if (this.legFRNode) this.legFRNode.rotation.x = 0;
  }

  private updateTurretTrackingAndDamage(
    boss: BossState,
    dtSec: number,
    t: number,
  ): void {
    const bossYaw = Number.isFinite(boss.yaw) ? boss.yaw : 0;
    const bossRadius =
      Number.isFinite(boss.radius) && boss.radius > 0 ? boss.radius : 2.2;
    const turretsWorld = getBossTurretPositions({
      position: boss.position,
      yaw: bossYaw,
      radius: bossRadius,
    });
    const alpha = dtSec > 0 ? 1 - Math.exp(-8.0 * dtSec) : 1;

    const leftTarget: Vec3 | null = boss.telegraphs[0]?.position ?? null;
    const rightTarget: Vec3 | null =
      boss.telegraphs[1]?.position ?? boss.telegraphs[0]?.position ?? null;

    const aimTurret = (
      node: THREE.Object3D | null,
      originWorld: Vec3,
      targetWorld: Vec3 | null,
      broken: boolean,
      currentYaw: number,
      sideSign: -1 | 1,
      mats: THREE.MeshStandardMaterial[],
    ): number => {
      let nextYaw = currentYaw;
      if (broken) {
        if (node) {
          node.rotation.x = 0.44;
          node.rotation.z = sideSign * 0.28;
        }
        for (const m of mats) {
          if (!this.savedTurretColors.has(m)) {
            this.savedTurretColors.set(m, m.color.clone());
          }
          m.color.setHex(0x2d2a29);
          m.emissive.setHex(0x3a1206);
          m.emissiveIntensity = 0.25 + 0.18 * Math.sin(t * 9.5 + sideSign);
        }
        return nextYaw;
      }

      for (const m of mats) {
        const saved = this.savedTurretColors.get(m);
        if (saved) {
          m.color.copy(saved);
        }
        m.emissive.setHex(0x000000);
        m.emissiveIntensity = 0;
      }

      let desiredLocalYaw = Math.sin(t * 0.75 + sideSign * 1.1) * 0.14;
      if (targetWorld && isFiniteVec3(targetWorld)) {
        const dx = targetWorld.x - originWorld.x;
        const dz = targetWorld.z - originWorld.z;
        if (dx * dx + dz * dz > 0.25) {
          const worldYaw = Math.atan2(dx, dz);
          desiredLocalYaw = clamp(
            shortestAngleDelta(bossYaw, worldYaw),
            -Math.PI * 0.72,
            Math.PI * 0.72,
          );
        }
      }
      nextYaw = currentYaw + shortestAngleDelta(currentYaw, desiredLocalYaw) * alpha;
      if (node) {
        node.rotation.y = nextYaw;
        node.rotation.x =
          this.activeAnimation === "Barrage"
            ? -Math.abs(Math.sin(t * 10 + sideSign)) * 0.22
            : 0;
        node.rotation.z = 0;
      }
      return nextYaw;
    };

    this.leftTurretYaw = aimTurret(
      this.turretLeftNode,
      turretsWorld.left,
      leftTarget,
      this.leftTurretBroken,
      this.leftTurretYaw,
      -1,
      this.leftTurretMaterials,
    );
    this.rightTurretYaw = aimTurret(
      this.turretRightNode,
      turretsWorld.right,
      rightTarget,
      this.rightTurretBroken,
      this.rightTurretYaw,
      1,
      this.rightTurretMaterials,
    );

    // Animate rising smoke columns from destroyed turret sockets
    for (const puff of this.turretSmokePuffs) {
      const broken =
        puff.side === "left" ? this.leftTurretBroken : this.rightTurretBroken;
      puff.mesh.visible = broken;
      if (!broken) continue;
      const cycle = (t * 0.72 + puff.phase) % 1;
      const sideX = puff.side === "left" ? -1.0 : 1.0;
      const swirl = cycle * Math.PI * 2 + puff.phase * 7.0;
      puff.mesh.position.set(
        sideX + Math.cos(swirl) * cycle * 0.35,
        2.45 + cycle * 2.25,
        0.18 + Math.sin(swirl) * cycle * 0.35,
      );
      const s = 0.48 + cycle * 1.35;
      puff.mesh.scale.setScalar(s);
      if (puff.mesh.material instanceof THREE.MeshBasicMaterial) {
        puff.mesh.material.opacity = Math.sin(cycle * Math.PI) * 0.54;
      }
    }
  }

  private updatePhaseAndVulnerableVisuals(boss: BossState, t: number): void {
    const customAccentHex =
      boss.accentColor && /^#[0-9a-fA-F]{6}$/.test(boss.accentColor)
        ? Number.parseInt(boss.accentColor.slice(1), 16)
        : null;
    const runeHex =
      boss.phase === 1 && customAccentHex !== null
        ? customAccentHex
        : (BOSS_PHASE_RUNE_COLORS[boss.phase] ?? BOSS_PHASE_RUNE_COLORS[1]);
    this.currentRuneHex = runeHex;

    const pulseSpeed = boss.phase === 3 ? 8.4 : boss.phase === 2 ? 5.2 : 2.9;
    const baseEmissive = boss.phase === 3 ? 2.35 : boss.phase === 2 ? 1.65 : 1.25;
    const pulse = 0.72 + 0.28 * Math.sin(t * pulseSpeed);
    this.runeColorScratch.setHex(runeHex);

    for (const mat of this.runeMaterials) {
      mat.color.copy(this.runeColorScratch);
      mat.emissive.copy(this.runeColorScratch);
      mat.emissiveIntensity = baseEmissive * pulse;
    }

    // Rotate & breathe Act Boss signature GLSL arcane rune ring + Phase 2/3 elemental power surge orbs
    this.actAuraRing.visible = boss.alive;
    const outerColorU = this.actAuraMat.uniforms.uColor;
    if (outerColorU && outerColorU.value instanceof THREE.Color) {
      outerColorU.value.copy(this.runeColorScratch);
    }
    if (this.actAuraMat.uniforms.uTime) {
      this.actAuraMat.uniforms.uTime.value = t;
    }
    if (this.actAuraMat.uniforms.uOpacity) {
      this.actAuraMat.uniforms.uOpacity.value = (boss.phase === 3 ? 0.88 : 0.72) * pulse;
    }
    this.actAuraRing.rotation.z = t * (boss.phase === 3 ? 0.65 : 0.28);
    this.actAuraRing.position.y = 0.24 + 0.045 * Math.sin(t * 2.4);
    const auraScale = 0.98 + 0.04 * Math.sin(t * pulseSpeed);
    this.actAuraRing.scale.set(auraScale, auraScale, 1);

    const surgeActive = boss.alive && boss.phase >= 2;
    this.phaseInnerRing.visible = surgeActive;
    if (surgeActive) {
      const innerColorU = this.phaseInnerMat.uniforms.uColor;
      if (innerColorU && innerColorU.value instanceof THREE.Color) {
        innerColorU.value.copy(this.runeColorScratch);
      }
      if (this.phaseInnerMat.uniforms.uTime) {
        this.phaseInnerMat.uniforms.uTime.value = -t * 1.4;
      }
      if (this.phaseInnerMat.uniforms.uOpacity) {
        this.phaseInnerMat.uniforms.uOpacity.value = (boss.phase === 3 ? 0.92 : 0.76) * pulse;
      }
      this.phaseInnerRing.rotation.z = -t * (boss.phase === 3 ? 1.15 : 0.65);
      this.phaseInnerRing.position.y = 0.28 + 0.045 * Math.cos(t * 2.8);
    }
    this.phaseOrbMat.color.copy(this.runeColorScratch);
    this.phaseOrbMat.opacity = (boss.phase === 3 ? 0.95 : 0.72) * pulse;
    const orbCount = boss.phase === 3 ? 4 : boss.phase === 2 ? 2 : 0;
    for (let i = 0; i < this.phaseOrbs.length; i++) {
      const orb = this.phaseOrbs[i];
      if (!orb) continue;
      const showOrb = boss.alive && i < orbCount;
      orb.visible = showOrb;
      if (!showOrb) continue;
      const ang = t * (boss.phase === 3 ? 2.1 : 1.25) + (i * Math.PI * 2) / Math.max(1, orbCount);
      const rad = 2.55;
      orb.position.set(
        Math.cos(ang) * rad,
        1.55 + Math.sin(t * 3.4 + i * 1.7) * 0.42,
        Math.sin(ang) * rad,
      );
      orb.rotation.set(t * 2.2, t * 2.8, 0);
    }

    // Swirling upward volcanic ash / magma sparks surging off carapace in Phase 2/3
    const emberCount = boss.phase === 3 ? 6 : boss.phase === 2 ? 3 : 0;
    this.phaseEmberMat.color.copy(this.runeColorScratch);
    this.phaseEmberMat.opacity = (boss.phase === 3 ? 0.94 : 0.72) * pulse;
    for (let i = 0; i < this.phaseEmbers.length; i++) {
      const em = this.phaseEmbers[i];
      if (!em) continue;
      const showEm = boss.alive && i < emberCount;
      em.visible = showEm;
      if (!showEm) continue;
      const cyc = (t * (boss.phase === 3 ? 0.92 : 0.56) + i / 6) % 1;
      const swirl = t * (boss.phase === 3 ? 2.8 : 1.7) + i * 1.15;
      const r = 1.65 + cyc * 1.15;
      em.position.set(
        Math.cos(swirl) * r,
        0.85 + cyc * 3.1,
        Math.sin(swirl) * r,
      );
      const sc = Math.sin(cyc * Math.PI) * (boss.phase === 3 ? 1.35 : 0.95);
      em.scale.setScalar(Math.max(0.05, sc));
      em.rotation.set(t * 3.4 + i, t * 2.6, 0);
    }

    // Golden vulnerable carapace shimmer when both turrets are destroyed + hit flash
    const showVuln = Boolean(boss.vulnerable);
    const flashFrac =
      this.hitFlashTimerSec > 0 ? this.hitFlashTimerSec / 0.18 : 0;
    const flashIntensity =
      flashFrac > 0 ? flashFrac * flashFrac * 0.9 * this.hitFlashIntensity : 0;

    this.vulnerableHaloRing.visible = showVuln;
    this.vulnerableGlowSprite.visible = showVuln;
    if (showVuln) {
      const shimmer = 0.5 + 0.5 * Math.sin(t * 6.8);
      const ringScale = 0.94 + shimmer * 0.14;
      this.vulnerableHaloRing.scale.set(ringScale, ringScale, 1);
      this.vulnerableHaloMat.opacity = 0.52 + shimmer * 0.4;
      const glowScale = 4.9 + shimmer * 1.1;
      this.vulnerableGlowSprite.scale.set(glowScale, glowScale, 1);
      this.vulnerableGlowSprite.material.opacity = 0.36 + shimmer * 0.3;
      const shimmerInt = 0.22 + shimmer * 0.34;
      for (const mat of this.carapaceMaterials) {
        if (flashIntensity > shimmerInt) {
          mat.emissive.copy(this.hitFlashColor);
          mat.emissiveIntensity = flashIntensity;
        } else {
          mat.emissive.copy(this.goldShimmerColor);
          mat.emissiveIntensity = shimmerInt;
        }
      }
    } else if (flashIntensity > 0.01) {
      for (const mat of this.carapaceMaterials) {
        mat.emissive.copy(this.hitFlashColor);
        mat.emissiveIntensity = flashIntensity;
      }
    } else {
      for (const mat of this.carapaceMaterials) {
        mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0;
      }
    }
  }

  private syncTelegraphs(
    zones: readonly BossTelegraphZone[],
    t: number,
  ): void {
    const activeIds = this.activeTelegraphIds;
    activeIds.clear();

    for (const zone of zones) {
      if (!isFiniteVec3(zone.position) || !Number.isFinite(zone.radius) || zone.radius <= 0) {
        continue;
      }
      activeIds.add(zone.id);

      let tv = this.telegraphVisuals.get(zone.id);
      if (!tv || tv.kind !== zone.kind || Math.abs(tv.radius - zone.radius) > 0.15) {
        if (tv) {
          this.telegraphsGroup.remove(tv.group);
          disposeObjectTree(tv.group);
        }
        tv = this.createTelegraphVisual(zone);
        this.telegraphVisuals.set(zone.id, tv);
        this.telegraphsGroup.add(tv.group);
      }

      tv.group.position.set(zone.position.x, zone.position.y + 0.08, zone.position.z);
      tv.hatchDisc.visible = this.shapeCodedMarkers;

      const imminent = zone.turnsRemaining <= 1;
      const freq = imminent ? 7.4 : 4.2;
      const pulse = 0.5 + 0.5 * Math.sin(t * freq + zone.position.x * 0.35);
      const waveCycle = (t * (imminent ? 1.45 : 0.9) + zone.position.z * 0.1) % 1;

      tv.outerRing.scale.setScalar(0.97 + pulse * 0.06);
      tv.shapeNotches.rotation.y = t * (imminent ? 1.15 : 0.55);

      const pulseScale = 0.25 + waveCycle * 0.78;
      tv.pulseRing.scale.set(pulseScale, pulseScale, 1);
      if (tv.pulseRing.material instanceof THREE.MeshBasicMaterial) {
        tv.pulseRing.material.opacity = (1 - waveCycle) * (imminent ? 0.68 : 0.45);
      }
      if (tv.verticalBeacon.material instanceof THREE.MeshBasicMaterial) {
        tv.verticalBeacon.material.opacity = imminent
          ? 0.24 + pulse * 0.14
          : 0.12 + pulse * 0.08;
      }
      tv.elevatedRing.position.y = 0.24 + (1 - waveCycle) * 3.2;
      const elevScale = 0.52 + waveCycle * 0.54;
      tv.elevatedRing.scale.set(elevScale, elevScale, 1);
      if (tv.elevatedRing.material instanceof THREE.MeshBasicMaterial) {
        tv.elevatedRing.material.opacity =
          Math.sin(waveCycle * Math.PI) * (imminent ? 0.72 : 0.48);
      }
      if (tv.innerFill.material instanceof THREE.MeshBasicMaterial) {
        tv.innerFill.material.opacity = (imminent ? 0.22 : 0.14) + pulse * 0.1;
      }
      if (tv.hatchDisc.material instanceof THREE.MeshBasicMaterial) {
        tv.hatchDisc.material.opacity = (imminent ? 0.34 : 0.24) + pulse * 0.1;
      }
    }

    for (const [id, tv] of this.telegraphVisuals.entries()) {
      if (!activeIds.has(id)) {
        this.telegraphsGroup.remove(tv.group);
        disposeObjectTree(tv.group);
        this.telegraphVisuals.delete(id);
      }
    }
  }

  private createTelegraphVisual(zone: BossTelegraphZone): TelegraphVisual {
    const group = new THREE.Group();
    group.name = `boss_telegraph_${zone.id}`;

    const colorHex = BOSS_TELEGRAPH_COLORS[zone.kind] ?? 0xff7b24;
    const rad = Math.max(1.2, zone.radius);

    // 1. Crisp outer glowing torus boundary ring (NormalBlending prevents white RGB clip overflow)
    const outerRing = new THREE.Mesh(
      new THREE.TorusGeometry(rad, Math.max(0.08, rad * 0.032), 8, 40),
      new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.82,
        blending: THREE.NormalBlending,
        depthWrite: false,
      }),
    );
    outerRing.name = "telegraph_outer_ring";
    outerRing.rotation.x = Math.PI * 0.5;

    // 2. Translucent ground hazard fill disc
    const innerFill = new THREE.Mesh(
      new THREE.CircleGeometry(rad * 0.96, 36),
      new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.14,
        blending: THREE.NormalBlending,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -3,
      }),
    );
    innerFill.name = "telegraph_inner_fill";
    innerFill.rotation.x = -Math.PI * 0.5;
    innerFill.position.y = 0.02;

    // 3. Expanding amber-gold warning wave ring
    const pulseRing = new THREE.Mesh(
      new THREE.TorusGeometry(rad * 0.94, 0.055, 6, 32),
      new THREE.MeshBasicMaterial({
        color: 0xe5a41e,
        transparent: true,
        opacity: 0.58,
        blending: THREE.NormalBlending,
        depthWrite: false,
      }),
    );
    pulseRing.name = "telegraph_pulse_ring";
    pulseRing.rotation.x = Math.PI * 0.5;
    pulseRing.position.y = 0.06;

    // 4. Optional high-contrast cross-hatch disc for colorblind-safe clarity
    const hatchDisc = new THREE.Mesh(
      new THREE.CircleGeometry(rad * 0.94, 32),
      new THREE.MeshBasicMaterial({
        map: this.crossHatchTexture,
        color: colorHex,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
      }),
    );
    hatchDisc.name = "telegraph_crosshatch_disc";
    hatchDisc.rotation.x = -Math.PI * 0.5;
    hatchDisc.position.y = 0.04;
    hatchDisc.visible = this.shapeCodedMarkers;

    // 5. Colorblind-safe geometric perimeter notches distinct per Boss strike archetype
    const shapeNotches = new THREE.Group();
    shapeNotches.name = "telegraph_geometric_notches";
    const notchMat = new THREE.MeshBasicMaterial({
      color: 0xe0c896,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
    });
    const notchCount =
      zone.kind === "seismic_slam" ? 8 : zone.kind === "overdrive_salvo" ? 6 : 4;
    const notchGeo =
      zone.kind === "seismic_slam"
        ? new THREE.ConeGeometry(0.18, 0.52, 4)
        : zone.kind === "overdrive_salvo"
          ? new THREE.OctahedronGeometry(0.22, 0)
          : new THREE.ConeGeometry(0.24, 0.44, 3);

    for (let i = 0; i < notchCount; i++) {
      const a = (i / notchCount) * Math.PI * 2;
      const notch = new THREE.Mesh(notchGeo, notchMat);
      notch.position.set(Math.cos(a) * (rad + 0.12), 0.14, Math.sin(a) * (rad + 0.12));
      notch.rotation.set(Math.PI * 0.5, 0, a - Math.PI * 0.5);
      shapeNotches.add(notch);
    }

    // 6. Tapered vertical drop-zone beacon + descending sky-ring so incoming strikes read across hills & top-down angles
    const verticalBeacon = new THREE.Mesh(
      new THREE.CylinderGeometry(0.72, 0.24, 4.8, 12, 1, true),
      new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.18,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    verticalBeacon.name = "telegraph_vertical_beacon";
    verticalBeacon.position.y = 2.4;

    const elevatedRing = new THREE.Mesh(
      new THREE.TorusGeometry(rad * 0.74, 0.06, 6, 32),
      new THREE.MeshBasicMaterial({
        color: 0xfef08a,
        transparent: true,
        opacity: 0.52,
        depthWrite: false,
      }),
    );
    elevatedRing.name = "telegraph_elevated_ring";
    elevatedRing.rotation.x = Math.PI * 0.5;
    elevatedRing.position.y = 2.4;

    group.add(
      outerRing,
      innerFill,
      pulseRing,
      hatchDisc,
      shapeNotches,
      verticalBeacon,
      elevatedRing,
    );
    return {
      id: zone.id,
      kind: zone.kind,
      radius: rad,
      group,
      outerRing,
      innerFill,
      pulseRing,
      hatchDisc,
      shapeNotches,
      verticalBeacon,
      elevatedRing,
    };
  }
}
