import type {
  ApexDefinition,
  ApexId,
  BiomeMapSpec,
  BotDifficulty,
  ComputedCritterStats,
  CritterState,
  EmoteDefinition,
  EmoteId,
  EnemyArchetypeDefinition,
  EnemyArchetypeId,
  GadgetDefinition,
  GadgetId,
  GameMode,
  GauntletStageSpec,
  GuildId,
  GuildLoreEntry,
  HardpointSlot,
  KoScenarioId,
  MapScale,
  MutationDefinition,
  MutationId,
  OverdriveGadgetId,
  RoundCountChoice,
  SpeciesDefinition,
  SpeciesId,
  SpeciesSkillDefinition,
  SpeciesSkillId,
  StandardGadgetId,
  ThemeId,
} from "./types.js";

/** Selectable full-match round counts (all chosen rounds play out; no 3-KO cutoff). */
export const ROUND_COUNT_CHOICES: readonly RoundCountChoice[] = [
  3, 5, 7, 10,
] as const;

/** Default total rounds played in every Critter Siege match. */
export const DEFAULT_MAX_ROUNDS: RoundCountChoice = 5;

/** Uniform baseline maximum health shared by every playable species. */
export const UNIFORM_CRITTER_MAX_HP = 150;

/** Strict maximum Mend Brew potion purchases allowed per critter per round. */
export const MAX_MEND_BREW_PER_ROUND = 2;

/** Turn cycle at which Overdrive super-weapons are automatically granted each round. */
export const OVERDRIVE_TRIGGER_CYCLE = 4;

/** Ordered list of all 6 synchronized 3D slapstick KO comedy scenarios. */
export const KO_SCENARIO_IDS: readonly KoScenarioId[] = [
  "stratosphere_yeet",
  "anvil_pancake",
  "ufo_abduction",
  "balloon_deflate",
  "spring_ejector",
  "rubber_ducky_float",
] as const;

/** Default starting Siege Coins granted to every player at match start. */
export const DEFAULT_STARTING_COINS = 100;

/** Maximum equipped active ability slots per critter (Slot 1 is always free Gale Mortar). */
export const MAX_LOADOUT_SLOTS = 6;

/** Default duration in seconds for legacy flood visual timing compatibility. */
export const DEFAULT_FLOOD_DURATION_SEC = 7.0;

/** Ordered physical hardpoint slots on every critter rig. */
export const HARDPOINT_SLOTS: readonly HardpointSlot[] = [
  "back",
  "legs",
  "offense",
  "crest",
] as const;

/** All playable island biome themes. */
export const THEME_IDS: readonly ThemeId[] = [
  "emerald_spire",
  "canyon_arch",
  "twin_pillars",
  "mountain_spine",
] as const;

/** Ordered selectable AI bot difficulty tiers. */
export const BOT_DIFFICULTIES: readonly BotDifficulty[] = [
  "casual",
  "tactical",
  "veteran",
  "grandmaster",
] as const;

/** Ordered curated Critter Siege quick-emote identifiers. */
export const EMOTE_IDS: readonly EmoteId[] = [
  "nice_shot",
  "watch_wind",
  "focus_target",
  "gg",
  "incoming",
  "tactical_genius",
] as const;

/** Curated Critter Siege quick-emote catalog. */
export const EMOTE_CATALOG: Readonly<Record<EmoteId, EmoteDefinition>> = {
  nice_shot: {
    id: "nice_shot",
    label: "Nice Shot!",
    shortText: "Nice shot!",
  },
  watch_wind: {
    id: "watch_wind",
    label: "Watch the Wind!",
    shortText: "Watch wind!",
  },
  focus_target: {
    id: "focus_target",
    label: "Focus Target!",
    shortText: "Focus target!",
  },
  gg: {
    id: "gg",
    label: "Good Game!",
    shortText: "GG!",
  },
  incoming: {
    id: "incoming",
    label: "Incoming!",
    shortText: "Incoming!",
  },
  tactical_genius: {
    id: "tactical_genius",
    label: "Tactical Genius!",
    shortText: "Calculated!",
  },
};

/** Default player color palette shared across lobby seats, sandbox, and engine state. */
export const PLAYER_COLOR_PALETTE: readonly string[] = [
  "#f97316",
  "#38bdf8",
  "#22c55e",
  "#f43f5e",
  "#a855f7",
  "#eab308",
] as const;

/** Computes per-turn ACTIVE walking distance budget (in meters) from map scale, species, and hardpoints. */
export function computeMaxMoveDistance(
  mapScale: MapScale,
  species: SpeciesId,
  equipped: Partial<Record<HardpointSlot, MutationId>>,
): number {
  const base = mapScale === "grand" ? 20.0 : 14.0;
  const speciesMult = species === "norway_rat" ? 1.12 : 1.0;
  const mutMult = equipped.legs === "spring_paws" ? 1.2 : 1.0;
  return Number((base * speciesMult * mutMult).toFixed(4));
}

/** Computes RETREAT-phase dash distance budget (in meters) from map scale, species, and hardpoints. */
export function computeRetreatMoveDistance(
  mapScale: MapScale,
  species: SpeciesId,
  equipped: Partial<Record<HardpointSlot, MutationId>>,
): number {
  const base = mapScale === "grand" ? 7.0 : 5.0;
  const speciesMult = species === "norway_rat" ? 1.12 : 1.0;
  const mutMult =
    equipped.legs === "spring_paws"
      ? 1.2
      : equipped.legs === "strider_spurs" || equipped.legs === "mag_greaves"
        ? 1.25
        : 1.0;
  const rollMult = SPECIES_CATALOG[species].retreatRollBoost;
  const apexMult =
    computeApexSynergy(equipped) === "tunnel_sapper" ? 1.2 : 1.0;
  return Number(
    (base * speciesMult * mutMult * rollMult * apexMult).toFixed(4),
  );
}

