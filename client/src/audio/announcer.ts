import {
  GADGET_CATALOG,
  type GadgetId,
  type KoScenarioId,
  type OverdriveGadgetId,
} from "@critter/shared";

/** All supported broadcast commentary event categories for Chip Barkley's live booth. */
export type AnnouncerEventKind =
  | "match_start"
  | "whiff"
  | "self_hit"
  | "self_ko"
  | "big_hit"
  | "multi_hit"
  | "ko"
  | "water_rescue"
  | "drown_ko"
  | "barrel_chain"
  | "grapple_whiff"
  | "overdrive_granted"
  | "super_weapon_fired"
  | "evo_draft"
  | "apex_unlocked"
  | "turn_timeout"
  | "round_end"
  | "final_flood"
  | "match_end";

/** Ordered catalog of every broadcast commentary event kind. */
export const ANNOUNCER_EVENT_KINDS: readonly AnnouncerEventKind[] = [
  "match_start",
  "whiff",
  "self_hit",
  "self_ko",
  "big_hit",
  "multi_hit",
  "ko",
  "water_rescue",
  "drown_ko",
  "barrel_chain",
  "grapple_whiff",
  "overdrive_granted",
  "super_weapon_fired",
  "evo_draft",
  "apex_unlocked",
  "turn_timeout",
  "round_end",
  "final_flood",
  "match_end",
] as const;

/** Expressive delivery tone mapped directly to Web Speech API pitch & rate. */
export type AnnouncerTone = "deadpan" | "hype" | "normal";

/** Broadcast urgency tier governing anti-spam cooldown and interruption rules. */
export type AnnouncerPriority = "low" | "normal" | "high";

/** Paired neural voice clip ID and broadcast ticker caption template. */
export interface AnnouncerLine {
  readonly clipId: string;
  readonly caption: string;
}

/** Dynamic match context substituted into announcer commentary templates. */
export interface AnnouncerContext {
  actor?: string;
  target?: string;
  weapon?: string;
  damage?: number;
  hitCount?: number;
  round?: number;
  winner?: string;
  gadgetId?: GadgetId;
  koScenario?: KoScenarioId;
}

/** Animated sports-ticker caption payload emitted on every triggered callout. */
export interface AnnouncerCaption {
  text: string;
  tag: string;
  tone: AnnouncerTone;
  durationMs: number;
  clipId?: string;
}

/** Injectable audio clip player contract for pre-rendered neural announcer MP3 playback. */
export interface AnnouncerAudioPlayer {
  play(
    url: string,
    onFallback?: () => void,
    onStarted?: (actualDurationSec: number) => void,
  ): void;
  stop(): void;
  setVolume?(volume: number): void;
  preload?(urls: readonly string[]): void;
  dispose?(): void;
  isPlaying?(): boolean;
}

/** Minimal SpeechSynthesisUtterance contract for browser TTS and deterministic unit tests. */
export interface SpeechUtteranceLike {
  text: string;
  rate: number;
  pitch: number;
  volume: number;
  voice: SpeechSynthesisVoice | null;
}

/** Minimal SpeechSynthesis contract for browser TTS and deterministic unit tests. */
export interface SpeechSynthesisLike {
  speak(utterance: SpeechUtteranceLike): void;
  cancel(): void;
  getVoices?: () => readonly SpeechSynthesisVoice[];
  readonly speaking?: boolean;
}

/** Factory signature for creating speech utterances without coupling to browser globals. */
export type UtteranceFactory = (text: string) => SpeechUtteranceLike;

/** Configuration options for instantiating {@link SarcasticAnnouncer}. */
export interface SarcasticAnnouncerOptions {
  onCaption?: (caption: AnnouncerCaption) => void;
  audioPlayer?: AnnouncerAudioPlayer | null;
  onSpeechStart?: (durationSec: number) => void;
  speechSynthesis?: SpeechSynthesisLike | null;
  createUtterance?: UtteranceFactory;
  now?: () => number;
  cooldownMs?: number;
  seed?: number;
}

/** Signature Critter Siege broadcast booth banner tag. */
export const ANNOUNCER_TAG = "CHIP BARKLEY · LIVE COMMENTARY";

/** Default minimum interval (ms) between non-high commentary events. */
export const DEFAULT_ANNOUNCER_COOLDOWN_MS = 2200;

/** Web Speech API prosody settings per expressive broadcast tone. */
export const TONE_SPEECH_SETTINGS: Readonly<
  Record<AnnouncerTone, Readonly<{ rate: number; pitch: number }>>
> = {
  deadpan: { rate: 0.94, pitch: 0.86 },
  hype: { rate: 1.13, pitch: 1.14 },
  normal: { rate: 1.03, pitch: 0.98 },
};

/** Cache-busting query string version for pre-rendered neural announcer MP3 clips. */
export const ANNOUNCER_AUDIO_VERSION = "v2";

/** Resolve the pre-rendered neural announcer MP3 URL for any clip ID. */
export function getAnnouncerClipUrl(
  clipId: string,
  baseOverride?: string,
): string {
  const raw = (baseOverride ?? import.meta.env?.BASE_URL ?? "/").trim();
  const base = !raw ? "/" : raw.endsWith("/") ? raw : `${raw}/`;
  const cleanId = clipId.replace(/^\/+/, "");
  return `${base}audio/announcer/${cleanId}.mp3?v=${ANNOUNCER_AUDIO_VERSION}`;
}

const EVENT_TONES: Readonly<Record<AnnouncerEventKind, AnnouncerTone>> = {
  match_start: "normal",
  whiff: "deadpan",
  self_hit: "deadpan",
  self_ko: "deadpan",
  big_hit: "hype",
  multi_hit: "hype",
  ko: "hype",
  water_rescue: "deadpan",
  drown_ko: "hype",
  barrel_chain: "hype",
  grapple_whiff: "deadpan",
  overdrive_granted: "hype",
  super_weapon_fired: "hype",
  evo_draft: "normal",
  apex_unlocked: "hype",
  turn_timeout: "deadpan",
  round_end: "normal",
  final_flood: "hype",
  match_end: "hype",
};

const EVENT_PRIORITIES: Readonly<Record<AnnouncerEventKind, AnnouncerPriority>> = {
  match_start: "normal",
  whiff: "low",
  self_hit: "normal",
  self_ko: "high",
  big_hit: "normal",
  multi_hit: "normal",
  ko: "high",
  water_rescue: "normal",
  drown_ko: "high",
  barrel_chain: "normal",
  grapple_whiff: "low",
  overdrive_granted: "high",
  super_weapon_fired: "high",
  evo_draft: "normal",
  apex_unlocked: "high",
  turn_timeout: "low",
  round_end: "normal",
  final_flood: "high",
  match_end: "high",
};

