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

async function main(): Promise<void> {
  const rawPort = Number(process.env.PORT ?? 3000);
  const port = Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 3000;
  const host = "0.0.0.0";

  const distServerEntry = path.resolve(__dirname, "server/dist/index.js");
  const clientDistDir = path.resolve(__dirname, "client/dist");
  const isDev =
    process.argv.includes("--dev") ||
    (process.env.NODE_ENV !== "production" &&
      (process.env.npm_lifecycle_event === "dev" ||
        !fs.existsSync(distServerEntry) ||
        !fs.existsSync(path.join(clientDistDir, "index.html"))));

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

    const running = await startServer(port, {
      host,
      fallbackHandler: (req: IncomingMessage, res: ServerResponse): void => {
        vite.middlewares(req, res);
      },
      onClose: () => vite.close(),
    });

    console.log(
      `${getServerBanner()} (Vite dev + /ws) on http://${host}:${running.port}`,
    );

    const shutdown = (): void => {
      void running.close().finally(() => {
        process.exit(0);
      });
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    return;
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

  const shutdown = (): void => {
    void running.close().finally(() => {
      process.exit(0);
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

void main().catch((err: unknown) => {
  console.error("Failed to start unified Critter Siege server:", err);
  process.exitCode = 1;
});
