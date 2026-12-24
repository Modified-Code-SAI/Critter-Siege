import type {
  GadgetId,
  SpeciesId,
  StandardGadgetId,
} from "./types.js";
import type { WarChestTier } from "./campaignCatalog.js";

// ═══════════════════════════════════════════════════════════════════════════
// 1. COMMANDER CAREER LEVELING (Levels 1 → 50, Polynomial Curve)
// ═══════════════════════════════════════════════════════════════════════════

export const MAX_COMMANDER_LEVEL = 50;

export interface CommanderLevelInfo {
  readonly level: number;
  readonly title: string;
  readonly xp: number;
  readonly currentLevelXp: number;
  readonly nextLevelXp: number;
  readonly progress: number;
  readonly totalTalentPointsEarned: number;
}

const COMMANDER_RANK_TITLES: ReadonlyArray<{ minLevel: number; title: string }> = [
  { minLevel: 1, title: "Recruit" },
  { minLevel: 3, title: "Burrow Scout" },
  { minLevel: 6, title: "Mortar Sapper" },
  { minLevel: 10, title: "Ridge Bombardier" },
  { minLevel: 14, title: "Crater Tactician" },
  { minLevel: 19, title: "Siege Captain" },
  { minLevel: 24, title: "Apex Vanguard" },
  { minLevel: 30, title: "Island Warlord" },
  { minLevel: 36, title: "Grand Artillery" },
  { minLevel: 42, title: "Archipelago Marshal" },
  { minLevel: 47, title: "Shattered Crown Hero" },
  { minLevel: 50, title: "Apex Sovereign" },
];

/** Cumulative XP threshold required to reach Commander Level `L` (1..50). */
export function xpForCommanderLevel(level: number): number {
  const clamped = Math.max(1, Math.min(MAX_COMMANDER_LEVEL, Math.floor(level)));
  if (clamped <= 1) return 0;
  return Math.round(130 * Math.pow(clamped - 1, 1.52));
}

/** Resolve full Commander Level, rank title, XP bar progress, and earned Talent Points. */
export function computeCommanderLevel(
  xp: number,
  campaignStars = 0,
): CommanderLevelInfo {
  const safeXp = Number.isFinite(xp) ? Math.max(0, Math.floor(xp)) : 0;
  let level = 1;
  for (let l = 2; l <= MAX_COMMANDER_LEVEL; l++) {
    if (safeXp >= xpForCommanderLevel(l)) {
      level = l;
    } else {
      break;
    }
  }
  let title = COMMANDER_RANK_TITLES[0]?.title ?? "Recruit";
  for (const band of COMMANDER_RANK_TITLES) {
    if (level >= band.minLevel) {
      title = band.title;
    }
  }
  const currentLevelXp = xpForCommanderLevel(level);
  const nextLevelXp =
    level >= MAX_COMMANDER_LEVEL
      ? currentLevelXp
      : xpForCommanderLevel(level + 1);
  const span = Math.max(1, nextLevelXp - currentLevelXp);
  const progress =
    level >= MAX_COMMANDER_LEVEL
      ? 1
      : Math.max(0, Math.min(1, Number(((safeXp - currentLevelXp) / span).toFixed(4))));

  // 1 Talent Point per level gained after Lv.1 + 1 bonus point every 6 Campaign Stars
  const starBonusPoints = Math.floor(Math.max(0, campaignStars) / 6);
  const totalTalentPointsEarned = Math.max(0, level - 1) + starBonusPoints;

  return {
    level,
    title,
    xp: safeXp,
    currentLevelXp,
    nextLevelXp,
    progress,
    totalTalentPointsEarned,
  };
}

