import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  MatchEngine,
  SdfWorld,
  computeCritterStats,
  type MatchState,
  type Vec3,
} from "@critter/shared";
import { LocalMovementController, findLocalGroundY, findDropShadowGroundY } from "../src/game/localMovementController.js";
import { InputController, SWEET_SPOT_MAX_POWER, SWEET_SPOT_MIN_POWER } from "../src/game/inputController.js";
import { computeInitialTurnYaw } from "../src/game/combatActionController.js";
import { buildDailySiegePuzzle, evaluateDailyPuzzleMedal } from "../src/game/dailySiegePuzzle.js";
import { resolveTabletopCursorTarget } from "../src/game/tabletopAim.js";
import { projectDroneMarkers, resolveDronePingTarget } from "../src/game/droneProjection.js";
import { sampleSpeciesSkillPreviewPoints } from "../src/game/trajectoryPreview.js";
import { ProgressionStore, calculateEssenceReward } from "../src/profile/progression.js";
import { CritterRigSync } from "../src/scene/critterRigSync.js";
import type { CritterRig } from "../scene/critterMesh.js";
import { ShotPlaybackController } from "../src/game/shotPlaybackController.js";
import { MatchEventDispatcher } from "../src/game/matchEventDispatcher.js";
import { GameClient } from "../src/net/gameClient.js";
import { decodeReplayFromUrlHash, encodeReplayToUrlHash, ReplayPlaybackController } from "../src/game/replaySystem.js";

