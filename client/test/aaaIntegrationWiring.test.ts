import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  MatchEngine,
  SdfWorld,
  type BossState,
  type CritterState,
  type EngineEvent,
  type MatchState,
  type Vec3,
} from "@critter/shared";
import {
  MatchEventDispatcher,
  type MatchEventStateRefs,
} from "../src/game/matchEventDispatcher.js";
import { BossRenderer } from "../src/scene/bossRenderer.js";
import { EnvironmentProps } from "../src/scene/environmentProps.js";
import { FoliageCardField } from "../src/scene/foliageCards.js";

function makeCritter(overrides: Partial<CritterState> = {}): CritterState {
  return {
    id: "p1",
    name: "Digby",
    species: "mole",
    isBot: false,
    team: "A",
    seatIndex: 0,
    connected: true,
    position: { x: 24, y: 10, z: 24 },
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0.2,
    hp: 150,
    maxHp: 150,
    moveStamina: 100,
    maxMoveDistance: 12,
    alive: true,
    evoCharge: 0,
    pendingEvoDraft: false,
    equipped: {},
    apex: null,
    coins: 50,
    loadout: ["gale_mortar", "quake_club", "vine_grapple"],
    gadgetCharges: {
      gale_mortar: null,
      quake_club: 3,
      vine_grapple: 6,
      spore_burst: 0,
      burrow_bore: 0,
      seeker_firefly: 0,
      gravity_mine: 0,
      shock_magnet: 0,
      mend_brew: 0,
      napalm_bomb: 0,
      thunder_barrage: 0,
      meteor_swarm: 0,
      singularity_rift: 0,
      acorn_nuke: 0,
    },
    overdriveGadget: null,
    speciesSkillId: "seismic_tunnel",
    speciesSkillCharges: 1,
    mendBrewPurchasedThisRound: 0,
    kills: 0,
    damageDealt: 0,
    podsCollected: 0,
    score: 0,
    droneNudgeUsedThisTurn: false,
    retreatBurrowUsedThisTurn: false,
    skyBomberDropUsedThisTurn: false,
    grappleUsedThisTurn: false,
    braced: false,
    colorIndex: 0,
    color: "#f97316",
    ...overrides,
  };
}

function makeBoss(overrides: Partial<BossState> = {}): BossState {
  return {
    id: "boss-ironback-dreadnought",
    name: "Ironback Dreadnought",
    position: { x: 34, y: 10, z: 34 },
    yaw: 0.4,
    radius: 2.8,
    hp: 420,
    maxHp: 420,
    phase: 1,
    leftTurretHp: 120,
    leftTurretMaxHp: 120,
    rightTurretHp: 120,
    rightTurretMaxHp: 120,
    vulnerable: false,
    staggeredTurns: 0,
    alive: true,
    telegraphs: [],
    ...overrides,
  };
}

function makeState(overrides: Partial<MatchState> = {}): MatchState {
  return {
    matchId: "m-aaa-wire",
    roomCode: "WIRE",
    seed: 4242,
    theme: "mountain_spine",
    mode: "gauntlet",
    mapScale: "duel",
    phase: "ACTIVE",
    round: 4,
    maxRounds: 4,
    turnNumber: 3,
    activeCritterId: "p1",
    activePlayerId: "p1",
    phaseTimerMs: 30_000,
    phaseTimeRemainingSec: 30,
    waterLevel: 1.8,
    floodTargetWaterLevel: null,
    matchEndReason: null,
    wind: { x: 2.2, y: 0, z: -0.8 },
    critters: [
      makeCritter({ id: "p1", name: "Digby", team: "A" }),
      makeCritter({
        id: "p2",
        name: "Bramble",
        species: "badger",
        team: "A",
        seatIndex: 1,
      }),
    ],
    evoPods: [],
    hazards: [],
    bridges: [],
    watchtowers: [],
    boss: makeBoss(),
    gauntlet: {
      stageIndex: 4,
      maxStages: 4,
      stageTitle: "Ironback Citadel",
      guildBanner: "Ironback Bastion",
      persistentMutations: {},
      persistentCoins: {},
      persistentLoadout: {},
      bossDefeated: false,
      runComplete: false,
    },
    pendingDrafts: [],
    carveLog: [],
    scores: { p1: 0, p2: 0 },
    teamScores: { A: 0, B: 0 },
    winnerId: null,
    winnerTeam: null,
    roundWinners: [],
    ...overrides,
  };
}

