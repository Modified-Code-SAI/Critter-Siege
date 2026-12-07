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
        equipped: { legs: "burrow_claws" },
        apex: null,
      },
      ["optic_visor", "aegis_crest", "glider_wings"],
    );
    expect(pick).not.toBeNull();
    expect(pick?.mutationId).toBe("aegis_crest");
    expect(pick?.replaceSlot).toBeUndefined();

    const fullSlotPick = chooseBotMutationPick(
      {
        species: "badger",
        equipped: {
          back: "bramble_shell",
          legs: "anchor_talons",
          offense: "optic_visor",
          crest: "aegis_crest",
        },
        apex: "bastion_tank",
      },
      ["glider_wings", "spring_paws", "twin_pod"],
    );
    expect(fullSlotPick).not.toBeNull();
    expect(fullSlotPick?.mutationId).toBe("twin_pod");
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

  it("preserves the active player's turn across round transitions in FFA and continues fair rotation", () => {
    const engine = new MatchEngine({
      matchId: "vitest-ffa-round-carryover",
      seed: 123,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 3,
      roundDurationSec: 45,
      turnDurationMs: 20000,
      players: [
        { id: "p1", name: "One", species: "mole", isBot: false },
        { id: "p2", name: "Two", species: "norway_rat", isBot: false },
        { id: "p3", name: "Three", species: "badger", isBot: false },
      ],
    });

    expect(engine.getActivePlayerId()).toBe("p1");
    engine.tick(20.1);
    expect(engine.getActivePlayerId()).toBe("p2");

    // Round 1 expires on p2's turn -> ROUND_DRAFT -> Round 2 starts on p2's turn
    engine.tick(30);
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

  it("preserves the active player's turn across round transitions in 2v2 and maintains alternating teams", () => {
    const engine = new MatchEngine({
      matchId: "vitest-2v2-round-carryover",
      seed: 234,
      theme: "canyon_arch",
      mode: "2v2",
      maxRounds: 3,
      roundDurationSec: 90,
      turnDurationMs: 20000,
      players: [
        { id: "A1", name: "Alpha 1", species: "mole", isBot: false, team: "A" },
        { id: "B1", name: "Bravo 1", species: "norway_rat", isBot: false, team: "B" },
        { id: "A2", name: "Alpha 2", species: "badger", isBot: false, team: "A" },
        { id: "B2", name: "Bravo 2", species: "glider_squirrel", isBot: false, team: "B" },
      ],
    });

    expect(engine.getActivePlayerId()).toBe("A1");
    engine.tick(20.1);
    expect(engine.getActivePlayerId()).toBe("B1");

    engine.tick(75);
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
    expect(engine.getActivePlayerId()).toBe("A2");
    engine.tick(20.1);
    expect(engine.getActivePlayerId()).toBe("B2");
    engine.tick(20.1);
    expect(engine.getActivePlayerId()).toBe("A1");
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
    target.roundShieldRemaining = 0;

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

  it("reports isWarningTideActive() in O(1) during final-round warning countdown", () => {
    const engine = new MatchEngine({
      matchId: "vitest-warning-tide",
      seed: 91,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 1,
      roundDurationSec: 90,
      players: [
        { id: "p1", name: "One", species: "mole", isBot: false },
        { id: "p2", name: "Two", species: "badger", isBot: true },
      ],
    });
    expect(engine.isWarningTideActive()).toBe(false);
    engine.tick(35); // 55s remaining > 45s dynamic half-round window
    expect(engine.isWarningTideActive()).toBe(false);
    engine.tick(15); // 40s remaining <= 45s dynamic window
    expect(engine.isWarningTideActive()).toBe(true);
  });
});

