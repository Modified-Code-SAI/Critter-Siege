/** 3D coordinate or direction vector in world meters. */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Playable Critter Siege species identifiers. */
export type SpeciesId =
  | "mole"
  | "norway_rat"
  | "badger"
  | "glider_squirrel"
  | "hedgehog"
  | "armadillo";

/** Selectable full-match round counts (all chosen rounds play out; no 3-KO cutoff). */
export type RoundCountChoice = 3 | 5 | 7 | 10;

/** Unique active per-round Signature Skill identifier for each of the 6 species. */
export type SpeciesSkillId =
  | "seismic_tunnel"
  | "scrap_barrage"
  | "boulder_hurl"
  | "updraft_dive"
  | "quill_volley"
  | "cannonball_roll";

/** Synchronized 3D slapstick knockout comedy gag identifier. */
export type KoScenarioId =
  | "stratosphere_yeet"
  | "anvil_pancake"
  | "ufo_abduction"
  | "balloon_deflate"
  | "spring_ejector"
  | "rubber_ducky_float";

/** Physical hardpoint attachment slots on every critter rig. */
export type HardpointSlot = "back" | "legs" | "offense" | "crest";

/** Physical evolution mutations that bolt onto critter hardpoints. */
export type MutationId =
  | "glider_wings"
  | "rocket_pack"
  | "wind_vane"
  | "amber_shell"
  | "spring_paws"
  | "strider_spurs"
  | "moss_cleats"
  | "mag_greaves"
  | "twin_pod"
  | "burrow_claws"
  | "scatter_rack"
  | "plasma_core"
  | "optic_visor"
  | "predator_crest"
  | "echo_crown"
  | "iron_horn";

/** Synergy archetypes unlocked when matching hardpoints combine. */
export type ApexId =
  | "sky_bomber"
  | "blitz_raider"
  | "tunnel_sapper"
  | "siege_sniper"
  | "juggernaut"
  | "shock_artillerist"
  | "orbital_striker"
  | "cliff_stalker"
  | "apex_hybrid";

/** Standard shop/Armory artillery weapons and mobility/utility gadgets. */
export type StandardGadgetId =
  | "gale_mortar"
  | "quake_club"
  | "vine_grapple"
  | "spore_burst"
  | "burrow_bore"
  | "seeker_firefly"
  | "gravity_mine"
  | "shock_magnet"
  | "tactical_nuke"
  | "mend_brew";

/** Escalating Cycle-4 Overdrive super-weapons (Rounds 1-10, Acorn Nuke on final round). */
export type OverdriveGadgetId =
  | "napalm_bomb"
  | "thunder_barrage"
  | "meteor_swarm"
  | "singularity_rift"
  | "acorn_nuke";

/** Artillery weapons, utility gadgets, and escalating Cycle-4 Overdrive super-weapons. */
export type GadgetId = StandardGadgetId | OverdriveGadgetId;

/** Visual/audio impact archetype tag for escalating Overdrive & tactical super-weapons. */
export type ImpactKind =
  | "napalm"
  | "lightning"
  | "meteor"
  | "singularity"
  | "tactical_nuke"
  | "nuke";

/** Sculpted SDF island biome themes. */
export type ThemeId =
  | "emerald_spire"
  | "canyon_arch"
  | "twin_pillars"
  | "mountain_spine";

/** Supported match formats (PvP FFA, 2v2 Teams, and Solo/2p Co-op Archipelago Gauntlet). */
export type GameMode = "ffa" | "2v2" | "gauntlet";

/** Team assignment identifier (used in 2v2, Gauntlet, and lobby setup). */
export type TeamId = "A" | "B";

/** Archipelago guild faction identifiers mapped across the 4 island biomes. */
export type GuildId =
  | "burrow_engineers"
  | "ridge_raiders"
  | "canopy_flyers"
  | "ironback_citadel";

