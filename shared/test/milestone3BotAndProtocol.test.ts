import { describe, expect, it } from "vitest";
import {
  BOT_DIFFICULTIES,
  EMOTE_CATALOG,
  EMOTE_IDS,
  MatchEngine,
  PROTOCOL_VERSION,
  chooseBotMutationPick,
  chooseBotShopPurchase,
  computeBotAimDispersion,
  describeClientMessageFailure,
  parseClientMessage,
  parseServerMessage,
  planBotTurn,
  type BotDifficulty,
  type MatchState,
} from "../src/index.js";

function createBotTestMatch(): { engine: MatchEngine; state: MatchState } {
  const engine = new MatchEngine({
    seed: 202604,
    theme: "emerald_spire",
    mode: "ffa",
    mapScale: "duel",
    players: [
      { id: "bot-1", name: "Bot Alpha", species: "mole", isBot: true },
      { id: "p1", name: "Human One", species: "badger", isBot: false },
      { id: "p2", name: "Human Two", species: "norway_rat", isBot: false },
    ],
  });
  return { engine, state: engine.getSnapshot() };
}

describe("Milestone 3: Selectable AI Difficulty Tiers", () => {
  it("orders deterministic aim dispersion amplitude strictly from casual > tactical > veteran > grandmaster", () => {
    const tiers: readonly BotDifficulty[] = BOT_DIFFICULTIES;
    expect(tiers).toEqual(["casual", "tactical", "veteran", "grandmaster"]);

    const duelAmps = tiers.map((tier) =>
      computeBotAimDispersion(2, 1, 1, 24, false, false, tier),
    );
    const [casualAmp, tacticalAmp, veteranAmp, gmAmp] = duelAmps;
    expect(casualAmp).toBeDefined();
    expect(tacticalAmp).toBeDefined();
    expect(veteranAmp).toBeDefined();
    expect(gmAmp).toBeDefined();
    if (!casualAmp || !tacticalAmp || !veteranAmp || !gmAmp) return;

    expect(casualAmp.maxYawRad).toBeGreaterThan(tacticalAmp.maxYawRad);
    expect(tacticalAmp.maxYawRad).toBeGreaterThan(veteranAmp.maxYawRad);
    expect(veteranAmp.maxYawRad).toBeGreaterThan(gmAmp.maxYawRad);

    expect(casualAmp.maxPowerOffset).toBeGreaterThan(tacticalAmp.maxPowerOffset);
    expect(tacticalAmp.maxPowerOffset).toBeGreaterThan(
      veteranAmp.maxPowerOffset,
    );
    expect(veteranAmp.maxPowerOffset).toBeGreaterThan(gmAmp.maxPowerOffset);

    // Default parameter matches tactical tier identically
    const defaultDisp = computeBotAimDispersion(2, 1, 1, 24, false, false);
    expect(defaultDisp).toEqual(tacticalAmp);

    // Optic Visor continues to halve dispersion on every tier
    for (const tier of tiers) {
      const base = computeBotAimDispersion(1, 0, 1, 45, false, true, tier);
      const visor = computeBotAimDispersion(1, 0, 1, 45, true, true, tier);
      expect(visor.maxYawRad).toBeCloseTo(base.maxYawRad * 0.5, 6);
      expect(visor.maxPowerOffset).toBeCloseTo(base.maxPowerOffset * 0.5, 6);
    }
  });

  it("skips pre-shot utility chaining on casual while chaining Mend Brew on tactical+ tiers", () => {
    const { engine, state } = createBotTestMatch();
    const bot = state.critters.find((c) => c.id === "bot-1");
    expect(bot).toBeDefined();
    if (!bot) return;
    bot.hp = Math.round(bot.maxHp * 0.5);
    bot.loadout = ["gale_mortar", "mend_brew"];
    bot.gadgetCharges.mend_brew = 1;

    const casualPlan = planBotTurn(state, engine.world, "bot-1", "casual");
    const tacticalPlan = planBotTurn(state, engine.world, "bot-1", "tactical");
    const veteranPlan = planBotTurn(state, engine.world, "bot-1", "veteran");
    const gmPlan = planBotTurn(state, engine.world, "bot-1", "grandmaster");

    expect(casualPlan.preUtilities ?? []).toHaveLength(0);
    expect(
      tacticalPlan.preUtilities?.some((u) => u.gadgetId === "mend_brew"),
    ).toBe(true);
    expect(
      veteranPlan.preUtilities?.some((u) => u.gadgetId === "mend_brew"),
    ).toBe(true);
    expect(
      gmPlan.preUtilities?.some((u) => u.gadgetId === "mend_brew"),
    ).toBe(true);
  });

  it("grandmaster prioritizes a wounded or barrel-adjacent rival more aggressively than casual", () => {
    const { engine, state } = createBotTestMatch();
    const bot = state.critters.find((c) => c.id === "bot-1");
    const p1 = state.critters.find((c) => c.id === "p1");
    const p2 = state.critters.find((c) => c.id === "p2");
    expect(bot).toBeDefined();
    expect(p1).toBeDefined();
    expect(p2).toBeDefined();
    if (!bot || !p1 || !p2) return;

    // Place p1 slightly closer and full HP; place p2 further away with low HP and an adjacent blast barrel
    p1.position = { x: bot.position.x + 12, y: bot.position.y, z: bot.position.z };
    p1.hp = p1.maxHp;

    p2.position = { x: bot.position.x - 20, y: bot.position.y, z: bot.position.z };
    p2.hp = 60;

    state.hazards = [
      {
        id: "barrel-gm",
        type: "blast_barrel",
        position: { x: p2.position.x + 1.5, y: p2.position.y, z: p2.position.z },
        active: true,
        triggeredBy: null,
      },
    ];

    const casualPlan = planBotTurn(state, engine.world, "bot-1", "casual");
    const gmPlan = planBotTurn(state, engine.world, "bot-1", "grandmaster");

    // Casual shoots toward closer full-HP p1 (+X); Grandmaster swings toward wounded/barrel-adjacent p2 (-X)
    expect(casualPlan.direction.x).toBeGreaterThan(0);
    expect(gmPlan.direction.x).toBeLessThan(0);
  });

  it("applies difficulty tuning to Armory purchasing and mutation drafting cleanly", () => {
    const { state } = createBotTestMatch();
    const bot = state.critters.find((c) => c.id === "bot-1");
    expect(bot).toBeDefined();
    if (!bot) return;
    bot.loadout = ["gale_mortar"];
    bot.coins = 35; // Exactly enough for spore_burst (35), below casual coin reserve (+25)

    const casualBuy = chooseBotShopPurchase(bot, "casual");
    const gmBuy = chooseBotShopPurchase(bot, "grandmaster");
    expect(casualBuy).toBeNull();
    expect(gmBuy).not.toBeNull();

    // All tiers pick valid mutation options deterministically
    for (const tier of BOT_DIFFICULTIES) {
      const pick = chooseBotMutationPick(
        { species: "mole", equipped: { offense: "burrow_claws" }, apex: null },
        ["rocket_pack", "spring_paws", "glider_wings"],
        tier,
      );
      expect(pick).not.toBeNull();
      expect(["rocket_pack", "spring_paws", "glider_wings"]).toContain(
        pick?.mutationId,
      );
    }
  });
});

