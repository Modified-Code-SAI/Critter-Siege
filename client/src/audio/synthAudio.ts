import { clamp } from "@critter/shared";
import type {
  GadgetId,
  ImpactKind,
  KoScenarioId,
  SpeciesId,
  SpeciesSkillId,
  ThemeId,
  Vec3,
} from "@critter/shared";
import type { AudioDynamicRangePreset } from "../profile/settingsStore.js";
import type { AnnouncerAudioPlayer } from "./announcer.js";
import {
  SIDECHAIN_DUCK_PRESETS,
  StudioMixGraph,
  applyPannerPosition,
  computeAirAbsorptionHz,
  computeDopplerPitchRatio,
  dbToLinearGain,
  linearGainToDb,
} from "./audioBuses.js";
import {
  MIN_EXP_GAIN,
  createWhiteNoiseBuffer,
  deterministicJitter,
  expRamp,
  getAudioContextCtor,
  getSafeCurrentTime,
  linearRamp,
  safeClamp,
  setParamImmediate,
  setParamSmooth,
  setParamValue,
} from "./audioUtils.js";
import {
  MusicEngine,
  type MusicGameplayContext,
  type MusicMood,
  type MusicStingerKind,
} from "./musicEngine.js";
import { SpeciesVoiceBank, type VoiceBarkKind } from "./voiceBarks.js";

export type { MusicGameplayContext, MusicMood, MusicStingerKind, VoiceBarkKind };
export {
  SIDECHAIN_DUCK_PRESETS,
  StudioMixGraph,
  computeAirAbsorptionHz,
  computeDopplerPitchRatio,
  dbToLinearGain,
  linearGainToDb,
};

interface ActiveProjectileFlightVoice {
  readonly voiceId: string;
  readonly gadgetId: string;
  readonly osc: OscillatorNode;
  readonly subOsc: OscillatorNode | null;
  readonly lfo: OscillatorNode | null;
  readonly lfoGain: GainNode | null;
  readonly noiseSrc: AudioBufferSourceNode | null;
  readonly filter: BiquadFilterNode;
  readonly gain: GainNode;
  readonly panner: PannerNode | null;
  readonly airFilter: BiquadFilterNode | null;
  readonly nodes: AudioNode[];
  readonly baseHz: number;
  readonly baseFilterHz: number;
  prevDist: number | null;
  whizbyTriggered: boolean;
}

const MAX_PROJECTILE_FLIGHT_VOICES = 4;

interface ActiveChargeTensionVoice {
  readonly osc: OscillatorNode;
  readonly noiseSrc: AudioBufferSourceNode | null;
  readonly filter: BiquadFilterNode;
  readonly gain: GainNode;
  readonly nodes: AudioNode[];
  lastQuartile: number;
}

function isFiniteVec3(v: Vec3 | undefined): v is Vec3 {
  return (
    v !== undefined &&
    Number.isFinite(v.x) &&
    Number.isFinite(v.y) &&
    Number.isFinite(v.z)
  );
}

/**
 * Zero-asset procedural WebAudio synthesizer for Critter Siege sound effects and adaptive music.
 * Routes audio through a 3-bus StudioMixGraph (`worldBus`, `uiBus`, `musicBus` + sidechain ducker,
 * `announcerBus` -> shared safety limiter), lazily initializes AudioContext on first playback,
 * and safely no-ops when muted, disposed, or running headless without WebAudio support.
 */
export class SynthAudio {
  private ctx: AudioContext | null = null;
  private mixGraph: StudioMixGraph | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private noiseOffsetSec = 0;
  private sfxVariationSeq = 0;

  // Cached camera listener position & velocity for HRTF Doppler, tabletop distance presence & air-absorption EQ
  private listenerPos: Vec3 | null = null;
  private listenerVel: Vec3 | null = null;

  // Normalized subterranean enclosure level (0 = open sky, 1 = deep cavern)
  private subterraneanEnclosed = 0;

  // Active 3D spatial PannerNodes, auxiliary tabletop acoustic nodes & cleanup timers
  private readonly activePanners = new Set<AudioNode>();
  private readonly pannerCleanupTimers = new Set<ReturnType<typeof setTimeout>>();

  // Active continuous procedural voices (up to 4 concurrent projectile flight whistles + hold-to-stretch tension)
  private readonly flightVoices: ActiveProjectileFlightVoice[] = [];
  private chargeVoice: ActiveChargeTensionVoice | null = null;

  // Debounce timestamps for rapid UI hover & footstep foley
  private lastUiHoverMs = -Infinity;
  private lastFootstepMs = -Infinity;

  // Independent channel mix levels (0..1), dynamic-range preset, and spatialization toggle
  private masterVolume = 1.0;
  private sfxVolume = 1.0;
  private musicVolume = 1.0;
  private ambienceVolume = 0.8;
  private uiVolume = 0.85;
  private announcerVolume = 1.0;
  private audioDynamicRange: AudioDynamicRangePreset = "home_theater";
  private spatialAudioEnabled = true;

  private muted = false;
  private disposed = false;
  private musicAutoStarted = false;
  private unlockedByGesture = false;
  private triggeredSfxCount = 0;
  private readonly music: MusicEngine;
  private readonly voiceBank = new SpeciesVoiceBank();
  private readonly announcerPlayers = new Set<AnnouncerAudioPlayer>();

  public constructor() {
    this.music = new MusicEngine(
      () => this.ctx,
      () => this.mixGraph?.musicBus ?? this.mixGraph?.outputBus ?? null,
      () => this.mixGraph?.ambienceBus ?? this.mixGraph?.outputBus ?? null,
    );
  }

  /** Return the active 3-bus StudioMixGraph (or null before WebAudio context init / when headless). */
  public getMixGraph(): StudioMixGraph | null {
    return this.mixGraph;
  }

  /** Return lightweight runtime audio diagnostics for QA verification. */
  public getDiagnostics(): {
    initialized: boolean;
    unlocked: boolean;
    triggeredSfxCount: number;
  } {
    return {
      initialized: this.ctx !== null,
      unlocked: this.unlockedByGesture,
      triggeredSfxCount: this.triggeredSfxCount,
    };
  }

