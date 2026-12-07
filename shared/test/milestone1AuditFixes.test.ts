import { describe, expect, it } from "vitest";
import {
  applyGroundHazardsForCritter,
  pruneSubmergedHazards,
  resolveBarrelChainDetonations,
} from "../src/hazards.js";
import {
  CRITTER_HEIGHT_CENTER,
  GRAND_CARVE_MULTIPLIER,
  MatchEngine,
  SdfWorld,
  compactCarveLog,
  computeGrappleReach,
  createDefaultGadgetCharges,
  directionFromYawPitch,
  isCarveSubsumedBySphere,
  isEnemyCritter,
  isUtilityGadget,
  parseClientMessage,
  parseServerMessage,
  planBotTurn,
  sampleAimArc,
  settleCritterPosition,
  simulateAimLandingPoint,
  simulateShot,
  type CarveOp,
  type CritterState,
  type HazardState,
  type MatchState,
} from "../src/index.js";

function makeTestCritter(overrides: Partial<CritterState> = {}): CritterState {
  return {
    id: "c1",
    name: "Critter 1",
    species: "norway_rat",
    isBot: false,
    team: null,
    seatIndex: 0,
    connected: true,
    position: { x: 30, y: 12, z: 30 },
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
    gadgetCharges: createDefaultGadgetCharges(),
    overdriveGadget: null,
    roundShieldRemaining: 0,
    kills: 0,
    damageDealt: 0,
    podsCollected: 0,
    score: 0,
    droneNudgeUsedThisTurn: false,
    retreatBurrowUsedThisTurn: false,
    skyBomberDropUsedThisTurn: false,
    grappleUsedThisTurn: false,
    actedThisRound: true,
    colorIndex: 0,
    color: "#f97316",
    ...overrides,
  };
}