describe("Milestone 3: Protocol Validation for Online Ecosystem & Social Messages", () => {
  it("validates CREATE_ROOM and LOBBY_CONFIG botDifficulty and isPublic fields strictly", () => {
    const validCreate = parseClientMessage({
      type: "CREATE_ROOM",
      playerName: "Host",
      species: "mole",
      botDifficulty: "grandmaster",
      isPublic: true,
    });
    expect(validCreate).toEqual({
      type: "CREATE_ROOM",
      playerName: "Host",
      species: "mole",
      botDifficulty: "grandmaster",
      isPublic: true,
    });

    expect(
      parseClientMessage({
        type: "CREATE_ROOM",
        playerName: "Host",
        species: "mole",
        botDifficulty: "impossible",
      }),
    ).toBeNull();

    expect(
      parseClientMessage({
        type: "LOBBY_CONFIG",
        isPublic: "yes",
      }),
    ).toBeNull();

    expect(
      parseClientMessage({
        type: "LOBBY_CONFIG",
        botDifficulty: "veteran",
        isPublic: false,
      }),
    ).toEqual({
      type: "LOBBY_CONFIG",
      botDifficulty: "veteran",
      isPublic: false,
    });
  });

  it("parses and rejects malformed Milestone 3 client messages (browser, quick-play, spectator, host controls, emotes, team pings)", () => {
    expect(parseClientMessage({ type: "LIST_PUBLIC_ROOMS" })).toEqual({
      type: "LIST_PUBLIC_ROOMS",
    });

    expect(
      parseClientMessage({
        type: "QUICK_PLAY",
        playerName: "Speedy",
        species: "norway_rat",
        mode: "2v2",
      }),
    ).toEqual({
      type: "QUICK_PLAY",
      playerName: "Speedy",
      species: "norway_rat",
      mode: "2v2",
    });
    expect(
      parseClientMessage({
        type: "QUICK_PLAY",
        playerName: "Speedy",
        species: "norway_rat",
        mode: "3v3",
      }),
    ).toBeNull();

    expect(
      parseClientMessage({
        type: "JOIN_SPECTATOR",
        roomCode: "abcd",
        playerName: "Watcher",
      }),
    ).toEqual({
      type: "JOIN_SPECTATOR",
      roomCode: "ABCD",
      playerName: "Watcher",
    });
    expect(
      parseClientMessage({
        type: "JOIN_SPECTATOR",
        roomCode: "1234",
        playerName: "Watcher",
      }),
    ).toBeNull();

    expect(parseClientMessage({ type: "SET_READY", ready: true })).toEqual({
      type: "SET_READY",
      ready: true,
    });
    expect(parseClientMessage({ type: "SET_READY", ready: 1 })).toBeNull();

    expect(
      parseClientMessage({ type: "KICK_PLAYER", targetPlayerId: "p2" }),
    ).toEqual({ type: "KICK_PLAYER", targetPlayerId: "p2" });
    expect(
      parseClientMessage({ type: "KICK_PLAYER", targetPlayerId: "" }),
    ).toBeNull();

    expect(
      parseClientMessage({ type: "TRANSFER_HOST", targetPlayerId: "p3" }),
    ).toEqual({ type: "TRANSFER_HOST", targetPlayerId: "p3" });

    for (const id of EMOTE_IDS) {
      expect(EMOTE_CATALOG[id].id).toBe(id);
      expect(parseClientMessage({ type: "SEND_EMOTE", emoteId: id })).toEqual({
        type: "SEND_EMOTE",
        emoteId: id,
      });
    }
    expect(
      parseClientMessage({ type: "SEND_EMOTE", emoteId: "unknown_emote" }),
    ).toBeNull();

    expect(
      parseClientMessage({
        type: "TEAM_PING",
        position: { x: 10, y: 5, z: 20 },
        label: "Flank Left",
      }),
    ).toEqual({
      type: "TEAM_PING",
      position: { x: 10, y: 5, z: 20 },
      label: "Flank Left",
    });
    // Reject overly long label, control characters, or non-finite coordinates
    expect(
      parseClientMessage({
        type: "TEAM_PING",
        position: { x: 10, y: 5, z: 20 },
        label: "A".repeat(25),
      }),
    ).toBeNull();
    expect(
      parseClientMessage({
        type: "TEAM_PING",
        position: { x: 10, y: 5, z: 20 },
        label: "Bad\nLabel",
      }),
    ).toBeNull();
    expect(
      parseClientMessage({
        type: "TEAM_PING",
        position: { x: Number.NaN, y: 5, z: 20 },
      }),
    ).toBeNull();
  });

  it("validates Milestone 3 ServerMessage payloads strictly", () => {
    const pubMsg = parseServerMessage({
      type: "PUBLIC_ROOMS",
      rooms: [
        {
          roomCode: "WXYZ",
          hostName: "Alpha",
          theme: "canyon_arch",
          mode: "2v2",
          mapScale: "auto",
          botDifficulty: "veteran",
          humanCount: 2,
          maxPlayers: 4,
          started: false,
          spectatorCount: 1,
          createdAtMs: 1700000000000,
        },
      ],
    });
    expect(pubMsg?.type).toBe("PUBLIC_ROOMS");

    const emoteMsg = parseServerMessage({
      type: "EMOTE_EVENT",
      playerId: "p1",
      playerName: "Alpha",
      team: "A",
      emoteId: "nice_shot",
      timestampMs: 1700000000123,
    });
    expect(emoteMsg?.type).toBe("EMOTE_EVENT");

    const pingMsg = parseServerMessage({
      type: "TEAM_PING_EVENT",
      playerId: "p1",
      playerName: "Alpha",
      team: "A",
      position: { x: 12, y: 6, z: 18 },
      label: "Focus Mole",
      timestampMs: 1700000000456,
    });
    expect(pingMsg?.type).toBe("TEAM_PING_EVENT");

    expect(
      parseServerMessage({
        type: "EMOTE_EVENT",
        playerId: "p1",
        playerName: "Alpha",
        team: "A",
        emoteId: "forged",
        timestampMs: 1700000000123,
      }),
    ).toBeNull();
  });

  it("exports PROTOCOL_VERSION and describes protocol validation failures concisely", () => {
    expect(Number.isInteger(PROTOCOL_VERSION)).toBe(true);
    expect(PROTOCOL_VERSION).toBeGreaterThanOrEqual(2);

    expect(describeClientMessageFailure(null)).toBe("payload must be a JSON object");
    expect(describeClientMessageFailure([])).toBe("payload must be a JSON object");
    expect(describeClientMessageFailure({})).toBe("missing message type");
    expect(describeClientMessageFailure({ type: "OLD_OR_FUTURE_CMD" })).toBe(
      'unsupported message type "OLD_OR_FUTURE_CMD"',
    );
    expect(describeClientMessageFailure({ type: "SET_READY", ready: "yes" })).toBe(
      'invalid "SET_READY" payload',
    );
  });
});