/** Complete catalog of starter and Siege-Essence-unlockable species (uniform 150 HP, unique offensive/mobility passives & active skills). */
export const SPECIES_CATALOG: Readonly<Record<SpeciesId, SpeciesDefinition>> = {
  mole: {
    id: "mole",
    name: "Tunnel Mole",
    description:
      "Excavation specialist with +25% blast crater carve radius and Seismic Tunnel.",
    starter: true,
    unlockCost: 0,
    baseHp: UNIFORM_CRITTER_MAX_HP,
    moveSpeed: 3.6,
    jumpImpulse: 9.8,
    carveBonus: 1.25,
    knockbackResist: 0,
    grappleReachBonus: 1.0,
    podMagnetRadius: 1.4,
    airControl: 0.35,
    retreatRollBoost: 1.0,
    meleeThorns: 0,
    skillId: "seismic_tunnel",
  },
  norway_rat: {
    id: "norway_rat",
    name: "Norway Rat",
    description:
      "Nimble scavenger with +12% move speed/stamina, 2.3m pod magnet, +12% bonus Siege Coins, and Scrap Barrage.",
    starter: true,
    unlockCost: 0,
    baseHp: UNIFORM_CRITTER_MAX_HP,
    moveSpeed: 4.05,
    jumpImpulse: 10.8,
    carveBonus: 1.0,
    knockbackResist: 0,
    grappleReachBonus: 1.0,
    podMagnetRadius: 2.3,
    airControl: 0.4,
    retreatRollBoost: 1.0,
    meleeThorns: 0,
    skillId: "scrap_barrage",
    coinBonusMult: 1.12,
  },
  badger: {
    id: "badger",
    name: "Ridge Badger",
    description:
      "Ferocious ridge brawler with +12% blast knockback, +10% close/mid blast damage (<=14m), and Boulder Hurl.",
    starter: true,
    unlockCost: 0,
    baseHp: UNIFORM_CRITTER_MAX_HP,
    moveSpeed: 3.5,
    jumpImpulse: 9.6,
    carveBonus: 1.0,
    knockbackResist: 0,
    grappleReachBonus: 1.0,
    podMagnetRadius: 1.4,
    airControl: 0.3,
    retreatRollBoost: 1.0,
    meleeThorns: 0,
    skillId: "boulder_hurl",
    knockbackBonus: 0.12,
    closeRangeDamageBonus: 0.1,
    closeRangeMaxDistM: 14,
  },
  glider_squirrel: {
    id: "glider_squirrel",
    name: "Glider Squirrel",
    description:
      "Aerial acrobat with 0.75 air control, +15% grapple reach, built-in gentle glide, and Updraft Dive-Bomb.",
    starter: true,
    unlockCost: 0,
    baseHp: UNIFORM_CRITTER_MAX_HP,
    moveSpeed: 3.8,
    jumpImpulse: 10.2,
    carveBonus: 1.0,
    knockbackResist: 0,
    grappleReachBonus: 1.15,
    podMagnetRadius: 1.4,
    airControl: 0.75,
    retreatRollBoost: 1.0,
    meleeThorns: 0,
    skillId: "updraft_dive",
    builtInGlide: true,
  },
  hedgehog: {
    id: "hedgehog",
    name: "Quill Hedgehog",
    description:
      "Precision sharpshooter with +15% direct-hit bonus damage, +12% projectile speed, and Quill Volley.",
    starter: false,
    unlockCost: 80,
    baseHp: UNIFORM_CRITTER_MAX_HP,
    moveSpeed: 3.6,
    jumpImpulse: 9.8,
    carveBonus: 1.0,
    knockbackResist: 0,
    grappleReachBonus: 1.0,
    podMagnetRadius: 1.4,
    airControl: 0.35,
    retreatRollBoost: 1.0,
    meleeThorns: 0,
    skillId: "quill_volley",
    directHitBonus: 0.15,
    projectileSpeedBonus: 0.12,
  },
  armadillo: {
    id: "armadillo",
    name: "Plated Armadillo",
    description:
      "Momentum striker with +45% retreat roll burst distance, +15% jump impulse, and Cannonball Roll.",
    starter: false,
    unlockCost: 110,
    baseHp: UNIFORM_CRITTER_MAX_HP,
    moveSpeed: 3.6,
    jumpImpulse: 11.27,
    carveBonus: 1.0,
    knockbackResist: 0,
    grappleReachBonus: 1.0,
    podMagnetRadius: 1.4,
    airControl: 0.35,
    retreatRollBoost: 1.45,
    meleeThorns: 0,
    skillId: "cannonball_roll",
  },
};

/** Complete catalog of the 6 unique active per-round species Signature Skills. */
export const SPECIES_SKILL_CATALOG: Readonly<
  Record<SpeciesSkillId, SpeciesSkillDefinition>
> = {
  seismic_tunnel: {
    id: "seismic_tunnel",
    species: "mole",
    name: "Seismic Tunnel",
    description:
      "Drills forward up to 14m through rock, carving a tunnel and launching nearby rivals skyward.",
    chargesPerRound: 1,
    turnEnding: true,
    windAffected: false,
    baseDamage: 28,
    carveRadius: 1.6,
    knockback: 18,
  },
  scrap_barrage: {
    id: "scrap_barrage",
    species: "norway_rat",
    name: "Scrap Barrage",
    description:
      "Tosses a fast 3-bomblet bouncing scrap cluster (20 dmg each) that ignores wind.",
    chargesPerRound: 1,
    turnEnding: true,
    windAffected: false,
    baseDamage: 20,
    carveRadius: 1.5,
    knockback: 10,
  },
  boulder_hurl: {
    id: "boulder_hurl",
    species: "badger",
    name: "Boulder Hurl",
    description:
      "Heaves a heavy siege boulder that carves a massive 4.2m crater with crushing knockback.",
    chargesPerRound: 1,
    turnEnding: true,
    windAffected: true,
    baseDamage: 56,
    carveRadius: 4.2,
    knockback: 20,
  },
  updraft_dive: {
    id: "updraft_dive",
    species: "glider_squirrel",
    name: "Updraft Dive-Bomb",
    description:
      "Boosts +10m skyward and drops an explosive pinecone directly below without ending your turn.",
    chargesPerRound: 1,
    turnEnding: false,
    windAffected: false,
    baseDamage: 34,
    carveRadius: 2.6,
    knockback: 12,
  },
  quill_volley: {
    id: "quill_volley",
    species: "hedgehog",
    name: "Quill Volley",
    description:
      "Fires a crisp 3-quill wind-ignoring fan spread (24 dmg per quill) that pops rivals and hazards.",
    chargesPerRound: 1,
    turnEnding: true,
    windAffected: false,
    baseDamage: 24,
    carveRadius: 1.2,
    knockback: 11,
  },
  cannonball_roll: {
    id: "cannonball_roll",
    species: "armadillo",
    name: "Cannonball Roll",
    description:
      "Curls into a blazing boulder rolling up to 16m, carving terrain and punting rivals away.",
    chargesPerRound: 1,
    turnEnding: true,
    windAffected: false,
    baseDamage: 42,
    carveRadius: 1.8,
    knockback: 24,
  },
};

export const SPECIES_SKILL_IDS: readonly SpeciesSkillId[] = Object.keys(
  SPECIES_SKILL_CATALOG,
) as SpeciesSkillId[];

/** Complete catalog of 16 physical hardpoint mutations (4 per slot) with offensive, mobility & resilience traits. */
export const MUTATION_CATALOG: Readonly<
  Record<MutationId, MutationDefinition>
