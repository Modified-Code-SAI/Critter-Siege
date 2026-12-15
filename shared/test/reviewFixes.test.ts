import { describe, expect, it } from "vitest";
import { applyGroundHazardsForCritter } from "../src/hazards.js";
import {
  MatchEngine,
  SdfWorld,
  buildSafeBotFallbackFire,
  chooseBotMutationPick,
  parseClientMessage,
  planBotTurn,
  settleCritterPosition,
} from "../src/index.js";

describe("Review fixes — shared bot AI, physics, and MatchEngine accessors", () => {
  it("buildSafeBotFallbackFire aims safely upward even when planned direction points downward or is zero", () => {
    const fallback = buildSafeBotFallbackFire({ x: 0.4, y: -0.85, z: 0.3 });
    expect(fallback.gadgetId).toBe("gale_mortar");
    expect(fallback.direction.y).toBeGreaterThan(0.5);
    const len = Math.hypot(
      fallback.direction.x,
      fallback.direction.y,
      fallback.direction.z,
    );
    expect(len).toBeCloseTo(1, 4);

    const zeroFallback = buildSafeBotFallbackFire({ x: 0, y: 0, z: 0 });
    expect(zeroFallback.direction.y).toBeGreaterThan(0.5);
  });

  it("chooseBotMutationPick prioritizes completing 2-piece Apex Evolutions and avoids breaking active Apex synergies", () => {
    const pick = chooseBotMutationPick(
      {
        species: "mole",
        equipped: { offense: "burrow_claws" },
        apex: null,
      },
      ["optic_visor", "predator_crest", "glider_wings"],
    );
    expect(pick).not.toBeNull();
    expect(pick?.mutationId).toBe("predator_crest");
    expect(pick?.replaceSlot).toBeUndefined();

    const fullSlotPick = chooseBotMutationPick(
      {
        species: "badger",
        equipped: {
          back: "rocket_pack",
          legs: "strider_spurs",
          offense: "twin_pod",
          crest: "predator_crest",
        },
        apex: "blitz_raider",
      },
      ["spring_paws", "glider_wings", "burrow_claws"],
    );
    expect(fullSlotPick).not.toBeNull();
    expect(fullSlotPick?.mutationId).toBe("burrow_claws");
    expect(fullSlotPick?.replaceSlot).toBe("offense");
  });

  it("planBotTurn engages with quake_club (Gale Scatter) at unobstructed 4.2m range", () => {
    const engine = new MatchEngine({
      matchId: "vitest-gale-scatter",
      seed: 108,
      theme: "emerald_spire",
      gameMode: "1v1",
      players: [
        { id: "bot-1", name: "Badger", species: "badger", isBot: true },
        { id: "rival-2", name: "Rival", species: "mole", isBot: true },
      ],
    });
    const snap = engine.getSnapshot();
    const bot = snap.critters[0];
    const rival = snap.critters[1];
    expect(bot).toBeDefined();
    expect(rival).toBeDefined();
    if (!bot || !rival) return;

    const centerY =
      engine.world.getSurfaceY(engine.world.centerX, engine.world.centerZ) ?? 12;
    bot.position = {
      x: engine.world.centerX - 2.1,
      y: centerY + 1.0,
      z: engine.world.centerZ,
    };
    rival.position = {
      x: engine.world.centerX + 2.1,
      y: centerY + 1.0,
      z: engine.world.centerZ,
    };
    bot.loadout = ["gale_mortar", "quake_club"];
    bot.gadgetCharges.quake_club = null;

    const plan = planBotTurn(snap, engine.world, bot.id);
    expect(plan.gadgetId).toBe("quake_club");
  });

  it("exposes O(1) MatchEngine read accessors and clamps out-of-bounds settleCritterPosition coordinates", () => {
    const engine = new MatchEngine({
      matchId: "vitest-accessors",
      seed: 55,
      theme: "twin_pillars",
      gameMode: "1v1",
      players: [
        { id: "p1", name: "One", species: "mole", isBot: false },
        { id: "p2", name: "Two", species: "badger", isBot: true },
      ],
    });
    const snap = engine.getSnapshot();
    expect(engine.getPhase()).toBe(snap.phase);
    expect(engine.getActivePlayerId()).toBe(snap.activePlayerId);
    expect(engine.getCritter("p1")?.species).toBe("mole");
    expect(engine.getCritter("unknown")).toBeNull();

    const outSettled = settleCritterPosition(
      engine.world,
      [],
      { x: 2, y: 10, z: 30 },
      { x: -35, y: 4, z: 0 },
      1.5,
    );
    expect(outSettled.drowned).toBe(true);

    const spawn = snap.critters[0]?.position;
    expect(spawn).toBeDefined();
    if (spawn) {
      const landed = settleCritterPosition(
        engine.world,
        [],
        { x: spawn.x, y: spawn.y + 2.5, z: spawn.z },
        { x: 0, y: -1, z: 0 },
        1.5,
      );
      expect(landed.drowned).toBe(false);
      expect(landed.position.y).toBeGreaterThan(1.5);
    }
  });

  it("rotates the starting player fairly across KO-driven round transitions in FFA", () => {
    const engine = new MatchEngine({
      matchId: "vitest-ffa-round-rotation",
      seed: 123,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 3,
      turnDurationMs: 20000,
      players: [
        { id: "p1", name: "One", species: "mole", isBot: false },
        { id: "p2", name: "Two", species: "norway_rat", isBot: false },
        { id: "p3", name: "Three", species: "badger", isBot: false },
      ],
    });

    expect(engine.getActivePlayerId()).toBe("p1");
    // Eliminate p2 and p3 via genuine self-drops to end Round 1 by KO
    const crittersRef = (engine as unknown as { critters: Array<{ id: string; hp: number }> }).critters;
    engine.tick(20.1);
    expect(engine.getActivePlayerId()).toBe("p2");
    const c2 = crittersRef.find((c) => c.id === "p2");
    if (c2) c2.hp = 10;
    engine.applyFire("p2", { gadgetId: "gale_mortar", direction: { x: 0, y: -1, z: 0 }, power: 0.15 });
    engine.completeResolving();

    expect(engine.getActivePlayerId()).toBe("p3");
    const c3 = crittersRef.find((c) => c.id === "p3");
    if (c3) c3.hp = 10;
    engine.applyFire("p3", { gadgetId: "gale_mortar", direction: { x: 0, y: -1, z: 0 }, power: 0.15 });
    engine.completeResolving();

    expect(engine.getPhase()).toBe("ROUND_DRAFT");
    for (const draft of engine.getSnapshot().pendingDrafts) {
      const pick = draft.options[0];
      expect(pick).toBeDefined();
      if (pick) {
        engine.applyMutationPick(draft.playerId, pick);
      }
    }
    expect(engine.getSnapshot().round).toBe(2);
    expect(engine.getActivePlayerId()).toBe("p2");

    // Fair continuation: p2 -> p3 -> p1
    engine.tick(20.1);
    expect(engine.getActivePlayerId()).toBe("p3");
    engine.tick(20.1);
    expect(engine.getActivePlayerId()).toBe("p1");
  });

  it("alternates starting teams fairly across KO-driven round transitions in 2v2", () => {
    const engine = new MatchEngine({
      matchId: "vitest-2v2-round-rotation",
      seed: 234,
      theme: "canyon_arch",
      mode: "2v2",
      maxRounds: 3,
      turnDurationMs: 20000,
      players: [
        { id: "A1", name: "Alpha 1", species: "mole", isBot: false, team: "A" },
        { id: "B1", name: "Bravo 1", species: "norway_rat", isBot: false, team: "B" },
        { id: "A2", name: "Alpha 2", species: "badger", isBot: false, team: "A" },
        { id: "B2", name: "Bravo 2", species: "glider_squirrel", isBot: false, team: "B" },
      ],
    });

    expect(engine.getActivePlayerId()).toBe("A1");
    const crittersRef = (engine as unknown as { critters: Array<{ id: string; hp: number }> }).critters;
    engine.tick(20.1);
    expect(engine.getActivePlayerId()).toBe("B1");
    const cb1 = crittersRef.find((c) => c.id === "B1");
    if (cb1) cb1.hp = 10;
    engine.applyFire("B1", { gadgetId: "gale_mortar", direction: { x: 0, y: -1, z: 0 }, power: 0.15 });
    engine.completeResolving();

    expect(engine.getActivePlayerId()).toBe("A2");
    engine.tick(20.1);
    expect(engine.getActivePlayerId()).toBe("B2");
    const cb2 = crittersRef.find((c) => c.id === "B2");
    if (cb2) cb2.hp = 10;
    engine.applyFire("B2", { gadgetId: "gale_mortar", direction: { x: 0, y: -1, z: 0 }, power: 0.15 });
    engine.completeResolving();

    expect(engine.getPhase()).toBe("ROUND_DRAFT");
    for (const draft of engine.getSnapshot().pendingDrafts) {
      const pick = draft.options[0];
      expect(pick).toBeDefined();
      if (pick) {
        engine.applyMutationPick(draft.playerId, pick);
      }
    }
    expect(engine.getSnapshot().round).toBe(2);
    expect(engine.getActivePlayerId()).toBe("B1");

    engine.tick(20.1);
    expect(engine.getActivePlayerId()).toBe("A1");
    engine.tick(20.1);
    expect(engine.getActivePlayerId()).toBe("B2");
    engine.tick(20.1);
    expect(engine.getActivePlayerId()).toBe("A2");
  });

  it("rejects extreme finite float magnitudes and control characters in protocol payloads", () => {
    // Valid baseline payloads must parse cleanly so rejection checks are non-vacuous
    expect(
      parseClientMessage({
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: { x: 10, y: 10, z: 10 },
        direction: { x: 1, y: 0, z: 0 },
        power: 0.7,
      }),
    ).not.toBeNull();
    expect(
      parseClientMessage({
        type: "MOVE_STATE",
        position: { x: 10, y: 10, z: 10 },
        velocity: { x: 0, y: 0, z: 0 },
        yaw: 1.2,
      }),
    ).not.toBeNull();
    expect(
      parseClientMessage({
        type: "CREATE_ROOM",
        playerName: "GoodName",
        species: "mole",
      }),
    ).not.toBeNull();

    // Extreme finite float magnitudes (> MAX_PROTOCOL_MAGNITUDE = 1e6) must be rejected
    expect(
      parseClientMessage({
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: { x: 10, y: 10, z: 10 },
        direction: { x: 1e7, y: 0, z: 0 },
        power: 0.7,
      }),
    ).toBeNull();
    expect(
      parseClientMessage({
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: { x: 10, y: 10, z: 10 },
        direction: { x: 1e308, y: 0, z: 0 },
        power: 0.7,
      }),
    ).toBeNull();

    expect(
      parseClientMessage({
        type: "MOVE_STATE",
        position: { x: 10, y: 10, z: 10 },
        velocity: { x: 0, y: 0, z: 0 },
        yaw: 1e7,
      }),
    ).toBeNull();

    // ASCII control characters in playerName must be rejected
    expect(
      parseClientMessage({
        type: "CREATE_ROOM",
        playerName: "Bad\u0000Name",
        species: "mole",
      }),
    ).toBeNull();
    expect(
      parseClientMessage({
        type: "CREATE_ROOM",
        playerName: "Bad\nName",
        species: "mole",
      }),
    ).toBeNull();
  });

  it("credits enemy damage and KO attribution when a shooter knocks a rival into a Bramble Thorn Patch", () => {
    const world = new SdfWorld(77, "emerald_spire", "duel");
    const surfaceY = world.getSurfaceY(world.centerX, world.centerZ) ?? 10;
    const engine = new MatchEngine({
      matchId: "vitest-thorn-credit",
      seed: 77,
      theme: "emerald_spire",
      mode: "ffa",
      players: [
        { id: "p1", name: "Shooter", species: "mole", isBot: false },
        { id: "p2", name: "Target", species: "badger", isBot: true },
      ],
    });
    const snap = engine.getSnapshot();
    const shooter = snap.critters[0];
    const target = snap.critters[1];
    expect(shooter).toBeDefined();
    expect(target).toBeDefined();
    if (!shooter || !target) return;
    target.position = { x: world.centerX, y: surfaceY, z: world.centerZ };
    target.hp = 12;

    let creditedDamage = 0;
    let creditedKo = 0;
    const events = applyGroundHazardsForCritter(
      world,
      [
        {
          id: "thorn-1",
          type: "thorn_patch",
          position: { x: world.centerX, y: surfaceY, z: world.centerZ },
          radius: 2.0,
          active: true,
        },
      ],
      target,
      new Set<string>(),
      1.0,
      {
        critters: [shooter, target],
        shooter,
        areTeammates: () => false,
        onEnemyDamage: (_atk, dmg, src) => {
          if (src === "thorn_patch") creditedDamage += dmg;
          return [];
        },
        onEnemyKo: () => {
          creditedKo += 1;
          return [];
        },
      },
    );

    expect(events.some((e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "thorn_patch")).toBe(true);
    expect(target.alive).toBe(false);
    expect(shooter.damageDealt).toBe(12);
    expect(creditedDamage).toBe(12);
    expect(creditedKo).toBe(1);
  });

  it("keeps isWarningTideActive() and isSuddenDeath() false and water flat even at Cycle 9+ (pure KO-only rounds)", () => {
    const engine = new MatchEngine({
      matchId: "vitest-warning-tide",
      seed: 91,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 1,
      turnDurationMs: 10000,
      players: [
        { id: "p1", name: "One", species: "mole", isBot: false },
        { id: "p2", name: "Two", species: "badger", isBot: true },
      ],
    });
    const startWater = engine.getSnapshot().waterLevel;
    expect(engine.isWarningTideActive()).toBe(false);
    expect(engine.isSuddenDeath()).toBe(false);
    // Advance 15 turns (Turns 1..16 = Cycles 1..8) -> water stays flat and warning tide stays false
    for (let i = 0; i < 15; i++) {
      engine.tick(10.5);
    }
    expect(engine.getRoundCycle()).toBe(8);
    expect(engine.isWarningTideActive()).toBe(false);
    // Advance past Turn 17 (Cycle 9+) -> NO rising water, NO Sudden Death!
    const cycle9Evs = engine.tick(10.5);
    expect(engine.getRoundCycle()).toBe(9);
    expect(engine.isWarningTideActive()).toBe(false);
    expect(engine.isSuddenDeath()).toBe(false);
    expect(engine.getSnapshot().waterLevel).toBe(startWater);
    expect(cycle9Evs.some((e) => e.type === "WATER_ROSE")).toBe(false);
  });
});

