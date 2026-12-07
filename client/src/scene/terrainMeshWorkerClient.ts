import {
  SdfWorld,
  chunkKey,
  meshChunkSurfaceNets,
  type CarveOp,
  type MapScale,
  type ThemeId,
} from "@critter/shared";
import {
  parseChunkKey,
  type SerializedChunkMesh,
  type TerrainWorkerRequest,
  type TerrainWorkerResponse,
} from "./terrainMeshWorker.js";
import { isFiniteVec3 } from "./vfxShared.js";

interface PendingWorkerEntry {
  epoch: number;
  world: SdfWorld;
  resolve: (chunks: SerializedChunkMesh[]) => void;
  collectKeys: () => string[];
}

/**
 * Compute affected chunk keys for a CarveOp read-only without re-mutating `world`.
 * Used during synchronous worker fallback when the caller has already applied the carve to `world`.
 */
function computeAffectedChunkKeysReadOnly(
  world: SdfWorld,
  op: CarveOp,
): string[] {
  if (!Number.isFinite(op.radius) || op.radius <= 0 || !isFiniteVec3(op.center)) {
    return [];
  }
  const { nx, ny, nz, voxelSize: vs, chunkSize: cs } = world.dims;
  const endPt =
    op.shape === "capsule" && op.end && isFiniteVec3(op.end)
      ? op.end
      : op.center;
  const pad = op.radius + vs * 2;

  const minIx = Math.max(
    1,
    Math.floor((Math.min(op.center.x, endPt.x) - pad) / vs),
  );
  const maxIx = Math.min(
    nx - 2,
    Math.ceil((Math.max(op.center.x, endPt.x) + pad) / vs),
  );
  const minIy = Math.max(
    1,
    Math.floor((Math.min(op.center.y, endPt.y) - pad) / vs),
  );
  const maxIy = Math.min(
    ny - 2,
    Math.ceil((Math.max(op.center.y, endPt.y) + pad) / vs),
  );
  const minIz = Math.max(
    1,
    Math.floor((Math.min(op.center.z, endPt.z) - pad) / vs),
  );
  const maxIz = Math.min(
    nz - 2,
    Math.ceil((Math.max(op.center.z, endPt.z) + pad) / vs),
  );

  if (minIx > maxIx || minIy > maxIy || minIz > maxIz) {
    return [];
  }

  const maxCx = Math.max(0, Math.ceil((nx - 1) / cs) - 1);
  const maxCy = Math.max(0, Math.ceil((ny - 1) / cs) - 1);
  const maxCz = Math.max(0, Math.ceil((nz - 1) / cs) - 1);

  const minCx = Math.max(0, Math.floor((minIx - 1) / cs));
  const hiCx = Math.min(maxCx, Math.floor((maxIx + 1) / cs));
  const minCy = Math.max(0, Math.floor((minIy - 1) / cs));
  const hiCy = Math.min(maxCy, Math.floor((maxIy + 1) / cs));
  const minCz = Math.max(0, Math.floor((minIz - 1) / cs));
  const hiCz = Math.min(maxCz, Math.floor((maxIz + 1) / cs));

  const keys: string[] = [];
  for (let cz = minCz; cz <= hiCz; cz++) {
    for (let cy = minCy; cy <= hiCy; cy++) {
      for (let cx = minCx; cx <= hiCx; cx++) {
        keys.push(chunkKey(cx, cy, cz));
      }
    }
  }
  return keys;
}

/**
 * Offloads dirty-chunk Surface Nets polygonization to `terrainMeshWorker.ts` using zero-copy
 * Transferable Float32Array/Uint32Array buffers, with automatic coalesced synchronous fallback
 * in headless tests or on Worker runtime / message deserialization errors.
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
          if (!data || typeof data.requestId !== "number") {
            return;
          }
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
        this.worker.onmessageerror = (): void => {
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
    alreadyAppliedToWorld = false,
  ): Promise<SerializedChunkMesh[]> {
    const collectKeys = (): string[] => {
      if (dirtyKeysHint) {
        return dirtyKeysHint.slice();
      }
      if (alreadyAppliedToWorld) {
        return computeAffectedChunkKeysReadOnly(syncFallbackWorld, op);
      }
      return syncFallbackWorld.applyCarve(op);
    };

    const activeWorker = this.worker;
    if (!activeWorker) {
      return Promise.resolve(
        this.meshSyncFromKeys(syncFallbackWorld, collectKeys()),
      );
    }

    const requestId = this.nextRequestId++;
    const epoch = this.epoch;
    return new Promise<SerializedChunkMesh[]>((resolve) => {
      this.pending.set(requestId, {
        epoch,
        world: syncFallbackWorld,
        resolve,
        collectKeys,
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
    alreadyAppliedToWorld = false,
  ): Promise<SerializedChunkMesh[]> {
    if (ops.length === 0) {
      return Promise.resolve([]);
    }

    const collectKeys = (): string[] => {
      if (dirtyKeysHint) {
        return dirtyKeysHint.slice();
      }
      const dirty = new Set<string>();
      for (const op of ops) {
        const keys = alreadyAppliedToWorld
          ? computeAffectedChunkKeysReadOnly(syncFallbackWorld, op)
          : syncFallbackWorld.applyCarve(op);
        for (const key of keys) {
          dirty.add(key);
        }
      }
      return Array.from(dirty);
    };

    const activeWorker = this.worker;
    if (!activeWorker) {
      return Promise.resolve(
        this.meshSyncFromKeys(syncFallbackWorld, collectKeys()),
      );
    }

    const requestId = this.nextRequestId++;
    const epoch = this.epoch;
    return new Promise<SerializedChunkMesh[]>((resolve) => {
      this.pending.set(requestId, {
        epoch,
        world: syncFallbackWorld,
        resolve,
        collectKeys,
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

    // Coalesce duplicate chunk keys across all pending fallback requests sharing the same world
    // so each affected chunk is polygonized at most ONCE on worker failure.
    const perWorldCache = new Map<SdfWorld, Map<string, SerializedChunkMesh>>();
    const collected: Array<{
      entry: PendingWorkerEntry;
      keys: string[];
    }> = [];

    for (const entry of entries) {
      if (entry.epoch !== this.epoch) {
        entry.resolve([]);
        continue;
      }
      collected.push({ entry, keys: entry.collectKeys() });
    }

    for (const item of collected) {
      let cache = perWorldCache.get(item.entry.world);
      if (!cache) {
        cache = new Map<string, SerializedChunkMesh>();
        perWorldCache.set(item.entry.world, cache);
      }
      const uniqueKeys = new Set<string>(item.keys);
      const out: SerializedChunkMesh[] = [];
      for (const key of uniqueKeys) {
        let meshed = cache.get(key);
        if (!meshed) {
          const coord = parseChunkKey(key);
          if (!coord) {
            continue;
          }
          meshed = {
            key: coord.key,
            cx: coord.cx,
            cy: coord.cy,
            cz: coord.cz,
            mesh: meshChunkSurfaceNets(
              item.entry.world,
              coord.cx,
              coord.cy,
              coord.cz,
            ),
          };
          cache.set(key, meshed);
        }
        out.push(meshed);
      }
      item.entry.resolve(out);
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
      const coord = parseChunkKey(key);
      if (!coord) {
        continue;
      }
      out.push({
        key: coord.key,
        cx: coord.cx,
        cy: coord.cy,
        cz: coord.cz,
        mesh: meshChunkSurfaceNets(world, coord.cx, coord.cy, coord.cz),
      });
    }
    return out;
  }
}
