import { describe, expect, it } from "vitest";
import {
  BOSS_COOP_MAX_HP,
  BOSS_SOLO_MAX_HP,
  BOSS_TURRET_BREAK_STAGGER_DAMAGE,
  BOSS_TURRET_MAX_HP,
  BRACE_DIRECT_DAMAGE_MULT,
  BRACE_KNOCKBACK_MULT,
  BRACE_SPLASH_DAMAGE_MULT,
  ENEMY_ARCHETYPE_CATALOG,
  ENEMY_ARCHETYPE_IDS,
  GAUNTLET_STAGES,
  GUILD_IDS,
  GUILD_LORE_CATALOG,
  LEGACY_PROTOCOL_VERSION,
  MatchEngine,
  PROTOCOL_VERSION,
  SdfWorld,
  THEME_IDS,
  applyImpactsToBoss,
  describeClientMessageFailure,
  getBossTurretPositions,
  getGuildForTheme,
  parseClientMessage,
  parseServerMessage,
  planBotRetreat,
  planBotTurn,
  resolveBridgeCollapseFromImpacts,
  sampleBridgeDeckY,
  sampleBridgeSupport,
  settleCritterPosition,
  simulateShot,
  type BossState,
  type CritterState,
  type DestructibleBridgeState,
  type ImpactEvent,
  type MatchState,
  type Vec3,
} from "../src/index.js";

function createTestCritter(overrides: Partial<CritterState> = {}): CritterState {
  return {
    id: "c1",
    name: "Hero",
    species: "mole",
    isBot: false,
    team: "A",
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
      mend_brew: 0,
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
    braced: false,
    colorIndex: 0,
    color: "#22c55e",
    ...overrides,
  };
}

