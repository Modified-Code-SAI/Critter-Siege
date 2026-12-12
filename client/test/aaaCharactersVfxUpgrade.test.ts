import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  SdfWorld,
  type CritterState,
  type GadgetId,
  type MatchState,
  type OverdriveGadgetId,
  type StandardGadgetId,
  type Vec3,
} from "@critter/shared";
import { CritterAnimator } from "../src/scene/critterAnimator.js";
import { CritterRig } from "../src/scene/critterMesh.js";
import { CritterRigSync } from "../src/scene/critterRigSync.js";
import { VfxSystem } from "../src/scene/vfx.js";
import {
  applyCritterRimShader,
  cloneCritterMaterialWithRim,
  getCritterRimUniforms,
} from "../src/scene/vfxShared.js";

function assertZeroBoxGeometry(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      expect(obj.geometry.type).not.toBe("BoxGeometry");
    }
  });
}

function assertFiniteTransforms(root: THREE.Object3D): void {
  root.traverse((obj) => {
    expect(Number.isFinite(obj.position.x)).toBe(true);
    expect(Number.isFinite(obj.position.y)).toBe(true);
    expect(Number.isFinite(obj.position.z)).toBe(true);
    expect(Number.isFinite(obj.rotation.x)).toBe(true);
    expect(Number.isFinite(obj.rotation.y)).toBe(true);
    expect(Number.isFinite(obj.rotation.z)).toBe(true);
    expect(Number.isFinite(obj.scale.x)).toBe(true);
    expect(Number.isFinite(obj.scale.y)).toBe(true);
    expect(Number.isFinite(obj.scale.z)).toBe(true);
  });
}

function makeCritterState(
  overrides: Partial<CritterState> & { id: string },
): CritterState {
  const defaultCharges: Record<
    StandardGadgetId | OverdriveGadgetId,
    number | null
  > = {
    gale_mortar: null,
    quake_club: null,
    vine_grapple: 1,
    spore_burst: 2,
    burrow_bore: 2,
    seeker_firefly: 1,
    gravity_mine: 1,
    shock_magnet: 1,
    mend_brew: 0,
    napalm_bomb: 0,
    thunder_barrage: 0,
    meteor_swarm: 0,
    singularity_rift: 0,
    acorn_nuke: 0,
  };
  return {
    name: overrides.id,
    species: "mole",
    speciesSkillId: "seismic_tunnel",
    speciesSkillCharges: 1,
    mendBrewPurchasedThisRound: 0,
    isBot: false,
    team: null,
    seatIndex: 0,
    connected: true,
    position: { x: 24, y: 10, z: 24 },
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    hp: 150,
    maxHp: 150,
    moveStamina: 100,
    maxMoveDistance: 10,
    alive: true,
    evoCharge: 0,
    pendingEvoDraft: false,
    equipped: {},
    apex: null,
    coins: 0,
    loadout: ["gale_mortar", "quake_club", "vine_grapple"],
    gadgetCharges: defaultCharges,
    kills: 0,
    damageDealt: 0,
    podsCollected: 0,
    score: 0,
    droneNudgeUsedThisTurn: false,
    retreatBurrowUsedThisTurn: false,
    skyBomberDropUsedThisTurn: false,
    grappleUsedThisTurn: false,
    colorIndex: 0,
    color: "#38bdf8",
    ...overrides,
  };
}

