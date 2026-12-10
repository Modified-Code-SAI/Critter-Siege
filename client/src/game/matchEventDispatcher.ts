import {
  GADGET_CATALOG,
  SPARK_MINE_DAMAGE,
  THORN_DAMAGE,
  type EngineEvent,
  type GadgetId,
  type MatchState,
  type SdfWorld,
  type Vec3,
} from "@critter/shared";
import type { SarcasticAnnouncer } from "../audio/announcer.js";
import type { SynthAudio } from "../audio/synthAudio.js";
import type { CameraRig } from "./cameraRig.js";
import {
  createScaledGrappleAnimState,
  type GrappleAnimState,
} from "./grappleAnimation.js";
import type { InputController } from "./inputController.js";
import type { LocalMovementController } from "./localMovementController.js";
import type {
  DeferredImpactEvent,
  ShotPlaybackController,
} from "./shotPlaybackController.js";
import type { CritterRigSync } from "../scene/critterRigSync.js";
import type { VfxSystem } from "../scene/vfx.js";
import type { HudController } from "../ui/hud.js";

interface ExtendedDispatcherAudio {
  playTurnStart?: (isMyTurn: boolean) => void;
  playSplashBoing: (worldPos?: Vec3) => void;
}

interface ExtendedDispatcherVfx {
  spawnEvolutionBurst?: (pos: Vec3, color?: number) => void;
  spawnVictoryBurst?: (pos: Vec3, color?: number) => void;
  spawnKoBurst?: (pos: Vec3, color?: number) => void;
}

interface ExtendedDispatcherRig {
  triggerVictoryCelebration?: () => void;
}

function parseColorHex(hex?: string): number | undefined {
  if (!hex || typeof hex !== "string") return undefined;
  const cleaned = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return undefined;
  return Number.parseInt(cleaned, 16);
}

function shouldPlayEvolutionStinger(
  eventPlayerId: string,
  localPlayerId: string | null,
): boolean {
  return localPlayerId !== null && eventPlayerId === localPlayerId;
}

export interface MatchEventStateRefs {
  getMatchState: () => MatchState | null;
  setMatchState: (state: MatchState) => void;
  getWorld: () => SdfWorld;
  getLocalPlayerId: () => string | null;
  getLastTurnPhase: () => MatchState["phase"] | null;
  setLastTurnPhase: (phase: MatchState["phase"] | null) => void;
  getLastActivePlayerId: () => string | null;
  setLastActivePlayerId: (id: string | null) => void;
  getLastActivePlayerName: () => string;
  setLastActivePlayerName: (name: string) => void;
  getShotFiredThisActiveTurn: () => boolean;
  setShotFiredThisActiveTurn: (fired: boolean) => void;
  setSelectedGadget: (gadgetId: GadgetId) => void;
  syncInputGameplayActive: () => void;
  spawnWorldPopup: (
    worldPos: Vec3,
    text: string,
    tone: "damage" | "heal" | "shield" | "event",
    tier?: "normal" | "big" | "crit" | "ko",
  ) => void;
  grappleGlides: Map<string, GrappleAnimState>;
  movement: LocalMovementController;
  shotController: ShotPlaybackController;
  rigSync: CritterRigSync;
  vfx: VfxSystem;
  audio: SynthAudio;
  announcer: SarcasticAnnouncer;
  cameraRig: CameraRig;
  hud: HudController;
  input: InputController;
  triggerPostImpactPulse?: (intensity: number) => void;
  onVisualSoundCue?: (label: string, worldPos?: Vec3) => void;
  onMicroSlowMo?: (durationSec: number, minTimeScale: number) => void;
  onImpactRumble?: (strong: number, weak: number, durationMs: number) => void;
}

/**
 * Dispatches authoritative MatchEngine event batches to audio, announcer, VFX, HUD,
 * ShotPlaybackController, and LocalMovementController — properly deferring post-shot
 * HAZARD_TRIGGERED and WATER_RESCUED events until projectile impact arrival.
 */
export class MatchEventDispatcher {
  private readonly ctx: MatchEventStateRefs;

  public constructor(ctx: MatchEventStateRefs) {
    this.ctx = ctx;
  }

