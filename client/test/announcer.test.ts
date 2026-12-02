import type { OverdriveGadgetId } from "@critter/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ANNOUNCER_EVENT_KINDS,
  ANNOUNCER_TAG,
  DEFAULT_ANNOUNCER_COOLDOWN_MS,
  SarcasticAnnouncer,
  TONE_SPEECH_SETTINGS,
  type AnnouncerCaption,
  type SpeechSynthesisLike,
  type SpeechUtteranceLike,
} from "../src/audio/announcer.js";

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
    clockMs += 3000;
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
    clockMs += 3000;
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
});