function createDispatcherHarness(initialState: MatchState) {
  let state: MatchState | null = initialState;
  const world = new SdfWorld(4242, "emerald_spire", "duel");
  let lastTurnPhase: MatchState["phase"] | null = initialState.phase;
  let lastActivePlayerId: string | null = initialState.activePlayerId;
  let lastActivePlayerName = "Digby";
  let shotFired = false;

  const mocks = {
    spawnWorldPopup: vi.fn(),
    triggerPostImpactPulse: vi.fn(),
    onVisualSoundCue: vi.fn(),
    onMicroSlowMo: vi.fn(),
    onImpactRumble: vi.fn(),
    onCombatCallout: vi.fn(),
    onTerrainCarved: vi.fn(),
    onBridgeCollapsed: vi.fn(),
    onBossAction: vi.fn(),
    onGauntletStageCleared: vi.fn(),
    onOnboardingAction: vi.fn(),
    audio: {
      playRetreatBraceLock: vi.fn(),
      playBridgeCreakAndSnap: vi.fn(),
      playBossTelegraphWarning: vi.fn(),
      playBossPhaseRoar: vi.fn(),
      playBossTurretBreak: vi.fn(),
      playStinger: vi.fn(),
      playUiClick: vi.fn(),
      playTurnStart: vi.fn(),
      playSplashBoing: vi.fn(),
      playSpeciesBark: vi.fn(),
    },
    vfx: {
      spawnRefractionShockwave: vi.fn(),
      spawnVictoryBurst: vi.fn(),
      spawnKoBurst: vi.fn(),
      spawnEvolutionBurst: vi.fn(),
      spawnExplosion: vi.fn(),
    },
    shotController: {
      playback: null,
      triggerHitStop: vi.fn(),
      beginShot: vi.fn(),
      queueDeferredEvent: vi.fn(() => false),
    },
    cameraRig: {
      triggerShake: vi.fn(),
      addShake: vi.fn(),
    },
    hud: {
      showToast: vi.fn(),
      showTurnBanner: vi.fn(),
      pushCombatFeed: vi.fn(),
      showHitmarker: vi.fn(),
      triggerDamageFlash: vi.fn(),
    },
    announcer: {
      announce: vi.fn(),
    },
    rigSync: {
      get: vi.fn(() => undefined),
      getLivePosition: vi.fn((c: CritterState) => c.position),
    },
    movement: {
      snapTo: vi.fn(),
    },
    input: {
      setSelectedGadget: vi.fn(),
    },
  };

  const refs: MatchEventStateRefs = {
    getMatchState: () => state,
    setMatchState: (next) => {
      state = next;
    },
    getWorld: () => world,
    getLocalPlayerId: () => "p1",
    getLastTurnPhase: () => lastTurnPhase,
    setLastTurnPhase: (p) => {
      lastTurnPhase = p;
    },
    getLastActivePlayerId: () => lastActivePlayerId,
    setLastActivePlayerId: (id) => {
      lastActivePlayerId = id;
    },
    getLastActivePlayerName: () => lastActivePlayerName,
    setLastActivePlayerName: (n) => {
      lastActivePlayerName = n;
    },
    getShotFiredThisActiveTurn: () => shotFired,
    setShotFiredThisActiveTurn: (f) => {
      shotFired = f;
    },
    setSelectedGadget: vi.fn(),
    syncInputGameplayActive: vi.fn(),
    spawnWorldPopup: mocks.spawnWorldPopup,
    grappleGlides: new Map(),
    movement: mocks.movement as unknown as MatchEventStateRefs["movement"],
    shotController:
      mocks.shotController as unknown as MatchEventStateRefs["shotController"],
    rigSync: mocks.rigSync as unknown as MatchEventStateRefs["rigSync"],
    vfx: mocks.vfx as unknown as MatchEventStateRefs["vfx"],
    audio: mocks.audio as unknown as MatchEventStateRefs["audio"],
    announcer: mocks.announcer as unknown as MatchEventStateRefs["announcer"],
    cameraRig: mocks.cameraRig as unknown as MatchEventStateRefs["cameraRig"],
    hud: mocks.hud as unknown as MatchEventStateRefs["hud"],
    input: mocks.input as unknown as MatchEventStateRefs["input"],
    triggerPostImpactPulse: mocks.triggerPostImpactPulse,
    onVisualSoundCue: mocks.onVisualSoundCue,
    onMicroSlowMo: mocks.onMicroSlowMo,
    onImpactRumble: mocks.onImpactRumble,
    onCombatCallout: mocks.onCombatCallout,
    onTerrainCarved: mocks.onTerrainCarved,
    onBridgeCollapsed: mocks.onBridgeCollapsed,
    onBossAction: mocks.onBossAction,
    onGauntletStageCleared: mocks.onGauntletStageCleared,
    onOnboardingAction: mocks.onOnboardingAction,
  };

  return { dispatcher: new MatchEventDispatcher(refs), mocks };
}