function buildMockRiggedHero(): {
  root: THREE.Group;
  clips: THREE.AnimationClip[];
  bones: Record<string, THREE.Bone>;
} {
  const root = new THREE.Group();
  const rootBone = new THREE.Bone();
  rootBone.name = "root";
  const pelvis = new THREE.Bone();
  pelvis.name = "pelvis";
  const spine = new THREE.Bone();
  spine.name = "spine";
  const head = new THREE.Bone();
  head.name = "head";
  const leftLimb = new THREE.Bone();
  leftLimb.name = "left_limb";
  const rightLimb = new THREE.Bone();
  rightLimb.name = "right_limb";
  const tail = new THREE.Bone();
  tail.name = "tail";

  rootBone.add(pelvis);
  pelvis.add(spine, leftLimb, rightLimb, tail);
  spine.add(head);
  root.add(rootBone);

  const identityQuat = [0, 0, 0, 1, 0, 0, 0, 1];
  const times = [0, 0.5];
  const makeClip = (name: string): THREE.AnimationClip =>
    new THREE.AnimationClip(name, 0.5, [
      new THREE.QuaternionKeyframeTrack("pelvis.quaternion", times, identityQuat),
      new THREE.QuaternionKeyframeTrack("spine.quaternion", times, identityQuat),
      new THREE.QuaternionKeyframeTrack("head.quaternion", times, identityQuat),
      new THREE.QuaternionKeyframeTrack("left_limb.quaternion", times, identityQuat),
      new THREE.QuaternionKeyframeTrack("right_limb.quaternion", times, identityQuat),
      new THREE.QuaternionKeyframeTrack("tail.quaternion", times, identityQuat),
    ]);

  const clips = [
    makeClip("idle"),
    makeClip("walk"),
    makeClip("jump"),
    makeClip("aim"),
    makeClip("fire_recoil"),
    makeClip("hit_react"),
    makeClip("ko_tumble"),
  ];

  return {
    root,
    clips,
    bones: { rootBone, pelvis, spine, head, leftLimb, rightLimb, tail },
  };
}

