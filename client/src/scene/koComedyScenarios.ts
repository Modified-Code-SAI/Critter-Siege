import * as THREE from "three";
import { KO_SCENARIO_IDS, type KoScenarioId, type Vec3 } from "@critter/shared";
import type { CritterRig } from "./critterMesh.js";
import { disposeObjectTree } from "./vfxShared.js";

export interface KoComedyMeta {
  readonly title: string;
  readonly subtitle: string;
  readonly durationSec: number;
}

export const KO_COMEDY_META: Readonly<Record<KoScenarioId, KoComedyMeta>> = {
  stratosphere_yeet: {
    title: "BLASTED INTO ORBIT!",
    subtitle: "Blasting off again — DING!",
    durationSec: 2.0,
  },
  anvil_pancake: {
    title: "PANCAKED!",
    subtitle: "Gravity filed a formal complaint!",
    durationSec: 2.0,
  },
  ufo_abduction: {
    title: "BEAMED UP!",
    subtitle: "Abducted mid-match for science!",
    durationSec: 2.1,
  },
  balloon_deflate: {
    title: "DEFLATED!",
    subtitle: "Pffffft — zoomed right off the island!",
    durationSec: 1.9,
  },
  spring_ejector: {
    title: "BOINGED OUT!",
    subtitle: "Ejected with a complimentary white flag!",
    durationSec: 2.0,
  },
  rubber_ducky_float: {
    title: "BATH TIME!",
    subtitle: "Sailed away on a giant rubber ducky!",
    durationSec: 2.1,
  },
};

const LAND_SCENARIOS: readonly KoScenarioId[] = [
  "stratosphere_yeet",
  "anvil_pancake",
  "ufo_abduction",
  "balloon_deflate",
  "spring_ejector",
];

const VALID_SCENARIO_SET: ReadonlySet<string> = new Set(KO_SCENARIO_IDS);

export interface KoComedyScenarioParams {
  critterId: string;
  name: string;
  position: Vec3;
  isWaterKo: boolean;
  scenario?: KoScenarioId;
  rig?: CritterRig | null;
}

export interface KoComedyScenarioResult {
  scenario: KoScenarioId;
  title: string;
  subtitle: string;
  durationSec: number;
}

interface ActiveKoGag {
  readonly critterId: string;
  readonly scenario: KoScenarioId;
  readonly root: THREE.Group;
  readonly rig: CritterRig | null;
  readonly durationSec: number;
  elapsedSec: number;
  readonly animate: (u: number, elapsedSec: number) => void;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) {
    return 0;
  }
  return Math.max(0, Math.min(1, v));
}

function safeVec3(v: Vec3): Vec3 {
  return {
    x: Number.isFinite(v.x) ? v.x : 0,
    y: Number.isFinite(v.y) ? v.y : 0,
    z: Number.isFinite(v.z) ? v.z : 0,
  };
}

function createPropMesh(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  name: string,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}

function buildStratosphereYeetGag(
  root: THREE.Group,
  rig: CritterRig | null,
): (u: number, elapsedSec: number) => void {
  const puffGeo = new THREE.SphereGeometry(0.28, 12, 10);
  const puffMats: THREE.MeshBasicMaterial[] = [];
  const puffs: THREE.Mesh[] = [];
  for (let i = 0; i < 6; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: i % 2 === 0 ? 0xf8fafc : 0xe2e8f0,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    const puff = createPropMesh(puffGeo, mat, `yeet_smoke_${i}`);
    puff.visible = false;
    root.add(puff);
    puffMats.push(mat);
    puffs.push(puff);
  }

  const starGroup = new THREE.Group();
  starGroup.name = "yeet_twinkle_star";
  starGroup.position.set(1.8, 14.0, -1.2);
  starGroup.visible = false;

  const starMat = new THREE.MeshBasicMaterial({
    color: 0xfff8b0,
    transparent: true,
    opacity: 0.96,
    depthWrite: false,
  });
  const spikeGeo = new THREE.OctahedronGeometry(0.45, 0);
  const spikeV = createPropMesh(spikeGeo, starMat, "yeet_star_spike_v");
  spikeV.scale.set(0.22, 2.35, 0.22);
  const spikeH = createPropMesh(spikeGeo, starMat, "yeet_star_spike_h");
  spikeH.scale.set(2.35, 0.22, 0.22);
  const spikeD = createPropMesh(spikeGeo, starMat, "yeet_star_spike_d");
  spikeD.scale.set(0.22, 0.22, 2.35);
  const starCore = createPropMesh(
    new THREE.SphereGeometry(0.32, 12, 10),
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 1,
      depthWrite: false,
    }),
    "yeet_star_core",
  );
  starGroup.add(spikeV, spikeH, spikeD, starCore);
  root.add(starGroup);

  return (u: number): void => {
    const launchP = clamp01(u / 0.76);
    const alt = 14.0 * Math.pow(launchP, 2.05);
    const driftX = 1.8 * launchP + Math.sin(launchP * Math.PI * 5.0) * 0.45 * (1 - launchP * 0.4);
    const driftZ = -1.2 * launchP + Math.cos(launchP * Math.PI * 5.0) * 0.45 * (1 - launchP * 0.4);
    const scale = u < 0.76 ? Math.max(0.06, 1.0 - Math.pow(launchP, 2.6) * 0.94) : 0.01;

    rig?.setKoGagPose(
      { x: driftX, y: alt, z: driftZ },
      { x: launchP * 19.0, y: launchP * 26.0, z: launchP * 14.0 },
      { x: scale, y: scale, z: scale },
    );

    for (let i = 0; i < puffs.length; i++) {
      const puff = puffs[i];
      const mat = puffMats[i];
      if (!puff || !mat) continue;
      const startU = i * 0.095;
      const localU = (u - startU) / 0.42;
      if (localU > 0 && localU < 1) {
        puff.visible = true;
        const pAt = clamp01(startU / 0.76);
        const py = 14.0 * Math.pow(pAt, 2.05) + localU * 0.9;
        const px = 1.8 * pAt + Math.sin(i * 1.9 + localU * 4.0) * (0.28 + localU * 0.55);
        const pz = -1.2 * pAt + Math.cos(i * 1.9 + localU * 4.0) * (0.28 + localU * 0.55);
        puff.position.set(px, py, pz);
        const s = 0.55 + localU * 1.45;
        puff.scale.setScalar(s);
        mat.opacity = Math.max(0, (1 - localU) * 0.72);
      } else {
        puff.visible = false;
      }
    }

    if (u >= 0.68) {
      const starU = clamp01((u - 0.68) / 0.32);
      const flare = Math.sin(starU * Math.PI);
      starGroup.visible = true;
      starGroup.scale.setScalar(0.25 + flare * 1.55);
      starGroup.rotation.z = starU * Math.PI * 1.35;
      starGroup.rotation.y = starU * Math.PI * 0.9;
      starMat.opacity = Math.max(0, flare * 0.98);
      if (starCore.material instanceof THREE.MeshBasicMaterial) {
        starCore.material.opacity = Math.max(0, flare);
      }
    } else {
      starGroup.visible = false;
    }
  };
}

