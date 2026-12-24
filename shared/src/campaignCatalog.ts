import type {
  BotDifficulty,
  EnemyArchetypeId,
  GadgetId,
  GameMode,
  GuildId,
  MapScale,
  MatchCombatBonusProfile,
  MatchConfig,
  MatchPlayerSeed,
  MutationId,
  SpeciesId,
  ThemeId,
} from "./types.js";

/** Dynamic time-of-day and atmospheric lighting moods driving WorldScene & shaders. */
export type LightingMoodId =
  | "sunlit_morning"
  | "golden_hour"
  | "dawn_mist"
  | "stormfront"
  | "twilight_dusk"
  | "aurora_summit";

/** Biome-coupled atmospheric weather and ambient particle profile. */
export type WeatherModeId =
  | "clear"
  | "breeze_pollen"
  | "heat_embers"
  | "rain_squall"
  | "alpine_snow"
  | "aurora_mist";

/** Campaign difficulty tiers unlocking escalating enemy stats and reward multipliers. */
export type CampaignDifficulty = "normal" | "veteran" | "mythic";

/** Tactical gameplay mutators giving each campaign mission a distinct strategic hook. */
export type CampaignMutatorId =
  | "high_winds"
  | "volatile_barrels"
  | "updraft_surge"
  | "bounty_pods"
  | "fortified_garrison"
  | "overdrive_surge"
  | "double_gold";

/** War Chest rarity tiers awarded from campaign milestones, bounties, and level-ups. */
export type WarChestTier = "bronze" | "silver" | "gold" | "mythic";

/** Story cast speaker identifiers for briefings and non-blocking mid-battle radio comms. */
export type CampaignCharacterId =
  | "bristle"
  | "pip"
  | "bramble"
  | "zephyr"
  | "sable"
  | "titan"
  | "vex"
  | "grimtusk"
  | "scorchshell"
  | "talon";

export interface CampaignCharacterDef {
  readonly id: CampaignCharacterId;
  readonly name: string;
  readonly title: string;
  readonly species: SpeciesId;
  readonly faction: "vanguard" | "ironback";
  readonly accentColor: string;
  readonly bio: string;
}

export interface CampaignDialogueLine {
  readonly speaker: CampaignCharacterId;
  readonly text: string;
}

export interface CampaignRadioComms {
  readonly onStart: CampaignDialogueLine;
  readonly onFirstHit?: CampaignDialogueLine;
  readonly onLandmarkCollapse?: CampaignDialogueLine;
  readonly onBossPhase?: CampaignDialogueLine;
  readonly onLowHp?: CampaignDialogueLine;
  readonly onVictory: CampaignDialogueLine;
}

export type StarObjectiveKind =
  | "win_mission"
  | "hp_above_pct"
  | "max_turns"
  | "style_grade_at_least"
  | "score_kos"
  | "collect_pods"
  | "land_perfect_launch"
  | "trigger_hazard_or_collapse";

export interface CampaignStarObjective {
  readonly kind: StarObjectiveKind;
  readonly threshold: number;
  readonly label: string;
}

export interface CampaignEnemyBlueprint {
  readonly name: string;
  readonly species: SpeciesId;
  readonly archetype: EnemyArchetypeId;
  readonly hpScale?: number;
  readonly startingMutations?: readonly MutationId[];
  readonly color?: string;
}

export interface CampaignAllyBlueprint {
  readonly characterId: CampaignCharacterId;
  readonly name: string;
  readonly species: SpeciesId;
  readonly color: string;
}

export interface CampaignBossBlueprint {
  readonly name: string;
  readonly title: string;
  readonly maxHp: number;
  readonly turretHp: number;
  readonly accentColor: string;
}

export interface CampaignMissionRewards {
  readonly firstClearEssence: number;
  readonly firstClearAlloy: number;
  readonly firstClearXp: number;
  readonly firstClearChest: WarChestTier;
  readonly repeatEssence: number;
  readonly repeatAlloy: number;
  readonly repeatXp: number;
  readonly guaranteedRelicId?: string;
  readonly unlockSpecies?: SpeciesId;
}

export interface CampaignMissionSpec {
  readonly id: string;
  readonly act: 1 | 2 | 3 | 4;
  readonly indexInAct: 1 | 2 | 3 | 4 | 5 | 6;
  readonly globalIndex: number;
  readonly title: string;
  readonly subtitle: string;
  readonly locationName: string;
  readonly synopsis: string;
  readonly theme: ThemeId;
  readonly mapScale: MapScale;
  readonly seed: number;
  readonly mode: GameMode;
  readonly maxRounds: number;
  readonly baseDifficulty: BotDifficulty;
  readonly lightingMood: LightingMoodId;
  readonly weather: WeatherModeId;
  readonly mutators: readonly CampaignMutatorId[];
  readonly allies: readonly CampaignAllyBlueprint[];
  readonly enemies: readonly CampaignEnemyBlueprint[];
  readonly boss: CampaignBossBlueprint | null;
  readonly starObjectives: readonly [
    CampaignStarObjective,
    CampaignStarObjective,
    CampaignStarObjective,
  ];
  readonly briefing: readonly CampaignDialogueLine[];
  readonly radioComms: CampaignRadioComms;
  readonly epilogue: CampaignDialogueLine;
  readonly rewards: CampaignMissionRewards;
  /** Normalized world-chart island pin coordinates (`0..100` in X and Y). */
  readonly mapPos: { readonly x: number; readonly y: number };
}

export interface CampaignActSpec {
  readonly act: 1 | 2 | 3 | 4;
  readonly title: string;
  readonly subtitle: string;
  readonly theme: ThemeId;
  readonly guild: GuildId;
  readonly accentColor: string;
  readonly summary: string;
  readonly completionBonusEssence: number;
  readonly completionBonusAlloy: number;
  readonly completionChest: WarChestTier;
}

export interface CampaignMutatorDef {
  readonly id: CampaignMutatorId;
  readonly name: string;
  readonly description: string;
  readonly badgeColor: string;
}

/** Mutator catalog describing active tactical rules across campaign missions. */
export const CAMPAIGN_MUTATOR_CATALOG: Readonly<
  Record<CampaignMutatorId, CampaignMutatorDef>
> = {
  high_winds: {
    id: "high_winds",
    name: "Gale Front",
    description: "Island crosswinds blow 35% fiercer—curve your arcs or hug tunnels.",
    badgeColor: "#38bdf8",
  },
  volatile_barrels: {
    id: "volatile_barrels",
    name: "Powder Kegs",
    description: "High-yield blast barrels prime huge chain reactions across ridges.",
    badgeColor: "#f97316",
  },
  updraft_surge: {
    id: "updraft_surge",
    name: "Thermal Surge",
    description: "Rising updrafts boost high-lob volleys and aerial hops.",
    badgeColor: "#22d3ee",
  },
  bounty_pods: {
    id: "bounty_pods",
    name: "Evo Airdrops",
    description: "Extra Siege Coins & Evo Pods reward bold mid-island grabs.",
    badgeColor: "#a855f7",
  },
  fortified_garrison: {
    id: "fortified_garrison",
    name: "Iron Garrison",
    description: "Enemy squads deploy fortified (+15% carapace vitality).",
    badgeColor: "#ef4444",
  },
  overdrive_surge: {
    id: "overdrive_surge",
    name: "Overdrive Surge",
    description: "Super-weapon Overdrive charges rapidly for explosive finales.",
    badgeColor: "#facc15",
  },
  double_gold: {
    id: "double_gold",
    name: "War Chest Bounty",
    description: "Bonus starting Siege Coins (+35) to customize your Armory early.",
    badgeColor: "#10b981",
  },
};

/** Story cast roster for briefings, world map narration, and in-battle radio comms. */
export const CAMPAIGN_CHARACTERS: Readonly<
  Record<CampaignCharacterId, CampaignCharacterDef>
> = {
  bristle: {
    id: "bristle",
    name: "Capt. Bristle",
    title: "Vanguard Siege Engineer",
    species: "mole",
    faction: "vanguard",
    accentColor: "#f59e0b",
    bio: "Veteran Burrow Engineer leading the Archipelago Liberation Flotilla.",
  },
  pip: {
    id: "pip",
    name: "Pip 'Sparkplug'",
    title: "Master Siege Forger",
    species: "norway_rat",
    faction: "vanguard",
    accentColor: "#38bdf8",
    bio: "Fast-talking tinkerer who refits salvaged Forge Alloy into Mk.V cannons.",
  },
  bramble: {
    id: "bramble",
    name: "Bramble Ironpaw",
    title: "Ridge Demolitionist",
    species: "badger",
    faction: "vanguard",
    accentColor: "#22c55e",
    bio: "Gruff ridge brawler who measures friendships in crater diameter.",
  },
  zephyr: {
    id: "zephyr",
    name: "Zephyr Swiftail",
    title: "Canopy Wind-Reader",
    species: "glider_squirrel",
    faction: "vanguard",
    accentColor: "#fb7185",
    bio: "Fearless sky-scout who rides twin-pillar thermals ahead of every volley.",
  },
  sable: {
    id: "sable",
    name: "Sable Quillshot",
    title: "Redrock Sharpshooter",
    species: "hedgehog",
    faction: "vanguard",
    accentColor: "#eab308",
    bio: "Precision marksman captured in Sunscorch Gorge—never misses twice.",
  },
  titan: {
    id: "titan",
    name: "Titan Rollplate",
    title: "Bastion Vanguard",
    species: "armadillo",
    faction: "vanguard",
    accentColor: "#c084fc",
    bio: "Armored colossus of the Sanctuary decks who shatters siege lines head-on.",
  },
  vex: {
    id: "vex",
    name: "Commander Vex",
    title: "Warlord of the Shattered Crown",
    species: "armadillo",
    faction: "ironback",
    accentColor: "#ef4444",
    bio: "Ruthless architect of the Ironback blockade seizing every archipelago beacon.",
  },
  grimtusk: {
    id: "grimtusk",
    name: "Warden Grimtusk",
    title: "Emerald Blockade Captain",
    species: "badger",
    faction: "ironback",
    accentColor: "#f97316",
    bio: "Commander of the prototype Ironback siege barge guarding Emerald Bastion.",
  },
  scorchshell: {
    id: "scorchshell",
    name: "Capt. Scorchshell",
    title: "Sunscorch Corsair",
    species: "norway_rat",
    faction: "ironback",
    accentColor: "#fb7185",
    bio: "Pyromaniac canyon raider wiring redrock bridges with volatile powder.",
  },
  talon: {
    id: "talon",
    name: "Sky-Marshal Talon",
    title: "Colonnade Usurper",
    species: "glider_squirrel",
    faction: "ironback",
    accentColor: "#38bdf8",
    bio: "Renegade aerial tactician commanding the Thunder Citadel over Twin Pillars.",
  },
};

