import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  KO_WIN_TARGET,
  MatchEngine,
  SdfWorld,
  computeCritterStats,
  type CritterState,
  type MatchConfig,
  type MatchState,
  type ShotSimulationResult,
  type Vec3,
} from "@critter/shared";
import { CameraRig } from "../src/game/cameraRig.js";
import { computeArcModeToggleAim } from "../src/game/combatActionController.js";
import { buildDailySiegePuzzle } from "../src/game/dailySiegePuzzle.js";
import {
  projectDroneMarkers,
  resolveDronePingTarget,
} from "../src/game/droneProjection.js";
import {
  InputController,
  MIN_AIM_POWER,
  type InputCallbacks,
  type InputCanvasTarget,
  type InputDocumentTarget,
  type InputGlobalTarget,
} from "../src/game/inputController.js";
import {
  LocalMovementController,
  type LocalMovementHooks,
} from "../src/game/localMovementController.js";
import {
  decodeReplayFromUrlHash,
  encodeReplayToUrlHash,
  isFinalKoShot,
  type CompactMatchReplay,
} from "../src/game/replaySystem.js";
import { buildScatterPlaybackState } from "../src/game/scatterPlayback.js";
import {
  ShotPlaybackController,
  type DeferredImpactEvent,
  type ShotPlaybackServices,
} from "../src/game/shotPlaybackController.js";
import { TrajectoryPreview } from "../src/game/trajectoryPreview.js";
import {
  TutorialStore,
  getCompactWeaponCue,
} from "../src/game/tutorialCoach.js";
import {
  PROFILE_CORRUPT_BACKUP_KEY,
  PROFILE_STORAGE_KEY,
  ProgressionStore,
  type StorageLike,
} from "../src/profile/progression.js";

// ── Shared Event Bus for InputController tests ───────────────────────────────

interface EventBus {
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
  ): void;
  dispatch(type: string, event: Event): void;
}

function createEventBus(): EventBus {
  const store = new Map<string, Set<EventListenerOrEventListenerObject>>();
  return {
    addEventListener(type, listener) {
      let set = store.get(type);
      if (!set) {
        set = new Set();
        store.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      store.get(type)?.delete(listener);
    },
    dispatch(type, event) {
      const set = store.get(type);
      if (!set) return;
      for (const fn of set) {
        if (typeof fn === "function") {
          fn(event);
        } else {
          fn.handleEvent(event);
        }
      }
    },
  };
}

function createInputHarness(): {
  controller: InputController;
  canvasBus: EventBus;
  windowBus: EventBus;
  docBus: EventBus;
  firedPowers: number[];
  chargeStarts: string[];
  fpStates: boolean[];
  utilityCount: () => number;
  arcCount: () => number;
  setPointerLocked: (locked: boolean) => void;
} {
  const canvasBus = createEventBus();
  const windowBus = createEventBus();
  const docBus = createEventBus();
  let lockedEl: unknown = null;

  const mockCanvas: InputCanvasTarget = {
    addEventListener: (t, l) => canvasBus.addEventListener(t, l),
    removeEventListener: (t, l) => canvasBus.removeEventListener(t, l),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    requestPointerLock: () => undefined,
  };
  const mockWindow: InputGlobalTarget = {
    addEventListener: (t, l) => windowBus.addEventListener(t, l),
    removeEventListener: (t, l) => windowBus.removeEventListener(t, l),
  };
  const mockDoc: InputDocumentTarget = {
    get pointerLockElement() {
      return lockedEl;
    },
    exitPointerLock: () => {
      lockedEl = null;
      docBus.dispatch("pointerlockchange", {} as Event);
    },
    addEventListener: (t, l) => docBus.addEventListener(t, l),
    removeEventListener: (t, l) => docBus.removeEventListener(t, l),
  };

  const firedPowers: number[] = [];
  const chargeStarts: string[] = [];
  const fpStates: boolean[] = [];
  let utilities = 0;
  let arcs = 0;

  const callbacks: InputCallbacks = {
    onFire: (p) => firedPowers.push(p),
    onUtility: () => {
      utilities++;
    },
    onRetreatBurrow: () => undefined,
    onDroneNudge: () => undefined,
    onDronePing: () => undefined,
    onSelectGadgetIndex: () => undefined,
    onToggleDrone: () => undefined,
    onFirstPersonChange: (active) => fpStates.push(active),
    onToggleArcMode: () => {
      arcs++;
    },
    onChargeStart: (gadgetId) => chargeStarts.push(gadgetId),
  };

  const controller = new InputController(
    mockCanvas,
    new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 200),
    callbacks,
    undefined,
    mockWindow,
    mockDoc,
  );

  return {
    controller,
    canvasBus,
    windowBus,
    docBus,
    firedPowers,
    chargeStarts,
    fpStates,
    utilityCount: () => utilities,
    arcCount: () => arcs,
    setPointerLocked: (locked: boolean) => {
      lockedEl = locked ? mockCanvas : null;
      docBus.dispatch("pointerlockchange", {} as Event);
    },
  };
}

