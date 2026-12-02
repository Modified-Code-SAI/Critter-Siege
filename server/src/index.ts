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

/** Options accepted by startServer, extending RoomManagerOptions with keepalive and hardening settings. */
export interface StartServerOptions extends RoomManagerOptions {
  heartbeatIntervalMs?: number;
  maxPayloadBytes?: number;
  maxConnectionsPerIp?: number;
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

function resolveClientIp(req: IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length > 0) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) {
      return first;
    }
  }
  return req.socket.remoteAddress ?? "unknown";
}

function createHttpHandler(
  startedAtMs: number,
  getActiveConnections: () => number,
): (req: IncomingMessage, res: ServerResponse) => void {
  return (req: IncomingMessage, res: ServerResponse): void => {
    const method = req.method ?? "GET";
    const urlPath = (req.url ?? "/").split("?")[0];

    const baseHeaders: Record<string, string> = {
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
    };

    if (method === "OPTIONS") {
      res.writeHead(204, baseHeaders);
      res.end();
      return;
    }

    if (method === "GET" && urlPath === "/health") {
      res.writeHead(200, {
        ...baseHeaders,
        "X-Uptime-Sec": String(Math.floor((Date.now() - startedAtMs) / 1000)),
        "X-Active-Connections": String(getActiveConnections()),
      });
      res.end(JSON.stringify({ ok: true, title: GAME_TITLE }));
      return;
    }

    res.writeHead(404, baseHeaders);
    res.end(JSON.stringify({ ok: false, error: "Not Found" }));
  };
}

/**
 * Start the authoritative Critter Siege HTTP + WebSocket room server.
 * Serves `GET /health` and WebSocket room connections at `/ws` with payload & per-IP limits.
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

  let wssRef: WebSocketServer | null = null;
  const server = http.createServer(
    createHttpHandler(startedAtMs, () => wssRef?.clients.size ?? 0),
  );
  const wss = new WebSocketServer({
    server,
    path: "/ws",
    maxPayload,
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
    const clientIp = resolveClientIp(req);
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

    aliveSockets.set(ws, true);
    ws.on("pong", () => {
      aliveSockets.set(ws, true);
    });
    ws.on("message", (data) => {
      manager.handleMessage(ws, rawDataToString(data));
    });
    ws.on("close", releaseConnection);
    ws.on("error", releaseConnection);
  });

  const heartbeatTimer = setInterval(() => {
    for (const client of wss.clients) {
      if (aliveSockets.get(client) === false) {
        client.terminate();
        continue;
      }
      aliveSockets.set(client, false);
      client.ping();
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
      client.terminate();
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
          resolve();
        });
      });
    });
  };

  return new Promise<RunningServer>((resolve, reject) => {
    const onError = (err: Error): void => {
      clearInterval(heartbeatTimer);
      manager.dispose();
      reject(err);
    };
    server.once("error", onError);
    server.listen(port, () => {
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
    });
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
  const listenPort = Number(process.env.PORT ?? 3001);
  void startServer(Number.isFinite(listenPort) ? listenPort : 3001).then(
    (running) => {
      console.log(`${getServerBanner()} on port ${running.port}`);
    },
    (err: unknown) => {
      console.error("Failed to start Critter Siege server:", err);
      process.exitCode = 1;
    },
  );
}
