import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  MatchEngine,
  SdfWorld,
  computeCritterStats,
  type CritterState,
  type EvoPodState,
  type MatchConfig,
  type MatchState,
  type ShotSimulationResult,
  type Vec3,
} from "@critter/shared";
import { CameraRig } from "../src/game/cameraRig.js";
import {
  GamepadController,
  applyAimResponseCurve,
  type GamepadButtonLike,
  type GamepadLike,
} from "../src/game/gamepadController.js";
import {
  GRAPPLE_LATCH_HOLD_SEC,
  createScaledGrappleAnimState,
  stepGrappleAnim,
} from "../src/game/grappleAnimation.js";
import {
  CHARGE_PEAK_DWELL_SEC,
  CHARGE_SWEEP_RATE,
  InputController,
  MAX_AIM_POWER,
  MIN_AIM_POWER,
  type InputCanvasTarget,
  type InputDocumentTarget,
  type InputGlobalTarget,
} from "../src/game/inputController.js";
import {
  LocalMovementController,
  type LocalMovementHooks,
} from "../src/game/localMovementController.js";
import {
  ChipcamController,
  MatchReplayRecorder,
  ReplayPlaybackController,
} from "../src/game/replaySystem.js";
import {
  ShotPlaybackController,
  type ShotPlaybackServices,
} from "../src/game/shotPlaybackController.js";
import { resolveTabletopCursorTarget } from "../src/game/tabletopAim.js";
import { TrajectoryPreview } from "../src/game/trajectoryPreview.js";
import {
  TutorialStore,
  getCompactWeaponCue,
} from "../src/game/tutorialCoach.js";

function makeCritter(
  overrides: Partial<CritterState> & { id: string },
): CritterState {
  return {
    name: overrides.id,
    species: "mole",
    isBot: false,
    team: null,
    seatIndex: 0,
    connected: true,
    position: { x: 20, y: 10, z: 20 },
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    hp: 150,
    maxHp: 150,
    moveStamina: 100,
    maxMoveDistance: 14,
    alive: true,
    evoCharge: 0,
    pendingEvoDraft: false,
    equipped: {},
    apex: null,
    coins: 0,
    speciesSkillId: "seismic_tunnel",
    speciesSkillCharges: 1,
    mendBrewPurchasedThisRound: 0,
    loadout: ["gale_mortar", "quake_club", "vine_grapple"],
    gadgetCharges: {
      gale_mortar: null,
      quake_club: null,
      vine_grapple: 6,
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
    },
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

class FakeEventBus {
  private readonly listeners = new Map<string, Set<EventListener>>();

  public addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
  ): void {
    const fn: EventListener =
      typeof listener === "function"
        ? listener
        : (ev) => listener.handleEvent(ev);
    let bucket = this.listeners.get(type);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(type, bucket);
    }
    bucket.add(fn);
  }

  public removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
  ): void {
    if (typeof listener !== "function") return;
    this.listeners.get(type)?.delete(listener);
  }

  public dispatch(type: string, event: Event): void {
    const bucket = this.listeners.get(type);
    if (!bucket) return;
    for (const fn of bucket) {
      fn(event);
    }
  }
}