function buildAnvilPancakeGag(
  root: THREE.Group,
  rig: CritterRig | null,
): (u: number, elapsedSec: number) => void {
  const anvilGroup = new THREE.Group();
  anvilGroup.name = "ko_anvil";

  const ironMat = new THREE.MeshStandardMaterial({
    color: 0x2b303a,
    roughness: 0.42,
    metalness: 0.78,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0x4b5563,
    roughness: 0.32,
    metalness: 0.85,
  });

  // Sculpted cartoon iron anvil using strictly non-BoxGeometry primitives
  const base = createPropMesh(
    new THREE.CylinderGeometry(0.46, 0.68, 0.24, 12),
    ironMat,
    "anvil_base",
  );
  base.position.y = 0.12;
  base.scale.set(1.22, 1.0, 0.86);

  const waist = createPropMesh(
    new THREE.CylinderGeometry(0.32, 0.4, 0.34, 12),
    ironMat,
    "anvil_waist",
  );
  waist.position.y = 0.4;
  waist.scale.set(1.12, 1.0, 0.78);

  const topDeck = createPropMesh(
    new THREE.CylinderGeometry(0.66, 0.56, 0.3, 12),
    trimMat,
    "anvil_top_deck",
  );
  topDeck.position.set(0.06, 0.68, 0);
  topDeck.scale.set(1.26, 1.0, 0.76);

  const horn = createPropMesh(
    new THREE.ConeGeometry(0.24, 0.78, 12),
    trimMat,
    "anvil_horn",
  );
  horn.position.set(0.82, 0.7, 0);
  horn.rotation.z = -Math.PI * 0.5;

  const heel = createPropMesh(
    new THREE.ConeGeometry(0.18, 0.36, 10),
    ironMat,
    "anvil_heel",
  );
  heel.position.set(-0.68, 0.7, 0);
  heel.rotation.z = Math.PI * 0.5;

  anvilGroup.add(base, waist, topDeck, horn, heel);
  anvilGroup.position.set(0, 10.0, 0);
  root.add(anvilGroup);

  // Orbiting dizzy stars halo
  const starsGroup = new THREE.Group();
  starsGroup.name = "anvil_dizzy_stars";
  starsGroup.position.set(0, 1.12, 0);
  starsGroup.visible = false;

  const haloRing = createPropMesh(
    new THREE.TorusGeometry(0.62, 0.018, 8, 24),
    new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    }),
    "dizzy_orbit_ring",
  );
  haloRing.rotation.x = Math.PI * 0.5;
  starsGroup.add(haloRing);

  const starGeo = new THREE.OctahedronGeometry(0.14, 0);
  const starMat = new THREE.MeshStandardMaterial({
    color: 0xfacc15,
    emissive: 0xf59e0b,
    emissiveIntensity: 1.05,
    roughness: 0.22,
    metalness: 0.45,
  });
  const stars: THREE.Mesh[] = [];
  for (let i = 0; i < 3; i++) {
    const a = (i * Math.PI * 2) / 3;
    const star = createPropMesh(starGeo, starMat, `dizzy_star_${i}`);
    star.position.set(Math.cos(a) * 0.62, 0, Math.sin(a) * 0.62);
    starsGroup.add(star);
    stars.push(star);
  }
  root.add(starsGroup);

  // Pop-out confetti discs
  const confettiGeo = new THREE.CircleGeometry(0.11, 10);
  const confettiColors = [0xf43f5e, 0xfacc15, 0x38bdf8, 0x4ade80, 0xc084fc, 0xfb923c];
  const confettiMeshes: THREE.Mesh[] = [];
  const confettiMats: THREE.MeshBasicMaterial[] = [];
  for (let i = 0; i < 6; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: confettiColors[i % confettiColors.length] ?? 0xfacc15,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 1,
      depthWrite: false,
    });
    const disc = createPropMesh(confettiGeo, mat, `anvil_confetti_${i}`);
    disc.visible = false;
    root.add(disc);
    confettiMeshes.push(disc);
    confettiMats.push(mat);
  }

  return (u: number): void => {
    if (u < 0.18) {
      const dropU = clamp01(u / 0.18);
      const y = 10.0 * (1 - dropU * dropU);
      anvilGroup.visible = true;
      anvilGroup.position.set(0, Math.max(0.12, y), 0);
      anvilGroup.scale.setScalar(1.0);
      starsGroup.visible = false;
      rig?.setKoGagPose(
        { x: 0, y: 0, z: 0 },
        { x: 0, y: dropU * 0.4, z: 0 },
        { x: 1, y: 1, z: 1 },
      );
      return;
    }

    if (u < 0.8) {
      const holdU = clamp01((u - 0.18) / 0.62);
      // Slight anvil settle bounce right after impact
      const settle = holdU < 0.15 ? Math.sin((holdU / 0.15) * Math.PI) * 0.14 : 0;
      anvilGroup.visible = true;
      anvilGroup.position.set(0, 0.1 + settle, 0);
      anvilGroup.scale.set(1.04 - settle * 0.2, 0.96 + settle * 0.3, 1.04 - settle * 0.2);

      // Critter squashed flat like a cartoon pancake!
      rig?.setKoGagPose(
        { x: 0, y: -0.02, z: 0 },
        { x: 0, y: holdU * 0.35, z: 0 },
        { x: 1.85, y: 0.08, z: 1.85 },
      );

      starsGroup.visible = true;
      starsGroup.position.set(0, 1.15 + Math.sin(holdU * Math.PI * 4.0) * 0.08, 0);
      starsGroup.rotation.y = holdU * Math.PI * 6.0;
      starsGroup.rotation.z = Math.sin(holdU * Math.PI * 3.0) * 0.16;
      for (let i = 0; i < stars.length; i++) {
        const star = stars[i];
        if (!star) continue;
        star.rotation.y = holdU * 10.0 + i;
        star.rotation.x = holdU * 6.0;
      }
      return;
    }

    // Pop out in confetti burst
    const popU = clamp01((u - 0.8) / 0.2);
    const shrink = Math.max(0.02, 1.0 - popU);
    anvilGroup.visible = popU < 0.85;
    anvilGroup.scale.setScalar(shrink);
    anvilGroup.position.set(0, 0.1 + popU * 0.6, 0);
    starsGroup.visible = false;

    rig?.setKoGagPose(
      { x: 0, y: popU * 0.35, z: 0 },
      { x: 0, y: popU * 3.0, z: 0 },
      { x: Math.max(0.02, 1.85 * shrink), y: Math.max(0.02, 0.08 * shrink), z: Math.max(0.02, 1.85 * shrink) },
    );

    for (let i = 0; i < confettiMeshes.length; i++) {
      const disc = confettiMeshes[i];
      const mat = confettiMats[i];
      if (!disc || !mat) continue;
      disc.visible = true;
      const a = (i * Math.PI * 2) / confettiMeshes.length + 0.3;
      const r = 0.25 + popU * 1.85;
      disc.position.set(
        Math.cos(a) * r,
        0.35 + Math.sin(popU * Math.PI) * 1.35 + (i % 2) * 0.2,
        Math.sin(a) * r,
      );
      disc.rotation.set(popU * 9.0 + i, popU * 7.0, i);
      mat.opacity = Math.max(0, 1 - popU);
    }
  };
}