> = {
  glider_wings: {
    id: "glider_wings",
    name: "Glider Wings",
    slot: "back",
    description: "Unfurls patagium wings for +35% mobility and sustained glide.",
    mobilityBonus: 35,
    enablesGlide: true,
  },
  rocket_pack: {
    id: "rocket_pack",
    name: "Rocket Pack",
    slot: "back",
    description:
      "Twin brass thrusters granting +25% mobility and +15% blast knockback.",
    mobilityBonus: 25,
    knockbackBonus: 0.15,
  },
  wind_vane: {
    id: "wind_vane",
    name: "Gale Fin",
    slot: "back",
    description:
      "Aerodynamic tailfin granting +20% mobility, +12% launch speed, and +10% crater carve.",
    mobilityBonus: 20,
    carveBonus: 10,
    projectileSpeedBonus: 0.12,
  },
  amber_shell: {
    id: "amber_shell",
    name: "Amber Carapace",
    slot: "back",
    description:
      "Resin-plated shell granting 20% knockback resistance and a 1-hit per-round shock shield.",
    knockbackResist: 0.2,
    roundShieldHits: 1,
  },
  spring_paws: {
    id: "spring_paws",
    name: "Spring Paws",
    slot: "legs",
    description:
      "Coiled hind limbs boosting mobility +30%, +20% move stamina, jump impulse +22%, and -50% fall damage.",
    mobilityBonus: 30,
    jumpBonus: 0.22,
    fallDamageResist: 0.5,
  },
  strider_spurs: {
    id: "strider_spurs",
    name: "Strider Spurs",
    slot: "legs",
    description:
      "Precision ridge spurs granting +20% mobility, +25% retreat dash distance, and steep slope climb.",
    mobilityBonus: 20,
    retreatDistanceBonus: 0.25,
    slopeCling: true,
  },
  moss_cleats: {
    id: "moss_cleats",
    name: "Moss Cleats",
    slot: "legs",
    description:
      "Rooted cliff-gripping cleats granting +15% mobility, steep slope cling, and 20% knockback resistance.",
    mobilityBonus: 15,
    slopeCling: true,
    knockbackResist: 0.2,
  },
  mag_greaves: {
    id: "mag_greaves",
    name: "Mag Greaves",
    slot: "legs",
    description:
      "Brass magnetic boots granting +15% mobility, +25% retreat dash, +15% jump, and -35% fall damage.",
    mobilityBonus: 15,
    retreatDistanceBonus: 0.25,
    jumpBonus: 0.15,
    fallDamageResist: 0.35,
  },
  twin_pod: {
    id: "twin_pod",
    name: "Twin Shoulder Pod",
    slot: "offense",
    description:
      "Dual mortar pods increasing crater carve +35% and launching a bonus mini-dart.",
    carveBonus: 35,
    bonusMiniDart: true,
  },
  burrow_claws: {
    id: "burrow_claws",
    name: "Burrow Claws",
    slot: "offense",
    description:
      "Reinforced digging claws adding +30% crater carve power and retreat tunneling.",
    carveBonus: 30,
    enablesRetreatBurrow: true,
  },
  scatter_rack: {
    id: "scatter_rack",
    name: "Blast Rack",
    slot: "offense",
    description:
      "Pressurized mortar rack boosting blast knockback +20% and crater carve +25%.",
    carveBonus: 25,
    knockbackBonus: 0.2,
  },
  plasma_core: {
    id: "plasma_core",
    name: "Molten Core",
    slot: "offense",
    description:
      "Superheated ordnance chamber amplifying weapon damage +15% and crater carve +20%.",
    damageBonus: 0.15,
    carveBonus: 20,
  },
  optic_visor: {
    id: "optic_visor",
    name: "Optic Visor",
    slot: "crest",
    description:
      "Targeting monocle that steadies Launch Charge (-30% sweep speed), extends your wind-curved aiming guide, and boosts crater carve +25%.",
    carveBonus: 25,
    extendedTrajectory: true,
  },
  predator_crest: {
    id: "predator_crest",
    name: "Predator Crest",
    slot: "crest",
    description:
      "Targeting crest amplifying weapon damage +14% and crater carve radius +15%.",
    damageBonus: 0.14,
    carveBonus: 15,
  },
  echo_crown: {
    id: "echo_crown",
    name: "Echo Crown",
    slot: "crest",
    description:
      "Acoustic crest amplifying weapon damage +12% and blast knockback +15%.",
    damageBonus: 0.12,
    knockbackBonus: 0.15,
  },
  iron_horn: {
    id: "iron_horn",
    name: "Ironhorn Helm",
    slot: "crest",
    description:
      "Heavy brass ram-crest granting +25% knockback resistance, +10% weapon damage, and a 1-hit per-round shock shield.",
    damageBonus: 0.1,
    knockbackResist: 0.25,
    roundShieldHits: 1,
  },
};

/** Apex synergy metadata for HUD badges and visual highlights (8 named 2-piece synergies + Apex Hybrid). */
export const APEX_CATALOG: Readonly<Record<ApexId, ApexDefinition>> = {
  sky_bomber: {
    id: "sky_bomber",
    name: "Sky Bomber",
    description: "Glider Wings + Twin Shoulder Pod: airborne barrage specialist.",
  },
  blitz_raider: {
    id: "blitz_raider",
    name: "Blitz Raider",
    description:
      "Rocket Pack + Strider Spurs: high-velocity skirmisher with +15% blast knockback and +20% move speed.",
  },
  tunnel_sapper: {
    id: "tunnel_sapper",
    name: "Tunnel Sapper",
    description:
      "Burrow Claws + Spring Paws or Predator Crest: rapid subterranean flanker with +20% retreat move distance.",
  },
  siege_sniper: {
    id: "siege_sniper",
    name: "Siege Sniper",
    description:
      "Twin Shoulder Pod + Optic Visor: pinpoint long-range demolition with +10% damage at 22m+.",
  },
  juggernaut: {
    id: "juggernaut",
    name: "Iron Juggernaut",
    description:
      "Amber Carapace + Ironhorn Helm: fortress anchor with +15% knockback resistance and +1 bonus round shield hit.",
  },
  shock_artillerist: {
    id: "shock_artillerist",
    name: "Shock Artillerist",
    description:
      "Blast Rack + Echo Crown: concussive specialist with +15% blast knockback and +8% weapon damage.",
  },
  orbital_striker: {
    id: "orbital_striker",
    name: "Orbital Striker",
    description:
      "Gale Fin + Molten Core: hyper-velocity cannon with +10% launch speed and +10% weapon damage.",
  },
  cliff_stalker: {
    id: "cliff_stalker",
    name: "Cliff Stalker",
    description:
      "Moss Cleats + Mag Greaves or Optic Visor: ridge acrobat with -25% extra fall damage and +12% move speed.",
  },
  apex_hybrid: {
    id: "apex_hybrid",
    name: "Apex Hybrid",
    description:
      "3+ cross-discipline hardpoints evolved into a versatile siege predator with +10% weapon damage.",
  },
};

/** Complete arsenal of 9 standard Siege Coin abilities + 5 escalating Cycle-4 Overdrive super-weapons. */
export const GADGET_CATALOG: Readonly<
  Record<StandardGadgetId | OverdriveGadgetId, GadgetDefinition>
