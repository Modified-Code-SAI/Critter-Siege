import { clamp } from "@critter/shared";
import type {
  GadgetId,
  ImpactKind,
  SpeciesId,
  ThemeId,
  Vec3,
} from "@critter/shared";
import type { AnnouncerAudioPlayer } from "./announcer.js";
import {
  createWhiteNoiseBuffer,
  getAudioContextCtor,
  getSafeCurrentTime,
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

const BASE_SFX_GAIN = 0.45;
const SUBTERRANEAN_ECHO_MAX_WET = 0.28;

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
 * Lazily initializes AudioContext on first playback and safely no-ops when
 * muted, disposed, or running headless without WebAudio support.
 */
export class SynthAudio {
  private ctx: AudioContext | null = null;
  private sfxBus: GainNode | null = null;
  private sharedSafetyLimiter: DynamicsCompressorNode | null = null;
  private outputBus: AudioNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private noiseOffsetSec = 0;

  // Subterranean cavity echo send (lazily constructed when listener enters carved tunnels/craters)
  private subEchoSend: GainNode | null = null;
  private subEchoNodes: AudioNode[] = [];
  private subterraneanEnclosed = 0;

  // Active 3D spatial PannerNodes & cleanup timers
  private readonly activePanners = new Set<PannerNode>();
  private readonly pannerCleanupTimers = new Set<ReturnType<typeof setTimeout>>();

  // Independent 4-channel mix levels (0..1) and spatialization toggle
  private masterVolume = 1.0;
  private sfxVolume = 1.0;
  private musicVolume = 1.0;
  private announcerVolume = 1.0;
  private spatialAudioEnabled = true;

  private muted = false;
  private disposed = false;
  private musicAutoStarted = false;
  private unlockedByGesture = false;
  private readonly music: MusicEngine;
  private readonly voiceBank = new SpeciesVoiceBank();
  private readonly announcerPlayers = new Set<AnnouncerAudioPlayer>();

  public constructor() {
    this.music = new MusicEngine(
      () => this.ctx,
      () => this.outputBus,
    );
  }

  /** Enable or disable master audio output (both SFX and music) cleanly. */
  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.music.setMasterMuted(muted);
    if (muted) {
      for (const player of this.announcerPlayers) {
        player.stop();
      }
    }
    this.applySfxBusGain();
  }

  /** Return whether master audio output is currently muted. */
  public isMuted(): boolean {
    return this.muted;
  }

  /** Set global master volume (0..1) across SFX, music, and announcer buses independently of mute toggles. */
  public setMasterVolume(volume: number): void {
    if (this.disposed) return;
    this.masterVolume = clamp(Number.isFinite(volume) ? volume : 1.0, 0, 1);
    this.applySfxBusGain();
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
    this.applySfxBusGain();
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

  /** Enable or disable 3D WebAudio PannerNode spatialization for world-positioned SFX. */
  public setSpatialAudioEnabled(enabled: boolean): void {
    this.spatialAudioEnabled = Boolean(enabled);
  }

  /** Return whether 3D spatial SFX panning is currently enabled. */
  public isSpatialAudioEnabled(): boolean {
    return this.spatialAudioEnabled;
  }

  /**
   * Update the WebAudio AudioListener position and orientation from the active 3D camera.
   * Supports modern AudioParam properties (positionX/forwardX/upX) with legacy setPosition/setOrientation fallback.
   */
  public updateListenerTransform(pos: Vec3, forward: Vec3, up: Vec3): void {
    if (this.disposed || !this.ctx || !this.ctx.listener) {
      return;
    }
    if (!isFiniteVec3(pos) || !isFiniteVec3(forward) || !isFiniteVec3(up)) {
      return;
    }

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
   * Modulate the subterranean cavity echo send (0 = open sky, 1 = deep inside carved tunnel/crater).
   * Lazily initializes the feedback delay send on first underground exposure.
   */
  public setListenerSubterranean(enclosed: number): void {
    if (this.disposed) return;
    const safeEnclosed = clamp(Number.isFinite(enclosed) ? enclosed : 0, 0, 1);
    this.subterraneanEnclosed = safeEnclosed;

    if (!this.ctx || !this.sfxBus || !this.outputBus) {
      return;
    }

    if (safeEnclosed > 0.01 && !this.subEchoSend) {
      this.initSubterraneanEcho(this.ctx, this.sfxBus, this.outputBus);
    }

    if (this.subEchoSend) {
      const targetWet = this.muted ? 0 : safeEnclosed * SUBTERRANEAN_ECHO_MAX_WET;
      setParamSmooth(
        this.subEchoSend.gain,
        targetWet,
        getSafeCurrentTime(this.ctx),
        0.08,
      );
    }
  }

  /** Return current subterranean enclosure level (0..1). */
  public getListenerSubterranean(): number {
    return this.subterraneanEnclosed;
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

  /** Briefly duck background music volume so impacts punch cleanly through the mix. */
  public duckMusic(depth?: number, durationSec?: number): void {
    this.music.duck(depth, durationSec);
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

    const stop = (): void => {
      playSeq += 1;
      loadingPlaySeq = null;
      const src = activeSource;
      const gain = activeGain;
      activeSource = null;
      activeGain = null;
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
      const bus = this.outputBus;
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
        source.connect(gain);
        gain.connect(bus);
        activeSource = source;
        activeGain = gain;
        source.onended = () => {
          if (activeSource === source) {
            activeSource = null;
          }
          if (activeGain === gain) {
            activeGain = null;
          }
          try {
            source.disconnect();
          } catch {
            // Safe cleanup in restricted environments
          }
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
        onStarted?.(actualDurSec);
      } catch {
        activeSource = null;
        activeGain = null;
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
          !this.outputBus ||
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

  /** Rising charge whine tick while holding shot power. */
  public playChargeTick(power: number): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;

    const p = clamp(Number.isFinite(power) ? power : 0.5, 0, 1);
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    const baseFreq = 220 + p * 540;
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.12, now + 0.055);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.11 + p * 0.08, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);

    osc.connect(gain);
    gain.connect(master);
    osc.start(now);
    osc.stop(now + 0.065);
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

    if (gadgetId === "gale_mortar") {
      // Punchy low mortar thump + crisp air puff
      this.playTone(ctx, master, "sine", 165, 52, 0.22, 0.36, now);
      this.playFilteredNoise(ctx, master, "bandpass", 620, 180, 0.18, 0.22, 1.2, now);
      return;
    }

    if (gadgetId === "spore_burst") {
      // Scatter Bomb: heavy iron canister mortar launch thump + metallic latch clack + air burst
      this.playTone(ctx, master, "sine", 142, 44, 0.24, 0.4, now);
      this.playTone(ctx, master, "triangle", 980, 420, 0.055, 0.2, now);
      this.playTone(ctx, master, "sine", 1640, 1180, 0.04, 0.11, now + 0.008);
      this.playFilteredNoise(ctx, master, "bandpass", 1250, 320, 0.2, 0.26, 1.1, now);
      return;
    }

    if (gadgetId === "quake_club") {
      // Gale Scatter: punchy pneumatic wind-shotgun boom + wide pressurized air-gust burst
      this.playTone(ctx, master, "sine", 145, 38, 0.22, 0.42, now);
      this.playTone(ctx, master, "triangle", 260, 72, 0.11, 0.22, now);
      this.playFilteredNoise(ctx, master, "bandpass", 1900, 420, 0.28, 0.38, 0.75, now);
      this.playFilteredNoise(ctx, master, "highpass", 2400, 950, 0.22, 0.2, 0.8, now + 0.015);
      return;
    }

    if (gadgetId === "burrow_bore") {
      // Mechanical drill spin-up whir
      this.playTone(ctx, master, "sawtooth", 140, 310, 0.26, 0.16, now);
      this.playFilteredNoise(ctx, master, "bandpass", 900, 1600, 0.24, 0.14, 2.0, now);
      return;
    }

    if (gadgetId === "vine_grapple") {
      // Snappy upward vine zip
      this.playTone(ctx, master, "triangle", 320, 880, 0.14, 0.2, now);
      this.playFilteredNoise(ctx, master, "highpass", 1400, 2200, 0.1, 0.12, 0.9, now);
      return;
    }

    if (gadgetId === "seeker_firefly") {
      // Shimmering dual-oscillator firefly chirp
      this.playTone(ctx, master, "sine", 680, 1180, 0.12, 0.18, now);
      this.playTone(ctx, master, "sine", 920, 1460, 0.14, 0.14, now + 0.07);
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

    if (gadgetId === "acorn_nuke") {
      // Tactical silo warning chirp + colossal booster ignition roar
      this.playTone(ctx, master, "sawtooth", 540, 820, 0.16, 0.2, now);
      this.playTone(ctx, master, "sine", 105, 34, 0.48, 0.48, now + 0.04);
      this.playTone(ctx, master, "sawtooth", 145, 52, 0.42, 0.2, now + 0.05);
      this.playFilteredNoise(ctx, master, "lowpass", 1500, 240, 0.52, 0.42, 0.85, now + 0.04);
      this.playFilteredNoise(ctx, master, "bandpass", 2200, 680, 0.38, 0.24, 1.1, now + 0.08);
      return;
    }

    // Bonus gadgets: gravity_mine, prism_wall, shock_magnet
    this.playTone(ctx, master, "sine", 420, 740, 0.18, 0.2, now);
    this.playTone(ctx, master, "triangle", 210, 380, 0.2, 0.14, now + 0.04);
  }

  /** Dramatic bespoke impact synthesis for all 5 Final-Minute Overdrive super-weapons (optionally 3D spatialized). */
  public playSuperImpact(kind: ImpactKind, radius: number, worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, kind === "nuke" ? 2.6 : 1.7);
    const now = ctx.currentTime;

    const r = clamp(Number.isFinite(radius) ? radius : 3.5, 1.0, 9.0);
    const scale = clamp(r / 3.5, 0.72, 1.48);

    if (kind === "napalm") {
      // Roaring fire crackle + low incendiary thump + sizzling ember wash
      this.duckMusic(0.38, 0.65);
      this.playTone(ctx, master, "sine", 118, 36, 0.42 * scale, 0.44 * scale, now);
      this.playTone(ctx, master, "sawtooth", 168, 54, 0.3 * scale, 0.18 * scale, now);
      this.playFilteredNoise(ctx, master, "lowpass", 920, 210, 0.65 * scale, 0.36 * scale, 0.9, now);
      this.playFilteredNoise(ctx, master, "bandpass", 2400, 980, 0.52 * scale, 0.26 * scale, 1.5, now + 0.05);
      this.playFilteredNoise(ctx, master, "highpass", 3100, 1400, 0.44 * scale, 0.16 * scale, 1.1, now + 0.14);
      return;
    }

    if (kind === "lightning") {
      // Sharp electric snap + ionized crackle + rolling thunder tail
      this.duckMusic(0.4, 0.7);
      this.playTone(ctx, master, "square", 1480, 220, 0.085, 0.22, now);
      this.playTone(ctx, master, "sawtooth", 840, 110, 0.14, 0.2, now + 0.012);
      this.playFilteredNoise(ctx, master, "highpass", 3800, 1100, 0.15, 0.36, 1.6, now);
      this.playTone(ctx, master, "sine", 94, 30, 0.62 * scale, 0.42 * scale, now + 0.04);
      this.playFilteredNoise(ctx, master, "lowpass", 640, 120, 0.78 * scale, 0.34 * scale, 0.85, now + 0.07);
      return;
    }

    if (kind === "meteor") {
      // Heavy rocky crash + seismic boom + cascading boulder debris
      this.duckMusic(0.45, 0.75);
      this.playTone(ctx, master, "sine", 128, 28, 0.56 * scale, 0.5 * scale, now);
      this.playTone(ctx, master, "triangle", 250, 56, 0.36 * scale, 0.26 * scale, now);
      this.playFilteredNoise(ctx, master, "bandpass", 1650, 320, 0.45 * scale, 0.36 * scale, 1.1, now);
      this.playFilteredNoise(ctx, master, "lowpass", 880, 140, 0.72 * scale, 0.36 * scale, 0.9, now + 0.06);
      this.playTone(ctx, master, "triangle", 420, 180, 0.12, 0.14, now + 0.14);
      return;
    }

    if (kind === "singularity") {
      // Deep warping bass drop + vacuum pull + crystalline shimmer shatter
      this.duckMusic(0.48, 0.85);
      this.playTone(ctx, master, "sine", 240, 32, 0.68 * scale, 0.5 * scale, now);
      this.playTone(ctx, master, "sawtooth", 142, 46, 0.54 * scale, 0.2 * scale, now);
      this.playFilteredNoise(ctx, master, "bandpass", 1900, 260, 0.56 * scale, 0.28 * scale, 2.8, now);
      // Shimmering rift shatter burst
      this.playTone(ctx, master, "triangle", 1180, 1760, 0.18, 0.16, now + 0.16);
      this.playTone(ctx, master, "sine", 1640, 2420, 0.22, 0.14, now + 0.2);
      this.playFilteredNoise(ctx, master, "highpass", 2800, 1200, 0.32, 0.22, 1.4, now + 0.18);
      return;
    }

    // "nuke": massive sub-bass shockwave + long rumbling fallout tail + heavy music duck
    this.duckMusic(0.65, 1.5);
    this.playTone(ctx, master, "sine", 108, 24, 0.95 * scale, 0.58, now);
    this.playTone(ctx, master, "sawtooth", 140, 32, 0.72 * scale, 0.26, now);
    this.playTone(ctx, master, "triangle", 220, 44, 0.58 * scale, 0.24, now + 0.03);
    // Primary shockwave blast
    this.playFilteredNoise(ctx, master, "lowpass", 1450, 180, 0.85 * scale, 0.46, 0.8, now);
    this.playFilteredNoise(ctx, master, "bandpass", 2400, 420, 0.62 * scale, 0.3, 1.0, now + 0.04);
    // Secondary rolling fallout rumble tail
    this.playTone(ctx, master, "sine", 62, 24, 0.95 * scale, 0.36, now + 0.38);
    this.playFilteredNoise(ctx, master, "lowpass", 520, 95, 1.05 * scale, 0.34, 0.75, now + 0.36);
    this.playFilteredNoise(ctx, master, "lowpass", 340, 80, 0.9 * scale, 0.22, 0.7, now + 0.78);
  }

  /** Layered low-end explosion thump plus smooth crumbling rock & gravel debris cascade (optionally 3D spatialized). */
  public playExplosion(radius: number, worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 1.45);
    const now = ctx.currentTime;

    this.duckMusic(0.35, 0.55);

    const r = clamp(Number.isFinite(radius) ? radius : 2.0, 0.8, 5.0);
    const scale = clamp(r / 2.4, 0.55, 1.4);
    const duration = 0.34 * scale;

    // Sub-bass boom
    this.playTone(ctx, master, "sine", 115, 34, duration, 0.42 * scale, now);
    // Mid-low earthen punch
    this.playTone(ctx, master, "triangle", 210, 58, duration * 0.7, 0.2 * scale, now);
    // Crumbling rock & dust tail
    this.playFilteredNoise(
      ctx,
      master,
      "lowpass",
      1150,
      190,
      duration * 1.25,
      0.32 * scale,
      0.9,
      now,
    );
    // Layered gravel & pebble cascade tail for tactile crater destruction foley
    this.playFilteredNoise(
      ctx,
      master,
      "bandpass",
      1850,
      580,
      0.16 * scale,
      0.14 * scale,
      1.6,
      now + 0.09,
    );
    this.playFilteredNoise(
      ctx,
      master,
      "bandpass",
      2450,
      780,
      0.19 * scale,
      0.11 * scale,
      2.0,
      now + 0.19,
    );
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
    const now = ctx.currentTime;

    if (kind === "wood") {
      // Multi-transient cracking timber splinters + hollow trunk thud
      this.playFilteredNoise(ctx, master, "bandpass", 2800, 980, 0.065, 0.24, 2.8, now);
      this.playTone(ctx, master, "triangle", 340, 140, 0.09, 0.18, now + 0.01);
      this.playFilteredNoise(ctx, master, "bandpass", 3200, 1150, 0.055, 0.2, 3.1, now + 0.085);
      this.playFilteredNoise(ctx, master, "bandpass", 2200, 740, 0.08, 0.19, 2.4, now + 0.165);
      this.playTone(ctx, master, "sine", 132, 48, 0.22, 0.26, now + 0.19);
      return;
    }

    if (kind === "stone") {
      // Heavy tumbling masonry clacks + dusty gravel rumble
      this.playTone(ctx, master, "sine", 118, 42, 0.24, 0.3, now);
      this.playFilteredNoise(ctx, master, "lowpass", 920, 220, 0.32, 0.24, 1.0, now);
      this.playFilteredNoise(ctx, master, "bandpass", 1520, 520, 0.09, 0.2, 1.9, now + 0.09);
      this.playTone(ctx, master, "triangle", 220, 95, 0.11, 0.15, now + 0.14);
      this.playFilteredNoise(ctx, master, "bandpass", 1980, 640, 0.16, 0.15, 1.8, now + 0.21);
      return;
    }

    // "foliage": airy leafy canopy rustle & brush tumble
    this.playFilteredNoise(ctx, master, "bandpass", 1650, 720, 0.24, 0.18, 1.1, now);
    this.playFilteredNoise(ctx, master, "highpass", 2400, 1250, 0.2, 0.14, 0.9, now + 0.07);
    this.playFilteredNoise(ctx, master, "bandpass", 1350, 580, 0.18, 0.12, 1.2, now + 0.15);
  }

  /** Water splash cascade with subtle bubble plop when a critter or shot hits the ocean. */
  public playSplash(worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 0.95);
    const now = ctx.currentTime;

    this.playFilteredNoise(ctx, master, "bandpass", 1500, 360, 0.36, 0.28, 1.1, now);
    this.playTone(ctx, master, "sine", 280, 540, 0.1, 0.16, now + 0.05);
    this.playTone(ctx, master, "sine", 360, 620, 0.09, 0.12, now + 0.13);
  }

  /** Bright ascending harmonic arpeggio chime on Evo Pod draft / mutation equip. */
  public playMutationChime(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;
    const now = ctx.currentTime;

    const notes = [523.25, 659.25, 783.99, 1046.5];
    for (let i = 0; i < notes.length; i++) {
      const freq = notes[i];
      if (freq === undefined) continue;
      const start = now + i * 0.065;
      this.playTone(ctx, master, "triangle", freq, freq * 1.005, 0.22, 0.18, start);
    }
  }

  /** Crisp ascending dual-bell chime when Siege Coins are awarded. */
  public playCoinEarned(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;
    const now = ctx.currentTime;

    this.playTone(ctx, master, "sine", 1174.66, 1182, 0.13, 0.16, now);
    this.playTone(ctx, master, "triangle", 2349.32, 2360, 0.09, 0.06, now);
    this.playTone(ctx, master, "sine", 1567.98, 1580, 0.22, 0.18, now + 0.075);
    this.playTone(ctx, master, "triangle", 3135.96, 3150, 0.14, 0.07, now + 0.075);
  }

  /** Satisfying mechanical latch click (plus fallback D-major triad only when music is muted). */
  public playShopBuy(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;
    const now = ctx.currentTime;

    // Mechanical latch click (non-pitched noise + latch transient)
    this.playFilteredNoise(ctx, master, "bandpass", 2400, 1200, 0.04, 0.14, 2.0, now);
    this.playTone(ctx, master, "triangle", 310, 460, 0.045, 0.14, now);

    // Fallback D-major harmonic triad (D5, F#5, A5) only when music is muted,
    // so active biome-keyed music + purchase stinger never clashes bitonally.
    if (this.music.isMusicMuted()) {
      const triad = [587.33, 739.99, 880.0];
      for (let i = 0; i < triad.length; i++) {
        const freq = triad[i];
        if (freq === undefined) continue;
        const start = now + 0.045 + i * 0.045;
        this.playTone(ctx, master, "triangle", freq, freq * 1.004, 0.24, 0.15, start);
        this.playTone(ctx, master, "sine", freq * 2, freq * 2.004, 0.16, 0.05, start);
      }
    }
  }

  /** Warm sparkling rising herbal chord for Mend Brew heal activation. */
  public playHealChime(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;
    const now = ctx.currentTime;

    const notes = [440.0, 554.37, 659.25, 880.0, 1108.73];
    for (let i = 0; i < notes.length; i++) {
      const freq = notes[i];
      if (freq === undefined) continue;
      const start = now + i * 0.055;
      this.playTone(ctx, master, "sine", freq, freq * 1.01, 0.28, 0.14, start);
      this.playTone(ctx, master, "triangle", freq * 1.5, freq * 1.51, 0.16, 0.045, start + 0.015);
    }
  }

  /** Deep surging ocean swell + low sub-bass rumble + foamy wash for Round 5 Final Deluge. */
  public playFloodRumble(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;
    const now = ctx.currentTime;

    this.duckMusic(0.3, 0.75);

    // Low sub-bass surge
    this.playTone(ctx, master, "sine", 72, 38, 0.85, 0.34, now);
    this.playTone(ctx, master, "triangle", 118, 56, 0.65, 0.16, now + 0.06);
    // Deep turbulent ocean swell
    this.playFilteredNoise(ctx, master, "lowpass", 420, 140, 0.9, 0.28, 0.8, now);
    // Foamy surface wash crest
    this.playFilteredNoise(ctx, master, "bandpass", 1350, 520, 0.72, 0.18, 1.0, now + 0.12);
  }

  /** Crisp mechanical clock tick for 10s..4s ACTIVE and sharper double-tick for 3s..1s. */
  public playTurnTick(urgent: boolean): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;
    const now = ctx.currentTime;

    if (urgent) {
      this.playFilteredNoise(ctx, master, "bandpass", 3100, 1800, 0.025, 0.17, 3.4, now);
      this.playTone(ctx, master, "triangle", 1180, 860, 0.035, 0.12, now);
      this.playFilteredNoise(ctx, master, "bandpass", 3500, 2100, 0.025, 0.16, 3.4, now + 0.08);
      this.playTone(ctx, master, "triangle", 1420, 1040, 0.038, 0.12, now + 0.08);
      return;
    }

    this.playFilteredNoise(ctx, master, "bandpass", 2400, 1450, 0.024, 0.13, 3.2, now);
    this.playTone(ctx, master, "triangle", 920, 680, 0.032, 0.085, now);
  }

  /** Clear pitched tactical countdown beep for 5s..3s RETREAT and rising double-chirp for 2s..1s. */
  public playRetreatBeep(urgent: boolean): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;
    const now = ctx.currentTime;

    if (urgent) {
      this.playTone(ctx, master, "sine", 980, 995, 0.065, 0.17, now);
      this.playTone(ctx, master, "triangle", 1960, 1990, 0.055, 0.06, now);
      this.playTone(ctx, master, "sine", 1160, 1185, 0.075, 0.18, now + 0.085);
      this.playTone(ctx, master, "triangle", 2320, 2370, 0.06, 0.065, now + 0.085);
      return;
    }

    this.playTone(ctx, master, "sine", 760, 755, 0.095, 0.16, now);
    this.playTone(ctx, master, "triangle", 1520, 1510, 0.075, 0.055, now);
  }

  /** Crisp metallic claw-anchor clink when Vine Grapple latches onto rock or an Evo Pod. */
  public playGrappleLatch(worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 0.6);
    const now = ctx.currentTime;

    this.playFilteredNoise(ctx, master, "bandpass", 3800, 1900, 0.04, 0.2, 2.4, now);
    this.playTone(ctx, master, "triangle", 1480, 1320, 0.13, 0.16, now);
    this.playTone(ctx, master, "sine", 2420, 2240, 0.16, 0.11, now + 0.006);
  }

  /** Short gritty rock-boring mechanical grind pulse while Burrow Bore tunnels through terrain. */
  public playDrillGrindTick(worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 0.4);
    const now = ctx.currentTime;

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
    const now = ctx.currentTime;

    this.playFilteredNoise(ctx, master, "bandpass", 2800, 1150, 0.055, 0.24, 2.2, now);
    this.playTone(ctx, master, "triangle", 860, 740, 0.14, 0.2, now);
    this.playTone(ctx, master, "sine", 1520, 1340, 0.18, 0.14, now + 0.004);
    this.playTone(ctx, master, "sine", 2380, 2120, 0.11, 0.08, now + 0.006);
  }

  /** Punchy metallic canister-crack + shrapnel pop burst when Scatter Bomb splits into 5 bomblets. */
  public playScatterSplit(worldPos?: Vec3): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx } = ready;
    const master = this.createSpatialOutput(worldPos, 0.65);
    const now = ctx.currentTime;

    // Heavy iron casing crack
    this.playTone(ctx, master, "sine", 190, 58, 0.15, 0.34, now);
    this.playTone(ctx, master, "triangle", 1180, 520, 0.09, 0.22, now);
    this.playFilteredNoise(ctx, master, "bandpass", 3400, 980, 0.14, 0.3, 1.5, now);
    // Shrapnel ejection pop
    this.playTone(ctx, master, "sine", 1680, 1120, 0.06, 0.12, now + 0.028);
    this.playFilteredNoise(ctx, master, "highpass", 2600, 1400, 0.1, 0.16, 1.2, now + 0.025);
  }

  /** Tactile soft UI button click. */
  public playUiClick(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;
    const now = ctx.currentTime;

    this.playTone(ctx, master, "sine", 660, 880, 0.045, 0.11, now);
  }

  /**
   * Crisp AAA hit-confirm audio tick when the local player's shot damages a rival,
   * triggers a heavy blast (>= 50 dmg), scores a KO, or shatters an Aegis Shield.
   */
  public playHitConfirm(kind: "hit" | "big" | "ko" | "shield" = "hit"): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;
    const now = ctx.currentTime;

    if (kind === "shield") {
      this.playTone(ctx, master, "sine", 1860, 2480, 0.12, 0.16, now);
      this.playTone(ctx, master, "triangle", 1240, 1620, 0.09, 0.12, now + 0.015);
      return;
    }

    if (kind === "ko") {
      // Punchy tactile snap + triumphant ascending elimination chime
      this.playFilteredNoise(ctx, master, "bandpass", 3600, 1800, 0.045, 0.22, 2.0, now);
      this.playTone(ctx, master, "sine", 240, 110, 0.12, 0.24, now);
      this.playTone(ctx, master, "triangle", 880, 880, 0.14, 0.2, now + 0.01);
      this.playTone(ctx, master, "sine", 1318.5, 1318.5, 0.18, 0.22, now + 0.055);
      this.playTone(ctx, master, "sine", 1760, 1780, 0.26, 0.19, now + 0.105);
      return;
    }

    if (kind === "big") {
      // Heavy direct-hit double tick + resonant golden overtone
      this.playFilteredNoise(ctx, master, "bandpass", 3200, 1500, 0.04, 0.2, 2.2, now);
      this.playTone(ctx, master, "triangle", 1180, 940, 0.08, 0.2, now);
      this.playTone(ctx, master, "sine", 1680, 1520, 0.12, 0.18, now + 0.032);
      return;
    }

    // Standard crisp tactical hit-confirm tick
    this.playFilteredNoise(ctx, master, "bandpass", 3400, 1900, 0.032, 0.16, 2.4, now);
    this.playTone(ctx, master, "triangle", 1480, 980, 0.055, 0.17, now);
  }

  /** Subtle crisp glass/metallic ping when the Charge-to-Notch needle enters the Gold Sweet Spot. */
  public playSweetSpotCue(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;
    const now = ctx.currentTime;

    this.playTone(ctx, master, "sine", 1046.5, 1174.66, 0.075, 0.14, now);
    this.playTone(ctx, master, "triangle", 2093, 2093, 0.055, 0.07, now + 0.008);
  }

  /** Bright harmonic fifth/octave shimmer chime when releasing inside the Perfect Launch sweet spot. */
  public playPerfectLaunch(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;
    const now = ctx.currentTime;

    this.playTone(ctx, master, "triangle", 880, 880, 0.16, 0.19, now);
    this.playTone(ctx, master, "sine", 1320, 1340, 0.2, 0.21, now + 0.024);
    this.playTone(ctx, master, "sine", 1760, 1790, 0.24, 0.15, now + 0.055);
  }

  /** Punchy crisp confirmation chime layered over blasts when the local player scores a direct hit. */
  public playDirectHit(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;
    const now = ctx.currentTime;

    this.playFilteredNoise(ctx, master, "bandpass", 3800, 2100, 0.04, 0.18, 2.5, now);
    this.playTone(ctx, master, "triangle", 1174.66, 1174.66, 0.11, 0.2, now);
    this.playTone(ctx, master, "sine", 1567.98, 1600, 0.18, 0.22, now + 0.032);
  }

  /**
   * Comedic 4-note descending brassy "wah-wah-wah-waaaah" sad trombone sting
   * for total whiffs, self-hits, and turn timeouts.
   */
  public playSadTrombone(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;
    const now = ctx.currentTime;

    this.duckMusic(0.25, 1.35);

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
        master,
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
        master,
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
   * for massive hits, multi-hits, and KOs.
   */
  public playAirhorn(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;
    const now = ctx.currentTime;

    this.duckMusic(0.32, 0.9);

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
          master,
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
        master,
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
   * when a critter gets water-rescued back onto dry land.
   */
  public playSplashBoing(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;
    const now = ctx.currentTime;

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
   * Sweeping dramatic red-alert warning siren klaxon for Acorn Nuke & Round 5 Overdrive.
   */
  public playNukeKlaxon(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;
    const now = ctx.currentTime;

    this.duckMusic(0.34, 1.15);

    for (let cycle = 0; cycle < 2; cycle++) {
      const start = now + cycle * 0.5;
      // Rising siren sweep
      this.playFilteredTone(
        ctx,
        master,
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
      this.playTone(ctx, master, "triangle", 180, 440, 0.26, 0.12, start);
      // Falling siren sweep
      this.playFilteredTone(
        ctx,
        master,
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
      this.playTone(ctx, master, "sine", 86, 52, 0.22, 0.24, start);
    }
  }

  /**
   * Rising hyped stadium power-up fanfare scaled in intensity with round (1..5).
   */
  public playOverdriveAlert(round: number): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, master } = ready;
    const now = ctx.currentTime;

    const safeRound = clamp(Number.isFinite(round) ? Math.round(round) : 1, 1, 5);
    const intensity = 0.72 + (safeRound - 1) * 0.12;
    this.duckMusic(0.28 + safeRound * 0.04, 0.95);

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
        master,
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
      this.playTone(ctx, master, "triangle", freq * 0.5, freq * 0.502, dur, 0.12 * intensity, start);

      if (safeRound >= 2 && isFinal) {
        // Octave hype sheen on climax chord
        this.playTone(ctx, master, "sine", freq * 2, freq * 2.01, 0.36, 0.09 * intensity, start);
      }
    }

    // Stadium bass drop punch + crowd-hype air whoosh scaled with round
    const climaxOffset = (notes.length - 1) * 0.085;
    this.playTone(ctx, master, "sine", 110 + safeRound * 8, 42, 0.36, 0.26 * intensity, now + climaxOffset);
    this.playFilteredNoise(
      ctx,
      master,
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
      this.playTone(ctx, master, "sawtooth", 587.33, 1174.66, 0.32, 0.11, now + climaxOffset * 0.5);
    }
  }

  /** Release WebAudio resources (including MusicEngine, spatial panners, and subterranean echo) and silence all future calls. */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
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

    const sfxBus = this.sfxBus;
    const limiter = this.sharedSafetyLimiter;
    const echoNodes = this.subEchoNodes;
    const ctx = this.ctx;
    this.ctx = null;
    this.sfxBus = null;
    this.subEchoSend = null;
    this.subEchoNodes = [];
    this.sharedSafetyLimiter = null;
    this.outputBus = null;
    this.noiseBuffer = null;

    for (const node of echoNodes) {
      if (typeof node.disconnect === "function") {
        try {
          node.disconnect();
        } catch {
          // Safe cleanup in restricted environments
        }
      }
    }
    if (sfxBus && typeof sfxBus.disconnect === "function") {
      try {
        sfxBus.disconnect();
      } catch {
        // Safe cleanup in restricted environments
      }
    }
    if (limiter && typeof limiter.disconnect === "function") {
      try {
        limiter.disconnect();
      } catch {
        // Safe cleanup in restricted environments
      }
    }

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
        let limiter: DynamicsCompressorNode | null = null;
        const optionalCtx = ctx as Partial<AudioContext>;
        if (typeof optionalCtx.createDynamicsCompressor === "function") {
          try {
            limiter = optionalCtx.createDynamicsCompressor();
            limiter.threshold.value = -2;
            limiter.knee.value = 6;
            limiter.ratio.value = 10;
            limiter.attack.value = 0.003;
            limiter.release.value = 0.12;
            limiter.connect(ctx.destination);
          } catch {
            limiter = null;
          }
        }
        const outputBus: AudioNode = limiter ?? ctx.destination;
        const sfxBus = ctx.createGain();
        sfxBus.gain.value = this.computeEffectiveSfxGain();
        sfxBus.connect(outputBus);
        this.ctx = ctx;
        this.sharedSafetyLimiter = limiter;
        this.outputBus = outputBus;
        this.sfxBus = sfxBus;
        this.syncMusicBusVolume();
        if (this.subterraneanEnclosed > 0.01) {
          this.initSubterraneanEcho(ctx, sfxBus, outputBus);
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

  private computeEffectiveSfxGain(): number {
    if (this.muted) {
      return 0;
    }
    return clamp(BASE_SFX_GAIN * this.masterVolume * this.sfxVolume, 0, 1);
  }

  private applySfxBusGain(): void {
    if (this.sfxBus && this.ctx) {
      setParamSmooth(
        this.sfxBus.gain,
        this.computeEffectiveSfxGain(),
        getSafeCurrentTime(this.ctx),
        0.015,
      );
    }
    if (this.subEchoSend && this.ctx) {
      const targetWet = this.muted
        ? 0
        : this.subterraneanEnclosed * SUBTERRANEAN_ECHO_MAX_WET;
      setParamSmooth(
        this.subEchoSend.gain,
        targetWet,
        getSafeCurrentTime(this.ctx),
        0.05,
      );
    }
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

  private initSubterraneanEcho(
    ctx: AudioContext,
    sfxBus: GainNode,
    outputBus: AudioNode,
  ): void {
    const optionalCtx = ctx as Partial<AudioContext>;
    if (typeof optionalCtx.createDelay !== "function") {
      return;
    }
    const created: AudioNode[] = [];
    try {
      const send = ctx.createGain();
      created.push(send);
      setParamValue(
        send.gain,
        this.muted ? 0 : this.subterraneanEnclosed * SUBTERRANEAN_ECHO_MAX_WET,
      );

      const filter = ctx.createBiquadFilter();
      created.push(filter);
      filter.type = "lowpass";
      setParamValue(filter.frequency, 1150);
      setParamValue(filter.Q, 0.8);

      const delay = optionalCtx.createDelay(0.5);
      created.push(delay);
      setParamValue(delay.delayTime, 0.085);

      const feedback = ctx.createGain();
      created.push(feedback);
      setParamValue(feedback.gain, 0.24);

      sfxBus.connect(send);
      send.connect(filter);
      filter.connect(delay);
      delay.connect(outputBus);
      delay.connect(feedback);
      feedback.connect(filter);

      this.subEchoSend = send;
      this.subEchoNodes = created;
    } catch {
      for (const n of created) {
        try {
          n.disconnect();
        } catch {
          // Ignore partial teardown errors
        }
      }
      this.subEchoSend = null;
      this.subEchoNodes = [];
    }
  }

  /**
   * Create a 3D positioned WebAudio PannerNode routed into `sfxBus` when spatial audio is enabled
   * and `worldPos` is provided; safely falls back to `sfxBus` in headless/mock AudioContexts.
   */
  private createSpatialOutput(worldPos?: Vec3, releaseAfterSec = 1.8): AudioNode {
    const fallback = this.sfxBus;
    const ctx = this.ctx;
    if (
      !fallback ||
      !ctx ||
      !this.spatialAudioEnabled ||
      !isFiniteVec3(worldPos)
    ) {
      return fallback as AudioNode;
    }
    const optionalCtx = ctx as Partial<AudioContext>;
    if (typeof optionalCtx.createPanner !== "function") {
      return fallback;
    }
    try {
      const panner = optionalCtx.createPanner();
      try {
        panner.panningModel = "HRTF";
      } catch {
        // Fallback to default equalpower panningModel if HRTF is unavailable
      }
      panner.distanceModel = "inverse";
      panner.refDistance = 14;
      panner.maxDistance = 190;
      panner.rolloffFactor = 0.85;

      const now = getSafeCurrentTime(ctx);
      if (panner.positionX && panner.positionY && panner.positionZ) {
        setParamImmediate(panner.positionX, worldPos.x, now);
        setParamImmediate(panner.positionY, worldPos.y, now);
        setParamImmediate(panner.positionZ, worldPos.z, now);
      } else if (typeof panner.setPosition === "function") {
        panner.setPosition(worldPos.x, worldPos.y, worldPos.z);
      }

      panner.connect(fallback);
      this.activePanners.add(panner);
      const releaseMs = Math.max(250, Math.round((releaseAfterSec + 0.15) * 1000));
      const timer = setTimeout(() => {
        this.pannerCleanupTimers.delete(timer);
        this.activePanners.delete(panner);
        try {
          panner.disconnect();
        } catch {
          // Safe cleanup in restricted environments
        }
      }, releaseMs);
      this.pannerCleanupTimers.add(timer);
      return panner;
    } catch {
      return fallback;
    }
  }

  private ensureReady(): { ctx: AudioContext; master: GainNode } | null {
    if (this.disposed || this.muted) {
      return null;
    }
    const ctx = this.ensureContext();
    if (!ctx || !this.sfxBus) {
      return null;
    }

    if (!this.musicAutoStarted) {
      this.musicAutoStarted = true;
      this.music.start();
    }

    return { ctx, master: this.sfxBus };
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
}