function buildUfoAbductionGag(
  root: THREE.Group,
  rig: CritterRig | null,
): (u: number, elapsedSec: number) => void {
  const saucerGroup = new THREE.Group();
  saucerGroup.name = "ko_ufo_saucer";

  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xcbd5e1,
    roughness: 0.2,
    metalness: 0.88,
  });
  const domeMat = new THREE.MeshStandardMaterial({
    color: 0x67e8f9,
    emissive: 0x06b6d4,
    emissiveIntensity: 0.85,
    roughness: 0.14,
    metalness: 0.2,
    transparent: true,
    opacity: 0.78,
  });
  const hullBody = createPropMesh(
    new THREE.SphereGeometry(1.15, 20, 12),
    chromeMat,
    "ufo_hull",
  );
  hullBody.scale.set(1.0, 0.26, 1.0);

  const rim = createPropMesh(
    new THREE.TorusGeometry(1.08, 0.09, 10, 24),
    new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.26,
      metalness: 0.85,
    }),
    "ufo_rim",
  );
  rim.rotation.x = Math.PI * 0.5;

  const dome = createPropMesh(
    new THREE.SphereGeometry(0.56, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.55),
    domeMat,
    "ufo_dome",
  );
  dome.position.y = 0.18;

  saucerGroup.add(hullBody, rim, dome);

  const lightGeo = new THREE.SphereGeometry(0.085, 8, 8);
  const lightMat = new THREE.MeshBasicMaterial({ color: 0x4ade80 });
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI * 2) / 6;
    const bulb = createPropMesh(lightGeo, lightMat, `ufo_light_${i}`);
    bulb.position.set(Math.cos(a) * 1.08, -0.02, Math.sin(a) * 1.08);
    saucerGroup.add(bulb);
  }

  saucerGroup.position.set(0, 10.5, 0);
  root.add(saucerGroup);

  const beamMat = new THREE.MeshBasicMaterial({
    color: 0x4ade80,
    transparent: true,
    opacity: 0.34,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const tractorBeam = createPropMesh(
    new THREE.ConeGeometry(1.45, 5.2, 20, 1, true),
    beamMat,
    "ufo_tractor_beam",
  );
  tractorBeam.position.set(0, 2.55, 0);
  tractorBeam.visible = false;
  root.add(tractorBeam);

  const ringGeo = new THREE.TorusGeometry(0.7, 0.035, 8, 20);
  const ringMats: THREE.MeshBasicMaterial[] = [];
  const rings: THREE.Mesh[] = [];
  for (let i = 0; i < 3; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: 0x86efac,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    const ring = createPropMesh(ringGeo, mat, `ufo_beam_ring_${i}`);
    ring.rotation.x = Math.PI * 0.5;
    ring.visible = false;
    root.add(ring);
    ringMats.push(mat);
    rings.push(ring);
  }

  return (u: number): void => {
    if (u < 0.22) {
      const descU = clamp01(u / 0.22);
      const ease = 1 - Math.pow(1 - descU, 3);
      saucerGroup.position.set(0, 10.5 - 5.3 * ease, 0);
      saucerGroup.rotation.y = descU * 4.5;
      saucerGroup.rotation.z = Math.sin(descU * Math.PI * 2) * 0.14;
      tractorBeam.visible = false;
      for (const r of rings) r.visible = false;
      rig?.setKoGagPose(
        { x: 0, y: 0, z: 0 },
        { x: 0, y: descU * 1.2, z: Math.sin(descU * 12) * 0.12 },
        { x: 1, y: 1, z: 1 },
      );
      return;
    }

    if (u < 0.74) {
      const liftU = clamp01((u - 0.22) / 0.52);
      saucerGroup.position.set(
        Math.sin(liftU * Math.PI * 4) * 0.16,
        5.2 + Math.sin(liftU * Math.PI * 6) * 0.1,
        Math.cos(liftU * Math.PI * 4) * 0.12,
      );
      saucerGroup.rotation.y = 4.5 + liftU * 11.0;
      saucerGroup.rotation.z = Math.sin(liftU * Math.PI * 6) * 0.08;

      tractorBeam.visible = true;
      tractorBeam.position.set(saucerGroup.position.x, 2.6, saucerGroup.position.z);
      beamMat.opacity = 0.28 + Math.sin(liftU * Math.PI * 10) * 0.08;

      for (let i = 0; i < rings.length; i++) {
        const ring = rings[i];
        const mat = ringMats[i];
        if (!ring || !mat) continue;
        ring.visible = true;
        const phase = (liftU * 2.4 + i / rings.length) % 1;
        ring.position.set(saucerGroup.position.x, 0.35 + phase * 4.6, saucerGroup.position.z);
        const s = 1.25 - phase * 0.75;
        ring.scale.setScalar(s);
        mat.opacity = Math.sin(phase * Math.PI) * 0.78;
      }

      const rigScale = Math.max(0.22, 1.0 - Math.pow(liftU, 2.2) * 0.76);
      rig?.setKoGagPose(
        {
          x: Math.sin(liftU * 16.0) * 0.22 * (1 - liftU * 0.5),
          y: liftU * 4.65,
          z: Math.cos(liftU * 16.0) * 0.22 * (1 - liftU * 0.5),
        },
        {
          x: Math.sin(liftU * 14.0) * 0.55,
          y: liftU * 14.0,
          z: Math.cos(liftU * 12.0) * 0.55,
        },
        { x: rigScale, y: rigScale, z: rigScale },
      );
      return;
    }

    // Warp sideways out of sight!
    const warpU = clamp01((u - 0.74) / 0.26);
    const warpDist = Math.pow(warpU, 2.4) * 22.0;
    tractorBeam.visible = false;
    for (const r of rings) r.visible = false;

    saucerGroup.position.set(warpDist, 5.2 + warpU * 3.8, -warpDist * 0.35);
    saucerGroup.rotation.z = -0.35 - warpU * 0.25;
    saucerGroup.rotation.y = 15.5 + warpU * 14.0;
    saucerGroup.scale.set(1.0 + warpU * 1.4, Math.max(0.15, 1.0 - warpU * 0.65), Math.max(0.2, 1.0 - warpU * 0.5));

    rig?.setKoGagPose(
      { x: warpDist, y: 5.0 + warpU * 3.8, z: -warpDist * 0.35 },
      { x: 0, y: 14.0 + warpU * 12.0, z: 0 },
      { x: 0.02, y: 0.02, z: 0.02 },
    );
  };
}

function buildBalloonDeflateGag(
  root: THREE.Group,
  rig: CritterRig | null,
): (u: number, elapsedSec: number) => void {
  const ringGeo = new THREE.TorusGeometry(0.24, 0.04, 8, 18);
  const puffGeo = new THREE.SphereGeometry(0.2, 10, 8);
  const rings: THREE.Mesh[] = [];
  const ringMats: THREE.MeshBasicMaterial[] = [];
  const puffs: THREE.Mesh[] = [];
  const puffMats: THREE.MeshBasicMaterial[] = [];

  for (let i = 0; i < 6; i++) {
    const rMat = new THREE.MeshBasicMaterial({
      color: i % 2 === 0 ? 0xfef08a : 0xbae6fd,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
    });
    const ring = createPropMesh(ringGeo, rMat, `balloon_ring_${i}`);
    ring.visible = false;
    root.add(ring);
    rings.push(ring);
    ringMats.push(rMat);

    const pMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    const puff = createPropMesh(puffGeo, pMat, `balloon_puff_${i}`);
    puff.visible = false;
    root.add(puff);
    puffs.push(puff);
    puffMats.push(pMat);
  }

  const spiralPos = (zipU: number): Vec3 => {
    const theta = zipU * Math.PI * 6.5;
    const radius = 0.7 + zipU * 2.8;
    return {
      x: Math.cos(theta) * radius + zipU * 4.5,
      y: 0.5 + zipU * 8.5 + Math.sin(theta * 1.4) * 1.1,
      z: Math.sin(theta) * radius - zipU * 3.2,
    };
  };

  return (u: number): void => {
    if (u < 0.28) {
      const infU = clamp01(u / 0.28);
      const bloat = 1.0 + Math.sin(infU * Math.PI * 0.5) * 0.62;
      const wobble = Math.sin(infU * 24.0) * 0.06;
      rig?.setKoGagPose(
        { x: 0, y: infU * 0.22, z: 0 },
        { x: wobble, y: infU * 0.4, z: -wobble },
        { x: bloat + wobble, y: bloat - wobble * 0.5, z: bloat + wobble },
      );
      for (const r of rings) r.visible = false;
      for (const p of puffs) p.visible = false;
      return;
    }

    const zipU = clamp01((u - 0.28) / 0.72);
    const pos = spiralPos(zipU);
    const deflate = Math.max(0.08, 1.62 * (1 - zipU * 0.88));
    const stretch = 1.0 + Math.sin(zipU * 34.0) * 0.24;

    rig?.setKoGagPose(
      pos,
      {
        x: zipU * 22.0,
        y: zipU * 18.0,
        z: zipU * 28.0,
      },
      {
        x: deflate * (1 / Math.sqrt(Math.max(0.4, stretch))),
        y: deflate * stretch,
        z: deflate * (1 / Math.sqrt(Math.max(0.4, stretch))),
      },
    );

    for (let i = 0; i < rings.length; i++) {
      const ring = rings[i];
      const rMat = ringMats[i];
      const puff = puffs[i];
      const pMat = puffMats[i];
      if (!ring || !rMat || !puff || !pMat) continue;

      const emitU = i * 0.13;
      const age = (zipU - emitU) / 0.38;
      if (age > 0 && age < 1) {
        const anchor = spiralPos(clamp01(emitU));
        ring.visible = true;
        ring.position.set(anchor.x, anchor.y, anchor.z);
        ring.rotation.set(i * 0.7, age * 4.0, i * 1.1);
        ring.scale.setScalar(0.6 + age * 2.2);
        rMat.opacity = Math.max(0, (1 - age) * 0.78);

        puff.visible = true;
        puff.position.set(anchor.x, anchor.y - age * 0.35, anchor.z);
        puff.scale.setScalar(0.5 + age * 1.5);
        pMat.opacity = Math.max(0, (1 - age) * 0.65);
      } else {
        ring.visible = false;
        puff.visible = false;
      }
    }
  };
}

function buildSpringEjectorGag(
  root: THREE.Group,
  rig: CritterRig | null,
): (u: number, elapsedSec: number) => void {
  const springGroup = new THREE.Group();
  springGroup.name = "ko_spring_assembly";

  const basePlate = createPropMesh(
    new THREE.CylinderGeometry(0.56, 0.64, 0.14, 16),
    new THREE.MeshStandardMaterial({
      color: 0x374151,
      roughness: 0.42,
      metalness: 0.78,
    }),
    "spring_base_plate",
  );
  basePlate.position.y = 0.07;
  springGroup.add(basePlate);

  // Coiled brass helix via TubeGeometry
  const helixPts: THREE.Vector3[] = [];
  const turns = 4.5;
  const segments = 48;
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const angle = t * turns * Math.PI * 2;
    const rad = 0.38 - t * 0.04;
    helixPts.push(new THREE.Vector3(Math.cos(angle) * rad, 0.14 + t * 1.25, Math.sin(angle) * rad));
  }
  const coilCurve = new THREE.CatmullRomCurve3(helixPts);
  const coilMesh = createPropMesh(
    new THREE.TubeGeometry(coilCurve, 56, 0.052, 8, false),
    new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0x92400e,
      emissiveIntensity: 0.25,
      roughness: 0.26,
      metalness: 0.85,
    }),
    "spring_coil",
  );
  springGroup.add(coilMesh);

  const launchPad = createPropMesh(
    new THREE.CylinderGeometry(0.46, 0.46, 0.1, 16),
    new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0x991b1b,
      emissiveIntensity: 0.35,
      roughness: 0.38,
      metalness: 0.3,
    }),
    "spring_launch_pad",
  );
  launchPad.position.y = 1.42;
  springGroup.add(launchPad);
  root.add(springGroup);

  // Pop-up white surrender flag
  const flagGroup = new THREE.Group();
  flagGroup.name = "ko_surrender_flag";
  flagGroup.position.set(0.45, 0.0, 0.25);
  flagGroup.visible = false;

  const pole = createPropMesh(
    new THREE.CylinderGeometry(0.024, 0.028, 1.35, 8),
    new THREE.MeshStandardMaterial({
      color: 0xd6d3d1,
      roughness: 0.4,
      metalness: 0.65,
    }),
    "surrender_flag_pole",
  );
  pole.position.y = 0.68;

  const finial = createPropMesh(
    new THREE.SphereGeometry(0.055, 10, 8),
    new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      roughness: 0.25,
      metalness: 0.75,
    }),
    "surrender_flag_finial",
  );
  finial.position.y = 1.38;

  const cloth = createPropMesh(
    new THREE.PlaneGeometry(0.72, 0.44, 6, 2),
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xe2e8f0,
      emissiveIntensity: 0.2,
      roughness: 0.72,
      side: THREE.DoubleSide,
    }),
    "surrender_flag_cloth",
  );
  cloth.position.set(0.37, 1.12, 0);

  flagGroup.add(pole, finial, cloth);
  root.add(flagGroup);

  return (u: number): void => {
    if (u < 0.16) {
      const compU = clamp01(u / 0.16);
      const sy = 0.65 - compU * 0.42;
      springGroup.scale.set(1.0 + compU * 0.15, sy, 1.0 + compU * 0.15);
      flagGroup.visible = false;
      rig?.setKoGagPose(
        { x: 0, y: sy * 0.85, z: 0 },
        { x: 0, y: 0, z: 0 },
        { x: 1.0 + compU * 0.18, y: 1.0 - compU * 0.22, z: 1.0 + compU * 0.18 },
      );
      return;
    }

    const launchU = clamp01((u - 0.16) / 0.84);
    // Damped spring boing oscillation
    const boing = 1.0 + Math.exp(-launchU * 5.2) * Math.sin(launchU * 28.0) * 0.65;
    springGroup.scale.set(1.0, Math.max(0.35, boing), 1.0);

    // Critter catapulted head-over-heels in a dramatic tumbling arc
    const arcY = 1.2 + launchU * 13.5 - launchU * launchU * 4.5;
    const arcX = launchU * 5.4;
    const arcZ = -launchU * 2.6;
    const rigScale = Math.max(0.08, 1.0 - Math.pow(launchU, 2.4) * 0.9);
    rig?.setKoGagPose(
      { x: arcX, y: arcY, z: arcZ },
      { x: launchU * 22.0, y: launchU * 6.0, z: -launchU * 14.0 },
      { x: rigScale, y: rigScale, z: rigScale },
    );

    if (u >= 0.26) {
      const flagU = clamp01((u - 0.26) / 0.74);
      const pop = Math.max(0.01, Math.min(1, flagU / 0.18));
      flagGroup.visible = true;
      flagGroup.scale.set(pop, pop, pop);
      flagGroup.rotation.z = Math.sin(flagU * Math.PI * 8.0) * 0.22;
      cloth.rotation.y = Math.sin(flagU * Math.PI * 12.0) * 0.35;
    }
  };
}