/** Elite AI guild combat archetype identifiers for Archipelago Gauntlet and PvE skirmishes. */
export type EnemyArchetypeId =
  | "guild_sniper"
  | "guild_demolisher"
  | "guild_sapper";

/** Static tactical AI & visual metadata for an Elite Guild enemy archetype. */
export interface EnemyArchetypeDefinition {
  id: EnemyArchetypeId;
  name: string;
  title: string;
  guild: GuildId;
  defaultSpecies: SpeciesId;
  preferredLoadout: readonly GadgetId[];
  preferredMutations: readonly MutationId[];
  accentColor: string;
  badgeIcon: string;
  preferHighGround: boolean;
  preferBridgeDemolition: boolean;
  preferBurrowFlank: boolean;
  aggression: number;
  description: string;
}

/** Concise optional Codex lore entry and 1-line Gauntlet stage header for each guild. */
export interface GuildLoreEntry {
  id: GuildId;
  name: string;
  homeBiome: ThemeId;
  emblemColor: string;
  stageHeader: string;
  codexBlurb: string;
}

/** Escalating Ironback Dreadnought boss phase (1 = 100-66%, 2 = 65-33%, 3 = <=32% HP). */
export type BossPhase = 1 | 2 | 3;

/** Telegraphed Ironback Dreadnought artillery strike pattern. */
export type BossTelegraphKind =
  | "mortar_barrage"
  | "seismic_slam"
  | "overdrive_salvo";

/** Glowing ground telegraph ring queued 1 turn before Boss detonation. */
export interface BossTelegraphZone {
  id: string;
  position: Vec3;
  radius: number;
  kind: BossTelegraphKind;
  turnsRemaining: number;
  damage: number;
  knockback: number;
}

/** Authoritative state for the Stage 4 Ironback Tortoise Dreadnought Boss. */
export interface BossState {
  id: string;
  name: string;
  position: Vec3;
  yaw: number;
  radius: number;
  hp: number;
  maxHp: number;
  phase: BossPhase;
  leftTurretHp: number;
  leftTurretMaxHp: number;
  rightTurretHp: number;
  rightTurretMaxHp: number;
  vulnerable: boolean;
  staggeredTurns: number;
  alive: boolean;
  accentColor?: string;
  telegraphs: BossTelegraphZone[];
}

/** Authoritative state for a walkable, explosion-destructible rope suspension bridge. */
export interface DestructibleBridgeState {
  id: string;
  start: Vec3;
  end: Vec3;
  width: number;
  hp: number;
  maxHp: number;
  intact: boolean;
  collapsedAtTurn?: number;
  seed: number;
}

/** Deterministic placement anchor (and destructible deck state) for an island fortress watchtower vantage point. */
export interface WatchtowerAnchor {
  id: string;
  position: Vec3;
  yaw: number;
  guild: GuildId;
  hp?: number;
  maxHp?: number;
  intact?: boolean;
  collapsedAtTurn?: number;
}

/** Deterministic cliff-rim waterfall cascade anchor plunging into ocean shallows. */
export interface WaterfallAnchor {
  id: string;
  top: Vec3;
  bottom: Vec3;
  normal: Vec3;
  width: number;
}

/** Deterministic vertical updraft thermal wind-vortex column (Twin Pillars signature mechanic). */
export interface UpdraftZone {
  id: string;
  position: Vec3;
  baseY: number;
  topY: number;
  radius: number;
  liftAccel: number;
  jumpBoostMult: number;
}

/** Deterministic chiseled stone staircase link spanning carved terrace elevation changes. */
export interface StaircaseRun {
  id: string;
  start: Vec3;
  end: Vec3;
  width: number;
  stepCount: number;
}

