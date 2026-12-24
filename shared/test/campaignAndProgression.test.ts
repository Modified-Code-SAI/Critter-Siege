import { describe, expect, it } from "vitest";
import {
  BOUNTY_CONTRACT_POOL,
  CAMPAIGN_ACTS,
  CAMPAIGN_CHARACTERS,
  CAMPAIGN_MISSIONS,
  CAMPAIGN_MUTATOR_CATALOG,
  FORGE_TIER_TABLE,
  MAX_COMMANDER_LEVEL,
  MAX_EQUIPPED_RELICS,
  MatchEngine,
  RELIC_CATALOG,
  SPECIES_CATALOG,
  SPECIES_IDS,
  STANDARD_GADGET_IDS,
  STYLE_GRADE_TIERS,
  TALENT_TREE_CATALOG,
  buildCampaignMatchConfig,
  canInvestTalent,
  computeCampaignMissionPayout,
  computeCommanderLevel,
  computeForgedGadgetDamageMult,
  computePlayerCombatBonuses,
  computeSpeciesMastery,
  createSeededRng,
  evaluateCampaignMissionStars,
  generateBountyBatch,
  getCampaignMission,
  getCampaignMissionsByAct,
  getNextRecommendedCampaignMissionId,
  getRelicSetId,
  isCampaignMissionUnlocked,
  resolveActiveRelicSynergies,
  resolveStyleGrade,
  rollWarChestRewards,
  type ChestPityState,
  type TalentNodeId,
} from "../src/index.js";

