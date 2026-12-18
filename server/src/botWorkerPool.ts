import { Worker, isMainThread, parentPort } from "node:worker_threads";
import {
  SdfWorld,
  buildSafeBotFallbackFire,
  planBotTurn,
  type BotDifficulty,
  type BotPlan,
  type MatchState,
} from "@critter/shared";

interface BotPlanTaskRequest {
  taskId: number;
  match: MatchState;
  botCritterId: string;
  difficulty?: BotDifficulty;
  carveRev?: number;
}

interface BotPlanTaskResponse {
  taskId: number;
  plan: BotPlan | null;
}

/** Default number of concurrent match worlds kept in each bot worker's LRU cache. */
export const DEFAULT_WORKER_WORLD_CACHE_SIZE = 4;

/** Default maximum queued bot-planning tasks before falling back immediately. */
export const DEFAULT_MAX_BOT_QUEUE_SIZE = 32;

/** Default per-task execution timeout in ms before terminating a hung worker and falling back. */
export const DEFAULT_BOT_TASK_TIMEOUT_MS = 15_000;

/** Default maximum number of replacement worker respawns within the sliding restart window. */
export const DEFAULT_MAX_WORKER_RESTARTS = 6;

/** Default sliding-window duration (10 minutes) for bounding worker crash restarts. */
export const DEFAULT_WORKER_RESTART_WINDOW_MS = 10 * 60_000;

/** Default delay in ms before spawning a replacement worker after a crash. */
export const DEFAULT_WORKER_RESPAWN_DELAY_MS = 150;

/** Single cached SDF world entry keyed by match identity. */
export interface CachedWorkerWorldEntry {
  world: SdfWorld;
  appliedCarveCount: number;
  appliedCarveRev?: number;
}

/** Cached SDF island state maintained inside a bot worker thread across turns (LRU up to 4 worlds). */
export interface CachedWorkerWorldState {
  worldKey: string | null;
  world: SdfWorld | null;
  appliedCarveCount: number;
  appliedCarveRev?: number;
  entries?: Map<string, CachedWorkerWorldEntry>;
  maxEntries?: number;
}

/** Optional hardening and lifecycle tuning parameters for BotWorkerPool. */
export interface BotWorkerPoolOptions {
  maxQueueSize?: number;
  taskTimeoutMs?: number;
  queueTimeoutMs?: number;
  maxWorkerRestarts?: number;
  restartWindowMs?: number;
  respawnDelayMs?: number;
}

/**
 * Reuse a cached `SdfWorld` across turns of active matches (4-world LRU) and apply only newly
 * appended `carveLog` entries, avoiding regenerating 716,800 SDF voxels on every bot turn.
 * Tracks monotonic `carveRev` so compacted carve logs trigger a clean rebuild instead of silent drift.
 */
