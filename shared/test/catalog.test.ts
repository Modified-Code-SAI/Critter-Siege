import { describe, expect, it } from "vitest";
import {
  APEX_CATALOG,
  DEFAULT_MAX_ROUNDS,
  DEFAULT_ROUND_DURATION_SEC,
  DEFAULT_STARTING_COINS,
  FINAL_MINUTE_WINDOW_SEC,
  GADGET_CATALOG,
  GAME_TITLE,
  MAX_LOADOUT_SLOTS,
  MUTATION_CATALOG,
  OVERDRIVE_GADGET_IDS,
  ROUND_CLOCK_DURATIONS,
  SPECIES_CATALOG,
  STANDARD_GADGET_IDS,
  computeApexSynergy,
  computeCritterStats,
  createDefaultGadgetCharges,
  createRoundLoadoutCharges,
  getOverdriveGadgetForRound,
  parseClientMessage,
  resolveRoundDurationSec,
  validateAndBuildStartingLoadout,
  type GadgetId,
  type HardpointSlot,
  type MutationId,
} from "@critter/shared";

describe("Critter Siege catalogs & stats", () => {
  it("exports original Critter Siege title", () => {
    expect(GAME_TITLE).toBe("Critter Siege");
  });

  it("defines all 4 starter species and 2 unlockable species with exact stats", () => {
    expect(Object.keys(SPECIES_CATALOG).sort()).toEqual([
      "armadillo",
      "badger",
      "glider_squirrel",
      "hedgehog",
      "mole",
      "norway_rat",
    ]);

    expect(SPECIES_CATALOG.mole).toMatchObject({
      id: "mole",
      name: "Tunnel Mole",
      starter: true,
      unlockCost: 0,
      baseHp: 140,
      moveSpeed: 3.6,
      jumpImpulse: 9.8,
      carveBonus: 1.2,
      knockbackResist: 0,
      grappleReachBonus: 1.0,
      podMagnetRadius: 1.4,
      airControl: 0.35,
      retreatRollBoost: 1.0,
      meleeThorns: 0,
    });

    expect(SPECIES_CATALOG.norway_rat).toMatchObject({
      id: "norway_rat",
      name: "Norway Rat",
      starter: true,
      unlockCost: 0,
      baseHp: 130,
      moveSpeed: 4.2,
      jumpImpulse: 10.8,
      podMagnetRadius: 2.3,
      airControl: 0.4,
    });

    expect(SPECIES_CATALOG.badger).toMatchObject({
      id: "badger",
      name: "Ridge Badger",
      starter: true,
      unlockCost: 0,
      baseHp: 170,
      moveSpeed: 3.3,
      jumpImpulse: 9.6,
      knockbackResist: 0.2,
      airControl: 0.3,
    });

    expect(SPECIES_CATALOG.glider_squirrel).toMatchObject({
      id: "glider_squirrel",
      name: "Glider Squirrel",
      starter: true,
      unlockCost: 0,
      baseHp: 135,
      moveSpeed: 3.8,
      jumpImpulse: 10.2,
      grappleReachBonus: 1.15,
      airControl: 0.75,
    });

    expect(SPECIES_CATALOG.hedgehog).toMatchObject({
      id: "hedgehog",
      name: "Quill Hedgehog",
      starter: false,
      unlockCost: 80,
      baseHp: 150,
      moveSpeed: 3.5,
      meleeThorns: 18,
    });

    expect(SPECIES_CATALOG.armadillo).toMatchObject({
      id: "armadillo",
      name: "Plated Armadillo",
      starter: false,
      unlockCost: 110,
      baseHp: 160,
      moveSpeed: 3.5,
      knockbackResist: 0.15,
      retreatRollBoost: 1.45,
    });
  });

  it("maps all 8 mutations to the 4 hardpoint slots", () => {
    const slotCounts: Record<HardpointSlot, number> = {
      back: 0,
      legs: 0,
      offense: 0,
      crest: 0,
    };

    for (const mut of Object.values(MUTATION_CATALOG)) {
      slotCounts[mut.slot] += 1;
    }

    expect(Object.keys(MUTATION_CATALOG)).toHaveLength(8);
    expect(slotCounts).toEqual({
      back: 2,
      legs: 2,
      offense: 2,
      crest: 2,
    });

    expect(MUTATION_CATALOG.glider_wings.slot).toBe("back");
    expect(MUTATION_CATALOG.bramble_shell.slot).toBe("back");
    expect(MUTATION_CATALOG.spring_paws.slot).toBe("legs");
    expect(MUTATION_CATALOG.anchor_talons.slot).toBe("legs");
    expect(MUTATION_CATALOG.twin_pod.slot).toBe("offense");
    expect(MUTATION_CATALOG.burrow_claws.slot).toBe("offense");
    expect(MUTATION_CATALOG.optic_visor.slot).toBe("crest");
    expect(MUTATION_CATALOG.aegis_crest.slot).toBe("crest");
  });

  it("computes Apex synergies for all 4 named pairs, hybrid fallback, and null", () => {
    expect(Object.keys(APEX_CATALOG)).toHaveLength(5);

    expect(computeApexSynergy({})).toBeNull();
    expect(
      computeApexSynergy({
        back: "glider_wings",
        legs: "spring_paws",
      }),
    ).toBeNull();

    expect(
      computeApexSynergy({
        back: "glider_wings",
        offense: "twin_pod",
      }),
    ).toBe("sky_bomber");

    expect(
      computeApexSynergy({
        back: "bramble_shell",
        legs: "anchor_talons",
      }),
    ).toBe("bastion_tank");

    expect(
      computeApexSynergy({
        offense: "burrow_claws",
        legs: "spring_paws",
      }),
    ).toBe("tunnel_sapper");

    expect(
      computeApexSynergy({
        offense: "burrow_claws",
        crest: "aegis_crest",
      }),
    ).toBe("tunnel_sapper");

    expect(
      computeApexSynergy({
        offense: "twin_pod",
        crest: "optic_visor",
      }),
    ).toBe("siege_sniper");

    // 3+ parts with no named pair -> apex_hybrid
    expect(
      computeApexSynergy({
        back: "glider_wings",
        legs: "anchor_talons",
        crest: "optic_visor",
      }),
    ).toBe("apex_hybrid");
  });

  it("computes combined critter stats with equipped mutations", () => {
    const baseMole = computeCritterStats("mole", {});
    expect(baseMole.maxHp).toBe(140);
    expect(baseMole.carveMultiplier).toBeCloseTo(1.2, 4);
    expect(baseMole.enablesGlide).toBe(false);
    expect(baseMole.apex).toBeNull();

    const equipped: Partial<Record<HardpointSlot, MutationId>> = {
      back: "bramble_shell",
      legs: "anchor_talons",
      offense: "burrow_claws",
      crest: "aegis_crest",
    };
    const tankBadger = computeCritterStats("badger", equipped);
    // 170 + 30 + 15 + 25 = 240
    expect(tankBadger.maxHp).toBe(240);
    expect(tankBadger.meleeThorns).toBe(15);
    expect(tankBadger.roundShieldHits).toBe(1);
    expect(tankBadger.slopeCling).toBe(true);
    expect(tankBadger.enablesRetreatBurrow).toBe(true);
    expect(tankBadger.carveMultiplier).toBeCloseTo(1.3, 4);
    expect(tankBadger.apex).toBe("bastion_tank");

    const skySniper = computeCritterStats("glider_squirrel", {
      back: "glider_wings",
      legs: "spring_paws",
      offense: "twin_pod",
      crest: "optic_visor",
    });
    expect(skySniper.enablesGlide).toBe(true);
    expect(skySniper.fallDamageResist).toBe(0.5);
    expect(skySniper.bonusMiniDart).toBe(true);
    expect(skySniper.extendedTrajectory).toBe(true);
    expect(skySniper.mobilityBonus).toBe(65);
    expect(skySniper.moveSpeed).toBeCloseTo(3.8 * 1.65, 4);
    expect(skySniper.jumpImpulse).toBeCloseTo(10.2 * 1.22, 4);
    expect(skySniper.carveMultiplier).toBeCloseTo(1.6, 4);
    expect(skySniper.apex).toBe("sky_bomber");
  });

  it("initializes default gadget charges and optional bonus lobby gadget", () => {
    const standardCharges = createDefaultGadgetCharges();
    expect(standardCharges.gale_mortar).toBeNull();
    expect(standardCharges.vine_grapple).toBe(6);
    expect(standardCharges.seeker_firefly).toBe(1);
    expect(standardCharges.gravity_mine).toBe(0);

    const withBonus = createDefaultGadgetCharges("gravity_mine");
    expect(withBonus.gravity_mine).toBe(1);
    expect(withBonus.prism_wall).toBe(0);
  });

  it("defines all 10 standard Siege Coin abilities + 5 escalating Overdrive super-weapons and configurable round clocks", () => {
    expect(DEFAULT_MAX_ROUNDS).toBe(5);
    expect(DEFAULT_ROUND_DURATION_SEC).toBe(120);
    expect(FINAL_MINUTE_WINDOW_SEC).toBe(60);
    expect(ROUND_CLOCK_DURATIONS).toEqual({
      blitz: 120,
      standard: 180,
      classic: 300,
    });
    expect(resolveRoundDurationSec()).toBe(120);
    expect(resolveRoundDurationSec("blitz")).toBe(120);
    expect(resolveRoundDurationSec("standard")).toBe(180);
    expect(resolveRoundDurationSec("classic")).toBe(300);
    expect(resolveRoundDurationSec("blitz", 45)).toBe(45);
    expect(resolveRoundDurationSec("classic", 2)).toBe(5);
    expect(DEFAULT_STARTING_COINS).toBe(100);
    expect(MAX_LOADOUT_SLOTS).toBe(6);

    expect(STANDARD_GADGET_IDS).toHaveLength(10);
    expect(OVERDRIVE_GADGET_IDS).toEqual([
      "napalm_bomb",
      "thunder_barrage",
      "meteor_swarm",
      "singularity_rift",
      "acorn_nuke",
    ]);
    expect(Object.keys(GADGET_CATALOG)).toHaveLength(15);

    expect(getOverdriveGadgetForRound(0)).toBe("napalm_bomb");
    expect(getOverdriveGadgetForRound(1)).toBe("napalm_bomb");
    expect(getOverdriveGadgetForRound(2)).toBe("thunder_barrage");
    expect(getOverdriveGadgetForRound(3)).toBe("meteor_swarm");
    expect(getOverdriveGadgetForRound(4)).toBe("singularity_rift");
    expect(getOverdriveGadgetForRound(5)).toBe("acorn_nuke");
    expect(getOverdriveGadgetForRound(9)).toBe("acorn_nuke");

    const standardNonBonus = STANDARD_GADGET_IDS.map(
      (id) => GADGET_CATALOG[id],
    ).filter((g) => !g.bonusLobbyOnly);
    const bonus = STANDARD_GADGET_IDS.map((id) => GADGET_CATALOG[id]).filter(
      (g) => g.bonusLobbyOnly,
    );
    const overdrive = OVERDRIVE_GADGET_IDS.map((id) => GADGET_CATALOG[id]);

    expect(standardNonBonus).toHaveLength(7);
    expect(bonus).toHaveLength(3);
    expect(overdrive).toHaveLength(5);

    for (let i = 0; i < OVERDRIVE_GADGET_IDS.length; i++) {
      const id = OVERDRIVE_GADGET_IDS[i];
      expect(id).toBeDefined();
      if (!id) continue;
      expect(GADGET_CATALOG[id]).toMatchObject({
        id,
        isOverdrive: true,
        overdriveRound: i + 1,
        bonusLobbyOnly: false,
        unlockCost: 0,
        chargesPerRound: 0,
        startingCharges: 1,
        shopCost: 0,
        refillCost: 0,
        turnEnding: true,
      });
    }

    expect(GADGET_CATALOG.napalm_bomb).toMatchObject({
      name: "Napalm Firebomb",
      windAffected: true,
      baseDamage: 38,
      carveRadius: 2.5,
      knockback: 10,
      subSporeCount: 6,
    });
    expect(GADGET_CATALOG.thunder_barrage).toMatchObject({
      name: "Thunderhead Strike",
      windAffected: false,
      baseDamage: 46,
      carveRadius: 2.7,
      knockback: 14,
    });
    expect(GADGET_CATALOG.meteor_swarm).toMatchObject({
      name: "Meteor Swarm",
      windAffected: false,
      baseDamage: 50,
      carveRadius: 3.1,
      knockback: 16,
    });
    expect(GADGET_CATALOG.singularity_rift).toMatchObject({
      name: "Singularity Rift",
      windAffected: true,
      baseDamage: 84,
      carveRadius: 4.8,
      knockback: 22,
    });
    expect(GADGET_CATALOG.acorn_nuke).toMatchObject({
      name: "Acorn Nuke",
      windAffected: true,
      baseDamage: 140,
      carveRadius: 7.5,
      knockback: 28,
    });

    expect(GADGET_CATALOG.gale_mortar).toMatchObject({
      id: "gale_mortar",
      name: "Gale Mortar",
      chargesPerRound: null,
      startingCharges: null,
      shopCost: 0,
      refillCost: 0,
      freeStarter: true,
      turnEnding: true,
      windAffected: true,
      baseDamage: 44,
      carveRadius: 3.2,
      knockback: 11,
      bonusLobbyOnly: false,
    });

    expect(GADGET_CATALOG.quake_club).toMatchObject({
      id: "quake_club",
      name: "Gale Scatter",
      description:
        "Wide-cone pneumatic wind shotgun that blasts rivals back with a spreading gale gust.",
      chargesPerRound: null,
      startingCharges: null,
      shopCost: 25,
      refillCost: 0,
      turnEnding: true,
      windAffected: false,
      baseDamage: 38,
      carveRadius: 0.9,
      knockback: 19,
    });

    expect(GADGET_CATALOG.vine_grapple).toMatchObject({
      chargesPerRound: 6,
      startingCharges: 6,
      shopCost: 30,
      refillCost: 15,
      turnEnding: false,
      windAffected: false,
      baseDamage: 0,
      carveRadius: 0,
      knockback: 4,
    });

    expect(GADGET_CATALOG.spore_burst).toMatchObject({
      id: "spore_burst",
      name: "Scatter Bomb",
      description:
        "Bouncing iron canister that bursts into 5 fragmentation bomblets to pepper wide ridges.",
      chargesPerRound: 2,
      startingCharges: 2,
      shopCost: 50,
      refillCost: 30,
      turnEnding: true,
      windAffected: true,
      baseDamage: 22,
      carveRadius: 2.6,
      knockback: 12,
      subSporeCount: 5,
    });
    expect(GADGET_CATALOG.spore_burst.description).not.toMatch(/fungal|spore/i);

    expect(GADGET_CATALOG.burrow_bore).toMatchObject({
      chargesPerRound: 2,
      startingCharges: 2,
      shopCost: 55,
      refillCost: 30,
      turnEnding: true,
      windAffected: false,
      baseDamage: 52,
      carveRadius: 3.1,
      knockback: 10,
      tunnelDurationSec: 0.6,
    });

    expect(GADGET_CATALOG.seeker_firefly).toMatchObject({
      chargesPerRound: 1,
      startingCharges: 1,
      shopCost: 70,
      refillCost: 40,
      turnEnding: true,
      windAffected: false,
      baseDamage: 54,
      carveRadius: 3.0,
      knockback: 11,
      requiresDronePing: true,
    });

    expect(GADGET_CATALOG.gravity_mine).toMatchObject({
      bonusLobbyOnly: true,
      unlockCost: 90,
      chargesPerRound: 0,
      startingCharges: 2,
      shopCost: 55,
      refillCost: 30,
      turnEnding: true,
      baseDamage: 38,
      carveRadius: 2.2,
      knockback: -14,
    });

    expect(GADGET_CATALOG.prism_wall).toMatchObject({
      bonusLobbyOnly: true,
      unlockCost: 90,
      chargesPerRound: 0,
      startingCharges: 2,
      shopCost: 35,
      refillCost: 20,
      turnEnding: false,
      baseDamage: 0,
      carveRadius: 0,
      knockback: 0,
    });

    expect(GADGET_CATALOG.shock_magnet).toMatchObject({
      bonusLobbyOnly: true,
      unlockCost: 110,
      chargesPerRound: 0,
      startingCharges: 2,
      shopCost: 60,
      refillCost: 35,
      turnEnding: true,
      baseDamage: 46,
      carveRadius: 1.8,
      knockback: 14,
    });

    expect(GADGET_CATALOG.mend_brew).toMatchObject({
      id: "mend_brew",
      name: "Mend Brew",
      bonusLobbyOnly: false,
      unlockCost: 0,
      chargesPerRound: 2,
      startingCharges: 2,
      shopCost: 40,
      refillCost: 25,
      healAmount: 45,
      turnEnding: false,
      windAffected: false,
      baseDamage: 0,
      carveRadius: 0,
      knockback: 0,
    });

    // Tactical 4-6 turn duel pacing invariants:
    // 3 direct Burrow Bores KO a Mole (2 do not), 4 direct Mortars KO a Badger (3 do not), and Acorn Nuke deletes Mole/Rat/Squirrel
    expect(GADGET_CATALOG.burrow_bore.baseDamage * 2).toBeLessThan(
      SPECIES_CATALOG.mole.baseHp,
    );
    expect(GADGET_CATALOG.burrow_bore.baseDamage * 3).toBeGreaterThanOrEqual(
      SPECIES_CATALOG.mole.baseHp,
    );
    expect(GADGET_CATALOG.gale_mortar.baseDamage * 3).toBeLessThan(
      SPECIES_CATALOG.badger.baseHp,
    );
    expect(GADGET_CATALOG.gale_mortar.baseDamage * 4).toBeGreaterThanOrEqual(
      SPECIES_CATALOG.badger.baseHp,
    );
    expect(GADGET_CATALOG.acorn_nuke.baseDamage).toBeGreaterThanOrEqual(
      SPECIES_CATALOG.mole.baseHp,
    );
    expect(MUTATION_CATALOG.optic_visor.description).toBe(
      "Targeting monocle that steadies Launch Charge (-30% sweep speed), extends your wind-curved aiming guide, and boosts crater carve +25%.",
    );
  });

  it("validates starting loadouts within 100 Siege Coin budget, builds per-round charges, and excludes overdrive weapons", () => {
    const defaultKit = validateAndBuildStartingLoadout(undefined);
    const expectedDefault: GadgetId[] = [
      "gale_mortar",
      "quake_club",
      "vine_grapple",
    ];
    expect(defaultKit.loadout).toEqual(expectedDefault);
    expect(defaultKit.remainingCoins).toBe(45);
    expect(defaultKit.gadgetCharges.gale_mortar).toBeNull();
    expect(defaultKit.gadgetCharges.quake_club).toBeNull();
    expect(defaultKit.gadgetCharges.vine_grapple).toBe(6);
    expect(defaultKit.gadgetCharges.mend_brew).toBe(0);
    for (const oid of OVERDRIVE_GADGET_IDS) {
      expect(defaultKit.gadgetCharges[oid]).toBe(0);
    }

    // Overdrive weapons passed into requested startingLoadout are strictly excluded
    const filteredOverdrive = validateAndBuildStartingLoadout([
      "napalm_bomb",
      "acorn_nuke",
      "quake_club",
    ]);
    expect(filteredOverdrive.loadout).toEqual(["gale_mortar", "quake_club"]);
    expect(filteredOverdrive.gadgetCharges.napalm_bomb).toBe(0);
    expect(filteredOverdrive.gadgetCharges.acorn_nuke).toBe(0);

    // Custom loadout: keeps free gale_mortar in slot 1, deduplicates, enforces 100-coin cap
    const customKit = validateAndBuildStartingLoadout([
      "quake_club", // 25 -> 75 left
      "quake_club", // duplicate ignored
      "vine_grapple", // 30 -> 45 left
      "mend_brew", // 40 -> 5 left
      "seeker_firefly", // 70 > 5 -> skipped
    ]);
    expect(customKit.loadout).toEqual([
      "gale_mortar",
      "quake_club",
      "vine_grapple",
      "mend_brew",
    ]);
    expect(customKit.remainingCoins).toBe(5);
    expect(customKit.gadgetCharges).toEqual(
      createRoundLoadoutCharges(customKit.loadout),
    );
    expect(customKit.gadgetCharges.mend_brew).toBe(2);
    expect(customKit.gadgetCharges.seeker_firefly).toBe(0);

    // Enforces MAX_LOADOUT_SLOTS (6) even with large coin budget
    const cappedKit = validateAndBuildStartingLoadout(
      [
        "quake_club",
        "vine_grapple",
        "mend_brew",
        "prism_wall",
        "spore_burst",
        "burrow_bore",
        "seeker_firefly",
      ],
      1000,
    );
    expect(cappedKit.loadout).toHaveLength(6);
    expect(cappedKit.loadout[0]).toBe("gale_mortar");
    expect(cappedKit.loadout).not.toContain("burrow_bore");
  });
});