describe("AAA Vertical Islands: Bridges, Watchtowers & Arched Cave Networks", () => {
  it("generates deterministic destructible bridges and guild watchtowers across all 4 biomes (Duel & Grand)", () => {
    for (const theme of THEME_IDS) {
      const duelWorld = new SdfWorld(202612, theme, "duel");
      const duelSpawns = duelWorld.findSpawnPoints(4);
      const duelBridges = duelWorld.findBridgeSpans(duelSpawns);
      const duelTowers = duelWorld.findWatchtowerAnchors(duelSpawns);

      expect(duelBridges.length).toBeGreaterThanOrEqual(1);
      expect(duelBridges.length).toBeLessThanOrEqual(2);
      for (const b of duelBridges) {
        expect(b.intact).toBe(true);
        expect(b.hp).toBe(60);
        expect(b.maxHp).toBe(60);
        expect(duelWorld.isSolid(b.start.x, b.start.y - 0.85, b.start.z)).toBe(true);
        expect(duelWorld.isSolid(b.end.x, b.end.y - 0.85, b.end.z)).toBe(true);
      }

      expect(duelTowers.length).toBeGreaterThanOrEqual(1);
      expect(duelTowers.length).toBeLessThanOrEqual(2);
      for (const t of duelTowers) {
        expect(t.guild).toBe(getGuildForTheme(theme));
        expect(duelWorld.isSolid(t.position.x, t.position.y - 1.0, t.position.z)).toBe(true);
        expect(Number.isFinite(t.yaw)).toBe(true);
      }

      // Deterministic repeat check
      expect(duelWorld.findBridgeSpans(duelSpawns)).toEqual(duelBridges);
      expect(duelWorld.findWatchtowerAnchors(duelSpawns)).toEqual(duelTowers);
    }

    const grandWorld = new SdfWorld(202612, "canyon_arch", "grand");
    const grandSpawns = grandWorld.findSpawnPoints(4);
    const grandBridges = grandWorld.findBridgeSpans(grandSpawns);
    expect(grandBridges.length).toBeGreaterThanOrEqual(2);
    expect(grandBridges.length).toBeLessThanOrEqual(3);
  });

  it("never produces X-intersecting or turf-burrowing bridges on seed 1890795374 or across all 4 biomes", () => {
    const ptSegSq = (
      px: number,
      pz: number,
      ax: number,
      az: number,
      bx: number,
      bz: number,
    ): number => {
      const abx = bx - ax;
      const abz = bz - az;
      const l2 = abx * abx + abz * abz;
      if (l2 <= 1e-9) return (px - ax) * (px - ax) + (pz - az) * (pz - az);
      const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / l2));
      const cx = ax + abx * t;
      const cz = az + abz * t;
      return (px - cx) * (px - cx) + (pz - cz) * (pz - cz);
    };
    const segDist = (
      ax: number,
      az: number,
      bx: number,
      bz: number,
      cx: number,
      cz: number,
      dx: number,
      dz: number,
    ): number => {
      const orient = (
        ox: number,
        oz: number,
        px: number,
        pz: number,
        qx: number,
        qz: number,
      ): number => (px - ox) * (qz - oz) - (pz - oz) * (qx - ox);
      const o1 = orient(ax, az, bx, bz, cx, cz);
      const o2 = orient(ax, az, bx, bz, dx, dz);
      const o3 = orient(cx, cz, dx, dz, ax, az);
      const o4 = orient(cx, cz, dx, dz, bx, bz);
      if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
        return 0;
      }
      return Math.sqrt(
        Math.min(
          ptSegSq(ax, az, cx, cz, dx, dz),
          ptSegSq(bx, bz, cx, cz, dx, dz),
          ptSegSq(cx, cz, ax, az, bx, bz),
          ptSegSq(dx, dz, ax, az, bx, bz),
        ),
      );
    };

    const cases: Array<{ theme: (typeof THEME_IDS)[number]; scale: "duel" | "grand"; seed: number }> = [
      { theme: "emerald_spire", scale: "grand", seed: 1890795374 },
      ...THEME_IDS.flatMap((theme) => [
        { theme, scale: "duel" as const, seed: 202612 },
        { theme, scale: "grand" as const, seed: 202612 },
      ]),
    ];

    for (const c of cases) {
      const w = new SdfWorld(c.seed, c.theme, c.scale);
      const spawns = w.findSpawnPoints(4);
      const list = w.findBridgeSpans(spawns);
      if (c.scale === "duel") {
        expect(list.length).toBeGreaterThanOrEqual(1);
        expect(list.length).toBeLessThanOrEqual(2);
      } else {
        expect(list.length).toBeGreaterThanOrEqual(2);
        expect(list.length).toBeLessThanOrEqual(3);
      }
      for (let i = 0; i < list.length; i++) {
        const bi = list[i];
        if (!bi) continue;
        const span = Math.hypot(bi.end.x - bi.start.x, bi.end.z - bi.start.z);
        const maxSag = Math.min(0.85, span * 0.045);
        for (const frac of [0.2, 0.28, 0.38, 0.5, 0.62, 0.72, 0.8] as const) {
          const px = bi.start.x + (bi.end.x - bi.start.x) * frac;
          const pz = bi.start.z + (bi.end.z - bi.start.z) * frac;
          const deckY = bi.start.y + (bi.end.y - bi.start.y) * frac - 4 * frac * (1 - frac) * maxSag;
          const surfY = w.getSurfaceY(px, pz);
          if (surfY !== null) {
            expect(surfY).toBeLessThanOrEqual(deckY + (frac === 0.2 || frac === 0.8 ? 0.38 : 0.35));
          }
        }
        for (let j = i + 1; j < list.length; j++) {
          const bj = list[j];
          if (!bj) continue;
          const d = segDist(
            bi.start.x,
            bi.start.z,
            bi.end.x,
            bi.end.z,
            bj.start.x,
            bj.start.z,
            bj.end.x,
            bj.end.z,
          );
          expect(d).toBeGreaterThanOrEqual(bi.width * 1.8);
        }
      }
    }
  });

  it("carves deterministic arched cave tunnel networks inside all 4 biomes", () => {
    // emerald_spire: N-S vaulted grotto beneath central spire intersects E-W spire tunnel
    const emerald = new SdfWorld(42, "emerald_spire", "duel");
    expect(emerald.sample(emerald.centerX, emerald.worldHeight * 0.18, emerald.centerZ + 4.0)).toBeGreaterThan(0);

    // mountain_spine: longitudinal arched cave gallery links SW and mid rib tunnels beneath solid summit
    const spine = new SdfWorld(42, "mountain_spine", "duel");
    expect(spine.sample(spine.centerX, spine.worldHeight * 0.23, spine.centerZ)).toBeGreaterThan(0);
    expect(spine.sample(spine.centerX, spine.worldHeight * 0.56, spine.centerZ)).toBeLessThan(0);

    // Guild & Archetype catalogs cover every guild & archetype cleanly
    expect(GUILD_IDS).toHaveLength(4);
    for (const g of GUILD_IDS) {
      expect(GUILD_LORE_CATALOG[g].stageHeader.length).toBeGreaterThan(8);
      expect(GUILD_LORE_CATALOG[g].codexBlurb.length).toBeGreaterThan(15);
    }
    expect(ENEMY_ARCHETYPE_IDS).toEqual([
      "guild_sniper",
      "guild_demolisher",
      "guild_sapper",
    ]);
    for (const arch of ENEMY_ARCHETYPE_IDS) {
      expect(ENEMY_ARCHETYPE_CATALOG[arch].preferredLoadout.length).toBeGreaterThanOrEqual(2);
    }
  });
});

