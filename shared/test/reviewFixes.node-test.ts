import test from "node:test";
import assert from "node:assert/strict";
import {
  MatchEngine,
  buildSafeBotFallbackFire,
  chooseBotMutationPick,
  planBotTurn,
  settleCritterPosition,
} from "../src/index";
import {
  syncCachedWorkerWorld,
  type CachedWorkerWorldState,
} from "../../server/src/botWorkerPool";

test("buildSafeBotFallbackFire always aims upward and never into the bot's own feet", () => {
  const downwardFallback = buildSafeBotFallbackFire({ x: 0.6, y: -0.8, z: -0.2 });
  assert.equal(downwardFallback.gadgetId, "gale_mortar");
  assert.ok(downwardFallback.direction.y > 0.5);
  const mag = Math.hypot(
    downwardFallback.direction.x,
    downwardFallback.direction.y,
    downwardFallback.direction.z,
  );
  assert.ok(Math.abs(mag - 1) < 1e-4);

  const zeroFallback = buildSafeBotFallbackFire({ x: 0, y: 0, z: 0 });
  assert.ok(zeroFallback.direction.y > 0.5);
  assert.ok(zeroFallback.power >= 0.4 && zeroFallback.power <= 0.7);
});

test("chooseBotMutationPick completes 2-piece Apex Evolutions and protects active Apex synergies", () => {
  const skyBomberCompletion = chooseBotMutationPick(
    {
      species: "glider_squirrel",
      equipped: { back: "glider_wings" },
      apex: null,
    },
    ["aegis_crest", "twin_pod", "anchor_talons"],
  );
  assert.ok(skyBomberCompletion !== null);
  assert.equal(skyBomberCompletion.mutationId, "twin_pod");
  assert.equal(skyBomberCompletion.replaceSlot, undefined);

  const fullWithBastion = chooseBotMutationPick(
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
  assert.ok(fullWithBastion !== null);
  assert.equal(fullWithBastion.mutationId, "twin_pod");
  assert.equal(fullWithBastion.replaceSlot, "offense");
});

test("planBotTurn fires quake_club (Gale Scatter) at unobstructed 4.2m mid-short range", () => {
  const engine = new MatchEngine({
    matchId: "bot-gale-scatter",
    seed: 108,
    theme: "emerald_spire",
    gameMode: "1v1",
    players: [
      { id: "bot-1", name: "Badger Bot", species: "badger", isBot: true },
      { id: "rival-2", name: "Rival", species: "mole", isBot: true },
    ],
  });
  const snap = engine.getSnapshot();
  const bot = snap.critters[0];
  const rival = snap.critters[1];
  assert.ok(bot && rival);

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
  assert.equal(plan.gadgetId, "quake_club");
});

test("MatchEngine O(1) read accessors stay consistent with getSnapshot and settleCritterPosition clamps bounds", () => {
  const engine = new MatchEngine({
    matchId: "accessor-check",
    seed: 77,
    theme: "canyon_arch",
    gameMode: "1v1",
    players: [
      { id: "p1", name: "Alpha", species: "mole", isBot: false },
      { id: "p2", name: "Bravo", species: "norway_rat", isBot: true },
    ],
  });
  const snap = engine.getSnapshot();
  assert.equal(engine.getPhase(), snap.phase);
  assert.equal(engine.getActivePlayerId(), snap.activePlayerId);
  assert.equal(engine.getCritter("p1")?.species, "mole");
  assert.equal(engine.getCritter("missing"), null);

  const outSettled = settleCritterPosition(
    engine.world,
    [],
    { x: 2, y: 10, z: 30 },
    { x: -35, y: 4, z: 0 },
    1.5,
  );
  assert.equal(outSettled.drowned, true);

  const spawn = snap.critters[0]?.position;
  assert.ok(spawn);
  const landed = settleCritterPosition(
    engine.world,
    [],
    { x: spawn.x, y: spawn.y + 2.5, z: spawn.z },
    { x: 0, y: -1, z: 0 },
    1.5,
  );
  assert.equal(landed.drowned, false);
  assert.ok(landed.position.y > 1.5);
});

test("syncCachedWorkerWorld reuses SdfWorld across turns and applies incremental carves only", () => {
  const cache: CachedWorkerWorldState = {
    worldKey: null,
    world: null,
    appliedCarveCount: 0,
  };
  const baseMatch = {
    matchId: "m-cache-1",
    seed: 314,
    theme: "emerald_spire" as const,
    mapScale: "duel" as const,
    carveLog: [],
  };

  const firstWorld = syncCachedWorkerWorld(cache, baseMatch);
  assert.equal(cache.appliedCarveCount, 0);

  const carveCenter = { x: firstWorld.centerX, y: 6, z: firstWorld.centerZ };
  const beforeSample = firstWorld.sample(
    carveCenter.x,
    carveCenter.y,
    carveCenter.z,
  );

  const secondWorld = syncCachedWorkerWorld(cache, {
    ...baseMatch,
    carveLog: [{ center: carveCenter, radius: 3.2, shape: "sphere" }],
  });
  assert.equal(secondWorld, firstWorld);
  assert.equal(cache.appliedCarveCount, 1);
  const afterSample = firstWorld.sample(
    carveCenter.x,
    carveCenter.y,
    carveCenter.z,
  );
  assert.ok(afterSample > beforeSample);

  const nextMatchWorld = syncCachedWorkerWorld(cache, {
    ...baseMatch,
    matchId: "m-cache-2",
    carveLog: [],
  });
  assert.notEqual(nextMatchWorld, firstWorld);
  assert.equal(cache.appliedCarveCount, 0);
});

test("round transition preserves active player's turn in FFA and continues fair rotation", () => {
  const engine = new MatchEngine({
    matchId: "ffa-round-carryover",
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

  assert.equal(engine.getActivePlayerId(), "p1");
  // Let p1's turn time out -> p2 becomes active
  engine.tick(20.1);
  assert.equal(engine.getActivePlayerId(), "p2");

  // Expire Round 1 clock during p2's turn -> ROUND_DRAFT
  engine.tick(30);
  assert.equal(engine.getPhase(), "ROUND_DRAFT");
  assert.equal(engine.getActivePlayerId(), null);

  // Complete all round drafts -> Round 2 starts with p2 keeping their turn!
  for (const draft of engine.getSnapshot().pendingDrafts) {
    const pick = draft.options[0];
    assert.ok(pick);
    engine.applyMutationPick(draft.playerId, pick);
  }
  const r2 = engine.getSnapshot();
  assert.equal(r2.round, 2);
  assert.equal(r2.phase, "ACTIVE");
  assert.equal(r2.activePlayerId, "p2");

  // Subsequent turns continue fairly: p2 -> p3 -> p1
  engine.tick(20.1);
  assert.equal(engine.getActivePlayerId(), "p3");
  engine.tick(20.1);
  assert.equal(engine.getActivePlayerId(), "p1");
});

test("round transition preserves active player's turn in 2v2 and maintains alternating team order", () => {
  const engine = new MatchEngine({
    matchId: "team-round-carryover",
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

  assert.equal(engine.getActivePlayerId(), "A1");
  // Advance to B1's turn
  engine.tick(20.1);
  assert.equal(engine.getActivePlayerId(), "B1");

  // Expire Round 1 clock during B1's turn -> ROUND_DRAFT
  engine.tick(75);
  assert.equal(engine.getPhase(), "ROUND_DRAFT");

  // Complete drafts -> Round 2 starts with B1 keeping their turn
  for (const draft of engine.getSnapshot().pendingDrafts) {
    const pick = draft.options[0];
    assert.ok(pick);
    engine.applyMutationPick(draft.playerId, pick);
  }
  assert.equal(engine.getSnapshot().round, 2);
  assert.equal(engine.getActivePlayerId(), "B1");

  // Next turns alternate fairly without resetting to A1: B1 -> A2 -> B2 -> A1
  engine.tick(20.1);
  assert.equal(engine.getActivePlayerId(), "A2");
  engine.tick(20.1);
  assert.equal(engine.getActivePlayerId(), "B2");
  engine.tick(20.1);
  assert.equal(engine.getActivePlayerId(), "A1");
});

