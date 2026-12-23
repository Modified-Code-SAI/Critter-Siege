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
    this.svc.rigSync.setRig("preview-hero", heroRig);

    if (prevHeroSpecies !== profile.selectedSpecies) {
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

    // Grounded heroic 3/4 stance with subtle breathing sway & interactive pointer turn (no mechanical spin)
    const heroRig = this.svc.rigSync.get("preview-hero");
    if (heroRig) {
      const faceCamYaw = Math.atan2(
        this.currentCamPos.x - hero.x,
        this.currentCamPos.z - hero.z,
      );
      const heroInspectTurn = this.reducedMotion
        ? -0.24
        : -0.24 + Math.sin(t * 0.55) * 0.12 + this.smoothPointerX * 0.38;
      heroRig.root.rotation.y = faceCamYaw + heroInspectTurn;
    }

    const animDt = this.reducedMotion ? 0 : safeDt;
    for (const rig of this.svc.rigSync.rigs.values()) {
      rig.updateAnimation(animDt, false, 0, false);
    }

    return this.heroPos;
  }
}
