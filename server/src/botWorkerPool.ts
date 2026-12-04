import { Worker, isMainThread, parentPort } from "node:worker_threads";
import {
  SdfWorld,
  planBotTurn,
  type BotPlan,
  type MatchState,
} from "@critter/shared";

interface BotPlanTaskRequest {
  taskId: number;
  match: MatchState;
  botCritterId: string;
}

interface BotPlanTaskResponse {
  taskId: number;
  plan: BotPlan | null;
}

/** Cached SDF island state maintained inside a bot worker thread across turns of the same match. */
export interface CachedWorkerWorldState {
  worldKey: string | null;
  world: SdfWorld | null;
  appliedCarveCount: number;
}

/**
 * Reuse a cached `SdfWorld` across turns of the same match and apply only newly appended
 * `carveLog` entries, avoiding regenerating 716,800 SDF voxels on every bot turn.
 */
export function syncCachedWorkerWorld(
  cache: CachedWorkerWorldState,
  match: Pick<MatchState, "matchId" | "seed" | "theme" | "mapScale" | "carveLog">,
): SdfWorld {
  const nextKey = `${match.matchId}:${match.seed}:${match.theme}:${match.mapScale}`;
  if (
    cache.world !== null &&
    cache.worldKey === nextKey &&
    match.carveLog.length >= cache.appliedCarveCount
  ) {
    for (let i = cache.appliedCarveCount; i < match.carveLog.length; i++) {
      const op = match.carveLog[i];
      if (op) {
        cache.world.applyCarve(op);
      }
    }
    cache.appliedCarveCount = match.carveLog.length;
    return cache.world;
  }

  const freshWorld = new SdfWorld(match.seed, match.theme, match.mapScale);
  for (const op of match.carveLog) {
    freshWorld.applyCarve(op);
  }
  cache.worldKey = nextKey;
  cache.world = freshWorld;
  cache.appliedCarveCount = match.carveLog.length;
  return freshWorld;
}

if (!isMainThread && parentPort) {
  const port = parentPort;
  const workerCache: CachedWorkerWorldState = {
    worldKey: null,
    world: null,
    appliedCarveCount: 0,
  };
  port.on("message", (msg: BotPlanTaskRequest) => {
    try {
      const world = syncCachedWorkerWorld(workerCache, msg.match);
      const plan = planBotTurn(msg.match, world, msg.botCritterId);
      const response: BotPlanTaskResponse = {
        taskId: msg.taskId,
        plan,
      };
      port.postMessage(response);
    } catch {
      workerCache.worldKey = null;
      workerCache.world = null;
      workerCache.appliedCarveCount = 0;
      port.postMessage({
        taskId: msg.taskId,
        plan: null,
      } satisfies BotPlanTaskResponse);
    }
  });
}

interface PendingTask {
  request: BotPlanTaskRequest;
  resolve: (plan: BotPlan | null) => void;
}

/**
 * Bounded worker_threads pool for offloading CPU-heavy ballistic raymarching in `planBotTurn`
 * off the authoritative RoomManager event loop. Automatically falls back to synchronous
 * planning during Vitest or uncompiled tsx watch sessions.
 */
export class BotWorkerPool {
  private readonly workers: Worker[] = [];
  private readonly idleWorkers: Worker[] = [];
  private readonly queue: PendingTask[] = [];
  private readonly inflight = new Map<number, PendingTask>();
  private nextTaskId = 1;
  private disposed = false;
  private workerAvailable = false;

  public constructor(poolSize = 2) {
    if (process.env.VITEST === "true" || process.env.NODE_ENV === "test") {
      return;
    }
    const clampedSize = Math.max(1, Math.min(4, poolSize));
    const workerUrl = new URL(import.meta.url);
    if (!workerUrl.pathname.endsWith(".js")) {
      return;
    }
    try {
      for (let i = 0; i < clampedSize; i++) {
        const worker = new Worker(workerUrl);
        worker.unref();
        worker.on("message", (res: BotPlanTaskResponse) => {
          this.handleWorkerResponse(worker, res);
        });
        worker.on("error", () => {
          this.removeBrokenWorker(worker);
        });
        this.workers.push(worker);
        this.idleWorkers.push(worker);
      }
      this.workerAvailable = this.workers.length > 0;
    } catch {
      this.dispose();
    }
  }

  /** Whether background worker_threads are active for off-thread bot planning. */
  public isWorkerEnabled(): boolean {
    return !this.disposed && this.workerAvailable && this.workers.length > 0;
  }

  public planTurnAsync(
    match: MatchState,
    botCritterId: string,
    fallbackWorld: SdfWorld,
  ): Promise<BotPlan> {
    if (!this.isWorkerEnabled()) {
      return Promise.resolve(planBotTurn(match, fallbackWorld, botCritterId));
    }

    const taskId = this.nextTaskId++;
    return new Promise<BotPlan>((resolve) => {
      const task: PendingTask = {
        request: { taskId, match, botCritterId },
        resolve: (plan) => {
          resolve(plan ?? planBotTurn(match, fallbackWorld, botCritterId));
        },
      };
      const worker = this.idleWorkers.pop();
      if (worker) {
        this.inflight.set(taskId, task);
        worker.postMessage(task.request);
      } else {
        this.queue.push(task);
      }
    });
  }

  public dispose(): void {
    this.disposed = true;
    this.workerAvailable = false;
    this.idleWorkers.length = 0;
    for (const [, pending] of this.inflight) {
      pending.resolve(null);
    }
    this.inflight.clear();
    for (const queued of this.queue) {
      queued.resolve(null);
    }
    this.queue.length = 0;
    for (const worker of this.workers) {
      void worker.terminate();
    }
    this.workers.length = 0;
  }

  private handleWorkerResponse(worker: Worker, res: BotPlanTaskResponse): void {
    const pending = this.inflight.get(res.taskId);
    if (pending) {
      this.inflight.delete(res.taskId);
      pending.resolve(res.plan);
    }
    if (this.disposed) {
      return;
    }
    const next = this.queue.shift();
    if (next) {
      this.inflight.set(next.request.taskId, next);
      worker.postMessage(next.request);
    } else {
      this.idleWorkers.push(worker);
    }
  }

  private removeBrokenWorker(worker: Worker): void {
    const idx = this.workers.indexOf(worker);
    if (idx !== -1) {
      this.workers.splice(idx, 1);
    }
    const idleIdx = this.idleWorkers.indexOf(worker);
    if (idleIdx !== -1) {
      this.idleWorkers.splice(idleIdx, 1);
    }
    if (this.workers.length === 0) {
      this.workerAvailable = false;
      for (const [, pending] of this.inflight) {
        pending.resolve(null);
      }
      this.inflight.clear();
    }
  }
}