export function syncCachedWorkerWorld(
  cache: CachedWorkerWorldState,
  match: Pick<MatchState, "matchId" | "seed" | "theme" | "mapScale" | "carveLog"> &
    Partial<Pick<MatchState, "mode" | "gauntlet">>,
  carveRev?: number,
): SdfWorld {
  const maxEntries = Math.max(
    1,
    cache.maxEntries ?? DEFAULT_WORKER_WORLD_CACHE_SIZE,
  );
  const entries = cache.entries ?? (cache.entries = new Map());
  const gauntletStage =
    match.mode === "gauntlet" && match.gauntlet ? match.gauntlet.stageIndex : 1;
  const effectiveSeed =
    match.mode === "gauntlet" && gauntletStage > 1
      ? match.seed + gauntletStage * 7919
      : match.seed;
  const nextKey = `${match.matchId}:${effectiveSeed}:${match.theme}:${match.mapScale}`;

  const existing = entries.get(nextKey);
  const canApplyIncrementally = (() => {
    if (!existing) {
      return false;
    }
    if (carveRev !== undefined) {
      if (existing.appliedCarveRev === undefined) {
        return false;
      }
      if (carveRev < existing.appliedCarveRev) {
        return false;
      }
      const revDelta = carveRev - existing.appliedCarveRev;
      // If carveLog was compacted, log length delta will not match revDelta -> rebuild cleanly
      return match.carveLog.length === existing.appliedCarveCount + revDelta;
    }
    return match.carveLog.length >= existing.appliedCarveCount;
  })();

  if (existing && canApplyIncrementally) {
    for (let i = existing.appliedCarveCount; i < match.carveLog.length; i++) {
      const op = match.carveLog[i];
      if (op) {
        existing.world.applyCarve(op);
      }
    }
    existing.appliedCarveCount = match.carveLog.length;
    if (carveRev !== undefined) {
      existing.appliedCarveRev = carveRev;
    }
    // Refresh LRU recency
    entries.delete(nextKey);
    entries.set(nextKey, existing);
    cache.worldKey = nextKey;
    cache.world = existing.world;
    cache.appliedCarveCount = existing.appliedCarveCount;
    if (carveRev !== undefined) {
      cache.appliedCarveRev = carveRev;
    }
    return existing.world;
  }

  const freshWorld = new SdfWorld(effectiveSeed, match.theme, match.mapScale);
  for (const op of match.carveLog) {
    freshWorld.applyCarve(op);
  }
  const freshEntry: CachedWorkerWorldEntry = {
    world: freshWorld,
    appliedCarveCount: match.carveLog.length,
    ...(carveRev !== undefined ? { appliedCarveRev: carveRev } : {}),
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
  if (carveRev !== undefined) {
    cache.appliedCarveRev = carveRev;
  }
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
      const world = syncCachedWorkerWorld(workerCache, msg.match, msg.carveRev);
      const plan = planBotTurn(
        msg.match,
        world,
        msg.botCritterId,
        msg.difficulty ?? "tactical",
      );
      const response: BotPlanTaskResponse = {
        taskId: msg.taskId,
        plan,
      };
      port.postMessage(response);
    } catch (err: unknown) {
      console.error("[BotWorker] Failed to plan bot turn:", err);
      workerCache.worldKey = null;
      workerCache.world = null;
      workerCache.appliedCarveCount = 0;
      delete workerCache.appliedCarveRev;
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
  private readonly queueTimeoutMs: number;
  private readonly maxWorkerRestarts: number;
  private readonly restartWindowMs: number;
  private readonly respawnDelayMs: number;
  private readonly workerFactory?: () => BotWorkerLike;
  private readonly workerUrl: URL;
  private readonly restartTimestamps: number[] = [];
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
    this.queueTimeoutMs = Math.max(
      20,
      options?.queueTimeoutMs ?? Math.max(this.taskTimeoutMs * 2, 30_000),
    );
    this.maxWorkerRestarts = Math.max(
      0,
      options?.maxWorkerRestarts ?? DEFAULT_MAX_WORKER_RESTARTS,
    );
    this.restartWindowMs = Math.max(
      100,
      options?.restartWindowMs ?? DEFAULT_WORKER_RESTART_WINDOW_MS,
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
      // Terminate any partially spawned workers and degrade to synchronous planBotTurn fallback
      // without setting disposed=true (which would force buildDisposedFallbackPlan).
      for (const worker of this.workers) {
        this.terminateWorkerSafe(worker);
      }
      this.workers.length = 0;
      this.idleWorkers.length = 0;
      this.workerAvailable = false;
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
    difficulty: BotDifficulty = "tactical",
  ): Promise<BotPlan> {
    if (this.disposed) {
      return Promise.resolve(buildDisposedFallbackPlan(match, botCritterId));
    }
    if (!this.isWorkerEnabled()) {
      return Promise.resolve(
        planBotTurn(match, fallbackWorld, botCritterId, difficulty),
      );
    }

    const idleWorker = this.idleWorkers.pop();
    if (!idleWorker && this.queue.length >= this.maxQueueSize) {
      return Promise.resolve(
        planBotTurn(match, fallbackWorld, botCritterId, difficulty),
      );
    }

    const taskId = this.nextTaskId++;
    return new Promise<BotPlan>((resolve) => {
      const task: PendingTask = {
        request: {
          taskId,
          match,
          botCritterId,
          difficulty,
          carveRev: fallbackWorld.carveRev,
        },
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
          resolve(planBotTurn(match, fallbackWorld, botCritterId, difficulty));
        },
      };

      if (idleWorker) {
        this.dispatchToWorker(idleWorker, task);
      } else {
        task.timeout = setTimeout(() => {
          this.handleTaskTimeout(task);
        }, this.queueTimeoutMs);
        task.timeout.unref?.();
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
      this.workers.length + this.respawnTimers.size >= this.targetPoolSize
    ) {
      return;
    }
    const now = Date.now();
    const cutoff = now - this.restartWindowMs;
    while (
      this.restartTimestamps.length > 0 &&
      (this.restartTimestamps[0] ?? 0) < cutoff
    ) {
      this.restartTimestamps.shift();
    }
    if (this.restartTimestamps.length >= this.maxWorkerRestarts) {
      return;
    }
    this.restartTimestamps.push(now);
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
    if (task.timeout !== null) {
      clearTimeout(task.timeout);
      task.timeout = null;
    }
    task.timeout = setTimeout(() => {
      this.handleTaskTimeout(task);
    }, this.taskTimeoutMs);
    task.timeout.unref?.();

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
    const expectedTaskId = this.workerToTaskId.get(worker);
    if (expectedTaskId === undefined || res.taskId !== expectedTaskId) {
      return;
    }
    this.workerToTaskId.delete(worker);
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
    } else if (!this.idleWorkers.includes(worker)) {
      this.idleWorkers.push(worker);
    }
  }

  private resolveStrandedStaggered(tasks: PendingTask[]): void {
    if (tasks.length === 0) {
      return;
    }
    let idx = 0;
    const step = (): void => {
      const task = tasks[idx];
      idx += 1;
      if (task) {
        task.resolve(null);
      }
      if (idx < tasks.length) {
        const handle = setImmediate(step);
        handle.unref?.();
      }
    };
    const handle = setImmediate(step);
    handle.unref?.();
  }

  private removeBrokenWorker(worker: BotWorkerLike): void {
    if (this.brokenWorkers.has(worker)) {
      return;
    }
    this.brokenWorkers.add(worker);
    this.terminateWorkerSafe(worker);

    const activeTaskId = this.workerToTaskId.get(worker);
    let brokenActiveTask: PendingTask | null = null;
    if (activeTaskId !== undefined) {
      this.workerToTaskId.delete(worker);
      const pending = this.inflight.get(activeTaskId);
      if (pending) {
        this.inflight.delete(activeTaskId);
        brokenActiveTask = pending;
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
      const stranded: PendingTask[] = [];
      if (brokenActiveTask) {
        stranded.push(brokenActiveTask);
      }
      for (const [, pending] of this.inflight) {
        stranded.push(pending);
      }
      this.inflight.clear();
      for (const queued of this.queue) {
        stranded.push(queued);
      }
      this.queue.length = 0;
      this.resolveStrandedStaggered(stranded);
    } else {
      if (brokenActiveTask) {
        brokenActiveTask.resolve(null);
      }
      this.drainQueue();
    }

    this.scheduleWorkerRespawn();
  }
}