describe("AAA Wave-3 Integration Wiring — MatchEventDispatcher", () => {
  it("handles CRITTER_BRACED with brace lock foley, BRACED! popup, combat feed, and local onboarding advance", () => {
    const { dispatcher, mocks } = createDispatcherHarness(makeState());
    const pos: Vec3 = { x: 24, y: 10, z: 24 };

    dispatcher.dispatchBatch([
      { type: "CRITTER_BRACED", playerId: "p1", position: pos },
    ]);

    expect(mocks.audio.playRetreatBraceLock).toHaveBeenCalledWith(pos);
    expect(mocks.spawnWorldPopup).toHaveBeenCalledWith(
      { x: 24, y: 11.55, z: 24 },
      "BRACED!",
      "shield",
      "big",
    );
    expect(mocks.hud.pushCombatFeed).toHaveBeenCalledWith(
      expect.stringContaining("braced"),
      "evo",
    );
    expect(mocks.onOnboardingAction).toHaveBeenCalledWith("retreat_or_brace");

    // Remote ally bracing should NOT trigger local player's onboarding beat
    mocks.onOnboardingAction.mockClear();
    dispatcher.dispatchBatch([
      { type: "CRITTER_BRACED", playerId: "p2", position: pos },
    ]);
    expect(mocks.onOnboardingAction).not.toHaveBeenCalled();
  });

  it("handles BRIDGE_COLLAPSED with rope snap foley, 65ms hit-stop, refraction shockwave, popup, and bridge callback", () => {
    const { dispatcher, mocks } = createDispatcherHarness(makeState());
    const bridgeEvent: Extract<EngineEvent, { type: "BRIDGE_COLLAPSED" }> = {
      type: "BRIDGE_COLLAPSED",
      bridgeId: "bridge-1",
      position: { x: 30, y: 11, z: 28 },
      droppedCritterIds: ["p2"],
      triggeredBy: "p1",
    };

    dispatcher.dispatchBatch([bridgeEvent]);

    expect(mocks.audio.playBridgeCreakAndSnap).toHaveBeenCalledWith(
      bridgeEvent.position,
    );
    expect(mocks.shotController.triggerHitStop).toHaveBeenCalledWith(65);
    expect(mocks.vfx.spawnRefractionShockwave).toHaveBeenCalledWith(
      bridgeEvent.position,
      3.6,
      0xe8b464,
    );
    expect(mocks.cameraRig.triggerShake).toHaveBeenCalled();
    expect(mocks.spawnWorldPopup).toHaveBeenCalledWith(
      { x: 30, y: 12.6, z: 28 },
      "BRIDGE DROP!",
      "event",
      "big",
    );
    expect(mocks.onBridgeCollapsed).toHaveBeenCalledWith(bridgeEvent);
    expect(mocks.hud.showToast).toHaveBeenCalledWith(
      "ROPE BRIDGE COLLAPSED!",
      "error",
    );
  });

  it("handles BOSS_TELEGRAPH_UPDATED with war-horn warning, Barrage action, and banner/toast", () => {
    const { dispatcher, mocks } = createDispatcherHarness(makeState());
    const targetPos: Vec3 = { x: 25, y: 9.5, z: 25 };

    dispatcher.dispatchBatch([
      {
        type: "BOSS_TELEGRAPH_UPDATED",
        bossId: "boss-ironback-dreadnought",
        phase: 2,
        telegraphs: [
          {
            id: "tel-1",
            kind: "mortar_barrage",
            position: targetPos,
            radius: 3.6,
            turnsRemaining: 1,
            damage: 28,
            carveRadius: 2.2,
          },
          {
            id: "tel-2",
            kind: "mortar_barrage",
            position: { x: 28, y: 9.5, z: 26 },
            radius: 3.6,
            turnsRemaining: 1,
            damage: 28,
            carveRadius: 2.2,
          },
        ],
      },
    ]);

    expect(mocks.audio.playBossTelegraphWarning).toHaveBeenCalledWith(
      targetPos,
      2,
    );
    expect(mocks.onBossAction).toHaveBeenCalledWith("Barrage");
    expect(mocks.hud.showTurnBanner).toHaveBeenCalledWith(
      "INCOMING BARRAGE!",
      expect.stringContaining("2 strike zones"),
      "retreat",
    );
    expect(mocks.hud.showToast).toHaveBeenCalledWith(
      expect.stringContaining("2 strike zones"),
      "error",
    );
  });

  it("handles BOSS_PHASE_CHANGED with roar, 80ms hit-stop, refraction shockwave, Slam action, and callout", () => {
    const state = makeState();
    const { dispatcher, mocks } = createDispatcherHarness(state);

    dispatcher.dispatchBatch([
      {
        type: "BOSS_PHASE_CHANGED",
        bossId: "boss-ironback-dreadnought",
        phase: 3,
        hp: 130,
        maxHp: 420,
      },
    ]);

    expect(mocks.audio.playBossPhaseRoar).toHaveBeenCalledWith(
      3,
      state.boss?.position,
    );
    expect(mocks.shotController.triggerHitStop).toHaveBeenCalledWith(80);
    expect(mocks.vfx.spawnRefractionShockwave).toHaveBeenCalledWith(
      state.boss?.position,
      5.2,
      0xff2a3c,
    );
    expect(mocks.onBossAction).toHaveBeenCalledWith("Slam");
    expect(mocks.onCombatCallout).toHaveBeenCalledWith(
      "PHASE 3!",
      "CITADEL OVERDRIVE!",
      "combo",
    );
  });

  it("handles BOSS_TURRET_BROKEN with shatter foley, 85ms hit-stop, Stagger action, and CARAPACE EXPOSED callout when both break", () => {
    const state = makeState();
    const { dispatcher, mocks } = createDispatcherHarness(state);

    dispatcher.dispatchBatch([
      {
        type: "BOSS_TURRET_BROKEN",
        bossId: "boss-ironback-dreadnought",
        turret: "right",
        bothBroken: true,
        bonusDamage: 60,
        attackerId: "p1",
      },
    ]);

    expect(mocks.audio.playBossTurretBreak).toHaveBeenCalledWith(
      state.boss?.position,
    );
    expect(mocks.shotController.triggerHitStop).toHaveBeenCalledWith(85);
    expect(mocks.vfx.spawnRefractionShockwave).toHaveBeenCalledWith(
      state.boss?.position,
      4.4,
      0xffd84a,
    );
    expect(mocks.onBossAction).toHaveBeenCalledWith("Stagger");
    expect(mocks.spawnWorldPopup).toHaveBeenCalledWith(
      { x: 34, y: 12.6, z: 34 },
      "TURRET SHATTERED!",
      "event",
      "crit",
    );
    expect(mocks.onCombatCallout).toHaveBeenCalledWith(
      "CARAPACE EXPOSED!",
      expect.stringContaining("1.35x"),
      "trickshot",
    );
  });

  it("handles BOSS_DEFEATED with phase-3 roar, victory fanfare, 90ms hit-stop, victory burst, and refraction shockwave", () => {
    const { dispatcher, mocks } = createDispatcherHarness(makeState());
    const bossPos: Vec3 = { x: 34, y: 10, z: 34 };

    dispatcher.dispatchBatch([
      {
        type: "BOSS_DEFEATED",
        bossId: "boss-ironback-dreadnought",
        position: bossPos,
        killerId: "p1",
      },
    ]);

    expect(mocks.audio.playBossPhaseRoar).toHaveBeenCalledWith(3, bossPos);
    expect(mocks.audio.playStinger).toHaveBeenCalledWith("round_end", true);
    expect(mocks.shotController.triggerHitStop).toHaveBeenCalledWith(90);
    expect(mocks.vfx.spawnVictoryBurst).toHaveBeenCalledWith(bossPos, 0xfacc15);
    expect(mocks.vfx.spawnRefractionShockwave).toHaveBeenCalledWith(
      bossPos,
      6.4,
      0xfacc15,
    );
    expect(mocks.onCombatCallout).toHaveBeenCalledWith(
      "IRONBACK DEFEATED!",
      "Archipelago Gauntlet Cleared!",
      "ko",
    );
  });

  it("handles GAUNTLET_STAGE_CLEARED and TERRAIN_CARVED cleanly", () => {
    const { dispatcher, mocks } = createDispatcherHarness(makeState());
    const stageEv: Extract<EngineEvent, { type: "GAUNTLET_STAGE_CLEARED" }> = {
      type: "GAUNTLET_STAGE_CLEARED",
      stageIndex: 2,
      maxStages: 4,
      nextStageIndex: 3,
      stageTitle: "Canyon Crossfire",
      runComplete: false,
    };
    const carveEv: Extract<EngineEvent, { type: "TERRAIN_CARVED" }> = {
      type: "TERRAIN_CARVED",
      op: { shape: "sphere", center: { x: 25, y: 9, z: 25 }, radius: 2.5 },
      dirtyChunks: ["1,0,1"],
    };

    dispatcher.dispatchBatch([stageEv, carveEv]);

    expect(mocks.audio.playStinger).toHaveBeenCalledWith("round_end");
    expect(mocks.onGauntletStageCleared).toHaveBeenCalledWith(stageEv);
    expect(mocks.onTerrainCarved).toHaveBeenCalledWith(carveEv);
    expect(mocks.hud.showToast).toHaveBeenCalledWith(
      expect.stringContaining("Stage 2/4"),
      "success",
    );
  });
});

