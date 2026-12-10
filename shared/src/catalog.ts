import type {
  ApexDefinition,
  ApexId,
  BotDifficulty,
  ComputedCritterStats,
  CritterState,
  EmoteDefinition,
  EmoteId,
  GadgetDefinition,
  GadgetId,
  GameMode,
  HardpointSlot,
  MapScale,
  MutationDefinition,
  MutationId,
  OverdriveGadgetId,
  RoundClockChoice,
  SpeciesDefinition,
  SpeciesId,
  StandardGadgetId,
  ThemeId,
} from "./types.js";

/** Default total rounds played in every Critter Siege match. */
export const DEFAULT_MAX_ROUNDS = 5;

/** Configurable per-round combat clock durations in seconds. */
export const ROUND_CLOCK_DURATIONS: Readonly<Record<RoundClockChoice, number>> = {
  blitz: 120,
  standard: 180,
  classic: 300,
};

/** Default per-round combat clock in seconds (2:00 Blitz pace so Overdrive hits at 1:00). */
export const DEFAULT_ROUND_DURATION_SEC = 120;

/** Final-minute Overdrive trigger window in seconds before the round clock hits 0:00. */
export const FINAL_MINUTE_WINDOW_SEC = 60;

/** Resolve effective round duration in seconds from preset clock choice or explicit override. */
export function resolveRoundDurationSec(
  roundClock?: RoundClockChoice,
  explicitSec?: number,
): number {
  if (explicitSec !== undefined && Number.isFinite(explicitSec)) {
    return Math.max(5, explicitSec);
  }
  return ROUND_CLOCK_DURATIONS[roundClock ?? "blitz"];
}

/** Default starting Siege Coins granted to every player at match start. */
export const DEFAULT_STARTING_COINS = 100;

/** Maximum equipped active ability slots per critter (Slot 1 is always free Gale Mortar). */
export const MAX_LOADOUT_SLOTS = 6;

/** Default duration in seconds for the Round 5 Stage 2 Ocean Deluge sequence. */
export const DEFAULT_FLOOD_DURATION_SEC = 7.0;

/** Final warning window in seconds on the final round where tide creeps upward. */
export const ROUND5_WARNING_WINDOW_SEC = 60;

/** Stage 1 gradual tide rise in meters over the final round warning window. */
export const ROUND5_WARNING_TIDE_RISE = 2.5;

/** Turn-1 Opening Guard damage multiplier for critters that have not yet acted in the current round. */
export const OPENING_GUARD_DAMAGE_MULT = 0.65;

/** Turn-1 Opening Guard knockback multiplier for critters that have not yet acted in the current round. */
export const OPENING_GUARD_KNOCKBACK_MULT = 0.65;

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
  const speciesMult = species === "norway_rat" ? 1.18 : 1.0;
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
  const speciesMult = species === "norway_rat" ? 1.18 : 1.0;
  const mutMult = equipped.legs === "spring_paws" ? 1.2 : 1.0;
  const rollMult = SPECIES_CATALOG[species].retreatRollBoost;
  const apexMult =
    computeApexSynergy(equipped) === "tunnel_sapper" ? 1.2 : 1.0;
  return Number(
    (base * speciesMult * mutMult * rollMult * apexMult).toFixed(4),
  );
}

