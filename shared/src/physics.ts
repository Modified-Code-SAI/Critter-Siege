import {
  BOSS_TURRET_BREAK_STAGGER_DAMAGE,
  BOSS_VULNERABLE_DAMAGE_MULT,
  GADGET_CATALOG,
  KO_SCENARIO_IDS,
  SPECIES_SKILL_CATALOG,
  computeCritterStats,
  getBiomeMapSpec,
} from "./catalog.js";
import { distToSegment3DScalars, isFiniteVec3 } from "./math.js";
import type { SdfWorld } from "./sdf.js";
import type {
  ApexId,
  BossState,
  CarveOp,
  CritterHitResult,
  CritterState,
  DestructibleBridgeState,
  EvoPodState,
  GadgetId,
  HardpointSlot,
  ImpactEvent,
  KoScenarioId,
  MapScale,
  MutationId,
  ShotSimulationResult,
  SpeciesId,
  SpeciesSkillId,
  TrickshotTag,
  UpdraftZone,
  Vec3,
  WatchtowerAnchor,
} from "./types.js";

export type {
  CritterHitResult,
  ImpactEvent,
  ShotSimulationResult,
};

/** World gravitational acceleration in m/s^2. */
export const GRAVITY = 18.0;

/** Maximum effective range in meters of the Gale Scatter wide-cone wind shotgun. */
export const GALE_SCATTER_REACH = 6.0;

/** Minimum normalized dot product (~31.8° half-angle / ~63.6° full spread) for Gale Scatter cone hits beyond point-blank. */
export const GALE_SCATTER_CONE_MIN_DOT = 0.85;

/** Base delay in seconds from Scatter Bomb canister split to the first fragmentation bomblet detonation. */
export const SCATTER_BOMB_SPLIT_BASE_SEC = 0.48;

/** Stagger interval in seconds between consecutive Scatter Bomb fragmentation bomblet detonations. */
export const SCATTER_BOMB_SPLIT_STAGGER_SEC = 0.035;

/** Minimum vertical drop in meters onto solid rock before fall damage applies. */
export const FALL_DAMAGE_THRESHOLD_M = 7.5;
/** Fall damage dealt per meter dropped beyond the safe threshold. */
export const FALL_DAMAGE_PER_METER = 3.5;
/** Maximum fall damage dealt from a single drop onto solid rock. */
export const FALL_DAMAGE_MAX = 25;

/** Core impact radius in meters that awards full 100% direct-hit blast damage. */
export const DIRECT_HIT_RADIUS_M = 1.25;
/** Precision damage multiplier granted when a shot is released inside the Perfect Launch sweet spot. */
export const PERFECT_LAUNCH_DAMAGE_MULT = 1.1;

/** Retreat Brace knockback velocity multiplier (-40% knockback velocity). */
export const BRACE_KNOCKBACK_MULT = 0.6;
/** Retreat Brace splash damage multiplier (-20% splash damage). */
export const BRACE_SPLASH_DAMAGE_MULT = 0.8;
/** Retreat Brace direct-hit damage multiplier (-10% direct-hit damage). */
export const BRACE_DIRECT_DAMAGE_MULT = 0.9;

/** Minimum explosion base damage required to collapse a rope bridge span immediately. */
export const BRIDGE_COLLAPSE_DAMAGE_THRESHOLD = 30;
/** Proximity radius (meters) from a bridge anchor or span midpoint within which an explosion collapses the bridge. */
export const BRIDGE_COLLAPSE_PROXIMITY_M = 4.5;
/** Extra downward momentum applied to critters dropped when a rope bridge collapses underfoot. */
export const BRIDGE_DROP_EXTRA_VY = -4.5;

/** Collision sphere radius (meters) of the Ironback Dreadnought's armored carapace body. */
export const BOSS_BODY_RADIUS = 2.6;
/** Vertical offset (meters) from Boss base feet to armored carapace center. */
export const BOSS_BODY_CENTER_Y = 1.6;
/** Weak-point hitbox sphere radius (meters) for each top-mounted Boss mortar turret. */
export const BOSS_TURRET_RADIUS = 1.15;
/** Bonus damage multiplier applied when striking an intact Boss mortar turret. */
export const BOSS_TURRET_BONUS_MULT = 1.25;

const DUEL_MIN_LAUNCH_SPEED = 9.0;
const DUEL_MAX_LAUNCH_SPEED = 27.5;
const GRAND_MIN_LAUNCH_SPEED = 11.0;
const GRAND_MAX_LAUNCH_SPEED = 42.0;
/** Crater/blast scale multiplier applied on 144m Grand islands relative to 60m Duel islands. */
export const GRAND_CARVE_MULTIPLIER = 1.35;
const SIM_DT = 0.025;
const WORLD_MIN_XZ = -6.0;
const WORLD_MIN_Y = -6.0;
const CRITTER_RADIUS = 0.55;
/** Vertical offset from critter feet position to body hitbox center in meters. */
export const CRITTER_HEIGHT_CENTER = 0.5;
const MAX_KB_SPEED = 34.0;
const SIEGE_SNIPER_MIN_RANGE_M = 22.0;

/** Complete input parameters for simulating a fired artillery or melee action. */
export interface ShotParams {
  shooterId: string;
  gadgetId: GadgetId;
  origin: Vec3;
  direction: Vec3;
  power: number;
  droneTarget?: Vec3;
  perfectLaunch?: boolean;
  species: SpeciesId;
  equipped: Partial<Record<HardpointSlot, MutationId>>;
  apex: ApexId | null;
  knockbackScale?: number;
}

/** Normalize a 3D vector, returning null if zero-length or non-finite. */
export function safeNormalizeVec3(v: Vec3): Vec3 | null {
  if (!isFiniteVec3(v)) {
    return null;
  }
  const len = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(len) || len < 1e-6) {
    return null;
  }
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

/**
 * Compute fair fall damage when a critter drops more than 7.5m onto solid rock:
 * `(drop - 7.5) * 3.5` capped at 25, reduced by `fallDamageResist` (e.g. 0.5 for Spring Paws).
 */
export function computeFallDamage(
  dropMeters: number,
  fallDamageResist = 0,
): number {
  if (!Number.isFinite(dropMeters) || dropMeters <= FALL_DAMAGE_THRESHOLD_M) {
    return 0;
  }
  const clampedResist = Number.isFinite(fallDamageResist)
    ? Math.max(0, Math.min(1, fallDamageResist))
    : 0;
  const raw = Math.min(
    FALL_DAMAGE_MAX,
    (dropMeters - FALL_DAMAGE_THRESHOLD_M) * FALL_DAMAGE_PER_METER,
  );
  return Math.round(raw * (1 - clampedResist));
}

/** Apply Retreat Brace damage mitigation (-20% splash, -10% direct) when `braced === true`. */
export function applyBraceDamageMitigation(
  rawDamage: number,
  braced: boolean | undefined,
  isDirect: boolean,
): number {
  if (!braced || !Number.isFinite(rawDamage) || rawDamage <= 0) {
    return rawDamage;
  }
  const mult = isDirect ? BRACE_DIRECT_DAMAGE_MULT : BRACE_SPLASH_DAMAGE_MULT;
  return Math.round(rawDamage * mult);
}

/** Return Retreat Brace knockback velocity multiplier (0.6 when braced, 1.0 otherwise). */
export function getBraceKnockbackMultiplier(
  braced: boolean | undefined,
): number {
  return braced ? BRACE_KNOCKBACK_MULT : 1.0;
}

/** Deterministic deck Y height along a destructible rope bridge at parameter `t` in [0, 1]. */
export function sampleBridgeDeckY(
  bridge: Pick<DestructibleBridgeState, "start" | "end">,
  t: number,
): number {
  const ct = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
  const span = Math.hypot(
    bridge.end.x - bridge.start.x,
    bridge.end.z - bridge.start.z,
  );
  const sag = Math.min(0.45, span * 0.025);
  return (
    bridge.start.y +
    (bridge.end.y - bridge.start.y) * ct -
    4 * ct * (1 - ct) * sag
  );
}

/** Result of sampling walkable deck support on an intact destructible rope bridge. */
export interface BridgeSupportSample {
  y: number;
  t: number;
  bridge: DestructibleBridgeState;
}

/**
 * Sample deterministic walkable surface support at world XZ across all intact rope bridges.
 * When `refY` is provided, only matches bridges within vertical standing range (`[deckY - 1.25, deckY + 2.4]`)
 * so critters walking beneath a bridge in a canyon never snap upward onto the deck.
 */
export function sampleBridgeSupport(
  x: number,
  z: number,
  bridges?: readonly DestructibleBridgeState[],
  refY?: number,
): BridgeSupportSample | null {
  if (!bridges || bridges.length === 0 || !Number.isFinite(x) || !Number.isFinite(z)) {
    return null;
  }
  let best: BridgeSupportSample | null = null;
  for (const bridge of bridges) {
    if (!bridge.intact) continue;
    const dx = bridge.end.x - bridge.start.x;
    const dz = bridge.end.z - bridge.start.z;
    const lenSq = dx * dx + dz * dz;
    if (lenSq < 1e-6) continue;
    const rawT = ((x - bridge.start.x) * dx + (z - bridge.start.z) * dz) / lenSq;
    if (rawT < -0.05 || rawT > 1.05) continue;
    const ct = Math.max(0, Math.min(1, rawT));
    const projX = bridge.start.x + dx * ct;
    const projZ = bridge.start.z + dz * ct;
    const perpDist = Math.hypot(x - projX, z - projZ);
    if (perpDist > bridge.width * 0.5 + 0.35) continue;
    const deckY = sampleBridgeDeckY(bridge, ct);
    if (refY !== undefined && Number.isFinite(refY)) {
      if (refY < deckY - 1.25 || refY > deckY + 2.4) continue;
    }
    if (!best || deckY > best.y) {
      best = { y: deckY, t: ct, bridge };
    }
  }
  return best;
}

/** Returns true when a critter position lies atop a specific rope bridge span. */
export function isPositionOnBridge(
  pos: Readonly<Vec3>,
  bridge: Pick<DestructibleBridgeState, "start" | "end" | "width">,
): boolean {
  const dx = bridge.end.x - bridge.start.x;
  const dz = bridge.end.z - bridge.start.z;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-6) return false;
  const rawT = ((pos.x - bridge.start.x) * dx + (pos.z - bridge.start.z) * dz) / lenSq;
  if (rawT < -0.05 || rawT > 1.05) return false;
  const ct = Math.max(0, Math.min(1, rawT));
  const projX = bridge.start.x + dx * ct;
  const projZ = bridge.start.z + dz * ct;
  const perpDist = Math.hypot(pos.x - projX, pos.z - projZ);
  if (perpDist > bridge.width * 0.5 + 0.55) return false;
  const deckY = sampleBridgeDeckY(bridge, ct);
  return Math.abs(pos.y - deckY) <= 2.0;
}

/**
 * Evaluate whether a damaging explosion hits or immediately collapses an intact rope bridge
 * (triggers collapse when blast deals >= 30 damage across the span OR lands <= 4.5m of an anchor/midpoint).
 */
export function evaluateImpactBridgeHit(
  impact: Readonly<ImpactEvent>,
  bridge: Readonly<DestructibleBridgeState>,
): { hit: boolean; damage: number; collapses: boolean } {
  if (!bridge.intact || (impact.baseDamage <= 0 && impact.carveOp === null)) {
    return { hit: false, damage: 0, collapses: false };
  }
  const midX = (bridge.start.x + bridge.end.x) * 0.5;
  const midY = sampleBridgeDeckY(bridge, 0.5);
  const midZ = (bridge.start.z + bridge.end.z) * 0.5;
  const distA = Math.hypot(
    impact.position.x - bridge.start.x,
    impact.position.y - bridge.start.y,
    impact.position.z - bridge.start.z,
  );
  const distB = Math.hypot(
    impact.position.x - bridge.end.x,
    impact.position.y - bridge.end.y,
    impact.position.z - bridge.end.z,
  );
  const distMid = Math.hypot(
    impact.position.x - midX,
    impact.position.y - midY,
    impact.position.z - midZ,
  );
  const distSeg = distToSegment3DScalars(
    impact.position.x,
    impact.position.y,
    impact.position.z,
    bridge.start.x,
    bridge.start.y,
    bridge.start.z,
    bridge.end.x,
    bridge.end.y,
    bridge.end.z,
  );
  const nearAnchorOrMid =
    Math.min(distA, distB, distMid) <= BRIDGE_COLLAPSE_PROXIMITY_M;
  const reach = Math.max(
    BRIDGE_COLLAPSE_PROXIMITY_M,
    impact.damageRadius,
    impact.carveOp?.radius ?? 0,
  );
  if (!nearAnchorOrMid && distSeg > reach) {
    return { hit: false, damage: 0, collapses: false };
  }
  const damage = Math.max(0, Math.round(impact.baseDamage));
  const collapses =
    nearAnchorOrMid ||
    damage >= BRIDGE_COLLAPSE_DAMAGE_THRESHOLD ||
    bridge.hp - damage <= 0;
  return { hit: true, damage, collapses };
}

/** Walkable elevated deck height above watchtower base anchor in meters. */
export const WATCHTOWER_DECK_HEIGHT_M = 5.5;
/** Walkable circular deck radius of a Fortress Watchtower in meters. */
export const WATCHTOWER_DECK_RADIUS_M = 1.85;
/** Minimum explosion base damage required to collapse a Fortress Watchtower immediately. */
export const WATCHTOWER_COLLAPSE_DAMAGE_THRESHOLD = 28;
/** Proximity radius (meters) within which an explosion collapses a Fortress Watchtower. */
export const WATCHTOWER_COLLAPSE_PROXIMITY_M = 4.2;
/** Extra downward velocity applied to critters dropped when a watchtower collapses underfoot. */
export const WATCHTOWER_DROP_EXTRA_VY = -5.0;

/** Result of sampling walkable deck support on an intact Fortress Watchtower. */
export interface WatchtowerSupportSample {
  y: number;
  watchtower: WatchtowerAnchor;
}

/**
 * Sample deterministic walkable surface support at world XZ across all intact Fortress Watchtowers.
 * Matches only when `refY` (if supplied) is within `[deckY - 1.25, deckY + 2.4]` so critters
 * walking beneath or near the watchtower base do not snap upward onto the upper deck.
 */
export function sampleWatchtowerSupport(
  x: number,
  z: number,
  watchtowers?: readonly WatchtowerAnchor[],
  refY?: number,
): WatchtowerSupportSample | null {
  if (
    !watchtowers ||
    watchtowers.length === 0 ||
    !Number.isFinite(x) ||
    !Number.isFinite(z)
  ) {
    return null;
  }
  let best: WatchtowerSupportSample | null = null;
  for (const wt of watchtowers) {
    if (wt.intact === false) continue;
    const horizDist = Math.hypot(x - wt.position.x, z - wt.position.z);
    if (horizDist > WATCHTOWER_DECK_RADIUS_M) continue;
    const deckY = wt.position.y + WATCHTOWER_DECK_HEIGHT_M;
    if (refY !== undefined && Number.isFinite(refY)) {
      if (refY < deckY - 1.25 || refY > deckY + 2.4) continue;
    }
    if (!best || deckY > best.y) {
      best = { y: deckY, watchtower: wt };
    }
  }
  return best;
}

/** Returns true when a critter position lies atop a specific Fortress Watchtower deck. */
export function isPositionOnWatchtower(
  pos: Readonly<Vec3>,
  wt: Readonly<WatchtowerAnchor>,
): boolean {
  if (wt.intact === false) return false;
  const horizDist = Math.hypot(pos.x - wt.position.x, pos.z - wt.position.z);
  if (horizDist > WATCHTOWER_DECK_RADIUS_M + 0.35) return false;
  const deckY = wt.position.y + WATCHTOWER_DECK_HEIGHT_M;
  return Math.abs(pos.y - deckY) <= 2.0;
}

/**
 * Evaluate whether a damaging explosion hits or collapses an intact Fortress Watchtower.
 */
export function evaluateImpactWatchtowerHit(
  impact: Readonly<ImpactEvent>,
  wt: Readonly<WatchtowerAnchor>,
): { hit: boolean; damage: number; collapses: boolean } {
  if (
    wt.intact === false ||
    (impact.baseDamage <= 0 && impact.carveOp === null)
  ) {
    return { hit: false, damage: 0, collapses: false };
  }
  const baseDist = Math.hypot(
    impact.position.x - wt.position.x,
    impact.position.y - wt.position.y,
    impact.position.z - wt.position.z,
  );
  const deckY = wt.position.y + WATCHTOWER_DECK_HEIGHT_M;
  const segDist = distToSegment3DScalars(
    impact.position.x,
    impact.position.y,
    impact.position.z,
    wt.position.x,
    wt.position.y,
    wt.position.z,
    wt.position.x,
    deckY,
    wt.position.z,
  );
  const reach = Math.max(
    WATCHTOWER_COLLAPSE_PROXIMITY_M,
    impact.damageRadius,
    impact.carveOp?.radius ?? 0,
  );
  if (segDist > reach && baseDist > reach) {
    return { hit: false, damage: 0, collapses: false };
  }
  const damage = Math.max(0, Math.round(impact.baseDamage));
  const curHp = wt.hp ?? 70;
  const collapses =
    baseDist <= WATCHTOWER_COLLAPSE_PROXIMITY_M ||
    damage >= WATCHTOWER_COLLAPSE_DAMAGE_THRESHOLD ||
    curHp - damage <= 0;
  return { hit: true, damage, collapses };
}

/** Deterministic world-space coordinates for the Ironback Dreadnought's dual top-mounted mortar turrets. */
export function getBossTurretPositions(
  boss: Pick<BossState, "position" | "yaw" | "radius">,
): { left: Vec3; right: Vec3 } {
  const fx = Math.sin(boss.yaw);
  const fz = Math.cos(boss.yaw);
  const rx = Math.cos(boss.yaw);
  const rz = -Math.sin(boss.yaw);
  const lateral = boss.radius * 0.58;
  const forward = 0.2;
  const turretY = boss.position.y + 2.65;
  return {
    left: {
      x: Number((boss.position.x - rx * lateral + fx * forward).toFixed(4)),
      y: Number(turretY.toFixed(4)),
      z: Number((boss.position.z - rz * lateral + fz * forward).toFixed(4)),
    },
    right: {
      x: Number((boss.position.x + rx * lateral + fx * forward).toFixed(4)),
      y: Number(turretY.toFixed(4)),
      z: Number((boss.position.z + rz * lateral + fz * forward).toFixed(4)),
    },
  };
}

/** Sweep a projectile step segment [prevPos, pos] against the Ironback Dreadnought's carapace & intact turrets. */
export function findBossCollision(
  boss: BossState | null | undefined,
  prevPos: Vec3,
  pos: Vec3,
): { hitPos: Vec3; part: "body" | "left_turret" | "right_turret" } | null {
  if (!boss || !boss.alive) {
    return null;
  }
  const segX = pos.x - prevPos.x;
  const segY = pos.y - prevPos.y;
  const segZ = pos.z - prevPos.z;
  const segLenSq = segX * segX + segY * segY + segZ * segZ;

  const turrets = getBossTurretPositions(boss);
  const spheres: Array<{
    center: Vec3;
    radius: number;
    part: "body" | "left_turret" | "right_turret";
  }> = [];
  if (boss.leftTurretHp > 0) {
    spheres.push({
      center: turrets.left,
      radius: BOSS_TURRET_RADIUS,
      part: "left_turret",
    });
  }
  if (boss.rightTurretHp > 0) {
    spheres.push({
      center: turrets.right,
      radius: BOSS_TURRET_RADIUS,
      part: "right_turret",
    });
  }
  spheres.push({
    center: {
      x: boss.position.x,
      y: boss.position.y + BOSS_BODY_CENTER_Y,
      z: boss.position.z,
    },
    radius: boss.radius,
    part: "body",
  });

  let bestPart: "body" | "left_turret" | "right_turret" | null = null;
  let bestT = Infinity;

  for (const s of spheres) {
    const dist = distToSegment3DScalars(
      s.center.x,
      s.center.y,
      s.center.z,
      prevPos.x,
      prevPos.y,
      prevPos.z,
      pos.x,
      pos.y,
      pos.z,
    );
    if (dist <= s.radius) {
      const t =
        segLenSq > 1e-10
          ? Math.max(
              0,
              Math.min(
                1,
                ((s.center.x - prevPos.x) * segX +
                  (s.center.y - prevPos.y) * segY +
                  (s.center.z - prevPos.z) * segZ) /
                  segLenSq,
              ),
            )
          : 1;
      const preferTurret =
        Math.abs(t - bestT) <= 0.05 &&
        bestPart === "body" &&
        s.part !== "body";
      if (t < bestT - 0.05 || preferTurret || bestPart === null) {
        bestT = t;
        bestPart = s.part;
      }
    }
  }

  if (!bestPart) {
    return null;
  }
  return {
    part: bestPart,
    hitPos: {
      x: prevPos.x + segX * bestT,
      y: prevPos.y + segY * bestT,
      z: prevPos.z + segZ * bestT,
    },
  };
}