  public dispatchBatch(events: EngineEvent[]): void {
    const localId = this.ctx.getLocalPlayerId();
    const hasBatchPrismIntercept = events.some(
      (e) =>
        e.type === "SHOT_RESOLVED" &&
        (e.simulation.shatteredPrismWallIds?.length ?? 0) > 0,
    );
    const hasBatchShot = events.some((e) => e.type === "SHOT_RESOLVED");
    const hasBatchRoundEnd = events.some(
      (e) => e.type === "ROUND_ENDED" || e.type === "MATCH_ENDED",
    );
    const hasBatchWaterOrHazard = events.some(
      (e) =>
        e.type === "WATER_RESCUED" ||
        e.type === "WATER_ROSE" ||
        e.type === "HAZARD_TRIGGERED",
    );

    // Ensure SHOT_RESOLVED in the batch initializes ShotPlayback BEFORE any
    // HAZARD_TRIGGERED / WATER_RESCUED from the same batch so they defer cleanly to impact.
    const orderedEvents: EngineEvent[] = hasBatchShot
      ? [
          ...events.filter((e) => e.type === "SHOT_RESOLVED"),
          ...events.filter((e) => e.type !== "SHOT_RESOLVED"),
        ]
      : events;

    for (const ev of orderedEvents) {
      switch (ev.type) {
        case "PHASE_CHANGED": {
          const prevPhase = this.ctx.getLastTurnPhase();
          const prevActiveId = this.ctx.getLastActivePlayerId();
          const prevActiveName = this.ctx.getLastActivePlayerName();
          const isTurnTimeout =
            prevPhase === "ACTIVE" &&
            !this.ctx.getShotFiredThisActiveTurn() &&
            !hasBatchShot &&
            !hasBatchRoundEnd &&
            !hasBatchWaterOrHazard &&
            ((ev.phase === "ACTIVE" && ev.activePlayerId !== prevActiveId) ||
              ev.phase === "DRAFT_IF_READY");
          if (isTurnTimeout && prevActiveId) {
            const prevCritter = this.ctx
              .getMatchState()
              ?.critters.find((c) => c.id === prevActiveId);
            if (!prevCritter || prevCritter.alive) {
              this.ctx.audio.playSadTrombone();
              this.ctx.announcer.announce("turn_timeout", {
                actor: prevCritter?.name ?? (prevActiveName || "Contender"),
              });
            }
          }
          const curState = this.ctx.getMatchState();
          if (curState) {
            this.ctx.setMatchState({
              ...curState,
              phase: ev.phase,
              activePlayerId: ev.activePlayerId,
              activeCritterId: ev.activePlayerId,
            });
          }
          this.ctx.setLastTurnPhase(ev.phase);
          if (ev.phase === "ACTIVE") {
            const isNewActiveTurn =
              prevPhase !== "ACTIVE" || ev.activePlayerId !== prevActiveId;
            this.ctx.setShotFiredThisActiveTurn(false);
            this.ctx.shotController.clearPendingMeta();
            this.ctx.setLastActivePlayerId(ev.activePlayerId);
            this.ctx.setLastActivePlayerName(
              this.ctx
                .getMatchState()
                ?.critters.find((c) => c.id === ev.activePlayerId)?.name ?? "",
            );
            if (isNewActiveTurn) {
              (this.ctx.audio as unknown as ExtendedDispatcherAudio).playTurnStart?.(
                localId !== null && ev.activePlayerId === localId,
              );
            }
          }
          this.ctx.syncInputGameplayActive();
          break;
        }
        case "OVERDRIVE_GRANTED": {
          const weapon = GADGET_CATALOG[ev.gadgetId].name;
          const localCritter = localId
            ? this.ctx.getMatchState()?.critters.find((c) => c.id === localId)
            : null;
          if (!localCritter || localCritter.alive) {
            this.ctx.setSelectedGadget(ev.gadgetId);
          }
          this.ctx.audio.playOverdriveAlert(ev.round);
          if (ev.gadgetId === "acorn_nuke") {
            this.ctx.audio.playNukeKlaxon();
          }
          this.ctx.onVisualSoundCue?.("Overdrive Alarm");
          this.ctx.hud.showTurnBanner(
            "FINAL MINUTE · OVERDRIVE!",
            `${weapon} ready in Slot [7] — Aim & Launch!`,
            "retreat",
          );
          this.ctx.announcer.announce("overdrive_granted", {
            round: ev.round,
            gadgetId: ev.gadgetId,
            weapon,
          });
          break;
        }
        case "SHOT_RESOLVED": {
          this.ctx.setShotFiredThisActiveTurn(true);
          this.ctx.shotController.beginShot({
            shooterId: ev.shooterId,
            gadgetId: ev.gadgetId,
            simulation: ev.simulation,
            matchState: this.ctx.getMatchState(),
            hasBatchRoundEnd,
          });
          break;
        }
        case "VINE_GRAPPLED": {
          const isPodPull = Boolean(ev.isPodPull);
          const glide = createScaledGrappleAnimState(ev.from, ev.to, isPodPull);
          this.ctx.grappleGlides.set(ev.playerId, glide);
          if (ev.playerId !== localId) {
            this.ctx.audio.playLaunch("vine_grapple");
          } else {
            this.ctx.movement.snapTo(ev.from, isPodPull);
            const finalTarget = isPodPull ? ev.from : ev.to;
            this.ctx.movement.lastSyncedPos.set(
              finalTarget.x,
              finalTarget.y,
              finalTarget.z,
            );
          }
          break;
        }
        case "WATER_RESCUED":
        case "HAZARD_TRIGGERED": {
          // Defer post-shot barrel chains, spark mines, geysers, thorns, and parachute rescues
          // so they trigger at actual projectile impact instead of at t=0 during shell flight!
          if (
            (hasBatchShot || this.ctx.shotController.playback !== null) &&
            this.ctx.shotController.queueDeferredEvent(ev)
          ) {
            break;
          }
          this.executeImmediateImpactEvent(ev);
          break;
        }
        case "EVO_POD_SPAWNED": {
          const kind = ev.pod.kind ?? "evo_dna";
          if (kind === "med_berry") {
            this.ctx.hud.showTurnBanner(
              "MED-BERRY DROPPED!",
              "Grab it for +55 HP!",
              "pod",
            );
          } else if (kind === "super_gadget") {
            this.ctx.hud.showTurnBanner(
              "SUPER CRATE DROPPED!",
              "Rare Ordnance +25 Evo!",
              "pod",
            );
          } else {
            this.ctx.hud.showTurnBanner(
              "EVO POD DROPPED!",
              "Grab it to evolve!",
              "pod",
            );
          }
          break;
        }
        case "EVO_POD_COLLECTED": {
          this.ctx.audio.playMutationChime();
          const collector = this.ctx
            .getMatchState()
            ?.critters.find((c) => c.id === ev.playerId);
          const kind = ev.podKind ?? "evo_dna";
          const bonusName = ev.bonusGadget
            ? GADGET_CATALOG[ev.bonusGadget].name
            : null;
          if (collector) {
            const popupPos: Vec3 = {
              x: collector.position.x,
              y: collector.position.y + 1.65,
              z: collector.position.z,
            };
            if (kind === "med_berry") {
              const healed = Math.round(ev.healedHp ?? 55);
              this.ctx.spawnWorldPopup(
                popupPos,
                healed > 0 ? `+${healed} HP!` : "MAX HP!",
                "heal",
              );
              this.ctx.hud.showToast(
                `${collector.name} grabbed a Med-Berry Crate (+${healed} HP)!`,
                "success",
              );
              this.ctx.hud.pushCombatFeed(
                `${collector.name} +${healed} HP Med-Berry`,
                "evo",
              );
            } else if (kind === "super_gadget") {
              this.ctx.spawnWorldPopup(
                popupPos,
                bonusName ? `+${bonusName.toUpperCase()}!` : "SUPER CRATE!",
                "event",
              );
              this.ctx.hud.showToast(
                `${collector.name} grabbed a Super Crate${bonusName ? ` + ${bonusName}` : ""}!`,
                "success",
              );
              this.ctx.hud.pushCombatFeed(
                `${collector.name} Super Crate${bonusName ? ` (${bonusName})` : ""}`,
                "evo",
              );
            } else {
              this.ctx.spawnWorldPopup(popupPos, "+50 EVO!", "shield");
              this.ctx.hud.showToast(
                `${collector.name} grabbed an Evo Pod${bonusName ? ` + ${bonusName}` : ""}!`,
                "success",
              );
              this.ctx.hud.pushCombatFeed(
                `${collector.name} Evo Pod (+50 Evo)`,
                "evo",
              );
            }
          }
          break;
        }
        case "MUTATION_EQUIPPED": {
          if (shouldPlayEvolutionStinger(ev.playerId, localId)) {
            this.ctx.audio.playStinger("evolution", ev.apex !== null);
          }
          const evolved = this.ctx
            .getMatchState()
            ?.critters.find((c) => c.id === ev.playerId);
          if (evolved) {
            const evoPos = this.ctx.rigSync.getLivePosition(evolved);
            (this.ctx.vfx as unknown as ExtendedDispatcherVfx).spawnEvolutionBurst?.(
              evoPos,
              parseColorHex(evolved.color),
            );
          }
          const evolvedName = evolved?.name ?? "Contender";
          this.ctx.announcer.announce(ev.apex ? "apex_unlocked" : "evo_draft", {
            actor: evolvedName,
          });
          this.ctx.hud.pushCombatFeed(
            ev.apex
              ? `${evolvedName} unlocked APEX Form!`
              : `${evolvedName} drafted an Evolution`,
            "evo",
          );
          break;
        }
        case "COINS_EARNED": {
          if (ev.playerId === localId) {
            this.ctx.audio.playCoinEarned();
            const c = this.ctx
              .getMatchState()
              ?.critters.find((cr) => cr.id === ev.playerId);
            const pos = c
              ? this.ctx.rigSync.getLivePosition(c)
              : {
                  x: this.ctx.movement.pos.x,
                  y: this.ctx.movement.pos.y,
                  z: this.ctx.movement.pos.z,
                };
            this.ctx.spawnWorldPopup(
              { x: pos.x, y: pos.y + 1.9, z: pos.z },
              `+${Math.round(ev.amount)} Coins`,
              "event",
            );
          }
          break;
        }
        case "ABILITY_PURCHASED": {
          if (ev.playerId === localId) {
            this.ctx.audio.playShopBuy();
            this.ctx.audio.playStinger("purchase");
            const name = GADGET_CATALOG[ev.gadgetId].name;
            if (ev.isRefill) {
              this.ctx.hud.showToast(
                `Refilled ${name} (-${ev.cost} Coins)`,
                "success",
              );
            } else if (ev.replacedGadgetId) {
              const oldName = GADGET_CATALOG[ev.replacedGadgetId].name;
              const costText =
                ev.cost > 0
                  ? `Net -${ev.cost} Coins`
                  : ev.cost < 0
                    ? `+${Math.abs(ev.cost)} Coins back`
                    : "Even swap";
              this.ctx.hud.showToast(
                `Swapped ${oldName} → ${name} (${costText})`,
                "success",
              );
            } else {
              this.ctx.hud.showToast(
                `Equipped ${name} (-${ev.cost} Coins)`,
                "success",
              );
            }
          }
          break;
        }
        case "ABILITY_HEALED": {
          this.ctx.audio.playHealChime();
          const healedCritter = this.ctx
            .getMatchState()
            ?.critters.find((c) => c.id === ev.playerId);
          const pos = healedCritter
            ? this.ctx.rigSync.getLivePosition(healedCritter)
            : {
                x: this.ctx.movement.pos.x,
                y: this.ctx.movement.pos.y,
                z: this.ctx.movement.pos.z,
              };
          this.ctx.spawnWorldPopup(
            { x: pos.x, y: pos.y + 1.65, z: pos.z },
            `+${Math.round(ev.amount)} HP!`,
            "heal",
          );
          const who = healedCritter ? healedCritter.name : "Critter";
          this.ctx.hud.showToast(
            `${who} used Mend Brew (+${Math.round(ev.amount)} HP)!`,
            "success",
          );
          break;
        }
        case "FINAL_FLOOD_STARTED": {
          this.ctx.audio.playFloodRumble();
          this.ctx.audio.playStinger("flood_alarm");
          this.ctx.onVisualSoundCue?.("Flood Rising");
          this.ctx.cameraRig.triggerShake(1.1, 1.0);
          this.ctx.hud.setArmoryOpen(false);
          this.ctx.hud.showTurnBanner(
            "FINAL DELUGE!",
            "The ocean is swallowing the island!",
            "retreat",
          );
          this.ctx.announcer.announce("final_flood");
          break;
        }
        case "CRITTER_ENGULFED": {
          if (this.ctx.grappleGlides.has(ev.playerId)) {
            this.ctx.grappleGlides.delete(ev.playerId);
            this.ctx.vfx.setGrappleTether(ev.playerId, null);
          }
          this.ctx.vfx.spawnSplash({
            x: ev.position.x,
            y: ev.waterLevel,
            z: ev.position.z,
          });
          this.ctx.audio.playSplash({ x: ev.position.x, y: ev.waterLevel, z: ev.position.z });
          this.ctx.audio.playStinger("ko");
          this.ctx.spawnWorldPopup(
            { x: ev.position.x, y: ev.waterLevel + 1.4, z: ev.position.z },
            "ENGULFED!",
            "damage",
          );
          const victim = this.ctx
            .getMatchState()
            ?.critters.find((c) => c.id === ev.playerId);
          if (victim) {
            this.ctx.audio.playSpeciesBark?.(victim.species, "ko", ev.position);
          }
          const who = victim ? victim.name : "Critter";
          this.ctx.hud.showToast(
            `${who} was engulfed by the rising ocean!`,
            "error",
          );
          const stateForRound = this.ctx.getMatchState();
          this.ctx.announcer.announce("drown_ko", {
            actor: who,
            target: who,
            ...(stateForRound ? { round: stateForRound.round } : {}),
          });
          break;
        }
        case "WATER_ROSE": {
          this.ctx.audio.playSplash();
          this.ctx.onVisualSoundCue?.("Water Rising");
          this.ctx.hud.showToast("Sudden Death! Ocean tide is rising!", "error");
          break;
        }
        case "WIND_NUDGED": {
          this.ctx.audio.playUiClick();
          this.ctx.hud.showToast(
            "Spectator Drone shifted the island wind!",
            "info",
          );
          break;
        }
        case "ROUND_ENDED": {
          this.ctx.audio.playStinger("round_end");
          this.playVictoryBark(ev.winnerLabel);
          this.ctx.hud.showToast(
            `Round ${ev.round} winner: ${ev.winnerLabel}`,
            "success",
          );
          this.ctx.announcer.announce("round_end", {
            round: ev.round,
            winner: ev.winnerLabel,
          });
          break;
        }
        case "MATCH_ENDED": {
          this.playVictoryBark(ev.winnerLabel);
          const reason = this.ctx.getMatchState()?.matchEndReason;
          if (reason === "ko_limit") {
            this.ctx.hud.showToast(
              `${ev.winnerLabel} reached 3 KOs — Automatic Victory!`,
              "success",
            );
          } else if (reason === "flood_ko") {
            this.ctx.hud.showToast(
              `Island engulfed — ${ev.winnerLabel} wins with the most KOs!`,
              "success",
            );
          }
          this.ctx.announcer.announce("match_end", {
            winner: ev.winnerLabel,
          });
          break;
        }
        case "PRISM_WALL_DEPLOYED": {
          this.ctx.audio.playMutationChime();
          this.ctx.hud.showToast(
            "Prism Wall deployed — blocks incoming fire!",
            "success",
          );
          break;
        }
        case "PRISM_WALL_SHATTERED": {
          if (
            hasBatchPrismIntercept ||
            this.ctx.shotController.playback !== null
          ) {
            break;
          }
          this.ctx.vfx.spawnPrismShatter(ev.position);
          this.ctx.audio.playMutationChime();
          this.ctx.cameraRig.triggerShake(0.35, 0.22);
          this.ctx.spawnWorldPopup(
            { x: ev.position.x, y: ev.position.y + 1.8, z: ev.position.z },
            "SHIELD BLOCKED!",
            "shield",
          );
          this.ctx.hud.showToast("Prism Wall intercepted & shattered!", "info");
          break;
        }
        default:
          break;
      }
    }
  }

