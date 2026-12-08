import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  GALE_SCATTER_CONE_MIN_DOT,
  GALE_SCATTER_REACH,
  SdfWorld,
  type EvoPodState,
  type TurnPhase,
  type Vec3,
} from "@critter/shared";
import { CameraRig, type CameraUpdateContext } from "../src/game/cameraRig.js";
import {
  InputController,
  type InputCallbacks,
  type InputCanvasTarget,
  type InputDocumentTarget,
  type InputGlobalTarget,
} from "../src/game/inputController.js";
import { TrajectoryPreview } from "../src/game/trajectoryPreview.js";
import { SynthAudio } from "../src/audio/synthAudio.js";

function makeContext(
  world: SdfWorld,
  overrides: Partial<CameraUpdateContext> = {},
): CameraUpdateContext {
  return {
    targetPos: { x: 12, y: 10, z: 12 },
    yaw: 0,
    pitch: 0,
    phase: "ACTIVE" as TurnPhase,
    localAlive: true,
    shotPos: null,
    world,
    dtSec: 0.05,
    ...overrides,
  };
}

describe("CameraRig", () => {
  it("defaults to tabletop with smart critter-focused framing, orbits & zooms smoothly, clamps pitch/zoom, toggles overview zoom, and exposes camera-relative moveReferenceYaw", () => {
    const world = new SdfWorld(101, "emerald_spire", "duel");
    const rig = new CameraRig(16 / 9);

    expect(rig.getMode()).toBe("tabletop");
    expect(rig.camera.fov).toBeCloseTo(64, 1);
    expect(rig.getZoomNormalized()).toBeCloseTo(0.34, 3);

    const critterPos: Vec3 = { x: 14, y: 10, z: 16 };
    rig.orientTabletopBehind(0.5);
    expect(rig.getTabletopYaw()).toBeCloseTo(0.5 + Math.PI + 0.3, 4);
    expect(rig.getMoveReferenceYaw()).toBeCloseTo(rig.getTabletopYaw() + Math.PI, 4);

    rig.update(makeContext(world, { targetPos: critterPos, yaw: 0.5, pitch: 0.32 }));
    const defaultPos = rig.camera.position.clone();
    expect(defaultPos.y).toBeGreaterThan(critterPos.y + 6);

    // Orbit pitch clamps tightly into [0.32..1.28] and zoom clamps into [0..1]
    rig.orbitTabletop(0.65, 5.0, -500);
    expect(rig.getTabletopPitch()).toBeCloseTo(1.28, 4);
    expect(rig.getZoomNormalized()).toBe(0);

    rig.orbitTabletop(-0.2, -5.0, 500);
    expect(rig.getTabletopPitch()).toBeCloseTo(0.32, 4);
    expect(rig.getZoomNormalized()).toBe(1);

    // toggleOverviewZoom toggles cleanly between Combat Zoom (0.34) and Full-Island Overview (0.86) without leaving tabletop
    rig.toggleOverviewZoom();
    expect(rig.getZoomNormalized()).toBeCloseTo(0.34, 3);
    expect(rig.getMode()).toBe("tabletop");
    rig.toggleOverviewZoom();
    expect(rig.getZoomNormalized()).toBeCloseTo(0.86, 3);
    expect(rig.getMode()).toBe("tabletop");

    for (let i = 0; i < 40; i++) {
      rig.update(makeContext(world, { targetPos: critterPos, dtSec: 0.08 }));
    }
    const overviewPos = rig.camera.position.clone();
    const center = new THREE.Vector3(world.centerX, world.worldHeight * 0.25, world.centerZ);
    expect(overviewPos.distanceTo(center)).toBeGreaterThan(defaultPos.distanceTo(center) + 6);
  });

  it("scales Tabletop zoom distances cleanly for 60m Duel and 144m Grand islands", () => {
    const grandWorld = new SdfWorld(777, "emerald_spire", "grand");
    const rig = new CameraRig(16 / 9);
    const critterPos: Vec3 = {
      x: grandWorld.centerX - 24,
      y: 12,
      z: grandWorld.centerZ + 18,
    };

    // Default combat zoom (0.34) on 144m Grand frames ~42m from look-at anchor
    for (let i = 0; i < 60; i++) {
      rig.update(makeContext(grandWorld, { targetPos: critterPos, dtSec: 0.1 }));
    }
    const combatAnchor = new THREE.Vector3(
      critterPos.x + (grandWorld.centerX - critterPos.x) * (0.22 + 0.34 * 0.56),
      critterPos.y + 1 + (grandWorld.worldHeight * 0.25 - (critterPos.y + 1)) * (0.22 + 0.34 * 0.56),
      critterPos.z + (grandWorld.centerZ - critterPos.z) * (0.22 + 0.34 * 0.56),
    );
    const defaultDist = rig.camera.position.distanceTo(combatAnchor);
    expect(defaultDist).toBeGreaterThan(36);
    expect(defaultDist).toBeLessThan(50);

    // Zoom all the way in (zoom = 0) -> clamps cleanly to minDist (16m)
    rig.orbitTabletop(0, 0, -500);
    for (let i = 0; i < 60; i++) {
      rig.update(makeContext(grandWorld, { targetPos: critterPos, dtSec: 0.1 }));
    }
    const minAnchor = new THREE.Vector3(
      critterPos.x + (grandWorld.centerX - critterPos.x) * 0.22,
      critterPos.y + 1 + (grandWorld.worldHeight * 0.25 - (critterPos.y + 1)) * 0.22,
      critterPos.z + (grandWorld.centerZ - critterPos.z) * 0.22,
    );
    expect(rig.camera.position.distanceTo(minAnchor)).toBeGreaterThanOrEqual(15.5);
    expect(rig.camera.position.distanceTo(minAnchor)).toBeLessThanOrEqual(22);

    // Zoom all the way out (zoom = 1) -> clamps cleanly to worldWidth * 0.90 (~129.6m)
    rig.orbitTabletop(0, 0, 500);
    for (let i = 0; i < 60; i++) {
      rig.update(makeContext(grandWorld, { targetPos: critterPos, dtSec: 0.1 }));
    }
    const maxAnchor = new THREE.Vector3(
      critterPos.x + (grandWorld.centerX - critterPos.x) * 0.78,
      critterPos.y + 1 + (grandWorld.worldHeight * 0.25 - (critterPos.y + 1)) * 0.78,
      critterPos.z + (grandWorld.centerZ - critterPos.z) * 0.78,
    );
    expect(rig.camera.position.distanceTo(maxAnchor)).toBeCloseTo(grandWorld.worldWidth * 0.9, 0);
  });

  it("forces shot_cam during RESOLVING with shotPos and returns cleanly to tabletop in RETREAT", () => {
    const world = new SdfWorld(303, "canyon_arch");
    const rig = new CameraRig(16 / 9);

    rig.update(makeContext(world, { phase: "ACTIVE" }));
    expect(rig.getMode()).toBe("tabletop");

    const shotPos: Vec3 = { x: 28, y: 15, z: 26 };
    for (let i = 0; i < 15; i++) {
      rig.update(
        makeContext(world, {
          phase: "RESOLVING",
          shotPos: { x: shotPos.x + i * 0.15, y: shotPos.y, z: shotPos.z },
        }),
      );
    }
    expect(rig.getMode()).toBe("shot_cam");
    expect(rig.camera.position.distanceTo(new THREE.Vector3(shotPos.x + 2.1, shotPos.y, shotPos.z))).toBeLessThan(12);

    rig.update(makeContext(world, { phase: "RETREAT", shotPos: null }));
    expect(rig.getMode()).toBe("tabletop");
  });

  it("stays in shot_cam across RESOLVING -> RETREAT while shotPos is non-null, fast-jumps from overview tabletop with initialDir, and returns to tabletop once shotPos clears", () => {
    const world = new SdfWorld(309, "emerald_spire");
    const rig = new CameraRig(16 / 9);

    // Zoom out to full-island overview in tabletop (>35m away from the upcoming shot origin)
    rig.toggleOverviewZoom();
    for (let i = 0; i < 25; i++) {
      rig.update(makeContext(world, { phase: "ACTIVE", dtSec: 0.05 }));
    }
    expect(rig.getMode()).toBe("tabletop");

    const shotOrigin: Vec3 = { x: 24, y: 18, z: 30 };
    expect(
      rig.camera.position.distanceTo(
        new THREE.Vector3(shotOrigin.x, shotOrigin.y, shotOrigin.z),
      ),
    ).toBeGreaterThan(20);

    // Activate Shot Cam seeded with +X horizontal travel direction before STATE_SNAPSHOT arrives (phase still "ACTIVE")
    rig.setShotCamActive(true, { x: 1, y: 0.25, z: 0 });
    rig.update(
      makeContext(world, {
        phase: "ACTIVE",
        shotPos: shotOrigin,
        dtSec: 0.016,
      }),
    );
    expect(rig.getMode()).toBe("shot_cam");
    // Fast 0.82 jump immediately brings camera close to the projectile on frame 1!
    expect(
      rig.camera.position.distanceTo(
        new THREE.Vector3(shotOrigin.x, shotOrigin.y, shotOrigin.z),
      ),
    ).toBeLessThan(14);

    // Even with stationary shotOrigin (zero delta between frames), seeded +X initialDir places camera behind shotOrigin (-X side)
    rig.update(
      makeContext(world, {
        phase: "ACTIVE",
        shotPos: shotOrigin,
        dtSec: 0.05,
      }),
    );
    expect(rig.camera.position.x).toBeLessThan(shotOrigin.x);

    // Advance into RESOLVING, then transition early to RETREAT while shotPlayback is still active (shotPos !== null)
    rig.update(
      makeContext(world, {
        phase: "RESOLVING",
        shotPos: { x: 25.2, y: 18.1, z: 30 },
        dtSec: 0.016,
      }),
    );
    expect(rig.getMode()).toBe("shot_cam");

    rig.update(
      makeContext(world, {
        phase: "RETREAT",
        shotPos: { x: 26.4, y: 17.8, z: 30 },
        dtSec: 0.016,
      }),
    );
    expect(rig.getMode()).toBe("shot_cam");

    // Once shotPlayback finishes (shotPos becomes null), CameraRig exits cleanly back to tabletop
    rig.update(
      makeContext(world, {
        phase: "RETREAT",
        shotPos: null,
        dtSec: 0.016,
      }),
    );
    expect(rig.getMode()).toBe("tabletop");
  });

  it("switches to spectator_drone when localAlive is false outside RESOLVING", () => {
    const world = new SdfWorld(404, "twin_pillars");
    const rig = new CameraRig(16 / 9);

    rig.update(makeContext(world, { localAlive: false, phase: "ACTIVE" }));
    expect(rig.getMode()).toBe("spectator_drone");

    rig.update(
      makeContext(world, {
        localAlive: false,
        phase: "RESOLVING",
        shotPos: { x: 26, y: 14, z: 30 },
      }),
    );
    expect(rig.getMode()).toBe("shot_cam");

    rig.update(makeContext(world, { localAlive: false, phase: "RETREAT", shotPos: null }));
    expect(rig.getMode()).toBe("spectator_drone");
  });

  it("keeps tabletop camera strictly outside solid SDF terrain across low-pitch orbits and disposes TrajectoryPreview cleanly", () => {
    const world = new SdfWorld(505, "emerald_spire");
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    const targetPos: Vec3 = sp ?? { x: 20, y: 9, z: 20 };

    const rig = new CameraRig(16 / 9);
    // Zoom in tight & tilt down to minimum pitch (0.32) while sweeping 360 degrees around the island
    rig.orbitTabletop(0, -2.0, -500);
    for (let step = 0; step < 24; step++) {
      rig.orbitTabletop((Math.PI * 2) / 24, 0, 0);
      rig.update(
        makeContext(world, {
          targetPos,
          yaw: 0,
          pitch: 0.32,
          dtSec: 0.05,
        }),
      );
      const camPos = rig.camera.position;
      expect(world.isSolid(camPos.x, camPos.y, camPos.z)).toBe(false);
    }

    // TrajectoryPreview updates cleanly with SdfWorld, extends for Optic Visor, and disposes cleanly
    const preview = new TrajectoryPreview();
    expect(preview.group).toBeInstanceOf(THREE.Group);

    const origin: Vec3 = { x: 8, y: 10.5, z: 12 };
    const direction: Vec3 = { x: 0.65, y: 0.75, z: 0.05 };
    const wind: Vec3 = { x: 1.5, y: 0, z: -0.8 };

    preview.update(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.7 },
      wind,
      false,
      true,
    );
    expect(preview.group.visible).toBe(true);

    const instanced = preview.group.children.find(
      (child): child is THREE.InstancedMesh => child instanceof THREE.InstancedMesh,
    );
    expect(instanced).toBeDefined();
    const normalCount = instanced?.count ?? 0;
    expect(normalCount).toBeGreaterThan(2);
    expect(normalCount).toBeLessThanOrEqual(44);

    preview.update(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.9 },
      wind,
      true,
      true,
    );
    const extendedCount = instanced?.count ?? 0;
    expect(extendedCount).toBeGreaterThanOrEqual(normalCount);
    expect(extendedCount).toBeLessThanOrEqual(56);

    preview.update(
      world,
      { gadgetId: "gale_mortar", origin, direction, power: 0.7 },
      wind,
      false,
      false,
    );
    expect(preview.group.visible).toBe(false);

    const geoSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    preview.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        geoSpies.push(vi.spyOn(obj.geometry, "dispose"));
      }
    });
    expect(geoSpies.length).toBeGreaterThanOrEqual(2);

    preview.dispose();
    for (const spy of geoSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    expect(preview.group.children.length).toBe(0);
  });

  it("handles Tabletop cursor aiming, right-drag orbit, Enter stretch firing, Q/E camera orbit, KeyX nudge, double-tap Space backflip, and clean dispose", () => {
    const canvasListeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    const windowListeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    const docListeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

    const makeDispatcher = (
      store: Map<string, Set<EventListenerOrEventListenerObject>>,
    ) => ({
      addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
        let set = store.get(type);
        if (!set) {
          set = new Set();
          store.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
        store.get(type)?.delete(listener);
      },
      dispatch(type: string, event: Event): void {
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
    });

    const canvasBus = makeDispatcher(canvasListeners);
    const windowBus = makeDispatcher(windowListeners);
    const docBus = makeDispatcher(docListeners);

    const mockCanvas: InputCanvasTarget = {
      addEventListener: (t, l) => canvasBus.addEventListener(t, l),
      removeEventListener: (t, l) => canvasBus.removeEventListener(t, l),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    };
    const mockWindow: InputGlobalTarget = {
      addEventListener: (t, l) => windowBus.addEventListener(t, l),
      removeEventListener: (t, l) => windowBus.removeEventListener(t, l),
    };
    const mockDoc: InputDocumentTarget = {
      addEventListener: (t, l) => docBus.addEventListener(t, l),
      removeEventListener: (t, l) => docBus.removeEventListener(t, l),
    };

    const firedPowers: number[] = [];
    const selectedIndices: number[] = [];
    const cursorAims: Array<{ x: number; y: number }> = [];
    const orbits: Array<{ yaw: number; pitch: number; zoom: number }> = [];
    let utilityCalls = 0;
    let burrowCalls = 0;
    let nudgeCalls = 0;
    let overviewZoomCalls = 0;

    const callbacks: InputCallbacks = {
      onFire: (p) => firedPowers.push(p),
      onUtility: () => {
        utilityCalls += 1;
      },
      onRetreatBurrow: () => {
        burrowCalls += 1;
      },
      onDroneNudge: () => {
        nudgeCalls += 1;
      },
      onSelectGadgetIndex: (idx) => selectedIndices.push(idx),
      onToggleOverviewZoom: () => {
        overviewZoomCalls += 1;
      },
      onCursorAim: (x, y) => cursorAims.push({ x, y }),
    };

    const controller = new InputController(
      mockCanvas,
      callbacks,
      (dy, dp, dz) => orbits.push({ yaw: dy, pitch: dp, zoom: dz }),
      mockWindow,
      mockDoc,
    );
    controller.setCanAct(true, true, false);
    controller.setAim(0, 0.32);

    // 1. Canvas hover updates cursor aim, while Right-Drag orbits camera cleanly
    windowBus.dispatch("mousemove", { clientX: 440, clientY: 280, target: mockCanvas } as unknown as Event);
    expect(cursorAims).toEqual([{ x: 440, y: 280 }]);

    const orbitsBeforeDrag = orbits.length;
    canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    windowBus.dispatch("mousemove", { clientX: 350, clientY: 310, target: mockCanvas } as unknown as Event);
    windowBus.dispatch("mouseup", { button: 2, clientX: 350, clientY: 310 } as unknown as Event);
    expect(orbits.length).toBe(orbitsBeforeDrag + 1);
    expect(firedPowers.length).toBe(0);

    // 2. Hold Enter to stretch and release to fire (bare ShiftLeft never misfires)
    windowBus.dispatch("keydown", { code: "ShiftLeft", repeat: false } as unknown as Event);
    expect(firedPowers.length).toBe(0);
    windowBus.dispatch("keydown", { code: "Enter", repeat: false } as unknown as Event);
    const enterChargeSnap = controller.update(0.25);
    expect(enterChargeSnap.lmbCharging).toBe(true);
    expect(enterChargeSnap.aimPower).toBeCloseTo(enterChargeSnap.chargePower, 4);
    windowBus.dispatch("keyup", { code: "Enter" } as unknown as Event);
    expect(firedPowers.length).toBe(1);
    expect(firedPowers[0]).toBeCloseTo(enterChargeSnap.chargePower, 4);

    // 3. Q / E smoothly orbit Tabletop camera and E never triggers wind nudge
    const orbitsBeforeQE = orbits.length;
    windowBus.dispatch("keydown", { code: "KeyQ", repeat: false } as unknown as Event);
    controller.update(0.2);
    windowBus.dispatch("keyup", { code: "KeyQ" } as unknown as Event);
    expect(orbits[orbitsBeforeQE]?.yaw).toBeGreaterThan(0.25);

    windowBus.dispatch("keydown", { code: "KeyE", repeat: false } as unknown as Event);
    controller.update(0.2);
    windowBus.dispatch("keyup", { code: "KeyE" } as unknown as Event);
    expect(orbits[orbitsBeforeQE + 1]?.yaw).toBeLessThan(-0.25);
    expect(nudgeCalls).toBe(0);

    // 4. Accessible FIRE UI API (triggerUiFire) fires cleanly
    const initialPower = controller.getAimPower();
    controller.triggerUiFire();
    expect(firedPowers.length).toBe(2);
    expect(firedPowers[1]).toBeCloseTo(initialPower, 4);

    // 5. Double-tap Space within 280ms while stationary triggers backflipPressed; slow tap or walking does not
    windowBus.dispatch("keydown", { code: "Space", repeat: false } as unknown as Event);
    const firstTap = controller.update(0.08);
    windowBus.dispatch("keyup", { code: "Space" } as unknown as Event);
    expect(firstTap.jumpPressed).toBe(true);
    expect(firstTap.backflipPressed).toBe(false);

    controller.update(0.08);
    windowBus.dispatch("keydown", { code: "Space", repeat: false } as unknown as Event);
    const secondTap = controller.update(0.016);
    windowBus.dispatch("keyup", { code: "Space" } as unknown as Event);
    expect(secondTap.backflipPressed).toBe(true);
    expect(secondTap.jumpPressed).toBe(false);

    // Waiting > 280ms resets double-tap window
    windowBus.dispatch("keydown", { code: "Space", repeat: false } as unknown as Event);
    controller.update(0.05);
    windowBus.dispatch("keyup", { code: "Space" } as unknown as Event);
    controller.update(0.2);
    controller.update(0.2);
    windowBus.dispatch("keydown", { code: "Space", repeat: false } as unknown as Event);
    const slowTap = controller.update(0.016);
    windowBus.dispatch("keyup", { code: "Space" } as unknown as Event);
    expect(slowTap.backflipPressed).toBe(false);
    expect(slowTap.jumpPressed).toBe(true);

    // Walking forward (KeyW held) blocks backflip on double-tap Space
    controller.update(0.35);
    windowBus.dispatch("keydown", { code: "KeyW", repeat: false } as unknown as Event);
    windowBus.dispatch("keydown", { code: "Space", repeat: false } as unknown as Event);
    controller.update(0.05);
    windowBus.dispatch("keyup", { code: "Space" } as unknown as Event);
    windowBus.dispatch("keydown", { code: "Space", repeat: false } as unknown as Event);
    const walkTap = controller.update(0.016);
    windowBus.dispatch("keyup", { code: "Space" } as unknown as Event);
    windowBus.dispatch("keyup", { code: "KeyW" } as unknown as Event);
    expect(walkTap.backflipPressed).toBe(false);

    // 6. Keyboard shortcuts: Tab (preventDefault -> overview zoom), 1..7, F, X (Spectator Wind Nudge), G
    let tabPrevented = false;
    windowBus.dispatch("keydown", {
      code: "Tab",
      repeat: false,
      preventDefault: () => {
        tabPrevented = true;
      },
    } as unknown as Event);
    expect(tabPrevented).toBe(true);
    expect(overviewZoomCalls).toBe(1);

    windowBus.dispatch("keydown", { code: "Digit3", repeat: false } as unknown as Event);
    windowBus.dispatch("keydown", { code: "Digit7", repeat: false } as unknown as Event);
    windowBus.dispatch("keydown", { code: "KeyF", repeat: false } as unknown as Event);
    windowBus.dispatch("keydown", { code: "KeyX", repeat: false } as unknown as Event);
    windowBus.dispatch("keydown", { code: "KeyG", repeat: false } as unknown as Event);
    expect(selectedIndices).toEqual([2, 6]);
    expect(burrowCalls).toBe(1);
    expect(nudgeCalls).toBe(1);
    expect(utilityCalls).toBe(1);

    // 7. Dispose must detach EVERY listener cleanly
    controller.dispose();
    for (const set of canvasListeners.values()) {
      expect(set.size).toBe(0);
    }
    for (const set of windowListeners.values()) {
      expect(set.size).toBe(0);
    }
    for (const set of docListeners.values()) {
      expect(set.size).toBe(0);
    }
  });

  it("runs SynthAudio cleanly in headless Node without AudioContext and toggles mute safely", () => {
    const audio = new SynthAudio();
    expect(audio.isMuted()).toBe(false);

    expect(() => {
      audio.playChargeTick(0.65);
      audio.playLaunch("gale_mortar");
      audio.playLaunch("spore_burst");
      audio.playLaunch("quake_club");
      audio.playLaunch("burrow_bore");
      audio.playLaunch("vine_grapple");
      audio.playLaunch("seeker_firefly");
      audio.playExplosion(2.4);
      audio.playSplash();
      audio.playMutationChime();
      audio.playTurnTick(false);
      audio.playTurnTick(true);
      audio.playUiClick();
    }).not.toThrow();

    expect(audio.toggleMute()).toBe(true);
    expect(audio.isMuted()).toBe(true);
    audio.setMuted(false);
    expect(audio.isMuted()).toBe(false);
    audio.dispose();
    audio.playUiClick();
  });

  it("renders translucent gold ghost trajectory arc alongside active cyan arc and disposes all geometries/materials cleanly", () => {
    const world = new SdfWorld(606, "mountain_spine");
    const preview = new TrajectoryPreview();

    const origin: Vec3 = { x: 10, y: 11, z: 10 };
    const activeDir: Vec3 = { x: 0.65, y: 0.75, z: 0.1 };
    const ghostDir: Vec3 = { x: 0.55, y: 0.82, z: 0.15 };
    const wind: Vec3 = { x: 1.2, y: 0, z: -0.6 };

    // Without ghostParams -> ghost arc hidden
    preview.update(
      world,
      { gadgetId: "gale_mortar", origin, direction: activeDir, power: 0.7 },
      wind,
      false,
      true,
    );
    const ghostDots = preview.group.getObjectByName("trajectory_ghost_dots");
    const ghostRing = preview.group.getObjectByName("trajectory_ghost_landing_ring");
    expect(ghostDots).toBeInstanceOf(THREE.InstancedMesh);
    expect(ghostRing).toBeInstanceOf(THREE.Mesh);
    if (ghostDots instanceof THREE.InstancedMesh) {
      expect(ghostDots.count).toBe(0);
    }
    expect(ghostRing?.visible).toBe(false);

    // With ghostParams -> both active cyan arc and gold ghost arc + landing ring render
    preview.update(
      world,
      { gadgetId: "gale_mortar", origin, direction: activeDir, power: 0.7 },
      wind,
      false,
      true,
      { gadgetId: "gale_mortar", origin, direction: ghostDir, power: 0.62 },
    );
    if (ghostDots instanceof THREE.InstancedMesh) {
      expect(ghostDots.count).toBeGreaterThan(2);
      expect(ghostDots.count).toBeLessThanOrEqual(44);
      expect(ghostDots.material).toBeInstanceOf(THREE.MeshBasicMaterial);
      if (ghostDots.material instanceof THREE.MeshBasicMaterial) {
        expect(ghostDots.material.transparent).toBe(true);
        expect(ghostDots.material.opacity).toBeLessThan(0.65);
      }
    }
    expect(ghostRing?.visible).toBe(true);

    // Spy on every mesh geometry & material dispose
    const geoSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    const matSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    preview.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        geoSpies.push(vi.spyOn(obj.geometry, "dispose"));
        if (!Array.isArray(obj.material)) {
          matSpies.push(vi.spyOn(obj.material, "dispose"));
        }
      }
    });
    expect(geoSpies.length).toBeGreaterThanOrEqual(4);
    expect(matSpies.length).toBeGreaterThanOrEqual(4);

    preview.dispose();
    for (const spy of geoSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    for (const spy of matSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
  });

  it("applies decaying camera screen-shake during Shot Cam and settles back cleanly", () => {
    const world = new SdfWorld(707, "emerald_spire");
    const rigA = new CameraRig(16 / 9);
    const rigB = new CameraRig(16 / 9);

    const shotCtx = makeContext(world, {
      phase: "RESOLVING",
      shotPos: { x: 25, y: 14, z: 25 },
      dtSec: 0.05,
    });
    for (let i = 0; i < 8; i++) {
      rigA.update(shotCtx);
      rigB.update(shotCtx);
    }

    rigB.triggerShake(0.9, 0.3);
    rigA.update(shotCtx);
    rigB.update(shotCtx);
    expect(rigA.camera.position.distanceTo(rigB.camera.position)).toBeGreaterThan(0.05);

    // After shake duration elapses, camera settles cleanly back to baseline
    for (let i = 0; i < 12; i++) {
      rigA.update(shotCtx);
      rigB.update(shotCtx);
    }
    expect(rigA.camera.position.distanceTo(rigB.camera.position)).toBeLessThan(0.001);
  });

  it("applies clamped decaying kinetic FOV kicks and settles cleanly back to base FOV", () => {
    const world = new SdfWorld(708, "emerald_spire");
    const rig = new CameraRig(16 / 9);
    const ctx = makeContext(world, { dtSec: 0.05 });

    rig.update(ctx);
    const baseFov = rig.camera.fov;

    // Extreme kick clamps safely at +14 deg
    rig.triggerFovKick(40, 0.25);
    expect(rig.getFovKickOffset()).toBeLessThanOrEqual(14);
    expect(rig.getFovKickOffset()).toBeGreaterThan(10);

    rig.update(ctx);
    expect(rig.camera.fov).toBeGreaterThan(baseFov + 5);

    // After duration elapses, FOV settles cleanly back to baseFov
    for (let i = 0; i < 10; i++) {
      rig.update(ctx);
    }
    expect(rig.getFovKickOffset()).toBe(0);
    expect(rig.camera.fov).toBeCloseTo(baseFov, 2);
  });

  it("disables oracle target-lock on standard ballistics, enables GPS lock only on Seeker Firefly, and preserves water splash warning on TrajectoryPreview", () => {
    const world = new SdfWorld(709, "emerald_spire");
    const preview = new TrajectoryPreview();
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    const origin: Vec3 = {
      x: sp?.x ?? world.centerX,
      y: (sp?.y ?? 10) + 1.0,
      z: sp?.z ?? world.centerZ,
    };
    const wind: Vec3 = { x: 0, y: 0, z: 0 };

    // Aim downward at nearby terrain while charging to determine exact live landing point
    preview.update(
      world,
      {
        gadgetId: "gale_mortar",
        origin,
        direction: { x: 0.35, y: -0.9, z: 0 },
        power: 0.45,
        waterLevel: 1.8,
        charging: true,
        elapsedSec: 0.5,
      },
      wind,
      false,
      true,
    );
    expect(preview.isTargetLocked()).toBe(false);
    expect(preview.isLandingInWater()).toBe(false);

    const landingRing = preview.group.getObjectByName("trajectory_landing_ring");
    expect(landingRing).toBeInstanceOf(THREE.Mesh);
    const hitPos: Vec3 = {
      x: landingRing?.position.x ?? origin.x,
      y: landingRing?.position.y ?? origin.y,
      z: landingRing?.position.z ?? origin.z,
    };

    // Placing an enemy directly on gale_mortar's landing point MUST NOT trigger an oracle target-lock cheat light
    preview.update(
      world,
      {
        gadgetId: "gale_mortar",
        origin,
        direction: { x: 0.35, y: -0.9, z: 0 },
        power: 0.45,
        waterLevel: 1.8,
        charging: true,
        enemyTargets: [{ x: hitPos.x + 0.5, y: hitPos.y, z: hitPos.z }],
        elapsedSec: 1.1,
      },
      wind,
      false,
      true,
    );
    expect(preview.isTargetLocked()).toBe(false);
    expect(preview.isLandingInWater()).toBe(false);

    // Seeker Firefly with an active droneTarget DOES report true GPS homing lock
    preview.update(
      world,
      {
        gadgetId: "seeker_firefly",
        origin,
        direction: { x: 0.35, y: 0.5, z: 0 },
        power: 0.45,
        droneTarget: hitPos,
        waterLevel: 1.8,
        elapsedSec: 1.2,
      },
      wind,
      false,
      true,
    );
    expect(preview.isTargetLocked()).toBe(true);

    // Aim far off the island edge into open ocean while charging -> triggers water landing warning
    preview.update(
      world,
      {
        gadgetId: "gale_mortar",
        origin: { x: 2.0, y: 8.0, z: 2.0 },
        direction: { x: -0.8, y: 0.1, z: -0.6 },
        power: 0.85,
        waterLevel: 1.8,
        charging: true,
        enemyTargets: [],
        elapsedSec: 1.5,
      },
      wind,
      false,
      true,
    );
    expect(preview.isTargetLocked()).toBe(false);
    expect(preview.isLandingInWater()).toBe(true);

    preview.dispose();
  });

  it("activates panoramic flood_cam during FINAL_FLOOD and stays cleanly above the rising waterLevel", () => {
    const world = new SdfWorld(808, "emerald_spire");
    const rig = new CameraRig(16 / 9);

    rig.update(makeContext(world, { phase: "ACTIVE", waterLevel: 2.0 }));
    expect(rig.getMode()).toBe("tabletop");

    rig.update(
      makeContext(world, {
        phase: "FINAL_FLOOD",
        shotPos: { x: 25, y: 12, z: 25 },
        localAlive: true,
        waterLevel: 6.0,
        dtSec: 0.05,
      }),
    );
    expect(rig.getMode()).toBe("flood_cam");
    expect(rig.camera.position.y).toBeGreaterThanOrEqual(6.0 + 8.0);

    const startPos = rig.camera.position.clone();

    // Advance across rising Final Deluge water levels -> smoothly orbits and never clips underwater
    for (let step = 1; step <= 40; step++) {
      const risingWater = 6.0 + step * 0.6; // rises up to 30.0m
      rig.update(
        makeContext(world, {
          phase: "FINAL_FLOOD",
          localAlive: step < 25,
          waterLevel: risingWater,
          dtSec: 0.08,
        }),
      );
      expect(rig.getMode()).toBe("flood_cam");
      expect(rig.camera.position.y).toBeGreaterThanOrEqual(risingWater + 8.0 - 1e-4);
    }

    // Confirm panoramic orbit moved around the island center at ~worldSpan * 0.72 radius
    const endPos = rig.camera.position.clone();
    expect(endPos.distanceTo(startPos)).toBeGreaterThan(5.0);
    const horizDist = Math.hypot(
      endPos.x - world.centerX,
      endPos.z - world.centerZ,
    );
    expect(horizDist).toBeCloseTo(world.worldWidth * 0.72, 0);
  });

  it("keeps shot_cam strictly outside solid SDF terrain when a Burrow Bore tunnels deep inside a cliff", () => {
    const world = new SdfWorld(909, "emerald_spire");

    // Locate a thick solid rock interior where both shotPos and default trailing offset (-5.2 behind, +2.8 up) are solid
    let rockOrigin: Vec3 | null = null;
    for (let x = 18; x <= 42 && !rockOrigin; x += 1.0) {
      for (let z = 18; z <= 42 && !rockOrigin; z += 1.0) {
        const surfY = world.getSurfaceY(x, z);
        if (surfY === null || surfY < 10.0) {
          continue;
        }
        const deepY = surfY - 6.0;
        if (
          deepY >= 2.0 &&
          world.isSolid(x, deepY, z) &&
          world.isSolid(x - 5.2, Math.max(3.2, deepY + 2.8), z + 1.6)
        ) {
          rockOrigin = { x, y: deepY, z };
        }
      }
    }

    expect(rockOrigin).not.toBeNull();
    const cliffCore = rockOrigin as Vec3;

    const rig = new CameraRig(16 / 9);
    // Start in open air approaching the cliff along +X, then bore straight through solid rock
    for (let step = 0; step < 24; step++) {
      const shotPos: Vec3 = {
        x: cliffCore.x - 10 + step * 0.65,
        y: cliffCore.y,
        z: cliffCore.z,
      };
      if (step === 16) {
        rig.triggerShake(0.8, 0.25);
      }
      rig.update(
        makeContext(world, {
          phase: "RESOLVING",
          shotPos,
          dtSec: 0.04,
        }),
      );
      expect(rig.getMode()).toBe("shot_cam");
      const pos = rig.camera.position;
      expect(world.isSolid(pos.x, pos.y, pos.z)).toBe(false);
    }

    // Fresh rig initialized directly on a deep solid rock coordinate must also stay strictly outside solid terrain
    const freshRig = new CameraRig(16 / 9);
    freshRig.update(
      makeContext(world, {
        phase: "RESOLVING",
        shotPos: cliffCore,
        dtSec: 0.05,
      }),
    );
    expect(freshRig.getMode()).toBe("shot_cam");
    expect(
      world.isSolid(
        freshRig.camera.position.x,
        freshRig.camera.position.y,
        freshRig.camera.position.z,
      ),
    ).toBe(false);
  });

  it("renders Gale Scatter spread cone and Vine Grapple latch previews with exact shared parity, switches cleanly, and disposes all resources", () => {
    const world = new SdfWorld(515, "emerald_spire");
    const preview = new TrajectoryPreview();

    const origin: Vec3 = { x: world.centerX, y: 14, z: world.centerZ };
    const forwardDir: Vec3 = { x: 1, y: 0, z: 0 };
    const wind: Vec3 = { x: 1.0, y: 0, z: -0.5 };

    // 1. Gale Scatter (quake_club) shows gale_scatter_cone and hides ballistic arc + grapple preview
    preview.update(
      world,
      { gadgetId: "quake_club", origin, direction: forwardDir, power: 1.0 },
      wind,
      false,
      true,
      { gadgetId: "gale_mortar", origin, direction: forwardDir, power: 0.7 },
    );
    expect(preview.group.visible).toBe(true);

    const scatterCone = preview.group.getObjectByName("gale_scatter_cone");
    const grapplePreview = preview.group.getObjectByName("grapple_latch_preview");
    const arcDots = preview.group.getObjectByName("trajectory_arc_dots");
    const ghostDots = preview.group.getObjectByName("trajectory_ghost_dots");

    expect(scatterCone).toBeInstanceOf(THREE.Group);
    expect(scatterCone?.visible).toBe(true);
    expect(grapplePreview).toBeInstanceOf(THREE.Group);
    expect(grapplePreview?.visible).toBe(false);
    if (arcDots instanceof THREE.InstancedMesh) {
      expect(arcDots.count).toBe(0);
    }
    if (ghostDots instanceof THREE.InstancedMesh) {
      expect(ghostDots.count).toBe(0);
    }

    // Verify exact shared cone dimensions: length === GALE_SCATTER_REACH (6.0), radius === reach * tan(acos(0.85))
    const expectedRadius =
      GALE_SCATTER_REACH * Math.tan(Math.acos(GALE_SCATTER_CONE_MIN_DOT));
    const mouthRing = scatterCone?.getObjectByName("gale_scatter_mouth_ring");
    expect(mouthRing).toBeInstanceOf(THREE.Mesh);
    expect(mouthRing?.position.z).toBeCloseTo(GALE_SCATTER_REACH, 3);
    if (mouthRing instanceof THREE.Mesh && mouthRing.geometry instanceof THREE.TorusGeometry) {
      expect(mouthRing.geometry.parameters.radius).toBeCloseTo(expectedRadius, 3);
    }
    const windRays = scatterCone?.getObjectByName("gale_scatter_wind_rays");
    expect(windRays).toBeInstanceOf(THREE.LineSegments);
    if (windRays instanceof THREE.LineSegments) {
      const posAttr = windRays.geometry.getAttribute("position");
      expect(posAttr?.count).toBe(10); // 5 diverging rays * 2 endpoints
    }

    // 2. Vine Grapple aimed down at island terrain shows emerald latch preview
    const sp = world.findSpawnPoints(1)[0];
    expect(sp).toBeDefined();
    const grappleOrigin: Vec3 = {
      x: sp?.x ?? world.centerX,
      y: (sp?.y ?? 10) + 5.0,
      z: sp?.z ?? world.centerZ,
    };
    preview.update(
      world,
      {
        gadgetId: "vine_grapple",
        origin: grappleOrigin,
        direction: { x: 0, y: -1, z: 0 },
        power: 1.0,
        grappleReach: 18,
        waterLevel: 1.8,
      },
      wind,
      false,
      true,
    );
    expect(preview.group.visible).toBe(true);
    expect(scatterCone?.visible).toBe(false);
    expect(grapplePreview?.visible).toBe(true);

    const latchRing = grapplePreview?.getObjectByName("grapple_latch_ring");
    expect(latchRing).toBeInstanceOf(THREE.Mesh);
    if (latchRing instanceof THREE.Mesh && latchRing.material instanceof THREE.MeshBasicMaterial) {
      expect(latchRing.material.color.getHex()).toBe(0x34d399);
    }

    // 3. Vine Grapple aimed at an uncollected Evo Pod turns latch ring gold (0xfacc15)
    const skyOrigin: Vec3 = { x: world.centerX, y: world.worldHeight - 2.0, z: world.centerZ };
    const podTarget: EvoPodState = {
      id: "pod-grapple-test",
      position: { x: skyOrigin.x + 8.0, y: skyOrigin.y, z: skyOrigin.z },
      collected: false,
      mutationChoices: ["glider_wings", "spring_paws", "optic_visor"],
    };
    preview.update(
      world,
      {
        gadgetId: "vine_grapple",
        origin: skyOrigin,
        direction: { x: 1, y: 0, z: 0 },
        power: 1.0,
        grappleReach: 18,
        waterLevel: 1.8,
        evoPods: [podTarget],
      },
      wind,
      false,
      true,
    );
    expect(preview.group.visible).toBe(true);
    expect(grapplePreview?.visible).toBe(true);
    if (latchRing instanceof THREE.Mesh && latchRing.material instanceof THREE.MeshBasicMaterial) {
      expect(latchRing.material.color.getHex()).toBe(0xfacc15);
    }

    // 4. Vine Grapple aimed into empty sky hides preview cleanly
    preview.update(
      world,
      {
        gadgetId: "vine_grapple",
        origin: skyOrigin,
        direction: { x: 0, y: 1, z: 0 },
        power: 1.0,
        grappleReach: 18,
        waterLevel: 1.8,
      },
      wind,
      false,
      true,
    );
    expect(grapplePreview?.visible).toBe(false);
    expect(preview.group.visible).toBe(false);

    // 5. Switching back to gale_mortar hides cone & grapple cleanly and restores ballistic dots
    preview.update(
      world,
      {
        gadgetId: "gale_mortar",
        origin: { x: 10, y: 11, z: 10 },
        direction: { x: 0.65, y: 0.75, z: 0.1 },
        power: 0.7,
      },
      wind,
      false,
      true,
    );
    expect(scatterCone?.visible).toBe(false);
    expect(grapplePreview?.visible).toBe(false);
    if (arcDots instanceof THREE.InstancedMesh) {
      expect(arcDots.count).toBeGreaterThan(2);
    }

    // 6. visible = false hides everything
    preview.update(
      world,
      { gadgetId: "quake_club", origin, direction: forwardDir, power: 1.0 },
      wind,
      false,
      false,
    );
    expect(preview.group.visible).toBe(false);
    expect(scatterCone?.visible).toBe(false);
    expect(grapplePreview?.visible).toBe(false);

    // 7. Dispose releases every mesh & line geometry and material cleanly
    const geoSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    const matSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    preview.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments || obj instanceof THREE.Line) {
        geoSpies.push(vi.spyOn(obj.geometry, "dispose"));
        if (!Array.isArray(obj.material)) {
          matSpies.push(vi.spyOn(obj.material, "dispose"));
        }
      }
    });
    expect(geoSpies.length).toBeGreaterThanOrEqual(9);
    expect(matSpies.length).toBeGreaterThanOrEqual(9);

    preview.dispose();
    for (const spy of geoSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    for (const spy of matSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    expect(preview.group.children.length).toBe(0);
  });

  it("fires quake_club (Gale Scatter) instantly at power 1.0 via unified fire inputs without dialing distance", () => {
    const canvasListeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    const windowListeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    const docListeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

    const makeBus = (store: Map<string, Set<EventListenerOrEventListenerObject>>) => ({
      addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
        let set = store.get(type);
        if (!set) {
          set = new Set();
          store.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
        store.get(type)?.delete(listener);
      },
      dispatch(type: string, event: Event): void {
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
    });

    const canvasBus = makeBus(canvasListeners);
    const windowBus = makeBus(windowListeners);
    const docBus = makeBus(docListeners);

    const mockCanvas: InputCanvasTarget = {
      addEventListener: (t, l) => canvasBus.addEventListener(t, l),
      removeEventListener: (t, l) => canvasBus.removeEventListener(t, l),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    };
    const mockWindow: InputGlobalTarget = {
      addEventListener: (t, l) => windowBus.addEventListener(t, l),
      removeEventListener: (t, l) => windowBus.removeEventListener(t, l),
    };
    const mockDoc: InputDocumentTarget = {
      addEventListener: (t, l) => docBus.addEventListener(t, l),
      removeEventListener: (t, l) => docBus.removeEventListener(t, l),
    };

    const firedPowers: number[] = [];
    let arcModeToggles = 0;
    const callbacks: InputCallbacks = {
      onFire: (p) => firedPowers.push(p),
      onUtility: () => undefined,
      onRetreatBurrow: () => undefined,
      onDroneNudge: () => undefined,
      onSelectGadgetIndex: () => undefined,
      onToggleOverviewZoom: () => undefined,
      onToggleArcMode: () => {
        arcModeToggles += 1;
      },
    };

    const controller = new InputController(
      mockCanvas,
      callbacks,
      undefined,
      mockWindow,
      mockDoc,
    );
    controller.setCanAct(true, true, false);
    controller.setSelectedGadget("quake_club");
    const powerBefore = controller.getAimPower();

    // 1. Clicking LMB on instant-fire quake_club fires immediately at power 1.0 without charging
    canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    const lmbSnap = controller.update(0.1);
    windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(lmbSnap.charging).toBe(false);
    expect(lmbSnap.distanceAdjustDir).toBe(0);
    expect(controller.getAimPower()).toBeCloseTo(powerBefore, 5);
    expect(firedPowers).toEqual([1.0]);

    canvasBus.dispatch("mousedown", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    const rmbSnap = controller.update(0.1);
    windowBus.dispatch("mouseup", { button: 2, clientX: 400, clientY: 300 } as unknown as Event);
    expect(rmbSnap.charging).toBe(false);
    expect(rmbSnap.distanceAdjustDir).toBe(0);
    expect(firedPowers).toEqual([1.0]);

    // 2. Middle-click toggles Flat / High Lob arc mode cleanly (and does not misfire quake_club); second LMB fires immediately at 1.0
    canvasBus.dispatch("mousedown", { button: 1, clientX: 400, clientY: 300 } as unknown as Event);
    windowBus.dispatch("mouseup", { button: 1, clientX: 400, clientY: 300 } as unknown as Event);
    expect(arcModeToggles).toBe(1);
    expect(firedPowers).toEqual([1.0]);

    canvasBus.dispatch("mousedown", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    windowBus.dispatch("mouseup", { button: 0, clientX: 400, clientY: 300 } as unknown as Event);
    expect(firedPowers).toEqual([1.0, 1.0]);

    // 3. Pressing bare ShiftLeft does NOT misfire; Enter and KeyR fire at power 1.0 without double-firing on keyup
    windowBus.dispatch("keydown", { code: "ShiftLeft", repeat: false } as unknown as Event);
    windowBus.dispatch("keyup", { code: "ShiftLeft" } as unknown as Event);
    expect(firedPowers).toEqual([1.0, 1.0]);

    windowBus.dispatch("keydown", { code: "Enter", repeat: false } as unknown as Event);
    expect(firedPowers).toEqual([1.0, 1.0, 1.0]);
    windowBus.dispatch("keyup", { code: "Enter" } as unknown as Event);
    expect(firedPowers).toEqual([1.0, 1.0, 1.0]);
    windowBus.dispatch("keydown", { code: "KeyR", repeat: false } as unknown as Event);
    expect(firedPowers).toEqual([1.0, 1.0, 1.0, 1.0]);
    windowBus.dispatch("keyup", { code: "KeyR" } as unknown as Event);
    expect(firedPowers).toEqual([1.0, 1.0, 1.0, 1.0]);

    // 4. Tapping HUD fire button fires immediately at power 1.0
    controller.triggerUiFire();
    expect(firedPowers).toEqual([1.0, 1.0, 1.0, 1.0, 1.0]);
    controller.startUiFireCharge();
    expect(firedPowers).toEqual([1.0, 1.0, 1.0, 1.0, 1.0, 1.0]);
    controller.releaseUiFireCharge();
    expect(firedPowers).toEqual([1.0, 1.0, 1.0, 1.0, 1.0, 1.0]);

    controller.dispose();
  });
});
