import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import {
  GAME_TITLE,
  LEGACY_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  type GameMode,
  type PublicRoomSummary,
} from "@critter/shared";
import {
  RoomManager,
  type RoomManagerOptions,
} from "./roomManager.js";

export {
  LEGACY_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
};

export {
  RoomManager,
  MIN_PERFECT_LAUNCH_CHARGE_MS,
  WS_CLOSE_KICKED,
  WS_CLOSE_SESSION_SUPERSEDED,
  type ClientSocketLike,
  type RoomManagerOptions,
} from "./roomManager.js";

/** Default maximum WebSocket frame payload (64 KiB) preventing heap exhaustion on malformed frames. */
export const DEFAULT_MAX_WS_PAYLOAD_BYTES = 64 * 1024;

/** Default concurrent WebSocket connections permitted per client IP address. */
export const DEFAULT_MAX_CONNECTIONS_PER_IP = 24;

/** Default maximum WebSocket messages per second accepted per client socket. */
export const DEFAULT_MAX_MESSAGES_PER_SECOND = 120;

/** Default trusted reverse-proxy hop count when parsing X-Forwarded-For from the right. */
export const DEFAULT_TRUST_PROXY_HOPS = 1;

/** Default idle timeout (ms) before closing unauthenticated WebSocket sockets that never join a room. */
export const DEFAULT_IDLE_UNAUTH_SOCKET_MS = 30_000;

const DEFAULT_ALLOWED_WS_ORIGINS: readonly string[] = [
  "https://modified-code-sai.github.io",
  "http://localhost:*",
  "http://127.0.0.1:*",
];

const ROOMS_HTTP_CACHE_TTL_MS = 1_000;
const ROOMS_HTTP_RATE_WINDOW_MS = 10_000;
const ROOMS_HTTP_RATE_LIMIT = 30;

const HIGH_COST_WS_MESSAGE_TYPES = new Set<string>([
  "CREATE_ROOM",
  "JOIN_ROOM",
  "QUICK_MATCH",
  "QUICK_PLAY",
  "FIRE_ACTION",
  "SPECIES_SKILL",
]);

function parseAllowedWsOrigins(
  explicitOrigins?: readonly string[],
): readonly string[] {
  if (explicitOrigins && explicitOrigins.length > 0) {
    return explicitOrigins;
  }
  const envRaw = process.env.ALLOWED_WS_ORIGINS;
  if (envRaw && envRaw.trim().length > 0) {
    const parsed = envRaw
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (parsed.length > 0) {
      return parsed;
    }
  }
  return DEFAULT_ALLOWED_WS_ORIGINS;
}

function isOriginAllowed(
  originHeader: string | undefined,
  allowlist: readonly string[],
  allowMissingOrigin: boolean,
): boolean {
  if (!originHeader || originHeader.trim().length === 0) {
    return allowMissingOrigin;
  }
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader.trim());
  } catch {
    return false;
  }
  const normalized = `${parsedOrigin.protocol}//${parsedOrigin.host}`.toLowerCase();
  const hostnameOnly = `${parsedOrigin.protocol}//${parsedOrigin.hostname}`.toLowerCase();
  for (const pattern of allowlist) {
    const lower = pattern.toLowerCase();
    if (lower === "*") return true;
    if (lower.endsWith(":*")) {
      const prefix = lower.slice(0, -2);
      if (hostnameOnly === prefix || normalized.startsWith(`${prefix}:`)) {
        return true;
      }
    } else if (normalized === lower) {
      return true;
    }
  }
  return false;
}

function extractMessageTypeWeight(rawPayload: string): number {
  const match = /"type"\s*:\s*"([A-Z0-9_]+)"/.exec(rawPayload);
  const type = match?.[1] ?? "";
  return HIGH_COST_WS_MESSAGE_TYPES.has(type) ? 4 : 1;
}

