import {
  SdfWorld,
  meshChunkSurfaceNets,
  type CarveOp,
  type ChunkMeshData,
  type MapScale,
  type ThemeId,
} from "@critter/shared";

export type TerrainWorkerRequest =
  | {
      type: "INIT_WORLD";
      epoch: number;
      seed: number;
      theme: ThemeId;
      mapScale: MapScale;
      carveLog: CarveOp[];
    }
  | {
      type: "APPLY_CARVE";
      epoch: number;
      requestId: number;
      op: CarveOp;
    }
  | {
      type: "APPLY_CARVES";
      epoch: number;
      requestId: number;
      ops: CarveOp[];
    };

export interface SerializedChunkMesh {
  key: string;
  cx: number;
  cy: number;
  cz: number;
  mesh: ChunkMeshData;
}

export interface TerrainWorkerResponse {
  type: "CHUNKS_MESHED";
  epoch: number;
  requestId: number;
  chunks: SerializedChunkMesh[];
}

let activeWorld: SdfWorld | null = null;
let activeEpoch = -1;

/** Parse a serialized "cx,cy,cz" chunk key into validated integer coordinates. */
export function parseChunkKey(
  key: string,
): { key: string; cx: number; cy: number; cz: number } | null {
  const parts = key.split(",");
  if (parts.length !== 3) {
    return null;
  }
  const cx = Number(parts[0]);
  const cy = Number(parts[1]);
  const cz = Number(parts[2]);
  if (!Number.isInteger(cx) || !Number.isInteger(cy) || !Number.isInteger(cz)) {
    return null;
  }
  return { key, cx, cy, cz };
}

interface DedicatedWorkerGlobalLike {
  onmessage: ((ev: MessageEvent<TerrainWorkerRequest>) => void) | null;
  postMessage: (message: TerrainWorkerResponse, transfer: Transferable[]) => void;
}

const workerSelf = globalThis as unknown as DedicatedWorkerGlobalLike;

function meshAndPostKeys(
  world: SdfWorld,
  epoch: number,
  requestId: number,
  dirtyKeys: Iterable<string>,
): void {
  const results: SerializedChunkMesh[] = [];
  const transfer: Transferable[] = [];
  const seen = new Set<string>();

  for (const rawKey of dirtyKeys) {
    if (seen.has(rawKey)) {
      continue;
    }
    seen.add(rawKey);
    const spec = parseChunkKey(rawKey);
    if (!spec) {
      continue;
    }
    const mesh = meshChunkSurfaceNets(world, spec.cx, spec.cy, spec.cz);
    results.push({
      key: spec.key,
      cx: spec.cx,
      cy: spec.cy,
      cz: spec.cz,
      mesh,
    });
    transfer.push(
      mesh.positions.buffer,
      mesh.normals.buffer,
      mesh.colors.buffer,
      mesh.indices.buffer,
    );
    if (mesh.scorch) {
      transfer.push(mesh.scorch.buffer);
    }
    if (mesh.pathMask) {
      transfer.push(mesh.pathMask.buffer);
    }
  }

  workerSelf.postMessage(
    {
      type: "CHUNKS_MESHED",
      epoch,
      requestId,
      chunks: results,
    },
    transfer,
  );
}

if (typeof workerSelf.postMessage === "function" && !("document" in globalThis)) {
  workerSelf.onmessage = (event: MessageEvent<TerrainWorkerRequest>): void => {
    const msg = event.data;

    if (msg.type === "INIT_WORLD") {
      activeEpoch = msg.epoch;
      activeWorld = new SdfWorld(msg.seed, msg.theme, msg.mapScale);
      for (const op of msg.carveLog) {
        activeWorld.applyCarve(op);
      }
      return;
    }

    if (!activeWorld || msg.epoch !== activeEpoch) {
      return;
    }

    if (msg.type === "APPLY_CARVE") {
      const dirtyKeys = activeWorld.applyCarve(msg.op);
      meshAndPostKeys(activeWorld, msg.epoch, msg.requestId, dirtyKeys);
      return;
    }

    const dirtySet = new Set<string>();
    for (const op of msg.ops) {
      for (const key of activeWorld.applyCarve(op)) {
        dirtySet.add(key);
      }
    }
    meshAndPostKeys(activeWorld, msg.epoch, msg.requestId, dirtySet);
  };
}
