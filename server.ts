import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

interface ServerModule {
  startServer: (
    port: number,
    options?: {
      host?: string;
      fallbackHandler?: (req: IncomingMessage, res: ServerResponse) => void;
      onClose?: () => Promise<void> | void;
    },
  ) => Promise<{
    port: number;
    close: () => Promise<void>;
  }>;
  getServerBanner: () => string;
  createStaticClientHandler: (
    clientDistDir: string,
  ) => (req: IncomingMessage, res: ServerResponse) => void;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function registerShutdownHandlers(running: {
  close: () => Promise<void>;
}): void {
  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    void running
      .close()
      .catch((err: unknown) => {
        console.error("Error while shutting down Critter Siege server:", err);
      })
      .finally(() => {
        process.exit(0);
      });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

async function main(): Promise<void> {
  const rawPortEnv = process.env.PORT?.trim();
  const rawPort = rawPortEnv ? Number(rawPortEnv) : 3000;
  const port =
    Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535
      ? rawPort
      : 3000;
  const host = "0.0.0.0";

  const distServerEntry = path.resolve(__dirname, "server/dist/index.js");
  const clientDistDir = path.resolve(__dirname, "client/dist");
  const clientIndexHtml = path.join(clientDistDir, "index.html");
  const isDev =
    process.argv.includes("--dev") ||
    (process.env.NODE_ENV !== "production" &&
      (process.env.npm_lifecycle_event === "dev" ||
        !fs.existsSync(distServerEntry) ||
        !fs.existsSync(clientIndexHtml)));

  if (isDev) {
    const [{ startServer, getServerBanner }, { createServer: createViteServer }] =
      await Promise.all([
        import("./server/src/index.js") as Promise<ServerModule>,
        import("vite"),
      ]);

    const vite = await createViteServer({
      configFile: path.resolve(__dirname, "client/vite.config.ts"),
      server: {
        middlewareMode: true,
        hmr: false,
        allowedHosts: true,
      },
      appType: "spa",
    });

    let running: Awaited<ReturnType<ServerModule["startServer"]>>;
    try {
      running = await startServer(port, {
        host,
        fallbackHandler: (req: IncomingMessage, res: ServerResponse): void => {
          vite.middlewares(req, res);
        },
        onClose: () => vite.close(),
      });
    } catch (err: unknown) {
      await vite.close().catch(() => undefined);
      throw err;
    }

    console.log(
      `${getServerBanner()} (Vite dev + /ws) on http://${host}:${running.port}`,
    );

    registerShutdownHandlers(running);
    return;
  }

  const missingArtifacts: string[] = [];
  if (!fs.existsSync(distServerEntry)) {
    missingArtifacts.push("server/dist/index.js");
  }
  if (!fs.existsSync(clientIndexHtml)) {
    missingArtifacts.push("client/dist/index.html");
  }
  if (missingArtifacts.length > 0) {
    throw new Error(
      `Production build artifacts are missing (${missingArtifacts.join(", ")}). Run "npm run build" before "npm start".`,
    );
  }

  const { startServer, getServerBanner, createStaticClientHandler } =
    (await import("./server/dist/index.js")) as ServerModule;

  const running = await startServer(port, {
    host,
    fallbackHandler: createStaticClientHandler(clientDistDir),
  });

  console.log(
    `${getServerBanner()} (production + /ws) on http://${host}:${running.port}`,
  );

  registerShutdownHandlers(running);
}

void main().catch((err: unknown) => {
  console.error("Failed to start unified Critter Siege server:", err);
  process.exitCode = 1;
});
