import { statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KO_SCENARIO_IDS, type OverdriveGadgetId } from "@critter/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ANNOUNCER_AUDIO_VERSION,
  ANNOUNCER_CLIP_IDS,
  ANNOUNCER_EVENT_KINDS,
  ANNOUNCER_TAG,
  DEFAULT_ANNOUNCER_COOLDOWN_MS,
  SarcasticAnnouncer,
  TONE_SPEECH_SETTINGS,
  getAnnouncerClipUrl,
  type AnnouncerAudioPlayer,
  type AnnouncerCaption,
  type SpeechSynthesisLike,
  type SpeechUtteranceLike,
} from "../src/audio/announcer.js";
import { SynthAudio } from "../src/audio/synthAudio.js";

interface MockSpeechHarness {
  synth: SpeechSynthesisLike;
  spoken: SpeechUtteranceLike[];
  speakSpy: ReturnType<typeof vi.fn>;
  cancelSpy: ReturnType<typeof vi.fn>;
  createUtterance: (text: string) => SpeechUtteranceLike;
}

function createMockSpeechHarness(): MockSpeechHarness {
  const spoken: SpeechUtteranceLike[] = [];
  const speakSpy = vi.fn((utterance: SpeechUtteranceLike) => {
    spoken.push(utterance);
  });
  const cancelSpy = vi.fn();
  const synth: SpeechSynthesisLike = {
    speak: speakSpy,
    cancel: cancelSpy,
    getVoices: () => [
      {
        default: true,
        lang: "en-US",
        localService: true,
        name: "Mock Booth Voice",
        voiceURI: "mock-en-US",
      } as SpeechSynthesisVoice,
    ],
  };

  return {
    synth,
    spoken,
    speakSpy,
    cancelSpy,
    createUtterance: (text: string): SpeechUtteranceLike => ({
      text,
      rate: 1,
      pitch: 1,
      volume: 1,
      voice: null,
    }),
  };
}

