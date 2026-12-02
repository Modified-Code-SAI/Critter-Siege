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

/**
 * Offloads dirty-chunk Surface Nets polygonization to `terrainMeshWorker.ts` using zero-copy
 * Transferable Float32Array/Uint32Array buffers, with automatic synchronous fallback in headless tests.
 */
export class TerrainMeshWorkerClient {
  private worker: Worker | null = null;
  private epoch = 0;
  private nextRequestId = 1;
  private readonly pending = new Map<
    number,
    (chunks: SerializedChunkMesh[]) => void
  >();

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
          const resolver = this.pending.get(data.requestId);
          if (!resolver) {
            return;
          }
          this.pending.delete(data.requestId);
          if (data.epoch === this.epoch) {
            resolver(data.chunks);
          } else {
            resolver([]);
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
      this.pending.set(requestId, resolve);
      const msg: TerrainWorkerRequest = {
        type: "APPLY_CARVE",
        epoch,
        requestId,
        op,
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
    this.flushPendingEmpty();
  }

  private flushPendingEmpty(): void {
    for (const [, resolve] of this.pending) {
      resolve([]);
    }
    this.pending.clear();
  }

  private meshSyncFromKeys(
    world: SdfWorld,
    keys: readonly string[],
  ): SerializedChunkMesh[] {
    const out: SerializedChunkMesh[] = [];
    for (const key of keys) {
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
