import {
  APEX_CATALOG,
  EMOTE_CATALOG,
  EMOTE_IDS,
  GADGET_CATALOG,
  HARDPOINT_SLOTS,
  MAX_LOADOUT_SLOTS,
  MAX_MEND_BREW_PER_ROUND,
  MUTATION_CATALOG,
  OVERDRIVE_TRIGGER_CYCLE,
  SPECIES_CATALOG,
  SPECIES_SKILL_CATALOG,
  STANDARD_GADGET_IDS,
  computeCommanderLevel,
  computeCommanderPowerRating,
  computePlayerCombatBonuses,
  getForgeBonusForTier,
  getRelicDefinition,
  resolveActiveRelicSynergies,
  type BallisticArcMode,
  type BotDifficulty,
  type CampaignDifficulty,
  type CampaignDialogueLine,
  type CampaignMissionSpec,
  type CampaignMissionTelemetry,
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
  type TalentNodeId,
  type TeamId,
  type ThemeId,
  type TurnPhase,
  type WarChestRollResult,
  type WarChestTier,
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
import type {
  AchievementDefinition,
  PlayerProfile,
  PlayerRankInfo,
} from "../profile/progression.js";
import {
  DEFAULT_KEYBINDS,
  formatKeyCodeLabel,
  type KeybindMap,
} from "../profile/settingsStore.js";
import { CodexDialog, type CodexTabId } from "./codexDialog.js";
import { WarRoomDialog, type WarRoomTabId } from "./warRoomDialog.js";
import {
  CampaignOverlayController,
  type CampaignVictorySummary,
} from "./campaignOverlay.js";
import {
  ContextPromptController,
  countVisibleGameplayHudWords,
  renderRetreatBraceButtonMarkup,
  renderShapeMarkerBadgeHtml,
  renderWindCompassMarkup,
  resolveCritterShapeMarker,
  syncDelayedHpTrail,
} from "./gameplayHud.js";
import {
  GauntletHudController,
  type GauntletStageClearedSummary,
} from "./gauntletHud.js";
import {
  getAchievementSvgIcon,
  getBraceSvgIcon,
  getEmoteUiIcon,
  getGadgetSvgIcon,
  getMutationSvgIcon,
  getSlotSvgIcon,
  getSpeciesSkillSvgIcon,
  getStandingsUiIcon,
  getUiIcon,
} from "./icons.js";
import {
  bindLobbyBladeEvents,
  LOBBY_SPECIES_META,
  renderLobbyBladeHtml,
  type TitleStageMode,
} from "./lobbyBlade.js";
import {
  OnboardingCoach,
  type OnboardingBeatId,
  type OnboardingCoachState,
} from "./onboardingCoach.js";
import { applyPlanFitToRoot } from "./hudFitPlanner.js";
import {
  createLayerAndFocusManager,
  type DocumentLike,
  type LayerAndFocusManager,
  type WindowLike,
} from "./focusLayerManager.js";
import { t } from "../i18n/index.js";

export type {
  CampaignVictorySummary,
  CodexTabId,
  GauntletStageClearedSummary,
  OnboardingBeatId,
  OnboardingCoachState,
  WarRoomTabId,
};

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
  alloyEarned?: number;
  newAlloyBalance?: number;
  chestsEarned?: readonly WarChestTier[];
  styleGradeId?: string;
  stylePoints?: number;
  newBestStyle?: boolean;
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
  onStartGauntlet?: () => void;
  onQuickMatch?: (mode?: GameMode) => void;
  onPlayDailyPuzzle?: () => void;
  onOpenCodex?: () => void;
  onGetProfile?: () => PlayerProfile;
  onDeployCampaignMission?: (
    missionId: string,
    difficulty: CampaignDifficulty,
  ) => void;
  onSetCampaignDifficulty?: (difficulty: CampaignDifficulty) => void;
  onInvestTalent?: (nodeId: TalentNodeId) => { ok: boolean; reason?: string };
  onRespecTalents?: () => void;
  onUpgradeForge?: (
    gadgetId: StandardGadgetId,
  ) => { ok: boolean; reason?: string; newTier?: number };
  onToggleRelic?: (
    relicId: string,
  ) => { ok: boolean; equipped?: boolean; reason?: string };
  onAutoEquipRelics?: () => {
    ok: boolean;
    equippedIds: string[];
    reason?: string;
  };
  onOpenWarChest?: (
    tier: WarChestTier,
  ) => { ok: boolean; reason?: string; result?: WarChestRollResult };
  onClaimBounty?: (
    bountyId: string,
  ) => { ok: boolean; reason?: string; rewardChest?: WarChestTier | null };
  onRerollBounties?: () => {
    ok: boolean;
    rerolledCount: number;
    reason?: string;
  };
  onClaimStarMilestone?: (
    starsRequired: number,
  ) => { ok: boolean; reason?: string; rewardChest?: WarChestTier | null };
  onClaimDailySupply?: () => {
    ok: boolean;
    reason?: string;
    day: number;
    essenceEarned: number;
    alloyEarned: number;
    rewardChest?: WarChestTier | null;
  };
  onClaimAllRewards?: () => {
    ok: boolean;
    claimedCount: number;
    totalEssence: number;
    totalAlloy: number;
    totalXp: number;
    chestsGranted: WarChestTier[];
  };
  onPlayDopamineFanfare?: (
    kind: "forge" | "chest" | "talent" | "bounty" | "star" | "levelup" | "combo",
    level?: number,
  ) => void;
  onPlayRadioChirp?: (species: SpeciesId, isEnemy: boolean) => void;
  onStarObjectiveCompleted?: (objectiveLabel: string) => void;
  onStartBriefedCampaignMission?: () => void;
  onNextCampaignMission?: (missionId: string) => void;
  onReplayCampaignMission?: (missionId: string) => void;
  onReturnToLobbyFromCampaign?: () => void;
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
  onRetreatBrace?: () => void;
  onGauntletAdvance?: () => void;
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
  canRetreatBrace?: boolean;
  shapeCodedMarkers?: boolean;
  gauntletStageCleared?: boolean;
  isOnlineHost?: boolean;
  isOnline?: boolean;
  suppressMatchOverModal?: boolean;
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

const SLOT_LABELS: Record<HardpointSlot, string> = {
  back: "BACK",
  legs: "LEGS",
  offense: "GEAR",
  crest: "CREST",
};

const SPECIES_BADGE_META = LOBBY_SPECIES_META;

export const MUTATION_STAT_CHIPS: Record<MutationId, readonly [string, string]> = {
  glider_wings: ["Glide Wings", "+60% Air Control"],
  rocket_pack: ["+25% Mobility", "+15% Knockback"],
  wind_vane: ["Wind Reader", "-30% Wind Drift"],
  amber_shell: ["+22% Blast Armor", "+15 Max HP"],
  spring_paws: ["+24% Jump", "+12% Move Speed"],
  strider_spurs: ["+20% Mobility", "+25% Retreat · Slope Cling"],
  moss_cleats: ["Slope Grip", "+15% Move Speed"],
  mag_greaves: ["Blast Anchor", "-35% Knockback"],
  twin_pod: ["+12% Blast Dmg", "+1 Mini Dart"],
  burrow_claws: ["+30% Carve", "[F] Foxhole"],
  scatter_rack: ["+2 Mini Clusters", "Wide Splash"],
  plasma_core: ["+18% Energy Dmg", "15% Arc Burn"],
  optic_visor: ["Steady Charge", "Longer Guide · +25% Carve"],
  predator_crest: ["+14% Weapon Dmg", "+15% Carve Radius"],
  echo_crown: ["+15% Skill Power", "-1T Cooldown"],
  iron_horn: ["+20% Direct Impact", "+18% Knockback"],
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
  tactical_nuke: "Tac-Nuke",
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
  tactical_nuke: "#bef264",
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
  tactical_nuke: "Tactical Nuke — Balanced micro-warhead with a mushroom-cloud crater blast",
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
  tactical_nuke: "Mushroom-cloud tactical warhead",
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

const COMPASS_STRIP_HALF_TRAVEL_PX = 76;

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
  private readonly blShapeMarkerEl: HTMLSpanElement | null;
  private readonly blTeamEl: HTMLSpanElement;
  private readonly blShieldEl: HTMLSpanElement;
  private readonly blGuardEl: HTMLSpanElement;
  private readonly blBraceBadgeEl: HTMLSpanElement | null;
  private readonly blHpTextEl: HTMLSpanElement;
  private readonly blHpFillEl: HTMLDivElement;
  private blHpGhostEl: HTMLDivElement | null = null;
  private lastHudHpPct = 100;
  private blMoveFillEl: HTMLDivElement | null = null;
  private readonly blEvoCircleEl: SVGCircleElement;
  private readonly blEvoTextEl: HTMLSpanElement;
  private readonly blHardpointsEl: HTMLDivElement;
  private readonly blApexEl: HTMLDivElement;
  private readonly blSynergyEl: HTMLDivElement;
  private lastBlSynergySig = "";

  private readonly lookHintEl: HTMLDivElement;
  private readonly powerBarWrapEl: HTMLDivElement;
  private readonly powerBarTrackEl: HTMLDivElement;
  private readonly powerBarFillEl: HTMLDivElement;
  private readonly powerLastTickEl: HTMLDivElement;
  private readonly powerBracketChipEl: HTMLSpanElement;
  private readonly powerForgeChipEl: HTMLSpanElement;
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
  private lastPowerForgeSig = "";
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
  private readonly retreatBraceBtnEl: HTMLButtonElement | null;
  private readonly endRetreatBtnEl: HTMLButtonElement;
  private readonly endRetreatBtnKbdEl: HTMLElement | null;

  private readonly gauntletHud: GauntletHudController;
  private readonly onboardingCoach: OnboardingCoach;
  private readonly contextPrompt: ContextPromptController;
  private readonly codexDialog: CodexDialog;
  private readonly warRoomDialog: WarRoomDialog;
  private readonly campaignOverlay: CampaignOverlayController;
  private latestLobbyProfile: PlayerProfile | null = null;
  private lastLobbySelection: LobbySelectionState | null = null;
  private lastOnlineLobby: LobbyViewState | null = null;
  private readonly focusManager: LayerAndFocusManager;
  private readonly detachFocusManager: (() => void) | null = null;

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
  private shapeCodedMarkers = true;
  private uiScaleSetting = 1;
  private stagingOpen = false;
  private selectedTitleMode: TitleStageMode = "skirmish";
  private rulesExpanded = false;
  private multiplayerOpen = false;
  private autoOpenedInviteDrawer = false;
  private shopOpen = false;
  private publicRooms: PublicRoomSummary[] = [];
  private publicRoomsError: string | null = null;
  private multiplayerError: string | null = null;
  private topUtilsExpanded = false;
  private topRightControlsEl: HTMLDivElement | null = null;
  private topUtilsToggleBtnEl: HTMLButtonElement | null = null;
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
  private standingsOpen = false;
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
  private activePvEForgeLevels: Readonly<Partial<Record<StandardGadgetId, number>>> | null = null;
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

    // 2. In-Game HUD Layer (clamped to centered 16:9 safe zone on ultrawides while canvas/scrims stay edge-to-edge)
    this.gameLayer = document.createElement("div");
    this.gameLayer.className = "cs-game-layer cs-hidden";
    this.gameLayer.setAttribute("data-aaa-hud-safezone", "true");
    this.root.appendChild(this.gameLayer);

    this.focusManager = createLayerAndFocusManager({
      documentRef:
        typeof document !== "undefined"
          ? (document as unknown as DocumentLike)
          : null,
      windowRef:
        typeof window !== "undefined"
          ? (window as unknown as WindowLike)
          : null,
    });
    this.detachFocusManager = this.focusManager.attach();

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
          ${renderWindCompassMarkup()}
          <span class="cs-rtt-pill cs-hidden" data-ref="rtt-pill" title="Live Online Ping (RTT)">0ms</span>
        </div>
        <div class="cs-compass-strip cs-glass cs-hidden" data-ref="compass-bar">
          <div class="cs-compass-pip cs-compass-rival cs-hidden" data-ref="compass-rival"></div>
          <div class="cs-compass-pip cs-compass-pod cs-hidden" data-ref="compass-pod"></div>
        </div>
      </div>

      <div class="cs-top-right-controls" data-ref="top-right-controls">
        <button type="button" class="cs-glass cs-mini-icon-btn cs-top-utils-toggle" data-ref="top-utils-toggle" title="Toggle HUD Utility Drawer" aria-label="Toggle HUD Controls" aria-expanded="false"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><line x1="3" y1="4.5" x2="13" y2="4.5"/><line x1="3" y1="8" x2="13" y2="8"/><line x1="3" y1="11.5" x2="13" y2="11.5"/></svg></button>
        <button type="button" class="cs-glass cs-tutorial-btn" data-ref="tutorial-toggle" title="Toggle Tutorial &amp; Shot Coach (F1)" aria-label="Toggle Tutorial Coach" aria-pressed="true">
          ${getUiIcon("tutorial", 15)}
          <kbd data-ref="tutorial-kbd">F1</kbd>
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

    this.topRightControlsEl = topBar.querySelector('[data-ref="top-right-controls"]') as HTMLDivElement;
    this.topUtilsToggleBtnEl = topBar.querySelector('[data-ref="top-utils-toggle"]') as HTMLButtonElement;
    this.topUtilsToggleBtnEl?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.topUtilsExpanded = !this.topUtilsExpanded;
      this.topRightControlsEl?.classList.toggle(
        "cs-top-right-expanded",
        this.topUtilsExpanded,
      );
      this.topUtilsToggleBtnEl?.setAttribute(
        "aria-expanded",
        this.topUtilsExpanded ? "true" : "false",
      );
    });

    this.tutorialToggleBtnEl = topBar.querySelector('[data-ref="tutorial-toggle"]') as HTMLButtonElement;
    this.emoteToggleBtnEl = topBar.querySelector('[data-ref="emote-toggle"]') as HTMLButtonElement;
    this.helpBtnEl = topBar.querySelector('[data-ref="help-toggle"]') as HTMLButtonElement;
    this.musicMuteBtnEl = topBar.querySelector('[data-ref="music-mute"]') as HTMLButtonElement;
    this.narratorMuteBtnEl = topBar.querySelector('[data-ref="narrator-mute"]') as HTMLButtonElement;
    this.muteBtnEl = topBar.querySelector('[data-ref="mute"]') as HTMLButtonElement;
    this.settingsBtnEl = topBar.querySelector('[data-ref="settings-btn"]') as HTMLButtonElement;
    this.pauseBtnEl = topBar.querySelector('[data-ref="pause-btn"]') as HTMLButtonElement;

    // Unified Collision-Free Top-Center Notification Stack (Gauntlet Stage / Boss Bar / Flood / Chipcam / Shot Cam / Spectator / Coach / Tutorial / Emote Callout)
    this.topStackEl = document.createElement("div");
    this.topStackEl.className = "cs-top-stack";
    this.gameLayer.appendChild(this.topStackEl);

    // Archipelago Gauntlet Stage Header, Stage 4 Ironback Boss Bar, and Inter-Stage Clear Card
    this.gauntletHud = new GauntletHudController(
      this.topStackEl,
      this.gameLayer,
      {
        onAdvance: () => this.callbacks.onGauntletAdvance?.(),
        focusManager: this.focusManager,
      },
    );

    // 3-Beat First-60-Second Interactive Coach Pill (mounted on gameLayer so top-stack transform never traps fixed pos)
    this.onboardingCoach = new OnboardingCoach(this.gameLayer);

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

    // Collapsible Live Standings Panel (collapsed by default to preserve >=85% open viewport; toggled by [L])
    this.standingsPanelEl = document.createElement("div");
    this.standingsPanelEl.className = "cs-standings-panel cs-glass cs-standings-collapsed";
    this.standingsPanelEl.innerHTML = `
      <div class="cs-standings-head" data-ref="standings-head">
        <span class="cs-standings-title cs-hidden" data-ref="standings-title">R1/5</span>
        <button type="button" class="cs-standings-toggle" data-ref="standings-toggle" title="Toggle Standings (L)" aria-label="Toggle Standings">
          <span class="cs-standings-icon" aria-hidden="true">${getStandingsUiIcon(15)}</span>
          <span class="cs-standings-mobile-label" aria-hidden="true"></span>
          <kbd>L</kbd>
          <span data-ref="standings-chevron">▸</span>
        </button>
      </div>
      <div class="cs-standings-body cs-hidden" data-ref="standings-body"></div>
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
          <div class="cs-banner-sub" data-ref="banner-sub">Aim &amp; Hold LMB to Fire</div>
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

    // Minimal Bottom-Left Floating Status Cluster (3D Portrait Avatar + Evo ring + chamfered HP bar with delayed trail + 4 slots)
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
            <span class="cs-bl-shape cs-hidden" data-ref="bl-shape-marker"></span>
            <span class="cs-hp-big" data-ref="bl-hp-text">150</span>
            <span class="cs-bl-team cs-hidden" data-ref="bl-team">A</span>
            <span class="cs-bl-brace cs-hidden" data-ref="bl-brace-badge" title="Braced: -40% KB / -20% Splash">${getBraceSvgIcon(13)}<span>BRACED</span></span>
            <span class="cs-bl-shield cs-hidden" data-ref="bl-shield" title="Round Shield Active">${getUiIcon("shield", 15)}</span>
            <span class="cs-bl-guard cs-hidden" data-ref="bl-guard" title="Opening Guard">GUARD</span>
          </div>
          <div class="cs-hp-track">
            <div class="cs-hp-ghost hp-trail-fill" data-ref="bl-hp-ghost"></div>
            <div class="cs-hp-fill" data-ref="bl-hp-fill"></div>
          </div>
          <div class="cs-move-row" title="Per-turn Walking Stamina (Grapple &amp; Geysers are free!)">
            <span class="cs-move-label">MOVE</span>
            <div class="cs-move-track">
              <div class="cs-move-fill" data-ref="bl-move-fill"></div>
            </div>
          </div>
        </div>
      </div>
      <div class="cs-hardpoints-row" data-ref="bl-hardpoints"></div>
      <div class="cs-apex-badge cs-hidden" data-ref="bl-apex"></div>
      <div class="cs-synergy-hud-pill cs-hidden" data-ref="bl-synergy"></div>
    `;
    this.gameLayer.appendChild(bottomLeft);
    this.blAvatarEl = bottomLeft.querySelector('[data-ref="bl-avatar"]') as HTMLImageElement;
    this.blShapeMarkerEl = bottomLeft.querySelector('[data-ref="bl-shape-marker"]');
    this.blTeamEl = bottomLeft.querySelector('[data-ref="bl-team"]') as HTMLSpanElement;
    this.blShieldEl = bottomLeft.querySelector('[data-ref="bl-shield"]') as HTMLSpanElement;
    this.blGuardEl = bottomLeft.querySelector('[data-ref="bl-guard"]') as HTMLSpanElement;
    this.blBraceBadgeEl = bottomLeft.querySelector('[data-ref="bl-brace-badge"]');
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
    this.blSynergyEl = bottomLeft.querySelector('[data-ref="bl-synergy"]') as HTMLDivElement;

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

    // Bottom-center: Auto-fading 2-word prompt + Live Honest Power Bar + Gadget Dock + Species Skill + Armory Pill + HOLD TO FIRE + Retreat Brace
    const bottomCenter = document.createElement("div");
    bottomCenter.className = "cs-bottom-center";
    this.bottomCenterEl = bottomCenter;
    bottomCenter.innerHTML = `
      <div class="cs-look-hint-pill cs-glass cs-hidden" data-ref="look-hint">
        <kbd>WASD</kbd> Move · <kbd>SPACE</kbd> Jump
      </div>
      <div class="cs-power-bar-wrap cs-glass cs-hidden" data-ref="power-bar-wrap">
        <div class="cs-power-bar-head">
          <div class="cs-power-controls">
            <span class="cs-power-wind-rel" data-ref="power-wind-rel">
              <span class="cs-wind-rel-arrow" data-ref="power-wind-arrow"><svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M8 1.5L13 9.5H9.6V14.5H6.4V9.5H3L8 1.5Z" fill="currentColor"/></svg></span>
              <span class="cs-wind-rel-text" data-ref="power-wind-text">CALM</span>
            </span>
            <span class="cs-power-bar-label" data-ref="power-bar-label">HOLD LMB · FIRE</span>
          </div>
          <div class="cs-power-right">
            <span class="cs-power-forge-chip cs-hidden" data-ref="power-forge-chip"></span>
            <span class="cs-power-bracket-chip cs-hidden" data-ref="power-bracket-chip"></span>
            <button type="button" tabindex="-1" class="cs-arc-mode-btn" data-ref="arc-mode-btn" aria-pressed="false" title="Switch Flat Direct vs High Lob Arc (Press C or Middle-Click)">FLAT · C</button>
            <span class="cs-power-bar-pct" data-ref="power-bar-pct">READY</span>
          </div>
        </div>
        <div class="cs-power-bar-track" data-ref="power-bar-track" role="progressbar" aria-label="Shot launch power" aria-valuemin="15" aria-valuemax="100" aria-valuenow="15">
          <div class="cs-power-tick" style="left:25%" aria-hidden="true"></div>
          <div class="cs-power-tick" style="left:50%" aria-hidden="true"></div>
          <div class="cs-power-tick" style="left:75%" aria-hidden="true"></div>
          <div class="cs-power-sweet-zone" aria-hidden="true" title="Sweet Spot (82%–90%): +10% Precision Power"></div>
          <div class="cs-power-bar-fill" data-ref="power-bar-fill"></div>
          <div class="cs-power-last-tick cs-hidden" data-ref="power-last-tick"></div>
        </div>
      </div>
      <div class="cs-quickstart-pill cs-glass cs-hidden" data-ref="quickstart">
        <span><kbd>WASD</kbd> Move</span>
        <span class="cs-qs-dot"></span>
        <span><kbd>HOLD LMB</kbd> Fire</span>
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
          ${getUiIcon("coin", 16)}<span data-ref="armory-coins">0</span><span class="cs-armory-sep">·</span><span class="cs-armory-swords-icon" aria-hidden="true">${getUiIcon("armory", 15)}</span><span>Armory</span><kbd data-ref="armory-kbd">B</kbd>
        </button>
        <button type="button" tabindex="-1" class="cs-hold-fire-btn cs-hidden" data-ref="hold-fire" title="Hold to Stretch Shot, Release to Fire (Hold LMB / Enter)">
          ${getUiIcon("fire", 18)}<span data-ref="hold-fire-label">HOLD FIRE</span>
        </button>
        ${renderRetreatBraceButtonMarkup()}
        <button type="button" tabindex="-1" class="cs-end-retreat-btn cs-glass cs-hidden" data-ref="end-retreat-btn" title="Finish retreating early to speed up turn flow (X)">
          <span>END RETREAT</span><kbd data-ref="end-retreat-kbd">X</kbd>
        </button>
      </div>
    `;
    this.gameLayer.appendChild(bottomCenter);
    this.contextPrompt = new ContextPromptController(bottomCenter);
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
    this.powerForgeChipEl = bottomCenter.querySelector(
      '[data-ref="power-forge-chip"]',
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
    this.retreatBraceBtnEl = bottomCenter.querySelector(
      '[data-ref="retreat-brace-btn"]',
    );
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
    this.retreatBraceBtnEl?.addEventListener("click", (e) => {
      e.stopPropagation();
      const target = e.currentTarget as HTMLButtonElement;
      if (typeof target.blur === "function") {
        target.blur();
      }
      this.onboardingCoach.recordAction("retreat_or_brace");
      this.callbacks.onRetreatBrace?.();
    });
    this.endRetreatBtnEl.addEventListener("click", (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLButtonElement).blur();
      this.onboardingCoach.recordAction("retreat_or_brace");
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

    // 7.5. Optional Native <dialog> Shattered Archipelago Guild Codex (non-.cs-modal-backdrop)
    this.codexDialog = new CodexDialog(this.root, {
      onPlayUiClick: () => this.callbacks.onUiTabSwitch?.(),
      getSpeciesPortraitUrl: (sp) => getSpeciesPortraitUrl(sp),
      getProfile: () =>
        this.callbacks.onGetProfile?.() ??
        this.latestLobbyProfile ?? {
          displayName: "Critter",
          essence: 0,
          unlockedSpecies: ["mole", "norway_rat", "badger", "glider_squirrel"],
          unlockedBonusGadgets: [],
          unlockedCosmetics: [],
          selectedSpecies: "mole",
          selectedColor: "#f97316",
          matchesPlayed: 0,
          wins: 0,
        },
    });

    // 7.6. Campaign World Map & War Room Command Headquarters (<dialog>)
    this.warRoomDialog = new WarRoomDialog(this.root, {
      getProfile: () =>
        this.callbacks.onGetProfile?.() ??
        this.latestLobbyProfile ?? {
          displayName: "Critter",
          essence: 0,
          unlockedSpecies: ["mole", "norway_rat", "badger", "glider_squirrel"],
          unlockedBonusGadgets: [],
          unlockedCosmetics: [],
          selectedSpecies: "mole",
          selectedColor: "#f97316",
          matchesPlayed: 0,
          wins: 0,
        },
      getSpeciesPortraitUrl: (sp) => getSpeciesPortraitUrl(sp as SpeciesId),
      onDeployCampaignMission: (missionId, difficulty) => {
        this.callbacks.onDeployCampaignMission?.(missionId, difficulty);
      },
      onSetCampaignDifficulty: (difficulty) => {
        this.callbacks.onSetCampaignDifficulty?.(difficulty);
      },
      onInvestTalent: (nodeId) =>
        this.callbacks.onInvestTalent?.(nodeId) ?? { ok: false, reason: "Unavailable" },
      onRespecTalents: () => {
        this.callbacks.onRespecTalents?.();
      },
      onUpgradeForge: (gid) =>
        this.callbacks.onUpgradeForge?.(gid) ?? { ok: false, reason: "Unavailable" },
      onToggleRelic: (rid) =>
        this.callbacks.onToggleRelic?.(rid) ?? { ok: false, reason: "Unavailable" },
      onAutoEquipRelics: () =>
        this.callbacks.onAutoEquipRelics?.() ?? {
          ok: false,
          equippedIds: [],
          reason: "Unavailable",
        },
      onOpenWarChest: (tier) =>
        this.callbacks.onOpenWarChest?.(tier) ?? { ok: false, reason: "Unavailable" },
      onClaimBounty: (bid) =>
        this.callbacks.onClaimBounty?.(bid) ?? { ok: false, reason: "Unavailable" },
      onRerollBounties: () =>
        this.callbacks.onRerollBounties?.() ?? {
          ok: false,
          rerolledCount: 0,
          reason: "Unavailable",
        },
      onClaimStarMilestone: (stars) =>
        this.callbacks.onClaimStarMilestone?.(stars) ?? { ok: false, reason: "Unavailable" },
      onClaimDailySupply: () =>
        this.callbacks.onClaimDailySupply?.() ?? {
          ok: false,
          reason: "Unavailable",
          day: 1,
          essenceEarned: 0,
          alloyEarned: 0,
          rewardChest: null,
        },
      onClaimAllRewards: () =>
        this.callbacks.onClaimAllRewards?.() ?? {
          ok: false,
          claimedCount: 0,
          totalEssence: 0,
          totalAlloy: 0,
          totalXp: 0,
          chestsGranted: [],
        },
      onSelectSpecies: (sp) => {
        this.callbacks.onSelectSpecies(sp);
      },
      onExportProfileCode: () => this.callbacks.onExportProfileCode?.() ?? "",
      onImportProfileCode: (code) => {
        this.callbacks.onImportProfileCode?.(code);
      },
      onPlayUiClick: () => this.callbacks.onUiTabSwitch?.(),
      onPlayFanfare: (kind, tier) =>
        this.callbacks.onPlayDopamineFanfare?.(kind, tier),
      onOpenChange: (open) => {
        if (!open && this.latestLobbyProfile && this.lastLobbySelection) {
          const fresh = this.callbacks.onGetProfile?.() ?? this.latestLobbyProfile;
          this.lastLobbySig = "";
          this.showLobby(fresh, this.lastLobbySelection, this.lastOnlineLobby);
        }
      },
    });

    // 7.7. Story Campaign Briefings, Non-Blocking Radio Comms, Live Style Meter & 3-Star Victory
    this.campaignOverlay = new CampaignOverlayController(this.root, {
      getSpeciesPortraitUrl: (sp) => getSpeciesPortraitUrl(sp),
      onStartBriefedMission: () => {
        this.callbacks.onStartBriefedCampaignMission?.();
      },
      onNextCampaignMission: (missionId) => {
        this.callbacks.onNextCampaignMission?.(missionId);
      },
      onReplayCampaignMission: (missionId) => {
        this.callbacks.onReplayCampaignMission?.(missionId);
      },
      onOpenWarRoom: (tab) => {
        this.openWarRoom(tab ?? "campaign");
      },
      onReturnToLobby: () => {
        this.callbacks.onReturnToLobbyFromCampaign?.();
      },
      onPlayUiClick: () => this.callbacks.onUiTabSwitch?.(),
      onPlayRadioChirp: (species, isEnemy) =>
        this.callbacks.onPlayRadioChirp?.(species, isEnemy),
      onStarObjectiveCompleted: (label) =>
        this.callbacks.onStarObjectiveCompleted?.(label),
    });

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
      this.applyResponsivePlanFit();
    };
    this.onModalKeyDownBound = (event: KeyboardEvent) => {
      this.handleModalFocusTrapKeyDown(event);
    };
    if (typeof window !== "undefined") {
      window.addEventListener("resize", this.onWindowResizeBound);
      window.addEventListener("keydown", this.onModalKeyDownBound);
    }

    this.applyResponsivePlanFit();
    this.updateMuteIcon(false);
    this.updateMusicMuteIcon(false);
    this.updateNarratorMuteIcon(false);
  }

  /** Set the user's HUD UI scale (0.8..1.5) and re-run deterministic planFit layout. */
  public setUiScale(scale: number): void {
    const safe = Number.isFinite(scale) ? Math.max(0.8, Math.min(1.5, scale)) : 1;
    if (Math.abs(safe - this.uiScaleSetting) < 0.001) {
      return;
    }
    this.uiScaleSetting = safe;
    this.applyResponsivePlanFit();
  }

  /** Apply deterministic planFit scaling & centered 16:9 ultrawide safe-zone variables onto `#hud-root`. */
  public applyResponsivePlanFit(): void {
    const win =
      typeof window !== "undefined"
        ? window
        : { innerWidth: 1280, innerHeight: 720 };
    applyPlanFitToRoot(this.root, this.gameLayer, {
      viewportW: win.innerWidth || 1280,
      viewportH: win.innerHeight || 720,
      uiScale: this.uiScaleSetting,
      textScale: 1,
    });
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
    const tutorialKey = formatKeyCodeLabel(this.keybinds.toggleTutorial);
    const tutKbd = this.tutorialToggleBtnEl.querySelector('[data-ref="tutorial-kbd"]');
    if (tutKbd) {
      tutKbd.textContent = tutorialKey;
    }
    this.tutorialToggleBtnEl.title = `Toggle Tutorial & Shot Coach (${tutorialKey})`;
    const moveKeys = `${formatKeyCodeLabel(this.keybinds.moveForward)}${formatKeyCodeLabel(this.keybinds.moveLeft)}${formatKeyCodeLabel(this.keybinds.moveBack)}${formatKeyCodeLabel(this.keybinds.moveRight)}`;
    this.onboardingCoach.setKeybinds({
      moveKeyLabel: moveKeys,
      retreatBraceKeyLabel: formatKeyCodeLabel(this.keybinds.retreatBrace),
    });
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
    this.standingsTitleEl.classList.toggle("cs-hidden", !open);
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
    campaignBadge?: string | null,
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
    let buildStripHtml = "";
    if (!isOnline) {
      const prof = this.callbacks.onGetProfile?.() ?? this.latestLobbyProfile;
      if (prof) {
        let totalStars = 0;
        for (const rec of Object.values(prof.campaign?.completedMissions ?? {})) {
          totalStars += Math.min(3, Math.max(0, rec.stars));
        }
        const cmdLv = computeCommanderLevel(prof.xp ?? 0, totalStars);
        const pwr = computeCommanderPowerRating({
          commanderLevel: cmdLv.level,
          totalStars,
          talentRanks: prof.talentRanks,
          forgeLevels: prof.forgeLevels,
          unlockedRelics: prof.unlockedRelics,
          equippedRelics: prof.equippedRelics,
        });
        const bon = computePlayerCombatBonuses({
          selectedSpecies: prof.selectedSpecies,
          speciesXp: prof.speciesXp,
          talentRanks: prof.talentRanks,
          equippedRelics: prof.equippedRelics,
          forgeLevels: prof.forgeLevels,
        });
        const eqNames = (prof.equippedRelics ?? [])
          .map((id) => getRelicDefinition(id)?.name)
          .filter((n): n is string => Boolean(n));
        const syns = resolveActiveRelicSynergies(prof.equippedRelics ?? []);
        const forgedCount = STANDARD_GADGET_IDS.reduce(
          (sum, g) => sum + ((prof.forgeLevels?.[g] ?? 1) >= 2 ? 1 : 0),
          0,
        );
        const statParts: string[] = [
          `DMG +${Math.round(bon.damageBonusPct * 100)}%`,
          `HP +${bon.bonusMaxHp}`,
        ];
        if (bon.firstHitArmorPct > 0) {
          statParts.push(`Armor ${Math.round(bon.firstHitArmorPct * 100)}%`);
        }
        if (bon.windResistPct > 0) {
          statParts.push(`Wind -${Math.round(bon.windResistPct * 100)}%`);
        }
        if (bon.braceHealHp > 0) {
          statParts.push(`Brace +${bon.braceHealHp}`);
        }
        if (forgedCount > 0) {
          statParts.push(`${forgedCount} Forged`);
        }
        buildStripHtml = `
          <div class="cs-pause-build-strip" aria-label="Active Commander Build Summary">
            <div class="cs-pause-build-head">
              <strong>ACTIVE PVE BUILD · Lv.${cmdLv.level} ${escapeHtml(SPECIES_CATALOG[prof.selectedSpecies].name)}</strong>
              <strong>PWR ${pwr}</strong>
            </div>
            <div class="cs-pause-build-stats">
              ${statParts.map((p) => `<span>${escapeHtml(p)}</span>`).join("<span>·</span>")}
            </div>
            ${
              eqNames.length > 0
                ? `<div class="cs-pause-build-relics">Relics: ${escapeHtml(eqNames.join(", "))}${syns.length > 0 ? ` · ${escapeHtml(syns[0]?.name ?? "")}` : ""}</div>`
                : ""
            }
          </div>
        `;
      }
    } else {
      buildStripHtml = `
        <div class="cs-pause-build-strip" aria-label="Fair Online PvP Rules">
          <div class="cs-pause-build-head">
            <strong>FAIR ONLINE PVP · Equalized Stats</strong>
            <strong>Protocol v3</strong>
          </div>
          <div class="cs-pause-build-stats">
            <span>RPG Talents, Relics &amp; Forge Marks disabled in Online PvP for pure skill fairness.</span>
          </div>
        </div>
      `;
    }
    const pauseBadgeText =
      !isOnline && campaignBadge
        ? campaignBadge
        : isOnline
          ? "MATCH MENU"
          : "PAUSED";
    this.pauseModal.innerHTML = `
      <div class="cs-modal-card cs-glass cs-pause-modal">
        <div class="cs-pause-badge">${escapeHtml(pauseBadgeText)}</div>
        <h2 id="cs-pause-title" class="cs-pause-title">${isOnline ? "Tactical Menu" : "Match Paused"}</h2>
        <p class="cs-pause-sub">${escapeHtml(subtitle)}</p>
        ${buildStripHtml}
        <div class="cs-pause-actions">
          <button type="button" class="cs-btn cs-btn-primary cs-btn-full" data-pause-action="resume">Resume Battle</button>
          ${restartBtnHtml}
          <button type="button" class="cs-btn cs-btn-secondary cs-btn-full" data-pause-action="settings">Settings</button>
          <button type="button" class="cs-btn cs-btn-secondary cs-btn-full" data-pause-action="codex">Guild Codex</button>
          <button type="button" class="cs-btn cs-btn-secondary cs-btn-full" data-pause-action="toggle-tutorial">${tutorialLabel}</button>
          <button type="button" class="cs-btn cs-btn-secondary cs-btn-full" data-pause-action="help">Controls Quick Guide</button>
          <button type="button" class="cs-btn cs-btn-secondary cs-danger-pill cs-btn-full" data-pause-action="lobby">Return to Lobby</button>
        </div>
        <div class="cs-pause-foot"><kbd>${pauseKey}</kbd>/<kbd>Esc</kbd> Resume · <kbd>T</kbd> Coach · <kbd>M</kbd> Mute · <kbd>${armoryKey}</kbd> Armory</div>
      </div>
    `;
    const resumeBtn = this.pauseModal.querySelector<HTMLButtonElement>('[data-pause-action="resume"]');
    resumeBtn?.addEventListener("click", () => this.callbacks.onResumeMatch?.());
    const restartBtn = this.pauseModal.querySelector<HTMLButtonElement>('[data-pause-action="restart"]');
    restartBtn?.addEventListener("click", () => this.callbacks.onRestartMatch?.());
    const settingsBtn = this.pauseModal.querySelector<HTMLButtonElement>('[data-pause-action="settings"]');
    settingsBtn?.addEventListener("click", () => this.callbacks.onOpenSettings?.());
    const codexBtn = this.pauseModal.querySelector<HTMLButtonElement>('[data-pause-action="codex"]');
    codexBtn?.addEventListener("click", () => {
      this.openCodex();
      this.callbacks.onOpenCodex?.();
    });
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

  /** Open the optional Shattered Archipelago Guild Codex native `<dialog>`. */
  public openCodex(initialTab?: CodexTabId): void {
    this.codexDialog.open(initialTab);
  }

  /** Close the Shattered Archipelago Guild Codex native `<dialog>`. */
  public closeCodex(): void {
    this.codexDialog.close();
  }

  /** Return true when the Campaign Briefing or 3-Star Victory modal is currently visible. */
  public isCampaignModalOpen(): boolean {
    return this.campaignOverlay.isModalVisible();
  }

  /** Return true when the Guild Codex `<dialog>` is open. */
  public isCodexOpen(): boolean {
    return this.codexDialog.isOpen();
  }

  /** Open the AAA Campaign World Map & War Room Command HQ `<dialog>`. */
  public openWarRoom(initialTab: WarRoomTabId = "campaign", missionId?: string): void {
    this.warRoomDialog.open(initialTab, missionId);
  }

  /** Close the Campaign & War Room `<dialog>`. */
  public closeWarRoom(): void {
    this.warRoomDialog.close();
  }

  /** Return true when the Campaign & War Room `<dialog>` is open. */
  public isWarRoomOpen(): boolean {
    return this.warRoomDialog.isOpen();
  }

  /** Show the Pre-Mission Campaign Story Briefing overlay. */
  public showCampaignBriefing(
    mission: CampaignMissionSpec,
    difficulty: CampaignDifficulty = "normal",
  ): void {
    this.campaignOverlay.showBriefing(mission, difficulty);
  }

  /** Hide the Pre-Mission Campaign Story Briefing overlay. */
  public hideCampaignBriefing(): void {
    this.campaignOverlay.hideBriefing();
  }

  /** Show a non-blocking mid-battle Radio Comlink dialogue beat. */
  public showCampaignRadio(
    line: CampaignDialogueLine,
    options?: { priority?: boolean; durationMs?: number },
  ): void {
    this.campaignOverlay.showRadioComm(line, options);
  }

  /** Update the live Combat Style & Combo Meter pill during active battles. */
  public updateCombatStyleMeter(params: {
    visible: boolean;
    stylePoints: number;
    comboStreak: number;
    recentCallout?: string | null;
  }): void {
    this.campaignOverlay.updateStyleMeter(params);
  }

  /** Update the live non-blocking Campaign 3-Star Objectives Tracker during Story Campaign battles. */
  public updateCampaignObjectives(
    mission: CampaignMissionSpec | null,
    telemetry: CampaignMissionTelemetry | null,
    visible: boolean,
    goldenCacheState: "none" | "active" | "salvaged" = "none",
  ): void {
    this.campaignOverlay.updateCampaignObjectives(
      mission,
      telemetry,
      visible,
      goldenCacheState,
    );
  }

  /** Present the 3-Star Campaign Victory / Defeat celebration screen. */
  public showCampaignVictory(summary: CampaignVictorySummary): void {
    this.campaignOverlay.showVictorySummary(summary);
  }

  /** Set active PvE Forge Mk.I–V levels for live hotbar tier badges (`null` in Online PvP). */
  public setActivePvEForgeLevels(
    levels: Readonly<Partial<Record<StandardGadgetId, number>>> | null,
  ): void {
    this.activePvEForgeLevels = levels ? { ...levels } : null;
    this.lastHotbarSig = "";
  }

  /** Reset all Campaign Briefing, Radio, Style Meter & Victory overlays. */
  public resetCampaignOverlays(): void {
    this.campaignOverlay.resetAll();
  }

  /** Toggle colorblind-safe shape-coded markers (`circle`, `triangle`, `diamond`, `square`) across HUD badges & markers. */
  public setShapeCodedMarkers(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.shapeCodedMarkers === next) return;
    this.shapeCodedMarkers = next;
    this.lastStatusSig = "";
    this.lastStandingsSig = "";
  }

  /** Show or hide the between-stage Archipelago Gauntlet `"ADVANCE TO NEXT ISLAND"` card. */
  public setGauntletStageCleared(
    cleared: boolean,
    summary?: GauntletStageClearedSummary | null,
  ): void {
    this.gauntletHud.setStageCleared(cleared, summary);
  }

  /** Record a live Turn-1 player action on the 3-beat First-60-Second Interactive Coach. */
  public recordOnboardingAction(action: OnboardingBeatId): boolean {
    return this.onboardingCoach.recordAction(action);
  }

  /** Return the current state of the 3-beat First-60-Second Interactive Coach. */
  public getOnboardingState(): OnboardingCoachState {
    return this.onboardingCoach.getState();
  }

  /** Reset the 3-beat Interactive Coach back to Beat 1 (`1. MOVE (WASD)`). */
  public resetOnboardingCoach(): void {
    this.onboardingCoach.reset();
  }

  /** Return the count of visible words currently displayed inside the active gameplay HUD chrome. */
  public getGameplayHudWordCount(): number {
    return countVisibleGameplayHudWords(this.gameLayer);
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

  /** Immediately clear any active toast banner (e.g. when WebSocket connects or match begins). */
  public hideToast(): void {
    if (this.toastTimer !== null) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.toastEl.classList.add("cs-hidden");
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
      prefix = "← ";
    } else if (direction === "right") {
      suffix = " →";
    } else if (direction === "ahead") {
      prefix = "↑ ";
    } else if (direction === "behind") {
      prefix = "↓ ";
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
    const glyphSvg =
      tone === "ko"
        ? `<svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`
        : tone === "hazard"
          ? `<svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><polygon points="6,1.5 11,10.5 1,10.5" fill="currentColor"/></svg>`
          : tone === "evo"
            ? `<svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><polygon points="6,1 11,6 6,11 1,6" fill="currentColor"/></svg>`
            : `<svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><circle cx="6" cy="6" r="3.4" fill="currentColor"/></svg>`;
    const row = document.createElement("div");
    row.className = `cs-cf-row cs-cf-${tone}`;
    row.innerHTML = `<span class="cs-cf-glyph" aria-hidden="true">${glyphSvg}</span><span class="cs-cf-text">${escapeHtml(clean)}</span>`;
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
    this.hideToast();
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
    this.lastPowerForgeSig = "";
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
    this.gauntletHud.reset();
    this.onboardingCoach.reset();
    this.contextPrompt.reset();
    this.retreatBraceBtnEl?.classList.add("cs-hidden");
    this.codexDialog.close();
    this.warRoomDialog.close();
    this.campaignOverlay.resetAll();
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
    this.activePvEForgeLevels = null;
    this.latestLobbyProfile = profile;
    this.lastLobbySelection = selection;
    this.lastOnlineLobby = onlineLobby;
    this.lobbyLayer.classList.remove("cs-hidden");
    this.gameLayer.classList.add("cs-hidden");
    this.resetMatchUi();

    const isOnlineRoom =
      onlineLobby !== null &&
      onlineLobby.mode === "online" &&
      onlineLobby.roomCode !== null;
    if (isOnlineRoom) {
      this.stagingOpen = true;
      this.selectedTitleMode = "online";
      this.multiplayerOpen = true;
    } else if (
      selection.joinCodeInput.length === 4 &&
      !this.autoOpenedInviteDrawer
    ) {
      this.autoOpenedInviteDrawer = true;
      this.stagingOpen = true;
      this.selectedTitleMode = "online";
      this.multiplayerOpen = true;
    }

    const sig = JSON.stringify({
      profile,
      selection,
      onlineLobby,
      publicRooms: this.publicRooms,
      publicRoomsError: this.publicRoomsError,
      multiplayerError: this.multiplayerError,
      stagingOpen: this.stagingOpen,
      selectedTitleMode: this.selectedTitleMode,
      multiplayerOpen: this.multiplayerOpen,
      shopOpen: this.shopOpen,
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

  /** Return true when any secondary lobby drawer (Multiplayer, Shop, or Loadout) is currently open. */
  public hasLobbyDrawerOpen(): boolean {
    return (
      this.multiplayerOpen ||
      this.shopOpen ||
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
            ? t("hud.phase.retreat_mine")
            : t("hud.phase.retreat")
          : matchState.phase === "RESOLVING"
            ? t("hud.phase.resolving")
            : matchState.phase === "ROUND_DRAFT" ||
                matchState.phase === "DRAFT_IF_READY"
              ? t("hud.phase.draft")
              : matchState.phase === "FINAL_FLOOD"
                ? t("hud.phase.final_flood")
                : matchState.phase === "MATCH_OVER"
                  ? t("hud.phase.finish")
                  : isMyTurn
                    ? t("hud.phase.your_turn")
                    : t("hud.phase.rival");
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

      const camYawRad = frame.cameraYawRad ?? 0;
      const fwdX = Math.sin(camYawRad);
      const fwdZ = Math.cos(camYawRad);
      const windFwd = matchState.wind.x * fwdX + matchState.wind.z * fwdZ;
      const windRight = matchState.wind.x * -fwdZ + matchState.wind.z * fwdX;
      const rawWindDeg = (Math.atan2(windRight, windFwd) * 180) / Math.PI;
      const screenWindDeg = Math.abs(rawWindDeg) < 0.05 ? 0 : rawWindDeg;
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
    const inSweetSpotActive =
      isLmbCharging &&
      !isSeekerLocked &&
      !waterWarningActive &&
      Boolean(frame.inSweetSpot);

    this.powerBarWrapEl.classList.toggle("cs-hidden", !showPowerBar);
    this.powerBarWrapEl.classList.toggle("cs-power-adjusting", isLmbCharging);
    this.powerBarWrapEl.classList.toggle("cs-power-lmb-charging", isLmbCharging);
    this.powerBarWrapEl.classList.toggle("cs-power-sweetspot", inSweetSpotActive);
    if (showPowerBar) {
      const modeSig = waterWarningActive
        ? "water_charging"
        : inSweetSpotActive
          ? "sweetspot_charging"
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
          this.powerBarLabelEl.textContent = "WATER SPLASH! · HIGH LOB";
        } else if (inSweetSpotActive) {
          this.powerBarLabelEl.textContent = "SWEET SPOT! · RELEASE TO FIRE";
        } else if (isLmbCharging) {
          this.powerBarLabelEl.textContent = "RELEASE TO FIRE";
        } else if (isSeekerSelected) {
          this.powerBarLabelEl.textContent = isSeekerLocked
            ? "HOMING LOCK · FIRE"
            : "CLICK RIVAL · LOCK";
        } else {
          this.powerBarLabelEl.textContent = "";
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

      // Active Forged PvE Weapon Rune Badge (hidden in Fair Online PvP & un-forged Mk.1)
      const forgeTier =
        !frame.isOnline && this.activePvEForgeLevels
          ? (this.activePvEForgeLevels[selectedGadget as StandardGadgetId] ?? 1)
          : 1;
      const forgeSig = forgeTier >= 2 ? `${selectedGadget}:mk${forgeTier}` : "";
      if (forgeSig !== this.lastPowerForgeSig) {
        this.lastPowerForgeSig = forgeSig;
        if (forgeTier >= 2) {
          const bonus = getForgeBonusForTier(forgeTier);
          const dmgPct = Math.round(bonus.damageBonusPct * 100);
          this.powerForgeChipEl.textContent = `Mk.${forgeTier} · +${dmgPct}%`;
          this.powerForgeChipEl.dataset.mk = String(Math.min(5, forgeTier));
          this.powerForgeChipEl.title = `${GADGET_CATALOG[selectedGadget].name} Forged Mk.${forgeTier} (+${dmgPct}% PvE Damage)`;
          this.powerForgeChipEl.classList.remove("cs-hidden");
        } else {
          this.powerForgeChipEl.classList.add("cs-hidden");
        }
      }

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
      const unifiedDeg =
        absDeg <= 35 ? 0 : absDeg >= 145 ? 180 : relDeg > 0 ? 90 : -90;
      const windRelSig = `${gadgetWindAffected ? 1 : 0}|${unifiedDeg}|${windDirLabel}`;
      if (windRelSig !== this.lastWindRelSig) {
        this.lastWindRelSig = windRelSig;
        this.powerWindRelEl.classList.toggle(
          "cs-wind-immune",
          !gadgetWindAffected,
        );
        this.powerWindArrowEl.style.transform = `rotate(${unifiedDeg}deg)`;
        this.powerWindTextEl.textContent = windDirLabel;
        const windTooltip = !gadgetWindAffected
          ? `${GADGET_CATALOG[selectedGadget].name}: Wind-Immune (ignores island breeze)`
          : windSpeed < 0.2
            ? "Calm air — negligible ballistic wind drift"
            : `Island breeze ${windSpeed.toFixed(1)} m/s (${windDirLabel}) — arcs drift with wind`;
        this.powerWindRelEl.title = windTooltip;
      }
      this.windArrowEl.style.transform = `rotate(${unifiedDeg.toFixed(1)}deg)`;

      const effectiveArcMode: BallisticArcMode = frame.arcMode ?? "direct";
      if (this.lastArcMode !== effectiveArcMode) {
        this.lastArcMode = effectiveArcMode;
        const isLob = effectiveArcMode === "lob";
        const arcKey = formatKeyCodeLabel(this.keybinds.toggleArc);
        const isTouchNarrow =
          typeof window !== "undefined" &&
          (window.innerWidth <= 640 ||
            Boolean(window.matchMedia?.("(pointer: coarse)")?.matches));
        this.arcModeBtnEl.textContent = isTouchNarrow
          ? isLob
            ? "HIGH LOB"
            : "FLAT"
          : isLob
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
          : "15%";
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

    // Crisp single-line Tabletop controls hint on Turn 1 when idle (suppressed while 3-beat coach is active)
    const coachState = this.onboardingCoach.getState();
    const coachActive = !coachState.dismissed && !coachState.completed;
    const showLookHint =
      canInteract && !isLmbCharging && matchState.turnNumber <= 1 && !coachActive;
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
                ? `HEAL +${Math.round((GADGET_CATALOG.mend_brew.healAmount ?? 45) * (1 + getForgeBonusForTier(this.activePvEForgeLevels?.mend_brew ?? 1).damageBonusPct))} HP`
                : "HOLD FIRE";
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

    const effectiveShapeMarkers = Boolean(
      frame.shapeCodedMarkers ??
        (this.shapeCodedMarkers ||
          (typeof document !== "undefined" &&
            document.documentElement?.getAttribute("data-shape-markers") === "1")),
    );

    // Minimal Bottom-Left Status Cluster with real 3D character portrait, delayed white HP trail, and Brace / Shape badges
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
      const bracedActive = Boolean(localCritter.braced);
      const statusSig = `${localCritter.species}|${localCritter.color}|${matchState.mode}|${matchState.campaignMissionId ?? ""}|${localCritter.team ?? ""}|${hpCeil}|${hpPctFixed}|${localCritter.alive ? 1 : 0}|${movePctFixed}|${localCritter.pendingEvoDraft ? 1 : 0}|${evoPctRound}|b${bracedActive ? 1 : 0}|s${effectiveShapeMarkers ? 1 : 0}`;

      if (statusSig !== this.lastStatusSig) {
        this.lastStatusSig = statusSig;
        if (this.lastHudAvatarSpecies !== localCritter.species) {
          this.lastHudAvatarSpecies = localCritter.species;
          this.blAvatarEl.src = getSpeciesPortraitUrl(localCritter.species);
          this.blAvatarEl.alt = SPECIES_CATALOG[localCritter.species].name;
        }
        this.blAvatarEl.style.borderColor = sanitizeCssColor(localCritter.color);

        if (this.blShapeMarkerEl) {
          if (effectiveShapeMarkers) {
            const shapeInfo = resolveCritterShapeMarker(
              localCritter,
              localPlayerId,
              matchState.mode,
            );
            this.blShapeMarkerEl.innerHTML = renderShapeMarkerBadgeHtml(
              shapeInfo.shape,
              sanitizeCssColor(localCritter.color),
              { size: 12, danger: shapeInfo.danger, title: shapeInfo.label },
            );
            this.blShapeMarkerEl.classList.remove("cs-hidden");
          } else {
            this.blShapeMarkerEl.classList.add("cs-hidden");
          }
        }

        if (
          (matchState.mode === "2v2" || matchState.mode === "gauntlet") &&
          localCritter.team
        ) {
          const isStoryFaction =
            matchState.mode === "gauntlet" ||
            Boolean(matchState.campaignMissionId);
          this.blTeamEl.textContent = isStoryFaction
            ? localCritter.team === "A"
              ? "ALLY"
              : "FOE"
            : `TEAM ${localCritter.team}`;
          this.blTeamEl.title = isStoryFaction
            ? localCritter.team === "A"
              ? "Vanguard Alliance"
              : "Ironback Dominion"
            : `Team ${localCritter.team}`;
          this.blTeamEl.dataset.faction = isStoryFaction
            ? localCritter.team === "A"
              ? "ally"
              : "enemy"
            : "";
          this.blTeamEl.classList.remove("cs-hidden");
        } else {
          this.blTeamEl.classList.add("cs-hidden");
        }

        this.blBraceBadgeEl?.classList.toggle("cs-hidden", !bracedActive);

        // All defensive shields and Opening Guard are permanently removed
        this.blShieldEl.classList.add("cs-hidden");
        this.blGuardEl.classList.add("cs-hidden");

        syncDelayedHpTrail(this.blHpGhostEl, hpPct, this.lastHudHpPct);
        this.lastHudHpPct = hpPct;
        this.blHpFillEl.style.width = `${hpPctFixed}%`;
        this.blHpFillEl.dataset.tier =
          hpPct > 55 ? "high" : hpPct > 25 ? "mid" : "low";
        this.blHpTextEl.textContent = `${hpCeil}`;
        const criticalHp = localCritter.alive && hpPct > 0 && hpPct <= 30;
        this.damageVignetteEl.classList.toggle(
          "cs-vignette-critical",
          criticalHp,
        );
        this.bottomLeftEl.classList.toggle("cs-bl-critical", criticalHp);

        if (this.blMoveFillEl) {
          this.blMoveFillEl.style.width = `${movePctFixed}%`;
          this.blMoveFillEl.dataset.tier =
            movePct > 35 ? "high" : movePct > 0 ? "low" : "empty";
        }

        const evoCirc = 88;
        this.blEvoCircleEl.style.strokeDashoffset = `${(evoCirc * (1 - evoFrac)).toFixed(1)}`;
        this.blEvoTextEl.textContent = localCritter.pendingEvoDraft
          ? "UP"
          : `${evoPctRound}`;
      }

      this.syncHardpointsDom(localCritter);
      this.syncActiveRelicSynergyDom(Boolean(frame.isOnline));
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
    this.syncStandingsDom(matchState, localPlayerId, effectiveShapeMarkers);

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

    // Retreat-phase [B] BRACE action pill (-40% KB / -20% SPLASH) & End Retreat button
    const canRetreatBrace = Boolean(
      !isSpectator &&
        !isReplayMode &&
        !isShotCam &&
        (frame.canRetreatBrace !== undefined
          ? frame.canRetreatBrace
          : matchState.phase === "RETREAT" &&
            isMyTurn &&
            Boolean(localCritter?.alive) &&
            !localCritter?.braced),
    );
    if (this.retreatBraceBtnEl) {
      this.retreatBraceBtnEl.classList.toggle("cs-hidden", !canRetreatBrace);
      this.retreatBraceBtnEl.disabled = Boolean(localCritter?.braced);
    }

    this.endRetreatBtnEl.classList.toggle(
      "cs-hidden",
      !frame.canEndRetreat || isSpectator || isReplayMode || isShotCam,
    );

    // Archipelago Gauntlet Stage Header, Stage 4 Ironback Boss Bar, & Inter-Stage Clear Card
    this.gauntletHud.update(matchState, localCritter, {
      shapeCodedMarkers: effectiveShapeMarkers,
      gauntletStageCleared: frame.gauntletStageCleared,
      shotPlaybackActive: Boolean(frame.shotPlaybackActive),
      isHost: frame.isOnlineHost ?? true,
    });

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
        Boolean(frame.suppressMatchOverModal),
      );
    }
    this.syncArmoryModal(matchState, localCritter);
    this.syncTutorialBanner(frame, matchState, localCritter, isMyTurn, windSpeed);
    const tutorialVisibleNow =
      !this.tutorialBannerEl.classList.contains("cs-hidden");
    this.onboardingCoach.syncFrame({
      turnNumber: matchState.turnNumber,
      phase: matchState.phase,
      isMyTurn,
      isSpectator,
      isReplay: isReplayMode,
      isShotCam,
      legacyWalkthroughVisible: tutorialVisibleNow,
      enabled: frame.tutorialState ? frame.tutorialState.enabled : true,
    });
    this.contextPrompt.sync({
      phase: matchState.phase,
      isMyTurn,
      canFireNow,
      canRetreatBrace,
      charging: isLmbCharging,
      aimLandsInWater: Boolean(frame.aimLandsInWater),
      isShotCam,
      isSpectator,
      isReplay: isReplayMode,
      armoryOpen: this.armoryOpen,
      turnNumber: matchState.turnNumber,
    });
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
      matchState,
      localPlayerId,
      effectiveShapeMarkers,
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

    const coachState = this.onboardingCoach.getState();
    const turn1CoachBlockingLegacy =
      matchState.turnNumber <= 1 && !coachState.completed && !coachState.dismissed;
    const hideForOverlay =
      !enabled ||
      !tutState ||
      turn1CoachBlockingLegacy ||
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
    this.gauntletHud.dispose();
    this.onboardingCoach.dispose();
    this.contextPrompt.dispose();
    this.codexDialog.dispose();
    this.warRoomDialog.dispose();
    this.campaignOverlay.dispose();
    this.detachFocusManager?.();
    this.focusManager.clear();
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
    matchState?: MatchState,
    localPlayerId?: string | null,
    shapeCodedMarkers = false,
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
    const bossHudVisible = this.gauntletHud.isBossHudVisible();
    const stageHeaderVisible = this.gauntletHud.isStageHeaderVisible();
    const objectivesVisible = this.campaignOverlay.isObjectivesVisible();
    const radioVisible = this.campaignOverlay.isRadioVisible();
    const isNarrowMobile = vw <= 540;
    const safeMinY = bossHudVisible
      ? 268
      : stageHeaderVisible
        ? isNarrowMobile
          ? 236
          : 168
        : isNarrowMobile
          ? 216
          : 146;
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
      if (bossHudVisible && m.isBoss && m.bossPart === "carapace") {
        continue;
      }
      seen.add(m.id);
      const isSpotlightRival = !m.isLocal && m.id === nearestRivalId;
      const pillHeight = isSpotlightRival ? 78 : 46;
      const hideBossPartDist = Boolean(m.isBoss && m.bossPart !== "carapace");
      const estChars =
        m.name.length +
        (m.team ? 8 : 0) +
        (m.distanceMeters !== null && !hideBossPartDist ? 5 : 0) +
        (m.openingGuarded ? 6 : 0) +
        7;
      const halfW = m.isLocal
        ? Math.max(112, Math.min(170, 56 + estChars * 4.5))
        : Math.max(132, Math.min(205, 58 + estChars * 4.7));
      const baseRightPad = this.standingsOpen && m.screenY < 320 ? 396 : 168;
      const objRightPad =
        objectivesVisible && vw >= 900 && m.screenY < 355
          ? 276 + halfW
          : 0;
      const rightPad = Math.max(baseRightPad, objRightPad);
      const safeMaxX = Math.max(safeMinX, vw - rightPad);
      let drawX = Math.max(safeMinX, Math.min(safeMaxX, m.screenX));
      let minY = safeMinY;
      if (
        radioVisible &&
        vw >= 900 &&
        drawX - halfW < 346 &&
        m.screenY < 268
      ) {
        if (346 + halfW <= safeMaxX) {
          drawX = Math.max(drawX, 346 + halfW);
        } else {
          minY = Math.max(minY, 272);
        }
      }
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

    // Guaranteed non-overlapping multi-row horizontal sweep-packing for top-row/offscreen markers,
    // followed by 3-pass vertical AABB de-overlap for free markers (top markers never collide with each other or STAGE banner)
    if (layoutItems.length > 1) {
      const topItems = layoutItems.filter(
        (it) => it.marker.offscreen || it.drawY <= it.minY + 12,
      );
      const freeItems = layoutItems.filter(
        (it) => !(it.marker.offscreen || it.drawY <= it.minY + 12),
      );

      if (topItems.length > 0) {
        const gapX = 12;
        const rowGapY = 54;
        const rowLeft = Math.max(
          16,
          radioVisible && vw >= 900 ? 346 : safeMinX - 110,
        );
        const topRightReserve = Math.max(
          this.standingsOpen ? 396 : 24,
          objectivesVisible && vw >= 900 ? 286 : 24,
        );
        const rowRight = Math.min(
          vw - 16,
          Math.max(rowLeft + 220, vw - topRightReserve),
        );
        const usableW = Math.max(240, rowRight - rowLeft);

        topItems.sort((a, b) => a.drawX - b.drawX);
        const rows: Array<typeof topItems> = [];
        let curRow: typeof topItems = [];
        let curW = 0;
        for (const it of topItems) {
          const itemW = it.halfW * 2;
          const needed = curRow.length === 0 ? itemW : curW + gapX + itemW;
          if (curRow.length > 0 && needed > usableW) {
            rows.push(curRow);
            curRow = [it];
            curW = itemW;
          } else {
            curRow.push(it);
            curW = needed;
          }
        }
        if (curRow.length > 0) {
          rows.push(curRow);
        }

        for (let rowIdx = 0; rowIdx < rows.length; rowIdx++) {
          const row = rows[rowIdx];
          if (!row || row.length === 0) continue;
          let rowBaseY = safeMinY;
          for (const it of row) {
            rowBaseY = Math.max(rowBaseY, it.minY);
          }
          const targetY = Math.min(safeMaxY, rowBaseY + rowIdx * rowGapY);
          for (const it of row) {
            it.drawY = targetY;
          }

          const first = row[0];
          if (!first) continue;
          first.drawX = Math.max(
            rowLeft + first.halfW,
            Math.min(rowRight - first.halfW, first.drawX),
          );
          for (let i = 1; i < row.length; i++) {
            const prev = row[i - 1];
            const curr = row[i];
            if (!prev || !curr) continue;
            curr.drawX = Math.max(
              curr.drawX,
              prev.drawX + prev.halfW + curr.halfW + gapX,
            );
          }
          const last = row[row.length - 1];
          if (!last) continue;
          if (last.drawX > rowRight - last.halfW) {
            last.drawX = rowRight - last.halfW;
            for (let i = row.length - 2; i >= 0; i--) {
              const curr = row[i + 1];
              const prev = row[i];
              if (!curr || !prev) continue;
              prev.drawX = Math.min(
                prev.drawX,
                curr.drawX - curr.halfW - prev.halfW - gapX,
              );
            }
          }
        }
      }

      for (let pass = 0; pass < 3; pass++) {
        // Push free items down if they collide with any fixed top-row item
        for (const f of freeItems) {
          for (const t of topItems) {
            const overlapX = t.halfW + f.halfW + 10 - Math.abs(f.drawX - t.drawX);
            if (overlapX <= 0) continue;
            const minSepY = f.height + 16;
            const dy = f.drawY - t.drawY;
            if (dy > -t.height - 10 && dy < minSepY) {
              f.drawY = Math.min(safeMaxY, t.drawY + minSepY);
            }
          }
        }
        // Pairwise vertical AABB de-overlap among free items only
        freeItems.sort((a, b) => a.drawY - b.drawY || a.drawX - b.drawX);
        for (let i = 0; i < freeItems.length; i++) {
          const a = freeItems[i];
          if (!a) continue;
          for (let j = i + 1; j < freeItems.length; j++) {
            const b = freeItems[j];
            if (!b) continue;
            const overlapX = a.halfW + b.halfW + 10 - Math.abs(b.drawX - a.drawX);
            if (overlapX <= 0) continue;
            const minSepY = b.height + 18;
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
      const isClampedBottom = !m.offscreen && m.screenY > safeMaxY + 24;
      const isEdgeIndicator = m.offscreen || isClampedBottom;
      const nextClass = `cs-drone-marker${m.isLocal ? " cs-dm-local" : " cs-dm-clickable"}${m.isActiveTurn ? " cs-dm-active" : ""}${isEdgeIndicator ? " cs-dm-offscreen" : ""}${isSpotlightRival ? " cs-dm-spotlight" : ""}`;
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

      const critterRef = matchState?.critters.find((c) => c.id === m.id);
      const isBraced = Boolean(critterRef?.braced);
      const hpVal = Math.max(0, Math.ceil(m.hp));
      const sig = `${m.isLocal ? 1 : 0}|${m.isActiveTurn ? 1 : 0}|${m.openingGuarded ? 1 : 0}|${isBraced ? 1 : 0}|${shapeCodedMarkers ? 1 : 0}|${m.offscreen ? 1 : 0}|${isSpotlightRival ? spotlightLabel : ""}|${m.name}|${m.speciesName}|${hpVal}|${matchState?.mode ?? ""}|${matchState?.campaignMissionId ?? ""}|${m.team ?? ""}|${m.distanceMeters ?? ""}|${m.bossPart ?? ""}`;
      if (entry.lastSig !== sig) {
        entry.lastSig = sig;
        el.dataset.sig = sig;
        const turnDot = m.isActiveTurn
          ? `<span class="cs-dm-turn-dot" title="Active Turn"></span>`
          : "";
        const guardTag = m.openingGuarded
          ? `<span class="cs-dm-guard" title="Opening Guard: -35% damage &amp; knockback until first turn">GUARD</span>`
          : "";
        const braceTag = isBraced
          ? `<span class="cs-dm-brace" title="Braced: -40% KB / -20% Splash">${getBraceSvgIcon(11)}</span>`
          : "";
        const shapeTag =
          shapeCodedMarkers && matchState
            ? (() => {
                const info = resolveCritterShapeMarker(
                  critterRef ?? {
                    id: m.id,
                    team: m.team ?? null,
                    archetype: undefined,
                    seatIndex: m.isLocal ? 0 : 1,
                  },
                  localPlayerId ?? null,
                  matchState.mode,
                );
                return renderShapeMarkerBadgeHtml(info.shape, accentColor, {
                  size: 11,
                  danger: info.danger,
                  title: info.label,
                });
              })()
            : "";
        const indicator = isEdgeIndicator
          ? `<div class="cs-dm-arrow" aria-hidden="true"><svg viewBox="0 0 12 12" width="11" height="11"><path d="M2 2l8 4-8 4 2-4z" fill="currentColor"/></svg></div>`
          : `<div class="cs-dm-pin" aria-hidden="true"></div>`;

        if (m.isLocal) {
          el.innerHTML = `
            <div class="cs-dm-pill">
              ${shapeTag}
              <span class="cs-dm-star">YOU · ${escapeHtml(m.name)}</span>
              ${braceTag}
              ${guardTag}
              ${turnDot}
              <span class="cs-dm-hp">${hpVal} HP</span>
            </div>
            ${indicator}
          `;
        } else {
          const isStoryFaction =
            matchState?.mode === "gauntlet" ||
            Boolean(matchState?.campaignMissionId);
          const teamTag = m.team
            ? isStoryFaction
              ? `<span class="cs-dm-team ${m.team === "A" ? "cs-dm-team-ally" : "cs-dm-team-enemy"}">${m.team === "A" ? "VANGUARD" : "IRONBACK"}</span>`
              : `<span class="cs-dm-team">TEAM ${escapeHtml(m.team)}</span>`
            : "";
          const distTag =
            m.distanceMeters !== null && !(m.isBoss && m.bossPart !== "carapace")
              ? `<span class="cs-dm-dist">${m.distanceMeters}m</span>`
              : "";
          const pointerTag = isSpotlightRival
            ? `<div class="cs-dm-pointer-tag">${escapeHtml(spotlightLabel)} ▼</div>`
            : "";
          el.innerHTML = `
            ${pointerTag}
            <div class="cs-dm-pill">
              ${shapeTag || `<span class="cs-dm-dot"></span>`}
              <span class="cs-dm-name">${escapeHtml(m.name)}</span>
              ${teamTag}
              ${braceTag}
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
    shapeCodedMarkers = false,
  ): void {
    let sig = `${state.round}/${state.maxRounds}|${state.mode}|${state.campaignMissionId ?? ""}|${state.activePlayerId ?? ""}|${localPlayerId ?? ""}|s${shapeCodedMarkers ? 1 : 0}|b:${state.boss ? `${Math.ceil(state.boss.hp)}/${state.boss.maxHp}:p${state.boss.phase}:${state.boss.alive ? 1 : 0}` : "none"}`;
    for (let i = 0; i < state.critters.length; i++) {
      const c = state.critters[i];
      if (!c) continue;
      const mutCount = HARDPOINT_SLOTS.filter((s) => Boolean(c.equipped[s])).length;
      sig += `|${c.id}:${c.species}:${c.score}:${c.kills}:${Math.round(c.damageDealt)}:${Math.ceil(c.hp)}/${c.maxHp}:${c.alive ? 1 : 0}:${c.braced ? 1 : 0}:m${mutCount}:${c.color}`;
    }
    if (sig === this.lastStandingsSig) {
      return;
    }
    this.lastStandingsSig = sig;
    this.standingsTitleEl.textContent = `R${state.round}/${state.maxRounds}`;

    const bossRowHtml = state.boss
      ? (() => {
          const b = state.boss;
          const bPct = b.alive
            ? Math.max(0, Math.min(100, (b.hp / Math.max(1, b.maxHp)) * 100))
            : 0;
          return `
            <div class="cs-standings-row cs-st-boss ${b.alive ? "" : "cs-st-ko"}">
              <span class="cs-st-boss-pip" aria-hidden="true">!</span>
              <div class="cs-st-main">
                <div class="cs-st-name-line">
                  <span class="cs-st-name">${escapeHtml(b.name)}</span>
                  <span class="cs-st-boss-phase">P${b.phase}</span>
                </div>
                <div class="cs-standings-hp">
                  ${
                    b.alive
                      ? `<div class="cs-standings-hp-fill" data-tier="boss" style="width:${bPct.toFixed(0)}%"></div>`
                      : `<span class="cs-st-ko-tag">SHATTERED</span>`
                  }
                </div>
              </div>
              <strong class="cs-st-score" title="Boss Carapace HP">${b.alive ? `${Math.ceil(b.hp)}` : "0"}</strong>
            </div>
          `;
        })()
      : "";

    const sorted = [...state.critters].sort(
      (a, b) =>
        b.kills - a.kills ||
        b.score - a.score ||
        b.damageDealt - a.damageDealt,
    );

    this.standingsBodyEl.innerHTML =
      bossRowHtml +
      sorted
      .map((c) => {
        const isActive = c.id === state.activePlayerId;
        const isLocal = localPlayerId !== null && c.id === localPlayerId;
        const hpPct = c.alive
          ? Math.max(0, Math.min(100, (c.hp / Math.max(1, c.maxHp)) * 100))
          : 0;
        const tier = hpPct > 55 ? "high" : hpPct > 25 ? "mid" : "low";
        const isStoryFaction =
          state.mode === "gauntlet" || Boolean(state.campaignMissionId);
        const teamChip =
          (state.mode === "2v2" || state.mode === "gauntlet") && c.team
            ? isStoryFaction
              ? `<span class="cs-st-team ${c.team === "A" ? "cs-st-team-ally" : "cs-st-team-enemy"}">${c.team === "A" ? "ALLY" : "FOE"}</span>`
              : `<span class="cs-st-team">T${escapeHtml(c.team)}</span>`
            : "";
        const braceChip = c.braced
          ? `<span class="cs-st-brace" title="Braced">${getBraceSvgIcon(11)}</span>`
          : "";
        const mutCount = HARDPOINT_SLOTS.filter((s) => Boolean(c.equipped[s])).length;
        const mutChip =
          mutCount >= 3
            ? `<span class="cs-st-mut cs-st-apex" title="Apex Hybrid (+10% DMG)">APEX</span>`
            : mutCount > 0
              ? `<span class="cs-st-mut" title="${mutCount}/4 Evolution Mutations">${mutCount}/4</span>`
              : "";
        const portraitUrl = getSpeciesPortraitUrl(c.species);
        const shapePinHtml = shapeCodedMarkers
          ? (() => {
              const info = resolveCritterShapeMarker(c, localPlayerId, state.mode);
              return `<span class="cs-st-shape-pin">${renderShapeMarkerBadgeHtml(info.shape, sanitizeCssColor(c.color), {
                size: 10,
                danger: info.danger,
                title: info.label,
              })}</span>`;
            })()
          : "";
        const pipHtml = `<span class="cs-st-avatar-wrap"><img class="cs-st-avatar" src="${portraitUrl}" alt="" style="border-color:${sanitizeCssColor(c.color)}" />${shapePinHtml}</span>`;
        return `
          <div class="cs-standings-row ${isActive ? "cs-st-active" : ""} ${isLocal ? "cs-st-local" : ""} ${c.alive ? "" : "cs-st-ko"}">
            ${pipHtml}
            <div class="cs-st-main">
              <div class="cs-st-name-line">
                <span class="cs-st-name">${escapeHtml(c.name)}</span>
                ${isLocal ? `<span class="cs-st-you">YOU</span>` : ""}
                ${teamChip}
                ${mutChip}
                ${braceChip}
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

    const podLabel = pod?.label === "CACHE" ? "CACHE" : "POD";
    const sig = `${rival ? `${Math.round(rivalNorm * 200)}:${rivalDist}:${rivalArrow}:${rivalColor}` : "x"}|${pod ? `${Math.round(podNorm * 200)}:${podDist}:${podArrow}:${podLabel}` : "x"}`;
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
      this.compassPodEl.classList.toggle("cs-compass-cache", podLabel === "CACHE");
      const offsetPx = podNorm * COMPASS_STRIP_HALF_TRAVEL_PX;
      this.compassPodEl.style.transform = `translateX(${offsetPx.toFixed(1)}px) translate(-50%, -50%)`;
      this.compassPodEl.textContent = `${podArrow} ${podLabel} ${podDist}m`;
    } else {
      this.compassPodEl.classList.add("cs-hidden");
      this.compassPodEl.classList.remove("cs-compass-cache");
    }
  }

  private renderLobbyDom(
    profile: PlayerProfile,
    selection: LobbySelectionState,
    onlineLobby: LobbyViewState | null,
  ): void {
    const todayKey = new Date().toISOString().slice(0, 10);
    const dailyMemoKey = `${todayKey}|${profile.displayName}`;
    if (!this.cachedDailyPuzzle || this.cachedDailyPuzzleKey !== dailyMemoKey) {
      this.cachedDailyPuzzleKey = dailyMemoKey;
      this.cachedDailyPuzzle = buildDailySiegePuzzle(todayKey, profile.displayName);
    }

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

    const rendered = renderLobbyBladeHtml({
      profile,
      selection,
      onlineLobby,
      flags: {
        stagingOpen: this.stagingOpen,
        selectedTitleMode: this.selectedTitleMode,
        rulesExpanded: this.rulesExpanded,
        multiplayerOpen: this.multiplayerOpen,
        shopOpen: this.shopOpen,
        loadoutOpen: this.loadoutOpen,
        publicRooms: this.publicRooms,
        publicRoomsError: this.publicRoomsError,
        multiplayerError: this.multiplayerError,
        warmupStatus: this.warmupStatus,
        dailyPuzzle: this.cachedDailyPuzzle,
      },
      getSpeciesPortraitUrl,
      gadgetAccents: GADGET_SLOT_ACCENT,
      gadgetConciseEffect: GADGET_CONCISE_EFFECT,
    });

    this.lobbyLayer.innerHTML = rendered.html;

    if (savedInputState) {
      const restored = this.lobbyLayer.querySelector<HTMLInputElement>(
        `[data-ref="${savedInputState.ref}"]`,
      );
      if (restored) {
        restored.value = savedInputState.value;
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

    bindLobbyBladeEvents({
      lobbyLayer: this.lobbyLayer,
      profile,
      selection,
      onlineLobby,
      activeLoadout: rendered.activeLoadout,
      remainingStartCoins: rendered.remainingStartCoins,
      callbacks: this.callbacks,
      actions: {
        onEnterStaging: (mode) => {
          this.stagingOpen = true;
          this.selectedTitleMode = mode;
          if (mode === "online") {
            this.autoOpenedInviteDrawer = true;
            this.multiplayerOpen = true;
            this.shopOpen = false;
            this.loadoutOpen = false;
            this.callbacks.onRefreshPublicRooms?.();
          } else {
            this.multiplayerOpen = false;
          }
          if (mode === "gauntlet") {
            this.callbacks.onGameModeChange("gauntlet");
          }
          this.lastLobbySig = "";
          this.showLobby(profile, selection, onlineLobby);
        },
        onBackToTitle: () => {
          this.stagingOpen = false;
          this.multiplayerOpen = false;
          this.shopOpen = false;
          this.loadoutOpen = false;
          this.lastLobbySig = "";
          this.showLobby(profile, selection, onlineLobby);
        },
        onToggleRules: () => {
          this.rulesExpanded = !this.rulesExpanded;
          this.lastLobbySig = "";
          this.showLobby(profile, selection, onlineLobby);
        },
        onToggleLoadout: () => {
          this.stagingOpen = true;
          this.loadoutOpen = !this.loadoutOpen;
          if (this.loadoutOpen) {
            this.shopOpen = false;
          }
          this.lastLobbySig = "";
          this.showLobby(profile, selection, onlineLobby);
        },
        onCloseLoadout: () => {
          this.loadoutOpen = false;
          this.lastLobbySig = "";
          this.showLobby(profile, selection, onlineLobby);
        },
        onToggleMultiplayer: () => {
          this.autoOpenedInviteDrawer = true;
          this.stagingOpen = true;
          this.selectedTitleMode = "online";
          this.multiplayerOpen = !this.multiplayerOpen;
          if (this.multiplayerOpen) {
            this.callbacks.onRefreshPublicRooms?.();
          } else {
            this.multiplayerError = null;
          }
          this.lastLobbySig = "";
          this.showLobby(profile, selection, onlineLobby);
        },
        onToggleShop: () => {
          this.stagingOpen = true;
          this.shopOpen = !this.shopOpen;
          if (this.shopOpen) {
            this.loadoutOpen = false;
          }
          this.lastLobbySig = "";
          this.showLobby(profile, selection, onlineLobby);
        },
        onCloseShop: () => {
          this.shopOpen = false;
          this.lastLobbySig = "";
          this.showLobby(profile, selection, onlineLobby);
        },
        onOpenCodexDialog: () => {
          this.openCodex();
        },
        onOpenWarRoomDialog: (tab) => {
          this.openWarRoom(tab ?? "campaign");
        },
        onShowToast: (message, tone) => {
          this.showToast(message, tone);
        },
      },
    });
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

  private syncActiveRelicSynergyDom(isOnline: boolean): void {
    if (isOnline) {
      if (this.lastBlSynergySig !== "off") {
        this.lastBlSynergySig = "off";
        this.blSynergyEl.classList.add("cs-hidden");
      }
      return;
    }
    const prof = this.callbacks.onGetProfile?.() ?? this.latestLobbyProfile;
    const eq = prof?.equippedRelics ?? [];
    const sig = eq.join("|");
    if (sig === this.lastBlSynergySig) {
      return;
    }
    this.lastBlSynergySig = sig;
    const syns = resolveActiveRelicSynergies(eq);
    if (syns.length === 0) {
      this.blSynergyEl.classList.add("cs-hidden");
      return;
    }
    const topSyn = syns[0];
    if (!topSyn) {
      this.blSynergyEl.classList.add("cs-hidden");
      return;
    }
    const tip = syns.map((s) => `${s.name}: ${s.summary}`).join(" · ");
    this.blSynergyEl.style.setProperty("--syn-hud-color", topSyn.color);
    this.blSynergyEl.title = `Active Relic Set Synergy — ${tip}`;
    this.blSynergyEl.innerHTML = `<span class="cs-syn-hud-dot" aria-hidden="true">◆</span><span>${escapeHtml(topSyn.name.toUpperCase())}</span>`;
    this.blSynergyEl.classList.remove("cs-hidden");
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
      const mk = this.activePvEForgeLevels?.[gid as StandardGadgetId] ?? 1;
      sig += `|${gid}:${ch === null ? "i" : ch}:m${mk}`;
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
        const forgeTier = this.activePvEForgeLevels?.[gid as StandardGadgetId] ?? 1;
        const forgeCls = forgeTier >= 2 ? `cs-slot-mk${Math.min(5, forgeTier)}` : "";
        const forgePill =
          forgeTier >= 2
            ? `<span class="cs-slot-forge" aria-label="Forged Mark ${forgeTier}">Mk.${forgeTier}</span>`
            : "";
        let tooltipText = GADGET_SHORT_TOOLTIP[gid];
        if (forgeTier >= 2) {
          const fb = getForgeBonusForTier(forgeTier);
          const dmgPct = Math.round(fb.damageBonusPct * 100);
          const carvePct = Math.round(fb.carveBonusPct * 100);
          const statParts: string[] = [];
          if (gid === "mend_brew") {
            if (dmgPct > 0) statParts.push(`+${dmgPct}% Heal`);
          } else if (gid === "vine_grapple") {
            if (carvePct > 0) statParts.push(`+${carvePct}% Reach`);
          } else {
            if (dmgPct > 0) statParts.push(`+${dmgPct}% DMG`);
            if (carvePct > 0 && def.carveRadius > 0) {
              statParts.push(`+${carvePct}% Blast`);
            }
          }
          tooltipText = `${GADGET_SHORT_TOOLTIP[gid]} · ${fb.label}${statParts.length > 0 ? ` (${statParts.join(", ")})` : ""}`;
        }
        return `
          <button
            type="button"
            class="cs-dock-slot ${selected ? "cs-slot-active" : ""} ${depleted ? "cs-slot-empty" : ""} ${forgeCls}"
            style="--slot-accent:${GADGET_SLOT_ACCENT[gid]}"
            data-gadget="${gid}"
            data-tooltip="${escapeHtml(tooltipText)}"
            title="${escapeHtml(tooltipText)}"
            aria-label="${escapeHtml(def.name)}"
            ${depleted ? "disabled" : ""}
          >
            <span class="cs-slot-key">${escapeHtml(keyLabel)}</span>
            ${forgePill}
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

      const forgeTier = this.activePvEForgeLevels?.[gid as StandardGadgetId] ?? 1;
      const forgeBonus = forgeTier >= 2 ? getForgeBonusForTier(forgeTier) : null;
      const forgePillText = forgeBonus
        ? gid === "mend_brew"
          ? `Mk.${forgeTier} · +${Math.round(forgeBonus.damageBonusPct * 100)}% HEAL`
          : gid === "vine_grapple"
            ? `Mk.${forgeTier} · +${Math.round(forgeBonus.carveBonusPct * 100)}% REACH`
            : `Mk.${forgeTier} · +${Math.round(forgeBonus.damageBonusPct * 100)}% DMG`
        : "";
      const forgePillHtml = forgePillText
        ? `<span class="cs-armory-forge-pill cs-armory-mk${Math.min(5, forgeTier)}">${forgePillText}</span>`
        : "";
      const effDmg = Math.round(
        def.baseDamage * (1 + (forgeBonus?.damageBonusPct ?? 0)),
      );
      const effCarve =
        def.carveRadius > 0
          ? (def.carveRadius * (1 + (forgeBonus?.carveBonusPct ?? 0))).toFixed(1)
          : null;
      const statChips: string[] = [];
      if (gid === "mend_brew") {
        const effHeal = Math.round(
          (def.healAmount ?? 45) * (1 + (forgeBonus?.damageBonusPct ?? 0)),
        );
        statChips.push(
          `<span class="${forgeBonus ? "cs-astat-forged" : "cs-astat-heal"}">Heal +${effHeal} HP</span>`,
        );
        statChips.push(`<span>Free Action</span>`);
      } else if (gid === "vine_grapple") {
        const effReach = (18 * (1 + (forgeBonus?.carveBonusPct ?? 0))).toFixed(
          forgeBonus ? 1 : 0,
        );
        statChips.push(
          `<span class="${forgeBonus ? "cs-astat-forged" : "cs-astat-util"}">Zip ${effReach}m / Pull Pod</span>`,
        );
        statChips.push(`<span>Free Action</span>`);
      } else {
        const dmgLabel =
          def.subSporeCount && def.subSporeCount > 1
            ? `${effDmg}×${def.subSporeCount} DMG`
            : `${effDmg} DMG`;
        statChips.push(
          `<span class="${forgeBonus ? "cs-astat-forged" : ""}">${dmgLabel}</span>`,
        );
        if (effCarve) {
          statChips.push(
            `<span class="${forgeBonus ? "cs-astat-forged" : ""}">${effCarve}m Blast</span>`,
          );
        }
        statChips.push(
          `<span>${
            def.requiresDronePing
              ? "Homing"
              : gid === "burrow_bore"
                ? "Tunnel Drill"
                : !def.windAffected
                  ? "No Wind"
                  : "Wind Arc"
          }</span>`,
        );
      }

      return `
        <div class="cs-armory-card ${owned ? "cs-owned" : ""}">
          <div class="cs-armory-card-head">
            <span class="cs-armory-card-icon" style="--icon-accent:${GADGET_SLOT_ACCENT[gid]}">${getGadgetSvgIcon(gid, 28)}</span>
            <div class="cs-armory-card-titles">
              <strong>${escapeHtml(def.name)} ${forgePillHtml}</strong>
              <span>${chargeMeta}</span>
            </div>
          </div>
          <div class="cs-armory-stats">${statChips.join("")}</div>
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

    const localCritterForDraft = state.critters.find(
      (c) => c.id === localPlayerId,
    );
    const equippedMutCount = localCritterForDraft
      ? HARDPOINT_SLOTS.filter((s) => Boolean(localCritterForDraft.equipped[s])).length
      : 0;
    const apexDraftBanner =
      equippedMutCount >= 3
        ? `<div class="cs-draft-apex-strip cs-apex-lit">APEX HYBRID ACTIVE (${equippedMutCount}/4 Hardpoints · +10% Weapon Damage!)</div>`
        : `<div class="cs-draft-apex-strip">Evolution Progress: ${equippedMutCount}/4 Hardpoints · Reach 3 for APEX HYBRID (+10% DMG)</div>`;

    this.draftModal.innerHTML = `
      <div class="cs-modal-card cs-glass">
        <div class="cs-kicker">${state.phase === "ROUND_DRAFT" ? "ROUND INTERMISSION · EVOLUTION & ARMORY" : "EVO POD"}</div>
        <h2>Pick 1 Mutation</h2>
        ${apexDraftBanner}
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
    suppressForCampaign = false,
  ): void {
    if (state.phase !== "MATCH_OVER" || suppressForCampaign || this.campaignOverlay.isModalVisible()) {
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
    const isGauntlet = state.mode === "gauntlet";
    const localWon =
      !isFloodDraw &&
      localCritter !== undefined &&
      (((state.mode === "2v2" || isGauntlet) &&
        state.winnerTeam !== null &&
        localCritter.team === state.winnerTeam) ||
        (state.mode === "ffa" && state.winnerId === localCritter.id));

    const winnerCritter = state.critters.find((c) => c.id === state.winnerId);
    const kicker = isFloodDraw
      ? `ROUND ${state.maxRounds} CATACLYSM`
      : isGauntlet
        ? state.gauntlet?.bossDefeated
          ? "ARCHIPELAGO GAUNTLET CONQUERED · IRONBACK DEFEATED"
          : `ARCHIPELAGO GAUNTLET · STAGE ${state.gauntlet?.stageIndex ?? 1}/${state.gauntlet?.maxStages ?? 4}`
        : isFloodKo
          ? "ISLAND ENGULFED · MOST KOs WIN"
          : `SIEGE COMPLETE · ${state.maxRounds} ROUNDS`;
    const headline = isFloodDraw
      ? "ISLAND ENGULFED — NO WINNER!"
      : isGauntlet && localWon
        ? state.gauntlet?.bossDefeated
          ? "GAUNTLET CONQUERED!"
          : "VICTORY!"
        : localWon
          ? "VICTORY!"
          : (state.mode === "2v2" || isGauntlet) && state.winnerTeam
            ? isGauntlet
              ? "GAUNTLET DEFEAT"
              : `TEAM ${state.winnerTeam} WINS!`
            : winnerCritter
              ? `${winnerCritter.name} WINS!`
              : "MATCH COMPLETE";

    const winnerTag = isFloodKo
      ? "FLOOD CHAMPION · MOST KOs"
      : isGauntlet
        ? "GAUNTLET SQUAD"
        : "MATCH CHAMPION";
    let winnerSpotlightHtml = "";
    if (!isFloodDraw) {
      if ((state.mode === "2v2" || isGauntlet) && state.winnerTeam) {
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
          if (breakdown.alloyEarned && breakdown.alloyEarned > 0) {
            chips.push(
              `<span class="cs-essence-chip cs-essence-chip-alloy">+${breakdown.alloyEarned} Forge Alloy</span>`,
            );
          }
          if (breakdown.chestsEarned && breakdown.chestsEarned.length > 0) {
            for (const tier of breakdown.chestsEarned) {
              chips.push(
                `<span class="cs-essence-chip cs-essence-chip-chest">+1 ${escapeHtml(tier.toUpperCase())} CHEST</span>`,
              );
            }
          }
          if (breakdown.styleGradeId && (breakdown.stylePoints ?? 0) > 0) {
            chips.push(
              `<span class="cs-essence-chip cs-essence-chip-style">Style ${escapeHtml(breakdown.styleGradeId)} (${Math.round(breakdown.stylePoints ?? 0)} pts)</span>`,
            );
          }
          if (breakdown.newBestStyle) {
            chips.push(
              `<span class="cs-essence-chip cs-essence-chip-record">NEW BEST STYLE!</span>`,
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
                ${rankUp ? `<span class="cs-rankup-badge">RANK UP!</span>` : `<span>${Math.round(breakdown.rankAfter.progress * 100)}%</span>`}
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
                      `<span class="cs-ach-pill" title="${escapeHtml(ach.description)}">${getAchievementSvgIcon(ach.icon || ach.id, 14)}<span>${escapeHtml(ach.name)}</span><small>+${ach.rewardEssence}</small></span>`,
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
          <button type="button" class="cs-btn cs-btn-secondary" data-action="open-warroom-after-match">${(breakdown?.chestsEarned?.length ?? 0) > 0 ? "Open War Chests!" : breakdown?.rankBefore && breakdown?.rankAfter && breakdown.rankAfter.level > breakdown.rankBefore.level ? "Spend Talent Point!" : "War Room & Forge"}</button>
          <button type="button" class="cs-btn cs-btn-secondary" data-action="back-lobby">Lobby</button>
        </div>
      </div>
    `;

    this.matchOverModal
      .querySelector('[data-action="open-warroom-after-match"]')
      ?.addEventListener("click", () => {
        const targetTab =
          (breakdown?.chestsEarned?.length ?? 0) > 0
            ? "relics"
            : breakdown?.rankBefore &&
                breakdown?.rankAfter &&
                breakdown.rankAfter.level > breakdown.rankBefore.level
              ? "talents"
              : "forge";
        this.callbacks.onBackToLobby();
        this.openWarRoom(targetTab);
      });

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