describe("SarcasticAnnouncer live broadcast engine", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("produces non-empty substituted lines with zero unresolved placeholders for every event kind and all 5 Overdrive weapons", () => {
    let clockMs = 10_000;
    const captions: AnnouncerCaption[] = [];
    const speech = createMockSpeechHarness();
    const announcer = new SarcasticAnnouncer({
      onCaption: (caption) => captions.push(caption),
      speechSynthesis: speech.synth,
      createUtterance: speech.createUtterance,
      now: () => clockMs,
      seed: 1337,
    });

    for (const kind of ANNOUNCER_EVENT_KINDS) {
      clockMs += DEFAULT_ANNOUNCER_COOLDOWN_MS + 500;
      const result = announcer.announce(kind, {
        actor: "Barnaby",
        target: "Pip",
        weapon: "Gale Mortar",
        damage: 42,
        hitCount: 3,
        round: 2,
        winner: "Team Ridge",
      });

      expect(result).not.toBeNull();
      expect(result?.tag).toBe(ANNOUNCER_TAG);
      expect(result?.text.trim().length ?? 0).toBeGreaterThan(15);
      expect(result?.text).not.toMatch(/\{[a-zA-Z]+\}/);
      expect(result?.durationMs).toBeGreaterThanOrEqual(3200);
    }

    expect(captions.length).toBe(ANNOUNCER_EVENT_KINDS.length);

    // Weapon-specific Overdrive commentary for all 5 super-weapons on both granted and fired
    const overdriveWeapons: ReadonlyArray<readonly [OverdriveGadgetId, RegExp]> = [
      ["napalm_bomb", /napalm/i],
      ["thunder_barrage", /thunderhead/i],
      ["meteor_swarm", /meteor/i],
      ["singularity_rift", /singularity/i],
      ["acorn_nuke", /acorn nuke/i],
    ];

    for (const [gadgetId, weaponPattern] of overdriveWeapons) {
      clockMs += 5000;
      const granted = announcer.announce("overdrive_granted", {
        round: 5,
        gadgetId,
      });
      expect(granted).not.toBeNull();
      expect(granted?.tone).toBe("hype");
      expect(granted?.text).toMatch(weaponPattern);
      expect(granted?.text).not.toMatch(/\{[a-zA-Z]+\}/);

      clockMs += 5000;
      const fired = announcer.announce("super_weapon_fired", {
        actor: "Milo",
        gadgetId,
      });
      expect(fired).not.toBeNull();
      expect(fired?.tone).toBe("hype");
      expect(fired?.text).toMatch(weaponPattern);
      expect(fired?.text).toContain("Milo");
      expect(fired?.text).not.toMatch(/\{[a-zA-Z]+\}/);
    }

    announcer.dispose();
  });

  it("never repeats the last 2 lines consecutively in the same category or Overdrive weapon pool", () => {
    let clockMs = 1000;
    const announcer = new SarcasticAnnouncer({
      speechSynthesis: null,
      now: () => clockMs,
      seed: 4242,
    });

    const recentWhiffs: string[] = [];
    for (let i = 0; i < 18; i++) {
      clockMs += 5000;
      const caption = announcer.announce("whiff", {
        actor: "Sprocket",
        weapon: "Scatter Bomb",
      });
      expect(caption).not.toBeNull();
      const text = caption?.text ?? "";
      expect(recentWhiffs.slice(-2)).not.toContain(text);
      recentWhiffs.push(text);
    }

    const recentNukes: string[] = [];
    for (let i = 0; i < 12; i++) {
      clockMs += 5000;
      const caption = announcer.announce("super_weapon_fired", {
        actor: "Bramble",
        gadgetId: "acorn_nuke",
      });
      expect(caption).not.toBeNull();
      const text = caption?.text ?? "";
      expect(recentNukes.slice(-2)).not.toContain(text);
      recentNukes.push(text);
    }
  });

  it("modulates Web Speech pitch and rate accurately across deadpan, hype, and normal tones", () => {
    let clockMs = 1000;
    const speech = createMockSpeechHarness();
    const announcer = new SarcasticAnnouncer({
      speechSynthesis: speech.synth,
      createUtterance: speech.createUtterance,
      now: () => clockMs,
    });

    // Deadpan tone (whiff)
    const deadpan = announcer.announce("whiff", {
      actor: "Diggs",
      weapon: "Gale Mortar",
    });
    expect(deadpan?.tone).toBe("deadpan");
    const uDeadpan = speech.spoken[0];
    expect(uDeadpan?.rate).toBe(TONE_SPEECH_SETTINGS.deadpan.rate);
    expect(uDeadpan?.pitch).toBe(TONE_SPEECH_SETTINGS.deadpan.pitch);
    expect(uDeadpan?.rate).toBe(0.94);
    expect(uDeadpan?.pitch).toBe(0.86);

    // Hype tone (big_hit)
    clockMs += 8000;
    const hype = announcer.announce("big_hit", {
      actor: "Diggs",
      target: "Clover",
      weapon: "Burrow Bore",
      damage: 48,
    });
    expect(hype?.tone).toBe("hype");
    const uHype = speech.spoken[1];
    expect(uHype?.rate).toBe(TONE_SPEECH_SETTINGS.hype.rate);
    expect(uHype?.pitch).toBe(TONE_SPEECH_SETTINGS.hype.pitch);
    expect(uHype?.rate).toBe(1.13);
    expect(uHype?.pitch).toBe(1.14);

    // Normal tone (match_start)
    clockMs += 8000;
    const normal = announcer.announce("match_start", { round: 1 });
    expect(normal?.tone).toBe("normal");
    const uNormal = speech.spoken[2];
    expect(uNormal?.rate).toBe(TONE_SPEECH_SETTINGS.normal.rate);
    expect(uNormal?.pitch).toBe(TONE_SPEECH_SETTINGS.normal.pitch);
    expect(uNormal?.rate).toBe(1.03);
    expect(uNormal?.pitch).toBe(0.98);
  });

  it("throttles non-high events within 2200ms cooldown and lets high-priority events bypass & cancel lower-priority speech", () => {
    let clockMs = 5000;
    const captions: AnnouncerCaption[] = [];
    const speech = createMockSpeechHarness();
    const announcer = new SarcasticAnnouncer({
      onCaption: (caption) => captions.push(caption),
      speechSynthesis: speech.synth,
      createUtterance: speech.createUtterance,
      now: () => clockMs,
    });

    // First non-high event emits & speaks
    const first = announcer.announce("whiff", { actor: "Pebble" });
    expect(first).not.toBeNull();
    expect(captions.length).toBe(1);
    expect(speech.speakSpy).toHaveBeenCalledTimes(1);
    expect(speech.cancelSpy).toHaveBeenCalledTimes(0);

    // Another non-high event 1000ms later (< 2200ms) is throttled
    clockMs += 1000;
    const throttled = announcer.announce("big_hit", {
      actor: "Pebble",
      target: "Moss",
      damage: 36,
    });
    expect(throttled).toBeNull();
    expect(captions.length).toBe(1);
    expect(speech.speakSpy).toHaveBeenCalledTimes(1);

    // A high-priority KO event 200ms later bypasses cooldown and cancels in-flight lower-priority speech
    clockMs += 200;
    const ko = announcer.announce("ko", {
      actor: "Pebble",
      target: "Moss",
      weapon: "Gale Mortar",
    });
    expect(ko).not.toBeNull();
    expect(captions.length).toBe(2);
    expect(speech.cancelSpy).toHaveBeenCalledTimes(1);
    expect(speech.speakSpy).toHaveBeenCalledTimes(2);
    expect(speech.cancelSpy.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
      speech.speakSpy.mock.invocationCallOrder[1] ?? 0,
    );

    // Non-high event right after high-priority KO is still cooled down until >= 2200ms passes
    clockMs += 2199;
    expect(announcer.announce("turn_timeout", { actor: "Pebble" })).toBeNull();

    clockMs += 1;
    const afterCooldown = announcer.announce("turn_timeout", { actor: "Pebble" });
    expect(afterCooldown).not.toBeNull();
    expect(captions.length).toBe(3);
  });

  it("silences speech on announcer mute or master mute while continuing to emit captions, and runs safely headless or after dispose", () => {
    let clockMs = 1000;
    const captions: AnnouncerCaption[] = [];
    const speech = createMockSpeechHarness();
    const announcer = new SarcasticAnnouncer({
      onCaption: (caption) => captions.push(caption),
      speechSynthesis: speech.synth,
      createUtterance: speech.createUtterance,
      now: () => clockMs,
    });

    expect(announcer.isMuted()).toBe(false);
    expect(announcer.isMasterMuted()).toBe(false);

    // Narrator toggle mute cancels active speech & prevents TTS, while still emitting captions
    expect(announcer.toggleMute()).toBe(true);
    expect(announcer.isMuted()).toBe(true);
    expect(speech.cancelSpy).toHaveBeenCalledTimes(1);

    const mutedCaption = announcer.announce("water_rescue", {
      actor: "Nutmeg",
      damage: 25,
    });
    expect(mutedCaption).not.toBeNull();
    expect(captions.length).toBe(1);
    expect(speech.speakSpy).toHaveBeenCalledTimes(0);

    // Unmute announcer, then apply master mute -> still silent TTS, still emits captions
    announcer.setMuted(false);
    announcer.setMasterMuted(true);
    expect(announcer.isMuted()).toBe(false);
    expect(announcer.isMasterMuted()).toBe(true);

    clockMs += 3000;
    const masterMutedCaption = announcer.announce("barrel_chain", {
      actor: "Nutmeg",
    });
    expect(masterMutedCaption).not.toBeNull();
    expect(captions.length).toBe(2);
    expect(speech.speakSpy).toHaveBeenCalledTimes(0);

    // Unmute master -> TTS speaks again
    announcer.setMasterMuted(false);
    clockMs += 3000;
    const spokenCaption = announcer.announce("evo_draft", { actor: "Nutmeg" });
    expect(spokenCaption).not.toBeNull();
    expect(captions.length).toBe(3);
    expect(speech.speakSpy).toHaveBeenCalledTimes(1);

    // Dispose cancels active speech and ignores all subsequent calls
    const cancelsBeforeDispose = speech.cancelSpy.mock.calls.length;
    announcer.dispose();
    expect(speech.cancelSpy.mock.calls.length).toBe(cancelsBeforeDispose + 1);

    clockMs += 5000;
    expect(announcer.announce("match_end", { winner: "Nutmeg" })).toBeNull();
    expect(captions.length).toBe(3);
    expect(speech.speakSpy).toHaveBeenCalledTimes(1);

    // Headless Node default (speechSynthesis undefined) must emit captions cleanly without throwing
    const headlessCaptions: AnnouncerCaption[] = [];
    const headless = new SarcasticAnnouncer({
      onCaption: (caption) => headlessCaptions.push(caption),
    });
    expect(() => {
      const c = headless.announce("final_flood", { round: 5 });
      expect(c).not.toBeNull();
      headless.setMuted(true);
      headless.dispose();
    }).not.toThrow();
    expect(headlessCaptions.length).toBe(1);
  });

  it("resolves announcer clip URLs cleanly under root and subpath bases with cache-busting query and zero double slashes", () => {
    expect(ANNOUNCER_AUDIO_VERSION).toBe("v2");
    expect(getAnnouncerClipUrl("match_start_01", "/")).toBe(
      `/audio/announcer/match_start_01.mp3?v=${ANNOUNCER_AUDIO_VERSION}`,
    );
    expect(getAnnouncerClipUrl("match_start_01", "/Critter-Siege/")).toBe(
      `/Critter-Siege/audio/announcer/match_start_01.mp3?v=${ANNOUNCER_AUDIO_VERSION}`,
    );
    expect(getAnnouncerClipUrl("ko_04", "/Critter-Siege")).toBe(
      `/Critter-Siege/audio/announcer/ko_04.mp3?v=${ANNOUNCER_AUDIO_VERSION}`,
    );
    expect(getAnnouncerClipUrl("whiff_02", "")).toBe(
      `/audio/announcer/whiff_02.mp3?v=${ANNOUNCER_AUDIO_VERSION}`,
    );
    expect(getAnnouncerClipUrl("/whiff_02", "/")).toBe(
      `/audio/announcer/whiff_02.mp3?v=${ANNOUNCER_AUDIO_VERSION}`,
    );
    expect(getAnnouncerClipUrl("match_start_01", "/Critter-Siege/")).not.toContain(
      "//",
    );
  });

  it("ships all 99 pre-rendered neural voice MP3 files on disk under client/public/audio/announcer with > 1500 bytes each", () => {
    expect(ANNOUNCER_CLIP_IDS.length).toBe(99);
    const uniqueIds = new Set(ANNOUNCER_CLIP_IDS);
    expect(uniqueIds.size).toBe(99);

    const testDir = dirname(fileURLToPath(import.meta.url));
    const audioDir = resolve(testDir, "../public/audio/announcer");

    for (const clipId of ANNOUNCER_CLIP_IDS) {
      const filePath = resolve(audioDir, `${clipId}.mp3`);
      const stats = statSync(filePath);
      expect(stats.isFile()).toBe(true);
      expect(stats.size).toBeGreaterThan(1500);
    }
  });

  it("plays exact clip URLs via custom audioPlayer, ducks music, handles interruption/mute/dispose, and falls back to TTS on failure", () => {
    let clockMs = 10_000;
    const playedUrls: string[] = [];
    const preloadedUrls: string[] = [];
    const duckDurations: number[] = [];
    let shouldFailNextPlay = false;

    const playSpy = vi.fn((url: string, onFallback?: () => void) => {
      playedUrls.push(url);
      if (shouldFailNextPlay) {
        shouldFailNextPlay = false;
        onFallback?.();
      }
    });
    const stopSpy = vi.fn();
    const preloadSpy = vi.fn((urls: readonly string[]) => {
      preloadedUrls.push(...urls);
    });
    const disposeSpy = vi.fn();

    const mockPlayer: AnnouncerAudioPlayer = {
      play: playSpy,
      stop: stopSpy,
      preload: preloadSpy,
      dispose: disposeSpy,
    };

    const speech = createMockSpeechHarness();
    const announcer = new SarcasticAnnouncer({
      audioPlayer: mockPlayer,
      speechSynthesis: speech.synth,
      createUtterance: speech.createUtterance,
      onSpeechStart: (durationSec) => duckDurations.push(durationSec),
      now: () => clockMs,
      seed: 9001,
    });

    // Starter clip preloading
    announcer.preloadMatchClips();
    expect(preloadSpy).toHaveBeenCalledTimes(1);
    expect(preloadedUrls).toEqual([
      getAnnouncerClipUrl("match_start_01"),
      getAnnouncerClipUrl("match_start_02"),
      getAnnouncerClipUrl("whiff_01"),
      getAnnouncerClipUrl("big_hit_01"),
      getAnnouncerClipUrl("ko_01"),
    ]);

    // Standard callout plays exact MP3 clip and triggers music ducking without touching TTS
    const first = announcer.announce("whiff", {
      actor: "Diggs",
      weapon: "Gale Mortar",
    });
    expect(first).not.toBeNull();
    expect(first?.clipId).toMatch(/^whiff_0[1-4]$/);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(playedUrls[0]).toBe(getAnnouncerClipUrl(first?.clipId ?? ""));
    expect(stopSpy).toHaveBeenCalledTimes(0);
    expect(duckDurations.length).toBe(1);
    expect(duckDurations[0]).toBeCloseTo((first?.durationMs ?? 0) / 1000, 3);
    expect(speech.speakSpy).toHaveBeenCalledTimes(0);

    // Non-high event after cooldown while previous clip is still active does not talk over it
    clockMs += DEFAULT_ANNOUNCER_COOLDOWN_MS + 100;
    const overlappingNormal = announcer.announce("big_hit", {
      actor: "Diggs",
      target: "Clover",
      damage: 40,
    });
    expect(overlappingNormal).not.toBeNull();
    expect(playSpy).toHaveBeenCalledTimes(1);

    // High-priority event interrupts active clip by calling stop() before play()
    clockMs += 200;
    const ko = announcer.announce("ko", {
      actor: "Diggs",
      target: "Clover",
      weapon: "Gale Mortar",
    });
    expect(ko).not.toBeNull();
    expect(ko?.clipId).toMatch(/^ko_0[1-4]$/);
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(playSpy).toHaveBeenCalledTimes(2);
    expect(playedUrls[1]).toBe(getAnnouncerClipUrl(ko?.clipId ?? ""));
    expect(stopSpy.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
      playSpy.mock.invocationCallOrder[1] ?? 0,
    );
    expect(duckDurations.length).toBe(2);

    // Fallback to speechSynthesis when audioPlayer.play invokes onFallback
    clockMs += 8000;
    shouldFailNextPlay = true;
    const fallbackCaption = announcer.announce("match_start", { round: 2 });
    expect(fallbackCaption).not.toBeNull();
    expect(playSpy).toHaveBeenCalledTimes(3);
    expect(speech.speakSpy).toHaveBeenCalledTimes(1);
    expect(speech.spoken[0]?.text).toBe(fallbackCaption?.text);
    expect(duckDurations.length).toBe(3);

    // Mute, master mute, and dispose all stop/clean up audioPlayer cleanly
    const stopsBeforeMute = stopSpy.mock.calls.length;
    announcer.setMuted(true);
    expect(stopSpy.mock.calls.length).toBe(stopsBeforeMute + 1);

    announcer.setMuted(false);
    announcer.setMasterMuted(true);
    expect(stopSpy.mock.calls.length).toBe(stopsBeforeMute + 2);

    announcer.dispose();
    expect(stopSpy.mock.calls.length).toBe(stopsBeforeMute + 3);
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });

  it("ranks Natural, Neural, and Google US English voices ahead of legacy Microsoft David", () => {
    const makeVoice = (name: string, lang: string): SpeechSynthesisVoice =>
      ({
        default: false,
        lang,
        localService: true,
        name,
        voiceURI: name,
      }) as SpeechSynthesisVoice;

    const testVoiceSelection = (voices: readonly SpeechSynthesisVoice[]): string | null => {
      const spoken: SpeechUtteranceLike[] = [];
      const synth: SpeechSynthesisLike = {
        speak: (u) => spoken.push(u),
        cancel: () => undefined,
        getVoices: () => voices,
      };
      const announcer = new SarcasticAnnouncer({
        speechSynthesis: synth,
        createUtterance: (text) => ({
          text,
          rate: 1,
          pitch: 1,
          volume: 1,
          voice: null,
        }),
        now: () => 10_000,
      });
      announcer.announce("match_start", { round: 1 });
      return spoken[0]?.voice?.name ?? null;
    };

    // Natural voice beats Google US English and legacy Microsoft David
    expect(
      testVoiceSelection([
        makeVoice("Microsoft David - English (United States)", "en-US"),
        makeVoice("Google US English", "en-US"),
        makeVoice("Microsoft Guy Online (Natural) - English (United States)", "en-US"),
      ]),
    ).toBe("Microsoft Guy Online (Natural) - English (United States)");

    // Neural voice beats legacy Microsoft David and Zira
    expect(
      testVoiceSelection([
        makeVoice("Microsoft David Desktop - English (United States)", "en-US"),
        makeVoice("Microsoft Zira Desktop - English (United States)", "en-US"),
        makeVoice("English UK Neural Voice", "en-GB"),
      ]),
    ).toBe("English UK Neural Voice");

    // Google US English beats legacy Microsoft David even when David is listed first
    expect(
      testVoiceSelection([
        makeVoice("Microsoft David - English (United States)", "en-US"),
        makeVoice("Microsoft Mark - English (United States)", "en-US"),
        makeVoice("Google US English", "en-US"),
      ]),
    ).toBe("Google US English");
  });
});

