import {
  GADGET_CATALOG,
  type GadgetId,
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
}

/** Animated sports-ticker caption payload emitted on every triggered callout. */
export interface AnnouncerCaption {
  text: string;
  tag: string;
  tone: AnnouncerTone;
  durationMs: number;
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

const EVENT_LINES: Readonly<Record<AnnouncerEventKind, readonly string[]>> = {
  match_start: [
    "Welcome back to Critter Siege! Round {round} is live, the island is fresh, and nobody read the safety manual.",
    "Chip Barkley in the booth for Round {round}! Place your bets on who blasts their own paws off first.",
    "Round {round} is underway! Scenic cliffs, crisp breeze, and several heavily armed woodland disasters.",
    "We are live for Round {round}! That island took millennia to form and our contenders plan to wreck it in three minutes.",
    "Cue the broadcast graphics for Round {round}! Everyone looks confident right up until the wind shifts.",
    "Round {round} starts now! Remember folks, gravity is undefeated and our critters still refuse to respect it.",
  ],
  whiff: [
    "{actor} fires {weapon} straight into the scenic void. Somewhere, a seagull is deeply offended.",
    "Bold strategy from {actor}: donating {weapon} directly to the ocean conservation fund.",
    "Zero damage from {actor}. Folks, that shot wasn't even in the same postal code as a target.",
    "And {actor} unleashes {weapon} at absolutely nothing. Truly a masterclass in warning shots.",
    "Our radar team confirms {actor}'s {weapon} missed every living creature on this island. Impressive, honestly.",
    "If the goal was to intimidate empty air with {weapon}, {actor} just won MVP.",
  ],
  self_hit: [
    "{actor} just nailed themselves with {weapon} for {damage} damage. Bold new strategy: cut out the middleman.",
    "Outstanding accuracy by {actor}—unfortunately, the target was {actor} for {damage} self-inflicted damage.",
    "{actor} eats {damage} damage from their own {weapon}. Somebody check if their sights are bolted on backwards.",
    "Friendly fire isn't even needed when {actor} is willing to bill themselves {damage} HP with {weapon}.",
    "Look at that replay: {actor} launches {weapon} and immediately regrets every life choice for {damage} damage.",
    "{actor} takes {damage} from their own {weapon}! Folks, you can't coach that kind of commitment to chaos.",
  ],
  self_ko: [
    "{actor} just eliminated themselves with {weapon}. Pack it up, folks—peak comedy achieved.",
    "Unbelievable! {actor} took one look at the scoreboard and decided to KO themselves with {weapon}.",
    "{actor} is out, courtesy of {actor}! Their biggest rival today was clearly their own trigger paw.",
    "That's a self-KO for {actor} via {weapon}! The highlight reel producers are crying tears of joy.",
    "{actor} signs their own eviction notice with {weapon}. Honestly, nobody else even deserved the credit.",
    "And {actor} blasts themselves straight off the roster! Somebody revoke their {weapon} license immediately.",
  ],
  big_hit: [
    "BOOM! {actor} drills {target} with {weapon} for {damage} damage—you could hear that crunch from orbit!",
    "Oh, what a wallop! {actor} tags {target} for {damage} with {weapon}, and that fur is never sitting flat again!",
    "STOP THE PRESSES! {actor} unloads {weapon} right into {target} for a monstrous {damage} damage!",
    "{actor} drops a {damage}-damage haymaker on {target} with {weapon}! Somebody check the Richter scale!",
    "Bullseye! {actor} threads {weapon} straight into {target} for {damage}! That one left a crater in their pride!",
    "WHAT A SHOT! {actor} sends {target} flying for {damage} damage with {weapon}—pure highlight-reel artillery!",
  ],
  multi_hit: [
    "MULTI-HIT MAYHEM! {actor} tags {hitCount} critters at once with {weapon}—efficiency at its finest!",
    "{actor} just turned {weapon} into a group discount, clipping {hitCount} targets in a single blast!",
    "OH BABY! {hitCount} critters caught in {actor}'s {weapon}! Nobody signed up for group seating like that!",
    "CARNAGE ON THE RIDGE! {actor} connects on {hitCount} contenders with one {weapon}—what a sweep!",
    "Look at the scatter! {actor} rings up {hitCount} hits with {weapon} and sends the whole ridge scrambling!",
    "{actor} bowls a {hitCount}-critter strike with {weapon}! Put that replay straight in the Critter Siege hall of fame!",
  ],
  ko: [
    "KNOCKOUT! {actor} sends {target} packing with {weapon}—clean out of the round!",
    "GOODNIGHT, {target}! {actor} closes the curtain with {weapon} and the crowd goes wild!",
    "{target} IS DONE! {actor} lands the finisher with {weapon}—that's a textbook Critter Siege takedown!",
    "DOWN GOES {target}! {actor} stamps their ticket with {weapon}! No comeback from that crater!",
    "LIGHTS OUT FOR {target}! {actor} delivers the knockout blow with {weapon}—absolutely ruthless!",
    "AND {target} IS OUTTA HERE! {actor} seals the elimination with {weapon}—pure broadcast gold!",
  ],
  water_rescue: [
    "{actor} goes for an unplanned swim and gets boinged back to shore minus {damage} HP. Ten out of ten belly flop.",
    "Splashdown for {actor}! The emergency spring-buoy saves them for {damage} damage, though their dignity stayed underwater.",
    "{actor} tests the ocean temperature, loses {damage} HP, and bounces right back onto dry rock. Smooth.",
    "Lifeguard patrol rescues {actor} at the cost of {damage} HP! Next time, maybe bring floaties.",
    "Boing! {actor} takes a {damage}-damage dip in the drink and pops back up soaking wet and deeply humbled.",
    "{actor} discovers the island's edge the hard way—rescued back to land, minus {damage} HP and all their cool factor.",
  ],
  drown_ko: [
    "SPLASH AND GONE! {target} sleeps with the sea bass—no buoyancy rescue left for that plunge!",
    "DEEP-SEA ELIMINATION! {target} sinks straight out of Round {round}—somebody toss down a snorkel!",
    "{target} takes a one-way cruise to the ocean floor! That's a soggy knockout, folks!",
    "GONE UNDER! {target} hits the drink for the final time—the tide claims another contender!",
    "DOWN TO DAVY CRITTER'S LOCKER! {target} is drowned out of the match in spectacular fashion!",
    "WHAT A PLUNGE! {target} waves goodbye from below the waterline—knocked out by pure gravity and salt water!",
  ],
  barrel_chain: [
    "CHAIN REACTION! {actor} pops a Blast Barrel and turns the whole ridge into an unscheduled fireworks show!",
    "KABOOM ON KABOOM! {actor} sets off the island hazards—OSHA is definitely shutting this arena down!",
    "DOMINO DETONATION! {actor} triggers a Blast Barrel chain and rewrites the local geology!",
    "OH, THE SPARKS! {actor} ignites a barrel cascade—who keeps leaving explosives on scenic cliffs anyway?!",
    "DOUBLE TROUBLE! {actor} banks into the Blast Barrels and lights up the entire hillside!",
    "ISLAND FIREWORKS! {actor} sparks a chain blast that rattles the broadcast booth windows!",
  ],
  grapple_whiff: [
    "{actor} fires the Vine Grapple at pure open sky. Bold attempt to climb the atmosphere.",
    "Swing and a miss! {actor}'s Vine Grapple found nothing but air and mild embarrassment.",
    "{actor} tries to grapple thin air. Spoiler alert from physics: clouds are not load-bearing.",
    "Zero latch for {actor}! That Vine Grapple just gave the breeze a polite high-five.",
    "{actor}'s Vine Grapple snaps back empty-handed. Maybe aim at the giant rock next time.",
    "Nothing grabbed! {actor} just demonstrated how NOT to commute across a sculpted cliff.",
  ],
  overdrive_granted: [
    "FINAL MINUTE OVERDRIVE! Round {round} unlocks {weapon} for everyone—lock the booth doors!",
    "SIRENS BLARING! Round {round} Overdrive drops {weapon} into every paw—things are about to get unhinged!",
    "OVERDRIVE ALERT! Everybody just got handed {weapon} for the Round {round} final minute—may the island survive!",
    "HERE COMES THE CHAOS! Round {round} Overdrive arms every critter with {weapon}—buckle up, folks!",
    "FINAL MINUTE MADNESS! {weapon} is live across the arena in Round {round}—subtlety has officially left the building!",
    "SOUND THE HORNS! Round {round} Overdrive delivers {weapon} to the entire roster—now we've got a show!",
  ],
  super_weapon_fired: [
    "SUPER-WEAPON INBOUND! {actor} just unleashed {weapon}—everybody duck and pray!",
    "HOLD EVERYTHING! {actor} pulls the trigger on {weapon} and voids the island's warranty!",
    "OH MY GOODNESS! {actor} launches {weapon}—our insurance agent just fainted in the truck!",
    "CODE RED ON THE RIDGE! {actor} fires {weapon}—there goes the neighborhood!",
    "APOCALYPSE DELIVERY! {actor} sends {weapon} screaming across the arena!",
    "UNREAL SCENES! {actor} unleashes {weapon}—the map designers are weeping right now!",
  ],
  evo_draft: [
    "{actor} cracks open an Evo Pod and bolts on fresh hardware—evolution just got tactical.",
    "Upgrade alert! {actor} finishes an Evo Draft and comes out looking twice as mean.",
    "{actor} snags a new mutation from the Evo Draft! Science says that definitely breaks three wildlife treaties.",
    "Fresh gear for {actor}! One Evo Draft later and their silhouette just got way more intimidating.",
    "{actor} levels up in the Evo Draft—rivals might want to rethink their personal space.",
    "Look at the bolt-ons! {actor} locks in a new hardpoint mutation and struts back into the siege.",
  ],
  apex_unlocked: [
    "APEX SYNERGY ONLINE! {actor} just evolved into an absolute siege monster—sound the alarm!",
    "LOOK AT THAT GLOW! {actor} unlocks an Apex synergy and suddenly owns the entire island!",
    "WE HAVE AN APEX PREDATOR! {actor} completes their hardpoint combo—good luck stopping that!",
    "MAXIMUM EVOLUTION! {actor} hits Apex tier and the rest of the lobby just started sweating!",
    "APEX UNLOCKED! {actor} just turned from scrappy woodland critter into a walking final boss!",
    "CROWD ON ITS FEET! {actor} activates Apex synergy—somebody call wildlife control immediately!",
  ],
  turn_timeout: [
    "Time's up for {actor}! Apparently staring dramatically into the wind counts as a turn now.",
    "{actor} lets the shot clock hit zero. Bold pacifist stance in an artillery match.",
    "Buzzer beater—except {actor} forgot to beat the buzzer. Turn forfeited!",
    "{actor} ran out of time! Analysis paralysis: one, {actor}: zero.",
    "Shot clock violation on {actor}! Next time, maybe pull the trigger before next Tuesday.",
    "And {actor} passes the turn by doing absolutely nothing. Truly avant-garde tactics.",
  ],
  round_end: [
    "That's a wrap on Round {round}! {winner} takes the round—catch your breath before the Armory opens.",
    "Round {round} is in the books! {winner} stands tall while the terrain crew sweeps up the rubble.",
    "Buzzer sounds on Round {round}! {winner} claims the bragging rights—let's see who upgrades next.",
    "Round {round} goes to {winner}! Crisp finish, plenty of craters, zero structural integrity left.",
    "End of Round {round}! {winner} walks away smiling while everyone else plots revenge in the Armory.",
    "Score it for {winner}! Round {round} closes out and the scoreboard is heating up.",
  ],
  final_flood: [
    "THE FINAL DELUGE IS HERE! The ocean is rising fast—climb for the peaks or learn to breathe water!",
    "FLOOD WARNING! High tide is swallowing the island—last dry paws win it all!",
    "CUE THE TIDAL WAVE! The Final Deluge is surging up the cliffs—nowhere left to hide!",
    "WATCH YOUR TOES! The Final Deluge is flooding the arena—every meter of high ground is pure gold!",
    "SINK OR SIEGE! The ocean is climbing straight for the summits—pure survival chaos!",
    "ALL HANDS TO HIGH GROUND! The Final Deluge just turned this island into a shrinking bathtub!",
  ],
  match_end: [
    "THAT'S THE MATCH! {winner} conquers Critter Siege! Confetti cannons—just please aim them away from the booth!",
    "GAME, SET, CRATER! {winner} takes the Critter Siege crown in unforgettable style!",
    "WE HAVE A CHAMPION! {winner} outlasts the blasts, the banter, and the tide to claim total victory!",
    "ROLL THE CREDITS! {winner} stands atop the rubble as your undisputed Critter Siege winner!",
    "HISTORY MADE! {winner} seals the match—what a glorious, ridiculous display of woodland firepower!",
    "FINAL HORN! {winner} hoists the Critter Siege trophy while the rest of the island files for repairs!",
  ],
};

const OVERDRIVE_GRANTED_LINES: Readonly<
  Record<OverdriveGadgetId, readonly string[]>
> = {
  napalm_bomb: [
    "ROUND {round} OVERDRIVE! Everyone just received a Napalm Firebomb—somebody cancel the island fire permit!",
    "OH BOY! Napalm Firebombs are live for the final minute! Hope everybody brought marshmallows and asbestos fur!",
    "FINAL MINUTE HEATWAVE! Napalm Firebombs just dropped into every paw—this ridge is about to look like a barbecue!",
    "SOUND THE FIRE ALARM! Napalm Firebombs unlocked across the arena—subtlety just went up in flames!",
    "NAPALM FIREBOMBS ONLINE! Every contender gets a six-fireball carpet blast—good luck finding cool grass!",
  ],
  thunder_barrage: [
    "ROUND {round} OVERDRIVE! Thunderhead Strike is live—every critter just got hired by the weather department!",
    "HIGH VOLTAGE WARNING! Everyone unlocks Thunderhead Strike for the final minute—stand away from tall rocks!",
    "STORM FRONT INBOUND! Thunderhead Strike drops into every loadout—five bolts of pure static attitude!",
    "HAIR STANDING ON END! Thunderhead Strike is armed across the board—this final minute is about to get shocking!",
    "LIGHTNING ON DEMAND! Every contender receives Thunderhead Strike—nature called and it's furious!",
  ],
  meteor_swarm: [
    "ROUND {round} OVERDRIVE! Meteor Swarm is live—yes, our critters now have orbital rock-drop clearance!",
    "CHECK THE SKY! Every contender just unlocked Meteor Swarm—seven flaming space boulders on speed dial!",
    "EXTINCTION-LEVEL FINAL MINUTE! Meteor Swarm drops into every paw—dinosaurs everywhere just shuddered!",
    "ASTROLOGY FORECAST: PAIN! Meteor Swarm is armed across the island—helmets will NOT be sufficient!",
    "ORBITAL DELIVERY ACTIVATED! Everybody gets Meteor Swarm—watch out for falling real estate!",
  ],
  singularity_rift: [
    "ROUND {round} OVERDRIVE! Singularity Rift is live—who gave woodland critters pocket black holes?!",
    "PHYSICS JUST QUIT! Every contender unlocks Singularity Rift—vacuum-packed chaos for the final minute!",
    "COSMIC OVERDRIVE! Singularity Rifts armed in every loadout—personal space is about to be aggressively revoked!",
    "GRAVITY GONE ROGUE! Everyone gets a Singularity Rift—first it pulls you in, then it deletes the zip code!",
    "EVENT HORIZON ALERT! Singularity Rifts are live—scientists are screaming and I am loving every second!",
  ],
  acorn_nuke: [
    "ROUND {round} RED ALERT! THE ACORN NUKE IS LIVE! Every critter holds island-splitting doom in one fuzzy paw!",
    "SOUND EVERY KLAXON! Acorn Nukes just armed across the arena—say goodbye to half the geography!",
    "MAXIMUM APOCALYPSE! Acorn Nuke Overdrive is active—if you value your ridge, you've got about ten seconds!",
    "THE BIG NUT HAS DROPPED! Everyone just received an Acorn Nuke—I am moving the broadcast booth to a submarine!",
    "CODE CRIMSON! Acorn Nukes unlocked for the final minute—one shot, one mushroom cloud, zero survivors' dignity!",
  ],
};

const OVERDRIVE_FIRED_LINES: Readonly<
  Record<OverdriveGadgetId, readonly string[]>
> = {
  napalm_bomb: [
    "{actor} lets the Napalm Firebomb rip! Six scorching fireballs—hope everyone likes their cliffs extra crispy!",
    "FIRE IN THE HOLE! {actor} carpets the ridge with a Napalm Firebomb—the local flora is filing a complaint!",
    "{actor} unleashes the Napalm Firebomb! That's less an artillery shot and more a roving volcano!",
    "SCORCHED EARTH! {actor} drops a Napalm Firebomb right into the fray—somebody grab a firehose!",
    "{actor} lights up the island with a Napalm Firebomb! Instant summer vacation, minus the relaxation!",
  ],
  thunder_barrage: [
    "{actor} calls down the Thunderhead Strike! Five consecutive lightning bolts—guaranteed to frizz every tail in range!",
    "ZAP, CRACK, BOOM! {actor} fires Thunderhead Strike and turns the ridge into a giant Tesla coil!",
    "{actor} summons the storm with Thunderhead Strike! Zero umbrellas, maximum voltage!",
    "SKY-HIGH VOLTAGE! {actor} unleashes Thunderhead Strike—lightning really DOES strike five times in the same spot!",
    "{actor} drops Thunderhead Strike from the clouds! Somebody unplug this island before it shorts out!",
  ],
  meteor_swarm: [
    "{actor} triggers Meteor Swarm! Seven flaming sky-boulders incoming—check your homeowners insurance!",
    "LOOK UP! {actor} rains a full Meteor Swarm onto the island—pure orbital landscaping!",
    "{actor} unleashes Meteor Swarm! That cliff used to be a landmark; now it's gravel!",
    "COSMIC HAILSTORM! {actor} calls in Meteor Swarm—seven blazing rocks with zero regard for personal safety!",
    "{actor} drops the heavens with Meteor Swarm! Geology teachers are weeping across the tri-island area!",
  ],
  singularity_rift: [
    "{actor} fires a Singularity Rift! Watch everybody get vacuumed straight into cosmic regret!",
    "BLACK HOLE INBOUND! {actor} rips open a Singularity Rift—first the group hug, then the supernova!",
    "{actor} launches a Singularity Rift! Gravity just picked a favorite critter and it isn't the targets!",
    "SPACE-TIME SHATTERED! {actor} unleashes Singularity Rift—nobody escapes that cosmic blender!",
    "{actor} bends the universe with a Singularity Rift! That's one way to settle an argument!",
  ],
  acorn_nuke: [
    "ACORN NUKE LAUNCHED BY {actor}! EVERYBODY TAKE COVER—THAT MUSHROOM CLOUD IS VISIBLE FROM SPACE!",
    "{actor} JUST PRESSED THE BIG BUTTON! ACORN NUKE INBOUND—GOODBYE ISLAND, IT WAS NICE KNOWING YOU!",
    "TOTAL ANNIHILATION! {actor} unleashes the Acorn Nuke—there won't be enough rock left to stand on!",
    "MY MICROPHONE IS MELTING! {actor} drops the Acorn Nuke—an apocalyptic blast for the history books!",
    "THE ACORN NUKE IS AIRBORNE! {actor} just turned Critter Siege into a crater-making documentary!",
  ],
};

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
 * Emits animated ticker captions unconditionally on triggered events while optionally
 * speaking aloud via the browser Web Speech API with tone-matched pitch/rate modulation.
 * Safe in headless Node/Vitest environments where `speechSynthesis` is unavailable.
 */
export class SarcasticAnnouncer {
  private onCaptionHandler: ((caption: AnnouncerCaption) => void) | null;
  private readonly speech: SpeechSynthesisLike | null;
  private readonly utteranceFactory: UtteranceFactory | null;
  private readonly now: () => number;
  private readonly cooldownMs: number;
  private readonly recentHistory = new Map<string, number[]>();
  private rngState: number;
  private muted = false;
  private masterMuted = false;
  private disposed = false;
  private lastEmitMs = Number.NEGATIVE_INFINITY;
  private activeSpeechUntilMs = Number.NEGATIVE_INFINITY;
  private activeSpeechPriority: AnnouncerPriority | null = null;