function buildRubberDuckyFloatGag(
  root: THREE.Group,
  rig: CritterRig | null,
): (u: number, elapsedSec: number) => void {
  const duckyGroup = new THREE.Group();
  duckyGroup.name = "ko_rubber_ducky";

  const yellowMat = new THREE.MeshStandardMaterial({
    color: 0xfde047,
    emissive: 0xca8a04,
    emissiveIntensity: 0.2,
    roughness: 0.24,
    metalness: 0.08,
  });
  const billMat = new THREE.MeshStandardMaterial({
    color: 0xf97316,
    emissive: 0xc2410c,
    emissiveIntensity: 0.18,
    roughness: 0.32,
    metalness: 0.05,
  });
  const eyeMat = new THREE.MeshStandardMaterial({
    color: 0x111827,
    roughness: 0.12,
    metalness: 0.1,
  });
  const glintMat = new THREE.MeshBasicMaterial({ color: 0xffffff });

  const body = createPropMesh(
    new THREE.SphereGeometry(0.88, 18, 14),
    yellowMat,
    "ducky_body",
  );
  body.scale.set(1.08, 0.74, 1.32);
  body.position.y = 0.45;

  const head = createPropMesh(
    new THREE.SphereGeometry(0.52, 16, 14),
    yellowMat,
    "ducky_head",
  );
  head.position.set(0, 1.06, 0.76);

  const bill = createPropMesh(
    new THREE.ConeGeometry(0.24, 0.46, 12),
    billMat,
    "ducky_bill",
  );
  bill.position.set(0, 0.98, 1.32);
  bill.rotation.x = Math.PI * 0.52;
  bill.scale.set(1.25, 1.0, 0.55);

  const tail = createPropMesh(
    new THREE.ConeGeometry(0.28, 0.52, 10),
    yellowMat,
    "ducky_tail",
  );
  tail.position.set(0, 0.8, -1.04);
  tail.rotation.x = -Math.PI * 0.32;

  const wingGeo = new THREE.SphereGeometry(0.42, 12, 10);
  for (const side of [-1, 1] as const) {
    const wing = createPropMesh(wingGeo, yellowMat, `ducky_wing_${side < 0 ? "l" : "r"}`);
    wing.position.set(side * 0.88, 0.52, -0.05);
    wing.scale.set(0.32, 0.62, 1.12);
    wing.rotation.z = side * -0.22;
    duckyGroup.add(wing);
  }

  const eyeGeo = new THREE.SphereGeometry(0.085, 10, 8);
  const glintGeo = new THREE.SphereGeometry(0.032, 8, 8);
  for (const side of [-1, 1] as const) {
    const eye = createPropMesh(eyeGeo, eyeMat, `ducky_eye_${side < 0 ? "l" : "r"}`);
    eye.position.set(side * 0.24, 1.18, 1.18);
    const glint = createPropMesh(glintGeo, glintMat, `ducky_glint_${side < 0 ? "l" : "r"}`);
    glint.position.set(side * 0.22, 1.21, 1.25);
    duckyGroup.add(eye, glint);
  }

  duckyGroup.add(body, head, bill, tail);
  root.add(duckyGroup);

  // Expanding splash ripple ring
  const rippleMat = new THREE.MeshBasicMaterial({
    color: 0xbae6fd,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  });
  const ripple = createPropMesh(
    new THREE.TorusGeometry(0.85, 0.055, 8, 24),
    rippleMat,
    "ducky_ripple",
  );
  ripple.rotation.x = Math.PI * 0.5;
  ripple.position.y = 0.06;
  root.add(ripple);

  // Rising soap bubbles
  const bubbleGeo = new THREE.SphereGeometry(0.16, 10, 8);
  const bubbles: THREE.Mesh[] = [];
  const bubbleMats: THREE.MeshBasicMaterial[] = [];
  for (let i = 0; i < 6; i++) {
    const bMat = new THREE.MeshBasicMaterial({
      color: i % 2 === 0 ? 0xe0f2fe : 0xfef9c3,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });
    const bubble = createPropMesh(bubbleGeo, bMat, `ducky_bubble_${i}`);
    bubble.visible = false;
    root.add(bubble);
    bubbles.push(bubble);
    bubbleMats.push(bMat);
  }

  return (u: number): void => {
    const popU = clamp01(u / 0.25);
    const sailU = clamp01((u - 0.25) / 0.75);

    const riseY =
      u < 0.25
        ? -1.2 + Math.sin(popU * Math.PI * 0.65) * 1.45
        : Math.sin(sailU * Math.PI * 5.0) * 0.16 - (sailU > 0.8 ? ((sailU - 0.8) / 0.2) * 1.4 : 0);

    const sailX = sailU * 4.8;
    const sailZ = Math.sin(sailU * Math.PI * 2.0) * 1.35;
    const spinY = sailU * Math.PI * 3.5;

    const duckyScale =
      u < 0.25
        ? 0.35 + popU * 0.65
        : sailU > 0.82
          ? Math.max(0.08, 1.0 - ((sailU - 0.82) / 0.18) * 0.92)
          : 1.0;

    duckyGroup.position.set(sailX, riseY, sailZ);
    duckyGroup.rotation.set(
      Math.sin(u * 12.0) * 0.12,
      spinY,
      Math.cos(u * 10.0) * 0.14,
    );
    duckyGroup.scale.setScalar(duckyScale);

    // Critter flops atop the rubber ducky and spins away
    const flopScale = Math.max(0.08, duckyScale * 0.92);
    rig?.setKoGagPose(
      { x: sailX, y: riseY + 1.02 * duckyScale, z: sailZ },
      { x: -0.95 + Math.sin(u * 12.0) * 0.12, y: spinY, z: Math.cos(u * 10.0) * 0.18 },
      { x: flopScale, y: flopScale, z: flopScale },
    );

    const rippleU = clamp01(u / 0.55);
    ripple.visible = u < 0.55;
    ripple.scale.setScalar(0.6 + rippleU * 3.2);
    rippleMat.opacity = Math.max(0, (1 - rippleU) * 0.82);

    for (let i = 0; i < bubbles.length; i++) {
      const bubble = bubbles[i];
      const mat = bubbleMats[i];
      if (!bubble || !mat) continue;
      const phase = (u * 1.8 + i * 0.17) % 1;
      bubble.visible = u > 0.08;
      const a = i * 1.15 + u * 3.5;
      bubble.position.set(
        sailX + Math.cos(a) * (0.65 + phase * 0.45),
        0.3 + phase * 2.8,
        sailZ + Math.sin(a) * (0.65 + phase * 0.45),
      );
      const bScale = (0.55 + (i % 3) * 0.25) * (1 - phase * 0.3);
      bubble.scale.setScalar(bScale);
      mat.opacity = Math.sin(phase * Math.PI) * 0.72;
    }
  };
}

