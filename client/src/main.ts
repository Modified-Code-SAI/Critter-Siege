import "./styles/base.css";
import "./styles/lobby.css";
import "./styles/hud.css";
import "./styles/modals.css";
import "./styles/campaign.css";
import "./styles/responsive.css";
import * as THREE from "three";
import {
  EMOTE_CATALOG,
  GADGET_CATALOG,
  GAUNTLET_MAX_STAGES,
  SDF_DIMS,
  SPECIES_CATALOG,
  SPECIES_SKILL_CATALOG,
  SdfWorld,
  buildCampaignMatchConfig,
  clamp,
  computeCritterStats,
  computeGrappleReach,
  getCampaignMission,
  getForgeBonusForTier,
  getGauntletStageSpec,
  getNextRecommendedCampaignMissionId,
  isEnemyCritter,
  isUtilityGadget,
  resolveStyleGrade,
  sampleGrappleTarget,
  type BallisticArcMode,
  type BossState,
  type BotDifficulty,
  type CampaignDifficulty,
  type CampaignMissionSpec,
  type CarveOp,
  type CritterState,
  type EmoteId,
  type EngineEvent,
  type GadgetId,
  type GameMode,
  type MapScaleChoice,
  type MatchConfig,
  type MatchState,
  type MutationId,
  type OverdriveGadgetId,
  type RoundCountChoice,
  type SpeciesId,
  type StandardGadgetId,
  type ThemeId,
  type Vec3,
} from "@critter/shared";
import { SarcasticAnnouncer } from "./audio/announcer.js";
import { deriveMusicGameplayContext } from "./audio/musicContextMapper.js";
import { SynthAudio, type MusicGameplayContext } from "./audio/synthAudio.js";
import { CameraRig, type CameraMode } from "./game/cameraRig.js";
import {
  computeAimDirection,
  computeArcModeToggleAim,
  computeCompassState,
  computeInitialTurnYaw,
  findNearestEnemyId,
  resolveUtilityGadget,
} from "./game/combatActionController.js";
import { evaluateCountdownCue } from "./game/countdownCue.js";
import {
  buildDailySiegePuzzle,
  evaluateDailyPuzzleMedal,
  type DailySiegePuzzleSpec,
} from "./game/dailySiegePuzzle.js";
import { projectDroneMarkers } from "./game/droneProjection.js";
import {
  computeTabletopGadgetAim,
  resolveTabletopCursorTarget,
} from "./game/tabletopAim.js";
import {
  stepGrappleAnim,
  type GrappleAnimState,
} from "./game/grappleAnimation.js";
import { GamepadController } from "./game/gamepadController.js";
import {
  DEFAULT_AIM_POWER,
  InputController,
  isEditableTarget,
  isInstantFireGadget,
} from "./game/inputController.js";
import { LocalMovementController } from "./game/localMovementController.js";
import { MatchEventDispatcher } from "./game/matchEventDispatcher.js";
import {
  ChipcamController,
  MatchReplayRecorder,
  ReplayPlaybackController,
  decodeReplayFromUrlHash,
  encodeReplayToUrlHash,
  type CompactMatchReplay,
  type ReplayProgress,
} from "./game/replaySystem.js";
import {
  buildScatterPlaybackState,
  computeScatterBombletPoses,
  type ScatterPlaybackState,
} from "./game/scatterPlayback.js";
import {
  ShotPlaybackController,
  type BoreCapsuleState,
  type KoComedyTriggerParams,
  type KoComedyTriggerResult,
} from "./game/shotPlaybackController.js";
import {
  isShotVisualFreezeActive,
  resolveCritterVisualState,
} from "./game/shotVisualFreeze.js";
import {
  TrajectoryPreview,
  type TrajectoryCursorTarget,
} from "./game/trajectoryPreview.js";
import {
  shouldFreezeSoloTurnClock,
  TutorialStore,
  type TutorialBannerCommand,
} from "./game/tutorialCoach.js";
import { GameClient, type LobbyViewState } from "./net/gameClient.js";
import {
  NO_WS_SERVER_TOAST,
  WS_SERVER_STORAGE_KEY,
  buildInviteUrl,
  getInvalidServerParam,
  normalizeServerWsUrl,
  readRoomCodeFromUrl,
  resolveCustomServerUrl,
  resolveWsUrl,
  type ResolveWsUrlOptions,
} from "./net/serverUrl.js";
import { ServerWarmupController } from "./net/serverWarmup.js";
import {
  COSMETIC_ACCENT_CATALOG,
  ProgressionStore,
  type PlayerProfile,
} from "./profile/progression.js";
import {
  SettingsStore,
  type UserSettings,
} from "./profile/settingsStore.js";
import { BossRenderer } from "./scene/bossRenderer.js";
import { CritterRig, disposeSharedCritterTextures } from "./scene/critterMesh.js";
import { CritterRigSync } from "./scene/critterRigSync.js";
import {
  EnvironmentProps,
  type CollapsedPropInfo,
} from "./scene/environmentProps.js";
import { FoliageCardField } from "./scene/foliageCards.js";
import { KoComedyDirector } from "./scene/koComedyScenarios.js";
import { LobbyShowcaseController } from "./scene/lobbyShowcaseController.js";
import {
  clearModelCache,
  loadSpeciesModel,
  preloadAllPropModels,
} from "./scene/modelLoader.js";
import { TerrainRenderer } from "./scene/terrainRenderer.js";
import { VfxSystem, type DroneBeaconInput } from "./scene/vfx.js";
import { disposeSharedGlowTexture } from "./scene/vfxShared.js";
import { WorldScene, getThemeAtmosphere } from "./scene/worldScene.js";
import {
  AdaptiveQualityGovernor,
  getGraphicsPreset,
  type GraphicsQuality,
} from "./scene/graphicsConfig.js";
import {
  DEFAULT_STARTING_LOADOUT,
  HudController,
  type FloatingPopupTier,
  type GauntletStageClearedSummary,
  type LobbySelectionState,
  type MatchEssenceBreakdown,
  type VisualSoundCueDirection,
} from "./ui/hud.js";
import {
  SettingsModal,
  applyAccessibilitySettingsToDom,
} from "./ui/settingsModal.js";
import { TouchControls } from "./ui/touchControls.js";

/** Diagnostic snapshot returned by `window.inspectGame()` when `?agent=1` is enabled. */
export interface AgentGameInspection {
  mode: string;
  phase: string | null;
  round: number;
  gauntletStage: number | null;
  hasBoss: boolean;
  bossPhase: number | null;
  bossHp: number | null;
  bossTelegraphCount: number;
  intactBridges: number;
  watchtowerCount: number;
  foliageCards: number;
  hudWordCount: number;
  hudCoverageRatio: number;
  fps: number;
  drawCalls: number;
  triangles: number;
  effectivePixelRatio: number;
  quality: GraphicsQuality;
  settings: UserSettings;
  matchId: string | null;
  seed: number | null;
  roomCode: string | null;
  runtimeErrors?: string[];
  audioStats?: {
    initialized: boolean;
    unlocked: boolean;
    triggeredSfxCount: number;
  };
  sceneFidelity?: {
    meshCount: number;
    instancedMeshCount: number;
    skinnedMeshCount: number;
    glbPropOrRigCount: number;
    visibleUcxCount: number;
    heroGlbReady: boolean;
    cameraPos: [number, number, number];
    heroCenterpiecePos?: [number, number, number];
    heroCenterpieceYaw?: number;
    firstWaterfallTop?: [number, number, number];
    firstWaterfallNormal?: [number, number, number];
    firstGeyserPos?: [number, number, number];
  };
  critterPositions: Array<{
    id: string;
    name: string;
    species: string;
    team: string | null;
    alive: boolean;
    hp: number;
    braced: boolean;
    x: number;
    y: number;
    z: number;
  }>;
}

declare global {
  interface Window {
    inspectGame?: () => AgentGameInspection;
    stepGame?: (ms: number) => void;
    loadSceneBookmark?: (name: string) => void;
    setQaCamera?: (
      pos: [number, number, number] | null,
      lookAt?: [number, number, number],
    ) => void;
    setQaHudHidden?: (hidden: boolean) => void;
  }
}

export {
  WS_SERVER_STORAGE_KEY,
  buildInviteUrl,
  buildScatterPlaybackState,
  computeScatterBombletPoses,
  normalizeServerWsUrl,
  resolveCustomServerUrl,
  resolveWsUrl,
  type ResolveWsUrlOptions,
  type ScatterPlaybackState,
};

/** Compute the normalized directional sun vector matching a biome theme's atmosphere preset. */
export function getThemeSunDirection(theme: ThemeId): THREE.Vector3 {
  const { sunOffset } = getThemeAtmosphere(theme);
  return new THREE.Vector3(sunOffset.x, sunOffset.y, sunOffset.z).normalize();
}

const GADGET_COLORS: Record<StandardGadgetId | OverdriveGadgetId, number> = {
  gale_mortar: 0xffa73b,
  quake_club: 0xf43f5e,
  vine_grapple: 0x34d399,
  spore_burst: 0xf59e0b,
  burrow_bore: 0xf97316,
  seeker_firefly: 0x38f5ff,
  gravity_mine: 0xa855f7,
  shock_magnet: 0x60a5fa,
  tactical_nuke: 0xbef264,
  mend_brew: 0x22c55e,
  napalm_bomb: 0xff5a1f,
  thunder_barrage: 0x38bdf8,
  meteor_swarm: 0xf97316,
  singularity_rift: 0xc084fc,
  acorn_nuke: 0xfacc15,
};

const WORLD_SPAN_X = SDF_DIMS.nx * SDF_DIMS.voxelSize;
const WORLD_SPAN_Z = SDF_DIMS.nz * SDF_DIMS.voxelSize;
const WORLD_CENTER_X = WORLD_SPAN_X * 0.5;
const WORLD_CENTER_Z = WORLD_SPAN_Z * 0.5;
const SHORELINE_BORE_THROTTLE_MS = 250;
const MUSIC_CONTEXT_FLOAT_EPSILON = 0.02;

function hasMusicContextChanged(
  prev: MusicGameplayContext | null,
  next: MusicGameplayContext,
): boolean {
  if (!prev) {
    return true;
  }
  return (
    prev.mood !== next.mood ||
    prev.theme !== next.theme ||
    prev.round !== next.round ||
    prev.maxRounds !== next.maxRounds ||
    prev.isMyTurn !== next.isMyTurn ||
    prev.isCharging !== next.isCharging ||
    prev.isShotFlight !== next.isShotFlight ||
    prev.isDroneView !== next.isDroneView ||
    prev.isShowdown !== next.isShowdown ||
    prev.overdriveActive !== next.overdriveActive ||
    prev.bossPhase !== next.bossPhase ||
    prev.isGauntlet !== next.isGauntlet ||
    prev.weatherMode !== next.weatherMode ||
    prev.lightingMood !== next.lightingMood ||
    Math.abs(prev.chargePower - next.chargePower) >= MUSIC_CONTEXT_FLOAT_EPSILON ||
    Math.abs(prev.hpRatio - next.hpRatio) >= MUSIC_CONTEXT_FLOAT_EPSILON ||
    Math.abs(prev.windSpeed - next.windSpeed) >= MUSIC_CONTEXT_FLOAT_EPSILON ||
    Math.abs(prev.waterLevel - next.waterLevel) >= MUSIC_CONTEXT_FLOAT_EPSILON ||
    Math.abs(prev.floodIntensity - next.floodIntensity) >= MUSIC_CONTEXT_FLOAT_EPSILON ||
    Math.abs((prev.subterraneanEnclosed ?? 0) - (next.subterraneanEnclosed ?? 0)) >=
      MUSIC_CONTEXT_FLOAT_EPSILON
  );
}

function isRemoteWsUrl(wsUrl: string): boolean {
  try {
    const parsed = new URL(wsUrl);
    const host = parsed.hostname.toLowerCase();
    return (
      host !== "localhost" &&
      host !== "127.0.0.1" &&
      host !== "::1" &&
      host !== "[::1]"
    );
  } catch {
    return false;
  }
}

function isMatchingBoreCapsule(
  op: CarveOp,
  cap: BoreCapsuleState,
): boolean {
  if (op.shape !== "capsule" || !op.end) {
    return false;
  }
  return (
    Math.abs(op.radius - cap.radius) < 0.05 &&
    Math.hypot(
      op.center.x - cap.center.x,
      op.center.y - cap.center.y,
      op.center.z - cap.center.z,
    ) < 0.15 &&
    Math.hypot(
      op.end.x - cap.end.x,
      op.end.y - cap.end.y,
      op.end.z - cap.end.z,
    ) < 0.15
  );
}

/**
 * Top-level Critter Siege browser application orchestrating 3D SDF island rendering,
 * sculpted critters, 4-mode camera rig, Hold-to-Stretch aiming, Shot Cam playback,
 * WebAudio synthesis, progression, and Sandbox + WebSocket multiplayer.
 */
class CritterSiegeApp {
  private readonly appContainer: HTMLElement;
  private readonly hudRoot: HTMLElement;

  private readonly worldScene: WorldScene;
  private readonly cameraRig: CameraRig;
  private readonly vfx: VfxSystem;
  private readonly trajectoryPreview: TrajectoryPreview;
  private readonly audio: SynthAudio;
  private readonly announcer: SarcasticAnnouncer;
  private readonly progression: ProgressionStore;
  private readonly settingsStore: SettingsStore;
  private readonly settingsModal: SettingsModal;
  private readonly unsubscribeSettings: () => void;
  private readonly tutorialStore = new TutorialStore();
  private readonly hud: HudController;
  private readonly gameClient: GameClient;
  private readonly input: InputController;
  private readonly gamepad = new GamepadController();
  private readonly touchControls: TouchControls;

  private readonly rigSync = new CritterRigSync();
  private readonly movement = new LocalMovementController();
  private readonly serverWarmup = new ServerWarmupController();
  private readonly chipcam = new ChipcamController();
  private readonly replayRecorder = new MatchReplayRecorder();
  private replayController: ReplayPlaybackController | null = null;
  private replayProgress: ReplayProgress | null = null;
  private lastCompletedReplay: CompactMatchReplay | null = null;
  private teamPingBeacon: {
    position: Vec3;
    expiresAtMs: number;
    label: string;
  } | null = null;
  private readonly shotController: ShotPlaybackController;
  private readonly eventDispatcher: MatchEventDispatcher;
  private readonly lobbyShowcase: LobbyShowcaseController;
  private readonly koComedy: KoComedyDirector;

  private activeWorld: SdfWorld;
  private terrainRenderer: TerrainRenderer;
  private readonly environmentProps: EnvironmentProps;
  private readonly adaptiveGovernor = new AdaptiveQualityGovernor();
  private readonly foliageCards: FoliageCardField;
  private readonly bossRenderer: BossRenderer;
  private qaShowcaseBoss: BossState | null = null;
  private activeWorldKey = "";
  private lastMatchRound = 0;
  private lastObservedBossPhase = 0;
  private lastOverdriveAnnouncedRound = -1;
  private lastChargeInSweetSpot = false;
  private lastTurnWindX = Number.NaN;
  private lastTurnWindZ = Number.NaN;
  private appliedCarveCount = 0;
  private lastShorelineWaterLevel = 1.8;
  private lastShorelineBakeMs = 0;
  private shorelineDirty = false;
  private shadowFocusPos: Vec3 = { x: WORLD_CENTER_X, y: 8, z: WORLD_CENTER_Z };
  private musicUnlocked = false;
  private lastMusicContext: MusicGameplayContext | null = null;
  private lastSubterraneanEnclosed = 0;
  private trajectoryVisible = false;
  private chipcamPausedSandbox = false;
  private gauntletStageCleared = false;
  private legacyTutorialEnabled = false;
  private readonly isAgentMode: boolean;
  private readonly renderCrittersScratch: CritterState[] = [];
  private docHidden = false;
  private readonly lastCamListenerPos = new THREE.Vector3();
  private hasLastCamListenerPos = false;
  private readonly camListenerVel: Vec3 = { x: 0, y: 0, z: 0 };
  private lastCavernEchoAtMs = 0;
  private lastStormThunderAtMs = 0;
  private lastHearthCrackleAtMs = 0;
  private activeDailyPuzzleSpec: DailySiegePuzzleSpec | null = null;
  private wasChargingLastFrame = false;
  private matchBossDefeated = false;
  private matchTurretBreaks = 0;
  private matchBridgeDrops = 0;
  private matchTowerDrops = 0;

  // Story Campaign & live Combat Style / Combo telemetry
  private activeCampaignMission: CampaignMissionSpec | null = null;
  private activeCampaignDifficulty: CampaignDifficulty = "normal";
  private campaignBriefingPending = false;
  private campaignFirstHitAnnounced = false;
  private campaignCollapseAnnounced = false;
  private campaignBossPhaseAnnounced = false;
  private campaignLowHpAnnounced = false;
  private campaignCacheSalvaged = false;
  private matchStylePoints = 0;
  private matchComboStreak = 0;
  private matchStyleGradeTier = 0;
  private matchSetNewBestStyle = false;

  private readonly onWindowResizeBound: () => void;
  private readonly onWindowKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onWindowPointerMoveBound: (e: PointerEvent) => void;
  private readonly onLobbyCanvasPointerDownBound: (e: PointerEvent) => void;
  private readonly lobbySaluteSphere = new THREE.Sphere(new THREE.Vector3(), 0.98);
  private readonly onWindowErrorBound: (e: ErrorEvent) => void;
  private readonly onUnhandledRejectionBound: (e: PromiseRejectionEvent) => void;
  private readonly runtimeErrors: string[] = [];
  private origConsoleError: ((...args: unknown[]) => void) | null = null;
  private readonly onUserGestureUnlockBound: () => void;
  private readonly onVisibilityChangeBound: () => void;

  private onlineLobby: LobbyViewState | null = null;
  private matchState: MatchState | null = null;
  private inMatch = false;
  private isDailyPuzzleMatch = false;
  private paused = false;
  private lobbyPointerX = 0;
  private lobbyPointerY = 0;

  private readonly lobbySelection: LobbySelectionState;
  private selectedGadget: GadgetId = "gale_mortar";
  private arcMode: BallisticArcMode = "direct";
  private dronePing: Vec3 | null = null;
  private dronePingCritterId: string | null = null;

  private readonly popupProjVec = new THREE.Vector3();
  private readonly cursorRaycaster = new THREE.Raycaster();
  private readonly cursorNdc = new THREE.Vector2();
  private readonly audioForwardVec = new THREE.Vector3();
  private readonly audioUpVec = new THREE.Vector3();
  private readonly audioRightVec = new THREE.Vector3();
  private touchJumpQueued = false;
  private readonly grappleGlides = new Map<string, GrappleAnimState>();
  private readonly frameGlidePositions = new Map<string, Vec3>();
  private readonly frameCompletedGlides: string[] = [];
  private readonly frameLivePositions = new Map<string, Vec3>();
  private readonly frameDroneBeacons: DroneBeaconInput[] = [];
  private readonly frameEnemyTargets: Vec3[] = [];
  private cachedStatsSig = "";
  private cachedLocalStats: ReturnType<typeof computeCritterStats> | null = null;

  private lastChargeTickMs = 0;
  private lastTapHintMs = 0;
  private lastCountdownKey = "";
  private quickStartMoved = false;
  private quickStartFired = false;

  private rewardedMatchId: string | null = null;
  private essenceBreakdown: MatchEssenceBreakdown | null = null;
  private announcedMatchId: string | null = null;
  private lastTurnPhase: MatchState["phase"] | null = null;
  private lastActivePlayerId: string | null = null;
  private lastActivePlayerName = "";
  private shotFiredThisActiveTurn = false;
  private lastTabletopCursorTarget: TrajectoryCursorTarget | null = null;
  private hoveringRivalNow = false;
  private matchPerfectLaunches = 0;
  private matchBarrelChains = 0;
  private matchRingOuts = 0;
  private matchLongShots = 0;
  private readonly localVisualPos = new THREE.Vector3();
  private lastGamepadCycleRivalIndex = -1;

  private rafId = 0;
  private softwareTimerId = 0;
  private lastFrameMs = 0;
  private elapsedSec = 0;
  private smoothedFps = 60;
  private qaCameraOverride: {
    pos: [number, number, number];
    lookAt: [number, number, number];
  } | null = null;

