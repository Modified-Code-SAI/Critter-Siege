import {
  SdfWorld,
  meshChunkSurfaceNets,
  type CarveOp,
  type MapScale,
  type ThemeId,
} from "@critter/shared";
import type {
  SerializedChunkMesh,
  TerrainWorkerRequest,
  TerrainWorkerResponse,
} from "./terrainMeshWorker.js";

interface PendingWorkerEntry {
  epoch: number;
  resolve: (chunks: SerializedChunkMesh[]) => void;
  fallback: () => SerializedChunkMesh[];
}

/**
 * Offloads dirty-chunk Surface Nets polygonization to `terrainMeshWorker.ts` using zero-copy
 * Transferable Float32Array/Uint32Array buffers, with automatic synchronous fallback in headless tests
 * or if a runtime Worker error occurs.
 */
export class TerrainMeshWorkerClient {
  private worker: Worker | null = null;
  private epoch = 0;
  private nextRequestId = 1;
  private readonly pending = new Map<number, PendingWorkerEntry>();

  public constructor() {
    if (typeof Worker !== "undefined") {
      try {
        this.worker = new Worker(
          new URL("./terrainMeshWorker.ts", import.meta.url),
          { type: "module" },
        );
        this.worker.onmessage = (
          ev: MessageEvent<TerrainWorkerResponse>,
        ): void => {
          const data = ev.data;
          const entry = this.pending.get(data.requestId);
          if (!entry) {
            return;
          }
          this.pending.delete(data.requestId);
          if (data.epoch === this.epoch) {
            entry.resolve(data.chunks);
          } else {
            entry.resolve([]);
          }
        };
        this.worker.onerror = (): void => {
          this.fallbackToSync();
        };
      } catch {
        this.worker = null;
      }
    }
  }

  /** Return true when a live dedicated Web Worker is available for off-thread Surface Nets meshing. */
  public hasActiveWorker(): boolean {
    return this.worker !== null;
  }

  public initWorld(
    seed: number,
    theme: ThemeId,
    mapScale: MapScale,
    carveLog: readonly CarveOp[] = [],
  ): void {
    this.epoch += 1;
    this.flushPendingEmpty();
    if (!this.worker) {
      return;
    }
    const msg: TerrainWorkerRequest = {
      type: "INIT_WORLD",
      epoch: this.epoch,
      seed,
      theme,
      mapScale,
      carveLog: carveLog.slice(),
    };
    this.worker.postMessage(msg);
  }

  public applyCarveAsync(
    op: CarveOp,
    syncFallbackWorld: SdfWorld,
    dirtyKeysHint?: readonly string[],
  ): Promise<SerializedChunkMesh[]> {
    const activeWorker = this.worker;
    if (!activeWorker) {
      const keys = dirtyKeysHint ?? syncFallbackWorld.applyCarve(op);
      return Promise.resolve(this.meshSyncFromKeys(syncFallbackWorld, keys));
    }
    const requestId = this.nextRequestId++;
    const epoch = this.epoch;
    return new Promise<SerializedChunkMesh[]>((resolve) => {
      this.pending.set(requestId, {
        epoch,
        resolve,
        fallback: () => {
          const keys = dirtyKeysHint ?? syncFallbackWorld.applyCarve(op);
          return this.meshSyncFromKeys(syncFallbackWorld, keys);
        },
      });
      const msg: TerrainWorkerRequest = {
        type: "APPLY_CARVE",
        epoch,
        requestId,
        op,
      };
      activeWorker.postMessage(msg);
    });
  }

  public applyCarvesAsync(
    ops: readonly CarveOp[],
    syncFallbackWorld: SdfWorld,
    dirtyKeysHint?: readonly string[],
  ): Promise<SerializedChunkMesh[]> {
    if (ops.length === 0) {
      return Promise.resolve([]);
    }
    const activeWorker = this.worker;
    if (!activeWorker) {
      if (dirtyKeysHint) {
        return Promise.resolve(
          this.meshSyncFromKeys(syncFallbackWorld, dirtyKeysHint),
        );
      }
      const dirty = new Set<string>();
      for (const op of ops) {
        for (const key of syncFallbackWorld.applyCarve(op)) {
          dirty.add(key);
        }
      }
      return Promise.resolve(
        this.meshSyncFromKeys(syncFallbackWorld, Array.from(dirty)),
      );
    }

    const requestId = this.nextRequestId++;
    const epoch = this.epoch;
    return new Promise<SerializedChunkMesh[]>((resolve) => {
      this.pending.set(requestId, {
        epoch,
        resolve,
        fallback: () => {
          if (dirtyKeysHint) {
            return this.meshSyncFromKeys(syncFallbackWorld, dirtyKeysHint);
          }
          const dirty = new Set<string>();
          for (const op of ops) {
            for (const key of syncFallbackWorld.applyCarve(op)) {
              dirty.add(key);
            }
          }
          return this.meshSyncFromKeys(syncFallbackWorld, Array.from(dirty));
        },
      });
      const msg: TerrainWorkerRequest = {
        type: "APPLY_CARVES",
        epoch,
        requestId,
        ops: ops.slice(),
      };
      activeWorker.postMessage(msg);
    });
  }

  public dispose(): void {
    this.epoch += 1;
    this.flushPendingEmpty();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  private fallbackToSync(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    const entries = Array.from(this.pending.values());
    this.pending.clear();
    for (const entry of entries) {
      if (entry.epoch === this.epoch) {
        entry.resolve(entry.fallback());
      } else {
        entry.resolve([]);
      }
    }
  }

  private flushPendingEmpty(): void {
    for (const [, entry] of this.pending) {
      entry.resolve([]);
    }
    this.pending.clear();
  }

  private meshSyncFromKeys(
    world: SdfWorld,
    keys: readonly string[],
  ): SerializedChunkMesh[] {
    const uniqueKeys = new Set<string>(keys);
    const out: SerializedChunkMesh[] = [];
    for (const key of uniqueKeys) {
      const parts = key.split(",");
      if (parts.length !== 3) {
        continue;
      }
      const cx = Number(parts[0]);
      const cy = Number(parts[1]);
      const cz = Number(parts[2]);
      if (!Number.isInteger(cx) || !Number.isInteger(cy) || !Number.isInteger(cz)) {
        continue;
      }
      out.push({
        key,
        cx,
        cy,
        cz,
        mesh: meshChunkSurfaceNets(world, cx, cy, cz),
      });
    }
    return out;
  }
}
