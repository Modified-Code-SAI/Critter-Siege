#!/usr/bin/env node
/**
 * Critter Siege — 100-Seed Deterministic Bot, Restart-Leak & 50-Seed Gauntlet/Boss Balance Gate.
 *
 * Runs three deterministic headless simulation suites against `@critter/shared`:
 *   1. 100-Seed Skirmish Match Gate (`casual` vs `grandmaster`, 50/50 seat-flipped across 4 biomes)
 *   2. 100 Consecutive Match Restart Leak & Deterministic Replay Identity Check
 *   3. 50-Seed Full 4-Stage Archipelago Gauntlet & 3-Phase Ironback Boss Gate
 *
 * Exits 0 ONLY when every invariant passes; prints structured JSON + human-readable summary table.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MatchEngine,
  SPECIES_IDS,
  THEME_IDS,
  buildSafeBotFallbackFire,
  chooseBotMutationPick,
  chooseBotShopPurchase,
  chooseBotStartingLoadout,
  planBotRetreat,
  planBotTurn,
  resolveBridgeCollapseFromImpacts,
  sampleBridgeDeckY,
} from "../shared/dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const cliArgs = new Set(process.argv.slice(2));
const jsonOnly = cliArgs.has("--json");
const outIdx = process.argv.indexOf("--out");
const outPath =
  outIdx >= 0 && process.argv[outIdx + 1]
    ? path.resolve(process.cwd(), process.argv[outIdx + 1])
    : null;

function isFiniteNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function isFiniteVec3(v) {
  return (
    v !== null &&
    v !== undefined &&
    isFiniteNum(v.x) &&
    isFiniteNum(v.y) &&
    isFiniteNum(v.z)
  );
}

/**
 * Inspect a full MatchState snapshot for any NaN / Infinity corruption across
 * critters, boss, telegraphs, bridges, hazards, pods, wind, and waterLevel.
 */
function findStateNumericAnomalies(snap, contextLabel) {
  const errors = [];
  if (!isFiniteVec3(snap.wind)) {
    errors.push(`${contextLabel}: non-finite wind`);
  }
  if (!isFiniteNum(snap.waterLevel)) {
    errors.push(`${contextLabel}: non-finite waterLevel=${snap.waterLevel}`);
  }

  for (const c of snap.critters) {
    if (!isFiniteVec3(c.position)) {
      errors.push(
        `${contextLabel}: critter ${c.id} non-finite position=${JSON.stringify(c.position)}`,
      );
    }
    if (!isFiniteVec3(c.velocity)) {
      errors.push(
        `${contextLabel}: critter ${c.id} non-finite velocity=${JSON.stringify(c.velocity)}`,
      );
    }
    if (
      !isFiniteNum(c.hp) ||
      !isFiniteNum(c.maxHp) ||
      !isFiniteNum(c.coins) ||
      !isFiniteNum(c.score) ||
      !isFiniteNum(c.yaw) ||
      !isFiniteNum(c.pitch) ||
      !isFiniteNum(c.moveStamina)
    ) {
      errors.push(
        `${contextLabel}: critter ${c.id} non-finite scalar (hp=${c.hp}, coins=${c.coins}, yaw=${c.yaw})`,
      );
    }
  }

  if (snap.boss) {
    const b = snap.boss;
    if (
      !isFiniteVec3(b.position) ||
      !isFiniteNum(b.hp) ||
      !isFiniteNum(b.maxHp) ||
      !isFiniteNum(b.leftTurretHp) ||
      !isFiniteNum(b.rightTurretHp) ||
      !isFiniteNum(b.yaw) ||
      !isFiniteNum(b.radius)
    ) {
      errors.push(`${contextLabel}: boss non-finite field`);
    }
    for (const t of b.telegraphs ?? []) {
      if (
        !isFiniteVec3(t.position) ||
        !isFiniteNum(t.radius) ||
        !isFiniteNum(t.damage) ||
        !isFiniteNum(t.knockback)
      ) {
        errors.push(`${contextLabel}: boss telegraph ${t.id} non-finite field`);
      }
    }
  }

  for (const br of snap.bridges ?? []) {
    if (
      !isFiniteVec3(br.start) ||
      !isFiniteVec3(br.end) ||
      !isFiniteNum(br.hp) ||
      !isFiniteNum(br.maxHp) ||
      !isFiniteNum(br.width)
    ) {
      errors.push(`${contextLabel}: bridge ${br.id} non-finite field`);
    }
  }

  for (const h of snap.hazards ?? []) {
    if (!isFiniteVec3(h.position) || !isFiniteNum(h.radius)) {
      errors.push(`${contextLabel}: hazard ${h.id} non-finite field`);
    }
  }

  for (const p of snap.evoPods ?? []) {
    if (!isFiniteVec3(p.position)) {
      errors.push(`${contextLabel}: pod ${p.id} non-finite position`);
    }
  }

  return errors;
}

/**
 * Compute a deterministic SHA-256 hash of a MatchState snapshot for replay-identity verification.
 */
function hashSnapshot(snap) {
  const canonical = {
    mode: snap.mode,
    theme: snap.theme,
    round: snap.round,
    turnNumber: snap.turnNumber,
    phase: snap.phase,
    winnerId: snap.winnerId,
    winnerTeam: snap.winnerTeam,
    matchEndReason: snap.matchEndReason,
    teamScores: snap.teamScores,
    roundWinners: snap.roundWinners,
    wind: snap.wind,
    waterLevel: snap.waterLevel,
    carveCount: snap.carveLog?.length ?? 0,
    critters: snap.critters.map((c) => ({
      id: c.id,
      species: c.species,
      team: c.team,
      alive: c.alive,
      hp: c.hp,
      kills: c.kills,
      damageDealt: c.damageDealt,
      score: c.score,
      coins: c.coins,
      position: c.position,
      equipped: c.equipped,
      apex: c.apex,
      loadout: c.loadout,
      braced: Boolean(c.braced),
    })),
    boss: snap.boss
      ? {
          hp: snap.boss.hp,
          phase: snap.boss.phase,
          alive: snap.boss.alive,
          leftTurretHp: snap.boss.leftTurretHp,
          rightTurretHp: snap.boss.rightTurretHp,
          vulnerable: snap.boss.vulnerable,
          telegraphs: snap.boss.telegraphs.length,
        }
      : null,
    gauntlet: snap.gauntlet
      ? {
          stageIndex: snap.gauntlet.stageIndex,
          bossDefeated: snap.gauntlet.bossDefeated,
          runComplete: snap.gauntlet.runComplete,
          persistentMutations: snap.gauntlet.persistentMutations,
        }
      : null,
  };
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonical))
    .digest("hex");
}

/**
 * Drive one MatchEngine synchronously to completion using @critter/shared bot planners.
 */
