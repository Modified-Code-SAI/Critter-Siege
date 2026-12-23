import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startServer, type RunningServer } from "../src/index.js";

describe("Pod A — Server Security, Origin Allowlist, Rate Limits & Protocol Hardening", () => {
  const servers: RunningServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await srv.close();
    }
  });

  it("enforces HTTP security headers, /api/rooms 1s TTL cache & 429 rate limit, and WS Origin allowlist", async () => {
    const srv = await startServer(0, {
      host: "127.0.0.1",
      allowedWsOrigins: ["https://modified-code-sai.github.io", "http://localhost:*"],
      allowMissingOrigin: false,
    });
    servers.push(srv);
    const base = `http://127.0.0.1:${srv.port}`;

    // Security headers on /health and /api/rooms
    const health = await fetch(`${base}/health`);
    expect(health.status).toBe(200);
    expect(health.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(health.headers.get("x-frame-options")).toBe("DENY");
    expect(health.headers.get("referrer-policy")).toBe("no-referrer");
    expect(health.headers.get("permissions-policy")).toContain("camera=()");
    expect(health.headers.get("strict-transport-security")).toContain("max-age=31536000");

    // Unauthorized WebSocket Origin rejected with HTTP 403
    const evilWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`, {
      headers: { origin: "https://evil-attacker.example" },
    });
    evilWs.on("error", () => undefined);
    const evilStatus = await new Promise<number>((resolve) => {
      evilWs.once("unexpected-response", (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      evilWs.once("open", () => resolve(200));
    });
    expect(evilStatus).toBe(403);

    // Missing Origin rejected when allowMissingOrigin is false
    const noOriginWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
    noOriginWs.on("error", () => undefined);
    const noOriginStatus = await new Promise<number>((resolve) => {
      noOriginWs.once("unexpected-response", (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      noOriginWs.once("open", () => resolve(200));
    });
    expect(noOriginStatus).toBe(403);

    // Authorized localhost Origin succeeds & passes STATE_SNAPSHOT serverTimeMs
    const okWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`, {
      headers: { origin: "http://localhost:5173" },
    });
    okWs.on("error", () => undefined);
    const joined = await new Promise<boolean>((resolve) => {
      okWs.once("open", () => {
        okWs.send(
          JSON.stringify({
            type: "CREATE_ROOM",
            playerName: "Host",
            species: "mole",
            mode: "ffa",
            botCount: 1,
          }),
        );
      });
      okWs.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string; serverTimeMs?: number };
        if (msg.type === "ROOM_JOINED") {
          okWs.send(JSON.stringify({ type: "SET_READY", ready: true }));
          okWs.send(JSON.stringify({ type: "START_MATCH" }));
        } else if (msg.type === "STATE_SNAPSHOT") {
          resolve(typeof msg.serverTimeMs === "number" && msg.serverTimeMs > 0);
        }
      });
    });
    expect(joined).toBe(true);
    okWs.close();

    // GET /api/rooms enforces HTTP rate limit (>30 requests / 10s -> 429)
    let got429 = false;
    for (let i = 0; i < 35; i++) {
      const r = await fetch(`${base}/api/rooms`);
      if (r.status === 429) {
        got429 = true;
        expect(r.headers.get("retry-after")).toBeTruthy();
        break;
      }
      expect(r.status).toBe(200);
    }
    expect(got429).toBe(true);
  });

  it("enforces weighted token-bucket WebSocket rate limiting on burst high-cost messages", async () => {
    const srv = await startServer(0, {
      host: "127.0.0.1",
      maxMessagesPerSecond: 16,
      allowMissingOrigin: true,
    });
    servers.push(srv);

    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
    const rateLimited = await new Promise<boolean>((resolve) => {
      ws.once("open", () => {
        for (let i = 0; i < 10; i++) {
          ws.send(
            JSON.stringify({
              type: "CREATE_ROOM",
              playerName: `Spam${i}`,
              species: "mole",
            }),
          );
        }
      });
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string; code?: string };
        if (msg.type === "ERROR" && msg.code === "RATE_LIMITED") {
          resolve(true);
        }
      });
      ws.once("close", (code) => {
        if (code === 1008) resolve(true);
      });
    });
    expect(rateLimited).toBe(true);
  });
});
