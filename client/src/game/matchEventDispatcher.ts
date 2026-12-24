import {
  GADGET_CATALOG,
  OVERDRIVE_TRIGGER_CYCLE,
  SPARK_MINE_DAMAGE,
  SPECIES_SKILL_CATALOG,
  THORN_DAMAGE,
  type CritterState,
  type EngineEvent,
  type GadgetId,
  type KoScenarioId,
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
  CombatCalloutTone,
  DeferredImpactEvent,
  KoComedyTriggerParams,
  KoComedyTriggerResult,
  ShotPlaybackController,
} from "./shotPlaybackController.js";
import type { BossAnimationName } from "../scene/bossRenderer.js";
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
  spawnRefractionShockwave?: (
    pos: Vec3,
    radius: number,
    colorHex?: number,
  ) => void;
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
  onKoComedy?: (params: KoComedyTriggerParams) => KoComedyTriggerResult | null;
  onCombatCallout?: (
    title: string,
    subtitle: string,
    tone: CombatCalloutTone,
  ) => void;
  onTerrainCarved?: (
    ev: Extract<EngineEvent, { type: "TERRAIN_CARVED" }>,
  ) => void;
  onBridgeCollapsed?: (
    ev: Extract<EngineEvent, { type: "BRIDGE_COLLAPSED" }>,
  ) => void;
  onWatchtowerCollapsed?: (
    ev: Extract<EngineEvent, { type: "WATCHTOWER_COLLAPSED" }>,
  ) => void;
  onBossStrikeResolved?: (
    ev: Extract<EngineEvent, { type: "BOSS_STRIKE_RESOLVED" }>,
  ) => void;
  onBossAction?: (clip: BossAnimationName, holdDurationSec?: number) => void;
  onGauntletStageCleared?: (
    ev: Extract<EngineEvent, { type: "GAUNTLET_STAGE_CLEARED" }>,
  ) => void;
  onOnboardingAction?: (action: "move" | "fire" | "retreat_or_brace") => void;
}

/**
 * Dispatches authoritative MatchEngine event batches to audio, announcer, VFX, HUD,
 * ShotPlaybackController, and LocalMovementController — properly deferring post-shot
 * HAZARD_TRIGGERED and WATER_RESCUED events until projectile impact arrival.
 */
export class MatchEventDispatcher {
  private readonly ctx: MatchEventStateRefs;
  private readonly koComedyTriggeredIds = new Set<string>();
  private lastObservedRound: number | null = null;

  public constructor(ctx: MatchEventStateRefs) {
    this.ctx = ctx;
  }

  public reset(): void {
    this.koComedyTriggeredIds.clear();
    this.lastObservedRound = null;
  }

  private syncKoComedyDedupWithState(state: MatchState | null): void {
    if (!state) {
      return;
    }
    if (
      this.lastObservedRound !== null &&
      state.round !== this.lastObservedRound
    ) {
      this.koComedyTriggeredIds.clear();
    }
    this.lastObservedRound = state.round;
    if (this.koComedyTriggeredIds.size === 0) {
      return;
    }
    for (const c of state.critters) {
      if (c.alive) {
        this.koComedyTriggeredIds.delete(c.id);
      }
    }
  }

