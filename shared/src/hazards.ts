import { computeCritterStats, getBiomeMapSpec } from "./catalog.js";
import {
  BRIDGE_DROP_EXTRA_VY,
  CRITTER_HEIGHT_CENTER,
  GRAND_CARVE_MULTIPLIER,
  WATCHTOWER_DECK_HEIGHT_M,
  WATCHTOWER_DROP_EXTRA_VY,
  applyBraceDamageMitigation,
  computeFallDamage,
  evaluateImpactBridgeHit,
  evaluateImpactWatchtowerHit,
  getBraceKnockbackMultiplier,
  isPositionOnBridge,
  isPositionOnWatchtower,
  safeNormalizeVec3,
  sampleBridgeDeckY,
  sampleBridgeSupport,
  settleCritterPosition,
} from "./physics.js";
import type { SdfWorld } from "./sdf.js";
import type {
  CarveOp,
  CritterState,
  DestructibleBridgeState,
  EngineEvent,
  HazardState,
  ImpactEvent,
  Vec3,
  WatchtowerAnchor,
} from "./types.js";

export const BARREL_CARVE_RADIUS = 2.8;
export const BARREL_DAMAGE = 48;
export const BARREL_KNOCKBACK = 14;
export const BARREL_CHAIN_MARGIN = 1.8;
export const BARREL_DAMAGE_RADIUS = 5.0;
export const MAX_BARREL_CHAIN_DEPTH = 6;
export const SPARK_MINE_TRIGGER_RADIUS = 2.4;
export const SPARK_MINE_CARVE_RADIUS = 2.2;
export const SPARK_MINE_DAMAGE = 42;
export const SPARK_MINE_KNOCKBACK = 13;
export const SPARK_MINE_DAMAGE_RADIUS = 4.2;
export const GEYSER_LAUNCH_HEIGHT = 9.0;
export const GRAND_GEYSER_LAUNCH_HEIGHT = 14.0;
export const THORN_DAMAGE = 18;

/** Clone a HazardState cleanly for immutable match snapshots. */
export function cloneHazard(h: HazardState): HazardState {
  return {
    ...h,
    position: { ...h.position },
  };
}

/** Deterministically spawn interactive hazards for a match round across all 4 types. */
export function createRoundHazards(
  world: SdfWorld,
  round: number,
  spawns: readonly Vec3[],
): HazardState[] {
  const placements = world.findHazardPoints(spawns);
  return placements.map((p, idx) => ({
    id: `hazard-r${round}-${idx + 1}`,
    type: p.type,
    position: { ...p.position },
    radius: p.radius,
    active: true,
    ...(p.type === "spark_mine" ? { armed: false } : {}),
  }));
}

const EMPTY_CARVE_OPS: readonly CarveOp[] = [];

/** Optional multi-critter & KO-attribution context for ground-contact hazard evaluation. */
export interface GroundHazardContext {
  critters?: CritterState[];
  shooter?: CritterState | null;
  areTeammates?: (a: CritterState, b: CritterState) => boolean;
  onEnemyDamage?: (
    shooter: CritterState,
    damage: number,
    source: "spark_mine" | "blast_barrel" | "thorn_patch",
  ) => EngineEvent[];
  onEnemyKo?: (shooter: CritterState) => EngineEvent[];
  onWaterContact?: (
    critter: CritterState,
    attacker?: CritterState | null,
  ) => EngineEvent[];
  /** When true, Steam Geyser launches deterministically arc & settle onto terrain/water (for post-shot & bot triggers). */
  settleGeyserLanding?: boolean;
  /** Optional set of critter IDs whose cushioned fall suppresses non-blast post-carve fall damage. */
  cushionedCritterIds?: ReadonlySet<string>;
  /** Optional active destructible bridges on the island for surface support & barrel-triggered collapse. */
  bridges?: DestructibleBridgeState[];
  /** Optional active destructible watchtowers on the island for surface support & collapse. */
  watchtowers?: WatchtowerAnchor[];
  /** Optional current turn number recorded when a bridge or watchtower collapses. */
  turnNumber?: number;
  /** Optional callback invoked when a bridge collapses and drops one or more enemy critters. */
  onBridgeCollapsed?: (
    bridge: DestructibleBridgeState,
    droppedEnemyIds: string[],
  ) => void;
  /** Optional callback invoked when a watchtower collapses and drops one or more enemy critters. */
  onWatchtowerCollapsed?: (
    watchtower: WatchtowerAnchor,
    droppedEnemyIds: string[],
  ) => void;
}

interface RadialHazardBlastConfig {
  world: SdfWorld;
  hazard: HazardState;
  hazardType: "blast_barrel" | "spark_mine";
  carveRadius: number;
  damageRadius: number;
  coreRadius: number;
  baseDamage: number;
  knockback: number;
  minFalloff: number;
  kbZeroX: number;
  kbMinY: number;
  kbAddY: number;
  critters: CritterState[];
  shooter: CritterState | null;
  waterLevel: number;
  preImpactPositions?: ReadonlyMap<string, Vec3>;
  areTeammates: (a: CritterState, b: CritterState) => boolean;
  onEnemyDamage?: (
    shooter: CritterState,
    damage: number,
    source: "spark_mine" | "blast_barrel",
  ) => EngineEvent[];
  onEnemyKo: (shooter: CritterState) => EngineEvent[];
  onWaterContact?: (
    critter: CritterState,
    attacker?: CritterState | null,
  ) => EngineEvent[];
  cushionedCritterIds?: ReadonlySet<string>;
  bridges?: DestructibleBridgeState[];
}

