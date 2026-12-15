import {
  APEX_CATALOG,
  DEFAULT_STARTING_COINS,
  EMOTE_CATALOG,
  EMOTE_IDS,
  GADGET_CATALOG,
  STANDARD_GADGET_IDS,
  GAME_TITLE,
  HARDPOINT_SLOTS,
  MAX_LOADOUT_SLOTS,
  MAX_MEND_BREW_PER_ROUND,
  MUTATION_CATALOG,
  OVERDRIVE_TRIGGER_CYCLE,
  PLAYER_COLOR_PALETTE,
  ROUND_COUNT_CHOICES,
  SPECIES_CATALOG,
  SPECIES_IDS,
  SPECIES_SKILL_CATALOG,
  validateAndBuildStartingLoadout,
  type BallisticArcMode,
  type BotDifficulty,
  type CritterState,
  type EmoteId,
  type GadgetId,
  type GameMode,
  type HardpointSlot,
  type MapScaleChoice,
  type MatchState,
  type MutationId,
  type OverdriveGadgetId,
  type PendingDraftState,
  type PublicRoomSummary,
  type RoundCountChoice,
  type SpeciesId,
  type StandardGadgetId,
  type TeamId,
  type ThemeId,
  type TurnPhase,
  type WindDriftReadout,
  type WindDriftZone,
} from "@critter/shared";
import type { AnnouncerCaption } from "../audio/announcer.js";
import type { CameraMode } from "../game/cameraRig.js";
import {
  buildDailySiegePuzzle,
  type DailySiegePuzzleSpec,
} from "../game/dailySiegePuzzle.js";
import type { DronePlayerMarkerData } from "../game/droneProjection.js";
import type {
  ReplayPlaybackSpeed,
  ReplayProgress,
} from "../game/replaySystem.js";
import {
  getCompactWeaponCue,
  TUTORIAL_STEPS,
  type TutorialBannerCommand,
  type TutorialSpotlightTarget,
  type TutorialState,
} from "../game/tutorialCoach.js";
import type { LobbyViewState } from "../net/gameClient.js";
import {
  COSMETIC_ACCENT_CATALOG,
  getPlayerRank,
  type AchievementDefinition,
  type PlayerProfile,
  type PlayerRankInfo,
} from "../profile/progression.js";
import {
  DEFAULT_KEYBINDS,
  formatKeyCodeLabel,
  type KeybindMap,
} from "../profile/settingsStore.js";
import {
  getEmoteUiIcon,
  getGadgetSvgIcon,
  getMutationSvgIcon,
  getSlotSvgIcon,
  getSpeciesSkillSvgIcon,
  getSpeciesTraitIcon,
  getUiIcon,
} from "./icons.js";

/** Default balanced starting 3-ability kit (cost 55, 45 Siege Coins remaining). */
export const DEFAULT_STARTING_LOADOUT: readonly GadgetId[] = [
  "gale_mortar",
  "quake_club",
  "vine_grapple",
];

/** Resolve the crisp 256px 3D rendered portrait URL for any playable Critter Siege species. */
export function getSpeciesPortraitUrl(
  species: SpeciesId,
  baseOverride?: string,
): string {
  const raw = (baseOverride ?? import.meta.env?.BASE_URL ?? "/").trim();
  const base = !raw ? "/" : raw.endsWith("/") ? raw : `${raw}/`;
  return `${base}portraits/${species}.jpg`;
}

/** Breakdown displayed on the Match Over Siege Essence summary modal. */
export interface MatchEssenceBreakdown {
  finishedBonus: number;
  koBonus: number;
  kos: number;
  podBonus: number;
  pods: number;
  winBonus: number;
  totalEarned: number;
  newBalance: number;
  bonusEssence?: number;
  xpEarned?: number;
  rankBefore?: PlayerRankInfo;
  rankAfter?: PlayerRankInfo;
  newlyUnlockedAchievements?: readonly AchievementDefinition[];
}

/** Single post-match standout accolade displayed above the Match Over scoreboard. */
export interface MatchHighlight {
  id: "damage" | "kos" | "pods" | "survivor";
  title: string;
  playerName: string;
  playerColor: string;
  valueText: string;
}

/** Compute up to 3 deterministic post-match MVP highlights from final critter stats. */
export function computeMatchHighlights(
  critters: readonly CritterState[],
): MatchHighlight[] {
  if (critters.length === 0) {
    return [];
  }
  const highlights: MatchHighlight[] = [];
  const byDamage = [...critters].sort(
    (a, b) =>
      b.damageDealt - a.damageDealt ||
      b.kills - a.kills ||
      b.score - a.score ||
      a.id.localeCompare(b.id),
  );
  const topDmg = byDamage[0];
  if (topDmg && topDmg.damageDealt > 0) {
    highlights.push({
      id: "damage",
      title: "Heavy Hitter",
      playerName: topDmg.name,
      playerColor: topDmg.color,
      valueText: `${Math.round(topDmg.damageDealt)} DMG`,
    });
  }

  const byKills = [...critters].sort(
    (a, b) =>
      b.kills - a.kills ||
      b.damageDealt - a.damageDealt ||
      b.score - a.score ||
      a.id.localeCompare(b.id),
  );
  const topKo = byKills[0];
  if (topKo && topKo.kills > 0) {
    highlights.push({
      id: "kos",
      title: "Apex Hunter",
      playerName: topKo.name,
      playerColor: topKo.color,
      valueText: `${topKo.kills} ${topKo.kills === 1 ? "KO" : "KOs"}`,
    });
  }

  const byPods = [...critters].sort(
    (a, b) =>
      b.podsCollected - a.podsCollected ||
      b.score - a.score ||
      a.id.localeCompare(b.id),
  );
  const topPods = byPods[0];
  if (topPods && topPods.podsCollected > 0) {
    highlights.push({
      id: "pods",
      title: "Pod Scavenger",
      playerName: topPods.name,
      playerColor: topPods.color,
      valueText: `${topPods.podsCollected} ${topPods.podsCollected === 1 ? "POD" : "PODS"}`,
    });
  }

  if (highlights.length < 3) {
    const aliveCritters = critters
      .filter((c) => c.alive && c.hp > 0)
      .sort(
        (a, b) => b.hp - a.hp || b.score - a.score || a.id.localeCompare(b.id),
      );
    const topAlive = aliveCritters[0];
    if (topAlive) {
      highlights.push({
        id: "survivor",
        title: "Iron Survivor",
        playerName: topAlive.name,
        playerColor: topAlive.color,
        valueText: `${Math.ceil(topAlive.hp)} HP`,
      });
    }
  }

  return highlights.slice(0, 3);
}

/** Directional target pip rendered on the top compass bar. */
export interface CompassPip {
  bearingRad: number;
  distanceM: number;
  color?: string;
  label?: string;
}

/** Nearest rival & Evo Pod directional markers for the top compass bar. */
export interface HudCompassState {
  rival: CompassPip | null;
  evoPod: CompassPip | null;
}

/** Callbacks raised by HudController when the user interacts with lobby or HUD controls. */
export interface HudCallbacks {
  onNameChange: (name: string) => void;
  onColorChange: (color: string) => void;
  onSelectSpecies: (species: SpeciesId) => void;
  onUnlockSpecies: (species: SpeciesId) => void;
  onUnlockCosmetic?: (cosmeticId: string) => void;
  onSelectBonusGadget?: (gadget: GadgetId | null) => void;
  onUnlockBonusGadget?: (gadget: GadgetId) => void;
  onStartingLoadoutChange: (loadout: GadgetId[]) => void;
  onThemeChange: (theme: ThemeId) => void;
  onGameModeChange: (mode: GameMode) => void;
  onMapScaleChange?: (mapScale: MapScaleChoice) => void;
  onMaxRoundsChange?: (maxRounds: RoundCountChoice) => void;
  onBotCountChange: (count: number) => void;
  onBotDifficultyChange?: (difficulty: BotDifficulty) => void;
  onPublicVisibilityChange?: (isPublic: boolean) => void;
  onPlaySandbox: () => void;
  onPlayDailyPuzzle?: () => void;
  onExportProfileCode?: () => string;
  onImportProfileCode?: (code: string) => void;
  onCreateRoom: () => void;
  onQuickPlay?: () => void;
  onJoinRoom: (roomCode: string) => void;
  onSpectateRoom?: (roomCode: string) => void;
  onRefreshPublicRooms?: () => void;
  onSetReady?: (ready: boolean) => void;
  onKickPlayer?: (targetPlayerId: string) => void;
  onTransferHost?: (targetPlayerId: string) => void;
  onSendEmote?: (emoteId: EmoteId) => void;
  onSendTeamPing?: () => void;
  onWatchReplay?: () => void;
  onCopyReplayLink?: () => void;
  onReplayTogglePlay?: () => void;
  onReplaySpeedChange?: (speed: ReplayPlaybackSpeed) => void;
  onReplayStepNext?: () => void;
  onReplayRestart?: () => void;
  onReplayExit?: () => void;
  onStartOnlineMatch: () => void;
  onLeaveRoom: () => void;
  onCopyInviteLink: () => void;
  onSelectGadget: (gadgetId: GadgetId) => void;
  onActivateSpeciesSkill?: () => void;
  onBuyAbility: (gadgetId: GadgetId, replaceGadgetId?: GadgetId) => void;
  onPickMutation: (mutationId: MutationId, replaceSlot?: HardpointSlot) => void;
  onRerollDraft: () => void;
  onToggleMute: () => void;
  onToggleMusicMute: () => void;
  onToggleNarratorMute?: () => void;
  onArmoryOpenChange?: (open: boolean) => void;
  onPlayAgain: () => void;
  onBackToLobby: () => void;
  onUiFireTrigger?: () => void;
  onStartFireCharge?: () => void;
  onReleaseFireCharge?: () => void;
  onUiFireStart?: () => void;
  onUiFireRelease?: () => void;
  onUiFireCancel?: () => void;
  onDronePingCritter?: (critterId: string) => void;
  onToggleArcMode?: () => void;
  onTogglePause?: () => void;
  onResumeMatch?: () => void;
  onRestartMatch?: () => void;
  onToggleTutorial?: () => void;
  onSetTutorialEnabled?: (enabled: boolean) => void;
  onTutorialCommand?: (command: TutorialBannerCommand) => void;
  onTutorialSkip?: () => void;
  onTutorialReplay?: () => void;
  onTutorialPrevStep?: () => void;
  onTutorialNextStep?: () => void;
  onOpenSettings?: () => void;
  onRematchLobby?: () => void;
  onEndRetreat?: () => void;
  onUiHover?: () => void;
  onUiTabSwitch?: () => void;
}

/** Directional indicator for accessible Visual Sound Cues captions. */
export type VisualSoundCueDirection =
  | "left"
  | "right"
  | "ahead"
  | "behind"
  | "center";

/** Visual style of the viewport-center AAA hit-confirm marker. */
export type HitmarkerKind = "hit" | "big" | "ko" | "shield";

/** Accent tone for tactical Combat Feed event entries. */
export type CombatFeedTone = "damage" | "ko" | "hazard" | "evo" | "info";

/** Visual impact magnitude tier for 3D-projected floating combat popups. */
export type FloatingPopupTier = "normal" | "big" | "crit" | "ko";

/** Visual accent tone for kinetic center-screen combat callout stamps. */
export type CombatCalloutTone = "crit" | "ko" | "combo" | "trickshot";

/** Per-frame dynamic HUD input during an active match. */
export interface HudFrameState {
  matchState: MatchState;
  localPlayerId: string | null;
  cameraMode: CameraMode;
  cameraYawRad?: number;
  selectedGadget: GadgetId;
  charging: boolean;
  chargePower: number;
  lmbCharging?: boolean;
  inSweetSpot?: boolean;
  rmbZooming?: boolean;
  arcMode?: BallisticArcMode;
  aimPower?: number;
  aimPitchRad?: number;
  aimDistanceMeters?: number | null;
  aimTargetLocked?: boolean;
  aimLandsInWater?: boolean;
  windHaloOverWater?: boolean;
  windDrift?: WindDriftReadout | null;
  windDriftZone?: WindDriftZone | null;
  lastShotPower?: number | null;
  lastShotBracketHint?: string | null;
  seekerHomingLocked?: boolean;
  distanceAdjustDir?: -1 | 0 | 1;
  muted: boolean;
  musicMuted: boolean;
  narratorMuted?: boolean;
  armoryOpen?: boolean;
  dronePingActive: boolean;
  essenceBreakdown: MatchEssenceBreakdown | null;
  showQuickStartHint?: boolean;
  compass?: HudCompassState;
  pointerLocked?: boolean;
  canFire?: boolean;
  shotPlaybackActive?: boolean;
  localMoveStamina?: number;
  droneMarkers?: readonly DronePlayerMarkerData[];
  tutorialState?: TutorialState;
  tutorialClockFrozen?: boolean;
  isSpectator?: boolean;
  hasReplay?: boolean;
  replayProgress?: ReplayProgress | null;
  onlineRttMs?: number | null;
  canRematchOnlineHost?: boolean;
  canEndRetreat?: boolean;
}

/** Local lobby selection state managed between HudController and main.ts. */
export interface LobbySelectionState {
  theme: ThemeId;
  gameMode: GameMode;
  mapScale?: MapScaleChoice;
  maxRounds?: RoundCountChoice;
  botCount: number;
  botDifficulty?: BotDifficulty;
  isPublic?: boolean;
  bonusGadget: GadgetId | null;
  startingLoadout: GadgetId[];
  joinCodeInput: string;
  tutorialEnabled?: boolean;
}

const BOT_DIFFICULTY_META: ReadonlyArray<{
  id: BotDifficulty;
  label: string;
  title: string;
}> = [
  { id: "casual", label: "Casual", title: "Relaxed aim & no pre-shot utilities" },
  { id: "tactical", label: "Tactical", title: "Balanced wind reading & tactics" },
  { id: "veteran", label: "Veteran", title: "Tighter aim & proactive skills/heals" },
  { id: "grandmaster", label: "GM", title: "Grandmaster pinpoint aim & hazard chains" },
];

const THEME_META: ReadonlyArray<{ id: ThemeId; shortLabel: string; label: string }> = [
  { id: "emerald_spire", shortLabel: "Emerald", label: "Emerald Spire" },
  { id: "canyon_arch", shortLabel: "Canyon", label: "Canyon Arch" },
  { id: "twin_pillars", shortLabel: "Pillars", label: "Twin Pillars" },
  { id: "mountain_spine", shortLabel: "Spine", label: "Mountain Spine" },
];

const MAP_SCALE_META: ReadonlyArray<{ id: MapScaleChoice; label: string; title: string }> = [
  { id: "auto", label: "Auto", title: "2p = 60m Duel · 3–4p = 144m Grand" },
  { id: "duel", label: "2p 60m", title: "Compact 60m Duel Island" },
  { id: "grand", label: "4p 144m", title: "Massive 144m Grand Archipelago" },
];

const ROUND_COUNT_META: ReadonlyArray<{
  id: RoundCountChoice;
  label: string;
  title: string;
}> = ROUND_COUNT_CHOICES.map((rounds) => ({
  id: rounds,
  label: `${rounds} Rds`,
  title: `Play all ${rounds} rounds — no round time limit, rounds end only on KO`,
}));

const SLOT_LABELS: Record<HardpointSlot, string> = {
  back: "BACK",
  legs: "LEGS",
  offense: "GEAR",
  crest: "CREST",
};

const SPECIES_BADGE_META: Record<
  SpeciesId,
  { shortName: string; traitLabel: string; roleLabel: string; accent: string }
> = {
  mole: { shortName: "Mole", traitLabel: "Seismic", roleLabel: "Excavator", accent: "#f97316" },
  norway_rat: { shortName: "Rat", traitLabel: "Barrage", roleLabel: "Skirmisher", accent: "#38bdf8" },
  badger: { shortName: "Badger", traitLabel: "Boulder", roleLabel: "Brawler", accent: "#22c55e" },
  glider_squirrel: { shortName: "Squirrel", traitLabel: "Updraft", roleLabel: "Skyrider", accent: "#fb7185" },
  hedgehog: { shortName: "Hedgehog", traitLabel: "Quills", roleLabel: "Sniper", accent: "#eab308" },
  armadillo: { shortName: "Armadillo", traitLabel: "Cannon", roleLabel: "Striker", accent: "#c084fc" },
};

export const MUTATION_STAT_CHIPS: Record<MutationId, readonly [string, string]> = {
  glider_wings: ["Glide Wings", "+60% Air Control"],
  rocket_pack: ["+25% Mobility", "+15% Knockback"],
  spring_paws: ["+24% Jump", "+12% Move Speed"],
  strider_spurs: ["+20% Mobility", "+25% Retreat · Slope Cling"],
  twin_pod: ["+12% Blast Dmg", "+1 Mini Dart"],
  burrow_claws: ["+30% Carve", "[F] Foxhole"],
  optic_visor: ["Steady Charge", "Longer Guide · +25% Carve"],
  predator_crest: ["+14% Weapon Dmg", "+15% Carve Radius"],
};

const GADGET_SHORT_LABEL: Record<StandardGadgetId | OverdriveGadgetId, string> = {
  gale_mortar: "Mortar",
  quake_club: "Scatter",
  vine_grapple: "Grapple",
  spore_burst: "Cluster",
  burrow_bore: "Drill",
  seeker_firefly: "Firefly",
  gravity_mine: "Vortex",
  shock_magnet: "Magnet",
  mend_brew: "Brew",
  napalm_bomb: "NAPALM",
  thunder_barrage: "THUNDER",
  meteor_swarm: "METEOR",
  singularity_rift: "RIFT",
  acorn_nuke: "NUKE",
};

const GADGET_SLOT_ACCENT: Record<StandardGadgetId | OverdriveGadgetId, string> = {
  gale_mortar: "#fb923c",
  quake_club: "#fb7185",
  vine_grapple: "#34d399",
  spore_burst: "#fbbf24",
  burrow_bore: "#f97316",
  seeker_firefly: "#38f5ff",
  gravity_mine: "#c084fc",
  shock_magnet: "#60a5fa",
  mend_brew: "#4ade80",
  napalm_bomb: "#ff5a1f",
  thunder_barrage: "#38bdf8",
  meteor_swarm: "#fb923c",
  singularity_rift: "#d8b4fe",
  acorn_nuke: "#facc15",
};

const GADGET_SHORT_TOOLTIP: Record<StandardGadgetId | OverdriveGadgetId, string> = {
  gale_mortar: "Gale Mortar — Wind-curved explosive crater shell",
  quake_club: "Gale Scatter — Wide-cone pneumatic wind shotgun blast",
  vine_grapple: "Vine Grapple — Climb cliffs or rappel safely down (6/rd, 1/turn)",
  spore_burst: "Scatter Bomb — Bouncing canister that bursts into 5 fragmentation bomblets",
  burrow_bore: "Burrow Bore — Drills straight through rock walls",
  seeker_firefly: "Seeker Firefly — Wind-ignoring GPS homing missile onto any hovered or clicked rival",
  gravity_mine: "Gravity Mine — Pulls rivals inward before blast",
  shock_magnet: "Shock Magnet — Snaps onto rock and jolts rivals away",
  mend_brew: "Mend Brew — Purchased healing potion (+45 HP, max 2/round, no free refill)",
  napalm_bomb: "Napalm Firebomb — Overdrive: Carpet of 6 scorching fireballs",
  thunder_barrage: "Thunderhead Strike — Overdrive: 5 sequential high-voltage lightning bolts",
  meteor_swarm: "Meteor Swarm — Overdrive: 7 flaming sky-boulders from orbit",
  singularity_rift: "Singularity Rift — Overdrive: Cosmic vacuum vortex + supernova blast",
  acorn_nuke: "Acorn Nuke — Final-Round Overdrive: Colossal island-splitting tactical mega-nuke",
};

const GADGET_CONCISE_EFFECT: Record<StandardGadgetId | OverdriveGadgetId, string> = {
  gale_mortar: "Wind-curved explosive mortar · ∞",
  quake_club: "6m wind-shotgun knockback blast · ∞",
  vine_grapple: "Free-action cliff zip & rappel",
  spore_burst: "Bursts into 5 fragmentation bomblets",
  burrow_bore: "Drills 0.6s through solid rock",
  seeker_firefly: "Wind-ignoring GPS homing missile",
  gravity_mine: "Vortex implosion yanks rivals",
  shock_magnet: "Electrified ledge-jolt beacon",
  mend_brew: "Purchased +45 HP potion · max 2/rd",
  napalm_bomb: "Overdrive · 6 scorching fireballs",
  thunder_barrage: "Overdrive · 5 lightning bolts",
  meteor_swarm: "Overdrive · 7 orbital meteors",
  singularity_rift: "Overdrive · Vacuum + supernova",
  acorn_nuke: "Final Overdrive · Colossal mega-nuke",
};

const SAFE_HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** Validate a 6-digit hex CSS color string to prevent inline style injection. */
export function sanitizeCssColor(raw: string, fallback = "#38bdf8"): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (SAFE_HEX_COLOR_RE.test(trimmed)) {
    return trimmed;
  }
  return SAFE_HEX_COLOR_RE.test(fallback) ? fallback : "#38bdf8";
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

interface DroneMarkerCacheEntry {
  el: HTMLDivElement;
  lastClass: string;
  lastTransform: string;
  lastColor: string;
  lastTitle: string;
  lastCritterId: string;
  lastAngle: string;
  lastSig: string;
}

const COMPASS_STRIP_HALF_TRAVEL_PX = 104.16;

const VALID_TUTORIAL_COMMANDS: ReadonlySet<string> = new Set<TutorialBannerCommand>([
  "pick_nearest_enemy",
  "toggle_arc",
  "select_mortar",
  "select_scatter",
  "select_grapple",
  "power_down",
  "power_up",
  "fire_now",
]);

function isTutorialBannerCommand(
  value: string | undefined,
): value is TutorialBannerCommand {
  return value !== undefined && VALID_TUTORIAL_COMMANDS.has(value);
}

/**
 * Ultra-modern grandma-friendly DOM Lobby and In-Game HUD controller for Critter Siege.
 * Displays crisp 3D character portraits, 10-ability Lobby Loadout Customizer,
 * configurable round clock + Final-Minute Overdrive Key 7 slot + Final Deluge alert,
 * Anytime Siege Coin Armory modal (`B`), independent Music (`N`), SFX (`M`), and
 * Sarcastic Announcer (`K`) toggles with live sports broadcast ticker, clickable
 * camera pills, live accessible Hold-to-Stretch Power Bar, `HOLD TO FIRE` button, and `?` Quick Controls.
 */
export class HudController {
  private readonly root: HTMLElement;
  private readonly callbacks: HudCallbacks;

  private readonly lobbyLayer: HTMLDivElement;
  private readonly gameLayer: HTMLDivElement;
  private readonly droneOverlay: HTMLDivElement;
  private readonly draftModal: HTMLDivElement;
  private readonly armoryModal: HTMLDivElement;
  private readonly pauseModal: HTMLDivElement;
  private readonly matchOverModal: HTMLDivElement;
  private readonly toastEl: HTMLDivElement;
  private readonly soundCueContainerEl: HTMLDivElement;
  private visualSoundCuesEnabled = false;
  private readonly soundCueTimers = new Set<ReturnType<typeof setTimeout>>();

  // Fast-updated In-Game HUD references
  private readonly topStackEl: HTMLDivElement;
  private readonly topRoundEl: HTMLSpanElement;
  private readonly topRoundCycleEl: HTMLSpanElement;
  private readonly topPhaseEl: HTMLSpanElement;
  private readonly topTimerEl: HTMLSpanElement;
  private readonly topActiveEl: HTMLSpanElement;
  private readonly windWidgetEl: HTMLDivElement;
  private readonly windArrowEl: HTMLDivElement;
  private readonly windSpeedEl: HTMLSpanElement;
  private readonly topRttEl: HTMLSpanElement;
  private lastRttText = "";

  private readonly compassBarEl: HTMLDivElement;
  private readonly compassRivalEl: HTMLDivElement;
  private readonly compassPodEl: HTMLDivElement;

  private readonly tutorialToggleBtnEl: HTMLButtonElement;
  private readonly tutorialBannerEl: HTMLElement;
  private readonly helpBtnEl: HTMLButtonElement;
  private readonly helpCardEl: HTMLDivElement;
  private readonly standingsPanelEl: HTMLDivElement;
  private readonly standingsTitleEl: HTMLSpanElement;
  private readonly standingsChevronEl: HTMLSpanElement;
  private readonly standingsBodyEl: HTMLDivElement;
  private readonly musicMuteBtnEl: HTMLButtonElement;
  private readonly narratorMuteBtnEl: HTMLButtonElement;
  private readonly muteBtnEl: HTMLButtonElement;
  private readonly emoteToggleBtnEl: HTMLButtonElement;
  private readonly settingsBtnEl: HTMLButtonElement;
  private readonly pauseBtnEl: HTMLButtonElement;
  private readonly floodAlertEl: HTMLDivElement;
  private readonly shotCamBadgeEl: HTMLDivElement;
  private readonly chipcamBadgeEl: HTMLDivElement;
  private readonly spectatorBadgeEl: HTMLDivElement;
  private readonly emoteBarEl: HTMLDivElement;
  private readonly emoteCalloutEl: HTMLDivElement;
  private readonly replayBarEl: HTMLDivElement;

  private readonly turnBannerEl: HTMLDivElement;
  private readonly turnBannerAvatarEl: HTMLImageElement;
  private readonly turnBannerTitleEl: HTMLDivElement;
  private readonly turnBannerSubEl: HTMLDivElement;
  private readonly combatCalloutEl: HTMLDivElement;
  private readonly combatCalloutTitleEl: HTMLDivElement;
  private readonly combatCalloutSubEl: HTMLDivElement;

  private readonly bottomLeftEl: HTMLDivElement;
  private readonly bottomCenterEl: HTMLDivElement;
  private readonly blAvatarEl: HTMLImageElement;
  private readonly blTeamEl: HTMLSpanElement;
  private readonly blShieldEl: HTMLSpanElement;
  private readonly blGuardEl: HTMLSpanElement;
  private readonly blHpTextEl: HTMLSpanElement;
  private readonly blHpFillEl: HTMLDivElement;
  private blHpGhostEl: HTMLDivElement | null = null;
  private lastHudHpPct = 100;
  private blMoveFillEl: HTMLDivElement | null = null;
  private readonly blEvoCircleEl: SVGCircleElement;
  private readonly blEvoTextEl: HTMLSpanElement;
  private readonly blHardpointsEl: HTMLDivElement;
  private readonly blApexEl: HTMLDivElement;

  private readonly lookHintEl: HTMLDivElement;
  private readonly powerBarWrapEl: HTMLDivElement;
  private readonly powerBarTrackEl: HTMLDivElement;
  private readonly powerBarFillEl: HTMLDivElement;
  private readonly powerLastTickEl: HTMLDivElement;
  private readonly powerBracketChipEl: HTMLSpanElement;
  private readonly powerWindRelEl: HTMLSpanElement;
  private readonly powerWindArrowEl: HTMLSpanElement;
  private readonly powerWindTextEl: HTMLSpanElement;
  private readonly powerBarPctEl: HTMLSpanElement;
  private readonly powerBarLabelEl: HTMLSpanElement;
  private readonly arcModeBtnEl: HTMLButtonElement;
  private lastPowerBarModeSig = "";
  private lastPowerAriaValue = "";
  private lastArcMode: BallisticArcMode | null = null;
  private lastShotTickLeft = "";
  private lastBracketChipSig = "";
  private lastWindRelSig = "";
  private readonly quickStartEl: HTMLDivElement;
  private readonly hotbarListEl: HTMLDivElement;
  private readonly speciesSkillBtnEl: HTMLButtonElement;
  private readonly speciesSkillKbdEl: HTMLSpanElement;
  private readonly speciesSkillBadgeEl: HTMLSpanElement;
  private readonly speciesSkillIconEl: HTMLSpanElement;
  private readonly speciesSkillLabelEl: HTMLSpanElement;
  private lastSpeciesSkillSig = "";
  private readonly armoryBtnEl: HTMLButtonElement;
  private readonly armoryBtnCoinsEl: HTMLSpanElement;
  private readonly armoryBtnKbdEl: HTMLElement | null;
  private readonly holdFireBtnEl: HTMLButtonElement;
  private readonly holdFireBtnLabelEl: HTMLSpanElement;
  private readonly endRetreatBtnEl: HTMLButtonElement;
  private readonly endRetreatBtnKbdEl: HTMLElement | null;

  private readonly broadcastTickerEl: HTMLDivElement;
  private readonly broadcastTagEl: HTMLSpanElement;
  private readonly broadcastTextEl: HTMLDivElement;

  private readonly hitmarkerEl: HTMLDivElement;
  private readonly hitmarkerLabelEl: HTMLSpanElement;
  private readonly combatFeedEl: HTMLDivElement;

  private readonly droneBadgeEl: HTMLDivElement;
  private readonly droneMarkersEl: HTMLDivElement;
  private readonly droneMarkerEntries = new Map<string, DroneMarkerCacheEntry>();
  private readonly seenDroneMarkerIds = new Set<string>();
  private readonly popupLayerEl: HTMLDivElement;
  private readonly damageVignetteEl: HTMLDivElement;
  private readonly onWindowResizeBound: () => void;
  private readonly onModalKeyDownBound: (event: KeyboardEvent) => void;

  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private bannerTimer: ReturnType<typeof setTimeout> | null = null;
  private combatCalloutTimer: ReturnType<typeof setTimeout> | null = null;
  private broadcastTimer: ReturnType<typeof setTimeout> | null = null;
  private emoteCalloutTimer: ReturnType<typeof setTimeout> | null = null;
  private damageVignetteTimer: ReturnType<typeof setTimeout> | null = null;
  private hitmarkerTimer: ReturnType<typeof setTimeout> | null = null;
  private fireHintTimer: ReturnType<typeof setTimeout> | null = null;
  private bannerRectRafId: number | null = null;
  private readonly recentPopups: Array<{ x: number; y: number; atMs: number }> = [];
  private readonly popupTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly combatFeedTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly combatFeedRowTimers = new WeakMap<
    Element,
    [ReturnType<typeof setTimeout>, ReturnType<typeof setTimeout>]
  >();

  private keybinds: KeybindMap = { ...DEFAULT_KEYBINDS };
  private rulesExpanded = false;
  private multiplayerOpen = false;
  private autoOpenedInviteDrawer = false;
  private shopOpen = false;
  private backupOpen = false;
  private exportedCodePreview = "";
  private publicRooms: PublicRoomSummary[] = [];
  private publicRoomsError: string | null = null;
  private multiplayerError: string | null = null;
  private warmupStatus: {
    state: "idle" | "waking" | "ready" | "offline" | "mismatch";
    detail: string;
  } = { state: "idle", detail: "" };
  private cachedDailyPuzzleKey = "";
  private cachedDailyPuzzle: DailySiegePuzzleSpec | null = null;
  private activeModalEl: HTMLDivElement | null = null;
  private previouslyFocusedEl: HTMLElement | null = null;
  private lastChipcamActive = false;
  private loadoutOpen = false;
  private helpOpen = false;
  private emoteBarOpen = false;
  private standingsOpen = true;
  private armoryOpen = false;
  private lastArmoryPhase: TurnPhase | null = null;
  private lastArmoryRound = 0;
  private pauseOpen = false;
  private lastReplayBarSig = "";
  private pendingSwapTarget: GadgetId | null = null;
  private lastMatchState: MatchState | null = null;
  private lastLocalPlayerId: string | null = null;

  private lastHudAvatarSpecies: SpeciesId | null = null;
  private lastMuted: boolean | null = null;
  private lastMusicMuted: boolean | null = null;
  private lastNarratorMuted: boolean | null = null;
  private lastArmoryBtnCoins: number | null = null;
  private lastFireBtnSig = "";
  private lastPowerFillVal = "";
  private lastPowerPctText = "";
  private lastDroneBadgeText = "";
  private lastCompassSig = "";
  private lastTutorialAriaPressed: boolean | null = null;
  private cachedBannerRect: { left: number; right: number; bottom: number } | null =
    null;
  private cachedBannerRectDirty = true;
  private lastTimerIsFlood: boolean | null = null;
  private lastHardpointSig = "";
  private lastHotbarSig = "";
  private lastStandingsSig = "";
  private lastDraftSig = "";
  private lastArmorySig = "";
  private lastMatchOverSig = "";
  private lastLobbySig = "";
  private lastTopTelemetrySig = "";
  private lastStatusSig = "";
  private lastTutorialSig = "";
  private lastTutorialEnabled = true;
  private activeSpotlightTarget: TutorialSpotlightTarget = "none";
  private activeSpotlightLabel = "";
  private spotlightEls: HTMLElement[] = [];

