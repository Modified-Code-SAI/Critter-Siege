import { clamp, type MatchConfig, type ClientMessage } from "@critter/shared";

export interface RecordedTurnStep {
  turnNumber: number;
  round: number;
  actorId: string | null;
  action: ClientMessage;
}

export interface CompactMatchReplay {
  v: 1;
  createdAtIso: string;
  config: MatchConfig;
  steps: RecordedTurnStep[];
}

function toBase64Url(utf8Json: string): string {
  const bytes = new TextEncoder().encode(utf8Json);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromBase64Url(encoded: string): string {
  const padded =
    encoded.replace(/-/g, "+").replace(/_/g, "/") +
    "===".slice((encoded.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Records deterministic MatchConfig + TurnAction streams (< 4 KB per full match)
 * for post-match playback, bug reproduction, and URL-shareable highlight clips.
 */
export class MatchReplayRecorder {
  private config: MatchConfig | null = null;
  private readonly steps: RecordedTurnStep[] = [];

  public startMatch(config: MatchConfig): void {
    this.config = structuredClone(config);
    this.steps.length = 0;
  }

  public recordAction(
    round: number,
    turnNumber: number,
    actorId: string | null,
    action: ClientMessage,
  ): void {
    if (!this.config) {
      return;
    }
    this.steps.push({
      round,
      turnNumber,
      actorId,
      action: structuredClone(action),
    });
  }

  public exportReplay(): CompactMatchReplay | null {
    if (!this.config) {
      return null;
    }
    return {
      v: 1,
      createdAtIso: new Date().toISOString(),
      config: structuredClone(this.config),
      steps: structuredClone(this.steps),
    };
  }
}

export function encodeReplayToUrlHash(replay: CompactMatchReplay): string {
  return `#replay=${toBase64Url(JSON.stringify(replay))}`;
}

export function decodeReplayFromUrlHash(hash: string): CompactMatchReplay | null {
  const cleaned = hash.startsWith("#") ? hash.slice(1) : hash;
  const params = new URLSearchParams(cleaned);
  const token = params.get("replay");
  if (!token) {
    return null;
  }
  try {
    const parsed = JSON.parse(fromBase64Url(token)) as Partial<CompactMatchReplay>;
    if (
      parsed.v !== 1 ||
      !parsed.config ||
      typeof parsed.config.seed !== "number" ||
      !Array.isArray(parsed.steps)
    ) {
      return null;
    }
    return parsed as CompactMatchReplay;
  } catch {
    return null;
  }
}

/**
 * Time-dilation controller for "Chipcam" broadcast slow-motion on lethal KOs,
 * multi-barrel chain detonations, and Overdrive Super Weapon impacts.
 */
export class ChipcamController {
  private remainingRealSec = 0;
  private totalRealSec = 0;
  private targetTimeScale = 0.38;

  public triggerSlowMo(durationRealSec = 1.35, minTimeScale = 0.38): void {
    this.totalRealSec = Math.max(0.2, durationRealSec);
    this.remainingRealSec = this.totalRealSec;
    this.targetTimeScale = clamp(minTimeScale, 0.15, 1.0);
  }

  public isActive(): boolean {
    return this.remainingRealSec > 0;
  }

  public step(realDtSec: number): number {
    if (this.remainingRealSec <= 0) {
      return realDtSec;
    }
    this.remainingRealSec = Math.max(0, this.remainingRealSec - realDtSec);
    const progress = 1 - this.remainingRealSec / this.totalRealSec;
    const scale =
      progress < 0.7
        ? this.targetTimeScale
        : this.targetTimeScale +
          (1 - this.targetTimeScale) * ((progress - 0.7) / 0.3);
    return realDtSec * scale;
  }
}