  public dispatchBatch(events: EngineEvent[]): void {
    this.syncKoComedyDedupWithState(this.ctx.getMatchState());
    const localId = this.ctx.getLocalPlayerId();
    const isSimulatedShotEvent = (e: EngineEvent): boolean =>
      e.type === "SHOT_RESOLVED" ||
      (e.type === "SPECIES_SKILL_USED" && e.simulation !== undefined);
    const hasBatchShot = events.some(isSimulatedShotEvent);
    const hasBatchRoundEnd = events.some(
      (e) => e.type === "ROUND_ENDED" || e.type === "MATCH_ENDED",
    );
    const hasBatchWaterOrHazard = events.some(
      (e) =>
        e.type === "WATER_RESCUED" ||
        e.type === "WATER_ROSE" ||
        e.type === "HAZARD_TRIGGERED",
    );

    // Ensure SHOT_RESOLVED / simulated SPECIES_SKILL_USED in the batch initializes ShotPlayback
    // BEFORE any HAZARD_TRIGGERED / WATER_RESCUED from the same batch so they defer cleanly to impact.
    const orderedEvents: EngineEvent[] = hasBatchShot
      ? [
          ...events.filter(isSimulatedShotEvent),
          ...events.filter((e) => !isSimulatedShotEvent(e)),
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
            `CYCLE ${OVERDRIVE_TRIGGER_CYCLE} · OVERDRIVE!`,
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
          for (const h of ev.simulation.hits) {
            if (h.knockedOut) {
              this.koComedyTriggeredIds.add(h.critterId);
            }
          }
          this.ctx.shotController.beginShot({
            shooterId: ev.shooterId,
            gadgetId: ev.gadgetId,
            simulation: ev.simulation,
            matchState: this.ctx.getMatchState(),
            hasBatchRoundEnd,
          });
          break;
        }
        case "SPECIES_SKILL_USED": {
          const skillDef = SPECIES_SKILL_CATALOG[ev.skillId];
          const state = this.ctx.getMatchState();
          const caster = state?.critters.find((c) => c.id === ev.playerId);
          const casterName = caster?.name ?? "Contender";
          if (skillDef.turnEnding) {
            this.ctx.setShotFiredThisActiveTurn(true);
          }
          this.ctx.spawnWorldPopup(
            { x: ev.origin.x, y: ev.origin.y + 1.4, z: ev.origin.z },
            `${skillDef.name.toUpperCase()}!`,
            "event",
            "big",
          );
          this.ctx.hud.pushCombatFeed(
            `${casterName} used ${skillDef.name}!`,
            "evo",
          );
          if (ev.simulation) {
            for (const h of ev.simulation.hits) {
              if (h.knockedOut) {
                this.koComedyTriggeredIds.add(h.critterId);
              }
            }
            this.ctx.shotController.beginShot({
              shooterId: ev.playerId,
              gadgetId: "gale_mortar",
              skillId: ev.skillId,
              ...(skillDef.turnEnding && ev.destination
                ? { casterDestination: ev.destination }
                : {}),
              simulation: ev.simulation,
              matchState: state,
              hasBatchRoundEnd,
            });
          } else {
            this.ctx.audio.playSpeciesSkill?.(ev.skillId, ev.origin);
            this.ctx.vfx.spawnExplosion(ev.origin, 1.2, false);
          }
          if (
            !skillDef.turnEnding &&
            ev.destination &&
            ev.playerId === localId
          ) {
            this.ctx.movement.snapTo(ev.destination, true);
            this.ctx.movement.lastSyncedPos.set(
              ev.destination.x,
              ev.destination.y,
              ev.destination.z,
            );
          }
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
          if (kind === "coin_cache") {
            this.ctx.hud.showTurnBanner(
              "COIN CACHE DROPPED!",
              "Grab it for +45 Siege Coins!",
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
            if (kind === "coin_cache") {
              this.ctx.spawnWorldPopup(popupPos, "+45 COINS!", "event");
              this.ctx.hud.showToast(
                `${collector.name} grabbed a Coin Cache (+45 Siege Coins)!`,
                "success",
              );
              this.ctx.hud.pushCombatFeed(
                `${collector.name} +45 Coins Cache`,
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
          const vfxHeal = this.ctx.vfx as unknown as Partial<{
            spawnMendBrewBurst: (p: Vec3) => void;
          }>;
          vfxHeal.spawnMendBrewBurst?.(pos);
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
          const koPos: Vec3 = {
            x: ev.position.x,
            y: ev.waterLevel,
            z: ev.position.z,
          };
          this.ctx.vfx.spawnSplash(koPos);
          this.ctx.audio.playSplash(koPos);
          const isFinalFlood =
            this.ctx.getMatchState()?.phase === "FINAL_FLOOD";
          this.ctx.spawnWorldPopup(
            { x: ev.position.x, y: ev.waterLevel + 1.4, z: ev.position.z },
            isFinalFlood ? "ENGULFED!" : "SPLASH KO!",
            "damage",
          );
          const victim = this.ctx
            .getMatchState()
            ?.critters.find((c) => c.id === ev.playerId);
          if (victim) {
            this.ctx.audio.playSpeciesBark?.(victim.species, "ko", ev.position);
          }
          const who = victim ? victim.name : "Critter";
          if (!this.koComedyTriggeredIds.has(ev.playerId)) {
            this.koComedyTriggeredIds.add(ev.playerId);
            this.ctx.audio.playStinger("ko");
            const comedy =
              this.ctx.onKoComedy?.({
                critterId: ev.playerId,
                name: who,
                position: koPos,
                isWaterKo: true,
                scenario: "rubber_ducky_float",
              }) ?? null;
            const resolvedScenario: KoScenarioId =
              comedy?.scenario ?? "rubber_ducky_float";
            this.ctx.audio.playKoComedySfx?.(resolvedScenario, koPos);
            if (comedy) {
              this.ctx.onCombatCallout?.(
                comedy.title,
                `${who} · ${comedy.subtitle}`,
                "ko",
              );
            }
            const stateForRound = this.ctx.getMatchState();
            this.ctx.announcer.announce("drown_ko", {
              actor: who,
              target: who,
              koScenario: resolvedScenario,
              ...(stateForRound ? { round: stateForRound.round } : {}),
            });
          }
          this.ctx.hud.showToast(
            isFinalFlood
              ? `${who} was engulfed by the rising ocean!`
              : `${who} splashed into the ocean! (Ring-Out KO)`,
            "error",
          );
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
        case "TERRAIN_CARVED": {
          this.ctx.onTerrainCarved?.(ev);
          break;
        }
        case "CRITTER_BRACED": {
          const state = this.ctx.getMatchState();
          const critter = state?.critters.find((c) => c.id === ev.playerId);
          const pos = ev.position ?? critter?.position;
          this.ctx.audio.playRetreatBraceLock?.(pos);
          if (pos) {
            this.ctx.spawnWorldPopup(
              { x: pos.x, y: pos.y + 1.55, z: pos.z },
              "BRACED!",
              "shield",
              "big",
            );
          }
          const actorName = critter?.name ?? "Critter";
          this.ctx.hud.pushCombatFeed(
            `${actorName} braced (-40% KB / -20% splash)`,
            "evo",
          );
          if (localId !== null && ev.playerId === localId) {
            this.ctx.onOnboardingAction?.("retreat_or_brace");
          }
          break;
        }
        case "BRIDGE_COLLAPSED": {
          this.ctx.audio.playBridgeCreakAndSnap?.(ev.position);
          this.ctx.shotController.triggerHitStop?.(65);
          (
            this.ctx.vfx as unknown as ExtendedDispatcherVfx
          ).spawnRefractionShockwave?.(ev.position, 3.6, 0xe8b464);
          this.ctx.cameraRig.triggerShake(0.65, 0.32);
          this.ctx.onVisualSoundCue?.("Bridge Collapsed", ev.position);
          this.ctx.spawnWorldPopup(
            { x: ev.position.x, y: ev.position.y + 1.6, z: ev.position.z },
            "BRIDGE DROP!",
            "event",
            "big",
          );
          this.ctx.onBridgeCollapsed?.(ev);
          this.ctx.hud.pushCombatFeed("ROPE BRIDGE COLLAPSED!", "hazard");
          this.ctx.hud.showToast("ROPE BRIDGE COLLAPSED!", "error");
          break;
        }
        case "WATCHTOWER_COLLAPSED": {
          this.ctx.audio.playBridgeCreakAndSnap?.(ev.position);
          this.ctx.shotController.triggerHitStop?.(70);
          (
            this.ctx.vfx as unknown as ExtendedDispatcherVfx
          ).spawnRefractionShockwave?.(ev.position, 4.2, 0xf59e0b);
          this.ctx.cameraRig.triggerShake(0.75, 0.35);
          this.ctx.onVisualSoundCue?.("Watchtower Collapsed", ev.position);
          this.ctx.spawnWorldPopup(
            { x: ev.position.x, y: ev.position.y + 1.8, z: ev.position.z },
            "TOWER DROP!",
            "event",
            "big",
          );
          this.ctx.onWatchtowerCollapsed?.(ev);
          this.ctx.hud.pushCombatFeed("FORTRESS WATCHTOWER COLLAPSED!", "hazard");
          this.ctx.hud.showToast("WATCHTOWER COLLAPSED!", "error");
          break;
        }
        case "BOSS_STRIKE_RESOLVED": {
          const hasSlam = ev.strikes.some((s) => s.kind === "seismic_slam");
          this.ctx.onBossAction?.(hasSlam ? "Slam" : "Barrage", 0.9);
          for (const strike of ev.strikes) {
            this.ctx.vfx.spawnExplosion(strike.origin, 0.75, false);
            this.ctx.audio.playLaunch("gale_mortar", strike.origin);
            const rad = strike.carveOp?.radius ?? strike.radius ?? 3.0;
            this.ctx.vfx.spawnExplosion(strike.target, rad, false);
            this.ctx.audio.playExplosion(rad, strike.target);
            (
              this.ctx.vfx as unknown as ExtendedDispatcherVfx
            ).spawnRefractionShockwave?.(strike.target, rad * 1.15, 0xff5a2a);
            const curState = this.ctx.getMatchState();
            for (const cid of strike.hitCritterIds) {
              this.ctx.rigSync.get(cid)?.triggerHitFlash(1.1);
              const victim = curState?.critters.find((c) => c.id === cid);
              const popPos = victim?.position ?? strike.target;
              this.ctx.spawnWorldPopup(
                { x: popPos.x, y: popPos.y + 1.6, z: popPos.z },
                `-${Math.round(strike.damage)}`,
                "damage",
                strike.damage >= 45 ? "big" : "normal",
              );
              if (localId && cid === localId) {
                this.ctx.hud.triggerDamageVignette?.(
                  Math.min(1, 0.55 + strike.damage / 90),
                );
              }
            }
          }
          if (ev.strikes.length > 0) {
            this.ctx.cameraRig.triggerShake(0.85, 0.42);
            this.ctx.shotController.triggerHitStop?.(60);
            this.ctx.onImpactRumble?.(0.78, 0.58, 220);
          }
          this.ctx.onBossStrikeResolved?.(ev);
          break;
        }
        case "BOSS_TELEGRAPH_UPDATED": {
          const bossPos =
            ev.telegraphs[0]?.position ??
            this.ctx.getMatchState()?.boss?.position;
          this.ctx.audio.playBossTelegraphWarning?.(bossPos, ev.phase);
          this.ctx.onBossAction?.("Barrage");
          const count = ev.telegraphs.length;
          this.ctx.hud.showTurnBanner(
            "INCOMING BARRAGE!",
            `${count} strike zone${count === 1 ? "" : "s"} locked — Move clear!`,
            "retreat",
          );
          this.ctx.hud.showToast(
            `Ironback locked ${count} strike zone${count === 1 ? "" : "s"}!`,
            "error",
          );
          this.ctx.onVisualSoundCue?.("Boss Telegraph", bossPos);
          break;
        }
        case "BOSS_PHASE_CHANGED": {
          const bossPos = this.ctx.getMatchState()?.boss?.position;
          this.ctx.audio.playBossPhaseRoar?.(ev.phase, bossPos);
          this.ctx.shotController.triggerHitStop?.(80);
          if (bossPos) {
            (
              this.ctx.vfx as unknown as ExtendedDispatcherVfx
            ).spawnRefractionShockwave?.(
              bossPos,
              5.2,
              ev.phase === 3 ? 0xff2a3c : 0xff7b29,
            );
          }
          this.ctx.cameraRig.triggerShake(0.95, 0.45);
          this.ctx.triggerPostImpactPulse?.(0.75);
          this.ctx.onBossAction?.("Slam");
          this.ctx.onCombatCallout?.(
            `PHASE ${ev.phase}!`,
            ev.phase === 3 ? "CITADEL OVERDRIVE!" : "IRONBACK ENRAGED!",
            "combo",
          );
          this.ctx.hud.pushCombatFeed(
            `Ironback Dreadnought entered Phase ${ev.phase}!`,
            "hazard",
          );
          this.ctx.onVisualSoundCue?.(`Boss Phase ${ev.phase}`, bossPos);
          break;
        }
        case "BOSS_TURRET_BROKEN": {
          const bossPos = this.ctx.getMatchState()?.boss?.position;
          this.ctx.audio.playBossTurretBreak?.(bossPos);
          this.ctx.shotController.triggerHitStop?.(85);
          if (bossPos) {
            (
              this.ctx.vfx as unknown as ExtendedDispatcherVfx
            ).spawnRefractionShockwave?.(bossPos, 4.4, 0xffd84a);
            this.ctx.spawnWorldPopup(
              { x: bossPos.x, y: bossPos.y + 2.6, z: bossPos.z },
              "TURRET SHATTERED!",
              "event",
              "crit",
            );
          }
          this.ctx.onBossAction?.("Stagger");
          const sideLabel = ev.turret === "left" ? "Left" : "Right";
          this.ctx.hud.pushCombatFeed(
            `${sideLabel} Boss Turret shattered (+${Math.round(ev.bonusDamage)} DMG)!`,
            "ko",
          );
          if (ev.bothBroken) {
            this.ctx.onCombatCallout?.(
              "CARAPACE EXPOSED!",
              "Both turrets shattered · 1.35x DMG!",
              "trickshot",
            );
            this.ctx.hud.showToast(
              "Both turrets shattered! Carapace EXPOSED (1.35x DMG)!",
              "success",
            );
          } else {
            this.ctx.hud.showToast("TURRET SHATTERED!", "success");
          }
          break;
        }
        case "BOSS_DEFEATED": {
          this.ctx.audio.playBossPhaseRoar?.(3, ev.position);
          this.ctx.audio.playStinger("round_end", true);
          this.ctx.shotController.triggerHitStop?.(90);
          (
            this.ctx.vfx as unknown as ExtendedDispatcherVfx
          ).spawnVictoryBurst?.(ev.position, 0xfacc15);
          (
            this.ctx.vfx as unknown as ExtendedDispatcherVfx
          ).spawnRefractionShockwave?.(ev.position, 6.4, 0xfacc15);
          this.ctx.spawnWorldPopup(
            { x: ev.position.x, y: ev.position.y + 2.8, z: ev.position.z },
            "IRONBACK DEFEATED!",
            "event",
            "ko",
          );
          this.ctx.onCombatCallout?.(
            "IRONBACK DEFEATED!",
            "Archipelago Gauntlet Cleared!",
            "ko",
          );
          this.ctx.hud.pushCombatFeed(
            "IRONBACK DREADNOUGHT DEFEATED!",
            "ko",
          );
          this.ctx.hud.showToast(
            "VICTORY! Ironback Dreadnought defeated!",
            "success",
          );
          break;
        }
        case "GAUNTLET_STAGE_CLEARED": {
          this.ctx.audio.playStinger("round_end");
          this.ctx.onGauntletStageCleared?.(ev);
          this.ctx.hud.pushCombatFeed(
            ev.runComplete
              ? "Archipelago Gauntlet Completed!"
              : `Stage ${ev.stageIndex}/${ev.maxStages} Cleared — Next Island Ready!`,
            "evo",
          );
          this.ctx.hud.showToast(
            ev.runComplete
              ? "Archipelago Gauntlet Conquered!"
              : `Stage ${ev.stageIndex}/${ev.maxStages} (${ev.stageTitle}) Cleared!`,
            "success",
          );
          break;
        }
        case "ROUND_ENDED": {
          this.koComedyTriggeredIds.clear();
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
          this.koComedyTriggeredIds.clear();
          this.playVictoryBark(ev.winnerLabel);
          const reason = this.ctx.getMatchState()?.matchEndReason;
          if (reason === "flood_ko") {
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
        default:
          break;
      }
    }
  }

  public executeImmediateImpactEvent(ev: DeferredImpactEvent): void {
    const localId = this.ctx.getLocalPlayerId();
    const state = this.ctx.getMatchState();
    this.syncKoComedyDedupWithState(state);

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
          if (!affected.alive) {
            this.handleHazardFatalKo(affected, "Blast Barrel", state);
          }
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
          if (!affected.alive) {
            this.handleHazardFatalKo(affected, "Spark Mine", state);
          }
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
        const w = this.ctx.getWorld();
        this.ctx.movement.launchGeyser(w.mapScale === "grand", w.theme);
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
          if (!affected.alive) {
            this.handleHazardFatalKo(affected, "Bramble Thorns", state);
          }
        }
        if (localId && affectedId === localId) {
          this.ctx.hud.triggerDamageVignette(0.6);
        }
      }
    }
  }

  private handleHazardFatalKo(
    affected: CritterState,
    hazardLabel: string,
    state: MatchState | null,
  ): void {
    const alreadyKoByShot =
      this.ctx.shotController.playback?.hits?.some(
        (h) => h.critterId === affected.id && h.knockedOut,
      ) ?? false;
    if (alreadyKoByShot || this.koComedyTriggeredIds.has(affected.id)) {
      return;
    }
    this.koComedyTriggeredIds.add(affected.id);

    const waterLevel = state?.waterLevel ?? 1.8;
    const isWaterKo = affected.position.y <= waterLevel + 0.2;
    const comedy =
      this.ctx.onKoComedy?.({
        critterId: affected.id,
        name: affected.name,
        position: affected.position,
        isWaterKo,
      }) ?? null;
    const scenario: KoScenarioId =
      comedy?.scenario ?? (isWaterKo ? "rubber_ducky_float" : "anvil_pancake");

    this.ctx.audio.playKoComedySfx?.(scenario, affected.position);
    this.ctx.audio.playStinger("ko");
    (this.ctx.vfx as unknown as ExtendedDispatcherVfx).spawnKoBurst?.(
      affected.position,
      parseColorHex(affected.color),
    );
    this.ctx.spawnWorldPopup(
      {
        x: affected.position.x,
        y: affected.position.y + 1.5,
        z: affected.position.z,
      },
      "KO!",
      "damage",
      "ko",
    );
    this.ctx.hud.pushCombatFeed(
      `${affected.name} KO'd by ${hazardLabel}`,
      "ko",
    );
    if (comedy) {
      this.ctx.onCombatCallout?.(
        comedy.title,
        `${affected.name} · ${comedy.subtitle}`,
        "ko",
      );
    }
    this.ctx.announcer.announce(isWaterKo ? "drown_ko" : "ko", {
      actor: hazardLabel,
      target: affected.name,
      weapon: hazardLabel,
      koScenario: scenario,
      ...(state ? { round: state.round } : {}),
    });
    if (this.ctx.shotController.playback) {
      this.ctx.shotController.playback.holdAfterSec = Math.max(
        this.ctx.shotController.playback.holdAfterSec,
        Math.max(1.9, comedy?.durationSec ?? 1.9),
      );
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
