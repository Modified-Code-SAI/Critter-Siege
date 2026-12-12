import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  SdfWorld,
  type ApexId,
  type HardpointSlot,
  type MutationId,
  type SpeciesId,
} from "@critter/shared";
import { CritterRig } from "../src/scene/critterMesh.js";
import { TerrainRenderer } from "../src/scene/terrainRenderer.js";
import { VfxSystem } from "../src/scene/vfx.js";

const ALL_SPECIES: readonly SpeciesId[] = [
  "mole",
  "norway_rat",
  "badger",
  "glider_squirrel",
  "hedgehog",
  "armadillo",
];

const ALL_SLOTS: readonly HardpointSlot[] = [
  "back",
  "legs",
  "offense",
  "crest",
];

function collectMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      meshes.push(obj);
    }
  });
  return meshes;
}

describe("CritterRig & TerrainRenderer", () => {
  it("instantiates all 6 species cleanly in Node with non-empty smooth meshes, zero physical team collars, preserved overhead beacon, and 4 named anchors", () => {
    for (const species of ALL_SPECIES) {
      const rig = new CritterRig(species, "#ff00ff", `Hero-${species}`, false);

      expect(rig.species).toBe(species);
      expect(rig.root).toBeInstanceOf(THREE.Group);

      const meshes = collectMeshes(rig.root);
      expect(meshes.length).toBeGreaterThan(0);

      // Strictly sculpted rounded shapes — never Minecraft/blocky BoxGeometry
      for (const mesh of meshes) {
        expect(mesh.geometry.type).not.toBe("BoxGeometry");
      }

      // Physical team collars & GLB badges must NOT exist; overhead beacon & ring must remain
      expect(rig.root.getObjectByName("glb_team_badge")).toBeUndefined();
      expect(rig.root.getObjectByName("team_collar")).toBeUndefined();
      expect(rig.root.getObjectByName("active_turn_beacon")).toBeDefined();
      expect(rig.root.getObjectByName("active_turn_ring")).toBeDefined();

      const bodyGroup = rig.root.getObjectByName("body_group");
      expect(bodyGroup).toBeDefined();
      if (bodyGroup) {
        for (const mesh of collectMeshes(bodyGroup)) {
          if (mesh.geometry instanceof THREE.TorusGeometry) {
            const mats = Array.isArray(mesh.material)
              ? mesh.material
              : [mesh.material];
            for (const mat of mats) {
              if ("color" in mat && mat.color instanceof THREE.Color) {
                expect(mat.color.getHex()).not.toBe(0xff00ff);
              }
            }
          }
        }
      }

      for (const slot of ALL_SLOTS) {
        const anchor = rig.anchors[slot];
        expect(anchor).toBeInstanceOf(THREE.Group);
        expect(anchor.name).toContain(slot);
        expect(anchor.children.length).toBe(0);
      }

      rig.setHp(120, 150, true);
      rig.updateAnimation(0.016, true, 0.5, true);
      rig.dispose();
    }
  });

  it("Review Focus #4: swaps occupied hardpoints cleanly 3 times in a row with zero leaked meshes and disposes old geometries", () => {
    const rig = new CritterRig("mole", "#38bdf8", "Driller");

    const setA: Partial<Record<HardpointSlot, MutationId>> = {
      back: "glider_wings",
      legs: "spring_paws",
      offense: "twin_pod",
      crest: "optic_visor",
    };

    const setB: Partial<Record<HardpointSlot, MutationId>> = {
      back: "rocket_pack",
      legs: "strider_spurs",
      offense: "burrow_claws",
      crest: "predator_crest",
    };

    rig.applyMutations(setA, "sky_bomber");

    const initialDisposedSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    for (const slot of ALL_SLOTS) {
      const anchor = rig.anchors[slot];
      expect(anchor.children.length).toBe(1);
      const slotMeshes = collectMeshes(anchor);
      expect(slotMeshes.length).toBeGreaterThan(0);
      for (const mesh of slotMeshes) {
        expect(mesh.geometry.type).not.toBe("BoxGeometry");
        initialDisposedSpies.push(vi.spyOn(mesh.geometry, "dispose"));
      }
    }

    const swapSequence: ReadonlyArray<{
      equipped: Partial<Record<HardpointSlot, MutationId>>;
      apex: ApexId | null;
    }> = [
      { equipped: setB, apex: "blitz_raider" },
      { equipped: setA, apex: "siege_sniper" },
      { equipped: setB, apex: null },
    ];

    for (const step of swapSequence) {
      const prevGeometries: THREE.BufferGeometry[] = [];
      for (const slot of ALL_SLOTS) {
        for (const mesh of collectMeshes(rig.anchors[slot])) {
          prevGeometries.push(mesh.geometry);
        }
      }
      const stepSpies = prevGeometries.map((geo) => vi.spyOn(geo, "dispose"));

      rig.applyMutations(step.equipped, step.apex);

      for (const spy of stepSpies) {
        expect(spy).toHaveBeenCalledTimes(1);
      }

      for (const slot of ALL_SLOTS) {
        expect(rig.anchors[slot].children.length).toBe(1);
        const slotMeshes = collectMeshes(rig.anchors[slot]);
        expect(slotMeshes.length).toBeGreaterThan(0);
        for (const mesh of slotMeshes) {
          expect(mesh.geometry.type).not.toBe("BoxGeometry");
        }
      }
    }

    // Confirm initial setA geometries were disposed on first overwrite
    for (const spy of initialDisposedSpies) {
      expect(spy).toHaveBeenCalled();
    }

    // Also verify clearing all slots empties every anchor cleanly
    rig.applyMutations({}, null);
    for (const slot of ALL_SLOTS) {
      expect(rig.anchors[slot].children.length).toBe(0);
    }

    rig.dispose();
  });

  it("calibrates hardpoints for GLB custom models, protects cached GLB buffers on dispose, and toggles aiming barrel", () => {
    const rig = new CritterRig("badger", "#22c55e", "RidgeHero");
    expect(rig.isUsingCustomModel()).toBe(false);

    // Aiming indicator only visible when critter is active
    rig.updateAnimation(0.016, false, 0, false, 0.35);
    const aimIndicator = rig.root.getObjectByName("aim_indicator");
    expect(aimIndicator).toBeDefined();
    expect(aimIndicator?.visible).toBe(false);

    rig.updateAnimation(0.016, true, 1.5, true, 0.42);
    expect(aimIndicator?.visible).toBe(true);

    // Attach a cached GLB clone mock
    const glbClone = new THREE.Group();
    glbClone.userData.isCachedGlbClone = true;
    const sharedGeo = new THREE.SphereGeometry(0.6, 12, 10);
    const sharedMat = new THREE.MeshStandardMaterial({ color: 0xcccccc });
    const glbMesh = new THREE.Mesh(sharedGeo, sharedMat);
    glbMesh.castShadow = false;
    glbMesh.receiveShadow = false;
    glbClone.add(glbMesh);

    const sharedDisposeSpy = vi.spyOn(sharedGeo, "dispose");

    rig.attachCustomModel(glbClone);
    expect(rig.isUsingCustomModel()).toBe(true);
    expect(glbMesh.castShadow).toBe(true);
    expect(glbMesh.receiveShadow).toBe(true);
    expect(glbClone.rotation.y).toBe(0);
    // Zero physical GLB team badge ring, while overhead identification beacon/ring remain
    expect(rig.root.getObjectByName("glb_team_badge")).toBeUndefined();
    expect(rig.root.getObjectByName("active_turn_beacon")).toBeDefined();
    expect(rig.root.getObjectByName("active_turn_ring")).toBeDefined();
    // Calibrated for taller 1.48m sculpted badger GLB
    expect(rig.anchors.crest.position.y).toBeGreaterThan(1.0);
    expect(rig.anchors.back.position.z).toBeLessThan(0);

    // Disposing the rig must NOT destroy shared cached GLB template geometry
    rig.dispose();
    expect(sharedDisposeSpy).not.toHaveBeenCalled();

    sharedGeo.dispose();
    sharedMat.dispose();
  });

  it("positions, scales, hides, and disposes the airborne ground contact shadow disc and backflip animation cleanly", () => {
    const rig = new CritterRig("glider_squirrel", "#fb7185", "SkyHopper", false);
    const shadow = rig.root.getObjectByName("drop_shadow");
    expect(shadow).toBeInstanceOf(THREE.Mesh);
    if (!(shadow instanceof THREE.Mesh)) return;
    expect(shadow.geometry.type).not.toBe("BoxGeometry");

    // Grounded at y=10
    rig.root.position.set(20, 10, 20);
    rig.updateDropShadow(10);
    expect(shadow.visible).toBe(true);
    expect(rig.root.position.y + shadow.position.y).toBeCloseTo(10.04, 2);
    const groundedScale = shadow.scale.x;

    // Airborne 4m above ground -> shadow stays glued to groundY=10 and shrinks smoothly
    rig.root.position.set(20, 14, 20);
    rig.updateDropShadow(10);
    expect(shadow.visible).toBe(true);
    expect(rig.root.position.y + shadow.position.y).toBeCloseTo(10.04, 2);
    expect(shadow.scale.x).toBeLessThan(groundedScale);

    // Over open ocean void -> shadow hides cleanly
    rig.updateDropShadow(null);
    expect(shadow.visible).toBe(false);

    // Triggering a classic artillery backflip spins cleanly over ~0.55s without NaN
    rig.triggerBackflip();
    for (let i = 0; i < 10; i++) {
      rig.updateAnimation(0.06, false, 4.0 - i, true, 0.2);
    }

    const shadowDisposeSpy = vi.spyOn(shadow.geometry, "dispose");
    rig.dispose();
    expect(shadowDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it("drives emissive hit-flash shell decay, clamps intensity, toggles nameplate visibility, and disposes cleanly", () => {
    const rig = new CritterRig("mole", "#f97316", "HeroMole", false);
    const flash = rig.root.getObjectByName("hit_flash_shell");
    expect(flash).toBeInstanceOf(THREE.Mesh);
    if (!(flash instanceof THREE.Mesh)) return;
    expect(flash.visible).toBe(false);
    expect(rig.getHitFlashRemainingSec()).toBe(0);

    rig.triggerHitFlash(1.3);
    expect(flash.visible).toBe(true);
    expect(rig.getHitFlashRemainingSec()).toBeCloseTo(0.16, 4);

    // Mid-decay frame keeps shell visible and fades smoothly
    rig.updateAnimation(0.06, false, 0, true, 0);
    expect(rig.getHitFlashRemainingSec()).toBeGreaterThan(0.05);
    expect(flash.visible).toBe(true);

    // After full decay, shell hides automatically
    rig.updateAnimation(0.1, false, 0, true, 0);
    rig.updateAnimation(0.05, false, 0, true, 0);
    expect(rig.getHitFlashRemainingSec()).toBe(0);
    expect(flash.visible).toBe(false);

    // Nameplate toggle works cleanly without errors in headless Node
    rig.setNameplateVisible(false);
    rig.setNameplateVisible(true);

    const flashDisposeSpy = vi.spyOn(flash.geometry, "dispose");
    rig.dispose();
    expect(flashDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it("drives 3D muzzle charge glow telegraph orb with clamping, weapon color tint, KO/inactive hiding, and clean disposal", () => {
    const rig = new CritterRig("mole", "#f97316", "ChargeMole", false);
    const orb = rig.root.getObjectByName("aim_muzzle_orb");
    expect(orb).toBeInstanceOf(THREE.Mesh);
    if (!(orb instanceof THREE.Mesh)) return;
    expect(orb.geometry.type).not.toBe("BoxGeometry");
    expect(orb.visible).toBe(false);
    expect(rig.getChargeGlowIntensity()).toBe(0);

    // Clamp intensity into [0, 1] and tint with weapon color
    rig.setChargeGlow(1.6, 0x38bdf8);
    expect(rig.getChargeGlowIntensity()).toBe(1);
    rig.updateAnimation(0.03, false, 0, true, 0.25);
    expect(orb.visible).toBe(true);
    expect(orb.scale.x).toBeGreaterThan(1.4);
    expect((orb.material as THREE.MeshBasicMaterial).color.getHex()).toBe(0x38bdf8);

    // Inactive critter hides orb cleanly
    rig.updateAnimation(0.03, false, 0, false, 0);
    expect(orb.visible).toBe(false);

    // KO'd critter hides orb cleanly even when charge glow was non-zero
    rig.setChargeGlow(0.8);
    rig.updateAnimation(0.03, false, 0, true, 0);
    expect(orb.visible).toBe(true);
    rig.setHp(0, 100, false);
    rig.updateAnimation(0.03, false, 0, true, 0);
    expect(orb.visible).toBe(false);

    // Clearing intensity hides orb immediately
    rig.setChargeGlow(-0.5);
    expect(rig.getChargeGlowIntensity()).toBe(0);

    const orbDisposeSpy = vi.spyOn(orb.geometry, "dispose");
    rig.dispose();
    expect(orbDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it("plays a 0.42s KO topple transition before hiding, resets cleanly on respawn, and drives fire recoil + landing squash", () => {
    const rig = new CritterRig("badger", "#22c55e", "BadgerAce", false);
    expect(rig.isVisuallyActive()).toBe(true);
    expect(rig.isPlayingKoAnimation()).toBe(false);

    // Fire recoil and landing squash trigger non-zero timers and decay cleanly to zero
    rig.triggerFireRecoil(1.2);
    rig.triggerLandingSquash(1.1);
    expect(rig.getFireRecoilRemainingSec()).toBeCloseTo(0.2, 3);
    expect(rig.getLandingSquashRemainingSec()).toBeCloseTo(0.16, 3);

    rig.updateAnimation(0.08, false, 0, true, 0.1);
    expect(rig.getFireRecoilRemainingSec()).toBeGreaterThan(0);
    expect(rig.getLandingSquashRemainingSec()).toBeGreaterThan(0);

    // updateAnimation clamps each frame step to <= 0.1s
    rig.updateAnimation(0.1, false, 0, true, 0.1);
    rig.updateAnimation(0.1, false, 0, true, 0.1);
    expect(rig.getFireRecoilRemainingSec()).toBe(0);
    expect(rig.getLandingSquashRemainingSec()).toBe(0);

    // Transition from alive -> KO starts animated topple while keeping rig visually active
    rig.setHp(0, 100, false);
    expect(rig.isPlayingKoAnimation()).toBe(true);
    expect(rig.isVisuallyActive()).toBe(true);

    // Mid-KO frame remains active and tilted
    rig.updateAnimation(0.1, false, 0, false, 0);
    rig.updateAnimation(0.1, false, 0, false, 0);
    expect(rig.isPlayingKoAnimation()).toBe(true);
    expect(rig.isVisuallyActive()).toBe(true);

    // After >0.42s total, KO transition finishes and rig hides cleanly
    rig.updateAnimation(0.1, false, 0, false, 0);
    rig.updateAnimation(0.1, false, 0, false, 0);
    rig.updateAnimation(0.1, false, 0, false, 0);
    expect(rig.isPlayingKoAnimation()).toBe(false);
    expect(rig.isVisuallyActive()).toBe(false);

    // Respawning in a new round restores active visual state cleanly
    rig.setHp(100, 100, true);
    expect(rig.isPlayingKoAnimation()).toBe(false);
    expect(rig.isVisuallyActive()).toBe(true);

    rig.dispose();
  });

  it("builds smooth vertex-colored Surface Nets terrain chunks and rebuilds only dirty chunks on carve", () => {
    const world = new SdfWorld(42, "emerald_spire");
    const renderer = new TerrainRenderer(world);

    const initialMeshes = collectMeshes(renderer.group);
    expect(initialMeshes.length).toBeGreaterThan(0);

    const meshByKey = new Map<string, THREE.Mesh>();
    const geometryByKey = new Map<string, THREE.BufferGeometry>();

    for (const mesh of initialMeshes) {
      expect(mesh.geometry.getAttribute("position")).toBeDefined();
      expect(mesh.geometry.getAttribute("normal")).toBeDefined();
      expect(mesh.geometry.getAttribute("color")).toBeDefined();
      expect(mesh.geometry.getAttribute("uv")).toBeDefined();
      expect(mesh.geometry.getAttribute("position").count).toBeGreaterThan(0);
      if (mesh.material instanceof THREE.MeshStandardMaterial) {
        expect(mesh.material.bumpMap).not.toBeNull();
        expect(mesh.material.roughnessMap).not.toBeNull();
      }
      meshByKey.set(mesh.name, mesh);
      geometryByKey.set(mesh.name, mesh.geometry);
    }

    // Carve a crater on a solid peninsula plateau
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    const carveCenter = sp ?? { x: 14.0, y: 11.5, z: 14.5 };
    const dirtyChunks = world.applyCarve({
      center: { x: carveCenter.x, y: carveCenter.y, z: carveCenter.z },
      radius: 3.2,
      shape: "sphere",
    });
    expect(dirtyChunks.length).toBeGreaterThan(0);

    const dirtyNames = new Set(dirtyChunks.map((k) => `chunk_${k}`));
    const dirtyDisposeSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    for (const name of dirtyNames) {
      const oldGeo = geometryByKey.get(name);
      if (oldGeo) {
        dirtyDisposeSpies.push(vi.spyOn(oldGeo, "dispose"));
      }
    }

    expect(() => renderer.rebuildChunks(world, dirtyChunks)).not.toThrow();

    // Dirty chunk geometries must have been disposed
    expect(dirtyDisposeSpies.length).toBeGreaterThan(0);
    for (const spy of dirtyDisposeSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }

    // Non-dirty chunks must keep their exact untouched BufferGeometry references
    let untouchedVerified = 0;
    for (const [name, oldGeo] of geometryByKey.entries()) {
      if (!dirtyNames.has(name)) {
        const currentMesh = meshByKey.get(name);
        expect(currentMesh?.geometry).toBe(oldGeo);
        untouchedVerified += 1;
      }
    }
    expect(untouchedVerified).toBeGreaterThan(0);

    // Full rebuildAll and dispose should work cleanly
    renderer.rebuildAll(world);
    expect(collectMeshes(renderer.group).length).toBeGreaterThan(0);
    renderer.dispose();
    expect(renderer.group.children.length).toBe(0);
  });

  it("spawns non-cube faceted rock shards and cleanly syncs/disposes Evo Pods in VfxSystem", () => {
    const vfx = new VfxSystem();

    vfx.spawnExplosion({ x: 10, y: 6, z: 12 }, 2.2, false);
    vfx.spawnBarrelExplosion({ x: 24, y: 10, z: 26 }, 2.8);
    vfx.spawnGeyserBurst({ x: 18, y: 4, z: 22 });
    vfx.spawnGrappleBeam({ x: 8, y: 6, z: 8 }, { x: 16, y: 12, z: 10 });
    vfx.spawnSplash({ x: 4, y: 2, z: 12 });
    vfx.updateWindRibbons({ x: 2.5, y: 0, z: -1.0 }, 0.05);
    vfx.setProjectileVisual({ x: 11, y: 8, z: 12 }, 0xff9933);
    vfx.setDronePing({ x: 14, y: 6, z: 10 });

    expect(vfx.group.getObjectByName("vfx_pollen_motes")).toBeDefined();

    const meshes = collectMeshes(vfx.group);
    expect(meshes.length).toBeGreaterThan(20);
    const shardTypes = new Set<string>();
    for (const mesh of meshes) {
      expect(mesh.geometry.type).not.toBe("BoxGeometry");
      if (
        mesh.geometry.type === "DodecahedronGeometry" ||
        mesh.geometry.type === "TetrahedronGeometry"
      ) {
        shardTypes.add(mesh.geometry.type);
      }
    }
    expect(shardTypes.size).toBeGreaterThan(0);

    // Sync airborne & landed Evo Pods, then collect and verify disposal
    vfx.syncEvoPods(
      [
        {
          id: "pod-1",
          position: { x: 12, y: 11, z: 12 },
          collected: false,
          spawnedAtTurn: 1,
          parachuting: true,
        },
        {
          id: "pod-2",
          position: { x: 8, y: 7, z: 12 },
          collected: false,
          spawnedAtTurn: 1,
          parachuting: false,
        },
      ],
      1.2,
    );

    const podGroup = vfx.group.getObjectByName("vfx_evo_pods");
    expect(podGroup?.children.length).toBe(2);

    const pod1Obj = podGroup?.getObjectByName("evo_pod_pod-1");
    expect(pod1Obj).toBeDefined();
    const pod1Spies = pod1Obj
      ? collectMeshes(pod1Obj).map((m) => vi.spyOn(m.geometry, "dispose"))
      : [];
    expect(pod1Spies.length).toBeGreaterThan(0);

    // Mark pod-1 collected -> must remove & dispose its meshes cleanly
    vfx.syncEvoPods(
      [
        {
          id: "pod-1",
          position: { x: 12, y: 8, z: 12 },
          collected: true,
          spawnedAtTurn: 1,
          parachuting: false,
        },
        {
          id: "pod-2",
          position: { x: 8, y: 7, z: 12 },
          collected: false,
          spawnedAtTurn: 1,
          parachuting: false,
        },
      ],
      2.0,
    );

    expect(podGroup?.children.length).toBe(1);
    for (const spy of pod1Spies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }

    // Advance past all particle lifetimes to verify automatic particle cleanup
    for (let step = 0; step < 40; step++) {
      vfx.update(0.05, step * 0.05);
    }
    const particleGroup = vfx.group.getObjectByName("vfx_particles");
    expect(particleGroup?.children.length).toBe(0);

    vfx.setProjectileVisual(null);
    vfx.setDronePing(null);
    vfx.dispose();
  });

  it("color-codes evo_dna (cyan), coin_cache (gold + coin cluster), and super_gadget (amber-orange) crates and manages taut grapple tether cleanly", () => {
    const vfx = new VfxSystem();
    vfx.syncEvoPods(
      [
        {
          id: "dna-1",
          position: { x: 10, y: 10, z: 10 },
          collected: false,
          spawnedAtTurn: 2,
          parachuting: false,
          kind: "evo_dna",
        },
        {
          id: "coin-1",
          position: { x: 18, y: 10, z: 10 },
          collected: false,
          spawnedAtTurn: 4,
          parachuting: true,
          kind: "coin_cache",
        },
        {
          id: "sup-1",
          position: { x: 26, y: 10, z: 10 },
          collected: false,
          spawnedAtTurn: 6,
          parachuting: false,
          kind: "super_gadget",
        },
      ],
      1.0,
    );

    const podGroup = vfx.group.getObjectByName("vfx_evo_pods");
    expect(podGroup?.children.length).toBe(3);

    const dnaObj = podGroup?.getObjectByName("evo_pod_dna-1");
    const coinObj = podGroup?.getObjectByName("evo_pod_coin-1");
    const supObj = podGroup?.getObjectByName("evo_pod_sup-1");
    expect(dnaObj).toBeDefined();
    expect(coinObj).toBeDefined();
    expect(supObj).toBeDefined();

    // Coin Cache crate must include a sculpted non-box gold coin cluster emblem
    const coinsObj = coinObj?.getObjectByName("coin_cache_coins");
    expect(coinsObj).toBeDefined();
    expect(coinObj?.getObjectByName("med_berry_cross")).toBeUndefined();

    // Verify strictly zero BoxGeometry across all 3 crate visuals
    for (const m of collectMeshes(vfx.group)) {
      expect(m.geometry.type).not.toBe("BoxGeometry");
    }

    // Verify distinct crate beacon colors (Cyan, Gold, Amber-Orange)
    const getBeaconHex = (root: THREE.Object3D | undefined): number => {
      const b = root?.getObjectByName("evo_pod_beacon");
      if (b instanceof THREE.Mesh && b.material instanceof THREE.MeshBasicMaterial) {
        return b.material.color.getHex();
      }
      return -1;
    };
    const dnaHex = getBeaconHex(dnaObj);
    const coinHex = getBeaconHex(coinObj);
    const supHex = getBeaconHex(supObj);
    expect(dnaHex).toBeGreaterThan(0);
    expect(coinHex).toBeGreaterThan(0);
    expect(supHex).toBeGreaterThan(0);
    expect(new Set([dnaHex, coinHex, supHex]).size).toBe(3);

    // Live taut grapple tether updates and disposes cleanly
    vfx.setGrappleTether("p1", { x: 10, y: 8, z: 10 }, { x: 16, y: 14, z: 12 });
    const tether = vfx.group.getObjectByName("grapple_tether_p1");
    expect(tether).toBeDefined();
    vfx.setGrappleTether("p1", { x: 13, y: 11, z: 11 }, { x: 16, y: 14, z: 12 });
    vfx.setGrappleTether("p1", null);
    expect(vfx.group.getObjectByName("grapple_tether_p1")).toBeUndefined();

    vfx.dispose();
  });

  it("reuses CritterRig materials cleanly and bursts pooled explosion shards without prematurely disposing shared pooled materials", () => {
    // 1. Verify CritterRig material reuse & single-disposal
    const rig = new CritterRig("hedgehog", "#22d3ee", "QuillHero", false);
    const bodyObj = rig.root.getObjectByName("species_hedgehog");
    expect(bodyObj).toBeDefined();
    const bodyMeshes = bodyObj ? collectMeshes(bodyObj) : [];
    const uniqueMats = new Set<THREE.Material>();
    for (const m of bodyMeshes) {
      if (!Array.isArray(m.material)) {
        uniqueMats.add(m.material);
      }
    }
    expect(bodyMeshes.length).toBeGreaterThan(25);
    expect(uniqueMats.size).toBeLessThan(bodyMeshes.length);

    const matSpies = Array.from(uniqueMats).map((mat) =>
      vi.spyOn(mat, "dispose"),
    );
    rig.dispose();
    for (const spy of matSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }

    // 2. Verify VfxSystem pooled InstancedMesh shard burst & shared material disposal safety
    const vfx = new VfxSystem();
    expect(vfx.group.getObjectByName("vfx_prism_walls")).toBeUndefined();

    vfx.spawnExplosion({ x: 20, y: 10, z: 20 }, 2.0, false);

    const particleGroup = vfx.group.getObjectByName("vfx_particles");
    const individualShardMeshes = particleGroup
      ? collectMeshes(particleGroup).filter(
          (m) =>
            m.geometry.type === "TetrahedronGeometry" ||
            m.geometry.type === "DodecahedronGeometry",
        )
      : [];
    expect(individualShardMeshes.length).toBe(0);

    const poolGroup = vfx.group.getObjectByName("vfx_particle_pools");
    const dodecaPool = poolGroup?.getObjectByName("vfx_pool_dodeca_shards");
    const tetraPool = poolGroup?.getObjectByName("vfx_pool_tetra_shards");
    expect(dodecaPool).toBeInstanceOf(THREE.InstancedMesh);
    expect(tetraPool).toBeInstanceOf(THREE.InstancedMesh);

    const pooledShardMats = new Set<THREE.Material>();
    for (const poolObj of [dodecaPool, tetraPool]) {
      if (poolObj instanceof THREE.InstancedMesh && !Array.isArray(poolObj.material)) {
        pooledShardMats.add(poolObj.material);
      }
    }
    // Dodeca & tetra shard pools share 1 single pooled material
    expect(pooledShardMats.size).toBe(1);

    const sharedMatSpies = Array.from(pooledShardMats).map((mat) =>
      vi.spyOn(mat, "dispose"),
    );

    // Expire all particles -> pooled shard material must NOT be disposed prematurely!
    for (let step = 0; step < 40; step++) {
      vfx.update(0.05, step * 0.05);
    }
    expect(particleGroup?.children.length).toBe(0);
    for (const spy of sharedMatSpies) {
      expect(spy).not.toHaveBeenCalled();
    }

    vfx.dispose();
    for (const spy of sharedMatSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
  });

  it("spawns pooled lingering crater smolders on large blasts, caps active count at 8, and decays cleanly with zero leaked meshes", () => {
    const vfx = new VfxSystem();
    expect(vfx.getActiveCraterSmolderCount()).toBe(0);

    // Small blasts (< 1.5m) or pull blasts do not spawn crater smolders
    vfx.spawnExplosion({ x: 8, y: 6, z: 8 }, 0.85, false);
    vfx.spawnExplosion({ x: 10, y: 6, z: 10 }, 2.4, true);
    expect(vfx.getActiveCraterSmolderCount()).toBe(0);

    // Large blasts (>= 1.5m) and barrel blasts auto-spawn crater smolders (barrel upgrades in-place instead of duplicating)
    vfx.spawnExplosion({ x: 12, y: 6, z: 12 }, 2.2, false);
    vfx.spawnBarrelExplosion({ x: 18, y: 6, z: 14 }, 2.8);
    expect(vfx.getActiveCraterSmolderCount()).toBe(2);

    // Cap at 8 concurrent distinct crater smolders
    for (let i = 0; i < 12; i++) {
      vfx.spawnCraterSmolder({ x: 10 + i * 3, y: 6, z: 10 }, 2.0, 1.2, i % 2 === 0);
    }
    expect(vfx.getActiveCraterSmolderCount()).toBe(8);

    // Tick past max smolder lifetime and verify automatic expiry + zero leaked meshes in particleGroup
    for (let step = 0; step < 120; step++) {
      vfx.update(0.05, step * 0.05);
    }
    expect(vfx.getActiveCraterSmolderCount()).toBe(0);
    const particleGroup = vfx.group.getObjectByName("vfx_particles");
    expect(particleGroup?.children.length).toBe(0);

    // Explicit clearCraterSmolders resets immediately
    vfx.spawnCraterSmolder({ x: 14, y: 6, z: 14 }, 2.5, 4.0, true);
    expect(vfx.getActiveCraterSmolderCount()).toBe(1);
    vfx.clearCraterSmolders();
    expect(vfx.getActiveCraterSmolderCount()).toBe(0);

    vfx.dispose();
  });
});

