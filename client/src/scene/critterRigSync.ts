import * as THREE from "three";
import type {
  CritterState,
  GadgetId,
  MatchState,
  SdfWorld,
  Vec3,
} from "@critter/shared";
import { findDropShadowGroundY } from "../game/localMovementController.js";
import type { CameraMode } from "../game/cameraRig.js";
import {
  resolveCritterVisualState,
  type ShotVisualFreezeState,
} from "../game/shotVisualFreeze.js";
import { CritterRig } from "./critterMesh.js";
import type { DroneBeaconInput } from "./vfx.js";

interface DropShadowCacheEntry {
  worldKey: string;
  carveCount: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  groundY: number | null;
}

interface KnockbackArcState {
  path: Vec3[];
  durationSec: number;
  elapsedSec: number;
  bounced: boolean;
  bounceTriggered: boolean;
  drowned: boolean;
  onBounce?: (pos: Vec3) => void;
  onLanding?: (pos: Vec3, drowned: boolean) => void;
}

export interface CritterRigFrameParams {
  dtSec: number;
  state: MatchState;
  world: SdfWorld;
  worldKey: string;
  appliedCarveCount: number;
  localId: string | null;
  canMove: boolean;
  effectiveCamMode: CameraMode;
  trackedCritterId?: string | null;
  shotPlayback: ShotVisualFreezeState | null;
  activeGlidePositions: ReadonlyMap<string, Vec3>;
  localPos: THREE.Vector3;
  localVelY: number;
  localMoveStamina: number;
  moveForward: number;
  moveRight: number;
  moveYaw: number;
  movePitch: number;
  aimPower: number;
  chargePower: number;
  charging: boolean;
  inSweetSpot?: boolean;
  distanceAdjustDir: -1 | 0 | 1;
  selectedGadget: GadgetId;
  gadgetColor: number;
  localForgeTier?: number;
  outLivePositions: Map<string, Vec3>;
  outDroneBeacons: DroneBeaconInput[];
}

/**
 * Manages CritterRig lifecycle, snapshot sync, per-frame smooth interpolation,
 * cached ground drop-shadow projections, and mutation/charge visuals.
 */
export class CritterRigSync {
  public readonly root = new THREE.Group();
  public readonly rigs = new Map<string, CritterRig>();
  private readonly dropShadowCache = new Map<string, DropShadowCacheEntry>();
  private readonly lastMutationSig = new Map<string, string>();
  private readonly lastHpSig = new Map<string, string>();
  private readonly knockbackArcs = new Map<string, KnockbackArcState>();

  public constructor() {
    this.root.name = "critter_rigs";
  }

  /** Start a visual parabolic knockback tumble arc over authoritative waypoints. */
  public startKnockbackArc(
    critterId: string,
    path: readonly Vec3[],
    durationSec: number,
    opts?: {
      bounced?: boolean;
      drowned?: boolean;
      onBounce?: (pos: Vec3) => void;
      onLanding?: (pos: Vec3, drowned: boolean) => void;
    },
  ): void {
    if (path.length < 2) {
      return;
    }
    this.knockbackArcs.set(critterId, {
      path: path.map((pt) => ({ ...pt })),
      durationSec: Math.max(0.18, durationSec),
      elapsedSec: 0,
      bounced: opts?.bounced === true,
      bounceTriggered: false,
      drowned: opts?.drowned === true,
      ...(opts?.onBounce ? { onBounce: opts.onBounce } : {}),
      ...(opts?.onLanding ? { onLanding: opts.onLanding } : {}),
    });
  }

  /** Return true while a critter rig is actively flying along a knockback arc. */
  public hasActiveKnockbackArc(critterId: string): boolean {
    return this.knockbackArcs.has(critterId);
  }

  /** Return the current world position of an actively tumbling critter (for Shot Cam tracking). */
  public getActiveArcPosition(critterId: string): Vec3 | null {
    const rig = this.rigs.get(critterId);
    if (!rig || !this.knockbackArcs.has(critterId)) {
      return null;
    }
    return {
      x: rig.root.position.x,
      y: rig.root.position.y,
      z: rig.root.position.z,
    };
  }

  public get(id: string): CritterRig | undefined {
    return this.rigs.get(id);
  }

