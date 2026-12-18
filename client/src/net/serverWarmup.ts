import { LEGACY_PROTOCOL_VERSION, PROTOCOL_VERSION } from "@critter/shared";
import { isLoopbackHost } from "./serverUrl.js";

export type RemoteServerReadiness =
  | "idle"
  | "waking"
  | "ready"
  | "unreachable"
  | "version_mismatch";

export interface ServerWarmupSnapshot {
  status: RemoteServerReadiness;
  healthUrl: string | null;
  rttMs: number | null;
  attempts: number;
  serverProtocolVersion: number | null;
  supportsProtocolV3?: boolean;
  legacyFallback?: boolean;
}

/** Default warmup retry attempts covering ~55s cloud container cold starts (e.g. Render free tier). */
export const DEFAULT_WARMUP_MAX_ATTEMPTS = 8;

/** Convert a ws:// or wss:// `/ws` endpoint into its HTTP(S) `/health` URL. */
export function deriveHealthUrlFromWs(wsUrl: string): string | null {
  try {
    const parsed = new URL(wsUrl);
    if (parsed.protocol === "wss:") {
      parsed.protocol = "https:";
    } else if (parsed.protocol === "ws:") {
      parsed.protocol = "http:";
    } else if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    parsed.pathname = parsed.pathname.replace(/\/ws\/?$/, "") + "/health";
    parsed.pathname = parsed.pathname.replace(/\/{2,}/g, "/");
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return null;
  }
}

function isLoopbackHealthUrl(healthUrl: string): boolean {
  try {
    return isLoopbackHost(new URL(healthUrl).hostname);
  } catch {
    return false;
  }
}

function parseHealthPayload(
  data: unknown,
): { ok: true; protocolVersion: number | null } | { ok: false } {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { ok: false };
  }
  const rec = data as { ok?: unknown; protocolVersion?: unknown };
  if (rec.ok !== true) {
    return { ok: false };
  }
  const proto =
    typeof rec.protocolVersion === "number" &&
    Number.isInteger(rec.protocolVersion) &&
    rec.protocolVersion >= 1
      ? rec.protocolVersion
      : null;
  return { ok: true, protocolVersion: proto };
}

/**
 * Silently pre-warms sleeping cloud containers (e.g., Render free/starter instances)
 * as soon as the player opens the GitHub Pages lobby or starts a local Sandbox skirmish,
 * eliminating the 15-50s cold-start delay when transitioning to Online PvP.
 */
export class ServerWarmupController {
  private snapshot: ServerWarmupSnapshot = {
    status: "idle",
    healthUrl: null,
    rttMs: null,
    attempts: 0,
    serverProtocolVersion: null,
  };
  private abortController: AbortController | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private runId = 0;
  private readonly listeners = new Set<(snap: ServerWarmupSnapshot) => void>();

  public getSnapshot(): ServerWarmupSnapshot {
    return { ...this.snapshot };
  }

  public onChange(cb: (snap: ServerWarmupSnapshot) => void): () => void {
    this.listeners.add(cb);
    cb(this.getSnapshot());
    return () => {
      this.listeners.delete(cb);
    };
  }

  public startWarmup(
    wsUrl: string,
    maxAttempts = DEFAULT_WARMUP_MAX_ATTEMPTS,
  ): void {
    this.stop();
    const healthUrl = deriveHealthUrlFromWs(wsUrl);
    if (
      !healthUrl ||
      typeof fetch !== "function" ||
      (typeof globalThis !== "undefined" && !("window" in globalThis))
    ) {
      return;
    }
    if (isLoopbackHealthUrl(healthUrl)) {
      this.update({
        status: "ready",
        healthUrl,
        rttMs: 0,
        attempts: 0,
        serverProtocolVersion: PROTOCOL_VERSION,
        supportsProtocolV3: true,
        legacyFallback: false,
      });
      return;
    }
    const runId = ++this.runId;
    this.update({
      status: "waking",
      healthUrl,
      rttMs: null,
      attempts: 0,
      serverProtocolVersion: null,
    });
    void this.probeOnce(healthUrl, 1, Math.max(1, maxAttempts), runId);
  }

  public stop(): void {
    this.runId += 1;
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    if (
      this.snapshot.status !== "idle" ||
      this.snapshot.healthUrl !== null ||
      this.snapshot.rttMs !== null ||
      this.snapshot.attempts !== 0 ||
      this.snapshot.serverProtocolVersion !== null
    ) {
      this.update({
        status: "idle",
        healthUrl: null,
        rttMs: null,
        attempts: 0,
        serverProtocolVersion: null,
      });
    }
  }

  private async probeOnce(
    healthUrl: string,
    attempt: number,
    maxAttempts: number,
    runId: number,
  ): Promise<void> {
    if (this.runId !== runId) {
      return;
    }
    const controller = new AbortController();
    this.abortController = controller;
    const timeout = setTimeout(() => {
      controller.abort();
    }, 8_500);
    const t0 = performance.now();

    try {
      const res = await fetch(healthUrl, {
        method: "GET",
        mode: "cors",
        cache: "no-store",
        signal: controller.signal,
      });
      if (this.runId !== runId) {
        clearTimeout(timeout);
        if (this.abortController === controller) {
          this.abortController = null;
        }
        void res.body?.cancel?.().catch(() => undefined);
        return;
      }
      if (res.ok) {
        let parsedHealth:
          | { ok: true; protocolVersion: number | null }
          | { ok: false } = { ok: false };
        try {
          const payload: unknown = await res.json();
          parsedHealth = parseHealthPayload(payload);
        } catch {
          void res.body?.cancel?.().catch(() => undefined);
          parsedHealth = { ok: false };
        }
        clearTimeout(timeout);
        if (this.abortController === controller) {
          this.abortController = null;
        }
        if (this.runId !== runId) {
          return;
        }
        if (parsedHealth.ok) {
          const rttMs = Math.max(1, Math.round(performance.now() - t0));
          const proto = parsedHealth.protocolVersion;
          const compatible =
            proto !== null &&
            proto >= LEGACY_PROTOCOL_VERSION &&
            proto <= PROTOCOL_VERSION;
          this.update({
            status: compatible ? "ready" : "version_mismatch",
            healthUrl,
            rttMs,
            attempts: attempt,
            serverProtocolVersion: proto,
            supportsProtocolV3: proto !== null && proto >= PROTOCOL_VERSION,
            legacyFallback:
              compatible && proto !== null && proto < PROTOCOL_VERSION,
          });
          return;
        }
      } else {
        clearTimeout(timeout);
        if (this.abortController === controller) {
          this.abortController = null;
        }
        void res.body?.cancel?.().catch(() => undefined);
      }
    } catch {
      clearTimeout(timeout);
      if (this.abortController === controller) {
        this.abortController = null;
      }
      if (this.runId !== runId) {
        return;
      }
    }

    if (this.runId !== runId) {
      return;
    }

    if (attempt >= maxAttempts) {
      this.update({
        status: "unreachable",
        healthUrl,
        rttMs: null,
        attempts: attempt,
        serverProtocolVersion: null,
      });
      return;
    }

    this.update({
      status: "waking",
      healthUrl,
      rttMs: null,
      attempts: attempt,
      serverProtocolVersion: null,
    });
    const delayMs = Math.min(10_000, 1_500 * Math.pow(1.6, attempt - 1));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.runId !== runId) {
        return;
      }
      void this.probeOnce(healthUrl, attempt + 1, maxAttempts, runId);
    }, delayMs);
  }

  private update(next: ServerWarmupSnapshot): void {
    this.snapshot = next;
    const copy = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(copy);
    }
  }
}