/** Authoritative biome-specific identity, tactical playstyle, wind, and hazard metadata. */
export interface BiomeMapSpec {
  id: ThemeId;
  displayName: string;
  shortLabel: string;
  playstyleTag: string;
  mechanicName: string;
  mechanicSummary: string;
  windMin: number;
  windMax: number;
  windShiftMax: number;
  gorgeWindBoost: number;
  tunnelWindShelter: boolean;
  hasUpdraftZones: boolean;
  geyserBoostMult: number;
  barrelQuotaDuel: number;
  barrelQuotaGrand: number;
  mineQuotaDuel: number;
  mineQuotaGrand: number;
}

/** Enemy spawn blueprint inside a single Archipelago Gauntlet stage specification. */
export interface GauntletStageEnemySpec {
  name: string;
  species: SpeciesId;
  archetype: EnemyArchetypeId;
}

/** Static blueprint for one of the 4 Archipelago Gauntlet stages. */
export interface GauntletStageSpec {
  stageIndex: 1 | 2 | 3 | 4;
  theme: ThemeId;
  guild: GuildId;
  stageTitle: string;
  guildBanner: string;
  hasBoss: boolean;
  enemies: readonly GauntletStageEnemySpec[];
}

/** Authoritative multi-stage run state persisted across the 4 Archipelago Gauntlet islands. */
export interface GauntletRunState {
  stageIndex: number;
  maxStages: number;
  stageTitle: string;
  guildBanner: string;
  persistentMutations: Record<
    string,
    Partial<Record<HardpointSlot, MutationId>>
  >;
  persistentCoins: Record<string, number>;
  persistentLoadout: Record<string, GadgetId[]>;
  bossDefeated: boolean;
  runComplete: boolean;
}

/** Selectable AI bot tactical skill tier. */
export type BotDifficulty = "casual" | "tactical" | "veteran" | "grandmaster";

/** Curated tactical quick-emote identifiers. */
export type EmoteId =
  | "nice_shot"
  | "watch_wind"
  | "focus_target"
  | "gg"
  | "incoming"
  | "tactical_genius";

/** Static metadata for a curated Critter Siege quick-emote. */
export interface EmoteDefinition {
  id: EmoteId;
  label: string;
  shortText: string;
}

/** Public multiplayer room listing entry returned by the room browser & HTTP directory. */
export interface PublicRoomSummary {
  roomCode: string;
  hostName: string;
  theme: ThemeId;
  mode: GameMode;
  mapScale: MapScaleChoice;
  maxRounds?: RoundCountChoice;
  botDifficulty: BotDifficulty;
  humanCount: number;
  maxPlayers: number;
  started: boolean;
  spectatorCount: number;
  createdAtMs: number;
}

/** Authoritative state-machine turn phases. */
export type TurnPhase =
  | "LOBBY"
  | "ACTIVE"
  | "RESOLVING"
  | "RETREAT"
  | "DRAFT_IF_READY"
  | "ROUND_DRAFT"
  | "FINAL_FLOOD"
  | "MATCH_OVER";

/** Deterministic terrain subtraction operation applied to the SDF grid. */
export interface CarveOp {
  center: Vec3;
  radius: number;
  shape: "sphere" | "capsule";
  end?: Vec3;
}

/** Deterministic explosion or melee strike event generated by physics simulation. */
export interface ImpactEvent {
  time: number;
  position: Vec3;
  carveOp: CarveOp | null;
  damageRadius: number;
  baseDamage: number;
  knockback: number;
  isSubSpore?: boolean;
  isPull?: boolean;
  impactKind?: ImpactKind;
}

/** Resolved damage, knockback, and KO outcome for one critter. */
export interface CritterHitResult {
  critterId: string;
  damage: number;
  /** True when the blast or close-range strike landed within the direct-hit core radius. */
  directHit?: boolean;
  /** True when the shot was released inside the Charge-to-Notch sweet spot (+10% precision damage). */
  perfectLaunch?: boolean;
  knockbackVelocity: Vec3;
  /** Sampled 6-12 waypoint parabolic knockback arc (feet coordinates) for client flight/tumble animation. */
  knockbackPath?: Vec3[];
  /** Total duration in seconds of the parabolic knockback arc before landing/splash. */
  knockbackFlightSec?: number;
  /** True when the launched critter ricocheted/bounced off a cliff or wall mid-flight. */
  bounced?: boolean;
  newPosition: Vec3;
  newHp: number;
  drowned: boolean;
  knockedOut: boolean;
  /** Synchronized 3D slapstick comedy scenario assigned when `knockedOut === true`. */
  koScenario?: KoScenarioId;
}