/** 4 Story Acts spanning all 4 sculpted sky-island biomes (24 missions, 72 stars). */
export const CAMPAIGN_ACTS: readonly CampaignActSpec[] = [
  {
    act: 1,
    title: "Act I: The Breaking of the Truce",
    subtitle: "Emerald Bastion",
    theme: "emerald_spire",
    guild: "burrow_engineers",
    accentColor: "#22c55e",
    summary:
      "Ironback blockade barges have seized the Emerald Windmills. Rally the Burrow Vanguard, reclaim the coastal spans, and smash Warden Grimtusk's Siege Engine.",
    completionBonusEssence: 120,
    completionBonusAlloy: 90,
    completionChest: "gold",
  },
  {
    act: 2,
    title: "Act II: Bridges of Ash",
    subtitle: "Sunscorch Gorge",
    theme: "canyon_arch",
    guild: "ridge_raiders",
    accentColor: "#f97316",
    summary:
      "Push across the windswept redrock chasms of Sunscorch Gorge, sever the Ridge Raiders' powder convoys, rescue Sable Quillshot, and topple Captain Scorchshell.",
    completionBonusEssence: 160,
    completionBonusAlloy: 130,
    completionChest: "gold",
  },
  {
    act: 3,
    title: "Act III: Crown of the Updraft",
    subtitle: "Sanctuary Colonnade",
    theme: "twin_pillars",
    guild: "canopy_flyers",
    accentColor: "#38bdf8",
    summary:
      "Ascend the two-story Moon-Well sky-decks, master vertical updraft artillery, ally with Titan Rollplate, and claim the Sky-Charts from Sky-Marshal Talon.",
    completionBonusEssence: 210,
    completionBonusAlloy: 175,
    completionChest: "mythic",
  },
  {
    act: 4,
    title: "Act IV: The Shattered Crown",
    subtitle: "Ironback Summit",
    theme: "mountain_spine",
    guild: "ironback_citadel",
    accentColor: "#f59e0b",
    summary:
      "Storm the snow-swept Dragon's Backbone Ridge, pierce the sheltered rib-tunnels, and dethrone Commander Vex aboard the Emperor Ironback Dreadnought under the alpine aurora.",
    completionBonusEssence: 320,
    completionBonusAlloy: 260,
    completionChest: "mythic",
  },
] as const;

/** Difficulty scaling multipliers for Campaign Veteran and Mythic runs. */
export const CAMPAIGN_DIFFICULTY_CONFIG: Readonly<
  Record<
    CampaignDifficulty,
    {
      readonly label: string;
      readonly enemyHpMult: number;
      readonly bossHpMult: number;
      readonly rewardMult: number;
      readonly difficultyShift: number;
      readonly description: string;
    }
  >
> = {
  normal: {
    label: "Story",
    enemyHpMult: 1.0,
    bossHpMult: 1.0,
    rewardMult: 1.0,
    difficultyShift: 0,
    description: "Balanced story pacing with generous tactical breathing room.",
  },
  veteran: {
    label: "Veteran",
    enemyHpMult: 1.18,
    bossHpMult: 1.25,
    rewardMult: 1.35,
    difficultyShift: 1,
    description: "+18% rival HP, sharper AI aim, and +35% Essence, Alloy & XP.",
  },
  mythic: {
    label: "Mythic",
    enemyHpMult: 1.38,
    bossHpMult: 1.5,
    rewardMult: 1.75,
    difficultyShift: 2,
    description: "+38% rival HP, Grandmaster tactics, and +75% endgame rewards.",
  },
};

const BOT_DIFF_ORDER: readonly BotDifficulty[] = [
  "casual",
  "tactical",
  "veteran",
  "grandmaster",
];

function shiftBotDifficulty(
  base: BotDifficulty,
  delta: number,
): BotDifficulty {
  const idx = BOT_DIFF_ORDER.indexOf(base);
  const clamped = Math.max(
    0,
    Math.min(BOT_DIFF_ORDER.length - 1, (idx >= 0 ? idx : 1) + delta),
  );
  return BOT_DIFF_ORDER[clamped] ?? "tactical";
}