/** Shared radial explosion resolver for Blast Barrels and Spark Mines with fall damage and KO credit. */
function resolveRadialHazardBlast(
  cfg: RadialHazardBlastConfig,
): { events: EngineEvent[]; carveOp: CarveOp } {
  const {
    world,
    hazard,
    hazardType,
    carveRadius,
    damageRadius,
    coreRadius,
    baseDamage,
    knockback,
    minFalloff,
    kbZeroX,
    kbMinY,
    kbAddY,
    critters,
    shooter,
    waterLevel,
    preImpactPositions,
    areTeammates,
    onEnemyDamage,
    onEnemyKo,
    onWaterContact,
    cushionedCritterIds,
    bridges,
  } = cfg;

  // Capture which critters were standing on solid terrain BEFORE carving so already-airborne critters are never slammed down
  const groundedBeforeCarve = new Map<string, boolean>();
  for (const target of critters) {
    if (!target.alive) continue;
    groundedBeforeCarve.set(
      target.id,
      target.position.y > waterLevel &&
        (world.isSolid(
          target.position.x,
          target.position.y - 0.35,
          target.position.z,
        ) ||
          sampleBridgeSupport(
            target.position.x,
            target.position.z,
            bridges,
            target.position.y,
          ) !== null),
    );
  }

  const events: EngineEvent[] = [];
  const op: CarveOp = {
    shape: "sphere",
    center: { ...hazard.position },
    radius: carveRadius,
  };
  const dirtyChunks = world.applyCarve(op);
  if (dirtyChunks.length > 0) {
    events.push({ type: "TERRAIN_CARVED", op, dirtyChunks });
  }

  const affectedCritterIds: string[] = [];
  const postHazardEvents: EngineEvent[] = [];

  for (const target of critters) {
    if (!target.alive) continue;
    const curDx = target.position.x - hazard.position.x;
    const curDy = target.position.y + CRITTER_HEIGHT_CENTER - hazard.position.y;
    const curDz = target.position.z - hazard.position.z;
    let dist = Math.hypot(curDx, curDy, curDz);
    let dx = curDx;
    let dy = curDy;
    let dz = curDz;

    if (preImpactPositions) {
      const pre = preImpactPositions.get(target.id);
      if (pre) {
        const preDx = pre.x - hazard.position.x;
        const preDy = pre.y + CRITTER_HEIGHT_CENTER - hazard.position.y;
        const preDz = pre.z - hazard.position.z;
        const preDist = Math.hypot(preDx, preDy, preDz);
        if (preDist < dist) {
          dist = preDist;
          dx = preDx;
          dy = preDy;
          dz = preDz;
        }
      }
    }

    if (dist > damageRadius) continue;

    affectedCritterIds.push(target.id);

    const isDirect = dist <= coreRadius;
    const rawDamage = isDirect
      ? baseDamage
      : Math.max(
          10,
          Math.round(
            baseDamage *
              (1 - (dist - coreRadius) / (damageRadius - coreRadius + 0.8)),
          ),
        );
    const damage = applyBraceDamageMitigation(
      rawDamage,
      target.braced,
      isDirect,
    );

    const kbDir = safeNormalizeVec3({
      x: Math.abs(dx) < 1e-4 && Math.abs(dz) < 1e-4 ? kbZeroX : dx,
      y: Math.max(kbMinY, dy + kbAddY),
      z: dz,
    }) ?? { x: 0, y: 1, z: 0 };

    const falloff = Math.max(minFalloff, 1 - dist / (damageRadius + 1.0));
    const kbMag =
      knockback * falloff * getBraceKnockbackMultiplier(target.braced);
    const kbVel: Vec3 = {
      x: kbDir.x * kbMag,
      y: kbDir.y * kbMag,
      z: kbDir.z * kbMag,
    };

    const settled = settleCritterPosition(
      world,
      EMPTY_CARVE_OPS,
      target.position,
      kbVel,
      waterLevel,
      bridges,
    );
    const fallDmg = computeFallDamage(settled.fallDrop);
    const totalDamage = damage + fallDmg;
    target.position = settled.position;
    target.velocity = { x: 0, y: 0, z: 0 };
    target.hp = Math.max(0, target.hp - totalDamage);

    const isSelf = shooter !== null && target.id === shooter.id;
    const isFriendly =
      shooter !== null && !isSelf && areTeammates(shooter, target);
    if (shooter && !isSelf && !isFriendly) {
      shooter.damageDealt += totalDamage;
      if (totalDamage > 0 && onEnemyDamage) {
        postHazardEvents.push(
          ...onEnemyDamage(shooter, totalDamage, hazardType),
        );
      }
    }

    if (target.hp <= 0) {
      target.alive = false;
      target.hp = 0;
      if (shooter && !isSelf && !isFriendly) {
        const koEvs = onEnemyKo(shooter);
        if (koEvs) {
          postHazardEvents.push(...koEvs);
        }
      }
    } else if (settled.drowned) {
      if (onWaterContact) {
        postHazardEvents.push(...onWaterContact(target, shooter));
      } else {
        target.alive = false;
        target.hp = 0;
        if (shooter && !isSelf && !isFriendly) {
          const koEvs = onEnemyKo(shooter);
          if (koEvs) {
            postHazardEvents.push(...koEvs);
          }
        }
      }
    }
  }

  // Post-carve floor settling for surviving critters outside damageRadius whose footing was carved away
  const affectedSet = new Set<string>(affectedCritterIds);
  for (const target of critters) {
    if (!target.alive || affectedSet.has(target.id)) continue;
    if (!groundedBeforeCarve.get(target.id)) continue;
    if (
      target.position.y <= waterLevel ||
      world.isSolid(target.position.x, target.position.y - 0.35, target.position.z)
    ) {
      continue;
    }
    const settled = settleCritterPosition(
      world,
      EMPTY_CARVE_OPS,
      target.position,
      { x: 0, y: 0, z: 0 },
      waterLevel,
    );
    const fallDmg = cushionedCritterIds?.has(target.id)
      ? 0
      : computeFallDamage(settled.fallDrop);
    target.position = settled.position;
    target.velocity = { x: 0, y: 0, z: 0 };
    if (fallDmg > 0) {
      target.hp = Math.max(0, target.hp - fallDmg);
    }
    const isSelf = shooter !== null && target.id === shooter.id;
    const isFriendly =
      shooter !== null && !isSelf && areTeammates(shooter, target);
    if (shooter && !isSelf && !isFriendly && fallDmg > 0) {
      shooter.damageDealt += fallDmg;
      if (onEnemyDamage) {
        postHazardEvents.push(...onEnemyDamage(shooter, fallDmg, hazardType));
      }
    }
    if (target.hp <= 0) {
      target.alive = false;
      target.hp = 0;
      if (shooter && !isSelf && !isFriendly) {
        const koEvs = onEnemyKo(shooter);
        if (koEvs) {
          postHazardEvents.push(...koEvs);
        }
      }
    } else if (settled.drowned) {
      if (onWaterContact) {
        postHazardEvents.push(...onWaterContact(target, shooter));
      } else {
        target.alive = false;
        target.hp = 0;
        if (shooter && !isSelf && !isFriendly) {
          const koEvs = onEnemyKo(shooter);
          if (koEvs) {
            postHazardEvents.push(...koEvs);
          }
        }
      }
    }
  }

  events.push({
    type: "HAZARD_TRIGGERED",
    hazardId: hazard.id,
    hazardType,
    position: { ...hazard.position },
    affectedCritterIds,
  });
  events.push(...postHazardEvents);

  return { events, carveOp: op };
}

