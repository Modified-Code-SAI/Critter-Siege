import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MatchEngine,
  type ClientMessage,
  type EngineEvent,
  type MatchConfig,
  type MatchState,
} from "@critter/shared";
import {
  MAX_REPLAY_STEPS,
  MAX_REPLAY_TOKEN_LENGTH,
  MatchReplayRecorder,
  ReplayPlaybackController,
  decodeReplayFromUrlHash,
  encodeReplayToUrlHash,
  type CompactMatchReplay,
  type ReplayProgress,
} from "../src/game/replaySystem.js";
import {
  GameClient,
  deriveRoomsApiUrlFromWs,
  type EmoteEventPayload,
  type TeamPingEventPayload,
} from "../src/net/gameClient.js";

function buildDeterministicTestConfig(): MatchConfig {
  return {
    roomCode: "RPLY",
    matchId: "replay-test-1",
    seed: 98765,
    theme: "emerald_spire",
    mode: "ffa",
    mapScale: "duel",
    roundClock: "blitz",
    botDifficulty: "veteran",
    players: [
      { id: "p1", name: "MoleOne", species: "mole", isBot: false },
      { id: "p2", name: "BadgerTwo", species: "badger", isBot: false },
    ],
  };
}

function encodeRawReplayHash(payload: unknown): string {
  const utf8 = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(utf8);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  const b64 = btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  return `#replay=${b64}`;
}