  public constructor(appContainer: HTMLElement, hudRoot: HTMLElement) {
    this.appContainer = appContainer;
    this.hudRoot = hudRoot;
    const isLocalLoopback =
      typeof window !== "undefined" &&
      /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(window.location.hostname);
    this.isAgentMode =
      typeof window !== "undefined" &&
      (Boolean(import.meta.env?.DEV) || isLocalLoopback) &&
      new URLSearchParams(window.location.search).get("agent") === "1";

    // Warm lightweight prop GLBs (84 KB total); species GLBs lazy-load on selection / match start
    preloadAllPropModels();

    this.progression = new ProgressionStore();
    this.audio = new SynthAudio();
    this.announcer = new SarcasticAnnouncer({
      audioPlayer: this.audio.createAnnouncerAudioPlayer(),
      onCaption: (caption) => this.hud.showBroadcastCaption(caption),
      onSpeechStart: (durationSec) =>
        this.audio.duckMusic(0.32, Math.min(5.5, Math.max(1.8, durationSec))),
    });

    const profile = this.progression.getProfile();
    this.lobbySelection = {
      theme: "emerald_spire",
      gameMode: "ffa",
      mapScale: "auto",
      maxRounds: 5,
      botCount: 3,
      botDifficulty: "tactical",
      isPublic: false,
      bonusGadget: profile.unlockedBonusGadgets[0] ?? null,
      startingLoadout: [...DEFAULT_STARTING_LOADOUT],
      joinCodeInput: readRoomCodeFromUrl(),
      tutorialEnabled: this.legacyTutorialEnabled,
    };

    // 3D Scene setup (honor explicit ?quality=low|medium|high|ultra URL override for QA / tuning)
    const urlQualityRaw =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get("quality")?.trim().toLowerCase()
        : undefined;
    const urlQuality: GraphicsQuality | undefined =
      urlQualityRaw === "low" ||
      urlQualityRaw === "medium" ||
      urlQualityRaw === "high" ||
      urlQualityRaw === "ultra"
        ? urlQualityRaw
        : undefined;
    this.worldScene = new WorldScene(this.appContainer, {
      ...(urlQuality ? { initialQuality: urlQuality } : {}),
    });
    this.worldScene.scene.add(this.rigSync.root);

    this.settingsStore = new SettingsStore(
      undefined,
      urlQuality ?? this.worldScene.getGraphicsQuality(),
    );
    if (urlQuality && this.settingsStore.get().graphicsQuality !== urlQuality) {
      this.settingsStore.update({ graphicsQuality: urlQuality });
    }
    const bootSettings = this.settingsStore.get();

    this.vfx = new VfxSystem({ isSoftwareGl: this.worldScene.isSoftwareGl });
    this.worldScene.scene.add(this.vfx.group);

    this.koComedy = new KoComedyDirector();
    this.worldScene.scene.add(this.koComedy.group);

    this.trajectoryPreview = new TrajectoryPreview();
    this.worldScene.scene.add(this.trajectoryPreview.group);

    const aspect =
      Math.max(1, window.innerWidth) / Math.max(1, window.innerHeight);
    this.cameraRig = new CameraRig(aspect);

    // Build initial live Lobby sculpted sky-island + lush scenery + painterly foliage + bridges + watchtowers
    this.activeWorld = new SdfWorld(4242, this.lobbySelection.theme, "duel");
    this.terrainRenderer = new TerrainRenderer(this.activeWorld, {
      isSoftwareGl: this.worldScene.isSoftwareGl,
      maxAnisotropy: this.worldScene.renderer.capabilities.getMaxAnisotropy(),
    });
    this.terrainRenderer.setGraphicsQuality(bootSettings.graphicsQuality);
    this.worldScene.scene.add(this.terrainRenderer.group);
    this.environmentProps = new EnvironmentProps(this.activeWorld, 1.8, []);
    this.worldScene.scene.add(this.environmentProps.group);

    // Keep painterly alpha-cutout foliage sprite cards active in live browser contexts (>= 96 low, >= 380 high)
    this.foliageCards = new FoliageCardField(this.activeWorld, {
      quality: bootSettings.graphicsQuality,
      isSoftwareGl: false,
      isHeadless: typeof window === "undefined",
      waterLevel: 1.8,
    });
    this.worldScene.scene.add(this.foliageCards.group);

    this.bossRenderer = new BossRenderer();
    this.worldScene.scene.add(this.bossRenderer.group);

    this.lobbyShowcase = new LobbyShowcaseController({
      getWorld: () => this.activeWorld,
      setWorld: (w) => {
        this.activeWorld = w;
      },
      getThemeSunDirection,
      worldScene: this.worldScene,
      terrainRenderer: this.terrainRenderer,
      environmentProps: this.environmentProps,
      vfx: this.vfx,
      cameraRig: this.cameraRig,
      rigSync: this.rigSync,
      onShorelineBaked: (waterLevel) => {
        this.lastShorelineWaterLevel = waterLevel;
        this.lastShorelineBakeMs = performance.now();
        this.shorelineDirty = false;
      },
      onThemeApplied: (theme) => {
        this.audio.setMusicTheme(theme);
        this.lastMusicContext = null;
      },
    });
    this.applyLobbyPreviewWorld(this.lobbySelection.theme, false, profile);

    // GameClient (Sandbox + WebSocket Online)
    this.gameClient = new GameClient({
      onLobbyUpdate: (lobby) => this.handleLobbyUpdate(lobby),
      onStateSnapshot: (state) => this.handleStateSnapshot(state),
      onEngineEvents: (events) => {
        this.recordOnlineRemoteEvents(events);
        this.trackMatchCareerEvents(events);
        this.eventDispatcher.dispatchBatch(events);
      },
      onError: (msg) => {
        this.shotController.clearPendingMeta();
        this.hud.showToast(msg, "error");
        if (!this.inMatch) {
          const targetUrl = this.gameClient.getOnlineWsUrl();
          const detail =
            targetUrl && !msg.includes(targetUrl)
              ? `${msg} (${targetUrl})`
              : msg;
          this.hud.setMultiplayerError(detail);
          this.refreshLobbyHud();
        }
      },
      onConnectionStatus: (status) => {
        if (status.state === "reconnecting" && status.message) {
          this.hud.showToast(status.message, "info");
        } else if (status.state === "connected") {
          this.hud.setMultiplayerError(null);
          if (status.message) {
            this.hud.showToast(status.message, "success");
          }
          if (!this.inMatch) {
            this.refreshLobbyHud();
          }
        }
      },
      onPublicRooms: (rooms) => {
        this.hud.setPublicRoomsError(null);
        this.hud.setPublicRooms(rooms);
        if (!this.inMatch) {
          this.refreshLobbyHud();
        }
      },
      onPublicRoomsError: (msg) => {
        this.hud.setPublicRoomsError(msg);
        if (!this.inMatch) {
          this.refreshLobbyHud();
        }
      },
      onHostTransferred: (ev) => {
        this.hud.showToast(`Host transferred to ${ev.newHostName}`, "info");
        if (!this.inMatch) {
          this.refreshLobbyHud();
        }
      },
      onEmoteEvent: (ev) => {
        const def = EMOTE_CATALOG[ev.emoteId];
        this.hud.showEmoteCallout(
          ev.playerName,
          def?.label ?? ev.emoteId,
          this.matchState?.mode === "2v2" ? ev.team : null,
        );
        this.hud.pushCombatFeed(
          `${ev.playerName}: "${def?.shortText ?? ev.emoteId}"`,
          "info",
        );
        const sender = this.matchState?.critters.find(
          (c) => c.id === ev.playerId,
        );
        if (sender) {
          this.audio.playSpeciesBark(
            sender.species,
            "emote",
            this.rigSync.getLivePosition(sender),
          );
        } else {
          this.audio.playSpeciesBark(
            this.progression.getProfile().selectedSpecies,
            "emote",
          );
        }
      },
      onTeamPingEvent: (ev) => {
        this.teamPingBeacon = {
          position: { ...ev.position },
          expiresAtMs: performance.now() + 5500,
          label: ev.label,
        };
        this.vfx.setDronePing(ev.position, false);
        this.spawnWorldPopup(
          { x: ev.position.x, y: ev.position.y + 1.6, z: ev.position.z },
          `PING: ${ev.label}`,
          "event",
        );
        this.hud.pushCombatFeed(`${ev.playerName} pinged: ${ev.label}`, "info");
        this.hud.showToast(`${ev.playerName} pinged: ${ev.label}`, "info");
        this.audio.playUiClick();
      },
      onSpectatorJoined: (info) => {
        this.hud.showToast(
          `Spectating room ${info.roomCode} (read-only)`,
          "info",
        );
      },
      onMatchConfigReady: (config) => {
        if (!this.replayController) {
          this.replayRecorder.startMatch(config);
          this.lastCompletedReplay = null;
        }
      },
      onRecordedAction: (round, turnNumber, actorId, action) => {
        if (!this.replayController) {
          this.replayRecorder.recordAction(round, turnNumber, actorId, action);
        }
      },
    });

    // HUD & Lobby Controller
    this.hud = new HudController(this.hudRoot, {
      onNameChange: (name) => {
        this.progression.setDisplayName(name);
        this.refreshLobbyHud();
      },
      onColorChange: (color) => {
        this.audio.playUiClick();
        this.progression.selectColor(color);
        if (!this.inMatch) {
          this.lobbyShowcase.swapSelectedHero(this.progression.getProfile());
        }
        if (this.onlineLobby?.mode === "online") {
          this.gameClient.sendLobbyConfig({ color });
        }
        this.refreshLobbyHud();
      },
      onSelectSpecies: (species) => {
        this.audio.playUiClick();
        this.progression.selectSpecies(species);
        if (!this.inMatch) {
          this.lobbyShowcase.swapSelectedHero(this.progression.getProfile());
        }
        if (this.onlineLobby?.mode === "online") {
          this.gameClient.sendLobbyConfig({ species });
        }
        if (!this.hud.isWarRoomOpen()) {
          this.refreshLobbyHud();
        }
      },
      onUnlockSpecies: (species) => {
        const res = this.progression.purchaseSpecies(species);
        if (res.ok) {
          this.audio.playDopamineFanfare("levelup");
          this.progression.selectSpecies(species);
          if (!this.inMatch) {
            this.lobbyShowcase.swapSelectedHero(this.progression.getProfile());
            const hp = this.lobbyShowcase.heroPos;
            this.vfx.spawnVictoryBurst(
              { x: hp.x, y: hp.y + 1.35, z: hp.z },
              0xfacc15,
            );
          }
          this.hud.showToast(
            `Unlocked ${SPECIES_CATALOG[species].name}!`,
            "success",
          );
          if (this.onlineLobby?.mode === "online") {
            this.gameClient.sendLobbyConfig({ species });
          }
        } else if (res.reason) {
          this.hud.showToast(res.reason, "error");
        }
        this.refreshLobbyHud();
      },
      onUnlockCosmetic: (cosmeticId) => {
        const res = this.progression.purchaseCosmetic(cosmeticId);
        if (res.ok) {
          this.audio.playDopamineFanfare("star");
          if (!this.inMatch) {
            this.lobbyShowcase.swapSelectedHero(this.progression.getProfile());
            const hp = this.lobbyShowcase.heroPos;
            this.vfx.spawnVelocitySparkBurst(
              { x: hp.x, y: hp.y + 1.0, z: hp.z },
              18,
              { colorHex: 0xfde047, endColorHex: 0x38bdf8 },
            );
          }
          const def = COSMETIC_ACCENT_CATALOG.find((c) => c.id === cosmeticId);
          this.hud.showToast(
            `Unlocked ${def ? def.name : cosmeticId} aura accent!`,
            "success",
          );
        } else if (res.reason) {
          this.hud.showToast(res.reason, "error");
        }
        this.refreshLobbyHud();
      },
      onSelectBonusGadget: (gadget) => {
        this.audio.playUiClick();
        this.lobbySelection.bonusGadget = gadget;
        if (this.onlineLobby?.mode === "online") {
          this.gameClient.sendLobbyConfig({ bonusGadget: gadget });
        }
        this.refreshLobbyHud();
      },
      onUnlockBonusGadget: (gadget) => {
        const res = this.progression.purchaseBonusGadget(gadget);
        if (res.ok) {
          this.audio.playMutationChime();
          this.lobbySelection.bonusGadget = gadget;
          this.hud.showToast(
            `Unlocked ${GADGET_CATALOG[gadget].name}!`,
            "success",
          );
          if (this.onlineLobby?.mode === "online") {
            this.gameClient.sendLobbyConfig({ bonusGadget: gadget });
          }
        } else if (res.reason) {
          this.hud.showToast(res.reason, "error");
        }
        this.refreshLobbyHud();
      },
      onStartingLoadoutChange: (loadout) => {
        this.audio.playUiClick();
        this.lobbySelection.startingLoadout = [...loadout];
        if (this.onlineLobby?.mode === "online") {
          this.gameClient.sendLobbyConfig({ startingLoadout: loadout });
        }
        this.refreshLobbyHud();
      },
      onThemeChange: (theme) => {
        this.audio.playUiClick();
        this.lobbySelection.theme = theme;
        if (!this.inMatch) {
          this.applyLobbyPreviewWorld(theme, true, this.progression.getProfile());
        }
        if (this.onlineLobby?.mode === "online") {
          this.gameClient.sendLobbyConfig({ theme });
        }
        this.refreshLobbyHud();
      },
      onGameModeChange: (mode: GameMode) => {
        this.audio.playUiClick();
        this.lobbySelection.gameMode = mode;
        if (this.onlineLobby?.mode === "online") {
          this.gameClient.sendLobbyConfig({ mode });
        }
        this.refreshLobbyHud();
      },
      onMapScaleChange: (mapScale: MapScaleChoice) => {
        this.audio.playUiClick();
        this.lobbySelection.mapScale = mapScale;
        if (this.onlineLobby?.mode === "online") {
          this.gameClient.sendLobbyConfig({ mapScale });
        }
        this.refreshLobbyHud();
      },
      onMaxRoundsChange: (maxRounds: RoundCountChoice) => {
        this.audio.playUiClick();
        this.lobbySelection.maxRounds = maxRounds;
        if (this.onlineLobby?.mode === "online") {
          this.gameClient.sendLobbyConfig({ maxRounds });
        }
        this.refreshLobbyHud();
      },
      onBotCountChange: (count) => {
        this.audio.playUiClick();
        this.lobbySelection.botCount = count;
        if (this.onlineLobby?.mode === "online") {
          this.gameClient.sendLobbyConfig({ botCount: count });
        }
        this.refreshLobbyHud();
      },
      onBotDifficultyChange: (difficulty: BotDifficulty) => {
        this.audio.playUiClick();
        this.lobbySelection.botDifficulty = difficulty;
        if (this.onlineLobby?.mode === "online") {
          this.gameClient.sendLobbyConfig({ botDifficulty: difficulty });
        }
        this.refreshLobbyHud();
      },
      onPublicVisibilityChange: (isPublic: boolean) => {
        this.audio.playUiClick();
        this.lobbySelection.isPublic = isPublic;
        if (this.onlineLobby?.mode === "online") {
          this.gameClient.sendLobbyConfig({ isPublic });
        }
        this.refreshLobbyHud();
      },
      onPlaySandbox: () => this.launchSandboxMatch(),
      onStartGauntlet: () => this.handleStartGauntletAction(),
      onQuickMatch: (mode) => {
        this.audio.playUiClick();
        this.hud.setMultiplayerError(null);
        const wsUrl = this.resolveAndValidateWsUrl();
        if (!wsUrl) return;
        this.ensureRemoteWarmup(wsUrl);
        this.isDailyPuzzleMatch = false;
        const p = this.progression.getProfile();
        const targetMode = mode ?? this.lobbySelection.gameMode;
        this.hud.showToast("Finding an open match...", "info");
        this.gameClient.connectAndQuickMatch(
          wsUrl,
          p.displayName,
          p.selectedSpecies,
          targetMode,
        );
      },
      onPlayDailyPuzzle: () => this.launchDailyPuzzleMatch(),
      onOpenCodex: () => {
        this.audio.playUiClick();
        if (!this.hud.isCodexOpen()) {
          this.hud.openCodex();
        }
      },
      onGetProfile: () => this.progression.getProfile(),
      onDeployCampaignMission: (missionId, difficulty) => {
        this.launchCampaignMission(missionId, difficulty);
      },
      onSetCampaignDifficulty: (difficulty) => {
        this.activeCampaignDifficulty = difficulty;
        this.progression.setCampaignDifficulty(difficulty);
        if (!this.hud.isWarRoomOpen()) {
          this.refreshLobbyHud();
        }
      },
      onInvestTalent: (nodeId) => {
        const res = this.progression.investTalent(nodeId);
        if (!res.ok && res.reason) {
          this.hud.showToast(res.reason, "error");
        }
        return res;
      },
      onRespecTalents: () => {
        this.progression.respecTalents();
        this.audio.playUiClick();
        this.hud.showToast("Talents reset — all points refunded!", "info");
      },
      onUpgradeForge: (gid) => {
        const res = this.progression.upgradeForgeGadget(gid);
        if (!res.ok && res.reason) {
          this.hud.showToast(res.reason, "error");
        } else if (res.ok && !this.inMatch) {
          this.lobbyShowcase.syncHeroForgeVisual(this.progression.getProfile());
        }
        return res;
      },
      onToggleRelic: (rid) => {
        const res = this.progression.toggleEquipRelic(rid);
        if (!res.ok && res.reason) {
          this.hud.showToast(res.reason, "error");
        }
        return res;
      },
      onAutoEquipRelics: () => {
        const res = this.progression.autoEquipBestRelics();
        if (!res.ok && res.reason) {
          this.hud.showToast(res.reason, "info");
        }
        return res;
      },
      onOpenWarChest: (tier) => {
        const res = this.progression.openWarChest(tier);
        if (!res.ok && res.reason) {
          this.hud.showToast(res.reason, "error");
        }
        return res;
      },
      onClaimBounty: (bid) => {
        const res = this.progression.claimBounty(bid);
        if (!res.ok && res.reason) {
          this.hud.showToast(res.reason, "error");
        }
        return res;
      },
      onRerollBounties: () => {
        const res = this.progression.rerollOpenBounties();
        if (!res.ok && res.reason) {
          this.hud.showToast(res.reason, "info");
        }
        return res;
      },
      onClaimStarMilestone: (starsReq) => {
        const res = this.progression.claimStarMilestone(starsReq);
        if (!res.ok && res.reason) {
          this.hud.showToast(res.reason, "error");
        }
        return res;
      },
      onClaimDailySupply: () => {
        const res = this.progression.claimDailySupply();
        if (!res.ok && res.reason) {
          this.hud.showToast(res.reason, "info");
        }
        return res;
      },
      onClaimAllRewards: () => {
        const res = this.progression.claimAllReadyRewards();
        if (res.ok && !this.inMatch) {
          this.lobbyShowcase.syncHeroForgeVisual(res.profile);
        }
        return res;
      },
      onPlayDopamineFanfare: (kind, level) => {
        this.audio.playDopamineFanfare(kind, level);
      },
      onPlayRadioChirp: (species, isEnemy) => {
        this.audio.playRadioTransmission(species, isEnemy);
      },
      onStarObjectiveCompleted: (objectiveLabel) => {
        this.audio.playDopamineFanfare("combo", 2);
        this.hud.showToast(`STAR OBJECTIVE MET: ${objectiveLabel}`, "success");
        this.hud.showVisualSoundCue("Star Objective Met", "right");
      },
      onStartBriefedCampaignMission: () => {
        this.handleStartBriefedCampaignMission();
      },
      onNextCampaignMission: (missionId) => {
        this.launchCampaignMission(missionId, this.activeCampaignDifficulty);
      },
      onReplayCampaignMission: (missionId) => {
        this.launchCampaignMission(missionId, this.activeCampaignDifficulty);
      },
      onReturnToLobbyFromCampaign: () => {
        this.returnToLobby();
      },
      onExportProfileCode: () => this.progression.exportTransferCode(),
      onImportProfileCode: (code) => {
        this.audio.playUiClick();
        const res = this.progression.importTransferCode(code);
        if (!res.ok) {
          this.hud.showToast(res.reason ?? "Invalid backup code.", "error");
          return;
        }
        if (!this.inMatch) {
          this.applyLobbyPreviewWorld(this.lobbySelection.theme, true, res.profile);
        }
        if (this.onlineLobby?.mode === "online") {
          this.gameClient.sendLobbyConfig({
            species: res.profile.selectedSpecies,
          });
        }
        this.refreshLobbyHud();
        this.hud.showToast(
          `Profile restored! (${res.profile.essence} Siege Essence)`,
          "success",
        );
      },
      onCreateRoom: () => {
        this.audio.playUiClick();
        this.hud.setMultiplayerError(null);
        const wsUrl = this.resolveAndValidateWsUrl();
        if (!wsUrl) return;
        this.ensureRemoteWarmup(wsUrl);
        this.isDailyPuzzleMatch = false;
        const p = this.progression.getProfile();
        this.hud.showToast("Connecting to room server...", "info");
        this.gameClient.connectAndCreateRoom(
          wsUrl,
          p.displayName,
          p.selectedSpecies,
          {
            color: p.selectedColor,
            theme: this.lobbySelection.theme,
            mode: this.lobbySelection.gameMode,
            ...(this.lobbySelection.mapScale !== undefined
              ? { mapScale: this.lobbySelection.mapScale }
              : {}),
            ...(this.lobbySelection.maxRounds !== undefined
              ? { maxRounds: this.lobbySelection.maxRounds }
              : {}),
            botCount: this.lobbySelection.botCount,
            botDifficulty: this.lobbySelection.botDifficulty ?? "tactical",
            isPublic: Boolean(this.lobbySelection.isPublic),
            bonusGadget: this.lobbySelection.bonusGadget,
            ...(this.lobbySelection.startingLoadout !== undefined
              ? { startingLoadout: [...this.lobbySelection.startingLoadout] }
              : {}),
          },
        );
      },
      onQuickPlay: () => {
        this.audio.playUiClick();
        this.hud.setMultiplayerError(null);
        const wsUrl = this.resolveAndValidateWsUrl();
        if (!wsUrl) return;
        this.ensureRemoteWarmup(wsUrl);
        this.isDailyPuzzleMatch = false;
        const p = this.progression.getProfile();
        this.hud.showToast("Searching open lobbies...", "info");
        this.gameClient.connectAndQuickPlay(
          wsUrl,
          p.displayName,
          p.selectedSpecies,
          {
            mode: this.lobbySelection.gameMode,
            color: p.selectedColor,
            bonusGadget: this.lobbySelection.bonusGadget,
            ...(this.lobbySelection.startingLoadout !== undefined
              ? { startingLoadout: [...this.lobbySelection.startingLoadout] }
              : {}),
          },
        );
      },
      onJoinRoom: (roomCode) => {
        this.audio.playUiClick();
        this.hud.setMultiplayerError(null);
        const wsUrl = this.resolveAndValidateWsUrl();
        if (!wsUrl) return;
        this.ensureRemoteWarmup(wsUrl);
        this.isDailyPuzzleMatch = false;
        const p = this.progression.getProfile();
        if (/^[A-Z]{4}$/.test(roomCode.trim().toUpperCase())) {
          this.hud.showToast("Connecting to room server...", "info");
        }
        this.gameClient.connectAndJoinRoom(
          wsUrl,
          roomCode,
          p.displayName,
          p.selectedSpecies,
          this.lobbySelection.bonusGadget,
          this.lobbySelection.startingLoadout,
          p.selectedColor,
        );
      },
      onSpectateRoom: (roomCode) => {
        this.audio.playUiClick();
        this.hud.setMultiplayerError(null);
        const wsUrl = this.resolveAndValidateWsUrl();
        if (!wsUrl) return;
        this.ensureRemoteWarmup(wsUrl);
        this.isDailyPuzzleMatch = false;
        const p = this.progression.getProfile();
        this.gameClient.connectAndSpectate(wsUrl, roomCode, p.displayName);
      },
      onRefreshPublicRooms: () => {
        const wsUrl = resolveWsUrl();
        if (!wsUrl) {
          this.hud.setPublicRoomsError("No multiplayer room server configured.");
          if (!this.inMatch) {
            this.refreshLobbyHud();
          }
          return;
        }
        this.hud.setPublicRoomsError(null);
        void this.gameClient.fetchPublicRooms(wsUrl);
      },
      onSetReady: (ready) => {
        this.audio.playUiClick();
        this.gameClient.sendSetReady(ready);
      },
      onKickPlayer: (targetPlayerId) => {
        this.audio.playUiClick();
        this.gameClient.sendKickPlayer(targetPlayerId);
      },
      onTransferHost: (targetPlayerId) => {
        this.audio.playUiClick();
        this.gameClient.sendTransferHost(targetPlayerId);
      },
      onSendEmote: (emoteId: EmoteId) => {
        this.gameClient.sendEmote(emoteId);
      },
      onSendTeamPing: () => {
        this.triggerLocalTeamPing();
      },
      onWatchReplay: () => {
        if (!this.lastCompletedReplay) return;
        this.audio.playUiClick();
        this.startReplayPlayback(this.lastCompletedReplay);
      },
      onCopyReplayLink: () => this.copyReplayLink(),
      onReplayTogglePlay: () => {
        if (!this.replayController) return;
        this.audio.playUiClick();
        const prog = this.replayController.getProgress();
        if (prog.playing) {
          this.replayController.pause();
        } else {
          if (prog.finished) {
            this.shotController.clear();
          }
          this.replayController.play();
        }
      },
      onReplaySpeedChange: (speed) => {
        if (!this.replayController) return;
        this.audio.playUiClick();
        this.replayController.setSpeed(speed);
      },
      onReplayStepNext: () => {
        if (!this.replayController) return;
        this.audio.playUiClick();
        this.replayController.pause();
        this.replayController.stepNext();
      },
      onReplayRestart: () => {
        if (!this.replayController) return;
        this.audio.playUiClick();
        this.shotController.clear();
        this.replayController.restart();
      },
      onReplayExit: () => {
        this.audio.playUiClick();
        this.returnToLobby();
      },
      onStartOnlineMatch: () => {
        this.audio.playUiClick();
        this.isDailyPuzzleMatch = false;
        this.gameClient.startOnlineMatch();
      },
      onLeaveRoom: () => {
        this.audio.playUiClick();
        this.returnToLobby();
      },
      onCopyInviteLink: () => this.copyInviteLink(),
      onSelectGadget: (gid) => {
        this.audio.playWeaponEquip(gid);
        this.selectedGadget = gid;
        this.input.setSelectedGadget(gid);
        if (gid !== "gale_mortar") {
          this.tutorialStore.recordAction("switch_weapon_or_armory");
        }
      },
      onActivateSpeciesSkill: () => this.handleSpeciesSkillAction(),
      onBuyAbility: (gadgetId, replaceGadgetId) => {
        this.gameClient.sendBuyAbility(gadgetId, replaceGadgetId);
      },
      onPickMutation: (mutationId, replaceSlot) => {
        this.gameClient.sendPickMutation(mutationId, replaceSlot);
      },
      onRerollDraft: () => {
        this.audio.playUiClick();
        this.gameClient.sendRerollDraft();
      },
      onToggleMute: () => this.toggleMasterMute(),
      onToggleMusicMute: () => this.toggleMusicMute(),
      onToggleNarratorMute: () => this.toggleNarratorMute(),
      onArmoryOpenChange: (open) => {
        if (open) {
          this.tutorialStore.recordAction("switch_weapon_or_armory");
        }
        this.syncInputGameplayActive();
        this.updateAdaptiveMusicMood();
      },
      onPlayAgain: () => this.restartOrPlayAgain(),
      onBackToLobby: () => {
        this.audio.playUiClick();
        this.returnToLobby();
      },
      onUiFireTrigger: () => this.input.triggerUiFire(),
      onStartFireCharge: () => this.input.startUiFireCharge(),
      onReleaseFireCharge: () => this.input.releaseUiFireCharge(),
      onUiFireStart: () => this.input.startUiFireCharge(),
      onUiFireRelease: () => this.input.releaseUiFireCharge(),
      onUiFireCancel: () => this.input.cancelCharge(),
      onTogglePause: () => {
        if (
          !this.inMatch ||
          this.replayController ||
          this.matchState?.phase === "MATCH_OVER"
        ) {
          return;
        }
        this.audio.playUiClick();
        this.setMatchPaused(!this.paused);
      },
      onResumeMatch: () => {
        this.audio.playUiClick();
        this.setMatchPaused(false);
      },
      onRestartMatch: () => {
        this.setMatchPaused(false);
        this.restartOrPlayAgain();
      },
      onDronePingCritter: (critterId) => this.handleDronePingCritter(critterId),
      onToggleArcMode: () => this.handleToggleArcMode(),
      onToggleTutorial: () =>
        this.applyTutorialEnabled(!this.legacyTutorialEnabled),
      onSetTutorialEnabled: (enabled) => this.applyTutorialEnabled(enabled),
      onTutorialCommand: (command) => this.handleTutorialCommand(command),
      onTutorialSkip: () => {
        this.audio.playUiClick();
        this.tutorialStore.skipWalkthrough();
        this.gameClient.setSandboxTurnClockFrozen(false);
        this.hud.showToast(
          "Walkthrough skipped — showing 1-line weapon cues",
          "info",
        );
      },
      onTutorialReplay: () => {
        this.audio.playUiClick();
        this.legacyTutorialEnabled = true;
        this.tutorialStore.setEnabled(true);
        this.tutorialStore.replayWalkthrough();
        this.hud.showToast("Replaying 4-step guided tutorial", "info");
      },
      onTutorialPrevStep: () => {
        this.audio.playUiClick();
        this.tutorialStore.prevStep();
      },
      onTutorialNextStep: () => {
        this.audio.playUiClick();
        this.tutorialStore.nextStep();
      },
      onOpenSettings: () => {
        this.audio.playUiClick();
        this.settingsModal.open();
      },
      onRematchLobby: () => {
        this.audio.playUiClick();
        this.gameClient.sendRematchLobby();
      },
      onEndRetreat: () => {
        this.audio.playUiClick();
        this.hud.recordOnboardingAction("retreat_or_brace");
        this.gameClient.sendEndRetreat();
      },
      onRetreatBrace: () => this.handleRetreatBraceAction(),
      onGauntletAdvance: () => {
        this.audio.playUiClick();
        this.gauntletStageCleared = false;
        this.hud.setGauntletStageCleared(false);
        this.gameClient.sendGauntletAdvance();
      },
      onUiHover: () => {
        this.audio.playUiHover();
      },
      onUiTabSwitch: () => {
        this.audio.playUiTabSwitch();
      },
    });

    this.settingsModal = new SettingsModal(this.hudRoot, {
      store: this.settingsStore,
      onOpenChange: () => {
        this.syncInputGameplayActive();
      },
      onPlayUiClick: () => this.audio.playUiClick(),
      onTestAudioCue: (kind) => {
        if (kind === "cannon") {
          this.audio.playFire("gale_mortar");
        } else if (kind === "sweetspot") {
          this.audio.playSweetSpotPing();
        } else if (kind === "fanfare") {
          this.audio.playDopamineFanfare("levelup");
        } else if (kind === "radio") {
          this.audio.playRadioTransmission(
            this.progression.getProfile().selectedSpecies,
            false,
          );
        } else {
          this.audio.playBossPhaseHorn(3);
          this.audio.playRadioTransmission("armadillo", true);
        }
      },
      onExportProfileCode: () => this.progression.exportTransferCode(),
      onImportProfileCode: (code) => {
        this.audio.playUiClick();
        const res = this.progression.importTransferCode(code);
        if (!res.ok) {
          this.hud.showToast(res.reason ?? "Invalid backup code.", "error");
          return;
        }
        if (!this.inMatch) {
          this.applyLobbyPreviewWorld(this.lobbySelection.theme, true, res.profile);
        }
        if (this.onlineLobby?.mode === "online") {
          this.gameClient.sendLobbyConfig({
            species: res.profile.selectedSpecies,
          });
        }
        this.refreshLobbyHud();
        this.hud.showToast(
          `Profile restored! (${res.profile.essence} Siege Essence)`,
          "success",
        );
      },
      onShowToast: (msg, tone) => this.hud.showToast(msg, tone),
    });

    // Gameplay Input Controller (Unified Tabletop cursor aim + right-drag orbit + Hold-to-Stretch)
    this.input = new InputController(
      this.worldScene.renderer.domElement,
      {
        onFire: (power, perfectLaunch) =>
          this.handleFireAction(power, perfectLaunch),
        onChargeStart: (gadgetId) => {
          this.gameClient.sendChargeStart(gadgetId);
        },
        onChargeTurnaround: (isHighPeak) => {
          this.audio.playChargePeakTick(isHighPeak);
          this.gamepad.triggerRumble(isHighPeak ? 0.22 : 0.12, 0.16, 45);
        },
        onUtility: () => this.handleUtilityAction(),
        onSpeciesSkill: () => this.handleSpeciesSkillAction(),
        onTargetLock: () => this.cycleAndFaceNextRival(),
        onEndRetreat: () => {
          if (
            this.inMatch &&
            this.matchState?.phase === "RETREAT" &&
            this.matchState.activePlayerId === this.gameClient.getPlayerId()
          ) {
            this.audio.playUiClick();
            this.hud.recordOnboardingAction("retreat_or_brace");
            this.gameClient.sendEndRetreat();
          }
        },
        onRetreatBurrow: () => this.handleRetreatBurrow(),
        onDroneNudge: (dir) => this.handleDroneNudge(dir),
        onSelectGadgetIndex: (idx) => this.selectGadgetByIndex(idx),
        onToggleOverviewZoom: () => {
          if (!this.inMatch) return;
          this.audio.playUiClick();
          this.cameraRig.toggleOverviewZoom();
        },
        onCursorAim: (clientX, clientY) =>
          this.handleTabletopCursorAim(clientX, clientY),
        onToggleArcMode: () => this.handleToggleArcMode(),
        onTapFireHint: () => {
          const now = performance.now();
          if (now - this.lastTapHintMs >= 1600) {
            this.lastTapHintMs = now;
            this.hud.showToast(
              "Hold Left-Click or Hold FIRE to stretch your shot, then release!",
              "info",
            );
          }
          this.hud.pulseFireButtonHint();
        },
      },
      (dYaw, dPitch, dZoom) => {
        this.cameraRig.orbitTabletop(dYaw, dPitch, dZoom);
      },
    );

    this.touchControls = new TouchControls(this.hudRoot, {
      onAimDelta: (dYaw, dPitch) =>
        this.input.applyExternalAimDelta(dYaw, dPitch),
      onJump: () => {
        this.touchJumpQueued = true;
      },
      onToggleArcMode: () => {
        if (!this.inMatch) return;
        this.handleToggleArcMode();
      },
      onToggleOverviewZoom: () => {
        if (!this.inMatch) return;
        this.audio.playUiClick();
        this.cameraRig.toggleOverviewZoom();
      },
      onFireChargeStart: () => this.input.startUiFireCharge(),
      onFireChargeRelease: () => this.input.releaseUiFireCharge(),
      onFireChargeCancel: () => this.input.cancelCharge(),
    });

    // Apply persisted settings across Graphics, Audio, Controls, and Accessibility
    this.applyUserSettings(this.settingsStore.get());
    this.unsubscribeSettings = this.settingsStore.subscribe((next) => {
      this.applyUserSettings(next);
    });

    // Shot Playback & Event Dispatcher controllers
    this.shotController = new ShotPlaybackController({
      getWorld: () => this.activeWorld,
      getLocalPlayerId: () => this.gameClient.getPlayerId(),
      getAimPower: () => this.input.getAimPower(),
      getDronePing: () => this.dronePing,
      getGadgetColor: (id, shooterId) => {
        // In Campaign / Solo PvE (never Online PvP), Forged Mk.2-5 shots blaze with their arcane Forge rune trail color!
        if (
          shooterId &&
          shooterId === this.gameClient.getPlayerId() &&
          this.gameClient.getMode() !== "online"
        ) {
          const mk = this.progression.getCachedForgeLevels()[id as StandardGadgetId] ?? 1;
          if (mk >= 5) return 0xfacc15;
          if (mk === 4) return 0xc084fc;
          if (mk === 3) return 0x38bdf8;
          if (mk === 2) return 0x34d399;
        }
        return GADGET_COLORS[id];
      },
      vfx: this.vfx,
      audio: this.audio,
      announcer: this.announcer,
      cameraRig: this.cameraRig,
      hud: this.hud,
      chipcam: this.chipcam,
      rigSync: this.rigSync,
      spawnWorldPopup: (pos, text, tone, tier) =>
        this.spawnWorldPopup(pos, text, tone, tier),
      flushPendingCarves: (state, skipBore) =>
        this.flushPendingCarves(state, skipBore),
      applyBoreSlices: (sliceOps, waterLevel) =>
        this.applyBoreSlices(sliceOps, waterLevel),
      flushDirtyShoreline: (waterLevel) => this.flushDirtyShoreline(waterLevel),
      syncLocalPosAfterHit: (pos) => this.movement.snapTo(pos, true),
      dispatchDeferredEvent: (ev) =>
        this.eventDispatcher.executeImmediateImpactEvent(ev),
      triggerPostImpactPulse: (intensity) =>
        this.worldScene.triggerPostImpactPulse(intensity),
      onVisualSoundCue: (label, worldPos) =>
        this.triggerVisualSoundCue(label, worldPos),
      onCombatCallout: (title, sub, tone) =>
        this.hud.showCombatCallout(title, sub, tone),
      onKoComedy: (params) => this.triggerKoComedyScenario(params),
      onImpactRumble: (strong, weak, durationMs) =>
        this.gamepad.triggerRumble(strong, weak, durationMs),
      onBossHitFlash: (hit) => {
        this.bossRenderer.triggerHitFlash(hit.crit ? 1.35 : 1.0);
        if (hit.turretBroken) {
          this.matchTurretBreaks += 1;
        }
        if (hit.bossDefeated) {
          this.matchBossDefeated = true;
        }
      },
      onLocalKnockbackArc: (path, flightSec) => {
        const localId = this.gameClient.getPlayerId();
        const landing = path[path.length - 1];
        if (!localId || !landing) return;
        this.rigSync.startKnockbackArc(localId, path, flightSec, {
          onLanding: (pos) => this.movement.snapTo(pos, true),
        });
      },
    });

    this.eventDispatcher = new MatchEventDispatcher({
      getMatchState: () => this.matchState,
      setMatchState: (state) => {
        this.matchState = state;
      },
      getWorld: () => this.activeWorld,
      getLocalPlayerId: () => this.gameClient.getPlayerId(),
      getLastTurnPhase: () => this.lastTurnPhase,
      setLastTurnPhase: (phase) => {
        this.lastTurnPhase = phase;
      },
      getLastActivePlayerId: () => this.lastActivePlayerId,
      setLastActivePlayerId: (id) => {
        this.lastActivePlayerId = id;
      },
      getLastActivePlayerName: () => this.lastActivePlayerName,
      setLastActivePlayerName: (name) => {
        this.lastActivePlayerName = name;
      },
      getShotFiredThisActiveTurn: () => this.shotFiredThisActiveTurn,
      setShotFiredThisActiveTurn: (fired) => {
        this.shotFiredThisActiveTurn = fired;
      },
      setSelectedGadget: (gadgetId) => {
        this.selectedGadget = gadgetId;
        this.input.setSelectedGadget(gadgetId);
      },
      syncInputGameplayActive: () => this.syncInputGameplayActive(),
      spawnWorldPopup: (pos, text, tone, tier) =>
        this.spawnWorldPopup(pos, text, tone, tier),
      grappleGlides: this.grappleGlides,
      movement: this.movement,
      shotController: this.shotController,
      rigSync: this.rigSync,
      vfx: this.vfx,
      audio: this.audio,
      announcer: this.announcer,
      cameraRig: this.cameraRig,
      hud: this.hud,
      input: this.input,
      triggerPostImpactPulse: (intensity) =>
        this.worldScene.triggerPostImpactPulse(intensity),
      onVisualSoundCue: (label, worldPos) =>
        this.triggerVisualSoundCue(label, worldPos),
      onMicroSlowMo: (durationSec, minTimeScale) =>
        this.chipcam.triggerMicroSlowMo(durationSec, minTimeScale),
      onKoComedy: (params) => this.triggerKoComedyScenario(params),
      onCombatCallout: (title, sub, tone) =>
        this.hud.showCombatCallout(title, sub, tone),
      onImpactRumble: (strong, weak, durationMs) =>
        this.gamepad.triggerRumble(strong, weak, durationMs),
      onTerrainCarved: (ev) => {
        if (!this.shotController.playback) {
          this.foliageCards.clearInCrater(ev.op.center, ev.op.radius);
          if (ev.op.shape === "capsule" && ev.op.end) {
            this.foliageCards.clearInCrater(ev.op.end, ev.op.radius);
          }
          if (this.matchState) {
            this.environmentProps.syncBridges(
              this.matchState.bridges ?? [],
              this.elapsedSec,
            );
          }
        }
      },
      onBridgeCollapsed: () => {
        if (this.matchState) {
          this.environmentProps.syncBridges(
            this.matchState.bridges ?? [],
            this.elapsedSec,
          );
        }
      },
      onWatchtowerCollapsed: () => {
        if (this.matchState) {
          this.environmentProps.syncWatchtowers(
            this.matchState.watchtowers ?? [],
            this.elapsedSec,
          );
        }
      },
      onBossStrikeResolved: (ev) => {
        for (const traj of ev.strikes) {
          const strikeKind =
            traj.kind === "seismic_slam"
              ? "seismic"
              : traj.kind === "overdrive_salvo"
                ? "overdrive"
                : "mortar";
          this.vfx.playBossStrikeVfx({
            origin: traj.origin,
            target: traj.target,
            strikeKind,
            radius: traj.radius,
          });
          this.audio.playLaunch("gale_mortar", traj.origin);
        }
        this.gamepad.triggerRumble(0.45, 0.3, 180);
      },
      onBossAction: (clip, holdDurationSec) => {
        this.bossRenderer.triggerAction(clip, holdDurationSec);
      },
      onGauntletStageCleared: (ev) => {
        this.handleGauntletStageCleared(ev);
      },
      onOnboardingAction: (action) => {
        this.hud.recordOnboardingAction(action);
      },
    });

    this.syncInputGameplayActive();

    this.onWindowResizeBound = () => this.handleResize();
    this.onWindowPointerMoveBound = (e: PointerEvent) => {
      if (this.inMatch) return;
      const w = Math.max(1, window.innerWidth);
      const h = Math.max(1, window.innerHeight);
      this.lobbyPointerX = Math.max(-1, Math.min(1, (e.clientX / w) * 2 - 1));
      this.lobbyPointerY = Math.max(-1, Math.min(1, (e.clientY / h) * 2 - 1));
      this.lobbyShowcase.setPointerOffset(this.lobbyPointerX, this.lobbyPointerY);
    };
    this.onLobbyCanvasPointerDownBound = (e: PointerEvent) => {
      if (
        this.inMatch ||
        e.button !== 0 ||
        this.hud.isWarRoomOpen() ||
        this.hud.isCodexOpen() ||
        this.settingsModal.isOpen()
      ) {
        return;
      }
      const rect = this.worldScene.renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      this.cursorNdc.set(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      this.cursorRaycaster.setFromCamera(this.cursorNdc, this.cameraRig.camera);
      const hp = this.lobbyShowcase.heroPos;
      this.lobbySaluteSphere.center.set(hp.x, hp.y + 0.72, hp.z);
      if (this.cursorRaycaster.ray.intersectsSphere(this.lobbySaluteSphere)) {
        const sp = this.progression.getProfile().selectedSpecies;
        if (this.lobbyShowcase.triggerHeroSalute(sp)) {
          this.audio.playSpeciesBark(sp, "victory");
        }
      }
    };
    this.onWindowKeyDownBound = (e: KeyboardEvent) => this.handleGlobalKeyDown(e);
    this.onWindowErrorBound = (e: ErrorEvent) => {
      if (this.runtimeErrors.length >= 32) {
        this.runtimeErrors.shift();
      }
      this.runtimeErrors.push(e.message || "Window error");
    };
    this.onUnhandledRejectionBound = (e: PromiseRejectionEvent) => {
      if (this.runtimeErrors.length >= 32) {
        this.runtimeErrors.shift();
      }
      const msg =
        e.reason instanceof Error ? e.reason.message : String(e.reason ?? "Unhandled rejection");
      this.runtimeErrors.push(msg);
    };
    window.addEventListener("error", this.onWindowErrorBound);
    window.addEventListener("unhandledrejection", this.onUnhandledRejectionBound);
    if (typeof console !== "undefined" && typeof console.error === "function") {
      const origErr = console.error.bind(console);
      this.origConsoleError = origErr;
      console.error = (...args: unknown[]): void => {
        if (this.runtimeErrors.length >= 32) {
          this.runtimeErrors.shift();
        }
        const formatted = args
          .map((a) => (a instanceof Error ? a.message : String(a)))
          .join(" ")
          .slice(0, 240);
        this.runtimeErrors.push(`console.error: ${formatted}`);
        origErr(...args);
      };
    }
    this.onVisibilityChangeBound = () => {
      this.docHidden = typeof document !== "undefined" && document.hidden;
      this.audio.setBackgroundSuspended(this.docHidden);
      if (this.docHidden) {
        cancelAnimationFrame(this.rafId);
        clearTimeout(this.softwareTimerId);
      } else {
        this.lastFrameMs = performance.now();
        this.scheduleNextFrame();
      }
    };
    document.addEventListener("visibilitychange", this.onVisibilityChangeBound);
    this.onUserGestureUnlockBound = () => {
      if (this.musicUnlocked) return;
      void this.audio.unlockAndStartMusic().then((unlocked) => {
        if (!unlocked || this.musicUnlocked) {
          return;
        }
        this.musicUnlocked = true;
        window.removeEventListener("pointerdown", this.onUserGestureUnlockBound);
        window.removeEventListener("pointerup", this.onUserGestureUnlockBound);
        window.removeEventListener("click", this.onUserGestureUnlockBound);
        window.removeEventListener("touchend", this.onUserGestureUnlockBound);
        window.removeEventListener("keydown", this.onUserGestureUnlockBound);
        this.lastMusicContext = null;
        this.updateAdaptiveMusicMood();
      });
    };

    window.addEventListener("resize", this.onWindowResizeBound);
    window.addEventListener("pointermove", this.onWindowPointerMoveBound, {
      passive: true,
    });
    this.worldScene.renderer.domElement.addEventListener(
      "pointerdown",
      this.onLobbyCanvasPointerDownBound,
      { passive: true },
    );
    window.addEventListener("keydown", this.onWindowKeyDownBound);
    window.addEventListener("pointerdown", this.onUserGestureUnlockBound, {
      passive: true,
    });
    window.addEventListener("pointerup", this.onUserGestureUnlockBound, {
      passive: true,
    });
    window.addEventListener("click", this.onUserGestureUnlockBound, {
      passive: true,
    });
    window.addEventListener("touchend", this.onUserGestureUnlockBound, {
      passive: true,
    });
    window.addEventListener("keydown", this.onUserGestureUnlockBound, {
      passive: true,
    });

    this.serverWarmup.onChange((snap) => {
      if (snap.status === "idle") {
        this.hud.setWarmupStatus("idle");
      } else if (snap.status === "waking") {
        this.hud.setWarmupStatus(
          "waking",
          snap.attempts > 1
            ? `Waking online server (attempt ${snap.attempts})...`
            : "Waking online server...",
        );
      } else if (snap.status === "ready") {
        if (snap.serverProtocolVersion !== null) {
          this.gameClient.setServerProtocolVersion(snap.serverProtocolVersion);
        }
        this.hud.setWarmupStatus(
          "ready",
          snap.rttMs !== null && snap.rttMs > 0
            ? `Online server ready (${Math.round(snap.rttMs)} ms)`
            : "Online server ready",
        );
      } else if (snap.status === "version_mismatch") {
        const remoteVer =
          snap.serverProtocolVersion !== null
            ? `v${snap.serverProtocolVersion}`
            : "legacy";
        this.hud.setWarmupStatus(
          "mismatch",
          `Server outdated (${remoteVer}) — redeploy multiplayer server`,
        );
        this.hud.showToast(
          `Multiplayer server is out of sync (${remoteVer}) — redeploy the server to fix protocol errors.`,
          "error",
        );
      } else {
        this.hud.setWarmupStatus("offline", "Online server unreachable");
      }
      if (!this.inMatch) {
        this.refreshLobbyHud();
      }
    });

    this.refreshLobbyHud();

    const queryParams = new URLSearchParams(window.location.search);
    const invalidServer = getInvalidServerParam();
    if (invalidServer) {
      this.hud.showToast(
        `Invalid ?server= parameter ("${invalidServer}") — using default.`,
        "error",
      );
    }
    const reconnectWsUrl = resolveWsUrl();
    if (reconnectWsUrl && isRemoteWsUrl(reconnectWsUrl)) {
      this.serverWarmup.startWarmup(reconnectWsUrl);
    }

    const agentSceneParam = this.isAgentMode ? queryParams.get("scene") : null;
    const agentQualityParam = this.isAgentMode
      ? queryParams.get("quality")
      : null;
    if (this.isAgentMode) {
      this.installAgentBridge();
      if (
        agentQualityParam === "low" ||
        agentQualityParam === "medium" ||
        agentQualityParam === "high"
      ) {
        this.applyGraphicsQuality(agentQualityParam, false);
      }
    }

    const urlReplay = decodeReplayFromUrlHash(window.location.hash);
    if (agentSceneParam) {
      this.loadSceneBookmark(agentSceneParam);
    } else if (urlReplay) {
      this.startReplayPlayback(urlReplay);
    } else if (queryParams.get("autostart") === "1") {
      this.launchSandboxMatch();
    } else if (
      reconnectWsUrl &&
      this.gameClient.tryAutoReconnect(reconnectWsUrl)
    ) {
      this.hud.showToast("Reconnecting to Critter Siege room...", "info");
    }

    document.body.dataset.state = this.inMatch ? "playing" : "title";
    this.lastFrameMs = performance.now();
    this.rafId = requestAnimationFrame((now) => this.loop(now));
  }

  private resolveAndValidateWsUrl(): string | null {
    const invalidServer = getInvalidServerParam();
    if (invalidServer) {
      const msg = `Invalid custom server URL "${invalidServer}". Use wss:// or ws://localhost.`;
      this.hud.showToast(msg, "error");
      this.hud.setMultiplayerError(msg);
      this.refreshLobbyHud();
      return null;
    }
    const wsUrl = resolveWsUrl();
    if (!wsUrl) {
      this.hud.showToast(NO_WS_SERVER_TOAST, "info");
      this.hud.setMultiplayerError(NO_WS_SERVER_TOAST);
      this.refreshLobbyHud();
      return null;
    }
    return wsUrl;
  }

  private ensureRemoteWarmup(wsUrl: string): void {
    if (!isRemoteWsUrl(wsUrl)) return;
    const status = this.serverWarmup.getSnapshot().status;
    if (status === "idle" || status === "unreachable") {
      this.serverWarmup.startWarmup(wsUrl);
    }
  }

  private restartOrPlayAgain(): void {
    this.audio.playUiClick();
    if (this.activeCampaignMission) {
      this.launchCampaignMission(
        this.activeCampaignMission.id,
        this.activeCampaignDifficulty,
      );
    } else if (this.isDailyPuzzleMatch) {
      this.launchDailyPuzzleMatch();
    } else if (this.gameClient.getMode() === "sandbox") {
      if (this.matchState?.mode === "gauntlet") {
        this.launchGauntletMatch();
      } else {
        this.launchSandboxMatch();
      }
    } else {
      this.returnToLobby();
    }
  }

  private handleGlobalKeyDown(e: KeyboardEvent): void {
    if (
      this.settingsModal.isOpen() ||
      this.hud.isCodexOpen() ||
      this.hud.isWarRoomOpen() ||
      isEditableTarget(e.target) ||
      e.repeat ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey
    ) {
      return;
    }
    if (this.campaignBriefingPending) {
      if (e.code === "Enter" || e.code === "Space") {
        e.preventDefault();
        this.audio.playUiClick();
        this.hud.hideCampaignBriefing();
        this.handleStartBriefedCampaignMission();
      } else if (e.code === "Escape") {
        e.preventDefault();
        this.returnToLobby();
      }
      return;
    }
    if (this.hud.isCampaignModalOpen()) {
      if (e.code === "Escape") {
        e.preventDefault();
        this.returnToLobby();
      } else if (e.code === "Enter" || e.code === "Space") {
        const nextBtn = this.hudRoot.querySelector<HTMLButtonElement>(
          "[data-co-next-mission]",
        );
        if (nextBtn) {
          e.preventDefault();
          nextBtn.click();
        }
      }
      return;
    }
    const keybinds = this.settingsStore.get().keybinds;
    if (
      !this.inMatch &&
      (e.code === "Enter" || e.code === "Space") &&
      !this.onlineLobby &&
      !this.hud.hasLobbyDrawerOpen()
    ) {
      const activeTag = document.activeElement?.tagName.toUpperCase() ?? "";
      if (activeTag !== "BUTTON" && activeTag !== "A") {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur?.();
        this.launchSandboxMatch();
        return;
      }
    }
    if (
      e.shiftKey &&
      e.code === "KeyP" &&
      this.inMatch &&
      !this.gameClient.isSpectator() &&
      !this.replayController
    ) {
      e.preventDefault();
      this.triggerLocalTeamPing();
      return;
    }
    if (
      e.code === keybinds.pause &&
      this.inMatch &&
      !this.replayController &&
      this.matchState &&
      this.matchState.phase !== "MATCH_OVER"
    ) {
      e.preventDefault();
      this.audio.playUiClick();
      this.setMatchPaused(!this.paused);
      return;
    }
    if (
      this.inMatch &&
      !this.paused &&
      !this.hud.isArmoryOpen() &&
      this.matchState &&
      (this.matchState.phase === "ROUND_DRAFT" ||
        this.matchState.phase === "DRAFT_IF_READY")
    ) {
      const localId = this.gameClient.getPlayerId();
      const myDraft = localId
        ? this.matchState.pendingDrafts.find((d) => d.playerId === localId)
        : undefined;
      if (myDraft) {
        if (
          e.code === "Digit1" ||
          e.code === "Digit2" ||
          e.code === "Digit3"
        ) {
          const idx = Number(e.code.slice(-1)) - 1;
          const card = myDraft.cards[idx];
          if (card) {
            e.preventDefault();
            this.audio.playUiClick();
            this.gameClient.sendPickMutation(
              card.mutationId,
              myDraft.requiresSlotSwap ? card.slot : undefined,
            );
            return;
          }
        } else if (e.code === "KeyR" && myDraft.rerollsRemaining > 0) {
          e.preventDefault();
          this.audio.playUiClick();
          this.gameClient.sendRerollDraft();
          return;
        }
      }
    }
    const boundGameplayCodes = new Set<string>(Object.values(keybinds));
    const isBoundToGameplay = (code: string): boolean =>
      this.inMatch && boundGameplayCodes.has(code);

    // Context-sensitive Retreat Brace (remappable keybinds.retreatBrace, defaults to KeyB)
    if (
      e.code === keybinds.retreatBrace &&
      this.inMatch &&
      !this.paused &&
      !this.hud.isArmoryOpen() &&
      !this.gameClient.isSpectator() &&
      !this.replayController &&
      this.matchState &&
      this.matchState.phase === "RETREAT" &&
      this.shotController.playback === null
    ) {
      const localId = this.gameClient.getPlayerId();
      const localCritter = localId
        ? this.matchState.critters.find((c) => c.id === localId)
        : undefined;
      if (
        localId !== null &&
        this.matchState.activePlayerId === localId &&
        localCritter?.alive &&
        !localCritter.braced
      ) {
        e.preventDefault();
        this.handleRetreatBraceAction();
        return;
      }
    }

    if (e.code === "KeyM" && !isBoundToGameplay("KeyM")) {
      this.toggleMasterMute();
    } else if (e.code === "KeyN" && !isBoundToGameplay("KeyN")) {
      this.toggleMusicMute();
    } else if (e.code === "KeyK" && !isBoundToGameplay("KeyK")) {
      this.toggleNarratorMute();
    } else if (
      e.code === "KeyH" &&
      !isBoundToGameplay("KeyH") &&
      this.inMatch &&
      !this.paused &&
      !this.gameClient.isSpectator() &&
      !this.replayController
    ) {
      this.hud.toggleEmoteBar();
    } else if (
      e.code === keybinds.openArmory &&
      this.inMatch &&
      !this.paused &&
      !this.gameClient.isSpectator() &&
      !this.replayController &&
      this.matchState &&
      this.matchState.phase !== "FINAL_FLOOD" &&
      this.matchState.phase !== "MATCH_OVER"
    ) {
      this.hud.toggleArmory();
    } else if (e.code === "Escape") {
      if (e.defaultPrevented) return;
      if (this.hud.isEmoteBarOpen()) {
        this.hud.setEmoteBarOpen(false);
      } else if (this.hud.isArmoryOpen()) {
        this.hud.setArmoryOpen(false);
      } else if (this.hud.isHelpCardOpen()) {
        this.hud.setHelpCardOpen(false);
      } else if (this.paused) {
        this.audio.playUiClick();
        this.setMatchPaused(false);
      } else if (
        this.inMatch &&
        !this.replayController &&
        this.matchState &&
        this.matchState.phase !== "MATCH_OVER"
      ) {
        this.audio.playUiClick();
        this.setMatchPaused(true);
      }
    } else if (e.code === "KeyL" && !isBoundToGameplay("KeyL") && this.inMatch) {
      this.hud.toggleStandings();
    } else if (
      (e.code === keybinds.toggleTutorial ||
        (e.code === "KeyT" && !isBoundToGameplay("KeyT"))) &&
      this.inMatch
    ) {
      this.applyTutorialEnabled(!this.legacyTutorialEnabled);
    } else if (e.key === "?" && this.inMatch) {
      this.hud.toggleHelpCard();
    }
  }

  private toggleMasterMute(): void {
    const muted = this.audio.toggleMute();
    this.announcer.setMasterMuted(muted);
    this.hud.showToast(muted ? "Audio muted" : "Audio enabled", "info");
  }

  private toggleMusicMute(): void {
    const muted = this.audio.toggleMusicMute();
    this.hud.showToast(muted ? "Music muted" : "Music enabled", "info");
  }

  private toggleNarratorMute(): void {
    const muted = this.announcer.toggleMute();
    this.hud.showToast(
      muted ? "Announcer voice muted" : "Announcer voice enabled",
      "info",
    );
  }

  private applyTutorialEnabled(enabled: boolean): void {
    this.audio.playUiClick();
    this.legacyTutorialEnabled = Boolean(enabled);
    const next = this.tutorialStore.setEnabled(this.legacyTutorialEnabled);
    this.lobbySelection.tutorialEnabled = next;
    if (!next) {
      this.gameClient.setSandboxTurnClockFrozen(false);
    }
    this.hud.syncTutorialEnabledUi(next);
    this.hud.showToast(next ? "Tutorial ON (T)" : "Tutorial OFF (T)", "info");
    if (!this.inMatch) {
      this.refreshLobbyHud();
    }
  }

  private syncInputGameplayActive(): void {
    const state = this.matchState;
    const phase = state?.phase;
    const blockingPhase =
      phase === "ROUND_DRAFT" ||
      phase === "DRAFT_IF_READY" ||
      phase === "MATCH_OVER";
    const active =
      this.inMatch &&
      !this.paused &&
      !this.campaignBriefingPending &&
      !this.gameClient.isSpectator() &&
      !this.replayController &&
      !this.settingsModal.isOpen() &&
      !this.hud.isCodexOpen() &&
      !this.hud.isWarRoomOpen() &&
      !this.hud.isCampaignModalOpen() &&
      !this.hud.isArmoryOpen() &&
      !blockingPhase;
    this.input.setGameplayActive(active);
    if (!active || !state) {
      this.input.setCanAct(false, false, false);
      return;
    }
    const localId = this.gameClient.getPlayerId();
    const localCritter =
      localId !== null
        ? (state.critters.find((c) => c.id === localId) ?? null)
        : null;
    const localAlive = Boolean(localCritter?.alive);
    const isMyTurn = localId !== null && state.activePlayerId === localId;
    const canMove =
      isMyTurn &&
      localAlive &&
      (state.phase === "ACTIVE" || state.phase === "RETREAT") &&
      this.shotController.playback === null;
    const canFire =
      isMyTurn &&
      localAlive &&
      state.phase === "ACTIVE" &&
      this.shotController.playback === null;
    this.input.setCanAct(canMove, canFire, !localAlive);
  }

  private markShorelineBaked(waterLevel: number): void {
    this.lastShorelineWaterLevel = waterLevel;
    this.lastShorelineBakeMs = performance.now();
    this.shorelineDirty = false;
  }

  private flushDirtyShoreline(waterLevel: number): void {
    if (!this.shorelineDirty) return;
    this.worldScene.updateShorelineFromWorld(this.activeWorld, waterLevel);
    this.markShorelineBaked(waterLevel);
  }

  private clearGrappleGlides(): void {
    for (const id of this.grappleGlides.keys()) {
      this.vfx.setGrappleTether(id, null);
    }
    this.grappleGlides.clear();
  }

  private clearRoundTransientVisuals(): void {
    this.flushDirtyShoreline(
      this.matchState?.waterLevel ?? this.lastShorelineWaterLevel,
    );
    this.dronePing = null;
    this.dronePingCritterId = null;
    this.shotController.clear();
    this.lastCountdownKey = "";
    this.movement.resetForRound();
    this.clearGrappleGlides();
    this.chipcam.reset();
    if (this.chipcamPausedSandbox) {
      this.chipcamPausedSandbox = false;
      this.gameClient.setSandboxPaused(this.paused);
    }
    this.hud.setChipcamActive(false);
    this.koComedy.clear();
    this.eventDispatcher.reset();
    this.vfx.setDronePing(null);
    this.vfx.clearTransientEffects();
    this.cameraRig.setShotCamActive(false);
    this.trajectoryVisible = false;
  }

  private resetMatchTransientState(): void {
    this.rewardedMatchId = null;
    this.essenceBreakdown = null;
    this.announcedMatchId = null;
    this.lastTurnPhase = null;
    this.lastActivePlayerId = null;
    this.lastActivePlayerName = "";
    this.shotFiredThisActiveTurn = false;
    this.lastTabletopCursorTarget = null;
    this.hoveringRivalNow = false;
    this.matchPerfectLaunches = 0;
    this.matchBarrelChains = 0;
    this.matchRingOuts = 0;
    this.matchLongShots = 0;
    this.matchBossDefeated = false;
    this.matchTurretBreaks = 0;
    this.matchBridgeDrops = 0;
    this.matchTowerDrops = 0;
    this.campaignBriefingPending = false;
    this.campaignFirstHitAnnounced = false;
    this.campaignCollapseAnnounced = false;
    this.campaignBossPhaseAnnounced = false;
    this.campaignLowHpAnnounced = false;
    this.campaignCacheSalvaged = false;
    this.matchStylePoints = 0;
    this.matchComboStreak = 0;
    this.matchStyleGradeTier = 0;
    this.matchSetNewBestStyle = false;
    this.activeDailyPuzzleSpec = null;
    this.wasChargingLastFrame = false;
    this.hasLastCamListenerPos = false;
    this.lastGamepadCycleRivalIndex = -1;
    this.gauntletStageCleared = false;
    this.audio.updateChargeTension(0, false);
    this.announcer.cancelSpeech();
    this.announcer.preloadMatchClips();
    this.arcMode = "direct";
    this.lastMatchRound = 0;
    this.lastObservedBossPhase = 0;
    this.lastOverdriveAnnouncedRound = -1;
    this.lastChargeInSweetSpot = false;
    this.lastTurnWindX = Number.NaN;
    this.lastTurnWindZ = Number.NaN;
    this.quickStartMoved = false;
    this.quickStartFired = false;
    this.cachedStatsSig = "";
    this.cachedLocalStats = null;
    this.hud.resetMatchUi();
    this.hud.setGauntletStageCleared(false);
    this.hud.resetOnboardingCoach();
    this.qaShowcaseBoss = null;
    this.bossRenderer.clear();
    this.vfx.syncDronePlayerBeacons([], false, 0);
    this.environmentProps.updateAimOcclusion(null);
    this.clearRoundTransientVisuals();
    this.cameraRig.resetForNewMatch();
    this.setMatchPaused(false);
  }

  private setMatchPaused(paused: boolean): void {
    const next = Boolean(paused && this.inMatch);
    this.paused = next;
    this.gameClient.setSandboxPaused(next || this.chipcamPausedSandbox);
    const pauseCampaignBadge = this.activeCampaignMission
      ? `ACT ${this.activeCampaignMission.act}.${this.activeCampaignMission.indexInAct} · ${this.activeCampaignMission.title.toUpperCase()}${this.activeCampaignDifficulty !== "normal" ? ` · ${this.activeCampaignDifficulty.toUpperCase()}` : ""}`
      : null;
    this.hud.setPauseOpen(
      next,
      this.gameClient.getMode() === "online",
      this.legacyTutorialEnabled,
      pauseCampaignBadge,
    );
    if (next) {
      this.hud.setArmoryOpen(false);
      this.hud.setHelpCardOpen(false);
      this.hud.setEmoteBarOpen(false);
      this.input.cancelCharge();
      this.audio.updateChargeTension(0, false);
    }
    this.syncInputGameplayActive();
  }

  private collectCurrentFoliageAvoidPoints(): Vec3[] {
    if (this.inMatch && this.matchState) {
      const avoid: Vec3[] = [
        ...this.matchState.critters.map((c) => c.position),
        ...(this.matchState.hazards ?? []).map((h) => h.position),
        ...(this.matchState.watchtowers ?? []).map((w) => w.position),
      ];
      if (this.matchState.boss) {
        avoid.push(this.matchState.boss.position);
      }
      for (const b of this.matchState.bridges ?? []) {
        avoid.push(b.start, b.end);
      }
      return avoid;
    }
    return [
      this.lobbyShowcase.heroPos,
      ...this.lobbyShowcase.previewHazards.map((h) => h.position),
    ];
  }

  private applyLobbyPreviewWorld(
    theme: ThemeId,
    rebuildTerrain: boolean,
    profile: PlayerProfile,
  ): void {
    this.lobbyShowcase.applyPreviewWorld(
      theme,
      rebuildTerrain,
      profile,
      this.elapsedSec,
    );
    const previewAvoid: Vec3[] = [
      this.lobbyShowcase.heroPos,
      ...this.lobbyShowcase.previewHazards.map((h) => h.position),
    ];
    const previewBridges = this.activeWorld.findBridgeSpans(previewAvoid);
    for (const bridge of previewBridges) {
      previewAvoid.push(bridge.start, bridge.end);
      for (const t of [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875] as const) {
        previewAvoid.push({
          x: bridge.start.x + (bridge.end.x - bridge.start.x) * t,
          y: bridge.start.y + (bridge.end.y - bridge.start.y) * t,
          z: bridge.start.z + (bridge.end.z - bridge.start.z) * t,
        });
      }
    }
    this.foliageCards.setSunDirection(getThemeSunDirection(theme));
    this.foliageCards.rebuild(this.activeWorld, 1.8, [
      ...previewAvoid,
      ...this.environmentProps.getFoliageExclusionPoints(),
    ]);
    this.environmentProps.syncBridges(previewBridges, this.elapsedSec);
    this.environmentProps.syncWatchtowers(
      this.activeWorld.findWatchtowerAnchors(previewAvoid, previewBridges),
      this.elapsedSec,
    );
    this.bossRenderer.clear();
  }

  private handleStartGauntletAction(): void {
    if (
      this.onlineLobby?.mode === "online" &&
      this.onlineLobby.connected &&
      this.onlineLobby.gameMode === "gauntlet" &&
      this.onlineLobby.hostId !== null &&
      this.onlineLobby.hostId === this.gameClient.getPlayerId()
    ) {
      this.audio.playUiClick();
      this.isDailyPuzzleMatch = false;
      this.gameClient.startOnlineMatch();
      return;
    }
    this.launchGauntletMatch();
  }

  private launchCampaignMission(
    missionId: string,
    difficulty: CampaignDifficulty,
  ): void {
    const mission = getCampaignMission(missionId);
    if (!mission) {
      this.hud.showToast("Campaign mission not found.", "error");
      return;
    }
    this.audio.playUiClick();
    this.stopReplayPlayback();
    this.isDailyPuzzleMatch = false;
    this.hud.closeWarRoom();
    this.resetMatchTransientState();

    this.activeCampaignMission = mission;
    this.activeCampaignDifficulty = difficulty;
    this.progression.setCampaignDifficulty(difficulty);
    this.campaignBriefingPending = !this.isAgentMode;

    const p = this.progression.getProfile();
    const combatBonuses = this.progression.getCombatBonuses();
    const matchConfig = buildCampaignMatchConfig({
      mission,
      difficulty,
      playerName: p.displayName,
      playerSpecies: p.selectedSpecies,
      playerColor: p.selectedColor,
      ...(this.lobbySelection.startingLoadout !== undefined
        ? { startingLoadout: [...this.lobbySelection.startingLoadout] }
        : {}),
      combatBonuses,
    });

    this.lobbyShowcase.setDioramaVisible(false);
    this.worldScene.setLightingMood(mission.lightingMood);
    this.worldScene.setWeatherMode(mission.weather);
    this.hud.setActivePvEForgeLevels(p.forgeLevels ?? null);
    this.gameClient.startCampaignMatch(matchConfig);

    if (this.campaignBriefingPending) {
      this.gameClient.setSandboxTurnClockFrozen(true);
      this.hud.showCampaignBriefing(mission, this.activeCampaignDifficulty);
    } else {
      this.hud.showCampaignRadio(mission.radioComms.onStart, { priority: true });
    }
    this.syncInputGameplayActive();
  }

  private handleStartBriefedCampaignMission(): void {
    this.campaignBriefingPending = false;
    this.gameClient.setSandboxTurnClockFrozen(false);
    if (this.activeCampaignMission) {
      this.hud.showCampaignRadio(this.activeCampaignMission.radioComms.onStart, {
        priority: true,
      });
    }
    this.syncInputGameplayActive();
  }

  private launchGauntletMatch(): void {
    this.audio.playUiClick();
    this.stopReplayPlayback();
    this.isDailyPuzzleMatch = false;
    this.activeCampaignMission = null;
    this.worldScene.setLightingMood(null);
    this.lobbyShowcase.setDioramaVisible(false);
    const p = this.progression.getProfile();
    this.resetMatchTransientState();

    this.gameClient.startSandbox({
      playerName: p.displayName,
      species: p.selectedSpecies,
      color: p.selectedColor,
      gameMode: "gauntlet",
      theme: "emerald_spire",
      mapScale: "auto",
      maxRounds: 5,
      botCount: 0,
      botDifficulty: this.lobbySelection.botDifficulty ?? "tactical",
      bonusGadget: this.lobbySelection.bonusGadget,
      ...(this.lobbySelection.startingLoadout !== undefined
        ? { startingLoadout: [...this.lobbySelection.startingLoadout] }
        : {}),
      playerCombatBonuses: this.progression.getCombatBonuses(),
    });
  }

  private handleRetreatBraceAction(): void {
    const state = this.matchState;
    const localId = this.gameClient.getPlayerId();
    if (
      !this.inMatch ||
      !state ||
      !localId ||
      this.paused ||
      this.hud.isArmoryOpen() ||
      this.settingsModal.isOpen() ||
      this.hud.isCodexOpen() ||
      this.replayController ||
      this.gameClient.isSpectator() ||
      this.shotController.playback !== null
    ) {
      return;
    }
    if (state.phase !== "RETREAT" || state.activePlayerId !== localId) {
      return;
    }
    const localCritter = state.critters.find((c) => c.id === localId);
    if (!localCritter || !localCritter.alive || localCritter.braced) {
      return;
    }
    this.audio.playUiClick();
    this.hud.recordOnboardingAction("retreat_or_brace");
    this.gameClient.sendRetreatBrace();
  }

  private handleGauntletStageCleared(
    ev: Extract<EngineEvent, { type: "GAUNTLET_STAGE_CLEARED" }>,
  ): void {
    if (ev.runComplete || ev.nextStageIndex === null) {
      this.gauntletStageCleared = false;
      this.hud.setGauntletStageCleared(false);
      return;
    }
    this.gauntletStageCleared = true;
    const state = this.matchState;
    const localId = this.gameClient.getPlayerId();
    const localCritter = localId
      ? (state?.critters.find((c) => c.id === localId) ?? null)
      : null;
    const nextSpec = getGauntletStageSpec(ev.nextStageIndex);
    const mutations: MutationId[] = [];
    if (localCritter) {
      for (const mut of Object.values(localCritter.equipped)) {
        if (mut) {
          mutations.push(mut);
        }
      }
    }
    const summary: GauntletStageClearedSummary = {
      clearedStageIndex: ev.stageIndex,
      maxStages: ev.maxStages || GAUNTLET_MAX_STAGES,
      clearedStageTitle: ev.stageTitle,
      nextStageTitle: nextSpec.stageTitle,
      mutations,
      coins: Math.floor(localCritter?.coins ?? 0),
    };
    this.hud.setGauntletStageCleared(true, summary);
  }

  private launchSandboxMatch(): void {
    this.audio.playUiClick();
    this.stopReplayPlayback();
    this.isDailyPuzzleMatch = false;
    this.activeCampaignMission = null;
    this.worldScene.setLightingMood(null);
    this.lobbyShowcase.setDioramaVisible(false);
    const p = this.progression.getProfile();
    this.resetMatchTransientState();

    this.gameClient.startSandbox({
      playerName: p.displayName,
      species: p.selectedSpecies,
      color: p.selectedColor,
      gameMode: this.lobbySelection.gameMode,
      theme: this.lobbySelection.theme,
      ...(this.lobbySelection.mapScale !== undefined
        ? { mapScale: this.lobbySelection.mapScale }
        : {}),
      ...(this.lobbySelection.maxRounds !== undefined
        ? { maxRounds: this.lobbySelection.maxRounds }
        : {}),
      botCount:
        this.lobbySelection.gameMode === "gauntlet"
          ? 0
          : Math.max(1, this.lobbySelection.botCount),
      botDifficulty: this.lobbySelection.botDifficulty ?? "tactical",
      bonusGadget: this.lobbySelection.bonusGadget,
      ...(this.lobbySelection.startingLoadout !== undefined
        ? { startingLoadout: [...this.lobbySelection.startingLoadout] }
        : {}),
      playerCombatBonuses: this.progression.getCombatBonuses(),
    });
  }

  private launchDailyPuzzleMatch(): void {
    this.audio.playUiClick();
    this.stopReplayPlayback();
    this.isDailyPuzzleMatch = true;
    this.activeCampaignMission = null;
    this.worldScene.setLightingMood(null);
    this.lobbyShowcase.setDioramaVisible(false);
    const p = this.progression.getProfile();
    const puzzle = buildDailySiegePuzzle(undefined, p.displayName);
    this.resetMatchTransientState();
    this.isDailyPuzzleMatch = true;
    this.activeDailyPuzzleSpec = puzzle;

    this.gameClient.startDailyPuzzle(
      puzzle,
      p.selectedColor,
      puzzle.puzzleLoadout ?? this.lobbySelection.startingLoadout,
    );
    const assignedSpeciesName = SPECIES_CATALOG[puzzle.playerSpecies].name;
    this.hud.showToast(
      `Daily Siege: ${puzzle.title} (${puzzle.dateKey}) · Playing as ${assignedSpeciesName}`,
      "info",
    );
  }

  private clearReplayUrlHash(): void {
    try {
      if (
        typeof window !== "undefined" &&
        window.location.hash.startsWith("#replay=") &&
        typeof window.history?.replaceState === "function"
      ) {
        window.history.replaceState(
          null,
          "",
          window.location.pathname + window.location.search,
        );
      }
    } catch {
      // Ignore history errors in restricted/headless environments
    }
  }

  private stopReplayPlayback(clearHash = false): void {
    if (this.replayController) {
      this.replayController.dispose();
      this.replayController = null;
    }
    this.replayProgress = null;
    if (clearHash) {
      this.clearReplayUrlHash();
    }
  }

  private startReplayPlayback(replay: CompactMatchReplay): void {
    this.stopReplayPlayback();
    this.setMatchPaused(false);
    this.gameClient.disconnect();
    this.onlineLobby = null;
    this.isDailyPuzzleMatch = false;
    this.lastCompletedReplay = structuredClone(replay);
    this.resetMatchTransientState();
    this.activeWorldKey = "";
    this.appliedCarveCount = 0;

    try {
      this.replayController = new ReplayPlaybackController(
        replay,
        {
          onStateSnapshot: (state) => this.handleStateSnapshot(state),
          onEngineEvents: (events) => this.eventDispatcher.dispatchBatch(events),
          onProgress: (progress) => {
            this.replayProgress = progress;
          },
          onFinished: () => {
            this.hud.showToast("Replay playback finished.", "info");
          },
          canAdvanceStep: () => this.shotController.playback === null,
        },
        1150,
      );
      this.replayProgress = this.replayController.getProgress();
      this.replayController.play();
      this.cameraRig.setSpectatorOverride(true);
      this.hud.showToast(
        `Playing match replay (${replay.steps.length} recorded actions)`,
        "info",
      );
    } catch {
      this.stopReplayPlayback(true);
      this.returnToLobby();
      this.hud.showToast("Could not load match replay.", "error");
    }
  }

  private copyReplayLink(): void {
    const replay = this.lastCompletedReplay;
    if (!replay) {
      this.hud.showToast("No replay available for this match.", "error");
      return;
    }
    const hash = encodeReplayToUrlHash(replay);
    const url = `${window.location.origin}${window.location.pathname}${hash}`;
    if (
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      void navigator.clipboard.writeText(url).then(
        () => this.hud.showToast("Shareable replay link copied!", "success"),
        () => this.hud.showToast("Replay link ready in URL hash.", "info"),
      );
    } else {
      window.location.hash = hash;
      this.hud.showToast("Replay link placed in browser URL bar!", "success");
    }
  }

  private triggerLocalTeamPing(): void {
    if (!this.inMatch || !this.matchState || this.gameClient.isSpectator() || this.replayController) {
      return;
    }
    const localId = this.gameClient.getPlayerId();
    const localCritter = this.matchState.critters.find((c) => c.id === localId);
    const targetPos =
      this.dronePing ??
      this.trajectoryPreview.getLandingPoint() ??
      (localCritter ? localCritter.position : null);
    if (!targetPos) {
      return;
    }
    const label = this.dronePingCritterId
      ? (this.matchState.critters.find((c) => c.id === this.dronePingCritterId)
          ?.name ?? "Target")
      : "Focus Here";
    this.gameClient.sendTeamPing(targetPos, label);
  }

  private recordOnlineRemoteEvents(events: readonly EngineEvent[]): void {
    if (
      this.replayController ||
      this.gameClient.getMode() !== "online" ||
      !this.replayRecorder.isRecording() ||
      !this.matchState
    ) {
      return;
    }
    const localId = this.gameClient.getPlayerId();
    const state = this.matchState;
    for (const ev of events) {
      if (ev.type === "SHOT_RESOLVED" && ev.shooterId !== localId) {
        const path = ev.simulation.path;
        const p0 = path[0];
        const p1 = path[1];
        const shooter = state.critters.find((c) => c.id === ev.shooterId);
        if (shooter) {
          this.replayRecorder.recordAction(
            state.round,
            state.turnNumber,
            ev.shooterId,
            {
              type: "MOVE_STATE",
              position: { ...shooter.position },
              velocity: { x: 0, y: 0, z: 0 },
              yaw: shooter.yaw,
              pitch: shooter.pitch,
            },
          );
        }
        const dir: Vec3 =
          p0 && p1
            ? (() => {
                const dx = p1.x - p0.x;
                const dy = p1.y - p0.y;
                const dz = p1.z - p0.z;
                const len = Math.hypot(dx, dy, dz) || 1;
                return { x: dx / len, y: dy / len, z: dz / len };
              })()
            : { x: 0.7071, y: 0.7071, z: 0 };
        this.replayRecorder.recordAction(
          state.round,
          state.turnNumber,
          ev.shooterId,
          {
            type: "FIRE_ACTION",
            gadgetId: ev.gadgetId,
            origin: p0 ?? shooter?.position ?? { x: 0, y: 0, z: 0 },
            direction: dir,
            power: 0.65,
          },
        );
      } else if (ev.type === "MUTATION_EQUIPPED" && ev.playerId !== localId) {
        this.replayRecorder.recordAction(
          state.round,
          state.turnNumber,
          ev.playerId,
          {
            type: "PICK_MUTATION",
            mutationId: ev.mutationId,
            replaceSlot: ev.slot,
          },
        );
      } else if (ev.type === "ABILITY_PURCHASED" && ev.playerId !== localId) {
        this.replayRecorder.recordAction(
          state.round,
          state.turnNumber,
          ev.playerId,
          {
            type: "BUY_ABILITY",
            gadgetId: ev.gadgetId,
            ...(ev.replacedGadgetId !== null
              ? { replaceGadgetId: ev.replacedGadgetId }
              : {}),
          },
        );
      }
    }
  }

  private returnToLobby(): void {
    this.stopReplayPlayback(true);
    this.teamPingBeacon = null;
    this.setMatchPaused(false);
    this.hud.setArmoryOpen(false);
    this.hud.setMultiplayerError(null);
    this.gameClient.setSandboxTurnClockFrozen(false);
    this.gameClient.disconnect();
    this.inMatch = false;
    this.isDailyPuzzleMatch = false;
    this.activeCampaignMission = null;
    this.campaignBriefingPending = false;
    this.matchState = null;
    this.qaShowcaseBoss = null;
    this.onlineLobby = null;
    this.hud.resetCampaignOverlays();
    this.worldScene.setLightingMood(null);
    this.lobbyShowcase.setDioramaVisible(true);
    this.announcedMatchId = null;
    this.lastTurnPhase = null;
    this.lastActivePlayerId = null;
    this.lastActivePlayerName = "";
    this.shotFiredThisActiveTurn = false;
    this.announcer.cancelSpeech();
    this.arcMode = "direct";
    this.essenceBreakdown = null;
    this.clearRoundTransientVisuals();
    this.vfx.syncDronePlayerBeacons([], false, 0);
    this.vfx.syncEvoPods([], 0);
    this.hud.clearCombatFeed();
    this.environmentProps.updateAimOcclusion(null);
    this.hideTrajectoryPreview();
    this.cameraRig.resetForNewMatch();
    this.input.setCanAct(false, false, false);
    this.syncInputGameplayActive();

    this.activeWorldKey = "";
    this.lastMatchRound = 0;
    this.lastObservedBossPhase = 0;
    this.lastOverdriveAnnouncedRound = -1;
    this.lastChargeInSweetSpot = false;
    this.lastTurnWindX = Number.NaN;
    this.lastTurnWindZ = Number.NaN;
    this.appliedCarveCount = 0;
    this.gauntletStageCleared = false;
    this.hud.setGauntletStageCleared(false);
    this.worldScene.setRoundAtmosphere(1, this.lobbySelection.maxRounds ?? 5);
    this.worldScene.setFloodIntensity(0);
    this.applyLobbyPreviewWorld(
      this.lobbySelection.theme,
      true,
      this.progression.getProfile(),
    );
    this.refreshLobbyHud();
  }

  private hideTrajectoryPreview(): void {
    this.trajectoryVisible = false;
    this.trajectoryPreview.update(
      this.activeWorld,
      {
        gadgetId: "gale_mortar",
        origin: {
          x: this.activeWorld.centerX,
          y: 10,
          z: this.activeWorld.centerZ,
        },
        direction: { x: 0, y: 1, z: 0 },
        power: 0.5,
      },
      { x: 0, y: 0, z: 0 },
      false,
      false,
    );
  }

  private copyInviteLink(): void {
    const code = this.onlineLobby?.roomCode;
    if (!code) return;
    const url = buildInviteUrl(
      window.location.origin,
      window.location.pathname,
      code,
      resolveCustomServerUrl(),
    );
    if (
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      void navigator.clipboard.writeText(url).then(
        () => this.hud.showToast(`Invite link copied (${code})!`, "success"),
        () => this.hud.showToast(`Share room code: ${code}`, "info"),
      );
    } else {
      this.hud.showToast(`Share room code: ${code}`, "info");
    }
  }

  private syncAtmosphereSun(): void {
    const sunDir = this.worldScene.getSunDirection();
    this.terrainRenderer.setSunDirection(sunDir);
    this.environmentProps.setSunDirection(sunDir);
    this.foliageCards.setSunDirection(sunDir);
  }

  private trackMatchCareerEvents(events: readonly EngineEvent[]): void {
    const localId = this.gameClient.getPlayerId();
    if (!localId || this.replayController || this.gameClient.isSpectator()) {
      return;
    }
    const localCritter =
      this.matchState?.critters.find((c) => c.id === localId) ?? null;
    const mode = this.matchState?.mode ?? "ffa";

    for (const ev of events) {
      if (ev.type === "SHOT_RESOLVED" && ev.shooterId === localId) {
        const perfect = ev.simulation.hits.some((h) => h.perfectLaunch);
        if (perfect) {
          this.matchPerfectLaunches += 1;
        }
        const tags = ev.simulation.trickshotTags ?? [];
        if (tags.includes("ring_out")) {
          this.matchRingOuts += 1;
        }
        if (tags.includes("long_shot")) {
          this.matchLongShots += 1;
        }
        if (tags.includes("barrel_chain")) {
          this.matchBarrelChains += 1;
        }
        if (tags.includes("bridge_drop")) {
          this.matchBridgeDrops += 1;
        }
        if (tags.includes("tower_drop")) {
          this.matchTowerDrops += 1;
        }

        // Live Combat Style Meter & Combo Streak dopamine loop
        let enemyDamage = ev.simulation.bossHit?.damage ?? 0;
        let enemyKos = 0;
        for (const hit of ev.simulation.hits) {
          const victim = this.matchState?.critters.find(
            (c) => c.id === hit.critterId,
          );
          if (
            !victim ||
            (localCritter && isEnemyCritter(localCritter, victim, mode))
          ) {
            enemyDamage += hit.damage;
            if (hit.knockedOut) {
              enemyKos += 1;
            }
          }
        }
        const gadgetDef = GADGET_CATALOG[ev.gadgetId];
        if (enemyDamage > 0) {
          this.matchComboStreak += 1;
          const styleGain =
            Math.round(enemyDamage * 1.45) +
            enemyKos * 160 +
            (perfect ? 120 : 0) +
            tags.length * 95 +
            (this.matchComboStreak >= 2 ? this.matchComboStreak * 45 : 0);
          this.matchStylePoints += styleGain;
          const styleRecord = this.progression.recordCombatStylePersonalBest(
            this.matchStylePoints,
            this.matchComboStreak,
          );
          if (styleRecord.newBestStyle) {
            this.matchSetNewBestStyle = true;
          }
          const prevTier = this.matchStyleGradeTier;
          const grade = resolveStyleGrade(this.matchStylePoints);
          this.matchStyleGradeTier = Math.max(
            this.matchStyleGradeTier,
            grade.tier,
          );
          if (grade.tier > prevTier && grade.tier >= 1) {
            this.audio.playDopamineFanfare("levelup");
            this.worldScene.triggerPostImpactPulse(0.65);
            if (localCritter) {
              const lPos = this.rigSync.getLivePosition(localCritter);
              if (grade.tier >= 3) {
                const rankHex = Number.parseInt(grade.color.slice(1), 16) || 0xf59e0b;
                this.vfx.spawnEvolutionBurst(
                  { x: lPos.x, y: lPos.y + 0.7, z: lPos.z },
                  rankHex,
                );
              }
              this.spawnWorldPopup(
                { x: lPos.x, y: lPos.y + 2.2, z: lPos.z },
                `STYLE UP: ${grade.id}!`,
                "event",
                "crit",
              );
            }
          } else if (enemyDamage >= 55 || enemyKos > 0) {
            this.worldScene.triggerPostImpactPulse(0.5);
          }
          const callout =
            enemyKos > 0
              ? `KNOCKOUT! +${styleGain}`
              : perfect
                ? `PERFECT LAUNCH! +${styleGain}`
                : tags.length > 0 && tags[0]
                  ? `${tags[0].replaceAll("_", " ").toUpperCase()}! +${styleGain}`
                  : this.matchComboStreak >= 2
                    ? `${this.matchComboStreak}× STREAK! +${styleGain}`
                    : `+${styleGain} STYLE`;
          this.hud.updateCombatStyleMeter({
            visible: true,
            stylePoints: this.matchStylePoints,
            comboStreak: this.matchComboStreak,
            recentCallout: callout,
          });
          if (
            this.matchComboStreak >= 2 ||
            perfect ||
            tags.length > 0 ||
            enemyKos > 0
          ) {
            this.audio.playDopamineFanfare("combo", this.matchComboStreak);
          }
          if (
            this.activeCampaignMission?.radioComms.onFirstHit &&
            !this.campaignFirstHitAnnounced
          ) {
            this.campaignFirstHitAnnounced = true;
            this.hud.showCampaignRadio(
              this.activeCampaignMission.radioComms.onFirstHit,
            );
          }
        } else if (gadgetDef?.turnEnding) {
          this.matchComboStreak = 0;
          if (this.matchStylePoints > 0) {
            this.hud.updateCombatStyleMeter({
              visible: true,
              stylePoints: this.matchStylePoints,
              comboStreak: 0,
              recentCallout: null,
            });
          }
        }
      } else if (
        ev.type === "BRIDGE_COLLAPSED" ||
        ev.type === "WATCHTOWER_COLLAPSED"
      ) {
        this.matchStylePoints += 160;
        const grade = resolveStyleGrade(this.matchStylePoints);
        this.matchStyleGradeTier = Math.max(this.matchStyleGradeTier, grade.tier);
        this.hud.updateCombatStyleMeter({
          visible: true,
          stylePoints: this.matchStylePoints,
          comboStreak: this.matchComboStreak,
          recentCallout: "LANDMARK COLLAPSE! +160",
        });
        if (localCritter) {
          const lPos = this.rigSync.getLivePosition(localCritter);
          this.spawnWorldPopup(
            { x: lPos.x, y: lPos.y + 1.9, z: lPos.z },
            "+ALLOY SALVAGE!",
            "shield",
          );
        }
        if (
          this.activeCampaignMission?.radioComms.onLandmarkCollapse &&
          !this.campaignCollapseAnnounced
        ) {
          this.campaignCollapseAnnounced = true;
          this.hud.showCampaignRadio(
            this.activeCampaignMission.radioComms.onLandmarkCollapse,
          );
        }
      } else if (
        ev.type === "BOSS_TURRET_BROKEN" &&
        this.matchState?.activePlayerId === localId
      ) {
        this.matchTurretBreaks += 1;
        this.matchStylePoints += 220;
        const grade = resolveStyleGrade(this.matchStylePoints);
        this.matchStyleGradeTier = Math.max(this.matchStyleGradeTier, grade.tier);
        this.hud.updateCombatStyleMeter({
          visible: true,
          stylePoints: this.matchStylePoints,
          comboStreak: this.matchComboStreak,
          recentCallout: "TURRET SHATTERED! +220",
        });
        this.audio.playDopamineFanfare("combo", Math.max(3, this.matchComboStreak));
        if (this.matchState?.boss) {
          const bp = this.matchState.boss.position;
          this.vfx.spawnRefractionShockwave(
            { x: bp.x, y: bp.y + 1.8, z: bp.z },
            5.2,
            0xfacc15,
          );
          this.vfx.spawnVelocitySparkBurst(
            { x: bp.x, y: bp.y + 1.8, z: bp.z },
            22,
            {
              colorHex: 0xfde047,
              endColorHex: 0xf97316,
              speedMin: 5.5,
              speedRange: 7.0,
              gravity: 11,
            },
          );
        }
        if (
          this.activeCampaignMission?.radioComms.onBossPhase &&
          !this.campaignBossPhaseAnnounced
        ) {
          this.campaignBossPhaseAnnounced = true;
          this.hud.showCampaignRadio(
            this.activeCampaignMission.radioComms.onBossPhase,
            { priority: true, durationMs: 6200 },
          );
        }
      } else if (ev.type === "BOSS_DEFEATED") {
        this.matchBossDefeated = true;
        this.matchStylePoints += 400;
        const grade = resolveStyleGrade(this.matchStylePoints);
        this.matchStyleGradeTier = Math.max(this.matchStyleGradeTier, grade.tier);
        this.hud.updateCombatStyleMeter({
          visible: true,
          stylePoints: this.matchStylePoints,
          comboStreak: Math.max(1, this.matchComboStreak),
          recentCallout: "DREADNOUGHT SHATTERED! +400",
        });
        this.worldScene.triggerPostImpactPulse(1.0);
        this.audio.playDopamineFanfare("levelup");
        if (this.matchState?.boss) {
          const bp = this.matchState.boss.position;
          this.vfx.spawnExplosion({ x: bp.x, y: bp.y + 1.8, z: bp.z }, 3.8);
          this.vfx.spawnRefractionShockwave(
            { x: bp.x, y: bp.y + 2.0, z: bp.z },
            6.5,
            0xf43f5e,
          );
          this.vfx.spawnVelocitySparkBurst(
            { x: bp.x, y: bp.y + 2.2, z: bp.z },
            28,
            {
              colorHex: 0xfef08a,
              endColorHex: 0xf43f5e,
              speedMin: 6.5,
              speedRange: 8.5,
              gravity: 10,
            },
          );
          setTimeout(() => {
            if (!this.inMatch) return;
            this.vfx.spawnExplosion(
              { x: bp.x + 1.6, y: bp.y + 2.3, z: bp.z - 1.2 },
              3.2,
            );
            this.audio.playExplosion(3.2, bp);
          }, 190);
          setTimeout(() => {
            if (!this.inMatch) return;
            this.vfx.spawnRefractionShockwave(
              { x: bp.x, y: bp.y + 2.4, z: bp.z },
              8.2,
              0xfacc15,
            );
            this.vfx.spawnVictoryBurst(
              { x: bp.x, y: bp.y + 2.8, z: bp.z },
              0xfacc15,
            );
          }, 390);
        }
      } else if (
        ev.type === "HAZARD_TRIGGERED" &&
        ev.hazardType === "blast_barrel" &&
        this.matchState?.activePlayerId === localId
      ) {
        this.matchBarrelChains += 1;
      } else if (
        ev.type === "EVO_POD_COLLECTED" &&
        ev.playerId === localId &&
        ev.podKind === "coin_cache" &&
        (this.activeCampaignMission !== null ||
          this.onlineLobby?.mode !== "online")
      ) {
        // Mid-match Campaign / Solo PvE dopamine salvage: +12 persistent Forge Alloy + Style boost + gold spark burst!
        this.campaignCacheSalvaged = true;
        this.progression.addFieldForgeAlloy(12);
        this.matchStylePoints += 75;
        const grade = resolveStyleGrade(this.matchStylePoints);
        this.matchStyleGradeTier = Math.max(this.matchStyleGradeTier, grade.tier);
        this.hud.updateCombatStyleMeter({
          visible: true,
          stylePoints: this.matchStylePoints,
          comboStreak: this.matchComboStreak,
          recentCallout: "GOLDEN CACHE! +12 ALLOY",
        });
        this.audio.playDopamineFanfare("bounty");
        if (localCritter) {
          const lPos = this.rigSync.getLivePosition(localCritter);
          this.vfx.spawnVelocitySparkBurst(
            { x: lPos.x, y: lPos.y + 0.9, z: lPos.z },
            16,
            {
              colorHex: 0xfde047,
              endColorHex: 0xf97316,
              speedMin: 4.5,
              speedRange: 5.5,
              gravity: 11,
            },
          );
          this.spawnWorldPopup(
            { x: lPos.x, y: lPos.y + 2.1, z: lPos.z },
            "+12 FORGE ALLOY!",
            "event",
            "crit",
          );
        }
      }
    }
  }

  private handleLobbyUpdate(lobby: LobbyViewState): void {
    this.onlineLobby = lobby;
    if (lobby.mode === "online" && lobby.connected && !lobby.error) {
      this.hud.setMultiplayerError(null);
      if (lobby.roomCode !== null) {
        this.hud.hideToast();
      }
    }
    // Host clicked "Rematch in Lobby" from online MATCH_OVER: smoothly return room to lobby UI without disconnecting
    if (
      this.inMatch &&
      this.matchState?.phase === "MATCH_OVER" &&
      lobby.mode === "online" &&
      lobby.roomCode !== null
    ) {
      this.inMatch = false;
      this.matchState = null;
      this.activeWorldKey = "";
      this.appliedCarveCount = 0;
      this.resetMatchTransientState();
      this.syncInputGameplayActive();
      this.applyLobbyPreviewWorld(
        lobby.theme,
        true,
        this.progression.getProfile(),
      );
      this.lastMusicContext = null;
      this.updateAdaptiveMusicMood();
      this.hud.showToast(`Returned to Room ${lobby.roomCode} for rematch!`, "info");
    }
    if (!this.inMatch) {
      if (lobby.maxRounds !== undefined && lobby.supportsReadyCheck !== false) {
        this.lobbySelection.maxRounds = lobby.maxRounds;
      }
      if (lobby.mapScale) {
        this.lobbySelection.mapScale = lobby.mapScale;
      }
      if (lobby.botDifficulty) {
        this.lobbySelection.botDifficulty = lobby.botDifficulty;
      }
      if (lobby.isPublic !== undefined) {
        this.lobbySelection.isPublic = lobby.isPublic;
      }
      if (lobby.startingLoadout && lobby.startingLoadout.length > 0) {
        this.lobbySelection.startingLoadout = [...lobby.startingLoadout];
      }
      if (lobby.theme !== this.lobbyShowcase.previewTheme) {
        this.applyLobbyPreviewWorld(
          lobby.theme,
          true,
          this.progression.getProfile(),
        );
      }
      this.refreshLobbyHud();
    }
  }

  private handleStateSnapshot(state: MatchState): void {
    const prevPhase = this.matchState?.phase ?? null;
    const prevRound = this.matchState?.round ?? 0;
    const wasInMatch = this.inMatch;
    this.matchState = state;
    this.inMatch = true;
    if (!wasInMatch) {
      this.hud.hideToast();
      this.lobbyShowcase.setDioramaVisible(false);
      this.hud.setActivePvEForgeLevels(
        this.gameClient.getMode() === "online"
          ? null
          : (this.progression.getProfile().forgeLevels ?? null),
      );
    }
    if (this.gameClient.getMode() === "online") {
      this.isDailyPuzzleMatch = false;
    }
    const startedNewRound =
      (prevRound > 0 && state.round !== prevRound) ||
      (prevPhase === "ROUND_DRAFT" && state.phase === "ACTIVE");
    if (
      (startedNewRound ||
        state.phase === "FINAL_FLOOD" ||
        state.phase === "MATCH_OVER") &&
      this.hud.isArmoryOpen()
    ) {
      this.hud.setArmoryOpen(false);
    }
    this.syncInputGameplayActive();

    if (this.announcedMatchId !== state.matchId) {
      this.announcedMatchId = state.matchId;
      this.lastTurnPhase = state.phase;
      this.lastActivePlayerId = state.activePlayerId;
      this.lastActivePlayerName =
        state.critters.find((c) => c.id === state.activePlayerId)?.name ?? "";
      this.shotFiredThisActiveTurn = false;
      if (!this.replayController && !this.replayRecorder.isRecording()) {
        const inferredConfig: MatchConfig = {
          roomCode: state.roomCode,
          matchId: state.matchId,
          seed: state.seed,
          theme: state.theme,
          mode: state.mode,
          mapScale: state.mapScale,
          maxRounds: state.maxRounds,
          ...(state.gauntlet ? { gauntletStage: state.gauntlet.stageIndex } : {}),
          players: state.critters.map((c) => ({
            id: c.id,
            name: c.name,
            species: c.species,
            team: c.team,
            isBot: c.isBot,
            color: c.color,
            startingLoadout: [...c.loadout],
          })),
        };
        this.replayRecorder.startMatch(inferredConfig);
        this.lastCompletedReplay = null;
      }
      this.announcer.preloadMatchClips();
      if (!this.replayController && !this.isAgentMode) {
        this.announcer.announce("match_start", { round: state.round });
      }
      // Lazy-load only the species participating in this match
      for (const c of state.critters) {
        void loadSpeciesModel(c.species);
      }
    } else if (this.lastTurnPhase === null) {
      this.lastTurnPhase = state.phase;
      this.lastActivePlayerId = state.activePlayerId;
      this.lastActivePlayerName =
        state.critters.find((c) => c.id === state.activePlayerId)?.name ?? "";
    } else if (this.lastActivePlayerId && !this.lastActivePlayerName) {
      this.lastActivePlayerName =
        state.critters.find((c) => c.id === this.lastActivePlayerId)?.name ?? "";
    }

    if (state.phase === "MATCH_OVER" && this.paused) {
      this.setMatchPaused(false);
    }

    const gauntletStage =
      state.mode === "gauntlet" && state.gauntlet
        ? state.gauntlet.stageIndex
        : 1;
    const worldSeed =
      state.mode === "gauntlet" && gauntletStage > 1
        ? state.seed + gauntletStage * 7919
        : state.seed;
    const worldKey = `${state.matchId}:${worldSeed}:${state.theme}:${state.mapScale}:s${gauntletStage}`;
    let roundSnappedWater = false;

    if (
      worldKey !== this.activeWorldKey ||
      state.carveLog.length < this.appliedCarveCount
    ) {
      this.activeWorldKey = worldKey;
      this.lastMatchRound = state.round;
      this.lastObservedBossPhase = state.boss?.phase ?? 0;
      this.gauntletStageCleared = false;
      this.hud.setGauntletStageCleared(false);
      this.activeWorld = new SdfWorld(worldSeed, state.theme, state.mapScale);
      this.worldScene.configureForWorldSize(
        this.activeWorld.worldWidth,
        this.activeWorld.worldHeight,
        this.activeWorld.worldDepth,
      );
      this.worldScene.setTheme(this.activeWorld.theme);
      this.terrainRenderer.setTheme(this.activeWorld.theme);
      this.worldScene.setRoundAtmosphere(state.round, state.maxRounds);
      this.worldScene.setLobbyDioramaFocus(0);
      this.syncAtmosphereSun();
      this.worldScene.setWaterLevel(state.waterLevel, true);
      this.worldScene.setFloodIntensity(0);
      roundSnappedWater = true;
      this.vfx.setWorldBounds(
        this.activeWorld.worldWidth,
        this.activeWorld.worldHeight,
        this.activeWorld.worldDepth,
      );
      this.appliedCarveCount = 0;
      for (const op of state.carveLog) {
        this.activeWorld.applyCarve(op);
        this.appliedCarveCount += 1;
      }
      this.shadowFocusPos = {
        x: this.activeWorld.centerX,
        y: 8,
        z: this.activeWorld.centerZ,
      };
      this.terrainRenderer.rebuildAll(this.activeWorld);
      this.terrainRenderer.setWaterLevel(state.waterLevel);
      this.worldScene.updateShorelineFromWorld(this.activeWorld, state.waterLevel);
      this.markShorelineBaked(state.waterLevel);

      const avoidPoints: Vec3[] = [
        ...state.critters.map((c) => c.position),
        ...(state.hazards ?? []).map((h) => h.position),
        ...(state.watchtowers ?? []).map((w) => w.position),
      ];
      if (state.boss) {
        avoidPoints.push(state.boss.position);
      }
      for (const bridge of state.bridges ?? []) {
        avoidPoints.push(bridge.start, bridge.end);
        for (const t of [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875] as const) {
          avoidPoints.push({
            x: bridge.start.x + (bridge.end.x - bridge.start.x) * t,
            y: bridge.start.y + (bridge.end.y - bridge.start.y) * t,
            z: bridge.start.z + (bridge.end.z - bridge.start.z) * t,
          });
        }
      }
      this.environmentProps.clearBridges();
      this.environmentProps.clearWatchtowers();
      this.environmentProps.rebuild(
        this.activeWorld,
        state.waterLevel,
        avoidPoints,
      );
      if (state.carveLog.length > 0) {
        this.environmentProps.pruneAfterCarve(this.activeWorld, state.waterLevel);
      }
      this.environmentProps.syncHazards(state.hazards ?? [], this.elapsedSec);
      this.environmentProps.syncBridges(state.bridges ?? [], this.elapsedSec);
      this.environmentProps.syncWatchtowers(
        state.watchtowers ?? [],
        this.elapsedSec,
      );

      this.foliageCards.setSunDirection(getThemeSunDirection(this.activeWorld.theme));
      this.foliageCards.rebuild(this.activeWorld, state.waterLevel, [
        ...avoidPoints,
        ...this.environmentProps.getFoliageExclusionPoints(),
      ]);
      if (state.carveLog.length > 0) {
        for (const op of state.carveLog) {
          this.foliageCards.clearInCrater(op.center, op.radius);
          if (op.shape === "capsule" && op.end) {
            this.foliageCards.clearInCrater(op.end, op.radius);
          }
        }
        this.foliageCards.pruneUndermined(this.activeWorld, state.waterLevel);
      }

      this.bossRenderer.sync(state.boss ?? null, 0, this.elapsedSec);
      this.clearRoundTransientVisuals();
      this.cameraRig.resetForNewMatch();
      // Pre-compile scene & VFX shaders ahead of first shot so ability activation never stutters
      this.worldScene.prewarmShaders(this.cameraRig.camera);
    } else {
      if (state.round !== this.lastMatchRound) {
        this.lastMatchRound = state.round;
        this.worldScene.setRoundAtmosphere(state.round, state.maxRounds);
        this.syncAtmosphereSun();
        this.worldScene.setWaterLevel(state.waterLevel, true);
        this.worldScene.setFloodIntensity(0);
        roundSnappedWater = true;

        this.clearRoundTransientVisuals();
        this.cameraRig.setSpectatorOverride(false);
        this.environmentProps.syncHazards(state.hazards ?? [], this.elapsedSec);
        this.environmentProps.syncBridges(state.bridges ?? [], this.elapsedSec);
        this.environmentProps.syncWatchtowers(
          state.watchtowers ?? [],
          this.elapsedSec,
        );

        if (state.round > 1 && state.mode !== "gauntlet") {
          const starterName = state.critters.find(
            (c) => c.id === state.activePlayerId,
          )?.name;
          this.hud.showTurnBanner(
            `ROUND ${state.round} / ${state.maxRounds}`,
            starterName
              ? `${starterName} opens first · 150 HP!`
              : "Battle scars remain · Fight to the KO!",
            "pod",
          );
        }
      } else if (!isShotVisualFreezeActive(this.shotController.playback)) {
        this.environmentProps.syncBridges(state.bridges ?? [], this.elapsedSec);
        this.environmentProps.syncWatchtowers(
          state.watchtowers ?? [],
          this.elapsedSec,
        );
      }

      if (
        !this.shotController.playback &&
        state.carveLog.length > this.appliedCarveCount
      ) {
        this.flushPendingCarves(state);
      }
    }

    if (!roundSnappedWater) {
      this.worldScene.setWaterTargetLevel(state.waterLevel);
    }

    // Dramatic Boss Phase-Shift Escalation (War Horn + Crimson Pulse + Shockwave + Priority Radio)
    const liveBoss = state.boss;
    if (liveBoss && liveBoss.alive && liveBoss.phase > 1) {
      if (this.lastObservedBossPhase > 0 && liveBoss.phase > this.lastObservedBossPhase) {
        const isOverdrive = liveBoss.phase >= 3;
        this.audio.playBossPhaseHorn(liveBoss.phase);
        this.worldScene.triggerPostImpactPulse(isOverdrive ? 0.92 : 0.65);
        this.cameraRig.addShake(isOverdrive ? 0.52 : 0.34);
        const bp = liveBoss.position;
        this.vfx.spawnRefractionShockwave(
          { x: bp.x, y: bp.y + 2.0, z: bp.z },
          isOverdrive ? 7.2 : 5.4,
          isOverdrive ? 0xf43f5e : 0xf97316,
        );
        this.spawnWorldPopup(
          { x: bp.x, y: bp.y + 3.6, z: bp.z },
          isOverdrive ? "PHASE 3: OVERDRIVE!" : "PHASE 2: IRONBARRAGE!",
          "event",
          "crit",
        );
        if (
          this.activeCampaignMission?.radioComms.onBossPhase &&
          !this.campaignBossPhaseAnnounced
        ) {
          this.campaignBossPhaseAnnounced = true;
          this.hud.showCampaignRadio(
            this.activeCampaignMission.radioComms.onBossPhase,
            { priority: true, durationMs: 6200 },
          );
        }
      }
      this.lastObservedBossPhase = liveBoss.phase;
    } else if (liveBoss && liveBoss.alive) {
      this.lastObservedBossPhase = Math.max(this.lastObservedBossPhase, liveBoss.phase);
    }
    this.terrainRenderer.setWaterLevel(state.waterLevel);
    if (Math.abs(state.waterLevel - this.lastShorelineWaterLevel) >= 0.1) {
      this.worldScene.updateShorelineFromWorld(this.activeWorld, state.waterLevel);
      this.markShorelineBaked(state.waterLevel);
    }

    let floodIntensity = 0;
    if (state.phase === "FINAL_FLOOD") {
      const targetY = state.floodTargetWaterLevel ?? 24;
      const frac = Math.max(
        0,
        Math.min(1, (state.waterLevel - 4.0) / Math.max(1, targetY - 4.0)),
      );
      floodIntensity = 0.5 + 0.5 * frac;
    }
    this.worldScene.setFloodIntensity(floodIntensity);
    this.rigSync.syncFromState(state, this.shotController.playback);

    const localId = this.gameClient.getPlayerId();
    this.hud.refreshArmoryAndCoinsImmediate(state, localId);
    const localCritter = state.critters.find((c) => c.id === localId) ?? null;
    if (
      state.overdriveGrantedRound !== undefined &&
      state.overdriveGrantedRound >= state.round &&
      state.round > this.lastOverdriveAnnouncedRound
    ) {
      this.lastOverdriveAnnouncedRound = state.round;
      this.audio.playOverdriveAlert(state.round);
      this.worldScene.triggerPostImpactPulse(0.55);
      if (localCritter && localCritter.alive) {
        const hp = this.rigSync.getLivePosition(localCritter);
        this.vfx.spawnRefractionShockwave(
          { x: hp.x, y: hp.y + 1.1, z: hp.z },
          3.4,
          0xfbbf24,
        );
        this.spawnWorldPopup(
          { x: hp.x, y: hp.y + 2.4, z: hp.z },
          "OVERDRIVE READY! [7]",
          "event",
          "crit",
        );
      }
    }
    if (localCritter) {
      const isControlling =
        state.activePlayerId === localId &&
        localCritter.alive &&
        (state.phase === "ACTIVE" || state.phase === "RETREAT");
      const localGliding = localId !== null && this.grappleGlides.has(localId);
      const freezeLocalPos = isShotVisualFreezeActive(this.shotController.playback);

      const { startedNewTurn } = this.movement.syncFromSnapshot(
        localCritter,
        state,
        isControlling,
        localGliding,
        freezeLocalPos,
      );

      if (startedNewTurn) {
        this.shotController.clearPendingMeta();
        if (state.phase === "ACTIVE") {
          const windSpd = Math.hypot(state.wind.x, state.wind.z);
          if (
            Number.isFinite(this.lastTurnWindX) &&
            Number.isFinite(this.lastTurnWindZ) &&
            Math.hypot(
              state.wind.x - this.lastTurnWindX,
              state.wind.z - this.lastTurnWindZ,
            ) >= 0.75
          ) {
            this.audio.playWindShiftBreeze(windSpd);
            this.hud.showVisualSoundCue("Wind Shift", "center");
          }
          this.lastTurnWindX = state.wind.x;
          this.lastTurnWindZ = state.wind.z;
          if (!this.isAgentMode) {
            this.hud.showTurnBanner(
              "YOUR TURN",
              `Round ${state.round}/${state.maxRounds} · Wind ${windSpd.toFixed(1)} m/s`,
              "mine",
              localCritter.species,
            );
            if (
              localCritter.alive &&
              localCritter.hp > 0 &&
              localCritter.hp <= localCritter.maxHp * 0.3
            ) {
              this.audio.playCriticalVitalityPulse();
              this.hud.showVisualSoundCue("Low Vitality Pulse", "center");
            }
          }
          const aimYaw = computeInitialTurnYaw(
            this.activeWorld,
            state,
            localCritter,
          );
          const presetAim = computeArcModeToggleAim(
            aimYaw,
            this.selectedGadget,
            this.arcMode,
          );
          this.input.setAim(presetAim.yaw, presetAim.pitch);
          this.cameraRig.orientTabletopBehind(aimYaw);
        } else if (state.phase === "RETREAT") {
          if (!this.isAgentMode) {
            this.hud.showTurnBanner(
              "RETREAT! 6s",
              "Run to cover or press [B] BRACE!",
              "retreat",
              localCritter.species,
            );
          }
        }
      }

      const curCharges = localCritter.gadgetCharges[this.selectedGadget];
      const isActiveOverdrive =
        localCritter.overdriveGadget === this.selectedGadget &&
        curCharges !== null &&
        curCharges > 0;
      if (
        !isActiveOverdrive &&
        (!localCritter.loadout.includes(this.selectedGadget) ||
          (curCharges !== null && curCharges <= 0))
      ) {
        this.selectedGadget = "gale_mortar";
        this.input.setSelectedGadget("gale_mortar");
      }
    }

    if (state.phase === "MATCH_OVER" && this.rewardedMatchId !== state.matchId) {
      this.rewardedMatchId = state.matchId;
      if (!this.replayController && !this.gameClient.isSpectator()) {
        this.awardEndOfMatchEssence(state, localCritter);
      }
      if (!this.replayController && this.replayRecorder.isRecording()) {
        this.lastCompletedReplay = this.replayRecorder.exportReplay();
      }
    }
  }

  private spawnWorldPopup(
    worldPos: Vec3,
    text: string,
    tone: "damage" | "heal" | "shield" | "event",
    tier?: FloatingPopupTier,
  ): void {
    const projected = this.popupProjVec
      .set(worldPos.x, worldPos.y, worldPos.z)
      .project(this.cameraRig.camera);
    if (
      !Number.isFinite(projected.x) ||
      !Number.isFinite(projected.y) ||
      !Number.isFinite(projected.z) ||
      projected.z < -1 ||
      projected.z > 1 ||
      Math.abs(projected.x) > 1.15 ||
      Math.abs(projected.y) > 1.15
    ) {
      return;
    }
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    const screenX = (projected.x * 0.5 + 0.5) * width;
    const screenY = (-projected.y * 0.5 + 0.5) * height;
    this.hud.spawnFloatingPopup(text, screenX, screenY, tone, tier);
  }

  private applyBoreSlices(sliceOps: CarveOp[], waterLevel: number): void {
    const dirty = new Set<string>();
    for (const op of sliceOps) {
      this.foliageCards.clearInCrater(op.center, op.radius);
      if (op.shape === "capsule" && op.end) {
        this.foliageCards.clearInCrater(op.end, op.radius);
      }
      for (const key of this.activeWorld.applyCarve(op)) {
        dirty.add(key);
      }
    }
    if (dirty.size === 0) return;
    const dirtyList = Array.from(dirty);
    void this.terrainRenderer.rebuildCarvesOffThread(
      this.activeWorld,
      sliceOps,
      dirtyList,
    );
    const collapsed = this.environmentProps.pruneUnderminedProps(
      this.activeWorld,
      waterLevel,
    );
    this.foliageCards.pruneUndermined(this.activeWorld, waterLevel);
    if (this.matchState) {
      this.environmentProps.syncBridges(
        this.matchState.bridges ?? [],
        this.elapsedSec,
      );
    }
    if (collapsed.length > 0) {
      this.vfx.spawnPropCollapseDebris(collapsed);
      this.playCollapsedPropFoley(collapsed);
    }
    if (dirtyList.some((key) => key.includes(",0,"))) {
      // Defer 256x256 SDF shoreline texture rebake while a shot is actively flying/detonating
      // so impact frames never hitch; flushDirtyShoreline runs cleanly once shot playback finishes.
      if (this.shotController.playback !== null) {
        this.shorelineDirty = true;
      } else {
        const bakeNowMs = performance.now();
        if (bakeNowMs - this.lastShorelineBakeMs >= SHORELINE_BORE_THROTTLE_MS) {
          this.worldScene.updateShorelineFromWorld(this.activeWorld, waterLevel);
          this.markShorelineBaked(waterLevel);
        } else {
          this.shorelineDirty = true;
        }
      }
    }
  }

  private flushPendingCarves(
    state: MatchState,
    skipBoreCapsule?: BoreCapsuleState | null,
  ): void {
    if (state.carveLog.length <= this.appliedCarveCount) {
      return;
    }
    const dirty = new Set<string>();
    const appliedOps: CarveOp[] = [];
    for (let i = this.appliedCarveCount; i < state.carveLog.length; i++) {
      const op = state.carveLog[i];
      if (!op) continue;
      // Avoid a redundant 7th carve & chunk rebuild if progressive Burrow Bore slices already carved it
      if (skipBoreCapsule && isMatchingBoreCapsule(op, skipBoreCapsule)) {
        continue;
      }
      appliedOps.push(op);
      this.foliageCards.clearInCrater(op.center, op.radius);
      if (op.shape === "capsule" && op.end) {
        this.foliageCards.clearInCrater(op.end, op.radius);
      }
      if (op.shape === "sphere" && op.radius >= 1.2) {
        this.terrainRenderer.registerBlastCrater(op.center, op.radius);
      }
      for (const key of this.activeWorld.applyCarve(op)) {
        dirty.add(key);
      }
    }
    this.appliedCarveCount = state.carveLog.length;
    if (dirty.size > 0) {
      const dirtyList = Array.from(dirty);
      void this.terrainRenderer.rebuildCarvesOffThread(
        this.activeWorld,
        appliedOps,
        dirtyList,
      );
      const collapsed = this.environmentProps.pruneUnderminedProps(
        this.activeWorld,
        state.waterLevel,
      );
      this.foliageCards.pruneUndermined(this.activeWorld, state.waterLevel);
      this.environmentProps.syncBridges(state.bridges ?? [], this.elapsedSec);
      if (collapsed.length > 0) {
        this.vfx.spawnPropCollapseDebris(collapsed);
        this.playCollapsedPropFoley(collapsed);
      }
      if (dirtyList.some((key) => key.includes(",0,"))) {
        if (this.shotController.playback !== null) {
          this.shorelineDirty = true;
        } else {
          this.worldScene.updateShorelineFromWorld(this.activeWorld, state.waterLevel);
          this.markShorelineBaked(state.waterLevel);
        }
      }
    }
  }

  private handleFireAction(power: number, perfectLaunch = false): void {
    const state = this.matchState;
    const localId = this.gameClient.getPlayerId();
    if (
      !state ||
      !localId ||
      state.phase !== "ACTIVE" ||
      state.activePlayerId !== localId
    ) {
      return;
    }
    const localCritter = state.critters.find((c) => c.id === localId);
    if (!localCritter || !localCritter.alive) return;

    const gadgetDef = GADGET_CATALOG[this.selectedGadget];
    if (gadgetDef.requiresDronePing && !this.dronePing) {
      this.hud.showToast(
        "Seeker Firefly locked onto crosshair! (Tip: Hover or click a rival for homing lock)",
        "info",
      );
    }

    const aim = this.input.getAim();
    this.input.cancelCharge();
    if (localCritter.moveStamina <= 0 && this.movement.grounded) {
      this.movement.pos.set(
        localCritter.position.x,
        localCritter.position.y,
        localCritter.position.z,
      );
    }
    this.gameClient.sendMove(
      { x: this.movement.pos.x, y: this.movement.pos.y, z: this.movement.pos.z },
      aim.yaw,
      aim.pitch,
      { x: 0, y: 0, z: 0 },
    );

    const dir = computeAimDirection(aim.yaw, aim.pitch);
    if (gadgetDef.turnEnding && this.selectedGadget !== "quake_club") {
      this.shotController.pendingLocalShotMeta = {
        gadgetId: this.selectedGadget,
        origin: {
          x: this.movement.pos.x,
          y: this.movement.pos.y + 0.6,
          z: this.movement.pos.z,
        },
        power,
        perfectLaunch,
      };
    }
    if (this.gameClient.getMode() !== "online") {
      const forgeLevels = this.progression.getCachedForgeLevels();
      const fTier =
        forgeLevels[this.selectedGadget as StandardGadgetId] ?? 1;
      if (fTier >= 2) {
        const tierHex: Record<number, number> = {
          2: 0x34d399,
          3: 0x38bdf8,
          4: 0xc084fc,
          5: 0xfbbf24,
        };
        this.vfx.spawnVelocitySparkBurst(
          {
            x: this.movement.pos.x + dir.x * 0.55,
            y: this.movement.pos.y + 0.68,
            z: this.movement.pos.z + dir.z * 0.55,
          },
          8 + fTier * 2,
          { colorHex: tierHex[fTier] ?? 0x34d399, endColorHex: 0xfde68a },
        );
      }
    }
    this.quickStartFired = true;
    this.tutorialStore.recordAction("fire_shot");
    this.hud.recordOnboardingAction("fire");
    this.gameClient.sendFire(
      this.selectedGadget,
      dir,
      power,
      this.dronePing ?? undefined,
      perfectLaunch,
    );
  }

  private handleUtilityAction(): void {
    if (this.paused || this.hud.isArmoryOpen()) return;
    const state = this.matchState;
    const localId = this.gameClient.getPlayerId();
    if (
      !state ||
      !localId ||
      state.phase !== "ACTIVE" ||
      state.activePlayerId !== localId
    ) {
      return;
    }
    const localCritter = state.critters.find((c) => c.id === localId);
    if (!localCritter || !localCritter.alive) return;

    const utilityGadget = resolveUtilityGadget(localCritter, this.selectedGadget);
    if (!utilityGadget) {
      this.hud.showToast(
        "No utility gadget ready — buy Grapple, Seeker, or Mend Brew in Armory [B]!",
        "info",
      );
      return;
    }
    if (!localCritter.loadout.includes(utilityGadget)) return;
    const charges = localCritter.gadgetCharges[utilityGadget];
    if (charges !== null && charges <= 0) return;

    if (utilityGadget === "vine_grapple" && localCritter.grappleUsedThisTurn) {
      this.hud.showToast("Vine Grapple already used this turn!", "info");
      return;
    }
    if (utilityGadget === "mend_brew" && localCritter.hp >= localCritter.maxHp) {
      this.hud.showToast("Already at full HP!", "info");
      return;
    }

    const aim = this.input.getAim();
    const dir = computeAimDirection(aim.yaw, aim.pitch);

    if (utilityGadget === "vine_grapple") {
      const grappleReach = this.getEffectiveLocalGrappleReach(
        state.mapScale,
        localCritter.species,
      );
      const origin: Vec3 = {
        x: this.movement.pos.x,
        y: this.movement.pos.y + 0.6,
        z: this.movement.pos.z,
      };
      const grappleHit = sampleGrappleTarget(
        this.activeWorld,
        origin,
        dir,
        grappleReach,
        state.waterLevel,
        state.evoPods,
      );
      if (!grappleHit) {
        this.hud.showToast(
          "No cliff or Evo Pod in grapple range — aim closer!",
          "error",
        );
        this.announcer.announce("grapple_whiff", {
          actor: localCritter.name,
          weapon: GADGET_CATALOG.vine_grapple.name,
          gadgetId: "vine_grapple",
        });
        return;
      }
    }

    this.gameClient.sendMove(
      { x: this.movement.pos.x, y: this.movement.pos.y, z: this.movement.pos.z },
      aim.yaw,
      aim.pitch,
      { x: 0, y: 0, z: 0 },
    );
    if (utilityGadget !== "mend_brew") {
      this.audio.playLaunch(utilityGadget);
    }
    this.gameClient.sendUtility(utilityGadget, dir);
  }

  private handleSpeciesSkillAction(): void {
    const state = this.matchState;
    const localId = this.gameClient.getPlayerId();
    if (
      !this.inMatch ||
      !state ||
      !localId ||
      this.paused ||
      this.hud.isArmoryOpen() ||
      this.hud.isCodexOpen() ||
      this.settingsModal.isOpen() ||
      this.replayController ||
      this.gameClient.isSpectator()
    ) {
      return;
    }
    if (state.phase !== "ACTIVE" || state.activePlayerId !== localId) {
      return;
    }
    const localCritter = state.critters.find((c) => c.id === localId);
    if (!localCritter || !localCritter.alive) {
      return;
    }
    const skillDef = SPECIES_SKILL_CATALOG[localCritter.speciesSkillId];
    if ((localCritter.speciesSkillCharges ?? 0) <= 0) {
      this.hud.showToast(
        `${skillDef.name} already used this round!`,
        "info",
      );
      return;
    }
    this.input.cancelCharge();
    const aim = this.input.getAim();
    const dir = computeAimDirection(aim.yaw, aim.pitch);
    const power = clamp(this.input.getAimPower(), 0.25, 1.0);
    this.gameClient.sendMove(
      { x: this.movement.pos.x, y: this.movement.pos.y, z: this.movement.pos.z },
      aim.yaw,
      aim.pitch,
      { x: 0, y: 0, z: 0 },
    );
    this.audio.playSpeciesBark(localCritter.species, "fire", {
      x: this.movement.pos.x,
      y: this.movement.pos.y,
      z: this.movement.pos.z,
    });
    this.audio.playLaunch(
      skillDef.turnEnding ? "gale_mortar" : "vine_grapple",
      {
        x: this.movement.pos.x,
        y: this.movement.pos.y + 0.6,
        z: this.movement.pos.z,
      },
    );
    if (skillDef.turnEnding) {
      this.hud.recordOnboardingAction("fire");
    }
    this.gameClient.sendSpeciesSkill(
      dir,
      power,
      this.lastTabletopCursorTarget?.point ?? this.dronePing ?? undefined,
    );
  }

  private triggerKoComedyScenario(
    params: KoComedyTriggerParams,
  ): KoComedyTriggerResult | null {
    const rig = this.rigSync.get(params.critterId) ?? null;
    const result = this.koComedy.triggerKoScenario({
      critterId: params.critterId,
      name: params.name,
      position: params.position,
      isWaterKo: params.isWaterKo,
      ...(params.scenario ? { scenario: params.scenario } : {}),
      rig,
    });
    return result;
  }

  private handleRetreatBurrow(): void {
    const state = this.matchState;
    const localId = this.gameClient.getPlayerId();
    if (
      !state ||
      !localId ||
      state.activePlayerId !== localId ||
      (state.phase !== "ACTIVE" && state.phase !== "RETREAT")
    ) {
      return;
    }
    const localCritter = state.critters.find((c) => c.id === localId);
    if (!localCritter || !localCritter.alive) return;

    const aim = this.input.getAim();
    if (
      localCritter.apex === "sky_bomber" &&
      !localCritter.skyBomberDropUsedThisTurn
    ) {
      if (
        this.activeWorld.isSolid(
          this.movement.pos.x,
          this.movement.pos.y - 1.5,
          this.movement.pos.z,
        )
      ) {
        this.hud.showToast(
          "Sky Bomber Drop requires jumping or gliding in mid-air!",
          "info",
        );
        return;
      }
      this.gameClient.sendMove(
        { x: this.movement.pos.x, y: this.movement.pos.y, z: this.movement.pos.z },
        aim.yaw,
        aim.pitch,
        { x: 0, y: 0, z: 0 },
      );
      this.audio.playLaunch("gale_mortar");
      this.gameClient.sendUtility("sky_bomber_drop", { x: 0, y: -1, z: 0 });
      this.hud.showToast("Sky Bomber air-drop away!", "success");
      return;
    }
    if (state.phase === "RETREAT") {
      if (localCritter.equipped.offense === "burrow_claws") {
        if (localCritter.retreatBurrowUsedThisTurn) {
          this.hud.showToast("Retreat foxhole already dug this turn!", "info");
          return;
        }
        this.gameClient.sendMove(
          { x: this.movement.pos.x, y: this.movement.pos.y, z: this.movement.pos.z },
          aim.yaw,
          aim.pitch,
          { x: 0, y: 0, z: 0 },
        );
        const dir = computeAimDirection(aim.yaw, Math.min(-0.1, aim.pitch));
        this.audio.playLaunch("burrow_bore");
        this.gameClient.sendRetreatBurrow(dir);
        return;
      }
      this.hud.showToast(
        "Equip Burrow Claws or Sky Bomber Apex for [F] Special!",
        "info",
      );
    }
  }

  private handleDroneNudge(dir: Vec3): void {
    const state = this.matchState;
    const localId = this.gameClient.getPlayerId();
    if (!state || !localId) return;
    const localCritter = state.critters.find((c) => c.id === localId);
    if (!localCritter || localCritter.alive || localCritter.droneNudgeUsedThisTurn) {
      return;
    }
    this.gameClient.sendDroneNudge({ x: dir.x * 1.5, y: 0, z: dir.z * 1.5 });
  }

  private handleToggleArcMode(): void {
    const state = this.matchState;
    const localId = this.gameClient.getPlayerId();
    if (
      !this.inMatch ||
      !state ||
      !localId ||
      state.phase !== "ACTIVE" ||
      state.activePlayerId !== localId ||
      isInstantFireGadget(this.selectedGadget)
    ) {
      return;
    }
    const localCritter = state.critters.find((c) => c.id === localId);
    if (!localCritter || !localCritter.alive) return;

    const nextMode: BallisticArcMode =
      this.arcMode === "direct" ? "lob" : "direct";
    this.arcMode = nextMode;
    this.audio.playUiClick();
    this.tutorialStore.recordAction("toggle_arc");

    const aim = this.input.getAim();
    const nextAim = computeArcModeToggleAim(
      aim.yaw,
      this.selectedGadget,
      nextMode,
    );
    this.input.setAim(nextAim.yaw, nextAim.pitch);

    this.hud.showToast(
      nextMode === "lob"
        ? "High Lob Arc — clears ridges & cliffs"
        : "Flat Direct Arc — fast & low wind drift",
      "info",
    );
  }

  private handleTabletopCursorAim(clientX: number, clientY: number): void {
    if (
      !this.inMatch ||
      !this.matchState ||
      this.paused ||
      this.hud.isArmoryOpen() ||
      this.settingsModal.isOpen()
    ) {
      return;
    }
    if (this.cameraRig.getMode() !== "tabletop") {
      return;
    }
    const state = this.matchState;
    const localId = this.gameClient.getPlayerId();
    if (
      !localId ||
      state.activePlayerId !== localId ||
      (state.phase !== "ACTIVE" && state.phase !== "RETREAT")
    ) {
      return;
    }
    const localCritter = state.critters.find((c) => c.id === localId);
    if (!localCritter || !localCritter.alive) {
      return;
    }

    const rect = this.worldScene.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.cursorNdc.set(ndcX, ndcY);
    this.cursorRaycaster.setFromCamera(this.cursorNdc, this.cameraRig.camera);

    const anchorPos =
      localCritter.moveStamina <= 0 && this.movement.grounded
        ? localCritter.position
        : this.movement.pos;
    const muzzleOrigin: Vec3 = {
      x: anchorPos.x,
      y: anchorPos.y + 0.6,
      z: anchorPos.z,
    };
    const grappleReach = this.getEffectiveLocalGrappleReach(
      state.mapScale,
      localCritter.species,
    );
    const livePositions =
      this.frameLivePositions.size > 0
        ? this.frameLivePositions
        : this.rigSync.collectLivePositions();

    const target = resolveTabletopCursorTarget({
      world: this.activeWorld,
      rayOrigin: {
        x: this.cursorRaycaster.ray.origin.x,
        y: this.cursorRaycaster.ray.origin.y,
        z: this.cursorRaycaster.ray.origin.z,
      },
      rayDir: {
        x: this.cursorRaycaster.ray.direction.x,
        y: this.cursorRaycaster.ray.direction.y,
        z: this.cursorRaycaster.ray.direction.z,
      },
      fallbackPlaneY: state.waterLevel,
      critters: state.critters,
      localPlayerId: localId,
      selectedGadget: this.selectedGadget,
      mode: state.mode,
      livePositions,
      evoPods: state.evoPods,
      localOrigin: muzzleOrigin,
      grappleReach,
      snapAssist: this.settingsStore.get().targetSnapAssist,
      boss: state.boss ?? null,
      bridges: state.bridges ?? [],
      watchtowers: state.watchtowers ?? [],
    });
    if (!target) {
      this.lastTabletopCursorTarget = null;
      this.hoveringRivalNow = false;
      return;
    }

    this.lastTabletopCursorTarget = {
      point: { ...target.point },
      kind:
        target.hoveredEnemyId !== null
          ? "rival"
          : target.hoveredBoss
            ? "boss"
            : target.hoveredPod
              ? "pod"
              : target.hitTerrain
                ? "terrain"
                : "water",
      ...(target.hoveredEnemyId ? { critterId: target.hoveredEnemyId } : {}),
    };
    this.hoveringRivalNow =
      target.hoveredEnemyId !== null || Boolean(target.hoveredBoss);

    const aim = computeTabletopGadgetAim(
      muzzleOrigin,
      target.point,
      this.selectedGadget,
      this.arcMode,
    );
    this.input.setAim(aim.yaw, aim.pitch);

    if (target.hoveredEnemyId !== null) {
      if (this.selectedGadget === "seeker_firefly") {
        this.dronePing = { ...target.point };
        this.dronePingCritterId = target.hoveredEnemyId;
      }
    }
  }

  private cycleAndFaceNextRival(): void {
    const state = this.matchState;
    const localId = this.gameClient.getPlayerId();
    if (!state || !localId) return;
    const localCritter = state.critters.find((c) => c.id === localId);
    if (!localCritter) return;
    const enemies = state.critters.filter(
      (c) => c.alive && isEnemyCritter(localCritter, c, state.mode),
    );
    const liveBoss = state.boss && state.boss.alive ? state.boss : null;
    const hasBossTarget = liveBoss !== null;
    const totalTargets = enemies.length + (hasBossTarget ? 1 : 0);
    if (totalTargets === 0) return;
    this.lastGamepadCycleRivalIndex =
      (this.lastGamepadCycleRivalIndex + 1) % totalTargets;
    if (liveBoss && this.lastGamepadCycleRivalIndex === enemies.length) {
      this.autoAimAtTargetPoint(
        {
          x: liveBoss.position.x,
          y: liveBoss.position.y + 1.8,
          z: liveBoss.position.z,
        },
        liveBoss.name,
      );
      return;
    }
    const target = enemies[this.lastGamepadCycleRivalIndex];
    if (target) {
      this.handleDronePingCritter(target.id);
    }
  }

  private autoAimAtTargetPoint(
    targetPoint: Vec3,
    targetName?: string,
  ): boolean {
    const state = this.matchState;
    const localId = this.gameClient.getPlayerId();
    if (
      !state ||
      !localId ||
      state.phase !== "ACTIVE" ||
      state.activePlayerId !== localId ||
      (isInstantFireGadget(this.selectedGadget) &&
        this.selectedGadget !== "seeker_firefly")
    ) {
      return false;
    }
    const localCritter = state.critters.find((c) => c.id === localId);
    if (!localCritter || !localCritter.alive) return false;

    const origin =
      localCritter.moveStamina <= 0 && this.movement.grounded
        ? localCritter.position
        : this.movement.pos;
    const isSeeker = this.selectedGadget === "seeker_firefly";
    const aim = computeTabletopGadgetAim(
      { x: origin.x, y: origin.y + 0.6, z: origin.z },
      targetPoint,
      this.selectedGadget,
      this.arcMode,
    );
    this.input.setAim(aim.yaw, aim.pitch);

    const distM = Math.max(
      1,
      Math.round(Math.hypot(targetPoint.x - origin.x, targetPoint.z - origin.z)),
    );
    const label = targetName ?? "Target";
    if (isSeeker) {
      this.hud.showToast(
        `HOMING LOCK: ${label} (~${distM}m · Ignores Wind) — Click to Launch!`,
        "success",
      );
    } else {
      this.hud.showToast(
        `Facing ${label} (~${distM}m) — Hold Left-Click or FIRE to stretch!`,
        "info",
      );
    }
    return true;
  }

  private applyDronePingTarget(
    point: Vec3,
    lockedCritterId: string | null,
    targetName?: string,
  ): void {
    this.dronePing = { x: point.x, y: point.y, z: point.z };
    this.dronePingCritterId = lockedCritterId;
    this.vfx.setDronePing(
      this.dronePing,
      this.selectedGadget === "seeker_firefly",
    );
    this.audio.playUiClick();
    this.tutorialStore.recordAction("aim_rival");

    if (
      this.matchState?.mode === "2v2" &&
      this.gameClient.getMode() === "online" &&
      !this.gameClient.isSpectator() &&
      !this.replayController
    ) {
      this.gameClient.sendTeamPing(this.dronePing, targetName ?? "Target");
    }

    const aimed = this.autoAimAtTargetPoint(this.dronePing, targetName);
    if (!aimed) {
      if (targetName) {
        this.hud.showToast(`Target Pinned: ${targetName}!`, "success");
      } else {
        this.hud.showToast("Waypoint pinned on island!", "info");
      }
    }
  }

  private handleDronePingCritter(critterId: string): void {
    const state = this.matchState;
    const localId = this.gameClient.getPlayerId();
    if (!state || critterId === localId) return;
    const localCritter = localId
      ? (state.critters.find((c) => c.id === localId) ?? null)
      : null;
    const critter = state.critters.find((c) => c.id === critterId && c.alive);
    if (!critter) return;
    if (localCritter && !isEnemyCritter(localCritter, critter, state.mode)) {
      return;
    }
    const pos = this.rigSync.getLivePosition(critter);
    this.applyDronePingTarget(
      { x: pos.x, y: pos.y + 0.4, z: pos.z },
      critter.id,
      critter.name,
    );
  }

  private selectGadgetByIndex(index: number): void {
    if (!this.matchState) return;
    const localId = this.gameClient.getPlayerId();
    const localCritter = this.matchState.critters.find((c) => c.id === localId);
    if (!localCritter) return;

    if (index === 6) {
      const overdrive = localCritter.overdriveGadget;
      if (!overdrive) return;
      const overdriveCharges = localCritter.gadgetCharges[overdrive];
      if (overdriveCharges === null || overdriveCharges <= 0) return;
      this.audio.playWeaponEquip(overdrive);
      this.selectedGadget = overdrive;
      this.input.setSelectedGadget(overdrive);
      this.tutorialStore.recordAction("switch_weapon_or_armory");
      return;
    }

    const picked = localCritter.loadout[index];
    if (!picked) return;
    const charges = localCritter.gadgetCharges[picked];
    if (charges !== null && charges <= 0) return;
    this.audio.playWeaponEquip(picked);
    this.selectedGadget = picked;
    this.input.setSelectedGadget(picked);
    if (picked !== "gale_mortar") {
      this.tutorialStore.recordAction("switch_weapon_or_armory");
    }
  }

  private handleTutorialCommand(command: TutorialBannerCommand): void {
    if (!this.inMatch || !this.matchState) return;
    const state = this.matchState;
    const localId = this.gameClient.getPlayerId();
    const localCritter = localId
      ? (state.critters.find((c) => c.id === localId) ?? null)
      : null;

    if (command === "pick_nearest_enemy") {
      if (
        isInstantFireGadget(this.selectedGadget) &&
        this.selectedGadget !== "seeker_firefly"
      ) {
        this.selectGadgetByIndex(0);
      }
      const nearestId = findNearestEnemyId(
        state,
        localCritter,
        this.movement.pos,
        (c) => this.rigSync.getLivePosition(c),
      );
      if (nearestId) {
        this.handleDronePingCritter(nearestId);
      }
      return;
    }

    if (command === "toggle_arc") {
      if (isInstantFireGadget(this.selectedGadget)) {
        this.selectGadgetByIndex(0);
      }
      this.handleToggleArcMode();
      return;
    }

    if (command === "select_mortar") {
      this.selectGadgetByIndex(0);
      return;
    }

    if (command === "select_scatter") {
      const idx = localCritter ? localCritter.loadout.indexOf("quake_club") : -1;
      this.selectGadgetByIndex(idx >= 0 ? idx : 1);
      return;
    }

    if (command === "select_grapple") {
      const idx = localCritter ? localCritter.loadout.indexOf("vine_grapple") : -1;
      this.selectGadgetByIndex(idx >= 0 ? idx : 2);
      return;
    }

    if (command === "power_down" || command === "power_up") {
      if (isInstantFireGadget(this.selectedGadget)) {
        this.selectGadgetByIndex(0);
      }
      this.audio.playUiClick();
      this.input.setAimPower(
        this.input.getAimPower() + (command === "power_up" ? 0.08 : -0.08),
      );
      return;
    }

    if (command === "fire_now") {
      if (
        !this.tutorialStore.isWalkthroughCompleted() &&
        isUtilityGadget(this.selectedGadget)
      ) {
        this.selectGadgetByIndex(0);
      }
      this.input.triggerUiFire();
    }
  }

  private scheduleNextFrame(): void {
    if (!this.worldScene.isSoftwareGl) {
      this.rafId = requestAnimationFrame((t) => this.loop(t));
      return;
    }
    const gl = this.worldScene.renderer.getContext();
    if (
      typeof WebGL2RenderingContext !== "undefined" &&
      gl instanceof WebGL2RenderingContext
    ) {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = (): void => {
        const status = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : null;
        if (status === gl.UNSIGNALED) {
          this.softwareTimerId = window.setTimeout(poll, 5);
        } else {
          if (sync) {
            gl.deleteSync(sync);
          }
          this.softwareTimerId = window.setTimeout(() => {
            this.rafId = requestAnimationFrame((t) => this.loop(t));
          }, 80);
        }
      };
      this.softwareTimerId = window.setTimeout(poll, 5);
      return;
    }
    this.softwareTimerId = window.setTimeout(() => {
      this.rafId = requestAnimationFrame((t) => this.loop(t));
    }, 80);
  }

  private loop(nowMs: number): void {
    const rawDeltaMs = nowMs - this.lastFrameMs;
    const frameMs =
      Number.isFinite(rawDeltaMs) && rawDeltaMs > 0.5 && rawDeltaMs <= 250
        ? rawDeltaMs
        : 16.67;
    const dtSec = Math.min(0.05, Math.max(0.001, rawDeltaMs / 1000));
    this.lastFrameMs = nowMs;

    this.advanceSingleFrame(dtSec, nowMs, frameMs);
    this.scheduleNextFrame();
  }

  private advanceSingleFrame(
    dtSec: number,
    nowMs: number,
    frameMs: number,
  ): void {
    if (this.docHidden) {
      return;
    }
    const safeFrameMs =
      Number.isFinite(frameMs) && frameMs > 0.5 ? Math.min(250, frameMs) : 16.67;
    this.smoothedFps =
      this.smoothedFps * 0.9 + (1000 / Math.max(1, safeFrameMs)) * 0.1;
    this.adaptiveGovernor.recordFrame(safeFrameMs);
    const activePreset = getGraphicsPreset(this.worldScene.getGraphicsQuality());
    this.worldScene.setAdaptivePixelRatio(
      this.adaptiveGovernor.getEffectivePixelRatio(
        typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
        activePreset,
      ),
    );

    if (!this.inMatch || !this.matchState) {
      this.elapsedSec += dtSec;
      this.hud.setChipcamActive(false);
      this.audio.updateChargeTension(0, false);
      this.worldScene.setCinematicVignette(0);
      this.worldScene.update(dtSec, this.elapsedSec);
      this.terrainRenderer.update(dtSec, this.elapsedSec);
      this.vfx.update(dtSec, this.elapsedSec);
      this.foliageCards.updateWind({ x: 1.6, y: 0, z: 0.6 }, this.elapsedSec);
      this.environmentProps.updateBridges(dtSec, this.elapsedSec);
      if (this.qaShowcaseBoss) {
        this.bossRenderer.sync(this.qaShowcaseBoss, dtSec, this.elapsedSec);
      } else {
        const bossSnap = this.bossRenderer.getVisualState();
        if (bossSnap.visible || bossSnap.activeTelegraphCount > 0) {
          this.bossRenderer.clear();
        }
      }
      if (document.body.dataset.state !== "title") {
        document.body.dataset.state = "title";
      }
      this.updateAdaptiveMusicMood();
      this.lobbyShowcase.setViewportAspect(
        typeof window !== "undefined" ? window.innerWidth : 1280,
        typeof window !== "undefined" ? window.innerHeight : 720,
      );
      const lobbyMenuNav = this.gamepad.pollMenuNav(dtSec);
      if (lobbyMenuNav.connected) {
        const activeLobbyRoot = this.settingsModal.isOpen()
          ? document.querySelector<HTMLElement>(".cs-settings-dialog")
          : this.hud.isCodexOpen()
            ? document.querySelector<HTMLElement>(".cs-codex-dialog")
            : this.hudRoot.querySelector<HTMLElement>(".cs-lobby-layer");
        if (activeLobbyRoot) {
          this.gamepad.applyMenuNavToContainer(activeLobbyRoot, lobbyMenuNav);
        }
      }
      this.shadowFocusPos = this.lobbyShowcase.updateBackdrop(
        dtSec,
        this.elapsedSec,
        this.lobbyPointerX,
        this.lobbyPointerY,
      );
      this.touchControls.setVisible(false);
      this.syncAudioListener();
      this.terrainRenderer.updateCameraOcclusion(
        this.cameraRig.camera.position,
        this.shadowFocusPos,
        false,
      );
      this.worldScene.updateStabilizedSunShadow(this.shadowFocusPos);
      if (this.qaCameraOverride) {
        this.cameraRig.camera.position.set(...this.qaCameraOverride.pos);
        this.cameraRig.camera.lookAt(...this.qaCameraOverride.lookAt);
      }
      this.worldScene.render(this.cameraRig.camera);
      return;
    }

    const nextBodyState =
      this.matchState.phase === "MATCH_OVER"
        ? "gameover"
        : this.paused
          ? "paused"
          : "playing";
    if (document.body.dataset.state !== nextBodyState) {
      document.body.dataset.state = nextBodyState;
    }

    if (this.paused && this.gameClient.getMode() === "sandbox") {
      this.input.setCanAct(false, false, false);
      this.touchControls.setVisible(false);
      const pausedPad = this.gamepad.poll(dtSec, false);
      if (pausedPad.pausePressed && !this.settingsModal.isOpen()) {
        this.audio.playUiClick();
        this.setMatchPaused(false);
      }
      this.syncAudioListener();
      this.worldScene.render(this.cameraRig.camera);
      return;
    }

    this.elapsedSec += dtSec;
    const simDtSec = this.chipcam.step(dtSec);
    const chipcamActive = this.chipcam.isActive();
    const hitStopScale = this.shotController.getHitStopScale();
    // Pause sandbox clock during Final-KO Chipcam slow-mo so ROUND_DRAFT/MATCH_OVER
    // modals never interrupt the broadcast slow-motion replay!
    if (this.gameClient.getMode() === "sandbox") {
      if (chipcamActive !== this.chipcamPausedSandbox) {
        this.chipcamPausedSandbox = chipcamActive;
        this.gameClient.setSandboxPaused(this.paused || chipcamActive);
      }
    }
    this.hud.setChipcamActive(chipcamActive);
    this.worldScene.setCinematicVignette(chipcamActive ? 0.34 : 0);
    this.worldScene.update(dtSec, this.elapsedSec);
    this.terrainRenderer.update(simDtSec * hitStopScale, this.elapsedSec);
    this.vfx.update(simDtSec * hitStopScale, this.elapsedSec);
    this.koComedy.update(simDtSec * hitStopScale);
    this.foliageCards.updateWind(this.matchState.wind, this.elapsedSec);
    this.environmentProps.updateBridges(simDtSec * hitStopScale, this.elapsedSec);
    this.bossRenderer.sync(
      this.matchState.boss ?? null,
      simDtSec * hitStopScale,
      this.elapsedSec,
    );

    this.updateActiveMatchFrame(dtSec, nowMs, simDtSec);
    this.syncAudioListener();
    const camFocus = this.cameraRig.getFocusPosition();
    this.worldScene.updateStabilizedSunShadow(camFocus);
    const camModeNow = this.cameraRig.getMode();
    const camFocusDist = Math.hypot(
      this.cameraRig.camera.position.x - camFocus.x,
      this.cameraRig.camera.position.y - camFocus.y,
      this.cameraRig.camera.position.z - camFocus.z,
    );
    const allowTerrainOcclusion =
      camModeNow !== "tabletop" &&
      camModeNow !== "spectator_drone" &&
      camFocusDist <= 26 &&
      this.matchState.activePlayerId === this.gameClient.getPlayerId();
    this.terrainRenderer.updateCameraOcclusion(
      this.cameraRig.camera.position,
      camFocus,
      allowTerrainOcclusion,
    );
    if (this.qaCameraOverride) {
      this.cameraRig.camera.position.set(...this.qaCameraOverride.pos);
      this.cameraRig.camera.lookAt(...this.qaCameraOverride.lookAt);
    }
    this.worldScene.render(this.cameraRig.camera);
  }

  private applyGraphicsQuality(
    quality: GraphicsQuality,
    reducedEffects = false,
  ): void {
    this.worldScene.setGraphicsQuality(quality);
    this.terrainRenderer.setGraphicsQuality(quality);
    this.foliageCards.setQuality(
      quality,
      this.activeWorld,
      this.matchState?.waterLevel ?? this.lastShorelineWaterLevel,
      this.collectCurrentFoliageAvoidPoints(),
    );
    this.adaptiveGovernor.reset();
    const preset = getGraphicsPreset(quality);
    this.environmentProps.setAmbientWildlifeEnabled(preset.ambientWildlifeEnabled);
    this.environmentProps.setShadowsEnabled(preset.shadowsEnabled);
    this.vfx.setMaxExplosionLights(
      reducedEffects ? Math.min(1, preset.maxExplosionLights) : preset.maxExplosionLights,
    );
    this.vfx.setDebrisMultiplier(
      reducedEffects ? preset.debrisMultiplier * 0.45 : preset.debrisMultiplier,
    );
  }

  private applyUserSettings(settings: UserSettings): void {
    this.applyGraphicsQuality(settings.graphicsQuality, settings.reducedEffects);
    this.worldScene.setDioramaBlurEnabled(settings.dioramaBlurEnabled);
    this.worldScene.setFogRelief(settings.fogReliefEnabled);
    this.cameraRig.setBaseFov(settings.fov);
    this.cameraRig.setShakeScale(settings.screenShakeScale);

    this.audio.setMasterVolume(settings.masterVolume);
    this.audio.setSfxVolume(settings.sfxVolume);
    this.audio.setMusicVolume(settings.musicVolume);
    this.audio.setAmbienceVolume(settings.ambienceVolume);
    this.audio.setUiVolume(settings.uiVolume);
    this.audio.setDynamicRangePreset(settings.audioDynamicRange);
    this.audio.setAnnouncerVolume(settings.announcerVolume);
    this.audio.setSpatialAudioEnabled(settings.spatialAudioEnabled);
    this.announcer.setVolume(settings.masterVolume * settings.announcerVolume);

    this.input.setSensitivity(settings.mouseSensitivity);
    this.input.setInvertY(settings.invertY);
    this.input.setAimControlMode(settings.aimControlMode);
    this.input.setKeybinds(settings.keybinds);

    this.gamepad.setDeadzone(settings.gamepadDeadzone);
    this.gamepad.setSensitivity(settings.mouseSensitivity);
    this.gamepad.setInvertY(settings.invertY);

    this.touchControls.setSensitivity(settings.mouseSensitivity);
    this.touchControls.setInvertY(settings.invertY);

    this.hud.setKeybinds(settings.keybinds);
    this.hud.setUiScale(settings.uiScale);
    this.hud.setVisualSoundCuesEnabled(settings.visualSoundCues);
    this.hud.setShapeCodedMarkers(settings.shapeCodedMarkers);
    this.bossRenderer.setShapeCodedMarkers(settings.shapeCodedMarkers);
    this.lobbyShowcase.setReducedMotion(settings.reducedMotion);
    applyAccessibilitySettingsToDom(settings);
  }

  private syncAudioListener(): void {
    const cam = this.cameraRig.camera;
    cam.getWorldDirection(this.audioForwardVec);
    this.audioUpVec.set(0, 1, 0).applyQuaternion(cam.quaternion).normalize();
    if (this.hasLastCamListenerPos) {
      const invDt = 60;
      this.camListenerVel.x = Math.max(-60, Math.min(60, (cam.position.x - this.lastCamListenerPos.x) * invDt));
      this.camListenerVel.y = Math.max(-60, Math.min(60, (cam.position.y - this.lastCamListenerPos.y) * invDt));
      this.camListenerVel.z = Math.max(-60, Math.min(60, (cam.position.z - this.lastCamListenerPos.z) * invDt));
    } else {
      this.camListenerVel.x = 0;
      this.camListenerVel.y = 0;
      this.camListenerVel.z = 0;
      this.hasLastCamListenerPos = true;
    }
    this.lastCamListenerPos.copy(cam.position);
    this.audio.updateListenerTransform(
      { x: cam.position.x, y: cam.position.y, z: cam.position.z },
      {
        x: this.audioForwardVec.x,
        y: this.audioForwardVec.y,
        z: this.audioForwardVec.z,
      },
      { x: this.audioUpVec.x, y: this.audioUpVec.y, z: this.audioUpVec.z },
      this.camListenerVel,
    );

    if (this.inMatch) {
      const px = cam.position.x;
      const py = cam.position.y;
      const pz = cam.position.z;
      let solidHits = 0;
      const probes: ReadonlyArray<readonly [number, number, number]> = [
        [0, 2.2, 0],
        [0, 4.2, 0],
        [2.6, 0.5, 0],
        [-2.6, 0.5, 0],
        [0, 0.5, 2.6],
        [0, 0.5, -2.6],
      ];
      for (const [dx, dy, dz] of probes) {
        if (this.activeWorld.isSolid(px + dx, py + dy, pz + dz)) {
          solidHits += 1;
        }
      }
      this.lastSubterraneanEnclosed = solidHits / probes.length;
      this.audio.setListenerSubterranean(this.lastSubterraneanEnclosed);
      const localId = this.gameClient.getPlayerId();
      const activeCritter = this.matchState?.critters.find((c) => c.id === localId);
      const isCritterEnclosed = this.lastSubterraneanEnclosed >= 0.34;
      this.terrainRenderer.setCaveCutawayTarget(
        activeCritter ? activeCritter.position : null,
        isCritterEnclosed,
      );
      if (isCritterEnclosed) {
        const nowMs = performance.now();
        if (nowMs - this.lastCavernEchoAtMs > 5200) {
          this.lastCavernEchoAtMs = nowMs;
          this.audio.playCavernEchoDrop({ x: px, y: py, z: pz });
        }
      }
      const lightningFlash = this.worldScene.getLightningFlash();
      if (lightningFlash > 0.58) {
        const nowMs = performance.now();
        if (nowMs - this.lastStormThunderAtMs > 4600) {
          this.lastStormThunderAtMs = nowMs;
          this.audio.playStormThunder(lightningFlash);
          this.hud.showVisualSoundCue("Thunder Clap", "center");
        }
      }
    } else {
      this.lastSubterraneanEnclosed = 0;
      this.audio.setListenerSubterranean(0);
      this.terrainRenderer.setCaveCutawayTarget(null, false);
      if (!this.audio.isMuted() && !this.hud.isWarRoomOpen()) {
        const nowMs = performance.now();
        const interval = 2300 + ((Math.floor(nowMs) * 17) % 1900);
        if (nowMs - this.lastHearthCrackleAtMs > interval) {
          this.lastHearthCrackleAtMs = nowMs;
          this.audio.playHearthCrackle();
        }
      }
    }
  }

  private playCollapsedPropFoley(collapsed: readonly CollapsedPropInfo[]): void {
    const maxVoices = Math.min(3, collapsed.length);
    for (let i = 0; i < maxVoices; i++) {
      const prop = collapsed[i];
      if (!prop) continue;
      const foleyKind: "wood" | "stone" | "foliage" =
        prop.kind === "tree" || prop.kind === "watchtower"
          ? "wood"
          : prop.kind === "shrub"
            ? "foliage"
            : "stone";
      this.audio.playPropCollapse(foleyKind, prop.position);
    }
    const first = collapsed[0];
    if (first) {
      this.triggerVisualSoundCue("Structure Collapse", first.position);
    }
  }

  private triggerVisualSoundCue(label: string, worldPos?: Vec3): void {
    if (!worldPos) {
      this.hud.showVisualSoundCue(label, "center");
      return;
    }
    const cam = this.cameraRig.camera;
    const dx = worldPos.x - cam.position.x;
    const dz = worldPos.z - cam.position.z;
    const horizDist = Math.hypot(dx, dz);
    if (horizDist < 2.5) {
      this.hud.showVisualSoundCue(label, "center");
      return;
    }
    cam.getWorldDirection(this.audioForwardVec);
    this.audioUpVec.set(0, 1, 0);
    this.audioRightVec.crossVectors(this.audioForwardVec, this.audioUpVec);
    const rightLen = Math.hypot(this.audioRightVec.x, this.audioRightVec.z);
    const fwdLen = Math.hypot(this.audioForwardVec.x, this.audioForwardVec.z);
    if (rightLen < 1e-4 || fwdLen < 1e-4) {
      this.hud.showVisualSoundCue(label, "center");
      return;
    }
    const nx = dx / horizDist;
    const nz = dz / horizDist;
    const rightDot =
      (nx * this.audioRightVec.x + nz * this.audioRightVec.z) / rightLen;
    const fwdDot =
      (nx * this.audioForwardVec.x + nz * this.audioForwardVec.z) / fwdLen;

    let direction: VisualSoundCueDirection = "center";
    if (Math.abs(rightDot) >= 0.42) {
      direction = rightDot > 0 ? "right" : "left";
    } else if (fwdDot < -0.35) {
      direction = "behind";
    } else {
      direction = "ahead";
    }
    this.hud.showVisualSoundCue(label, direction);
  }

  private cycleHotbarGadget(delta: -1 | 1): void {
    if (!this.matchState) return;
    const localId = this.gameClient.getPlayerId();
    const localCritter = this.matchState.critters.find((c) => c.id === localId);
    if (!localCritter) return;

    const available: GadgetId[] = [];
    for (const gid of localCritter.loadout) {
      const charges = localCritter.gadgetCharges[gid];
      if (charges === null || charges > 0) {
        available.push(gid);
      }
    }
    if (localCritter.overdriveGadget) {
      const odCharges = localCritter.gadgetCharges[localCritter.overdriveGadget];
      if (odCharges !== null && odCharges > 0) {
        available.push(localCritter.overdriveGadget);
      }
    }
    if (available.length <= 1) return;

    const curIdx = available.indexOf(this.selectedGadget);
    const nextIdx =
      curIdx < 0
        ? 0
        : (curIdx + delta + available.length) % available.length;
    const nextGadget = available[nextIdx];
    if (!nextGadget || nextGadget === this.selectedGadget) return;
    this.audio.playWeaponEquip(nextGadget);
    this.selectedGadget = nextGadget;
    this.input.setSelectedGadget(nextGadget);
  }

  private getCachedLocalStats(
    localCritter: CritterState | null,
  ): ReturnType<typeof computeCritterStats> | null {
    if (!localCritter) {
      this.cachedStatsSig = "";
      this.cachedLocalStats = null;
      return null;
    }
    const sig = `${localCritter.species}|${localCritter.equipped.offense ?? ""}|${localCritter.equipped.back ?? ""}|${localCritter.equipped.legs ?? ""}|${localCritter.equipped.crest ?? ""}`;
    if (sig !== this.cachedStatsSig || !this.cachedLocalStats) {
      this.cachedStatsSig = sig;
      this.cachedLocalStats = computeCritterStats(
        localCritter.species,
        localCritter.equipped,
      );
    }
    return this.cachedLocalStats;
  }

  private updateActiveMatchFrame(
    dtSec: number,
    nowMs: number,
    shotDtSec = dtSec,
  ): void {
    const state = this.matchState;
    if (!state) return;

    this.worldScene.setWind(state.wind);
    this.terrainRenderer.setWeatherAtmosphere(
      state.wind.x,
      state.wind.z,
      this.worldScene.getCloudShadowStrength(),
      this.worldScene.getSurfaceWetness(),
    );
    this.environmentProps.setLanternGlowIntensity(
      this.worldScene.getLanternGlowIntensity(),
    );

    const localId = this.gameClient.getPlayerId();
    const localCritter =
      state.critters.find((c) => c.id === localId) ?? state.critters[0] ?? null;
    const activeCritter =
      state.critters.find((c) => c.id === state.activePlayerId) ??
      localCritter ??
      null;

    const isSpectatorOrReplay =
      this.gameClient.isSpectator() || this.replayController !== null;
    if (isSpectatorOrReplay) {
      this.cameraRig.setSpectatorOverride(true);
    }
    const isMyTurn =
      !isSpectatorOrReplay &&
      localId !== null &&
      state.activePlayerId === localId;
    const localAlive = !isSpectatorOrReplay && Boolean(localCritter?.alive);
    const armoryOpen = this.hud.isArmoryOpen();
    const canMove =
      !isSpectatorOrReplay &&
      !this.paused &&
      !armoryOpen &&
      isMyTurn &&
      localAlive &&
      (state.phase === "ACTIVE" || state.phase === "RETREAT");
    const canFire =
      !isSpectatorOrReplay &&
      !this.paused &&
      !armoryOpen &&
      isMyTurn &&
      localAlive &&
      state.phase === "ACTIVE";
    const camMode: CameraMode = this.cameraRig.getMode();
    const isSpectatorMode = camMode === "spectator_drone";

    const localStats = this.getCachedLocalStats(localCritter);

    this.syncInputGameplayActive();
    this.input.setCanAct(canMove, canFire, isSpectatorMode);
    this.input.setSelectedGadget(this.selectedGadget);
    this.input.setSeekerLocked(
      this.selectedGadget === "seeker_firefly" && this.dronePing !== null,
    );
    this.input.setSteadyCharge(Boolean(localStats?.extendedTrajectory));
    const blockingModal =
      this.paused ||
      this.campaignBriefingPending ||
      armoryOpen ||
      this.settingsModal.isOpen() ||
      this.hud.isCodexOpen() ||
      this.hud.isWarRoomOpen() ||
      this.hud.isCampaignModalOpen() ||
      state.phase === "ROUND_DRAFT" ||
      state.phase === "DRAFT_IF_READY" ||
      state.phase === "MATCH_OVER";
    this.touchControls.setEnabledForGameplay(
      !blockingModal,
      canMove && !isSpectatorMode,
      canFire,
    );

    const pad = this.gamepad.poll(dtSec, this.input.isCharging());
    if (
      pad.pausePressed &&
      !this.replayController &&
      !this.settingsModal.isOpen() &&
      state.phase !== "MATCH_OVER"
    ) {
      this.audio.playUiClick();
      this.setMatchPaused(!this.paused);
    }

    if (pad.connected && !blockingModal) {
      if (pad.orbitCameraHeld) {
        if (pad.aimDeltaYaw !== 0 || pad.aimDeltaPitch !== 0) {
          this.cameraRig.orbitTabletop(pad.aimDeltaYaw, -pad.aimDeltaPitch, 0);
        }
      } else if (pad.aimDeltaYaw !== 0 || pad.aimDeltaPitch !== 0) {
        this.input.applyExternalAimDelta(pad.aimDeltaYaw, pad.aimDeltaPitch);
      }
      if (pad.gadgetCycleDelta !== 0 && canFire) {
        this.cycleHotbarGadget(pad.gadgetCycleDelta);
      }
      if (pad.toggleArcPressed && canFire) {
        this.handleToggleArcMode();
      }
      if (pad.toggleOverviewZoomPressed) {
        this.audio.playUiClick();
        this.cameraRig.toggleOverviewZoom();
      }
      if (pad.cycleRivalPressed && canFire) {
        this.cycleAndFaceNextRival();
      }
      if (pad.cancelChargePressed) {
        this.input.cancelCharge();
      } else if (pad.retreatBurrowPressed && canMove && !isSpectatorMode) {
        this.handleRetreatBurrow();
      }
      if (pad.fireChargeStarted && canFire) {
        this.input.startUiFireCharge();
      }
      if (pad.fireChargeReleased) {
        this.input.releaseUiFireCharge();
      }
      if (pad.speciesSkillPressed && canFire) {
        this.handleSpeciesSkillAction();
      }
      if (pad.retreatBracePressed && canMove && state.phase === "RETREAT") {
        this.handleRetreatBraceAction();
      }
      if (pad.endRetreatPressed && canMove && state.phase === "RETREAT") {
        this.audio.playUiClick();
        this.hud.recordOnboardingAction("retreat_or_brace");
        this.gameClient.sendEndRetreat();
      }
      if (pad.openArmoryPressed && canFire) {
        this.hud.toggleArmory();
      }
    } else if (blockingModal) {
      const modalNav = this.gamepad.pollMenuNav(dtSec);
      if (modalNav.connected) {
        const modalRoot = this.settingsModal.isOpen()
          ? document.querySelector<HTMLElement>(".cs-settings-dialog")
          : this.hud.isCodexOpen()
            ? document.querySelector<HTMLElement>(".cs-codex-dialog")
            : this.hudRoot.querySelector<HTMLElement>(
                ".cs-armory-modal:not(.cs-hidden), .cs-draft-modal:not(.cs-hidden), .cs-pause-modal:not(.cs-hidden), .cs-gauntlet-clear-layer:not(.cs-hidden), .cs-gameover-modal:not(.cs-hidden)",
              );
        if (modalRoot) {
          this.gamepad.applyMenuNavToContainer(modalRoot, modalNav);
        }
      }
    }

    const moveInput = this.input.update(dtSec);

    // Merge Gamepad & Touch movement cleanly without interfering with keyboard/mouse when idle
    if (canMove && !isSpectatorMode && !blockingModal) {
      const touchMove = this.touchControls.getMovement();
      if (Math.abs(pad.moveForward) > 0.001) {
        moveInput.forward = Math.max(-1, Math.min(1, moveInput.forward + pad.moveForward));
      }
      if (Math.abs(pad.moveRight) > 0.001) {
        moveInput.right = Math.max(-1, Math.min(1, moveInput.right + pad.moveRight));
      }
      if (Math.abs(touchMove.forward) > 0.001) {
        moveInput.forward = Math.max(-1, Math.min(1, moveInput.forward + touchMove.forward));
      }
      if (Math.abs(touchMove.right) > 0.001) {
        moveInput.right = Math.max(-1, Math.min(1, moveInput.right + touchMove.right));
      }
      if (pad.jumpPressed || this.touchJumpQueued) {
        moveInput.jumpPressed = true;
      }
      if (pad.backflipPressed) {
        moveInput.backflipPressed = true;
      }
      if (pad.glideHeld || touchMove.glideHeld) {
        moveInput.glideHeld = true;
      }
    }
    this.touchJumpQueued = false;

    if (canMove && (moveInput.forward !== 0 || moveInput.right !== 0)) {
      this.quickStartMoved = true;
      this.hud.recordOnboardingAction("move");
      if (state.phase === "RETREAT") {
        this.hud.recordOnboardingAction("retreat_or_brace");
      }
    }

    // Continuous elastic bowstring tension during Hold-to-Stretch + Tier-1 charge anticipation sparks
    if (moveInput.lmbCharging && canFire && !this.wasChargingLastFrame && localCritter) {
      this.vfx.spawnChargeGatherVfx(
        {
          x: this.movement.getVisualX(),
          y: this.movement.getVisualY() + 0.72,
          z: this.movement.getVisualZ(),
        },
        GADGET_COLORS[this.selectedGadget],
        0.95,
      );
    }
    this.wasChargingLastFrame = moveInput.lmbCharging && canFire;
    this.audio.updateChargeTension(
      moveInput.chargePower,
      moveInput.lmbCharging && canFire,
    );
    this.tutorialStore.recordHoverAimRival(
      dtSec,
      this.hoveringRivalNow && canFire && !blockingModal,
    );
    if (moveInput.lmbCharging && nowMs - this.lastChargeTickMs >= 115) {
      this.lastChargeTickMs = nowMs;
      this.audio.playChargeTick(moveInput.chargePower);
    }

    const tutorialState = this.legacyTutorialEnabled
      ? this.tutorialStore.getSnapshot()
      : undefined;
    const tutorialClockFrozen =
      this.campaignBriefingPending ||
      (tutorialState !== undefined &&
        shouldFreezeSoloTurnClock({
          isSandbox: this.gameClient.getMode() === "sandbox",
          tutorialState,
          isMyTurn,
          phase: state.phase,
        }));
    this.gameClient.setSandboxTurnClockFrozen(tutorialClockFrozen);

    if (
      this.activeCampaignMission?.radioComms.onLowHp &&
      !this.campaignLowHpAnnounced &&
      localCritter &&
      localCritter.alive &&
      localCritter.hp / Math.max(1, localCritter.maxHp) <= 0.35
    ) {
      this.campaignLowHpAnnounced = true;
      this.hud.showCampaignRadio(this.activeCampaignMission.radioComms.onLowHp);
    }

    if (this.activeCampaignMission) {
      const liveHpPct =
        localCritter && localCritter.alive
          ? (localCritter.hp / Math.max(1, localCritter.maxHp)) * 100
          : 0;
      const showObj =
        !this.campaignBriefingPending &&
        !this.hud.isCampaignModalOpen() &&
        state.phase !== "MATCH_OVER" &&
        camMode !== "shot_cam";
      const hasLiveCache = state.evoPods.some(
        (p) => !p.collected && p.kind === "coin_cache",
      );
      const cacheState: "none" | "active" | "salvaged" = this.campaignCacheSalvaged
        ? "salvaged"
        : hasLiveCache
          ? "active"
          : "none";
      this.hud.updateCampaignObjectives(
        this.activeCampaignMission,
        {
          won: true,
          playerHpPct: liveHpPct,
          turnsElapsed: Math.max(1, state.turnNumber),
          styleGradeTier: this.matchStyleGradeTier,
          playerKos: localCritter?.kills ?? 0,
          podsCollected: localCritter?.podsCollected ?? 0,
          perfectLaunches: this.matchPerfectLaunches,
          hazardOrCollapseCount:
            this.matchBarrelChains + this.matchBridgeDrops + this.matchTowerDrops,
        },
        showObj,
        cacheState,
      );
    } else {
      this.hud.updateCampaignObjectives(null, null, false);
    }

    // Gate countdown ticks when tutorial clock is frozen so opening/closing Armory doesn't replay phantom ticks
    const countdown = evaluateCountdownCue(
      state.phase,
      canMove && !tutorialClockFrozen,
      state.phaseTimeRemainingSec,
      this.lastCountdownKey,
    );
    this.lastCountdownKey = countdown.nextKey;
    switch (countdown.cue) {
      case "active_tick":
        this.audio.playTurnTick(false);
        break;
      case "active_tick_urgent":
        this.audio.playTurnTick(true);
        break;
      case "retreat_beep":
        this.audio.playRetreatBeep(false);
        break;
      case "retreat_beep_urgent":
        this.audio.playRetreatBeep(true);
        break;
      default:
        break;
    }

    const shotPos = this.shotController.advance(shotDtSec, dtSec, state);
    const hitStopScale = this.shotController.getHitStopScale();

    if (
      this.dronePingCritterId !== null &&
      !isShotVisualFreezeActive(this.shotController.playback)
    ) {
      const lockedRival = state.critters.find(
        (c) => c.id === this.dronePingCritterId && c.alive,
      );
      if (!lockedRival) {
        this.dronePingCritterId = null;
      } else if (
        !isMyTurn ||
        (state.phase === "RETREAT" &&
          state.activePlayerId === this.dronePingCritterId)
      ) {
        const lockedPos = this.rigSync.getLivePosition(lockedRival);
        this.dronePing = {
          x: lockedPos.x,
          y: lockedPos.y + 0.4,
          z: lockedPos.z,
        };
      }
    }

    if (this.teamPingBeacon && nowMs >= this.teamPingBeacon.expiresAtMs) {
      this.teamPingBeacon = null;
    }
    const seekerLocked =
      (this.selectedGadget === "seeker_firefly" && this.dronePing !== null) ||
      this.shotController.playback?.gadgetId === "seeker_firefly";
    const pingTargetPos =
      this.shotController.playback?.gadgetId === "seeker_firefly"
        ? (this.shotController.playback.seekerTargetPos ?? this.dronePing)
        : (this.dronePing ?? this.teamPingBeacon?.position ?? null);
    this.vfx.setDronePing(pingTargetPos, seekerLocked);

    // Advance active Vine Grapple glides & prune any critter KO'd mid-glide by a hazard
    const activeGlidePositions = this.frameGlidePositions;
    activeGlidePositions.clear();
    if (this.grappleGlides.size > 0) {
      const completedGlides = this.frameCompletedGlides;
      completedGlides.length = 0;
      for (const [id, glide] of this.grappleGlides.entries()) {
        const glidingCritter = state.critters.find((c) => c.id === id);
        if (glidingCritter && !glidingCritter.alive) {
          completedGlides.push(id);
          this.vfx.setGrappleTether(id, null);
          continue;
        }
        const frame = stepGrappleAnim(glide, dtSec);
        if (frame.justLatched) {
          this.vfx.spawnGrappleLatchSpark(glide.to);
          this.audio.playGrappleLatch(glide.to);
        }
        if (frame.justArrived && frame.arrivalIntensity > 0) {
          this.rigSync.get(id)?.triggerLandingSquash(frame.arrivalIntensity);
          this.vfx.spawnFootstepDust(frame.critterPos, frame.arrivalIntensity);
          this.audio.playLanding(6 * frame.arrivalIntensity, frame.critterPos);
          if (id === localId) {
            this.cameraRig.addShake(0.18 * frame.arrivalIntensity);
            this.gamepad.triggerRumble(0.28 * frame.arrivalIntensity, 0.2, 85);
          }
        }
        activeGlidePositions.set(id, frame.critterPos);
        if (id === localId) {
          this.movement.pos.set(
            frame.critterPos.x,
            frame.critterPos.y,
            frame.critterPos.z,
          );
        }
        if (frame.phase === "done") {
          completedGlides.push(id);
          this.vfx.setGrappleTether(id, null);
          if (id === localId) {
            this.movement.snapTo(frame.critterPos, true);
          }
        } else {
          this.vfx.setGrappleTether(id, frame.tetherFrom, frame.tetherTo);
        }
      }
      for (const id of completedGlides) {
        this.grappleGlides.delete(id);
      }
    }

    const localIsGliding = localId !== null && activeGlidePositions.has(localId);

    if (canMove && localCritter && localStats && !isSpectatorMode && !localIsGliding) {
      const footSurface =
        this.movement.pos.y <= state.waterLevel + 0.35
          ? "water"
          : this.activeWorld.theme === "canyon_arch"
            ? "canyon"
            : this.activeWorld.theme === "mountain_spine"
              ? this.movement.pos.y > 14
                ? "snow"
                : "rock"
              : this.lastSubterraneanEnclosed > 0.34
                ? "rock"
                : "grass";
      this.movement.step(
        dtSec,
        nowMs,
        this.activeWorld,
        localCritter,
        localStats,
        state,
        moveInput.forward,
        moveInput.right,
        moveInput.jumpPressed,
        moveInput.backflipPressed,
        moveInput.glideHeld,
        moveInput.yaw,
        moveInput.pitch,
        {
          onSendMove: (pos, yaw, pitch, vel) =>
            this.gameClient.sendMove(pos, yaw, pitch, vel),
          onSpawnSplash: (pos) => this.vfx.spawnSplash(pos),
          onPlaySplash: () =>
            this.audio.playSplash({
              x: this.movement.getVisualX(),
              y: state.waterLevel,
              z: this.movement.getVisualZ(),
            }),
          onPlayJump: () => {
            const pos = {
              x: this.movement.getVisualX(),
              y: this.movement.getVisualY(),
              z: this.movement.getVisualZ(),
            };
            this.audio.playFootstep(footSurface, pos);
            this.vfx.spawnFootstepDust(pos, 0.72);
            this.rigSync.get(localCritter.id)?.triggerJump();
            this.audio.playSpeciesBark(localCritter.species, "jump", pos);
          },
          onPlayBackflip: () => {
            const pos = {
              x: this.movement.getVisualX(),
              y: this.movement.getVisualY(),
              z: this.movement.getVisualZ(),
            };
            this.audio.playLaunch("vine_grapple", pos);
            this.vfx.spawnFootstepDust(pos, 0.95);
            this.rigSync.get(localCritter.id)?.triggerJump();
            this.audio.playSpeciesBark(localCritter.species, "jump", pos);
          },
          onTriggerBackflipAnim: (id) => this.rigSync.get(id)?.triggerBackflip(),
          onTriggerLandingSquash: (id, intensity) =>
            this.rigSync.get(id)?.triggerLandingSquash(intensity),
          onShowToast: (msg, tone) => this.hud.showToast(msg, tone),
          onFootstep: (pos) => {
            this.audio.playFootstep(footSurface, pos);
            this.vfx.spawnFootstepDust(pos, 0.45);
          },
          onLanding: (pos, impactSpeed) => {
            this.audio.playLanding(impactSpeed, pos);
            this.vfx.spawnFootstepDust(
              pos,
              Math.min(1.2, 0.5 + impactSpeed * 0.08),
            );
          },
        },
        this.cameraRig.getMoveReferenceYaw(),
        state.bridges,
        state.watchtowers,
      );
    }

    this.vfx.updateWindRibbons(state.wind, dtSec);
    this.environmentProps.updateWind(state.wind, this.elapsedSec);
    this.vfx.syncEvoPods(state.evoPods, this.elapsedSec);
    this.environmentProps.syncHazards(state.hazards ?? [], this.elapsedSec);

    const focusCritter =
      isMyTurn && localCritter
        ? localCritter
        : activeCritter ?? localCritter;
    const focusVisual = focusCritter
      ? resolveCritterVisualState(focusCritter, this.shotController.playback)
      : null;
    const focusPos: Vec3 =
      canMove && localCritter
        ? { x: this.movement.pos.x, y: this.movement.pos.y, z: this.movement.pos.z }
        : focusCritter
          ? activeGlidePositions.get(focusCritter.id) ??
            (focusVisual ? focusVisual.position : focusCritter.position)
          : { x: this.activeWorld.centerX, y: 9, z: this.activeWorld.centerZ };
    this.shadowFocusPos = shotPos ?? focusPos;
    const viewerYaw = canMove ? moveInput.yaw : focusCritter?.yaw ?? 0;

    const chargeRatio =
      moveInput.lmbCharging && canFire
        ? clamp((moveInput.chargePower - 0.15) / 0.85, 0, 1)
        : 0;
    const aimLeadPoint =
      moveInput.lmbCharging && canFire && this.trajectoryVisible
        ? this.trajectoryPreview.getLandingPoint()
        : null;

    this.cameraRig.update({
      targetPos: focusPos,
      yaw: viewerYaw,
      pitch: canMove ? moveInput.pitch : 0.15,
      phase: state.phase,
      localAlive,
      shotPos,
      world: this.activeWorld,
      dtSec,
      waterLevel: state.waterLevel,
      aimLeadPoint,
      chargeRatio,
      chipcamActive: this.chipcam.isAnySlowMoActive(),
    });

    this.updateAdaptiveMusicMood(
      moveInput.charging || moveInput.distanceAdjustDir !== 0,
      moveInput.aimPower,
    );

    const effectiveCamMode = this.cameraRig.getMode();
    const showTabletopMarkers =
      effectiveCamMode === "tabletop" ||
      effectiveCamMode === "spectator_drone";
    const trackedCritterId = focusCritter?.id ?? localId;

    this.environmentProps.updateAimOcclusion(null);

    const livePositions = this.frameLivePositions;
    const droneBeacons = this.frameDroneBeacons;
    this.localVisualPos.set(
      this.movement.getVisualX(),
      this.movement.getVisualY(),
      this.movement.getVisualZ(),
    );

    // Smoothly apply timestamped RemoteStateInterpolator poses for remote online critters
    let rigSyncState = state;
    if (this.gameClient.getMode() === "online" && !this.replayController) {
      const renderNowMs = Date.now();
      let anyInterpolated = false;
      const scratch = this.renderCrittersScratch;
      scratch.length = state.critters.length;
      for (let i = 0; i < state.critters.length; i++) {
        const c = state.critters[i];
        if (!c) continue;
        if (c.id !== localId && c.alive) {
          const pose = this.gameClient.getInterpolatedCritterPose(
            c.id,
            renderNowMs,
          );
          if (pose) {
            scratch[i] = {
              ...c,
              position: pose.position,
              velocity: pose.velocity,
              yaw: pose.yaw,
              pitch: pose.pitch,
            };
            anyInterpolated = true;
            continue;
          }
        }
        scratch[i] = c;
      }
      if (anyInterpolated) {
        rigSyncState = { ...state, critters: scratch };
      }
    }

    this.rigSync.updateFrame({
      dtSec: dtSec * hitStopScale,
      state: rigSyncState,
      world: this.activeWorld,
      worldKey: this.activeWorldKey,
      appliedCarveCount: this.appliedCarveCount,
      localId,
      canMove,
      effectiveCamMode,
      trackedCritterId,
      shotPlayback: this.shotController.playback,
      activeGlidePositions,
      localPos: this.localVisualPos,
      localVelY: this.movement.vel.y,
      localMoveStamina: this.movement.moveStamina,
      moveForward: moveInput.forward,
      moveRight: moveInput.right,
      moveYaw: moveInput.yaw,
      movePitch: moveInput.pitch,
      aimPower: moveInput.aimPower,
      chargePower: moveInput.chargePower,
      charging: moveInput.charging,
      inSweetSpot: moveInput.inSweetSpot,
      distanceAdjustDir: moveInput.distanceAdjustDir,
      selectedGadget: this.selectedGadget,
      gadgetColor: GADGET_COLORS[this.selectedGadget],
      localForgeTier:
        this.gameClient.getMode() !== "online"
          ? (this.progression.getCachedForgeLevels()[
              this.selectedGadget as StandardGadgetId
            ] ?? 1)
          : 1,
      outLivePositions: livePositions,
      outDroneBeacons: droneBeacons,
    });

    this.vfx.syncDronePlayerBeacons(
      droneBeacons,
      showTabletopMarkers,
      this.elapsedSec,
    );
    const droneMarkers = showTabletopMarkers
      ? projectDroneMarkers(
          state.critters,
          localId,
          state.activePlayerId,
          this.cameraRig.camera,
          window.innerWidth,
          window.innerHeight,
          livePositions,
          state.boss ?? null,
          (pos: Vec3) => {
            const cam = this.cameraRig.camera.position;
            const tx = pos.x;
            const ty = pos.y + 1.2;
            const tz = pos.z;
            for (let s = 1; s <= 6; s++) {
              const frac = s / 7;
              if (
                this.activeWorld.isSolid(
                  cam.x + (tx - cam.x) * frac,
                  cam.y + (ty - cam.y) * frac,
                  cam.z + (tz - cam.z) * frac,
                )
              ) {
                return true;
              }
            }
            return false;
          },
        )
      : undefined;

    const gadgetDef = GADGET_CATALOG[this.selectedGadget];
    const grappleCharges = localCritter?.gadgetCharges.vine_grapple ?? 0;
    const showGrapplePreview =
      this.selectedGadget === "vine_grapple" &&
      localCritter !== null &&
      !localCritter.grappleUsedThisTurn &&
      (grappleCharges === null || grappleCharges > 0);
    const showArc =
      canFire &&
      localCritter !== null &&
      effectiveCamMode !== "shot_cam" &&
      (gadgetDef.turnEnding || showGrapplePreview);
    const arcScale = clamp(
      1.0 + this.cameraRig.getZoomNormalized() * 1.6,
      1.0,
      2.4,
    );

    if (showArc && localCritter && localStats) {
      this.trajectoryVisible = true;
      const aimDir = computeAimDirection(moveInput.yaw, moveInput.pitch);
      const anchorPos =
        localCritter.moveStamina <= 0 && this.movement.grounded
          ? localCritter.position
          : this.movement.pos;
      if (localCritter.moveStamina <= 0 && this.movement.grounded) {
        this.movement.pos.set(
          localCritter.position.x,
          localCritter.position.y,
          localCritter.position.z,
        );
      }
      const aimOrigin: Vec3 = {
        x: anchorPos.x,
        y: anchorPos.y + 0.6,
        z: anchorPos.z,
      };
      const minDotDistanceM = 0.65;
      const grappleReach = this.getEffectiveLocalGrappleReach(
        state.mapScale,
        localCritter.species,
      );
      const enemyTargets = this.frameEnemyTargets;
      enemyTargets.length = 0;
      for (const c of state.critters) {
        if (!c.alive || !isEnemyCritter(localCritter, c, state.mode)) continue;
        enemyTargets.push(livePositions.get(c.id) ?? c.position);
      }
      const lastRecord = this.shotController.lastLocalShotRecord;
      const showLastShotFlag =
        lastRecord !== null &&
        this.selectedGadget !== "quake_club" &&
        this.selectedGadget !== "vine_grapple";
      const activeForgeTier =
        this.gameClient.getMode() === "online"
          ? 1
          : (this.progression.getCachedForgeLevels()[
              this.selectedGadget as StandardGadgetId
            ] ?? 1);
      this.trajectoryPreview.update(
        this.activeWorld,
        {
          gadgetId: this.selectedGadget,
          origin: aimOrigin,
          direction: aimDir,
          power: moveInput.lmbCharging
            ? moveInput.chargePower
            : DEFAULT_AIM_POWER,
          ...(this.dronePing ? { droneTarget: this.dronePing } : {}),
          grappleReach,
          waterLevel: state.waterLevel,
          evoPods: state.evoPods,
          enemyTargets,
          elapsedSec: this.elapsedSec,
          minDotDistanceM,
          charging: moveInput.lmbCharging,
          inSweetSpot: moveInput.inSweetSpot,
          lastShotImpact: showLastShotFlag ? lastRecord.impactPos : null,
          cursorTarget: !moveInput.lmbCharging
            ? this.lastTabletopCursorTarget
            : null,
          speedMultiplier: localStats.projectileSpeedMultiplier,
          forgeTier: activeForgeTier,
        },
        state.wind,
        localStats.extendedTrajectory,
        true,
        null,
        undefined,
        localId ?? undefined,
        arcScale,
        localStats.carveMultiplier,
      );
    } else if (this.trajectoryVisible) {
      this.hideTrajectoryPreview();
    }

    const chargingInSweetSpot = Boolean(
      showArc && moveInput.lmbCharging && moveInput.inSweetSpot,
    );
    if (chargingInSweetSpot && !this.lastChargeInSweetSpot) {
      this.audio.playSweetSpotPing();
      this.hud.showVisualSoundCue("Sweet-Spot Chime", "center");
    }
    this.lastChargeInSweetSpot = chargingInSweetSpot;

    const compass = computeCompassState(state, localCritter, focusPos, viewerYaw);
    const aimDistanceMeters = showArc
      ? this.trajectoryPreview.getLandingDistanceMeters()
      : null;
    const windDriftZone = showArc
      ? this.trajectoryPreview.getWindDriftZone()
      : null;
    // OnboardingCoach + auto-fading 2-word ContextPromptController replace the legacy verbose quickstart pill
    const showQuickStartHint = false;

    const lastShotRecord = this.shotController.lastLocalShotRecord;
    const isOnline = this.gameClient.getMode() === "online";
    const canRematchOnlineHost =
      isOnline &&
      state.phase === "MATCH_OVER" &&
      this.onlineLobby !== null &&
      this.onlineLobby.hostId !== null &&
      this.onlineLobby.hostId === localId;
    const canEndRetreat =
      !isSpectatorOrReplay &&
      !this.paused &&
      !armoryOpen &&
      isMyTurn &&
      localAlive &&
      state.phase === "RETREAT";
    const canRetreatBrace =
      canEndRetreat &&
      !localCritter?.braced &&
      this.shotController.playback === null;

    this.hud.updateGameHud({
      matchState: state,
      localPlayerId: localId,
      cameraMode: effectiveCamMode,
      cameraYawRad: this.cameraRig.getMoveReferenceYaw(),
      selectedGadget: this.selectedGadget,
      charging: moveInput.lmbCharging,
      chargePower: moveInput.chargePower,
      lmbCharging: moveInput.lmbCharging,
      inSweetSpot: moveInput.inSweetSpot,
      arcMode: this.arcMode,
      aimPower: moveInput.lmbCharging
        ? moveInput.chargePower
        : DEFAULT_AIM_POWER,
      aimPitchRad: isMyTurn ? moveInput.pitch : (focusCritter?.pitch ?? 0),
      aimDistanceMeters,
      aimTargetLocked: showArc ? this.trajectoryPreview.isTargetLocked() : false,
      aimLandsInWater: showArc
        ? this.trajectoryPreview.isLandingInWater()
        : false,
      windDrift: null,
      windDriftZone,
      lastShotPower: lastShotRecord?.power ?? null,
      lastShotBracketHint: lastShotRecord?.bracketHint ?? null,
      seekerHomingLocked:
        this.selectedGadget === "seeker_firefly" && this.dronePing !== null,
      distanceAdjustDir: moveInput.distanceAdjustDir,
      muted: this.audio.isMuted(),
      musicMuted: this.audio.isMusicMuted(),
      narratorMuted: this.announcer.isMuted(),
      armoryOpen,
      dronePingActive: this.dronePing !== null,
      essenceBreakdown: this.essenceBreakdown,
      showQuickStartHint,
      compass,
      canFire,
      shotPlaybackActive: this.shotController.playback !== null,
      localMoveStamina: isMyTurn
        ? this.movement.moveStamina
        : localCritter?.moveStamina,
      ...(droneMarkers ? { droneMarkers } : {}),
      ...(tutorialState !== undefined ? { tutorialState } : {}),
      tutorialClockFrozen,
      isSpectator: this.gameClient.isSpectator(),
      hasReplay: this.lastCompletedReplay !== null && !this.replayController,
      replayProgress: this.replayProgress,
      onlineRttMs: isOnline ? this.gameClient.getRttMs() : null,
      canRematchOnlineHost,
      canEndRetreat,
      canRetreatBrace,
      shapeCodedMarkers: this.settingsStore.get().shapeCodedMarkers,
      gauntletStageCleared: this.gauntletStageCleared,
      isOnlineHost:
        !isOnline ||
        (this.onlineLobby !== null &&
          this.onlineLobby.hostId !== null &&
          this.onlineLobby.hostId === localId),
      isOnline,
      suppressMatchOverModal: this.activeCampaignMission !== null,
    });
  }

  private updateAdaptiveMusicMood(
    isCharging = false,
    chargePower = 0,
  ): void {
    const bossPhase =
      this.matchState?.boss && this.matchState.boss.alive
        ? this.matchState.boss.phase
        : undefined;
    const isGauntlet = Boolean(
      this.matchState &&
        (this.matchState.mode === "gauntlet" || this.matchState.gauntlet),
    );
    const ctx = deriveMusicGameplayContext({
      inMatch: this.inMatch,
      matchState: this.matchState,
      lobbyTheme: this.lobbyShowcase.previewTheme,
      localPlayerId: this.gameClient.getPlayerId(),
      armoryOpen: this.hud.isArmoryOpen(),
      isCharging,
      chargePower,
      isShotFlight: this.shotController.playback !== null,
      cameraMode: this.cameraRig.getMode(),
      overdriveActive: Boolean(
        this.matchState &&
          this.matchState.overdriveGrantedRound !== undefined &&
          this.matchState.overdriveGrantedRound >= this.matchState.round,
      ),
      ...(bossPhase !== undefined ? { bossPhase } : {}),
      ...(isGauntlet ? { isGauntlet: true } : {}),
      subterraneanEnclosed: this.lastSubterraneanEnclosed,
      weatherMode: this.worldScene.getWeatherMode(),
      lightingMood: this.worldScene.getLightingMood(),
    });
    if (!hasMusicContextChanged(this.lastMusicContext, ctx)) {
      return;
    }
    this.lastMusicContext = ctx;
    this.audio.setMusicContext(ctx);
  }

  private awardEndOfMatchEssence(
    state: MatchState,
    localCritter: CritterState | null,
  ): void {
    const kos = localCritter?.kills ?? 0;
    const pods = localCritter?.podsCollected ?? 0;
    const won =
      state.matchEndReason !== "flood_draw" &&
      localCritter !== null &&
      (((state.mode === "2v2" || state.mode === "gauntlet") &&
        state.winnerTeam !== null &&
        localCritter.team === state.winnerTeam) ||
        (state.mode === "ffa" && state.winnerId === localCritter.id));

    const isGauntletWin = state.mode === "gauntlet" && won;
    const gauntletStagesCleared =
      state.mode === "gauntlet"
        ? (state.gauntlet?.stageIndex ?? (won ? GAUNTLET_MAX_STAGES : 0))
        : 0;
    const dailyMedal =
      this.isDailyPuzzleMatch && this.activeDailyPuzzleSpec
        ? evaluateDailyPuzzleMedal(won, state.turnNumber, this.activeDailyPuzzleSpec).medal
        : undefined;

    const result = this.progression.awardMatchEssence({
      finished: true,
      kos,
      evoPodsCollected: pods,
      won,
      damageDealt: Math.round(localCritter?.damageDealt ?? 0),
      perfectLaunches: this.matchPerfectLaunches,
      apexAchieved: localCritter?.apex !== null && localCritter?.apex !== undefined,
      barrelChains: this.matchBarrelChains,
      ringOuts: this.matchRingOuts,
      longShots: this.matchLongShots,
      isDailySiege: this.isDailyPuzzleMatch,
      ...(dailyMedal ? { dailyMedal } : {}),
      ...(state.mode === "gauntlet"
        ? {
            gauntletStagesCleared,
            gauntletCleared: isGauntletWin,
            bossDefeated: this.matchBossDefeated || isGauntletWin,
          }
        : {}),
      turretBreaks: this.matchTurretBreaks,
      bridgeDrops: this.matchBridgeDrops,
      towerDrops: this.matchTowerDrops,
    });

    const matchStyleGrade = resolveStyleGrade(this.matchStylePoints);
    this.essenceBreakdown = {
      finishedBonus: 20,
      koBonus: kos * 15,
      kos,
      podBonus: pods * 10,
      pods,
      winBonus: won ? 30 : 0,
      totalEarned: result.earned + result.bonusEssence,
      newBalance: result.profile.essence,
      bonusEssence: result.bonusEssence,
      alloyEarned: result.alloyEarned,
      newAlloyBalance: result.newAlloyBalance,
      chestsEarned: result.chestsEarned,
      styleGradeId: matchStyleGrade.id,
      stylePoints: this.matchStylePoints,
      newBestStyle: this.matchSetNewBestStyle,
      xpEarned: result.xpEarned,
      rankBefore: result.rankBefore,
      rankAfter: result.rankAfter,
      newlyUnlockedAchievements: result.newlyUnlockedAchievements,
    };

    if (this.activeCampaignMission) {
      const mission = this.activeCampaignMission;
      const hpPct =
        localCritter && localCritter.alive
          ? Math.round((localCritter.hp / Math.max(1, localCritter.maxHp)) * 100)
          : 0;
      const styleGrade = resolveStyleGrade(this.matchStylePoints);
      const campRes = this.progression.recordCampaignMissionResult(
        mission.id,
        this.activeCampaignDifficulty,
        {
          won,
          playerHpPct: hpPct,
          turnsElapsed: Math.max(1, state.turnNumber),
          styleGradeTier: Math.max(this.matchStyleGradeTier, styleGrade.tier),
          playerKos: kos,
          podsCollected: pods,
          perfectLaunches: this.matchPerfectLaunches,
          hazardOrCollapseCount:
            this.matchBarrelChains + this.matchBridgeDrops + this.matchTowerDrops,
        },
      );
      if (won) {
        this.audio.playDopamineFanfare("star");
        if (localCritter) {
          const heroPos = localCritter.position;
          this.vfx.spawnVictoryBurst(
            { x: heroPos.x, y: heroPos.y + 1.8, z: heroPos.z },
            0xfacc15,
          );
          this.vfx.spawnVelocitySparkBurst(
            { x: heroPos.x, y: heroPos.y + 2.4, z: heroPos.z },
            28,
            { colorHex: 0x34d399, endColorHex: 0xfef08a },
          );
          setTimeout(() => {
            if (!this.inMatch) return;
            this.vfx.spawnVictoryBurst(
              { x: heroPos.x + 1.4, y: heroPos.y + 2.6, z: heroPos.z - 1.1 },
              0x38bdf8,
            );
          }, 360);
        }
        if (campRes.levelAfter > campRes.levelBefore) {
          setTimeout(() => this.audio.playDopamineFanfare("levelup"), 420);
        }
        if (campRes.chestsGranted.length > 0) {
          setTimeout(() => this.audio.playDopamineFanfare("chest"), 760);
        }
        this.hud.showCampaignRadio(mission.radioComms.onVictory, {
          priority: true,
        });
      }
      const nextMissionId = getNextRecommendedCampaignMissionId(
        Object.keys(campRes.profile.campaign?.completedMissions ?? {}),
      );
      const cmdAfter = this.progression.getCommanderLevelInfo();
      const personalRecords: string[] = [];
      if (this.matchSetNewBestStyle && this.matchStylePoints >= 120) {
        personalRecords.push(`NEW BEST STYLE! · ${Math.round(this.matchStylePoints)} PTS`);
      }
      if (campRes.isNewFastestClear) {
        personalRecords.push(`NEW FASTEST CLEAR! · ${Math.max(1, state.turnNumber)}T`);
      }
      if (campRes.isNewBestStars) {
        personalRecords.push(`NEW BEST RATING! · ${campRes.starsEarned} STARS`);
      }
      this.hud.showCampaignVictory({
        mission,
        won,
        starsEarned: campRes.starsEarned,
        objectivesMet: campRes.objectivesMet,
        essenceEarned: campRes.essenceEarned,
        alloyEarned: campRes.alloyEarned,
        xpEarned: campRes.xpEarned,
        chestsGranted: campRes.chestsGranted,
        unlockedRelicId: campRes.unlockedRelicId,
        unlockedSpeciesId: campRes.unlockedSpeciesId,
        actCompleted: campRes.actCompleted,
        levelBefore: campRes.levelBefore,
        levelAfter: campRes.levelAfter,
        styleGradeId: styleGrade.id,
        stylePoints: this.matchStylePoints,
        nextMissionId: nextMissionId !== mission.id ? nextMissionId : null,
        commanderTitle: cmdAfter.title,
        commanderXp: cmdAfter.xp,
        commanderNextXp: cmdAfter.nextLevelXp,
        commanderProgress: cmdAfter.progress,
        speciesId: campRes.speciesId,
        speciesMasteryBefore: campRes.speciesMasteryBefore,
        speciesMasteryAfter: campRes.speciesMasteryAfter,
        personalRecords,
        highlights: {
          kos,
          perfectLaunches: this.matchPerfectLaunches,
          hazardTriggers:
            this.matchBarrelChains + this.matchBridgeDrops + this.matchTowerDrops,
          podsCollected: pods,
          goldenCacheSalvaged: this.campaignCacheSalvaged,
          turnsElapsed: Math.max(1, state.turnNumber),
        },
      });
    }
  }

  private getEffectiveLocalGrappleReach(
    mapScale: "duel" | "grand",
    species: SpeciesId,
  ): number {
    const base = computeGrappleReach(mapScale, species);
    if (this.gameClient.getMode() === "online") {
      return base;
    }
    const mk = this.progression.getCachedForgeLevels().vine_grapple ?? 1;
    return base * (1 + getForgeBonusForTier(mk).carveBonusPct);
  }

  private refreshLobbyHud(): void {
    const profile = this.progression.getProfile();
    this.hud.showLobby(
      profile,
      this.lobbySelection,
      this.onlineLobby,
    );
    if (!this.inMatch) {
      this.lobbyShowcase.syncHeroForgeVisual(profile);
    }
  }

  private handleResize(): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.worldScene.resize(w, h);
    this.cameraRig.resize(w / h);
    this.lobbyShowcase.setViewportAspect(w, h);
    if (!this.inMatch || !this.matchState) {
      this.shadowFocusPos = this.lobbyShowcase.updateBackdrop(
        0,
        this.elapsedSec,
        this.lobbyPointerX,
        this.lobbyPointerY,
      );
      this.worldScene.updateStabilizedSunShadow(this.shadowFocusPos);
    } else {
      this.worldScene.updateStabilizedSunShadow(
        this.cameraRig.getFocusPosition(),
      );
    }
    this.worldScene.render(this.cameraRig.camera);
  }

