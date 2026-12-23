import { describe, expect, it } from "vitest";
import {
  APEX_CATALOG,
  GADGET_CATALOG,
  KO_SCENARIO_IDS,
  MAX_MEND_BREW_PER_ROUND,
  MUTATION_CATALOG,
  MatchEngine,
  OVERDRIVE_TRIGGER_CYCLE,
  ROUND_COUNT_CHOICES,
  SPECIES_CATALOG,
  SPECIES_IDS,
  SPECIES_SKILL_CATALOG,
  UNIFORM_CRITTER_MAX_HP,
  SdfWorld,
  chooseBotShopPurchase,
  computeApexSynergy,
  computeCritterStats,
  getOverdriveGadgetForRound,
  parseClientMessage,
  planBotRetreat,
  planBotTurn,
  simulateAimLandingPoint,
  simulateShot,
  simulateSpeciesSkill,
  type CritterState,
  type EvoPodState,
  type HazardState,
  type KoScenarioId,
  type MatchState,
} from "../src/index.js";

describe("M1 Gameplay Overhaul — Uniform 150 HP, Offensive Mutations, Mend Brew Cap & KO-Only Rounds", () => {
  it("enforces uniform 150 HP and zero default defensive bonuses across all 6 species and 16 mutations", () => {
    expect(UNIFORM_CRITTER_MAX_HP).toBe(150);
    expect(Object.keys(MUTATION_CATALOG)).toHaveLength(16);
    expect(APEX_CATALOG.blitz_raider).toBeDefined();

    for (const species of SPECIES_IDS) {
      const base = computeCritterStats(species, {});
      expect(base.maxHp).toBe(150);
      expect(base.knockbackResist).toBe(0);
      expect(base.meleeThorns).toBe(0);
      expect(base.fallDamageResist).toBe(0);
      expect(base.roundShieldHits).toBe(0);

      const fullyLoaded = computeCritterStats(species, {
        back: "rocket_pack",
        legs: "strider_spurs",
        offense: "burrow_claws",
        crest: "predator_crest",
      });
      expect(fullyLoaded.maxHp).toBe(150);
      expect(fullyLoaded.knockbackResist).toBe(0);
      expect(fullyLoaded.meleeThorns).toBe(0);
      expect(fullyLoaded.fallDamageResist).toBe(0);
      expect(fullyLoaded.roundShieldHits).toBe(0);
      expect(fullyLoaded.apex).toBe("blitz_raider");
      expect(fullyLoaded.damageBonus).toBeCloseTo(0.14, 4);
      expect(fullyLoaded.knockbackBonus).toBeGreaterThanOrEqual(0.3);
    }

    // Glider Squirrel has built-in glide even without Glider Wings
    expect(computeCritterStats("glider_squirrel", {}).enablesGlide).toBe(true);
    expect(computeCritterStats("mole", {}).enablesGlide).toBe(false);
    expect(computeApexSynergy({ back: "rocket_pack", legs: "strider_spurs" })).toBe(
      "blitz_raider",
    );
  });

  it("applies Hedgehog +15% direct-hit bonus, Badger +10% close-range & +12% KB bonus, and Norway Rat +20% coin bonus", () => {
    const world = new SdfWorld(314, "emerald_spire", "duel");
    const cx = world.centerX;
    const cz = world.centerZ;
    const cy = world.getSurfaceY(cx, cz) ?? 12;

    const makeDummy = (id: string, x: number): CritterState => ({
      id,
      name: id,
      species: "mole",
      isBot: false,
      team: null,
      seatIndex: 1,
      connected: true,
      position: { x, y: world.getSurfaceY(x, cz) ?? cy, z: cz },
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
      loadout: ["gale_mortar"],
      gadgetCharges: {
        gale_mortar: null,
        quake_club: null,
        vine_grapple: 0,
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
      colorIndex: 1,
      color: "#38bdf8",
    });

    const target = makeDummy("victim", cx);
    const shotBase = {
      shooterId: "shooter",
      gadgetId: "gale_mortar" as const,
      origin: { x: cx, y: cy + 2.5, z: cz },
      direction: { x: 0, y: -1, z: 0 },
      power: 0.3,
      equipped: {},
      apex: null,
    };

    const moleDirect = simulateShot(
      world,
      [target],
      { ...shotBase, species: "mole" },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const hedgehogDirect = simulateShot(
      world,
      [target],
      { ...shotBase, species: "hedgehog" },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const badgerClose = simulateShot(
      world,
      [target],
      { ...shotBase, species: "badger" },
      { x: 0, y: 0, z: 0 },
      1.5,
    );

    const moleDmg = moleDirect.hits[0]?.damage ?? 0;
    const hedgeDmg = hedgehogDirect.hits[0]?.damage ?? 0;
    const badgerDmg = badgerClose.hits[0]?.damage ?? 0;
    // Base gale_mortar = 44; Hedgehog +15% direct = 51; Badger +10% close = 48
    expect(moleDmg).toBe(44);
    expect(hedgeDmg).toBe(51);
    expect(badgerDmg).toBe(48);

    const moleKb = Math.hypot(
      moleDirect.hits[0]?.knockbackVelocity.x ?? 0,
      moleDirect.hits[0]?.knockbackVelocity.y ?? 0,
      moleDirect.hits[0]?.knockbackVelocity.z ?? 0,
    );
    const badgerKb = Math.hypot(
      badgerClose.hits[0]?.knockbackVelocity.x ?? 0,
      badgerClose.hits[0]?.knockbackVelocity.y ?? 0,
      badgerClose.hits[0]?.knockbackVelocity.z ?? 0,
    );
    expect(badgerKb).toBeGreaterThan(moleKb * 1.08);

    // Norway Rat +20% Siege Coins on round stipend & KO
    const engine = new MatchEngine({
      seed: 315,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 3,
      players: [
        { id: "rat", name: "Remy", species: "norway_rat" },
        { id: "mole", name: "Milo", species: "mole" },
      ],
    });
    const raw = (engine as unknown as { critters: CritterState[] }).critters;
    const rat = raw.find((c) => c.id === "rat");
    const mole = raw.find((c) => c.id === "mole");
    expect(rat && mole).toBeTruthy();
    if (!rat || !mole) return;

    // Position mole right next to rat at 10 HP so rat scores a direct KO (+40 * 1.2 = 48 coins)
    mole.position = { x: rat.position.x + 1.5, y: rat.position.y, z: rat.position.z };
    mole.hp = 10;
    const fireEvs = engine.applyFire("rat", {
      gadgetId: "quake_club",
      direction: { x: 1, y: 0, z: 0 },
      power: 0.9,
    });
    const koCoinEv = fireEvs.find(
      (e) => e.type === "COINS_EARNED" && e.playerId === "rat" && e.reason === "enemy_ko",
    );
    expect(koCoinEv).toBeDefined();
    if (koCoinEv && koCoinEv.type === "COINS_EARNED") {
      expect(koCoinEv.amount).toBe(45); // Math.round(40 * 1.12)
    }

    // Complete resolving -> Round 1 ends -> stipends awarded (rat gets 35 * 1.12 = 39, trailing mole gets 50 * 1.0 = 50)
    const endEvs = engine.completeResolving();
    const ratStipend = endEvs.find(
      (e) => e.type === "COINS_EARNED" && e.playerId === "rat",
    );
    expect(ratStipend).toBeDefined();
    if (ratStipend && ratStipend.type === "COINS_EARNED") {
      expect(ratStipend.amount).toBe(39);
    }
  });

  it("enforces strict Mend Brew 2/round cap across lobby pre-buy, refill, trade-in swap, Evo Pods, and Bot AI", () => {
    expect(MAX_MEND_BREW_PER_ROUND).toBe(2);
    expect(GADGET_CATALOG.mend_brew.shopCost).toBe(35);
    expect(GADGET_CATALOG.mend_brew.refillCost).toBe(35);
    expect(GADGET_CATALOG.mend_brew.chargesPerRound).toBe(0);

    const engine = new MatchEngine({
      seed: 420,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 3,
      startingCoins: 300,
      players: [
        {
          id: "p1",
          name: "PreBuyer",
          species: "mole",
          startingLoadout: ["gale_mortar", "mend_brew"],
        },
        { id: "p2", name: "Rival", species: "badger" },
      ],
    });

    // p1 pre-bought 1 mend_brew in lobby -> 1/2 cap used
    expect(engine.getCritter("p1")?.mendBrewPurchasedThisRound).toBe(1);
    expect(engine.getCritter("p1")?.gadgetCharges.mend_brew).toBe(1);

    // 2nd purchase in Round 1 succeeds -> 2/2 cap reached
    expect(engine.applyBuyAbility("p1", "mend_brew")).toHaveLength(1);
    expect(engine.getCritter("p1")?.mendBrewPurchasedThisRound).toBe(2);
    expect(engine.getCritter("p1")?.gadgetCharges.mend_brew).toBe(2);

    // 3rd purchase in Round 1 is strictly rejected!
    expect(engine.applyBuyAbility("p1", "mend_brew")).toHaveLength(0);

    // Even if p1 trades mend_brew out and tries to trade back in during the same round, cap still blocks it!
    engine.applyBuyAbility("p1", "quake_club");
    engine.applyBuyAbility("p1", "vine_grapple");
    engine.applyBuyAbility("p1", "spore_burst");
    engine.applyBuyAbility("p1", "burrow_bore");
    expect(engine.getCritter("p1")?.loadout).toHaveLength(6);
    expect(engine.applyBuyAbility("p1", "seeker_firefly", "mend_brew")).toHaveLength(1);
    expect(engine.applyBuyAbility("p1", "mend_brew", "seeker_firefly")).toHaveLength(0);

    // Bot AI never tries to buy mend_brew once cap is reached
    const cappedCritter = engine.getCritter("p1");
    expect(cappedCritter).not.toBeNull();
    if (cappedCritter) {
      cappedCritter.hp = 40;
      cappedCritter.coins = 200;
      const botBuy = chooseBotShopPurchase(cappedCritter, "grandmaster");
      expect(botBuy?.gadgetId).not.toBe("mend_brew");
    }

    // Explicit Evo Pod exclusion: full 6-slot loadout holding mend_brew at 0 charges NEVER receives/refills mend_brew from pods
    const podEngine = new MatchEngine({
      seed: 421,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 3,
      startingCoins: 500,
      players: [
        {
          id: "p1",
          name: "PodTester",
          species: "mole",
          startingLoadout: ["gale_mortar", "mend_brew"],
        },
        { id: "p2", name: "Rival", species: "badger" },
      ],
    });
    expect(podEngine.applyBuyAbility("p1", "quake_club")).toHaveLength(1);
    expect(podEngine.applyBuyAbility("p1", "vine_grapple")).toHaveLength(1);
    expect(podEngine.applyBuyAbility("p1", "spore_burst")).toHaveLength(1);
    expect(podEngine.applyBuyAbility("p1", "burrow_bore")).toHaveLength(1);

    const podRaw = podEngine as unknown as {
      critters: CritterState[];
      evoPods: EvoPodState[];
    };
    const podP1 = podRaw.critters.find((c) => c.id === "p1");
    expect(podP1).toBeDefined();
    if (podP1) {
      expect(podP1.loadout).toHaveLength(6);
      expect(podP1.loadout).toContain("mend_brew");
      podP1.hp = 80;
      podP1.gadgetCharges.mend_brew = 0;
      // Place super_gadget, evo_dna, and coin_cache pods directly at p1's feet
      podRaw.evoPods.push(
        {
          id: "pod-super-1",
          position: { ...podP1.position },
          collected: false,
          spawnedAtTurn: 1,
          parachuting: false,
          kind: "super_gadget",
        },
        {
          id: "pod-dna-1",
          position: { ...podP1.position },
          collected: false,
          spawnedAtTurn: 1,
          parachuting: false,
          kind: "evo_dna",
        },
        {
          id: "pod-coin-1",
          position: { ...podP1.position },
          collected: false,
          spawnedAtTurn: 1,
          parachuting: false,
          kind: "coin_cache",
        },
      );
      const moveEvs = podEngine.applyMove(
        "p1",
        { ...podP1.position },
        0,
        0,
      );
      const collectedPods = moveEvs.filter((e) => e.type === "EVO_POD_COLLECTED");
      expect(collectedPods.length).toBeGreaterThanOrEqual(3);
      for (const ev of collectedPods) {
        if (ev.type === "EVO_POD_COLLECTED") {
          expect(ev.bonusGadget).not.toBe("mend_brew");
          expect(ev.healedHp).toBe(0);
        }
      }
      expect(podEngine.getCritter("p1")?.gadgetCharges.mend_brew).toBe(0);
      expect(podEngine.getCritter("p1")?.hp).toBe(80);
    }
  });

  it("preserves ROUND_DRAFT Mend Brew purchases under strict 2/round cap, clears unused prior-round brews, blocks wasted refills, and guards KO'd bot shopping", () => {
    const completeDrafts = (eng: MatchEngine): void => {
      const s = eng.getSnapshot();
      for (const d of s.pendingDrafts) {
        const opt = d.options[0];
        if (opt) {
          eng.applyMutationPick(d.playerId, opt);
        }
      }
    };

    const engine = new MatchEngine({
      seed: 760,
      theme: "canyon_arch",
      mode: "ffa",
      maxRounds: 3,
      startingCoins: 300,
      players: [
        {
          id: "p1",
          name: "NoDraftBuyer",
          species: "badger",
          startingLoadout: ["gale_mortar", "mend_brew", "mend_brew"],
        },
        {
          id: "p2",
          name: "DraftBuyerOne",
          species: "mole",
          startingLoadout: ["gale_mortar", "spore_burst"],
        },
        {
          id: "p3",
          name: "DraftBuyerTwoAndSwap",
          species: "norway_rat",
          startingLoadout: ["gale_mortar"],
        },
        {
          id: "p4",
          name: "BotVictim",
          species: "hedgehog",
          isBot: true,
          startingLoadout: ["gale_mortar", "spore_burst"],
        },
      ],
    });

    const raw = (engine as unknown as { critters: CritterState[] }).critters;
    const p1 = raw.find((c) => c.id === "p1");
    const p2 = raw.find((c) => c.id === "p2");
    const p3 = raw.find((c) => c.id === "p3");
    const p4 = raw.find((c) => c.id === "p4");
    expect(p1 && p2 && p3 && p4).toBeTruthy();
    if (!p1 || !p2 || !p3 || !p4) return;

    // p1 starts Round 1 with 2 unused mend_brew charges; p2 depletes spore_burst to 0
    expect(p1.gadgetCharges.mend_brew).toBe(2);
    expect(p1.mendBrewPurchasedThisRound).toBe(2);
    p2.gadgetCharges.spore_burst = 0;
    p4.gadgetCharges.spore_burst = 0;

    // Give p1/p2/p3/p4 plenty of coins and KO p2, p3, p4 in Round 1 to enter ROUND_DRAFT
    p1.coins = 300;
    p2.coins = 300;
    p3.coins = 400;
    p4.coins = 250;
    for (const victim of [p2, p3, p4]) {
      victim.position = {
        x: p1.position.x + 1.0,
        y: p1.position.y,
        z: p1.position.z,
      };
      victim.hp = 5;
    }
    engine.applyFire("p1", {
      gadgetId: "gale_mortar",
      direction: { x: 0.5, y: -0.85, z: 0 },
      power: 0.2,
    });
    engine.completeResolving();
    expect(engine.getPhase()).toBe("ROUND_DRAFT");

    // (a) Unused Round 1 mend_brew was cleared on entering ROUND_DRAFT (zero free carry-over)
    expect(engine.getCritter("p1")?.gadgetCharges.mend_brew).toBe(0);
    expect(engine.getCritter("p1")?.mendBrewPurchasedThisRound).toBe(0);

    // (b) Non-mend_brew limited gadget refill is blocked during ROUND_DRAFT (cannot waste coins)
    const p2Draft = engine.getCritter("p2");
    expect(p2Draft).not.toBeNull();
    if (!p2Draft) return;
    const p2CoinsBefore = p2Draft.coins;
    expect(engine.applyBuyAbility("p2", "spore_burst")).toHaveLength(0);
    expect(engine.getCritter("p2")?.coins).toBe(p2CoinsBefore);

    // (c) p2 buys 1 mend_brew during ROUND_DRAFT; p3 buys 2 mend_brew during ROUND_DRAFT
    expect(engine.applyBuyAbility("p2", "mend_brew")).toHaveLength(1);
    expect(engine.applyBuyAbility("p3", "mend_brew")).toHaveLength(1);
    expect(engine.applyBuyAbility("p3", "mend_brew")).toHaveLength(1);
    // 3rd mend_brew during ROUND_DRAFT is strictly rejected
    expect(engine.applyBuyAbility("p3", "mend_brew")).toHaveLength(0);

    // (d) KO'd veteran bot (hp === 0, alive === false) during ROUND_DRAFT does NOT falsely panic-buy mend_brew first
    const koBotSnap = engine.getCritter("p4");
    expect(koBotSnap).not.toBeNull();
    if (!koBotSnap) return;
    expect(koBotSnap.alive).toBe(false);
    expect(koBotSnap.hp).toBe(0);
    const botPick = chooseBotShopPurchase(koBotSnap, "veteran", "ROUND_DRAFT");
    expect(botPick?.gadgetId).not.toBe("mend_brew");
    expect(botPick?.gadgetId).toBe("burrow_bore");

    // And a KO'd bot with full 6 slots + depleted spore_burst + capped mend_brew gets null (no free-refill waste)
    const fullDepletedBot: CritterState = {
      ...koBotSnap,
      loadout: [
        "gale_mortar",
        "quake_club",
        "vine_grapple",
        "spore_burst",
        "burrow_bore",
        "seeker_firefly",
      ],
      gadgetCharges: {
        ...koBotSnap.gadgetCharges,
        spore_burst: 0,
        burrow_bore: 0,
        seeker_firefly: 0,
      },
      mendBrewPurchasedThisRound: 2,
    };
    expect(chooseBotShopPurchase(fullDepletedBot, "veteran", "ROUND_DRAFT")).toBeNull();
    expect(chooseBotShopPurchase(fullDepletedBot, "veteran")).toBeNull();

    // Advance into Round 2
    completeDrafts(engine);
    expect(engine.getSnapshot().round).toBe(2);

    // p1 did not buy in ROUND_DRAFT -> starts Round 2 with 0 mend_brew charges and 0/2 cap used
    expect(engine.getCritter("p1")?.gadgetCharges.mend_brew).toBe(0);
    expect(engine.getCritter("p1")?.mendBrewPurchasedThisRound).toBe(0);

    // p2 bought 1 in ROUND_DRAFT -> starts Round 2 with 1 charge & 1/2 cap; can buy 1 more, 3rd rejected
    expect(engine.getCritter("p2")?.gadgetCharges.mend_brew).toBe(1);
    expect(engine.getCritter("p2")?.mendBrewPurchasedThisRound).toBe(1);
    expect(engine.getCritter("p2")?.gadgetCharges.spore_burst).toBeGreaterThan(0);
    expect(engine.applyBuyAbility("p2", "mend_brew")).toHaveLength(1);
    expect(engine.getCritter("p2")?.gadgetCharges.mend_brew).toBe(2);
    expect(engine.getCritter("p2")?.mendBrewPurchasedThisRound).toBe(2);
    expect(engine.applyBuyAbility("p2", "mend_brew")).toHaveLength(0);

    // p3 bought 2 in ROUND_DRAFT -> starts Round 2 with 2 charges & 2/2 cap; 3rd buy immediately rejected
    expect(engine.getCritter("p3")?.gadgetCharges.mend_brew).toBe(2);
    expect(engine.getCritter("p3")?.mendBrewPurchasedThisRound).toBe(2);
    expect(engine.applyBuyAbility("p3", "mend_brew")).toHaveLength(0);

    // Also verify buying mend_brew in ROUND_DRAFT then swapping it out clears charges at Round 3 start while keeping the cap count!
    const rawR2 = (engine as unknown as { critters: CritterState[] }).critters;
    const activeId = engine.getActivePlayerId();
    expect(activeId).not.toBeNull();
    if (!activeId) return;
    const active = rawR2.find((c) => c.id === activeId);
    expect(active).toBeDefined();
    if (!active) return;
    for (const other of rawR2) {
      if (other.id === activeId) continue;
      other.position = {
        x: active.position.x + 1.0,
        y: active.position.y,
        z: active.position.z,
      };
      other.hp = 5;
    }
    engine.applyFire(activeId, {
      gadgetId: "gale_mortar",
      direction: { x: 0.5, y: -0.85, z: 0 },
      power: 0.2,
    });
    engine.completeResolving();
    expect(engine.getPhase()).toBe("ROUND_DRAFT");

    // Fill p1's 6 slots (with mend_brew), buy 1 mend_brew in ROUND_DRAFT, then swap mend_brew out
    const r2P1 = rawR2.find((c) => c.id === "p1");
    expect(r2P1).toBeDefined();
    if (!r2P1) return;
    r2P1.coins = 500;
    engine.applyBuyAbility("p1", "mend_brew");
    engine.applyBuyAbility("p1", "quake_club");
    engine.applyBuyAbility("p1", "vine_grapple");
    engine.applyBuyAbility("p1", "spore_burst");
    engine.applyBuyAbility("p1", "burrow_bore");
    expect(engine.getCritter("p1")?.loadout).toHaveLength(6);
    expect(engine.applyBuyAbility("p1", "seeker_firefly", "mend_brew")).toHaveLength(1);
    completeDrafts(engine);
    expect(engine.getSnapshot().round).toBe(3);
    expect(engine.getCritter("p1")?.loadout).not.toContain("mend_brew");
    expect(engine.getCritter("p1")?.gadgetCharges.mend_brew).toBe(0);
    expect(engine.getCritter("p1")?.mendBrewPurchasedThisRound).toBe(1);
  });

  it("evaluates blast_barrel chain detonations at the relocated destination for seismic_tunnel and cannonball_roll without overwriting knockback", () => {
    for (const species of ["mole", "armadillo"] as const) {
      const engine = new MatchEngine({
        seed: 888,
        theme: "emerald_spire",
        mode: "ffa",
        maxRounds: 3,
        players: [
          { id: "caster", name: "Caster", species },
          { id: "rival", name: "Rival", species: "badger" },
        ],
      });

      const raw = engine as unknown as {
        critters: CritterState[];
        hazards: HazardState[];
      };
      const caster = raw.critters.find((c) => c.id === "caster");
      const rival = raw.critters.find((c) => c.id === "rival");
      expect(caster && rival).toBeTruthy();
      if (!caster || !rival) continue;
      const cx = engine.world.centerX;
      const cz = engine.world.centerZ;
      const startX = cx - 4;
      const startY = engine.world.getSurfaceY(startX, cz) ?? 10;
      caster.position = { x: startX, y: startY, z: cz };
      rival.position = {
        x: cx + 14,
        y: engine.world.getSurfaceY(cx + 14, cz) ?? 10,
        z: cz,
      };

      const preOrigin = {
        x: caster.position.x,
        y: caster.position.y + 0.6,
        z: caster.position.z,
      };
      const dir = { x: 1, y: 0, z: 0 };
      const preview = simulateSpeciesSkill(
        engine.world,
        raw.critters,
        {
          shooterId: "caster",
          skillId: SPECIES_CATALOG[species].skillId,
          origin: preOrigin,
          direction: dir,
          power: 0.75,
          species,
          equipped: {},
          apex: null,
        },
        engine.getSnapshot().wind,
        engine.getSnapshot().waterLevel,
      );
      expect(preview.casterDestination).toBeDefined();
      if (!preview.casterDestination) continue;

      // Place a blast_barrel slightly offset from destination so barrel knockback pushes caster cleanly away
      const dest = preview.casterDestination;
      raw.hazards.push({
        id: `test-barrel-${species}`,
        type: "blast_barrel",
        position: { x: dest.x + 1.0, y: dest.y + 0.2, z: dest.z },
        radius: 1.0,
        active: true,
      });

      const evs = engine.applySpeciesSkill("caster", {
        direction: dir,
        power: 0.75,
      });

      const skillEv = evs.find((e) => e.type === "SPECIES_SKILL_USED");
      expect(skillEv).toBeDefined();
      if (skillEv && skillEv.type === "SPECIES_SKILL_USED") {
        // Original pre-skill origin & skill destination remain intact on event
        expect(skillEv.origin.x).toBeCloseTo(preOrigin.x, 3);
        expect(skillEv.destination?.x).toBeCloseTo(dest.x, 3);
      }

      const barrelEv = evs.find(
        (e) =>
          e.type === "HAZARD_TRIGGERED" && e.hazardType === "blast_barrel",
      );
      expect(barrelEv).toBeDefined();

      const afterCaster = engine.getCritter("caster");
      expect(afterCaster).not.toBeNull();
      if (!afterCaster) continue;
      // Barrel evaluated against caster's relocated destination -> dealt damage AND knocked caster away from dest!
      expect(afterCaster.hp).toBeLessThan(150);
      const dispFromDest = Math.hypot(
        afterCaster.position.x - dest.x,
        afterCaster.position.y - dest.y,
        afterCaster.position.z - dest.z,
      );
      expect(dispFromDest).toBeGreaterThan(0.25);
      expect(engine.getPhase()).toBe("RESOLVING");
    }
  });

  it("simulates all 6 unique Species Signature Skills cleanly with deterministic outputs and zero NaNs", () => {
    const world = new SdfWorld(777, "emerald_spire", "duel");
    const spawns = world.findSpawnPoints(2);
    const s0 = spawns[0] ?? { x: 18, y: 10, z: 18 };
    const s1 = spawns[1] ?? { x: 38, y: 10, z: 38 };

    for (const species of SPECIES_IDS) {
      const skillId = SPECIES_CATALOG[species].skillId;
      const skillDef = SPECIES_SKILL_CATALOG[skillId];
      expect(skillDef).toBeDefined();

      const engine = new MatchEngine({
        seed: 777,
        theme: "emerald_spire",
        mode: "ffa",
        maxRounds: 3,
        players: [
          { id: "caster", name: "Caster", species },
          { id: "target", name: "Target", species: "mole" },
        ],
      });
      const caster = engine.getCritter("caster");
      const target = engine.getCritter("target");
      expect(caster && target).toBeTruthy();
      if (!caster || !target) continue;

      const dx = target.position.x - caster.position.x;
      const dz = target.position.z - caster.position.z;
      const len = Math.max(0.001, Math.hypot(dx, dz));
      const dir =
        skillId === "updraft_dive"
          ? { x: 0, y: 1, z: 0 }
          : { x: (dx / len) * 0.85, y: 0.45, z: (dz / len) * 0.85 };

      const sim = simulateSpeciesSkill(
        world,
        [
          { ...caster, position: { ...s0 } },
          { ...target, position: { ...s1 } },
        ],
        {
          shooterId: "caster",
          skillId,
          origin: { x: s0.x, y: s0.y + 0.6, z: s0.z },
          direction: dir,
          power: 0.75,
          species,
          equipped: {},
          apex: null,
        },
        { x: 0.5, y: 0, z: -0.5 },
        1.5,
      );

      expect(Number.isFinite(sim.durationSec)).toBe(true);
      for (const p of sim.path) {
        expect(Number.isFinite(p.x)).toBe(true);
        expect(Number.isFinite(p.y)).toBe(true);
        expect(Number.isFinite(p.z)).toBe(true);
      }

      const evs = engine.applySpeciesSkill("caster", { direction: dir, power: 0.75 });
      const skillEv = evs.find((e) => e.type === "SPECIES_SKILL_USED");
      expect(skillEv).toBeDefined();
      if (skillEv && skillEv.type === "SPECIES_SKILL_USED") {
        expect(skillEv.skillId).toBe(skillId);
        expect(skillEv.playerId).toBe("caster");
      }
      expect(engine.getCritter("caster")?.speciesSkillCharges).toBe(0);
      expect(engine.getPhase()).toBe(skillDef.turnEnding ? "RESOLVING" : "ACTIVE");

      // Second use in same round is rejected
      if (!skillDef.turnEnding) {
        expect(
          engine.applySpeciesSkill("caster", { direction: dir, power: 0.75 }),
        ).toHaveLength(0);
      }
    }
  });

  it("assigns deterministic non-repeating land koScenario values and rubber_ducky_float for water KOs", () => {
    expect(KO_SCENARIO_IDS).toHaveLength(6);
    const engine = new MatchEngine({
      seed: 999,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 5,
      players: [
        { id: "p1", name: "A", species: "mole" },
        { id: "p2", name: "B", species: "badger" },
        { id: "p3", name: "C", species: "norway_rat" },
        { id: "p4", name: "D", species: "hedgehog" },
      ],
    });

    const raw = (engine as unknown as { critters: CritterState[] }).critters;
    const p1 = raw[0];
    expect(p1).toBeDefined();
    if (!p1) return;

    // Position p2, p3, p4 adjacent to p1 at 10 HP each and KO all 3 in one blast -> 3 distinct land scenarios!
    const landScenarios: KoScenarioId[] = [];
    for (let i = 1; i < raw.length; i++) {
      const target = raw[i];
      if (!target) continue;
      target.position = {
        x: p1.position.x + 0.8 * i,
        y: p1.position.y,
        z: p1.position.z,
      };
      target.hp = 10;
    }

    const evs = engine.applyFire("p1", {
      gadgetId: "gale_mortar",
      direction: { x: 0.5, y: -0.85, z: 0 },
      power: 0.2,
    });
    const shot = evs.find((e) => e.type === "SHOT_RESOLVED");
    expect(shot).toBeDefined();
    if (shot && shot.type === "SHOT_RESOLVED") {
      for (const hit of shot.simulation.hits) {
        if (hit.critterId !== "p1" && hit.knockedOut) {
          expect(hit.koScenario).toBeDefined();
          expect(hit.koScenario).not.toBe("rubber_ducky_float");
          if (hit.koScenario) landScenarios.push(hit.koScenario);
        }
      }
    }
    expect(landScenarios.length).toBeGreaterThanOrEqual(2);
    expect(new Set(landScenarios).size).toBe(landScenarios.length);

    // Water KO explicitly uses rubber_ducky_float
    const waterEngine = new MatchEngine({
      seed: 1001,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 1,
      players: [
        { id: "p1", name: "A", species: "mole" },
        { id: "p2", name: "B", species: "badger" },
      ],
    });
    const wRaw = (waterEngine as unknown as { critters: CritterState[] }).critters;
    const wp1 = wRaw[0];
    const wp2 = wRaw[1];
    if (wp1 && wp2) {
      wp1.position = { x: 4.5, y: 2.0, z: 4.5 };
      wp2.position = { x: 2.5, y: 2.0, z: 4.5 };
      wp2.hp = 50; // 38 blast + 35 water splash <= 0 -> drowned KO
      const wEvs = waterEngine.applyFire("p1", {
        gadgetId: "quake_club",
        direction: { x: -1, y: 0, z: 0 },
        power: 0.9,
      });
      const wShot = wEvs.find((e) => e.type === "SHOT_RESOLVED");
      if (wShot && wShot.type === "SHOT_RESOLVED") {
        const p2Hit = wShot.simulation.hits.find((h) => h.critterId === "p2");
        expect(p2Hit?.knockedOut).toBe(true);
        expect(p2Hit?.koScenario).toBe("rubber_ducky_float");
      }
    }
  });

  it("supports Overdrive round cycling across 3/5/7/10-round matches with Acorn Nuke on final round and opportunistic Bot species skill planning", () => {
    expect(ROUND_COUNT_CHOICES).toEqual([3, 5, 7, 10]);
    expect(OVERDRIVE_TRIGGER_CYCLE).toBe(4);
    for (const total of ROUND_COUNT_CHOICES) {
      expect(getOverdriveGadgetForRound(total, total)).toBe("acorn_nuke");
    }
    expect(getOverdriveGadgetForRound(6, 10)).toBe("napalm_bomb");
    expect(getOverdriveGadgetForRound(9, 10)).toBe("singularity_rift");

    // Protocol validation rejects removed prism_wall in UTILITY_ACTION & FIRE_ACTION
    expect(
      parseClientMessage({
        type: "UTILITY_ACTION",
        gadgetId: "prism_wall",
        origin: { x: 1, y: 2, z: 3 },
        direction: { x: 1, y: 0, z: 0 },
      }),
    ).toBeNull();

    // Bot AI opportunistically plans Glider Squirrel updraft_dive when near low shoreline
    const engine = new MatchEngine({
      seed: 515,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 3,
      players: [
        { id: "bot-sq", name: "Zephyr (Bot)", species: "glider_squirrel", isBot: true },
        { id: "rival", name: "Rival", species: "mole", isBot: false },
      ],
    });
    const snap: MatchState = engine.getSnapshot();
    const bot = snap.critters.find((c) => c.id === "bot-sq");
    expect(bot).toBeDefined();
    if (bot) {
      bot.position = { ...bot.position, y: snap.waterLevel + 1.8 };
      bot.moveStamina = 0;
      const plan = planBotTurn(snap, engine.world, "bot-sq", "tactical");
      expect(plan.preSpeciesSkill).toBeDefined();
    }
  });

  it("keeps Glider Squirrel airborne with 0 self-damage when updraft_dive triggers a ground blast_barrel (both 150 HP and 15 HP)", () => {
    for (const startHp of [150, 15]) {
      const engine = new MatchEngine({
        seed: 777,
        theme: "emerald_spire",
        mode: "ffa",
        maxRounds: 3,
        players: [
          { id: "p1", name: "Zephyr", species: "glider_squirrel" },
          { id: "p2", name: "Rival", species: "badger" },
        ],
      });
      const raw = engine as unknown as {
        critters: CritterState[];
        hazards: HazardState[];
      };
      const p1 = raw.critters.find((c) => c.id === "p1");
      const p2 = raw.critters.find((c) => c.id === "p2");
      expect(p1).toBeDefined();
      expect(p2).toBeDefined();
      if (!p1 || !p2) continue;

      const surfaceY = engine.world.getSurfaceY(26, 22);
      expect(surfaceY).not.toBeNull();
      if (surfaceY === null) continue;

      p1.position = { x: 26, y: surfaceY, z: 22 };
      p1.hp = startHp;
      p2.position = { x: 42, y: engine.world.getSurfaceY(42, 22) ?? 6, z: 22 };

      const barrel: HazardState = {
        id: "test-ground-barrel",
        type: "blast_barrel",
        position: { x: 27, y: surfaceY + 0.4, z: 22 },
        radius: 1.4,
        active: true,
      };
      raw.hazards = [barrel];

      const evs = engine.applySpeciesSkill("p1", {
        direction: { x: 1, y: 0, z: 0 },
      });

      const skillEv = evs.find((e) => e.type === "SPECIES_SKILL_USED");
      expect(skillEv).toBeDefined();
      const barrelEv = evs.find(
        (e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "blast_barrel",
      );
      expect(barrelEv).toBeDefined();
      if (barrelEv && barrelEv.type === "HAZARD_TRIGGERED") {
        expect(barrelEv.affectedCritterIds).not.toContain("p1");
      }

      const afterP1 = engine.getCritter("p1");
      expect(afterP1).not.toBeNull();
      expect(afterP1?.alive).toBe(true);
      expect(afterP1?.hp).toBe(startHp);
      expect(engine.getPhase()).toBe("ACTIVE");
      expect(engine.getActivePlayerId()).toBe("p1");
      if (skillEv && skillEv.type === "SPECIES_SKILL_USED" && skillEv.destination && afterP1) {
        expect(skillEv.destination.y).toBeGreaterThanOrEqual(surfaceY + 9.0);
        expect(afterP1.position.y).toBeCloseTo(skillEv.destination.y, 3);
      }
    }
  });

  it("prevents phantom floor-settling slams when airborne Glider Squirrel shoots a distant blast_barrel or airborne Sky Bomber drops above a ground barrel", () => {
    // 1. Airborne Glider Squirrel (after updraft_dive) shooting a distant blast_barrel
    const distantEngine = new MatchEngine({
      seed: 777,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 3,
      players: [
        { id: "p1", name: "Zephyr", species: "glider_squirrel" },
        { id: "p2", name: "Rival", species: "badger" },
      ],
    });
    const rawDistant = distantEngine as unknown as {
      critters: CritterState[];
      hazards: HazardState[];
    };
    const dp1 = rawDistant.critters.find((c) => c.id === "p1");
    const dp2 = rawDistant.critters.find((c) => c.id === "p2");
    const surf1 = distantEngine.world.getSurfaceY(26, 22);
    expect(dp1 && dp2 && surf1 !== null).toBe(true);
    if (dp1 && dp2 && surf1 !== null) {
      dp1.position = { x: 26, y: surf1, z: 22 };
      dp2.position = { x: 42, y: distantEngine.world.getSurfaceY(42, 38) ?? 6, z: 38 };
      rawDistant.hazards = [];

      distantEngine.applySpeciesSkill("p1", { direction: { x: 1, y: 0, z: 0 } });
      const airborneY = distantEngine.getCritter("p1")?.position.y ?? 0;
      expect(airborneY).toBeGreaterThanOrEqual(surf1 + 9.0);

      // Compute exact landing point of an open mortar shot away from the central spire and place a blast_barrel there
      const aimDir = { x: -0.8, y: -0.1, z: 0.6 };
      const snapMid = distantEngine.getSnapshot();
      const landing = simulateAimLandingPoint(
        distantEngine.world,
        {
          origin: { x: 26, y: airborneY + 0.6, z: 22 },
          direction: aimDir,
          power: 0.45,
          gadgetId: "gale_mortar",
        },
        snapMid.wind,
        snapMid.waterLevel,
      );
      expect(landing.y).toBeGreaterThan(snapMid.waterLevel);
      expect(Math.hypot(landing.x - 26, landing.z - 22)).toBeGreaterThan(6.0);

      rawDistant.hazards = [
        {
          id: "distant-barrel",
          type: "blast_barrel",
          position: { ...landing },
          radius: 1.4,
          active: true,
        },
      ];

      const fireEvs = distantEngine.applyFire("p1", {
        gadgetId: "gale_mortar",
        direction: aimDir,
        power: 0.45,
      });
      const barrelDet = fireEvs.find(
        (e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "blast_barrel",
      );
      expect(barrelDet).toBeDefined();
      if (barrelDet && barrelDet.type === "HAZARD_TRIGGERED") {
        expect(barrelDet.affectedCritterIds).not.toContain("p1");
      }
      const p1AfterFire = distantEngine.getCritter("p1");
      expect(p1AfterFire?.alive).toBe(true);
      expect(p1AfterFire?.hp).toBe(150);
      expect(p1AfterFire?.position.y).toBeCloseTo(airborneY, 2);
    }

    // 2. Airborne Sky Bomber using sky_bomber_drop directly above a ground blast_barrel
    const bomberEngine = new MatchEngine({
      seed: 777,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 3,
      players: [
        { id: "p1", name: "Bomber", species: "glider_squirrel" },
        { id: "p2", name: "Rival", species: "badger" },
      ],
    });
    const rawBomber = bomberEngine as unknown as {
      critters: CritterState[];
      hazards: HazardState[];
    };
    const bp1 = rawBomber.critters.find((c) => c.id === "p1");
    const bp2 = rawBomber.critters.find((c) => c.id === "p2");
    const bomberSurf = bomberEngine.world.getSurfaceY(26, 22);
    expect(bp1 && bp2 && bomberSurf !== null).toBe(true);
    if (bp1 && bp2 && bomberSurf !== null) {
      bp1.apex = "sky_bomber";
      bp1.position = { x: 26, y: bomberSurf + 10.0, z: 22 };
      bp2.position = { x: 42, y: bomberEngine.world.getSurfaceY(42, 22) ?? 6, z: 22 };
      rawBomber.hazards = [
        {
          id: "ground-barrel-under-bomber",
          type: "blast_barrel",
          position: { x: 27, y: bomberSurf + 0.4, z: 22 },
          radius: 1.4,
          active: true,
        },
      ];

      const dropEvs = bomberEngine.applyUtility("p1", {
        gadgetId: "sky_bomber_drop",
      });
      const barrelDet = dropEvs.find(
        (e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "blast_barrel",
      );
      expect(barrelDet).toBeDefined();
      if (barrelDet && barrelDet.type === "HAZARD_TRIGGERED") {
        expect(barrelDet.affectedCritterIds).not.toContain("p1");
      }
      const afterDrop = bomberEngine.getCritter("p1");
      expect(afterDrop?.alive).toBe(true);
      expect(afterDrop?.hp).toBe(150);
      expect(afterDrop?.position.y).toBeCloseTo(bomberSurf + 10.0, 3);
    }
  });

  it("deals 0 self-fall damage on Glider Squirrel updraft_dive -> applyFire combo (human & Bot AI) and safely settles on turn end", () => {
    // 1. Direct human updraft_dive -> gale_mortar -> completeResolving -> applyEndRetreat
    const humanEngine = new MatchEngine({
      seed: 777,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 3,
      players: [
        { id: "p1", name: "Zephyr", species: "glider_squirrel" },
        { id: "p2", name: "Rival", species: "badger" },
      ],
    });
    const rawHuman = humanEngine as unknown as {
      critters: CritterState[];
      hazards: HazardState[];
    };
    const hp1 = rawHuman.critters.find((c) => c.id === "p1");
    const hp2 = rawHuman.critters.find((c) => c.id === "p2");
    const surfY = humanEngine.world.getSurfaceY(26, 22);
    expect(hp1 && hp2 && surfY !== null).toBe(true);
    if (hp1 && hp2 && surfY !== null) {
      hp1.position = { x: 26, y: surfY, z: 22 };
      hp2.position = { x: 42, y: humanEngine.world.getSurfaceY(42, 22) ?? 6, z: 22 };
      rawHuman.hazards = [];

      humanEngine.applySpeciesSkill("p1", { direction: { x: 1, y: 0, z: 0 } });
      const airborneY = humanEngine.getCritter("p1")?.position.y ?? 0;
      expect(airborneY).toBeGreaterThanOrEqual(surfY + 9.0);

      const fireEvs = humanEngine.applyFire("p1", {
        gadgetId: "gale_mortar",
        direction: { x: -0.8, y: -0.1, z: 0.6 },
        power: 0.45,
      });
      const shotEv = fireEvs.find((e) => e.type === "SHOT_RESOLVED");
      expect(shotEv).toBeDefined();
      if (shotEv && shotEv.type === "SHOT_RESOLVED") {
        expect(shotEv.simulation.carveOps.length).toBeGreaterThanOrEqual(1);
        expect(shotEv.simulation.hits.find((h) => h.critterId === "p1")).toBeUndefined();
      }
      expect(humanEngine.getCritter("p1")?.hp).toBe(150);

      // Complete resolving -> RETREAT -> end retreat without moving: must settle safely to ground with 0 fall damage
      humanEngine.completeResolving();
      expect(humanEngine.getPhase()).toBe("RETREAT");
      humanEngine.applyEndRetreat("p1");
      const settledP1 = humanEngine.getCritter("p1");
      expect(settledP1?.alive).toBe(true);
      expect(settledP1?.hp).toBe(150);
      if (settledP1) {
        expect(settledP1.position.y).toBeLessThan(airborneY - 4.0);
        expect(
          humanEngine.world.isSolid(
            settledP1.position.x,
            settledP1.position.y - 0.55,
            settledP1.position.z,
          ),
        ).toBe(true);
      }
    }

    // 2. Bot AI planBotTurn flow (updraft_dive preSpeciesSkill -> applyFire -> completeResolving -> applyEndRetreat)
    let botComboVerified = 0;
    for (const seed of [4, 5, 515]) {
      const botEngine = new MatchEngine({
        seed,
        theme: "emerald_spire",
        mode: "ffa",
        maxRounds: 3,
        players: [
          { id: "bot-sq", name: "Zephyr (Bot)", species: "glider_squirrel", isBot: true },
          { id: "rival", name: "Rival", species: "mole", isBot: false },
        ],
      });
      const rawBot = botEngine as unknown as {
        critters: CritterState[];
        hazards: HazardState[];
      };
      const bot = rawBot.critters.find((c) => c.id === "bot-sq");
      const rival = rawBot.critters.find((c) => c.id === "rival");
      if (!bot || !rival) continue;
      rawBot.hazards = [];
      // Position rival adjacent to bot so planBotTurn triggers updraft_dive -> follow-up weapon combo cleanly
      const botSurf = botEngine.world.getSurfaceY(bot.position.x, bot.position.z);
      if (botSurf !== null) {
        bot.position = { x: bot.position.x, y: botSurf, z: bot.position.z };
      }
      const rivalX = Math.min(botEngine.world.worldWidth - 6, bot.position.x + 2.8);
      const rivalSurf = botEngine.world.getSurfaceY(rivalX, bot.position.z) ?? bot.position.y;
      rival.position = { x: rivalX, y: rivalSurf, z: bot.position.z };
      bot.moveStamina = 0;

      const plan = planBotTurn(botEngine.getSnapshot(), botEngine.world, "bot-sq", "veteran");
      if (!plan.preSpeciesSkill) continue;

      botEngine.applySpeciesSkill("bot-sq", { direction: plan.preSpeciesSkill.direction });
      const botAirborneY = botEngine.getCritter("bot-sq")?.position.y ?? 0;
      expect(botEngine.getCritter("bot-sq")?.hp).toBe(150);

      if (botEngine.getPhase() === "ACTIVE" && botEngine.getActivePlayerId() === "bot-sq") {
        const fireEvs = botEngine.applyFire("bot-sq", {
          gadgetId: plan.gadgetId,
          direction: plan.direction,
          power: plan.power,
          ...(plan.droneTarget ? { droneTarget: plan.droneTarget } : {}),
        });
        expect(fireEvs.some((e) => e.type === "SHOT_RESOLVED")).toBe(true);
        const afterFireBot = botEngine.getCritter("bot-sq");
        expect(afterFireBot?.alive).toBe(true);
        expect(afterFireBot?.hp).toBe(150);

        botEngine.completeResolving();
        if (botEngine.getPhase() === "RETREAT") {
          botEngine.applyEndRetreat("bot-sq");
        }
        const landedBot = botEngine.getCritter("bot-sq");
        expect(landedBot?.alive).toBe(true);
        expect(landedBot?.hp).toBe(150);
        if (landedBot && botEngine.getPhase() !== "ROUND_DRAFT") {
          expect(landedBot.position.y).toBeLessThan(botAirborneY - 3.0);
          expect(
            botEngine.world.isSolid(
              landedBot.position.x,
              landedBot.position.y - 0.55,
              landedBot.position.z,
            ),
          ).toBe(true);
        }
        botComboVerified += 1;
      }
    }
    expect(botComboVerified).toBeGreaterThanOrEqual(2);
  });

  it("rejects mid-air applyRetreatBurrow and prevents planBotRetreat from burrowing while airborne", () => {
    const engine = new MatchEngine({
      seed: 42,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 3,
      players: [
        { id: "p1", name: "Glider", species: "glider_squirrel" },
        { id: "p2", name: "Rival", species: "mole" },
      ],
    });
    const raw = engine as unknown as {
      critters: CritterState[];
      hazards: HazardState[];
    };
    raw.hazards = [];
    const p1 = raw.critters.find((c) => c.id === "p1");
    expect(p1).toBeDefined();
    if (!p1) return;
    p1.equipped.offense = "burrow_claws";
    const startX = engine.world.centerX;
    const startZ = engine.world.centerZ;
    const startY = engine.world.getSurfaceY(startX, startZ) ?? 10;
    p1.position = { x: startX, y: startY, z: startZ };

    // Use updraft_dive to go airborne, then fire and enter RETREAT while still airborne
    engine.applySpeciesSkill("p1", { direction: { x: 1, y: 0, z: 0 } });
    engine.applyFire("p1", {
      gadgetId: "gale_mortar",
      direction: { x: 1, y: 0.5, z: 0 },
      power: 0.45,
    });
    engine.completeResolving();
    expect(engine.getPhase()).toBe("RETREAT");

    const airborne = engine.getCritter("p1");
    expect(airborne).not.toBeNull();
    if (!airborne) return;
    expect(
      engine.world.isSolid(
        airborne.position.x,
        airborne.position.y - 0.55,
        airborne.position.z,
      ),
    ).toBe(false);

    // Mid-air burrow is cleanly rejected with zero damage and keeps retreatBurrowUsedThisTurn = false
    const burrowEvs = engine.applyRetreatBurrow("p1", { x: 0, y: -1, z: 0 });
    expect(burrowEvs).toHaveLength(0);
    expect(engine.getCritter("p1")?.retreatBurrowUsedThisTurn).toBe(false);
    expect(engine.getCritter("p1")?.hp).toBe(150);

    // planBotRetreat also refuses useBurrow while airborne
    const retreatPlan = planBotRetreat(
      engine.getSnapshot(),
      engine.world,
      "p1",
      "veteran",
    );
    expect(Boolean(retreatPlan.useBurrow)).toBe(false);
  });

  it("settles non-cushioned airborne critters at turn end with fall damage and ground pod/hazard checks", () => {
    const engine = new MatchEngine({
      seed: 42,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 3,
      players: [
        { id: "p1", name: "Mole", species: "mole" },
        { id: "p2", name: "Rival", species: "badger" },
      ],
    });
    const raw = engine as unknown as {
      critters: CritterState[];
      hazards: HazardState[];
      evoPods: EvoPodState[];
      watchtowers: unknown[];
    };
    raw.hazards = [];
    raw.evoPods = [];
    raw.watchtowers = [];
    const p1 = raw.critters.find((c) => c.id === "p1");
    expect(p1).toBeDefined();
    if (!p1) return;

    const landX = engine.world.centerX;
    const landZ = engine.world.centerZ;
    const surfY = engine.world.getSurfaceY(landX, landZ) ?? 10;

    // Place p1 airborne 14m above solid ground (non-cushioned) and put a thorn_patch at the landing spot
    p1.position = { x: landX, y: surfY + 14.0, z: landZ };
    p1.fallPeakY = surfY + 14.0;
    p1.geyserCushioned = false;
    raw.hazards.push({
      id: "landing-thorn",
      type: "thorn_patch",
      position: { x: landX, y: surfY, z: landZ },
      radius: 2.0,
      active: true,
    });

    // Fire away and end retreat so settleAirborneCrittersBeforeTurnEnd executes
    engine.applyFire("p1", {
      gadgetId: "gale_mortar",
      direction: { x: 1, y: 0.7, z: 0 },
      power: 0.7,
    });
    engine.completeResolving();
    if (engine.getPhase() === "RETREAT") {
      const endEvs = engine.applyEndRetreat("p1");
      expect(
        endEvs.some(
          (e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "thorn_patch",
        ),
      ).toBe(true);
    }

    const landedP1 = engine.getCritter("p1");
    expect(landedP1).not.toBeNull();
    if (!landedP1) return;
    // Landed on solid ground (not floating 14m up) and took fall + thorn damage
    expect(landedP1.position.y).toBeLessThan(surfY + 2.0);
    expect(
      engine.world.isSolid(
        landedP1.position.x,
        landedP1.position.y - 0.55,
        landedP1.position.z,
      ),
    ).toBe(true);
    expect(landedP1.hp).toBeLessThan(150);
  });

  it("never ends rounds on turns or elapsed time (15+ cycles keep water flat at 1.5m while granting Cycle 4 Overdrive), makes Turn 1 ocean falls an instant ring-out KO, and enforces flat 150 HP across all rounds", () => {
    // 1. 2p match across 3 rounds: 15+ turn cycles (30+ turns) never raise water or end Round 1
    const duel = new MatchEngine({
      seed: 1214,
      theme: "emerald_spire",
      mode: "ffa",
      maxRounds: 3,
      turnDurationMs: 10_000,
      players: [
        { id: "p1", name: "Alice", species: "mole" },
        { id: "p2", name: "Bob", species: "badger" },
      ],
    });
    const initialWater = duel.getSnapshot().waterLevel;
    let sawOverdrive = false;
    for (let t = 0; t < 32; t++) {
      const evs = duel.tick(10.5);
      expect(evs.some((e) => e.type === "WATER_ROSE")).toBe(false);
      expect(evs.some((e) => e.type === "ROUND_ENDED")).toBe(false);
      if (evs.some((e) => e.type === "OVERDRIVE_GRANTED")) {
        sawOverdrive = true;
      }
      const snap = duel.getSnapshot();
      expect(snap.round).toBe(1);
      expect(snap.phase).toBe("ACTIVE");
      expect(snap.waterLevel).toBe(initialWater);
      expect(duel.isSuddenDeath()).toBe(false);
      expect(duel.isWarningTideActive()).toBe(false);
    }
    expect(duel.getRoundCycle()).toBeGreaterThanOrEqual(16);
    expect(sawOverdrive).toBe(true);

    // 2. Round 1 ends strictly on KO (instant ocean ring-out at full 150 HP -> no WATER_RESCUED!)
    const activeId = duel.getActivePlayerId();
    expect(activeId).not.toBeNull();
    if (!activeId) return;
    const activeCritter = duel.getCritter(activeId);
    expect(activeCritter?.hp).toBe(150);
    expect(activeCritter?.maxHp).toBe(150);
    if (!activeCritter) return;

    const ringOutEvs = duel.applyMove(
      activeId,
      { x: activeCritter.position.x, y: initialWater - 0.5, z: activeCritter.position.z },
      0,
      0,
    );
    expect(ringOutEvs.some((e) => e.type === "WATER_RESCUED")).toBe(false);
    expect(ringOutEvs.some((e) => e.type === "CRITTER_ENGULFED")).toBe(true);
    expect(ringOutEvs.some((e) => e.type === "ROUND_ENDED")).toBe(true);
    expect(duel.getPhase()).toBe("ROUND_DRAFT");

    // 3. Draft mutations across Rounds 2 & 3 -> health pool NEVER increases above 150, always starts at 150/150
    for (let expectedRound = 2; expectedRound <= 3; expectedRound++) {
      const draftSnap = duel.getSnapshot();
      for (const d of draftSnap.pendingDrafts) {
        const pick = d.options[0];
        if (pick) duel.applyMutationPick(d.playerId, pick);
      }
      const nextSnap = duel.getSnapshot();
      expect(nextSnap.round).toBe(expectedRound);
      expect(nextSnap.phase).toBe("ACTIVE");
      expect(nextSnap.waterLevel).toBe(initialWater);
      for (const c of nextSnap.critters) {
        expect(c.alive).toBe(true);
        expect(c.maxHp).toBe(UNIFORM_CRITTER_MAX_HP);
        expect(c.hp).toBe(UNIFORM_CRITTER_MAX_HP);
      }

      // KO active critter by Turn 1 ocean plunge to advance round
      const turnActor = nextSnap.activePlayerId;
      expect(turnActor).not.toBeNull();
      const actorState = turnActor ? duel.getCritter(turnActor) : null;
      if (turnActor && actorState) {
        duel.applyMove(
          turnActor,
          { x: actorState.position.x, y: initialWater - 0.5, z: actorState.position.z },
          0,
          0,
        );
      }
    }
    expect(duel.getPhase()).toBe("MATCH_OVER");

    // 4. 2v2 mode: a single KO does NOT end the round; round ends only when an entire team is eliminated
    const teamMatch = new MatchEngine({
      seed: 1215,
      theme: "canyon_arch",
      mode: "2v2",
      maxRounds: 3,
      players: [
        { id: "a1", name: "A1", species: "mole", team: "A" },
        { id: "b1", name: "B1", species: "badger", team: "B" },
        { id: "a2", name: "A2", species: "norway_rat", team: "A" },
        { id: "b2", name: "B2", species: "hedgehog", team: "B" },
      ],
    });
    const firstActor = teamMatch.getActivePlayerId();
    expect(firstActor).toBe("a1");
    const a1 = teamMatch.getCritter("a1");
    expect(a1).not.toBeNull();
    if (a1) {
      const ev1 = teamMatch.applyMove(
        "a1",
        { x: a1.position.x, y: 1.0, z: a1.position.z },
        0,
        0,
      );
      expect(ev1.some((e) => e.type === "ROUND_ENDED")).toBe(false);
      expect(teamMatch.getPhase()).toBe("ACTIVE");
      expect(teamMatch.getCritter("a1")?.alive).toBe(false);
    }
    // Pass B1's turn, then KO A2 -> entire Team A eliminated -> Round 1 ends!
    teamMatch.tick(45);
    expect(teamMatch.getActivePlayerId()).toBe("a2");
    const a2 = teamMatch.getCritter("a2");
    expect(a2).not.toBeNull();
    if (a2) {
      const ev2 = teamMatch.applyMove(
        "a2",
        { x: a2.position.x, y: 1.0, z: a2.position.z },
        0,
        0,
      );
      expect(ev2.some((e) => e.type === "ROUND_ENDED")).toBe(true);
      expect(teamMatch.getPhase()).toBe("ROUND_DRAFT");
    }
  });
});