> = {
  gale_mortar: {
    id: "gale_mortar",
    name: "Gale Mortar",
    description:
      "Wind-curved arc shell that blasts smooth bowl craters and launches rivals.",
    bonusLobbyOnly: false,
    unlockCost: 0,
    chargesPerRound: null,
    startingCharges: null,
    shopCost: 0,
    refillCost: 0,
    freeStarter: true,
    turnEnding: true,
    windAffected: true,
    baseDamage: 44,
    carveRadius: 3.2,
    knockback: 11,
  },
  quake_club: {
    id: "quake_club",
    name: "Gale Scatter",
    description:
      "Wide-cone pneumatic wind shotgun that blasts rivals back with a spreading gale gust.",
    bonusLobbyOnly: false,
    unlockCost: 0,
    chargesPerRound: null,
    startingCharges: null,
    shopCost: 25,
    refillCost: 0,
    turnEnding: true,
    windAffected: false,
    baseDamage: 38,
    carveRadius: 0.9,
    knockback: 19,
  },
  vine_grapple: {
    id: "vine_grapple",
    name: "Vine Grapple",
    description:
      "Snap-tether rope (3/round, 1/turn) that zips up cliffs or rappels safely down without ending the turn.",
    bonusLobbyOnly: false,
    unlockCost: 0,
    chargesPerRound: 3,
    startingCharges: 3,
    shopCost: 45,
    refillCost: 20,
    turnEnding: false,
    windAffected: false,
    baseDamage: 0,
    carveRadius: 0,
    knockback: 4,
  },
  spore_burst: {
    id: "spore_burst",
    name: "Scatter Bomb",
    description:
      "Bouncing iron canister that bursts into 5 fragmentation bomblets to pepper wide ridges.",
    bonusLobbyOnly: false,
    unlockCost: 0,
    chargesPerRound: 2,
    startingCharges: 2,
    shopCost: 50,
    refillCost: 30,
    turnEnding: true,
    windAffected: true,
    baseDamage: 22,
    carveRadius: 2.6,
    knockback: 12,
    subSporeCount: 5,
  },
  burrow_bore: {
    id: "burrow_bore",
    name: "Burrow Bore",
    description:
      "Subterranean drill shell that carves straight through rock for 0.6s before detonating.",
    bonusLobbyOnly: false,
    unlockCost: 0,
    chargesPerRound: 2,
    startingCharges: 2,
    shopCost: 55,
    refillCost: 30,
    turnEnding: true,
    windAffected: false,
    baseDamage: 52,
    carveRadius: 3.1,
    knockback: 10,
    tunnelDurationSec: 0.6,
  },
  seeker_firefly: {
    id: "seeker_firefly",
    name: "Seeker Firefly",
    description:
      "Guided bioluminescent homing round that ignores wind and curves over cliffs onto any hovered or clicked rival target.",
    bonusLobbyOnly: false,
    unlockCost: 0,
    chargesPerRound: 1,
    startingCharges: 1,
    shopCost: 70,
    refillCost: 40,
    turnEnding: true,
    windAffected: false,
    baseDamage: 54,
    carveRadius: 3.0,
    knockback: 11,
    requiresDronePing: true,
  },
  gravity_mine: {
    id: "gravity_mine",
    name: "Gravity Mine",
    description:
      "Vortex charge that implodes inward, yanking nearby critters off safe ledges.",
    bonusLobbyOnly: true,
    unlockCost: 90,
    chargesPerRound: 0,
    startingCharges: 2,
    shopCost: 55,
    refillCost: 30,
    turnEnding: true,
    windAffected: true,
    baseDamage: 38,
    carveRadius: 2.2,
    knockback: -14,
  },
  shock_magnet: {
    id: "shock_magnet",
    name: "Shock Magnet",
    description:
      "Electrified pulse beacon that snaps onto rock and jolts adjacent rivals away.",
    bonusLobbyOnly: true,
    unlockCost: 110,
    chargesPerRound: 0,
    startingCharges: 2,
    shopCost: 60,
    refillCost: 35,
    turnEnding: true,
    windAffected: false,
    baseDamage: 46,
    carveRadius: 1.8,
    knockback: 14,
  },
  tactical_nuke: {
    id: "tactical_nuke",
    name: "Tactical Nuke",
    description:
      "Compact fissile warhead with a signature mushroom-cloud blast — heavy punch without ending the match.",
    bonusLobbyOnly: false,
    unlockCost: 0,
    chargesPerRound: 1,
    startingCharges: 1,
    shopCost: 75,
    refillCost: 55,
    turnEnding: true,
    windAffected: true,
    baseDamage: 62,
    carveRadius: 3.9,
    knockback: 16,
  },
  mend_brew: {
    id: "mend_brew",
    name: "Mend Brew",
    description:
      "Herbal restorative tonic that heals +45 HP without ending your turn (purchased only, max 2 per round).",
    bonusLobbyOnly: false,
    unlockCost: 0,
    chargesPerRound: 0,
    startingCharges: 1,
    shopCost: 35,
    refillCost: 35,
    healAmount: 45,
    turnEnding: false,
    windAffected: false,
    baseDamage: 0,
    carveRadius: 0,
    knockback: 0,
  },
  napalm_bomb: {
    id: "napalm_bomb",
    name: "Napalm Firebomb",
    description:
      "Blazing incendiary canister that erupts into a carpet of 6 scorching fireballs across the ridge.",
    bonusLobbyOnly: false,
    unlockCost: 0,
    chargesPerRound: 0,
    startingCharges: 1,
    shopCost: 0,
    refillCost: 0,
    turnEnding: true,
    windAffected: true,
    baseDamage: 38,
    carveRadius: 2.5,
    knockback: 10,
    subSporeCount: 6,
    isOverdrive: true,
    overdriveRound: 1,
  },
  thunder_barrage: {
    id: "thunder_barrage",
    name: "Thunderhead Strike",
    description:
      "Calls down 5 sequential high-voltage lightning bolts across the impact zone with electric shockwaves.",
    bonusLobbyOnly: false,
    unlockCost: 0,
    chargesPerRound: 0,
    startingCharges: 1,
    shopCost: 0,
    refillCost: 0,
    turnEnding: true,
    windAffected: false,
    baseDamage: 46,
    carveRadius: 2.7,
    knockback: 14,
    isOverdrive: true,
    overdriveRound: 2,
  },
  meteor_swarm: {
    id: "meteor_swarm",
    name: "Meteor Swarm",
    description:
      "Rains 7 flaming sky-boulders from orbit across a wide ridge, pulverizing terrain and rivals.",
    bonusLobbyOnly: false,
    unlockCost: 0,
    chargesPerRound: 0,
    startingCharges: 1,
    shopCost: 0,
    refillCost: 0,
    turnEnding: true,
    windAffected: false,
    baseDamage: 50,
    carveRadius: 3.1,
    knockback: 16,
    isOverdrive: true,
    overdriveRound: 3,
  },
  singularity_rift: {
    id: "singularity_rift",
    name: "Singularity Rift",
    description:
      "Cosmic vortex orb that violently vacuums nearby critters inward before supernova-detonating.",
    bonusLobbyOnly: false,
    unlockCost: 0,
    chargesPerRound: 0,
    startingCharges: 1,
    shopCost: 0,
    refillCost: 0,
    turnEnding: true,
    windAffected: true,
    baseDamage: 84,
    carveRadius: 4.8,
    knockback: 22,
    isOverdrive: true,
    overdriveRound: 4,
  },
  acorn_nuke: {
    id: "acorn_nuke",
    name: "Acorn Nuke",
    description:
      "Colossal tactical mega-nuke unleashing an island-splitting crater, mushroom cloud, and apocalyptic shockwave.",
    bonusLobbyOnly: false,
    unlockCost: 0,
    chargesPerRound: 0,
    startingCharges: 1,
    shopCost: 0,
    refillCost: 0,
    turnEnding: true,
    windAffected: true,
    baseDamage: 140,
    carveRadius: 7.5,
    knockback: 28,
    isOverdrive: true,
    overdriveRound: 5,
  },
};

