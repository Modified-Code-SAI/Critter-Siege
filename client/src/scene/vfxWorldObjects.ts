import * as THREE from "three";
import type { EvoPodState, PrismWallState } from "@critter/shared";
import type { VfxSharedGeometries } from "./vfxPrimitives.js";

export interface PrismWallVisual {
  group: THREE.Group;
  mat: THREE.MeshStandardMaterial;
  rimMat: THREE.MeshBasicMaterial;
}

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
  ring: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
}

export function createPrismWallVisual(wall: PrismWallState): PrismWallVisual {
  const group = new THREE.Group();
  group.name = `prism_wall_${wall.id}`;
  group.userData.wallWidth = wall.width;
  group.userData.wallHeight = wall.height;

  const hw = Math.max(0.6, wall.width * 0.5);
  const hh = Math.max(0.6, wall.height * 0.5);
  const bevel = 0.05;
  const sx = Math.max(0.25, hw - bevel);
  const sy = Math.max(0.25, hh - bevel);
  const ch = Math.min(sx * 0.28, sy * 0.24, 0.36);

  const shape = new THREE.Shape();
  shape.moveTo(-sx + ch, -sy);
  shape.lineTo(sx - ch, -sy);
  shape.lineTo(sx, -sy + ch);
  shape.lineTo(sx, sy - ch);
  shape.lineTo(sx - ch, sy);
  shape.lineTo(-sx + ch, sy);
  shape.lineTo(-sx, sy - ch);
  shape.lineTo(-sx, -sy + ch);
  shape.closePath();

  const slabGeo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.14,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
  });
  slabGeo.translate(0, 0, -0.07);

  const mat = new THREE.MeshStandardMaterial({
    color: 0x67e8f9,
    emissive: 0x06b6d4,
    emissiveIntensity: 0.72,
    roughness: 0.16,
    metalness: 0.22,
    transparent: true,
    opacity: 0.62,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const slabMesh = new THREE.Mesh(slabGeo, mat);
  slabMesh.name = "prism_wall_slab";
  group.add(slabMesh);

  const rimMat = new THREE.MeshBasicMaterial({
    color: 0xa5f3fc,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const rimCurve = new THREE.CatmullRomCurve3(
    [
      new THREE.Vector3(-hw + ch, -hh, 0),
      new THREE.Vector3(hw - ch, -hh, 0),
      new THREE.Vector3(hw, -hh + ch, 0),
      new THREE.Vector3(hw, hh - ch, 0),
      new THREE.Vector3(hw - ch, hh, 0),
      new THREE.Vector3(-hw + ch, hh, 0),
      new THREE.Vector3(-hw, hh - ch, 0),
      new THREE.Vector3(-hw, -hh + ch, 0),
    ],
    true,
    "catmullrom",
    0.08,
  );
  const rimMesh = new THREE.Mesh(
    new THREE.TubeGeometry(rimCurve, 32, 0.045, 6, true),
    rimMat,
  );
  rimMesh.name = "prism_wall_rim";
  group.add(rimMesh);

  const innerHexRing = new THREE.Mesh(
    new THREE.TorusGeometry(Math.min(hw, hh) * 0.54, 0.024, 6, 6),
    rimMat,
  );
  innerHexRing.name = "prism_wall_emblem";
  group.add(innerHexRing);

  // Share one pillar geometry across both side pillars
  const pillarGeo = new THREE.CylinderGeometry(0.085, 0.125, wall.height * 0.94, 6);
  for (const side of [-1, 1] as const) {
    const pillar = new THREE.Mesh(pillarGeo, mat);
    pillar.position.set(side * (hw - 0.08), 0, 0);
    group.add(pillar);
  }

  return { group, mat, rimMat };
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
    kind === "med_berry"
      ? {
          core: 0x22c55e,
          emissive: 0x10b981,
          collar: 0xd1fae5,
          collarEmissive: 0x34d399,
          canopy: 0xecfdf5,
          canopyEmissive: 0x22c55e,
          cord: 0xa7f3d0,
          beacon: 0x34d399,
        }
      : kind === "super_gadget"
        ? {
            core: 0xfbbf24,
            emissive: 0xf59e0b,
            collar: 0xfef3c7,
            collarEmissive: 0xf59e0b,
            canopy: 0xfffbeb,
            canopyEmissive: 0xfbbf24,
            cord: 0xfde68a,
            beacon: 0xfbbf24,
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
    kind === "med_berry"
      ? new THREE.CylinderGeometry(0.32, 0.34, 0.44, 10)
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
      metalness: kind === "super_gadget" ? 0.45 : 0.22,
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

  if (kind === "med_berry") {
    const crossGroup = new THREE.Group();
    crossGroup.name = "med_berry_cross";
    const crossMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0x6ee7b7,
      emissiveIntensity: 1.15,
      roughness: 0.2,
      metalness: 0.05,
    });
    const crossBarGeo = new THREE.CylinderGeometry(0.06, 0.06, 0.36, 8);
    const barA = new THREE.Mesh(crossBarGeo, crossMat);
    barA.position.y = 0.26;
    barA.rotation.z = Math.PI * 0.5;
    const barB = new THREE.Mesh(crossBarGeo, crossMat);
    barB.position.y = 0.26;
    barB.rotation.x = Math.PI * 0.5;
    crossGroup.add(barA, barB);
    podCore.add(crossGroup);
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