describe("AAA Gameplay Feel, Camera & Combat Flow Upgrades", () => {
  it("CameraRig supports smooth turn-start orbit, dynamic aim-lead + charge FOV pull, directional addShake, and Kill-Cam orbit", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const rig = new CameraRig(16 / 9);
    const critterPos: Vec3 = { x: 18, y: 11, z: 18 };

    // Initialize tabletop camera cleanly
    rig.update({
      targetPos: critterPos,
      yaw: 0,
      pitch: 0.25,
      phase: "ACTIVE",
      localAlive: true,
      shotPos: null,
      world,
      dtSec: 0.016,
    });
    const baseFov = rig.camera.fov;
    const initialPos = rig.camera.position.clone();

    // orientTabletopBehind updates target yaw immediately while camera arcs smoothly over frames
    rig.orientTabletopBehind(1.4);
    expect(rig.getTabletopYaw()).toBeCloseTo(1.4 + Math.PI + 0.3, 4);
    rig.update({
      targetPos: critterPos,
      yaw: 1.4,
      pitch: 0.25,
      phase: "ACTIVE",
      localAlive: true,
      shotPos: null,
      world,
      dtSec: 0.016,
    });
    const afterOneFrame = rig.camera.position.clone();
    for (let i = 0; i < 40; i++) {
      rig.update({
        targetPos: critterPos,
        yaw: 1.4,
        pitch: 0.25,
        phase: "ACTIVE",
        localAlive: true,
        shotPos: null,
        world,
        dtSec: 0.05,
      });
    }
    const settledPos = rig.camera.position.clone();
    expect(afterOneFrame.distanceTo(initialPos)).toBeLessThan(
      settledPos.distanceTo(initialPos),
    );

    // Dynamic tabletop aim-lead & charge FOV pull tighten FOV and shift camera framing toward far target
    const farTarget: Vec3 = { x: 48, y: 14, z: 46 };
    for (let i = 0; i < 20; i++) {
      rig.update({
        targetPos: critterPos,
        yaw: 1.4,
        pitch: 0.25,
        phase: "ACTIVE",
        localAlive: true,
        shotPos: null,
        world,
        dtSec: 0.05,
        aimLeadPoint: farTarget,
        chargeRatio: 0.9,
      });
    }
    expect(rig.camera.fov).toBeLessThan(baseFov - 2.0);
    const ledPos = rig.camera.position.clone();
    expect(ledPos.x).toBeGreaterThan(settledPos.x + 1.0);

    // Directional addShake moves camera away from rest while respecting shakeScale=0
    const beforeShake = rig.camera.position.clone();
    rig.addShake(0.9, { x: 1, y: 0, z: 0 });
    rig.update({
      targetPos: critterPos,
      yaw: 1.4,
      pitch: 0.25,
      phase: "ACTIVE",
      localAlive: true,
      shotPos: null,
      world,
      dtSec: 0.016,
      aimLeadPoint: farTarget,
      chargeRatio: 0.9,
    });
    expect(rig.camera.position.distanceTo(beforeShake)).toBeGreaterThan(0.15);
    expect(
      world.isSolid(
        rig.camera.position.x,
        rig.camera.position.y,
        rig.camera.position.z,
      ),
    ).toBe(false);

    // Kill-Cam orbit in shot_cam when chipcamActive is true rotates smoothly around impact & compresses FOV
    const impactPos: Vec3 = { x: world.centerX, y: 16, z: world.centerZ };
    rig.setShotCamActive(true, { x: 1, y: 0, z: 0 });
    rig.update({
      targetPos: critterPos,
      yaw: 0,
      pitch: 0,
      phase: "RESOLVING",
      localAlive: true,
      shotPos: impactPos,
      world,
      dtSec: 0.05,
      chipcamActive: true,
    });
    const killCamStart = rig.camera.position.clone();
    for (let i = 0; i < 25; i++) {
      rig.update({
        targetPos: critterPos,
        yaw: 0,
        pitch: 0,
        phase: "RESOLVING",
        localAlive: true,
        shotPos: impactPos,
        world,
        dtSec: 0.05,
        chipcamActive: true,
      });
    }
    expect(rig.camera.position.distanceTo(killCamStart)).toBeGreaterThan(1.2);
    expect(rig.camera.fov).toBeLessThan(baseFov - 2.5);

    // Zero shakeScale suppresses addShake & FOV tension cleanly
    rig.setShakeScale(0);
    rig.addShake(1.4, { x: 1, y: 0, z: 0 });
    for (let i = 0; i < 30; i++) {
      rig.update({
        targetPos: critterPos,
        yaw: 0,
        pitch: 0,
        phase: "ACTIVE",
        localAlive: true,
        shotPos: null,
        world,
        dtSec: 0.05,
        chargeRatio: 1.0,
      });
    }
    expect(rig.camera.fov).toBeCloseTo(baseFov, 2);
  });

  it("ChipcamController supports multi-tier micro-slowmo without overriding Final-KO broadcast priority, and ReplayPlaybackController paces MOVE_STATE crisply", () => {
    const chipcam = new ChipcamController();
    expect(chipcam.isActive()).toBe(false);
    expect(chipcam.isMicroSlowMoActive()).toBe(false);
    expect(chipcam.getCurrentTimeScale()).toBe(1.0);

    // Micro-slowmo dilates step() cleanly while keeping broadcast isActive() false
    chipcam.triggerMicroSlowMo(0.45, 0.45);
    expect(chipcam.isActive()).toBe(false);
    expect(chipcam.isMicroSlowMoActive()).toBe(true);
    expect(chipcam.isAnySlowMoActive()).toBe(true);
    const dilated = chipcam.step(0.05);
    expect(dilated).toBeLessThan(0.03);
    expect(chipcam.getCurrentTimeScale()).toBeLessThan(0.6);

    // Final-KO broadcast slow-mo takes priority over micro-slowmo
    chipcam.triggerSlowMo(1.55, 0.32);
    expect(chipcam.isActive()).toBe(true);
    expect(chipcam.step(0.05)).toBeCloseTo(0.05 * 0.32, 4);

    // ReplayPlaybackController computes faster delay after MOVE_STATE than FIRE_ACTION
    const config: MatchConfig = {
      roomCode: "PACE",
      matchId: "pace-1",
      seed: 1234,
      theme: "emerald_spire",
      mode: "ffa",
      mapScale: "duel",
      players: [
        { id: "p1", name: "Mole", species: "mole" },
        { id: "p2", name: "Badger", species: "badger" },
      ],
    };
    const recorder = new MatchReplayRecorder();
    recorder.startMatch(config);
    recorder.recordAction(1, 1, "p1", {
      type: "MOVE_STATE",
      position: { x: 24, y: 10, z: 24 },
      velocity: { x: 0, y: 0, z: 0 },
      yaw: 0,
      pitch: 0.2,
    });
    recorder.recordAction(1, 1, "p1", {
      type: "FIRE_ACTION",
      gadgetId: "gale_mortar",
      origin: { x: 24, y: 10.6, z: 24 },
      direction: { x: 0.6, y: 0.65, z: 0.45 },
      power: 0.6,
    });
    const replay = recorder.exportReplay();
    expect(replay).not.toBeNull();
    if (!replay) return;

    const ctrl = new ReplayPlaybackController(
      replay,
      {
        onStateSnapshot: () => {},
        onEngineEvents: () => {},
      },
      1000,
    );
    expect(ctrl.computeNextDelayMs()).toBe(1000);
    ctrl.stepNext(); // executes MOVE_STATE
    expect(ctrl.computeNextDelayMs()).toBeLessThan(350);
    ctrl.stepNext(); // executes FIRE_ACTION
    expect(ctrl.computeNextDelayMs()).toBe(1000);
    ctrl.dispose();
  });

  it("ShotPlaybackController exposes global hitstop, fires flight audio/muzzle/hit/KO/shield VFX hooks, and dispatches combat callouts", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const rig = new CameraRig(16 / 9);
    const chipcam = new ChipcamController();

    const muzzleFlashSpy = vi.fn();
    const hitBurstSpy = vi.fn();
    const shieldBurstSpy = vi.fn();
    const koBurstSpy = vi.fn();
    const shieldAnimSpy = vi.fn();
    const flightStartSpy = vi.fn();
    const flightUpdateSpy = vi.fn();
    const flightStopSpy = vi.fn();
    const calloutSpy = vi.fn();
    const rumbleSpy = vi.fn();

    const mockServices: ShotPlaybackServices = {
      getWorld: () => world,
      getLocalPlayerId: () => "p1",
      getAimPower: () => 0.6,
      getDronePing: () => null,
      getGadgetColor: () => 0xffa73b,
      vfx: {
        clearScatterBomblets: vi.fn(),
        spawnExplosion: vi.fn(),
        spawnWindShotgunBlast: vi.fn(),
        spawnBoreDebris: vi.fn(),
        spawnScatterBounceSpark: vi.fn(),
        spawnScatterSplit: vi.fn(),
        syncScatterBomblets: vi.fn(),
        setProjectileVisual: vi.fn(),
        spawnSplash: vi.fn(),
        spawnNapalmBurst: vi.fn(),
        spawnLightningBolt: vi.fn(),
        spawnMeteorImpact: vi.fn(),
        spawnSingularityPulse: vi.fn(),
        spawnAcornNuke: vi.fn(),
        spawnMuzzleFlash: muzzleFlashSpy,
        spawnHitImpactBurst: hitBurstSpy,
        spawnShieldBlockBurst: shieldBurstSpy,
        spawnKoBurst: koBurstSpy,
      } as unknown as ShotPlaybackServices["vfx"],
      audio: {
        playLaunch: vi.fn(),
        playNukeKlaxon: vi.fn(),
        playDrillGrindTick: vi.fn(),
        playScatterBounce: vi.fn(),
        playScatterSplit: vi.fn(),
        playSplash: vi.fn(),
        playSadTrombone: vi.fn(),
        playAirhorn: vi.fn(),
        playStinger: vi.fn(),
        playHitConfirm: vi.fn(),
        playDirectHit: vi.fn(),
        playMutationChime: vi.fn(),
        playSuperImpact: vi.fn(),
        playExplosion: vi.fn(),
        playKoComedySfx: vi.fn(),
        playSpeciesSkill: vi.fn(),
        startProjectileFlight: flightStartSpy,
        updateProjectileFlight: flightUpdateSpy,
        stopProjectileFlight: flightStopSpy,
      } as unknown as ShotPlaybackServices["audio"],
      announcer: { announce: vi.fn() } as unknown as ShotPlaybackServices["announcer"],
      cameraRig: rig,
      hud: {
        setChipcamActive: vi.fn(),
        triggerHitmarker: vi.fn(),
        showToast: vi.fn(),
        pushCombatFeed: vi.fn(),
        triggerDamageVignette: vi.fn(),
      } as unknown as ShotPlaybackServices["hud"],
      chipcam,
      rigSync: {
        get: (id: string) =>
          id === "p2"
            ? {
                root: { position: { x: 30, y: 10, z: 30 } },
                triggerFireRecoil: vi.fn(),
                triggerHitFlash: vi.fn(),
                triggerShieldBlock: shieldAnimSpy,
              }
            : {
                root: { position: { x: 20, y: 10, z: 20 } },
                triggerFireRecoil: vi.fn(),
                triggerHitFlash: vi.fn(),
              },
        collectLivePositions: () => new Map<string, Vec3>(),
      } as unknown as ShotPlaybackServices["rigSync"],
      spawnWorldPopup: vi.fn(),
      flushPendingCarves: vi.fn(),
      applyBoreSlices: vi.fn(),
      flushDirtyShoreline: vi.fn(),
      syncLocalPosAfterHit: vi.fn(),
      dispatchDeferredEvent: vi.fn(),
      onCombatCallout: calloutSpy,
      onImpactRumble: rumbleSpy,
    };

    const controller = new ShotPlaybackController(mockServices);
    const state = {
      phase: "RESOLVING",
      mode: "ffa",
      waterLevel: 1.5,
      critters: [
        makeCritter({ id: "p1", name: "Mole" }),
        makeCritter({ id: "p2", name: "Rat", color: "#ef4444" }),
        makeCritter({ id: "p3", name: "Badger" }),
      ],
    } as unknown as MatchState;

    const sim: ShotSimulationResult = {
      path: [
        { x: 20, y: 11, z: 20 },
        { x: 25, y: 14, z: 25 },
        { x: 30, y: 10, z: 30 },
      ],
      durationSec: 0.4,
      carveOps: [],
      impacts: [
        {
          time: 0.4,
          position: { x: 30, y: 10, z: 30 },
          carveOp: null,
          baseDamage: 65,
          damageRadius: 2.2,
          knockback: 6,
        },
      ],
      hits: [
        {
          critterId: "p2",
          damage: 65,
          directHit: true,
          knockbackVelocity: { x: 2, y: 3, z: 0 },
          newHp: 0,
          knockedOut: true,
          drowned: false,
          newPosition: { x: 30, y: 10, z: 30 },
        },
      ],
    };

    controller.beginShot({
      shooterId: "p1",
      gadgetId: "gale_mortar",
      simulation: sim,
      matchState: state,
      hasBatchRoundEnd: false,
    });

    expect(muzzleFlashSpy).toHaveBeenCalledTimes(1);
    expect(flightStartSpy).toHaveBeenCalledTimes(1);
    expect(controller.isHitStopActive()).toBe(false);
    expect(controller.getHitStopScale()).toBe(1.0);

    // Mid-flight streams live velocity to flight audio
    controller.advance(0.15, 0.15, state);
    expect(flightUpdateSpy).toHaveBeenCalled();

    // Reach impact -> triggers KO hitstop, micro-slowmo, KO burst VFX, combat callout, rumble, and stops flight audio
    controller.advance(0.3, 0.3, state);
    expect(controller.isHitStopActive()).toBe(true);
    expect(controller.getHitStopScale()).toBe(0);
    expect(flightStopSpy).toHaveBeenCalledTimes(1);
    expect(hitBurstSpy).toHaveBeenCalledTimes(1);
    expect(koBurstSpy).toHaveBeenCalledTimes(1);
    expect(calloutSpy).toHaveBeenCalledWith(
      "KNOCKOUT!",
      expect.stringContaining("Mole"),
      "ko",
    );
    expect(chipcam.isMicroSlowMoActive()).toBe(true);
    expect(chipcam.isActive()).toBe(false);
    expect(rumbleSpy).toHaveBeenCalled();

    // Stepping raw time drains hitstop cleanly back to 1.0
    controller.advance(0.1, 0.1, state);
    expect(controller.isHitStopActive()).toBe(false);
    expect(controller.getHitStopScale()).toBe(1.0);
  });

  it("tabletopAim skips enemy ray-snap for vine_grapple, TrajectoryPreview renders dual-layer high-contrast arc + apex + cursor reticle with clean disposal, and grapple scales with distance", () => {
    const world = new SdfWorld(77, "emerald_spire", "duel");
    const critters = [
      makeCritter({ id: "me", position: { x: 16, y: 10, z: 16 } }),
      makeCritter({ id: "rival", position: { x: 30, y: 10, z: 30 } }),
    ];
    const pod: EvoPodState = {
      id: "pod-1",
      position: { x: 30, y: 10.5, z: 30 },
      collected: false,
      spawnedAtTurn: 1,
      parachuting: false,
    };

    // With vine_grapple equipped, hovering near a rival & Evo Pod MUST snap to the Evo Pod / terrain, NOT the enemy!
    const grappleTarget = resolveTabletopCursorTarget({
      world,
      rayOrigin: { x: 30, y: 30, z: 30 },
      rayDir: { x: 0, y: -1, z: 0 },
      fallbackPlaneY: 1.8,
      critters,
      localPlayerId: "me",
      selectedGadget: "vine_grapple",
      evoPods: [pod],
      localOrigin: { x: 16, y: 10.6, z: 16 },
      grappleReach: 25,
    });
    expect(grappleTarget?.hoveredEnemyId).toBeNull();
    expect(grappleTarget?.hoveredPod).toBe(true);

    // TrajectoryPreview high-contrast dual-layer dots, apex ring, cursor reticle, and zero BoxGeometry
    const preview = new TrajectoryPreview();
    const spawn = world.findSpawnPoints(2)[0] ?? { x: 18, y: 10, z: 18 };
    const origin: Vec3 = { x: spawn.x, y: spawn.y + 0.6, z: spawn.z };
    const toCenterX = world.centerX - spawn.x;
    const toCenterZ = world.centerZ - spawn.z;
    const toCenterLen = Math.hypot(toCenterX, toCenterZ) || 1;
    const dir: Vec3 = {
      x: (toCenterX / toCenterLen) * 0.55,
      y: 0.835,
      z: (toCenterZ / toCenterLen) * 0.55,
    };

    // Idle with cursorTarget shows 3D cursor hover reticle & hides apex/landing rings
    preview.update(
      world,
      {
        gadgetId: "gale_mortar",
        origin,
        direction: dir,
        power: 0.58,
        charging: false,
        elapsedSec: 0.4,
      },
      { x: 1.0, y: 0, z: 0 },
      false,
      true,
      null,
      [],
      "me",
      1.0,
      1.0,
      { point: { x: 30, y: 10, z: 30 }, kind: "enemy", critterId: "rival" },
    );
    const cursorReticle = preview.group.getObjectByName("trajectory_cursor_reticle");
    const dotHalos = preview.group.getObjectByName("trajectory_arc_dot_halos");
    const apexRing = preview.group.getObjectByName("trajectory_apex_ring");
    expect(cursorReticle?.visible).toBe(true);
    expect(apexRing?.visible).toBe(false);
    expect(dotHalos).toBeInstanceOf(THREE.InstancedMesh);
    if (dotHalos instanceof THREE.InstancedMesh) {
      expect(dotHalos.count).toBeGreaterThan(0);
    }

    // Charging hides cursor reticle and shows apex ring + blast contrast ring + per-instance colors
    preview.update(
      world,
      {
        gadgetId: "gale_mortar",
        origin,
        direction: dir,
        power: 0.85,
        charging: true,
        elapsedSec: 0.7,
      },
      { x: 1.0, y: 0, z: 0 },
      false,
      true,
      null,
      [],
      "me",
      1.0,
      1.0,
      { point: { x: 30, y: 10, z: 30 }, kind: "enemy" },
    );
    expect(cursorReticle?.visible).toBe(false);
    expect(apexRing?.visible).toBe(true);
    const blastContrast = preview.group.getObjectByName(
      "trajectory_blast_contrast_ring",
    );
    expect(blastContrast?.visible).toBe(true);
    const arcDots = preview.group.getObjectByName("trajectory_arc_dots");
    if (arcDots instanceof THREE.InstancedMesh) {
      expect(arcDots.instanceColor).not.toBeNull();
    }

    // Every geometry/material disposes cleanly and contains zero BoxGeometry
    const geoSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    preview.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
        if (obj instanceof THREE.Mesh) {
          expect(obj.geometry).not.toBeInstanceOf(THREE.BoxGeometry);
        }
        geoSpies.push(vi.spyOn(obj.geometry, "dispose"));
      }
    });
    preview.dispose();
    for (const spy of geoSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }

    // Distance-scaled grapple animation with taut latch pause & one-shot justArrived
    const shortGrapple = createScaledGrappleAnimState(
      { x: 10, y: 10, z: 10 },
      { x: 13, y: 10, z: 10 },
    );
    const longGrapple = createScaledGrappleAnimState(
      { x: 10, y: 10, z: 10 },
      { x: 28, y: 14, z: 10 },
    );
    expect(shortGrapple.pullDurationSec).toBeLessThan(longGrapple.pullDurationSec);
    expect(shortGrapple.latchHoldSec).toBeCloseTo(GRAPPLE_LATCH_HOLD_SEC, 4);

    // Step across launch into taut-latch pause: critter stays at origin until hold finishes
    const atLatch = stepGrappleAnim(
      shortGrapple,
      shortGrapple.launchDurationSec + 0.01,
    );
    expect(atLatch.justLatched).toBe(true);
    expect(atLatch.critterPos).toEqual({ x: 10, y: 10, z: 10 });
    expect(atLatch.justArrived).toBe(false);

    // Complete pull: justArrived fires exactly once
    const done1 = stepGrappleAnim(shortGrapple, 1.0);
    expect(done1.phase).toBe("done");
    expect(done1.justArrived).toBe(true);
    expect(done1.arrivalIntensity).toBeGreaterThanOrEqual(0.45);
    const done2 = stepGrappleAnim(shortGrapple, 0.1);
    expect(done2.justArrived).toBe(false);
  });

  it("LocalMovementController slides along walls, emits stride footsteps & landing callbacks, and supports variable jump height", () => {
    const config: MatchConfig = {
      matchId: "move-feel-1",
      roomCode: "MOVE",
      seed: 42,
      theme: "emerald_spire",
      mode: "ffa",
      mapScale: "duel",
      maxRounds: 1,
      players: [
        { id: "p1", name: "Mole", species: "mole" },
        { id: "p2", name: "Rat", species: "norway_rat", isBot: true },
      ],
    };
    const engine = new MatchEngine(config);
    const state = engine.getSnapshot();
    const p1 = state.critters[0];
    expect(p1).toBeDefined();
    if (!p1) return;
    const stats = computeCritterStats(p1.species, p1.equipped);

    const footsteps: Vec3[] = [];
    const landings: number[] = [];
    const hooks: LocalMovementHooks = {
      onSendMove: () => {},
      onSpawnSplash: () => {},
      onPlaySplash: () => {},
      onPlayJump: () => {},
      onPlayBackflip: () => {},
      onTriggerBackflipAnim: () => {},
      onTriggerLandingSquash: () => {},
      onShowToast: () => {},
      onFootstep: (pos) => footsteps.push(pos),
      onLanding: (_pos, speed) => landings.push(speed),
    };

    const move = new LocalMovementController();
    move.syncFromSnapshot(p1, state, true, false, false);

    // Walk forward several frames toward island center -> stride footsteps fire
    const toCenterYaw = Math.atan2(
      engine.world.centerX - move.pos.x,
      engine.world.centerZ - move.pos.z,
    );
    for (let i = 0; i < 18; i++) {
      move.step(
        0.04,
        i * 40,
        engine.world,
        p1,
        stats,
        state,
        1,
        0,
        false,
        false,
        false,
        toCenterYaw,
        0.2,
        hooks,
        toCenterYaw,
      );
    }
    expect(footsteps.length).toBeGreaterThanOrEqual(1);

    // Variable jump height: full-hold jump reaches higher apex than early-release short-hop
    const fullJump = new LocalMovementController();
    fullJump.syncFromSnapshot(p1, state, true, false, false);
    const shortJump = new LocalMovementController();
    shortJump.syncFromSnapshot(p1, state, true, false, false);

    let fullMaxY = fullJump.pos.y;
    let shortMaxY = shortJump.pos.y;
    for (let i = 0; i < 40; i++) {
      fullJump.step(
        0.03,
        i * 30,
        engine.world,
        p1,
        stats,
        state,
        0,
        0,
        i === 0,
        false,
        true,
        0,
        0,
        hooks,
      );
      shortJump.step(
        0.03,
        i * 30,
        engine.world,
        p1,
        stats,
        state,
        0,
        0,
        i === 0,
        false,
        false,
        0,
        0,
        hooks,
      );
      if (fullJump.pos.y > fullMaxY) fullMaxY = fullJump.pos.y;
      if (shortJump.pos.y > shortMaxY) shortMaxY = shortJump.pos.y;
    }
    expect(fullMaxY).toBeGreaterThan(shortMaxY + 0.18);
    expect(landings.length).toBeGreaterThanOrEqual(1);
  });

  it("InputController supports peak dwell + onChargeTurnaround + turn-start LMB buffer, GamepadController adds curve/rumble/X/Overview, and TutorialCoach fixes Gale Scatter copy & hover dwell", () => {
    const canvasBus = new FakeEventBus();
    const windowBus = new FakeEventBus();
    const docBus = new FakeEventBus();
    const turnarounds: boolean[] = [];

    const canvas: InputCanvasTarget = {
      addEventListener: (t, l) => canvasBus.addEventListener(t, l),
      removeEventListener: (t, l) => canvasBus.removeEventListener(t, l),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    };
    const globalTarget: InputGlobalTarget = {
      addEventListener: (t, l) => windowBus.addEventListener(t, l),
      removeEventListener: (t, l) => windowBus.removeEventListener(t, l),
    };
    const docTarget: InputDocumentTarget = {
      addEventListener: (t, l) => docBus.addEventListener(t, l),
      removeEventListener: (t, l) => docBus.removeEventListener(t, l),
    };

    const controller = new InputController(
      canvas,
      {
        onFire: () => {},
        onUtility: () => {},
        onRetreatBurrow: () => {},
        onDroneNudge: () => {},
        onSelectGadgetIndex: () => {},
        onToggleOverviewZoom: () => {},
        onChargeTurnaround: (isHighPeak) => turnarounds.push(isHighPeak),
      },
      undefined,
      globalTarget,
      docTarget,
    );

    // 1. Turn-start LMB buffer: holding LMB 50ms before canFire flips true automatically begins charge!
    controller.setCanAct(false, false, false);
    canvasBus.dispatch(
      "mousedown",
      { button: 0, clientX: 400, clientY: 300 } as unknown as Event,
    );
    controller.update(0.05);
    expect(controller.isCharging()).toBe(false);
    controller.setCanAct(true, true, false);
    const bufferedSnap = controller.update(0.02);
    expect(bufferedSnap.charging).toBe(true);

    // 2. Peak dwell holds briefly at MAX_AIM_POWER and fires onChargeTurnaround(true)
    const timeToPeak = (MAX_AIM_POWER - MIN_AIM_POWER) / CHARGE_SWEEP_RATE;
    let remaining = timeToPeak + 0.01;
    while (remaining > 0) {
      const step = Math.min(0.2, remaining);
      controller.update(step);
      remaining -= step;
    }
    expect(turnarounds).toEqual([true]);
    // Still dwelling at MAX_AIM_POWER within CHARGE_PEAK_DWELL_SEC
    const duringDwell = controller.update(CHARGE_PEAK_DWELL_SEC * 0.4);
    expect(duringDwell.chargePower).toBeCloseTo(MAX_AIM_POWER, 4);
    // After dwell expires, descends cleanly below MAX_AIM_POWER
    const afterDwell = controller.update(CHARGE_PEAK_DWELL_SEC + 0.1);
    expect(afterDwell.chargePower).toBeLessThan(MAX_AIM_POWER);
    expect(afterDwell.distanceAdjustDir).toBe(-1);
    controller.dispose();

    // 3. GamepadController precision curve, triggerRumble, BTN_X & Overview Zoom
    const lowTilt = applyAimResponseCurve(0.25, 0);
    const fullTilt = applyAimResponseCurve(1.0, 0);
    expect(lowTilt.x).toBeLessThan(0.15);
    expect(fullTilt.x).toBeCloseTo(1.0, 4);

    const playEffect = vi.fn();
    const makePad = (pressed: number[]): GamepadLike => {
      const buttons: GamepadButtonLike[] = Array.from({ length: 16 }, (_, idx) => ({
        pressed: pressed.includes(idx),
        value: pressed.includes(idx) ? 1 : 0,
      }));
      return {
        connected: true,
        axes: [0, 0, 0, 0],
        buttons,
        vibrationActuator: { playEffect },
      };
    };
    let activePad: GamepadLike | null = makePad([2, 8]);
    const gp = new GamepadController(() => (activePad ? [activePad] : []));
    const gpFrame = gp.poll(0.016, false);
    expect(gpFrame.cycleRivalPressed).toBe(true);
    expect(gpFrame.toggleOverviewZoomPressed).toBe(true);

    gp.triggerRumble(0.7, 0.4, 150);
    expect(playEffect).toHaveBeenCalledWith("dual-rumble", {
      startDelay: 0,
      duration: 150,
      strongMagnitude: 0.7,
      weakMagnitude: 0.4,
    });
    activePad = null;
    expect(() => gp.triggerRumble(0.8, 0.5, 100)).not.toThrow();

    // 4. TutorialCoach Gale Scatter copy & hover dwell debounce
    const scatterCue = getCompactWeaponCue({
      gadgetId: "quake_club",
      cameraMode: "tabletop",
      arcMode: "direct",
      windSpeed: 0,
      windDrift: null,
      aimTargetLocked: false,
      aimLandsInWater: false,
      dronePingActive: false,
      seekerHomingLocked: false,
      anyRivalGuarded: false,
      isMyTurn: true,
      phase: "ACTIVE",
    });
    expect(scatterCue.headline).toContain("≤ 6m");
    expect(scatterCue.headline).not.toContain("≤ 5m");

    const store = new TutorialStore(null);
    // 1-frame accidental sweep does not skip Step 1
    expect(store.recordHoverAimRival(0.05, true)).toBe(false);
    expect(store.getActiveStep()?.id).toBe("aim_rival");
    // Leaving resets dwell
    expect(store.recordHoverAimRival(0.05, false)).toBe(false);
    // Deliberate 0.25s hover advances to Step 2
    expect(store.recordHoverAimRival(0.15, true)).toBe(false);
    expect(store.recordHoverAimRival(0.12, true)).toBe(true);
    expect(store.getActiveStep()?.id).toBe("try_lob");
  });
});