  // ---- Gated QA / Agent Inspection Bridge (active ONLY when ?agent=1) ----

  private installAgentBridge(): void {
    if (!this.isAgentMode || typeof window === "undefined") {
      return;
    }
    window.inspectGame = () => this.inspectGame();
    window.stepGame = (ms: number) => this.stepDeterministic(ms);
    window.loadSceneBookmark = (name: string) => this.loadSceneBookmark(name);
    window.setQaCamera = (pos, lookAt) => {
      if (!pos || !lookAt) {
        this.qaCameraOverride = null;
        return;
      }
      this.qaCameraOverride = { pos, lookAt };
      this.cameraRig.camera.position.set(...pos);
      this.cameraRig.camera.lookAt(...lookAt);
      this.worldScene.render(this.cameraRig.camera);
    };
    window.setQaHudHidden = (hidden: boolean) => {
      this.hudRoot.style.visibility = hidden ? "hidden" : "";
    };
  }

  private uninstallAgentBridge(): void {
    if (typeof window === "undefined") {
      return;
    }
    if (this.isAgentMode) {
      delete window.inspectGame;
      delete window.stepGame;
      delete window.loadSceneBookmark;
      delete window.setQaCamera;
      delete window.setQaHudHidden;
    }
  }

  private computeHudCoverageRatio(): number {
    if (typeof window === "undefined") {
      return 0;
    }
    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    const rootLayer = this.inMatch
      ? this.hudRoot.querySelector<HTMLElement>(".cs-game-layer")
      : this.hudRoot.querySelector<HTMLElement>(".cs-lobby-layer");
    if (!rootLayer || rootLayer.classList.contains("cs-hidden")) {
      return 0;
    }
    const candidates = rootLayer.querySelectorAll<HTMLElement>(
      ".cs-glass, .cs-lobby-blade, .cs-fire-btn, .cs-turn-banner, .cs-flood-alert, .cs-combat-feed-item, .cs-apex-badge",
    );
    const rects: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    const counted = new Set<HTMLElement>();
    for (const el of candidates) {
      let ancestor: HTMLElement | null = el.parentElement;
      let skip = false;
      while (ancestor && ancestor !== rootLayer) {
        if (counted.has(ancestor) || ancestor.classList.contains("cs-hidden")) {
          skip = true;
          break;
        }
        ancestor = ancestor.parentElement;
      }
      if (skip || el.classList.contains("cs-hidden")) {
        continue;
      }
      const style = window.getComputedStyle(el);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        Number.parseFloat(style.opacity || "1") <= 0.01
      ) {
        continue;
      }
      const r = el.getBoundingClientRect();
      const x1 = Math.max(0, Math.min(vw, r.left));
      const y1 = Math.max(0, Math.min(vh, r.top));
      const x2 = Math.max(0, Math.min(vw, r.right));
      const y2 = Math.max(0, Math.min(vh, r.bottom));
      if (x2 - x1 > 1 && y2 - y1 > 1) {
        counted.add(el);
        rects.push({ x1, y1, x2, y2 });
      }
    }
    if (rects.length === 0) {
      return 0;
    }
    const xs = Array.from(new Set(rects.flatMap((r) => [r.x1, r.x2]))).sort(
      (a, b) => a - b,
    );
    let unionArea = 0;
    for (let i = 0; i < xs.length - 1; i++) {
      const lx = xs[i];
      const rx = xs[i + 1];
      if (lx === undefined || rx === undefined) continue;
      const dx = rx - lx;
      if (dx <= 0) continue;
      const midX = (lx + rx) * 0.5;
      const intervals: Array<[number, number]> = [];
      for (const r of rects) {
        if (r.x1 <= midX && r.x2 >= midX) {
          intervals.push([r.y1, r.y2]);
        }
      }
      if (intervals.length === 0) continue;
      intervals.sort((a, b) => a[0] - b[0]);
      const firstInterval = intervals[0];
      if (!firstInterval) continue;
      let curStart = firstInterval[0];
      let curEnd = firstInterval[1];
      for (let j = 1; j < intervals.length; j++) {
        const nextInterval = intervals[j];
        if (!nextInterval) continue;
        const [s, e] = nextInterval;
        if (s <= curEnd) {
          if (e > curEnd) curEnd = e;
        } else {
          unionArea += dx * (curEnd - curStart);
          curStart = s;
          curEnd = e;
        }
      }
      unionArea += dx * (curEnd - curStart);
    }
    return Number(Math.max(0, Math.min(1, unionArea / (vw * vh))).toFixed(4));
  }

  private inspectGame(): AgentGameInspection {
    const sceneStats = this.worldScene.getSceneStats();
    const state = this.matchState;
    const boss = state?.boss ?? null;
    const bridgeCounts = this.environmentProps.getBridgeCounts();
    let meshCount = 0;
    let instancedMeshCount = 0;
    let skinnedMeshCount = 0;
    let glbPropOrRigCount = 0;
    let visibleUcxCount = 0;
    this.worldScene.scene.traverse((obj) => {
      if (obj.visible && /^UCX_/i.test(obj.name)) {
        visibleUcxCount += 1;
      }
      if (
        obj.userData?.isCustomGlb === true ||
        obj.userData?.assetSource === "glb" ||
        obj.name.startsWith("glb_") ||
        obj.name.includes("_glb")
      ) {
        glbPropOrRigCount += 1;
      }
      if ((obj as THREE.InstancedMesh).isInstancedMesh) {
        instancedMeshCount += 1;
      }
      if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
        skinnedMeshCount += 1;
      }
      if ((obj as THREE.Mesh).isMesh) {
        meshCount += 1;
      }
    });
    const heroGlbReady = this.inMatch
      ? true
      : (this.rigSync.get("preview-hero")?.isUsingCustomModel() ?? false);
    const cp = this.cameraRig.camera.position;
    const heroPos = this.environmentProps.getHeroCenterpiecePos();
    const firstWf = this.environmentProps.getFirstWaterfallAnchor();
    const firstGeyser = (state?.hazards ?? []).find(
      (h) => h.active && h.type === "steam_geyser",
    )?.position;
    return {
      mode: this.inMatch ? (state?.mode ?? "ffa") : "lobby",
      phase: this.inMatch ? (state?.phase ?? null) : "LOBBY",
      round: state?.round ?? 0,
      gauntletStage: state?.gauntlet?.stageIndex ?? null,
      hasBoss: Boolean(boss && boss.alive),
      bossPhase: boss?.phase ?? null,
      bossHp: boss ? Math.ceil(boss.hp) : null,
      bossTelegraphCount: boss?.telegraphs.length ?? 0,
      intactBridges: bridgeCounts.intact,
      watchtowerCount: this.environmentProps.getWatchtowerCount(),
      foliageCards: this.foliageCards.getCardCounts().active,
      hudWordCount: this.inMatch ? this.hud.getGameplayHudWordCount() : 0,
      hudCoverageRatio: this.computeHudCoverageRatio(),
      fps: Number(this.smoothedFps.toFixed(1)),
      drawCalls: sceneStats.drawCalls,
      triangles: sceneStats.triangles,
      effectivePixelRatio: sceneStats.effectivePixelRatio,
      quality: sceneStats.activeQuality,
      settings: this.settingsStore.get(),
      matchId: state?.matchId ?? null,
      seed: state?.seed ?? null,
      roomCode: this.onlineLobby?.roomCode ?? state?.roomCode ?? null,
      runtimeErrors: [...this.runtimeErrors],
      audioStats: this.audio.getDiagnostics(),
      sceneFidelity: {
        meshCount,
        instancedMeshCount,
        skinnedMeshCount,
        glbPropOrRigCount,
        visibleUcxCount,
        heroGlbReady,
        cameraPos: [
          Number(cp.x.toFixed(2)),
          Number(cp.y.toFixed(2)),
          Number(cp.z.toFixed(2)),
        ],
        ...(heroPos
          ? {
              heroCenterpiecePos: [
                Number(heroPos.x.toFixed(2)),
                Number(heroPos.y.toFixed(2)),
                Number(heroPos.z.toFixed(2)),
              ] as [number, number, number],
              heroCenterpieceYaw: Number(
                this.environmentProps.getHeroCenterpieceYaw().toFixed(3),
              ),
            }
          : {}),
        ...(firstWf
          ? {
              firstWaterfallTop: [
                Number(firstWf.top.x.toFixed(2)),
                Number(firstWf.top.y.toFixed(2)),
                Number(firstWf.top.z.toFixed(2)),
              ] as [number, number, number],
              firstWaterfallNormal: [
                Number(firstWf.normal.x.toFixed(3)),
                Number(firstWf.normal.y.toFixed(3)),
                Number(firstWf.normal.z.toFixed(3)),
              ] as [number, number, number],
            }
          : {}),
        ...(firstGeyser
          ? {
              firstGeyserPos: [
                Number(firstGeyser.x.toFixed(2)),
                Number(firstGeyser.y.toFixed(2)),
                Number(firstGeyser.z.toFixed(2)),
              ] as [number, number, number],
            }
          : {}),
      },
      critterPositions: (state?.critters ?? []).map((c) => {
        const live = this.rigSync.getLivePosition(c);
        return {
          id: c.id,
          name: c.name,
          species: c.species,
          team: c.team,
          alive: c.alive,
          hp: Math.ceil(c.hp),
          braced: Boolean(c.braced),
          x: Number(live.x.toFixed(3)),
          y: Number(live.y.toFixed(3)),
          z: Number(live.z.toFixed(3)),
        };
      }),
    };
  }

  private stepDeterministic(ms: number): void {
    const totalMs = Number.isFinite(ms)
      ? Math.max(1, Math.min(10_000, ms))
      : 16.67;
    let remaining = totalMs;
    let clockMs = Math.max(this.lastFrameMs, performance.now());
    while (remaining > 0) {
      const sliceMs = Math.min(50, remaining);
      remaining -= sliceMs;
      clockMs += sliceMs;
      this.lastFrameMs = clockMs;
      this.advanceSingleFrame(sliceMs / 1000, clockMs, sliceMs);
    }
  }

  private loadSceneBookmark(rawName: string): void {
    const name = rawName.trim().toLowerCase();
    const p = this.progression.getProfile();
    this.qaCameraOverride = null;
    this.hudRoot.style.visibility = "";
    this.worldScene.setSunOffsetOverride(null);
    this.worldScene.setRoundAtmosphere(1, 5);
    this.worldScene.setFloodIntensity(0);
    this.worldScene.renderer.toneMappingExposure = 1.0;

    if (name === "lobby") {
      if (this.inMatch || this.matchState !== null) {
        this.returnToLobby();
      }
      this.stepDeterministic(32);
      return;
    }

    if (
      name === "campaign_map" ||
      name === "war_room_talents" ||
      name === "war_room_forge" ||
      name === "war_room_vault" ||
      name === "war_room_bounties"
    ) {
      if (this.inMatch || this.matchState !== null) {
        this.returnToLobby();
      }
      const tab =
        name === "war_room_talents"
          ? "talents"
          : name === "war_room_forge"
            ? "forge"
            : name === "war_room_vault"
              ? "relics"
              : name === "war_room_bounties"
                ? "bounties"
                : "campaign";
      this.hud.openWarRoom(tab);
      this.stepDeterministic(64);
      return;
    }

    if (name === "campaign_victory") {
      this.launchCampaignMission("m1_1", "normal");
      this.announcer.cancelSpeech();
      const m1 = getCampaignMission("m1_1");
      if (m1) {
        this.hud.showCampaignVictory({
          mission: m1,
          won: true,
          starsEarned: 3,
          objectivesMet: [true, true, true],
          essenceEarned: 95,
          alloyEarned: 72,
          xpEarned: 240,
          chestsGranted: ["bronze", "silver"],
          unlockedRelicId: "windcaller_compass",
          unlockedSpeciesId: null,
          actCompleted: null,
          levelBefore: 1,
          levelAfter: 2,
          styleGradeId: "S",
          stylePoints: 385,
          nextMissionId: "m1_2",
          commanderTitle: "Recruit",
          commanderXp: 240,
          commanderNextXp: 310,
          commanderProgress: 0.62,
          personalRecords: ["NEW BEST STYLE! · 385 PTS"],
          highlights: {
            kos: 3,
            perfectLaunches: 2,
            hazardTriggers: 1,
            podsCollected: 1,
            goldenCacheSalvaged: true,
            turnsElapsed: 4,
          },
        });
      }
      this.stepDeterministic(64);
      return;
    }

    if (name === "campaign_briefing") {
      this.launchCampaignMission("m1_1", "normal");
      this.announcer.cancelSpeech();
      const m1 = getCampaignMission("m1_1");
      if (m1) {
        this.campaignBriefingPending = true;
        this.gameClient.setSandboxTurnClockFrozen(true);
        this.hud.showCampaignBriefing(m1, this.activeCampaignDifficulty);
      }
      this.stepDeterministic(64);
      return;
    }

    if (name === "combat_action_style") {
      this.launchCampaignMission("m1_1", "normal");
      this.announcer.cancelSpeech();
      this.campaignBriefingPending = false;
      this.hud.hideCampaignBriefing();
      this.gameClient.setSandboxTurnClockFrozen(true);
      this.stepDeterministic(64);
      const st = this.matchState;
      const hero = st?.critters.find((c) => c.alive && !c.isBot);
      const foe = st?.critters.find((c) => c.alive && c.isBot);
      const craterCenter: Vec3 = hero
        ? {
            x: hero.position.x + (foe ? (foe.position.x - hero.position.x) * 0.28 : 4.2),
            y: hero.position.y - 0.15,
            z: hero.position.z + (foe ? (foe.position.z - hero.position.z) * 0.28 : 2.6),
          }
        : { x: 30, y: 8, z: 30 };
      const surfY = this.activeWorld.getSurfaceY(craterCenter.x, craterCenter.z);
      if (surfY !== null) {
        craterCenter.y = surfY;
      }
      const dirty = this.activeWorld.applyCarve({
        shape: "sphere",
        center: craterCenter,
        radius: 2.75,
      });
      this.terrainRenderer.rebuildChunks(this.activeWorld, dirty);
      this.terrainRenderer.registerBlastCrater(craterCenter, 2.85);
      this.foliageCards.clearInCrater(craterCenter, 3.1);
      this.vfx.spawnExplosion(craterCenter, 2.85, false);
      this.vfx.spawnCraterSmolder(craterCenter, 2.6);
      this.vfx.spawnVelocitySparkBurst(
        { x: craterCenter.x, y: craterCenter.y + 0.6, z: craterCenter.z },
        24,
        { colorHex: 0xffe484, endColorHex: 0xf97316 },
      );
      this.vfx.spawnRefractionShockwave(craterCenter, 3.2, 0xf59e0b);
      this.matchStylePoints = 345;
      this.matchComboStreak = 2;
      this.hud.updateCombatStyleMeter({
        visible: true,
        stylePoints: this.matchStylePoints,
        comboStreak: this.matchComboStreak,
        recentCallout: "DIRECT ARTILLERY CRATER · +145 PTS",
      });
      this.stepDeterministic(140);
      return;
    }

    if (
      name === "golden_hour" ||
      name === "stormfront" ||
      name === "twilight_dusk" ||
      name === "aurora_summit"
    ) {
      const targetMissionId =
        name === "golden_hour"
          ? "m2_2"
          : name === "stormfront"
            ? "m1_5"
            : name === "twilight_dusk"
              ? "m3_3"
              : "m4_6";
      this.launchCampaignMission(targetMissionId, "normal");
      this.announcer.cancelSpeech();
      this.stepDeterministic(96);
      if (name === "aurora_summit") {
        const finaleMission = getCampaignMission("m4_6");
        if (finaleMission?.radioComms.onBossPhase) {
          this.hud.showCampaignRadio(finaleMission.radioComms.onBossPhase, {
            priority: true,
            durationMs: 12000,
          });
        }
      }
      return;
    }

    if (name === "hero") {
      this.returnToLobby();
      this.lobbyShowcase.applyPreviewWorld("mountain_spine", true, p, this.elapsedSec);
      this.worldScene.setSunOffsetOverride(null);
    this.worldScene.setRoundAtmosphere(1, 5);
      this.worldScene.setFloodIntensity(0.92);
      this.worldScene.renderer.toneMappingExposure = 0.72;
      this.hudRoot.style.visibility = "hidden";
      void loadSpeciesModel("badger");
      void loadSpeciesModel("armadillo");
      this.rigSync.clear();
      // Search the entire mountain_spine island for the highest, flattest sunlit summit plateau
      // so no taller ridge looms behind the heroes or casts a hard diagonal shadow trapezoid across their feet
      const worldCx = this.activeWorld.centerX;
      const worldCz = this.activeWorld.centerZ;
      let base: Vec3 = { ...this.lobbyShowcase.heroPos };
      let bestSummitScore = Number.NEGATIVE_INFINITY;
      for (let ox = -22; ox <= 22; ox += 2) {
        for (let oz = -22; oz <= 22; oz += 2) {
          const cx = worldCx + ox;
          const cz = worldCz + oz;
          const cy = this.activeWorld.getSurfaceY(cx, cz);
          if (cy === null || cy < 5.0 || cy > 17.5) continue;
          let maxDiff = 0;
          let supported = true;
          for (const [dx, dz] of [
            [1.6, 0],
            [-1.6, 0],
            [0, 1.6],
            [0, -1.6],
            [1.15, 1.15],
            [-1.15, -1.15],
            [1.15, -1.15],
            [-1.15, 1.15],
          ] as const) {
            const sy = this.activeWorld.getSurfaceY(cx + dx, cz + dz);
            if (sy === null || sy < 5.0) {
              supported = false;
              break;
            }
            maxDiff = Math.max(maxDiff, Math.abs(sy - cy));
          }
          if (!supported || maxDiff > 0.55) continue;
          const score = cy * 1.4 - maxDiff * 6.0 - Math.hypot(ox, oz) * 0.04;
          if (score > bestSummitScore) {
            bestSummitScore = score;
            base = { x: cx, y: cy, z: cz };
          }
        }
      }
      const clearRingPoints: Vec3[] = [{ ...base }];
      for (let i = 0; i < 8; i++) {
        const ang = (i * Math.PI) / 4;
        clearRingPoints.push({
          x: base.x + Math.sin(ang) * 2.1,
          y: base.y,
          z: base.z + Math.cos(ang) * 2.1,
        });
      }
      this.environmentProps.syncWatchtowers([], this.elapsedSec);
      this.environmentProps.syncBridges([], this.elapsedSec);
      this.lobbyShowcase.previewHazards = [];
      this.environmentProps.syncHazards([], this.elapsedSec);
      this.environmentProps.rebuild(this.activeWorld, 1.8, clearRingPoints);
      this.foliageCards.rebuild(this.activeWorld, 1.8, [
        ...clearRingPoints,
        ...this.environmentProps.getFoliageExclusionPoints(),
      ]);
      this.foliageCards.clearInCrater(base, 2.3);
      let bestAng = Math.PI * 0.25;
      let bestScore = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < 8; i++) {
        const ang = (i * Math.PI) / 4;
        const dx = Math.sin(ang);
        const dz = Math.cos(ang);
        const bgNear = this.activeWorld.getSurfaceY(base.x + dx * 6.0, base.z + dz * 6.0) ?? 0;
        const bgMid = this.activeWorld.getSurfaceY(base.x + dx * 14.0, base.z + dz * 14.0) ?? 0;
        const bgFar = this.activeWorld.getSurfaceY(base.x + dx * 22.0, base.z + dz * 22.0) ?? 0;
        const camX = base.x - dx * 2.05;
        const camZ = base.z - dz * 2.05;
        const camY = base.y + 0.88;
        const camSurf = this.activeWorld.getSurfaceY(camX, camZ) ?? 0;
        if (
          this.activeWorld.isSolid(camX, camY, camZ) ||
          this.activeWorld.isSolid(base.x - dx * 1.15, base.y + 0.88, base.z - dz * 1.15)
        ) {
          continue;
        }
        const openBgScore = -(
          Math.max(0, bgNear - base.y + 0.4) * 4.0 +
          Math.max(0, bgMid - base.y + 0.4) * 3.0 +
          Math.max(0, bgFar - base.y) * 2.0
        );
        const camClearScore = camSurf <= base.y + 0.85 ? 2.0 : -4.0;
        const score = openBgScore + camClearScore;
        if (score > bestScore) {
          bestScore = score;
          bestAng = ang;
        }
      }
      const lookDx = Math.sin(bestAng);
      const lookDz = Math.cos(bestAng);
      const rightX = lookDz;
      const rightZ = -lookDx;
      const camX = base.x - lookDx * 1.72;
      const camZ = base.z - lookDz * 1.72;
      const camY = base.y + 0.78;
      const placePair = (
        id: string,
        species: "badger" | "armadillo",
        color: string,
        label: string,
        lateral: number,
        turnOffset: number,
      ): void => {
        let curLat = lateral;
        let px = base.x + rightX * curLat;
        let pz = base.z + rightZ * curLat;
        let py = this.activeWorld.getSurfaceY(px, pz) ?? base.y;
        for (let step = 0; step < 6 && Math.abs(py - base.y) > 0.2; step++) {
          curLat *= 0.8;
          px = base.x + rightX * curLat;
          pz = base.z + rightZ * curLat;
          py = this.activeWorld.getSurfaceY(px, pz) ?? base.y;
        }
        const rig = new CritterRig(species, color, label);
        rig.root.position.set(px, py - 0.02, pz);
        rig.root.rotation.y = Math.atan2(camX - px, camZ - pz) + turnOffset;
        const hpBar = rig.root.getObjectByName("hp_bar_sprite");
        if (hpBar) {
          hpBar.visible = false;
        }
        rig.updateDropShadow(py);
        this.rigSync.setRig(id, rig);
      };
      placePair("qa-hero-badger", "badger", "#4b5563", "Bramble", -0.48, 0.22);
      placePair("qa-hero-armadillo", "armadillo", "#c87d55", "Rust", 0.48, -0.22);
      this.qaCameraOverride = {
        pos: [camX, camY, camZ],
        lookAt: [base.x + lookDx * 0.25, base.y + 0.74, base.z + lookDz * 0.25],
      };
      this.worldScene.setSunOffsetOverride({
        x: -lookDx * 1.35 + rightX * 0.85,
        y: 1.65,
        z: -lookDz * 1.35 + rightZ * 0.85,
      });
      this.worldScene.setShadowFocus(base);
      this.shadowFocusPos = { ...base };
      this.worldScene.updateStabilizedSunShadow(base);
      this.stepDeterministic(280);
      return;
    }

    if (name === "vista" || name === "detail") {
      this.loadSceneBookmark("skirmish");

      const cx = this.activeWorld.centerX;
      const cz = this.activeWorld.centerZ;
      const pickClearCam = (
        tx: number,
        ty: number,
        tz: number,
        radius: number,
        elevOffset: number,
        preferredAngle: number,
      ): [number, number, number] => {
        for (let i = 0; i < 8; i++) {
          const ang = preferredAngle + (i * Math.PI) / 4;
          const px = tx + Math.sin(ang) * radius;
          const pz = tz + Math.cos(ang) * radius;
          const surf = this.activeWorld.getSurfaceY(px, pz);
          const py = Math.max(ty + elevOffset, (surf ?? 0) + 1.2);
          const midX = (px + tx) * 0.5;
          const midY = (py + ty) * 0.5;
          const midZ = (pz + tz) * 0.5;
          if (
            !this.activeWorld.isSolid(px, py, pz) &&
            !this.activeWorld.isSolid(midX, midY, midZ)
          ) {
            return [px, py, pz];
          }
        }
        return [tx + radius, ty + elevOffset + 4, tz + radius];
      };

      if (name === "vista") {
        this.hudRoot.style.visibility = "hidden";
        this.qaCameraOverride = {
          pos: pickClearCam(cx, 7.5, cz, 48, 17, Math.PI * 0.25),
          lookAt: [cx, 7.5, cz],
        };
      } else {
        this.hudRoot.style.visibility = "hidden";
        const wt = this.matchState?.watchtowers?.[0];
        const br = this.matchState?.bridges?.[0];
        const tx = wt ? wt.position.x : br ? (br.start.x + br.end.x) * 0.5 : cx;
        const ty = wt ? wt.position.y + 1.9 : br ? (br.start.y + br.end.y) * 0.5 + 1.0 : 9.0;
        const tz = wt ? wt.position.z : br ? (br.start.z + br.end.z) * 0.5 : cz;
        const inwardPref = Math.atan2(cx - tx, cz - tz) + Math.PI;
        this.worldScene.setRoundAtmosphere(4, 5);
        this.qaCameraOverride = {
          pos: pickClearCam(tx, ty, tz, 4.15, 2.65, inwardPref),
          lookAt: [tx, ty - 0.72, tz],
        };
      }
      this.stepDeterministic(64);
      return;
    }

    if (name === "roster") {
      // Genuine close-up 6-critter + Ironback Dreadnought showcase lineup matching Look-Dev Plate 05
      this.returnToLobby();
      this.lobbyShowcase.applyPreviewWorld("canyon_arch", true, p, this.elapsedSec);
      this.worldScene.setRoundAtmosphere(2, 5);
      this.worldScene.setFloodIntensity(0.08);
      this.worldScene.renderer.toneMappingExposure = 1.04;
      this.hudRoot.style.visibility = "hidden";
      this.vfx.syncDronePlayerBeacons([], false, this.elapsedSec);

      const allSpecies: ReadonlyArray<{
        id: "mole" | "norway_rat" | "badger" | "glider_squirrel" | "hedgehog" | "armadillo";
        color: string;
        label: string;
      }> = [
        { id: "badger", color: "#4b5563", label: "Bramble" },
        { id: "mole", color: "#f97316", label: "Sapper" },
        { id: "norway_rat", color: "#38bdf8", label: "Slip" },
        { id: "glider_squirrel", color: "#fb7185", label: "Pip" },
        { id: "hedgehog", color: "#a855f7", label: "Quill" },
        { id: "armadillo", color: "#c87d55", label: "Rust" },
      ];
      for (const s of allSpecies) {
        void loadSpeciesModel(s.id);
      }

      // Find the broadest sunlit flat plateau on canyon_arch so all 6 critters + Boss stand grounded with zero barrels/spires
      const wcx = this.activeWorld.centerX;
      const wcz = this.activeWorld.centerZ;
      let center: Vec3 = {
        x: wcx,
        y: this.activeWorld.getSurfaceY(wcx, wcz) ?? 9,
        z: wcz,
      };
      let bestScore = Number.NEGATIVE_INFINITY;
      for (let ox = -24; ox <= 24; ox += 2) {
        for (let oz = -24; oz <= 24; oz += 2) {
          const sx = wcx + ox;
          const sz = wcz + oz;
          const sy = this.activeWorld.getSurfaceY(sx, sz);
          if (sy === null || sy < 5.0) continue;
          let flat = true;
          let maxD = 0;
          for (let rx = -3; rx <= 3; rx += 1.5) {
            for (let rz = -3; rz <= 3; rz += 1.5) {
              const py = this.activeWorld.getSurfaceY(sx + rx, sz + rz);
              if (py === null || py < 5.0) {
                flat = false;
                break;
              }
              maxD = Math.max(maxD, Math.abs(py - sy));
            }
            if (!flat) break;
          }
          if (!flat || maxD > 0.85) continue;
          const bossPy = this.activeWorld.getSurfaceY(sx + 1.55, sz - 2.15);
          if (bossPy === null || Math.abs(bossPy - sy) > 0.85) continue;
          if (this.activeWorld.isSolid(sx + 1.85, sy + 1.05, sz + 4.85)) continue;
          const score = -maxD * 8.0 + sy * 0.25 - Math.hypot(ox, oz) * 0.03;
          if (score > bestScore) {
            bestScore = score;
            center = { x: sx, y: sy, z: sz };
          }
        }
      }

      const clearPts: Vec3[] = [{ ...center }];
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        clearPts.push({
          x: center.x + Math.sin(a) * 5.2,
          y: center.y,
          z: center.z + Math.cos(a) * 5.2,
        });
      }
      this.environmentProps.syncWatchtowers([], this.elapsedSec);
      this.environmentProps.syncBridges([], this.elapsedSec);
      this.environmentProps.syncHazards([], this.elapsedSec);
      this.environmentProps.rebuild(this.activeWorld, 1.8, clearPts);
      this.foliageCards.rebuild(this.activeWorld, 1.8, [
        ...clearPts,
        ...this.environmentProps.getFoliageExclusionPoints(),
      ]);
      this.foliageCards.clearInCrater({ x: center.x, y: center.y, z: center.z + 2.2 }, 5.2);
      this.foliageCards.clearInCrater({ x: center.x + 1.85, y: center.y, z: center.z + 4.85 }, 3.8);

      const camX = center.x + 1.85;
      const camZ = center.z + 4.85;
      const camY = center.y + 1.05;

      this.rigSync.clear();
      const offsets: ReadonlyArray<readonly [number, number]> = [
        [-3.05, 1.7],
        [-2.05, 1.55],
        [-0.95, 1.78],
        [-0.05, 1.68],
        [0.82, 1.45],
        [1.68, 1.12],
      ];
      for (let i = 0; i < allSpecies.length; i++) {
        const sp = allSpecies[i];
        const off = offsets[i];
        if (!sp || !off) continue;
        const px = center.x + off[0];
        const pz = center.z + off[1];
        const py = this.activeWorld.getSurfaceY(px, pz) ?? center.y;
        const rig = new CritterRig(sp.id, sp.color, sp.label);
        rig.root.position.set(px, py - 0.02, pz);
        rig.root.rotation.y = Math.atan2(camX - px, camZ - pz);
        const hpBar = rig.root.getObjectByName("hp_bar_sprite");
        if (hpBar) {
          hpBar.visible = false;
        }
        rig.updateDropShadow(py);
        this.rigSync.setRig(`qa-roster-${sp.id}`, rig);
      }

      const bossX = center.x + 1.55;
      const bossZ = center.z - 2.15;
      const bossPosY =
        this.activeWorld.getSurfaceY(bossX, bossZ) ?? center.y;
      this.qaShowcaseBoss = {
        id: "qa-roster-ironback",
        name: "Ironback Dreadnought",
        position: { x: bossX, y: bossPosY, z: bossZ },
        yaw: -0.32,
        radius: 2.35,
        hp: 420,
        maxHp: 420,
        leftTurretHp: 90,
        leftTurretMaxHp: 90,
        rightTurretHp: 90,
        rightTurretMaxHp: 90,
        phase: 1,
        alive: true,
        vulnerable: false,
        staggeredTurns: 0,
        telegraphs: [],
      };
      this.bossRenderer.sync(this.qaShowcaseBoss, 0.016, this.elapsedSec);

      this.qaCameraOverride = {
        pos: [camX, camY, camZ],
        lookAt: [center.x - 0.15, center.y + 1.48, center.z - 0.55],
      };
      this.stepDeterministic(280);
      return;
    }

    if (name === "skirmish") {
      this.stopReplayPlayback();
      this.isDailyPuzzleMatch = false;
      this.resetMatchTransientState();
      const skirmishSpec: DailySiegePuzzleSpec = {
        dateKey: "qa-skirmish",
        seed: 4242,
        title: "Skirmish QA",
        playerSpecies: p.selectedSpecies,
        theme: "emerald_spire",
        matchConfig: {
          roomCode: "QASK",
          seed: 4242,
          theme: "emerald_spire",
          mode: "ffa",
          mapScale: "duel",
          maxRounds: 5,
          botDifficulty: "tactical",
          players: [
            {
              id: "p1",
              name: p.displayName,
              species: p.selectedSpecies,
              team: null,
              isBot: false,
              color: p.selectedColor,
            },
            {
              id: "bot-1",
              name: "Bramble (Bot)",
              species: "badger",
              team: null,
              isBot: true,
              color: "#38bdf8",
            },
          ],
        },
      };
      this.gameClient.startDailyPuzzle(
        skirmishSpec,
        p.selectedColor,
        this.lobbySelection.startingLoadout,
      );
      this.announcer.cancelSpeech();
      this.hud.resetMatchUi();
      const isPortraitViewport =
        typeof window !== "undefined" && window.innerWidth < window.innerHeight;
      this.cameraRig.orbitTabletop(
        0.45,
        isPortraitViewport ? -0.04 : 0.11,
        isPortraitViewport ? 0.25 : 0.5,
      );
      this.stepDeterministic(48);
      return;
    }

    if (name === "gauntlet") {
      this.stopReplayPlayback();
      this.isDailyPuzzleMatch = false;
      this.resetMatchTransientState();
      const gauntletSpec: DailySiegePuzzleSpec = {
        dateKey: "qa-gauntlet",
        seed: 4242,
        title: "Gauntlet Stage 1 QA",
        playerSpecies: p.selectedSpecies,
        theme: "emerald_spire",
        matchConfig: {
          roomCode: "QAGN",
          seed: 4242,
          theme: "emerald_spire",
          mode: "gauntlet",
          gauntletStage: 1,
          mapScale: "duel",
          maxRounds: GAUNTLET_MAX_STAGES,
          botDifficulty: "tactical",
          players: [
            {
              id: "p1",
              name: p.displayName,
              species: p.selectedSpecies,
              team: "A",
              isBot: false,
              color: p.selectedColor,
            },
          ],
        },
      };
      this.gameClient.startDailyPuzzle(
        gauntletSpec,
        p.selectedColor,
        this.lobbySelection.startingLoadout,
      );
      this.announcer.cancelSpeech();
      this.hud.resetMatchUi();
      this.stepDeterministic(48);
      return;
    }

    if (name === "boss") {
      this.stopReplayPlayback();
      this.isDailyPuzzleMatch = false;
      this.resetMatchTransientState();
      const bossSpec: DailySiegePuzzleSpec = {
        dateKey: "qa-boss",
        seed: 4242,
        title: "Ironback Citadel Boss QA",
        playerSpecies: p.selectedSpecies,
        theme: "mountain_spine",
        matchConfig: {
          roomCode: "QABS",
          seed: 4242,
          theme: "mountain_spine",
          mode: "gauntlet",
          gauntletStage: 4,
          mapScale: "duel",
          maxRounds: GAUNTLET_MAX_STAGES,
          botDifficulty: "tactical",
          players: [
            {
              id: "p1",
              name: p.displayName,
              species: p.selectedSpecies,
              team: "A",
              isBot: false,
              color: p.selectedColor,
            },
          ],
        },
      };
      this.gameClient.startDailyPuzzle(
        bossSpec,
        p.selectedColor,
        this.lobbySelection.startingLoadout,
      );

      // Cycle one clean boss turn so active glowing ground-ring telegraphs render immediately
      const hero = this.matchState?.critters.find((c) => c.id === "p1");
      const boss = this.matchState?.boss;
      if (hero && boss && boss.telegraphs.length === 0) {
        const dx = boss.position.x - hero.position.x;
        const dz = boss.position.z - hero.position.z;
        const dist = Math.hypot(dx, dz) || 1;
        const aimDir: Vec3 = {
          x: (dx / dist) * 0.72,
          y: 0.69,
          z: (dz / dist) * 0.72,
        };
        this.gameClient.sendFire("gale_mortar", aimDir, 0.42);
        if (this.matchState?.phase === "RETREAT") {
          this.gameClient.sendEndRetreat();
        }
        this.shotController.clear();
        this.vfx.clearTransientEffects();
        if (this.matchState) {
          this.flushPendingCarves(this.matchState);
        }
      }

      if (this.matchState?.boss && hero) {
        const yawToBoss = Math.atan2(
          this.matchState.boss.position.x - hero.position.x,
          this.matchState.boss.position.z - hero.position.z,
        );
        this.input.setAim(yawToBoss, 0.35);
        this.cameraRig.orientTabletopBehind(yawToBoss);
        // Flanking 3/4 view placing hero lower-left and Ironback Dreadnought clearly below .cs-boss-hud
        this.cameraRig.orbitTabletop(0.88, -0.14, 40);
        this.bossRenderer.sync(this.matchState.boss, 0.016, this.elapsedSec);
        const bp = this.matchState.boss.position;
        const hp = hero.position;
        const toHeroX = hp.x - bp.x;
        const toHeroZ = hp.z - bp.z;
        const hDist = Math.hypot(toHeroX, toHeroZ) || 1;
        const dirX = toHeroX / hDist;
        const dirZ = toHeroZ / hDist;
        // Side-flanking offset (rotate ~37° off the hero-to-boss line) so YOU pill sits cleanly clear of boss head
        const rot = 0.95;
        const fx = dirX * Math.cos(rot) - dirZ * Math.sin(rot);
        const fz = dirX * Math.sin(rot) + dirZ * Math.cos(rot);
        const bossCamX = bp.x + fx * 13.5;
        const bossCamZ = bp.z + fz * 13.5;
        const bossCamSurf = this.activeWorld.getSurfaceY(bossCamX, bossCamZ) ?? bp.y;
        const bossCamY = Math.max(bp.y + 4.9, bossCamSurf + 2.2);
        this.qaCameraOverride = {
          pos: [bossCamX, bossCamY, bossCamZ],
          lookAt: [bp.x * 0.62 + hp.x * 0.38, bp.y + 2.2, bp.z * 0.62 + hp.z * 0.38],
        };
      }

      this.announcer.cancelSpeech();
      this.hud.resetMatchUi();
      this.stepDeterministic(64);
    }
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    clearTimeout(this.softwareTimerId);
    this.uninstallAgentBridge();
    window.removeEventListener("resize", this.onWindowResizeBound);
    window.removeEventListener("pointermove", this.onWindowPointerMoveBound);
    this.worldScene.renderer.domElement.removeEventListener(
      "pointerdown",
      this.onLobbyCanvasPointerDownBound,
    );
    window.removeEventListener("keydown", this.onWindowKeyDownBound);
    window.removeEventListener("error", this.onWindowErrorBound);
    window.removeEventListener("unhandledrejection", this.onUnhandledRejectionBound);
    if (this.origConsoleError && typeof console !== "undefined") {
      console.error = this.origConsoleError;
      this.origConsoleError = null;
    }
    document.removeEventListener("visibilitychange", this.onVisibilityChangeBound);
    window.removeEventListener("pointerdown", this.onUserGestureUnlockBound);
    window.removeEventListener("pointerup", this.onUserGestureUnlockBound);
    window.removeEventListener("click", this.onUserGestureUnlockBound);
    window.removeEventListener("touchend", this.onUserGestureUnlockBound);
    window.removeEventListener("keydown", this.onUserGestureUnlockBound);
    this.stopReplayPlayback();
    this.serverWarmup.stop();
    this.gameClient.disconnect(true);
    this.unsubscribeSettings();
    this.settingsModal.dispose();
    this.touchControls.dispose();
    this.input.dispose();
    this.hud.dispose();
    this.rigSync.clear();
    this.foliageCards.dispose();
    this.bossRenderer.dispose();
    this.environmentProps.dispose();
    this.terrainRenderer.dispose();
    this.trajectoryPreview.dispose();
    this.koComedy.dispose();
    this.vfx.dispose();
    this.announcer.dispose();
    this.audio.dispose();
    this.worldScene.dispose();
    disposeSharedCritterTextures();
    disposeSharedGlowTexture();
    clearModelCache();
  }
}

function bootstrap(): void {
  if (typeof document === "undefined") {
    return;
  }
  const appEl = document.getElementById("app");
  const hudEl = document.getElementById("hud-root");
  if (!appEl || !hudEl) {
    return;
  }
  const game = new CritterSiegeApp(appEl, hudEl);
  window.addEventListener("beforeunload", () => game.dispose());
}

bootstrap();