/**
 * 3D slapstick KO comedy director managing all 6 rotating cartoon knockout gags,
 * non-repeating shuffled deck selection, opt-in {@link CritterRig} pose choreography,
 * simultaneous multi-KO playback, and leak-free GPU resource disposal.
 */
export class KoComedyDirector {
  public readonly group: THREE.Group;

  private readonly rng: () => number;
  private readonly activeGags: ActiveKoGag[] = [];
  private landDeck: KoScenarioId[] = [];
  private lastLandScenario: KoScenarioId | null = null;

  public constructor(rng: () => number = Math.random) {
    this.rng = rng;
    this.group = new THREE.Group();
    this.group.name = "ko_comedy_gags";
  }

  /**
   * Trigger a 3D slapstick KO gag for a defeated critter.
   * Explicit `params.scenario` always wins; otherwise water KOs auto-pick `"rubber_ducky_float"`
   * and land KOs draw from a non-repeating Fisher-Yates shuffled deck of the 5 land gags.
   */
  public triggerKoScenario(
    params: KoComedyScenarioParams,
  ): KoComedyScenarioResult {
    const scenario = this.selectScenario(params.isWaterKo, params.scenario);
    const meta = KO_COMEDY_META[scenario];
    const pos = safeVec3(params.position);

    // Replace any existing active gag for the same critterId without disturbing simultaneous KOs
    const existingIdx = this.activeGags.findIndex(
      (g) => g.critterId === params.critterId,
    );
    if (existingIdx !== -1) {
      const existing = this.activeGags[existingIdx];
      if (existing) {
        this.cleanupGag(existing);
      }
      this.activeGags.splice(existingIdx, 1);
    }

    const rig = params.rig ?? null;
    rig?.beginKoGag(meta.durationSec);

    const root = new THREE.Group();
    root.name = `ko_gag_${scenario}_${params.critterId}`;
    root.position.set(pos.x, pos.y, pos.z);
    this.group.add(root);

    const animate = this.buildScenario(scenario, root, rig);
    animate(0, 0);

    this.activeGags.push({
      critterId: params.critterId,
      scenario,
      root,
      rig,
      durationSec: meta.durationSec,
      elapsedSec: 0,
      animate,
    });

    return {
      scenario,
      title: meta.title,
      subtitle: meta.subtitle,
      durationSec: meta.durationSec,
    };
  }