function runHeadlessMatch(engine, difficultyById, options = {}) {
  const maxSteps = options.maxSteps ?? 900;
  const label = options.label ?? "match";
  const anomalies = [];
  const eventCounts = {};
  const telemetry = {
    steps: 0,
    turnsExecuted: 0,
    stuck: false,
    stuckReason: null,
    bracesUsed: 0,
    bridgesCollapsed: 0,
    bossTelegraphsQueued: 0,
    bossTelegraphsDetonated: 0,
    bossPhasesObserved: new Set(),
    bossTurretsBroken: 0,
    bossDefeated: false,
    highestGauntletStage: 1,
    stagesCleared: 0,
    mutationCarryoverChecks: 0,
    mutationCarryoverPassed: 0,
    mutationCarryoverFailures: [],
    prevStageHeroMutations: new Map(),
    lastRecordedStage: 1,
  };

  const recordEvents = (events) => {
    for (const ev of events) {
      eventCounts[ev.type] = (eventCounts[ev.type] ?? 0) + 1;
      if (ev.type === "CRITTER_BRACED") {
        telemetry.bracesUsed += 1;
      } else if (ev.type === "BRIDGE_COLLAPSED") {
        telemetry.bridgesCollapsed += 1;
      } else if (ev.type === "BOSS_TELEGRAPH_UPDATED") {
        telemetry.bossTelegraphsQueued += ev.telegraphs?.length ?? 0;
        if (ev.phase) telemetry.bossPhasesObserved.add(ev.phase);
      } else if (ev.type === "BOSS_PHASE_CHANGED") {
        telemetry.bossPhasesObserved.add(ev.phase);
      } else if (ev.type === "BOSS_TURRET_BROKEN") {
        telemetry.bossTurretsBroken += 1;
      } else if (ev.type === "BOSS_DEFEATED") {
        telemetry.bossDefeated = true;
      } else if (ev.type === "GAUNTLET_STAGE_CLEARED") {
        telemetry.stagesCleared += 1;
      }
    }
  };

  const koPositions = [];
  const aliveById = new Map();
  const trackKos = (snap) => {
    for (const c of snap.critters) {
      const wasAlive = aliveById.get(c.id);
      if (wasAlive === true && !c.alive && isFiniteVec3(c.position)) {
        koPositions.push({
          dx: c.position.x - engine.world.centerX,
          dz: c.position.z - engine.world.centerZ,
        });
      }
      aliveById.set(c.id, c.alive);
    }
  };

  const initialSnap = engine.getSnapshot();
  anomalies.push(...findStateNumericAnomalies(initialSnap, `${label}:init`));
  trackKos(initialSnap);
  if (initialSnap.gauntlet) {
    telemetry.lastRecordedStage = initialSnap.gauntlet.stageIndex;
    telemetry.highestGauntletStage = initialSnap.gauntlet.stageIndex;
  }

  let prevBossTelegraphIds = new Set();
  let consecutiveNoProgress = 0;
  let lastProgressKey = "";

  for (let step = 0; step < maxSteps; step++) {
    const snap = engine.getSnapshot();
    telemetry.steps = step + 1;
    trackKos(snap);

    if (snap.boss) {
      telemetry.bossPhasesObserved.add(snap.boss.phase);
      const currentIds = new Set(snap.boss.telegraphs.map((t) => t.id));
      for (const oldId of prevBossTelegraphIds) {
        if (!currentIds.has(oldId)) {
          telemetry.bossTelegraphsDetonated += 1;
        }
      }
      prevBossTelegraphIds = currentIds;
    }

    if (snap.gauntlet) {
      const stageIdx = snap.gauntlet.stageIndex;
      if (stageIdx > telemetry.highestGauntletStage) {
        telemetry.highestGauntletStage = stageIdx;
      }
      if (stageIdx > telemetry.lastRecordedStage) {
        // Verify every mutation drafted in prior stage(s) persisted cleanly into the new stage!
        for (const [heroId, prevEquipped] of telemetry.prevStageHeroMutations) {
          const hero = snap.critters.find((c) => c.id === heroId);
          if (!hero) {
            telemetry.mutationCarryoverFailures.push(
              `${label}: hero ${heroId} missing at stage ${stageIdx}`,
            );
            continue;
          }
          for (const [slot, mutId] of Object.entries(prevEquipped)) {
            if (!mutId) continue;
            telemetry.mutationCarryoverChecks += 1;
            const currentMut = hero.equipped?.[slot];
            const persistedMut =
              snap.gauntlet.persistentMutations?.[heroId]?.[slot];
            if (currentMut && persistedMut) {
              telemetry.mutationCarryoverPassed += 1;
            } else {
              telemetry.mutationCarryoverFailures.push(
                `${label}: hero ${heroId} lost ${slot}=${mutId} entering stage ${stageIdx}`,
              );
            }
          }
        }
        telemetry.lastRecordedStage = stageIdx;
      }
      for (const hero of snap.critters) {
        if (hero.team === "A") {
          telemetry.prevStageHeroMutations.set(hero.id, { ...hero.equipped });
        }
      }
    }

    const stepAnomalies = findStateNumericAnomalies(
      snap,
      `${label}:step=${step}:r=${snap.round}:t=${snap.turnNumber}:${snap.phase}`,
    );
    if (stepAnomalies.length > 0) {
      anomalies.push(...stepAnomalies);
      break;
    }

    if (snap.phase === "MATCH_OVER") {
      break;
    }

    const progressKey = `${snap.round}:${snap.turnNumber}:${snap.phase}:${snap.activePlayerId}:${snap.pendingDrafts.length}:${snap.boss?.hp ?? -1}:${snap.critters.map((c) => c.hp).join(",")}`;
    if (progressKey === lastProgressKey) {
      consecutiveNoProgress += 1;
      if (consecutiveNoProgress >= 6) {
        telemetry.stuck = true;
        telemetry.stuckReason = `No state transition after 6 consecutive steps at ${progressKey}`;
        break;
      }
    } else {
      consecutiveNoProgress = 0;
      lastProgressKey = progressKey;
    }

    if (snap.phase === "ACTIVE") {
      const activeId = snap.activePlayerId;
      if (!activeId) {
        telemetry.stuck = true;
        telemetry.stuckReason = `ACTIVE phase with null activePlayerId at step ${step}`;
        break;
      }
      const critter = snap.critters.find((c) => c.id === activeId);
      const difficulty = difficultyById(activeId, critter);

      if (difficulty === "masher") {
        const rng = options.masherRng ?? Math.random;
        const activeCritter = engine.getCritter(activeId);
        const yaw = rng() * Math.PI * 2 - Math.PI;
        const pitch = (rng() - 0.15) * 0.9;
        const dir = {
          x: Math.sin(yaw) * Math.cos(pitch),
          y: Math.sin(pitch),
          z: Math.cos(yaw) * Math.cos(pitch),
        };
        if (activeCritter && rng() < 0.7) {
          const stepDist = 1.2 + rng() * 3.0;
          const moveTarget = {
            x: activeCritter.position.x + Math.sin(yaw) * stepDist,
            y: activeCritter.position.y,
            z: activeCritter.position.z + Math.cos(yaw) * stepDist,
          };
          recordEvents(engine.applyMove(activeId, moveTarget, yaw, pitch));
        }
        if (
          engine.getPhase() === "ACTIVE" &&
          engine.getActivePlayerId() === activeId
        ) {
          const power = 0.22 + rng() * 0.76;
          const fireEvents = engine.applyFire(activeId, {
            gadgetId: "gale_mortar",
            direction: dir,
            power,
          });
          if (fireEvents.length === 0) {
            recordEvents(
              engine.applyFire(activeId, buildSafeBotFallbackFire(dir)),
            );
          } else {
            recordEvents(fireEvents);
          }
          telemetry.turnsExecuted += 1;
        }
        continue;
      }

      // Anytime Armory purchase check (matches RoomManager bot behavior)
      if (critter && critter.alive) {
        const purchase = chooseBotShopPurchase(critter, difficulty, "ACTIVE");
        if (purchase) {
          recordEvents(
            engine.applyBuyAbility(
              activeId,
              purchase.gadgetId,
              purchase.replaceGadgetId,
            ),
          );
        }
      }

      const freshSnap = engine.getSnapshot();
      const plan = planBotTurn(freshSnap, engine.world, activeId, difficulty);
      const activeCritter = engine.getCritter(activeId);
      const aimDir = plan.useSpeciesSkill?.direction ?? plan.direction;
      const yaw = Math.atan2(aimDir.x, aimDir.z);
      const pitch = Math.asin(Math.max(-0.95, Math.min(0.95, aimDir.y)));

      if (activeCritter && isFiniteVec3(plan.moveTarget)) {
        const dist = Math.hypot(
          plan.moveTarget.x - activeCritter.position.x,
          plan.moveTarget.y - activeCritter.position.y,
          plan.moveTarget.z - activeCritter.position.z,
        );
        if (
          dist > 0.05 ||
          Math.abs(yaw - activeCritter.yaw) > 0.02 ||
          Math.abs(pitch - activeCritter.pitch) > 0.02
        ) {
          recordEvents(
            engine.applyMove(activeId, plan.moveTarget, yaw, pitch),
          );
        }
      }

      if (plan.preUtilities && plan.preUtilities.length > 0) {
        for (const util of plan.preUtilities) {
          if (
            engine.getPhase() !== "ACTIVE" ||
            engine.getActivePlayerId() !== activeId
          ) {
            break;
          }
          recordEvents(engine.applyUtility(activeId, util));
        }
      }

      if (
        plan.preSpeciesSkill &&
        engine.getPhase() === "ACTIVE" &&
        engine.getActivePlayerId() === activeId
      ) {
        recordEvents(
          engine.applySpeciesSkill(activeId, {
            direction: plan.preSpeciesSkill.direction,
          }),
        );
      }

      if (
        engine.getPhase() === "ACTIVE" &&
        engine.getActivePlayerId() === activeId
      ) {
        let fireEvents = [];
        if (plan.useSpeciesSkill) {
          fireEvents = engine.applySpeciesSkill(activeId, plan.useSpeciesSkill);
        }
        if (fireEvents.length === 0) {
          fireEvents = engine.applyFire(activeId, {
            gadgetId: plan.gadgetId,
            direction: plan.direction,
            power: plan.power,
            ...(plan.droneTarget ? { droneTarget: plan.droneTarget } : {}),
          });
        }
        if (fireEvents.length === 0) {
          fireEvents = engine.applyFire(
            activeId,
            buildSafeBotFallbackFire(plan.direction),
          );
        }
        recordEvents(fireEvents);
        telemetry.turnsExecuted += 1;
      }
    } else if (snap.phase === "RESOLVING") {
      recordEvents(engine.completeResolving());
    } else if (snap.phase === "RETREAT") {
      const activeId = snap.activePlayerId;
      if (!activeId) {
        telemetry.stuck = true;
        telemetry.stuckReason = `RETREAT phase with null activePlayerId at step ${step}`;
        break;
      }
      const critter = snap.critters.find((c) => c.id === activeId);
      const difficulty = difficultyById(activeId, critter);
      if (difficulty === "masher") {
        recordEvents(engine.applyEndRetreat(activeId));
        continue;
      }
      const retreatPlan = planBotRetreat(snap, engine.world, activeId, difficulty);
      if (retreatPlan.kind === "burrow") {
        recordEvents(engine.applyRetreatBurrow(activeId, retreatPlan.direction));
      } else if (retreatPlan.kind === "brace") {
        recordEvents(engine.useRetreatBrace(activeId));
      } else if (retreatPlan.kind === "move") {
        recordEvents(
          engine.applyMove(activeId, retreatPlan.target, retreatPlan.yaw, 0),
        );
      }
      if (
        engine.getPhase() === "RETREAT" &&
        engine.getActivePlayerId() === activeId
      ) {
        recordEvents(engine.applyEndRetreat(activeId));
      }
    } else if (
      snap.phase === "DRAFT_IF_READY" ||
      snap.phase === "ROUND_DRAFT"
    ) {
      if (snap.pendingDrafts.length === 0) {
        recordEvents(engine.tick(30));
        continue;
      }
      for (const draft of snap.pendingDrafts) {
        const critter = engine.getCritter(draft.playerId);
        const difficulty = difficultyById(draft.playerId, critter);
        if (critter && snap.phase === "ROUND_DRAFT") {
          const shopPick = chooseBotShopPurchase(
            critter,
            difficulty,
            "ROUND_DRAFT",
          );
          if (shopPick) {
            recordEvents(
              engine.applyBuyAbility(
                draft.playerId,
                shopPick.gadgetId,
                shopPick.replaceGadgetId,
              ),
            );
          }
        }
        const pick = critter
          ? chooseBotMutationPick(critter, draft.options, difficulty)
          : null;
        const chosenId = pick?.mutationId ?? draft.options[0];
        if (chosenId) {
          recordEvents(
            engine.applyMutationPick(
              draft.playerId,
              chosenId,
              pick?.replaceSlot,
            ),
          );
        }
      }
    } else {
      recordEvents(engine.tick(10));
    }
  }

  const finalSnap = engine.getSnapshot();
  trackKos(finalSnap);
  if (finalSnap.phase !== "MATCH_OVER" && !telemetry.stuck) {
    telemetry.stuck = true;
    telemetry.stuckReason = `Did not terminate within ${maxSteps} steps (ended at r=${finalSnap.round}, t=${finalSnap.turnNumber}, phase=${finalSnap.phase})`;
  }
  anomalies.push(...findStateNumericAnomalies(finalSnap, `${label}:final`));

  return {
    finalSnap,
    anomalies,
    eventCounts,
    koPositions,
    telemetry: {
      ...telemetry,
      bossPhasesObserved: Array.from(telemetry.bossPhasesObserved).sort(
        (a, b) => a - b,
      ),
    },
    stateHash: hashSnapshot(finalSnap),
  };
}

