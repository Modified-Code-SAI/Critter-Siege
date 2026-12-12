import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: __dirname,
  base: process.env.VITE_BASE_PATH ?? "/",
  resolve: {
    alias: {
      "@critter/shared": path.resolve(__dirname, "../shared/src/index.ts"),
    },
  },
  server: {
    host: "0.0.0.0",
    port: 3000,
    allowedHosts: true,
    proxy: {
      "/ws": {
        target: "ws://localhost:3001",
        ws: true,
      },
      "/health": {
        target: "http://localhost:3001",
        changeOrigin: true,
      },
      "/api/rooms": {
        target: "http://localhost:3001",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: path.resolve(__dirname, "dist"),
    emptyOutDir: true,
    chunkSizeWarningLimit: 650,
    rollupOptions: {
      output: {
        manualChunks(id): string | undefined {
          if (id.includes("node_modules/three")) {
            return "vendor-three";
          }
          if (id.includes("/shared/src/")) {
            return "critter-shared";
          }
          if (id.includes("/client/src/audio/")) {
            return "critter-audio";
          }
          if (id.includes("/client/src/scene/vfx")) {
            return "critter-vfx";
          }
          if (id.includes("/client/src/scene/")) {
            return "critter-scene";
          }
          if (id.includes("/client/src/ui/")) {
            return "critter-ui";
          }
          return undefined;
        },
      },
    },
  },
});