const EVENT_LINES: Readonly<Record<AnnouncerEventKind, readonly AnnouncerLine[]>> = {
  match_start: [
    {
      clipId: "match_start_01",
      caption:
        "Welcome back to Critter Siege! Round {round} is live, the island is fresh, and nobody read the safety manual.",
    },
    {
      clipId: "match_start_02",
      caption:
        "Chip Barkley in the booth for Round {round}! Place your bets on who blasts their own paws off first.",
    },
    {
      clipId: "match_start_03",
      caption:
        "Round {round} is underway! Scenic cliffs, crisp breeze, and several heavily armed woodland disasters.",
    },
    {
      clipId: "match_start_04",
      caption:
        "We are live for Round {round}! That island took millennia to form and our contenders plan to wreck it in three minutes.",
    },
  ],
  whiff: [
    {
      clipId: "whiff_01",
      caption:
        "{actor} fires {weapon} straight into the scenic void. Somewhere, a seagull is deeply offended.",
    },
    {
      clipId: "whiff_02",
      caption:
        "Zero damage from {actor}. Folks, that shot wasn't even in the same postal code as a target.",
    },
    {
      clipId: "whiff_03",
      caption:
        "And {actor} unleashes {weapon} at absolutely nothing. Truly a masterclass in warning shots.",
    },
    {
      clipId: "whiff_04",
      caption:
        "If the goal was to intimidate empty air with {weapon}, {actor} just won MVP.",
    },
  ],
  self_hit: [
    {
      clipId: "self_hit_01",
      caption:
        "{actor} just nailed themselves with {weapon} for {damage} damage. Bold new strategy: cut out the middleman.",
    },
    {
      clipId: "self_hit_02",
      caption:
        "Outstanding accuracy by {actor}—unfortunately, the target was {actor} for {damage} self-inflicted damage.",
    },
    {
      clipId: "self_hit_03",
      caption:
        "{actor} eats {damage} damage from their own {weapon}. Somebody check if their sights are bolted on backwards.",
    },
    {
      clipId: "self_hit_04",
      caption:
        "Look at that replay: {actor} launches {weapon} and immediately regrets every life choice for {damage} damage.",
    },
  ],
  self_ko: [
    {
      clipId: "self_ko_01",
      caption:
        "{actor} just eliminated themselves with {weapon}. Pack it up, folks—peak comedy achieved.",
    },
    {
      clipId: "self_ko_02",
      caption:
        "Unbelievable! {actor} took one look at the scoreboard and decided to KO themselves with {weapon}.",
    },
    {
      clipId: "self_ko_03",
      caption:
        "{actor} is out, courtesy of {actor}! Their biggest rival today was clearly their own trigger paw.",
    },
    {
      clipId: "self_ko_04",
      caption:
        "And {actor} blasts themselves straight off the roster! Somebody revoke their {weapon} license immediately.",
    },
  ],
  big_hit: [
    {
      clipId: "big_hit_01",
      caption:
        "BOOM! {actor} drills {target} with {weapon} for {damage} damage—you could hear that crunch from orbit!",
    },
    {
      clipId: "big_hit_02",
      caption:
        "Oh, what a wallop! {actor} tags {target} for {damage} with {weapon}, and that fur is never sitting flat again!",
    },
    {
      clipId: "big_hit_03",
      caption:
        "STOP THE PRESSES! {actor} unloads {weapon} right into {target} for a monstrous {damage} damage!",
    },
    {
      clipId: "big_hit_04",
      caption:
        "Bullseye! {actor} threads {weapon} straight into {target} for {damage}! That one left a crater in their pride!",
    },
  ],
  multi_hit: [
    {
      clipId: "multi_hit_01",
      caption:
        "MULTI-HIT MAYHEM! {actor} tags {hitCount} critters at once with {weapon}—efficiency at its finest!",
    },
    {
      clipId: "multi_hit_02",
      caption:
        "{actor} just turned {weapon} into a group discount, clipping {hitCount} targets in a single blast!",
    },
    {
      clipId: "multi_hit_03",
      caption:
        "CARNAGE ON THE RIDGE! {actor} connects on {hitCount} contenders with one {weapon}—what a sweep!",
    },
    {
      clipId: "multi_hit_04",
      caption:
        "{actor} bowls a {hitCount}-critter strike with {weapon}! Put that replay straight in the Critter Siege hall of fame!",
    },
  ],
  ko: [
    {
      clipId: "ko_01",
      caption:
        "KNOCKOUT! {actor} sends {target} packing with {weapon}—clean out of the round!",
    },
    {
      clipId: "ko_02",
      caption:
        "GOODNIGHT, {target}! {actor} closes the curtain with {weapon} and the crowd goes wild!",
    },
    {
      clipId: "ko_03",
      caption:
        "DOWN GOES {target}! {actor} stamps their ticket with {weapon}! No comeback from that crater!",
    },
    {
      clipId: "ko_04",
      caption:
        "AND {target} IS OUTTA HERE! {actor} seals the elimination with {weapon}—pure broadcast gold!",
    },
  ],
  water_rescue: [
    {
      clipId: "water_rescue_01",
      caption:
        "{actor} goes for an unplanned swim and gets boinged back to shore minus {damage} HP. Ten out of ten belly flop.",
    },
    {
      clipId: "water_rescue_02",
      caption:
        "Splashdown for {actor}! The emergency spring-buoy saves them for {damage} damage, though their dignity stayed underwater.",
    },
    {
      clipId: "water_rescue_03",
      caption:
        "Lifeguard patrol rescues {actor} at the cost of {damage} HP! Next time, maybe bring floaties.",
    },
    {
      clipId: "water_rescue_04",
      caption:
        "{actor} discovers the island's edge the hard way—rescued back to land, minus {damage} HP and all their cool factor.",
    },
  ],
  drown_ko: [
    {
      clipId: "drown_ko_01",
      caption:
        "SPLASH AND GONE! {target} sleeps with the sea bass—no buoyancy rescue left for that plunge!",
    },
    {
      clipId: "drown_ko_02",
      caption:
        "DEEP-SEA ELIMINATION! {target} sinks straight out of Round {round}—somebody toss down a snorkel!",
    },
    {
      clipId: "drown_ko_03",
      caption:
        "GONE UNDER! {target} hits the drink for the final time—the tide claims another contender!",
    },
    {
      clipId: "drown_ko_04",
      caption:
        "WHAT A PLUNGE! {target} waves goodbye from below the waterline—knocked out by pure gravity and salt water!",
    },
  ],
  barrel_chain: [
    {
      clipId: "barrel_chain_01",
      caption:
        "CHAIN REACTION! {actor} pops a Blast Barrel and turns the whole ridge into an unscheduled fireworks show!",
    },
    {
      clipId: "barrel_chain_02",
      caption:
        "KABOOM ON KABOOM! {actor} sets off the island hazards—safety inspectors are definitely shutting this arena down!",
    },
    {
      clipId: "barrel_chain_03",
      caption:
        "DOMINO DETONATION! {actor} triggers a Blast Barrel chain and rewrites the local geology!",
    },
    {
      clipId: "barrel_chain_04",
      caption:
        "OH, THE SPARKS! {actor} ignites a barrel cascade—who keeps leaving explosives on scenic cliffs anyway?!",
    },
  ],
  grapple_whiff: [
    {
      clipId: "grapple_whiff_01",
      caption:
        "{actor} fires the Vine Grapple at pure open sky. Bold attempt to climb the atmosphere.",
    },
    {
      clipId: "grapple_whiff_02",
      caption:
        "{actor} tries to grapple thin air. Spoiler alert from physics: clouds are not load-bearing.",
    },
    {
      clipId: "grapple_whiff_03",
      caption:
        "{actor}'s Vine Grapple snaps back empty-handed. Maybe aim at the giant rock next time.",
    },
    {
      clipId: "grapple_whiff_04",
      caption:
        "Zero latch for {actor}! That Vine Grapple just gave the breeze a polite high-five.",
    },
  ],
  overdrive_granted: [
    {
      clipId: "overdrive_granted_01",
      caption:
        "FINAL MINUTE OVERDRIVE! Round {round} unlocks {weapon} for everyone—lock the booth doors!",
    },
    {
      clipId: "overdrive_granted_02",
      caption:
        "SIRENS BLARING! Round {round} Overdrive drops {weapon} into every paw—things are about to get unhinged!",
    },
    {
      clipId: "overdrive_granted_03",
      caption:
        "FINAL MINUTE MADNESS! {weapon} is live across the arena in Round {round}—subtlety has officially left the building!",
    },
  ],
  super_weapon_fired: [
    {
      clipId: "super_weapon_fired_01",
      caption:
        "SUPER-WEAPON INBOUND! {actor} just unleashed {weapon}—everybody duck and pray!",
    },
    {
      clipId: "super_weapon_fired_02",
      caption:
        "HOLD EVERYTHING! {actor} pulls the trigger on {weapon} and voids the island's warranty!",
    },
    {
      clipId: "super_weapon_fired_03",
      caption:
        "OH MY GOODNESS! {actor} launches {weapon}—our insurance agent just fainted in the truck!",
    },
  ],
  evo_draft: [
    {
      clipId: "evo_draft_01",
      caption:
        "{actor} cracks open an Evo Pod and bolts on fresh hardware—evolution just got tactical.",
    },
    {
      clipId: "evo_draft_02",
      caption:
        "{actor} snags a new mutation from the Evo Draft! Science says that definitely breaks three wildlife treaties.",
    },
    {
      clipId: "evo_draft_03",
      caption:
        "Upgrade alert! {actor} finishes an Evo Draft and comes out looking twice as mean.",
    },
  ],
  apex_unlocked: [
    {
      clipId: "apex_unlocked_01",
      caption:
        "APEX SYNERGY ONLINE! {actor} just evolved into an absolute siege monster—sound the alarm!",
    },
    {
      clipId: "apex_unlocked_02",
      caption:
        "APEX UNLOCKED! {actor} just turned from scrappy woodland critter into a walking final boss!",
    },
    {
      clipId: "apex_unlocked_03",
      caption:
        "CROWD ON ITS FEET! {actor} activates Apex synergy—somebody call wildlife control immediately!",
    },
  ],
  turn_timeout: [
    {
      clipId: "turn_timeout_01",
      caption:
        "Time's up for {actor}! Apparently staring dramatically into the wind counts as a turn now.",
    },
    {
      clipId: "turn_timeout_02",
      caption:
        "{actor} lets the shot clock hit zero. Bold pacifist stance in an artillery match.",
    },
    {
      clipId: "turn_timeout_03",
      caption:
        "{actor} ran out of time! Analysis paralysis: one, {actor}: zero.",
    },
    {
      clipId: "turn_timeout_04",
      caption:
        "Shot clock violation on {actor}! Next time, maybe pull the trigger before next Tuesday.",
    },
  ],
  round_end: [
    {
      clipId: "round_end_01",
      caption:
        "That's a wrap on Round {round}! {winner} takes the round—catch your breath before the Armory opens.",
    },
    {
      clipId: "round_end_02",
      caption:
        "Round {round} is in the books! {winner} stands tall while the terrain crew sweeps up the rubble.",
    },
    {
      clipId: "round_end_03",
      caption:
        "Buzzer sounds on Round {round}! {winner} claims the bragging rights—let's see who upgrades next.",
    },
  ],
  final_flood: [
    {
      clipId: "final_flood_01",
      caption:
        "THE FINAL DELUGE IS HERE! The ocean is rising fast—climb for the peaks or learn to breathe water!",
    },
    {
      clipId: "final_flood_02",
      caption:
        "FLOOD WARNING! High tide is swallowing the island—last dry paws win it all!",
    },
    {
      clipId: "final_flood_03",
      caption:
        "ALL HANDS TO HIGH GROUND! The Final Deluge just turned this island into a shrinking bathtub!",
    },
  ],
  match_end: [
    {
      clipId: "match_end_01",
      caption:
        "THAT'S THE MATCH! {winner} conquers Critter Siege! Confetti cannons—just please aim them away from the booth!",
    },
    {
      clipId: "match_end_02",
      caption:
        "GAME, SET, CRATER! {winner} takes the Critter Siege crown in unforgettable style!",
    },
    {
      clipId: "match_end_03",
      caption:
        "FINAL HORN! {winner} hoists the Critter Siege trophy while the rest of the island files for repairs!",
    },
  ],
};