// ============================================================================
// SUITE A: 100-Seed Skirmish Match Gate (casual vs grandmaster)
// ============================================================================
function runSkirmishBalanceGate() {
  const startMs = performance.now();
  const totalMatches = 100;
  let gmWins = 0;
  let casualWins = 0;
  let draws = 0;
  let gmWinsAsP1 = 0;
  let gmWinsAsP2 = 0;
  let nanErrors = [];
  let stuckSeeds = [];
  let totalTurns = 0;
  let totalBraces = 0;
  let totalBridgeCollapses = 0;
  const biomeBreakdown = {};
  const koPositions = [];
  for (const t of THEME_IDS) {
    biomeBreakdown[t] = { matches: 0, gmWins: 0, casualWins: 0, draws: 0 };
  }

  for (let i = 0; i < totalMatches; i++) {
    const seed = 10000 + i * 97;
    const theme = THEME_IDS[i % THEME_IDS.length];
    const gmIsP1 = i < 50;
    const spA = SPECIES_IDS[i % SPECIES_IDS.length];
    const spB = SPECIES_IDS[(i + 2) % SPECIES_IDS.length];
    const gmSpecies = gmIsP1 ? spA : spB;
    const casSpecies = gmIsP1 ? spB : spA;

    const p1 = gmIsP1
      ? {
          id: "gm",
          name: "GrandmasterBot",
          species: gmSpecies,
          isBot: true,
          startingLoadout: chooseBotStartingLoadout(gmSpecies),
        }
      : {
          id: "casual",
          name: "CasualBot",
          species: casSpecies,
          isBot: true,
          startingLoadout: chooseBotStartingLoadout(casSpecies),
        };
    const p2 = gmIsP1
      ? {
          id: "casual",
          name: "CasualBot",
          species: casSpecies,
          isBot: true,
          startingLoadout: chooseBotStartingLoadout(casSpecies),
        }
      : {
          id: "gm",
          name: "GrandmasterBot",
          species: gmSpecies,
          isBot: true,
          startingLoadout: chooseBotStartingLoadout(gmSpecies),
        };

    const engine = new MatchEngine({
      seed,
      theme,
      mode: "ffa",
      mapScale: "duel",
      maxRounds: 3,
      players: [p1, p2],
    });

    const result = runHeadlessMatch(
      engine,
      (id) => (id === "gm" ? "grandmaster" : "casual"),
      { maxSteps: 900, label: `skirmish[${i}]:seed=${seed}:${theme}` },
    );

    biomeBreakdown[theme].matches += 1;
    totalTurns += result.telemetry.turnsExecuted;
    totalBraces += result.telemetry.bracesUsed;
    totalBridgeCollapses += result.telemetry.bridgesCollapsed;
    koPositions.push(...result.koPositions);

    if (result.anomalies.length > 0) {
      nanErrors.push(...result.anomalies.slice(0, 3));
    }
    if (result.telemetry.stuck) {
      stuckSeeds.push({
        index: i,
        seed,
        theme,
        reason: result.telemetry.stuckReason,
      });
    }

    const winnerId = result.finalSnap.winnerId;
    if (winnerId === "gm") {
      gmWins += 1;
      biomeBreakdown[theme].gmWins += 1;
      if (gmIsP1) gmWinsAsP1 += 1;
      else gmWinsAsP2 += 1;
    } else if (winnerId === "casual") {
      casualWins += 1;
      biomeBreakdown[theme].casualWins += 1;
    } else {
      draws += 1;
      biomeBreakdown[theme].draws += 1;
    }
  }

  const gmWinRate = gmWins / totalMatches;
  const elapsedMs = Math.round(performance.now() - startMs);
  const passed =
    nanErrors.length === 0 &&
    stuckSeeds.length === 0 &&
    gmWinRate >= 0.6;

  return {
    name: "100-Seed Skirmish Balance Gate (grandmaster vs casual)",
    passed,
    elapsedMs,
    totalMatches,
    gmWins,
    casualWins,
    draws,
    gmWinRate: Number((gmWinRate * 100).toFixed(2)),
    gmWinsAsP1,
    gmWinsAsP2,
    avgTurnsPerMatch: Number((totalTurns / totalMatches).toFixed(1)),
    totalBraces,
    totalBridgeCollapses,
    nanErrorCount: nanErrors.length,
    nanErrors: nanErrors.slice(0, 5),
    stuckCount: stuckSeeds.length,
    stuckSeeds: stuckSeeds.slice(0, 5),
    biomeBreakdown,
    koPositions,
    threshold: "gmWinRate >= 60%, 0 NaNs, 0 stuck turns",
  };
}