/** Options accepted by startServer, extending RoomManagerOptions with keepalive, hardening, and HTTP fallback settings. */
export interface StartServerOptions extends RoomManagerOptions {
  heartbeatIntervalMs?: number;
  maxPayloadBytes?: number;
  maxConnectionsPerIp?: number;
  maxMessagesPerSecond?: number;
  idleUnauthSocketTimeoutMs?: number;
  trustProxy?: boolean;
  trustProxyHops?: number;
  allowedWsOrigins?: readonly string[];
  allowMissingOrigin?: boolean;
  host?: string;
  fallbackHandler?: (req: IncomingMessage, res: ServerResponse) => void;
  onClose?: () => Promise<void> | void;
}

/** Handle returned by startServer for inspecting the bound port and cleanly shutting down. */
export interface RunningServer {
  port: number;
  manager: RoomManager;
  close(): Promise<void>;
}

/** Parse a TCP listen port string with safe fallback. */
export function parseListenPort(
  rawPort: string | undefined,
  fallback = 3000,
): number {
  const trimmed = rawPort?.trim();
  if (!trimmed) {
    return fallback;
  }
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535
    ? parsed
    : fallback;
}

/**
 * Register SIGINT/SIGTERM handlers that gracefully close the running server,
 * exit non-zero on close failure, and enforce a forced shutdown safety timer.
 */
export function registerGracefulShutdown(
  running: Pick<RunningServer, "close">,
  forceExitTimeoutMs = 10_000,
): () => void {
  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    const forceTimer = setTimeout(() => {
      console.error("Forced shutdown after graceful close timeout.");
      process.exit(1);
    }, Math.max(500, forceExitTimeoutMs));
    forceTimer.unref?.();

    let exitCode = 0;
    void running
      .close()
      .catch((closeErr: unknown) => {
        exitCode = 1;
        console.error("Error while shutting down Critter Siege server:", closeErr);
      })
      .finally(() => {
        clearTimeout(forceTimer);
        process.exit(exitCode);
      });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  return () => {
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
  };
}

/** Format startup banner for Critter Siege room server logs. */
export function getServerBanner(): string {
  return `${GAME_TITLE} Server Ready`;
}

const STATIC_MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".glb": "model/gltf-binary",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

type ParsedByteRangeResult =
  | { status: "ok"; start: number; end: number }
  | { status: "unsatisfiable" };

function parseSingleByteRange(
  rangeHeader: string,
  fileSize: number,
): ParsedByteRangeResult {
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match) {
    return { status: "unsatisfiable" };
  }
  const startStr = match[1] ?? "";
  const endStr = match[2] ?? "";
  if ((startStr === "" && endStr === "") || fileSize <= 0) {
    return { status: "unsatisfiable" };
  }

  if (startStr === "") {
    const suffixLength = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return { status: "unsatisfiable" };
    }
    const start = Math.max(0, fileSize - suffixLength);
    return { status: "ok", start, end: fileSize - 1 };
  }

  const start = Number.parseInt(startStr, 10);
  if (!Number.isFinite(start) || start < 0 || start >= fileSize) {
    return { status: "unsatisfiable" };
  }

  if (endStr === "") {
    return { status: "ok", start, end: fileSize - 1 };
  }

  const rawEnd = Number.parseInt(endStr, 10);
  if (!Number.isFinite(rawEnd) || start > rawEnd) {
    return { status: "unsatisfiable" };
  }
  const end = Math.min(rawEnd, fileSize - 1);
  return { status: "ok", start, end };
}