  public getLivePosition(critter: CritterState): Vec3 {
    const rig = this.rigs.get(critter.id);
    return rig
      ? {
          x: rig.root.position.x,
          y: rig.root.position.y,
          z: rig.root.position.z,
        }
      : critter.position;
  }

  public collectLivePositions(): Map<string, Vec3> {
    const positions = new Map<string, Vec3>();
    for (const [id, rig] of this.rigs.entries()) {
      positions.set(id, {
        x: rig.root.position.x,
        y: rig.root.position.y,
        z: rig.root.position.z,
      });
    }
    return positions;
  }

  public setRig(id: string, rig: CritterRig): void {
    const existing = this.rigs.get(id);
    if (existing) {
      this.root.remove(existing.root);
      existing.dispose();
    }
    this.root.add(rig.root);
    this.rigs.set(id, rig);
    this.dropShadowCache.delete(id);
    this.lastMutationSig.delete(id);
    this.lastHpSig.delete(id);
  }

  public syncFromState(
    state: MatchState,
    shotPlayback: ShotVisualFreezeState | null,
  ): void {
    const activeIds = new Set<string>();
    for (const c of state.critters) {
      activeIds.add(c.id);
      let rig = this.rigs.get(c.id);
      if (!rig || rig.species !== c.species) {
        if (rig) {
          this.root.remove(rig.root);
          rig.dispose();
        }
        rig = new CritterRig(c.species, c.color, c.name);
        rig.root.position.set(c.position.x, c.position.y, c.position.z);
        rig.root.rotation.y = c.yaw;
        this.root.add(rig.root);
        this.rigs.set(c.id, rig);
        this.dropShadowCache.delete(c.id);
        this.lastMutationSig.delete(c.id);
        this.lastHpSig.delete(c.id);
      }
      const visual = resolveCritterVisualState(c, shotPlayback);
      this.applyHpIfChanged(c.id, rig, visual.hp, visual.maxHp, visual.alive);
      this.applyMutationsIfChanged(c.id, rig, c.equipped, c.apex);
    }

    for (const [id, rig] of this.rigs.entries()) {
      if (!activeIds.has(id)) {
        this.root.remove(rig.root);
        rig.dispose();
        this.rigs.delete(id);
        this.dropShadowCache.delete(id);
        this.lastMutationSig.delete(id);
        this.lastHpSig.delete(id);
      }
    }
  }