describe("WebSocket client message parser", () => {
  it("accepts valid ClientMessage payloads", () => {
    expect(
      parseClientMessage({
        type: "CREATE_ROOM",
        playerName: "Sapper",
        species: "mole",
        theme: "emerald_spire",
        mode: "ffa",
        botCount: 2,
      }),
    ).toEqual({
      type: "CREATE_ROOM",
      playerName: "Sapper",
      species: "mole",
      theme: "emerald_spire",
      mode: "ffa",
      botCount: 2,
    });

    expect(
      parseClientMessage({
        type: "JOIN_ROOM",
        roomCode: "abcd",
        playerName: "Bandit",
        species: "norway_rat",
      }),
    ).toEqual({
      type: "JOIN_ROOM",
      roomCode: "ABCD",
      playerName: "Bandit",
      species: "norway_rat",
    });

    expect(
      parseClientMessage({
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: { x: 1, y: 2, z: 3 },
        direction: { x: 0, y: 0.5, z: 0.86 },
        power: 0.75,
      }),
    ).toEqual({
      type: "FIRE_ACTION",
      gadgetId: "gale_mortar",
      origin: { x: 1, y: 2, z: 3 },
      direction: { x: 0, y: 0.5, z: 0.86 },
      power: 0.75,
    });

    expect(
      parseClientMessage({
        type: "PICK_MUTATION",
        mutationId: "optic_visor",
        replaceSlot: "crest",
      }),
    ).toEqual({
      type: "PICK_MUTATION",
      mutationId: "optic_visor",
      replaceSlot: "crest",
    });

    expect(parseClientMessage({ type: "START_MATCH" })).toEqual({
      type: "START_MATCH",
    });
    expect(parseClientMessage({ type: "REROLL_DRAFT" })).toEqual({
      type: "REROLL_DRAFT",
    });

    expect(
      parseClientMessage({
        type: "RECONNECT_ROOM",
        roomCode: "WXYZ",
        playerId: "p1",
        reconnectToken: "tok-123",
      }),
    ).toEqual({
      type: "RECONNECT_ROOM",
      roomCode: "WXYZ",
      playerId: "p1",
      reconnectToken: "tok-123",
    });

    expect(
      parseClientMessage({
        type: "LOBBY_CONFIG",
        theme: "canyon_arch",
        mode: "2v2",
        botCount: 1,
        mapScale: "grand",
        species: "badger",
        team: "B",
        bonusGadget: null,
      }),
    ).toEqual({
      type: "LOBBY_CONFIG",
      theme: "canyon_arch",
      mode: "2v2",
      botCount: 1,
      mapScale: "grand",
      species: "badger",
      team: "B",
      bonusGadget: null,
    });

    expect(
      parseClientMessage({
        type: "LOBBY_CONFIG",
        theme: "mountain_spine",
        mapScale: "auto",
      }),
    ).toEqual({
      type: "LOBBY_CONFIG",
      theme: "mountain_spine",
      mapScale: "auto",
    });

    expect(
      parseClientMessage({
        type: "CREATE_ROOM",
        playerName: "Sapper",
        species: "mole",
        mapScale: "duel",
      }),
    ).toEqual({
      type: "CREATE_ROOM",
      playerName: "Sapper",
      species: "mole",
      mapScale: "duel",
    });

    expect(
      parseClientMessage({
        type: "MOVE_STATE",
        position: { x: 2, y: 5, z: -1 },
        velocity: { x: 0, y: 0, z: 0 },
        yaw: 1.57,
      }),
    ).toEqual({
      type: "MOVE_STATE",
      position: { x: 2, y: 5, z: -1 },
      velocity: { x: 0, y: 0, z: 0 },
      yaw: 1.57,
    });

    expect(
      parseClientMessage({
        type: "UTILITY_ACTION",
        gadgetId: "vine_grapple",
        origin: { x: 0, y: 4, z: 0 },
        direction: { x: 1, y: 0.5, z: 0 },
        target: { x: 5, y: 7, z: 0 },
      }),
    ).toEqual({
      type: "UTILITY_ACTION",
      gadgetId: "vine_grapple",
      origin: { x: 0, y: 4, z: 0 },
      direction: { x: 1, y: 0.5, z: 0 },
      target: { x: 5, y: 7, z: 0 },
    });

    expect(
      parseClientMessage({
        type: "RETREAT_BURROW",
        direction: { x: 0, y: 0, z: 1 },
      }),
    ).toEqual({
      type: "RETREAT_BURROW",
      direction: { x: 0, y: 0, z: 1 },
    });

    expect(
      parseClientMessage({
        type: "DRONE_NUDGE",
        windDelta: { x: 1.5, y: 0, z: -0.5 },
      }),
    ).toEqual({
      type: "DRONE_NUDGE",
      windDelta: { x: 1.5, y: 0, z: -0.5 },
    });

    expect(
      parseClientMessage({
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: { x: 10, y: 8, z: 12 },
        direction: { x: 0.7, y: 0.5, z: 0.5 },
        power: 0.65,
        perfectLaunch: true,
      }),
    ).toEqual({
      type: "FIRE_ACTION",
      gadgetId: "gale_mortar",
      origin: { x: 10, y: 8, z: 12 },
      direction: { x: 0.7, y: 0.5, z: 0.5 },
      power: 0.65,
      perfectLaunch: true,
    });

    expect(
      parseClientMessage({
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: { x: 10, y: 8, z: 12 },
        direction: { x: 0.7, y: 0.5, z: 0.5 },
        power: 0.65,
        perfectLaunch: false,
      }),
    ).toEqual({
      type: "FIRE_ACTION",
      gadgetId: "gale_mortar",
      origin: { x: 10, y: 8, z: 12 },
      direction: { x: 0.7, y: 0.5, z: 0.5 },
      power: 0.65,
      perfectLaunch: false,
    });

    expect(
      parseClientMessage({
        type: "BUY_ABILITY",
        gadgetId: "mend_brew",
      }),
    ).toEqual({
      type: "BUY_ABILITY",
      gadgetId: "mend_brew",
    });

    expect(
      parseClientMessage({
        type: "BUY_ABILITY",
        gadgetId: "seeker_firefly",
        replaceGadgetId: "spore_burst",
      }),
    ).toEqual({
      type: "BUY_ABILITY",
      gadgetId: "seeker_firefly",
      replaceGadgetId: "spore_burst",
    });

    expect(
      parseClientMessage({
        type: "CREATE_ROOM",
        playerName: "Armorer",
        species: "mole",
        startingLoadout: ["gale_mortar", "mend_brew", "vine_grapple"],
      }),
    ).toEqual({
      type: "CREATE_ROOM",
      playerName: "Armorer",
      species: "mole",
      startingLoadout: ["gale_mortar", "mend_brew", "vine_grapple"],
    });

    expect(
      parseClientMessage({
        type: "JOIN_ROOM",
        roomCode: "qwer",
        playerName: "Medic",
        species: "badger",
        startingLoadout: ["gale_mortar", "mend_brew"],
      }),
    ).toEqual({
      type: "JOIN_ROOM",
      roomCode: "QWER",
      playerName: "Medic",
      species: "badger",
      startingLoadout: ["gale_mortar", "mend_brew"],
    });

    expect(
      parseClientMessage({
        type: "LOBBY_CONFIG",
        startingLoadout: ["gale_mortar", "quake_club", "mend_brew"],
        roundClock: "blitz",
      }),
    ).toEqual({
      type: "LOBBY_CONFIG",
      startingLoadout: ["gale_mortar", "quake_club", "mend_brew"],
      roundClock: "blitz",
    });

    expect(
      parseClientMessage({
        type: "CREATE_ROOM",
        playerName: "BlitzHost",
        species: "mole",
        roundClock: "classic",
      }),
    ).toEqual({
      type: "CREATE_ROOM",
      playerName: "BlitzHost",
      species: "mole",
      roundClock: "classic",
    });

    // Overdrive weapons are valid in FIRE_ACTION (authorized by MatchEngine when granted)
    expect(
      parseClientMessage({
        type: "FIRE_ACTION",
        gadgetId: "acorn_nuke",
        origin: { x: 1, y: 2, z: 3 },
        direction: { x: 0, y: 0.7, z: 0.7 },
        power: 0.8,
      }),
    ).toEqual({
      type: "FIRE_ACTION",
      gadgetId: "acorn_nuke",
      origin: { x: 1, y: 2, z: 3 },
      direction: { x: 0, y: 0.7, z: 0.7 },
      power: 0.8,
    });
  });

  it("rejects malformed or invalid inputs cleanly without throwing", () => {
    const malformedInputs: unknown[] = [
      null,
      undefined,
      42,
      "CREATE_ROOM",
      [],
      {},
      { type: "UNKNOWN_MSG" },
      { type: "CREATE_ROOM", playerName: "", species: "mole" },
      { type: "CREATE_ROOM", playerName: "   ", species: "mole" },
      { type: "CREATE_ROOM", playerName: "Scout", species: "dragon" },
      { type: "CREATE_ROOM", playerName: "Scout", species: "toString" },
      {
        type: "CREATE_ROOM",
        playerName: "Scout",
        species: "mole",
        roundClock: "turbo",
      },
      {
        type: "LOBBY_CONFIG",
        roundClock: "infinite",
      },
      {
        type: "CREATE_ROOM",
        playerName: "Scout",
        species: "mole",
        botCount: 9,
      },
      {
        type: "CREATE_ROOM",
        playerName: "Scout",
        species: "mole",
        startingLoadout: ["gale_mortar", "napalm_bomb"],
      },
      {
        type: "CREATE_ROOM",
        playerName: "Scout",
        species: "mole",
        bonusGadget: "acorn_nuke",
      },
      {
        type: "CREATE_ROOM",
        playerName: "Scout",
        species: "mole",
        startingLoadout: [
          "gale_mortar",
          "quake_club",
          "vine_grapple",
          "spore_burst",
          "burrow_bore",
          "seeker_firefly",
          "mend_brew",
        ],
      },
      {
        type: "JOIN_ROOM",
        roomCode: "12",
        playerName: "Scout",
        species: "mole",
      },
      {
        type: "JOIN_ROOM",
        roomCode: "ABCD",
        playerName: "Scout",
        species: "mole",
        startingLoadout: ["not_a_gadget"],
      },
      {
        type: "BUY_ABILITY",
        gadgetId: "plasma_cannon",
      },
      {
        type: "BUY_ABILITY",
        gadgetId: "napalm_bomb",
      },
      {
        type: "BUY_ABILITY",
        gadgetId: "acorn_nuke",
      },
      {
        type: "BUY_ABILITY",
        gadgetId: "mend_brew",
        replaceGadgetId: "thunder_barrage",
      },
      {
        type: "BUY_ABILITY",
        gadgetId: "mend_brew",
        replaceGadgetId: "invalid_slot",
      },
      {
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: { x: Number.NaN, y: 0, z: 0 },
        direction: { x: 1, y: 0, z: 0 },
        power: 0.5,
      },
      {
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: { x: 0, y: 0, z: 0 },
        direction: { x: 0, y: 0, z: 0 },
        power: 0.5,
      },
      {
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: { x: 0, y: 0, z: 0 },
        direction: { x: 1, y: 0, z: 0 },
        power: 1.5,
      },
      {
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: { x: 0, y: 0, z: 0 },
        direction: { x: 1, y: 0, z: 0 },
        power: 0.5,
        perfectLaunch: "yes",
      },
      {
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: { x: 0, y: 0, z: 0 },
        direction: { x: 1, y: 0, z: 0 },
        power: 0.5,
        perfectLaunch: 1,
      },
      {
        type: "FIRE_ACTION",
        gadgetId: "gale_mortar",
        origin: { x: 0, y: 0, z: 0 },
        direction: { x: 1, y: 0, z: 0 },
        power: 0.5,
        perfectLaunch: null,
      },
      {
        type: "PICK_MUTATION",
        mutationId: "laser_eyes",
      },
      {
        type: "PICK_MUTATION",
        mutationId: "constructor",
      },
      {
        type: "DRONE_NUDGE",
        windDelta: { x: 1, y: Infinity, z: 0 },
      },
    ];

    for (const input of malformedInputs) {
      expect(() => parseClientMessage(input)).not.toThrow();
      expect(parseClientMessage(input)).toBeNull();
    }
  });
});