interface MockWebAudioParam {
  value: number;
  setValueAtTime: ReturnType<typeof vi.fn>;
  linearRampToValueAtTime: ReturnType<typeof vi.fn>;
  exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
  setTargetAtTime: ReturnType<typeof vi.fn>;
  cancelScheduledValues: ReturnType<typeof vi.fn>;
}

interface MockWebAudioGainNode {
  gain: MockWebAudioParam;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

interface MockWebAudioCompressorNode {
  threshold: MockWebAudioParam;
  knee: MockWebAudioParam;
  ratio: MockWebAudioParam;
  attack: MockWebAudioParam;
  release: MockWebAudioParam;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

interface MockWebAudioBufferSourceNode {
  buffer: AudioBuffer | null;
  loop: boolean;
  onended: (() => void) | null;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolveFn!: (value: T) => void;
  let rejectFn!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolveFn = res;
    rejectFn = rej;
  });
  return { promise, resolve: resolveFn, reject: rejectFn };
}

function createMockWebAudioParam(initial: number): MockWebAudioParam {
  const param: MockWebAudioParam = {
    value: initial,
    setValueAtTime: vi.fn((val: number) => {
      param.value = val;
    }),
    linearRampToValueAtTime: vi.fn((val: number) => {
      param.value = val;
    }),
    exponentialRampToValueAtTime: vi.fn((val: number) => {
      param.value = val;
    }),
    setTargetAtTime: vi.fn((val: number) => {
      param.value = val;
    }),
    cancelScheduledValues: vi.fn(),
  };
  return param;
}