const OVERDRIVE_GRANTED_LINES: Readonly<
  Record<OverdriveGadgetId, readonly AnnouncerLine[]>
> = {
  napalm_bomb: [
    {
      clipId: "od_grant_napalm_01",
      caption:
        "ROUND {round} OVERDRIVE! Everyone just received a Napalm Firebomb—somebody cancel the island fire permit!",
    },
    {
      clipId: "od_grant_napalm_02",
      caption:
        "OH BOY! Napalm Firebombs are live for the final minute! Hope everybody brought marshmallows and asbestos fur!",
    },
    {
      clipId: "od_grant_napalm_03",
      caption:
        "NAPALM FIREBOMBS ONLINE! Every contender gets a six-fireball carpet blast—good luck finding cool grass!",
    },
  ],
  thunder_barrage: [
    {
      clipId: "od_grant_thunder_01",
      caption:
        "ROUND {round} OVERDRIVE! Thunderhead Strike is live—every critter just got hired by the weather department!",
    },
    {
      clipId: "od_grant_thunder_02",
      caption:
        "HIGH VOLTAGE WARNING! Everyone unlocks Thunderhead Strike for the final minute—stand away from tall rocks!",
    },
    {
      clipId: "od_grant_thunder_03",
      caption:
        "LIGHTNING ON DEMAND! Every contender receives Thunderhead Strike—nature called and it's furious!",
    },
  ],
  meteor_swarm: [
    {
      clipId: "od_grant_meteor_01",
      caption:
        "ROUND {round} OVERDRIVE! Meteor Swarm is live—yes, our critters now have orbital rock-drop clearance!",
    },
    {
      clipId: "od_grant_meteor_02",
      caption:
        "EXTINCTION-LEVEL FINAL MINUTE! Meteor Swarm drops into every paw—dinosaurs everywhere just shuddered!",
    },
    {
      clipId: "od_grant_meteor_03",
      caption:
        "ASTROLOGY FORECAST: PAIN! Meteor Swarm is armed across the island—helmets will NOT be sufficient!",
    },
  ],
  singularity_rift: [
    {
      clipId: "od_grant_singularity_01",
      caption:
        "ROUND {round} OVERDRIVE! Singularity Rift is live—who gave woodland critters pocket black holes?!",
    },
    {
      clipId: "od_grant_singularity_02",
      caption:
        "PHYSICS JUST QUIT! Every contender unlocks Singularity Rift—vacuum-packed chaos for the final minute!",
    },
    {
      clipId: "od_grant_singularity_03",
      caption:
        "EVENT HORIZON ALERT! Singularity Rifts are live—scientists are screaming and I am loving every second!",
    },
  ],
  acorn_nuke: [
    {
      clipId: "od_grant_nuke_01",
      caption:
        "ROUND {round} RED ALERT! THE ACORN NUKE IS LIVE! Every critter holds island-splitting doom in one fuzzy paw!",
    },
    {
      clipId: "od_grant_nuke_02",
      caption:
        "THE BIG NUT HAS DROPPED! Everyone just received an Acorn Nuke—I am moving the broadcast booth to a submarine!",
    },
    {
      clipId: "od_grant_nuke_03",
      caption:
        "SOUND EVERY KLAXON! Acorn Nukes just armed across the arena—say goodbye to half the geography!",
    },
  ],
};