describe("AAA Destructible Rope Bridges & Bridge Drop Trickshots", () => {
  it("supports standing/landing on an intact rope bridge and collapses it on >= 30 dmg blast with bridge_drop", () => {
    const world = new SdfWorld(99, "canyon_arch", "duel");
    // Synthesize a clean high bridge spanning the deep open central gorge of canyon_arch
    const bridge: DestructibleBridgeState = {
      id: "bridge-test-gorge",
      start: { x: world.centerX - 6, y: 12.0, z: world.centerZ },
      end: { x: world.centerX + 6, y: 12.0, z: world.centerZ },
      width: 2.4,
      hp: 60,
      maxHp: 60,
      intact: true,
      seed: 123,
    };

    const midY = sampleBridgeDeckY(bridge, 0.5);
    const support = sampleBridgeSupport(world.centerX, world.centerZ, [bridge], midY);
    expect(support).not.toBeNull();
    expect(support?.y).toBeCloseTo(midY, 4);

    // Critter dropping gently onto intact bridge lands on bridge deck instead of falling into chasm
    const landed = settleCritterPosition(
      world,
      [],
      { x: world.centerX, y: midY + 1.2, z: world.centerZ },
      { x: 0, y: 0, z: 0 },
      1.5,
      [bridge],
    );
    expect(landed.drowned).toBe(false);
    expect(landed.position.y).toBeCloseTo(midY, 2);

    // Explosion hits bridge midpoint -> collapses bridge, drops standing enemy into gorge, emits BRIDGE_COLLAPSED
    const shooter = createTestCritter({
      id: "hero-1",
      team: "A",
      position: { x: world.centerX - 10, y: 12, z: world.centerZ },
    });
    const enemyOnBridge = createTestCritter({
      id: "enemy-1",
      team: "B",
      position: { x: world.centerX, y: midY, z: world.centerZ },
    });
    const blastImpact: ImpactEvent = {
      time: 0.4,
      position: { x: world.centerX, y: midY, z: world.centerZ },
      carveOp: null,
      damageRadius: 3.4,
      baseDamage: 40,
      knockback: 10,
    };

    let droppedEnemies: string[] = [];
    const events = resolveBridgeCollapseFromImpacts({
      world,
      bridges: [bridge],
      critters: [shooter, enemyOnBridge],
      shooter,
      impacts: [blastImpact],
      waterLevel: 1.5,
      turnNumber: 1,
      areTeammates: (a, b) => a.team === b.team,
      onEnemyKo: () => [],
      onBridgeCollapsed: (_b, ids) => {
        droppedEnemies = ids;
      },
    });

    expect(bridge.intact).toBe(false);
    expect(bridge.hp).toBe(0);
    expect(droppedEnemies).toContain("enemy-1");
    expect(events.some((e) => e.type === "BRIDGE_COLLAPSED")).toBe(true);
    // Dropped into central chasm well below the bridge deck (or drowned in ocean)
    expect(enemyOnBridge.position.y).toBeLessThan(midY - 3.0);
    // Collapsed bridge no longer provides support
    expect(sampleBridgeSupport(world.centerX, world.centerZ, [bridge], midY)).toBeNull();
  });
});