function computeWeakEtag(stat: fs.Stats): string {
  return `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
}

function matchesIfNoneMatch(
  headerValue: string | string[] | undefined,
  etag: string,
): boolean {
  if (!headerValue) {
    return false;
  }
  const raw = Array.isArray(headerValue) ? headerValue.join(",") : headerValue;
  const normalizedTarget = etag.replace(/^W\//, "");
  for (const part of raw.split(",")) {
    const token = part.trim();
    if (!token) {
      continue;
    }
    if (token === "*" || token === etag || token.replace(/^W\//, "") === normalizedTarget) {
      return true;
    }
  }
  return false;
}

/**
 * Create a safe async static asset + SPA fallback HTTP handler for serving built `client/dist` assets
 * alongside `/health` and `/ws` on the same port in production.
 */
export function createStaticClientHandler(
  clientDistDir: string,
): (req: IncomingMessage, res: ServerResponse) => void {
  const rootDir = path.resolve(clientDistDir);
  const indexHtmlPath = path.join(rootDir, "index.html");
  let cachedRealRoot: string | null = null;

  const getRealRootDir = async (): Promise<string> => {
    if (cachedRealRoot !== null) {
      return cachedRealRoot;
    }
    try {
      cachedRealRoot = await fs.promises.realpath(rootDir);
    } catch {
      cachedRealRoot = rootDir;
    }
    return cachedRealRoot;
  };

  const sendNotFound = (res: ServerResponse): void => {
    if (res.headersSent || res.writableEnded) {
      return;
    }
    res.writeHead(404, {
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(JSON.stringify({ ok: false, error: "Not Found" }));
  };

  const sendMethodNotAllowed = (res: ServerResponse): void => {
    res.writeHead(405, {
      Allow: "GET, HEAD",
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(JSON.stringify({ ok: false, error: "Method Not Allowed" }));
  };

  const resolveSafeFile = async (
    filePath: string,
  ): Promise<{ realPath: string; realRoot: string; stat: fs.Stats } | null> => {
    try {
      const realRoot = await getRealRootDir();
      const realPath = await fs.promises.realpath(filePath);
      if (realPath !== realRoot && !realPath.startsWith(`${realRoot}${path.sep}`)) {
        return null;
      }
      const stat = await fs.promises.stat(realPath);
      return stat.isFile() ? { realPath, realRoot, stat } : null;
    } catch {
      return null;
    }
  };

  const pipeFileStream = (
    filePath: string,
    res: ServerResponse,
    range?: { start: number; end: number },
  ): void => {
    const stream = range
      ? fs.createReadStream(filePath, range)
      : fs.createReadStream(filePath);
    stream.on("error", () => {
      if (!res.headersSent) {
        sendNotFound(res);
      } else if (!res.writableEnded) {
        res.destroy();
      }
    });
    res.on("close", () => {
      if (!stream.destroyed) {
        stream.destroy();
      }
    });
    stream.pipe(res);
  };

  const serveFile = (
    req: IncomingMessage,
    res: ServerResponse,
    filePath: string,
    realRoot: string,
    stat: fs.Stats,
  ): void => {
    if (res.headersSent || res.writableEnded) {
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = STATIC_MIME_TYPES[ext] ?? "application/octet-stream";
    const relFromRoot = path.relative(realRoot, filePath);
    const isHashedAsset = relFromRoot.startsWith(`assets${path.sep}`);
    const cacheControl =
      ext === ".html"
        ? "no-cache"
        : isHashedAsset
          ? "public, max-age=31536000, immutable"
          : "public, max-age=3600";
    const etag = computeWeakEtag(stat);

    const rangeHeader = req.headers.range;
    const hasRange =
      req.method === "GET" &&
      typeof rangeHeader === "string" &&
      rangeHeader.trim().length > 0;

    if (!hasRange && matchesIfNoneMatch(req.headers["if-none-match"], etag)) {
      res.writeHead(304, {
        ETag: etag,
        "Cache-Control": cacheControl,
        "X-Content-Type-Options": "nosniff",
      });
      res.end();
      return;
    }

    if (hasRange && typeof rangeHeader === "string") {
      const parsedRange = parseSingleByteRange(rangeHeader, stat.size);
      if (parsedRange.status === "unsatisfiable") {
        res.writeHead(416, {
          "Content-Range": `bytes */${stat.size}`,
          "Accept-Ranges": "bytes",
          "X-Content-Type-Options": "nosniff",
        });
        res.end();
        return;
      }
      const { start, end } = parsedRange;
      res.writeHead(206, {
        "Content-Type": contentType,
        "Content-Length": String(end - start + 1),
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": cacheControl,
        ETag: etag,
        "X-Content-Type-Options": "nosniff",
      });
      pipeFileStream(filePath, res, { start, end });
      return;
    }

    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": String(stat.size),
      "Accept-Ranges": "bytes",
      "Cache-Control": cacheControl,
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    pipeFileStream(filePath, res);
  };

  const handleRequest = async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> => {
    const method = req.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") {
      sendMethodNotAllowed(res);
      return;
    }

    const rawPath = (req.url ?? "/").split("?")[0] ?? "/";
    let decodedPath = "/";
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      sendNotFound(res);
      return;
    }
    if (decodedPath.includes("\0")) {
      sendNotFound(res);
      return;
    }

    const relativePath = decodedPath.replace(/^\/+/, "");
    const candidatePath = path.resolve(rootDir, relativePath || "index.html");
    if (
      candidatePath !== rootDir &&
      !candidatePath.startsWith(`${rootDir}${path.sep}`)
    ) {
      sendNotFound(res);
      return;
    }

    const resolvedCandidate = await resolveSafeFile(candidatePath);
    if (resolvedCandidate) {
      serveFile(
        req,
        res,
        resolvedCandidate.realPath,
        resolvedCandidate.realRoot,
        resolvedCandidate.stat,
      );
      return;
    }

    if (path.extname(relativePath) === "") {
      const resolvedIndex = await resolveSafeFile(indexHtmlPath);
      if (resolvedIndex) {
        serveFile(
          req,
          res,
          resolvedIndex.realPath,
          resolvedIndex.realRoot,
          resolvedIndex.stat,
        );
        return;
      }
    }

    sendNotFound(res);
  };

  return (req: IncomingMessage, res: ServerResponse): void => {
    void handleRequest(req, res).catch(() => {
      if (!res.headersSent) {
        sendNotFound(res);
      } else if (!res.writableEnded) {
        res.destroy();
      }
    });
  };
}

function rawDataToString(data: RawData): string {
  if (typeof data === "string") {
    return data;
  }
  if (Buffer.isBuffer(data)) {
    return data.toString("utf8");
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString("utf8");
  }
  return Buffer.from(data).toString("utf8");
}

/**
 * Resolve the client's IP address, only honoring `x-forwarded-for` when `trustProxy` is enabled.
 * Parses `x-forwarded-for` from the right using `trustProxyHops` (default `1`) so untrusted
 * leftmost client headers cannot spoof IP identity.
 */
export function resolveClientIp(
  req: IncomingMessage,
  trustProxy = false,
  trustProxyHops = DEFAULT_TRUST_PROXY_HOPS,
): string {
  if (trustProxy) {
    const rawForwarded = req.headers["x-forwarded-for"];
    const forwarded = Array.isArray(rawForwarded)
      ? rawForwarded.join(",")
      : rawForwarded;
    if (typeof forwarded === "string" && forwarded.length > 0) {
      const parts = forwarded
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
      if (parts.length > 0) {
        const hops = Math.max(
          1,
          Math.floor(
            Number.isFinite(trustProxyHops)
              ? trustProxyHops
              : DEFAULT_TRUST_PROXY_HOPS,
          ),
        );
        const chosen = parts[Math.max(0, parts.length - hops)];
        if (chosen) {
          return chosen;
        }
      }
    }
  }
  return req.socket.remoteAddress ?? "unknown";
}

function parseRoomsModeFilter(
  rawUrl: string | undefined,
): { hasFilter: false } | { hasFilter: true; mode: GameMode | null } {
  try {
    const parsed = new URL(rawUrl ?? "/api/rooms", "http://localhost");
    if (!parsed.searchParams.has("mode")) {
      return { hasFilter: false };
    }
    const rawMode = parsed.searchParams.get("mode")?.trim().toLowerCase() ?? "";
    if (rawMode === "") {
      return { hasFilter: false };
    }
    if (rawMode === "ffa" || rawMode === "2v2" || rawMode === "gauntlet") {
      return { hasFilter: true, mode: rawMode };
    }
    return { hasFilter: true, mode: null };
  } catch {
    return { hasFilter: false };
  }
}

function createHttpHandler(
  startedAtMs: number,
  getActiveConnections: () => number,
  getPublicRooms: (mode?: GameMode) => PublicRoomSummary[],
  getPublicRoomsVersion: () => number,
  trustProxy: boolean,
  trustProxyHops: number,
  fallbackHandler?: (req: IncomingMessage, res: ServerResponse) => void,
): (req: IncomingMessage, res: ServerResponse) => void {
  const roomsCache = new Map<string, { body: string; expiresAtMs: number }>();
  const roomsRateCounters = new Map<
    string,
    { count: number; windowStartMs: number }
  >();

  return (req: IncomingMessage, res: ServerResponse): void => {
    const method = req.method ?? "GET";
    const urlPath = (req.url ?? "/").split("?")[0];

    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob: data:; connect-src 'self' blob: https: ws: wss:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    );
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=()",
    );
    res.setHeader(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains",
    );

    const baseHeaders: Record<string, string> = {
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    };

    if (
      method === "OPTIONS" &&
      (urlPath === "/health" || urlPath === "/api/rooms" || !fallbackHandler)
    ) {
      res.writeHead(204, {
        ...baseHeaders,
        "Access-Control-Expose-Headers":
          "X-Uptime-Sec, X-Active-Connections, X-Protocol-Version",
      });
      res.end();
      return;
    }

    if ((method === "GET" || method === "HEAD") && urlPath === "/health") {
      const body = JSON.stringify({
        ok: true,
        title: GAME_TITLE,
        protocolVersion: PROTOCOL_VERSION,
      });
      res.writeHead(200, {
        ...baseHeaders,
        "Access-Control-Expose-Headers":
          "X-Uptime-Sec, X-Active-Connections, X-Protocol-Version",
        "Content-Length": String(Buffer.byteLength(body)),
        "X-Uptime-Sec": String(Math.floor((Date.now() - startedAtMs) / 1000)),
        "X-Active-Connections": String(getActiveConnections()),
        "X-Protocol-Version": String(PROTOCOL_VERSION),
      });
      if (method === "HEAD") {
        res.end();
      } else {
        res.end(body);
      }
      return;
    }

    if ((method === "GET" || method === "HEAD") && urlPath === "/api/rooms") {
      const nowMs = Date.now();
      const clientIp = resolveClientIp(req, trustProxy, trustProxyHops);
      const rateEntry = roomsRateCounters.get(clientIp);
      if (
        !rateEntry ||
        nowMs - rateEntry.windowStartMs >= ROOMS_HTTP_RATE_WINDOW_MS
      ) {
        if (roomsRateCounters.size > 4096) {
          roomsRateCounters.clear();
        }
        roomsRateCounters.set(clientIp, { count: 1, windowStartMs: nowMs });
      } else {
        rateEntry.count += 1;
        if (rateEntry.count > ROOMS_HTTP_RATE_LIMIT) {
          const retryAfterSec = Math.max(
            1,
            Math.ceil(
              (ROOMS_HTTP_RATE_WINDOW_MS - (nowMs - rateEntry.windowStartMs)) /
                1000,
            ),
          );
          const errBody = JSON.stringify({
            ok: false,
            error: "Too many /api/rooms requests. Slow down.",
          });
          res.writeHead(429, {
            ...baseHeaders,
            "Retry-After": String(retryAfterSec),
            "Content-Length": String(Buffer.byteLength(errBody)),
          });
          if (method === "HEAD") {
            res.end();
          } else {
            res.end(errBody);
          }
          return;
        }
      }

      const filter = parseRoomsModeFilter(req.url);
      const filterTag = !filter.hasFilter
        ? "all"
        : filter.mode !== null
          ? filter.mode
          : "invalid";
      const cacheKey = `${filterTag}|${getPublicRoomsVersion()}`;
      const cached = roomsCache.get(cacheKey);
      let body: string;
      if (cached && cached.expiresAtMs > nowMs) {
        body = cached.body;
      } else {
        const rooms = !filter.hasFilter
          ? getPublicRooms()
          : filter.mode !== null
            ? getPublicRooms(filter.mode)
            : [];
        body = JSON.stringify({ ok: true, rooms });
        roomsCache.set(cacheKey, {
          body,
          expiresAtMs: nowMs + ROOMS_HTTP_CACHE_TTL_MS,
        });
      }
      res.writeHead(200, {
        ...baseHeaders,
        "Access-Control-Expose-Headers":
          "X-Uptime-Sec, X-Active-Connections, X-Protocol-Version",
        "Content-Length": String(Buffer.byteLength(body)),
        "X-Protocol-Version": String(PROTOCOL_VERSION),
      });
      if (method === "HEAD") {
        res.end();
      } else {
        res.end(body);
      }
      return;
    }

    if (urlPath === "/ws") {
      res.writeHead(426, {
        ...baseHeaders,
        Upgrade: "websocket",
        Connection: "Upgrade",
      });
      res.end(
        JSON.stringify({
          ok: false,
          error: "Upgrade Required: connect via WebSocket.",
        }),
      );
      return;
    }

    if (fallbackHandler) {
      fallbackHandler(req, res);
      return;
    }

    res.writeHead(404, baseHeaders);
    res.end(JSON.stringify({ ok: false, error: "Not Found" }));
  };
}

/**
 * Start the authoritative Critter Siege HTTP + WebSocket room server.
 * Serves `GET`/`HEAD /health` and WebSocket room connections at `/ws` with payload, rate, & per-IP limits.
 */
export function startServer(
  port: number,
  options?: StartServerOptions,
): Promise<RunningServer> {
  const startedAtMs = Date.now();
  const manager = new RoomManager(options);

  const maxPayload = Math.max(
    1024,
    options?.maxPayloadBytes ?? DEFAULT_MAX_WS_PAYLOAD_BYTES,
  );
  const maxConnectionsPerIp = Math.max(
    1,
    options?.maxConnectionsPerIp ?? DEFAULT_MAX_CONNECTIONS_PER_IP,
  );
  const maxMessagesPerSecond = Math.max(
    5,
    options?.maxMessagesPerSecond ?? DEFAULT_MAX_MESSAGES_PER_SECOND,
  );
  const idleUnauthSocketTimeoutMs =
    options?.idleUnauthSocketTimeoutMs !== undefined
      ? Math.max(0, options.idleUnauthSocketTimeoutMs)
      : DEFAULT_IDLE_UNAUTH_SOCKET_MS;
  const trustProxy =
    options?.trustProxy ??
    (process.env.TRUST_PROXY === "1" || process.env.TRUST_PROXY === "true");
  const envHops = Number.parseInt(process.env.TRUST_PROXY_HOPS ?? "", 10);
  const trustProxyHops = Math.max(
    1,
    Math.floor(
      options?.trustProxyHops ??
        (Number.isFinite(envHops) && envHops >= 1
          ? envHops
          : DEFAULT_TRUST_PROXY_HOPS),
    ),
  );

  const allowedWsOrigins = parseAllowedWsOrigins(options?.allowedWsOrigins);
  const allowMissingOrigin =
    options?.allowMissingOrigin ??
    (process.env.ALLOW_MISSING_WS_ORIGIN === "true" ||
      process.env.NODE_ENV === "test" ||
      process.env.VITEST === "true");

  let wssRef: WebSocketServer | null = null;
  const server = http.createServer(
    createHttpHandler(
      startedAtMs,
      () => wssRef?.clients.size ?? 0,
      (mode) => manager.listPublicRooms(mode),
      () => manager.publicRoomsVersion,
      trustProxy,
      trustProxyHops,
      options?.fallbackHandler,
    ),
  );
  const wss = new WebSocketServer({
    server,
    path: "/ws",
    maxPayload,
    verifyClient: (info, done) => {
      const rawOrigin = info.req.headers.origin;
      const origin = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;
      if (isOriginAllowed(origin, allowedWsOrigins, allowMissingOrigin)) {
        done(true);
      } else {
        done(false, 403, "WebSocket origin not allowed.");
      }
    },
  });
  wss.on("error", () => {
    // Server bind/listen errors are handled and rejected via http.Server's error listener
  });
  wssRef = wss;

  const aliveSockets = new WeakMap<WebSocket, boolean>();
  const ipConnectionCounts = new Map<string, number>();
  const idleUnauthTimers = new Set<ReturnType<typeof setTimeout>>();

  const requestedHeartbeat = options?.heartbeatIntervalMs;
  const heartbeatIntervalMs = Math.max(
    20,
    typeof requestedHeartbeat === "number" && Number.isFinite(requestedHeartbeat)
      ? requestedHeartbeat
      : 25_000,
  );

  wss.on("connection", (ws, req) => {
    // Always register an error listener BEFORE any early rejection so rapid client resets cannot crash Node
    let onSocketError = (): void => {
      // Pre-registration error safely ignored
    };
    ws.on("error", () => {
      onSocketError();
    });

    const clientIp = resolveClientIp(req, trustProxy, trustProxyHops);
    const activeForIp = ipConnectionCounts.get(clientIp) ?? 0;
    if (activeForIp >= maxConnectionsPerIp) {
      try {
        ws.close(1008, "Too many concurrent connections from IP.");
      } catch {
        // Ignore close error on already-closing socket
      }
      return;
    }
    ipConnectionCounts.set(clientIp, activeForIp + 1);

    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const clearIdleTimer = (): void => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleUnauthTimers.delete(idleTimer);
        idleTimer = null;
      }
    };

    let released = false;
    const releaseConnection = (): void => {
      if (released) {
        return;
      }
      released = true;
      clearIdleTimer();
      const current = ipConnectionCounts.get(clientIp) ?? 1;
      if (current <= 1) {
        ipConnectionCounts.delete(clientIp);
      } else {
        ipConnectionCounts.set(clientIp, current - 1);
      }
      manager.handleDisconnect(ws);
    };
    onSocketError = releaseConnection;

    if (idleUnauthSocketTimeoutMs > 0) {
      idleTimer = setTimeout(() => {
        clearIdleTimer();
        if (!released && !manager.isSocketInRoom(ws)) {
          try {
            ws.close(1008, "Idle unauthenticated connection timeout.");
          } catch {
            // Ignore close errors
          }
        }
      }, idleUnauthSocketTimeoutMs);
      idleTimer.unref?.();
      idleUnauthTimers.add(idleTimer);
    }

    const bucketCapacity = maxMessagesPerSecond;
    let tokens = bucketCapacity;
    let lastRefillMs = Date.now();

    aliveSockets.set(ws, true);
    ws.on("pong", () => {
      aliveSockets.set(ws, true);
    });
    ws.on("message", (data) => {
      const nowMs = Date.now();
      const elapsedSec = Math.max(0, (nowMs - lastRefillMs) / 1000);
      lastRefillMs = nowMs;
      tokens = Math.min(
        bucketCapacity,
        tokens + elapsedSec * maxMessagesPerSecond,
      );
      const rawText = rawDataToString(data);
      const msgCost = extractMessageTypeWeight(rawText);
      if (tokens < msgCost) {
        if (ws.readyState === ws.OPEN) {
          try {
            ws.send(
              JSON.stringify({
                type: "ERROR",
                code: "RATE_LIMITED",
                message: "Message rate limit exceeded.",
              }),
            );
          } catch {
            // Ignore send error before closing
          }
        }
        try {
          ws.close(1008, "Message rate limit exceeded.");
        } catch {
          // Ignore close errors
        }
        return;
      }
      tokens -= msgCost;
      try {
        manager.handleMessage(ws, rawText, clientIp);
      } catch (err: unknown) {
        console.error("Unhandled error in RoomManager.handleMessage:", err);
        if (ws.readyState === ws.OPEN) {
          try {
            ws.send(
              JSON.stringify({
                type: "ERROR",
                code: "INTERNAL_ERROR",
                message: "Unexpected server error while processing message.",
              }),
            );
          } catch {
            // Ignore send error
          }
        }
      }
      if (idleTimer !== null && manager.isSocketInRoom(ws)) {
        clearIdleTimer();
      }
    });
    ws.on("close", releaseConnection);
  });

  const heartbeatTimer = setInterval(() => {
    for (const client of wss.clients) {
      if (aliveSockets.get(client) === false) {
        try {
          client.terminate();
        } catch {
          // Ignore already-closed client errors
        }
        continue;
      }
      if (client.readyState !== client.OPEN) {
        continue;
      }
      aliveSockets.set(client, false);
      try {
        client.ping();
      } catch {
        // Ignore transient ping failure on closing socket
      }
    }
  }, heartbeatIntervalMs);
  heartbeatTimer.unref?.();

  let closePromise: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closePromise !== null) {
      return closePromise;
    }
    closePromise = (async (): Promise<void> => {
      clearInterval(heartbeatTimer);
      for (const timer of idleUnauthTimers) {
        clearTimeout(timer);
      }
      idleUnauthTimers.clear();
      manager.dispose();
      ipConnectionCounts.clear();
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // Ignore termination errors during shutdown
        }
      }

      let closeErr: unknown = null;
      try {
        await new Promise<void>((resolve, reject) => {
          wss.close((wssErr) => {
            if (wssErr) {
              reject(wssErr);
              return;
            }
            server.closeAllConnections();
            server.close((httpErr) => {
              if (httpErr) {
                reject(httpErr);
                return;
              }
              resolve();
            });
          });
        });
      } catch (err: unknown) {
        closeErr = err;
      } finally {
        try {
          await options?.onClose?.();
        } catch (hookErr: unknown) {
          if (closeErr === null) {
            closeErr = hookErr;
          }
        }
      }
      if (closeErr !== null) {
        throw closeErr;
      }
    })();
    return closePromise;
  };

  return new Promise<RunningServer>((resolve, reject) => {
    const onError = (err: Error): void => {
      clearInterval(heartbeatTimer);
      for (const timer of idleUnauthTimers) {
        clearTimeout(timer);
      }
      idleUnauthTimers.clear();
      manager.dispose();
      ipConnectionCounts.clear();
      closePromise = Promise.resolve();
      wss.close(() => {
        Promise.resolve()
          .then(() => options?.onClose?.())
          .catch(() => undefined)
          .finally(() => {
            reject(err);
          });
      });
    };
    const onListening = (): void => {
      server.off("error", onError);
      server.on("error", (runtimeErr: Error) => {
        console.error("Critter Siege HTTP server error:", runtimeErr);
      });
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        void close().finally(() => {
          reject(new Error("Failed to determine bound TCP port."));
        });
        return;
      }
      const boundPort = (addr as AddressInfo).port;
      resolve({
        port: boundPort,
        manager,
        close,
      });
    };
    server.once("error", onError);
    if (options?.host) {
      server.listen(port, options.host, onListening);
    } else {
      server.listen(port, onListening);
    }
  });
}

function resolveCanonicalPath(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function isDirectEntrypoint(): boolean {
  if (process.env.VITEST === "true" || process.env.NODE_ENV === "test") {
    return false;
  }
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }
  return (
    resolveCanonicalPath(entryArg) ===
    resolveCanonicalPath(fileURLToPath(import.meta.url))
  );
}

if (isDirectEntrypoint()) {
  const listenPort = parseListenPort(process.env.PORT, 3000);
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidateDistDirs = [
    path.resolve(currentDir, "../../client/dist"),
    path.resolve(currentDir, "../../../client/dist"),
  ];
  const foundDistDir = candidateDistDirs.find((dir) =>
    fs.existsSync(path.join(dir, "index.html")),
  );
  void startServer(listenPort, {
    host: "0.0.0.0",
    ...(foundDistDir
      ? { fallbackHandler: createStaticClientHandler(foundDistDir) }
      : {}),
  }).then(
    (running) => {
      console.log(`${getServerBanner()} on port ${running.port}`);
      registerGracefulShutdown(running);
    },
    (err: unknown) => {
      console.error("Failed to start Critter Siege server:", err);
      process.exitCode = 1;
    },
  );
}