const OVERDRIVE_FIRED_LINES: Readonly<
  Record<OverdriveGadgetId, readonly AnnouncerLine[]>
> = {
  napalm_bomb: [
    {
      clipId: "od_fire_napalm_01",
      caption:
        "{actor} lets the Napalm Firebomb rip! Six scorching fireballs—hope everyone likes their cliffs extra crispy!",
    },
    {
      clipId: "od_fire_napalm_02",
      caption:
        "FIRE IN THE HOLE! {actor} carpets the ridge with a Napalm Firebomb—the local flora is filing a complaint!",
    },
    {
      clipId: "od_fire_napalm_03",
      caption:
        "SCORCHED EARTH! {actor} drops a Napalm Firebomb right into the fray—somebody grab a firehose!",
    },
  ],
  thunder_barrage: [
    {
      clipId: "od_fire_thunder_01",
      caption:
        "{actor} calls down the Thunderhead Strike! Five consecutive lightning bolts—guaranteed to frizz every tail in range!",
    },
    {
      clipId: "od_fire_thunder_02",
      caption:
        "ZAP, CRACK, BOOM! {actor} fires Thunderhead Strike and turns the ridge into a giant Tesla coil!",
    },
    {
      clipId: "od_fire_thunder_03",
      caption:
        "SKY-HIGH VOLTAGE! {actor} unleashes Thunderhead Strike—lightning really DOES strike five times in the same spot!",
    },
  ],
  meteor_swarm: [
    {
      clipId: "od_fire_meteor_01",
      caption:
        "{actor} triggers Meteor Swarm! Seven flaming sky-boulders incoming—check your homeowners insurance!",
    },
    {
      clipId: "od_fire_meteor_02",
      caption:
        "LOOK UP! {actor} rains a full Meteor Swarm onto the island—pure orbital landscaping!",
    },
    {
      clipId: "od_fire_meteor_03",
      caption:
        "{actor} unleashes Meteor Swarm! That cliff used to be a landmark; now it's gravel!",
    },
  ],
  singularity_rift: [
    {
      clipId: "od_fire_singularity_01",
      caption:
        "{actor} fires a Singularity Rift! Watch everybody get vacuumed straight into cosmic regret!",
    },
    {
      clipId: "od_fire_singularity_02",
      caption:
        "BLACK HOLE INBOUND! {actor} rips open a Singularity Rift—first the group hug, then the supernova!",
    },
    {
      clipId: "od_fire_singularity_03",
      caption:
        "SPACE-TIME SHATTERED! {actor} unleashes Singularity Rift—nobody escapes that cosmic blender!",
    },
  ],
  acorn_nuke: [
    {
      clipId: "od_fire_nuke_01",
      caption:
        "ACORN NUKE LAUNCHED BY {actor}! EVERYBODY TAKE COVER—THAT MUSHROOM CLOUD IS VISIBLE FROM SPACE!",
    },
    {
      clipId: "od_fire_nuke_02",
      caption:
        "{actor} JUST PRESSED THE BIG BUTTON! ACORN NUKE INBOUND—GOODBYE ISLAND, IT WAS NICE KNOWING YOU!",
    },
    {
      clipId: "od_fire_nuke_03",
      caption:
        "MY MICROPHONE IS MELTING! {actor} drops the Acorn Nuke—an apocalyptic blast for the history books!",
    },
  ],
};

/** Complete catalog of all 99 unique pre-rendered neural announcer MP3 clip IDs. */
export const ANNOUNCER_CLIP_IDS: readonly string[] = Array.from(
  new Set<string>([
    ...Object.values(EVENT_LINES).flatMap((lines) =>
      lines.map((line) => line.clipId),
    ),
    ...Object.values(OVERDRIVE_GRANTED_LINES).flatMap((lines) =>
      lines.map((line) => line.clipId),
    ),
    ...Object.values(OVERDRIVE_FIRED_LINES).flatMap((lines) =>
      lines.map((line) => line.clipId),
    ),
  ]),
);