  public updateFrame(params: CritterRigFrameParams): void {
    const {
      dtSec,
      state,
      world,
      worldKey,
      appliedCarveCount,
      localId,
      canMove,
      effectiveCamMode,
      shotPlayback,
      activeGlidePositions,
      localPos,
      localVelY,
      localMoveStamina,
      moveForward,
      moveRight,
      moveYaw,
      movePitch,
      aimPower,
      chargePower,
      charging,
      distanceAdjustDir,
      selectedGadget,
      gadgetColor,
      outLivePositions,
      outDroneBeacons,
    } = params;

    outLivePositions.clear();
    outDroneBeacons.length = 0;

    for (const c of state.critters) {
      const rig = this.rigs.get(c.id);
      if (!rig) continue;

      const visual = resolveCritterVisualState(c, shotPlayback);
      const isLocalControlled = canMove && c.id === localId;
      const glidePos = activeGlidePositions.get(c.id);
      const activeArc = this.knockbackArcs.get(c.id);
      let moving = false;
      let vy = 0;

      if (visual.frozen) {
        rig.root.position.set(
          visual.position.x,
          visual.position.y,
          visual.position.z,
        );
        rig.root.rotation.x = 0;
        rig.root.rotation.y = c.yaw;
        rig.root.rotation.z = 0;
      } else if (activeArc) {
        const safeDt = Math.max(0.001, Math.min(dtSec, 0.1));
        activeArc.elapsedSec += safeDt;
        const t = Math.min(1, activeArc.elapsedSec / activeArc.durationSec);
        const lastIdx = activeArc.path.length - 1;
        const fIdx = t * lastIdx;
        const i0 = Math.floor(fIdx);
        const i1 = Math.min(lastIdx, i0 + 1);
        const frac = fIdx - i0;
        const p0 = activeArc.path[i0];
        const p1 = activeArc.path[i1];
        if (!p0 || !p1) {
          this.knockbackArcs.delete(c.id);
          continue;
        }
        const ax = p0.x + (p1.x - p0.x) * frac;
        const ay = p0.y + (p1.y - p0.y) * frac;
        const az = p0.z + (p1.z - p0.z) * frac;
        const prevY = rig.root.position.y;
        rig.root.position.set(ax, ay, az);
        rig.root.rotation.x += safeDt * 11.0;
        rig.root.rotation.z += safeDt * 7.5;
        moving = true;
        vy = (ay - prevY) / Math.max(0.016, safeDt);
        if (activeArc.bounced && !activeArc.bounceTriggered && t >= 0.45) {
          activeArc.bounceTriggered = true;
          activeArc.onBounce?.({ x: ax, y: ay, z: az });
        }
        if (t >= 1) {
          const endPt = activeArc.path[lastIdx] ?? p1;
          rig.root.position.set(endPt.x, endPt.y, endPt.z);
          rig.root.rotation.x = 0;
          rig.root.rotation.z = 0;
          this.knockbackArcs.delete(c.id);
          activeArc.onLanding?.({ ...endPt }, activeArc.drowned);
        }
      } else if (glidePos) {
        const prevX = rig.root.position.x;
        const prevY = rig.root.position.y;
        const prevZ = rig.root.position.z;
        rig.root.position.set(glidePos.x, glidePos.y, glidePos.z);
        rig.root.rotation.y = isLocalControlled ? moveYaw : c.yaw;
        moving =
          Math.hypot(glidePos.x - prevX, glidePos.z - prevZ) > 0.005 ||
          Math.abs(glidePos.y - prevY) > 0.005;
        vy = (glidePos.y - prevY) / Math.max(0.016, dtSec);
        rig.root.rotation.x = 0;
        rig.root.rotation.z = 0;
      } else if (isLocalControlled) {
        rig.root.position.copy(localPos);
        rig.root.rotation.x = 0;
        rig.root.rotation.y = moveYaw;
        rig.root.rotation.z = 0;
        moving = localMoveStamina > 0 && (moveForward !== 0 || moveRight !== 0);
        vy = localVelY;
      } else {
        rig.root.rotation.x = 0;
        rig.root.rotation.z = 0;
        const safeDt = Math.max(0.001, Math.min(dtSec, 0.1));
        const lerpAlpha = 1 - Math.exp(-14 * safeDt);
        const dx = c.position.x - rig.root.position.x;
        const dy = c.position.y - rig.root.position.y;
        const dz = c.position.z - rig.root.position.z;
        const stepX = dx * lerpAlpha;
        const stepY = dy * lerpAlpha;
        const stepZ = dz * lerpAlpha;
        moving = Math.hypot(dx, dz) > 0.04;
        // Use actual applied vertical displacement rather than un-lerped full dy gap
        // so minor snapshot corrections never falsely trigger airborne jump clips
        vy = Math.abs(dy) > 0.03 ? stepY / Math.max(0.016, safeDt) : 0;
        rig.root.position.x += stepX;
        rig.root.position.y += stepY;
        rig.root.position.z += stepZ;
        // Smooth shortest-angle yaw damping for bots & remote players
        const yawAlpha = 1 - Math.exp(-16 * safeDt);
        let yawDelta = (c.yaw - rig.root.rotation.y) % (Math.PI * 2);
        if (yawDelta > Math.PI) yawDelta -= Math.PI * 2;
        if (yawDelta < -Math.PI) yawDelta += Math.PI * 2;
        rig.root.rotation.y += yawDelta * yawAlpha;
      }

      if (visual.alive) {
        const livePos: Vec3 = {
          x: rig.root.position.x,
          y: rig.root.position.y,
          z: rig.root.position.z,
        };
        outLivePositions.set(c.id, livePos);
        outDroneBeacons.push({
          id: c.id,
          position: livePos,
          color: c.color,
          isLocal: localId !== null && c.id === localId,
          isActiveTurn: c.id === state.activePlayerId,
        });
      }

      this.applyHpIfChanged(c.id, rig, visual.hp, visual.maxHp, visual.alive);
      const has2dFloatingTags =
        effectiveCamMode === "tabletop" ||
        effectiveCamMode === "spectator_drone";
      rig.setNameplateVisible(!has2dFloatingTags);
      rig.root.visible = rig.isVisuallyActive();

      if (rig.root.visible) {
        const qx = Math.round(rig.root.position.x * 50);
        const qy = Math.round(rig.root.position.y * 50);
        const qz = Math.round(rig.root.position.z * 50);
        const qw = Math.round(state.waterLevel * 50);
        const cachedShadow = this.dropShadowCache.get(c.id);
        let shadowGroundY: number | null;
        if (
          cachedShadow &&
          cachedShadow.worldKey === worldKey &&
          cachedShadow.carveCount === appliedCarveCount &&
          cachedShadow.qx === qx &&
          cachedShadow.qy === qy &&
          cachedShadow.qz === qz &&
          cachedShadow.qw === qw
        ) {
          shadowGroundY = cachedShadow.groundY;
        } else {
          shadowGroundY = findDropShadowGroundY(
            world,
            rig.root.position.x,
            rig.root.position.z,
            rig.root.position.y,
            state.waterLevel,
            state.bridges,
            state.watchtowers,
          );
          if (cachedShadow) {
            cachedShadow.worldKey = worldKey;
            cachedShadow.carveCount = appliedCarveCount;
            cachedShadow.qx = qx;
            cachedShadow.qy = qy;
            cachedShadow.qz = qz;
            cachedShadow.qw = qw;
            cachedShadow.groundY = shadowGroundY;
          } else {
            this.dropShadowCache.set(c.id, {
              worldKey,
              carveCount: appliedCarveCount,
              qx,
              qy,
              qz,
              qw,
              groundY: shadowGroundY,
            });
          }
        }
        rig.updateDropShadow(shadowGroundY);
      }

      this.applyMutationsIfChanged(c.id, rig, c.equipped, c.apex);

      const aimPitch = isLocalControlled ? movePitch : c.pitch;
      const isRigActive =
        c.id === state.activePlayerId && state.phase === "ACTIVE";
      if (typeof rig.setForgeTierVisual === "function") {
        rig.setForgeTierVisual(isLocalControlled ? (params.localForgeTier ?? 1) : 1);
      }
      if (isRigActive && visual.alive) {
        if (isLocalControlled) {
          rig.setEquippedGadget(selectedGadget);
          const isStretching = charging || distanceAdjustDir !== 0;
          const activePower =
            distanceAdjustDir !== 0 ? aimPower : charging ? chargePower : 0;
          const glowLevel =
            distanceAdjustDir !== 0
              ? 0.5 + aimPower * 0.5
              : charging
                ? 0.45 + chargePower * 0.55
                : 0.24;
          const isSweetSpot = Boolean(charging && params.inSweetSpot);
          const activeGlowColor = isSweetSpot ? 0xfde047 : gadgetColor;
          rig.setChargeGlow(isSweetSpot ? 1.0 : glowLevel, activeGlowColor);
          rig.setChargeState(isStretching, activePower, activeGlowColor);
        } else {
          rig.setChargeGlow(0.46, 0xff9d38);
          rig.setChargeState(false, 0, 0xff9d38);
        }
      } else {
        rig.setChargeGlow(0);
        rig.setChargeState(false, 0);
      }
      rig.updateAnimation(
        dtSec,
        moving,
        vy,
        c.id === state.activePlayerId,
        aimPitch,
      );
    }
  }

  public clear(): void {
    for (const rig of this.rigs.values()) {
      this.root.remove(rig.root);
      rig.dispose();
    }
    this.rigs.clear();
    this.dropShadowCache.clear();
    this.lastMutationSig.clear();
    this.lastHpSig.clear();
    this.knockbackArcs.clear();
  }

  private applyHpIfChanged(
    id: string,
    rig: CritterRig,
    hp: number,
    maxHp: number,
    alive: boolean,
  ): void {
    const sig = `${Math.round(hp)}/${Math.round(maxHp)}/${alive ? 1 : 0}`;
    if (this.lastHpSig.get(id) !== sig) {
      this.lastHpSig.set(id, sig);
      rig.setHp(hp, maxHp, alive);
    }
  }

  private applyMutationsIfChanged(
    id: string,
    rig: CritterRig,
    equipped: CritterState["equipped"],
    apex: CritterState["apex"],
  ): void {
    const sig = `${equipped.offense ?? ""}|${equipped.back ?? ""}|${equipped.legs ?? ""}|${equipped.crest ?? ""}|${apex ?? ""}`;
    if (this.lastMutationSig.get(id) !== sig) {
      this.lastMutationSig.set(id, sig);
      rig.applyMutations(equipped, apex);
    }
  }
}