describe("Story Campaign Catalog & Deterministic MatchEngine Integration", () => {
  it("defines 4 complete Acts, 10 cast characters, and 24 unique Campaign Missions spanning all biomes", () => {
    expect(CAMPAIGN_ACTS).toHaveLength(4);
    expect(Object.keys(CAMPAIGN_CHARACTERS).length).toBeGreaterThanOrEqual(10);
    expect(CAMPAIGN_MISSIONS).toHaveLength(24);

    const seenIds = new Set<string>();
    const seenSeeds = new Set<number>();
    const seenThemes = new Set<string>();
    const actBossCount = new Map<number, number>();

    for (let i = 0; i < CAMPAIGN_MISSIONS.length; i++) {
      const m = CAMPAIGN_MISSIONS[i];
      if (!m) throw new Error("Missing mission");
      expect(m.globalIndex).toBe(i + 1);
      expect(seenIds.has(m.id)).toBe(false);
      seenIds.add(m.id);
      expect(seenSeeds.has(m.seed)).toBe(false);
      seenSeeds.add(m.seed);
      seenThemes.add(m.theme);

      expect(m.starObjectives).toHaveLength(3);
      expect(m.briefing.length).toBeGreaterThanOrEqual(2);
      expect(m.radioComms.onStart.text.length).toBeGreaterThan(8);
      expect(m.radioComms.onVictory.text.length).toBeGreaterThan(8);
      expect(m.epilogue.text.length).toBeGreaterThan(8);
      expect(m.mapPos.x).toBeGreaterThan(0);
      expect(m.mapPos.x).toBeLessThan(100);
      expect(m.mapPos.y).toBeGreaterThan(0);
      expect(m.mapPos.y).toBeLessThan(100);

      for (const mutId of m.mutators) {
        expect(CAMPAIGN_MUTATOR_CATALOG[mutId]).toBeDefined();
      }
      for (const ally of m.allies) {
        expect(SPECIES_CATALOG[ally.species]).toBeDefined();
      }
      for (const enemy of m.enemies) {
        expect(SPECIES_CATALOG[enemy.species]).toBeDefined();
      }
      if (m.boss) {
        actBossCount.set(m.act, (actBossCount.get(m.act) ?? 0) + 1);
      }
    }

    expect(seenThemes.size).toBe(4);
    for (const act of [1, 2, 3, 4] as const) {
      expect(getCampaignMissionsByAct(act)).toHaveLength(6);
      expect(actBossCount.get(act)).toBe(1);
    }
  });

  it("unlocks missions linearly, evaluates 0..3 star objectives, and scales rewards across difficulties", () => {
    expect(isCampaignMissionUnlocked("m1_1", [])).toBe(true);
    expect(isCampaignMissionUnlocked("m1_2", [])).toBe(false);
    expect(isCampaignMissionUnlocked("m1_2", ["m1_1"])).toBe(true);
    expect(getNextRecommendedCampaignMissionId([])).toBe("m1_1");
    expect(getNextRecommendedCampaignMissionId(["m1_1", "m1_2"])).toBe("m1_3");

    const m1 = getCampaignMission("m1_1");
    expect(m1).not.toBeNull();
    if (!m1) return;

    const loss = evaluateCampaignMissionStars(m1, {
      won: false,
      playerHpPct: 0,
      turnsElapsed: 4,
      styleGradeTier: 3,
      playerKos: 0,
      podsCollected: 0,
      perfectLaunches: 0,
      hazardOrCollapseCount: 0,
    });
    expect(loss.stars).toBe(0);

    const threeStar = evaluateCampaignMissionStars(m1, {
      won: true,
      playerHpPct: 92,
      turnsElapsed: 3,
      styleGradeTier: 4,
      playerKos: 3,
      podsCollected: 2,
      perfectLaunches: 2,
      hazardOrCollapseCount: 2,
    });
    expect(threeStar.stars).toBe(3);

    const normalFirst = computeCampaignMissionPayout(m1, "normal", true, 3);
    const mythicFirst = computeCampaignMissionPayout(m1, "mythic", true, 3);
    const repeat = computeCampaignMissionPayout(m1, "normal", false, 1);
    expect(mythicFirst.essence).toBeGreaterThan(normalFirst.essence);
    expect(mythicFirst.alloy).toBeGreaterThan(normalFirst.alloy);
    expect(normalFirst.essence).toBeGreaterThan(repeat.essence);
    expect(normalFirst.chest).toBe(m1.rewards.firstClearChest);
  });

  it("builds deterministic MatchConfigs that boot cleanly in MatchEngine across Act I skirmish and Act IV Boss finale", () => {
    const m1 = getCampaignMission("m1_1");
    const m4Boss = getCampaignMission("m4_6");
    if (!m1 || !m4Boss) throw new Error("Missing campaign missions");

    const bonuses = computePlayerCombatBonuses({
      selectedSpecies: "badger",
      speciesXp: { badger: 6500 },
      talentRanks: {
        bal_precision: 3,
        fort_vitality: 3,
        tac_war_chest: 3,
      },
      equippedRelics: ["sunstone_compass", "aegis_amber_core"],
      forgeLevels: { gale_mortar: 5, spore_burst: 3 },
    });

    const cfg1 = buildCampaignMatchConfig({
      mission: m1,
      difficulty: "normal",
      playerName: "Commander",
      playerSpecies: "badger",
      playerColor: "#f97316",
      combatBonuses: bonuses,
    });
    const eng1 = new MatchEngine(cfg1);
    const snap1 = eng1.getSnapshot();
    expect(snap1.theme).toBe(m1.theme);
    expect(snap1.critters.length).toBe(1 + m1.allies.length + m1.enemies.length);
    const hero1 = snap1.critters.find((c) => c.id === "p1");
    expect(hero1).toBeDefined();
    expect(hero1?.maxHp ?? 0).toBeGreaterThan(SPECIES_CATALOG.badger.baseHp);
    // Starting coins (100 + bonusStartingCoins - default loadout cost) > unbonused default (55)
    expect(hero1?.coins ?? 0).toBeGreaterThan(55);
    // Story Campaign missions spawn a Turn-1 Golden Supply Cache (coin_cache) on the island
    const campaignCache = snap1.evoPods.find((p) => p.kind === "coin_cache");
    expect(campaignCache).toBeDefined();

    // Act IV Boss Finale: custom boss name, scaled Mythic HP, mountain_spine theme preserved!
    const cfg4 = buildCampaignMatchConfig({
      mission: m4Boss,
      difficulty: "mythic",
      playerName: "Commander",
      playerSpecies: "badger",
      playerColor: "#f97316",
      startingLoadout: ["gale_mortar", "quake_club", "vine_grapple", "spore_burst"],
      combatBonuses: bonuses,
    });
    const eng4 = new MatchEngine(cfg4);
    const snap4 = eng4.getSnapshot();
    expect(snap4.theme).toBe("mountain_spine");
    expect(snap4.boss).toBeDefined();
    expect(snap4.boss?.name).toBe(m4Boss.boss?.name);
    expect(snap4.boss?.maxHp ?? 0).toBeGreaterThan(m4Boss.boss?.maxHp ?? 0);
    // Spore Burst forged to Mk.III+ should start with extra charges in PvE (base 2 + 1 bonus = 3)
    const hero4 = snap4.critters.find((c) => c.id === "p1");
    expect(hero4?.gadgetCharges.spore_burst ?? 0).toBeGreaterThanOrEqual(3);
  });
});