export const SPECIES_IDS: readonly SpeciesId[] = Object.keys(
  SPECIES_CATALOG,
) as SpeciesId[];

export const MUTATION_IDS: readonly MutationId[] = Object.keys(
  MUTATION_CATALOG,
) as MutationId[];

/** Ordered list of the 10 standard shop/Armory abilities. */
export const STANDARD_GADGET_IDS: readonly StandardGadgetId[] = [
  "gale_mortar",
  "quake_club",
  "vine_grapple",
  "spore_burst",
  "burrow_bore",
  "seeker_firefly",
  "gravity_mine",
  "shock_magnet",
  "tactical_nuke",
  "mend_brew",
] as const;

/** Ordered list of the 5 escalating Cycle-4 Overdrive super-weapons. */
export const OVERDRIVE_GADGET_IDS: readonly OverdriveGadgetId[] = [
  "napalm_bomb",
  "thunder_barrage",
  "meteor_swarm",
  "singularity_rift",
  "acorn_nuke",
] as const;

export const GADGET_IDS: readonly GadgetId[] = Object.keys(
  GADGET_CATALOG,
) as GadgetId[];

/**
 * Return the escalating Cycle-4 Overdrive super-weapon for a given round.
 * Escalates/cycles 1..5 across rounds 1..10, and the final round (`round >= maxRounds`)
 * always grants `"acorn_nuke"`.
 */
export function getOverdriveGadgetForRound(
  round: number,
  maxRounds?: number,
): OverdriveGadgetId {
  const safeRound = Number.isFinite(round) ? Math.max(1, Math.floor(round)) : 1;
  if (
    maxRounds !== undefined &&
    Number.isFinite(maxRounds) &&
    maxRounds >= 1 &&
    safeRound >= Math.floor(maxRounds)
  ) {
    return "acorn_nuke";
  }
  const idx = (safeRound - 1) % OVERDRIVE_GADGET_IDS.length;
  return OVERDRIVE_GADGET_IDS[idx] ?? "napalm_bomb";
}

/** Resolves the active Apex synergy from a critter's equipped hardpoints. */
export function computeApexSynergy(
  equipped: Partial<Record<HardpointSlot, MutationId>>,
): ApexId | null {
  if (
    equipped.back === "glider_wings" &&
    equipped.offense === "twin_pod"
  ) {
    return "sky_bomber";
  }
  if (
    equipped.back === "rocket_pack" &&
    equipped.legs === "strider_spurs"
  ) {
    return "blitz_raider";
  }
  if (
    equipped.offense === "burrow_claws" &&
    (equipped.legs === "spring_paws" || equipped.crest === "predator_crest")
  ) {
    return "tunnel_sapper";
  }
  if (
    equipped.offense === "twin_pod" &&
    equipped.crest === "optic_visor"
  ) {
    return "siege_sniper";
  }
  if (
    equipped.back === "amber_shell" &&
    equipped.crest === "iron_horn"
  ) {
    return "juggernaut";
  }
  if (
    equipped.offense === "scatter_rack" &&
    equipped.crest === "echo_crown"
  ) {
    return "shock_artillerist";
  }
  if (
    equipped.back === "wind_vane" &&
    equipped.offense === "plasma_core"
  ) {
    return "orbital_striker";
  }
  if (
    equipped.legs === "moss_cleats" &&
    equipped.crest === "optic_visor"
  ) {
    return "cliff_stalker";
  }

  let equippedCount = 0;
  for (const slot of HARDPOINT_SLOTS) {
    if (equipped[slot] !== undefined) {
      equippedCount += 1;
    }
  }
  if (equippedCount >= 3) {
    return "apex_hybrid";
  }
  return null;
}

/** Computes effective combat and movement stats from species + equipped hardpoints. */
export function computeCritterStats(
  species: SpeciesId,
  equipped: Partial<Record<HardpointSlot, MutationId>>,
): ComputedCritterStats {
  const base = SPECIES_CATALOG[species];

  let mobilityBonus = 0;
  let carveBonusPercent = 0;
  let mutDamageBonus = 0;
  let mutKnockbackBonus = 0;
  let mutKnockbackResist = 0;
  let mutFallDamageResist = 0;
  let mutRoundShieldHits = 0;
  let mutProjectileSpeedBonus = 0;
  let mutRetreatDistanceBonus = 0;
  let jumpBonus = 0;
  let enablesGlide = Boolean(base.builtInGlide);
  let slopeCling = false;
  let bonusMiniDart = false;
  let enablesRetreatBurrow = false;
  let extendedTrajectory = false;

  for (const slot of HARDPOINT_SLOTS) {
    const mutId = equipped[slot];
    if (!mutId) continue;
    const mut = MUTATION_CATALOG[mutId];
    if (!mut || mut.slot !== slot) continue;

    mobilityBonus += mut.mobilityBonus ?? 0;
    carveBonusPercent += mut.carveBonus ?? 0;
    mutDamageBonus += mut.damageBonus ?? 0;
    mutKnockbackBonus += mut.knockbackBonus ?? 0;
    mutKnockbackResist += mut.knockbackResist ?? 0;
    mutFallDamageResist += mut.fallDamageResist ?? 0;
    mutRoundShieldHits += mut.roundShieldHits ?? 0;
    mutProjectileSpeedBonus += mut.projectileSpeedBonus ?? 0;
    mutRetreatDistanceBonus += mut.retreatDistanceBonus ?? 0;
    jumpBonus += mut.jumpBonus ?? 0;
    if (mut.enablesGlide) enablesGlide = true;
    if (mut.slopeCling) slopeCling = true;
    if (mut.bonusMiniDart) bonusMiniDart = true;
    if (mut.enablesRetreatBurrow) enablesRetreatBurrow = true;
    if (mut.extendedTrajectory) extendedTrajectory = true;
  }

  const apex = computeApexSynergy(equipped);
  const apexMoveMult =
    apex === "blitz_raider" ? 1.2 : apex === "cliff_stalker" ? 1.12 : 1.0;
  const apexKbBonus =
    apex === "blitz_raider" || apex === "shock_artillerist" ? 0.15 : 0;
  const apexDmgBonus =
    apex === "orbital_striker"
      ? 0.1
      : apex === "shock_artillerist"
        ? 0.08
        : 0;
  const apexKbResist = apex === "juggernaut" ? 0.15 : 0;
  const apexFallResist = apex === "cliff_stalker" ? 0.25 : 0;
  const apexShieldHits = apex === "juggernaut" ? 1 : 0;
  const apexProjSpeed = apex === "orbital_striker" ? 0.1 : 0;

  return {
    species,
    maxHp: UNIFORM_CRITTER_MAX_HP,
    moveSpeed: Number(
      (base.moveSpeed * (1 + mobilityBonus / 100) * apexMoveMult).toFixed(4),
    ),
    jumpImpulse: Number((base.jumpImpulse * (1 + jumpBonus)).toFixed(4)),
    carveMultiplier: Number(
      (base.carveBonus * (1 + carveBonusPercent / 100)).toFixed(4),
    ),
    knockbackResist: Number(
      Math.max(
        0,
        Math.min(0.75, base.knockbackResist + mutKnockbackResist + apexKbResist),
      ).toFixed(4),
    ),
    grappleReachBonus: base.grappleReachBonus,
    podMagnetRadius: base.podMagnetRadius,
    airControl: base.airControl,
    retreatRollBoost: base.retreatRollBoost,
    meleeThorns: 0,
    fallDamageResist: Number(
      Math.max(
        0,
        Math.min(0.9, mutFallDamageResist + apexFallResist),
      ).toFixed(4),
    ),
    roundShieldHits: mutRoundShieldHits + apexShieldHits,
    damageBonus: Number(
      ((base.damageBonus ?? 0) + mutDamageBonus + apexDmgBonus).toFixed(4),
    ),
    closeRangeDamageBonus: base.closeRangeDamageBonus ?? 0,
    closeRangeMaxDistM: base.closeRangeMaxDistM ?? 0,
    knockbackBonus: Number(
      ((base.knockbackBonus ?? 0) + mutKnockbackBonus + apexKbBonus).toFixed(4),
    ),
    projectileSpeedMultiplier: Number(
      (
        1 +
        (base.projectileSpeedBonus ?? 0) +
        mutProjectileSpeedBonus +
        apexProjSpeed
      ).toFixed(4),
    ),
    coinBonusMult: base.coinBonusMult ?? 1.0,
    directHitBonus: base.directHitBonus ?? 0,
    retreatDistanceBonus: Number(mutRetreatDistanceBonus.toFixed(4)),
    mobilityBonus,
    carveBonusPercent,
    enablesGlide,
    slopeCling,
    bonusMiniDart,
    enablesRetreatBurrow,
    extendedTrajectory,
    apex,
  };
}