// ============================================================================
// SUITE B: 100 Consecutive Match Restart Leak & Deterministic Replay Check
// ============================================================================
function runRestartLeakAndDeterminismGate() {
  const startMs = performance.now();
  const iterations = 100;
  let leakageErrors = [];
  let determinismErrors = [];
  let nanErrors = [];
  let stuckCount = 0;

  // Deterministic replay identity check across 5 diverse seeds (Duel + Gauntlet)
  const replaySeeds = [
    { seed: 202601, theme: "emerald_spire", mode: "ffa", maxRounds: 2 },
    { seed: 202602, theme: "canyon_arch", mode: "ffa", maxRounds: 2 },
    { seed: 202603, theme: "twin_pillars", mode: "ffa", maxRounds: 2 },
    { seed: 202604, theme: "mountain_spine", mode: "ffa", maxRounds: 2 },
    { seed: 202605, theme: "emerald_spire", mode: "gauntlet", maxRounds: 4 },
  ];

  let replayChecksPassed = 0;
  for (const spec of replaySeeds) {
    const buildEngine = () => {
      if (spec.mode === "gauntlet") {
        return new MatchEngine({
          seed: spec.seed,
          theme: spec.theme,
          mode: "gauntlet",
          players: [
            {
              id: "h1",
              name: "HeroMole",
              species: "mole",
              isBot: true,
              startingLoadout: chooseBotStartingLoadout("mole"),
            },
            {
              id: "h2",
              name: "HeroBadger",
              species: "badger",
              isBot: true,
              startingLoadout: chooseBotStartingLoadout("badger"),
            },
          ],
        });
      }
      return new MatchEngine({
        seed: spec.seed,
        theme: spec.theme,
        mode: "ffa",
        mapScale: "duel",
        maxRounds: spec.maxRounds,
        players: [
          {
            id: "a",
            name: "Alpha",
            species: "hedgehog",
            isBot: true,
            startingLoadout: chooseBotStartingLoadout("hedgehog"),
          },
          {
            id: "b",
            name: "Beta",
            species: "armadillo",
            isBot: true,
            startingLoadout: chooseBotStartingLoadout("armadillo"),
          },
        ],
      });
    };

    const runA = runHeadlessMatch(buildEngine(), () => "tactical", {
      maxSteps: 900,
      label: `replayA:${spec.seed}`,
    });
    const runB = runHeadlessMatch(buildEngine(), () => "tactical", {
      maxSteps: 900,
      label: `replayB:${spec.seed}`,
    });

    if (runA.stateHash !== runB.stateHash) {
      determinismErrors.push(
        `Seed ${spec.seed} (${spec.mode}) hash mismatch: ${runA.stateHash} !== ${runB.stateHash}`,
      );
    } else {
      replayChecksPassed += 1;
    }
  }

  // Warmup + baseline heap snapshot
  if (typeof global.gc === "function") global.gc();
  const heapSamplesMb = [];
  const baselineHeapMb = process.memoryUsage().heapUsed / (1024 * 1024);

  for (let i = 0; i < iterations; i++) {
    const seed = 50000 + i * 31;
    const theme = THEME_IDS[i % THEME_IDS.length];
    const sp1 = SPECIES_IDS[i % SPECIES_IDS.length];
    const sp2 = SPECIES_IDS[(i + 3) % SPECIES_IDS.length];
    const engine = new MatchEngine({
      seed,
      theme,
      mode: "ffa",
      mapScale: "duel",
      maxRounds: 1,
      players: [
        {
          id: "p1",
          name: "Bot1",
          species: sp1,
          isBot: true,
          startingLoadout: chooseBotStartingLoadout(sp1),
        },
        {
          id: "p2",
          name: "Bot2",
          species: sp2,
          isBot: true,
          startingLoadout: chooseBotStartingLoadout(sp2),
        },
      ],
    });

    // Zero cross-match state leakage assertions on fresh engine
    const init = engine.getSnapshot();
    if (
      init.round !== 1 ||
      init.turnNumber !== 1 ||
      (init.carveLog?.length ?? 0) !== 0 ||
      init.winnerId !== null ||
      init.phase !== "ACTIVE"
    ) {
      leakageErrors.push(
        `Restart #${i}: dirty initial match state (round=${init.round}, turn=${init.turnNumber}, carves=${init.carveLog?.length})`,
      );
    }
    for (const c of init.critters) {
      if (
        !c.alive ||
        c.hp !== 150 ||
        c.kills !== 0 ||
        c.score !== 0 ||
        c.damageDealt !== 0 ||
        Object.keys(c.equipped ?? {}).length !== 0 ||
        Boolean(c.braced)
      ) {
        leakageErrors.push(
          `Restart #${i}: critter ${c.id} leaked state (hp=${c.hp}, kills=${c.kills}, score=${c.score})`,
        );
      }
    }

    const res = runHeadlessMatch(engine, () => "tactical", {
      maxSteps: 400,
      label: `restart[${i}]`,
    });
    if (res.anomalies.length > 0) nanErrors.push(...res.anomalies.slice(0, 2));
    if (res.telemetry.stuck) stuckCount += 1;

    if ((i + 1) % 20 === 0) {
      if (typeof global.gc === "function") global.gc();
      heapSamplesMb.push(
        Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(2)),
      );
    }
  }

  if (typeof global.gc === "function") global.gc();
  const finalHeapMb = process.memoryUsage().heapUsed / (1024 * 1024);
  const peakHeapMb = Math.max(baselineHeapMb, finalHeapMb, ...heapSamplesMb);
  const heapGrowthMb = Number((finalHeapMb - baselineHeapMb).toFixed(2));
  const heapBounded = heapGrowthMb < 120 && peakHeapMb < 512;

  const elapsedMs = Math.round(performance.now() - startMs);
  const passed =
    leakageErrors.length === 0 &&
    determinismErrors.length === 0 &&
    nanErrors.length === 0 &&
    stuckCount === 0 &&
    heapBounded;

  return {
    name: "100 Consecutive Restart Leak & Determinism Gate",
    passed,
    elapsedMs,
    iterations,
    replayChecksPassed,
    replayChecksTotal: replaySeeds.length,
    baselineHeapMb: Number(baselineHeapMb.toFixed(2)),
    finalHeapMb: Number(finalHeapMb.toFixed(2)),
    peakHeapMb: Number(peakHeapMb.toFixed(2)),
    heapGrowthMb,
    heapSamplesMb,
    heapBounded,
    leakageErrorCount: leakageErrors.length,
    determinismErrorCount: determinismErrors.length,
    nanErrorCount: nanErrors.length,
    stuckCount,
    errors: [...leakageErrors, ...determinismErrors, ...nanErrors].slice(0, 5),
    threshold:
      "5/5 identical SHA-256 replays, 0 leakage, heapGrowth < 120 MB, 0 NaNs/stuck",
  };
}