/** Authoritative summary of weapon/hazard damage dealt to the Stage 4 Ironback Dreadnought Boss. */
export interface BossHitSummary {
  damage: number;
  crit: boolean;
  part: "carapace" | "turret_left" | "turret_right" | "core";
  hitPoint: Vec3;
  turretBroken?: "left" | "right";
  phaseChanged?: BossPhase;
  bossDefeated?: boolean;
}

/** Highlight callout tags emitted for skillful shots, combos, and environmental kills. */
export type TrickshotTag =
  | "long_shot"
  | "multi_hit"
  | "ring_out"
  | "bank_shot"
  | "perfect_direct"
  | "air_shot"
  | "barrel_chain"
  | "bridge_drop"
  | "tower_drop"
  | "boss_turret_break";

/** Complete deterministic simulation output for a fired artillery/melee shot. */
export interface ShotSimulationResult {
  path: Vec3[];
  durationSec: number;
  impacts: ImpactEvent[];
  carveOps: CarveOp[];
  hits: CritterHitResult[];
  bossHit?: BossHitSummary;
  trickshotTags?: TrickshotTag[];
  shotDistanceM?: number;
}

/** Static species definition and passive baseline attributes. */
export interface SpeciesDefinition {
  id: SpeciesId;
  name: string;
  description: string;
  starter: boolean;
  unlockCost: number;
  baseHp: number;
  moveSpeed: number;
  jumpImpulse: number;
  carveBonus: number;
  knockbackResist: number;
  grappleReachBonus: number;
  podMagnetRadius: number;
  airControl: number;
  retreatRollBoost: number;
  meleeThorns: number;
  skillId: SpeciesSkillId;
  damageBonus?: number;
  closeRangeDamageBonus?: number;
  closeRangeMaxDistM?: number;
  knockbackBonus?: number;
  projectileSpeedBonus?: number;
  coinBonusMult?: number;
  directHitBonus?: number;
  builtInGlide?: boolean;
}

/** Static metadata for a species' unique 1/round active Signature Skill. */
export interface SpeciesSkillDefinition {
  id: SpeciesSkillId;
  species: SpeciesId;
  name: string;
  description: string;
  chargesPerRound: number;
  turnEnding: boolean;
  windAffected: boolean;
  baseDamage: number;
  carveRadius: number;
  knockback: number;
}

/** Static hardpoint mutation definition. */
export interface MutationDefinition {
  id: MutationId;
  name: string;
  slot: HardpointSlot;
  description: string;
  mobilityBonus?: number;
  carveBonus?: number;
  damageBonus?: number;
  knockbackBonus?: number;
  knockbackResist?: number;
  fallDamageResist?: number;
  roundShieldHits?: number;
  projectileSpeedBonus?: number;
  retreatDistanceBonus?: number;
  jumpBonus?: number;
  enablesGlide?: boolean;
  slopeCling?: boolean;
  bonusMiniDart?: boolean;
  enablesRetreatBurrow?: boolean;
  extendedTrajectory?: boolean;
}

/** Static Apex synergy definition. */
export interface ApexDefinition {
  id: ApexId;
  name: string;
  description: string;
}

/** Static gadget definition covering weapons, utility tools, and bonus unlocks. */
export interface GadgetDefinition {
  id: StandardGadgetId | OverdriveGadgetId;
  name: string;
  description: string;
  bonusLobbyOnly: boolean;
  unlockCost: number;
  chargesPerRound: number | null;
  startingCharges: number | null;
  shopCost: number;
  refillCost: number;
  freeStarter?: boolean;
  healAmount?: number;
  turnEnding: boolean;
  windAffected: boolean;
  baseDamage: number;
  carveRadius: number;
  knockback: number;
  subSporeCount?: number;
  tunnelDurationSec?: number;
  requiresDronePing?: boolean;
  isOverdrive?: boolean;
  overdriveRound?: number;
}