  public executeImmediateImpactEvent(ev: DeferredImpactEvent): void {
    const localId = this.ctx.getLocalPlayerId();
    const state = this.ctx.getMatchState();

    if (ev.type === "WATER_RESCUED") {
      if (this.ctx.grappleGlides.has(ev.playerId)) {
        this.ctx.grappleGlides.delete(ev.playerId);
        this.ctx.vfx.setGrappleTether(ev.playerId, null);
      }
      const splashPos: Vec3 = {
        x: ev.position.x,
        y: state?.waterLevel ?? 1.8,
        z: ev.position.z,
      };
      this.ctx.vfx.spawnSplash(splashPos);
      this.ctx.audio.playSplash(splashPos);
      (this.ctx.audio as unknown as ExtendedDispatcherAudio).playSplashBoing(
        splashPos,
      );
      this.ctx.spawnWorldPopup(
        { x: ev.position.x, y: ev.position.y + 1.4, z: ev.position.z },
        `RESCUE! -${Math.round(ev.damage)}`,
        "damage",
        "big",
      );
      const rescued = state?.critters.find((c) => c.id === ev.playerId);
      if (rescued) {
        this.ctx.audio.playSpeciesBark?.(rescued.species, "hit", ev.position);
      }
      const who = rescued ? rescued.name : "Critter";
      this.ctx.announcer.announce("water_rescue", {
        actor: who,
        damage: ev.damage,
      });
      this.ctx.hud.showToast(
        `Parachute Rescue! ${who} pulled back ashore (-${Math.round(ev.damage)} HP)`,
        "info",
      );
      this.ctx.hud.pushCombatFeed(
        `${who} Parachute Rescue (-${Math.round(ev.damage)} HP)`,
        "hazard",
      );
      if (ev.playerId === localId) {
        this.ctx.movement.snapTo(ev.position, true);
      }
      return;
    }

    if (ev.hazardType === "blast_barrel") {
      const barrelActorId =
        this.ctx.shotController.playback?.shooterId ?? state?.activePlayerId;
      const barrelActorName =
        state?.critters.find((c) => c.id === barrelActorId)?.name ??
        "Contender";
      this.ctx.vfx.spawnBarrelExplosion(ev.position, 2.8);
      this.ctx.audio.playExplosion(2.8, ev.position);
      this.ctx.onVisualSoundCue?.("Barrel Explosion", ev.position);
      this.ctx.cameraRig.triggerShake(0.9, 0.38);
      this.ctx.cameraRig.addShake?.(0.35, { x: 0, y: 1, z: 0 });
      this.ctx.cameraRig.triggerFovKick(5.4, 0.28);
      this.ctx.triggerPostImpactPulse?.(0.68);
      this.ctx.onMicroSlowMo?.(0.45, 0.45);
      this.ctx.onImpactRumble?.(0.85, 0.65, 220);
      this.ctx.spawnWorldPopup(
        { x: ev.position.x, y: ev.position.y + 1.5, z: ev.position.z },
        "CHAIN BLAST!",
        "event",
        "big",
      );
      this.ctx.hud.showToast("BOOM! Blast Barrel chain detonation!", "error");
      this.ctx.hud.pushCombatFeed("Blast Barrel Chain Detonation!", "hazard");
      this.ctx.announcer.announce("barrel_chain", {
        actor: barrelActorName,
      });
      for (const affectedId of ev.affectedCritterIds) {
        this.ctx.rigSync.get(affectedId)?.triggerHitFlash(1.25);
        const affected = state?.critters.find((c) => c.id === affectedId);
        if (affected) {
          this.ctx.audio.playSpeciesBark?.(
            affected.species,
            affected.alive ? "hit" : "ko",
            ev.position,
          );
        }
        if (localId && affectedId === localId) {
          this.ctx.hud.triggerDamageVignette(0.92);
        }
      }
    } else if (ev.hazardType === "spark_mine") {
      this.ctx.vfx.spawnBarrelExplosion(ev.position, 2.2);
      this.ctx.audio.playExplosion(2.2, ev.position);
      this.ctx.onVisualSoundCue?.("Spark Mine Blast", ev.position);
      this.ctx.cameraRig.triggerShake(0.7, 0.32);
      this.ctx.cameraRig.triggerFovKick(3.4, 0.22);
      this.ctx.triggerPostImpactPulse?.(0.45);
      this.ctx.onImpactRumble?.(0.65, 0.5, 160);
      this.ctx.spawnWorldPopup(
        { x: ev.position.x, y: ev.position.y + 1.4, z: ev.position.z },
        `ZAP! -${SPARK_MINE_DAMAGE}`,
        "damage",
        "big",
      );
      this.ctx.hud.showToast(
        `ZAP! Spark Mine proximity blast (-${SPARK_MINE_DAMAGE} HP)!`,
        "error",
      );
      this.ctx.hud.pushCombatFeed(
        `Spark Mine Zap (-${SPARK_MINE_DAMAGE} HP)`,
        "hazard",
      );
      for (const affectedId of ev.affectedCritterIds) {
        this.ctx.rigSync.get(affectedId)?.triggerHitFlash(1.1);
        const affected = state?.critters.find((c) => c.id === affectedId);
        if (affected) {
          this.ctx.audio.playSpeciesBark?.(
            affected.species,
            affected.alive ? "hit" : "ko",
            ev.position,
          );
        }
        if (localId && affectedId === localId) {
          this.ctx.hud.triggerDamageVignette(0.85);
        }
      }
    } else if (ev.hazardType === "steam_geyser") {
      this.ctx.vfx.spawnGeyserBurst(ev.position);
      this.ctx.audio.playLaunch("vine_grapple", ev.position);
      this.ctx.spawnWorldPopup(
        { x: ev.position.x, y: ev.position.y + 1.6, z: ev.position.z },
        "GEYSER!",
        "shield",
      );
      if (localId && ev.affectedCritterIds.includes(localId)) {
        this.ctx.movement.launchGeyser(this.ctx.getWorld().mapScale === "grand");
        this.ctx.cameraRig.addShake?.(0.24, { x: 0, y: 1, z: 0 });
      }
      this.ctx.hud.showToast("WHOOSH! Thermal Geyser launch!", "info");
    } else if (ev.hazardType === "thorn_patch") {
      this.ctx.vfx.spawnExplosion(ev.position, 0.85, false);
      this.ctx.audio.playLaunch("quake_club", ev.position);
      this.ctx.spawnWorldPopup(
        { x: ev.position.x, y: ev.position.y + 1.3, z: ev.position.z },
        `THORNS! -${THORN_DAMAGE}`,
        "damage",
      );
      this.ctx.hud.showToast(
        `OUCH! Bramble Thorn snag (-${THORN_DAMAGE} HP)!`,
        "error",
      );
      this.ctx.hud.pushCombatFeed(
        `Bramble Thorns (-${THORN_DAMAGE} HP)`,
        "hazard",
      );
      for (const affectedId of ev.affectedCritterIds) {
        this.ctx.rigSync.get(affectedId)?.triggerHitFlash(0.75);
        const affected = state?.critters.find((c) => c.id === affectedId);
        if (affected) {
          this.ctx.audio.playSpeciesBark?.(
            affected.species,
            affected.alive ? "hit" : "ko",
            ev.position,
          );
        }
        if (localId && affectedId === localId) {
          this.ctx.hud.triggerDamageVignette(0.6);
        }
      }
    }
  }

  private playVictoryBark(winnerLabel: string): void {
    const state = this.ctx.getMatchState();
    if (!state || state.critters.length === 0) {
      return;
    }
    const lowerLabel = winnerLabel.toLowerCase();
    const winner =
      state.critters.find((c) => c.name.toLowerCase() === lowerLabel) ??
      state.critters.find(
        (c) =>
          (lowerLabel.includes("team a") && c.team === "A") ||
          (lowerLabel.includes("team b") && c.team === "B"),
      ) ??
      state.critters.find((c) => c.alive) ??
      state.critters[0];
    if (winner) {
      const winnerPos = this.ctx.rigSync.getLivePosition(winner);
      this.ctx.audio.playSpeciesBark?.(
        winner.species,
        "victory",
        winnerPos,
      );
      const rig = this.ctx.rigSync.get(winner.id) as unknown as
        | ExtendedDispatcherRig
        | undefined;
      rig?.triggerVictoryCelebration?.();
      (this.ctx.vfx as unknown as ExtendedDispatcherVfx).spawnVictoryBurst?.(
        winnerPos,
        parseColorHex(winner.color),
      );
    }
  }
}
