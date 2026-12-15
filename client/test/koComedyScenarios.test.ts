import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  KO_SCENARIO_IDS,
  MUTATION_IDS,
  OVERDRIVE_TRIGGER_CYCLE,
  SdfWorld,
  type ApexId,
  type CritterState,
  type EngineEvent,
  type KoScenarioId,
  type MatchState,
  type OverdriveGadgetId,
  type ShotSimulationResult,
  type SpeciesId,
  type StandardGadgetId,
  type Vec3,
} from "@critter/shared";
import {
  ANNOUNCER_CLIP_IDS,
  ANNOUNCER_EVENT_KINDS,
  SarcasticAnnouncer,
} from "../src/audio/announcer.js";
import { SynthAudio } from "../src/audio/synthAudio.js";
import { CameraRig } from "../src/game/cameraRig.js";
import {
  MatchEventDispatcher,
  type MatchEventStateRefs,
} from "../src/game/matchEventDispatcher.js";
import { ChipcamController } from "../src/game/replaySystem.js";
import {
  ShotPlaybackController,
  type ShotPlaybackServices,
} from "../src/game/shotPlaybackController.js";
import { CritterRig } from "../src/scene/critterMesh.js";
import {
  KO_COMEDY_META,
  KoComedyDirector,
} from "../src/scene/koComedyScenarios.js";
import { VfxSystem } from "../src/scene/vfx.js";

const ALL_SPECIES: readonly SpeciesId[] = [
  "mole",
  "norway_rat",
  "badger",
  "glider_squirrel",
  "hedgehog",
  "armadillo",
];

const ALL_APEX: readonly ApexId[] = [
  "sky_bomber",
  "blitz_raider",
  "tunnel_sapper",
  "siege_sniper",
  "apex_hybrid",
];

const origAudioContext = (globalThis as Record<string, unknown>).AudioContext;

function assertFiniteTransforms(root: THREE.Object3D): void {
  root.traverse((obj) => {
    expect(Number.isFinite(obj.position.x)).toBe(true);
    expect(Number.isFinite(obj.position.y)).toBe(true);
    expect(Number.isFinite(obj.position.z)).toBe(true);
    expect(Number.isFinite(obj.rotation.x)).toBe(true);
    expect(Number.isFinite(obj.rotation.y)).toBe(true);
    expect(Number.isFinite(obj.rotation.z)).toBe(true);
    expect(Number.isFinite(obj.scale.x)).toBe(true);
    expect(Number.isFinite(obj.scale.y)).toBe(true);
    expect(Number.isFinite(obj.scale.z)).toBe(true);
  });
}

function assertZeroBoxGeometry(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      expect(obj.geometry).not.toBeInstanceOf(THREE.BoxGeometry);
      expect(obj.geometry.type).not.toBe("BoxGeometry");
    }
  });
}

function collectDisposeSpies(root: THREE.Object3D): {
  geoSpies: Array<ReturnType<typeof vi.spyOn>>;
  matSpies: Array<ReturnType<typeof vi.spyOn>>;
} {
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      geos.add(obj.geometry);
      if (Array.isArray(obj.material)) {
        for (const m of obj.material) mats.add(m);
      } else {
        mats.add(obj.material);
      }
    } else if (obj instanceof THREE.Sprite) {
      mats.add(obj.material);
    }
  });
  return {
    geoSpies: Array.from(geos).map((g) => vi.spyOn(g, "dispose")),
    matSpies: Array.from(mats).map((m) => vi.spyOn(m, "dispose")),
  };
}

function createLightweightMockAudioContext(): {
  ctx: AudioContext;
  oscCount: () => number;
  srcCount: () => number;
} {
  let oscCreated = 0;
  let srcCreated = 0;
  const makeParam = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
  });
  const makeNode = () => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
  });
  const ctx = {
    currentTime: 1.0,
    sampleRate: 44100,
    state: "running",
    destination: makeNode(),
    listener: {
      positionX: makeParam(),
      positionY: makeParam(),
      positionZ: makeParam(),
      forwardX: makeParam(),
      forwardY: makeParam(),
      forwardZ: makeParam(),
      upX: makeParam(),
      upY: makeParam(),
      upZ: makeParam(),
    },
    resume: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
    createGain: vi.fn(() => ({ ...makeNode(), gain: makeParam() })),
    createOscillator: vi.fn(() => {
      oscCreated += 1;
      return {
        ...makeNode(),
        type: "sine",
        frequency: makeParam(),
        detune: makeParam(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null,
      };
    }),
    createBiquadFilter: vi.fn(() => ({
      ...makeNode(),
      type: "lowpass",
      frequency: makeParam(),
      Q: makeParam(),
      gain: makeParam(),
    })),
    createBuffer: vi.fn((_ch: number, len: number) => ({
      getChannelData: () => new Float32Array(len),
    })),
    createBufferSource: vi.fn(() => {
      srcCreated += 1;
      return {
        ...makeNode(),
        buffer: null,
        loop: false,
        start: vi.fn(),
        stop: vi.fn(),
        onended: null,
      };
    }),
    createPanner: vi.fn(() => ({
      ...makeNode(),
      panningModel: "HRTF",
      distanceModel: "inverse",
      refDistance: 1,
      maxDistance: 100,
      rolloffFactor: 1,
      positionX: makeParam(),
      positionY: makeParam(),
      positionZ: makeParam(),
    })),
    createWaveShaper: vi.fn(() => ({
      ...makeNode(),
      curve: null,
      oversample: "none",
    })),
    createDynamicsCompressor: vi.fn(() => ({
      ...makeNode(),
      threshold: makeParam(),
      knee: makeParam(),
      ratio: makeParam(),
      attack: makeParam(),
      release: makeParam(),
    })),
  };
  return {
    ctx: ctx as unknown as AudioContext,
    oscCount: () => oscCreated,
    srcCount: () => srcCreated,
  };
}

function makeCritter(
  overrides: Partial<CritterState> & { id: string },
): CritterState {
  const defaultCharges: Record<
    StandardGadgetId | OverdriveGadgetId,
    number | null
  > = {
    gale_mortar: null,
    quake_club: null,
    vine_grapple: 1,
    spore_burst: 2,
    burrow_bore: 2,
    seeker_firefly: 1,
    gravity_mine: 1,
    shock_magnet: 1,
    mend_brew: 0,
    napalm_bomb: 0,
    thunder_barrage: 0,
    meteor_swarm: 0,
    singularity_rift: 0,
    acorn_nuke: 0,
  };
  return {
    name: overrides.id,
    species: "mole",
    speciesSkillId: "seismic_tunnel",
    speciesSkillCharges: 1,
    mendBrewPurchasedThisRound: 0,
    isBot: false,
    team: null,
    seatIndex: 0,
    connected: true,
    position: { x: 20, y: 10, z: 20 },
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    hp: 150,
    maxHp: 150,
    moveStamina: 100,
    maxMoveDistance: 12,
    alive: true,
    evoCharge: 0,
    pendingEvoDraft: false,
    equipped: {},
    apex: null,
    coins: 0,
    loadout: ["gale_mortar", "quake_club", "vine_grapple"],
    gadgetCharges: { ...defaultCharges },
    kills: 0,
    damageDealt: 0,
    podsCollected: 0,
    score: 0,
    droneNudgeUsedThisTurn: false,
    retreatBurrowUsedThisTurn: false,
    skyBomberDropUsedThisTurn: false,
    grappleUsedThisTurn: false,
    colorIndex: 0,
    color: "#38bdf8",
    ...overrides,
  };
}