describe("Milestone 1 Audit Fixes — SDF, Carve Compaction & Shared Exports", () => {
  it("exports shared constants and helpers from @critter/shared", () => {
    expect(GRAND_CARVE_MULTIPLIER).toBe(1.35);
    expect(CRITTER_HEIGHT_CENTER).toBe(0.5);

    const dir = directionFromYawPitch(Math.PI / 2, 0);
    expect(dir.x).toBeCloseTo(1, 5);
    expect(dir.y).toBeCloseTo(0, 5);
    expect(dir.z).toBeCloseTo(0, 5);

    expect(
      isEnemyCritter(
        { id: "a", team: "A" },
        { id: "b", team: "A" },
        "2v2",
      ),
    ).toBe(false);
    expect(
      isEnemyCritter(
        { id: "a", team: "A" },
        { id: "c", team: "B" },
        "2v2",
      ),
    ).toBe(true);
    expect(
      isEnemyCritter(
        { id: "a", team: "A" },
        { id: "b", team: "A" },
        "ffa",
      ),
    ).toBe(true);
    expect(
      isEnemyCritter(
        { id: "a", team: "A" },
        { id: "a", team: "A" },
        "ffa",
      ),
    ).toBe(false);

    expect(computeGrappleReach("duel", "mole")).toBeCloseTo(18.0, 4);
    expect(computeGrappleReach("grand", "glider_squirrel")).toBeGreaterThan(26.0);

    expect(isUtilityGadget("vine_grapple")).toBe(true);
    expect(isUtilityGadget("prism_wall")).toBe(true);
    expect(isUtilityGadget("mend_brew")).toBe(true);
    expect(isUtilityGadget("gale_mortar")).toBe(false);
  });

  it("rejects open-air carves inside grid bounds, tracks monotonic carveRev, and compacts subsumed carves including end-less capsules", () => {
    const world = new SdfWorld(404, "emerald_spire", "duel");
    expect(world.carveRev).toBe(0);

    // Pick an in-bounds open-air point well above the ocean outside the island
    const openAirCenter = { x: 5.0, y: 20.0, z: 5.0 };
    expect(world.isSolid(openAirCenter.x, openAirCenter.y, openAirCenter.z)).toBe(false);
    const valBefore = world.sample(openAirCenter.x, openAirCenter.y, openAirCenter.z);

    const openAirDirty = world.applyCarve({
      center: openAirCenter,
      radius: 3.0,
      shape: "sphere",
    });
    expect(openAirDirty).toEqual([]);
    expect(world.getCarveLog()).toHaveLength(0);
    expect(world.carveRev).toBe(0);
    // Air voxel SDF gradient must remain untouched
    expect(world.sample(openAirCenter.x, openAirCenter.y, openAirCenter.z)).toBeCloseTo(
      valBefore,
      6,
    );

    // Subterranean small carve followed by engulfing larger carve compacts carveLog cleanly
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (!sp) return;
    const rockCenter = { x: sp.x, y: Math.max(3.0, sp.y - 2.0), z: sp.z };

    const d1 = world.applyCarve({ center: rockCenter, radius: 1.8, shape: "sphere" });
    expect(d1.length).toBeGreaterThan(0);
    expect(world.carveRev).toBe(1);
    expect(world.getCarveLog()).toHaveLength(1);

    const d2 = world.applyCarve({ center: rockCenter, radius: 4.5, shape: "sphere" });
    expect(d2.length).toBeGreaterThan(0);
    expect(world.carveRev).toBe(2);
    // Larger sphere subsumes the smaller sphere cleanly!
    expect(world.getCarveLog()).toHaveLength(1);
    expect(world.getCarveLog()[0]?.radius).toBe(4.5);

    // End-less capsule is treated identically to a sphere in carveCompactor
    const endlessCapsule: CarveOp = {
      center: { x: 20, y: 8, z: 20 },
      radius: 1.5,
      shape: "capsule",
    };
    const engulfingSphere: CarveOp = {
      center: { x: 20.1, y: 8, z: 20 },
      radius: 4.0,
      shape: "sphere",
    };
    expect(isCarveSubsumedBySphere(engulfingSphere, endlessCapsule)).toBe(true);
    expect(compactCarveLog([endlessCapsule, engulfingSphere])).toEqual([
      engulfingSphere,
    ]);
  });
});

