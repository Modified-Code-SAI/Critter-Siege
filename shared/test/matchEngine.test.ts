import { describe, expect, it } from "vitest";
import {
  DEFAULT_ROUND_DURATION_SEC,
  DIRECT_HIT_RADIUS_M,
  GADGET_CATALOG,
  GALE_SCATTER_CONE_MIN_DOT,
  GALE_SCATTER_REACH,
  GRAVITY,
  MatchEngine,
  OPENING_GUARD_DAMAGE_MULT,
  OPENING_GUARD_KNOCKBACK_MULT,
  PERFECT_LAUNCH_DAMAGE_MULT,
  SCATTER_BOMB_SPLIT_BASE_SEC,
  SCATTER_BOMB_SPLIT_STAGGER_SEC,
  SDF_DIMS,
  SdfWorld,
  computeBotAimDispersion,
  computeFallDamage,
  planBotTurn,
  sampleAimArc,
  sampleGrappleTarget,
  simulateShot,
  solveBallisticAim,
  type CritterState,
  type EvoPodState,
  type MatchConfig,
  type OverdriveGadgetId,
  type ShotParams,
  type StandardGadgetId,
} from "@critter/shared";

const WORLD_CENTER_X = SDF_DIMS.nx * SDF_DIMS.voxelSize * 0.5;
const WORLD_CENTER_Z = SDF_DIMS.nz * SDF_DIMS.voxelSize * 0.5;

function makeGadgetCharges(
  overrides?: Partial<
    Record<StandardGadgetId | OverdriveGadgetId, number | null>
  >,
): Record<StandardGadgetId | OverdriveGadgetId, number | null> {
  return {
    gale_mortar: null,
    quake_club: null,
    vine_grapple: 6,
    spore_burst: 2,
    burrow_bore: 2,
    seeker_firefly: 1,
    gravity_mine: 0,
    prism_wall: 0,
    shock_magnet: 0,
    mend_brew: 0,
    napalm_bomb: 0,
    thunder_barrage: 0,
    meteor_swarm: 0,
    singularity_rift: 0,
    acorn_nuke: 0,
    ...overrides,
  };
}

function makeBaseConfig(overrides?: Partial<MatchConfig>): MatchConfig {
  return {
    roomCode: "TEST",
    mode: "ffa",
    theme: "emerald_spire",
    seed: 1234,
    maxRounds: 3,
    roundDurationSec: 300,
    players: [
      {
        id: "p1",
        name: "Milo",
        species: "mole",
        team: 0,
        isBot: false,
        color: "#e67e22",
      },
      {
        id: "p2",
        name: "Remy",
        species: "norway_rat",
        team: 1,
        isBot: false,
        color: "#3498db",
      },
    ],
    ...overrides,
  };
}

function makeDummyCritter(overrides: Partial<CritterState> & { id: string }): CritterState {
  const defaultCharges = makeGadgetCharges();
  return {
    name: overrides.id,
    species: "mole",
    isBot: false,
    team: null,
    seatIndex: 0,
    connected: true,
    position: { x: 14, y: 12.0, z: 14 },
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    hp: 240,
    maxHp: 240,
    moveStamina: 100,
    maxMoveDistance: 14,
    alive: true,
    evoCharge: 0,
    pendingEvoDraft: false,
    equipped: {},
    apex: null,
    coins: 45,
    loadout: ["gale_mortar", "quake_club", "vine_grapple"],
    gadgetCharges: defaultCharges,
    roundShieldRemaining: 0,
    kills: 0,
    damageDealt: 0,
    podsCollected: 0,
    score: 0,
    droneNudgeUsedThisTurn: false,
    retreatBurrowUsedThisTurn: false,
    skyBomberDropUsedThisTurn: false,
    grappleUsedThisTurn: false,
    colorIndex: 0,
    color: "#e67e22",
    ...overrides,
  };
}

function findWalkablePath(
  engine: MatchEngine,
  start: { x: number; y: number; z: number },
  target: { x: number; y: number; z: number },
  waterLevel: number,
  hazards: ReadonlyArray<{ type: string; active: boolean; position: { x: number; y: number; z: number } }>,
): Array<{ x: number; y: number; z: number }> | null {
  const cell = engine.world.mapScale === "grand" ? 3.0 : 1.5;
  const cols = Math.ceil(engine.world.worldWidth / cell);
  const rows = Math.ceil(engine.world.worldDepth / cell);
  const toGrid = (v: number, max: number): number =>
    Math.max(1, Math.min(max - 2, Math.round(v / cell)));
  const sx = toGrid(start.x, cols);
  const sz = toGrid(start.z, rows);
  const tx = toGrid(target.x, cols);
  const tz = toGrid(target.z, rows);
  if (sx === tx && sz === tz) {
    return [target];
  }

  const surfCache = new Float32Array(cols * rows).fill(Number.NaN);
  const getSurf = (gx: number, gz: number): number => {
    const idx = gx + gz * cols;
    const cached = surfCache[idx];
    if (cached !== undefined && !Number.isNaN(cached)) {
      return cached;
    }
    const y = engine.world.getSurfaceY(gx * cell, gz * cell);
    const val = y !== null && y > waterLevel + 0.35 ? y : -999;
    surfCache[idx] = val;
    return val;
  };

  const avoidMines = hazards.filter(
    (h) =>
      h.active &&
      h.type === "spark_mine" &&
      Math.hypot(h.position.x - target.x, h.position.z - target.z) > 2.8,
  );
  const nearMine = (wx: number, wy: number, wz: number): boolean =>
    avoidMines.some(
      (h) =>
        Math.hypot(wx - h.position.x, wy - h.position.y, wz - h.position.z) <= 2.6,
    );

  const visited = new Uint8Array(cols * rows);
  const parent = new Int32Array(cols * rows).fill(-1);
  const queueX: number[] = [sx];
  const queueZ: number[] = [sz];
  const startIdx = sx + sz * cols;
  visited[startIdx] = 1;
  const startGround = engine.world.getSurfaceY(sx * cell, sz * cell);
  surfCache[startIdx] =
    startGround !== null && startGround > waterLevel + 0.35
      ? startGround
      : start.y;

  const dirs: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ];

  let foundIdx = -1;
  let head = 0;
  while (head < queueX.length && head < 2400) {
    const cx = queueX[head];
    const cz = queueZ[head];
    head += 1;
    if (cx === undefined || cz === undefined) break;
    const cIdx = cx + cz * cols;
    if (cx === tx && cz === tz) {
      foundIdx = cIdx;
      break;
    }
    const cy = getSurf(cx, cz);
    for (const [dx, dz] of dirs) {
      const nx = cx + dx;
      const nz = cz + dz;
      if (nx <= 0 || nx >= cols - 1 || nz <= 0 || nz >= rows - 1) continue;
      const nIdx = nx + nz * cols;
      if (visited[nIdx]) continue;
      const ny = getSurf(nx, nz);
      if (ny < -100) continue;
      // Avoid sheer > 5.0m drops (which cause fall damage) and incidental spark mines
      if (cy - ny > 5.0 || ny - cy > 5.0) continue;
      if (nearMine(nx * cell, ny, nz * cell)) continue;
      visited[nIdx] = 1;
      parent[nIdx] = cIdx;
      queueX.push(nx);
      queueZ.push(nz);
    }
  }

  if (foundIdx === -1) {
    return null;
  }

  const waypoints: Array<{ x: number; y: number; z: number }> = [];
  let cur = foundIdx;
  while (cur !== -1 && cur !== startIdx) {
    const gx = cur % cols;
    const gz = Math.floor(cur / cols);
    const wy = getSurf(gx, gz);
    waypoints.push({ x: gx * cell, y: wy + 0.05, z: gz * cell });
    cur = parent[cur] ?? -1;
  }
  waypoints.reverse();
  if (waypoints.length > 0) {
    waypoints[waypoints.length - 1] = target;
  } else {
    waypoints.push(target);
  }
  return waypoints;
}

function walkInCurrentTurn(
  engine: MatchEngine,
  playerId: string,
  target: { x: number; y: number; z: number },
  stopWhen?: (events: ReturnType<MatchEngine["applyMove"]>) => boolean,
): { events: ReturnType<MatchEngine["applyMove"]>; stopped: boolean } {
  const events: ReturnType<MatchEngine["applyMove"]> = [];
  const initSnap = engine.getSnapshot();
  const initMe = initSnap.critters.find((c) => c.id === playerId);
  const path =
    initMe && initMe.alive
      ? findWalkablePath(
          engine,
          initMe.position,
          target,
          initSnap.waterLevel,
          initSnap.hazards ?? [],
        )
      : null;
  let wpIdx = 0;

  for (let sub = 0; sub < 80; sub++) {
    const curSnap = engine.getSnapshot();
    if (curSnap.phase !== "ACTIVE" || curSnap.activePlayerId !== playerId) {
      break;
    }
    const me = curSnap.critters.find((c) => c.id === playerId);
    if (!me || !me.alive || me.moveStamina <= 0) break;

    if (path) {
      while (wpIdx < path.length - 1) {
        const wp = path[wpIdx];
        if (
          !wp ||
          Math.hypot(wp.x - me.position.x, wp.z - me.position.z) > 0.4
        ) {
          break;
        }
        wpIdx += 1;
      }
    }
    const goal = path ? (path[wpIdx] ?? target) : target;

    const dx = goal.x - me.position.x;
    const dz = goal.z - me.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= 0.15) {
      if (goal === target) {
        const evs = engine.applyMove(playerId, target, 0, 0);
        events.push(...evs);
        if (stopWhen && stopWhen(evs)) {
          return { events, stopped: true };
        }
        break;
      }
      wpIdx += 1;
      continue;
    }

    let stepLen = Math.min(dist, 0.75);
    let nx = dist <= stepLen ? goal.x : me.position.x + (dx / dist) * stepLen;
    let nz = dist <= stepLen ? goal.z : me.position.z + (dz / dist) * stepLen;
    let ny = goal.y;
    if (dist > stepLen || goal !== target) {
      let surfY = engine.world.getSurfaceY(nx, nz);
      if (surfY !== null && me.position.y - surfY > 4.5) {
        stepLen = Math.min(dist, 0.2);
        nx = me.position.x + (dx / dist) * stepLen;
        nz = me.position.z + (dz / dist) * stepLen;
        surfY = engine.world.getSurfaceY(nx, nz);
      }
      if (surfY !== null && surfY > curSnap.waterLevel + 0.35) {
        ny = surfY + 0.05;
      } else {
        ny = Math.max(curSnap.waterLevel + 1.0, me.position.y);
      }
    }

    if (ny > me.position.y + 0.8) {
      const hopEvs = engine.applyMove(
        playerId,
        { x: me.position.x, y: ny + 0.15, z: me.position.z },
        0,
        0,
      );
      events.push(...hopEvs);
      if (stopWhen && stopWhen(hopEvs)) {
        return { events, stopped: true };
      }
    }

    const evs = engine.applyMove(playerId, { x: nx, y: ny, z: nz }, 0, 0);
    events.push(...evs);
    if (stopWhen && stopWhen(evs)) {
      return { events, stopped: true };
    }

    const afterStep = engine
      .getSnapshot()
      .critters.find((c) => c.id === playerId);
    if (
      !afterStep ||
      !afterStep.alive ||
      Math.hypot(
        afterStep.position.x - me.position.x,
        afterStep.position.z - me.position.z,
      ) < 0.05
    ) {
      const midSurf = engine.world.getSurfaceY(
        (me.position.x + nx) * 0.5,
        (me.position.z + nz) * 0.5,
      );
      const clearY = Math.max(
        me.position.y + 1.5,
        (midSurf ?? me.position.y) + 0.35,
      );
      engine.applyMove(
        playerId,
        { x: me.position.x, y: clearY, z: me.position.z },
        0,
        0,
      );
      const retryEvs = engine.applyMove(
        playerId,
        { x: nx, y: Math.max(ny, clearY), z: nz },
        0,
        0,
      );
      events.push(...retryEvs);
      if (stopWhen && stopWhen(retryEvs)) {
        return { events, stopped: true };
      }
      if (goal === target && dist <= stepLen) {
        const dropEvs = engine.applyMove(playerId, target, 0, 0);
        events.push(...dropEvs);
        if (stopWhen && stopWhen(dropEvs)) {
          return { events, stopped: true };
        }
        break;
      }
    }
  }
  return { events, stopped: false };
}

function advanceAndWalkTo(
  engine: MatchEngine,
  playerId: string,
  target: { x: number; y: number; z: number },
  maxTicks = 30,
  stopWhen?: (events: ReturnType<MatchEngine["applyMove"]>) => boolean,
): ReturnType<MatchEngine["applyMove"]> {
  const collected: ReturnType<MatchEngine["applyMove"]> = [];
  for (let i = 0; i < maxTicks; i++) {
    const snap = engine.getSnapshot();
    const tickSec = snap.mapScale === "grand" ? 43 : 36;
    if (snap.phase === "MATCH_OVER" || snap.phase === "ROUND_DRAFT") {
      break;
    }
    if (snap.phase === "DRAFT_IF_READY") {
      for (const d of snap.pendingDrafts) {
        const opt = d.options[0];
        if (opt) engine.applyMutationPick(d.playerId, opt);
      }
      continue;
    }
    if (snap.activePlayerId !== playerId || snap.phase !== "ACTIVE") {
      engine.tick(tickSec);
      continue;
    }

    const res = walkInCurrentTurn(engine, playerId, target, stopWhen);
    collected.push(...res.events);
    if (res.stopped) {
      break;
    }
    const after = engine.getSnapshot().critters.find((c) => c.id === playerId);
    if (!after || !after.alive) break;
    if (Math.hypot(target.x - after.position.x, target.z - after.position.z) <= 0.15) {
      break;
    }
    engine.tick(tickSec);
  }
  return collected;
}

