import {
  decodeProfileTransferCode,
  exportProfileTransferCode,
  serializeSignedProfile,
  unwrapStoredProfileRecord,
} from "./profileIntegrity.js";
import {
  CAMPAIGN_ACTS,
  CAMPAIGN_MISSIONS,
  CAMPAIGN_STAR_MILESTONES,
  GADGET_CATALOG,
  MAX_EQUIPPED_RELICS,
  MAX_FORGE_TIER,
  SPECIES_CATALOG,
  SPECIES_IDS,
  STANDARD_GADGET_IDS,
  TALENT_TREE_CATALOG,
  canInvestTalent,
  computeCampaignMissionPayout,
  computeCommanderLevel,
  computePlayerCombatBonuses,
  computeSpeciesMastery,
  countSpentTalentPoints,
  createSeededRng,
  evaluateCampaignMissionStars,
  generateBountyBatch,
  getBountyDefinition,
  getCampaignMission,
  getCampaignMissionsByAct,
  getCampaignStarMilestone,
  getDailySupplyReward,
  getLevelUpMilestoneChest,
  getNextForgeUpgradeCost,
  getRelicDefinition,
  resolveActiveRelicSynergies,
  rollWarChestRewards,
  type ActiveBountyState,
  type CampaignDifficulty,
  type CampaignMissionTelemetry,
  type ChestPityState,
  type CommanderLevelInfo,
  type GadgetId,
  type PlayerCombatBonuses,
  type SpeciesId,
  type SpeciesMasteryInfo,
  type StandardGadgetId,
  type TalentNodeId,
  type WarChestRollResult,
  type WarChestTier,
} from "@critter/shared";

/** LocalStorage key for persisting the player's Critter Siege Essence profile. */
export const PROFILE_STORAGE_KEY = "critter_siege_profile_v1";

/** Unlockable Siege Essence cosmetic beacon, trail, banner & aura accent definition. */
export interface CosmeticAccentDefinition {
  id: string;
  name: string;
  hex: string;
  cost: number;
  description: string;
  kind?: "aura" | "trail" | "banner";
}

/** Catalog of Siege Essence cosmetic beacon, trail, banner & aura accents. */
export const COSMETIC_ACCENT_CATALOG: readonly CosmeticAccentDefinition[] = [
  {
    id: "neon_cyan",
    name: "Glacier Glow",
    hex: "#22d3ee",
    cost: 40,
    description: "Luminous arctic teal beacon & aura accent.",
    kind: "aura",
  },
  {
    id: "solar_gold",
    name: "Solar Crown",
    hex: "#facc15",
    cost: 60,
    description: "Radiant golden-hour champion trim.",
    kind: "aura",
  },
  {
    id: "void_magenta",
    name: "Nebula Pulse",
    hex: "#ec4899",
    cost: 80,
    description: "Electric magenta apex energy accent.",
    kind: "aura",
  },
  {
    id: "emerald_aura",
    name: "Emerald Sovereign",
    hex: "#10b981",
    cost: 100,
    description: "Vibrant forest-gemstone prestige glow.",
    kind: "aura",
  },
];

/** Unlockable projectile ribbon & wake trails purchased with Siege Essence. */
export const COSMETIC_TRAIL_CATALOG: readonly CosmeticAccentDefinition[] = [
  {
    id: "trail_ember",
    name: "Ember Wake Trail",
    hex: "#f97316",
    cost: 55,
    description: "Blazing molten ember projectile trail.",
    kind: "trail",
  },
  {
    id: "trail_frost",
    name: "Comet Frost Trail",
    hex: "#38bdf8",
    cost: 70,
    description: "Crystalline ice-comet ribbon trail.",
    kind: "trail",
  },
];

/** Unlockable war-standard nameplate banners purchased with Siege Essence. */
export const COSMETIC_BANNER_CATALOG: readonly CosmeticAccentDefinition[] = [
  {
    id: "banner_ironback",
    name: "Ironback Conqueror Banner",
    hex: "#dc2626",
    cost: 90,
    description: "Dreadnought war-standard nameplate banner.",
    kind: "banner",
  },
  {
    id: "banner_guild",
    name: "Guild Sovereign Banner",
    hex: "#a855f7",
    cost: 110,
    description: "Royal Guildcrest war-standard banner.",
    kind: "banner",
  },
];

const COSMETIC_ACCENT_MAP: ReadonlyMap<string, CosmeticAccentDefinition> =
  new Map(
    [
      ...COSMETIC_ACCENT_CATALOG,
      ...COSMETIC_TRAIL_CATALOG,
      ...COSMETIC_BANNER_CATALOG,
    ].map((def) => [def.id, def]),
  );

/** Persistent career combat & milestone statistics stored on PlayerProfile. */
export interface CareerStats {
  totalKos: number;
  totalDamage: number;
  totalPods: number;
  currentWinStreak: number;
  bestWinStreak: number;
  perfectLaunches: number;
  barrelChains: number;
  ringOuts: number;
  longShots: number;
  apexCount: number;
  dailyWins: number;
  gauntletClears?: number;
  bossDefeats?: number;
  turretBreaks?: number;
  bridgeDrops?: number;
  towerDrops?: number;
  dailyGoldMedals?: number;
  bestStylePoints?: number;
  bestComboStreak?: number;
  goldenCachesSalvaged?: number;
}

/** Supported career achievement identifiers. */
export type AchievementId =
  | "hat_trick"
  | "veteran_sieger"
  | "ko_collector"
  | "pod_scavenger"
  | "win_streak_3"
  | "first_perfect"
  | "apex_predator"
  | "chain_reaction"
  | "ring_out_artist"
  | "artillery_ace"
  | "daily_champion"
  | "heavy_hitter"
  | "gauntlet_clear"
  | "ironback_slayer"
  | "turret_breaker"
  | "bridge_drop"
  | "tower_drop"
  | "daily_gold";

/** Semantic vector icon keys mapped to inline SVGs via `getAchievementSvgIcon`. */
export type AchievementIconKey =
  | "trophy"
  | "swords"
  | "explosion"
  | "dna"
  | "flame"
  | "target"
  | "crown"
  | "dynamite"
  | "wave"
  | "comet"
  | "sun"
  | "bomb";

/** Static definition of an unlockable career achievement & its Siege Essence/XP rewards. */
export interface AchievementDefinition {
  id: AchievementId;
  name: string;
  description: string;
  rewardEssence: number;
  xpReward: number;
  icon: AchievementIconKey | string;
}

/** Catalog of 12 milestone & combat-skill achievements awarding Siege Essence and career XP. */
export const ACHIEVEMENT_CATALOG: readonly AchievementDefinition[] = [
  {
    id: "hat_trick",
    name: "Island Champion",
    description: "Claim 3 career match victories.",
    rewardEssence: 30,
    xpReward: 120,
    icon: "trophy",
  },
  {
    id: "veteran_sieger",
    name: "Seasoned Sieger",
    description: "Complete 5 career matches.",
    rewardEssence: 25,
    xpReward: 100,
    icon: "swords",
  },
  {
    id: "ko_collector",
    name: "Knockout Artist",
    description: "Score 10 lifetime enemy KOs.",
    rewardEssence: 35,
    xpReward: 140,
    icon: "explosion",
  },
  {
    id: "pod_scavenger",
    name: "Evo Forager",
    description: "Collect 10 Evo Pods across matches.",
    rewardEssence: 30,
    xpReward: 110,
    icon: "dna",
  },
  {
    id: "win_streak_3",
    name: "Unstoppable Streak",
    description: "Win 3 matches in a row.",
    rewardEssence: 40,
    xpReward: 160,
    icon: "flame",
  },
  {
    id: "first_perfect",
    name: "Sweet-Spot Sniper",
    description: "Land a Perfect Launch shot.",
    rewardEssence: 20,
    xpReward: 80,
    icon: "target",
  },
  {
    id: "apex_predator",
    name: "Apex Evolved",
    description: "Trigger an Apex Evolution synergy in battle.",
    rewardEssence: 30,
    xpReward: 120,
    icon: "crown",
  },
  {
    id: "chain_reaction",
    name: "Chain Reaction",
    description: "Detonate a Blast Barrel or Spark Mine chain.",
    rewardEssence: 25,
    xpReward: 95,
    icon: "dynamite",
  },
  {
    id: "ring_out_artist",
    name: "Splash Down",
    description: "Launch an enemy into the ocean for a Ring-Out.",
    rewardEssence: 25,
    xpReward: 100,
    icon: "wave",
  },
  {
    id: "artillery_ace",
    name: "Long-Range Ace",
    description: "Connect with a Long Shot across the island.",
    rewardEssence: 25,
    xpReward: 100,
    icon: "comet",
  },
  {
    id: "daily_champion",
    name: "Daily Siege Victor",
    description: "Conquer a Daily Siege challenge.",
    rewardEssence: 35,
    xpReward: 150,
    icon: "sun",
  },
  {
    id: "heavy_hitter",
    name: "Siege Breaker",
    description: "Deal 500+ total lifetime combat damage.",
    rewardEssence: 30,
    xpReward: 125,
    icon: "bomb",
  },
  {
    id: "gauntlet_clear",
    name: "Archipelago Conqueror",
    description: "Clear all 4 stages of Archipelago Gauntlet.",
    rewardEssence: 60,
    xpReward: 250,
    icon: "crown",
  },
  {
    id: "ironback_slayer",
    name: "Ironback Slayer",
    description: "Defeat the Ironback Dreadnought in Stage 4.",
    rewardEssence: 50,
    xpReward: 220,
    icon: "swords",
  },
  {
    id: "turret_breaker",
    name: "Disarming Shot",
    description: "Shatter an Ironback Dreadnought mortar turret.",
    rewardEssence: 30,
    xpReward: 120,
    icon: "target",
  },
  {
    id: "bridge_drop",
    name: "Bridge Dropper",
    description: "Collapse a rope bridge beneath an enemy.",
    rewardEssence: 30,
    xpReward: 115,
    icon: "dynamite",
  },
  {
    id: "tower_drop",
    name: "Tower Toppler",
    description: "Collapse a watchtower beneath an enemy.",
    rewardEssence: 35,
    xpReward: 130,
    icon: "explosion",
  },
  {
    id: "daily_gold",
    name: "Par Tactician",
    description: "Earn a Gold Medal in a Daily Siege Puzzle.",
    rewardEssence: 45,
    xpReward: 180,
    icon: "sun",
  },
];

const ACHIEVEMENT_MAP: ReadonlyMap<string, AchievementDefinition> = new Map(
  ACHIEVEMENT_CATALOG.map((a) => [a.id, a]),
);

/** Career rank progression tier derived deterministically from player XP. */
export interface PlayerRankInfo {
  level: number;
  title: string;
  xp: number;
  currentLevelXp: number;
  nextLevelXp: number;
  progress: number;
}

const RANK_TIERS: ReadonlyArray<{ minXp: number; title: string }> = [
  { minXp: 0, title: "Recruit" },
  { minXp: 150, title: "Burrow Scout" },
  { minXp: 350, title: "Mortar Sapper" },
  { minXp: 650, title: "Ridge Bombardier" },
  { minXp: 1050, title: "Crater Tactician" },
  { minXp: 1550, title: "Siege Captain" },
  { minXp: 2150, title: "Apex Vanguard" },
  { minXp: 2900, title: "Island Warlord" },
  { minXp: 3800, title: "Grand Artillery" },
  { minXp: 5000, title: "Apex Legend" },
];