/** Creates per-round gadget charge counts, optionally granting 1 bonus lobby gadget charge. */
export function createDefaultGadgetCharges(
  bonusGadget?: GadgetId | null,
): Record<GadgetId, number | null> {
  const charges = {} as Record<GadgetId, number | null>;
  for (const id of GADGET_IDS) {
    const def = GADGET_CATALOG[id];
    charges[id] = def.isOverdrive ? 0 : def.chargesPerRound;
  }
  if (
    bonusGadget &&
    GADGET_CATALOG[bonusGadget]?.bonusLobbyOnly &&
    !GADGET_CATALOG[bonusGadget]?.isOverdrive
  ) {
    charges[bonusGadget] = 1;
  }
  return charges;
}

/**
 * Builds per-round charge counts for a critter's persistent equipped ability loadout.
 * Overdrive weapons and `mend_brew` always reset to 0 on a new round (no free potion refill);
 * all other owned gadgets refill to their `startingCharges`.
 */
export function createRoundLoadoutCharges(
  loadout: readonly GadgetId[],
): Record<GadgetId, number | null> {
  const owned = new Set<GadgetId>(loadout);
  const charges = {} as Record<GadgetId, number | null>;
  for (const id of GADGET_IDS) {
    const def = GADGET_CATALOG[id];
    if (def.isOverdrive || id === "mend_brew") {
      charges[id] = 0;
    } else {
      charges[id] = owned.has(id) ? def.startingCharges : 0;
    }
  }
  return charges;
}

/** Result of validating and purchasing a player's starting Siege Coin loadout. */
export interface StartingLoadoutResult {
  loadout: GadgetId[];
  remainingCoins: number;
  gadgetCharges: Record<GadgetId, number | null>;
  mendBrewPurchased: number;
}

const DEFAULT_STARTER_KIT: readonly GadgetId[] = [
  "gale_mortar",
  "quake_club",
  "vine_grapple",
];

/**
 * Validates and builds a critter's starting 1..6 slot loadout within a Siege Coin budget.
 * Always places free `gale_mortar` in slot 1, spends `shopCost` for valid standard abilities,
 * allows up to `MAX_MEND_BREW_PER_ROUND` (2) pre-bought `"mend_brew"` entries deduplicated into 1 slot,
 * excludes Overdrive super-weapons, and falls back to the balanced starter kit
 * (`gale_mortar`, `quake_club`, `vine_grapple`) when `requested` is undefined.
 */
export function validateAndBuildStartingLoadout(
  requested: readonly GadgetId[] | undefined,
  budget: number = DEFAULT_STARTING_COINS,
): StartingLoadoutResult {
  const safeBudget = Number.isFinite(budget)
    ? Math.max(0, Math.floor(budget))
    : DEFAULT_STARTING_COINS;
  let remainingCoins = safeBudget;
  const loadout: GadgetId[] = ["gale_mortar"];
  const seen = new Set<GadgetId>(["gale_mortar"]);
  let mendBrewPurchased = 0;

  const candidates = requested !== undefined ? requested : DEFAULT_STARTER_KIT;
  for (const rawId of candidates) {
    if (!Object.prototype.hasOwnProperty.call(GADGET_CATALOG, rawId)) {
      continue;
    }
    const def = GADGET_CATALOG[rawId];
    if (def.isOverdrive) {
      continue;
    }
    if (rawId === "mend_brew") {
      if (mendBrewPurchased >= MAX_MEND_BREW_PER_ROUND) {
        continue;
      }
      if (seen.has("mend_brew")) {
        // Second pre-bought Mend Brew adds +1 charge to the existing slot without taking another slot.
        if (def.shopCost <= remainingCoins) {
          remainingCoins -= def.shopCost;
          mendBrewPurchased += 1;
        }
        continue;
      }
      if (loadout.length >= MAX_LOADOUT_SLOTS) {
        continue;
      }
      if (def.shopCost <= remainingCoins) {
        remainingCoins -= def.shopCost;
        loadout.push(rawId);
        seen.add(rawId);
        mendBrewPurchased += 1;
      }
      continue;
    }
    if (loadout.length >= MAX_LOADOUT_SLOTS) {
      continue;
    }
    if (seen.has(rawId)) {
      continue;
    }
    if (def.shopCost <= remainingCoins) {
      remainingCoins -= def.shopCost;
      loadout.push(rawId);
      seen.add(rawId);
    }
  }

  const gadgetCharges = createRoundLoadoutCharges(loadout);
  gadgetCharges.mend_brew = mendBrewPurchased;

  return {
    loadout,
    remainingCoins,
    gadgetCharges,
    mendBrewPurchased,
  };
}