/** Complete catalog of starter and Siege-Essence-unlockable species. */
export const SPECIES_CATALOG: Readonly<Record<SpeciesId, SpeciesDefinition>> = {
  mole: {
    id: "mole",
    name: "Tunnel Mole",
    description:
      "Excavation specialist whose blasts carve wider craters and deeper tunnels.",
    starter: true,
    unlockCost: 0,
    baseHp: 140,
    moveSpeed: 3.6,
    jumpImpulse: 9.8,
    carveBonus: 1.2,
    knockbackResist: 0,
    grappleReachBonus: 1.0,
    podMagnetRadius: 1.4,
    airControl: 0.35,
    retreatRollBoost: 1.0,
    meleeThorns: 0,
  },
  norway_rat: {
    id: "norway_rat",
    name: "Norway Rat",
    description:
      "Nimble scavenger with +18% move stamina, quick footing, and wider Evo Pod magnet pull.",
    starter: true,
    unlockCost: 0,
    baseHp: 130,
    moveSpeed: 4.2,
    jumpImpulse: 10.8,
    carveBonus: 1.0,
    knockbackResist: 0,
    grappleReachBonus: 1.0,
    podMagnetRadius: 2.3,
    airControl: 0.4,
    retreatRollBoost: 1.0,
    meleeThorns: 0,
  },
  badger: {
    id: "badger",
    name: "Ridge Badger",
    description:
      "Sturdy ridge brawler boasting extra base health and built-in knockback brace.",
    starter: true,
    unlockCost: 0,
    baseHp: 170,
    moveSpeed: 3.3,
    jumpImpulse: 9.6,
    carveBonus: 1.0,
    knockbackResist: 0.2,
    grappleReachBonus: 1.0,
    podMagnetRadius: 1.4,
    airControl: 0.3,
    retreatRollBoost: 1.0,
    meleeThorns: 0,
  },
  glider_squirrel: {
    id: "glider_squirrel",
    name: "Glider Squirrel",
    description:
      "Aerial acrobat with responsive mid-air steering and extended Vine Grapple reach.",
    starter: true,
    unlockCost: 0,
    baseHp: 135,
    moveSpeed: 3.8,
    jumpImpulse: 10.2,
    carveBonus: 1.0,
    knockbackResist: 0,
    grappleReachBonus: 1.15,
    podMagnetRadius: 1.4,
    airControl: 0.75,
    retreatRollBoost: 1.0,
    meleeThorns: 0,
  },
  hedgehog: {
    id: "hedgehog",
    name: "Quill Hedgehog",
    description:
      "Spined defender that punishes close-quarters attackers with razor-sharp melee thorns.",
    starter: false,
    unlockCost: 80,
    baseHp: 150,
    moveSpeed: 3.5,
    jumpImpulse: 9.8,
    carveBonus: 1.0,
    knockbackResist: 0,
    grappleReachBonus: 1.0,
    podMagnetRadius: 1.4,
    airControl: 0.35,
    retreatRollBoost: 1.0,
    meleeThorns: 18,
  },
  armadillo: {
    id: "armadillo",
    name: "Plated Armadillo",
    description:
      "Armored roller with natural blast stability and rapid retreat-roll burst speed.",
    starter: false,
    unlockCost: 110,
    baseHp: 160,
    moveSpeed: 3.5,
    jumpImpulse: 9.8,
    carveBonus: 1.0,
    knockbackResist: 0.15,
    grappleReachBonus: 1.0,
    podMagnetRadius: 1.4,
    airControl: 0.35,
    retreatRollBoost: 1.45,
    meleeThorns: 0,
  },
};

/** Complete catalog of 8 physical hardpoint mutations (2 per slot). */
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
  bramble_shell: {
    id: "bramble_shell",
    name: "Bramble Shell",
    slot: "back",
    description:
      "Thorny carapace granting +30 max HP, +20% knockback resist, and +15 melee thorns.",
    maxHpBonus: 30,
    knockbackResistBonus: 0.2,
    meleeThornsBonus: 15,
  },
  spring_paws: {
    id: "spring_paws",
    name: "Spring Paws",
    slot: "legs",
    description:
      "Coiled hind limbs boosting mobility +30%, +20% move stamina, jump impulse +22%, and halving fall damage.",
    mobilityBonus: 30,
    jumpBonus: 0.22,
    fallDamageResist: 0.5,
  },
  anchor_talons: {
    id: "anchor_talons",
    name: "Anchor Talons",
    slot: "legs",
    description:
      "Heavy cliff claws granting +40% knockback resist, +15 max HP, and slope cling.",
    knockbackResistBonus: 0.4,
    maxHpBonus: 15,
    slopeCling: true,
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
      "Reinforced digging claws adding +30% carve power, +10% brace, and retreat tunneling.",
    carveBonus: 30,
    knockbackResistBonus: 0.1,
    enablesRetreatBurrow: true,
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
  aegis_crest: {
    id: "aegis_crest",
    name: "Aegis Crest",
    slot: "crest",
    description:
      "Crystal brow plate granting +25 max HP, +25% knockback resist, and a 1-hit round shield.",
    maxHpBonus: 25,
    knockbackResistBonus: 0.25,
    roundShieldHits: 1,
  },
};