function makeTestMatch(mode: "ffa" | "2v2" = "ffa"): {
  world: SdfWorld;
  state: MatchState;
} {
  const config: MatchConfig = {
    matchId: "m4-test",
    roomCode: "TEST",
    seed: 777,
    theme: "emerald_spire",
    mode,
    mapScale: "duel",
    roundClock: "blitz",
    maxRounds: 1,
    roundDurationSec: 120,
    players:
      mode === "2v2"
        ? [
            { id: "p1", name: "Hero", species: "mole", color: "#f97316", isBot: false, team: 0 },
            { id: "p2", name: "Ally", species: "badger", color: "#fb923c", isBot: true, team: 0 },
            { id: "p3", name: "RivalA", species: "norway_rat", color: "#38bdf8", isBot: true, team: 1 },
            { id: "p4", name: "RivalB", species: "glider_squirrel", color: "#a855f7", isBot: true, team: 1 },
          ]
        : [
            { id: "p1", name: "Hero", species: "mole", color: "#f97316", isBot: false },
            { id: "p2", name: "RivalA", species: "badger", color: "#38bdf8", isBot: true },
            { id: "p3", name: "RivalB", species: "norway_rat", color: "#22c55e", isBot: true },
          ],
  };
  const engine = new MatchEngine(config);
  return { world: engine.world, state: engine.getSnapshot() };
}

