import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  RunningServer,
  StartServerOptions,
} from "./server/src/index.js";

interface ServerModule {
  PROTOCOL_VERSION?: number;
  startServer: (
    port: number,
    options?: StartServerOptions,
  ) => Promise<RunningServer>;
  getServerBanner: () => string;
  createStaticClientHandler: (
    clientDistDir: string,
  ) => (req: IncomingMessage, res: ServerResponse) => void;
  parseListenPort: (rawPort: string | undefined, fallback?: number) => number;
  registerGracefulShutdown: (
    running: Pick<RunningServer, "close">,
    forceExitTimeoutMs?: number,
  ) => () => void;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main(): Promise<void> {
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
    const [serverMod, { createServer: createViteServer }] = await Promise.all([
      import("./server/src/index.js") as Promise<ServerModule>,
      import("vite"),
    ]);
    const port = serverMod.parseListenPort(process.env.PORT, 3000);

    const vite = await createViteServer({
      configFile: path.resolve(__dirname, "client/vite.config.ts"),
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        allowedHosts: true,
      },
      appType: "spa",
    });

    let running: RunningServer;
    try {
      running = await serverMod.startServer(port, {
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

    const protoLabel =
      serverMod.PROTOCOL_VERSION !== undefined
        ? `, protocol v${serverMod.PROTOCOL_VERSION}`
        : "";
    console.log(
      `${serverMod.getServerBanner()} (Vite dev + /ws${protoLabel}) on http://${host}:${running.port}`,
    );

    serverMod.registerGracefulShutdown(running);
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

  const serverMod = (await import("./server/dist/index.js")) as ServerModule;
  const port = serverMod.parseListenPort(process.env.PORT, 3000);

  const running = await serverMod.startServer(port, {
    host,
    fallbackHandler: serverMod.createStaticClientHandler(clientDistDir),
  });

  const protoLabel =
    serverMod.PROTOCOL_VERSION !== undefined
      ? `, protocol v${serverMod.PROTOCOL_VERSION}`
      : "";
  console.log(
    `${serverMod.getServerBanner()} (production + /ws${protoLabel}) on http://${host}:${running.port}`,
  );

  serverMod.registerGracefulShutdown(running);
}

void main().catch((err: unknown) => {
  console.error("Failed to start unified Critter Siege server:", err);
  process.exitCode = 1;
});
