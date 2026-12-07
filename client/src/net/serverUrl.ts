/** SessionStorage key preserving ?server= WebSocket URL across page reloads. */
export const WS_SERVER_STORAGE_KEY = "critter_siege_ws_server_v1";

export const NO_WS_SERVER_TOAST =
  "Play Now works anytime! For online rooms on GitHub Pages, add ?server=wss://your-server-url (or run a Cloudflare tunnel).";

/** Optional environment overrides for deterministic WS URL resolution tests. */
export interface ResolveWsUrlOptions {
  search?: string;
  hostname?: string;
  locationHost?: string;
  locationProtocol?: string;
  envWsUrl?: string;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
}

/**
 * Normalize a custom multiplayer server URL (`wss://...`, `ws://...`, or `https://...`)
 * into a canonical WebSocket URL appending `/ws` when path is empty or `/`.
 */
export function normalizeServerWsUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "";
  }
  const withScheme = trimmed.includes("://")
    ? trimmed
    : /^(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(trimmed)
      ? `ws://${trimmed}`
      : `wss://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return "";
  }

  if (parsed.protocol === "https:") {
    parsed.protocol = "wss:";
  } else if (parsed.protocol === "http:") {
    parsed.protocol = "ws:";
  }

  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    return "";
  }

  parsed.hash = "";
  parsed.username = "";
  parsed.password = "";

  if (parsed.pathname === "" || parsed.pathname === "/") {
    parsed.pathname = "/ws";
  }

  return parsed.toString();
}

/** Return true when hostname refers to a local loopback interface (localhost / 127.x / ::1). */
export function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "::1" ||
    lower === "0.0.0.0" ||
    lower.startsWith("127.")
  );
}

/** Return true when an insecure `ws://` URL would be blocked as mixed content on an `https:` page. */
export function isMixedContentWsUrl(
  wsUrl: string,
  locationProtocol?: string,
): boolean {
  const proto =
    locationProtocol ??
    (typeof window !== "undefined" ? window.location.protocol : "http:");
  if (proto !== "https:") {
    return false;
  }
  try {
    const parsed = new URL(wsUrl);
    if (isLoopbackHost(parsed.hostname)) {
      return false;
    }
    return parsed.protocol === "ws:";
  } catch {
    return false;
  }
}

export function isStaticGithubPagesHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return lower === "github.io" || lower.endsWith(".github.io");
}

/**
 * Return the raw invalid `?server=` query value when a non-empty `?server=` override
 * was explicitly provided in the URL but failed URL normalization; otherwise `null`.
 */
export function getInvalidServerParam(search?: string): string | null {
  const rawSearch =
    search ?? (typeof window !== "undefined" ? window.location.search : "");
  try {
    const params = new URLSearchParams(rawSearch);
    if (!params.has("server")) {
      return null;
    }
    const trimmed = (params.get("server") ?? "").trim();
    if (trimmed.length === 0) {
      return null;
    }
    return normalizeServerWsUrl(trimmed) ? null : trimmed;
  } catch {
    return null;
  }
}

function readBrowserStorage(): Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
> | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

/**
 * Resolve any explicit custom multiplayer server URL from `?server=`,
 * persisted `sessionStorage`, or build-time `VITE_WS_URL`.
 */
export function resolveCustomServerUrl(opts?: ResolveWsUrlOptions): string {
  const search =
    opts?.search ??
    (typeof window !== "undefined" ? window.location.search : "");
  const storage =
    opts && "storage" in opts ? (opts.storage ?? null) : readBrowserStorage();

  try {
    const params = new URLSearchParams(search);
    if (params.has("server")) {
      const rawParam = params.get("server") ?? "";
      const normalized = normalizeServerWsUrl(rawParam);
      if (normalized) {
        try {
          storage?.setItem(WS_SERVER_STORAGE_KEY, normalized);
        } catch {
          // Ignore storage write errors
        }
        return normalized;
      }
      if (rawParam.trim() === "") {
        try {
          storage?.removeItem(WS_SERVER_STORAGE_KEY);
        } catch {
          // Ignore storage remove errors
        }
      } else {
        // Explicit invalid ?server= override must NOT silently fall back to stale sessionStorage
        return "";
      }
    }
  } catch {
    // Ignore malformed query strings
  }

  try {
    const stored = storage?.getItem(WS_SERVER_STORAGE_KEY) ?? "";
    const normalizedStored = normalizeServerWsUrl(stored);
    if (normalizedStored) {
      return normalizedStored;
    }
  } catch {
    // Ignore storage read errors
  }

  const rawEnv: unknown =
    opts?.envWsUrl !== undefined ? opts.envWsUrl : import.meta.env?.VITE_WS_URL;
  if (typeof rawEnv === "string" && rawEnv.trim().length > 0) {
    const normalizedEnv = normalizeServerWsUrl(rawEnv);
    if (normalizedEnv) {
      return normalizedEnv;
    }
  }

  return "";
}

/**
 * Resolve the multiplayer WebSocket URL in priority order:
 * 1. `?server=` query param (persisted to `critter_siege_ws_server_v1`)
 * 2. `import.meta.env.VITE_WS_URL`
 * 3. Same-origin `/ws` on localhost / LAN / custom server, or `""` on `*.github.io`
 */
export function resolveWsUrl(opts?: ResolveWsUrlOptions): string {
  const customUrl = resolveCustomServerUrl(opts);
  if (customUrl) {
    return customUrl;
  }

  const hostname =
    opts?.hostname ??
    (typeof window !== "undefined" ? window.location.hostname : "localhost");
  if (isStaticGithubPagesHost(hostname)) {
    return "";
  }

  const locationProtocol =
    opts?.locationProtocol ??
    (typeof window !== "undefined" ? window.location.protocol : "http:");
  const locationHost =
    opts?.locationHost ??
    (typeof window !== "undefined" ? window.location.host : "localhost:5173");
  if (!locationHost) {
    return "";
  }
  const proto = locationProtocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${locationHost}/ws`;
}

/** Build a shareable invite link preserving `?server=` whenever a custom server is active. */
export function buildInviteUrl(
  origin: string,
  pathname: string,
  roomCode: string,
  customServerUrl?: string,
): string {
  const base = `${origin}${pathname}?room=${encodeURIComponent(roomCode)}`;
  if (customServerUrl && customServerUrl.trim().length > 0) {
    return `${base}&server=${encodeURIComponent(customServerUrl)}`;
  }
  return base;
}

export function readRoomCodeFromUrl(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get("room")?.trim().toUpperCase() ?? "";
    return /^[ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/.test(raw) ? raw : "";
  } catch {
    return "";
  }
}