function createFakeCanvas() {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  return {
    addEventListener: (t: string, cb: EventListenerOrEventListenerObject) => {
      let s = listeners.get(t);
      if (!s) {
        s = new Set();
        listeners.set(t, s);
      }
      s.add(cb);
    },
    removeEventListener: (t: string, cb: EventListenerOrEventListenerObject) => {
      listeners.get(t)?.delete(cb);
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
  };
}

function createFakeGlobalTarget() {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  return {
    addEventListener: (t: string, cb: EventListenerOrEventListenerObject) => {
      let s = listeners.get(t);
      if (!s) {
        s = new Set();
        listeners.set(t, s);
      }
      s.add(cb);
    },
    removeEventListener: (t: string, cb: EventListenerOrEventListenerObject) => {
      listeners.get(t)?.delete(cb);
    },
    emit: (t: string, ev: unknown) => {
      for (const cb of listeners.get(t) ?? []) {
        if (typeof cb === "function") cb(ev as Event);
        else cb.handleEvent(ev as Event);
      }
    },
  };
}

describe("Pod A — Client Gameplay Feel, Targeting, Progression & Replay", () => {
  it("runs LocalMovementController fixed 1/60s accumulator with <0.02m drift across 30/60/120 Hz + zero NaN/Inf + smooth reconciliation", () => {
    const engine = new MatchEngine({
      seed: 123,
      theme: "emerald_spire",
      mode: "ffa",
      players: [
        { id: "p1", name: "P1", species: "glider_squirrel" },
        { id: "p2", name: "P2", species: "mole" },
      ],
    });
    const snap = engine.getSnapshot();
    const p1 = snap.critters[0];
    if (!p1) throw new Error("Missing p1");
    const stats = computeCritterStats(p1.species, p1.equipped);

    const simulateAtHz = (hz: number): Vec3 => {
      const ctrl = new LocalMovementController();
      ctrl.snapTo(p1.position, true, 100);
      const hooks = {
        onSendMove: () => undefined,
        onSpawnSplash: () => undefined,
        onPlaySplash: () => undefined,
        onPlayJump: () => undefined,
        onPlayBackflip: () => undefined,
        onTriggerBackflipAnim: () => undefined,
        onTriggerLandingSquash: () => undefined,
        onShowToast: () => undefined,
      };
      const dt = 1 / hz;
      for (let i = 0; i < hz; i++) {
        // Use [0.3s, 0.7s) half-open interval so jump & glide boundaries land on identical 1/60s ticks across 30/60/120 Hz
        const jump = i === Math.round(hz * 0.3);
        const glide = i >= Math.round(hz * 0.3) && i < Math.round(hz * 0.7);
        ctrl.step(
          dt,
          i * dt * 1000,
          engine.world,
          p1,
          stats,
          snap,
          1,
          0.35,
          jump,
          false,
          glide,
          0.6,
          0.1,
          hooks,
        );
      }
      expect(Number.isFinite(ctrl.pos.x)).toBe(true);
      expect(Number.isFinite(ctrl.pos.y)).toBe(true);
      expect(Number.isFinite(ctrl.pos.z)).toBe(true);
      return { x: ctrl.pos.x, y: ctrl.pos.y, z: ctrl.pos.z };
    };

    const p30 = simulateAtHz(30);
    const p60 = simulateAtHz(60);
    const p120 = simulateAtHz(120);
    expect(Math.hypot(p30.x - p60.x, p30.y - p60.y, p30.z - p60.z)).toBeLessThan(0.02);
    expect(Math.hypot(p120.x - p60.x, p120.y - p60.y, p120.z - p60.z)).toBeLessThan(0.02);

    // Reconciliation: moderate drift (3.5m) uses smooth syncErrorOffset rather than 1-frame visual snap
    const ctrl = new LocalMovementController();
    ctrl.snapTo(p1.position, true, 100);
    ctrl.turnKey = `${snap.round}:${snap.turnNumber}:${snap.phase}`;
    const shifted: MatchState = {
      ...snap,
      critters: snap.critters.map((c, idx) =>
        idx === 0 ? { ...c, position: { x: c.position.x + 3.5, y: c.position.y, z: c.position.z } } : c,
      ),
    };
    const shiftedCritter = shifted.critters[0];
    if (!shiftedCritter) throw new Error("Missing shifted critter");
    ctrl.syncFromSnapshot(shiftedCritter, shifted, true, false, false);
    expect(Math.abs(ctrl.syncErrorOffset.x)).toBeGreaterThan(2.5);

    // Walkable watchtower & bridge ground sampling + geyser launch parity
    const wt = snap.watchtowers?.[0];
    if (wt) {
      expect(
        findLocalGroundY(engine.world, wt.position.x, wt.position.z, wt.position.y + 5.5, snap.bridges, snap.watchtowers),
      ).toBeCloseTo(wt.position.y + 5.5, 2);
      expect(
        findDropShadowGroundY(engine.world, wt.position.x, wt.position.z, wt.position.y + 5.8, snap.waterLevel, snap.bridges, snap.watchtowers),
      ).toBeCloseTo(wt.position.y + 5.5, 2);
    }
    ctrl.launchGeyser(false);
    // sqrt(2 * GRAVITY(18) * GEYSER_LAUNCH_HEIGHT(9)) = 18.0 m/s
    expect(ctrl.vel.y).toBeCloseTo(18, 2);
    ctrl.launchGeyser(true);
    expect(ctrl.vel.y).toBeGreaterThan(20);
  });

  it("animates CritterRigSync knockbackPath tumble arcs, suppresses bossHit whiff in ShotPlaybackController, and dispatches BOSS_STRIKE_RESOLVED", () => {
    const sync = new CritterRigSync();
    const root = new THREE.Group();
    const fakeRig = {
      root,
      species: "mole",
      setHp: vi.fn(),
      applyMutations: vi.fn(),
      updateDropShadow: vi.fn(),
      updateAnimation: vi.fn(),
      setNameplateVisible: vi.fn(),
      isVisuallyActive: () => true,
      setEquippedGadget: vi.fn(),
      setChargeGlow: vi.fn(),
      setChargeState: vi.fn(),
      triggerHitFlash: vi.fn(),
      triggerFireRecoil: vi.fn(),
      dispose: vi.fn(),
    } as unknown as CritterRig;
    sync.setRig("p2", fakeRig);

    const bounced = vi.fn();
    const landed = vi.fn();
    sync.startKnockbackArc(
      "p2",
      [
        { x: 10, y: 10, z: 10 },
        { x: 12, y: 14, z: 10 },
        { x: 14, y: 12, z: 10 },
        { x: 16, y: 8, z: 10 },
        { x: 18, y: 4, z: 10 },
        { x: 20, y: 1.5, z: 10 },
      ],
      0.5,
      { bounced: true, drowned: true, onBounce: bounced, onLanding: landed },
    );
    expect(sync.hasActiveKnockbackArc("p2")).toBe(true);

    const world = new SdfWorld(42, "emerald_spire", "duel");
    const engine = new MatchEngine({
      seed: 42,
      theme: "emerald_spire",
      mode: "ffa",
      players: [
        { id: "p1", name: "P1", species: "mole" },
        { id: "p2", name: "P2", species: "badger" },
      ],
    });
    const state = engine.getSnapshot();
    const outLive = new Map<string, Vec3>();
    for (let f = 0; f < 10; f++) {
      sync.updateFrame({
        dtSec: 0.08,
        state,
        world,
        worldKey: "42:emerald_spire",
        appliedCarveCount: 0,
        localId: "p1",
        canMove: false,
        effectiveCamMode: "follow",
        shotPlayback: null,
        activeGlidePositions: new Map(),
        localPos: new THREE.Vector3(10, 10, 10),
        localVelY: 0,
        localMoveStamina: 100,
        moveForward: 0,
        moveRight: 0,
        moveYaw: 0,
        movePitch: 0,
        aimPower: 0.5,
        chargePower: 0,
        charging: false,
        distanceAdjustDir: 0,
        selectedGadget: "gale_mortar",
        gadgetColor: 0x38bdf8,
        outLivePositions: outLive,
        outDroneBeacons: [],
      });
    }
    expect(bounced).toHaveBeenCalledTimes(1);
    expect(landed).toHaveBeenCalledTimes(1);
    expect(sync.hasActiveKnockbackArc("p2")).toBe(false);

    // ShotPlaybackController bossHit feedback & whiff suppression
    const spawnWorldPopup = vi.fn();
    const playSadTrombone = vi.fn();
    const triggerHitmarker = vi.fn();
    const onBossHitFlash = vi.fn();
    const playback = new ShotPlaybackController({
      getWorld: () => world,
      getLocalPlayerId: () => "p1",
      getAimPower: () => 0.7,
      getDronePing: () => null,
      getGadgetColor: () => 0xffaa00,
      vfx: {
        clearScatterBomblets: vi.fn(),
        spawnExplosion: vi.fn(),
        setProjectileVisual: vi.fn(),
      } as never,
      audio: {
        playLaunch: vi.fn(),
        playExplosion: vi.fn(),
        playHitConfirm: vi.fn(),
        playSadTrombone,
        playAirhorn: vi.fn(),
        playStinger: vi.fn(),
      } as never,
      announcer: { announce: vi.fn() } as never,
      cameraRig: {
        setShotCamActive: vi.fn(),
        triggerShake: vi.fn(),
        triggerFovKick: vi.fn(),
      } as never,
      hud: {
        triggerHitmarker,
        showToast: vi.fn(),
        pushCombatFeed: vi.fn(),
        setChipcamActive: vi.fn(),
      } as never,
      chipcam: { triggerSlowMo: vi.fn() } as never,
      rigSync: sync,
      spawnWorldPopup,
      flushPendingCarves: vi.fn(),
      applyBoreSlices: vi.fn(),
      flushDirtyShoreline: vi.fn(),
      syncLocalPosAfterHit: vi.fn(),
      dispatchDeferredEvent: vi.fn(),
      onBossHitFlash,
    });
    playback.beginShot({
      shooterId: "p1",
      gadgetId: "gale_mortar",
      simulation: {
        path: [
          { x: 10, y: 10, z: 10 },
          { x: 25, y: 12, z: 25 },
        ],
        durationSec: 0.25,
        impacts: [
          {
            time: 0.25,
            position: { x: 25, y: 12, z: 25 },
            carveOp: null,
            damageRadius: 3.5,
            baseDamage: 44,
            knockback: 10,
          },
        ],
        carveOps: [],
        hits: [],
        bossHit: {
          damage: 55,
          crit: true,
          part: "turret_left",
          hitPoint: { x: 25, y: 12, z: 25 },
          turretBroken: "left",
        },
      },
      matchState: state,
      hasBatchRoundEnd: false,
    });
    for (let i = 0; i < 20; i++) {
      playback.advance(0.1, 0.1, state);
    }
    expect(playSadTrombone).not.toHaveBeenCalled();
    expect(onBossHitFlash).toHaveBeenCalledTimes(1);
    expect(triggerHitmarker).toHaveBeenCalled();
    expect(
      spawnWorldPopup.mock.calls.some((args) => String(args[1]).includes("TURRET CRIT!")),
    ).toBe(true);

    // MatchEventDispatcher BOSS_STRIKE_RESOLVED & WATCHTOWER_COLLAPSED
    const onWatchtowerCollapsed = vi.fn();
    const onBossStrikeResolved = vi.fn();
    const dispatcher = new MatchEventDispatcher({
      getMatchState: () => state,
      setMatchState: vi.fn(),
      getWorld: () => world,
      getLocalPlayerId: () => "p1",
      getLastTurnPhase: () => "ACTIVE",
      setLastTurnPhase: vi.fn(),
      getLastActivePlayerId: () => "p1",
      setLastActivePlayerId: vi.fn(),
      getLastActivePlayerName: () => "P1",
      setLastActivePlayerName: vi.fn(),
      getShotFiredThisActiveTurn: () => false,
      setShotFiredThisActiveTurn: vi.fn(),
      setSelectedGadget: vi.fn(),
      syncInputGameplayActive: vi.fn(),
      spawnWorldPopup,
      grappleGlides: new Map(),
      movement: new LocalMovementController(),
      shotController: playback,
      rigSync: sync,
      vfx: {
        spawnExplosion: vi.fn(),
      } as never,
      audio: {
        playLaunch: vi.fn(),
        playExplosion: vi.fn(),
      } as never,
      announcer: { announce: vi.fn() } as never,
      cameraRig: { triggerShake: vi.fn() } as never,
      hud: {
        showToast: vi.fn(),
        pushCombatFeed: vi.fn(),
      } as never,
      input: {} as never,
      onWatchtowerCollapsed,
      onBossStrikeResolved,
    });
    dispatcher.dispatchBatch([
      {
        type: "WATCHTOWER_COLLAPSED",
        watchtowerId: "wt-1",
        position: { x: 20, y: 15, z: 20 },
        droppedCritterIds: ["p2"],
        triggeredBy: "p1",
      },
      {
        type: "BOSS_STRIKE_RESOLVED",
        bossId: "ironback_boss",
        phase: 1,
        strikes: [
          {
            zoneId: "zone-1",
            kind: "mortar_barrage",
            originPart: "turret_left",
            origin: { x: 30, y: 16, z: 30 },
            target: { x: 18, y: 10, z: 18 },
            path: [
              { x: 30, y: 16, z: 30 },
              { x: 24, y: 24, z: 24 },
              { x: 18, y: 10, z: 18 },
            ],
            damage: 32,
            radius: 3.6,
            carveOp: null,
            hitCritterIds: ["p1"],
          },
        ],
      },
    ]);
    expect(onWatchtowerCollapsed).toHaveBeenCalledTimes(1);
    expect(onBossStrikeResolved).toHaveBeenCalledTimes(1);
  });

  it("covers Boss targeting, Sweet-Spot [0.82, 0.90], Signature Skill preview, Daily Puzzle medals, Progression & Replay v3", () => {
    const gauntlet = new MatchEngine({
      seed: 999,
      theme: "canyon_arch",
      mode: "gauntlet",
      gauntletStage: 4,
      players: [{ id: "h1", name: "Hero1", species: "mole" }],
    });
    const gState = gauntlet.getSnapshot();
    const h1 = gState.critters[0];
    const boss = gState.boss;
    if (!h1 || !boss) throw new Error("Missing h1 or boss");

    // 1. combatActionController initial turn yaw faces Boss
    const yawToBoss = computeInitialTurnYaw(gauntlet.world, gState, h1);
    const expectedYaw = Math.atan2(
      boss.position.x - h1.position.x,
      boss.position.z - h1.position.z,
    );
    expect(yawToBoss).toBeCloseTo(expectedYaw, 4);

    // 2. tabletopAim snaps onto Boss carapace & turrets
    const aimRes = resolveTabletopCursorTarget({
      world: gauntlet.world,
      rayOrigin: { x: boss.position.x, y: boss.position.y + 20, z: boss.position.z },
      rayDir: { x: 0, y: -1, z: 0 },
      fallbackPlaneY: 1.5,
      critters: gState.critters,
      localPlayerId: h1.id,
      selectedGadget: "gale_mortar",
      boss,
    });
    expect(aimRes?.hoveredBoss).toBe(true);

    // 3. droneProjection includes Boss markers and GPS locks Boss
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 300);
    cam.position.set(boss.position.x, boss.position.y + 25, boss.position.z + 25);
    cam.lookAt(boss.position.x, boss.position.y, boss.position.z);
    cam.updateMatrixWorld();
    const markers = projectDroneMarkers(
      gState.critters,
      h1.id,
      h1.id,
      cam,
      1280,
      720,
      undefined,
      boss,
    );
    expect(markers.some((m) => m.isBoss)).toBe(true);
    const ping = resolveDronePingTarget(
      null,
      { x: boss.position.x, y: boss.position.y + 20, z: boss.position.z },
      { x: 0, y: -1, z: 0 },
      gState.critters,
      h1.id,
      undefined,
      "gauntlet",
      boss,
    );
    expect(ping?.lockedCritterId).toContain("boss");

    // 4. Signature skill preview helper
    const skillPreview = sampleSpeciesSkillPreviewPoints(gauntlet.world, {
      skillId: "quill_volley",
      origin: { x: h1.position.x, y: h1.position.y + 0.6, z: h1.position.z },
      direction: { x: 1, y: 0.1, z: 0 },
      species: "hedgehog",
      equipped: {},
    });
    expect(skillPreview.path.length).toBeGreaterThan(1);

    // 5. Sweet-Spot [0.82, 0.90]
    const fired: Array<{ power: number; perfect?: boolean }> = [];
    const globalTarget = createFakeGlobalTarget();
    const input = new InputController(
      createFakeCanvas(),
      {
        onFire: (power, perfect) => fired.push({ power, perfect }),
        onUtility: () => undefined,
        onRetreatBurrow: () => undefined,
        onDroneNudge: () => undefined,
        onSelectGadgetIndex: () => undefined,
        onToggleOverviewZoom: () => undefined,
      },
      undefined,
      globalTarget,
      null,
    );
    input.setGameplayActive(true);
    input.setCanAct(true, true, false);
    input.startUiFireCharge();
    // Advance sweep in realistic frame steps (<0.25s clamp) from 0.15 into [0.82, 0.90] (~0.86 at 0.38/sec -> 1.87s)
    let sample = input.update(0.187);
    for (let k = 1; k < 10; k++) {
      sample = input.update(0.187);
    }
    expect(sample.chargePower).toBeGreaterThanOrEqual(SWEET_SPOT_MIN_POWER);
    expect(sample.chargePower).toBeLessThanOrEqual(SWEET_SPOT_MAX_POWER);
    expect(sample.inSweetSpot).toBe(true);
    input.releaseUiFireCharge();
    expect(fired[0]?.perfect).toBe(true);
    input.dispose();

    // 6. Daily Puzzle fixed wind & Gold medal payout
    const puzzle = buildDailySiegePuzzle("2026-12-22", "Ace");
    expect(puzzle.matchConfig.fixedWind).toEqual(puzzle.fixedWind);
    expect(puzzle.puzzleLoadout.length).toBeGreaterThanOrEqual(4);
    expect(evaluateDailyPuzzleMedal(true, puzzle.turnParGold, puzzle).medal).toBe("gold");
    expect(evaluateDailyPuzzleMedal(true, puzzle.turnParSilver, puzzle).medal).toBe("silver");

    // 7. Progression Gauntlet & Daily Gold achievements + Essence payouts
    const store = new ProgressionStore();
    expect(
      calculateEssenceReward({
        finished: true,
        kos: 2,
        evoPodsCollected: 1,
        won: true,
        gauntletStagesCleared: 4,
        gauntletCleared: true,
        bossDefeated: true,
        dailyMedal: "gold",
      }),
    ).toBeGreaterThan(200);
    const rewardRes = store.awardMatchEssence({
      finished: true,
      kos: 2,
      evoPodsCollected: 1,
      won: true,
      gauntletStagesCleared: 4,
      gauntletCleared: true,
      bossDefeated: true,
      turretBreaks: 2,
      bridgeDrops: 1,
      towerDrops: 1,
      dailyMedal: "gold",
    });
    const unlockedIds = rewardRes.newlyUnlockedAchievements.map((a) => a.id);
    expect(unlockedIds).toEqual(
      expect.arrayContaining([
        "gauntlet_clear",
        "ironback_slayer",
        "turret_breaker",
        "bridge_drop",
        "tower_drop",
        "daily_gold",
      ]),
    );

    // 8. ReplaySystem supports gauntlet + RETREAT_BRACE + END_RETREAT + GAUNTLET_ADVANCE
    const hash = encodeReplayToUrlHash({
      v: 1,
      createdAtIso: "2026-12-22T00:00:00Z",
      config: {
        seed: 77,
        theme: "emerald_spire",
        mode: "gauntlet",
        players: [{ id: "h1", name: "Hero1", species: "mole" }],
      },
      steps: [
        { turnNumber: 1, round: 1, actorId: "h1", action: { type: "END_RETREAT" } },
        { turnNumber: 1, round: 1, actorId: "h1", action: { type: "RETREAT_BRACE" } },
        { turnNumber: 1, round: 1, actorId: "h1", action: { type: "GAUNTLET_ADVANCE" } },
      ],
    });
    const decoded = decodeReplayFromUrlHash(hash);
    expect(decoded?.config.mode).toBe("gauntlet");
    expect(decoded?.steps.map((s) => s.action.type)).toEqual([
      "END_RETREAT",
      "RETREAT_BRACE",
      "GAUNTLET_ADVANCE",
    ]);
    if (!decoded) throw new Error("Failed to decode replay");
    const player = new ReplayPlaybackController(decoded, {});
    expect(player.getState().mode).toBe("gauntlet");

    // 9. GameClient auto-retries QUICK_PLAY on legacy v2 QUICK_MATCH rejection without closing socket
    const origWs = globalThis.WebSocket;
    const sentMsgs: string[] = [];
    let onMsgHandler: ((ev: { data: string }) => void) | null = null;
    let onOpenHandler: (() => void) | null = null;
    let closedCount = 0;
    class StubWs {
      static readonly OPEN = 1;
      static readonly CONNECTING = 0;
      readyState = 1;
      addEventListener(t: string, cb: (ev: unknown) => void) {
        if (t === "open") onOpenHandler = () => cb({});
        if (t === "message") onMsgHandler = (ev: { data: string }) => cb(ev);
      }
      removeEventListener() {}
      send(s: string) {
        sentMsgs.push(s);
      }
      close() {
        closedCount += 1;
      }
    }
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = StubWs;
    try {
      const client = new GameClient({
        onLobbyUpdate: () => undefined,
        onStateSnapshot: () => undefined,
        onEngineEvents: () => undefined,
        onError: () => undefined,
      });
      client.quickMatch("V2Hero", "mole", "ffa", "wss://example.com/ws");
      onOpenHandler?.();
      expect((JSON.parse(sentMsgs[0] ?? "{}") as { type: string }).type).toBe("QUICK_MATCH");
      onMsgHandler?.({
        data: JSON.stringify({
          type: "ERROR",
          code: "INVALID_MESSAGE",
          message: 'Unsupported message "QUICK_MATCH"',
        }),
      });
      expect(closedCount).toBe(0);
      expect((JSON.parse(sentMsgs[1] ?? "{}") as { type: string }).type).toBe("QUICK_PLAY");
      client.disconnect();
    } finally {
      (globalThis as unknown as { WebSocket: unknown }).WebSocket = origWs;
    }
  });
});
