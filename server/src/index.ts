import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { GAME_TITLE } from "@critter/shared";
import {
  RoomManager,
  type ClientSocketLike,
  type RoomManagerOptions,
} from "./roomManager.js";

export { RoomManager, type ClientSocketLike, type RoomManagerOptions };

/** Default maximum WebSocket frame payload (64 KiB) preventing heap exhaustion on malformed frames. */
export const DEFAULT_MAX_WS_PAYLOAD_BYTES = 64 * 1024;

/** Default concurrent WebSocket connections permitted per client IP address. */
export const DEFAULT_MAX_CONNECTIONS_PER_IP = 24;

/** Default maximum WebSocket messages per second accepted per client socket. */
export const DEFAULT_MAX_MESSAGES_PER_SECOND = 120;

/** Options accepted by startServer, extending RoomManagerOptions with keepalive, hardening, and HTTP fallback settings. */
export interface StartServerOptions extends RoomManagerOptions {
  heartbeatIntervalMs?: number;
  maxPayloadBytes?: number;
  maxConnectionsPerIp?: number;
  maxMessagesPerSecond?: number;
  trustProxy?: boolean;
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

/**
 * Create a safe static asset + SPA fallback HTTP handler for serving built `client/dist` assets
 * alongside `/health` and `/ws` on the same port in production.
 */
export function createStaticClientHandler(
  clientDistDir: string,
): (req: IncomingMessage, res: ServerResponse) => void {
  const rootDir = path.resolve(clientDistDir);
  const indexHtmlPath = path.join(rootDir, "index.html");

  const resolveRealRootDir = (): string => {
    try {
      return fs.realpathSync(rootDir);
    } catch {
      return rootDir;
    }
  };

  const sendNotFound = (res: ServerResponse): void => {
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

  const resolveSafeFile = (
    filePath: string,
  ): { realPath: string; stat: fs.Stats } | null => {
    try {
      const realRoot = resolveRealRootDir();
      const realPath = fs.realpathSync(filePath);
      if (realPath !== realRoot && !realPath.startsWith(`${realRoot}${path.sep}`)) {
        return null;
      }
      const stat = fs.statSync(realPath);
      return stat.isFile() ? { realPath, stat } : null;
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
    stat: fs.Stats,
  ): void => {
    const ext = path.extname(filePath).toLowerCase();
    const contentType = STATIC_MIME_TYPES[ext] ?? "application/octet-stream";
    const isHashedAsset = filePath.includes(`${path.sep}assets${path.sep}`);
    const cacheControl =
      ext === ".html"
        ? "no-cache"
        : isHashedAsset
          ? "public, max-age=31536000, immutable"
          : "public, max-age=3600";

    const rangeHeader = req.headers.range;
    if (req.method === "GET" && typeof rangeHeader === "string" && rangeHeader.trim().length > 0) {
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
      "X-Content-Type-Options": "nosniff",
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    pipeFileStream(filePath, res);
  };

  return (req: IncomingMessage, res: ServerResponse): void => {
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

    const resolvedCandidate = resolveSafeFile(candidatePath);
    if (resolvedCandidate) {
      serveFile(req, res, resolvedCandidate.realPath, resolvedCandidate.stat);
      return;
    }

    if (path.extname(relativePath) === "") {
      const resolvedIndex = resolveSafeFile(indexHtmlPath);
      if (resolvedIndex) {
        serveFile(req, res, resolvedIndex.realPath, resolvedIndex.stat);
        return;
      }
    }

    sendNotFound(res);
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

/** Resolve the client's IP address, only honoring `x-forwarded-for` when `trustProxy` is enabled. */
export function resolveClientIp(
  req: IncomingMessage,
  trustProxy = false,
): string {
  if (trustProxy) {
    const forwarded = req.headers["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.length > 0) {
      const first = forwarded.split(",")[0]?.trim();
      if (first) {
        return first;
      }
    }
  }
  return req.socket.remoteAddress ?? "unknown";
}

function createHttpHandler(
  startedAtMs: number,
  getActiveConnections: () => number,
  fallbackHandler?: (req: IncomingMessage, res: ServerResponse) => void,
): (req: IncomingMessage, res: ServerResponse) => void {
  return (req: IncomingMessage, res: ServerResponse): void => {
    const method = req.method ?? "GET";
    const urlPath = (req.url ?? "/").split("?")[0];

    const baseHeaders: Record<string, string> = {
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    };

    if (method === "OPTIONS" && (urlPath === "/health" || !fallbackHandler)) {
      res.writeHead(204, baseHeaders);
      res.end();
      return;
    }

    if ((method === "GET" || method === "HEAD") && urlPath === "/health") {
      const body = JSON.stringify({ ok: true, title: GAME_TITLE });
      res.writeHead(200, {
        ...baseHeaders,
        "Content-Length": String(Buffer.byteLength(body)),
        "X-Uptime-Sec": String(Math.floor((Date.now() - startedAtMs) / 1000)),
        "X-Active-Connections": String(getActiveConnections()),
      });
      if (method === "HEAD") {
        res.end();
      } else {
        res.end(body);
      }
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
  const trustProxy =
    options?.trustProxy ??
    (process.env.TRUST_PROXY === "1" || process.env.TRUST_PROXY === "true");

  let wssRef: WebSocketServer | null = null;
  const server = http.createServer(
    createHttpHandler(
      startedAtMs,
      () => wssRef?.clients.size ?? 0,
      options?.fallbackHandler,
    ),
  );
  const wss = new WebSocketServer({
    server,
    path: "/ws",
    maxPayload,
  });
  wss.on("error", () => {
    // Server bind/listen errors are handled and rejected via http.Server's error listener
  });
  wssRef = wss;

  const aliveSockets = new WeakMap<WebSocket, boolean>();
  const ipConnectionCounts = new Map<string, number>();

  const requestedHeartbeat = options?.heartbeatIntervalMs;
  const heartbeatIntervalMs = Math.max(
    20,
    typeof requestedHeartbeat === "number" && Number.isFinite(requestedHeartbeat)
      ? requestedHeartbeat
      : 25_000,
  );

  wss.on("connection", (ws, req) => {
    const clientIp = resolveClientIp(req, trustProxy);
    const activeForIp = ipConnectionCounts.get(clientIp) ?? 0;
    if (activeForIp >= maxConnectionsPerIp) {
      ws.close(1008, "Too many concurrent connections from IP.");
      return;
    }
    ipConnectionCounts.set(clientIp, activeForIp + 1);

    let released = false;
    const releaseConnection = (): void => {
      if (released) {
        return;
      }
      released = true;
      const current = ipConnectionCounts.get(clientIp) ?? 1;
      if (current <= 1) {
        ipConnectionCounts.delete(clientIp);
      } else {
        ipConnectionCounts.set(clientIp, current - 1);
      }
      manager.handleDisconnect(ws);
    };

    let rateWindowStartMs = Date.now();
    let rateWindowCount = 0;

    aliveSockets.set(ws, true);
    ws.on("pong", () => {
      aliveSockets.set(ws, true);
    });
    ws.on("message", (data) => {
      const nowMs = Date.now();
      if (nowMs - rateWindowStartMs >= 1000) {
        rateWindowStartMs = nowMs;
        rateWindowCount = 1;
      } else {
        rateWindowCount += 1;
        if (rateWindowCount > maxMessagesPerSecond) {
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
          ws.close(1008, "Message rate limit exceeded.");
          return;
        }
      }
      manager.handleMessage(ws, rawDataToString(data), clientIp);
    });
    ws.on("close", releaseConnection);
    ws.on("error", releaseConnection);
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

  let closed = false;
  const close = (): Promise<void> => {
    if (closed) {
      return Promise.resolve();
    }
    closed = true;
    clearInterval(heartbeatTimer);
    manager.dispose();
    ipConnectionCounts.clear();
    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {
        // Ignore termination errors during shutdown
      }
    }
    return new Promise<void>((resolve, reject) => {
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
          Promise.resolve(options?.onClose?.()).then(resolve, reject);
        });
      });
    });
  };

  return new Promise<RunningServer>((resolve, reject) => {
    const onError = (err: Error): void => {
      closed = true;
      clearInterval(heartbeatTimer);
      manager.dispose();
      ipConnectionCounts.clear();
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

function isDirectEntrypoint(): boolean {
  if (process.env.VITEST === "true" || process.env.NODE_ENV === "test") {
    return false;
  }
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }
  return path.resolve(entryArg) === path.resolve(fileURLToPath(import.meta.url));
}

if (isDirectEntrypoint()) {
  const rawPort = process.env.PORT?.trim();
  const parsedPort = rawPort ? Number(rawPort) : 3000;
  const listenPort =
    Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535
      ? parsedPort
      : 3000;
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
      let shuttingDown = false;
      const shutdown = (): void => {
        if (shuttingDown) {
          return;
        }
        shuttingDown = true;
        void running
          .close()
          .catch((closeErr: unknown) => {
            console.error("Error while shutting down Critter Siege server:", closeErr);
          })
          .finally(() => {
            process.exit(0);
          });
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    },
    (err: unknown) => {
      console.error("Failed to start Critter Siege server:", err);
      process.exitCode = 1;
    },
  );
}
