import { computeCritterStats } from "./catalog.js";
import {
  computeFallDamage,
  safeNormalizeVec3,
  settleCritterPosition,
} from "./physics.js";
import type { SdfWorld } from "./sdf.js";
import type {
  CarveOp,
  CritterState,
  EngineEvent,
  HazardState,
  ImpactEvent,
  Vec3,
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

const GRAND_CARVE_MULTIPLIER = 1.35;
const CRITTER_HEIGHT_CENTER = 0.5;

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

  // 1. Spark Mine proximity blast (within 2.4m arms & detonates 2.2m crater, 42 dmg, 13 knockback + chains barrels)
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
      const op: CarveOp = {
        shape: "sphere",
        center: { ...h.position },
        radius: mineCarveRadius,
      };
      const dirtyChunks = world.applyCarve(op);
      if (dirtyChunks.length > 0) {
        events.push({ type: "TERRAIN_CARVED", op, dirtyChunks });
      }

      const allCritters = context?.critters ?? [critter];
      const shooter = context?.shooter ?? null;
      const areTeammates = context?.areTeammates ?? (() => false);
      const onEnemyDamage = context?.onEnemyDamage;
      const onEnemyKo = context?.onEnemyKo ?? (() => []);
      const onWaterContact = context?.onWaterContact;
      const affectedCritterIds: string[] = [];
      const postHazardEvents: EngineEvent[] = [];

      for (const target of allCritters) {
        if (!target.alive) continue;
        const dx = target.position.x - h.position.x;
        const dy = target.position.y + CRITTER_HEIGHT_CENTER - h.position.y;
        const dz = target.position.z - h.position.z;
        const blastDist = Math.hypot(dx, dy, dz);
        if (blastDist > SPARK_MINE_DAMAGE_RADIUS) continue;

        affectedCritterIds.push(target.id);
        const targetStats = computeCritterStats(target.species, target.equipped);
        const targetApex = target.apex ?? targetStats.apex;
        const bastionMult = targetApex === "bastion_tank" ? 0.9 : 1.0;

        let damage = Math.round(
          (blastDist <= 2.6
            ? SPARK_MINE_DAMAGE
            : Math.max(
                10,
                Math.round(
                  SPARK_MINE_DAMAGE *
                    (1 -
                      (blastDist - 2.6) /
                        (SPARK_MINE_DAMAGE_RADIUS - 2.6 + 0.8)),
                ),
              )) * bastionMult,
        );

        if (target.roundShieldRemaining > 0 && damage > 0) {
          target.roundShieldRemaining -= 1;
          damage = 0;
        }

        const kbDir = safeNormalizeVec3({
          x: Math.abs(dx) < 1e-4 && Math.abs(dz) < 1e-4 ? 0.35 : dx,
          y: Math.max(0.75, dy + 1.15),
          z: dz,
        }) ?? { x: 0, y: 1, z: 0 };

        const falloff = Math.max(
          0.5,
          1 - blastDist / (SPARK_MINE_DAMAGE_RADIUS + 1.0),
        );
        const kbMag =
          SPARK_MINE_KNOCKBACK * falloff * (1 - targetStats.knockbackResist);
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
        );
        const fallDmg = computeFallDamage(
          settled.fallDrop,
          targetStats.fallDamageResist,
        );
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
              ...onEnemyDamage(shooter, totalDamage, "spark_mine"),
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

      events.push({
        type: "HAZARD_TRIGGERED",
        hazardId: h.id,
        hazardType: "spark_mine",
        position: { ...h.position },
        affectedCritterIds,
      });
      events.push(...postHazardEvents);

      // Chain-trigger any nearby Blast Barrels caught in the Spark Mine blast!
      const chainShooter = context?.shooter ?? critter;
      const syntheticImpact: ImpactEvent = {
        time: 0,
        position: { ...h.position },
        carveOp: op,
        damageRadius: SPARK_MINE_DAMAGE_RADIUS,
        baseDamage: SPARK_MINE_DAMAGE,
        knockback: SPARK_MINE_KNOCKBACK,
      };
      events.push(
        ...resolveBarrelChainDetonations({
          world,
          hazards,
          critters: allCritters,
          shooter: chainShooter,
          initialImpacts: [syntheticImpact],
          waterLevel,
          areTeammates: context?.areTeammates ?? (() => false),
          ...(onEnemyDamage
            ? {
                onEnemyDamage: (atk, dmg) =>
                  onEnemyDamage(atk, dmg, "blast_barrel"),
              }
            : {}),
          onEnemyKo: context?.onEnemyKo ?? (() => []),
          ...(onWaterContact ? { onWaterContact } : {}),
        }),
      );

      return events;
    }
  }

  // 2. Thermal Steam Geyser launchpad (+9m duel / +14m grand vertical catapult)
  const launchHeight =
    world.mapScale === "grand"
      ? GRAND_GEYSER_LAUNCH_HEIGHT
      : GEYSER_LAUNCH_HEIGHT;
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
      events.push({
        type: "HAZARD_TRIGGERED",
        hazardId: h.id,
        hazardType: "steam_geyser",
        position: { ...h.position },
        affectedCritterIds: [critter.id],
      });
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

        const critterStats = computeCritterStats(
          critter.species,
          critter.equipped,
        );
        const critterApex = critter.apex ?? critterStats.apex;
        const bastionMult = critterApex === "bastion_tank" ? 0.9 : 1.0;
        const thornDmg = Math.round(THORN_DAMAGE * bastionMult);

        const prevHp = critter.hp;
        const wasAlive = critter.alive;
        if (critter.roundShieldRemaining > 0) {
          critter.roundShieldRemaining -= 1;
        } else {
          critter.hp = Math.max(0, critter.hp - thornDmg);
        }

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
            { x: dirX * 5.0, y: 4.5, z: dirZ * 5.0 },
            waterLevel,
          );
          critter.position = settled.position;
          critter.velocity = { x: 0, y: 0, z: 0 };
          nudgeDrowned = settled.drowned;
          const fallDmg = computeFallDamage(
            settled.fallDrop,
            critterStats.fallDamageResist,
          );
          if (fallDmg > 0) {
            critter.hp = Math.max(0, critter.hp - fallDmg);
          }
        }
        const thornDamageDealt = Math.max(0, prevHp - critter.hp);

        const thornFollowUpEvents: EngineEvent[] = [];
        const shooter = context?.shooter ?? null;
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