/** Resolved effective stats combining species passives and equipped hardpoints. */
export interface ComputedCritterStats {
  species: SpeciesId;
  maxHp: number;
  moveSpeed: number;
  jumpImpulse: number;
  carveMultiplier: number;
  knockbackResist: number;
  grappleReachBonus: number;
  podMagnetRadius: number;
  airControl: number;
  retreatRollBoost: number;
  meleeThorns: number;
  fallDamageResist: number;
  roundShieldHits: number;
  damageBonus: number;
  closeRangeDamageBonus: number;
  closeRangeMaxDistM: number;
  knockbackBonus: number;
  projectileSpeedMultiplier: number;
  coinBonusMult: number;
  directHitBonus: number;
  retreatDistanceBonus: number;
  mobilityBonus: number;
  carveBonusPercent: number;
  enablesGlide: boolean;
  slopeCling: boolean;
  bonusMiniDart: boolean;
  enablesRetreatBurrow: boolean;
  extendedTrajectory: boolean;
  apex: ApexId | null;
}

/** Serializable per-critter runtime state inside a match. */
export interface CritterState {
  id: string;
  name: string;
  species: SpeciesId;
  isBot: boolean;
  team: TeamId | null;
  seatIndex: number;
  connected: boolean;
  position: Vec3;
  velocity: Vec3;
  yaw: number;
  pitch: number;
  hp: number;
  maxHp: number;
  moveStamina: number;
  maxMoveDistance: number;
  alive: boolean;
  evoCharge: number;
  pendingEvoDraft: boolean;
  equipped: Partial<Record<HardpointSlot, MutationId>>;
  apex: ApexId | null;
  coins: number;
  loadout: GadgetId[];
  gadgetCharges: Record<GadgetId, number | null>;
  overdriveGadget?: OverdriveGadgetId | null;
  speciesSkillId: SpeciesSkillId;
  speciesSkillCharges: number;
  mendBrewPurchasedThisRound: number;
  kills: number;
  damageDealt: number;
  podsCollected: number;
  score: number;
  droneNudgeUsedThisTurn: boolean;
  retreatBurrowUsedThisTurn: boolean;
  skyBomberDropUsedThisTurn: boolean;
  grappleUsedThisTurn: boolean;
  /** True when the critter anchored via Retreat Brace (-40% knockback, -20% splash damage) until its next ACTIVE turn. */
  braced?: boolean;
  /** Remaining per-round mutation shield hit charges (absorbs 50% damage on first hit(s)). */
  roundShieldRemaining?: number;
  /** Optional Elite Guild AI combat archetype (used by Archipelago Gauntlet & PvE squads). */
  archetype?: EnemyArchetypeId;
  colorIndex: number;
  color: string;
}

/** Battlefield map scale preset: 60m Duel (2p) vs 144m Grand (3-4p). */
export type MapScale = "duel" | "grand";

/** Lobby map scale choice allowing automatic selection by player count. */
export type MapScaleChoice = "auto" | MapScale;

/** Voxel grid & chunk geometry dimensions for a sculpted SDF world. */
export interface SdfDimensions {
  nx: number;
  ny: number;
  nz: number;
  voxelSize: number;
  chunkSize: number;
}

/** Interactive environmental hazard types scattered across sculpted islands. */
export type HazardType =
  | "blast_barrel"
  | "steam_geyser"
  | "thorn_patch"
  | "spark_mine";

/** Authoritative runtime state for one interactive environmental hazard. */
export interface HazardState {
  id: string;
  type: HazardType;
  position: Vec3;
  radius: number;
  active: boolean;
  armed?: boolean;
}