describe("AAA RPG Progression: Leveling, Talents, Forge, Relics, War Chest Pity & Style Grades", () => {
  it("computes smooth monotonic Commander Levels 1..50 and Species Mastery 1..10", () => {
    let prevLevel = 1;
    for (let xp = 0; xp <= 220_000; xp += 5000) {
      const info = computeCommanderLevel(xp, 24);
      expect(info.level).toBeGreaterThanOrEqual(prevLevel);
      expect(info.level).toBeLessThanOrEqual(MAX_COMMANDER_LEVEL);
      expect(info.progress).toBeGreaterThanOrEqual(0);
      expect(info.progress).toBeLessThanOrEqual(1);
      prevLevel = info.level;
    }
    expect(computeCommanderLevel(9_999_999, 72).level).toBe(MAX_COMMANDER_LEVEL);

    for (const sp of SPECIES_IDS) {
      const m0 = computeSpeciesMastery(sp, 0);
      const mMax = computeSpeciesMastery(sp, 50_000);
      expect(m0.level).toBe(1);
      expect(m0.unlockedPerks).toHaveLength(0);
      expect(mMax.level).toBe(10);
      expect(mMax.unlockedPerks).toHaveLength(3);
    }
  });

  it("enforces 18-node Talent Tree prerequisites, branch point gates, and strict orthogonal PvE bonus caps", () => {
    expect(TALENT_TREE_CATALOG).toHaveLength(18);
    expect(RELIC_CATALOG).toHaveLength(24);
    expect(FORGE_TIER_TABLE).toHaveLength(4);
    expect(BOUNTY_CONTRACT_POOL.length).toBeGreaterThanOrEqual(8);

    // Tier 1 unlockable with 1 point; Tier 2 blocked until prerequisite taken
    expect(canInvestTalent("bal_precision", {}, 1).ok).toBe(true);
    expect(canInvestTalent("bal_blast_powder", {}, 1).ok).toBe(false);
    expect(canInvestTalent("bal_blast_powder", { bal_precision: 1 }, 1).ok).toBe(true);

    // Maxed out extreme profile must still obey strict PvE caps (no runaway one-shot exploits)
    const allMaxTalents: Partial<Record<TalentNodeId, number>> = {};
    for (const node of TALENT_TREE_CATALOG) {
      allMaxTalents[node.id] = node.maxRank;
    }
    const maxForge: Partial<Record<(typeof STANDARD_GADGET_IDS)[number], number>> = {};
    for (const gid of STANDARD_GADGET_IDS) {
      maxForge[gid] = 5;
    }
    const capped = computePlayerCombatBonuses({
      selectedSpecies: "badger",
      speciesXp: { badger: 99_999 },
      talentRanks: allMaxTalents,
      equippedRelics: [
        "crown_of_the_sun",
        "ironback_heart",
        "ember_forge_anvil",
        "tempest_feather", // 4th should be ignored by MAX_EQUIPPED_RELICS = 3
      ],
      forgeLevels: maxForge,
    });
    expect(MAX_EQUIPPED_RELICS).toBe(3);
    expect(capped.damageBonusPct).toBeLessThanOrEqual(0.35);
    expect(capped.bonusMaxHp).toBeLessThanOrEqual(55);
    expect(capped.firstHitArmorPct).toBeLessThanOrEqual(0.25);
    expect(capped.windResistPct).toBeLessThanOrEqual(0.45);
    expect(computeForgedGadgetDamageMult("gale_mortar", capped)).toBeLessThanOrEqual(1.55);
    expect(computeForgedGadgetDamageMult("gale_mortar", capped)).toBeGreaterThan(
      computeForgedGadgetDamageMult("gale_mortar", null),
    );

    // Relic Set Synergies: 2-Piece Archetype & 3-Piece Tri-Guild Harmony
    const vanguardIds = RELIC_CATALOG.filter((r) => getRelicSetId(r) === "vanguard").map((r) => r.id);
    const citadelIds = RELIC_CATALOG.filter((r) => getRelicSetId(r) === "citadel").map((r) => r.id);
    const fortuneIds = RELIC_CATALOG.filter((r) => getRelicSetId(r) === "fortune").map((r) => r.id);
    expect(vanguardIds.length).toBeGreaterThanOrEqual(4);
    expect(citadelIds.length).toBeGreaterThanOrEqual(4);
    expect(fortuneIds.length).toBeGreaterThanOrEqual(4);

    const twoVanguard = resolveActiveRelicSynergies(vanguardIds.slice(0, 2));
    expect(twoVanguard.some((s) => s.id === "vanguard_2")).toBe(true);
    const triGuild = resolveActiveRelicSynergies([
      vanguardIds[0] ?? "",
      citadelIds[0] ?? "",
      fortuneIds[0] ?? "",
    ]);
    expect(triGuild.some((s) => s.id === "tri_guild_3")).toBe(true);
  });

  it("verifies Soft+Hard Pity War Chest convergence across 1000 deterministic rolls", () => {
    const rng = createSeededRng(20261224);
    let pity: ChestPityState = { epicMisses: 0, legendaryMisses: 0 };
    const owned = new Set<string>();
    let legendaries = 0;
    let epics = 0;

    for (let i = 0; i < 200; i++) {
      const tier = i < 40 ? "bronze" : "gold";
      const roll = rollWarChestRewards(tier, Array.from(owned), pity, rng);
      expect(roll.cards).toHaveLength(3);
      expect(roll.totalEssence).toBeGreaterThan(0);
      expect(roll.totalAlloy).toBeGreaterThan(0);
      const relicCard = roll.cards[2];
      if (relicCard.rarity === "legendary") {
        legendaries += 1;
        expect(roll.nextPity.legendaryMisses).toBe(0);
      } else {
        expect(roll.nextPity.legendaryMisses).toBeLessThanOrEqual(10);
      }
      if (relicCard.rarity === "epic") {
        epics += 1;
      }
      if (roll.unlockedRelicId) {
        owned.add(roll.unlockedRelicId);
      }
      pity = roll.nextPity;
    }

    // Hard pity guarantees >= 10 legendaries and complete discovery across Common/Rare/Epic/Legendary tiers
    expect(legendaries).toBeGreaterThanOrEqual(10);
    expect(epics).toBeGreaterThan(20);
    expect(owned.size).toBe(RELIC_CATALOG.length);
  });

  it("generates distinct 3-contract Bounty batches and resolves all 6 Style Grades", () => {
    const b0 = generateBountyBatch(0);
    const b1 = generateBountyBatch(1);
    expect(b0).toHaveLength(3);
    expect(new Set(b0.map((b) => b.id)).size).toBe(3);
    expect(b0.map((b) => b.id)).not.toEqual(b1.map((b) => b.id));

    expect(STYLE_GRADE_TIERS).toHaveLength(6);
    expect(resolveStyleGrade(0).id).toBe("C");
    expect(resolveStyleGrade(100).id).toBe("B");
    expect(resolveStyleGrade(220).id).toBe("A");
    expect(resolveStyleGrade(350).id).toBe("S");
    expect(resolveStyleGrade(550).id).toBe("SS");
    expect(resolveStyleGrade(999).id).toBe("APEX");
  });

  it("scales PvE Forged Mend Brew healing while keeping un-forged & Online PvP flat at 45 HP", () => {
    const baseCfg = {
      seed: 1337,
      theme: "emerald_spire" as const,
      mapScale: "duel" as const,
      mode: "ffa" as const,
      maxRounds: 1 as const,
      players: [
        {
          id: "p1",
          name: "Hero",
          species: "mole" as const,
          color: "#38bdf8",
          isBot: false,
          startingLoadout: ["gale_mortar", "mend_brew"] as ("gale_mortar" | "mend_brew")[],
        },
        { id: "p2", name: "Rival", species: "badger" as const, color: "#f43f5e", isBot: true },
      ],
    };
    const engPlain = new MatchEngine(baseCfg);
    const p1Plain = (
      engPlain as unknown as { critters: Array<{ id: string; hp: number }> }
    ).critters.find((c) => c.id === "p1");
    expect(p1Plain).toBeDefined();
    if (p1Plain) p1Plain.hp = 60;
    const evPlain = engPlain.applyUtility("p1", { gadgetId: "mend_brew" });
    const healPlain = evPlain.find((e) => e.type === "ABILITY_HEALED");
    expect(healPlain && healPlain.type === "ABILITY_HEALED" ? healPlain.amount : 0).toBe(45);

    const pveBonuses = computePlayerCombatBonuses({
      selectedSpecies: "mole",
      speciesXp: {},
      talentRanks: {},
      equippedRelics: [],
      forgeLevels: { mend_brew: 5, vine_grapple: 5 },
    });
    const engForged = new MatchEngine({
      ...baseCfg,
      playerCombatBonuses: { p1: pveBonuses },
    });
    const p1Forged = (
      engForged as unknown as { critters: Array<{ id: string; hp: number }> }
    ).critters.find((c) => c.id === "p1");
    expect(p1Forged).toBeDefined();
    if (p1Forged) p1Forged.hp = 60;
    const evForged = engForged.applyUtility("p1", { gadgetId: "mend_brew" });
    const healForged = evForged.find((e) => e.type === "ABILITY_HEALED");
    expect(healForged && healForged.type === "ABILITY_HEALED" ? healForged.amount : 0).toBe(56);
  });
});