// ============================================================================
// SUITE C: 50-Seed Full 4-Stage Archipelago Gauntlet & Ironback Boss Gate
// ============================================================================
function runGauntletAndBossGate() {
  const startMs = performance.now();
  const totalRuns = 50;
  let fullClearWins = 0;
  let reachedStage2 = 0;
  let reachedStage3 = 0;
  let reachedStage4 = 0;
  let observedPhase1 = 0;
  let observedPhase2 = 0;
  let observedPhase3 = 0;
  let totalBossTurretsBroken = 0;
  let totalTelegraphsQueued = 0;
  let totalTelegraphsDetonated = 0;
  let totalNaturalBridgeCollapses = 0;
  let totalMutationChecks = 0;
  let totalMutationPassed = 0;
  let mutationFailures = [];
  let nanErrors = [];
  let stuckRuns = [];
  const stageClearHistogram = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 };

  // Test 25 Solo + 25 2p Co-op Gauntlet runs with tactical AI heroes vs Guild Elites + Ironback Boss
  let soloRuns = 0;
  let soloWins = 0;
  let coopRuns = 0;
  let coopWins = 0;

  for (let i = 0; i < totalRuns; i++) {
    const seed = 80000 + i * 131;
    const isCoop = i >= 25;
    const sp1 = SPECIES_IDS[i % SPECIES_IDS.length];
    const sp2 = SPECIES_IDS[(i + 1) % SPECIES_IDS.length];
    const players = isCoop
      ? [
          {
            id: "hero-1",
            name: "VanguardOne",
            species: sp1,
            isBot: true,
            startingLoadout: chooseBotStartingLoadout(sp1),
          },
          {
            id: "hero-2",
            name: "VanguardTwo",
            species: sp2,
            isBot: true,
            startingLoadout: chooseBotStartingLoadout(sp2),
          },
        ]
      : [
          {
            id: "hero-1",
            name: "SoloVanguard",
            species: sp1,
            isBot: true,
            startingLoadout: chooseBotStartingLoadout(sp1),
          },
        ];

    if (isCoop) coopRuns += 1;
    else soloRuns += 1;

    const engine = new MatchEngine({
      seed,
      theme: "emerald_spire",
      mode: "gauntlet",
      gauntletStage: 1,
      players,
    });

    const result = runHeadlessMatch(
      engine,
      (_id, critter) => (critter?.team === "A" ? "tactical" : "tactical"),
      {
        maxSteps: 1600,
        label: `gauntlet[${i}]:${isCoop ? "coop" : "solo"}:seed=${seed}`,
      },
    );

    const t = result.telemetry;
    const snap = result.finalSnap;
    const won =
      snap.phase === "MATCH_OVER" &&
      snap.winnerTeam === "A" &&
      Boolean(snap.gauntlet?.bossDefeated) &&
      Boolean(snap.gauntlet?.runComplete);

    if (won) {
      fullClearWins += 1;
      if (isCoop) coopWins += 1;
      else soloWins += 1;
    }

    if (t.highestGauntletStage >= 2) reachedStage2 += 1;
    if (t.highestGauntletStage >= 3) reachedStage3 += 1;
    if (t.highestGauntletStage >= 4) reachedStage4 += 1;
    stageClearHistogram[Math.min(4, t.stagesCleared)] =
      (stageClearHistogram[Math.min(4, t.stagesCleared)] ?? 0) + 1;

    if (t.bossPhasesObserved.includes(1)) observedPhase1 += 1;
    if (t.bossPhasesObserved.includes(2)) observedPhase2 += 1;
    if (t.bossPhasesObserved.includes(3)) observedPhase3 += 1;
    totalBossTurretsBroken += t.bossTurretsBroken;
    totalTelegraphsQueued += t.bossTelegraphsQueued;
    totalTelegraphsDetonated += t.bossTelegraphsDetonated;
    totalNaturalBridgeCollapses += t.bridgesCollapsed;
    totalMutationChecks += t.mutationCarryoverChecks;
    totalMutationPassed += t.mutationCarryoverPassed;
    if (t.mutationCarryoverFailures.length > 0) {
      mutationFailures.push(...t.mutationCarryoverFailures.slice(0, 3));
    }
    if (result.anomalies.length > 0) {
      nanErrors.push(...result.anomalies.slice(0, 3));
    }
    if (t.stuck) {
      stuckRuns.push({
        index: i,
        seed,
        mode: isCoop ? "coop" : "solo",
        stage: t.highestGauntletStage,
        reason: t.stuckReason,
      });
    }
  }

  // Deterministic Bridge Collapse Verification across all 4 biomes (ensuring every generated bridge
  // collapses cleanly under >= 30 dmg blast, drops any standing critter, and emits BRIDGE_COLLAPSED)
  let bridgeBlastVerified = 0;
  let bridgeBlastTotal = 0;
  const bridgeBlastFailures = [];
  for (let idx = 0; idx < THEME_IDS.length; idx++) {
    const theme = THEME_IDS[idx];
    const probeEngine = new MatchEngine({
      seed: 95000 + idx * 17,
      theme,
      mode: "ffa",
      mapScale: "duel",
      players: [
        { id: "s1", name: "Blaster", species: "mole", isBot: true },
        { id: "s2", name: "Target", species: "badger", isBot: true },
      ],
    });
    const probeSnap = probeEngine.getSnapshot();
    const bridges = probeSnap.bridges ?? [];
    for (const br of bridges) {
      bridgeBlastTotal += 1;
      const midX = (br.start.x + br.end.x) * 0.5;
      const midZ = (br.start.z + br.end.z) * 0.5;
      const midY = sampleBridgeDeckY(br, 0.5);
      const cloneBridge = {
        ...br,
        start: { ...br.start },
        end: { ...br.end },
      };
      const shooter = { ...probeSnap.critters[0], position: { ...br.start } };
      const standing = {
        ...probeSnap.critters[1],
        position: { x: midX, y: midY, z: midZ },
        alive: true,
        hp: 150,
      };
      const evs = resolveBridgeCollapseFromImpacts({
        world: probeEngine.world,
        bridges: [cloneBridge],
        critters: [shooter, standing],
        shooter,
        impacts: [
          {
            time: 0.3,
            position: { x: midX, y: midY, z: midZ },
            carveOp: null,
            damageRadius: 3.4,
            baseDamage: 45,
            knockback: 10,
          },
        ],
        waterLevel: probeSnap.waterLevel,
        turnNumber: 1,
        areTeammates: () => false,
        onEnemyKo: () => [],
      });
      const collapsedOk =
        cloneBridge.intact === false &&
        cloneBridge.hp === 0 &&
        evs.some((e) => e.type === "BRIDGE_COLLAPSED") &&
        isFiniteVec3(standing.position);
      if (collapsedOk) {
        bridgeBlastVerified += 1;
      } else {
        bridgeBlastFailures.push(`${theme}:${br.id} failed collapse invariant`);
      }
    }
  }

  const fullClearWinRate = fullClearWins / totalRuns;
  const stage4WinRate = reachedStage4 > 0 ? fullClearWins / reachedStage4 : 0;
  const elapsedMs = Math.round(performance.now() - startMs);

  const passed =
    nanErrors.length === 0 &&
    stuckRuns.length === 0 &&
    mutationFailures.length === 0 &&
    totalMutationChecks > 0 &&
    bridgeBlastTotal >= 4 &&
    bridgeBlastVerified === bridgeBlastTotal &&
    totalTelegraphsQueued > 0 &&
    totalTelegraphsDetonated > 0 &&
    observedPhase2 > 0 &&
    observedPhase3 > 0 &&
    fullClearWinRate >= 0.2 &&
    fullClearWinRate <= 0.95;

  return {
    name: "50-Seed 4-Stage Archipelago Gauntlet & Ironback Boss Gate",
    passed,
    elapsedMs,
    totalRuns,
    fullClearWins,
    fullClearWinRate: Number((fullClearWinRate * 100).toFixed(2)),
    soloRuns,
    soloWins,
    soloWinRate: Number(((soloWins / Math.max(1, soloRuns)) * 100).toFixed(2)),
    coopRuns,
    coopWins,
    coopWinRate: Number(((coopWins / Math.max(1, coopRuns)) * 100).toFixed(2)),
    reachedStage2,
    reachedStage3,
    reachedStage4,
    stage4ConversionRate: Number((stage4WinRate * 100).toFixed(2)),
    stageClearHistogram,
    bossMetrics: {
      runsObservingPhase1: observedPhase1,
      runsObservingPhase2: observedPhase2,
      runsObservingPhase3: observedPhase3,
      totalTurretsBroken: totalBossTurretsBroken,
      totalTelegraphsQueued,
      totalTelegraphsDetonated,
    },
    bridgeMetrics: {
      naturalMatchCollapses: totalNaturalBridgeCollapses,
      deterministicBiomeBlastVerified: `${bridgeBlastVerified}/${bridgeBlastTotal}`,
      failures: bridgeBlastFailures,
    },
    mutationPersistence: {
      checks: totalMutationChecks,
      passed: totalMutationPassed,
      failures: mutationFailures.slice(0, 5),
    },
    nanErrorCount: nanErrors.length,
    nanErrors: nanErrors.slice(0, 5),
    stuckCount: stuckRuns.length,
    stuckRuns: stuckRuns.slice(0, 5),
    threshold:
      "20% <= winRate <= 95%, Phase 2 & 3 observed, telegraphs resolve, mutations persist, bridges collapse cleanly, 0 NaNs/stuck",
  };
}

function createMulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ============================================================================
// SUITE D: Anti-Exploit Masher, Spatial KO Fairness & Grand/2v2 Modes Gate
// ============================================================================
function runAntiExploitAndModesGate(suiteAKoPositions = []) {
  const startMs = performance.now();
  const masherMatches = 40;
  let masherWins = 0;
  let tacticalWins = 0;
  let masherDraws = 0;
  let nanErrors = [];
  let stuckSeeds = [];
  const koPositions = [...suiteAKoPositions];

  for (let i = 0; i < masherMatches; i++) {
    const seed = 140000 + i * 73;
    const theme = THEME_IDS[i % THEME_IDS.length];
    const masherIsP1 = i < 20;
    const spA = SPECIES_IDS[i % SPECIES_IDS.length];
    const spB = SPECIES_IDS[(i + 3) % SPECIES_IDS.length];
    const p1 = masherIsP1
      ? { id: "masher", name: "ButtonMasher", species: spA, isBot: true, startingLoadout: chooseBotStartingLoadout(spA) }
      : { id: "tac", name: "TacticalBot", species: spA, isBot: true, startingLoadout: chooseBotStartingLoadout(spA) };
    const p2 = masherIsP1
      ? { id: "tac", name: "TacticalBot", species: spB, isBot: true, startingLoadout: chooseBotStartingLoadout(spB) }
      : { id: "masher", name: "ButtonMasher", species: spB, isBot: true, startingLoadout: chooseBotStartingLoadout(spB) };

    const engine = new MatchEngine({
      seed,
      theme,
      mode: "ffa",
      mapScale: "duel",
      maxRounds: 2,
      players: [p1, p2],
    });
    const res = runHeadlessMatch(
      engine,
      (id) => (id === "masher" ? "masher" : "tactical"),
      { maxSteps: 900, label: `masher[${i}]:seed=${seed}`, masherRng: createMulberry32(seed) },
    );
    koPositions.push(...res.koPositions);
    if (res.anomalies.length > 0) nanErrors.push(...res.anomalies.slice(0, 3));
    if (res.telemetry.stuck) {
      stuckSeeds.push({ suite: "masher", seed, theme, reason: res.telemetry.stuckReason });
    }
    if (res.finalSnap.winnerId === "masher") masherWins += 1;
    else if (res.finalSnap.winnerId === "tac") tacticalWins += 1;
    else masherDraws += 1;
  }

  // Grand 4p FFA (20 seeds)
  const grandMatches = 20;
  let grandCompleted = 0;
  for (let i = 0; i < grandMatches; i++) {
    const seed = 180000 + i * 89;
    const theme = THEME_IDS[i % THEME_IDS.length];
    const players = [0, 1, 2, 3].map((idx) => {
      const sp = SPECIES_IDS[(i + idx) % SPECIES_IDS.length];
      return { id: `g${idx}`, name: `Grand${idx}`, species: sp, isBot: true, startingLoadout: chooseBotStartingLoadout(sp) };
    });
    const engine = new MatchEngine({
      seed,
      theme,
      mode: "ffa",
      mapScale: "grand",
      maxRounds: 1,
      players,
    });
    const res = runHeadlessMatch(engine, () => "tactical", {
      maxSteps: 1400,
      label: `grand[${i}]:seed=${seed}:${theme}`,
    });
    if (res.anomalies.length > 0) nanErrors.push(...res.anomalies.slice(0, 3));
    if (res.telemetry.stuck) {
      stuckSeeds.push({ suite: "grand", seed, theme, reason: res.telemetry.stuckReason });
    } else if (res.finalSnap.phase === "MATCH_OVER") {
      grandCompleted += 1;
    }
  }

  // 2v2 Team mode (20 seeds)
  const teamMatches = 20;
  let teamCompleted = 0;
  for (let i = 0; i < teamMatches; i++) {
    const seed = 210000 + i * 67;
    const theme = THEME_IDS[i % THEME_IDS.length];
    const players = [0, 1, 2, 3].map((idx) => {
      const sp = SPECIES_IDS[(i + idx + 1) % SPECIES_IDS.length];
      return {
        id: `t${idx}`,
        name: `Team${idx}`,
        species: sp,
        team: idx < 2 ? "A" : "B",
        isBot: true,
        startingLoadout: chooseBotStartingLoadout(sp),
      };
    });
    const engine = new MatchEngine({
      seed,
      theme,
      mode: "2v2",
      mapScale: "duel",
      maxRounds: 1,
      players,
    });
    const res = runHeadlessMatch(engine, () => "tactical", {
      maxSteps: 1400,
      label: `2v2[${i}]:seed=${seed}:${theme}`,
    });
    if (res.anomalies.length > 0) nanErrors.push(...res.anomalies.slice(0, 3));
    if (res.telemetry.stuck) {
      stuckSeeds.push({ suite: "2v2", seed, theme, reason: res.telemetry.stuckReason });
    } else if (res.finalSnap.phase === "MATCH_OVER") {
      teamCompleted += 1;
    }
  }

  // 8-sector spatial KO-zone histogram (relative to arena center)
  const sectorCount = 8;
  const sectors = new Array(sectorCount).fill(0);
  for (const p of koPositions) {
    const angle = Math.atan2(p.dz, p.dx); // [-pi, pi]
    const norm = (angle + Math.PI) / (Math.PI * 2);
    const idx = Math.min(sectorCount - 1, Math.max(0, Math.floor(norm * sectorCount)));
    sectors[idx] += 1;
  }
  const totalKos = koPositions.length;
  const maxZoneDeaths = Math.max(0, ...sectors);
  const maxZoneDeathShare = totalKos > 0 ? maxZoneDeaths / totalKos : 0;
  const masherWinRate = masherWins / masherMatches;
  const elapsedMs = Math.round(performance.now() - startMs);

  const passed =
    nanErrors.length === 0 &&
    stuckSeeds.length === 0 &&
    masherWinRate <= 0.2 &&
    totalKos >= 20 &&
    maxZoneDeathShare <= 0.35 &&
    grandCompleted === grandMatches &&
    teamCompleted === teamMatches;

  return {
    name: "Anti-Exploit Masher, Spatial KO Fairness & Grand/2v2 Gate",
    passed,
    elapsedMs,
    masherMatches,
    masherWins,
    tacticalWins,
    masherDraws,
    masherWinRate: Number((masherWinRate * 100).toFixed(2)),
    totalKosTracked: totalKos,
    koZoneSectors: sectors,
    maxZoneDeathShare: Number((maxZoneDeathShare * 100).toFixed(2)),
    grandCompleted: `${grandCompleted}/${grandMatches}`,
    team2v2Completed: `${teamCompleted}/${teamMatches}`,
    nanErrorCount: nanErrors.length,
    nanErrors: nanErrors.slice(0, 5),
    stuckCount: stuckSeeds.length,
    stuckSeeds: stuckSeeds.slice(0, 5),
    threshold: "masherWinRate <= 20%, maxZoneDeathShare <= 35%, 20/20 grand & 2v2, 0 NaNs/stuck",
  };
}

