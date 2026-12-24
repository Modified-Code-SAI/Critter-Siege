import * as THREE from "three";
import type {
  ApexId,
  GadgetId,
  HardpointSlot,
  MutationId,
  SpeciesId,
  Vec3,
} from "@critter/shared";
import {
  getCachedSpeciesModel,
  getSpeciesAnimations,
  hasCustomGlbSpecies,
  loadSpeciesModel,
} from "./modelLoader.js";
import { CritterAnimator } from "./critterAnimator.js";
import {
  applyCritterRimShader,
  disposeMaterial,
  disposeObjectTree,
  disposeSkeletons,
  getCritterRimUniforms,
  type CritterRimUniforms,
} from "./vfxShared.js";

/** Load a species' sculpted AntiMeshy PBR GLB model if available in browser runtime. */
export async function loadCritterGlbModel(
  species: SpeciesId,
): Promise<THREE.Group | null> {
  if (!hasCustomGlbSpecies(species)) {
    return null;
  }
  return loadSpeciesModel(species);
}

/** Physical 3D attachment anchors on every Critter Siege character rig. */
export interface HardpointAnchors {
  back: THREE.Group;
  legs: THREE.Group;
  offense: THREE.Group;
  crest: THREE.Group;
}

const HARDPOINT_SLOTS: readonly HardpointSlot[] = [
  "back",
  "legs",
  "offense",
  "crest",
];

const APEX_COLORS: Record<ApexId, number> = {
  sky_bomber: 0x38e8ff,
  blitz_raider: 0xf97316,
  tunnel_sapper: 0xff9d38,
  siege_sniper: 0xb57cff,
  juggernaut: 0xef4444,
  shock_artillerist: 0x22d3ee,
  orbital_striker: 0xa855f7,
  cliff_stalker: 0x10b981,
  apex_hybrid: 0xffdf55,
};

let activeMaterialCache: Map<string, THREE.MeshStandardMaterial> | null = null;

function withMaterialCache<T>(fn: () => T): T {
  const created = activeMaterialCache === null;
  if (created) {
    activeMaterialCache = new Map<string, THREE.MeshStandardMaterial>();
  }
  try {
    return fn();
  } finally {
    if (created) {
      activeMaterialCache = null;
    }
  }
}

function createMesh(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  pos?: readonly [number, number, number],
  rot?: readonly [number, number, number],
  scale?: readonly [number, number, number],
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  if (pos) {
    mesh.position.set(pos[0], pos[1], pos[2]);
  }
  if (rot) {
    mesh.rotation.set(rot[0], rot[1], rot[2]);
  }
  if (scale) {
    mesh.scale.set(scale[0], scale[1], scale[2]);
  }
  return mesh;
}

function makeStandard(
  color: THREE.ColorRepresentation,
  roughness = 0.68,
  metalness = 0.06,
  extra?: {
    emissive?: THREE.ColorRepresentation;
    emissiveIntensity?: number;
    transparent?: boolean;
    opacity?: number;
    depthWrite?: boolean;
    side?: THREE.Side;
  },
  cache?: Map<string, THREE.MeshStandardMaterial>,
): THREE.MeshStandardMaterial {
  const targetCache = cache ?? activeMaterialCache;
  let cacheKey: string | null = null;
  if (targetCache) {
    const colorKey =
      typeof color === "number" || typeof color === "string"
        ? String(color)
        : color.getHexString();
    const emKey =
      extra?.emissive === undefined
        ? ""
        : typeof extra.emissive === "number" ||
            typeof extra.emissive === "string"
          ? String(extra.emissive)
          : extra.emissive.getHexString();
    cacheKey = `${colorKey}|${roughness}|${metalness}|${emKey}|${extra?.emissiveIntensity ?? ""}|${extra?.transparent ? 1 : 0}|${extra?.opacity ?? 1}|${extra?.depthWrite === false ? 0 : 1}|${extra?.side ?? 0}`;
    const existing = targetCache.get(cacheKey);
    if (existing) {
      return existing;
    }
  }

  const mat = new THREE.MeshStandardMaterial({
    color,
    roughness,
    metalness,
    ...(extra?.emissive !== undefined ? { emissive: extra.emissive } : {}),
    ...(extra?.emissiveIntensity !== undefined
      ? { emissiveIntensity: extra.emissiveIntensity }
      : {}),
    ...(extra?.transparent !== undefined
      ? { transparent: extra.transparent }
      : {}),
    ...(extra?.opacity !== undefined ? { opacity: extra.opacity } : {}),
    ...(extra?.depthWrite !== undefined
      ? { depthWrite: extra.depthWrite }
      : {}),
    ...(extra?.side !== undefined ? { side: extra.side } : {}),
  });
  if (extra?.transparent !== true) {
    applyCritterRimShader(mat);
  } else {
    mat.envMapIntensity = 1.0;
  }
  if (targetCache && cacheKey !== null) {
    targetCache.set(cacheKey, mat);
  }
  return mat;
}

function addEyes(
  parent: THREE.Group,
  xOffset: number,
  yPos: number,
  zPos: number,
  radius = 0.048,
): void {
  withMaterialCache(() => {
    const eyeGeo = new THREE.SphereGeometry(radius, 12, 10);
    const eyeMat = makeStandard(0x161820, 0.15, 0.1);
    const glintGeo = new THREE.SphereGeometry(radius * 0.34, 8, 8);
    const glintMat = makeStandard(0xffffff, 0.1, 0.0, {
      emissive: 0xffffff,
      emissiveIntensity: 0.4,
    });
    for (const side of [-1, 1] as const) {
      const eye = createMesh(eyeGeo, eyeMat, [side * xOffset, yPos, zPos]);
      const glint = createMesh(glintGeo, glintMat, [
        side * (xOffset - radius * 0.25),
        yPos + radius * 0.32,
        zPos + radius * 0.8,
      ]);
      glint.castShadow = false;
      parent.add(eye, glint);
    }
  });
}

function buildMoleBody(group: THREE.Group): void {
  // Stout charcoal-velvet ovoid torso
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.36, 18, 14),
      makeStandard(0x3a373f, 0.82, 0.04),
      [0, 0.44, 0],
      undefined,
      [1.06, 0.98, 1.1],
    ),
  );
  // Soft warm gray belly
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.26, 14, 12),
      makeStandard(0x6c6670, 0.86, 0.02),
      [0, 0.38, 0.16],
      undefined,
      [0.95, 0.88, 0.72],
    ),
  );
  // Rounded head dome
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.27, 16, 14),
      makeStandard(0x3a373f, 0.8, 0.04),
      [0, 0.74, 0.08],
      undefined,
      [1.04, 0.92, 1.05],
    ),
  );
  // Cute pink snout cone + dark tip + nostrils
  group.add(
    createMesh(
      new THREE.ConeGeometry(0.115, 0.24, 14),
      makeStandard(0xf2a1b3, 0.55, 0.02),
      [0, 0.7, 0.36],
      [Math.PI * 0.48, 0, 0],
    ),
  );
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.042, 10, 8),
      makeStandard(0xd66b85, 0.4, 0.05),
      [0, 0.7, 0.48],
    ),
  );
  for (const side of [-1, 1] as const) {
    group.add(
      createMesh(
        new THREE.SphereGeometry(0.015, 8, 6),
        makeStandard(0x3c1f29, 0.5, 0.0),
        [side * 0.022, 0.71, 0.49],
      ),
    );
  }
  // Brass forehead goggles (TorusGeometry rims + teal glass lenses + leather strap)
  group.add(
    createMesh(
      new THREE.TorusGeometry(0.245, 0.026, 8, 22),
      makeStandard(0x523624, 0.75, 0.05),
      [0, 0.84, 0.08],
      [Math.PI * 0.46, 0, 0],
    ),
  );
  for (const side of [-1, 1] as const) {
    group.add(
      createMesh(
        new THREE.TorusGeometry(0.078, 0.02, 10, 18),
        makeStandard(0xc9963b, 0.32, 0.78),
        [side * 0.1, 0.84, 0.31],
        [-0.22, side * 0.24, 0],
      ),
    );
    group.add(
      createMesh(
        new THREE.SphereGeometry(0.068, 12, 10),
        makeStandard(0x63d8e8, 0.15, 0.2, {
          emissive: 0x197080,
          emissiveIntensity: 0.3,
          transparent: true,
          opacity: 0.82,
        }),
        [side * 0.1, 0.84, 0.3],
        [-0.22, side * 0.24, 0],
        [1.0, 1.0, 0.36],
      ),
    );
  }
  // Wide pink digging paws with ivory claws
  for (const side of [-1, 1] as const) {
    group.add(
      createMesh(
        new THREE.SphereGeometry(0.145, 14, 10),
        makeStandard(0xf09eb0, 0.62, 0.02),
        [side * 0.37, 0.4, 0.22],
        [0.25, side * -0.25, side * -0.35],
        [1.15, 0.48, 1.28],
      ),
    );
    for (let c = -1; c <= 1; c++) {
      group.add(
        createMesh(
          new THREE.ConeGeometry(0.026, 0.11, 8),
          makeStandard(0xf0e4cf, 0.45, 0.08),
          [side * (0.4 + c * 0.045), 0.37, 0.36],
          [Math.PI * 0.48, 0, 0],
        ),
      );
    }
    // Stubby hind feet
    group.add(
      createMesh(
        new THREE.SphereGeometry(0.125, 12, 10),
        makeStandard(0xe691a4, 0.65, 0.02),
        [side * 0.2, 0.08, 0.06],
        undefined,
        [1.0, 0.62, 1.32],
      ),
    );
  }
}

function buildNorwayRatBody(group: THREE.Group): void {
  // Agile russet-brown torso
  group.add(
    createMesh(
      new THREE.CapsuleGeometry(0.24, 0.28, 10, 16),
      makeStandard(0x8d5736, 0.76, 0.03),
      [0, 0.46, -0.02],
      [0.18, 0, 0],
    ),
  );
  // Warm cream belly
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.2, 14, 10),
      makeStandard(0xdcc6a8, 0.82, 0.02),
      [0, 0.42, 0.12],
      undefined,
      [0.88, 1.05, 0.62],
    ),
  );
  // Energetic rounded head + tapered snout
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.22, 16, 12),
      makeStandard(0x965e3b, 0.74, 0.03),
      [0, 0.78, 0.12],
      undefined,
      [0.98, 0.9, 1.12],
    ),
  );
  group.add(
    createMesh(
      new THREE.ConeGeometry(0.11, 0.26, 14),
      makeStandard(0xa36945, 0.74, 0.03),
      [0, 0.75, 0.36],
      [Math.PI * 0.52, 0, 0],
    ),
  );
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.036, 10, 8),
      makeStandard(0xea8ca0, 0.45, 0.02),
      [0, 0.75, 0.49],
    ),
  );
  // Tiny ivory buck teeth
  for (const side of [-1, 1] as const) {
    group.add(
      createMesh(
        new THREE.CapsuleGeometry(0.015, 0.032, 6, 8),
        makeStandard(0xfffaf0, 0.3, 0.05),
        [side * 0.022, 0.68, 0.41],
        [0.15, 0, 0],
      ),
    );
  }
  addEyes(group, 0.11, 0.83, 0.29, 0.046);
  // Big rounded ears with pink inner cups
  for (const side of [-1, 1] as const) {
    group.add(
      createMesh(
        new THREE.SphereGeometry(0.125, 14, 12),
        makeStandard(0x885232, 0.75, 0.02),
        [side * 0.19, 0.96, 0.06],
        [0.1, side * 0.28, side * -0.22],
        [1.0, 1.05, 0.36],
      ),
    );
    group.add(
      createMesh(
        new THREE.SphereGeometry(0.09, 12, 10),
        makeStandard(0xf0a3b2, 0.65, 0.02),
        [side * 0.19, 0.96, 0.09],
        [0.1, side * 0.28, side * -0.22],
        [1.0, 1.05, 0.3],
      ),
    );
  }
  // Long curved smooth pink tail via TubeGeometry
  const tailCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.24, -0.22),
    new THREE.Vector3(0.05, 0.18, -0.52),
    new THREE.Vector3(0.16, 0.28, -0.76),
    new THREE.Vector3(0.12, 0.46, -0.9),
  ]);
  group.add(
    createMesh(
      new THREE.TubeGeometry(tailCurve, 16, 0.032, 8, false),
      makeStandard(0xe697a8, 0.58, 0.02),
    ),
  );
  // Nimble limbs & feet
  for (const side of [-1, 1] as const) {
    group.add(
      createMesh(
        new THREE.CapsuleGeometry(0.055, 0.14, 8, 10),
        makeStandard(0x855031, 0.76, 0.02),
        [side * 0.25, 0.45, 0.14],
        [0.55, 0, side * -0.25],
      ),
    );
    group.add(
      createMesh(
        new THREE.SphereGeometry(0.095, 10, 8),
        makeStandard(0xe89cac, 0.62, 0.02),
        [side * 0.15, 0.07, 0.08],
        undefined,
        [0.85, 0.6, 1.4],
      ),
    );
  }
}

function buildBadgerBody(group: THREE.Group): void {
  // Broad-shouldered dark slate torso
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.39, 18, 14),
      makeStandard(0x3b3e46, 0.82, 0.04),
      [0, 0.44, -0.02],
      undefined,
      [1.14, 0.92, 1.12],
    ),
  );
  // Broad sturdy head
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.28, 16, 14),
      makeStandard(0x282b33, 0.8, 0.04),
      [0, 0.74, 0.12],
      undefined,
      [1.06, 0.9, 1.16],
    ),
  );
  // Iconic bold white head-to-back stripe
  group.add(
    createMesh(
      new THREE.CapsuleGeometry(0.082, 0.42, 8, 12),
      makeStandard(0xf4f6f8, 0.76, 0.02),
      [0, 0.85, 0.02],
      [Math.PI * 0.34, 0, 0],
    ),
  );
  group.add(
    createMesh(
      new THREE.CapsuleGeometry(0.095, 0.38, 8, 12),
      makeStandard(0xf0f2f5, 0.78, 0.02),
      [0, 0.62, -0.28],
      [-0.36, 0, 0],
    ),
  );
  // White cheek bands
  for (const side of [-1, 1] as const) {
    group.add(
      createMesh(
        new THREE.SphereGeometry(0.11, 12, 10),
        makeStandard(0xf2f4f7, 0.78, 0.02),
        [side * 0.21, 0.71, 0.18],
        undefined,
        [0.65, 0.72, 1.1],
      ),
    );
  }
  // Tapered muzzle + shiny black nose
  group.add(
    createMesh(
      new THREE.ConeGeometry(0.12, 0.22, 14),
      makeStandard(0xf2f4f7, 0.75, 0.02),
      [0, 0.7, 0.4],
      [Math.PI * 0.5, 0, 0],
    ),
  );
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.048, 10, 8),
      makeStandard(0x16171c, 0.25, 0.08),
      [0, 0.71, 0.5],
    ),
  );
  addEyes(group, 0.125, 0.79, 0.34, 0.045);
  // Rounded ears with white rims
  for (const side of [-1, 1] as const) {
    group.add(
      createMesh(
        new THREE.SphereGeometry(0.085, 12, 10),
        makeStandard(0x282b33, 0.8, 0.03),
        [side * 0.22, 0.94, 0.08],
        undefined,
        [0.9, 0.95, 0.45],
      ),
    );
    group.add(
      createMesh(
        new THREE.TorusGeometry(0.072, 0.018, 8, 14),
        makeStandard(0xf4f6f8, 0.75, 0.02),
        [side * 0.22, 0.94, 0.09],
      ),
    );
  }
  // Heavy stout paws & feet
  for (const side of [-1, 1] as const) {
    group.add(
      createMesh(
        new THREE.CapsuleGeometry(0.1, 0.16, 8, 12),
        makeStandard(0x272a31, 0.8, 0.04),
        [side * 0.39, 0.42, 0.18],
        [0.45, 0, side * -0.3],
      ),
    );
    group.add(
      createMesh(
        new THREE.SphereGeometry(0.135, 12, 10),
        makeStandard(0x25282f, 0.82, 0.04),
        [side * 0.22, 0.09, 0.06],
        undefined,
        [1.02, 0.65, 1.3],
      ),
    );
  }
}