/** Returns true when `b` is a valid enemy target of `a` under the given match mode (`ffa`, `2v2`, or `gauntlet`). */
export function isEnemyCritter(
  a: Pick<CritterState, "id" | "team">,
  b: Pick<CritterState, "id" | "team">,
  mode: GameMode,
): boolean {
  if (a.id === b.id) {
    return false;
  }
  if (
    (mode === "2v2" || mode === "gauntlet") &&
    a.team !== null &&
    b.team !== null &&
    a.team === b.team
  ) {
    return false;
  }
  return true;
}

/** Computes effective Vine Grapple reach in meters for a given map scale and species passive bonus. */
export function computeGrappleReach(
  mapScale: MapScale,
  species: SpeciesId,
): number {
  const baseReach = mapScale === "grand" ? 26.0 : 18.0;
  return baseReach * SPECIES_CATALOG[species].grappleReachBonus;
}

/** Returns true when a gadget is a non-turn-ending utility tool (e.g. Vine Grapple, Mend Brew). */
export function isUtilityGadget(gadgetId: GadgetId): boolean {
  const def = GADGET_CATALOG[gadgetId];
  return def !== undefined && !def.turnEnding;
}

/** Display name for the Stage 4 Archipelago Gauntlet final boss. */
export const BOSS_NAME = "Ironback Dreadnought";
/** Maximum HP of the Ironback Dreadnought in 1-player Solo Gauntlet. */
export const BOSS_SOLO_MAX_HP = 420;
/** Maximum HP of the Ironback Dreadnought in 2-player Co-op Gauntlet. */
export const BOSS_COOP_MAX_HP = 640;
/** Maximum HP of each destructible top-carapace mortar turret on the Ironback Dreadnought. */
export const BOSS_TURRET_MAX_HP = 90;
/** Bonus stagger damage dealt to the Boss carapace whenever a turret is destroyed. */
export const BOSS_TURRET_BREAK_STAGGER_DAMAGE = 35;
/** Incoming carapace damage multiplier once both Boss turrets are destroyed (`boss.vulnerable === true`). */
export const BOSS_VULNERABLE_DAMAGE_MULT = 1.35;

/** Total sequential island stages in an Archipelago Gauntlet run. */
export const GAUNTLET_MAX_STAGES = 4;

/** Ordered guild faction identifiers across the 4 sky-island biomes. */
export const GUILD_IDS: readonly GuildId[] = [
  "burrow_engineers",
  "ridge_raiders",
  "canopy_flyers",
  "ironback_citadel",
] as const;

/** Concise optional Codex blurbs and 1-line Gauntlet stage headers per Guild (zero cutscene interruptions). */
export const GUILD_LORE_CATALOG: Readonly<Record<GuildId, GuildLoreEntry>> = {
  burrow_engineers: {
    id: "burrow_engineers",
    name: "Burrow Engineers",
    homeBiome: "emerald_spire",
    emblemColor: "#22c55e",
    stageHeader: "Stage 1 — Emerald Spire: Burrow Vanguard",
    codexBlurb:
      "Master sapper-tunnelers who honeycomb emerald cliffs with blast shafts and rope spans.",
  },
  ridge_raiders: {
    id: "ridge_raiders",
    name: "Ridge Raiders",
    homeBiome: "canyon_arch",
    emblemColor: "#f97316",
    stageHeader: "Stage 2 — Canyon Arch: Ridge Raiders",
    codexBlurb:
      "Redrock artillery corsairs famed for collapsing chasm bridges mid-crossing.",
  },
  canopy_flyers: {
    id: "canopy_flyers",
    name: "Canopy Flyers",
    homeBiome: "twin_pillars",
    emblemColor: "#38bdf8",
    stageHeader: "Stage 3 — Twin Pillars: Canopy Sentinels",
    codexBlurb:
      "High-altitude sky-deck marksmen who dominate colonnade watchtowers and updraft lanes.",
  },
  ironback_citadel: {
    id: "ironback_citadel",
    name: "Ironback Citadel",
    homeBiome: "mountain_spine",
    emblemColor: "#eab308",
    stageHeader: "Stage 4 — Mountain Spine: Ironback Citadel Finale",
    codexBlurb:
      "The armored summit guild commanded by the legendary Ironback Tortoise Dreadnought.",
  },
};

/** Resolve the signature Guild faction associated with an island biome theme. */
export function getGuildForTheme(theme: ThemeId): GuildId {
  switch (theme) {
    case "emerald_spire":
      return "burrow_engineers";
    case "canyon_arch":
      return "ridge_raiders";
    case "twin_pillars":
      return "canopy_flyers";
    case "mountain_spine":
      return "ironback_citadel";
  }
}

/** Authoritative biome-specific map specs, wind profiles, and signature tactical mechanics. */
export const BIOME_MAP_CATALOG: Readonly<Record<ThemeId, BiomeMapSpec>> = {
  emerald_spire: {
    id: "emerald_spire",
    displayName: "Emerald Bastion",
    shortLabel: "Emerald",
    playstyleTag: "Classic Coastal Siege",
    mechanicName: "Windmill Crossfire",
    mechanicSummary:
      "Balanced coastal breezes, breachable gate plugs, and multi-tier bastion courtyards.",
    windMin: 0.9,
    windMax: 2.6,
    windShiftMax: 0.55,
    gorgeWindBoost: 1.0,
    tunnelWindShelter: false,
    hasUpdraftZones: false,
    geyserBoostMult: 1.0,
    barrelQuotaDuel: 4,
    barrelQuotaGrand: 6,
    mineQuotaDuel: 2,
    mineQuotaGrand: 4,
  },
  canyon_arch: {
    id: "canyon_arch",
    displayName: "Sunscorch Gorge",
    shortLabel: "Canyon",
    playstyleTag: "Demolition & Crosswind",
    mechanicName: "Gorge Crosswind Funnel",
    mechanicSummary:
      "1.35x crosswind inside the central gorge, 1.25x geyser boost, and volatile barrel chains.",
    windMin: 1.1,
    windMax: 3.0,
    windShiftMax: 0.65,
    gorgeWindBoost: 1.35,
    tunnelWindShelter: false,
    hasUpdraftZones: false,
    geyserBoostMult: 1.25,
    barrelQuotaDuel: 5,
    barrelQuotaGrand: 8,
    mineQuotaDuel: 1,
    mineQuotaGrand: 3,
  },
  twin_pillars: {
    id: "twin_pillars",
    displayName: "Sanctuary Colonnade",
    shortLabel: "Pillars",
    playstyleTag: "Two-Story Aerial",
    mechanicName: "Moon-Well Updrafts",
    mechanicSummary:
      "Vertical wind columns beside the moon-wells lift arcing shells and boost jumps 1.45x.",
    windMin: 1.0,
    windMax: 2.7,
    windShiftMax: 0.55,
    gorgeWindBoost: 1.0,
    tunnelWindShelter: false,
    hasUpdraftZones: true,
    geyserBoostMult: 1.1,
    barrelQuotaDuel: 4,
    barrelQuotaGrand: 6,
    mineQuotaDuel: 2,
    mineQuotaGrand: 3,
  },
  mountain_spine: {
    id: "mountain_spine",
    displayName: "Ironback Summit",
    shortLabel: "Spine",
    playstyleTag: "Fortified Alpine",
    mechanicName: "Alpine Gales & Sheltered Tunnels",
    mechanicSummary:
      "Strong 1.4-3.6 m/s alpine gusts, zero-wind rock tunnels, and fortified high-ground bastions.",
    windMin: 1.4,
    windMax: 3.6,
    windShiftMax: 0.75,
    gorgeWindBoost: 1.0,
    tunnelWindShelter: true,
    hasUpdraftZones: false,
    geyserBoostMult: 1.0,
    barrelQuotaDuel: 4,
    barrelQuotaGrand: 6,
    mineQuotaDuel: 2,
    mineQuotaGrand: 5,
  },
};