/**
 * Evaluate ground-contact hazards (Spark Mines, Thermal Steam Geysers & Bramble Thorn Patches)
 * for a moving or landing critter, mutating state and returning emitted events.
 */
export function applyGroundHazardsForCritter(
  world: SdfWorld,
  hazards: HazardState[],
  critter: CritterState,
  thornTriggeredThisTurn: Set<string>,
  waterLevel: number,
  context?: GroundHazardContext,
): EngineEvent[] {
  if (!critter.alive) {
    return [];
  }

  const events: EngineEvent[] = [];
  const maxX = world.worldWidth;
  const maxY = world.worldHeight;
  const maxZ = world.worldDepth;
  const carveScale = world.mapScale === "grand" ? GRAND_CARVE_MULTIPLIER : 1.0;

  // 1. Spark Mine proximity blast (within 2.4m arms & detonates 2.2m crater, 42 dmg, 13 knockback + chains barrels/mines)
  for (const h of hazards) {
    if (!h.active || h.type !== "spark_mine") continue;
    const dist = Math.hypot(
      critter.position.x - h.position.x,
      critter.position.y - h.position.y,
      critter.position.z - h.position.z,
    );
    const triggerRadius = Math.max(h.radius, SPARK_MINE_TRIGGER_RADIUS);
    if (dist <= triggerRadius) {
      h.armed = true;
      h.active = false;

      const mineCarveRadius = Number(
        (SPARK_MINE_CARVE_RADIUS * carveScale).toFixed(4),
      );
      const allCritters = context?.critters ?? [critter];
      const shooter = context?.shooter ?? null;
      const areTeammates = context?.areTeammates ?? (() => false);
      const onEnemyDamage = context?.onEnemyDamage;
      const onEnemyKo = context?.onEnemyKo ?? (() => []);
      const onWaterContact = context?.onWaterContact;

      const blastRes = resolveRadialHazardBlast({
        world,
        hazard: h,
        hazardType: "spark_mine",
        carveRadius: mineCarveRadius,
        damageRadius: SPARK_MINE_DAMAGE_RADIUS,
        coreRadius: 2.6,
        baseDamage: SPARK_MINE_DAMAGE,
        knockback: SPARK_MINE_KNOCKBACK,
        minFalloff: 0.5,
        kbZeroX: 0.35,
        kbMinY: 0.75,
        kbAddY: 1.15,
        critters: allCritters,
        shooter,
        waterLevel,
        areTeammates,
        ...(onEnemyDamage ? { onEnemyDamage } : {}),
        onEnemyKo,
        ...(onWaterContact ? { onWaterContact } : {}),
        ...(context?.cushionedCritterIds
          ? { cushionedCritterIds: context.cushionedCritterIds }
          : {}),
        ...(context?.bridges ? { bridges: context.bridges } : {}),
        ...(context?.watchtowers ? { watchtowers: context.watchtowers } : {}),
      });
      events.push(...blastRes.events);

      // Chain-trigger any nearby Blast Barrels, Spark Mines, or Destructible Bridges caught in the blast!
      const chainShooter = context?.shooter ?? critter;
      const syntheticImpact: ImpactEvent = {
        time: 0,
        position: { ...h.position },
        carveOp: blastRes.carveOp,
        damageRadius: SPARK_MINE_DAMAGE_RADIUS,
        baseDamage: SPARK_MINE_DAMAGE,
        knockback: SPARK_MINE_KNOCKBACK,
      };
      if (context?.bridges && context.bridges.length > 0) {
        events.push(
          ...resolveBridgeCollapseFromImpacts({
            world,
            bridges: context.bridges,
            critters: allCritters,
            shooter: chainShooter,
            impacts: [syntheticImpact],
            waterLevel,
            turnNumber: context.turnNumber ?? 1,
            areTeammates,
            ...(onEnemyDamage
              ? {
                  onEnemyDamage: (atk, dmg) =>
                    onEnemyDamage(atk, dmg, "blast_barrel"),
                }
              : {}),
            onEnemyKo,
            ...(onWaterContact ? { onWaterContact } : {}),
            ...(context.onBridgeCollapsed
              ? { onBridgeCollapsed: context.onBridgeCollapsed }
              : {}),
          }),
        );
      }
      events.push(
        ...resolveBarrelChainDetonations({
          world,
          hazards,
          critters: allCritters,
          shooter: chainShooter,
          initialImpacts: [syntheticImpact],
          waterLevel,
          areTeammates,
          ...(onEnemyDamage
            ? {
                onEnemyDamage: (atk, dmg, src) =>
                  onEnemyDamage(atk, dmg, src ?? "blast_barrel"),
              }
            : {}),
          onEnemyKo,
          ...(onWaterContact ? { onWaterContact } : {}),
          ...(context?.cushionedCritterIds
            ? { cushionedCritterIds: context.cushionedCritterIds }
            : {}),
          ...(context?.bridges ? { bridges: context.bridges } : {}),
          ...(context?.watchtowers ? { watchtowers: context.watchtowers } : {}),
          ...(context?.turnNumber !== undefined
            ? { turnNumber: context.turnNumber }
            : {}),
          ...(context?.onBridgeCollapsed
            ? { onBridgeCollapsed: context.onBridgeCollapsed }
            : {}),
          ...(context?.onWatchtowerCollapsed
            ? { onWatchtowerCollapsed: context.onWatchtowerCollapsed }
            : {}),
        }),
      );

      return events;
    }
  }

  // 2. Thermal Steam Geyser launchpad (+9m duel / +14m grand vertical catapult, scaled by biome geyserBoostMult)
  const geyserBoost = getBiomeMapSpec(world.theme).geyserBoostMult;
  const launchHeight =
    (world.mapScale === "grand"
      ? GRAND_GEYSER_LAUNCH_HEIGHT
      : GEYSER_LAUNCH_HEIGHT) * geyserBoost;
  for (const h of hazards) {
    if (!h.active || h.type !== "steam_geyser") continue;
    const horizDist = Math.hypot(
      critter.position.x - h.position.x,
      critter.position.z - h.position.z,
    );
    const vertDist = Math.abs(critter.position.y - h.position.y);
    if (horizDist <= h.radius && vertDist <= 1.8) {
      const targetTopY = Math.min(maxY - 2.0, h.position.y + launchHeight);
      let launchY = h.position.y + 0.5;
      for (let y = h.position.y + 1.0; y <= targetTopY; y += 0.5) {
        if (world.isSolid(critter.position.x, y + 0.6, critter.position.z)) {
          break;
        }
        launchY = y;
      }

      const postGeyserEvents: EngineEvent[] = [];
      if (context?.settleGeyserLanding) {
        // Deterministically arc & settle onto nearby upper ledges so lower-tier geysers boost cleanly upward
        const curHorizSpeed = Math.hypot(critter.velocity.x, critter.velocity.z);
        let driftVx = critter.velocity.x;
        let driftVz = critter.velocity.z;
        if (curHorizSpeed < 0.5) {
          // Check 8 radial directions for an accessible higher dry upper ledge before falling back to offset drift
          const probeDist = world.mapScale === "grand" ? 6.0 : 4.0;
          let bestLedgeAngle: number | null = null;
          let bestLedgeY = h.position.y + 2.5;
          for (let i = 0; i < 8; i++) {
            const ang = (i * Math.PI) / 4;
            const lx = h.position.x + Math.cos(ang) * probeDist;
            const lz = h.position.z + Math.sin(ang) * probeDist;
            const lSurf = world.getSurfaceY(lx, lz);
            if (
              lSurf !== null &&
              lSurf > bestLedgeY &&
              lSurf <= launchY + 1.5 &&
              !world.isSolid(lx, lSurf + 1.0, lz)
            ) {
              bestLedgeY = lSurf;
              bestLedgeAngle = ang;
            }
          }
          if (bestLedgeAngle !== null) {
            const boostSpeed = world.mapScale === "grand" ? 4.2 : 3.2;
            driftVx = Math.cos(bestLedgeAngle) * boostSpeed;
            driftVz = Math.sin(bestLedgeAngle) * boostSpeed;
          } else {
            const offsetX = critter.position.x - h.position.x;
            const offsetZ = critter.position.z - h.position.z;
            const offsetLen = Math.hypot(offsetX, offsetZ);
            if (offsetLen > 0.1) {
              driftVx = (offsetX / offsetLen) * 2.6;
              driftVz = (offsetZ / offsetLen) * 2.6;
            } else {
              driftVx = Math.sin(critter.yaw) * 2.6;
              driftVz = Math.cos(critter.yaw) * 2.6;
            }
          }
        }
        const launchPos: Vec3 = {
          x: critter.position.x,
          y: Number(launchY.toFixed(4)),
          z: critter.position.z,
        };
        const launchVel: Vec3 = {
          x: driftVx,
          y: world.mapScale === "grand" ? 4.5 : 3.5,
          z: driftVz,
        };
        const settled = settleCritterPosition(
          world,
          EMPTY_CARVE_OPS,
          launchPos,
          launchVel,
          waterLevel,
          context.bridges,
          context.watchtowers,
        );
        // Steam Geyser cushions landing (zero fall damage)
        critter.position = settled.position;
        critter.velocity = { x: 0, y: 0, z: 0 };
        if (settled.drowned) {
          const shooter = context.shooter ?? null;
          const isEnemyAttr =
            shooter !== null &&
            shooter.id !== critter.id &&
            !(context.areTeammates?.(shooter, critter) ?? false);
          if (context.onWaterContact) {
            postGeyserEvents.push(...context.onWaterContact(critter, shooter));
          } else {
            critter.alive = false;
            critter.hp = 0;
            if (isEnemyAttr && shooter && context.onEnemyKo) {
              postGeyserEvents.push(...context.onEnemyKo(shooter));
            }
          }
        }
      } else {
        critter.position = {
          x: critter.position.x,
          y: Number(launchY.toFixed(4)),
          z: critter.position.z,
        };
        critter.velocity = {
          x: critter.velocity.x,
          y: world.mapScale === "grand" ? 18.0 : 14.0,
          z: critter.velocity.z,
        };
      }

      events.push({
        type: "HAZARD_TRIGGERED",
        hazardId: h.id,
        hazardType: "steam_geyser",
        position: { ...h.position },
        affectedCritterIds: [critter.id],
      });
      events.push(...postGeyserEvents);
      return events;
    }
  }

  // 3. Bramble Thorn Patch (18 chip damage + knockback nudge, max 1 trigger per turn per critter)
  if (!thornTriggeredThisTurn.has(critter.id)) {
    for (const h of hazards) {
      if (!h.active || h.type !== "thorn_patch") continue;
      const horizDist = Math.hypot(
        critter.position.x - h.position.x,
        critter.position.z - h.position.z,
      );
      const vertDist = Math.abs(critter.position.y - h.position.y);
      if (horizDist <= h.radius && vertDist <= 1.4) {
        thornTriggeredThisTurn.add(critter.id);

        const shooter = context?.shooter ?? null;
        const thornDmg = THORN_DAMAGE;

        const prevHp = critter.hp;
        const wasAlive = critter.alive;
        critter.hp = Math.max(0, critter.hp - thornDmg);

        const dx = critter.position.x - h.position.x;
        const dz = critter.position.z - h.position.z;
        const len = Math.hypot(dx, dz);
        const dirX = len > 1e-4 ? dx / len : 1.0;
        const dirZ = len > 1e-4 ? dz / len : 0.0;

        const nudgeX = Math.max(
          2.0,
          Math.min(maxX - 2.0, critter.position.x + dirX * 1.35),
        );
        const nudgeZ = Math.max(
          2.0,
          Math.min(maxZ - 2.0, critter.position.z + dirZ * 1.35),
        );
        const surfY = world.getSurfaceY(nudgeX, nudgeZ);
        let nudgeDrowned = false;

        if (
          surfY !== null &&
          Math.abs(surfY - critter.position.y) <= 2.4 &&
          !world.isSolid(nudgeX, surfY + 0.35, nudgeZ)
        ) {
          critter.position = { x: nudgeX, y: surfY, z: nudgeZ };
          critter.velocity = { x: 0, y: 0, z: 0 };
        } else {
          const settled = settleCritterPosition(
            world,
            EMPTY_CARVE_OPS,
            critter.position,
            {
              x: dirX * 5.0,
              y: 4.5,
              z: dirZ * 5.0,
            },
            waterLevel,
          );
          critter.position = settled.position;
          critter.velocity = { x: 0, y: 0, z: 0 };
          nudgeDrowned = settled.drowned;
          const fallDmg = computeFallDamage(settled.fallDrop);
          if (fallDmg > 0) {
            critter.hp = Math.max(0, critter.hp - fallDmg);
          }
        }
        const thornDamageDealt = Math.max(0, prevHp - critter.hp);

        const thornFollowUpEvents: EngineEvent[] = [];
        const isEnemyAttribution =
          shooter !== null &&
          shooter.id !== critter.id &&
          !(context?.areTeammates?.(shooter, critter) ?? false);

        if (thornDamageDealt > 0 && isEnemyAttribution && shooter) {
          shooter.damageDealt += thornDamageDealt;
          if (context?.onEnemyDamage) {
            thornFollowUpEvents.push(
              ...context.onEnemyDamage(shooter, thornDamageDealt, "thorn_patch"),
            );
          }
        }

        if (critter.hp <= 0) {
          critter.alive = false;
          critter.hp = 0;
          if (wasAlive && isEnemyAttribution && shooter && context?.onEnemyKo) {
            thornFollowUpEvents.push(...context.onEnemyKo(shooter));
          }
        } else if (nudgeDrowned || critter.position.y <= waterLevel) {
          if (context?.onWaterContact) {
            thornFollowUpEvents.push(
              ...context.onWaterContact(critter, shooter),
            );
          } else {
            critter.alive = false;
            critter.hp = 0;
            if (wasAlive && isEnemyAttribution && shooter && context?.onEnemyKo) {
              thornFollowUpEvents.push(...context.onEnemyKo(shooter));
            }
          }
        }

        events.push({
          type: "HAZARD_TRIGGERED",
          hazardId: h.id,
          hazardType: "thorn_patch",
          position: { ...h.position },
          affectedCritterIds: [critter.id],
        });
        events.push(...thornFollowUpEvents);
        break;
      }
    }
  }

  return events;
}