describe("AAA Retreat Brace Mechanics & Knockback/Damage Mitigation", () => {
  it("reduces knockback by 40%, splash damage by 20%, and direct damage by 10% while braced", () => {
    const world = new SdfWorld(77, "emerald_spire", "duel");
    const sp = world.findSpawnPoints(2);
    const shooterPos = sp[0];
    const targetPos = sp[1];
    expect(shooterPos).toBeDefined();
    expect(targetPos).toBeDefined();
    if (!shooterPos || !targetPos) return;

    const shooter = createTestCritter({ id: "p1", position: shooterPos, team: null });
    const unbracedTarget = createTestCritter({
      id: "p2",
      position: targetPos,
      team: null,
      braced: false,
    });
    const bracedTarget = createTestCritter({
      id: "p2",
      position: targetPos,
      team: null,
      braced: true,
    });

    // Splash hit (impact ~2.2m horizontally away from target so it's splash, not direct)
    const splashOrigin: Vec3 = {
      x: targetPos.x + 2.2,
      y: targetPos.y + 8.0,
      z: targetPos.z,
    };
    const simUnbracedSplash = simulateShot(
      world,
      [shooter, unbracedTarget],
      {
        shooterId: "p1",
        gadgetId: "gale_mortar",
        origin: splashOrigin,
        direction: { x: 0, y: -1, z: 0 },
        power: 0.4,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const simBracedSplash = simulateShot(
      world,
      [shooter, bracedTarget],
      {
        shooterId: "p1",
        gadgetId: "gale_mortar",
        origin: splashOrigin,
        direction: { x: 0, y: -1, z: 0 },
        power: 0.4,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );

    const hitU = simUnbracedSplash.hits.find((h) => h.critterId === "p2");
    const hitB = simBracedSplash.hits.find((h) => h.critterId === "p2");
    expect(hitU).toBeDefined();
    expect(hitB).toBeDefined();
    if (!hitU || !hitB) return;

    const kbU = Math.hypot(
      hitU.knockbackVelocity.x,
      hitU.knockbackVelocity.y,
      hitU.knockbackVelocity.z,
    );
    const kbB = Math.hypot(
      hitB.knockbackVelocity.x,
      hitB.knockbackVelocity.y,
      hitB.knockbackVelocity.z,
    );
    expect(kbB).toBeCloseTo(kbU * BRACE_KNOCKBACK_MULT, 3);
    expect(hitB.damage).toBe(Math.round(hitU.damage * BRACE_SPLASH_DAMAGE_MULT));

    // Direct hit (-10% damage, -40% knockback)
    const directOrigin: Vec3 = {
      x: targetPos.x,
      y: targetPos.y + 6.0,
      z: targetPos.z,
    };
    const simUnbracedDirect = simulateShot(
      world,
      [shooter, unbracedTarget],
      {
        shooterId: "p1",
        gadgetId: "gale_mortar",
        origin: directOrigin,
        direction: { x: 0, y: -1, z: 0 },
        power: 0.4,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const simBracedDirect = simulateShot(
      world,
      [shooter, bracedTarget],
      {
        shooterId: "p1",
        gadgetId: "gale_mortar",
        origin: directOrigin,
        direction: { x: 0, y: -1, z: 0 },
        power: 0.4,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const dHitU = simUnbracedDirect.hits.find((h) => h.critterId === "p2");
    const dHitB = simBracedDirect.hits.find((h) => h.critterId === "p2");
    expect(dHitU).toBeDefined();
    expect(dHitB).toBeDefined();
    if (!dHitU || !dHitB) return;
    expect(dHitU.directHit).toBe(true);
    expect(dHitB.damage).toBe(Math.round(dHitU.damage * BRACE_DIRECT_DAMAGE_MULT));
  });

  it("sets critter.braced via MatchEngine.useRetreatBrace, emits CRITTER_BRACED, and clears only on that critter's next ACTIVE turn", () => {
    const engine = new MatchEngine({
      seed: 313,
      theme: "emerald_spire",
      mode: "ffa",
      players: [
        { id: "p1", name: "Mole", species: "mole" },
        { id: "p2", name: "Badger", species: "badger" },
      ],
    });

    const firstId = engine.getActivePlayerId();
    expect(firstId).toBeTruthy();
    if (!firstId) return;
    const secondId = firstId === "p1" ? "p2" : "p1";

    // Disallowed outside RETREAT
    expect(engine.useRetreatBrace(firstId)).toEqual([]);

    // Fire & resolve into RETREAT
    engine.applyFire(firstId, {
      gadgetId: "gale_mortar",
      direction: { x: 0.6, y: 0.8, z: 0 },
      power: 0.4,
    });
    engine.completeResolving();
    expect(engine.getPhase()).toBe("RETREAT");

    const braceEvents = engine.useRetreatBrace(firstId);
    expect(
      braceEvents.some(
        (e) => e.type === "CRITTER_BRACED" && e.playerId === firstId,
      ),
    ).toBe(true);
    expect(engine.getPhase()).toBe("ACTIVE");
    expect(engine.getActivePlayerId()).toBe(secondId);

    // First critter remains braced throughout rival's turn!
    expect(engine.getCritter(firstId)?.braced).toBe(true);
    expect(engine.getCritter(secondId)?.braced).toBe(false);

    // Second player finishes turn -> first player becomes ACTIVE again -> braced resets to false!
    engine.applyFire(secondId, {
      gadgetId: "gale_mortar",
      direction: { x: -0.6, y: 0.8, z: 0 },
      power: 0.4,
    });
    engine.completeResolving();
    engine.applyEndRetreat(secondId);
    expect(engine.getActivePlayerId()).toBe(firstId);
    expect(engine.getCritter(firstId)?.braced).toBe(false);
  });
});

describe("AAA 4-Stage Archipelago Gauntlet & 3-Phase Ironback Tortoise Dreadnought Boss", () => {
  it("progresses through stages 1->4 across all 4 biomes with persistent hero mutations, coins, loadout, and 100% HP heal", () => {
    expect(GAUNTLET_STAGES.map((s) => s.theme)).toEqual([
      "emerald_spire",
      "canyon_arch",
      "twin_pillars",
      "mountain_spine",
    ]);

    const engine = new MatchEngine({
      seed: 4444,
      theme: "emerald_spire",
      mode: "gauntlet",
      players: [
        {
          id: "hero-1",
          name: "Captain Mole",
          species: "mole",
          startingLoadout: ["gale_mortar"],
        },
      ],
    });

    const s1 = engine.getSnapshot();
    expect(s1.mode).toBe("gauntlet");
    expect(s1.theme).toBe("emerald_spire");
    expect(s1.gauntlet?.stageIndex).toBe(1);
    expect(s1.gauntlet?.maxStages).toBe(4);
    expect(s1.boss).toBeNull();
    expect(s1.bridges?.length).toBeGreaterThanOrEqual(1);
    expect(s1.watchtowers?.length).toBeGreaterThanOrEqual(1);

    // Solo hero on Team A + 2 Stage-1 Guild enemies on Team B
    const stage1Enemies = s1.critters.filter((c) => c.team === "B");
    expect(stage1Enemies).toHaveLength(2);
    expect(stage1Enemies.every((e) => e.archetype !== undefined)).toBe(true);

    // Buy an Armory ability on Stage 1 to verify carryover
    const buyEvs = engine.applyBuyAbility("hero-1", "spore_burst");
    expect(buyEvs.some((e) => e.type === "ABILITY_PURCHASED")).toBe(true);
    const coinsBeforeClear = engine.getCritter("hero-1")?.coins ?? -1;

    // Advance Stage 1 -> Stage 2 -> Stage 3 -> Stage 4 verifying biome, HP heal, coins & loadout persistence
    const adv2 = engine.advanceGauntletStage();
    expect(adv2.some((e) => e.type === "PHASE_CHANGED" && e.phase === "ACTIVE")).toBe(true);
    const s2 = engine.getSnapshot();
    expect(s2.theme).toBe("canyon_arch");
    expect(s2.gauntlet?.stageIndex).toBe(2);
    expect(engine.getCritter("hero-1")?.loadout).toContain("spore_burst");
    expect(engine.getCritter("hero-1")?.coins).toBe(coinsBeforeClear);
    expect(engine.getCritter("hero-1")?.hp).toBe(150);

    // Stage 3 -> Twin Pillars
    engine.advanceGauntletStage();
    const s3 = engine.getSnapshot();
    expect(s3.theme).toBe("twin_pillars");
    expect(s3.gauntlet?.stageIndex).toBe(3);

    // Stage 4 -> Mountain Spine with Solo Ironback Tortoise Dreadnought (420 HP)
    engine.advanceGauntletStage();
    const s4 = engine.getSnapshot();
    expect(s4.theme).toBe("mountain_spine");
    expect(s4.gauntlet?.stageIndex).toBe(4);
    expect(s4.boss).not.toBeNull();
    expect(s4.boss?.maxHp).toBe(BOSS_SOLO_MAX_HP);
    expect(s4.boss?.hp).toBe(BOSS_SOLO_MAX_HP);
    expect(s4.boss?.leftTurretHp).toBe(BOSS_TURRET_MAX_HP);
    expect(s4.boss?.rightTurretHp).toBe(BOSS_TURRET_MAX_HP);
    expect(s4.boss?.phase).toBe(1);
    expect(s4.boss?.vulnerable).toBe(false);

    // Verify 2p Co-op Gauntlet scales Boss HP to 640
    const coopEngine = new MatchEngine({
      seed: 4444,
      theme: "mountain_spine",
      mode: "gauntlet",
      gauntletStage: 4,
      players: [
        { id: "h1", name: "Mole", species: "mole" },
        { id: "h2", name: "Badger", species: "badger" },
      ],
    });
    expect(coopEngine.getSnapshot().boss?.maxHp).toBe(BOSS_COOP_MAX_HP);
  });

  it("evaluates Boss dual weak-point turrets (1.25x bonus, 35 stagger, vulnerable 1.35x carapace) and 3 Boss phases + telegraphs", () => {
    const engine = new MatchEngine({
      seed: 8888,
      theme: "mountain_spine",
      mode: "gauntlet",
      gauntletStage: 4,
      players: [{ id: "hero-1", name: "Sniper", species: "hedgehog" }],
    });

    const snap0 = engine.getSnapshot();
    const boss0 = snap0.boss;
    expect(boss0).toBeTruthy();
    if (!boss0) return;
    const turrets = getBossTurretPositions(boss0);

    // Unit-check applyImpactsToBoss on a cloned Boss: breaking both turrets exposes vulnerability
    const bossCopy: BossState = { ...boss0, telegraphs: [] };
    const hitLeft1 = applyImpactsToBoss(bossCopy, [
      {
        time: 0.2,
        position: turrets.left,
        carveOp: null,
        damageRadius: 1.5,
        baseDamage: 40,
        knockback: 0,
      },
    ]);
    expect(hitLeft1.hitLeftTurret).toBe(true);
    expect(hitLeft1.leftTurretDamage).toBe(50); // 40 * 1.25
    expect(bossCopy.leftTurretHp).toBe(40);
    expect(bossCopy.vulnerable).toBe(false);

    const hitLeft2 = applyImpactsToBoss(bossCopy, [
      {
        time: 0.4,
        position: turrets.left,
        carveOp: null,
        damageRadius: 1.5,
        baseDamage: 40,
        knockback: 0,
      },
    ]);
    expect(hitLeft2.brokeLeftTurret).toBe(true);
    expect(hitLeft2.staggerBonusDamage).toBe(BOSS_TURRET_BREAK_STAGGER_DAMAGE);
    expect(bossCopy.leftTurretHp).toBe(0);
    expect(bossCopy.vulnerable).toBe(false);

    // Break right turret -> boss.vulnerable flips true and carapace takes 1.35x damage!
    const breakRight = applyImpactsToBoss(bossCopy, [
      {
        time: 0.6,
        position: turrets.right,
        carveOp: null,
        damageRadius: 1.5,
        baseDamage: 80,
        knockback: 0,
      },
    ]);
    expect(breakRight.brokeRightTurret).toBe(true);
    expect(breakRight.becameVulnerable).toBe(true);
    expect(bossCopy.vulnerable).toBe(true);

    const vulnCarapace = applyImpactsToBoss(bossCopy, [
      {
        time: 0.8,
        position: {
          x: bossCopy.position.x,
          y: bossCopy.position.y + 1.6,
          z: bossCopy.position.z,
        },
        carveOp: null,
        damageRadius: 2.0,
        baseDamage: 40,
        knockback: 0,
      },
    ]);
    expect(vulnCarapace.carapaceDamage).toBe(Math.round(40 * 1.35));

    // Integration check on live MatchEngine: Boss turn queues 1-turn-warning telegraphs, then detonates next turn!
    const turn1Evs = engine.executeBossTurn();
    expect(turn1Evs.some((e) => e.type === "BOSS_TELEGRAPH_UPDATED")).toBe(true);
    const afterBoss1 = engine.getSnapshot();
    expect(afterBoss1.boss?.telegraphs.length).toBeGreaterThanOrEqual(1);
    expect(afterBoss1.boss?.telegraphs[0]?.turnsRemaining).toBe(1);

    // Second Boss turn detonates the queued telegraphs (carving craters) and queues the next wave
    const turn2Evs = engine.executeBossTurn();
    expect(turn2Evs.some((e) => e.type === "TERRAIN_CARVED")).toBe(true);
    expect(turn2Evs.some((e) => e.type === "BOSS_TELEGRAPH_UPDATED")).toBe(true);
  });

  it("fires live shots into Boss turrets & carapace through MatchEngine to trigger BOSS_TURRET_BROKEN, Phase 2 reinforcements, Phase 3, BOSS_DEFEATED, and MATCH_OVER victory", () => {
    const engine = new MatchEngine({
      seed: 9191,
      theme: "mountain_spine",
      mode: "gauntlet",
      gauntletStage: 4,
      players: [{ id: "hero-1", name: "Ace", species: "hedgehog" }],
    });

    const snap0 = engine.getSnapshot();
    const boss0 = snap0.boss;
    const initialHero = snap0.critters[0];
    expect(boss0).toBeTruthy();
    expect(initialHero).toBeTruthy();
    if (!boss0 || !initialHero) return;
    const turrets = getBossTurretPositions(boss0);

    const heroCritter = (engine as unknown as { critters: CritterState[] }).critters.find(
      (c) => c.id === "hero-1",
    );
    expect(heroCritter).toBeDefined();
    if (!heroCritter) return;

    const allEvents: ReturnType<MatchEngine["applyFire"]> = [];
    let sawTurretBroken = false;
    let sawPhase2Reinforce = false;
    let sawPhase3 = false;
    let sawBossDefeated = false;

    for (let volley = 0; volley < 26 && engine.getPhase() !== "MATCH_OVER"; volley++) {
      // Advance any spawned Phase 2 reinforcement turns swiftly so hero takes the next volley
      const activeId = engine.getActivePlayerId();
      if (!activeId) break;
      if (activeId !== "hero-1") {
        engine.applyFire(activeId, {
          gadgetId: "gale_mortar",
          direction: { x: 0.7, y: 0.7, z: 0 },
          power: 0.5,
        });
        engine.completeResolving();
        if (engine.getPhase() === "RETREAT") {
          engine.applyEndRetreat(activeId);
        }
        continue;
      }

      heroCritter.hp = 150;
      const curBoss = engine.getSnapshot().boss;
      if (!curBoss) break;
      const curTurrets = getBossTurretPositions(curBoss);
      const aimTarget =
        curBoss.leftTurretHp > 0
          ? curTurrets.left
          : curBoss.rightTurretHp > 0
            ? curTurrets.right
            : {
                x: curBoss.position.x,
                y: curBoss.position.y + 1.6,
                z: curBoss.position.z,
              };

      // Position hero cleanly overhead with unobstructed sky line straight down onto the chosen weak point
      heroCritter.position = {
        x: aimTarget.x,
        y: aimTarget.y + 6.0,
        z: aimTarget.z,
      };
      // Zero wind so straight-down mortar strikes exact turret coordinates deterministically
      (engine as unknown as { wind: Vec3 }).wind = { x: 0, y: 0, z: 0 };

      const fireEvs = engine.applyFire("hero-1", {
        gadgetId: "gale_mortar",
        direction: { x: 0, y: -1, z: 0 },
        power: 0.65,
        perfectLaunch: true,
      });
      allEvents.push(...fireEvs);
      if (fireEvs.some((e) => e.type === "BOSS_TURRET_BROKEN")) {
        sawTurretBroken = true;
      }
      if (
        fireEvs.some(
          (e) =>
            e.type === "BOSS_PHASE_CHANGED" &&
            e.phase >= 2 &&
            (e.spawnedReinforcementIds?.length ?? 0) >= 1,
        )
      ) {
        sawPhase2Reinforce = true;
      }
      if (fireEvs.some((e) => e.type === "BOSS_PHASE_CHANGED" && e.phase === 3)) {
        sawPhase3 = true;
      }
      if (fireEvs.some((e) => e.type === "BOSS_DEFEATED")) {
        sawBossDefeated = true;
      }

      const resEvs = engine.completeResolving();
      allEvents.push(...resEvs);
      if (engine.getPhase() === "RETREAT") {
        // Evade queued boss telegraphs by shifting onto a safe solid dry perch
        const dryPts = engine.world.findDrySurfacePoints(8, 1.5, 5.0, volley * 37 + 11);
        const activeTels = engine.getSnapshot().boss?.telegraphs ?? [];
        const safePerch =
          dryPts.find((pt) =>
            activeTels.every(
              (tel) =>
                Math.hypot(
                  pt.x - tel.position.x,
                  pt.y - tel.position.y,
                  pt.z - tel.position.z,
                ) > tel.radius + 2.0,
            ),
          ) ?? initialHero.position;
        heroCritter.position = { ...safePerch };
        const endEvs = engine.applyEndRetreat("hero-1");
        allEvents.push(...endEvs);
      }
      if (engine.getPhase() === "DRAFT_IF_READY") {
        const draft = engine.getSnapshot().pendingDrafts[0];
        if (draft?.options[0]) {
          engine.applyMutationPick(draft.playerId, draft.options[0]);
        }
      }
    }

    expect(turrets.left.y).toBeGreaterThan(boss0.position.y);
    expect(sawTurretBroken).toBe(true);
    expect(sawPhase2Reinforce).toBe(true);
    expect(sawPhase3).toBe(true);
    expect(sawBossDefeated).toBe(true);
    expect(
      allEvents.some(
        (e) =>
          e.type === "SHOT_RESOLVED" &&
          e.simulation.trickshotTags?.includes("boss_turret_break"),
      ),
    ).toBe(true);
    expect(
      allEvents.some(
        (e) =>
          e.type === "GAUNTLET_STAGE_CLEARED" &&
          e.stageIndex === 4 &&
          e.runComplete === true,
      ),
    ).toBe(true);

    const finalSnap = engine.getSnapshot();
    expect(finalSnap.phase).toBe("MATCH_OVER");
    expect(finalSnap.winnerTeam).toBe("A");
    expect(finalSnap.gauntlet?.bossDefeated).toBe(true);
    expect(finalSnap.gauntlet?.runComplete).toBe(true);
  });

  it("enters hero-only ROUND_DRAFT after Stage 1 clear and automatically advances to Stage 2 with drafted mutation persisted", () => {
    const engine = new MatchEngine({
      seed: 7070,
      theme: "emerald_spire",
      mode: "gauntlet",
      players: [{ id: "hero-1", name: "Scout", species: "norway_rat" }],
    });

    // Clear all Stage 1 Team B enemies to trigger stage completion cleanly
    const internalCritters = (engine as unknown as { critters: CritterState[] })
      .critters;
    for (const c of internalCritters) {
      if (c.team === "B") {
        c.alive = false;
        c.hp = 0;
      } else {
        c.hp = 60; // wounded hero should heal to 150 HP on Stage 2!
      }
    }

    // Fire a shot & complete resolving -> triggers Stage 1 clear -> ROUND_DRAFT
    engine.applyFire("hero-1", {
      gadgetId: "gale_mortar",
      direction: { x: 0, y: 1, z: 0 },
      power: 0.4,
    });
    const resEvs = engine.completeResolving();
    expect(
      resEvs.some(
        (e) =>
          e.type === "GAUNTLET_STAGE_CLEARED" &&
          e.stageIndex === 1 &&
          e.nextStageIndex === 2 &&
          e.runComplete === false,
      ),
    ).toBe(true);
    expect(engine.getPhase()).toBe("ROUND_DRAFT");

    const draftSnap = engine.getSnapshot();
    expect(draftSnap.pendingDrafts).toHaveLength(1);
    expect(draftSnap.pendingDrafts[0]?.playerId).toBe("hero-1");
    const chosenMut = draftSnap.pendingDrafts[0]?.options[0];
    expect(chosenMut).toBeDefined();
    if (!chosenMut) return;

    // Picking the inter-stage mutation automatically transitions to Stage 2 (canyon_arch)!
    const pickEvs = engine.applyMutationPick("hero-1", chosenMut);
    expect(
      pickEvs.some((e) => e.type === "MUTATION_EQUIPPED" && e.mutationId === chosenMut),
    ).toBe(true);
    expect(
      pickEvs.some((e) => e.type === "PHASE_CHANGED" && e.phase === "ACTIVE"),
    ).toBe(true);

    const s2 = engine.getSnapshot();
    expect(s2.theme).toBe("canyon_arch");
    expect(s2.gauntlet?.stageIndex).toBe(2);
    const heroS2 = s2.critters.find((c) => c.id === "hero-1");
    expect(heroS2).toBeDefined();
    if (!heroS2) return;
    expect(heroS2.hp).toBe(150);
    expect(Object.values(heroS2.equipped)).toContain(chosenMut);
    expect(
      Object.values(s2.gauntlet?.persistentMutations["hero-1"] ?? {}),
    ).toContain(chosenMut);
  });
});

describe("AAA Upgraded Bot AI: Telegraph Evasion, Demolisher Bridges & Retreat Brace", () => {
  it("makes bots evade active Boss telegraph rings and choose Retreat Brace when critically wounded", () => {
    const engine = new MatchEngine({
      seed: 555,
      theme: "mountain_spine",
      mode: "gauntlet",
      gauntletStage: 4,
      players: [{ id: "h1", name: "Bot Hero", species: "mole", isBot: true }],
    });

    // Queue a boss telegraph directly on top of h1
    engine.executeBossTurn();
    const snap = engine.getSnapshot();
    const hero = snap.critters.find((c) => c.id === "h1");
    const tel = snap.boss?.telegraphs[0];
    expect(hero).toBeDefined();
    expect(tel).toBeDefined();
    if (!hero || !tel) return;
    // Place telegraph centered right on hero so evasion MUST move away
    tel.position = { ...hero.position };

    const plan = planBotTurn(snap, engine.world, "h1", "tactical");
    const movedDist = Math.hypot(
      plan.moveTarget.x - hero.position.x,
      plan.moveTarget.z - hero.position.z,
    );
    expect(movedDist).toBeGreaterThan(1.5);

    // Critically wounded bot with depleted retreat stamina chooses Retreat Brace instead of Hold
    const woundedSnap: MatchState = {
      ...snap,
      boss: null,
      critters: snap.critters.map((c) =>
        c.id === "h1" ? { ...c, hp: 45, moveStamina: 0 } : c,
      ),
    };
    const retreatPlan = planBotRetreat(woundedSnap, engine.world, "h1", "tactical");
    expect(retreatPlan.kind).toBe("brace");
  });

  it("makes guild_demolisher bots target an occupied intact rope bridge for a bridge_drop", () => {
    const engine = new MatchEngine({
      seed: 616,
      theme: "canyon_arch",
      mode: "gauntlet",
      gauntletStage: 2,
      players: [{ id: "hero-1", name: "Hero", species: "mole" }],
    });
    const snap = engine.getSnapshot();
    const demolisher = snap.critters.find((c) => c.archetype === "guild_demolisher");
    const hero = snap.critters.find((c) => c.id === "hero-1");
    expect(demolisher).toBeDefined();
    expect(hero).toBeDefined();
    if (!demolisher || !hero) return;

    // Place a bridge ~14m east of demolisher with hero standing on its midpoint
    const bridge: DestructibleBridgeState = {
      id: "bridge-demo-test",
      start: { x: demolisher.position.x + 12, y: demolisher.position.y, z: demolisher.position.z - 4 },
      end: { x: demolisher.position.x + 12, y: demolisher.position.y, z: demolisher.position.z + 4 },
      width: 2.4,
      hp: 60,
      maxHp: 60,
      intact: true,
      seed: 1,
    };
    const midY = sampleBridgeDeckY(bridge, 0.5);
    const customSnap: MatchState = {
      ...snap,
      bridges: [bridge],
      critters: snap.critters.map((c) =>
        c.id === hero.id
          ? {
              ...c,
              position: {
                x: demolisher.position.x + 12,
                y: midY,
                z: demolisher.position.z,
              },
            }
          : c.id === demolisher.id
            ? { ...c, moveStamina: 0 }
            : c,
      ),
    };
    const demoPlan = planBotTurn(customSnap, engine.world, demolisher.id, "tactical");
    expect(demoPlan.gadgetId).toBe("gale_mortar");
    expect(demoPlan.direction.x).toBeGreaterThan(0.2);
  });
});

describe("AAA Protocol v3 Validation", () => {
  it("exports PROTOCOL_VERSION = 3 and LEGACY_PROTOCOL_VERSION = 2 and strictly validates v3 messages", () => {
    expect(PROTOCOL_VERSION).toBe(3);
    expect(LEGACY_PROTOCOL_VERSION).toBe(2);

    expect(parseClientMessage({ type: "RETREAT_BRACE" })).toEqual({
      type: "RETREAT_BRACE",
    });
    expect(parseClientMessage({ type: "GAUNTLET_ADVANCE" })).toEqual({
      type: "GAUNTLET_ADVANCE",
    });
    expect(
      parseClientMessage({
        type: "QUICK_MATCH",
        name: "SapperOne",
        species: "mole",
        mode: "gauntlet",
      }),
    ).toEqual({
      type: "QUICK_MATCH",
      name: "SapperOne",
      species: "mole",
      mode: "gauntlet",
    });
    expect(
      parseClientMessage({
        type: "QUICK_MATCH",
        name: "",
        species: "mole",
      }),
    ).toBeNull();
    expect(
      describeClientMessageFailure({ type: "QUICK_MATCH", name: "" }),
    ).toBe('invalid "QUICK_MATCH" payload');

    expect(
      parseClientMessage({
        type: "CREATE_ROOM",
        playerName: "Host",
        species: "badger",
        mode: "gauntlet",
      }),
    ).toEqual({
      type: "CREATE_ROOM",
      playerName: "Host",
      species: "badger",
      mode: "gauntlet",
    });

    const hostTransferred = parseServerMessage({
      type: "HOST_TRANSFERRED",
      newHostId: "p2",
      newHostName: "BadgerCaptain",
      lobby: {
        roomCode: "ABCD",
        hostId: "p2",
        theme: "mountain_spine",
        mode: "gauntlet",
        botCount: 0,
        started: false,
        players: [],
      },
    });
    expect(hostTransferred?.type).toBe("HOST_TRANSFERRED");
    expect(
      parseServerMessage({
        type: "HOST_TRANSFERRED",
        newHostId: "",
        newHostName: "Bad",
        lobby: {},
      }),
    ).toBeNull();

    const v3Events = parseServerMessage({
      type: "ENGINE_EVENTS",
      events: [
        { type: "CRITTER_BRACED", playerId: "p1", position: { x: 1, y: 2, z: 3 } },
        {
          type: "BRIDGE_COLLAPSED",
          bridgeId: "b1",
          position: { x: 5, y: 6, z: 7 },
          droppedCritterIds: ["p2"],
        },
        {
          type: "BOSS_TELEGRAPH_UPDATED",
          bossId: "boss-1",
          phase: 1,
          telegraphs: [],
        },
        {
          type: "BOSS_PHASE_CHANGED",
          bossId: "boss-1",
          phase: 2,
          hp: 250,
          maxHp: 420,
        },
        {
          type: "BOSS_TURRET_BROKEN",
          bossId: "boss-1",
          turret: "left",
          bothBroken: false,
          bonusDamage: 35,
        },
        {
          type: "BOSS_DEFEATED",
          bossId: "boss-1",
          position: { x: 30, y: 12, z: 30 },
        },
        {
          type: "GAUNTLET_STAGE_CLEARED",
          stageIndex: 1,
          maxStages: 4,
          nextStageIndex: 2,
          stageTitle: "Burrow Vanguard",
          runComplete: false,
        },
      ],
    });
    expect(v3Events?.type).toBe("ENGINE_EVENTS");
  });
});
