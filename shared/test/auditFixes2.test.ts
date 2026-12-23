import { describe, expect, it } from "vitest";
import { applyGroundHazardsForCritter } from "../src/hazards.js";
import {
  GADGET_CATALOG,
  MatchEngine,
  SdfWorld,
  chooseBotShopPurchase,
  chooseBotStartingLoadout,
  compactCarveLog,
  computePreviewBlastRadius,
  computeRetreatMoveDistance,
  isCarveSubsumedBySphere,
  isFiniteVec3,
  parseClientMessage,
  parseServerMessage,
  planBotTurn,
  sampleAimArc,
  settleCritterPosition,
  simulateAimLandingPoint,
  simulateShot,
  solveBallisticAim,
  type CarveOp,
  type CritterState,
  type GadgetId,
  type MatchState,
  type Vec3,
} from "../src/index.js";

function makeCharges(
  overrides: Partial<Record<GadgetId, number | null>> = {},
): Record<GadgetId, number | null> {
  const charges = {} as Record<GadgetId, number | null>;
  for (const id of Object.keys(GADGET_CATALOG) as GadgetId[]) {
    charges[id] = GADGET_CATALOG[id].startingCharges;
  }
  return { ...charges, ...overrides };
}

function makeCritter(overrides: Partial<CritterState> = {}): CritterState {
  return {
    id: "c1",
    name: "Critter",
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
    coins: 100,
    loadout: ["gale_mortar", "quake_club", "vine_grapple"],
    gadgetCharges: makeCharges(),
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

describe("Audit Fixes #2 — MatchEngine, Hazards & Protocol (Section A)", () => {
  it("prevents zero-stamina micro-creeping, clamps out-of-bounds moves, and blocks deep-solid teleports", () => {
    const engine = new MatchEngine({
      seed: 9101,
      theme: "emerald_spire",
      mode: "ffa",
      players: [
        { id: "p1", name: "Mover", species: "mole" },
        { id: "p2", name: "Rival", species: "badger" },
      ],
    });

    const p1Start = engine.getCritter("p1");
    expect(p1Start).not.toBeNull();
    if (!p1Start) return;

    // Spend all 14m of stamina in one move
    engine.applyMove(
      "p1",
      {
        x: p1Start.position.x + 25,
        y: p1Start.position.y,
        z: p1Start.position.z,
      },
      0,
      0,
    );
    const depleted = engine.getCritter("p1");
    expect(depleted?.moveStamina).toBe(0);
    if (!depleted) return;

    // 100 micro-steps of 0.03m at 0 stamina must result in ZERO horizontal drift
    for (let i = 0; i < 100; i++) {
      const cur = engine.getCritter("p1");
      if (!cur) break;
      engine.applyMove(
        "p1",
        { x: cur.position.x + 0.03, y: cur.position.y, z: cur.position.z },
        0.2,
        0,
      );
    }
    const afterCreep = engine.getCritter("p1");
    expect(afterCreep?.position.x).toBeCloseTo(depleted.position.x, 6);
    expect(afterCreep?.position.z).toBeCloseTo(depleted.position.z, 6);

    // Next turn: out-of-bounds coordinates clamp cleanly within world bounds
    engine.tick(36); // p2
    engine.tick(36); // p1 again
    const p1Turn2 = engine.getCritter("p1");
    if (!p1Turn2) return;
    engine.applyMove(
      "p1",
      { x: 9999, y: p1Turn2.position.y + 500, z: -9999 },
      0,
      0,
    );
    const bounded = engine.getCritter("p1");
    expect(bounded).not.toBeNull();
    if (bounded) {
      expect(bounded.position.x).toBeLessThanOrEqual(
        engine.world.worldWidth - 0.5,
      );
      expect(bounded.position.z).toBeGreaterThanOrEqual(0.5);
      expect(bounded.position.y).toBeLessThanOrEqual(p1Turn2.position.y + 16.0);
    }

    // Deep underground teleport inside solid rock is rejected
    const beforeBury = engine.getCritter("p1");
    if (!beforeBury) return;
    const solidDeepY = Math.max(2.0, beforeBury.position.y - 5.0);
    if (
      engine.world.sample(
        beforeBury.position.x,
        solidDeepY + 0.5,
        beforeBury.position.z,
      ) < -1.5
    ) {
      engine.applyMove(
        "p1",
        { x: beforeBury.position.x, y: solidDeepY, z: beforeBury.position.z },
        0,
        0,
      );
      const afterBury = engine.getCritter("p1");
      expect(afterBury?.position.y).toBeCloseTo(beforeBury.position.y, 4);
    }
  });

  it("suppresses fall damage when landing from a Steam Geyser launch arc and clears cushion afterward", () => {
    const engine = new MatchEngine({
      seed: 2027,
      theme: "emerald_spire",
      mode: "ffa",
      players: [
        { id: "p1", name: "Glider", species: "mole" },
        { id: "p2", name: "Rival", species: "badger" },
      ],
    });
    const p1Start = engine.getCritter("p1");
    expect(p1Start).not.toBeNull();
    if (!p1Start) return;
    const geyser = (engine.getSnapshot().hazards ?? [])
      .filter((h) => h.type === "steam_geyser")
      .sort(
        (a, b) =>
          Math.hypot(a.position.x - p1Start.position.x, a.position.z - p1Start.position.z) -
          Math.hypot(b.position.x - p1Start.position.x, b.position.z - p1Start.position.z),
      )[0];
    expect(geyser).toBeDefined();
    if (!geyser) return;

    // Walk p1 over terrain surface onto the geyser across turns
    let hitGeyser = false;
    for (let i = 0; i < 20 && !hitGeyser; i++) {
      if (engine.getActivePlayerId() !== "p1") {
        engine.tick(36);
        continue;
      }
      for (let sub = 0; sub < 12 && !hitGeyser; sub++) {
        const me = engine.getCritter("p1");
        if (!me || !me.alive || me.moveStamina <= 0) break;
        const dx = geyser.position.x - me.position.x;
        const dz = geyser.position.z - me.position.z;
        const dist = Math.hypot(dx, dz);
        const step = Math.min(dist, 2.0);
        const nx = dist <= step ? geyser.position.x : me.position.x + (dx / dist) * step;
        const nz = dist <= step ? geyser.position.z : me.position.z + (dz / dist) * step;
        const surfY = engine.world.getSurfaceY(nx, nz);
        const ny = dist <= step ? geyser.position.y : (surfY ?? me.position.y) + 0.1;
        if (ny > me.position.y + 1.2) {
          engine.applyMove("p1", { x: me.position.x, y: ny + 0.25, z: me.position.z }, 0, 0);
        }
        const evs = engine.applyMove("p1", { x: nx, y: ny, z: nz }, 0, 0);
        if (
          evs.some(
            (e) =>
              e.type === "HAZARD_TRIGGERED" && e.hazardType === "steam_geyser",
          )
        ) {
          hitGeyser = true;
        }
      }
      if (!hitGeyser) {
        engine.tick(36);
      }
    }
    expect(hitGeyser).toBe(true);

    const launched = engine.getCritter("p1");
    expect(launched).not.toBeNull();
    if (!launched) return;
    const hpBeforeLand = launched.hp;
    expect(launched.position.y).toBeGreaterThan(geyser.position.y + 6.0);

    // Client sends airborne apex then lands back at geyser ground height (> 8m drop!)
    engine.applyMove(
      "p1",
      { x: launched.position.x, y: launched.position.y + 2.0, z: launched.position.z },
      0,
      0,
    );
    engine.applyMove(
      "p1",
      { x: geyser.position.x, y: geyser.position.y, z: geyser.position.z },
      0,
      0,
    );

    const afterLand = engine.getCritter("p1");
    // Zero fall damage from cushioned Steam Geyser landing!
    expect(afterLand?.hp).toBe(hpBeforeLand);
  });

  it("rejects out-of-bounds and open-sky vine_grapple targets without spending charges", () => {
    const engine = new MatchEngine({
      seed: 101,
      theme: "emerald_spire",
      mode: "ffa",
      players: [
        { id: "p1", name: "Climber", species: "mole" },
        { id: "p2", name: "Rival", species: "badger" },
      ],
    });
    const p1 = engine.getCritter("p1");
    expect(p1).not.toBeNull();
    if (!p1) return;

    // Out-of-bounds target rejected
    const oobEvs = engine.applyUtility("p1", {
      gadgetId: "vine_grapple",
      direction: { x: 1, y: 0, z: 0 },
      target: { x: -5, y: 10, z: 10 },
    });
    expect(oobEvs).toHaveLength(0);
    expect(engine.getCritter("p1")?.gadgetCharges.vine_grapple).toBe(3);

    // High open-sky mid-air teleport rejected
    const skyEvs = engine.applyUtility("p1", {
      gadgetId: "vine_grapple",
      direction: { x: 0, y: 1, z: 0 },
      target: {
        x: p1.position.x,
        y: p1.position.y + 14.0,
        z: p1.position.z,
      },
    });
    expect(skyEvs).toHaveLength(0);
    expect(engine.getCritter("p1")?.gadgetCharges.vine_grapple).toBe(3);
  });

  it("allows sky_bomber_drop with omitted/zero direction and protects the shooter from self-damage", () => {
    const engine = new MatchEngine({
      seed: 303,
      theme: "emerald_spire",
      mode: "ffa",
      players: [
        { id: "p1", name: "Bomber", species: "glider_squirrel" },
        { id: "p2", name: "Target", species: "badger" },
      ],
    });

    // Grant sky_bomber apex directly via internal critters ref for focused unit test
    const rawCritters = (
      engine as unknown as { critters: CritterState[] }
    ).critters;
    const p1 = rawCritters.find((c) => c.id === "p1");
    const p2 = rawCritters.find((c) => c.id === "p2");
    expect(p1 && p2).toBeTruthy();
    if (!p1 || !p2) return;

    p1.equipped = { back: "glider_wings", offense: "twin_pod" };
    p1.apex = "sky_bomber";
    // Hover 4m directly above p2
    p1.position = { x: p2.position.x, y: p2.position.y + 4.0, z: p2.position.z };
    const p1HpBefore = p1.hp;
    const p2HpBefore = p2.hp;

    const evs = engine.applyUtility("p1", {
      gadgetId: "sky_bomber_drop",
      direction: { x: 0, y: 0, z: 0 },
    });
    expect(evs.some((e) => e.type === "SHOT_RESOLVED")).toBe(true);
    expect(engine.getCritter("p1")?.hp).toBe(p1HpBefore);
    expect(engine.getCritter("p2")?.hp ?? p2HpBefore).toBeLessThan(p2HpBefore);
  });

  it("grants Overdrive strictly at Cycle 4 and never ends rounds on elapsed time or 3-KO cutoff", () => {
    const engine = new MatchEngine({
      seed: 404,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 3,
      turnDurationMs: 10000,
      players: [
        { id: "p1", name: "Ace", species: "mole" },
        { id: "p2", name: "Rival", species: "badger" },
      ],
    });

    // Even with 3 kills, match must continue playing all chosen rounds (no ko_limit early cutoff!)
    const rawEngine = engine as unknown as {
      critters: CritterState[];
    };
    const p1 = rawEngine.critters.find((c) => c.id === "p1");
    if (p1) p1.kills = 3;

    // Advance turns 1->6 (Cycles 1..3): no Overdrive yet, no clock-based round end
    for (let i = 0; i < 5; i++) {
      const evs = engine.tick(10.5);
      expect(evs.some((e) => e.type === "OVERDRIVE_GRANTED")).toBe(false);
      expect(engine.getPhase()).toBe("ACTIVE");
    }
    expect(engine.getRoundCycle()).toBe(3);

    // Turn 7 enters Cycle 4 -> Overdrive super-weapon automatically granted!
    const cycle4Evs = engine.tick(10.5);
    expect(engine.getRoundCycle()).toBe(4);
    expect(cycle4Evs.some((e) => e.type === "OVERDRIVE_GRANTED")).toBe(true);
    expect(engine.getPhase()).toBe("ACTIVE");
    expect(engine.getSnapshot().round).toBe(1);
  });

  it("syncs SHOT_RESOLVED hits on Cycles 1-8 Water Rescue and clamps shop trade-in netCost to >= 0", () => {
    const engine = new MatchEngine({
      seed: 505,
      theme: "emerald_spire",
      mode: "ffa",
      startingCoins: 300,
      players: [
        { id: "p1", name: "Shopper", species: "mole" },
        { id: "p2", name: "Swimmer", species: "badger" },
      ],
    });

    // Fill all 6 slots including expensive seeker_firefly (cost 70 -> 50% refund = 35)
    engine.applyBuyAbility("p1", "mend_brew");
    engine.applyBuyAbility("p1", "spore_burst");
    engine.applyBuyAbility("p1", "seeker_firefly");
    expect(engine.getCritter("p1")?.loadout).toHaveLength(6);
    const coinsBeforeSwap = engine.getCritter("p1")?.coins ?? 0;

    // Trade in seeker_firefly (refund 35) for shock_magnet? No, swap for cheap gadget:
    // Swap seeker_firefly (refund 35) for a 25-cost or 30-cost item -> first replace quake_club out, or test directly
    const rawCritters = (
      engine as unknown as { critters: CritterState[] }
    ).critters;
    const p1 = rawCritters.find((c) => c.id === "p1");
    if (p1) {
      p1.loadout = [
        "gale_mortar",
        "spore_burst",
        "burrow_bore",
        "seeker_firefly",
        "gravity_mine",
        "shock_magnet",
      ];
    }
    // Swap seeker_firefly (refund 35) for quake_club (shopCost 25): netCost must clamp to 0 (no free coin minting!)
    const swapEvs = engine.applyBuyAbility("p1", "quake_club", "seeker_firefly");
    expect(swapEvs).toHaveLength(1);
    const purchaseEv = swapEvs[0];
    if (purchaseEv && purchaseEv.type === "ABILITY_PURCHASED") {
      expect(purchaseEv.cost).toBe(0);
      expect(purchaseEv.newBalance).toBe(coinsBeforeSwap);
    }

    // Instant-KO ocean ring-out sync on SHOT_RESOLVED: place p2 right over water edge and knock into water
    const p2 = rawCritters.find((c) => c.id === "p2");
    if (!p1 || !p2) return;
    p1.position = { x: 4.5, y: 2.0, z: 4.5 };
    p2.position = { x: 2.5, y: 2.0, z: 4.5 };
    p2.hp = 150;
    const fireEvs = engine.applyFire("p1", {
      gadgetId: "quake_club",
      direction: { x: -1, y: 0, z: 0 },
      power: 0.9,
    });
    const rescued = fireEvs.find((e) => e.type === "WATER_RESCUED");
    const shotEv = fireEvs.find((e) => e.type === "SHOT_RESOLVED");
    expect(rescued).toBeUndefined();
    expect(shotEv).toBeDefined();
    if (shotEv && shotEv.type === "SHOT_RESOLVED") {
      const p2Hit = shotEv.simulation.hits.find((h) => h.critterId === "p2");
      expect(p2Hit).toBeDefined();
      expect(p2Hit?.drowned).toBe(true);
      expect(p2Hit?.knockedOut).toBe(true);
      expect(p2Hit?.newHp).toBe(0);
      expect(p2Hit?.koScenario).toBe("rubber_ducky_float");
    }
    expect(engine.getCritter("p2")?.alive).toBe(false);
    expect(engine.getCritter("p2")?.hp).toBe(0);
  });

  it("safely settles Thorn Patch cliff nudges and validates protocol gadget subsets & zero vectors", () => {
    const world = new SdfWorld(606, "emerald_spire", "duel");
    // Place critter & thorn patch right at a sharp coastal drop-off (x = 4, z = 4 -> open ocean outside)
    const critter = makeCritter({
      id: "cliff-victim",
      position: { x: 4.0, y: 10.0, z: 4.0 },
    });
    const events = applyGroundHazardsForCritter(
      world,
      [
        {
          id: "thorn-edge",
          type: "thorn_patch",
          position: { x: 4.5, y: 10.0, z: 4.5 },
          radius: 2.0,
          active: true,
        },
      ],
      critter,
      new Set<string>(),
      1.5,
    );
    expect(
      events.some(
        (e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "thorn_patch",
      ),
    ).toBe(true);
    // Settled off cliff instead of floating in open air at y = 10.35
    expect(critter.velocity).toEqual({ x: 0, y: 0, z: 0 });
    expect(critter.position.y).toBeLessThan(10.0);

    // Protocol validation checks
    expect(
      parseClientMessage({
        type: "UTILITY_ACTION",
        gadgetId: "vine_grapple",
        origin: { x: 1, y: 2, z: 3 },
        direction: { x: 0, y: 0, z: 0 },
      }),
    ).toBeNull();
    expect(
      parseClientMessage({
        type: "UTILITY_ACTION",
        gadgetId: "gale_mortar",
        origin: { x: 1, y: 2, z: 3 },
        direction: { x: 1, y: 0, z: 0 },
      }),
    ).toBeNull();
    expect(
      parseClientMessage({
        type: "UTILITY_ACTION",
        gadgetId: "mend_brew",
        origin: { x: 1, y: 2, z: 3 },
        direction: { x: 0, y: 0, z: 0 },
      }),
    ).not.toBeNull();
    expect(
      parseClientMessage({
        type: "UTILITY_ACTION",
        gadgetId: "sky_bomber_drop",
        origin: { x: 1, y: 2, z: 3 },
        direction: { x: 0, y: 0, z: 0 },
      }),
    ).not.toBeNull();
    expect(
      parseClientMessage({
        type: "FIRE_ACTION",
        gadgetId: "mend_brew",
        origin: { x: 1, y: 2, z: 3 },
        direction: { x: 1, y: 0, z: 0 },
        power: 0.5,
      }),
    ).toBeNull();
    expect(
      parseClientMessage({
        type: "RETREAT_BURROW",
        direction: { x: 0, y: 0, z: 0 },
      }),
    ).toBeNull();
    expect(
      parseClientMessage({
        type: "DRONE_NUDGE",
        windDelta: { x: 0, y: 5, z: 0 },
      }),
    ).toBeNull();
    expect(
      parseClientMessage({
        type: "CREATE_ROOM",
        playerName: "BonusCheck",
        species: "mole",
        bonusGadget: "gale_mortar",
      }),
    ).toBeNull();
    expect(
      parseClientMessage({
        type: "CREATE_ROOM",
        playerName: "BonusCheck",
        species: "mole",
        bonusGadget: "gravity_mine",
      }),
    ).not.toBeNull();

    // ServerMessage strict validation
    expect(
      parseServerMessage({
        type: "STATE_SNAPSHOT",
        state: { seed: Number.NaN, critters: [] },
      }),
    ).toBeNull();
    expect(
      parseServerMessage({
        type: "STATE_SNAPSHOT",
        state: { seed: 42, critters: ["not-an-object"] },
      }),
    ).toBeNull();
    expect(
      parseServerMessage({
        type: "ENGINE_EVENTS",
        events: [123],
      }),
    ).toBeNull();
  });
});

describe("Audit Fixes #2 — Physics, Ballistics & Apex Synergies (Section B)", () => {
  it("evaluates singularity_rift pull-then-nova sequentially so pulled critters take Stage 2 nova blast", () => {
    const world = new SdfWorld(707, "emerald_spire", "duel");
    const impactX = world.centerX;
    const impactZ = world.centerZ;
    const impactY = world.getSurfaceY(impactX, impactZ) ?? 12;

    // Victim stands 11.0m away: INSIDE pull radius (11.5m), OUTSIDE nova radius (10.5m)
    const victimX = impactX + 11.0;
    const victimY = world.getSurfaceY(victimX, impactZ) ?? impactY;
    const victim = makeCritter({
      id: "victim",
      position: { x: victimX, y: victimY, z: impactZ },
      hp: 200,
      maxHp: 200,
    });

    const sim = simulateShot(
      world,
      [victim],
      {
        shooterId: "shooter",
        gadgetId: "singularity_rift",
        origin: { x: impactX, y: impactY + 1.5, z: impactZ },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.2,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );

    const hit = sim.hits.find((h) => h.critterId === "victim");
    expect(hit).toBeDefined();
    // Pull-only damage at 11m would be ~5; being pulled inward into Stage 2 nova deals much more (~24+)!
    expect(hit?.damage ?? 0).toBeGreaterThan(20);
  });

  it("prevents cliff-wall embedding in settleCritterPosition and provides accurate computePreviewBlastRadius & simulateAimLandingPoint", () => {
    const world = new SdfWorld(808, "emerald_spire", "duel");
    // Find an open-air point directly beside the central spire cliff wall (off the N/S/E/W wall axes)
    const spireY = world.getSurfaceY(world.centerX, world.centerZ) ?? 16;
    const startX = world.centerX - 8.5;
    const startY = spireY - 3.0;
    const startZ = world.centerZ + 4.0;
    expect(world.isSolid(startX, startY, startZ)).toBe(false);
    const settled = settleCritterPosition(
      world,
      [],
      { x: startX, y: startY, z: startZ },
      { x: 18, y: -2, z: -6 },
      1.5,
    );
    // Final resting point must NOT be deeply embedded inside solid rock
    expect(
      world.sample(settled.position.x, settled.position.y + 0.5, settled.position.z),
    ).toBeGreaterThanOrEqual(-0.35);

    // computePreviewBlastRadius reflects mapScale, carveMultiplier, and weapon-specific radii
    const duelMortar = computePreviewBlastRadius("gale_mortar", "duel", 1.0);
    const grandMortar = computePreviewBlastRadius("gale_mortar", "grand", 1.0);
    const moleMortar = computePreviewBlastRadius("gale_mortar", "duel", 1.2);
    expect(grandMortar.visualRadius).toBeCloseTo(
      duelMortar.visualRadius * 1.35,
      3,
    );
    expect(moleMortar.visualRadius).toBeCloseTo(
      duelMortar.visualRadius * 1.2,
      3,
    );
    expect(computePreviewBlastRadius("acorn_nuke", "grand").damageRadius).toBe(
      18.5,
    );
    expect(computePreviewBlastRadius("acorn_nuke", "duel").damageRadius).toBe(
      14.5,
    );
    expect(
      computePreviewBlastRadius("singularity_rift", "duel").damageRadius,
    ).toBe(11.5);
    expect(
      computePreviewBlastRadius("gravity_mine", "duel").damageRadius,
    ).toBeGreaterThan(4.5);

    // simulateAimLandingPoint matches sampleAimArc endpoint
    const origin: Vec3 = { x: 14, y: 12, z: 14 };
    const direction: Vec3 = { x: 0.6, y: 0.7, z: 0.4 };
    const wind: Vec3 = { x: 2.1, y: 0, z: -1.4 };
    const arc = sampleAimArc(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.72, waterLevel: 1.5 },
      wind,
      false,
      1.5,
    );
    const fastEnd = simulateAimLandingPoint(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.72, waterLevel: 1.5 },
      wind,
      1.5,
    );
    const arcEnd = arc[arc.length - 1];
    expect(arcEnd).toBeDefined();
    if (arcEnd) {
      expect(fastEnd.x).toBeCloseTo(arcEnd.x, 5);
      expect(fastEnd.y).toBeCloseTo(arcEnd.y, 5);
      expect(fastEnd.z).toBeCloseTo(arcEnd.z, 5);
    }
  });

  it("handles quake_club in ballisticSolver and deals zero melee thorns reflection", () => {
    const world = new SdfWorld(909, "emerald_spire", "duel");
    const spawn = world.findSpawnPoints(1)[0] ?? {
      x: 15,
      y: 9,
      z: 15,
    };

    const defender = makeCritter({
      id: "p2",
      species: "hedgehog",
      position: { x: spawn.x + 1.8, y: spawn.y, z: spawn.z },
      hp: 150,
      maxHp: 150,
    });
    const attacker = makeCritter({
      id: "p1",
      species: "mole",
      position: { x: spawn.x, y: spawn.y, z: spawn.z },
      hp: 150,
      maxHp: 150,
    });

    const sim = simulateShot(
      world,
      [attacker, defender],
      {
        shooterId: "p1",
        gadgetId: "quake_club",
        origin: { x: spawn.x, y: spawn.y + 0.6, z: spawn.z },
        direction: { x: 1, y: 0, z: 0 },
        power: 0.85,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    expect(sim.hits.some((h) => h.critterId === "p2" && h.damage > 0)).toBe(true);
    // Zero melee thorns damage reflected back onto attacker
    expect(sim.hits.some((h) => h.critterId === "p1")).toBe(false);

    // ballisticSolver direct-aim early return for quake_club
    const solved = solveBallisticAim(world, {
      origin: { x: spawn.x, y: spawn.y + 0.6, z: spawn.z },
      target: { x: spawn.x + 3.5, y: spawn.y + 0.6, z: spawn.z },
      gadgetId: "quake_club",
      wind: { x: 4, y: 0, z: 4 },
      arcMode: "lob",
    });
    expect(solved.solved).toBe(true);
    expect(solved.arcModeUsed).toBe("direct");
    expect(solved.errorMeters).toBeLessThan(0.1);
  });

  it("applies mechanical passives for blitz_raider (+15% KB), predator_crest (+14% dmg), tunnel_sapper (+20% retreat), and siege_sniper (+10% dmg at >= 22m)", () => {
    // 1. tunnel_sapper: +20% retreat move distance
    const baseRetreat = computeRetreatMoveDistance("duel", "mole", {
      offense: "burrow_claws",
    });
    const sapperRetreat = computeRetreatMoveDistance("duel", "mole", {
      offense: "burrow_claws",
      crest: "predator_crest",
    });
    expect(sapperRetreat).toBeCloseTo(baseRetreat * 1.2, 4);

    // 2. predator_crest (+14% dmg) and blitz_raider (+15% KB stacking with rocket_pack +15% KB)
    const world = new SdfWorld(1010, "emerald_spire", "duel");
    const sp = world.findSpawnPoints(1)[0] ?? { x: 14, y: 9, z: 14 };
    const target = makeCritter({
      id: "victim",
      position: { ...sp },
      hp: 150,
      maxHp: 150,
    });
    const baseShot = simulateShot(
      world,
      [target],
      {
        shooterId: "s",
        gadgetId: "gale_mortar",
        origin: { x: sp.x, y: sp.y + 1.5, z: sp.z },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.2,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const predatorShot = simulateShot(
      world,
      [target],
      {
        shooterId: "s",
        gadgetId: "gale_mortar",
        origin: { x: sp.x, y: sp.y + 1.5, z: sp.z },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.2,
        species: "mole",
        equipped: { crest: "predator_crest" },
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const blitzShot = simulateShot(
      world,
      [target],
      {
        shooterId: "s",
        gadgetId: "gale_mortar",
        origin: { x: sp.x, y: sp.y + 1.5, z: sp.z },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.2,
        species: "mole",
        equipped: { back: "rocket_pack", legs: "strider_spurs" },
        apex: "blitz_raider",
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const normDmg = baseShot.hits[0]?.damage ?? 0;
    const predDmg = predatorShot.hits[0]?.damage ?? 0;
    expect(normDmg).toBeGreaterThan(40);
    expect(predDmg).toBeGreaterThan(normDmg);

    const baseKb = Math.hypot(
      baseShot.hits[0]?.knockbackVelocity.x ?? 0,
      baseShot.hits[0]?.knockbackVelocity.y ?? 0,
      baseShot.hits[0]?.knockbackVelocity.z ?? 0,
    );
    const blitzKb = Math.hypot(
      blitzShot.hits[0]?.knockbackVelocity.x ?? 0,
      blitzShot.hits[0]?.knockbackVelocity.y ?? 0,
      blitzShot.hits[0]?.knockbackVelocity.z ?? 0,
    );
    expect(blitzKb).toBeGreaterThan(baseKb * 1.25);

    // 3. siege_sniper: +10% damage on long-range hits (>= 22m)
    const spawns = world.findSpawnPoints(2);
    const s0 = spawns[0] ?? sp;
    const s1 = spawns[1] ?? { x: sp.x + 25, y: sp.y, z: sp.z };
    const longTarget = makeCritter({
      id: "far",
      position: { ...s1 },
      hp: 150,
      maxHp: 150,
    });
    const longDist = Math.hypot(s1.x - s0.x, s1.y - s0.y, s1.z - s0.z);
    expect(longDist).toBeGreaterThanOrEqual(22);

    const standardLong = simulateShot(
      world,
      [longTarget],
      {
        shooterId: "s",
        gadgetId: "seeker_firefly",
        origin: { x: s0.x, y: s0.y + 1.5, z: s0.z },
        direction: { x: 0, y: 1, z: 0 },
        power: 0.6,
        droneTarget: { x: s1.x, y: s1.y + 0.5, z: s1.z },
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const sniperLong = simulateShot(
      world,
      [longTarget],
      {
        shooterId: "s",
        gadgetId: "seeker_firefly",
        origin: { x: s0.x, y: s0.y + 1.5, z: s0.z },
        direction: { x: 0, y: 1, z: 0 },
        power: 0.6,
        droneTarget: { x: s1.x, y: s1.y + 0.5, z: s1.z },
        species: "mole",
        equipped: { crest: "optic_visor" },
        apex: "siege_sniper",
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const stdLongDmg = standardLong.hits[0]?.damage ?? 0;
    const snpLongDmg = sniperLong.hits[0]?.damage ?? 0;
    expect(stdLongDmg).toBeGreaterThan(40);
    expect(snpLongDmg).toBeGreaterThan(stdLongDmg);
  });
});

describe("Audit Fixes #2 — SDF, Carve Compactor, Math & Bot AI (Sections C & D)", () => {
  it("deduplicates equal-radius spheres and earlier/later subsumed carves in compactCarveLog, exports isFiniteVec3, and probes dry surfaces quickly", () => {
    expect(isFiniteVec3({ x: 1, y: 2, z: 3 })).toBe(true);
    expect(isFiniteVec3({ x: 1, y: Number.NaN, z: 3 })).toBe(false);

    const eqA: CarveOp = {
      shape: "sphere",
      center: { x: 15, y: 8, z: 15 },
      radius: 3.0,
    };
    const eqB: CarveOp = {
      shape: "sphere",
      center: { x: 15, y: 8, z: 15 },
      radius: 3.0,
    };
    const inner: CarveOp = {
      shape: "sphere",
      center: { x: 15.2, y: 8, z: 15 },
      radius: 1.5,
    };
    expect(isCarveSubsumedBySphere(eqA, eqB)).toBe(true);
    expect(compactCarveLog([eqA, eqB])).toEqual([eqA]);
    // Earlier large sphere subsumes later smaller sphere too!
    expect(compactCarveLog([eqA, inner])).toEqual([eqA]);

    const world = new SdfWorld(1212, "canyon_arch", "duel");
    const dryPts = world.findDrySurfacePoints(6, 1.5, 4.5, 11);
    expect(dryPts.length).toBeGreaterThanOrEqual(4);
    for (const pt of dryPts) {
      expect(pt.y).toBeGreaterThan(1.75);
      expect(isFiniteVec3(pt)).toBe(true);
    }
  });

  it("enforces Bot AI weapon-specific self-blast safety, respects Mend Brew 2/round cap, and avoids prism_wall", () => {
    // 1. Bot shop purchase respects mendBrewPurchasedThisRound === 2 cap
    const richBot = makeCritter({
      coins: 500,
      loadout: [
        "gale_mortar",
        "spore_burst",
        "burrow_bore",
        "mend_brew",
        "seeker_firefly",
        "quake_club",
      ],
      gadgetCharges: makeCharges({ mend_brew: 0 }),
      mendBrewPurchasedThisRound: 2,
    });
    const nextBuy = chooseBotShopPurchase(richBot);
    expect(nextBuy?.gadgetId).not.toBe("mend_brew");
    expect(chooseBotStartingLoadout("mole")).toContain("gale_mortar");

    // 2. Self-blast safety: acorn_nuke avoided at 11.5m Duel (< 15m safe radius)
    const world = new SdfWorld(5150, "emerald_spire", "duel");
    const botX = world.centerX - 10;
    const botZ = world.centerZ;
    const botY = world.getSurfaceY(botX, botZ) ?? 10;
    const midEnemyX = botX + 11.5; // < 15m nuke safe radius
    const midEnemyY = world.getSurfaceY(midEnemyX, botZ) ?? botY;

    const state: MatchState = {
      matchId: "bot-audit-2",
      roomCode: "BOT2",
      seed: 5150,
      theme: "emerald_spire",
      mode: "ffa",
      mapScale: "duel",
      phase: "ACTIVE",
      round: 5,
      maxRounds: 5,
      turnNumber: 4,
      activeCritterId: "bot-1",
      activePlayerId: "bot-1",
      phaseTimerMs: 28000,
      phaseTimeRemainingSec: 28,
      waterLevel: 2.5,
      floodTargetWaterLevel: null,
      matchEndReason: null,
      wind: { x: 0, y: 0, z: 0 },
      critters: [
        makeCritter({
          id: "bot-1",
          isBot: true,
          position: { x: botX, y: botY, z: botZ },
          hp: 70,
          maxHp: 150,
          moveStamina: 0,
          loadout: ["gale_mortar", "mend_brew"],
          overdriveGadget: "acorn_nuke",
          gadgetCharges: makeCharges({ acorn_nuke: 1, mend_brew: 1 }),
        }),
        makeCritter({
          id: "p2",
          seatIndex: 1,
          position: { x: midEnemyX, y: midEnemyY, z: botZ },
        }),
      ],
      evoPods: [],
      hazards: [],
      pendingDrafts: [],
      carveLog: [],
      scores: { "bot-1": 0, p2: 0 },
      teamScores: { A: 0, B: 0 },
      winnerId: null,
      winnerTeam: null,
      roundWinners: [],
    };

    const plan = planBotTurn(state, world, "bot-1");
    // Must NOT nuke itself at 11.5m (< 15m safe Duel radius)
    expect(plan.gadgetId).not.toBe("acorn_nuke");
    // Still heals with mend_brew when <= 65% HP
    expect(
      plan.preUtilities?.some((u) => u.gadgetId === "mend_brew") ?? false,
    ).toBe(true);
  });
});
