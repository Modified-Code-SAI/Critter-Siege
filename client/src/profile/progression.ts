import {
  decodeProfileTransferCode,
  exportProfileTransferCode,
  serializeSignedProfile,
  unwrapStoredProfileRecord,
} from "./profileIntegrity.js";
import {
  GADGET_CATALOG,
  SPECIES_CATALOG,
  SPECIES_IDS,
  type GadgetId,
  type SpeciesId,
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

/** Persistent browser-local player profile and Siege Essence unlocks. */
export interface PlayerProfile {
  displayName: string;
  essence: number;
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

function createDefaultProfile(): PlayerProfile {
  return {
    displayName: DEFAULT_DISPLAY_NAME,
    essence: 0,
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
  };
}

function cloneProfile(profile: PlayerProfile): PlayerProfile {
  return {
    displayName: profile.displayName,
    essence: profile.essence,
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
  };

  return {
    displayName,
    essence,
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
    this.profile.xp = (this.profile.xp ?? 0) + xpEarned;
    this.profile.essence += earned + bonusEssence;

    const rankAfter = getPlayerRank(this.profile.xp);
    this.saveProfile();
    return {
      earned,
      bonusEssence,
      xpEarned,
      newlyUnlockedAchievements,
      rankBefore,
      rankAfter,
      profile: cloneProfile(this.profile),
    };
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
