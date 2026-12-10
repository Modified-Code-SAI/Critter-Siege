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

  private readonly currentCamPos = new THREE.Vector3();
  private readonly currentLookAt = new THREE.Vector3();
  private readonly targetCamPos = new THREE.Vector3();
  private readonly targetLookAt = new THREE.Vector3();
  private cameraInitialized = false;

  private readonly svc: LobbyShowcaseServices;

  public constructor(services: LobbyShowcaseServices) {
    this.svc = services;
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

    this.svc.environmentProps.rebuild(world, 1.8, [
      ...previewSpawns,
      ...this.previewHazards.map((h) => h.position),
      ...camAvoidPoints,
    ]);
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

  public updateBackdrop(
    dtSec: number,
    elapsedSec: number,
    pointerX: number,
    pointerY: number,
  ): Vec3 {
    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.1)) : 0.016;
    const t = Number.isFinite(elapsedSec) ? elapsedSec : 0;
    const world = this.svc.getWorld();

    const previewWind: Vec3 = { x: 2.4, y: 0, z: 1.1 };
    if (typeof this.svc.worldScene.setWind === "function") {
      this.svc.worldScene.setWind(previewWind);
    }
    if (typeof this.svc.terrainRenderer.update === "function") {
      this.svc.terrainRenderer.update(safeDt, t);
    }
    this.svc.vfx.updateWindRibbons(previewWind, safeDt);
    this.svc.environmentProps.updateWind(previewWind, t);
    this.svc.environmentProps.syncHazards(this.previewHazards, t);

    const activePx = this.hasExplicitPointer
      ? this.pointerOffsetX
      : Number.isFinite(pointerX)
        ? clamp(pointerX, -1, 1)
        : 0;
    const activePy = this.hasExplicitPointer
      ? this.pointerOffsetY
      : Number.isFinite(pointerY)
        ? clamp(pointerY, -1, 1)
        : 0;
    const ptrAlpha = 1 - Math.exp(-6.5 * safeDt);
    this.smoothPointerX += (activePx - this.smoothPointerX) * ptrAlpha;
    this.smoothPointerY += (activePy - this.smoothPointerY) * ptrAlpha;

    const hero = this.heroPos;
    const toCenterX = world.centerX - hero.x;
    const toCenterZ = world.centerZ - hero.z;
    const toCenterLen = Math.hypot(toCenterX, toCenterZ);
    const baseDirX = toCenterLen > 0.1 ? toCenterX / toCenterLen : 0.7;
    const baseDirZ = toCenterLen > 0.1 ? toCenterZ / toCenterLen : -0.7;

    const sway = Math.sin(t * 0.22) * 0.18 + this.smoothPointerX * 0.18;
    const cosS = Math.cos(sway);
    const sinS = Math.sin(sway);
    const dirX = baseDirX * cosS - baseDirZ * sinS;
    const dirZ = baseDirX * sinS + baseDirZ * cosS;

    const rightX = -dirZ;
    const rightZ = dirX;

    // Heroic close-up framing (~3.85m distance, low flattering eye-level lift) placing the critter
    // boldly in the open right-center hero stage clear of the left-hand lobby dock
    const camDist = 3.85;
    const camX = hero.x - dirX * camDist + rightX * 0.35;
    const camZ = hero.z - dirZ * camDist + rightZ * 0.35;
    const rawCamY =
      hero.y + 1.54 + Math.sin(t * 0.42) * 0.08 - this.smoothPointerY * 0.18;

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
      hero.x - rightX * 0.92 + dirX * 1.15,
      hero.y + 0.96,
      hero.z - rightZ * 0.92 + dirZ * 1.15,
    );

    if (!this.cameraInitialized) {
      this.currentCamPos.copy(this.targetCamPos);
      this.currentLookAt.copy(this.targetLookAt);
      this.cameraInitialized = true;
    } else {
      const camAlpha = 1 - Math.exp(-5.5 * safeDt);
      this.currentCamPos.lerp(this.targetCamPos, camAlpha);
      this.currentLookAt.lerp(this.targetLookAt, camAlpha);
    }

    this.svc.cameraRig.camera.position.copy(this.currentCamPos);
    this.svc.cameraRig.camera.lookAt(this.currentLookAt);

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
      const heroInspectTurn =
        0.26 + Math.sin(t * 0.55) * 0.14 + this.smoothPointerX * 0.38;
      heroRig.root.rotation.y = faceCamYaw + heroInspectTurn;
    }

    for (const rig of this.svc.rigSync.rigs.values()) {
      rig.updateAnimation(safeDt, false, 0, false);
    }

    return this.heroPos;
  }
}
