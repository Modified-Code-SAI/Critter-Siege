import { describe, expect, it } from "vitest";
import {
  MatchEngine,
  SdfWorld,
  computeCritterStats,
  getArcPresetPitch,
  type CritterState,
  type EvoPodState,
  type MatchConfig,
  type OverdriveGadgetId,
  type StandardGadgetId,
  type Vec3,
} from "@critter/shared";
import {
  LocalMovementController,
  type LocalMovementHooks,
} from "../src/game/localMovementController.js";
import {
  computeTabletopGadgetAim,
  raymarchSdfSurface,
  resolveTabletopCursorTarget,
} from "../src/game/tabletopAim.js";

function makeCritter(
  overrides: Partial<CritterState> & { id: string },
): CritterState {
  const defaultCharges: Record<
    StandardGadgetId | OverdriveGadgetId,
    number | null
  > = {
    gale_mortar: null,
    quake_club: null,
    vine_grapple: 6,
    spore_burst: 2,
    burrow_bore: 2,
    seeker_firefly: 1,
    gravity_mine: 1,
    shock_magnet: 1,
    mend_brew: 1,
    napalm_bomb: 0,
    thunder_barrage: 0,
    meteor_swarm: 0,
    singularity_rift: 0,
    acorn_nuke: 0,
  };

  return {
    name: overrides.id,
    species: "mole",
    isBot: false,
    team: null,
    seatIndex: 0,
    connected: true,
    position: { x: 20, y: 10, z: 20 },
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    hp: 150,
    maxHp: 150,
    moveStamina: 100,
    maxMoveDistance: 14,
    alive: true,
    evoCharge: 0,
    pendingEvoDraft: false,
    equipped: {},
    apex: null,
    coins: 0,
    loadout: ["gale_mortar", "quake_club", "vine_grapple"],
    gadgetCharges: defaultCharges,
    speciesSkillId: "seismic_tunnel",
    speciesSkillCharges: 1,
    mendBrewPurchasedThisRound: 0,
    kills: 0,
    damageDealt: 0,
    podsCollected: 0,
    score: 0,
    droneNudgeUsedThisTurn: false,
    retreatBurrowUsedThisTurn: false,
    skyBomberDropUsedThisTurn: false,
    grappleUsedThisTurn: false,
    colorIndex: 0,
    color: "#38bdf8",
    ...overrides,
  };
}

