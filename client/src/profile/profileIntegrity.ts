import type { PlayerProfile } from "./progression.js";

export interface SignedProfileEnvelope {
  v: 1;
  profile: PlayerProfile;
  sig: string;
}

const PROFILE_INTEGRITY_PEPPER = "critter-siege-v1-integrity-8f42b9c1";

function canonicalizeProfile(profile: PlayerProfile): string {
  return JSON.stringify({
    displayName: profile.displayName,
    essence: Math.max(0, Math.floor(profile.essence)),
    unlockedSpecies: [...profile.unlockedSpecies].sort(),
    unlockedBonusGadgets: [...profile.unlockedBonusGadgets].sort(),
    unlockedCosmetics: [...profile.unlockedCosmetics].sort(),
    selectedSpecies: profile.selectedSpecies,
    selectedColor: profile.selectedColor,
    matchesPlayed: Math.max(0, Math.floor(profile.matchesPlayed)),
    wins: Math.max(0, Math.floor(profile.wins)),
  });
}

/** Dual-round 64-bit FNV-1a digest preventing casual DevTools JSON tampering in localStorage. */
export function computeProfileDigest(profile: PlayerProfile): string {
  const payload = `${PROFILE_INTEGRITY_PEPPER}:${canonicalizeProfile(profile)}`;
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

export function serializeSignedProfile(profile: PlayerProfile): string {
  const envelope: SignedProfileEnvelope = {
    v: 1,
    profile,
    sig: computeProfileDigest(profile),
  };
  return JSON.stringify(envelope);
}

/**
 * Unwraps a signed envelope or legacy unsigned PlayerProfile object.
 * Returns null if JSON is invalid OR if a signed envelope's signature fails verification.
 */
export function unwrapStoredProfileRecord(
  rawJson: string,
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
  if (
    rec.v === 1 &&
    typeof rec.sig === "string" &&
    typeof rec.profile === "object" &&
    rec.profile !== null &&
    !Array.isArray(rec.profile)
  ) {
    const candidate = rec.profile as PlayerProfile;
    if (
      !Array.isArray(candidate.unlockedSpecies) ||
      !Array.isArray(candidate.unlockedBonusGadgets) ||
      !Array.isArray(candidate.unlockedCosmetics) ||
      typeof candidate.essence !== "number"
    ) {
      return null;
    }
    if (computeProfileDigest(candidate) !== rec.sig) {
      return null;
    }
    return rec.profile as Record<string, unknown>;
  }
  return rec;
}

/** Export portable signed transfer token (`CS1.*`) for moving Siege Essence across devices. */
export function exportProfileTransferCode(profile: PlayerProfile): string {
  const signed = serializeSignedProfile(profile);
  return `CS1.${btoa(encodeURIComponent(signed))}`;
}

/** Decode and strictly verify a `CS1.*` transfer token. */
export function decodeProfileTransferCode(
  code: string,
): Record<string, unknown> | null {
  const trimmed = code.trim();
  if (!trimmed.startsWith("CS1.")) {
    return null;
  }
  try {
    const json = decodeURIComponent(atob(trimmed.slice(4)));
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      return null;
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed as Record<string, unknown>).v !== 1
    ) {
      return null;
    }
    return unwrapStoredProfileRecord(json);
  } catch {
    return null;
  }
}
