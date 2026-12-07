import {
  GADGET_CATALOG,
  GALE_SCATTER_REACH,
  isEnemyCritter,
  normalizeVec3OrFallback,
  type CarveOp,
  type EngineEvent,
  type GadgetId,
  type ImpactEvent,
  type MatchState,
  type SdfWorld,
  type ShotSimulationResult,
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
  shieldAbsorbed: boolean;
  openingGuarded?: boolean;
  directHit?: boolean;
  perfectLaunch?: boolean;
  newPosition: Vec3;
  knockedOut?: boolean;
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
  lastGrindMs: number;
}

export interface ShotPlayback {
  shooterId: string;
  gadgetId: GadgetId;
  path: Vec3[];
  aimDir: Vec3;
  durationSec: number;
  elapsedSec: number;
  holdAfterSec: number;
  impacts: ScheduledImpact[];
  drownedPositions: Vec3[];
  splashesDone: boolean;
  hits?: ShotHitPopup[];
  hitsPopupsDone?: boolean;
  outcomeAnnounced?: boolean;
  barrelTriggered?: boolean;
  superPopupShown?: boolean;
  hitStopSec?: number;
  isPrismIntercept?: boolean;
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
  getGadgetColor: (id: GadgetId) => number;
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
}

/**
 * Self-contained projectile flight, multi-impact release, Burrow Bore progressive slicing,
 * Scatter Bomb fan-out, deferred hazard/water-rescue synchronization, and Final-KO Chipcam controller.
 * Promotes all impact handlers to class methods so zero closures are allocated per 60 Hz frame.
 */
export class ShotPlaybackController {
  public playback: ShotPlayback | null = null;
  public pendingLocalShotMeta: PendingLocalShotMeta | null = null;
  public lastLocalShotRecord: LastLocalShotRecord | null = null;

  private readonly svc: ShotPlaybackServices;

  public constructor(services: ShotPlaybackServices) {
    this.svc = services;
  }

  public clear(): void {
    this.playback = null;
    this.pendingLocalShotMeta = null;
    this.lastLocalShotRecord = null;
  }

