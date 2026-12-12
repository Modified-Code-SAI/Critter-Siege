import * as THREE from "three";
import type { EvoPodState } from "@critter/shared";
import type { VfxSharedGeometries } from "./vfxPrimitives.js";

export interface EvoPodVisual {
  group: THREE.Group;
  podCore: THREE.Mesh;
  parachuteGroup: THREE.Group;
  beaconMesh: THREE.Mesh;
  groundPoolMesh?: THREE.Mesh;
}

export interface GrappleTetherVisual {
  group: THREE.Group;
  outer: THREE.Mesh;
  core: THREE.Mesh;
  hookHead: THREE.Group;
}

export interface DroneBeaconVisual {
  group: THREE.Group;
  pillar: THREE.Mesh;
  pillarMat: THREE.MeshBasicMaterial;
}

export function createEvoPodVisual(
  id: string,
  kind: NonNullable<EvoPodState["kind"]>,
  glowTexture: THREE.Texture,
): EvoPodVisual {
  const group = new THREE.Group();
  group.name = `evo_pod_${id}`;
  group.userData.podKind = kind;

  const palette =
    kind === "coin_cache"
      ? {
          core: 0xfacc15,
          emissive: 0xeab308,
          collar: 0xfef08a,
          collarEmissive: 0xfacc15,
          canopy: 0xfefce8,
          canopyEmissive: 0xeab308,
          cord: 0xfef08a,
          beacon: 0xfde047,
        }
      : kind === "super_gadget"
        ? {
            core: 0xf97316,
            emissive: 0xea580c,
            collar: 0xffedd5,
            collarEmissive: 0xf97316,
            canopy: 0xfff7ed,
            canopyEmissive: 0xf97316,
            cord: 0xfdba74,
            beacon: 0xf59e0b,
          }
        : {
            core: 0x38f2ff,
            emissive: 0x10cce8,
            collar: 0xd8faff,
            collarEmissive: 0x26d8f8,
            canopy: 0xf0fdff,
            canopyEmissive: 0x38d8f0,
            cord: 0xbff7ff,
            beacon: 0x38f2ff,
          };

  const coreGeo =
    kind === "coin_cache"
      ? new THREE.CylinderGeometry(0.32, 0.34, 0.42, 12)
      : kind === "super_gadget"
        ? new THREE.OctahedronGeometry(0.36, 0)
        : new THREE.IcosahedronGeometry(0.32, 0);

  const podCore = new THREE.Mesh(
    coreGeo,
    new THREE.MeshStandardMaterial({
      color: palette.core,
      emissive: palette.emissive,
      emissiveIntensity: 0.95,
      roughness: 0.22,
      metalness: kind === "coin_cache" ? 0.55 : kind === "super_gadget" ? 0.45 : 0.22,
    }),
  );
  podCore.castShadow = true;

  const hexCollar = new THREE.Mesh(
    kind === "super_gadget"
      ? new THREE.TorusGeometry(0.4, 0.055, 8, 20)
      : new THREE.CylinderGeometry(0.38, 0.38, 0.12, 6, 1, true),
    new THREE.MeshStandardMaterial({
      color: palette.collar,
      emissive: palette.collarEmissive,
      emissiveIntensity: 0.65,
      roughness: 0.3,
      metalness: 0.68,
      side: THREE.DoubleSide,
    }),
  );
  if (kind === "super_gadget") {
    hexCollar.rotation.x = Math.PI * 0.5;
  }
  podCore.add(hexCollar);

  if (kind === "coin_cache") {
    const coinsGroup = new THREE.Group();
    coinsGroup.name = "coin_cache_coins";
    const coinMat = new THREE.MeshStandardMaterial({
      color: 0xffe066,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.85,
      roughness: 0.18,
      metalness: 0.78,
    });
    const coinRimMat = new THREE.MeshStandardMaterial({
      color: 0xfef9c3,
      emissive: 0xfacc15,
      emissiveIntensity: 0.95,
      roughness: 0.22,
      metalness: 0.85,
    });
    const coinDiscGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.045, 14);
    const coinRimGeo = new THREE.TorusGeometry(0.11, 0.012, 6, 16);
    const placements: ReadonlyArray<{
      pos: readonly [number, number, number];
      rot: readonly [number, number, number];
    }> = [
      { pos: [-0.09, 0.24, -0.04], rot: [0.08, 0, -0.1] },
      { pos: [0.09, 0.24, 0.04], rot: [-0.06, 0.2, 0.08] },
      { pos: [-0.02, 0.29, 0.06], rot: [0.12, 0.4, -0.05] },
      { pos: [0.04, 0.34, -0.02], rot: [-0.15, 0.1, 0.18] },
      { pos: [0, 0.41, 0.02], rot: [Math.PI * 0.42, 0.35, 0.14] },
    ];
    for (const p of placements) {
      const coin = new THREE.Mesh(coinDiscGeo, coinMat);
      coin.position.set(p.pos[0], p.pos[1], p.pos[2]);
      coin.rotation.set(p.rot[0], p.rot[1], p.rot[2]);
      const rim = new THREE.Mesh(coinRimGeo, coinRimMat);
      rim.rotation.x = Math.PI * 0.5;
      coin.add(rim);
      coinsGroup.add(coin);
    }
    podCore.add(coinsGroup);
  }

  group.add(podCore);

  const parachuteGroup = new THREE.Group();
  parachuteGroup.name = "evo_pod_parachute";

  const canopy = new THREE.Mesh(
    new THREE.SphereGeometry(0.78, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.52),
    new THREE.MeshStandardMaterial({
      color: palette.canopy,
      emissive: palette.canopyEmissive,
      emissiveIntensity: 0.24,
      roughness: 0.58,
      side: THREE.DoubleSide,
    }),
  );
  canopy.position.y = 1.05;
  parachuteGroup.add(canopy);

  // Share 1 cord geometry & 1 cord material across all 4 parachute suspension cords
  const cordGeo = new THREE.CylinderGeometry(0.012, 0.012, 1.15, 6);
  const cordMat = new THREE.MeshBasicMaterial({ color: palette.cord });
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI * 0.25;
    const cord = new THREE.Mesh(cordGeo, cordMat);
    cord.position.set(Math.cos(a) * 0.34, 0.62, Math.sin(a) * 0.34);
    cord.rotation.set(Math.sin(a) * 0.42, 0, -Math.cos(a) * 0.42);
    parachuteGroup.add(cord);
  }
  group.add(parachuteGroup);

  const beaconMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.24, 0.42, 2.8, 6, 1, true),
    new THREE.MeshBasicMaterial({
      color: palette.beacon,
      transparent: true,
      opacity: 0.26,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  beaconMesh.name = "evo_pod_beacon";
  beaconMesh.position.y = 1.35;
  group.add(beaconMesh);

  const groundPoolMesh = new THREE.Mesh(
    new THREE.CircleGeometry(1.55, 24),
    new THREE.MeshBasicMaterial({
      map: glowTexture,
      color: palette.beacon,
      transparent: true,
      opacity: 0.38,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    }),
  );
  groundPoolMesh.name = "evo_pod_ground_pool";
  groundPoolMesh.rotation.x = -Math.PI * 0.5;
  groundPoolMesh.position.y = 0.06;
  groundPoolMesh.castShadow = false;
  groundPoolMesh.receiveShadow = false;
  group.add(groundPoolMesh);

  return { group, podCore, parachuteGroup, beaconMesh, groundPoolMesh };
}

export function createGrappleTetherVisual(
  id: string,
  sharedGeos: VfxSharedGeometries,
): GrappleTetherVisual {
  const tetherGroup = new THREE.Group();
  tetherGroup.name = `grapple_tether_${id}`;
  tetherGroup.userData.isGrappleTether = true;

  const outerMesh = new THREE.Mesh(
    sharedGeos.grappleBeam,
    new THREE.MeshBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    }),
  );
  outerMesh.name = "tether_outer";

  const coreMesh = new THREE.Mesh(
    sharedGeos.grappleBeam,
    new THREE.MeshBasicMaterial({
      color: 0xd1fae5,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
    }),
  );
  coreMesh.name = "tether_core";

  const hookHead = new THREE.Group();
  hookHead.name = "grapple_hook_head";
  const ironMat = new THREE.MeshStandardMaterial({
    color: 0x475569,
    roughness: 0.3,
    metalness: 0.78,
  });
  const brassMat = new THREE.MeshStandardMaterial({
    color: 0xd97706,
    roughness: 0.32,
    metalness: 0.72,
    emissive: 0x451a03,
    emissiveIntensity: 0.18,
  });

  const collar = new THREE.Mesh(sharedGeos.hookCollar, brassMat);
  collar.name = "grapple_hook_collar";
  collar.position.set(0, -0.02, 0);

  const shankRing = new THREE.Mesh(sharedGeos.hookShankRing, ironMat);
  shankRing.name = "grapple_hook_ring";
  shankRing.position.set(0, -0.15, 0);
  hookHead.add(collar, shankRing);

  for (let i = 0; i < 3; i++) {
    const prongGroup = new THREE.Group();
    prongGroup.name = `grapple_hook_prong_${i}`;
    prongGroup.rotation.y = (i * Math.PI * 2) / 3;

    const arm = new THREE.Mesh(sharedGeos.hookProngCurve, ironMat);
    const tip = new THREE.Mesh(sharedGeos.hookProngTip, ironMat);
    tip.position.set(0, -0.18, 0.19);
    tip.rotation.x = Math.PI * 0.82;
    prongGroup.add(arm, tip);
    hookHead.add(prongGroup);
  }

  tetherGroup.add(outerMesh, coreMesh, hookHead);
  return { group: tetherGroup, outer: outerMesh, core: coreMesh, hookHead };
}