  public constructor(root: HTMLElement, callbacks: HudCallbacks) {
    this.root = root;
    this.callbacks = callbacks;

    this.root.innerHTML = "";

    // 1. Lobby Layer (full-screen open 3D stage + compact floating left glass dock)
    this.lobbyLayer = document.createElement("div");
    this.lobbyLayer.className = "cs-lobby-layer";
    this.root.appendChild(this.lobbyLayer);

    // 2. In-Game HUD Layer
    this.gameLayer = document.createElement("div");
    this.gameLayer.className = "cs-game-layer cs-hidden";
    this.root.appendChild(this.gameLayer);

    // Subtle GPU-composited screen-edge damage flash & critical low-HP vignette
    this.damageVignetteEl = document.createElement("div");
    this.damageVignetteEl.className = "cs-damage-vignette";
    this.damageVignetteEl.setAttribute("aria-hidden", "true");
    this.gameLayer.appendChild(this.damageVignetteEl);

    // Cached floating 3D-projected combat popup layer
    this.popupLayerEl = document.createElement("div");
    this.popupLayerEl.className = "cs-popup-layer";
    this.gameLayer.appendChild(this.popupLayerEl);

    // Top-left compact telemetry pill + compass pips + top-right utility chrome
    const topBar = document.createElement("div");
    topBar.className = "cs-top-bar";
    topBar.innerHTML = `
      <div class="cs-top-center-stack">
        <div class="cs-glass cs-turn-pill">
          <span class="cs-round-badge" data-ref="round">R1/5</span>
          <span class="cs-round-timer cs-round-cycle" data-ref="round-cycle" title="Turn Cycle &amp; Escalation (No Round Time Limit — KO Ends Round)">CYCLE 1</span>
          <span class="cs-phase-badge" data-ref="phase">YOUR TURN</span>
          <span class="cs-timer-readout" data-ref="timer">35s</span>
          <span class="cs-divider"></span>
          <span class="cs-active-player" data-ref="active">Critter</span>
          <span class="cs-divider"></span>
          <div class="cs-wind-widget" data-ref="wind-widget" data-strength="calm" title="Wind direction (camera-aligned) &amp; speed">
            <div class="cs-wind-arrow" data-ref="wind-arrow">
              ${getUiIcon("wind", 16)}
            </div>
            <span class="cs-wind-speed" data-ref="wind-speed">0.0</span>
          </div>
          <span class="cs-rtt-pill cs-hidden" data-ref="rtt-pill" title="Live Online Ping (RTT)">0ms</span>
        </div>
        <div class="cs-compass-strip cs-glass cs-hidden" data-ref="compass-bar">
          <div class="cs-compass-pip cs-compass-rival cs-hidden" data-ref="compass-rival"></div>
          <div class="cs-compass-pip cs-compass-pod cs-hidden" data-ref="compass-pod"></div>
        </div>
      </div>

      <div class="cs-top-right-controls">
        <button type="button" class="cs-glass cs-tutorial-btn" data-ref="tutorial-toggle" title="Toggle Tutorial &amp; Shot Coach (T)" aria-label="Toggle Tutorial Coach" aria-pressed="true">
          ${getUiIcon("tutorial", 15)}
          <span>Tutorial</span>
          <kbd>T</kbd>
        </button>
        <button type="button" class="cs-glass cs-mini-icon-btn cs-emote-btn" data-ref="emote-toggle" title="Quick Emotes &amp; Team Ping (H)" aria-label="Quick Emotes">${getEmoteUiIcon(16)}</button>
        <button type="button" class="cs-glass cs-mini-icon-btn cs-help-btn" data-ref="help-toggle" title="Controls Quick Guide (?)" aria-label="Controls Quick Guide">${getUiIcon("help", 17)}</button>
        <button type="button" class="cs-glass cs-mini-icon-btn cs-music-btn" data-ref="music-mute" title="Toggle Music (N)" aria-label="Toggle Music"></button>
        <button type="button" class="cs-glass cs-mini-icon-btn cs-narrator-btn" data-ref="narrator-mute" title="Toggle Sarcastic Announcer (K)" aria-label="Toggle Sarcastic Announcer"></button>
        <button type="button" class="cs-glass cs-mini-icon-btn" data-ref="mute" title="Toggle Audio (M)" aria-label="Toggle Audio"></button>
        <button type="button" class="cs-glass cs-mini-icon-btn cs-settings-btn" data-ref="settings-btn" title="Settings" aria-label="Open Settings">${getUiIcon("settings", 16)}</button>
        <button type="button" class="cs-glass cs-mini-icon-btn cs-pause-btn" data-ref="pause-btn" title="Pause / Match Menu (P / Esc)" aria-label="Pause Match">${getUiIcon("pause", 16)}</button>
        <button type="button" class="cs-glass cs-mini-icon-btn" data-ref="exit-lobby" title="Return to Lobby" aria-label="Return to Lobby">
          ${getUiIcon("home", 16)}
        </button>
      </div>
    `;
    this.gameLayer.appendChild(topBar);

    this.topRoundEl = topBar.querySelector('[data-ref="round"]') as HTMLSpanElement;
    this.topRoundCycleEl = topBar.querySelector('[data-ref="round-cycle"]') as HTMLSpanElement;
    this.topPhaseEl = topBar.querySelector('[data-ref="phase"]') as HTMLSpanElement;
    this.topTimerEl = topBar.querySelector('[data-ref="timer"]') as HTMLSpanElement;
    this.topActiveEl = topBar.querySelector('[data-ref="active"]') as HTMLSpanElement;
    this.windWidgetEl = topBar.querySelector('[data-ref="wind-widget"]') as HTMLDivElement;
    this.windArrowEl = topBar.querySelector('[data-ref="wind-arrow"]') as HTMLDivElement;
    this.windSpeedEl = topBar.querySelector('[data-ref="wind-speed"]') as HTMLSpanElement;
    this.topRttEl = topBar.querySelector('[data-ref="rtt-pill"]') as HTMLSpanElement;
    this.compassBarEl = topBar.querySelector('[data-ref="compass-bar"]') as HTMLDivElement;
    this.compassRivalEl = topBar.querySelector('[data-ref="compass-rival"]') as HTMLDivElement;
    this.compassPodEl = topBar.querySelector('[data-ref="compass-pod"]') as HTMLDivElement;

    this.tutorialToggleBtnEl = topBar.querySelector('[data-ref="tutorial-toggle"]') as HTMLButtonElement;
    this.emoteToggleBtnEl = topBar.querySelector('[data-ref="emote-toggle"]') as HTMLButtonElement;
    this.helpBtnEl = topBar.querySelector('[data-ref="help-toggle"]') as HTMLButtonElement;
    this.musicMuteBtnEl = topBar.querySelector('[data-ref="music-mute"]') as HTMLButtonElement;
    this.narratorMuteBtnEl = topBar.querySelector('[data-ref="narrator-mute"]') as HTMLButtonElement;
    this.muteBtnEl = topBar.querySelector('[data-ref="mute"]') as HTMLButtonElement;
    this.settingsBtnEl = topBar.querySelector('[data-ref="settings-btn"]') as HTMLButtonElement;
    this.pauseBtnEl = topBar.querySelector('[data-ref="pause-btn"]') as HTMLButtonElement;

    // Unified Collision-Free Top-Center Notification Stack (Flood / Chipcam / Shot Cam / Spectator / Tutorial / Emote Callout)
    this.topStackEl = document.createElement("div");
    this.topStackEl.className = "cs-top-stack";
    this.gameLayer.appendChild(this.topStackEl);

    // Non-blocking Round 5 Cataclysm Flood Alert Banner
    this.floodAlertEl = document.createElement("div");
    this.floodAlertEl.className = "cs-flood-alert cs-hidden";
    this.floodAlertEl.innerHTML = `${getUiIcon("flood", 18)}<span>CATACLYSM DELUGE — THE OCEAN IS RISING!</span>`;
    this.topStackEl.appendChild(this.floodAlertEl);

    // Sleek Top-Center SHOT CAM Status Pill during automatic projectile flight
    this.shotCamBadgeEl = document.createElement("div");
    this.shotCamBadgeEl.className = "cs-shotcam-badge cs-glass cs-hidden";
    this.shotCamBadgeEl.innerHTML = `<span class="cs-shotcam-dot" aria-hidden="true"></span><span>SHOT CAM</span>`;
    this.topStackEl.appendChild(this.shotCamBadgeEl);

    this.chipcamBadgeEl = document.createElement("div");
    this.chipcamBadgeEl.className = "cs-chipcam-badge cs-glass cs-hidden";
    this.chipcamBadgeEl.innerHTML = `<span class="cs-chipcam-dot" aria-hidden="true"></span><span>CHIPCAM · FINAL KO · SLOW-MO</span>`;
    this.topStackEl.appendChild(this.chipcamBadgeEl);

    this.spectatorBadgeEl = document.createElement("div");
    this.spectatorBadgeEl.className = "cs-spectator-badge cs-glass cs-hidden";
    this.spectatorBadgeEl.innerHTML = `${getUiIcon("cam_drone", 15)}<span>LIVE SPECTATOR · READ-ONLY</span>`;
    this.topStackEl.appendChild(this.spectatorBadgeEl);

    // Quick-Emote & Team Ping Bar (toggled via [H] or top-right button)
    this.emoteBarEl = document.createElement("div");
    this.emoteBarEl.className = "cs-emote-bar cs-glass cs-hidden";
    this.emoteBarEl.setAttribute("role", "group");
    this.emoteBarEl.setAttribute("aria-label", "Quick Emotes and Team Ping");
    this.emoteBarEl.innerHTML = `
      <div class="cs-emote-bar-head">
        <span>Quick Callouts <kbd>H</kbd></span>
        <button type="button" class="cs-mini-pill-btn cs-emote-ping-btn" data-emote-ping="1" title="Share Team Ping (Shift+P)">${getUiIcon("cam_drone", 12)}<span>Ping</span></button>
      </div>
      <div class="cs-emote-grid">
        ${EMOTE_IDS.map(
          (id) =>
            `<button type="button" class="cs-emote-chip" data-emote-id="${id}">${escapeHtml(EMOTE_CATALOG[id].label)}</button>`,
        ).join("")}
      </div>
    `;
    this.gameLayer.appendChild(this.emoteBarEl);
    this.emoteBarEl.addEventListener("mousedown", (e) => e.stopPropagation());
    this.emoteBarEl.addEventListener("click", (e) => {
      e.stopPropagation();
      const target = e.target as HTMLElement | null;
      const emoteBtn = target?.closest<HTMLButtonElement>("[data-emote-id]");
      if (emoteBtn) {
        emoteBtn.blur();
        const emoteId = emoteBtn.dataset.emoteId as EmoteId | undefined;
        if (emoteId) {
          this.callbacks.onSendEmote?.(emoteId);
          this.setEmoteBarOpen(false);
        }
        return;
      }
      const pingBtn = target?.closest<HTMLButtonElement>("[data-emote-ping]");
      if (pingBtn) {
        pingBtn.blur();
        this.callbacks.onSendTeamPing?.();
        this.setEmoteBarOpen(false);
      }
    });

    // Animated incoming Quick-Emote callout pill (inside unified topStack so it never collides with Tutorial)
    this.emoteCalloutEl = document.createElement("div");
    this.emoteCalloutEl.className = "cs-emote-callout cs-glass cs-hidden";
    this.emoteCalloutEl.setAttribute("role", "status");
    this.emoteCalloutEl.setAttribute("aria-live", "polite");
    this.topStackEl.appendChild(this.emoteCalloutEl);

    // Deterministic Match Replay Control Bar (visible during #replay= or post-match replay)
    this.replayBarEl = document.createElement("div");
    this.replayBarEl.className = "cs-replay-bar cs-glass cs-hidden";
    this.replayBarEl.setAttribute("role", "region");
    this.replayBarEl.setAttribute("aria-label", "Match Replay Controls");
    this.gameLayer.appendChild(this.replayBarEl);
    this.replayBarEl.addEventListener("mousedown", (e) => e.stopPropagation());
    this.replayBarEl.addEventListener("click", (e) => {
      e.stopPropagation();
      const target = e.target as HTMLElement | null;
      const speedBtn = target?.closest<HTMLButtonElement>("[data-replay-speed]");
      if (speedBtn) {
        speedBtn.blur();
        const spd = Number(speedBtn.dataset.replaySpeed);
        if (spd === 1 || spd === 2 || spd === 4) {
          this.callbacks.onReplaySpeedChange?.(spd);
        }
        return;
      }
      const actBtn = target?.closest<HTMLButtonElement>("[data-replay-action]");
      if (!actBtn) return;
      actBtn.blur();
      const act = actBtn.dataset.replayAction;
      if (act === "toggle-play") {
        this.callbacks.onReplayTogglePlay?.();
      } else if (act === "step-next") {
        this.callbacks.onReplayStepNext?.();
      } else if (act === "restart") {
        this.callbacks.onReplayRestart?.();
      } else if (act === "exit") {
        this.callbacks.onReplayExit?.();
      }
    });

    // Sleek Quick-Reference Controls Card toggled by `?` (dynamically hydrated with custom keybinds)
    this.helpCardEl = document.createElement("div");
    this.helpCardEl.className = "cs-help-card cs-glass cs-hidden";
    this.renderQuickControlsCard();
    this.gameLayer.appendChild(this.helpCardEl);

    // Toggleable Big Bold Top-Center Tutorial Action Banner + Compact 1-Line Weapon Cue
    this.tutorialBannerEl = document.createElement("aside");
    this.tutorialBannerEl.className = "cs-tutorial-banner cs-glass cs-hidden";
    this.tutorialBannerEl.setAttribute("role", "region");
    this.tutorialBannerEl.setAttribute("aria-label", "Interactive Tutorial Guide");
    this.topStackEl.appendChild(this.tutorialBannerEl);
    this.tutorialBannerEl.addEventListener("mousedown", (e) => {
      e.stopPropagation();
    });
    this.tutorialBannerEl.addEventListener("wheel", (e) => {
      e.stopPropagation();
    });
    this.tutorialBannerEl.addEventListener("click", (e) => {
      e.stopPropagation();
      const target = e.target as HTMLElement | null;
      const cmdBtn = target?.closest<HTMLButtonElement>("[data-tut-cmd]");
      if (cmdBtn) {
        cmdBtn.blur();
        const cmd = cmdBtn.dataset.tutCmd;
        if (isTutorialBannerCommand(cmd)) {
          this.callbacks.onTutorialCommand?.(cmd);
        }
        return;
      }
      const btn = target?.closest<HTMLButtonElement>("[data-tut-action]");
      if (!btn) {
        return;
      }
      btn.blur();
      const action = btn.dataset.tutAction;
      if (action === "turn-off") {
        this.callbacks.onSetTutorialEnabled?.(false);
      } else if (action === "skip") {
        this.callbacks.onTutorialSkip?.();
      } else if (action === "replay") {
        this.callbacks.onTutorialReplay?.();
      } else if (action === "prev-step") {
        this.callbacks.onTutorialPrevStep?.();
      } else if (action === "next-step") {
        this.callbacks.onTutorialNextStep?.();
      }
    });

    // Compact Tactical Combat Event Feed (left margin below rival compass)
    this.combatFeedEl = document.createElement("div");
    this.combatFeedEl.className = "cs-combat-feed";
    this.combatFeedEl.setAttribute("aria-live", "polite");
    this.gameLayer.appendChild(this.combatFeedEl);

    // Crisp AAA Viewport-Center Hit-Confirm Marker
    this.hitmarkerEl = document.createElement("div");
    this.hitmarkerEl.className = "cs-hitmarker";
    this.hitmarkerEl.setAttribute("aria-hidden", "true");
    this.hitmarkerEl.innerHTML = `
      <svg viewBox="0 0 64 64" width="64" height="64">
        <line x1="14" y1="14" x2="25" y2="25"></line>
        <line x1="50" y1="14" x2="39" y2="25"></line>
        <line x1="14" y1="50" x2="25" y2="39"></line>
        <line x1="50" y1="50" x2="39" y2="39"></line>
        <circle class="cs-hm-ring" cx="32" cy="32" r="19" fill="none"></circle>
      </svg>
      <span class="cs-hm-label" data-ref="hm-label"></span>
    `;
    this.gameLayer.appendChild(this.hitmarkerEl);
    this.hitmarkerLabelEl = this.hitmarkerEl.querySelector(
      '[data-ref="hm-label"]',
    ) as HTMLSpanElement;

    // Collapsible Live 5-Round Standings Panel (top-right below camera pills, toggled by [L])
    this.standingsPanelEl = document.createElement("div");
    this.standingsPanelEl.className = "cs-standings-panel cs-glass";
    this.standingsPanelEl.innerHTML = `
      <div class="cs-standings-head" data-ref="standings-head">
        <span class="cs-standings-title" data-ref="standings-title">STANDINGS · R1/5</span>
        <button type="button" class="cs-standings-toggle" data-ref="standings-toggle" title="Toggle Standings (L)" aria-label="Toggle Standings">
          <kbd>L</kbd>
          <span data-ref="standings-chevron">▾</span>
        </button>
      </div>
      <div class="cs-standings-body" data-ref="standings-body"></div>
    `;
    this.gameLayer.appendChild(this.standingsPanelEl);
    this.standingsTitleEl = this.standingsPanelEl.querySelector(
      '[data-ref="standings-title"]',
    ) as HTMLSpanElement;
    this.standingsChevronEl = this.standingsPanelEl.querySelector(
      '[data-ref="standings-chevron"]',
    ) as HTMLSpanElement;
    this.standingsBodyEl = this.standingsPanelEl.querySelector(
      '[data-ref="standings-body"]',
    ) as HTMLDivElement;
    const standingsHeadEl = this.standingsPanelEl.querySelector(
      '[data-ref="standings-head"]',
    ) as HTMLDivElement | null;
    standingsHeadEl?.addEventListener("click", (e) => {
      e.stopPropagation();
      const btn = this.standingsPanelEl.querySelector<HTMLButtonElement>(
        '[data-ref="standings-toggle"]',
      );
      if (btn && typeof btn.blur === "function") {
        btn.blur();
      }
      this.toggleStandings();
    });

    this.tutorialToggleBtnEl.addEventListener("click", (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.callbacks.onToggleTutorial?.();
    });
    this.emoteToggleBtnEl.addEventListener("click", (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleEmoteBar();
    });
    this.helpBtnEl.addEventListener("click", (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleHelpCard();
    });
    this.helpCardEl.addEventListener("click", (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-ref="help-close"]')) {
        this.setHelpCardOpen(false);
      }
    });
    this.musicMuteBtnEl.addEventListener("click", (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.callbacks.onToggleMusicMute?.();
    });
    this.narratorMuteBtnEl.addEventListener("click", (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.callbacks.onToggleNarratorMute?.();
    });
    this.muteBtnEl.addEventListener("click", (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.callbacks.onToggleMute();
    });
    this.settingsBtnEl.addEventListener("click", (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.callbacks.onOpenSettings?.();
    });
    this.pauseBtnEl.addEventListener("click", (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.callbacks.onTogglePause?.();
    });
    const exitBtn = topBar.querySelector('[data-ref="exit-lobby"]') as HTMLButtonElement;
    exitBtn.addEventListener("click", (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.callbacks.onBackToLobby();
    });

    // Brief Animated Center Turn Banner with crisp 3D portrait (1.6s auto-fade)
    this.turnBannerEl = document.createElement("div");
    this.turnBannerEl.className = "cs-turn-banner cs-hidden";
    this.turnBannerEl.innerHTML = `
      <div class="cs-banner-inner">
        <img class="cs-banner-avatar cs-hidden" data-ref="banner-avatar" src="${getSpeciesPortraitUrl("mole")}" alt="" />
        <div class="cs-banner-copy">
          <div class="cs-banner-title" data-ref="banner-title">YOUR TURN</div>
          <div class="cs-banner-sub" data-ref="banner-sub">Point Mouse to Aim · Hold Left-Click or FIRE to Stretch</div>
        </div>
      </div>
    `;
    this.gameLayer.appendChild(this.turnBannerEl);
    this.turnBannerAvatarEl = this.turnBannerEl.querySelector(
      '[data-ref="banner-avatar"]',
    ) as HTMLImageElement;
    this.turnBannerTitleEl = this.turnBannerEl.querySelector(
      '[data-ref="banner-title"]',
    ) as HTMLDivElement;
    this.turnBannerSubEl = this.turnBannerEl.querySelector(
      '[data-ref="banner-sub"]',
    ) as HTMLDivElement;

    // Kinetic Combat Callout Stamp (Direct Hit / Multi-Hit / Ring Out / Trickshot)
    this.combatCalloutEl = document.createElement("div");
    this.combatCalloutEl.className = "cs-combat-callout cs-glass cs-hidden";
    this.combatCalloutEl.setAttribute("role", "status");
    this.combatCalloutEl.setAttribute("aria-live", "polite");
    this.combatCalloutEl.innerHTML = `
      <div class="cs-cc-title" data-ref="cc-title">DIRECT HIT!</div>
      <div class="cs-cc-sub cs-hidden" data-ref="cc-sub"></div>
    `;
    this.gameLayer.appendChild(this.combatCalloutEl);
    this.combatCalloutTitleEl = this.combatCalloutEl.querySelector(
      '[data-ref="cc-title"]',
    ) as HTMLDivElement;
    this.combatCalloutSubEl = this.combatCalloutEl.querySelector(
      '[data-ref="cc-sub"]',
    ) as HTMLDivElement;

    // Minimal Bottom-Left Floating Status Cluster (3D Portrait Avatar + Evo ring + HP pill + 4 slots)
    const bottomLeft = document.createElement("div");
    bottomLeft.className = "cs-bottom-left";
    this.bottomLeftEl = bottomLeft;
    bottomLeft.innerHTML = `
      <div class="cs-status-pill cs-glass">
        <img class="cs-hud-avatar" data-ref="bl-avatar" src="${getSpeciesPortraitUrl("mole")}" alt="Active Critter" />
        <div class="cs-evo-ring" title="Evo Charge">
          <svg viewBox="0 0 36 36" width="32" height="32" aria-hidden="true">
            <circle cx="18" cy="18" r="14" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="3.2"/>
            <circle data-ref="bl-evo-circle" cx="18" cy="18" r="14" fill="none" stroke="#4df4ff" stroke-width="3.2" stroke-linecap="round" stroke-dasharray="88" stroke-dashoffset="88" transform="rotate(-90 18 18)"/>
          </svg>
          <span class="cs-evo-ring-text" data-ref="bl-evo-text">0</span>
        </div>
        <div class="cs-hp-cluster">
          <div class="cs-hp-num-row">
            <span class="cs-hp-big" data-ref="bl-hp-text">150</span>
            <span class="cs-bl-team cs-hidden" data-ref="bl-team">A</span>
            <span class="cs-bl-shield cs-hidden" data-ref="bl-shield" title="Round Shield Active">${getUiIcon("shield", 15)}</span>
            <span class="cs-bl-guard cs-hidden" data-ref="bl-guard" title="Opening Guard">GUARD</span>
          </div>
          <div class="cs-hp-track">
            <div class="cs-hp-ghost" data-ref="bl-hp-ghost"></div>
            <div class="cs-hp-fill" data-ref="bl-hp-fill"></div>
          </div>
          <div class="cs-move-row" title="Per-turn Walking Stamina (Grapple & Geysers are free!)">
            <span class="cs-move-label">MOVE</span>
            <div class="cs-move-track">
              <div class="cs-move-fill" data-ref="bl-move-fill"></div>
            </div>
          </div>
        </div>
      </div>
      <div class="cs-hardpoints-row" data-ref="bl-hardpoints"></div>
      <div class="cs-apex-badge cs-hidden" data-ref="bl-apex"></div>
    `;
    this.gameLayer.appendChild(bottomLeft);
    this.blAvatarEl = bottomLeft.querySelector('[data-ref="bl-avatar"]') as HTMLImageElement;
    this.blTeamEl = bottomLeft.querySelector('[data-ref="bl-team"]') as HTMLSpanElement;
    this.blShieldEl = bottomLeft.querySelector('[data-ref="bl-shield"]') as HTMLSpanElement;
    this.blGuardEl = bottomLeft.querySelector('[data-ref="bl-guard"]') as HTMLSpanElement;
    this.blHpGhostEl = bottomLeft.querySelector<HTMLDivElement>(
      '[data-ref="bl-hp-ghost"]',
    );
    this.blHpFillEl = bottomLeft.querySelector('[data-ref="bl-hp-fill"]') as HTMLDivElement;
    this.blMoveFillEl = bottomLeft.querySelector<HTMLDivElement>(
      '[data-ref="bl-move-fill"]',
    );
    this.blHpTextEl = bottomLeft.querySelector('[data-ref="bl-hp-text"]') as HTMLSpanElement;
    this.blEvoCircleEl = bottomLeft.querySelector(
      '[data-ref="bl-evo-circle"]',
    ) as unknown as SVGCircleElement;
    this.blEvoTextEl = bottomLeft.querySelector('[data-ref="bl-evo-text"]') as HTMLSpanElement;
    this.blHardpointsEl = bottomLeft.querySelector(
      '[data-ref="bl-hardpoints"]',
    ) as HTMLDivElement;
    this.blApexEl = bottomLeft.querySelector('[data-ref="bl-apex"]') as HTMLDivElement;

    // Live Sports-Broadcast Lower-Third Ticker (cleanly above the bottom dock)
    this.broadcastTickerEl = document.createElement("div");
    this.broadcastTickerEl.className = "cs-broadcast-ticker cs-glass cs-hidden";
    this.broadcastTickerEl.dataset.tone = "normal";
    this.broadcastTickerEl.setAttribute("role", "status");
    this.broadcastTickerEl.setAttribute("aria-live", "polite");
    this.broadcastTickerEl.innerHTML = `
      <div class="cs-bt-tag-pill">
        <span class="cs-bt-live-dot" aria-hidden="true"></span>
        <span class="cs-bt-mic">${getUiIcon("broadcast_mic", 14)}</span>
        <span class="cs-bt-tag" data-ref="bt-tag">CHIP BARKLEY · LIVE</span>
      </div>
      <div class="cs-bt-text" data-ref="bt-text"></div>
    `;
    this.gameLayer.appendChild(this.broadcastTickerEl);
    this.broadcastTagEl = this.broadcastTickerEl.querySelector(
      '[data-ref="bt-tag"]',
    ) as HTMLSpanElement;
    this.broadcastTextEl = this.broadcastTickerEl.querySelector(
      '[data-ref="bt-text"]',
    ) as HTMLDivElement;

    // Bottom-center: Tabletop controls hint + Live Honest Power Bar + Quick-Start Pill + Gadget Dock + Species Skill + Armory Pill + HOLD TO FIRE
    const bottomCenter = document.createElement("div");
    bottomCenter.className = "cs-bottom-center";
    this.bottomCenterEl = bottomCenter;
    bottomCenter.innerHTML = `
      <div class="cs-look-hint-pill cs-glass cs-hidden" data-ref="look-hint">
        <kbd>WASD</kbd> Move · <kbd>Right-Drag</kbd> Rotate · <kbd>Scroll</kbd> Zoom · <kbd>Space</kbd> Jump
      </div>
      <div class="cs-power-bar-wrap cs-glass cs-hidden" data-ref="power-bar-wrap">
        <div class="cs-power-bar-head">
          <div class="cs-power-controls">
            <span class="cs-power-wind-rel" data-ref="power-wind-rel">
              <span class="cs-wind-rel-arrow" data-ref="power-wind-arrow">▲</span>
              <span class="cs-wind-rel-text" data-ref="power-wind-text">CALM</span>
            </span>
            <span class="cs-power-bar-label" data-ref="power-bar-label">POINT MOUSE TO AIM · HOLD LEFT-CLICK OR FIRE TO STRETCH</span>
          </div>
          <div class="cs-power-right">
            <span class="cs-power-bracket-chip cs-hidden" data-ref="power-bracket-chip"></span>
            <button type="button" tabindex="-1" class="cs-arc-mode-btn" data-ref="arc-mode-btn" aria-pressed="false" title="Switch Flat Direct vs High Lob Arc (Press C or Middle-Click)">FLAT · C</button>
            <span class="cs-power-bar-pct" data-ref="power-bar-pct">READY</span>
          </div>
        </div>
        <div class="cs-power-bar-track" data-ref="power-bar-track" role="progressbar" aria-label="Shot launch power" aria-valuemin="15" aria-valuemax="100" aria-valuenow="15">
          <div class="cs-power-tick" style="left:25%" aria-hidden="true"></div>
          <div class="cs-power-tick" style="left:50%" aria-hidden="true"></div>
          <div class="cs-power-tick" style="left:75%" aria-hidden="true"></div>
          <div class="cs-power-bar-fill" data-ref="power-bar-fill"></div>
          <div class="cs-power-last-tick cs-hidden" data-ref="power-last-tick"></div>
        </div>
      </div>
      <div class="cs-quickstart-pill cs-glass cs-hidden" data-ref="quickstart">
        <span><kbd>WASD</kbd> Move</span>
        <span class="cs-qs-dot"></span>
        <span>Point Mouse Aim · <kbd>Hold LMB / FIRE</kbd> Stretch</span>
        <span class="cs-qs-dot"></span>
        <span><kbd>Right-Drag</kbd> Rotate · <kbd>C</kbd> Flat/High Lob</span>
      </div>
      <div class="cs-dock-row">
        <div class="cs-gadget-dock cs-glass" data-ref="hotbar"></div>
        <button type="button" class="cs-dock-slot cs-species-skill-btn cs-glass cs-hidden" data-ref="species-skill-btn" title="Signature Species Skill (V)">
          <span class="cs-slot-key" data-ref="species-skill-kbd">V</span>
          <span class="cs-slot-charges" data-ref="species-skill-badge">1×</span>
          <span class="cs-slot-svg" data-ref="species-skill-icon"></span>
          <span class="cs-slot-label" data-ref="species-skill-label">SKILL</span>
        </button>
        <button type="button" class="cs-armory-pill-btn cs-glass" data-ref="armory-btn" title="Open Tactical Armory (B)">
          ${getUiIcon("coin", 16)}<span data-ref="armory-coins">0</span><span class="cs-armory-sep">·</span>${getUiIcon("armory", 15)}<span>Armory</span><kbd data-ref="armory-kbd">B</kbd>
        </button>
        <button type="button" tabindex="-1" class="cs-hold-fire-btn cs-hidden" data-ref="hold-fire" title="Hold to Stretch Shot, Release to Fire (Hold LMB / Enter)">
          ${getUiIcon("fire", 18)}<span data-ref="hold-fire-label">HOLD TO FIRE</span>
        </button>
        <button type="button" tabindex="-1" class="cs-end-retreat-btn cs-glass cs-hidden" data-ref="end-retreat-btn" title="Finish retreating early to speed up turn flow (X)">
          <span>END RETREAT</span><kbd data-ref="end-retreat-kbd">X</kbd>
        </button>
      </div>
    `;
    this.gameLayer.appendChild(bottomCenter);
    this.lookHintEl = bottomCenter.querySelector(
      '[data-ref="look-hint"]',
    ) as HTMLDivElement;
    this.powerBarWrapEl = bottomCenter.querySelector(
      '[data-ref="power-bar-wrap"]',
    ) as HTMLDivElement;
    this.powerBarTrackEl = bottomCenter.querySelector(
      '[data-ref="power-bar-track"]',
    ) as HTMLDivElement;
    this.powerBarFillEl = bottomCenter.querySelector(
      '[data-ref="power-bar-fill"]',
    ) as HTMLDivElement;
    this.powerLastTickEl = bottomCenter.querySelector(
      '[data-ref="power-last-tick"]',
    ) as HTMLDivElement;
    this.powerBracketChipEl = bottomCenter.querySelector(
      '[data-ref="power-bracket-chip"]',
    ) as HTMLSpanElement;
    this.powerWindRelEl = bottomCenter.querySelector(
      '[data-ref="power-wind-rel"]',
    ) as HTMLSpanElement;
    this.powerWindArrowEl = bottomCenter.querySelector(
      '[data-ref="power-wind-arrow"]',
    ) as HTMLSpanElement;
    this.powerWindTextEl = bottomCenter.querySelector(
      '[data-ref="power-wind-text"]',
    ) as HTMLSpanElement;
    this.powerBarPctEl = bottomCenter.querySelector(
      '[data-ref="power-bar-pct"]',
    ) as HTMLSpanElement;
    this.powerBarLabelEl = bottomCenter.querySelector(
      '[data-ref="power-bar-label"]',
    ) as HTMLSpanElement;
    this.arcModeBtnEl = bottomCenter.querySelector(
      '[data-ref="arc-mode-btn"]',
    ) as HTMLButtonElement;
    this.quickStartEl = bottomCenter.querySelector(
      '[data-ref="quickstart"]',
    ) as HTMLDivElement;
    this.hotbarListEl = bottomCenter.querySelector(
      '[data-ref="hotbar"]',
    ) as HTMLDivElement;
    this.speciesSkillBtnEl = bottomCenter.querySelector(
      '[data-ref="species-skill-btn"]',
    ) as HTMLButtonElement;
    this.speciesSkillKbdEl = bottomCenter.querySelector(
      '[data-ref="species-skill-kbd"]',
    ) as HTMLSpanElement;
    this.speciesSkillBadgeEl = bottomCenter.querySelector(
      '[data-ref="species-skill-badge"]',
    ) as HTMLSpanElement;
    this.speciesSkillIconEl = bottomCenter.querySelector(
      '[data-ref="species-skill-icon"]',
    ) as HTMLSpanElement;
    this.speciesSkillLabelEl = bottomCenter.querySelector(
      '[data-ref="species-skill-label"]',
    ) as HTMLSpanElement;
    this.armoryBtnEl = bottomCenter.querySelector(
      '[data-ref="armory-btn"]',
    ) as HTMLButtonElement;
    this.armoryBtnCoinsEl = bottomCenter.querySelector(
      '[data-ref="armory-coins"]',
    ) as HTMLSpanElement;
    this.armoryBtnKbdEl = bottomCenter.querySelector(
      '[data-ref="armory-kbd"]',
    );
    this.holdFireBtnEl = bottomCenter.querySelector(
      '[data-ref="hold-fire"]',
    ) as HTMLButtonElement;
    this.holdFireBtnLabelEl = bottomCenter.querySelector(
      '[data-ref="hold-fire-label"]',
    ) as HTMLSpanElement;
    this.endRetreatBtnEl = bottomCenter.querySelector(
      '[data-ref="end-retreat-btn"]',
    ) as HTMLButtonElement;
    this.endRetreatBtnKbdEl = bottomCenter.querySelector(
      '[data-ref="end-retreat-kbd"]',
    );
    this.speciesSkillBtnEl.addEventListener("click", (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLButtonElement).blur();
      this.callbacks.onActivateSpeciesSkill?.();
    });
    this.endRetreatBtnEl.addEventListener("click", (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLButtonElement).blur();
      this.callbacks.onEndRetreat?.();
    });

    this.arcModeBtnEl.addEventListener("click", (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLButtonElement).blur();
      this.callbacks.onToggleArcMode?.();
    });

    this.armoryBtnEl.addEventListener("click", (e) => {
      e.stopPropagation();
      const target = e.currentTarget as HTMLButtonElement;
      if (typeof target.blur === "function") {
        target.blur();
      }
      this.toggleArmory();
    });

    this.holdFireBtnEl.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      if (e.button !== 0) {
        return;
      }
      e.preventDefault();
      if (typeof this.holdFireBtnEl.setPointerCapture === "function") {
        try {
          this.holdFireBtnEl.setPointerCapture(e.pointerId);
        } catch {
          // Safe fallback for synthetic events without an active pointerId
        }
      }
      (this.callbacks.onStartFireCharge ?? this.callbacks.onUiFireStart)?.();
    });

    this.holdFireBtnEl.addEventListener("pointerup", (e) => {
      e.stopPropagation();
      if (e.button !== 0) {
        return;
      }
      // Dragging pointer > 56px outside HOLD TO FIRE button cancels cleanly instead of firing
      if (
        typeof this.holdFireBtnEl.getBoundingClientRect === "function" &&
        typeof e.clientX === "number" &&
        typeof e.clientY === "number"
      ) {
        const rect = this.holdFireBtnEl.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const dx =
            e.clientX < rect.left
              ? rect.left - e.clientX
              : e.clientX > rect.right
                ? e.clientX - rect.right
                : 0;
          const dy =
            e.clientY < rect.top
              ? rect.top - e.clientY
              : e.clientY > rect.bottom
                ? e.clientY - rect.bottom
                : 0;
          if (Math.hypot(dx, dy) > 56) {
            this.callbacks.onUiFireCancel?.();
            return;
          }
        }
      }
      (this.callbacks.onReleaseFireCharge ?? this.callbacks.onUiFireRelease)?.();
    });

    this.holdFireBtnEl.addEventListener("pointercancel", (e) => {
      e.stopPropagation();
      this.callbacks.onUiFireCancel?.();
    });

    // 3. Tabletop & Spectator Floating Player Tags Overlay (no corner brackets; compact spectator badge only when KO'd)
    this.droneOverlay = document.createElement("div");
    this.droneOverlay.className = "cs-drone-overlay cs-hidden";
    this.droneOverlay.innerHTML = `
      <div class="cs-drone-markers" data-ref="drone-markers"></div>
      <div class="cs-drone-badge cs-glass cs-hidden" data-ref="drone-badge">SPECTATOR · [X] NUDGE WIND</div>
    `;
    this.root.appendChild(this.droneOverlay);
    this.droneMarkersEl = this.droneOverlay.querySelector(
      '[data-ref="drone-markers"]',
    ) as HTMLDivElement;
    this.droneMarkersEl.addEventListener("mousedown", (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest(".cs-dm-clickable")) {
        e.stopPropagation();
      }
    });
    this.droneMarkersEl.addEventListener("click", (e) => {
      const target = e.target as HTMLElement | null;
      const markerEl = target?.closest<HTMLElement>("[data-critter-id]");
      const critterId = markerEl?.dataset.critterId;
      if (critterId) {
        e.stopPropagation();
        this.callbacks.onDronePingCritter?.(critterId);
      }
    });
    this.droneBadgeEl = this.droneOverlay.querySelector(
      '[data-ref="drone-badge"]',
    ) as HTMLDivElement;

    // 5. Mutation Draft Modal
    this.draftModal = document.createElement("div");
    this.draftModal.className = "cs-modal-backdrop cs-hidden";
    this.draftModal.setAttribute("role", "dialog");
    this.draftModal.setAttribute("aria-modal", "true");
    this.draftModal.setAttribute("aria-label", "Mutation Draft");
    this.root.appendChild(this.draftModal);

    // 6. Anytime Tactical Armory Modal (sits cleanly above Draft Modal when toggled between rounds)
    this.armoryModal = document.createElement("div");
    this.armoryModal.className = "cs-modal-backdrop cs-hidden";
    this.armoryModal.setAttribute("role", "dialog");
    this.armoryModal.setAttribute("aria-modal", "true");
    this.armoryModal.setAttribute("aria-label", "Tactical Armory");
    this.armoryModal.style.zIndex = "35";
    this.armoryModal.addEventListener("click", (e) => {
      if (e.target === this.armoryModal) {
        this.setArmoryOpen(false);
      }
    });
    this.root.appendChild(this.armoryModal);

    // 6.5. Pause / Match Menu Modal
    this.pauseModal = document.createElement("div");
    this.pauseModal.className = "cs-modal-backdrop cs-hidden";
    this.pauseModal.setAttribute("role", "dialog");
    this.pauseModal.setAttribute("aria-modal", "true");
    this.pauseModal.setAttribute("aria-labelledby", "cs-pause-title");
    this.pauseModal.style.zIndex = "46";
    this.pauseModal.addEventListener("click", (e) => {
      if (e.target === this.pauseModal) {
        this.callbacks.onResumeMatch?.();
      }
    });
    this.root.appendChild(this.pauseModal);

    // 7. Match Over Summary Modal
    this.matchOverModal = document.createElement("div");
    this.matchOverModal.className = "cs-modal-backdrop cs-hidden";
    this.matchOverModal.setAttribute("role", "dialog");
    this.matchOverModal.setAttribute("aria-modal", "true");
    this.matchOverModal.setAttribute("aria-label", "Match Over Summary");
    this.root.appendChild(this.matchOverModal);

    // 8. Floating Toast Notification (kept outside inert modal layers for screen-reader live updates)
    this.toastEl = document.createElement("div");
    this.toastEl.className = "cs-toast cs-hidden";
    this.toastEl.setAttribute("role", "status");
    this.toastEl.setAttribute("aria-live", "polite");
    this.root.appendChild(this.toastEl);

    // 9. Accessible Visual Sound Cues overlay (directional captions for explosions, alarms, collapses, flood)
    this.soundCueContainerEl = document.createElement("div");
    this.soundCueContainerEl.className = "cs-sound-cues cs-hidden";
    this.soundCueContainerEl.setAttribute("role", "status");
    this.soundCueContainerEl.setAttribute("aria-live", "polite");
    this.soundCueContainerEl.setAttribute("aria-atomic", "false");
    this.root.appendChild(this.soundCueContainerEl);

    this.onWindowResizeBound = () => {
      this.cachedBannerRectDirty = true;
    };
    this.onModalKeyDownBound = (event: KeyboardEvent) => {
      this.handleModalFocusTrapKeyDown(event);
    };
    if (typeof window !== "undefined") {
      window.addEventListener("resize", this.onWindowResizeBound);
      window.addEventListener("keydown", this.onModalKeyDownBound);
    }

    this.updateMuteIcon(false);
    this.updateMusicMuteIcon(false);
    this.updateNarratorMuteIcon(false);
  }

  /** Synchronize custom user keybindings across HUD `<kbd>` badges, Quick Controls card, and Pause footer. */
  public setKeybinds(keybinds: KeybindMap): void {
    this.keybinds = { ...keybinds };
    const armoryKey = formatKeyCodeLabel(this.keybinds.openArmory);
    if (this.armoryBtnKbdEl) {
      this.armoryBtnKbdEl.textContent = armoryKey;
    }
    this.armoryBtnEl.title = `Open Tactical Armory (${armoryKey})`;
    const skillKey = formatKeyCodeLabel(this.keybinds.speciesSkill);
    this.speciesSkillKbdEl.textContent = skillKey;
    const endRetreatKey = formatKeyCodeLabel(this.keybinds.endRetreat);
    if (this.endRetreatBtnKbdEl) {
      this.endRetreatBtnKbdEl.textContent = endRetreatKey;
    }
    this.endRetreatBtnEl.title = `Finish retreating early (${endRetreatKey})`;
    const pauseKey = formatKeyCodeLabel(this.keybinds.pause);
    this.pauseBtnEl.title = `Pause / Match Menu (${pauseKey} / Esc)`;
    this.lastArcMode = null;
    this.lastHotbarSig = "";
    this.lastSpeciesSkillSig = "";
    this.lastArmorySig = "";
    this.renderQuickControlsCard();
  }

  private renderQuickControlsCard(): void {
    const moveKeys =
      this.keybinds.moveForward === "KeyW" &&
      this.keybinds.moveLeft === "KeyA" &&
      this.keybinds.moveBack === "KeyS" &&
      this.keybinds.moveRight === "KeyD"
        ? "WASD"
        : `${formatKeyCodeLabel(this.keybinds.moveForward)}${formatKeyCodeLabel(this.keybinds.moveLeft)}${formatKeyCodeLabel(this.keybinds.moveBack)}${formatKeyCodeLabel(this.keybinds.moveRight)}`;
    const jumpKey = formatKeyCodeLabel(this.keybinds.jump);
    const backflipKey = formatKeyCodeLabel(this.keybinds.backflip);
    const aimKeys = `${formatKeyCodeLabel(this.keybinds.aimLeft)}/${formatKeyCodeLabel(this.keybinds.aimRight)}/${formatKeyCodeLabel(this.keybinds.aimUp)}/${formatKeyCodeLabel(this.keybinds.aimDown)}`;
    const targetLockKey = formatKeyCodeLabel(this.keybinds.targetLock);
    const fireKey = formatKeyCodeLabel(this.keybinds.fire);
    const fireAltKey = formatKeyCodeLabel(this.keybinds.fireAlt);
    const cancelAimKey = formatKeyCodeLabel(this.keybinds.cancelAim);
    const skillKey = formatKeyCodeLabel(this.keybinds.speciesSkill);
    const utilityKey = formatKeyCodeLabel(this.keybinds.useUtility);
    const burrowKey = formatKeyCodeLabel(this.keybinds.retreatBurrow);
    const endRetreatKey = formatKeyCodeLabel(this.keybinds.endRetreat);
    const orbitKey = formatKeyCodeLabel(this.keybinds.orbitCamera);
    const orbitLeftKey = formatKeyCodeLabel(this.keybinds.orbitLeft);
    const orbitRightKey = formatKeyCodeLabel(this.keybinds.orbitRight);
    const zoomInKey = formatKeyCodeLabel(this.keybinds.zoomIn);
    const zoomOutKey = formatKeyCodeLabel(this.keybinds.zoomOut);
    const zoomKey = formatKeyCodeLabel(this.keybinds.overviewZoom);
    const arcKey = formatKeyCodeLabel(this.keybinds.toggleArc);
    const arcAltKey = formatKeyCodeLabel(this.keybinds.toggleArcAlt);
    const armoryKey = formatKeyCodeLabel(this.keybinds.openArmory);
    const droneNudgeKey = formatKeyCodeLabel(this.keybinds.droneNudge);
    const pauseKey = formatKeyCodeLabel(this.keybinds.pause);
    const slot1Key = formatKeyCodeLabel(this.keybinds.slot1);
    const slot7Key = formatKeyCodeLabel(this.keybinds.slot7);

    this.helpCardEl.innerHTML = `
      <div class="cs-help-head">
        <span>Quick Controls</span>
        <button type="button" class="cs-close-btn" data-ref="help-close" aria-label="Close Controls Guide">×</button>
      </div>
      <div class="cs-help-row">
        <div class="cs-help-icon" aria-hidden="true">${getSlotSvgIcon("legs", 20)}</div>
        <div class="cs-help-text">
          <strong>Move &amp; Backflip</strong>
          <span><kbd>${escapeHtml(moveKeys)}</kbd> Walk · <kbd>${escapeHtml(jumpKey)}</kbd> Jump · <kbd>${escapeHtml(backflipKey)}</kbd> / <kbd>2× ${escapeHtml(jumpKey)}</kbd> Backflip · <kbd>${escapeHtml(endRetreatKey)}</kbd> End Retreat</span>
        </div>
      </div>
      <div class="cs-help-row">
        <div class="cs-help-icon" aria-hidden="true">${getUiIcon("cam_drone", 20)}</div>
        <div class="cs-help-text">
          <strong>Aiming, Target Lock &amp; Camera</strong>
          <span>Mouse or <kbd>${escapeHtml(aimKeys)}</kbd> Aim · <kbd>${escapeHtml(targetLockKey)}</kbd> Lock Rival · <kbd>${escapeHtml(orbitKey)}</kbd> / <kbd>${escapeHtml(orbitLeftKey)}</kbd>/<kbd>${escapeHtml(orbitRightKey)}</kbd> Orbit · <kbd>${escapeHtml(zoomInKey)}</kbd>/<kbd>${escapeHtml(zoomOutKey)}</kbd> Zoom · <kbd>${escapeHtml(zoomKey)}</kbd> Overview</span>
        </div>
      </div>
      <div class="cs-help-row">
        <div class="cs-help-icon" aria-hidden="true">${getUiIcon("fire", 20)}</div>
        <div class="cs-help-text">
          <strong>Fire, Signature Skill &amp; Gear</strong>
          <span>Hold <kbd>${escapeHtml(fireKey)}</kbd> / <kbd>${escapeHtml(fireAltKey)}</kbd> Stretch &amp; Fire · <kbd>${escapeHtml(cancelAimKey)}</kbd> / <kbd>Esc</kbd> Cancel · <kbd>${escapeHtml(arcKey)}</kbd> / <kbd>${escapeHtml(arcAltKey)}</kbd> Lob · <kbd>${escapeHtml(skillKey)}</kbd> Species Skill · <kbd>${escapeHtml(slot1Key)}–${escapeHtml(slot7Key)}</kbd> Gear</span>
        </div>
      </div>
      <div class="cs-help-row">
        <div class="cs-help-icon" aria-hidden="true">${getUiIcon("broadcast_mic", 20)}</div>
        <div class="cs-help-text">
          <strong>Armory, Utility &amp; Menu</strong>
          <span><kbd>${escapeHtml(armoryKey)}</kbd> Armory · <kbd>${escapeHtml(utilityKey)}</kbd> Utility · <kbd>${escapeHtml(burrowKey)}</kbd> Foxhole · <kbd>${escapeHtml(droneNudgeKey)}</kbd> Wind Nudge · <kbd>${escapeHtml(pauseKey)}</kbd> Pause · <kbd>H</kbd> Emotes · <kbd>L</kbd> Standings</span>
        </div>
      </div>
    `;
  }

  private syncRightPopoverStandingsObscured(): void {
    this.standingsPanelEl.classList.toggle(
      "cs-standings-obscured",
      this.helpOpen || this.emoteBarOpen,
    );
  }

  /** Toggle the `?` quick-reference controls overlay card. */
  public toggleHelpCard(): void {
    this.setHelpCardOpen(!this.helpOpen);
  }

  /** Explicitly open or close the `?` quick-reference controls card. */
  public setHelpCardOpen(open: boolean): void {
    if (open && this.emoteBarOpen) {
      this.emoteBarOpen = false;
      this.emoteBarEl.classList.add("cs-hidden");
      this.emoteToggleBtnEl.classList.remove("cs-cam-active");
    }
    this.helpOpen = open;
    this.helpCardEl.classList.toggle("cs-hidden", !open);
    this.helpBtnEl.classList.toggle("cs-cam-active", open);
    this.syncRightPopoverStandingsObscured();
  }

  /** Whether the `?` quick-reference controls card is currently visible. */
  public isHelpCardOpen(): boolean {
    return this.helpOpen;
  }

  /** Toggle the in-match Quick-Emote & Team Ping bar (`H` key). */
  public toggleEmoteBar(): void {
    this.setEmoteBarOpen(!this.emoteBarOpen);
  }

  /** Explicitly open or close the in-match Quick-Emote & Team Ping bar. */
  public setEmoteBarOpen(open: boolean): void {
    if (open && this.helpOpen) {
      this.helpOpen = false;
      this.helpCardEl.classList.add("cs-hidden");
      this.helpBtnEl.classList.remove("cs-cam-active");
    }
    this.emoteBarOpen = open;
    this.emoteBarEl.classList.toggle("cs-hidden", !open);
    this.emoteToggleBtnEl.classList.toggle("cs-cam-active", open);
    this.syncRightPopoverStandingsObscured();
  }

  /** Return whether the in-match Quick-Emote bar is currently visible. */
  public isEmoteBarOpen(): boolean {
    return this.emoteBarOpen;
  }

  /** Display a brief animated Quick-Emote callout pill from a player (XSS-safe). */
  public showEmoteCallout(
    playerName: string,
    text: string,
    team?: TeamId | null,
  ): void {
    const cleanText = text.trim();
    if (!cleanText) return;
    const prefix = team ? `[T${team}] ${playerName}` : playerName;
    this.emoteCalloutEl.textContent = `${prefix}: "${cleanText}"`;
    this.emoteCalloutEl.classList.remove("cs-hidden", "cs-emote-anim");
    this.restartCssAnimation(this.emoteCalloutEl, ["cs-emote-anim"]);
    if (this.emoteCalloutTimer !== null) {
      clearTimeout(this.emoteCalloutTimer);
    }
    this.emoteCalloutTimer = setTimeout(() => {
      this.emoteCalloutEl.classList.add("cs-hidden");
      this.emoteCalloutEl.classList.remove("cs-emote-anim");
      this.emoteCalloutTimer = null;
    }, 3200);
  }

  /** Update the public open-lobbies browser list displayed inside the Multiplayer drawer. */
  public setPublicRooms(rooms: readonly PublicRoomSummary[]): void {
    this.publicRooms = rooms.map((r) => ({ ...r }));
    this.lastLobbySig = "";
  }

  /** Set or clear an inline error message for the Open Lobbies browser list. */
  public setPublicRoomsError(message: string | null): void {
    const next = message ? message.trim() || null : null;
    if (this.publicRoomsError === next) {
      return;
    }
    this.publicRoomsError = next;
    this.lastLobbySig = "";
  }

  /** Set or clear a persistent inline multiplayer connection/lobby error banner. */
  public setMultiplayerError(message: string | null): void {
    const next = message ? message.trim() || null : null;
    if (this.multiplayerError === next) {
      return;
    }
    this.multiplayerError = next;
    this.lastLobbySig = "";
  }

  /** Immediately reflect tutorial ON/OFF state on toggle button, banner, pause modal, and spotlights without waiting for next frame. */
  public syncTutorialEnabledUi(enabled: boolean): void {
    this.lastTutorialEnabled = enabled;
    if (this.lastTutorialAriaPressed !== enabled) {
      this.lastTutorialAriaPressed = enabled;
      this.tutorialToggleBtnEl.classList.toggle("cs-cam-active", enabled);
      this.tutorialToggleBtnEl.setAttribute(
        "aria-pressed",
        enabled ? "true" : "false",
      );
    }
    if (this.pauseOpen) {
      const pauseTutBtn = this.pauseModal.querySelector<HTMLButtonElement>(
        '[data-pause-action="toggle-tutorial"]',
      );
      if (pauseTutBtn) {
        pauseTutBtn.textContent = enabled
          ? "Tutorial Coach: ON (Turn Off)"
          : "Tutorial Coach: OFF (Turn On)";
      }
    }
    if (!enabled) {
      this.tutorialBannerEl.classList.add("cs-hidden");
      this.cachedBannerRectDirty = true;
      this.clearTutorialSpotlights();
    } else {
      this.lastTutorialSig = "";
      this.cachedBannerRectDirty = true;
    }
  }

  /** Toggle the collapsible live 5-round standings panel (`L` key). */
  public toggleStandings(): void {
    this.setStandingsOpen(!this.standingsOpen);
  }

  /** Explicitly expand or collapse the live 5-round standings panel. */
  public setStandingsOpen(open: boolean): void {
    this.standingsOpen = open;
    this.standingsBodyEl.classList.toggle("cs-hidden", !open);
    this.standingsPanelEl.classList.toggle("cs-standings-collapsed", !open);
    this.standingsChevronEl.textContent = open ? "▾" : "▸";
  }

  /** Return whether the live 5-round standings panel is currently expanded. */
  public isStandingsOpen(): boolean {
    return this.standingsOpen;
  }

  /** Toggle the in-match Anytime Armory modal (`B` key). */
  public toggleArmory(): void {
    this.setArmoryOpen(!this.armoryOpen);
  }

  /** Explicitly open or close the in-match Anytime Armory modal. */
  public setArmoryOpen(open: boolean): void {
    const changed = this.armoryOpen !== open;
    this.armoryOpen = open;
    if (!open) {
      this.pendingSwapTarget = null;
      this.armoryModal.classList.add("cs-hidden");
    }
    this.armoryBtnEl.classList.toggle("cs-active", open);
    this.lastArmorySig = "";
    if (open && this.lastMatchState) {
      const localCritter =
        this.lastMatchState.critters.find(
          (c) => c.id === this.lastLocalPlayerId,
        ) ??
        this.lastMatchState.critters[0] ??
        null;
      this.syncArmoryModal(this.lastMatchState, localCritter);
    }
    this.syncModalFocusAndInert();
    if (changed) {
      this.callbacks.onArmoryOpenChange?.(open);
    }
  }

  /** Return whether the in-match Anytime Armory modal is currently open. */
  public isArmoryOpen(): boolean {
    return this.armoryOpen;
  }

  /** Open or close the Pause / Match Menu modal cleanly. */
  public setPauseOpen(
    open: boolean,
    isOnline = false,
    tutorialEnabled?: boolean,
  ): void {
    this.pauseOpen = open;
    if (tutorialEnabled !== undefined) {
      this.lastTutorialEnabled = tutorialEnabled;
    }
    this.pauseBtnEl.classList.toggle("cs-cam-active", open);
    if (!open) {
      this.pauseModal.classList.add("cs-hidden");
      this.syncModalFocusAndInert();
      return;
    }
    this.pauseModal.classList.remove("cs-hidden");
    const subtitle = isOnline
      ? "Online match continues live while menu is open."
      : "Turn clock & bot AI paused — resume whenever you're ready.";
    const restartBtnHtml = isOnline
      ? ""
      : `<button type="button" class="cs-btn cs-btn-secondary cs-btn-full" data-pause-action="restart">Restart Match</button>`;
    const tutorialLabel = this.lastTutorialEnabled
      ? "Tutorial Coach: ON (Turn Off)"
      : "Tutorial Coach: OFF (Turn On)";
    const pauseKey = escapeHtml(formatKeyCodeLabel(this.keybinds.pause));
    const armoryKey = escapeHtml(formatKeyCodeLabel(this.keybinds.openArmory));
    this.pauseModal.innerHTML = `
      <div class="cs-modal-card cs-glass cs-pause-modal">
        <div class="cs-pause-badge">${isOnline ? "MATCH MENU" : "PAUSED"}</div>
        <h2 id="cs-pause-title" class="cs-pause-title">${isOnline ? "Tactical Menu" : "Match Paused"}</h2>
        <p class="cs-pause-sub">${escapeHtml(subtitle)}</p>
        <div class="cs-pause-actions">
          <button type="button" class="cs-btn cs-btn-primary cs-btn-full" data-pause-action="resume">Resume Battle</button>
          ${restartBtnHtml}
          <button type="button" class="cs-btn cs-btn-secondary cs-btn-full" data-pause-action="settings">Settings</button>
          <button type="button" class="cs-btn cs-btn-secondary cs-btn-full" data-pause-action="toggle-tutorial">${tutorialLabel}</button>
          <button type="button" class="cs-btn cs-btn-secondary cs-btn-full" data-pause-action="help">Controls Quick Guide</button>
          <button type="button" class="cs-btn cs-btn-secondary cs-danger-pill cs-btn-full" data-pause-action="lobby">Return to Lobby</button>
        </div>
        <div class="cs-pause-foot"><kbd>${pauseKey}</kbd> or <kbd>Esc</kbd> Resume · <kbd>T</kbd> Tutorial · <kbd>M</kbd> Mute · <kbd>${armoryKey}</kbd> Armory</div>
      </div>
    `;
    const resumeBtn = this.pauseModal.querySelector<HTMLButtonElement>('[data-pause-action="resume"]');
    resumeBtn?.addEventListener("click", () => this.callbacks.onResumeMatch?.());
    const restartBtn = this.pauseModal.querySelector<HTMLButtonElement>('[data-pause-action="restart"]');
    restartBtn?.addEventListener("click", () => this.callbacks.onRestartMatch?.());
    const settingsBtn = this.pauseModal.querySelector<HTMLButtonElement>('[data-pause-action="settings"]');
    settingsBtn?.addEventListener("click", () => this.callbacks.onOpenSettings?.());
    const tutorialBtn = this.pauseModal.querySelector<HTMLButtonElement>('[data-pause-action="toggle-tutorial"]');
    tutorialBtn?.addEventListener("click", () => {
      const nextFallback = !this.lastTutorialEnabled;
      this.callbacks.onToggleTutorial?.();
      if (this.lastTutorialEnabled !== nextFallback) {
        this.lastTutorialEnabled = nextFallback;
      }
      tutorialBtn.textContent = this.lastTutorialEnabled
        ? "Tutorial Coach: ON (Turn Off)"
        : "Tutorial Coach: OFF (Turn On)";
    });
    const helpBtn = this.pauseModal.querySelector<HTMLButtonElement>('[data-pause-action="help"]');
    helpBtn?.addEventListener("click", () => {
      this.callbacks.onResumeMatch?.();
      this.setHelpCardOpen(true);
    });
    const lobbyBtn = this.pauseModal.querySelector<HTMLButtonElement>('[data-pause-action="lobby"]');
    lobbyBtn?.addEventListener("click", () => this.callbacks.onBackToLobby());
    this.syncModalFocusAndInert();
  }

  /** Return whether the Pause / Match Menu modal is currently open. */
  public isPauseOpen(): boolean {
    return this.pauseOpen;
  }

  /** Update the live online server cold-start warmup indicator displayed in the Multiplayer drawer. */
  public setWarmupStatus(
    state: "idle" | "waking" | "ready" | "offline" | "mismatch",
    detail = "",
  ): void {
    if (this.warmupStatus.state === state && this.warmupStatus.detail === detail) {
      return;
    }
    this.warmupStatus = { state, detail };
    // Patch existing warmup pill in-place so background pings never nuke active lobby form focus
    const existingPill = this.lobbyLayer.querySelector<HTMLDivElement>(
      '[data-ref="warmup-pill"]',
    );
    if (existingPill && state !== "idle") {
      existingPill.dataset.state = state;
      const textEl = existingPill.querySelector<HTMLSpanElement>(
        '[data-ref="warmup-text"]',
      );
      if (textEl) {
        textEl.textContent =
          detail ||
          (state === "ready"
            ? "Online server ready"
            : state === "waking"
              ? "Waking online server..."
              : state === "mismatch"
                ? "Server outdated — redeploy required"
                : "Online server unreachable");
      }
      return;
    }
    this.lastLobbySig = "";
  }

  /** Return the top-most currently visible modal backdrop, if any. */
  private getTopVisibleModal(): HTMLDivElement | null {
    const order = [
      this.pauseModal,
      this.matchOverModal,
      this.armoryModal,
      this.draftModal,
    ];
    for (const modal of order) {
      if (!modal.classList.contains("cs-hidden")) {
        return modal;
      }
    }
    return null;
  }

  private getFocusableElements(container: HTMLElement): HTMLElement[] {
    if (typeof container.querySelectorAll !== "function") {
      return [];
    }
    const nodes = container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    const list: HTMLElement[] = [];
    nodes.forEach((node) => {
      if (!node.classList.contains("cs-hidden")) {
        list.push(node);
      }
    });
    return list;
  }

  private setElementInert(el: HTMLElement | null, inert: boolean): void {
    if (!el) {
      return;
    }
    if ("inert" in el) {
      el.inert = inert;
    }
    if (typeof el.setAttribute === "function" && typeof el.removeAttribute === "function") {
      if (inert) {
        el.setAttribute("inert", "");
      } else {
        el.removeAttribute("inert");
      }
    }
  }

  /** Sync background `inert` state and move/restore keyboard focus when any modal opens or closes. */
  private syncModalFocusAndInert(): void {
    const nextModal = this.getTopVisibleModal();
    const appEl =
      typeof document !== "undefined" && typeof document.getElementById === "function"
        ? document.getElementById("app")
        : null;
    const modalOpen = nextModal !== null;

    this.setElementInert(appEl, modalOpen);
    this.setElementInert(this.lobbyLayer, modalOpen);
    this.setElementInert(this.gameLayer, modalOpen);
    // Keep non-top modals inert when stacked (e.g., Armory or Pause above Draft)
    for (const modal of [
      this.draftModal,
      this.armoryModal,
      this.matchOverModal,
      this.pauseModal,
    ]) {
      this.setElementInert(modal, modalOpen && modal !== nextModal);
    }

    if (nextModal === this.activeModalEl) {
      return;
    }

    const prevModal = this.activeModalEl;
    this.activeModalEl = nextModal;

    if (nextModal) {
      if (!prevModal && typeof document !== "undefined") {
        const active = document.activeElement;
        this.previouslyFocusedEl =
          active && typeof (active as HTMLElement).focus === "function"
            ? (active as HTMLElement)
            : null;
      }
      const focusables = this.getFocusableElements(nextModal);
      const first = focusables[0];
      if (first && typeof first.focus === "function") {
        first.focus();
      }
    } else if (prevModal && this.previouslyFocusedEl) {
      const target = this.previouslyFocusedEl;
      this.previouslyFocusedEl = null;
      const inGameplay = !this.gameLayer.classList.contains("cs-hidden");
      if (!inGameplay && target.isConnected && typeof target.focus === "function") {
        target.focus();
      }
    }
  }

  private handleModalFocusTrapKeyDown(event: KeyboardEvent): void {
    if (event.key !== "Tab" || !this.activeModalEl) {
      return;
    }
    if (
      typeof document !== "undefined" &&
      typeof document.querySelector === "function" &&
      document.querySelector("dialog[open]")
    ) {
      return;
    }
    const focusables = this.getFocusableElements(this.activeModalEl);
    if (focusables.length === 0) {
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (!first || !last) {
      return;
    }
    const active = typeof document !== "undefined" ? document.activeElement : null;
    if (event.shiftKey) {
      if (active === first || !this.activeModalEl.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !this.activeModalEl.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  /** Restart a CSS keyframe class cleanly via Web Animations API without synchronous `offsetWidth` reflows. */
  private restartCssAnimation(
    el: HTMLElement,
    classesToAdd: readonly string[],
  ): void {
    el.classList.add(...classesToAdd);
    if (typeof el.getAnimations === "function") {
      try {
        const anims = el.getAnimations();
        for (let i = 0; i < anims.length; i++) {
          const anim = anims[i];
          if (anim) {
            anim.currentTime = 0;
            anim.play();
          }
        }
      } catch {
        // Safe fallback in environments without full WAAPI support
      }
    }
  }

  /** Toggle the live Final-KO Chipcam broadcast slow-motion pill without 60Hz DOM churn. */
  public setChipcamActive(active: boolean): void {
    if (active === this.lastChipcamActive) {
      return;
    }
    this.lastChipcamActive = active;
    this.chipcamBadgeEl.classList.toggle("cs-hidden", !active);
  }

  /** Pulse a brief peripheral crimson damage vignette when the local critter takes a hit. */
  public triggerDamageVignette(intensity = 1): void {
    const clamped = Number.isFinite(intensity)
      ? Math.max(0.35, Math.min(1, intensity))
      : 0.75;
    this.damageVignetteEl.style.setProperty(
      "--vignette-hit-alpha",
      clamped.toFixed(2),
    );
    this.damageVignetteEl.classList.remove("cs-vignette-hit");
    this.restartCssAnimation(this.damageVignetteEl, ["cs-vignette-hit"]);
    if (this.damageVignetteTimer !== null) {
      clearTimeout(this.damageVignetteTimer);
    }
    this.damageVignetteTimer = setTimeout(() => {
      this.damageVignetteEl.classList.remove("cs-vignette-hit");
      this.damageVignetteTimer = null;
    }, 420);
  }

  public showToast(message: string, tone: "info" | "success" | "error" = "info"): void {
    const inMatch = this.lastLobbySig === "__in_game__";
    this.toastEl.textContent = message;
    this.toastEl.className = `cs-toast cs-toast-${tone}${inMatch ? " cs-toast-in-match" : ""}`;
    if (this.toastTimer !== null) {
      clearTimeout(this.toastTimer);
    }
    this.toastTimer = setTimeout(() => {
      this.toastEl.classList.add("cs-hidden");
      this.toastTimer = null;
    }, 3000);
  }

  /** Gently pulse the HOLD TO FIRE button when the user quick-taps a ballistic weapon. */
  public pulseFireButtonHint(): void {
    this.holdFireBtnEl.classList.remove("cs-fire-hint-pulse");
    this.restartCssAnimation(this.holdFireBtnEl, ["cs-fire-hint-pulse"]);
    if (this.fireHintTimer !== null) {
      clearTimeout(this.fireHintTimer);
    }
    this.fireHintTimer = setTimeout(() => {
      this.holdFireBtnEl.classList.remove("cs-fire-hint-pulse");
      this.fireHintTimer = null;
    }, 700);
  }

  /** Enable or disable the accessible Visual Sound Cues HUD overlay. */
  public setVisualSoundCuesEnabled(enabled: boolean): void {
    this.visualSoundCuesEnabled = Boolean(enabled);
    if (!this.visualSoundCuesEnabled) {
      this.clearVisualSoundCues();
    }
  }

  /** Display a brief directional Visual Sound Cue pill when accessibility visual cues are enabled. */
  public showVisualSoundCue(
    label: string,
    direction: VisualSoundCueDirection = "center",
  ): void {
    if (!this.visualSoundCuesEnabled) {
      return;
    }
    const clean = label.trim();
    if (!clean) {
      return;
    }
    this.soundCueContainerEl.classList.remove("cs-hidden");
    const doc = this.soundCueContainerEl.ownerDocument ?? document;
    const badge = doc.createElement("div");
    badge.className = "cs-sound-cue-pill cs-glass";
    badge.setAttribute("data-dir", direction);

    let prefix = "";
    let suffix = "";
    if (direction === "left") {
      prefix = "◀ ";
    } else if (direction === "right") {
      suffix = " ▶";
    } else if (direction === "ahead") {
      prefix = "▲ ";
    } else if (direction === "behind") {
      prefix = "▼ ";
    }
    badge.textContent = `${prefix}${clean}${suffix}`;
    this.soundCueContainerEl.appendChild(badge);

    while (this.soundCueContainerEl.children.length > 4) {
      this.soundCueContainerEl.firstElementChild?.remove();
    }

    const timer = setTimeout(() => {
      this.soundCueTimers.delete(timer);
      badge.remove();
      if (this.soundCueContainerEl.children.length === 0) {
        this.soundCueContainerEl.classList.add("cs-hidden");
      }
    }, 2400);
    this.soundCueTimers.add(timer);
  }

  private clearVisualSoundCues(): void {
    for (const timer of this.soundCueTimers) {
      clearTimeout(timer);
    }
    this.soundCueTimers.clear();
    this.soundCueContainerEl.innerHTML = "";
    this.soundCueContainerEl.classList.add("cs-hidden");
  }

  /**
   * Spawn a crisp rising animated floating damage or event popup projected from
   * 3D world space onto screen pixels (`-32`, `+55 HP!`, `SHIELD!`, `CHAIN BLAST!`),
   * with automatic anti-stack staggering and magnitude-based visual emphasis.
   */
  public spawnFloatingPopup(
    text: string,
    screenX: number,
    screenY: number,
    tone: "damage" | "heal" | "shield" | "event" = "damage",
    tier?: FloatingPopupTier,
  ): void {
    if (!Number.isFinite(screenX) || !Number.isFinite(screenY) || text.length === 0) {
      return;
    }

    const nowMs = Date.now();
    for (let i = this.recentPopups.length - 1; i >= 0; i--) {
      if (nowMs - (this.recentPopups[i]?.atMs ?? 0) > 650) {
        this.recentPopups.splice(i, 1);
      }
    }

    let drawX = screenX;
    let drawY = screenY;
    let nearbyCount = 0;
    for (let i = 0; i < this.recentPopups.length; i++) {
      const prev = this.recentPopups[i];
      if (!prev) continue;
      if (Math.hypot(drawX - prev.x, drawY - prev.y) < 46) {
        nearbyCount += 1;
      }
    }
    if (nearbyCount > 0) {
      const side = nearbyCount % 2 === 1 ? 1 : -1;
      const ring = Math.ceil(nearbyCount / 2);
      drawX += side * (22 * ring);
      drawY -= 26 * ring;
    }
    this.recentPopups.push({ x: drawX, y: drawY, atMs: nowMs });

    let resolvedTier: FloatingPopupTier = tier ?? "normal";
    if (!tier && tone === "damage") {
      const numMatch = /-(\d+)/.exec(text);
      const dmg = numMatch ? Number(numMatch[1]) : 0;
      if (dmg >= 75 || /KO|ENGULFED|DIRECT/i.test(text)) {
        resolvedTier = "crit";
      } else if (dmg >= 48) {
        resolvedTier = "big";
      }
    }

    const tierClass =
      resolvedTier === "crit" || resolvedTier === "ko"
        ? " cs-float-crit"
        : resolvedTier === "big"
          ? " cs-float-big"
          : "";
    const popup = document.createElement("div");
    popup.className = `cs-float-popup cs-float-${tone}${tierClass}`;
    popup.textContent = text;
    popup.style.left = `${Math.round(drawX)}px`;
    popup.style.top = `${Math.round(drawY)}px`;
    this.popupLayerEl.appendChild(popup);
    const lifetimeMs =
      resolvedTier === "crit" || resolvedTier === "ko"
        ? 1500
        : resolvedTier === "big"
          ? 1400
          : 1250;
    const timer = setTimeout(() => {
      this.popupTimers.delete(timer);
      popup.remove();
    }, lifetimeMs);
    this.popupTimers.add(timer);
  }

  /** Display a crisp kinetic center-screen combat callout stamp (Direct Hit, Double Hit, Ring Out, Trickshot). */
  public showCombatCallout(
    title: string,
    subtitle = "",
    tone: CombatCalloutTone = "crit",
  ): void {
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      return;
    }
    this.combatCalloutTitleEl.textContent = cleanTitle;
    this.combatCalloutSubEl.textContent = subtitle.trim();
    this.combatCalloutSubEl.classList.toggle("cs-hidden", subtitle.trim().length === 0);
    this.combatCalloutEl.dataset.tone = tone;
    this.combatCalloutEl.classList.remove("cs-hidden", "cs-cc-anim");
    this.restartCssAnimation(this.combatCalloutEl, ["cs-cc-anim"]);

    if (this.combatCalloutTimer !== null) {
      clearTimeout(this.combatCalloutTimer);
    }
    this.combatCalloutTimer = setTimeout(() => {
      this.combatCalloutEl.classList.add("cs-hidden");
      this.combatCalloutEl.classList.remove("cs-cc-anim");
      this.combatCalloutTimer = null;
    }, 1500);
  }

  /** Flash the crisp viewport-center AAA hit-confirm marker when a local shot connects. */
  public triggerHitmarker(
    kind: HitmarkerKind = "hit",
    label?: string,
  ): void {
    this.hitmarkerEl.classList.remove(
      "cs-hm-active",
      "cs-hm-hit",
      "cs-hm-big",
      "cs-hm-ko",
      "cs-hm-shield",
    );
    this.hitmarkerLabelEl.textContent = label ?? "";
    this.restartCssAnimation(this.hitmarkerEl, [
      "cs-hm-active",
      `cs-hm-${kind}`,
    ]);
    if (this.hitmarkerTimer !== null) {
      clearTimeout(this.hitmarkerTimer);
    }
    const durMs = kind === "ko" ? 460 : kind === "big" ? 360 : 280;
    this.hitmarkerTimer = setTimeout(() => {
      this.hitmarkerEl.classList.remove(
        "cs-hm-active",
        "cs-hm-hit",
        "cs-hm-big",
        "cs-hm-ko",
        "cs-hm-shield",
      );
      this.hitmarkerLabelEl.textContent = "";
      this.hitmarkerTimer = null;
    }, durMs);
  }

  /** Push a compact auto-fading tactical event row into the live Combat Event Feed (max 4 visible). */
  public pushCombatFeed(
    text: string,
    tone: CombatFeedTone = "info",
  ): void {
    const clean = text.trim();
    if (!clean) {
      return;
    }
    const glyph =
      tone === "ko"
        ? "×"
        : tone === "hazard"
          ? "▲"
          : tone === "evo"
            ? "◆"
            : "✦";
    const row = document.createElement("div");
    row.className = `cs-cf-row cs-cf-${tone}`;
    row.innerHTML = `<span class="cs-cf-glyph" aria-hidden="true">${glyph}</span><span class="cs-cf-text">${escapeHtml(clean)}</span>`;
    this.combatFeedEl.appendChild(row);

    while (this.combatFeedEl.children.length > 4) {
      const oldest = this.combatFeedEl.firstElementChild;
      if (!oldest) {
        break;
      }
      const oldestTimers = this.combatFeedRowTimers.get(oldest);
      if (oldestTimers) {
        clearTimeout(oldestTimers[0]);
        clearTimeout(oldestTimers[1]);
        this.combatFeedTimers.delete(oldestTimers[0]);
        this.combatFeedTimers.delete(oldestTimers[1]);
        this.combatFeedRowTimers.delete(oldest);
      }
      oldest.remove();
    }

    const fadeTimer = setTimeout(() => {
      row.classList.add("cs-cf-out");
    }, 5800);
    const removeTimer = setTimeout(() => {
      this.combatFeedTimers.delete(fadeTimer);
      this.combatFeedTimers.delete(removeTimer);
      this.combatFeedRowTimers.delete(row);
      row.remove();
    }, 6400);
    this.combatFeedTimers.add(fadeTimer);
    this.combatFeedTimers.add(removeTimer);
    this.combatFeedRowTimers.set(row, [fadeTimer, removeTimer]);
  }

  /** Clear all active entries from the Combat Event Feed cleanly. */
  public clearCombatFeed(): void {
    for (const timer of this.combatFeedTimers) {
      clearTimeout(timer);
    }
    this.combatFeedTimers.clear();
    this.combatFeedEl.innerHTML = "";
  }

  /** Show a brief bold animated center turn/event banner with optional 3D species portrait. */
  public showTurnBanner(
    title: string,
    subtitle = "",
    tone: "mine" | "retreat" | "pod" = "mine",
    species?: SpeciesId,
  ): void {
    if (species) {
      this.turnBannerAvatarEl.src = getSpeciesPortraitUrl(species);
      this.turnBannerAvatarEl.alt = SPECIES_CATALOG[species].name;
      this.turnBannerAvatarEl.classList.remove("cs-hidden");
      this.turnBannerEl.style.setProperty?.(
        "--banner-accent",
        SPECIES_BADGE_META[species].accent,
      );
    } else {
      this.turnBannerAvatarEl.classList.add("cs-hidden");
      this.turnBannerEl.style.removeProperty?.("--banner-accent");
    }
    this.turnBannerTitleEl.textContent = title;
    this.turnBannerSubEl.textContent = subtitle;
    this.turnBannerSubEl.classList.toggle("cs-hidden", subtitle.length === 0);
    this.turnBannerEl.dataset.tone = tone;
    this.turnBannerEl.classList.remove("cs-hidden", "cs-banner-anim");
    this.restartCssAnimation(this.turnBannerEl, ["cs-banner-anim"]);

    if (this.bannerTimer !== null) {
      clearTimeout(this.bannerTimer);
    }
    this.bannerTimer = setTimeout(() => {
      this.turnBannerEl.classList.add("cs-hidden");
      this.turnBannerEl.classList.remove("cs-banner-anim");
      this.bannerTimer = null;
    }, 1650);
  }

  /** Show a live animated sarcastic sports-broadcast lower-third ticker caption. */
  public showBroadcastCaption(caption: AnnouncerCaption): void {
    const trimmed = caption.text.trim();
    if (trimmed.length === 0) {
      return;
    }
    const tag = caption.tag.trim() || "CHIP BARKLEY · LIVE";
    this.broadcastTagEl.textContent = tag;
    this.broadcastTextEl.textContent = trimmed;
    this.broadcastTickerEl.dataset.tone = caption.tone;
    this.broadcastTickerEl.classList.remove("cs-hidden", "cs-bt-anim");
    this.restartCssAnimation(this.broadcastTickerEl, ["cs-bt-anim"]);

    if (this.broadcastTimer !== null) {
      clearTimeout(this.broadcastTimer);
    }
    const duration = Math.max(
      1200,
      Math.round(Number.isFinite(caption.durationMs) ? caption.durationMs : 4200),
    );
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTickerEl.classList.add("cs-hidden");
      this.broadcastTickerEl.classList.remove("cs-bt-anim");
      this.broadcastTimer = null;
    }, duration);
  }

  /** Reset all transient match-only timers, popups, banners, combat feed rows, modals, and cached DOM signatures. */
  public resetMatchUi(): void {
    this.lastMatchState = null;
    this.lastLocalPlayerId = null;
    this.lastHudHpPct = 100;
    this.lastHudAvatarSpecies = null;
    this.lastArmoryBtnCoins = null;
    this.lastFireBtnSig = "";
    this.lastStatusSig = "";
    this.lastTopTelemetrySig = "";
    this.lastCompassSig = "";
    this.lastPowerBarModeSig = "";
    this.lastPowerAriaValue = "";
    this.lastArcMode = null;
    this.lastPowerFillVal = "";
    this.lastPowerPctText = "";
    this.lastShotTickLeft = "";
    this.lastBracketChipSig = "";
    this.lastWindRelSig = "";
    this.lastDroneBadgeText = "";
    this.lastTimerIsFlood = null;
    this.lastHardpointSig = "";
    this.lastHotbarSig = "";
    this.lastSpeciesSkillSig = "";
    this.lastStandingsSig = "";
    this.lastDraftSig = "";
    this.lastArmorySig = "";
    this.lastMatchOverSig = "";
    this.lastTutorialSig = "";
    this.cachedBannerRectDirty = true;
    this.recentPopups.length = 0;

    this.shotCamBadgeEl.classList.add("cs-hidden");
    this.topRttEl.classList.add("cs-hidden");
    this.lastRttText = "";
    this.speciesSkillBtnEl.classList.add("cs-hidden");
    this.endRetreatBtnEl.classList.add("cs-hidden");
    this.bottomLeftEl.classList.remove("cs-shotcam-tucked");
    this.bottomCenterEl.classList.remove("cs-shotcam-tucked");
    this.droneOverlay.classList.add("cs-hidden");
    this.droneBadgeEl.classList.add("cs-hidden");
    this.syncDroneMarkersDom(undefined, false);
    this.draftModal.classList.add("cs-hidden");
    this.matchOverModal.classList.add("cs-hidden");
    this.floodAlertEl.classList.add("cs-hidden");
    this.setChipcamActive(false);

    if (this.bannerTimer !== null) {
      clearTimeout(this.bannerTimer);
      this.bannerTimer = null;
    }
    this.turnBannerEl.classList.add("cs-hidden");
    this.turnBannerEl.classList.remove("cs-banner-anim");
    if (this.combatCalloutTimer !== null) {
      clearTimeout(this.combatCalloutTimer);
      this.combatCalloutTimer = null;
    }
    this.combatCalloutEl.classList.add("cs-hidden");
    this.combatCalloutEl.classList.remove("cs-cc-anim");
    this.clearVisualSoundCues();

    for (const timer of this.popupTimers) {
      clearTimeout(timer);
    }
    this.popupTimers.clear();
    this.popupLayerEl.innerHTML = "";

    this.broadcastTickerEl.classList.add("cs-hidden");
    this.broadcastTickerEl.classList.remove("cs-bt-anim");
    if (this.broadcastTimer !== null) {
      clearTimeout(this.broadcastTimer);
      this.broadcastTimer = null;
    }
    if (this.damageVignetteTimer !== null) {
      clearTimeout(this.damageVignetteTimer);
      this.damageVignetteTimer = null;
    }
    if (this.hitmarkerTimer !== null) {
      clearTimeout(this.hitmarkerTimer);
      this.hitmarkerTimer = null;
    }
    if (this.fireHintTimer !== null) {
      clearTimeout(this.fireHintTimer);
      this.fireHintTimer = null;
    }
    this.holdFireBtnEl.classList.remove("cs-fire-hint-pulse");
    this.hitmarkerEl.classList.remove(
      "cs-hm-active",
      "cs-hm-hit",
      "cs-hm-big",
      "cs-hm-ko",
      "cs-hm-shield",
    );
    this.hitmarkerLabelEl.textContent = "";
    this.clearCombatFeed();
    this.damageVignetteEl.classList.remove("cs-vignette-hit", "cs-vignette-critical");
    this.setHelpCardOpen(false);
    this.setEmoteBarOpen(false);
    if (this.emoteCalloutTimer !== null) {
      clearTimeout(this.emoteCalloutTimer);
      this.emoteCalloutTimer = null;
    }
    this.emoteCalloutEl.classList.add("cs-hidden");
    this.spectatorBadgeEl.classList.add("cs-hidden");
    this.replayBarEl.classList.add("cs-hidden");
    this.lastReplayBarSig = "";
    this.tutorialBannerEl.classList.add("cs-hidden");
    this.clearTutorialSpotlights();
    this.setPauseOpen(false);
    this.lastArmoryPhase = null;
    this.lastArmoryRound = 0;
    if (this.armoryOpen) {
      this.setArmoryOpen(false);
    } else {
      this.armoryModal.classList.add("cs-hidden");
    }
    this.syncModalFocusAndInert();
  }

  /** Show the minimal floating left-dock Lobby over the full-screen live 3D island. */
  public showLobby(
    profile: PlayerProfile,
    selection: LobbySelectionState,
    onlineLobby: LobbyViewState | null,
  ): void {
    this.lobbyLayer.classList.remove("cs-hidden");
    this.gameLayer.classList.add("cs-hidden");
    this.resetMatchUi();

    const isOnlineRoom =
      onlineLobby !== null &&
      onlineLobby.mode === "online" &&
      onlineLobby.roomCode !== null;
    if (isOnlineRoom) {
      this.multiplayerOpen = true;
    } else if (
      selection.joinCodeInput.length === 4 &&
      !this.autoOpenedInviteDrawer
    ) {
      this.autoOpenedInviteDrawer = true;
      this.multiplayerOpen = true;
    }

    const sig = JSON.stringify({
      profile,
      selection,
      onlineLobby,
      publicRooms: this.publicRooms,
      publicRoomsError: this.publicRoomsError,
      multiplayerError: this.multiplayerError,
      multiplayerOpen: this.multiplayerOpen,
      shopOpen: this.shopOpen,
      backupOpen: this.backupOpen,
      exportedCodePreview: this.exportedCodePreview,
      loadoutOpen: this.loadoutOpen,
      rulesExpanded: this.rulesExpanded,
      warmupStatus: this.warmupStatus,
    });
    if (sig === this.lastLobbySig) {
      return;
    }
    this.lastLobbySig = sig;
    this.renderLobbyDom(profile, selection, onlineLobby);
  }

  /** Return true when any secondary lobby drawer (Multiplayer, Shop, Backup, or Loadout) is currently open. */
  public hasLobbyDrawerOpen(): boolean {
    return (
      this.multiplayerOpen ||
      this.shopOpen ||
      this.backupOpen ||
      this.loadoutOpen
    );
  }

  /** Update the live in-game HUD, round clock, camera pills, Armory, glowing Power Bar, HOLD TO FIRE button, compass, and modals. */
  public updateGameHud(frame: HudFrameState): void {
    if (this.lastLobbySig !== "__in_game__") {
      this.lobbyLayer.classList.add("cs-hidden");
      this.gameLayer.classList.remove("cs-hidden");
      this.lastLobbySig = "__in_game__";
    }

    const { matchState, localPlayerId, cameraMode, selectedGadget } = frame;
    const prevArmoryPhase = this.lastArmoryPhase;
    const prevArmoryRound = this.lastArmoryRound;
    this.lastArmoryPhase = matchState.phase;
    this.lastArmoryRound = matchState.round;
    this.lastMatchState = matchState;
    this.lastLocalPlayerId = localPlayerId;
    const activeCritter = matchState.critters.find(
      (c) => c.id === matchState.activePlayerId,
    );
    const localCritter =
      matchState.critters.find((c) => c.id === localPlayerId) ??
      matchState.critters[0] ??
      null;

    const armoryLockedOut =
      matchState.phase === "FINAL_FLOOD" || matchState.phase === "MATCH_OVER";
    const startedNewRound =
      (prevArmoryRound > 0 && matchState.round !== prevArmoryRound) ||
      (prevArmoryPhase === "ROUND_DRAFT" && matchState.phase === "ACTIVE");

    if (armoryLockedOut || startedNewRound) {
      if (this.armoryOpen || !this.armoryModal.classList.contains("cs-hidden")) {
        this.setArmoryOpen(false);
      }
    } else if (
      frame.armoryOpen !== undefined &&
      frame.armoryOpen !== this.armoryOpen
    ) {
      this.setArmoryOpen(frame.armoryOpen);
    }

    // Top telemetry pill: Round badge + Turn Cycle / Escalation + Phase badge + Turn timer + Camera-aligned Wind (dirty-gated)
    const turnCycle =
      Math.floor(
        Math.max(0, matchState.turnNumber - 1) /
          Math.max(1, matchState.critters.length),
      ) + 1;
    const isFinalFlood = matchState.phase === "FINAL_FLOOD";
    const isOverdriveCycle =
      !isFinalFlood &&
      ((matchState.overdriveGrantedRound !== undefined &&
        matchState.overdriveGrantedRound >= matchState.round) ||
        turnCycle >= OVERDRIVE_TRIGGER_CYCLE);
    const topPhaseSec = Math.max(0, Math.ceil(matchState.phaseTimeRemainingSec));
    const qWindX = Math.round(matchState.wind.x * 20);
    const qWindZ = Math.round(matchState.wind.z * 20);
    const qCamYaw = Math.round(((frame.cameraYawRad ?? 0) * 180) / Math.PI);
    const clockFrozen = Boolean(frame.tutorialClockFrozen);
    const topSig = `${matchState.round}/${matchState.maxRounds}|${matchState.phase}|${turnCycle}|${isOverdriveCycle ? 1 : 0}|${topPhaseSec}|${matchState.activePlayerId ?? ""}|${localPlayerId ?? ""}|${qWindX},${qWindZ}|${qCamYaw}|${clockFrozen ? 1 : 0}`;
    const windSpeed = Math.hypot(matchState.wind.x, matchState.wind.z);
    const isMyTurn =
      localPlayerId !== null && matchState.activePlayerId === localPlayerId;
    if (topSig !== this.lastTopTelemetrySig) {
      this.lastTopTelemetrySig = topSig;
      this.topRoundEl.textContent = `R${matchState.round}/${matchState.maxRounds}`;
      this.topRoundCycleEl.textContent = isFinalFlood
        ? "FLOOD!"
        : isOverdriveCycle
          ? "OVERDRIVE!"
          : `CYCLE ${turnCycle}`;
      this.topRoundCycleEl.classList.toggle("cs-rt-flood", isFinalFlood);
      this.topRoundCycleEl.classList.toggle("cs-rt-urgent", false);
      this.topRoundCycleEl.classList.toggle("cs-rt-warn", isOverdriveCycle);

      const phaseLabel =
        matchState.phase === "RETREAT"
          ? isMyTurn
            ? "RETREAT!"
            : "RETREAT"
          : matchState.phase === "RESOLVING"
            ? "IN FLIGHT"
            : matchState.phase === "ROUND_DRAFT" ||
                matchState.phase === "DRAFT_IF_READY"
              ? "EVO DRAFT"
              : matchState.phase === "FINAL_FLOOD"
                ? "FINAL FLOOD"
                : matchState.phase === "MATCH_OVER"
                  ? "FINISH"
                  : isMyTurn
                    ? "YOUR TURN"
                    : "RIVAL";
      this.topPhaseEl.textContent = phaseLabel;
      this.topPhaseEl.dataset.tone =
        matchState.phase === "FINAL_FLOOD"
          ? "flood"
          : matchState.phase === "RETREAT"
            ? "retreat"
            : isMyTurn && matchState.phase === "ACTIVE"
              ? "mine"
              : "neutral";

      const secs = Math.max(0, Math.ceil(matchState.phaseTimeRemainingSec));
      if (isFinalFlood) {
        if (this.lastTimerIsFlood !== true) {
          this.lastTimerIsFlood = true;
          this.topTimerEl.innerHTML = getUiIcon("flood", 18);
        }
      } else if (clockFrozen && matchState.phase === "ACTIVE") {
        this.lastTimerIsFlood = false;
        this.topTimerEl.textContent = "PAUSED";
      } else {
        this.lastTimerIsFlood = false;
        this.topTimerEl.textContent = `${secs}s`;
      }
      this.topTimerEl.classList.toggle(
        "cs-timer-paused",
        !isFinalFlood && clockFrozen && matchState.phase === "ACTIVE",
      );
      this.topTimerEl.classList.toggle(
        "cs-timer-warn",
        !isFinalFlood &&
          !clockFrozen &&
          matchState.phase === "ACTIVE" &&
          secs >= 4 &&
          secs <= 10,
      );
      this.topTimerEl.classList.toggle(
        "cs-timer-urgent",
        !isFinalFlood &&
          !clockFrozen &&
          ((matchState.phase === "ACTIVE" && secs >= 1 && secs <= 3) ||
            (matchState.phase === "RETREAT" && secs >= 1 && secs <= 5)),
      );

      this.topActiveEl.textContent = activeCritter ? activeCritter.name : "—";

      const worldWindRad = Math.atan2(matchState.wind.x, -matchState.wind.z);
      const camYawRad = frame.cameraYawRad ?? 0;
      const screenWindDeg = ((worldWindRad - camYawRad) * 180) / Math.PI;
      this.windArrowEl.style.transform = `rotate(${screenWindDeg.toFixed(1)}deg)`;
      this.windArrowEl.style.opacity = windSpeed < 0.15 ? "0.35" : "1";
      this.windSpeedEl.textContent = `${windSpeed.toFixed(1)}`;
      this.windWidgetEl.dataset.strength =
        windSpeed < 0.4 ? "calm" : windSpeed >= 3.2 ? "gale" : "breeze";

      // Non-blocking top-center Flood Alert overlay during FINAL_FLOOD
      this.floodAlertEl.classList.toggle("cs-hidden", !isFinalFlood);
    }

    this.updateMuteIcon(frame.muted);
    this.updateMusicMuteIcon(Boolean(frame.musicMuted));
    this.updateNarratorMuteIcon(Boolean(frame.narratorMuted));

    const isSpectatorDrone = cameraMode === "spectator_drone";
    const isShotCam = cameraMode === "shot_cam";
    const showFloatingTags =
      cameraMode === "tabletop" || cameraMode === "spectator_drone";

    // Sleek SHOT CAM badge & smooth bottom-dock tucking during automatic projectile flight
    this.shotCamBadgeEl.classList.toggle(
      "cs-hidden",
      !isShotCam || this.lastChipcamActive,
    );
    this.bottomLeftEl.classList.toggle("cs-shotcam-tucked", isShotCam);
    this.bottomCenterEl.classList.toggle("cs-shotcam-tucked", isShotCam);

    // Top compass strip: in Tabletop View hide redundant RIVAL pip (floating 2D tags show rivals) and show only POD pip cleanly
    const tabletopCompass: HudCompassState | undefined =
      cameraMode === "tabletop" && frame.compass?.evoPod
        ? { rival: null, evoPod: frame.compass.evoPod }
        : undefined;
    this.syncCompassStrip(tabletopCompass);

    const canInteract =
      isMyTurn &&
      Boolean(localCritter?.alive) &&
      (matchState.phase === "ACTIVE" || matchState.phase === "RETREAT") &&
      !isSpectatorDrone &&
      !isShotCam &&
      !this.armoryOpen;
    const canFireInTurn =
      !this.armoryOpen &&
      (frame.canFire !== undefined
        ? frame.canFire && !isShotCam
        : isMyTurn &&
          Boolean(localCritter?.alive) &&
          matchState.phase === "ACTIVE" &&
          !isShotCam);
    const canFireNow = canFireInTurn && !isSpectatorDrone;

    // Live Hold-to-Stretch Power Bar + Previous-Shot Tick + Shooter-Relative Wind Arrow
    const isLmbCharging = Boolean(frame.lmbCharging || frame.charging);
    const rawCharge = isLmbCharging ? frame.chargePower : 0.15;
    const chargeFrac = Math.max(
      0.15,
      Math.min(1, Number.isFinite(rawCharge) ? rawCharge : 0.15),
    );
    const powerPct = Math.round(chargeFrac * 100);
    const hasDistMeters =
      frame.aimDistanceMeters !== undefined &&
      frame.aimDistanceMeters !== null &&
      Number.isFinite(frame.aimDistanceMeters) &&
      frame.aimDistanceMeters > 0;
    const distMetersText = hasDistMeters
      ? `~${Math.max(1, Math.round(frame.aimDistanceMeters ?? 0))}m · ${powerPct}%`
      : `${powerPct}%`;
    const isInstant =
      selectedGadget === "quake_club" ||
      selectedGadget === "vine_grapple" ||
      selectedGadget === "mend_brew";
    const isSeekerSelected = selectedGadget === "seeker_firefly";
    const isSeekerLocked = isSeekerSelected && Boolean(frame.seekerHomingLocked);
    const showPowerBar = canFireNow && !isInstant;
    const waterWarningActive =
      isLmbCharging && !isSeekerLocked && Boolean(frame.aimLandsInWater);

    this.powerBarWrapEl.classList.toggle("cs-hidden", !showPowerBar);
    this.powerBarWrapEl.classList.toggle("cs-power-adjusting", isLmbCharging);
    this.powerBarWrapEl.classList.toggle("cs-power-lmb-charging", isLmbCharging);
    if (showPowerBar) {
      const modeSig = waterWarningActive
        ? "water_charging"
        : isLmbCharging
          ? "charging"
          : isSeekerSelected
            ? isSeekerLocked
              ? "seeker_locked"
              : "seeker_idle"
            : "idle";
      if (this.lastPowerBarModeSig !== modeSig) {
        this.lastPowerBarModeSig = modeSig;
        if (waterWarningActive) {
          this.powerBarLabelEl.textContent =
            "⚠ WATER SPLASH! — SWITCH TO HIGH LOB OR RELEASE SOONER";
        } else if (isLmbCharging) {
          this.powerBarLabelEl.textContent =
            "RELEASE TO FIRE · MOVE MOUSE TO STEER · RIGHT-CLICK CANCEL";
        } else if (isSeekerSelected) {
          this.powerBarLabelEl.textContent = isSeekerLocked
            ? "HOMING LOCK READY — CLICK TO LAUNCH!"
            : "HOVER OR CLICK ANY RIVAL FOR HOMING LOCK · CLICK TO LAUNCH";
        } else {
          this.powerBarLabelEl.textContent =
            "POINT MOUSE TO AIM · HOLD LEFT-CLICK OR FIRE TO STRETCH";
        }
      }

      // Amber Previous-Shot Power Tick & Last-Shot Bracket Chip
      const hasLastShot =
        frame.lastShotPower !== null &&
        frame.lastShotPower !== undefined &&
        Number.isFinite(frame.lastShotPower);
      this.powerLastTickEl.classList.toggle("cs-hidden", !hasLastShot);
      this.powerBracketChipEl.classList.toggle("cs-hidden", !hasLastShot);
      let nearLastShot = false;
      if (hasLastShot) {
        const lastFrac = Math.max(
          0.15,
          Math.min(1, frame.lastShotPower as number),
        );
        nearLastShot = isLmbCharging && Math.abs(chargeFrac - lastFrac) <= 0.03;
        const nextTickLeft = `${(lastFrac * 100).toFixed(1)}%`;
        if (nextTickLeft !== this.lastShotTickLeft) {
          this.lastShotTickLeft = nextTickLeft;
          this.powerLastTickEl.style.left = nextTickLeft;
        }
        const lastPct = Math.round(lastFrac * 100);
        const hintSuffix = frame.lastShotBracketHint
          ? ` · ${frame.lastShotBracketHint}`
          : "";
        const nextBracketText = `LAST ${lastPct}%${hintSuffix}`;
        if (nextBracketText !== this.lastBracketChipSig) {
          this.lastBracketChipSig = nextBracketText;
          this.powerBracketChipEl.textContent = nextBracketText;
        }
      }
      this.powerBarWrapEl.classList.toggle("cs-power-near-last", nearLastShot);

      // Shooter-Relative Wind Arrow & Speed Pill
      const gadgetWindAffected = Boolean(
        GADGET_CATALOG[selectedGadget]?.windAffected,
      );
      const relAngleRad = frame.windDriftZone?.relativeWindAngleRad ?? 0;
      const relDeg = Math.round((relAngleRad * 180) / Math.PI);
      const absDeg = Math.abs(relDeg);
      const windDirLabel = !gadgetWindAffected
        ? "NO WIND"
        : windSpeed < 0.2
          ? "CALM"
          : `${windSpeed.toFixed(1)} m/s · ${
              absDeg <= 35
                ? "TAIL"
                : absDeg >= 145
                  ? "HEAD"
                  : relDeg > 0
                    ? "RIGHT"
                    : "LEFT"
            }`;
      const windRelSig = `${gadgetWindAffected ? 1 : 0}|${relDeg}|${windDirLabel}`;
      if (windRelSig !== this.lastWindRelSig) {
        this.lastWindRelSig = windRelSig;
        this.powerWindRelEl.classList.toggle(
          "cs-wind-immune",
          !gadgetWindAffected,
        );
        this.powerWindArrowEl.style.transform = `rotate(${relDeg}deg)`;
        this.powerWindTextEl.textContent = windDirLabel;
      }

      const effectiveArcMode: BallisticArcMode = frame.arcMode ?? "direct";
      if (this.lastArcMode !== effectiveArcMode) {
        this.lastArcMode = effectiveArcMode;
        const isLob = effectiveArcMode === "lob";
        const arcKey = formatKeyCodeLabel(this.keybinds.toggleArc);
        this.arcModeBtnEl.textContent = isLob
          ? `HIGH LOB · ${arcKey}`
          : `FLAT · ${arcKey}`;
        this.arcModeBtnEl.title = `Switch Flat Direct vs High Lob Arc (Press ${arcKey} or Middle-Click)`;
        this.arcModeBtnEl.classList.toggle("cs-arc-lob", isLob);
        this.arcModeBtnEl.setAttribute("aria-pressed", isLob ? "true" : "false");
      }

      const displayFrac = isLmbCharging
        ? chargeFrac
        : isSeekerLocked
          ? 1.0
          : 0.15;
      const nextFillScale = `scaleX(${displayFrac.toFixed(3)})`;
      if (nextFillScale !== this.lastPowerFillVal) {
        this.lastPowerFillVal = nextFillScale;
        this.powerBarFillEl.style.transform = nextFillScale;
      }
      const nextAriaVal = String(Math.round(displayFrac * 100));
      if (nextAriaVal !== this.lastPowerAriaValue) {
        this.lastPowerAriaValue = nextAriaVal;
        this.powerBarTrackEl.setAttribute("aria-valuenow", nextAriaVal);
      }

      const nextPctText = isSeekerLocked
        ? hasDistMeters
          ? `~${Math.max(1, Math.round(frame.aimDistanceMeters ?? 0))}m · HOMING LOCK`
          : "HOMING LOCK"
        : isLmbCharging
          ? `${distMetersText}${waterWarningActive ? " · WATER" : ""}`
          : "READY";
      if (nextPctText !== this.lastPowerPctText) {
        this.lastPowerPctText = nextPctText;
        this.powerBarPctEl.textContent = nextPctText;
      }
      this.powerBarWrapEl.classList.toggle("cs-power-locked", isSeekerLocked);
      this.powerBarWrapEl.classList.toggle(
        "cs-power-water",
        !isSeekerLocked && Boolean(frame.aimLandsInWater),
      );
    }

    // Crisp single-line Tabletop controls hint on Turn 1 when idle (auto-retires on later turns for clean viewport)
    const showLookHint =
      canInteract && !isLmbCharging && matchState.turnNumber <= 1;
    this.lookHintEl.classList.toggle("cs-hidden", !showLookHint);

    // Glowing Armory Pill Button beside the Hotbar (in-place textContent update — zero SVG churn)
    const coinCount = localCritter ? Math.floor(localCritter.coins) : 0;
    if (coinCount !== this.lastArmoryBtnCoins) {
      this.lastArmoryBtnCoins = coinCount;
      this.armoryBtnCoinsEl.textContent = String(coinCount);
    }
    this.armoryBtnEl.disabled = armoryLockedOut;
    this.armoryBtnEl.classList.toggle("cs-active", this.armoryOpen);

    // Accessible HOLD TO FIRE button next to Gadget Dock
    const showHoldFireBtn = canFireNow;
    this.holdFireBtnEl.classList.toggle("cs-hidden", !showHoldFireBtn);
    if (showHoldFireBtn) {
      const isOverdriveSelected = Boolean(
        GADGET_CATALOG[selectedGadget]?.isOverdrive,
      );
      const fireLabel = isLmbCharging
        ? `RELEASE! · ${powerPct}%`
        : selectedGadget === "seeker_firefly"
          ? "LAUNCH MISSILE"
          : selectedGadget === "quake_club"
            ? "FIRE BLAST"
            : selectedGadget === "vine_grapple"
              ? "ZIP GRAPPLE"
              : selectedGadget === "mend_brew"
                ? "HEAL +45 HP"
                : "HOLD TO FIRE";
      this.holdFireBtnEl.classList.toggle("cs-charging", isLmbCharging);
      this.holdFireBtnEl.classList.toggle("cs-overdrive-fire", isOverdriveSelected);
      if (fireLabel !== this.lastFireBtnSig) {
        this.lastFireBtnSig = fireLabel;
        this.holdFireBtnLabelEl.textContent = fireLabel;
      }
    }

    // Dismissible Turn-1 Quick-Start Pill (hidden while power bar or Tutorial banner is up so controls never stack)
    this.quickStartEl.classList.toggle(
      "cs-hidden",
      !frame.showQuickStartHint ||
        Boolean(frame.tutorialState?.enabled) ||
        showPowerBar ||
        isLmbCharging ||
        isSpectatorDrone ||
        isShotCam ||
        this.armoryOpen,
    );

    // Minimal Bottom-Left Status Cluster with real 3D character portrait (uniform 150 HP, no defensive shield/guard)
    if (localCritter) {
      const hpCeil = Math.ceil(localCritter.hp);
      const hpPct = Math.max(
        0,
        Math.min(100, (localCritter.hp / Math.max(1, localCritter.maxHp)) * 100),
      );
      const hpPctFixed = hpPct.toFixed(1);
      const movePct = Math.max(
        0,
        Math.min(100, frame.localMoveStamina ?? localCritter.moveStamina),
      );
      const movePctFixed = movePct.toFixed(1);
      const evoFrac = localCritter.pendingEvoDraft
        ? 1
        : Math.max(0, Math.min(1, localCritter.evoCharge / 100));
      const evoPctRound = Math.round(evoFrac * 100);
      const statusSig = `${localCritter.species}|${localCritter.color}|${matchState.mode}|${localCritter.team ?? ""}|${hpCeil}|${hpPctFixed}|${localCritter.alive ? 1 : 0}|${movePctFixed}|${localCritter.pendingEvoDraft ? 1 : 0}|${evoPctRound}`;

      if (statusSig !== this.lastStatusSig) {
        this.lastStatusSig = statusSig;
        if (this.lastHudAvatarSpecies !== localCritter.species) {
          this.lastHudAvatarSpecies = localCritter.species;
          this.blAvatarEl.src = getSpeciesPortraitUrl(localCritter.species);
          this.blAvatarEl.alt = SPECIES_CATALOG[localCritter.species].name;
        }
        this.blAvatarEl.style.borderColor = sanitizeCssColor(localCritter.color);

        if (matchState.mode === "2v2" && localCritter.team) {
          this.blTeamEl.textContent = `T${localCritter.team}`;
          this.blTeamEl.classList.remove("cs-hidden");
        } else {
          this.blTeamEl.classList.add("cs-hidden");
        }

        // All defensive shields and Opening Guard are permanently removed
        this.blShieldEl.classList.add("cs-hidden");
        this.blGuardEl.classList.add("cs-hidden");

        if (this.blHpGhostEl) {
          this.blHpGhostEl.classList.toggle(
            "cs-hp-ghost-snap",
            hpPct >= this.lastHudHpPct,
          );
          this.blHpGhostEl.style.width = `${hpPctFixed}%`;
        }
        this.lastHudHpPct = hpPct;
        this.blHpFillEl.style.width = `${hpPctFixed}%`;
        this.blHpFillEl.dataset.tier =
          hpPct > 55 ? "high" : hpPct > 25 ? "mid" : "low";
        this.blHpTextEl.textContent = `${hpCeil}`;
        this.damageVignetteEl.classList.toggle(
          "cs-vignette-critical",
          localCritter.alive && hpPct > 0 && hpPct <= 30,
        );

        if (this.blMoveFillEl) {
          this.blMoveFillEl.style.width = `${movePctFixed}%`;
          this.blMoveFillEl.dataset.tier =
            movePct > 35 ? "high" : movePct > 0 ? "low" : "empty";
        }

        const evoCirc = 88;
        this.blEvoCircleEl.style.strokeDashoffset = `${(evoCirc * (1 - evoFrac)).toFixed(1)}`;
        this.blEvoTextEl.textContent = localCritter.pendingEvoDraft
          ? "★"
          : `${evoPctRound}`;
      }

      this.syncHardpointsDom(localCritter);
      this.syncHotbarDom(localCritter, selectedGadget, frame.dronePingActive);
    }

    // Tabletop & KO Spectator floating player tags overlay (no Drone Recon banner or brackets)
    this.droneOverlay.classList.toggle("cs-hidden", !showFloatingTags);
    this.droneBadgeEl.classList.toggle("cs-hidden", !isSpectatorDrone);
    if (isSpectatorDrone) {
      const canNudge = localCritter
        ? !localCritter.droneNudgeUsedThisTurn
        : false;
      const nudgeKey = formatKeyCodeLabel(this.keybinds.droneNudge);
      const nextBadgeText = canNudge
        ? `SPECTATOR · [${nudgeKey}] NUDGE WIND`
        : "SPECTATOR · NUDGE USED";
      if (nextBadgeText !== this.lastDroneBadgeText) {
        this.lastDroneBadgeText = nextBadgeText;
        this.droneBadgeEl.textContent = nextBadgeText;
      }
    }

    // Live Collapsible Match Standings Panel
    this.syncStandingsDom(matchState, localPlayerId);

    // Live Spectator badge & Replay Control Bar
    const isSpectator = Boolean(frame.isSpectator);
    const replayProgress = frame.replayProgress ?? null;
    const isReplayMode = replayProgress !== null;
    this.spectatorBadgeEl.classList.toggle(
      "cs-hidden",
      !isSpectator || isReplayMode,
    );
    this.emoteToggleBtnEl.classList.toggle(
      "cs-hidden",
      isSpectator || isReplayMode,
    );
    if (isSpectator || isReplayMode) {
      if (this.emoteBarOpen) {
        this.setEmoteBarOpen(false);
      }
      this.armoryBtnEl.classList.add("cs-hidden");
      this.hotbarListEl.classList.add("cs-hidden");
      this.speciesSkillBtnEl.classList.add("cs-hidden");
    } else {
      this.armoryBtnEl.classList.remove("cs-hidden");
      this.hotbarListEl.classList.remove("cs-hidden");
      if (localCritter) {
        const canUseSpeciesSkill =
          isMyTurn &&
          localCritter.alive &&
          matchState.phase === "ACTIVE" &&
          !isSpectatorDrone &&
          !isShotCam;
        this.syncSpeciesSkillDom(localCritter, canUseSpeciesSkill);
      } else {
        this.speciesSkillBtnEl.classList.add("cs-hidden");
      }
    }
    this.syncReplayBarDom(replayProgress);

    // Live Online RTT Ping Pill (shown only when online RTT telemetry is available)
    const rttMs = frame.onlineRttMs;
    const hasRtt = typeof rttMs === "number" && Number.isFinite(rttMs) && rttMs >= 0;
    this.topRttEl.classList.toggle("cs-hidden", !hasRtt);
    if (hasRtt) {
      const roundedRtt = Math.round(rttMs);
      const nextRttText = `${roundedRtt}ms`;
      if (nextRttText !== this.lastRttText) {
        this.lastRttText = nextRttText;
        this.topRttEl.textContent = nextRttText;
        this.topRttEl.dataset.tier =
          roundedRtt < 80 ? "ok" : roundedRtt < 160 ? "warn" : "bad";
      }
    }

    // Optional End Retreat skip button during local human RETREAT phase
    this.endRetreatBtnEl.classList.toggle(
      "cs-hidden",
      !frame.canEndRetreat || isSpectator || isReplayMode || isShotCam,
    );

    // Mutation Draft Modal, Anytime Armory Modal & Match Over Summary Modal
    // Hold round-end / match-over overlays until active shot & Final-KO Chipcam finish!
    if (frame.shotPlaybackActive || isReplayMode) {
      let hidAnyModal = false;
      if (!this.draftModal.classList.contains("cs-hidden")) {
        this.draftModal.classList.add("cs-hidden");
        hidAnyModal = true;
      }
      if (!this.matchOverModal.classList.contains("cs-hidden")) {
        this.matchOverModal.classList.add("cs-hidden");
        hidAnyModal = true;
      }
      this.lastDraftSig = "";
      this.lastMatchOverSig = "";
      if (hidAnyModal) {
        this.syncModalFocusAndInert();
      }
    } else {
      this.syncDraftModal(matchState, localPlayerId);
      this.syncMatchOverModal(
        matchState,
        localPlayerId,
        frame.essenceBreakdown,
        Boolean(frame.hasReplay),
        Boolean(frame.canRematchOnlineHost),
      );
    }
    this.syncArmoryModal(matchState, localCritter);
    this.syncTutorialBanner(frame, matchState, localCritter, isMyTurn, windSpeed);
    const tutorialVisibleNow =
      !this.tutorialBannerEl.classList.contains("cs-hidden");
    this.standingsPanelEl.classList.toggle(
      "cs-standings-narrow-hidden",
      tutorialVisibleNow,
    );
    const spotlightNearestRival =
      this.activeSpotlightTarget === "rival_badge";
    this.syncDroneMarkersDom(
      frame.droneMarkers,
      showFloatingTags,
      spotlightNearestRival,
      this.activeSpotlightLabel,
    );
  }

  private syncReplayBarDom(progress: ReplayProgress | null): void {
    if (!progress) {
      if (this.lastReplayBarSig !== "") {
        this.lastReplayBarSig = "";
        this.replayBarEl.classList.add("cs-hidden");
      }
      return;
    }
    const sig = `${progress.currentStep}/${progress.totalSteps}|${progress.playing ? 1 : 0}|${progress.speed}|${progress.finished ? 1 : 0}`;
    if (sig === this.lastReplayBarSig) {
      return;
    }
    this.lastReplayBarSig = sig;
    this.replayBarEl.classList.remove("cs-hidden");

    const playLabel = progress.finished
      ? "Replay"
      : progress.playing
        ? "Pause"
        : "Play";
    const speeds: readonly ReplayPlaybackSpeed[] = [1, 2, 4];
    const speedBtnsHtml = speeds
      .map(
        (spd) =>
          `<button type="button" class="cs-replay-btn ${progress.speed === spd ? "cs-active" : ""}" data-replay-speed="${spd}">${spd}x</button>`,
      )
      .join("");

    this.replayBarEl.innerHTML = `
      <span class="cs-replay-tag">REPLAY · ${progress.currentStep}/${progress.totalSteps}</span>
      <button type="button" class="cs-replay-btn cs-replay-primary" data-replay-action="toggle-play">${playLabel}</button>
      <div class="cs-replay-speeds" role="group" aria-label="Playback Speed">${speedBtnsHtml}</div>
      <button type="button" class="cs-replay-btn" data-replay-action="step-next" ${progress.finished ? "disabled" : ""}>Step</button>
      <button type="button" class="cs-replay-btn" data-replay-action="restart">Restart</button>
      <button type="button" class="cs-replay-btn cs-danger-pill" data-replay-action="exit">Exit</button>
    `;
  }

  private clearTutorialSpotlights(): void {
    for (const el of this.spotlightEls) {
      el.classList.remove(
        "cs-tut-spotlight",
        "cs-tut-pointer-below",
        "cs-tut-pointer-above",
      );
      delete el.dataset.tutPointer;
    }
    this.spotlightEls = [];
    this.activeSpotlightTarget = "none";
    this.activeSpotlightLabel = "";
  }

  private applyTutorialSpotlight(
    target: TutorialSpotlightTarget,
    pointerLabel: string,
  ): void {
    if (
      target === this.activeSpotlightTarget &&
      pointerLabel === this.activeSpotlightLabel &&
      (target === "none" ||
        target === "rival_badge" ||
        this.spotlightEls.every((el) => el.isConnected))
    ) {
      return;
    }
    this.clearTutorialSpotlights();
    this.activeSpotlightTarget = target;
    this.activeSpotlightLabel = pointerLabel;
    if (target === "none" || target === "rival_badge") {
      return;
    }

    const mark = (
      el: HTMLElement | null,
      pos: "above" | "below",
      label?: string,
    ): void => {
      if (!el) return;
      el.classList.add(
        "cs-tut-spotlight",
        pos === "below" ? "cs-tut-pointer-below" : "cs-tut-pointer-above",
      );
      if (label) {
        el.dataset.tutPointer = label;
      }
      this.spotlightEls.push(el);
    };

    if (target === "arc_btn") {
      mark(this.arcModeBtnEl, "above", `${pointerLabel} ▼`);
    } else if (target === "launch_btn") {
      mark(this.holdFireBtnEl, "above", `${pointerLabel} ▼`);
    } else if (target === "weapon_slots") {
      const slots = Array.from(
        this.hotbarListEl.querySelectorAll<HTMLButtonElement>(
          ".cs-dock-slot[data-gadget]:not(:disabled)",
        ),
      );
      const targets = slots.length > 1 ? slots.slice(1, 3) : slots.slice(0, 1);
      targets.forEach((slotEl, idx) => {
        mark(slotEl, "above", idx === 0 ? `${pointerLabel} ▼` : undefined);
      });
    }
  }

  private syncTutorialBanner(
    frame: HudFrameState,
    matchState: MatchState,
    localCritter: CritterState | null,
    isMyTurn: boolean,
    windSpeed: number,
  ): void {
    const tutState = frame.tutorialState;
    const enabled = tutState ? tutState.enabled : false;
    this.lastTutorialEnabled = enabled;
    if (this.lastTutorialAriaPressed !== enabled) {
      this.lastTutorialAriaPressed = enabled;
      this.tutorialToggleBtnEl.classList.toggle("cs-cam-active", enabled);
      this.tutorialToggleBtnEl.setAttribute(
        "aria-pressed",
        enabled ? "true" : "false",
      );
    }

    const hideForOverlay =
      !enabled ||
      !tutState ||
      this.armoryOpen ||
      this.pauseOpen ||
      this.lastChipcamActive ||
      matchState.phase === "MATCH_OVER" ||
      matchState.phase === "ROUND_DRAFT" ||
      matchState.phase === "DRAFT_IF_READY" ||
      frame.cameraMode === "shot_cam";

    const wasHidden = this.tutorialBannerEl.classList.contains("cs-hidden");
    this.tutorialBannerEl.classList.toggle("cs-hidden", hideForOverlay);
    if (wasHidden !== hideForOverlay) {
      this.cachedBannerRectDirty = true;
    }
    if (hideForOverlay || !tutState) {
      this.clearTutorialSpotlights();
      return;
    }

    const isSpectatorShift = frame.cameraMode === "spectator_drone";
    const wasDroneShift =
      this.tutorialBannerEl.classList.contains("cs-tut-drone-shift");
    this.tutorialBannerEl.classList.toggle("cs-tut-drone-shift", isSpectatorShift);
    if (wasDroneShift !== isSpectatorShift) {
      this.cachedBannerRectDirty = true;
    }

    // Mode A: Guided 4-step Tabletop walkthrough with big bold top action banner + glowing real-button spotlights
    if (!tutState.walkthroughCompleted) {
      if (this.tutorialBannerEl.classList.contains("cs-tut-compact")) {
        this.tutorialBannerEl.classList.remove("cs-tut-compact");
        this.cachedBannerRectDirty = true;
      }
      const activeStep =
        TUTORIAL_STEPS[tutState.currentStepIndex] ?? TUTORIAL_STEPS[0];
      if (!activeStep) {
        this.clearTutorialSpotlights();
        return;
      }

      const canInteractThisTurn = isMyTurn && matchState.phase === "ACTIVE";
      const clockFrozen = Boolean(frame.tutorialClockFrozen);
      const effectiveSpotlight: TutorialSpotlightTarget = canInteractThisTurn
        ? activeStep.spotlight
        : "none";
      this.applyTutorialSpotlight(effectiveSpotlight, activeStep.pointerLabel);

      const sig = `g|${activeStep.id}|${tutState.currentStepIndex}|${tutState.completedSteps.join(",")}|${canInteractThisTurn ? 1 : 0}|${clockFrozen ? 1 : 0}|${matchState.phase}`;
      if (sig === this.lastTutorialSig) {
        return;
      }
      this.lastTutorialSig = sig;
      this.cachedBannerRectDirty = true;
      this.tutorialBannerEl.dataset.tone = canInteractThisTurn ? "guided" : "info";

      const completedSet = new Set(tutState.completedSteps);
      const totalSteps = TUTORIAL_STEPS.length;
      const dotsHtml = TUTORIAL_STEPS.map((step, idx) => {
        const done = completedSet.has(step.id);
        const current = idx === tutState.currentStepIndex;
        return `<span class="cs-tut-pip ${current ? "cs-active" : ""} ${done ? "cs-done" : ""}" aria-hidden="true"></span>`;
      }).join("");

      const clockChipHtml = clockFrozen
        ? `<span class="cs-tut-clock-chip">CLOCK PAUSED · TAKE YOUR TIME</span>`
        : "";

      if (!canInteractThisTurn) {
        const waitHeadline =
          matchState.phase === "RETREAT" && isMyTurn
            ? "DUCK BEHIND COVER WITH WASD!"
            : "RIVAL TURN — YOUR NEXT STEP IS READY IN A SECOND";
        this.tutorialBannerEl.innerHTML = `
          <div class="cs-tut-top-row">
            <div class="cs-tut-step-meta">
              <span class="cs-tut-step-pill">STEP ${tutState.currentStepIndex + 1} OF ${totalSteps}</span>
              <div class="cs-tut-pips">${dotsHtml}</div>
            </div>
            <div class="cs-tut-top-actions">
              <button type="button" class="cs-tut-mini-btn" data-tut-action="skip">Skip</button>
              <button type="button" class="cs-tut-mini-btn cs-tut-mini-off" data-tut-action="turn-off">Off <kbd>T</kbd></button>
            </div>
          </div>
          <div class="cs-tut-headline">${escapeHtml(waitHeadline)}</div>
        `;
        return;
      }

      const buttonsHtml = activeStep.buttons
        .map(
          (btn) =>
            `<button type="button" class="cs-tut-cta-btn ${btn.primary ? "cs-tut-cta-primary" : ""}" data-tut-cmd="${btn.command}">${escapeHtml(btn.label)}</button>`,
        )
        .join("");

      this.tutorialBannerEl.innerHTML = `
        <div class="cs-tut-top-row">
          <div class="cs-tut-step-meta">
            <span class="cs-tut-step-pill">STEP ${tutState.currentStepIndex + 1} OF ${totalSteps}</span>
            <div class="cs-tut-pips">${dotsHtml}</div>
            ${clockChipHtml}
          </div>
          <div class="cs-tut-top-actions">
            <button type="button" class="cs-tut-mini-btn" data-tut-action="skip" title="Skip walkthrough to 1-line weapon cues">Skip</button>
            <button type="button" class="cs-tut-mini-btn cs-tut-mini-off" data-tut-action="turn-off" title="Turn off Tutorial (press T anytime)">Off <kbd>T</kbd></button>
          </div>
        </div>
        <div class="cs-tut-headline">${escapeHtml(activeStep.headline)}</div>
        <div class="cs-tut-subline">${escapeHtml(activeStep.subline)}</div>
        <div class="cs-tut-cta-row">
          <div class="cs-tut-cta-group">${buttonsHtml}</div>
          <div class="cs-tut-step-arrows">
            <button type="button" class="cs-tut-arrow-btn" data-tut-action="prev-step" title="Previous step" aria-label="Previous step" ${tutState.currentStepIndex === 0 ? "disabled" : ""}>←</button>
            <button type="button" class="cs-tut-arrow-btn" data-tut-action="next-step" title="Next step" aria-label="Next step">→</button>
          </div>
        </div>
      `;
      return;
    }

    // Mode B: Post-walkthrough big 1-line bold weapon cue while Tutorial stays ON
    this.clearTutorialSpotlights();
    if (!this.tutorialBannerEl.classList.contains("cs-tut-compact")) {
      this.tutorialBannerEl.classList.add("cs-tut-compact");
      this.cachedBannerRectDirty = true;
    }

    const anyRivalGuarded = false;

    const cue = getCompactWeaponCue({
      gadgetId: frame.selectedGadget,
      cameraMode: frame.cameraMode,
      arcMode: frame.arcMode ?? "direct",
      windSpeed,
      windDrift: frame.windDrift ?? null,
      aimTargetLocked: Boolean(frame.aimTargetLocked),
      aimLandsInWater: Boolean(frame.aimLandsInWater),
      ...(frame.windHaloOverWater !== undefined
        ? { windHaloOverWater: frame.windHaloOverWater }
        : {}),
      dronePingActive: frame.dronePingActive,
      seekerHomingLocked: Boolean(frame.seekerHomingLocked),
      anyRivalGuarded,
      isMyTurn,
      phase: matchState.phase,
    });

    let btnSig = "";
    for (let i = 0; i < cue.quickButtons.length; i++) {
      const b = cue.quickButtons[i];
      if (b) {
        btnSig += `${i > 0 ? "," : ""}${b.command}:${b.label}`;
      }
    }
    const sig = `c|${cue.gadgetId}|${cue.tone}|${cue.headline}|${btnSig}`;
    if (sig === this.lastTutorialSig) {
      return;
    }
    this.lastTutorialSig = sig;
    this.cachedBannerRectDirty = true;
    this.tutorialBannerEl.dataset.tone = cue.tone;

    const accent = GADGET_SLOT_ACCENT[cue.gadgetId];
    const quickBtnsHtml = cue.quickButtons
      .map(
        (btn) =>
          `<button type="button" class="cs-tut-quick-btn ${btn.primary ? "cs-tut-cta-primary" : ""}" data-tut-cmd="${btn.command}">${escapeHtml(btn.label)}</button>`,
      )
      .join("");

    this.tutorialBannerEl.innerHTML = `
      <div class="cs-tut-compact-row">
        <div class="cs-tut-compact-icon" style="--slot-accent:${accent}">${getGadgetSvgIcon(cue.gadgetId, 22)}</div>
        <div class="cs-tut-compact-text">${escapeHtml(cue.headline)}</div>
        <div class="cs-tut-compact-actions">
          ${quickBtnsHtml}
          <button type="button" class="cs-tut-mini-btn" data-tut-action="replay" title="Replay 4-step guided tutorial">Replay</button>
          <button type="button" class="cs-tut-mini-btn cs-tut-mini-off" data-tut-action="turn-off" title="Turn off Tutorial (press T anytime)">Off <kbd>T</kbd></button>
        </div>
      </div>
    `;
  }

  /** Clean up timers and detach HUD DOM. */
  public dispose(): void {
    if (typeof window !== "undefined") {
      window.removeEventListener("resize", this.onWindowResizeBound);
      window.removeEventListener("keydown", this.onModalKeyDownBound);
      if (
        this.bannerRectRafId !== null &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(this.bannerRectRafId);
        this.bannerRectRafId = null;
      }
    }
    if (this.toastTimer !== null) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.resetMatchUi();
    this.droneMarkerEntries.clear();
    this.seenDroneMarkerIds.clear();
    this.activeModalEl = null;
    this.previouslyFocusedEl = null;
    this.root.innerHTML = "";
  }

  private scheduleBannerRectMeasure(vw: number): void {
    if (
      this.bannerRectRafId !== null ||
      typeof window === "undefined" ||
      typeof window.requestAnimationFrame !== "function"
    ) {
      return;
    }
    this.bannerRectRafId = window.requestAnimationFrame(() => {
      this.bannerRectRafId = null;
      if (this.tutorialBannerEl.classList.contains("cs-hidden")) {
        return;
      }
      const rect = this.tutorialBannerEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        this.cachedBannerRect = {
          left: rect.left - 16,
          right: rect.right + 16,
          bottom: rect.bottom + 14,
        };
      } else {
        const isCompact =
          this.tutorialBannerEl.classList.contains("cs-tut-compact");
        const fallbackHalfW = isCompact ? 390 : 320;
        const fallbackBottom = isCompact ? 196 : 338;
        this.cachedBannerRect = {
          left: vw * 0.5 - fallbackHalfW,
          right: vw * 0.5 + fallbackHalfW,
          bottom: fallbackBottom,
        };
      }
    });
  }

  private syncDroneMarkersDom(
    markers: readonly DronePlayerMarkerData[] | undefined,
    visible: boolean,
    spotlightNearestRival = false,
    spotlightLabel = "CLICK ENEMY",
  ): void {
    if (!visible || !markers || markers.length === 0) {
      if (this.droneMarkerEntries.size > 0) {
        this.droneMarkersEl.innerHTML = "";
        this.droneMarkerEntries.clear();
      }
      return;
    }

    let nearestRivalId: string | null = null;
    if (spotlightNearestRival) {
      let bestDist = Infinity;
      for (const m of markers) {
        if (m.isLocal) continue;
        const d = m.distanceMeters ?? Infinity;
        if (d < bestDist || nearestRivalId === null) {
          bestDist = d;
          nearestRivalId = m.id;
        }
      }
    }

    const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
    const vh = typeof window !== "undefined" ? window.innerHeight : 900;
    const safeMinY = 146;
    const safeMaxY = Math.max(safeMinY, vh - 178);
    const safeMinX = Math.min(182, vw * 0.45);

    const bannerVisible = !this.tutorialBannerEl.classList.contains("cs-hidden");
    let bannerBounds: { left: number; right: number; bottom: number } | null = null;
    if (bannerVisible) {
      if (this.cachedBannerRectDirty) {
        this.cachedBannerRectDirty = false;
        if (!this.cachedBannerRect) {
          const isCompact =
            this.tutorialBannerEl.classList.contains("cs-tut-compact");
          const fallbackHalfW = isCompact ? 390 : 320;
          const fallbackBottom = isCompact ? 196 : 338;
          this.cachedBannerRect = {
            left: vw * 0.5 - fallbackHalfW,
            right: vw * 0.5 + fallbackHalfW,
            bottom: fallbackBottom,
          };
        }
        this.scheduleBannerRectMeasure(vw);
      }
      bannerBounds = this.cachedBannerRect;
    }

    const seen = this.seenDroneMarkerIds;
    seen.clear();
    const layoutItems: Array<{
      marker: DronePlayerMarkerData;
      isSpotlightRival: boolean;
      drawX: number;
      drawY: number;
      halfW: number;
      height: number;
      minY: number;
      maxX: number;
    }> = [];

    for (let i = 0; i < markers.length; i++) {
      const m = markers[i];
      if (!m || !Number.isFinite(m.screenX) || !Number.isFinite(m.screenY)) {
        continue;
      }
      seen.add(m.id);
      const isSpotlightRival = !m.isLocal && m.id === nearestRivalId;
      const pillHeight = isSpotlightRival ? 78 : 46;
      const halfW = m.isLocal
        ? 108
        : m.openingGuarded
          ? 148
          : 124;
      const rightPad = this.standingsOpen && m.screenY < 320 ? 396 : 168;
      const safeMaxX = Math.max(safeMinX, vw - rightPad);
      const drawX = Math.max(safeMinX, Math.min(safeMaxX, m.screenX));
      let minY = safeMinY;
      if (
        bannerBounds &&
        drawX + halfW >= bannerBounds.left &&
        drawX - halfW <= bannerBounds.right
      ) {
        // Marker anchor is bottom-center (translate(-50%, -100%)), so add full pillHeight below bannerBounds.bottom
        minY = Math.max(minY, bannerBounds.bottom + pillHeight);
      }
      const drawY = Math.max(minY, Math.min(safeMaxY, m.screenY));
      layoutItems.push({
        marker: m,
        isSpotlightRival,
        drawX,
        drawY,
        halfW,
        height: pillHeight,
        minY,
        maxX: safeMaxX,
      });
    }

    // 3-pass pairwise AABB de-overlap (<= 4 markers) so rival badges never touch or stack on top of each other
    if (layoutItems.length > 1) {
      layoutItems.sort((a, b) => a.drawY - b.drawY || a.drawX - b.drawX);
      for (let pass = 0; pass < 3; pass++) {
        for (let i = 0; i < layoutItems.length; i++) {
          const a = layoutItems[i];
          if (!a) continue;
          for (let j = i + 1; j < layoutItems.length; j++) {
            const b = layoutItems[j];
            if (!b) continue;
            const overlapX = a.halfW + b.halfW + 10 - Math.abs(b.drawX - a.drawX);
            if (overlapX <= 0) continue;
            const minSepY = b.height + 10;
            const dy = b.drawY - a.drawY;
            if (dy < minSepY) {
              const pushY = minSepY - dy;
              if (b.drawY + pushY <= safeMaxY) {
                b.drawY += pushY;
              } else if (a.drawY - pushY >= a.minY) {
                a.drawY -= pushY;
              } else {
                const dirX = b.drawX >= a.drawX ? 1 : -1;
                const shiftX = Math.min(overlapX * 0.54, 110);
                a.drawX = Math.max(safeMinX, Math.min(a.maxX, a.drawX - dirX * shiftX));
                b.drawX = Math.max(safeMinX, Math.min(b.maxX, b.drawX + dirX * shiftX));
              }
            }
          }
        }
      }
    }

    for (let i = 0; i < layoutItems.length; i++) {
      const item = layoutItems[i];
      if (!item) continue;
      const m = item.marker;
      const isSpotlightRival = item.isSpotlightRival;

      let entry = this.droneMarkerEntries.get(m.id);
      if (!entry) {
        const el = document.createElement("div");
        el.dataset.markerId = m.id;
        this.droneMarkersEl.appendChild(el);
        entry = {
          el,
          lastClass: "",
          lastTransform: "",
          lastColor: "",
          lastTitle: "",
          lastCritterId: "",
          lastAngle: "",
          lastSig: "",
        };
        this.droneMarkerEntries.set(m.id, entry);
      }
      const el = entry.el;

      const accentColor = m.isLocal ? "#facc15" : sanitizeCssColor(m.color);
      const nextClass = `cs-drone-marker${m.isLocal ? " cs-dm-local" : " cs-dm-clickable"}${m.isActiveTurn ? " cs-dm-active" : ""}${m.offscreen ? " cs-dm-offscreen" : ""}${isSpotlightRival ? " cs-dm-spotlight" : ""}`;
      if (entry.lastClass !== nextClass) {
        entry.lastClass = nextClass;
        el.className = nextClass;
      }

      const nextCritterId = m.isLocal ? "" : m.id;
      if (entry.lastCritterId !== nextCritterId) {
        entry.lastCritterId = nextCritterId;
        if (nextCritterId) {
          el.dataset.critterId = nextCritterId;
        } else {
          delete el.dataset.critterId;
        }
      }

      const nextTitle = m.isLocal
        ? ""
        : "Click to face rival / Seeker Homing Lock";
      if (entry.lastTitle !== nextTitle) {
        entry.lastTitle = nextTitle;
        el.title = nextTitle;
      }

      if (entry.lastColor !== accentColor) {
        entry.lastColor = accentColor;
        el.style.setProperty("--dm-color", accentColor);
      }

      const nextTransform = `translate3d(${item.drawX.toFixed(1)}px, ${item.drawY.toFixed(1)}px, 0) translate(-50%, -100%)`;
      if (entry.lastTransform !== nextTransform) {
        entry.lastTransform = nextTransform;
        el.style.transform = nextTransform;
      }

      if (m.offscreen) {
        const deg = Number.isFinite(m.edgeAngleRad)
          ? (m.edgeAngleRad * 180) / Math.PI
          : 0;
        const nextAngle = `${deg.toFixed(1)}deg`;
        if (entry.lastAngle !== nextAngle) {
          entry.lastAngle = nextAngle;
          el.style.setProperty("--dm-angle", nextAngle);
        }
      }

      const hpVal = Math.max(0, Math.ceil(m.hp));
      const sig = `${m.isLocal ? 1 : 0}|${m.isActiveTurn ? 1 : 0}|${m.openingGuarded ? 1 : 0}|${m.offscreen ? 1 : 0}|${isSpotlightRival ? spotlightLabel : ""}|${m.name}|${m.speciesName}|${hpVal}|${m.team ?? ""}|${m.distanceMeters ?? ""}`;
      if (entry.lastSig !== sig) {
        entry.lastSig = sig;
        el.dataset.sig = sig;
        const turnDot = m.isActiveTurn
          ? `<span class="cs-dm-turn-dot" title="Active Turn"></span>`
          : "";
        const guardTag = m.openingGuarded
          ? `<span class="cs-dm-guard" title="Opening Guard: -35% damage &amp; knockback until first turn">GUARD</span>`
          : "";
        const indicator = m.offscreen
          ? `<div class="cs-dm-arrow" aria-hidden="true">➤</div>`
          : `<div class="cs-dm-pin" aria-hidden="true"></div>`;

        if (m.isLocal) {
          el.innerHTML = `
            <div class="cs-dm-pill">
              <span class="cs-dm-star">★ YOU · ${escapeHtml(m.name)}</span>
              ${guardTag}
              ${turnDot}
              <span class="cs-dm-hp">${hpVal} HP</span>
            </div>
            ${indicator}
          `;
        } else {
          const teamTag = m.team
            ? `<span class="cs-dm-team">TEAM ${escapeHtml(m.team)}</span>`
            : "";
          const distTag =
            m.distanceMeters !== null
              ? `<span class="cs-dm-dist">${m.distanceMeters}m</span>`
              : "";
          const pointerTag = isSpotlightRival
            ? `<div class="cs-dm-pointer-tag">${escapeHtml(spotlightLabel)} ▼</div>`
            : "";
          el.innerHTML = `
            ${pointerTag}
            <div class="cs-dm-pill">
              <span class="cs-dm-dot"></span>
              <span class="cs-dm-name">${escapeHtml(m.name)}</span>
              ${teamTag}
              ${guardTag}
              ${turnDot}
              <span class="cs-dm-meta">${hpVal} HP</span>
              ${distTag}
            </div>
            ${indicator}
          `;
        }
      }
    }

    for (const [id, entry] of this.droneMarkerEntries.entries()) {
      if (!seen.has(id)) {
        entry.el.remove();
        this.droneMarkerEntries.delete(id);
      }
    }
  }

  private syncStandingsDom(
    state: MatchState,
    localPlayerId: string | null,
  ): void {
    let sig = `${state.round}/${state.maxRounds}|${state.mode}|${state.activePlayerId ?? ""}|${localPlayerId ?? ""}`;
    for (let i = 0; i < state.critters.length; i++) {
      const c = state.critters[i];
      if (!c) continue;
      sig += `|${c.id}:${c.score}:${c.kills}:${Math.round(c.damageDealt)}:${Math.ceil(c.hp)}/${c.maxHp}:${c.alive ? 1 : 0}:${c.color}`;
    }
    if (sig === this.lastStandingsSig) {
      return;
    }
    this.lastStandingsSig = sig;
    this.standingsTitleEl.textContent = `STANDINGS · R${state.round}/${state.maxRounds}`;

    const sorted = [...state.critters].sort(
      (a, b) =>
        b.kills - a.kills ||
        b.score - a.score ||
        b.damageDealt - a.damageDealt,
    );

    this.standingsBodyEl.innerHTML = sorted
      .map((c) => {
        const isActive = c.id === state.activePlayerId;
        const isLocal = localPlayerId !== null && c.id === localPlayerId;
        const hpPct = c.alive
          ? Math.max(0, Math.min(100, (c.hp / Math.max(1, c.maxHp)) * 100))
          : 0;
        const tier = hpPct > 55 ? "high" : hpPct > 25 ? "mid" : "low";
        const teamChip =
          state.mode === "2v2" && c.team
            ? `<span class="cs-st-team">T${escapeHtml(c.team)}</span>`
            : "";
        return `
          <div class="cs-standings-row ${isActive ? "cs-st-active" : ""} ${isLocal ? "cs-st-local" : ""} ${c.alive ? "" : "cs-st-ko"}">
            <span class="cs-st-pip" style="background:${sanitizeCssColor(c.color)}"></span>
            <div class="cs-st-main">
              <div class="cs-st-name-line">
                <span class="cs-st-name">${escapeHtml(c.name)}</span>
                ${isLocal ? `<span class="cs-st-you">YOU</span>` : ""}
                ${teamChip}
              </div>
              <div class="cs-standings-hp">
                ${
                  c.alive
                    ? `<div class="cs-standings-hp-fill" data-tier="${tier}" style="width:${hpPct.toFixed(0)}%"></div>`
                    : `<span class="cs-st-ko-tag">KO</span>`
                }
              </div>
            </div>
            <span class="cs-st-kills" title="Total KOs this match">${c.kills}K</span>
            <strong class="cs-st-score" title="Match Points">${c.score}</strong>
          </div>
        `;
      })
      .join("");
  }

  private updateMuteIcon(muted: boolean): void {
    if (muted === this.lastMuted) {
      return;
    }
    this.lastMuted = muted;
    this.muteBtnEl.dataset.muted = muted ? "1" : "0";
    this.muteBtnEl.innerHTML = getUiIcon(muted ? "sfx_off" : "sfx_on", 17);
  }

  private updateMusicMuteIcon(muted: boolean): void {
    if (muted === this.lastMusicMuted) {
      return;
    }
    this.lastMusicMuted = muted;
    this.musicMuteBtnEl.dataset.muted = muted ? "1" : "0";
    this.musicMuteBtnEl.innerHTML = getUiIcon(
      muted ? "music_off" : "music_on",
      17,
    );
  }

  private updateNarratorMuteIcon(muted: boolean): void {
    if (muted === this.lastNarratorMuted) {
      return;
    }
    this.lastNarratorMuted = muted;
    this.narratorMuteBtnEl.dataset.muted = muted ? "1" : "0";
    this.narratorMuteBtnEl.innerHTML = getUiIcon(
      muted ? "narrator_off" : "narrator_on",
      17,
    );
  }

  private syncCompassStrip(compass?: HudCompassState): void {
    const rival = compass?.rival ?? null;
    const pod = compass?.evoPod ?? null;
    const hasAny = rival !== null || pod !== null;
    if (!hasAny) {
      if (this.lastCompassSig !== "none") {
        this.lastCompassSig = "none";
        this.compassBarEl.classList.add("cs-hidden");
      }
      return;
    }

    const rivalNorm = rival
      ? Math.max(-1, Math.min(1, rival.bearingRad / (Math.PI * 0.72)))
      : 0;
    const rivalDist = rival ? Math.round(rival.distanceM) : -1;
    const rivalColor = rival
      ? sanitizeCssColor(rival.color ?? "#fb7185", "#fb7185")
      : "";
    const rivalArrow = rival
      ? rival.bearingRad < -0.32
        ? "◂"
        : rival.bearingRad > 0.32
          ? "▸"
          : "▼"
      : "";

    const podNorm = pod
      ? Math.max(-1, Math.min(1, pod.bearingRad / (Math.PI * 0.72)))
      : 0;
    const podDist = pod ? Math.round(pod.distanceM) : -1;
    const podArrow = pod
      ? pod.bearingRad < -0.32
        ? "◂"
        : pod.bearingRad > 0.32
          ? "▸"
          : "◆"
      : "";

    const sig = `${rival ? `${Math.round(rivalNorm * 200)}:${rivalDist}:${rivalArrow}:${rivalColor}` : "x"}|${pod ? `${Math.round(podNorm * 200)}:${podDist}:${podArrow}` : "x"}`;
    if (sig === this.lastCompassSig) {
      return;
    }
    this.lastCompassSig = sig;
    this.compassBarEl.classList.remove("cs-hidden");

    if (rival) {
      this.compassRivalEl.classList.remove("cs-hidden");
      const offsetPx = rivalNorm * COMPASS_STRIP_HALF_TRAVEL_PX;
      this.compassRivalEl.style.transform = `translateX(${offsetPx.toFixed(1)}px) translate(-50%, -50%)`;
      this.compassRivalEl.style.setProperty("--pip-color", rivalColor);
      this.compassRivalEl.textContent = `${rivalArrow} RIVAL ${rivalDist}m`;
    } else {
      this.compassRivalEl.classList.add("cs-hidden");
    }

    if (pod) {
      this.compassPodEl.classList.remove("cs-hidden");
      const offsetPx = podNorm * COMPASS_STRIP_HALF_TRAVEL_PX;
      this.compassPodEl.style.transform = `translateX(${offsetPx.toFixed(1)}px) translate(-50%, -50%)`;
      this.compassPodEl.textContent = `${podArrow} POD ${podDist}m`;
    } else {
      this.compassPodEl.classList.add("cs-hidden");
    }
  }

  private renderLobbyDom(
    profile: PlayerProfile,
    selection: LobbySelectionState,
    onlineLobby: LobbyViewState | null,
  ): void {
    const activeTheme = onlineLobby ? onlineLobby.theme : selection.theme;
    const activeMode = onlineLobby ? onlineLobby.gameMode : selection.gameMode;
    const activeMapScale: MapScaleChoice = onlineLobby
      ? (onlineLobby.mapScale ?? "auto")
      : (selection.mapScale ?? "auto");
    const activeMaxRounds: RoundCountChoice =
      onlineLobby?.maxRounds ?? selection.maxRounds ?? 5;
    const activeBots = onlineLobby ? onlineLobby.botCount : selection.botCount;
    const activeBotDifficulty: BotDifficulty = onlineLobby
      ? (onlineLobby.botDifficulty ?? "tactical")
      : (selection.botDifficulty ?? "tactical");
    const activeIsPublic = onlineLobby
      ? Boolean(onlineLobby.isPublic)
      : Boolean(selection.isPublic);
    const isOnlineRoom =
      onlineLobby !== null &&
      onlineLobby.mode === "online" &&
      onlineLobby.roomCode !== null;
    const isLegacyOnlineRoom =
      isOnlineRoom && onlineLobby.supportsReadyCheck === false;
    const isSpectator = Boolean(onlineLobby?.isSpectator);
    const isHost =
      !isOnlineRoom ||
      (!isSpectator && onlineLobby.hostId === onlineLobby.playerId);

    const validatedLoadout = validateAndBuildStartingLoadout(
      selection.startingLoadout ?? DEFAULT_STARTING_LOADOUT,
      DEFAULT_STARTING_COINS,
    );
    const activeLoadout = validatedLoadout.loadout;
    const remainingStartCoins = validatedLoadout.remainingCoins;

    const canAffordAnything =
      SPECIES_IDS.some(
        (id) =>
          !profile.unlockedSpecies.includes(id) &&
          profile.essence >= SPECIES_CATALOG[id].unlockCost,
      ) ||
      COSMETIC_ACCENT_CATALOG.some(
        (c) =>
          !profile.unlockedCosmetics.includes(c.id) &&
          profile.essence >= c.cost,
      );

    const speciesTilesHtml = SPECIES_IDS.map((id) => {
      const def = SPECIES_CATALOG[id];
      const skillDef = SPECIES_SKILL_CATALOG[def.skillId];
      const meta = SPECIES_BADGE_META[id];
      const unlocked = profile.unlockedSpecies.includes(id);
      const selected = profile.selectedSpecies === id;
      const canAfford = profile.essence >= def.unlockCost;
      return `
        <div
          class="cs-sp-tile ${selected ? "cs-selected" : ""} ${unlocked ? "" : "cs-locked"}"
          data-species-card="${id}"
          role="button"
          tabindex="0"
          aria-pressed="${selected ? "true" : "false"}"
          style="--sp-accent:${meta.accent}"
          title="${escapeHtml(def.name)} (${def.baseHp} HP · Skill: ${escapeHtml(skillDef.name)})"
        >
          <div class="cs-sp-portrait">
            <img src="${getSpeciesPortraitUrl(id)}" alt="${escapeHtml(def.name)}" loading="eager" />
          </div>
          <div class="cs-sp-name">${escapeHtml(meta.shortName)}</div>
          ${
            unlocked
              ? `<span class="cs-sp-chip">${getSpeciesTraitIcon(id, 13)}<span>${escapeHtml(meta.traitLabel)}</span></span>`
              : `<button type="button" class="cs-sp-unlock" data-unlock-species="${id}" ${canAfford ? "" : "disabled"}>${getUiIcon("lock", 11)}<span>${def.unlockCost}</span>${getUiIcon("essence", 11)}</button>`
          }
        </div>
      `;
    }).join("");

    const themePillsHtml = THEME_META.map(
      (t) => `
        <button type="button" class="cs-chip-btn ${activeTheme === t.id ? "cs-active" : ""}" data-theme="${t.id}" ${isHost ? "" : "disabled"}>
          ${escapeHtml(t.shortLabel)}
        </button>
      `,
    ).join("");

    const mapScalePillsHtml = MAP_SCALE_META.map(
      (m) => `
        <button type="button" class="cs-chip-btn ${activeMapScale === m.id ? "cs-active" : ""}" data-map-scale="${m.id}" title="${escapeHtml(m.title)}" ${isHost ? "" : "disabled"}>
          ${escapeHtml(m.label)}
        </button>
      `,
    ).join("");

    const roundCountPillsHtml = ROUND_COUNT_META.map(
      (rc) => `
        <button type="button" class="cs-chip-btn ${activeMaxRounds === rc.id ? "cs-active" : ""}" data-max-rounds="${rc.id}" title="${escapeHtml(isLegacyOnlineRoom ? "Outdated server ignores round count — redeploy server for 3/5/7/10 KO-only rounds" : rc.title)}" ${isHost && !isLegacyOnlineRoom ? "" : "disabled"}>
          ${escapeHtml(rc.label)}
        </button>
      `,
    ).join("");

    const botCounts = isOnlineRoom ? [0, 1, 2, 3] : [1, 2, 3];
    const botPillsHtml = botCounts
      .map(
        (n) => `
        <button type="button" class="cs-chip-btn ${activeBots === n ? "cs-active" : ""}" data-bots="${n}" ${isHost ? "" : "disabled"}>
          ${n}
        </button>
      `,
      )
      .join("");

    const botDiffPillsHtml = BOT_DIFFICULTY_META.map(
      (d) => `
        <button type="button" class="cs-chip-btn ${activeBotDifficulty === d.id ? "cs-active" : ""}" data-bot-difficulty="${d.id}" title="${escapeHtml(d.title)}" ${isHost ? "" : "disabled"}>
          ${escapeHtml(d.label)}
        </button>
      `,
    ).join("");

    const colorSwatchesHtml = PLAYER_COLOR_PALETTE.map(
      (hex) => `
        <button type="button" class="cs-swatch ${profile.selectedColor.toLowerCase() === hex.toLowerCase() ? "cs-selected" : ""}" data-color="${hex}" style="background:${hex}" aria-label="Color ${hex}"></button>
      `,
    ).join("");

    const loadoutBarIconsHtml = activeLoadout
      .map(
        (gid) => `
        <span class="cs-loadout-icon-chip" style="--icon-accent:${GADGET_SLOT_ACCENT[gid]}" title="${escapeHtml(GADGET_CATALOG[gid].name)}">
          ${getGadgetSvgIcon(gid, 20)}
        </span>
      `,
      )
      .join("");

    const loadoutCardsHtml = STANDARD_GADGET_IDS.map((gid) => {
      const def = GADGET_CATALOG[gid];
      const isStarter = gid === "gale_mortar";
      const isSelected = activeLoadout.includes(gid);
      const canAdd =
        !isSelected &&
        activeLoadout.length < MAX_LOADOUT_SLOTS &&
        def.shopCost <= remainingStartCoins;
      const disabled = isStarter || (!isSelected && !canAdd);
      const chargeLabel =
        def.startingCharges === null ? "∞" : `×${def.startingCharges}`;
      const priceLabel = isStarter
        ? "FREE"
        : isSelected
          ? `✓ ${def.shopCost} ${getUiIcon("coin", 12)}`
          : `${def.shopCost} ${getUiIcon("coin", 12)}`;

      return `
        <button
          type="button"
          class="cs-loadout-card ${isSelected ? "cs-selected" : ""} ${isStarter ? "cs-starter" : ""}"
          data-loadout-gadget="${gid}"
          ${disabled ? "disabled" : ""}
        >
          <div class="cs-loadout-card-top">
            <span class="cs-loadout-card-icon" style="--icon-accent:${GADGET_SLOT_ACCENT[gid]}">${getGadgetSvgIcon(gid, 28)}</span>
            <span class="cs-loadout-card-name">${escapeHtml(def.name)}</span>
          </div>
          <div class="cs-loadout-card-desc">${escapeHtml(GADGET_CONCISE_EFFECT[gid])}</div>
          <div class="cs-loadout-card-foot">
            <span class="cs-loadout-charges">${chargeLabel}</span>
            <span class="cs-loadout-price">${priceLabel}</span>
          </div>
        </button>
      `;
    }).join("");

    const loadoutDrawerHtml = this.loadoutOpen
      ? `
        <aside class="cs-loadout-drawer cs-glass">
          <div class="cs-loadout-head">
            <span class="cs-loadout-title">Starting Loadout (${MAX_LOADOUT_SLOTS} Slots)</span>
            <div class="cs-loadout-head-right">
              <span class="cs-coin-badge">${getUiIcon("coin", 13)}<span>${remainingStartCoins} / ${DEFAULT_STARTING_COINS}</span></span>
              <button type="button" class="cs-mini-pill-btn" data-action="reset-loadout">Reset</button>
              <button type="button" class="cs-close-btn" data-action="close-loadout" aria-label="Close Loadout Customizer">×</button>
            </div>
          </div>
          <div class="cs-shop-sub">Unspent Siege Coins carry straight into Round 1! Click equipped abilities to refund.</div>
          <div class="cs-loadout-grid">${loadoutCardsHtml}</div>
        </aside>
      `
      : "";

    const localLobbyPlayer = isOnlineRoom
      ? onlineLobby.players.find((p) => p.id === onlineLobby.playerId)
      : undefined;
    const supportsReadyCheck = onlineLobby?.supportsReadyCheck !== false;
    const localReady = Boolean(localLobbyPlayer?.ready);
    const connectedHumans = isOnlineRoom
      ? onlineLobby.players.filter((p) => !p.isBot && p.connected)
      : [];
    const unreadyHumans = supportsReadyCheck
      ? connectedHumans.filter((p) => !p.ready)
      : [];
    const readyHumanCount = connectedHumans.length - unreadyHumans.length;
    const allHumansReady =
      connectedHumans.length > 0 && unreadyHumans.length === 0;
    const canLaunchOnline =
      isOnlineRoom &&
      onlineLobby.connected &&
      onlineLobby.players.length >= 2 &&
      (!supportsReadyCheck || allHumansReady);
    const waitingOnLabels = unreadyHumans.map((p) =>
      p.id === onlineLobby?.playerId ? "You" : p.name,
    );
    const warmupDefaultText =
      this.warmupStatus.state === "ready"
        ? "Online server ready"
        : this.warmupStatus.state === "waking"
          ? "Waking online server..."
          : this.warmupStatus.state === "mismatch"
            ? "Server outdated — redeploy required"
            : "Online server unreachable";
    const warmupPillHtml =
      this.warmupStatus.state !== "idle"
        ? `<div class="cs-warmup-pill" data-ref="warmup-pill" data-state="${this.warmupStatus.state}"><span class="cs-warmup-dot" aria-hidden="true"></span><span data-ref="warmup-text">${escapeHtml(this.warmupStatus.detail || warmupDefaultText)}</span></div>`
        : "";
    const roomAlertPillHtml =
      this.warmupStatus.state === "mismatch" ||
      this.warmupStatus.state === "offline"
        ? warmupPillHtml
        : "";
    const multiplayerErrorHtml = this.multiplayerError
      ? `<div class="cs-mp-error" data-ref="mp-error" role="alert">${escapeHtml(this.multiplayerError)}</div>`
      : "";

    const publicRoomsListHtml =
      this.publicRooms.length > 0
        ? this.publicRooms
            .slice(0, 6)
            .map((r) => {
              const canJoin = !r.started && r.humanCount < r.maxPlayers;
              return `
                <div class="cs-room-browser-row">
                  <div class="cs-rb-info">
                    <span class="cs-rb-code">${escapeHtml(r.roomCode)}</span>
                    <span class="cs-rb-host">${escapeHtml(r.hostName)}</span>
                    <span class="cs-rb-meta">${r.mode.toUpperCase()} · ${r.humanCount}/${r.maxPlayers} · ${r.started ? "LIVE" : "OPEN"}</span>
                  </div>
                  <div class="cs-rb-actions">
                    ${canJoin ? `<button type="button" class="cs-mini-pill-btn" data-browser-join="${escapeHtml(r.roomCode)}">Join</button>` : ""}
                    <button type="button" class="cs-mini-pill-btn" data-browser-watch="${escapeHtml(r.roomCode)}" title="Watch Live as Spectator">Watch</button>
                  </div>
                </div>
              `;
            })
            .join("")
        : this.publicRoomsError
          ? `<div class="cs-rb-empty cs-rb-error" data-ref="rb-error" role="alert">${escapeHtml(this.publicRoomsError)}</div>`
          : `<div class="cs-rb-empty">No open public lobbies yet. Use Quick Play or create a Public room!</div>`;

    const onlineSpectatorCount = onlineLobby?.spectatorCount ?? 0;
    const spectatorChipHtml =
      onlineSpectatorCount > 0
        ? `<span class="cs-spec-count-chip" title="${onlineSpectatorCount} Live Spectator${onlineSpectatorCount === 1 ? "" : "s"}">${onlineSpectatorCount} Watching</span>`
        : "";

    const multiplayerDrawerHtml = isOnlineRoom
      ? `
        <div class="cs-mp-drawer">
          ${roomAlertPillHtml}
          ${multiplayerErrorHtml}
          <div class="cs-room-top">
            <span class="cs-room-code">${escapeHtml(onlineLobby.roomCode ?? "")}</span>
            <div class="cs-room-actions">
              ${spectatorChipHtml}
              ${
                isHost && supportsReadyCheck
                  ? `<button type="button" class="cs-mini-pill-btn ${activeIsPublic ? "cs-vis-public" : ""}" data-action="toggle-visibility" title="Toggle Public Room Browser Visibility">${activeIsPublic ? "Public" : "Private"}</button>`
                  : `<span class="cs-team-chip">${activeIsPublic ? "PUBLIC" : "PRIVATE"}</span>`
              }
              <button type="button" class="cs-mini-pill-btn" data-action="copy-invite" title="Copy Invite Link">Invite</button>
              <button type="button" class="cs-mini-pill-btn cs-danger-pill" data-action="leave-room">Leave</button>
            </div>
          </div>
          ${isSpectator ? `<div class="cs-wait-note">Watching as live Spectator (read-only)</div>` : ""}
          <div class="cs-roster">
            ${onlineLobby.players
              .map(
                (p) => `
              <div class="cs-roster-row">
                <img class="cs-roster-avatar" src="${getSpeciesPortraitUrl(p.species)}" alt="${escapeHtml(SPECIES_CATALOG[p.species].name)}" style="border-color:${sanitizeCssColor(p.color)}" />
                <span class="cs-roster-name">${escapeHtml(p.name)}${p.id === onlineLobby.hostId ? ` ${getUiIcon("essence", 11)}` : ""}</span>
                <span class="cs-roster-species">${escapeHtml(SPECIES_BADGE_META[p.species].shortName)}</span>
                ${activeMode === "2v2" ? `<span class="cs-team-chip">T${p.team === 0 ? "A" : "B"}</span>` : ""}
                ${
                  p.isBot
                    ? `<span class="cs-ready-chip cs-ready-bot">BOT</span>`
                    : supportsReadyCheck
                      ? `<span class="cs-ready-chip ${p.ready ? "cs-ready-yes" : ""}">${p.ready ? "READY" : "WAIT"}</span>`
                      : ""
                }
                ${
                  isHost &&
                  supportsReadyCheck &&
                  !p.isBot &&
                  p.id !== onlineLobby.hostId
                    ? `<button type="button" class="cs-host-act-btn" data-transfer-host="${escapeHtml(p.id)}" title="Promote to Host">★</button>
                       <button type="button" class="cs-host-act-btn cs-danger-pill" data-kick-player="${escapeHtml(p.id)}" title="Kick Player">✕</button>`
                    : ""
                }
              </div>
            `,
              )
              .join("")}
          </div>
          <div class="cs-room-bottom-actions">
            ${
              !isSpectator && supportsReadyCheck
                ? `<button type="button" class="cs-btn cs-btn-secondary ${localReady ? "cs-btn-open" : ""}" data-action="toggle-ready" ${onlineLobby.connected ? "" : "disabled"}>${localReady ? "✓ Ready" : "Ready Up"}</button>`
                : ""
            }
            ${
              isHost
                ? `<button type="button" class="cs-btn cs-btn-primary cs-btn-full" data-action="start-online" ${canLaunchOnline ? "" : "disabled"}>${
                    onlineLobby.players.length < 2
                      ? `Need 2+ Players (${onlineLobby.players.length})`
                      : supportsReadyCheck && !allHumansReady
                        ? `Waiting on Ready (${readyHumanCount}/${connectedHumans.length})`
                        : `Launch Match (${onlineLobby.players.length})`
                  }</button>${
                    supportsReadyCheck && waitingOnLabels.length > 0
                      ? `<div class="cs-wait-note" data-ref="ready-wait-note">Waiting on: ${escapeHtml(waitingOnLabels.join(", "))}</div>`
                      : !supportsReadyCheck
                        ? `<div class="cs-wait-note" data-ref="ready-wait-note">Legacy server — redeploy for KO-only rounds, flat 150 HP &amp; Ready Up (host can launch directly; Play vs Bots uses latest rules).</div>`
                        : ""
                  }`
                : !isSpectator
                  ? `<div class="cs-wait-note" data-ref="ready-wait-note">${
                      !supportsReadyCheck
                        ? "Legacy server — redeploy for KO-only rounds &amp; flat 150 HP (waiting for host to launch...)."
                        : waitingOnLabels.length > 0
                          ? `Waiting on: ${escapeHtml(waitingOnLabels.join(", "))}`
                          : "All ready — waiting for host to launch..."
                    }</div>`
                  : ""
            }
          </div>
        </div>
      `
      : this.multiplayerOpen
        ? `
        <div class="cs-mp-drawer">
          ${warmupPillHtml}
          ${multiplayerErrorHtml}
          <button type="button" class="cs-btn cs-btn-primary cs-btn-full" data-action="quick-play">Quick Play Matchmaking</button>
          <div class="cs-mp-create-row">
            <button type="button" class="cs-btn cs-btn-secondary cs-btn-full" data-action="create-room">Create Room</button>
            <button type="button" class="cs-mini-pill-btn ${activeIsPublic ? "cs-vis-public" : ""}" data-action="toggle-visibility" title="List room in Public Open Lobbies">${activeIsPublic ? "Public" : "Private"}</button>
          </div>
          <div class="cs-join-row cs-join-row-3">
            <input type="text" maxlength="4" class="cs-input cs-code-input" data-ref="join-code" placeholder="CODE" value="${escapeHtml(selection.joinCodeInput)}" />
            <button type="button" class="cs-btn cs-btn-secondary" data-action="join-room">Join</button>
            <button type="button" class="cs-btn cs-btn-secondary" data-action="spectate-room" title="Watch room as live Spectator">Watch</button>
          </div>
          <div class="cs-room-browser">
            <div class="cs-rb-head">
              <span>Open Lobbies (${this.publicRooms.length})</span>
              <button type="button" class="cs-mini-pill-btn" data-action="refresh-rooms">Refresh</button>
            </div>
            <div class="cs-rb-list">${publicRoomsListHtml}</div>
          </div>
        </div>
      `
        : "";

    const unlockableSpeciesHtml = SPECIES_IDS.filter(
      (id) => !SPECIES_CATALOG[id].starter,
    )
      .map((id) => {
        const def = SPECIES_CATALOG[id];
        const meta = SPECIES_BADGE_META[id];
        const unlocked = profile.unlockedSpecies.includes(id);
        const selected = profile.selectedSpecies === id;
        const canAfford = profile.essence >= def.unlockCost;
        return `
          <div class="cs-shop-item ${selected ? "cs-selected" : ""}" data-species-card="${id}" role="button" tabindex="0" aria-pressed="${selected ? "true" : "false"}" title="${escapeHtml(def.description)}">
            <img class="cs-roster-avatar" src="${getSpeciesPortraitUrl(id)}" alt="${escapeHtml(def.name)}" style="border-color:${meta.accent}" />
            <div class="cs-shop-info">
              <strong>${escapeHtml(def.name)}</strong>
              <span class="cs-shop-trait-line">${def.baseHp} HP · ${getSpeciesTraitIcon(id, 12)} ${escapeHtml(meta.traitLabel)}</span>
            </div>
            ${
              unlocked
                ? `<span class="cs-shop-tag">${selected ? "Selected" : "Select"}</span>`
                : `<button type="button" class="cs-sp-unlock" data-unlock-species="${id}" ${canAfford ? "" : "disabled"}><span>${def.unlockCost}</span>${getUiIcon("essence", 11)}</button>`
            }
          </div>
        `;
      })
      .join("");

    const cosmeticCardsHtml = COSMETIC_ACCENT_CATALOG.map((cosmetic) => {
      const unlocked = profile.unlockedCosmetics.includes(cosmetic.id);
      const equipped =
        profile.selectedColor.toLowerCase() === cosmetic.hex.toLowerCase();
      const canAfford = profile.essence >= cosmetic.cost;
      const safeHex = sanitizeCssColor(cosmetic.hex);
      return `
        <div class="cs-shop-item ${equipped ? "cs-selected" : ""}" data-cosmetic-card="${cosmetic.id}" role="button" tabindex="0" aria-pressed="${equipped ? "true" : "false"}" title="${escapeHtml(cosmetic.description)}">
          <span class="cs-cosmetic-swatch" style="background:${safeHex};box-shadow:0 0 12px ${safeHex}88"></span>
          <div class="cs-shop-info">
            <strong>${escapeHtml(cosmetic.name)}</strong>
            <span>${escapeHtml(cosmetic.description)}</span>
          </div>
          ${
            unlocked
              ? `<span class="cs-shop-tag">${equipped ? "Equipped" : "Equip"}</span>`
              : `<button type="button" class="cs-sp-unlock" data-unlock-cosmetic="${cosmetic.id}" ${canAfford ? "" : "disabled"}><span>${cosmetic.cost}</span>${getUiIcon("essence", 11)}</button>`
          }
        </div>
      `;
    }).join("");

    const shopDrawerHtml = this.shopOpen
      ? `
        <aside class="cs-shop-drawer cs-glass">
          <div class="cs-shop-head">
            <span class="cs-shop-head-title">${getUiIcon("essence", 16)}<span>Essence Shop</span></span>
            <button type="button" class="cs-close-btn" data-action="close-shop" aria-label="Close Shop">×</button>
          </div>
          <div class="cs-shop-sub">Unlockable Critters</div>
          <div class="cs-shop-list">${unlockableSpeciesHtml}</div>
          <div class="cs-shop-sub">Cosmetic Aura Accents</div>
          <div class="cs-shop-list">${cosmeticCardsHtml}</div>
        </aside>
      `
      : "";

    const todayKey = new Date().toISOString().slice(0, 10);
    const dailyMemoKey = `${todayKey}|${profile.displayName}`;
    if (!this.cachedDailyPuzzle || this.cachedDailyPuzzleKey !== dailyMemoKey) {
      this.cachedDailyPuzzleKey = dailyMemoKey;
      this.cachedDailyPuzzle = buildDailySiegePuzzle(todayKey, profile.displayName);
    }
    const dailyPuzzle = this.cachedDailyPuzzle;
    const dailyThemeMeta = THEME_META.find((t) => t.id === dailyPuzzle.theme);
    const dailySpeciesMeta = SPECIES_BADGE_META[dailyPuzzle.playerSpecies];
    const backupSectionHtml = `
      <div class="cs-backup-card">
        <div class="cs-backup-note">Export a signed <strong>CS1.*</strong> save token to back up or move your Siege Essence and unlocks across browsers.</div>
        <div class="cs-backup-row">
          <input type="text" class="cs-input cs-backup-input" data-ref="profile-export-code" readonly value="${escapeHtml(this.exportedCodePreview)}" placeholder="Click Copy Code to generate CS1.* token" aria-label="Exported Profile Backup Code" />
          <button type="button" class="cs-btn cs-btn-secondary" data-action="export-profile-code">Copy Code</button>
        </div>
        <div class="cs-backup-row">
          <input type="text" class="cs-input cs-backup-input" data-ref="profile-import-code" placeholder="Paste CS1.* backup code..." aria-label="Import Profile Backup Code" />
          <button type="button" class="cs-btn cs-btn-primary" data-action="import-profile-code">Restore</button>
        </div>
      </div>
    `;
    const backupDrawerHtml = this.backupOpen
      ? `
        <aside class="cs-shop-drawer cs-glass">
          <div class="cs-shop-head">
            <span class="cs-shop-head-title">${getUiIcon("shield", 16)}<span>Profile Backup &amp; Transfer</span></span>
            <button type="button" class="cs-close-btn" data-action="close-backup" aria-label="Close Profile Backup">×</button>
          </div>
          ${backupSectionHtml}
        </aside>
      `
      : "";

    const activeSpecDef = SPECIES_CATALOG[profile.selectedSpecies];
    const activeSkillDef = SPECIES_SKILL_CATALOG[activeSpecDef.skillId];
    const activeSpecMeta = SPECIES_BADGE_META[profile.selectedSpecies];
    const activeThemeMeta = THEME_META.find((t) => t.id === activeTheme) ?? THEME_META[0];
    const activeRoundsMeta =
      ROUND_COUNT_META.find((c) => c.id === activeMaxRounds) ?? ROUND_COUNT_META[1];
    const activeDiffMeta =
      BOT_DIFFICULTY_META.find((d) => d.id === activeBotDifficulty) ??
      BOT_DIFFICULTY_META[1];
    const showRulesBody = this.rulesExpanded || isOnlineRoom;
    const modeLabel = (activeMode ?? "ffa").toUpperCase();
    const rulesSummary = `${activeThemeMeta?.shortLabel ?? "Emerald"} · ${activeRoundsMeta?.label ?? "5 Rds"} · ${modeLabel} · ${activeBots ?? 3} ${activeDiffMeta?.label ?? "Tactical"}`;

    const hpBarPct = Math.round(Math.min(100, Math.max(25, (activeSpecDef.baseHp / 150) * 100)));
    const spdBarPct = Math.round(Math.min(100, Math.max(25, (activeSpecDef.moveSpeed / 5.0) * 100)));
    const jmpBarPct = Math.round(Math.min(100, Math.max(25, (activeSpecDef.jumpImpulse / 12.2) * 100)));

    // Preserve active text input focus & selection across background lobby re-renders
    let savedInputState: {
      ref: string;
      value: string;
      start: number | null;
      end: number | null;
    } | null = null;
    if (typeof document !== "undefined") {
      const activeEl = document.activeElement as HTMLInputElement | null;
      if (
        activeEl &&
        typeof activeEl.tagName === "string" &&
        activeEl.tagName.toUpperCase() === "INPUT" &&
        activeEl.dataset?.ref &&
        this.lobbyLayer.contains?.(activeEl)
      ) {
        savedInputState = {
          ref: activeEl.dataset.ref,
          value: activeEl.value,
          start: activeEl.selectionStart ?? null,
          end: activeEl.selectionEnd ?? null,
        };
      }
    }

    const playerRank = getPlayerRank(profile.xp ?? 0);
    const rankProgressPct = Math.round(playerRank.progress * 100);

    this.lobbyLayer.innerHTML = `
      <div class="cs-dock-wrap">
        <div class="cs-left-dock cs-glass">
          <header class="cs-dock-head">
            <div class="cs-brand">
              <div class="cs-brand-mark" aria-hidden="true">
                <svg viewBox="0 0 32 32" width="26" height="26">
                  <circle cx="16" cy="16" r="15" fill="rgba(14,165,233,0.22)" stroke="#4df4ff" stroke-width="1.6"/>
                  <path d="M6 20c4-7 16-7 20 0-3 5-17 5-20 0z" fill="#34d399"/>
                  <path d="M9 22c3 4 11 4 14 0-2.5 6-11.5 6-14 0z" fill="#d97742"/>
                  <circle cx="16" cy="12" r="4.2" fill="#4df4ff"/>
                </svg>
              </div>
              <h1 class="cs-title">${escapeHtml(GAME_TITLE)}</h1>
            </div>
            <div class="cs-head-badges">
              <div class="cs-rank-pill" title="Rank ${playerRank.level}: ${escapeHtml(playerRank.title)} (${playerRank.xp} XP)">
                <span>Lv.${playerRank.level}</span>
                <div class="cs-rank-xp-track"><div class="cs-rank-xp-fill" style="width:${rankProgressPct}%"></div></div>
              </div>
              <div class="cs-essence-pill" title="Siege Essence">
                ${getUiIcon("essence", 15)}<strong>${profile.essence}</strong>
              </div>
            </div>
          </header>

          <div class="cs-primary-actions">
            ${
              isOnlineRoom
                ? ""
                : `
              <button type="button" class="cs-btn cs-btn-primary cs-play-cta" data-action="play-sandbox" data-start="true">
                <svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M6 4l11 6-11 6z"/></svg>
                <span>Play Now</span>
              </button>
              <button type="button" class="cs-btn cs-btn-secondary ${this.multiplayerOpen ? "cs-btn-open" : ""}" data-action="toggle-mp">
                Multiplayer
              </button>
            `
            }
          </div>
          ${
            isOnlineRoom
              ? ""
              : `
            <button type="button" class="cs-daily-puzzle-btn" data-action="play-daily-puzzle" title="Play today's seeded 1-Round challenge (${escapeHtml(dailyPuzzle.dateKey)})">
              <span class="cs-daily-left">
                <span class="cs-daily-tag">★ Daily Siege · ${escapeHtml(dailyPuzzle.dateKey)}</span>
                <span class="cs-daily-title">${escapeHtml(dailyPuzzle.title)}</span>
              </span>
              <span class="cs-daily-meta">${escapeHtml(dailySpeciesMeta.shortName)} · ${escapeHtml(dailyThemeMeta?.shortLabel ?? "Spire")}</span>
            </button>
          `
          }

          ${multiplayerDrawerHtml}

          <div class="cs-species-grid">${speciesTilesHtml}</div>

          <div class="cs-settings-compact">
            <button
              type="button"
              class="cs-rules-summary-btn"
              data-action="toggle-rules"
              aria-expanded="${showRulesBody ? "true" : "false"}"
              title="Expand or collapse Island, Rounds, Mode, Bots &amp; Tutorial rules"
            >
              <span class="cs-rules-summary-text">${escapeHtml(rulesSummary)}</span>
              <span class="cs-rules-summary-chevron">Rules ${showRulesBody ? "▴" : "▾"}</span>
            </button>
            <div class="cs-rules-body ${showRulesBody ? "" : "cs-hidden"}">
              <div class="cs-setting-line">
                <span class="cs-set-label">Island</span>
                <div class="cs-chip-group">${themePillsHtml}</div>
              </div>
              <div class="cs-setting-line">
                <span class="cs-set-label">Map</span>
                <div class="cs-chip-group">${mapScalePillsHtml}</div>
              </div>
              <div class="cs-setting-line">
                <span class="cs-set-label">Rounds</span>
                <div class="cs-chip-group">${roundCountPillsHtml}</div>
              </div>
              <div class="cs-setting-line cs-setting-split">
                <div class="cs-chip-group">
                  <button type="button" class="cs-chip-btn ${activeMode === "ffa" ? "cs-active" : ""}" data-mode="ffa" ${isHost ? "" : "disabled"}>FFA</button>
                  <button type="button" class="cs-chip-btn ${activeMode === "2v2" ? "cs-active" : ""}" data-mode="2v2" ${isHost ? "" : "disabled"}>2v2</button>
                </div>
                <div class="cs-chip-group">
                  <span class="cs-set-label">Bots</span>
                  ${botPillsHtml}
                </div>
              </div>
              <div class="cs-setting-line">
                <span class="cs-set-label">AI Skill</span>
                <div class="cs-chip-group">${botDiffPillsHtml}</div>
              </div>
              <div class="cs-setting-line">
                <span class="cs-set-label">Tutorial</span>
                <div class="cs-chip-group">
                  <button type="button" class="cs-chip-btn ${selection.tutorialEnabled !== false ? "cs-active" : ""}" data-tutorial-toggle="on" aria-pressed="${selection.tutorialEnabled !== false ? "true" : "false"}">On</button>
                  <button type="button" class="cs-chip-btn ${selection.tutorialEnabled === false ? "cs-active" : ""}" data-tutorial-toggle="off" aria-pressed="${selection.tutorialEnabled === false ? "true" : "false"}">Off</button>
                </div>
              </div>
            </div>
          </div>

          <div class="cs-loadout-bar">
            <div class="cs-loadout-bar-top">
              <div class="cs-loadout-icons">
                ${loadoutBarIconsHtml}
                <span class="cs-loadout-count">${activeLoadout.length}/${MAX_LOADOUT_SLOTS}</span>
              </div>
              <span class="cs-loadout-coins">${getUiIcon("coin", 13)}<span>${remainingStartCoins} left</span></span>
            </div>
            <button type="button" class="cs-loadout-toggle ${this.loadoutOpen ? "cs-active" : ""}" data-action="toggle-loadout">
              ${getUiIcon("armory", 15)}<span>Customize Abilities (${STANDARD_GADGET_IDS.length} Arsenal)</span>
            </button>
          </div>

          <footer class="cs-dock-footer">
            <div class="cs-id-row">
              <input type="text" maxlength="18" class="cs-input cs-name-input" data-ref="player-name" value="${escapeHtml(profile.displayName)}" placeholder="Name" aria-label="Player Name" />
              <div class="cs-swatches">${colorSwatchesHtml}</div>
            </div>
            <div class="cs-footer-actions">
              <button type="button" class="cs-shop-toggle cs-settings-lobby-btn" data-action="open-settings" title="Graphics, Audio, Controls &amp; Accessibility Settings" aria-label="Open Settings">
                ${getUiIcon("settings", 14)}<span>Settings</span>
              </button>
              <button type="button" class="cs-shop-toggle cs-backup-toggle ${this.backupOpen ? "cs-active" : ""}" data-action="toggle-backup" title="Export or Restore Profile Save Code">
                <span>Backup</span>
              </button>
              <button type="button" class="cs-shop-toggle ${this.shopOpen ? "cs-active" : ""}" data-action="toggle-shop">
                ${getUiIcon("essence", 14)}<span>Shop</span>${canAffordAnything ? `<span class="cs-notif-dot"></span>` : ""}
              </button>
            </div>
          </footer>
        </div>

        ${loadoutDrawerHtml}
        ${shopDrawerHtml}
        ${backupDrawerHtml}
      </div>

      <div class="cs-hero-stage-badge cs-glass" style="--sp-accent:${activeSpecMeta.accent}">
        <div class="cs-hero-stage-top">
          <img class="cs-hero-stage-avatar" src="${getSpeciesPortraitUrl(profile.selectedSpecies)}" alt="${escapeHtml(activeSpecDef.name)}" />
          <div class="cs-hero-stage-head-copy">
            <span class="cs-hero-stage-role">${escapeHtml(activeSpecMeta.roleLabel)}</span>
            <span class="cs-hero-stage-name">${escapeHtml(activeSpecDef.name)}</span>
            <span class="cs-hero-stage-chip">${getSpeciesSkillSvgIcon(activeSpecDef.skillId, 13)} ${escapeHtml(activeSkillDef.name)}</span>
          </div>
        </div>
        <div class="cs-hero-stage-desc">${escapeHtml(activeSpecDef.description)}</div>
        <div class="cs-hero-stats">
          <div class="cs-hero-stat">
            <div class="cs-hero-stat-head"><span>HP</span><strong>${activeSpecDef.baseHp}</strong></div>
            <div class="cs-hero-stat-track"><div class="cs-hero-stat-fill" style="width:${hpBarPct}%"></div></div>
          </div>
          <div class="cs-hero-stat">
            <div class="cs-hero-stat-head"><span>SPD</span><strong>${activeSpecDef.moveSpeed.toFixed(1)}</strong></div>
            <div class="cs-hero-stat-track"><div class="cs-hero-stat-fill" style="width:${spdBarPct}%"></div></div>
          </div>
          <div class="cs-hero-stat">
            <div class="cs-hero-stat-head"><span>JMP</span><strong>${activeSpecDef.jumpImpulse.toFixed(1)}</strong></div>
            <div class="cs-hero-stat-track"><div class="cs-hero-stat-fill" style="width:${jmpBarPct}%"></div></div>
          </div>
        </div>
        <div class="cs-hero-stage-foot">
          <span>${escapeHtml(activeThemeMeta?.label ?? "Emerald Spire")}</span>
          <span>${modeLabel} · ${escapeHtml(activeRoundsMeta?.label ?? "5 Rds")}</span>
        </div>
      </div>
    `;

    if (savedInputState) {
      const restored = this.lobbyLayer.querySelector<HTMLInputElement>(
        `[data-ref="${savedInputState.ref}"]`,
      );
      if (restored) {
        if (savedInputState.ref !== "profile-export-code") {
          restored.value = savedInputState.value;
        }
        if (typeof restored.focus === "function") {
          restored.focus();
        }
        if (
          typeof restored.setSelectionRange === "function" &&
          savedInputState.start !== null &&
          savedInputState.end !== null
        ) {
          try {
            restored.setSelectionRange(savedInputState.start, savedInputState.end);
          } catch {
            // Safe fallback
          }
        }
      }
    }

    this.bindLobbyEvents(profile, selection, onlineLobby, activeLoadout, remainingStartCoins);
  }

  private bindLobbyEvents(
    profile: PlayerProfile,
    selection: LobbySelectionState,
    onlineLobby: LobbyViewState | null,
    activeLoadout: readonly GadgetId[],
    remainingStartCoins: number,
  ): void {
    const toggleRulesBtn = this.lobbyLayer.querySelector(
      '[data-action="toggle-rules"]',
    );
    toggleRulesBtn?.addEventListener("click", () => {
      this.callbacks.onUiTabSwitch?.();
      this.rulesExpanded = !this.rulesExpanded;
      this.lastLobbySig = "";
      this.showLobby(profile, selection, onlineLobby);
    });

    if (this.callbacks.onUiHover) {
      const hoverCb = this.callbacks.onUiHover;
      this.lobbyLayer
        .querySelectorAll(".cs-btn, .cs-sp-tile, .cs-daily-puzzle-btn, .cs-loadout-toggle, .cs-shop-toggle")
        .forEach((el) => {
          el.addEventListener("pointerenter", () => hoverCb());
        });
    }

    const nameInput = this.lobbyLayer.querySelector(
      '[data-ref="player-name"]',
    ) as HTMLInputElement | null;
    if (nameInput) {
      nameInput.addEventListener("change", () => {
        this.callbacks.onNameChange(nameInput.value);
      });
    }

    const codeInput = this.lobbyLayer.querySelector(
      '[data-ref="join-code"]',
    ) as HTMLInputElement | null;
    if (codeInput) {
      codeInput.addEventListener("input", () => {
        codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z]/g, "");
        selection.joinCodeInput = codeInput.value;
      });
    }

    this.lobbyLayer
      .querySelectorAll<HTMLButtonElement>("[data-color]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const hex = btn.dataset.color;
          if (hex) this.callbacks.onColorChange(hex);
        });
      });

    this.lobbyLayer
      .querySelectorAll<HTMLButtonElement>("[data-theme]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const theme = btn.dataset.theme as ThemeId | undefined;
          if (theme) this.callbacks.onThemeChange(theme);
        });
      });

    this.lobbyLayer
      .querySelectorAll<HTMLButtonElement>("[data-map-scale]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const mapScale = btn.dataset.mapScale as MapScaleChoice | undefined;
          if (mapScale) this.callbacks.onMapScaleChange?.(mapScale);
        });
      });

    this.lobbyLayer
      .querySelectorAll<HTMLButtonElement>("[data-max-rounds]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const parsed = Number(btn.dataset.maxRounds);
          if (
            parsed === 3 ||
            parsed === 5 ||
            parsed === 7 ||
            parsed === 10
          ) {
            this.callbacks.onMaxRoundsChange?.(parsed);
          }
        });
      });

    this.lobbyLayer
      .querySelectorAll<HTMLButtonElement>("[data-mode]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const mode = btn.dataset.mode as GameMode | undefined;
          if (mode) this.callbacks.onGameModeChange(mode);
        });
      });

    this.lobbyLayer
      .querySelectorAll<HTMLButtonElement>("[data-bots]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const count = Number(btn.dataset.bots);
          if (Number.isInteger(count)) this.callbacks.onBotCountChange(count);
        });
      });

    this.lobbyLayer
      .querySelectorAll<HTMLButtonElement>("[data-bot-difficulty]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const diff = btn.dataset.botDifficulty as BotDifficulty | undefined;
          if (diff) this.callbacks.onBotDifficultyChange?.(diff);
        });
      });

    this.lobbyLayer
      .querySelectorAll<HTMLButtonElement>("[data-unlock-species]")
      .forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const sp = btn.dataset.unlockSpecies as SpeciesId | undefined;
          if (sp) this.callbacks.onUnlockSpecies(sp);
        });
      });

    this.lobbyLayer
      .querySelectorAll<HTMLDivElement>("[data-species-card]")
      .forEach((card) => {
        const activate = (): void => {
          const sp = card.dataset.speciesCard as SpeciesId | undefined;
          if (sp && profile.unlockedSpecies.includes(sp)) {
            this.callbacks.onSelectSpecies(sp);
          }
        };
        card.addEventListener("click", activate);
        card.addEventListener("keydown", (e) => {
          if (e.target !== card) {
            return;
          }
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            activate();
          }
        });
      });

    this.lobbyLayer
      .querySelectorAll<HTMLButtonElement>("[data-unlock-cosmetic]")
      .forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const cid = btn.dataset.unlockCosmetic;
          if (cid) this.callbacks.onUnlockCosmetic?.(cid);
        });
      });

    this.lobbyLayer
      .querySelectorAll<HTMLDivElement>("[data-cosmetic-card]")
      .forEach((card) => {
        const activate = (): void => {
          const cid = card.dataset.cosmeticCard;
          if (!cid || !profile.unlockedCosmetics.includes(cid)) {
            return;
          }
          const def = COSMETIC_ACCENT_CATALOG.find((c) => c.id === cid);
          if (def) {
            this.callbacks.onColorChange(def.hex);
          }
        };
        card.addEventListener("click", activate);
        card.addEventListener("keydown", (e) => {
          if (e.target !== card) {
            return;
          }
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            activate();
          }
        });
      });

    this.lobbyLayer
      .querySelectorAll<HTMLButtonElement>("[data-loadout-gadget]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const gid = btn.dataset.loadoutGadget as GadgetId | undefined;
          if (!gid || gid === "gale_mortar") {
            return;
          }
          if (activeLoadout.includes(gid)) {
            const nextLoadout = activeLoadout.filter((id) => id !== gid);
            this.callbacks.onStartingLoadoutChange?.(nextLoadout);
          } else {
            const def = GADGET_CATALOG[gid];
            if (
              activeLoadout.length < MAX_LOADOUT_SLOTS &&
              def.shopCost <= remainingStartCoins
            ) {
              const nextLoadout = [...activeLoadout, gid];
              this.callbacks.onStartingLoadoutChange?.(nextLoadout);
            }
          }
        });
      });

    this.lobbyLayer
      .querySelectorAll<HTMLButtonElement>("[data-tutorial-toggle]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const next = btn.dataset.tutorialToggle === "on";
          this.callbacks.onSetTutorialEnabled?.(next);
        });
      });

    const toggleLoadoutBtn = this.lobbyLayer.querySelector(
      '[data-action="toggle-loadout"]',
    );
    toggleLoadoutBtn?.addEventListener("click", () => {
      this.loadoutOpen = !this.loadoutOpen;
      if (this.loadoutOpen) {
        this.shopOpen = false;
        this.backupOpen = false;
      }
      this.lastLobbySig = "";
      this.showLobby(profile, selection, onlineLobby);
    });

    const closeLoadoutBtn = this.lobbyLayer.querySelector(
      '[data-action="close-loadout"]',
    );
    closeLoadoutBtn?.addEventListener("click", () => {
      this.loadoutOpen = false;
      this.lastLobbySig = "";
      this.showLobby(profile, selection, onlineLobby);
    });

    const resetLoadoutBtn = this.lobbyLayer.querySelector(
      '[data-action="reset-loadout"]',
    );
    resetLoadoutBtn?.addEventListener("click", () => {
      this.callbacks.onStartingLoadoutChange?.([...DEFAULT_STARTING_LOADOUT]);
    });

    const toggleMpBtn = this.lobbyLayer.querySelector('[data-action="toggle-mp"]');
    toggleMpBtn?.addEventListener("click", () => {
      this.autoOpenedInviteDrawer = true;
      this.multiplayerOpen = !this.multiplayerOpen;
      if (this.multiplayerOpen) {
        this.callbacks.onRefreshPublicRooms?.();
      } else {
        this.multiplayerError = null;
      }
      this.lastLobbySig = "";
      this.showLobby(profile, selection, onlineLobby);
    });

    const toggleShopBtn = this.lobbyLayer.querySelector(
      '[data-action="toggle-shop"]',
    );
    toggleShopBtn?.addEventListener("click", () => {
      this.shopOpen = !this.shopOpen;
      if (this.shopOpen) {
        this.loadoutOpen = false;
        this.backupOpen = false;
      }
      this.lastLobbySig = "";
      this.showLobby(profile, selection, onlineLobby);
    });

    const closeShopBtn = this.lobbyLayer.querySelector('[data-action="close-shop"]');
    closeShopBtn?.addEventListener("click", () => {
      this.shopOpen = false;
      this.lastLobbySig = "";
      this.showLobby(profile, selection, onlineLobby);
    });

    const openSettingsBtn = this.lobbyLayer.querySelector('[data-action="open-settings"]');
    openSettingsBtn?.addEventListener("click", () => {
      this.callbacks.onOpenSettings?.();
    });

    const toggleBackupBtn = this.lobbyLayer.querySelector('[data-action="toggle-backup"]');
    toggleBackupBtn?.addEventListener("click", () => {
      this.backupOpen = !this.backupOpen;
      if (this.backupOpen) {
        this.shopOpen = false;
        this.loadoutOpen = false;
        if (this.callbacks.onExportProfileCode) {
          this.exportedCodePreview = this.callbacks.onExportProfileCode();
        }
      }
      this.lastLobbySig = "";
      this.showLobby(profile, selection, onlineLobby);
    });

    const closeBackupBtn = this.lobbyLayer.querySelector('[data-action="close-backup"]');
    closeBackupBtn?.addEventListener("click", () => {
      this.backupOpen = false;
      this.lastLobbySig = "";
      this.showLobby(profile, selection, onlineLobby);
    });

    const exportProfileBtn = this.lobbyLayer.querySelector('[data-action="export-profile-code"]');
    exportProfileBtn?.addEventListener("click", () => {
      const code = this.callbacks.onExportProfileCode?.() ?? "";
      if (!code) {
        return;
      }
      this.exportedCodePreview = code;
      const outInput = this.lobbyLayer.querySelector<HTMLInputElement>('[data-ref="profile-export-code"]');
      if (outInput) {
        outInput.value = code;
        outInput.focus();
        outInput.select();
      }
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(code).catch(() => {});
      }
      this.showToast("Backup code copied to clipboard!", "success");
    });

    const importProfileBtn = this.lobbyLayer.querySelector('[data-action="import-profile-code"]');
    importProfileBtn?.addEventListener("click", () => {
      const inEl = this.lobbyLayer.querySelector<HTMLInputElement>('[data-ref="profile-import-code"]');
      const rawCode = inEl?.value.trim() ?? "";
      if (!rawCode) {
        this.showToast("Paste a CS1.* backup code first.", "error");
        return;
      }
      this.exportedCodePreview = "";
      this.callbacks.onImportProfileCode?.(rawCode);
      if (this.callbacks.onExportProfileCode) {
        this.exportedCodePreview = this.callbacks.onExportProfileCode();
        const outInput = this.lobbyLayer.querySelector<HTMLInputElement>(
          '[data-ref="profile-export-code"]',
        );
        if (outInput) {
          outInput.value = this.exportedCodePreview;
        }
      }
    });

    const dailyBtn = this.lobbyLayer.querySelector('[data-action="play-daily-puzzle"]');
    dailyBtn?.addEventListener("click", () => this.callbacks.onPlayDailyPuzzle?.());

    const playBtn = this.lobbyLayer.querySelector('[data-action="play-sandbox"]');
    playBtn?.addEventListener("click", () => this.callbacks.onPlaySandbox());

    const quickPlayBtn = this.lobbyLayer.querySelector('[data-action="quick-play"]');
    quickPlayBtn?.addEventListener("click", () => this.callbacks.onQuickPlay?.());

    const createBtn = this.lobbyLayer.querySelector('[data-action="create-room"]');
    createBtn?.addEventListener("click", () => this.callbacks.onCreateRoom());

    const visBtn = this.lobbyLayer.querySelector('[data-action="toggle-visibility"]');
    visBtn?.addEventListener("click", () => {
      const cur = onlineLobby ? Boolean(onlineLobby.isPublic) : Boolean(selection.isPublic);
      this.callbacks.onPublicVisibilityChange?.(!cur);
    });

    const joinBtn = this.lobbyLayer.querySelector('[data-action="join-room"]');
    joinBtn?.addEventListener("click", () => {
      const code = codeInput?.value ?? selection.joinCodeInput;
      this.callbacks.onJoinRoom(code);
    });

    const spectateBtn = this.lobbyLayer.querySelector('[data-action="spectate-room"]');
    spectateBtn?.addEventListener("click", () => {
      const code = codeInput?.value ?? selection.joinCodeInput;
      this.callbacks.onSpectateRoom?.(code);
    });

    const refreshRoomsBtn = this.lobbyLayer.querySelector('[data-action="refresh-rooms"]');
    refreshRoomsBtn?.addEventListener("click", () => {
      this.callbacks.onRefreshPublicRooms?.();
    });

    this.lobbyLayer
      .querySelectorAll<HTMLButtonElement>("[data-browser-join]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const code = btn.dataset.browserJoin;
          if (code) this.callbacks.onJoinRoom(code);
        });
      });

    this.lobbyLayer
      .querySelectorAll<HTMLButtonElement>("[data-browser-watch]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const code = btn.dataset.browserWatch;
          if (code) this.callbacks.onSpectateRoom?.(code);
        });
      });

    const readyBtn = this.lobbyLayer.querySelector('[data-action="toggle-ready"]');
    readyBtn?.addEventListener("click", () => {
      const me = onlineLobby?.players.find((p) => p.id === onlineLobby.playerId);
      this.callbacks.onSetReady?.(!me?.ready);
    });

    this.lobbyLayer
      .querySelectorAll<HTMLButtonElement>("[data-kick-player]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const pid = btn.dataset.kickPlayer;
          if (pid) this.callbacks.onKickPlayer?.(pid);
        });
      });

    this.lobbyLayer
      .querySelectorAll<HTMLButtonElement>("[data-transfer-host]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const pid = btn.dataset.transferHost;
          if (pid) this.callbacks.onTransferHost?.(pid);
        });
      });

    const startOnlineBtn = this.lobbyLayer.querySelector(
      '[data-action="start-online"]',
    );
    startOnlineBtn?.addEventListener("click", () =>
      this.callbacks.onStartOnlineMatch(),
    );

    const leaveBtn = this.lobbyLayer.querySelector('[data-action="leave-room"]');
    leaveBtn?.addEventListener("click", () => this.callbacks.onLeaveRoom());

    const copyBtn = this.lobbyLayer.querySelector('[data-action="copy-invite"]');
    copyBtn?.addEventListener("click", () => this.callbacks.onCopyInviteLink());
  }

  private syncHardpointsDom(critter: CritterState): void {
    const sig = `${critter.equipped.back ?? ""}|${critter.equipped.legs ?? ""}|${critter.equipped.offense ?? ""}|${critter.equipped.crest ?? ""}|${critter.apex ?? ""}`;
    if (sig === this.lastHardpointSig) {
      return;
    }
    this.lastHardpointSig = sig;

    this.blHardpointsEl.innerHTML = HARDPOINT_SLOTS.map((slot) => {
      const mutId = critter.equipped[slot];
      const mutDef =
        mutId && Object.prototype.hasOwnProperty.call(MUTATION_CATALOG, mutId)
          ? MUTATION_CATALOG[mutId]
          : null;
      const tip = mutDef
        ? `${SLOT_LABELS[slot]}: ${mutDef.name}`
        : mutId
          ? `${SLOT_LABELS[slot]}: ${String(mutId).replace(/_/g, " ")}`
          : `${SLOT_LABELS[slot]} hardpoint`;
      return `
        <div class="cs-hp-icon-slot cs-glass ${mutId ? "cs-hp-filled" : ""}" title="${escapeHtml(tip)}">
          ${mutId ? (mutDef ? getMutationSvgIcon(mutId, 20) : getUiIcon("essence", 18)) : getSlotSvgIcon(slot, 17)}
        </div>
      `;
    }).join("");

    if (critter.apex) {
      const apexDef = Object.prototype.hasOwnProperty.call(
        APEX_CATALOG,
        critter.apex,
      )
        ? APEX_CATALOG[critter.apex]
        : undefined;
      const apexName =
        apexDef?.name ?? String(critter.apex).replace(/_/g, " ");
      this.blApexEl.innerHTML = `${getUiIcon("essence", 13)}<span>${escapeHtml(apexName.toUpperCase())}</span>`;
      this.blApexEl.classList.remove("cs-hidden");
    } else {
      this.blApexEl.classList.add("cs-hidden");
    }
  }

  private syncSpeciesSkillDom(
    critter: CritterState,
    canFireNow: boolean,
  ): void {
    const skillId =
      critter.speciesSkillId ?? SPECIES_CATALOG[critter.species].skillId;
    const skillDef = SPECIES_SKILL_CATALOG[skillId];
    const used = (critter.speciesSkillCharges ?? 0) <= 0;
    const ready = !used && canFireNow && critter.alive;
    const keyLabel = formatKeyCodeLabel(this.keybinds.speciesSkill);
    const sig = `${skillId}|${used ? 1 : 0}|${ready ? 1 : 0}|${keyLabel}|${critter.alive ? 1 : 0}`;
    if (sig === this.lastSpeciesSkillSig) {
      return;
    }
    this.lastSpeciesSkillSig = sig;
    this.speciesSkillBtnEl.classList.remove("cs-hidden");
    this.speciesSkillBtnEl.classList.toggle("cs-skill-used", used);
    this.speciesSkillBtnEl.classList.toggle("cs-skill-ready", ready);
    this.speciesSkillBtnEl.disabled = !ready;
    this.speciesSkillBtnEl.style.setProperty(
      "--slot-accent",
      SPECIES_BADGE_META[critter.species].accent,
    );
    this.speciesSkillBtnEl.dataset.speciesSkill = skillId;
    this.speciesSkillBtnEl.title = `${skillDef.name} (${keyLabel}) — ${skillDef.description}${used ? " [USED THIS ROUND]" : " [1×/round]"}`;
    this.speciesSkillBtnEl.setAttribute(
      "aria-label",
      `${skillDef.name} (${used ? "Used" : "Ready"}, ${keyLabel})`,
    );
    this.speciesSkillKbdEl.textContent = keyLabel;
    this.speciesSkillBadgeEl.textContent = used ? "USED" : "1×";
    this.speciesSkillIconEl.innerHTML = getSpeciesSkillSvgIcon(skillId, 28);
    this.speciesSkillLabelEl.textContent = skillDef.name;
  }

  private syncHotbarDom(
    critter: CritterState,
    selectedGadget: GadgetId,
    dronePingActive: boolean,
  ): void {
    const regularLoadout: GadgetId[] = (
      critter.loadout.length > 0 ? critter.loadout : (["gale_mortar"] as GadgetId[])
    ).filter(
      (gid) =>
        Object.prototype.hasOwnProperty.call(GADGET_CATALOG, gid) &&
        !GADGET_CATALOG[gid]?.isOverdrive,
    );
    const ownedLoadout: GadgetId[] =
      regularLoadout.length > 0 ? regularLoadout : ["gale_mortar"];

    const overdriveId: OverdriveGadgetId | null =
      critter.overdriveGadget &&
      Object.prototype.hasOwnProperty.call(
        GADGET_CATALOG,
        critter.overdriveGadget,
      )
        ? critter.overdriveGadget
        : null;
    const overdriveCharges = overdriveId
      ? (critter.gadgetCharges[overdriveId] ?? 0)
      : 0;
    const hasOverdrive =
      overdriveId !== null &&
      typeof overdriveCharges === "number" &&
      overdriveCharges > 0;

    const armoryKey = formatKeyCodeLabel(this.keybinds.openArmory);
    const slotKeys = [
      formatKeyCodeLabel(this.keybinds.slot1),
      formatKeyCodeLabel(this.keybinds.slot2),
      formatKeyCodeLabel(this.keybinds.slot3),
      formatKeyCodeLabel(this.keybinds.slot4),
      formatKeyCodeLabel(this.keybinds.slot5),
      formatKeyCodeLabel(this.keybinds.slot6),
      formatKeyCodeLabel(this.keybinds.slot7),
    ] as const;
    let sig = `${selectedGadget}|${dronePingActive ? 1 : 0}|${armoryKey}|${slotKeys.join(",")}|od:${overdriveId ?? ""}:${overdriveCharges}`;
    for (let i = 0; i < ownedLoadout.length; i++) {
      const gid = ownedLoadout[i];
      if (!gid) continue;
      const ch = critter.gadgetCharges[gid];
      sig += `|${gid}:${ch === null ? "i" : ch}`;
    }
    if (sig === this.lastHotbarSig) {
      return;
    }
    this.lastHotbarSig = sig;

    const equippedHtml = ownedLoadout
      .map((gid, idx) => {
        const def = GADGET_CATALOG[gid];
        const charges = critter.gadgetCharges[gid];
        const depleted = charges !== null && charges <= 0;
        const selected = gid === selectedGadget;
        const homingLocked = Boolean(def.requiresDronePing) && dronePingActive;
        const badgeText = charges === null ? "∞" : String(charges);
        const keyLabel = slotKeys[idx] ?? String(idx + 1);
        return `
          <button
            type="button"
            class="cs-dock-slot ${selected ? "cs-slot-active" : ""} ${depleted ? "cs-slot-empty" : ""}"
            style="--slot-accent:${GADGET_SLOT_ACCENT[gid]}"
            data-gadget="${gid}"
            data-tooltip="${escapeHtml(GADGET_SHORT_TOOLTIP[gid])}"
            aria-label="${escapeHtml(def.name)}"
            ${depleted ? "disabled" : ""}
          >
            <span class="cs-slot-key">${escapeHtml(keyLabel)}</span>
            <span class="cs-slot-charges ${homingLocked ? "cs-slot-ping" : ""}">${badgeText}</span>
            <span class="cs-slot-svg">${getGadgetSvgIcon(gid, 30)}</span>
            <span class="cs-slot-label">${escapeHtml(GADGET_SHORT_LABEL[gid])}</span>
          </button>
        `;
      })
      .join("");

    const openSlotCount = Math.max(0, MAX_LOADOUT_SLOTS - ownedLoadout.length);
    const openSlotsHtml = Array.from({ length: openSlotCount }, () => `
      <button
        type="button"
        class="cs-dock-slot cs-slot-open"
        data-open-armory="1"
        data-tooltip="Empty Ability Slot — Open Armory [${escapeHtml(armoryKey)}]"
        aria-label="Open Armory"
      >
        <span class="cs-slot-open-plus">+</span>
        <span class="cs-slot-open-key">[${escapeHtml(armoryKey)}]</span>
      </button>
    `).join("");

    const overdriveSlotHtml = hasOverdrive && overdriveId
      ? `
        <button
          type="button"
          class="cs-dock-slot cs-slot-overdrive ${overdriveId === selectedGadget ? "cs-slot-active" : ""}"
          style="--slot-accent:${GADGET_SLOT_ACCENT[overdriveId]}"
          data-gadget="${overdriveId}"
          data-tooltip="OVERDRIVE · ${escapeHtml(GADGET_SHORT_TOOLTIP[overdriveId])}"
          aria-label="OVERDRIVE: ${escapeHtml(GADGET_CATALOG[overdriveId].name)}"
        >
          <span class="cs-slot-key cs-slot-key-od">${escapeHtml(slotKeys[6])}</span>
          <span class="cs-slot-charges cs-slot-charges-od">${overdriveCharges}×</span>
          <span class="cs-slot-svg">${getGadgetSvgIcon(overdriveId, 30)}</span>
          <span class="cs-slot-label cs-slot-label-od">${escapeHtml(GADGET_SHORT_LABEL[overdriveId])}</span>
        </button>
      `
      : "";

    this.hotbarListEl.innerHTML = `${equippedHtml}${openSlotsHtml}${overdriveSlotHtml}`;

    this.hotbarListEl
      .querySelectorAll<HTMLButtonElement>("[data-gadget]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          if (typeof btn.blur === "function") {
            btn.blur();
          }
          const gid = btn.dataset.gadget as GadgetId | undefined;
          if (gid) {
            this.callbacks.onSelectGadget(gid);
          }
        });
      });

    this.hotbarListEl
      .querySelectorAll<HTMLButtonElement>("[data-open-armory]")
      .forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          if (typeof btn.blur === "function") {
            btn.blur();
          }
          this.setArmoryOpen(true);
        });
      });

    if (this.activeSpotlightTarget === "weapon_slots") {
      const label = this.activeSpotlightLabel;
      this.activeSpotlightTarget = "none";
      this.applyTutorialSpotlight("weapon_slots", label);
    }
  }

  /** Immediately sync Armory modal & coin readout on authoritative state updates without waiting for the next rAF frame. */
  public refreshArmoryAndCoinsImmediate(
    state: MatchState,
    localPlayerId: string | null,
  ): void {
    const localCritter =
      state.critters.find((c) => c.id === localPlayerId) ??
      state.critters[0] ??
      null;
    const coinCount = localCritter ? Math.floor(localCritter.coins) : 0;
    if (coinCount !== this.lastArmoryBtnCoins) {
      this.lastArmoryBtnCoins = coinCount;
      this.armoryBtnCoinsEl.textContent = String(coinCount);
    }
    if (this.armoryOpen) {
      this.syncArmoryModal(state, localCritter);
    }
    if (localCritter && !this.speciesSkillBtnEl.classList.contains("cs-hidden")) {
      const canUseSkill =
        localPlayerId !== null &&
        state.activePlayerId === localPlayerId &&
        localCritter.alive &&
        state.phase === "ACTIVE";
      this.syncSpeciesSkillDom(localCritter, canUseSkill);
    }
  }

  private syncArmoryModal(
    state: MatchState,
    localCritter: CritterState | null,
  ): void {
    if (!this.armoryOpen || !localCritter) {
      if (!this.armoryModal.classList.contains("cs-hidden")) {
        this.armoryModal.classList.add("cs-hidden");
        this.syncModalFocusAndInert();
      }
      this.lastArmorySig = "";
      return;
    }

    const purchasingDisabled =
      state.phase === "FINAL_FLOOD" || state.phase === "MATCH_OVER";
    const coins = Math.floor(localCritter.coins);
    const ownedCount = localCritter.loadout.length;
    const mendBrewPurchased = localCritter.mendBrewPurchasedThisRound ?? 0;
    const armoryKey = formatKeyCodeLabel(this.keybinds.openArmory);

    if (
      this.pendingSwapTarget !== null &&
      (localCritter.loadout.includes(this.pendingSwapTarget) ||
        ownedCount < MAX_LOADOUT_SLOTS)
    ) {
      this.pendingSwapTarget = null;
    }

    let sig = `${state.phase}|${coins}|${mendBrewPurchased}|${armoryKey}|${this.pendingSwapTarget ?? ""}`;
    for (let i = 0; i < localCritter.loadout.length; i++) {
      const g = localCritter.loadout[i];
      if (!g) continue;
      sig += `,${g}`;
    }
    for (let i = 0; i < STANDARD_GADGET_IDS.length; i++) {
      const g = STANDARD_GADGET_IDS[i];
      if (!g) continue;
      const ch = localCritter.gadgetCharges[g];
      sig += `|${ch === null ? "i" : ch}`;
    }
    if (sig === this.lastArmorySig) {
      return;
    }
    this.lastArmorySig = sig;
    this.armoryModal.classList.remove("cs-hidden");

    const swapTarget = this.pendingSwapTarget;
    const swapTargetDef = swapTarget !== null ? GADGET_CATALOG[swapTarget] : undefined;
    const swapBarHtml =
      swapTarget !== null && swapTargetDef
        ? (() => {
            const targetDef = swapTargetDef;
            const swappable = localCritter.loadout.filter(
              (id) =>
                id !== "gale_mortar" &&
                Object.prototype.hasOwnProperty.call(GADGET_CATALOG, id),
            );
            const buttonsHtml = swappable
              .map((oldId) => {
                const oldDef = GADGET_CATALOG[oldId];
                const refund = Math.floor(oldDef.shopCost * 0.5);
                const netCost = targetDef.shopCost - refund;
                const canAffordSwap = !purchasingDisabled && coins >= netCost;
                const coinSvg = getUiIcon("coin", 12);
                const netLabel =
                  netCost > 0
                    ? `Net ${netCost} ${coinSvg}`
                    : netCost === 0
                      ? "FREE SWAP"
                      : `+${Math.abs(netCost)} ${coinSvg} back`;
                return `
                  <button
                    type="button"
                    class="cs-swap-btn"
                    data-confirm-swap="${oldId}"
                    ${canAffordSwap ? "" : "disabled"}
                  >
                    Replace ${escapeHtml(oldDef.name)} (+${refund} ${coinSvg} → ${netLabel})
                  </button>
                `;
              })
              .join("");

            return `
              <div class="cs-swap-bar">
                <div class="cs-swap-head">
                  <span>⇄ Trade-In Swap (50% Refund) — Equip ${escapeHtml(targetDef.name)} (${targetDef.shopCost} ${getUiIcon("coin", 13)})</span>
                  <button type="button" class="cs-mini-pill-btn" data-action="cancel-swap">Cancel</button>
                </div>
                <div class="cs-swap-options">${buttonsHtml}</div>
              </div>
            `;
          })()
        : "";

    const cardsHtml = STANDARD_GADGET_IDS.map((gid) => {
      const def = GADGET_CATALOG[gid];
      const owned = localCritter.loadout.includes(gid);
      const curCharges = localCritter.gadgetCharges[gid];
      const isMendBrew = gid === "mend_brew";
      const mendBrewMaxed =
        isMendBrew && mendBrewPurchased >= MAX_MEND_BREW_PER_ROUND;
      const chargeMeta = isMendBrew
        ? `${mendBrewPurchased}/${MAX_MEND_BREW_PER_ROUND} Purchased This Round`
        : def.startingCharges === null
          ? "Unlimited · ∞"
          : `×${def.startingCharges} charges / rd`;

      let footerHtml = "";
      if (owned) {
        if (def.startingCharges === null || def.refillCost <= 0) {
          footerHtml = `<span class="cs-armory-badge">EQUIPPED · ∞</span>`;
        } else if (isMendBrew) {
          const canBuyPotion =
            !purchasingDisabled && !mendBrewMaxed && coins >= def.refillCost;
          footerHtml = `
            <span class="cs-armory-badge">In Bag: ${curCharges ?? 0} · ${mendBrewPurchased}/${MAX_MEND_BREW_PER_ROUND} rd</span>
            <button
              type="button"
              class="cs-armory-action"
              data-armory-buy="${gid}"
              ${canBuyPotion ? "" : "disabled"}
            >
              ${
                mendBrewMaxed
                  ? `Max ${MAX_MEND_BREW_PER_ROUND}/${MAX_MEND_BREW_PER_ROUND} This Round`
                  : `Buy +1 Potion (${def.refillCost} ${getUiIcon("coin", 12)})`
              }
            </button>
          `;
        } else {
          const canRefill = !purchasingDisabled && coins >= def.refillCost;
          footerHtml = `
            <span class="cs-armory-badge">Owned (${curCharges ?? 0} left)</span>
            <button
              type="button"
              class="cs-armory-action"
              data-armory-buy="${gid}"
              ${canRefill ? "" : "disabled"}
            >
              Refill +${def.startingCharges} (${def.refillCost} ${getUiIcon("coin", 12)})
            </button>
          `;
        }
      } else if (ownedCount < MAX_LOADOUT_SLOTS) {
        const canBuy =
          !purchasingDisabled && !mendBrewMaxed && coins >= def.shopCost;
        footerHtml = `
          <button
            type="button"
            class="cs-armory-action"
            data-armory-buy="${gid}"
            ${canBuy ? "" : "disabled"}
          >
            ${
              mendBrewMaxed
                ? `Max ${MAX_MEND_BREW_PER_ROUND}/${MAX_MEND_BREW_PER_ROUND} This Round`
                : `Buy (${def.shopCost} ${getUiIcon("coin", 12)})`
            }
          </button>
        `;
      } else {
        footerHtml = `
          <button
            type="button"
            class="cs-armory-action"
            data-armory-swap="${gid}"
            ${purchasingDisabled || mendBrewMaxed ? "disabled" : ""}
          >
            ${
              mendBrewMaxed
                ? `Max ${MAX_MEND_BREW_PER_ROUND}/${MAX_MEND_BREW_PER_ROUND} This Round`
                : `Swap In (${def.shopCost} ${getUiIcon("coin", 12)})`
            }
          </button>
        `;
      }

      return `
        <div class="cs-armory-card ${owned ? "cs-owned" : ""}">
          <div class="cs-armory-card-head">
            <span class="cs-armory-card-icon" style="--icon-accent:${GADGET_SLOT_ACCENT[gid]}">${getGadgetSvgIcon(gid, 28)}</span>
            <div class="cs-armory-card-titles">
              <strong>${escapeHtml(def.name)}</strong>
              <span>${chargeMeta}</span>
            </div>
          </div>
          <div class="cs-armory-card-desc">${escapeHtml(def.description)}</div>
          <div class="cs-armory-card-foot">${footerHtml}</div>
        </div>
      `;
    }).join("");

    this.armoryModal.innerHTML = `
      <div class="cs-modal-card cs-glass cs-armory-modal">
        <div class="cs-armory-head">
          <div class="cs-armory-head-left">
            <div class="cs-kicker">ARMORY · SIEGE COINS</div>
            <h2>Tactical Arsenal</h2>
          </div>
          <div class="cs-armory-meta">
            <span class="cs-coin-badge">${getUiIcon("coin", 14)}<span>${coins}</span></span>
            <span class="cs-armory-slots">${ownedCount}/${MAX_LOADOUT_SLOTS} Slots</span>
            <span class="cs-armory-hint">Press <kbd>${escapeHtml(armoryKey)}</kbd> or <kbd>ESC</kbd> to close</span>
            <button type="button" class="cs-close-btn" data-action="close-armory" aria-label="Close Armory">×</button>
          </div>
        </div>
        ${swapBarHtml}
        <div class="cs-armory-grid">${cardsHtml}</div>
      </div>
    `;

    this.armoryModal
      .querySelector('[data-action="close-armory"]')
      ?.addEventListener("click", () => this.setArmoryOpen(false));

    this.armoryModal
      .querySelector('[data-action="cancel-swap"]')
      ?.addEventListener("click", () => {
        this.pendingSwapTarget = null;
        this.lastArmorySig = "";
        this.syncArmoryModal(state, localCritter);
      });

    this.armoryModal
      .querySelectorAll<HTMLButtonElement>("[data-armory-buy]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const gid = btn.dataset.armoryBuy as GadgetId | undefined;
          if (gid) {
            this.callbacks.onBuyAbility?.(gid);
          }
        });
      });

    this.armoryModal
      .querySelectorAll<HTMLButtonElement>("[data-armory-swap]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const gid = btn.dataset.armorySwap as GadgetId | undefined;
          if (gid) {
            this.pendingSwapTarget = gid;
            this.lastArmorySig = "";
            this.syncArmoryModal(state, localCritter);
          }
        });
      });

    this.armoryModal
      .querySelectorAll<HTMLButtonElement>("[data-confirm-swap]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const oldId = btn.dataset.confirmSwap as GadgetId | undefined;
          const target = this.pendingSwapTarget;
          if (oldId && target) {
            this.pendingSwapTarget = null;
            this.callbacks.onBuyAbility?.(target, oldId);
          }
        });
      });

    this.syncModalFocusAndInert();
  }

  private syncDraftModal(
    state: MatchState,
    localPlayerId: string | null,
  ): void {
    const inDraftPhase =
      state.phase === "ROUND_DRAFT" || state.phase === "DRAFT_IF_READY";
    if (!inDraftPhase || !localPlayerId) {
      if (!this.draftModal.classList.contains("cs-hidden")) {
        this.draftModal.classList.add("cs-hidden");
        this.syncModalFocusAndInert();
      }
      this.lastDraftSig = "";
      return;
    }

    const localCritter = state.critters.find((c) => c.id === localPlayerId);
    const localCoins = localCritter ? Math.floor(localCritter.coins) : 0;

    const myDraft: PendingDraftState | undefined = state.pendingDrafts.find(
      (d) => d.playerId === localPlayerId,
    );

    if (!myDraft) {
      const waitSig = `WAIT:${state.phase}:${state.pendingDrafts.length}:${localCoins}`;
      if (waitSig !== this.lastDraftSig) {
        this.lastDraftSig = waitSig;
        this.draftModal.classList.remove("cs-hidden");
        this.draftModal.innerHTML = `
          <div class="cs-modal-card cs-glass cs-modal-sm">
            <div class="cs-kicker">EVOLUTION</div>
            <h2>Waiting for rivals...</h2>
            ${
              state.phase === "ROUND_DRAFT"
                ? `<div class="cs-draft-footer"><button type="button" class="cs-btn cs-btn-secondary cs-draft-armory-btn" data-action="open-draft-armory">${getUiIcon("coin", 15)}<span>Spend Siege Coins in Armory (${localCoins})</span></button></div>`
                : ""
            }
          </div>
        `;
        this.draftModal
          .querySelector('[data-action="open-draft-armory"]')
          ?.addEventListener("click", () => this.setArmoryOpen(true));
        this.syncModalFocusAndInert();
      }
      return;
    }

    let sig = `${state.phase}|${localCoins}|${myDraft.playerId}|${myDraft.rerollsRemaining}|${myDraft.requiresSlotSwap ? 1 : 0}`;
    for (let i = 0; i < myDraft.cards.length; i++) {
      const card = myDraft.cards[i];
      if (!card) continue;
      sig += `|${card.mutationId}:${card.slot}:${card.replacesMutationId ?? ""}`;
    }
    if (sig === this.lastDraftSig) {
      return;
    }
    this.lastDraftSig = sig;
    this.draftModal.classList.remove("cs-hidden");

    const cardsHtml = myDraft.cards
      .map((card, idx) => {
        const def = Object.prototype.hasOwnProperty.call(
          MUTATION_CATALOG,
          card.mutationId,
        )
          ? MUTATION_CATALOG[card.mutationId]
          : undefined;
        const chips = Object.prototype.hasOwnProperty.call(
          MUTATION_STAT_CHIPS,
          card.mutationId,
        )
          ? MUTATION_STAT_CHIPS[card.mutationId]
          : (["Evolution", "Mutation"] as const);
        const replacesDef =
          card.replacesMutationId &&
          Object.prototype.hasOwnProperty.call(
            MUTATION_CATALOG,
            card.replacesMutationId,
          )
            ? MUTATION_CATALOG[card.replacesMutationId]
            : null;
        const cardName = def?.name ?? String(card.mutationId).replace(/_/g, " ");
        const slotLabel = SLOT_LABELS[card.slot] ?? String(card.slot).toUpperCase();
        const iconHtml = def
          ? getMutationSvgIcon(card.mutationId, 26)
          : getUiIcon("essence", 24);
        return `
          <button type="button" class="cs-draft-card" data-pick-mut="${escapeHtml(String(card.mutationId))}" data-pick-slot="${escapeHtml(String(card.slot))}">
            <div class="cs-draft-top">
              <span class="cs-draft-icon">${iconHtml}</span>
              <span class="cs-draft-top-right">
                <span class="cs-draft-slot">${escapeHtml(slotLabel)}</span>
                <span class="cs-draft-key" aria-hidden="true">${idx + 1}</span>
              </span>
            </div>
            <h3>${escapeHtml(cardName)}</h3>
            <div class="cs-stat-chips">
              <span class="cs-stat-chip">${escapeHtml(chips[0])}</span>
              <span class="cs-stat-chip cs-stat-chip-alt">${escapeHtml(chips[1])}</span>
            </div>
            ${
              replacesDef
                ? `<div class="cs-swap-warning">⇄ Replaces ${escapeHtml(replacesDef.name)}</div>`
                : `<div class="cs-new-slot">+ Equip to ${escapeHtml(slotLabel)}</div>`
            }
          </button>
        `;
      })
      .join("");

    const showArmoryBtn = state.phase === "ROUND_DRAFT";
    const footerParts: string[] = [];
    if (myDraft.rerollsRemaining > 0) {
      footerParts.push(
        `<button type="button" class="cs-btn cs-btn-secondary" data-action="reroll-draft">↻ Reroll (${myDraft.rerollsRemaining}) <kbd>R</kbd></button>`,
      );
    }
    if (showArmoryBtn) {
      footerParts.push(
        `<button type="button" class="cs-btn cs-btn-secondary cs-draft-armory-btn" data-action="open-draft-armory">${getUiIcon("coin", 15)}<span>Spend Siege Coins in Armory (${localCoins})</span></button>`,
      );
    }
    const draftHintHtml =
      myDraft.cards.length > 0
        ? `<div class="cs-draft-hint">Press <kbd>1</kbd>–<kbd>${myDraft.cards.length}</kbd> to pick${myDraft.rerollsRemaining > 0 ? " · <kbd>R</kbd> Reroll" : ""}</div>`
        : "";

    this.draftModal.innerHTML = `
      <div class="cs-modal-card cs-glass">
        <div class="cs-kicker">${state.phase === "ROUND_DRAFT" ? "ROUND INTERMISSION · EVOLUTION & ARMORY" : "EVO POD"}</div>
        <h2>Pick 1 Mutation</h2>
        <div class="cs-draft-grid">${cardsHtml}</div>
        ${
          footerParts.length > 0
            ? `<div class="cs-draft-footer">${footerParts.join("")}</div>`
            : ""
        }
        ${draftHintHtml}
      </div>
    `;

    this.draftModal
      .querySelectorAll<HTMLButtonElement>("[data-pick-mut]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const mutId = btn.dataset.pickMut as MutationId | undefined;
          const slot = btn.dataset.pickSlot as HardpointSlot | undefined;
          if (mutId) {
            this.callbacks.onPickMutation(
              mutId,
              myDraft.requiresSlotSwap ? slot : undefined,
            );
          }
        });
      });

    const rerollBtn = this.draftModal.querySelector('[data-action="reroll-draft"]');
    rerollBtn?.addEventListener("click", () => this.callbacks.onRerollDraft());

    const armoryBtn = this.draftModal.querySelector(
      '[data-action="open-draft-armory"]',
    );
    armoryBtn?.addEventListener("click", () => this.setArmoryOpen(true));
    this.syncModalFocusAndInert();
  }

  private syncMatchOverModal(
    state: MatchState,
    localPlayerId: string | null,
    breakdown: MatchEssenceBreakdown | null,
    hasReplay = false,
    canRematchOnlineHost = false,
  ): void {
    if (state.phase !== "MATCH_OVER") {
      if (!this.matchOverModal.classList.contains("cs-hidden")) {
        this.matchOverModal.classList.add("cs-hidden");
        this.syncModalFocusAndInert();
      }
      this.lastMatchOverSig = "";
      return;
    }

    let sig = `${state.winnerId ?? ""}|${state.winnerTeam ?? ""}|${state.matchEndReason ?? ""}|${hasReplay ? 1 : 0}|${canRematchOnlineHost ? 1 : 0}|${breakdown ? `${breakdown.totalEarned}:${breakdown.newBalance}:${breakdown.rankAfter?.level ?? 0}:${breakdown.newlyUnlockedAchievements?.length ?? 0}` : ""}`;
    for (let i = 0; i < state.critters.length; i++) {
      const c = state.critters[i];
      if (!c) continue;
      sig += `|${c.id}:${c.score}:${c.kills}:${Math.round(c.damageDealt)}:${c.podsCollected}:${c.alive ? 1 : 0}:${Math.ceil(c.hp)}`;
    }
    if (sig === this.lastMatchOverSig) {
      return;
    }
    this.lastMatchOverSig = sig;
    this.matchOverModal.classList.remove("cs-hidden");

    const isFloodDraw = state.matchEndReason === "flood_draw";
    const isFloodKo = state.matchEndReason === "flood_ko";
    const localCritter = state.critters.find((c) => c.id === localPlayerId);
    const localWon =
      !isFloodDraw &&
      localCritter !== undefined &&
      ((state.mode === "2v2" &&
        state.winnerTeam !== null &&
        localCritter.team === state.winnerTeam) ||
        (state.mode === "ffa" && state.winnerId === localCritter.id));

    const winnerCritter = state.critters.find((c) => c.id === state.winnerId);
    const kicker = isFloodDraw
      ? `ROUND ${state.maxRounds} CATACLYSM`
      : isFloodKo
        ? "ISLAND ENGULFED · MOST KOs WIN"
        : `SIEGE COMPLETE · ${state.maxRounds} ROUNDS`;
    const headline = isFloodDraw
      ? "ISLAND ENGULFED — NO WINNER!"
      : localWon
        ? "VICTORY!"
        : state.mode === "2v2" && state.winnerTeam
          ? `TEAM ${state.winnerTeam} WINS!`
          : winnerCritter
            ? `${winnerCritter.name} WINS!`
            : "MATCH COMPLETE";

    const winnerTag = isFloodKo
      ? "FLOOD CHAMPION · MOST KOs"
      : "MATCH CHAMPION";
    let winnerSpotlightHtml = "";
    if (!isFloodDraw) {
      if (state.mode === "2v2" && state.winnerTeam) {
        const teamChamps = state.critters.filter(
          (c) => c.team === state.winnerTeam,
        );
        const totalTeamKos = teamChamps.reduce((sum, c) => sum + c.kills, 0);
        const portraitsHtml = teamChamps
          .map(
            (c) =>
              `<img class="cs-ws-avatar" src="${getSpeciesPortraitUrl(c.species)}" alt="${escapeHtml(SPECIES_CATALOG[c.species].name)}" style="border-color:${sanitizeCssColor(c.color)}" />`,
          )
          .join("");
        winnerSpotlightHtml = `
          <div class="cs-winner-spotlight">
            <div class="cs-ws-portraits">${portraitsHtml}</div>
            <div class="cs-ws-info">
              <span class="cs-ws-tag">${escapeHtml(winnerTag)}</span>
              <span class="cs-ws-name">Team ${escapeHtml(state.winnerTeam)} · ${escapeHtml(teamChamps.map((c) => c.name).join(" & "))}</span>
            </div>
            <span class="cs-ws-ko-stat">${totalTeamKos} ${totalTeamKos === 1 ? "KO" : "KOs"}</span>
          </div>
        `;
      } else if (winnerCritter) {
        const winnerColor = sanitizeCssColor(winnerCritter.color);
        winnerSpotlightHtml = `
          <div class="cs-winner-spotlight">
            <div class="cs-ws-portraits">
              <img class="cs-ws-avatar" src="${getSpeciesPortraitUrl(winnerCritter.species)}" alt="${escapeHtml(SPECIES_CATALOG[winnerCritter.species].name)}" style="border-color:${winnerColor}" />
            </div>
            <div class="cs-ws-info">
              <span class="cs-ws-tag">${escapeHtml(winnerTag)}</span>
              <span class="cs-ws-name" style="color:${winnerColor}">${escapeHtml(winnerCritter.name)}</span>
            </div>
            <span class="cs-ws-ko-stat">${winnerCritter.kills} ${winnerCritter.kills === 1 ? "KO" : "KOs"}</span>
          </div>
        `;
      }
    }

    const highlights = computeMatchHighlights(state.critters);
    const mvpHtml =
      highlights.length > 0
        ? `
        <div class="cs-mvp-strip" aria-label="Match Highlights">
          ${highlights
            .map(
              (h) => `
            <div class="cs-mvp-item">
              <span class="cs-mvp-title">${escapeHtml(h.title)}</span>
              <span class="cs-mvp-player" style="color:${sanitizeCssColor(h.playerColor)}">${escapeHtml(h.playerName)}</span>
              <span class="cs-mvp-val">${escapeHtml(h.valueText)}</span>
            </div>
          `,
            )
            .join("")}
        </div>
      `
        : "";

    const sorted = [...state.critters].sort(
      (a, b) =>
        b.kills - a.kills ||
        b.score - a.score ||
        b.damageDealt - a.damageDealt,
    );
    const rowsHtml = sorted
      .map((c, idx) => {
        const rankNum = idx + 1;
        const rankClass =
          rankNum <= 3 ? `cs-rank-medal cs-rank-${rankNum}` : "cs-rank-medal";
        return `
        <tr class="${c.id === localPlayerId ? "cs-row-local" : ""}">
          <td>
            <div class="cs-score-player">
              <span class="${rankClass}">#${rankNum}</span>
              <img class="cs-score-avatar" src="${getSpeciesPortraitUrl(c.species)}" alt="${escapeHtml(SPECIES_CATALOG[c.species].name)}" style="border-color:${sanitizeCssColor(c.color)}" />
              <span>${escapeHtml(c.name)}</span>
            </div>
          </td>
          <td>${escapeHtml(SPECIES_BADGE_META[c.species].shortName)}</td>
          <td><strong>${c.kills}</strong></td>
          <td>${c.podsCollected}</td>
          <td>${Math.round(c.damageDealt)}</td>
          <td>${c.score}</td>
        </tr>
      `;
      })
      .join("");

    const essenceHtml = breakdown
      ? (() => {
          const chips: string[] = [];
          if (breakdown.finishedBonus > 0) {
            chips.push(
              `<span class="cs-essence-chip">Match +${breakdown.finishedBonus}</span>`,
            );
          }
          if (breakdown.koBonus > 0) {
            chips.push(
              `<span class="cs-essence-chip">KOs ×${breakdown.kos} (+${breakdown.koBonus})</span>`,
            );
          }
          if (breakdown.podBonus > 0) {
            chips.push(
              `<span class="cs-essence-chip">Evo Pods ×${breakdown.pods} (+${breakdown.podBonus})</span>`,
            );
          }
          if (breakdown.winBonus > 0) {
            chips.push(
              `<span class="cs-essence-chip cs-essence-chip-win">Victory +${breakdown.winBonus}</span>`,
            );
          }
          if (breakdown.bonusEssence && breakdown.bonusEssence > 0) {
            chips.push(
              `<span class="cs-essence-chip cs-essence-chip-win">Achievements +${breakdown.bonusEssence}</span>`,
            );
          }
          const rankUp =
            breakdown.rankBefore &&
            breakdown.rankAfter &&
            breakdown.rankAfter.level > breakdown.rankBefore.level;
          const rankRowHtml = breakdown.rankAfter
            ? `
              <div class="cs-rankup-row">
                <span>Rank ${breakdown.rankAfter.level} · ${escapeHtml(breakdown.rankAfter.title)}${breakdown.xpEarned ? ` (+${breakdown.xpEarned} XP)` : ""}</span>
                ${rankUp ? `<span class="cs-rankup-badge">★ RANK UP!</span>` : `<span>${Math.round(breakdown.rankAfter.progress * 100)}%</span>`}
              </div>
            `
            : "";
          const achievements = breakdown.newlyUnlockedAchievements ?? [];
          const achHtml =
            achievements.length > 0
              ? `
              <div class="cs-ach-strip" aria-label="Unlocked Achievements">
                ${achievements
                  .map(
                    (ach) =>
                      `<span class="cs-ach-pill" title="${escapeHtml(ach.description)}"><span>${escapeHtml(ach.name)}</span><small>+${ach.rewardEssence}</small></span>`,
                  )
                  .join("")}
              </div>
            `
              : "";
          return `
        <div class="cs-essence-summary">
          ${chips.length > 0 ? `<div class="cs-essence-breakdown">${chips.join("")}</div>` : ""}
          <div class="cs-essence-total">
            <span>${getUiIcon("essence", 14)} Earned <strong>+${breakdown.totalEarned}</strong></span>
            <span>Balance <strong>${breakdown.newBalance}</strong> ${getUiIcon("essence", 14)}</span>
          </div>
          ${rankRowHtml}
          ${achHtml}
        </div>
      `;
        })()
      : "";

    this.matchOverModal.innerHTML = `
      <div class="cs-modal-card cs-glass">
        <div class="cs-kicker">${escapeHtml(kicker)}</div>
        <h2 class="cs-winner-title">${escapeHtml(headline)}</h2>
        ${winnerSpotlightHtml}
        ${mvpHtml}
        <table class="cs-scoreboard">
          <thead>
            <tr>
              <th>Critter</th>
              <th>Species</th>
              <th>KOs</th>
              <th>Pods</th>
              <th>Dmg</th>
              <th>Score</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        ${essenceHtml}
        <div class="cs-modal-actions">
          ${
            hasReplay
              ? `<button type="button" class="cs-btn cs-btn-secondary" data-action="watch-replay">Watch Replay</button>
                 <button type="button" class="cs-btn cs-btn-secondary" data-action="copy-replay-link">Copy Replay Link</button>`
              : ""
          }
          ${
            canRematchOnlineHost
              ? `<button type="button" class="cs-btn cs-btn-primary" data-action="rematch-lobby" data-start="true">Rematch in Lobby</button>`
              : `<button type="button" class="cs-btn cs-btn-primary" data-action="play-again" data-start="true">Play Again</button>`
          }
          <button type="button" class="cs-btn cs-btn-secondary" data-action="back-lobby">Lobby</button>
        </div>
      </div>
    `;

    this.matchOverModal
      .querySelector('[data-action="watch-replay"]')
      ?.addEventListener("click", () => this.callbacks.onWatchReplay?.());
    this.matchOverModal
      .querySelector('[data-action="copy-replay-link"]')
      ?.addEventListener("click", () => this.callbacks.onCopyReplayLink?.());
    this.matchOverModal
      .querySelector('[data-action="rematch-lobby"]')
      ?.addEventListener("click", () => this.callbacks.onRematchLobby?.());
    this.matchOverModal
      .querySelector('[data-action="play-again"]')
      ?.addEventListener("click", () => this.callbacks.onPlayAgain());
    this.matchOverModal
      .querySelector('[data-action="back-lobby"]')
      ?.addEventListener("click", () => this.callbacks.onBackToLobby());
    this.syncModalFocusAndInert();
  }
}
