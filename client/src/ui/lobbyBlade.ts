import {
  BIOME_MAP_CATALOG,
  CAMPAIGN_STAR_MILESTONES,
  DEFAULT_STARTING_COINS,
  GADGET_CATALOG,
  GAME_TITLE,
  MAX_FORGE_TIER,
  MAX_LOADOUT_SLOTS,
  PLAYER_COLOR_PALETTE,
  ROUND_COUNT_CHOICES,
  SPECIES_CATALOG,
  SPECIES_IDS,
  SPECIES_SKILL_CATALOG,
  STANDARD_GADGET_IDS,
  computeCommanderLevel,
  computeCommanderPowerRating,
  computeSpeciesMastery,
  countSpentTalentPoints,
  getBountyDefinition,
  getCampaignMission,
  getForgeBonusForTier,
  getNextRecommendedCampaignMissionId,
  validateAndBuildStartingLoadout,
  type BotDifficulty,
  type GadgetId,
  type GameMode,
  type MapScaleChoice,
  type OverdriveGadgetId,
  type PublicRoomSummary,
  type RoundCountChoice,
  type SpeciesId,
  type StandardGadgetId,
  type ThemeId,
} from "@critter/shared";
import type { DailySiegePuzzleSpec } from "../game/dailySiegePuzzle.js";
import type { LobbyViewState } from "../net/gameClient.js";
import {
  COSMETIC_ACCENT_CATALOG,
  getPlayerRank,
  type PlayerProfile,
} from "../profile/progression.js";
import {
  getGadgetSvgIcon,
  getModeSvgIcon,
  getSpeciesSkillSvgIcon,
  getSpeciesTraitIcon,
  getUiIcon,
} from "./icons.js";
import { formatNumber, t } from "../i18n/index.js";

/** Subset of HudCallbacks needed by the Left-Blade Lobby renderer and event binder. */
export interface LobbyBladeCallbacks {
  onNameChange: (name: string) => void;
  onColorChange: (color: string) => void;
  onSelectSpecies: (species: SpeciesId) => void;
  onUnlockSpecies: (species: SpeciesId) => void;
  onUnlockCosmetic?: (cosmeticId: string) => void;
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
  onOpenCampaign?: () => void;
  onOpenWarRoom?: (tab?: "campaign" | "talents" | "forge" | "relics" | "bounties") => void;
  onOpenCodex?: () => void;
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
  onStartOnlineMatch: () => void;
  onLeaveRoom: () => void;
  onCopyInviteLink: () => void;
  onSetTutorialEnabled?: (enabled: boolean) => void;
  onOpenSettings?: () => void;
  onUiHover?: () => void;
  onUiTabSwitch?: () => void;
}

/** Local lobby selection state passed to {@link renderLobbyBladeHtml}. */
export interface LobbyBladeSelection {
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

/** Mode selected from Beat 1 Title Screen when entering Beat 2 Squad & Island Staging. */
export type TitleStageMode = "skirmish" | "gauntlet" | "online" | "daily";

/** Interactive drawer & transient network state held by HudController for the 2-Beat Lobby. */
export interface LobbyBladeViewFlags {
  stagingOpen?: boolean;
  selectedTitleMode?: TitleStageMode;
  rulesExpanded: boolean;
  multiplayerOpen: boolean;
  shopOpen: boolean;
  backupOpen?: boolean;
  loadoutOpen: boolean;
  exportedCodePreview?: string;
  publicRooms: readonly PublicRoomSummary[];
  publicRoomsError: string | null;
  multiplayerError: string | null;
  warmupStatus: {
    state: "idle" | "waking" | "ready" | "offline" | "mismatch";
    detail: string;
  };
  dailyPuzzle: DailySiegePuzzleSpec;
}

/** Helper actions exposed from HudController to {@link bindLobbyBladeEvents}. */
export interface LobbyBladeActions {
  onEnterStaging?: (mode: TitleStageMode) => void;
  onBackToTitle?: () => void;
  onToggleRules: () => void;
  onToggleLoadout: () => void;
  onCloseLoadout: () => void;
  onToggleMultiplayer: () => void;
  onToggleShop: () => void;
  onCloseShop: () => void;
  onToggleBackup?: () => void;
  onCloseBackup?: () => void;
  onOpenCodexDialog: () => void;
  onOpenWarRoomDialog?: (tab?: "campaign" | "talents" | "forge" | "relics" | "bounties") => void;
  onExportCodePreview?: (code: string) => void;
  onShowToast: (message: string, tone?: "info" | "success" | "error") => void;
}

/** Shared static species badge metadata for Lobby & HUD portraits. */
export const LOBBY_SPECIES_META: Readonly<
  Record<
    SpeciesId,
    { shortName: string; traitLabel: string; roleLabel: string; accent: string }
  >
> = {
  mole: { shortName: "Mole", traitLabel: "Seismic", roleLabel: "Excavator", accent: "#f97316" },
  norway_rat: { shortName: "Rat", traitLabel: "Barrage", roleLabel: "Skirmisher", accent: "#38bdf8" },
  badger: { shortName: "Badger", traitLabel: "Boulder", roleLabel: "Brawler", accent: "#22c55e" },
  glider_squirrel: { shortName: "Squirrel", traitLabel: "Updraft", roleLabel: "Skyrider", accent: "#fb7185" },
  hedgehog: { shortName: "Hedgehog", traitLabel: "Quills", roleLabel: "Sniper", accent: "#eab308" },
  armadillo: { shortName: "Armadillo", traitLabel: "Cannon", roleLabel: "Striker", accent: "#c084fc" },
};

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

const THEME_META: ReadonlyArray<{
  id: ThemeId;
  shortLabel: string;
  label: string;
  title: string;
  playstyleTag: string;
  mechanicName: string;
}> = (
  ["emerald_spire", "canyon_arch", "twin_pillars", "mountain_spine"] as const
).map((id) => {
  const spec = BIOME_MAP_CATALOG[id];
  return {
    id,
    shortLabel: spec.shortLabel,
    label: spec.displayName,
    title: `${spec.playstyleTag} — ${spec.mechanicName}: ${spec.mechanicSummary}`,
    playstyleTag: spec.playstyleTag,
    mechanicName: spec.mechanicName,
  };
});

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

const DEFAULT_LOADOUT_STARTERS: readonly GadgetId[] = [
  "gale_mortar",
  "quake_club",
  "vine_grapple",
];

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sanitizeHexColor(raw: string | null | undefined, fallback = "#38bdf8"): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed;
  }
  return /^#[0-9a-fA-F]{6}$/.test(fallback) ? fallback : "#38bdf8";
}

/** Result returned by {@link renderLobbyBladeHtml} including resolved loadout budget for event binding. */
export interface LobbyBladeRenderOutput {
  html: string;
  activeLoadout: GadgetId[];
  remainingStartCoins: number;
}

/**
 * Render the Plate-6 Live-3D Asymmetric Left-Blade Lobby HTML.
 * Leaves `>= 70%` of the sunlit 3D island & hero showcase wide open on the right,
 * presenting 4 chamfered primary mode buttons (`SKIRMISH`, `GAUNTLET`, `ONLINE CO-OP / PVP`, `DAILY SIEGE`),
 * 1-click Quick Match, 4-letter Room Code drawer, horizontal painted critter portrait strip, and Guild Codex trigger.
 */