/** Milestone War Chest granted when crossing specific Commander Levels. */
export function getLevelUpMilestoneChest(level: number): WarChestTier | null {
  if (level <= 1) return null;
  if (level % 10 === 0) return "mythic";
  if (level % 5 === 0) return "gold";
  if (level % 2 === 0) return "silver";
  return "bronze";
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. PER-SPECIES MASTERY (Levels 1 → 10 per Critter Species)
// ═══════════════════════════════════════════════════════════════════════════

export const MAX_SPECIES_MASTERY_LEVEL = 10;

export interface SpeciesMasteryPerk {
  readonly unlockLevel: 3 | 6 | 10;
  readonly name: string;
  readonly description: string;
}

export const SPECIES_MASTERY_PERKS: Readonly<
  Record<SpeciesId, readonly SpeciesMasteryPerk[]>
> = {
  mole: [
    { unlockLevel: 3, name: "Deep Bore", description: "+8% Blast Carve Radius in PvE" },
    { unlockLevel: 6, name: "Tremor Core", description: "+6% Artillery Damage & +10 Max HP" },
    { unlockLevel: 10, name: "Master Excavator", description: "+15 Starting Coins & Golden Mole Crest" },
  ],
  norway_rat: [
    { unlockLevel: 3, name: "Lucky Scavenger", description: "+12 Starting Siege Coins in PvE" },
    { unlockLevel: 6, name: "Scrap Shrapnel", description: "+6% Artillery Damage & +8% Combo Gold" },
    { unlockLevel: 10, name: "Master Tinkerer", description: "+10 Max HP & Golden Rat Crest" },
  ],
  badger: [
    { unlockLevel: 3, name: "Ridge Fury", description: "+8% Knockback Impulse in PvE" },
    { unlockLevel: 6, name: "Iron Hide", description: "+15 Max HP & +5% Close-Range Damage" },
    { unlockLevel: 10, name: "Master Brawler", description: "+8% Artillery Damage & Golden Badger Crest" },
  ],
  glider_squirrel: [
    { unlockLevel: 3, name: "Updraft Grace", description: "+12% Grapple & Aerial Agility in PvE" },
    { unlockLevel: 6, name: "Sky-Deck Eye", description: "+7% Precision Damage & +10 Max HP" },
    { unlockLevel: 10, name: "Master Skyrider", description: "+15 Starting Coins & Golden Squirrel Crest" },
  ],
  hedgehog: [
    { unlockLevel: 3, name: "Needle Point", description: "+6% Direct-Hit Damage in PvE" },
    { unlockLevel: 6, name: "Quill Tempo", description: "+10 Max HP & +5% Knockback" },
    { unlockLevel: 10, name: "Master Sharpshooter", description: "+9% Artillery Damage & Golden Hedgehog Crest" },
  ],
  armadillo: [
    { unlockLevel: 3, name: "Tempered Plates", description: "+14 Max HP in PvE" },
    { unlockLevel: 6, name: "Momentum Slam", description: "+8% Knockback & +6% Blast Carve" },
    { unlockLevel: 10, name: "Master Juggernaut", description: "+8% Damage & Golden Armadillo Crest" },
  ],
};

export interface SpeciesMasteryInfo {
  readonly species: SpeciesId;
  readonly level: number;
  readonly xp: number;
  readonly currentLevelXp: number;
  readonly nextLevelXp: number;
  readonly progress: number;
  readonly unlockedPerks: readonly SpeciesMasteryPerk[];
}

export function xpForSpeciesMasteryLevel(level: number): number {
  const clamped = Math.max(1, Math.min(MAX_SPECIES_MASTERY_LEVEL, Math.floor(level)));
  if (clamped <= 1) return 0;
  return Math.round(90 * Math.pow(clamped - 1, 1.45));
}

export function computeSpeciesMastery(
  species: SpeciesId,
  xp: number,
): SpeciesMasteryInfo {
  const safeXp = Number.isFinite(xp) ? Math.max(0, Math.floor(xp)) : 0;
  let level = 1;
  for (let l = 2; l <= MAX_SPECIES_MASTERY_LEVEL; l++) {
    if (safeXp >= xpForSpeciesMasteryLevel(l)) {
      level = l;
    } else {
      break;
    }
  }
  const currentLevelXp = xpForSpeciesMasteryLevel(level);
  const nextLevelXp =
    level >= MAX_SPECIES_MASTERY_LEVEL
      ? currentLevelXp
      : xpForSpeciesMasteryLevel(level + 1);
  const span = Math.max(1, nextLevelXp - currentLevelXp);
  const progress =
    level >= MAX_SPECIES_MASTERY_LEVEL
      ? 1
      : Math.max(0, Math.min(1, Number(((safeXp - currentLevelXp) / span).toFixed(4))));
  const allPerks = SPECIES_MASTERY_PERKS[species] ?? [];
  return {
    species,
    level,
    xp: safeXp,
    currentLevelXp,
    nextLevelXp,
    progress,
    unlockedPerks: allPerks.filter((p) => level >= p.unlockLevel),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. 18-NODE COMMANDER TALENT TREE (3 Branches × 6 Tiers, Free Respec)
// ═══════════════════════════════════════════════════════════════════════════

export type TalentBranchId = "ballistics" | "fortification" | "tactics";

export type TalentNodeId =
  | "bal_precision"
  | "bal_blast_powder"
  | "bal_sweet_spot"
  | "bal_heavy_impact"
  | "bal_overdrive_focus"
  | "bal_warlord_keystone"
  | "fort_vitality"
  | "fort_brace_anchor"
  | "fort_feather_fall"
  | "fort_alchemist_brew"
  | "fort_first_ward"
  | "fort_bastion_keystone"
  | "tac_war_chest"
  | "tac_pod_magnet"
  | "tac_bounty_hunter"
  | "tac_grapple_rig"
  | "tac_style_maestro"
  | "tac_quartermaster_keystone";

export interface TalentNodeDef {
  readonly id: TalentNodeId;
  readonly branch: TalentBranchId;
  readonly tier: 1 | 2 | 3 | 4 | 5 | 6;
  readonly name: string;
  readonly maxRank: 1 | 2 | 3;
  readonly prerequisite: TalentNodeId | null;
  readonly descriptionPerRank: string;
  readonly effect: {
    readonly damagePct?: number;
    readonly carvePct?: number;
    readonly knockbackPct?: number;
    readonly maxHpFlat?: number;
    readonly firstHitArmorPct?: number;
    readonly startingCoins?: number;
    readonly rewardGoldPct?: number;
    readonly braceHealHp?: number;
    readonly windResistPct?: number;
    readonly overdriveEarlyCycles?: number;
  };
}

export const TALENT_TREE_CATALOG: readonly TalentNodeDef[] = [
  // Branch 1: Ballistics & Artillery
  {
    id: "bal_precision",
    branch: "ballistics",
    tier: 1,
    name: "Calibrated Barrels",
    maxRank: 3,
    prerequisite: null,
    descriptionPerRank: "+3% PvE artillery & skill damage per rank.",
    effect: { damagePct: 0.03 },
  },
  {
    id: "bal_blast_powder",
    branch: "ballistics",
    tier: 2,
    name: "Volatile Powder",
    maxRank: 3,
    prerequisite: "bal_precision",
    descriptionPerRank: "+4% crater carve radius per rank.",
    effect: { carvePct: 0.04 },
  },
  {
    id: "bal_sweet_spot",
    branch: "ballistics",
    tier: 3,
    name: "Sweet-Spot Mastery",
    maxRank: 2,
    prerequisite: "bal_blast_powder",
    descriptionPerRank: "+4% damage & +3% wind stabilization per rank.",
    effect: { damagePct: 0.04, windResistPct: 0.06 },
  },
  {
    id: "bal_heavy_impact",
    branch: "ballistics",
    tier: 4,
    name: "Concussive Shells",
    maxRank: 3,
    prerequisite: "bal_sweet_spot",
    descriptionPerRank: "+4% blast knockback force per rank.",
    effect: { knockbackPct: 0.04 },
  },
  {
    id: "bal_overdrive_focus",
    branch: "ballistics",
    tier: 5,
    name: "Overdrive Conduit",
    maxRank: 2,
    prerequisite: "bal_heavy_impact",
    descriptionPerRank: "+4% artillery damage & +3% carve radius per rank.",
    effect: { damagePct: 0.04, carvePct: 0.03 },
  },
  {
    id: "bal_warlord_keystone",
    branch: "ballistics",
    tier: 6,
    name: "Siege Warlord",
    maxRank: 1,
    prerequisite: "bal_overdrive_focus",
    descriptionPerRank: "KEYSTONE: +8% damage, +6% knockback, Overdrive unlocks 1 cycle earlier.",
    effect: { damagePct: 0.08, knockbackPct: 0.06, overdriveEarlyCycles: 1 },
  },

  // Branch 2: Fortification & Survival
  {
    id: "fort_vitality",
    branch: "fortification",
    tier: 1,
    name: "Reinforced Carapace",
    maxRank: 3,
    prerequisite: null,
    descriptionPerRank: "+8 Max Vitality in PvE per rank.",
    effect: { maxHpFlat: 8 },
  },
  {
    id: "fort_brace_anchor",
    branch: "fortification",
    tier: 2,
    name: "Anchor Stance",
    maxRank: 3,
    prerequisite: "fort_vitality",
    descriptionPerRank: "Retreat Brace restores +3 HP & adds +3 Max HP per rank.",
    effect: { braceHealHp: 3, maxHpFlat: 3 },
  },
  {
    id: "fort_feather_fall",
    branch: "fortification",
    tier: 3,
    name: "Wind-Cushioned Paws",
    maxRank: 2,
    prerequisite: "fort_brace_anchor",
    descriptionPerRank: "+5% wind stabilization & +5 Max HP per rank.",
    effect: { windResistPct: 0.05, maxHpFlat: 5 },
  },
  {
    id: "fort_alchemist_brew",
    branch: "fortification",
    tier: 4,
    name: "Field Apothecary",
    maxRank: 3,
    prerequisite: "fort_feather_fall",
    descriptionPerRank: "+4% First-Hit Damage Shield & +4 Max HP per rank.",
    effect: { firstHitArmorPct: 0.04, maxHpFlat: 4 },
  },
  {
    id: "fort_first_ward",
    branch: "fortification",
    tier: 5,
    name: "Citadel Plating",
    maxRank: 2,
    prerequisite: "fort_alchemist_brew",
    descriptionPerRank: "+5% First-Hit Damage Shield per rank.",
    effect: { firstHitArmorPct: 0.05 },
  },
  {
    id: "fort_bastion_keystone",
    branch: "fortification",
    tier: 6,
    name: "Iron Bastion",
    maxRank: 1,
    prerequisite: "fort_first_ward",
    descriptionPerRank: "KEYSTONE: +15 Max HP, +8% First-Hit Shield & +6 HP Brace Heal.",
    effect: { maxHpFlat: 15, firstHitArmorPct: 0.08, braceHealHp: 6 },
  },

  // Branch 3: Tactics & Fortune
  {
    id: "tac_war_chest",
    branch: "tactics",
    tier: 1,
    name: "War Stipend",
    maxRank: 3,
    prerequisite: null,
    descriptionPerRank: "+8 Starting Siege Coins in PvE per rank.",
    effect: { startingCoins: 8 },
  },
  {
    id: "tac_pod_magnet",
    branch: "tactics",
    tier: 2,
    name: "Salvage Eye",
    maxRank: 3,
    prerequisite: "tac_war_chest",
    descriptionPerRank: "+5% Mission Essence & Forge Alloy rewards per rank.",
    effect: { rewardGoldPct: 0.05 },
  },
  {
    id: "tac_bounty_hunter",
    branch: "tactics",
    tier: 3,
    name: "Bounty Ledger",
    maxRank: 2,
    prerequisite: "tac_pod_magnet",
    descriptionPerRank: "+7% Essence & Alloy rewards + 5 Starting Coins per rank.",
    effect: { rewardGoldPct: 0.07, startingCoins: 5 },
  },
  {
    id: "tac_grapple_rig",
    branch: "tactics",
    tier: 4,
    name: "Wind-Chart Rigging",
    maxRank: 3,
    prerequisite: "tac_bounty_hunter",
    descriptionPerRank: "+6% Wind Drift Resistance per rank.",
    effect: { windResistPct: 0.06 },
  },
  {
    id: "tac_style_maestro",
    branch: "tactics",
    tier: 5,
    name: "Showstopper",
    maxRank: 2,
    prerequisite: "tac_grapple_rig",
    descriptionPerRank: "+4% Damage & +8% Mission Rewards per rank.",
    effect: { damagePct: 0.04, rewardGoldPct: 0.08 },
  },
  {
    id: "tac_quartermaster_keystone",
    branch: "tactics",
    tier: 6,
    name: "Grand Quartermaster",
    maxRank: 1,
    prerequisite: "tac_style_maestro",
    descriptionPerRank: "KEYSTONE: +15 Starting Coins, +15% Rewards, +5% Damage.",
    effect: { startingCoins: 15, rewardGoldPct: 0.15, damagePct: 0.05 },
  },
] as const;

const TALENT_MAP: ReadonlyMap<TalentNodeId, TalentNodeDef> = new Map(
  TALENT_TREE_CATALOG.map((n) => [n.id, n]),
);

export function getTalentNode(id: TalentNodeId): TalentNodeDef | null {
  return TALENT_MAP.get(id) ?? null;
}

export function countSpentTalentPoints(
  ranks: Partial<Record<TalentNodeId, number>>,
): number {
  let total = 0;
  for (const node of TALENT_TREE_CATALOG) {
    const r = ranks[node.id] ?? 0;
    if (Number.isFinite(r) && r > 0) {
      total += Math.min(node.maxRank, Math.floor(r));
    }
  }
  return total;
}

export function canInvestTalent(
  nodeId: TalentNodeId,
  ranks: Partial<Record<TalentNodeId, number>>,
  availablePoints: number,
): { ok: boolean; reason?: string } {
  const node = TALENT_MAP.get(nodeId);
  if (!node) return { ok: false, reason: "Unknown talent node." };
  const current = Math.max(0, Math.floor(ranks[nodeId] ?? 0));
  if (current >= node.maxRank) {
    return { ok: false, reason: "Already at max rank." };
  }
  if (availablePoints <= 0) {
    return { ok: false, reason: "Earn more Talent Points by leveling up or earning Campaign Stars." };
  }
  if (node.prerequisite) {
    const prereqNode = TALENT_MAP.get(node.prerequisite);
    const prereqRank = Math.max(0, Math.floor(ranks[node.prerequisite] ?? 0));
    if (prereqRank < 1) {
      return {
        ok: false,
        reason: `Requires at least 1 rank in ${prereqNode?.name ?? node.prerequisite}.`,
      };
    }
  }
  return { ok: true };
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. SIEGE FORGE — MK.I → MK.V WEAPON & GADGET UPGRADES
// ═══════════════════════════════════════════════════════════════════════════

export const MAX_FORGE_TIER = 5;

export interface ForgeTierCost {
  readonly targetTier: 2 | 3 | 4 | 5;
  readonly label: string;
  readonly rarity: "uncommon" | "rare" | "epic" | "legendary";
  readonly essenceCost: number;
  readonly alloyCost: number;
  readonly damageBonusPct: number;
  readonly carveBonusPct: number;
  readonly extraCharges: number;
}

export const FORGE_TIER_TABLE: readonly ForgeTierCost[] = [
  {
    targetTier: 2,
    label: "Mk.II Tempered",
    rarity: "uncommon",
    essenceCost: 35,
    alloyCost: 30,
    damageBonusPct: 0.06,
    carveBonusPct: 0.05,
    extraCharges: 0,
  },
  {
    targetTier: 3,
    label: "Mk.III Reinforced",
    rarity: "rare",
    essenceCost: 70,
    alloyCost: 65,
    damageBonusPct: 0.12,
    carveBonusPct: 0.1,
    extraCharges: 1,
  },
  {
    targetTier: 4,
    label: "Mk.IV Guild-Forged",
    rarity: "epic",
    essenceCost: 120,
    alloyCost: 115,
    damageBonusPct: 0.18,
    carveBonusPct: 0.15,
    extraCharges: 1,
  },
  {
    targetTier: 5,
    label: "Mk.V Masterwork",
    rarity: "legendary",
    essenceCost: 200,
    alloyCost: 190,
    damageBonusPct: 0.25,
    carveBonusPct: 0.2,
    extraCharges: 2,
  },
] as const;

export function getNextForgeUpgradeCost(
  currentTier: number,
): ForgeTierCost | null {
  const safe = Math.max(1, Math.min(MAX_FORGE_TIER, Math.floor(currentTier)));
  if (safe >= MAX_FORGE_TIER) return null;
  return FORGE_TIER_TABLE.find((t) => t.targetTier === safe + 1) ?? null;
}

export function getForgeBonusForTier(tier: number): {
  damageBonusPct: number;
  carveBonusPct: number;
  extraCharges: number;
  label: string;
} {
  const safe = Math.max(1, Math.min(MAX_FORGE_TIER, Math.floor(tier)));
  if (safe <= 1) {
    return {
      damageBonusPct: 0,
      carveBonusPct: 0,
      extraCharges: 0,
      label: "Mk.I Standard",
    };
  }
  const entry = FORGE_TIER_TABLE.find((t) => t.targetTier === safe);
  return {
    damageBonusPct: entry?.damageBonusPct ?? 0,
    carveBonusPct: entry?.carveBonusPct ?? 0,
    extraCharges: entry?.extraCharges ?? 0,
    label: entry?.label ?? "Mk.I Standard",
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 5. 24 COLLECTIBLE ARCHIPELAGO RELICS (Common / Rare / Epic / Legendary)
// ═══════════════════════════════════════════════════════════════════════════

export type RelicRarity = "common" | "rare" | "epic" | "legendary";

export const MAX_EQUIPPED_RELICS = 3;

export interface RelicDefinition {
  readonly id: string;
  readonly name: string;
  readonly rarity: RelicRarity;
  readonly icon: string;
  readonly lore: string;
  readonly summary: string;
  readonly salvageAlloy: number;
  readonly effect: {
    readonly damagePct?: number;
    readonly carvePct?: number;
    readonly knockbackPct?: number;
    readonly maxHpFlat?: number;
    readonly firstHitArmorPct?: number;
    readonly startingCoins?: number;
    readonly rewardGoldPct?: number;
    readonly braceHealHp?: number;
    readonly windResistPct?: number;
    readonly overdriveEarlyCycles?: number;
  };
}

export const RELIC_CATALOG: readonly RelicDefinition[] = [
  // Common (8)
  {
    id: "brass_plumbline",
    name: "Brass Plumbline",
    rarity: "common",
    icon: "target",
    lore: "Weighted surveying bob recovered from Emerald South Mill.",
    summary: "+4% Artillery Damage & +8% Wind Stabilization",
    salvageAlloy: 15,
    effect: { damagePct: 0.04, windResistPct: 0.08 },
  },
  {
    id: "sapper_flint",
    name: "Sapper's Flint",
    rarity: "common",
    icon: "flame",
    lore: "Sparks hot even in salt spray.",
    summary: "+5% Crater Carve Radius & +3% Damage",
    salvageAlloy: 15,
    effect: { carvePct: 0.05, damagePct: 0.03 },
  },
  {
    id: "oak_buckler",
    name: "Weathered Oak Buckler",
    rarity: "common",
    icon: "shield",
    lore: "Branded with the Burrow Engineers' compass seal.",
    summary: "+10 Max Vitality in PvE",
    salvageAlloy: 15,
    effect: { maxHpFlat: 10 },
  },
  {
    id: "guild_coin_pouch",
    name: "Guild Coin Pouch",
    rarity: "common",
    icon: "coin",
    lore: "Stitched from heavy canvas and brass grommets.",
    summary: "+12 Starting Siege Coins",
    salvageAlloy: 15,
    effect: { startingCoins: 12 },
  },
  {
    id: "canyon_boot_spurs",
    name: "Canyon Boot Spurs",
    rarity: "common",
    icon: "boots",
    lore: "Clinks with redrock grit across high ledges.",
    summary: "+5% Knockback Impulse & +5 Max Vitality",
    salvageAlloy: 15,
    effect: { knockbackPct: 0.05, maxHpFlat: 5 },
  },
  {
    id: "herbal_canteen",
    name: "Herbal Canteen",
    rarity: "common",
    icon: "flask",
    lore: "Steeped with emerald spire clover.",
    summary: "Retreat Brace heals +5 HP",
    salvageAlloy: 15,
    effect: { braceHealHp: 5 },
  },
  {
    id: "quartermaster_tally",
    name: "Quartermaster's Tally",
    rarity: "common",
    icon: "scroll",
    lore: "Every crater logged and billed to the Crown.",
    summary: "+8% Mission Essence & Forge Alloy Rewards",
    salvageAlloy: 15,
    effect: { rewardGoldPct: 0.08 },
  },
  {
    id: "sandstone_charm",
    name: "Sandstone Charm",
    rarity: "common",
    icon: "gem",
    lore: "Warm to the touch even in alpine storms.",
    summary: "+5% First-Hit Damage Shield",
    salvageAlloy: 15,
    effect: { firstHitArmorPct: 0.05 },
  },

  // Rare (7)
  {
    id: "windcaller_compass",
    name: "Windcaller Compass",
    rarity: "rare",
    icon: "compass",
    lore: "Warden Grimtusk's prized nautical gyro-compass.",
    summary: "+22% Wind Stabilization & +5% Artillery Damage",
    salvageAlloy: 32,
    effect: { windResistPct: 0.22, damagePct: 0.05 },
  },
  {
    id: "ironback_scale",
    name: "Ironback Scale",
    rarity: "rare",
    icon: "shield",
    lore: "A palm-sized plate sheared off a Dreadnought shell.",
    summary: "+12% First-Hit Damage Shield & +12 Max Vitality",
    salvageAlloy: 32,
    effect: { firstHitArmorPct: 0.12, maxHpFlat: 12 },
  },
  {
    id: "galeheart_feather",
    name: "Galeheart Feather",
    rarity: "rare",
    icon: "feather",
    lore: "Shimmering crest plume gifted by the Canopy Flyers.",
    summary: "+12% Wind Stabilization & +8% Knockback",
    salvageAlloy: 32,
    effect: { windResistPct: 0.12, knockbackPct: 0.08 },
  },
  {
    id: "alchemist_flask",
    name: "Alchemist's Flask",
    rarity: "rare",
    icon: "flask",
    lore: "Distilled mend brew laced with amber pollen.",
    summary: "Retreat Brace heals +10 HP & +8 Max Vitality",
    salvageAlloy: 32,
    effect: { braceHealHp: 10, maxHpFlat: 8 },
  },
  {
    id: "pirates_spyglass",
    name: "Corsair's Spyglass",
    rarity: "rare",
    icon: "target",
    lore: "Etched brass rangefinder tuned for cross-island sniping.",
    summary: "+8% Artillery Damage & +10% Mission Rewards",
    salvageAlloy: 32,
    effect: { damagePct: 0.08, rewardGoldPct: 0.1 },
  },
  {
    id: "forge_tongs",
    name: "Master Forge Tongs",
    rarity: "rare",
    icon: "anvil",
    lore: "Balanced by Pip's grandfather in the deep tunnels.",
    summary: "+10% Crater Carve & +12% Mission Alloy/Essence",
    salvageAlloy: 32,
    effect: { carvePct: 0.1, rewardGoldPct: 0.12 },
  },
  {
    id: "siege_treasury_key",
    name: "Treasury Signet",
    rarity: "rare",
    icon: "coin",
    lore: "Opens hidden coin lockers inside every Archipelago fort.",
    summary: "+22 Starting Siege Coins & +8% Rewards",
    salvageAlloy: 32,
    effect: { startingCoins: 22, rewardGoldPct: 0.08 },
  },

  // Epic (5)
  {
    id: "sappers_detonator",
    name: "Sapper's Detonator",
    rarity: "epic",
    icon: "bomb",
    lore: "Scorchshell's master ignition crank—makes craters sing.",
    summary: "+12% Damage, +14% Carve Radius & +8% Knockback",
    salvageAlloy: 65,
    effect: { damagePct: 0.12, carvePct: 0.14, knockbackPct: 0.08 },
  },
  {
    id: "aegis_anchor",
    name: "Aegis Anchor",
    rarity: "epic",
    icon: "shield",
    lore: "Forged from sunken sky-ship ballast iron.",
    summary: "+22 Max Vitality, +12% First-Hit Shield & +12 HP Brace Heal",
    salvageAlloy: 65,
    effect: { maxHpFlat: 22, firstHitArmorPct: 0.12, braceHealHp: 12 },
  },
  {
    id: "skybell_chime",
    name: "Sky-Bell Chime",
    rarity: "epic",
    icon: "bell",
    lore: "Resonates with Twin Pillars updrafts on every launch.",
    summary: "+10% Damage, +25% Wind Stabilization & +15 Starting Coins",
    salvageAlloy: 65,
    effect: { damagePct: 0.1, windResistPct: 0.25, startingCoins: 15 },
  },
  {
    id: "gilded_warhorn",
    name: "Gilded Warhorn",
    rarity: "epic",
    icon: "crown",
    lore: "Rallies all four Archipelago Guilds at once.",
    summary: "+22% Mission Essence & Alloy Rewards & +18 Starting Coins",
    salvageAlloy: 65,
    effect: { rewardGoldPct: 0.22, startingCoins: 18 },
  },
  {
    id: "glacial_prism",
    name: "Glacial Prism",
    rarity: "epic",
    icon: "gem",
    lore: "Refracts alpine aurora light into focused kinetic shockwaves.",
    summary: "+12% Knockback, +10% Damage & +12 Max Vitality",
    salvageAlloy: 65,
    effect: { knockbackPct: 0.12, damagePct: 0.1, maxHpFlat: 12 },
  },

  // Legendary (4)
  {
    id: "stormcaller_coil",
    name: "Stormcaller Coil",
    rarity: "legendary",
    icon: "lightning",
    lore: "Heart of Sky-Marshal Talon's Thunder Citadel—crackles with raw Overdrive.",
    summary: "LEGENDARY: Overdrive unlocks 1 Cycle Earlier, +14% Damage & +15% Wind Resist",
    salvageAlloy: 120,
    effect: { overdriveEarlyCycles: 1, damagePct: 0.14, windResistPct: 0.15 },
  },
  {
    id: "crown_of_the_sun",
    name: "Crown of the Sun",
    rarity: "legendary",
    icon: "crown",
    lore: "Recovered from the Shattered Crown Summit—radiates golden archipelago sovereignty.",
    summary: "LEGENDARY: +18% Damage, +20 Max HP, +20% Rewards & +12% Knockback",
    salvageAlloy: 140,
    effect: { damagePct: 0.18, maxHpFlat: 20, rewardGoldPct: 0.2, knockbackPct: 0.12 },
  },
  {
    id: "dreadnought_heart",
    name: "Dreadnought Furnace Core",
    rarity: "legendary",
    icon: "flame",
    lore: "Ever-glowing rune hearth extracted from an Ironback colossus.",
    summary: "LEGENDARY: +30 Max HP, +18% First-Hit Shield, +15% Carve Radius",
    salvageAlloy: 130,
    effect: { maxHpFlat: 30, firstHitArmorPct: 0.18, carvePct: 0.15 },
  },
  {
    id: "sovereign_astrolabe",
    name: "Sovereign Astrolabe",
    rarity: "legendary",
    icon: "compass",
    lore: "Ancient chart instrument that bends every gale across the four islands.",
    summary: "LEGENDARY: +35% Wind Stabilization, +25 Starting Coins & +15% Damage",
    salvageAlloy: 130,
    effect: { windResistPct: 0.35, startingCoins: 25, damagePct: 0.15 },
  },
] as const;

const RELIC_MAP: ReadonlyMap<string, RelicDefinition> = new Map(
  RELIC_CATALOG.map((r) => [r.id, r]),
);

export function getRelicDefinition(id: string): RelicDefinition | null {
  return RELIC_MAP.get(id) ?? null;
}

/** Archetype set affiliation for each Archipelago Relic (unlocks 2/2 and 3/3 Set Synergies). */
export type RelicSetId = "vanguard" | "citadel" | "fortune";

export interface ActiveRelicSynergy {
  readonly id: "vanguard_2" | "citadel_2" | "fortune_2" | "tri_guild_3";
  readonly setId: RelicSetId | "tri";
  readonly name: string;
  readonly summary: string;
  readonly color: string;
  readonly bonus: {
    readonly damagePct?: number;
    readonly carvePct?: number;
    readonly maxHpFlat?: number;
    readonly firstHitArmorPct?: number;
    readonly startingCoins?: number;
    readonly rewardGoldPct?: number;
  };
}

/** Deterministically classify any Relic into its Guild Archetype Set (`vanguard`, `citadel`, or `fortune`). */
export function getRelicSetId(relic: RelicDefinition): RelicSetId {
  const e = relic.effect;
  const citadelScore =
    (e.maxHpFlat ?? 0) * 0.04 +
    (e.firstHitArmorPct ?? 0) * 4 +
    (e.braceHealHp ?? 0) * 0.08;
  const fortuneScore =
    (e.startingCoins ?? 0) * 0.04 +
    (e.rewardGoldPct ?? 0) * 4.5 +
    (e.windResistPct ?? 0) * 2.5;
  const vanguardScore =
    (e.damagePct ?? 0) * 5 +
    (e.carvePct ?? 0) * 4 +
    (e.knockbackPct ?? 0) * 4 +
    (e.overdriveEarlyCycles ?? 0) * 1.5;

  if (citadelScore >= vanguardScore && citadelScore >= fortuneScore && citadelScore > 0) {
    return "citadel";
  }
  if (fortuneScore >= vanguardScore && fortuneScore > 0) {
    return "fortune";
  }
  return "vanguard";
}

/** Evaluate active 2-piece Archetype or 3-piece Tri-Guild Relic Set Synergies from equipped slots. */
export function resolveActiveRelicSynergies(
  equippedRelics: readonly string[],
): ActiveRelicSynergy[] {
  const counts: Record<RelicSetId, number> = {
    vanguard: 0,
    citadel: 0,
    fortune: 0,
  };
  const seen = new Set<string>();
  for (const rid of equippedRelics.slice(0, MAX_EQUIPPED_RELICS)) {
    if (seen.has(rid)) continue;
    seen.add(rid);
    const rel = RELIC_MAP.get(rid);
    if (!rel) continue;
    counts[getRelicSetId(rel)] += 1;
  }

  const out: ActiveRelicSynergy[] = [];
  if (counts.vanguard >= 2) {
    out.push({
      id: "vanguard_2",
      setId: "vanguard",
      name: "Vanguard Artillery (2/2)",
      summary: "+5% PvE Damage & +5% Carve Radius",
      color: "#f97316",
      bonus: { damagePct: 0.05, carvePct: 0.05 },
    });
  }
  if (counts.citadel >= 2) {
    out.push({
      id: "citadel_2",
      setId: "citadel",
      name: "Citadel Bulwark (2/2)",
      summary: "+15 Max HP & +5% First-Hit Shield",
      color: "#22c55e",
      bonus: { maxHpFlat: 15, firstHitArmorPct: 0.05 },
    });
  }
  if (counts.fortune >= 2) {
    out.push({
      id: "fortune_2",
      setId: "fortune",
      name: "Archipelago Fortune (2/2)",
      summary: "+12 Starting Coins & +10% Mission Rewards",
      color: "#38bdf8",
      bonus: { startingCoins: 12, rewardGoldPct: 0.1 },
    });
  }
  if (counts.vanguard >= 1 && counts.citadel >= 1 && counts.fortune >= 1) {
    out.push({
      id: "tri_guild_3",
      setId: "tri",
      name: "Tri-Guild Harmony (3/3)",
      summary: "+6% Damage, +12 Max HP & +8% Rewards",
      color: "#c084fc",
      bonus: { damagePct: 0.06, maxHpFlat: 12, rewardGoldPct: 0.08 },
    });
  }
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// 6. WAR CHESTS WITH SOFT + HARD PITY & DUPLICATE-TO-ALLOY CONVERSION
// ═══════════════════════════════════════════════════════════════════════════

export interface ChestPityState {
  epicMisses: number;
  legendaryMisses: number;
}

export interface ChestRewardCard {
  readonly kind: "essence" | "alloy" | "relic" | "duplicate_alloy";
  readonly rarity: RelicRarity;
  readonly title: string;
  readonly subtitle: string;
  readonly amount: number;
  readonly relicId?: string;
}

export interface WarChestRollResult {
  readonly tier: WarChestTier;
  readonly cards: readonly [ChestRewardCard, ChestRewardCard, ChestRewardCard];
  readonly totalEssence: number;
  readonly totalAlloy: number;
  readonly unlockedRelicId: string | null;
  readonly nextPity: ChestPityState;
}

const CHEST_CONFIG: Readonly<
  Record<
    WarChestTier,
    {
      readonly essenceMin: number;
      readonly essenceMax: number;
      readonly alloyMin: number;
      readonly alloyMax: number;
      readonly baseEpicP: number;
      readonly baseLegendP: number;
    }
  >
> = {
  bronze: {
    essenceMin: 35,
    essenceMax: 50,
    alloyMin: 30,
    alloyMax: 44,
    baseEpicP: 0.08,
    baseLegendP: 0.02,
  },
  silver: {
    essenceMin: 45,
    essenceMax: 75,
    alloyMin: 40,
    alloyMax: 65,
    baseEpicP: 0.22,
    baseLegendP: 0.05,
  },
  gold: {
    essenceMin: 80,
    essenceMax: 130,
    alloyMin: 70,
    alloyMax: 110,
    baseEpicP: 0.5,
    baseLegendP: 0.14,
  },
  mythic: {
    essenceMin: 150,
    essenceMax: 220,
    alloyMin: 130,
    alloyMax: 195,
    baseEpicP: 1.0,
    baseLegendP: 0.42,
  },
};

function pickRelicByRarity(
  rarity: RelicRarity,
  ownedRelicIds: ReadonlySet<string>,
  rng01: () => number,
): { relic: RelicDefinition; isDuplicate: boolean } {
  const pool = RELIC_CATALOG.filter((r) => r.rarity === rarity);
  const unowned = pool.filter((r) => !ownedRelicIds.has(r.id));
  const candidates = unowned.length > 0 ? unowned : pool;
  const idx = Math.min(
    candidates.length - 1,
    Math.floor(rng01() * candidates.length),
  );
  const fallbackRelic = RELIC_CATALOG[0];
  if (!fallbackRelic) {
    throw new Error("RELIC_CATALOG must be non-empty");
  }
  const chosen = candidates[idx] ?? fallbackRelic;
  return { relic: chosen, isDuplicate: ownedRelicIds.has(chosen.id) };
}

/**
 * Deterministic 3-card War Chest opener using Soft+Hard Pity (`v01-04`):
 * - Card 1: Siege Essence Jackpot
 * - Card 2: Forge Alloy Cache
 * - Card 3: Guaranteed Archipelago Relic (or Duplicate -> Bonus Forge Alloy)
 */
export function rollWarChestRewards(
  tier: WarChestTier,
  ownedRelics: readonly string[],
  pity: ChestPityState,
  rng01: () => number,
): WarChestRollResult {
  const cfg = CHEST_CONFIG[tier] ?? CHEST_CONFIG.bronze;
  const ownedSet = new Set(ownedRelics);

  const essenceAmt = Math.round(
    cfg.essenceMin + rng01() * (cfg.essenceMax - cfg.essenceMin),
  );
  const alloyAmt = Math.round(
    cfg.alloyMin + rng01() * (cfg.alloyMax - cfg.alloyMin),
  );

  // Soft + Hard Pity evaluation for Card 3 Relic Rarity
  let epicMisses = Math.max(0, Math.floor(pity.epicMisses)) + 1;
  let legendaryMisses = Math.max(0, Math.floor(pity.legendaryMisses)) + 1;

  const legP =
    legendaryMisses >= 10
      ? 1.0
      : legendaryMisses >= 6
        ? Math.min(1.0, cfg.baseLegendP + (legendaryMisses - 5) * 0.16)
        : cfg.baseLegendP;
  const epicP =
    epicMisses >= 5
      ? 1.0
      : epicMisses >= 3
        ? Math.min(1.0, cfg.baseEpicP + (epicMisses - 2) * 0.22)
        : cfg.baseEpicP;

  let rarity: RelicRarity;
  if (rng01() < legP) {
    rarity = "legendary";
    legendaryMisses = 0;
    epicMisses = 0;
  } else if (rng01() < epicP) {
    rarity = "epic";
    epicMisses = 0;
  } else if (tier === "gold" || tier === "silver" || rng01() < 0.45) {
    rarity = "rare";
  } else {
    rarity = "common";
  }

  const { relic, isDuplicate } = pickRelicByRarity(rarity, ownedSet, rng01);

  const card1: ChestRewardCard = {
    kind: "essence",
    rarity: tier === "mythic" ? "epic" : tier === "gold" ? "rare" : "common",
    title: `+${essenceAmt} Siege Essence`,
    subtitle: "Unlock Critters, Forges & Auras",
    amount: essenceAmt,
  };
  const card2: ChestRewardCard = {
    kind: "alloy",
    rarity: tier === "mythic" ? "epic" : tier === "gold" ? "rare" : "common",
    title: `+${alloyAmt} Forge Alloy`,
    subtitle: "Temper Mk.II–Mk.V Arsenal Gear",
    amount: alloyAmt,
  };
  const card3: ChestRewardCard = isDuplicate
    ? {
        kind: "duplicate_alloy",
        rarity: relic.rarity,
        title: `${relic.name} (Duplicate)`,
        subtitle: `Salvaged into +${relic.salvageAlloy} Forge Alloy`,
        amount: relic.salvageAlloy,
        relicId: relic.id,
      }
    : {
        kind: "relic",
        rarity: relic.rarity,
        title: relic.name,
        subtitle: relic.summary,
        amount: 1,
        relicId: relic.id,
      };

  return {
    tier,
    cards: [card1, card2, card3],
    totalEssence: essenceAmt,
    totalAlloy: alloyAmt + (isDuplicate ? relic.salvageAlloy : 0),
    unlockedRelicId: isDuplicate ? null : relic.id,
    nextPity: { epicMisses, legendaryMisses },
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 7. ROLLING BOUNTY CONTRACTS (3 Active Tactical Quests)
// ═══════════════════════════════════════════════════════════════════════════

export type BountyMetricKind =
  | "kos"
  | "damage"
  | "perfect_launches"
  | "pods"
  | "ring_outs"
  | "bridge_or_tower_drops"
  | "barrel_chains"
  | "matches_won";

export interface BountyDefinition {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly metric: BountyMetricKind;
  readonly target: number;
  readonly rewardEssence: number;
  readonly rewardAlloy: number;
  readonly rewardXp: number;
  readonly rewardChest?: WarChestTier;
}

export interface ActiveBountyState {
  readonly id: string;
  readonly progress: number;
  readonly claimed: boolean;
}

export const BOUNTY_CONTRACT_POOL: readonly BountyDefinition[] = [
  {
    id: "b_kos_4",
    title: "Artillery Bounty",
    description: "Score 4 Enemy KOs across any mode.",
    metric: "kos",
    target: 4,
    rewardEssence: 55,
    rewardAlloy: 45,
    rewardXp: 150,
    rewardChest: "bronze",
  },
  {
    id: "b_perfect_3",
    title: "Sweet-Spot Calibration",
    description: "Land 3 Perfect Launches.",
    metric: "perfect_launches",
    target: 3,
    rewardEssence: 60,
    rewardAlloy: 50,
    rewardXp: 165,
    rewardChest: "silver",
  },
  {
    id: "b_dmg_450",
    title: "Heavy Bombardment",
    description: "Deal 450 cumulative combat damage.",
    metric: "damage",
    target: 450,
    rewardEssence: 50,
    rewardAlloy: 45,
    rewardXp: 140,
  },
  {
    id: "b_pods_3",
    title: "Evo Scavenger",
    description: "Collect 3 Evo Pods from island drops.",
    metric: "pods",
    target: 3,
    rewardEssence: 55,
    rewardAlloy: 40,
    rewardXp: 150,
  },
  {
    id: "b_ringout_2",
    title: "Splash Express",
    description: "Launch 2 enemies into the ocean for Ring-Out KOs.",
    metric: "ring_outs",
    target: 2,
    rewardEssence: 70,
    rewardAlloy: 55,
    rewardXp: 190,
    rewardChest: "silver",
  },
  {
    id: "b_collapse_2",
    title: "Structural Demolition",
    description: "Collapse 2 rope bridges or watchtowers.",
    metric: "bridge_or_tower_drops",
    target: 2,
    rewardEssence: 65,
    rewardAlloy: 60,
    rewardXp: 185,
    rewardChest: "silver",
  },
  {
    id: "b_chain_2",
    title: "Powder Chain Artist",
    description: "Detonate 2 Blast Barrel or Spark Mine chains.",
    metric: "barrel_chains",
    target: 2,
    rewardEssence: 60,
    rewardAlloy: 50,
    rewardXp: 170,
  },
  {
    id: "b_wins_2",
    title: "Archipelago Victor",
    description: "Win 2 Campaign Missions or Skirmishes.",
    metric: "matches_won",
    target: 2,
    rewardEssence: 80,
    rewardAlloy: 70,
    rewardXp: 220,
    rewardChest: "gold",
  },
  {
    id: "b_kos_8",
    title: "Siege Veteran",
    description: "Score 8 Enemy KOs across Campaign or Skirmish.",
    metric: "kos",
    target: 8,
    rewardEssence: 105,
    rewardAlloy: 90,
    rewardXp: 280,
    rewardChest: "gold",
  },
  {
    id: "b_dmg_900",
    title: "Cataclysmic Barrage",
    description: "Deal 900 cumulative artillery damage.",
    metric: "damage",
    target: 900,
    rewardEssence: 95,
    rewardAlloy: 85,
    rewardXp: 250,
    rewardChest: "silver",
  },
  {
    id: "b_perfect_6",
    title: "Master Artillerist",
    description: "Land 6 Sweet-Spot Perfect Launches.",
    metric: "perfect_launches",
    target: 6,
    rewardEssence: 120,
    rewardAlloy: 100,
    rewardXp: 310,
    rewardChest: "gold",
  },
] as const;

const BOUNTY_MAP: ReadonlyMap<string, BountyDefinition> = new Map(
  BOUNTY_CONTRACT_POOL.map((b) => [b.id, b]),
);

export function getBountyDefinition(id: string): BountyDefinition | null {
  return BOUNTY_MAP.get(id) ?? null;
}

/** Generate 3 distinct deterministic Bounty Contracts from a rotation index. */
export function generateBountyBatch(rotationIndex: number): ActiveBountyState[] {
  const n = BOUNTY_CONTRACT_POOL.length;
  const start = ((Math.floor(rotationIndex) % n) + n) % n;
  const out: ActiveBountyState[] = [];
  for (let i = 0; i < 3; i++) {
    const def = BOUNTY_CONTRACT_POOL[(start + i * 3) % n];
    if (def) {
      out.push({ id: def.id, progress: 0, claimed: false });
    }
  }
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// 7B. 72-STAR CAMPAIGN MILESTONE REWARD TRACK (6 / 15 / 30 / 48 / 60 / 72)
// ═══════════════════════════════════════════════════════════════════════════

export interface CampaignStarMilestone {
  readonly starsRequired: number;
  readonly title: string;
  readonly rewardEssence: number;
  readonly rewardAlloy: number;
  readonly rewardChest: WarChestTier;
  readonly bonusRelicId?: string;
}

export const CAMPAIGN_STAR_MILESTONES: readonly CampaignStarMilestone[] = [
  {
    starsRequired: 6,
    title: "Vanguard Ensign",
    rewardEssence: 100,
    rewardAlloy: 80,
    rewardChest: "silver",
  },
  {
    starsRequired: 15,
    title: "Bastion Liberator",
    rewardEssence: 150,
    rewardAlloy: 120,
    rewardChest: "silver",
  },
  {
    starsRequired: 30,
    title: "Canyon Breaker",
    rewardEssence: 220,
    rewardAlloy: 180,
    rewardChest: "gold",
  },
  {
    starsRequired: 48,
    title: "Sky-Citadel Marshal",
    rewardEssence: 300,
    rewardAlloy: 240,
    rewardChest: "gold",
  },
  {
    starsRequired: 60,
    title: "Summit Conqueror",
    rewardEssence: 400,
    rewardAlloy: 320,
    rewardChest: "mythic",
  },
  {
    starsRequired: 72,
    title: "Grand Sovereign of the Archipelago",
    rewardEssence: 600,
    rewardAlloy: 500,
    rewardChest: "mythic",
    bonusRelicId: "crown_of_the_sun",
  },
] as const;

export function getCampaignStarMilestone(
  starsRequired: number,
): CampaignStarMilestone | null {
  return (
    CAMPAIGN_STAR_MILESTONES.find((m) => m.starsRequired === starsRequired) ??
    null
  );
}

/** 7-Day escalating Daily Quartermaster Supply Drop reward definition. */
export interface DailySupplyDayReward {
  readonly day: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  readonly label: string;
  readonly essence: number;
  readonly alloy: number;
  readonly chest?: WarChestTier;
}

export const DAILY_SUPPLY_SCHEDULE: readonly DailySupplyDayReward[] = [
  { day: 1, label: "Day 1", essence: 40, alloy: 30 },
  { day: 2, label: "Day 2", essence: 20, alloy: 20, chest: "bronze" },
  { day: 3, label: "Day 3", essence: 55, alloy: 45 },
  { day: 4, label: "Day 4", essence: 30, alloy: 35, chest: "silver" },
  { day: 5, label: "Day 5", essence: 75, alloy: 60 },
  { day: 6, label: "Day 6", essence: 40, alloy: 50, chest: "gold" },
  { day: 7, label: "Day 7", essence: 85, alloy: 100, chest: "mythic" },
] as const;

export function getDailySupplyReward(day: number): DailySupplyDayReward {
  const idx = ((Math.max(1, Math.floor(day)) - 1) % DAILY_SUPPLY_SCHEDULE.length);
  return DAILY_SUPPLY_SCHEDULE[idx] ?? DAILY_SUPPLY_SCHEDULE[0] as DailySupplyDayReward;
}

// ═══════════════════════════════════════════════════════════════════════════
// 8. LIVE COMBAT STYLE GRADE & COMBO MULTIPLIER ENGINE
// ═══════════════════════════════════════════════════════════════════════════

export type StyleGradeId = "C" | "B" | "A" | "S" | "SS" | "APEX";

export interface StyleGradeInfo {
  readonly id: StyleGradeId;
  readonly tier: number;
  readonly label: string;
  readonly color: string;
  readonly minPoints: number;
  readonly xpBonusMult: number;
}

export const STYLE_GRADE_TIERS: readonly StyleGradeInfo[] = [
  { id: "C", tier: 0, label: "Scout", color: "#94a3b8", minPoints: 0, xpBonusMult: 1.0 },
  { id: "B", tier: 1, label: "Bombardier", color: "#38bdf8", minPoints: 80, xpBonusMult: 1.08 },
  { id: "A", tier: 2, label: "Tactician", color: "#22c55e", minPoints: 180, xpBonusMult: 1.16 },
  { id: "S", tier: 3, label: "Siege Ace", color: "#f59e0b", minPoints: 320, xpBonusMult: 1.28 },
  { id: "SS", tier: 4, label: "Warlord", color: "#f43f5e", minPoints: 500, xpBonusMult: 1.42 },
  { id: "APEX", tier: 5, label: "APEX LEGEND", color: "#c084fc", minPoints: 720, xpBonusMult: 1.6 },
] as const;

export function resolveStyleGrade(stylePoints: number): StyleGradeInfo {
  const pts = Number.isFinite(stylePoints) ? Math.max(0, stylePoints) : 0;
  let result: StyleGradeInfo = {
    id: "C",
    tier: 0,
    label: "Scout",
    color: "#94a3b8",
    minPoints: 0,
    xpBonusMult: 1.0,
  };
  for (const tier of STYLE_GRADE_TIERS) {
    if (pts >= tier.minPoints) {
      result = tier;
    }
  }
  return result;
}

// ═══════════════════════════════════════════════════════════════════════════
// 9. UNIFIED CAPPED ORTHOGONAL PvE COMBAT BONUSES (`v01-04` Anti-Runaway Cap)
// ═══════════════════════════════════════════════════════════════════════════

export interface PlayerCombatBonuses {
  /** Additive artillery & skill damage multiplier bonus (`[0, 0.35]`). */
  readonly damageBonusPct: number;
  /** Additive crater carve radius bonus (`[0, 0.25]`). */
  readonly carveBonusPct: number;
  /** Additive knockback impulse bonus (`[0, 0.20]`). */
  readonly knockbackBonusPct: number;
  /** Flat bonus maximum HP (`[0, 55]`). */
  readonly bonusMaxHp: number;
  /** First-hit damage reduction per round (`[0, 0.25]`). */
  readonly firstHitArmorPct: number;
  /** Extra starting Siege Coins (`[0, 45]`). */
  readonly bonusStartingCoins: number;
  /** Mission Essence & Alloy payout multiplier bonus (`[0, 0.45]`). */
  readonly rewardGoldBonusPct: number;
  /** HP restored when triggering Retreat Brace (`[0, 20]`). */
  readonly braceHealHp: number;
  /** Wind drift reduction fraction (`[0, 0.45]`). */
  readonly windResistPct: number;
  /** Earlier Overdrive unlock cycles (`0` or `1`). */
  readonly overdriveEarlyCycles: number;
  /** Per-gadget Siege Forge bonus lookup (`1..5`). */
  readonly forgeLevels: Readonly<Partial<Record<StandardGadgetId, number>>>;
}

/** Combine Talents + Equipped Relics + Selected Species Mastery + Forge Tiers into strictly capped orthogonal PvE modifiers. */
export function computePlayerCombatBonuses(params: {
  selectedSpecies: SpeciesId;
  speciesXp?: Partial<Record<SpeciesId, number>>;
  talentRanks?: Partial<Record<TalentNodeId, number>>;
  equippedRelics?: readonly string[];
  forgeLevels?: Partial<Record<StandardGadgetId, number>>;
}): PlayerCombatBonuses {
  let damagePct = 0;
  let carvePct = 0;
  let knockbackPct = 0;
  let maxHpFlat = 0;
  let firstHitArmorPct = 0;
  let startingCoins = 0;
  let rewardGoldPct = 0;
  let braceHealHp = 0;
  let windResistPct = 0;
  let overdriveEarlyCycles = 0;

  // 1. Talents
  const ranks = params.talentRanks ?? {};
  for (const node of TALENT_TREE_CATALOG) {
    const r = Math.min(node.maxRank, Math.max(0, Math.floor(ranks[node.id] ?? 0)));
    if (r <= 0) continue;
    damagePct += (node.effect.damagePct ?? 0) * r;
    carvePct += (node.effect.carvePct ?? 0) * r;
    knockbackPct += (node.effect.knockbackPct ?? 0) * r;
    maxHpFlat += (node.effect.maxHpFlat ?? 0) * r;
    firstHitArmorPct += (node.effect.firstHitArmorPct ?? 0) * r;
    startingCoins += (node.effect.startingCoins ?? 0) * r;
    rewardGoldPct += (node.effect.rewardGoldPct ?? 0) * r;
    braceHealHp += (node.effect.braceHealHp ?? 0) * r;
    windResistPct += (node.effect.windResistPct ?? 0) * r;
    overdriveEarlyCycles += (node.effect.overdriveEarlyCycles ?? 0) * r;
  }

  // 2. Equipped Relics (max 3)
  const seenRelics = new Set<string>();
  for (const relicId of (params.equippedRelics ?? []).slice(0, MAX_EQUIPPED_RELICS)) {
    if (seenRelics.has(relicId)) continue;
    seenRelics.add(relicId);
    const rel = RELIC_MAP.get(relicId);
    if (!rel) continue;
    damagePct += rel.effect.damagePct ?? 0;
    carvePct += rel.effect.carvePct ?? 0;
    knockbackPct += rel.effect.knockbackPct ?? 0;
    maxHpFlat += rel.effect.maxHpFlat ?? 0;
    firstHitArmorPct += rel.effect.firstHitArmorPct ?? 0;
    startingCoins += rel.effect.startingCoins ?? 0;
    rewardGoldPct += rel.effect.rewardGoldPct ?? 0;
    braceHealHp += rel.effect.braceHealHp ?? 0;
    windResistPct += rel.effect.windResistPct ?? 0;
    overdriveEarlyCycles += rel.effect.overdriveEarlyCycles ?? 0;
  }

  // 2.5 Active Relic Set Synergies (2-Piece Archetype or 3-Piece Tri-Guild Harmony)
  const synergies = resolveActiveRelicSynergies(params.equippedRelics ?? []);
  for (const syn of synergies) {
    damagePct += syn.bonus.damagePct ?? 0;
    carvePct += syn.bonus.carvePct ?? 0;
    maxHpFlat += syn.bonus.maxHpFlat ?? 0;
    firstHitArmorPct += syn.bonus.firstHitArmorPct ?? 0;
    startingCoins += syn.bonus.startingCoins ?? 0;
    rewardGoldPct += syn.bonus.rewardGoldPct ?? 0;
  }

  // 3. Selected Species Mastery Perks
  const mastery = computeSpeciesMastery(
    params.selectedSpecies,
    params.speciesXp?.[params.selectedSpecies] ?? 0,
  );
  if (mastery.level >= 3) {
    if (params.selectedSpecies === "mole") carvePct += 0.08;
    else if (params.selectedSpecies === "norway_rat") startingCoins += 12;
    else if (params.selectedSpecies === "badger") knockbackPct += 0.08;
    else if (params.selectedSpecies === "glider_squirrel") windResistPct += 0.1;
    else if (params.selectedSpecies === "hedgehog") damagePct += 0.06;
    else if (params.selectedSpecies === "armadillo") maxHpFlat += 14;
  }
  if (mastery.level >= 6) {
    maxHpFlat += params.selectedSpecies === "badger" ? 15 : 10;
    damagePct += 0.06;
  }
  if (mastery.level >= 10) {
    damagePct += 0.05;
    startingCoins += 10;
  }

  // Strictly enforce orthogonal power caps so Act IV & Mythic stay tactical
  return {
    damageBonusPct: Number(Math.min(0.35, Math.max(0, damagePct)).toFixed(4)),
    carveBonusPct: Number(Math.min(0.25, Math.max(0, carvePct)).toFixed(4)),
    knockbackBonusPct: Number(Math.min(0.2, Math.max(0, knockbackPct)).toFixed(4)),
    bonusMaxHp: Math.min(55, Math.max(0, Math.round(maxHpFlat))),
    firstHitArmorPct: Number(Math.min(0.25, Math.max(0, firstHitArmorPct)).toFixed(4)),
    bonusStartingCoins: Math.min(45, Math.max(0, Math.round(startingCoins))),
    rewardGoldBonusPct: Number(Math.min(0.45, Math.max(0, rewardGoldPct)).toFixed(4)),
    braceHealHp: Math.min(20, Math.max(0, Math.round(braceHealHp))),
    windResistPct: Number(Math.min(0.45, Math.max(0, windResistPct)).toFixed(4)),
    overdriveEarlyCycles: Math.min(1, Math.max(0, Math.floor(overdriveEarlyCycles))),
    forgeLevels: { ...(params.forgeLevels ?? {}) },
  };
}

/** Resolve total PvE weapon damage multiplier combining Commander bonuses + Forge Mk.I–V tier (capped at 1.55x). */
export function computeForgedGadgetDamageMult(
  gadgetId: GadgetId,
  bonuses?: PlayerCombatBonuses | null,
): number {
  if (!bonuses) return 1.0;
  const tier = bonuses.forgeLevels[gadgetId as StandardGadgetId] ?? 1;
  const forgeBonus = getForgeBonusForTier(tier).damageBonusPct;
  return Number(Math.min(1.55, 1.0 + bonuses.damageBonusPct + forgeBonus).toFixed(4));
}

/** Resolve total PvE weapon carve multiplier combining Commander bonuses + Forge Mk.I–V tier (capped at 1.40x). */
export function computeForgedGadgetCarveMult(
  gadgetId: GadgetId,
  bonuses?: PlayerCombatBonuses | null,
): number {
  if (!bonuses) return 1.0;
  const tier = bonuses.forgeLevels[gadgetId as StandardGadgetId] ?? 1;
  const forgeBonus = getForgeBonusForTier(tier).carveBonusPct;
  return Number(Math.min(1.4, 1.0 + bonuses.carveBonusPct + forgeBonus).toFixed(4));
}

/**
 * Compute an overall RPG Commander Power Rating (`100..2500+`) reflecting Commander Level,
 * Campaign Stars, Talents, Forge Marks, Discovered/Equipped Relics, and Set Synergies.
 */
export function computeCommanderPowerRating(params: {
  commanderLevel: number;
  totalStars: number;
  talentRanks?: Partial<Record<TalentNodeId, number>>;
  forgeLevels?: Partial<Record<StandardGadgetId, number>>;
  unlockedRelics?: readonly string[];
  equippedRelics?: readonly string[];
}): number {
  const lv = Math.max(1, Math.floor(params.commanderLevel));
  const stars = Math.max(0, Math.floor(params.totalStars));
  const spentTalents = countSpentTalentPoints(params.talentRanks ?? {});
  let extraForgeMarks = 0;
  for (const rawTier of Object.values(params.forgeLevels ?? {})) {
    const tier = typeof rawTier === "number" && Number.isFinite(rawTier) ? Math.floor(rawTier) : 1;
    extraForgeMarks += Math.max(0, Math.min(MAX_FORGE_TIER, tier) - 1);
  }
  const ownedCount = params.unlockedRelics?.length ?? 0;
  const eqCount = Math.min(MAX_EQUIPPED_RELICS, params.equippedRelics?.length ?? 0);
  const synCount = resolveActiveRelicSynergies(params.equippedRelics ?? []).length;
  return (
    100 +
    (lv - 1) * 18 +
    stars * 8 +
    spentTalents * 22 +
    extraForgeMarks * 16 +
    ownedCount * 14 +
    eqCount * 24 +
    synCount * 45
  );
}