/** Complete 24-mission, 4-act Shattered Archipelago story campaign. */
export const CAMPAIGN_MISSIONS: readonly CampaignMissionSpec[] = [
  // ═══════════════════════════════════════════════════════════════════════
  // ACT I — EMERALD BASTION: THE BREAKING OF THE TRUCE (Missions 1–6)
  // ═══════════════════════════════════════════════════════════════════════
  {
    id: "m1_1",
    act: 1,
    indexInAct: 1,
    globalIndex: 1,
    title: "Windmill Watch",
    subtitle: "Reclaim the Coastal Beacon",
    locationName: "South Mill Terrace",
    synopsis:
      "Ironback scouts seized the Emerald Windmill at dawn. Clear the landing ridge and relight the first Archipelago beacon.",
    theme: "emerald_spire",
    mapScale: "duel",
    seed: 10101,
    mode: "ffa",
    maxRounds: 1,
    baseDifficulty: "casual",
    lightingMood: "dawn_mist",
    weather: "breeze_pollen",
    mutators: ["double_gold"],
    allies: [],
    enemies: [
      { name: "Blockade Scout", species: "norway_rat", archetype: "guild_sapper", hpScale: 0.72 },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Claim the South Mill Terrace" },
      { kind: "hp_above_pct", threshold: 50, label: "Finish with 50%+ Vitality" },
      { kind: "land_perfect_launch", threshold: 1, label: "Land 1 Sweet-Spot Launch" },
    ],
    briefing: [
      {
        speaker: "bristle",
        text: "Dawn mist's lifting, Commander! Ironback scouts grabbed our coastal windmill while the truce bell was still ringing.",
      },
      {
        speaker: "pip",
        text: "I packed an extra pouch of Siege Coins in your kit—test the wind, hold to stretch your arc, and knock 'em into the surf!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "bristle",
        text: "Hold LMB to stretch your ballistic arc. Aim near the cliff rim to send that scout swimming!",
      },
      onFirstHit: {
        speaker: "pip",
        text: "Direct rattle! That's the Siege Forge calibration singing!",
      },
      onVictory: {
        speaker: "bristle",
        text: "Windmill beacon lit! The Archipelago knows the Vanguard is awake.",
      },
    },
    epilogue: {
      speaker: "pip",
      text: "Salvaged good Forge Alloy from their mortar crates! Pop into the War Room anytime to upgrade your arsenal.",
    },
    rewards: {
      firstClearEssence: 45,
      firstClearAlloy: 35,
      firstClearXp: 110,
      firstClearChest: "bronze",
      repeatEssence: 18,
      repeatAlloy: 14,
      repeatXp: 55,
    },
    mapPos: { x: 11, y: 74 },
  },
  {
    id: "m1_2",
    act: 1,
    indexInAct: 2,
    globalIndex: 2,
    title: "The Sunken Aqueduct",
    subtitle: "Tunnel & Barrel Ambush",
    locationName: "Mossgate Cavern",
    synopsis:
      "Two Ironback sappers are rigging powder barrels along the cliffside bridge. Turn their own explosives against them.",
    theme: "emerald_spire",
    mapScale: "duel",
    seed: 10207,
    mode: "ffa",
    maxRounds: 1,
    baseDifficulty: "casual",
    lightingMood: "sunlit_morning",
    weather: "breeze_pollen",
    mutators: ["volatile_barrels"],
    allies: [],
    enemies: [
      { name: "Tunnel Sapper", species: "mole", archetype: "guild_sapper", hpScale: 0.78 },
      { name: "Barrel Runner", species: "norway_rat", archetype: "guild_demolisher", hpScale: 0.78 },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Clear Mossgate Cavern" },
      { kind: "trigger_hazard_or_collapse", threshold: 1, label: "Detonate a Barrel or Collapse a Bridge" },
      { kind: "style_grade_at_least", threshold: 2, label: "Achieve Style Grade A or Higher" },
    ],
    briefing: [
      {
        speaker: "bramble",
        text: "Two Ironback rats are stacking powder kegs beside our rope span. One clean spark will chain the whole ridge!",
      },
      {
        speaker: "bristle",
        text: "Watch the tunnels beneath the spire—Mole sappers love flanking from cover.",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "bramble",
        text: "Spot those crimson powder barrels? Clip one and watch the fireworks!",
      },
      onLandmarkCollapse: {
        speaker: "bramble",
        text: "HA! Now THAT is proper Ridge Badger engineering!",
      },
      onVictory: {
        speaker: "bristle",
        text: "Aqueduct secure. Every fallen crate feeds our Forge.",
      },
    },
    epilogue: {
      speaker: "bramble",
      text: "You've got an eye for chain reactions, Commander. Let's push up to the Grand Courtyard!",
    },
    rewards: {
      firstClearEssence: 55,
      firstClearAlloy: 42,
      firstClearXp: 135,
      firstClearChest: "bronze",
      repeatEssence: 22,
      repeatAlloy: 16,
      repeatXp: 65,
    },
    mapPos: { x: 18, y: 63 },
  },
  {
    id: "m1_3",
    act: 1,
    indexInAct: 3,
    globalIndex: 3,
    title: "Millstone Crossfire",
    subtitle: "2v2 Allied Courtyard Defense",
    locationName: "Emerald Bastion Courtyard",
    synopsis:
      "Zephyr Swiftail swoops in to fight at your side! Hold the Bastion courtyard against a coordinated Ridge & Burrow raid.",
    theme: "emerald_spire",
    mapScale: "grand",
    seed: 10319,
    mode: "2v2",
    maxRounds: 1,
    baseDifficulty: "tactical",
    lightingMood: "sunlit_morning",
    weather: "breeze_pollen",
    mutators: ["bounty_pods"],
    allies: [
      { characterId: "zephyr", name: "Zephyr Swiftail", species: "glider_squirrel", color: "#38bdf8" },
    ],
    enemies: [
      { name: "Bastion Breacher", species: "badger", archetype: "guild_demolisher", hpScale: 0.9 },
      { name: "Courtyard Marksman", species: "hedgehog", archetype: "guild_sniper", hpScale: 0.85 },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Hold Emerald Bastion with Zephyr" },
      { kind: "collect_pods", threshold: 1, label: "Grab 1+ Evo Pod Supply Drop" },
      { kind: "hp_above_pct", threshold: 60, label: "Finish with 60%+ Vitality" },
    ],
    briefing: [
      {
        speaker: "zephyr",
        text: "Saw your signal flare from three islands over! Mind if I take the high wing on this skirmish?",
      },
      {
        speaker: "bristle",
        text: "2v2 formation! Snatch Evo Pods as they chute down to mutate mid-battle.",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "zephyr",
        text: "I'll flush 'em off the watchtower—you crack the bastion wall!",
      },
      onFirstHit: {
        speaker: "zephyr",
        text: "Clean strike! Keep the pressure pinned on their sniper!",
      },
      onVictory: {
        speaker: "zephyr",
        text: "Best flying partner I've had all season! Onward to the breach!",
      },
    },
    epilogue: {
      speaker: "zephyr",
      text: "My scouts spotted Grimtusk's fortress barge anchored north of the spire. We'll need sharper gear!",
    },
    rewards: {
      firstClearEssence: 65,
      firstClearAlloy: 50,
      firstClearXp: 165,
      firstClearChest: "silver",
      repeatEssence: 26,
      repeatAlloy: 20,
      repeatXp: 78,
    },
    mapPos: { x: 24, y: 76 },
  },
  {
    id: "m1_4",
    act: 1,
    indexInAct: 4,
    globalIndex: 4,
    title: "Sapper's Breach",
    subtitle: "Fortified Watchtower Assault",
    locationName: "Old Gatehouse Ridge",
    synopsis:
      "Ironback watchtowers overlook the central span. Topple their elevated sniper nests and claim the eastern causeway.",
    theme: "emerald_spire",
    mapScale: "grand",
    seed: 10429,
    mode: "ffa",
    maxRounds: 1,
    baseDifficulty: "tactical",
    lightingMood: "golden_hour",
    weather: "breeze_pollen",
    mutators: ["fortified_garrison"],
    allies: [],
    enemies: [
      { name: "Tower Lookout", species: "hedgehog", archetype: "guild_sniper", hpScale: 0.9, startingMutations: ["optic_visor"] },
      { name: "Gate Sapper", species: "mole", archetype: "guild_sapper", hpScale: 0.92 },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Breach the Gatehouse Ridge" },
      { kind: "max_turns", threshold: 8, label: "Win within 8 Turns" },
      { kind: "style_grade_at_least", threshold: 2, label: "Achieve Style Grade A or Higher" },
    ],
    briefing: [
      {
        speaker: "bristle",
        text: "Golden hour shadows are stretching across the Gatehouse. Their Hedgehog lookout holds an Optic Visor on the high deck.",
      },
      {
        speaker: "pip",
        text: "Either blow the tower base straight out from under him, or use Burrow Bore right through the ridge wall!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "bristle",
        text: "Use Retreat Brace [F] if you end exposed—cuts knockback by 40%!",
      },
      onLandmarkCollapse: {
        speaker: "pip",
        text: "Timber!! Look at that lookout tumble off the splintered deck!",
      },
      onVictory: {
        speaker: "bristle",
        text: "Gatehouse breached! Only the storm breakwater stands before Grimtusk.",
      },
    },
    epilogue: {
      speaker: "bristle",
      text: "Check your Commander Talents—your field mastery is opening real tactical branches now.",
    },
    rewards: {
      firstClearEssence: 72,
      firstClearAlloy: 58,
      firstClearXp: 190,
      firstClearChest: "silver",
      repeatEssence: 28,
      repeatAlloy: 22,
      repeatXp: 88,
    },
    mapPos: { x: 29, y: 58 },
  },
  {
    id: "m1_5",
    act: 1,
    indexInAct: 5,
    globalIndex: 5,
    title: "Gale of the Spire",
    subtitle: "Squall-Front Artillery Duel",
    locationName: "Stormbreak Cliffs",
    synopsis:
      "A fierce coastal squall rolls across Emerald Spire! Out-shoot Grimtusk's elite honor guard through rain and crosswinds.",
    theme: "emerald_spire",
    mapScale: "grand",
    seed: 10537,
    mode: "2v2",
    maxRounds: 1,
    baseDifficulty: "tactical",
    lightingMood: "stormfront",
    weather: "rain_squall",
    mutators: ["high_winds", "overdrive_surge"],
    allies: [
      { characterId: "bramble", name: "Bramble Ironpaw", species: "badger", color: "#22c55e" },
    ],
    enemies: [
      { name: "Squall Demolisher", species: "badger", archetype: "guild_demolisher", hpScale: 1.0, startingMutations: ["rocket_pack"] },
      { name: "Storm Sapper", species: "armadillo", archetype: "guild_sapper", hpScale: 1.0 },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Break the Stormbreak Honor Guard" },
      { kind: "score_kos", threshold: 2, label: "Score 2 Direct KOs Yourself" },
      { kind: "hp_above_pct", threshold: 50, label: "Survive with 50%+ Vitality" },
    ],
    briefing: [
      {
        speaker: "bramble",
        text: "Rain's slicking the cliffs and the gale's howling! Good—makes their powder wet while mine burns hot!",
      },
      {
        speaker: "bristle",
        text: "Switch to Flat Direct shots [C] when crosswinds spike, or aim upwind on high lobs!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "bramble",
        text: "Stick close to the ridge lee—and save Overdrive for a multi-hit smash!",
      },
      onLowHp: {
        speaker: "pip",
        text: "Armor's smoking! Grab a Mend Brew from the Armory [B] before the next volley!",
      },
      onVictory: {
        speaker: "bramble",
        text: "Stormbreak cleared! Grimtusk's Dreadnought barge is dead ahead!",
      },
    },
    epilogue: {
      speaker: "vex",
      text: "[INTERCEPT] So the Burrow remnants still bite. Grimtusk—crush them beneath the prototype carapace.",
    },
    rewards: {
      firstClearEssence: 85,
      firstClearAlloy: 68,
      firstClearXp: 220,
      firstClearChest: "silver",
      repeatEssence: 32,
      repeatAlloy: 26,
      repeatXp: 100,
    },
    mapPos: { x: 22, y: 45 },
  },
  {
    id: "m1_6",
    act: 1,
    indexInAct: 6,
    globalIndex: 6,
    title: "Warden Grimtusk's Bastion",
    subtitle: "Act I Boss Siege",
    locationName: "Emerald Citadel Crown",
    synopsis:
      "Confront Warden Grimtusk's prototype Vanguard Dreadnought! Shatter both shell mortar turrets to expose its armored core.",
    theme: "emerald_spire",
    mapScale: "grand",
    seed: 10661,
    mode: "gauntlet",
    maxRounds: 1,
    baseDifficulty: "tactical",
    lightingMood: "twilight_dusk",
    weather: "breeze_pollen",
    mutators: ["overdrive_surge", "bounty_pods"],
    allies: [
      { characterId: "zephyr", name: "Zephyr Swiftail", species: "glider_squirrel", color: "#38bdf8" },
    ],
    enemies: [
      { name: "Grimtusk's Sapper", species: "mole", archetype: "guild_sapper", hpScale: 0.85 },
    ],
    boss: {
      name: "Vanguard Ironback Mk.I",
      title: "Warden Grimtusk's Siege Prototype",
      maxHp: 280,
      turretHp: 65,
      accentColor: "#f59e0b",
    },
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Destroy the Vanguard Ironback Mk.I" },
      { kind: "hp_above_pct", threshold: 45, label: "Finish with 45%+ Vitality" },
      { kind: "style_grade_at_least", threshold: 3, label: "Achieve Style Grade S or Higher" },
    ],
    briefing: [
      {
        speaker: "grimtusk",
        text: "Welcome to Twilight Crown, little diggers! Meet the Ironback Mk.I—twin brass mortars and six tons of bolted carapace!",
      },
      {
        speaker: "bristle",
        text: "Focus fire on the Left and Right Shell Turrets first! Breaking both exposes the core for 1.35× damage!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "bristle",
        text: "Watch the glowing bombardment rings—reposition out of red zones during Retreat!",
      },
      onBossPhase: {
        speaker: "grimtusk",
        text: "Crack my brass plating, will you?! Full furnace pressure—SEISMIC SLAM!",
      },
      onVictory: {
        speaker: "bristle",
        text: "THE PROTOTYPE IS DOWN! Emerald Bastion is free—set sails for Sunscorch Gorge!",
      },
    },
    epilogue: {
      speaker: "pip",
      text: "Look what tumbled out of Grimtusk's vault—a genuine Archipelago Relic and a Gold War Chest! Act II: Sunscorch Gorge is open!",
    },
    rewards: {
      firstClearEssence: 140,
      firstClearAlloy: 110,
      firstClearXp: 340,
      firstClearChest: "gold",
      guaranteedRelicId: "windcaller_compass",
      repeatEssence: 48,
      repeatAlloy: 38,
      repeatXp: 150,
    },
    mapPos: { x: 31, y: 34 },
  },

  // ═══════════════════════════════════════════════════════════════════════
  // ACT II — SUNSCORCH GORGE: BRIDGES OF ASH (Missions 7–12)
  // ═══════════════════════════════════════════════════════════════════════
  {
    id: "m2_1",
    act: 2,
    indexInAct: 1,
    globalIndex: 7,
    title: "Chasm Toll",
    subtitle: "Redrock Bridge Demolition",
    locationName: "West Arch Span",
    synopsis:
      "The Ridge Raiders hold the high rope crossings of Sunscorch Gorge. Cut their bridges and ride the canyon crosswind.",
    theme: "canyon_arch",
    mapScale: "duel",
    seed: 20113,
    mode: "ffa",
    maxRounds: 1,
    baseDifficulty: "tactical",
    lightingMood: "sunlit_morning",
    weather: "heat_embers",
    mutators: ["high_winds"],
    allies: [],
    enemies: [
      { name: "Toll Breacher", species: "badger", archetype: "guild_demolisher", hpScale: 0.95 },
      { name: "Chasm Rat", species: "norway_rat", archetype: "guild_sapper", hpScale: 0.9 },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Seize the West Arch Span" },
      { kind: "trigger_hazard_or_collapse", threshold: 1, label: "Drop a Bridge or Trigger a Barrel" },
      { kind: "land_perfect_launch", threshold: 2, label: "Land 2 Sweet-Spot Launches" },
    ],
    briefing: [
      {
        speaker: "bramble",
        text: "Sunscorch Gorge! Careful in the central chasm—canyon crosswinds hit 1.35× harder between the redrock walls.",
      },
      {
        speaker: "scorchshell",
        text: "Pay the iron toll or swim in the boiling basin, Vanguard!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "bristle",
        text: "The central chasm funnels wind sideways—check the compass needle before firing!",
      },
      onLandmarkCollapse: {
        speaker: "pip",
        text: "SNAPPED THE CABLES! Long drop down to the canyon cove!",
      },
      onVictory: {
        speaker: "bramble",
        text: "Bridgehead secured! Now let's track down their powder convoy.",
      },
    },
    epilogue: {
      speaker: "zephyr",
      text: "Caught a distress glint from the twin arches—Sable Quillshot is pinned down ahead!",
    },
    rewards: {
      firstClearEssence: 80,
      firstClearAlloy: 68,
      firstClearXp: 230,
      firstClearChest: "bronze",
      repeatEssence: 34,
      repeatAlloy: 28,
      repeatXp: 110,
    },
    mapPos: { x: 42, y: 74 },
  },
  {
    id: "m2_2",
    act: 2,
    indexInAct: 2,
    globalIndex: 8,
    title: "Powder Keg Express",
    subtitle: "Volatile Canyon Supply Chain",
    locationName: "Redrock Munitions Mesa",
    synopsis:
      "Scorchshell's munitions mesa is packed with volatile kegs. Detonate their stockpiles and break their sapper escort.",
    theme: "canyon_arch",
    mapScale: "grand",
    seed: 20227,
    mode: "ffa",
    maxRounds: 1,
    baseDifficulty: "tactical",
    lightingMood: "golden_hour",
    weather: "heat_embers",
    mutators: ["volatile_barrels", "double_gold"],
    allies: [],
    enemies: [
      { name: "Powder Sapper", species: "norway_rat", archetype: "guild_sapper", hpScale: 0.95 },
      { name: "Mesa Demolisher", species: "badger", archetype: "guild_demolisher", hpScale: 1.0 },
      { name: "Ash Lookout", species: "hedgehog", archetype: "guild_sniper", hpScale: 0.9 },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Destroy the Munitions Escort" },
      { kind: "trigger_hazard_or_collapse", threshold: 2, label: "Trigger 2+ Hazard Chains or Collapses" },
      { kind: "style_grade_at_least", threshold: 3, label: "Achieve Style Grade S or Higher" },
    ],
    briefing: [
      {
        speaker: "pip",
        text: "Every ledge up there is lined with crimson kegs! One Spore Scatter volley could light the whole mesa like New Year's!",
      },
      {
        speaker: "bristle",
        text: "Stay out of barrel blast radius yourself—those chain reactions don't pick favorites.",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "pip",
        text: "Extra Siege Coins loaded—grab Spore Burst or Seeker Firefly from the Armory [B]!",
      },
      onFirstHit: {
        speaker: "bramble",
        text: "BOOM! Hear that redrock echo?!",
      },
      onVictory: {
        speaker: "pip",
        text: "Stockpile vaporized—and look at all that gleaming Forge Alloy!",
      },
    },
    epilogue: {
      speaker: "bristle",
      text: "With their forward ammo blown, we can break right through to Sable's ridge!",
    },
    rewards: {
      firstClearEssence: 92,
      firstClearAlloy: 78,
      firstClearXp: 260,
      firstClearChest: "silver",
      repeatEssence: 38,
      repeatAlloy: 32,
      repeatXp: 125,
    },
    mapPos: { x: 48, y: 60 },
  },
  {
    id: "m2_3",
    act: 2,
    indexInAct: 3,
    globalIndex: 9,
    title: "Twin-Arch Sniper Alley",
    subtitle: "Rescue Sable Quillshot",
    locationName: "Sable's Overlook",
    synopsis:
      "Fight side-by-side with Quill Hedgehog ace Sable Quillshot under soaring redrock arches to break her captors' encirclement!",
    theme: "canyon_arch",
    mapScale: "grand",
    seed: 20341,
    mode: "2v2",
    maxRounds: 1,
    baseDifficulty: "tactical",
    lightingMood: "golden_hour",
    weather: "heat_embers",
    mutators: ["high_winds", "bounty_pods"],
    allies: [
      { characterId: "sable", name: "Sable Quillshot", species: "hedgehog", color: "#eab308" },
    ],
    enemies: [
      { name: "Canyon Jailer", species: "armadillo", archetype: "guild_demolisher", hpScale: 1.05, startingMutations: ["amber_shell"] },
      { name: "Arch Sniper", species: "hedgehog", archetype: "guild_sniper", hpScale: 0.95, startingMutations: ["optic_visor"] },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Break Sable's Encirclement" },
      { kind: "hp_above_pct", threshold: 55, label: "Finish with 55%+ Vitality" },
      { kind: "max_turns", threshold: 9, label: "Win within 9 Turns" },
    ],
    briefing: [
      {
        speaker: "sable",
        text: "About time the Vanguard climbed these arches! Spot the armored Jailer below—I'll pin their sniper if you crack his shell!",
      },
      {
        speaker: "bristle",
        text: "Free Sable here and the Quill Hedgehog joins our permanent playable roster!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "sable",
        text: "Direct hits earn +15% precision bonus with my quills. Watch how it's done!",
      },
      onFirstHit: {
        speaker: "sable",
        text: "Dead center! That's the form I like to see.",
      },
      onVictory: {
        speaker: "sable",
        text: "Debt repaid—my quills fly with the Vanguard from here to Ironback Summit!",
      },
    },
    epilogue: {
      speaker: "sable",
      text: "Quill Hedgehog unlocked for your squad! Scorchshell's main convoy is staging behind the geyser vents.",
    },
    rewards: {
      firstClearEssence: 110,
      firstClearAlloy: 90,
      firstClearXp: 300,
      firstClearChest: "gold",
      unlockSpecies: "hedgehog",
      repeatEssence: 44,
      repeatAlloy: 36,
      repeatXp: 140,
    },
    mapPos: { x: 55, y: 71 },
  },
  {
    id: "m2_4",
    act: 2,
    indexInAct: 4,
    globalIndex: 10,
    title: "Thermal Geyser Ambush",
    subtitle: "High-Arc Canyon Warfare",
    locationName: "Steamvent Basin",
    synopsis:
      "Steam geysers erupt 25% higher across the sun-baked canyon floor. Use vertical vantage and thermal launches to outflank three raiders.",
    theme: "canyon_arch",
    mapScale: "grand",
    seed: 20459,
    mode: "ffa",
    maxRounds: 1,
    baseDifficulty: "veteran",
    lightingMood: "dawn_mist",
    weather: "heat_embers",
    mutators: ["updraft_surge", "volatile_barrels"],
    allies: [],
    enemies: [
      { name: "Geyser Stalker", species: "glider_squirrel", archetype: "guild_sniper", hpScale: 1.0 },
      { name: "Basin Breacher", species: "badger", archetype: "guild_demolisher", hpScale: 1.05 },
      { name: "Vent Sapper", species: "mole", archetype: "guild_sapper", hpScale: 0.95 },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Clear Steamvent Basin" },
      { kind: "score_kos", threshold: 3, label: "Eliminate All 3 Raiders" },
      { kind: "collect_pods", threshold: 1, label: "Collect 1+ Evo Pod" },
    ],
    briefing: [
      {
        speaker: "sable",
        text: "Thermal geysers in this basin launch critters clear onto the upper mesa. Don't get caught near the rim!",
      },
      {
        speaker: "bramble",
        text: "Knock a raider onto a live geyser and gravity does the rest!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "sable",
        text: "Stay mobile—three raiders means crossfire from every ridge.",
      },
      onLowHp: {
        speaker: "bristle",
        text: "Take cover inside a crater or pop Mend Brew—don't drop now!",
      },
      onVictory: {
        speaker: "sable",
        text: "Basin quiet. Nothing left between us and the Ash Convoy.",
      },
    },
    epilogue: {
      speaker: "pip",
      text: "Picked up charred schematics from their geyser rigs—your Forge Alloy reserves are looking stout!",
    },
    rewards: {
      firstClearEssence: 105,
      firstClearAlloy: 88,
      firstClearXp: 310,
      firstClearChest: "silver",
      repeatEssence: 42,
      repeatAlloy: 35,
      repeatXp: 145,
    },
    mapPos: { x: 52, y: 47 },
  },
  {
    id: "m2_5",
    act: 2,
    indexInAct: 5,
    globalIndex: 11,
    title: "The Ash Convoy",
    subtitle: "Dusk Fortification Siege",
    locationName: "Scorchwall Crossing",
    synopsis:
      "Scorchshell's armored convoy guards the final redrock bridge at dusk. Smash their fortified watchtowers before Overdrive ignites!",
    theme: "canyon_arch",
    mapScale: "grand",
    seed: 20573,
    mode: "2v2",
    maxRounds: 1,
    baseDifficulty: "veteran",
    lightingMood: "twilight_dusk",
    weather: "heat_embers",
    mutators: ["fortified_garrison", "overdrive_surge"],
    allies: [
      { characterId: "bramble", name: "Bramble Ironpaw", species: "badger", color: "#22c55e" },
    ],
    enemies: [
      { name: "Convoy Captain", species: "armadillo", archetype: "guild_demolisher", hpScale: 1.12, startingMutations: ["iron_horn", "amber_shell"] },
      { name: "Dusk Sharpshooter", species: "hedgehog", archetype: "guild_sniper", hpScale: 1.02, startingMutations: ["optic_visor"] },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Smash the Ash Convoy" },
      { kind: "style_grade_at_least", threshold: 3, label: "Achieve Style Grade S or Higher" },
      { kind: "hp_above_pct", threshold: 50, label: "Finish with 50%+ Vitality" },
    ],
    briefing: [
      {
        speaker: "bramble",
        text: "Lanterns are lit across Scorchwall! Their Convoy Captain bolted on Iron Horn & Amber Shell—bring heavy artillery!",
      },
      {
        speaker: "bristle",
        text: "Overdrive Surge is live—hang tight until Cycle 4 or equip the Stormcaller Coil to unleash hell early!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "bramble",
        text: "Break their towers, blow the bridges, leave zero footing!",
      },
      onFirstHit: {
        speaker: "bramble",
        text: "Sparks flying off that shell! Pour it on!",
      },
      onVictory: {
        speaker: "bristle",
        text: "Convoy shattered! Scorchshell has nowhere left to run!",
      },
    },
    epilogue: {
      speaker: "scorchshell",
      text: "[INTERCEPT] You burned my bridges?! Fine—come meet the Ember Dreadnought under the storm clouds!",
    },
    rewards: {
      firstClearEssence: 118,
      firstClearAlloy: 96,
      firstClearXp: 345,
      firstClearChest: "silver",
      repeatEssence: 46,
      repeatAlloy: 38,
      repeatXp: 160,
    },
    mapPos: { x: 44, y: 36 },
  },
  {
    id: "m2_6",
    act: 2,
    indexInAct: 6,
    globalIndex: 12,
    title: "Scorchshell's Ember Dreadnought",
    subtitle: "Act II Boss Siege",
    locationName: "Cinder Crown Gorge",
    synopsis:
      "Captain Scorchshell unleashes a flame-tempered Ironback Dreadnought across the burning redrock chasm! Break its turrets and extinguish the Raiders.",
    theme: "canyon_arch",
    mapScale: "grand",
    seed: 20693,
    mode: "gauntlet",
    maxRounds: 1,
    baseDifficulty: "veteran",
    lightingMood: "stormfront",
    weather: "heat_embers",
    mutators: ["volatile_barrels", "overdrive_surge"],
    allies: [
      { characterId: "sable", name: "Sable Quillshot", species: "hedgehog", color: "#eab308" },
    ],
    enemies: [
      { name: "Ember Sapper", species: "norway_rat", archetype: "guild_sapper", hpScale: 0.95 },
      { name: "Cinder Breacher", species: "badger", archetype: "guild_demolisher", hpScale: 0.95 },
    ],
    boss: {
      name: "Ember Dreadnought",
      title: "Capt. Scorchshell's Pyro-Carapace",
      maxHp: 360,
      turretHp: 80,
      accentColor: "#f97316",
    },
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Defeat the Ember Dreadnought" },
      { kind: "hp_above_pct", threshold: 40, label: "Finish with 40%+ Vitality" },
      { kind: "style_grade_at_least", threshold: 3, label: "Achieve Style Grade S or Higher" },
    ],
    briefing: [
      {
        speaker: "scorchshell",
        text: "Welcome to Cinder Crown! My twin furnace mortars will turn your little island into glass!",
      },
      {
        speaker: "sable",
        text: "Target the shell turrets first, Commander—once both pop, my Quill Volley will shred the exposed core!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "sable",
        text: "Keep moving out of the orange telegraph rings—and use the redrock arch for cover!",
      },
      onBossPhase: {
        speaker: "scorchshell",
        text: "REDLINE THE BOILERS! Drop every seismic shell on their heads!",
      },
      onVictory: {
        speaker: "bristle",
        text: "SUNSCORCH GORGE IS LIBERATED! Two Guild banners flying free—next stop, the Twin Pillars!",
      },
    },
    epilogue: {
      speaker: "pip",
      text: "Pulled Scorchshell's own Sapper Detonator Relic right from the wreckage—plus a Gold Chest! Act III awaits in the clouds!",
    },
    rewards: {
      firstClearEssence: 185,
      firstClearAlloy: 150,
      firstClearXp: 460,
      firstClearChest: "gold",
      guaranteedRelicId: "sappers_detonator",
      repeatEssence: 62,
      repeatAlloy: 50,
      repeatXp: 210,
    },
    mapPos: { x: 56, y: 26 },
  },

  // ═══════════════════════════════════════════════════════════════════════
  // ACT III — SANCTUARY COLONNADE: CROWN OF THE UPDRAFT (Missions 13–18)
  // ═══════════════════════════════════════════════════════════════════════
  {
    id: "m3_1",
    act: 3,
    indexInAct: 1,
    globalIndex: 13,
    title: "Moon-Well Ascent",
    subtitle: "Two-Story Updraft Mastery",
    locationName: "Lower Sanctuary Plaza",
    synopsis:
      "Ride the vertical Moon-Well wind columns up to the pillared sky-decks and dislodge Sky-Marshal Talon's perimeter flyers.",
    theme: "twin_pillars",
    mapScale: "duel",
    seed: 30109,
    mode: "ffa",
    maxRounds: 1,
    baseDifficulty: "tactical",
    lightingMood: "dawn_mist",
    weather: "breeze_pollen",
    mutators: ["updraft_surge"],
    allies: [],
    enemies: [
      { name: "Sky-Deck Scout", species: "glider_squirrel", archetype: "guild_sniper", hpScale: 1.0 },
      { name: "Colonnade Sapper", species: "norway_rat", archetype: "guild_sapper", hpScale: 0.98 },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Claim Lower Sanctuary Plaza" },
      { kind: "land_perfect_launch", threshold: 2, label: "Land 2 Sweet-Spot Launches" },
      { kind: "hp_above_pct", threshold: 55, label: "Finish with 55%+ Vitality" },
    ],
    briefing: [
      {
        speaker: "zephyr",
        text: "Home sweet Sanctuary! Watch the glowing cyan Moon-Wells—jumping inside boosts you 1.45× straight up onto the sky-decks!",
      },
      {
        speaker: "talon",
        text: "Earthbound crawlers have no place in the clouds. Sweep them off the colonnade!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "zephyr",
        text: "High-lob shots curve UP inside Moon-Well thermals—use that to clear overhead decks!",
      },
      onFirstHit: {
        speaker: "zephyr",
        text: "Beautiful updraft curve! Talon's rookies didn't see it coming!",
      },
      onVictory: {
        speaker: "bristle",
        text: "Sanctuary foothold established. Let's climb higher!",
      },
    },
    epilogue: {
      speaker: "zephyr",
      text: "Titan Rollplate is holding the upper bell tower solo against Talon's siege squad—we need to reach him fast!",
    },
    rewards: {
      firstClearEssence: 115,
      firstClearAlloy: 98,
      firstClearXp: 340,
      firstClearChest: "silver",
      repeatEssence: 46,
      repeatAlloy: 38,
      repeatXp: 165,
    },
    mapPos: { x: 64, y: 74 },
  },
  {
    id: "m3_2",
    act: 3,
    indexInAct: 2,
    globalIndex: 14,
    title: "Colonnade Crossfire",
    subtitle: "Vertical Multi-Deck Duel",
    locationName: "Hall of Pillars",
    synopsis:
      "Three Canopy snipers control the upper stone decks. Thread shots between the massive pillars or collapse their deck ledges.",
    theme: "twin_pillars",
    mapScale: "grand",
    seed: 30221,
    mode: "ffa",
    maxRounds: 1,
    baseDifficulty: "veteran",
    lightingMood: "sunlit_morning",
    weather: "clear",
    mutators: ["updraft_surge", "bounty_pods"],
    allies: [],
    enemies: [
      { name: "Upper Deck Sniper", species: "hedgehog", archetype: "guild_sniper", hpScale: 1.0, startingMutations: ["optic_visor"] },
      { name: "Canopy Skirmisher", species: "glider_squirrel", archetype: "guild_sniper", hpScale: 1.0, startingMutations: ["glider_wings"] },
      { name: "Pillar Sapper", species: "mole", archetype: "guild_sapper", hpScale: 1.0 },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Clear the Hall of Pillars" },
      { kind: "collect_pods", threshold: 2, label: "Collect 2+ Evo Pods" },
      { kind: "style_grade_at_least", threshold: 3, label: "Achieve Style Grade S or Higher" },
    ],
    briefing: [
      {
        speaker: "sable",
        text: "Two-story sightlines! Use Vine Grapple [3] to zip onto the upper colonnade and flip the height advantage.",
      },
      {
        speaker: "pip",
        text: "Evo Pods are drifting straight onto the marble plazas—grab two and trigger an Apex Evolution!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "sable",
        text: "Check overhead ceilings before firing High Lob—switch to Flat Direct [C] under the decks!",
      },
      onFirstHit: {
        speaker: "pip",
        text: "Threaded right between the pillars! Pure artistry!",
      },
      onVictory: {
        speaker: "sable",
        text: "Hall of Pillars cleared. Titan's bell tower is dead ahead!",
      },
    },
    epilogue: {
      speaker: "bristle",
      text: "The Sky-Bell is still tolling—Titan hasn't yielded an inch!",
    },
    rewards: {
      firstClearEssence: 128,
      firstClearAlloy: 108,
      firstClearXp: 375,
      firstClearChest: "silver",
      repeatEssence: 50,
      repeatAlloy: 42,
      repeatXp: 180,
    },
    mapPos: { x: 71, y: 61 },
  },
  {
    id: "m3_3",
    act: 3,
    indexInAct: 3,
    globalIndex: 15,
    title: "The Sky-Bell Trial",
    subtitle: "Recruit Titan Rollplate",
    locationName: "Sanctuary Bell Deck",
    synopsis:
      "Reinforce Plated Armadillo champion Titan Rollplate on the upper sky-deck and smash Talon's storm-wing vanguard!",
    theme: "twin_pillars",
    mapScale: "grand",
    seed: 30347,
    mode: "2v2",
    maxRounds: 1,
    baseDifficulty: "veteran",
    lightingMood: "golden_hour",
    weather: "breeze_pollen",
    mutators: ["updraft_surge", "double_gold"],
    allies: [
      { characterId: "titan", name: "Titan Rollplate", species: "armadillo", color: "#c084fc" },
    ],
    enemies: [
      { name: "Talon's Wingman", species: "glider_squirrel", archetype: "guild_sniper", hpScale: 1.08, startingMutations: ["twin_pod"] },
      { name: "Sky-Breaker", species: "badger", archetype: "guild_demolisher", hpScale: 1.12, startingMutations: ["rocket_pack"] },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Defend the Bell Deck with Titan" },
      { kind: "hp_above_pct", threshold: 50, label: "Finish with 50%+ Vitality" },
      { kind: "max_turns", threshold: 9, label: "Win within 9 Turns" },
    ],
    briefing: [
      {
        speaker: "titan",
        text: "HA! Reinforcements! Stand back while I cannonball through their center line—you pick off the flier!",
      },
      {
        speaker: "bristle",
        text: "Relieve the Sky-Bell here and Plated Armadillo joins your permanent squad!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "titan",
        text: "My retreat roll covers +45% extra ground—we'll run circles around Talon's wing!",
      },
      onFirstHit: {
        speaker: "titan",
        text: "Solid strike, Commander! Feel that deck tremble!",
      },
      onVictory: {
        speaker: "titan",
        text: "The Sky-Bell rings free! Rollplate pledges his armor to the Liberation!",
      },
    },
    epilogue: {
      speaker: "titan",
      text: "Plated Armadillo unlocked! Now let's punch straight through Talon's storm front!",
    },
    rewards: {
      firstClearEssence: 145,
      firstClearAlloy: 120,
      firstClearXp: 420,
      firstClearChest: "gold",
      unlockSpecies: "armadillo",
      repeatEssence: 55,
      repeatAlloy: 46,
      repeatXp: 195,
    },
    mapPos: { x: 66, y: 49 },
  },
  {
    id: "m3_4",
    act: 3,
    indexInAct: 4,
    globalIndex: 16,
    title: "Cloudbreak Gauntlet",
    subtitle: "Lightning-Front Aerial Clash",
    locationName: "Tempest Spires",
    synopsis:
      "Thunderheads engulf the Twin Pillars! Outmaneuver Talon's lightning specialists amid fierce gales and falling rain.",
    theme: "twin_pillars",
    mapScale: "grand",
    seed: 30469,
    mode: "ffa",
    maxRounds: 1,
    baseDifficulty: "veteran",
    lightingMood: "stormfront",
    weather: "rain_squall",
    mutators: ["high_winds", "overdrive_surge"],
    allies: [],
    enemies: [
      { name: "Tempest Marksman", species: "hedgehog", archetype: "guild_sniper", hpScale: 1.08, startingMutations: ["optic_visor"] },
      { name: "Cloud Sapper", species: "glider_squirrel", archetype: "guild_sapper", hpScale: 1.05, startingMutations: ["glider_wings"] },
      { name: "Storm Breacher", species: "armadillo", archetype: "guild_demolisher", hpScale: 1.1 },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Conquer Tempest Spires" },
      { kind: "score_kos", threshold: 3, label: "Eliminate All 3 Storm Flyers" },
      { kind: "style_grade_at_least", threshold: 3, label: "Achieve Style Grade S or Higher" },
    ],
    briefing: [
      {
        speaker: "zephyr",
        text: "Lightning's dancing across the brass weathervanes! Watch the wet marble—blast knockback slides foes right over the precipice!",
      },
      {
        speaker: "pip",
        text: "Upgrade your Gale Mortar or Seeker Firefly in the Siege Forge if you want extra punch through these gales!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "zephyr",
        text: "Seeker Firefly ignores wind drift—deadly on stormy sky-decks!",
      },
      onLowHp: {
        speaker: "titan",
        text: "Brace [F] behind a pillar! Never let the storm catch you on open stone!",
      },
      onVictory: {
        speaker: "zephyr",
        text: "Tempest Spires ours! Only the Starlit Sanctum guards Talon's flagship!",
      },
    },
    epilogue: {
      speaker: "bristle",
      text: "Talon is scrambling his last elite squad above the twilight lanterns. Prepare for a steep climb!",
    },
    rewards: {
      firstClearEssence: 148,
      firstClearAlloy: 124,
      firstClearXp: 440,
      firstClearChest: "silver",
      repeatEssence: 56,
      repeatAlloy: 48,
      repeatXp: 205,
    },
    mapPos: { x: 75, y: 42 },
  },
  {
    id: "m3_5",
    act: 3,
    indexInAct: 5,
    globalIndex: 17,
    title: "Starlit Sanctum",
    subtitle: "Twilight Colonnade Defense",
    locationName: "Astral Colonnade",
    synopsis:
      "Under twilight stars and glowing sanctuary braziers, shatter Talon's heavily mutated royal guard alongside Zephyr.",
    theme: "twin_pillars",
    mapScale: "grand",
    seed: 30593,
    mode: "2v2",
    maxRounds: 1,
    baseDifficulty: "veteran",
    lightingMood: "twilight_dusk",
    weather: "breeze_pollen",
    mutators: ["fortified_garrison", "bounty_pods"],
    allies: [
      { characterId: "zephyr", name: "Zephyr Swiftail", species: "glider_squirrel", color: "#38bdf8" },
    ],
    enemies: [
      { name: "Sanctum Warden", species: "armadillo", archetype: "guild_demolisher", hpScale: 1.15, startingMutations: ["amber_shell", "plasma_core"] },
      { name: "Astral Ace", species: "hedgehog", archetype: "guild_sniper", hpScale: 1.1, startingMutations: ["optic_visor", "twin_pod"] },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Clear the Astral Colonnade" },
      { kind: "hp_above_pct", threshold: 50, label: "Finish with 50%+ Vitality" },
      { kind: "trigger_hazard_or_collapse", threshold: 1, label: "Trigger a Barrel, Bridge, or Tower Collapse" },
    ],
    briefing: [
      {
        speaker: "zephyr",
        text: "Look at the stars over the Sanctum... pity we have to blast Talon's royal guard off these marble tiles.",
      },
      {
        speaker: "bristle",
        text: "Both guards carry dual mutations! Grab Evo Pods early to match their Apex firepower.",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "zephyr",
        text: "Let's knock that Armored Warden straight through the Moon-Well gap!",
      },
      onFirstHit: {
        speaker: "zephyr",
        text: "Direct hit! Their shield glow flickered!",
      },
      onVictory: {
        speaker: "zephyr",
        text: "The Astral Colonnade is clear! Sky-Marshal Talon has nowhere left to hide!",
      },
    },
    epilogue: {
      speaker: "talon",
      text: "[INTERCEPT] Impressive climb. Come face the Thunder Citadel and witness true sky dominance!",
    },
    rewards: {
      firstClearEssence: 162,
      firstClearAlloy: 136,
      firstClearXp: 480,
      firstClearChest: "gold",
      repeatEssence: 60,
      repeatAlloy: 50,
      repeatXp: 220,
    },
    mapPos: { x: 64, y: 31 },
  },
  {
    id: "m3_6",
    act: 3,
    indexInAct: 6,
    globalIndex: 18,
    title: "Talon's Thunder Citadel",
    subtitle: "Act III Boss Siege",
    locationName: "Crown of the Pillars",
    synopsis:
      "Sky-Marshal Talon deploys the lightning-infused Thunder Citadel Dreadnought across the highest Sanctuary sky-decks!",
    theme: "twin_pillars",
    mapScale: "grand",
    seed: 30713,
    mode: "gauntlet",
    maxRounds: 1,
    baseDifficulty: "veteran",
    lightingMood: "twilight_dusk",
    weather: "rain_squall",
    mutators: ["updraft_surge", "overdrive_surge"],
    allies: [
      { characterId: "titan", name: "Titan Rollplate", species: "armadillo", color: "#c084fc" },
    ],
    enemies: [
      { name: "Thunder Wingman", species: "glider_squirrel", archetype: "guild_sniper", hpScale: 1.0 },
      { name: "Citadel Sapper", species: "mole", archetype: "guild_sapper", hpScale: 1.0 },
    ],
    boss: {
      name: "Thunder Citadel Dreadnought",
      title: "Sky-Marshal Talon's Storm Carapace",
      maxHp: 420,
      turretHp: 90,
      accentColor: "#38bdf8",
    },
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Topple the Thunder Citadel" },
      { kind: "hp_above_pct", threshold: 40, label: "Finish with 40%+ Vitality" },
      { kind: "style_grade_at_least", threshold: 3, label: "Achieve Style Grade S or Higher" },
    ],
    briefing: [
      {
        speaker: "talon",
        text: "Behold the Thunder Citadel! Every Moon-Well feeds my lightning mortars!",
      },
      {
        speaker: "titan",
        text: "Crack those sky-turrets, Commander! Once the storm-core opens, we drop it straight into the clouds!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "titan",
        text: "Watch the triple lightning telegraphs in Phase 3—keep Retreat movement saved!",
      },
      onBossPhase: {
        speaker: "talon",
        text: "Unthinkable! Divert all storm coils—OVERDRIVE SALVO!",
      },
      onVictory: {
        speaker: "zephyr",
        text: "SANCTUARY IS FREE!! The Sky-Charts to Ironback Summit are in our paws!",
      },
    },
    epilogue: {
      speaker: "bristle",
      text: "Three Guilds united! A Mythic War Chest and the Stormcaller Coil Relic are yours—next stop: Act IV, Ironback Summit!",
    },
    rewards: {
      firstClearEssence: 230,
      firstClearAlloy: 190,
      firstClearXp: 600,
      firstClearChest: "mythic",
      guaranteedRelicId: "stormcaller_coil",
      repeatEssence: 75,
      repeatAlloy: 62,
      repeatXp: 270,
    },
    mapPos: { x: 74, y: 20 },
  },

  // ═══════════════════════════════════════════════════════════════════════
  // ACT IV — IRONBACK SUMMIT: THE SHATTERED CROWN (Missions 19–24)
  // ═══════════════════════════════════════════════════════════════════════
  {
    id: "m4_1",
    act: 4,
    indexInAct: 1,
    globalIndex: 19,
    title: "Alpine Beachhead",
    subtitle: "Dragon's Backbone Landing",
    locationName: "Frosttooth Ridge",
    synopsis:
      "Land on the serrated alpine spine of Ironback Summit! Use wind-sheltered rock tunnels to survive fierce mountain gales.",
    theme: "mountain_spine",
    mapScale: "grand",
    seed: 40123,
    mode: "ffa",
    maxRounds: 1,
    baseDifficulty: "veteran",
    lightingMood: "dawn_mist",
    weather: "alpine_snow",
    mutators: ["high_winds", "bounty_pods"],
    allies: [],
    enemies: [
      { name: "Alpine Sentinel", species: "hedgehog", archetype: "guild_sniper", hpScale: 1.1 },
      { name: "Frost Sapper", species: "mole", archetype: "guild_sapper", hpScale: 1.1 },
      { name: "Spine Breacher", species: "badger", archetype: "guild_demolisher", hpScale: 1.12 },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Secure Frosttooth Ridge" },
      { kind: "hp_above_pct", threshold: 50, label: "Finish with 50%+ Vitality" },
      { kind: "land_perfect_launch", threshold: 2, label: "Land 2 Sweet-Spot Launches" },
    ],
    briefing: [
      {
        speaker: "bristle",
        text: "Dragon's Backbone Ridge! Alpine winds howl up to 3.6 m/s—step inside the carved rib-tunnels for zero-wind shelter!",
      },
      {
        speaker: "vex",
        text: "You actually reached my summit? Let the mountain frost bury your rebellion.",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "bristle",
        text: "Inside Mountain Spine tunnels, wind drops to 0.0—perfect for pinpoint snipes!",
      },
      onFirstHit: {
        speaker: "pip",
        text: "Shook the icicles right off their helmets!",
      },
      onVictory: {
        speaker: "bristle",
        text: "Alpine beachhead held! Pitch camp and prepare the ascent.",
      },
    },
    epilogue: {
      speaker: "sable",
      text: "Three more fortress bastions between us and Commander Vex's Citadel Crown.",
    },
    rewards: {
      firstClearEssence: 165,
      firstClearAlloy: 140,
      firstClearXp: 520,
      firstClearChest: "silver",
      repeatEssence: 64,
      repeatAlloy: 54,
      repeatXp: 240,
    },
    mapPos: { x: 83, y: 74 },
  },
  {
    id: "m4_2",
    act: 4,
    indexInAct: 2,
    globalIndex: 20,
    title: "Glacial Squall",
    subtitle: "Blizzard Tunnel Warfare",
    locationName: "Rib-Tunnel Pass",
    synopsis:
      "A biting snow squall sweeps the serrated peaks! Fight alongside Bramble to clear Vex's tunnel sappers and tower gunners.",
    theme: "mountain_spine",
    mapScale: "grand",
    seed: 40237,
    mode: "2v2",
    maxRounds: 1,
    baseDifficulty: "veteran",
    lightingMood: "stormfront",
    weather: "alpine_snow",
    mutators: ["high_winds", "volatile_barrels"],
    allies: [
      { characterId: "bramble", name: "Bramble Ironpaw", species: "badger", color: "#22c55e" },
    ],
    enemies: [
      { name: "Glacier Demolisher", species: "badger", archetype: "guild_demolisher", hpScale: 1.18, startingMutations: ["rocket_pack", "iron_horn"] },
      { name: "Blizzard Sapper", species: "mole", archetype: "guild_sapper", hpScale: 1.14, startingMutations: ["burrow_claws"] },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Clear Rib-Tunnel Pass" },
      { kind: "trigger_hazard_or_collapse", threshold: 2, label: "Trigger 2+ Collapses or Barrels" },
      { kind: "style_grade_at_least", threshold: 3, label: "Achieve Style Grade S or Higher" },
    ],
    briefing: [
      {
        speaker: "bramble",
        text: "Snow in my whiskers and barrels on the ice bridge—my favorite kind of Tuesday!",
      },
      {
        speaker: "pip",
        text: "Watch out for Blizzard Sappers drilling straight beneath the summit ridge!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "bramble",
        text: "Flush 'em out of the rib-tunnels with Quake Club or Boulder Hurl!",
      },
      onLandmarkCollapse: {
        speaker: "bramble",
        text: "Avalanche express!! Down they go!",
      },
      onVictory: {
        speaker: "bramble",
        text: "Pass cleared! Onward up the glacier!",
      },
    },
    epilogue: {
      speaker: "bramble",
      text: "The inner Citadel watchfires are glowing through the snowstorm ahead.",
    },
    rewards: {
      firstClearEssence: 180,
      firstClearAlloy: 152,
      firstClearXp: 560,
      firstClearChest: "gold",
      repeatEssence: 70,
      repeatAlloy: 58,
      repeatXp: 260,
    },
    mapPos: { x: 89, y: 61 },
  },
  {
    id: "m4_3",
    act: 4,
    indexInAct: 3,
    globalIndex: 21,
    title: "The Spine Bastions",
    subtitle: "High-Ground Fortress Assault",
    locationName: "Vertebrae Keep",
    synopsis:
      "Three Grandmaster-trained Ironback captains hold the fortified alpine peaks. Outsmart their crossfire across five serrated spires.",
    theme: "mountain_spine",
    mapScale: "grand",
    seed: 40351,
    mode: "ffa",
    maxRounds: 1,
    baseDifficulty: "veteran",
    lightingMood: "golden_hour",
    weather: "alpine_snow",
    mutators: ["fortified_garrison", "double_gold"],
    allies: [],
    enemies: [
      { name: "Keep Sniper", species: "hedgehog", archetype: "guild_sniper", hpScale: 1.15, startingMutations: ["optic_visor"] },
      { name: "Iron Vanguard", species: "armadillo", archetype: "guild_demolisher", hpScale: 1.2, startingMutations: ["amber_shell"] },
      { name: "Summit Flanker", species: "glider_squirrel", archetype: "guild_sapper", hpScale: 1.12, startingMutations: ["glider_wings"] },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Conquer Vertebrae Keep" },
      { kind: "score_kos", threshold: 3, label: "Score All 3 Captain KOs" },
      { kind: "max_turns", threshold: 10, label: "Win within 10 Turns" },
    ],
    briefing: [
      {
        speaker: "sable",
        text: "Golden sunlight on snow peaks—great visibility for both sides. Keep your footing far from the sheer drop-offs!",
      },
      {
        speaker: "bristle",
        text: "Double Siege Coins unlocked—stock Mend Brew and high-knockback counters in your Armory.",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "sable",
        text: "Knock the Iron Vanguard over the spine edge—saves you 180 points of armor chewing!",
      },
      onFirstHit: {
        speaker: "sable",
        text: "Clean crack right across the bastion wall!",
      },
      onVictory: {
        speaker: "bristle",
        text: "Vertebrae Keep has fallen! Two stages to the Crown!",
      },
    },
    epilogue: {
      speaker: "pip",
      text: "Check your Siege Forge—you should have enough Alloy for Mk.IV and Mk.V Masterwork artillery now!",
    },
    rewards: {
      firstClearEssence: 195,
      firstClearAlloy: 165,
      firstClearXp: 610,
      firstClearChest: "gold",
      repeatEssence: 74,
      repeatAlloy: 62,
      repeatXp: 280,
    },
    mapPos: { x: 84, y: 48 },
  },
  {
    id: "m4_4",
    act: 4,
    indexInAct: 4,
    globalIndex: 22,
    title: "Twilight Crags",
    subtitle: "Dual-Ace Night Ambush",
    locationName: "Obsidian Watch",
    synopsis:
      "Under starlit alpine crags and blazing watch-braziers, pair with Sable to dismantle Commander Vex's personal sniper cadre.",
    theme: "mountain_spine",
    mapScale: "grand",
    seed: 40477,
    mode: "2v2",
    maxRounds: 1,
    baseDifficulty: "grandmaster",
    lightingMood: "twilight_dusk",
    weather: "alpine_snow",
    mutators: ["bounty_pods", "overdrive_surge"],
    allies: [
      { characterId: "sable", name: "Sable Quillshot", species: "hedgehog", color: "#eab308" },
    ],
    enemies: [
      { name: "Vex's Shadow", species: "hedgehog", archetype: "guild_sniper", hpScale: 1.2, startingMutations: ["optic_visor", "twin_pod"] },
      { name: "Citadel Enforcer", species: "armadillo", archetype: "guild_demolisher", hpScale: 1.25, startingMutations: ["amber_shell", "plasma_core"] },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Defeat Vex's Sniper Cadre" },
      { kind: "hp_above_pct", threshold: 45, label: "Finish with 45%+ Vitality" },
      { kind: "style_grade_at_least", threshold: 4, label: "Achieve Style Grade SS or APEX!" },
    ],
    briefing: [
      {
        speaker: "sable",
        text: "Grandmaster marksmen ahead—every exposed turn costs blood. Use craters, tunnels, and Brace wisely.",
      },
      {
        speaker: "bristle",
        text: "You and Sable are the sharpest team in the Archipelago. Show Vex what precision looks like!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "sable",
        text: "Watch the lantern pools—their Enforcer will rush the center bridge.",
      },
      onLowHp: {
        speaker: "sable",
        text: "Patch up quick, Commander—Overdrive is almost primed!",
      },
      onVictory: {
        speaker: "sable",
        text: "Shadow silenced. The Citadel Gate stands wide open!",
      },
    },
    epilogue: {
      speaker: "vex",
      text: "[INTERCEPT] Every bastion breached... Then come to the Citadel Gate. Let the whole Archipelago watch your final stand!",
    },
    rewards: {
      firstClearEssence: 215,
      firstClearAlloy: 182,
      firstClearXp: 660,
      firstClearChest: "gold",
      repeatEssence: 82,
      repeatAlloy: 68,
      repeatXp: 300,
    },
    mapPos: { x: 91, y: 36 },
  },
  {
    id: "m4_5",
    act: 4,
    indexInAct: 5,
    globalIndex: 23,
    title: "Gate of the Shattered Crown",
    subtitle: "The Final Outer Guard",
    locationName: "Citadel Threshold",
    synopsis:
      "Aurora ribbons ignite the midnight sky! Fight alongside Titan Rollplate against Vex's apex Citadel elite guard.",
    theme: "mountain_spine",
    mapScale: "grand",
    seed: 40591,
    mode: "2v2",
    maxRounds: 1,
    baseDifficulty: "grandmaster",
    lightingMood: "aurora_summit",
    weather: "aurora_mist",
    mutators: ["fortified_garrison", "overdrive_surge", "high_winds"],
    allies: [
      { characterId: "titan", name: "Titan Rollplate", species: "armadillo", color: "#c084fc" },
    ],
    enemies: [
      { name: "Crown Juggernaut", species: "armadillo", archetype: "guild_demolisher", hpScale: 1.25, startingMutations: ["amber_shell", "iron_horn", "mag_greaves"] },
      { name: "Aurora Striker", species: "glider_squirrel", archetype: "guild_sniper", hpScale: 1.2, startingMutations: ["glider_wings", "plasma_core", "optic_visor"] },
    ],
    boss: null,
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Shatter the Citadel Outer Guard" },
      { kind: "collect_pods", threshold: 1, label: "Claim 1+ Evo Pod" },
      { kind: "hp_above_pct", threshold: 45, label: "Finish with 45%+ Vitality" },
    ],
    briefing: [
      {
        speaker: "titan",
        text: "Look up at that emerald aurora! Every Guild flag is watching this ridge tonight!",
      },
      {
        speaker: "bristle",
        text: "These are Apex-evolved elite guards. Bring your strongest Relics and Mk.V forged arsenal!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "titan",
        text: "Side by side to the summit—break their shields and roll 'em off the cliff!",
      },
      onFirstHit: {
        speaker: "titan",
        text: "THE CROWN GUARD CRACKS! Push forward!",
      },
      onVictory: {
        speaker: "bristle",
        text: "The Citadel Threshold is ours!! Commander Vex awaits on the highest spire!",
      },
    },
    epilogue: {
      speaker: "pip",
      text: "Here—take a Mythic War Chest before the final battle! Every upgrade, every relic, every skill counts now!",
    },
    rewards: {
      firstClearEssence: 250,
      firstClearAlloy: 210,
      firstClearXp: 740,
      firstClearChest: "mythic",
      repeatEssence: 90,
      repeatAlloy: 75,
      repeatXp: 330,
    },
    mapPos: { x: 83, y: 24 },
  },
  {
    id: "m4_6",
    act: 4,
    indexInAct: 6,
    globalIndex: 24,
    title: "Emperor Ironback Finale",
    subtitle: "Campaign Climax Boss Siege",
    locationName: "The Shattered Crown Summit",
    synopsis:
      "Under shimmering northern lights, confront Commander Vex aboard the colossal Emperor Ironback Dreadnought to liberate the Shattered Archipelago forever!",
    theme: "mountain_spine",
    mapScale: "grand",
    seed: 40777,
    mode: "gauntlet",
    maxRounds: 1,
    baseDifficulty: "grandmaster",
    lightingMood: "aurora_summit",
    weather: "aurora_mist",
    mutators: ["overdrive_surge", "bounty_pods", "double_gold"],
    allies: [
      { characterId: "bristle", name: "Capt. Bristle", species: "mole", color: "#f59e0b" },
    ],
    enemies: [
      { name: "Vex's Vanguard", species: "armadillo", archetype: "guild_demolisher", hpScale: 1.15, startingMutations: ["amber_shell"] },
      { name: "Vex's Marksman", species: "hedgehog", archetype: "guild_sniper", hpScale: 1.1, startingMutations: ["optic_visor"] },
    ],
    boss: {
      name: "Emperor Ironback Dreadnought",
      title: "Commander Vex's Sovereign Fortress",
      maxHp: 520,
      turretHp: 110,
      accentColor: "#f43f5e",
    },
    starObjectives: [
      { kind: "win_mission", threshold: 1, label: "Defeat the Emperor Ironback Dreadnought" },
      { kind: "hp_above_pct", threshold: 40, label: "Finish with 40%+ Vitality" },
      { kind: "style_grade_at_least", threshold: 4, label: "Achieve Style Grade SS or APEX!" },
    ],
    briefing: [
      {
        speaker: "vex",
        text: "Behold the Emperor Ironback! Four guilds bowed to this carapace—and tonight the Vanguard ends beneath the aurora!",
      },
      {
        speaker: "bristle",
        text: "I'm fighting right beside you on this ridge, Commander! Break the twin turrets, unleash Overdrive, and free the Archipelago!",
      },
    ],
    radioComms: {
      onStart: {
        speaker: "bristle",
        text: "All Guilds are on the frequency—let's shatter that Dreadnought shell!",
      },
      onBossPhase: {
        speaker: "vex",
        text: "NO! MY CITADEL WILL NOT FALL! MAXIMUM OVERDRIVE—RAIN FIRE ON THE SUMMIT!",
      },
      onLowHp: {
        speaker: "pip",
        text: "Hold fast, Commander! Mend Brew, Brace, and finish the fight—we're right behind you!",
      },
      onVictory: {
        speaker: "bristle",
        text: "THE EMPEROR DREADNOUGHT IS SHATTERED!! THE ARCHIPELAGO IS FREE!!",
      },
    },
    epilogue: {
      speaker: "bristle",
      text: "Legends will sing of this summit for a hundred tides! Claim the Crown of the Sun Relic—and test your mettle on Veteran & Mythic Ascension!",
    },
    rewards: {
      firstClearEssence: 450,
      firstClearAlloy: 350,
      firstClearXp: 1200,
      firstClearChest: "mythic",
      guaranteedRelicId: "crown_of_the_sun",
      repeatEssence: 130,
      repeatAlloy: 110,
      repeatXp: 480,
    },
    mapPos: { x: 92, y: 12 },
  },
] as const;