function buildGliderSquirrelBody(group: THREE.Group): void {
  // Cinnamon rounded body + cream belly
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.3, 16, 14),
      makeStandard(0xc86a32, 0.74, 0.03),
      [0, 0.44, 0],
      undefined,
      [0.96, 1.08, 0.96],
    ),
  );
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.22, 14, 10),
      makeStandard(0xf5e5cc, 0.8, 0.02),
      [0, 0.42, 0.15],
      undefined,
      [0.92, 1.0, 0.65],
    ),
  );
  // Subtle folded glider flank ribbons
  for (const side of [-1, 1] as const) {
    group.add(
      createMesh(
        new THREE.SphereGeometry(0.16, 12, 10),
        makeStandard(0xe6ba8a, 0.72, 0.02),
        [side * 0.29, 0.45, 0.02],
        [0, 0, side * 0.18],
        [0.32, 1.25, 0.9],
      ),
    );
  }
  // Expressive head + bright eyes
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.23, 16, 14),
      makeStandard(0xd47338, 0.72, 0.03),
      [0, 0.78, 0.08],
      undefined,
      [1.02, 0.94, 1.04],
    ),
  );
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.034, 10, 8),
      makeStandard(0x3a241b, 0.3, 0.05),
      [0, 0.76, 0.32],
    ),
  );
  addEyes(group, 0.11, 0.82, 0.25, 0.052);
  // Alert tufted ears
  for (const side of [-1, 1] as const) {
    group.add(
      createMesh(
        new THREE.ConeGeometry(0.078, 0.2, 12),
        makeStandard(0xc2612b, 0.72, 0.02),
        [side * 0.15, 1.0, 0.06],
        [0.06, 0, side * -0.18],
      ),
    );
    group.add(
      createMesh(
        new THREE.ConeGeometry(0.044, 0.12, 10),
        makeStandard(0xf6dec1, 0.74, 0.02),
        [side * 0.15, 0.99, 0.09],
        [0.06, 0, side * -0.18],
      ),
    );
  }
  // Large fluffy curled bushy tail (graduated SphereGeometry chain)
  const tailPuffs: ReadonlyArray<{
    pos: readonly [number, number, number];
    r: number;
    color: number;
  }> = [
    { pos: [0, 0.3, -0.28], r: 0.13, color: 0xb85a26 },
    { pos: [0, 0.44, -0.44], r: 0.17, color: 0xc96930 },
    { pos: [0, 0.66, -0.52], r: 0.2, color: 0xd8793e },
    { pos: [0, 0.9, -0.48], r: 0.21, color: 0xe38a4e },
    { pos: [0, 1.06, -0.34], r: 0.16, color: 0xf4dfc2 },
  ];
  for (const puff of tailPuffs) {
    group.add(
      createMesh(
        new THREE.SphereGeometry(puff.r, 14, 12),
        makeStandard(puff.color, 0.84, 0.02),
        puff.pos,
      ),
    );
  }
  // Agile paws & feet
  for (const side of [-1, 1] as const) {
    group.add(
      createMesh(
        new THREE.CapsuleGeometry(0.055, 0.13, 8, 10),
        makeStandard(0xc86a32, 0.74, 0.02),
        [side * 0.24, 0.48, 0.16],
        [0.6, 0, side * -0.25],
      ),
    );
    group.add(
      createMesh(
        new THREE.SphereGeometry(0.1, 10, 8),
        makeStandard(0xb85b28, 0.74, 0.02),
        [side * 0.16, 0.07, 0.07],
        undefined,
        [0.9, 0.6, 1.35],
      ),
    );
  }
}

function buildHedgehogBody(group: THREE.Group): void {
  // Plump warm-brown rounded body
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.36, 18, 14),
      makeStandard(0x7c563a, 0.82, 0.03),
      [0, 0.44, -0.04],
      undefined,
      [1.04, 0.96, 1.08],
    ),
  );
  // Soft sandy-cream face & tummy
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.26, 16, 12),
      makeStandard(0xe6cca8, 0.82, 0.02),
      [0, 0.58, 0.16],
      undefined,
      [0.96, 0.92, 0.96],
    ),
  );
  // Cute snout + button nose
  group.add(
    createMesh(
      new THREE.ConeGeometry(0.11, 0.24, 14),
      makeStandard(0xe6cca8, 0.78, 0.02),
      [0, 0.64, 0.4],
      [Math.PI * 0.5, 0, 0],
    ),
  );
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.04, 10, 8),
      makeStandard(0x1f1916, 0.22, 0.08),
      [0, 0.64, 0.52],
    ),
  );
  addEyes(group, 0.12, 0.71, 0.34, 0.046);
  // Small round ears
  for (const side of [-1, 1] as const) {
    group.add(
      createMesh(
        new THREE.SphereGeometry(0.072, 10, 8),
        makeStandard(0xd6b58f, 0.8, 0.02),
        [side * 0.21, 0.8, 0.18],
        undefined,
        [0.9, 1.0, 0.45],
      ),
    );
  }
  // Fanned conical quill cluster across crown & back (shared per-length ConeGeometry)
  const quillRings: ReadonlyArray<{
    elevation: number;
    count: number;
    length: number;
  }> = [
    { elevation: 0.35, count: 7, length: 0.24 },
    { elevation: 0.85, count: 9, length: 0.28 },
    { elevation: 1.35, count: 7, length: 0.24 },
  ];
  const shortQuillGeo = new THREE.ConeGeometry(0.048, 0.24, 8);
  const longQuillGeo = new THREE.ConeGeometry(0.048, 0.28, 8);
  const upVec = new THREE.Vector3(0, 1, 0);
  const dirVec = new THREE.Vector3();
  for (const ring of quillRings) {
    const quillGeo = ring.length > 0.25 ? longQuillGeo : shortQuillGeo;
    for (let i = 0; i < ring.count; i++) {
      const frac = ring.count > 1 ? i / (ring.count - 1) - 0.5 : 0;
      const azimuth = frac * 2.1;
      dirVec
        .set(
          Math.sin(azimuth) * Math.sin(ring.elevation),
          Math.cos(ring.elevation),
          -Math.cos(azimuth) * Math.sin(ring.elevation) - 0.28,
        )
        .normalize();
      const quill = new THREE.Mesh(
        quillGeo,
        makeStandard(i % 2 === 0 ? 0x5c3e2a : 0x745036, 0.72, 0.05),
      );
      quill.position.set(
        dirVec.x * 0.34,
        0.52 + dirVec.y * 0.34,
        -0.06 + dirVec.z * 0.34,
      );
      quill.quaternion.setFromUnitVectors(upVec, dirVec);
      quill.castShadow = true;
      quill.receiveShadow = true;
      group.add(quill);
    }
  }
  // Rounded paws & feet
  for (const side of [-1, 1] as const) {
    group.add(
      createMesh(
        new THREE.SphereGeometry(0.088, 10, 8),
        makeStandard(0xd8b691, 0.78, 0.02),
        [side * 0.28, 0.38, 0.22],
      ),
    );
    group.add(
      createMesh(
        new THREE.SphereGeometry(0.11, 10, 8),
        makeStandard(0xc9a47e, 0.78, 0.02),
        [side * 0.18, 0.07, 0.08],
        undefined,
        [0.95, 0.62, 1.3],
      ),
    );
  }
}

function buildArmadilloBody(group: THREE.Group): void {
  // Warm underbody
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.32, 16, 12),
      makeStandard(0xd6aa82, 0.78, 0.04),
      [0, 0.4, 0],
      undefined,
      [1.04, 0.88, 1.12],
    ),
  );
  // Banded curved sandstone-terracotta carapace plates
  const plateOffsets = [-0.22, -0.08, 0.06, 0.2];
  for (let i = 0; i < plateOffsets.length; i++) {
    const zOff = plateOffsets[i] ?? 0;
    const bandRadius = 0.33 - Math.abs(zOff) * 0.28;
    const plate = createMesh(
      new THREE.TorusGeometry(bandRadius, 0.085, 10, 20, Math.PI * 1.15),
      makeStandard(i % 2 === 0 ? 0xc47247 : 0xd68958, 0.54, 0.16),
      [0, 0.46, zOff],
      [0, 0, -Math.PI * 0.075],
    );
    group.add(plate);
  }
  // Armored head shield + rounded snout
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.22, 14, 12),
      makeStandard(0xc9784b, 0.52, 0.14),
      [0, 0.68, 0.22],
      undefined,
      [0.95, 0.85, 1.14],
    ),
  );
  group.add(
    createMesh(
      new THREE.ConeGeometry(0.098, 0.28, 12),
      makeStandard(0xd8ae86, 0.68, 0.04),
      [0, 0.64, 0.46],
      [Math.PI * 0.52, 0, 0],
    ),
  );
  group.add(
    createMesh(
      new THREE.SphereGeometry(0.036, 10, 8),
      makeStandard(0x523426, 0.4, 0.06),
      [0, 0.64, 0.6],
    ),
  );
  addEyes(group, 0.11, 0.72, 0.37, 0.042);
  // Pointed alert ears
  for (const side of [-1, 1] as const) {
    group.add(
      createMesh(
        new THREE.ConeGeometry(0.062, 0.2, 10),
        makeStandard(0xc47348, 0.6, 0.1),
        [side * 0.14, 0.89, 0.18],
        [-0.12, 0, side * -0.22],
      ),
    );
  }
  // Segmented armored tail
  for (let i = 0; i < 4; i++) {
    const r = 0.088 - i * 0.016;
    group.add(
      createMesh(
        new THREE.SphereGeometry(r, 10, 8),
        makeStandard(i % 2 === 0 ? 0xb8663d : 0xd28556, 0.55, 0.14),
        [0, 0.24 - i * 0.025, -0.34 - i * 0.13],
        undefined,
        [1.0, 0.9, 1.2],
      ),
    );
  }
  // Sturdy digging paws & feet
  for (const side of [-1, 1] as const) {
    group.add(
      createMesh(
        new THREE.CapsuleGeometry(0.072, 0.12, 8, 10),
        makeStandard(0xb66a42, 0.62, 0.1),
        [side * 0.31, 0.36, 0.22],
        [0.4, 0, side * -0.25],
      ),
    );
    group.add(
      createMesh(
        new THREE.SphereGeometry(0.115, 10, 8),
        makeStandard(0xa9603b, 0.65, 0.1),
        [side * 0.19, 0.08, 0.06],
        undefined,
        [0.95, 0.65, 1.32],
      ),
    );
  }
}

function buildSpeciesGeometry(species: SpeciesId): THREE.Group {
  const group = new THREE.Group();
  group.name = `species_${species}`;

  switch (species) {
    case "mole":
      buildMoleBody(group);
      break;
    case "norway_rat":
      buildNorwayRatBody(group);
      break;
    case "badger":
      buildBadgerBody(group);
      break;
    case "glider_squirrel":
      buildGliderSquirrelBody(group);
      break;
    case "hedgehog":
      buildHedgehogBody(group);
      break;
    case "armadillo":
      buildArmadilloBody(group);
      break;
  }

  return group;
}

