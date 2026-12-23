#!/usr/bin/env node
/**
 * Critter Siege — Live Browser Visual, 6-Frame Motion, Mobile 390x844 & Multi-Tab WebSocket E2E Runner.
 *
 * Single clean CLI entry point:
 *   node scripts/e2e-visual-and-sync-qa.mjs [--port 4173] [--out-dir .agents/qa_captures] [--dev]
 *
 * 1. Spawns the unified Critter Siege server (`node server.ts` serving built `client/dist` + `/ws`,
 *    `/health`, `/api/rooms`, or `npx tsx server.ts --dev` if `--dev` or build artifacts missing).
 * 2. Waits for `GET http://127.0.0.1:<port>/health` to confirm `protocolVersion === 3`.
 * 3. Runs `python3 scripts/e2e_browser_qa.py --url http://127.0.0.1:<port> --out-dir <out-dir>`.
 * 4. Cleanly shuts down the server and exits with the QA exit code.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function parseArgValue(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && process.argv[idx + 1]) {
    return process.argv[idx + 1];
  }
  return fallback;
}

const port = Number(
  parseArgValue("--port", process.env.PORT ?? "4173"),
);
const outDir = path.resolve(
  REPO_ROOT,
  parseArgValue("--out-dir", ".agents/qa_captures"),
);
const forceDev = process.argv.includes("--dev");
const serverBaseUrl = `http://127.0.0.1:${port}`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServerHealth(baseUrl, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "Server did not respond";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.ok === true && data?.protocolVersion === 3) {
          return data;
        }
        lastError = `Unexpected /health payload: ${JSON.stringify(data)}`;
      } else {
        lastError = `/health returned HTTP ${res.status}`;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await sleep(250);
  }
  throw new Error(
    `Timed out waiting for ${baseUrl}/health (protocolVersion === 3) after ${timeoutMs}ms: ${lastError}`,
  );
}

async function stopChildProcess(child, label) {
  if (!child || child.exitCode !== null || child.killed) {
    return;
  }
  return new Promise((resolve) => {
    const forceTimer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore if already exited
      }
      resolve();
    }, 4_000);
    forceTimer.unref?.();

    child.once("exit", () => {
      clearTimeout(forceTimer);
      resolve();
    });

    try {
      child.kill("SIGTERM");
    } catch {
      clearTimeout(forceTimer);
      resolve();
    }
  });
}

function runCommandAsync(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: REPO_ROOT,
      stdio: "inherit",
      ...options,
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      resolve(code ?? (signal ? 1 : 0));
    });
  });
}

async function main() {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid port: ${port}`);
  }

  const distServerEntry = path.join(REPO_ROOT, "server/dist/index.js");
  const clientIndexHtml = path.join(REPO_ROOT, "client/dist/index.html");
  const hasProdBuild =
    fs.existsSync(distServerEntry) && fs.existsSync(clientIndexHtml);
  const useDevServer = forceDev || !hasProdBuild;

  const isWin = process.platform === "win32";
  const tsxBin = path.join(
    REPO_ROOT,
    "node_modules/.bin",
    isWin ? "tsx.cmd" : "tsx",
  );
  const serverCmd = useDevServer
    ? fs.existsSync(tsxBin)
      ? tsxBin
      : isWin
        ? "npx.cmd"
        : "npx"
    : process.execPath;
  const serverArgs = useDevServer
    ? fs.existsSync(tsxBin)
      ? ["server.ts", "--dev"]
      : ["tsx", "server.ts", "--dev"]
    : ["server.ts"];

  console.log(
    `[e2e-qa] Starting unified Critter Siege server (${useDevServer ? "Vite dev" : "production dist"}) on ${serverBaseUrl}...`,
  );

  const serverLogs = [];
  const serverProc = spawn(serverCmd, serverArgs, {
    cwd: REPO_ROOT,
    shell: isWin && useDevServer,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: useDevServer ? "development" : "production",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  serverProc.stdout?.on("data", (chunk) => {
    const text = chunk.toString("utf8");
    serverLogs.push(text);
    if (serverLogs.length > 100) serverLogs.shift();
    process.stdout.write(`[server] ${text}`);
  });
  serverProc.stderr?.on("data", (chunk) => {
    const text = chunk.toString("utf8");
    serverLogs.push(text);
    if (serverLogs.length > 100) serverLogs.shift();
    process.stderr.write(`[server:err] ${text}`);
  });

  let serverExitedEarly = false;
  let serverEarlyExitCode = null;
  serverProc.once("exit", (code) => {
    serverExitedEarly = true;
    serverEarlyExitCode = code;
  });

  const handleSignal = async (sig) => {
    console.error(`\n[e2e-qa] Caught ${sig}, shutting down server...`);
    await stopChildProcess(serverProc, "server");
    process.exit(130);
  };
  process.once("SIGINT", () => void handleSignal("SIGINT"));
  process.once("SIGTERM", () => void handleSignal("SIGTERM"));

  let qaExitCode = 1;
  try {
    const health = await waitForServerHealth(serverBaseUrl, 30_000);
    if (serverExitedEarly) {
      throw new Error(
        `Server exited early with code ${serverEarlyExitCode}:\n${serverLogs.join("")}`,
      );
    }
    console.log(
      `[e2e-qa] Server healthy: ${JSON.stringify(health)}`,
    );

    const roomsRes = await fetch(`${serverBaseUrl}/api/rooms`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!roomsRes.ok) {
      throw new Error(
        `GET ${serverBaseUrl}/api/rooms failed with HTTP ${roomsRes.status}`,
      );
    }
    const roomsPayload = await roomsRes.json();
    console.log(
      `[e2e-qa] /api/rooms reachable (${Array.isArray(roomsPayload?.rooms) ? roomsPayload.rooms.length : 0} open rooms).`,
    );

    fs.mkdirSync(outDir, { recursive: true });
    const pythonCmd =
      process.env.QA_PYTHON ??
      (process.platform === "win32"
        ? "C:\\Users\\austi\\AppData\\Local\\Programs\\Python\\Python312\\python.exe"
        : "python3");
    const resolvedPython = fs.existsSync(pythonCmd) ? pythonCmd : (process.platform === "win32" ? "python" : "python3");
    console.log(
      `[e2e-qa] Launching Python Playwright E2E suite (${resolvedPython}) -> ${outDir}`,
    );
    qaExitCode = await runCommandAsync(resolvedPython, [
      path.join(REPO_ROOT, "scripts/e2e_browser_qa.py"),
      "--url",
      serverBaseUrl,
      "--out-dir",
      outDir,
    ]);
  } finally {
    console.log("[e2e-qa] Shutting down Critter Siege server...");
    await stopChildProcess(serverProc, "server");
  }

  process.exit(qaExitCode);
}

void main().catch((err) => {
  console.error("[e2e-qa] Fatal error:", err);
  process.exit(1);
});