describe("AAA Wave-3 Integration Wiring — Gauntlet Stage Seeding, BossRenderer & Foliage Crater Sync", () => {
  it("matches MatchEngine Gauntlet stage world seed formula across Stages 1..4 and syncs BossRenderer, bridges, watchtowers, and foliage", () => {
    const engine = new MatchEngine({
      roomCode: "GAUN",
      seed: 4242,
      theme: "emerald_spire",
      mode: "gauntlet",
      gauntletStage: 1,
      mapScale: "duel",
      players: [
        {
          id: "p1",
          name: "Digby",
          species: "mole",
          team: "A",
          isBot: false,
          color: "#f97316",
        },
      ],
    });

    const stageSeeds: number[] = [];
    for (let expectedStage = 1; expectedStage <= 4; expectedStage++) {
      const snap = engine.getSnapshot();
      expect(snap.gauntlet?.stageIndex).toBe(expectedStage);
      const clientDerivedSeed =
        snap.mode === "gauntlet" && expectedStage > 1
          ? snap.seed + expectedStage * 7919
          : snap.seed;
      expect(clientDerivedSeed).toBe(engine.world.seed);
      stageSeeds.push(clientDerivedSeed);
      if (expectedStage < 4) {
        engine.advanceGauntletStage();
      }
    }

    expect(new Set(stageSeeds).size).toBe(4);

    // Stage 4: execute boss turn -> verify live BossRenderer + EnvironmentProps + FoliageCardField
    const bossEvents = engine.executeBossTurn();
    const stage4Snap = engine.getSnapshot();
    expect(stage4Snap.boss?.alive).toBe(true);
    expect((stage4Snap.boss?.telegraphs.length ?? 0) > 0).toBe(true);
    expect(bossEvents.some((e) => e.type === "BOSS_TELEGRAPH_UPDATED")).toBe(
      true,
    );

    const bossRenderer = new BossRenderer();
    const envProps = new EnvironmentProps(engine.world, stage4Snap.waterLevel, []);
    const foliage = new FoliageCardField(engine.world, {
      quality: "high",
      waterLevel: stage4Snap.waterLevel,
    });

    bossRenderer.sync(stage4Snap.boss, 0.016, 1.0);
    envProps.syncBridges(stage4Snap.bridges ?? [], 1.0);
    envProps.syncWatchtowers(stage4Snap.watchtowers ?? [], 1.0);

    const visual = bossRenderer.getVisualState();
    expect(visual.visible).toBe(true);
    expect(visual.activeTelegraphCount).toBe(stage4Snap.boss?.telegraphs.length);

    const beforeCards = foliage.getCardCounts().active;
    const samplePos = foliage.getActiveCardPositions()[0];
    if (samplePos) {
      const cleared = foliage.clearInCrater(samplePos, 4.0);
      expect(cleared).toBeGreaterThan(0);
      expect(foliage.getCardCounts().active).toBeLessThan(beforeCards);
    }

    bossRenderer.dispose();
    envProps.dispose();
    foliage.dispose();
  });

  it("wires all Wave-3 scene, HUD, audio, protocol v3, and ?agent=1 QA bridge hooks in main.ts", () => {
    const mainSource = fs.readFileSync(
      path.resolve(__dirname, "../src/main.ts"),
      "utf8",
    );

    // 1. Rendering, Foliage, Bridges, Watchtowers, Boss & Adaptive DPR
    expect(mainSource).toContain("AdaptiveQualityGovernor");
    expect(mainSource).toContain("FoliageCardField");
    expect(mainSource).toContain("BossRenderer");
    expect(mainSource).toContain("this.terrainRenderer.setGraphicsQuality(");
    expect(mainSource).toContain("this.worldScene.setAdaptivePixelRatio(");
    expect(mainSource).toContain("this.worldScene.updateStabilizedSunShadow(");
    expect(mainSource).toContain("this.terrainRenderer.updateCameraOcclusion(");
    expect(mainSource).toContain("this.environmentProps.syncBridges(");
    expect(mainSource).toContain("this.environmentProps.updateBridges(");
    expect(mainSource).toContain("this.environmentProps.syncWatchtowers(");
    expect(mainSource).toContain("this.foliageCards.clearInCrater(");
    expect(mainSource).toContain("this.gameClient.getInterpolatedCritterPose(");

    // 2. Comfort & Accessibility toggles
    expect(mainSource).toContain("this.worldScene.setDioramaBlurEnabled(");
    expect(mainSource).toContain("this.worldScene.setFogRelief(");
    expect(mainSource).toContain("this.hud.setShapeCodedMarkers(");
    expect(mainSource).toContain("this.bossRenderer.setShapeCodedMarkers(");

    // 3. New HUD callbacks, Retreat Brace KeyB, Protocol v3 host transfer
    expect(mainSource).toContain("onStartGauntlet:");
    expect(mainSource).toContain("onQuickMatch:");
    expect(mainSource).toContain("onRetreatBrace:");
    expect(mainSource).toContain("onGauntletAdvance:");
    expect(mainSource).toContain("onOpenCodex:");
    expect(mainSource).toContain("onHostTransferred:");
    expect(mainSource).toContain("this.gameClient.sendRetreatBrace()");
    expect(mainSource).toContain("this.gameClient.sendGauntletAdvance()");
    expect(mainSource).toContain("this.gameClient.connectAndQuickMatch(");

    // 4. Strictly gated ?agent=1 inspection bridge
    expect(mainSource).toContain('get("agent") === "1"');
    expect(mainSource).toContain("window.inspectGame =");
    expect(mainSource).toContain("window.stepGame =");
    expect(mainSource).toContain("window.loadSceneBookmark =");
    expect(mainSource).toContain("hudCoverageRatio");
    expect(mainSource).toContain("hudWordCount");
    expect(mainSource).toContain("foliageCards:");
    expect(mainSource).toContain("intactBridges:");
    expect(mainSource).toContain("watchtowerCount:");
  });
});