describe("Ballistics & gadget simulation (physics.ts)", () => {
  it("curves gale_mortar with wind, supports extended optic_visor arc, and guards zero direction", () => {
    expect(GRAVITY).toBe(18.0);
    const world = new SdfWorld(42, "emerald_spire");
    const spawns = world.findSpawnPoints(2);
    const s0 = spawns[0];
    expect(s0).toBeDefined();
    if (!s0) return;

    const origin = { x: s0.x, y: s0.y + 0.8, z: s0.z };
    // Aim inward toward island center at a high arc so neither preview clips early
    const toCenterX = WORLD_CENTER_X - s0.x;
    const toCenterZ = WORLD_CENTER_Z - s0.z;
    const hLen = Math.hypot(toCenterX, toCenterZ) || 1;
    const direction = {
      x: (toCenterX / hLen) * 0.6,
      y: 0.8,
      z: (toCenterZ / hLen) * 0.6,
    };

    const calmArc = sampleAimArc(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.7 },
      { x: 0, y: 0, z: 0 },
      false,
    );
    const windyArc = sampleAimArc(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.7 },
      { x: 0, y: 0, z: 5.0 },
      true,
    );

    expect(calmArc.length).toBeGreaterThan(2);
    expect(calmArc.length).toBeLessThanOrEqual(44);
    expect(windyArc.length).toBeGreaterThan(calmArc.length);
    expect(windyArc.length).toBeLessThanOrEqual(56);

    expect(calmArc[0]).toEqual(origin);
    expect(windyArc[0]).toEqual(origin);

    const calmEnd = calmArc[calmArc.length - 1];
    const windyEnd = windyArc[windyArc.length - 1];
    expect(calmEnd).toBeDefined();
    expect(windyEnd).toBeDefined();
    if (calmEnd && windyEnd) {
      expect(windyEnd.z).toBeGreaterThan(calmEnd.z + 0.5);
      expect(
        world.isSolid(calmEnd.x, calmEnd.y, calmEnd.z) || calmEnd.y <= 1.5,
      ).toBe(true);
      expect(
        world.isSolid(windyEnd.x, windyEnd.y, windyEnd.z) || windyEnd.y <= 1.5,
      ).toBe(true);
    }

    // Zero-length direction guard
    const zeroSim = simulateShot(
      world,
      [],
      {
        shooterId: "p1",
        gadgetId: "gale_mortar",
        origin,
        direction: { x: 0, y: 0, z: 0 },
        power: 0.6,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    expect(zeroSim.impacts).toHaveLength(0);
    expect(zeroSim.carveOps).toHaveLength(0);
    expect(zeroSim.hits).toHaveLength(0);
  });

  it("simulates burrow_bore 0.6s capsule tunnel widened by mole passive", () => {
    const world = new SdfWorld(99, "emerald_spire");
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (!sp) return;

    const origin = { x: sp.x, y: sp.y + 1.0, z: sp.z };
    const direction = { x: 0, y: -1, z: 0 };

    const ratShot = simulateShot(
      world,
      [],
      {
        shooterId: "rat",
        gadgetId: "burrow_bore",
        origin,
        direction,
        power: 0.6,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );

    const moleShot = simulateShot(
      world,
      [],
      {
        shooterId: "mole",
        gadgetId: "burrow_bore",
        origin,
        direction,
        power: 0.6,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );

    const ratCapsule = ratShot.carveOps.find((op) => op.shape === "capsule");
    const moleCapsule = moleShot.carveOps.find((op) => op.shape === "capsule");
    expect(ratCapsule).toBeDefined();
    expect(moleCapsule).toBeDefined();
    expect(moleCapsule?.end).toBeDefined();
    if (ratCapsule && moleCapsule && moleCapsule.end) {
      expect(moleCapsule.radius).toBeGreaterThan(ratCapsule.radius);
      const tunnelLen = Math.hypot(
        moleCapsule.end.x - moleCapsule.center.x,
        moleCapsule.end.y - moleCapsule.center.y,
        moleCapsule.end.z - moleCapsule.center.z,
      );
      expect(tunnelLen).toBeGreaterThan(2.0);
    }
    expect(moleShot.durationSec).toBeGreaterThanOrEqual(0.6);
  });

  it("simulates spore_burst (Scatter Bomb) spawning 5 deterministic staggered fragmentation bomblets", () => {
    expect(SCATTER_BOMB_SPLIT_BASE_SEC).toBe(0.48);
    expect(SCATTER_BOMB_SPLIT_STAGGER_SEC).toBe(0.035);

    const world = new SdfWorld(77, "emerald_spire");
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (!sp) return;

    const params: ShotParams = {
      shooterId: "p1",
      gadgetId: "spore_burst",
      origin: { x: sp.x, y: sp.y + 1.2, z: sp.z },
      direction: { x: 0.3, y: -0.95, z: 0 },
      power: 0.5,
      species: "norway_rat",
      equipped: {},
      apex: null,
    };

    const runA = simulateShot(world, [], params, { x: 1.5, y: 0, z: 0 }, 1.5);
    const runB = simulateShot(world, [], params, { x: 1.5, y: 0, z: 0 }, 1.5);

    const subSpores = runA.impacts.filter((imp) => imp.isSubSpore === true);
    expect(subSpores).toHaveLength(5);
    expect(runA.impacts).toEqual(runB.impacts);

    // Consecutive bomblet impacts are staggered by SCATTER_BOMB_SPLIT_STAGGER_SEC (0.035s)
    // and durationSec matches the final bomblet's detonation time
    const firstTime = subSpores[0]?.time ?? 0;
    const lastTime = subSpores[subSpores.length - 1]?.time ?? 0;
    expect(firstTime).toBeGreaterThan(SCATTER_BOMB_SPLIT_BASE_SEC);
    for (let i = 0; i < subSpores.length; i++) {
      const expected = Number(
        (firstTime + i * SCATTER_BOMB_SPLIT_STAGGER_SEC).toFixed(4),
      );
      expect(subSpores[i]?.time).toBeCloseTo(expected, 4);
    }
    expect(runA.durationSec).toBe(lastTime);

    // Direct critter-hit comparison confirms exact splitTime + SCATTER_BOMB_SPLIT_BASE_SEC offset
    const target = makeDummyCritter({
      id: "target",
      position: { x: sp.x, y: sp.y, z: sp.z },
    });
    const directOrigin = { x: sp.x, y: sp.y + 2.2, z: sp.z };
    const directDir = { x: 0, y: -1, z: 0 };
    const mortarRef = simulateShot(
      world,
      [target],
      {
        shooterId: "p1",
        gadgetId: "gale_mortar",
        origin: directOrigin,
        direction: directDir,
        power: 0.5,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const scatterDirect = simulateShot(
      world,
      [target],
      {
        shooterId: "p1",
        gadgetId: "spore_burst",
        origin: directOrigin,
        direction: directDir,
        power: 0.5,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const splitTime = mortarRef.durationSec;
    const directBomblets = scatterDirect.impacts.filter(
      (imp) => imp.isSubSpore === true,
    );
    expect(directBomblets).toHaveLength(5);
    for (let i = 0; i < directBomblets.length; i++) {
      expect(directBomblets[i]?.time).toBe(
        Number(
          (
            splitTime +
            SCATTER_BOMB_SPLIT_BASE_SEC +
            i * SCATTER_BOMB_SPLIT_STAGGER_SEC
          ).toFixed(4),
        ),
      );
    }
    expect(scatterDirect.durationSec).toBe(directBomblets[4]?.time);
  });

  it("simulates quake_club massive knockback and bramble_shell melee thorns back to attacker", () => {
    const world = new SdfWorld(55, "emerald_spire");
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (!sp) return;

    const attacker = makeDummyCritter({
      id: "attacker",
      species: "norway_rat",
      position: { x: sp.x, y: sp.y, z: sp.z },
      hp: 100,
    });
    const defender = makeDummyCritter({
      id: "defender",
      species: "hedgehog",
      position: { x: sp.x + 1.6, y: sp.y, z: sp.z },
      hp: 105,
      maxHp: 105,
      equipped: { back: "bramble_shell" },
    });

    const result = simulateShot(
      world,
      [attacker, defender],
      {
        shooterId: "attacker",
        gadgetId: "quake_club",
        origin: { x: attacker.position.x, y: attacker.position.y + 0.5, z: attacker.position.z },
        direction: { x: 1, y: 0, z: 0 },
        power: 1.0,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );

    const defenderHit = result.hits.find((h) => h.critterId === "defender");
    const attackerThorns = result.hits.find((h) => h.critterId === "attacker");

    expect(defenderHit).toBeDefined();
    expect(attackerThorns).toBeDefined();
    if (defenderHit && attackerThorns) {
      expect(defenderHit.damage).toBeGreaterThan(0);
      const kbMag = Math.hypot(
        defenderHit.knockbackVelocity.x,
        defenderHit.knockbackVelocity.y,
        defenderHit.knockbackVelocity.z,
      );
      expect(kbMag).toBeGreaterThan(10);
      // Hedgehog (18) + Bramble Shell (15) = 33 melee thorns reflected!
      expect(attackerThorns.damage).toBe(33);
      expect(attackerThorns.newHp).toBe(67);
    }
    expect(result.carveOps[0]?.radius).toBeCloseTo(
      GADGET_CATALOG.quake_club.carveRadius,
      2,
    );
  });

  it("supports aegis_crest 1-hit shield absorption and gravity_mine inward pull", () => {
    const world = new SdfWorld(88, "emerald_spire");
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (!sp) return;

    const target = makeDummyCritter({
      id: "shielded",
      species: "badger",
      position: { x: sp.x, y: sp.y, z: sp.z },
      hp: 140,
      maxHp: 140,
      equipped: { crest: "aegis_crest" },
      roundShieldRemaining: 1,
    });

    const inwardSign = sp.x < WORLD_CENTER_X ? 1 : -1;
    const res = simulateShot(
      world,
      [target],
      {
        shooterId: "other",
        gadgetId: "gravity_mine",
        origin: { x: sp.x + inwardSign * 1.4, y: sp.y + 1.2, z: sp.z },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.4,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );

    expect(res.impacts[0]?.isPull).toBe(true);
    const hit = res.hits.find((h) => h.critterId === "shielded");
    expect(hit).toBeDefined();
    if (hit) {
      expect(hit.shieldAbsorbed).toBe(true);
      expect(hit.damage).toBe(0);
      expect(hit.newHp).toBe(140);
      // Pulled inward toward mine origin along inwardSign
      expect(hit.knockbackVelocity.x * inwardSign).toBeGreaterThan(0);
    }
  });
});

describe("Authoritative MatchEngine turn state machine & review edge cases", () => {
  it("keeps ACTIVE phase on 18m vine_grapple utility and transitions ACTIVE (35s) -> RESOLVING -> RETREAT (6s) on gale_mortar", () => {
    const engine = new MatchEngine(makeBaseConfig());
    const init = engine.getSnapshot();
    expect(init.mapScale).toBe("duel");
    expect(init.phase).toBe("ACTIVE");
    expect(init.activePlayerId).toBe("p1");
    expect(init.phaseTimeRemainingSec).toBe(35);

    const p1 = init.critters.find((c) => c.id === "p1");
    expect(p1).toBeDefined();
    if (!p1) return;

    // Vine Grapple has 18m reach and does NOT end ACTIVE phase
    const toCenterX = WORLD_CENTER_X - p1.position.x;
    const toCenterZ = WORLD_CENTER_Z - p1.position.z;
    const hLen = Math.hypot(toCenterX, toCenterZ) || 1;
    const gx = p1.position.x + (toCenterX / hLen) * 16.0;
    const gz = p1.position.z + (toCenterZ / hLen) * 16.0;
    const gy = engine.world.getSurfaceY(gx, gz) ?? p1.position.y + 1.0;
    const grappleTarget = { x: gx, y: gy, z: gz };
    engine.applyUtility("p1", {
      gadgetId: "vine_grapple",
      direction: {
        x: gx - p1.position.x,
        y: gy - p1.position.y,
        z: gz - p1.position.z,
      },
      target: grappleTarget,
    });
    const afterGrapple = engine.getSnapshot();
    expect(afterGrapple.phase).toBe("ACTIVE");
    expect(afterGrapple.activePlayerId).toBe("p1");
    const movedP1 = afterGrapple.critters.find((c) => c.id === "p1");
    expect(movedP1?.gadgetCharges.vine_grapple).toBe(5);
    expect(movedP1?.grappleUsedThisTurn).toBe(true);
    expect(movedP1?.moveStamina).toBe(100);
    if (movedP1) {
      const movedDist = Math.hypot(
        movedP1.position.x - p1.position.x,
        movedP1.position.y - p1.position.y,
        movedP1.position.z - p1.position.z,
      );
      expect(movedDist).toBeGreaterThan(15.0);
    }

    // Firing Gale Mortar transitions ACTIVE -> RESOLVING
    const fireEvents = engine.applyFire("p1", {
      gadgetId: "gale_mortar",
      direction: { x: 0.7, y: 0.7, z: 0 },
      power: 0.5,
    });
    expect(fireEvents.some((e) => e.type === "SHOT_RESOLVED")).toBe(true);
    const resolving = engine.getSnapshot();
    expect(resolving.phase).toBe("RESOLVING");
    expect(resolving.phaseTimeRemainingSec).toBeGreaterThan(1.2);

    // Completing RESOLVING transitions to RETREAT (6s) when shooter is alive
    engine.completeResolving();
    const retreat = engine.getSnapshot();
    expect(retreat.phase).toBe("RETREAT");
    expect(retreat.phaseTimeRemainingSec).toBe(6);
    expect(retreat.activePlayerId).toBe("p1");
    expect(retreat.critters.find((c) => c.id === "p1")?.moveStamina).toBe(40);

    // Retreat timer expiring transitions to next player's ACTIVE turn
    engine.tick(6.1);
    const nextTurn = engine.getSnapshot();
    expect(nextTurn.phase).toBe("ACTIVE");
    expect(nextTurn.activePlayerId).toBe("p2");
    expect(nextTurn.critters.find((c) => c.id === "p2")?.moveStamina).toBe(100);
  });

  it("Review Focus #2 (Self-KO): firing straight down to KO self skips RETREAT and awards 0 KO points", () => {
    const engine = new MatchEngine(
      makeBaseConfig({
        roundDurationSec: 3600,
        players: [
          { id: "p1", name: "Milo", species: "mole", team: 0, isBot: false, color: "#e67e22" },
          { id: "p2", name: "Remy", species: "norway_rat", team: 1, isBot: false, color: "#3498db" },
          { id: "p3", name: "Bram", species: "badger", team: 0, isBot: false, color: "#2ecc71" },
        ],
      }),
    );

    expect(engine.getSnapshot().mapScale).toBe("grand");
    expect(engine.getSnapshot().phaseTimeRemainingSec).toBe(42);

    // Chip p1 down via vertical drops & self-blasts straight down at own feet until self-KO
    let selfKoResolved = false;
    for (let attempt = 0; attempt < 36; attempt++) {
      const snap = engine.getSnapshot();
      if (snap.activePlayerId !== "p1") {
        // Advance other players' turns by timing out ACTIVE (42s on grand)
        engine.tick(43);
        continue;
      }

      const p1Curr = snap.critters.find((c) => c.id === "p1");
      if (p1Curr && p1Curr.hp > 60) {
        // Chip down with purely vertical fall drops (0 moveStamina spent) so self-blast KOs cleanly
        const base = { ...p1Curr.position };
        for (let drop = 0; drop < 8; drop++) {
          const cur = engine.getSnapshot().critters.find((c) => c.id === "p1");
          if (!cur || !cur.alive || cur.hp <= 25) break;
          engine.applyMove("p1", { x: base.x, y: base.y + 15.0, z: base.z }, 0, 0);
          engine.applyMove("p1", base, 0, 0);
        }
      }

      engine.applyFire("p1", {
        gadgetId: "gale_mortar",
        direction: { x: 0, y: -1, z: 0 },
        power: 0.3,
      });

      const afterFire = engine.getSnapshot();
      const p1AfterFire = afterFire.critters.find((c) => c.id === "p1");
      const events = engine.completeResolving();
      const afterResolve = engine.getSnapshot();

      if (p1AfterFire && !p1AfterFire.alive) {
        selfKoResolved = true;
        // Must skip RETREAT completely!
        expect(afterResolve.phase).not.toBe("RETREAT");
        expect(events.some((e) => e.type === "PHASE_CHANGED" && e.phase === "RETREAT")).toBe(false);
        expect(afterResolve.phase).toBe("ACTIVE");
        expect(afterResolve.activePlayerId).toBe("p2");
        // Self-KO awards 0 KO points
        expect(afterResolve.scores.p1).toBe(0);
        expect(afterResolve.critters.find((c) => c.id === "p1")?.kills).toBe(0);
        break;
      } else {
        // Survived earlier chip blast -> finish 6s retreat to continue loop
        expect(afterResolve.phase).toBe("RETREAT");
        engine.tick(6.1);
      }
    }

    expect(selfKoResolved).toBe(true);
  });

  it("Review Focus #3 (2v2 Alternating Turns): strictly alternates A1 -> B1 -> A1 -> B2 -> A1 after A2 KO and awards 0 friendly-fire KO pts", () => {
    const engine = new MatchEngine({
      roomCode: "DUO2",
      mode: "2v2",
      theme: "emerald_spire",
      seed: 303,
      maxRounds: 3,
      roundDurationSec: 3600,
      players: [
        { id: "A1", name: "A1", species: "mole", team: 0, isBot: false, color: "#e74c3c" },
        { id: "A2", name: "A2", species: "norway_rat", team: 0, isBot: false, color: "#c0392b" },
        { id: "B1", name: "B1", species: "badger", team: 1, isBot: false, color: "#3498db" },
        { id: "B2", name: "B2", species: "glider_squirrel", team: 1, isBot: false, color: "#2980b9" },
      ],
    });

    expect(engine.getSnapshot().mapScale).toBe("grand");
    expect(engine.getSnapshot().activePlayerId).toBe("A1");

    const a2Pos = engine.getSnapshot().critters.find((c) => c.id === "A2")?.position;
    expect(a2Pos).toBeDefined();
    if (!a2Pos) return;

    // Advance A1 toward A2 across turns (respecting stamina & 1/turn grapple) and KO A2 via friendly fire
    let a2Ko = false;
    for (let guard = 0; guard < 28 && !a2Ko; guard++) {
      const snap = engine.getSnapshot();
      const active = snap.activePlayerId;
      if (active === "A2") {
        // Chip A2 down cleanly via vertical drops so A1's Quake Club finishes A2 on arrival
        const a2Curr = snap.critters.find((c) => c.id === "A2");
        if (a2Curr && a2Curr.hp > 20) {
          const base = { ...a2Curr.position };
          for (let d = 0; d < 9; d++) {
            const cur = engine.getSnapshot().critters.find((c) => c.id === "A2");
            if (!cur || !cur.alive || cur.hp <= 15) break;
            engine.applyMove("A2", { x: base.x, y: base.y + 15.0, z: base.z }, 0, 0);
            engine.applyMove("A2", base, 0, 0);
          }
          engine.tick(43);
          continue;
        }
      }
      if (active === "A1") {
        const a1Curr = snap.critters.find((c) => c.id === "A1");
        const a2Curr = snap.critters.find((c) => c.id === "A2");
        if (a1Curr && a2Curr && a2Curr.alive) {
          const inwardSign = a2Curr.position.x < engine.world.centerX ? 1 : -1;
          const safeX = a2Curr.position.x - inwardSign * 1.5;
          const safeY = engine.world.getSurfaceY(safeX, a2Curr.position.z) ?? a2Curr.position.y;
          const goal = { x: safeX, y: safeY, z: a2Curr.position.z };
          // Grapple toward teammate (free!) then walk remaining stamina distance
          const dx = goal.x - a1Curr.position.x;
          const dz = goal.z - a1Curr.position.z;
          if (Math.hypot(dx, dz) > 20) {
            engine.applyUtility("A1", {
              gadgetId: "vine_grapple",
              direction: { x: dx, y: 0.1, z: dz },
              target: goal,
            });
          }
          walkInCurrentTurn(engine, "A1", goal);

          const a1AfterMove = engine.getSnapshot().critters.find((c) => c.id === "A1");
          if (
            a1AfterMove &&
            Math.hypot(
              a1AfterMove.position.x - a2Curr.position.x,
              a1AfterMove.position.z - a2Curr.position.z,
            ) <= 2.4 &&
            a2Curr.hp <= 24
          ) {
            engine.applyFire("A1", {
              gadgetId: "quake_club",
              direction: { x: inwardSign, y: 0.1, z: 0 },
              power: 1.0,
            });
            engine.completeResolving();
            if (engine.getSnapshot().phase === "RETREAT") {
              engine.tick(6.1);
            }
            const post = engine.getSnapshot();
            if (!post.critters.find((c) => c.id === "A2")?.alive) {
              a2Ko = true;
            }
            continue;
          }
        }
      }
      engine.tick(43);
    }

    const afterCheck = engine.getSnapshot();
    expect(a2Ko).toBe(true);
    // Friendly fire KO on teammate A2 must award 0 KO points to A1 and Team A!
    expect(afterCheck.scores.A1).toBe(0);
    expect(afterCheck.teamScores.A).toBe(0);
    expect(afterCheck.critters.find((c) => c.id === "A1")?.kills).toBe(0);

    // Advance until A1 is active so we can observe the exact sequence A1 -> B1 -> A1 -> B2 -> A1
    for (let i = 0; i < 4 && engine.getSnapshot().activePlayerId !== "A1"; i++) {
      engine.tick(43);
    }
    expect(engine.getSnapshot().activePlayerId).toBe("A1");

    const observed: Array<string | null> = [];
    for (let step = 0; step < 5; step++) {
      observed.push(engine.getSnapshot().activePlayerId);
      engine.tick(43);
    }

    // Must strictly alternate Team A (A1) and Team B (B1 / B2 cycling)
    expect(observed[0]).toBe("A1");
    expect(observed[2]).toBe("A1");
    expect(observed[4]).toBe("A1");
    expect(new Set([observed[1], observed[3]])).toEqual(new Set(["B1", "B2"]));
  });

  it("Review Focus #4 (Deferred Evo Pod Draft & Full 4 Hardpoints): uninterrupted ACTIVE timer, DRAFT_IF_READY after RETREAT, swap cards when full + Apex recalc", () => {
    const engine = new MatchEngine(
      makeBaseConfig({
        roundDurationSec: 3600,
        players: [
          {
            id: "p1",
            name: "Milo",
            species: "norway_rat",
            team: 0,
            isBot: false,
            color: "#e67e22",
            unlockedBonusGadgets: ["gravity_mine"],
          },
          {
            id: "p2",
            name: "Remy",
            species: "mole",
            team: 1,
            isBot: false,
            color: "#3498db",
          },
        ],
      }),
    );

    // Advance turns so Evo Pods spawn on Turn 2 & Turn 4 (28s on Duel)
    engine.tick(36); // Turn 2 -> p2, spawns Pod #1
    expect(engine.getSnapshot().evoPods.length).toBeGreaterThanOrEqual(1);
    const pod1 = engine.getSnapshot().evoPods[0];
    expect(pod1).toBeDefined();
    if (!pod1) return;

    // Walk p1 to Pod #1 (+50% Evo Charge) cleanly respecting stamina budget
    const ev1 = advanceAndWalkTo(engine, "p1", { ...pod1.position });
    expect(ev1.some((e) => e.type === "EVO_POD_COLLECTED")).toBe(true);

    // Ensure a 2nd uncollected evo_dna Pod has spawned (cycling past med_berry & super_gadget)
    for (let guard = 0; guard < 16; guard++) {
      const s = engine.getSnapshot();
      if (
        s.activePlayerId === "p1" &&
        s.evoPods.some((p) => !p.collected && (p.kind ?? "evo_dna") === "evo_dna")
      ) {
        break;
      }
      engine.tick(36);
    }

    const pod2 = engine
      .getSnapshot()
      .evoPods.find((p) => !p.collected && (p.kind ?? "evo_dna") === "evo_dna");
    expect(pod2).toBeDefined();
    if (!pod2) return;

    // Walk close enough to Pod #2 so the final pickup happens on an ACTIVE turn whose timer we inspect
    for (let guard = 0; guard < 10; guard++) {
      const s = engine.getSnapshot();
      if (s.activePlayerId !== "p1") {
        engine.tick(36);
        continue;
      }
      const p1 = s.critters.find((c) => c.id === "p1");
      if (!p1) break;
      if (Math.hypot(pod2.position.x - p1.position.x, pod2.position.z - p1.position.z) <= p1.maxMoveDistance) {
        break;
      }
      walkInCurrentTurn(engine, "p1", { ...pod2.position });
      engine.tick(36);
    }

    // Tick 2s into ACTIVE turn so timer is 33s, then collect Pod #2 (+50% -> 100% Evo)
    expect(engine.getSnapshot().activePlayerId).toBe("p1");
    expect(engine.getSnapshot().phase).toBe("ACTIVE");
    engine.tick(2.0);
    expect(engine.getSnapshot().phaseTimeRemainingSec).toBeCloseTo(33.0, 2);

    const ev2 = walkInCurrentTurn(engine, "p1", { ...pod2.position }).events;
    expect(ev2.some((e) => e.type === "EVO_POD_COLLECTED")).toBe(true);

    // MUST NOT interrupt ACTIVE phase or timer!
    const midActive = engine.getSnapshot();
    expect(midActive.phase).toBe("ACTIVE");
    expect(midActive.phaseTimeRemainingSec).toBeCloseTo(33.0, 2);
    expect(midActive.critters.find((c) => c.id === "p1")?.evoCharge).toBe(100);
    expect(midActive.critters.find((c) => c.id === "p1")?.pendingEvoDraft).toBe(true);

    // Fire shot -> RESOLVING -> RETREAT -> DRAFT_IF_READY
    engine.applyFire("p1", {
      gadgetId: "gale_mortar",
      direction: { x: 0.5, y: 0.85, z: 0 },
      power: 0.4,
    });
    engine.completeResolving();
    expect(engine.getSnapshot().phase).toBe("RETREAT");
    engine.tick(6.1);

    const draftSnap = engine.getSnapshot();
    expect(draftSnap.phase).toBe("DRAFT_IF_READY");
    expect(draftSnap.pendingDrafts).toHaveLength(1);
    const firstDraft = draftSnap.pendingDrafts[0];
    expect(firstDraft).toBeDefined();
    if (!firstDraft) return;
    expect(firstDraft.playerId).toBe("p1");
    expect(firstDraft.options).toHaveLength(3);
    expect(firstDraft.requiresSlotSwap).toBe(false);

    // Pick first offered mutation -> transitions cleanly to next turn
    const pick1 = firstDraft.options[0];
    expect(pick1).toBeDefined();
    if (!pick1) return;
    const pickEvents = engine.applyMutationPick("p1", pick1);
    expect(pickEvents.some((e) => e.type === "MUTATION_EQUIPPED")).toBe(true);
    expect(engine.getSnapshot().phase).toBe("ACTIVE");

    // Full 4-slot swap draft + Apex recalculation
    const fullEngine = new MatchEngine(
      makeBaseConfig({
        seed: 555,
        roundDurationSec: 3600,
        players: [
          { id: "p1", name: "Milo", species: "mole", team: 0, isBot: false, color: "#e67e22" },
          { id: "p2", name: "Remy", species: "badger", team: 1, isBot: false, color: "#3498db" },
        ],
      }),
    );

    let equippedSlots = 0;
    let sawSwapDraft = false;
    let sawTrailingReroll = false;
    let podsCollectedThisRound = 0;
    let lastRoundSeen = 1;

    for (let step = 0; step < 260 && !sawSwapDraft; step++) {
      const snap = fullEngine.getSnapshot();
      if (snap.phase === "MATCH_OVER") break;
      if (snap.round !== lastRoundSeen) {
        lastRoundSeen = snap.round;
        podsCollectedThisRound = 0;
      }

      if (snap.phase === "ROUND_DRAFT" || snap.phase === "DRAFT_IF_READY") {
        if (snap.phase === "ROUND_DRAFT" && !sawTrailingReroll) {
          const trailingDraft = snap.pendingDrafts.find(
            (d) => d.rerollsRemaining > 0,
          );
          if (trailingDraft) {
            fullEngine.applyRerollDraft(trailingDraft.playerId);
            const afterReroll = fullEngine
              .getSnapshot()
              .pendingDrafts.find((d) => d.playerId === trailingDraft.playerId);
            expect(afterReroll?.rerollsRemaining).toBe(0);
            sawTrailingReroll = true;
          }
        }

        const freshSnap = fullEngine.getSnapshot();
        for (const d of freshSnap.pendingDrafts) {
          if (d.playerId === "p1" && d.requiresSlotSwap) {
            sawSwapDraft = true;
            expect(d.cards).toHaveLength(3);
            expect(d.cards.every((c) => c.replacesMutationId !== null)).toBe(true);
            const swapCard = d.cards[0];
            expect(swapCard).toBeDefined();
            if (swapCard) {
              const eqEvents = fullEngine.applyMutationPick(
                "p1",
                swapCard.mutationId,
                swapCard.slot,
              );
              const eqEv = eqEvents.find((e) => e.type === "MUTATION_EQUIPPED");
              expect(eqEv).toBeDefined();
              const updatedP1 = fullEngine
                .getSnapshot()
                .critters.find((c) => c.id === "p1");
              expect(updatedP1?.equipped[swapCard.slot]).toBe(swapCard.mutationId);
              expect(updatedP1?.apex).not.toBeNull();
            }
            break;
          }
          const choice = d.options[0];
          if (choice) {
            fullEngine.applyMutationPick(d.playerId, choice);
          }
        }
        equippedSlots = Object.keys(
          fullEngine.getSnapshot().critters.find((c) => c.id === "p1")?.equipped ?? {},
        ).length;
        continue;
      }

      if (snap.phase === "ACTIVE" && snap.activePlayerId === "p1") {
        const p1 = snap.critters.find((c) => c.id === "p1");
        const uncollected = snap.evoPods.filter((p) => !p.collected);
        if (p1 && p1.alive && uncollected.length > 0) {
          // Prefer Evo-charging pods (evo_dna / super_gadget) over med_berry so p1 fills all 4 hardpoints
          const evoPods = uncollected.filter((p) => (p.kind ?? "evo_dna") !== "med_berry");
          const targetPool = evoPods.length > 0 ? evoPods : uncollected;
          targetPool.sort(
            (a, b) =>
              Math.hypot(a.position.x - p1.position.x, a.position.z - p1.position.z) -
              Math.hypot(b.position.x - p1.position.x, b.position.z - p1.position.z),
          );
          const nearest = targetPool[0];
          if (nearest) {
            const dx = nearest.position.x - p1.position.x;
            const dz = nearest.position.z - p1.position.z;
            if (Math.hypot(dx, dz) > 12 && (p1.gadgetCharges.vine_grapple ?? 0) > 0) {
              const uEvs = fullEngine.applyUtility("p1", {
                gadgetId: "vine_grapple",
                direction: { x: dx, y: 0.1, z: dz },
                target: { ...nearest.position },
              });
              if (uEvs.some((e) => e.type === "EVO_POD_COLLECTED")) {
                podsCollectedThisRound += 1;
              }
            }
            if (fullEngine.getSnapshot().critters.find((c) => c.id === "p1")?.alive) {
              const evs = walkInCurrentTurn(fullEngine, "p1", { ...nearest.position }).events;
              if (evs.some((e) => e.type === "EVO_POD_COLLECTED")) {
                podsCollectedThisRound += 1;
              }
            }
          }
        }
      } else if (
        snap.phase === "ACTIVE" &&
        snap.activePlayerId === "p2" &&
        podsCollectedThisRound >= 2 &&
        (snap.critters.find((c) => c.id === "p1")?.evoCharge ?? 0) === 0 &&
        snap.round < 3
      ) {
        // Expire round clock cleanly to enter ROUND_DRAFT without ending the match by elimination
        fullEngine.tick(3600);
        continue;
      }
      fullEngine.tick(36);
    }

    expect(equippedSlots).toBe(4);
    expect(sawSwapDraft).toBe(true);

    // Verify trailing player free draft reroll in ROUND_DRAFT (3p FFA: p1 KOs p3 -> p1 leads 1-0 over p2 -> time-up ROUND_DRAFT!)
    const rerollEngine = new MatchEngine(
      makeBaseConfig({
        seed: 556,
        mapScale: "duel",
        roundDurationSec: 3600,
        players: [
          { id: "p1", name: "Milo", species: "mole", color: "#e67e22" },
          { id: "p2", name: "Remy", species: "badger", color: "#3498db" },
          { id: "p3", name: "Pip", species: "norway_rat", color: "#2ecc71" },
        ],
      }),
    );
    // Chip p3 low via vertical fall drops, then have p1 KO p3 with quake_club for +1 KO score
    for (let g = 0; g < 6 && rerollEngine.getSnapshot().activePlayerId !== "p3"; g++) {
      rerollEngine.tick(36);
    }
    const p3Target = rerollEngine.getSnapshot().critters.find((c) => c.id === "p3");
    expect(p3Target).toBeDefined();
    if (p3Target) {
      const p3Base = { ...p3Target.position };
      for (let d = 0; d < 12; d++) {
        const cur = rerollEngine.getSnapshot().critters.find((c) => c.id === "p3");
        if (!cur || !cur.alive || cur.hp <= 15) break;
        rerollEngine.applyMove("p3", { x: p3Base.x, y: p3Base.y + 15.0, z: p3Base.z }, 0, 0);
        rerollEngine.applyMove("p3", p3Base, 0, 0);
      }
      const inwardSign = p3Target.position.x < rerollEngine.world.centerX ? 1 : -1;
      advanceAndWalkTo(
        rerollEngine,
        "p1",
        {
          x: p3Target.position.x + inwardSign * 1.3,
          y: p3Target.position.y,
          z: p3Target.position.z,
        },
        24,
      );
      for (let g = 0; g < 6 && rerollEngine.getSnapshot().activePlayerId !== "p1"; g++) {
        rerollEngine.tick(36);
      }
      const p1Att = rerollEngine.getSnapshot().critters.find((c) => c.id === "p1");
      const p3Def = rerollEngine.getSnapshot().critters.find((c) => c.id === "p3");
      if (p1Att && p3Def) {
        rerollEngine.applyFire("p1", {
          gadgetId: "quake_club",
          direction: {
            x: p3Def.position.x - p1Att.position.x || 1,
            y: 0.05,
            z: p3Def.position.z - p1Att.position.z,
          },
          power: 1.0,
        });
        rerollEngine.completeResolving();
        if (rerollEngine.getSnapshot().phase === "RETREAT") {
          rerollEngine.tick(6.1);
        }
        if (rerollEngine.getSnapshot().phase === "DRAFT_IF_READY") {
          completeAllPendingDrafts(rerollEngine);
        }
      }
    }
    expect(rerollEngine.getSnapshot().critters.find((c) => c.id === "p3")?.alive).toBe(false);
    expect(rerollEngine.getSnapshot().scores.p1).toBe(1);
    expect(rerollEngine.getSnapshot().scores.p2).toBe(0);

    const p1CoinsBefore = rerollEngine.getSnapshot().critters.find((c) => c.id === "p1")?.coins ?? 0;
    const p2CoinsBefore = rerollEngine.getSnapshot().critters.find((c) => c.id === "p2")?.coins ?? 0;
    const p3CoinsBefore = rerollEngine.getSnapshot().critters.find((c) => c.id === "p3")?.coins ?? 0;

    rerollEngine.tick(3600);
    const rerollDraftSnap = rerollEngine.getSnapshot();
    expect(rerollDraftSnap.phase).toBe("ROUND_DRAFT");
    expect(rerollDraftSnap.pendingDrafts.map((d) => d.playerId)).toEqual(["p1", "p2", "p3"]);
    expect(rerollDraftSnap.critters.find((c) => c.id === "p1")?.coins).toBe(p1CoinsBefore + 35);
    expect(rerollDraftSnap.critters.find((c) => c.id === "p2")?.coins).toBe(p2CoinsBefore + 50);
    expect(rerollDraftSnap.critters.find((c) => c.id === "p3")?.coins).toBe(p3CoinsBefore + 50);

    const p2Draft = rerollDraftSnap.pendingDrafts.find((d) => d.playerId === "p2");
    const p3Draft = rerollDraftSnap.pendingDrafts.find((d) => d.playerId === "p3");
    expect(p2Draft?.rerollsRemaining).toBe(1);
    expect(p3Draft?.rerollsRemaining).toBe(1);
    rerollEngine.applyRerollDraft("p2");
    const afterReroll = rerollEngine
      .getSnapshot()
      .pendingDrafts.find((d) => d.playerId === "p2");
    expect(afterReroll?.rerollsRemaining).toBe(0);
    sawTrailingReroll = true;
    expect(sawTrailingReroll).toBe(true);
  });

  it("guarantees 8 turns per player (Water Rescue Parachute -35 HP in Cycles 1-8), raises water +0.65m/turn from Cycle 9+ Sudden Death, drowns lethally in Cycle 9+, enforces 1-per-turn drone wind nudge, and plans valid bot aim", () => {
    // 2p Duel: Cycles 1-8 = Turns 1..16 (water stays calm + water contact rescues for -35 HP!); Cycle 9 = Turn 17
    const duelEngine = new MatchEngine(makeBaseConfig({ roundDurationSec: 3600 }));
    const duelStartWater = duelEngine.getSnapshot().waterLevel;
    const duelP1Init = duelEngine.getSnapshot().critters.find((c) => c.id === "p1");
    expect(duelP1Init).toBeDefined();
    if (!duelP1Init) return;

    // Cycle 1 early water plunge -> Parachute Rescue (-35 HP, survives on dry ground!)
    const rescueEvs = duelEngine.applyMove(
      "p1",
      { x: duelP1Init.position.x, y: duelStartWater - 0.3, z: duelP1Init.position.z },
      0,
      0,
    );
    expect(rescueEvs.some((e) => e.type === "WATER_RESCUED")).toBe(true);
    const afterRescue = duelEngine.getSnapshot().critters.find((c) => c.id === "p1");
    expect(afterRescue?.alive).toBe(true);
    expect(afterRescue?.hp).toBe(duelP1Init.hp - 35);
    expect((afterRescue?.position.y ?? 0)).toBeGreaterThan(duelStartWater + 1.0);

    for (let t = 2; t <= 16; t++) {
      duelEngine.tick(36);
      expect(duelEngine.getSnapshot().turnNumber).toBe(t);
      expect(duelEngine.getSnapshot().waterLevel).toBe(duelStartWater);
    }
    const duelCycle9Events = duelEngine.tick(36);
    expect(duelEngine.getSnapshot().turnNumber).toBe(17);
    expect(duelEngine.getSnapshot().waterLevel).toBeCloseTo(duelStartWater + 0.65, 4);
    expect(duelCycle9Events.some((e) => e.type === "WATER_ROSE")).toBe(true);

    // 3p Grand: Cycles 1-8 = Turns 1..24; Sudden Death begins at Cycle 9 (Turn 25)
    const engine = new MatchEngine(
      makeBaseConfig({
        roundDurationSec: 3600,
        players: [
          { id: "p1", name: "Milo", species: "mole", team: 0, isBot: false, color: "#e67e22" },
          { id: "p2", name: "Remy", species: "norway_rat", team: 1, isBot: true, color: "#3498db" },
          { id: "p3", name: "Bram", species: "badger", team: 0, isBot: true, color: "#2ecc71" },
        ],
      }),
    );

    expect(engine.getSnapshot().mapScale).toBe("grand");
    const startWater = engine.getSnapshot().waterLevel;
    // Turns 1 -> 24 (Cycles 1..8): water stays constant on 3p Grand
    for (let t = 2; t <= 24; t++) {
      engine.tick(43);
      expect(engine.getSnapshot().turnNumber).toBe(t);
      expect(engine.getSnapshot().waterLevel).toBe(startWater);
    }

    // Turn 24 -> 25 (Cycle 9): water rises +0.65m and emits WATER_ROSE
    const cycle9Events = engine.tick(43);
    expect(engine.getSnapshot().turnNumber).toBe(25);
    expect(engine.getSnapshot().waterLevel).toBeCloseTo(startWater + 0.65, 4);
    expect(cycle9Events.some((e) => e.type === "WATER_ROSE")).toBe(true);

    // Advance to p1's turn in Cycle 9+ and drown p1 lethally by plunging straight below waterLevel
    for (let i = 0; i < 3 && engine.getSnapshot().activePlayerId !== "p1"; i++) {
      engine.tick(43);
    }
    const snapP1 = engine.getSnapshot();
    expect(snapP1.activePlayerId).toBe("p1");
    const p1Pos = snapP1.critters.find((c) => c.id === "p1")?.position;
    expect(p1Pos).toBeDefined();
    if (!p1Pos) return;
    engine.applyMove(
      "p1",
      { x: p1Pos.x, y: snapP1.waterLevel - 0.2, z: p1Pos.z },
      0,
      0,
    );
    const afterDrown = engine.getSnapshot();
    expect(afterDrown.critters.find((c) => c.id === "p1")?.alive).toBe(false);

    // KO'd critter (p1) gets exactly 1 Spectator Drone wind nudge per turn
    const windBefore = { ...afterDrown.wind };
    const nudge1 = engine.applyDroneNudge("p1", { x: 1.0, y: 0, z: 0 });
    expect(nudge1.some((e) => e.type === "WIND_NUDGED")).toBe(true);
    const windAfter1 = { ...engine.getSnapshot().wind };
    expect(windAfter1.x).not.toBe(windBefore.x);

    // Second nudge in same turn is rejected
    const nudge2 = engine.applyDroneNudge("p1", { x: 1.0, y: 0, z: 0 });
    expect(nudge2).toHaveLength(0);
    expect(engine.getSnapshot().wind).toEqual(windAfter1);

    // Bot planner produces valid non-zero aim toward an alive enemy on Grand maps
    const botSnap = engine.getSnapshot();
    const activeBotId = botSnap.activePlayerId;
    expect(activeBotId).not.toBeNull();
    if (!activeBotId) return;

    const plan = planBotTurn(botSnap, engine.world, activeBotId);
    const dirLen = Math.hypot(plan.direction.x, plan.direction.y, plan.direction.z);
    expect(dirLen).toBeCloseTo(1.0, 3);
    expect(plan.power).toBeGreaterThanOrEqual(0.25);
    expect(plan.power).toBeLessThanOrEqual(1.0);
    expect(Number.isFinite(plan.moveTarget.x)).toBe(true);
  });

  it("supports twin_pod bonus mini-dart, seeker_firefly homing, and 2v2 bot never targeting teammates", () => {
    const world = new SdfWorld(101, "emerald_spire");
    const spawns = world.findSpawnPoints(2);
    const s0 = spawns[0];
    const s1 = spawns[1];
    expect(s0).toBeDefined();
    expect(s1).toBeDefined();
    if (!s0 || !s1) return;

    const target = makeDummyCritter({
      id: "enemy",
      species: "norway_rat",
      position: { x: s0.x, y: s0.y, z: s0.z },
      hp: 230,
      maxHp: 230,
    });

    // Twin Shoulder Pod adds secondary mini-dart blast on direct hit
    const twinRes = simulateShot(
      world,
      [target],
      {
        shooterId: "shooter",
        gadgetId: "gale_mortar",
        origin: { x: s0.x, y: s0.y + 1.4, z: s0.z },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.4,
        species: "mole",
        equipped: { offense: "twin_pod" },
        apex: "apex_hybrid",
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    expect(twinRes.impacts.length).toBe(2);
    expect(twinRes.carveOps.length).toBe(2);

    // Seeker Firefly homes smoothly over dividing walls onto droneTarget across the 60m archipelago
    const fireflyTarget = { x: s1.x, y: s1.y + 0.5, z: s1.z };
    const fireflyRes = simulateShot(
      world,
      [],
      {
        shooterId: "shooter",
        gadgetId: "seeker_firefly",
        origin: { x: s0.x, y: s0.y + 1.5, z: s0.z },
        direction: { x: 0.2, y: 0.98, z: 0 },
        power: 0.6,
        droneTarget: fireflyTarget,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 4, y: 0, z: 4 },
      1.5,
    );
    expect(fireflyRes.impacts.length).toBe(1);
    const impactPos = fireflyRes.impacts[0]?.position;
    expect(impactPos).toBeDefined();
    if (impactPos) {
      const startDist = Math.hypot(s1.x - s0.x, s1.z - s0.z);
      const endDist = Math.hypot(s1.x - impactPos.x, s1.z - impactPos.z);
      expect(endDist).toBeLessThan(startDist * 0.5);
    }

    // 2v2 Bot AI ignores adjacent teammate (A2) and targets distant enemy (B1)
    const duoEngine = new MatchEngine({
      roomCode: "BOT2",
      mode: "2v2",
      theme: "emerald_spire",
      seed: 202,
      players: [
        { id: "A1", name: "A1", species: "mole", team: 0, isBot: true, color: "#e74c3c" },
        { id: "A2", name: "A2", species: "norway_rat", team: 0, isBot: true, color: "#c0392b" },
        { id: "B1", name: "B1", species: "badger", team: 1, isBot: true, color: "#3498db" },
        { id: "B2", name: "B2", species: "glider_squirrel", team: 1, isBot: true, color: "#2980b9" },
      ],
    });
    const snap = duoEngine.getSnapshot();
    const a1 = snap.critters.find((c) => c.id === "A1");
    const a2 = snap.critters.find((c) => c.id === "A2");
    expect(a1).toBeDefined();
    expect(a2).toBeDefined();
    if (a1 && a2) {
      // Place A2 1m away from A1 -> if bot targeted teammates it would pick quake_club!
      a2.position = { x: a1.position.x + 1.0, y: a1.position.y, z: a1.position.z };
      const plan2v2 = planBotTurn(snap, duoEngine.world, "A1");
      expect(plan2v2.gadgetId).not.toBe("quake_club");
    }
  });

  it("preserves outer-edge cliffs in Rounds 1-4 (no automatic crumbleOuterRing) while Cycle 9+ vine_grapple water plunge still drowns lethally", () => {
    const engine = new MatchEngine(
      makeBaseConfig({
        roundDurationSec: 3600,
        players: [
          { id: "p1", name: "Milo", species: "mole", team: 0, isBot: false, color: "#e67e22" },
          { id: "p2", name: "Remy", species: "norway_rat", team: 1, isBot: false, color: "#3498db" },
          { id: "p3", name: "Bram", species: "badger", team: 0, isBot: false, color: "#2ecc71" },
        ],
      }),
    );

    expect(engine.getSnapshot().mapScale).toBe("grand");

    // Walk p1 outward onto the far rim (radius > 66m from center 72,72) across turns respecting stamina
    const rimGoal = { x: 141.5, y: 12.0, z: engine.world.centerZ };
    advanceAndWalkTo(engine, "p1", rimGoal, 20);
    expect(engine.getSnapshot().critters.find((c) => c.id === "p1")?.alive).toBe(true);

    // Advance to Cycle 9 (Turn 25 in 3p Grand): outer-ring crumble is disabled in R1-4 to preserve persistent island
    for (let guard = 0; guard < 40 && engine.getSnapshot().turnNumber < 25; guard++) {
      engine.tick(43);
    }

    const snap25 = engine.getSnapshot();
    expect(snap25.turnNumber).toBe(25);
    expect(snap25.waterLevel).toBeGreaterThan(1.5);
    const p1AtCycle9 = snap25.critters.find((c) => c.id === "p1");
    expect(p1AtCycle9?.alive).toBe(true);

    // Verify vine_grapple targeting below waterLevel during Cycle 9+ Sudden Death drowns lethally
    const activeId = snap25.activePlayerId;
    expect(activeId).not.toBeNull();
    if (!activeId) return;
    const activeCritter = snap25.critters.find((c) => c.id === activeId);
    expect(activeCritter).toBeDefined();
    if (!activeCritter) return;

    engine.applyUtility(activeId, {
      gadgetId: "vine_grapple",
      direction: { x: 0, y: -1, z: 0 },
      target: {
        x: activeCritter.position.x,
        y: snap25.waterLevel - 0.5,
        z: activeCritter.position.z,
      },
    });
    const afterPlunge = engine.getSnapshot();
    expect(afterPlunge.critters.find((c) => c.id === activeId)?.alive).toBe(false);
  });

  it("spawns 8-10 interactive hazards and triggers blast_barrel chain detonation, steam_geyser launch, and thorn_patch cooldown", () => {
    const engine = new MatchEngine(
      makeBaseConfig({
        seed: 2027,
        theme: "emerald_spire",
      }),
    );

    const init = engine.getSnapshot();
    const hazards = init.hazards ?? [];
    expect(hazards.length).toBeGreaterThanOrEqual(8);
    expect(hazards.length).toBeLessThanOrEqual(10);
    expect(hazards.every((h) => h.active)).toBe(true);

    const barrel = hazards.find((h) => h.type === "blast_barrel");
    const geyser = hazards.find((h) => h.type === "steam_geyser");
    const thorn = hazards
      .filter((h) => h.type === "thorn_patch")
      .sort(
        (a, b) =>
          Math.hypot(a.position.x - engine.world.centerX, a.position.z - engine.world.centerZ) -
          Math.hypot(b.position.x - engine.world.centerX, b.position.z - engine.world.centerZ),
      )[0];
    expect(barrel).toBeDefined();
    expect(geyser).toBeDefined();
    expect(thorn).toBeDefined();
    if (!barrel || !geyser || !thorn) return;

    // 1. Stepping onto a Thermal Steam Geyser catapults critter skyward and emits HAZARD_TRIGGERED
    const geyserEvents = advanceAndWalkTo(
      engine,
      "p1",
      { ...geyser.position },
      16,
      (evs) => evs.some((e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "steam_geyser"),
    );
    const geyserEv = geyserEvents.find(
      (e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "steam_geyser",
    );
    expect(geyserEv).toBeDefined();
    if (geyserEv && geyserEv.type === "HAZARD_TRIGGERED") {
      expect(geyserEv.hazardId).toBe(geyser.id);
      expect(geyserEv.affectedCritterIds).toContain("p1");
    }
    const p1AfterGeyser = engine.getSnapshot().critters.find((c) => c.id === "p1");
    expect(p1AfterGeyser).toBeDefined();
    if (p1AfterGeyser) {
      expect(p1AfterGeyser.position.y).toBeGreaterThanOrEqual(geyser.position.y + 5.0);
    }

    // 2. Stepping into a Bramble Thorn Patch deals 18 damage + nudge, with 1-per-turn cooldown
    const hpBeforeThorn = p1AfterGeyser?.hp ?? 140;
    const thornEvents1 = advanceAndWalkTo(
      engine,
      "p1",
      { ...thorn.position },
      16,
      (evs) => evs.some((e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "thorn_patch"),
    );
    const thornEv1 = thornEvents1.find(
      (e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "thorn_patch",
    );
    expect(thornEv1).toBeDefined();
    const p1AfterThorn1 = engine.getSnapshot().critters.find((c) => c.id === "p1");
    expect(p1AfterThorn1?.hp).toBe(hpBeforeThorn - 18);
    if (p1AfterThorn1) {
      const nudgeDist = Math.hypot(
        p1AfterThorn1.position.x - thorn.position.x,
        p1AfterThorn1.position.z - thorn.position.z,
      );
      expect(nudgeDist).toBeGreaterThan(0.2);
    }

    // Second step onto thorn patch on same turn must NOT re-trigger
    const thornEvents2 = engine.applyMove("p1", { ...thorn.position }, 0, 0);
    expect(
      thornEvents2.some(
        (e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "thorn_patch",
      ),
    ).toBe(false);
    expect(engine.getSnapshot().critters.find((c) => c.id === "p1")?.hp).toBe(
      hpBeforeThorn - 18,
    );

    // 3. Firing near a Blast Barrel detonates it (carving 2.8m crater, dealing 28+ dmg, chain-detonating neighbor barrels!)
    const barrelPartner = hazards.find(
      (h) =>
        h.type === "blast_barrel" &&
        h.id !== barrel.id &&
        Math.hypot(
          h.position.x - barrel.position.x,
          h.position.y - barrel.position.y,
          h.position.z - barrel.position.z,
        ) <= 4.6,
    );

    const shooterPos = {
      x: barrel.position.x,
      y: barrel.position.y + 0.2,
      z: barrel.position.z + 2.4,
    };
    advanceAndWalkTo(engine, "p1", shooterPos);
    const hpBeforeBarrel =
      engine.getSnapshot().critters.find((c) => c.id === "p1")?.hp ?? 240;

    const fireEvents = engine.applyFire("p1", {
      gadgetId: "gale_mortar",
      direction: { x: 0, y: -1, z: 0 },
      power: 0.2,
    });

    const barrelTriggers = fireEvents.filter(
      (e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "blast_barrel",
    );
    expect(barrelTriggers.length).toBeGreaterThanOrEqual(barrelPartner ? 2 : 1);

    const barrelCarve = fireEvents.find(
      (e) => e.type === "TERRAIN_CARVED" && Math.abs(e.op.radius - 2.8) < 0.01,
    );
    expect(barrelCarve).toBeDefined();

    const afterSnap = engine.getSnapshot();
    const updatedBarrel = afterSnap.hazards?.find((h) => h.id === barrel.id);
    expect(updatedBarrel?.active).toBe(false);
    if (barrelPartner) {
      const updatedPartner = afterSnap.hazards?.find(
        (h) => h.id === barrelPartner.id,
      );
      expect(updatedPartner?.active).toBe(false);
    }

    const p1AfterBarrel = afterSnap.critters.find((c) => c.id === "p1");
    expect(p1AfterBarrel).toBeDefined();
    if (p1AfterBarrel) {
      expect(p1AfterBarrel.hp).toBeLessThanOrEqual(hpBeforeBarrel - 28);
    }
  });

  it("scales grand matches with 42s turns, 26m/6-charge vine grapple, x1.35 blast carves, and explicit mapScale overrides", () => {
    // Explicit 'grand' override on a 2-player match
    const grandEngine = new MatchEngine(
      makeBaseConfig({
        seed: 777,
        mapScale: "grand",
      }),
    );
    const grandSnap = grandEngine.getSnapshot();
    expect(grandSnap.mapScale).toBe("grand");
    expect(grandSnap.phaseTimeRemainingSec).toBe(42);
    expect(grandEngine.world.worldWidth).toBe(144);
    expect(grandEngine.world.worldDepth).toBe(144);

    const p1 = grandSnap.critters.find((c) => c.id === "p1");
    expect(p1?.gadgetCharges.vine_grapple).toBe(6);

    if (p1) {
      // 26m grand Vine Grapple reach
      const toCenterX = grandEngine.world.centerX - p1.position.x;
      const toCenterZ = grandEngine.world.centerZ - p1.position.z;
      const len = Math.hypot(toCenterX, toCenterZ) || 1;
      const tx = p1.position.x + (toCenterX / len) * 24.5;
      const tz = p1.position.z + (toCenterZ / len) * 24.5;
      const ty = grandEngine.world.getSurfaceY(tx, tz) ?? p1.position.y + 1.0;
      grandEngine.applyUtility("p1", {
        gadgetId: "vine_grapple",
        direction: {
          x: tx - p1.position.x,
          y: ty - p1.position.y,
          z: tz - p1.position.z,
        },
        target: { x: tx, y: ty, z: tz },
      });
      const moved = grandEngine.getSnapshot().critters.find((c) => c.id === "p1");
      expect(moved?.gadgetCharges.vine_grapple).toBe(5);
      if (moved) {
        const horizMoved = Math.hypot(
          moved.position.x - p1.position.x,
          moved.position.z - p1.position.z,
        );
        expect(horizMoved).toBeGreaterThan(22.0);
      }

      // Blast carve radius is x1.35 larger on grand vs duel
      const grandFire = grandEngine.applyFire("p1", {
        gadgetId: "gale_mortar",
        direction: { x: 0, y: -1, z: 0 },
        power: 0.25,
      });
      const grandCarve = grandFire.find((e) => e.type === "TERRAIN_CARVED");
      expect(grandCarve).toBeDefined();
      if (grandCarve && grandCarve.type === "TERRAIN_CARVED") {
        // Mole (1.2x) * Gale Mortar (3.2) * Grand (1.35x) = 5.184m
        expect(grandCarve.op.radius).toBeCloseTo(3.2 * 1.2 * 1.35, 2);
      }
    }

    // Explicit 'duel' override on a 4-player match
    const forcedDuel = new MatchEngine(
      makeBaseConfig({
        seed: 778,
        mapScale: "duel",
        players: [
          { id: "p1", name: "A", species: "mole", team: 0 },
          { id: "p2", name: "B", species: "norway_rat", team: 1 },
          { id: "p3", name: "C", species: "badger", team: 0 },
          { id: "p4", name: "D", species: "glider_squirrel", team: 1 },
        ],
      }),
    );
    expect(forcedDuel.getSnapshot().mapScale).toBe("duel");
    expect(forcedDuel.getSnapshot().phaseTimeRemainingSec).toBe(35);
    expect(forcedDuel.world.worldWidth).toBe(60);
  });

  it("triggers spark_mine proximity detonation (2.4m) with crater carve, damage, knockback, and HAZARD_TRIGGERED", () => {
    const engine = new MatchEngine(
      makeBaseConfig({
        seed: 4242,
        theme: "emerald_spire",
      }),
    );

    const init = engine.getSnapshot();
    const p1Before = init.critters.find((c) => c.id === "p1");
    expect(p1Before).toBeDefined();
    if (!p1Before) return;

    const mines = (init.hazards ?? []).filter((h) => h.type === "spark_mine");
    mines.sort(
      (a, b) =>
        Math.hypot(a.position.x - p1Before.position.x, a.position.z - p1Before.position.z) -
        Math.hypot(b.position.x - p1Before.position.x, b.position.z - p1Before.position.z),
    );
    const mine = mines[0];
    expect(mine).toBeDefined();
    if (!mine) return;
    expect(mine.active).toBe(true);
    expect(mine.radius).toBe(2.4);

    // Walk within 2.4m of the active spark_mine -> arms & detonates!
    const stepPos = {
      x: mine.position.x + 1.2,
      y: mine.position.y,
      z: mine.position.z,
    };
    const hpBefore = p1Before.hp;
    const events = advanceAndWalkTo(engine, "p1", stepPos, 30, (evs) =>
      evs.some(
        (e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "spark_mine",
      ),
    );

    const triggerEv = events.find(
      (e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "spark_mine",
    );
    expect(triggerEv).toBeDefined();
    if (triggerEv && triggerEv.type === "HAZARD_TRIGGERED") {
      expect(triggerEv.hazardId).toBe(mine.id);
      expect(triggerEv.affectedCritterIds).toContain("p1");
    }

    const carveEv = events.find(
      (e) => e.type === "TERRAIN_CARVED" && Math.abs(e.op.radius - 2.2) < 0.01,
    );
    expect(carveEv).toBeDefined();

    const after = engine.getSnapshot();
    const updatedMine = after.hazards?.find((h) => h.id === mine.id);
    expect(updatedMine?.active).toBe(false);
    expect(updatedMine?.armed).toBe(true);

    const p1After = after.critters.find((c) => c.id === "p1");
    expect(p1After).toBeDefined();
    if (p1After) {
      // Deals 42 base damage (or more if knocked off cliff into fall/water)
      expect(p1After.hp).toBeLessThanOrEqual(hpBefore - 24);
      // Settled velocity resets cleanly to 0 while critter was physically displaced by knockback
      expect(p1After.velocity).toEqual({ x: 0, y: 0, z: 0 });
      const displaced = Math.hypot(
        p1After.position.x - stepPos.x,
        p1After.position.y - stepPos.y,
        p1After.position.z - stepPos.z,
      );
      expect(displaced).toBeGreaterThan(0.5);
    }
  });

  it("applies fair fall damage when dropping > 7.5m onto solid rock, capped at 25 and halved by Spring Paws", () => {
    // Pure formula verification
    expect(computeFallDamage(7.5, 0)).toBe(0);
    expect(computeFallDamage(5.0, 0)).toBe(0);
    expect(computeFallDamage(11.5, 0)).toBe(14);
    expect(computeFallDamage(11.5, 0.5)).toBe(7);
    expect(computeFallDamage(20.0, 0)).toBe(25);
    expect(computeFallDamage(20.0, 0.5)).toBe(13);

    // Runtime MatchEngine fall damage test on solid rock
    const engine = new MatchEngine(
      makeBaseConfig({
        seed: 3333,
        theme: "emerald_spire",
      }),
    );
    const init = engine.getSnapshot();
    const p1 = init.critters.find((c) => c.id === "p1");
    expect(p1).toBeDefined();
    if (!p1) return;

    const landingPos = { ...p1.position };
    const startHp = p1.hp;

    // Small drop (5.0m <= 7.5m) onto solid ground -> 0 fall damage
    engine.applyMove("p1", { x: landingPos.x, y: landingPos.y + 5.0, z: landingPos.z }, 0, 0);
    engine.applyMove("p1", landingPos, 0, 0);
    expect(engine.getSnapshot().critters.find((c) => c.id === "p1")?.hp).toBe(startHp);

    // Big drop (11.5m > 7.5m) onto solid rock -> (11.5 - 7.5) * 3.5 = 14 fall damage
    engine.applyMove("p1", { x: landingPos.x, y: landingPos.y + 11.5, z: landingPos.z }, 0, 0);
    engine.applyMove("p1", landingPos, 0, 0);
    expect(engine.getSnapshot().critters.find((c) => c.id === "p1")?.hp).toBe(startHp - 14);

    // Spring Paws (fallDamageResist: 0.5) halves fall damage on the same drop via simulateShot settle
    const world = new SdfWorld(3333, "emerald_spire");
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (!sp) return;

    const normalDropper = makeDummyCritter({
      id: "normal",
      species: "mole",
      position: { x: sp.x, y: sp.y + 11.5, z: sp.z },
      hp: 100,
    });
    const springDropper = makeDummyCritter({
      id: "spring",
      species: "mole",
      position: { x: sp.x, y: sp.y + 11.5, z: sp.z },
      hp: 100,
      equipped: { legs: "spring_paws" },
    });

    // Trigger post-carve settle from 11.5m directly above solid landing rock (zero direct blast damage)
    const simNormal = simulateShot(
      world,
      [normalDropper],
      {
        shooterId: "other",
        gadgetId: "gale_mortar",
        origin: { x: sp.x, y: sp.y + 1.0, z: sp.z },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.2,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const simSpring = simulateShot(
      world,
      [springDropper],
      {
        shooterId: "other",
        gadgetId: "gale_mortar",
        origin: { x: sp.x, y: sp.y + 1.0, z: sp.z },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.2,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );

    const normalHit = simNormal.hits.find((h) => h.critterId === "normal");
    const springHit = simSpring.hits.find((h) => h.critterId === "spring");
    expect(normalHit).toBeDefined();
    expect(springHit).toBeDefined();
    if (normalHit && springHit) {
      expect(normalHit.damage).toBeGreaterThanOrEqual(14);
      expect(springHit.damage).toBe(Math.round(normalHit.damage * 0.5));
    }
  });

  it("caps per-turn walking distance to moveStamina budget (14m Duel / 20m Grand), allows aiming/firing/free grapple+rappel at 0%, grants fresh Retreat dash burst (+45% Armadillo), and refills on next ACTIVE turn", () => {
    // 1. Duel (60m): Mole = 14m, Norway Rat = 14 * 1.18 = 16.52m, Armadillo Retreat = 5 * 1.45 = 7.25m
    const duelEngine = new MatchEngine(
      makeBaseConfig({
        seed: 4444,
        theme: "emerald_spire",
        players: [
          { id: "p1", name: "Milo", species: "mole", team: 0 },
          { id: "p2", name: "Remy", species: "norway_rat", team: 1 },
        ],
      }),
    );

    const duelInit = duelEngine.getSnapshot();
    const p1Start = duelInit.critters.find((c) => c.id === "p1");
    const p2Start = duelInit.critters.find((c) => c.id === "p2");
    expect(p1Start?.moveStamina).toBe(100);
    expect(p1Start?.maxMoveDistance).toBeCloseTo(14.0, 3);
    expect(p2Start?.maxMoveDistance).toBeCloseTo(14.0 * 1.18, 3);
    if (!p1Start) return;

    // Attempt to walk 60m along an unobstructed line in a single ACTIVE turn -> cleanly capped at 14m, stamina hits 0
    const toCenterX = duelEngine.world.centerX - p1Start.position.x;
    const toCenterZ = duelEngine.world.centerZ - p1Start.position.z;
    const norm = Math.hypot(toCenterX, toCenterZ) || 1;
    const dirX = toCenterX / norm;
    const dirZ = toCenterZ / norm;
    // Step clear above local arch footing so the move tests horizontal stamina budget without wall-tunneling
    const clearWalkY = duelEngine.world.worldHeight - 2.0;
    duelEngine.applyMove(
      "p1",
      { x: p1Start.position.x, y: clearWalkY, z: p1Start.position.z },
      0.5,
      0.2,
    );
    duelEngine.applyMove(
      "p1",
      {
        x: p1Start.position.x + dirX * 60.0,
        y: clearWalkY,
        z: p1Start.position.z + dirZ * 60.0,
      },
      0.5,
      0.2,
    );

    const afterCap = duelEngine.getSnapshot().critters.find((c) => c.id === "p1");
    expect(afterCap).toBeDefined();
    if (!afterCap) return;
    const movedHoriz = Math.hypot(
      afterCap.position.x - p1Start.position.x,
      afterCap.position.z - p1Start.position.z,
    );
    expect(movedHoriz).toBeCloseTo(14.0, 2);
    expect(afterCap.moveStamina).toBe(0);

    // Further horizontal walk at 0% stamina is clamped, while yaw/pitch aiming still updates!
    duelEngine.applyMove(
      "p1",
      {
        x: afterCap.position.x + 10.0,
        y: afterCap.position.y,
        z: afterCap.position.z + 10.0,
      },
      1.35,
      -0.25,
    );
    const afterZeroAttempt = duelEngine.getSnapshot().critters.find((c) => c.id === "p1");
    expect(afterZeroAttempt?.position.x).toBeCloseTo(afterCap.position.x, 4);
    expect(afterZeroAttempt?.position.z).toBeCloseTo(afterCap.position.z, 4);
    expect(afterZeroAttempt?.yaw).toBeCloseTo(1.35, 4);
    expect(afterZeroAttempt?.pitch).toBeCloseTo(-0.25, 4);
    expect(afterZeroAttempt?.moveStamina).toBe(0);

    // At 0% stamina, Vine Grapple (rappel down 6m without fall damage!) STILL works for FREE and emits VINE_GRAPPLED
    const hpBeforeRappel = afterCap.hp;
    const rappelTarget = {
      x: afterCap.position.x + dirX * 5.0,
      y: Math.max(duelInit.waterLevel + 1.2, afterCap.position.y - 4.0),
      z: afterCap.position.z + dirZ * 5.0,
    };
    const grappleEvs = duelEngine.applyUtility("p1", {
      gadgetId: "vine_grapple",
      direction: { x: dirX, y: -0.5, z: dirZ },
      target: rappelTarget,
    });
    expect(grappleEvs.some((e) => e.type === "VINE_GRAPPLED")).toBe(true);
    const afterGrapple = duelEngine.getSnapshot().critters.find((c) => c.id === "p1");
    expect(afterGrapple?.moveStamina).toBe(0);
    expect(afterGrapple?.gadgetCharges.vine_grapple).toBe(5);
    expect(afterGrapple?.grappleUsedThisTurn).toBe(true);
    expect(afterGrapple?.hp).toBe(hpBeforeRappel);

    // Second Vine Grapple in the same turn is blocked (once-per-turn cap)
    const secondGrappleEvs = duelEngine.applyUtility("p1", {
      gadgetId: "vine_grapple",
      direction: { x: dirX, y: 0.2, z: dirZ },
      target: { x: p1Start.position.x, y: p1Start.position.y, z: p1Start.position.z },
    });
    expect(secondGrappleEvs).toHaveLength(0);
    expect(
      duelEngine.getSnapshot().critters.find((c) => c.id === "p1")?.gadgetCharges.vine_grapple,
    ).toBe(5);

    // At 0% stamina, critter can STILL fire and enters RETREAT with fresh 40% (5m) retreat dash burst!
    const fireEvs = duelEngine.applyFire("p1", {
      gadgetId: "gale_mortar",
      direction: { x: dirX, y: 0.85, z: dirZ },
      power: 0.4,
    });
    expect(fireEvs.some((e) => e.type === "SHOT_RESOLVED")).toBe(true);
    duelEngine.completeResolving();

    const retreatSnap = duelEngine.getSnapshot();
    expect(retreatSnap.phase).toBe("RETREAT");
    const p1RetreatStart = retreatSnap.critters.find((c) => c.id === "p1");
    expect(p1RetreatStart?.moveStamina).toBe(40);
    if (!p1RetreatStart) return;

    duelEngine.applyMove(
      "p1",
      {
        x: p1RetreatStart.position.x - dirX * 20.0,
        y: p1RetreatStart.position.y,
        z: p1RetreatStart.position.z - dirZ * 20.0,
      },
      0,
      0,
    );
    const p1AfterRetreat = duelEngine.getSnapshot().critters.find((c) => c.id === "p1");
    expect(p1AfterRetreat?.moveStamina).toBe(0);
    if (p1AfterRetreat) {
      const retreatDist = Math.hypot(
        p1AfterRetreat.position.x - p1RetreatStart.position.x,
        p1AfterRetreat.position.z - p1RetreatStart.position.z,
      );
      expect(retreatDist).toBeCloseTo(5.0, 2);
    }

    // Advance through RETREAT + p2's turn -> p1's next ACTIVE turn refills moveStamina to 100 and resets grapple!
    duelEngine.tick(6.5); // -> p2 ACTIVE
    duelEngine.tick(36.0); // -> p1 ACTIVE
    const p1NextTurn = duelEngine.getSnapshot().critters.find((c) => c.id === "p1");
    expect(duelEngine.getSnapshot().activePlayerId).toBe("p1");
    expect(p1NextTurn?.moveStamina).toBe(100);
    expect(p1NextTurn?.grappleUsedThisTurn).toBe(false);

    // 2. Grand (144m): Mole = 20m active budget; Armadillo gets +45% retreat burst (7 * 1.45 = 10.15m)
    const grandEngine = new MatchEngine(
      makeBaseConfig({
        seed: 5555,
        mapScale: "grand",
        players: [
          { id: "a1", name: "Roller", species: "armadillo", team: 0 },
          { id: "b1", name: "Milo", species: "mole", team: 1 },
        ],
      }),
    );
    const a1Start = grandEngine.getSnapshot().critters.find((c) => c.id === "a1");
    expect(a1Start?.maxMoveDistance).toBeCloseTo(20.0, 3);
    if (!a1Start) return;

    const gToX = grandEngine.world.centerX - a1Start.position.x;
    const gToZ = grandEngine.world.centerZ - a1Start.position.z;
    const gNorm = Math.hypot(gToX, gToZ) || 1;
    const grandClearY = grandEngine.world.worldHeight - 2.0;
    grandEngine.applyMove(
      "a1",
      { x: a1Start.position.x, y: grandClearY, z: a1Start.position.z },
      0,
      0,
    );
    grandEngine.applyMove(
      "a1",
      {
        x: a1Start.position.x + (gToX / gNorm) * 60.0,
        y: grandClearY,
        z: a1Start.position.z + (gToZ / gNorm) * 60.0,
      },
      0,
      0,
    );
    const a1AfterWalk = grandEngine.getSnapshot().critters.find((c) => c.id === "a1");
    expect(a1AfterWalk?.moveStamina).toBe(0);
    if (a1AfterWalk) {
      expect(
        Math.hypot(
          a1AfterWalk.position.x - a1Start.position.x,
          a1AfterWalk.position.z - a1Start.position.z,
        ),
      ).toBeCloseTo(20.0, 2);
    }

    // Armadillo RETREAT burst on Grand = 7.0 * 1.45 = 10.15m
    grandEngine.applyFire("a1", {
      gadgetId: "gale_mortar",
      direction: { x: gToX / gNorm, y: 0.85, z: gToZ / gNorm },
      power: 0.4,
    });
    grandEngine.completeResolving();
    const a1RetStart = grandEngine.getSnapshot().critters.find((c) => c.id === "a1");
    expect(a1RetStart?.moveStamina).toBe(40);
    if (a1RetStart) {
      grandEngine.applyMove(
        "a1",
        {
          x: a1RetStart.position.x - (gToX / gNorm) * 30.0,
          y: a1RetStart.position.y,
          z: a1RetStart.position.z - (gToZ / gNorm) * 30.0,
        },
        0,
        0,
      );
      const a1RetEnd = grandEngine.getSnapshot().critters.find((c) => c.id === "a1");
      expect(a1RetEnd?.moveStamina).toBe(0);
      if (a1RetEnd) {
        expect(
          Math.hypot(
            a1RetEnd.position.x - a1RetStart.position.x,
            a1RetEnd.position.z - a1RetStart.position.z,
          ),
        ).toBeCloseTo(7.0 * 1.45, 2);
      }
    }
  });

  it("cycles air-drop crates across evo_dna, med_berry (+55 HP heal clamped to maxHp), and super_gadget (rare gadget +25 Evo)", () => {
    const engine = new MatchEngine(
      makeBaseConfig({
        seed: 7070,
        theme: "mountain_spine",
        roundDurationSec: 3600,
      }),
    );

    // Spawn 3 consecutive air-drop crates on Turns 2, 4, and 6
    const seenKinds: string[] = [];
    for (let guard = 0; guard < 12 && seenKinds.length < 3; guard++) {
      const evs = engine.tick(36);
      for (const ev of evs) {
        if (ev.type === "EVO_POD_SPAWNED") {
          seenKinds.push(ev.pod.kind ?? "missing");
        }
      }
    }
    expect(seenKinds).toEqual(["evo_dna", "med_berry", "super_gadget"]);

    const pods = engine.getSnapshot().evoPods;
    const medPod = pods.find((p) => p.kind === "med_berry");
    const superPod = pods.find((p) => p.kind === "super_gadget");
    expect(medPod).toBeDefined();
    expect(superPod).toBeDefined();
    if (!medPod || !superPod) return;

    // Damage p1 cleanly by ~75 HP via 3 vertical fall drops (25 dmg each) so +55 HP heals strictly without capping early
    for (let guard = 0; guard < 6 && engine.getSnapshot().activePlayerId !== "p1"; guard++) {
      engine.tick(36);
    }
    const p1BeforeDrop = engine.getSnapshot().critters.find((c) => c.id === "p1");
    expect(p1BeforeDrop).toBeDefined();
    if (!p1BeforeDrop) return;
    const basePos = { ...p1BeforeDrop.position };
    for (let d = 0; d < 3; d++) {
      engine.applyMove("p1", { x: basePos.x, y: basePos.y + 15.0, z: basePos.z }, 0, 0);
      engine.applyMove("p1", basePos, 0, 0);
    }

    const p1Hurt = engine.getSnapshot().critters.find((c) => c.id === "p1");
    expect(p1Hurt).toBeDefined();
    if (!p1Hurt) return;
    const hpBeforeHeal = p1Hurt.hp;
    expect(hpBeforeHeal).toBeLessThanOrEqual(p1Hurt.maxHp - 60);

    // Collect med_berry -> restores +55 HP (clamped to maxHp)
    const medEvs = advanceAndWalkTo(engine, "p1", { ...medPod.position });
    const medCollected = medEvs.find(
      (e) => e.type === "EVO_POD_COLLECTED" && e.podId === medPod.id,
    );
    expect(medCollected).toBeDefined();
    if (medCollected && medCollected.type === "EVO_POD_COLLECTED") {
      expect(medCollected.podKind).toBe("med_berry");
      expect(medCollected.healedHp).toBe(55);
      expect(medCollected.bonusGadget).toBeNull();
    }
    const p1AfterMed = engine.getSnapshot().critters.find((c) => c.id === "p1");
    expect(p1AfterMed?.hp).toBe(Math.min(p1Hurt.maxHp, hpBeforeHeal + 55));

    // Collect super_gadget -> grants +1 rare gadget charge + +25 Evo Charge
    const evoBeforeSuper = p1AfterMed?.evoCharge ?? 0;
    const superEvs = advanceAndWalkTo(engine, "p1", { ...superPod.position });
    const superCollected = superEvs.find(
      (e) => e.type === "EVO_POD_COLLECTED" && e.podId === superPod.id,
    );
    expect(superCollected).toBeDefined();
    const rarePool = new Set([
      "gravity_mine",
      "shock_magnet",
      "spore_burst",
      "burrow_bore",
    ]);
    if (superCollected && superCollected.type === "EVO_POD_COLLECTED") {
      expect(superCollected.podKind).toBe("super_gadget");
      expect(superCollected.bonusGadget).not.toBeNull();
      if (superCollected.bonusGadget) {
        expect(rarePool.has(superCollected.bonusGadget)).toBe(true);
      }
    }
    const bonusEvoFromOtherPods = superEvs.reduce((sum, ev) => {
      if (ev.type !== "EVO_POD_COLLECTED" || ev.podId === superPod.id) return sum;
      return sum + (ev.podKind === "evo_dna" ? 50 : ev.podKind === "super_gadget" ? 25 : 0);
    }, 0);
    const p1AfterSuper = engine.getSnapshot().critters.find((c) => c.id === "p1");
    expect(p1AfterSuper?.evoCharge).toBe(
      Math.min(100, evoBeforeSuper + bonusEvoFromOtherPods + 25),
    );
  });

  it("routes Spark Mine water plunges during Cycle 1 through Water Rescue (-35 HP) instead of instant KO", () => {
    const engine = new MatchEngine(
      makeBaseConfig({
        seed: 2027,
        theme: "emerald_spire",
      }),
    );

    const init = engine.getSnapshot();
    const mine = (init.hazards ?? []).find((h) => h.type === "spark_mine");
    expect(mine).toBeDefined();
    if (!mine) return;

    // Carve a deep ocean channel directly on the +X side of the Spark Mine so its knockback plunges p1 into water
    for (let dx = 2; dx <= 16; dx += 4) {
      for (let y = mine.position.y + 1; y >= 0; y -= 4) {
        engine.world.applyCarve({
          shape: "sphere",
          center: { x: mine.position.x + dx, y, z: mine.position.z },
          radius: 4.5,
        });
      }
    }

    // Approach from the +X side so knockback launches p1 straight into the carved ocean pit
    const triggerPos = {
      x: mine.position.x + 1.2,
      y: mine.position.y,
      z: mine.position.z,
    };
    const evs = advanceAndWalkTo(
      engine,
      "p1",
      triggerPos,
      16,
      (stepEvs) =>
        stepEvs.some(
          (e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "spark_mine",
        ),
    );

    expect(
      evs.some(
        (e) => e.type === "HAZARD_TRIGGERED" && e.hazardType === "spark_mine",
      ),
    ).toBe(true);
    const rescueEv = evs.find(
      (e) => e.type === "WATER_RESCUED" && e.playerId === "p1",
    );
    expect(rescueEv).toBeDefined();
    if (rescueEv && rescueEv.type === "WATER_RESCUED") {
      expect(rescueEv.damage).toBe(35);
    }

    const afterSnap = engine.getSnapshot();
    const p1After = afterSnap.critters.find((c) => c.id === "p1");
    expect(p1After).toBeDefined();
    if (p1After) {
      expect(p1After.alive).toBe(true);
      expect(p1After.hp).toBeGreaterThan(0);
      expect(p1After.position.y).toBeGreaterThan(afterSnap.waterLevel + 1.0);
    }
  });
});

function completeAllPendingDrafts(
  engine: MatchEngine,
  avoidAegis = false,
): void {
  const snap = engine.getSnapshot();
  for (const d of snap.pendingDrafts) {
    const choice = avoidAegis
      ? (d.options.find((opt) => opt !== "aegis_crest") ?? d.options[0])
      : d.options[0];
    if (choice) {
      engine.applyMutationPick(d.playerId, choice);
    }
  }
}

function eliminateCritterByVerticalDrops(
  engine: MatchEngine,
  playerId: string,
): void {
  const tickSec = engine.getSnapshot().mapScale === "grand" ? 43 : 36;
  for (let guard = 0; guard < 12; guard++) {
    const snap = engine.getSnapshot();
    if (snap.phase !== "ACTIVE") break;
    if (snap.activePlayerId === playerId) break;
    engine.tick(tickSec);
  }
  const target = engine.getSnapshot().critters.find((c) => c.id === playerId);
  if (!target || !target.alive) return;
  const base = { ...target.position };
  for (let drop = 0; drop < 45; drop++) {
    const cur = engine.getSnapshot().critters.find((c) => c.id === playerId);
    if (!cur || !cur.alive || engine.getSnapshot().phase !== "ACTIVE") {
      break;
    }
    engine.applyMove(playerId, { x: base.x, y: base.y + 15.0, z: base.z }, 0, 0);
    engine.applyMove(playerId, base, 0, 0);
  }
}

describe("Phase 1 Overhaul: 5-Round Persistent Map, Two-Stage Tide & Siege Coin Economy", () => {
  it("defaults to 5 rounds x 120s (2:00 Blitz), plays all 5 rounds across eliminations & mutual KOs, and crowns final champion on Round 5 (or Round 1 when maxRounds: 1)", () => {
    // Part A: Default 5-round FFA match plays through Rounds 1..5 even on elimination!
    const engine = new MatchEngine({
      roomCode: "ELIM",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 9101,
      players: [
        { id: "p1", name: "Milo", species: "mole", color: "#e67e22" },
        { id: "p2", name: "Remy", species: "norway_rat", color: "#3498db" },
      ],
    });

    const init = engine.getSnapshot();
    expect(init.maxRounds).toBe(5);
    expect(init.roundDurationSec).toBe(120);
    expect(init.roundDurationSec).toBe(DEFAULT_ROUND_DURATION_SEC);
    expect(init.roundTimeRemainingSec).toBe(DEFAULT_ROUND_DURATION_SEC);
    expect(init.round).toBe(1);

    // Eliminate p2 in Round 1 -> awards +2 pts to p1 and enters ROUND_DRAFT (NOT MATCH_OVER!)
    eliminateCritterByVerticalDrops(engine, "p2");
    const afterR1Elim = engine.getSnapshot();
    expect(afterR1Elim.phase).toBe("ROUND_DRAFT");
    expect(afterR1Elim.round).toBe(1);
    expect(afterR1Elim.scores.p1).toBe(2);
    expect(afterR1Elim.roundWinners).toEqual(["p1"]);
    expect(afterR1Elim.pendingDrafts.map((d) => d.playerId)).toEqual(["p1", "p2"]);

    // Both p1 and knocked-out p2 pick mutations -> Round 2 starts with BOTH critters respawned at full maxHp!
    completeAllPendingDrafts(engine, true);
    const r2Snap = engine.getSnapshot();
    expect(r2Snap.round).toBe(2);
    expect(r2Snap.phase).toBe("ACTIVE");
    expect(r2Snap.critters.every((c) => c.alive && c.hp === c.maxHp)).toBe(true);

    // Advance Rounds 2, 3, 4 by elimination (p2 wins R2 & R3 -> 4 pts; p1 wins R4 -> 4 pts) into Round 5!
    eliminateCritterByVerticalDrops(engine, "p1"); // p2 wins R2 (+2 -> 2)
    expect(engine.getSnapshot().phase).toBe("ROUND_DRAFT");
    completeAllPendingDrafts(engine, true);
    expect(engine.getSnapshot().round).toBe(3);

    eliminateCritterByVerticalDrops(engine, "p1"); // p2 wins R3 (+2 -> 4)
    expect(engine.getSnapshot().phase).toBe("ROUND_DRAFT");
    completeAllPendingDrafts(engine, true);
    expect(engine.getSnapshot().round).toBe(4);

    eliminateCritterByVerticalDrops(engine, "p2"); // p1 wins R4 (+2 -> 4)
    expect(engine.getSnapshot().phase).toBe("ROUND_DRAFT");
    completeAllPendingDrafts(engine, true);
    expect(engine.getSnapshot().round).toBe(5);
    expect(engine.getSnapshot().phase).toBe("ACTIVE");

    // Round 5 elimination: p1 wins R5 (+2 -> 6 vs 4) -> concludes in MATCH_OVER crowning overall champion!
    eliminateCritterByVerticalDrops(engine, "p2");
    const finalSnap = engine.getSnapshot();
    expect(finalSnap.phase).toBe("MATCH_OVER");
    expect(finalSnap.round).toBe(5);
    expect(finalSnap.activePlayerId).toBeNull();
    expect(finalSnap.phaseTimeRemainingSec).toBe(0);
    expect(finalSnap.winnerId).toBe("p1");
    expect(finalSnap.winnerTeam).toBeNull();
    expect(finalSnap.matchEndReason).toBe("elimination");
    expect(finalSnap.roundWinners).toEqual(["p1", "p2", "p2", "p1", "p1"]);

    // Part B: Explicit maxRounds: 1 FFA & 2v2 conclude immediately on elimination
    const singleRoundFfa = new MatchEngine({
      roomCode: "ONE1",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 9101,
      maxRounds: 1,
      players: [
        { id: "p1", name: "Milo", species: "mole", color: "#e67e22" },
        { id: "p2", name: "Remy", species: "norway_rat", color: "#3498db" },
      ],
    });
    eliminateCritterByVerticalDrops(singleRoundFfa, "p2");
    expect(singleRoundFfa.getSnapshot().phase).toBe("MATCH_OVER");
    expect(singleRoundFfa.getSnapshot().winnerId).toBe("p1");

    const teamEngine = new MatchEngine({
      roomCode: "TWOV",
      mode: "2v2",
      theme: "emerald_spire",
      seed: 9102,
      mapScale: "duel",
      maxRounds: 2,
      roundDurationSec: 300,
      players: [
        { id: "a1", name: "Alpha", species: "mole", team: "A", color: "#e67e22" },
        { id: "b1", name: "Bravo", species: "norway_rat", team: "B", color: "#3498db" },
        { id: "a2", name: "Atlas", species: "badger", team: "A", color: "#f39c12" },
        { id: "b2", name: "Bolt", species: "glider_squirrel", team: "B", color: "#2980b9" },
      ],
    });

    // Round 1 clock expires -> ROUND_DRAFT -> Round 2 (final round since maxRounds: 2)
    teamEngine.tick(300);
    expect(teamEngine.getSnapshot().phase).toBe("ROUND_DRAFT");
    completeAllPendingDrafts(teamEngine, true);
    expect(teamEngine.getSnapshot().round).toBe(2);
    expect(teamEngine.getSnapshot().phase).toBe("ACTIVE");

    // Eliminate both Team B critters in final Round 2 -> Team A championship victory!
    eliminateCritterByVerticalDrops(teamEngine, "b1");
    expect(teamEngine.getSnapshot().phase).toBe("ACTIVE");
    eliminateCritterByVerticalDrops(teamEngine, "b2");
    const teamFinal = teamEngine.getSnapshot();
    expect(teamFinal.phase).toBe("MATCH_OVER");
    expect(teamFinal.round).toBe(2);
    expect(teamFinal.activePlayerId).toBeNull();
    expect(teamFinal.winnerId).toBeNull();
    expect(teamFinal.winnerTeam).toBe("A");
    expect(teamFinal.matchEndReason).toBe("elimination");

    // Part C: Round 1 simultaneous 0-survivor KO in a 5-round match enters ROUND_DRAFT & respawns everyone in Round 2!
    const mutualEngine = new MatchEngine({
      roomCode: "MKO1",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 9502,
      maxRounds: 5,
      roundDurationSec: 3600,
      players: [
        { id: "p1", name: "Milo", species: "mole", color: "#e67e22" },
        { id: "p2", name: "Remy", species: "norway_rat", color: "#3498db" },
      ],
    });
    const chipLow = (eng: MatchEngine, id: string): void => {
      for (let g = 0; g < 6 && eng.getSnapshot().activePlayerId !== id; g++) {
        eng.tick(36);
      }
      const c = eng.getSnapshot().critters.find((x) => x.id === id);
      if (!c) return;
      const base = { ...c.position };
      for (let d = 0; d < 12; d++) {
        const cur = eng.getSnapshot().critters.find((x) => x.id === id);
        if (!cur || !cur.alive || cur.hp <= 20) break;
        eng.applyMove(id, { x: base.x, y: base.y + 15.0, z: base.z }, 0, 0);
        eng.applyMove(id, base, 0, 0);
      }
    };
    const p2MutRef = mutualEngine.getSnapshot().critters.find((c) => c.id === "p2");
    expect(p2MutRef).toBeDefined();
    if (p2MutRef) {
      const inwardSign = p2MutRef.position.x < mutualEngine.world.centerX ? 1 : -1;
      advanceAndWalkTo(
        mutualEngine,
        "p1",
        {
          x: p2MutRef.position.x + inwardSign * 1.2,
          y: p2MutRef.position.y,
          z: p2MutRef.position.z,
        },
        12,
      );
    }
    chipLow(mutualEngine, "p1");
    chipLow(mutualEngine, "p2");
    for (let g = 0; g < 6 && mutualEngine.getSnapshot().activePlayerId !== "p1"; g++) {
      mutualEngine.tick(36);
    }
    mutualEngine.applyFire("p1", {
      gadgetId: "gale_mortar",
      direction: { x: 0, y: -1, z: 0 },
      power: 0.25,
    });
    mutualEngine.completeResolving();
    const mutualDraftSnap = mutualEngine.getSnapshot();
    expect(mutualDraftSnap.phase).toBe("ROUND_DRAFT");
    expect(mutualDraftSnap.round).toBe(1);
    // p1 scored 1 KO against p2 on the mutual blast, so p1 wins Round 1 by most KOs
    expect(mutualDraftSnap.roundWinners).toEqual(["p1"]);
    expect(mutualDraftSnap.pendingDrafts.map((d) => d.playerId)).toEqual(["p1", "p2"]);

    completeAllPendingDrafts(mutualEngine, true);
    const mutualR2 = mutualEngine.getSnapshot();
    expect(mutualR2.round).toBe(2);
    expect(mutualR2.phase).toBe("ACTIVE");
    expect(mutualR2.critters.every((c) => c.alive && c.hp === c.maxHp)).toBe(true);
  });

  it("respawns ALL critters (including knocked-out players) with full stats.maxHp across Rounds 1 -> 2 -> 3 while keeping mutations, loadouts, coins & scores", () => {
    const engine = new MatchEngine({
      roomCode: "PHPR",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 9108,
      mapScale: "duel",
      roundDurationSec: 300,
      players: [
        {
          id: "p1",
          name: "Milo",
          species: "mole",
          color: "#e67e22",
          startingLoadout: ["gale_mortar", "quake_club", "vine_grapple"],
        },
        {
          id: "p2",
          name: "Remy",
          species: "norway_rat",
          color: "#3498db",
          startingLoadout: ["gale_mortar", "mend_brew"],
        },
        {
          id: "p3",
          name: "Bram",
          species: "badger",
          color: "#2ecc71",
        },
      ],
    });

    // Damage p1 by 50 HP via 2 vertical fall drops
    const p1Start = engine.getSnapshot().critters.find((c) => c.id === "p1");
    expect(p1Start).toBeDefined();
    if (!p1Start) return;
    const p1Base = { ...p1Start.position };
    for (let d = 0; d < 2; d++) {
      engine.applyMove("p1", { x: p1Base.x, y: p1Base.y + 15.0, z: p1Base.z }, 0, 0);
      engine.applyMove("p1", p1Base, 0, 0);
    }
    expect(engine.getSnapshot().critters.find((c) => c.id === "p1")?.hp).toBe(
      p1Start.maxHp - 50,
    );

    // Eliminate p3 in Round 1 -> 2 critters remain alive, so Round 1 continues
    eliminateCritterByVerticalDrops(engine, "p3");
    const preR1End = engine.getSnapshot();
    expect(preR1End.phase).toBe("ACTIVE");
    expect(preR1End.round).toBe(1);
    expect(preR1End.critters.find((c) => c.id === "p3")?.alive).toBe(false);
    expect(preR1End.critters.find((c) => c.id === "p3")?.hp).toBe(0);

    // Expire Round 1 clock -> ROUND_DRAFT for ALL 3 critters (including knocked-out p3!)
    const r1TimeUpEvs = engine.tick(300);
    expect(
      r1TimeUpEvs.some(
        (e) => e.type === "ROUND_ENDED" && e.round === 1 && e.winnerLabel === "Draw",
      ),
    ).toBe(true);
    const r1DraftSnap = engine.getSnapshot();
    expect(r1DraftSnap.phase).toBe("ROUND_DRAFT");
    expect(r1DraftSnap.pendingDrafts.map((d) => d.playerId)).toEqual([
      "p1",
      "p2",
      "p3",
    ]);

    completeAllPendingDrafts(engine);
    const r2Snap = engine.getSnapshot();
    expect(r2Snap.round).toBe(2);
    expect(r2Snap.phase).toBe("ACTIVE");

    // ALL 3 critters respawn on dry ground with full stats.maxHp, 100 stamina, and equipped Round 1 mutations!
    for (const c of r2Snap.critters) {
      expect(c.alive).toBe(true);
      expect(c.hp).toBe(c.maxHp);
      expect(c.moveStamina).toBe(100);
      expect(c.position.y).toBeGreaterThan(r2Snap.waterLevel + 0.5);
      expect(Object.keys(c.equipped)).toHaveLength(1);
    }
    expect(r2Snap.critters.find((c) => c.id === "p2")?.gadgetCharges.mend_brew).toBe(2);

    // Verify all 3 critters (p1, p2, AND respawned p3) rotate into active turns in Round 2!
    const activeTurnIds = new Set<string>();
    for (let t = 0; t < 4; t++) {
      const curActive = engine.getSnapshot().activePlayerId;
      if (curActive) {
        activeTurnIds.add(curActive);
      }
      engine.tick(36);
    }
    expect(activeTurnIds).toEqual(new Set(["p1", "p2", "p3"]));

    // Expire Round 2 clock -> ROUND_DRAFT for all 3 -> Round 3 stacks 2nd hardpoint mutation & full maxHp!
    engine.tick(300);
    expect(engine.getSnapshot().phase).toBe("ROUND_DRAFT");
    expect(engine.getSnapshot().pendingDrafts.map((d) => d.playerId)).toEqual([
      "p1",
      "p2",
      "p3",
    ]);
    completeAllPendingDrafts(engine);

    const r3Snap = engine.getSnapshot();
    expect(r3Snap.round).toBe(3);
    expect(r3Snap.phase).toBe("ACTIVE");
    for (const c of r3Snap.critters) {
      expect(c.alive).toBe(true);
      expect(c.hp).toBe(c.maxHp);
      expect(Object.keys(c.equipped).length).toBeGreaterThanOrEqual(1);
    }
  });

  it("persists carved craters and cumulative carveLog across rounds while respawning all critters at full stats.maxHp and fresh hazards on dry ground", () => {
    const engine = new MatchEngine({
      roomCode: "PERS",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 8202,
      roundDurationSec: 300,
      players: [
        { id: "p1", name: "Milo", species: "mole", color: "#e67e22" },
        { id: "p2", name: "Remy", species: "norway_rat", color: "#3498db" },
      ],
    });

    const p1R1 = engine.getSnapshot().critters.find((c) => c.id === "p1");
    expect(p1R1).toBeDefined();
    if (!p1R1) return;

    // Sample a solid subterranean point directly beneath p1's spawn ledge
    const rockPoint = {
      x: p1R1.position.x,
      y: p1R1.position.y - 1.0,
      z: p1R1.position.z,
    };
    expect(engine.world.isSolid(rockPoint.x, rockPoint.y, rockPoint.z)).toBe(
      true,
    );

    // Carve a crater in Round 1 (p1 takes self-blast damage)
    const fireEvsR1 = engine.applyFire("p1", {
      gadgetId: "gale_mortar",
      direction: { x: 0, y: -1, z: 0 },
      power: 0.25,
    });
    expect(fireEvsR1.some((e) => e.type === "TERRAIN_CARVED")).toBe(true);
    engine.completeResolving();

    const afterCarveR1 = engine.getSnapshot();
    const carveCountR1 = afterCarveR1.carveLog.length;
    expect(carveCountR1).toBeGreaterThanOrEqual(1);
    expect(engine.world.isSolid(rockPoint.x, rockPoint.y, rockPoint.z)).toBe(
      false,
    );
    const p1HpEndR1 = afterCarveR1.critters.find((c) => c.id === "p1")?.hp ?? 0;
    const p1MaxHpEndR1 =
      afterCarveR1.critters.find((c) => c.id === "p1")?.maxHp ?? 0;
    expect(p1HpEndR1).toBeGreaterThan(0);
    expect(p1HpEndR1).toBeLessThan(p1MaxHpEndR1);

    // Finish Round 1 via time-up draw -> Round 2
    engine.tick(300);
    expect(engine.getSnapshot().phase).toBe("ROUND_DRAFT");
    completeAllPendingDrafts(engine);

    const r2Snap = engine.getSnapshot();
    expect(r2Snap.round).toBe(2);
    expect(r2Snap.phase).toBe("ACTIVE");
    // Crater from Round 1 MUST remain carved air in Round 2 and carveLog stays cumulative!
    expect(engine.world.isSolid(rockPoint.x, rockPoint.y, rockPoint.z)).toBe(
      false,
    );
    expect(r2Snap.carveLog.length).toBe(carveCountR1);
    expect(r2Snap.carveLog).toEqual(afterCarveR1.carveLog);

    // All critters respawn safely above water restored to full stats.maxHp!
    const p1R2 = r2Snap.critters.find((c) => c.id === "p1");
    const p2R2 = r2Snap.critters.find((c) => c.id === "p2");
    expect(p1R2?.alive).toBe(true);
    expect(p2R2?.alive).toBe(true);
    if (p1R2 && p2R2) {
      expect(p1R2.hp).toBe(p1R2.maxHp);
      expect(p2R2.hp).toBe(p2R2.maxHp);
      expect(p1R2.position.y).toBeGreaterThan(r2Snap.waterLevel + 0.5);
      expect(p2R2.position.y).toBeGreaterThan(r2Snap.waterLevel + 0.5);
    }
    const r2Hazards = r2Snap.hazards ?? [];
    expect(r2Hazards.length).toBeGreaterThan(0);
    expect(
      r2Hazards.every((h) => h.active && h.position.y > r2Snap.waterLevel + 0.5),
    ).toBe(true);

    // Carving again in Round 2 appends to cumulative carveLog
    const activeR2 = r2Snap.activePlayerId;
    expect(activeR2).not.toBeNull();
    if (activeR2) {
      engine.applyFire(activeR2, {
        gadgetId: "gale_mortar",
        direction: { x: 0, y: -1, z: 0 },
        power: 0.25,
      });
      expect(engine.getSnapshot().carveLog.length).toBeGreaterThan(
        carveCountR1,
      );
    }
  });

  it("executes Round 5 Two-Stage Tide (60s warning creep + lethal water) and FINAL_FLOOD ocean deluge on 0:00 and simultaneous KO", () => {
    // Part A: Round 5 Stage 1 warning creep -> 0:00 Stage 2 FINAL_FLOOD
    const engine = new MatchEngine({
      roomCode: "TIDE",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 9501,
      floodDurationSec: 6.0,
      players: [
        { id: "p1", name: "Milo", species: "mole", color: "#e67e22" },
        { id: "p2", name: "Remy", species: "norway_rat", color: "#3498db" },
      ],
    });

    // Advance Rounds 1..4 via time-up draws to reach Round 5
    for (let r = 1; r <= 4; r++) {
      engine.tick(DEFAULT_ROUND_DURATION_SEC);
      completeAllPendingDrafts(engine, true);
    }
    expect(engine.getSnapshot().round).toBe(5);
    expect(engine.getSnapshot().waterLevel).toBe(1.5);

    // Tick down to 60s remaining (Stage 1 warning begins) -> water still at 1.5m
    engine.tick(DEFAULT_ROUND_DURATION_SEC - 60);
    expect(engine.getSnapshot().roundTimeRemainingSec).toBe(60);
    expect(engine.getSnapshot().waterLevel).toBe(1.5);

    // Tick 30s into Stage 1 warning -> water creeps +1.25m to 2.75m and emits WATER_ROSE
    const stage1Evs = engine.tick(30);
    expect(engine.getSnapshot().roundTimeRemainingSec).toBe(30);
    expect(engine.getSnapshot().waterLevel).toBeCloseTo(2.75, 2);
    expect(stage1Evs.some((e) => e.type === "WATER_ROSE")).toBe(true);

    // Tick final 30s to 0:00 -> triggers FINAL_FLOOD (Stage 2)
    const floodStartEvs = engine.tick(30);
    expect(floodStartEvs.some((e) => e.type === "FINAL_FLOOD_STARTED")).toBe(
      true,
    );
    const floodStartSnap = engine.getSnapshot();
    expect(floodStartSnap.phase).toBe("FINAL_FLOOD");
    expect(floodStartSnap.activePlayerId).toBeNull();
    expect(floodStartSnap.floodTargetWaterLevel).not.toBeNull();
    expect(floodStartSnap.floodTargetWaterLevel ?? 0).toBeGreaterThan(
      engine.world.getHighestSolidY(),
    );

    // Tick through FINAL_FLOOD in 0.5s increments -> engulfs every critter and ends in flood_draw
    const engulfedIds = new Set<string>();
    let sawMatchEnded = false;
    for (let step = 0; step < 20; step++) {
      const evs = engine.tick(0.5);
      for (const ev of evs) {
        if (ev.type === "CRITTER_ENGULFED") {
          engulfedIds.add(ev.playerId);
        }
        if (ev.type === "MATCH_ENDED") {
          sawMatchEnded = true;
        }
      }
      if (engine.getSnapshot().phase === "MATCH_OVER") {
        break;
      }
    }

    const endSnap = engine.getSnapshot();
    expect(engulfedIds).toEqual(new Set(["p1", "p2"]));
    expect(sawMatchEnded).toBe(true);
    expect(endSnap.phase).toBe("MATCH_OVER");
    expect(endSnap.waterLevel).toBeGreaterThan(engine.world.getHighestSolidY());
    expect(endSnap.critters.every((c) => !c.alive && c.hp === 0)).toBe(true);
    expect(endSnap.winnerId).toBeNull();
    expect(endSnap.winnerTeam).toBeNull();
    expect(endSnap.matchEndReason).toBe("flood_draw");

    // Part B: Stage 1 water plunge is lethal (no parachute) & simultaneous KO in final round triggers FINAL_FLOOD
    const simEngine = new MatchEngine({
      roomCode: "SIMK",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 9502,
      maxRounds: 1,
      roundDurationSec: 300,
      floodDurationSec: 4.0,
      players: [
        { id: "p1", name: "Milo", species: "mole", color: "#e67e22" },
        { id: "p2", name: "Remy", species: "norway_rat", color: "#3498db" },
      ],
    });

    // Verify Stage 1 warning water plunge is lethal (no WATER_RESCUED)
    const lethalCheck = new MatchEngine({
      roomCode: "LETH",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 9502,
      maxRounds: 1,
      roundDurationSec: 300,
      players: [
        { id: "p1", name: "Milo", species: "mole", color: "#e67e22" },
        { id: "p2", name: "Remy", species: "norway_rat", color: "#3498db" },
      ],
    });
    lethalCheck.tick(260); // 40s left -> inside final 60s Stage 1 warning
    const activeLethal = lethalCheck.getSnapshot().activePlayerId;
    expect(activeLethal).not.toBeNull();
    if (activeLethal) {
      const c = lethalCheck
        .getSnapshot()
        .critters.find((x) => x.id === activeLethal);
      if (c) {
        const plungeEvs = lethalCheck.applyMove(
          activeLethal,
          {
            x: c.position.x,
            y: lethalCheck.getSnapshot().waterLevel - 0.3,
            z: c.position.z,
          },
          0,
          0,
        );
        expect(plungeEvs.some((e) => e.type === "WATER_RESCUED")).toBe(false);
        expect(
          lethalCheck
            .getSnapshot()
            .critters.find((x) => x.id === activeLethal)?.alive,
        ).toBe(false);
      }
    }

    // Simultaneous KO on final round: chip both critters down to <= 20 HP, stand adjacent, fire straight down
    const chipToLowHp = (eng: MatchEngine, id: string): void => {
      for (
        let g = 0;
        g < 6 && eng.getSnapshot().activePlayerId !== id;
        g++
      ) {
        eng.tick(36);
      }
      const c = eng.getSnapshot().critters.find((x) => x.id === id);
      if (!c) return;
      const base = { ...c.position };
      for (let d = 0; d < 12; d++) {
        const cur = eng.getSnapshot().critters.find((x) => x.id === id);
        if (!cur || !cur.alive || cur.hp <= 20) break;
        eng.applyMove(id, { x: base.x, y: base.y + 15.0, z: base.z }, 0, 0);
        eng.applyMove(id, base, 0, 0);
      }
    };

    // Move p1 next to p2 first, then chip both to <= 20 HP and blast both at once
    const p2Ref = simEngine.getSnapshot().critters.find((c) => c.id === "p2");
    expect(p2Ref).toBeDefined();
    if (p2Ref) {
      const inwardSign = p2Ref.position.x < simEngine.world.centerX ? 1 : -1;
      const adj = {
        x: p2Ref.position.x + inwardSign * 1.2,
        y: p2Ref.position.y,
        z: p2Ref.position.z,
      };
      advanceAndWalkTo(simEngine, "p1", adj, 12);
    }
    chipToLowHp(simEngine, "p1");
    chipToLowHp(simEngine, "p2");
    for (
      let g = 0;
      g < 6 && simEngine.getSnapshot().activePlayerId !== "p1";
      g++
    ) {
      simEngine.tick(36);
    }
    simEngine.applyFire("p1", {
      gadgetId: "gale_mortar",
      direction: { x: 0, y: -1, z: 0 },
      power: 0.25,
    });
    const simResolveEvs = simEngine.completeResolving();
    expect(simResolveEvs.some((e) => e.type === "FINAL_FLOOD_STARTED")).toBe(
      true,
    );
    expect(simEngine.getSnapshot().phase).toBe("FINAL_FLOOD");
    simEngine.tick(4.5);
    const simEnd = simEngine.getSnapshot();
    expect(simEnd.phase).toBe("MATCH_OVER");
    // Even after the flood engulfs the whole island, p1 has 1 KO vs p2's 0 KOs -> p1 wins!
    expect(simEnd.winnerId).toBe("p1");
    expect(simEnd.winnerTeam).toBeNull();
    expect(simEnd.matchEndReason).toBe("flood_ko");
  });

  it("enforces 10-ability Siege Coin economy, mend_brew +45 HP non-turn-ending heal, anytime armory buys/refills/50% trade-in swaps, and persistent free per-round refills", () => {
    // Part A: Starting loadout budget enforcement, mend_brew, and rival-turn open-slot purchase
    const engine = new MatchEngine({
      roomCode: "SHOP",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 9601,
      players: [
        {
          id: "p1",
          name: "Alchemist",
          species: "mole",
          // 25 + 30 + 40 = 95 <= 100; seeker_firefly (70) exceeds remaining 5 -> rejected
          startingLoadout: [
            "quake_club",
            "vine_grapple",
            "mend_brew",
            "seeker_firefly",
          ],
        },
        {
          id: "p2",
          name: "Merchant",
          species: "norway_rat",
        },
      ],
    });

    const init = engine.getSnapshot();
    const p1Init = init.critters.find((c) => c.id === "p1");
    const p2Init = init.critters.find((c) => c.id === "p2");
    expect(p1Init?.loadout).toEqual([
      "gale_mortar",
      "quake_club",
      "vine_grapple",
      "mend_brew",
    ]);
    expect(p1Init?.coins).toBe(5);
    expect(p1Init?.gadgetCharges.mend_brew).toBe(2);
    expect(p1Init?.gadgetCharges.seeker_firefly).toBe(0);
    expect(p2Init?.loadout).toEqual([
      "gale_mortar",
      "quake_club",
      "vine_grapple",
    ]);
    expect(p2Init?.coins).toBe(45);

    // mend_brew at full HP is rejected without spending charge
    expect(
      engine.applyUtility("p1", {
        gadgetId: "mend_brew",
        direction: { x: 1, y: 0, z: 0 },
      }),
    ).toHaveLength(0);
    expect(
      engine.getSnapshot().critters.find((c) => c.id === "p1")?.gadgetCharges
        .mend_brew,
    ).toBe(2);

    // Hurt p1 by 25 HP -> mend_brew heals +25 (clamped to maxHp), stays ACTIVE!
    if (!p1Init) return;
    const base = { ...p1Init.position };
    engine.applyMove("p1", { x: base.x, y: base.y + 15.0, z: base.z }, 0, 0);
    engine.applyMove("p1", base, 0, 0);
    expect(engine.getSnapshot().critters.find((c) => c.id === "p1")?.hp).toBe(
      p1Init.maxHp - 25,
    );

    const heal1Evs = engine.applyUtility("p1", {
      gadgetId: "mend_brew",
      direction: { x: 1, y: 0, z: 0 },
    });
    expect(heal1Evs).toEqual([
      {
        type: "ABILITY_HEALED",
        playerId: "p1",
        amount: 25,
        newHp: p1Init.maxHp,
      },
    ]);
    expect(engine.getSnapshot().phase).toBe("ACTIVE");
    expect(engine.getSnapshot().activePlayerId).toBe("p1");
    expect(
      engine.getSnapshot().critters.find((c) => c.id === "p1")?.gadgetCharges
        .mend_brew,
    ).toBe(1);

    // Hurt p1 by 50 HP -> mend_brew heals exact +45 HP, stays ACTIVE, charges -> 0
    for (let d = 0; d < 2; d++) {
      engine.applyMove("p1", { x: base.x, y: base.y + 15.0, z: base.z }, 0, 0);
      engine.applyMove("p1", base, 0, 0);
    }
    const heal2Evs = engine.applyUtility("p1", {
      gadgetId: "mend_brew",
      direction: { x: 1, y: 0, z: 0 },
    });
    expect(heal2Evs).toEqual([
      {
        type: "ABILITY_HEALED",
        playerId: "p1",
        amount: 45,
        newHp: p1Init.maxHp - 5,
      },
    ]);
    expect(engine.getSnapshot().phase).toBe("ACTIVE");
    expect(
      engine.getSnapshot().critters.find((c) => c.id === "p1")?.gadgetCharges
        .mend_brew,
    ).toBe(0);
    // 0 charges left -> rejected
    expect(
      engine.applyUtility("p1", {
        gadgetId: "mend_brew",
        direction: { x: 1, y: 0, z: 0 },
      }),
    ).toHaveLength(0);

    // Anytime Armory: WHILE IT IS STILL p1's TURN, p2 buys into an open slot and fails overspend
    expect(engine.getSnapshot().activePlayerId).toBe("p1");
    expect(engine.applyBuyAbility("p2", "seeker_firefly")).toHaveLength(0); // 70 > 45
    const buyOpenEvs = engine.applyBuyAbility("p2", "mend_brew"); // 40 <= 45
    expect(buyOpenEvs).toEqual([
      {
        type: "ABILITY_PURCHASED",
        playerId: "p2",
        gadgetId: "mend_brew",
        isRefill: false,
        replacedGadgetId: null,
        cost: 40,
        refund: 0,
        newBalance: 5,
      },
    ]);
    const p2AfterOpen = engine
      .getSnapshot()
      .critters.find((c) => c.id === "p2");
    expect(p2AfterOpen?.loadout).toContain("mend_brew");
    expect(p2AfterOpen?.gadgetCharges.mend_brew).toBe(2);

    // Coin awards on Evo Pod (+25), enemy damage, and enemy KO (+40)
    const coinEngine = new MatchEngine({
      roomCode: "COIN",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 9602,
      roundDurationSec: 3600,
      players: [
        { id: "p1", name: "Hunter", species: "mole" },
        { id: "p2", name: "Prey", species: "norway_rat" },
      ],
    });
    // Spawn Pod on Turn 2 and collect with p1 (+25 Siege Coins)
    coinEngine.tick(36);
    const pod = coinEngine.getSnapshot().evoPods[0];
    expect(pod).toBeDefined();
    if (pod) {
      const coinsBeforePod =
        coinEngine.getSnapshot().critters.find((c) => c.id === "p1")?.coins ??
        0;
      const podEvs = advanceAndWalkTo(coinEngine, "p1", { ...pod.position });
      expect(
        podEvs.some(
          (e) =>
            e.type === "COINS_EARNED" &&
            e.playerId === "p1" &&
            e.amount === 25 &&
            e.reason === "pod_collected",
        ),
      ).toBe(true);
      expect(
        coinEngine.getSnapshot().critters.find((c) => c.id === "p1")?.coins,
      ).toBeGreaterThanOrEqual(coinsBeforePod + 25);
    }

    // Chip p2 low so p1's Quake Club deals damage AND scores enemy KO -> enemy_damage + enemy_ko (+40) coins!
    for (
      let g = 0;
      g < 6 && coinEngine.getSnapshot().activePlayerId !== "p2";
      g++
    ) {
      coinEngine.tick(36);
    }
    const p2Target = coinEngine
      .getSnapshot()
      .critters.find((c) => c.id === "p2");
    if (p2Target) {
      const p2Base = { ...p2Target.position };
      for (let d = 0; d < 12; d++) {
        const cur = coinEngine
          .getSnapshot()
          .critters.find((c) => c.id === "p2");
        if (!cur || !cur.alive || cur.hp <= 15) break;
        coinEngine.applyMove(
          "p2",
          { x: p2Base.x, y: p2Base.y + 15.0, z: p2Base.z },
          0,
          0,
        );
        coinEngine.applyMove("p2", p2Base, 0, 0);
      }
      const inwardSign =
        p2Target.position.x < coinEngine.world.centerX ? 1 : -1;
      advanceAndWalkTo(
        coinEngine,
        "p1",
        {
          x: p2Target.position.x + inwardSign * 1.3,
          y: p2Target.position.y,
          z: p2Target.position.z,
        },
        20,
      );
      for (
        let g = 0;
        g < 6 && coinEngine.getSnapshot().activePlayerId !== "p1";
        g++
      ) {
        coinEngine.tick(36);
      }
      const p1Att = coinEngine
        .getSnapshot()
        .critters.find((c) => c.id === "p1");
      const p2Def = coinEngine
        .getSnapshot()
        .critters.find((c) => c.id === "p2");
      if (p1Att && p2Def) {
        const koFireEvs = coinEngine.applyFire("p1", {
          gadgetId: "quake_club",
          direction: {
            x: p2Def.position.x - p1Att.position.x || 1,
            y: 0.05,
            z: p2Def.position.z - p1Att.position.z,
          },
          power: 1.0,
        });
        expect(
          koFireEvs.some(
            (e) =>
              e.type === "COINS_EARNED" &&
              e.playerId === "p1" &&
              e.reason === "enemy_damage",
          ),
        ).toBe(true);
        expect(
          koFireEvs.some(
            (e) =>
              e.type === "COINS_EARNED" &&
              e.playerId === "p1" &&
              e.amount === 40 &&
              e.reason === "enemy_ko",
          ),
        ).toBe(true);
      }
    }

    // Part B: Full 6-slot mid-round refill, 50% Trade-In Swap, gale_mortar protection & persistent free per-round refills
    const shopEngine = new MatchEngine({
      roomCode: "SWAP",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 9603,
      startingCoins: 300,
      players: [
        { id: "p1", name: "Host", species: "mole" },
        { id: "p2", name: "Shopper", species: "badger" },
      ],
    });
    // p2 starts with default kit (55 spent -> 245 coins left), activePlayerId is p1
    expect(shopEngine.getSnapshot().activePlayerId).toBe("p1");
    expect(
      shopEngine.getSnapshot().critters.find((c) => c.id === "p2")?.coins,
    ).toBe(245);

    // Fill slots 4, 5, 6 during p1's turn (40 + 35 + 50 = 125 -> 120 coins left)
    expect(shopEngine.applyBuyAbility("p2", "mend_brew")).toHaveLength(1);
    expect(shopEngine.applyBuyAbility("p2", "prism_wall")).toHaveLength(1);
    expect(shopEngine.applyBuyAbility("p2", "spore_burst")).toHaveLength(1);
    const p2Full = shopEngine
      .getSnapshot()
      .critters.find((c) => c.id === "p2");
    expect(p2Full?.loadout).toEqual([
      "gale_mortar",
      "quake_club",
      "vine_grapple",
      "mend_brew",
      "prism_wall",
      "spore_burst",
    ]);
    expect(p2Full?.coins).toBe(120);

    // Mid-round charge refill on owned mend_brew (refillCost 25 -> 95 coins, charges 2 -> 4)
    const refillEvs = shopEngine.applyBuyAbility("p2", "mend_brew");
    expect(refillEvs).toEqual([
      {
        type: "ABILITY_PURCHASED",
        playerId: "p2",
        gadgetId: "mend_brew",
        isRefill: true,
        replacedGadgetId: null,
        cost: 25,
        refund: 0,
        newBalance: 95,
      },
    ]);
    expect(
      shopEngine.getSnapshot().critters.find((c) => c.id === "p2")
        ?.gadgetCharges.mend_brew,
    ).toBe(4);

    // Reject 7th ability without replaceGadgetId AND reject replacing gale_mortar
    expect(shopEngine.applyBuyAbility("p2", "seeker_firefly")).toHaveLength(0);
    expect(
      shopEngine.applyBuyAbility("p2", "seeker_firefly", "gale_mortar"),
    ).toHaveLength(0);

    // 50% Trade-In Swap: spore_burst (50 -> 25 refund) for seeker_firefly (70 -> net 45, balance 95 -> 50)
    const swapEvs = shopEngine.applyBuyAbility(
      "p2",
      "seeker_firefly",
      "spore_burst",
    );
    expect(swapEvs).toEqual([
      {
        type: "ABILITY_PURCHASED",
        playerId: "p2",
        gadgetId: "seeker_firefly",
        isRefill: false,
        replacedGadgetId: "spore_burst",
        cost: 45,
        refund: 25,
        newBalance: 50,
      },
    ]);
    const p2Swapped = shopEngine
      .getSnapshot()
      .critters.find((c) => c.id === "p2");
    expect(p2Swapped?.loadout).toEqual([
      "gale_mortar",
      "quake_club",
      "vine_grapple",
      "mend_brew",
      "prism_wall",
      "seeker_firefly",
    ]);
    expect(p2Swapped?.gadgetCharges.spore_burst).toBe(0);
    expect(p2Swapped?.gadgetCharges.seeker_firefly).toBe(1);

    // Spend p2's vine_grapple charge on p2's turn, then advance Round 1 -> Round 2
    shopEngine.tick(36);
    expect(shopEngine.getSnapshot().activePlayerId).toBe("p2");
    const p2Turn = shopEngine
      .getSnapshot()
      .critters.find((c) => c.id === "p2");
    if (p2Turn) {
      shopEngine.applyUtility("p2", {
        gadgetId: "vine_grapple",
        direction: { x: 1, y: 0.2, z: 0 },
        target: {
          x: p2Turn.position.x + 2.0,
          y: p2Turn.position.y + 0.5,
          z: p2Turn.position.z,
        },
      });
      expect(
        shopEngine.getSnapshot().critters.find((c) => c.id === "p2")
          ?.gadgetCharges.vine_grapple,
      ).toBe(5);
    }

    // Time-up Round 1 -> Round 2: Persistent loadout + unspent coins (+35 stipend) + FREE charge refills!
    shopEngine.tick(300);
    completeAllPendingDrafts(shopEngine);
    const r2P2 = shopEngine
      .getSnapshot()
      .critters.find((c) => c.id === "p2");
    expect(shopEngine.getSnapshot().round).toBe(2);
    expect(r2P2?.loadout).toEqual([
      "gale_mortar",
      "quake_club",
      "vine_grapple",
      "mend_brew",
      "prism_wall",
      "seeker_firefly",
    ]);
    expect(r2P2?.coins).toBe(85); // 50 unspent + 35 stipend
    expect(r2P2?.gadgetCharges.vine_grapple).toBe(6);
    expect(r2P2?.gadgetCharges.mend_brew).toBe(2);
    expect(r2P2?.gadgetCharges.seeker_firefly).toBe(1);
    expect(r2P2?.gadgetCharges.spore_burst).toBe(0);
  });

  it("deploys Prism Wall into MatchState, intercepts enemy mortar with zero damage/carve, shatters cleanly, and lets the follow-up shot through", () => {
    const engine = new MatchEngine(
      makeBaseConfig({
        seed: 1234,
        roundDurationSec: 3600,
        players: [
          {
            id: "p1",
            name: "ShieldMole",
            species: "mole",
            startingLoadout: ["gale_mortar", "prism_wall"],
          },
          {
            id: "p2",
            name: "MortarRat",
            species: "norway_rat",
            startingLoadout: ["gale_mortar"],
          },
        ],
      }),
    );

    const initSnap = engine.getSnapshot();
    const p1Init = initSnap.critters.find((c) => c.id === "p1");
    expect(p1Init).toBeDefined();
    if (!p1Init) return;

    // Pick a flat, unobstructed shooter spot ~6.0m from p1 on the same basin
    let shooterSpot: { x: number; y: number; z: number } | null = null;
    for (let i = 0; i < 16; i++) {
      const ang = (i * Math.PI * 2) / 16;
      const sx = p1Init.position.x + Math.cos(ang) * 6.0;
      const sz = p1Init.position.z + Math.sin(ang) * 6.0;
      const sy = engine.world.getSurfaceY(sx, sz);
      if (sy === null || Math.abs(sy - p1Init.position.y) > 1.0) continue;
      const wx = p1Init.position.x + Math.cos(ang) * 2.4;
      const wz = p1Init.position.z + Math.sin(ang) * 2.4;
      const wy = engine.world.getSurfaceY(wx, wz);
      if (wy === null || Math.abs(wy - p1Init.position.y) > 1.0) continue;
      if (
        engine.world.hasDirectLineOfSight(
          p1Init.position,
          { x: sx, y: sy, z: sz },
          0.7,
        )
      ) {
        shooterSpot = { x: sx, y: sy, z: sz };
        break;
      }
    }
    expect(shooterSpot).not.toBeNull();
    if (!shooterSpot) return;

    // Walk p2 to shooterSpot, then cycle back to p1's ACTIVE turn
    advanceAndWalkTo(engine, "p2", shooterSpot, 40);
    for (
      let g = 0;
      g < 8 && engine.getSnapshot().activePlayerId !== "p1";
      g++
    ) {
      engine.tick(36);
    }
    expect(engine.getSnapshot().activePlayerId).toBe("p1");

    const p1Now = engine.getSnapshot().critters.find((c) => c.id === "p1");
    const p2Now = engine.getSnapshot().critters.find((c) => c.id === "p2");
    expect(p1Now?.alive).toBe(true);
    expect(p2Now?.alive).toBe(true);
    if (!p1Now || !p2Now) return;

    // p1 deploys Prism Wall facing p2 (non-turn-ending utility)
    const deployEvents = engine.applyUtility("p1", {
      gadgetId: "prism_wall",
      direction: {
        x: p2Now.position.x - p1Now.position.x,
        y: 0,
        z: p2Now.position.z - p1Now.position.z,
      },
    });
    const deployedEv = deployEvents.find(
      (e) => e.type === "PRISM_WALL_DEPLOYED",
    );
    expect(deployedEv).toBeDefined();
    expect(engine.getSnapshot().phase).toBe("ACTIVE");
    const deployedWalls = engine.getSnapshot().prismWalls ?? [];
    expect(deployedWalls).toHaveLength(1);
    const activeWall = deployedWalls[0];
    expect(activeWall).toBeDefined();
    if (!activeWall) return;
    expect(activeWall.ownerId).toBe("p1");
    expect(activeWall.active).toBe(true);

    // End p1's turn -> p2 becomes ACTIVE while wall remains active
    engine.tick(36);
    expect(engine.getSnapshot().activePlayerId).toBe("p2");
    expect(engine.getSnapshot().prismWalls).toHaveLength(1);

    const p1HpBefore =
      engine.getSnapshot().critters.find((c) => c.id === "p1")?.hp ?? 0;
    const carvesBefore = engine.getSnapshot().carveLog.length;
    const aimDir = {
      x: p1Now.position.x - p2Now.position.x,
      y: p1Now.position.y - p2Now.position.y + 1.1,
      z: p1Now.position.z - p2Now.position.z,
    };

    // Shot #1: intercepted by Prism Wall -> 0 damage, 0 carve, wall shatters!
    const blockedEvents = engine.applyFire("p2", {
      gadgetId: "gale_mortar",
      direction: aimDir,
      power: 0.6,
    });
    const shatterEv = blockedEvents.find(
      (e) => e.type === "PRISM_WALL_SHATTERED",
    );
    expect(shatterEv).toBeDefined();
    if (shatterEv && shatterEv.type === "PRISM_WALL_SHATTERED") {
      expect(shatterEv.wallId).toBe(activeWall.id);
    }
    const shot1Ev = blockedEvents.find((e) => e.type === "SHOT_RESOLVED");
    expect(shot1Ev).toBeDefined();
    if (shot1Ev && shot1Ev.type === "SHOT_RESOLVED") {
      expect(shot1Ev.simulation.shatteredPrismWallIds).toEqual([activeWall.id]);
      expect(shot1Ev.simulation.carveOps).toHaveLength(0);
      expect(shot1Ev.simulation.hits).toHaveLength(0);
    }

    const afterBlockSnap = engine.getSnapshot();
    expect(
      afterBlockSnap.critters.find((c) => c.id === "p1")?.hp,
    ).toBe(p1HpBefore);
    expect(afterBlockSnap.carveLog.length).toBe(carvesBefore);
    expect(afterBlockSnap.prismWalls).toHaveLength(0);

    // Complete p2's turn and skip p1's turn -> p2 fires exact same shot again!
    engine.completeResolving();
    if (engine.getSnapshot().phase === "RETREAT") {
      engine.tick(6.1);
    }
    for (
      let g = 0;
      g < 6 && engine.getSnapshot().activePlayerId !== "p2";
      g++
    ) {
      engine.tick(36);
    }
    expect(engine.getSnapshot().activePlayerId).toBe("p2");

    // Shot #2: wall is gone -> hits p1 and carves terrain cleanly!
    const followUpEvents = engine.applyFire("p2", {
      gadgetId: "gale_mortar",
      direction: aimDir,
      power: 0.6,
    });
    expect(
      followUpEvents.some((e) => e.type === "PRISM_WALL_SHATTERED"),
    ).toBe(false);
    const afterFollowUpSnap = engine.getSnapshot();
    expect(afterFollowUpSnap.carveLog.length).toBeGreaterThan(carvesBefore);
    expect(
      afterFollowUpSnap.critters.find((c) => c.id === "p1")?.hp ?? p1HpBefore,
    ).toBeLessThan(p1HpBefore);
  });

  it("allows owner one-way fire & aim arc through own Prism Wall, keeps bot preUtilities+fire intact, and blocks max-speed Grand tailwind shots without tunneling", () => {
    // 1. Caster deploys Prism Wall directly in front of them, fires straight through it to damage rival
    const engine = new MatchEngine(
      makeBaseConfig({
        seed: 77,
        theme: "emerald_spire",
        roundDurationSec: 3600,
        players: [
          {
            id: "p1",
            name: "ShieldMole",
            species: "mole",
            team: 0,
            isBot: false,
            color: "#e67e22",
            startingLoadout: ["gale_mortar", "prism_wall"],
          },
          {
            id: "p2",
            name: "RivalRat",
            species: "norway_rat",
            team: 1,
            isBot: false,
            color: "#3498db",
            startingLoadout: ["gale_mortar"],
          },
        ],
      }),
    );

    const p1Init = engine.getSnapshot().critters.find((c) => c.id === "p1");
    expect(p1Init).toBeDefined();
    if (!p1Init) return;

    let rivalSpot: { x: number; y: number; z: number } | null = null;
    let bestInlandDist = Infinity;
    for (let i = 0; i < 16; i++) {
      const ang = (i * Math.PI * 2) / 16;
      const sx = p1Init.position.x + Math.cos(ang) * 6.0;
      const sz = p1Init.position.z + Math.sin(ang) * 6.0;
      const sy = engine.world.getSurfaceY(sx, sz);
      if (sy === null || Math.abs(sy - p1Init.position.y) > 1.0) continue;
      const wx = p1Init.position.x + Math.cos(ang) * 2.4;
      const wz = p1Init.position.z + Math.sin(ang) * 2.4;
      const wy = engine.world.getSurfaceY(wx, wz);
      if (wy === null || Math.abs(wy - p1Init.position.y) > 1.0) continue;
      if (
        engine.world.hasDirectLineOfSight(
          p1Init.position,
          { x: sx, y: sy, z: sz },
          0.7,
        )
      ) {
        const distToCenter = Math.hypot(
          sx - engine.world.centerX,
          sz - engine.world.centerZ,
        );
        if (distToCenter < bestInlandDist) {
          bestInlandDist = distToCenter;
          rivalSpot = { x: sx, y: sy, z: sz };
        }
      }
    }
    expect(rivalSpot).not.toBeNull();
    if (!rivalSpot) return;

    advanceAndWalkTo(engine, "p2", rivalSpot, 40);
    for (
      let g = 0;
      g < 8 && engine.getSnapshot().activePlayerId !== "p1";
      g++
    ) {
      engine.tick(36);
    }
    expect(engine.getSnapshot().activePlayerId).toBe("p1");

    const p1Now = engine.getSnapshot().critters.find((c) => c.id === "p1");
    const p2Now = engine.getSnapshot().critters.find((c) => c.id === "p2");
    expect(p1Now?.alive).toBe(true);
    expect(p2Now?.alive).toBe(true);
    if (!p1Now || !p2Now) return;

    const toRival = {
      x: p2Now.position.x - p1Now.position.x,
      y: 0,
      z: p2Now.position.z - p1Now.position.z,
    };
    engine.applyUtility("p1", {
      gadgetId: "prism_wall",
      direction: toRival,
    });
    const wallsAfterDeploy = engine.getSnapshot().prismWalls ?? [];
    expect(wallsAfterDeploy).toHaveLength(1);
    const ownWall = wallsAfterDeploy[0];
    expect(ownWall?.ownerId).toBe("p1");
    if (!ownWall) return;

    // Verify sampleAimArc passes through own wall for p1, but stops on p1's wall for p2
    const p1AimDir = {
      x: p2Now.position.x - p1Now.position.x,
      y: p2Now.position.y - p1Now.position.y + 1.1,
      z: p2Now.position.z - p1Now.position.z,
    };
    const ownArc = sampleAimArc(
      engine.world,
      {
        gadgetId: "gale_mortar",
        origin: { x: p1Now.position.x, y: p1Now.position.y + 0.6, z: p1Now.position.z },
        direction: p1AimDir,
        power: 0.45,
      },
      engine.getSnapshot().wind,
      false,
      wallsAfterDeploy,
      "p1",
    );
    const ownArcEnd = ownArc[ownArc.length - 1];
    expect(ownArcEnd).toBeDefined();
    if (ownArcEnd) {
      const distFromP1 = Math.hypot(
        ownArcEnd.x - p1Now.position.x,
        ownArcEnd.z - p1Now.position.z,
      );
      expect(distFromP1).toBeGreaterThan(3.5);
    }

    const rivalAimDir = {
      x: p1Now.position.x - p2Now.position.x,
      y: p1Now.position.y - p2Now.position.y + 1.1,
      z: p1Now.position.z - p2Now.position.z,
    };
    const enemyArc = sampleAimArc(
      engine.world,
      {
        gadgetId: "gale_mortar",
        origin: { x: p2Now.position.x, y: p2Now.position.y + 0.6, z: p2Now.position.z },
        direction: rivalAimDir,
        power: 0.6,
      },
      engine.getSnapshot().wind,
      false,
      wallsAfterDeploy,
      "p2",
    );
    const enemyArcEnd = enemyArc[enemyArc.length - 1];
    expect(enemyArcEnd).toBeDefined();
    if (enemyArcEnd) {
      const distToWall = Math.hypot(
        enemyArcEnd.x - ownWall.position.x,
        enemyArcEnd.z - ownWall.position.z,
      );
      expect(distToWall).toBeLessThan(1.8);
    }

    // p1 fires gale_mortar directly through own Prism Wall -> wall stays intact & p2 takes damage!
    const p2HpBefore = p2Now.hp;
    const ownerShotEvents = engine.applyFire("p1", {
      gadgetId: "gale_mortar",
      direction: p1AimDir,
      power: 0.23,
    });
    expect(
      ownerShotEvents.some((e) => e.type === "PRISM_WALL_SHATTERED"),
    ).toBe(false);
    const afterOwnerShot = engine.getSnapshot();
    expect(afterOwnerShot.prismWalls).toHaveLength(1);
    expect(afterOwnerShot.prismWalls?.[0]?.id).toBe(ownWall.id);
    expect(
      afterOwnerShot.critters.find((c) => c.id === "p2")?.hp ?? p2HpBefore,
    ).toBeLessThan(p2HpBefore);

    // Complete p1's turn -> p2 fires return shot and is intercepted by p1's still-standing wall!
    engine.completeResolving();
    if (engine.getSnapshot().phase === "RETREAT") {
      engine.tick(6.1);
    }
    expect(engine.getSnapshot().activePlayerId).toBe("p2");

    const preReturnSnap = engine.getSnapshot();
    const p2Current = preReturnSnap.critters.find((c) => c.id === "p2");
    expect(p2Current?.alive).toBe(true);
    if (!p2Current) return;

    const p1HpBeforeReturn =
      preReturnSnap.critters.find((c) => c.id === "p1")?.hp ?? 0;
    const carvesBeforeReturn = preReturnSnap.carveLog.length;
    const retOrigin = {
      x: p2Current.position.x,
      y: p2Current.position.y + 0.6,
      z: p2Current.position.z,
    };
    const retTarget = {
      x: ownWall.position.x,
      y: ownWall.position.y + ownWall.height * 0.5,
      z: ownWall.position.z,
    };
    const retSol = solveBallisticAim(engine.world, {
      origin: retOrigin,
      target: retTarget,
      gadgetId: "gale_mortar",
      wind: preReturnSnap.wind,
      arcMode: "direct",
      waterLevel: preReturnSnap.waterLevel,
      prismWalls: preReturnSnap.prismWalls,
      shooterId: "p2",
      allowFallbackArcMode: true,
    });
    const retCosP = Math.cos(retSol.pitch);
    const returnAimDir = {
      x: Math.sin(retSol.yaw) * retCosP,
      y: Math.sin(retSol.pitch),
      z: Math.cos(retSol.yaw) * retCosP,
    };

    const returnEvents = engine.applyFire("p2", {
      gadgetId: "gale_mortar",
      direction: returnAimDir,
      power: retSol.power,
    });
    expect(
      returnEvents.some((e) => e.type === "PRISM_WALL_SHATTERED"),
    ).toBe(true);
    const afterReturn = engine.getSnapshot();
    expect(afterReturn.critters.find((c) => c.id === "p1")?.hp).toBe(
      p1HpBeforeReturn,
    );
    expect(afterReturn.carveLog.length).toBe(carvesBeforeReturn);
    expect(afterReturn.prismWalls).toHaveLength(0);

    // 2. Executing planBotTurn's preUtilities (mend_brew + prism_wall) + applyFire never self-shatters
    const botEngine = new MatchEngine(
      makeBaseConfig({
        seed: 77,
        theme: "emerald_spire",
        roundDurationSec: 3600,
        players: [
          {
            id: "bot-1",
            name: "Bramble (Bot)",
            species: "badger",
            team: 0,
            isBot: true,
            color: "#22c55e",
            startingLoadout: ["gale_mortar", "mend_brew", "prism_wall"],
          },
          {
            id: "human-1",
            name: "TargetRat",
            species: "norway_rat",
            team: 1,
            isBot: false,
            color: "#3498db",
            startingLoadout: ["gale_mortar"],
          },
        ],
      }),
    );

    const botInit = botEngine.getSnapshot().critters.find((c) => c.id === "bot-1");
    expect(botInit).toBeDefined();
    if (!botInit) return;

    // Walk human-1 into unobstructed LOS of bot-1
    let humanSpot: { x: number; y: number; z: number } | null = null;
    for (let i = 0; i < 16; i++) {
      const ang = (i * Math.PI * 2) / 16;
      const sx = botInit.position.x + Math.cos(ang) * 7.5;
      const sz = botInit.position.z + Math.sin(ang) * 7.5;
      const sy = botEngine.world.getSurfaceY(sx, sz);
      if (sy === null || Math.abs(sy - botInit.position.y) > 1.2) continue;
      if (
        botEngine.world.hasDirectLineOfSight(
          botInit.position,
          { x: sx, y: sy, z: sz },
          1.1,
        )
      ) {
        humanSpot = { x: sx, y: sy, z: sz };
        break;
      }
    }
    expect(humanSpot).not.toBeNull();
    if (!humanSpot) return;

    advanceAndWalkTo(botEngine, "human-1", humanSpot, 40);
    for (
      let g = 0;
      g < 8 && botEngine.getSnapshot().activePlayerId !== "bot-1";
      g++
    ) {
      botEngine.tick(36);
    }
    expect(botEngine.getSnapshot().activePlayerId).toBe("bot-1");

    // Chip bot-1 down to <= 65% HP via vertical drops so planBotTurn queues both mend_brew & prism_wall
    const botBase = botEngine.getSnapshot().critters.find((c) => c.id === "bot-1");
    expect(botBase).toBeDefined();
    if (!botBase) return;
    const basePos = { ...botBase.position };
    for (let d = 0; d < 6; d++) {
      const cur = botEngine.getSnapshot().critters.find((c) => c.id === "bot-1");
      if (!cur || cur.hp <= cur.maxHp * 0.62) break;
      botEngine.applyMove("bot-1", { x: basePos.x, y: basePos.y + 15.0, z: basePos.z }, 0, 0);
      botEngine.applyMove("bot-1", basePos, 0, 0);
    }

    const botSnapBefore = botEngine.getSnapshot();
    const botBefore = botSnapBefore.critters.find((c) => c.id === "bot-1");
    expect(botBefore).toBeDefined();
    if (!botBefore) return;
    expect(botBefore.hp).toBeLessThanOrEqual(botBefore.maxHp * 0.65);

    const botPlan = planBotTurn(botSnapBefore, botEngine.world, "bot-1");
    expect(botPlan.preUtilities?.map((u) => u.gadgetId)).toEqual([
      "mend_brew",
      "prism_wall",
    ]);

    botEngine.applyMove("bot-1", botPlan.moveTarget, 0, 0);
    for (const util of botPlan.preUtilities ?? []) {
      botEngine.applyUtility("bot-1", util);
    }
    expect(botEngine.getSnapshot().prismWalls).toHaveLength(1);

    const botFireEvents = botEngine.applyFire("bot-1", {
      gadgetId: botPlan.gadgetId,
      direction: botPlan.direction,
      power: botPlan.power,
      ...(botPlan.droneTarget ? { droneTarget: botPlan.droneTarget } : {}),
    });
    expect(
      botFireEvents.some((e) => e.type === "PRISM_WALL_SHATTERED"),
    ).toBe(false);
    expect(botEngine.getSnapshot().prismWalls).toHaveLength(1);
    expect(botEngine.getSnapshot().prismWalls?.[0]?.ownerId).toBe("bot-1");

    // 3. Max Grand launch speed (42 m/s) + strong tailwind (>48 m/s -> >1.2m/step): zero tunneling!
    const grandWorld = new SdfWorld(77, "emerald_spire", "grand");
    const grandCenterY = grandWorld.worldHeight * 0.85;
    const shieldedPos = {
      x: grandWorld.centerX + 12.0,
      y: grandCenterY,
      z: grandWorld.centerZ,
    };
    const shooterPos = {
      x: grandWorld.centerX - 12.0,
      y: grandCenterY,
      z: grandWorld.centerZ,
    };
    const grandWall = {
      id: "grand-wall-1",
      ownerId: "p1",
      position: {
        x: shieldedPos.x - 2.4,
        y: shieldedPos.y - 0.5,
        z: shieldedPos.z,
      },
      normal: { x: -1, y: 0, z: 0 },
      width: 3.4,
      height: 2.8,
      active: true,
    };
    const shieldedCritter = makeDummyCritter({
      id: "p1",
      position: shieldedPos,
      hp: 240,
      maxHp: 240,
    });
    const highSpeedSim = simulateShot(
      grandWorld,
      [shieldedCritter],
      {
        shooterId: "p2",
        gadgetId: "gale_mortar",
        origin: { x: shooterPos.x, y: shooterPos.y + 0.6, z: shooterPos.z },
        direction: { x: 0.99, y: 0.14, z: 0 },
        power: 1.0,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 14.0, y: 0, z: 0 },
      1.5,
      [grandWall],
    );
    expect(highSpeedSim.shatteredPrismWallIds).toEqual(["grand-wall-1"]);
    expect(highSpeedSim.hits).toHaveLength(0);
    expect(highSpeedSim.carveOps).toHaveLength(0);
    const interceptImpact = highSpeedSim.impacts[0];
    expect(interceptImpact).toBeDefined();
    if (interceptImpact) {
      expect(
        Math.abs(interceptImpact.position.x - grandWall.position.x),
      ).toBeLessThanOrEqual(0.45 + 1e-4);
    }
  });

  it("plans tactical bot mend_brew, prism_wall, shock_magnet, and gravity_mine actions only when owned", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (!sp) return;

    // Place enemy 10m outward at matching elevation near a cliff dropoff with clean unobstructed LOS
    let enemyPos: { x: number; y: number; z: number } | null = null;
    for (let i = 0; i < 24; i++) {
      const ang = (i * Math.PI * 2) / 24;
      const ex = sp.x + Math.cos(ang) * 10.0;
      const ez = sp.z + Math.sin(ang) * 10.0;
      const cand = { x: ex, y: sp.y, z: ez };
      const hasDrop =
        world.getSurfaceY(ex + 3.5, ez) === null ||
        world.getSurfaceY(ex - 3.5, ez) === null ||
        world.getSurfaceY(ex, ez + 3.5) === null ||
        world.getSurfaceY(ex, ez - 3.5) === null;
      if (hasDrop && world.hasDirectLineOfSight(sp, cand, 1.1)) {
        enemyPos = cand;
        break;
      }
    }
    expect(enemyPos).not.toBeNull();
    if (!enemyPos) return;

    const makeState = (
      botOverrides: Partial<CritterState>,
      enemyOverrides?: Partial<CritterState>,
    ) => {
      const bot = makeDummyCritter({
        id: "bot-1",
        isBot: true,
        position: { ...sp },
        moveStamina: 0,
        hp: 120,
        maxHp: 240,
        ...botOverrides,
      });
      const enemy = makeDummyCritter({
        id: "enemy-1",
        position: { ...enemyPos },
        hp: 200,
        maxHp: 240,
        ...enemyOverrides,
      });
      return {
        matchId: "bot-test",
        roomCode: "BOTT",
        seed: 42,
        theme: "emerald_spire" as const,
        mode: "ffa" as const,
        mapScale: "duel" as const,
        phase: "ACTIVE" as const,
        round: 1,
        maxRounds: 5,
        turnNumber: 1,
        activeCritterId: bot.id,
        activePlayerId: bot.id,
        phaseTimerMs: 28000,
        phaseTimeRemainingSec: 28,
        roundTimeRemainingSec: 300,
        roundDurationSec: 300,
        waterLevel: 1.5,
        floodTargetWaterLevel: null,
        matchEndReason: null,
        wind: { x: 0, y: 0, z: 0 },
        critters: [bot, enemy],
        evoPods: [],
        hazards: [],
        prismWalls: [],
        pendingDrafts: [],
        carveLog: [],
        scores: { "bot-1": 0, "enemy-1": 0 },
        teamScores: { A: 0, B: 0 },
        winnerId: null,
        winnerTeam: null,
        roundWinners: [],
      };
    };

    // 1. Damaged bot with mend_brew + prism_wall + shock_magnet queues both preUtilities and fires shock_magnet
    const shockState = makeState({
      loadout: ["gale_mortar", "mend_brew", "prism_wall", "shock_magnet"],
      gadgetCharges: makeGadgetCharges({
        gale_mortar: null,
        quake_club: 0,
        vine_grapple: 0,
        spore_burst: 0,
        burrow_bore: 0,
        seeker_firefly: 0,
        gravity_mine: 0,
        prism_wall: 2,
        shock_magnet: 2,
        mend_brew: 2,
      }),
    });
    const shockPlan = planBotTurn(shockState, world, "bot-1");
    expect(shockPlan.preUtilities?.map((u) => u.gadgetId)).toEqual([
      "mend_brew",
      "prism_wall",
    ]);
    expect(shockPlan.gadgetId).toBe("shock_magnet");

    // 2. Bot with gravity_mine (and no shock_magnet) targeting low-ledge enemy fires gravity_mine
    const gravityState = makeState({
      hp: 240,
      maxHp: 240,
      loadout: ["gale_mortar", "gravity_mine"],
      gadgetCharges: makeGadgetCharges({
        gale_mortar: null,
        quake_club: 0,
        vine_grapple: 0,
        spore_burst: 0,
        burrow_bore: 0,
        seeker_firefly: 0,
        gravity_mine: 2,
        prism_wall: 0,
        shock_magnet: 0,
        mend_brew: 0,
      }),
    });
    const gravityPlan = planBotTurn(gravityState, world, "bot-1");
    expect(gravityPlan.preUtilities).toBeUndefined();
    expect(gravityPlan.gadgetId).toBe("gravity_mine");

    // 3. Bot without shock_magnet/gravity_mine in loadout never fires unowned gadgets
    const starterState = makeState({
      loadout: ["gale_mortar"],
      gadgetCharges: makeGadgetCharges({
        gale_mortar: null,
        quake_club: 0,
        vine_grapple: 0,
        spore_burst: 0,
        burrow_bore: 0,
        seeker_firefly: 0,
        gravity_mine: 2,
        prism_wall: 2,
        shock_magnet: 2,
        mend_brew: 2,
      }),
    });
    const starterPlan = planBotTurn(starterState, world, "bot-1");
    expect(starterPlan.preUtilities).toBeUndefined();
    expect(starterPlan.gadgetId).toBe("gale_mortar");
  });

  it("matches exact brute-force trilinear surface heights in SdfWorld.getSurfaceY across all 4 themes", () => {
    const referenceGetSurfaceY = (
      world: SdfWorld,
      x: number,
      z: number,
    ): number | null => {
      const { ny, voxelSize: vs } = world.dims;
      const step = vs * 0.5;
      const maxY = (ny - 2) * vs;
      const minY = vs;
      let prevY = maxY;
      let prevVal = world.sample(x, prevY, z);
      for (let y = maxY - step; y >= minY; y -= step) {
        const currVal = world.sample(x, y, z);
        if (prevVal >= 0 && currVal < 0) {
          let lo = y;
          let hi = prevY;
          for (let iter = 0; iter < 4; iter++) {
            const mid = (lo + hi) * 0.5;
            if (world.sample(x, mid, z) < 0) {
              lo = mid;
            } else {
              hi = mid;
            }
          }
          return (lo + hi) * 0.5;
        }
        prevY = y;
        prevVal = currVal;
      }
      return null;
    };

    const themes = [
      "emerald_spire",
      "canyon_arch",
      "twin_pillars",
      "mountain_spine",
    ] as const;

    for (const theme of themes) {
      const world = new SdfWorld(777, theme, "duel");
      // Also apply a crater carve near center to test carved columns too
      world.applyCarve({
        center: { x: world.centerX + 4.2, y: 12.0, z: world.centerZ - 3.1 },
        radius: 3.4,
        shape: "sphere",
      });

      let solidChecks = 0;
      let airChecks = 0;
      for (let x = -1.0; x <= world.worldWidth + 1.0; x += 3.35) {
        for (let z = -1.0; z <= world.worldDepth + 1.0; z += 3.35) {
          const fastY = world.getSurfaceY(x, z);
          const refY = referenceGetSurfaceY(world, x, z);
          expect(fastY).toBe(refY);
          if (fastY !== null) {
            solidChecks += 1;
          } else {
            airChecks += 1;
          }
        }
      }
      expect(solidChecks).toBeGreaterThan(20);
      expect(airChecks).toBeGreaterThan(20);
    }
  });

  it("Review Focus #5 (Gale Scatter 6m cone): applies smooth falloff at 5.0m, misses 4.5m off-axis, blocks behind solid wall >2.0m, and keeps close <=2.8m thorns", () => {
    expect(GALE_SCATTER_REACH).toBe(6.0);
    expect(GALE_SCATTER_CONE_MIN_DOT).toBe(0.85);

    const world = new SdfWorld(55, "emerald_spire");

    // Find a level solid stretch with unobstructed air at +0.5m height over 5.5m
    let basePos: { x: number; y: number; z: number } | null = null;
    let aimDir: { x: number; y: number; z: number } | null = null;
    for (let x = 14; x <= 46 && !basePos; x += 2) {
      for (let z = 14; z <= 46 && !basePos; z += 2) {
        const y0 = world.getSurfaceY(x, z);
        if (y0 === null || y0 < 4) continue;
        for (let a = 0; a < 8; a++) {
          const ang = (a * Math.PI) / 4;
          const dx = Math.cos(ang);
          const dz = Math.sin(ang);
          const yClose = world.getSurfaceY(x + dx * 2.0, z + dz * 2.0);
          const yFar = world.getSurfaceY(x + dx * 5.0, z + dz * 5.0);
          const yBeyond = world.getSurfaceY(x + dx * 7.5, z + dz * 7.5);
          if (
            yClose === null ||
            yFar === null ||
            yBeyond === null ||
            Math.abs(yClose - y0) > 1.0 ||
            Math.abs(yFar - y0) > 1.0 ||
            Math.abs(yBeyond - y0) > 1.5
          ) {
            continue;
          }
          let clear = true;
          for (let s = 0.5; s <= 5.5; s += 0.5) {
            if (world.isSolid(x + dx * s, y0 + 0.65, z + dz * s)) {
              clear = false;
              break;
            }
          }
          if (clear) {
            basePos = { x, y: y0, z };
            aimDir = { x: dx, y: 0, z: dz };
            break;
          }
        }
      }
    }
    expect(basePos).not.toBeNull();
    expect(aimDir).not.toBeNull();
    if (!basePos || !aimDir) return;

    const origin = { x: basePos.x, y: basePos.y + 0.5, z: basePos.z };
    const attacker = makeDummyCritter({
      id: "attacker",
      species: "norway_rat",
      position: { ...basePos },
      hp: 200,
      maxHp: 200,
    });

    // 1. Compare close (2.0m, full damage/kb) vs far (5.0m inside cone, smooth falloff)
    const closePos = {
      x: basePos.x + aimDir.x * 2.0,
      y: world.getSurfaceY(basePos.x + aimDir.x * 2.0, basePos.z + aimDir.z * 2.0) ?? basePos.y,
      z: basePos.z + aimDir.z * 2.0,
    };
    const farPos = {
      x: basePos.x + aimDir.x * 5.0,
      y: world.getSurfaceY(basePos.x + aimDir.x * 5.0, basePos.z + aimDir.z * 5.0) ?? basePos.y,
      z: basePos.z + aimDir.z * 5.0,
    };
    // Off-axis enemy at 4.5m rotated 45 deg (dot ~= 0.707 < 0.85)
    const cos45 = Math.SQRT1_2;
    const offDirX = aimDir.x * cos45 - aimDir.z * cos45;
    const offDirZ = aimDir.x * cos45 + aimDir.z * cos45;
    const offPos = {
      x: basePos.x + offDirX * 4.5,
      y: basePos.y,
      z: basePos.z + offDirZ * 4.5,
    };

    const enemyClose = makeDummyCritter({
      id: "close",
      species: "norway_rat",
      position: closePos,
      hp: 200,
      maxHp: 200,
      equipped: { legs: "spring_paws" },
    });
    const enemyFar = makeDummyCritter({
      id: "far",
      species: "norway_rat",
      position: farPos,
      hp: 200,
      maxHp: 200,
      equipped: { legs: "spring_paws" },
    });
    const enemyOffAxis = makeDummyCritter({
      id: "off-axis",
      species: "norway_rat",
      position: offPos,
      hp: 200,
      maxHp: 200,
    });

    const closeSim = simulateShot(
      world,
      [attacker, enemyClose],
      {
        shooterId: "attacker",
        gadgetId: "quake_club",
        origin,
        direction: aimDir,
        power: 1.0,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const farAndOffSim = simulateShot(
      world,
      [attacker, enemyFar, enemyOffAxis],
      {
        shooterId: "attacker",
        gadgetId: "quake_club",
        origin,
        direction: aimDir,
        power: 1.0,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );

    const closeHit = closeSim.hits.find((h) => h.critterId === "close");
    const farHit = farAndOffSim.hits.find((h) => h.critterId === "far");
    const offHit = farAndOffSim.hits.find((h) => h.critterId === "off-axis");

    expect(closeHit).toBeDefined();
    expect(farHit).toBeDefined();
    expect(offHit).toBeUndefined();
    if (closeHit && farHit) {
      expect(farHit.damage).toBeGreaterThan(0);
      expect(farHit.damage).toBeLessThan(closeHit.damage);
      const closeKb = Math.hypot(
        closeHit.knockbackVelocity.x,
        closeHit.knockbackVelocity.y,
        closeHit.knockbackVelocity.z,
      );
      const farKb = Math.hypot(
        farHit.knockbackVelocity.x,
        farHit.knockbackVelocity.y,
        farHit.knockbackVelocity.z,
      );
      expect(farKb).toBeGreaterThan(0);
      expect(farKb).toBeLessThan(closeKb);
    }

    // 2. Solid terrain wall occlusion blocks Gale Scatter beyond 2.0m
    const centerSurf = world.getSurfaceY(world.centerX, world.centerZ);
    expect(centerSurf).not.toBeNull();
    if (centerSurf !== null) {
      const wallY = Math.max(3.0, centerSurf - 2.5);
      expect(world.isSolid(world.centerX, wallY, world.centerZ)).toBe(true);
      const wallAttacker = makeDummyCritter({
        id: "wall-att",
        position: { x: world.centerX - 2.2, y: wallY - 0.5, z: world.centerZ },
      });
      const wallTarget = makeDummyCritter({
        id: "behind-wall",
        position: { x: world.centerX + 2.2, y: wallY - 0.5, z: world.centerZ },
      });
      const wallSim = simulateShot(
        world,
        [wallAttacker, wallTarget],
        {
          shooterId: "wall-att",
          gadgetId: "quake_club",
          origin: { x: world.centerX - 2.2, y: wallY, z: world.centerZ },
          direction: { x: 1, y: 0, z: 0 },
          power: 1.0,
          species: "norway_rat",
          equipped: {},
          apex: null,
        },
        { x: 0, y: 0, z: 0 },
        1.5,
      );
      expect(wallSim.hits.find((h) => h.critterId === "behind-wall")).toBeUndefined();
    }

    // 3. Close-range (<= 2.8m) still triggers bramble_shell meleeThorns; far-range (5.0m) does NOT
    const thornyClose = makeDummyCritter({
      id: "thorny-close",
      species: "norway_rat",
      position: closePos,
      equipped: { back: "bramble_shell" },
    });
    const closeThornSim = simulateShot(
      world,
      [attacker, thornyClose],
      {
        shooterId: "attacker",
        gadgetId: "quake_club",
        origin,
        direction: aimDir,
        power: 1.0,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const attackerCloseThorns = closeThornSim.hits.find(
      (h) => h.critterId === "attacker",
    );
    expect(attackerCloseThorns?.damage).toBe(15);

    const thornyFar = makeDummyCritter({
      id: "thorny-far",
      species: "norway_rat",
      position: farPos,
      equipped: { back: "bramble_shell" },
    });
    const farThornSim = simulateShot(
      world,
      [attacker, thornyFar],
      {
        shooterId: "attacker",
        gadgetId: "quake_club",
        origin,
        direction: aimDir,
        power: 1.0,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    expect(farThornSim.hits.find((h) => h.critterId === "thorny-far")).toBeDefined();
    expect(farThornSim.hits.find((h) => h.critterId === "attacker")).toBeUndefined();
  });

  it("Review Focus #3 (Vine Grapple pod-pull & sampleGrappleTarget): direction-only pod pull emits isPodPull without moving critter, rappel works without pod, and sampleGrappleTarget detects pods & cliffs", () => {
    // 1. sampleGrappleTarget unit checks: pods (isPod: true), occluded pod ignored, cliffs (isPod: false)
    const world = new SdfWorld(42, "emerald_spire");
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (!sp) return;

    const previewOrigin = { x: sp.x, y: sp.y + 0.6, z: sp.z };
    // Aim slightly upward into clear sky along outward radial where no rock exists for 8m
    const outX = sp.x - world.centerX;
    const outZ = sp.z - world.centerZ;
    const outLen = Math.hypot(outX, outZ) || 1;
    const skyDir = {
      x: (outX / outLen) * 0.8,
      y: 0.6,
      z: (outZ / outLen) * 0.8,
    };
    const syntheticPod: EvoPodState = {
      id: "pod-preview-1",
      position: {
        x: previewOrigin.x + skyDir.x * 7.0,
        y: previewOrigin.y + skyDir.y * 7.0,
        z: previewOrigin.z + skyDir.z * 7.0,
      },
      collected: false,
      spawnedAtTurn: 1,
      parachuting: false,
    };
    const podPreview = sampleGrappleTarget(
      world,
      previewOrigin,
      skyDir,
      18,
      1.5,
      [syntheticPod],
    );
    expect(podPreview).not.toBeNull();
    expect(podPreview?.isPod).toBe(true);
    expect(podPreview?.target).toEqual(syntheticPod.position);

    // Occluded pod behind solid center spire must NOT return isPod: true
    const spireSurf = world.getSurfaceY(world.centerX, world.centerZ);
    expect(spireSurf).not.toBeNull();
    if (spireSurf !== null) {
      const wallY = Math.max(3.0, spireSurf - 2.5);
      expect(world.isSolid(world.centerX, wallY, world.centerZ)).toBe(true);
      const occludedPod: EvoPodState = {
        id: "pod-occluded",
        position: { x: world.centerX + 3.5, y: wallY, z: world.centerZ },
        collected: false,
        spawnedAtTurn: 1,
        parachuting: false,
      };
      const blockedPreview = sampleGrappleTarget(
        world,
        { x: world.centerX - 3.5, y: wallY, z: world.centerZ },
        { x: 1, y: 0, z: 0 },
        18,
        1.5,
        [occludedPod],
      );
      expect(blockedPreview).not.toBeNull();
      expect(blockedPreview?.isPod).toBe(false);
    }

    // Cliff / terrain preview without pods returns isPod: false
    const cliffPreview = sampleGrappleTarget(
      world,
      previewOrigin,
      { x: -(outX / outLen) * 0.85, y: -0.35, z: -(outZ / outLen) * 0.85 },
      18,
      1.5,
      [],
    );
    expect(cliffPreview).not.toBeNull();
    expect(cliffPreview?.isPod).toBe(false);

    // 2. MatchEngine direction-only vine_grapple aimed at an uncollected Evo Pod emits isPodPull: true & leaves critter stationary
    const engine = new MatchEngine(makeBaseConfig({ seed: 42 }));
    engine.tick(36); // Turn 2 spawns Pod #1
    const snapWithPod = engine.getSnapshot();
    const spawnedPod = snapWithPod.evoPods.find((p) => !p.collected);
    expect(spawnedPod).toBeDefined();
    if (!spawnedPod) return;

    // Pick a walkable stand spot 4.5..7.5m away from the pod with unobstructed line-of-sight
    let standSpot: { x: number; y: number; z: number } | null = null;
    for (let dist = 5.0; dist <= 7.5 && !standSpot; dist += 1.0) {
      for (let a = 0; a < 16; a++) {
        const ang = (a * Math.PI * 2) / 16;
        const sx = spawnedPod.position.x + Math.cos(ang) * dist;
        const sz = spawnedPod.position.z + Math.sin(ang) * dist;
        const sy = engine.world.getSurfaceY(sx, sz);
        if (sy === null || sy <= snapWithPod.waterLevel + 0.8) continue;
        const rayOrigin = { x: sx, y: sy + 0.6, z: sz };
        const dx = spawnedPod.position.x - rayOrigin.x;
        const dy = spawnedPod.position.y - rayOrigin.y;
        const dz = spawnedPod.position.z - rayOrigin.z;
        const dLen = Math.hypot(dx, dy, dz);
        let clear = true;
        for (let s = 0.8; s <= dLen - 0.6; s += 0.5) {
          if (
            engine.world.isSolid(
              rayOrigin.x + (dx / dLen) * s,
              rayOrigin.y + (dy / dLen) * s,
              rayOrigin.z + (dz / dLen) * s,
            )
          ) {
            clear = false;
            break;
          }
        }
        if (clear) {
          standSpot = { x: sx, y: sy, z: sz };
          break;
        }
      }
    }
    expect(standSpot).not.toBeNull();
    if (!standSpot) return;

    advanceAndWalkTo(engine, "p1", standSpot, 24);
    for (let g = 0; g < 6 && engine.getSnapshot().activePlayerId !== "p1"; g++) {
      engine.tick(36);
    }
    const beforePullSnap = engine.getSnapshot();
    const p1BeforePull = beforePullSnap.critters.find((c) => c.id === "p1");
    const targetPod = beforePullSnap.evoPods.find(
      (p) => p.id === spawnedPod.id && !p.collected,
    );
    expect(p1BeforePull).toBeDefined();
    expect(targetPod).toBeDefined();
    if (!p1BeforePull || !targetPod) return;

    const posBeforePull = { ...p1BeforePull.position };
    const chargesBeforePull = p1BeforePull.gadgetCharges.vine_grapple ?? 0;
    const dirToPod = {
      x: targetPod.position.x - p1BeforePull.position.x,
      y: targetPod.position.y - (p1BeforePull.position.y + 0.6),
      z: targetPod.position.z - p1BeforePull.position.z,
    };

    const pullEvents = engine.applyUtility("p1", {
      gadgetId: "vine_grapple",
      direction: dirToPod,
    });
    const vineEv = pullEvents.find((e) => e.type === "VINE_GRAPPLED");
    expect(vineEv).toBeDefined();
    expect(vineEv?.type === "VINE_GRAPPLED" && vineEv.isPodPull).toBe(true);
    const podEv = pullEvents.find(
      (e) => e.type === "EVO_POD_COLLECTED" && e.playerId === "p1",
    );
    expect(podEv).toBeDefined();

    const p1AfterPull = engine
      .getSnapshot()
      .critters.find((c) => c.id === "p1");
    expect(p1AfterPull?.position).toEqual(posBeforePull);
    expect(p1AfterPull?.grappleUsedThisTurn).toBe(true);
    const bonusVineCharge =
      podEv?.type === "EVO_POD_COLLECTED" &&
      podEv.bonusGadget === "vine_grapple"
        ? 1
        : 0;
    expect(p1AfterPull?.gadgetCharges.vine_grapple).toBe(
      chargesBeforePull - 1 + bonusVineCharge,
    );

    // 3. Downward cliff rappel via direction-only vine_grapple still works cleanly when no pod is in ray
    const rappelEngine = new MatchEngine(makeBaseConfig({ seed: 42 }));
    const rInit = rappelEngine.getSnapshot();
    const rP1 = rInit.critters.find((c) => c.id === "p1");
    expect(rP1).toBeDefined();
    if (!rP1) return;

    const rOrigin = { x: rP1.position.x, y: rP1.position.y + 0.6, z: rP1.position.z };
    let downDir: { x: number; y: number; z: number } | null = null;
    let predictedRappel: { x: number; y: number; z: number } | null = null;
    for (let a = 0; a < 16 && !downDir; a++) {
      const ang = (a * Math.PI * 2) / 16;
      const candDir = { x: Math.cos(ang) * 0.92, y: -0.39, z: Math.sin(ang) * 0.92 };
      const preview = sampleGrappleTarget(
        rappelEngine.world,
        rOrigin,
        candDir,
        18,
        rInit.waterLevel,
        rInit.evoPods,
      );
      if (
        preview &&
        !preview.isPod &&
        preview.target.y > rInit.waterLevel + 0.5 &&
        Math.hypot(
          preview.target.x - rP1.position.x,
          preview.target.z - rP1.position.z,
        ) > 1.5
      ) {
        downDir = candDir;
        predictedRappel = preview.target;
      }
    }
    expect(downDir).not.toBeNull();
    expect(predictedRappel).not.toBeNull();
    if (!downDir || !predictedRappel) return;

    const rappelEvs = rappelEngine.applyUtility("p1", {
      gadgetId: "vine_grapple",
      direction: downDir,
    });
    const rappelGrapple = rappelEvs.find((e) => e.type === "VINE_GRAPPLED");
    expect(rappelGrapple).toBeDefined();
    expect(
      rappelGrapple?.type === "VINE_GRAPPLED" ? rappelGrapple.isPodPull : true,
    ).toBeUndefined();
    const rP1After = rappelEngine
      .getSnapshot()
      .critters.find((c) => c.id === "p1");
    expect(rP1After?.hp).toBe(rP1.hp);
    expect(rP1After?.grappleUsedThisTurn).toBe(true);
    expect(rP1After?.position).toEqual(predictedRappel);
  });

  it("Seeker Firefly GPS lock regression: firing seeker_firefly with droneTarget locked onto a rival behind terrain/distance hits that exact rival", () => {
    const engine = new MatchEngine(
      makeBaseConfig({
        seed: 4242,
        theme: "emerald_spire",
        players: [
          {
            id: "p1",
            name: "Milo",
            species: "mole",
            team: 0,
            isBot: false,
            color: "#e67e22",
            startingLoadout: ["gale_mortar", "seeker_firefly"],
          },
          {
            id: "p2",
            name: "Remy",
            species: "norway_rat",
            team: 1,
            isBot: false,
            color: "#3498db",
          },
        ],
      }),
    );

    const beforeSnap = engine.getSnapshot();
    const shooter = beforeSnap.critters.find((c) => c.id === "p1");
    const rival = beforeSnap.critters.find((c) => c.id === "p2");
    expect(shooter).toBeDefined();
    expect(rival).toBeDefined();
    if (!shooter || !rival) return;

    // Confirm rival is separated by distance (> 15m) and terrain obstruction on Turn 1
    const dist = Math.hypot(
      rival.position.x - shooter.position.x,
      rival.position.z - shooter.position.z,
    );
    expect(dist).toBeGreaterThan(15);

    const lockedTarget = {
      x: rival.position.x,
      y: rival.position.y + 0.4,
      z: rival.position.z,
    };
    // High skyward launch clears the dividing central spire while GPS guidance dives onto the locked rival
    const launchDir = {
      x: 0.25,
      y: 0.94,
      z: -0.25,
    };

    const events = engine.applyFire("p1", {
      gadgetId: "seeker_firefly",
      direction: launchDir,
      power: 0.75,
      droneTarget: lockedTarget,
    });
    const shotEv = events.find((e) => e.type === "SHOT_RESOLVED");
    expect(shotEv).toBeDefined();
    if (!shotEv || shotEv.type !== "SHOT_RESOLVED") return;

    const rivalHit = shotEv.simulation.hits.find((h) => h.critterId === "p2");
    expect(rivalHit).toBeDefined();
    expect(rivalHit?.damage).toBeGreaterThan(0);
    expect(engine.getSnapshot().critters.find((c) => c.id === "p2")?.hp).toBeLessThan(
      rival.hp,
    );
  });
});

describe("Escalating Final-Minute Overdrive Super-Weapons & Configurable Round Clock", () => {
  const finishAllDrafts = (engine: MatchEngine): void => {
    for (let guard = 0; guard < 12; guard++) {
      const snap = engine.getSnapshot();
      if (snap.phase !== "ROUND_DRAFT" && snap.phase !== "DRAFT_IF_READY") {
        break;
      }
      for (const draft of snap.pendingDrafts) {
        const pick = draft.options[0];
        if (pick) {
          engine.applyMutationPick(draft.playerId, pick);
        }
      }
    }
  };

  it("applies configurable roundClock presets (default blitz 120s, standard 180s, classic 300s) and explicit roundDurationSec overrides", () => {
    const defaultBlitz = new MatchEngine({
      roomCode: "DFLT",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 6100,
      players: [
        { id: "p1", name: "Milo", species: "mole" },
        { id: "p2", name: "Remy", species: "norway_rat" },
      ],
    });
    expect(defaultBlitz.getSnapshot().roundClock).toBe("blitz");
    expect(defaultBlitz.getSnapshot().roundDurationSec).toBe(120);
    expect(defaultBlitz.getSnapshot().roundTimeRemainingSec).toBe(120);

    const blitz = new MatchEngine({
      roomCode: "BLTZ",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 6101,
      roundClock: "blitz",
      players: [
        { id: "p1", name: "Milo", species: "mole" },
        { id: "p2", name: "Remy", species: "norway_rat" },
      ],
    });
    expect(blitz.getSnapshot().roundClock).toBe("blitz");
    expect(blitz.getSnapshot().roundDurationSec).toBe(120);
    expect(blitz.getSnapshot().roundTimeRemainingSec).toBe(120);

    const standard = new MatchEngine({
      roomCode: "STND",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 6102,
      roundClock: "standard",
      players: [
        { id: "p1", name: "Milo", species: "mole" },
        { id: "p2", name: "Remy", species: "norway_rat" },
      ],
    });
    expect(standard.getSnapshot().roundClock).toBe("standard");
    expect(standard.getSnapshot().roundDurationSec).toBe(180);

    const classic = new MatchEngine({
      roomCode: "CLSC",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 6103,
      roundClock: "classic",
      players: [
        { id: "p1", name: "Milo", species: "mole" },
        { id: "p2", name: "Remy", species: "norway_rat" },
      ],
    });
    expect(classic.getSnapshot().roundClock).toBe("classic");
    expect(classic.getSnapshot().roundDurationSec).toBe(300);

    const explicitOverride = new MatchEngine({
      roomCode: "OVRD",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 6104,
      roundClock: "classic",
      roundDurationSec: 90,
      players: [
        { id: "p1", name: "Milo", species: "mole" },
        { id: "p2", name: "Remy", species: "norway_rat" },
      ],
    });
    expect(explicitOverride.getSnapshot().roundDurationSec).toBe(90);
  });

  it("auto-grants escalating Overdrive weapons at <= 60s across Rounds 1-5, preserves 6 regular slots, clears on fire, expires unused on next round, and rejects shop purchase", () => {
    const engine = new MatchEngine({
      roomCode: "OVDR",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 7701,
      roundClock: "blitz",
      startingCoins: 500,
      players: [
        {
          id: "p1",
          name: "Milo",
          species: "mole",
          startingLoadout: [
            "gale_mortar",
            "quake_club",
            "vine_grapple",
            "spore_burst",
            "burrow_bore",
            "mend_brew",
          ],
        },
        { id: "p2", name: "Remy", species: "norway_rat" },
      ],
    });

    const expectedOrder: OverdriveGadgetId[] = [
      "napalm_bomb",
      "thunder_barrage",
      "meteor_swarm",
      "singularity_rift",
      "acorn_nuke",
    ];

    // Cannot purchase any Overdrive weapon in Anytime Armory
    for (const oid of expectedOrder) {
      expect(engine.applyBuyAbility("p1", oid)).toEqual([]);
      expect(engine.applyBuyAbility("p1", oid, "quake_club")).toEqual([]);
    }

    // Initially no overdrive granted
    expect(engine.getSnapshot().overdriveGrantedRound).toBe(0);
    expect(
      engine.getSnapshot().critters.every((c) => c.overdriveGadget === null),
    ).toBe(true);

    for (let r = 1; r <= 5; r++) {
      const expectedWeapon = expectedOrder[r - 1];
      expect(expectedWeapon).toBeDefined();
      if (!expectedWeapon) break;

      // Before <= 60s window (120s -> 65s remaining): not yet granted
      const preEvs = engine.tick(55);
      expect(preEvs.some((e) => e.type === "OVERDRIVE_GRANTED")).toBe(false);
      expect(engine.getSnapshot().overdriveGrantedRound).toBe(r - 1);

      // Crossing into <= 60s window (65s -> 55s): grants Round r Overdrive weapon to all alive critters!
      const grantEvs = engine.tick(10);
      expect(grantEvs).toContainEqual({
        type: "OVERDRIVE_GRANTED",
        round: r,
        gadgetId: expectedWeapon,
      });

      const grantedSnap = engine.getSnapshot();
      expect(grantedSnap.overdriveGrantedRound).toBe(r);
      const p1 = grantedSnap.critters.find((c) => c.id === "p1");
      const p2 = grantedSnap.critters.find((c) => c.id === "p2");
      expect(p1?.loadout).toHaveLength(6);
      expect(p1?.loadout).not.toContain(expectedWeapon);
      expect(p1?.overdriveGadget).toBe(expectedWeapon);
      expect(p1?.gadgetCharges[expectedWeapon]).toBe(1);
      expect(p2?.overdriveGadget).toBe(expectedWeapon);
      expect(p2?.gadgetCharges[expectedWeapon]).toBe(1);

      // On Round 1, have the active player fire their Overdrive weapon and verify it consumes & clears cleanly
      if (r === 1) {
        const activeId = grantedSnap.activePlayerId;
        expect(activeId).not.toBeNull();
        if (activeId) {
          const fireEvs = engine.applyFire(activeId, {
            gadgetId: expectedWeapon,
            direction: { x: 0.4, y: 0.85, z: 0.3 },
            power: 0.55,
          });
          expect(
            fireEvs.some(
              (e) =>
                e.type === "SHOT_RESOLVED" && e.gadgetId === expectedWeapon,
            ),
          ).toBe(true);
          const afterFire = engine
            .getSnapshot()
            .critters.find((c) => c.id === activeId);
          expect(afterFire?.overdriveGadget).toBeNull();
          expect(afterFire?.gadgetCharges[expectedWeapon]).toBe(0);
          engine.completeResolving();
        }
      }

      // Advance to next round via time-up draw (Rounds 1..4) — unused overdrive on rivals must expire!
      if (r < 5) {
        engine.tick(60);
        expect(engine.getSnapshot().phase).toBe("ROUND_DRAFT");
        finishAllDrafts(engine);

        const nextRoundSnap = engine.getSnapshot();
        expect(nextRoundSnap.round).toBe(r + 1);
        for (const c of nextRoundSnap.critters) {
          expect(c.overdriveGadget).toBeNull();
          for (const oid of expectedOrder) {
            expect(c.gadgetCharges[oid]).toBe(0);
          }
        }
      }
    }
  });

  it("deterministically simulates all 5 Overdrive weapons with expected impact kinds, timings, carve ops, and zero NaNs", () => {
    const world = new SdfWorld(4242, "emerald_spire");
    const spawns = world.findSpawnPoints(2);
    const s0 = spawns[0];
    const s1 = spawns[1];
    expect(s0).toBeDefined();
    expect(s1).toBeDefined();
    if (!s0 || !s1) return;

    const shooter = makeDummyCritter({ id: "p1", position: { ...s0 } });
    const target = makeDummyCritter({
      id: "p2",
      position: { x: s0.x + 10, y: world.getSurfaceY(s0.x + 10, s0.z) ?? s0.y, z: s0.z },
    });
    const origin = { x: s0.x, y: s0.y + 0.8, z: s0.z };
    const downAim = { x: 0.35, y: -0.9, z: 0.25 };

    const assertFiniteSim = (sim: ReturnType<typeof simulateShot>): void => {
      expect(Number.isFinite(sim.durationSec)).toBe(true);
      for (const p of sim.path) {
        expect(Number.isFinite(p.x)).toBe(true);
        expect(Number.isFinite(p.y)).toBe(true);
        expect(Number.isFinite(p.z)).toBe(true);
      }
      for (const imp of sim.impacts) {
        expect(Number.isFinite(imp.time)).toBe(true);
        expect(Number.isFinite(imp.position.x)).toBe(true);
        expect(Number.isFinite(imp.position.y)).toBe(true);
        expect(Number.isFinite(imp.position.z)).toBe(true);
      }
    };

    // 1. Napalm Firebomb: 1 primary + 6 staggered sub-impacts (7 total)
    const napalm = simulateShot(
      world,
      [shooter, target],
      {
        shooterId: "p1",
        gadgetId: "napalm_bomb",
        origin,
        direction: downAim,
        power: 0.4,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 1.5, y: 0, z: 0 },
      1.5,
    );
    assertFiniteSim(napalm);
    expect(napalm.impacts).toHaveLength(7);
    expect(napalm.impacts.every((i) => i.impactKind === "napalm")).toBe(true);
    expect(napalm.impacts.filter((i) => i.isSubSpore)).toHaveLength(6);
    expect(napalm.carveOps).toHaveLength(7);

    // 2. Thunderhead Strike: 5 sequential lightning bolts staggered by 0.14s
    const thunder = simulateShot(
      world,
      [shooter, target],
      {
        shooterId: "p1",
        gadgetId: "thunder_barrage",
        origin,
        direction: downAim,
        power: 0.4,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    assertFiniteSim(thunder);
    expect(thunder.impacts).toHaveLength(5);
    expect(thunder.impacts.every((i) => i.impactKind === "lightning")).toBe(true);
    expect((thunder.impacts[4]?.time ?? 0) - (thunder.impacts[0]?.time ?? 0)).toBeCloseTo(
      0.56,
      2,
    );

    // 3. Meteor Swarm: 7 spiral orbital meteors staggered by 0.13s
    const meteor = simulateShot(
      world,
      [shooter, target],
      {
        shooterId: "p1",
        gadgetId: "meteor_swarm",
        origin,
        direction: downAim,
        power: 0.4,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    assertFiniteSim(meteor);
    expect(meteor.impacts).toHaveLength(7);
    expect(meteor.impacts.every((i) => i.impactKind === "meteor")).toBe(true);
    expect(meteor.carveOps).toHaveLength(7);

    // 4. Singularity Rift: Beat 1 vacuum pull (isPull: true, carveOp: null) + Beat 2 supernova (+0.55s)
    const singularity = simulateShot(
      world,
      [shooter, target],
      {
        shooterId: "p1",
        gadgetId: "singularity_rift",
        origin,
        direction: downAim,
        power: 0.4,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    assertFiniteSim(singularity);
    expect(singularity.impacts).toHaveLength(2);
    expect(singularity.impacts[0]).toMatchObject({
      isPull: true,
      carveOp: null,
      impactKind: "singularity",
      damageRadius: 11.5,
      baseDamage: 22,
      knockback: -20,
    });
    expect(singularity.impacts[1]).toMatchObject({
      impactKind: "singularity",
      damageRadius: 10.5,
      baseDamage: 84,
      knockback: 22,
    });
    expect(
      (singularity.impacts[1]?.time ?? 0) - (singularity.impacts[0]?.time ?? 0),
    ).toBeCloseTo(0.55, 2);
    expect(singularity.carveOps).toHaveLength(1);

    // 5. Acorn Nuke: colossal crater & shockwave
    const nuke = simulateShot(
      world,
      [shooter, target],
      {
        shooterId: "p1",
        gadgetId: "acorn_nuke",
        origin,
        direction: downAim,
        power: 0.4,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    assertFiniteSim(nuke);
    expect(nuke.impacts).toHaveLength(1);
    expect(nuke.impacts[0]).toMatchObject({
      impactKind: "nuke",
      damageRadius: 14.5,
      baseDamage: 140,
      knockback: 28,
    });
    expect(nuke.carveOps[0]?.radius).toBeCloseTo(9.0, 2); // 7.5 * 1.2 mole = 9.0 <= 9.5 cap
  });

  it("prioritizes active Overdrive weapons in Bot AI while avoiding point-blank acorn_nuke / singularity_rift self-blasts", () => {
    const world = new SdfWorld(5150, "emerald_spire");
    const botX = world.centerX - 10;
    const botZ = world.centerZ;
    const botY = world.getSurfaceY(botX, botZ) ?? 10;

    const farEnemyX = world.centerX + 8;
    const farEnemyZ = world.centerZ;
    const farEnemyY = world.getSurfaceY(farEnemyX, farEnemyZ) ?? 10;

    const nearEnemyX = botX + 4.0;
    const nearEnemyZ = botZ;
    const nearEnemyY = world.getSurfaceY(nearEnemyX, nearEnemyZ) ?? botY;

    const makeBotState = (
      overdriveGadget: OverdriveGadgetId,
      enemyPos: { x: number; y: number; z: number },
    ) => ({
      matchId: "bot-overdrive",
      roomCode: "BOTO",
      seed: 5150,
      theme: "emerald_spire" as const,
      mode: "ffa" as const,
      mapScale: "duel" as const,
      phase: "ACTIVE" as const,
      round: 5,
      maxRounds: 5,
      turnNumber: 4,
      activeCritterId: "bot-1",
      activePlayerId: "bot-1",
      phaseTimerMs: 28000,
      phaseTimeRemainingSec: 28,
      roundTimeRemainingSec: 45,
      roundDurationSec: 180,
      waterLevel: 1.5,
      floodTargetWaterLevel: null,
      matchEndReason: null,
      wind: { x: 0, y: 0, z: 0 },
      critters: [
        makeDummyCritter({
          id: "bot-1",
          isBot: true,
          position: { x: botX, y: botY, z: botZ },
          moveStamina: 0,
          overdriveGadget,
          gadgetCharges: makeGadgetCharges({ [overdriveGadget]: 1 }),
        }),
        makeDummyCritter({
          id: "p2",
          seatIndex: 1,
          position: enemyPos,
        }),
      ],
      evoPods: [],
      hazards: [],
      prismWalls: [],
      pendingDrafts: [],
      carveLog: [],
      scores: { "bot-1": 0, p2: 0 },
      teamScores: { A: 0, B: 0 },
      winnerId: null,
      winnerTeam: null,
      roundWinners: [],
    });

    // At safe distance (~18m), bot unleashes acorn_nuke
    const farNukePlan = planBotTurn(
      makeBotState("acorn_nuke", { x: farEnemyX, y: farEnemyY, z: farEnemyZ }),
      world,
      "bot-1",
    );
    expect(farNukePlan.gadgetId).toBe("acorn_nuke");

    // At point-blank distance (4m < 7.5m), bot avoids self-nuking with acorn_nuke or singularity_rift
    const nearNukePlan = planBotTurn(
      makeBotState("acorn_nuke", {
        x: nearEnemyX,
        y: nearEnemyY,
        z: nearEnemyZ,
      }),
      world,
      "bot-1",
    );
    expect(nearNukePlan.gadgetId).not.toBe("acorn_nuke");

    const nearSingularityPlan = planBotTurn(
      makeBotState("singularity_rift", {
        x: nearEnemyX,
        y: nearEnemyY,
        z: nearEnemyZ,
      }),
      world,
      "bot-1",
    );
    expect(nearSingularityPlan.gadgetId).not.toBe("singularity_rift");

    // At 4m distance, bot CAN still unleash napalm_bomb
    const nearNapalmPlan = planBotTurn(
      makeBotState("napalm_bomb", {
        x: nearEnemyX,
        y: nearEnemyY,
        z: nearEnemyZ,
      }),
      world,
      "bot-1",
    );
    expect(nearNapalmPlan.gadgetId).toBe("napalm_bomb");
  });

  it("maintains exact SIM_DT step parity between sampleAimArc and simulateShot over carved crater rims and interpolates exact waterLevel entry", () => {
    const world = new SdfWorld(818, "emerald_spire", "duel");
    const sp = world.findSpawnPoints(1)[0] ?? {
      x: world.centerX,
      y: 12,
      z: world.centerZ,
    };

    // Carve a crater leaving a thin lip right in front of the shooter
    world.applyCarve({
      shape: "sphere",
      center: { x: sp.x, y: sp.y + 0.4, z: sp.z },
      radius: 2.6,
    });
    const floorY = world.getSurfaceY(sp.x, sp.z) ?? sp.y - 1.5;
    const origin = { x: sp.x, y: floorY + 0.75, z: sp.z };
    const wind = { x: 1.4, y: 0, z: -0.9 };
    const waterLevel = 2.4;

    // Sweep grazing angles across the crater lip and verify preview endpoint matches authoritative simulation
    for (let pitchDeg = 6; pitchDeg <= 36; pitchDeg += 5) {
      const pitchRad = (pitchDeg * Math.PI) / 180;
      const direction = {
        x: Math.cos(pitchRad),
        y: Math.sin(pitchRad),
        z: 0.15,
      };
      const arc = sampleAimArc(
        world,
        {
          gadgetId: "gale_mortar",
          origin,
          direction,
          power: 0.65,
          waterLevel,
        },
        wind,
        false,
        [],
        "shooter-1",
        waterLevel,
      );
      const sim = simulateShot(
        world,
        [],
        {
          shooterId: "shooter-1",
          gadgetId: "gale_mortar",
          origin,
          direction,
          power: 0.65,
          species: "mole",
          equipped: {},
          apex: null,
        },
        wind,
        waterLevel,
        [],
      );
      const previewEnd = arc[arc.length - 1];
      const simEnd =
        sim.impacts[0]?.position ?? sim.path[sim.path.length - 1];
      expect(previewEnd).toBeDefined();
      expect(simEnd).toBeDefined();
      if (previewEnd && simEnd) {
        const err = Math.hypot(
          previewEnd.x - simEnd.x,
          previewEnd.y - simEnd.y,
          previewEnd.z - simEnd.z,
        );
        expect(err).toBeLessThan(0.5);
      }
    }

    // Fire an ocean-miss shot near the island perimeter so it plunges straight into waterLevel
    const oceanOrigin = { x: 4.0, y: 9.5, z: 4.0 };
    const oceanDir = { x: -0.5, y: -0.65, z: -0.5 };
    const oceanSim = simulateShot(
      world,
      [],
      {
        shooterId: "shooter-1",
        gadgetId: "gale_mortar",
        origin: oceanOrigin,
        direction: oceanDir,
        power: 0.45,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      waterLevel,
      [],
    );
    expect(oceanSim.impacts).toHaveLength(0);
    const waterEntryPt = oceanSim.path[oceanSim.path.length - 1];
    expect(waterEntryPt).toBeDefined();
    expect(waterEntryPt?.y).toBeCloseTo(waterLevel, 5);
    for (const pt of oceanSim.path) {
      expect(pt.y).toBeGreaterThanOrEqual(waterLevel - 1e-5);
    }
  });

  it("crowns the player with the most KOs at round end and after full-island flood, and grants an automatic early win at 3 KOs", () => {
    const chipLow = (eng: MatchEngine, id: string): void => {
      for (let g = 0; g < 8 && eng.getSnapshot().activePlayerId !== id; g++) {
        eng.tick(36);
      }
      const c = eng.getSnapshot().critters.find((x) => x.id === id);
      if (!c || !c.alive) return;
      const base = { ...c.position };
      for (let d = 0; d < 12; d++) {
        const cur = eng.getSnapshot().critters.find((x) => x.id === id);
        if (!cur || !cur.alive || cur.hp <= 20) break;
        eng.applyMove(id, { x: base.x, y: base.y + 15.0, z: base.z }, 0, 0);
        eng.applyMove(id, base, 0, 0);
      }
    };

    const scoreDirectKo = (
      eng: MatchEngine,
      attackerId: string,
      victimId: string,
    ): ReturnType<MatchEngine["completeResolving"]> => {
      chipLow(eng, victimId);
      const victim = eng.getSnapshot().critters.find((c) => c.id === victimId);
      expect(victim).toBeDefined();
      if (!victim) return [];
      const inwardX = victim.position.x < eng.world.centerX ? 1 : -1;
      advanceAndWalkTo(
        eng,
        attackerId,
        {
          x: victim.position.x + inwardX * 2.2,
          y: victim.position.y,
          z: victim.position.z,
        },
        14,
      );
      for (
        let g = 0;
        g < 8 && eng.getSnapshot().activePlayerId !== attackerId;
        g++
      ) {
        eng.tick(36);
      }
      const att = eng.getSnapshot().critters.find((c) => c.id === attackerId);
      const vic = eng.getSnapshot().critters.find((c) => c.id === victimId);
      if (!att || !vic) return [];
      const dx = vic.position.x - att.position.x;
      const dy = vic.position.y - att.position.y;
      const dz = vic.position.z - att.position.z;
      const len = Math.max(0.001, Math.hypot(dx, dy, dz));
      eng.applyFire(attackerId, {
        gadgetId: "gale_mortar",
        direction: { x: dx / len, y: dy / len, z: dz / len },
        power: 0.25,
      });
      return eng.completeResolving();
    };

    // Part A: Round ends on time-up -> whoever has the most KOs wins the round;
    // then in the final round, even if the flood engulfs the whole island, whoever has the most KOs wins the match!
    const floodKoEngine = new MatchEngine({
      roomCode: "FLKO",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 9801,
      mapScale: "duel",
      maxRounds: 2,
      roundDurationSec: 3600,
      floodDurationSec: 4.0,
      players: [
        { id: "p1", name: "Milo", species: "mole", color: "#e67e22" },
        { id: "p2", name: "Remy", species: "norway_rat", color: "#3498db" },
        { id: "p3", name: "Bram", species: "badger", color: "#2ecc71" },
      ],
    });

    // p1 KOs p2 in Round 1 (p1 and p3 both remain alive)
    scoreDirectKo(floodKoEngine, "p1", "p2");
    expect(
      floodKoEngine.getSnapshot().critters.find((c) => c.id === "p1")?.kills,
    ).toBe(1);
    expect(floodKoEngine.getSnapshot().phase).not.toBe("MATCH_OVER");

    // Advance past retreat if needed, then expire Round 1 clock -> p1 wins Round 1 by most KOs!
    if (floodKoEngine.getSnapshot().phase === "RETREAT") {
      floodKoEngine.tick(10);
    }
    const r1TimeUpEvs = floodKoEngine.tick(3600);
    expect(
      r1TimeUpEvs.some(
        (e) => e.type === "ROUND_ENDED" && e.round === 1 && e.winnerLabel === "Milo",
      ),
    ).toBe(true);
    expect(floodKoEngine.getSnapshot().roundWinners).toEqual(["p1"]);
    expect(floodKoEngine.getSnapshot().phase).toBe("ROUND_DRAFT");

    // Enter final Round 2 and let the round clock expire -> triggers FINAL_FLOOD engulfing whole island
    completeAllPendingDrafts(floodKoEngine, true);
    expect(floodKoEngine.getSnapshot().round).toBe(2);
    const floodStartEvs = floodKoEngine.tick(3600);
    expect(floodStartEvs.some((e) => e.type === "FINAL_FLOOD_STARTED")).toBe(true);
    expect(floodKoEngine.getSnapshot().phase).toBe("FINAL_FLOOD");

    // Tick through full-island flood -> all critters engulfed, yet Milo (most KOs) wins the match!
    const floodFinishEvs = floodKoEngine.tick(5.0);
    const floodSnap = floodKoEngine.getSnapshot();
    expect(floodSnap.phase).toBe("MATCH_OVER");
    expect(floodSnap.critters.every((c) => !c.alive && c.hp === 0)).toBe(true);
    expect(floodSnap.winnerId).toBe("p1");
    expect(floodSnap.winnerTeam).toBeNull();
    expect(floodSnap.matchEndReason).toBe("flood_ko");
    expect(
      floodFinishEvs.some(
        (e) => e.type === "MATCH_ENDED" && e.winnerLabel === "Milo",
      ),
    ).toBe(true);

    // Part B: Reaching 3 KOs ends a 5-round match EARLY with an automatic win!
    const earlyKoEngine = new MatchEngine({
      roomCode: "KO3W",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 9802,
      mapScale: "duel",
      maxRounds: 5,
      roundDurationSec: 3600,
      players: [
        { id: "p1", name: "Milo", species: "mole", color: "#e67e22" },
        { id: "p2", name: "Remy", species: "norway_rat", color: "#3498db" },
        { id: "p3", name: "Bram", species: "badger", color: "#2ecc71" },
        { id: "p4", name: "Pip", species: "glider_squirrel", color: "#a855f7" },
      ],
    });

    // KO #1 (p2)
    scoreDirectKo(earlyKoEngine, "p1", "p2");
    expect(
      earlyKoEngine.getSnapshot().critters.find((c) => c.id === "p1")?.kills,
    ).toBe(1);
    expect(earlyKoEngine.getSnapshot().phase).not.toBe("MATCH_OVER");
    if (earlyKoEngine.getSnapshot().phase === "RETREAT") {
      earlyKoEngine.tick(10);
    }

    // KO #2 (p3)
    scoreDirectKo(earlyKoEngine, "p1", "p3");
    expect(
      earlyKoEngine.getSnapshot().critters.find((c) => c.id === "p1")?.kills,
    ).toBe(2);
    expect(earlyKoEngine.getSnapshot().phase).not.toBe("MATCH_OVER");
    if (earlyKoEngine.getSnapshot().phase === "RETREAT") {
      earlyKoEngine.tick(10);
    }

    // KO #3 (p4) in Round 1 of a 5-round match -> immediate automatic match win!
    const thirdKoEvs = scoreDirectKo(earlyKoEngine, "p1", "p4");
    const earlyWinSnap = earlyKoEngine.getSnapshot();
    expect(earlyWinSnap.round).toBe(1);
    expect(earlyWinSnap.phase).toBe("MATCH_OVER");
    expect(earlyWinSnap.winnerId).toBe("p1");
    expect(earlyWinSnap.matchEndReason).toBe("ko_limit");
    expect(
      earlyWinSnap.critters.find((c) => c.id === "p1")?.kills,
    ).toBe(3);
    expect(
      thirdKoEvs.some(
        (e) => e.type === "MATCH_ENDED" && e.winnerLabel === "Milo",
      ),
    ).toBe(true);
  });

  it("applies Turn-1 Opening Guard (-35% damage & knockback) to unacted critters and drops it once their turn begins", () => {
    const world = new SdfWorld(44, "emerald_spire", "duel");
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (!sp) return;

    const guardedTarget = makeDummyCritter({
      id: "guarded",
      species: "norway_rat",
      position: { x: sp.x, y: sp.y, z: sp.z },
      hp: 240,
      maxHp: 240,
      actedThisRound: false,
    });
    const unguardedTarget = makeDummyCritter({
      id: "unguarded",
      species: "norway_rat",
      position: { x: sp.x, y: sp.y, z: sp.z },
      hp: 240,
      maxHp: 240,
      actedThisRound: true,
    });

    const shotBase: ShotParams = {
      shooterId: "attacker",
      gadgetId: "gale_mortar",
      origin: { x: sp.x, y: sp.y + 1.8, z: sp.z },
      direction: { x: 0, y: -1, z: 0 },
      power: 0.5,
      species: "mole",
      equipped: {},
      apex: null,
    };

    const guardedRes = simulateShot(
      world,
      [guardedTarget],
      shotBase,
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const unguardedRes = simulateShot(
      world,
      [unguardedTarget],
      shotBase,
      { x: 0, y: 0, z: 0 },
      1.5,
    );

    const gHit = guardedRes.hits.find((h) => h.critterId === "guarded");
    const uHit = unguardedRes.hits.find((h) => h.critterId === "unguarded");
    expect(gHit).toBeDefined();
    expect(uHit).toBeDefined();
    if (gHit && uHit) {
      expect(gHit.openingGuarded).toBe(true);
      expect(uHit.openingGuarded).toBeUndefined();
      expect(gHit.damage).toBe(
        Math.max(1, Math.round(uHit.damage * OPENING_GUARD_DAMAGE_MULT)),
      );
      const gKb = Math.hypot(
        gHit.knockbackVelocity.x,
        gHit.knockbackVelocity.y,
        gHit.knockbackVelocity.z,
      );
      const uKb = Math.hypot(
        uHit.knockbackVelocity.x,
        uHit.knockbackVelocity.y,
        uHit.knockbackVelocity.z,
      );
      expect(gKb).toBeCloseTo(uKb * OPENING_GUARD_KNOCKBACK_MULT, 3);
    }

    // Engine lifecycle: active starter p1 has actedThisRound=true; waiting p2 has actedThisRound=false until p2's turn starts
    const engine = new MatchEngine(makeBaseConfig({ seed: 441 }));
    const snap1 = engine.getSnapshot();
    expect(snap1.activePlayerId).toBe("p1");
    expect(snap1.critters.find((c) => c.id === "p1")?.actedThisRound).toBe(true);
    expect(snap1.critters.find((c) => c.id === "p2")?.actedThisRound).toBe(false);

    // Advance past p1's turn -> p2 becomes active and drops Opening Guard
    engine.tick(36);
    const snap2 = engine.getSnapshot();
    expect(snap2.activePlayerId).toBe("p2");
    expect(snap2.critters.find((c) => c.id === "p2")?.actedThisRound).toBe(true);
  });

  it("enforces rebalanced island breeze ([0.8, 3.0] roll, <= 3.4 cap, gentle <= 0.45 shift) and rotates round-start turn order fairly across elimination rounds in FFA and 2v2", () => {
    // 1. Rebalanced island breeze across seeds and turn shifts
    for (const seed of [101, 202, 303, 404, 505, 606]) {
      const eng = new MatchEngine(makeBaseConfig({ seed }));
      const w0 = eng.getSnapshot().wind;
      const spd0 = Math.hypot(w0.x, w0.z);
      expect(spd0).toBeGreaterThanOrEqual(0.79);
      expect(spd0).toBeLessThanOrEqual(3.01);
      let prevWind = w0;
      for (let t = 0; t < 4; t++) {
        eng.tick(36);
        const wt = eng.getSnapshot().wind;
        const spdt = Math.hypot(wt.x, wt.z);
        expect(spdt).toBeGreaterThanOrEqual(0.79);
        expect(spdt).toBeLessThanOrEqual(3.41);
        // Per-turn shift is bounded (<= 0.45 on each axis, or small lift to MIN_WIND_SPEED)
        const delta = Math.hypot(wt.x - prevWind.x, wt.z - prevWind.z);
        expect(delta).toBeLessThanOrEqual(1.1);
        prevWind = wt;
      }
    }

    // 2. Rotating FFA round starters on elimination-ended rounds (R1: p1, R2: p2, R3: p3)
    const ffaEngine = new MatchEngine({
      roomCode: "ROTF",
      mode: "ffa",
      theme: "emerald_spire",
      seed: 9101,
      mapScale: "duel",
      maxRounds: 5,
      roundDurationSec: 3600,
      players: [
        { id: "p1", name: "Milo", species: "mole", color: "#e67e22" },
        { id: "p2", name: "Remy", species: "norway_rat", color: "#3498db" },
        { id: "p3", name: "Bram", species: "badger", color: "#2ecc71" },
      ],
    });

    const eliminateAllButOne = (eng: MatchEngine, survivorId: string): void => {
      for (let guard = 0; guard < 80; guard++) {
        const s = eng.getSnapshot();
        if (s.phase === "ROUND_DRAFT" || s.phase === "MATCH_OVER") break;
        if (s.phase === "DRAFT_IF_READY") {
          for (const d of s.pendingDrafts) {
            const opt = d.options[0];
            if (opt) eng.applyMutationPick(d.playerId, opt);
          }
          continue;
        }
        const activeId = s.activePlayerId;
        if (activeId && activeId !== survivorId && s.phase === "ACTIVE") {
          const cur = s.critters.find((c) => c.id === activeId);
          if (cur && cur.alive) {
            // Self-drop repeatedly to eliminate cleanly without triggering 3-KO early win
            const base = { ...cur.position };
            for (let d = 0; d < 20; d++) {
              const latest = eng.getSnapshot().critters.find((c) => c.id === activeId);
              if (!latest || !latest.alive) break;
              eng.applyMove(activeId, { x: base.x, y: base.y + 18, z: base.z }, 0, 0);
              eng.applyMove(activeId, base, 0, 0);
            }
            continue;
          }
        }
        eng.tick(36);
      }
      // Complete round draft to advance to next round
      const draftSnap = eng.getSnapshot();
      expect(draftSnap.phase).toBe("ROUND_DRAFT");
      for (const d of draftSnap.pendingDrafts) {
        const opt = d.options[0];
        if (opt) eng.applyMutationPick(d.playerId, opt);
      }
    };

    expect(ffaEngine.getSnapshot().round).toBe(1);
    expect(ffaEngine.getSnapshot().activePlayerId).toBe("p1");

    eliminateAllButOne(ffaEngine, "p1");
    const r2Snap = ffaEngine.getSnapshot();
    expect(r2Snap.round).toBe(2);
    expect(r2Snap.activePlayerId).toBe("p2");
    expect(r2Snap.critters.find((c) => c.id === "p2")?.actedThisRound).toBe(true);
    expect(r2Snap.critters.find((c) => c.id === "p1")?.actedThisRound).toBe(false);
    expect(r2Snap.critters.find((c) => c.id === "p3")?.actedThisRound).toBe(false);

    eliminateAllButOne(ffaEngine, "p2");
    const r3Snap = ffaEngine.getSnapshot();
    expect(r3Snap.round).toBe(3);
    expect(r3Snap.activePlayerId).toBe("p3");

    // 3. Rotating 2v2 round starters: R1 starts with Team A (A1), R2 rotates to Team B (B1)
    const duoEngine = new MatchEngine({
      roomCode: "ROT2",
      mode: "2v2",
      theme: "emerald_spire",
      seed: 9102,
      mapScale: "duel",
      maxRounds: 5,
      roundDurationSec: 3600,
      players: [
        { id: "A1", name: "A1", species: "mole", team: 0, color: "#e74c3c" },
        { id: "A2", name: "A2", species: "norway_rat", team: 0, color: "#c0392b" },
        { id: "B1", name: "B1", species: "badger", team: 1, color: "#3498db" },
        { id: "B2", name: "B2", species: "glider_squirrel", team: 1, color: "#2980b9" },
      ],
    });
    expect(duoEngine.getSnapshot().activePlayerId).toBe("A1");
    // Eliminate Team B so Round 1 ends by elimination
    for (let guard = 0; guard < 80; guard++) {
      const s = duoEngine.getSnapshot();
      if (s.phase === "ROUND_DRAFT" || s.phase === "MATCH_OVER") break;
      const activeId = s.activePlayerId;
      if ((activeId === "B1" || activeId === "B2") && s.phase === "ACTIVE") {
        const cur = s.critters.find((c) => c.id === activeId);
        if (cur && cur.alive) {
          const base = { ...cur.position };
          for (let d = 0; d < 20; d++) {
            const latest = duoEngine.getSnapshot().critters.find((c) => c.id === activeId);
            if (!latest || !latest.alive) break;
            duoEngine.applyMove(activeId, { x: base.x, y: base.y + 18, z: base.z }, 0, 0);
            duoEngine.applyMove(activeId, base, 0, 0);
          }
          continue;
        }
      }
      duoEngine.tick(36);
    }
    const duoDraft = duoEngine.getSnapshot();
    expect(duoDraft.phase).toBe("ROUND_DRAFT");
    for (const d of duoDraft.pendingDrafts) {
      const opt = d.options[0];
      if (opt) duoEngine.applyMutationPick(d.playerId, opt);
    }
    const duoR2 = duoEngine.getSnapshot();
    expect(duoR2.round).toBe(2);
    expect(duoR2.activePlayerId).toBe("B1");
  });

  it("applies center-weighted quadratic blast falloff, directHit & perfectLaunch (+10%) flags, and 12-dmg Twin Shoulder Pod mini-dart", () => {
    const world = new SdfWorld(707, "emerald_spire", "duel");
    const cx = world.centerX;
    const cz = world.centerZ;
    const cy = world.getSurfaceY(cx, cz) ?? 12;

    const makeTargetAt = (id: string, dx: number): CritterState => {
      const x = cx + dx;
      const y = world.getSurfaceY(x, cz) ?? cy;
      return {
        id,
        name: id,
        species: "badger",
        isBot: false,
        team: null,
        seatIndex: 1,
        connected: true,
        position: { x, y, z: cz },
        velocity: { x: 0, y: 0, z: 0 },
        yaw: 0,
        pitch: 0,
        hp: 170,
        maxHp: 170,
        moveStamina: 100,
        maxMoveDistance: 14,
        alive: true,
        evoCharge: 0,
        pendingEvoDraft: false,
        equipped: {},
        apex: null,
        coins: 100,
        loadout: ["gale_mortar"],
        gadgetCharges: makeGadgetCharges(),
        roundShieldRemaining: 0,
        kills: 0,
        damageDealt: 0,
        podsCollected: 0,
        score: 0,
        droneNudgeUsedThisTurn: false,
        retreatBurrowUsedThisTurn: false,
        skyBomberDropUsedThisTurn: false,
        grappleUsedThisTurn: false,
        actedThisRound: true,
        colorIndex: 1,
        color: "#38bdf8",
      };
    };

    // Impact straight down onto (cx, cy, cz):
    // directVictim at 0.3m (<= DIRECT_HIT_RADIUS_M = 1.25m) -> 100% of 44 = 44 dmg + directHit: true
    // midVictim at ~2.8m -> quadratic taper between 0.22 and 0.90, directHit undefined
    // edgeVictim at ~4.2m (inside damageRadius ~4.64m) -> low chip damage (~22-35%), directHit undefined
    const directVictim = makeTargetAt("direct", 0.3);
    const midVictim = makeTargetAt("mid", 2.8);
    const edgeVictim = makeTargetAt("edge", 4.2);

    const normalSim = simulateShot(
      world,
      [directVictim, midVictim, edgeVictim],
      {
        shooterId: "shooter",
        gadgetId: "gale_mortar",
        origin: { x: cx, y: cy + 2.5, z: cz },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.3,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );

    const directHit = normalSim.hits.find((h) => h.critterId === "direct");
    const midHit = normalSim.hits.find((h) => h.critterId === "mid");
    const edgeHit = normalSim.hits.find((h) => h.critterId === "edge");
    expect(directHit).toBeDefined();
    expect(midHit).toBeDefined();
    expect(edgeHit).toBeDefined();
    expect(DIRECT_HIT_RADIUS_M).toBe(1.25);
    expect(PERFECT_LAUNCH_DAMAGE_MULT).toBe(1.1);
    expect(directHit?.directHit).toBe(true);
    expect(directHit?.perfectLaunch).toBeUndefined();
    expect(directHit?.damage).toBe(44);
    expect(midHit?.directHit).toBeUndefined();
    expect(edgeHit?.directHit).toBeUndefined();
    expect(midHit?.damage ?? 0).toBeLessThan(directHit?.damage ?? 0);
    expect(edgeHit?.damage ?? 0).toBeLessThan(midHit?.damage ?? 0);
    expect(edgeHit?.damage ?? 0).toBeGreaterThanOrEqual(9);
    expect(edgeHit?.damage ?? 0).toBeLessThanOrEqual(20);

    // Perfect Launch (+10% precision bonus): 44 * 1.1 = 48.4 -> 48 dmg + perfectLaunch: true
    const perfectSim = simulateShot(
      world,
      [directVictim, midVictim],
      {
        shooterId: "shooter",
        gadgetId: "gale_mortar",
        origin: { x: cx, y: cy + 2.5, z: cz },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.3,
        perfectLaunch: true,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const perfectDirect = perfectSim.hits.find((h) => h.critterId === "direct");
    expect(perfectDirect?.directHit).toBe(true);
    expect(perfectDirect?.perfectLaunch).toBe(true);
    expect(perfectDirect?.damage).toBe(48);

    // Twin Shoulder Pod mini-dart uses rebalanced baseDamage: 12
    const twinPodSim = simulateShot(
      world,
      [directVictim],
      {
        shooterId: "shooter",
        gadgetId: "gale_mortar",
        origin: { x: cx, y: cy + 2.5, z: cz },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.3,
        species: "norway_rat",
        equipped: { offense: "twin_pod" },
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    expect(twinPodSim.impacts).toHaveLength(2);
    expect(twinPodSim.impacts[1]?.baseDamage).toBe(12);

    // Point-blank Gale Scatter (<= 2.0m) sets directHit: true
    const scatterTarget = makeTargetAt("close", 1.5);
    const scatterSim = simulateShot(
      world,
      [scatterTarget],
      {
        shooterId: "shooter",
        gadgetId: "quake_club",
        origin: { x: cx, y: cy + 0.5, z: cz },
        direction: { x: 1, y: 0, z: 0 },
        power: 0.85,
        species: "norway_rat",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );
    const closeHit = scatterSim.hits.find((h) => h.critterId === "close");
    expect(closeHit?.directHit).toBe(true);
    expect(closeHit?.damage).toBe(38);

    // Plumbs perfectLaunch through MatchEngine.applyFire
    const engine = new MatchEngine(
      makeBaseConfig({
        seed: 707,
        roundDurationSec: 3600,
      }),
    );
    const snap = engine.getSnapshot();
    const p1 = snap.critters.find((c) => c.id === "p1");
    expect(p1).toBeDefined();
    if (p1) {
      const fireEvents = engine.applyFire("p1", {
        gadgetId: "gale_mortar",
        direction: { x: 0, y: -1, z: 0 },
        power: 0.25,
        perfectLaunch: true,
      });
      const shotEv = fireEvents.find((e) => e.type === "SHOT_RESOLVED");
      expect(shotEv?.type).toBe("SHOT_RESOLVED");
      if (shotEv?.type === "SHOT_RESOLVED") {
        const selfHit = shotEv.simulation.hits.find((h) => h.critterId === "p1");
        expect(selfHit?.perfectLaunch).toBe(true);
        expect(selfHit?.directHit).toBe(true);
        expect(selfHit?.damage).toBe(48);
      }
    }
  });

  it("applies 0.65^k diminishing multi-bomblet overlap on spore_burst so clustered bomblets cannot 1-shot KO critters", () => {
    const world = new SdfWorld(707, "emerald_spire", "duel");
    const cx = world.centerX;
    const cz = world.centerZ;
    const cy = world.getSurfaceY(cx, cz) ?? 12;

    const victim: CritterState = {
      id: "victim",
      name: "Victim",
      species: "norway_rat",
      isBot: false,
      team: null,
      seatIndex: 1,
      connected: true,
      position: { x: cx, y: cy, z: cz },
      velocity: { x: 0, y: 0, z: 0 },
      yaw: 0,
      pitch: 0,
      hp: 130,
      maxHp: 130,
      moveStamina: 100,
      maxMoveDistance: 14,
      alive: true,
      evoCharge: 0,
      pendingEvoDraft: false,
      equipped: {},
      apex: null,
      coins: 100,
      loadout: ["gale_mortar"],
      gadgetCharges: makeGadgetCharges(),
      roundShieldRemaining: 0,
      kills: 0,
      damageDealt: 0,
      podsCollected: 0,
      score: 0,
      droneNudgeUsedThisTurn: false,
      retreatBurrowUsedThisTurn: false,
      skyBomberDropUsedThisTurn: false,
      grappleUsedThisTurn: false,
      actedThisRound: true,
      colorIndex: 1,
      color: "#38bdf8",
    };

    const edgeX = cx + 2.4;
    const edgeY = world.getSurfaceY(edgeX, cz) ?? cy;
    const bombletVictim: CritterState = {
      ...victim,
      id: "bomblet_victim",
      name: "BombletVictim",
      seatIndex: 2,
      position: { x: edgeX, y: edgeY, z: cz },
    };

    const sim = simulateShot(
      world,
      [victim, bombletVictim],
      {
        shooterId: "shooter",
        gadgetId: "spore_burst",
        origin: { x: cx, y: cy + 3.0, z: cz },
        direction: { x: 0, y: -1, z: 0 },
        power: 0.2,
        species: "mole",
        equipped: {},
        apex: null,
      },
      { x: 0, y: 0, z: 0 },
      1.5,
    );

    expect(sim.impacts).toHaveLength(5);
    const centerHit = sim.hits.find((h) => h.critterId === "victim");
    const ringHit = sim.hits.find((h) => h.critterId === "bomblet_victim");
    expect(centerHit).toBeDefined();
    expect(ringHit).toBeDefined();
    // 5 bomblets on a 2.4m ring with 0.65^k diminishing overlap deal fair damage without 1-shot KO'ing 130 HP Rat
    expect(centerHit?.damage ?? 0).toBeGreaterThanOrEqual(12);
    expect(centerHit?.damage ?? 0).toBeLessThan(40);
    expect(centerHit?.knockedOut).toBe(false);
    // Even standing directly on a bomblet with adjacent overlap, damage stays well under 70 (no 1-shot nuke!)
    expect(ringHit?.directHit).toBe(true);
    expect(ringHit?.damage ?? 0).toBeGreaterThanOrEqual(22);
    expect(ringHit?.damage ?? 0).toBeLessThan(70);
    expect(ringHit?.knockedOut).toBe(false);
  });

  it("applies deterministic distance-scaled, visor-halved, turn-tightening bot dispersion while preserving self-blast safety", () => {
    // 1. Pure dispersion properties: deterministic, distance-scaled, visor-halved, up to 40% tighter late in round
    const dNear = computeBotAimDispersion(1, 0, 1, 8, false, false);
    const dNearRepeat = computeBotAimDispersion(1, 0, 1, 8, false, false);
    expect(dNear).toEqual(dNearRepeat);

    const dFar = computeBotAimDispersion(1, 0, 1, 34, false, false);
    expect(dFar.maxYawRad).toBeGreaterThan(dNear.maxYawRad);
    expect(dFar.maxPowerOffset).toBeGreaterThan(dNear.maxPowerOffset);
    expect(dFar.maxYawRad).toBeCloseTo(0.055, 5);
    expect(dFar.maxPowerOffset).toBeCloseTo(0.065, 5);
    expect(Math.abs(dFar.yawOffsetRad)).toBeLessThanOrEqual(dFar.maxYawRad + 1e-9);
    expect(Math.abs(dFar.powerOffset)).toBeLessThanOrEqual(
      dFar.maxPowerOffset + 1e-9,
    );

    // Minimum distance amplitude matches 0.025 rad yaw / 0.03 power
    const dMin = computeBotAimDispersion(1, 0, 1, 6, false, false);
    expect(dMin.maxYawRad).toBeCloseTo(0.025, 5);
    expect(dMin.maxPowerOffset).toBeCloseTo(0.03, 5);

    // Optic Visor cuts dispersion cleanly in half
    const dFarVisor = computeBotAimDispersion(1, 0, 1, 34, true, false);
    expect(dFarVisor.maxYawRad).toBeCloseTo(dFar.maxYawRad * 0.5, 6);
    expect(dFarVisor.maxPowerOffset).toBeCloseTo(dFar.maxPowerOffset * 0.5, 6);
    expect(dFarVisor.yawOffsetRad).toBeCloseTo(dFar.yawOffsetRad * 0.5, 6);
    expect(dFarVisor.powerOffset).toBeCloseTo(dFar.powerOffset * 0.5, 6);

    // Later turns in a round tighten smoothly by up to 40% (turn 9+ = 0.6x turn 1)
    const dTurn5 = computeBotAimDispersion(5, 0, 1, 34, false, false);
    const dTurn9 = computeBotAimDispersion(9, 0, 1, 34, false, false);
    const dTurn15 = computeBotAimDispersion(15, 0, 1, 34, false, false);
    expect(dTurn5.maxYawRad).toBeCloseTo(dFar.maxYawRad * 0.8, 6);
    expect(dTurn9.maxYawRad).toBeCloseTo(dFar.maxYawRad * 0.6, 6);
    expect(dTurn15.maxYawRad).toBeCloseTo(dFar.maxYawRad * 0.6, 6);

    // 2. End-to-end planBotTurn self-blast safety across multiple seeds & turns after dispersion
    for (const seed of [101, 202, 303]) {
      const eng = new MatchEngine(
        makeBaseConfig({
          seed,
          roundDurationSec: 3600,
          players: [
            {
              id: "bot-1",
              name: "BotMole",
              species: "mole",
              isBot: true,
              color: "#f97316",
              startingLoadout: ["gale_mortar", "spore_burst", "burrow_bore"],
            },
            {
              id: "p2",
              name: "Rival",
              species: "badger",
              isBot: false,
              color: "#38bdf8",
              startingLoadout: ["gale_mortar"],
            },
          ],
        }),
      );
      const snap = eng.getSnapshot();
      const plan = planBotTurn(snap, eng.world, "bot-1");
      expect(plan.power).toBeGreaterThanOrEqual(0.25);
      expect(plan.power).toBeLessThanOrEqual(1.0);
      const botBefore = snap.critters.find((c) => c.id === "bot-1");
      expect(botBefore).toBeDefined();
      if (botBefore) {
        eng.applyMove("bot-1", plan.moveTarget, 0, 0);
        const events = eng.applyFire("bot-1", {
          gadgetId: plan.gadgetId,
          direction: plan.direction,
          power: plan.power,
          ...(plan.droneTarget ? { droneTarget: plan.droneTarget } : {}),
        });
        const shot = events.find((e) => e.type === "SHOT_RESOLVED");
        expect(shot).toBeDefined();
        if (shot?.type === "SHOT_RESOLVED") {
          const selfHit = shot.simulation.hits.find(
            (h) => h.critterId === "bot-1",
          );
          expect(selfHit).toBeUndefined();
        }
      }
    }
  });
});