/** Input parameters for Blast Barrel & Spark Mine chain-detonation resolution. */
export interface BarrelChainParams {
  world: SdfWorld;
  hazards: HazardState[];
  critters: CritterState[];
  shooter: CritterState | null;
  initialImpacts: readonly ImpactEvent[];
  waterLevel: number;
  preImpactPositions?: ReadonlyMap<string, Vec3>;
  areTeammates: (a: CritterState, b: CritterState) => boolean;
  onEnemyDamage?: (
    shooter: CritterState,
    damage: number,
    source?: "blast_barrel" | "spark_mine",
  ) => EngineEvent[];
  onEnemyKo: (shooter: CritterState) => EngineEvent[];
  onWaterContact?: (
    critter: CritterState,
    attacker?: CritterState | null,
  ) => EngineEvent[];
  cushionedCritterIds?: ReadonlySet<string>;
  bridges?: DestructibleBridgeState[];
  watchtowers?: WatchtowerAnchor[];
  turnNumber?: number;
  onBridgeCollapsed?: (
    bridge: DestructibleBridgeState,
    droppedEnemyIds: string[],
  ) => void;
  onWatchtowerCollapsed?: (
    watchtower: WatchtowerAnchor,
    droppedEnemyIds: string[],
  ) => void;
}

/** Input parameters for deterministic explosion-triggered Destructible Rope Bridge collapse. */
export interface BridgeCollapseParams {
  world: SdfWorld;
  bridges: DestructibleBridgeState[];
  watchtowers?: WatchtowerAnchor[];
  critters: CritterState[];
  shooter: CritterState | null;
  impacts: readonly ImpactEvent[];
  waterLevel: number;
  turnNumber: number;
  preImpactPositions?: ReadonlyMap<string, Vec3>;
  cushionedCritterIds?: ReadonlySet<string>;
  areTeammates: (a: CritterState, b: CritterState) => boolean;
  onEnemyDamage?: (shooter: CritterState, damage: number) => EngineEvent[];
  onEnemyKo: (shooter: CritterState) => EngineEvent[];
  onWaterContact?: (
    critter: CritterState,
    attacker?: CritterState | null,
  ) => EngineEvent[];
  onBridgeCollapsed?: (
    bridge: DestructibleBridgeState,
    droppedEnemyIds: string[],
  ) => void;
}

