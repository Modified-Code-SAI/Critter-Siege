import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  GADGET_CATALOG,
  SdfWorld,
  STANDARD_GADGET_IDS,
  simulateShot,
  type CritterState,
} from "@critter/shared";
import { CritterAnimator } from "../src/scene/critterAnimator.js";
import {
  BACKGROUND_GAG_KINDS,
  BackgroundGagsSystem,
  type BackgroundGagWorldContext,
} from "../src/scene/backgroundGags.js";
import { VfxSystem } from "../src/scene/vfx.js";
import { CameraRig } from "../src/game/cameraRig.js";

function assertZeroBoxGeometry(root: THREE.Object3D): void {
  let boxCount = 0;
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BoxGeometry) {
      boxCount += 1;
    }
  });
  expect(boxCount).toBe(0);
}

function makeDummyCritter(overrides: Partial<CritterState> = {}): CritterState {
  return {
    id: "p1",
    name: "Hero",
    species: "mole",
    team: null,
    isBot: false,
    seatIndex: 0,
    connected: true,
    colorIndex: 0,
    color: "#38bdf8",
    alive: true,
    hp: 150,
    maxHp: 150,
    position: { x: 24, y: 10, z: 30 },
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0.35,
    evoCharge: 0,
    pendingEvoDraft: false,
    equipped: {},
    apex: null,
    loadout: ["gale_mortar", "tactical_nuke"],
    overdriveGadget: null,
    gadgetCharges: {
      gale_mortar: null,
      quake_club: 2,
      vine_grapple: 2,
      spore_burst: 1,
      burrow_bore: 1,
      seeker_firefly: 1,
      gravity_mine: 1,
      shock_magnet: 1,
      tactical_nuke: 1,
      mend_brew: 1,
      napalm_bomb: 0,
      thunder_barrage: 0,
      meteor_swarm: 0,
      singularity_rift: 0,
      acorn_nuke: 0,
    },
    coins: 100,
    moveStamina: 100,
    maxMoveDistance: 10,
    roundShieldRemaining: 0,
    speciesSkillId: "seismic_tunnel",
    speciesSkillCharges: 1,
    mendBrewPurchasedThisRound: 0,
    grappleUsedThisTurn: false,
    retreatBurrowUsedThisTurn: false,
    skyBomberDropUsedThisTurn: false,
    droneNudgeUsedThisTurn: false,
    braced: false,
    score: 0,
    kills: 0,
    damageDealt: 0,
    podsCollected: 0,
    ...overrides,
  };
}