describe("Milestone 3: End-to-End Deterministic Match Replay System", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("records multi-turn actions, encodes/decodes via #replay= URL hash, and reproduces identical final MatchState via ReplayPlaybackController", () => {
    const config = buildDeterministicTestConfig();
    const liveEngine = new MatchEngine(config);
    const recorder = new MatchReplayRecorder();
    recorder.startMatch(config);

    // Turn 1: active player fires Gale Mortar
    const snap1 = liveEngine.getSnapshot();
    const actor1 = snap1.activePlayerId;
    expect(actor1).not.toBeNull();
    if (!actor1) return;
    const critter1 = snap1.critters.find((c) => c.id === actor1);
    const fire1: ClientMessage = {
      type: "FIRE_ACTION",
      gadgetId: "gale_mortar",
      origin: critter1
        ? { x: critter1.position.x, y: critter1.position.y + 0.6, z: critter1.position.z }
        : { x: 24, y: 10, z: 24 },
      direction: { x: 0.65, y: 0.6, z: 0.46 },
      power: 0.62,
    };
    liveEngine.applyFire(actor1, {
      gadgetId: fire1.gadgetId,
      direction: fire1.direction,
      power: fire1.power,
    });
    recorder.recordAction(snap1.round, snap1.turnNumber, actor1, fire1);

    // Tick through RETREAT into Turn 2 ACTIVE
    for (let i = 0; i < 60 && liveEngine.getPhase() !== "ACTIVE"; i++) {
      liveEngine.tick(0.25);
    }

    // Turn 2: next player fires Gale Mortar
    const snap2 = liveEngine.getSnapshot();
    const actor2 = snap2.activePlayerId;
    expect(actor2).not.toBeNull();
    expect(actor2).not.toBe(actor1);
    if (!actor2) return;
    const critter2 = snap2.critters.find((c) => c.id === actor2);
    const fire2: ClientMessage = {
      type: "FIRE_ACTION",
      gadgetId: "gale_mortar",
      origin: critter2
        ? { x: critter2.position.x, y: critter2.position.y + 0.6, z: critter2.position.z }
        : { x: 24, y: 10, z: 24 },
      direction: { x: -0.6, y: 0.64, z: -0.48 },
      power: 0.58,
    };
    liveEngine.applyFire(actor2, {
      gadgetId: fire2.gadgetId,
      direction: fire2.direction,
      power: fire2.power,
    });
    recorder.recordAction(snap2.round, snap2.turnNumber, actor2, fire2);

    const liveFinal = liveEngine.getSnapshot();
    expect(liveFinal.carveLog.length).toBeGreaterThanOrEqual(2);

    // Export -> URL hash -> Decode round-trip
    const exported = recorder.exportReplay();
    expect(exported).not.toBeNull();
    expect(recorder.getStepCount()).toBe(2);
    if (!exported) return;
    const hash = encodeReplayToUrlHash(exported);
    expect(hash.startsWith("#replay=")).toBe(true);
    const decoded = decodeReplayFromUrlHash(hash);
    expect(decoded).not.toBeNull();
    expect(decoded?.steps).toHaveLength(2);
    if (!decoded) return;

    // Replay step-by-step and verify identical deterministic outcome
    const snapshots: MatchState[] = [];
    const eventBatches: EngineEvent[][] = [];
    const progressLog: ReplayProgress[] = [];
    let finishedCount = 0;

    const controller = new ReplayPlaybackController(
      decoded,
      {
        onStateSnapshot: (s) => snapshots.push(s),
        onEngineEvents: (e) => eventBatches.push(e),
        onProgress: (p) => progressLog.push(p),
        onFinished: () => {
          finishedCount += 1;
        },
      },
      200,
    );

    expect(controller.stepNext()).toBe(true);
    expect(controller.getProgress().currentStep).toBe(1);
    expect(controller.stepNext()).toBe(true);
    expect(controller.getProgress().currentStep).toBe(2);
    expect(controller.getProgress().finished).toBe(true);
    expect(finishedCount).toBe(1);
    expect(controller.stepNext()).toBe(false);

    const replayFinal = controller.getState();
    expect(replayFinal.carveLog.length).toBe(liveFinal.carveLog.length);
    expect(replayFinal.turnNumber).toBe(liveFinal.turnNumber);
    expect(replayFinal.critters.map((c) => c.hp)).toEqual(
      liveFinal.critters.map((c) => c.hp),
    );
    expect(
      eventBatches.flat().filter((e) => e.type === "SHOT_RESOLVED").length,
    ).toBe(2);

    // Restart resets deterministically back to step 0 with 0 carves (emits fresh snapshot with carveLog.length === 0)
    const snapCountBeforeRestart = snapshots.length;
    controller.restart();
    expect(controller.getProgress().currentStep).toBe(0);
    expect(controller.getProgress().finished).toBe(false);
    expect(controller.getState().carveLog).toHaveLength(0);
    expect(snapshots.length).toBeGreaterThan(snapCountBeforeRestart);
    expect(snapshots[snapshots.length - 1]?.carveLog).toHaveLength(0);

    // Stepping through again reproduces identical carve count
    controller.stepNext();
    controller.stepNext();
    expect(controller.getState().carveLog.length).toBe(liveFinal.carveLog.length);

    controller.dispose();
  });

  it("supports play/pause and 1x/2x/4x speed scaling via ReplayPlaybackController timers", () => {
    vi.useFakeTimers();
    const config = buildDeterministicTestConfig();
    const recorder = new MatchReplayRecorder();
    recorder.startMatch(config);
    recorder.recordAction(1, 1, "p1", {
      type: "FIRE_ACTION",
      gadgetId: "gale_mortar",
      origin: { x: 24, y: 10, z: 24 },
      direction: { x: 0.6, y: 0.65, z: 0.45 },
      power: 0.55,
    });
    recorder.recordAction(1, 2, "p2", {
      type: "FIRE_ACTION",
      gadgetId: "gale_mortar",
      origin: { x: 34, y: 10, z: 34 },
      direction: { x: -0.6, y: 0.65, z: -0.45 },
      power: 0.55,
    });

    const exported = recorder.exportReplay();
    expect(exported).not.toBeNull();
    if (!exported) return;

    const controller = new ReplayPlaybackController(
      exported,
      {
        onStateSnapshot: () => {},
        onEngineEvents: () => {},
      },
      1000,
    );

    controller.setSpeed(4);
    controller.play();
    expect(controller.getProgress().playing).toBe(true);
    expect(controller.getProgress().speed).toBe(4);

    // At 4x speed (250ms per step), 1 step runs at 250ms
    vi.advanceTimersByTime(260);
    expect(controller.getProgress().currentStep).toBe(1);

    // Pause prevents step 2 from firing even after 1000ms
    controller.pause();
    vi.advanceTimersByTime(1000);
    expect(controller.getProgress().currentStep).toBe(1);

    // Resume at 2x speed (500ms per step) completes step 2
    controller.setSpeed(2);
    controller.play();
    vi.advanceTimersByTime(520);
    expect(controller.getProgress().currentStep).toBe(2);
    expect(controller.getProgress().finished).toBe(true);

    // Calling play() after finished restarts cleanly at step 0 with 0 carves
    controller.play();
    expect(controller.getProgress().currentStep).toBe(0);
    expect(controller.getProgress().finished).toBe(false);
    expect(controller.getState().carveLog).toHaveLength(0);

    controller.dispose();
  });

  it("rejects oversized tokens (>64 KB), invalid theme/species, invalid player counts (>4), excessive steps, and malformed/non-replayable actions", () => {
    const baseValid: CompactMatchReplay = {
      v: 1,
      createdAtIso: "2026-12-07T00:00:00.000Z",
      config: buildDeterministicTestConfig(),
      steps: [
        {
          round: 1,
          turnNumber: 1,
          actorId: "p1",
          action: {
            type: "FIRE_ACTION",
            gadgetId: "gale_mortar",
            origin: { x: 24, y: 10, z: 24 },
            direction: { x: 0.6, y: 0.7, z: 0.38 },
            power: 0.65,
          },
        },
      ],
    };

    // Baseline valid replay decodes cleanly
    expect(decodeReplayFromUrlHash(encodeReplayToUrlHash(baseValid))).not.toBeNull();

    // 1. Oversized encoded token (> 64 KiB) rejected before decode
    const hugeHash = `#replay=${"A".repeat(MAX_REPLAY_TOKEN_LENGTH + 1)}`;
    expect(decodeReplayFromUrlHash(hugeHash)).toBeNull();

    // 2. Invalid theme rejected
    expect(
      decodeReplayFromUrlHash(
        encodeRawReplayHash({
          ...baseValid,
          config: { ...baseValid.config, theme: "volcanic_fake" },
        }),
      ),
    ).toBeNull();

    // 3. Invalid species rejected
    expect(
      decodeReplayFromUrlHash(
        encodeRawReplayHash({
          ...baseValid,
          config: {
            ...baseValid.config,
            players: [
              { id: "p1", name: "MoleOne", species: "dragon_fake" },
              { id: "p2", name: "BadgerTwo", species: "badger" },
            ],
          },
        }),
      ),
    ).toBeNull();

    // 4. Invalid player count (> 4 players) rejected
    expect(
      decodeReplayFromUrlHash(
        encodeRawReplayHash({
          ...baseValid,
          config: {
            ...baseValid.config,
            players: [
              { id: "p1", name: "A", species: "mole" },
              { id: "p2", name: "B", species: "badger" },
              { id: "p3", name: "C", species: "norway_rat" },
              { id: "p4", name: "D", species: "hedgehog" },
              { id: "p5", name: "E", species: "armadillo" },
            ],
          },
        }),
      ),
    ).toBeNull();

    // 5. Malformed FIRE_ACTION (missing origin / out-of-range power) rejected
    expect(
      decodeReplayFromUrlHash(
        encodeRawReplayHash({
          ...baseValid,
          steps: [
            {
              round: 1,
              turnNumber: 1,
              actorId: "p1",
              action: {
                type: "FIRE_ACTION",
                gadgetId: "gale_mortar",
                direction: { x: 0.6, y: 0.7, z: 0.38 },
                power: 0.65,
              },
            },
          ],
        }),
      ),
    ).toBeNull();

    expect(
      decodeReplayFromUrlHash(
        encodeRawReplayHash({
          ...baseValid,
          steps: [
            {
              round: 1,
              turnNumber: 1,
              actorId: "p1",
              action: {
                type: "FIRE_ACTION",
                gadgetId: "gale_mortar",
                origin: { x: 24, y: 10, z: 24 },
                direction: { x: 0.6, y: 0.7, z: 0.38 },
                power: 5.5,
              },
            },
          ],
        }),
      ),
    ).toBeNull();

    // 6. Non-replayable action (e.g., KICK_PLAYER) rejected
    expect(
      decodeReplayFromUrlHash(
        encodeRawReplayHash({
          ...baseValid,
          steps: [
            {
              round: 1,
              turnNumber: 1,
              actorId: "p1",
              action: { type: "KICK_PLAYER", targetPlayerId: "p2" },
            },
          ],
        }),
      ),
    ).toBeNull();

    // 7. Out-of-bounds maxRounds / roundDurationSec / steps count (> MAX_REPLAY_STEPS) rejected
    expect(
      decodeReplayFromUrlHash(
        encodeRawReplayHash({
          ...baseValid,
          config: { ...baseValid.config, maxRounds: 99 },
        }),
      ),
    ).toBeNull();

    expect(
      decodeReplayFromUrlHash(
        encodeRawReplayHash({
          ...baseValid,
          steps: Array.from({ length: MAX_REPLAY_STEPS + 1 }, () => ({
            round: 1,
            turnNumber: 1,
            actorId: "p1",
            action: { type: "REROLL_DRAFT" },
          })),
        }),
      ),
    ).toBeNull();
  });
});