/** Compute career rank level, title, and progress bar fraction from cumulative XP. */
export function getPlayerRank(xp: number): PlayerRankInfo {
  const safeXp = Number.isFinite(xp) ? Math.max(0, Math.floor(xp)) : 0;
  let idx = 0;
  for (let i = RANK_TIERS.length - 1; i >= 0; i--) {
    const tier = RANK_TIERS[i];
    if (tier && safeXp >= tier.minXp) {
      idx = i;
      break;
    }
  }
  const current = RANK_TIERS[idx] ?? { minXp: 0, title: "Recruit" };
  const next = RANK_TIERS[idx + 1];
  if (!next) {
    return {
      level: idx + 1,
      title: current.title,
      xp: safeXp,
      currentLevelXp: current.minXp,
      nextLevelXp: current.minXp,
      progress: 1,
    };
  }
  const span = Math.max(1, next.minXp - current.minXp);
  const progress = Math.max(
    0,
    Math.min(1, Number(((safeXp - current.minXp) / span).toFixed(4))),
  );
  return {
    level: idx + 1,
    title: current.title,
    xp: safeXp,
    currentLevelXp: current.minXp,
    nextLevelXp: next.minXp,
    progress,
  };
}

/** Persistent per-mission campaign completion record. */
export interface CampaignMissionRecord {
  stars: number;
  bestDifficulty: CampaignDifficulty;
  bestTurns: number;
  clears: number;
}

/** Persistent Shattered Archipelago Story Campaign progress stored on PlayerProfile. */
export interface CampaignSaveState {
  completedMissions: Record<string, CampaignMissionRecord>;
  selectedDifficulty: CampaignDifficulty;
  claimedActs: number[];
  claimedStarMilestones?: number[];
  lastMissionId: string;
}

/** Persistent War Chest inventory counts by rarity tier. */
export type WarChestInventory = Record<WarChestTier, number>;

/** Persistent browser-local player profile, Story Campaign, Forge, Talents, Relics & Bounties. */
export interface PlayerProfile {
  displayName: string;
  essence: number;
  alloy?: number;
  chests?: WarChestInventory;
  unlockedSpecies: SpeciesId[];
  unlockedBonusGadgets: GadgetId[];
  unlockedCosmetics: string[];
  selectedSpecies: SpeciesId;
  selectedColor: string;
  matchesPlayed: number;
  wins: number;
  xp?: number;
  achievements?: string[];
  careerStats?: CareerStats;
  campaign?: CampaignSaveState;
  speciesXp?: Partial<Record<SpeciesId, number>>;
  talentRanks?: Partial<Record<TalentNodeId, number>>;
  forgeLevels?: Partial<Record<StandardGadgetId, number>>;
  unlockedRelics?: string[];
  equippedRelics?: string[];
  pityState?: ChestPityState;
  bounties?: ActiveBountyState[];
  bountyRotation?: number;
  dailySupply?: {
    lastClaimDate: string;
    streakDay: number;
  };
}

/** Match performance stats used to compute Siege Essence rewards, career XP, and achievements. */
export interface MatchRewardInput {
  finished: boolean;
  kos: number;
  evoPodsCollected: number;
  won: boolean;
  damageDealt?: number;
  perfectLaunches?: number;
  apexAchieved?: boolean;
  barrelChains?: number;
  ringOuts?: number;
  longShots?: number;
  isDailySiege?: boolean;
  dailyMedal?: "gold" | "silver" | "bronze" | "none";
  gauntletStagesCleared?: number;
  gauntletCleared?: boolean;
  bossDefeated?: boolean;
  turretBreaks?: number;
  bridgeDrops?: number;
  towerDrops?: number;
}

/** Minimal synchronous key-value storage contract (compatible with localStorage). */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const DEFAULT_DISPLAY_NAME = "Critter";
const DEFAULT_SELECTED_COLOR = "#f97316";

const STARTER_SPECIES: readonly SpeciesId[] = SPECIES_IDS.filter(
  (id) => SPECIES_CATALOG[id].starter,
);

function createDefaultCareerStats(): CareerStats {
  return {
    totalKos: 0,
    totalDamage: 0,
    totalPods: 0,
    currentWinStreak: 0,
    bestWinStreak: 0,
    perfectLaunches: 0,
    barrelChains: 0,
    ringOuts: 0,
    longShots: 0,
    apexCount: 0,
    dailyWins: 0,
    gauntletClears: 0,
    bossDefeats: 0,
    turretBreaks: 0,
    bridgeDrops: 0,
    towerDrops: 0,
    dailyGoldMedals: 0,
    bestStylePoints: 0,
    bestComboStreak: 0,
    goldenCachesSalvaged: 0,
  };
}

function createMemoryFallbackStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
  };
}

function resolveDefaultStorage(): StorageLike {
  try {
    if (
      typeof globalThis !== "undefined" &&
      "localStorage" in globalThis &&
      globalThis.localStorage !== undefined &&
      globalThis.localStorage !== null
    ) {
      return globalThis.localStorage;
    }
  } catch {
    // Restricted storage environment (e.g. private iframe / headless Node)
  }
  return createMemoryFallbackStorage();
}

function createDefaultCampaignState(): CampaignSaveState {
  return {
    completedMissions: {},
    selectedDifficulty: "normal",
    claimedActs: [],
    claimedStarMilestones: [],
    lastMissionId: "m1_1",
  };
}

function createDefaultChests(): WarChestInventory {
  return { bronze: 1, silver: 0, gold: 0, mythic: 0 };
}

function createDefaultProfile(): PlayerProfile {
  return {
    displayName: DEFAULT_DISPLAY_NAME,
    essence: 0,
    alloy: 0,
    chests: createDefaultChests(),
    unlockedSpecies: [...STARTER_SPECIES],
    unlockedBonusGadgets: [],
    unlockedCosmetics: [],
    selectedSpecies: "mole",
    selectedColor: DEFAULT_SELECTED_COLOR,
    matchesPlayed: 0,
    wins: 0,
    xp: 0,
    achievements: [],
    careerStats: createDefaultCareerStats(),
    campaign: createDefaultCampaignState(),
    speciesXp: {},
    talentRanks: {},
    forgeLevels: {},
    unlockedRelics: [],
    equippedRelics: [],
    pityState: { epicMisses: 0, legendaryMisses: 0 },
    bounties: generateBountyBatch(0),
    bountyRotation: 0,
    dailySupply: { lastClaimDate: "", streakDay: 0 },
  };
}

function cloneCampaignState(c: CampaignSaveState | undefined): CampaignSaveState {
  if (!c) return createDefaultCampaignState();
  const completedMissions: Record<string, CampaignMissionRecord> = {};
  for (const [k, v] of Object.entries(c.completedMissions)) {
    completedMissions[k] = { ...v };
  }
  return {
    completedMissions,
    selectedDifficulty: c.selectedDifficulty,
    claimedActs: [...c.claimedActs],
    claimedStarMilestones: [...(c.claimedStarMilestones ?? [])],
    lastMissionId: c.lastMissionId || "m1_1",
  };
}

function cloneProfile(profile: PlayerProfile): PlayerProfile {
  return {
    displayName: profile.displayName,
    essence: profile.essence,
    alloy: profile.alloy ?? 0,
    chests: profile.chests ? { ...profile.chests } : createDefaultChests(),
    unlockedSpecies: [...profile.unlockedSpecies],
    unlockedBonusGadgets: [...profile.unlockedBonusGadgets],
    unlockedCosmetics: [...profile.unlockedCosmetics],
    selectedSpecies: profile.selectedSpecies,
    selectedColor: profile.selectedColor,
    matchesPlayed: profile.matchesPlayed,
    wins: profile.wins,
    xp: profile.xp ?? 0,
    achievements: [...(profile.achievements ?? [])],
    careerStats: profile.careerStats
      ? { ...profile.careerStats }
      : createDefaultCareerStats(),
    campaign: cloneCampaignState(profile.campaign),
    speciesXp: { ...(profile.speciesXp ?? {}) },
    talentRanks: { ...(profile.talentRanks ?? {}) },
    forgeLevels: { ...(profile.forgeLevels ?? {}) },
    unlockedRelics: [...(profile.unlockedRelics ?? [])],
    equippedRelics: [...(profile.equippedRelics ?? [])],
    pityState: profile.pityState
      ? { ...profile.pityState }
      : { epicMisses: 0, legendaryMisses: 0 },
    bounties: (profile.bounties ?? generateBountyBatch(0)).map((b) => ({ ...b })),
    bountyRotation: profile.bountyRotation ?? 0,
    dailySupply: profile.dailySupply
      ? { ...profile.dailySupply }
      : { lastClaimDate: "", streakDay: 0 },
  };
}


function isValidSpeciesId(value: unknown): value is SpeciesId {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(SPECIES_CATALOG, value)
  );
}

function isValidBonusGadgetId(value: unknown): value is GadgetId {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(GADGET_CATALOG, value) &&
    GADGET_CATALOG[value as GadgetId].bonusLobbyOnly
  );
}

function isValidCosmeticId(value: unknown): value is string {
  return typeof value === "string" && COSMETIC_ACCENT_MAP.has(value);
}

function stripControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += input[i] ?? "";
    }
  }
  return out;
}

function sanitizeDisplayName(value: unknown, fallback: string): string {
  if (typeof value !== "string") {
    return fallback;
  }
  const cleaned = stripControlChars(value).trim().slice(0, 20);
  return cleaned.length > 0 ? cleaned : fallback;
}

function sanitizeNonNegativeInt(value: unknown, fallback = 0): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.floor(value));
}

