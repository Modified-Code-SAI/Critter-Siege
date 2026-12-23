import {
  PLAYER_COLOR_PALETTE,
  SPECIES_IDS,
  THEME_IDS,
  createSeededRng,
  type GadgetId,
  type MatchConfig,
  type SpeciesId,
  type ThemeId,
  type Vec3,
} from "@critter/shared";

export type DailyPuzzleMedal = "gold" | "silver" | "bronze" | "none";

export interface DailyPuzzleResult {
  medal: DailyPuzzleMedal;
  essenceBonus: number;
}

export interface DailySiegePuzzleSpec {
  dateKey: string;
  seed: number;
  title: string;
  playerSpecies: SpeciesId;
  theme: ThemeId;
  fixedWind?: Vec3;
  puzzleLoadout?: GadgetId[];
  turnParGold?: number;
  turnParSilver?: number;
  turnParBronze?: number;
  matchConfig: MatchConfig;
}

const PUZZLE_ADJECTIVES = [
  "Gale-Force",
  "Crosswind",
  "Bramble",
  "Tidal",
  "Ricochet",
  "Subterranean",
  "Overdrive",
] as const;

const PUZZLE_NOUNS = [
  "Bastion",
  "Barrel Chain",
  "Crater Bowl",
  "Ridge Siege",
  "Grapple Gambit",
  "Floodgate",
  "Apex Duel",
] as const;

const PUZZLE_LOADOUT_KITS: ReadonlyArray<readonly GadgetId[]> = [
  ["gale_mortar", "vine_grapple", "burrow_bore", "spore_burst"],
  ["gale_mortar", "quake_club", "vine_grapple", "seeker_firefly"],
  ["gale_mortar", "quake_club", "burrow_bore", "mend_brew"],
  ["gale_mortar", "vine_grapple", "spore_burst", "seeker_firefly"],
];

function hashUtcDateKey(dateKey: string): number {
  let h = 2166136261;
  for (let i = 0; i < dateKey.length; i++) {
    h ^= dateKey.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pickFrom<T>(arr: readonly T[], rng: () => number, fallback: T): T {
  if (arr.length === 0) {
    return fallback;
  }
  const idx = Math.floor(rng() * arr.length) % arr.length;
  return arr[idx] ?? fallback;
}

/**
 * Evaluate Turn-Par medal and Siege Essence payout for a completed Daily Siege Puzzle.
 */
export function evaluateDailyPuzzleMedal(
  won: boolean,
  turnsTaken: number,
  spec: Pick<
    DailySiegePuzzleSpec,
    "turnParGold" | "turnParSilver" | "turnParBronze"
  >,
): DailyPuzzleResult {
  if (!won || !Number.isFinite(turnsTaken) || turnsTaken <= 0) {
    return { medal: "none", essenceBonus: 0 };
  }
  const parGold = spec.turnParGold ?? 3;
  const parSilver = spec.turnParSilver ?? 5;
  const parBronze = spec.turnParBronze ?? 7;
  if (turnsTaken <= parGold) {
    return { medal: "gold", essenceBonus: 45 };
  }
  if (turnsTaken <= parSilver) {
    return { medal: "silver", essenceBonus: 25 };
  }
  if (turnsTaken <= parBronze) {
    return { medal: "bronze", essenceBonus: 12 };
  }
  return { medal: "bronze", essenceBonus: 8 };
}

/**
 * Generates a deterministic daily artillery puzzle configuration for a UTC YYYY-MM-DD key
 * using `@critter/shared`'s Mulberry32 PRNG, with fixed crosswind, curated puzzle kit,
 * and Gold/Silver/Bronze Turn-Par thresholds requiring zero backend compute.
 */
export function buildDailySiegePuzzle(
  utcDateKey = new Date().toISOString().slice(0, 10),
  playerName = "Challenger",
): DailySiegePuzzleSpec {
  const seed = hashUtcDateKey(`critter-siege-daily:${utcDateKey}`);
  const rng = createSeededRng(seed);

  const speciesPool: SpeciesId[] = [...SPECIES_IDS];
  const takeUniqueSpecies = (fallback: SpeciesId): SpeciesId => {
    if (speciesPool.length === 0) {
      return fallback;
    }
    const idx = Math.floor(rng() * speciesPool.length) % speciesPool.length;
    const picked = speciesPool[idx] ?? fallback;
    speciesPool.splice(idx, 1);
    return picked;
  };
  const playerSpecies = takeUniqueSpecies("mole");
  const bot1Species = takeUniqueSpecies("badger");
  const bot2Species = takeUniqueSpecies("hedgehog");
  const theme = pickFrom(THEME_IDS, rng, "emerald_spire");
  const adj = pickFrom(PUZZLE_ADJECTIVES, rng, "Crosswind");
  const noun = pickFrom(PUZZLE_NOUNS, rng, "Bastion");
  const title = `${adj} ${noun}`;

  const windAngle = rng() * Math.PI * 2;
  const windMag = Number((1.4 + rng() * 1.4).toFixed(2));
  const fixedWind: Vec3 = {
    x: Number((Math.cos(windAngle) * windMag).toFixed(3)),
    y: 0,
    z: Number((Math.sin(windAngle) * windMag).toFixed(3)),
  };
  const defaultKit: readonly GadgetId[] = [
    "gale_mortar",
    "vine_grapple",
    "burrow_bore",
    "spore_burst",
  ];
  const kitTemplate = pickFrom(
    PUZZLE_LOADOUT_KITS,
    rng,
    PUZZLE_LOADOUT_KITS[0] ?? defaultKit,
  );
  const puzzleLoadout: GadgetId[] = [...kitTemplate];
  const turnParGold = 3;
  const turnParSilver = 5;
  const turnParBronze = 7;

  const matchConfig: MatchConfig = {
    matchId: `daily-${utcDateKey}`,
    roomCode: "DALY",
    seed,
    theme,
    mode: "ffa",
    mapScale: "duel",
    maxRounds: 1,
    startingCoins: 180,
    fixedWind,
    players: [
      {
        id: "p1",
        name: playerName,
        species: playerSpecies,
        color: PLAYER_COLOR_PALETTE[0] ?? "#f97316",
        isBot: false,
        startingLoadout: puzzleLoadout,
      },
      {
        id: "daily-bot-1",
        name: "Warden (Bot)",
        species: bot1Species,
        color: PLAYER_COLOR_PALETTE[1] ?? "#38bdf8",
        isBot: true,
      },
      {
        id: "daily-bot-2",
        name: "Sapper (Bot)",
        species: bot2Species,
        color: PLAYER_COLOR_PALETTE[2] ?? "#22c55e",
        isBot: true,
      },
    ],
  };

  return {
    dateKey: utcDateKey,
    seed,
    title,
    playerSpecies,
    theme,
    fixedWind,
    puzzleLoadout,
    turnParGold,
    turnParSilver,
    turnParBronze,
    matchConfig,
  };
}