describe("Milestone 1 Audit Fixes — Physics & Gadget Edge Cases", () => {
  it("settles high-velocity vertical knockback without stranding mid-air and guards non-finite inputs", () => {
    const world = new SdfWorld(77, "emerald_spire", "duel");
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (!sp) return;

    // Launch straight up at MAX_KB_SPEED = 34 m/s (hang time ~3.8s > old 3.2s cap!)
    const settled = settleCritterPosition(
      world,
      [],
      { x: sp.x, y: sp.y, z: sp.z },
      { x: 0, y: 34.0, z: 0 },
      1.5,
    );
    expect(settled.drowned).toBe(false);
    // Must land on solid ground, not strand mid-air!
    expect(
      world.isSolid(settled.position.x, settled.position.y - 0.5, settled.position.z),
    ).toBe(true);

    // Non-finite startPos / initialVel must never produce NaN coordinates
    const badStart = settleCritterPosition(
      world,
      [],
      { x: Number.NaN, y: 10, z: 10 },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    expect(Number.isFinite(badStart.position.x)).toBe(true);
    expect(Number.isFinite(badStart.position.y)).toBe(true);
    expect(badStart.drowned).toBe(true);

    const badVel = settleCritterPosition(
      world,
      [],
      { x: sp.x, y: sp.y, z: sp.z },
      { x: Number.POSITIVE_INFINITY, y: Number.NaN, z: 0 },
      1.5,
    );
    expect(Number.isFinite(badVel.position.x)).toBe(true);
    expect(Number.isFinite(badVel.position.y)).toBe(true);
    expect(Number.isFinite(badVel.position.z)).toBe(true);
  });

  it("mirrors spore_burst single terrain bounce in sampleAimArc and simulateAimLandingPoint to match simulateShot", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (!sp) return;

    const origin = { x: sp.x, y: sp.y + 0.8, z: sp.z };
    const toCenterX = world.centerX - sp.x;
    const toCenterZ = world.centerZ - sp.z;
    const len = Math.hypot(toCenterX, toCenterZ) || 1;
    const direction = {
      x: (toCenterX / len) * 0.8,
      y: 0.6,
      z: (toCenterZ / len) * 0.8,
    };
    const wind = { x: 1.0, y: 0, z: -0.5 };

    const arc = sampleAimArc(
      world,
      { gadgetId: "spore_burst", origin, direction, power: 0.5, waterLevel: 1.5 },
      wind,
      false,
    );
    const fastLanding = simulateAimLandingPoint(
      world,
      { gadgetId: "spore_burst", origin, direction, power: 0.5, waterLevel: 1.5 },
      wind,
    );
    const sim = simulateShot(
      world,
      [],
      {
        shooterId: "s1",
        gadgetId: "spore_burst",
        origin,
        direction,
        power: 0.5,
        species: "mole",
        equipped: {},
        apex: null,
      },
      wind,
      1.5,
    );

    const arcEnd = arc[arc.length - 1];
    const simSplit = sim.path[sim.path.length - 1];
    expect(arcEnd).toBeDefined();
    expect(simSplit).toBeDefined();
    if (arcEnd && simSplit) {
      expect(
        Math.hypot(arcEnd.x - fastLanding.x, arcEnd.y - fastLanding.y, arcEnd.z - fastLanding.z),
      ).toBeLessThan(0.05);
      expect(
        Math.hypot(arcEnd.x - simSplit.x, arcEnd.y - simSplit.y, arcEnd.z - simSplit.z),
      ).toBeLessThan(0.25);
    }
  });

  it("prevents high-speed projectile tunneling through critters on Grand maps via segment sweep", () => {
    const world = new SdfWorld(88, "emerald_spire", "grand");
    // Place target in open air at y = 30 directly along +X firing line, 10.52m from origin
    // At speed 42 m/s and SIM_DT = 0.025, step length is 1.05m (so endpoint steps skip over a 0.55m radius sphere!)
    const origin = { x: 40, y: 30, z: 72 };
    // Compute exact midpoint between step 10 and step 11 at power=1.0 (42 m/s) for horizontal burrow_bore (0.25g)
    const targetDist = 10.5 * 40.0 * 0.025; // halfway between step 10 and step 11 (burrow_bore grand max = 40 m/s)
    const tMid = 10.5 * 0.025;
    const dropY = 0.5 * 18.0 * 0.25 * tMid * (tMid + 0.025);
    const target = makeTestCritter({
      id: "target",
      position: {
        x: origin.x + targetDist,
        y: origin.y - dropY - CRITTER_HEIGHT_CENTER,
        z: origin.z,
      },
    });

    const sim = simulateShot(
      world,
      [target],
      {
        shooterId: "shooter",
        gadgetId: "burrow_bore",
        origin,
        direction: { x: 1, y: 0, z: 0 },
        power: 1.0,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );

    expect(sim.hits.some((h) => h.critterId === "target")).toBe(true);
  });

  it("excludes shooter from Twin Shoulder Pod direct-hit trigger and checks center impact for multi-impact weapons", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (!sp) return;

    // Shooter fires mortar straight at own feet with twin_pod -> must NOT trigger bonus mini-dart on self!
    const shooter = makeTestCritter({
      id: "shooter",
      position: { x: sp.x, y: sp.y, z: sp.z },
      equipped: { offense: "twin_pod" },
    });
    const selfSim = simulateShot(
      world,
      [shooter],
      {
        shooterId: "shooter",
        gadgetId: "gale_mortar",
        origin: { x: sp.x, y: sp.y + 0.6, z: sp.z },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.2,
        species: "norway_rat",
        equipped: { offense: "twin_pod" },
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    expect(selfSim.impacts).toHaveLength(1);

    // Thunder Barrage center bolt (impacts[2]) directly hits enemy -> triggers Twin Shoulder Pod!
    const cx = world.centerX;
    const cz = world.centerZ;
    const cy = world.getSurfaceY(cx, cz) ?? 12;
    const enemy = makeTestCritter({
      id: "enemy",
      position: { x: cx, y: cy, z: cz },
    });
    const thunderSim = simulateShot(
      world,
      [enemy],
      {
        shooterId: "shooter",
        gadgetId: "thunder_barrage",
        origin: { x: cx, y: cy + 4.0, z: cz },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.2,
        species: "norway_rat",
        equipped: { offense: "twin_pod" },
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    // 5 thunder bolts + 1 Twin Shoulder Pod mini-dart = 6 impacts
    expect(thunderSim.impacts).toHaveLength(6);
    expect(thunderSim.impacts[5]?.baseDamage).toBe(12);
  });

  it("does not decay diminishing-returns subHitCount on Aegis Crest shield-absorbed hits and reports shieldHitsAbsorbed", () => {
    const world = new SdfWorld(707, "emerald_spire", "duel");
    const cx = world.centerX;
    const cz = world.centerZ;
    const cy = world.getSurfaceY(cx, cz) ?? 12;

    const unshielded = makeTestCritter({
      id: "u",
      position: { x: cx, y: cy, z: cz },
      hp: 300,
      maxHp: 300,
      roundShieldRemaining: 0,
    });
    const shielded = makeTestCritter({
      id: "s",
      position: { x: cx, y: cy, z: cz },
      hp: 300,
      maxHp: 300,
      roundShieldRemaining: 2,
    });

    const sim = simulateShot(
      world,
      [unshielded, shielded],
      {
        shooterId: "shooter",
        gadgetId: "meteor_swarm",
        origin: { x: cx, y: cy + 3.0, z: cz },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.2,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );

    const sHit = sim.hits.find((h) => h.critterId === "s");
    expect(sHit).toBeDefined();
    expect(sHit?.shieldAbsorbed).toBe(true);
    expect(sHit?.shieldHitsAbsorbed).toBe(2);
  });

  it("stops burrow_bore tunnel extrusion on waterLevel and wall exit", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (!sp) return;

    // Fire burrow_bore straight downward into shallow terrain above waterLevel = sp.y - 1.0
    const waterLevel = sp.y - 0.8;
    const sim = simulateShot(
      world,
      [],
      {
        shooterId: "shooter",
        gadgetId: "burrow_bore",
        origin: { x: sp.x, y: sp.y + 1.5, z: sp.z },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.4,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      waterLevel,
    );
    const impact = sim.impacts[0];
    expect(impact).toBeDefined();
    if (impact) {
      expect(impact.position.y).toBeGreaterThanOrEqual(waterLevel + 0.05);
    }
  });

  it("keeps singularity_rift Stage 2 nova active even if Stage 1 pull contacts water", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    // Place impact right at island edge over water (waterLevel = 10.0) so Stage 1 pulls victim to waterLevel
    const cx = world.centerX;
    const cz = world.centerZ;
    const cy = world.getSurfaceY(cx, cz) ?? 12;
    const highWater = cy - 0.5;
    // Carve a water-filled pit beside (cx, cz) so the orb impacts solid rock at (cx, cy, cz)
    // while Stage 1 pull drags the victim from cx + 4.0 straight into the pit below highWater!
    world.applyCarve({
      center: { x: cx + 2.6, y: cy - 0.8, z: cz },
      radius: 2.0,
      shape: "sphere",
    });
    const vx = cx + 4.4;
    const vy = world.getSurfaceY(vx, cz) ?? cy;
    const victim = makeTestCritter({
      id: "victim",
      position: { x: vx, y: vy, z: cz },
      hp: 200,
      maxHp: 200,
    });
    const sim = simulateShot(
      world,
      [victim],
      {
        shooterId: "shooter",
        gadgetId: "singularity_rift",
        origin: { x: cx, y: cy + 3.0, z: cz },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.2,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      highWater,
    );
    const hit = sim.hits.find((h) => h.critterId === "victim");
    expect(hit).toBeDefined();
    expect(hit?.drowned).toBe(true);
    // Stage 1 pull alone deals max ~22 dmg; Stage 2 nova adds up to 84 dmg -> total must be > 45!
    expect(hit?.damage ?? 0).toBeGreaterThan(45);
  });
});

describe("Milestone 1 Audit Fixes — Hazards, MatchEngine, Protocol & Bot AI", () => {
  it("settles Steam Geyser launches deterministically when settleGeyserLanding is enabled", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (!sp) return;

    const critter = makeTestCritter({
      id: "bot-1",
      isBot: true,
      position: { x: sp.x, y: sp.y, z: sp.z },
      hp: 150,
    });
    const hazards: HazardState[] = [
      {
        id: "geyser-1",
        type: "steam_geyser",
        position: { x: sp.x, y: sp.y, z: sp.z },
        radius: 1.7,
        active: true,
      },
    ];
    const evs = applyGroundHazardsForCritter(
      world,
      hazards,
      critter,
      new Set<string>(),
      1.5,
      {
        critters: [critter],
        settleGeyserLanding: true,
      },
    );
    expect(
      evs.some((e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "steam_geyser"),
    ).toBe(true);
    // Critter must have settled onto ground (or drowned if over ocean), NOT levitating 9m in mid-air!
    if (critter.alive) {
      expect(
        world.isSolid(critter.position.x, critter.position.y - 0.55, critter.position.z),
      ).toBe(true);
      expect(critter.hp).toBe(150); // Zero fall damage on geyser cushion!
    }
  });

  it("applies Turn-1 Opening Guard (0.65x) to Blast Barrels & Spark Mines and lets blasts detonate Spark Mines", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (!sp) return;

    const shooter = makeTestCritter({ id: "shooter", position: { x: sp.x + 15, y: sp.y, z: sp.z } });
    const unacted = makeTestCritter({
      id: "unacted",
      position: { x: sp.x + 1.0, y: sp.y, z: sp.z },
      actedThisRound: false,
      hp: 200,
      maxHp: 200,
    });
    const acted = makeTestCritter({
      id: "acted",
      position: { x: sp.x + 1.0, y: sp.y, z: sp.z },
      actedThisRound: true,
      hp: 200,
      maxHp: 200,
    });

    const hazards: HazardState[] = [
      {
        id: "mine-1",
        type: "spark_mine",
        position: { x: sp.x, y: sp.y, z: sp.z },
        radius: 2.4,
        active: true,
        armed: false,
      },
    ];

    // Projectile impact near spark_mine detonates it!
    const evs = resolveBarrelChainDetonations({
      world,
      hazards,
      critters: [shooter, unacted, acted],
      shooter,
      initialImpacts: [
        {
          time: 0.5,
          position: { x: sp.x + 1.5, y: sp.y, z: sp.z },
          carveOp: null,
          damageRadius: 3.5,
          baseDamage: 40,
          knockback: 10,
        },
      ],
      waterLevel: 1.5,
      areTeammates: () => false,
      onEnemyKo: () => [],
    });

    expect(
      evs.some((e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "spark_mine"),
    ).toBe(true);
    expect(hazards[0]?.active).toBe(false);
    // Unacted critter takes ~0.65x less blast damage than acted critter
    const unactedDmg = 200 - unacted.hp;
    const actedDmg = 200 - acted.hp;
    expect(unactedDmg).toBeGreaterThan(0);
    expect(unactedDmg).toBeLessThan(actedDmg);
  });

  it("prunes unsupported Story-1 hazards beneath arches via local !world.isSolid(y - 1.0)", () => {
    const world = new SdfWorld(77, "twin_pillars", "duel");
    // Find a point underneath an elevated sky-deck where getSurfaceY is high (deck2) while y=6 is open air!
    const hx = world.centerX - 11.0;
    const hz = world.centerZ;
    const topY = world.getSurfaceY(hx, hz);
    expect(topY).not.toBeNull();
    if (topY === null) return;
    // Place hazard floating in mid-air beneath the sky-deck (air at y-1.0)
    const floatingY = topY - 4.0;
    if (!world.isSolid(hx, floatingY - 1.0, hz)) {
      const hazards: HazardState[] = [
        {
          id: "h-float",
          type: "blast_barrel",
          position: { x: hx, y: floatingY, z: hz },
          radius: 1.4,
          active: true,
        },
      ];
      pruneSubmergedHazards(world, hazards, 1.5);
      expect(hazards[0]?.active).toBe(false);
    }
  });

  it("closes MatchEngine applyMove stamina-0 climb, wall-tunneling, and airborne fallPeakY reset exploits", () => {
    const engine = new MatchEngine({
      seed: 42,
      theme: "emerald_spire",
      mode: "ffa",
      players: [
        { id: "p1", name: "One", species: "mole" },
        { id: "p2", name: "Two", species: "badger" },
      ],
    });
    const rawCritters = (engine as unknown as { critters: CritterState[] }).critters;
    const p1 = rawCritters.find((c) => c.id === "p1");
    expect(p1).toBeDefined();
    if (!p1) return;

    // 1. Stamina 0 must block vertical climbing
    const startY = p1.position.y;
    p1.moveStamina = 0;
    engine.applyMove("p1", { x: p1.position.x, y: startY + 8.0, z: p1.position.z }, 0, 0);
    expect(engine.getCritter("p1")?.position.y ?? 999).toBeLessThanOrEqual(startY + 0.2);

    // 2. Wall-tunneling across solid bastion wall must be blocked
    p1.moveStamina = 100;
    const wallY = engine.world.getSurfaceY(engine.world.centerX, engine.world.centerZ - 14) ?? 16;
    const testY = Math.min(wallY - 3.5, 11.0);
    // Place p1 on west side of north bastion wall (x = centerX - 4) and try to teleport to east side (x = centerX + 4)
    const westPos = { x: engine.world.centerX - 4.0, y: testY, z: engine.world.centerZ - 14.0 };
    const eastPos = { x: engine.world.centerX + 4.0, y: testY, z: engine.world.centerZ - 14.0 };
    if (
      !engine.world.isSolid(westPos.x, westPos.y + 0.5, westPos.z) &&
      !engine.world.isSolid(eastPos.x, eastPos.y + 0.5, eastPos.z) &&
      engine.world.isSolid(engine.world.centerX, testY + 0.5, engine.world.centerZ - 14.0) &&
      engine.world.isSolid(engine.world.centerX, testY + 1.3, engine.world.centerZ - 14.0)
    ) {
      p1.position = { ...westPos };
      engine.applyMove("p1", eastPos, 0, 0);
      expect(engine.getCritter("p1")?.position.x).toBeCloseTo(westPos.x, 3);
    }

    // 3. Airborne horizontal step > 3.5m must NOT reset fallPeakY to evade fall damage
    const sp = engine.world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (!sp) return;
    p1.moveStamina = 100;
    p1.hp = 150;
    p1.position = { x: sp.x, y: sp.y + 12.0, z: sp.z };
    // Airborne step horizontally by 4.0m while falling
    engine.applyMove("p1", { x: sp.x + 1.0, y: sp.y + 11.5, z: sp.z }, 0, 0);
    engine.applyMove("p1", { x: sp.x + 5.0, y: sp.y + 5.0, z: sp.z }, 0, 0);
    const landSurf = engine.world.getSurfaceY(sp.x + 5.0, sp.z);
    if (landSurf !== null && sp.y + 12.0 - landSurf > 8.5) {
      engine.applyMove("p1", { x: sp.x + 5.0, y: landSurf, z: sp.z }, 0, 0);
      expect(engine.getCritter("p1")?.hp ?? 150).toBeLessThan(150);
    }
  });

  it("blocks grounded sky_bomber_drop, fixes round timeout double-turn, emits ROUND_ENDED on ko_limit, and clamps constructor timers", () => {
    const engine = new MatchEngine({
      seed: 303,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 3,
      roundDurationSec: 30,
      turnDurationMs: -500,
      retreatDurationMs: Number.NaN,
      players: [
        { id: "p1", name: "Bomber", species: "glider_squirrel" },
        { id: "p2", name: "Rival", species: "badger" },
      ],
    });
    // Constructor clamped invalid timers
    expect(engine.getSnapshot().phaseTimeRemainingSec).toBeGreaterThanOrEqual(1.0);

    // Grounded sky_bomber_drop must be rejected!
    const rawCritters = (engine as unknown as { critters: CritterState[] }).critters;
    const p1 = rawCritters.find((c) => c.id === "p1");
    expect(p1).toBeDefined();
    if (!p1) return;
    p1.equipped = { back: "glider_wings", offense: "twin_pod" };
    p1.apex = "sky_bomber";
    const groundedEvs = engine.applyUtility("p1", {
      gadgetId: "sky_bomber_drop",
      direction: { x: 0, y: -1, z: 0 },
    });
    expect(groundedEvs).toHaveLength(0);

    // Round expires during RETREAT (p1 already fired!) -> Round 2 must NOT give p1 a double turn!
    const engine2 = new MatchEngine({
      seed: 304,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 3,
      roundDurationSec: 40,
      turnDurationMs: 25000,
      players: [
        { id: "p1", name: "One", species: "mole" },
        { id: "p2", name: "Two", species: "badger" },
      ],
    });
    expect(engine2.getActivePlayerId()).toBe("p1");
    engine2.applyFire("p1", {
      gadgetId: "gale_mortar",
      direction: { x: 0.4, y: 0.9, z: 0 },
      power: 0.25,
    });
    engine2.completeResolving();
    expect(engine2.getPhase()).toBe("RETREAT");
    // Expire round clock while p1 is in RETREAT
    engine2.tick(45);
    expect(engine2.getPhase()).toBe("ROUND_DRAFT");
    for (const d of engine2.getSnapshot().pendingDrafts) {
      if (d.options[0]) engine2.applyMutationPick(d.playerId, d.options[0]);
    }
    expect(engine2.getSnapshot().round).toBe(2);
    // p1 already took their turn in Round 1 -> Round 2 must advance to p2 (no double turn!)
    expect(engine2.getActivePlayerId()).toBe("p2");

    // concludeMatchByKoLimit emits ROUND_ENDED before MATCH_ENDED
    const raw2 = (engine2 as unknown as { critters: CritterState[] }).critters;
    const p2Critter = raw2.find((c) => c.id === "p2");
    if (p2Critter) {
      p2Critter.kills = 3;
      const evs = engine2.tick(45);
      const roundIdx = evs.findIndex((e) => e.type === "ROUND_ENDED");
      const matchIdx = evs.findIndex((e) => e.type === "MATCH_ENDED");
      expect(roundIdx).toBeGreaterThanOrEqual(0);
      expect(matchIdx).toBeGreaterThan(roundIdx);
    }
  });

  it("hardens parseServerMessage and supports LEAVE_ROOM & CHARGE_START client messages", () => {
    expect(parseClientMessage({ type: "LEAVE_ROOM" })).toEqual({ type: "LEAVE_ROOM" });
    expect(parseClientMessage({ type: "CHARGE_START" })).toEqual({ type: "CHARGE_START" });
    expect(
      parseClientMessage({ type: "CHARGE_START", gadgetId: "gale_mortar" }),
    ).toEqual({ type: "CHARGE_START", gadgetId: "gale_mortar" });
    expect(
      parseClientMessage({ type: "CHARGE_START", gadgetId: "bogus" }),
    ).toBeNull();

    // Malformed STATE_SNAPSHOT missing required nested fields must be rejected
    expect(
      parseServerMessage({
        type: "STATE_SNAPSHOT",
        state: { seed: 42, critters: [] },
      }),
    ).toBeNull();

    // Malformed LOBBY_UPDATED missing roomCode/theme/mode must be rejected
    expect(
      parseServerMessage({
        type: "LOBBY_UPDATED",
        lobby: { players: [] },
      }),
    ).toBeNull();

    // Malformed ENGINE_EVENTS with unknown event type must be rejected
    expect(
      parseServerMessage({
        type: "ENGINE_EVENTS",
        events: [{ type: "UNKNOWN_BOGUS_EVENT" }],
      }),
    ).toBeNull();

    // Valid ENGINE_EVENTS passes cleanly
    expect(
      parseServerMessage({
        type: "ENGINE_EVENTS",
        events: [{ type: "WATER_ROSE", waterLevel: 2.5 }],
      }),
    ).not.toBeNull();
  });

  it("prevents Bot AI from firing blast/Overdrive shots onto 2v2 teammates and prioritizes high ground in Flood", () => {
    const world = new SdfWorld(5150, "emerald_spire", "duel");
    const cx = world.centerX;
    const cz = world.centerZ;
    const cy = world.getSurfaceY(cx, cz) ?? 10;
    const allyPos = { x: cx + 10, y: world.getSurfaceY(cx + 10, cz) ?? cy, z: cz };
    const enemyPos = { x: cx + 11.5, y: world.getSurfaceY(cx + 11.5, cz) ?? cy, z: cz };
    const botPos = { x: cx - 10, y: world.getSurfaceY(cx - 10, cz) ?? cy, z: cz };

    const state: MatchState = {
      matchId: "bot-2v2-ff",
      roomCode: "FF2V",
      seed: 5150,
      theme: "emerald_spire",
      mode: "2v2",
      mapScale: "duel",
      phase: "ACTIVE",
      round: 5,
      maxRounds: 5,
      turnNumber: 4,
      activeCritterId: "botA",
      activePlayerId: "botA",
      phaseTimerMs: 28000,
      phaseTimeRemainingSec: 28,
      roundTimeRemainingSec: 45,
      roundDurationSec: 180,
      waterLevel: 1.5,
      floodTargetWaterLevel: null,
      matchEndReason: null,
      wind: { x: 0, y: 0, z: 0 },
      critters: [
        makeTestCritter({
          id: "botA",
          isBot: true,
          team: "A",
          position: botPos,
          moveStamina: 0,
          overdriveGadget: "acorn_nuke",
          gadgetCharges: {
            ...createDefaultGadgetCharges(),
            acorn_nuke: 1,
          },
        }),
        makeTestCritter({
          id: "allyA",
          isBot: false,
          team: "A",
          seatIndex: 1,
          position: allyPos,
        }),
        makeTestCritter({
          id: "enemyB",
          isBot: true,
          team: "B",
          seatIndex: 2,
          position: enemyPos,
        }),
      ],
      evoPods: [],
      hazards: [],
      prismWalls: [],
      pendingDrafts: [],
      carveLog: [],
      scores: { botA: 0, allyA: 0, enemyB: 0 },
      teamScores: { A: 0, B: 0 },
      winnerId: null,
      winnerTeam: null,
      roundWinners: [],
    };

    const plan = planBotTurn(state, world, "botA");
    // Must NOT drop acorn_nuke right onto its own 2v2 teammate!
    expect(plan.gadgetId).not.toBe("acorn_nuke");
  });
});