const STARTER_PRELOAD_CLIP_IDS: readonly string[] = [
  "match_start_01",
  "match_start_02",
  "whiff_01",
  "big_hit_01",
  "ko_01",
];

const FALLBACK_LINE: AnnouncerLine = {
  clipId: "match_start_01",
  caption: "Live from Critter Siege!",
};

const KO_SCENARIO_LINES: Readonly<
  Record<KoScenarioId, readonly AnnouncerLine[]>
> = {
  stratosphere_yeet: [
    {
      clipId: "ko_01",
      caption:
        "BLASTING OFF AGAIN! {target} just entered low-earth orbit—somebody wave at that twinkle star!",
    },
    {
      clipId: "ko_02",
      caption:
        "SKYWARD YEET! {target} didn't just lose the round, they left the atmosphere with a cartoon DING!",
    },
    {
      clipId: "ko_04",
      caption:
        "HOUSTON, WE HAVE A CRITTER! {actor} launched {target} straight into the stratosphere!",
    },
  ],
  anvil_pancake: [
    {
      clipId: "ko_03",
      caption:
        "PANCAKED! A giant cartoon anvil just flattened {target} into a cozy woodland doormat!",
    },
    {
      clipId: "ko_02",
      caption:
        "GRAVITY WINS BY KO! {target} is seeing three golden dizzy stars and zero comeback!",
    },
    {
      clipId: "ko_01",
      caption:
        "SPECIAL DELIVERY FROM ABOVE! {target} caught an iron anvil right on the noggin!",
    },
  ],
  ufo_abduction: [
    {
      clipId: "ko_04",
      caption:
        "BEAMED UP! Aliens just abducted {target} mid-match—does that count as a ring-out?!",
    },
    {
      clipId: "ko_01",
      caption:
        "TRACTOR BEAM EXPRESS! {target} is someone else's galaxy's problem now!",
    },
    {
      clipId: "ko_03",
      caption:
        "CLOSE ENCOUNTER OF THE KO KIND! A flying saucer just yoinked {target} off the island!",
    },
  ],
  balloon_deflate: [
    {
      clipId: "ko_02",
      caption:
        "PFFFFFT! {target} just deflated like a birthday balloon and corkscrewed into next week!",
    },
    {
      clipId: "ko_03",
      caption:
        "AIR LOSS CONFIRMED! {target} sputtered clear off the archipelago—what a majestic exit!",
    },
    {
      clipId: "ko_04",
      caption:
        "WHO LET THE AIR OUT?! {target} zipped away in full cartoon balloon loops!",
    },
  ],
  spring_ejector: [
    {
      clipId: "ko_01",
      caption:
        "BOING! {target} hit a giant brass spring-trap and left a tiny white surrender flag behind!",
    },
    {
      clipId: "ko_03",
      caption:
        "SPRING-LOADED EXIT! {target} was politely catapulted out of the round—white flag waving!",
    },
    {
      clipId: "ko_02",
      caption:
        "RETURN TO SENDER! That coil spring just launched {target} head-over-heels into retirement!",
    },
  ],
  rubber_ducky_float: [
    {
      clipId: "drown_ko_01",
      caption:
        "BATH TIME! {target} splashed down and sailed off into the sunset aboard a giant rubber ducky!",
    },
    {
      clipId: "drown_ko_02",
      caption:
        "SQUEAK-SQUEAK, GOODNIGHT! {target} traded artillery for rubber-ducky navigation!",
    },
    {
      clipId: "drown_ko_04",
      caption:
        "BUBBLES UP! {target} flopped onto a cheerful yellow ducky and spun right out of the match!",
    },
  ],
};

function isKoScenarioId(id: KoScenarioId | undefined): id is KoScenarioId {
  return (
    id === "stratosphere_yeet" ||
    id === "anvil_pancake" ||
    id === "ufo_abduction" ||
    id === "balloon_deflate" ||
    id === "spring_ejector" ||
    id === "rubber_ducky_float"
  );
}

function isOverdriveGadgetId(id: GadgetId | undefined): id is OverdriveGadgetId {
  return (
    id === "napalm_bomb" ||
    id === "thunder_barrage" ||
    id === "meteor_swarm" ||
    id === "singularity_rift" ||
    id === "acorn_nuke"
  );
}

interface SpeechGlobalScope {
  speechSynthesis?: SpeechSynthesisLike;
  SpeechSynthesisUtterance?: new (text?: string) => SpeechUtteranceLike;
}

function getDefaultSpeechSynthesis(): SpeechSynthesisLike | null {
  const scope = globalThis as unknown as SpeechGlobalScope;
  const synth = scope.speechSynthesis;
  if (
    !synth ||
    typeof synth.speak !== "function" ||
    typeof synth.cancel !== "function"
  ) {
    return null;
  }
  return synth;
}

function getDefaultUtteranceFactory(): UtteranceFactory | null {
  const scope = globalThis as unknown as SpeechGlobalScope;
  const Ctor = scope.SpeechSynthesisUtterance;
  if (typeof Ctor !== "function") {
    return null;
  }
  return (text: string): SpeechUtteranceLike => new Ctor(text);
}

function createBrowserAudioPlayer(): AnnouncerAudioPlayer {
  const cache = new Map<string, HTMLAudioElement>();
  let activeAudio: HTMLAudioElement | null = null;
  let userVolume = 1.0;

  const getOrCreateAudio = (url: string): HTMLAudioElement => {
    let el = cache.get(url);
    if (!el) {
      el = new Audio(url);
      el.preload = "auto";
      el.volume = Math.max(0, Math.min(1, 0.98 * userVolume));
      cache.set(url, el);
    }
    return el;
  };

  const stop = (): void => {
    if (!activeAudio) {
      return;
    }
    const prev = activeAudio;
    activeAudio = null;
    try {
      prev.onended = null;
      prev.pause();
      prev.currentTime = 0;
    } catch {
      // Safe cleanup in restricted browser contexts
    }
  };

  return {
    play(url: string, onFallback?: () => void): void {
      stop();
      try {
        const el = getOrCreateAudio(url);
        el.volume = Math.max(0, Math.min(1, 0.98 * userVolume));
        try {
          el.currentTime = 0;
        } catch {
          // Ignore seek errors before audio metadata finishes loading
        }
        activeAudio = el;
        el.onended = () => {
          if (activeAudio === el) {
            activeAudio = null;
          }
        };
        const playPromise = el.play();
        if (playPromise && typeof playPromise.catch === "function") {
          void playPromise.catch(() => {
            if (activeAudio === el) {
              activeAudio = null;
              onFallback?.();
            }
          });
        }
      } catch {
        activeAudio = null;
        onFallback?.();
      }
    },
    stop,
    setVolume(volume: number): void {
      userVolume = Number.isFinite(volume)
        ? Math.max(0, Math.min(1, volume))
        : 1.0;
      const effective = Math.max(0, Math.min(1, 0.98 * userVolume));
      if (activeAudio) {
        try {
          activeAudio.volume = effective;
        } catch {
          // Safe fallback in restricted browser contexts
        }
      }
      for (const el of cache.values()) {
        try {
          el.volume = effective;
        } catch {
          // Safe fallback in restricted browser contexts
        }
      }
    },
    preload(urls: readonly string[]): void {
      for (const url of urls) {
        try {
          getOrCreateAudio(url);
        } catch {
          // Safely ignore browser preload restrictions
        }
      }
    },
    dispose(): void {
      stop();
      for (const el of cache.values()) {
        try {
          el.onended = null;
          el.pause();
          el.src = "";
          if (typeof el.load === "function") {
            el.load();
          }
        } catch {
          // Safe cleanup in restricted browser contexts
        }
      }
      cache.clear();
    },
    isPlaying(): boolean {
      return activeAudio !== null && !activeAudio.paused && !activeAudio.ended;
    },
  };
}