/** Sanitize an already-parsed profile record into a valid, bounded PlayerProfile. */
export function sanitizeProfileRecord(
  parsed: Record<string, unknown>,
): PlayerProfile {
  const defaults = createDefaultProfile();

  const displayName = sanitizeDisplayName(
    parsed.displayName,
    defaults.displayName,
  );

  const essence = sanitizeNonNegativeInt(parsed.essence, 0);
  const matchesPlayed = sanitizeNonNegativeInt(parsed.matchesPlayed, 0);
  const wins = Math.min(
    matchesPlayed,
    sanitizeNonNegativeInt(parsed.wins, 0),
  );

  const unlockedSpeciesSet = new Set<SpeciesId>(STARTER_SPECIES);
  if (Array.isArray(parsed.unlockedSpecies)) {
    for (const item of parsed.unlockedSpecies) {
      if (isValidSpeciesId(item)) {
        unlockedSpeciesSet.add(item);
      }
    }
  }
  const unlockedSpecies = Array.from(unlockedSpeciesSet);

  const unlockedGadgetSet = new Set<GadgetId>();
  if (Array.isArray(parsed.unlockedBonusGadgets)) {
    for (const item of parsed.unlockedBonusGadgets) {
      if (isValidBonusGadgetId(item)) {
        unlockedGadgetSet.add(item);
      }
    }
  }
  const unlockedBonusGadgets = Array.from(unlockedGadgetSet);

  const unlockedCosmeticSet = new Set<string>();
  if (Array.isArray(parsed.unlockedCosmetics)) {
    for (const item of parsed.unlockedCosmetics) {
      if (isValidCosmeticId(item)) {
        unlockedCosmeticSet.add(item);
      }
    }
  }
  const unlockedCosmetics = Array.from(unlockedCosmeticSet);

  const selectedSpecies: SpeciesId =
    isValidSpeciesId(parsed.selectedSpecies) &&
    unlockedSpeciesSet.has(parsed.selectedSpecies)
      ? parsed.selectedSpecies
      : "mole";

  const rawColor =
    typeof parsed.selectedColor === "string" ? parsed.selectedColor.trim() : "";
  const selectedColor = /^#[0-9a-fA-F]{6}$/.test(rawColor)
    ? rawColor
    : defaults.selectedColor;

  const xp = sanitizeNonNegativeInt(parsed.xp, 0);
  const achievementSet = new Set<string>();
  if (Array.isArray(parsed.achievements)) {
    for (const item of parsed.achievements) {
      if (typeof item === "string" && ACHIEVEMENT_MAP.has(item)) {
        achievementSet.add(item);
      }
    }
  }
  const achievements = Array.from(achievementSet);

  const rawCareer =
    typeof parsed.careerStats === "object" &&
    parsed.careerStats !== null &&
    !Array.isArray(parsed.careerStats)
      ? (parsed.careerStats as Record<string, unknown>)
      : {};
  const currentWinStreak = sanitizeNonNegativeInt(rawCareer.currentWinStreak, 0);
  const bestWinStreak = Math.max(
    currentWinStreak,
    sanitizeNonNegativeInt(rawCareer.bestWinStreak, 0),
  );
  const careerStats: CareerStats = {
    totalKos: sanitizeNonNegativeInt(rawCareer.totalKos, 0),
    totalDamage: sanitizeNonNegativeInt(rawCareer.totalDamage, 0),
    totalPods: sanitizeNonNegativeInt(rawCareer.totalPods, 0),
    currentWinStreak,
    bestWinStreak,
    perfectLaunches: sanitizeNonNegativeInt(rawCareer.perfectLaunches, 0),
    barrelChains: sanitizeNonNegativeInt(rawCareer.barrelChains, 0),
    ringOuts: sanitizeNonNegativeInt(rawCareer.ringOuts, 0),
    longShots: sanitizeNonNegativeInt(rawCareer.longShots, 0),
    apexCount: sanitizeNonNegativeInt(rawCareer.apexCount, 0),
    dailyWins: sanitizeNonNegativeInt(rawCareer.dailyWins, 0),
    gauntletClears: sanitizeNonNegativeInt(rawCareer.gauntletClears, 0),
    bossDefeats: sanitizeNonNegativeInt(rawCareer.bossDefeats, 0),
    turretBreaks: sanitizeNonNegativeInt(rawCareer.turretBreaks, 0),
    bridgeDrops: sanitizeNonNegativeInt(rawCareer.bridgeDrops, 0),
    towerDrops: sanitizeNonNegativeInt(rawCareer.towerDrops, 0),
    dailyGoldMedals: sanitizeNonNegativeInt(rawCareer.dailyGoldMedals, 0),
    bestStylePoints: sanitizeNonNegativeInt(rawCareer.bestStylePoints, 0),
    bestComboStreak: sanitizeNonNegativeInt(rawCareer.bestComboStreak, 0),
    goldenCachesSalvaged: sanitizeNonNegativeInt(rawCareer.goldenCachesSalvaged, 0),
  };

  const alloy = sanitizeNonNegativeInt(parsed.alloy, 0);
  const rawChests =
    typeof parsed.chests === "object" &&
    parsed.chests !== null &&
    !Array.isArray(parsed.chests)
      ? (parsed.chests as Record<string, unknown>)
      : {};
  const chests: WarChestInventory = {
    bronze: sanitizeNonNegativeInt(rawChests.bronze, 0),
    silver: sanitizeNonNegativeInt(rawChests.silver, 0),
    gold: sanitizeNonNegativeInt(rawChests.gold, 0),
    mythic: sanitizeNonNegativeInt(rawChests.mythic, 0),
  };

  // Campaign progress sanitization
  const rawCampaign =
    typeof parsed.campaign === "object" &&
    parsed.campaign !== null &&
    !Array.isArray(parsed.campaign)
      ? (parsed.campaign as Record<string, unknown>)
      : {};
  const completedMissions: Record<string, CampaignMissionRecord> = {};
  if (
    typeof rawCampaign.completedMissions === "object" &&
    rawCampaign.completedMissions !== null &&
    !Array.isArray(rawCampaign.completedMissions)
  ) {
    for (const [mId, rawRec] of Object.entries(
      rawCampaign.completedMissions as Record<string, unknown>,
    )) {
      if (!getCampaignMission(mId) || typeof rawRec !== "object" || rawRec === null) {
        continue;
      }
      const r = rawRec as Record<string, unknown>;
      const diff =
        r.bestDifficulty === "mythic" || r.bestDifficulty === "veteran"
          ? r.bestDifficulty
          : "normal";
      completedMissions[mId] = {
        stars: Math.min(3, sanitizeNonNegativeInt(r.stars, 1)),
        bestDifficulty: diff,
        bestTurns: Math.max(1, sanitizeNonNegativeInt(r.bestTurns, 1)),
        clears: Math.max(1, sanitizeNonNegativeInt(r.clears, 1)),
      };
    }
  }
  const selectedDifficulty: CampaignDifficulty =
    rawCampaign.selectedDifficulty === "mythic" ||
    rawCampaign.selectedDifficulty === "veteran"
      ? rawCampaign.selectedDifficulty
      : "normal";
  const claimedActs = Array.isArray(rawCampaign.claimedActs)
    ? Array.from(
        new Set(
          rawCampaign.claimedActs
            .filter((n): n is number => typeof n === "number" && n >= 1 && n <= 4)
            .map((n) => Math.floor(n)),
        ),
      )
    : [];
  const validMilestoneStars = new Set(
    CAMPAIGN_STAR_MILESTONES.map((m) => m.starsRequired),
  );
  const claimedStarMilestones = Array.isArray(rawCampaign.claimedStarMilestones)
    ? Array.from(
        new Set(
          rawCampaign.claimedStarMilestones
            .filter(
              (n): n is number =>
                typeof n === "number" && validMilestoneStars.has(Math.floor(n)),
            )
            .map((n) => Math.floor(n)),
        ),
      )
    : [];
  const lastMissionId =
    typeof rawCampaign.lastMissionId === "string" &&
    getCampaignMission(rawCampaign.lastMissionId)
      ? rawCampaign.lastMissionId
      : "m1_1";
  const campaign: CampaignSaveState = {
    completedMissions,
    selectedDifficulty,
    claimedActs,
    claimedStarMilestones,
    lastMissionId,
  };

  // Species Mastery XP
  const speciesXp: Partial<Record<SpeciesId, number>> = {};
  if (
    typeof parsed.speciesXp === "object" &&
    parsed.speciesXp !== null &&
    !Array.isArray(parsed.speciesXp)
  ) {
    for (const [sp, val] of Object.entries(
      parsed.speciesXp as Record<string, unknown>,
    )) {
      if (isValidSpeciesId(sp)) {
        speciesXp[sp] = sanitizeNonNegativeInt(val, 0);
      }
    }
  }

  // Talent Ranks
  const talentRanks: Partial<Record<TalentNodeId, number>> = {};
  const validTalentMap = new Map(TALENT_TREE_CATALOG.map((t) => [t.id, t.maxRank]));
  if (
    typeof parsed.talentRanks === "object" &&
    parsed.talentRanks !== null &&
    !Array.isArray(parsed.talentRanks)
  ) {
    for (const [tid, val] of Object.entries(
      parsed.talentRanks as Record<string, unknown>,
    )) {
      const maxR = validTalentMap.get(tid as TalentNodeId);
      if (maxR !== undefined) {
        const clampedR = Math.min(maxR, sanitizeNonNegativeInt(val, 0));
        if (clampedR > 0) {
          talentRanks[tid as TalentNodeId] = clampedR;
        }
      }
    }
  }

  // Siege Forge Levels
  const forgeLevels: Partial<Record<StandardGadgetId, number>> = {};
  const stdSet = new Set<string>(STANDARD_GADGET_IDS);
  if (
    typeof parsed.forgeLevels === "object" &&
    parsed.forgeLevels !== null &&
    !Array.isArray(parsed.forgeLevels)
  ) {
    for (const [gid, val] of Object.entries(
      parsed.forgeLevels as Record<string, unknown>,
    )) {
      if (stdSet.has(gid)) {
        const clampedT = Math.min(MAX_FORGE_TIER, Math.max(1, sanitizeNonNegativeInt(val, 1)));
        if (clampedT > 1) {
          forgeLevels[gid as StandardGadgetId] = clampedT;
        }
      }
    }
  }

  // Relics
  const unlockedRelicsSet = new Set<string>();
  if (Array.isArray(parsed.unlockedRelics)) {
    for (const r of parsed.unlockedRelics) {
      if (typeof r === "string" && getRelicDefinition(r)) {
        unlockedRelicsSet.add(r);
      }
    }
  }
  const unlockedRelics = Array.from(unlockedRelicsSet);
  const equippedRelics: string[] = [];
  if (Array.isArray(parsed.equippedRelics)) {
    for (const r of parsed.equippedRelics) {
      if (
        typeof r === "string" &&
        unlockedRelicsSet.has(r) &&
        !equippedRelics.includes(r) &&
        equippedRelics.length < MAX_EQUIPPED_RELICS
      ) {
        equippedRelics.push(r);
      }
    }
  }

  // Pity State & Bounties
  const rawPity =
    typeof parsed.pityState === "object" &&
    parsed.pityState !== null &&
    !Array.isArray(parsed.pityState)
      ? (parsed.pityState as Record<string, unknown>)
      : {};
  const pityState: ChestPityState = {
    epicMisses: sanitizeNonNegativeInt(rawPity.epicMisses, 0),
    legendaryMisses: sanitizeNonNegativeInt(rawPity.legendaryMisses, 0),
  };
  const bountyRotation = sanitizeNonNegativeInt(parsed.bountyRotation, 0);
  let bounties: ActiveBountyState[] = [];
  if (Array.isArray(parsed.bounties)) {
    for (const rawB of parsed.bounties) {
      if (typeof rawB !== "object" || rawB === null) continue;
      const b = rawB as Record<string, unknown>;
      if (typeof b.id === "string" && getBountyDefinition(b.id)) {
        bounties.push({
          id: b.id,
          progress: sanitizeNonNegativeInt(b.progress, 0),
          claimed: Boolean(b.claimed),
        });
      }
    }
  }
  if (bounties.length === 0) {
    bounties = generateBountyBatch(bountyRotation);
  }

  return {
    displayName,
    essence,
    alloy,
    chests,
    unlockedSpecies,
    unlockedBonusGadgets,
    unlockedCosmetics,
    selectedSpecies,
    selectedColor,
    matchesPlayed,
    wins,
    xp,
    achievements,
    careerStats,
    campaign,
    speciesXp,
    talentRanks,
    forgeLevels,
    unlockedRelics,
    equippedRelics,
    pityState,
    bounties,
    bountyRotation,
    dailySupply: (() => {
      const rawDaily =
        typeof parsed.dailySupply === "object" &&
        parsed.dailySupply !== null &&
        !Array.isArray(parsed.dailySupply)
          ? (parsed.dailySupply as Record<string, unknown>)
          : {};
      const lastClaimDate =
        typeof rawDaily.lastClaimDate === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(rawDaily.lastClaimDate)
          ? rawDaily.lastClaimDate
          : "";
      const streakDay = Math.min(7, sanitizeNonNegativeInt(rawDaily.streakDay, 0));
      return { lastClaimDate, streakDay };
    })(),
  };
}