/** Risk-reward air-drop crate archetype. */
export type EvoPodKind = "evo_dna" | "coin_cache" | "super_gadget";

/** Parachuting or landed Evolution Pod / supply crate pickup state. */
export interface EvoPodState {
  id: string;
  position: Vec3;
  collected: boolean;
  spawnedAtTurn: number;
  parachuting: boolean;
  kind?: EvoPodKind;
}

/** Detailed hardpoint card offered in a mutation draft (including swap info when full). */
export interface DraftCardOption {
  mutationId: MutationId;
  slot: HardpointSlot;
  replacesMutationId: MutationId | null;
}

/** Queued 1-of-3 hardpoint mutation draft prompt for a critter. */
export interface PendingDraftState {
  playerId: string;
  options: MutationId[];
  cards: DraftCardOption[];
  rerollsRemaining: number;
  requiresSlotSwap: boolean;
}

/** Lobby configuration message sent from client to room server. */
export interface LobbyConfigMessage {
  type: "LOBBY_CONFIG";
  theme?: ThemeId;
  mode?: GameMode;
  botCount?: number;
  botDifficulty?: BotDifficulty;
  isPublic?: boolean;
  mapScale?: MapScaleChoice;
  maxRounds?: RoundCountChoice;
  species?: SpeciesId;
  team?: TeamId;
  color?: string;
  bonusGadget?: GadgetId | null;
  startingLoadout?: GadgetId[];
}

/** Lobby participant configuration before match start. */
export interface LobbyPlayer {
  id: string;
  name: string;
  species: SpeciesId;
  team: TeamId;
  color?: string;
  isBot: boolean;
  connected: boolean;
  ready?: boolean;
  bonusGadget?: GadgetId | null;
  startingLoadout?: GadgetId[];
}

/** Serializable pre-match room lobby state. */
export interface LobbyState {
  roomCode: string;
  hostId: string;
  theme: ThemeId;
  mode: GameMode;
  botCount: number;
  botDifficulty?: BotDifficulty;
  isPublic?: boolean;
  mapScale?: MapScaleChoice;
  maxRounds?: RoundCountChoice;
  started: boolean;
  spectatorCount?: number;
  players: LobbyPlayer[];
}

/** Player seed entry supplied when initializing a match. */
export interface MatchPlayerSeed {
  id: string;
  name: string;
  species: SpeciesId;
  team?: TeamId | 0 | 1 | null;
  isBot?: boolean;
  archetype?: EnemyArchetypeId;
  color?: string;
  bonusGadget?: GadgetId | null;
  unlockedBonusGadgets?: GadgetId[];
  startingLoadout?: GadgetId[];
  /** Optional PvE campaign HP multiplier (e.g., 0.75 early tutorial, 1.25 veteran boss guard). */
  hpScale?: number;
  /** Optional pre-equipped PvE campaign mutations for elite story foes. */
  startingMutations?: readonly MutationId[];
}

/** Optional PvE-only capped combat modifiers derived from Talents, Siege Forge, Relics & Species Mastery. */
export interface MatchCombatBonusProfile {
  readonly damageBonusPct: number;
  readonly carveBonusPct: number;
  readonly knockbackBonusPct: number;
  readonly bonusMaxHp: number;
  readonly firstHitArmorPct: number;
  readonly bonusStartingCoins: number;
  readonly rewardGoldBonusPct: number;
  readonly braceHealHp: number;
  readonly windResistPct: number;
  readonly overdriveEarlyCycles: number;
  readonly forgeLevels: Readonly<Partial<Record<StandardGadgetId, number>>>;
}

/** Optional Act Boss override for Story Campaign boss sieges across all 4 biomes. */
export interface CampaignBossOverrideConfig {
  readonly name: string;
  readonly maxHp: number;
  readonly turretHp: number;
  readonly accentColor?: string;
}

/** Alias preserving compatibility with earlier MatchPlayerConfig name. */
export type MatchPlayerConfig = MatchPlayerSeed;