function buildMutationMesh(mutationId: MutationId): THREE.Group {
  const group = new THREE.Group();
  group.name = `mutation_${mutationId}`;

  switch (mutationId) {
    case "glider_wings": {
      // Glowing translucent aqua curved wing panels + brass harness struts
      group.add(
        createMesh(
          new THREE.CapsuleGeometry(0.08, 0.16, 8, 12),
          makeStandard(0x465260, 0.42, 0.65),
          [0, 0, 0],
        ),
      );
      const strutGeo = new THREE.CylinderGeometry(0.022, 0.028, 0.62, 10);
      const panelGeo = new THREE.SphereGeometry(0.32, 16, 12);
      for (const side of [-1, 1] as const) {
        group.add(
          createMesh(
            strutGeo,
            makeStandard(0xc99c42, 0.3, 0.78),
            [side * 0.34, 0.14, -0.05],
            [0.14, 0, side * -1.16],
          ),
        );
        group.add(
          createMesh(
            panelGeo,
            makeStandard(0x38f0e8, 0.22, 0.12, {
              emissive: 0x10a8b8,
              emissiveIntensity: 0.55,
              transparent: true,
              opacity: 0.76,
              side: THREE.DoubleSide,
            }),
            [side * 0.42, 0.06, -0.08],
            [0.2, side * 0.24, side * -0.32],
            [1.45, 0.55, 0.12],
          ),
        );
      }
      break;
    }

    case "rocket_pack": {
      // Twin brass jet thruster tanks with flared exhaust bells & plasma plumes
      group.add(
        createMesh(
          new THREE.CapsuleGeometry(0.055, 0.24, 8, 12),
          makeStandard(0x3a4654, 0.4, 0.72),
          [0, 0.04, -0.04],
          [0, 0, Math.PI * 0.5],
        ),
      );
      const tankGeo = new THREE.CylinderGeometry(0.088, 0.098, 0.34, 14);
      const capGeo = new THREE.SphereGeometry(0.088, 12, 10);
      const bandGeo = new THREE.TorusGeometry(0.095, 0.018, 8, 16);
      const nozzleGeo = new THREE.ConeGeometry(0.078, 0.13, 12);
      const plumeGeo = new THREE.ConeGeometry(0.058, 0.22, 10);
      const brassMat = makeStandard(0xd19a3a, 0.28, 0.8);
      const ironMat = makeStandard(0x2d3748, 0.36, 0.76);
      const plumeMat = makeStandard(0xff8c2b, 0.15, 0.1, {
        emissive: 0xff6b1a,
        emissiveIntensity: 1.35,
        transparent: true,
        opacity: 0.84,
      });
      for (const side of [-1, 1] as const) {
        const x = side * 0.155;
        group.add(
          createMesh(tankGeo, brassMat, [x, 0.05, -0.1], [0.12, 0, side * -0.06]),
        );
        group.add(
          createMesh(capGeo, ironMat, [x, 0.22, -0.08]),
        );
        group.add(
          createMesh(
            bandGeo,
            ironMat,
            [x, 0.06, -0.1],
            [Math.PI * 0.5 + 0.12, 0, 0],
          ),
        );
        group.add(
          createMesh(
            nozzleGeo,
            ironMat,
            [x, -0.14, -0.12],
            [0.12, 0, side * -0.06],
          ),
        );
        const plume = createMesh(
          plumeGeo,
          plumeMat,
          [x, -0.28, -0.14],
          [Math.PI + 0.12, 0, side * -0.06],
        );
        plume.name = `rocket_pack_plume_${side < 0 ? "l" : "r"}`;
        plume.castShadow = false;
        group.add(plume);
      }
      break;
    }

    case "spring_paws": {
      const coilGeo = new THREE.TorusGeometry(0.09, 0.02, 8, 16);
      const bootGeo = new THREE.CylinderGeometry(0.11, 0.125, 0.045, 14);
      for (const side of [-1, 1] as const) {
        for (let coil = 0; coil < 3; coil++) {
          group.add(
            createMesh(
              coilGeo,
              makeStandard(0xd6dee8, 0.25, 0.85),
              [side * 0.19, -0.04 + coil * 0.055, 0.04],
              [Math.PI * 0.5, 0, 0],
            ),
          );
        }
        group.add(
          createMesh(
            bootGeo,
            makeStandard(0xf59e0b, 0.42, 0.35),
            [side * 0.19, -0.085, 0.04],
          ),
        );
      }
      break;
    }

    case "strider_spurs": {
      // Sleek metallic ankle greaves + swept golden speed-spurs + aero rings
      const greaveGeo = new THREE.CylinderGeometry(0.105, 0.115, 0.13, 12);
      const ringGeo = new THREE.TorusGeometry(0.115, 0.018, 8, 16);
      const spurGeo = new THREE.ConeGeometry(0.036, 0.22, 8);
      const greaveMat = makeStandard(0x374151, 0.34, 0.8);
      const goldMat = makeStandard(0xfbbf24, 0.24, 0.78, {
        emissive: 0xd97706,
        emissiveIntensity: 0.42,
      });
      for (const side of [-1, 1] as const) {
        group.add(
          createMesh(greaveGeo, greaveMat, [side * 0.2, -0.02, 0.04]),
        );
        group.add(
          createMesh(
            ringGeo,
            goldMat,
            [side * 0.2, -0.02, 0.04],
            [Math.PI * 0.5, 0, 0],
          ),
        );
        // Swept back heel spur + side aero blade
        group.add(
          createMesh(
            spurGeo,
            goldMat,
            [side * 0.2, -0.01, -0.14],
            [-Math.PI * 0.42, 0, 0],
          ),
        );
        group.add(
          createMesh(
            spurGeo,
            goldMat,
            [side * 0.3, -0.02, -0.03],
            [-Math.PI * 0.36, 0, side * -0.58],
            [0.82, 0.85, 0.82],
          ),
        );
      }
      break;
    }

    case "twin_pod": {
      group.add(
        createMesh(
          new THREE.CapsuleGeometry(0.055, 0.54, 8, 12),
          makeStandard(0x3b4858, 0.38, 0.72),
          [0, 0.12, -0.08],
          [0, 0, Math.PI * 0.5],
        ),
      );
      const barrelGeo = new THREE.CylinderGeometry(0.072, 0.088, 0.34, 14);
      const ringGeo = new THREE.TorusGeometry(0.076, 0.02, 8, 16);
      for (const side of [-1, 1] as const) {
        group.add(
          createMesh(
            barrelGeo,
            makeStandard(0x2e3b4c, 0.34, 0.78),
            [side * 0.34, 0.24, 0.04],
            [Math.PI * 0.34, 0, 0],
          ),
        );
        group.add(
          createMesh(
            ringGeo,
            makeStandard(0x38f0ff, 0.2, 0.2, {
              emissive: 0x00d8ff,
              emissiveIntensity: 0.9,
            }),
            [side * 0.34, 0.32, 0.18],
            [-0.45, 0, 0],
          ),
        );
      }
      break;
    }

    case "burrow_claws": {
      const gauntletGeo = new THREE.CylinderGeometry(0.105, 0.12, 0.2, 12);
      const drillClawGeo = new THREE.ConeGeometry(0.036, 0.24, 8);
      for (const side of [-1, 1] as const) {
        group.add(
          createMesh(
            gauntletGeo,
            makeStandard(0xc48b36, 0.32, 0.8),
            [side * 0.42, -0.06, 0.2],
            [Math.PI * 0.44, 0, side * -0.2],
          ),
        );
        for (let c = -1; c <= 1; c++) {
          group.add(
            createMesh(
              drillClawGeo,
              makeStandard(0xd8e0e8, 0.24, 0.88),
              [side * 0.44 + c * 0.048, -0.09, 0.38],
              [Math.PI * 0.46, c * 0.14, 0],
            ),
          );
        }
      }
      break;
    }

    case "optic_visor": {
      group.add(
        createMesh(
          new THREE.CylinderGeometry(
            0.25,
            0.25,
            0.12,
            20,
            1,
            true,
            -Math.PI * 0.42,
            Math.PI * 0.84,
          ),
          makeStandard(0x38f5ff, 0.14, 0.15, {
            emissive: 0x16d2f0,
            emissiveIntensity: 0.85,
            transparent: true,
            opacity: 0.72,
            side: THREE.DoubleSide,
          }),
          [0, -0.02, -0.04],
        ),
      );
      const earMountGeo = new THREE.CylinderGeometry(0.045, 0.045, 0.05, 10);
      for (const side of [-1, 1] as const) {
        group.add(
          createMesh(
            earMountGeo,
            makeStandard(0xc9963b, 0.3, 0.82),
            [side * 0.24, -0.02, -0.02],
            [0, 0, Math.PI * 0.5],
          ),
        );
      }
      break;
    }

    case "predator_crest": {
      // Glowing crimson/amber targeting crown & swept predator horns (zero shield bubble)
      const gem = createMesh(
        new THREE.OctahedronGeometry(0.105, 0),
        makeStandard(0xff4d4d, 0.14, 0.25, {
          emissive: 0xff5a1f,
          emissiveIntensity: 1.15,
        }),
        [0, 0.15, 0.07],
        [0, Math.PI * 0.25, 0],
        [0.8, 1.32, 0.8],
      );
      gem.name = "predator_crest_gem";
      group.add(gem);

      group.add(
        createMesh(
          new THREE.TorusGeometry(0.19, 0.022, 8, 18, Math.PI * 0.88),
          makeStandard(0xf59e0b, 0.26, 0.78, {
            emissive: 0xb45309,
            emissiveIntensity: 0.3,
          }),
          [0, 0.06, -0.02],
          [0.18, 0, Math.PI * 0.06],
        ),
      );

      const hornGeo = new THREE.ConeGeometry(0.044, 0.22, 8);
      const cheekFinGeo = new THREE.ConeGeometry(0.032, 0.15, 6);
      const goldHornMat = makeStandard(0xfbbf24, 0.24, 0.72, {
        emissive: 0xd97706,
        emissiveIntensity: 0.4,
      });
      const crimsonMat = makeStandard(0xef4444, 0.24, 0.35, {
        emissive: 0xdc2626,
        emissiveIntensity: 0.65,
      });
      for (const side of [-1, 1] as const) {
        group.add(
          createMesh(
            hornGeo,
            goldHornMat,
            [side * 0.13, 0.17, 0.01],
            [-0.24, 0, side * -0.46],
          ),
        );
        group.add(
          createMesh(
            cheekFinGeo,
            crimsonMat,
            [side * 0.19, 0.09, -0.04],
            [-0.35, 0, side * -0.72],
          ),
        );
      }
      break;
    }

    case "wind_vane": {
      const finMat = makeStandard(0x38e8ff, 0.28, 0.35, {
        emissive: 0x0ea5e9,
        emissiveIntensity: 0.45,
      });
      const brassMat = makeStandard(0xc9963b, 0.3, 0.78);
      group.add(createMesh(new THREE.CapsuleGeometry(0.05, 0.22, 8, 10), brassMat, [0, 0.04, 0]));
      group.add(createMesh(new THREE.ConeGeometry(0.08, 0.46, 6), finMat, [0, 0.22, -0.1], [-0.45, 0, 0], [0.25, 1, 1]));
      break;
    }

    case "amber_shell": {
      const amberMat = makeStandard(0xf59e0b, 0.24, 0.18, {
        emissive: 0xb45309,
        emissiveIntensity: 0.35,
      });
      const rimMat = makeStandard(0x78350f, 0.45, 0.55);
      group.add(createMesh(new THREE.SphereGeometry(0.28, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), amberMat, [0, 0.02, -0.06], [-Math.PI * 0.45, 0, 0], [1.05, 0.75, 1.15]));
      group.add(createMesh(new THREE.TorusGeometry(0.26, 0.026, 8, 18), rimMat, [0, 0.02, -0.06], [0.12, 0, 0]));
      break;
    }

    case "moss_cleats": {
      const mossMat = makeStandard(0x22c55e, 0.65, 0.08);
      const ironMat = makeStandard(0x374151, 0.4, 0.78);
      for (const side of [-1, 1] as const) {
        group.add(createMesh(new THREE.CylinderGeometry(0.11, 0.12, 0.1, 10), ironMat, [side * 0.19, -0.04, 0.04]));
        group.add(createMesh(new THREE.TorusGeometry(0.115, 0.022, 6, 14), mossMat, [side * 0.19, -0.02, 0.04], [Math.PI * 0.5, 0, 0]));
      }
      break;
    }

    case "mag_greaves": {
      const steelMat = makeStandard(0x94a3b8, 0.28, 0.85);
      const coilMat = makeStandard(0x38bdf8, 0.2, 0.3, {
        emissive: 0x0284c7,
        emissiveIntensity: 0.75,
      });
      for (const side of [-1, 1] as const) {
        group.add(createMesh(new THREE.CylinderGeometry(0.105, 0.12, 0.14, 12), steelMat, [side * 0.2, -0.03, 0.04]));
        group.add(createMesh(new THREE.TorusGeometry(0.115, 0.018, 8, 16), coilMat, [side * 0.2, -0.06, 0.04], [Math.PI * 0.5, 0, 0]));
      }
      break;
    }

    case "scatter_rack": {
      const ironMat = makeStandard(0x334155, 0.38, 0.76);
      const brassMat = makeStandard(0xd97706, 0.3, 0.78);
      group.add(createMesh(new THREE.CapsuleGeometry(0.05, 0.48, 8, 10), ironMat, [0, 0.1, -0.06], [0, 0, Math.PI * 0.5]));
      for (const side of [-1, 0, 1] as const) {
        group.add(createMesh(new THREE.CylinderGeometry(0.05, 0.06, 0.26, 10), brassMat, [side * 0.16, 0.22, 0.02], [Math.PI * 0.3, 0, 0]));
      }
      break;
    }

    case "plasma_core": {
      const housingMat = makeStandard(0x1e293b, 0.36, 0.8);
      const coreMat = makeStandard(0xf97316, 0.16, 0.2, {
        emissive: 0xff5500,
        emissiveIntensity: 1.35,
      });
      group.add(createMesh(new THREE.TorusGeometry(0.16, 0.032, 8, 18), housingMat, [0, 0.06, 0.04]));
      group.add(createMesh(new THREE.OctahedronGeometry(0.1, 1), coreMat, [0, 0.06, 0.04]));
      break;
    }

    case "echo_crown": {
      const goldMat = makeStandard(0xfacc15, 0.25, 0.8);
      const waveMat = makeStandard(0xa855f7, 0.2, 0.25, {
        emissive: 0x9333ea,
        emissiveIntensity: 0.9,
      });
      group.add(createMesh(new THREE.TorusGeometry(0.18, 0.024, 8, 18), goldMat, [0, 0.1, 0], [Math.PI * 0.5, 0, 0]));
      group.add(createMesh(new THREE.OctahedronGeometry(0.085, 0), waveMat, [0, 0.2, 0.06]));
      break;
    }

    case "iron_horn": {
      const brassMat = makeStandard(0xb45309, 0.32, 0.82);
      const steelMat = makeStandard(0xe2e8f0, 0.24, 0.88);
      group.add(createMesh(new THREE.TorusGeometry(0.2, 0.026, 8, 18, Math.PI), brassMat, [0, 0.06, 0.02]));
      for (const side of [-1, 1] as const) {
        group.add(createMesh(new THREE.ConeGeometry(0.048, 0.24, 8), steelMat, [side * 0.16, 0.12, 0.12], [Math.PI * 0.38, 0, side * -0.24]));
      }
      break;
    }
  }

  return group;
}

function buildApexVisual(apex: ApexId): THREE.Group {
  const color = APEX_COLORS[apex];
  const group = new THREE.Group();
  group.name = `apex_${apex}`;

  const halo = createMesh(
    new THREE.TorusGeometry(0.32, 0.022, 10, 28),
    makeStandard(color, 0.2, 0.3, {
      emissive: color,
      emissiveIntensity: 0.95,
      transparent: true,
      opacity: 0.9,
    }),
    [0, 1.24, 0],
    [Math.PI * 0.5, 0, 0],
  );
  halo.castShadow = false;
  group.add(halo);

  const pipGeo = new THREE.OctahedronGeometry(0.045, 0);
  const pipMat = makeStandard(color, 0.15, 0.3, {
    emissive: color,
    emissiveIntensity: 1.0,
  });
  for (let i = 0; i < 3; i++) {
    const angle = (i * Math.PI * 2) / 3;
    const pip = createMesh(pipGeo, pipMat, [
      Math.cos(angle) * 0.42,
      1.24,
      Math.sin(angle) * 0.42,
    ]);
    pip.castShadow = false;
    group.add(pip);
  }

  return group;
}

interface AnchorLayout {
  back: readonly [number, number, number];
  legs: readonly [number, number, number];
  offense: readonly [number, number, number];
  crest: readonly [number, number, number];
  hpSpriteY: number;
  apexOffsetY: number;
  aimY: number;
  aimZ: number;
  ringScale: number;
  hitFlashY: number;
  hitFlashScale: number;
}

const GLB_ANCHOR_LAYOUTS: Record<SpeciesId, AnchorLayout> = {
  mole: {
    back: [0, 0.72, -0.34],
    legs: [0, 0.14, 0.02],
    offense: [0, 0.68, 0.14],
    crest: [0, 1.06, 0.24],
    hpSpriteY: 1.82,
    apexOffsetY: 0.22,
    aimY: 0.68,
    aimZ: 0.44,
    ringScale: 1.24,
    hitFlashY: 0.72,
    hitFlashScale: 1.26,
  },
  norway_rat: {
    back: [0, 0.78, -0.3],
    legs: [0, 0.14, 0.02],
    offense: [0, 0.72, 0.14],
    crest: [0, 1.14, 0.24],
    hpSpriteY: 1.92,
    apexOffsetY: 0.3,
    aimY: 0.74,
    aimZ: 0.44,
    ringScale: 1.18,
    hitFlashY: 0.78,
    hitFlashScale: 1.24,
  },
  badger: {
    back: [0, 0.82, -0.28],
    legs: [0, 0.14, 0.02],
    offense: [0, 0.78, 0.12],
    crest: [0, 1.2, 0.2],
    hpSpriteY: 1.98,
    apexOffsetY: 0.34,
    aimY: 0.78,
    aimZ: 0.36,
    ringScale: 1.32,
    hitFlashY: 0.82,
    hitFlashScale: 1.34,
  },
  glider_squirrel: {
    back: [0, 0.74, -0.32],
    legs: [0, 0.14, 0.02],
    offense: [0, 0.68, 0.14],
    crest: [0, 1.08, 0.22],
    hpSpriteY: 1.86,
    apexOffsetY: 0.24,
    aimY: 0.7,
    aimZ: 0.44,
    ringScale: 1.18,
    hitFlashY: 0.74,
    hitFlashScale: 1.22,
  },
  hedgehog: {
    back: [0, 0.72, -0.34],
    legs: [0, 0.14, 0.02],
    offense: [0, 0.68, 0.16],
    crest: [0, 1.12, 0.22],
    hpSpriteY: 1.84,
    apexOffsetY: 0.24,
    aimY: 0.68,
    aimZ: 0.44,
    ringScale: 1.22,
    hitFlashY: 0.7,
    hitFlashScale: 1.24,
  },
  armadillo: {
    back: [0, 0.76, -0.34],
    legs: [0, 0.14, 0.02],
    offense: [0, 0.72, 0.18],
    crest: [0, 1.14, 0.24],
    hpSpriteY: 1.9,
    apexOffsetY: 0.28,
    aimY: 0.72,
    aimZ: 0.46,
    ringScale: 1.28,
    hitFlashY: 0.74,
    hitFlashScale: 1.3,
  },
};