function scoreEnglishVoice(voice: SpeechSynthesisVoice): number {
  const lang = voice.lang.toLowerCase();
  const name = voice.name;
  let score = 0;

  if (/natural|neural/i.test(name)) {
    score += 100;
  }
  if (/google\s+us\s+english|google\s+uk\s+english\s+male/i.test(name)) {
    score += 60;
  }
  if (/andrew|brian|roger|guy|daniel|samantha|alex|aria/i.test(name)) {
    score += 35;
  }
  if (/microsoft\s+(david|zira|mark)/i.test(name)) {
    score -= 40;
  }

  if (lang.startsWith("en-us")) {
    score += 15;
  } else if (lang.startsWith("en-gb") || lang.startsWith("en-au")) {
    score += 10;
  } else {
    score += 5;
  }

  return score;
}

function resolveWeaponLabel(context?: AnnouncerContext): string {
  const explicit = context?.weapon?.trim();
  if (explicit) {
    return explicit;
  }
  if (context?.gadgetId) {
    const def = GADGET_CATALOG[context.gadgetId];
    if (def?.name) {
      return def.name;
    }
  }
  return "that artillery piece";
}

function formatTemplate(template: string, context?: AnnouncerContext): string {
  const actor = context?.actor?.trim() || "Our contender";
  const target = context?.target?.trim() || "the rival";
  const weapon = resolveWeaponLabel(context);
  const damage =
    context?.damage !== undefined && Number.isFinite(context.damage)
      ? String(Math.max(0, Math.round(context.damage)))
      : "heavy";
  const hitCount =
    context?.hitCount !== undefined && Number.isFinite(context.hitCount)
      ? String(Math.max(2, Math.round(context.hitCount)))
      : "multiple";
  const round =
    context?.round !== undefined && Number.isFinite(context.round)
      ? String(Math.max(1, Math.round(context.round)))
      : "this";
  const winner = context?.winner?.trim() || "the last critter standing";

  return template
    .replaceAll("{actor}", actor)
    .replaceAll("{target}", target)
    .replaceAll("{weapon}", weapon)
    .replaceAll("{damage}", damage)
    .replaceAll("{hitCount}", hitCount)
    .replaceAll("{round}", round)
    .replaceAll("{winner}", winner);
}

function computeCaptionDurationMs(text: string, tone: AnnouncerTone): number {
  const msPerChar = tone === "hype" ? 46 : tone === "deadpan" ? 56 : 50;
  const raw = 1500 + text.length * msPerChar;
  return Math.max(3200, Math.min(6800, Math.round(raw)));
}

/**
 * Sarcastic, candid live sports broadcast commentator ("Chip Barkley") for Critter Siege.
 * Plays pre-rendered studio-mastered neural voice MP3 clips in browser environments with
 * automatic fallback to ranked browser Web Speech API voices, while emitting animated
 * sports-ticker captions unconditionally on triggered events.
 * Safe in headless Node/Vitest environments where `Audio` and `speechSynthesis` are unavailable.
 */
export class SarcasticAnnouncer {
  private onCaptionHandler: ((caption: AnnouncerCaption) => void) | null;
  private readonly audioPlayer: AnnouncerAudioPlayer | null;
  private readonly onSpeechStart: ((durationSec: number) => void) | null;
  private readonly speech: SpeechSynthesisLike | null;
  private readonly utteranceFactory: UtteranceFactory | null;
  private readonly now: () => number;
  private readonly cooldownMs: number;
  private readonly recentHistory = new Map<string, number[]>();
  private rngState: number;
  private muted = false;
  private masterMuted = false;
  private volume = 1.0;
  private disposed = false;
  private lastEmitMs = Number.NEGATIVE_INFINITY;
  private activeSpeechUntilMs = Number.NEGATIVE_INFINITY;
  private activeSpeechPriority: AnnouncerPriority | null = null;
  private pendingHighTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingHighEvent: {
    kind: AnnouncerEventKind;
    context?: AnnouncerContext;
  } | null = null;

  public constructor(options?: SarcasticAnnouncerOptions) {
    this.onCaptionHandler = options?.onCaption ?? null;
    this.onSpeechStart = options?.onSpeechStart ?? null;
    this.speech =
      options?.speechSynthesis === undefined
        ? getDefaultSpeechSynthesis()
        : options.speechSynthesis;
    this.utteranceFactory =
      options?.createUtterance ??
      (this.speech
        ? (getDefaultUtteranceFactory() ??
          ((text: string): SpeechUtteranceLike => ({
            text,
            rate: 1,
            pitch: 1,
            volume: 1,
            voice: null,
          })))
        : null);
    this.audioPlayer =
      options?.audioPlayer !== undefined
        ? options.audioPlayer
        : options?.speechSynthesis === undefined && typeof Audio === "function"
          ? createBrowserAudioPlayer()
          : null;
    this.now = options?.now ?? (() => Date.now());
    const rawCooldown = options?.cooldownMs ?? DEFAULT_ANNOUNCER_COOLDOWN_MS;
    this.cooldownMs = Number.isFinite(rawCooldown)
      ? Math.max(0, rawCooldown)
      : DEFAULT_ANNOUNCER_COOLDOWN_MS;
    const rawSeed = options?.seed ?? 0x51a9c3;
    this.rngState =
      (Number.isFinite(rawSeed) ? Math.floor(rawSeed) : 0x51a9c3) >>> 0;
    if (this.rngState === 0) {
      this.rngState = 0x51a9c3;
    }
  }