const CAMPAIGN_MISSION_MAP: ReadonlyMap<string, CampaignMissionSpec> = new Map(
  CAMPAIGN_MISSIONS.map((m) => [m.id, m]),
);

/** Look up a Campaign Mission specification by ID (`"m1_1"` .. `"m4_6"`). */
export function getCampaignMission(
  missionId: string,
): CampaignMissionSpec | null {
  return CAMPAIGN_MISSION_MAP.get(missionId) ?? null;
}

/** Return all 6 missions belonging to a specific Act (`1..4`). */
export function getCampaignMissionsByAct(
  act: 1 | 2 | 3 | 4,
): readonly CampaignMissionSpec[] {
  return CAMPAIGN_MISSIONS.filter((m) => m.act === act);
}

/** Return true when a campaign mission is unlocked given completed mission IDs. */
export function isCampaignMissionUnlocked(
  missionId: string,
  completedMissionIds: ReadonlySet<string> | readonly string[],
): boolean {
  const mission = CAMPAIGN_MISSION_MAP.get(missionId);
  if (!mission) return false;
  if (mission.globalIndex <= 1) return true;
  const completed =
    completedMissionIds instanceof Set
      ? completedMissionIds
      : new Set(completedMissionIds);
  const prev = CAMPAIGN_MISSIONS[mission.globalIndex - 2];
  return prev ? completed.has(prev.id) : true;
}