type WeaponSilhouetteKind =
  | "mortar"
  | "missile"
  | "drill"
  | "grapple"
  | "club"
  | "overdrive";

function resolveWeaponSilhouette(gadgetId: GadgetId): WeaponSilhouetteKind {
  switch (gadgetId) {
    case "seeker_firefly":
    case "thunder_barrage":
      return "missile";
    case "burrow_bore":
      return "drill";
    case "vine_grapple":
      return "grapple";
    case "quake_club":
    case "shock_magnet":
    case "gravity_mine":
    case "mend_brew":
      return "club";
    case "meteor_swarm":
    case "singularity_rift":
    case "tactical_nuke":
    case "acorn_nuke":
      return "overdrive";
    case "gale_mortar":
    case "spore_burst":
    case "napalm_bomb":
    default:
      return "mortar";
  }
}

interface AimIndicatorAssembly {
  group: THREE.Group;
  barrelPivot: THREE.Group;
  muzzleFlash: THREE.Group;
  muzzleFlashMat: THREE.MeshBasicMaterial;
  variants: Record<WeaponSilhouetteKind, THREE.Group>;
}

function buildAimIndicator(teamColor: string): AimIndicatorAssembly {
  const group = new THREE.Group();
  group.name = "aim_indicator";

  const barrelPivot = new THREE.Group();
  barrelPivot.name = "aim_barrel_pivot";
  barrelPivot.position.set(0.24, 0, 0);
  group.add(barrelPivot);

  const ironMat = makeStandard(0x283546, 0.35, 0.74);
  const brassMat = makeStandard(0xc9963b, 0.3, 0.78);
  const glowMat = makeStandard(0x4df4ff, 0.18, 0.15, {
    emissive: 0x38f5ff,
    emissiveIntensity: 1.2,
    transparent: true,
    opacity: 0.92,
  });
  const teamTipMat = makeStandard(teamColor, 0.2, 0.2, {
    emissive: teamColor,
    emissiveIntensity: 0.95,
    transparent: true,
    opacity: 0.88,
  });

  // 1. Mortar / Bomb tube (default)
  const mortarGroup = new THREE.Group();
  mortarGroup.name = "weapon_silhouette_mortar";
  const mortarTube = createMesh(
    new THREE.CylinderGeometry(0.068, 0.052, 0.44, 14),
    ironMat,
    [0, 0, 0.22],
    [Math.PI * 0.5, 0, 0],
  );
  mortarTube.castShadow = false;
  const mortarBand = createMesh(
    new THREE.TorusGeometry(0.072, 0.016, 8, 18),
    brassMat,
    [0, 0, 0.42],
  );
  mortarBand.castShadow = false;
  const mortarSight = createMesh(
    new THREE.ConeGeometry(0.036, 0.12, 10),
    teamTipMat,
    [0, 0, 0.53],
    [Math.PI * 0.5, 0, 0],
  );
  mortarSight.castShadow = false;
  mortarGroup.add(mortarTube, mortarBand, mortarSight);

  // 2. Missile / Cyber seeker launcher
  const missileGroup = new THREE.Group();
  missileGroup.name = "weapon_silhouette_missile";
  const podBody = createMesh(
    new THREE.CylinderGeometry(0.052, 0.062, 0.48, 12),
    makeStandard(0x334155, 0.32, 0.78),
    [0, 0, 0.24],
    [Math.PI * 0.5, 0, 0],
  );
  podBody.castShadow = false;
  const seekerRing = createMesh(
    new THREE.TorusGeometry(0.064, 0.014, 8, 18),
    glowMat,
    [0, 0, 0.46],
  );
  seekerRing.castShadow = false;
  const seekerEye = createMesh(
    new THREE.SphereGeometry(0.038, 10, 8),
    glowMat,
    [0, 0.045, 0.42],
  );
  seekerEye.castShadow = false;
  missileGroup.add(podBody, seekerRing, seekerEye);
  missileGroup.visible = false;

  // 3. Burrow Bore drill auger cannon
  const drillGroup = new THREE.Group();
  drillGroup.name = "weapon_silhouette_drill";
  const drillCollar = createMesh(
    new THREE.CylinderGeometry(0.064, 0.068, 0.2, 12),
    ironMat,
    [0, 0, 0.16],
    [Math.PI * 0.5, 0, 0],
  );
  drillCollar.castShadow = false;
  const drillCone = createMesh(
    new THREE.ConeGeometry(0.072, 0.34, 12),
    makeStandard(0xf97316, 0.28, 0.65, {
      emissive: 0xea580c,
      emissiveIntensity: 0.75,
    }),
    [0, 0, 0.42],
    [Math.PI * 0.5, 0, 0],
  );
  drillCone.castShadow = false;
  drillGroup.add(drillCollar, drillCone);
  drillGroup.visible = false;

  // 4. Vine Grapple emerald claw launcher
  const grappleGroup = new THREE.Group();
  grappleGroup.name = "weapon_silhouette_grapple";
  const emeraldMat = makeStandard(0x34d399, 0.26, 0.35, {
    emissive: 0x10b981,
    emissiveIntensity: 0.75,
  });
  const grappleBarrel = createMesh(
    new THREE.CylinderGeometry(0.044, 0.056, 0.38, 12),
    ironMat,
    [0, 0, 0.2],
    [Math.PI * 0.5, 0, 0],
  );
  grappleBarrel.castShadow = false;
  const vineCoil = createMesh(
    new THREE.TorusGeometry(0.058, 0.015, 8, 16),
    emeraldMat,
    [0, 0, 0.36],
  );
  vineCoil.castShadow = false;
  const clawTipGeo = new THREE.ConeGeometry(0.022, 0.11, 8);
  for (let i = 0; i < 3; i++) {
    const a = (i * Math.PI * 2) / 3;
    const prong = createMesh(
      clawTipGeo,
      brassMat,
      [Math.cos(a) * 0.046, Math.sin(a) * 0.046, 0.46],
      [Math.PI * 0.42, 0, a],
    );
    prong.castShadow = false;
    grappleGroup.add(prong);
  }
  grappleGroup.add(grappleBarrel, vineCoil);
  grappleGroup.visible = false;

  // 5. Club / Tactical emitter
  const clubGroup = new THREE.Group();
  clubGroup.name = "weapon_silhouette_club";
  const shaft = createMesh(
    new THREE.CylinderGeometry(0.032, 0.038, 0.38, 10),
    brassMat,
    [0, 0, 0.18],
    [Math.PI * 0.5, 0, 0],
  );
  shaft.castShadow = false;
  const emitterHead = createMesh(
    new THREE.OctahedronGeometry(0.082, 0),
    teamTipMat,
    [0, 0, 0.42],
  );
  emitterHead.castShadow = false;
  const coilRing = createMesh(
    new THREE.TorusGeometry(0.092, 0.014, 8, 16),
    glowMat,
    [0, 0, 0.42],
  );
  coilRing.castShadow = false;
  clubGroup.add(shaft, emitterHead, coilRing);
  clubGroup.visible = false;

  // 6. Overdrive radiant accelerator core
  const overdriveGroup = new THREE.Group();
  overdriveGroup.name = "weapon_silhouette_overdrive";
  const overCore = createMesh(
    new THREE.OctahedronGeometry(0.09, 0),
    makeStandard(0xfef08a, 0.15, 0.25, {
      emissive: 0xf59e0b,
      emissiveIntensity: 1.4,
    }),
    [0, 0, 0.38],
  );
  overCore.castShadow = false;
  const overOuter = createMesh(
    new THREE.TorusGeometry(0.115, 0.018, 8, 20),
    makeStandard(0xff7b1a, 0.18, 0.2, {
      emissive: 0xff5a1f,
      emissiveIntensity: 1.25,
    }),
    [0, 0, 0.38],
  );
  overOuter.castShadow = false;
  const overBase = createMesh(
    new THREE.CylinderGeometry(0.045, 0.06, 0.28, 12),
    ironMat,
    [0, 0, 0.16],
    [Math.PI * 0.5, 0, 0],
  );
  overBase.castShadow = false;
  overdriveGroup.add(overBase, overCore, overOuter);
  overdriveGroup.visible = false;

  barrelPivot.add(
    mortarGroup,
    missileGroup,
    drillGroup,
    grappleGroup,
    clubGroup,
    overdriveGroup,
  );

  // Brief starburst muzzle flash mesh triggered at launch
  const muzzleFlash = new THREE.Group();
  muzzleFlash.name = "aim_muzzle_flash";
  muzzleFlash.position.set(0, 0, 0.56);
  const muzzleFlashMat = new THREE.MeshBasicMaterial({
    color: 0xfff4c2,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const flashCore = new THREE.Mesh(
    new THREE.SphereGeometry(0.11, 10, 8),
    muzzleFlashMat,
  );
  const flashCone = new THREE.Mesh(
    new THREE.ConeGeometry(0.11, 0.38, 10),
    muzzleFlashMat,
  );
  flashCone.rotation.x = Math.PI * 0.5;
  flashCone.position.z = 0.16;
  muzzleFlash.add(flashCore, flashCone);
  muzzleFlash.visible = false;
  barrelPivot.add(muzzleFlash);

  group.visible = false;
  return {
    group,
    barrelPivot,
    muzzleFlash,
    muzzleFlashMat,
    variants: {
      mortar: mortarGroup,
      missile: missileGroup,
      drill: drillGroup,
      grapple: grappleGroup,
      club: clubGroup,
      overdrive: overdriveGroup,
    },
  };
}

/**
 * Elevated overhead active-turn diamond/chevron beacon for unmistakable tabletop
 * turn readability without adding any ground selection rings.
 */
function buildActiveTurnBeacon(teamColor: string): {
  group: THREE.Group;
  chevronMat: THREE.MeshBasicMaterial;
  ringMat: THREE.MeshBasicMaterial;
} {
  const group = new THREE.Group();
  group.name = "active_turn_beacon";

  const chevronMat = new THREE.MeshBasicMaterial({
    color: teamColor,
    transparent: true,
    opacity: 0.94,
    depthWrite: false,
  });
  const diamond = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.125, 0),
    chevronMat,
  );
  diamond.name = "active_turn_diamond";
  diamond.position.y = 0.16;
  diamond.scale.set(0.85, 1.25, 0.85);
  diamond.renderOrder = 6;

  const pointer = new THREE.Mesh(
    new THREE.ConeGeometry(0.095, 0.16, 4),
    chevronMat,
  );
  pointer.name = "active_turn_pointer";
  pointer.rotation.x = Math.PI;
  pointer.position.y = -0.02;
  pointer.renderOrder = 6;

  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xfef08a,
    transparent: true,
    opacity: 0.78,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const haloRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.19, 0.018, 8, 22),
    ringMat,
  );
  haloRing.name = "active_turn_ring";
  haloRing.rotation.x = Math.PI * 0.5;
  haloRing.position.y = 0.16;
  haloRing.renderOrder = 6;

  group.add(diamond, pointer, haloRing);
  group.visible = false;
  return { group, chevronMat, ringMat };
}

let sharedDropShadowTexture: THREE.Texture | null = null;

function getSharedDropShadowTexture(): THREE.Texture {
  if (sharedDropShadowTexture) {
    return sharedDropShadowTexture;
  }
  const size = 128;
  const half = size * 0.5;
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      // Smooth zero-edge Gaussian paw contact AO oval in deep cool-slate tint
      const grad = ctx.createRadialGradient(half, half, 0, half, half, half - 1);
      grad.addColorStop(0.0, "rgba(10, 14, 24, 0.94)");
      grad.addColorStop(0.28, "rgba(10, 14, 24, 0.72)");
      grad.addColorStop(0.54, "rgba(10, 14, 24, 0.34)");
      grad.addColorStop(0.78, "rgba(10, 14, 24, 0.08)");
      grad.addColorStop(1.0, "rgba(10, 14, 24, 0.0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);

      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      sharedDropShadowTexture = texture;
      return texture;
    }
  }
  // Pure-Node / headless DataTexture fallback with identical smooth Gaussian falloff
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) / half - 1;
      const ny = (y + 0.5) / half - 1;
      const r2 = nx * nx + ny * ny;
      const r = Math.sqrt(r2);
      const t = Math.max(0, Math.min(1, (1 - r) / 0.28));
      const edge = t * t * (3 - 2 * t);
      const alpha = r >= 1 ? 0 : Math.exp(-3.8 * r2) * edge * 0.94;
      const idx = (y * size + x) * 4;
      data[idx] = 10;
      data[idx + 1] = 14;
      data[idx + 2] = 24;
      data[idx + 3] = Math.round(alpha * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.needsUpdate = true;
  sharedDropShadowTexture = tex;
  return tex;
}

/** Dispose module-level shared critter contact shadow texture during app teardown. */
export function disposeSharedCritterTextures(): void {
  if (sharedDropShadowTexture) {
    sharedDropShadowTexture.dispose();
    sharedDropShadowTexture = null;
  }
}

const BACKFLIP_ANIM_SEC = 0.55;
const KO_ANIM_SEC = 0.48;
const SUNLIT_RIM_COLOR = new THREE.Color(1.0, 0.95, 0.84);
const SHIELD_RIM_COLOR = new THREE.Color(0x63f5ff);
const VICTORY_RIM_COLOR = new THREE.Color(0xfef08a);
const HIT_FLASH_COLOR = new THREE.Color(0xfff5d6);

/**
 * Smooth 3D character rig for Critter Siege with automatic rigged GLB hero model
 * loading, procedural fallback, per-instance dynamic rim & hit-flash shader uniforms,
 * 4 calibrated animated hardpoint anchors, per-gadget weapon silhouettes & muzzle flash,
 * elevated active-turn overhead beacon, airborne ground contact shadow disc, expressive
 * squash-stretch/backflip/victory/shield-block animation, clean GPU disposal, and HP sprite.
 */
export class CritterRig {
  public readonly root: THREE.Group;
  public readonly anchors: HardpointAnchors;
  public readonly species: SpeciesId;

  private readonly bodyGroup: THREE.Group;
  private readonly apexGroup: THREE.Group;
  private readonly aimIndicator: THREE.Group;
  private readonly aimBarrelPivot: THREE.Group;
  private readonly aimMuzzleFlash: THREE.Group;
  private readonly aimMuzzleFlashMat: THREE.MeshBasicMaterial;
  private readonly weaponVariants: Record<WeaponSilhouetteKind, THREE.Group>;
  private readonly aimMuzzleOrb: THREE.Mesh;
  private readonly aimMuzzleOrbMat: THREE.MeshBasicMaterial;
  private readonly activeTurnBeacon: THREE.Group;
  private readonly activeTurnChevronMat: THREE.MeshBasicMaterial;
  private readonly activeTurnRingMat: THREE.MeshBasicMaterial;
  private readonly dropShadow: THREE.Mesh;
  private readonly dropShadowTexture: THREE.Texture | null;
  private readonly hitFlashMesh: THREE.Mesh;
  private readonly hitFlashMat: THREE.MeshBasicMaterial;
  private readonly teamColor: string;
  private readonly teamColorObj: THREE.Color;
  private readonly chargeTintColor = new THREE.Color(0x4df4ff);
  private readonly scratchRimColor = new THREE.Color();
  private readonly aimBaseQuat = new THREE.Quaternion();
  private readonly aimPitchQuat = new THREE.Quaternion();
  private readonly aimPitchAxis = new THREE.Vector3(1, 0, 0);
  private readonly label: string;