  public constructor(options?: SarcasticAnnouncerOptions) {
    this.onCaptionHandler = options?.onCaption ?? null;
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
    this.now = options?.now ?? (() => Date.now());
    const rawCooldown = options?.cooldownMs ?? DEFAULT_ANNOUNCER_COOLDOWN_MS;
    this.cooldownMs = Number.isFinite(rawCooldown) ? Math.max(0, rawCooldown) : DEFAULT_ANNOUNCER_COOLDOWN_MS;
    const rawSeed = options?.seed ?? 0x51a9c3;
    this.rngState = (Number.isFinite(rawSeed) ? Math.floor(rawSeed) : 0x51a9c3) >>> 0;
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

  /** Synchronize global master mute state (silences spoken TTS while preserving ticker captions). */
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

  /**
   * Trigger a broadcast commentary callout for a gameplay event.
   * Respects the 2200ms anti-spam cooldown for non-high events; high-priority events
   * bypass cooldown and interrupt any lower-priority in-progress utterance cleanly.
   * Returns the emitted caption payload, or `null` if disposed or throttled by cooldown.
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

    const { poolKey, pool } = this.resolveLinePool(kind, context?.gadgetId);
    const template = this.pickNonRepeatingLine(poolKey, pool);
    const text = formatTemplate(template, context);
    const durationMs = computeCaptionDurationMs(text, tone);

    const caption: AnnouncerCaption = {
      text,
      tag: ANNOUNCER_TAG,
      tone,
      durationMs,
    };

    this.lastEmitMs = nowMs;

    if (this.onCaptionHandler) {
      this.onCaptionHandler(caption);
    }

    if (!this.muted && !this.masterMuted) {
      this.speakLine(text, tone, priority, nowMs, durationMs);
    }

    return caption;
  }

  /** Stop active commentary, clear listeners, and safely silence future calls. */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.onCaptionHandler = null;
    this.cancelSpeech();
    this.recentHistory.clear();
  }