/** Apex synergy metadata for HUD badges and visual highlights. */
export const APEX_CATALOG: Readonly<Record<ApexId, ApexDefinition>> = {
  sky_bomber: {
    id: "sky_bomber",
    name: "Sky Bomber",
    description: "Glider Wings + Twin Shoulder Pod: airborne barrage specialist.",
  },
  bastion_tank: {
    id: "bastion_tank",
    name: "Bastion Tank",
    description:
      "Bramble Shell + Anchor Talons: immovable armored fortress with -10% incoming damage reduction.",
  },
  tunnel_sapper: {
    id: "tunnel_sapper",
    name: "Tunnel Sapper",
    description:
      "Burrow Claws + Spring Paws or Aegis Crest: rapid subterranean flanker with +20% retreat move distance.",
  },
  siege_sniper: {
    id: "siege_sniper",
    name: "Siege Sniper",
    description:
      "Twin Shoulder Pod + Optic Visor: pinpoint long-range demolition with +10% damage at 22m+.",
  },
  apex_hybrid: {
    id: "apex_hybrid",
    name: "Apex Hybrid",
    description:
      "3+ cross-discipline hardpoints evolved into a versatile siege predator with +10% weapon damage.",
  },
};

/** Complete arsenal of 10 standard Siege Coin abilities + 5 escalating Final-Minute Overdrive super-weapons. */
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
      "Snap-tether rope (6/round, 1/turn) that zips up cliffs or rappels safely down without ending the turn.",
    bonusLobbyOnly: false,
    unlockCost: 0,
    chargesPerRound: 6,
    startingCharges: 6,
    shopCost: 30,
    refillCost: 15,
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
  prism_wall: {
    id: "prism_wall",
    name: "Prism Wall",
    description:
      "Deploys a temporary translucent crystal barrier without ending the active turn.",
    bonusLobbyOnly: true,
    unlockCost: 90,
    chargesPerRound: 0,
    startingCharges: 2,
    shopCost: 35,
    refillCost: 20,
    turnEnding: false,
    windAffected: false,
    baseDamage: 0,
    carveRadius: 0,
    knockback: 0,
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
  mend_brew: {
    id: "mend_brew",
    name: "Mend Brew",
    description:
      "Herbal restorative tonic that heals +45 HP without ending your turn.",
    bonusLobbyOnly: false,
    unlockCost: 0,
    chargesPerRound: 2,
    startingCharges: 2,
    shopCost: 40,
    refillCost: 25,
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
  "prism_wall",
  "shock_magnet",
  "mend_brew",
] as const;

/** Ordered list of the 5 escalating Final-Minute Overdrive super-weapons (Rounds 1-5). */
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

/** Return the escalating Final-Minute Overdrive super-weapon for a given round (clamped 1..5). */
export function getOverdriveGadgetForRound(round: number): OverdriveGadgetId {
  const safeRound = Number.isFinite(round) ? Math.floor(round) : 1;
  const idx = Math.max(
    0,
    Math.min(OVERDRIVE_GADGET_IDS.length - 1, safeRound - 1),
  );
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
    equipped.back === "bramble_shell" &&
    equipped.legs === "anchor_talons"
  ) {
    return "bastion_tank";
  }
  if (
    equipped.offense === "burrow_claws" &&
    (equipped.legs === "spring_paws" || equipped.crest === "aegis_crest")
  ) {
    return "tunnel_sapper";
  }
  if (
    equipped.offense === "twin_pod" &&
    equipped.crest === "optic_visor"
  ) {
    return "siege_sniper";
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

  let maxHpBonus = 0;
  let mobilityBonus = 0;
  let carveBonusPercent = 0;
  let knockbackResistBonus = 0;
  let meleeThornsBonus = 0;
  let jumpBonus = 0;
  let fallDamageResist = 0;
  let roundShieldHits = 0;
  let enablesGlide = false;
  let slopeCling = false;
  let bonusMiniDart = false;
  let enablesRetreatBurrow = false;
  let extendedTrajectory = false;

  for (const slot of HARDPOINT_SLOTS) {
    const mutId = equipped[slot];
    if (!mutId) continue;
    const mut = MUTATION_CATALOG[mutId];
    if (!mut || mut.slot !== slot) continue;

    maxHpBonus += mut.maxHpBonus ?? 0;
    mobilityBonus += mut.mobilityBonus ?? 0;
    carveBonusPercent += mut.carveBonus ?? 0;
    knockbackResistBonus += mut.knockbackResistBonus ?? 0;
    meleeThornsBonus += mut.meleeThornsBonus ?? 0;
    jumpBonus += mut.jumpBonus ?? 0;
    fallDamageResist += mut.fallDamageResist ?? 0;
    roundShieldHits += mut.roundShieldHits ?? 0;
    if (mut.enablesGlide) enablesGlide = true;
    if (mut.slopeCling) slopeCling = true;
    if (mut.bonusMiniDart) bonusMiniDart = true;
    if (mut.enablesRetreatBurrow) enablesRetreatBurrow = true;
    if (mut.extendedTrajectory) extendedTrajectory = true;
  }

  return {
    species,
    maxHp: base.baseHp + maxHpBonus,
    moveSpeed: Number(
      (base.moveSpeed * (1 + mobilityBonus / 100)).toFixed(4),
    ),
    jumpImpulse: Number((base.jumpImpulse * (1 + jumpBonus)).toFixed(4)),
    carveMultiplier: Number(
      (base.carveBonus * (1 + carveBonusPercent / 100)).toFixed(4),
    ),
    knockbackResist: Math.min(
      0.85,
      Number((base.knockbackResist + knockbackResistBonus).toFixed(4)),
    ),
    grappleReachBonus: base.grappleReachBonus,
    podMagnetRadius: base.podMagnetRadius,
    airControl: base.airControl,
    retreatRollBoost: base.retreatRollBoost,
    meleeThorns: base.meleeThorns + meleeThornsBonus,
    fallDamageResist: Math.min(1, fallDamageResist),
    roundShieldHits,
    mobilityBonus,
    carveBonusPercent,
    enablesGlide,
    slopeCling,
    bonusMiniDart,
    enablesRetreatBurrow,
    extendedTrajectory,
    apex: computeApexSynergy(equipped),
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

/** Builds per-round charge counts for a critter's persistent equipped ability loadout. */
export function createRoundLoadoutCharges(
  loadout: readonly GadgetId[],
): Record<GadgetId, number | null> {
  const owned = new Set<GadgetId>(loadout);
  const charges = {} as Record<GadgetId, number | null>;
  for (const id of GADGET_IDS) {
    const def = GADGET_CATALOG[id];
    charges[id] = def.isOverdrive
      ? 0
      : owned.has(id)
        ? def.startingCharges
        : 0;
  }
  return charges;
}

/** Result of validating and purchasing a player's starting Siege Coin loadout. */
export interface StartingLoadoutResult {
  loadout: GadgetId[];
  remainingCoins: number;
  gadgetCharges: Record<GadgetId, number | null>;
}

const DEFAULT_STARTER_KIT: readonly GadgetId[] = [
  "gale_mortar",
  "quake_club",
  "vine_grapple",
];

/**
 * Validates and builds a critter's starting 1..6 slot loadout within a Siege Coin budget.
 * Always places free `gale_mortar` in slot 1, spends `shopCost` for valid unique standard abilities,
 * excludes Overdrive super-weapons, and falls back to the balanced starter kit
 * (`gale_mortar`, `quake_club`, `vine_grapple`) when `requested` is undefined.
 */
export function validateAndBuildStartingLoadout(
  requested: readonly GadgetId[] | undefined,
  budget: number = DEFAULT_STARTING_COINS,
): StartingLoadoutResult {
  const safeBudget = Number.isFinite(budget) ? Math.max(0, Math.floor(budget)) : DEFAULT_STARTING_COINS;
  let remainingCoins = safeBudget;
  const loadout: GadgetId[] = ["gale_mortar"];
  const seen = new Set<GadgetId>(["gale_mortar"]);

  const candidates = requested !== undefined ? requested : DEFAULT_STARTER_KIT;
  for (const rawId of candidates) {
    if (loadout.length >= MAX_LOADOUT_SLOTS) {
      break;
    }
    if (
      !Object.prototype.hasOwnProperty.call(GADGET_CATALOG, rawId) ||
      seen.has(rawId)
    ) {
      continue;
    }
    const def = GADGET_CATALOG[rawId];
    if (def.isOverdrive) {
      continue;
    }
    if (def.shopCost <= remainingCoins) {
      remainingCoins -= def.shopCost;
      loadout.push(rawId);
      seen.add(rawId);
    }
  }

  return {
    loadout,
    remainingCoins,
    gadgetCharges: createRoundLoadoutCharges(loadout),
  };
}

/** Returns true when `b` is a valid enemy target of `a` under the given match mode (`ffa` or `2v2`). */
export function isEnemyCritter(
  a: Pick<CritterState, "id" | "team">,
  b: Pick<CritterState, "id" | "team">,
  mode: GameMode,
): boolean {
  if (a.id === b.id) {
    return false;
  }
  if (mode === "2v2" && a.team !== null && b.team !== null && a.team === b.team) {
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

/** Returns true when a gadget is a non-turn-ending utility tool (e.g. Vine Grapple, Prism Wall, Mend Brew). */
export function isUtilityGadget(gadgetId: GadgetId): boolean {
  const def = GADGET_CATALOG[gadgetId];
  return def !== undefined && !def.turnEnding;
}