describe("KO Comedy Scenarios, Character Rings Removal & Playback Integration", () => {
  afterEach(() => {
    if (origAudioContext !== undefined) {
      (globalThis as Record<string, unknown>).AudioContext = origAudioContext;
    } else {
      delete (globalThis as Record<string, unknown>).AudioContext;
    }
  });

  describe("1. All 6 KO Scenarios, Water Auto-Pick & Override, Multi-KO & Edge dtSec", () => {
    it("exports complete KO_COMEDY_META and plays all 6 scenarios cleanly to completion", () => {
      expect(Object.keys(KO_COMEDY_META).sort()).toEqual(
        [...KO_SCENARIO_IDS].sort(),
      );
      for (const id of KO_SCENARIO_IDS) {
        const meta = KO_COMEDY_META[id];
        expect(meta.title.trim().length).toBeGreaterThan(0);
        expect(meta.subtitle.trim().length).toBeGreaterThan(0);
        expect(meta.durationSec).toBeGreaterThanOrEqual(1.9);
        expect(meta.durationSec).toBeLessThanOrEqual(2.2);
      }

      const director = new KoComedyDirector();
      for (const id of KO_SCENARIO_IDS) {
        const res = director.triggerKoScenario({
          critterId: `c-${id}`,
          name: "Badger",
          position: { x: 14, y: 6, z: 18 },
          isWaterKo: id === "rubber_ducky_float",
          scenario: id,
        });
        expect(res.scenario).toBe(id);
        expect(res.title).toBe(KO_COMEDY_META[id].title);
        expect(res.subtitle).toBe(KO_COMEDY_META[id].subtitle);
        expect(director.hasActiveGags()).toBe(true);
        expect(director.group.children.length).toBe(1);
        assertZeroBoxGeometry(director.group);

        const steps = Math.ceil((res.durationSec + 0.3) / 0.1);
        for (let s = 0; s < steps; s++) {
          director.update(0.1);
          assertFiniteTransforms(director.group);
        }
        expect(director.hasActiveGags()).toBe(false);
        expect(director.group.children.length).toBe(0);
      }
      director.dispose();
    });

    it("auto-selects rubber_ducky_float on water KOs and honors explicit scenario override even on water", () => {
      const director = new KoComedyDirector();
      for (let i = 0; i < 6; i++) {
        const res = director.triggerKoScenario({
          critterId: `w-${i}`,
          name: "Mole",
          position: { x: 10, y: 1.8, z: 10 },
          isWaterKo: true,
        });
        expect(res.scenario).toBe("rubber_ducky_float");
        director.clear();
      }

      const overrideRes = director.triggerKoScenario({
        critterId: "w-override",
        name: "Mole",
        position: { x: 10, y: 1.8, z: 10 },
        isWaterKo: true,
        scenario: "ufo_abduction",
      });
      expect(overrideRes.scenario).toBe("ufo_abduction");
      director.dispose();
    });

    it("supports simultaneous multi-KO playback and handles edge dtSec values (0, -1, NaN, Infinity, 10)", () => {
      const director = new KoComedyDirector();
      director.triggerKoScenario({
        critterId: "p1",
        name: "Mole",
        position: { x: 10, y: 6, z: 10 },
        isWaterKo: false,
        scenario: "stratosphere_yeet",
      });
      director.triggerKoScenario({
        critterId: "p2",
        name: "Rat",
        position: { x: 20, y: 6, z: 15 },
        isWaterKo: false,
        scenario: "anvil_pancake",
      });
      director.triggerKoScenario({
        critterId: "p3",
        name: "Badger",
        position: { x: 30, y: 2, z: 20 },
        isWaterKo: true,
      });

      expect(director.group.children.length).toBe(3);
      expect(director.hasActiveGags()).toBe(true);
      assertZeroBoxGeometry(director.group);

      // Edge dtSec: 0, negative, NaN, Infinity must be safely ignored
      director.update(0);
      director.update(-1);
      director.update(Number.NaN);
      director.update(Number.POSITIVE_INFINITY);
      expect(director.hasActiveGags()).toBe(true);
      expect(director.group.children.length).toBe(3);

      // Large positive dtSec (10s) must finish all active gags cleanly without clamping to 0.1
      director.update(10);
      expect(director.hasActiveGags()).toBe(false);
      expect(director.group.children.length).toBe(0);
      director.dispose();
    });
  });

  describe("2. Non-Repeating Shuffled Land Deck (20 Consecutive Draws Across clear())", () => {
    it("cycles all 5 land scenarios per deck with zero rubber_ducky_float and zero consecutive repeats across reshuffles", () => {
      const director = new KoComedyDirector();
      const draws: KoScenarioId[] = [];

      for (let i = 0; i < 20; i++) {
        const res = director.triggerKoScenario({
          critterId: `land-${i}`,
          name: "Rat",
          position: { x: 12, y: 8, z: 12 },
          isWaterKo: false,
        });
        draws.push(res.scenario);
        director.clear();
      }

      expect(draws).not.toContain("rubber_ducky_float");

      for (let block = 0; block < 4; block++) {
        const slice = draws.slice(block * 5, (block + 1) * 5);
        expect(new Set(slice).size).toBe(5);
      }

      for (let i = 1; i < draws.length; i++) {
        expect(draws[i]).not.toBe(draws[i - 1]);
      }

      director.dispose();
    });
  });

  describe("3 & 4. Character Rings Removal, Preserved Overhead Beacon/Beams & Opt-In CritterRig KO Gag Hook", () => {
    it("has zero physical collar/badge rings across all 6 species (procedural + GLB), zero Aegis bubble, zero BoxGeometry, and preserves active_turn_beacon & drone_beacon_pillar", () => {
      for (const species of ALL_SPECIES) {
        const rig = new CritterRig(species, "#ff00ff", `Spec-${species}`, false);
        expect(rig.root.getObjectByName("glb_team_badge")).toBeUndefined();
        expect(rig.root.getObjectByName("team_collar")).toBeUndefined();
        expect(rig.root.getObjectByName("active_turn_beacon")).toBeDefined();
        expect(rig.root.getObjectByName("active_turn_ring")).toBeDefined();
        assertZeroBoxGeometry(rig.root);

        // Attach GLB twice sequentially — glb_team_badge must never appear
        for (let pass = 0; pass < 2; pass++) {
          const glb = new THREE.Group();
          glb.add(
            new THREE.Mesh(
              new THREE.SphereGeometry(0.5, 10, 8),
              new THREE.MeshStandardMaterial({ color: 0x999999 }),
            ),
          );
          rig.attachCustomModel(glb);
          expect(rig.root.getObjectByName("glb_team_badge")).toBeUndefined();
          expect(rig.root.getObjectByName("active_turn_beacon")).toBeDefined();
          expect(rig.root.getObjectByName("active_turn_ring")).toBeDefined();
        }

        // Equip all 8 mutations & all 5 apex synergies — zero aegis_shield_bubble and zero BoxGeometry
        for (const mut of MUTATION_IDS) {
          const slot =
            mut === "glider_wings" || mut === "rocket_pack"
              ? "back"
              : mut === "spring_paws" || mut === "strider_spurs"
                ? "legs"
                : mut === "twin_pod" || mut === "burrow_claws"
                  ? "offense"
                  : "crest";
          rig.applyMutations({ [slot]: mut }, null);
          expect(rig.root.getObjectByName("aegis_shield_bubble")).toBeUndefined();
          assertZeroBoxGeometry(rig.root);
        }
        for (const apex of ALL_APEX) {
          rig.applyMutations({}, apex);
          expect(rig.root.getObjectByName("aegis_shield_bubble")).toBeUndefined();
          assertZeroBoxGeometry(rig.root);
        }
        rig.dispose();
      }

      // Preserve vertical drone player light beams
      const vfx = new VfxSystem({ isSoftwareGl: true });
      vfx.syncDronePlayerBeacons(
        [
          {
            id: "p1",
            position: { x: 2, y: 3, z: 4 },
            color: "#38bdf8",
            isLocal: true,
            isActiveTurn: true,
          },
        ],
        true,
        0.5,
      );
      const beacon = vfx.group.getObjectByName("drone_beacon_p1");
      expect(beacon).toBeDefined();
      expect(beacon?.getObjectByName("drone_beacon_pillar")).toBeDefined();
      vfx.dispose();
    });

    it("preserves default 0.48s KO tumble without gag, applies opt-in anvil_pancake squash, restores on clear/respawn, and handles disposed rig mid-gag safely", () => {
      // Default KO without comedy gag finishes in 0.48s
      const defaultRig = new CritterRig("mole", "#38bdf8", "DefaultKo", false);
      defaultRig.setHp(0, 150, false);
      for (let i = 0; i < 6; i++) {
        defaultRig.updateAnimation(0.1, false, 0, false, 0);
      }
      expect(defaultRig.isPlayingKoAnimation()).toBe(false);
      defaultRig.dispose();

      // Opt-in comedy gag via KoComedyDirector (anvil_pancake)
      const gagRig = new CritterRig("badger", "#f97316", "Pancaked", false);
      const director = new KoComedyDirector();
      gagRig.setHp(0, 150, false);
      director.triggerKoScenario({
        critterId: "p-gag",
        name: "Pancaked",
        position: { x: 16, y: 8, z: 16 },
        isWaterKo: false,
        scenario: "anvil_pancake",
        rig: gagRig,
      });

      for (let i = 0; i < 7; i++) {
        director.update(0.1);
        gagRig.updateAnimation(0.1, false, 0, true, 0);
      }
      const bodyGroup = gagRig.root.getObjectByName("body_group");
      const beacon = gagRig.root.getObjectByName("active_turn_beacon");
      expect(gagRig.isPlayingKoAnimation()).toBe(true);
      expect(gagRig.isVisuallyActive()).toBe(true);
      expect(beacon?.visible).toBe(false);
      expect(bodyGroup?.scale.y ?? 1).toBeLessThan(0.2);

      // Clearing director mid-gag restores body_group scale to (1, 1, 1)
      director.clear();
      expect(bodyGroup?.scale.x).toBeCloseTo(1, 5);
      expect(bodyGroup?.scale.y).toBeCloseTo(1, 5);
      expect(bodyGroup?.scale.z).toBeCloseTo(1, 5);
      expect(bodyGroup?.position.y).toBeCloseTo(0, 5);

      // Respawn via setHp(..., true) mid-gag cancels gag cleanly
      director.triggerKoScenario({
        critterId: "p-respawn",
        name: "Pancaked",
        position: { x: 16, y: 8, z: 16 },
        isWaterKo: false,
        scenario: "balloon_deflate",
        rig: gagRig,
      });
      director.update(0.3);
      gagRig.setHp(150, 150, true);
      expect(gagRig.isPlayingKoAnimation()).toBe(false);
      expect(gagRig.isVisuallyActive()).toBe(true);
      expect(bodyGroup?.scale.y).toBeCloseTo(1, 5);

      // Disposing rig mid-gag must NOT throw on subsequent director.update() / clear()
      director.triggerKoScenario({
        critterId: "p-dispose",
        name: "Gone",
        position: { x: 10, y: 5, z: 10 },
        isWaterKo: false,
        scenario: "ufo_abduction",
        rig: gagRig,
      });
      director.update(0.2);
      gagRig.dispose();
      expect(() => {
        director.update(0.5);
        director.update(2.0);
        director.clear();
      }).not.toThrow();
      director.dispose();
    });

    it("guards mid-gag respawn (T3.8a) and subsequent non-gag KO tumble (T3.8b) against stale gag updates/cleanup", () => {
      const director = new KoComedyDirector();

      // T3.8a: respawn mid-gag + subsequent stale director.update(0.1) leaves live body_group untouched
      const rigA = new CritterRig("badger", "#f97316", "Respawned", false);
      rigA.setHp(0, 150, false);
      director.triggerKoScenario({
        critterId: "t38a",
        name: "Respawned",
        position: { x: 14, y: 8, z: 14 },
        isWaterKo: false,
        scenario: "anvil_pancake",
        rig: rigA,
      });
      director.update(0.6);
      const bodyA = rigA.root.getObjectByName("body_group");
      expect(bodyA?.scale.y ?? 1).toBeLessThan(0.2);

      // Respawn mid-gag before director.clear()
      rigA.setHp(150, 150, true);
      director.update(0.1);
      expect(rigA.isPlayingKoAnimation()).toBe(false);
      expect(rigA.isVisuallyActive()).toBe(true);
      expect(rigA.root.visible).toBe(true);
      expect(bodyA?.scale.x).toBeCloseTo(1, 5);
      expect(bodyA?.scale.y).toBeCloseTo(1, 5);
      expect(bodyA?.scale.z).toBeCloseTo(1, 5);
      expect(bodyA?.position.x).toBeCloseTo(0, 5);
      expect(bodyA?.position.y).toBeCloseTo(0, 5);
      expect(bodyA?.position.z).toBeCloseTo(0, 5);
      rigA.dispose();

      // T3.8b: respawn mid-gag -> re-KO without gag -> stale gag finishes -> must NOT abort new non-gag KO tumble
      const rigB = new CritterRig("mole", "#38bdf8", "ReKO", false);
      rigB.setHp(0, 150, false);
      const resB = director.triggerKoScenario({
        critterId: "t38b",
        name: "ReKO",
        position: { x: 18, y: 8, z: 18 },
        isWaterKo: false,
        scenario: "anvil_pancake",
        rig: rigB,
      });
      director.update(resB.durationSec - 0.1);
      // Respawn then immediately KO again without attaching a comedy gag
      rigB.setHp(150, 150, true);
      rigB.setHp(0, 150, false);
      expect(rigB.isPlayingKoAnimation()).toBe(true);
      expect(rigB.root.visible).toBe(true);

      // Stale gag completes and invokes rigB.clearKoGag(); new non-gag tumble must stay active
      director.update(0.25);
      expect(rigB.isPlayingKoAnimation()).toBe(true);
      expect(rigB.root.visible).toBe(true);

      // Normal 0.48s non-gag tumble still finishes cleanly on its own schedule
      for (let i = 0; i < 6; i++) {
        rigB.updateAnimation(0.1, false, 0, false, 0);
      }
      expect(rigB.isPlayingKoAnimation()).toBe(false);
      expect(rigB.root.visible).toBe(false);
      rigB.dispose();
      director.dispose();
    });
  });

  describe("5 & 6. SynthAudio.playKoComedySfx & SarcasticAnnouncer Scenario Commentary", () => {
    it("synthesizes audio nodes for all 6 KO scenarios with mock AudioContext and stays safe in headless Node", () => {
      const mock = createLightweightMockAudioContext();
      (globalThis as Record<string, unknown>).AudioContext = function MockCtor() {
        return mock.ctx;
      };

      const audio = new SynthAudio();
      for (const scenario of KO_SCENARIO_IDS) {
        const beforeOsc = mock.oscCount();
        const beforeSrc = mock.srcCount();
        expect(() =>
          audio.playKoComedySfx(scenario, { x: 12, y: 4, z: 12 }),
        ).not.toThrow();
        expect(mock.oscCount() + mock.srcCount()).toBeGreaterThan(
          beforeOsc + beforeSrc,
        );
      }
      audio.dispose();

      // Headless Node safety (no AudioContext)
      delete (globalThis as Record<string, unknown>).AudioContext;
      const headless = new SynthAudio();
      for (const scenario of KO_SCENARIO_IDS) {
        expect(() =>
          headless.playKoComedySfx(scenario, { x: 10, y: 4, z: 10 }),
        ).not.toThrow();
      }
      headless.dispose();
    });

    it("announces distinct comedic captions for all 6 scenarios while preserving 19 event kinds & 99 on-disk clip IDs", () => {
      expect(ANNOUNCER_EVENT_KINDS.length).toBe(19);
      expect(ANNOUNCER_CLIP_IDS.length).toBe(99);
      const validClips = new Set<string>(ANNOUNCER_CLIP_IDS);

      const announcer = new SarcasticAnnouncer({ now: () => 10_000 });
      const texts = new Set<string>();
      for (const scenario of KO_SCENARIO_IDS) {
        const cap = announcer.announce("ko", {
          actor: "Mole",
          target: "Badger",
          koScenario: scenario,
        });
        expect(cap).not.toBeNull();
        expect(cap?.tone).toBe("hype");
        expect(cap?.text).not.toMatch(/\{[a-zA-Z]+\}/);
        expect(validClips.has(cap?.clipId ?? "")).toBe(true);
        texts.add(cap?.text ?? "");
      }
      expect(texts.size).toBe(6);
      announcer.dispose();
    });
  });

  describe("7. Zero GPU Geometry & Material Leaks (Dispose Spies)", () => {
    it("disposes every geometry and material on natural completion across all 6 scenarios", () => {
      const director = new KoComedyDirector();
      for (const scenario of KO_SCENARIO_IDS) {
        const res = director.triggerKoScenario({
          critterId: `leak-${scenario}`,
          name: "Mole",
          position: { x: 12, y: 6, z: 12 },
          isWaterKo: scenario === "rubber_ducky_float",
          scenario,
        });
        const { geoSpies, matSpies } = collectDisposeSpies(director.group);
        expect(geoSpies.length).toBeGreaterThan(0);
        expect(matSpies.length).toBeGreaterThan(0);

        director.update(res.durationSec + 0.25);

        expect(director.group.children.length).toBe(0);
        expect(director.hasActiveGags()).toBe(false);
        for (const spy of geoSpies) expect(spy).toHaveBeenCalledTimes(1);
        for (const spy of matSpies) expect(spy).toHaveBeenCalledTimes(1);
      }
      director.dispose();
    });

    it("disposes every geometry and material on clear() and dispose() mid-gag", () => {
      const director = new KoComedyDirector();
      director.triggerKoScenario({
        critterId: "mid-1",
        name: "Mole",
        position: { x: 8, y: 5, z: 8 },
        isWaterKo: false,
        scenario: "spring_ejector",
      });
      director.triggerKoScenario({
        critterId: "mid-2",
        name: "Rat",
        position: { x: 16, y: 5, z: 16 },
        isWaterKo: false,
        scenario: "ufo_abduction",
      });
      const clearSpies = collectDisposeSpies(director.group);
      director.clear();
      expect(director.group.children.length).toBe(0);
      expect(director.hasActiveGags()).toBe(false);
      for (const spy of clearSpies.geoSpies) expect(spy).toHaveBeenCalledTimes(1);
      for (const spy of clearSpies.matSpies) expect(spy).toHaveBeenCalledTimes(1);

      director.triggerKoScenario({
        critterId: "mid-3",
        name: "Badger",
        position: { x: 12, y: 2, z: 12 },
        isWaterKo: true,
      });
      const disposeSpies = collectDisposeSpies(director.group);
      director.dispose();
      expect(director.group.children.length).toBe(0);
      expect(director.hasActiveGags()).toBe(false);
      for (const spy of disposeSpies.geoSpies) expect(spy).toHaveBeenCalledTimes(1);
      for (const spy of disposeSpies.matSpies) expect(spy).toHaveBeenCalledTimes(1);
    });
  });

  describe("8. ShotPlaybackController & MatchEventDispatcher KO Comedy, Species Skill, Coin Cache & Cycle-4 Overdrive", () => {
    it("wires ShotPlaybackController KO comedy (holdAfterSec >= 1.9, SFX, comedic callout, announcer koScenario)", () => {
      const world = new SdfWorld(7, "emerald_spire", "duel");
      const director = new KoComedyDirector();
      const koComedySpy = vi.fn((params) =>
        director.triggerKoScenario({ ...params, scenario: "anvil_pancake" }),
      );
      const koSfxSpy = vi.fn();
      const announceSpy = vi.fn();
      const calloutSpy = vi.fn();

      const services: ShotPlaybackServices = {
        getWorld: () => world,
        getLocalPlayerId: () => "p1",
        getAimPower: () => 0.7,
        getDronePing: () => null,
        getGadgetColor: () => 0x38bdf8,
        vfx: {
          clearScatterBomblets: vi.fn(),
          spawnExplosion: vi.fn(),
          spawnWindShotgunBlast: vi.fn(),
          spawnBoreDebris: vi.fn(),
          spawnScatterBounceSpark: vi.fn(),
          spawnScatterSplit: vi.fn(),
          syncScatterBomblets: vi.fn(),
          setProjectileVisual: vi.fn(),
          spawnSplash: vi.fn(),
          spawnNapalmBurst: vi.fn(),
          spawnLightningBolt: vi.fn(),
          spawnMeteorImpact: vi.fn(),
          spawnSingularityPulse: vi.fn(),
          spawnAcornNuke: vi.fn(),
        } as unknown as ShotPlaybackServices["vfx"],
        audio: {
          playLaunch: vi.fn(),
          playSpeciesSkill: vi.fn(),
          playKoComedySfx: koSfxSpy,
          playNukeKlaxon: vi.fn(),
          playDrillGrindTick: vi.fn(),
          playScatterBounce: vi.fn(),
          playScatterSplit: vi.fn(),
          playSplash: vi.fn(),
          playSadTrombone: vi.fn(),
          playAirhorn: vi.fn(),
          playStinger: vi.fn(),
          playHitConfirm: vi.fn(),
          playDirectHit: vi.fn(),
          playMutationChime: vi.fn(),
          playSuperImpact: vi.fn(),
          playExplosion: vi.fn(),
        } as unknown as ShotPlaybackServices["audio"],
        announcer: { announce: announceSpy } as unknown as ShotPlaybackServices["announcer"],
        cameraRig: new CameraRig(),
        hud: {
          setChipcamActive: vi.fn(),
          triggerHitmarker: vi.fn(),
          showToast: vi.fn(),
          pushCombatFeed: vi.fn(),
          triggerDamageVignette: vi.fn(),
        } as unknown as ShotPlaybackServices["hud"],
        chipcam: new ChipcamController(),
        rigSync: {
          get: () => undefined,
          collectLivePositions: () => new Map<string, Vec3>(),
        } as unknown as ShotPlaybackServices["rigSync"],
        spawnWorldPopup: vi.fn(),
        flushPendingCarves: vi.fn(),
        applyBoreSlices: vi.fn(),
        flushDirtyShoreline: vi.fn(),
        syncLocalPosAfterHit: vi.fn(),
        dispatchDeferredEvent: vi.fn(),
        onCombatCallout: calloutSpy,
        onKoComedy: koComedySpy,
      };

      const controller = new ShotPlaybackController(services);
      const state = {
        phase: "RESOLVING",
        mode: "ffa",
        waterLevel: 1.8,
        critters: [
          makeCritter({ id: "p1", name: "Mole" }),
          makeCritter({ id: "p2", name: "Badger", alive: false, hp: 0 }),
          makeCritter({ id: "p3", name: "Rat" }),
        ],
      } as unknown as MatchState;

      const sim: ShotSimulationResult = {
        path: [
          { x: 10, y: 10, z: 10 },
          { x: 20, y: 10, z: 20 },
        ],
        durationSec: 0.3,
        carveOps: [],
        impacts: [
          {
            time: 0.3,
            position: { x: 20, y: 10, z: 20 },
            carveOp: null,
            baseDamage: 60,
            damageRadius: 2.5,
            knockback: 8,
          },
        ],
        hits: [
          {
            critterId: "p2",
            damage: 60,
            knockbackVelocity: { x: 2, y: 4, z: 0 },
            newPosition: { x: 20, y: 10, z: 20 },
            newHp: 0,
            drowned: false,
            knockedOut: true,
          },
        ],
      };

      controller.beginShot({
        shooterId: "p1",
        gadgetId: "gale_mortar",
        simulation: sim,
        matchState: state,
        hasBatchRoundEnd: false,
      });
      controller.advance(0.35, 0.35, state);

      expect(koComedySpy).toHaveBeenCalledTimes(1);
      expect(controller.playback?.holdAfterSec ?? 0).toBeGreaterThanOrEqual(1.9);
      expect(koSfxSpy).toHaveBeenCalledWith("anvil_pancake", expect.any(Object));
      expect(calloutSpy).toHaveBeenCalledWith(
        "PANCAKED!",
        expect.stringContaining("Badger"),
        "ko",
      );
      expect(announceSpy).toHaveBeenCalledWith(
        "ko",
        expect.objectContaining({ koScenario: "anvil_pancake" }),
      );
      director.dispose();
    });

    it("handles OVERDRIVE_GRANTED (Cycle 4), coin_cache pods, SPECIES_SKILL_USED (updraft_dive with simulation & no rubber-band), CRITTER_ENGULFED rubber ducky, and fatal HAZARD_TRIGGERED KOs in MatchEventDispatcher", () => {
      const world = new SdfWorld(9, "emerald_spire", "duel");
      const showTurnBanner = vi.fn();
      const showToast = vi.fn();
      const pushCombatFeed = vi.fn();
      const spawnWorldPopup = vi.fn();
      const playKoComedySfx = vi.fn();
      const playSpeciesSkill = vi.fn();
      const announce = vi.fn();
      const snapTo = vi.fn();
      const syncLocalPosAfterHit = vi.fn();
      const onKoComedy = vi.fn((p) => ({
        scenario: p.scenario ?? (p.isWaterKo ? "rubber_ducky_float" : "spring_ejector"),
        title: p.isWaterKo ? "BATH TIME!" : "BOINGED OUT!",
        subtitle: "Funny exit!",
        durationSec: 2.0,
      }));
      const onCombatCallout = vi.fn();

      let currentState = {
        phase: "ACTIVE",
        mode: "ffa",
        round: 2,
        waterLevel: 1.8,
        critters: [
          makeCritter({
            id: "p1",
            name: "Squirrel",
            species: "glider_squirrel",
            speciesSkillId: "updraft_dive",
            position: { x: 20, y: 20, z: 20 },
          }),
          makeCritter({
            id: "p2",
            name: "Badger",
            alive: false,
            hp: 0,
            position: { x: 15, y: 1.5, z: 15 },
          }),
          makeCritter({
            id: "p3",
            name: "Rat",
            alive: false,
            hp: 0,
            position: { x: 24, y: 8, z: 24 },
          }),
        ],
      } as unknown as MatchState;

      const dispatcherRef: { current: MatchEventDispatcher | null } = {
        current: null,
      };
      const shotController = new ShotPlaybackController({
        getWorld: () => world,
        getLocalPlayerId: () => "p1",
        getAimPower: () => 0.7,
        getDronePing: () => null,
        getGadgetColor: () => 0x38bdf8,
        vfx: {
          clearScatterBomblets: vi.fn(),
          spawnExplosion: vi.fn(),
          spawnWindShotgunBlast: vi.fn(),
          spawnBoreDebris: vi.fn(),
          spawnScatterBounceSpark: vi.fn(),
          spawnScatterSplit: vi.fn(),
          syncScatterBomblets: vi.fn(),
          setProjectileVisual: vi.fn(),
          spawnSplash: vi.fn(),
          spawnNapalmBurst: vi.fn(),
          spawnLightningBolt: vi.fn(),
          spawnMeteorImpact: vi.fn(),
          spawnSingularityPulse: vi.fn(),
          spawnAcornNuke: vi.fn(),
        } as unknown as ShotPlaybackServices["vfx"],
        audio: {
          playLaunch: vi.fn(),
          playSpeciesSkill,
          playKoComedySfx,
          playNukeKlaxon: vi.fn(),
          playDrillGrindTick: vi.fn(),
          playScatterBounce: vi.fn(),
          playScatterSplit: vi.fn(),
          playSplash: vi.fn(),
          playSadTrombone: vi.fn(),
          playAirhorn: vi.fn(),
          playStinger: vi.fn(),
          playHitConfirm: vi.fn(),
          playDirectHit: vi.fn(),
          playMutationChime: vi.fn(),
          playSuperImpact: vi.fn(),
          playExplosion: vi.fn(),
        } as unknown as ShotPlaybackServices["audio"],
        announcer: { announce } as unknown as ShotPlaybackServices["announcer"],
        cameraRig: new CameraRig(),
        hud: {
          setChipcamActive: vi.fn(),
          triggerHitmarker: vi.fn(),
          showToast,
          pushCombatFeed,
          triggerDamageVignette: vi.fn(),
        } as unknown as ShotPlaybackServices["hud"],
        chipcam: new ChipcamController(),
        rigSync: {
          get: () => undefined,
          collectLivePositions: () => new Map<string, Vec3>(),
        } as unknown as ShotPlaybackServices["rigSync"],
        spawnWorldPopup,
        flushPendingCarves: vi.fn(),
        applyBoreSlices: vi.fn(),
        flushDirtyShoreline: vi.fn(),
        syncLocalPosAfterHit,
        dispatchDeferredEvent: (ev) =>
          dispatcherRef.current?.executeImmediateImpactEvent(ev),
        onCombatCallout,
        onKoComedy,
      });

      const refs: MatchEventStateRefs = {
        getMatchState: () => currentState,
        setMatchState: (s) => {
          currentState = s;
        },
        getWorld: () => world,
        getLocalPlayerId: () => "p1",
        getLastTurnPhase: () => "ACTIVE",
        setLastTurnPhase: vi.fn(),
        getLastActivePlayerId: () => "p1",
        setLastActivePlayerId: vi.fn(),
        getLastActivePlayerName: () => "Squirrel",
        setLastActivePlayerName: vi.fn(),
        getShotFiredThisActiveTurn: () => false,
        setShotFiredThisActiveTurn: vi.fn(),
        setSelectedGadget: vi.fn(),
        syncInputGameplayActive: vi.fn(),
        spawnWorldPopup,
        grappleGlides: new Map(),
        movement: {
          pos: new THREE.Vector3(20, 10, 20),
          lastSyncedPos: new THREE.Vector3(20, 10, 20),
          snapTo,
          launchGeyser: vi.fn(),
        } as unknown as MatchEventStateRefs["movement"],
        shotController,
        rigSync: {
          get: () => ({ triggerHitFlash: vi.fn() }),
          getLivePosition: (c: CritterState) => c.position,
        } as unknown as MatchEventStateRefs["rigSync"],
        vfx: {
          spawnSplash: vi.fn(),
          spawnExplosion: vi.fn(),
          spawnBarrelExplosion: vi.fn(),
          spawnGeyserBurst: vi.fn(),
          spawnKoBurst: vi.fn(),
          setGrappleTether: vi.fn(),
        } as unknown as MatchEventStateRefs["vfx"],
        audio: {
          playOverdriveAlert: vi.fn(),
          playNukeKlaxon: vi.fn(),
          playMutationChime: vi.fn(),
          playSplash: vi.fn(),
          playSplashBoing: vi.fn(),
          playStinger: vi.fn(),
          playExplosion: vi.fn(),
          playLaunch: vi.fn(),
          playSpeciesSkill,
          playKoComedySfx,
          playSadTrombone: vi.fn(),
          playUiClick: vi.fn(),
          playCoinEarned: vi.fn(),
          playShopBuy: vi.fn(),
          playHealChime: vi.fn(),
          playFloodRumble: vi.fn(),
        } as unknown as MatchEventStateRefs["audio"],
        announcer: { announce } as unknown as MatchEventStateRefs["announcer"],
        cameraRig: new CameraRig(),
        hud: {
          showTurnBanner,
          showToast,
          pushCombatFeed,
          setArmoryOpen: vi.fn(),
          triggerDamageVignette: vi.fn(),
        } as unknown as MatchEventStateRefs["hud"],
        input: {} as unknown as MatchEventStateRefs["input"],
        onKoComedy,
        onCombatCallout,
      };

      const dispatcher = new MatchEventDispatcher(refs);
      dispatcherRef.current = dispatcher;
      const updraftSim: ShotSimulationResult = {
        path: [
          { x: 20, y: 18, z: 20 },
          { x: 20, y: 10, z: 20 },
        ],
        durationSec: 0.4,
        carveOps: [],
        impacts: [
          {
            time: 0.35,
            position: { x: 20, y: 10, z: 20 },
            carveOp: null,
            baseDamage: 34,
            damageRadius: 2.6,
            knockback: 9,
          },
        ],
        hits: [],
      };
      const events: EngineEvent[] = [
        { type: "OVERDRIVE_GRANTED", round: 2, gadgetId: "thunder_barrage" },
        {
          type: "EVO_POD_SPAWNED",
          pod: {
            id: "coin-1",
            kind: "coin_cache",
            position: { x: 10, y: 12, z: 10 },
            collected: false,
            spawnedAtTurn: 3,
            parachuting: true,
          },
        },
        {
          type: "EVO_POD_COLLECTED",
          playerId: "p1",
          podId: "coin-1",
          podKind: "coin_cache",
        },
        {
          type: "SPECIES_SKILL_USED",
          playerId: "p1",
          skillId: "updraft_dive",
          origin: { x: 20, y: 10, z: 20 },
          destination: { x: 20, y: 20, z: 20 },
          simulation: updraftSim,
        },
        {
          type: "CRITTER_ENGULFED",
          playerId: "p2",
          position: { x: 15, y: 1.5, z: 15 },
          waterLevel: 1.8,
        },
        {
          type: "HAZARD_TRIGGERED",
          hazardId: "h-1",
          hazardType: "blast_barrel",
          position: { x: 24, y: 8, z: 24 },
          affectedCritterIds: ["p3"],
        },
      ];

      dispatcher.dispatchBatch(events);

      // Non-turn-ending updraft_dive snaps ONCE at cast time and never stores casterDestination
      expect(snapTo).toHaveBeenCalledTimes(1);
      expect(snapTo).toHaveBeenCalledWith({ x: 20, y: 20, z: 20 }, true);
      expect(shotController.playback?.casterDestination).toBeUndefined();

      // Advance past pinecone impact (t = 0.35s) and completion: must NOT rubber-band local player back up!
      shotController.advance(0.45, 0.45, currentState);
      expect(syncLocalPosAfterHit).not.toHaveBeenCalled();
      expect(snapTo).toHaveBeenCalledTimes(1);

      expect(showTurnBanner).toHaveBeenCalledWith(
        `CYCLE ${OVERDRIVE_TRIGGER_CYCLE} · OVERDRIVE!`,
        expect.any(String),
        "retreat",
      );
      expect(showTurnBanner).toHaveBeenCalledWith(
        "COIN CACHE DROPPED!",
        expect.stringContaining("+45 Siege Coins"),
        "pod",
      );
      expect(spawnWorldPopup).toHaveBeenCalledWith(
        expect.any(Object),
        "+45 COINS!",
        "event",
      );
      expect(spawnWorldPopup).toHaveBeenCalledWith(
        expect.any(Object),
        "SPLASH KO!",
        "damage",
      );
      expect(playSpeciesSkill).toHaveBeenCalledWith(
        "updraft_dive",
        expect.any(Object),
      );
      expect(onKoComedy).toHaveBeenCalledWith(
        expect.objectContaining({
          critterId: "p2",
          isWaterKo: true,
          scenario: "rubber_ducky_float",
        }),
      );
      expect(onKoComedy).toHaveBeenCalledWith(
        expect.objectContaining({
          critterId: "p3",
          isWaterKo: false,
        }),
      );
      expect(playKoComedySfx).toHaveBeenCalledWith(
        "rubber_ducky_float",
        expect.any(Object),
      );
      expect(onCombatCallout).toHaveBeenCalledWith(
        "BATH TIME!",
        expect.stringContaining("Badger"),
        "ko",
      );
      expect(onCombatCallout).toHaveBeenCalledWith(
        "BOINGED OUT!",
        expect.stringContaining("Rat"),
        "ko",
      );
      expect(announce).toHaveBeenCalledWith(
        "drown_ko",
        expect.objectContaining({ koScenario: "rubber_ducky_float" }),
      );
    });

    it("prefers authoritative post-impact state position over casterDestination for turn-ending seismic_tunnel", () => {
      const world = new SdfWorld(11, "emerald_spire", "duel");
      const syncLocalPosAfterHit = vi.fn();
      const snapTo = vi.fn();

      // Authoritative state reflects caster displaced by a Blast Barrel from (30,10,20) to (36,12,24)
      const displacedPos: Vec3 = { x: 36, y: 12, z: 24 };
      const preBarrelDest: Vec3 = { x: 30, y: 10, z: 20 };
      let currentState = {
        phase: "RESOLVING",
        mode: "ffa",
        round: 1,
        waterLevel: 1.8,
        critters: [
          makeCritter({
            id: "p1",
            name: "Mole",
            species: "mole",
            speciesSkillId: "seismic_tunnel",
            position: displacedPos,
          }),
          makeCritter({ id: "p2", name: "Badger" }),
        ],
      } as unknown as MatchState;

      const dispatcherRef: { current: MatchEventDispatcher | null } = {
        current: null,
      };
      const shotController = new ShotPlaybackController({
        getWorld: () => world,
        getLocalPlayerId: () => "p1",
        getAimPower: () => 0.7,
        getDronePing: () => null,
        getGadgetColor: () => 0x38bdf8,
        vfx: {
          clearScatterBomblets: vi.fn(),
          spawnExplosion: vi.fn(),
          spawnWindShotgunBlast: vi.fn(),
          spawnBoreDebris: vi.fn(),
          spawnScatterBounceSpark: vi.fn(),
          spawnScatterSplit: vi.fn(),
          syncScatterBomblets: vi.fn(),
          setProjectileVisual: vi.fn(),
          spawnSplash: vi.fn(),
          spawnNapalmBurst: vi.fn(),
          spawnLightningBolt: vi.fn(),
          spawnMeteorImpact: vi.fn(),
          spawnSingularityPulse: vi.fn(),
          spawnAcornNuke: vi.fn(),
        } as unknown as ShotPlaybackServices["vfx"],
        audio: {
          playLaunch: vi.fn(),
          playSpeciesSkill: vi.fn(),
          playKoComedySfx: vi.fn(),
          playNukeKlaxon: vi.fn(),
          playDrillGrindTick: vi.fn(),
          playScatterBounce: vi.fn(),
          playScatterSplit: vi.fn(),
          playSplash: vi.fn(),
          playSadTrombone: vi.fn(),
          playAirhorn: vi.fn(),
          playStinger: vi.fn(),
          playHitConfirm: vi.fn(),
          playDirectHit: vi.fn(),
          playMutationChime: vi.fn(),
          playSuperImpact: vi.fn(),
          playExplosion: vi.fn(),
        } as unknown as ShotPlaybackServices["audio"],
        announcer: { announce: vi.fn() } as unknown as ShotPlaybackServices["announcer"],
        cameraRig: new CameraRig(),
        hud: {
          setChipcamActive: vi.fn(),
          triggerHitmarker: vi.fn(),
          showToast: vi.fn(),
          pushCombatFeed: vi.fn(),
          triggerDamageVignette: vi.fn(),
        } as unknown as ShotPlaybackServices["hud"],
        chipcam: new ChipcamController(),
        rigSync: {
          get: () => undefined,
          collectLivePositions: () => new Map<string, Vec3>(),
        } as unknown as ShotPlaybackServices["rigSync"],
        spawnWorldPopup: vi.fn(),
        flushPendingCarves: vi.fn(),
        applyBoreSlices: vi.fn(),
        flushDirtyShoreline: vi.fn(),
        syncLocalPosAfterHit,
        dispatchDeferredEvent: (ev) =>
          dispatcherRef.current?.executeImmediateImpactEvent(ev),
      });

      const dispatcher = new MatchEventDispatcher({
        getMatchState: () => currentState,
        setMatchState: (s) => {
          currentState = s;
        },
        getWorld: () => world,
        getLocalPlayerId: () => "p1",
        getLastTurnPhase: () => "ACTIVE",
        setLastTurnPhase: vi.fn(),
        getLastActivePlayerId: () => "p1",
        setLastActivePlayerId: vi.fn(),
        getLastActivePlayerName: () => "Mole",
        setLastActivePlayerName: vi.fn(),
        getShotFiredThisActiveTurn: () => false,
        setShotFiredThisActiveTurn: vi.fn(),
        setSelectedGadget: vi.fn(),
        syncInputGameplayActive: vi.fn(),
        spawnWorldPopup: vi.fn(),
        grappleGlides: new Map(),
        movement: {
          pos: new THREE.Vector3(20, 10, 20),
          lastSyncedPos: new THREE.Vector3(20, 10, 20),
          snapTo,
          launchGeyser: vi.fn(),
        } as unknown as MatchEventStateRefs["movement"],
        shotController,
        rigSync: {
          get: () => ({ triggerHitFlash: vi.fn() }),
          getLivePosition: (c: CritterState) => c.position,
        } as unknown as MatchEventStateRefs["rigSync"],
        vfx: {
          spawnSplash: vi.fn(),
          spawnExplosion: vi.fn(),
          spawnBarrelExplosion: vi.fn(),
          spawnGeyserBurst: vi.fn(),
          spawnKoBurst: vi.fn(),
          setGrappleTether: vi.fn(),
        } as unknown as MatchEventStateRefs["vfx"],
        audio: {
          playOverdriveAlert: vi.fn(),
          playNukeKlaxon: vi.fn(),
          playMutationChime: vi.fn(),
          playSplash: vi.fn(),
          playSplashBoing: vi.fn(),
          playStinger: vi.fn(),
          playExplosion: vi.fn(),
          playLaunch: vi.fn(),
          playSpeciesSkill: vi.fn(),
          playKoComedySfx: vi.fn(),
          playSadTrombone: vi.fn(),
          playUiClick: vi.fn(),
          playCoinEarned: vi.fn(),
          playShopBuy: vi.fn(),
          playHealChime: vi.fn(),
          playFloodRumble: vi.fn(),
        } as unknown as MatchEventStateRefs["audio"],
        announcer: { announce: vi.fn() } as unknown as MatchEventStateRefs["announcer"],
        cameraRig: new CameraRig(),
        hud: {
          showTurnBanner: vi.fn(),
          showToast: vi.fn(),
          pushCombatFeed: vi.fn(),
          setArmoryOpen: vi.fn(),
          triggerDamageVignette: vi.fn(),
        } as unknown as MatchEventStateRefs["hud"],
        input: {} as unknown as MatchEventStateRefs["input"],
      });
      dispatcherRef.current = dispatcher;

      dispatcher.dispatchBatch([
        {
          type: "SPECIES_SKILL_USED",
          playerId: "p1",
          skillId: "seismic_tunnel",
          origin: { x: 20, y: 10, z: 20 },
          destination: preBarrelDest,
          simulation: {
            path: [
              { x: 20, y: 10, z: 20 },
              preBarrelDest,
            ],
            durationSec: 0.35,
            carveOps: [],
            impacts: [
              {
                time: 0.3,
                position: preBarrelDest,
                carveOp: null,
                baseDamage: 28,
                damageRadius: 2.5,
                knockback: 14,
              },
            ],
            hits: [],
          },
        },
      ]);

      expect(snapTo).not.toHaveBeenCalled();
      expect(shotController.playback?.casterDestination).toEqual(preBarrelDest);

      shotController.advance(0.4, 0.4, currentState);
      expect(syncLocalPosAfterHit).toHaveBeenCalledTimes(1);
      expect(syncLocalPosAfterHit).toHaveBeenCalledWith(displacedPos);
    });

    it("deduplicates KO comedy across chained Blast Barrels, Shot+Hazard, and Engulf+Hazard, and resets cleanly across rounds & respawns", () => {
      const world = new SdfWorld(13, "emerald_spire", "duel");
      const onKoComedy = vi.fn((p) => ({
        scenario: p.scenario ?? (p.isWaterKo ? "rubber_ducky_float" : "spring_ejector"),
        title: p.isWaterKo ? "BATH TIME!" : "BOINGED OUT!",
        subtitle: "Funny exit!",
        durationSec: 2.0,
      }));
      const playKoComedySfx = vi.fn();
      const onCombatCallout = vi.fn();
      const announce = vi.fn();

      let currentState = {
        phase: "RESOLVING",
        mode: "ffa",
        round: 1,
        waterLevel: 1.8,
        critters: [
          makeCritter({ id: "p1", name: "Mole", alive: true, hp: 150 }),
          makeCritter({
            id: "p2",
            name: "Badger",
            alive: false,
            hp: 0,
            position: { x: 18, y: 8, z: 18 },
          }),
          makeCritter({
            id: "p3",
            name: "Rat",
            alive: false,
            hp: 0,
            position: { x: 22, y: 8, z: 22 },
          }),
          makeCritter({
            id: "p4",
            name: "Hedgehog",
            alive: false,
            hp: 0,
            position: { x: 26, y: 1.5, z: 26 },
          }),
        ],
      } as unknown as MatchState;

      const dispatcherRef: { current: MatchEventDispatcher | null } = {
        current: null,
      };
      const shotController = new ShotPlaybackController({
        getWorld: () => world,
        getLocalPlayerId: () => "p1",
        getAimPower: () => 0.7,
        getDronePing: () => null,
        getGadgetColor: () => 0x38bdf8,
        vfx: {
          clearScatterBomblets: vi.fn(),
          spawnExplosion: vi.fn(),
          spawnWindShotgunBlast: vi.fn(),
          spawnBoreDebris: vi.fn(),
          spawnScatterBounceSpark: vi.fn(),
          spawnScatterSplit: vi.fn(),
          syncScatterBomblets: vi.fn(),
          setProjectileVisual: vi.fn(),
          spawnSplash: vi.fn(),
          spawnNapalmBurst: vi.fn(),
          spawnLightningBolt: vi.fn(),
          spawnMeteorImpact: vi.fn(),
          spawnSingularityPulse: vi.fn(),
          spawnAcornNuke: vi.fn(),
        } as unknown as ShotPlaybackServices["vfx"],
        audio: {
          playLaunch: vi.fn(),
          playSpeciesSkill: vi.fn(),
          playKoComedySfx,
          playNukeKlaxon: vi.fn(),
          playDrillGrindTick: vi.fn(),
          playScatterBounce: vi.fn(),
          playScatterSplit: vi.fn(),
          playSplash: vi.fn(),
          playSadTrombone: vi.fn(),
          playAirhorn: vi.fn(),
          playStinger: vi.fn(),
          playHitConfirm: vi.fn(),
          playDirectHit: vi.fn(),
          playMutationChime: vi.fn(),
          playSuperImpact: vi.fn(),
          playExplosion: vi.fn(),
        } as unknown as ShotPlaybackServices["audio"],
        announcer: { announce } as unknown as ShotPlaybackServices["announcer"],
        cameraRig: new CameraRig(),
        hud: {
          setChipcamActive: vi.fn(),
          triggerHitmarker: vi.fn(),
          showToast: vi.fn(),
          pushCombatFeed: vi.fn(),
          triggerDamageVignette: vi.fn(),
        } as unknown as ShotPlaybackServices["hud"],
        chipcam: new ChipcamController(),
        rigSync: {
          get: () => undefined,
          collectLivePositions: () => new Map<string, Vec3>(),
        } as unknown as ShotPlaybackServices["rigSync"],
        spawnWorldPopup: vi.fn(),
        flushPendingCarves: vi.fn(),
        applyBoreSlices: vi.fn(),
        flushDirtyShoreline: vi.fn(),
        syncLocalPosAfterHit: vi.fn(),
        dispatchDeferredEvent: (ev) =>
          dispatcherRef.current?.executeImmediateImpactEvent(ev),
        onCombatCallout,
        onKoComedy,
      });

      const dispatcher = new MatchEventDispatcher({
        getMatchState: () => currentState,
        setMatchState: (s) => {
          currentState = s;
        },
        getWorld: () => world,
        getLocalPlayerId: () => "p1",
        getLastTurnPhase: () => "ACTIVE",
        setLastTurnPhase: vi.fn(),
        getLastActivePlayerId: () => "p1",
        setLastActivePlayerId: vi.fn(),
        getLastActivePlayerName: () => "Mole",
        setLastActivePlayerName: vi.fn(),
        getShotFiredThisActiveTurn: () => false,
        setShotFiredThisActiveTurn: vi.fn(),
        setSelectedGadget: vi.fn(),
        syncInputGameplayActive: vi.fn(),
        spawnWorldPopup: vi.fn(),
        grappleGlides: new Map(),
        movement: {
          pos: new THREE.Vector3(20, 10, 20),
          lastSyncedPos: new THREE.Vector3(20, 10, 20),
          snapTo: vi.fn(),
          launchGeyser: vi.fn(),
        } as unknown as MatchEventStateRefs["movement"],
        shotController,
        rigSync: {
          get: () => ({ triggerHitFlash: vi.fn() }),
          getLivePosition: (c: CritterState) => c.position,
        } as unknown as MatchEventStateRefs["rigSync"],
        vfx: {
          spawnSplash: vi.fn(),
          spawnExplosion: vi.fn(),
          spawnBarrelExplosion: vi.fn(),
          spawnGeyserBurst: vi.fn(),
          spawnKoBurst: vi.fn(),
          setGrappleTether: vi.fn(),
        } as unknown as MatchEventStateRefs["vfx"],
        audio: {
          playOverdriveAlert: vi.fn(),
          playNukeKlaxon: vi.fn(),
          playMutationChime: vi.fn(),
          playSplash: vi.fn(),
          playSplashBoing: vi.fn(),
          playStinger: vi.fn(),
          playExplosion: vi.fn(),
          playLaunch: vi.fn(),
          playSpeciesSkill: vi.fn(),
          playKoComedySfx,
          playSadTrombone: vi.fn(),
          playUiClick: vi.fn(),
          playCoinEarned: vi.fn(),
          playShopBuy: vi.fn(),
          playHealChime: vi.fn(),
          playFloodRumble: vi.fn(),
        } as unknown as MatchEventStateRefs["audio"],
        announcer: { announce } as unknown as MatchEventStateRefs["announcer"],
        cameraRig: new CameraRig(),
        hud: {
          showTurnBanner: vi.fn(),
          showToast: vi.fn(),
          pushCombatFeed: vi.fn(),
          setArmoryOpen: vi.fn(),
          triggerDamageVignette: vi.fn(),
        } as unknown as MatchEventStateRefs["hud"],
        input: {} as unknown as MatchEventStateRefs["input"],
        onKoComedy,
        onCombatCallout,
      });
      dispatcherRef.current = dispatcher;

      // (a) Chained Blast Barrels both listing fatally KO'd p2 -> strictly ONCE
      dispatcher.dispatchBatch([
        {
          type: "HAZARD_TRIGGERED",
          hazardId: "barrel-1",
          hazardType: "blast_barrel",
          position: { x: 18, y: 8, z: 18 },
          affectedCritterIds: ["p2"],
        },
        {
          type: "HAZARD_TRIGGERED",
          hazardId: "barrel-2",
          hazardType: "blast_barrel",
          position: { x: 19, y: 8, z: 18 },
          affectedCritterIds: ["p2"],
        },
      ]);
      expect(onKoComedy).toHaveBeenCalledTimes(1);
      expect(playKoComedySfx).toHaveBeenCalledTimes(1);
      expect(onCombatCallout).toHaveBeenCalledTimes(1);

      // (b) Engulf + Hazard for the same critter p4 -> strictly ONCE
      onKoComedy.mockClear();
      playKoComedySfx.mockClear();
      onCombatCallout.mockClear();
      dispatcher.dispatchBatch([
        {
          type: "CRITTER_ENGULFED",
          playerId: "p4",
          position: { x: 26, y: 1.5, z: 26 },
          waterLevel: 1.8,
        },
        {
          type: "HAZARD_TRIGGERED",
          hazardId: "barrel-3",
          hazardType: "blast_barrel",
          position: { x: 26, y: 2, z: 26 },
          affectedCritterIds: ["p4"],
        },
      ]);
      expect(onKoComedy).toHaveBeenCalledTimes(1);
      expect(playKoComedySfx).toHaveBeenCalledTimes(1);
      expect(onCombatCallout).toHaveBeenCalledTimes(1);

      // (c) SHOT_RESOLVED KO + deferred HAZARD_TRIGGERED for p3 -> strictly ONCE
      onKoComedy.mockClear();
      playKoComedySfx.mockClear();
      onCombatCallout.mockClear();
      dispatcher.dispatchBatch([
        {
          type: "SHOT_RESOLVED",
          shooterId: "p1",
          gadgetId: "gale_mortar",
          simulation: {
            path: [
              { x: 10, y: 10, z: 10 },
              { x: 22, y: 8, z: 22 },
            ],
            durationSec: 0.3,
            carveOps: [],
            impacts: [
              {
                time: 0.3,
                position: { x: 22, y: 8, z: 22 },
                carveOp: null,
                baseDamage: 65,
                damageRadius: 2.5,
                knockback: 10,
              },
            ],
            hits: [
              {
                critterId: "p3",
                damage: 65,
                knockbackVelocity: { x: 1, y: 3, z: 0 },
                newPosition: { x: 22, y: 8, z: 22 },
                newHp: 0,
                drowned: false,
                knockedOut: true,
              },
            ],
          },
        },
        {
          type: "HAZARD_TRIGGERED",
          hazardId: "barrel-4",
          hazardType: "blast_barrel",
          position: { x: 22, y: 8, z: 22 },
          affectedCritterIds: ["p3"],
        },
      ]);
      shotController.advance(0.35, 0.35, currentState);
      expect(onKoComedy).toHaveBeenCalledTimes(1);
      expect(playKoComedySfx).toHaveBeenCalledTimes(1);
      expect(onCombatCallout).toHaveBeenCalledTimes(1);

      // Finish playback before Round 2
      shotController.advance(2.5, 2.5, { ...currentState, phase: "ACTIVE" } as MatchState);

      // (d) ROUND_ENDED resets dedup tracking cleanly so p2 can trigger KO comedy again in Round 2
      onKoComedy.mockClear();
      playKoComedySfx.mockClear();
      onCombatCallout.mockClear();
      dispatcher.dispatchBatch([
        { type: "ROUND_ENDED", round: 1, winnerLabel: "Mole" },
      ]);
      currentState = {
        ...currentState,
        round: 2,
        critters: [
          makeCritter({ id: "p1", name: "Mole", alive: true, hp: 150 }),
          makeCritter({
            id: "p2",
            name: "Badger",
            alive: false,
            hp: 0,
            position: { x: 18, y: 8, z: 18 },
          }),
        ],
      } as unknown as MatchState;
      dispatcher.dispatchBatch([
        {
          type: "HAZARD_TRIGGERED",
          hazardId: "barrel-r2",
          hazardType: "spark_mine",
          position: { x: 18, y: 8, z: 18 },
          affectedCritterIds: ["p2"],
        },
      ]);
      expect(onKoComedy).toHaveBeenCalledTimes(1);
      expect(playKoComedySfx).toHaveBeenCalledTimes(1);
      expect(onCombatCallout).toHaveBeenCalledTimes(1);

      // (e) Critter respawn (alive: true observed in state) prunes stale dedup entry even within the same round
      onKoComedy.mockClear();
      playKoComedySfx.mockClear();
      onCombatCallout.mockClear();
      currentState = {
        ...currentState,
        critters: [
          makeCritter({ id: "p1", name: "Mole", alive: true, hp: 150 }),
          makeCritter({ id: "p2", name: "Badger", alive: true, hp: 150 }),
        ],
      } as unknown as MatchState;
      dispatcher.dispatchBatch([]);
      currentState = {
        ...currentState,
        critters: [
          makeCritter({ id: "p1", name: "Mole", alive: true, hp: 150 }),
          makeCritter({
            id: "p2",
            name: "Badger",
            alive: false,
            hp: 0,
            position: { x: 18, y: 8, z: 18 },
          }),
        ],
      } as unknown as MatchState;
      dispatcher.dispatchBatch([
        {
          type: "HAZARD_TRIGGERED",
          hazardId: "thorn-r2",
          hazardType: "thorn_patch",
          position: { x: 18, y: 8, z: 18 },
          affectedCritterIds: ["p2"],
        },
      ]);
      expect(onKoComedy).toHaveBeenCalledTimes(1);
      expect(playKoComedySfx).toHaveBeenCalledTimes(1);
      expect(onCombatCallout).toHaveBeenCalledTimes(1);
    });
  });
});
