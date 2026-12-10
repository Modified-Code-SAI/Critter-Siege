import type { PlayerProfile } from "./progression.js";

export interface SignedProfileEnvelope {
  v: 1;
  profile: PlayerProfile;
  sig: string;
}

const PROFILE_INTEGRITY_PEPPER = "critter-siege-v1-integrity-8f42b9c1";

function canonicalizeCoreProfile(profile: PlayerProfile): Record<string, unknown> {
  return {
    displayName: profile.displayName,
    essence: Math.max(0, Math.floor(profile.essence)),
    unlockedSpecies: [...profile.unlockedSpecies].sort(),
    unlockedBonusGadgets: [...profile.unlockedBonusGadgets].sort(),
    unlockedCosmetics: [...profile.unlockedCosmetics].sort(),
    selectedSpecies: profile.selectedSpecies,
    selectedColor: profile.selectedColor,
    matchesPlayed: Math.max(0, Math.floor(profile.matchesPlayed)),
    wins: Math.max(0, Math.floor(profile.wins)),
  };
}

function canonicalizeProfile(profile: PlayerProfile, includeCareer = true): string {
  const core = canonicalizeCoreProfile(profile);
  if (
    includeCareer &&
    (profile.xp !== undefined ||
      profile.achievements !== undefined ||
      profile.careerStats !== undefined)
  ) {
    const cs = profile.careerStats;
    return JSON.stringify({
      ...core,
      xp: Math.max(0, Math.floor(profile.xp ?? 0)),
      achievements: [...(profile.achievements ?? [])].sort(),
      careerStats: cs
        ? {
            totalKos: Math.max(0, Math.floor(cs.totalKos ?? 0)),
            totalDamage: Math.max(0, Math.floor(cs.totalDamage ?? 0)),
            totalPods: Math.max(0, Math.floor(cs.totalPods ?? 0)),
            currentWinStreak: Math.max(0, Math.floor(cs.currentWinStreak ?? 0)),
            bestWinStreak: Math.max(0, Math.floor(cs.bestWinStreak ?? 0)),
            perfectLaunches: Math.max(0, Math.floor(cs.perfectLaunches ?? 0)),
            barrelChains: Math.max(0, Math.floor(cs.barrelChains ?? 0)),
            ringOuts: Math.max(0, Math.floor(cs.ringOuts ?? 0)),
            longShots: Math.max(0, Math.floor(cs.longShots ?? 0)),
            apexCount: Math.max(0, Math.floor(cs.apexCount ?? 0)),
            dailyWins: Math.max(0, Math.floor(cs.dailyWins ?? 0)),
          }
        : null,
    });
  }
  return JSON.stringify(core);
}

function hashPayload(canonical: string): string {
  const payload = `${PROFILE_INTEGRITY_PEPPER}:${canonical}`;
  let h1 = 0x811c9dc5;
  let h2 = 0xcbf29ce4;
  for (let i = 0; i < payload.length; i++) {
    const ch = payload.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return (
    (h1 >>> 0).toString(16).padStart(8, "0") +
    (h2 >>> 0).toString(16).padStart(8, "0")
  );
}

/** Dual-round 64-bit FNV-1a digest preventing casual DevTools JSON tampering in localStorage. */
export function computeProfileDigest(profile: PlayerProfile): string {
  return hashPayload(canonicalizeProfile(profile, true));
}

export function serializeSignedProfile(profile: PlayerProfile): string {
  const envelope: SignedProfileEnvelope = {
    v: 1,
    profile,
    sig: computeProfileDigest(profile),
  };
  return JSON.stringify(envelope);
}

/** Options controlling signature enforcement when unwrapping stored profile records. */
export interface UnwrapProfileOptions {
  requireSigned?: boolean;
}

function isSignedProfileCandidate(value: unknown): value is PlayerProfile {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.displayName === "string" &&
    typeof candidate.essence === "number" &&
    Number.isFinite(candidate.essence) &&
    Array.isArray(candidate.unlockedSpecies) &&
    Array.isArray(candidate.unlockedBonusGadgets) &&
    Array.isArray(candidate.unlockedCosmetics) &&
    typeof candidate.selectedSpecies === "string" &&
    typeof candidate.selectedColor === "string" &&
    typeof candidate.matchesPlayed === "number" &&
    Number.isFinite(candidate.matchesPlayed) &&
    typeof candidate.wins === "number" &&
    Number.isFinite(candidate.wins)
  );
}

/**
 * Unwraps a signed envelope or legacy unsigned PlayerProfile object.
 * Returns null if JSON is invalid, if `requireSigned` is true and the record is unsigned,
 * or if an envelope's signature fails verification.
 */
export function unwrapStoredProfileRecord(
  rawJson: string,
  options?: UnwrapProfileOptions,
): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const rec = parsed as Record<string, unknown>;
  const requireSigned = options?.requireSigned === true;
  const looksLikeEnvelope =
    "v" in rec || "sig" in rec || "profile" in rec;

  if (requireSigned || looksLikeEnvelope) {
    if (
      rec.v !== 1 ||
      typeof rec.sig !== "string" ||
      rec.sig.length !== 16 ||
      !isSignedProfileCandidate(rec.profile)
    ) {
      return null;
    }
    const extendedSig = computeProfileDigest(rec.profile);
    if (extendedSig !== rec.sig) {
      // Allow legacy v1 envelopes that were signed strictly over the original 9 core fields (no career fields)
      const hasCareerFields =
        rec.profile.xp !== undefined ||
        rec.profile.achievements !== undefined ||
        rec.profile.careerStats !== undefined;
      if (
        hasCareerFields ||
        hashPayload(canonicalizeProfile(rec.profile, false)) !== rec.sig
      ) {
        return null;
      }
    }
    return rec.profile as unknown as Record<string, unknown>;
  }

  return rec;
}

/** Export portable signed transfer token (`CS1.*`) for moving Siege Essence across devices. */
export function exportProfileTransferCode(profile: PlayerProfile): string {
  const signed = serializeSignedProfile(profile);
  return `CS1.${btoa(encodeURIComponent(signed))}`;
}

/** Decode and strictly verify a signed `CS1.*` transfer token in a single JSON parse. */
export function decodeProfileTransferCode(
  code: string,
): Record<string, unknown> | null {
  const trimmed = code.trim();
  if (!trimmed.startsWith("CS1.")) {
    return null;
  }
  try {
    const json = decodeURIComponent(atob(trimmed.slice(4)));
    return unwrapStoredProfileRecord(json, { requireSigned: true });
  } catch {
    return null;
  }
}