  public clearPendingMeta(): void {
    this.pendingLocalShotMeta = null;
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
    simulation: ShotSimulationResult;
    matchState: MatchState | null;
    hasBatchRoundEnd: boolean;
  }): void {
    const { shooterId, gadgetId, simulation: sim, matchState, hasBatchRoundEnd } =
      params;
    const world = this.svc.getWorld();
    const localId = this.svc.getLocalPlayerId();

    const drownedPositions = sim.hits
      .filter((h) => h.drowned)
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
    this.svc.audio.playLaunch(gadgetId, origin);
    if (launchShooter) {
      this.svc.audio.playSpeciesBark?.(launchShooter.species, "fire", origin);
    }
    this.svc.rigSync
      .get(shooterId)
      ?.triggerFireRecoil(GADGET_CATALOG[gadgetId].isOverdrive ? 1.45 : 1.0);

    if (
      localId !== null &&
      shooterId === localId &&
      GADGET_CATALOG[gadgetId].turnEnding &&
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
    if (GADGET_CATALOG[gadgetId].isOverdrive) {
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
          lastGrindMs: 0,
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

    this.svc.vfx.clearScatterBomblets();
    this.playback = {
      shooterId,
      gadgetId,
      path,
      aimDir,
      durationSec,
      elapsedSec: 0,
      holdAfterSec: 0.6,
      impacts: sim.impacts.map((imp) => ({ ...imp, triggered: false })),
      drownedPositions,
      splashesDone: false,
      hits: sim.hits.map((h) => ({
        critterId: h.critterId,
        damage: h.damage,
        shieldAbsorbed: h.shieldAbsorbed,
        ...(h.openingGuarded ? { openingGuarded: true } : {}),
        ...(h.directHit ? { directHit: true } : {}),
        ...(h.perfectLaunch ? { perfectLaunch: true } : {}),
        newPosition: { ...h.newPosition },
        knockedOut: h.knockedOut,
      })),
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
      isPrismIntercept: (sim.shatteredPrismWallIds?.length ?? 0) > 0,
      seekerTargetPos,
      boreCapsule,
      ...(scatterState ? { scatterState } : {}),
      preImpactCritters,
      impactReleased: gadgetId === "quake_club",
      deferredEvents: [],
      deferredEventsFlushed: false,
    };

    if (gadgetId === "quake_club") {
      this.svc.vfx.spawnWindShotgunBlast(origin, aimDir, GALE_SCATTER_REACH);
      this.svc.cameraRig.triggerShake(0.32, 0.22);
      this.svc.cameraRig.triggerFovKick(4.2, 0.22);
      if (shooterId !== localId) {
        this.svc.cameraRig.setShotCamActive(true, aimDir);
      }
    } else {
      this.svc.vfx.spawnExplosion(origin, 0.48, false);
      if (shooterId === localId || GADGET_CATALOG[gadgetId].isOverdrive) {
        this.svc.cameraRig.triggerFovKick(
          GADGET_CATALOG[gadgetId].isOverdrive ? 7.0 : 3.2,
          0.24,
        );
      }
      this.svc.cameraRig.setShotCamActive(true, aimDir);
    }
  }

  public advance(
    dtSec: number,
    rawDtSec: number,
    state: MatchState,
  ): Vec3 | null {
    const pb = this.playback;
    if (!pb) {
      return null;
    }

    if ((pb.hitStopSec ?? 0) > 0) {
      pb.hitStopSec = Math.max(0, (pb.hitStopSec ?? 0) - rawDtSec);
    } else {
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
        this.svc.cameraRig.triggerShake(0.18, 0.14);
        const nowMs = performance.now();
        if (nowMs - cap.lastGrindMs >= 70) {
          cap.lastGrindMs = nowMs;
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
        }
        this.svc.vfx.setProjectileVisual(
          currentPos,
          this.svc.getGadgetColor("spore_burst"),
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
          this.svc.vfx.setProjectileVisual(null);
          this.svc.vfx.spawnScatterSplit(scatter.splitOrigin);
          this.svc.audio.playScatterSplit(scatter.splitOrigin);
          this.svc.cameraRig.triggerShake(0.24, 0.16);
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
        this.svc.getGadgetColor(pb.gadgetId),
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

    if (!inFlight && !pb.splashesDone) {
      pb.splashesDone = true;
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
      if (pb.impacts.length === 0 && !pb.isPrismIntercept) {
        const lastPt = pb.path[pb.path.length - 1];
        if (lastPt && lastPt.y <= state.waterLevel + 0.35) {
          this.svc.vfx.spawnSplash({
            x: lastPt.x,
            y: state.waterLevel,
            z: lastPt.z,
          });
          this.svc.audio.playSplash({ x: lastPt.x, y: state.waterLevel, z: lastPt.z });
          this.svc.cameraRig.triggerShake(0.22, 0.2);
        }
      }
      this.emitHitPopups(pb, state);
      this.announceShotOutcome(pb, state);
      for (const dp of pb.drownedPositions) {
        this.svc.vfx.spawnSplash({ x: dp.x, y: state.waterLevel, z: dp.z });
        this.svc.audio.playSplash({ x: dp.x, y: state.waterLevel, z: dp.z });
      }
    }

    if (shouldCompleteShotPlayback(pb, state.phase)) {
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
      if (localId && pb.hits?.some((h) => h.critterId === localId)) {
        const localC = state.critters.find((c) => c.id === localId);
        if (localC) {
          this.svc.syncLocalPosAfterHit(localC.position);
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
    const weaponName = GADGET_CATALOG[pb.gadgetId].name;

    const selfHit = hits.find((h) => h.critterId === pb.shooterId) ?? null;
    const nonSelfHits = hits.filter((h) => h.critterId !== pb.shooterId);

    if (selfHit?.knockedOut) {
      this.svc.audio.playSadTrombone();
      this.svc.announcer.announce("self_ko", {
        actor: shooterName,
        weapon: weaponName,
        gadgetId: pb.gadgetId,
        damage: selfHit.damage,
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

    if (
      hits.length === 0 &&
      !pb.isPrismIntercept &&
      !pb.barrelTriggered &&
      GADGET_CATALOG[pb.gadgetId].turnEnding
    ) {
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
    if (pb.hitsPopupsDone) {
      return;
    }
    if (!pb.hits || pb.hits.length === 0) {
      return;
    }
    pb.hitsPopupsDone = true;
    if (pb.hits.some((h) => h.knockedOut)) {
      this.svc.audio.playStinger("ko");
      if (pb.isFinalKo && !pb.chipcamTriggered) {
        pb.chipcamTriggered = true;
        pb.holdAfterSec = Math.max(pb.holdAfterSec, 1.25);
        this.svc.chipcam.triggerSlowMo(1.55, 0.32);
        this.svc.hud.setChipcamActive(true);
      }
    }
    const localPlayerId = this.svc.getLocalPlayerId();
    const shooterName =
      state.critters.find((c) => c.id === pb.shooterId)?.name ?? "Contender";
    const weaponName = GADGET_CATALOG[pb.gadgetId].name;

    if (localPlayerId && pb.shooterId === localPlayerId) {
      const enemyHits = pb.hits.filter((h) => h.critterId !== pb.shooterId);
      if (enemyHits.length > 0) {
        const anyEnemyKo = enemyHits.some((h) => h.knockedOut);
        let maxEnemyDmg = 0;
        let anyShield = false;
        for (const h of enemyHits) {
          if (h.damage > maxEnemyDmg) maxEnemyDmg = h.damage;
          if (h.shieldAbsorbed) anyShield = true;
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
        } else if (anyShield) {
          this.svc.hud.triggerHitmarker("shield", "SHIELD");
          this.svc.audio.playHitConfirm("shield");
        }

        const directEnemyHit = enemyHits.find(
          (h) => h.directHit === true && h.damage > 0 && !h.shieldAbsorbed,
        );
        if (directEnemyHit) {
          this.svc.audio.playDirectHit();
          this.svc.hud.showToast(
            directEnemyHit.perfectLaunch
              ? "★ PERFECT DIRECT HIT!"
              : "DIRECT HIT!",
            "success",
          );
        }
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
      const firstDamageHit = pb.hits.find(
        (h) => h.damage > 0 && !h.shieldAbsorbed,
      );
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

    for (const hit of pb.hits) {
      const rig = this.svc.rigSync.get(hit.critterId);
      const targetCritter = state.critters.find((c) => c.id === hit.critterId);
      const targetName = targetCritter?.name ?? "Rival";
      const anchor = resolveHitAnchor(hit);
      if (hit.shieldAbsorbed) {
        this.svc.spawnWorldPopup(anchor, "SHIELD!", "shield");
        this.svc.hud.pushCombatFeed(
          `${targetName} Aegis blocked ${shooterName}`,
          "info",
        );
      } else if (hit.damage > 0) {
        const hitIntensity = Math.min(1.5, 0.65 + hit.damage / 65);
        rig?.triggerHitFlash(hitIntensity);
        if (localPlayerId && hit.critterId === localPlayerId) {
          this.svc.hud.triggerDamageVignette(
            Math.min(1, 0.55 + hit.damage / 90),
          );
        }
        this.svc.spawnWorldPopup(
          anchor,
          hit.openingGuarded
            ? `-${Math.round(hit.damage)} GUARD`
            : `-${Math.round(hit.damage)}`,
          hit.openingGuarded ? "shield" : "damage",
        );
        if (hit.knockedOut) {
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
            `${shooterName} → ${targetName} (-${Math.round(hit.damage)}${hit.openingGuarded ? " GUARD" : ""})`,
            "damage",
          );
        }
      } else if (hit.knockedOut) {
        this.svc.hud.pushCombatFeed(
          hit.critterId === pb.shooterId
            ? `${shooterName} self-KO'd!`
            : `${shooterName} KO'd ${targetName}`,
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

    if (pb.isPrismIntercept && imp.carveOp === null && imp.baseDamage === 0) {
      this.releaseImpactFreeze(pb, state);
      this.svc.vfx.spawnPrismShatter(imp.position);
      this.svc.audio.playMutationChime();
      this.svc.cameraRig.triggerShake(0.35, 0.22);
      this.svc.spawnWorldPopup(
        { x: imp.position.x, y: imp.position.y + 1.2, z: imp.position.z },
        "SHIELD BLOCKED!",
        "shield",
      );
      this.svc.hud.showToast("Prism Wall intercepted & shattered!", "info");
      return;
    }

    if (isFinalScheduledImpact) {
      this.svc.flushPendingCarves(
        state,
        pb.boreCapsule?.slicedCount === 6 ? pb.boreCapsule : null,
      );
    }

    if (pb.gadgetId === "quake_club") {
      this.svc.cameraRig.triggerShake(0.18, 0.16);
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
      this.svc.cameraRig.triggerFovKick(
        imp.impactKind === "nuke" ? 10.5 : 6.4,
        imp.impactKind === "nuke" ? 0.5 : 0.32,
      );
      this.svc.triggerPostImpactPulse?.(
        imp.impactKind === "nuke"
          ? 1.25
          : imp.impactKind === "singularity"
            ? 0.95
            : 0.78,
      );
      if (!pb.superPopupShown && superLabel) {
        pb.superPopupShown = true;
        this.svc.spawnWorldPopup(
          { x: imp.position.x, y: imp.position.y + 2.1, z: imp.position.z },
          superLabel,
          "event",
        );
      }
      pb.hitStopSec = Math.max(
        pb.hitStopSec ?? 0,
        imp.impactKind === "nuke" ? 0.09 : 0.06,
      );
      if (isFinalScheduledImpact) {
        this.emitHitPopups(pb, state);
      }
      return;
    }

    this.svc.vfx.spawnExplosion(imp.position, blastRadius, Boolean(imp.isPull));
    this.svc.audio.playExplosion(blastRadius, imp.position);
    this.svc.onVisualSoundCue?.("Explosion", imp.position);
    this.svc.cameraRig.triggerShake(
      Math.min(1.15, 0.25 + blastRadius * 0.22),
      0.34,
    );
    if (blastRadius >= 1.4) {
      this.svc.cameraRig.triggerFovKick(
        Math.min(6.2, blastRadius * 1.85),
        0.25,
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