  /** Attach or clear the animated broadcast ticker caption listener. */
  public setOnCaption(handler: ((caption: AnnouncerCaption) => void) | null): void {
    if (this.disposed) {
      return;
    }
    this.onCaptionHandler = handler;
  }

  /** Warm the audio cache for opening-turn clips so first-line playback triggers with zero latency. */
  public preloadMatchClips(): void {
    if (this.disposed || !this.audioPlayer?.preload) {
      return;
    }
    try {
      const urls = STARTER_PRELOAD_CLIP_IDS.map((clipId) =>
        getAnnouncerClipUrl(clipId),
      );
      this.audioPlayer.preload(urls);
    } catch {
      // Safe fallback in restricted browser contexts
    }
  }

  /** Mute or unmute spoken commentary independently of captions and master SFX. */
  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.cancelSpeech();
    }
  }

  /** Return whether the announcer voice itself is muted. */
  public isMuted(): boolean {
    return this.muted;
  }

  /** Toggle announcer voice mute and return the new muted state. */
  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  /** Synchronize global master mute state (silences spoken audio while preserving ticker captions). */
  public setMasterMuted(muted: boolean): void {
    this.masterMuted = muted;
    if (muted) {
      this.cancelSpeech();
    }
  }

  /** Return whether global master mute is currently silencing spoken commentary. */
  public isMasterMuted(): boolean {
    return this.masterMuted;
  }

  /** Set announcer volume (0..1) for both neural audio clips and fallback TTS utterances. */
  public setVolume(volume: number): void {
    this.volume = Number.isFinite(volume)
      ? Math.max(0, Math.min(1, volume))
      : 1.0;
    this.audioPlayer?.setVolume?.(this.volume);
  }

  /** Return current announcer volume scalar (0..1). */
  public getVolume(): number {
    return this.volume;
  }

  /** Stop any currently playing announcer clip or Web Speech utterance immediately. */
  public cancelSpeech(): void {
    this.clearPendingHigh();
    this.activeSpeechUntilMs = Number.NEGATIVE_INFINITY;
    this.activeSpeechPriority = null;
    if (this.audioPlayer) {
      try {
        this.audioPlayer.stop();
      } catch {
        // Safe cleanup in restricted environments
      }
    }
    if (this.speech) {
      try {
        this.speech.cancel();
      } catch {
        // Safe cleanup in restricted environments
      }
    }
  }

  /**
   * Trigger a broadcast commentary callout for a gameplay event.
   * Respects the 2200ms anti-spam cooldown for non-high events; high-priority events
   * bypass cooldown and interrupt any lower-priority in-progress clip or utterance cleanly.
   * When a non-terminal high-priority event arrives mid-sentence during another active
   * high-priority clip (e.g. super_weapon_fired -> ko), it queues cleanly into a 1-slot
   * beat so Chip Barkley finishes his thought instead of clipping mid-word.
   * Returns the emitted caption payload, or `null` if disposed, throttled, or deferred.
   */
  public announce(
    kind: AnnouncerEventKind,
    context?: AnnouncerContext,
  ): AnnouncerCaption | null {
    if (this.disposed) {
      return null;
    }

    const priority = EVENT_PRIORITIES[kind];
    const tone = EVENT_TONES[kind];
    const nowMs = this.now();

    if (priority !== "high" && nowMs - this.lastEmitMs < this.cooldownMs) {
      return null;
    }

    const playerPlaying =
      !this.muted &&
      !this.masterMuted &&
      this.audioPlayer !== null &&
      typeof this.audioPlayer.isPlaying === "function" &&
      this.audioPlayer.isPlaying();

    // Prevent caption/audio desync: when audio is unmuted and a previous clip is still playing,
    // skip emitting a silent mismatched non-high caption while the booth is still mid-sentence.
    if (priority !== "high" && playerPlaying) {
      return null;
    }

    // 1-slot high-priority pacing queue: avoid chopping an in-flight high clip mid-word
    // (match_end and final_flood always interrupt immediately).
    if (
      priority === "high" &&
      kind !== "match_end" &&
      kind !== "final_flood" &&
      this.activeSpeechPriority === "high" &&
      playerPlaying &&
      nowMs < this.activeSpeechUntilMs - 150
    ) {
      this.schedulePendingHigh(kind, context, this.activeSpeechUntilMs - nowMs);
      return null;
    }

    // Any immediate high-priority emit supersedes an older queued high event
    if (priority === "high") {
      this.clearPendingHigh();
    }

    const { poolKey, pool } = this.resolveLinePool(kind, context);
    const line = this.pickNonRepeatingLine(poolKey, pool);
    const text = formatTemplate(line.caption, context);
    const durationMs = computeCaptionDurationMs(text, tone);

    const caption: AnnouncerCaption = {
      text,
      tag: ANNOUNCER_TAG,
      tone,
      durationMs,
      clipId: line.clipId,
    };

    this.lastEmitMs = nowMs;

    if (this.onCaptionHandler) {
      this.onCaptionHandler(caption);
    }

    if (!this.muted && !this.masterMuted) {
      this.speakLine(line, text, tone, priority, nowMs, durationMs);
    }

    return caption;
  }

  /** Stop active commentary, dispose cached audio, clear listeners, and silence future calls. */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.onCaptionHandler = null;
    this.cancelSpeech();
    if (this.audioPlayer?.dispose) {
      try {
        this.audioPlayer.dispose();
      } catch {
        // Safe cleanup in restricted environments
      }
    }
    this.recentHistory.clear();
  }

  private clearPendingHigh(): void {
    if (this.pendingHighTimer !== null) {
      clearTimeout(this.pendingHighTimer);
      this.pendingHighTimer = null;
    }
    this.pendingHighEvent = null;
  }

  private schedulePendingHigh(
    kind: AnnouncerEventKind,
    context: AnnouncerContext | undefined,
    remainingMs: number,
  ): void {
    this.clearPendingHigh();
    this.pendingHighEvent = context ? { kind, context: { ...context } } : { kind };
    const delayMs = Math.max(120, Math.min(1150, Math.round(remainingMs)));
    this.pendingHighTimer = setTimeout(() => {
      const queued = this.pendingHighEvent;
      this.pendingHighTimer = null;
      this.pendingHighEvent = null;
      if (!queued || this.disposed) {
        return;
      }
      // Allow the deferred high-priority event to fire immediately on wake
      this.activeSpeechPriority = null;
      this.announce(queued.kind, queued.context);
    }, delayMs);
  }

  private resolveLinePool(
    kind: AnnouncerEventKind,
    context?: AnnouncerContext,
  ): { poolKey: string; pool: readonly AnnouncerLine[] } {
    const gadgetId = context?.gadgetId;
    if (
      (kind === "ko" || kind === "drown_ko" || kind === "self_ko") &&
      isKoScenarioId(context?.koScenario)
    ) {
      return {
        poolKey: `${kind}:${context.koScenario}`,
        pool: KO_SCENARIO_LINES[context.koScenario],
      };
    }
    if (kind === "overdrive_granted" && isOverdriveGadgetId(gadgetId)) {
      return {
        poolKey: `${kind}:${gadgetId}`,
        pool: OVERDRIVE_GRANTED_LINES[gadgetId],
      };
    }
    if (kind === "super_weapon_fired" && isOverdriveGadgetId(gadgetId)) {
      return {
        poolKey: `${kind}:${gadgetId}`,
        pool: OVERDRIVE_FIRED_LINES[gadgetId],
      };
    }
    return {
      poolKey: kind,
      pool: EVENT_LINES[kind],
    };
  }

  private pickNonRepeatingLine(
    poolKey: string,
    pool: readonly AnnouncerLine[],
  ): AnnouncerLine {
    if (pool.length === 0) {
      return FALLBACK_LINE;
    }
    if (pool.length === 1) {
      return pool[0] ?? FALLBACK_LINE;
    }

    const history = this.recentHistory.get(poolKey) ?? [];
    const maxRecent = Math.min(2, pool.length - 1);
    const blocked = new Set<number>(history.slice(-maxRecent));
    const candidates: number[] = [];

    for (let i = 0; i < pool.length; i++) {
      if (!blocked.has(i)) {
        candidates.push(i);
      }
    }

    const chosenIndex =
      candidates[this.nextRandInt(candidates.length)] ?? 0;

    const updatedHistory = [...history, chosenIndex].slice(-2);
    this.recentHistory.set(poolKey, updatedHistory);

    return pool[chosenIndex] ?? pool[0] ?? FALLBACK_LINE;
  }

  private nextRandInt(maxExclusive: number): number {
    if (maxExclusive <= 1) {
      return 0;
    }
    // Deterministic 32-bit LCG for lively non-repeating commentary selection
    this.rngState = (Math.imul(this.rngState, 1664525) + 1013904223) >>> 0;
    return this.rngState % maxExclusive;
  }

  private speakLine(
    line: AnnouncerLine,
    text: string,
    tone: AnnouncerTone,
    priority: AnnouncerPriority,
    nowMs: number,
    durationMs: number,
  ): void {
    if (this.audioPlayer) {
      const clipInFlight =
        typeof this.audioPlayer.isPlaying === "function"
          ? this.audioPlayer.isPlaying()
          : nowMs < this.activeSpeechUntilMs;

      if (priority !== "high" && clipInFlight) {
        return;
      }

      if (priority === "high" && clipInFlight) {
        this.cancelSpeech();
      }

      const url = getAnnouncerClipUrl(line.clipId);
      let fellBack = false;
      let speechStartNotified = false;
      const onClipStarted = (actualDurationSec: number): void => {
        if (speechStartNotified || this.disposed || this.muted || this.masterMuted) {
          return;
        }
        speechStartNotified = true;
        const safeDurSec =
          Number.isFinite(actualDurationSec) && actualDurationSec > 0
            ? actualDurationSec
            : durationMs / 1000;
        this.activeSpeechUntilMs = this.now() + safeDurSec * 1000;
        this.onSpeechStart?.(safeDurSec);
      };
      const fallbackToTts = (): void => {
        if (fellBack || this.disposed || this.muted || this.masterMuted) {
          return;
        }
        fellBack = true;
        this.activeSpeechUntilMs = Number.NEGATIVE_INFINITY;
        this.activeSpeechPriority = null;
        this.speakWithTts(text, tone, priority, this.now(), durationMs, !speechStartNotified);
      };

      this.activeSpeechUntilMs = nowMs + durationMs;
      this.activeSpeechPriority = priority;
      // Legacy 2-argument players (e.g. unit-test mocks) don't invoke onStarted, so fire ducking immediately for them
      const playerSupportsOnStarted = this.audioPlayer.play.length >= 3;
      if (!playerSupportsOnStarted) {
        speechStartNotified = true;
        this.onSpeechStart?.(durationMs / 1000);
      }

      try {
        this.audioPlayer.play(url, fallbackToTts, onClipStarted);
      } catch {
        fallbackToTts();
      }
      return;
    }

    this.speakWithTts(text, tone, priority, nowMs, durationMs, true);
  }

  private speakWithTts(
    text: string,
    tone: AnnouncerTone,
    priority: AnnouncerPriority,
    nowMs: number,
    durationMs: number,
    notifySpeechStart: boolean,
  ): void {
    if (!this.speech || !this.utteranceFactory) {
      return;
    }

    const speechInFlight =
      this.speech.speaking === true || nowMs < this.activeSpeechUntilMs;

    if (priority !== "high" && speechInFlight) {
      return;
    }

    if (
      priority === "high" &&
      speechInFlight &&
      (this.activeSpeechPriority !== "high" || this.speech.speaking === true)
    ) {
      this.cancelSpeech();
    }

    try {
      const utterance = this.utteranceFactory(text);
      const settings = TONE_SPEECH_SETTINGS[tone];
      utterance.rate = settings.rate;
      utterance.pitch = settings.pitch;
      utterance.volume = this.volume;

      const voice = this.selectPreferredVoice();
      if (voice) {
        utterance.voice = voice;
      }

      this.speech.speak(utterance);
      this.activeSpeechUntilMs = nowMs + durationMs;
      this.activeSpeechPriority = priority;
      if (notifySpeechStart) {
        this.onSpeechStart?.(durationMs / 1000);
      }
    } catch {
      // Safely ignore restricted browser TTS autoplay errors
    }
  }

  private selectPreferredVoice(): SpeechSynthesisVoice | null {
    if (!this.speech || typeof this.speech.getVoices !== "function") {
      return null;
    }
    try {
      const voices = this.speech.getVoices();
      if (!voices || voices.length === 0) {
        return null;
      }

      let bestVoice: SpeechSynthesisVoice | null = null;
      let bestScore = Number.NEGATIVE_INFINITY;

      for (const voice of voices) {
        if (!voice.lang.toLowerCase().startsWith("en")) {
          continue;
        }
        const score = scoreEnglishVoice(voice);
        if (score > bestScore) {
          bestScore = score;
          bestVoice = voice;
        }
      }

      return bestVoice;
    } catch {
      return null;
    }
  }
}
