import {
  PLAYER_COLOR_PALETTE,
  SPECIES_IDS,
  THEME_IDS,
  createSeededRng,
  type MatchConfig,
  type SpeciesId,
  type ThemeId,
} from "@critter/shared";

export interface DailySiegePuzzleSpec {
  dateKey: string;
  seed: number;
  title: string;
  playerSpecies: SpeciesId;
  theme: ThemeId;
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
 * Generates a deterministic daily trick-shot skirmish configuration for a UTC YYYY-MM-DD key
 * using `@critter/shared`'s Mulberry32 PRNG, requiring zero backend compute on GitHub Pages.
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

  const matchConfig: MatchConfig = {
    matchId: `daily-${utcDateKey}`,
    roomCode: "DALY",
    seed,
    theme,
    mode: "ffa",
    mapScale: "duel",
    roundClock: "blitz",
    maxRounds: 1,
    roundDurationSec: 120,
    players: [
      {
        id: "p1",
        name: playerName,
        species: playerSpecies,
        color: PLAYER_COLOR_PALETTE[0] ?? "#f97316",
        isBot: false,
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
    matchConfig,
  };
}
