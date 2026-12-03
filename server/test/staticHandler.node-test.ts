import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createStaticClientHandler, startServer } from "../src/index.js";

test("unified server serves static client SPA, byte ranges, and /health on single port", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "critter-node-test-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "index.html"),
      "<!doctype html><title>Critter Siege</title>",
    );
    fs.writeFileSync(path.join(tmpDir, "audio.mp3"), "abcdef0123456789");

    const server = await startServer(0, {
      host: "127.0.0.1",
      fallbackHandler: createStaticClientHandler(tmpDir),
    });

    try {
      const indexRes = await fetch(`http://127.0.0.1:${server.port}/`);
      assert.equal(indexRes.status, 200);
      assert.match(await indexRes.text(), /Critter Siege/);

      const rangeRes = await fetch(`http://127.0.0.1:${server.port}/audio.mp3`, {
        headers: { Range: "bytes=0-5" },
      });
      assert.equal(rangeRes.status, 206);
      assert.equal(await rangeRes.text(), "abcdef");

      const healthRes = await fetch(`http://127.0.0.1:${server.port}/health`);
      assert.equal(healthRes.status, 200);
      const body = (await healthRes.json()) as { ok: boolean; title: string };
      assert.deepEqual(body, { ok: true, title: "Critter Siege" });
    } finally {
      await server.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