export const PROFILE_CORRUPT_BACKUP_KEY = `${PROFILE_STORAGE_KEY}.corrupt_backup`;

interface LoadProfileResult {
  profile: PlayerProfile;
  corruptDetected: boolean;
  wasLegacyUnsigned: boolean;
  wasSigned: boolean;
}

function parseStoredProfileWithMeta(
  raw: string | null,
  requireSigned = false,
): LoadProfileResult {
  if (!raw) {
    return {
      profile: createDefaultProfile(),
      corruptDetected: false,
      wasLegacyUnsigned: false,
      wasSigned: false,
    };
  }
  const parsed = unwrapStoredProfileRecord(raw, { requireSigned });
  if (!parsed) {
    return {
      profile: createDefaultProfile(),
      corruptDetected: true,
      wasLegacyUnsigned: false,
      wasSigned: false,
    };
  }
  const trimmed = raw.trim();
  const wasSigned =
    trimmed.includes("\"sig\"") &&
    trimmed.includes("\"profile\"") &&
    trimmed.includes("\"v\"");
  return {
    profile: sanitizeProfileRecord(parsed),
    corruptDetected: false,
    wasLegacyUnsigned: !wasSigned,
    wasSigned,
  };
}

/**
 * Compute Siege Essence earned from a match:
 * +20 finished, +15 per KO, +10 per Evo Pod collected, +30 match win.
 */
export function calculateEssenceReward(input: MatchRewardInput): number {
  const finishBonus = input.finished ? 20 : 0;
  const koBonus = sanitizeNonNegativeInt(input.kos, 0) * 15;
  const podBonus = sanitizeNonNegativeInt(input.evoPodsCollected, 0) * 10;
  const winBonus = input.won ? 30 : 0;
  const gauntletStageBonus =
    sanitizeNonNegativeInt(input.gauntletStagesCleared, 0) * 20;
  const gauntletClearBonus = input.gauntletCleared ? 50 : 0;
  const bossBonus = input.bossDefeated ? 40 : 0;
  const dailyBonus =
    input.dailyMedal === "gold"
      ? 45
      : input.dailyMedal === "silver"
        ? 25
        : input.dailyMedal === "bronze"
          ? 12
          : 0;
  return (
    finishBonus +
    koBonus +
    podBonus +
    winBonus +
    gauntletStageBonus +
    gauntletClearBonus +
    bossBonus +
    dailyBonus
  );
}

/**
 * Local persistent progression store for Siege Essence, species unlocks,
 * bonus lobby gadget unlocks, and player customization.
 */
export class ProgressionStore {
  private readonly storage: StorageLike;
  private profile: PlayerProfile;
  private corruptLoadDetected = false;
  private requireSignedStorage = false;
  private storageWritable = true;

  public constructor(storage?: StorageLike) {
    this.storage = storage ?? resolveDefaultStorage();
    const initial = this.readProfileFromStorage(false);
    this.profile = initial.profile;
    this.corruptLoadDetected = initial.corruptDetected;
    this.requireSignedStorage = initial.wasSigned;
    if (initial.wasLegacyUnsigned) {
      // One-time migration from legacy unsigned JSON to signed v1 envelope
      this.saveProfile();
      if (this.storageWritable) {
        this.requireSignedStorage = true;
      }
    }
  }

  /** Return true when initial storage held non-empty malformed/tampered data that fell back to defaults. */
  public wasCorruptLoadDetected(): boolean {
    return this.corruptLoadDetected;
  }

  /** Explicitly re-sync from backing storage (preserving in-memory state if storage is unwritable). */
  public reloadFromStorage(): PlayerProfile {
    if (this.storageWritable) {
      const reloaded = this.readProfileFromStorage(this.requireSignedStorage);
      if (reloaded.corruptDetected) {
        this.corruptLoadDetected = true;
        this.profile = createDefaultProfile();
      } else {
        this.profile = reloaded.profile;
        if (reloaded.wasSigned) {
          this.requireSignedStorage = true;
        }
      }
    }
    return cloneProfile(this.profile);
  }

  /** Read and return a defensive copy of the current player profile. */
  public getProfile(): PlayerProfile {
    return this.reloadFromStorage();
  }

  private static readonly EMPTY_FORGE_LEVELS: Readonly<
    Partial<Record<StandardGadgetId, number>>
  > = Object.freeze({});

  /**
   * Zero-allocation O(1) read of the in-memory Siege Forge tiers for 60 FPS hot-path rendering,
   * avoiding per-frame `localStorage` reads, signature verification, and deep profile cloning.
   */
  public getCachedForgeLevels(): Readonly<Partial<Record<StandardGadgetId, number>>> {
    return this.profile.forgeLevels ?? ProgressionStore.EMPTY_FORGE_LEVELS;
  }

  /** Update and persist the player's display name (1..20 chars, control chars stripped). */
  public setDisplayName(name: string): PlayerProfile {
    this.reloadFromStorage();
    const cleaned = stripControlChars(name).trim().slice(0, 20);
    if (cleaned.length > 0) {
      this.profile.displayName = cleaned;
      this.saveProfile();
    }
    return cloneProfile(this.profile);
  }

  /** Select an unlocked species as the player's active critter. */
  public selectSpecies(species: SpeciesId): PlayerProfile {
    this.reloadFromStorage();
    if (
      isValidSpeciesId(species) &&
      this.profile.unlockedSpecies.includes(species)
    ) {
      this.profile.selectedSpecies = species;
      this.saveProfile();
    }
    return cloneProfile(this.profile);
  }