/** Configuration required to instantiate an authoritative match. */
export interface MatchConfig {
  roomCode?: string;
  matchId?: string;
  seed: number;
  theme: ThemeId;
  mode: GameMode;
  botDifficulty?: BotDifficulty;
  mapScale?: MapScaleChoice;
  maxRounds?: number;
  roundCount?: number;
  /** Optional starting stage index (1..4) for Archipelago Gauntlet mode (defaults to 1). */
  gauntletStage?: number;
  startingCoins?: number;
  floodDurationSec?: number;
  turnDurationMs?: number;
  retreatDurationMs?: number;
  /** Optional fixed island wind vector (e.g. for deterministic Daily Siege Puzzles). */
  fixedWind?: Vec3;
  /** Optional Story Campaign mission ID (`"m1_1"`..`"m4_6"`), preserving mission biome theme even in boss mode. */
  campaignMissionId?: string;
  /** Optional active Campaign Mutator IDs (`high_winds`, `fortified_garrison`, `overdrive_surge`, etc.). */
  campaignMutators?: readonly string[];
  /** Optional Story Campaign Act Boss override (custom name, carapace HP, and turret HP). */
  campaignBossOverride?: CampaignBossOverrideConfig;
  /** Optional PvE-only per-player combat bonuses (Talents, Siege Forge, Relics, Species Mastery). */
  playerCombatBonuses?: Readonly<Record<string, MatchCombatBonusProfile>>;
  players: MatchPlayerSeed[];
}

/** Terminal reason explaining how the match concluded. */
export type MatchEndReason =
  | "elimination"
  | "score"
  | "flood_ko"
  | "flood_draw";

/** Complete authoritative match state snapshot. */
export interface MatchState {
  matchId: string;
  roomCode: string;
  seed: number;
  theme: ThemeId;
  mode: GameMode;
  mapScale: MapScale;
  phase: TurnPhase;
  round: number;
  maxRounds: number;
  overdriveGrantedRound?: number;
  turnNumber: number;
  activeCritterId: string | null;
  activePlayerId: string | null;
  phaseTimerMs: number;
  phaseTimeRemainingSec: number;
  waterLevel: number;
  floodTargetWaterLevel: number | null;
  matchEndReason: MatchEndReason | null;
  wind: Vec3;
  critters: CritterState[];
  evoPods: EvoPodState[];
  hazards?: HazardState[];
  bridges?: DestructibleBridgeState[];
  watchtowers?: WatchtowerAnchor[];
  boss?: BossState | null;
  gauntlet?: GauntletRunState | null;
  campaignMissionId?: string;
  pendingDrafts: PendingDraftState[];
  carveLog: CarveOp[];
  scores: Record<string, number>;
  teamScores: Record<TeamId, number>;
  winnerId: string | null;
  winnerTeam: TeamId | null;
  roundWinners: Array<string | TeamId | null>;
}

/** One arcing artillery strike resolved during an Ironback Dreadnought Boss turn. */
export interface BossStrikeTrajectory {
  zoneId: string;
  kind: BossTelegraphKind;
  originPart: "turret_left" | "turret_right" | "core";
  origin: Vec3;
  target: Vec3;
  path: Vec3[];
  damage: number;
  radius: number;
  carveOp: CarveOp | null;
  hitCritterIds: string[];
}