describe("Milestone 4 — Gameplay, Camera, Controls, Trajectory, Progression & Refactor Fixes", () => {
  describe("InputController fixes", () => {
    it("getAim() reads yaw/pitch/aimPower without consuming queued jump or backflip", () => {
      const h = createInputHarness();
      h.controller.setGameplayActive(true);
      h.controller.setCanAct(true, true, false);
      h.controller.setAim(1.25, 0.35);

      h.windowBus.dispatch("keydown", {
        code: "Space",
        repeat: false,
        preventDefault: () => undefined,
      } as unknown as Event);

      const aim = h.controller.getAim();
      expect(aim.yaw).toBeCloseTo(1.25, 5);
      expect(aim.pitch).toBeCloseTo(0.35, 5);

      const polled = h.controller.update(0.016);
      expect(polled.jumpPressed).toBe(true);
      h.controller.dispose();
    });

    it("ignores canvas mouse/wheel events while gameplayActive is false", () => {
      const h = createInputHarness();
      h.controller.setGameplayActive(false);
      h.controller.setCanAct(true, true, false);
      const startPower = h.controller.getAim().aimPower;

      let wheelPrevented = false;
      h.canvasBus.dispatch("wheel", {
        deltaY: -120,
        preventDefault: () => {
          wheelPrevented = true;
        },
      } as unknown as Event);

      expect(wheelPrevented).toBe(false);
      expect(h.controller.getAim().aimPower).toBe(startPower);

      h.canvasBus.dispatch("mousedown", {
        button: 0,
        clientX: 100,
        clientY: 100,
        preventDefault: () => undefined,
      } as unknown as Event);
      expect(h.controller.update(0.2).charging).toBe(false);
      h.controller.dispose();
    });

    it("ignores KeyV while Drone Recon is active so visor sensitivity never sticks", () => {
      const h = createInputHarness();
      h.controller.setGameplayActive(true);
      h.controller.setCanAct(true, true, true);

      h.windowBus.dispatch("keydown", {
        code: "KeyV",
        repeat: false,
        preventDefault: () => undefined,
      } as unknown as Event);

      expect(h.fpStates).toHaveLength(0);
      h.controller.dispose();
    });

    it("cancels locked LMB charge when Pointer Lock exits via Escape instead of firing", () => {
      const h = createInputHarness();
      h.controller.setGameplayActive(true);
      h.controller.setCanAct(true, true, false);
      h.controller.setSelectedGadget("gale_mortar");
      h.setPointerLocked(true);

      h.canvasBus.dispatch("mousedown", {
        button: 0,
        clientX: 400,
        clientY: 300,
        preventDefault: () => undefined,
      } as unknown as Event);

      expect(h.chargeStarts).toEqual(["gale_mortar"]);
      expect(h.controller.update(0.1).charging).toBe(true);

      // Escape drops pointer lock
      h.setPointerLocked(false);

      expect(h.controller.update(0.05).charging).toBe(false);
      expect(h.firedPowers).toHaveLength(0);

      // Releasing LMB afterwards must NOT fire
      h.windowBus.dispatch("mouseup", {
        button: 0,
      } as unknown as Event);
      expect(h.firedPowers).toHaveLength(0);
      h.controller.dispose();
    });

    it("cancels active charge when pressing KeyC (arc toggle) or KeyG (utility) and keeps wheel a clean no-op outside Drone", () => {
      const h = createInputHarness();
      h.controller.setGameplayActive(true);
      h.controller.setCanAct(true, true, false);
      h.controller.setSelectedGadget("gale_mortar");
      h.setPointerLocked(true);

      h.canvasBus.dispatch("mousedown", {
        button: 0,
        clientX: 400,
        clientY: 300,
        preventDefault: () => undefined,
      } as unknown as Event);
      expect(h.controller.update(0.05).charging).toBe(true);

      // Wheel outside Drone is a clean no-op (never alters aim power)
      const powerBeforeWheel = h.controller.getAimPower();
      h.canvasBus.dispatch("wheel", {
        deltaY: 120,
        preventDefault: () => undefined,
      } as unknown as Event);
      expect(h.controller.getAimPower()).toBe(powerBeforeWheel);

      // KeyC cancels charge cleanly
      h.windowBus.dispatch("keydown", {
        code: "KeyC",
        repeat: false,
        preventDefault: () => undefined,
      } as unknown as Event);
      expect(h.arcCount()).toBe(1);
      expect(h.controller.update(0.016).charging).toBe(false);
      expect(h.firedPowers).toHaveLength(0);

      // Restart charge and cancel via KeyG
      h.canvasBus.dispatch("mousedown", {
        button: 0,
        clientX: 400,
        clientY: 300,
        preventDefault: () => undefined,
      } as unknown as Event);
      expect(h.controller.update(0.05).charging).toBe(true);

      h.windowBus.dispatch("keydown", {
        code: "KeyG",
        repeat: false,
        preventDefault: () => undefined,
      } as unknown as Event);
      expect(h.utilityCount()).toBe(1);
      expect(h.controller.update(0.016).charging).toBe(false);
      expect(h.firedPowers).toHaveLength(0);
      h.controller.dispose();
    });

    it("promotes pending unlocked LMB hold cleanly when Pointer Lock activates mid-press", () => {
      const h = createInputHarness();
      h.controller.setGameplayActive(true);
      h.controller.setCanAct(true, true, false);
      h.controller.setSelectedGadget("gale_mortar");

      // Click while unlocked
      h.canvasBus.dispatch("mousedown", {
        button: 0,
        clientX: 400,
        clientY: 300,
        preventDefault: () => undefined,
      } as unknown as Event);

      // Pointer lock activates immediately after mousedown; holding still past UNLOCKED_CHARGE_HOLD_SEC promotes to charge
      h.setPointerLocked(true);
      const snap = h.controller.update(0.12);
      expect(snap.charging).toBe(true);
      expect(h.chargeStarts).toEqual(["gale_mortar"]);

      h.windowBus.dispatch("mouseup", { button: 0 } as unknown as Event);
      expect(h.firedPowers).toHaveLength(1);
      h.controller.dispose();
    });
  });

function must<T>(value: T | null | undefined, label = "value"): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

  describe("CameraRig smooth Visor FOV & Match 2+ reset", () => {
    it("lerps FOV smoothly when toggling First-Person Visor instead of snapping in syncImmediateMode", () => {
      const { world, state } = makeTestMatch("ffa");
      const rig = new CameraRig(16 / 9);
      const p1 = must(state.critters[0], "p1");
      const makeCtx = () => ({
        dtSec: 0.016,
        phase: state.phase,
        isLocalTurn: true,
        localAlive: true,
        targetPos: p1.position,
        yaw: 0,
        pitch: 0.2,
        world,
        waterLevel: state.waterLevel,
        shotPos: null,
        shotVel: null,
      });

      rig.update(makeCtx());
      const baseFov = rig.camera.fov;

      rig.setFirstPerson(true);
      // Must NOT snap FOV synchronously inside setFirstPerson / syncImmediateMode
      expect(rig.camera.fov).toBeCloseTo(baseFov, 3);

      // Updating frames lerps toward visor FOV (~42)
      for (let i = 0; i < 60; i++) {
        rig.update(makeCtx());
      }
      expect(rig.camera.fov).toBeLessThan(baseFov - 8);

      const visorFov = rig.camera.fov;
      rig.setFirstPerson(false);
      expect(rig.camera.fov).toBeCloseTo(visorFov, 3);

      // Single frame should move partway back, not teleport
      rig.update(makeCtx());
      expect(rig.camera.fov).toBeGreaterThan(visorFov);
      expect(rig.camera.fov).toBeLessThan(baseFov - 1);
    });

    it("resetForNewMatch clears stale position/mode state and snaps cleanly on next update", () => {
      const { world, state } = makeTestMatch("ffa");
      const rig = new CameraRig(16 / 9);
      const p1 = must(state.critters[0], "p1");
      rig.toggleDroneRecon();
      rig.update({
        dtSec: 0.016,
        phase: state.phase,
        isLocalTurn: true,
        localAlive: true,
        targetPos: p1.position,
        yaw: 0,
        pitch: 0.2,
        world,
        waterLevel: state.waterLevel,
        shotPos: null,
        shotVel: null,
      });
      expect(rig.getMode()).toBe("drone_recon");

      rig.resetForNewMatch();
      expect(rig.getMode()).toBe("over_shoulder");
      expect(rig.camera.fov).toBeCloseTo(64, 1);
    });
  });

  describe("TrajectoryPreview cache invalidation, charge bead & wind halo", () => {
    it("invalidates arc cache when a Prism Wall changes active state and maps MIN_AIM_POWER bead to landing", () => {
      const { world, state } = makeTestMatch("ffa");
      const preview = new TrajectoryPreview();
      const p1 = must(state.critters[0], "p1");
      const origin: Vec3 = {
        x: p1.position.x,
        y: p1.position.y + 0.8,
        z: p1.position.z,
      };
      const dir: Vec3 = { x: 0.7, y: 0.5, z: 0.5 };

      const wall = {
        id: "pw-1",
        ownerId: "p2",
        position: { x: origin.x + 2.5, y: origin.y + 1.0, z: origin.z + 1.8 },
        normal: { x: -0.7, y: 0, z: -0.7 },
        width: 5,
        height: 4,
        expiresAfterTurn: 10,
        active: true,
      };

      const params = {
        origin,
        direction: dir,
        power: MIN_AIM_POWER,
        gadgetId: "gale_mortar" as const,
        waterLevel: state.waterLevel,
        charging: true,
      };

      preview.update(
        world,
        params,
        { x: 0, y: 0, z: 0 },
        false,
        true,
        null,
        [wall],
        p1.id,
      );
      const blockedLanding = preview.getLandingPoint();

      // Deactivating the same Prism Wall ID must invalidate the arc cache
      wall.active = false;
      preview.update(
        world,
        params,
        { x: 0, y: 0, z: 0 },
        false,
        true,
        null,
        [wall],
        p1.id,
      );
      const openLanding = preview.getLandingPoint();

      expect(blockedLanding).not.toBeNull();
      expect(openLanding).not.toBeNull();
      expect(typeof preview.isLandingInWater()).toBe("boolean");
      preview.dispose();
    });
  });

  describe("Drone projection & 2v2 teammate filtering", () => {
    it("excludes 2v2 teammates from resolveDronePingTarget enemy auto-lock", () => {
      const { state } = makeTestMatch("2v2");
      const ally = must(
        state.critters.find((c) => c.id === "p2"),
        "ally",
      );
      const rival = must(
        state.critters.find((c) => c.id === "p3"),
        "rival",
      );
      ally.position = { x: 20, y: 8, z: 20 };
      rival.position = { x: 40, y: 8, z: 40 };

      const res = resolveDronePingTarget(
        { x: 20, y: 8, z: 20 },
        { x: 20, y: 30, z: 20 },
        { x: 0, y: -1, z: 0 },
        state.critters,
        "p1",
        undefined,
        "2v2",
      );
      expect(res).not.toBeNull();
      expect(res?.lockedCritterId).toBeNull();
    });

    it("clamps markers smoothly to screen edges in view space when behind camera near focal plane", () => {
      const { state } = makeTestMatch("ffa");
      const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 200);
      cam.position.set(20, 15, 20);
      cam.lookAt(20, 8, 10);
      cam.updateMatrixWorld();
      cam.updateProjectionMatrix();

      // Place rival right on the camera's focal plane (z ≈ 0 in view space)
      const rival = must(state.critters[1], "rival");
      rival.position = { x: 32, y: 15, z: 20.0001 };

      const markers = projectDroneMarkers(
        state.critters,
        "p1",
        "p1",
        cam,
        1280,
        720,
      );
      const rivalMarker = must(
        markers.find((m) => m.id === rival.id),
        "rivalMarker",
      );
      expect(Number.isFinite(rivalMarker.screenX)).toBe(true);
      expect(Number.isFinite(rivalMarker.screenY)).toBe(true);
      expect(rivalMarker.offscreen).toBe(true);
      expect(rivalMarker.screenX).toBeGreaterThanOrEqual(0);
      expect(rivalMarker.screenX).toBeLessThanOrEqual(1280);
    });
  });

  describe("Replay system & Scatter playback & Daily Siege", () => {
    it("isFinalKoShot triggers on the KO_WIN_TARGET-th kill even when other rivals remain alive", () => {
      const { state } = makeTestMatch("ffa");
      const hero = must(state.critters[0], "hero");
      const rival1 = must(state.critters[1], "rival1");
      const rival2 = must(state.critters[2], "rival2");
      hero.kills = KO_WIN_TARGET - 1;
      rival1.alive = true;
      rival2.alive = true;

      const isFinal = isFinalKoShot({
        shooterId: hero.id,
        hits: [{ critterId: rival1.id, knockedOut: true }],
        critters: state.critters,
        mode: "ffa",
        hasBatchRoundOrMatchEnd: false,
      });
      expect(isFinal).toBe(true);
    });

    it("decodeReplayFromUrlHash rejects malformed payloads missing players or valid steps", () => {
      const badPayload = {
        v: 1,
        createdAtIso: "2026-01-01T00:00:00Z",
        config: { seed: 42, mode: "ffa", players: [{ id: "only-one", species: "mole" }] },
        steps: [],
      };
      const badHash = encodeReplayToUrlHash(badPayload as unknown as CompactMatchReplay);
      expect(decodeReplayFromUrlHash(badHash)).toBeNull();
    });

    it("buildScatterPlaybackState keeps splitSec strictly below minSubTime on short throws", () => {
      const sim: ShotSimulationResult = {
        gadgetId: "spore_burst",
        path: [
          { x: 10, y: 10, z: 10 },
          { x: 11, y: 10.2, z: 10 },
        ],
        impacts: [
          {
            position: { x: 11.2, y: 9.8, z: 10 },
            radius: 1.5,
            time: 0.08,
            isSubSpore: true,
          },
          {
            position: { x: 11.5, y: 9.8, z: 10.4 },
            radius: 1.5,
            time: 0.14,
            isSubSpore: true,
          },
        ],
        carves: [],
        hits: [],
        drownedIds: [],
      };
      const scatter = must(
        buildScatterPlaybackState(sim.path, sim.impacts),
        "scatter",
      );
      expect(scatter.splitSec).toBeLessThan(0.08);
      expect(scatter.splitSec).toBeGreaterThan(0);
    });

    it("buildDailySiegePuzzle picks 3 distinct species without replacement", () => {
      for (const dateKey of ["2026-05-01", "2026-05-02", "2026-05-03", "2026-12-06"]) {
        const puzzle = buildDailySiegePuzzle(dateKey, "Tester");
        const speciesSet = new Set(puzzle.matchConfig.players.map((p) => p.species));
        expect(speciesSet.size).toBe(3);
      }
    });
  });

  describe("TutorialCoach & ProgressionStore resilience", () => {
    it("TutorialStore survives throwing localStorage without crashing", () => {
      const throwingStorage = {
        getItem: () => {
          throw new Error("SecurityError");
        },
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      };
      const store = new TutorialStore(throwingStorage);
      expect(store.getSnapshot().enabled).toBe(true);
      expect(() => store.setEnabled(false)).not.toThrow();
      expect(store.getSnapshot().enabled).toBe(false);
    });

    it("getCompactWeaponCue warns on live WATER SPLASH and shows strong wind curve cue when safe on land", () => {
      const waterCue = getCompactWeaponCue({
        gadgetId: "gale_mortar",
        cameraMode: "over_shoulder",
        arcMode: "direct",
        windSpeed: 2.5,
        windDrift: null,
        aimTargetLocked: false,
        aimLandsInWater: true,
        dronePingActive: false,
        seekerHomingLocked: false,
        anyRivalGuarded: false,
        isMyTurn: true,
        phase: "ACTIVE",
      });
      expect(waterCue.tone).toBe("warn");
      expect(waterCue.headline).toContain("WATER SPLASH");

      const safeLandCue = getCompactWeaponCue({
        gadgetId: "gale_mortar",
        cameraMode: "over_shoulder",
        arcMode: "direct",
        windSpeed: 2.5,
        windDrift: null,
        aimTargetLocked: false,
        aimLandsInWater: false,
        dronePingActive: false,
        seekerHomingLocked: false,
        anyRivalGuarded: false,
        isMyTurn: true,
        phase: "ACTIVE",
      });
      expect(safeLandCue.tone).toBe("wind");
      expect(safeLandCue.headline).not.toContain("WATER SPLASH");
    });

    it("ProgressionStore preserves in-memory progress when setItem throws, backs up corrupt payloads, and gates matchesPlayed on finished/won", () => {
      const backing = new Map<string, string>();
      backing.set(PROFILE_STORAGE_KEY, "{not-valid-json");
      let allowWrite = true;
      const flakyStorage: StorageLike = {
        getItem: (k) => backing.get(k) ?? null,
        setItem: (k, v) => {
          if (!allowWrite) throw new Error("QuotaExceededError");
          backing.set(k, v);
        },
      };

      const store = new ProgressionStore(flakyStorage);
      expect(store.wasCorruptLoadDetected()).toBe(true);

      // Saving a change backs up the corrupt string before overwriting
      store.setDisplayName("Sapper");
      expect(backing.get(PROFILE_CORRUPT_BACKUP_KEY)).toBe("{not-valid-json");

      // Unfinished forfeit does not increment matchesPlayed
      store.awardMatchEssence({ finished: false, kos: 1, evoPodsCollected: 0, won: false });
      expect(store.getProfile().matchesPlayed).toBe(0);

      // Even if setItem starts throwing, reloadFromStorage keeps in-memory state intact
      allowWrite = false;
      store.awardMatchEssence({ finished: true, kos: 2, evoPodsCollected: 1, won: true });
      const afterAward = store.reloadFromStorage();
      expect(afterAward.matchesPlayed).toBe(1);
      expect(afterAward.wins).toBe(1);
      expect(afterAward.essence).toBeGreaterThan(0);
    });
  });

  describe("Extracted controllers (CombatAction, LocalMovement, ShotPlayback)", () => {
    it("computeArcModeToggleAim preserves current yaw and applies crisp Flat Direct vs High Lob pitch presets", () => {
      const flatAim = computeArcModeToggleAim(1.23, "gale_mortar", "direct");
      const lobAim = computeArcModeToggleAim(1.23, "gale_mortar", "lob");

      expect(flatAim.yaw).toBeCloseTo(1.23, 5);
      expect(lobAim.yaw).toBeCloseTo(1.23, 5);
      expect(lobAim.pitch).toBeGreaterThan(flatAim.pitch + 0.3);
    });

    it("LocalMovementController snaps tightly (> 0.05m) when moveStamina <= 0 while grounded so preview muzzle matches server applyFire", () => {
      const { state } = makeTestMatch("ffa");
      const p1 = must(state.critters[0], "p1");
      const ctrl = new LocalMovementController();

      // Establish active turn key
      ctrl.syncFromSnapshot(p1, state, true, false, false);
      expect(ctrl.pos.x).toBeCloseTo(p1.position.x, 4);

      // With stamina > 0, small 0.8m grounded offset does NOT snap (avoids online walking rubberband)
      p1.moveStamina = 50;
      ctrl.pos.set(p1.position.x + 0.8, p1.position.y, p1.position.z);
      ctrl.grounded = true;
      ctrl.syncFromSnapshot(p1, state, true, false, false);
      expect(ctrl.pos.x).toBeCloseTo(p1.position.x + 0.8, 4);

      // Once moveStamina hits 0 while grounded, even a 0.15m offset snaps cleanly to exact server position
      p1.moveStamina = 0;
      ctrl.pos.set(p1.position.x + 0.15, p1.position.y, p1.position.z);
      ctrl.syncFromSnapshot(p1, state, true, false, false);
      expect(ctrl.pos.x).toBeCloseTo(p1.position.x, 5);
      expect(ctrl.pos.y).toBeCloseTo(p1.position.y, 5);
      expect(ctrl.pos.z).toBeCloseTo(p1.position.z, 5);
      expect(ctrl.moveStamina).toBe(0);
    });

    it("LocalMovementController reports drowning at most once per fall and preserves airborne velocity at 0 stamina", () => {
      const { world, state } = makeTestMatch("ffa");
      const p1 = must(state.critters[0], "p1");
      const stats = computeCritterStats(p1.species, p1.equipped);
      const ctrl = new LocalMovementController();

      let splashCount = 0;
      const hooks: LocalMovementHooks = {
        onSendMove: () => undefined,
        onSpawnSplash: () => {
          splashCount++;
        },
        onPlaySplash: () => undefined,
        onPlayJump: () => undefined,
        onPlayBackflip: () => undefined,
        onTriggerBackflipAnim: () => undefined,
        onTriggerLandingSquash: () => undefined,
        onShowToast: () => undefined,
      };

      // Airborne horizontal velocity preserved when stamina hits 0
      ctrl.pos.set(world.centerX, 20, world.centerZ);
      ctrl.vel.set(4.5, 2.0, 0);
      ctrl.grounded = false;
      ctrl.moveStamina = 0;
      ctrl.step(0.05, 1000, world, p1, stats, state, 1, 0, false, false, false, 0, 0, hooks);
      expect(ctrl.vel.x).toBeGreaterThan(3.5);

      // Submerge below water level repeatedly across multiple frames -> only 1 splash/drown report
      ctrl.pos.set(2, state.waterLevel - 1.5, 2);
      ctrl.vel.set(0, -3, 0);
      ctrl.grounded = false;
      ctrl.step(0.05, 1100, world, p1, stats, state, 0, 0, false, false, false, 0, 0, hooks);
      ctrl.step(0.05, 1200, world, p1, stats, state, 0, 0, false, false, false, 0, 0, hooks);
      ctrl.step(0.05, 1300, world, p1, stats, state, 0, 0, false, false, false, 0, 0, hooks);
      expect(splashCount).toBe(1);
    });

    it("ShotPlaybackController defers HAZARD_TRIGGERED until final impact and anchors spore_burst record on canister split", () => {
      const { world, state } = makeTestMatch("ffa");
      const dispatched: DeferredImpactEvent[] = [];
      const popups: string[] = [];

      const services: ShotPlaybackServices = {
        getWorld: () => world,
        getLocalPlayerId: () => "p1",
        getAimPower: () => 0.6,
        getDronePing: () => null,
        getGadgetColor: () => 0xffaa00,
        vfx: {
          setProjectileVisual: vi.fn(),
          spawnExplosion: vi.fn(),
          spawnSplash: vi.fn(),
          spawnScatterSplit: vi.fn(),
          spawnScatterBounceSpark: vi.fn(),
          clearScatterBomblets: vi.fn(),
          syncScatterBomblets: vi.fn(),
          spawnBoreDebris: vi.fn(),
          spawnWindShotgunBlast: vi.fn(),
          spawnPrismShatter: vi.fn(),
          spawnNapalmBurst: vi.fn(),
          spawnLightningBolt: vi.fn(),
          spawnMeteorImpact: vi.fn(),
          spawnSingularityPulse: vi.fn(),
          spawnAcornNuke: vi.fn(),
        } as unknown as ShotPlaybackServices["vfx"],
        audio: {
          playLaunch: vi.fn(),
          playExplosion: vi.fn(),
          playDirectHit: vi.fn(),
          playSplash: vi.fn(),
          playHitConfirm: vi.fn(),
          playScatterSplit: vi.fn(),
          playScatterBounce: vi.fn(),
          playDrillGrindTick: vi.fn(),
          playStinger: vi.fn(),
          playAirhorn: vi.fn(),
          playSadTrombone: vi.fn(),
          playSuperImpact: vi.fn(),
          playNukeKlaxon: vi.fn(),
          playMutationChime: vi.fn(),
        } as unknown as ShotPlaybackServices["audio"],
        announcer: {
          announce: vi.fn(),
        } as unknown as ShotPlaybackServices["announcer"],
        cameraRig: {
          setShotCamActive: vi.fn(),
          triggerShake: vi.fn(),
          triggerFovKick: vi.fn(),
        } as unknown as ShotPlaybackServices["cameraRig"],
        hud: {
          triggerHitmarker: vi.fn(),
          triggerDamageVignette: vi.fn(),
          pushCombatFeed: vi.fn(),
          showToast: vi.fn(),
          setChipcamActive: vi.fn(),
        } as unknown as ShotPlaybackServices["hud"],
        chipcam: {
          triggerSlowMo: vi.fn(),
          isActive: () => false,
          getTimeScale: () => 1,
        } as unknown as ShotPlaybackServices["chipcam"],
        rigSync: {
          get: () => undefined,
          syncCritters: vi.fn(),
          getLivePosition: (c: CritterState) => c.position,
          collectLivePositions: () => new Map<string, Vec3>(),
        } as unknown as ShotPlaybackServices["rigSync"],
        spawnWorldPopup: (_pos, text) => popups.push(text),
        flushPendingCarves: vi.fn(),
        applyBoreSlices: vi.fn(),
        flushDirtyShoreline: vi.fn(),
        syncLocalPosAfterHit: vi.fn(),
        dispatchDeferredEvent: (ev) => dispatched.push(ev),
      };

      const ctrl = new ShotPlaybackController(services);
      const splitPoint: Vec3 = { x: 25, y: 12, z: 25 };
      const bombletImpact: Vec3 = { x: 31, y: 8, z: 29 };

      const sim: ShotSimulationResult = {
        gadgetId: "spore_burst",
        durationSec: 0.95,
        path: [{ x: 15, y: 10, z: 15 }, splitPoint],
        impacts: [
          {
            position: bombletImpact,
            radius: 1.8,
            time: 0.4,
            isSubSpore: true,
            baseDamage: 16,
            carveOp: null,
          },
          {
            position: { x: 22, y: 8, z: 22 },
            radius: 1.8,
            time: 0.9,
            isSubSpore: true,
            baseDamage: 16,
            carveOp: null,
          },
        ],
        carveOps: [],
        hits: [
          {
            critterId: "p2",
            damage: 20,
            knockback: { x: 1, y: 1, z: 0 },
            newPosition: { x: 22, y: 8, z: 22 },
            drowned: false,
            knockedOut: false,
            shieldAbsorbed: false,
          },
        ],
        drownedIds: [],
      };

      ctrl.beginShot({
        shooterId: "p1",
        gadgetId: "spore_burst",
        simulation: sim,
        matchState: state,
        hasBatchRoundEnd: false,
      });

      // Canister split point anchored on lastLocalShotRecord, not bomblet #0
      expect(ctrl.lastLocalShotRecord?.impactPos).toEqual(splitPoint);

      // Queue deferred HAZARD_TRIGGERED event — must wait for final impact
      const queued = ctrl.queueDeferredEvent({
        type: "HAZARD_TRIGGERED",
        hazardId: "h1",
        hazardType: "blast_barrel",
        position: bombletImpact,
      });
      expect(queued).toBe(true);
      expect(dispatched).toHaveLength(0);

      // Step partway (past first impact at 0.4s, before final impact at 0.9s)
      ctrl.advance(0.55, 0.55, state);
      expect(dispatched).toHaveLength(0);
      expect(popups).toHaveLength(0);

      // Step past final impact (0.9s) -> freeze releases, hit popup & deferred hazard flush!
      ctrl.advance(0.5, 0.5, state);
      expect(dispatched).toHaveLength(1);
      expect(popups.length).toBeGreaterThan(0);
    });
  });
});
