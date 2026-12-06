import { Worker, isMainThread, parentPort } from "node:worker_threads";
import {
  SdfWorld,
  buildSafeBotFallbackFire,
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

/** Default number of concurrent match worlds kept in each bot worker's LRU cache. */
export const DEFAULT_WORKER_WORLD_CACHE_SIZE = 4;

/** Default maximum queued bot-planning tasks before falling back immediately. */
export const DEFAULT_MAX_BOT_QUEUE_SIZE = 32;

/** Default per-task timeout in ms before terminating a hung worker and falling back. */
export const DEFAULT_BOT_TASK_TIMEOUT_MS = 15_000;

/** Default maximum number of replacement worker respawns per pool instance. */
export const DEFAULT_MAX_WORKER_RESTARTS = 6;

/** Default delay in ms before spawning a replacement worker after a crash. */
export const DEFAULT_WORKER_RESPAWN_DELAY_MS = 150;

/** Single cached SDF world entry keyed by match identity. */
export interface CachedWorkerWorldEntry {
  world: SdfWorld;
  appliedCarveCount: number;
}

/** Cached SDF island state maintained inside a bot worker thread across turns (LRU up to 4 worlds). */
export interface CachedWorkerWorldState {
  worldKey: string | null;
  world: SdfWorld | null;
  appliedCarveCount: number;
  entries?: Map<string, CachedWorkerWorldEntry>;
  maxEntries?: number;
}

/** Optional hardening and lifecycle tuning parameters for BotWorkerPool. */
export interface BotWorkerPoolOptions {
  maxQueueSize?: number;
  taskTimeoutMs?: number;
  maxWorkerRestarts?: number;
  respawnDelayMs?: number;
}

/**
 * Reuse a cached `SdfWorld` across turns of active matches (4-world LRU) and apply only newly
 * appended `carveLog` entries, avoiding regenerating 716,800 SDF voxels on every bot turn.
 */
export function syncCachedWorkerWorld(
  cache: CachedWorkerWorldState,
  match: Pick<MatchState, "matchId" | "seed" | "theme" | "mapScale" | "carveLog">,
): SdfWorld {
  const maxEntries = Math.max(
    1,
    cache.maxEntries ?? DEFAULT_WORKER_WORLD_CACHE_SIZE,
  );
  const entries = cache.entries ?? (cache.entries = new Map());
  const nextKey = `${match.matchId}:${match.seed}:${match.theme}:${match.mapScale}`;

  const existing = entries.get(nextKey);
  if (existing && match.carveLog.length >= existing.appliedCarveCount) {
    for (let i = existing.appliedCarveCount; i < match.carveLog.length; i++) {
      const op = match.carveLog[i];
      if (op) {
        existing.world.applyCarve(op);
      }
    }
    existing.appliedCarveCount = match.carveLog.length;
    // Refresh LRU recency
    entries.delete(nextKey);
    entries.set(nextKey, existing);
    cache.worldKey = nextKey;
    cache.world = existing.world;
    cache.appliedCarveCount = existing.appliedCarveCount;
    return existing.world;
  }

  const freshWorld = new SdfWorld(match.seed, match.theme, match.mapScale);
  for (const op of match.carveLog) {
    freshWorld.applyCarve(op);
  }
  const freshEntry: CachedWorkerWorldEntry = {
    world: freshWorld,
    appliedCarveCount: match.carveLog.length,
  };
  entries.delete(nextKey);
  entries.set(nextKey, freshEntry);
  while (entries.size > maxEntries) {
    const oldestKey = entries.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    entries.delete(oldestKey);
  }

  cache.worldKey = nextKey;
  cache.world = freshWorld;
  cache.appliedCarveCount = match.carveLog.length;
  return freshWorld;
}

function buildDisposedFallbackPlan(
  match: MatchState,
  botCritterId: string,
): BotPlan {
  const bot = match.critters.find((c) => c.id === botCritterId);
  const safeFire = buildSafeBotFallbackFire();
  return {
    moveTarget: bot ? { ...bot.position } : { x: 0, y: 0, z: 0 },
    gadgetId: safeFire.gadgetId,
    direction: safeFire.direction,
    power: safeFire.power,
  };
}

if (!isMainThread && parentPort) {
  const port = parentPort;
  const workerCache: CachedWorkerWorldState = {
    worldKey: null,
    world: null,
    appliedCarveCount: 0,
    entries: new Map(),
    maxEntries: DEFAULT_WORKER_WORLD_CACHE_SIZE,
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
      workerCache.entries?.clear();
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
  settled: boolean;
  timeout: ReturnType<typeof setTimeout> | null;
}

/** Minimal Worker-compatible handle for BotWorkerPool (enables deterministic unit testing). */
export interface BotWorkerLike {
  postMessage(value: unknown): void;
  terminate(): Promise<number>;
  unref?: () => void;
  on(event: "message", listener: (res: BotPlanTaskResponse) => void): unknown;
  on(event: "error", listener: (err: Error) => void): unknown;
  on(event: "exit", listener: (code: number) => void): unknown;
}

/**
 * Bounded worker_threads pool for offloading CPU-heavy ballistic raymarching in `planBotTurn`
 * off the authoritative RoomManager event loop. Automatically falls back to synchronous
 * planning during Vitest or uncompiled tsx watch sessions.
 */
export class BotWorkerPool {
  private readonly workers: BotWorkerLike[] = [];
  private readonly idleWorkers: BotWorkerLike[] = [];
  private readonly queue: PendingTask[] = [];
  private readonly inflight = new Map<number, PendingTask>();
  private readonly workerToTaskId = new Map<BotWorkerLike, number>();
  private readonly brokenWorkers = new WeakSet<BotWorkerLike>();
  private readonly respawnTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly targetPoolSize: number;
  private readonly maxQueueSize: number;
  private readonly taskTimeoutMs: number;
  private readonly maxWorkerRestarts: number;
  private readonly respawnDelayMs: number;
  private readonly workerFactory?: () => BotWorkerLike;
  private readonly workerUrl: URL;
  private workerRestarts = 0;
  private nextTaskId = 1;
  private disposed = false;
  private workerAvailable = false;

  public constructor(
    poolSize = 2,
    workerFactory?: () => BotWorkerLike,
    options?: BotWorkerPoolOptions,
  ) {
    this.targetPoolSize = Math.max(1, Math.min(4, poolSize));
    this.maxQueueSize = Math.max(
      1,
      options?.maxQueueSize ?? DEFAULT_MAX_BOT_QUEUE_SIZE,
    );
    this.taskTimeoutMs = Math.max(
      20,
      options?.taskTimeoutMs ?? DEFAULT_BOT_TASK_TIMEOUT_MS,
    );
    this.maxWorkerRestarts = Math.max(
      0,
      options?.maxWorkerRestarts ?? DEFAULT_MAX_WORKER_RESTARTS,
    );
    this.respawnDelayMs = Math.max(
      0,
      options?.respawnDelayMs ?? DEFAULT_WORKER_RESPAWN_DELAY_MS,
    );
    if (workerFactory) {
      this.workerFactory = workerFactory;
    }
    this.workerUrl = new URL(import.meta.url);

    if (
      !workerFactory &&
      (process.env.VITEST === "true" || process.env.NODE_ENV === "test")
    ) {
      return;
    }
    if (!workerFactory && !this.workerUrl.pathname.endsWith(".js")) {
      return;
    }
    try {
      for (let i = 0; i < this.targetPoolSize; i++) {
        this.spawnWorker();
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
    if (this.disposed) {
      return Promise.resolve(buildDisposedFallbackPlan(match, botCritterId));
    }
    if (!this.isWorkerEnabled()) {
      return Promise.resolve(planBotTurn(match, fallbackWorld, botCritterId));
    }

    const idleWorker = this.idleWorkers.pop();
    if (!idleWorker && this.queue.length >= this.maxQueueSize) {
      return Promise.resolve(planBotTurn(match, fallbackWorld, botCritterId));
    }

    const taskId = this.nextTaskId++;
    return new Promise<BotPlan>((resolve) => {
      const task: PendingTask = {
        request: { taskId, match, botCritterId },
        settled: false,
        timeout: null,
        resolve: (plan) => {
          if (task.settled) {
            return;
          }
          task.settled = true;
          if (task.timeout !== null) {
            clearTimeout(task.timeout);
            task.timeout = null;
          }
          if (plan !== null) {
            resolve(plan);
            return;
          }
          if (this.disposed) {
            resolve(buildDisposedFallbackPlan(match, botCritterId));
            return;
          }
          resolve(planBotTurn(match, fallbackWorld, botCritterId));
        },
      };

      task.timeout = setTimeout(() => {
        this.handleTaskTimeout(task);
      }, this.taskTimeoutMs);
      task.timeout.unref?.();

      if (idleWorker) {
        this.dispatchToWorker(idleWorker, task);
      } else {
        this.queue.push(task);
      }
    });
  }

  public dispose(): void {
    this.disposed = true;
    this.workerAvailable = false;
    for (const timer of this.respawnTimers) {
      clearTimeout(timer);
    }
    this.respawnTimers.clear();
    this.idleWorkers.length = 0;
    this.workerToTaskId.clear();
    for (const [, pending] of this.inflight) {
      pending.resolve(null);
    }
    this.inflight.clear();
    for (const queued of this.queue) {
      queued.resolve(null);
    }
    this.queue.length = 0;
    for (const worker of this.workers) {
      this.terminateWorkerSafe(worker);
    }
    this.workers.length = 0;
  }

  private spawnWorker(): BotWorkerLike {
    const worker: BotWorkerLike = this.workerFactory
      ? this.workerFactory()
      : new Worker(this.workerUrl);
    worker.unref?.();
    worker.on("message", (res: BotPlanTaskResponse) => {
      this.handleWorkerResponse(worker, res);
    });
    worker.on("error", () => {
      this.removeBrokenWorker(worker);
    });
    worker.on("exit", () => {
      if (!this.disposed) {
        this.removeBrokenWorker(worker);
      }
    });
    this.workers.push(worker);
    this.idleWorkers.push(worker);
    return worker;
  }

  private terminateWorkerSafe(worker: BotWorkerLike): void {
    try {
      void Promise.resolve(worker.terminate()).catch(() => 0);
    } catch {
      // Ignore worker termination errors
    }
  }

  private scheduleWorkerRespawn(): void {
    if (
      this.disposed ||
      this.workerRestarts >= this.maxWorkerRestarts ||
      this.workers.length + this.respawnTimers.size >= this.targetPoolSize
    ) {
      return;
    }
    this.workerRestarts += 1;
    const timer = setTimeout(() => {
      this.respawnTimers.delete(timer);
      if (this.disposed || this.workers.length >= this.targetPoolSize) {
        return;
      }
      try {
        this.spawnWorker();
        this.workerAvailable = this.workers.length > 0;
        this.drainQueue();
      } catch {
        // Leave pool degraded cleanly if replacement worker fails to start
      }
    }, this.respawnDelayMs);
    timer.unref?.();
    this.respawnTimers.add(timer);
  }

  private handleTaskTimeout(task: PendingTask): void {
    if (task.settled) {
      return;
    }
    const queueIdx = this.queue.indexOf(task);
    if (queueIdx !== -1) {
      this.queue.splice(queueIdx, 1);
      task.resolve(null);
      return;
    }

    const taskId = task.request.taskId;
    if (this.inflight.has(taskId)) {
      let hungWorker: BotWorkerLike | null = null;
      for (const [worker, activeId] of this.workerToTaskId.entries()) {
        if (activeId === taskId) {
          hungWorker = worker;
          break;
        }
      }
      if (hungWorker) {
        this.removeBrokenWorker(hungWorker);
      } else {
        this.inflight.delete(taskId);
        task.resolve(null);
      }
    }
  }

  private dispatchToWorker(worker: BotWorkerLike, task: PendingTask): void {
    this.inflight.set(task.request.taskId, task);
    this.workerToTaskId.set(worker, task.request.taskId);
    try {
      worker.postMessage(task.request);
    } catch {
      this.removeBrokenWorker(worker);
    }
  }

  private drainQueue(): void {
    while (!this.disposed && this.queue.length > 0 && this.idleWorkers.length > 0) {
      const worker = this.idleWorkers.pop();
      const next = this.queue.shift();
      if (worker && next) {
        this.dispatchToWorker(worker, next);
      }
    }
  }

  private handleWorkerResponse(
    worker: BotWorkerLike,
    res: BotPlanTaskResponse,
  ): void {
    if (this.workerToTaskId.get(worker) === res.taskId) {
      this.workerToTaskId.delete(worker);
    }
    const pending = this.inflight.get(res.taskId);
    if (pending) {
      this.inflight.delete(res.taskId);
      pending.resolve(res.plan);
    }
    if (this.disposed || !this.workers.includes(worker)) {
      return;
    }
    const next = this.queue.shift();
    if (next) {
      this.dispatchToWorker(worker, next);
    } else {
      this.idleWorkers.push(worker);
    }
  }

  private removeBrokenWorker(worker: BotWorkerLike): void {
    if (this.brokenWorkers.has(worker)) {
      return;
    }
    this.brokenWorkers.add(worker);
    this.terminateWorkerSafe(worker);

    const activeTaskId = this.workerToTaskId.get(worker);
    if (activeTaskId !== undefined) {
      this.workerToTaskId.delete(worker);
      const pending = this.inflight.get(activeTaskId);
      if (pending) {
        this.inflight.delete(activeTaskId);
        pending.resolve(null);
      }
    }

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
      this.workerToTaskId.clear();
      for (const [, pending] of this.inflight) {
        pending.resolve(null);
      }
      this.inflight.clear();
      for (const queued of this.queue) {
        queued.resolve(null);
      }
      this.queue.length = 0;
    } else {
      this.drainQueue();
    }

    this.scheduleWorkerRespawn();
  }
}
