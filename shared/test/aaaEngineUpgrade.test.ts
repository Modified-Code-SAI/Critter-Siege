import { describe, expect, it } from "vitest";
import {
  APEX_CATALOG,
  MatchEngine,
  SdfWorld,
  meshChunkSurfaceNets,
  parseClientMessage,
  parseServerMessage,
  planBotDroneNudge,
  planBotRetreat,
  planBotTurn,
  sampleAimArc,
  settleCritterPosition,
  simulateAimLandingPoint,
  simulateShot,
  type CritterState,
  type HazardState,
  type MatchState,
  type Vec3,
} from "../src/index.js";
import { resolveBarrelChainDetonations } from "../src/hazards.js";

function makeTestCritter(overrides: Partial<CritterState> = {}): CritterState {
  return {
    id: "c1",
    name: "Test",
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
    coins: 50,
    loadout: ["gale_mortar", "burrow_bore", "spore_burst", "vine_grapple"],
    gadgetCharges: {
      gale_mortar: null,
      burrow_bore: 2,
      spore_burst: 2,
      quake_club: null,
      vine_grapple: 2,
      seeker_firefly: 2,
      mend_brew: 1,
      gravity_mine: 0,
      shock_magnet: 0,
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
    color: "#f97316",
    ...overrides,
  };
}

describe("AAA Engine, Physics, Mesher, Protocol & Bot AI upgrades", () => {
  it("aligns burrow_bore sampleAimArc & simulateAimLandingPoint with simulateShot subterranean tunnel exit", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const spawns = world.findSpawnPoints(2);
    const shooterPos = spawns[0];
    expect(shooterPos).toBeDefined();
    if (!shooterPos) return;
    const origin: Vec3 = { x: shooterPos.x, y: shooterPos.y + 0.6, z: shooterPos.z };
    const toCenter = {
      x: world.centerX - origin.x,
      y: 0.12,
      z: world.centerZ - origin.z,
    };
    const len = Math.hypot(toCenter.x, toCenter.y, toCenter.z);
    const direction: Vec3 = {
      x: toCenter.x / len,
      y: toCenter.y / len,
      z: toCenter.z / len,
    };
    const wind: Vec3 = { x: 2.2, y: 0, z: -1.5 };
    const shooter = makeTestCritter({ id: "p1", position: shooterPos });

    const arc = sampleAimArc(
      world,
      { gadgetId: "burrow_bore", origin, direction, power: 0.72, waterLevel: 1.5 },
      wind,
      true,
      [],
      shooter.id,
      1.5,
    );
    const landing = simulateAimLandingPoint(
      world,
      { gadgetId: "burrow_bore", origin, direction, power: 0.72, waterLevel: 1.5 },
      wind,
      [],
      shooter.id,
      1.5,
    );
    const sim = simulateShot(
      world,
      [shooter],
      {
        shooterId: shooter.id,
        gadgetId: "burrow_bore",
        origin,
        direction,
        power: 0.72,
        species: shooter.species,
        equipped: {},
        apex: null,
      },
      wind,
      1.5,
    );

    const arcEnd = arc[arc.length - 1];
    const simEnd = sim.path[sim.path.length - 1];
    expect(arcEnd).toBeDefined();
    expect(simEnd).toBeDefined();
    if (!arcEnd || !simEnd) return;
    expect(Math.hypot(arcEnd.x - landing.x, arcEnd.y - landing.y, arcEnd.z - landing.z)).toBeLessThan(0.05);
    expect(Math.hypot(arcEnd.x - simEnd.x, arcEnd.y - simEnd.y, arcEnd.z - simEnd.z)).toBeLessThan(0.05);
    expect(sim.shotDistanceM).toBeGreaterThan(0);
  });

  it("handles NaN waterLevel safely in settleCritterPosition", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const spawns = world.findSpawnPoints(1);
    const sp = spawns[0];
    expect(sp).toBeDefined();
    if (!sp) return;
    const res = settleCritterPosition(
      world,
      [],
      { x: sp.x, y: sp.y + 3.0, z: sp.z },
      { x: 0, y: 0, z: 0 },
      Number.NaN,
    );
    expect(Number.isFinite(res.position.x)).toBe(true);
    expect(Number.isFinite(res.position.y)).toBe(true);
    expect(Number.isFinite(res.position.z)).toBe(true);
    expect(res.drowned).toBe(false);
  });

  it("emits trickshotTags (multi_hit, perfect_direct, air_shot) and accurate shotDistanceM on simulateShot", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const spawns = world.findSpawnPoints(2);
    const spA = spawns[0];
    const spB = spawns[1];
    expect(spA).toBeDefined();
    expect(spB).toBeDefined();
    if (!spA || !spB) return;

    const shooter = makeTestCritter({ id: "p1", position: spA });
    const target1 = makeTestCritter({
      id: "p2",
      position: { x: spB.x, y: spB.y + 2.5, z: spB.z },
    });
    const target2 = makeTestCritter({
      id: "p3",
      position: { x: spB.x + 1.1, y: spB.y, z: spB.z },
    });

    const origin: Vec3 = { x: spB.x, y: spB.y + 12.0, z: spB.z };
    const sim = simulateShot(
      world,
      [shooter, target1, target2],
      {
        shooterId: shooter.id,
        gadgetId: "gale_mortar",
        origin,
        direction: { x: 0, y: -1, z: 0 },
        power: 0.4,
        perfectLaunch: true,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );

    expect(sim.shotDistanceM).toBeGreaterThan(5);
    expect(sim.trickshotTags).toContain("multi_hit");
    expect(sim.trickshotTags).toContain("perfect_direct");
    expect(sim.trickshotTags).toContain("air_shot");
  });

  it("does not slam already-airborne critters outside barrel damageRadius while still settling grounded critters caught in a barrel crater", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (!sp) return;
    const shooter = makeTestCritter({ id: "p1", position: { x: sp.x + 15, y: sp.y, z: sp.z } });
    const airborne = makeTestCritter({
      id: "p2",
      position: { x: sp.x, y: sp.y + 6.0, z: sp.z },
    });
    const grounded = makeTestCritter({
      id: "p3",
      position: { x: sp.x + 1.5, y: sp.y, z: sp.z },
    });
    const barrel: HazardState = {
      id: "h-barrel-1",
      type: "blast_barrel",
      position: { x: sp.x, y: sp.y, z: sp.z },
      radius: 1.4,
      active: true,
    };

    resolveBarrelChainDetonations({
      world,
      hazards: [barrel],
      critters: [shooter, airborne, grounded],
      shooter,
      initialImpacts: [
        {
          time: 0.2,
          position: { ...barrel.position },
          carveOp: null,
          damageRadius: 3.0,
          baseDamage: 40,
          knockback: 8,
        },
      ],
      waterLevel: 1.5,
      areTeammates: () => false,
      onEnemyKo: () => [],
    });

    // Already-airborne critter outside damageRadius must NOT be slammed down by unrelated ground barrel
    expect(airborne.position.y).toBeCloseTo(sp.y + 6.0, 3);
    expect(airborne.hp).toBe(150);
    // Grounded critter within barrel blast/crater takes damage and settles cleanly
    expect(grounded.hp).toBeLessThan(150);
    expect(
      grounded.position.y <= 1.5 ||
        world.isSolid(grounded.position.x, grounded.position.y - 0.35, grounded.position.z),
    ).toBe(true);
  });

  it("supports MatchEngine.applyEndRetreat to finish RETREAT cleanly and documents Apex Hybrid +10% damage", () => {
    expect(APEX_CATALOG.apex_hybrid.description).toContain("+10%");

    const engine = new MatchEngine({
      seed: 101,
      theme: "emerald_spire",
      mode: "ffa",
      players: [
        { id: "p1", name: "Mole", species: "mole" },
        { id: "p2", name: "Badger", species: "badger" },
      ],
    });

    const activeId = engine.getActivePlayerId();
    expect(activeId).toBeTruthy();
    if (!activeId) return;
    expect(engine.applyEndRetreat(activeId)).toEqual([]);

    engine.applyFire(activeId, {
      gadgetId: "gale_mortar",
      direction: { x: 0.7, y: 0.7, z: 0 },
      power: 0.45,
    });
    engine.completeResolving();
    expect(engine.getPhase()).toBe("RETREAT");

    const otherId = activeId === "p1" ? "p2" : "p1";
    expect(engine.applyEndRetreat(otherId)).toEqual([]);
    expect(engine.getPhase()).toBe("RETREAT");

    const evs = engine.applyEndRetreat(activeId);
    expect(evs.some((e) => e.type === "PHASE_CHANGED" && e.phase === "ACTIVE")).toBe(true);
    expect(engine.getPhase()).toBe("ACTIVE");
    expect(engine.getActivePlayerId()).toBe(otherId);
  });

  it("increments carveRev in SdfWorld.crumbleOuterRing and produces valid normals & smooth colors in mesher", () => {
    const world = new SdfWorld(77, "mountain_spine", "duel");
    const revBefore = world.carveRev;
    const dirty = world.crumbleOuterRing(12.0);
    expect(dirty.length).toBeGreaterThan(0);
    expect(world.carveRev).toBe(revBefore + 1);

    const mesh = meshChunkSurfaceNets(world, 2, 0, 2);
    expect(mesh.positions.length).toBeGreaterThan(0);
    for (let i = 0; i < mesh.normals.length; i += 3) {
      const nx = mesh.normals[i] ?? 0;
      const ny = mesh.normals[i + 1] ?? 0;
      const nz = mesh.normals[i + 2] ?? 0;
      const mag = Math.hypot(nx, ny, nz);
      expect(mag).toBeGreaterThan(0.98);
      expect(mag).toBeLessThan(1.02);
    }
    for (let i = 0; i < mesh.colors.length; i++) {
      const c = mesh.colors[i] ?? -1;
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThanOrEqual(1);
    }
  });

  it("runs hazard-safe planBotRetreat, 2v2 planBotDroneNudge, and tactical vine_grapple pod pull in planBotTurn", () => {
    const engine = new MatchEngine({
      seed: 42,
      theme: "emerald_spire",
      mode: "2v2",
      players: [
        { id: "A1", name: "Mole", species: "mole", team: "A", isBot: true },
        { id: "A2", name: "Rat", species: "norway_rat", team: "A", isBot: true },
        { id: "B1", name: "Badger", species: "badger", team: "B", isBot: true },
        { id: "B2", name: "Squirrel", species: "glider_squirrel", team: "B", isBot: true },
      ],
    });
    const snap = engine.getSnapshot();
    const botA1 = snap.critters.find((c) => c.id === "A1");
    expect(botA1).toBeDefined();
    if (!botA1) return;

    const burrowSnap: MatchState = {
      ...snap,
      critters: snap.critters.map((c) =>
        c.id === "A1" ? { ...c, equipped: { offense: "burrow_claws" } } : c,
      ),
    };
    const burrowRetreat = planBotRetreat(burrowSnap, engine.world, "A1", "tactical");
    expect(burrowRetreat.kind).toBe("burrow");

    const safeRetreat = planBotRetreat(snap, engine.world, "A1", "veteran");
    expect(["move", "hold"]).toContain(safeRetreat.kind);
    if (safeRetreat.kind === "move") {
      for (const h of snap.hazards ?? []) {
        if (h.active && h.type === "spark_mine") {
          expect(
            Math.hypot(
              safeRetreat.target.x - h.position.x,
              safeRetreat.target.y - h.position.y,
              safeRetreat.target.z - h.position.z,
            ),
          ).toBeGreaterThan(2.5);
        }
      }
    }

    const koSnap: MatchState = {
      ...snap,
      phase: "ACTIVE",
      activePlayerId: "B1",
      critters: snap.critters.map((c) =>
        c.id === "A2" ? { ...c, alive: false, hp: 0, droneNudgeUsedThisTurn: false } : c,
      ),
    };
    const nudge = planBotDroneNudge(koSnap, "A2");
    expect(nudge).not.toBeNull();
    if (nudge) {
      expect(Math.hypot(nudge.x, nudge.z)).toBeGreaterThan(0.5);
    }

    const podAbove: Vec3 = {
      x: botA1.position.x,
      y: botA1.position.y + 6.0,
      z: botA1.position.z,
    };
    const podSnap: MatchState = {
      ...snap,
      evoPods: [
        {
          id: "pod-grapple-test",
          position: podAbove,
          collected: false,
          spawnedAtTurn: 1,
        },
      ],
      critters: snap.critters.map((c) =>
        c.id === "A1"
          ? {
              ...c,
              moveStamina: 0,
              loadout: ["gale_mortar", "vine_grapple"],
              gadgetCharges: { ...c.gadgetCharges, vine_grapple: 2 },
            }
          : c,
      ),
    };
    const plan = planBotTurn(podSnap, engine.world, "A1", "tactical");
    expect(plan.preUtilities?.some((u) => u.gadgetId === "vine_grapple")).toBe(true);
  });

  it("validates PING, PONG, REMATCH_LOBBY, END_RETREAT, and LobbyState.spectatorCount in protocol parsers", () => {
    expect(parseClientMessage({ type: "PING", clientTimeMs: 12345 })).toEqual({
      type: "PING",
      clientTimeMs: 12345,
    });
    expect(parseClientMessage({ type: "PING" })).toEqual({ type: "PING" });
    expect(parseClientMessage({ type: "PING", clientTimeMs: -5 })).toBeNull();
    expect(parseClientMessage({ type: "REMATCH_LOBBY" })).toEqual({
      type: "REMATCH_LOBBY",
    });
    expect(parseClientMessage({ type: "END_RETREAT" })).toEqual({
      type: "END_RETREAT",
    });

    expect(
      parseServerMessage({ type: "PONG", clientTimeMs: 100, serverTimeMs: 112 }),
    ).toEqual({
      type: "PONG",
      clientTimeMs: 100,
      serverTimeMs: 112,
    });
    expect(parseServerMessage({ type: "PONG", serverTimeMs: -1 })).toBeNull();

    expect(
      parseServerMessage({
        type: "LOBBY_UPDATED",
        lobby: {
          roomCode: "ABCD",
          hostId: "p1",
          theme: "emerald_spire",
          mode: "ffa",
          botCount: 1,
          started: false,
          spectatorCount: 2,
          players: [],
        },
      }),
    ).not.toBeNull();

    expect(
      parseServerMessage({
        type: "LOBBY_UPDATED",
        lobby: {
          roomCode: "ABCD",
          hostId: "p1",
          theme: "emerald_spire",
          mode: "ffa",
          botCount: 1,
          started: false,
          spectatorCount: -1,
          players: [],
        },
      }),
    ).toBeNull();
  });
});