/** Input parameters for deterministic Fortress Watchtower collapse (impacts or anchor undercut). */
export interface WatchtowerCollapseParams {
  world: SdfWorld;
  watchtowers: WatchtowerAnchor[];
  bridges?: DestructibleBridgeState[];
  critters: CritterState[];
  shooter: CritterState | null;
  impacts: readonly ImpactEvent[];
  waterLevel: number;
  turnNumber: number;
  preImpactPositions?: ReadonlyMap<string, Vec3>;
  cushionedCritterIds?: ReadonlySet<string>;
  areTeammates: (a: CritterState, b: CritterState) => boolean;
  onEnemyDamage?: (shooter: CritterState, damage: number) => EngineEvent[];
  onEnemyKo: (shooter: CritterState) => EngineEvent[];
  onWaterContact?: (
    critter: CritterState,
    attacker?: CritterState | null,
  ) => EngineEvent[];
  onWatchtowerCollapsed?: (
    watchtower: WatchtowerAnchor,
    droppedEnemyIds: string[],
  ) => void;
}

function dropCrittersFromCollapsedStructure(params: {
  world: SdfWorld;
  bridges?: DestructibleBridgeState[];
  watchtowers?: WatchtowerAnchor[];
  critters: CritterState[];
  shooter: CritterState | null;
  waterLevel: number;
  extraDownVy: number;
  isOnStructureNow: (pos: Readonly<Vec3>) => boolean;
  isOnStructureBefore?: (pos: Readonly<Vec3>) => boolean;
  areTeammates: (a: CritterState, b: CritterState) => boolean;
  onEnemyDamage?: (shooter: CritterState, damage: number) => EngineEvent[];
  onEnemyKo: (shooter: CritterState) => EngineEvent[];
  onWaterContact?: (
    critter: CritterState,
    attacker?: CritterState | null,
  ) => EngineEvent[];
  preImpactPositions?: ReadonlyMap<string, Vec3>;
  cushionedCritterIds?: ReadonlySet<string>;
}): {
  droppedCritterIds: string[];
  droppedEnemyIds: string[];
  postDropEvents: EngineEvent[];
} {
  const {
    world,
    bridges,
    watchtowers,
    critters,
    shooter,
    waterLevel,
    extraDownVy,
    isOnStructureNow,
    isOnStructureBefore,
    areTeammates,
    onEnemyDamage,
    onEnemyKo,
    onWaterContact,
    preImpactPositions,
    cushionedCritterIds,
  } = params;

  const droppedCritterIds: string[] = [];
  const droppedEnemyIds: string[] = [];
  const postDropEvents: EngineEvent[] = [];

  for (const target of critters) {
    if (!target.alive) continue;
    if (
      shooter !== null &&
      target.id === shooter.id &&
      cushionedCritterIds?.has(target.id)
    ) {
      continue;
    }
    const prePos = preImpactPositions?.get(target.id);
    const onNow = isOnStructureNow(target.position);
    const onBefore =
      isOnStructureBefore !== undefined &&
      prePos !== undefined &&
      isOnStructureBefore(prePos) &&
      !world.isSolid(target.position.x, target.position.y - 0.35, target.position.z);

    if (!onNow && !onBefore) continue;

    droppedCritterIds.push(target.id);
    const isSelf = shooter !== null && target.id === shooter.id;
    const isFriendly =
      shooter !== null && !isSelf && areTeammates(shooter, target);
    if (!isSelf && !isFriendly) {
      droppedEnemyIds.push(target.id);
    }

    const settled = settleCritterPosition(
      world,
      EMPTY_CARVE_OPS,
      target.position,
      { x: 0, y: extraDownVy, z: 0 },
      waterLevel,
      bridges,
      watchtowers,
    );
    const targetStats = computeCritterStats(target.species, target.equipped);
    const fallDmg = computeFallDamage(
      settled.fallDrop,
      targetStats.fallDamageResist,
    );
    target.position = settled.position;
    target.velocity = { x: 0, y: 0, z: 0 };
    if (fallDmg > 0) {
      target.hp = Math.max(0, target.hp - fallDmg);
    }

    if (shooter && !isSelf && !isFriendly && fallDmg > 0) {
      shooter.damageDealt += fallDmg;
      if (onEnemyDamage) {
        postDropEvents.push(...onEnemyDamage(shooter, fallDmg));
      }
    }

    if (target.hp <= 0) {
      target.alive = false;
      target.hp = 0;
      if (shooter && !isSelf && !isFriendly) {
        postDropEvents.push(...onEnemyKo(shooter));
      }
    } else if (settled.drowned || target.position.y <= waterLevel) {
      target.position = {
        ...target.position,
        y: Math.min(target.position.y, waterLevel),
      };
      if (onWaterContact) {
        postDropEvents.push(...onWaterContact(target, shooter));
      } else {
        target.alive = false;
        target.hp = 0;
        if (shooter && !isSelf && !isFriendly) {
          postDropEvents.push(...onEnemyKo(shooter));
        }
      }
    }
  }

  return { droppedCritterIds, droppedEnemyIds, postDropEvents };
}

