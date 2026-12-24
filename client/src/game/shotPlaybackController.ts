import {
  GADGET_CATALOG,
  GALE_SCATTER_REACH,
  SPECIES_SKILL_CATALOG,
  isEnemyCritter,
  normalizeVec3OrFallback,
  type BossHitSummary,
  type CarveOp,
  type EngineEvent,
  type GadgetId,
  type ImpactEvent,
  type KoScenarioId,
  type MatchState,
  type SdfWorld,
  type ShotSimulationResult,
  type SpeciesSkillId,
  type Vec3,
} from "@critter/shared";
import { computeAimDirection } from "./combatActionController.js";
import { isFinalKoShot, type ChipcamController } from "./replaySystem.js";
import {
  buildScatterPlaybackState,
  computeScatterBombletPoses,
  type ScatterPlaybackState,
} from "./scatterPlayback.js";
import {
  capturePreImpactCritters,
  releaseShotVisualFreeze,
  shouldCompleteShotPlayback,
  type PreImpactCritterSnapshot,
} from "./shotVisualFreeze.js";
import { computeShotBracketHint } from "./trajectoryPreview.js";
import type { SynthAudio } from "../audio/synthAudio.js";
import type { SarcasticAnnouncer } from "../audio/announcer.js";
import type { CameraRig } from "./cameraRig.js";
import type { CritterRigSync } from "../scene/critterRigSync.js";
import type { VfxSystem } from "../scene/vfx.js";
import type { HudController } from "../ui/hud.js";

export interface ScheduledImpact extends ImpactEvent {
  triggered: boolean;
}

export interface ShotHitPopup {
  critterId: string;
  damage: number;
  directHit?: boolean;
  perfectLaunch?: boolean;
  knockbackPath?: Vec3[];
  knockbackFlightSec?: number;
  bounced?: boolean;
  newPosition: Vec3;
  drowned?: boolean;
  knockedOut?: boolean;
  koScenario?: KoScenarioId;
  koComedyDeferred?: boolean;
}

export interface KoComedyTriggerParams {
  critterId: string;
  name: string;
  position: Vec3;
  isWaterKo: boolean;
  scenario?: KoScenarioId;
}

export interface KoComedyTriggerResult {
  scenario: KoScenarioId;
  title: string;
  subtitle: string;
  durationSec: number;
}

export type DeferredImpactEvent = Extract<
  EngineEvent,
  { type: "HAZARD_TRIGGERED" | "WATER_RESCUED" }
>;

export interface BoreCapsuleState {
  center: Vec3;
  end: Vec3;
  radius: number;
  startSec: number;
  slicedCount: number;
  lastGrindSec: number;
}

export type PopupTier = "normal" | "big" | "crit" | "ko";
export type CombatCalloutTone = "crit" | "ko" | "combo" | "trickshot";

interface ExtendedAudioHooks {
  startProjectileFlight?: (gadgetId: string, origin?: Vec3) => void;
  updateProjectileFlight?: (pos: Vec3, vel: Vec3) => void;
  stopProjectileFlight?: () => void;
}

interface ExtendedVfxHooks {
  spawnMuzzleFlash?: (
    origin: Vec3,
    dir: Vec3,
    color?: number,
    isOverdrive?: boolean,
  ) => void;
  spawnHitImpactBurst?: (
    pos: Vec3,
    intensity?: number,
    directHit?: boolean,
  ) => void;
  spawnKoBurst?: (pos: Vec3, color?: number) => void;
  spawnFootstepDust?: (pos: Vec3, intensity?: number) => void;
}

interface ExtendedSimulationTelemetry {
  trickshotTags?: readonly string[];
  shotDistanceM?: number;
}

function parseColorHex(hex?: string): number | undefined {
  if (!hex || typeof hex !== "string") return undefined;
  const cleaned = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return undefined;
  return Number.parseInt(cleaned, 16);
}

export interface ShotPlayback {
  shooterId: string;
  gadgetId: GadgetId;
  skillId?: SpeciesSkillId;
  casterDestination?: Vec3;
  path: Vec3[];
  aimDir: Vec3;
  durationSec: number;
  elapsedSec: number;
  holdAfterSec: number;
  impacts: ScheduledImpact[];
  drownedPositions: Vec3[];
  splashesDone: boolean;
  hits?: ShotHitPopup[];
  bossHit?: BossHitSummary;
  bossHitEmitted?: boolean;
  hitsPopupsDone?: boolean;
  outcomeAnnounced?: boolean;
  barrelTriggered?: boolean;
  superPopupShown?: boolean;
  hitStopSec?: number;
  flightAudioActive?: boolean;
  lastFlightPos?: Vec3;
  trickshotTags?: readonly string[];
  shotDistanceM?: number;
  seekerTargetPos?: Vec3 | null;
  boreCapsule?: BoreCapsuleState | null;
  scatterState?: ScatterPlaybackState;
  isFinalKo?: boolean;
  chipcamTriggered?: boolean;
  preImpactCritters: ReadonlyMap<string, PreImpactCritterSnapshot>;
  impactReleased: boolean;
  deferredEvents: DeferredImpactEvent[];
  deferredEventsFlushed: boolean;
}

export interface PendingLocalShotMeta {
  gadgetId: GadgetId;
  origin: Vec3;
  power: number;
  perfectLaunch: boolean;
}

export interface LastLocalShotRecord {
  power: number;
  perfectLaunch: boolean;
  impactPos: Vec3;
  bracketHint: string | null;
}

export interface ShotPlaybackServices {
  getWorld: () => SdfWorld;
  getLocalPlayerId: () => string | null;
  getAimPower: () => number;
  getDronePing: () => Vec3 | null;
  getGadgetColor: (id: GadgetId, shooterId?: string) => number;
  vfx: VfxSystem;
  audio: SynthAudio;
  announcer: SarcasticAnnouncer;
  cameraRig: CameraRig;
  hud: HudController;
  chipcam: ChipcamController;
  rigSync: CritterRigSync;
  spawnWorldPopup: (
    worldPos: Vec3,
    text: string,
    tone: "damage" | "heal" | "shield" | "event",
    tier?: PopupTier,
  ) => void;
  flushPendingCarves: (state: MatchState, skipBoreCapsule?: BoreCapsuleState | null) => void;
  applyBoreSlices: (
    sliceOps: CarveOp[],
    waterLevel: number,
  ) => void;
  flushDirtyShoreline: (waterLevel: number) => void;
  syncLocalPosAfterHit: (pos: Vec3) => void;
  dispatchDeferredEvent: (ev: DeferredImpactEvent) => void;
  triggerPostImpactPulse?: (intensity: number) => void;
  onVisualSoundCue?: (label: string, worldPos?: Vec3) => void;
  onCombatCallout?: (
    title: string,
    subtitle: string,
    tone: CombatCalloutTone,
  ) => void;
  onKoComedy?: (params: KoComedyTriggerParams) => KoComedyTriggerResult | null;
  onImpactRumble?: (strong: number, weak: number, durationMs: number) => void;
  onBossHitFlash?: (hit: BossHitSummary) => void;
  onLocalKnockbackArc?: (path: Vec3[], flightSec: number) => void;
}

/**
 * Self-contained projectile flight, multi-impact release, Burrow Bore progressive slicing,
 * Scatter Bomb fan-out, global hitstop, multi-tier slow-mo, deferred hazard/water-rescue
 * synchronization, and Final-KO Chipcam controller.
 * Promotes all impact handlers to class methods so zero closures are allocated per 60 Hz frame.
 */
export class ShotPlaybackController {
  public playback: ShotPlayback | null = null;
  public pendingLocalShotMeta: PendingLocalShotMeta | null = null;
  public lastLocalShotRecord: LastLocalShotRecord | null = null;

  private readonly svc: ShotPlaybackServices;
  private standaloneHitStopSec = 0;

  public constructor(services: ShotPlaybackServices) {
    this.svc = services;
  }

