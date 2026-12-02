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
});