/** Discrete match engine event emitted for VFX, SFX, and UI updates. */
export type EngineEvent =
  | {
      type: "PHASE_CHANGED";
      phase: TurnPhase;
      activePlayerId: string | null;
    }
  | {
      type: "SHOT_RESOLVED";
      shooterId: string;
      gadgetId: GadgetId;
      simulation: ShotSimulationResult;
    }
  | {
      type: "SPECIES_SKILL_USED";
      playerId: string;
      skillId: SpeciesSkillId;
      origin: Vec3;
      destination?: Vec3;
      simulation?: ShotSimulationResult;
    }
  | {
      type: "TERRAIN_CARVED";
      op: CarveOp;
      dirtyChunks: string[];
    }
  | {
      type: "HAZARD_TRIGGERED";
      hazardId: string;
      hazardType: HazardType;
      position: Vec3;
      affectedCritterIds: string[];
    }
  | {
      type: "EVO_POD_SPAWNED";
      pod: EvoPodState;
    }
  | {
      type: "EVO_POD_COLLECTED";
      playerId: string;
      podId: string;
      bonusGadget: GadgetId | null;
      podKind?: EvoPodKind;
      healedHp?: number;
    }
  | {
      type: "MUTATION_EQUIPPED";
      playerId: string;
      slot: HardpointSlot;
      mutationId: MutationId;
      apex: ApexId | null;
    }
  | {
      type: "COINS_EARNED";
      playerId: string;
      amount: number;
      reason: string;
      newBalance: number;
    }
  | {
      type: "ABILITY_PURCHASED";
      playerId: string;
      gadgetId: GadgetId;
      isRefill: boolean;
      replacedGadgetId: GadgetId | null;
      cost: number;
      refund: number;
      newBalance: number;
    }
  | {
      type: "ABILITY_HEALED";
      playerId: string;
      amount: number;
      newHp: number;
    }
  | {
      type: "OVERDRIVE_GRANTED";
      round: number;
      gadgetId: OverdriveGadgetId;
    }
  | {
      type: "WATER_ROSE";
      waterLevel: number;
    }
  | {
      type: "WATER_RESCUED";
      playerId: string;
      position: Vec3;
      damage: number;
    }
  | {
      type: "FINAL_FLOOD_STARTED";
      targetWaterLevel: number;
      durationSec: number;
    }
  | {
      type: "CRITTER_ENGULFED";
      playerId: string;
      position: Vec3;
      waterLevel: number;
    }
  | {
      type: "VINE_GRAPPLED";
      playerId: string;
      from: Vec3;
      to: Vec3;
      isPodPull?: boolean;
    }
  | {
      type: "WIND_NUDGED";
      playerId: string;
      wind: Vec3;
    }
  | {
      type: "CRITTER_BRACED";
      playerId: string;
      position: Vec3;
    }
  | {
      type: "BRIDGE_COLLAPSED";
      bridgeId: string;
      position: Vec3;
      droppedCritterIds: string[];
      triggeredBy?: string | null;
    }
  | {
      type: "WATCHTOWER_COLLAPSED";
      watchtowerId: string;
      position: Vec3;
      droppedCritterIds: string[];
      triggeredBy?: string | null;
    }
  | {
      type: "BOSS_STRIKE_RESOLVED";
      bossId: string;
      phase: BossPhase;
      strikes: BossStrikeTrajectory[];
    }
  | {
      type: "BOSS_TELEGRAPH_UPDATED";
      bossId: string;
      phase: BossPhase;
      telegraphs: BossTelegraphZone[];
    }
  | {
      type: "BOSS_PHASE_CHANGED";
      bossId: string;
      phase: BossPhase;
      hp: number;
      maxHp: number;
      spawnedReinforcementIds?: string[];
    }
  | {
      type: "BOSS_TURRET_BROKEN";
      bossId: string;
      turret: "left" | "right";
      bothBroken: boolean;
      bonusDamage: number;
      attackerId?: string | null;
    }
  | {
      type: "BOSS_DEFEATED";
      bossId: string;
      position: Vec3;
      killerId?: string | null;
    }
  | {
      type: "GAUNTLET_STAGE_CLEARED";
      stageIndex: number;
      maxStages: number;
      nextStageIndex: number | null;
      stageTitle: string;
      runComplete: boolean;
    }
  | {
      type: "ROUND_ENDED";
      round: number;
      winnerLabel: string;
    }
  | {
      type: "MATCH_ENDED";
      winnerLabel: string;
    };