describe("Phase 2 AAA Characters, Rigging & VFX Upgrades", () => {
  it("preserves critter_rim_v1 cache key and drives independent per-instance rim & hit-flash uniforms", () => {
    const templateMat = new THREE.MeshStandardMaterial({ color: 0x886644 });
    applyCritterRimShader(templateMat, 1.05);
    expect(templateMat.customProgramCacheKey()).toBe("critter_rim_v1");

    const instA = cloneCritterMaterialWithRim(templateMat);
    const instB = cloneCritterMaterialWithRim(templateMat);
    expect(instA.material.customProgramCacheKey()).toBe("critter_rim_v1");
    expect(instB.material.customProgramCacheKey()).toBe("critter_rim_v1");
    expect(getCritterRimUniforms(instA.material)).toBe(instA.uniforms);
    expect(instA.uniforms).not.toBe(instB.uniforms);

    instA.uniforms.uRimStrength.value = 0.95;
    instA.uniforms.uHitFlash.value = 0.72;
    expect(instB.uniforms.uRimStrength.value).toBeCloseTo(0.24, 3);
    expect(instB.uniforms.uHitFlash.value).toBe(0);

    templateMat.dispose();
    instA.material.dispose();
    instB.material.dispose();
  });

  it("switches per-gadget weapon silhouettes, triggers muzzle flash, overhead turn beacon (zero ground rings), shield block & victory cheer", () => {
    const rig = new CritterRig("mole", "#38bdf8", "HeroMole", false);
    assertZeroBoxGeometry(rig.root);

    // Zero ground selection rings
    expect(rig.root.getObjectByName("selection_ring")).toBeUndefined();
    expect(rig.root.getObjectByName("selection_halo")).toBeUndefined();

    // Elevated overhead active-turn beacon toggles cleanly with isActive
    const beacon = rig.root.getObjectByName("active_turn_beacon");
    expect(beacon).toBeInstanceOf(THREE.Group);
    rig.updateAnimation(0.05, false, 0, false, 0);
    expect(beacon?.visible).toBe(false);
    rig.updateAnimation(0.05, false, 0, true, 0.25);
    expect(beacon?.visible).toBe(true);
    expect((beacon?.position.y ?? 0)).toBeGreaterThan(1.3);

    // Per-gadget weapon silhouettes switch cleanly
    const gadgetChecks: ReadonlyArray<[GadgetId, string]> = [
      ["gale_mortar", "weapon_silhouette_mortar"],
      ["seeker_firefly", "weapon_silhouette_missile"],
      ["burrow_bore", "weapon_silhouette_drill"],
      ["vine_grapple", "weapon_silhouette_grapple"],
      ["quake_club", "weapon_silhouette_club"],
      ["acorn_nuke", "weapon_silhouette_overdrive"],
    ];
    for (const [gadget, expectedName] of gadgetChecks) {
      rig.setEquippedGadget(gadget);
      const expected = rig.root.getObjectByName(expectedName);
      expect(expected?.visible).toBe(true);
    }

    // Muzzle flash star appears on triggerFireRecoil and decays cleanly
    const muzzleFlash = rig.root.getObjectByName("aim_muzzle_flash");
    expect(muzzleFlash).toBeInstanceOf(THREE.Group);
    rig.triggerFireRecoil(1.3);
    rig.updateAnimation(0.03, false, 0, true, 0.2);
    expect(muzzleFlash?.visible).toBe(true);
    for (let i = 0; i < 6; i++) {
      rig.updateAnimation(0.05, false, 0, true, 0.2);
    }
    expect(muzzleFlash?.visible).toBe(false);

    // Offensive/mobility mutations (predator_crest, rocket_pack, strider_spurs) attach cleanly with zero Aegis shield bubble
    rig.applyMutations(
      {
        crest: "predator_crest",
        back: "rocket_pack",
        legs: "strider_spurs",
      },
      "blitz_raider",
    );
    rig.updateAnimation(0.08, false, 0, true, 0);
    expect(rig.anchors.crest.getObjectByName("aegis_shield_bubble")).toBeUndefined();
    const predatorGem = rig.anchors.crest.getObjectByName(
      "predator_crest_gem",
    ) as THREE.Mesh | undefined;
    expect(predatorGem).toBeDefined();
    expect(
      (predatorGem?.material as THREE.MeshStandardMaterial).emissiveIntensity,
    ).toBeGreaterThan(0.8);
    assertZeroBoxGeometry(rig.root);

    // Victory celebration hops & animates cleanly
    rig.triggerVictoryCelebration();
    rig.updateAnimation(0.08, false, 0, false, 0);
    const bodyGroup = rig.root.getObjectByName("body_group");
    expect((bodyGroup?.position.y ?? 0)).toBeGreaterThan(0.05);

    // Charge state coils posture cleanly
    rig.setChargeState(true, 0.9, 0xff8a2b);
    rig.updateAnimation(0.08, false, 0, true, 0.15);
    assertFiniteTransforms(rig.root);

    // Shared GLB geometry is never disposed when attaching & disposing a cached GLB clone
    const glbClone = new THREE.Group();
    glbClone.userData.isCachedGlbClone = true;
    const sharedGeo = new THREE.SphereGeometry(0.5, 10, 8);
    const sharedMat = new THREE.MeshStandardMaterial({ color: 0x998877 });
    glbClone.add(new THREE.Mesh(sharedGeo, sharedMat));
    const geoDisposeSpy = vi.spyOn(sharedGeo, "dispose");
    const sharedMatDisposeSpy = vi.spyOn(sharedMat, "dispose");

    rig.attachCustomModel(glbClone);
    rig.triggerHitFlash(1.2);
    rig.updateAnimation(0.04, false, 0, true, 0.1);
    rig.dispose();

    expect(geoDisposeSpy).not.toHaveBeenCalled();
    expect(sharedMatDisposeSpy).not.toHaveBeenCalled();
    sharedGeo.dispose();
    sharedMat.dispose();
  });

  it("drives multi-bone charge-coil, low-HP fatigue, shield-block, and victory-cheer overlays in CritterAnimator", () => {
    const { root, clips, bones } = buildMockRiggedHero();
    const animator = new CritterAnimator(root, clips);
    const spine = bones.spine;
    const leftLimb = bones.leftLimb;
    const tail = bones.tail;
    expect(spine).toBeDefined();
    expect(leftLimb).toBeDefined();
    expect(tail).toBeDefined();
    if (!spine || !leftLimb || !tail) return;

    // Charge-coil rotates spine & limbs
    animator.update(0.08, {
      moving: false,
      airborne: false,
      isActive: true,
      alive: true,
      aimPitch: 0.2,
      chargeRatio: 0.92,
      hpRatio: 1.0,
    });
    expect(Math.abs(spine.quaternion.x)).toBeGreaterThan(0.05);
    expect(Math.abs(leftLimb.quaternion.z)).toBeGreaterThan(0.05);

    // Shield block & victory celebration overlays mutate bones without NaN
    animator.triggerShieldBlock();
    animator.update(0.08, {
      moving: false,
      airborne: false,
      isActive: false,
      alive: true,
      aimPitch: 0,
      hpRatio: 0.2,
    });
    expect(Number.isFinite(spine.quaternion.x)).toBe(true);

    animator.triggerVictoryCelebration();
    animator.update(0.08, {
      moving: false,
      airborne: false,
      isActive: false,
      alive: true,
      aimPitch: 0,
      hpRatio: 1.0,
    });
    expect(Math.abs(leftLimb.quaternion.z)).toBeGreaterThan(0.1);
    expect(Math.abs(tail.quaternion.y)).toBeGreaterThan(0.01);

    animator.dispose();
  });

  it("smoothly damps remote yaw (no 1-frame snap) and forwards selectedGadget silhouettes in CritterRigSync", () => {
    const world = new SdfWorld({ seed: 42, theme: "emerald_spire", worldScale: "duel" });
    const sync = new CritterRigSync();
    const localCritter = makeCritterState({ id: "p1", name: "Local", yaw: 0 });
    const remoteCritter = makeCritterState({
      id: "p2",
      name: "Bot",
      isBot: true,
      position: { x: 30, y: 10, z: 30 },
      yaw: 0,
    });

    const state = {
      phase: "ACTIVE",
      activePlayerId: "p1",
      waterLevel: 1.0,
      critters: [localCritter, remoteCritter],
    } as unknown as MatchState;

    sync.syncFromState(state, null);

    // Change remote yaw by 90 degrees and ensure it damps smoothly rather than snapping in 1 frame
    remoteCritter.yaw = Math.PI * 0.5;
    const outLive = new Map<string, Vec3>();
    const outBeacons: Array<{
      id: string;
      position: Vec3;
      color: string;
      isLocal: boolean;
      isActiveTurn: boolean;
    }> = [];

    sync.updateFrame({
      dtSec: 0.016,
      state,
      world,
      worldKey: "k1",
      appliedCarveCount: 0,
      localId: "p1",
      canMove: true,
      effectiveCamMode: "tabletop",
      shotPlayback: null,
      activeGlidePositions: new Map(),
      localPos: new THREE.Vector3(24, 10, 24),
      localVelY: 0,
      localMoveStamina: 100,
      moveForward: 0,
      moveRight: 0,
      moveYaw: 0.4,
      movePitch: 0.2,
      aimPower: 0.65,
      chargePower: 0.72,
      charging: true,
      distanceAdjustDir: 0,
      selectedGadget: "burrow_bore",
      gadgetColor: 0xf97316,
      outLivePositions: outLive,
      outDroneBeacons: outBeacons,
    });

    const remoteRig = sync.get("p2");
    expect(remoteRig).toBeDefined();
    if (!remoteRig) return;
    expect(remoteRig.root.rotation.y).toBeGreaterThan(0.05);
    expect(remoteRig.root.rotation.y).toBeLessThan(Math.PI * 0.48);

    const localRig = sync.get("p1");
    expect(
      localRig?.root.getObjectByName("weapon_silhouette_drill")?.visible,
    ).toBe(true);

    sync.clear();
  });

  it("renders continuous projectile ribbon trails, pooled crater scorch decals, soft-fade drone beacons, and all combat micro-VFX with zero BoxGeometry", () => {
    const vfx = new VfxSystem();
    assertZeroBoxGeometry(vfx.group);

    // 1. Continuous projectile ribbon grows along flight and dissipates smoothly on release
    const ribbon = vfx.group.getObjectByName("vfx_projectile_ribbon") as THREE.Mesh;
    expect(ribbon).toBeInstanceOf(THREE.Mesh);
    expect(ribbon.visible).toBe(false);

    for (let step = 0; step < 8; step++) {
      vfx.setProjectileVisual(
        { x: 10 + step * 0.8, y: 12 + Math.sin(step * 0.4) * 2, z: 14 },
        0xff8a2b,
        { gadgetId: "gale_mortar", dtSec: 0.016 },
      );
    }
    expect(ribbon.visible).toBe(true);
    expect(ribbon.geometry.drawRange.count).toBeGreaterThan(0);

    vfx.setProjectileVisual(null);
    for (let step = 0; step < 20; step++) {
      vfx.update(0.05, step * 0.05);
    }
    expect(ribbon.visible).toBe(false);

    // 2. Explosion stamps a pooled scorch decal & recycles dynamic shockwave/dome meshes cleanly
    expect(vfx.getActiveScorchDecalCount()).toBe(0);
    vfx.spawnExplosion({ x: 20, y: 8, z: 20 }, 2.4, false);
    expect(vfx.getActiveScorchDecalCount()).toBe(1);

    // 3. All required Phase 2 combat micro-VFX APIs work cleanly & guard NaN inputs
    vfx.spawnMuzzleFlash({ x: 18, y: 9, z: 18 }, { x: 1, y: 0.4, z: 0 }, 0xffb347, false);
    vfx.spawnMuzzleFlash({ x: 18, y: 9, z: 18 }, { x: 0, y: 0, z: 0 }, 0xfacc15, true);
    vfx.spawnHitImpactBurst({ x: 22, y: 8, z: 20 }, 1.25, true);
    vfx.spawnShieldBlockBurst({ x: 24, y: 8, z: 20 });
    vfx.spawnKoBurst({ x: 26, y: 8, z: 22 }, 0xfb7185);
    vfx.spawnEvolutionBurst({ x: 20, y: 9, z: 18 }, 0x38f2ff);
    vfx.spawnVictoryBurst({ x: 20, y: 9, z: 18 }, 0xfacc15);
    vfx.spawnFootstepDust({ x: 20, y: 8, z: 18 }, 1.3);
    vfx.spawnStrikeTelegraph({ x: 22, y: 8, z: 22 }, 3.2, 0xff5a1f);

    // Degenerate / NaN inputs never throw or poison transforms
    expect(() => {
      vfx.spawnMuzzleFlash({ x: Number.NaN, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
      vfx.spawnHitImpactBurst({ x: Number.POSITIVE_INFINITY, y: 0, z: 0 });
      vfx.spawnShieldBlockBurst({ x: 0, y: Number.NaN, z: 0 });
      vfx.spawnKoBurst({ x: 0, y: 0, z: Number.NaN });
      vfx.spawnEvolutionBurst({ x: Number.NaN, y: 0, z: 0 });
      vfx.spawnVictoryBurst({ x: 0, y: Number.NaN, z: 0 });
      vfx.spawnFootstepDust({ x: 0, y: 0, z: Number.NaN });
    }).not.toThrow();

    // 4. Drone player beacons use soft vertical alphaMap fade (never harsh opaque laser beam)
    vfx.syncDronePlayerBeacons(
      [
        {
          id: "local",
          position: { x: 20, y: 10, z: 20 },
          color: "#38bdf8",
          isLocal: true,
          isActiveTurn: true,
        },
      ],
      true,
      0.25,
    );
    const beaconPillar = vfx.group
      .getObjectByName("drone_beacon_local")
      ?.getObjectByName("drone_beacon_pillar") as THREE.Mesh | undefined;
    expect(beaconPillar).toBeInstanceOf(THREE.Mesh);
    expect((beaconPillar?.material as THREE.MeshBasicMaterial).alphaMap).not.toBeNull();

    assertZeroBoxGeometry(vfx.group);
    assertFiniteTransforms(vfx.group);

    // 5. All dynamic vfx_particles drain to 0 cleanly & scorch decals clear on clearTransientEffects
    for (let step = 0; step < 50; step++) {
      vfx.update(0.05, step * 0.05);
    }
    const particleGroup = vfx.group.getObjectByName("vfx_particles");
    expect(particleGroup?.children.length).toBe(0);

    vfx.clearTransientEffects();
    expect(vfx.getActiveScorchDecalCount()).toBe(0);

    vfx.dispose();
  });
});
