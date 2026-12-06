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
    }
  | {
      type: "CRUMBLE_RING";
      epoch: number;
      requestId: number;
      radiusFromCenter: number;
    }
  | {
      type: "MESH_CHUNKS";
      epoch: number;
      requestId: number;
      chunks: Array<{ key: string; cx: number; cy: number; cz: number }>;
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

function meshChunkList(
  world: SdfWorld,
  specs: ReadonlyArray<{ key: string; cx: number; cy: number; cz: number }>,
): { results: SerializedChunkMesh[]; transfer: Transferable[] } {
  const results: SerializedChunkMesh[] = [];
  const transfer: Transferable[] = [];

  for (const spec of specs) {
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
  }
  return { results, transfer };
}

interface DedicatedWorkerGlobalLike {
  onmessage: ((ev: MessageEvent<TerrainWorkerRequest>) => void) | null;
  postMessage: (message: TerrainWorkerResponse, transfer: Transferable[]) => void;
}

const workerSelf = globalThis as unknown as DedicatedWorkerGlobalLike;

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
      const specs = dirtyKeys
        .map(parseChunkKey)
        .filter((item): item is NonNullable<typeof item> => item !== null);
      const { results, transfer } = meshChunkList(activeWorld, specs);
      workerSelf.postMessage(
        {
          type: "CHUNKS_MESHED",
          epoch: msg.epoch,
          requestId: msg.requestId,
          chunks: results,
        },
        transfer,
      );
      return;
    }

    if (msg.type === "APPLY_CARVES") {
      const dirtySet = new Set<string>();
      for (const op of msg.ops) {
        for (const key of activeWorld.applyCarve(op)) {
          dirtySet.add(key);
        }
      }
      const specs = Array.from(dirtySet)
        .map(parseChunkKey)
        .filter((item): item is NonNullable<typeof item> => item !== null);
      const { results, transfer } = meshChunkList(activeWorld, specs);
      workerSelf.postMessage(
        {
          type: "CHUNKS_MESHED",
          epoch: msg.epoch,
          requestId: msg.requestId,
          chunks: results,
        },
        transfer,
      );
      return;
    }

    if (msg.type === "CRUMBLE_RING") {
      const dirtyKeys = activeWorld.crumbleOuterRing(msg.radiusFromCenter);
      const specs = dirtyKeys
        .map(parseChunkKey)
        .filter((item): item is NonNullable<typeof item> => item !== null);
      const { results, transfer } = meshChunkList(activeWorld, specs);
      workerSelf.postMessage(
        {
          type: "CHUNKS_MESHED",
          epoch: msg.epoch,
          requestId: msg.requestId,
          chunks: results,
        },
        transfer,
      );
      return;
    }

    const { results, transfer } = meshChunkList(activeWorld, msg.chunks);
    workerSelf.postMessage(
      {
        type: "CHUNKS_MESHED",
        epoch: msg.epoch,
        requestId: msg.requestId,
        chunks: results,
      },
      transfer,
    );
  };
}