describe("Tabletop SDF Cursor Aim & Camera-Relative Movement", () => {
  it("raymarchSdfSurface hits sculpted island terrain tightly and falls back to water plane over open ocean", () => {
    const world = new SdfWorld(42, "emerald_spire", "duel");
    const spawn = world.findSpawnPoints(1)[0];
    expect(spawn).toBeDefined();
    if (!spawn) return;

    // Cast straight down from above island plateau -> tight SDF zero-surface hit
    const terrainHit = raymarchSdfSurface(
      world,
      { x: spawn.x, y: spawn.y + 18, z: spawn.z },
      { x: 0, y: -1, z: 0 },
      1.8,
    );
    expect(terrainHit).not.toBeNull();
    expect(terrainHit?.hitTerrain).toBe(true);
    expect(terrainHit?.point.x).toBeCloseTo(spawn.x, 2);
    expect(terrainHit?.point.z).toBeCloseTo(spawn.z, 2);
    expect(Math.abs((terrainHit?.point.y ?? 0) - spawn.y)).toBeLessThan(0.35);

    // Cast downward over open ocean outside island -> clean ocean plane fallback
    const waterHit = raymarchSdfSurface(
      world,
      { x: -12, y: 20, z: -12 },
      { x: -0.2, y: -1, z: -0.1 },
      2.25,
    );
    expect(waterHit).not.toBeNull();
    expect(waterHit?.hitTerrain).toBe(false);
    expect(waterHit?.point.y).toBeCloseTo(2.25, 4);
    expect(waterHit?.point.x).toBeLessThan(-12);

    // Zero or non-finite ray returns null safely
    expect(
      raymarchSdfSurface(world, { x: 10, y: 20, z: 10 }, { x: 0, y: 0, z: 0 }, 1.8),
    ).toBeNull();
    expect(
      raymarchSdfSurface(
        world,
        { x: Number.NaN, y: 20, z: 10 },
        { x: 0, y: -1, z: 0 },
        1.8,
      ),
    ).toBeNull();
  });

  it("resolveTabletopCursorTarget snaps to living enemies (2.2m), excludes local/dead/2v2 allies, and snaps to Evo Pods only for Vine Grapple", () => {
    const world = new SdfWorld(77, "emerald_spire", "duel");
    const critters: CritterState[] = [
      makeCritter({
        id: "me",
        name: "HeroMole",
        team: "A",
        position: { x: 16, y: 10, z: 16 },
      }),
      makeCritter({
        id: "ally",
        name: "AllyBadger",
        team: "A",
        position: { x: 24, y: 10, z: 24 },
      }),
      makeCritter({
        id: "rival",
        name: "EnemyRat",
        team: "B",
        position: { x: 36, y: 10, z: 36 },
      }),
      makeCritter({
        id: "dead-rival",
        name: "KOEnemy",
        team: "B",
        alive: false,
        hp: 0,
        position: { x: 42, y: 10, z: 42 },
      }),
    ];

    // 1. Ray passing within 1.5m of living enemy snaps tightly to rival
    const enemyTarget = resolveTabletopCursorTarget({
      world,
      rayOrigin: { x: 37.2, y: 30, z: 36 },
      rayDir: { x: 0, y: -1, z: 0 },
      fallbackPlaneY: 1.8,
      critters,
      localPlayerId: "me",
      selectedGadget: "gale_mortar",
      mode: "2v2",
    });
    expect(enemyTarget).not.toBeNull();
    expect(enemyTarget?.hoveredEnemyId).toBe("rival");
    expect(enemyTarget?.hoveredEnemyName).toBe("EnemyRat");
    expect(enemyTarget?.point).toEqual({ x: 36, y: 10.4, z: 36 });

    // 2. Ray passing directly over 2v2 ally MUST NOT snap as enemy
    const allyRay = resolveTabletopCursorTarget({
      world,
      rayOrigin: { x: 24, y: 30, z: 24 },
      rayDir: { x: 0, y: -1, z: 0 },
      fallbackPlaneY: 1.8,
      critters,
      localPlayerId: "me",
      selectedGadget: "seeker_firefly",
      mode: "2v2",
    });
    expect(allyRay?.hoveredEnemyId).toBeNull();

    // 3. Ray passing directly over local player or dead rival MUST NOT snap as enemy
    const localRay = resolveTabletopCursorTarget({
      world,
      rayOrigin: { x: 16, y: 30, z: 16 },
      rayDir: { x: 0, y: -1, z: 0 },
      fallbackPlaneY: 1.8,
      critters,
      localPlayerId: "me",
      selectedGadget: "gale_mortar",
      mode: "2v2",
    });
    expect(localRay?.hoveredEnemyId).toBeNull();

    const deadRay = resolveTabletopCursorTarget({
      world,
      rayOrigin: { x: 42, y: 30, z: 42 },
      rayDir: { x: 0, y: -1, z: 0 },
      fallbackPlaneY: 1.8,
      critters,
      localPlayerId: "me",
      selectedGadget: "gale_mortar",
      mode: "2v2",
    });
    expect(deadRay?.hoveredEnemyId).toBeNull();

    // 4. Uncollected Evo Pod within grapple reach snaps when vine_grapple is equipped, NOT when gale_mortar is equipped
    const pod: EvoPodState = {
      id: "pod-1",
      position: { x: 24, y: 12, z: 16 },
      collected: false,
      spawnedAtTurn: 2,
      parachuting: false,
    };
    const podGrappleHit = resolveTabletopCursorTarget({
      world,
      rayOrigin: { x: 25.0, y: 30, z: 16 },
      rayDir: { x: 0, y: -1, z: 0 },
      fallbackPlaneY: 1.8,
      critters,
      localPlayerId: "me",
      selectedGadget: "vine_grapple",
      mode: "2v2",
      evoPods: [pod],
      localOrigin: { x: 16, y: 10.6, z: 16 },
      grappleReach: 18,
    });
    expect(podGrappleHit?.hoveredPod).toBe(true);
    expect(podGrappleHit?.point).toEqual(pod.position);

    const podMortarHit = resolveTabletopCursorTarget({
      world,
      rayOrigin: { x: 25.0, y: 30, z: 16 },
      rayDir: { x: 0, y: -1, z: 0 },
      fallbackPlaneY: 1.8,
      critters,
      localPlayerId: "me",
      selectedGadget: "gale_mortar",
      mode: "2v2",
      evoPods: [pod],
      localOrigin: { x: 16, y: 10.6, z: 16 },
      grappleReach: 18,
    });
    expect(podMortarHit?.hoveredPod).toBe(false);

    // 5. Target Snap-Assist toggle: snapAssist: false disables the 2.2m rival ray snap cleanly
    const snapOffTarget = resolveTabletopCursorTarget({
      world,
      rayOrigin: { x: 37.2, y: 30, z: 36 },
      rayDir: { x: 0, y: -1, z: 0 },
      fallbackPlaneY: 1.8,
      critters,
      localPlayerId: "me",
      selectedGadget: "gale_mortar",
      mode: "2v2",
      snapAssist: false,
    });
    expect(snapOffTarget).not.toBeNull();
    expect(snapOffTarget?.hoveredEnemyId).toBeNull();
    expect(snapOffTarget?.hoveredEnemyName).toBeNull();
    expect(snapOffTarget?.point.x).toBeCloseTo(37.2, 2);

    // Explicit snapAssist: true behaves identically to omitted default (snaps onto rival)
    const snapOnTarget = resolveTabletopCursorTarget({
      world,
      rayOrigin: { x: 37.2, y: 30, z: 36 },
      rayDir: { x: 0, y: -1, z: 0 },
      fallbackPlaneY: 1.8,
      critters,
      localPlayerId: "me",
      selectedGadget: "gale_mortar",
      mode: "2v2",
      snapAssist: true,
    });
    expect(snapOnTarget?.hoveredEnemyId).toBe("rival");
    expect(snapOnTarget?.point).toEqual({ x: 36, y: 10.4, z: 36 });
  });

  it("computeTabletopGadgetAim computes gadget-appropriate yaw and elevation pitch for grapple, scatter, bore, and ballistic arcs", () => {
    const origin: Vec3 = { x: 10, y: 10, z: 10 };

    // Vine Grapple: exact 3D elevation clamped [-0.85..1.15]
    const highLedge = computeTabletopGadgetAim(
      origin,
      { x: 20, y: 20, z: 10 },
      "vine_grapple",
      "direct",
    );
    expect(highLedge.yaw).toBeCloseTo(Math.PI * 0.5, 4);
    expect(highLedge.pitch).toBeCloseTo(Math.PI * 0.25, 4);

    // Gale Scatter (quake_club): clamped [-0.35..0.35]
    const scatterHigh = computeTabletopGadgetAim(
      origin,
      { x: 10, y: 25, z: 14 },
      "quake_club",
      "lob",
    );
    expect(scatterHigh.yaw).toBeCloseTo(0, 4);
    expect(scatterHigh.pitch).toBeCloseTo(0.35, 4);

    // Burrow Bore: direct elevation within 45m, flat preset beyond 45m
    const boreNear = computeTabletopGadgetAim(
      origin,
      { x: 20, y: 13, z: 10 },
      "burrow_bore",
      "lob",
    );
    expect(boreNear.pitch).toBeCloseTo(Math.atan2(3, 10), 4);

    const boreFar = computeTabletopGadgetAim(
      origin,
      { x: 70, y: 25, z: 10 },
      "burrow_bore",
      "lob",
    );
    expect(boreFar.pitch).toBeCloseTo(getArcPresetPitch("direct", "burrow_bore"), 4);

    // Standard ballistic weapons follow FLAT / HIGH LOB arc preset pitch cleanly
    const mortarFlat = computeTabletopGadgetAim(
      origin,
      { x: 25, y: 18, z: 10 },
      "gale_mortar",
      "direct",
    );
    const mortarLob = computeTabletopGadgetAim(
      origin,
      { x: 25, y: 18, z: 10 },
      "gale_mortar",
      "lob",
    );
    expect(mortarFlat.yaw).toBeCloseTo(Math.PI * 0.5, 4);
    expect(mortarFlat.pitch).toBeCloseTo(getArcPresetPitch("direct", "gale_mortar"), 4);
    expect(mortarLob.pitch).toBeCloseTo(getArcPresetPitch("lob", "gale_mortar"), 4);
  });

  it("LocalMovementController walks camera-relative along moveBasisYaw independently of critter aim yaw", () => {
    const config: MatchConfig = {
      matchId: "tabletop-walk",
      roomCode: "WALK",
      seed: 42,
      theme: "emerald_spire",
      mode: "ffa",
      mapScale: "duel",
      maxRounds: 3,
      players: [
        { id: "p1", name: "Mole", species: "mole", color: "#f97316" },
        { id: "p2", name: "Rat", species: "norway_rat", color: "#38bdf8", isBot: true },
      ],
    };
    const engine = new MatchEngine(config);
    const state = engine.getSnapshot();
    const p1 = state.critters[0];
    expect(p1).toBeDefined();
    if (!p1) return;

    const stats = computeCritterStats(p1.species, p1.equipped);
    const movement = new LocalMovementController();
    movement.syncFromSnapshot(p1, state, true, false, false);
    const startX = movement.pos.x;
    const startZ = movement.pos.z;

    const hooks: LocalMovementHooks = {
      onSendMove: () => undefined,
      onSpawnSplash: () => undefined,
      onPlaySplash: () => undefined,
      onPlayJump: () => undefined,
      onPlayBackflip: () => undefined,
      onTriggerBackflipAnim: () => undefined,
      onTriggerLandingSquash: () => undefined,
      onShowToast: () => undefined,
    };

    // Critter faces +Z (yaw = 0), while Tabletop camera faces +X (moveBasisYaw = PI/2).
    // Pressing W (forward = +1) MUST move primarily along +X (not +Z)!
    movement.step(
      0.05,
      100,
      engine.world,
      p1,
      stats,
      state,
      1, // forward (W)
      0,
      false,
      false,
      false,
      0, // critter aim yaw (+Z)
      0.32,
      hooks,
      Math.PI * 0.5, // camera forward yaw (+X)
    );

    const dx = movement.pos.x - startX;
    const dz = movement.pos.z - startZ;
    expect(dx).toBeGreaterThan(0.1);
    expect(Math.abs(dz)).toBeLessThan(0.02);
  });
});