interface MockAnnouncerWebAudioHarness {
  gains: MockWebAudioGainNode[];
  compressors: MockWebAudioCompressorNode[];
  bufferSources: MockWebAudioBufferSourceNode[];
  decodeAudioDataSpy: ReturnType<typeof vi.fn>;
  resumeSpy: ReturnType<typeof vi.fn>;
  closeSpy: ReturnType<typeof vi.fn>;
}

function installMockAudioContext(
  customDecode?: (data: ArrayBuffer) => Promise<AudioBuffer>,
): MockAnnouncerWebAudioHarness {
  const gains: MockWebAudioGainNode[] = [];
  const compressors: MockWebAudioCompressorNode[] = [];
  const bufferSources: MockWebAudioBufferSourceNode[] = [];
  const destination = { maxChannelCount: 2 } as unknown as AudioDestinationNode;

  const decodeAudioDataSpy = vi.fn(
    (data: ArrayBuffer): Promise<AudioBuffer> => {
      if (customDecode) {
        return customDecode(data);
      }
      const fakeBuffer = {
        duration: 2.4,
        length: Math.max(1, data.byteLength),
        numberOfChannels: 1,
        sampleRate: 44_100,
      } as unknown as AudioBuffer;
      return Promise.resolve(fakeBuffer);
    },
  );
  const resumeSpy = vi.fn(() => Promise.resolve());
  const closeSpy = vi.fn(() => Promise.resolve());

  class FakeAudioContext {
    public currentTime = 0;
    public sampleRate = 44_100;
    public state: AudioContextState = "running";
    public readonly destination = destination;

    public createGain(): GainNode {
      const node: MockWebAudioGainNode = {
        gain: createMockWebAudioParam(1),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      gains.push(node);
      return node as unknown as GainNode;
    }

    public createDynamicsCompressor(): DynamicsCompressorNode {
      const comp: MockWebAudioCompressorNode = {
        threshold: createMockWebAudioParam(-24),
        knee: createMockWebAudioParam(30),
        ratio: createMockWebAudioParam(12),
        attack: createMockWebAudioParam(0.003),
        release: createMockWebAudioParam(0.25),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      compressors.push(comp);
      return comp as unknown as DynamicsCompressorNode;
    }

    public createBufferSource(): AudioBufferSourceNode {
      const src: MockWebAudioBufferSourceNode = {
        buffer: null,
        loop: false,
        onended: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      bufferSources.push(src);
      return src as unknown as AudioBufferSourceNode;
    }

    public decodeAudioData(data: ArrayBuffer): Promise<AudioBuffer> {
      return decodeAudioDataSpy(data);
    }

    public resume(): Promise<void> {
      return resumeSpy();
    }

    public close(): Promise<void> {
      return closeSpy();
    }
  }

  vi.stubGlobal("AudioContext", FakeAudioContext);

  return {
    gains,
    compressors,
    bufferSources,
    decodeAudioDataSpy,
    resumeSpy,
    closeSpy,
  };
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve();
  }
}

describe("SynthAudio.createAnnouncerAudioPlayer WebAudio clip bus", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fetches, decodes, plays through GainNode(0.96) -> safety limiter, caches AudioBuffers, and deduplicates concurrent loads", async () => {
    const webAudio = installMockAudioContext();
    const fetchSpy = vi.fn((_url: string) =>
      Promise.resolve({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(128)),
      } as unknown as Response),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const audio = new SynthAudio();
    const player = audio.createAnnouncerAudioPlayer();
    const fallbackSpy = vi.fn();
    const clipUrl = getAnnouncerClipUrl("match_start_01", "/");

    expect(player.isPlaying?.()).toBe(false);

    player.play(clipUrl, fallbackSpy);
    expect(player.isPlaying?.()).toBe(true);

    await flushMicrotasks();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      clipUrl,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(webAudio.decodeAudioDataSpy).toHaveBeenCalledTimes(1);
    expect(webAudio.bufferSources.length).toBe(1);
    expect(fallbackSpy).not.toHaveBeenCalled();

    const firstSource = webAudio.bufferSources[0];
    expect(firstSource?.start).toHaveBeenCalledWith(0);
    expect(player.isPlaying?.()).toBe(true);

    // Verify routing: source -> clipGain (0.96) -> announcerBus -> safety limiter -> destination
    const clipGain = webAudio.gains.find(
      (g) => Math.abs(g.gain.value - 0.96) < 1e-6,
    );
    const mixGraph = audio.getMixGraph();
    expect(clipGain).toBeDefined();
    expect(mixGraph?.announcerBus).toBeDefined();
    expect(firstSource?.connect).toHaveBeenCalledWith(clipGain);
    expect(webAudio.compressors.length).toBe(1);
    expect(clipGain?.connect).toHaveBeenCalledWith(mixGraph?.announcerBus);
    expect(
      (mixGraph?.announcerBus as unknown as MockGainNode)?.connect,
    ).toHaveBeenCalledWith(webAudio.compressors[0]);

    // Ending playback clears activeSource and disconnects nodes
    firstSource?.onended?.();
    expect(player.isPlaying?.()).toBe(false);
    expect(firstSource?.disconnect).toHaveBeenCalled();
    expect(clipGain?.disconnect).toHaveBeenCalled();

    // Playing the same URL a second time uses cached AudioBuffer with zero extra fetch or decode
    player.play(clipUrl, fallbackSpy);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(webAudio.decodeAudioDataSpy).toHaveBeenCalledTimes(1);
    expect(webAudio.bufferSources.length).toBe(2);
    expect(webAudio.bufferSources[1]?.start).toHaveBeenCalledWith(0);
    expect(player.isPlaying?.()).toBe(true);
    webAudio.bufferSources[1]?.onended?.();
    expect(player.isPlaying?.()).toBe(false);

    // Concurrent preload + play for an uncached clip deduplicates inflightLoads to 1 fetch
    const koUrl = getAnnouncerClipUrl("ko_01", "/");
    const pendingFetch = createDeferred<Response>();
    fetchSpy.mockImplementationOnce(() => pendingFetch.promise);

    player.preload?.([koUrl]);
    player.play(koUrl, fallbackSpy);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(player.isPlaying?.()).toBe(true);

    pendingFetch.resolve({
      ok: true,
      status: 200,
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(256)),
    } as unknown as Response);
    await flushMicrotasks();

    expect(webAudio.decodeAudioDataSpy).toHaveBeenCalledTimes(2);
    expect(webAudio.bufferSources.length).toBe(3);
    expect(webAudio.bufferSources[2]?.start).toHaveBeenCalledWith(0);

    audio.dispose();
  });

  it("reports isPlaying() and interrupts both in-flight async loads and active AudioBufferSourceNode playback on stop() or newer play()", async () => {
    const webAudio = installMockAudioContext();
    const pendingFirst = createDeferred<Response>();
    const pendingSecond = createDeferred<Response>();
    let callIndex = 0;
    const fetchSpy = vi.fn(() => {
      callIndex += 1;
      if (callIndex === 1) return pendingFirst.promise;
      if (callIndex === 2) return pendingSecond.promise;
      return Promise.resolve({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(64)),
      } as unknown as Response);
    });
    vi.stubGlobal("fetch", fetchSpy);

    const audio = new SynthAudio();
    const player = audio.createAnnouncerAudioPlayer();
    const fallbackFirst = vi.fn();
    const fallbackSecond = vi.fn();
    const fallbackThird = vi.fn();

    const urlA = getAnnouncerClipUrl("whiff_01", "/");
    const urlB = getAnnouncerClipUrl("big_hit_01", "/");
    const urlC = getAnnouncerClipUrl("ko_02", "/");

    // 1. Start urlA, then call stop() while fetch is still in flight
    player.play(urlA, fallbackFirst);
    expect(player.isPlaying?.()).toBe(true);

    player.stop();
    expect(player.isPlaying?.()).toBe(false);

    // Resolving stale urlA after stop() must NOT start playback or fire fallback
    pendingFirst.resolve({
      ok: true,
      status: 200,
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(64)),
    } as unknown as Response);
    await flushMicrotasks();

    expect(webAudio.bufferSources.length).toBe(0);
    expect(fallbackFirst).not.toHaveBeenCalled();
    expect(player.isPlaying?.()).toBe(false);

    // 2. Start urlB, then supersede it with urlC while urlB is still in flight
    player.play(urlB, fallbackSecond);
    expect(player.isPlaying?.()).toBe(true);

    player.play(urlC, fallbackThird);
    expect(player.isPlaying?.()).toBe(true);
    await flushMicrotasks();

    // urlC should now be actively playing
    expect(webAudio.bufferSources.length).toBe(1);
    const sourceC = webAudio.bufferSources[0];
    expect(sourceC?.start).toHaveBeenCalledTimes(1);
    expect(player.isPlaying?.()).toBe(true);

    // Even if stale urlB rejects now, fallbackSecond must NOT fire and sourceC stays playing
    pendingSecond.reject(new Error("Stale network abort"));
    await flushMicrotasks();
    expect(fallbackSecond).not.toHaveBeenCalled();
    expect(fallbackThird).not.toHaveBeenCalled();
    expect(player.isPlaying?.()).toBe(true);

    // 3. Calling stop() while sourceC is actively playing stops and disconnects it immediately
    player.stop();
    expect(player.isPlaying?.()).toBe(false);
    expect(sourceC?.stop).toHaveBeenCalledTimes(1);
    expect(sourceC?.disconnect).toHaveBeenCalled();

    audio.dispose();
  });

  it("invokes onFallback when fetch or decodeAudioData fails, and suppresses onFallback when stopped, muted, or disposed", async () => {
    let failDecode = false;
    installMockAudioContext((data) => {
      if (failDecode) {
        return Promise.reject(new Error("Corrupt MP3 frame"));
      }
      return Promise.resolve({
        duration: 1.8,
        length: Math.max(1, data.byteLength),
        numberOfChannels: 1,
        sampleRate: 44_100,
      } as unknown as AudioBuffer);
    });

    const audio = new SynthAudio();
    const player = audio.createAnnouncerAudioPlayer();

    // Case 1: HTTP 404 (res.ok === false) triggers onFallback
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 404,
          arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
        } as unknown as Response),
      ),
    );
    const fallback404 = vi.fn();
    player.play(getAnnouncerClipUrl("whiff_03", "/"), fallback404);
    await flushMicrotasks();
    expect(fallback404).toHaveBeenCalledTimes(1);
    expect(player.isPlaying?.()).toBe(false);

    // Case 2: Network rejection triggers onFallback
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    const fallbackNetwork = vi.fn();
    player.play(getAnnouncerClipUrl("whiff_04", "/"), fallbackNetwork);
    await flushMicrotasks();
    expect(fallbackNetwork).toHaveBeenCalledTimes(1);
    expect(player.isPlaying?.()).toBe(false);

    // Case 3: decodeAudioData rejection triggers onFallback
    failDecode = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          arrayBuffer: () => Promise.resolve(new ArrayBuffer(32)),
        } as unknown as Response),
      ),
    );
    const fallbackDecode = vi.fn();
    player.play(getAnnouncerClipUrl("self_hit_01", "/"), fallbackDecode);
    await flushMicrotasks();
    expect(fallbackDecode).toHaveBeenCalledTimes(1);
    expect(player.isPlaying?.()).toBe(false);
    failDecode = false;

    // Case 4: Stopping an in-flight failing fetch suppresses onFallback
    const deferredReject = createDeferred<Response>();
    vi.stubGlobal("fetch", vi.fn(() => deferredReject.promise));
    const fallbackStopped = vi.fn();
    player.play(getAnnouncerClipUrl("self_hit_02", "/"), fallbackStopped);
    player.stop();
    deferredReject.reject(new Error("Network down"));
    await flushMicrotasks();
    expect(fallbackStopped).not.toHaveBeenCalled();

    // Case 5: Muting SynthAudio before or during in-flight load stops playback & suppresses onFallback
    const deferredMute = createDeferred<Response>();
    vi.stubGlobal("fetch", vi.fn(() => deferredMute.promise));
    const fallbackMutedDuringLoad = vi.fn();
    player.play(getAnnouncerClipUrl("self_hit_03", "/"), fallbackMutedDuringLoad);
    expect(player.isPlaying?.()).toBe(true);

    audio.setMuted(true);
    expect(player.isPlaying?.()).toBe(false);

    deferredMute.reject(new Error("Offline while muted"));
    await flushMicrotasks();
    expect(fallbackMutedDuringLoad).not.toHaveBeenCalled();

    const fallbackWhileAlreadyMuted = vi.fn();
    player.play(getAnnouncerClipUrl("self_hit_04", "/"), fallbackWhileAlreadyMuted);
    await flushMicrotasks();
    expect(fallbackWhileAlreadyMuted).not.toHaveBeenCalled();

    // Case 6: Unmuting restores normal fallback when WebAudio/fetch is missing, and dispose() silences everything
    audio.setMuted(false);
    const deferredDispose = createDeferred<Response>();
    vi.stubGlobal("fetch", vi.fn(() => deferredDispose.promise));
    const fallbackDisposed = vi.fn();
    player.play(getAnnouncerClipUrl("ko_03", "/"), fallbackDisposed);
    expect(player.isPlaying?.()).toBe(true);

    audio.dispose();
    expect(player.isPlaying?.()).toBe(false);

    deferredDispose.reject(new Error("Disposed"));
    await flushMicrotasks();
    expect(fallbackDisposed).not.toHaveBeenCalled();
  });

  it("emits distinct scenario-specific Chip Barkley commentary for all 6 KO comedy scenarios while preserving 19 event kinds and 99 on-disk clip IDs", () => {
    expect(ANNOUNCER_EVENT_KINDS.length).toBe(19);
    expect(ANNOUNCER_CLIP_IDS.length).toBe(99);

    const clipSet = new Set<string>(ANNOUNCER_CLIP_IDS);
    const announcer = new SarcasticAnnouncer({ now: () => 50_000 });
    const seenByScenario = new Set<string>();

    for (const scenario of KO_SCENARIO_IDS) {
      const first = announcer.announce("ko", {
        actor: "Mole",
        target: "Badger",
        koScenario: scenario,
      });
      expect(first).not.toBeNull();
      expect(first?.tone).toBe("hype");
      expect(first?.text).toContain("Badger");
      expect(first?.text).not.toMatch(/\{[a-zA-Z]+\}/);
      expect(first?.clipId).toBeDefined();
      expect(clipSet.has(first?.clipId ?? "")).toBe(true);
      seenByScenario.add(first?.text ?? "");

      // Second emit for same scenario does not immediately repeat the first line
      const second = announcer.announce("ko", {
        actor: "Mole",
        target: "Badger",
        koScenario: scenario,
      });
      expect(second).not.toBeNull();
      expect(second?.text).not.toBe(first?.text);
    }

    expect(seenByScenario.size).toBe(KO_SCENARIO_IDS.length);
    announcer.dispose();
  });
});