  private proceduralBody: THREE.Group | null;
  private customModel: THREE.Object3D | null = null;
  private animator: CritterAnimator | null = null;
  private rimUniforms: CritterRimUniforms[] = [];
  private customRimState: {
    rimColor: THREE.Color;
    rimStrength: number;
    rimPower: number;
    hitFlash: number;
    hitFlashColor: THREE.Color;
  } | null = null;
  private activeWeaponKind: WeaponSilhouetteKind = "mortar";
  private readonly packMortar: THREE.Group;
  private readonly packMortarFit: {
    pos: readonly [number, number, number];
    rot: readonly [number, number, number];
    scale: number;
  };
  private readonly packMortarBandMat: THREE.MeshStandardMaterial;
  private readonly packMortarForgeRing: THREE.Mesh;
  private readonly aimForgeRing: THREE.Mesh;
  private readonly forgeRingMat: THREE.MeshBasicMaterial;
  private forgeTier = 1;
  private readonly currentEquipped: Map<HardpointSlot, MutationId> = new Map();
  private currentApex: ApexId | null = null;

  private hpCanvas: HTMLCanvasElement | null = null;
  private hpTexture: THREE.CanvasTexture | null = null;
  private hpSprite: THREE.Sprite | null = null;
  private hpBarDrawn = false;
  private nameplateVisible = true;
  private currentHp = 100;
  private currentMaxHp = 100;
  private lastHp = -1;
  private lastMaxHp = -1;
  private animTime = 0;
  private wasAirborne = false;
  private backflipTimerSec = 0;
  private hitFlashTimerSec = 0;
  private hitFlashIntensity = 1;
  private hitFlashBaseScale = 1.0;
  private fireRecoilTimerSec = 0;
  private fireRecoilIntensity = 1;
  private muzzleFlashTimerSec = 0;
  private landingSquashTimerSec = 0;
  private landingSquashIntensity = 1;
  private shieldBlockTimerSec = 0;
  private victoryTimerSec = 0;
  private evolutionPulseTimerSec = 0;
  private chargeGlowIntensity = 0;
  private chargeRatio = 0;
  private aliveState = true;
  private koTimerSec = 0;
  private koShadowScale = 1.0;
  private koGagActive = false;
  private koGagDurationSec = KO_ANIM_SEC;
  private readonly koGagOffset = new THREE.Vector3();
  private readonly koGagRotation = new THREE.Euler();
  private readonly koGagScale = new THREE.Vector3(1, 1, 1);
  private baseRingScale = 1.0;
  private baseBeaconY = 1.56;
  private baseApexY = 0;
  private disposed = false;