  /** Update and persist the player's team/collar accent color. */
  public selectColor(color: string): PlayerProfile {
    this.reloadFromStorage();
    const trimmed = color.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
      this.profile.selectedColor = trimmed;
      this.saveProfile();
    }
    return cloneProfile(this.profile);
  }

  /** Credit Siege Essence, career stats, XP, rank progression, and newly unlocked achievements after a match. */
  public awardMatchEssence(input: MatchRewardInput): {
    earned: number;
    bonusEssence: number;
    alloyEarned: number;
    newAlloyBalance: number;
    chestsEarned: WarChestTier[];
    xpEarned: number;
    newlyUnlockedAchievements: AchievementDefinition[];
    rankBefore: PlayerRankInfo;
    rankAfter: PlayerRankInfo;
    profile: PlayerProfile;
  } {
    this.reloadFromStorage();
    const earned = calculateEssenceReward(input);
    const rankBefore = getPlayerRank(this.profile.xp ?? 0);

    const kos = sanitizeNonNegativeInt(input.kos, 0);
    const pods = sanitizeNonNegativeInt(input.evoPodsCollected, 0);
    const damageDealt = sanitizeNonNegativeInt(input.damageDealt, 0);
    const perfectLaunches = sanitizeNonNegativeInt(input.perfectLaunches, 0);
    const barrelChains = sanitizeNonNegativeInt(input.barrelChains, 0);
    const ringOuts = sanitizeNonNegativeInt(input.ringOuts, 0);
    const longShots = sanitizeNonNegativeInt(input.longShots, 0);

    if (input.finished) {
      this.profile.matchesPlayed += 1;
    }
    if (input.won) {
      if (!input.finished) {
        this.profile.matchesPlayed += 1;
      }
      this.profile.wins = Math.min(
        this.profile.matchesPlayed,
        this.profile.wins + 1,
      );
    }

    const cs: CareerStats = this.profile.careerStats
      ? { ...this.profile.careerStats }
      : createDefaultCareerStats();
    cs.totalKos += kos;
    cs.totalDamage += damageDealt;
    cs.totalPods += pods;
    cs.perfectLaunches += perfectLaunches;
    cs.barrelChains += barrelChains;
    cs.ringOuts += ringOuts;
    cs.longShots += longShots;
    const turretBreaks = sanitizeNonNegativeInt(input.turretBreaks, 0);
    const bridgeDrops = sanitizeNonNegativeInt(input.bridgeDrops, 0);
    const towerDrops = sanitizeNonNegativeInt(input.towerDrops, 0);
    cs.turretBreaks = (cs.turretBreaks ?? 0) + turretBreaks;
    cs.bridgeDrops = (cs.bridgeDrops ?? 0) + bridgeDrops;
    cs.towerDrops = (cs.towerDrops ?? 0) + towerDrops;
    if (input.gauntletCleared) {
      cs.gauntletClears = (cs.gauntletClears ?? 0) + 1;
    }
    if (input.bossDefeated) {
      cs.bossDefeats = (cs.bossDefeats ?? 0) + 1;
    }
    if (input.dailyMedal === "gold") {
      cs.dailyGoldMedals = (cs.dailyGoldMedals ?? 0) + 1;
    }
    if (input.apexAchieved) {
      cs.apexCount += 1;
    }
    if (input.won) {
      cs.currentWinStreak += 1;
      if (cs.currentWinStreak > cs.bestWinStreak) {
        cs.bestWinStreak = cs.currentWinStreak;
      }
      if (input.isDailySiege) {
        cs.dailyWins += 1;
      }
    } else if (input.finished) {
      cs.currentWinStreak = 0;
    }
    this.profile.careerStats = cs;

    // Evaluate unlockable achievements
    const unlockedSet = new Set<string>(this.profile.achievements ?? []);
    const newlyUnlockedAchievements: AchievementDefinition[] = [];
    const checkUnlock = (id: AchievementId, condition: boolean): void => {
      if (!condition || unlockedSet.has(id)) return;
      const def = ACHIEVEMENT_MAP.get(id);
      if (!def) return;
      unlockedSet.add(id);
      newlyUnlockedAchievements.push(def);
    };

    checkUnlock("hat_trick", this.profile.wins >= 3);
    checkUnlock("veteran_sieger", this.profile.matchesPlayed >= 5);
    checkUnlock("ko_collector", cs.totalKos >= 10);
    checkUnlock("pod_scavenger", cs.totalPods >= 10);
    checkUnlock("win_streak_3", cs.bestWinStreak >= 3);
    checkUnlock("first_perfect", cs.perfectLaunches >= 1);
    checkUnlock("apex_predator", cs.apexCount >= 1);
    checkUnlock("chain_reaction", cs.barrelChains >= 1);
    checkUnlock("ring_out_artist", cs.ringOuts >= 1);
    checkUnlock("artillery_ace", cs.longShots >= 1);
    checkUnlock("daily_champion", cs.dailyWins >= 1);
    checkUnlock("heavy_hitter", cs.totalDamage >= 500);
    checkUnlock("gauntlet_clear", (cs.gauntletClears ?? 0) >= 1);
    checkUnlock("ironback_slayer", (cs.bossDefeats ?? 0) >= 1);
    checkUnlock("turret_breaker", (cs.turretBreaks ?? 0) >= 1);
    checkUnlock("bridge_drop", (cs.bridgeDrops ?? 0) >= 1);
    checkUnlock("tower_drop", (cs.towerDrops ?? 0) >= 1);
    checkUnlock("daily_gold", (cs.dailyGoldMedals ?? 0) >= 1);

    this.profile.achievements = Array.from(unlockedSet);

    let bonusEssence = 0;
    let achievementXp = 0;
    for (const ach of newlyUnlockedAchievements) {
      bonusEssence += ach.rewardEssence;
      achievementXp += ach.xpReward;
    }

    const baseXp =
      (input.finished ? 45 : 15) +
      kos * 25 +
      pods * 12 +
      (input.won ? 60 : 0) +
      Math.min(60, Math.floor(damageDealt / 12)) +
      perfectLaunches * 15 +
      barrelChains * 15 +
      ringOuts * 20 +
      longShots * 15;
    const xpEarned = baseXp + achievementXp;
    const prevCmdLevel = computeCommanderLevel(
      this.profile.xp ?? 0,
      this.getTotalCampaignStarsInternal(),
    ).level;
    this.profile.xp = (this.profile.xp ?? 0) + xpEarned;
    this.profile.essence += earned + bonusEssence;

    // Award Forge Alloy & Species Mastery XP from every match
    const alloyEarned =
      (input.finished ? 14 : 6) +
      kos * 10 +
      (input.won ? 20 : 0) +
      (input.bossDefeated ? 35 : 0);
    this.profile.alloy = (this.profile.alloy ?? 0) + alloyEarned;

    const sp = this.profile.selectedSpecies;
    const nextSpeciesXp = { ...(this.profile.speciesXp ?? {}) };
    nextSpeciesXp[sp] = (nextSpeciesXp[sp] ?? 0) + Math.round(xpEarned * 0.65);
    this.profile.speciesXp = nextSpeciesXp;

    // Grant Level-Up Milestone War Chests + Gauntlet Clear / Daily Gold bonus chests
    const nextCmdLevel = computeCommanderLevel(
      this.profile.xp,
      this.getTotalCampaignStarsInternal(),
    ).level;
    const chestsEarned: WarChestTier[] = [
      ...this.grantLevelUpChestsInternal(prevCmdLevel, nextCmdLevel),
    ];
    if (input.gauntletCleared) {
      const ch = this.profile.chests
        ? { ...this.profile.chests }
        : createDefaultChests();
      ch.silver = (ch.silver ?? 0) + 1;
      this.profile.chests = ch;
      chestsEarned.push("silver");
    } else if (input.dailyMedal === "gold") {
      const ch = this.profile.chests
        ? { ...this.profile.chests }
        : createDefaultChests();
      ch.bronze = (ch.bronze ?? 0) + 1;
      this.profile.chests = ch;
      chestsEarned.push("bronze");
    }

    // Advance active Bounty Contracts automatically
    this.advanceBountiesInternal({
      kos,
      damage: damageDealt,
      perfectLaunches,
      pods,
      ringOuts,
      collapses: bridgeDrops + towerDrops,
      barrelChains,
      won: input.won,
    });

    const rankAfter = getPlayerRank(this.profile.xp);
    this.saveProfile();
    return {
      earned,
      bonusEssence,
      alloyEarned,
      newAlloyBalance: this.profile.alloy,
      chestsEarned,
      xpEarned,
      newlyUnlockedAchievements,
      rankBefore,
      rankAfter,
      profile: cloneProfile(this.profile),
    };
  }

  /** Total earned Campaign Stars (`0..72`) across all 24 missions. */
  public getTotalCampaignStars(): number {
    this.reloadFromStorage();
    return this.getTotalCampaignStarsInternal();
  }

  /** Full Commander Level (`1..50`) & Talent Point progression info. */
  public getCommanderLevelInfo(): CommanderLevelInfo {
    this.reloadFromStorage();
    return computeCommanderLevel(
      this.profile.xp ?? 0,
      this.getTotalCampaignStarsInternal(),
    );
  }

  /** Available unspent Commander Talent Points. */
  public getAvailableTalentPoints(): number {
    this.reloadFromStorage();
    const info = computeCommanderLevel(
      this.profile.xp ?? 0,
      this.getTotalCampaignStarsInternal(),
    );
    return Math.max(
      0,
      info.totalTalentPointsEarned -
        countSpentTalentPoints(this.profile.talentRanks ?? {}),
    );
  }

  /** Current Species Mastery info (`Lv 1..10`) for a species. */
  public getSpeciesMastery(species: SpeciesId): SpeciesMasteryInfo {
    this.reloadFromStorage();
    return computeSpeciesMastery(species, this.profile.speciesXp?.[species] ?? 0);
  }

  /** Live capped PvE combat bonuses combining Talents, Relics, Forge, and Species Mastery. */
  public getCombatBonuses(): PlayerCombatBonuses {
    this.reloadFromStorage();
    return computePlayerCombatBonuses({
      selectedSpecies: this.profile.selectedSpecies,
      speciesXp: this.profile.speciesXp,
      talentRanks: this.profile.talentRanks,
      equippedRelics: this.profile.equippedRelics,
      forgeLevels: this.profile.forgeLevels,
    });
  }

  /** Persist the player's selected Campaign difficulty (`normal` / `veteran` / `mythic`). */
  public setCampaignDifficulty(difficulty: CampaignDifficulty): PlayerProfile {
    this.reloadFromStorage();
    const camp = cloneCampaignState(this.profile.campaign);
    camp.selectedDifficulty = difficulty;
    this.profile.campaign = camp;
    this.saveProfile();
    return cloneProfile(this.profile);
  }

  /**
   * Record a completed Story Campaign Mission: evaluates 0..3 Stars, awards first-clear or
   * repeat Essence, Forge Alloy, Commander XP, Species Mastery XP, War Chests, Guaranteed Relics,
   * Story Species Unlocks, Act Completion Bonus, and Level-Up Milestone Chests!
   */
  public recordCampaignMissionResult(
    missionId: string,
    difficulty: CampaignDifficulty,
    telemetry: CampaignMissionTelemetry,
  ): {
    ok: boolean;
    won: boolean;
    isFirstClear: boolean;
    isNewFastestClear: boolean;
    isNewBestStars: boolean;
    starsEarned: number;
    newStarsGained: number;
    objectivesMet: [boolean, boolean, boolean];
    essenceEarned: number;
    alloyEarned: number;
    xpEarned: number;
    chestsGranted: WarChestTier[];
    unlockedRelicId: string | null;
    unlockedSpeciesId: SpeciesId | null;
    actCompleted: number | null;
    levelBefore: number;
    levelAfter: number;
    speciesId: SpeciesId;
    speciesMasteryBefore: number;
    speciesMasteryAfter: number;
    profile: PlayerProfile;
  } {
    this.reloadFromStorage();
    const mission = getCampaignMission(missionId);
    const levelBefore = computeCommanderLevel(
      this.profile.xp ?? 0,
      this.getTotalCampaignStarsInternal(),
    ).level;
    const spBeforeId = this.profile.selectedSpecies;
    const speciesMasteryBefore = computeSpeciesMastery(
      spBeforeId,
      this.profile.speciesXp?.[spBeforeId] ?? 0,
    ).level;
    if (!mission) {
      return {
        ok: false,
        won: false,
        isFirstClear: false,
        isNewFastestClear: false,
        isNewBestStars: false,
        starsEarned: 0,
        newStarsGained: 0,
        objectivesMet: [false, false, false],
        essenceEarned: 0,
        alloyEarned: 0,
        xpEarned: 0,
        chestsGranted: [],
        unlockedRelicId: null,
        unlockedSpeciesId: null,
        actCompleted: null,
        levelBefore,
        levelAfter: levelBefore,
        speciesId: spBeforeId,
        speciesMasteryBefore,
        speciesMasteryAfter: speciesMasteryBefore,
        profile: cloneProfile(this.profile),
      };
    }

    const camp = cloneCampaignState(this.profile.campaign);
    camp.lastMissionId = mission.id;
    const prevRec = camp.completedMissions[mission.id];
    const isFirstClear = telemetry.won && !prevRec;
    const evalStars = evaluateCampaignMissionStars(mission, telemetry);
    const chestsGranted: WarChestTier[] = [];
    const chests = this.profile.chests
      ? { ...this.profile.chests }
      : createDefaultChests();

    if (!telemetry.won) {
      // Consolation XP & Alloy so even tough defeats move the player forward
      const consolationXp = 45;
      const consolationAlloy = 12;
      this.profile.xp = (this.profile.xp ?? 0) + consolationXp;
      this.profile.alloy = (this.profile.alloy ?? 0) + consolationAlloy;
      this.profile.campaign = camp;
      const levelAfter = computeCommanderLevel(
        this.profile.xp,
        this.getTotalCampaignStarsInternal(),
      ).level;
      this.saveProfile();
      return {
        ok: true,
        won: false,
        isFirstClear: false,
        isNewFastestClear: false,
        isNewBestStars: false,
        starsEarned: 0,
        newStarsGained: 0,
        objectivesMet: [false, false, false],
        essenceEarned: 0,
        alloyEarned: consolationAlloy,
        xpEarned: consolationXp,
        chestsGranted: [],
        unlockedRelicId: null,
        unlockedSpeciesId: null,
        actCompleted: null,
        levelBefore,
        levelAfter,
        speciesId: spBeforeId,
        speciesMasteryBefore,
        speciesMasteryAfter: speciesMasteryBefore,
        profile: cloneProfile(this.profile),
      };
    }

    const bonuses = computePlayerCombatBonuses({
      selectedSpecies: this.profile.selectedSpecies,
      speciesXp: this.profile.speciesXp,
      talentRanks: this.profile.talentRanks,
      equippedRelics: this.profile.equippedRelics,
      forgeLevels: this.profile.forgeLevels,
    });
    const payout = computeCampaignMissionPayout(
      mission,
      difficulty,
      isFirstClear,
      evalStars.stars,
      1 + bonuses.rewardGoldBonusPct,
    );

    const diffRank = (d: CampaignDifficulty): number =>
      d === "mythic" ? 3 : d === "veteran" ? 2 : 1;
    const prevStars = prevRec?.stars ?? 0;
    const bestStars = Math.max(prevStars, evalStars.stars);
    const newStarsGained = Math.max(0, bestStars - prevStars);
    const turnsNow = Math.max(1, telemetry.turnsElapsed);
    const isNewFastestClear = Boolean(prevRec && turnsNow < prevRec.bestTurns);
    const isNewBestStars = Boolean(prevRec && evalStars.stars > prevStars);
    const bestDiff =
      prevRec && diffRank(prevRec.bestDifficulty) > diffRank(difficulty)
        ? prevRec.bestDifficulty
        : difficulty;
    camp.completedMissions[mission.id] = {
      stars: bestStars,
      bestDifficulty: bestDiff,
      bestTurns: prevRec ? Math.min(prevRec.bestTurns, turnsNow) : turnsNow,
      clears: (prevRec?.clears ?? 0) + 1,
    };

    let essenceEarned = payout.essence;
    let alloyEarned = payout.alloy;
    const xpEarned = payout.xp;

    if (payout.chest) {
      chests[payout.chest] = (chests[payout.chest] ?? 0) + 1;
      chestsGranted.push(payout.chest);
    }

    // Story guaranteed Relic unlock (or Alloy salvage if already owned)
    let unlockedRelicId: string | null = null;
    if (payout.guaranteedRelicId && getRelicDefinition(payout.guaranteedRelicId)) {
      const owned = new Set(this.profile.unlockedRelics ?? []);
      if (!owned.has(payout.guaranteedRelicId)) {
        owned.add(payout.guaranteedRelicId);
        this.profile.unlockedRelics = Array.from(owned);
        unlockedRelicId = payout.guaranteedRelicId;
        // Auto-equip into open relic slot for instant power dopamine!
        const equipped = [...(this.profile.equippedRelics ?? [])];
        if (equipped.length < MAX_EQUIPPED_RELICS && !equipped.includes(unlockedRelicId)) {
          equipped.push(unlockedRelicId);
          this.profile.equippedRelics = equipped;
        }
      } else {
        alloyEarned += getRelicDefinition(payout.guaranteedRelicId)?.salvageAlloy ?? 40;
      }
    }

    // Story Rescue Species Unlock (e.g., Sable Hedgehog in 2.3, Titan Armadillo in 3.3)
    let unlockedSpeciesId: SpeciesId | null = null;
    if (
      payout.unlockSpecies &&
      !this.profile.unlockedSpecies.includes(payout.unlockSpecies)
    ) {
      this.profile.unlockedSpecies.push(payout.unlockSpecies);
      unlockedSpeciesId = payout.unlockSpecies;
    }

    // Check Act Completion Bonus (all 6 missions in Act completed)
    let actCompleted: number | null = null;
    const actMissions = getCampaignMissionsByAct(mission.act);
    if (
      !camp.claimedActs.includes(mission.act) &&
      actMissions.every((am) => Boolean(camp.completedMissions[am.id]))
    ) {
      camp.claimedActs.push(mission.act);
      actCompleted = mission.act;
      const actSpec = CAMPAIGN_ACTS.find((a) => a.act === mission.act);
      if (actSpec) {
        essenceEarned += actSpec.completionBonusEssence;
        alloyEarned += actSpec.completionBonusAlloy;
        chests[actSpec.completionChest] =
          (chests[actSpec.completionChest] ?? 0) + 1;
        chestsGranted.push(actSpec.completionChest);
      }
    }

    this.profile.campaign = camp;
    this.profile.essence += essenceEarned;
    this.profile.alloy = (this.profile.alloy ?? 0) + alloyEarned;
    this.profile.xp = (this.profile.xp ?? 0) + xpEarned;

    const sp = this.profile.selectedSpecies;
    const nextSpeciesXp = { ...(this.profile.speciesXp ?? {}) };
    nextSpeciesXp[sp] = (nextSpeciesXp[sp] ?? 0) + Math.round(xpEarned * 0.75);
    this.profile.speciesXp = nextSpeciesXp;
    const speciesMasteryAfter = computeSpeciesMastery(
      sp,
      nextSpeciesXp[sp] ?? 0,
    ).level;

    const levelAfter = computeCommanderLevel(
      this.profile.xp,
      this.getTotalCampaignStarsInternal(),
    ).level;
    this.profile.chests = chests;
    const lvChests = this.grantLevelUpChestsInternal(levelBefore, levelAfter);
    chestsGranted.push(...lvChests);

    this.saveProfile();
    return {
      ok: true,
      won: true,
      isFirstClear,
      isNewFastestClear,
      isNewBestStars,
      starsEarned: evalStars.stars,
      newStarsGained,
      objectivesMet: evalStars.objectivesMet,
      essenceEarned,
      alloyEarned,
      xpEarned,
      chestsGranted,
      unlockedRelicId,
      unlockedSpeciesId,
      actCompleted,
      levelBefore,
      levelAfter,
      speciesId: sp,
      speciesMasteryBefore,
      speciesMasteryAfter,
      profile: cloneProfile(this.profile),
    };
  }

  /** Invest 1 available Talent Point into a Commander Talent Tree node. */
  public investTalent(nodeId: TalentNodeId): {
    ok: boolean;
    reason?: string;
    profile: PlayerProfile;
  } {
    this.reloadFromStorage();
    const ranks = { ...(this.profile.talentRanks ?? {}) };
    const info = computeCommanderLevel(
      this.profile.xp ?? 0,
      this.getTotalCampaignStarsInternal(),
    );
    const available = Math.max(
      0,
      info.totalTalentPointsEarned - countSpentTalentPoints(ranks),
    );
    const check = canInvestTalent(nodeId, ranks, available);
    if (!check.ok) {
      return { ok: false, reason: check.reason, profile: cloneProfile(this.profile) };
    }
    ranks[nodeId] = (ranks[nodeId] ?? 0) + 1;
    this.profile.talentRanks = ranks;
    this.saveProfile();
    return { ok: true, profile: cloneProfile(this.profile) };
  }

  /** Free 1-click full Talent Tree respec refunding all spent Talent Points. */
  public respecTalents(): PlayerProfile {
    this.reloadFromStorage();
    this.profile.talentRanks = {};
    this.saveProfile();
    return cloneProfile(this.profile);
  }

  /** Upgrade a Standard Arsenal Gadget in the Siege Forge (Mk.I -> Mk.V). */
  public upgradeForgeGadget(gadgetId: StandardGadgetId): {
    ok: boolean;
    reason?: string;
    newTier: number;
    profile: PlayerProfile;
  } {
    this.reloadFromStorage();
    const levels = { ...(this.profile.forgeLevels ?? {}) };
    const currentTier = levels[gadgetId] ?? 1;
    const nextCost = getNextForgeUpgradeCost(currentTier);
    if (!nextCost) {
      return {
        ok: false,
        reason: "Already forged to Mk.V Masterwork!",
        newTier: currentTier,
        profile: cloneProfile(this.profile),
      };
    }
    const alloy = this.profile.alloy ?? 0;
    if (this.profile.essence < nextCost.essenceCost) {
      return {
        ok: false,
        reason: `Need ${nextCost.essenceCost} Siege Essence (${nextCost.essenceCost - this.profile.essence} short).`,
        newTier: currentTier,
        profile: cloneProfile(this.profile),
      };
    }
    if (alloy < nextCost.alloyCost) {
      return {
        ok: false,
        reason: `Need ${nextCost.alloyCost} Forge Alloy (${nextCost.alloyCost - alloy} short).`,
        newTier: currentTier,
        profile: cloneProfile(this.profile),
      };
    }
    this.profile.essence -= nextCost.essenceCost;
    this.profile.alloy = alloy - nextCost.alloyCost;
    levels[gadgetId] = nextCost.targetTier;
    this.profile.forgeLevels = levels;
    this.saveProfile();
    return {
      ok: true,
      newTier: nextCost.targetTier,
      profile: cloneProfile(this.profile),
    };
  }

  /** Award mid-match salvaged Forge Alloy from Campaign / Solo PvE Golden Supply Caches. */
  public addFieldForgeAlloy(amount: number): PlayerProfile {
    this.reloadFromStorage();
    const safeDelta = Number.isFinite(amount)
      ? Math.max(0, Math.min(250, Math.floor(amount)))
      : 0;
    if (safeDelta > 0) {
      this.profile.alloy = (this.profile.alloy ?? 0) + safeDelta;
      const stats = this.profile.careerStats ?? createDefaultCareerStats();
      stats.goldenCachesSalvaged = (stats.goldenCachesSalvaged ?? 0) + 1;
      this.profile.careerStats = stats;
      this.saveProfile();
    }
    return cloneProfile(this.profile);
  }

  /** Record personal-best Style Points & Combo Streak telemetry into CareerStats. */
  public recordCombatStylePersonalBest(
    stylePoints: number,
    comboStreak: number,
  ): { newBestStyle: boolean; newBestCombo: boolean } {
    const safePts = Number.isFinite(stylePoints) ? Math.max(0, Math.floor(stylePoints)) : 0;
    const safeCombo = Number.isFinite(comboStreak) ? Math.max(0, Math.floor(comboStreak)) : 0;
    const stats = this.profile.careerStats ?? createDefaultCareerStats();
    const prevBestStyle = stats.bestStylePoints ?? 0;
    const prevBestCombo = stats.bestComboStreak ?? 0;
    const newBestStyle = safePts > prevBestStyle && safePts >= 120;
    const newBestCombo = safeCombo > prevBestCombo && safeCombo >= 2;
    let changed = false;
    if (safePts > prevBestStyle) {
      stats.bestStylePoints = safePts;
      changed = true;
    }
    if (safeCombo > prevBestCombo) {
      stats.bestComboStreak = safeCombo;
      changed = true;
    }
    if (changed) {
      this.reloadFromStorage();
      const fresh = this.profile.careerStats ?? createDefaultCareerStats();
      fresh.bestStylePoints = Math.max(fresh.bestStylePoints ?? 0, safePts);
      fresh.bestComboStreak = Math.max(fresh.bestComboStreak ?? 0, safeCombo);
      this.profile.careerStats = fresh;
      this.saveProfile();
    }
    return { newBestStyle, newBestCombo };
  }

  /** Equip or unequip an owned Archipelago Relic (up to 3 active slots). */
  public toggleEquipRelic(relicId: string): {
    ok: boolean;
    equipped: boolean;
    reason?: string;
    profile: PlayerProfile;
  } {
    this.reloadFromStorage();
    const owned = this.profile.unlockedRelics ?? [];
    if (!owned.includes(relicId)) {
      return {
        ok: false,
        equipped: false,
        reason: "Relic not yet discovered.",
        profile: cloneProfile(this.profile),
      };
    }
    const equipped = [...(this.profile.equippedRelics ?? [])];
    const idx = equipped.indexOf(relicId);
    if (idx >= 0) {
      equipped.splice(idx, 1);
      this.profile.equippedRelics = equipped;
      this.saveProfile();
      return { ok: true, equipped: false, profile: cloneProfile(this.profile) };
    }
    if (equipped.length >= MAX_EQUIPPED_RELICS) {
      return {
        ok: false,
        equipped: false,
        reason: `All ${MAX_EQUIPPED_RELICS} Relic slots are full — unequip one first.`,
        profile: cloneProfile(this.profile),
      };
    }
    equipped.push(relicId);
    this.profile.equippedRelics = equipped;
    this.saveProfile();
    return { ok: true, equipped: true, profile: cloneProfile(this.profile) };
  }

  /** Automatically equip up to 3 strongest owned Relics, preferring Guild Set Synergies. */
  public autoEquipBestRelics(): {
    ok: boolean;
    equippedIds: string[];
    reason?: string;
    profile: PlayerProfile;
  } {
    this.reloadFromStorage();
    const owned = [...(this.profile.unlockedRelics ?? [])];
    if (owned.length === 0) {
      return {
        ok: false,
        equippedIds: [],
        reason: "Open War Chests or clear Campaign Missions to discover Relics first!",
        profile: cloneProfile(this.profile),
      };
    }
    const rarityScore: Readonly<Record<string, number>> = {
      legendary: 40,
      epic: 30,
      rare: 20,
      common: 10,
    };
    const scored = owned
      .map((id) => {
        const def = getRelicDefinition(id);
        return {
          id,
          def,
          score: def ? (rarityScore[def.rarity] ?? 10) : 0,
        };
      })
      .filter((item) => item.def !== null)
      .sort((a, b) => b.score - a.score);

    const bestIds: string[] = [];
    if (scored.length <= MAX_EQUIPPED_RELICS) {
      for (const s of scored) bestIds.push(s.id);
    } else {
      // Evaluate top 10 owned relics (C(10,3)=120 combos max) to maximize rarity + active Guild Set Synergy!
      const pool = scored.slice(0, 10);
      let bestTotal = -1;
      for (let i = 0; i < pool.length; i++) {
        for (let j = i + 1; j < pool.length; j++) {
          for (let k = j + 1; k < pool.length; k++) {
            const a = pool[i];
            const b = pool[j];
            const c = pool[k];
            if (!a || !b || !c) continue;
            const combo = [a.id, b.id, c.id];
            const synCount = resolveActiveRelicSynergies(combo).length;
            const total = a.score + b.score + c.score + synCount * 14;
            if (total > bestTotal) {
              bestTotal = total;
              bestIds.length = 0;
              bestIds.push(a.id, b.id, c.id);
            }
          }
        }
      }
    }
    this.profile.equippedRelics = bestIds;
    this.saveProfile();
    return {
      ok: true,
      equippedIds: bestIds,
      profile: cloneProfile(this.profile),
    };
  }

  /** Open 1 owned War Chest (Bronze/Silver/Gold/Mythic) with Soft+Hard Pity and 3-card reveal. */
  public openWarChest(
    tier: WarChestTier,
    seedOverride?: number,
  ): {
    ok: boolean;
    reason?: string;
    result?: WarChestRollResult;
    profile: PlayerProfile;
  } {
    this.reloadFromStorage();
    const chests = this.profile.chests
      ? { ...this.profile.chests }
      : createDefaultChests();
    if ((chests[tier] ?? 0) <= 0) {
      return {
        ok: false,
        reason: `No ${tier} War Chests available.`,
        profile: cloneProfile(this.profile),
      };
    }
    chests[tier] -= 1;
    const seed =
      seedOverride ??
      ((Date.now() ^ (this.profile.essence * 31) ^ ((this.profile.xp ?? 0) * 17)) >>> 0);
    const rng = createSeededRng(seed || 9001);
    const roll = rollWarChestRewards(
      tier,
      this.profile.unlockedRelics ?? [],
      this.profile.pityState ?? { epicMisses: 0, legendaryMisses: 0 },
      rng,
    );
    this.profile.chests = chests;
    this.profile.essence += roll.totalEssence;
    this.profile.alloy = (this.profile.alloy ?? 0) + roll.totalAlloy;
    this.profile.pityState = roll.nextPity;
    if (roll.unlockedRelicId) {
      const owned = new Set(this.profile.unlockedRelics ?? []);
      owned.add(roll.unlockedRelicId);
      this.profile.unlockedRelics = Array.from(owned);
      const equipped = [...(this.profile.equippedRelics ?? [])];
      if (
        equipped.length < MAX_EQUIPPED_RELICS &&
        !equipped.includes(roll.unlockedRelicId)
      ) {
        equipped.push(roll.unlockedRelicId);
        this.profile.equippedRelics = equipped;
      }
    }
    this.saveProfile();
    return {
      ok: true,
      result: roll,
      profile: cloneProfile(this.profile),
    };
  }

  /** Claim a completed Bounty Contract and automatically refresh batch when all 3 are claimed. */
  public claimBounty(bountyId: string): {
    ok: boolean;
    reason?: string;
    rewardEssence: number;
    rewardAlloy: number;
    rewardXp: number;
    rewardChest: WarChestTier | null;
    profile: PlayerProfile;
  } {
    this.reloadFromStorage();
    const bounties = (this.profile.bounties ?? []).map((b) => ({ ...b }));
    const target = bounties.find((b) => b.id === bountyId);
    const def = getBountyDefinition(bountyId);
    if (!target || !def) {
      return {
        ok: false,
        reason: "Bounty contract not found.",
        rewardEssence: 0,
        rewardAlloy: 0,
        rewardXp: 0,
        rewardChest: null,
        profile: cloneProfile(this.profile),
      };
    }
    if (target.claimed) {
      return {
        ok: false,
        reason: "Bounty already claimed.",
        rewardEssence: 0,
        rewardAlloy: 0,
        rewardXp: 0,
        rewardChest: null,
        profile: cloneProfile(this.profile),
      };
    }
    if (target.progress < def.target) {
      return {
        ok: false,
        reason: `Progress ${target.progress}/${def.target} — not complete yet.`,
        rewardEssence: 0,
        rewardAlloy: 0,
        rewardXp: 0,
        rewardChest: null,
        profile: cloneProfile(this.profile),
      };
    }

    const updated = bounties.map((b) =>
      b.id === bountyId ? { ...b, claimed: true } : b,
    );
    const prevLv = computeCommanderLevel(
      this.profile.xp ?? 0,
      this.getTotalCampaignStarsInternal(),
    ).level;
    this.profile.essence += def.rewardEssence;
    this.profile.alloy = (this.profile.alloy ?? 0) + def.rewardAlloy;
    this.profile.xp = (this.profile.xp ?? 0) + def.rewardXp;
    const chests = this.profile.chests
      ? { ...this.profile.chests }
      : createDefaultChests();
    if (def.rewardChest) {
      chests[def.rewardChest] = (chests[def.rewardChest] ?? 0) + 1;
    }
    this.profile.chests = chests;
    const nextLv = computeCommanderLevel(
      this.profile.xp,
      this.getTotalCampaignStarsInternal(),
    ).level;
    this.grantLevelUpChestsInternal(prevLv, nextLv);

    if (updated.every((b) => b.claimed)) {
      const nextRot = (this.profile.bountyRotation ?? 0) + 1;
      this.profile.bountyRotation = nextRot;
      this.profile.bounties = generateBountyBatch(nextRot);
    } else {
      this.profile.bounties = updated;
    }
    this.saveProfile();
    return {
      ok: true,
      rewardEssence: def.rewardEssence,
      rewardAlloy: def.rewardAlloy,
      rewardXp: def.rewardXp,
      rewardChest: def.rewardChest ?? null,
      profile: cloneProfile(this.profile),
    };
  }

  /** Rotate unclaimed 0-progress Bounties to fresh contracts while preserving in-progress work. */
  public rerollOpenBounties(): {
    ok: boolean;
    rerolledCount: number;
    reason?: string;
    profile: PlayerProfile;
  } {
    this.reloadFromStorage();
    const cur = (this.profile.bounties ?? []).map((b) => ({ ...b }));
    const openIndices: number[] = [];
    for (let i = 0; i < cur.length; i++) {
      const b = cur[i];
      if (b && !b.claimed && b.progress <= 0) {
        openIndices.push(i);
      }
    }
    if (openIndices.length === 0) {
      return {
        ok: false,
        rerolledCount: 0,
        reason: "No 0-progress bounties to refresh — finish or claim active ones first!",
        profile: cloneProfile(this.profile),
      };
    }
    const nextRot = (this.profile.bountyRotation ?? 0) + 1;
    const candidates = generateBountyBatch(nextRot);
    const usedIds = new Set(
      cur
        .filter((_, idx) => !openIndices.includes(idx))
        .map((b) => b.id),
    );
    let candIdx = 0;
    let rerolledCount = 0;
    for (const slotIdx of openIndices) {
      let chosen = candidates[candIdx % candidates.length];
      let guard = 0;
      while (chosen && usedIds.has(chosen.id) && guard < 12) {
        candIdx += 1;
        guard += 1;
        const altBatch = generateBountyBatch(nextRot + guard);
        chosen = altBatch[candIdx % altBatch.length];
      }
      if (chosen) {
        cur[slotIdx] = { id: chosen.id, progress: 0, claimed: false };
        usedIds.add(chosen.id);
        rerolledCount += 1;
      }
      candIdx += 1;
    }
    this.profile.bountyRotation = nextRot;
    this.profile.bounties = cur;
    this.saveProfile();
    return {
      ok: true,
      rerolledCount,
      profile: cloneProfile(this.profile),
    };
  }

  /**
   * Atomically claim every ready reward across Today's Quartermaster Supply Drop,
   * completed Bounty Contracts, and unlocked Campaign Star Milestones in one burst.
   */
  public claimAllReadyRewards(todayIso?: string): {
    ok: boolean;
    claimedCount: number;
    totalEssence: number;
    totalAlloy: number;
    totalXp: number;
    chestsGranted: WarChestTier[];
    profile: PlayerProfile;
  } {
    let claimedCount = 0;
    let totalEssence = 0;
    let totalAlloy = 0;
    let totalXp = 0;
    const chestsGranted: WarChestTier[] = [];

    if (this.canClaimDailySupply(todayIso)) {
      const daily = this.claimDailySupply(todayIso);
      if (daily.ok) {
        claimedCount += 1;
        totalEssence += daily.essenceEarned;
        totalAlloy += daily.alloyEarned;
        if (daily.rewardChest) chestsGranted.push(daily.rewardChest);
      }
    }

    const readyBountyIds = (this.getProfile().bounties ?? [])
      .filter((b) => {
        const def = getBountyDefinition(b.id);
        return def !== null && !b.claimed && b.progress >= def.target;
      })
      .map((b) => b.id);
    for (const bid of readyBountyIds) {
      const bRes = this.claimBounty(bid);
      if (bRes.ok) {
        claimedCount += 1;
        totalEssence += bRes.rewardEssence;
        totalAlloy += bRes.rewardAlloy;
        totalXp += bRes.rewardXp;
        if (bRes.rewardChest) chestsGranted.push(bRes.rewardChest);
      }
    }

    const totalStars = this.getTotalCampaignStars();
    const claimedMs = new Set(
      this.getProfile().campaign?.claimedStarMilestones ?? [],
    );
    for (const ms of CAMPAIGN_STAR_MILESTONES) {
      if (totalStars >= ms.starsRequired && !claimedMs.has(ms.starsRequired)) {
        const mRes = this.claimStarMilestone(ms.starsRequired);
        if (mRes.ok) {
          claimedCount += 1;
          totalEssence += ms.rewardEssence;
          totalAlloy += ms.rewardAlloy;
          if (mRes.rewardChest) chestsGranted.push(mRes.rewardChest);
        }
      }
    }

    return {
      ok: claimedCount > 0,
      claimedCount,
      totalEssence,
      totalAlloy,
      totalXp,
      chestsGranted,
      profile: this.getProfile(),
    };
  }

  /** Claim a 72-Star Campaign Milestone tier (6 / 15 / 30 / 48 / 60 / 72 Stars). */
  public claimStarMilestone(starsRequired: number): {
    ok: boolean;
    reason?: string;
    rewardChest: WarChestTier | null;
    profile: PlayerProfile;
  } {
    this.reloadFromStorage();
    const milestone = getCampaignStarMilestone(starsRequired);
    if (!milestone) {
      return {
        ok: false,
        reason: "Unknown campaign star milestone.",
        rewardChest: null,
        profile: cloneProfile(this.profile),
      };
    }
    const totalStars = this.getTotalCampaignStarsInternal();
    if (totalStars < milestone.starsRequired) {
      return {
        ok: false,
        reason: `Earn ${milestone.starsRequired - totalStars} more Campaign Stars to unlock.`,
        rewardChest: null,
        profile: cloneProfile(this.profile),
      };
    }
    const camp = cloneCampaignState(this.profile.campaign);
    const claimed = new Set(camp.claimedStarMilestones ?? []);
    if (claimed.has(milestone.starsRequired)) {
      return {
        ok: false,
        reason: "Milestone already claimed.",
        rewardChest: null,
        profile: cloneProfile(this.profile),
      };
    }
    claimed.add(milestone.starsRequired);
    camp.claimedStarMilestones = Array.from(claimed);
    this.profile.campaign = camp;
    this.profile.essence += milestone.rewardEssence;
    this.profile.alloy = (this.profile.alloy ?? 0) + milestone.rewardAlloy;
    const chests = this.profile.chests
      ? { ...this.profile.chests }
      : createDefaultChests();
    chests[milestone.rewardChest] = (chests[milestone.rewardChest] ?? 0) + 1;
    this.profile.chests = chests;
    if (milestone.bonusRelicId && getRelicDefinition(milestone.bonusRelicId)) {
      const owned = new Set(this.profile.unlockedRelics ?? []);
      owned.add(milestone.bonusRelicId);
      this.profile.unlockedRelics = Array.from(owned);
    }
    this.saveProfile();
    return {
      ok: true,
      rewardChest: milestone.rewardChest,
      profile: cloneProfile(this.profile),
    };
  }

  /** Return UTC YYYY-MM-DD key for offline-safe Daily Quartermaster Supply Drops. */
  public static getTodayUtcKey(nowDate: Date = new Date()): string {
    return nowDate.toISOString().slice(0, 10);
  }

  /** Return true when today's 7-Day Quartermaster Supply Drop has not been claimed yet. */
  public canClaimDailySupply(todayUtc = ProgressionStore.getTodayUtcKey()): boolean {
    const last = this.profile.dailySupply?.lastClaimDate ?? "";
    return last !== todayUtc;
  }

  /** Claim today's escalating 7-Day Quartermaster Supply Drop (Essence, Alloy, and Milestone Chests). */
  public claimDailySupply(todayUtc = ProgressionStore.getTodayUtcKey()): {
    ok: boolean;
    reason?: string;
    day: number;
    essenceEarned: number;
    alloyEarned: number;
    rewardChest: WarChestTier | null;
    profile: PlayerProfile;
  } {
    this.reloadFromStorage();
    const cur = this.profile.dailySupply ?? { lastClaimDate: "", streakDay: 0 };
    if (cur.lastClaimDate === todayUtc) {
      return {
        ok: false,
        reason: "Today's Quartermaster Supply Drop was already claimed. Check back tomorrow!",
        day: cur.streakDay,
        essenceEarned: 0,
        alloyEarned: 0,
        rewardChest: null,
        profile: cloneProfile(this.profile),
      };
    }
    const nextDay = (cur.streakDay % 7) + 1;
    const reward = getDailySupplyReward(nextDay);
    this.profile.essence += reward.essence;
    this.profile.alloy = (this.profile.alloy ?? 0) + reward.alloy;
    const chests = this.profile.chests
      ? { ...this.profile.chests }
      : createDefaultChests();
    if (reward.chest) {
      chests[reward.chest] = (chests[reward.chest] ?? 0) + 1;
    }
    this.profile.chests = chests;
    this.profile.dailySupply = {
      lastClaimDate: todayUtc,
      streakDay: nextDay,
    };
    this.saveProfile();
    return {
      ok: true,
      day: nextDay,
      essenceEarned: reward.essence,
      alloyEarned: reward.alloy,
      rewardChest: reward.chest ?? null,
      profile: cloneProfile(this.profile),
    };
  }

  private getTotalCampaignStarsInternal(): number {
    const camp = this.profile.campaign;
    if (!camp) return 0;
    let sum = 0;
    for (const m of CAMPAIGN_MISSIONS) {
      const rec = camp.completedMissions[m.id];
      if (rec) sum += Math.min(3, Math.max(0, rec.stars));
    }
    return sum;
  }

  private grantLevelUpChestsInternal(
    levelBefore: number,
    levelAfter: number,
  ): WarChestTier[] {
    if (levelAfter <= levelBefore) return [];
    const chests = this.profile.chests
      ? { ...this.profile.chests }
      : createDefaultChests();
    const granted: WarChestTier[] = [];
    for (let lv = levelBefore + 1; lv <= levelAfter; lv++) {
      const c = getLevelUpMilestoneChest(lv);
      if (c) {
        chests[c] = (chests[c] ?? 0) + 1;
        granted.push(c);
      }
    }
    this.profile.chests = chests;
    return granted;
  }

  private advanceBountiesInternal(delta: {
    kos: number;
    damage: number;
    perfectLaunches: number;
    pods: number;
    ringOuts: number;
    collapses: number;
    barrelChains: number;
    won: boolean;
  }): void {
    const current = this.profile.bounties ?? generateBountyBatch(this.profile.bountyRotation ?? 0);
    this.profile.bounties = current.map((b) => {
      if (b.claimed) return b;
      const def = getBountyDefinition(b.id);
      if (!def) return b;
      let inc = 0;
      switch (def.metric) {
        case "kos":
          inc = delta.kos;
          break;
        case "damage":
          inc = delta.damage;
          break;
        case "perfect_launches":
          inc = delta.perfectLaunches;
          break;
        case "pods":
          inc = delta.pods;
          break;
        case "ring_outs":
          inc = delta.ringOuts;
          break;
        case "bridge_or_tower_drops":
          inc = delta.collapses;
          break;
        case "barrel_chains":
          inc = delta.barrelChains;
          break;
        case "matches_won":
          inc = delta.won ? 1 : 0;
          break;
      }
      if (inc <= 0) return b;
      return {
        ...b,
        progress: Math.min(def.target, b.progress + inc),
      };
    });
  }

  /** Unlock a locked species using Siege Essence if affordable. */
  public purchaseSpecies(species: SpeciesId): {
    ok: boolean;
    reason?: string;
    profile: PlayerProfile;
  } {
    this.reloadFromStorage();
    if (!isValidSpeciesId(species)) {
      return {
        ok: false,
        reason: "Unknown species.",
        profile: cloneProfile(this.profile),
      };
    }
    if (this.profile.unlockedSpecies.includes(species)) {
      return {
        ok: false,
        reason: `${SPECIES_CATALOG[species].name} is already unlocked.`,
        profile: cloneProfile(this.profile),
      };
    }

    const cost = SPECIES_CATALOG[species].unlockCost;
    if (this.profile.essence < cost) {
      return {
        ok: false,
        reason: `Need ${cost} Essence to unlock ${SPECIES_CATALOG[species].name}.`,
        profile: cloneProfile(this.profile),
      };
    }

    this.profile.essence -= cost;
    this.profile.unlockedSpecies.push(species);
    this.saveProfile();

    return {
      ok: true,
      profile: cloneProfile(this.profile),
    };
  }

  /** Unlock a bonus lobby gadget using Siege Essence if affordable. */
  public purchaseBonusGadget(gadget: GadgetId): {
    ok: boolean;
    reason?: string;
    profile: PlayerProfile;
  } {
    this.reloadFromStorage();
    if (!isValidBonusGadgetId(gadget)) {
      return {
        ok: false,
        reason: "Gadget is not a purchasable bonus lobby gadget.",
        profile: cloneProfile(this.profile),
      };
    }
    if (this.profile.unlockedBonusGadgets.includes(gadget)) {
      return {
        ok: false,
        reason: `${GADGET_CATALOG[gadget].name} is already unlocked.`,
        profile: cloneProfile(this.profile),
      };
    }

    const cost = GADGET_CATALOG[gadget].unlockCost;
    if (this.profile.essence < cost) {
      return {
        ok: false,
        reason: `Need ${cost} Essence to unlock ${GADGET_CATALOG[gadget].name}.`,
        profile: cloneProfile(this.profile),
      };
    }

    this.profile.essence -= cost;
    this.profile.unlockedBonusGadgets.push(gadget);
    this.saveProfile();

    return {
      ok: true,
      profile: cloneProfile(this.profile),
    };
  }

  /** Unlock a cosmetic critter collar accent using Siege Essence and automatically equip its color. */
  public purchaseCosmetic(cosmeticId: string): {
    ok: boolean;
    reason?: string;
    profile: PlayerProfile;
  } {
    this.reloadFromStorage();
    const def = COSMETIC_ACCENT_MAP.get(cosmeticId);
    if (!def) {
      return {
        ok: false,
        reason: "Unknown cosmetic accent.",
        profile: cloneProfile(this.profile),
      };
    }
    if (this.profile.unlockedCosmetics.includes(cosmeticId)) {
      return {
        ok: false,
        reason: `${def.name} is already unlocked.`,
        profile: cloneProfile(this.profile),
      };
    }
    if (this.profile.essence < def.cost) {
      return {
        ok: false,
        reason: `Need ${def.cost} Essence to unlock ${def.name}.`,
        profile: cloneProfile(this.profile),
      };
    }

    this.profile.essence -= def.cost;
    this.profile.unlockedCosmetics.push(cosmeticId);
    this.profile.selectedColor = def.hex;
    this.saveProfile();

    return {
      ok: true,
      profile: cloneProfile(this.profile),
    };
  }

  private readProfileFromStorage(requireSigned: boolean): LoadProfileResult {
    try {
      const raw = this.storage.getItem(PROFILE_STORAGE_KEY);
      return parseStoredProfileWithMeta(raw, requireSigned);
    } catch {
      return {
        profile: createDefaultProfile(),
        corruptDetected: false,
        wasLegacyUnsigned: false,
        wasSigned: false,
      };
    }
  }

  /** Export a tamper-signed CS1.* backup code for transferring progress across devices. */
  public exportTransferCode(): string {
    return exportProfileTransferCode(this.profile);
  }

  /** Import and verify a CS1.* transfer code, persisting the restored profile on success. */
  public importTransferCode(code: string): {
    ok: boolean;
    reason?: string;
    profile: PlayerProfile;
  } {
    const record = decodeProfileTransferCode(code);
    if (!record) {
      return {
        ok: false,
        reason: "Invalid or tampered transfer code.",
        profile: cloneProfile(this.profile),
      };
    }
    this.profile = sanitizeProfileRecord(record);
    this.corruptLoadDetected = false;
    this.saveProfile();
    return {
      ok: true,
      profile: cloneProfile(this.profile),
    };
  }

  private saveProfile(): void {
    try {
      if (this.corruptLoadDetected) {
        const raw = this.storage.getItem(PROFILE_STORAGE_KEY);
        if (raw) {
          try {
            this.storage.setItem(PROFILE_CORRUPT_BACKUP_KEY, raw);
          } catch {
            // Best-effort corrupt backup
          }
        }
        this.corruptLoadDetected = false;
      }
      this.storage.setItem(
        PROFILE_STORAGE_KEY,
        serializeSignedProfile(this.profile),
      );
      this.storageWritable = true;
      this.requireSignedStorage = true;
    } catch {
      // Keep in-memory profile authoritative when quota or private storage blocks writes
      this.storageWritable = false;
    }
  }
}