/** Aggregated result of applying weapon/hazard impacts against the Ironback Dreadnought Boss. */
export interface BossHitEvaluation {
  totalBossDamage: number;
  carapaceDamage: number;
  leftTurretDamage: number;
  rightTurretDamage: number;
  hitLeftTurret: boolean;
  hitRightTurret: boolean;
  brokeLeftTurret: boolean;
  brokeRightTurret: boolean;
  staggerBonusDamage: number;
  becameVulnerable: boolean;
  defeated: boolean;
}

/**
 * Evaluate and apply damaging impacts against the Ironback Dreadnought's dual turrets and carapace.
 * Hitting an intact turret deals 1.25x bonus turret damage; breaking a turret inflicts 35 stagger
 * damage and sets `staggeredTurns`; breaking both turrets exposes `boss.vulnerable = true` (1.35x carapace damage).
 */
export function applyImpactsToBoss(
  boss: BossState,
  impacts: readonly ImpactEvent[],
  damageMult = 1.0,
): BossHitEvaluation {
  const result: BossHitEvaluation = {
    totalBossDamage: 0,
    carapaceDamage: 0,
    leftTurretDamage: 0,
    rightTurretDamage: 0,
    hitLeftTurret: false,
    hitRightTurret: false,
    brokeLeftTurret: false,
    brokeRightTurret: false,
    staggerBonusDamage: 0,
    becameVulnerable: false,
    defeated: false,
  };
  if (!boss.alive || impacts.length === 0) {
    return result;
  }

  const safeMult =
    Number.isFinite(damageMult) && damageMult > 0 ? damageMult : 1.0;
  const turrets = getBossTurretPositions(boss);
  const bodyCenter: Vec3 = {
    x: boss.position.x,
    y: boss.position.y + BOSS_BODY_CENTER_Y,
    z: boss.position.z,
  };

  for (const imp of impacts) {
    if (imp.baseDamage <= 0 || imp.damageRadius <= 0) continue;

    let hitAnyTurret = false;

    // 1. Evaluate Left Turret weak point
    if (boss.leftTurretHp > 0) {
      const distL = Math.hypot(
        imp.position.x - turrets.left.x,
        imp.position.y - turrets.left.y,
        imp.position.z - turrets.left.z,
      );
      const turretReach = imp.damageRadius + BOSS_TURRET_RADIUS;
      if (distL <= turretReach) {
        const directCore = DIRECT_HIT_RADIUS_M + BOSS_TURRET_RADIUS;
        const falloff =
          distL <= directCore
            ? 1.0
            : 0.35 +
              0.65 *
                Math.pow(
                  1 -
                    Math.max(
                      0,
                      Math.min(
                        1,
                        (distL - directCore) /
                          Math.max(0.01, turretReach - directCore),
                      ),
                    ),
                  2,
                );
        const tDmg = Math.max(
          1,
          Math.round(imp.baseDamage * falloff * safeMult * BOSS_TURRET_BONUS_MULT),
        );
        boss.leftTurretHp = Math.max(0, boss.leftTurretHp - tDmg);
        result.leftTurretDamage += tDmg;
        result.hitLeftTurret = true;
        hitAnyTurret = true;
        if (boss.leftTurretHp <= 0) {
          result.brokeLeftTurret = true;
          result.staggerBonusDamage += BOSS_TURRET_BREAK_STAGGER_DAMAGE;
          boss.staggeredTurns = Math.max(boss.staggeredTurns, 1);
        }
      }
    }

    // 2. Evaluate Right Turret weak point
    if (boss.rightTurretHp > 0) {
      const distR = Math.hypot(
        imp.position.x - turrets.right.x,
        imp.position.y - turrets.right.y,
        imp.position.z - turrets.right.z,
      );
      const turretReach = imp.damageRadius + BOSS_TURRET_RADIUS;
      if (distR <= turretReach) {
        const directCore = DIRECT_HIT_RADIUS_M + BOSS_TURRET_RADIUS;
        const falloff =
          distR <= directCore
            ? 1.0
            : 0.35 +
              0.65 *
                Math.pow(
                  1 -
                    Math.max(
                      0,
                      Math.min(
                        1,
                        (distR - directCore) /
                          Math.max(0.01, turretReach - directCore),
                      ),
                    ),
                  2,
                );
        const tDmg = Math.max(
          1,
          Math.round(imp.baseDamage * falloff * safeMult * BOSS_TURRET_BONUS_MULT),
        );
        boss.rightTurretHp = Math.max(0, boss.rightTurretHp - tDmg);
        result.rightTurretDamage += tDmg;
        result.hitRightTurret = true;
        hitAnyTurret = true;
        if (boss.rightTurretHp <= 0) {
          result.brokeRightTurret = true;
          result.staggerBonusDamage += BOSS_TURRET_BREAK_STAGGER_DAMAGE;
          boss.staggeredTurns = Math.max(boss.staggeredTurns, 1);
        }
      }
    }

    // Check dual-turret break vulnerability state BEFORE carapace multiplier so breaking the 2nd turret exposes core!
    if (boss.leftTurretHp <= 0 && boss.rightTurretHp <= 0 && !boss.vulnerable) {
      boss.vulnerable = true;
      result.becameVulnerable = true;
    }

    // 3. Evaluate main armored carapace body
    const distBody = Math.hypot(
      imp.position.x - bodyCenter.x,
      imp.position.y - bodyCenter.y,
      imp.position.z - bodyCenter.z,
    );
    const bodyReach = imp.damageRadius + boss.radius;
    if (distBody <= bodyReach || hitAnyTurret) {
      const directCore = DIRECT_HIT_RADIUS_M + boss.radius * 0.75;
      const bodyFalloff =
        distBody <= directCore || hitAnyTurret
          ? 1.0
          : 0.28 +
            0.72 *
              Math.pow(
                1 -
                  Math.max(
                    0,
                    Math.min(
                      1,
                      (distBody - directCore) /
                        Math.max(0.01, bodyReach - directCore),
                    ),
                  ),
                2,
              );
      const vulnMult = boss.vulnerable ? BOSS_VULNERABLE_DAMAGE_MULT : 1.0;
      const cDmg = Math.max(
        1,
        Math.round(imp.baseDamage * bodyFalloff * safeMult * vulnMult),
      );
      result.carapaceDamage += cDmg;
    }
  }

  result.totalBossDamage = result.carapaceDamage + result.staggerBonusDamage;
  if (result.totalBossDamage > 0) {
    boss.hp = Math.max(0, boss.hp - result.totalBossDamage);
    if (boss.hp <= 0) {
      boss.alive = false;
      result.defeated = true;
    }
  }

  return result;
}

function clampPower(power: number): number {
  if (!Number.isFinite(power)) {
    return 0.5;
  }
  return Math.max(0.1, Math.min(1.0, power));
}

/** Return deterministic [minSpeed, maxSpeed] bounds in m/s for a gadget, mapScale, and optional speedMultiplier. */
export function getLaunchSpeedBounds(
  gadgetId: GadgetId,
  mapScale: MapScale = "duel",
  speedMultiplier = 1.0,
): { min: number; max: number } {
  const safeMult =
    Number.isFinite(speedMultiplier) && speedMultiplier > 0
      ? speedMultiplier
      : 1.0;
  const isGrand = mapScale === "grand";
  let raw: { min: number; max: number };
  if (gadgetId === "burrow_bore") {
    raw = isGrand ? { min: 20.0, max: 40.0 } : { min: 15.0, max: 29.0 };
  } else if (gadgetId === "seeker_firefly") {
    const spd = isGrand ? 32.0 : 22.0;
    raw = { min: spd, max: spd };
  } else {
    raw = isGrand
      ? { min: GRAND_MIN_LAUNCH_SPEED, max: GRAND_MAX_LAUNCH_SPEED }
      : { min: DUEL_MIN_LAUNCH_SPEED, max: DUEL_MAX_LAUNCH_SPEED };
  }
  return { min: raw.min * safeMult, max: raw.max * safeMult };
}

/**
 * Compute deterministic projectile launch speed in m/s for a gadget, power [0.1..1.0], mapScale,
 * and optional speedMultiplier (e.g. 1.12 for Quill Hedgehog).
 * Uses kinetic-energy / linear-range interpolation (`sqrt(min^2 + p * (max^2 - min^2))`) so every
 * power % step yields uniform horizontal range progression across the bar.
 */
export function computeLaunchSpeed(
  gadgetId: GadgetId,
  power: number,
  mapScale: MapScale = "duel",
  speedMultiplier = 1.0,
): number {
  const p = clampPower(power);
  const { min, max } = getLaunchSpeedBounds(gadgetId, mapScale, speedMultiplier);
  if (max <= min) {
    return min;
  }
  const minSq = min * min;
  const maxSq = max * max;
  return Math.sqrt(minSq + p * (maxSq - minSq));
}

/**
 * Exact algebraic inverse of `computeLaunchSpeed`: maps a desired launch speed (m/s)
 * back to raw unclamped power on the linear-range kinetic-energy curve.
 * Returns `0.5` for fixed-speed gadgets (e.g. `seeker_firefly`) or non-finite inputs.
 */
export function powerFromLaunchSpeed(
  gadgetId: GadgetId,
  speed: number,
  mapScale: MapScale = "duel",
  speedMultiplier = 1.0,
): number {
  const { min, max } = getLaunchSpeedBounds(gadgetId, mapScale, speedMultiplier);
  if (!Number.isFinite(speed) || max <= min + 1e-4) {
    return 0.5;
  }
  const minSq = min * min;
  const maxSq = max * max;
  return (speed * speed - minSq) / Math.max(1e-4, maxSq - minSq);
}

const LAND_KO_SCENARIOS: readonly KoScenarioId[] = KO_SCENARIO_IDS.filter(
  (id) => id !== "rubber_ducky_float",
);

/** Deterministically pick a synchronized 3D KO comedy gag (water KOs always get `rubber_ducky_float`). */
export function pickDeterministicKoScenario(
  drowned: boolean,
  critterId: string,
  pos: Readonly<Vec3>,
): KoScenarioId {
  if (drowned) {
    return "rubber_ducky_float";
  }
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < critterId.length; i++) {
    hash = Math.imul(hash ^ critterId.charCodeAt(i), 16777619) >>> 0;
  }
  hash = Math.imul(hash ^ Math.round(pos.x * 10), 16777619) >>> 0;
  hash = Math.imul(hash ^ Math.round(pos.y * 10), 16777619) >>> 0;
  hash = Math.imul(hash ^ Math.round(pos.z * 10), 16777619) >>> 0;
  return (
    LAND_KO_SCENARIOS[hash % Math.max(1, LAND_KO_SCENARIOS.length)] ??
    "stratosphere_yeet"
  );
}

function isOutOfBounds(world: SdfWorld, p: Vec3): boolean {
  return (
    p.x < WORLD_MIN_XZ ||
    p.x > world.worldWidth + 6.0 ||
    p.z < WORLD_MIN_XZ ||
    p.z > world.worldDepth + 6.0 ||
    p.y < WORLD_MIN_Y
  );
}

/** Evaluate whether a point remains solid after applying pending CarveOps without mutating SdfWorld. */
function isSolidAfterCarves(
  world: SdfWorld,
  carveOps: readonly CarveOp[],
  x: number,
  y: number,
  z: number,
): boolean {
  if (!world.isSolid(x, y, z)) {
    return false;
  }
  if (carveOps.length === 0) {
    return true;
  }
  for (const op of carveOps) {
    if (op.shape === "capsule" && op.end) {
      if (
        distToSegment3DScalars(
          x,
          y,
          z,
          op.center.x,
          op.center.y,
          op.center.z,
          op.end.x,
          op.end.y,
          op.end.z,
        ) < op.radius
      ) {
        return false;
      }
    } else {
      const d = Math.hypot(x - op.center.x, y - op.center.y, z - op.center.z);
      if (d < op.radius) {
        return false;
      }
    }
  }
  return true;
}

function bisectSolidImpact(world: SdfWorld, prevPos: Vec3, pos: Vec3): Vec3 {
  if (world.isSolid(prevPos.x, prevPos.y, prevPos.z)) {
    return { ...pos };
  }
  let ax = prevPos.x;
  let ay = prevPos.y;
  let az = prevPos.z;
  let bx = pos.x;
  let by = pos.y;
  let bz = pos.z;
  for (let iter = 0; iter < 5; iter++) {
    const mx = (ax + bx) * 0.5;
    const my = (ay + by) * 0.5;
    const mz = (az + bz) * 0.5;
    if (world.isSolid(mx, my, mz)) {
      bx = mx;
      by = my;
      bz = mz;
    } else {
      ax = mx;
      ay = my;
      az = mz;
    }
  }
  return { x: bx, y: by, z: bz };
}

/**
 * Compute accurate visual crater/ring radius and splash damage radius for a weapon
 * given `mapScale` (1.35x on Grand) and optional shooter `carveMultiplier`.
 */
export function computePreviewBlastRadius(
  gadgetId: GadgetId,
  mapScale: MapScale,
  carveMultiplier = 1.0,
): { visualRadius: number; damageRadius: number } {
  const gadget = GADGET_CATALOG[gadgetId];
  if (!gadget || !gadget.turnEnding) {
    return { visualRadius: 0, damageRadius: 0 };
  }
  const mapCarveScale = mapScale === "grand" ? GRAND_CARVE_MULTIPLIER : 1.0;
  const safeCarveMult =
    Number.isFinite(carveMultiplier) && carveMultiplier > 0
      ? carveMultiplier
      : 1.0;
  const carveMult = safeCarveMult * mapCarveScale;

  if (gadgetId === "quake_club") {
    return {
      visualRadius: GALE_SCATTER_REACH,
      damageRadius: GALE_SCATTER_REACH,
    };
  }
  if (gadgetId === "burrow_bore") {
    const r = Number((gadget.carveRadius * carveMult).toFixed(4));
    return {
      visualRadius: r,
      damageRadius: Number((r * 1.5).toFixed(4)),
    };
  }
  if (gadgetId === "spore_burst") {
    const spread = 2.4 * mapCarveScale;
    const subCarve = gadget.carveRadius * 0.65 * carveMult;
    const subDmg = 2.9 * mapCarveScale;
    return {
      visualRadius: Number((spread + subCarve).toFixed(4)),
      damageRadius: Number((spread + subDmg).toFixed(4)),
    };
  }
  if (gadgetId === "napalm_bomb") {
    const primaryR = gadget.carveRadius * carveMult;
    const primaryDmg = Math.max(4.6, primaryR * 1.6);
    return {
      visualRadius: Number(primaryR.toFixed(4)),
      damageRadius: Number(Math.max(primaryDmg, 5.2 * mapCarveScale).toFixed(4)),
    };
  }
  if (gadgetId === "thunder_barrage") {
    const boltR = 2.7 * carveMult;
    return {
      visualRadius: Number((6.0 * mapCarveScale + boltR).toFixed(4)),
      damageRadius: Number((6.0 * mapCarveScale + 5.2).toFixed(4)),
    };
  }
  if (gadgetId === "meteor_swarm") {
    const spread = mapScale === "grand" ? 10.5 : 7.5;
    return {
      visualRadius: Number((spread + 3.1 * carveMult).toFixed(4)),
      damageRadius: Number((spread + 5.8).toFixed(4)),
    };
  }
  if (gadgetId === "singularity_rift") {
    return {
      visualRadius: Number((4.8 * carveMult).toFixed(4)),
      damageRadius: 11.5,
    };
  }
  if (gadgetId === "tactical_nuke") {
    const tacRadius = Number(Math.min(5.2, 3.9 * carveMult).toFixed(4));
    return {
      visualRadius: tacRadius,
      damageRadius: Number(Math.max(5.8, tacRadius * 1.65).toFixed(4)),
    };
  }
  if (gadgetId === "acorn_nuke") {
    return {
      visualRadius: Number(Math.min(9.5, 7.5 * carveMult).toFixed(4)),
      damageRadius: mapScale === "grand" ? 18.5 : 14.5,
    };
  }
  const carveRadius = Number((gadget.carveRadius * carveMult).toFixed(4));
  const damageRadius =
    gadgetId === "gravity_mine"
      ? Math.max(4.5, carveRadius * 2.2)
      : gadgetId === "shock_magnet"
        ? Math.max(3.8, carveRadius * 2.2)
        : Math.max(3.5, carveRadius * 1.45);
  return {
    visualRadius: carveRadius,
    damageRadius: Number(damageRadius.toFixed(4)),
  };
}

interface CritterSweepHit {
  critter: CritterState;
  hitPos: Vec3;
}

/** Sweep projectile step segment [prevPos, pos] against alive critter spheres to prevent high-speed tunneling. */
function findCritterCollision(
  critters: readonly CritterState[],
  prevPos: Vec3,
  pos: Vec3,
  shooterId: string,
  elapsedSec: number,
): CritterSweepHit | null {
  const segX = pos.x - prevPos.x;
  const segY = pos.y - prevPos.y;
  const segZ = pos.z - prevPos.z;
  const segLenSq = segX * segX + segY * segY + segZ * segZ;

  let bestCritter: CritterState | null = null;
  let bestT = Infinity;

  for (const c of critters) {
    if (!c.alive) continue;
    if (c.id === shooterId && elapsedSec < 0.12) continue;
    const cx = c.position.x;
    const cy = c.position.y + CRITTER_HEIGHT_CENTER;
    const cz = c.position.z;
    const dist = distToSegment3DScalars(
      cx,
      cy,
      cz,
      prevPos.x,
      prevPos.y,
      prevPos.z,
      pos.x,
      pos.y,
      pos.z,
    );
    if (dist <= CRITTER_RADIUS) {
      const t =
        segLenSq > 1e-10
          ? Math.max(
              0,
              Math.min(
                1,
                ((cx - prevPos.x) * segX +
                  (cy - prevPos.y) * segY +
                  (cz - prevPos.z) * segZ) /
                  segLenSq,
              ),
            )
          : 1;
      if (t < bestT) {
        bestT = t;
        bestCritter = c;
      }
    }
  }

  if (!bestCritter) {
    return null;
  }
  return {
    critter: bestCritter,
    hitPos: {
      x: prevPos.x + segX * bestT,
      y: prevPos.y + segY * bestT,
      z: prevPos.z + segZ * bestT,
    },
  };
}

/**
 * Resolve local terrain surface height directly near `refY` without snapping UP onto overhead arches
 * and without floating over open ocean (returns `null` when no dry terrain lies below).
 */