describe("Milestone 3: GameClient BotDifficulty, Rooms API URL, Replay Hooks & Sandbox Social", () => {
  it("derives HTTP(S) /api/rooms URLs cleanly from ws/wss server URLs", () => {
    expect(deriveRoomsApiUrlFromWs("wss://play.crittersiege.example/ws")).toBe(
      "https://play.crittersiege.example/api/rooms",
    );
    expect(deriveRoomsApiUrlFromWs("ws://localhost:3001/ws")).toBe(
      "http://localhost:3001/api/rooms",
    );
    expect(deriveRoomsApiUrlFromWs("not-a-url")).toBeNull();
  });

  it("propagates botDifficulty, records sandbox actions for replay, and emits local sandbox emotes & pings", () => {
    let capturedConfig: MatchConfig | null = null;
    const recorded: Array<{ actorId: string | null; type: ClientMessage["type"] }> =
      [];
    const emotes: EmoteEventPayload[] = [];
    const pings: TeamPingEventPayload[] = [];

    const client = new GameClient({
      onLobbyUpdate: () => {},
      onStateSnapshot: () => {},
      onEngineEvents: () => {},
      onError: () => {},
      onMatchConfigReady: (cfg) => {
        capturedConfig = cfg;
      },
      onRecordedAction: (_r, _t, actorId, action) => {
        recorded.push({ actorId, type: action.type });
      },
      onEmoteEvent: (ev) => emotes.push(ev),
      onTeamPingEvent: (ev) => pings.push(ev),
    });

    client.startSandbox({
      playerName: "Commander",
      species: "mole",
      color: "#f97316",
      gameMode: "ffa",
      theme: "emerald_spire",
      botCount: 1,
      botDifficulty: "grandmaster",
      bonusGadget: null,
    });

    expect(capturedConfig).not.toBeNull();
    expect((capturedConfig as MatchConfig | null)?.botDifficulty).toBe(
      "grandmaster",
    );
    expect(client.getLobbyState()?.botDifficulty).toBe("grandmaster");

    client.sendEmote("nice_shot");
    expect(emotes).toHaveLength(1);
    expect(emotes[0]?.emoteId).toBe("nice_shot");

    client.sendTeamPing({ x: 15, y: 7, z: 22 }, "Aim Here");
    expect(pings).toHaveLength(1);
    expect(pings[0]?.label).toBe("Aim Here");

    // If local player starts turn 1, firing records MOVE_STATE + FIRE_ACTION
    if (client.getLastState()?.activePlayerId === "p1") {
      client.sendFire("gale_mortar", { x: 0.6, y: 0.7, z: 0.38 }, 0.6);
      expect(recorded.some((r) => r.type === "FIRE_ACTION")).toBe(true);
    }

    client.disconnect();
  });
});
