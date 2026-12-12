import { describe, expect, it } from "vitest";
import { SdfWorld } from "@critter/shared";
import {
  PROFILE_STORAGE_KEY,
  ProgressionStore,
  type StorageLike,
} from "../src/profile/progression.js";
import { deriveHealthUrlFromWs } from "../src/net/serverWarmup.js";
import {
  ChipcamController,
  MatchReplayRecorder,
  decodeReplayFromUrlHash,
  encodeReplayToUrlHash,
} from "../src/game/replaySystem.js";
import { buildDailySiegePuzzle } from "../src/game/dailySiegePuzzle.js";
import { TerrainRenderer } from "../src/scene/terrainRenderer.js";

function createMemStore(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe("client upgrades: tamper-signed progression, replay codec, chipcam, daily puzzle & worker mesher", () => {
  it("rejects tampered localStorage essence edits while supporting signed CS1.* cross-device transfer codes", () => {
    const mem1 = createMemStore();
    const store1 = new ProgressionStore(mem1);
    store1.awardMatchEssence({
      finished: true,
      kos: 3,
      evoPodsCollected: 2,
      won: true,
    });
    store1.setDisplayName("SiegeArchitect");
    const validCode = store1.exportTransferCode();
    expect(validCode.startsWith("CS1.")).toBe(true);

    // Import into a brand-new device storage
    const mem2 = createMemStore();
    const store2 = new ProgressionStore(mem2);
    const imported = store2.importTransferCode(validCode);
    expect(imported.ok).toBe(true);
    expect(imported.profile.displayName).toBe("SiegeArchitect");
    expect(imported.profile.essence).toBe(115);

    // Tamper with stored signed JSON in DevTools -> resets safely to 0 essence!
    const rawSaved = mem2.getItem(PROFILE_STORAGE_KEY) ?? "";
    const tampered = rawSaved.replace('"essence":115', '"essence":999999');
    mem2.setItem(PROFILE_STORAGE_KEY, tampered);
    expect(store2.getProfile().essence).toBe(0);

    // Forged transfer code rejected
    expect(store1.importTransferCode("CS1.not-a-valid-payload").ok).toBe(false);
  });

  it("derives HTTP(S) /health URLs from ws/wss endpoints for Render cold-start warmup", () => {
    expect(deriveHealthUrlFromWs("wss://critter-siege-server.onrender.com/ws")).toBe(
      "https://critter-siege-server.onrender.com/health",
    );
    expect(deriveHealthUrlFromWs("ws://localhost:3001/ws")).toBe(
      "http://localhost:3001/health",
    );
  });

  it("round-trips compact deterministic replays (< 4 KB) via URL hash and eases Chipcam slow-mo", () => {
    const puzzle = buildDailySiegePuzzle("2026-12-02", "Austin");
    expect(puzzle.seed).toBe(buildDailySiegePuzzle("2026-12-02", "Austin").seed);
    expect(puzzle.seed).not.toBe(buildDailySiegePuzzle("2026-12-03", "Austin").seed);

    const recorder = new MatchReplayRecorder();
    recorder.startMatch(puzzle.matchConfig);
    recorder.recordAction(1, 1, "p1", {
      type: "FIRE_ACTION",
      gadgetId: "gale_mortar",
      origin: { x: 24, y: 10, z: 24 },
      direction: { x: 0.6, y: 0.7, z: 0.38 },
      power: 0.72,
    });
    const replay = recorder.exportReplay();
    expect(replay).not.toBeNull();
    if (!replay) return;

    const hash = encodeReplayToUrlHash(replay);
    expect(hash.length).toBeLessThan(4096);
    const decoded = decodeReplayFromUrlHash(hash);
    expect(decoded?.config.seed).toBe(puzzle.seed);
    expect(decoded?.steps).toHaveLength(1);

    const chipcam = new ChipcamController();
    chipcam.triggerSlowMo(1.0, 0.35);
    expect(chipcam.isActive()).toBe(true);
    const dilated = chipcam.step(0.1);
    expect(dilated).toBeCloseTo(0.035, 4);
    chipcam.step(1.0);
    expect(chipcam.isActive()).toBe(false);
  });

  it("rebuilds carved chunks asynchronously via TerrainRenderer.rebuildChunksOffThread and disposes cleanly", async () => {
    const world = new SdfWorld(909, "emerald_spire");
    const renderer = new TerrainRenderer(world);
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    if (sp) {
      const op = {
        center: { x: sp.x, y: Math.max(2.5, sp.y - 1.2), z: sp.z },
        radius: 2.8,
        shape: "sphere" as const,
      };
      const dirty = world.applyCarve(op);
      await renderer.rebuildChunksOffThread(world, op, dirty);
    }
    expect(renderer.group.children.length).toBeGreaterThan(0);
    renderer.dispose();
  });
});

import { GameClient, type LobbyViewState } from "../src/net/gameClient.js";
import { isFinalKoShot } from "../src/game/replaySystem.js";
import type { MatchState } from "@critter/shared";

describe("HUD-wired gameplay triggers: Daily Siege sandbox launch & Final-KO Chipcam detection", () => {
  it("launches a playable 1-round Blitz Daily Siege match via GameClient.startDailyPuzzle with deterministic seed", () => {
    const puzzle = buildDailySiegePuzzle("2026-12-02", "Commander");
    let capturedLobby: LobbyViewState | null = null;
    let capturedState: MatchState | null = null;

    const client = new GameClient({
      onLobbyUpdate: (l) => {
        capturedLobby = l;
      },
      onStateSnapshot: (s) => {
        capturedState = s;
      },
      onEngineEvents: () => {},
      onError: () => {},
    });

    client.startDailyPuzzle(puzzle, "#22d3ee", ["gale_mortar", "vine_grapple"]);
    expect(capturedLobby).not.toBeNull();
    expect(capturedState).not.toBeNull();
    expect(capturedState?.seed).toBe(puzzle.seed);
    expect(capturedState?.maxRounds).toBe(1);
    expect(capturedState?.critters).toHaveLength(3);
    expect(capturedState?.critters[0]?.species).toBe(puzzle.playerSpecies);
    client.disconnect();
  });

  it("triggers Final-KO Chipcam only on round/match-winning rival KOs and never on mid-round KOs or self-KOs", () => {
    const critters = [
      { id: "p1", team: null, alive: true },
      { id: "b1", team: null, alive: true },
      { id: "b2", team: null, alive: true },
    ];

    // Mid-round KO where b2 is still alive -> false
    expect(
      isFinalKoShot({
        shooterId: "p1",
        hits: [{ critterId: "b1", knockedOut: true }],
        critters,
        mode: "ffa",
        hasBatchRoundOrMatchEnd: false,
      }),
    ).toBe(false);

    // Final rival knocked out (b2 already KO'd, shot KOs b1) -> true!
    expect(
      isFinalKoShot({
        shooterId: "p1",
        hits: [{ critterId: "b1", knockedOut: true }],
        critters: [
          { id: "p1", team: null, alive: true },
          { id: "b1", team: null, alive: true },
          { id: "b2", team: null, alive: false },
        ],
        mode: "ffa",
        hasBatchRoundOrMatchEnd: false,
      }),
    ).toBe(true);

    // Reaching 3 KOs does NOT trigger Final-KO Chipcam while another rival is still alive (KO_WIN_TARGET removed)
    expect(
      isFinalKoShot({
        shooterId: "p1",
        hits: [{ critterId: "b1", knockedOut: true }],
        critters: [
          { id: "p1", team: null, alive: true, kills: 3 },
          { id: "b1", team: null, alive: true, kills: 0 },
          { id: "b2", team: null, alive: true, kills: 0 },
        ],
        mode: "ffa",
        hasBatchRoundOrMatchEnd: false,
      }),
    ).toBe(false);

    // Self-KO alone -> false
    expect(
      isFinalKoShot({
        shooterId: "p1",
        hits: [{ critterId: "p1", knockedOut: true }],
        critters: [
          { id: "p1", team: null, alive: true },
          { id: "b1", team: null, alive: true },
        ],
        mode: "ffa",
        hasBatchRoundOrMatchEnd: true,
      }),
    ).toBe(false);
  });

  it("keeps HUD MUTATION_STAT_CHIPS in 100% numeric parity with shared MUTATION_CATALOG", async () => {
    const { MUTATION_IDS, MUTATION_CATALOG } = await import("@critter/shared");
    const { MUTATION_STAT_CHIPS } = await import("../src/ui/hud.js");

    for (const id of MUTATION_IDS) {
      const chips = MUTATION_STAT_CHIPS[id];
      expect(Array.isArray(chips)).toBe(true);
      expect(chips.length).toBe(2);
      expect(chips.join(" ").length).toBeGreaterThan(8);
    }

    // Verify chips match authoritative MUTATION_CATALOG numeric bonus fields
    expect(MUTATION_STAT_CHIPS.glider_wings.join(" ")).toContain("Glide");
    expect(MUTATION_CATALOG.glider_wings.enablesGlide).toBe(true);

    expect(MUTATION_STAT_CHIPS.rocket_pack.join(" ")).toContain(
      `+${MUTATION_CATALOG.rocket_pack.mobilityBonus}% Mobility`,
    );
    expect(MUTATION_STAT_CHIPS.rocket_pack.join(" ")).toContain(
      `+${Math.round((MUTATION_CATALOG.rocket_pack.knockbackBonus ?? 0) * 100)}% Knockback`,
    );

    expect(MUTATION_STAT_CHIPS.strider_spurs.join(" ")).toContain(
      `+${MUTATION_CATALOG.strider_spurs.mobilityBonus}% Mobility`,
    );
    expect(MUTATION_STAT_CHIPS.strider_spurs.join(" ")).toContain(
      `+${Math.round((MUTATION_CATALOG.strider_spurs.retreatDistanceBonus ?? 0) * 100)}% Retreat`,
    );

    expect(MUTATION_STAT_CHIPS.burrow_claws.join(" ")).toContain(
      `+${MUTATION_CATALOG.burrow_claws.carveBonus}% Carve`,
    );
    expect(MUTATION_STAT_CHIPS.optic_visor.join(" ")).toContain(
      `+${MUTATION_CATALOG.optic_visor.carveBonus}% Carve`,
    );

    expect(MUTATION_STAT_CHIPS.predator_crest.join(" ")).toContain(
      `+${Math.round((MUTATION_CATALOG.predator_crest.damageBonus ?? 0) * 100)}% Weapon Dmg`,
    );
    expect(MUTATION_STAT_CHIPS.predator_crest.join(" ")).toContain(
      `+${MUTATION_CATALOG.predator_crest.carveBonus}% Carve`,
    );
  });

  it("pauses and resumes local Sandbox mode cleanly via GameClient.setSandboxPaused", () => {
    let latestState: MatchState | null = null;
    const client = new GameClient({
      onLobbyUpdate: () => {},
      onStateSnapshot: (s) => {
        latestState = s;
      },
      onEngineEvents: () => {},
      onError: () => {},
    });

    client.startSandbox({
      playerName: "Tester",
      species: "mole",
      color: "#f97316",
      gameMode: "ffa",
      theme: "emerald_spire",
      botCount: 2,
      bonusGadget: null,
    });
    expect(client.isSandboxPaused()).toBe(false);
    expect(latestState).not.toBeNull();

    client.setSandboxPaused(true);
    expect(client.isSandboxPaused()).toBe(true);

    client.setSandboxPaused(false);
    expect(client.isSandboxPaused()).toBe(false);

    // Disconnecting always resets paused flag cleanly
    client.setSandboxPaused(true);
    client.disconnect();
    expect(client.isSandboxPaused()).toBe(false);
  });

  it("computes up to 3 deterministic post-match MVP highlights with zero-stat and Iron Survivor fallbacks", async () => {
    const { computeMatchHighlights } = await import("../src/ui/hud.js");
    const { GADGET_IDS } = await import("@critter/shared");

    const makeCritter = (
      id: string,
      name: string,
      color: string,
      overrides: Partial<MatchState["critters"][number]> = {},
    ): MatchState["critters"][number] => {
      const gadgetCharges = Object.fromEntries(
        GADGET_IDS.map((gid) => [gid, null]),
      ) as MatchState["critters"][number]["gadgetCharges"];
      return {
        id,
        name,
        species: "mole",
        isBot: false,
        team: null,
        seatIndex: 0,
        connected: true,
        position: { x: 0, y: 5, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        yaw: 0,
        pitch: 0,
        hp: 100,
        maxHp: 100,
        moveStamina: 8,
        maxMoveDistance: 8,
        alive: true,
        evoCharge: 0,
        pendingEvoDraft: false,
        equipped: {},
        apex: null,
        coins: 45,
        loadout: ["gale_mortar"],
        gadgetCharges,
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
        color,
        ...overrides,
      };
    };

    // Empty roster returns no highlights
    expect(computeMatchHighlights([])).toEqual([]);

    const c1 = makeCritter("p1", "Alpha", "#f97316", {
      damageDealt: 186.4,
      kills: 1,
      podsCollected: 1,
    });
    const c2 = makeCritter("p2", "Bravo", "#22c55e", {
      damageDealt: 142.0,
      kills: 2,
      podsCollected: 0,
    });
    const c3 = makeCritter("p3", "Cobalt", "#38bdf8", {
      damageDealt: 64.0,
      kills: 0,
      podsCollected: 3,
    });

    const fullHighlights = computeMatchHighlights([c1, c2, c3]);
    expect(fullHighlights).toHaveLength(3);
    expect(fullHighlights[0]).toMatchObject({
      id: "damage",
      title: "Heavy Hitter",
      playerName: "Alpha",
      valueText: "186 DMG",
    });
    expect(fullHighlights[1]).toMatchObject({
      id: "kos",
      title: "Apex Hunter",
      playerName: "Bravo",
      valueText: "2 KOs",
    });
    expect(fullHighlights[2]).toMatchObject({
      id: "pods",
      title: "Pod Scavenger",
      playerName: "Cobalt",
      valueText: "3 PODS",
    });

    // Zero KOs and zero pods -> falls back to Iron Survivor for highest remaining HP
    c1.kills = 0;
    c1.podsCollected = 0;
    c1.hp = 44;
    c2.kills = 0;
    c2.podsCollected = 0;
    c2.hp = 92;
    c3.kills = 0;
    c3.podsCollected = 0;
    c3.alive = false;
    c3.hp = 0;

    const survivorHighlights = computeMatchHighlights([c1, c2, c3]);
    expect(survivorHighlights.map((h) => h.id)).toEqual(["damage", "survivor"]);
    expect(survivorHighlights[1]).toMatchObject({
      title: "Iron Survivor",
      playerName: "Bravo",
      valueText: "92 HP",
    });
  });
});