/** Return the next uncompleted unlocked mission ID (or `"m4_6"` once all 24 are cleared). */
export function getNextRecommendedCampaignMissionId(
  completedMissionIds: readonly string[],
): string {
  const completed = new Set(completedMissionIds);
  for (const m of CAMPAIGN_MISSIONS) {
    if (!completed.has(m.id)) {
      return m.id;
    }
  }
  return CAMPAIGN_MISSIONS[CAMPAIGN_MISSIONS.length - 1]?.id ?? "m1_1";
}

/** Match outcome telemetry used to evaluate a Campaign Mission's 0..3 Star rating. */
export interface CampaignMissionTelemetry {
  readonly won: boolean;
  readonly playerHpPct: number;
  readonly turnsElapsed: number;
  /** Numeric style grade tier (`0=C, 1=B, 2=A, 3=S, 4=SS, 5=APEX`). */
  readonly styleGradeTier: number;
  readonly playerKos: number;
  readonly podsCollected: number;
  readonly perfectLaunches: number;
  readonly hazardOrCollapseCount: number;
}

/** Evaluate which of the 3 mission star objectives were satisfied (`0..3` stars). */
export function evaluateCampaignMissionStars(
  mission: CampaignMissionSpec,
  telemetry: CampaignMissionTelemetry,
): { stars: number; objectivesMet: [boolean, boolean, boolean] } {
  if (!telemetry.won) {
    return { stars: 0, objectivesMet: [false, false, false] };
  }
  const check = (obj: CampaignStarObjective): boolean => {
    switch (obj.kind) {
      case "win_mission":
        return telemetry.won;
      case "hp_above_pct":
        return telemetry.playerHpPct >= obj.threshold;
      case "max_turns":
        return telemetry.turnsElapsed <= obj.threshold;
      case "style_grade_at_least":
        return telemetry.styleGradeTier >= obj.threshold;
      case "score_kos":
        return telemetry.playerKos >= obj.threshold;
      case "collect_pods":
        return telemetry.podsCollected >= obj.threshold;
      case "land_perfect_launch":
        return telemetry.perfectLaunches >= obj.threshold;
      case "trigger_hazard_or_collapse":
        return telemetry.hazardOrCollapseCount >= obj.threshold;
    }
  };
  const m0 = check(mission.starObjectives[0]);
  const m1 = check(mission.starObjectives[1]);
  const m2 = check(mission.starObjectives[2]);
  const stars = (m0 ? 1 : 0) + (m1 ? 1 : 0) + (m2 ? 1 : 0);
  return { stars, objectivesMet: [m0, m1, m2] };
}