  private resolveLinePool(
    kind: AnnouncerEventKind,
    gadgetId?: GadgetId,
  ): { poolKey: string; pool: readonly string[] } {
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
    pool: readonly string[],
  ): string {
    if (pool.length === 0) {
      return "Live from Critter Siege!";
    }
    if (pool.length === 1) {
      return pool[0] ?? "Live from Critter Siege!";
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

    return pool[chosenIndex] ?? pool[0] ?? "Live from Critter Siege!";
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
    text: string,
    tone: AnnouncerTone,
    priority: AnnouncerPriority,
    nowMs: number,
    durationMs: number,
  ): void {
    if (!this.speech || !this.utteranceFactory) {
      return;
    }

    const speechInFlight =
      this.speech.speaking === true || nowMs < this.activeSpeechUntilMs;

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
      utterance.volume = 1.0;

      const voice = this.selectPreferredVoice();
      if (voice) {
        utterance.voice = voice;
      }

      this.speech.speak(utterance);
      this.activeSpeechUntilMs = nowMs + durationMs;
      this.activeSpeechPriority = priority;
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
      const englishUS = voices.find((v) =>
        v.lang.toLowerCase().startsWith("en-us"),
      );
      if (englishUS) {
        return englishUS;
      }
      const englishAny = voices.find((v) =>
        v.lang.toLowerCase().startsWith("en"),
      );
      return englishAny ?? null;
    } catch {
      return null;
    }
  }

  private cancelSpeech(): void {
    this.activeSpeechUntilMs = Number.NEGATIVE_INFINITY;
    this.activeSpeechPriority = null;
    if (!this.speech) {
      return;
    }
    try {
      this.speech.cancel();
    } catch {
      // Safe cleanup in restricted environments
    }
  }
}