/**
 * Resolve explosion damage and collapse against all intact destructible rope bridges,
 * plus anchor-undercut checks when terrain beneath either bridge post was carved away.
 */
export function resolveBridgeCollapseFromImpacts(
  params: BridgeCollapseParams,
): EngineEvent[] {
  const {
    world,
    bridges,
    watchtowers,
    critters,
    shooter,
    impacts,
    waterLevel,
    turnNumber,
    preImpactPositions,
    cushionedCritterIds,
    areTeammates,
    onEnemyDamage,
    onEnemyKo,
    onWaterContact,
    onBridgeCollapsed,
  } = params;

  if (bridges.length === 0) {
    return [];
  }

  const events: EngineEvent[] = [];

  for (const bridge of bridges) {
    if (!bridge.intact) continue;
    let collapsed = false;
    for (const imp of impacts) {
      const check = evaluateImpactBridgeHit(imp, bridge);
      if (!check.hit) continue;
      bridge.hp = Math.max(0, bridge.hp - check.damage);
      if (check.collapses || bridge.hp <= 0) {
        bridge.hp = 0;
        bridge.intact = false;
        bridge.collapsedAtTurn = turnNumber;
        collapsed = true;
        break;
      }
    }

    // Collapse bridge if either terrain anchor lost SDF solid support due to crater carving
    if (
      !collapsed &&
      (!world.isSolid(bridge.start.x, bridge.start.y - 0.95, bridge.start.z) ||
        !world.isSolid(bridge.end.x, bridge.end.y - 0.95, bridge.end.z))
    ) {
      bridge.hp = 0;
      bridge.intact = false;
      bridge.collapsedAtTurn = turnNumber;
      collapsed = true;
    }

    if (!collapsed) continue;

    const midPos: Vec3 = {
      x: Number(((bridge.start.x + bridge.end.x) * 0.5).toFixed(3)),
      y: Number(sampleBridgeDeckY(bridge, 0.5).toFixed(3)),
      z: Number(((bridge.start.z + bridge.end.z) * 0.5).toFixed(3)),
    };
    const dropped = dropCrittersFromCollapsedStructure({
      world,
      bridges,
      ...(watchtowers ? { watchtowers } : {}),
      critters,
      shooter,
      waterLevel,
      extraDownVy: BRIDGE_DROP_EXTRA_VY,
      isOnStructureNow: (pos) => isPositionOnBridge(pos, bridge),
      isOnStructureBefore: (pos) => isPositionOnBridge(pos, bridge),
      areTeammates,
      ...(onEnemyDamage ? { onEnemyDamage } : {}),
      onEnemyKo,
      ...(onWaterContact ? { onWaterContact } : {}),
      ...(preImpactPositions ? { preImpactPositions } : {}),
      ...(cushionedCritterIds ? { cushionedCritterIds } : {}),
    });

    events.push({
      type: "BRIDGE_COLLAPSED",
      bridgeId: bridge.id,
      position: midPos,
      droppedCritterIds: dropped.droppedCritterIds,
      triggeredBy: shooter?.id ?? null,
    });
    events.push(...dropped.postDropEvents);

    if (onBridgeCollapsed) {
      onBridgeCollapsed(bridge, dropped.droppedEnemyIds);
    }
  }

  return events;
}