  public constructor(
    species: SpeciesId,
    teamColor: string,
    label: string,
    autoLoadGlb = true,
  ) {
    this.species = species;
    this.teamColor = teamColor;
    this.teamColorObj = new THREE.Color(teamColor);
    this.label = label;

    this.root = new THREE.Group();
    this.root.name = `critter_${species}_${label}`;

    this.bodyGroup = new THREE.Group();
    this.bodyGroup.name = "body_group";
    this.root.add(this.bodyGroup);

    // Compact weathered hammered-brass & oak strapped back-mortar matching Plates 04-05 (outside rig.anchors)
    const packMortar = new THREE.Group();
    packMortar.name = "hero_pack_mortar";
    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xa68246,
      roughness: 0.46,
      metalness: 0.68,
    });
    this.packMortarBandMat = new THREE.MeshStandardMaterial({
      color: 0xa68246,
      roughness: 0.42,
      metalness: 0.74,
    });
    const oakMat = new THREE.MeshStandardMaterial({
      color: 0x5c3e26,
      roughness: 0.9,
      metalness: 0.0,
    });
    const borePts = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.11, 0.0),
      new THREE.Vector2(0.125, 0.08),
      new THREE.Vector2(0.095, 0.24),
      new THREE.Vector2(0.09, 0.42),
      new THREE.Vector2(0.125, 0.5),
      new THREE.Vector2(0.095, 0.51),
      new THREE.Vector2(0.068, 0.42),
      new THREE.Vector2(0.0, 0.4),
    ];
    const barrel = new THREE.Mesh(new THREE.LatheGeometry(borePts, 14), brassMat);
    barrel.castShadow = true;
    const cradle = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.075, 0.34, 7), oakMat);
    cradle.position.set(0, 0.14, 0.08);
    const bandA = new THREE.Mesh(
      new THREE.TorusGeometry(0.105, 0.016, 6, 12),
      this.packMortarBandMat,
    );
    bandA.rotation.x = Math.PI * 0.5;
    bandA.position.y = 0.14;
    const bandB = new THREE.Mesh(
      new THREE.TorusGeometry(0.098, 0.015, 6, 12),
      this.packMortarBandMat,
    );
    bandB.rotation.x = Math.PI * 0.5;
    bandB.position.y = 0.36;
    this.forgeRingMat = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
    });
    this.packMortarForgeRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.122, 0.014, 8, 18),
      this.forgeRingMat,
    );
    this.packMortarForgeRing.name = "pack_mortar_forge_ring";
    this.packMortarForgeRing.rotation.x = Math.PI * 0.5;
    this.packMortarForgeRing.position.y = 0.45;
    this.packMortarForgeRing.visible = false;
    const leatherPadMat = new THREE.MeshStandardMaterial({
      color: 0x4e321d,
      roughness: 0.92,
      metalness: 0.0,
    });
    const saddlePad = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.125, 0.28, 8),
      leatherPadMat,
    );
    saddlePad.scale.set(1.1, 1.0, 0.35);
    saddlePad.position.set(0, 0.15, 0.1);
    const rivetGeo = new THREE.SphereGeometry(0.018, 6, 6);
    const rivetA = new THREE.Mesh(rivetGeo, this.packMortarBandMat);
    rivetA.position.set(0, 0.08, 0.12);
    const rivetB = new THREE.Mesh(rivetGeo, this.packMortarBandMat);
    rivetB.position.set(0, 0.22, 0.12);
    packMortar.add(
      barrel,
      cradle,
      bandA,
      bandB,
      this.packMortarForgeRing,
      saddlePad,
      rivetA,
      rivetB,
    );

    const SPECIES_MORTAR_FIT: Readonly<
      Record<
        SpeciesId,
        {
          pos: readonly [number, number, number];
          rot: readonly [number, number, number];
          scale: number;
        }
      >
    > = {
      armadillo: { pos: [0.22, 0.74, -0.22], rot: [-0.26, 0.08, -0.46], scale: 1.02 },
      badger: { pos: [0.23, 0.72, -0.24], rot: [-0.26, 0.06, -0.44], scale: 1.04 },
      mole: { pos: [0.21, 0.68, -0.26], rot: [-0.24, 0.1, -0.42], scale: 0.98 },
      norway_rat: { pos: [0.16, 0.72, -0.18], rot: [-0.28, 0.1, -0.48], scale: 0.88 },
      glider_squirrel: { pos: [0.15, 0.66, -0.17], rot: [-0.28, 0.1, -0.5], scale: 0.84 },
      hedgehog: { pos: [0.2, 0.7, -0.25], rot: [-0.26, 0.08, -0.46], scale: 0.94 },
    };
    const fit = SPECIES_MORTAR_FIT[species] ?? SPECIES_MORTAR_FIT.armadillo;
    this.packMortar = packMortar;
    this.packMortarFit = fit;
    packMortar.position.set(fit.pos[0], fit.pos[1], fit.pos[2]);
    packMortar.rotation.set(fit.rot[0], fit.rot[1], fit.rot[2]);
    packMortar.scale.setScalar(fit.scale);
    this.bodyGroup.add(packMortar);

    const cachedModel =
      autoLoadGlb && hasCustomGlbSpecies(species)
        ? getCachedSpeciesModel(species)
        : null;

    if (cachedModel) {
      this.proceduralBody = null;
    } else {
      this.proceduralBody = withMaterialCache(() =>
        buildSpeciesGeometry(species),
      );
      this.bodyGroup.add(this.proceduralBody);
      this.collectRimUniformsFrom(this.proceduralBody);
    }

    this.anchors = {
      back: this.createAnchor("hardpoint_back", 0, 0.56, -0.32),
      legs: this.createAnchor("hardpoint_legs", 0, 0.14, 0.0),
      offense: this.createAnchor("hardpoint_offense", 0, 0.54, 0.1),
      crest: this.createAnchor("hardpoint_crest", 0, 0.86, 0.2),
    };

    this.apexGroup = new THREE.Group();
    this.apexGroup.name = "apex_aura";
    this.bodyGroup.add(this.apexGroup);

    const aimBuilt = withMaterialCache(() => buildAimIndicator(teamColor));
    this.aimIndicator = aimBuilt.group;
    this.aimBarrelPivot = aimBuilt.barrelPivot;
    this.aimMuzzleFlash = aimBuilt.muzzleFlash;
    this.aimMuzzleFlashMat = aimBuilt.muzzleFlashMat;
    this.weaponVariants = aimBuilt.variants;
    this.aimIndicator.position.set(0, 0.54, 0.24);
    const orbGeo = new THREE.SphereGeometry(0.095, 12, 10);
    this.aimMuzzleOrbMat = new THREE.MeshBasicMaterial({
      color: 0x4df4ff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.aimMuzzleOrb = new THREE.Mesh(orbGeo, this.aimMuzzleOrbMat);
    this.aimMuzzleOrb.name = "aim_muzzle_orb";
    this.aimMuzzleOrb.position.set(0, 0, 0.48);
    this.aimMuzzleOrb.renderOrder = 3;
    this.aimMuzzleOrb.visible = false;
    this.aimBarrelPivot.add(this.aimMuzzleOrb);

    this.aimForgeRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.088, 0.013, 8, 18),
      this.forgeRingMat,
    );
    this.aimForgeRing.name = "aim_forge_ring";
    this.aimForgeRing.position.set(0, 0, 0.4);
    this.aimForgeRing.visible = false;
    this.aimBarrelPivot.add(this.aimForgeRing);
    this.bodyGroup.add(this.aimIndicator);

    const beaconBuilt = buildActiveTurnBeacon(teamColor);
    this.activeTurnBeacon = beaconBuilt.group;
    this.activeTurnChevronMat = beaconBuilt.chevronMat;
    this.activeTurnRingMat = beaconBuilt.ringMat;
    this.activeTurnBeacon.position.set(0, this.baseBeaconY, 0);
    this.root.add(this.activeTurnBeacon);

    this.dropShadowTexture = getSharedDropShadowTexture();
    const shadowGeo = new THREE.PlaneGeometry(1.56, 1.56);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.dropShadowTexture,
      transparent: true,
      opacity: 0.64,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.dropShadow = new THREE.Mesh(shadowGeo, shadowMat);
    this.dropShadow.name = "drop_shadow";
    this.dropShadow.rotation.x = -Math.PI * 0.5;
    this.dropShadow.position.y = 0.035;
    this.dropShadow.renderOrder = 1;
    this.root.add(this.dropShadow);

    const flashGeo = new THREE.SphereGeometry(0.64, 16, 12);
    this.hitFlashMat = new THREE.MeshBasicMaterial({
      color: 0xfff4d6,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.hitFlashMesh = new THREE.Mesh(flashGeo, this.hitFlashMat);
    this.hitFlashMesh.name = "hit_flash_shell";
    this.hitFlashMesh.position.set(0, 0.56, 0);
    this.hitFlashMesh.visible = false;
    this.hitFlashMesh.renderOrder = 3;
    this.bodyGroup.add(this.hitFlashMesh);

    this.initHpBarSprite();

    if (cachedModel) {
      this.attachCustomModel(cachedModel);
    } else if (autoLoadGlb) {
      void this.tryLoadCustomModel();
    }
  }

  /** Return true when a custom sculpted GLB hero model is currently attached. */
  public isUsingCustomModel(): boolean {
    return this.customModel !== null;
  }

  /** Return the active skeletal {@link CritterAnimator} when a rigged GLB with clips is attached. */
  public getAnimator(): CritterAnimator | null {
    return this.animator;
  }

  /**
   * Drop in a custom external 3D model (e.g. a rigged sculpted GLB) while keeping
   * the 4 physical hardpoint anchors calibrated, skeletal animations, per-instance rim
   * shader uniforms, and HP bar intact.
   */
  public attachCustomModel(model: THREE.Object3D): void {
    if (this.disposed) {
      if (model.userData.isCachedGlbClone === true) {
        disposeSkeletons(model);
      } else {
        disposeObjectTree(model);
      }
      return;
    }

    if (this.animator) {
      this.animator.dispose();
      this.animator = null;
    }

    this.reparentRigAttachmentsToBodyGroup();

    if (this.proceduralBody) {
      this.bodyGroup.remove(this.proceduralBody);
      disposeObjectTree(this.proceduralBody);
      this.proceduralBody = null;
    }
    if (this.customModel) {
      this.bodyGroup.remove(this.customModel);
      if (this.customModel.userData.isCachedGlbClone === true) {
        this.clearOnBeforeRender(this.customModel);
        disposeSkeletons(this.customModel);
      } else {
        disposeObjectTree(this.customModel);
      }
      this.customModel = null;
    }

    this.rimUniforms = [];
    this.customRimState = {
      rimColor: new THREE.Color(1.0, 0.95, 0.84),
      rimStrength: 0.24,
      rimPower: 3.1,
      hitFlash: 0,
      hitFlashColor: new THREE.Color(1.0, 0.96, 0.84),
    };
    const rimState = this.customRimState;
    const isCachedClone = model.userData.isCachedGlbClone === true;

    model.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        const bindMeshMat = (mat: THREE.Material): void => {
          if (mat instanceof THREE.MeshStandardMaterial) {
            if (!getCritterRimUniforms(mat)) {
              applyCritterRimShader(
                mat,
                Number.isFinite(mat.envMapIntensity) ? mat.envMapIntensity : 1.05,
              );
            }
          }
        };
        if (Array.isArray(obj.material)) {
          for (const m of obj.material) {
            bindMeshMat(m);
          }
        } else if (obj.material) {
          bindMeshMat(obj.material);
        }

        if (isCachedClone) {
          // Bind per-instance rim/hit-flash uniforms via onBeforeRender so cached GLB
          // template materials stay strictly shared and untouched on rig disposal.
          obj.onBeforeRender = (
            _renderer,
            _scene,
            _camera,
            _geometry,
            mat,
          ): void => {
            const u = getCritterRimUniforms(mat);
            if (!u) return;
            u.uRimColor.value.copy(rimState.rimColor);
            u.uRimStrength.value = rimState.rimStrength;
            u.uRimPower.value = rimState.rimPower;
            u.uHitFlash.value = rimState.hitFlash;
            u.uHitFlashColor.value.copy(rimState.hitFlashColor);
          };
        } else {
          this.collectRimUniformsFrom(obj);
        }
      }
    });

    this.customModel = model;
    this.bodyGroup.add(model);

    const clips = getSpeciesAnimations(model);
    if (clips.length > 0) {
      this.animator = new CritterAnimator(model, clips);
      if (!this.aliveState) {
        this.animator.triggerKo();
      }
    }

    // Calibrate hardpoint anchors, aiming barrel, hitFlash, Apex halo, overhead beacon, and HP bar to GLB proportions
    // and parent mutation/weapon anchors directly onto resolved skeletal bones with safe bodyGroup fallback.
    const layout = GLB_ANCHOR_LAYOUTS[this.species];
    const bones = this.animator?.getRigBones() ?? null;
    this.attachObjectToBone(
      this.anchors.back,
      bones?.spine ?? bones?.pelvis ?? null,
      layout.back,
    );
    this.attachObjectToBone(
      this.anchors.legs,
      bones?.pelvis ?? null,
      layout.legs,
    );
    this.attachObjectToBone(
      this.anchors.offense,
      bones?.rightLimb ?? bones?.spine ?? null,
      layout.offense,
    );
    this.attachObjectToBone(
      this.anchors.crest,
      bones?.head ?? bones?.spine ?? null,
      layout.crest,
    );
    this.attachObjectToBone(
      this.aimIndicator,
      bones?.rightLimb ?? bones?.spine ?? null,
      [0, layout.aimY, layout.aimZ],
    );
    this.aimBaseQuat.copy(this.aimIndicator.quaternion);
    this.attachObjectToBone(
      this.packMortar,
      bones?.spine ?? bones?.pelvis ?? null,
      this.packMortarFit.pos,
      this.packMortarFit.rot,
      this.packMortarFit.scale,
    );

    this.baseApexY = layout.apexOffsetY;
    this.apexGroup.position.y = layout.apexOffsetY;
    this.baseRingScale = layout.ringScale;
    this.hitFlashMesh.position.set(0, layout.hitFlashY, 0);
    this.hitFlashBaseScale = layout.hitFlashScale;
    this.baseBeaconY = layout.hpSpriteY + 0.14;
    this.activeTurnBeacon.position.y = this.baseBeaconY;
    if (this.hpSprite) {
      this.hpSprite.position.y = layout.hpSpriteY;
    }
  }

  /**
   * Equip or swap hardpoint mutations and Apex synergy aura with strict GPU disposal
   * of replaced geometries/materials so zero leaked meshes accumulate.
   */
  public applyMutations(
    equipped: Partial<Record<HardpointSlot, MutationId>>,
    apex: ApexId | null,
  ): void {
    let upgraded = false;
    for (const slot of HARDPOINT_SLOTS) {
      const nextMutation = equipped[slot];
      const prevMutation = this.currentEquipped.get(slot);
      const anchor = this.anchors[slot];

      if (nextMutation === prevMutation) {
        continue;
      }

      this.clearGroupChildren(anchor);

      if (nextMutation !== undefined) {
        const attachment = withMaterialCache(() =>
          buildMutationMesh(nextMutation),
        );
        anchor.add(attachment);
        this.currentEquipped.set(slot, nextMutation);
        upgraded = true;
      } else {
        this.currentEquipped.delete(slot);
      }
    }

    if (apex !== this.currentApex) {
      this.clearGroupChildren(this.apexGroup);
      if (apex !== null) {
        this.apexGroup.add(withMaterialCache(() => buildApexVisual(apex)));
        upgraded = true;
      }
      this.currentApex = apex;
    }

    if (upgraded) {
      this.evolutionPulseTimerSec = 0.55;
    }
  }

  /** Switch the visible 3D weapon silhouette mounted on the critter's aiming rig. */
  public setEquippedGadget(gadgetId: GadgetId): void {
    const nextKind = resolveWeaponSilhouette(gadgetId);
    if (nextKind === this.activeWeaponKind) {
      return;
    }
    this.activeWeaponKind = nextKind;
    for (const [kind, grp] of Object.entries(this.weaponVariants) as Array<
      [WeaponSilhouetteKind, THREE.Group]
    >) {
      grp.visible = kind === nextKind;
    }
  }

  /**
   * Apply a PvE Siege Forge weapon tier visual sheen & glowing muzzle rune collar
   * onto both the hero's shoulder-slung pack mortar and active aiming barrel (`Mk.1` = standard).
   */
  public setForgeTierVisual(tier: number): void {
    const safeTier = Number.isFinite(tier)
      ? Math.max(1, Math.min(5, Math.floor(tier)))
      : 1;
    if (safeTier === this.forgeTier) {
      return;
    }
    this.forgeTier = safeTier;
    if (safeTier <= 1) {
      this.packMortarBandMat.color.setHex(0xa68246);
      this.packMortarBandMat.emissive.setHex(0x000000);
      this.packMortarBandMat.emissiveIntensity = 0;
      this.packMortarForgeRing.visible = false;
      this.aimForgeRing.visible = false;
      return;
    }
    const tierHex =
      safeTier >= 5
        ? 0xfbbf24
        : safeTier === 4
          ? 0xc084fc
          : safeTier === 3
            ? 0x38bdf8
            : 0x34d399;
    const emissiveInt =
      safeTier >= 5 ? 1.38 : safeTier === 4 ? 1.12 : safeTier === 3 ? 0.92 : 0.72;
    this.packMortarBandMat.color.setHex(tierHex);
    this.packMortarBandMat.emissive.setHex(tierHex);
    this.packMortarBandMat.emissiveIntensity = emissiveInt;
    this.forgeRingMat.color.setHex(tierHex);
    this.packMortarForgeRing.visible = true;
    this.aimForgeRing.visible = true;
  }

  /** Return the currently displayed 3D Siege Forge visual tier (`1..5`). */
  public getForgeTierVisual(): number {
    return this.forgeTier;
  }

  /** Update displayed HP bar ratio and alive/KO-topple visibility state. */
  public setHp(hp: number, maxHp: number, alive: boolean): void {
    const nextHp = Number.isFinite(hp) ? Math.max(0, hp) : this.currentHp;
    const nextMaxHp =
      Number.isFinite(maxHp) && maxHp > 0
        ? Math.max(1, maxHp)
        : this.currentMaxHp;

    if (!alive && this.aliveState) {
      this.aliveState = false;
      this.koTimerSec = this.koGagActive
        ? Math.max(this.koTimerSec, this.koGagDurationSec)
        : KO_ANIM_SEC;
      this.koShadowScale = 1.0;
      this.victoryTimerSec = 0;
      this.shieldBlockTimerSec = 0;
      this.root.visible = true;
      if (this.hpSprite) {
        this.hpSprite.visible = false;
      }
      this.aimIndicator.visible = false;
      this.activeTurnBeacon.visible = false;
      this.animator?.triggerKo();
    } else if (alive) {
      const wasKoOrGag = !this.aliveState || this.koGagActive;
      this.koGagActive = false;
      this.koGagDurationSec = KO_ANIM_SEC;
      this.koGagOffset.set(0, 0, 0);
      this.koGagRotation.set(0, 0, 0);
      this.koGagScale.set(1, 1, 1);
      if (wasKoOrGag) {
        this.bodyGroup.scale.set(1, 1, 1);
        this.bodyGroup.rotation.set(0, 0, 0);
        this.bodyGroup.position.set(0, 0, 0);
        this.dropShadow.scale.setScalar(this.baseRingScale);
        this.animator?.resetAlive();
      }
      this.aliveState = true;
      this.koTimerSec = 0;
      this.koShadowScale = 1.0;
      this.root.visible = true;
      if (this.hpSprite) {
        this.hpSprite.visible = this.nameplateVisible;
      }
    } else if (this.koTimerSec <= 0) {
      this.root.visible = false;
    }

    if (
      !this.hpBarDrawn ||
      nextHp !== this.lastHp ||
      nextMaxHp !== this.lastMaxHp
    ) {
      this.currentHp = nextHp;
      this.currentMaxHp = nextMaxHp;
      this.lastHp = nextHp;
      this.lastMaxHp = nextMaxHp;
      this.redrawHpBar();
    }
  }

  /** Enter opt-in 3D slapstick KO comedy gag mode, extending KO visibility beyond the default 0.48s tumble. */
  public beginKoGag(durationSec = 1.9): void {
    if (this.disposed) {
      return;
    }
    const safeDur =
      Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 1.9;
    this.koGagActive = true;
    this.koGagDurationSec = safeDur;
    this.aliveState = false;
    this.koTimerSec = safeDur;
    this.koShadowScale = 1.0;
    this.victoryTimerSec = 0;
    this.shieldBlockTimerSec = 0;
    this.koGagOffset.set(0, 0, 0);
    this.koGagRotation.set(0, 0, 0);
    this.koGagScale.set(1, 1, 1);
    this.bodyGroup.position.set(0, 0, 0);
    this.bodyGroup.rotation.set(0, 0, 0);
    this.bodyGroup.scale.set(1, 1, 1);
    this.root.visible = true;
    if (this.hpSprite) {
      this.hpSprite.visible = false;
    }
    this.aimIndicator.visible = false;
    this.activeTurnBeacon.visible = false;
    this.animator?.triggerKo();
  }

  /** Apply a slapstick KO gag pose (offset, Euler rotation, non-uniform scale) directly to the critter body. */
  public setKoGagPose(offset: Vec3, rotation: Vec3, scale: Vec3): void {
    if (this.disposed || !this.koGagActive || this.aliveState) {
      return;
    }
    const ox = Number.isFinite(offset.x) ? offset.x : 0;
    const oy = Number.isFinite(offset.y) ? offset.y : 0;
    const oz = Number.isFinite(offset.z) ? offset.z : 0;
    const rx = Number.isFinite(rotation.x) ? rotation.x : 0;
    const ry = Number.isFinite(rotation.y) ? rotation.y : 0;
    const rz = Number.isFinite(rotation.z) ? rotation.z : 0;
    const sx = Number.isFinite(scale.x) ? Math.max(0.001, scale.x) : 1;
    const sy = Number.isFinite(scale.y) ? Math.max(0.001, scale.y) : 1;
    const sz = Number.isFinite(scale.z) ? Math.max(0.001, scale.z) : 1;

    this.koGagOffset.set(ox, oy, oz);
    this.koGagRotation.set(rx, ry, rz);
    this.koGagScale.set(sx, sy, sz);

    this.bodyGroup.position.copy(this.koGagOffset);
    this.bodyGroup.rotation.copy(this.koGagRotation);
    this.bodyGroup.scale.copy(this.koGagScale);

    const horizScale = (sx + sz) * 0.5;
    const altAtten = Math.max(0.1, 1 - Math.max(0, oy) * 0.08);
    this.koShadowScale = Math.max(0.05, Math.min(1.5, horizScale * altAtten));
    this.dropShadow.scale.setScalar(this.baseRingScale * this.koShadowScale);
  }

  /** End an active KO comedy gag and restore bodyGroup transforms cleanly to identity. */
  public clearKoGag(): void {
    if (this.disposed || !this.koGagActive) {
      return;
    }
    this.koGagActive = false;
    this.koGagDurationSec = KO_ANIM_SEC;
    this.koGagOffset.set(0, 0, 0);
    this.koGagRotation.set(0, 0, 0);
    this.koGagScale.set(1, 1, 1);
    this.bodyGroup.position.set(0, 0, 0);
    this.bodyGroup.rotation.set(0, 0, 0);
    this.bodyGroup.scale.set(1, 1, 1);
    this.koTimerSec = 0;
    this.koShadowScale = 1.0;
    this.dropShadow.scale.setScalar(this.baseRingScale);
    if (!this.aliveState) {
      this.hitFlashMesh.visible = false;
      this.root.visible = false;
    }
  }

  /** Return true when this critter is currently playing its KO animation or comedy gag. */
  public isPlayingKoAnimation(): boolean {
    return !this.aliveState && this.koTimerSec > 0;
  }

  /** Return true if this critter should remain visible in the scene (alive or mid-KO animation). */
  public isVisuallyActive(): boolean {
    return this.aliveState || this.koTimerSec > 0;
  }

  /** Show or hide the 3D overhead nameplate sprite (hidden in Tabletop/Drone views where 2D tags render). */
  public setNameplateVisible(visible: boolean): void {
    this.nameplateVisible = visible;
    if (this.hpSprite) {
      if (visible && !this.hpBarDrawn) {
        this.redrawHpBar();
      }
      this.hpSprite.visible = visible && this.aliveState;
    }
  }

  /** Trigger a punchy brief emissive hit-flash shell, silhouette shader flash & recoil squash when taking damage. */
  public triggerHitFlash(intensity = 1): void {
    const clamped = Number.isFinite(intensity)
      ? Math.max(0.4, Math.min(1.6, intensity))
      : 1;
    this.hitFlashIntensity = clamped;
    this.hitFlashTimerSec = 0.16;
    this.hitFlashMesh.visible = true;
    this.animator?.triggerHitReact();
  }

  /** Trigger a punchy recoil kickback, barrel kick & starburst muzzle flash when firing. */
  public triggerFireRecoil(intensity = 1): void {
    const clamped = Number.isFinite(intensity)
      ? Math.max(0.4, Math.min(1.6, intensity))
      : 1;
    this.fireRecoilIntensity = clamped;
    this.fireRecoilTimerSec = 0.2;
    this.muzzleFlashTimerSec = 0.11;
    this.aimMuzzleFlash.visible = true;
    this.aimMuzzleFlash.rotation.z = this.animTime * 19.0;
    this.animator?.triggerFireRecoil();
  }

  /** Trigger a cyan Aegis shield ripple flare & defensive skeletal brace when blocking damage. */
  public triggerShieldBlock(): void {
    if (!this.aliveState) {
      return;
    }
    this.shieldBlockTimerSec = 0.44;
    this.animator?.triggerShieldBlock();
  }

  /** Trigger a celebratory victory hop, golden rim glow, and joyful skeletal cheer. */
  public triggerVictoryCelebration(): void {
    if (!this.aliveState) {
      return;
    }
    this.victoryTimerSec = 1.65;
    this.animator?.triggerVictoryCelebration();
  }

  /** Trigger the skeletal launch-jump clip immediately upon jump or backflip takeoff. */
  public triggerJump(): void {
    this.animator?.triggerJump();
  }

  /** Trigger a snappy landing squash when touching down from a jump or fall. */
  public triggerLandingSquash(intensity = 1): void {
    const clamped = Number.isFinite(intensity)
      ? Math.max(0.35, Math.min(1.5, intensity))
      : 1;
    this.landingSquashIntensity = clamped;
    this.landingSquashTimerSec = 0.16;
  }

  /** Return remaining hit-flash timer seconds (used by tests and animation verification). */
  public getHitFlashRemainingSec(): number {
    return this.hitFlashTimerSec;
  }

  /** Return remaining fire-recoil timer seconds (used by tests). */
  public getFireRecoilRemainingSec(): number {
    return this.fireRecoilTimerSec;
  }

  /** Return remaining landing-squash timer seconds (used by tests). */
  public getLandingSquashRemainingSec(): number {
    return this.landingSquashTimerSec;
  }

  /**
   * Position the soft dark ground contact shadow disc directly on terrain beneath
   * standing or airborne critters so jumps and cliff edges read clearly.
   */
  public updateDropShadow(groundY: number | null): void {
    if (
      groundY === null ||
      !Number.isFinite(groundY) ||
      (!this.aliveState && this.koTimerSec <= 0)
    ) {
      this.dropShadow.visible = false;
      return;
    }
    const heightAbove = Math.max(0, this.root.position.y - groundY);
    if (heightAbove >= 20.0) {
      this.dropShadow.visible = false;
      return;
    }
    const localGroundY = groundY - this.root.position.y;
    this.dropShadow.visible = true;
    this.dropShadow.position.set(0, localGroundY + 0.04, 0);
    const altitudeShrink = Math.max(0.42, 1.0 - heightAbove * 0.055);
    const koMult = this.aliveState ? 1.0 : this.koShadowScale;
    this.dropShadow.scale.setScalar(
      this.baseRingScale * altitudeShrink * koMult,
    );
    if (this.dropShadow.material instanceof THREE.MeshBasicMaterial) {
      this.dropShadow.material.opacity = Math.max(
        0.16,
        0.64 - heightAbove * 0.036,
      );
    }
  }

  /** Trigger a classic 3D artillery 360-degree backflip somersault animation. */
  public triggerBackflip(): void {
    this.backflipTimerSec = BACKFLIP_ANIM_SEC;
  }

  /** Set active muzzle energy telegraph glow (0..1) and optional weapon signature color. */
  public setChargeGlow(intensity: number, colorHex?: number): void {
    const clamped = Number.isFinite(intensity)
      ? Math.max(0, Math.min(1, intensity))
      : 0;
    this.chargeGlowIntensity = clamped;
    if (colorHex !== undefined && Number.isFinite(colorHex)) {
      this.aimMuzzleOrbMat.color.setHex(colorHex);
      this.chargeTintColor.setHex(colorHex);
    }
    if (clamped <= 0.01) {
      this.aimMuzzleOrb.visible = false;
      this.aimMuzzleOrbMat.opacity = 0;
      this.chargeRatio = 0;
    }
  }

  /** Set live hold-to-stretch charge ratio (0..1) driving coiled posture, rim tint, and weapon energy. */
  public setChargeState(
    charging: boolean,
    chargePower: number,
    colorHex?: number,
  ): void {
    const safePower = Number.isFinite(chargePower)
      ? Math.max(0, Math.min(1, chargePower))
      : 0;
    this.chargeRatio = charging ? safePower : 0;
    if (colorHex !== undefined && Number.isFinite(colorHex)) {
      this.chargeTintColor.setHex(colorHex);
      this.aimMuzzleOrbMat.color.setHex(colorHex);
    }
  }

  /** Return the current normalized muzzle charge telegraph glow (0..1). */
  public getChargeGlowIntensity(): number {
    return this.chargeGlowIntensity;
  }

  /** Advance idle breathing, lively hop & squash-stretch, charge coil, weapon recoil, overhead beacon, rim shader, and hardpoints. */
  public updateAnimation(
    dtSec: number,
    moving: boolean,
    velocityY: number,
    isActive: boolean,
    aimPitch = 0,
  ): void {
    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.1)) : 0;
    this.animTime += safeDt;

    // Animated KO tumble & shrink-out before hiding defeated critters
    if (!this.aliveState) {
      this.aimIndicator.visible = false;
      this.aimMuzzleOrb.visible = false;
      this.aimMuzzleOrbMat.opacity = 0;
      this.aimMuzzleFlash.visible = false;
      this.activeTurnBeacon.visible = false;
      if (this.hpSprite) {
        this.hpSprite.visible = false;
      }
      if (this.koGagActive && this.koTimerSec > 0) {
        this.animator?.update(safeDt * 0.6, {
          moving: false,
          airborne: false,
          isActive: false,
          alive: false,
          aimPitch: 0,
        });
        this.koTimerSec = Math.max(0, this.koTimerSec - safeDt);
        this.bodyGroup.position.copy(this.koGagOffset);
        this.bodyGroup.rotation.copy(this.koGagRotation);
        this.bodyGroup.scale.copy(this.koGagScale);
        this.dropShadow.scale.setScalar(this.baseRingScale * this.koShadowScale);
        if (this.hitFlashMesh.visible) {
          this.hitFlashMat.opacity = Math.max(0, this.hitFlashMat.opacity - safeDt * 3.5);
          if (this.hitFlashMat.opacity <= 0.01) {
            this.hitFlashMesh.visible = false;
          }
        }
        this.updateRimUniforms(false, 0);
        if (this.koTimerSec <= 0) {
          this.clearKoGag();
        }
      } else if (this.koTimerSec > 0) {
        // Advance baked 0.60s ko_tumble clip slightly faster so it finishes smoothly within KO_ANIM_SEC
        this.animator?.update(safeDt * 1.25, {
          moving: false,
          airborne: false,
          isActive: false,
          alive: false,
          aimPitch: 0,
        });
        this.koTimerSec = Math.max(0, this.koTimerSec - safeDt);
        const p = 1 - this.koTimerSec / KO_ANIM_SEC;
        const hopY = Math.sin(p * Math.PI) * 0.42 - p * p * 0.28;
        const shrink = Math.max(0.02, 1 - p * p * 0.98);
        const spinMult = this.animator ? 0.35 : 1.0;
        this.bodyGroup.position.set(0, hopY, 0);
        this.bodyGroup.rotation.set(
          p * 1.15 * spinMult,
          p * 4.2 * spinMult,
          p * 1.45 * spinMult,
        );
        this.bodyGroup.scale.setScalar(shrink);
        this.koShadowScale = shrink;
        this.dropShadow.scale.setScalar(this.baseRingScale * shrink);
        if (this.hitFlashMesh.visible) {
          this.hitFlashMat.opacity = Math.max(0, (1 - p) * 0.68);
        }
        this.updateRimUniforms(false, Math.max(0, (1 - p) * 0.65));
        if (this.koTimerSec <= 0) {
          this.hitFlashMesh.visible = false;
          this.root.visible = false;
        }
      } else {
        this.root.visible = false;
      }
      return;
    }

    const safeVy = Number.isFinite(velocityY) ? velocityY : 0;
    const airborne = Math.abs(safeVy) > 0.45;
    if (safeVy > 1.8 && !this.wasAirborne) {
      this.animator?.triggerJump();
    }
    this.wasAirborne = airborne;

    const hpRatio =
      this.currentMaxHp > 0 ? this.currentHp / this.currentMaxHp : 1;

    if (this.animator) {
      this.animator.update(safeDt, {
        moving,
        airborne,
        isActive,
        alive: true,
        aimPitch,
        chargeRatio: this.chargeRatio,
        hpRatio,
      });
    }

    if (this.shieldBlockTimerSec > 0) {
      this.shieldBlockTimerSec = Math.max(0, this.shieldBlockTimerSec - safeDt);
    }
    if (this.victoryTimerSec > 0) {
      this.victoryTimerSec = Math.max(0, this.victoryTimerSec - safeDt);
    }
    if (this.evolutionPulseTimerSec > 0) {
      this.evolutionPulseTimerSec = Math.max(
        0,
        this.evolutionPulseTimerSec - safeDt,
      );
    }

    // Blend subtle comic squash-and-stretch alongside skeletal motion when rigged,
    // or full procedural hop/roll fallback when procedural mesh is active.
    const proceduralBlend = this.animator ? 0.42 : 1.0;

    const bobSpeed = moving ? 12.5 : 3.2;
    const bobAmp = (moving ? 0.085 : 0.022) * proceduralBlend;
    const bobWave = Math.sin(this.animTime * bobSpeed);
    let bobY = Math.max(0, bobWave) * bobAmp;

    // Celebratory hops during victory cheer
    if (this.victoryTimerSec > 0) {
      const env = Math.min(1, this.victoryTimerSec / 0.35);
      bobY += Math.abs(Math.sin(this.animTime * 9.5)) * 0.24 * env;
    }

    const airborneStretch =
      Math.max(-0.08, Math.min(0.11, safeVy * 0.015)) *
      (this.animator ? 0.7 : 1.0);
    const hopSquash =
      (moving ? bobWave * 0.05 : Math.sin(this.animTime * 3.2) * 0.014) *
      proceduralBlend;

    // Coiled squash & subtle back-lean while stretching a shot
    const activeChargeCoil = isActive ? this.chargeRatio : 0;
    const chargeSquash = -0.11 * activeChargeCoil;
    const chargeLeanPitch = -0.14 * activeChargeCoil * (this.animator ? 0.5 : 1.0);

    let hitSquash = 0;
    let hitRecoilPitch = 0;
    let hitShaderFlash = 0;
    if (this.hitFlashTimerSec > 0) {
      this.hitFlashTimerSec = Math.max(0, this.hitFlashTimerSec - safeDt);
      const frac = this.hitFlashTimerSec / 0.16;
      const eased = frac * frac;
      hitSquash = -0.14 * eased * this.hitFlashIntensity;
      hitRecoilPitch =
        -0.24 * eased * this.hitFlashIntensity * (this.animator ? 0.55 : 1.0);
      hitShaderFlash = Math.min(0.82, eased * 0.78 * this.hitFlashIntensity);
      this.hitFlashMesh.visible = this.hitFlashTimerSec > 0.002;
      this.hitFlashMat.opacity = Math.min(
        0.58,
        eased * 0.52 * this.hitFlashIntensity,
      );
      const shellScale = this.hitFlashBaseScale * (1.0 + (1 - frac) * 0.34);
      this.hitFlashMesh.scale.set(shellScale, shellScale * 0.92, shellScale);
    } else if (this.hitFlashMesh.visible) {
      this.hitFlashMesh.visible = false;
      this.hitFlashMat.opacity = 0;
    }

    let fireRecoilZ = 0;
    let fireRecoilPitch = 0;
    let fireSquash = 0;
    let barrelKickZ = 0;
    if (this.fireRecoilTimerSec > 0) {
      this.fireRecoilTimerSec = Math.max(0, this.fireRecoilTimerSec - safeDt);
      const frac = this.fireRecoilTimerSec / 0.2;
      const eased = frac * frac;
      fireRecoilZ =
        -0.18 * eased * this.fireRecoilIntensity * (this.animator ? 0.65 : 1.0);
      fireRecoilPitch =
        -0.22 * eased * this.fireRecoilIntensity * (this.animator ? 0.5 : 1.0);
      fireSquash = -0.1 * eased * this.fireRecoilIntensity;
      barrelKickZ = -0.18 * eased * this.fireRecoilIntensity;
    }

    if (this.muzzleFlashTimerSec > 0) {
      this.muzzleFlashTimerSec = Math.max(0, this.muzzleFlashTimerSec - safeDt);
      const mFrac = this.muzzleFlashTimerSec / 0.11;
      this.aimMuzzleFlash.visible = this.muzzleFlashTimerSec > 0.002;
      this.aimMuzzleFlashMat.opacity = Math.min(0.98, mFrac * 1.15);
      const mScale = (0.75 + (1 - mFrac) * 0.9) * this.fireRecoilIntensity;
      this.aimMuzzleFlash.scale.set(mScale, mScale, mScale * 1.15);
    } else if (this.aimMuzzleFlash.visible) {
      this.aimMuzzleFlash.visible = false;
      this.aimMuzzleFlashMat.opacity = 0;
    }

    let landSquash = 0;
    if (this.landingSquashTimerSec > 0) {
      this.landingSquashTimerSec = Math.max(
        0,
        this.landingSquashTimerSec - safeDt,
      );
      const frac = this.landingSquashTimerSec / 0.16;
      landSquash = -0.16 * frac * frac * this.landingSquashIntensity;
    }

    this.bodyGroup.position.set(0, bobY, fireRecoilZ);

    const scaleY = Math.max(
      0.72,
      1.0 +
        airborneStretch +
        hopSquash +
        chargeSquash +
        hitSquash +
        fireSquash +
        landSquash,
    );
    const scaleXZ = 1.0 / Math.sqrt(Math.max(0.72, scaleY));
    const lerpK = Math.min(1, safeDt * 18);
    this.bodyGroup.scale.x += (scaleXZ - this.bodyGroup.scale.x) * lerpK;
    this.bodyGroup.scale.y += (scaleY - this.bodyGroup.scale.y) * lerpK;
    this.bodyGroup.scale.z += (scaleXZ - this.bodyGroup.scale.z) * lerpK;

    if (this.backflipTimerSec > 0) {
      this.backflipTimerSec = Math.max(0, this.backflipTimerSec - safeDt);
      if (this.backflipTimerSec <= 0) {
        // Normalize -2pi to 0 so the next frame's pitch lerp never spins backward 360 degrees
        this.bodyGroup.rotation.x = 0;
      } else {
        const flipProgress = 1 - this.backflipTimerSec / BACKFLIP_ANIM_SEC;
        this.bodyGroup.rotation.x = -flipProgress * Math.PI * 2;
      }
      this.bodyGroup.rotation.y = 0;
      this.bodyGroup.rotation.z *= Math.exp(-10 * safeDt);
    } else {
      const targetPitch =
        Math.max(-0.26, Math.min(0.26, -safeVy * 0.036)) *
          (this.animator ? 0.6 : 1.0) +
        chargeLeanPitch +
        hitRecoilPitch +
        fireRecoilPitch;
      const moveRoll = moving
        ? Math.sin(this.animTime * 12.5) * 0.085 * proceduralBlend
        : 0;
      const victoryRoll =
        this.victoryTimerSec > 0
          ? Math.sin(this.animTime * 14.0) *
            0.14 *
            Math.min(1, this.victoryTimerSec / 0.35)
          : 0;
      this.bodyGroup.rotation.x +=
        (targetPitch - this.bodyGroup.rotation.x) * Math.min(1, safeDt * 14);
      this.bodyGroup.rotation.y *= Math.max(0, 1 - safeDt * 12);
      this.bodyGroup.rotation.z +=
        (moveRoll + victoryRoll - this.bodyGroup.rotation.z) *
        Math.min(1, safeDt * 12);
    }

    // Animate Apex aura & equipped hardpoints (wings flutter, Aegis shield shimmer/block flare)
    if (this.apexGroup.children.length > 0) {
      this.apexGroup.rotation.y += safeDt * 1.65;
      this.apexGroup.position.y =
        this.baseApexY + Math.sin(this.animTime * 3.4) * 0.055;
    }
    this.animateHardpoints(airborne, moving);

    // Subtle forged weapon rune collar pulse for Mk.2-5 Siege Forge upgrades
    if (this.forgeTier >= 2) {
      const pulseHz = 3.8 + (this.forgeTier - 2) * 0.65;
      const forgePulse = 0.66 + 0.24 * Math.sin(this.animTime * pulseHz);
      this.forgeRingMat.opacity = forgePulse;
      const ringScale = 0.97 + 0.055 * Math.sin(this.animTime * pulseHz);
      this.packMortarForgeRing.scale.set(ringScale, ringScale, 1);
      this.aimForgeRing.scale.set(ringScale, ringScale, 1);
      if (this.forgeTier >= 4) {
        this.packMortarBandMat.emissiveIntensity =
          0.42 + 0.28 * (0.5 + 0.5 * Math.sin(this.animTime * pulseHz));
      }
    }

    // Update dynamic per-critter Fresnel rim shader + silhouette hit-flash
    this.updateRimUniforms(isActive, hitShaderFlash);

    // Elevated overhead active-turn diamond/chevron beacon
    this.activeTurnBeacon.visible = isActive;
    if (isActive) {
      const bob = Math.sin(this.animTime * 5.2) * 0.075;
      this.activeTurnBeacon.position.y = this.baseBeaconY + bob;
      this.activeTurnBeacon.rotation.y += safeDt * 2.4;
      const beaconScale =
        1.0 +
        Math.sin(this.animTime * 6.4) * 0.08 +
        this.chargeRatio * 0.22;
      this.activeTurnBeacon.scale.setScalar(beaconScale);
      this.activeTurnChevronMat.opacity =
        0.86 + Math.sin(this.animTime * 6.4) * 0.12;
      if (this.chargeRatio > 0.05) {
        this.activeTurnRingMat.color
          .copy(VICTORY_RIM_COLOR)
          .lerp(this.chargeTintColor, Math.min(1, this.chargeRatio * 1.1));
        this.activeTurnRingMat.opacity = 0.78 + this.chargeRatio * 0.2;
      } else {
        this.activeTurnRingMat.color.copy(VICTORY_RIM_COLOR);
        this.activeTurnRingMat.opacity = 0.68 + Math.sin(this.animTime * 5.2) * 0.14;
      }
    }

    this.aimIndicator.visible = isActive;
    this.aimBarrelPivot.position.z = barrelKickZ;
    if (isActive) {
      const clampedAimPitch = Number.isFinite(aimPitch)
        ? Math.max(-0.85, Math.min(1.15, aimPitch))
        : 0;
      this.aimPitchQuat.setFromAxisAngle(this.aimPitchAxis, -clampedAimPitch);
      this.aimIndicator.quaternion.copy(this.aimBaseQuat).multiply(this.aimPitchQuat);
      if (this.chargeGlowIntensity > 0.01) {
        const pulse = 1 + Math.sin(this.animTime * 14) * 0.14;
        const orbScale = (0.65 + this.chargeGlowIntensity * 1.15) * pulse;
        this.aimMuzzleOrb.visible = true;
        this.aimMuzzleOrb.scale.setScalar(orbScale);
        this.aimMuzzleOrbMat.opacity = Math.min(
          0.92,
          0.22 + this.chargeGlowIntensity * 0.66,
        );
      } else {
        this.aimMuzzleOrb.visible = false;
        this.aimMuzzleOrbMat.opacity = 0;
      }
    } else if (this.aimMuzzleOrb.visible) {
      this.aimMuzzleOrb.visible = false;
      this.aimMuzzleOrbMat.opacity = 0;
    }
  }

  /** Dispose all geometries, materials, and textures owned by this rig. */
  public dispose(): void {
    this.disposed = true;

    for (const slot of HARDPOINT_SLOTS) {
      this.clearGroupChildren(this.anchors[slot]);
    }
    this.currentEquipped.clear();

    this.clearGroupChildren(this.apexGroup);
    this.currentApex = null;

    this.reparentRigAttachmentsToBodyGroup();
    this.bodyGroup.remove(this.aimIndicator);
    disposeObjectTree(this.aimIndicator);

    this.root.remove(this.activeTurnBeacon);
    disposeObjectTree(this.activeTurnBeacon);

    if (this.proceduralBody) {
      this.bodyGroup.remove(this.proceduralBody);
      disposeObjectTree(this.proceduralBody);
      this.proceduralBody = null;
    }
    if (this.animator) {
      this.animator.dispose();
      this.animator = null;
    }
    if (this.customModel) {
      this.bodyGroup.remove(this.customModel);
      if (this.customModel.userData.isCachedGlbClone === true) {
        this.clearOnBeforeRender(this.customModel);
        disposeSkeletons(this.customModel);
      } else {
        disposeObjectTree(this.customModel);
      }
      this.customModel = null;
    }
    this.rimUniforms = [];
    this.customRimState = null;

    const mortarNode = this.bodyGroup.getObjectByName("hero_pack_mortar");
    if (mortarNode) {
      disposeObjectTree(mortarNode);
      this.bodyGroup.remove(mortarNode);
    }
    this.bodyGroup.remove(this.hitFlashMesh);
    this.hitFlashMesh.geometry.dispose();
    this.hitFlashMat.dispose();

    this.root.remove(this.dropShadow);
    this.dropShadow.geometry.dispose();
    disposeMaterial(this.dropShadow.material);

    if (this.hpSprite) {
      this.root.remove(this.hpSprite);
      disposeMaterial(this.hpSprite.material);
      this.hpSprite = null;
    }
    if (this.hpTexture) {
      this.hpTexture.dispose();
      this.hpTexture = null;
    }
    this.hpCanvas = null;
  }

  private clearOnBeforeRender(root: THREE.Object3D): void {
    const noop = (): void => undefined;
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.onBeforeRender = noop;
      }
    });
  }

  private collectRimUniformsFrom(root: THREE.Object3D): void {
    const seen = new Set<CritterRimUniforms>(this.rimUniforms);
    const registerMat = (mat: THREE.Material): void => {
      const u = getCritterRimUniforms(mat);
      if (u && !seen.has(u)) {
        seen.add(u);
        this.rimUniforms.push(u);
      }
    };
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        if (Array.isArray(obj.material)) {
          for (const item of obj.material) {
            registerMat(item);
          }
        } else if (obj.material) {
          registerMat(obj.material);
        }
      }
    });
  }

  private updateRimUniforms(isActive: boolean, hitFlashAmount: number): void {
    if (this.rimUniforms.length === 0 && !this.customRimState) {
      return;
    }
    let rimStrength = 0.24;
    let rimPower = 3.1;
    this.scratchRimColor.copy(SUNLIT_RIM_COLOR);

    if (this.shieldBlockTimerSec > 0) {
      const f = this.shieldBlockTimerSec / 0.44;
      rimStrength = 0.35 + Math.sin(f * Math.PI) * 0.95;
      rimPower = 1.9;
      this.scratchRimColor.copy(SHIELD_RIM_COLOR);
    } else if (this.evolutionPulseTimerSec > 0) {
      const f = this.evolutionPulseTimerSec / 0.55;
      rimStrength = 0.35 + Math.sin(f * Math.PI) * 0.9;
      rimPower = 2.0;
      this.scratchRimColor.copy(SHIELD_RIM_COLOR).lerp(VICTORY_RIM_COLOR, 0.5);
    } else if (this.victoryTimerSec > 0) {
      const pulse = 0.5 + 0.5 * Math.sin(this.animTime * 8.5);
      rimStrength = 0.65 + pulse * 0.45;
      rimPower = 2.1;
      this.scratchRimColor.copy(VICTORY_RIM_COLOR);
    } else if (isActive) {
      const pulse = 0.5 + 0.5 * Math.sin(this.animTime * 4.8);
      if (this.chargeRatio > 0.04) {
        rimStrength = 0.62 + this.chargeRatio * 0.58 + pulse * 0.14;
        rimPower = 2.0;
        this.scratchRimColor
          .copy(this.teamColorObj)
          .lerp(this.chargeTintColor, Math.min(1, 0.35 + this.chargeRatio * 0.65));
      } else {
        rimStrength = 0.52 + pulse * 0.26;
        rimPower = 2.25;
        this.scratchRimColor
          .copy(this.teamColorObj)
          .lerp(VICTORY_RIM_COLOR, 0.38);
      }
    }

    if (this.customRimState) {
      this.customRimState.rimColor.copy(this.scratchRimColor);
      this.customRimState.rimStrength = rimStrength;
      this.customRimState.rimPower = rimPower;
      this.customRimState.hitFlash = hitFlashAmount;
      this.customRimState.hitFlashColor.copy(HIT_FLASH_COLOR);
    }

    for (let i = 0; i < this.rimUniforms.length; i++) {
      const u = this.rimUniforms[i];
      if (!u) continue;
      u.uRimColor.value.copy(this.scratchRimColor);
      u.uRimStrength.value = rimStrength;
      u.uRimPower.value = rimPower;
      u.uHitFlash.value = hitFlashAmount;
      u.uHitFlashColor.value.copy(HIT_FLASH_COLOR);
    }
  }

  private animateHardpoints(airborne: boolean, moving: boolean): void {
    // Subtle wing flutter when glider_wings are equipped
    if (this.currentEquipped.get("back") === "glider_wings") {
      const wingRoot = this.anchors.back.children[0];
      if (wingRoot) {
        const flapSpeed = airborne ? 16.0 : moving ? 8.0 : 3.2;
        const flapAmp = airborne ? 0.22 : moving ? 0.08 : 0.03;
        wingRoot.rotation.x = Math.sin(this.animTime * flapSpeed) * flapAmp;
      }
    }

    // Rocket pack thruster plume flicker
    if (this.currentEquipped.get("back") === "rocket_pack") {
      const flicker =
        (airborne ? 1.25 : moving ? 1.0 : 0.72) +
        Math.sin(this.animTime * 28.0) * 0.18;
      for (const sideName of ["rocket_pack_plume_l", "rocket_pack_plume_r"]) {
        const plume = this.anchors.back.getObjectByName(sideName);
        if (plume) {
          plume.scale.set(0.95, Math.max(0.4, flicker), 0.95);
        }
      }
    }

    // Subtle targeting gem pulse on predator_crest
    if (this.currentEquipped.get("crest") === "predator_crest") {
      const gem = this.anchors.crest.getObjectByName("predator_crest_gem");
      if (
        gem instanceof THREE.Mesh &&
        gem.material instanceof THREE.MeshStandardMaterial
      ) {
        const pulse = 0.5 + 0.5 * Math.sin(this.animTime * 5.0);
        gem.material.emissiveIntensity = 0.95 + pulse * 0.45;
      }
    }
  }

  private async tryLoadCustomModel(): Promise<void> {
    const model = await loadCritterGlbModel(this.species);
    if (!model) {
      return;
    }
    if (this.disposed || this.customModel !== null) {
      if (model.userData.isCachedGlbClone === true) {
        disposeSkeletons(model);
      } else {
        disposeObjectTree(model);
      }
      return;
    }
    this.attachCustomModel(model);
  }

  private reparentRigAttachmentsToBodyGroup(): void {
    const attachments: THREE.Object3D[] = [
      this.anchors.back,
      this.anchors.legs,
      this.anchors.offense,
      this.anchors.crest,
      this.aimIndicator,
    ];
    for (const obj of attachments) {
      if (obj.parent !== this.bodyGroup) {
        obj.removeFromParent();
        this.bodyGroup.add(obj);
      }
      obj.quaternion.set(0, 0, 0, 1);
      obj.scale.set(1, 1, 1);
    }
    if (this.packMortar.parent !== this.bodyGroup) {
      this.packMortar.removeFromParent();
      this.bodyGroup.add(this.packMortar);
    }
    this.packMortar.position.set(
      this.packMortarFit.pos[0],
      this.packMortarFit.pos[1],
      this.packMortarFit.pos[2],
    );
    this.packMortar.rotation.set(
      this.packMortarFit.rot[0],
      this.packMortarFit.rot[1],
      this.packMortarFit.rot[2],
    );
    this.packMortar.scale.setScalar(this.packMortarFit.scale);
    this.aimBaseQuat.set(0, 0, 0, 1);
  }

  private attachObjectToBone(
    obj: THREE.Object3D,
    targetBone: THREE.Object3D | null,
    bodyLocalPos: readonly [number, number, number],
    bodyLocalRot?: readonly [number, number, number],
    bodyLocalScale = 1,
  ): void {
    if (!targetBone) {
      if (obj.parent !== this.bodyGroup) {
        obj.removeFromParent();
        this.bodyGroup.add(obj);
      }
      obj.position.set(bodyLocalPos[0], bodyLocalPos[1], bodyLocalPos[2]);
      if (bodyLocalRot) {
        obj.rotation.set(bodyLocalRot[0], bodyLocalRot[1], bodyLocalRot[2]);
      } else {
        obj.quaternion.set(0, 0, 0, 1);
      }
      obj.scale.setScalar(bodyLocalScale);
      return;
    }

    this.bodyGroup.updateMatrixWorld(true);
    const worldPos = new THREE.Vector3(
      bodyLocalPos[0],
      bodyLocalPos[1],
      bodyLocalPos[2],
    );
    this.bodyGroup.localToWorld(worldPos);

    const bodyWorldQuat = new THREE.Quaternion();
    this.bodyGroup.getWorldQuaternion(bodyWorldQuat);
    if (bodyLocalRot) {
      const localQuat = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(bodyLocalRot[0], bodyLocalRot[1], bodyLocalRot[2]),
      );
      bodyWorldQuat.multiply(localQuat);
    }

    const boneWorldQuat = new THREE.Quaternion();
    targetBone.getWorldQuaternion(boneWorldQuat);

    const boneWorldScale = new THREE.Vector3();
    targetBone.getWorldScale(boneWorldScale);

    if (obj.parent !== targetBone) {
      obj.removeFromParent();
      targetBone.add(obj);
    }
    targetBone.worldToLocal(worldPos);
    obj.position.copy(worldPos);
    obj.quaternion.copy(boneWorldQuat).invert().multiply(bodyWorldQuat);
    obj.scale.set(
      Math.abs(boneWorldScale.x) > 1e-4 ? bodyLocalScale / boneWorldScale.x : bodyLocalScale,
      Math.abs(boneWorldScale.y) > 1e-4 ? bodyLocalScale / boneWorldScale.y : bodyLocalScale,
      Math.abs(boneWorldScale.z) > 1e-4 ? bodyLocalScale / boneWorldScale.z : bodyLocalScale,
    );
  }

  private createAnchor(
    name: string,
    x: number,
    y: number,
    z: number,
  ): THREE.Group {
    const group = new THREE.Group();
    group.name = name;
    group.position.set(x, y, z);
    this.bodyGroup.add(group);
    return group;
  }

  private clearGroupChildren(group: THREE.Group): void {
    while (group.children.length > 0) {
      const child = group.children[group.children.length - 1];
      if (!child) {
        break;
      }
      group.remove(child);
      disposeObjectTree(child);
    }
  }

  private initHpBarSprite(): void {
    if (typeof document === "undefined") {
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 72;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    this.hpCanvas = canvas;
    this.hpTexture = new THREE.CanvasTexture(canvas);
    this.hpTexture.colorSpace = THREE.SRGBColorSpace;
    const spriteMat = new THREE.SpriteMaterial({
      map: this.hpTexture,
      transparent: true,
      depthTest: false,
    });
    const sprite = new THREE.Sprite(spriteMat);
    sprite.name = "hp_bar_sprite";
    sprite.position.set(0, 1.56, 0);
    sprite.scale.set(1.34, 0.36, 1);
    sprite.renderOrder = 10;
    sprite.visible = this.nameplateVisible;
    this.hpSprite = sprite;
    this.root.add(sprite);
    // Defer initial canvas draw until first setHp() (avoids redundant 100/100 draw on spawn & lobby rigs)
  }

  private redrawHpBar(): void {
    if (!this.hpCanvas || !this.hpTexture) {
      return;
    }
    const ctx = this.hpCanvas.getContext("2d");
    if (!ctx) {
      return;
    }
    this.hpBarDrawn = true;
    const w = this.hpCanvas.width;
    const h = this.hpCanvas.height;
    ctx.clearRect(0, 0, w, h);

    // Sleek dark pill backing with subtle team accent border
    ctx.fillStyle = "rgba(10, 18, 32, 0.82)";
    ctx.beginPath();
    ctx.roundRect(10, 8, w - 20, h - 16, 14);
    ctx.fill();

    ctx.strokeStyle = this.teamColor;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Name + live numeric HP readout so lethal range is clear at a glance
    const displayHp = Math.ceil(this.currentHp);
    ctx.fillStyle = "#f8fafc";
    ctx.font = "700 18px system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(this.label.slice(0, 11), 24, 25);

    ctx.fillStyle =
      displayHp <= 65 ? "#fca5a5" : "#cbd5e1";
    ctx.font = "800 17px ui-monospace, SFMono-Regular, monospace";
    ctx.textAlign = "right";
    ctx.fillText(`${displayHp}`, w - 24, 25);

    // HP bar track & fill
    const ratio = Math.max(0, Math.min(1, this.currentHp / this.currentMaxHp));
    const barX = 24;
    const barY = 42;
    const barW = w - 48;
    const barH = 12;

    ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, barH, 6);
    ctx.fill();

    const fillColor =
      ratio > 0.55 ? "#4ade80" : ratio > 0.25 ? "#fbbf24" : "#f87171";
    ctx.fillStyle = fillColor;
    if (ratio > 0) {
      ctx.beginPath();
      ctx.roundRect(barX, barY, Math.max(8, barW * ratio), barH, 6);
      ctx.fill();
    }

    this.hpTexture.needsUpdate = true;
  }
}