  /** Advance all active KO comedy gags and dispose finished gags cleanly. */
  public update(dtSec: number): void {
    if (!Number.isFinite(dtSec) || dtSec <= 0) {
      return;
    }

    for (let i = this.activeGags.length - 1; i >= 0; i--) {
      const gag = this.activeGags[i];
      if (!gag) continue;
      gag.elapsedSec += dtSec;
      const u = clamp01(gag.elapsedSec / gag.durationSec);
      gag.animate(u, gag.elapsedSec);

      if (gag.elapsedSec >= gag.durationSec) {
        this.cleanupGag(gag);
        this.activeGags.splice(i, 1);
      }
    }
  }

  /** Return true if at least one KO comedy gag is currently playing. */
  public hasActiveGags(): boolean {
    return this.activeGags.length > 0;
  }

  /**
   * Immediately remove & dispose all active 3D gag props and reset attached rigs.
   * Preserves the shuffled land-gag deck history so consecutive KOs stay non-repeating.
   */
  public clear(): void {
    for (let i = this.activeGags.length - 1; i >= 0; i--) {
      const gag = this.activeGags[i];
      if (gag) {
        this.cleanupGag(gag);
      }
    }
    this.activeGags.length = 0;
  }

  /** Dispose all active KO comedy gags and release GPU resources. */
  public dispose(): void {
    this.clear();
  }