/**
 * Resolve explosion damage, terrain undercut, and structural collapse against intact Fortress Watchtowers,
 * dropping elevated deck occupants downward and emitting `WATCHTOWER_COLLAPSED`.
 */
export function resolveWatchtowerCollapseFromImpacts(
  params: WatchtowerCollapseParams,
): EngineEvent[] {
  const {
    world,
    watchtowers,
    bridges,
    critters,
    shooter,
    impacts,
    waterLevel,
    turnNumber,
    preImpactPositions,
    cushionedCritterIds,
    areTeammates,
    onEnemyDamage,
    onEnemyKo,
    onWaterContact,
    onWatchtowerCollapsed,
  } = params;

  if (watchtowers.length === 0) {
    return [];
  }

  const events: EngineEvent[] = [];

  for (const wt of watchtowers) {
    if (wt.intact === false) continue;
    let collapsed = false;
    const curHp = wt.hp ?? 70;
    wt.hp = curHp;
    wt.maxHp = wt.maxHp ?? 70;

    for (const imp of impacts) {
      const check = evaluateImpactWatchtowerHit(imp, wt);
      if (!check.hit) continue;
      wt.hp = Math.max(0, wt.hp - check.damage);
      if (check.collapses || wt.hp <= 0) {
        wt.hp = 0;
        wt.intact = false;
        wt.collapsedAtTurn = turnNumber;
        collapsed = true;
        break;
      }
    }

    if (
      !collapsed &&
      !world.isSolid(wt.position.x, wt.position.y - 1.0, wt.position.z)
    ) {
      wt.hp = 0;
      wt.intact = false;
      wt.collapsedAtTurn = turnNumber;
      collapsed = true;
    }

    if (!collapsed) continue;

    const deckPos: Vec3 = {
      x: wt.position.x,
      y: Number((wt.position.y + WATCHTOWER_DECK_HEIGHT_M).toFixed(3)),
      z: wt.position.z,
    };
    const dropped = dropCrittersFromCollapsedStructure({
      world,
      ...(bridges ? { bridges } : {}),
      watchtowers,
      critters,
      shooter,
      waterLevel,
      extraDownVy: WATCHTOWER_DROP_EXTRA_VY,
      isOnStructureNow: (pos) =>
        isPositionOnWatchtower(pos, { ...wt, intact: true }),
      isOnStructureBefore: (pos) =>
        isPositionOnWatchtower(pos, { ...wt, intact: true }),
      areTeammates,
      ...(onEnemyDamage ? { onEnemyDamage } : {}),
      onEnemyKo,
      ...(onWaterContact ? { onWaterContact } : {}),
      ...(preImpactPositions ? { preImpactPositions } : {}),
      ...(cushionedCritterIds ? { cushionedCritterIds } : {}),
    });

    events.push({
      type: "WATCHTOWER_COLLAPSED",
      watchtowerId: wt.id,
      position: deckPos,
      droppedCritterIds: dropped.droppedCritterIds,
      triggeredBy: shooter?.id ?? null,
    });
    events.push(...dropped.postDropEvents);

    if (onWatchtowerCollapsed) {
      onWatchtowerCollapsed(wt, dropped.droppedEnemyIds);
    }
  }

  return events;
}

/**
 * Trigger BFS chain-detonations of Blast Barrels (within `impactRadius + 1.8m`) and
 * Spark Mines (within `impactRadius`), carving craters, collapsing nearby bridges,
 * dealing radial damage + knockback, and capping chain depth.
 */