/** Compute scaled Campaign Mission currency & XP payout factoring in first-clear vs repeat and difficulty. */
export function computeCampaignMissionPayout(
  mission: CampaignMissionSpec,
  difficulty: CampaignDifficulty,
  isFirstClear: boolean,
  starsEarned: number,
  bonusGoldMult = 1.0,
): {
  essence: number;
  alloy: number;
  xp: number;
  chest: WarChestTier | null;
  guaranteedRelicId: string | null;
  unlockSpecies: SpeciesId | null;
} {
  const diffCfg = CAMPAIGN_DIFFICULTY_CONFIG[difficulty];
  const starMult = 1 + Math.max(0, Math.min(3, starsEarned) - 1) * 0.15;
  const mult = diffCfg.rewardMult * starMult * Math.max(1, bonusGoldMult);
  const baseEssence = isFirstClear
    ? mission.rewards.firstClearEssence
    : mission.rewards.repeatEssence;
  const baseAlloy = isFirstClear
    ? mission.rewards.firstClearAlloy
    : mission.rewards.repeatAlloy;
  const baseXp = isFirstClear
    ? mission.rewards.firstClearXp
    : mission.rewards.repeatXp;
  return {
    essence: Math.round(baseEssence * mult),
    alloy: Math.round(baseAlloy * mult),
    xp: Math.round(baseXp * diffCfg.rewardMult * starMult),
    chest: isFirstClear
      ? mission.rewards.firstClearChest
      : starsEarned >= 3
        ? "bronze"
        : null,
    guaranteedRelicId: isFirstClear
      ? (mission.rewards.guaranteedRelicId ?? null)
      : null,
    unlockSpecies: isFirstClear
      ? (mission.rewards.unlockSpecies ?? null)
      : null,
  };
}