function resolveLocalScatterSurfaceY(
  world: SdfWorld,
  sx: number,
  sz: number,
  refY: number,
  waterLevel: number,
  maxDrop: number,
): number | null {
  const vs = world.dims.voxelSize;
  const step = vs * 0.5;
  const topY = Math.min(world.worldHeight - vs, refY + 1.5);
  const bottomY = Math.max(waterLevel, refY - maxDrop);

  // If the starting probe at topY is inside solid rock, scan slightly upward up to +2.0m for air
  let scanStart = topY;
  if (world.isSolid(sx, scanStart, sz)) {
    let foundAir = false;
    for (let y = scanStart + step; y <= Math.min(world.worldHeight - vs, refY + 3.0); y += step) {
      if (!world.isSolid(sx, y, sz)) {
        scanStart = y;
        foundAir = true;
        break;
      }
    }
    if (!foundAir) {
      return null;
    }
  }

  let prevY = scanStart;
  let prevSolid = world.isSolid(sx, prevY, sz);
  for (let y = scanStart - step; y >= bottomY; y -= step) {
    const curSolid = world.isSolid(sx, y, sz);
    if (!prevSolid && curSolid) {
      let lo = y;
      let hi = prevY;
      for (let iter = 0; iter < 4; iter++) {
        const mid = (lo + hi) * 0.5;
        if (world.isSolid(sx, mid, sz)) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      const surface = (lo + hi) * 0.5;
      return surface > waterLevel ? surface : null;
    }
    prevY = y;
    prevSolid = curSolid;
  }
  return null;
}

function resolveSeekerTarget(
  world: SdfWorld,
  origin: Vec3,
  dir: Vec3,
  droneTarget?: Vec3,
): Vec3 {
  if (droneTarget && isFiniteVec3(droneTarget)) {
    return { ...droneTarget };
  }
  const maxDist = world.mapScale === "grand" ? 85.0 : 36.0;
  const step = world.dims.voxelSize;
  for (let dist = 1.0; dist <= maxDist; dist += step) {
    const px = origin.x + dir.x * dist;
    const py = origin.y + dir.y * dist;
    const pz = origin.z + dir.z * dist;
    if (world.isSolid(px, py, pz)) {
      return { x: px, y: py, z: pz };
    }
  }
  const fallbackDist = world.mapScale === "grand" ? 64.0 : 26.0;
  return {
    x: origin.x + dir.x * fallbackDist,
    y: origin.y + dir.y * fallbackDist,
    z: origin.z + dir.z * fallbackDist,
  };
}

function steerSeekerFirefly(
  world: SdfWorld,
  pos: Vec3,
  vel: Vec3,
  fallbackDir: Vec3,
  seekerTarget: Vec3,
  speed: number,
  dt: number,
): void {
  const dx = seekerTarget.x - pos.x;
  const dz = seekerTarget.z - pos.z;
  const horizDist = Math.hypot(dx, dz);
  const diveRadius = world.mapScale === "grand" ? 18.0 : 10.0;
  const cruiseAltitude = Math.max(
    seekerTarget.y + 6.0,
    world.worldHeight * 0.8,
  );
  const curDir = safeNormalizeVec3(vel) ?? fallbackDir;

  let steerVec: Vec3;
  if (horizDist > diveRadius) {
    // Climb promptly to high cruise altitude above dividing walls before diving onto target
    const lookahead = Math.min(horizDist, world.mapScale === "grand" ? 18.0 : 9.0);
    const ux = dx / Math.max(1e-5, horizDist);
    const uz = dz / Math.max(1e-5, horizDist);
    let dy = cruiseAltitude - pos.y;
    const probeDist = world.mapScale === "grand" ? 4.5 : 2.8;
    if (
      world.isSolid(
        pos.x + curDir.x * probeDist,
        pos.y + curDir.y * probeDist,
        pos.z + curDir.z * probeDist,
      )
    ) {
      dy = Math.max(dy, 10.0);
    }
    steerVec = {
      x: ux * lookahead,
      y: dy,
      z: uz * lookahead,
    };
  } else {
    steerVec = {
      x: dx,
      y: seekerTarget.y - pos.y,
      z: dz,
    };
  }

  const desired = safeNormalizeVec3(steerVec);
  if (!desired) {
    return;
  }

  const blend = Math.min(1, 11.2 * dt);
  const nextDir = safeNormalizeVec3({
    x: curDir.x + (desired.x - curDir.x) * blend,
    y: curDir.y + (desired.y - curDir.y) * blend,
    z: curDir.z + (desired.z - curDir.z) * blend,
  });
  if (nextDir) {
    vel.x = nextDir.x * speed;
    vel.y = nextDir.y * speed;
    vel.z = nextDir.z * speed;
  }
}

/** Return gravity multiplier for a given gadget (e.g. 0.25 for Burrow Bore). */
export function getGravityScale(gadgetId: GadgetId): number {
  switch (gadgetId) {
    case "burrow_bore":
      return 0.25;
    case "thunder_barrage":
      return 0.85;
    case "meteor_swarm":
      return 0.88;
    case "tactical_nuke":
      return 1.04;
    case "acorn_nuke":
      return 1.08;
    default:
      return 1.0;
  }
}

function resampleAimPolyline(
  rawPoints: readonly Vec3[],
  maxPoints: number,
  stepSpacing: number,
): Vec3[] {
  const n = rawPoints.length;
  const first = rawPoints[0];
  const last = rawPoints[n - 1];
  if (!first) {
    return [];
  }
  if (n <= 1 || !last) {
    return [{ ...first }];
  }

  const cumDist = new Float64Array(n);
  let totalLen = 0;
  for (let i = 1; i < n; i++) {
    const prev = rawPoints[i - 1];
    const curr = rawPoints[i];
    if (prev && curr) {
      totalLen += Math.hypot(curr.x - prev.x, curr.y - prev.y, curr.z - prev.z);
    }
    cumDist[i] = totalLen;
  }

  if (totalLen < 1e-5) {
    return [{ ...first }, { ...last }];
  }

  const desiredCount = Math.min(
    maxPoints,
    Math.max(2, Math.ceil(totalLen / stepSpacing) + 1),
  );
  if (desiredCount <= 2) {
    return [{ ...first }, { ...last }];
  }

  const sampled: Vec3[] = [{ ...first }];
  let segIdx = 0;
  for (let k = 1; k < desiredCount - 1; k++) {
    const targetDist = (totalLen * k) / (desiredCount - 1);
    while (segIdx < n - 2 && (cumDist[segIdx + 1] ?? 0) < targetDist) {
      segIdx += 1;
    }
    const d0 = cumDist[segIdx] ?? 0;
    const d1 = cumDist[segIdx + 1] ?? d0;
    const segLen = d1 - d0;
    const t = segLen > 1e-8 ? (targetDist - d0) / segLen : 0;
    const p0 = rawPoints[segIdx] ?? first;
    const p1 = rawPoints[segIdx + 1] ?? last;
    sampled.push({
      x: p0.x + (p1.x - p0.x) * t,
      y: p0.y + (p1.y - p0.y) * t,
      z: p0.z + (p1.z - p0.z) * t,
    });
  }
  sampled.push({ ...last });
  return sampled;
}

/** Result of calm-air (zero-wind) trajectory sampling including simulated flight time. */
export interface CalmAimArcResult {
  points: Vec3[];
  flightTimeSec: number;
}

/** Zero-allocation helper returning the active vertical updraft column containing `pos`, or null. */
export function sampleUpdraftAt(
  pos: Vec3,
  updrafts?: readonly UpdraftZone[],
): UpdraftZone | null {
  if (!updrafts || updrafts.length === 0 || !isFiniteVec3(pos)) {
    return null;
  }
  for (let i = 0; i < updrafts.length; i++) {
    const z = updrafts[i];
    if (!z) continue;
    if (pos.y < z.baseY || pos.y > z.topY) continue;
    const dx = pos.x - z.position.x;
    const dz = pos.z - z.position.z;
    if (dx * dx + dz * dz <= z.radius * z.radius) {
      return z;
    }
  }
  return null;
}

/**
 * Sample the biome-modulated wind acceleration vector at `pos`:
 * - `mountain_spine`: zero wind when sheltered under a solid rock tunnel roof.
 * - `canyon_arch`: 1.35x horizontal crosswind funnel inside the central gorge.
 * - `twin_pillars`: vertical +liftAccel inside Moon-Well updraft vortex columns.
 * Writes directly into `out` when provided to avoid per-step heap allocations.
 */
export function sampleEffectiveWindAt(
  world: SdfWorld,
  baseWind: Vec3,
  pos: Vec3,
  updrafts?: readonly UpdraftZone[],
  out: Vec3 = { x: 0, y: 0, z: 0 },
): Vec3 {
  const bx = Number.isFinite(baseWind.x) ? baseWind.x : 0;
  const by = Number.isFinite(baseWind.y) ? baseWind.y : 0;
  const bz = Number.isFinite(baseWind.z) ? baseWind.z : 0;
  const spec = getBiomeMapSpec(world.theme);

  if (spec.tunnelWindShelter && world.isUnderSolidRoof(pos.x, pos.y, pos.z)) {
    out.x = 0;
    out.y = 0;
    out.z = 0;
    return out;
  }

  let wx = bx;
  let wy = by;
  let wz = bz;
  if (spec.gorgeWindBoost !== 1.0 && world.isInCanyonGorge(pos.x, pos.z)) {
    wx *= spec.gorgeWindBoost;
    wz *= spec.gorgeWindBoost;
  }

  if (updrafts && updrafts.length > 0) {
    const zone = sampleUpdraftAt(pos, updrafts);
    if (zone) {
      wy += zone.liftAccel;
    }
  }

  out.x = wx;
  out.y = wy;
  out.z = wz;
  return out;
}

const ZERO_WIND: Vec3 = { x: 0, y: 0, z: 0 };

/**
 * Trace Burrow Bore's deterministic subterranean drill path from rock entry to detonation exit,
 * matching simulateShot's exact 0.35m step extrusion, waterLevel stop, and far-side wall exit.
 */
function traceBurrowBoreTunnel(
  world: SdfWorld,
  impactPos: Vec3,
  impactDir: Vec3,
  waterLevel: number,
  tunnelDuration: number,
): { entryPos: Vec3; endPos: Vec3; actualTunnelDist: number; extraDurationSec: number } {
  const mapCarveScale =
    world.mapScale === "grand" ? GRAND_CARVE_MULTIPLIER : 1.0;
  const tunnelSpeed = 6.0 * mapCarveScale;
  const maxTunnelDist = tunnelSpeed * tunnelDuration;
  const minTunnelY = Math.max(1.0, waterLevel + 0.1);
  const clampX = (x: number): number =>
    Math.max(1.0, Math.min(world.worldWidth - 1.0, x));
  const clampZ = (z: number): number =>
    Math.max(1.0, Math.min(world.worldDepth - 1.0, z));

  const entryPos: Vec3 = {
    x: clampX(impactPos.x),
    y: Math.max(minTunnelY, Math.min(world.worldHeight - 1.0, impactPos.y)),
    z: clampZ(impactPos.z),
  };
  let endPos: Vec3 = { ...entryPos };
  let actualTunnelDist = 0;

  if (maxTunnelDist > 0.05) {
    const stepDist = 0.35;
    let enteredSolid = world.isSolid(entryPos.x, entryPos.y, entryPos.z);
    let prevX = entryPos.x;
    let prevY = entryPos.y;
    let prevZ = entryPos.z;

    for (let d = stepDist; d <= maxTunnelDist + 1e-4; d += stepDist) {
      const clampedD = Math.min(d, maxTunnelDist);
      const rawX = entryPos.x + impactDir.x * clampedD;
      const rawY = entryPos.y + impactDir.y * clampedD;
      const rawZ = entryPos.z + impactDir.z * clampedD;

      if (
        rawX < 1.0 ||
        rawX > world.worldWidth - 1.0 ||
        rawZ < 1.0 ||
        rawZ > world.worldDepth - 1.0 ||
        rawY > world.worldHeight - 1.0
      ) {
        break;
      }
      if (rawY <= minTunnelY) {
        const frac =
          prevY > minTunnelY && prevY !== rawY
            ? Math.max(0, Math.min(1, (prevY - minTunnelY) / (prevY - rawY)))
            : 0;
        endPos = {
          x: clampX(prevX + (rawX - prevX) * frac),
          y: minTunnelY,
          z: clampZ(prevZ + (rawZ - prevZ) * frac),
        };
        actualTunnelDist = Math.hypot(
          endPos.x - entryPos.x,
          endPos.y - entryPos.y,
          endPos.z - entryPos.z,
        );
        break;
      }

      const solidHere = world.isSolid(rawX, rawY, rawZ);
      if (solidHere) {
        enteredSolid = true;
      } else if (enteredSolid && clampedD >= 0.5) {
        endPos = { x: rawX, y: rawY, z: rawZ };
        actualTunnelDist = clampedD;
        break;
      }

      endPos = { x: rawX, y: rawY, z: rawZ };
      actualTunnelDist = clampedD;
      prevX = rawX;
      prevY = rawY;
      prevZ = rawZ;
    }
  }

  const extraDurationSec =
    actualTunnelDist > 0.05 && maxTunnelDist > 0.05
      ? tunnelDuration * (actualTunnelDist / maxTunnelDist)
      : 0;
  return { entryPos, endPos, actualTunnelDist, extraDurationSec };
}

/** Input parameters for deterministic aim arc & landing-point sampling. */
export type AimArcParams = Pick<
  ShotParams,
  "gadgetId" | "origin" | "direction" | "power" | "droneTarget"
> & {
  waterLevel?: number;
  speedMultiplier?: number;
};

function sampleAimArcInternal(
  world: SdfWorld,
  params: AimArcParams,
  wind: Vec3,
  extended: boolean,
  waterLevel?: number,
  speedMultiplier?: number,
): CalmAimArcResult {
  if (!isFiniteVec3(params.origin)) {
    return { points: [{ x: 0, y: 0, z: 0 }], flightTimeSec: 0 };
  }
  const dir = safeNormalizeVec3(params.direction);
  if (!dir) {
    return { points: [{ ...params.origin }], flightTimeSec: 0 };
  }

  const maxPoints = extended ? 56 : 44;

  if (params.gadgetId === "quake_club") {
    const points: Vec3[] = [{ ...params.origin }];
    const steps = 6;
    for (let i = 1; i <= steps; i++) {
      const dist = (GALE_SCATTER_REACH * i) / steps;
      points.push({
        x: params.origin.x + dir.x * dist,
        y: params.origin.y + dir.y * dist,
        z: params.origin.z + dir.z * dist,
      });
    }
    return { points, flightTimeSec: 0 };
  }

  const effectiveWaterLevel =
    waterLevel !== undefined && Number.isFinite(waterLevel)
      ? waterLevel
      : params.waterLevel !== undefined && Number.isFinite(params.waterLevel)
        ? params.waterLevel
        : 1.5;

  const effectiveSpeedMult =
    speedMultiplier !== undefined &&
    Number.isFinite(speedMultiplier) &&
    speedMultiplier > 0
      ? speedMultiplier
      : params.speedMultiplier !== undefined &&
          Number.isFinite(params.speedMultiplier) &&
          params.speedMultiplier > 0
        ? params.speedMultiplier
        : 1.0;

  const gadget = GADGET_CATALOG[params.gadgetId];
  const safeWind = isFiniteVec3(wind) ? wind : ZERO_WIND;
  const biomeUpdrafts = world.findUpdraftZones();
  const effWindScratch: Vec3 = { x: 0, y: 0, z: 0 };
  const speed = computeLaunchSpeed(
    params.gadgetId,
    params.power,
    world.mapScale,
    effectiveSpeedMult,
  );
  const dt = SIM_DT;
  const maxSimSteps = world.mapScale === "grand" ? 340 : 220;

  const rawPoints: Vec3[] = [{ ...params.origin }];
  const pos: Vec3 = { ...params.origin };
  const vel: Vec3 = { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
  const seekerTarget =
    params.gadgetId === "seeker_firefly"
      ? resolveSeekerTarget(world, params.origin, dir, params.droneTarget)
      : null;

  let flightTimeSec = 0;
  let bounced = false;
  let postBounceTime = 0;

  for (let step = 0; step < maxSimSteps; step++) {
    flightTimeSec = Number(((step + 1) * dt).toFixed(4));
    const prevPos: Vec3 = { ...pos };
    if (params.gadgetId === "seeker_firefly" && seekerTarget) {
      steerSeekerFirefly(world, pos, vel, dir, seekerTarget, speed, dt);
    } else {
      const gravScale = getGravityScale(params.gadgetId);
      let ax = 0;
      let ay = -GRAVITY * gravScale;
      let az = 0;
      if (gadget.windAffected) {
        sampleEffectiveWindAt(world, safeWind, pos, biomeUpdrafts, effWindScratch);
        ax = effWindScratch.x;
        ay += effWindScratch.y;
        az = effWindScratch.z;
      }
      vel.x += ax * dt;
      vel.y += ay * dt;
      vel.z += az * dt;
    }

    pos.x += vel.x * dt;
    pos.y += vel.y * dt;
    pos.z += vel.z * dt;

    const hitSolid = world.isSolid(pos.x, pos.y, pos.z);
    if (params.gadgetId === "spore_burst" && hitSolid && !bounced) {
      const surfPt = bisectSolidImpact(world, prevPos, pos);
      bounced = true;
      const normal = world.sampleNormal(surfPt.x, surfPt.y, surfPt.z);
      const dot = vel.x * normal.x + vel.y * normal.y + vel.z * normal.z;
      vel.x = (vel.x - 2 * dot * normal.x) * 0.55;
      vel.y = (vel.y - 2 * dot * normal.y) * 0.55;
      vel.z = (vel.z - 2 * dot * normal.z) * 0.55;
      pos.x = surfPt.x + normal.x * 0.25;
      pos.y = surfPt.y + normal.y * 0.25;
      pos.z = surfPt.z + normal.z * 0.25;
      rawPoints.push({ ...pos });
      continue;
    }

    if (bounced) {
      postBounceTime += dt;
    }

    if (hitSolid || (bounced && postBounceTime >= 0.55)) {
      const impactPt = hitSolid
        ? bisectSolidImpact(world, prevPos, pos)
        : { ...pos };
      rawPoints.push(impactPt);
      if (params.gadgetId === "burrow_bore" && hitSolid) {
        const impactDir = safeNormalizeVec3(vel) ?? dir;
        const tunnel = traceBurrowBoreTunnel(
          world,
          impactPt,
          impactDir,
          effectiveWaterLevel,
          gadget.tunnelDurationSec ?? 0.6,
        );
        if (tunnel.actualTunnelDist > 0.05) {
          const tunnelSteps = 6;
          for (let i = 1; i <= tunnelSteps; i++) {
            const f = i / tunnelSteps;
            rawPoints.push({
              x: tunnel.entryPos.x + (tunnel.endPos.x - tunnel.entryPos.x) * f,
              y: tunnel.entryPos.y + (tunnel.endPos.y - tunnel.entryPos.y) * f,
              z: tunnel.entryPos.z + (tunnel.endPos.z - tunnel.entryPos.z) * f,
            });
          }
          flightTimeSec = Number(
            (flightTimeSec + tunnel.extraDurationSec).toFixed(4),
          );
        }
      }
      break;
    }

    if (pos.y <= effectiveWaterLevel) {
      if (prevPos.y > effectiveWaterLevel && prevPos.y !== pos.y) {
        const t = Math.max(
          0,
          Math.min(
            1,
            (prevPos.y - effectiveWaterLevel) / (prevPos.y - pos.y),
          ),
        );
        rawPoints.push({
          x: prevPos.x + (pos.x - prevPos.x) * t,
          y: effectiveWaterLevel,
          z: prevPos.z + (pos.z - prevPos.z) * t,
        });
      } else {
        rawPoints.push({ x: pos.x, y: effectiveWaterLevel, z: pos.z });
      }
      break;
    }

    rawPoints.push({ ...pos });

    if (isOutOfBounds(world, pos)) {
      break;
    }
    if (
      seekerTarget &&
      Math.hypot(
        pos.x - seekerTarget.x,
        pos.y - seekerTarget.y,
        pos.z - seekerTarget.z,
      ) <= 0.75
    ) {
      break;
    }
  }

  const stepSpacing = extended ? 0.48 : 0.65;
  return {
    points: resampleAimPolyline(rawPoints, maxPoints, stepSpacing),
    flightTimeSec,
  };
}

/**
 * Sample deterministic full-flight arc points all the way to ground or water impact
 * for live 3D trajectory & ground-target bullseye preview.
 * Returns up to 44 evenly-spaced points normally, or 56 points when Optic Visor (`extended`) is equipped,
 * always preserving the exact muzzle start `[0]` and exact impact point `[last]`.
 */
export function sampleAimArc(
  world: SdfWorld,
  params: AimArcParams,
  wind: Vec3,
  extended: boolean,
  waterLevel?: number,
  speedMultiplier?: number,
): Vec3[] {
  return sampleAimArcInternal(
    world,
    params,
    wind,
    extended,
    waterLevel,
    speedMultiplier,
  ).points;
}

/**
 * Sample deterministic calm-air (zero-wind) trajectory points plus exact simulated flight duration
 * (`flightTimeSec`) before terrain, water, or OOB termination.
 */
export function sampleCalmAimArc(
  world: SdfWorld,
  params: AimArcParams,
  extended: boolean,
  waterLevel?: number,
  speedMultiplier?: number,
): CalmAimArcResult {
  return sampleAimArcInternal(
    world,
    params,
    ZERO_WIND,
    extended,
    waterLevel,
    speedMultiplier,
  );
}

/**
 * Zero-array-allocation fast flight landing point simulator with exact SIM_DT parity to sampleAimArc.
 * Used by ballisticSolver and bot AI safety checks to avoid allocating polyline arrays per candidate.
 */
export function simulateAimLandingPoint(
  world: SdfWorld,
  params: AimArcParams,
  wind: Vec3,
  waterLevel?: number,
  speedMultiplier?: number,
): Vec3 {
  if (!isFiniteVec3(params.origin)) {
    return { x: 0, y: 0, z: 0 };
  }
  const dir = safeNormalizeVec3(params.direction);
  if (!dir) {
    return { ...params.origin };
  }

  if (params.gadgetId === "quake_club") {
    return {
      x: params.origin.x + dir.x * GALE_SCATTER_REACH,
      y: params.origin.y + dir.y * GALE_SCATTER_REACH,
      z: params.origin.z + dir.z * GALE_SCATTER_REACH,
    };
  }

  const effectiveWaterLevel =
    waterLevel !== undefined && Number.isFinite(waterLevel)
      ? waterLevel
      : params.waterLevel !== undefined && Number.isFinite(params.waterLevel)
        ? params.waterLevel
        : 1.5;

  const effectiveSpeedMult =
    speedMultiplier !== undefined &&
    Number.isFinite(speedMultiplier) &&
    speedMultiplier > 0
      ? speedMultiplier
      : params.speedMultiplier !== undefined &&
          Number.isFinite(params.speedMultiplier) &&
          params.speedMultiplier > 0
        ? params.speedMultiplier
        : 1.0;

  const gadget = GADGET_CATALOG[params.gadgetId];
  const safeWind = isFiniteVec3(wind) ? wind : { x: 0, y: 0, z: 0 };
  const biomeUpdrafts = world.findUpdraftZones();
  const effWindScratch: Vec3 = { x: 0, y: 0, z: 0 };
  const speed = computeLaunchSpeed(
    params.gadgetId,
    params.power,
    world.mapScale,
    effectiveSpeedMult,
  );
  const dt = SIM_DT;
  const maxSimSteps = world.mapScale === "grand" ? 340 : 220;
  const gravScale = getGravityScale(params.gadgetId);
  const baseGravityAy = -GRAVITY * gravScale;

  const prevPos: Vec3 = { ...params.origin };
  const pos: Vec3 = { ...params.origin };
  const vel: Vec3 = { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
  const seekerTarget =
    params.gadgetId === "seeker_firefly"
      ? resolveSeekerTarget(world, params.origin, dir, params.droneTarget)
      : null;

  let bounced = false;
  let postBounceTime = 0;

  for (let step = 0; step < maxSimSteps; step++) {
    prevPos.x = pos.x;
    prevPos.y = pos.y;
    prevPos.z = pos.z;

    if (params.gadgetId === "seeker_firefly" && seekerTarget) {
      steerSeekerFirefly(world, pos, vel, dir, seekerTarget, speed, dt);
    } else if (gadget.windAffected) {
      sampleEffectiveWindAt(world, safeWind, pos, biomeUpdrafts, effWindScratch);
      vel.x += effWindScratch.x * dt;
      vel.y += (baseGravityAy + effWindScratch.y) * dt;
      vel.z += effWindScratch.z * dt;
    } else {
      vel.y += baseGravityAy * dt;
    }

    pos.x += vel.x * dt;
    pos.y += vel.y * dt;
    pos.z += vel.z * dt;

    const hitSolid = world.isSolid(pos.x, pos.y, pos.z);
    if (params.gadgetId === "spore_burst" && hitSolid && !bounced) {
      const surfPt = bisectSolidImpact(world, prevPos, pos);
      bounced = true;
      const normal = world.sampleNormal(surfPt.x, surfPt.y, surfPt.z);
      const dot = vel.x * normal.x + vel.y * normal.y + vel.z * normal.z;
      vel.x = (vel.x - 2 * dot * normal.x) * 0.55;
      vel.y = (vel.y - 2 * dot * normal.y) * 0.55;
      vel.z = (vel.z - 2 * dot * normal.z) * 0.55;
      pos.x = surfPt.x + normal.x * 0.25;
      pos.y = surfPt.y + normal.y * 0.25;
      pos.z = surfPt.z + normal.z * 0.25;
      continue;
    }

    if (bounced) {
      postBounceTime += dt;
    }

    if (hitSolid || (bounced && postBounceTime >= 0.55)) {
      const impactPt = hitSolid
        ? bisectSolidImpact(world, prevPos, pos)
        : { ...pos };
      if (params.gadgetId === "burrow_bore" && hitSolid) {
        const impactDir = safeNormalizeVec3(vel) ?? dir;
        const tunnel = traceBurrowBoreTunnel(
          world,
          impactPt,
          impactDir,
          effectiveWaterLevel,
          gadget.tunnelDurationSec ?? 0.6,
        );
        if (tunnel.actualTunnelDist > 0.05) {
          return tunnel.endPos;
        }
      }
      return impactPt;
    }

    if (pos.y <= effectiveWaterLevel) {
      if (prevPos.y > effectiveWaterLevel && prevPos.y !== pos.y) {
        const t = Math.max(
          0,
          Math.min(
            1,
            (prevPos.y - effectiveWaterLevel) / (prevPos.y - pos.y),
          ),
        );
        return {
          x: prevPos.x + (pos.x - prevPos.x) * t,
          y: effectiveWaterLevel,
          z: prevPos.z + (pos.z - prevPos.z) * t,
        };
      }
      return { x: pos.x, y: effectiveWaterLevel, z: pos.z };
    }

    if (isOutOfBounds(world, pos)) {
      return { ...pos };
    }
    if (
      seekerTarget &&
      Math.hypot(
        pos.x - seekerTarget.x,
        pos.y - seekerTarget.y,
        pos.z - seekerTarget.z,
      ) <= 0.75
    ) {
      return { ...pos };
    }
  }

  return { ...pos };
}

/**
 * Settle a knocked or airborne critter along a deterministic gravity trajectory,
 * resolving floor landing via binary search, fall drop height, and water/out-of-bounds drowning.
 */
function downsampleKnockbackPath(
  rawPoints: readonly Vec3[],
  minPoints = 6,
  maxPoints = 12,
): Vec3[] {
  if (rawPoints.length === 0) {
    return [];
  }
  if (rawPoints.length === 1) {
    const p = rawPoints[0];
    return p ? [{ ...p }] : [];
  }
  if (rawPoints.length >= minPoints && rawPoints.length <= maxPoints) {
    return rawPoints.map((p) => ({
      x: Number(p.x.toFixed(3)),
      y: Number(p.y.toFixed(3)),
      z: Number(p.z.toFixed(3)),
    }));
  }
  const targetCount = rawPoints.length < minPoints ? minPoints : maxPoints;
  const result: Vec3[] = [];
  const lastIdx = rawPoints.length - 1;
  for (let i = 0; i < targetCount; i++) {
    const t = i / (targetCount - 1);
    const fIdx = t * lastIdx;
    const i0 = Math.floor(fIdx);
    const i1 = Math.min(lastIdx, i0 + 1);
    const frac = fIdx - i0;
    const a = rawPoints[i0];
    const b = rawPoints[i1];
    if (!a || !b) continue;
    result.push({
      x: Number((a.x + (b.x - a.x) * frac).toFixed(3)),
      y: Number((a.y + (b.y - a.y) * frac).toFixed(3)),
      z: Number((a.z + (b.z - a.z) * frac).toFixed(3)),
    });
  }
  return result;
}

export function settleCritterPosition(
  world: SdfWorld,
  carveOps: readonly CarveOp[],
  startPos: Vec3,
  initialVel: Vec3,
  waterLevel: number,
  bridges?: readonly DestructibleBridgeState[],
  watchtowers?: readonly WatchtowerAnchor[],
): {
  position: Vec3;
  drowned: boolean;
  fallDrop: number;
  path?: Vec3[];
  flightSec?: number;
  bounced?: boolean;
} {
  const safeWater = Number.isFinite(waterLevel) ? waterLevel : 0;
  if (!isFiniteVec3(startPos)) {
    return {
      position: { x: world.centerX, y: Math.max(0, safeWater), z: world.centerZ },
      drowned: true,
      fallDrop: 0,
    };
  }
  const pos: Vec3 = { ...startPos };
  const vel: Vec3 = isFiniteVec3(initialVel)
    ? { ...initialVel }
    : { x: 0, y: 0, z: 0 };
  const speed = Math.hypot(vel.x, vel.y, vel.z);
  let peakY = startPos.y;

  // If stationary, check whether the floor beneath critter (terrain, bridge, or watchtower) supports them
  if (speed < 0.05) {
    if (pos.y <= safeWater) {
      return { position: pos, drowned: true, fallDrop: 0 };
    }
    if (isSolidAfterCarves(world, carveOps, pos.x, pos.y - 0.35, pos.z)) {
      return { position: pos, drowned: false, fallDrop: 0 };
    }
    const bridgeSup = sampleBridgeSupport(pos.x, pos.z, bridges, pos.y);
    if (bridgeSup && Math.abs(pos.y - bridgeSup.y) <= 0.65) {
      return {
        position: { x: pos.x, y: bridgeSup.y, z: pos.z },
        drowned: false,
        fallDrop: 0,
      };
    }
    const towerSup = sampleWatchtowerSupport(pos.x, pos.z, watchtowers, pos.y);
    if (towerSup && Math.abs(pos.y - towerSup.y) <= 0.65) {
      return {
        position: { x: pos.x, y: towerSup.y, z: pos.z },
        drowned: false,
        fallDrop: 0,
      };
    }
  }

  // Lift slightly off ground if launching upward or sideways so we don't snag on starting voxel
  if (speed >= 0.05 && vel.y >= -0.5) {
    pos.y += 0.25;
    peakY = Math.max(peakY, pos.y);
  }

  const rawPath: Vec3[] = [{ ...startPos }];
  const dt = 0.04;
  const maxSteps = world.mapScale === "grand" ? 200 : 160;
  let bounced = false;
  let elapsedSec = 0;

  const finalizeFlight = (
    endPos: Vec3,
    drowned: boolean,
    fallDrop: number,
  ): {
    position: Vec3;
    drowned: boolean;
    fallDrop: number;
    path?: Vec3[];
    flightSec?: number;
    bounced?: boolean;
  } => {
    rawPath.push({ ...endPos });
    const hasArc = rawPath.length >= 2 && (speed >= 0.05 || elapsedSec > dt);
    return {
      position: endPos,
      drowned,
      fallDrop,
      ...(hasArc
        ? {
            path: downsampleKnockbackPath(rawPath, 6, 12),
            flightSec: Number(Math.max(0.16, elapsedSec).toFixed(3)),
            bounced,
          }
        : {}),
    };
  };

  for (let i = 0; i < maxSteps; i++) {
    elapsedSec += dt;
    vel.y -= GRAVITY * dt;
    const nextX = pos.x + vel.x * dt;
    const nextY = pos.y + vel.y * dt;
    const nextZ = pos.z + vel.z * dt;

    if (nextY > peakY) {
      peakY = nextY;
    }

    if (
      nextY <= safeWater ||
      isOutOfBounds(world, { x: nextX, y: nextY, z: nextZ })
    ) {
      return finalizeFlight(
        { x: nextX, y: Math.min(nextY, safeWater), z: nextZ },
        true,
        0,
      );
    }

    // Land cleanly on intact rope bridges while descending
    if (vel.y <= 0 && bridges && bridges.length > 0) {
      const bridgeSup = sampleBridgeSupport(nextX, nextZ, bridges, pos.y);
      if (bridgeSup && pos.y >= bridgeSup.y - 0.35 && nextY <= bridgeSup.y + 0.12) {
        const drowned = bridgeSup.y <= safeWater;
        return finalizeFlight(
          { x: nextX, y: bridgeSup.y, z: nextZ },
          drowned,
          drowned ? 0 : Math.max(0, peakY - bridgeSup.y),
        );
      }
    }

    // Land cleanly on intact watchtower decks while descending
    if (vel.y <= 0 && watchtowers && watchtowers.length > 0) {
      const towerSup = sampleWatchtowerSupport(nextX, nextZ, watchtowers, pos.y);
      if (towerSup && pos.y >= towerSup.y - 0.35 && nextY <= towerSup.y + 0.12) {
        const drowned = towerSup.y <= safeWater;
        return finalizeFlight(
          { x: nextX, y: towerSup.y, z: nextZ },
          drowned,
          drowned ? 0 : Math.max(0, peakY - towerSup.y),
        );
      }
    }

    if (isSolidAfterCarves(world, carveOps, nextX, nextY, nextZ)) {
      if (vel.y <= 0) {
        // Guard against embedding into a vertical cliff wall while descending
        if (isSolidAfterCarves(world, carveOps, nextX, pos.y, nextZ)) {
          vel.x *= -0.25;
          vel.z *= -0.25;
          bounced = true;
          if (isSolidAfterCarves(world, carveOps, pos.x, nextY, pos.z)) {
            let lo = nextY;
            let hi = pos.y;
            for (let step = 0; step < 6; step++) {
              const mid = (lo + hi) * 0.5;
              if (isSolidAfterCarves(world, carveOps, pos.x, mid, pos.z)) {
                lo = mid;
              } else {
                hi = mid;
              }
            }
            const drowned = hi <= safeWater;
            return finalizeFlight(
              { x: pos.x, y: hi, z: pos.z },
              drowned,
              drowned ? 0 : Math.max(0, peakY - hi),
            );
          }
          pos.y = nextY;
          rawPath.push({ ...pos });
          continue;
        }
        let lo = nextY;
        let hi = pos.y;
        for (let step = 0; step < 6; step++) {
          const mid = (lo + hi) * 0.5;
          if (isSolidAfterCarves(world, carveOps, nextX, mid, nextZ)) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        const drowned = hi <= safeWater;
        return finalizeFlight(
          { x: nextX, y: hi, z: nextZ },
          drowned,
          drowned ? 0 : Math.max(0, peakY - hi),
        );
      }
      // Hit ceiling or wall while rising: damp velocity and continue falling
      vel.x *= -0.25;
      vel.z *= -0.25;
      vel.y = Math.min(0, -vel.y * 0.2);
      bounced = true;
      continue;
    }

    pos.x = nextX;
    pos.y = nextY;
    pos.z = nextZ;
    rawPath.push({ ...pos });
  }

  const drowned = pos.y <= safeWater;
  return finalizeFlight(
    pos,
    drowned,
    drowned ? 0 : Math.max(0, peakY - pos.y),
  );
}

/**
 * Helper computing damage after round-shield absorption and fall-damage resistance,
 * and attaching parabolic knockback arc fields onto a CritterHitResult.
 */
function finalizeHitResult(
  target: CritterState,
  combatDamage: number,
  kbVel: Vec3,
  settled: ReturnType<typeof settleCritterPosition>,
  opts?: {
    directHit?: boolean;
    perfectLaunch?: boolean;
    isCushioned?: boolean;
    hpBase?: number;
  },
): CritterHitResult {
  const targetStats = computeCritterStats(target.species, target.equipped);
  const shieldLeft = target.roundShieldRemaining ?? 0;
  const shieldedCombatDamage =
    shieldLeft > 0 && combatDamage > 0
      ? Math.max(1, Math.round(combatDamage * 0.5))
      : combatDamage;
  const fallDmg = opts?.isCushioned
    ? 0
    : computeFallDamage(settled.fallDrop, targetStats.fallDamageResist);
  const totalDamage = shieldedCombatDamage + fallDmg;
  const hpBase = opts?.hpBase ?? target.hp;
  const newHp = settled.drowned ? 0 : Math.max(0, hpBase - totalDamage);
  const knockedOut = newHp <= 0 || settled.drowned;
  return {
    critterId: target.id,
    damage: totalDamage,
    ...(opts?.directHit ? { directHit: true } : {}),
    ...(opts?.perfectLaunch ? { perfectLaunch: true } : {}),
    knockbackVelocity: kbVel,
    ...(settled.path && settled.path.length >= 2
      ? {
          knockbackPath: settled.path,
          ...(settled.flightSec !== undefined
            ? { knockbackFlightSec: settled.flightSec }
            : {}),
          ...(settled.bounced !== undefined ? { bounced: settled.bounced } : {}),
        }
      : {}),
    newPosition: settled.position,
    newHp,
    drowned: settled.drowned,
    knockedOut,
    ...(knockedOut
      ? {
          koScenario: pickDeterministicKoScenario(
            settled.drowned,
            target.id,
            settled.position,
          ),
        }
      : {}),
  };
}

/**
 * Deterministically simulate any Critter Siege weapon or bonus gadget shot,
 * computing flight path, terrain carve ops, blast/melee damage,
 * knockback trajectories, fall damage, and drowning outcomes.
 */
export function simulateShot(
  world: SdfWorld,
  critters: readonly CritterState[],
  params: ShotParams,
  wind: Vec3,
  waterLevel: number,
  cushionedCritterIds?: ReadonlySet<string>,
  bridges?: readonly DestructibleBridgeState[],
  boss?: BossState | null,
  watchtowers?: readonly WatchtowerAnchor[],
): ShotSimulationResult {
  if (!isFiniteVec3(params.origin)) {
    return { path: [], durationSec: 0, impacts: [], carveOps: [], hits: [] };
  }

  const normDir = safeNormalizeVec3(params.direction);
  if (!normDir) {
    return {
      path: [{ ...params.origin }],
      durationSec: 0,
      impacts: [],
      carveOps: [],
      hits: [],
    };
  }

  const gadget = GADGET_CATALOG[params.gadgetId];
  const shooterStats = computeCritterStats(params.species, params.equipped);
  const shooterApex = params.apex ?? shooterStats.apex;
  const mapCarveScale =
    world.mapScale === "grand" ? GRAND_CARVE_MULTIPLIER : 1.0;
  const carveMult = shooterStats.carveMultiplier * mapCarveScale;
  const damageMult =
    (shooterApex === "apex_hybrid" ? 1.1 : 1.0) * (1 + shooterStats.damageBonus);
  const kbScale =
    params.knockbackScale !== undefined && Number.isFinite(params.knockbackScale)
      ? Math.max(0.1, params.knockbackScale)
      : 1.0;
  const kbBonusMult = (1 + shooterStats.knockbackBonus) * kbScale;
  const safeWind = isFiniteVec3(wind) ? wind : { x: 0, y: 0, z: 0 };

  if (!gadget.turnEnding) {
    return {
      path: [{ ...params.origin }],
      durationSec: 0.1,
      impacts: [],
      carveOps: [],
      hits: [],
    };
  }

  const path: Vec3[] = [{ ...params.origin }];
  const impacts: ImpactEvent[] = [];
  const carveOps: CarveOp[] = [];
  let durationSec = 0;

  // --- 1. Gale Scatter (internal id: quake_club) wide-cone pneumatic wind shotgun ---
  if (params.gadgetId === "quake_club") {
    durationSec = 0.25;
    const reach = GALE_SCATTER_REACH;
    const strikeCenter: Vec3 = {
      x: params.origin.x + normDir.x * 2.2,
      y: params.origin.y + normDir.y * 2.2,
      z: params.origin.z + normDir.z * 2.2,
    };
    path.push(strikeCenter);

    const carveOp: CarveOp = {
      center: strikeCenter,
      radius: Number((gadget.carveRadius * carveMult).toFixed(4)),
      shape: "sphere",
    };
    carveOps.push(carveOp);
    impacts.push({
      time: durationSec,
      position: strikeCenter,
      carveOp,
      damageRadius: reach,
      baseDamage: gadget.baseDamage,
      knockback: gadget.knockback,
    });

    const hits: CritterHitResult[] = [];
    const hitCritterIds = new Set<string>();

    for (const target of critters) {
      if (!target.alive || target.id === params.shooterId) continue;
      const targetCenter: Vec3 = {
        x: target.position.x,
        y: target.position.y + CRITTER_HEIGHT_CENTER,
        z: target.position.z,
      };
      const toTarget: Vec3 = {
        x: targetCenter.x - params.origin.x,
        y: targetCenter.y - params.origin.y,
        z: targetCenter.z - params.origin.z,
      };
      const dist = Math.hypot(toTarget.x, toTarget.y, toTarget.z);
      if (dist > reach) continue;

      const toDir = safeNormalizeVec3(toTarget);
      const dot = toDir
        ? toDir.x * normDir.x + toDir.y * normDir.y + toDir.z * normDir.z
        : 1;
      if (dist > 1.6 && dot < GALE_SCATTER_CONE_MIN_DOT) continue;

      // Solid terrain walls block the wind shotgun beyond 2.0m
      if (dist > 2.0 && toDir) {
        let occluded = false;
        const maxSample = dist - 0.6;
        for (let s = 0.8; s <= maxSample; s += 0.5) {
          const px = params.origin.x + toDir.x * s;
          const py = params.origin.y + toDir.y * s;
          const pz = params.origin.z + toDir.z * s;
          if (world.isSolid(px, py, pz)) {
            occluded = true;
            break;
          }
        }
        if (occluded) continue;
      }

      const falloff =
        dist <= 2.8
          ? 1.0
          : 1.0 - 0.35 * ((dist - 2.8) / (GALE_SCATTER_REACH - 2.8));

      const isDirect = dist <= 2.0;
      const closeRangeMult =
        shooterStats.closeRangeDamageBonus > 0 &&
        dist <= shooterStats.closeRangeMaxDistM
          ? 1 + shooterStats.closeRangeDamageBonus
          : 1.0;
      const directHitMult =
        isDirect && shooterStats.directHitBonus > 0
          ? 1 + shooterStats.directHitBonus
          : 1.0;
      const rawDamage = Math.round(
        gadget.baseDamage *
          damageMult *
          closeRangeMult *
          directHitMult *
          falloff,
      );
      const damage = applyBraceDamageMitigation(
        rawDamage,
        target.braced,
        isDirect,
      );

      const targetStats = computeCritterStats(target.species, target.equipped);
      const kbScale =
        gadget.knockback *
        falloff *
        kbBonusMult *
        (1 - targetStats.knockbackResist) *
        getBraceKnockbackMultiplier(target.braced);
      const kbDir = safeNormalizeVec3({
        x: normDir.x,
        y: Math.max(0.35, normDir.y + 0.45),
        z: normDir.z,
      }) ?? { x: 0, y: 1, z: 0 };
      const knockbackVelocity: Vec3 = {
        x: kbDir.x * kbScale,
        y: kbDir.y * kbScale,
        z: kbDir.z * kbScale,
      };
      const settled = settleCritterPosition(
        world,
        carveOps,
        target.position,
        knockbackVelocity,
        waterLevel,
        bridges,
        watchtowers,
      );
      hitCritterIds.add(target.id);
      hits.push(
        finalizeHitResult(target, damage, knockbackVelocity, settled, {
          directHit: isDirect,
        }),
      );
    }

    // Post-carve floor settling for surviving critters whose footing was carved away by quake_club
    if (carveOps.length > 0) {
      for (const c of critters) {
        if (!c.alive || hitCritterIds.has(c.id)) continue;
        const wasGrounded = world.isSolid(
          c.position.x,
          c.position.y - 0.35,
          c.position.z,
        );
        const floorCarved =
          wasGrounded &&
          !isSolidAfterCarves(
            world,
            carveOps,
            c.position.x,
            c.position.y - 0.35,
            c.position.z,
          );
        if (!floorCarved) continue;
        const settled = settleCritterPosition(
          world,
          carveOps,
          c.position,
          { x: 0, y: 0, z: 0 },
          waterLevel,
          bridges,
          watchtowers,
        );
        hits.push(
          finalizeHitResult(c, 0, { x: 0, y: 0, z: 0 }, settled, {
            isCushioned: Boolean(cushionedCritterIds?.has(c.id)),
          }),
        );
      }
    }

    const enemyHits = hits.filter(
      (h) => h.critterId !== params.shooterId && (h.damage > 0 || h.drowned),
    );
    const scatterTags: TrickshotTag[] = [];
    if (enemyHits.length >= 2) {
      scatterTags.push("multi_hit");
    }
    if (enemyHits.some((h) => h.drowned)) {
      scatterTags.push("ring_out");
    }

    return {
      path,
      durationSec,
      impacts,
      carveOps,
      hits,
      shotDistanceM: Number(
        Math.hypot(
          strikeCenter.x - params.origin.x,
          strikeCenter.y - params.origin.y,
          strikeCenter.z - params.origin.z,
        ).toFixed(2),
      ),
      ...(scatterTags.length > 0 ? { trickshotTags: scatterTags } : {}),
    };
  }

  // --- 2. Ranged ballistic / drill / homing projectiles ---
  const speed = computeLaunchSpeed(
    params.gadgetId,
    params.power,
    world.mapScale,
    shooterStats.projectileSpeedMultiplier,
  );
  const maxSimSteps = world.mapScale === "grand" ? 340 : 220;
  const pos: Vec3 = { ...params.origin };
  const vel: Vec3 = {
    x: normDir.x * speed,
    y: normDir.y * speed,
    z: normDir.z * speed,
  };
  const seekerTarget =
    params.gadgetId === "seeker_firefly"
      ? resolveSeekerTarget(world, params.origin, normDir, params.droneTarget)
      : null;

  let bounced = false;
  let postBounceTime = 0;
  let impacted = false;
  let impactPos: Vec3 = { ...pos };
  let impactDir: Vec3 = { ...normDir };
  let hitTerrainForBore = false;

  const biomeUpdrafts = world.findUpdraftZones();
  const effWindScratch: Vec3 = { x: 0, y: 0, z: 0 };

  for (let step = 1; step <= maxSimSteps; step++) {
    const t = step * SIM_DT;
    durationSec = Number(t.toFixed(4));
    const prevPos: Vec3 = { ...pos };

    if (params.gadgetId === "seeker_firefly" && seekerTarget) {
      steerSeekerFirefly(world, pos, vel, normDir, seekerTarget, speed, SIM_DT);
    } else {
      const gravScale = getGravityScale(params.gadgetId);
      let ax = 0;
      let ay = -GRAVITY * gravScale;
      let az = 0;
      if (gadget.windAffected) {
        sampleEffectiveWindAt(world, safeWind, pos, biomeUpdrafts, effWindScratch);
        ax = effWindScratch.x;
        ay += effWindScratch.y;
        az = effWindScratch.z;
      }
      vel.x += ax * SIM_DT;
      vel.y += ay * SIM_DT;
      vel.z += az * SIM_DT;
    }

    pos.x += vel.x * SIM_DT;
    pos.y += vel.y * SIM_DT;
    pos.z += vel.z * SIM_DT;

    const hitCritter = findCritterCollision(
      critters,
      prevPos,
      pos,
      params.shooterId,
      t,
    );
    const hitBoss = findBossCollision(boss, prevPos, pos);
    const hitSolid = world.isSolid(pos.x, pos.y, pos.z);
    const reachedSeekerTarget =
      seekerTarget !== null &&
      Math.hypot(
        pos.x - seekerTarget.x,
        pos.y - seekerTarget.y,
        pos.z - seekerTarget.z,
      ) <= 0.75;

    if (
      params.gadgetId === "spore_burst" &&
      hitSolid &&
      !hitCritter &&
      !hitBoss &&
      !bounced
    ) {
      const surfPt = bisectSolidImpact(world, prevPos, pos);
      bounced = true;
      const normal = world.sampleNormal(surfPt.x, surfPt.y, surfPt.z);
      const dot = vel.x * normal.x + vel.y * normal.y + vel.z * normal.z;
      vel.x = (vel.x - 2 * dot * normal.x) * 0.55;
      vel.y = (vel.y - 2 * dot * normal.y) * 0.55;
      vel.z = (vel.z - 2 * dot * normal.z) * 0.55;
      pos.x = surfPt.x + normal.x * 0.25;
      pos.y = surfPt.y + normal.y * 0.25;
      pos.z = surfPt.z + normal.z * 0.25;
      path.push({ ...pos });
      continue;
    }

    if (bounced) {
      postBounceTime += SIM_DT;
    }

    if (
      hitCritter !== null ||
      hitBoss !== null ||
      hitSolid ||
      reachedSeekerTarget ||
      (bounced && postBounceTime >= 0.55)
    ) {
      impacted = true;
      impactPos =
        hitCritter !== null
          ? { ...hitCritter.hitPos }
          : hitBoss !== null
            ? { ...hitBoss.hitPos }
            : hitSolid
              ? bisectSolidImpact(world, prevPos, pos)
              : { ...pos };
      impactDir = safeNormalizeVec3(vel) ?? normDir;
      hitTerrainForBore = hitSolid && hitCritter === null && hitBoss === null;
      path.push({ ...impactPos });
      break;
    }

    // Unified solid-before-water check order matching sampleAimArc
    if (pos.y <= waterLevel) {
      if (prevPos.y > waterLevel && prevPos.y !== pos.y) {
        const frac = Math.max(
          0,
          Math.min(1, (prevPos.y - waterLevel) / (prevPos.y - pos.y)),
        );
        path.push({
          x: prevPos.x + (pos.x - prevPos.x) * frac,
          y: waterLevel,
          z: prevPos.z + (pos.z - prevPos.z) * frac,
        });
      } else {
        path.push({ x: pos.x, y: waterLevel, z: pos.z });
      }
      break;
    }

    if (isOutOfBounds(world, pos)) {
      path.push({ ...pos });
      break;
    }

    if (step % 2 === 0) {
      path.push({ ...pos });
    }
  }

  if (!impacted) {
    return { path, durationSec, impacts, carveOps, hits: [] };
  }

  // --- 3. Build weapon-specific impacts & carve ops ---
  const clampX = (x: number): number =>
    Math.max(1.0, Math.min(world.worldWidth - 1.0, x));
  const clampZ = (z: number): number =>
    Math.max(1.0, Math.min(world.worldDepth - 1.0, z));
  const horizLen = Math.hypot(normDir.x, normDir.z);
  const horizDirX = horizLen > 1e-5 ? normDir.x / horizLen : 1.0;
  const horizDirZ = horizLen > 1e-5 ? normDir.z / horizLen : 0.0;

  if (params.gadgetId === "burrow_bore") {
    const tunnelDuration = gadget.tunnelDurationSec ?? 0.6;
    const tunnelSpeed = 6.0 * mapCarveScale;
    const maxTunnelDist = tunnelSpeed * tunnelDuration;
    const minTunnelY = Math.max(1.0, waterLevel + 0.1);
    const entryPos: Vec3 = {
      x: clampX(impactPos.x),
      y: Math.max(minTunnelY, Math.min(world.worldHeight - 1.0, impactPos.y)),
      z: clampZ(impactPos.z),
    };
    let endPos: Vec3 = { ...entryPos };
    let actualTunnelDist = 0;

    if (hitTerrainForBore && maxTunnelDist > 0.05) {
      const stepDist = 0.35;
      let enteredSolid = world.isSolid(entryPos.x, entryPos.y, entryPos.z);
      let prevX = entryPos.x;
      let prevY = entryPos.y;
      let prevZ = entryPos.z;

      for (let d = stepDist; d <= maxTunnelDist + 1e-4; d += stepDist) {
        const clampedD = Math.min(d, maxTunnelDist);
        const rawX = entryPos.x + impactDir.x * clampedD;
        const rawY = entryPos.y + impactDir.y * clampedD;
        const rawZ = entryPos.z + impactDir.z * clampedD;

        if (
          rawX < 1.0 ||
          rawX > world.worldWidth - 1.0 ||
          rawZ < 1.0 ||
          rawZ > world.worldDepth - 1.0 ||
          rawY > world.worldHeight - 1.0
        ) {
          break;
        }
        if (rawY <= minTunnelY) {
          const frac =
            prevY > minTunnelY && prevY !== rawY
              ? Math.max(0, Math.min(1, (prevY - minTunnelY) / (prevY - rawY)))
              : 0;
          endPos = {
            x: clampX(prevX + (rawX - prevX) * frac),
            y: minTunnelY,
            z: clampZ(prevZ + (rawZ - prevZ) * frac),
          };
          actualTunnelDist = Math.hypot(
            endPos.x - entryPos.x,
            endPos.y - entryPos.y,
            endPos.z - entryPos.z,
          );
          break;
        }

        const curPt: Vec3 = { x: rawX, y: rawY, z: rawZ };
        const tunnelCritterHit = findCritterCollision(
          critters,
          { x: prevX, y: prevY, z: prevZ },
          curPt,
          params.shooterId,
          durationSec + 1.0,
        );
        if (tunnelCritterHit !== null) {
          endPos = { ...tunnelCritterHit.hitPos };
          actualTunnelDist = Math.hypot(
            endPos.x - entryPos.x,
            endPos.y - entryPos.y,
            endPos.z - entryPos.z,
          );
          break;
        }

        const solidHere = world.isSolid(rawX, rawY, rawZ);
        if (solidHere) {
          enteredSolid = true;
        } else if (enteredSolid && clampedD >= 0.5) {
          // Exited the far side of the drilled wall -> detonate right outside!
          endPos = curPt;
          actualTunnelDist = clampedD;
          break;
        }

        endPos = curPt;
        actualTunnelDist = clampedD;
        prevX = rawX;
        prevY = rawY;
        prevZ = rawZ;
      }

      if (actualTunnelDist > 0.05) {
        const tunnelSteps = 6;
        for (let i = 1; i <= tunnelSteps; i++) {
          const f = i / tunnelSteps;
          path.push({
            x: entryPos.x + (endPos.x - entryPos.x) * f,
            y: entryPos.y + (endPos.y - entryPos.y) * f,
            z: entryPos.z + (endPos.z - entryPos.z) * f,
          });
        }
        const actualDur = tunnelDuration * (actualTunnelDist / maxTunnelDist);
        durationSec = Number((durationSec + actualDur).toFixed(4));

        const capsuleOp: CarveOp = {
          shape: "capsule",
          center: entryPos,
          end: endPos,
          radius: Number((1.25 * carveMult).toFixed(4)),
        };
        carveOps.push(capsuleOp);
      }
    }

    const detonateOp: CarveOp = {
      shape: "sphere",
      center: endPos,
      radius: Number((gadget.carveRadius * carveMult).toFixed(4)),
    };
    carveOps.push(detonateOp);
    impacts.push({
      time: durationSec,
      position: endPos,
      carveOp: detonateOp,
      damageRadius: detonateOp.radius * 1.5,
      baseDamage: gadget.baseDamage,
      knockback: gadget.knockback,
    });
  } else if (params.gadgetId === "spore_burst") {
    const count = gadget.subSporeCount ?? 5;
    const spreadRadius = 2.4 * mapCarveScale;
    const splitTime = durationSec;
    for (let i = 0; i < count; i++) {
      const angle = (i * Math.PI * 2) / count;
      const sx = clampX(impactPos.x + Math.cos(angle) * spreadRadius);
      const sz = clampZ(impactPos.z + Math.sin(angle) * spreadRadius);
      const localY = resolveLocalScatterSurfaceY(
        world,
        sx,
        sz,
        impactPos.y,
        waterLevel,
        12.0,
      );
      const hitLand = localY !== null;
      const sy = hitLand ? localY + 0.1 : waterLevel;
      const subPos: Vec3 = { x: sx, y: sy, z: sz };
      const subCarve: CarveOp | null = hitLand
        ? {
            shape: "sphere",
            center: subPos,
            radius: Number((gadget.carveRadius * 0.65 * carveMult).toFixed(4)),
          }
        : null;
      if (subCarve) {
        carveOps.push(subCarve);
      }
      impacts.push({
        time: Number(
          (
            splitTime +
            SCATTER_BOMB_SPLIT_BASE_SEC +
            i * SCATTER_BOMB_SPLIT_STAGGER_SEC
          ).toFixed(4),
        ),
        position: subPos,
        carveOp: subCarve,
        damageRadius: 2.9 * mapCarveScale,
        baseDamage: gadget.baseDamage,
        knockback: gadget.knockback,
        isSubSpore: true,
      });
    }
    durationSec = Number(
      (
        splitTime +
        SCATTER_BOMB_SPLIT_BASE_SEC +
        Math.max(0, count - 1) * SCATTER_BOMB_SPLIT_STAGGER_SEC
      ).toFixed(4),
    );
  } else if (params.gadgetId === "napalm_bomb") {
    const impactTime = durationSec;
    const primaryRadius = Number((gadget.carveRadius * carveMult).toFixed(4));
    const primaryCarve: CarveOp = {
      shape: "sphere",
      center: { ...impactPos },
      radius: primaryRadius,
    };
    carveOps.push(primaryCarve);
    impacts.push({
      time: impactTime,
      position: { ...impactPos },
      carveOp: primaryCarve,
      damageRadius: Math.max(4.6, primaryRadius * 1.6),
      baseDamage: gadget.baseDamage,
      knockback: gadget.knockback,
      impactKind: "napalm",
    });

    const subCount = gadget.subSporeCount ?? 6;
    const baseAngle = Math.atan2(horizDirZ, horizDirX);
    const fanAngles = [-0.55, 0.55, -0.22, 0.22, -0.82, 0.82];
    const fanDists = [2.2, 2.2, 3.8, 3.8, 5.2, 5.2];
    const subRadius = Number((2.1 * carveMult).toFixed(4));
    for (let i = 0; i < subCount; i++) {
      const ang = baseAngle + (fanAngles[i % fanAngles.length] ?? 0);
      const dist = (fanDists[i % fanDists.length] ?? 3.0) * mapCarveScale;
      const sx = clampX(impactPos.x + Math.cos(ang) * dist);
      const sz = clampZ(impactPos.z + Math.sin(ang) * dist);
      const localY = resolveLocalScatterSurfaceY(
        world,
        sx,
        sz,
        impactPos.y,
        waterLevel,
        7.5,
      );
      const hitLand = localY !== null;
      const sy = hitLand ? localY + 0.1 : waterLevel;
      const subPos: Vec3 = { x: sx, y: sy, z: sz };
      const subCarve: CarveOp | null = hitLand
        ? {
            shape: "sphere",
            center: subPos,
            radius: subRadius,
          }
        : null;
      if (subCarve) {
        carveOps.push(subCarve);
      }
      impacts.push({
        time: Number((impactTime + (i + 1) * 0.11).toFixed(4)),
        position: subPos,
        carveOp: subCarve,
        damageRadius: 4.4,
        baseDamage: Math.round(gadget.baseDamage * 0.86),
        knockback: 9,
        isSubSpore: true,
        impactKind: "napalm",
      });
    }
    durationSec = Number((impactTime + subCount * 0.11).toFixed(4));
  } else if (params.gadgetId === "thunder_barrage") {
    const impactTime = durationSec;
    const offsets = [-6, -3, 0, 3, 6];
    const boltRadius = Number((2.7 * carveMult).toFixed(4));
    for (let i = 0; i < offsets.length; i++) {
      const offset = (offsets[i] ?? 0) * mapCarveScale;
      const sx = clampX(impactPos.x + horizDirX * offset);
      const sz = clampZ(impactPos.z + horizDirZ * offset);
      const surfY = world.getSurfaceY(sx, sz);
      const hitLand = surfY !== null && surfY > waterLevel;
      const sy = hitLand ? surfY + 0.1 : waterLevel;
      const boltPos: Vec3 = { x: sx, y: sy, z: sz };
      const boltCarve: CarveOp | null = hitLand
        ? {
            shape: "sphere",
            center: boltPos,
            radius: boltRadius,
          }
        : null;
      if (boltCarve) {
        carveOps.push(boltCarve);
      }
      impacts.push({
        time: Number((impactTime + i * 0.14).toFixed(4)),
        position: boltPos,
        carveOp: boltCarve,
        damageRadius: 5.2,
        baseDamage: gadget.baseDamage,
        knockback: 14,
        impactKind: "lightning",
      });
    }
    durationSec = Number(
      (impactTime + (offsets.length - 1) * 0.14).toFixed(4),
    );
  } else if (params.gadgetId === "meteor_swarm") {
    const impactTime = durationSec;
    const meteorCount = 7;
    const maxRadius = world.mapScale === "grand" ? 10.5 : 7.5;
    const goldenAngle = 2.399963229728653;
    const meteorRadius = Number((3.1 * carveMult).toFixed(4));
    for (let i = 0; i < meteorCount; i++) {
      const r = i === 0 ? 0 : maxRadius * Math.sqrt(i / (meteorCount - 1));
      const ang = i * goldenAngle;
      const sx = clampX(impactPos.x + Math.cos(ang) * r);
      const sz = clampZ(impactPos.z + Math.sin(ang) * r);
      const surfY = world.getSurfaceY(sx, sz);
      const hitLand = surfY !== null && surfY > waterLevel;
      const sy = hitLand ? surfY + 0.1 : waterLevel;
      const meteorPos: Vec3 = { x: sx, y: sy, z: sz };
      const meteorCarve: CarveOp | null = hitLand
        ? {
            shape: "sphere",
            center: meteorPos,
            radius: meteorRadius,
          }
        : null;
      if (meteorCarve) {
        carveOps.push(meteorCarve);
      }
      impacts.push({
        time: Number((impactTime + i * 0.13).toFixed(4)),
        position: meteorPos,
        carveOp: meteorCarve,
        damageRadius: 5.8,
        baseDamage: gadget.baseDamage,
        knockback: 16,
        impactKind: "meteor",
      });
    }
    durationSec = Number(
      (impactTime + (meteorCount - 1) * 0.13).toFixed(4),
    );
  } else if (params.gadgetId === "singularity_rift") {
    const impactTime = durationSec;
    const novaTime = Number((impactTime + 0.55).toFixed(4));
    const novaCarve: CarveOp = {
      shape: "sphere",
      center: { ...impactPos },
      radius: Number((4.8 * carveMult).toFixed(4)),
    };
    carveOps.push(novaCarve);
    impacts.push({
      time: impactTime,
      position: { ...impactPos },
      carveOp: null,
      damageRadius: 11.5,
      baseDamage: Math.round(gadget.baseDamage * 0.265),
      knockback: -20,
      isPull: true,
      impactKind: "singularity",
    });
    impacts.push({
      time: novaTime,
      position: { ...impactPos },
      carveOp: novaCarve,
      damageRadius: 10.5,
      baseDamage: gadget.baseDamage,
      knockback: 22,
      impactKind: "singularity",
    });
    durationSec = novaTime;
  } else if (params.gadgetId === "tactical_nuke") {
    const tacRadius = Number(Math.min(5.2, gadget.carveRadius * carveMult).toFixed(4));
    const tacCarve: CarveOp = {
      shape: "sphere",
      center: { ...impactPos },
      radius: tacRadius,
    };
    carveOps.push(tacCarve);
    impacts.push({
      time: durationSec,
      position: { ...impactPos },
      carveOp: tacCarve,
      damageRadius: Number(Math.max(5.8, tacRadius * 1.65).toFixed(4)),
      baseDamage: gadget.baseDamage,
      knockback: gadget.knockback,
      impactKind: "tactical_nuke",
    });
  } else if (params.gadgetId === "acorn_nuke") {
    const nukeRadius = Number(Math.min(9.5, 7.5 * carveMult).toFixed(4));
    const nukeCarve: CarveOp = {
      shape: "sphere",
      center: { ...impactPos },
      radius: nukeRadius,
    };
    carveOps.push(nukeCarve);
    impacts.push({
      time: durationSec,
      position: { ...impactPos },
      carveOp: nukeCarve,
      damageRadius: world.mapScale === "grand" ? 18.5 : 14.5,
      baseDamage: gadget.baseDamage,
      knockback: 28,
      impactKind: "nuke",
    });
  } else {
    const isPull = params.gadgetId === "gravity_mine";
    const carveRadius = Number((gadget.carveRadius * carveMult).toFixed(4));
    const carveOp: CarveOp = {
      shape: "sphere",
      center: impactPos,
      radius: carveRadius,
    };
    carveOps.push(carveOp);

    const damageRadius = isPull
      ? Math.max(4.5, carveRadius * 2.2)
      : params.gadgetId === "shock_magnet"
        ? Math.max(3.8, carveRadius * 2.2)
        : Math.max(3.5, carveRadius * 1.45);

    impacts.push({
      time: durationSec,
      position: impactPos,
      carveOp,
      damageRadius,
      baseDamage: gadget.baseDamage,
      knockback: Math.abs(gadget.knockback),
      ...(isPull ? { isPull: true } : {}),
    });
  }

  // --- 4. Twin Shoulder Pod bonus mini-dart on direct enemy hits ---
  if (shooterStats.bonusMiniDart && impacts.length > 0) {
    const centerImpact =
      params.gadgetId === "thunder_barrage"
        ? (impacts[2] ?? impacts[0])
        : params.gadgetId === "singularity_rift"
          ? (impacts[1] ?? impacts[0])
          : impacts[0];
    if (centerImpact) {
      const checkPositions: Vec3[] =
        params.gadgetId === "spore_burst"
          ? [impactPos, centerImpact.position]
          : [centerImpact.position];
      const checkRadius = Math.min(2.0, centerImpact.damageRadius);
      let triggerPos: Vec3 | null = null;
      for (const probePos of checkPositions) {
        const directHit = critters.some((c) => {
          if (!c.alive || c.id === params.shooterId) return false;
          const d = Math.hypot(
            c.position.x - probePos.x,
            c.position.y + CRITTER_HEIGHT_CENTER - probePos.y,
            c.position.z - probePos.z,
          );
          return d <= checkRadius;
        });
        if (directHit) {
          triggerPos = probePos;
          break;
        }
      }
      if (triggerPos) {
        const miniCarve: CarveOp = {
          shape: "sphere",
          center: { ...triggerPos },
          radius: Number((1.0 * carveMult).toFixed(4)),
        };
        carveOps.push(miniCarve);
        impacts.push({
          time: Number((durationSec + 0.08).toFixed(4)),
          position: { ...triggerPos },
          carveOp: miniCarve,
          damageRadius: 2.0,
          baseDamage: 12,
          knockback: 3,
        });
      }
    }
  }

  // --- 5. Resolve damage, knockback, fall damage & post-carve settling ---
  const hits: CritterHitResult[] = [];
  const hasPullThenBlast =
    impacts.length >= 2 &&
    impacts[0]?.isPull === true &&
    impacts.slice(1).some((imp) => !imp.isPull);
  const EMPTY_CARVE_OPS: readonly CarveOp[] = [];

  const clampKbVel = (vel: Vec3): void => {
    const spd = Math.hypot(vel.x, vel.y, vel.z);
    if (spd > MAX_KB_SPEED) {
      const s = MAX_KB_SPEED / spd;
      vel.x *= s;
      vel.y *= s;
      vel.z *= s;
    }
  };

  for (const critter of critters) {
    if (!critter.alive) continue;
    const targetStats = computeCritterStats(critter.species, critter.equipped);
    const perfectMult = params.perfectLaunch ? PERFECT_LAUNCH_DAMAGE_MULT : 1.0;
    let totalDamage = 0;
    let affected = false;
    let critterDirectHit = false;
    let subHitCount = 0;

    const evalImpactsAt = (
      evalPos: Vec3,
      stageImpacts: readonly ImpactEvent[],
      outKbVel: Vec3,
    ): boolean => {
      let stageAffected = false;
      const centerY = evalPos.y + CRITTER_HEIGHT_CENTER;
      for (const imp of stageImpacts) {
        const dx = evalPos.x - imp.position.x;
        const dy = centerY - imp.position.y;
        const dz = evalPos.z - imp.position.z;
        const dist = Math.hypot(dx, dy, dz);
        if (dist > imp.damageRadius) continue;

        stageAffected = true;
        affected = true;
        const isDirect = dist <= DIRECT_HIT_RADIUS_M;
        let falloff: number;
        if (isDirect) {
          falloff = 1.0;
          critterDirectHit = true;
        } else {
          const span = Math.max(0.01, imp.damageRadius - DIRECT_HIT_RADIUS_M);
          const t = Math.max(
            0,
            Math.min(1, (dist - DIRECT_HIT_RADIUS_M) / span),
          );
          falloff = 0.22 + 0.68 * (1 - t) * (1 - t);
        }
        const isMultiHitSub =
          imp.isSubSpore === true ||
          imp.impactKind === "lightning" ||
          imp.impactKind === "meteor";
        const overlapMult = isMultiHitSub ? Math.pow(0.65, subHitCount) : 1.0;
        const shotDist = Math.hypot(
          imp.position.x - params.origin.x,
          imp.position.y - params.origin.y,
          imp.position.z - params.origin.z,
        );
        const sniperMult =
          shooterApex === "siege_sniper" &&
          shotDist >= SIEGE_SNIPER_MIN_RANGE_M
            ? 1.1
            : 1.0;
        const closeRangeMult =
          shooterStats.closeRangeDamageBonus > 0 &&
          shotDist <= shooterStats.closeRangeMaxDistM
            ? 1 + shooterStats.closeRangeDamageBonus
            : 1.0;
        const directHitMult =
          isDirect && shooterStats.directHitBonus > 0
            ? 1 + shooterStats.directHitBonus
            : 1.0;
        const rawDmg = Math.round(
          imp.baseDamage *
            falloff *
            overlapMult *
            damageMult *
            sniperMult *
            closeRangeMult *
            directHitMult *
            perfectMult,
        );
        const dmg = applyBraceDamageMitigation(rawDmg, critter.braced, isDirect);

        if (isMultiHitSub && dmg > 0) {
          subHitCount += 1;
        }
        totalDamage += dmg;

        const kbMag =
          Math.abs(imp.knockback) *
          falloff *
          kbBonusMult *
          (1 - targetStats.knockbackResist) *
          getBraceKnockbackMultiplier(critter.braced);
        if (kbMag > 0.01) {
          const rawDir: Vec3 = imp.isPull
            ? { x: -dx, y: Math.max(0.35, -dy + 0.4), z: -dz }
            : dist < 0.05
              ? { x: 0, y: 1, z: 0 }
              : { x: dx, y: Math.max(0.35, dy + 0.45), z: dz };
          const kbDir = safeNormalizeVec3(rawDir) ?? { x: 0, y: 1, z: 0 };
          outKbVel.x += kbDir.x * kbMag;
          outKbVel.y += kbDir.y * kbMag;
          outKbVel.z += kbDir.z * kbMag;
        }
      }
      return stageAffected;
    };

    if (hasPullThenBlast) {
      const pullImpacts = impacts.filter((imp) => imp.isPull);
      const blastImpacts = impacts.filter((imp) => !imp.isPull);
      let workingPos: Vec3 = { ...critter.position };
      const pullVel: Vec3 = { x: 0, y: 0, z: 0 };
      const pulled = evalImpactsAt(workingPos, pullImpacts, pullVel);
      let drownedInPull = false;

      if (pulled) {
        clampKbVel(pullVel);
        const pullSettled = settleCritterPosition(
          world,
          EMPTY_CARVE_OPS,
          workingPos,
          pullVel,
          waterLevel,
          bridges,
          watchtowers,
        );
        workingPos = pullSettled.position;
        drownedInPull = pullSettled.drowned;
        if (!drownedInPull) {
          totalDamage += computeFallDamage(
            pullSettled.fallDrop,
            targetStats.fallDamageResist,
          );
        }
      }

      if (drownedInPull) {
        // Still evaluate Stage-2 nova so Water Rescue targets take full singularity blast damage
        const stage2Vel: Vec3 = { x: 0, y: 0, z: 0 };
        evalImpactsAt(workingPos, blastImpacts, stage2Vel);
        hits.push(
          finalizeHitResult(
            critter,
            totalDamage,
            pullVel,
            { position: workingPos, drowned: true, fallDrop: 0 },
            {
              directHit: critterDirectHit,
              perfectLaunch: params.perfectLaunch === true && affected,
            },
          ),
        );
        continue;
      }

      const blastVel: Vec3 = { x: 0, y: 0, z: 0 };
      const blasted = evalImpactsAt(workingPos, blastImpacts, blastVel);
      const wasGrounded = world.isSolid(
        workingPos.x,
        workingPos.y - 0.35,
        workingPos.z,
      );
      const floorCarved =
        carveOps.length > 0 &&
        wasGrounded &&
        !isSolidAfterCarves(
          world,
          carveOps,
          workingPos.x,
          workingPos.y - 0.35,
          workingPos.z,
        );

      if (!affected && !floorCarved) {
        continue;
      }

      clampKbVel(blastVel);
      const settled = settleCritterPosition(
        world,
        carveOps,
        workingPos,
        blastVel,
        waterLevel,
        bridges,
        watchtowers,
      );
      hits.push(
        finalizeHitResult(
          critter,
          totalDamage,
          blasted ? blastVel : pullVel,
          settled,
          {
            directHit: critterDirectHit,
            perfectLaunch: params.perfectLaunch === true && affected,
            isCushioned: !affected && Boolean(cushionedCritterIds?.has(critter.id)),
          },
        ),
      );
      continue;
    }

    const kbVel: Vec3 = { x: 0, y: 0, z: 0 };
    evalImpactsAt(critter.position, impacts, kbVel);

    // Even if outside damageRadius, check if terrain directly underfoot was carved out
    const wasGrounded = world.isSolid(
      critter.position.x,
      critter.position.y - 0.35,
      critter.position.z,
    );
    const floorCarved =
      carveOps.length > 0 &&
      wasGrounded &&
      !isSolidAfterCarves(
        world,
        carveOps,
        critter.position.x,
        critter.position.y - 0.35,
        critter.position.z,
      );

    if (!affected && !floorCarved) {
      continue;
    }

    clampKbVel(kbVel);
    const settled = settleCritterPosition(
      world,
      carveOps,
      critter.position,
      kbVel,
      waterLevel,
      bridges,
      watchtowers,
    );
    hits.push(
      finalizeHitResult(critter, totalDamage, kbVel, settled, {
        directHit: critterDirectHit,
        perfectLaunch: params.perfectLaunch === true && affected,
        isCushioned: !affected && Boolean(cushionedCritterIds?.has(critter.id)),
      }),
    );
  }

  const primaryImpactPos = impacts[0]?.position ?? impactPos;
  const shotDistanceM = Number(
    Math.hypot(
      primaryImpactPos.x - params.origin.x,
      primaryImpactPos.y - params.origin.y,
      primaryImpactPos.z - params.origin.z,
    ).toFixed(2),
  );
  const nonShooterHits = hits.filter(
    (h) => h.critterId !== params.shooterId && (h.damage > 0 || h.drowned),
  );
  const trickshotTags: TrickshotTag[] = [];
  if (nonShooterHits.length > 0) {
    const longShotThreshold = world.mapScale === "grand" ? 48.0 : 24.0;
    if (shotDistanceM >= longShotThreshold) {
      trickshotTags.push("long_shot");
    }
    if (nonShooterHits.length >= 2) {
      trickshotTags.push("multi_hit");
    }
    if (nonShooterHits.some((h) => h.drowned)) {
      trickshotTags.push("ring_out");
    }
    if (params.gadgetId === "spore_burst" && bounced) {
      trickshotTags.push("bank_shot");
    }
    if (
      params.perfectLaunch === true &&
      nonShooterHits.some((h) => h.directHit === true)
    ) {
      trickshotTags.push("perfect_direct");
    }
    const hitAirborne = nonShooterHits.some((h) => {
      const orig = critters.find((c) => c.id === h.critterId);
      if (!orig) return false;
      return !world.isSolid(orig.position.x, orig.position.y - 0.8, orig.position.z);
    });
    if (hitAirborne) {
      trickshotTags.push("air_shot");
    }
  }

  return {
    path,
    durationSec,
    impacts,
    carveOps,
    hits,
    shotDistanceM,
    ...(trickshotTags.length > 0 ? { trickshotTags } : {}),
  };
}

/** Input parameters for simulating a species' unique active Signature Skill. */
export interface SpeciesSkillParams {
  shooterId: string;
  skillId: SpeciesSkillId;
  origin: Vec3;
  direction: Vec3;
  power?: number;
  target?: Vec3;
  species: SpeciesId;
  equipped: Partial<Record<HardpointSlot, MutationId>>;
  apex: ApexId | null;
  knockbackScale?: number;
}

/** Complete deterministic simulation output for a species Signature Skill. */
export interface SpeciesSkillSimulationResult extends ShotSimulationResult {
  skillId: SpeciesSkillId;
  casterDestination?: Vec3;
  casterDrowned?: boolean;
  casterFallDrop?: number;
  casterFallCushioned?: boolean;
}

interface SkillRadialResolveOptions {
  shooterId: string;
  origin: Vec3;
  damageMult: number;
  kbBonusMult: number;
  shooterApex: ApexId | null;
  closeRangeDamageBonus: number;
  closeRangeMaxDistM: number;
  directHitBonus: number;
  excludeShooter?: boolean;
  allowFullOverlap?: boolean;
  cushionedCritterIds?: ReadonlySet<string>;
  bridges?: readonly DestructibleBridgeState[];
  watchtowers?: readonly WatchtowerAnchor[];
}

function resolveRadialSkillHits(
  world: SdfWorld,
  critters: readonly CritterState[],
  impacts: readonly ImpactEvent[],
  carveOps: readonly CarveOp[],
  waterLevel: number,
  opts: SkillRadialResolveOptions,
): CritterHitResult[] {
  const hits: CritterHitResult[] = [];
  const clampKbVel = (vel: Vec3): void => {
    const spd = Math.hypot(vel.x, vel.y, vel.z);
    if (spd > MAX_KB_SPEED) {
      const s = MAX_KB_SPEED / spd;
      vel.x *= s;
      vel.y *= s;
      vel.z *= s;
    }
  };

  for (const critter of critters) {
    if (!critter.alive) continue;
    if (opts.excludeShooter && critter.id === opts.shooterId) continue;

    const targetStats = computeCritterStats(critter.species, critter.equipped);
    let totalDamage = 0;
    let affected = false;
    let critterDirectHit = false;
    let subHitCount = 0;
    const kbVel: Vec3 = { x: 0, y: 0, z: 0 };
    const centerY = critter.position.y + CRITTER_HEIGHT_CENTER;

    for (const imp of impacts) {
      const dx = critter.position.x - imp.position.x;
      const dy = centerY - imp.position.y;
      const dz = critter.position.z - imp.position.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > imp.damageRadius) continue;

      affected = true;
      const isDirect = dist <= DIRECT_HIT_RADIUS_M;
      let falloff: number;
      if (isDirect) {
        falloff = 1.0;
        critterDirectHit = true;
      } else {
        const span = Math.max(0.01, imp.damageRadius - DIRECT_HIT_RADIUS_M);
        const t = Math.max(
          0,
          Math.min(1, (dist - DIRECT_HIT_RADIUS_M) / span),
        );
        falloff = 0.22 + 0.68 * (1 - t) * (1 - t);
      }

      const overlapMult =
        !opts.allowFullOverlap && imp.isSubSpore === true
          ? Math.pow(0.65, subHitCount)
          : 1.0;
      const shotDist = Math.hypot(
        imp.position.x - opts.origin.x,
        imp.position.y - opts.origin.y,
        imp.position.z - opts.origin.z,
      );
      const sniperMult =
        opts.shooterApex === "siege_sniper" &&
        shotDist >= SIEGE_SNIPER_MIN_RANGE_M
          ? 1.1
          : 1.0;
      const closeRangeMult =
        opts.closeRangeDamageBonus > 0 && shotDist <= opts.closeRangeMaxDistM
          ? 1 + opts.closeRangeDamageBonus
          : 1.0;
      const directHitMult =
        isDirect && opts.directHitBonus > 0 ? 1 + opts.directHitBonus : 1.0;

      const rawDmg = Math.round(
        imp.baseDamage *
          falloff *
          overlapMult *
          opts.damageMult *
          sniperMult *
          closeRangeMult *
          directHitMult,
      );
      const dmg = applyBraceDamageMitigation(rawDmg, critter.braced, isDirect);
      if (imp.isSubSpore === true && dmg > 0) {
        subHitCount += 1;
      }
      totalDamage += dmg;

      const kbMag =
        Math.abs(imp.knockback) *
        falloff *
        opts.kbBonusMult *
        (1 - targetStats.knockbackResist) *
        getBraceKnockbackMultiplier(critter.braced);
      if (kbMag > 0.01) {
        const rawDir: Vec3 =
          dist < 0.05
            ? { x: 0, y: 1, z: 0 }
            : { x: dx, y: Math.max(0.35, dy + 0.45), z: dz };
        const kbDir = safeNormalizeVec3(rawDir) ?? { x: 0, y: 1, z: 0 };
        kbVel.x += kbDir.x * kbMag;
        kbVel.y += kbDir.y * kbMag;
        kbVel.z += kbDir.z * kbMag;
      }
    }

    const wasGrounded = world.isSolid(
      critter.position.x,
      critter.position.y - 0.35,
      critter.position.z,
    );
    const floorCarved =
      carveOps.length > 0 &&
      wasGrounded &&
      !isSolidAfterCarves(
        world,
        carveOps,
        critter.position.x,
        critter.position.y - 0.35,
        critter.position.z,
      );

    if (!affected && !floorCarved) {
      continue;
    }

    clampKbVel(kbVel);
    const settled = settleCritterPosition(
      world,
      carveOps,
      critter.position,
      kbVel,
      waterLevel,
      opts.bridges,
      opts.watchtowers,
    );
    hits.push(
      finalizeHitResult(critter, totalDamage, kbVel, settled, {
        directHit: critterDirectHit,
        isCushioned: !affected && Boolean(opts.cushionedCritterIds?.has(critter.id)),
      }),
    );
  }

  return hits;
}

function rotateDirYaw(dir: Vec3, yawDelta: number): Vec3 {
  const c = Math.cos(yawDelta);
  const s = Math.sin(yawDelta);
  return {
    x: dir.x * c + dir.z * s,
    y: dir.y,
    z: -dir.x * s + dir.z * c,
  };
}

/**
 * Deterministically simulate any of the 6 unique active Species Signature Skills:
 * - `seismic_tunnel` (Mole): up to 14m subterranean tunnel carve + rival upward pop-up + caster relocation
 * - `scrap_barrage` (Norway Rat): 3-bomblet bouncing wind-ignoring cluster (20 dmg each)
 * - `boulder_hurl` (Ridge Badger): heavy wind-affected siege boulder (56 dmg, 4.2m crater, 20 KB)
 * - `updraft_dive` (Glider Squirrel): non-turn-ending +10m boost + downward pinecone blast (34 dmg)
 * - `quill_volley` (Quill Hedgehog): 3-quill wind-ignoring flat fan spread (24 dmg each)
 * - `cannonball_roll` (Plated Armadillo): up to 16m terrain-following roll carving rock & punting rivals
 */
export function simulateSpeciesSkill(
  world: SdfWorld,
  critters: readonly CritterState[],
  params: SpeciesSkillParams,
  wind: Vec3,
  waterLevel: number,
  cushionedCritterIds?: ReadonlySet<string>,
  bridges?: readonly DestructibleBridgeState[],
  boss?: BossState | null,
  watchtowers?: readonly WatchtowerAnchor[],
): SpeciesSkillSimulationResult {
  const emptyResult: SpeciesSkillSimulationResult = {
    skillId: params.skillId,
    path: [],
    durationSec: 0,
    impacts: [],
    carveOps: [],
    hits: [],
  };
  if (!isFiniteVec3(params.origin)) {
    return emptyResult;
  }
  const normDir = safeNormalizeVec3(params.direction);
  if (!normDir) {
    return {
      ...emptyResult,
      path: [{ ...params.origin }],
    };
  }

  const skill = SPECIES_SKILL_CATALOG[params.skillId];
  const caster = critters.find((c) => c.id === params.shooterId);
  const startFeet: Vec3 = caster
    ? { ...caster.position }
    : { x: params.origin.x, y: Math.max(waterLevel + 0.2, params.origin.y - 0.6), z: params.origin.z };

  const shooterStats = computeCritterStats(params.species, params.equipped);
  const shooterApex = params.apex ?? shooterStats.apex;
  const mapCarveScale =
    world.mapScale === "grand" ? GRAND_CARVE_MULTIPLIER : 1.0;
  const carveMult = shooterStats.carveMultiplier * mapCarveScale;
  const damageMult =
    (shooterApex === "apex_hybrid" ? 1.1 : 1.0) * (1 + shooterStats.damageBonus);
  const kbScale =
    params.knockbackScale !== undefined && Number.isFinite(params.knockbackScale)
      ? Math.max(0.1, params.knockbackScale)
      : 1.0;
  const kbBonusMult = (1 + shooterStats.knockbackBonus) * kbScale;
  const power = clampPower(params.power ?? 0.72);
  const safeWind = isFiniteVec3(wind) ? wind : ZERO_WIND;

  const radialOpts: SkillRadialResolveOptions = {
    shooterId: params.shooterId,
    origin: params.origin,
    damageMult,
    kbBonusMult,
    shooterApex,
    closeRangeDamageBonus: shooterStats.closeRangeDamageBonus,
    closeRangeMaxDistM: shooterStats.closeRangeMaxDistM,
    directHitBonus: shooterStats.directHitBonus,
    ...(cushionedCritterIds ? { cushionedCritterIds } : {}),
    ...(bridges ? { bridges } : {}),
    ...(watchtowers ? { watchtowers } : {}),
  };

  // --- 1. Tunnel Mole: Seismic Tunnel ---
  if (params.skillId === "seismic_tunnel") {
    const clampedY = Math.max(-0.45, Math.min(0.55, normDir.y));
    const drillDir = safeNormalizeVec3({
      x: normDir.x,
      y: clampedY,
      z: normDir.z,
    }) ?? { x: 1, y: 0, z: 0 };

    const minY = Math.max(1.0, waterLevel + 0.35);
    const clampX = (x: number): number =>
      Math.max(1.5, Math.min(world.worldWidth - 1.5, x));
    const clampY = (y: number): number =>
      Math.max(minY, Math.min(world.worldHeight - 1.5, y));
    const clampZ = (z: number): number =>
      Math.max(1.5, Math.min(world.worldDepth - 1.5, z));

    const entryCenter: Vec3 = {
      x: clampX(startFeet.x),
      y: clampY(startFeet.y + 0.55),
      z: clampZ(startFeet.z),
    };
    let endCenter: Vec3 = { ...entryCenter };
    const path: Vec3[] = [{ ...entryCenter }];
    const maxDist = 14.0;
    const step = 0.4;
    let lastSampleDist = 0;

    for (let d = step; d <= maxDist + 1e-4; d += step) {
      const clampedD = Math.min(d, maxDist);
      const nx = entryCenter.x + drillDir.x * clampedD;
      const ny = entryCenter.y + drillDir.y * clampedD;
      const nz = entryCenter.z + drillDir.z * clampedD;
      if (
        nx < 1.5 ||
        nx > world.worldWidth - 1.5 ||
        nz < 1.5 ||
        nz > world.worldDepth - 1.5 ||
        ny > world.worldHeight - 1.5 ||
        ny < minY
      ) {
        break;
      }
      endCenter = { x: nx, y: ny, z: nz };
      if (clampedD - lastSampleDist >= 1.2) {
        path.push({ ...endCenter });
        lastSampleDist = clampedD;
      }
    }
    const lastPt = path[path.length - 1];
    if (
      !lastPt ||
      Math.hypot(
        lastPt.x - endCenter.x,
        lastPt.y - endCenter.y,
        lastPt.z - endCenter.z,
      ) > 0.1
    ) {
      path.push({ ...endCenter });
    }

    const actualDist = Math.hypot(
      endCenter.x - entryCenter.x,
      endCenter.y - entryCenter.y,
      endCenter.z - entryCenter.z,
    );
    const durationSec = Number((0.35 + actualDist / 24).toFixed(4));
    const tunnelR = Number((skill.carveRadius * carveMult).toFixed(4));
    const exitR = Number((tunnelR * 1.15).toFixed(4));

    const capsuleOp: CarveOp = {
      shape: "capsule",
      center: entryCenter,
      end: endCenter,
      radius: tunnelR,
    };
    const exitOp: CarveOp = {
      shape: "sphere",
      center: endCenter,
      radius: exitR,
    };
    const carveOps: CarveOp[] = [capsuleOp, exitOp];
    const midCenter: Vec3 = {
      x: (entryCenter.x + endCenter.x) * 0.5,
      y: (entryCenter.y + endCenter.y) * 0.5,
      z: (entryCenter.z + endCenter.z) * 0.5,
    };
    const impactRadius = Math.max(3.0, tunnelR + 1.4);
    const impacts: ImpactEvent[] = [
      {
        time: Number((durationSec * 0.5).toFixed(4)),
        position: midCenter,
        carveOp: capsuleOp,
        damageRadius: impactRadius,
        baseDamage: skill.baseDamage,
        knockback: skill.knockback,
      },
      {
        time: durationSec,
        position: endCenter,
        carveOp: exitOp,
        damageRadius: impactRadius,
        baseDamage: skill.baseDamage,
        knockback: skill.knockback,
      },
    ];

    const hits: CritterHitResult[] = [];
    const hitIds = new Set<string>();
    const hitRadius = Math.max(2.6, tunnelR + 1.1);

    for (const target of critters) {
      if (!target.alive || target.id === params.shooterId) continue;
      const cx = target.position.x;
      const cy = target.position.y + CRITTER_HEIGHT_CENTER;
      const cz = target.position.z;
      const segDist = distToSegment3DScalars(
        cx,
        cy,
        cz,
        entryCenter.x,
        entryCenter.y,
        entryCenter.z,
        endCenter.x,
        endCenter.y,
        endCenter.z,
      );
      if (segDist <= hitRadius) {
        hitIds.add(target.id);
        const falloff =
          segDist <= tunnelR + 0.5
            ? 1.0
            : Math.max(
                0.65,
                1.0 -
                  0.35 *
                    ((segDist - (tunnelR + 0.5)) /
                      Math.max(0.25, hitRadius - (tunnelR + 0.5))),
              );
        const shotDist = Math.hypot(
          cx - entryCenter.x,
          cy - entryCenter.y,
          cz - entryCenter.z,
        );
        const closeRangeMult =
          shooterStats.closeRangeDamageBonus > 0 &&
          shotDist <= shooterStats.closeRangeMaxDistM
            ? 1 + shooterStats.closeRangeDamageBonus
            : 1.0;
        const isDirect = segDist <= DIRECT_HIT_RADIUS_M;
        const rawDmg = Math.round(
          skill.baseDamage * falloff * damageMult * closeRangeMult,
        );
        const dmg = applyBraceDamageMitigation(rawDmg, target.braced, isDirect);
        const awayX = cx - midCenter.x;
        const awayZ = cz - midCenter.z;
        const awayLen = Math.hypot(awayX, awayZ);
        const ax = awayLen > 1e-4 ? awayX / awayLen : drillDir.x;
        const az = awayLen > 1e-4 ? awayZ / awayLen : drillDir.z;
        const kbDir = safeNormalizeVec3({
          x: ax * 0.45,
          y: 0.9,
          z: az * 0.45,
        }) ?? { x: 0, y: 1, z: 0 };
        const targetStats = computeCritterStats(target.species, target.equipped);
        const kbMag = Math.min(
          MAX_KB_SPEED,
          skill.knockback *
            kbBonusMult *
            (1 - targetStats.knockbackResist) *
            getBraceKnockbackMultiplier(target.braced),
        );
        const kbVel: Vec3 = {
          x: kbDir.x * kbMag,
          y: kbDir.y * kbMag,
          z: kbDir.z * kbMag,
        };
        const settled = settleCritterPosition(
          world,
          carveOps,
          target.position,
          kbVel,
          waterLevel,
          bridges,
          watchtowers,
        );
        hits.push(
          finalizeHitResult(target, dmg, kbVel, settled, {
            directHit: segDist <= DIRECT_HIT_RADIUS_M,
          }),
        );
      }
    }

    // Settle any un-hit rivals whose footing was carved away
    for (const target of critters) {
      if (!target.alive || target.id === params.shooterId || hitIds.has(target.id)) {
        continue;
      }
      if (
        !world.isSolid(
          target.position.x,
          target.position.y - 0.35,
          target.position.z,
        ) ||
        isSolidAfterCarves(
          world,
          carveOps,
          target.position.x,
          target.position.y - 0.35,
          target.position.z,
        )
      ) {
        continue;
      }
      const settled = settleCritterPosition(
        world,
        carveOps,
        target.position,
        { x: 0, y: 0, z: 0 },
        waterLevel,
        bridges,
        watchtowers,
      );
      hits.push(
        finalizeHitResult(target, 0, { x: 0, y: 0, z: 0 }, settled, {
          isCushioned: Boolean(cushionedCritterIds?.has(target.id)),
        }),
      );
    }

    const casterSettled = settleCritterPosition(
      world,
      carveOps,
      {
        x: endCenter.x,
        y: Math.max(waterLevel + 0.3, endCenter.y - 0.25),
        z: endCenter.z,
      },
      { x: 0, y: 0, z: 0 },
      waterLevel,
    );

    return {
      skillId: params.skillId,
      path,
      durationSec,
      impacts,
      carveOps,
      hits,
      shotDistanceM: Number(actualDist.toFixed(2)),
      casterDestination: casterSettled.position,
      casterDrowned: casterSettled.drowned,
      casterFallDrop: casterSettled.fallDrop,
    };
  }

  // --- 2. Norway Rat: Scrap Barrage (3 bouncing wind-ignoring bomblets) ---
  if (params.skillId === "scrap_barrage") {
    const yawOffsets = [-0.11, 0, 0.11];
    const baseSpeed =
      computeLaunchSpeed(
        "gale_mortar",
        power,
        world.mapScale,
        shooterStats.projectileSpeedMultiplier,
      ) * 1.15;
    const maxSimSteps = world.mapScale === "grand" ? 280 : 190;
    const carveR = Number((skill.carveRadius * carveMult).toFixed(4));
    const dmgR = Math.max(2.6, carveR * 1.65);

    const impacts: ImpactEvent[] = [];
    const carveOps: CarveOp[] = [];
    let mainPath: Vec3[] = [{ ...params.origin }];
    let maxDuration = 0.2;

    for (let i = 0; i < yawOffsets.length; i++) {
      const subDir =
        safeNormalizeVec3(rotateDirYaw(normDir, yawOffsets[i] ?? 0)) ?? normDir;
      const pos: Vec3 = { ...params.origin };
      const vel: Vec3 = {
        x: subDir.x * baseSpeed,
        y: subDir.y * baseSpeed,
        z: subDir.z * baseSpeed,
      };
      const subPath: Vec3[] = [{ ...pos }];
      let bounced = false;
      let postBounceTime = 0;
      let impactPt: Vec3 | null = null;
      let impactTime = 0;

      for (let step = 1; step <= maxSimSteps; step++) {
        const t = step * SIM_DT;
        const prevPos: Vec3 = { ...pos };
        vel.y -= GRAVITY * SIM_DT;
        pos.x += vel.x * SIM_DT;
        pos.y += vel.y * SIM_DT;
        pos.z += vel.z * SIM_DT;

        const critHit = findCritterCollision(
          critters,
          prevPos,
          pos,
          params.shooterId,
          t,
        );
        const bossHit = findBossCollision(boss, prevPos, pos);
        const hitPos = critHit?.hitPos ?? bossHit?.hitPos ?? null;
        if (hitPos !== null) {
          impactPt = { ...hitPos };
          impactTime = Number(t.toFixed(4));
          subPath.push(impactPt);
          break;
        }

        const hitSolid = world.isSolid(pos.x, pos.y, pos.z);
        if (hitSolid && !bounced) {
          const surfPt = bisectSolidImpact(world, prevPos, pos);
          bounced = true;
          const normal = world.sampleNormal(surfPt.x, surfPt.y, surfPt.z);
          const dot = vel.x * normal.x + vel.y * normal.y + vel.z * normal.z;
          vel.x = (vel.x - 2 * dot * normal.x) * 0.52;
          vel.y = (vel.y - 2 * dot * normal.y) * 0.52;
          vel.z = (vel.z - 2 * dot * normal.z) * 0.52;
          pos.x = surfPt.x + normal.x * 0.25;
          pos.y = surfPt.y + normal.y * 0.25;
          pos.z = surfPt.z + normal.z * 0.25;
          subPath.push({ ...pos });
          continue;
        }

        if (bounced) {
          postBounceTime += SIM_DT;
        }

        if (hitSolid || (bounced && postBounceTime >= 0.45)) {
          impactPt = hitSolid
            ? bisectSolidImpact(world, prevPos, pos)
            : { ...pos };
          impactTime = Number(t.toFixed(4));
          subPath.push(impactPt);
          break;
        }

        if (pos.y <= waterLevel || isOutOfBounds(world, pos)) {
          subPath.push({ ...pos });
          break;
        }

        if (step % 2 === 0) {
          subPath.push({ ...pos });
        }
      }

      if (i === 1) {
        mainPath = subPath;
      }
      if (impactPt !== null) {
        maxDuration = Math.max(maxDuration, impactTime);
        const carveOp: CarveOp = {
          shape: "sphere",
          center: impactPt,
          radius: carveR,
        };
        carveOps.push(carveOp);
        impacts.push({
          time: impactTime,
          position: impactPt,
          carveOp,
          damageRadius: dmgR,
          baseDamage: skill.baseDamage,
          knockback: skill.knockback,
          ...(i !== 1 ? { isSubSpore: true } : {}),
        });
      }
    }

    const hits = resolveRadialSkillHits(
      world,
      critters,
      impacts,
      carveOps,
      waterLevel,
      { ...radialOpts, allowFullOverlap: true },
    );
    const primaryImpact = impacts[0]?.position ?? mainPath[mainPath.length - 1] ?? params.origin;

    return {
      skillId: params.skillId,
      path: mainPath,
      durationSec: Number(maxDuration.toFixed(4)),
      impacts,
      carveOps,
      hits,
      shotDistanceM: Number(
        Math.hypot(
          primaryImpact.x - params.origin.x,
          primaryImpact.y - params.origin.y,
          primaryImpact.z - params.origin.z,
        ).toFixed(2),
      ),
    };
  }

  // --- 3. Ridge Badger: Boulder Hurl ---
  if (params.skillId === "boulder_hurl") {
    const speed =
      computeLaunchSpeed(
        "gale_mortar",
        power,
        world.mapScale,
        shooterStats.projectileSpeedMultiplier,
      ) * 0.92;
    const gravScale = 1.12;
    const maxSimSteps = world.mapScale === "grand" ? 320 : 220;
    const pos: Vec3 = { ...params.origin };
    const vel: Vec3 = {
      x: normDir.x * speed,
      y: normDir.y * speed,
      z: normDir.z * speed,
    };
    const path: Vec3[] = [{ ...pos }];
    let impacted = false;
    let impactPos: Vec3 = { ...pos };
    let durationSec = 0;

    for (let step = 1; step <= maxSimSteps; step++) {
      const t = step * SIM_DT;
      durationSec = Number(t.toFixed(4));
      const prevPos: Vec3 = { ...pos };
      vel.x += safeWind.x * SIM_DT;
      vel.y += (-GRAVITY * gravScale + safeWind.y) * SIM_DT;
      vel.z += safeWind.z * SIM_DT;
      pos.x += vel.x * SIM_DT;
      pos.y += vel.y * SIM_DT;
      pos.z += vel.z * SIM_DT;

      const critHit = findCritterCollision(
        critters,
        prevPos,
        pos,
        params.shooterId,
        t,
      );
      const bossHit = findBossCollision(boss, prevPos, pos);
      const hitPos = critHit?.hitPos ?? bossHit?.hitPos ?? null;
      if (hitPos !== null) {
        impactPos = { ...hitPos };
        impacted = true;
        path.push(impactPos);
        break;
      }
      if (world.isSolid(pos.x, pos.y, pos.z)) {
        impactPos = bisectSolidImpact(world, prevPos, pos);
        impacted = true;
        path.push(impactPos);
        break;
      }
      if (pos.y <= waterLevel || isOutOfBounds(world, pos)) {
        path.push({ ...pos });
        break;
      }
      if (step % 2 === 0) {
        path.push({ ...pos });
      }
    }

    if (!impacted) {
      return {
        skillId: params.skillId,
        path,
        durationSec,
        impacts: [],
        carveOps: [],
        hits: [],
      };
    }

    const carveR = Number((skill.carveRadius * carveMult).toFixed(4));
    const carveOp: CarveOp = {
      shape: "sphere",
      center: impactPos,
      radius: carveR,
    };
    const carveOps: CarveOp[] = [carveOp];
    const impacts: ImpactEvent[] = [
      {
        time: durationSec,
        position: impactPos,
        carveOp,
        damageRadius: Math.max(5.0, carveR * 1.35),
        baseDamage: skill.baseDamage,
        knockback: skill.knockback,
      },
    ];
    const hits = resolveRadialSkillHits(
      world,
      critters,
      impacts,
      carveOps,
      waterLevel,
      radialOpts,
    );

    return {
      skillId: params.skillId,
      path,
      durationSec,
      impacts,
      carveOps,
      hits,
      shotDistanceM: Number(
        Math.hypot(
          impactPos.x - params.origin.x,
          impactPos.y - params.origin.y,
          impactPos.z - params.origin.z,
        ).toFixed(2),
      ),
    };
  }

  // --- 4. Glider Squirrel: Updraft Dive-Bomb (non-turn-ending) ---
  if (params.skillId === "updraft_dive") {
    const maxBoostY = Math.min(world.worldHeight - 2.0, startFeet.y + 10.0);
    let boostY = startFeet.y;
    for (let y = startFeet.y + 0.5; y <= maxBoostY + 1e-4; y += 0.5) {
      const probeY = Math.min(y, maxBoostY);
      if (world.isSolid(startFeet.x, probeY + 0.8, startFeet.z)) {
        break;
      }
      boostY = probeY;
    }
    const casterDestination: Vec3 = {
      x: startFeet.x,
      y: Number(boostY.toFixed(4)),
      z: startFeet.z,
    };

    const dropY = resolveLocalScatterSurfaceY(
      world,
      startFeet.x,
      startFeet.z,
      startFeet.y + 0.5,
      waterLevel,
      14.0,
    );
    const dropPos: Vec3 | null =
      dropY !== null
        ? { x: startFeet.x, y: dropY + 0.1, z: startFeet.z }
        : startFeet.y > waterLevel
          ? { ...startFeet }
          : null;

    const carveOps: CarveOp[] = [];
    const impacts: ImpactEvent[] = [];
    if (dropPos && dropPos.y > waterLevel) {
      const carveR = Number((skill.carveRadius * carveMult).toFixed(4));
      const carveOp: CarveOp = {
        shape: "sphere",
        center: dropPos,
        radius: carveR,
      };
      carveOps.push(carveOp);
      impacts.push({
        time: 0.35,
        position: dropPos,
        carveOp,
        damageRadius: Math.max(3.6, carveR * 1.45),
        baseDamage: skill.baseDamage,
        knockback: skill.knockback,
      });
    }

    const hits = resolveRadialSkillHits(
      world,
      critters,
      impacts,
      carveOps,
      waterLevel,
      { ...radialOpts, excludeShooter: true },
    );

    return {
      skillId: params.skillId,
      path: [{ ...startFeet }, { ...casterDestination }],
      durationSec: 0.4,
      impacts,
      carveOps,
      hits,
      shotDistanceM: Number((casterDestination.y - startFeet.y).toFixed(2)),
      casterDestination,
      casterDrowned: false,
      casterFallCushioned: true,
    };
  }

  // --- 5. Quill Hedgehog: Quill Volley (3-quill wind-ignoring flat fan) ---
  if (params.skillId === "quill_volley") {
    const yawOffsets = [-0.09, 0, 0.09];
    const speed = computeLaunchSpeed(
      "burrow_bore",
      Math.max(0.65, power),
      world.mapScale,
      shooterStats.projectileSpeedMultiplier,
    );
    const gravScale = 0.28;
    const maxSimSteps = world.mapScale === "grand" ? 220 : 150;
    const carveR = Number((skill.carveRadius * carveMult).toFixed(4));
    const dmgR = Math.max(2.2, carveR * 1.7);

    const impacts: ImpactEvent[] = [];
    const carveOps: CarveOp[] = [];
    let mainPath: Vec3[] = [{ ...params.origin }];
    let maxDuration = 0.15;

    for (let i = 0; i < yawOffsets.length; i++) {
      const subDir =
        safeNormalizeVec3(rotateDirYaw(normDir, yawOffsets[i] ?? 0)) ?? normDir;
      const pos: Vec3 = { ...params.origin };
      const vel: Vec3 = {
        x: subDir.x * speed,
        y: subDir.y * speed,
        z: subDir.z * speed,
      };
      const subPath: Vec3[] = [{ ...pos }];
      let impactPt: Vec3 | null = null;
      let impactTime = 0;

      for (let step = 1; step <= maxSimSteps; step++) {
        const t = step * SIM_DT;
        const prevPos: Vec3 = { ...pos };
        vel.y -= GRAVITY * gravScale * SIM_DT;
        pos.x += vel.x * SIM_DT;
        pos.y += vel.y * SIM_DT;
        pos.z += vel.z * SIM_DT;

        const critHit = findCritterCollision(
          critters,
          prevPos,
          pos,
          params.shooterId,
          t,
        );
        const bossHit = findBossCollision(boss, prevPos, pos);
        const hitPos = critHit?.hitPos ?? bossHit?.hitPos ?? null;
        if (hitPos !== null) {
          impactPt = { ...hitPos };
          impactTime = Number(t.toFixed(4));
          subPath.push(impactPt);
          break;
        }
        if (world.isSolid(pos.x, pos.y, pos.z)) {
          impactPt = bisectSolidImpact(world, prevPos, pos);
          impactTime = Number(t.toFixed(4));
          subPath.push(impactPt);
          break;
        }
        if (pos.y <= waterLevel || isOutOfBounds(world, pos)) {
          subPath.push({ ...pos });
          break;
        }
        if (step % 2 === 0) {
          subPath.push({ ...pos });
        }
      }

      if (i === 1) {
        mainPath = subPath;
      }
      if (impactPt !== null) {
        maxDuration = Math.max(maxDuration, impactTime);
        const carveOp: CarveOp = {
          shape: "sphere",
          center: impactPt,
          radius: carveR,
        };
        carveOps.push(carveOp);
        impacts.push({
          time: impactTime,
          position: impactPt,
          carveOp,
          damageRadius: dmgR,
          baseDamage: skill.baseDamage,
          knockback: skill.knockback,
          ...(i !== 1 ? { isSubSpore: true } : {}),
        });
      }
    }

    const hits = resolveRadialSkillHits(
      world,
      critters,
      impacts,
      carveOps,
      waterLevel,
      { ...radialOpts, allowFullOverlap: true },
    );
    const primaryImpact =
      impacts[0]?.position ?? mainPath[mainPath.length - 1] ?? params.origin;

    return {
      skillId: params.skillId,
      path: mainPath,
      durationSec: Number(maxDuration.toFixed(4)),
      impacts,
      carveOps,
      hits,
      shotDistanceM: Number(
        Math.hypot(
          primaryImpact.x - params.origin.x,
          primaryImpact.y - params.origin.y,
          primaryImpact.z - params.origin.z,
        ).toFixed(2),
      ),
    };
  }

  // --- 6. Plated Armadillo: Cannonball Roll ---
  const hLen = Math.hypot(normDir.x, normDir.z);
  const hx = hLen > 1e-5 ? normDir.x / hLen : 0;
  const hz = hLen > 1e-5 ? normDir.z / hLen : 1;
  const maxDist = 16.0;
  const stepDist = 0.5;
  const rollR = Number((skill.carveRadius * carveMult).toFixed(4));

  let curPos: Vec3 = { ...startFeet };
  let segStart: Vec3 = { ...startFeet };
  let segDist = 0;
  let rolledDist = 0;
  let lastImpactDist = 0;
  let residualVel: Vec3 = { x: 0, y: 0, z: 0 };

  const path: Vec3[] = [{ ...curPos }];
  const carveOps: CarveOp[] = [];
  const impacts: ImpactEvent[] = [];
  const hitSet = new Set<string>();
  const pendingHits: Array<{
    target: CritterState;
    kbVel: Vec3;
    damage: number;
    directHit: boolean;
  }> = [];

  for (let d = stepDist; d <= maxDist + 1e-4; d += stepDist) {
    const nx = curPos.x + hx * stepDist;
    const nz = curPos.z + hz * stepDist;
    if (
      nx < 1.5 ||
      nx > world.worldWidth - 1.5 ||
      nz < 1.5 ||
      nz > world.worldDepth - 1.5
    ) {
      break;
    }

    const localY = resolveLocalScatterSurfaceY(
      world,
      nx,
      nz,
      curPos.y + 1.8,
      waterLevel,
      4.0,
    );
    let nextPos: Vec3;
    if (localY !== null) {
      nextPos = { x: nx, y: localY + 0.15, z: nz };
    } else if (world.isSolid(nx, curPos.y + 0.5, nz)) {
      nextPos = { x: nx, y: curPos.y, z: nz };
    } else {
      residualVel = { x: hx * 6.0, y: 1.5, z: hz * 6.0 };
      break;
    }

    const delta = Math.hypot(
      nextPos.x - curPos.x,
      nextPos.y - curPos.y,
      nextPos.z - curPos.z,
    );
    rolledDist += delta;
    segDist += delta;

    for (const target of critters) {
      if (!target.alive || target.id === params.shooterId || hitSet.has(target.id)) {
        continue;
      }
      const dist = distToSegment3DScalars(
        target.position.x,
        target.position.y + CRITTER_HEIGHT_CENTER,
        target.position.z,
        curPos.x,
        curPos.y + CRITTER_HEIGHT_CENTER,
        curPos.z,
        nextPos.x,
        nextPos.y + CRITTER_HEIGHT_CENTER,
        nextPos.z,
      );
      if (dist <= 2.0) {
        hitSet.add(target.id);
        const shotDist = Math.hypot(
          target.position.x - startFeet.x,
          target.position.y - startFeet.y,
          target.position.z - startFeet.z,
        );
        const closeRangeMult =
          shooterStats.closeRangeDamageBonus > 0 &&
          shotDist <= shooterStats.closeRangeMaxDistM
            ? 1 + shooterStats.closeRangeDamageBonus
            : 1.0;
        const isDirect = dist <= DIRECT_HIT_RADIUS_M;
        const rawDmg = Math.round(
          skill.baseDamage * damageMult * closeRangeMult,
        );
        const dmg = applyBraceDamageMitigation(rawDmg, target.braced, isDirect);
        const outX = target.position.x - nextPos.x;
        const outZ = target.position.z - nextPos.z;
        const outLen = Math.hypot(outX, outZ);
        const ox = outLen > 1e-4 ? outX / outLen : 0;
        const oz = outLen > 1e-4 ? outZ / outLen : 0;
        const puntDir = safeNormalizeVec3({
          x: hx * 0.75 + ox * 0.35,
          y: 0.55,
          z: hz * 0.75 + oz * 0.35,
        }) ?? { x: hx, y: 0.55, z: hz };
        const kbMag = Math.min(
          MAX_KB_SPEED,
          skill.knockback * kbBonusMult * getBraceKnockbackMultiplier(target.braced),
        );
        pendingHits.push({
          target,
          kbVel: {
            x: puntDir.x * kbMag,
            y: puntDir.y * kbMag,
            z: puntDir.z * kbMag,
          },
          damage: dmg,
          directHit: isDirect,
        });
        impacts.push({
          time: Number((0.4 + rolledDist / 20).toFixed(4)),
          position: { ...target.position },
          carveOp: null,
          damageRadius: 2.6,
          baseDamage: skill.baseDamage,
          knockback: skill.knockback,
        });
      }
    }

    if (rolledDist - lastImpactDist >= 3.5) {
      impacts.push({
        time: Number((0.4 + rolledDist / 20).toFixed(4)),
        position: { x: nextPos.x, y: nextPos.y + 0.5, z: nextPos.z },
        carveOp: null,
        damageRadius: 2.6,
        baseDamage: skill.baseDamage,
        knockback: skill.knockback,
      });
      lastImpactDist = rolledDist;
    }

    if (segDist >= 4.0) {
      carveOps.push({
        shape: "capsule",
        center: { x: segStart.x, y: segStart.y + 0.65, z: segStart.z },
        end: { x: nextPos.x, y: nextPos.y + 0.65, z: nextPos.z },
        radius: rollR,
      });
      segStart = { ...nextPos };
      segDist = 0;
      path.push({ ...nextPos });
    }

    curPos = nextPos;
  }

  if (segDist > 0.25 || carveOps.length === 0) {
    carveOps.push({
      shape: "capsule",
      center: { x: segStart.x, y: segStart.y + 0.65, z: segStart.z },
      end: { x: curPos.x, y: curPos.y + 0.65, z: curPos.z },
      radius: rollR,
    });
  }
  const endPt = path[path.length - 1];
  if (
    !endPt ||
    Math.hypot(endPt.x - curPos.x, endPt.y - curPos.y, endPt.z - curPos.z) > 0.1
  ) {
    path.push({ ...curPos });
  }
  const durationSec = Number((0.4 + rolledDist / 20).toFixed(4));
  impacts.push({
    time: durationSec,
    position: { x: curPos.x, y: curPos.y + 0.5, z: curPos.z },
    carveOp: carveOps[carveOps.length - 1] ?? null,
    damageRadius: 2.6,
    baseDamage: skill.baseDamage,
    knockback: skill.knockback,
  });

  const hits: CritterHitResult[] = [];
  for (const ph of pendingHits) {
    const targetStats = computeCritterStats(ph.target.species, ph.target.equipped);
    const resistedKb: Vec3 = {
      x: ph.kbVel.x * (1 - targetStats.knockbackResist),
      y: ph.kbVel.y * (1 - targetStats.knockbackResist),
      z: ph.kbVel.z * (1 - targetStats.knockbackResist),
    };
    const settled = settleCritterPosition(
      world,
      carveOps,
      ph.target.position,
      resistedKb,
      waterLevel,
      bridges,
      watchtowers,
    );
    hits.push(
      finalizeHitResult(ph.target, ph.damage, resistedKb, settled, {
        directHit: ph.directHit,
      }),
    );
  }

  for (const target of critters) {
    if (!target.alive || target.id === params.shooterId || hitSet.has(target.id)) {
      continue;
    }
    if (
      !world.isSolid(
        target.position.x,
        target.position.y - 0.35,
        target.position.z,
      ) ||
      isSolidAfterCarves(
        world,
        carveOps,
        target.position.x,
        target.position.y - 0.35,
        target.position.z,
      )
    ) {
      continue;
    }
    const settled = settleCritterPosition(
      world,
      carveOps,
      target.position,
      { x: 0, y: 0, z: 0 },
      waterLevel,
      bridges,
      watchtowers,
    );
    hits.push(
      finalizeHitResult(target, 0, { x: 0, y: 0, z: 0 }, settled, {
        isCushioned: Boolean(cushionedCritterIds?.has(target.id)),
      }),
    );
  }

  const casterSettled = settleCritterPosition(
    world,
    carveOps,
    curPos,
    residualVel,
    waterLevel,
  );

  return {
    skillId: params.skillId,
    path,
    durationSec,
    impacts,
    carveOps,
    hits,
    shotDistanceM: Number(rolledDist.toFixed(2)),
    casterDestination: casterSettled.position,
    casterDrowned: casterSettled.drowned,
    casterFallDrop: casterSettled.fallDrop,
  };
}

/** Resolved Vine Grapple target hit along an aim ray (either an Evo Pod pull or a terrain anchor). */
export interface GrapplePreviewHit {
  readonly target: Vec3;
  readonly isPod: boolean;
}

/**
 * Find the closest uncollected Evo Pod within `reach` along a Vine Grapple aim ray
 * (`proj > 0.5 && proj <= reach`, perpendicular distance `<= 1.6m`) that is not occluded by solid rock.
 */
export function findRayGrapplePod(
  world: SdfWorld,
  origin: Vec3,
  direction: Vec3,
  reach: number,
  evoPods: readonly EvoPodState[],
): EvoPodState | null {
  if (!isFiniteVec3(origin) || !Number.isFinite(reach) || reach <= 0) {
    return null;
  }
  const normDir = safeNormalizeVec3(direction);
  if (!normDir) {
    return null;
  }

  let bestPod: EvoPodState | null = null;
  let bestDist = Infinity;

  for (const pod of evoPods) {
    if (pod.collected) continue;
    const dx = pod.position.x - origin.x;
    const dy = pod.position.y - origin.y;
    const dz = pod.position.z - origin.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > reach) continue;

    const proj = dx * normDir.x + dy * normDir.y + dz * normDir.z;
    if (proj <= 0.5 || proj > reach) continue;

    const closestX = origin.x + normDir.x * proj;
    const closestY = origin.y + normDir.y * proj;
    const closestZ = origin.z + normDir.z * proj;
    const perpDist = Math.hypot(
      pod.position.x - closestX,
      pod.position.y - closestY,
      pod.position.z - closestZ,
    );
    if (perpDist > 1.6) continue;

    let occluded = false;
    const maxSample = proj - 0.6;
    for (let s = 0.8; s <= maxSample; s += 0.5) {
      const px = origin.x + normDir.x * s;
      const py = origin.y + normDir.y * s;
      const pz = origin.z + normDir.z * s;
      if (world.isSolid(px, py, pz)) {
        occluded = true;
        break;
      }
    }
    if (occluded) continue;

    if (dist < bestDist) {
      bestDist = dist;
      bestPod = pod;
    }
  }

  return bestPod;
}

/**
 * Pure shared Vine Grapple raycast resolver shared by MatchEngine and client preview.
 * Prioritizes unoccluded uncollected Evo Pods along the ray (`isPod: true`), otherwise resolves
 * cliff-climb or downward cliff-rappel (`normDir.y < -0.15`) terrain destinations (`isPod: false`).
 */
export function sampleGrappleTarget(
  world: SdfWorld,
  origin: Vec3,
  direction: Vec3,
  reach: number,
  waterLevel: number,
  evoPods?: readonly EvoPodState[],
): GrapplePreviewHit | null {
  if (!isFiniteVec3(origin) || !Number.isFinite(reach) || reach <= 0) {
    return null;
  }
  const normDir = safeNormalizeVec3(direction);
  if (!normDir) {
    return null;
  }

  if (evoPods && evoPods.length > 0) {
    const pod = findRayGrapplePod(world, origin, normDir, reach, evoPods);
    if (pod) {
      return { target: { ...pod.position }, isPod: true };
    }
  }

  let lastAirX = origin.x;
  let lastAirY = origin.y;
  let lastAirZ = origin.z;
  for (let d = 1.0; d <= reach; d += 0.5) {
    const px = origin.x + normDir.x * d;
    const py = origin.y + normDir.y * d;
    const pz = origin.z + normDir.z * d;
    if (world.isSolid(px, py, pz)) {
      const surfY = world.getSurfaceY(px, pz);
      let destination: Vec3;
      if (normDir.y < -0.15) {
        let rappelY: number | null = null;
        const startScan = lastAirY + 0.35;
        const minScan = Math.max(waterLevel + 0.2, lastAirY - 6.5);
        for (let sy = startScan; sy >= minScan; sy -= 0.25) {
          if (
            !world.isSolid(lastAirX, sy + 0.25, lastAirZ) &&
            world.isSolid(lastAirX, sy - 0.1, lastAirZ)
          ) {
            rappelY = sy + 0.1;
            break;
          }
        }
        if (rappelY !== null) {
          destination = { x: lastAirX, y: rappelY, z: lastAirZ };
        } else if (surfY !== null && surfY <= py + 1.5) {
          destination = { x: px, y: surfY + 0.1, z: pz };
        } else {
          destination = {
            x: lastAirX,
            y: Math.max(waterLevel + 0.3, lastAirY),
            z: lastAirZ,
          };
        }
      } else if (surfY !== null && surfY <= py + 3.4) {
        destination = { x: px, y: surfY + 0.1, z: pz };
      } else {
        destination = { x: lastAirX, y: lastAirY + 0.15, z: lastAirZ };
      }
      return { target: destination, isPod: false };
    }
    lastAirX = px;
    lastAirY = py;
    lastAirZ = pz;
  }

  return null;
}
