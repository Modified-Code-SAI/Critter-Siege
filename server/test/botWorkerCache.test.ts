import { describe, expect, it } from "vitest";
import {
  BotWorkerPool,
  syncCachedWorkerWorld,
  type CachedWorkerWorldState,
} from "../src/botWorkerPool.js";

describe("BotWorkerPool incremental SdfWorld cache", () => {
  it("reuses cached SdfWorld across turns of the same match and rebuilds when match key changes", () => {
    const cache: CachedWorkerWorldState = {
      worldKey: null,
      world: null,
      appliedCarveCount: 0,
    };
    const baseMatch = {
      matchId: "room-cache-test",
      seed: 404,
      theme: "emerald_spire" as const,
      mapScale: "duel" as const,
      carveLog: [],
    };

    const first = syncCachedWorkerWorld(cache, baseMatch);
    expect(cache.appliedCarveCount).toBe(0);

    const second = syncCachedWorkerWorld(cache, {
      ...baseMatch,
      carveLog: [
        {
          center: { x: first.centerX, y: 10, z: first.centerZ },
          radius: 3.0,
          shape: "sphere",
        },
      ],
    });
    expect(second).toBe(first);
    expect(cache.appliedCarveCount).toBe(1);

    const rebuilt = syncCachedWorkerWorld(cache, {
      ...baseMatch,
      matchId: "room-cache-test-2",
      carveLog: [],
    });
    expect(rebuilt).not.toBe(first);
    expect(cache.appliedCarveCount).toBe(0);
  });

  it("cleanly disposes BotWorkerPool in test mode", () => {
    const pool = new BotWorkerPool(2);
    expect(pool.isWorkerEnabled()).toBe(false);
    expect(() => pool.dispose()).not.toThrow();
  });
});