/** Build an authoritative deterministic MatchConfig for any Campaign Mission. */
export function buildCampaignMatchConfig(params: {
  mission: CampaignMissionSpec;
  difficulty: CampaignDifficulty;
  playerName: string;
  playerSpecies: SpeciesId;
  playerColor: string;
  startingLoadout?: GadgetId[];
  bonusStartingCoins?: number;
  combatBonuses?: MatchCombatBonusProfile;
}): MatchConfig {
  const {
    mission,
    difficulty,
    playerName,
    playerSpecies,
    playerColor,
    startingLoadout,
    bonusStartingCoins = 0,
    combatBonuses,
  } = params;
  const diffCfg = CAMPAIGN_DIFFICULTY_CONFIG[difficulty];
  const botDifficulty = shiftBotDifficulty(
    mission.baseDifficulty,
    diffCfg.difficultyShift,
  );
  const isTeamMode = mission.mode === "2v2" || mission.mode === "gauntlet";
  const mutatorGold = mission.mutators.includes("double_gold") ? 35 : 0;
  const totalBonusCoins =
    mutatorGold +
    Math.max(0, Math.floor(bonusStartingCoins)) +
    Math.max(0, Math.floor(combatBonuses?.bonusStartingCoins ?? 0));

  const players: MatchPlayerSeed[] = [
    {
      id: "p1",
      name: playerName,
      species: playerSpecies,
      team: isTeamMode ? "A" : null,
      isBot: false,
      color: playerColor,
      ...(startingLoadout ? { startingLoadout: [...startingLoadout] } : {}),
    },
  ];

  // Add AI story allies on Team A for 2v2 & Boss Siege missions
  for (let i = 0; i < mission.allies.length; i++) {
    const ally = mission.allies[i];
    if (!ally) continue;
    players.push({
      id: `ally_${i + 1}`,
      name: ally.name,
      species: ally.species,
      team: "A",
      isBot: true,
      color: ally.color,
    });
  }

  // Pass explicit named mission enemies with scaled HP & mutations across all modes (including Act Boss guards)
  const enemyColors = ["#f43f5e", "#a855f7", "#ef4444", "#fb7185"];
  const fortMult = mission.mutators.includes("fortified_garrison") ? 1.15 : 1.0;
  for (let i = 0; i < mission.enemies.length; i++) {
    const enemy = mission.enemies[i];
    if (!enemy) continue;
    const combinedHpScale = Number(
      ((enemy.hpScale ?? 1.0) * diffCfg.enemyHpMult * fortMult).toFixed(3),
    );
    players.push({
      id: `enemy_${i + 1}`,
      name: enemy.name,
      species: enemy.species,
      team: isTeamMode ? "B" : null,
      isBot: true,
      archetype: enemy.archetype,
      color: enemy.color ?? enemyColors[i % enemyColors.length] ?? "#f43f5e",
      hpScale: combinedHpScale,
      ...(enemy.startingMutations
        ? { startingMutations: [...enemy.startingMutations] }
        : {}),
    });
  }

  const config: MatchConfig = {
    roomCode: `CMP${mission.globalIndex}`,
    matchId: `campaign_${mission.id}_${difficulty}`,
    seed:
      mission.seed +
      (difficulty === "veteran" ? 700 : difficulty === "mythic" ? 1400 : 0),
    theme: mission.theme,
    mode: mission.mode,
    botDifficulty,
    mapScale: mission.mapScale,
    maxRounds: mission.maxRounds,
    startingCoins: 100 + totalBonusCoins,
    campaignMissionId: mission.id,
    campaignMutators: [...mission.mutators],
    ...(mission.boss
      ? {
          campaignBossOverride: {
            name: mission.boss.name,
            maxHp: Math.round(mission.boss.maxHp * diffCfg.bossHpMult),
            turretHp: Math.round(mission.boss.turretHp * diffCfg.bossHpMult),
            accentColor: mission.boss.accentColor,
          },
        }
      : {}),
    ...(combatBonuses ? { playerCombatBonuses: { p1: combatBonuses } } : {}),
    players,
  };
  if (mission.mode === "gauntlet") {
    config.gauntletStage = 4;
  }
  return config;
}