export function resolveBarrelChainDetonations(
  params: BarrelChainParams,
): EngineEvent[] {
  const {
    world,
    hazards,
    critters,
    shooter,
    initialImpacts,
    waterLevel,
    preImpactPositions,
    areTeammates,
    onEnemyDamage,
    onEnemyKo,
    onWaterContact,
    cushionedCritterIds,
    bridges,
    watchtowers,
    turnNumber,
    onBridgeCollapsed,
    onWatchtowerCollapsed,
  } = params;

  const events: EngineEvent[] = [];
  const queue: Array<{ hazard: HazardState; depth: number }> = [];
  const carveScale = world.mapScale === "grand" ? GRAND_CARVE_MULTIPLIER : 1.0;
  const barrelCarveRadius = Number(
    (BARREL_CARVE_RADIUS * carveScale).toFixed(4),
  );
  const mineCarveRadius = Number(
    (SPARK_MINE_CARVE_RADIUS * carveScale).toFixed(4),
  );

  const enqueueNearbyExplosives = (
    origin: Vec3,
    blastRadius: number,
    depth: number,
  ): void => {
    if (depth > MAX_BARREL_CHAIN_DEPTH) {
      return;
    }
    const barrelTriggerDist = blastRadius + BARREL_CHAIN_MARGIN;
    for (const h of hazards) {
      if (!h.active) continue;
      if (h.type !== "blast_barrel" && h.type !== "spark_mine") continue;
      const dist = Math.hypot(
        h.position.x - origin.x,
        h.position.y - origin.y,
        h.position.z - origin.z,
      );
      const triggerDist =
        h.type === "blast_barrel" ? barrelTriggerDist : blastRadius;
      if (dist <= triggerDist) {
        h.active = false;
        if (h.type === "spark_mine") {
          h.armed = true;
        }
        queue.push({ hazard: h, depth });
      }
    }
  };

  for (const imp of initialImpacts) {
    const impactRadius = Math.max(imp.damageRadius, imp.carveOp?.radius ?? 0);
    enqueueNearbyExplosives(imp.position, impactRadius, 1);
  }

  while (queue.length > 0) {
    const next = queue.shift();
    if (!next) break;
    const { hazard, depth } = next;
    const isMine = hazard.type === "spark_mine";
    const carveRadius = isMine ? mineCarveRadius : barrelCarveRadius;

    const blastRes = resolveRadialHazardBlast({
      world,
      hazard,
      hazardType: isMine ? "spark_mine" : "blast_barrel",
      carveRadius,
      damageRadius: isMine ? SPARK_MINE_DAMAGE_RADIUS : BARREL_DAMAGE_RADIUS,
      coreRadius: isMine ? 2.6 : 3.2,
      baseDamage: isMine ? SPARK_MINE_DAMAGE : BARREL_DAMAGE,
      knockback: isMine ? SPARK_MINE_KNOCKBACK : BARREL_KNOCKBACK,
      minFalloff: isMine ? 0.5 : 0.45,
      kbZeroX: isMine ? 0.35 : 0.5,
      kbMinY: isMine ? 0.75 : 0.55,
      kbAddY: isMine ? 1.15 : 0.9,
      critters,
      shooter,
      waterLevel,
      ...(depth === 1 && preImpactPositions ? { preImpactPositions } : {}),
      areTeammates,
      ...(onEnemyDamage
        ? {
            onEnemyDamage: (atk, dmg, src) => onEnemyDamage(atk, dmg, src),
          }
        : {}),
      onEnemyKo,
      ...(onWaterContact ? { onWaterContact } : {}),
      ...(cushionedCritterIds ? { cushionedCritterIds } : {}),
      ...(bridges ? { bridges } : {}),
    });

    events.push(...blastRes.events);

    // Blast Barrels & Spark Mines near rope bridges or watchtowers collapse them and drop standing critters!
    if ((bridges && bridges.length > 0) || (watchtowers && watchtowers.length > 0)) {
      const barrelImpact: ImpactEvent = {
        time: 0,
        position: { ...hazard.position },
        carveOp: blastRes.carveOp,
        damageRadius: isMine ? SPARK_MINE_DAMAGE_RADIUS : BARREL_DAMAGE_RADIUS,
        baseDamage: isMine ? SPARK_MINE_DAMAGE : BARREL_DAMAGE,
        knockback: isMine ? SPARK_MINE_KNOCKBACK : BARREL_KNOCKBACK,
      };
      if (bridges && bridges.length > 0) {
        events.push(
          ...resolveBridgeCollapseFromImpacts({
            world,
            bridges,
            ...(watchtowers ? { watchtowers } : {}),
            critters,
            shooter,
            impacts: [barrelImpact],
            waterLevel,
            turnNumber: turnNumber ?? 1,
            ...(depth === 1 && preImpactPositions ? { preImpactPositions } : {}),
            areTeammates,
            ...(onEnemyDamage
              ? {
                  onEnemyDamage: (atk, dmg) =>
                    onEnemyDamage(atk, dmg, isMine ? "spark_mine" : "blast_barrel"),
                }
              : {}),
            onEnemyKo,
            ...(onWaterContact ? { onWaterContact } : {}),
            ...(onBridgeCollapsed ? { onBridgeCollapsed } : {}),
          }),
        );
      }
      if (watchtowers && watchtowers.length > 0) {
        events.push(
          ...resolveWatchtowerCollapseFromImpacts({
            world,
            watchtowers,
            ...(bridges ? { bridges } : {}),
            critters,
            shooter,
            impacts: [barrelImpact],
            waterLevel,
            turnNumber: turnNumber ?? 1,
            ...(depth === 1 && preImpactPositions ? { preImpactPositions } : {}),
            areTeammates,
            ...(onEnemyDamage
              ? {
                  onEnemyDamage: (atk, dmg) =>
                    onEnemyDamage(atk, dmg, isMine ? "spark_mine" : "blast_barrel"),
                }
              : {}),
            onEnemyKo,
            ...(onWaterContact ? { onWaterContact } : {}),
            ...(onWatchtowerCollapsed ? { onWatchtowerCollapsed } : {}),
          }),
        );
      }
    }

    enqueueNearbyExplosives(
      hazard.position,
      isMine ? SPARK_MINE_DAMAGE_RADIUS : barrelCarveRadius,
      depth + 1,
    );
  }

  return events;
}

/** Deactivate hazards submerged by rising tide or left unsupported after crater carving. */
export function pruneSubmergedHazards(
  world: SdfWorld,
  hazards: HazardState[],
  waterLevel: number,
): void {
  for (const h of hazards) {
    if (!h.active) continue;
    if (
      h.position.y <= waterLevel ||
      !world.isSolid(h.position.x, h.position.y - 1.0, h.position.z)
    ) {
      h.active = false;
    }
  }
}