  private selectScenario(
    isWaterKo: boolean,
    explicit?: KoScenarioId,
  ): KoScenarioId {
    if (explicit && VALID_SCENARIO_SET.has(explicit)) {
      return explicit;
    }
    if (isWaterKo) {
      return "rubber_ducky_float";
    }
    return this.drawLandScenario();
  }

  private drawLandScenario(): KoScenarioId {
    if (this.landDeck.length === 0) {
      const deck: KoScenarioId[] = [...LAND_SCENARIOS];
      for (let i = deck.length - 1; i > 0; i--) {
        const raw = this.rng();
        const r = Number.isFinite(raw) ? clamp01(raw) : 0;
        const j = Math.min(i, Math.floor(r * (i + 1)));
        const tmp = deck[i];
        const swap = deck[j];
        if (tmp !== undefined && swap !== undefined) {
          deck[i] = swap;
          deck[j] = tmp;
        }
      }
      // Since we pop() from the end, ensure the last element (next draw) != lastLandScenario
      if (
        this.lastLandScenario !== null &&
        deck.length > 1 &&
        deck[deck.length - 1] === this.lastLandScenario
      ) {
        const first = deck[0];
        const last = deck[deck.length - 1];
        if (first !== undefined && last !== undefined) {
          deck[0] = last;
          deck[deck.length - 1] = first;
        }
      }
      this.landDeck = deck;
    }

    const picked = this.landDeck.pop() ?? "stratosphere_yeet";
    this.lastLandScenario = picked;
    return picked;
  }

  private buildScenario(
    scenario: KoScenarioId,
    root: THREE.Group,
    rig: CritterRig | null,
  ): (u: number, elapsedSec: number) => void {
    switch (scenario) {
      case "stratosphere_yeet":
        return buildStratosphereYeetGag(root, rig);
      case "anvil_pancake":
        return buildAnvilPancakeGag(root, rig);
      case "ufo_abduction":
        return buildUfoAbductionGag(root, rig);
      case "balloon_deflate":
        return buildBalloonDeflateGag(root, rig);
      case "spring_ejector":
        return buildSpringEjectorGag(root, rig);
      case "rubber_ducky_float":
        return buildRubberDuckyFloatGag(root, rig);
    }
  }

  private cleanupGag(gag: ActiveKoGag): void {
    gag.rig?.clearKoGag();
    this.group.remove(gag.root);
    disposeObjectTree(gag.root);
  }
}
