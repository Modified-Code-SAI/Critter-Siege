export const GAME_TITLE: string = "Critter Siege";

export * from "./types.js";
export * from "./math.js";
export * from "./carveCompactor.js";
export * from "./catalog.js";
export * from "./protocol.js";
export * from "./rng.js";
export * from "./sdf.js";
export * from "./mesher.js";
export * from "./physics.js";
export * from "./ballisticSolver.js";
export {
  BARREL_DAMAGE,
  SPARK_MINE_DAMAGE,
  THORN_DAMAGE,
  resolveBridgeCollapseFromImpacts,
  type BridgeCollapseParams,
} from "./hazards.js";
export * from "./matchEngine.js";
export * from "./botAi.js";
