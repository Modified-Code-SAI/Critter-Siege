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

/** Unlockable Siege Essence cosmetic collar & aura accent definition. */
export interface CosmeticAccentDefinition {
  id: string;
  name: string;
  hex: string;
  cost: number;
  description: string;
}

/** Catalog of Siege Essence cosmetic collar & aura accents. */
export const COSMETIC_ACCENT_CATALOG: readonly CosmeticAccentDefinition[] = [
  {
    id: "neon_cyan",
    name: "Glacier Glow",
    hex: "#22d3ee",
    cost: 40,
    description: "Luminous arctic teal collar & aura accent.",
  },
  {
    id: "solar_gold",
    name: "Solar Crown",
    hex: "#facc15",
    cost: 60,
    description: "Radiant golden-hour champion trim.",
  },
  {
    id: "void_magenta",
    name: "Nebula Pulse",
    hex: "#ec4899",
    cost: 80,
    description: "Electric magenta apex energy accent.",
  },
  {
    id: "emerald_aura",
    name: "Emerald Sovereign",
    hex: "#10b981",
    cost: 100,
    description: "Vibrant forest-gemstone prestige glow.",
  },
];

const COSMETIC_ACCENT_MAP: ReadonlyMap<string, CosmeticAccentDefinition> =
  new Map(COSMETIC_ACCENT_CATALOG.map((def) => [def.id, def]));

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
}

/** Match performance stats used to compute Siege Essence rewards. */
export interface MatchRewardInput {
  finished: boolean;
  kos: number;
  evoPodsCollected: number;
  won: boolean;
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
  return finishBonus + koBonus + podBonus + winBonus;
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

  /** Credit Siege Essence and match stats after a match. */
  public awardMatchEssence(input: MatchRewardInput): {
    earned: number;
    profile: PlayerProfile;
  } {
    this.reloadFromStorage();
    const earned = calculateEssenceReward(input);
    this.profile.essence += earned;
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
    this.saveProfile();
    return {
      earned,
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
