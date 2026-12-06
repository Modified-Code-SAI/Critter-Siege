import { describe, expect, it } from "vitest";
import { MatchEngine } from "@critter/shared";
import {
  BotWorkerPool,
  syncCachedWorkerWorld,
  type BotWorkerLike,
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

  it("resolves in-flight task via fallback when 1 of 2 workers crashes and keeps healthy worker serving queued tasks", async () => {
    interface FakeWorkerControl {
      worker: BotWorkerLike;
      triggerError: () => void;
      respondLatest: (taskId: number) => void;
      postedTaskIds: number[];
    }

    const controls: FakeWorkerControl[] = [];
    const factory = (): BotWorkerLike => {
      let onMsg: ((res: { taskId: number; plan: null }) => void) | null = null;
      let onErr: ((err: Error) => void) | null = null;
      const postedTaskIds: number[] = [];
      const worker: BotWorkerLike = {
        postMessage: (val: unknown) => {
          const req = val as { taskId: number };
          postedTaskIds.push(req.taskId);
        },
        terminate: () => Promise.resolve(0),
        on(event, listener) {
          if (event === "message") {
            onMsg = listener as (res: { taskId: number; plan: null }) => void;
          } else if (event === "error") {
            onErr = listener as (err: Error) => void;
          }
          return worker;
        },
      };
      controls.push({
        worker,
        postedTaskIds,
        triggerError: () => onErr?.(new Error("worker crash")),
        respondLatest: (taskId: number) => onMsg?.({ taskId, plan: null }),
      });
      return worker;
    };

    const engine = new MatchEngine({
      matchId: "pool-crash-test",
      seed: 101,
      theme: "emerald_spire",
      mode: "ffa",
      players: [
        { id: "bot-1", name: "Bot", species: "mole", isBot: true },
        { id: "p2", name: "Rival", species: "badger", isBot: false },
      ],
    });
    const snap = engine.getSnapshot();

    const pool = new BotWorkerPool(2, factory);
    expect(pool.isWorkerEnabled()).toBe(true);
    expect(controls.length).toBe(2);

    const p1 = pool.planTurnAsync(snap, "bot-1", engine.world);
    const p2 = pool.planTurnAsync(snap, "bot-1", engine.world);
    const p3 = pool.planTurnAsync(snap, "bot-1", engine.world);

    const w0 = controls[0];
    const w1 = controls[1];
    expect(w0).toBeDefined();
    expect(w1).toBeDefined();
    if (!w0 || !w1) return;

    // Crash worker 1 while worker 0 is still healthy
    w1.triggerError();
    const res1 = await p1;
    expect(res1.gadgetId).toBeTruthy();

    // Healthy worker 0 finishes its current task, then drains queued p3
    const firstIdOnW0 = w0.postedTaskIds[0];
    expect(firstIdOnW0).toBeDefined();
    if (firstIdOnW0 === undefined) return;
    w0.respondLatest(firstIdOnW0);
    const res2 = await p2;
    expect(res2.gadgetId).toBeTruthy();

    const secondIdOnW0 = w0.postedTaskIds[1];
    expect(secondIdOnW0).toBeDefined();
    if (secondIdOnW0 === undefined) return;
    w0.respondLatest(secondIdOnW0);
    const res3 = await p3;
    expect(res3.gadgetId).toBeTruthy();

    pool.dispose();
  });
});
