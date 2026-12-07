import * as THREE from "three";
import {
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
 * Manages the live 3D lobby showcase island, preview hazards, hero critter framing,
 * and smooth title-screen camera sway with cached ground-height clearance.
 */
export class LobbyShowcaseController {
  public previewTheme: ThemeId = "emerald_spire";
  public previewHazards: HazardState[] = [];
  public heroPos: Vec3 = { x: 30, y: 10, z: 30 };

  private lastCamGroundQx = Number.NaN;
  private lastCamGroundQz = Number.NaN;
  private cachedCamGroundY = 0;

  private readonly svc: LobbyShowcaseServices;

  public constructor(services: LobbyShowcaseServices) {
    this.svc = services;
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
    this.svc.terrainRenderer.setSunDirection(
      this.svc.getThemeSunDirection(world.theme),
    );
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
    this.svc.environmentProps.rebuild(world, 1.8, [
      ...previewSpawns,
      ...this.previewHazards.map((h) => h.position),
    ]);
    this.svc.environmentProps.syncHazards(this.previewHazards, elapsedSec);

    this.spawnShowcaseCritters(profile);
  }

  public spawnShowcaseCritters(profile: PlayerProfile): void {
    this.svc.rigSync.clear();
    const world = this.svc.getWorld();
    const spawns = world.findSpawnPoints(LOBBY_SHOWCASE_SPECIES.length);
    const heroPos = spawns[0] ?? {
      x: world.centerX - 10,
      y: 10,
      z: world.centerZ + 10,
    };
    this.heroPos = { ...heroPos };

    // Lazy-preload only the selected hero species GLB on lobby entry instead of eagerly fetching all 3.8 MB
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

    const others = LOBBY_SHOWCASE_SPECIES.filter(
      (s) => s.species !== profile.selectedSpecies,
    );
    for (let i = 0; i < others.length; i++) {
      const spec = others[i];
      if (!spec) continue;
      const pos = spawns[i + 1] ?? {
        x: world.centerX - 6 + i * 6,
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
    const world = this.svc.getWorld();
    const previewWind: Vec3 = { x: 2.4, y: 0, z: 1.1 };
    this.svc.vfx.updateWindRibbons(previewWind, dtSec);
    this.svc.environmentProps.updateWind(previewWind, elapsedSec);
    this.svc.environmentProps.syncHazards(this.previewHazards, elapsedSec);

    const hero = this.heroPos;
    const toCenterX = world.centerX - hero.x;
    const toCenterZ = world.centerZ - hero.z;
    const toCenterLen = Math.hypot(toCenterX, toCenterZ);
    const baseDirX = toCenterLen > 0.1 ? toCenterX / toCenterLen : 0.7;
    const baseDirZ = toCenterLen > 0.1 ? toCenterZ / toCenterLen : -0.7;

    const sway = Math.sin(elapsedSec * 0.24) * 0.22 + pointerX * 0.14;
    const cosS = Math.cos(sway);
    const sinS = Math.sin(sway);
    const dirX = baseDirX * cosS - baseDirZ * sinS;
    const dirZ = baseDirX * sinS + baseDirZ * cosS;

    const rightX = -dirZ;
    const rightZ = dirX;

    const camDist = 6.1;
    const camX = hero.x - dirX * camDist + rightX * 0.45;
    const camZ = hero.z - dirZ * camDist + rightZ * 0.45;
    const rawCamY =
      hero.y + 2.38 + Math.sin(elapsedSec * 0.45) * 0.12 - pointerY * 0.22;

    // Quantized surface height lookup avoids per-frame full SDF column raymarches when camera is steady
    const qx = Math.round(camX * 2);
    const qz = Math.round(camZ * 2);
    if (qx !== this.lastCamGroundQx || qz !== this.lastCamGroundQz) {
      this.lastCamGroundQx = qx;
      this.lastCamGroundQz = qz;
      this.cachedCamGroundY = world.getSurfaceY(camX, camZ) ?? 0;
    }
    const camY = Math.max(rawCamY, this.cachedCamGroundY + 1.85);
    this.svc.cameraRig.camera.position.set(camX, camY, camZ);
    this.svc.cameraRig.camera.lookAt(
      hero.x - rightX * 1.05 + dirX * 1.5,
      hero.y + 1.05,
      hero.z - rightZ * 1.05 + dirZ * 1.5,
    );

    const heroRig = this.svc.rigSync.get("preview-hero");
    if (heroRig) {
      const faceCamYaw = Math.atan2(camX - hero.x, camZ - hero.z);
      heroRig.root.rotation.y = faceCamYaw + elapsedSec * 0.42;
    }

    for (const rig of this.svc.rigSync.rigs.values()) {
      rig.updateAnimation(dtSec, false, 0, false);
    }

    return this.heroPos;
  }
}