  /** Enable or disable master audio output (both SFX and music) cleanly. */
  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.music.setMasterMuted(muted);
    if (muted) {
      this.stopProjectileFlight();
      this.stopChargeTension();
      for (const player of this.announcerPlayers) {
        player.stop();
      }
    }
    this.applyBusLevels();
  }

  /** Return whether master audio output is currently muted. */
  public isMuted(): boolean {
    return this.muted;
  }

  /** Set global master volume (0..1) across SFX, music, and announcer buses independently of mute toggles. */
  public setMasterVolume(volume: number): void {
    if (this.disposed) return;
    this.masterVolume = clamp(Number.isFinite(volume) ? volume : 1.0, 0, 1);
    this.applyBusLevels();
    this.syncMusicBusVolume();
    this.syncAnnouncerBusVolume();
  }

  /** Return current master volume (0..1). */
  public getMasterVolume(): number {
    return this.masterVolume;
  }

  /** Set SFX & foley bus volume (0..1) independently of mute toggles. */
  public setSfxVolume(volume: number): void {
    if (this.disposed) return;
    this.sfxVolume = clamp(Number.isFinite(volume) ? volume : 1.0, 0, 1);
    this.applyBusLevels();
  }

  /** Return current SFX bus volume (0..1). */
  public getSfxVolume(): number {
    return this.sfxVolume;
  }

  /** Set music & ambience bus volume (0..1) independently of mute toggles. */
  public setMusicVolume(volume: number): void {
    if (this.disposed) return;
    this.musicVolume = clamp(Number.isFinite(volume) ? volume : 1.0, 0, 1);
    this.syncMusicBusVolume();
  }

  /** Return current music bus volume (0..1). */
  public getMusicVolume(): number {
    return this.musicVolume;
  }

  /** Set announcer bus volume (0..1) independently of mute toggles. */
  public setAnnouncerVolume(volume: number): void {
    if (this.disposed) return;
    this.announcerVolume = clamp(Number.isFinite(volume) ? volume : 1.0, 0, 1);
    this.syncAnnouncerBusVolume();
  }

  /** Return current announcer bus volume (0..1). */
  public getAnnouncerVolume(): number {
    return this.announcerVolume;
  }

  /** Set isolated island ambience bus volume (0..1) independently of music mute. */
  public setAmbienceVolume(volume: number): void {
    if (this.disposed) return;
    this.ambienceVolume = clamp(Number.isFinite(volume) ? volume : 0.8, 0, 1);
    this.applyBusLevels();
  }

  /** Return current ambience bus volume (0..1). */
  public getAmbienceVolume(): number {
    return this.ambienceVolume;
  }

  /** Set UI & cockpit foley bus volume (0..1) independently of world SFX. */
  public setUiVolume(volume: number): void {
    if (this.disposed) return;
    this.uiVolume = clamp(Number.isFinite(volume) ? volume : 0.85, 0, 1);
    this.applyBusLevels();
  }

  /** Return current UI & cockpit bus volume (0..1). */
  public getUiVolume(): number {
    return this.uiVolume;
  }

  /** Switch studio dynamic-range mastering preset (`home_theater` | `tv` | `headphones` | `night`). */
  public setDynamicRangePreset(preset: AudioDynamicRangePreset): void {
    if (this.disposed) return;
    this.audioDynamicRange = preset;
    this.mixGraph?.setDynamicRangePreset(preset);
  }

  /** Return active studio dynamic-range mastering preset. */
  public getDynamicRangePreset(): AudioDynamicRangePreset {
    return this.audioDynamicRange;
  }

  /** Enable or disable 3D WebAudio PannerNode spatialization for world-positioned SFX. */
  public setSpatialAudioEnabled(enabled: boolean): void {
    this.spatialAudioEnabled = Boolean(enabled);
  }

  /** Return whether 3D spatial SFX panning is currently enabled. */
  public isSpatialAudioEnabled(): boolean {
    return this.spatialAudioEnabled;
  }

  /**
   * Update the WebAudio AudioListener position, orientation, and optional listener velocity
   * (for accurate listener-relative Doppler pitch shifts) from the active 3D camera.
   */
  public updateListenerTransform(
    pos: Vec3,
    forward: Vec3,
    up: Vec3,
    vel?: Vec3 | null,
  ): void {
    if (this.disposed || !this.ctx || !this.ctx.listener) {
      return;
    }
    if (!isFiniteVec3(pos) || !isFiniteVec3(forward) || !isFiniteVec3(up)) {
      return;
    }

    this.listenerPos = { x: pos.x, y: pos.y, z: pos.z };
    this.listenerVel = vel && isFiniteVec3(vel)
      ? { x: vel.x, y: vel.y, z: vel.z }
      : null;

    const fLen = Math.hypot(forward.x, forward.y, forward.z);
    const fx = fLen > 1e-4 ? forward.x / fLen : 0;
    const fy = fLen > 1e-4 ? forward.y / fLen : 0;
    const fz = fLen > 1e-4 ? forward.z / fLen : -1;

    const uLen = Math.hypot(up.x, up.y, up.z);
    const ux = uLen > 1e-4 ? up.x / uLen : 0;
    const uy = uLen > 1e-4 ? up.y / uLen : 1;
    const uz = uLen > 1e-4 ? up.z / uLen : 0;

    const listener = this.ctx.listener as AudioListener & {
      setPosition?: (x: number, y: number, z: number) => void;
      setOrientation?: (
        fx: number,
        fy: number,
        fz: number,
        ux: number,
        uy: number,
        uz: number,
      ) => void;
    };
    const now = getSafeCurrentTime(this.ctx);

    try {
      if (listener.positionX && listener.positionY && listener.positionZ) {
        setParamImmediate(listener.positionX, pos.x, now);
        setParamImmediate(listener.positionY, pos.y, now);
        setParamImmediate(listener.positionZ, pos.z, now);
      } else if (typeof listener.setPosition === "function") {
        listener.setPosition(pos.x, pos.y, pos.z);
      }

      if (
        listener.forwardX &&
        listener.forwardY &&
        listener.forwardZ &&
        listener.upX &&
        listener.upY &&
        listener.upZ
      ) {
        setParamImmediate(listener.forwardX, fx, now);
        setParamImmediate(listener.forwardY, fy, now);
        setParamImmediate(listener.forwardZ, fz, now);
        setParamImmediate(listener.upX, ux, now);
        setParamImmediate(listener.upY, uy, now);
        setParamImmediate(listener.upZ, uz, now);
      } else if (typeof listener.setOrientation === "function") {
        listener.setOrientation(fx, fy, fz, ux, uy, uz);
      }
    } catch {
      // Safe fallback in restricted/mocked AudioListener environments
    }
  }

  /**
   * Modulate the subterranean cavity echo send on `worldBus` and cave ambience depth
   * (0 = open sky, 1 = deep inside carved tunnel/crater).
   * Lazily initializes the worldBus feedback delay send on first underground exposure.
   */
  public setListenerSubterranean(enclosed: number): void {
    if (this.disposed) return;
    const safeEnclosed = clamp(Number.isFinite(enclosed) ? enclosed : 0, 0, 1);
    this.subterraneanEnclosed = safeEnclosed;

    this.mixGraph?.setCavernWet(safeEnclosed);
    this.music.setContext({ subterraneanEnclosed: safeEnclosed });
  }

  /** Return current subterranean enclosure level (0..1). */
  public getListenerSubterranean(): number {
    return this.subterraneanEnclosed;
  }

  /** Suspend or resume AudioContext & music scheduler when browser tab visibility changes. */
  public setBackgroundSuspended(suspended: boolean): void {
    if (this.disposed) return;
    if (suspended) {
      this.music.stop();
      if (
        this.ctx &&
        this.ctx.state === "running" &&
        typeof this.ctx.suspend === "function"
      ) {
        void this.ctx.suspend().catch(() => undefined);
      }
      return;
    }
    if (
      this.ctx &&
      this.ctx.state === "suspended" &&
      typeof this.ctx.resume === "function"
    ) {
      void this.ctx.resume().catch(() => undefined);
    }
    if (this.musicAutoStarted && !this.music.isMusicMuted()) {
      this.music.start();
    }
  }

  /** Toggle master mute state and return the new muted value. */
  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  /**
   * Lazily unlock the shared AudioContext and start the adaptive music & ambience engine.
   * Resolves to `true` once the AudioContext is actually running (or `false` if still suspended
   * so the caller can keep gesture unlock listeners armed).
   */
  public async unlockAndStartMusic(): Promise<boolean> {
    if (this.disposed) {
      return false;
    }
    this.unlockedByGesture = true;
    const ctx = this.ensureContext();
    if (!ctx) {
      return false;
    }
    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      try {
        await ctx.resume();
      } catch {
        // Autoplay policy still blocking resume on this event type
      }
    }
    const isRunning = ctx.state !== "suspended";
    if (isRunning && !this.disposed) {
      this.musicAutoStarted = true;
      this.music.start();
    }
    return isRunning;
  }

  /** Switch adaptive background music mood. */
  public setMusicMood(mood: MusicMood): void {
    this.music.setMood(mood);
  }

  /** Return current adaptive background music mood. */
  public getMusicMood(): MusicMood {
    return this.music.getMood();
  }

  /** Push live gameplay telemetry to the adaptive music & ambience engine. */
  public setMusicContext(context: Partial<MusicGameplayContext>): void {
    this.music.setContext(context);
  }

  /** Switch the adaptive music engine's active biome harmonic palette. */
  public setMusicTheme(theme: ThemeId): void {
    this.music.setTheme(theme);
  }

  /** Mute or unmute background music independently of SFX mute. */
  public setMusicMuted(muted: boolean): void {
    this.music.setMusicMuted(muted);
    if (!muted && !this.disposed && (this.ctx !== null || this.musicAutoStarted)) {
      if (!this.ensureContext()) {
        return;
      }
      this.music.start();
    }
  }

  /** Return whether background music is muted. */
  public isMusicMuted(): boolean {
    return this.music.isMusicMuted();
  }

  /** Toggle background music mute independently of SFX mute and return the new state. */
  public toggleMusicMute(): boolean {
    const nextMuted = !this.music.isMusicMuted();
    this.setMusicMuted(nextMuted);
    return nextMuted;
  }

  /**
   * Trigger a studio sidechain duck on `musicBus` in decibels (e.g. `-4.5` to `-6.0 dB`
   * for heavy impacts/Overdrives, `-4.0 dB` for announcer callouts).
   */
  public triggerSidechainDuck(
    depthDb: number,
    holdSec = 0.24,
    releaseSec = 0.42,
    source = "default",
  ): void {
    if (this.disposed) {
      return;
    }
    this.mixGraph?.triggerDuck(depthDb, holdSec, releaseSec, source);
  }

  /** Briefly duck background music & ambience volume so impacts/announcer punch cleanly through the mix. */
  public duckMusic(depth = 0.32, durationSec = 0.55, source = "default"): void {
    if (this.disposed) {
      return;
    }
    if (this.mixGraph) {
      const safeDepth = safeClamp(depth, 0.05, 0.85, 0.32);
      const safeDuration = safeClamp(durationSec, 0.08, 6.0, 0.55);
      // Announcer speech hooks (duration >= 1.5s or source="announcer") map cleanly to -4.0 dB
      const isAnnouncerCall =
        source === "announcer" ||
        (source === "default" && safeDuration >= 1.5 && Math.abs(safeDepth - 0.32) < 0.06);
      const depthDb = isAnnouncerCall
        ? SIDECHAIN_DUCK_PRESETS.announcer.depthDb
        : linearGainToDb(1 - safeDepth);
      const holdSec = Math.max(0.05, safeDuration * 0.65);
      const releaseSec = Math.max(0.14, safeDuration * 0.35);
      this.mixGraph.triggerDuck(
        depthDb,
        holdSec,
        releaseSec,
        isAnnouncerCall ? "announcer" : source,
      );
      return;
    }
    this.music.duck(depth, durationSec, source);
  }

  /** Play a short procedural musical stinger for major match events. */
  public playStinger(kind: MusicStingerKind, apexBonus?: boolean): void {
    if (this.disposed || this.muted) {
      return;
    }
    if (!this.ensureContext()) {
      return;
    }
    this.music.playStinger(kind, apexBonus);
  }

  /**
   * Create a WebAudio-backed announcer clip player routed through the shared
   * unlocked AudioContext and safety limiter bus so clips play reliably inside
   * requestAnimationFrame and WebSocket callbacks without HTMLAudioElement NotAllowedError.
   */
  public createAnnouncerAudioPlayer(): AnnouncerAudioPlayer {
    const MAX_DECODED_BUFFERS = 24;
    const decodedBuffers = new Map<string, AudioBuffer>();
    const rawBuffers = new Map<string, ArrayBuffer>();
    const inflightRawFetches = new Map<string, Promise<ArrayBuffer>>();
    const inflightLoads = new Map<string, Promise<AudioBuffer>>();
    const abortController =
      typeof AbortController === "function" ? new AbortController() : null;
    let activeSource: AudioBufferSourceNode | null = null;
    let activeGain: GainNode | null = null;
    let activeEqNodes: AudioNode[] = [];
    let playerVolume = clamp(this.masterVolume * this.announcerVolume, 0, 1);
    let playSeq = 0;
    let loadingPlaySeq: number | null = null;
    let playerDisposed = false;

    const getCachedDecoded = (url: string): AudioBuffer | undefined => {
      const cached = decodedBuffers.get(url);
      if (cached) {
        // Refresh LRU recency on hit
        decodedBuffers.delete(url);
        decodedBuffers.set(url, cached);
      }
      return cached;
    };

    const putCachedDecoded = (url: string, buffer: AudioBuffer): void => {
      if (decodedBuffers.has(url)) {
        decodedBuffers.delete(url);
      }
      decodedBuffers.set(url, buffer);
      while (decodedBuffers.size > MAX_DECODED_BUFFERS) {
        const oldestKey = decodedBuffers.keys().next().value;
        if (oldestKey === undefined) {
          break;
        }
        decodedBuffers.delete(oldestKey);
      }
    };

    const fetchWithSignal = (url: string): Promise<Response> =>
      abortController ? fetch(url, { signal: abortController.signal }) : fetch(url);

    const fetchRawBuffer = (url: string): Promise<ArrayBuffer> => {
      const cachedRaw = rawBuffers.get(url);
      if (cachedRaw) {
        return Promise.resolve(cachedRaw);
      }
      const existingRaw = inflightRawFetches.get(url);
      if (existingRaw) {
        return existingRaw;
      }
      const rawPromise = (async (): Promise<ArrayBuffer> => {
        try {
          const res = await fetchWithSignal(url);
          if (!res.ok) {
            throw new Error(`Announcer clip HTTP ${res.status}`);
          }
          const arrayBuffer = await res.arrayBuffer();
          if (!this.disposed && !playerDisposed) {
            rawBuffers.set(url, arrayBuffer);
          }
          return arrayBuffer;
        } finally {
          inflightRawFetches.delete(url);
        }
      })();
      inflightRawFetches.set(url, rawPromise);
      return rawPromise;
    };

    const loadBuffer = (ctx: AudioContext, url: string): Promise<AudioBuffer> => {
      const cached = getCachedDecoded(url);
      if (cached) {
        return Promise.resolve(cached);
      }
      const existing = inflightLoads.get(url);
      if (existing) {
        return existing;
      }
      const loadPromise = (async (): Promise<AudioBuffer> => {
        try {
          let arrayBuffer: ArrayBuffer;
          const cachedRaw = rawBuffers.get(url);
          const pendingRaw = inflightRawFetches.get(url);
          if (cachedRaw) {
            rawBuffers.delete(url);
            arrayBuffer = cachedRaw;
          } else if (pendingRaw) {
            const raw = await pendingRaw;
            rawBuffers.delete(url);
            arrayBuffer = raw;
          } else {
            const res = await fetchWithSignal(url);
            if (!res.ok) {
              throw new Error(`Announcer clip HTTP ${res.status}`);
            }
            arrayBuffer = await res.arrayBuffer();
          }
          const decoded = await ctx.decodeAudioData(arrayBuffer);
          if (!this.disposed && !playerDisposed) {
            putCachedDecoded(url, decoded);
          }
          return decoded;
        } finally {
          inflightLoads.delete(url);
        }
      })();
      inflightLoads.set(url, loadPromise);
      return loadPromise;
    };

    const disconnectNodes = (nodes: readonly AudioNode[]): void => {
      for (const n of nodes) {
        try {
          n.disconnect();
        } catch {
          // Safe cleanup in restricted environments
        }
      }
    };

    const stop = (): void => {
      playSeq += 1;
      loadingPlaySeq = null;
      const src = activeSource;
      const gain = activeGain;
      const eqNodes = activeEqNodes;
      activeSource = null;
      activeGain = null;
      activeEqNodes = [];
      if (src) {
        src.onended = null;
        try {
          src.stop();
        } catch {
          // Safe cleanup if source already ended
        }
        try {
          src.disconnect();
        } catch {
          // Safe cleanup in restricted environments
        }
      }
      disconnectNodes(eqNodes);
      if (gain) {
        try {
          gain.disconnect();
        } catch {
          // Safe cleanup in restricted environments
        }
      }
    };

    const startDecodedBuffer = (
      ctx: AudioContext,
      buffer: AudioBuffer,
      seq: number,
      onFallback?: () => void,
      onStarted?: (actualDurationSec: number) => void,
    ): void => {
      const bus = this.mixGraph?.announcerBus ?? this.mixGraph?.outputBus ?? null;
      if (!bus || this.disposed || playerDisposed || this.muted || seq !== playSeq) {
        return;
      }
      // Never start a clip while AudioContext is suspended — otherwise the queued source
      // stays stuck as `activeSource` forever and later bursts out stale once unlocked.
      if (ctx.state === "suspended") {
        return;
      }
      try {
        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        source.buffer = buffer;
        gain.gain.value = 0.96 * playerVolume;

        // Broadcast booth vocal EQ (85 Hz HPF + 3.2 kHz presence shelf) when supported
        const eqNodes: AudioNode[] = [];
        const optionalCtx = ctx as Partial<AudioContext>;
        if (typeof optionalCtx.createBiquadFilter === "function") {
          try {
            const hp = optionalCtx.createBiquadFilter();
            hp.type = "highpass";
            setParamValue(hp.frequency, 85);
            setParamValue(hp.Q, 0.7);

            const presence = optionalCtx.createBiquadFilter();
            presence.type = "peaking";
            setParamValue(presence.frequency, 3200);
            setParamValue(presence.Q, 1.1);
            if ("gain" in presence && presence.gain) {
              setParamValue(presence.gain, 2.4);
            }

            source.connect(hp);
            hp.connect(presence);
            presence.connect(gain);
            gain.connect(bus);
            eqNodes.push(hp, presence);
          } catch {
            disconnectNodes(eqNodes);
            eqNodes.length = 0;
            source.connect(gain);
            gain.connect(bus);
          }
        } else {
          source.connect(gain);
          gain.connect(bus);
        }

        activeSource = source;
        activeGain = gain;
        activeEqNodes = eqNodes;
        source.onended = () => {
          if (activeSource === source) {
            activeSource = null;
          }
          if (activeGain === gain) {
            activeGain = null;
          }
          if (activeEqNodes === eqNodes) {
            activeEqNodes = [];
          }
          try {
            source.disconnect();
          } catch {
            // Safe cleanup in restricted environments
          }
          disconnectNodes(eqNodes);
          try {
            gain.disconnect();
          } catch {
            // Safe cleanup in restricted environments
          }
        };
        source.start(0);
        const actualDurSec =
          Number.isFinite(buffer.duration) && buffer.duration > 0
            ? buffer.duration
            : 2.5;
        // Sidechain duck music -4.0 dB under announcer callouts with smooth release
        this.mixGraph?.triggerDuck(
          SIDECHAIN_DUCK_PRESETS.announcer.depthDb,
          clamp(actualDurSec, 0.35, 6.0),
          SIDECHAIN_DUCK_PRESETS.announcer.releaseSec,
          "announcer",
        );
        onStarted?.(actualDurSec);
      } catch {
        activeSource = null;
        activeGain = null;
        activeEqNodes = [];
        if (seq === playSeq && !this.disposed && !playerDisposed && !this.muted) {
          onFallback?.();
        }
      }
    };

    const player: AnnouncerAudioPlayer = {
      play: (
        url: string,
        onFallback?: () => void,
        onStarted?: (actualDurationSec: number) => void,
      ): void => {
        stop();
        if (this.disposed || playerDisposed || this.muted) {
          return;
        }
        const ctx = this.ensureContext();
        if (
          !ctx ||
          !this.mixGraph?.outputBus ||
          typeof ctx.decodeAudioData !== "function" ||
          typeof fetch !== "function"
        ) {
          onFallback?.();
          return;
        }
        if (ctx.state === "suspended") {
          return;
        }

        const seq = ++playSeq;
        const cached = getCachedDecoded(url);
        if (cached) {
          startDecodedBuffer(ctx, cached, seq, onFallback, onStarted);
          return;
        }

        loadingPlaySeq = seq;
        void loadBuffer(ctx, url).then(
          (buffer) => {
            if (loadingPlaySeq === seq) {
              loadingPlaySeq = null;
            }
            if (seq !== playSeq || this.disposed || playerDisposed || this.muted) {
              return;
            }
            startDecodedBuffer(ctx, buffer, seq, onFallback, onStarted);
          },
          () => {
            if (loadingPlaySeq === seq) {
              loadingPlaySeq = null;
            }
            if (seq === playSeq && !this.disposed && !playerDisposed && !this.muted) {
              onFallback?.();
            }
          },
        );
      },
      stop,
      setVolume: (volume: number): void => {
        playerVolume = clamp(Number.isFinite(volume) ? volume : 1.0, 0, 1);
        if (activeGain && this.ctx) {
          setParamSmooth(
            activeGain.gain,
            this.muted ? 0 : 0.96 * playerVolume,
            getSafeCurrentTime(this.ctx),
            0.02,
          );
        } else if (activeGain) {
          setParamValue(activeGain.gain, this.muted ? 0 : 0.96 * playerVolume);
        }
      },
      preload: (urls: readonly string[]): void => {
        if (this.disposed || playerDisposed || typeof fetch !== "function") {
          return;
        }
        if (!this.canCreateAudioContext()) {
          for (const url of urls) {
            if (!decodedBuffers.has(url)) {
              void fetchRawBuffer(url).catch(() => undefined);
            }
          }
          return;
        }
        const ctx = this.ensureContext();
        if (!ctx || typeof ctx.decodeAudioData !== "function") {
          return;
        }
        for (const url of urls) {
          void loadBuffer(ctx, url).catch(() => undefined);
        }
      },
      dispose: (): void => {
        playerDisposed = true;
        try {
          abortController?.abort();
        } catch {
          // Ignore abort errors on cleanup
        }
        stop();
        decodedBuffers.clear();
        rawBuffers.clear();
        inflightRawFetches.clear();
        inflightLoads.clear();
        this.announcerPlayers.delete(player);
      },
      isPlaying: (): boolean => loadingPlaySeq !== null || activeSource !== null,
    };

    if (!this.disposed) {
      this.announcerPlayers.add(player);
    } else {
      playerDisposed = true;
    }

    return player;
  }

  /** Rising tactile ratchet/bowstring charge tick while holding shot power (routed to crisp uiBus). */
  public playChargeTick(power: number): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;

    const p = clamp(Number.isFinite(power) ? power : 0.5, 0, 1);
    const now = getSafeCurrentTime(ctx);
    const seq = this.sfxVariationSeq++;
    const jitter = 1 + deterministicJitter(0x43484754, seq, 0.025);

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = "triangle";
    const baseFreq = (210 + p * 460) * jitter;
    setParamImmediate(osc.frequency, baseFreq, now);
    expRamp(osc.frequency, baseFreq * 1.1, now + 0.048);

    filter.type = "bandpass";
    setParamValue(filter.Q, 1.8);
    setParamImmediate(filter.frequency, clamp(baseFreq * 1.9, 320, 2600), now);

    setParamImmediate(gain.gain, MIN_EXP_GAIN, now);
    linearRamp(gain.gain, 0.095 + p * 0.075, now + 0.008);
    expRamp(gain.gain, MIN_EXP_GAIN, now + 0.052);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ui);
    osc.onended = () => {
      for (const n of [osc, filter, gain]) {
        try {
          n.disconnect();
        } catch {
          // Safe cleanup in restricted environments
        }
      }
    };
    osc.start(now);
    osc.stop(now + 0.058);

    // Subtle organic wood/cord tension micro-click
    this.playFilteredNoise(
      ctx,
      ui,
      "bandpass",
      1500 + p * 1200,
      900 + p * 700,
      0.024,
      0.055 + p * 0.04,
      2.6,
      now,
    );
  }

  /**
   * Continuous elastic bowstring/slingshot tension layer for hold-to-stretch aiming (routed to crisp uiBus).
   * Smoothly sweeps pitch & tension filter with `power` (0..1), fires crisp tactile
   * quartile detents at 25/50/75/95%, and releases cleanly when `active` becomes false.
   */
  public updateChargeTension(power: number, active: boolean): void {
    if (!active || this.disposed || this.muted) {
      this.stopChargeTension();
      return;
    }
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = getSafeCurrentTime(ctx);
    const p = clamp(Number.isFinite(power) ? power : 0, 0, 1);

    if (!this.chargeVoice) {
      try {
        const osc = ctx.createOscillator();
        osc.type = "triangle";
        setParamImmediate(osc.frequency, 150 + p * 270, now);

        const filter = ctx.createBiquadFilter();
        filter.type = "bandpass";
        setParamValue(filter.Q, 1.6);
        setParamImmediate(filter.frequency, 420 + p * 1650, now);

        const gain = ctx.createGain();
        setParamImmediate(gain.gain, MIN_EXP_GAIN, now);
        setParamSmooth(gain.gain, 0.055 + p * 0.075, now, 0.04);

        const nodes: AudioNode[] = [osc, filter, gain];
        osc.connect(filter);

        let noiseSrc: AudioBufferSourceNode | null = null;
        const noiseBuf = this.getNoiseBuffer(ctx);
        if (noiseBuf) {
          noiseSrc = ctx.createBufferSource();
          noiseSrc.buffer = noiseBuf;
          noiseSrc.loop = true;
          const noiseGain = ctx.createGain();
          setParamValue(noiseGain.gain, 0.28);
          noiseSrc.connect(noiseGain);
          noiseGain.connect(filter);
          nodes.push(noiseSrc, noiseGain);
          noiseSrc.start(now, (this.noiseOffsetSec = (this.noiseOffsetSec + 0.19) % 2.0));
        }

        filter.connect(gain);
        gain.connect(ui);
        osc.start(now);

        this.chargeVoice = {
          osc,
          noiseSrc,
          filter,
          gain,
          nodes,
          lastQuartile: Math.floor(p * 4),
        };
      } catch {
        this.chargeVoice = null;
        return;
      }
    }

    const voice = this.chargeVoice;
    setParamSmooth(voice.osc.frequency, 150 + p * 270, now, 0.035);
    setParamSmooth(voice.filter.frequency, 420 + p * 1780, now, 0.04);
    setParamSmooth(voice.gain.gain, 0.055 + p * 0.085, now, 0.04);

    // Subtle tactile mechanical detent when crossing 25%, 50%, 75%, or 95% power
    const quartile = p >= 0.95 ? 4 : Math.floor(p * 4);
    if (quartile !== voice.lastQuartile) {
      voice.lastQuartile = quartile;
      const detentHz = 620 + quartile * 145;
      this.playTone(ctx, ui, "sine", detentHz, detentHz * 1.06, 0.032, 0.065, now);
    }
  }

  /** Crisp mechanical/bowstring turnaround click when hold-to-stretch bounces at max or min power (routed to uiBus). */
  public playChargePeakTick(isHighPeak = true): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = getSafeCurrentTime(ctx);

    if (isHighPeak) {
      this.playFilteredNoise(ctx, ui, "bandpass", 3100, 1650, 0.03, 0.12, 2.6, now);
      this.playTone(ctx, ui, "triangle", 980, 1240, 0.06, 0.13, now);
      this.playTone(ctx, ui, "sine", 1480, 1520, 0.075, 0.085, now + 0.01);
      return;
    }

    this.playFilteredNoise(ctx, ui, "bandpass", 1500, 780, 0.028, 0.09, 2.2, now);
    this.playTone(ctx, ui, "triangle", 460, 340, 0.045, 0.1, now);
  }

  /**
   * Start a continuous 3D HRTF-spatialized aerodynamic flight audio voice (up to 4 concurrent
   * pooled voices, stealing the oldest cleanly on overflow) with distance air-absorption EQ
   * and velocity-relative Doppler pitch modulation.
   */
  public startProjectileFlight(
    gadgetId: string,
    origin?: Vec3,
    voiceId = "default",
  ): void {
    const idKey = voiceId || "default";
    if (idKey === "default") {
      this.stopProjectileFlight();
    } else {
      const existingIdx = this.flightVoices.findIndex((v) => v.voiceId === idKey);
      if (existingIdx >= 0) {
        this.disposeFlightVoiceAt(existingIdx);
      } else if (this.flightVoices.length >= MAX_PROJECTILE_FLIGHT_VOICES) {
        this.disposeFlightVoiceAt(0);
      }
    }
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, world } = ready;
    const now = getSafeCurrentTime(ctx);

    try {
      const isFirefly = gadgetId === "seeker_firefly";
      const isNapalm = gadgetId === "napalm_bomb";
      const isMeteor = gadgetId === "meteor_swarm";
      const isSingularity = gadgetId === "singularity_rift";
      const isNuke = gadgetId === "acorn_nuke" || gadgetId === "tactical_nuke";
      const isDrill = gadgetId === "burrow_bore";
      const isScatter = gadgetId === "spore_burst";

      const baseHz = isNuke
        ? 640
        : isFirefly
          ? 520
          : isSingularity
            ? 145
            : isDrill
              ? 240
              : isMeteor
                ? 360
                : isScatter
                  ? 480
                  : 560;
      const baseFilterHz = isNapalm
        ? 1400
        : isMeteor
          ? 980
          : isNuke
            ? 1100
            : isFirefly
              ? 1900
              : 1250;

      const osc = ctx.createOscillator();
      osc.type = isSingularity || isDrill ? "sawtooth" : isNuke ? "triangle" : "sine";
      setParamImmediate(osc.frequency, baseHz, now);

      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      setParamValue(filter.Q, isFirefly || isNuke ? 2.4 : isSingularity ? 3.2 : 1.5);
      setParamImmediate(filter.frequency, baseFilterHz, now);

      const gain = ctx.createGain();
      setParamImmediate(gain.gain, MIN_EXP_GAIN, now);
      setParamSmooth(gain.gain, isNuke ? 0.2 : isNapalm || isMeteor ? 0.17 : 0.12, now, 0.055);

      const nodes: AudioNode[] = [osc, filter, gain];
      const oscMix = ctx.createGain();
      setParamValue(oscMix.gain, isNapalm ? 0.2 : isNuke || isFirefly ? 0.65 : 0.42);
      osc.connect(oscMix);
      oscMix.connect(filter);
      nodes.push(oscMix);

      let subOsc: OscillatorNode | null = null;
      if (isNuke || isSingularity || isMeteor) {
        subOsc = ctx.createOscillator();
        subOsc.type = "sine";
        setParamImmediate(subOsc.frequency, isNuke ? 72 : isSingularity ? 68 : 95, now);
        const subMix = ctx.createGain();
        setParamValue(subMix.gain, 0.45);
        subOsc.connect(subMix);
        subMix.connect(gain);
        subOsc.start(now);
        nodes.push(subOsc, subMix);
      }

      let lfo: OscillatorNode | null = null;
      let lfoGain: GainNode | null = null;
      if (isFirefly || isSingularity || isScatter || isNuke) {
        lfo = ctx.createOscillator();
        lfo.type = "sine";
        setParamImmediate(
          lfo.frequency,
          isFirefly ? 14 : isScatter ? 11 : isSingularity ? 6.5 : 4.2,
          now,
        );
        lfoGain = ctx.createGain();
        setParamValue(
          lfoGain.gain,
          isFirefly ? 34 : isScatter ? 22 : isSingularity ? 18 : 28,
        );
        lfo.connect(lfoGain);
        lfoGain.connect(osc.frequency);
        lfo.start(now);
        nodes.push(lfo, lfoGain);
      }

      let noiseSrc: AudioBufferSourceNode | null = null;
      const noiseBuf = this.getNoiseBuffer(ctx);
      if (noiseBuf) {
        noiseSrc = ctx.createBufferSource();
        noiseSrc.buffer = noiseBuf;
        noiseSrc.loop = true;
        const noiseMix = ctx.createGain();
        setParamValue(noiseMix.gain, isNapalm || isMeteor ? 0.85 : 0.55);
        noiseSrc.connect(noiseMix);
        noiseMix.connect(filter);
        noiseSrc.start(now, (this.noiseOffsetSec = (this.noiseOffsetSec + 0.27) % 2.0));
        nodes.push(noiseSrc, noiseMix);
      }

      filter.connect(gain);

      const spatial = this.mixGraph?.createSpatialVoiceBus(origin, this.listenerPos, {
        spatialEnabled: this.spatialAudioEnabled,
      });
      if (spatial) {
        gain.connect(spatial.input);
        nodes.push(...spatial.nodes);
      } else {
        gain.connect(world);
      }

      const initialDist =
        isFiniteVec3(origin) && this.listenerPos
          ? Math.hypot(
              origin.x - this.listenerPos.x,
              origin.y - this.listenerPos.y,
              origin.z - this.listenerPos.z,
            )
          : null;

      osc.start(now);

      this.flightVoices.push({
        voiceId: idKey,
        gadgetId,
        osc,
        subOsc,
        lfo,
        lfoGain,
        noiseSrc,
        filter,
        gain,
        panner: spatial?.panner ?? null,
        airFilter: spatial?.airFilter ?? null,
        nodes,
        baseHz,
        baseFilterHz,
        prevDist: initialDist,
        whizbyTriggered: false,
      });
    } catch {
      // Keep pool clean on mock/device error
    }
  }

  /** Return active concurrent projectile flight voice count (0..4). */
  public getActiveFlightVoiceCount(): number {
    return this.flightVoices.length;
  }

  /**
   * Update active projectile flight 3D position, velocity-relative Doppler pitch sweep,
   * distance air-absorption low-pass EQ, and proximity whiz-by peak near the camera.
   */
  public updateProjectileFlight(
    pos: Vec3,
    vel: Vec3,
    voiceId = "default",
  ): void {
    const voice =
      this.flightVoices.find((v) => v.voiceId === voiceId) ??
      (voiceId === "default" ? this.flightVoices[0] : undefined);
    if (!voice || !this.ctx || this.disposed || this.muted) {
      return;
    }
    const now = getSafeCurrentTime(this.ctx);

    if (voice.panner && isFiniteVec3(pos)) {
      applyPannerPosition(voice.panner, pos, now);
    }

    let dopplerRatio = 1.0;
    let proximityBoost = 0;

    if (isFiniteVec3(pos) && this.listenerPos) {
      const dist = Math.hypot(
        pos.x - this.listenerPos.x,
        pos.y - this.listenerPos.y,
        pos.z - this.listenerPos.z,
      );
      if (voice.airFilter) {
        setParamSmooth(voice.airFilter.frequency, computeAirAbsorptionHz(dist), now, 0.05);
      }
      if (isFiniteVec3(vel)) {
        dopplerRatio = computeDopplerPitchRatio(
          pos,
          vel,
          this.listenerPos,
          this.listenerVel,
        );
        const speed = Math.hypot(vel.x, vel.y, vel.z);
        if (dist < 22) {
          proximityBoost = clamp((22 - dist) / 22, 0, 1) * clamp(speed / 24, 0.2, 1.2);
        }
        // Trigger a dramatic stereo air-whoosh whiz-by peak when a fast shell passes near the camera
        const passedClosest =
          voice.prevDist !== null && voice.prevDist <= 18 && dist > voice.prevDist + 0.05;
        if (
          !voice.whizbyTriggered &&
          speed >= 10 &&
          (dist <= 12 || passedClosest)
        ) {
          voice.whizbyTriggered = true;
          this.playProjectileWhizby(pos, vel, voice.gadgetId);
        }
      }
      voice.prevDist = dist;
    }

    if (isFiniteVec3(vel)) {
      const speed = Math.hypot(vel.x, vel.y, vel.z);
      const speedNorm = clamp(speed / 28, 0.15, 1.6);
      const diveFactor = clamp(-vel.y / 22, -0.45, 0.65);
      const basePitchMult =
        voice.gadgetId === "acorn_nuke" || voice.gadgetId === "tactical_nuke"
          ? clamp(1.12 - diveFactor * 0.48, 0.52, 1.35)
          : clamp(0.88 + speedNorm * 0.22 - diveFactor * 0.24, 0.58, 1.45);
      const nextHz = clamp(voice.baseHz * basePitchMult * dopplerRatio, 65, 2800);
      const nextFilterHz = clamp(
        voice.baseFilterHz * (0.72 + speedNorm * 0.55 + proximityBoost * 0.45) * dopplerRatio,
        260,
        5200,
      );
      const targetGain = clamp(
        (voice.gadgetId === "acorn_nuke" ? 0.16 : voice.gadgetId === "tactical_nuke" ? 0.13 : 0.085) *
          (0.65 + speedNorm * 0.55 + proximityBoost * 0.55),
        0.04,
        0.3,
      );

      setParamSmooth(voice.osc.frequency, nextHz, now, 0.045);
      setParamSmooth(voice.filter.frequency, nextFilterHz, now, 0.05);
      setParamSmooth(voice.gain.gain, targetGain, now, 0.05);
    }
  }

  /**
   * Velocity-relative Doppler projectile whiz-by + stereo air-whoosh peak when a shell
   * streaks past the listener/camera. Routes through 3D HRTF + distance air-absorption on `worldBus`.
   */
  public playProjectileWhizby(
    position: Vec3,
    velocity: Vec3,
    gadgetId?: string,
  ): void {
    const ready = this.ensureReady();
    if (!ready) return;
    if (!isFiniteVec3(position) || !isFiniteVec3(velocity)) {
      return;
    }
    const { ctx } = ready;
    const now = getSafeCurrentTime(ctx);
    const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
    if (speed < 1e-3) {
      return;
    }

    const speedNorm = clamp(speed / 28, 0.25, 1.8);
    const durSec = clamp(0.36 / Math.pow(speedNorm, 0.45), 0.18, 0.44);

    // Derive velocity-relative approach -> recede Doppler pitch sweep
    let startRatio: number;
    let endRatio: number;
    if (this.listenerPos) {
      const approachPos: Vec3 = {
        x: position.x - velocity.x * 0.08,
        y: position.y - velocity.y * 0.08,
        z: position.z - velocity.z * 0.08,
      };
      const recedePos: Vec3 = {
        x: position.x + velocity.x * 0.18,
        y: position.y + velocity.y * 0.18,
        z: position.z + velocity.z * 0.18,
      };
      const dopplerApproach = computeDopplerPitchRatio(
        approachPos,
        velocity,
        this.listenerPos,
        this.listenerVel,
      );
      const dopplerRecede = computeDopplerPitchRatio(
        recedePos,
        velocity,
        this.listenerPos,
        this.listenerVel,
      );
      startRatio = clamp(Math.max(dopplerApproach, dopplerRecede * 1.18, 1.06), 1.04, 1.56);
      endRatio = clamp(Math.min(dopplerRecede, startRatio * 0.66), 0.52, 0.96);
    } else {
      startRatio = clamp(1.08 + speedNorm * 0.24, 1.06, 1.52);
      endRatio = clamp(0.8 - speedNorm * 0.14, 0.54, 0.82);
    }

    // Create 3D HRTF spatial output and sweep panner across the shell's trajectory for binaural flyby
    const spatial = this.mixGraph?.createSpatialVoiceBus(position, this.listenerPos, {
      spatialEnabled: this.spatialAudioEnabled,
    });
    const output = spatial ? spatial.input : ready.world;
    if (spatial && spatial.nodes.length > 0) {
      if (spatial.panner) {
        const startPos: Vec3 = {
          x: position.x - velocity.x * 0.06,
          y: position.y - velocity.y * 0.06,
          z: position.z - velocity.z * 0.06,
        };
        const endPos: Vec3 = {
          x: position.x + velocity.x * 0.18,
          y: position.y + velocity.y * 0.18,
          z: position.z + velocity.z * 0.18,
        };
        applyPannerPosition(spatial.panner, startPos, now);
        if (
          spatial.panner.positionX &&
          spatial.panner.positionY &&
          spatial.panner.positionZ
        ) {
          linearRamp(spatial.panner.positionX, endPos.x, now + durSec);
          linearRamp(spatial.panner.positionY, endPos.y, now + durSec);
          linearRamp(spatial.panner.positionZ, endPos.z, now + durSec);
        }
      }
      this.scheduleSpatialCleanup(spatial.nodes, durSec + 0.3);
    }

    const isNuke = gadgetId === "acorn_nuke";
    const isFirefly = gadgetId === "seeker_firefly";
    const isMeteor = gadgetId === "meteor_swarm";
    const isSingularity = gadgetId === "singularity_rift";

    const coreBaseHz = isNuke
      ? 520
      : isFirefly
        ? 840
        : isSingularity
          ? 240
          : isMeteor
            ? 390
            : 640;

    // 1. Velocity-relative Doppler whistle core sweeping high -> low with center-pass amplitude swell
    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = isSingularity ? "sawtooth" : isNuke ? "triangle" : "sine";
    setParamImmediate(osc.frequency, clamp(coreBaseHz * startRatio, 80, 3200), now);
    expRamp(osc.frequency, clamp(coreBaseHz * endRatio, 60, 2400), now + durSec);

    const peakOscGain = clamp((isNuke ? 0.2 : 0.13) * speedNorm, 0.05, 0.26);
    setParamImmediate(oscGain.gain, MIN_EXP_GAIN, now);
    linearRamp(oscGain.gain, peakOscGain, now + durSec * 0.36);
    expRamp(oscGain.gain, MIN_EXP_GAIN, now + durSec);

    osc.connect(oscGain);
    oscGain.connect(output);
    osc.onended = () => {
      try {
        osc.disconnect();
        oscGain.disconnect();
      } catch {
        // Safe cleanup in restricted environments
      }
    };
    osc.start(now);
    osc.stop(now + durSec + 0.02);

    // 2. Stereo air-whoosh resonant bandpass sweep peaking right as shell passes listener
    const whooshStartHz = clamp((1950 + speedNorm * 950) * startRatio, 800, 5600);
    const whooshEndHz = clamp((420 + speedNorm * 140) * endRatio, 180, 1400);
    this.playFilteredNoise(
      ctx,
      output,
      "bandpass",
      whooshStartHz,
      whooshEndHz,
      durSec,
      clamp(0.24 * speedNorm, 0.09, 0.34),
      1.65,
      now,
    );

    // 3. Crisp supersonic boundary-layer air tear burst at closest-pass peak
    this.playFilteredNoise(
      ctx,
      output,
      "highpass",
      clamp(3200 * startRatio, 1400, 6200),
      clamp(1150 * endRatio, 450, 2400),
      durSec * 0.65,
      clamp(0.14 * speedNorm, 0.05, 0.22),
      1.1,
      now + durSec * 0.14,
    );
  }

  /** Smoothly stop and clean up one pooled projectile flight voice (or all when omitted). */
  public stopProjectileFlight(voiceId?: string): void {
    if (voiceId !== undefined) {
      const idx = this.flightVoices.findIndex((v) => v.voiceId === voiceId);
      if (idx >= 0) {
        this.disposeFlightVoiceAt(idx);
      }
      return;
    }
    while (this.flightVoices.length > 0) {
      this.disposeFlightVoiceAt(this.flightVoices.length - 1);
    }
  }

  private disposeFlightVoiceAt(index: number): void {
    const [voice] = this.flightVoices.splice(index, 1);
    if (!voice) return;
    const now = this.ctx ? getSafeCurrentTime(this.ctx) : 0;
    const stopAt = now + 0.045;

    setParamSmooth(voice.gain.gain, MIN_EXP_GAIN, now, 0.014);
    const cleanup = (): void => {
      for (const node of voice.nodes) {
        try {
          node.disconnect();
        } catch {
          // Safe cleanup in restricted environments
        }
      }
    };
    voice.osc.onended = cleanup;

    for (const src of [voice.osc, voice.subOsc, voice.lfo, voice.noiseSrc]) {
      if (!src) continue;
      try {
        src.stop(stopAt);
      } catch {
        try {
          src.stop();
        } catch {
          // Ignore already stopped
        }
      }
    }
    if (!this.ctx || this.disposed) {
      cleanup();
    }
  }

  private stopChargeTension(): void {
    const voice = this.chargeVoice;
    if (!voice) {
      return;
    }
    this.chargeVoice = null;
    const now = this.ctx ? getSafeCurrentTime(this.ctx) : 0;
    const stopAt = now + 0.035;

    setParamSmooth(voice.gain.gain, MIN_EXP_GAIN, now, 0.012);
    const cleanup = (): void => {
      for (const node of voice.nodes) {
        try {
          node.disconnect();
        } catch {
          // Safe cleanup in restricted environments
        }
      }
    };
    voice.osc.onended = cleanup;

    for (const src of [voice.osc, voice.noiseSrc]) {
      if (!src) continue;
      try {
        src.stop(stopAt);
      } catch {
        try {
          src.stop();
        } catch {
          // Ignore already stopped
        }
      }
    }
    if (!this.ctx || this.disposed) {
      cleanup();
    }
  }

  /**
   * Play a distinct formant-synthesized species vocal bark routed through the shared
   * `sfxBus` and optional 3D spatial `PannerNode` (respecting master/SFX volume,
   * spatial toggle, mute state, and anti-spam cooldowns).
   */
  public playSpeciesBark(
    species: SpeciesId,
    kind: VoiceBarkKind,
    worldPos?: Vec3,
  ): void {
    const ready = this.ensureReady();
    if (!ready) return;
    if (!this.voiceBank.canPlay(kind)) {
      return;
    }
    const { ctx } = ready;
    const releaseSec = kind === "victory" || kind === "ko" ? 0.85 : 0.55;
    const output = this.createSpatialOutput(worldPos, releaseSec);
    this.voiceBank.playBark(ctx, output, this.getNoiseBuffer(ctx), species, kind);
  }

  /** Alias for {@link playLaunch} with optional 3D world-space position. */
  public playFire(gadgetId: GadgetId, worldPos?: Vec3): void {
    this.playLaunch(gadgetId, worldPos);
  }

  /** Weapon/gadget launch sound tailored to each Critter Siege gadget (optionally 3D spatialized). */
  public playLaunch(gadgetId: GadgetId, worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 0.95);
    const now = ctx.currentTime;
    const seq = this.sfxVariationSeq++;
    const p = 1 + deterministicJitter(0x4c4e4348, seq, 0.045);
    const g = 1 + deterministicJitter(0x4c4e4349, seq, 0.08);

    if (gadgetId === "gale_mortar") {
      // Punchy low mortar thump + crisp air puff
      this.playTone(ctx, master, "sine", 165 * p, 52 * p, 0.22, 0.36 * g, now);
      this.playFilteredNoise(ctx, master, "bandpass", 620 * p, 180 * p, 0.18, 0.22 * g, 1.2, now);
      return;
    }

    if (gadgetId === "spore_burst") {
      // Scatter Bomb: heavy iron canister mortar launch thump + metallic latch clack + air burst
      this.playTone(ctx, master, "sine", 142 * p, 44 * p, 0.24, 0.4 * g, now);
      this.playTone(ctx, master, "triangle", 980 * p, 420 * p, 0.055, 0.2 * g, now);
      this.playTone(ctx, master, "sine", 1640 * p, 1180 * p, 0.04, 0.11 * g, now + 0.008);
      this.playFilteredNoise(ctx, master, "bandpass", 1250 * p, 320 * p, 0.2, 0.26 * g, 1.1, now);
      return;
    }

    if (gadgetId === "quake_club") {
      // Gale Scatter: punchy pneumatic wind-shotgun boom + wide pressurized air-gust burst
      this.playTone(ctx, master, "sine", 145 * p, 38 * p, 0.22, 0.42 * g, now);
      this.playTone(ctx, master, "triangle", 260 * p, 72 * p, 0.11, 0.22 * g, now);
      this.playFilteredNoise(ctx, master, "bandpass", 1900 * p, 420 * p, 0.28, 0.38 * g, 0.75, now);
      this.playFilteredNoise(ctx, master, "highpass", 2400 * p, 950 * p, 0.22, 0.2 * g, 0.8, now + 0.015);
      return;
    }

    if (gadgetId === "burrow_bore") {
      // Mechanical drill spin-up whir
      this.playTone(ctx, master, "sawtooth", 140 * p, 310 * p, 0.26, 0.16 * g, now);
      this.playFilteredNoise(ctx, master, "bandpass", 900 * p, 1600 * p, 0.24, 0.14 * g, 2.0, now);
      return;
    }

    if (gadgetId === "vine_grapple") {
      // Snappy upward vine zip
      this.playTone(ctx, master, "triangle", 320 * p, 880 * p, 0.14, 0.2 * g, now);
      this.playFilteredNoise(ctx, master, "highpass", 1400 * p, 2200 * p, 0.1, 0.12 * g, 0.9, now);
      return;
    }

    if (gadgetId === "seeker_firefly") {
      // Shimmering dual-oscillator firefly chirp
      this.playTone(ctx, master, "sine", 680 * p, 1180 * p, 0.12, 0.18 * g, now);
      this.playTone(ctx, master, "sine", 920 * p, 1460 * p, 0.14, 0.14 * g, now + 0.07);
      return;
    }

    if (gadgetId === "mend_brew") {
      this.playHealChime();
      return;
    }

    if (gadgetId === "napalm_bomb") {
      // Incendiary mortar thump + roaring pressurized flame ignition
      this.playTone(ctx, master, "sine", 132, 42, 0.28, 0.42, now);
      this.playTone(ctx, master, "sawtooth", 240, 88, 0.22, 0.16, now);
      this.playFilteredNoise(ctx, master, "bandpass", 950, 2200, 0.34, 0.34, 0.9, now);
      this.playFilteredNoise(ctx, master, "highpass", 1800, 700, 0.28, 0.2, 0.8, now + 0.04);
      return;
    }

    if (gadgetId === "thunder_barrage") {
      // High-voltage storm beacon charge + electric crackle discharge
      this.playTone(ctx, master, "sawtooth", 310, 1420, 0.22, 0.18, now);
      this.playTone(ctx, master, "square", 620, 1860, 0.14, 0.11, now + 0.05);
      this.playFilteredNoise(ctx, master, "bandpass", 3600, 1400, 0.18, 0.28, 2.2, now + 0.07);
      this.playTone(ctx, master, "sine", 110, 48, 0.26, 0.3, now + 0.08);
      return;
    }

    if (gadgetId === "meteor_swarm") {
      // Orbital strike beacon ping + atmospheric re-entry whistle + deep rumble
      this.playTone(ctx, master, "sine", 1280, 960, 0.16, 0.2, now);
      this.playTone(ctx, master, "triangle", 1920, 1440, 0.14, 0.12, now + 0.05);
      this.playTone(ctx, master, "sine", 150, 44, 0.36, 0.38, now + 0.06);
      this.playFilteredNoise(ctx, master, "bandpass", 2400, 460, 0.4, 0.28, 1.4, now + 0.04);
      return;
    }

    if (gadgetId === "singularity_rift") {
      // Cosmic gravity-well warp + eerie harmonic phase shimmer
      this.playTone(ctx, master, "sine", 420, 78, 0.36, 0.34, now);
      this.playTone(ctx, master, "sawtooth", 215, 490, 0.32, 0.14, now);
      this.playTone(ctx, master, "triangle", 740, 295, 0.34, 0.15, now + 0.04);
      this.playFilteredNoise(ctx, master, "bandpass", 1600, 320, 0.36, 0.22, 2.6, now);
      return;
    }

    if (gadgetId === "tactical_nuke") {
      // Crisp micro-silo arming chirp + punchy rocket ignition + falling whistle hint
      this.playTone(ctx, master, "triangle", 620, 960, 0.12, 0.18, now);
      this.playTone(ctx, master, "sine", 132, 42, 0.36, 0.4, now + 0.03);
      this.playTone(ctx, master, "sawtooth", 175, 68, 0.28, 0.16, now + 0.04);
      this.playFilteredNoise(ctx, master, "lowpass", 1400, 320, 0.38, 0.34, 0.9, now + 0.03);
      return;
    }

    if (gadgetId === "acorn_nuke") {
      // Tactical silo warning chirp + colossal booster ignition roar
      this.playTone(ctx, master, "sawtooth", 540, 820, 0.16, 0.2, now);
      this.playTone(ctx, master, "sine", 105, 34, 0.48, 0.48, now + 0.04);
      this.playTone(ctx, master, "sawtooth", 145, 52, 0.42, 0.2, now + 0.05);
      this.playFilteredNoise(ctx, master, "lowpass", 1500, 240, 0.52, 0.42, 0.85, now + 0.04);
      this.playFilteredNoise(ctx, master, "bandpass", 2200, 680, 0.38, 0.24, 1.1, now + 0.08);
      return;
    }

    // Bonus gadgets: gravity_mine, shock_magnet
    this.playTone(ctx, master, "sine", 420, 740, 0.18, 0.2, now);
    this.playTone(ctx, master, "triangle", 210, 380, 0.2, 0.14, now + 0.04);
  }

  /** Tailored WebAudio signature cues for each species' unique active Signature Skill. */
  public playSpeciesSkill(skillId: SpeciesSkillId, worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 1.4);
    const now = getSafeCurrentTime(ctx);

    switch (skillId) {
      case "seismic_tunnel": {
        // Subterranean drill whine + rumbling earth heave
        this.playFilteredTone(ctx, master, "sawtooth", 140, 420, 0.34, 0.24, "bandpass", 460, 1280, 2.2, now);
        this.playTone(ctx, master, "sine", 95, 42, 0.42, 0.36, now + 0.04);
        this.playFilteredNoise(ctx, master, "lowpass", 760, 220, 0.4, 0.26, 1.0, now + 0.02);
        return;
      }
      case "scrap_barrage": {
        // Rapid 3-pop metallic scrap canister scatter
        for (let i = 0; i < 3; i++) {
          const t = now + i * 0.065;
          this.playTone(ctx, master, "square", 520 + i * 95, 210, 0.1, 0.16, t);
          this.playFilteredNoise(ctx, master, "bandpass", 2200 + i * 350, 900, 0.09, 0.16, 2.4, t);
        }
        return;
      }
      case "boulder_hurl": {
        // Heavy siege stone heave + deep bass punch
        this.playTone(ctx, master, "sine", 132, 46, 0.36, 0.42, now);
        this.playTone(ctx, master, "triangle", 220, 88, 0.26, 0.24, now + 0.02);
        this.playFilteredNoise(ctx, master, "lowpass", 880, 240, 0.32, 0.28, 0.9, now);
        return;
      }
      case "updraft_dive": {
        // Buoyant upward wind gust + whistling pinecone drop
        this.playFilteredNoise(ctx, master, "bandpass", 650, 2400, 0.32, 0.26, 1.6, now);
        this.playTone(ctx, master, "sine", 340, 1080, 0.24, 0.22, now);
        this.playTone(ctx, master, "triangle", 980, 460, 0.2, 0.15, now + 0.16);
        return;
      }
      case "quill_volley": {
        // Crisp 3-quill staccato high-velocity fan zip
        for (let i = 0; i < 3; i++) {
          const t = now + i * 0.045;
          this.playTone(ctx, master, "triangle", 1350 + i * 160, 620, 0.09, 0.17, t);
          this.playFilteredNoise(ctx, master, "highpass", 2800, 1400, 0.08, 0.14, 1.4, t);
        }
        return;
      }
      case "cannonball_roll": {
        // Revving armored spin + rocky kinetic rush
        this.playFilteredTone(ctx, master, "sawtooth", 180, 480, 0.26, 0.22, "lowpass", 620, 1650, 1.5, now);
        this.playTone(ctx, master, "sine", 110, 58, 0.38, 0.38, now + 0.05);
        this.playFilteredNoise(ctx, master, "bandpass", 920, 380, 0.38, 0.24, 1.2, now + 0.06);
        return;
      }
    }
  }

  /** Dramatic bespoke impact synthesis for all 5 Cycle-4 Overdrive super-weapons (3D HRTF spatialized + -4.8 to -6.0 dB sidechain duck). */
  public playSuperImpact(kind: ImpactKind, radius: number, worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, kind === "nuke" ? 2.6 : 1.7);
    const now = getSafeCurrentTime(ctx);

    const r = clamp(Number.isFinite(radius) ? radius : 3.5, 1.0, 9.0);
    const scale = clamp(r / 3.5, 0.72, 1.48);
    const seq = this.sfxVariationSeq++;
    const pitchVar = 1 + deterministicJitter(0x53555052, seq, 0.055);
    const eqVarA = 1 + deterministicJitter(0x45513131, seq, 0.14);
    const eqVarB = 1 + deterministicJitter(0x45513232, seq, 0.16);

    if (kind === "napalm") {
      // Roaring fire crackle + low incendiary thump + sizzling ember wash
      this.mixGraph?.triggerDuck(-4.8, 0.42, 0.55, "explosion");
      this.playTone(ctx, master, "sine", 118 * pitchVar, 36, 0.42 * scale, 0.44 * scale, now);
      this.playTone(ctx, master, "sawtooth", 168 * pitchVar, 54, 0.3 * scale, 0.18 * scale, now);
      this.playFilteredNoise(ctx, master, "lowpass", 920 * eqVarA, 210, 0.65 * scale, 0.36 * scale, 0.9, now);
      this.playFilteredNoise(ctx, master, "bandpass", 2400 * eqVarB, 980, 0.52 * scale, 0.26 * scale, 1.5, now + 0.05);
      this.playFilteredNoise(ctx, master, "highpass", 3100 * eqVarA, 1400, 0.44 * scale, 0.16 * scale, 1.1, now + 0.14);
      return;
    }

    if (kind === "lightning") {
      // Sharp electric snap + ionized crackle + rolling thunder tail
      this.mixGraph?.triggerDuck(-5.0, 0.45, 0.55, "explosion");
      this.playTone(ctx, master, "square", 1480 * pitchVar, 220, 0.085, 0.22, now);
      this.playTone(ctx, master, "sawtooth", 840 * pitchVar, 110, 0.14, 0.2, now + 0.012);
      this.playFilteredNoise(ctx, master, "highpass", 3800 * eqVarA, 1100, 0.15, 0.36, 1.6, now);
      this.playTone(ctx, master, "sine", 94 * pitchVar, 30, 0.62 * scale, 0.42 * scale, now + 0.04);
      this.playFilteredNoise(ctx, master, "lowpass", 640 * eqVarB, 120, 0.78 * scale, 0.34 * scale, 0.85, now + 0.07);
      return;
    }

    if (kind === "meteor") {
      // Heavy rocky crash + seismic boom + randomized EQ boulder debris scatter
      this.mixGraph?.triggerDuck(-5.4, 0.5, 0.62, "explosion");
      this.playTone(ctx, master, "sine", 128 * pitchVar, 28, 0.56 * scale, 0.5 * scale, now);
      this.playTone(ctx, master, "triangle", 250 * pitchVar, 56, 0.36 * scale, 0.26 * scale, now);
      this.playFilteredNoise(ctx, master, "highpass", 3600 * eqVarA, 1200, 0.032, 0.32 * scale, 1.1, now);
      this.playFilteredNoise(ctx, master, "bandpass", 1650 * eqVarB, 320, 0.45 * scale, 0.36 * scale, 1.1, now);
      this.playFilteredNoise(ctx, master, "lowpass", 880 * eqVarA, 140, 0.72 * scale, 0.36 * scale, 0.9, now + 0.06);
      this.playTone(ctx, master, "triangle", 420 * eqVarB, 180, 0.12, 0.14, now + 0.14);
      return;
    }

    if (kind === "singularity") {
      // Deep warping bass drop + vacuum pull + crystalline shimmer shatter
      this.mixGraph?.triggerDuck(-5.6, 0.55, 0.68, "explosion");
      this.playTone(ctx, master, "sine", 240 * pitchVar, 32, 0.68 * scale, 0.5 * scale, now);
      this.playTone(ctx, master, "sawtooth", 142 * pitchVar, 46, 0.54 * scale, 0.2 * scale, now);
      this.playFilteredNoise(ctx, master, "bandpass", 1900 * eqVarA, 260, 0.56 * scale, 0.28 * scale, 2.8, now);
      // Shimmering rift shatter burst
      this.playTone(ctx, master, "triangle", 1180 * pitchVar, 1760, 0.18, 0.16, now + 0.16);
      this.playTone(ctx, master, "sine", 1640 * pitchVar, 2420, 0.22, 0.14, now + 0.2);
      this.playFilteredNoise(ctx, master, "highpass", 2800 * eqVarB, 1200, 0.32, 0.22, 1.4, now + 0.18);
      return;
    }

    if (kind === "tactical_nuke") {
      // Punchy compact atomic crack + deep mushroom-cloud rumble + crisp shockwave wash
      this.mixGraph?.triggerDuck(-5.2, 0.48, 0.62, "explosion");
      this.playFilteredNoise(ctx, master, "highpass", 3200 * eqVarA, 950, 0.038, 0.36, 0.95, now);
      this.playTone(ctx, master, "sine", 118 * pitchVar, 28, 0.72 * scale, 0.52, now);
      this.playTone(ctx, master, "sawtooth", 156 * pitchVar, 38, 0.52 * scale, 0.22, now);
      this.playTone(ctx, master, "triangle", 240 * pitchVar, 52, 0.44 * scale, 0.2, now + 0.025);
      this.playFilteredNoise(ctx, master, "lowpass", 1320 * eqVarA, 200, 0.68 * scale, 0.4, 0.85, now);
      this.playFilteredNoise(ctx, master, "bandpass", 2100 * eqVarB, 460, 0.48 * scale, 0.24, 1.1, now + 0.04);
      this.playTone(ctx, master, "sine", 72 * pitchVar, 28, 0.68 * scale, 0.28, now + 0.28);
      this.playFilteredNoise(ctx, master, "lowpass", 460 * eqVarB, 105, 0.74 * scale, 0.26, 0.8, now + 0.26);
      return;
    }

    // "nuke": massive sub-bass shockwave + supersonic crack + long rumbling fallout tail + -6.0 dB music duck
    this.mixGraph?.triggerDuck(
      SIDECHAIN_DUCK_PRESETS.nukeImpact.depthDb,
      SIDECHAIN_DUCK_PRESETS.nukeImpact.holdSec,
      SIDECHAIN_DUCK_PRESETS.nukeImpact.releaseSec,
      "explosion",
    );
    this.playFilteredNoise(ctx, master, "highpass", 3400 * eqVarA, 900, 0.045, 0.42, 0.9, now);
    this.playTone(ctx, master, "sine", 108 * pitchVar, 24, 0.95 * scale, 0.58, now);
    this.playTone(ctx, master, "sawtooth", 140 * pitchVar, 32, 0.72 * scale, 0.26, now);
    this.playTone(ctx, master, "triangle", 220 * pitchVar, 44, 0.58 * scale, 0.24, now + 0.03);
    // Primary shockwave blast
    this.playFilteredNoise(ctx, master, "lowpass", 1450 * eqVarA, 180, 0.85 * scale, 0.46, 0.8, now);
    this.playFilteredNoise(ctx, master, "bandpass", 2400 * eqVarB, 420, 0.62 * scale, 0.3, 1.0, now + 0.04);
    // Secondary rolling fallout rumble tail
    this.playTone(ctx, master, "sine", 62 * pitchVar, 24, 0.95 * scale, 0.36, now + 0.38);
    this.playFilteredNoise(ctx, master, "lowpass", 520 * eqVarA, 95, 1.05 * scale, 0.34, 0.75, now + 0.36);
    this.playFilteredNoise(ctx, master, "lowpass", 340 * eqVarB, 80, 0.9 * scale, 0.22, 0.7, now + 0.78);
  }

  /**
   * Layered anti-fatigue impact synthesis (3D HRTF spatialized on `worldBus`):
   * sub-bass punch + sharp mid-high transient crack + randomized EQ rock/earth debris scatter
   * so consecutive blasts never sound mechanical, plus smooth -4.5 to -5.2 dB sidechain ducking.
   */
  public playExplosion(radius: number, worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 1.65);
    const now = getSafeCurrentTime(ctx);

    const r = clamp(Number.isFinite(radius) ? radius : 2.0, 0.8, 5.0);
    const scale = clamp(r / 2.4, 0.55, 1.4);
    const duration = 0.34 * scale;

    // Smooth sidechain music duck (-4.5 dB baseline, scaling to -5.2 dB on large blasts)
    const heavyNorm = clamp((r - 1.6) / 3.4, 0, 1);
    const duckDb = -(4.5 + heavyNorm * 0.7);
    this.mixGraph?.triggerDuck(
      duckDb,
      0.22 + heavyNorm * 0.14,
      0.38 + heavyNorm * 0.16,
      "explosion",
    );

    // Uncorrelated deterministic anti-fatigue variation across pitch, transient EQ, and debris scatter
    const seq = this.sfxVariationSeq++;
    const subPitchVar = 1 + deterministicJitter(0x4558504c, seq, 0.075);
    const crackEqVar = 1 + deterministicJitter(0x4352434b, seq, 0.13);
    const debrisEqA = 1 + deterministicJitter(0x44454231, seq, 0.18);
    const debrisEqB = 1 + deterministicJitter(0x44454232, seq, 0.2);
    const debrisEqC = 1 + deterministicJitter(0x44454233, seq, 0.19);
    const debrisTimeJitter = Math.abs(deterministicJitter(0x54494d45, seq, 0.035));

    // 1. Sub-bass punch (deep visceral chest-thump)
    this.playTone(ctx, master, "sine", 116 * subPitchVar, 31, duration, 0.45 * scale, now);
    // 2. Mid-range transient crack (earthen body snap + supersonic air slap)
    this.playTone(ctx, master, "triangle", 225 * subPitchVar, 56, duration * 0.68, 0.23 * scale, now);
    this.playFilteredNoise(
      ctx,
      master,
      "bandpass",
      1950 * crackEqVar,
      620,
      0.042,
      0.28 * scale,
      1.75,
      now,
    );
    this.playFilteredNoise(
      ctx,
      master,
      "highpass",
      3250 * crackEqVar,
      1150,
      0.028,
      0.25 * scale,
      1.1,
      now,
    );
    // 3. Crumbling earth & crater body tail
    this.playFilteredNoise(
      ctx,
      master,
      "lowpass",
      1150 * debrisEqA,
      185,
      duration * 1.25,
      0.32 * scale,
      0.9,
      now,
    );
    // 4. Randomized EQ rock/earth debris scatter (staggered gravel, stone clack & pebble cascade)
    this.playFilteredNoise(
      ctx,
      master,
      "bandpass",
      1780 * debrisEqA,
      540 * debrisEqB,
      0.16 * scale,
      0.15 * scale,
      1.55 + Math.abs(debrisEqA - 1) * 3,
      now + 0.08 + debrisTimeJitter * 0.4,
    );
    this.playTone(
      ctx,
      master,
      "triangle",
      360 * debrisEqB,
      145 * debrisEqA,
      0.075,
      0.1 * scale,
      now + 0.11 + debrisTimeJitter * 0.6,
    );
    this.playFilteredNoise(
      ctx,
      master,
      "bandpass",
      2480 * debrisEqC,
      790 * debrisEqA,
      0.19 * scale,
      0.11 * scale,
      2.1,
      now + 0.18 + debrisTimeJitter,
    );
    // 5. Subtle valley reflection tail for dramatic open-sky depth on larger blasts
    if (r >= 2.0) {
      this.playFilteredNoise(
        ctx,
        master,
        "lowpass",
        520 * debrisEqB,
        150,
        0.38 * scale,
        0.11 * scale,
        0.75,
        now + 0.13,
      );
    }
    // 6. Far-cliffside canyon echo on colossal Overdrive / Boss / Forged Mortar craters
    if (r >= 3.3) {
      this.playFilteredNoise(
        ctx,
        master,
        "lowpass",
        340 * debrisEqC,
        92,
        0.52 * scale,
        0.085 * scale,
        0.8,
        now + 0.34,
      );
    }
  }

  /**
   * Hybrid procedural foley for collapsing scenery props (undermined trees, watchtowers,
   * stone arches, boulders, and leafy shrubs), optionally positioned in 3D space.
   */
  public playPropCollapse(
    kind: "wood" | "stone" | "foliage",
    worldPos?: Vec3,
  ): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 1.25);
    const now = getSafeCurrentTime(ctx);
    const seq = this.sfxVariationSeq++;
    const p = 1 + deterministicJitter(0x50524f50, seq, 0.06);
    const g = 1 + deterministicJitter(0x50524f51, seq, 0.09);

    if (kind === "wood") {
      // Multi-transient cracking timber splinters + hollow trunk thud
      this.playFilteredNoise(ctx, master, "bandpass", 2800 * p, 980 * p, 0.065, 0.24 * g, 2.8, now);
      this.playTone(ctx, master, "triangle", 340 * p, 140 * p, 0.09, 0.18 * g, now + 0.01);
      this.playFilteredNoise(ctx, master, "bandpass", 3200 * p, 1150 * p, 0.055, 0.2 * g, 3.1, now + 0.085);
      this.playFilteredNoise(ctx, master, "bandpass", 2200 * p, 740 * p, 0.08, 0.19 * g, 2.4, now + 0.165);
      this.playTone(ctx, master, "sine", 132 * p, 48 * p, 0.22, 0.26 * g, now + 0.19);
      return;
    }

    if (kind === "stone") {
      // Heavy tumbling masonry clacks + dusty gravel rumble
      this.playTone(ctx, master, "sine", 118 * p, 42 * p, 0.24, 0.3 * g, now);
      this.playFilteredNoise(ctx, master, "lowpass", 920 * p, 220 * p, 0.32, 0.24 * g, 1.0, now);
      this.playFilteredNoise(ctx, master, "bandpass", 1520 * p, 520 * p, 0.09, 0.2 * g, 1.9, now + 0.09);
      this.playTone(ctx, master, "triangle", 220 * p, 95 * p, 0.11, 0.15 * g, now + 0.14);
      this.playFilteredNoise(ctx, master, "bandpass", 1980 * p, 640 * p, 0.16, 0.15 * g, 1.8, now + 0.21);
      return;
    }

    // "foliage": airy leafy canopy rustle & brush tumble
    this.playFilteredNoise(ctx, master, "bandpass", 1650 * p, 720 * p, 0.24, 0.18 * g, 1.1, now);
    this.playFilteredNoise(ctx, master, "highpass", 2400 * p, 1250 * p, 0.2, 0.14 * g, 0.9, now + 0.07);
    this.playFilteredNoise(ctx, master, "bandpass", 1350 * p, 580 * p, 0.18, 0.12 * g, 1.2, now + 0.15);
  }

  /** Water splash cascade with deep plunge thump, foamy spray, and organic bubble plops. */
  public playSplash(worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 1.05);
    const now = getSafeCurrentTime(ctx);
    const seq = this.sfxVariationSeq++;
    const pitchVar = 1 + deterministicJitter(0x53504c53, seq, 0.07);

    // Deep water displacement plunge thump
    this.playTone(ctx, master, "sine", 145 * pitchVar, 52, 0.15, 0.22, now);
    // Wide foamy spray wash + crisp droplet shimmer
    this.playFilteredNoise(ctx, master, "bandpass", 1550 * pitchVar, 360, 0.38, 0.3, 1.05, now);
    this.playFilteredNoise(ctx, master, "highpass", 2900, 1100, 0.26, 0.14, 1.1, now + 0.03);
    // Ascending bubble plops
    this.playTone(ctx, master, "sine", 280 * pitchVar, 550 * pitchVar, 0.1, 0.16, now + 0.055);
    this.playTone(ctx, master, "sine", 370 * pitchVar, 640 * pitchVar, 0.09, 0.12, now + 0.135);
    this.playTone(ctx, master, "sine", 460 * pitchVar, 790 * pitchVar, 0.07, 0.09, now + 0.21);
  }

  /** Bright ascending harmonic arpeggio chime on Evo Pod draft / mutation equip (routed to crisp uiBus). */
  public playMutationChime(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = ctx.currentTime;

    const notes = [523.25, 659.25, 783.99, 1046.5];
    for (let i = 0; i < notes.length; i++) {
      const freq = notes[i];
      if (freq === undefined) continue;
      const start = now + i * 0.065;
      this.playTone(ctx, ui, "triangle", freq, freq * 1.005, 0.22, 0.18, start);
    }
  }

  /** Crisp ascending dual-bell chime when Siege Coins are awarded (routed to crisp uiBus). */
  public playCoinEarned(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = ctx.currentTime;

    this.playTone(ctx, ui, "sine", 1174.66, 1182, 0.13, 0.16, now);
    this.playTone(ctx, ui, "triangle", 2349.32, 2360, 0.09, 0.06, now);
    this.playTone(ctx, ui, "sine", 1567.98, 1580, 0.22, 0.18, now + 0.075);
    this.playTone(ctx, ui, "triangle", 3135.96, 3150, 0.14, 0.07, now + 0.075);
  }

  /** Satisfying Armory mechanical latch click on crisp uiBus (plus fallback D-major triad only when music is muted). */
  public playShopBuy(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = ctx.currentTime;

    // Mechanical latch click (non-pitched noise + latch transient)
    this.playFilteredNoise(ctx, ui, "bandpass", 2400, 1200, 0.04, 0.14, 2.0, now);
    this.playTone(ctx, ui, "triangle", 310, 460, 0.045, 0.14, now);

    // Fallback D-major harmonic triad (D5, F#5, A5) only when music is muted,
    // so active biome-keyed music + purchase stinger never clashes bitonally.
    if (this.music.isMusicMuted()) {
      const triad = [587.33, 739.99, 880.0];
      for (let i = 0; i < triad.length; i++) {
        const freq = triad[i];
        if (freq === undefined) continue;
        const start = now + 0.045 + i * 0.045;
        this.playTone(ctx, ui, "triangle", freq, freq * 1.004, 0.24, 0.15, start);
        this.playTone(ctx, ui, "sine", freq * 2, freq * 2.004, 0.16, 0.05, start);
      }
    }
  }

  /** Warm sparkling rising herbal chord for Mend Brew heal activation (routed to crisp uiBus). */
  public playHealChime(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = ctx.currentTime;

    const notes = [440.0, 554.37, 659.25, 880.0, 1108.73];
    for (let i = 0; i < notes.length; i++) {
      const freq = notes[i];
      if (freq === undefined) continue;
      const start = now + i * 0.055;
      this.playTone(ctx, ui, "sine", freq, freq * 1.01, 0.28, 0.14, start);
      this.playTone(ctx, ui, "triangle", freq * 1.5, freq * 1.51, 0.16, 0.045, start + 0.015);
    }
  }

  /** Deep surging ocean swell + low sub-bass rumble + foamy wash for Round 5 Final Deluge. */
  public playFloodRumble(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, world } = ready;
    const now = getSafeCurrentTime(ctx);

    this.duckMusic(0.3, 0.75, "flood");

    // Low sub-bass surge
    this.playTone(ctx, world, "sine", 72, 38, 0.85, 0.34, now);
    this.playTone(ctx, world, "triangle", 118, 56, 0.65, 0.16, now + 0.06);
    // Deep turbulent ocean swell
    this.playFilteredNoise(ctx, world, "lowpass", 420, 140, 0.9, 0.28, 0.8, now);
    // Foamy surface wash crest
    this.playFilteredNoise(ctx, world, "bandpass", 1350, 520, 0.72, 0.18, 1.0, now + 0.12);
  }

  /** Crisp mechanical clock tick for 10s..4s ACTIVE and sharper double-tick for 3s..1s (routed to uiBus). */
  public playTurnTick(urgent: boolean): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = getSafeCurrentTime(ctx);

    if (urgent) {
      this.playFilteredNoise(ctx, ui, "bandpass", 3100, 1800, 0.025, 0.17, 3.4, now);
      this.playTone(ctx, ui, "triangle", 1180, 860, 0.035, 0.12, now);
      this.playFilteredNoise(ctx, ui, "bandpass", 3500, 2100, 0.025, 0.16, 3.4, now + 0.08);
      this.playTone(ctx, ui, "triangle", 1420, 1040, 0.038, 0.12, now + 0.08);
      return;
    }

    this.playFilteredNoise(ctx, ui, "bandpass", 2400, 1450, 0.024, 0.13, 3.2, now);
    this.playTone(ctx, ui, "triangle", 920, 680, 0.032, 0.085, now);
  }

  /** Clear pitched tactical countdown beep for 5s..3s RETREAT and rising double-chirp for 2s..1s (routed to uiBus). */
  public playRetreatBeep(urgent: boolean): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = getSafeCurrentTime(ctx);

    if (urgent) {
      this.playTone(ctx, ui, "sine", 980, 995, 0.065, 0.17, now);
      this.playTone(ctx, ui, "triangle", 1960, 1990, 0.055, 0.06, now);
      this.playTone(ctx, ui, "sine", 1160, 1185, 0.075, 0.18, now + 0.085);
      this.playTone(ctx, ui, "triangle", 2320, 2370, 0.06, 0.065, now + 0.085);
      return;
    }

    this.playTone(ctx, ui, "sine", 760, 755, 0.095, 0.16, now);
    this.playTone(ctx, ui, "triangle", 1520, 1510, 0.075, 0.055, now);
  }

  /** Crisp metallic claw-anchor clink when Vine Grapple latches onto rock or an Evo Pod. */
  public playGrappleLatch(worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 0.6);
    const now = getSafeCurrentTime(ctx);
    const seq = this.sfxVariationSeq++;
    const p = 1 + deterministicJitter(0x4752504c, seq, 0.05);
    const g = 1 + deterministicJitter(0x4752504d, seq, 0.08);

    this.playFilteredNoise(ctx, master, "bandpass", 3800 * p, 1900 * p, 0.04, 0.2 * g, 2.4, now);
    this.playTone(ctx, master, "triangle", 1480 * p, 1320 * p, 0.13, 0.16 * g, now);
    this.playTone(ctx, master, "sine", 2420 * p, 2240 * p, 0.16, 0.11 * g, now + 0.006);
  }

  /** Short gritty rock-boring mechanical grind pulse while Burrow Bore tunnels through terrain. */
  public playDrillGrindTick(worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 0.4);
    const now = getSafeCurrentTime(ctx);

    this.playTone(ctx, master, "sawtooth", 115, 88, 0.065, 0.13, now);
    this.playTone(ctx, master, "triangle", 172, 130, 0.06, 0.09, now);
    this.playFilteredNoise(ctx, master, "bandpass", 1350, 720, 0.06, 0.17, 1.8, now);
  }

  /** Crisp metallic iron-on-rock clang when a Scatter Bomb canister bounces off terrain. */
  public playScatterBounce(worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 0.6);
    const now = getSafeCurrentTime(ctx);
    const seq = this.sfxVariationSeq++;
    const p = 1 + deterministicJitter(0x53424e43, seq, 0.055);
    const g = 1 + deterministicJitter(0x53424e44, seq, 0.08);

    this.playFilteredNoise(ctx, master, "bandpass", 2800 * p, 1150 * p, 0.055, 0.24 * g, 2.2, now);
    this.playTone(ctx, master, "triangle", 860 * p, 740 * p, 0.14, 0.2 * g, now);
    this.playTone(ctx, master, "sine", 1520 * p, 1340 * p, 0.18, 0.14 * g, now + 0.004);
    this.playTone(ctx, master, "sine", 2380 * p, 2120 * p, 0.11, 0.08 * g, now + 0.006);
  }

  /** Punchy metallic canister-crack + shrapnel pop burst when Scatter Bomb splits into 5 bomblets. */
  public playScatterSplit(worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 0.65);
    const now = getSafeCurrentTime(ctx);

    // Heavy iron casing crack
    this.playTone(ctx, master, "sine", 190, 58, 0.15, 0.34, now);
    this.playTone(ctx, master, "triangle", 1180, 520, 0.09, 0.22, now);
    this.playFilteredNoise(ctx, master, "bandpass", 3400, 980, 0.14, 0.3, 1.5, now);
    // Shrapnel ejection pop
    this.playTone(ctx, master, "sine", 1680, 1120, 0.06, 0.12, now + 0.028);
    this.playFilteredNoise(ctx, master, "highpass", 2600, 1400, 0.1, 0.16, 1.2, now + 0.025);
  }

  /** Tactile warm wood-and-brass UI button click with subtle pitch variation (routed to crisp uiBus). */
  public playUiClick(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = getSafeCurrentTime(ctx);
    const seq = this.sfxVariationSeq++;
    const pitchVar = 1 + deterministicJitter(0x5549434b, seq, 0.032);

    this.playFilteredNoise(ctx, ui, "bandpass", 2400 * pitchVar, 1200, 0.022, 0.085, 2.2, now);
    this.playTone(ctx, ui, "triangle", 520 * pitchVar, 740 * pitchVar, 0.038, 0.095, now);
    this.playTone(ctx, ui, "sine", 1040 * pitchVar, 1180 * pitchVar, 0.03, 0.045, now + 0.004);
  }

  /** Ultra-soft, debounced airy UI hover tick for interactive cards and buttons (routed to crisp uiBus). */
  public playUiHover(): void {
    const nowMs =
      typeof performance !== "undefined" && typeof performance.now === "function"
        ? performance.now()
        : Date.now();
    if (nowMs - this.lastUiHoverMs < 45) {
      return;
    }
    const ready = this.ensureReady();
    if (!ready) return;
    this.lastUiHoverMs = nowMs;
    const { ctx, ui } = ready;
    const now = getSafeCurrentTime(ctx);
    const seq = this.sfxVariationSeq++;
    const pitchVar = 1 + deterministicJitter(0x484f5652, seq, 0.03);

    this.playFilteredNoise(ctx, ui, "bandpass", 3100 * pitchVar, 1800, 0.016, 0.038, 2.5, now);
    this.playTone(ctx, ui, "sine", 860 * pitchVar, 960 * pitchVar, 0.022, 0.042, now);
  }

  /** Soft two-tone wooden slide click for switching lobby/modal tabs (routed to crisp uiBus). */
  public playUiTabSwitch(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = getSafeCurrentTime(ctx);

    this.playFilteredNoise(ctx, ui, "bandpass", 1900, 980, 0.026, 0.07, 2.0, now);
    this.playTone(ctx, ui, "triangle", 440, 587.33, 0.045, 0.08, now);
    this.playTone(ctx, ui, "sine", 659.25, 783.99, 0.05, 0.06, now + 0.024);
  }

  /** Tailored mechanical/tactile equip cue when selecting a weapon or gadget from the dock (routed to crisp uiBus). */
  public playWeaponEquip(gadgetId: string): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = getSafeCurrentTime(ctx);
    const seq = this.sfxVariationSeq++;
    const p = 1 + deterministicJitter(0x45515549, seq, 0.032);
    const g = 1 + deterministicJitter(0x4551554a, seq, 0.06);

    if (
      gadgetId === "napalm_bomb" ||
      gadgetId === "thunder_barrage" ||
      gadgetId === "meteor_swarm" ||
      gadgetId === "singularity_rift" ||
      gadgetId === "acorn_nuke"
    ) {
      // Armed Overdrive safety latch + ominous low core hum
      this.playFilteredNoise(ctx, ui, "bandpass", 3400 * p, 1400 * p, 0.036, 0.14 * g, 2.4, now);
      this.playTone(ctx, ui, "sawtooth", 140 * p, 260 * p, 0.12, 0.1 * g, now + 0.012);
      this.playTone(ctx, ui, "sine", 680 * p, 960 * p, 0.09, 0.12 * g, now + 0.03);
      return;
    }

    if (gadgetId === "tactical_nuke") {
      // Crisp fissile safety click + amber-lime core hum
      this.playFilteredNoise(ctx, ui, "bandpass", 3100 * p, 1450 * p, 0.032, 0.13 * g, 2.2, now);
      this.playTone(ctx, ui, "triangle", 190 * p, 340 * p, 0.1, 0.11 * g, now + 0.015);
      this.playTone(ctx, ui, "sine", 780 * p, 1080 * p, 0.08, 0.1 * g, now + 0.03);
      return;
    }

    if (gadgetId === "vine_grapple") {
      this.playFilteredNoise(ctx, ui, "highpass", 2200 * p, 1400 * p, 0.035, 0.1 * g, 1.5, now);
      this.playTone(ctx, ui, "triangle", 720 * p, 1180 * p, 0.055, 0.11 * g, now);
      return;
    }

    if (gadgetId === "burrow_bore") {
      this.playTone(ctx, ui, "sawtooth", 150 * p, 220 * p, 0.075, 0.09 * g, now);
      this.playFilteredNoise(ctx, ui, "bandpass", 1800 * p, 1100 * p, 0.05, 0.11 * g, 2.2, now);
      return;
    }

    if (gadgetId === "seeker_firefly") {
      this.playTone(ctx, ui, "sine", 880 * p, 1320 * p, 0.065, 0.1 * g, now);
      this.playTone(ctx, ui, "triangle", 1320 * p, 1760 * p, 0.07, 0.065 * g, now + 0.025);
      return;
    }

    if (gadgetId === "mend_brew") {
      this.playTone(ctx, ui, "sine", 1180 * p, 1480 * p, 0.065, 0.1 * g, now);
      this.playTone(ctx, ui, "sine", 1568 * p, 1760 * p, 0.08, 0.08 * g, now + 0.03);
      return;
    }

    if (gadgetId === "quake_club") {
      this.playTone(ctx, ui, "sine", 180 * p, 84 * p, 0.085, 0.18 * g, now);
      this.playFilteredNoise(ctx, ui, "bandpass", 1500 * p, 620 * p, 0.065, 0.12 * g, 1.2, now);
      return;
    }

    // Heavy iron/brass mortar / canister breech click (gale_mortar, spore_burst, default)
    this.playFilteredNoise(ctx, ui, "bandpass", 2600 * p, 1150 * p, 0.034, 0.13 * g, 2.3, now);
    this.playTone(ctx, ui, "triangle", 340 * p, 210 * p, 0.055, 0.14 * g, now);
    this.playTone(ctx, ui, "sine", 940 * p, 1220 * p, 0.045, 0.08 * g, now + 0.018);
  }

  /** Distinct turn-handoff chime on crisp uiBus: uplifting woodland brass/bell call for your turn, subtle knock for rivals. */
  public playTurnStart(isMyTurn: boolean): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = getSafeCurrentTime(ctx);

    if (isMyTurn) {
      // Crisp, warm two-note call (D5 -> A5) + soft wooden tap
      this.playFilteredNoise(ctx, ui, "bandpass", 1800, 900, 0.024, 0.075, 2.0, now);
      this.playTone(ctx, ui, "triangle", 587.33, 592, 0.14, 0.15, now);
      this.playTone(ctx, ui, "sine", 1174.66, 1182, 0.11, 0.06, now);
      this.playTone(ctx, ui, "triangle", 880.0, 886, 0.22, 0.17, now + 0.085);
      this.playTone(ctx, ui, "sine", 1760.0, 1770, 0.16, 0.065, now + 0.085);
      return;
    }

    // Subtle low wooden knock signaling rival turn start
    this.playFilteredNoise(ctx, ui, "bandpass", 1100, 520, 0.03, 0.065, 1.9, now);
    this.playTone(ctx, ui, "triangle", 320, 240, 0.065, 0.085, now);
  }

  /** Alias for {@link playTurnStart} used by HUD/UI callers. */
  public playTurnStinger(isMyTurn = true): void {
    this.playTurnStart(isMyTurn);
  }

  /** Soft, debounced terrain-aware footstep foley (optionally 3D spatialized). */
  public playFootstep(surface = "grass", worldPos?: Vec3): void {
    const nowMs =
      typeof performance !== "undefined" && typeof performance.now === "function"
        ? performance.now()
        : Date.now();
    if (nowMs - this.lastFootstepMs < 110) {
      return;
    }
    const ready = this.ensureReady();
    if (!ready) return;
    this.lastFootstepMs = nowMs;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 0.35);
    const now = getSafeCurrentTime(ctx);
    const seq = this.sfxVariationSeq++;
    const pitchVar = 1 + deterministicJitter(0x464f4f54, seq, 0.11);

    const kind = surface.toLowerCase();
    if (kind === "rock" || kind === "stone" || kind === "canyon") {
      this.playFilteredNoise(ctx, master, "bandpass", 2200 * pitchVar, 950, 0.034, 0.085, 2.2, now);
      this.playTone(ctx, master, "triangle", 210 * pitchVar, 92, 0.04, 0.08, now);
      return;
    }
    if (kind === "snow" || kind === "ice") {
      this.playFilteredNoise(ctx, master, "highpass", 2600 * pitchVar, 1400, 0.05, 0.085, 1.4, now);
      this.playTone(ctx, master, "sine", 160 * pitchVar, 75, 0.045, 0.06, now);
      return;
    }
    if (kind === "water" || kind === "wet") {
      this.playFilteredNoise(ctx, master, "bandpass", 1700 * pitchVar, 620, 0.065, 0.095, 1.3, now);
      this.playTone(ctx, master, "sine", 320 * pitchVar, 510 * pitchVar, 0.045, 0.055, now + 0.01);
      return;
    }
    // Default soft woodland grass/soil pad
    this.playFilteredNoise(ctx, master, "bandpass", 1150 * pitchVar, 480, 0.042, 0.075, 1.3, now);
    this.playTone(ctx, master, "sine", 135 * pitchVar, 64, 0.045, 0.08, now);
  }

  /** Velocity-scaled grounded landing thud + scuff burst (distinct from jump/UI cues). */
  public playLanding(impactSpeed = 6, worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 0.55);
    const now = getSafeCurrentTime(ctx);
    const spd = clamp(Number.isFinite(impactSpeed) ? impactSpeed : 6, 1, 24);
    const norm = clamp((spd - 1) / 14, 0.2, 1.0);
    const seq = this.sfxVariationSeq++;
    const pitchVar = 1 + deterministicJitter(0x4c414e44, seq, 0.07);

    // Earthen body thump
    this.playTone(
      ctx,
      master,
      "sine",
      (125 + norm * 30) * pitchVar,
      44,
      0.085 + norm * 0.065,
      0.12 + norm * 0.16,
      now,
    );
    // Scuff / dust settle noise
    this.playFilteredNoise(
      ctx,
      master,
      "bandpass",
      (1250 + norm * 850) * pitchVar,
      420,
      0.065 + norm * 0.06,
      0.08 + norm * 0.12,
      1.35,
      now + 0.005,
    );
  }

  /**
   * Crisp AAA hit-confirm audio tick on `uiBus` when the local player's shot damages a rival,
   * triggers a heavy blast (>= 50 dmg), scores a KO, or shatters an Aegis Shield.
   */
  public playHitConfirm(kind: "hit" | "big" | "ko" | "shield" = "hit"): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = ctx.currentTime;
    const seq = this.sfxVariationSeq++;
    const p = 1 + deterministicJitter(0x48495443, seq, 0.035);
    const g = 1 + deterministicJitter(0x48495444, seq, 0.07);

    if (kind === "shield") {
      this.playTone(ctx, ui, "sine", 1860 * p, 2480 * p, 0.12, 0.16 * g, now);
      this.playTone(ctx, ui, "triangle", 1240 * p, 1620 * p, 0.09, 0.12 * g, now + 0.015);
      return;
    }

    if (kind === "ko") {
      // Punchy tactile snap + triumphant ascending elimination chime
      this.playFilteredNoise(ctx, ui, "bandpass", 3600 * p, 1800 * p, 0.045, 0.22 * g, 2.0, now);
      this.playTone(ctx, ui, "sine", 240 * p, 110 * p, 0.12, 0.24 * g, now);
      this.playTone(ctx, ui, "triangle", 880 * p, 880 * p, 0.14, 0.2 * g, now + 0.01);
      this.playTone(ctx, ui, "sine", 1318.5 * p, 1318.5 * p, 0.18, 0.22 * g, now + 0.055);
      this.playTone(ctx, ui, "sine", 1760 * p, 1780 * p, 0.26, 0.19 * g, now + 0.105);
      return;
    }

    if (kind === "big") {
      // Heavy direct-hit double tick + resonant golden overtone
      this.playFilteredNoise(ctx, ui, "bandpass", 3200 * p, 1500 * p, 0.04, 0.2 * g, 2.2, now);
      this.playTone(ctx, ui, "triangle", 1180 * p, 940 * p, 0.08, 0.2 * g, now);
      this.playTone(ctx, ui, "sine", 1680 * p, 1520 * p, 0.12, 0.18 * g, now + 0.032);
      return;
    }

    // Standard crisp tactical hit-confirm tick
    this.playFilteredNoise(ctx, ui, "bandpass", 3400 * p, 1900 * p, 0.032, 0.16 * g, 2.4, now);
    this.playTone(ctx, ui, "triangle", 1480 * p, 980 * p, 0.055, 0.17 * g, now);
  }

  /** Subtle crisp glass/metallic ping on `uiBus` when the Charge-to-Notch needle enters the Gold Sweet Spot. */
  public playSweetSpotCue(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = ctx.currentTime;

    this.playTone(ctx, ui, "sine", 1046.5, 1174.66, 0.075, 0.14, now);
    this.playTone(ctx, ui, "triangle", 2093, 2093, 0.055, 0.07, now + 0.008);
  }

  /** Bright harmonic fifth/octave shimmer chime on `uiBus` when releasing inside the Perfect Launch sweet spot. */
  public playPerfectLaunch(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = ctx.currentTime;

    this.playTone(ctx, ui, "triangle", 880, 880, 0.16, 0.19, now);
    this.playTone(ctx, ui, "sine", 1320, 1340, 0.2, 0.21, now + 0.024);
    this.playTone(ctx, ui, "sine", 1760, 1790, 0.24, 0.15, now + 0.055);
  }

  /** Punchy crisp confirmation chime on `uiBus` layered over blasts when the local player scores a direct hit. */
  public playDirectHit(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = ctx.currentTime;

    this.playFilteredNoise(ctx, ui, "bandpass", 3800, 2100, 0.04, 0.18, 2.5, now);
    this.playTone(ctx, ui, "triangle", 1174.66, 1174.66, 0.11, 0.2, now);
    this.playTone(ctx, ui, "sine", 1567.98, 1600, 0.18, 0.22, now + 0.032);
  }

  /**
   * Comedic 4-note descending brassy "wah-wah-wah-waaaah" sad trombone sting
   * for total whiffs, self-hits, and turn timeouts (routed to crisp uiBus).
   */
  public playSadTrombone(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = getSafeCurrentTime(ctx);

    this.duckMusic(0.25, 1.35, "sting");

    const notes: ReadonlyArray<{
      startFreq: number;
      endFreq: number;
      offset: number;
      duration: number;
      cutoffStart: number;
      cutoffEnd: number;
    }> = [
      { startFreq: 293.66, endFreq: 289.0, offset: 0.0, duration: 0.25, cutoffStart: 1220, cutoffEnd: 640 },
      { startFreq: 277.18, endFreq: 272.5, offset: 0.28, duration: 0.25, cutoffStart: 1140, cutoffEnd: 600 },
      { startFreq: 261.63, endFreq: 257.0, offset: 0.56, duration: 0.26, cutoffStart: 1080, cutoffEnd: 560 },
      // Final elongated mournful downward slide
      { startFreq: 246.94, endFreq: 214.0, offset: 0.85, duration: 0.62, cutoffStart: 1120, cutoffEnd: 460 },
    ];

    for (const note of notes) {
      const start = now + note.offset;
      this.playFilteredTone(
        ctx,
        ui,
        "sawtooth",
        note.startFreq,
        note.endFreq,
        note.duration,
        0.16,
        "lowpass",
        note.cutoffStart,
        note.cutoffEnd,
        2.2,
        start,
      );
      this.playFilteredTone(
        ctx,
        ui,
        "triangle",
        note.startFreq * 0.5,
        note.endFreq * 0.5,
        note.duration,
        0.1,
        "lowpass",
        note.cutoffStart * 0.8,
        note.cutoffEnd * 0.75,
        1.2,
        start,
      );
    }
  }

  /**
   * Classic punchy triple-burst stadium sports airhorn chord
   * for massive hits, multi-hits, and KOs (routed to crisp uiBus).
   */
  public playAirhorn(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = getSafeCurrentTime(ctx);

    this.duckMusic(0.32, 0.9, "sting");

    const bursts: ReadonlyArray<{ offset: number; duration: number; gain: number }> = [
      { offset: 0.0, duration: 0.13, gain: 0.15 },
      { offset: 0.17, duration: 0.13, gain: 0.15 },
      { offset: 0.34, duration: 0.44, gain: 0.18 },
    ];
    // Classic hyped brass stadium airhorn harmonic cluster (Bb4 + C#5 + Eb5 + F5 detuned)
    const chord = [466.16, 554.37, 622.25, 698.46];

    for (const burst of bursts) {
      const start = now + burst.offset;
      for (let i = 0; i < chord.length; i++) {
        const base = chord[i];
        if (base === undefined) continue;
        const detuneRatio = i % 2 === 0 ? 1.004 : 0.996;
        this.playFilteredTone(
          ctx,
          ui,
          "sawtooth",
          base,
          base * detuneRatio,
          burst.duration,
          burst.gain * (i === 0 ? 1.0 : 0.78),
          "bandpass",
          1650,
          1420,
          1.4,
          start,
        );
      }
      // Pressurized horn blast transient
      this.playFilteredNoise(
        ctx,
        ui,
        "bandpass",
        2200,
        1500,
        Math.min(0.11, burst.duration),
        0.13,
        1.5,
        start,
      );
    }
  }

  /**
   * Comical springy cartoon pitch-bend boing plus playful water bubble plops
   * when a critter gets water-rescued back onto dry land (optionally 3D spatialized).
   */
  public playSplashBoing(worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 0.95);
    const now = getSafeCurrentTime(ctx);

    // Cartoon elastic spring boing oscillator with oscillating pitch bends
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(155, now);
    osc.frequency.exponentialRampToValueAtTime(560, now + 0.09);
    osc.frequency.exponentialRampToValueAtTime(245, now + 0.19);
    osc.frequency.exponentialRampToValueAtTime(485, now + 0.29);
    osc.frequency.exponentialRampToValueAtTime(310, now + 0.42);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.32, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.44);

    osc.connect(gain);
    gain.connect(master);
    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // Safe cleanup in restricted environments
      }
    };
    osc.start(now);
    osc.stop(now + 0.45);

    // Subtle sine harmonic shimmer for spring resonance
    this.playTone(ctx, master, "sine", 310, 740, 0.22, 0.14, now + 0.01);
    // Water splash + comical bubble plops
    this.playFilteredNoise(ctx, master, "bandpass", 1600, 520, 0.28, 0.22, 1.3, now + 0.02);
    this.playTone(ctx, master, "sine", 340, 690, 0.085, 0.15, now + 0.12);
    this.playTone(ctx, master, "sine", 430, 860, 0.08, 0.13, now + 0.22);
  }

  /**
   * Synthesized cartoon slapstick knockout sound effects for all 6 rotating 3D KO scenarios.
   * Fully headless-safe when WebAudio is unavailable.
   */
  public playKoComedySfx(scenario: KoScenarioId, worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 2.1);
    const now = getSafeCurrentTime(ctx);

    this.duckMusic(0.28, 1.4, "sting");

    switch (scenario) {
      case "stratosphere_yeet": {
        // Rising cartoon slide-whistle + wind whoosh + sky-star DING!
        this.playTone(ctx, master, "sine", 320, 2400, 0.92, 0.26, now);
        this.playTone(ctx, master, "triangle", 640, 3600, 0.85, 0.12, now + 0.02);
        this.playFilteredNoise(ctx, master, "bandpass", 700, 2600, 0.86, 0.18, 1.8, now);
        // Crisp 4-point cartoon twinkle star chime
        this.playTone(ctx, master, "sine", 2093, 2093, 0.42, 0.26, now + 0.98);
        this.playTone(ctx, master, "sine", 3136, 3136, 0.36, 0.18, now + 1.0);
        this.playTone(ctx, master, "sine", 4186, 4186, 0.32, 0.12, now + 1.02);
        return;
      }
      case "anvil_pancake": {
        // Falling cartoon whistle + heavy metallic iron anvil clang + 3 dizzy-star twitters
        this.playTone(ctx, master, "sine", 1650, 260, 0.4, 0.24, now);
        // Impact clang
        this.playTone(ctx, master, "sine", 130, 36, 0.34, 0.42, now + 0.42);
        this.playFilteredTone(ctx, master, "square", 620, 595, 0.42, 0.18, "bandpass", 620, 600, 4.0, now + 0.42);
        this.playFilteredTone(ctx, master, "triangle", 985, 960, 0.38, 0.16, "bandpass", 985, 950, 5.0, now + 0.42);
        this.playFilteredTone(ctx, master, "square", 1490, 1460, 0.32, 0.12, "bandpass", 1490, 1440, 5.5, now + 0.42);
        this.playTone(ctx, master, "sine", 2310, 2240, 0.26, 0.1, now + 0.43);
        this.playFilteredNoise(ctx, master, "bandpass", 1800, 540, 0.22, 0.24, 1.5, now + 0.42);
        // Orbiting dizzy-star chirps
        this.playTone(ctx, master, "sine", 1280, 1760, 0.11, 0.14, now + 0.68);
        this.playTone(ctx, master, "sine", 1420, 1920, 0.11, 0.13, now + 0.86);
        this.playTone(ctx, master, "sine", 1560, 2080, 0.12, 0.13, now + 1.04);
        return;
      }
      case "ufo_abduction": {
        // Sci-fi UFO theremin wobble + tractor hum + warp-out zip
        const wobbleOsc = ctx.createOscillator();
        const wobbleGain = ctx.createGain();
        wobbleOsc.type = "sine";
        wobbleOsc.frequency.setValueAtTime(520, now);
        wobbleOsc.frequency.linearRampToValueAtTime(860, now + 0.16);
        wobbleOsc.frequency.linearRampToValueAtTime(560, now + 0.32);
        wobbleOsc.frequency.linearRampToValueAtTime(920, now + 0.5);
        wobbleOsc.frequency.linearRampToValueAtTime(610, now + 0.68);
        wobbleOsc.frequency.linearRampToValueAtTime(980, now + 0.88);
        wobbleOsc.frequency.linearRampToValueAtTime(660, now + 1.05);
        wobbleGain.gain.setValueAtTime(0.001, now);
        wobbleGain.gain.linearRampToValueAtTime(0.22, now + 0.08);
        wobbleGain.gain.exponentialRampToValueAtTime(0.001, now + 1.08);
        wobbleOsc.connect(wobbleGain);
        wobbleGain.connect(master);
        wobbleOsc.onended = () => {
          try {
            wobbleOsc.disconnect();
            wobbleGain.disconnect();
          } catch {
            // Safe cleanup
          }
        };
        wobbleOsc.start(now);
        wobbleOsc.stop(now + 1.1);

        // Eerie low tractor beam hum
        this.playFilteredTone(ctx, master, "sawtooth", 160, 280, 1.0, 0.16, "lowpass", 320, 680, 3.0, now + 0.04);
        // Warp-out zip!
        this.playTone(ctx, master, "sine", 420, 2800, 0.26, 0.24, now + 1.08);
        this.playFilteredNoise(ctx, master, "highpass", 1800, 4200, 0.24, 0.18, 1.4, now + 1.08);
        return;
      }
      case "balloon_deflate": {
        // Rubbery inflation squeak + chaotic raspberry deflate sputters + tiny pop
        this.playTone(ctx, master, "sine", 240, 520, 0.2, 0.18, now);
        const sputters: ReadonlyArray<readonly [number, number, number, number]> = [
          [0.24, 380, 95, 0.14],
          [0.4, 460, 110, 0.15],
          [0.57, 340, 82, 0.14],
          [0.73, 510, 130, 0.15],
          [0.9, 320, 80, 0.16],
        ];
        for (const [offset, startHz, endHz, dur] of sputters) {
          this.playFilteredTone(
            ctx,
            master,
            "sawtooth",
            startHz,
            endHz,
            dur,
            0.2,
            "lowpass",
            980,
            260,
            2.4,
            now + offset,
          );
          this.playFilteredNoise(
            ctx,
            master,
            "bandpass",
            1450,
            520,
            dur * 0.85,
            0.14,
            2.2,
            now + offset,
          );
        }
        this.playTone(ctx, master, "sine", 680, 180, 0.09, 0.22, now + 1.14);
        return;
      }
      case "spring_ejector": {
        // Giant coiled brass spring boing + surrender flag piccolo flourish
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(125, now);
        osc.frequency.exponentialRampToValueAtTime(640, now + 0.08);
        osc.frequency.exponentialRampToValueAtTime(205, now + 0.17);
        osc.frequency.exponentialRampToValueAtTime(580, now + 0.26);
        osc.frequency.exponentialRampToValueAtTime(255, now + 0.36);
        osc.frequency.exponentialRampToValueAtTime(490, now + 0.45);
        osc.frequency.exponentialRampToValueAtTime(310, now + 0.56);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.32, now + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.58);
        osc.connect(gain);
        gain.connect(master);
        osc.onended = () => {
          try {
            osc.disconnect();
            gain.disconnect();
          } catch {
            // Safe cleanup
          }
        };
        osc.start(now);
        osc.stop(now + 0.6);

        this.playFilteredTone(ctx, master, "sawtooth", 520, 1180, 0.34, 0.14, "bandpass", 780, 1620, 3.0, now + 0.02);
        // Cheeky white surrender flag pop + piccolo trill
        this.playTone(ctx, master, "sine", 420, 880, 0.08, 0.18, now + 0.86);
        this.playTone(ctx, master, "sine", 880, 1320, 0.18, 0.16, now + 0.94);
        return;
      }
      case "rubber_ducky_float": {
        // Splash + playful rubber-ducky double-squeak + cheerful water bubbles
        this.playFilteredNoise(ctx, master, "bandpass", 1550, 440, 0.28, 0.24, 1.3, now);
        // First squeak
        this.playFilteredTone(ctx, master, "sawtooth", 760, 1480, 0.12, 0.22, "bandpass", 1200, 2100, 4.5, now + 0.14);
        this.playFilteredTone(ctx, master, "triangle", 1480, 940, 0.11, 0.18, "bandpass", 1900, 1250, 4.2, now + 0.24);
        // Second squeak
        this.playFilteredTone(ctx, master, "sawtooth", 820, 1560, 0.12, 0.22, "bandpass", 1280, 2240, 4.5, now + 0.42);
        this.playFilteredTone(ctx, master, "triangle", 1560, 980, 0.11, 0.18, "bandpass", 2000, 1300, 4.2, now + 0.52);
        // Water bubble plops
        this.playTone(ctx, master, "sine", 360, 720, 0.09, 0.16, now + 0.68);
        this.playTone(ctx, master, "sine", 460, 920, 0.09, 0.15, now + 0.82);
        return;
      }
    }
  }

  /**
   * Sweeping dramatic red-alert warning siren klaxon for Acorn Nuke & Final-Round Overdrive (routed to uiBus).
   */
  public playNukeKlaxon(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = getSafeCurrentTime(ctx);

    this.mixGraph?.triggerDuck(-4.8, 0.72, 0.52, "sting");

    for (let cycle = 0; cycle < 2; cycle++) {
      const start = now + cycle * 0.5;
      // Rising siren sweep
      this.playFilteredTone(
        ctx,
        ui,
        "sawtooth",
        360,
        880,
        0.26,
        0.19,
        "bandpass",
        980,
        1850,
        2.1,
        start,
      );
      this.playTone(ctx, ui, "triangle", 180, 440, 0.26, 0.12, start);
      // Falling siren sweep
      this.playFilteredTone(
        ctx,
        ui,
        "sawtooth",
        880,
        390,
        0.22,
        0.17,
        "bandpass",
        1850,
        920,
        2.0,
        start + 0.25,
      );
      // Urgent sub warning pulse
      this.playTone(ctx, ui, "sine", 86, 52, 0.22, 0.24, start);
    }
  }

  /**
   * Rising hyped stadium power-up fanfare scaled in intensity with round (1..5),
   * routed to crisp `uiBus` with -4.8 to -5.6 dB sidechain music ducking.
   */
  public playOverdriveAlert(round: number): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = getSafeCurrentTime(ctx);

    const safeRound = clamp(Number.isFinite(round) ? Math.round(round) : 1, 1, 5);
    const intensity = 0.72 + (safeRound - 1) * 0.12;
    this.mixGraph?.triggerDuck(-(4.8 + (safeRound - 1) * 0.2), 0.55, 0.58, "overdrive");

    // Rising stadium power-up arpeggio; later rounds add higher harmonic climb & extra impact layers
    const baseNotes = [392.0, 493.88, 587.33, 783.99];
    const extraNotes =
      safeRound >= 5
        ? [987.77, 1174.66]
        : safeRound >= 3
          ? [987.77]
          : [];
    const notes = [...baseNotes, ...extraNotes];

    for (let i = 0; i < notes.length; i++) {
      const freq = notes[i];
      if (freq === undefined) continue;
      const start = now + i * 0.085;
      const isFinal = i === notes.length - 1;
      const dur = isFinal ? 0.42 : 0.16;

      this.playFilteredTone(
        ctx,
        ui,
        "sawtooth",
        freq,
        freq * 1.008,
        dur,
        0.13 * intensity,
        "lowpass",
        1600 + safeRound * 320,
        1100 + safeRound * 220,
        1.5,
        start,
      );
      this.playTone(ctx, ui, "triangle", freq * 0.5, freq * 0.502, dur, 0.12 * intensity, start);

      if (safeRound >= 2 && isFinal) {
        // Octave hype sheen on climax chord
        this.playTone(ctx, ui, "sine", freq * 2, freq * 2.01, 0.36, 0.09 * intensity, start);
      }
    }

    // Stadium bass drop punch + crowd-hype air whoosh scaled with round
    const climaxOffset = (notes.length - 1) * 0.085;
    this.playTone(ctx, ui, "sine", 110 + safeRound * 8, 42, 0.36, 0.26 * intensity, now + climaxOffset);
    this.playFilteredNoise(
      ctx,
      ui,
      "bandpass",
      1100 + safeRound * 240,
      2800,
      0.34,
      0.16 * intensity,
      1.1,
      now,
    );

    if (safeRound >= 4) {
      // Extra cosmic/apocalyptic shimmer layer for Round 4-5 super-weapons
      this.playTone(ctx, ui, "sawtooth", 587.33, 1174.66, 0.32, 0.11, now + climaxOffset * 0.5);
    }
  }

  /**
   * Procedural rope-bridge collapse foley on 3D `worldBus`:
   * taut hemp rope tension creak & snap twang + snapping oak timbers + cascading wood planks.
   */
  public playBridgeCreakAndSnap(pos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const world = this.createSpatialOutput(pos, 1.85);
    const now = getSafeCurrentTime(ctx);
    const seq = this.sfxVariationSeq++;
    const pitchVar = 1 + deterministicJitter(0x42524447, seq, 0.06);

    // 1. Taut hemp rope tension groan + sudden snap twang
    this.playFilteredTone(
      ctx,
      world,
      "sawtooth",
      148 * pitchVar,
      285 * pitchVar,
      0.19,
      0.14,
      "bandpass",
      380,
      980,
      4.2,
      now,
    );
    this.playTone(ctx, world, "triangle", 230 * pitchVar, 112 * pitchVar, 0.14, 0.22, now + 0.14);
    this.playTone(ctx, world, "sine", 460 * pitchVar, 255 * pitchVar, 0.11, 0.12, now + 0.145);
    this.playFilteredNoise(ctx, world, "highpass", 3400, 1400, 0.045, 0.24, 1.8, now + 0.14);

    // 2. Snapping oak beams (sharp dry timber cracks + structural thud)
    this.playFilteredNoise(ctx, world, "bandpass", 2950 * pitchVar, 960, 0.065, 0.28, 3.1, now + 0.19);
    this.playTone(ctx, world, "triangle", 320 * pitchVar, 115, 0.11, 0.22, now + 0.195);
    this.playFilteredNoise(ctx, world, "bandpass", 3350 * pitchVar, 1180, 0.06, 0.24, 3.4, now + 0.27);
    this.playTone(ctx, world, "sine", 132 * pitchVar, 46, 0.24, 0.28, now + 0.28);

    // 3. Cascading oak wood planks tumbling into the chasm
    const planks: ReadonlyArray<readonly [number, number, number, number]> = [
      [0.36, 265, 2100, 0.18],
      [0.47, 225, 1750, 0.15],
      [0.6, 195, 1480, 0.13],
      [0.75, 168, 1220, 0.1],
    ];
    for (let i = 0; i < planks.length; i++) {
      const plank = planks[i];
      if (!plank) continue;
      const [offset, toneHz, eqHz, gain] = plank;
      const plankVar = 1 + deterministicJitter(0x504c4e4b, seq * 5 + i, 0.12);
      this.playTone(ctx, world, "triangle", toneHz * plankVar, toneHz * 0.58, 0.085, gain, now + offset);
      this.playFilteredNoise(
        ctx,
        world,
        "bandpass",
        eqHz * plankVar,
        eqHz * 0.42,
        0.07,
        gain * 0.9,
        2.3,
        now + offset,
      );
    }
  }

  /**
   * Dual-bus Retreat Brace lock-in foley:
   * crisp defensive shield chime + brass latch click on isolated `uiBus` + heavy metallic
   * anchor clamp thud on 3D `worldBus`.
   */
  public playRetreatBraceLock(pos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const world = this.createSpatialOutput(pos, 0.9);
    const now = getSafeCurrentTime(ctx);

    // Crisp non-spatial UI/cockpit layer (isolated from cavern reverb & blast saturation)
    this.playFilteredNoise(ctx, ui, "bandpass", 3250, 1650, 0.032, 0.15, 2.6, now);
    this.playTone(ctx, ui, "triangle", 587.33, 594, 0.12, 0.16, now + 0.01);
    this.playTone(ctx, ui, "sine", 880, 888, 0.18, 0.17, now + 0.035);
    this.playTone(ctx, ui, "sine", 1318.5, 1328, 0.22, 0.11, now + 0.065);

    // Subtle grounded 3D world anchor thud + iron clamp clank
    this.playTone(ctx, world, "sine", 158, 46, 0.2, 0.3, now);
    this.playTone(ctx, world, "triangle", 320, 128, 0.11, 0.18, now + 0.006);
    this.playFilteredNoise(ctx, world, "bandpass", 1950, 760, 0.068, 0.16, 2.4, now + 0.008);
  }

  /**
   * Boss telegraph attack warning cue:
   * deep ominous brass war-horn pulse on 3D `worldBus` + sharp tactical ticking radar ring cue on `uiBus`,
   * escalating in urgency across boss phases 1 -> 2 -> 3.
   */
  public playBossTelegraphWarning(pos?: Vec3, phase = 1): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const world = this.createSpatialOutput(pos, 1.85);
    const now = getSafeCurrentTime(ctx);
    const safePhase = clamp(Math.round(Number.isFinite(phase) ? phase : 1), 1, 3);

    this.mixGraph?.triggerDuck(-4.2, 0.38, 0.45, "boss_telegraph");

    // 1. Deep dreadnought brass war-horn pulse on 3D worldBus
    const rootHz = safePhase === 3 ? 69.3 : safePhase === 2 ? 73.42 : 77.78;
    const cutoffPeak = 620 + safePhase * 210;
    this.playFilteredTone(
      ctx,
      world,
      "sawtooth",
      rootHz,
      rootHz * 0.97,
      0.72,
      0.24,
      "lowpass",
      cutoffPeak,
      260,
      1.8,
      now,
    );
    this.playFilteredTone(
      ctx,
      world,
      "sawtooth",
      rootHz * 1.498,
      rootHz * 1.46,
      0.66,
      0.16,
      "lowpass",
      cutoffPeak * 1.15,
      320,
      2.1,
      now + 0.02,
    );
    this.playTone(ctx, world, "sine", rootHz * 0.5, rootHz * 0.48, 0.78, 0.3, now);
    this.playFilteredNoise(ctx, world, "bandpass", 920, 420, 0.32, 0.15, 1.4, now);

    // 2. Piercing tactical ticking radar ring pings on crisp uiBus
    const tickCount = 2 + safePhase; // 3..5 pulses
    const tickSpacing = 0.16 - safePhase * 0.022;
    const tickBaseHz = 1040 + safePhase * 150;
    for (let i = 0; i < tickCount; i++) {
      const t = now + 0.06 + i * tickSpacing;
      const stepHz = tickBaseHz + i * 70;
      this.playTone(ctx, ui, "sine", stepHz, stepHz * 1.03, 0.055, 0.14, t);
      this.playTone(ctx, ui, "triangle", stepHz * 2, stepHz * 2.02, 0.04, 0.055, t);
    }
  }

  /**
   * Boss weakpoint turret destruction foley:
   * heavy bronze armor shatter + pressurized steam hiss on 3D `worldBus` + victory brass stinger on `uiBus`.
   */
  public playBossTurretBreak(pos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const world = this.createSpatialOutput(pos, 2.2);
    const now = getSafeCurrentTime(ctx);

    this.mixGraph?.triggerDuck(-4.8, 0.48, 0.55, "boss_turret");

    // 1. Heavy bronze armor shatter + inharmonic metallic shard rings
    this.playTone(ctx, world, "sine", 138, 34, 0.42, 0.44, now);
    this.playFilteredNoise(ctx, world, "highpass", 3600, 1250, 0.12, 0.34, 1.3, now);
    this.playFilteredNoise(ctx, world, "bandpass", 2400, 820, 0.24, 0.28, 1.9, now + 0.015);
    this.playFilteredTone(ctx, world, "square", 690, 645, 0.32, 0.15, "bandpass", 720, 620, 4.5, now);
    this.playFilteredTone(ctx, world, "triangle", 1165, 1110, 0.28, 0.14, "bandpass", 1200, 1060, 4.8, now + 0.01);
    this.playTone(ctx, world, "sine", 1840, 1720, 0.22, 0.11, now + 0.025);

    // 2. Pressurized boiler steam hiss escaping ruptured turret mount
    this.playFilteredNoise(ctx, world, "bandpass", 3900, 1700, 0.72, 0.24, 1.35, now + 0.12);
    this.playFilteredNoise(ctx, world, "highpass", 4200, 2100, 0.58, 0.16, 1.0, now + 0.16);

    // 3. Heroic 3-note victory brass stinger (D4 -> A4 -> D5) on crisp uiBus
    const stingerNotes: ReadonlyArray<readonly [number, number, number]> = [
      [0.2, 293.66, 0.14],
      [0.32, 440.0, 0.16],
      [0.46, 587.33, 0.42],
    ];
    for (const [offset, freq, dur] of stingerNotes) {
      this.playFilteredTone(
        ctx,
        ui,
        "sawtooth",
        freq,
        freq * 1.006,
        dur,
        0.15,
        "lowpass",
        2100,
        1150,
        1.4,
        now + offset,
      );
      this.playTone(ctx, ui, "triangle", freq * 0.5, freq * 0.502, dur, 0.12, now + offset);
    }
  }

  /**
   * Dreadnought Boss phase-transition roar on 3D `worldBus`:
   * resonant low-brass bellow + deep seismic earth rumble scaling across Phase 1 -> 2 -> 3,
   * with -4.8 to -6.0 dB sidechain music ducking.
   */
  public playBossPhaseRoar(phase: 1 | 2 | 3, pos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const world = this.createSpatialOutput(pos, 2.7);
    const now = getSafeCurrentTime(ctx);
    const safePhase: 1 | 2 | 3 = phase === 3 ? 3 : phase === 2 ? 2 : 1;

    const duckDb = safePhase === 3 ? -6.0 : safePhase === 2 ? -5.4 : -4.8;
    this.mixGraph?.triggerDuck(duckDb, 0.55 + safePhase * 0.15, 0.65, "boss_roar");

    const roarDur = 0.95 + safePhase * 0.24;
    const baseHz = safePhase === 3 ? 51.91 : safePhase === 2 ? 55.0 : 58.27;
    const peakCutoff = 680 + safePhase * 280;

    // 1. Stacked detuned low-brass dreadnought bellow
    this.playFilteredTone(
      ctx,
      world,
      "sawtooth",
      baseHz,
      baseHz * 0.86,
      roarDur,
      0.28,
      "lowpass",
      peakCutoff,
      210,
      2.2,
      now,
    );
    this.playFilteredTone(
      ctx,
      world,
      "sawtooth",
      baseHz * 1.012,
      baseHz * 0.87,
      roarDur,
      0.24,
      "lowpass",
      peakCutoff * 1.1,
      240,
      2.0,
      now + 0.015,
    );
    // Phase 2 & 3 add menacing brass fifth / overblown tritone bite
    if (safePhase >= 2) {
      const interval = safePhase === 3 ? 1.414 : 1.498;
      this.playFilteredTone(
        ctx,
        world,
        "sawtooth",
        baseHz * 2 * interval,
        baseHz * 1.85 * interval,
        roarDur * 0.85,
        0.16,
        "bandpass",
        980 + safePhase * 260,
        340,
        2.6,
        now + 0.04,
      );
    }
    if (safePhase === 3) {
      // Apex phase 3 metallic dreadnought shriek harmonic
      this.playFilteredTone(
        ctx,
        world,
        "sawtooth",
        baseHz * 4,
        baseHz * 3.4,
        roarDur * 0.72,
        0.13,
        "bandpass",
        1850,
        620,
        3.2,
        now + 0.07,
      );
    }

    // 2. Seismic earth rumble + falling cavern gravel tremor
    this.playTone(ctx, world, "sine", 84, 24, roarDur * 1.08, 0.48, now);
    this.playFilteredNoise(ctx, world, "lowpass", 420, 88, roarDur * 1.15, 0.36, 0.85, now);
    this.playFilteredNoise(ctx, world, "bandpass", 1350, 440, 0.42, 0.16, 1.5, now + 0.16);
  }

  /**
   * Hollow rock echo transient on 3D `worldBus` when critters or shells plunge into subterranean caves.
   */
  public playCavernEchoDrop(pos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const world = this.createSpatialOutput(pos, 1.9);
    const now = getSafeCurrentTime(ctx);
    const seq = this.sfxVariationSeq++;
    const pitchVar = 1 + deterministicJitter(0x43415645, seq, 0.07);

    // 1. Initial hollow cave plunge thud + wet stone slap
    this.playTone(ctx, world, "sine", 285 * pitchVar, 102 * pitchVar, 0.24, 0.28, now);
    this.playFilteredNoise(ctx, world, "bandpass", 1480 * pitchVar, 420, 0.11, 0.22, 2.6, now);

    // 2. Diminishing multi-tap hollow cavern wall reflections (progressively darker EQ)
    const taps: ReadonlyArray<readonly [number, number, number, number]> = [
      [0.14, 210, 1080, 0.16],
      [0.31, 175, 760, 0.1],
      [0.52, 148, 520, 0.06],
    ];
    for (const [delaySec, toneHz, filterHz, gain] of taps) {
      this.playTone(ctx, world, "sine", toneHz * pitchVar, toneHz * 0.65, 0.18, gain, now + delaySec);
      this.playFilteredNoise(
        ctx,
        world,
        "bandpass",
        filterHz * pitchVar,
        filterHz * 0.45,
        0.13,
        gain * 0.85,
        2.8,
        now + delaySec,
      );
    }

    // 3. Resonant subterranean water droplet tail
    this.playTone(ctx, world, "sine", 940 * pitchVar, 1420 * pitchVar, 0.065, 0.08, now + 0.36);
  }

  /** Release WebAudio resources (including StudioMixGraph, MusicEngine, continuous voices, and spatial panners) and silence all future calls. */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.stopProjectileFlight();
    this.stopChargeTension();
    for (const timer of this.pannerCleanupTimers) {
      clearTimeout(timer);
    }
    this.pannerCleanupTimers.clear();
    for (const panner of this.activePanners) {
      try {
        panner.disconnect();
      } catch {
        // Safe cleanup in restricted environments
      }
    }
    this.activePanners.clear();

    for (const player of Array.from(this.announcerPlayers)) {
      player.dispose?.();
    }
    this.announcerPlayers.clear();
    this.music.dispose();

    const graph = this.mixGraph;
    const ctx = this.ctx;
    this.mixGraph = null;
    this.ctx = null;
    this.listenerPos = null;
    this.listenerVel = null;
    this.noiseBuffer = null;

    graph?.dispose();

    if (ctx && typeof ctx.close === "function") {
      try {
        void ctx.close().catch(() => undefined);
      } catch {
        // Safe cleanup in restricted environments
      }
    }
  }

  private canCreateAudioContext(): boolean {
    if (this.ctx !== null || this.unlockedByGesture) {
      return true;
    }
    if (typeof navigator !== "undefined" && "userActivation" in navigator) {
      const activation = navigator.userActivation as
        | { hasBeenActive?: boolean }
        | null
        | undefined;
      if (activation && typeof activation.hasBeenActive === "boolean") {
        return activation.hasBeenActive;
      }
    }
    return true;
  }

  private ensureContext(): AudioContext | null {
    if (this.disposed) {
      return null;
    }
    if (!this.ctx) {
      if (!this.canCreateAudioContext()) {
        return null;
      }
      const Ctor = getAudioContextCtor();
      if (!Ctor) {
        return null;
      }
      try {
        const ctx = new Ctor();
        const mixGraph = new StudioMixGraph(ctx, {
          masterVolume: this.masterVolume,
          sfxVolume: this.sfxVolume,
          uiVolume: this.uiVolume,
          ambienceVolume: this.ambienceVolume,
          dynamicRangePreset: this.audioDynamicRange,
          muted: this.muted,
        });
        this.ctx = ctx;
        this.mixGraph = mixGraph;
        this.syncMusicBusVolume();
        if (this.subterraneanEnclosed > 0.01) {
          mixGraph.setCavernWet(this.subterraneanEnclosed);
        }
      } catch {
        return null;
      }
    }

    if (this.ctx.state === "suspended" && typeof this.ctx.resume === "function") {
      try {
        void this.ctx.resume().catch(() => undefined);
      } catch {
        // Ignore resume rejection prior to gesture
      }
    }

    return this.ctx;
  }

  private applyBusLevels(): void {
    this.mixGraph?.setLevels({
      masterVolume: this.masterVolume,
      sfxVolume: this.sfxVolume,
      uiVolume: this.uiVolume,
      ambienceVolume: this.ambienceVolume,
      dynamicRangePreset: this.audioDynamicRange,
      muted: this.muted,
    });
  }

  private syncMusicBusVolume(): void {
    this.music.setUserVolume(clamp(this.masterVolume * this.musicVolume, 0, 1));
  }

  private syncAnnouncerBusVolume(): void {
    const effective = clamp(this.masterVolume * this.announcerVolume, 0, 1);
    for (const player of this.announcerPlayers) {
      player.setVolume?.(effective);
    }
  }

  private scheduleSpatialCleanup(
    trackedNodes: readonly AudioNode[],
    releaseAfterSec: number,
  ): void {
    if (trackedNodes.length === 0) {
      return;
    }
    for (const n of trackedNodes) {
      this.activePanners.add(n);
    }
    const releaseMs = Math.max(250, Math.round((releaseAfterSec + 0.15) * 1000));
    const timer = setTimeout(() => {
      this.pannerCleanupTimers.delete(timer);
      for (const n of trackedNodes) {
        this.activePanners.delete(n);
        try {
          n.disconnect();
        } catch {
          // Safe cleanup in restricted environments
        }
      }
    }, releaseMs);
    this.pannerCleanupTimers.add(timer);
  }

  /**
   * Create a 3D HRTF positioned WebAudio PannerNode + smooth distance air-absorption low-pass EQ
   * routed into `worldBus` (`worldInput`) when spatial audio is enabled and `worldPos` is provided.
   */
  private createSpatialOutput(worldPos?: Vec3, releaseAfterSec = 1.8): AudioNode {
    const graph = this.mixGraph;
    const fallback = graph?.worldInput ?? graph?.worldBus;
    if (!graph || !fallback) {
      return fallback as AudioNode;
    }
    const spatial = graph.createSpatialVoiceBus(worldPos, this.listenerPos, {
      spatialEnabled: this.spatialAudioEnabled,
    });
    if (!spatial) {
      return fallback;
    }
    if (spatial.nodes.length > 0) {
      this.scheduleSpatialCleanup(spatial.nodes, releaseAfterSec);
    }
    return spatial.input;
  }

  private ensureReady(): {
    ctx: AudioContext;
    master: AudioNode;
    world: AudioNode;
    ui: AudioNode;
  } | null {
    if (this.disposed || this.muted) {
      return null;
    }
    const ctx = this.ensureContext();
    const graph = this.mixGraph;
    const world = graph?.worldInput ?? graph?.worldBus ?? null;
    const ui = graph?.uiBus ?? world;
    if (!ctx || !world || !ui) {
      return null;
    }

    if (!this.musicAutoStarted) {
      this.musicAutoStarted = true;
      this.music.start();
    }

    this.triggeredSfxCount += 1;
    return { ctx, master: world, world, ui };
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    const buffer = createWhiteNoiseBuffer(ctx, 2.0, 0x51a9c3);
    if (buffer) {
      this.noiseBuffer = buffer;
    }
    return buffer;
  }

  private playTone(
    ctx: AudioContext,
    master: AudioNode,
    type: OscillatorType,
    startFreq: number,
    endFreq: number,
    durationSec: number,
    peakGain: number,
    startTime: number,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, startFreq), startTime);
    osc.frequency.exponentialRampToValueAtTime(
      Math.max(20, endFreq),
      startTime + Math.max(0.01, durationSec),
    );

    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(
      clamp(peakGain, 0.005, 0.8),
      startTime + Math.min(0.015, durationSec * 0.25),
    );
    gain.gain.exponentialRampToValueAtTime(
      0.001,
      startTime + Math.max(0.015, durationSec),
    );

    osc.connect(gain);
    gain.connect(master);
    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // Safe cleanup in restricted environments
      }
    };
    osc.start(startTime);
    osc.stop(startTime + durationSec + 0.01);
  }

  private playFilteredTone(
    ctx: AudioContext,
    master: AudioNode,
    type: OscillatorType,
    startFreq: number,
    endFreq: number,
    durationSec: number,
    peakGain: number,
    filterType: BiquadFilterType,
    cutoffStart: number,
    cutoffEnd: number,
    q: number,
    startTime: number,
  ): void {
    const safeDur = Math.max(0.02, durationSec);
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, startFreq), startTime);
    osc.frequency.exponentialRampToValueAtTime(
      Math.max(20, endFreq),
      startTime + safeDur,
    );

    filter.type = filterType;
    filter.Q.value = Math.max(0.1, q);
    filter.frequency.setValueAtTime(Math.max(40, cutoffStart), startTime);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(40, cutoffEnd),
      startTime + safeDur,
    );

    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(
      clamp(peakGain, 0.005, 0.8),
      startTime + Math.min(0.02, safeDur * 0.25),
    );
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + safeDur);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    osc.onended = () => {
      try {
        osc.disconnect();
        filter.disconnect();
        gain.disconnect();
      } catch {
        // Safe cleanup in restricted environments
      }
    };
    osc.start(startTime);
    osc.stop(startTime + safeDur + 0.015);
  }

  private playFilteredNoise(
    ctx: AudioContext,
    master: AudioNode,
    filterType: BiquadFilterType,
    startFreq: number,
    endFreq: number,
    durationSec: number,
    peakGain: number,
    q: number,
    startTime: number,
  ): void {
    const buffer = this.getNoiseBuffer(ctx);
    if (!buffer) return;

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(Math.max(40, startFreq), startTime);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(40, endFreq),
      startTime + Math.max(0.02, durationSec),
    );

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(
      clamp(peakGain, 0.005, 0.8),
      startTime + Math.min(0.018, durationSec * 0.2),
    );
    gain.gain.exponentialRampToValueAtTime(
      0.001,
      startTime + Math.max(0.02, durationSec),
    );

    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    src.onended = () => {
      try {
        src.disconnect();
        filter.disconnect();
        gain.disconnect();
      } catch {
        // Safe cleanup in restricted environments
      }
    };
    // Stagger offset into the 2s loop so simultaneous multi-layer blasts never comb-filter
    const bufDur =
      Number.isFinite(buffer.duration) && buffer.duration > 0.1
        ? buffer.duration
        : 2.0;
    const offsetSec = this.noiseOffsetSec % bufDur;
    this.noiseOffsetSec = (this.noiseOffsetSec + 0.371) % bufDur;
    src.start(startTime, offsetSec);
    src.stop(startTime + durationSec + 0.01);
  }

  /**
   * Play tactile AAA dopamine reward chimes & fanfares for Siege Forge tempering,
   * War Chest unsealing, Talent unlocks, Bounty claims, Victory Star slams, Level-Ups, and Combat Combos.
   */
  public playDopamineFanfare(
    kind: "forge" | "chest" | "talent" | "bounty" | "star" | "levelup" | "combo",
    comboLevel = 1,
  ): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = getSafeCurrentTime(ctx);

    if (kind === "forge") {
      // Metallic anvil strike + shimmering warm fifth resonance (Mk.4/Mk.5 Masterwork double-strike chord!)
      const isMasterwork = comboLevel >= 4;
      const rootHz = isMasterwork ? 659.25 : 523.25;
      this.playFilteredTone(ctx, ui, "triangle", 1180, 920, 0.22, 0.24, "bandpass", 2400, 1400, 4.5, now);
      this.playFilteredTone(ctx, ui, "sine", rootHz, rootHz * 1.5, 0.34, 0.16, "lowpass", 2800, 1200, 1.2, now + 0.04);
      this.playFilteredNoise(ctx, ui, "highpass", 2800, 1600, 0.08, 0.14, 1.5, now);
      if (isMasterwork) {
        // Heroic second hammer ring + radiant major-9th mythic shimmer
        this.playFilteredTone(ctx, ui, "triangle", 1480, 1180, 0.26, 0.22, "bandpass", 3100, 1650, 4.2, now + 0.13);
        this.playFilteredTone(ctx, ui, "sine", rootHz * 1.5, rootHz * 2.0, 0.42, 0.15, "lowpass", 3800, 1800, 1.1, now + 0.16);
        this.playFilteredTone(ctx, ui, "triangle", rootHz * 2.25, rootHz * 2.26, 0.36, 0.09, "lowpass", 4400, 2200, 1.2, now + 0.21);
      }
      return;
    }

    if (kind === "chest") {
      // Rising crystalline harp arpeggio + triumphant gold chord burst
      const notes = [392.0, 493.88, 587.33, 783.99, 987.77, 1174.66];
      notes.forEach((hz, idx) => {
        this.playFilteredTone(
          ctx,
          ui,
          "triangle",
          hz,
          hz * 1.005,
          0.32,
          0.14,
          "lowpass",
          3600,
          1600,
          1.4,
          now + idx * 0.055,
        );
      });
      this.playFilteredTone(ctx, ui, "sawtooth", 196.0, 196.0, 0.55, 0.12, "lowpass", 900, 520, 1.1, now + 0.22);
      return;
    }

    if (kind === "levelup") {
      // Heroic ascending brass triad fanfare
      const triad = [329.63, 440.0, 554.37, 659.25, 880.0];
      triad.forEach((hz, idx) => {
        this.playFilteredTone(
          ctx,
          ui,
          "sawtooth",
          hz,
          hz,
          idx === triad.length - 1 ? 0.58 : 0.2,
          0.13,
          "lowpass",
          2400,
          1200,
          1.3,
          now + idx * 0.075,
        );
      });
      return;
    }

    if (kind === "star") {
      const pitch = 587.33 * Math.pow(1.122, Math.max(0, Math.min(4, comboLevel - 1)));
      this.playFilteredTone(ctx, ui, "triangle", pitch, pitch * 1.02, 0.26, 0.2, "lowpass", 3200, 1400, 1.5, now);
      this.playFilteredTone(ctx, ui, "sine", pitch * 0.5, pitch * 0.5, 0.14, 0.16, "lowpass", 600, 260, 1.0, now);
      return;
    }

    if (kind === "combo") {
      // Rising D-major pentatonic chime ladder with shimmering 5th & octave flourish on 2x/3x+ chains
      const pentatonicSteps = [0, 2, 4, 7, 9, 12, 14, 16];
      const stepIdx = Math.max(
        0,
        Math.min(pentatonicSteps.length - 1, Math.floor(comboLevel) - 1),
      );
      const semitone = pentatonicSteps[stepIdx] ?? 0;
      const baseHz = 587.33 * Math.pow(2, semitone / 12);
      this.playFilteredTone(
        ctx,
        ui,
        "triangle",
        baseHz,
        baseHz * 1.015,
        0.2,
        0.145,
        "lowpass",
        3400,
        1800,
        1.2,
        now,
      );
      if (comboLevel >= 2) {
        this.playFilteredTone(
          ctx,
          ui,
          "sine",
          baseHz * 1.498,
          baseHz * 1.505,
          0.22,
          0.085,
          "lowpass",
          4200,
          2100,
          1.1,
          now + 0.028,
        );
      }
      if (comboLevel >= 3) {
        this.playFilteredTone(
          ctx,
          ui,
          "triangle",
          baseHz * 2.0,
          baseHz * 2.01,
          0.26,
          0.072,
          "lowpass",
          4800,
          2400,
          1.2,
          now + 0.056,
        );
      }
      return;
    }

    // talent / bounty crisp major-9th chime
    const notes = kind === "bounty" ? [523.25, 659.25, 783.99, 1046.5] : [440.0, 554.37, 659.25, 880.0];
    notes.forEach((hz, idx) => {
      this.playFilteredTone(
        ctx,
        ui,
        "sine",
        hz,
        hz,
        0.24,
        0.13,
        "lowpass",
        2800,
        1400,
        1.1,
        now + idx * 0.048,
      );
    });
  }

  /**
   * Play a rolling stormfront distant thunder rumble synchronized to lightning flashes.
   */
  public playStormThunder(intensity = 0.85): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, world } = ready;
    const now = getSafeCurrentTime(ctx);
    const scale = clamp(Number.isFinite(intensity) ? intensity : 0.85, 0.2, 1.0);
    // Initial distant sky crackle followed by deep rolling sub-bass cloud rumble
    this.playFilteredNoise(ctx, world, "bandpass", 620, 140, 0.32, 0.14 * scale, 1.4, now);
    this.playFilteredNoise(ctx, world, "lowpass", 190, 58, 1.65, 0.22 * scale, 0.9, now + 0.08);
    this.playFilteredTone(ctx, world, "sine", 68, 36, 1.15, 0.15 * scale, "lowpass", 140, 62, 1.0, now + 0.06);
  }

  /**
   * Play an ultra-subtle warm wood-ember hearth crackle for the Lobby Campfire Diorama.
   */
  public playHearthCrackle(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, world } = ready;
    const now = getSafeCurrentTime(ctx);
    const freqJitter =
      2150 * (1 + deterministicJitter(0x48454152, this.sfxVariationSeq++, 0.34));
    this.playFilteredNoise(
      ctx,
      world,
      "bandpass",
      freqJitter,
      freqJitter * 0.65,
      0.036,
      0.032,
      5.2,
      now,
    );
  }

  /**
   * Play a crisp diegetic walkie-talkie squelch + species radio chirp when a story character
   * speaks on the Campaign Radio Comlink (distinguishing Vanguard allies vs intercepted Ironback channels).
   */
  public playRadioTransmission(species: SpeciesId, isEnemy = false): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = getSafeCurrentTime(ctx);

    // Brief walkie-talkie static squelch transient
    this.playFilteredNoise(
      ctx,
      ui,
      "bandpass",
      isEnemy ? 1650 : 2350,
      isEnemy ? 920 : 1450,
      0.038,
      0.055,
      3.4,
      now,
    );
    if (isEnemy) {
      // Intercepted enemy Ironback minor descending alert chirp
      this.playTone(ctx, ui, "sawtooth", 523.25, 493.88, 0.055, 0.055, now + 0.014);
      this.playTone(ctx, ui, "triangle", 392.0, 349.23, 0.075, 0.06, now + 0.064);
    } else {
      // Friendly Vanguard ascending brass comlink chirp
      this.playTone(ctx, ui, "triangle", 783.99, 880.0, 0.048, 0.055, now + 0.012);
      this.playTone(ctx, ui, "sine", 1046.5, 1174.66, 0.062, 0.05, now + 0.055);
    }
    this.playSpeciesBark(species, isEnemy ? "emote" : "turn");
  }

  /**
   * Play a monumental Ironback Dreadnought brass & tectonic war-horn stinger when
   * a boss shifts into Phase 2 or Phase 3 Maximum Overdrive.
   */
  public playBossPhaseHorn(phase: number): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, world } = ready;
    const now = getSafeCurrentTime(ctx);
    const isOverdrive = phase >= 3;
    const rootHz = isOverdrive ? 65.41 : 73.42; // C2 (Phase 3) vs D2 (Phase 2)

    // Layered detuned heavy brass war-horn blast
    this.playFilteredTone(
      ctx,
      world,
      "sawtooth",
      rootHz,
      rootHz * 0.96,
      isOverdrive ? 1.15 : 0.88,
      isOverdrive ? 0.22 : 0.17,
      "lowpass",
      isOverdrive ? 640 : 480,
      190,
      1.6,
      now,
    );
    this.playFilteredTone(
      ctx,
      world,
      "sawtooth",
      rootHz * 1.503,
      rootHz * 1.46,
      isOverdrive ? 1.05 : 0.82,
      isOverdrive ? 0.14 : 0.11,
      "lowpass",
      980,
      280,
      1.4,
      now + 0.03,
    );
    // Deep sub-octave pressure drop + metallic iron anvil resonance
    this.playTone(ctx, world, "sine", rootHz * 0.5, rootHz * 0.42, 0.95, 0.24, now);
    this.playFilteredNoise(
      ctx,
      world,
      "bandpass",
      isOverdrive ? 1280 : 940,
      360,
      0.24,
      0.16,
      4.2,
      now,
    );
  }

  /**
   * Play a natural diegetic island breeze swell when crosswind shifts notably between turns,
   * giving players instant auditory awareness of fresh wind conditions.
   */
  public playWindShiftBreeze(windSpeed: number): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, world } = ready;
    const now = getSafeCurrentTime(ctx);
    const norm = clamp(Number.isFinite(windSpeed) ? windSpeed / 4.0 : 0.4, 0.15, 1.0);
    const peakHz = 420 + norm * 520;
    this.playFilteredNoise(
      ctx,
      world,
      "bandpass",
      peakHz * 0.55,
      peakHz,
      0.34,
      0.042 + norm * 0.045,
      2.6,
      now,
    );
    this.playFilteredNoise(
      ctx,
      world,
      "bandpass",
      peakHz,
      peakHz * 0.45,
      0.42,
      0.032 + norm * 0.035,
      2.2,
      now + 0.24,
    );
  }

  /**
   * Play a crisp two-partial crystalline brass bell ping when a player's charge gauge
   * enters the golden 82%-90% Sweet-Spot Launch Window (+10% DMG), enabling timing by ear.
   */
  public playSweetSpotPing(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = getSafeCurrentTime(ctx);
    this.playFilteredTone(
      ctx,
      ui,
      "sine",
      1046.5,
      1056.0,
      0.16,
      0.095,
      "lowpass",
      3200,
      1800,
      1.1,
      now,
    );
    this.playFilteredTone(
      ctx,
      ui,
      "triangle",
      1567.98,
      1575.0,
      0.14,
      0.052,
      "lowpass",
      3600,
      2000,
      1.2,
      now + 0.018,
    );
  }

  /**
   * Play a subtle warm twin heartbeat pulse when a player's turn begins at critical vitality
   * (<= 30% HP), heightening clutch comeback tension without fatiguing the ear.
   */
  public playCriticalVitalityPulse(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, ui } = ready;
    const now = getSafeCurrentTime(ctx);
    // First beat ("lub")
    this.playFilteredTone(
      ctx,
      ui,
      "sine",
      66,
      44,
      0.13,
      0.115,
      "lowpass",
      220,
      110,
      1.4,
      now,
    );
    // Second beat ("dub")
    this.playFilteredTone(
      ctx,
      ui,
      "sine",
      56,
      38,
      0.15,
      0.088,
      "lowpass",
      195,
      95,
      1.3,
      now + 0.175,
    );
  }
}