export function renderLobbyBladeHtml(params: {
  profile: PlayerProfile;
  selection: LobbyBladeSelection;
  onlineLobby: LobbyViewState | null;
  flags: LobbyBladeViewFlags;
  getSpeciesPortraitUrl: (species: SpeciesId) => string;
  gadgetAccents: Readonly<Record<StandardGadgetId | OverdriveGadgetId, string>>;
  gadgetConciseEffect: Readonly<Record<StandardGadgetId | OverdriveGadgetId, string>>;
}): LobbyBladeRenderOutput {
  const {
    profile,
    selection,
    onlineLobby,
    flags,
    getSpeciesPortraitUrl,
    gadgetAccents,
    gadgetConciseEffect,
  } = params;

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
    selection.startingLoadout ?? DEFAULT_LOADOUT_STARTERS,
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
    const meta = LOBBY_SPECIES_META[id];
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
            ? `<span class="cs-sp-chip">${getSpeciesTraitIcon(id, 12)}<span>${escapeHtml(meta.traitLabel)}</span></span>`
            : `<button type="button" class="cs-sp-unlock" data-unlock-species="${id}" ${canAfford ? "" : "disabled"}>${getUiIcon("lock", 11)}<span>${def.unlockCost}</span>${getUiIcon("essence", 11)}</button>`
        }
      </div>
    `;
  }).join("");

  const themePillsHtml = THEME_META.map(
    (t) => `
      <button type="button" class="cs-chip-btn ${activeTheme === t.id ? "cs-active" : ""}" data-theme="${t.id}" title="${escapeHtml(t.title)}" ${isHost ? "" : "disabled"}>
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

  const isOnlineLoadoutPreview =
    isOnlineRoom ||
    flags.multiplayerOpen ||
    flags.selectedTitleMode === "online";

  const loadoutBarIconsHtml = activeLoadout
    .map((gid) => {
      const mk = isOnlineLoadoutPreview
        ? 1
        : (profile.forgeLevels?.[gid as StandardGadgetId] ?? 1);
      return `
      <span class="cs-loadout-icon-chip ${mk >= 2 ? `cs-loadout-mk${Math.min(5, mk)}` : ""}" style="--icon-accent:${gadgetAccents[gid]}" title="${escapeHtml(GADGET_CATALOG[gid].name)}${mk >= 2 ? ` (Forged Mk.${mk})` : ""}">
        ${getGadgetSvgIcon(gid, 18)}
      </span>
    `;
    })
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
        ? `EQUIPPED · ${def.shopCost} ${getUiIcon("coin", 12)}`
        : `${def.shopCost} ${getUiIcon("coin", 12)}`;
    const forgeTier = isOnlineLoadoutPreview
      ? 1
      : (profile.forgeLevels?.[gid] ?? 1);
    const forgeBonus = forgeTier >= 2 ? getForgeBonusForTier(forgeTier) : null;
    const forgePillHtml = forgeBonus
      ? `<span class="cs-loadout-forge-pill cs-lmk${Math.min(5, forgeTier)}">Mk.${forgeTier}</span>`
      : "";
    const effDmg = Math.round(
      def.baseDamage * (1 + (forgeBonus?.damageBonusPct ?? 0)),
    );
    const effCarve =
      def.carveRadius > 0
        ? (def.carveRadius * (1 + (forgeBonus?.carveBonusPct ?? 0))).toFixed(1)
        : null;
    const statLine =
      gid === "mend_brew"
        ? `Heal +${Math.round((def.healAmount ?? 45) * (1 + (forgeBonus?.damageBonusPct ?? 0)))} HP · Free`
        : gid === "vine_grapple"
          ? `Zip ${(18 * (1 + (forgeBonus?.carveBonusPct ?? 0))).toFixed(forgeBonus ? 1 : 0)}m · Free`
          : `${def.subSporeCount && def.subSporeCount > 1 ? `${effDmg}×${def.subSporeCount}` : effDmg} DMG${effCarve ? ` · ${effCarve}m` : ""}`;

    return `
      <button
        type="button"
        class="cs-loadout-card ${isSelected ? "cs-selected" : ""} ${isStarter ? "cs-starter" : ""}"
        data-loadout-gadget="${gid}"
        ${disabled ? "disabled" : ""}
      >
        <div class="cs-loadout-card-top">
          <span class="cs-loadout-card-icon" style="--icon-accent:${gadgetAccents[gid]}">${getGadgetSvgIcon(gid, 28)}</span>
          <span class="cs-loadout-card-name">${escapeHtml(def.name)}</span>
          ${forgePillHtml}
        </div>
        <div class="cs-loadout-stat-line ${forgeBonus ? "cs-stat-forged" : ""}">${escapeHtml(statLine)}</div>
        <div class="cs-loadout-card-desc">${escapeHtml(gadgetConciseEffect[gid])}</div>
        <div class="cs-loadout-card-foot">
          <span class="cs-loadout-charges">${chargeLabel}</span>
          <span class="cs-loadout-price">${priceLabel}</span>
        </div>
      </button>
    `;
  }).join("");

  const totalForgeMk = STANDARD_GADGET_IDS.reduce(
    (sum, g) => sum + Math.max(1, Math.min(MAX_FORGE_TIER, profile.forgeLevels?.[g] ?? 1)),
    0,
  );
  const maxForgeMk = STANDARD_GADGET_IDS.length * MAX_FORGE_TIER;
  const forgePromoCardHtml = `
    <button type="button" class="cs-loadout-card cs-loadout-forge-cta" data-action="open-warroom-forge">
      <div class="cs-loadout-card-top">
        <span class="cs-loadout-card-icon" style="--icon-accent:#f59e0b">${getUiIcon("armory", 24)}</span>
        <span class="cs-loadout-card-name">Pip's Siege Forge</span>
      </div>
      <div class="cs-loadout-stat-line cs-stat-forged">${totalForgeMk}/${maxForgeMk} Mk · ${profile.alloy ?? 0} Alloy</div>
      <div class="cs-loadout-card-desc">${isOnlineLoadoutPreview ? "Fair PvP · Forged 3D rune skins still display!" : "Temper weapons Mk.II–V for PvE power & 3D runes."}</div>
      <div class="cs-loadout-card-foot">
        <span class="cs-loadout-charges">WAR ROOM</span>
        <span class="cs-loadout-price">Open Forge →</span>
      </div>
    </button>
  `;

  const loadoutDrawerHtml = flags.loadoutOpen
    ? `
      <aside class="cs-loadout-drawer cs-glass">
        <div class="cs-loadout-head">
          <span class="cs-loadout-title">Starting Loadout</span>
          <div class="cs-loadout-head-right">
            <span class="cs-coin-badge">${getUiIcon("coin", 13)}<span>${remainingStartCoins}/${DEFAULT_STARTING_COINS}</span></span>
            <button type="button" class="cs-mini-pill-btn" data-action="reset-loadout">Reset</button>
            <button type="button" class="cs-close-btn" data-action="close-loadout" aria-label="Close Loadout Customizer">×</button>
          </div>
        </div>
        <div class="cs-shop-sub">${isOnlineLoadoutPreview ? "Fair Online PvP: Base weapon stats active. Unspent Siege Coins carry into Round 1!" : "Unspent Siege Coins carry straight into Round 1! Forged Mk.II–V bonuses active in PvE."}</div>
        <div class="cs-loadout-grid">${loadoutCardsHtml}${forgePromoCardHtml}</div>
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
  const minPlayersToStart = activeMode === "gauntlet" ? 1 : 2;
  const canLaunchOnline =
    isOnlineRoom &&
    onlineLobby.connected &&
    onlineLobby.players.length >= minPlayersToStart &&
    (!supportsReadyCheck || allHumansReady);
  const waitingOnLabels = unreadyHumans.map((p) =>
    p.id === onlineLobby?.playerId ? "You" : p.name,
  );
  const warmupDefaultText =
    flags.warmupStatus.state === "ready"
      ? "Online server ready"
      : flags.warmupStatus.state === "waking"
        ? "Waking online server..."
        : flags.warmupStatus.state === "mismatch"
          ? "Server outdated — redeploy required"
          : "Online server unreachable";
  const warmupPillHtml =
    flags.warmupStatus.state !== "idle"
      ? `<div class="cs-warmup-pill" data-ref="warmup-pill" data-state="${flags.warmupStatus.state}"><span class="cs-warmup-dot" aria-hidden="true"></span><span data-ref="warmup-text">${escapeHtml(flags.warmupStatus.detail || warmupDefaultText)}</span></div>`
      : "";
  const roomAlertPillHtml =
    flags.warmupStatus.state === "mismatch" ||
    flags.warmupStatus.state === "offline"
      ? warmupPillHtml
      : "";
  const multiplayerErrorHtml = flags.multiplayerError
    ? `<div class="cs-mp-error" data-ref="mp-error" role="alert">${escapeHtml(flags.multiplayerError)}</div>`
    : "";

  const publicRoomsListHtml =
    flags.publicRooms.length > 0
      ? flags.publicRooms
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
      : flags.publicRoomsError
        ? `<div class="cs-rb-empty cs-rb-error" data-ref="rb-error" role="alert">${escapeHtml(flags.publicRoomsError)}</div>`
        : `<div class="cs-rb-empty">No open public lobbies yet. Use Quick Match or create a Public room!</div>`;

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
              <img class="cs-roster-avatar" src="${getSpeciesPortraitUrl(p.species)}" alt="${escapeHtml(SPECIES_CATALOG[p.species].name)}" style="border-color:${sanitizeHexColor(p.color)}" />
              <span class="cs-roster-name">${escapeHtml(p.name)}${p.id === onlineLobby.hostId ? ` ${getUiIcon("essence", 11)}` : ""}</span>
              <span class="cs-roster-species">${escapeHtml(LOBBY_SPECIES_META[p.species].shortName)}</span>
              ${activeMode === "2v2" || activeMode === "gauntlet" ? `<span class="cs-team-chip">T${p.team === 0 ? "A" : "B"}</span>` : ""}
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
                  ? `<button type="button" class="cs-host-act-btn" data-transfer-host="${escapeHtml(p.id)}" title="Promote to Host"><svg viewBox="0 0 14 14" width="12" height="12" aria-hidden="true"><polygon points="7,1.2 8.8,4.9 12.9,5.5 9.9,8.3 10.6,12.4 7,10.5 3.4,12.4 4.1,8.3 1.1,5.5 5.2,4.9" fill="currentColor"/></svg></button>
                     <button type="button" class="cs-host-act-btn cs-danger-pill" data-kick-player="${escapeHtml(p.id)}" title="Kick Player"><svg viewBox="0 0 14 14" width="12" height="12" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg></button>`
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
              ? `<button type="button" class="cs-btn cs-btn-secondary ${localReady ? "cs-btn-open" : ""}" data-action="toggle-ready" ${onlineLobby.connected ? "" : "disabled"}>${localReady ? escapeHtml(t("lobby.staging.ready_done")) : escapeHtml(t("lobby.staging.ready_up"))}</button>`
              : ""
          }
          ${
            isHost
              ? `<button type="button" class="cs-btn cs-btn-primary cs-btn-full" data-action="start-online" ${canLaunchOnline ? "" : "disabled"}>${
                  onlineLobby.players.length < minPlayersToStart
                    ? minPlayersToStart === 1
                      ? `Need 1+ Player (${onlineLobby.players.length})`
                      : escapeHtml(t("lobby.staging.need_players", { count: onlineLobby.players.length }))
                    : supportsReadyCheck && !allHumansReady
                      ? escapeHtml(t("lobby.staging.waiting_ready", { ready: readyHumanCount, total: connectedHumans.length }))
                      : escapeHtml(t("lobby.staging.launch", { count: onlineLobby.players.length }))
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
    : flags.multiplayerOpen
      ? `
      <div class="cs-mp-drawer">
        ${warmupPillHtml}
        ${multiplayerErrorHtml}
        <button type="button" class="cs-btn cs-btn-primary cs-btn-full" data-action="quick-play">${getModeSvgIcon("quick_match", 15)}<span>Quick Match (Auto-Join)</span></button>
        <div class="cs-mp-create-row">
          <button type="button" class="cs-btn cs-btn-secondary cs-btn-full" data-action="create-room">Create Room</button>
          <button type="button" class="cs-mini-pill-btn ${activeIsPublic ? "cs-vis-public" : ""}" data-action="toggle-visibility" title="List room in Public Open Lobbies">${activeIsPublic ? "Public" : "Private"}</button>
        </div>
        <div class="cs-join-row cs-join-row-3">
          <input type="text" maxlength="4" class="cs-input cs-code-input" data-ref="join-code" placeholder="CODE" value="${escapeHtml(selection.joinCodeInput)}" aria-label="4-Letter Room Code" />
          <button type="button" class="cs-btn cs-btn-secondary" data-action="join-room">Join</button>
          <button type="button" class="cs-btn cs-btn-secondary" data-action="spectate-room" title="Watch room as live Spectator">Watch</button>
        </div>
        <div class="cs-room-browser">
          <div class="cs-rb-head">
            <span>Open Lobbies (${flags.publicRooms.length})</span>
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
      const meta = LOBBY_SPECIES_META[id];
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
    const safeHex = sanitizeHexColor(cosmetic.hex);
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

  const shopDrawerHtml = flags.shopOpen
    ? `
      <aside class="cs-shop-drawer cs-glass">
        <div class="cs-shop-head">
          <span class="cs-shop-head-title">${getUiIcon("essence", 16)}<span>Essence Shop</span><strong class="cs-shop-bal">${profile.essence} Ess</strong></span>
          <button type="button" class="cs-close-btn" data-action="close-shop" aria-label="Close Shop">×</button>
        </div>
        <div class="cs-shop-sub">Unlockable Critters</div>
        <div class="cs-shop-list">${unlockableSpeciesHtml}</div>
        <div class="cs-shop-sub">Cosmetic Aura Accents</div>
        <div class="cs-shop-list">${cosmeticCardsHtml}</div>
        <div class="cs-shop-forge-cta">
          <span>Want to temper Mk.II–V weapons or open War Chests?</span>
          <button type="button" class="cs-btn cs-btn-secondary cs-btn-full" data-action="open-warroom-forge">Open War Room &amp; Siege Forge →</button>
        </div>
      </aside>
    `
    : "";

  const dailyPuzzle = flags.dailyPuzzle;
  const dailyThemeMeta = THEME_META.find((t) => t.id === dailyPuzzle.theme);
  const dailySpeciesMeta = LOBBY_SPECIES_META[dailyPuzzle.playerSpecies];

  const activeSpecDef = SPECIES_CATALOG[profile.selectedSpecies];
  const activeSkillDef = SPECIES_SKILL_CATALOG[activeSpecDef.skillId];
  const activeSpecMeta = LOBBY_SPECIES_META[profile.selectedSpecies];
  const activeThemeMeta =
    THEME_META.find((t) => t.id === activeTheme) ?? THEME_META[0];
  const activeRoundsMeta =
    ROUND_COUNT_META.find((c) => c.id === activeMaxRounds) ?? ROUND_COUNT_META[1];
  const activeDiffMeta =
    BOT_DIFFICULTY_META.find((d) => d.id === activeBotDifficulty) ??
    BOT_DIFFICULTY_META[1];
  const selectedTitleMode: TitleStageMode =
    flags.selectedTitleMode ??
    (isOnlineRoom || flags.multiplayerOpen
      ? "online"
      : activeMode === "gauntlet"
        ? "gauntlet"
        : "skirmish");
  const showRulesBody = flags.rulesExpanded || isOnlineRoom;
  const modeLabel = (activeMode ?? "ffa").toUpperCase();
  const rulesSummary =
    !isOnlineRoom && selectedTitleMode === "gauntlet"
      ? `4 Islands · Boss Siege · ${activeBots ?? 3} ${activeDiffMeta?.label ?? "Tactical"}`
      : !isOnlineRoom && selectedTitleMode === "daily"
        ? `${dailyThemeMeta?.shortLabel ?? "Spire"} · Fixed Seed · Par ${dailyPuzzle.turnParGold ?? 3}T/${dailyPuzzle.turnParSilver ?? 5}T/${dailyPuzzle.turnParBronze ?? 7}T`
        : `${activeThemeMeta?.shortLabel ?? "Emerald"} · ${activeRoundsMeta?.label ?? "5 Rds"} · ${modeLabel} · ${activeBots ?? 3} ${activeDiffMeta?.label ?? "Tactical"}`;

  const hpBarPct = Math.round(
    Math.min(100, Math.max(25, (activeSpecDef.baseHp / 150) * 100)),
  );
  const spdBarPct = Math.round(
    Math.min(100, Math.max(25, (activeSpecDef.moveSpeed / 5.0) * 100)),
  );
  const jmpBarPct = Math.round(
    Math.min(100, Math.max(25, (activeSpecDef.jumpImpulse / 12.2) * 100)),
  );

  const completedMissionRecs = Object.values(
    profile.campaign?.completedMissions ?? {},
  );
  const campaignClearedCount = completedMissionRecs.length;
  let campaignTotalStars = 0;
  for (const rec of completedMissionRecs) {
    campaignTotalStars += Math.min(3, Math.max(0, rec.stars));
  }
  const cmdLevelInfo = computeCommanderLevel(
    profile.xp ?? 0,
    campaignTotalStars,
  );
  const cmdPowerRating = computeCommanderPowerRating({
    commanderLevel: cmdLevelInfo.level,
    totalStars: campaignTotalStars,
    talentRanks: profile.talentRanks,
    forgeLevels: profile.forgeLevels,
    unlockedRelics: profile.unlockedRelics,
    equippedRelics: profile.equippedRelics,
  });
  const todayUtc = new Date().toISOString().slice(0, 10);
  const dailySupplyReady =
    (profile.dailySupply?.lastClaimDate ?? "") !== todayUtc ? 1 : 0;
  const playerRank = getPlayerRank(profile.xp ?? 0);
  const rankProgressPct = Math.round(cmdLevelInfo.progress * 100);
  const heroMasteryInfo = computeSpeciesMastery(
    profile.selectedSpecies,
    profile.speciesXp?.[profile.selectedSpecies] ?? 0,
  );
  const equippedRelicsCount = (profile.equippedRelics ?? []).length;
  const highestForgeMark = Math.max(
    1,
    ...Object.values(profile.forgeLevels ?? {}).filter(
      (n): n is number => typeof n === "number" && Number.isFinite(n),
    ),
  );
  const unspentTalentPts = Math.max(
    0,
    cmdLevelInfo.totalTalentPointsEarned -
      countSpentTalentPoints(profile.talentRanks ?? {}),
  );
  const ownedChestCount =
    (profile.chests?.bronze ?? 0) +
    (profile.chests?.silver ?? 0) +
    (profile.chests?.gold ?? 0) +
    (profile.chests?.mythic ?? 0);
  const claimableBountyCount = (profile.bounties ?? []).filter((b) => {
    const def = getBountyDefinition(b.id);
    return def !== null && !b.claimed && b.progress >= def.target;
  }).length;
  const claimedMilestones = new Set(profile.campaign?.claimedStarMilestones ?? []);
  const claimableMilestoneCount = CAMPAIGN_STAR_MILESTONES.filter(
    (m) =>
      campaignTotalStars >= m.starsRequired &&
      !claimedMilestones.has(m.starsRequired),
  ).length;
  const warRoomAlertCount =
    unspentTalentPts +
    ownedChestCount +
    claimableBountyCount +
    claimableMilestoneCount +
    dailySupplyReady;
  const nextCampaignMission =
    campaignClearedCount > 0
      ? getCampaignMission(
          getNextRecommendedCampaignMissionId(
            Object.keys(profile.campaign?.completedMissions ?? {}),
          ),
        )
      : null;
  const campaignSubText = nextCampaignMission
    ? `Next: ${nextCampaignMission.act}.${nextCampaignMission.indexInAct} ${nextCampaignMission.title} · ${campaignTotalStars}/72 Stars`
    : t("title.mode.campaign_sub", {
        cleared: campaignClearedCount,
        stars: campaignTotalStars,
      });
  const completedMissionMap = profile.campaign?.completedMissions ?? {};
  const actLiberationPipsHtml = ([1, 2, 3, 4] as const)
    .map((actNum) => {
      const liberated = Boolean(completedMissionMap[`m${actNum}_6`]);
      const started = [1, 2, 3, 4, 5, 6].some((idx) =>
        Boolean(completedMissionMap[`m${actNum}_${idx}`]),
      );
      const cls = liberated
        ? "cs-act-liberated"
        : started
          ? "cs-act-active"
          : "";
      return `<span class="cs-title-act-pip ${cls}"></span>`;
    })
    .join("");
  const isOnlineStaging =
    isOnlineRoom || flags.multiplayerOpen || selectedTitleMode === "online";
  const showStagingPanel =
    Boolean(flags.stagingOpen) ||
    isOnlineRoom ||
    flags.multiplayerOpen ||
    flags.shopOpen ||
    flags.loadoutOpen;

  const crestSvg = `
    <svg class="cs-title-crest" viewBox="0 0 120 44" width="96" height="36" aria-hidden="true">
      <defs>
        <linearGradient id="cs-wood-crest" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#4e3422"/>
          <stop offset="100%" stop-color="#291a10"/>
        </linearGradient>
        <linearGradient id="cs-brass-rim" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#f0cb7e"/>
          <stop offset="50%" stop-color="#d4a14e"/>
          <stop offset="100%" stop-color="#8b6220"/>
        </linearGradient>
      </defs>
      <path d="M10 10 L60 4 L110 10 L102 36 L60 41 L18 36 Z" fill="url(#cs-wood-crest)" stroke="url(#cs-brass-rim)" stroke-width="2.2"/>
      <path d="M18 14 L60 9 L102 14 L96 32 L60 36 L24 32 Z" fill="none" stroke="rgba(212,161,78,0.45)" stroke-width="1"/>
      <circle cx="22" cy="15" r="2" fill="#f0cb7e"/>
      <circle cx="98" cy="15" r="2" fill="#f0cb7e"/>
      <path d="M46 28 L74 14 M74 28 L46 14" stroke="#f0cb7e" stroke-width="2.2" stroke-linecap="round"/>
      <circle cx="60" cy="21" r="6.5" fill="#171d2a" stroke="#d4a14e" stroke-width="1.8"/>
      <path d="M56 21 L60 16.5 L64 21 L60 25.5 Z" fill="#e84b5a"/>
    </svg>
  `;

  const nineSliceCornersHtml = `
    <span class="cs-9slice-corner cs-9slice-tl" aria-hidden="true"></span>
    <span class="cs-9slice-corner cs-9slice-tr" aria-hidden="true"></span>
    <span class="cs-9slice-corner cs-9slice-bl" aria-hidden="true"></span>
    <span class="cs-9slice-corner cs-9slice-br" aria-hidden="true"></span>
  `;

  const titleBeatHtml = `
    <div class="cs-title-stage" data-ref="lobby-blade" data-lobby-beat="title">
      <header class="cs-title-header">
        ${crestSvg}
        <p class="cs-title-eyebrow">${escapeHtml(t("title.eyebrow"))}</p>
        <h1 class="cs-title-wordmark">${escapeHtml(GAME_TITLE.toUpperCase())}</h1>
        <div class="cs-title-divider" aria-hidden="true">
          <span class="cs-title-divider-line"></span>
          <span class="cs-title-divider-gem">◆</span>
          <span class="cs-title-divider-line"></span>
        </div>
      </header>

      <nav class="cs-title-rail" aria-label="Main Menu">
        <div class="cs-title-rail-tier" role="group" aria-label="Game Modes">
          <button type="button" class="cs-title-cmd cs-title-cmd-campaign" data-action="open-campaign" data-mode-cta="campaign">
            <span class="cs-title-cmd-ptr" aria-hidden="true">▸</span>
            <span class="cs-title-cmd-copy">
              <span class="cs-title-cmd-label-row">
                <span class="cs-title-cmd-label">${escapeHtml(t("title.mode.campaign"))}</span>
                <span class="cs-title-act-pips" aria-hidden="true" title="Acts I–IV Liberation Progress">${actLiberationPipsHtml}</span>
              </span>
              <span class="cs-title-cmd-sub">${escapeHtml(campaignSubText)}</span>
            </span>
          </button>
          <button type="button" class="cs-title-cmd" data-action="enter-staging" data-stage-mode="skirmish" data-mode-cta="skirmish">
            <span class="cs-title-cmd-ptr" aria-hidden="true">▸</span>
            <span class="cs-title-cmd-copy">
              <span class="cs-title-cmd-label">${escapeHtml(t("title.mode.skirmish"))}</span>
              <span class="cs-title-cmd-sub">${escapeHtml(t("title.mode.skirmish_sub", { theme: activeThemeMeta?.shortLabel ?? "Emerald", mode: modeLabel }))}</span>
            </span>
          </button>
          <button type="button" class="cs-title-cmd" data-action="enter-staging" data-stage-mode="gauntlet" data-mode-cta="gauntlet">
            <span class="cs-title-cmd-ptr" aria-hidden="true">▸</span>
            <span class="cs-title-cmd-copy">
              <span class="cs-title-cmd-label">${escapeHtml(t("title.mode.gauntlet"))}</span>
              <span class="cs-title-cmd-sub">${escapeHtml(t("title.mode.gauntlet_sub"))}</span>
            </span>
          </button>
          <button type="button" class="cs-title-cmd" data-action="enter-staging" data-stage-mode="online" data-mode-cta="online">
            <span class="cs-title-cmd-ptr" aria-hidden="true">▸</span>
            <span class="cs-title-cmd-copy">
              <span class="cs-title-cmd-label">${escapeHtml(t("title.mode.online"))}</span>
              <span class="cs-title-cmd-sub">${escapeHtml(t("title.mode.online_sub"))}</span>
            </span>
          </button>
          <button type="button" class="cs-title-cmd" data-action="enter-staging" data-stage-mode="daily" data-mode-cta="daily">
            <span class="cs-title-cmd-ptr" aria-hidden="true">▸</span>
            <span class="cs-title-cmd-copy">
              <span class="cs-title-cmd-label">${escapeHtml(t("title.mode.daily"))}</span>
              <span class="cs-title-cmd-sub">${escapeHtml(t("title.mode.daily_sub", { species: dailySpeciesMeta.shortName, theme: dailyThemeMeta?.shortLabel ?? "Spire" }))}</span>
            </span>
          </button>
        </div>

        <div class="cs-title-rail-tier cs-title-rail-tier-mid">
          <button type="button" class="cs-title-cmd cs-title-cmd-accent" data-action="quick-match">
            <span class="cs-title-cmd-ptr" aria-hidden="true">▸</span>
            <span class="cs-title-cmd-copy">
              <span class="cs-title-cmd-label">${escapeHtml(t("title.utility.quick_match").toUpperCase())}</span>
              <span class="cs-title-cmd-sub">Instant Auto-Queue</span>
            </span>
          </button>
        </div>

        <div class="cs-title-rail-sep" aria-hidden="true"></div>

        <div class="cs-title-rail-tier cs-title-rail-utility">
          <button type="button" class="cs-title-cmd cs-title-cmd-util" data-action="open-warroom">
            <span class="cs-title-cmd-ptr" aria-hidden="true">▸</span>
            <span class="cs-title-cmd-label">${escapeHtml(t("title.utility.warroom"))}</span>
            ${warRoomAlertCount > 0 ? `<span class="cs-wr-badge-alert">${warRoomAlertCount}</span>` : ""}
          </button>
          <button type="button" class="cs-title-cmd cs-title-cmd-util" data-action="open-codex">
            <span class="cs-title-cmd-ptr" aria-hidden="true">▸</span>
            <span class="cs-title-cmd-label">${escapeHtml(t("title.utility.codex"))}</span>
          </button>
          <button type="button" class="cs-title-cmd cs-title-cmd-util" data-action="toggle-shop">
            <span class="cs-title-cmd-ptr" aria-hidden="true">▸</span>
            <span class="cs-title-cmd-label">${escapeHtml(t("title.utility.shop"))}</span>
            <span class="cs-title-cmd-meta">${getUiIcon("essence", 13)} ${escapeHtml(formatNumber(profile.essence))}</span>
          </button>
          <button type="button" class="cs-title-cmd cs-title-cmd-util" data-action="open-settings">
            <span class="cs-title-cmd-ptr" aria-hidden="true">▸</span>
            <span class="cs-title-cmd-label">${escapeHtml(t("title.utility.settings"))}</span>
          </button>
        </div>
      </nav>

      <footer class="cs-title-meta-foot">
        <button type="button" class="cs-title-rank-label cs-title-rank-btn" data-action="open-warroom-talents" title="Open Commander Talents &amp; Species Mastery">Lv.${cmdLevelInfo.level} · ${escapeHtml(cmdLevelInfo.title)} · PWR ${cmdPowerRating}</button>
        <span class="cs-title-hero-caption">${escapeHtml(activeSpecDef.name)} (${escapeHtml(profile.displayName)})</span>
      </footer>
    </div>
  `;

  const stagingPrimaryActionHtml = isOnlineRoom
    ? ""
    : selectedTitleMode === "online" || flags.multiplayerOpen
      ? `
        <div class="cs-staging-mode-banner">
          <span class="cs-staging-mode-title">${escapeHtml(t("title.mode.online"))}</span>
          <button type="button" class="cs-mini-pill-btn" data-action="quick-match">${getModeSvgIcon("quick_match", 14)}<span>${escapeHtml(t("title.utility.quick_match"))}</span></button>
        </div>
      `
      : selectedTitleMode === "gauntlet"
        ? (() => {
            const gauntletClears = profile.careerStats?.gauntletClears ?? 0;
            const bossDefeats = profile.careerStats?.bossDefeats ?? 0;
            return `
              <div class="cs-staging-launch-row">
                <button type="button" class="cs-btn cs-btn-primary cs-btn-full cs-launch-cta" data-action="start-gauntlet" data-mode-cta="gauntlet" data-start="true">
                  ${getModeSvgIcon("gauntlet", 18)}<span>${escapeHtml(t("title.mode.gauntlet"))} · LAUNCH</span>
                </button>
              </div>
              <div class="cs-gauntlet-stage-card" aria-label="4-Stage Archipelago Gauntlet Preview">
                <div class="cs-daily-stage-head">
                  <strong>4-Island Escalating Boss Siege</strong>
                  <span>+1 Silver Chest on Clear</span>
                </div>
                <div class="cs-gauntlet-steps">
                  <span>1. Emerald</span><span>→</span><span>2. Canyon</span><span>→</span><span>3. Pillars</span><span>→</span><strong class="cs-gauntlet-boss-step">4. Dreadnought</strong>
                </div>
                <div class="cs-daily-stage-foot">
                  <span>Keep Mutations Across Stages · PvE Build Active</span>
                  <strong>${gauntletClears} Clears · ${bossDefeats} Boss KOs</strong>
                </div>
              </div>
            `;
          })()
        : selectedTitleMode === "daily"
          ? (() => {
              const parGold = dailyPuzzle.turnParGold ?? 3;
              const parSilver = dailyPuzzle.turnParSilver ?? 5;
              const parBronze = dailyPuzzle.turnParBronze ?? 7;
              const dailyGolds = profile.careerStats?.dailyGoldMedals ?? 0;
              const dailyWins = profile.careerStats?.dailyWins ?? 0;
              return `
                <div class="cs-staging-launch-row">
                  <button type="button" class="cs-btn cs-btn-primary cs-btn-full cs-launch-cta" data-action="play-daily-puzzle" data-mode-cta="daily" data-start="true">
                    ${getModeSvgIcon("daily", 18)}<span>${escapeHtml(t("title.mode.daily"))} · ${escapeHtml(dailySpeciesMeta.shortName)}</span>
                  </button>
                </div>
                <div class="cs-daily-stage-card" aria-label="Today's Daily Siege Challenge">
                  <div class="cs-daily-stage-head">
                    <strong>${escapeHtml(dailyPuzzle.title)}</strong>
                    <span>${escapeHtml(dailyPuzzle.dateKey)}</span>
                  </div>
                  <div class="cs-daily-stage-pars">
                    <span class="cs-par-gold">Gold ≤ ${parGold}T (+100 Ess · +1 Chest)</span>
                    <span class="cs-par-silver">Silver ≤ ${parSilver}T</span>
                    <span class="cs-par-bronze">Bronze ≤ ${parBronze}T</span>
                  </div>
                  <div class="cs-daily-stage-foot">
                    <span>Hero: ${escapeHtml(dailySpeciesMeta.shortName)} · ${escapeHtml(dailyThemeMeta?.shortLabel ?? "Spire")} · Fixed Seed</span>
                    <strong>${dailyGolds > 0 ? `${dailyGolds} Gold · ${dailyWins} Clears` : `${dailyWins} Career Clears`}</strong>
                  </div>
                </div>
              `;
            })()
          : `
            <div class="cs-staging-launch-row">
              <button type="button" class="cs-btn cs-btn-primary cs-btn-full cs-launch-cta" data-action="play-sandbox" data-mode-cta="skirmish" data-start="true">
                ${getModeSvgIcon("skirmish", 18)}<span>LAUNCH ${escapeHtml(t("title.mode.skirmish"))}</span>
              </button>
            </div>
          `;

  const stagingBeatHtml = `
    <div class="cs-dock-wrap" data-lobby-beat="staging">
      <div class="cs-left-dock cs-left-blade cs-staging-panel cs-glass" data-ref="lobby-blade">
        ${nineSliceCornersHtml}
        <header class="cs-dock-head">
          <div class="cs-brand">
            ${
              isOnlineRoom
                ? `<div class="cs-brand-mark" aria-hidden="true">${crestSvg}</div>`
                : `<button type="button" class="cs-back-title-btn" data-action="back-to-title" aria-label="${escapeHtml(t("title.utility.back_to_modes"))}">← ${escapeHtml(t("title.utility.back_to_modes"))}</button>`
            }
            <h1 class="cs-title">${escapeHtml(t("lobby.staging.roster"))}</h1>
          </div>
          <div class="cs-head-badges">
            <button type="button" class="cs-rank-pill cs-rank-pill-btn" data-action="open-warroom-talents" title="Commander Lv.${cmdLevelInfo.level}: ${escapeHtml(cmdLevelInfo.title)} · PWR ${cmdPowerRating} (Click to open War Room &amp; Talents)">
              <span>Lv.${cmdLevelInfo.level} · PWR ${cmdPowerRating}</span>
              <div class="cs-rank-xp-track"><div class="cs-rank-xp-fill" style="width:${rankProgressPct}%"></div></div>
            </button>
            <div class="cs-essence-pill" title="Siege Essence · Rank ${playerRank.level}">
              ${getUiIcon("essence", 14)}<strong>${profile.essence}</strong>
            </div>
          </div>
        </header>

        ${stagingPrimaryActionHtml}
        ${multiplayerDrawerHtml}

        <div class="cs-species-strip-wrap">
          <div class="cs-species-grid cs-species-strip">${speciesTilesHtml}</div>
        </div>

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
            <div class="cs-biome-tactic-line" style="font-size:12px;opacity:0.86;padding:2px 0 6px;color:#e6dcc8;" title="${escapeHtml(activeThemeMeta?.title ?? "")}">
              <strong>${escapeHtml(activeThemeMeta?.playstyleTag ?? "Classic Coastal Siege")}</strong> · ${escapeHtml(activeThemeMeta?.mechanicName ?? "Windmill Crossfire")}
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
                <button type="button" class="cs-chip-btn ${activeMode === "gauntlet" ? "cs-active" : ""}" data-mode="gauntlet" ${isHost ? "" : "disabled"}>Gauntlet</button>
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
          <button type="button" class="cs-loadout-toggle ${flags.loadoutOpen ? "cs-active" : ""}" data-action="toggle-loadout">
            ${getUiIcon("armory", 15)}<span>${escapeHtml(t("lobby.staging.loadout", { count: STANDARD_GADGET_IDS.length }))}</span>
          </button>
        </div>

        <footer class="cs-dock-footer">
          <div class="cs-id-row">
            <input type="text" maxlength="18" class="cs-input cs-name-input" data-ref="player-name" value="${escapeHtml(profile.displayName)}" placeholder="Name" aria-label="Player Name" />
            <div class="cs-swatches">${colorSwatchesHtml}</div>
          </div>
          <div class="cs-footer-actions">
            <button type="button" class="cs-shop-toggle cs-codex-trigger-btn" data-action="open-codex" title="Open Shattered Archipelago Guild Codex">
              ${getModeSvgIcon("codex", 14)}<span>${escapeHtml(t("title.utility.codex"))}</span>
            </button>
            <button type="button" class="cs-shop-toggle ${flags.shopOpen ? "cs-active" : ""}" data-action="toggle-shop">
              ${getUiIcon("essence", 14)}<span>${escapeHtml(t("title.utility.shop"))}</span>${canAffordAnything ? `<span class="cs-essence-avail">${escapeHtml(String(profile.essence))}</span>` : ""}
            </button>
            <button type="button" class="cs-shop-toggle cs-settings-lobby-btn" data-action="open-settings" title="Graphics, Audio, Controls, Accessibility &amp; Backup Settings" aria-label="Open Settings">
              ${getUiIcon("settings", 14)}<span>${escapeHtml(t("title.utility.settings"))}</span>
            </button>
          </div>
        </footer>
      </div>

      ${loadoutDrawerHtml}
      ${shopDrawerHtml}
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
      <div class="cs-hero-stage-rpg-row ${isOnlineStaging ? "cs-rpg-pvp-fair" : ""}">
        ${
          isOnlineStaging
            ? `<span>FAIR PVP · Equalized Stats</span><span>Cosmetic Showcase</span>`
            : `<span>Mastery Lv.${heroMasteryInfo.level}/10</span><span>${equippedRelicsCount}/3 Relics · Mk.${highestForgeMark}</span>`
        }
      </div>
      <div class="cs-hero-stage-foot">
        ${
          selectedTitleMode === "daily"
            ? `<span>Daily Siege · ${escapeHtml(dailyThemeMeta?.shortLabel ?? "Spire")}</span><span>Fixed Seed · ${escapeHtml(dailySpeciesMeta.shortName)}</span>`
            : selectedTitleMode === "gauntlet"
              ? `<span>Archipelago Gauntlet</span><span>4-Stage Boss Siege</span>`
              : `<span>${escapeHtml(activeThemeMeta?.label ?? "Emerald Spire")}</span><span>${modeLabel} · ${escapeHtml(activeRoundsMeta?.label ?? "5 Rds")}</span>`
        }
      </div>
    </div>
  `;

  const html = `
    <div class="cs-title-scrim ${showStagingPanel ? "cs-title-scrim-staging" : ""}" aria-hidden="true"></div>
    <div class="cs-lobby-safezone" data-aaa-hud-safezone="true">
      ${showStagingPanel ? stagingBeatHtml : titleBeatHtml}
    </div>
  `;

  return { html, activeLoadout, remainingStartCoins };
}

/**
 * Bind all Left-Blade Lobby interactive events cleanly onto `lobbyLayer`.
 */
export function bindLobbyBladeEvents(params: {
  lobbyLayer: HTMLElement;
  profile: PlayerProfile;
  selection: LobbyBladeSelection;
  onlineLobby: LobbyViewState | null;
  activeLoadout: readonly GadgetId[];
  remainingStartCoins: number;
  callbacks: LobbyBladeCallbacks;
  actions: LobbyBladeActions;
}): void {
  const {
    lobbyLayer,
    profile,
    selection,
    onlineLobby,
    activeLoadout,
    remainingStartCoins,
    callbacks,
    actions,
  } = params;

  const toggleRulesBtn = lobbyLayer.querySelector('[data-action="toggle-rules"]');
  toggleRulesBtn?.addEventListener("click", () => {
    callbacks.onUiTabSwitch?.();
    actions.onToggleRules();
  });

  if (callbacks.onUiHover) {
    const hoverCb = callbacks.onUiHover;
    lobbyLayer
      .querySelectorAll(
        ".cs-btn, .cs-title-cmd, .cs-title-rank-btn, .cs-blade-mode-btn, .cs-sp-tile, .cs-daily-puzzle-btn, .cs-loadout-toggle, .cs-shop-toggle",
      )
      .forEach((el) => {
        el.addEventListener("pointerenter", () => hoverCb());
      });
  }

  const nameInput = lobbyLayer.querySelector(
    '[data-ref="player-name"]',
  ) as HTMLInputElement | null;
  if (nameInput) {
    nameInput.addEventListener("change", () => {
      callbacks.onNameChange(nameInput.value);
    });
  }

  const codeInput = lobbyLayer.querySelector(
    '[data-ref="join-code"]',
  ) as HTMLInputElement | null;
  if (codeInput) {
    codeInput.addEventListener("input", () => {
      codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z]/g, "");
      selection.joinCodeInput = codeInput.value;
    });
  }

  lobbyLayer
    .querySelectorAll<HTMLButtonElement>("[data-color]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const hex = btn.dataset.color;
        if (hex) callbacks.onColorChange(hex);
      });
    });

  lobbyLayer
    .querySelectorAll<HTMLButtonElement>("[data-theme]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const theme = btn.dataset.theme as ThemeId | undefined;
        if (theme) callbacks.onThemeChange(theme);
      });
    });

  lobbyLayer
    .querySelectorAll<HTMLButtonElement>("[data-map-scale]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const mapScale = btn.dataset.mapScale as MapScaleChoice | undefined;
        if (mapScale) callbacks.onMapScaleChange?.(mapScale);
      });
    });

  lobbyLayer
    .querySelectorAll<HTMLButtonElement>("[data-max-rounds]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const parsed = Number(btn.dataset.maxRounds);
        if (parsed === 3 || parsed === 5 || parsed === 7 || parsed === 10) {
          callbacks.onMaxRoundsChange?.(parsed);
        }
      });
    });

  lobbyLayer
    .querySelectorAll<HTMLButtonElement>("[data-mode]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.mode as GameMode | undefined;
        if (mode) callbacks.onGameModeChange(mode);
      });
    });

  lobbyLayer
    .querySelectorAll<HTMLButtonElement>("[data-bots]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const count = Number(btn.dataset.bots);
        if (Number.isInteger(count)) callbacks.onBotCountChange(count);
      });
    });

  lobbyLayer
    .querySelectorAll<HTMLButtonElement>("[data-bot-difficulty]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const diff = btn.dataset.botDifficulty as BotDifficulty | undefined;
        if (diff) callbacks.onBotDifficultyChange?.(diff);
      });
    });

  lobbyLayer
    .querySelectorAll<HTMLButtonElement>("[data-unlock-species]")
    .forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const sp = btn.dataset.unlockSpecies as SpeciesId | undefined;
        if (sp) callbacks.onUnlockSpecies(sp);
      });
    });

  lobbyLayer
    .querySelectorAll<HTMLDivElement>("[data-species-card]")
    .forEach((card) => {
      const activate = (): void => {
        const sp = card.dataset.speciesCard as SpeciesId | undefined;
        if (sp && profile.unlockedSpecies.includes(sp)) {
          callbacks.onSelectSpecies(sp);
        }
      };
      card.addEventListener("click", activate);
      card.addEventListener("keydown", (e) => {
        if (e.target !== card) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          activate();
        }
      });
    });

  lobbyLayer
    .querySelectorAll<HTMLButtonElement>("[data-unlock-cosmetic]")
    .forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const cid = btn.dataset.unlockCosmetic;
        if (cid) callbacks.onUnlockCosmetic?.(cid);
      });
    });

  lobbyLayer
    .querySelectorAll<HTMLDivElement>("[data-cosmetic-card]")
    .forEach((card) => {
      const activate = (): void => {
        const cid = card.dataset.cosmeticCard;
        if (!cid || !profile.unlockedCosmetics.includes(cid)) return;
        const def = COSMETIC_ACCENT_CATALOG.find((c) => c.id === cid);
        if (def) callbacks.onColorChange(def.hex);
      };
      card.addEventListener("click", activate);
      card.addEventListener("keydown", (e) => {
        if (e.target !== card) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          activate();
        }
      });
    });

  lobbyLayer
    .querySelectorAll<HTMLButtonElement>("[data-loadout-gadget]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const gid = btn.dataset.loadoutGadget as GadgetId | undefined;
        if (!gid || gid === "gale_mortar") return;
        if (activeLoadout.includes(gid)) {
          const nextLoadout = activeLoadout.filter((id) => id !== gid);
          callbacks.onStartingLoadoutChange?.(nextLoadout);
        } else {
          const def = GADGET_CATALOG[gid];
          if (
            activeLoadout.length < MAX_LOADOUT_SLOTS &&
            def.shopCost <= remainingStartCoins
          ) {
            const nextLoadout = [...activeLoadout, gid];
            callbacks.onStartingLoadoutChange?.(nextLoadout);
          }
        }
      });
    });

  lobbyLayer
    .querySelectorAll<HTMLButtonElement>("[data-tutorial-toggle]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.dataset.tutorialToggle === "on";
        callbacks.onSetTutorialEnabled?.(next);
      });
    });

  lobbyLayer
    .querySelector('[data-action="toggle-loadout"]')
    ?.addEventListener("click", () => actions.onToggleLoadout());
  lobbyLayer
    .querySelector('[data-action="close-loadout"]')
    ?.addEventListener("click", () => actions.onCloseLoadout());
  lobbyLayer
    .querySelector('[data-action="reset-loadout"]')
    ?.addEventListener("click", () => {
      callbacks.onStartingLoadoutChange?.([...DEFAULT_LOADOUT_STARTERS]);
    });

  const isTitleBeat = Boolean(
    lobbyLayer.querySelector('[data-lobby-beat="title"]'),
  );
  if (isTitleBeat) {
    const titleModes: readonly TitleStageMode[] = [
      "skirmish",
      "gauntlet",
      "online",
      "daily",
    ];
    for (const mode of titleModes) {
      const btn = lobbyLayer.querySelector<HTMLButtonElement>(
        `[data-mode-cta="${mode}"]`,
      );
      btn?.addEventListener("click", () => {
        callbacks.onUiTabSwitch?.();
        actions.onEnterStaging?.(mode);
      });
    }
  }
  lobbyLayer
    .querySelectorAll<HTMLButtonElement>('[data-action="enter-staging"]')
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        callbacks.onUiTabSwitch?.();
        const mode = (btn.dataset.stageMode ?? "skirmish") as TitleStageMode;
        actions.onEnterStaging?.(mode);
      });
    });

  lobbyLayer
    .querySelector('[data-action="back-to-title"]')
    ?.addEventListener("click", () => {
      callbacks.onUiTabSwitch?.();
      actions.onBackToTitle?.();
    });

  lobbyLayer
    .querySelector('[data-action="toggle-mp"]')
    ?.addEventListener("click", () => actions.onToggleMultiplayer());
  lobbyLayer
    .querySelector('[data-action="toggle-shop"]')
    ?.addEventListener("click", () => actions.onToggleShop());
  lobbyLayer
    .querySelector('[data-action="close-shop"]')
    ?.addEventListener("click", () => actions.onCloseShop());
  lobbyLayer
    .querySelector('[data-action="open-settings"]')
    ?.addEventListener("click", () => callbacks.onOpenSettings?.());
  lobbyLayer
    .querySelector('[data-action="open-codex"]')
    ?.addEventListener("click", () => {
      actions.onOpenCodexDialog();
      callbacks.onOpenCodex?.();
    });

  lobbyLayer
    .querySelector('[data-action="play-daily-puzzle"]')
    ?.addEventListener("click", () => callbacks.onPlayDailyPuzzle?.());

  lobbyLayer
    .querySelector('[data-action="play-sandbox"]')
    ?.addEventListener("click", () => callbacks.onPlaySandbox());

  lobbyLayer
    .querySelector('[data-action="start-gauntlet"]')
    ?.addEventListener("click", () => {
      if (callbacks.onStartGauntlet) {
        callbacks.onStartGauntlet();
      } else {
        callbacks.onGameModeChange("gauntlet");
        callbacks.onPlaySandbox();
      }
    });

  const activeMode = onlineLobby ? onlineLobby.gameMode : selection.gameMode;
  lobbyLayer
    .querySelector('[data-action="quick-match"]')
    ?.addEventListener("click", () => {
      if (callbacks.onQuickMatch) {
        callbacks.onQuickMatch(activeMode);
      } else {
        callbacks.onQuickPlay?.();
      }
    });

  lobbyLayer
    .querySelector('[data-action="quick-play"]')
    ?.addEventListener("click", () => {
      if (callbacks.onQuickMatch) {
        callbacks.onQuickMatch(activeMode);
      } else {
        callbacks.onQuickPlay?.();
      }
    });

  lobbyLayer
    .querySelector('[data-action="create-room"]')
    ?.addEventListener("click", () => callbacks.onCreateRoom());

  lobbyLayer
    .querySelector('[data-action="toggle-visibility"]')
    ?.addEventListener("click", () => {
      const cur = onlineLobby
        ? Boolean(onlineLobby.isPublic)
        : Boolean(selection.isPublic);
      callbacks.onPublicVisibilityChange?.(!cur);
    });

  lobbyLayer
    .querySelector('[data-action="join-room"]')
    ?.addEventListener("click", () => {
      const code = codeInput?.value ?? selection.joinCodeInput;
      callbacks.onJoinRoom(code);
    });

  lobbyLayer
    .querySelector('[data-action="spectate-room"]')
    ?.addEventListener("click", () => {
      const code = codeInput?.value ?? selection.joinCodeInput;
      callbacks.onSpectateRoom?.(code);
    });

  lobbyLayer
    .querySelector('[data-action="refresh-rooms"]')
    ?.addEventListener("click", () => {
      callbacks.onRefreshPublicRooms?.();
    });

  lobbyLayer
    .querySelectorAll<HTMLButtonElement>("[data-browser-join]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const code = btn.dataset.browserJoin;
        if (code) callbacks.onJoinRoom(code);
      });
    });

  lobbyLayer
    .querySelectorAll<HTMLButtonElement>("[data-browser-watch]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const code = btn.dataset.browserWatch;
        if (code) callbacks.onSpectateRoom?.(code);
      });
    });

  lobbyLayer
    .querySelector('[data-action="toggle-ready"]')
    ?.addEventListener("click", () => {
      const me = onlineLobby?.players.find((p) => p.id === onlineLobby.playerId);
      callbacks.onSetReady?.(!me?.ready);
    });

  lobbyLayer
    .querySelectorAll<HTMLButtonElement>("[data-kick-player]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = btn.dataset.kickPlayer;
        if (pid) callbacks.onKickPlayer?.(pid);
      });
    });

  lobbyLayer
    .querySelectorAll<HTMLButtonElement>("[data-transfer-host]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = btn.dataset.transferHost;
        if (pid) callbacks.onTransferHost?.(pid);
      });
    });

  lobbyLayer
    .querySelector('[data-action="open-campaign"]')
    ?.addEventListener("click", () => {
      callbacks.onUiTabSwitch?.();
      if (actions.onOpenWarRoomDialog) {
        actions.onOpenWarRoomDialog("campaign");
      } else {
        callbacks.onOpenCampaign?.();
      }
    });

  lobbyLayer
    .querySelector('[data-action="open-warroom-talents"]')
    ?.addEventListener("click", () => {
      callbacks.onUiTabSwitch?.();
      if (actions.onOpenWarRoomDialog) {
        actions.onOpenWarRoomDialog("talents");
      } else {
        callbacks.onOpenWarRoom?.("talents");
      }
    });

  lobbyLayer
    .querySelector('[data-action="open-warroom-forge"]')
    ?.addEventListener("click", () => {
      callbacks.onUiTabSwitch?.();
      if (actions.onOpenWarRoomDialog) {
        actions.onOpenWarRoomDialog("forge");
      } else {
        callbacks.onOpenWarRoom?.("forge");
      }
    });

  lobbyLayer
    .querySelector('[data-action="open-warroom"]')
    ?.addEventListener("click", () => {
      callbacks.onUiTabSwitch?.();
      const defaultTab =
        (profile.chests?.bronze ?? 0) +
          (profile.chests?.silver ?? 0) +
          (profile.chests?.gold ?? 0) +
          (profile.chests?.mythic ?? 0) >
        0
          ? "relics"
          : "talents";
      if (actions.onOpenWarRoomDialog) {
        actions.onOpenWarRoomDialog(defaultTab);
      } else {
        callbacks.onOpenWarRoom?.(defaultTab);
      }
    });

  lobbyLayer
    .querySelector('[data-action="start-online"]')
    ?.addEventListener("click", () => callbacks.onStartOnlineMatch());
  lobbyLayer
    .querySelector('[data-action="leave-room"]')
    ?.addEventListener("click", () => callbacks.onLeaveRoom());
  lobbyLayer
    .querySelector('[data-action="copy-invite"]')
    ?.addEventListener("click", () => callbacks.onCopyInviteLink());
}