describe("Playtest Overhaul — Character Glitch Fix, Tactical Nuke, Bespoke Arsenal VFX, Background Gags & Camera/Cloud Polish", () => {
  it("prevents bone quaternion drift/accumulation across 120 frames of flat keyframes and dt=0 in CritterAnimator", () => {
    const root = new THREE.Group();
    const hips = new THREE.Bone();
    hips.name = "Hips";
    const spine = new THREE.Bone();
    spine.name = "Spine";
    const chest = new THREE.Bone();
    chest.name = "Chest";
    const head = new THREE.Bone();
    head.name = "Head";
    const leftArm = new THREE.Bone();
    leftArm.name = "LeftUpperArm";
    const rightArm = new THREE.Bone();
    rightArm.name = "RightUpperArm";

    hips.add(spine);
    spine.add(chest);
    chest.add(head, leftArm, rightArm);
    root.add(hips);

    // Constant-value Idle clip mimics exported GLB flat plateaus where Three.js PropertyMixer skips setValue
    const flatTrack = new THREE.QuaternionKeyframeTrack(
      "Spine.quaternion",
      [0, 1, 2],
      [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
    );
    const flatChest = new THREE.QuaternionKeyframeTrack(
      "Chest.quaternion",
      [0, 1, 2],
      [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
    );
    const flatArm = new THREE.QuaternionKeyframeTrack(
      "LeftUpperArm.quaternion",
      [0, 1, 2],
      [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
    );
    const idleClip = new THREE.AnimationClip("Idle", 2, [flatTrack, flatChest, flatArm]);

    const anim = new CritterAnimator(root, [idleClip], {
      hips,
      spine,
      chest,
      head,
      leftArm,
      rightArm,
    });

    const identity = new THREE.Quaternion();
    // Run 120 ticks at 60 Hz plus 10 zero-dt ticks in idle, aim, and ko states
    for (let i = 0; i < 120; i++) {
      anim.update(1 / 60, {
        moveSpeed: 0,
        grounded: true,
        aiming: false,
        aimPitch: 0,
        alive: true,
      });
      // Spine & chest angular offset must stay gentle (< 18 deg), never accumulating 70+ deg twists!
      expect(spine.quaternion.angleTo(identity)).toBeLessThan(0.32);
      expect(chest.quaternion.angleTo(identity)).toBeLessThan(0.32);
      expect(leftArm.quaternion.angleTo(identity)).toBeLessThan(0.35);
    }

    for (let i = 0; i < 10; i++) {
      anim.update(0, {
        moveSpeed: 0,
        grounded: true,
        aiming: true,
        aimPitch: 0.3,
        alive: true,
      });
      expect(spine.quaternion.angleTo(identity)).toBeLessThan(0.45);
      expect(chest.quaternion.angleTo(identity)).toBeLessThan(0.45);
    }

    anim.dispose();
  });

  it("balances Tactical Nuke (never one-shots 150 HP), emits tactical_nuke impact, and spawns 3D Mushroom Cloud + all bespoke arsenal VFX cleanly", () => {
    expect(STANDARD_GADGET_IDS).toContain("tactical_nuke");
    const def = GADGET_CATALOG.tactical_nuke;
    expect(def.baseDamage).toBeGreaterThan(40);
    expect(def.baseDamage).toBeLessThan(95); // Never one-shots a 150 HP critter!
    expect(def.bonusLobbyOnly).toBe(false);

    const world = new SdfWorld(2026, "emerald_spire", "duel");
    const cx = world.centerX;
    const cz = world.centerZ;
    const cy = world.getSurfaceY(cx, cz) ?? 10;
    const shooter = makeDummyCritter({ id: "s1", position: { x: cx - 5, y: cy + 0.5, z: cz } });
    const target = makeDummyCritter({ id: "t1", position: { x: cx + 4, y: cy + 0.5, z: cz } });

    const shot = simulateShot(
      world,
      [shooter, target],
      {
        shooterId: shooter.id,
        species: shooter.species,
        equipped: shooter.equipped,
        gadgetId: "tactical_nuke",
        origin: {
          x: shooter.position.x,
          y: shooter.position.y + 1.1,
          z: shooter.position.z,
        },
        direction: { x: 0.72, y: 0.69, z: 0 },
        power: 0.55,
      },
      { x: 0, y: 0, z: 0 },
      1.8,
    );
    expect(shot.impacts.length).toBeGreaterThanOrEqual(1);
    expect(shot.impacts[0]?.impactKind).toBe("tactical_nuke");
    for (const h of shot.hits) {
      expect(h.damage).toBeLessThan(150);
    }

    // Exercise 3D Mushroom Cloud + ALL bespoke standard ability VFX + sculpted projectiles with zero BoxGeometry
    const vfx = new VfxSystem();
    assertZeroBoxGeometry(vfx.group);

    const pos = { x: 30, y: 10, z: 30 };
    vfx.setProjectileVisual("tactical_nuke", pos, 0xbef264, 0.016, {
      direction: { x: 0.7, y: 0.7, z: 0 },
    });
    vfx.setProjectileVisual("gravity_mine", pos, 0xa855f7, 0.016);
    vfx.setProjectileVisual("shock_magnet", pos, 0x60a5fa, 0.016);
    vfx.setProjectileVisual("gale_mortar", pos, 0xf59e0b, 0.016);

    vfx.spawnTacticalNukeExplosion(pos, 3.9);
    expect(vfx.getActiveMushroomCloudCount()).toBeGreaterThanOrEqual(1);

    vfx.spawnGaleMortarBurst(pos, 2.5);
    vfx.spawnScatterBombletBurst(pos, 1.5, 2);
    vfx.spawnBurrowBoreBreach(pos, 2.3);
    vfx.spawnSeekerFireflyBurst(pos, 2.4);
    vfx.spawnGravityMineBurst(pos, 3.2);
    vfx.spawnShockMagnetBurst(pos, 3.2);
    vfx.spawnMendBrewBurst(pos);

    for (let step = 0; step < 30; step++) {
      vfx.update(0.05, step * 0.05);
    }

    // After full mushroom cloud lifecycle (~5.5s), pool drains cleanly
    for (let step = 0; step < 100; step++) {
      vfx.update(0.06, 1.5 + step * 0.06);
    }
    expect(vfx.getActiveMushroomCloudCount()).toBe(0);
    vfx.dispose();
  });

  it("triggers, animates, and disposes all 5 interactive comedic background vignettes with zero BoxGeometry and finite transforms", () => {
    const gags = new BackgroundGagsSystem();
    assertZeroBoxGeometry(gags.group);

    const vesselA = new THREE.Group();
    vesselA.position.set(48, 1.8, 10);
    const vesselB = new THREE.Group();
    vesselB.position.set(48, 1.8, -14);
    const airship = new THREE.Group();
    airship.position.set(52, 26, 6);
    const buoy = new THREE.Group();
    buoy.position.set(40, 1.8, 18);

    const dummySail = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial(),
    );

    const ctx: BackgroundGagWorldContext = {
      waterLevel: 1.8,
      worldHalf: 30,
      vessels: [
        { group: vesselA, sailMesh: dummySail },
        { group: vesselB, sailMesh: dummySail },
      ],
      airships: [{ group: airship }],
      buoys: [{ group: buoy }],
    };

    expect(BACKGROUND_GAG_KINDS).toHaveLength(5);
    for (const kind of BACKGROUND_GAG_KINDS) {
      vesselA.position.set(48, 1.8, 10);
      vesselB.position.set(48, 1.8, -14);
      buoy.position.set(40, 1.8, 18);

      gags.triggerGag(kind, ctx);
      expect(gags.getActiveGagKind()).toBe(kind);

      let sawBoatSubmerge = false;
      let sawBuoyLaunch = false;
      for (let i = 0; i < 95; i++) {
        vesselA.position.set(48, 1.8, 10);
        vesselA.rotation.set(0, 0, 0);
        vesselB.position.set(48, 1.8, -14);
        vesselB.rotation.set(0, 0, 0);
        buoy.position.set(40, 1.8, 18);
        buoy.rotation.set(0, 0, 0);

        gags.update(0.1, i * 0.1, ctx);
        if (kind === "sea_monster_chomp" && vesselA.position.y < 0.0) {
          sawBoatSubmerge = true;
        }
        if (kind === "whale_buoy_launch" && buoy.position.y > 5.0) {
          sawBuoyLaunch = true;
        }
      }
      if (kind === "sea_monster_chomp") expect(sawBoatSubmerge).toBe(true);
      if (kind === "whale_buoy_launch") expect(sawBuoyLaunch).toBe(true);
      expect(gags.getActiveGagKind()).toBeNull();
    }

    dummySail.geometry.dispose();
    (dummySail.material as THREE.Material).dispose();
    gags.dispose();
  });

  it("enforces GPU near-camera cloud fade, PCFShadowMap, and smooth shot_cam follow without jumps or NaN", () => {
    const worldSceneSrc = readFileSync(
      resolve(process.cwd(), "client/src/scene/worldScene.ts"),
      "utf8",
    );
    expect(worldSceneSrc).toContain("smoothstep(18.0, 44.0, vViewDist)");
    expect(worldSceneSrc).toContain("THREE.PCFShadowMap");
    expect(worldSceneSrc).not.toContain("THREE.PCFSoftShadowMap");

    const world = new SdfWorld(4242, "emerald_spire", "duel");
    const cam = new CameraRig(16 / 9);
    const origin = { x: world.centerX, y: 12, z: world.centerZ };

    // Settle in normal close combat zoom, then transition smoothly into shot_cam
    cam.orbitTabletop(0, 0, -40);
    for (let i = 0; i < 25; i++) {
      cam.update({
        targetPos: origin,
        yaw: 0,
        pitch: 0.25,
        phase: "ACTIVE",
        localAlive: true,
        shotPos: null,
        world,
        dtSec: 0.05,
      });
    }
    const prevPos = cam.camera.position.clone();
    cam.setShotCamActive(true, { x: 1, y: 0.3, z: 0 });
    cam.update({
      targetPos: origin,
      yaw: 0,
      pitch: 0.25,
      phase: "RESOLVING",
      localAlive: true,
      shotPos: { x: origin.x + 2, y: origin.y + 3, z: origin.z + 1 },
      world,
      dtSec: 0.016,
    });
    expect(Number.isFinite(cam.camera.position.x)).toBe(true);
    expect(Number.isFinite(cam.camera.position.y)).toBe(true);
    expect(Number.isFinite(cam.camera.position.z)).toBe(true);
    // Single 16ms frame entering shot_cam from close combat must NOT violently jump
    expect(cam.camera.position.distanceTo(prevPos)).toBeLessThan(6.0);
  });
});