  /**
   * Trigger a deterministic 45–90 ms hit-stop freeze-frame (for direct hits, sweet-spot
   * launches, bridge collapses, boss turret breaks, and KOs). Clamps positive durations to [45, 90] ms.
   */
  public triggerHitStop(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs <= 0) {
      return;
    }
    const clampedSec = Math.max(45, Math.min(90, durationMs)) / 1000;
    this.standaloneHitStopSec = Math.max(this.standaloneHitStopSec, clampedSec);
    if (this.playback) {
      this.playback.hitStopSec = Math.max(
        this.playback.hitStopSec ?? 0,
        clampedSec,
      );
    }
  }

  /** Return remaining hit-stop freeze duration in milliseconds (0 when inactive). */
  public getHitStopRemainingMs(): number {
    const sec = Math.max(
      this.standaloneHitStopSec,
      this.playback?.hitStopSec ?? 0,
    );
    return Math.round(sec * 1000);
  }

  /** Advance standalone hit-stop timer when no projectile flight is active; returns true while frozen. */
  public tickHitStop(rawDtSec: number): boolean {
    if (Number.isFinite(rawDtSec) && rawDtSec > 0 && this.standaloneHitStopSec > 0) {
      this.standaloneHitStopSec = Math.max(0, this.standaloneHitStopSec - rawDtSec);
    }
    return this.isHitStopActive();
  }

  /** Return true while a crisp impact freeze-frame (hitstop) is holding combat simulation. */
  public isHitStopActive(): boolean {
    return (
      this.standaloneHitStopSec > 0 || (this.playback?.hitStopSec ?? 0) > 0
    );
  }

  /** Return 0 during active hitstop freeze-frames and 1.0 otherwise (for gating VFX/rig simulation). */
  public getHitStopScale(): number {
    return this.isHitStopActive() ? 0 : 1.0;
  }

  public clear(): void {
    if (this.playback?.flightAudioActive) {
      this.stopFlightAudio(this.playback);
    }
    this.playback = null;
    this.standaloneHitStopSec = 0;
    this.pendingLocalShotMeta = null;
    this.lastLocalShotRecord = null;
  }

  public clearPendingMeta(): void {
    this.pendingLocalShotMeta = null;
  }

  private stopFlightAudio(pb: ShotPlayback): void {
    if (!pb.flightAudioActive) {
      return;
    }
    pb.flightAudioActive = false;
    (this.svc.audio as unknown as ExtendedAudioHooks).stopProjectileFlight?.();
  }

  private addDirectionalShake(
    intensity: number,
    dir?: Vec3,
    fallbackDurationSec = 0.22,
  ): void {
    if (typeof this.svc.cameraRig.addShake === "function") {
      this.svc.cameraRig.addShake(intensity, dir);
    } else {
      this.svc.cameraRig.triggerShake(intensity, fallbackDurationSec);
    }
  }

  public queueDeferredEvent(ev: DeferredImpactEvent): boolean {
    if (!this.playback || this.playback.deferredEventsFlushed) {
      return false;
    }
    if (ev.type === "HAZARD_TRIGGERED" && ev.hazardType === "blast_barrel") {
      this.playback.barrelTriggered = true;
    }
    this.playback.deferredEvents.push(ev);
    return true;
  }

  public beginShot(params: {
    shooterId: string;
    gadgetId: GadgetId;
    skillId?: SpeciesSkillId;
    casterDestination?: Vec3;
    simulation: ShotSimulationResult;
    matchState: MatchState | null;
    hasBatchRoundEnd: boolean;
  }): void {
    const {
      shooterId,
      gadgetId,
      skillId,
      casterDestination,
      simulation: sim,
      matchState,
      hasBatchRoundEnd,
    } = params;
    const world = this.svc.getWorld();
    const localId = this.svc.getLocalPlayerId();
    const isOverdrive = !skillId && Boolean(GADGET_CATALOG[gadgetId].isOverdrive);
    const isTurnEnding = skillId
      ? SPECIES_SKILL_CATALOG[skillId].turnEnding
      : GADGET_CATALOG[gadgetId].turnEnding;

    const drownedPositions = sim.hits
      .filter((h) => h.drowned && !(h.knockbackPath && h.knockbackPath.length >= 2))
      .map((h) => ({ ...h.newPosition }));
    const path: Vec3[] =
      sim.path.length > 0
        ? sim.path
        : [{ x: world.centerX, y: 10, z: world.centerZ }];
    const origin = path[0] ?? {
      x: world.centerX,
      y: 10,
      z: world.centerZ,
    };

    const launchShooter = matchState?.critters.find((c) => c.id === shooterId);
    if (skillId && typeof this.svc.audio.playSpeciesSkill === "function") {
      this.svc.audio.playSpeciesSkill(skillId, origin);
    } else {
      this.svc.audio.playLaunch(gadgetId, origin);
    }
    if (launchShooter) {
      this.svc.audio.playSpeciesBark?.(launchShooter.species, "fire", origin);
    }
    this.svc.rigSync
      .get(shooterId)
      ?.triggerFireRecoil(isOverdrive ? 1.45 : skillId ? 1.2 : 1.0);

    const isSweetSpotLaunch =
      localId !== null &&
      shooterId === localId &&
      this.pendingLocalShotMeta?.perfectLaunch === true;

    if (
      localId !== null &&
      shooterId === localId &&
      isTurnEnding &&
      !skillId &&
      gadgetId !== "quake_club"
    ) {
      // For spore_burst (Scatter Bomb), anchor the Crater Flag & bracketing hint on the
      // canister split/landing point rather than arbitrary sub-bomblet #0.
      const impactPos =
        gadgetId === "spore_burst"
          ? (sim.path[sim.path.length - 1] ?? sim.impacts[0]?.position ?? null)
          : (sim.impacts[0]?.position ?? sim.path[sim.path.length - 1] ?? null);
      if (impactPos) {
        const localCritter = matchState?.critters.find((c) => c.id === localId);
        const enemyPositions: Vec3[] = [];
        if (matchState && localCritter) {
          for (const c of matchState.critters) {
            if (!c.alive || !isEnemyCritter(localCritter, c, matchState.mode)) {
              continue;
            }
            enemyPositions.push(c.position);
          }
        }
        const hitDirect = sim.hits.some(
          (h) => h.critterId !== localId && h.directHit === true,
        );
        const shotOrigin = this.pendingLocalShotMeta?.origin ?? origin;
        const bracketHint = computeShotBracketHint(
          shotOrigin,
          impactPos,
          enemyPositions,
          hitDirect,
        );
        this.lastLocalShotRecord = {
          power: this.pendingLocalShotMeta?.power ?? this.svc.getAimPower(),
          perfectLaunch: this.pendingLocalShotMeta?.perfectLaunch ?? false,
          impactPos: {
            x: impactPos.x,
            y: impactPos.y,
            z: impactPos.z,
          },
          bracketHint,
        };
      }
      this.pendingLocalShotMeta = null;
    }

    const nextPt = path[1];
    const shooter = matchState?.critters.find((c) => c.id === shooterId);
    if (isOverdrive) {
      if (gadgetId === "acorn_nuke") {
        this.svc.audio.playNukeKlaxon();
      }
      this.svc.announcer.announce("super_weapon_fired", {
        actor: shooter?.name ?? "Contender",
        gadgetId,
        weapon: GADGET_CATALOG[gadgetId].name,
      });
    }
    const fallbackDir = shooter
      ? computeAimDirection(shooter.yaw, shooter.pitch)
      : { x: 0, y: 0, z: 1 };
    const aimDir = nextPt
      ? normalizeVec3OrFallback(
          {
            x: nextPt.x - origin.x,
            y: nextPt.y - origin.y,
            z: nextPt.z - origin.z,
          },
          fallbackDir,
        )
      : fallbackDir;
    const durationSec = Math.max(0.24, sim.durationSec);

    let boreCapsule: BoreCapsuleState | null = null;
    if (gadgetId === "burrow_bore") {
      const cap = sim.carveOps.find(
        (op): op is CarveOp & { end: Vec3 } =>
          op.shape === "capsule" && op.end !== undefined,
      );
      if (cap) {
        const tunnelDuration =
          GADGET_CATALOG.burrow_bore.tunnelDurationSec ?? 0.6;
        boreCapsule = {
          center: { ...cap.center },
          end: { ...cap.end },
          radius: cap.radius,
          startSec: Math.max(0.05, durationSec - tunnelDuration),
          slicedCount: 0,
          lastGrindSec: -1,
        };
      }
    }

    const seekerTargetPos =
      gadgetId === "seeker_firefly"
        ? (path[path.length - 1] ?? this.svc.getDronePing())
        : null;

    const scatterState =
      gadgetId === "spore_burst"
        ? buildScatterPlaybackState(path, sim.impacts)
        : undefined;

    // If superseding an active shot playback, flush its popups, outcomes, deferred events,
    // and carves, then capture Shot 2's pre-impact freeze from authoritative matchState
    // (NOT stale frozen Shot-1 rig positions!).
    const supersededPrior = this.playback !== null;
    if (this.playback && matchState) {
      const prevPb = this.playback;
      this.stopFlightAudio(prevPb);
      this.releaseImpactFreeze(prevPb, matchState);
      this.emitHitPopups(prevPb, matchState);
      this.announceShotOutcome(prevPb, matchState);
      this.svc.flushPendingCarves(
        matchState,
        prevPb.boreCapsule?.slicedCount === 6 ? prevPb.boreCapsule : null,
      );
    }

    const preImpactCritters = capturePreImpactCritters(
      matchState?.critters ?? [],
      supersededPrior ? undefined : this.svc.rigSync.collectLivePositions(),
    );

    const simTelemetry = sim as unknown as ExtendedSimulationTelemetry;

    let maxKnockbackFlightSec = 0;
    for (const h of sim.hits) {
      if (
        h.knockbackPath &&
        h.knockbackPath.length >= 2 &&
        typeof h.knockbackFlightSec === "number"
      ) {
        maxKnockbackFlightSec = Math.max(
          maxKnockbackFlightSec,
          h.knockbackFlightSec,
        );
      }
    }

    this.svc.vfx.clearScatterBomblets();
    this.playback = {
      shooterId,
      gadgetId,
      ...(skillId ? { skillId } : {}),
      ...(casterDestination ? { casterDestination: { ...casterDestination } } : {}),
      path,
      aimDir,
      durationSec,
      elapsedSec: 0,
      holdAfterSec: Math.max(
        0.6,
        maxKnockbackFlightSec > 0 ? maxKnockbackFlightSec + 0.35 : 0.6,
      ),
      impacts: sim.impacts.map((imp) => ({ ...imp, triggered: false })),
      drownedPositions,
      splashesDone: false,
      hits: sim.hits.map((h) => ({
        critterId: h.critterId,
        damage: h.damage,
        ...(h.directHit ? { directHit: true } : {}),
        ...(h.perfectLaunch ? { perfectLaunch: true } : {}),
        ...(h.knockbackPath
          ? { knockbackPath: h.knockbackPath.map((pt) => ({ ...pt })) }
          : {}),
        ...(h.knockbackFlightSec !== undefined
          ? { knockbackFlightSec: h.knockbackFlightSec }
          : {}),
        ...(h.bounced !== undefined ? { bounced: h.bounced } : {}),
        newPosition: { ...h.newPosition },
        ...(h.drowned ? { drowned: true } : {}),
        knockedOut: h.knockedOut,
        ...(h.koScenario ? { koScenario: h.koScenario } : {}),
      })),
      ...(sim.bossHit ? { bossHit: { ...sim.bossHit, hitPoint: { ...sim.bossHit.hitPoint } } } : {}),
      bossHitEmitted: false,
      isFinalKo: isFinalKoShot({
        shooterId,
        hits: sim.hits,
        critters: matchState?.critters ?? [],
        mode: matchState?.mode ?? "ffa",
        hasBatchRoundOrMatchEnd: hasBatchRoundEnd,
      }),
      chipcamTriggered: false,
      hitsPopupsDone: false,
      outcomeAnnounced: false,
      barrelTriggered: false,
      superPopupShown: false,
      hitStopSec: 0,
      flightAudioActive: false,
      lastFlightPos: { ...origin },
      ...(simTelemetry.trickshotTags
        ? { trickshotTags: simTelemetry.trickshotTags }
        : {}),
      ...(typeof simTelemetry.shotDistanceM === "number"
        ? { shotDistanceM: simTelemetry.shotDistanceM }
        : {}),
      seekerTargetPos,
      boreCapsule,
      ...(scatterState ? { scatterState } : {}),
      preImpactCritters,
      impactReleased: gadgetId === "quake_club",
      deferredEvents: [],
      deferredEventsFlushed: false,
    };

    const gadgetColor = this.svc.getGadgetColor(gadgetId, shooterId);
    const extVfx = this.svc.vfx as unknown as ExtendedVfxHooks;
    extVfx.spawnMuzzleFlash?.(origin, aimDir, gadgetColor, isOverdrive);
    if (isSweetSpotLaunch) {
      this.triggerHitStop(48);
    }

    if (gadgetId === "quake_club") {
      this.svc.vfx.spawnWindShotgunBlast(origin, aimDir, GALE_SCATTER_REACH);
      this.addDirectionalShake(0.34, {
        x: -aimDir.x,
        y: -aimDir.y * 0.4,
        z: -aimDir.z,
      });
      this.svc.cameraRig.triggerFovKick(4.2, 0.22);
      if (shooterId === localId) {
        this.svc.onImpactRumble?.(0.55, 0.35, 130);
      }
      if (shooterId !== localId) {
        this.svc.cameraRig.setShotCamActive(true, aimDir);
      }
    } else {
      this.svc.vfx.spawnExplosion(origin, 0.48, false);
      const extAudio = this.svc.audio as unknown as ExtendedAudioHooks;
      if (extAudio.startProjectileFlight) {
        extAudio.startProjectileFlight(gadgetId, origin);
        this.playback.flightAudioActive = true;
      }
      if (shooterId === localId || isOverdrive) {
        this.addDirectionalShake(isOverdrive ? 0.36 : 0.16, {
          x: -aimDir.x,
          y: -0.2,
          z: -aimDir.z,
        });
        this.svc.cameraRig.triggerFovKick(isOverdrive ? 7.0 : 3.2, 0.24);
        if (shooterId === localId) {
          this.svc.onImpactRumble?.(
            isOverdrive ? 0.65 : 0.28,
            isOverdrive ? 0.5 : 0.22,
            isOverdrive ? 180 : 95,
          );
        }
      }
      this.svc.cameraRig.setShotCamActive(true, aimDir);
    }
  }

  public advance(
    dtSec: number,
    rawDtSec: number,
    state: MatchState,
  ): Vec3 | null {
    const safeRawDt = Number.isFinite(rawDtSec) ? Math.max(0, rawDtSec) : 0;
    const standaloneFrozen = this.standaloneHitStopSec > 0;
    if (standaloneFrozen) {
      this.standaloneHitStopSec = Math.max(
        0,
        this.standaloneHitStopSec - safeRawDt,
      );
    }

    const pb = this.playback;
    if (!pb) {
      return null;
    }

    if ((pb.hitStopSec ?? 0) > 0) {
      pb.hitStopSec = Math.max(0, (pb.hitStopSec ?? 0) - safeRawDt);
    } else if (!standaloneFrozen) {
      pb.elapsedSec += dtSec;
    }

    const world = this.svc.getWorld();
    const pathSpanSec =
      pb.gadgetId === "spore_burst" && pb.scatterState
        ? Math.max(0.05, pb.scatterState.splitSec)
        : pb.durationSec;
    const t = Math.max(0, Math.min(1, pb.elapsedSec / pathSpanSec));
    const idxFloat = t * Math.max(0, pb.path.length - 1);
    const i0 = Math.floor(idxFloat);
    const i1 = Math.min(pb.path.length - 1, i0 + 1);
    const frac = idxFloat - i0;
    const p0 = pb.path[i0] ?? {
      x: world.centerX,
      y: 10,
      z: world.centerZ,
    };
    const p1 = pb.path[i1] ?? p0;

    const currentPos: Vec3 = {
      x: p0.x + (p1.x - p0.x) * frac,
      y: p0.y + (p1.y - p0.y) * frac,
      z: p0.z + (p1.z - p0.z) * frac,
    };

    const dir = normalizeVec3OrFallback(
      {
        x: p1.x - p0.x,
        y: p1.y - p0.y,
        z: p1.z - p0.z,
      },
      pb.aimDir,
    );

    const inFlight = pb.elapsedSec < pb.durationSec;

    // Stream live 3D velocity to projectile flight audio synthesizer (Doppler whistle / hum / howl)
    if (pb.flightAudioActive) {
      if (inFlight && dtSec > 1e-4) {
        const prevPos = pb.lastFlightPos ?? currentPos;
        const vel: Vec3 = {
          x: (currentPos.x - prevPos.x) / dtSec,
          y: (currentPos.y - prevPos.y) / dtSec,
          z: (currentPos.z - prevPos.z) / dtSec,
        };
        (this.svc.audio as unknown as ExtendedAudioHooks).updateProjectileFlight?.(
          currentPos,
          vel,
        );
        pb.lastFlightPos = currentPos;
      } else if (!inFlight) {
        this.stopFlightAudio(pb);
      }
    }

    // Progressive 6-slice Burrow Bore capsule carving strictly inside the authoritative envelope
    let boring = false;
    if (
      pb.gadgetId === "burrow_bore" &&
      pb.boreCapsule &&
      inFlight &&
      pb.elapsedSec >= pb.boreCapsule.startSec
    ) {
      boring = true;
      const cap = pb.boreCapsule;
      const boreSpan = Math.max(0.05, pb.durationSec - cap.startSec);
      const boreT = Math.max(
        0,
        Math.min(1, (pb.elapsedSec - cap.startSec) / boreSpan),
      );
      const targetSlice = Math.min(6, Math.floor(boreT * 6) + 1);
      if (targetSlice > cap.slicedCount) {
        const boreDir = normalizeVec3OrFallback(
          {
            x: cap.end.x - cap.center.x,
            y: cap.end.y - cap.center.y,
            z: cap.end.z - cap.center.z,
          },
          dir,
        );
        const sliceOps: CarveOp[] = [];
        let lastSliceEnd: Vec3 = cap.center;
        for (let s = cap.slicedCount; s < targetSlice; s++) {
          const f0 = s / 6;
          const f1 = (s + 1) / 6;
          const sliceStart: Vec3 = {
            x: cap.center.x + (cap.end.x - cap.center.x) * f0,
            y: cap.center.y + (cap.end.y - cap.center.y) * f0,
            z: cap.center.z + (cap.end.z - cap.center.z) * f0,
          };
          const sliceEnd: Vec3 = {
            x: cap.center.x + (cap.end.x - cap.center.x) * f1,
            y: cap.center.y + (cap.end.y - cap.center.y) * f1,
            z: cap.center.z + (cap.end.z - cap.center.z) * f1,
          };
          lastSliceEnd = sliceEnd;
          sliceOps.push({
            shape: "capsule",
            center: sliceStart,
            end: sliceEnd,
            radius: cap.radius,
          });
        }
        cap.slicedCount = targetSlice;
        this.svc.applyBoreSlices(sliceOps, state.waterLevel);
        this.svc.vfx.spawnBoreDebris(lastSliceEnd, boreDir);
        // Final tunnel breach gets an extra emergence punch
        if (targetSlice === 6) {
          this.addDirectionalShake(0.36, boreDir);
          this.svc.cameraRig.triggerFovKick(3.4, 0.2);
          this.svc.onImpactRumble?.(0.45, 0.35, 110);
        } else {
          this.svc.cameraRig.triggerShake(0.18, 0.14);
        }
        // Deterministic playback-clock grind cadence (stays synced during slow-mo)
        if (cap.lastGrindSec < 0 || pb.elapsedSec - cap.lastGrindSec >= 0.07) {
          cap.lastGrindSec = pb.elapsedSec;
          this.svc.audio.playDrillGrindTick(lastSliceEnd);
        }
      }
    }

    const localPlayerId = this.svc.getLocalPlayerId();
    let shotCamTarget: Vec3 | null =
      pb.gadgetId === "quake_club"
        ? pb.shooterId !== localPlayerId
          ? (pb.impacts[0]?.position ?? currentPos)
          : null
        : currentPos;

    if (pb.gadgetId === "spore_burst" && pb.scatterState) {
      const scatter = pb.scatterState;
      if (pb.elapsedSec < scatter.splitSec) {
        if (
          scatter.bounceSec !== null &&
          scatter.bouncePos !== null &&
          !scatter.bounceTriggered &&
          pb.elapsedSec >= scatter.bounceSec
        ) {
          scatter.bounceTriggered = true;
          this.svc.vfx.spawnScatterBounceSpark(scatter.bouncePos);
          this.svc.audio.playScatterBounce(scatter.bouncePos);
          this.addDirectionalShake(0.14, { x: 0, y: 1, z: 0 });
        }
        this.svc.vfx.setProjectileVisual(
          currentPos,
          this.svc.getGadgetColor("spore_burst", pb.shooterId),
          {
            gadgetId: "spore_burst",
            direction: dir,
            dtSec,
          },
        );
        this.svc.vfx.clearScatterBomblets();
        shotCamTarget = currentPos;
      } else {
        if (!scatter.splitTriggered) {
          scatter.splitTriggered = true;
          this.stopFlightAudio(pb);
          this.svc.vfx.setProjectileVisual(null);
          this.svc.vfx.spawnScatterSplit(scatter.splitOrigin);
          this.svc.audio.playScatterSplit(scatter.splitOrigin);
          this.addDirectionalShake(0.28, { x: 0, y: 1, z: 0 });
          this.svc.cameraRig.triggerFovKick(2.8, 0.18);
          this.svc.onImpactRumble?.(0.32, 0.4, 90);
        }
        const bombletPoses = computeScatterBombletPoses(
          scatter,
          pb.impacts,
          pb.elapsedSec,
        );
        this.svc.vfx.syncScatterBomblets(bombletPoses, dtSec);
        shotCamTarget = {
          x: scatter.splitOrigin.x,
          y: scatter.splitOrigin.y + 1.8,
          z: scatter.splitOrigin.z,
        };
      }
    } else if (pb.gadgetId === "quake_club") {
      this.svc.vfx.setProjectileVisual(null);
    } else {
      this.svc.vfx.setProjectileVisual(
        inFlight ? currentPos : null,
        this.svc.getGadgetColor(pb.gadgetId, pb.shooterId),
        {
          gadgetId: pb.gadgetId,
          direction: dir,
          boring,
          targetPos: pb.seekerTargetPos ?? null,
          dtSec,
        },
      );
    }

    for (const imp of pb.impacts) {
      if (!imp.triggered && pb.elapsedSec >= imp.time) {
        this.triggerImpact(pb, imp, state);
      }
    }

    if (!inFlight) {
      let victimTrackPos: Vec3 | null = null;
      if (pb.hits && pb.hits.length > 0) {
        const prioritizedVictim =
          pb.hits.find(
            (h) =>
              h.critterId !== localPlayerId &&
              (h.knockedOut || (h.knockbackPath?.length ?? 0) >= 2),
          ) ??
          pb.hits.find((h) => h.knockedOut || (h.knockbackPath?.length ?? 0) >= 2);
        if (prioritizedVictim) {
          victimTrackPos =
            this.svc.rigSync.getActiveArcPosition?.(
              prioritizedVictim.critterId,
            ) ?? prioritizedVictim.newPosition;
        }
      }
      if (victimTrackPos) {
        shotCamTarget = victimTrackPos;
      }
    }

    if (!inFlight && !pb.splashesDone) {
      pb.splashesDone = true;
      this.stopFlightAudio(pb);
      for (const imp of pb.impacts) {
        if (!imp.triggered) {
          this.triggerImpact(pb, imp, state);
        }
      }
      this.releaseImpactFreeze(pb, state);
      this.svc.flushPendingCarves(
        state,
        pb.boreCapsule?.slicedCount === 6 ? pb.boreCapsule : null,
      );
      if (pb.impacts.length === 0) {
        const lastPt = pb.path[pb.path.length - 1];
        if (lastPt && lastPt.y <= state.waterLevel + 0.35) {
          const gadgetRadius = GADGET_CATALOG[pb.gadgetId]?.carveRadius ?? 2.4;
          const splashIntensity = Math.min(1.85, Math.max(0.9, 0.8 + gadgetRadius * 0.22));
          this.svc.vfx.spawnSplash(
            {
              x: lastPt.x,
              y: state.waterLevel,
              z: lastPt.z,
            },
            splashIntensity,
          );
          this.svc.audio.playSplash({ x: lastPt.x, y: state.waterLevel, z: lastPt.z });
          this.svc.cameraRig.triggerShake(0.22, 0.2);
        }
      }
      this.emitHitPopups(pb, state);
      this.announceShotOutcome(pb, state);
      for (const dp of pb.drownedPositions) {
        this.svc.vfx.spawnSplash({ x: dp.x, y: state.waterLevel, z: dp.z }, 1.65);
        this.svc.audio.playSplash({ x: dp.x, y: state.waterLevel, z: dp.z });
      }
    }

    if (shouldCompleteShotPlayback(pb, state.phase)) {
      this.stopFlightAudio(pb);
      this.releaseImpactFreeze(pb, state);
      this.emitHitPopups(pb, state);
      this.announceShotOutcome(pb, state);
      this.svc.flushPendingCarves(
        state,
        pb.boreCapsule?.slicedCount === 6 ? pb.boreCapsule : null,
      );
      this.svc.flushDirtyShoreline(state.waterLevel);
      this.svc.vfx.setProjectileVisual(null);
      this.svc.vfx.clearScatterBomblets();
      this.playback = null;
      this.svc.cameraRig.setShotCamActive(false);
      return null;
    }

    return shotCamTarget;
  }

  private releaseImpactFreeze(pb: ShotPlayback, state: MatchState): void {
    if (!pb.impactReleased) {
      releaseShotVisualFreeze(pb);
      const localId = this.svc.getLocalPlayerId();
      const extVfx = this.svc.vfx as unknown as ExtendedVfxHooks;
      if (pb.hits) {
        for (const hit of pb.hits) {
          if (hit.knockbackPath && hit.knockbackPath.length >= 2) {
            const flightSec = hit.knockbackFlightSec ?? 0.45;
            const targetCritter = state.critters.find(
              (c) => c.id === hit.critterId,
            );
            const targetName = targetCritter?.name ?? "Rival";
            this.svc.rigSync.startKnockbackArc?.(
              hit.critterId,
              hit.knockbackPath,
              flightSec,
              {
                ...(hit.bounced !== undefined ? { bounced: hit.bounced } : {}),
                ...(hit.drowned !== undefined ? { drowned: hit.drowned } : {}),
                onBounce: (bouncePos) => {
                  extVfx.spawnFootstepDust?.(bouncePos, 1.35);
                  this.svc.audio.playExplosion(0.45, bouncePos);
                },
                onLanding: (landPos, drowned) => {
                  if (drowned) {
                    const splashPos = {
                      x: landPos.x,
                      y: state.waterLevel,
                      z: landPos.z,
                    };
                    this.svc.vfx.spawnSplash(splashPos, hit.knockedOut ? 1.65 : 1.3);
                    this.svc.audio.playSplash(splashPos);
                    this.svc.cameraRig.triggerShake(0.24, 0.22);
                  }
                  if (hit.knockedOut && hit.koComedyDeferred) {
                    hit.koComedyDeferred = false;
                    const isWaterKo =
                      Boolean(drowned) || landPos.y <= state.waterLevel + 0.25;
                    const comedy =
                      this.svc.onKoComedy?.({
                        critterId: hit.critterId,
                        name: targetName,
                        position: landPos,
                        isWaterKo,
                        ...(hit.koScenario ? { scenario: hit.koScenario } : {}),
                      }) ?? null;
                    const scenario: KoScenarioId | undefined =
                      comedy?.scenario ??
                      hit.koScenario ??
                      (isWaterKo ? "rubber_ducky_float" : undefined);
                    if (scenario) {
                      hit.koScenario = scenario;
                      this.svc.audio.playKoComedySfx?.(scenario, landPos);
                    }
                  }
                },
              },
            );
            if (localId && hit.critterId === localId) {
              if (this.svc.onLocalKnockbackArc) {
                this.svc.onLocalKnockbackArc(hit.knockbackPath, flightSec);
              } else {
                const localC = state.critters.find((c) => c.id === localId);
                this.svc.syncLocalPosAfterHit(
                  localC ? localC.position : hit.newPosition,
                );
              }
            }
          }
        }
      }
      if (localId) {
        if (pb.casterDestination && pb.shooterId === localId) {
          const localC = state.critters.find((c) => c.id === localId);
          this.svc.syncLocalPosAfterHit(
            localC ? localC.position : pb.casterDestination,
          );
        } else {
          const localHit = pb.hits?.find((h) => h.critterId === localId);
          if (
            localHit &&
            !(localHit.knockbackPath && localHit.knockbackPath.length >= 2)
          ) {
            const localC = state.critters.find((c) => c.id === localId);
            this.svc.syncLocalPosAfterHit(
              localC ? localC.position : localHit.newPosition,
            );
          }
        }
      }
    }
    if (!pb.deferredEventsFlushed) {
      pb.deferredEventsFlushed = true;
      for (const deferred of pb.deferredEvents) {
        this.svc.dispatchDeferredEvent(deferred);
      }
    }
  }

  private announceShotOutcome(pb: ShotPlayback, state: MatchState): void {
    if (pb.outcomeAnnounced) {
      return;
    }
    pb.outcomeAnnounced = true;

    const hits = pb.hits ?? [];
    const shooterName =
      state.critters.find((c) => c.id === pb.shooterId)?.name ?? "Contender";
    const weaponName = pb.skillId
      ? SPECIES_SKILL_CATALOG[pb.skillId].name
      : GADGET_CATALOG[pb.gadgetId].name;
    const isTurnEnding = pb.skillId
      ? SPECIES_SKILL_CATALOG[pb.skillId].turnEnding
      : GADGET_CATALOG[pb.gadgetId].turnEnding;

    const selfHit = hits.find((h) => h.critterId === pb.shooterId) ?? null;
    const nonSelfHits = hits.filter((h) => h.critterId !== pb.shooterId);

    if (selfHit?.knockedOut) {
      this.svc.audio.playSadTrombone();
      this.svc.announcer.announce("self_ko", {
        actor: shooterName,
        target: shooterName,
        weapon: weaponName,
        gadgetId: pb.gadgetId,
        damage: selfHit.damage,
        ...(selfHit.koScenario ? { koScenario: selfHit.koScenario } : {}),
      });
      return;
    }

    const enemyKo = nonSelfHits.find((h) => h.knockedOut);
    if (enemyKo) {
      const targetName =
        state.critters.find((c) => c.id === enemyKo.critterId)?.name ??
        "the rival";
      this.svc.audio.playAirhorn();
      this.svc.announcer.announce("ko", {
        actor: shooterName,
        target: targetName,
        weapon: weaponName,
        gadgetId: pb.gadgetId,
        damage: enemyKo.damage,
        ...(enemyKo.koScenario ? { koScenario: enemyKo.koScenario } : {}),
      });
      return;
    }

    const distinctEnemyIds = new Set(nonSelfHits.map((h) => h.critterId));
    if (distinctEnemyIds.size >= 2) {
      this.svc.audio.playAirhorn();
      this.svc.announcer.announce("multi_hit", {
        actor: shooterName,
        weapon: weaponName,
        gadgetId: pb.gadgetId,
        hitCount: distinctEnemyIds.size,
      });
      return;
    }

    let topEnemyHit: ShotHitPopup | null = null;
    for (const h of nonSelfHits) {
      if (!topEnemyHit || h.damage > topEnemyHit.damage) {
        topEnemyHit = h;
      }
    }
    if (topEnemyHit && topEnemyHit.damage >= 48) {
      const targetName =
        state.critters.find((c) => c.id === topEnemyHit.critterId)?.name ??
        "the rival";
      this.svc.audio.playAirhorn();
      this.svc.announcer.announce("big_hit", {
        actor: shooterName,
        target: targetName,
        weapon: weaponName,
        gadgetId: pb.gadgetId,
        damage: topEnemyHit.damage,
      });
      return;
    }

    if (selfHit && selfHit.damage > 0 && nonSelfHits.length === 0) {
      this.svc.audio.playSadTrombone();
      this.svc.announcer.announce("self_hit", {
        actor: shooterName,
        weapon: weaponName,
        gadgetId: pb.gadgetId,
        damage: selfHit.damage,
      });
      return;
    }

    if (hits.length === 0 && !pb.bossHit && !pb.barrelTriggered && isTurnEnding) {
      this.svc.audio.playSadTrombone();
      this.svc.announcer.announce("whiff", {
        actor: shooterName,
        weapon: weaponName,
        gadgetId: pb.gadgetId,
      });
    }
  }

  private emitHitPopups(pb: ShotPlayback, state: MatchState): void {
    this.releaseImpactFreeze(pb, state);

    if (pb.bossHit && !pb.bossHitEmitted) {
      pb.bossHitEmitted = true;
      const bHit = pb.bossHit;
      this.svc.onBossHitFlash?.(bHit);
      const extVfx = this.svc.vfx as unknown as ExtendedVfxHooks;
      const isCrit =
        bHit.crit ||
        bHit.part === "core" ||
        bHit.part === "turret_left" ||
        bHit.part === "turret_right";
      extVfx.spawnHitImpactBurst?.(
        bHit.hitPoint,
        isCrit ? 1.35 : 0.95,
        isCrit,
      );
      this.svc.audio.playExplosion(isCrit ? 2.4 : 1.5, bHit.hitPoint);

      const dmgRound = Math.round(bHit.damage);
      const popupText =
        bHit.part === "core"
          ? `CORE CRIT! -${dmgRound}`
          : bHit.part === "turret_left" || bHit.part === "turret_right" || bHit.turretBroken
            ? `TURRET CRIT! -${dmgRound}`
            : `-${dmgRound}`;
      const tier: PopupTier = bHit.bossDefeated
        ? "ko"
        : isCrit
          ? "crit"
          : dmgRound >= 45
            ? "big"
            : "normal";
      this.svc.spawnWorldPopup(bHit.hitPoint, popupText, "damage", tier);

      const localId = this.svc.getLocalPlayerId();
      if (localId && pb.shooterId === localId) {
        if (bHit.bossDefeated || bHit.turretBroken) {
          this.svc.hud.triggerHitmarker("ko", bHit.bossDefeated ? "BOSS KO!" : "TURRET!");
          this.svc.audio.playHitConfirm("ko");
        } else if (isCrit || dmgRound >= 45) {
          this.svc.hud.triggerHitmarker("big", `-${dmgRound}`);
          this.svc.audio.playHitConfirm("big");
        } else {
          this.svc.hud.triggerHitmarker("hit", `-${dmgRound}`);
          this.svc.audio.playHitConfirm("hit");
        }
      }

      const stopMs = bHit.bossDefeated
        ? 85
        : bHit.turretBroken
          ? 80
          : isCrit
            ? 68
            : 55;
      this.triggerHitStop(stopMs);
      this.svc.onImpactRumble?.(isCrit ? 0.8 : 0.55, isCrit ? 0.6 : 0.4, 180);
    }

    if (pb.hitsPopupsDone) {
      return;
    }
    if (!pb.hits || pb.hits.length === 0) {
      return;
    }
    pb.hitsPopupsDone = true;

    const anyKo = pb.hits.some((h) => h.knockedOut);
    const anyDirectHit = pb.hits.some(
      (h) =>
        h.critterId !== pb.shooterId &&
        h.directHit === true &&
        h.damage > 0,
    );
    let maxDmg = 0;
    for (const h of pb.hits) {
      if (h.damage > maxDmg) maxDmg = h.damage;
    }

    const tags = pb.trickshotTags ?? [];
    const anyStructuralBreak =
      tags.includes("bridge_drop") ||
      tags.includes("tower_drop") ||
      tags.includes("boss_turret_break");

    // Crisp deterministic 45–90 ms combat hitstop on all impactful events
    if (anyKo) {
      this.triggerHitStop(pb.isFinalKo ? 85 : 75);
      pb.holdAfterSec = Math.max(pb.holdAfterSec, 1.9);
      this.svc.audio.playStinger("ko");
      this.svc.onImpactRumble?.(0.9, 0.75, 240);
      if (pb.isFinalKo && !pb.chipcamTriggered) {
        pb.chipcamTriggered = true;
        this.svc.chipcam.triggerSlowMo(1.55, 0.32);
        this.svc.hud.setChipcamActive(true);
      } else if (!pb.isFinalKo) {
        this.svc.chipcam.triggerMicroSlowMo?.(0.45, 0.45);
      }
    } else if (anyStructuralBreak) {
      this.triggerHitStop(70);
      this.svc.onImpactRumble?.(0.7, 0.52, 180);
    } else if (maxDmg >= 45) {
      this.triggerHitStop(60);
      this.svc.onImpactRumble?.(0.62, 0.45, 160);
    } else if (anyDirectHit) {
      this.triggerHitStop(48);
      this.svc.onImpactRumble?.(0.45, 0.38, 120);
    }

    const localPlayerId = this.svc.getLocalPlayerId();
    const shooterName =
      state.critters.find((c) => c.id === pb.shooterId)?.name ?? "Contender";
    const weaponName = pb.skillId
      ? SPECIES_SKILL_CATALOG[pb.skillId].name
      : GADGET_CATALOG[pb.gadgetId].name;
    const extVfx = this.svc.vfx as unknown as ExtendedVfxHooks;

    const enemyHits = pb.hits.filter((h) => h.critterId !== pb.shooterId);
    const distinctEnemyHitIds = new Set(
      enemyHits.filter((h) => h.damage > 0 || h.knockedOut).map((h) => h.critterId),
    );
    const directEnemyHit = enemyHits.find(
      (h) => h.directHit === true && h.damage > 0,
    );
    const enemyKoHits = enemyHits.filter((h) => h.knockedOut);

    if (localPlayerId && pb.shooterId === localPlayerId && enemyHits.length > 0) {
      const anyEnemyKo = enemyKoHits.length > 0;
      let maxEnemyDmg = 0;
      for (const h of enemyHits) {
        if (h.damage > maxEnemyDmg) maxEnemyDmg = h.damage;
      }
      if (anyEnemyKo) {
        this.svc.hud.triggerHitmarker("ko", "KO!");
        this.svc.audio.playHitConfirm("ko");
      } else if (maxEnemyDmg >= 50) {
        this.svc.hud.triggerHitmarker("big", `-${Math.round(maxEnemyDmg)}`);
        this.svc.audio.playHitConfirm("big");
      } else if (maxEnemyDmg > 0) {
        this.svc.hud.triggerHitmarker("hit");
        this.svc.audio.playHitConfirm("hit");
      }

      if (directEnemyHit) {
        this.svc.audio.playDirectHit();
        this.svc.hud.showToast(
          directEnemyHit.perfectLaunch
            ? "PERFECT DIRECT HIT!"
            : "DIRECT HIT!",
          "success",
        );
      }
    }

    // Prioritize KO vocalization over non-KO hit barks across multi-hit AoE bursts
    // so an earlier non-KO target cannot consume the global bark cooldown and suppress a KO bark.
    const resolveHitAnchor = (hit: ShotHitPopup): Vec3 => {
      const rig = this.svc.rigSync.get(hit.critterId);
      return rig
        ? {
            x: rig.root.position.x,
            y: rig.root.position.y + 1.5,
            z: rig.root.position.z,
          }
        : {
            x: hit.newPosition.x,
            y: hit.newPosition.y + 1.5,
            z: hit.newPosition.z,
          };
    };
    const prioritizedKoHit = pb.hits.find((h) => h.knockedOut);
    if (prioritizedKoHit) {
      const koCritter = state.critters.find(
        (c) => c.id === prioritizedKoHit.critterId,
      );
      if (koCritter) {
        this.svc.audio.playSpeciesBark?.(
          koCritter.species,
          "ko",
          resolveHitAnchor(prioritizedKoHit),
        );
      }
    } else {
      const firstDamageHit = pb.hits.find((h) => h.damage > 0);
      if (firstDamageHit) {
        const hitCritter = state.critters.find(
          (c) => c.id === firstDamageHit.critterId,
        );
        if (hitCritter) {
          this.svc.audio.playSpeciesBark?.(
            hitCritter.species,
            "hit",
            resolveHitAnchor(firstDamageHit),
          );
        }
      }
    }

    let primaryEnemyKoComedy: KoComedyTriggerResult | null = null;
    let selfKoComedy: KoComedyTriggerResult | null = null;

    for (const hit of pb.hits) {
      const rig = this.svc.rigSync.get(hit.critterId);
      const targetCritter = state.critters.find((c) => c.id === hit.critterId);
      const targetName = targetCritter?.name ?? "Rival";
      const anchor = resolveHitAnchor(hit);
      if (hit.damage > 0) {
        const hitIntensity = Math.min(1.5, 0.65 + hit.damage / 65);
        rig?.triggerHitFlash(hitIntensity);
        extVfx.spawnHitImpactBurst?.(anchor, hitIntensity, hit.directHit);
        if (localPlayerId && hit.critterId === localPlayerId) {
          this.svc.hud.triggerDamageVignette(
            Math.min(1, 0.55 + hit.damage / 90),
          );
        }
        const popupTier: PopupTier = hit.knockedOut
          ? "ko"
          : hit.directHit
            ? "crit"
            : hit.damage >= 45
              ? "big"
              : "normal";
        this.svc.spawnWorldPopup(
          anchor,
          `-${Math.round(hit.damage)}`,
          "damage",
          popupTier,
        );
        if (hit.knockedOut) {
          extVfx.spawnKoBurst?.(anchor, parseColorHex(targetCritter?.color));
          if (hit.critterId === pb.shooterId) {
            this.svc.hud.pushCombatFeed(
              `${shooterName} self-KO'd (${weaponName})`,
              "ko",
            );
          } else {
            this.svc.hud.pushCombatFeed(
              `${shooterName} KO'd ${targetName} (${weaponName})`,
              "ko",
            );
          }
        } else if (hit.critterId !== pb.shooterId && hit.damage >= 18) {
          this.svc.hud.pushCombatFeed(
            `${shooterName} → ${targetName} (-${Math.round(hit.damage)})`,
            "damage",
          );
        }
      } else if (hit.knockedOut) {
        extVfx.spawnKoBurst?.(anchor, parseColorHex(targetCritter?.color));
        this.svc.spawnWorldPopup(anchor, "KO!", "damage", "ko");
        this.svc.hud.pushCombatFeed(
          hit.critterId === pb.shooterId
            ? `${shooterName} self-KO'd!`
            : `${shooterName} KO'd ${targetName}`,
          "ko",
        );
      }

      if (hit.knockedOut) {
        const arcRunning =
          hit.knockbackPath &&
          hit.knockbackPath.length >= 2 &&
          Boolean(this.svc.rigSync.hasActiveKnockbackArc?.(hit.critterId));
        const flightDuration = hit.knockbackFlightSec ?? 0.45;
        if (arcRunning) {
          hit.koComedyDeferred = true;
          pb.holdAfterSec = Math.max(pb.holdAfterSec, flightDuration + 1.9);
        } else {
          const isWaterKo =
            Boolean(hit.drowned) || hit.newPosition.y <= state.waterLevel + 0.25;
          const comedy =
            this.svc.onKoComedy?.({
              critterId: hit.critterId,
              name: targetName,
              position: hit.newPosition,
              isWaterKo,
              ...(hit.koScenario ? { scenario: hit.koScenario } : {}),
            }) ?? null;
          const resolvedScenario: KoScenarioId | undefined =
            comedy?.scenario ??
            hit.koScenario ??
            (isWaterKo ? "rubber_ducky_float" : undefined);
          if (resolvedScenario) {
            hit.koScenario = resolvedScenario;
            this.svc.audio.playKoComedySfx?.(resolvedScenario, anchor);
          }
          if (comedy) {
            pb.holdAfterSec = Math.max(
              pb.holdAfterSec,
              Math.max(1.9, comedy.durationSec),
            );
            if (hit.critterId === pb.shooterId) {
              if (!selfKoComedy) selfKoComedy = comedy;
            } else if (!primaryEnemyKoComedy) {
              primaryEnemyKoComedy = comedy;
            }
          }
        }
      }
    }

    // Fire rich AAA combat callouts for UI/HUD (multi-KOs, comedic KOs, trickshots, multi-hits, direct hits)
    if (this.svc.onCombatCallout) {
      if (enemyHits.length > 0) {
        const tags = pb.trickshotTags ?? [];
        const distLabel =
          typeof pb.shotDistanceM === "number" && pb.shotDistanceM >= 25
            ? `${Math.round(pb.shotDistanceM)}m · ${weaponName}`
            : weaponName;
        if (enemyKoHits.length >= 2) {
          this.svc.onCombatCallout(
            enemyKoHits.length === 2 ? "DOUBLE KO!" : "MULTI-KO!",
            `${shooterName} · ${distLabel}`,
            "ko",
          );
        } else if (enemyKoHits.length === 1) {
          const koTarget =
            state.critters.find((c) => c.id === enemyKoHits[0]?.critterId)
              ?.name ?? "Rival";
          if (primaryEnemyKoComedy) {
            this.svc.onCombatCallout(
              primaryEnemyKoComedy.title,
              `${koTarget} · ${primaryEnemyKoComedy.subtitle}`,
              "ko",
            );
          } else {
            const isRingOut = tags.includes("ring_out");
            this.svc.onCombatCallout(
              isRingOut ? "RING OUT KO!" : "KNOCKOUT!",
              `${shooterName} eliminated ${koTarget}`,
              "ko",
            );
          }
        } else if (distinctEnemyHitIds.size >= 2) {
          this.svc.onCombatCallout(
            distinctEnemyHitIds.size === 2
              ? "DOUBLE HIT!"
              : `${distinctEnemyHitIds.size}× MULTI-HIT!`,
            `${shooterName} · ${distLabel}`,
            "combo",
          );
        } else if (
          tags.includes("long_shot") ||
          tags.includes("bank_shot") ||
          tags.includes("air_shot")
        ) {
          const tagTitle = tags.includes("air_shot")
            ? "AIRSHOT!"
            : tags.includes("bank_shot")
              ? "BANK SHOT!"
              : "LONG SHOT!";
          this.svc.onCombatCallout(
            tagTitle,
            `${shooterName} · ${distLabel}`,
            "trickshot",
          );
        } else if (directEnemyHit) {
          this.svc.onCombatCallout(
            directEnemyHit.perfectLaunch ? "PERFECT DIRECT!" : "DIRECT HIT!",
            `${shooterName} · -${Math.round(directEnemyHit.damage)} HP`,
            "crit",
          );
        }
      } else if (selfKoComedy) {
        this.svc.onCombatCallout(
          selfKoComedy.title,
          `${shooterName} · ${selfKoComedy.subtitle}`,
          "ko",
        );
      }
    }

    this.announceShotOutcome(pb, state);
  }

  private triggerImpact(
    pb: ShotPlayback,
    imp: ScheduledImpact,
    state: MatchState,
  ): void {
    imp.triggered = true;
    const isFinalScheduledImpact = pb.impacts.every((item) => item.triggered);
    if (isFinalScheduledImpact) {
      this.stopFlightAudio(pb);
    }

    if (isFinalScheduledImpact) {
      this.svc.flushPendingCarves(
        state,
        pb.boreCapsule?.slicedCount === 6 ? pb.boreCapsule : null,
      );
    }

    if (pb.gadgetId === "quake_club") {
      const hitEnemy = (pb.hits ?? []).some(
        (h) => h.critterId !== pb.shooterId && (h.damage > 0 || h.knockedOut),
      );
      this.addDirectionalShake(hitEnemy ? 0.32 : 0.18, pb.aimDir);
      if (hitEnemy) {
        pb.hitStopSec = Math.max(pb.hitStopSec ?? 0, 0.05);
      }
      this.emitHitPopups(pb, state);
      return;
    }

    const blastRadius =
      imp.carveOp?.radius ?? Math.max(1.2, imp.damageRadius * 0.65);

    if (imp.impactKind) {
      let superLabel = "";
      let shakeAmp = Math.min(1.2, 0.45 + blastRadius * 0.2);
      let shakeDur = 0.4;
      switch (imp.impactKind) {
        case "napalm":
          this.svc.vfx.spawnNapalmBurst(imp.position, blastRadius);
          superLabel = "NAPALM!";
          shakeAmp = Math.min(1.05, 0.55 + blastRadius * 0.14);
          shakeDur = 0.36;
          break;
        case "lightning":
          this.svc.vfx.spawnLightningBolt(imp.position, blastRadius);
          superLabel = "THUNDERSTRIKE!";
          shakeAmp = Math.min(1.1, 0.62 + blastRadius * 0.14);
          shakeDur = 0.34;
          break;
        case "meteor":
          this.svc.vfx.spawnMeteorImpact(imp.position, blastRadius);
          superLabel = "METEOR!";
          shakeAmp = Math.min(1.22, 0.68 + blastRadius * 0.16);
          shakeDur = 0.42;
          break;
        case "singularity":
          this.svc.vfx.spawnSingularityPulse(
            imp.position,
            blastRadius,
            Boolean(imp.isPull),
          );
          superLabel = "SINGULARITY!";
          shakeAmp = imp.isPull ? 0.72 : 1.3;
          shakeDur = imp.isPull ? 0.38 : 0.56;
          break;
        case "tactical_nuke":
          this.svc.vfx.spawnTacticalNukeExplosion(imp.position, blastRadius);
          superLabel = "TACTICAL NUKE!";
          shakeAmp = 1.12;
          shakeDur = 0.62;
          break;
        case "nuke":
          this.svc.vfx.spawnAcornNuke(imp.position, blastRadius);
          superLabel = "ACORN-AGEDDON!";
          shakeAmp = 1.55;
          shakeDur = 0.85;
          break;
      }
      this.svc.audio.playSuperImpact(imp.impactKind, blastRadius, imp.position);
      this.svc.onVisualSoundCue?.(
        superLabel ? superLabel.replace(/!+$/, "") : "Super Impact",
        imp.position,
      );
      this.svc.cameraRig.triggerShake(shakeAmp, shakeDur);
      this.addDirectionalShake(shakeAmp * 0.38, {
        x: pb.aimDir.x,
        y: -0.6,
        z: pb.aimDir.z,
      });
      this.svc.cameraRig.triggerFovKick(
        imp.impactKind === "nuke"
          ? 10.5
          : imp.impactKind === "tactical_nuke"
            ? 7.8
            : 6.4,
        imp.impactKind === "nuke"
          ? 0.5
          : imp.impactKind === "tactical_nuke"
            ? 0.38
            : 0.32,
      );
      this.svc.triggerPostImpactPulse?.(
        imp.impactKind === "nuke"
          ? 1.25
          : imp.impactKind === "tactical_nuke"
            ? 0.92
            : imp.impactKind === "singularity"
              ? 0.95
              : 0.78,
      );
      this.svc.onImpactRumble?.(
        imp.impactKind === "nuke"
          ? 1.0
          : imp.impactKind === "tactical_nuke"
            ? 0.82
            : 0.75,
        imp.impactKind === "nuke"
          ? 0.85
          : imp.impactKind === "tactical_nuke"
            ? 0.65
            : 0.55,
        imp.impactKind === "nuke"
          ? 360
          : imp.impactKind === "tactical_nuke"
            ? 260
            : 210,
      );
      if (
        !pb.isFinalKo &&
        (imp.impactKind === "nuke" ||
          imp.impactKind === "tactical_nuke" ||
          (imp.impactKind === "singularity" && !imp.isPull))
      ) {
        this.svc.chipcam.triggerMicroSlowMo?.(
          imp.impactKind === "tactical_nuke" ? 0.36 : 0.55,
          imp.impactKind === "tactical_nuke" ? 0.52 : 0.42,
        );
      }
      if (!pb.superPopupShown && superLabel) {
        pb.superPopupShown = true;
        this.svc.spawnWorldPopup(
          { x: imp.position.x, y: imp.position.y + 2.1, z: imp.position.z },
          superLabel,
          "event",
          "big",
        );
      }
      pb.hitStopSec = Math.max(
        pb.hitStopSec ?? 0,
        imp.impactKind === "nuke"
          ? 0.105
          : imp.impactKind === "tactical_nuke"
            ? 0.085
            : imp.impactKind === "singularity"
              ? 0.08
              : 0.065,
      );
      if (isFinalScheduledImpact) {
        this.emitHitPopups(pb, state);
      }
      return;
    }

    // Bespoke signature detonation VFX for every standard arsenal ability
    const vfxAny = this.svc.vfx as unknown as Partial<{
      spawnGaleMortarBurst: (p: Vec3, r: number) => void;
      spawnScatterBombletBurst: (p: Vec3, r: number, idx: number) => void;
      spawnBurrowBoreBreach: (p: Vec3, r: number) => void;
      spawnSeekerFireflyBurst: (p: Vec3, r: number) => void;
      spawnGravityMineBurst: (p: Vec3, r: number) => void;
      spawnShockMagnetBurst: (p: Vec3, r: number) => void;
    }>;
    if (pb.gadgetId === "gale_mortar" && typeof vfxAny.spawnGaleMortarBurst === "function") {
      vfxAny.spawnGaleMortarBurst(imp.position, blastRadius);
    } else if (
      pb.gadgetId === "spore_burst" &&
      typeof vfxAny.spawnScatterBombletBurst === "function"
    ) {
      const impIdx = Math.max(0, pb.impacts.indexOf(imp));
      vfxAny.spawnScatterBombletBurst(imp.position, blastRadius, impIdx);
    } else if (
      pb.gadgetId === "burrow_bore" &&
      typeof vfxAny.spawnBurrowBoreBreach === "function"
    ) {
      vfxAny.spawnBurrowBoreBreach(imp.position, blastRadius);
    } else if (
      pb.gadgetId === "seeker_firefly" &&
      typeof vfxAny.spawnSeekerFireflyBurst === "function"
    ) {
      vfxAny.spawnSeekerFireflyBurst(imp.position, blastRadius);
    } else if (
      pb.gadgetId === "gravity_mine" &&
      typeof vfxAny.spawnGravityMineBurst === "function"
    ) {
      vfxAny.spawnGravityMineBurst(imp.position, blastRadius);
    } else if (
      pb.gadgetId === "shock_magnet" &&
      typeof vfxAny.spawnShockMagnetBurst === "function"
    ) {
      vfxAny.spawnShockMagnetBurst(imp.position, blastRadius);
    } else {
      this.svc.vfx.spawnExplosion(imp.position, blastRadius, Boolean(imp.isPull));
    }
    this.svc.audio.playExplosion(blastRadius, imp.position);
    this.svc.onVisualSoundCue?.("Explosion", imp.position);
    const shakeAmp = Math.min(1.15, 0.25 + blastRadius * 0.22);
    this.svc.cameraRig.triggerShake(shakeAmp, 0.34);
    this.addDirectionalShake(shakeAmp * 0.32, {
      x: pb.aimDir.x,
      y: -0.5,
      z: pb.aimDir.z,
    });
    if (blastRadius >= 1.4) {
      this.svc.cameraRig.triggerFovKick(
        Math.min(6.2, blastRadius * 1.85),
        0.25,
      );
      this.svc.onImpactRumble?.(
        Math.min(0.85, 0.28 + blastRadius * 0.16),
        Math.min(0.65, 0.2 + blastRadius * 0.12),
        140,
      );
    }
    if (blastRadius >= 1.6) {
      this.svc.triggerPostImpactPulse?.(
        Math.min(0.8, (blastRadius - 1.15) * 0.35),
      );
    }
    if (blastRadius >= 1.8) {
      pb.hitStopSec = Math.max(pb.hitStopSec ?? 0, 0.055);
    }
    if (isFinalScheduledImpact) {
      this.emitHitPopups(pb, state);
    }
  }
}
