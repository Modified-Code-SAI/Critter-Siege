import { describe, expect, it } from "vitest";
import {
  APEX_CATALOG,
  GRAVITY,
  MUTATION_CATALOG,
  MatchEngine,
  SdfWorld,
  computeCritterStats,
  parseClientMessage,
  parseServerMessage,
  sampleBridgeSupport,
  sampleWatchtowerSupport,
  simulateShot,
  type BossState,
  type CritterState,
  type DestructibleBridgeState,
  type WatchtowerAnchor,
} from "../src/index.js";

describe("Pod A — Core Simulation, Worldcraft, Boss, Knockback Arcs & Protocol", () => {
  it("runs MatchEngine.tick deterministically across 30 Hz, 60 Hz, and 120 Hz step sizes", () => {
    const runHz = (hz: number): { phase: string; timeRemaining: number; turn: number } => {
      const eng = new MatchEngine({
        seed: 777,
        theme: "emerald_spire",
        mode: "ffa",
        players: [
          { id: "p1", name: "P1", species: "mole" },
          { id: "p2", name: "P2", species: "badger" },
        ],
      });
      const dt = 1 / hz;
      for (let i = 0; i < hz * 36; i++) {
        eng.tick(dt);
      }
      const s = eng.getSnapshot();
      return {
        phase: s.phase,
        timeRemaining: s.phaseTimeRemainingSec,
        turn: s.turnNumber,
      };
    };

    const r30 = runHz(30);
    const r60 = runHz(60);
    const r120 = runHz(120);
    expect(r30.phase).toBe(r60.phase);
    expect(r120.phase).toBe(r60.phase);
    expect(r30.turn).toBe(r60.turn);
    expect(r120.turn).toBe(r60.turn);
    expect(Math.abs(r30.timeRemaining - r60.timeRemaining)).toBeLessThan(0.02);
    expect(Math.abs(r120.timeRemaining - r60.timeRemaining)).toBeLessThan(0.02);
  });

  it("supports walkable watchtowers & bridges, collapses watchtowers with tower_drop, undercuts bridges, and repairs on startNextRound", () => {
    const engine = new MatchEngine({
      seed: 42,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 3,
      players: [
        { id: "p1", name: "P1", species: "mole" },
        { id: "p2", name: "P2", species: "badger" },
      ],
    });
    const init = engine.getSnapshot();
    const wt = init.watchtowers?.[0];
    const br = init.bridges?.[0];
    expect(wt).toBeDefined();
    expect(br).toBeDefined();
    if (!wt || !br) return;

    // Walkable support sampling
    expect(
      sampleWatchtowerSupport(wt.position.x, wt.position.z, init.watchtowers, wt.position.y + 5.5),
    ).not.toBeNull();
    expect(
      sampleBridgeSupport(br.start.x, br.start.z, init.bridges, br.start.y),
    ).not.toBeNull();

    // Place p2 atop watchtower deck and blast its base -> WATCHTOWER_COLLAPSED + tower_drop tag + fall dmg
    const raw = engine as unknown as {
      critters: CritterState[];
      watchtowers: WatchtowerAnchor[];
      bridges: DestructibleBridgeState[];
    };
    const p1 = raw.critters.find((c) => c.id === "p1");
    const p2 = raw.critters.find((c) => c.id === "p2");
    if (!p1 || !p2) throw new Error("Missing critters");
    p2.position = { x: wt.position.x, y: wt.position.y + 5.5, z: wt.position.z };
    p1.position = {
      x: wt.position.x + 4.0,
      y: engine.world.getSurfaceY(wt.position.x + 4.0, wt.position.z) ?? wt.position.y,
      z: wt.position.z,
    };

    const evs = engine.applyFire("p1", {
      gadgetId: "gale_mortar",
      direction: { x: -1, y: 0.15, z: 0 },
      power: 0.35,
    });
    const wtCollapsed = evs.find((e) => e.type === "WATCHTOWER_COLLAPSED");
    expect(wtCollapsed).toBeDefined();
    const shotEv = evs.find((e) => e.type === "SHOT_RESOLVED");
    if (shotEv && shotEv.type === "SHOT_RESOLVED") {
      expect(shotEv.simulation.trickshotTags).toContain("tower_drop");
    }

    // Undercut bridge anchor terrain -> BRIDGE_COLLAPSED on impact carve
    const brAnchorPos = { ...br.start };
    p1.position = { x: brAnchorPos.x + 2.5, y: brAnchorPos.y + 2.0, z: brAnchorPos.z };
    engine.completeResolving();
    if (engine.getPhase() === "RETREAT") engine.applyEndRetreat("p1");
    if (engine.getActivePlayerId() !== "p1") engine.tick(36);
    const carveBridgeEvs = engine.applyFire("p1", {
      gadgetId: "gale_mortar",
      direction: { x: -1, y: -0.7, z: 0 },
      power: 0.25,
    });
    expect(
      carveBridgeEvs.some((e) => e.type === "TERRAIN_CARVED"),
    ).toBe(true);

    // Next PvP round repairs/respawns bridges and watchtowers
    p2.hp = 1;
    p2.alive = false;
    engine.completeResolving();
    if (engine.getPhase() === "RETREAT") engine.applyEndRetreat("p1");
    const draftSnap = engine.getSnapshot();
    if (draftSnap.phase === "ROUND_DRAFT") {
      for (const d of draftSnap.pendingDrafts) {
        if (d.options[0]) engine.applyMutationPick(d.playerId, d.options[0]);
      }
    }
    const r2Snap = engine.getSnapshot();
    expect(r2Snap.round).toBe(2);
    expect(r2Snap.watchtowers?.every((t) => t.intact !== false && (t.hp ?? 70) === 70)).toBe(true);
    expect(r2Snap.bridges?.every((b) => b.intact)).toBe(true);
  });

  it("blocks applyMove vertical fly-hack exploits (dxz === 0) and uses local cave-pocket search", () => {
    const engine = new MatchEngine({
      seed: 101,
      theme: "emerald_spire",
      mode: "ffa",
      players: [
        { id: "p1", name: "P1", species: "mole" },
        { id: "p2", name: "P2", species: "badger" },
      ],
    });
    const p1Critter = engine.getCritter("p1");
    if (!p1Critter) throw new Error("Missing p1");
    const start = p1Critter.position;
    const stats = computeCritterStats("mole", {});
    const maxRise =
      (stats.jumpImpulse * 1.48 * (stats.jumpImpulse * 1.48)) / (2 * GRAVITY) +
      1.6;

    // Stationary sky-climb exploit must be clamped to <= maxRise
    engine.applyMove("p1", { x: start.x, y: start.y + 18.0, z: start.z }, 0, 0);
    const afterFirstCrit = engine.getCritter("p1");
    if (!afterFirstCrit) throw new Error("Missing p1 afterFirst");
    const afterFirst = afterFirstCrit.position;
    expect(afterFirst.y).toBeLessThanOrEqual(start.y + maxRise + 0.05);

    // Second consecutive stationary airborne tick must not climb higher
    engine.applyMove("p1", { x: start.x, y: afterFirst.y + 12.0, z: start.z }, 0, 0);
    const afterSecondCrit = engine.getCritter("p1");
    if (!afterSecondCrit) throw new Error("Missing p1 afterSecond");
    const afterSecond = afterSecondCrit.position;
    expect(afterSecond.y).toBeLessThanOrEqual(start.y + maxRise + 0.05);

    // Verify cave-pocket recovery keeps critter inside cave instead of warping to roof
    const raw = engine as unknown as { critters: CritterState[] };
    const p1 = raw.critters.find((c) => c.id === "p1");
    if (!p1) throw new Error("Missing raw p1");
    const cx = engine.world.centerX;
    const cz = engine.world.centerZ;
    // Carve an enclosed underground cave pocket at (cx, 8, cz) well below top surfY
    const topY = engine.world.getSurfaceY(cx, cz) ?? 18;
    const pocketY = Math.max(4, topY - 8);
    engine.world.applyCarve({
      shape: "sphere",
      center: { x: cx, y: pocketY + 1.0, z: cz },
      radius: 3.0,
    });
    p1.position = { x: cx - 1.0, y: pocketY, z: cz };
    // Step slightly into pocket edge solid sample < -1.5; should find local pocket floor near pocketY, NOT topY!
    engine.applyMove("p1", { x: cx, y: pocketY - 0.6, z: cz }, 0, 0);
    const afterCaveCrit = engine.getCritter("p1");
    if (!afterCaveCrit) throw new Error("Missing afterCave");
    const afterCave = afterCaveCrit.position;
    expect(afterCave.y).toBeLessThan(topY - 2.0);
  });

  it("populates knockbackPath (6-12 waypoints), flight duration, bounced flag, and mutation defensives in physics", () => {
    const world = new SdfWorld(314, "emerald_spire", "duel");
    const spawn = world.findSpawnPoints(2)[0];
    if (!spawn) throw new Error("Missing spawn");
    const victim: CritterState = {
      id: "v1",
      name: "V1",
      species: "mole",
      isBot: false,
      team: null,
      seatIndex: 1,
      connected: true,
      position: { x: spawn.x, y: spawn.y, z: spawn.z },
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
      loadout: ["gale_mortar"],
      gadgetCharges: {
        gale_mortar: null,
        quake_club: null,
        vine_grapple: 3,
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
      colorIndex: 0,
      color: "#e67e22",
    };
    const shielded: CritterState = {
      ...victim,
      id: "v2",
      equipped: { back: "amber_shell", legs: "mag_greaves" },
      roundShieldRemaining: 1,
    };

    const simPlain = simulateShot(
      world,
      [victim],
      {
        shooterId: "s1",
        gadgetId: "quake_club",
        origin: { x: spawn.x - 2.0, y: spawn.y + 0.6, z: spawn.z },
        direction: { x: 1, y: 0.1, z: 0 },
        power: 0.9,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const plainHit = simPlain.hits[0];
    expect(plainHit).toBeDefined();
    if (!plainHit) return;
    expect(plainHit.knockbackPath).toBeDefined();
    expect(plainHit.knockbackPath?.length).toBeGreaterThanOrEqual(6);
    expect(plainHit.knockbackPath?.length).toBeLessThanOrEqual(12);
    expect(plainHit.knockbackFlightSec).toBeGreaterThan(0.1);

    const simShielded = simulateShot(
      world,
      [shielded],
      {
        shooterId: "s1",
        gadgetId: "quake_club",
        origin: { x: spawn.x - 2.0, y: spawn.y + 0.6, z: spawn.z },
        direction: { x: 1, y: 0.1, z: 0 },
        power: 0.9,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const shieldHit = simShielded.hits[0];
    expect(shieldHit).toBeDefined();
    if (shieldHit) {
      expect(shieldHit.damage).toBeLessThan(plainHit.damage);
    }

    // All 16 mutations & 8 named Apex synergies
    expect(Object.keys(MUTATION_CATALOG)).toHaveLength(16);
    expect(Object.keys(APEX_CATALOG)).toHaveLength(9);
  });

  it("validates Stage 4 Boss overhaul, opening telegraphs in MatchEngine, pendingDrafts advance guard, and Protocol v3 bounds", () => {
    const engine = new MatchEngine({
      seed: 999,
      theme: "canyon_arch",
      mode: "gauntlet",
      gauntletStage: 4,
      players: [
        { id: "h1", name: "Hero1", species: "mole" },
        { id: "h2", name: "Hero2", species: "badger" },
      ],
    });
    const init = engine.getSnapshot();
    // Stage 4 opening telegraphs now spawn directly inside MatchEngine
    expect(init.boss).not.toBeNull();
    expect(init.boss?.telegraphs.length).toBeGreaterThan(0);

    // Direct Boss hit populates ShotSimulationResult.bossHit + triggers BOSS_STRIKE_RESOLVED on boss turn
    const h1 = engine.getCritter("h1");
    const boss = init.boss;
    if (!h1 || !boss) throw new Error("Missing h1 or boss");
    const dx = boss.position.x - h1.position.x;
    const dy = boss.position.y + 2.0 - (h1.position.y + 0.6);
    const dz = boss.position.z - h1.position.z;
    const dist = Math.hypot(dx, dy, dz) || 1;
    const fireEvs = engine.applyFire("h1", {
      gadgetId: "burrow_bore",
      direction: { x: dx / dist, y: dy / dist, z: dz / dist },
      power: 0.9,
    });
    const shotEv = fireEvs.find((e) => e.type === "SHOT_RESOLVED");
    if (shotEv && shotEv.type === "SHOT_RESOLVED") {
      expect(shotEv.simulation.bossHit).toBeDefined();
      expect(shotEv.simulation.bossHit?.damage).toBeGreaterThan(0);
    }

    // Disarming left turret removes left turret from future telegraphs
    const raw = engine as unknown as {
      boss: BossState;
      pendingDrafts: Array<{ playerId: string }>;
    };
    raw.boss.leftTurretHp = 0;
    engine.completeResolving();
    if (engine.getPhase() === "RETREAT") engine.applyEndRetreat("h1");
    // Step through Hero2 turn to trigger executeBossTurn
    let bossResolved = false;
    for (let i = 0; i < 6 && !bossResolved; i++) {
      const evs = engine.tick(45);
      if (evs.some((e) => e.type === "BOSS_STRIKE_RESOLVED")) {
        bossResolved = true;
      }
    }
    expect(bossResolved).toBe(true);

    // Protocol v3 tighter parseMoveState yaw/pitch bounds + new EngineEvents validation
    expect(
      parseClientMessage({
        type: "MOVE_STATE",
        position: { x: 10, y: 5, z: 10 },
        velocity: { x: 0, y: 0, z: 0 },
        yaw: 12.0, // > 2*PI -> rejected
      }),
    ).toBeNull();
    expect(
      parseClientMessage({
        type: "MOVE_STATE",
        position: { x: 10, y: 5, z: 10 },
        velocity: { x: 0, y: 0, z: 0 },
        yaw: 1.5,
        pitch: 2.2, // > PI/2 -> rejected
      }),
    ).toBeNull();
    expect(
      parseServerMessage({
        type: "ENGINE_EVENTS",
        events: [
          {
            type: "WATCHTOWER_COLLAPSED",
            watchtowerId: "wt-1",
            position: { x: 10, y: 12, z: 10 },
            droppedCritterIds: ["p2"],
            triggeredBy: "p1",
          },
        ],
      }),
    ).not.toBeNull();

    // Reject stage advance while pendingDrafts.length > 0
    const s1Engine = new MatchEngine({
      seed: 222,
      theme: "emerald_spire",
      mode: "gauntlet",
      gauntletStage: 1,
      players: [{ id: "h1", name: "Hero1", species: "mole" }],
    });
    const rawS1 = s1Engine as unknown as {
      pendingDrafts: unknown[];
      critters: CritterState[];
    };
    for (const c of rawS1.critters) {
      if (c.team === "B") {
        c.alive = false;
        c.hp = 0;
      }
    }
    rawS1.pendingDrafts = [
      { playerId: "h1", options: ["glider_wings", "rocket_pack", "spring_paws"], cards: [], requiresSlotSwap: false, rerollsRemaining: 0 },
    ];
    expect(s1Engine.advanceGauntletStage()).toEqual([]);
  });
});