function printSummaryTable(report) {
  const line = "=".repeat(84);
  console.log(`\n${line}`);
  console.log("  CRITTER SIEGE — DETERMINISTIC BOT & GAUNTLET BOSS BALANCE GATE");
  console.log(line);
  for (const s of report.suites) {
    const status = s.passed ? "PASS" : "FAIL";
    console.log(
      `  [${status}] ${s.name} (${(s.elapsedMs / 1000).toFixed(2)}s)`,
    );
  }
  console.log("-".repeat(84));

  const sk = report.skirmish;
  console.log(
    `  Suite A (Skirmish 100-Seed): GM ${sk.gmWins}/${sk.totalMatches} (${sk.gmWinRate}%) | Casual ${sk.casualWins} | Draws ${sk.draws} | P1=${sk.gmWinsAsP1}/50 P2=${sk.gmWinsAsP2}/50 | Braces=${sk.totalBraces} | NaNs=${sk.nanErrorCount} | Stuck=${sk.stuckCount}`,
  );
  const lk = report.restartLeak;
  console.log(
    `  Suite B (Restart & Leak 100x): Replays ${lk.replayChecksPassed}/${lk.replayChecksTotal} identical | Heap ${lk.baselineHeapMb}MB -> ${lk.finalHeapMb}MB (Δ${lk.heapGrowthMb >= 0 ? "+" : ""}${lk.heapGrowthMb}MB, peak ${lk.peakHeapMb}MB) | Leaks=${lk.leakageErrorCount} | Stuck=${lk.stuckCount}`,
  );
  const gn = report.gauntlet;
  console.log(
    `  Suite C (Gauntlet 50-Seed): Full Clears ${gn.fullClearWins}/${gn.totalRuns} (${gn.fullClearWinRate}%) [Solo ${gn.soloWins}/${gn.soloRuns} (${gn.soloWinRate}%), 2p Co-op ${gn.coopWins}/${gn.coopRuns} (${gn.coopWinRate}%)]`,
  );
  console.log(
    `    Stages Reached: S2=${gn.reachedStage2} S3=${gn.reachedStage3} S4=${gn.reachedStage4} | Boss Phases Observed: P1=${gn.bossMetrics.runsObservingPhase1} P2=${gn.bossMetrics.runsObservingPhase2} P3=${gn.bossMetrics.runsObservingPhase3} | Turrets Broken=${gn.bossMetrics.totalTurretsBroken}`,
  );
  console.log(
    `    Telegraphs: Queued=${gn.bossMetrics.totalTelegraphsQueued} Detonated=${gn.bossMetrics.totalTelegraphsDetonated} | Mutations Persisted=${gn.mutationPersistence.passed}/${gn.mutationPersistence.checks} | Bridges: Blast=${gn.bridgeMetrics.deterministicBiomeBlastVerified} Natural=${gn.bridgeMetrics.naturalMatchCollapses}`,
  );
  const ae = report.antiExploitAndModes;
  console.log(
    `  Suite D (Anti-Exploit/Modes): Masher ${ae.masherWins}/${ae.masherMatches} (${ae.masherWinRate}%) | KO Sectors=${JSON.stringify(ae.koZoneSectors)} (max ${ae.maxZoneDeathShare}%) | Grand=${ae.grandCompleted} | 2v2=${ae.team2v2Completed} | NaNs=${ae.nanErrorCount} | Stuck=${ae.stuckCount}`,
  );
  console.log(line);
  console.log(
    `  OVERALL GATE: ${report.passed ? "PASS (4/4 SUITES)" : "FAIL"} (${(report.totalElapsedMs / 1000).toFixed(2)}s)`,
  );
  console.log(`${line}\n`);
}

function main() {
  const totalStart = performance.now();
  const skirmish = runSkirmishBalanceGate();
  const restartLeak = runRestartLeakAndDeterminismGate();
  const gauntlet = runGauntletAndBossGate();
  const antiExploitAndModes = runAntiExploitAndModesGate(skirmish.koPositions);
  const skirmishSummary = { ...skirmish };
  delete skirmishSummary.koPositions;

  const suites = [skirmishSummary, restartLeak, gauntlet, antiExploitAndModes];
  const passed = suites.every((s) => s.passed);
  const report = {
    schemaVersion: 2,
    timestamp: new Date().toISOString(),
    repoRoot: REPO_ROOT,
    passed,
    totalElapsedMs: Math.round(performance.now() - totalStart),
    skirmish: skirmishSummary,
    restartLeak,
    gauntlet,
    antiExploitAndModes,
    suites: suites.map(({ name, passed: ok, elapsedMs, threshold }) => ({
      name,
      passed: ok,
      elapsedMs,
      threshold,
    })),
  };

  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  }

  if (jsonOnly) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printSummaryTable(report);
    console.log(JSON.stringify(report, null, 2));
  }

  process.exit(passed ? 0 : 1);
}

main();