/** Input parameters for Blast Barrel chain-detonation resolution. */
export interface BarrelChainParams {
  world: SdfWorld;
  hazards: HazardState[];
  critters: CritterState[];
  shooter: CritterState;
  initialImpacts: readonly ImpactEvent[];
  waterLevel: number;
  preImpactPositions?: ReadonlyMap<string, Vec3>;
  areTeammates: (a: CritterState, b: CritterState) => boolean;
  onEnemyDamage?: (shooter: CritterState, damage: number) => EngineEvent[];
  onEnemyKo: (shooter: CritterState) => EngineEvent[];
  onWaterContact?: (
    critter: CritterState,
    attacker?: CritterState | null,
  ) => EngineEvent[];
}

/**
 * Trigger BFS chain-detonations of Blast Barrels hit within `impactRadius + 1.8m`,
 * carving sphere craters (2.8m duel / 3.78m grand), dealing 48 damage + 14 knockback,
 * and capping chain depth.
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
  } = params;

  const events: EngineEvent[] = [];
  const queue: Array<{ hazard: HazardState; depth: number }> = [];
  const carveScale = world.mapScale === "grand" ? GRAND_CARVE_MULTIPLIER : 1.0;
  const barrelCarveRadius = Number(
    (BARREL_CARVE_RADIUS * carveScale).toFixed(4),
  );

  const enqueueNearbyBarrels = (
    origin: Vec3,
    blastRadius: number,
    depth: number,
  ): void => {
    if (depth > MAX_BARREL_CHAIN_DEPTH) {
      return;
    }
    const triggerDist = blastRadius + BARREL_CHAIN_MARGIN;
    for (const h of hazards) {
      if (!h.active || h.type !== "blast_barrel") continue;
      const dist = Math.hypot(
        h.position.x - origin.x,
        h.position.y - origin.y,
        h.position.z - origin.z,
      );
      if (dist <= triggerDist) {
        h.active = false;
        queue.push({ hazard: h, depth });
      }
    }
  };

  for (const imp of initialImpacts) {
    const impactRadius = Math.max(imp.damageRadius, imp.carveOp?.radius ?? 0);
    enqueueNearbyBarrels(imp.position, impactRadius, 1);
  }

  while (queue.length > 0) {
    const next = queue.shift();
    if (!next) break;
    const { hazard, depth } = next;

    const op: CarveOp = {
      shape: "sphere",
      center: { ...hazard.position },
      radius: barrelCarveRadius,
    };
    const dirtyChunks = world.applyCarve(op);
    if (dirtyChunks.length > 0) {
      events.push({ type: "TERRAIN_CARVED", op, dirtyChunks });
    }

    const affectedCritterIds: string[] = [];
    const postBarrelEvents: EngineEvent[] = [];

    for (const target of critters) {
      if (!target.alive) continue;
      const curDx = target.position.x - hazard.position.x;
      const curDy = target.position.y + CRITTER_HEIGHT_CENTER - hazard.position.y;
      const curDz = target.position.z - hazard.position.z;
      let dist = Math.hypot(curDx, curDy, curDz);
      let dx = curDx;
      let dy = curDy;
      let dz = curDz;

      // Primary barrel blasts occur simultaneously with projectile impact
      if (depth === 1 && preImpactPositions) {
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

      if (dist > BARREL_DAMAGE_RADIUS) continue;

      affectedCritterIds.push(target.id);
      const targetStats = computeCritterStats(target.species, target.equipped);
      const targetApex = target.apex ?? targetStats.apex;
      const bastionMult = targetApex === "bastion_tank" ? 0.9 : 1.0;

      let damage = Math.round(
        (dist <= 3.2
          ? BARREL_DAMAGE
          : Math.max(
              10,
              Math.round(
                BARREL_DAMAGE *
                  (1 - (dist - 3.2) / (BARREL_DAMAGE_RADIUS - 3.2 + 0.8)),
              ),
            )) * bastionMult,
      );

      if (target.roundShieldRemaining > 0 && damage > 0) {
        target.roundShieldRemaining -= 1;
        damage = 0;
      }

      const kbDir = safeNormalizeVec3({
        x: Math.abs(dx) < 1e-4 && Math.abs(dz) < 1e-4 ? 0.5 : dx,
        y: Math.max(0.55, dy + 0.9),
        z: dz,
      }) ?? { x: 0, y: 1, z: 0 };

      const falloff = Math.max(0.45, 1 - dist / (BARREL_DAMAGE_RADIUS + 1.0));
      const kbMag =
        BARREL_KNOCKBACK * falloff * (1 - targetStats.knockbackResist);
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
      );
      const fallDmg = computeFallDamage(
        settled.fallDrop,
        targetStats.fallDamageResist,
      );
      const totalDamage = damage + fallDmg;
      target.position = settled.position;
      target.velocity = { x: 0, y: 0, z: 0 };
      target.hp = Math.max(0, target.hp - totalDamage);

      const isSelf = target.id === shooter.id;
      const isFriendly = !isSelf && areTeammates(shooter, target);
      if (!isSelf && !isFriendly) {
        shooter.damageDealt += totalDamage;
        if (onEnemyDamage) {
          postBarrelEvents.push(...onEnemyDamage(shooter, totalDamage));
        }
      }

      if (target.hp <= 0) {
        target.alive = false;
        target.hp = 0;
        if (!isSelf && !isFriendly) {
          const koEvs = onEnemyKo(shooter);
          if (koEvs) {
            postBarrelEvents.push(...koEvs);
          }
        }
      } else if (settled.drowned) {
        if (onWaterContact) {
          postBarrelEvents.push(...onWaterContact(target, shooter));
        } else {
          target.alive = false;
          target.hp = 0;
          if (!isSelf && !isFriendly) {
            const koEvs = onEnemyKo(shooter);
            if (koEvs) {
              postBarrelEvents.push(...koEvs);
            }
          }
        }
      }
    }

    events.push({
      type: "HAZARD_TRIGGERED",
      hazardId: hazard.id,
      hazardType: "blast_barrel",
      position: { ...hazard.position },
      affectedCritterIds,
    });
    events.push(...postBarrelEvents);

    enqueueNearbyBarrels(hazard.position, barrelCarveRadius, depth + 1);
  }

  return events;
}

/** Deactivate hazards submerged by rising tide or left floating after cliff crumble. */
export function pruneSubmergedHazards(
  world: SdfWorld,
  hazards: HazardState[],
  waterLevel: number,
): void {
  for (const h of hazards) {
    if (!h.active) continue;
    const surfY = world.getSurfaceY(h.position.x, h.position.z);
    if (
      h.position.y <= waterLevel ||
      surfY === null ||
      surfY < h.position.y - 1.5
    ) {
      h.active = false;
    }
  }
}