/** Resolve the authoritative biome map specification for a theme identifier. */
export function getBiomeMapSpec(theme: ThemeId): BiomeMapSpec {
  return BIOME_MAP_CATALOG[theme] ?? BIOME_MAP_CATALOG.emerald_spire;
}

/** Ordered Elite Guild enemy archetype identifiers. */
export const ENEMY_ARCHETYPE_IDS: readonly EnemyArchetypeId[] = [
  "guild_sniper",
  "guild_demolisher",
  "guild_sapper",
] as const;

/** Distinct AI behavior, preferred loadout, mutation affinity, and visual badge metadata for Elite Guild squads. */
export const ENEMY_ARCHETYPE_CATALOG: Readonly<
  Record<EnemyArchetypeId, EnemyArchetypeDefinition>
> = {
  guild_sniper: {
    id: "guild_sniper",
    name: "Guild Sharpshooter",
    title: "Canopy Marksman",
    guild: "canopy_flyers",
    defaultSpecies: "hedgehog",
    preferredLoadout: ["gale_mortar", "seeker_firefly", "vine_grapple"],
    preferredMutations: ["optic_visor", "twin_pod"],
    accentColor: "#38bdf8",
    badgeIcon: "crosshair",
    preferHighGround: true,
    preferBridgeDemolition: false,
    preferBurrowFlank: false,
    aggression: 0.72,
    description:
      "Claims high watchtower & ridge perches for pinpoint long-range artillery strikes.",
  },
  guild_demolisher: {
    id: "guild_demolisher",
    name: "Guild Demolisher",
    title: "Ridge Breacher",
    guild: "ridge_raiders",
    defaultSpecies: "badger",
    preferredLoadout: ["gale_mortar", "spore_burst", "quake_club"],
    preferredMutations: ["rocket_pack", "predator_crest"],
    accentColor: "#f97316",
    badgeIcon: "bomb",
    preferHighGround: false,
    preferBridgeDemolition: true,
    preferBurrowFlank: false,
    aggression: 0.9,
    description:
      "Prioritizes destructible rope bridges and blast barrels to drop foes into the abyss.",
  },
  guild_sapper: {
    id: "guild_sapper",
    name: "Guild Sapper",
    title: "Burrow Flanker",
    guild: "burrow_engineers",
    defaultSpecies: "mole",
    preferredLoadout: ["gale_mortar", "burrow_bore", "quake_club"],
    preferredMutations: ["burrow_claws", "spring_paws"],
    accentColor: "#22c55e",
    badgeIcon: "drill",
    preferHighGround: false,
    preferBridgeDemolition: false,
    preferBurrowFlank: true,
    aggression: 0.86,
    description:
      "Drills straight through rock barriers and closes distance for high-knockback scatter ambushes.",
  },
};

/** Ordered 4-stage Archipelago Gauntlet progression spanning all 4 sculpted sky-island biomes. */
export const GAUNTLET_STAGES: readonly GauntletStageSpec[] = [
  {
    stageIndex: 1,
    theme: "emerald_spire",
    guild: "burrow_engineers",
    stageTitle: "Burrow Vanguard",
    guildBanner: GUILD_LORE_CATALOG.burrow_engineers.stageHeader,
    hasBoss: false,
    enemies: [
      { name: "Vanguard Sapper", species: "mole", archetype: "guild_sapper" },
      {
        name: "Spire Demolisher",
        species: "badger",
        archetype: "guild_demolisher",
      },
      {
        name: "Emerald Lookout",
        species: "hedgehog",
        archetype: "guild_sniper",
      },
    ],
  },
  {
    stageIndex: 2,
    theme: "canyon_arch",
    guild: "ridge_raiders",
    stageTitle: "Ridge Raiders",
    guildBanner: GUILD_LORE_CATALOG.ridge_raiders.stageHeader,
    hasBoss: false,
    enemies: [
      {
        name: "Canyon Demolisher",
        species: "badger",
        archetype: "guild_demolisher",
      },
      {
        name: "Redrock Marksman",
        species: "hedgehog",
        archetype: "guild_sniper",
      },
      {
        name: "Gorge Sapper",
        species: "norway_rat",
        archetype: "guild_sapper",
      },
    ],
  },
  {
    stageIndex: 3,
    theme: "twin_pillars",
    guild: "canopy_flyers",
    stageTitle: "Canopy Sentinels",
    guildBanner: GUILD_LORE_CATALOG.canopy_flyers.stageHeader,
    hasBoss: false,
    enemies: [
      {
        name: "Sky-Deck Sniper",
        species: "glider_squirrel",
        archetype: "guild_sniper",
      },
      {
        name: "Colonnade Marksman",
        species: "hedgehog",
        archetype: "guild_sniper",
      },
      {
        name: "Pillar Demolisher",
        species: "armadillo",
        archetype: "guild_demolisher",
      },
    ],
  },
  {
    stageIndex: 4,
    theme: "mountain_spine",
    guild: "ironback_citadel",
    stageTitle: "Ironback Citadel Finale",
    guildBanner: GUILD_LORE_CATALOG.ironback_citadel.stageHeader,
    hasBoss: true,
    enemies: [
      {
        name: "Citadel Sapper",
        species: "mole",
        archetype: "guild_sapper",
      },
      {
        name: "Citadel Demolisher",
        species: "armadillo",
        archetype: "guild_demolisher",
      },
    ],
  },
] as const;

/** Return the clamped 1..4 Archipelago Gauntlet stage specification. */
export function getGauntletStageSpec(stageIndex: number): GauntletStageSpec {
  const clamped = Number.isFinite(stageIndex)
    ? Math.max(1, Math.min(GAUNTLET_MAX_STAGES, Math.floor(stageIndex)))
    : 1;
  const spec = GAUNTLET_STAGES[clamped - 1];
  if (spec) return spec;
  const fallback = GAUNTLET_STAGES[0];
  if (!fallback) {
    throw new Error("GAUNTLET_STAGES catalog is empty");
  }
  return fallback;
}
