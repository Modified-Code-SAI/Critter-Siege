import * as THREE from "three";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkeleton } from "three/examples/jsm/utils/SkeletonUtils.js";
import type { SpeciesId } from "@critter/shared";
import { applyCritterRimShader, disposeSkeletons } from "./vfxShared.js";

/** Resolve normalized Vite BASE_URL with a guaranteed single trailing slash. */
function resolveBaseUrl(baseOverride?: string): string {
  const raw = baseOverride ?? import.meta.env?.BASE_URL ?? "/";
  const trimmed = raw.trim();
  if (!trimmed) {
    return "/";
  }
  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

/** Complete 6-species roster backed by rigged & animated sculpted GLB hero models. */
const CUSTOM_GLB_PATHS: Readonly<Record<SpeciesId, string>> = {
  mole: "models/mole.glb",
  norway_rat: "models/norway_rat.glb",
  badger: "models/badger.glb",
  glider_squirrel: "models/glider_squirrel.glb",
  hedgehog: "models/hedgehog.glb",
  armadillo: "models/armadillo.glb",
};

/** Handcrafted sculpted set-piece landmark & fortress/bridge prop identifiers. */
export type PropLandmarkKind =
  | "watchtower"
  | "ruin_arch"
  | "gnarled_pine"
  | "fortress_watchtower"
  | "rope_bridge_post";

const PROP_GLB_PATHS: Readonly<Record<PropLandmarkKind, string>> = {
  watchtower: "models/props/watchtower.glb",
  ruin_arch: "models/props/ruin_arch.glb",
  gnarled_pine: "models/props/gnarled_pine.glb",
  fortress_watchtower: "models/props/fortress_watchtower.glb",
  rope_bridge_post: "models/props/rope_bridge_post.glb",
};

const BOSS_GLB_PATH = "models/ironback_boss.glb";
const BOSS_CACHE_KEY = "ironback_boss" as const;

const templateCache = new Map<SpeciesId, Promise<THREE.Group | null>>();
const resolvedTemplates = new Map<SpeciesId, THREE.Group>();
const propTemplateCache = new Map<PropLandmarkKind, Promise<THREE.Group | null>>();
const resolvedPropTemplates = new Map<PropLandmarkKind, THREE.Group>();
const bossTemplateCache = new Map<
  typeof BOSS_CACHE_KEY,
  Promise<THREE.Group | null>
>();
const resolvedBossTemplates = new Map<typeof BOSS_CACHE_KEY, THREE.Group>();
let bossRequested = false;
let cacheEpoch = 0;
let sharedLoader: GLTFLoader | null = null;
let sharedDracoLoader: DRACOLoader | null = null;

/** Return the bundled static Vite public path prefix for Draco WASM/JS decoders. */
export function getDracoDecoderPath(baseOverride?: string): string {
  return `${resolveBaseUrl(baseOverride)}draco/`;
}

function getOrCreateDracoLoader(): DRACOLoader | null {
  if (typeof window === "undefined" || typeof fetch === "undefined") {
    return null;
  }
  if (!sharedDracoLoader) {
    try {
      const draco = new DRACOLoader();
      draco.setDecoderPath(getDracoDecoderPath());
      sharedDracoLoader = draco;
    } catch {
      return null;
    }
  }
  return sharedDracoLoader;
}

function getLoader(): GLTFLoader {
  if (!sharedLoader) {
    sharedLoader = new GLTFLoader();
  }
  if (!sharedLoader.dracoLoader) {
    const draco = getOrCreateDracoLoader();
    if (draco) {
      sharedLoader.setDRACOLoader(draco);
    }
  }
  return sharedLoader;
}

/** Expose the shared GLTFLoader instance (with single shared DRACOLoader in browser envs) for diagnostics/tests. */
export function getSharedGltfLoader(): GLTFLoader {
  return getLoader();
}

/** Expose the single shared DRACOLoader instance if initialized in a browser environment (null in headless Node). */
export function getSharedDracoLoader(): DRACOLoader | null {
  getLoader();
  return sharedDracoLoader;
}

const TEXTURE_PROP_KEYS = [
  "map",
  "normalMap",
  "roughnessMap",
  "metalnessMap",
  "emissiveMap",
  "aoMap",
  "bumpMap",
  "alphaMap",
  "lightMap",
] as const;

function disposeTemplateTree(root: THREE.Object3D): void {
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  const collectMat = (material: THREE.Material): void => {
    if (mats.has(material)) {
      return;
    }
    mats.add(material);
    const matRecord = material as unknown as Record<string, unknown>;
    for (const key of TEXTURE_PROP_KEYS) {
      const tex = matRecord[key];
      if (tex instanceof THREE.Texture) {
        textures.add(tex);
      }
    }
  };

  root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) {
      obj.dispose();
    }
    if (obj instanceof THREE.Mesh) {
      geos.add(obj.geometry);
      if (Array.isArray(obj.material)) {
        for (const item of obj.material) {
          collectMat(item);
        }
      } else {
        collectMat(obj.material);
      }
    }
  });

  disposeSkeletons(root);
  for (const tex of textures) {
    tex.dispose();
  }
  for (const mat of mats) {
    mat.dispose();
  }
  for (const geo of geos) {
    geo.dispose();
  }
}

function tuneGlbMaterial(
  material: THREE.Material,
  isCritter: boolean,
  tuned: Set<THREE.Material>,
): void {
  if (tuned.has(material)) {
    return;
  }
  tuned.add(material);
  if (material instanceof THREE.MeshStandardMaterial) {
    material.roughness = Math.max(0.48, Math.min(0.92, material.roughness));
    material.metalness = Math.min(0.22, Math.max(0.0, material.metalness));
    if (material.map) {
      material.map.colorSpace = THREE.SRGBColorSpace;
    }
    if (isCritter) {
      applyCritterRimShader(material, 1.05);
    } else {
      material.envMapIntensity = 0.95;
    }
  }
}

function normalizeGlbAsset(
  sceneRoot: THREE.Object3D,
  wrapperName: string,
  isCritter: boolean,
  maxGroundOffset: number,
  animations?: readonly THREE.AnimationClip[],
): THREE.Group {
  const wrapper = new THREE.Group();
  wrapper.name = wrapperName;
  const tunedMats = new Set<THREE.Material>();

  sceneRoot.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
      obj.frustumCulled = !(obj instanceof THREE.SkinnedMesh);
      if (Array.isArray(obj.material)) {
        for (const mat of obj.material) {
          tuneGlbMaterial(mat, isCritter, tunedMats);
        }
      } else {
        tuneGlbMaterial(obj.material, isCritter, tunedMats);
      }
    }
  });

  wrapper.add(sceneRoot);
  wrapper.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(wrapper);
  if (
    Number.isFinite(box.min.y) &&
    Number.isFinite(box.max.y) &&
    Math.abs(box.min.y) > 0.002 &&
    Math.abs(box.min.y) < maxGroundOffset
  ) {
    sceneRoot.position.y -= box.min.y;
    wrapper.updateMatrixWorld(true);
  }

  if (animations && animations.length > 0) {
    wrapper.userData.animations = [...animations];
  }

  return wrapper;
}

function hasSkinnedHierarchy(root: THREE.Object3D): boolean {
  let skinned = false;
  root.traverse((obj) => {
    if (obj instanceof THREE.SkinnedMesh || obj instanceof THREE.Bone) {
      skinned = true;
    }
  });
  return skinned;
}

/**
 * Retrieve preserved {@link THREE.AnimationClip}s attached to a loaded species GLB group.
 */
export function getSpeciesAnimations(
  group: THREE.Object3D,
): THREE.AnimationClip[] {
  const raw: unknown = group.userData?.animations;
  if (!Array.isArray(raw)) {
    return [];
  }
  const clips: THREE.AnimationClip[] = [];
  for (const item of raw) {
    if (item instanceof THREE.AnimationClip) {
      clips.push(item);
    }
  }
  return clips;
}

/**
 * Clone a normalized GLB template safely, using {@link SkeletonUtils.clone} whenever
 * the hierarchy contains a {@link THREE.SkinnedMesh} or {@link THREE.Bone} so each
 * instance owns an independent skeleton & bone transform tree.
 */
export function cloneSpeciesTemplate(template: THREE.Group): THREE.Group {
  const clone = (
    hasSkinnedHierarchy(template)
      ? cloneSkeleton(template)
      : template.clone(true)
  ) as THREE.Group;
  clone.userData.isCachedGlbClone = true;
  const anims = getSpeciesAnimations(template);
  if (anims.length > 0) {
    clone.userData.animations = [...anims];
  }
  clone.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
  return clone;
}

function cloneNormalizedTemplate(template: THREE.Group): THREE.Group {
  return cloneSpeciesTemplate(template);
}

async function loadGlbAsset<K>(
  key: K,
  url: string,
  pendingCache: Map<K, Promise<THREE.Group | null>>,
  resolvedCache: Map<K, THREE.Group>,
  normalize: (
    scene: THREE.Object3D,
    animations: readonly THREE.AnimationClip[],
  ) => THREE.Group,
): Promise<THREE.Group | null> {
  if (typeof window === "undefined" || typeof fetch === "undefined") {
    return null;
  }

  const reqEpoch = cacheEpoch;
  let pending = pendingCache.get(key);
  if (!pending) {
    const loader = getLoader();
    const request = loader
      .loadAsync(url)
      .then((gltf) => {
        if (reqEpoch !== cacheEpoch) {
          disposeTemplateTree(gltf.scene);
          return null;
        }
        const normalized = normalize(gltf.scene, gltf.animations ?? []);
        if (reqEpoch !== cacheEpoch) {
          disposeTemplateTree(normalized);
          return null;
        }
        resolvedCache.set(key, normalized);
        return normalized;
      })
      .catch(() => {
        if (reqEpoch === cacheEpoch && pendingCache.get(key) === request) {
          pendingCache.delete(key);
        }
        return null;
      });
    pending = request;
    pendingCache.set(key, pending);
  }

  const template = await pending;
  if (!template || reqEpoch !== cacheEpoch) {
    return null;
  }
  return cloneNormalizedTemplate(template);
}

/** Return true if a species has a sculpted GLB hero model in client/public/models/. */
export function hasCustomGlbSpecies(species: SpeciesId): boolean {
  return CUSTOM_GLB_PATHS[species] !== undefined;
}

/** Return the static Vite public URL for a species GLB model, or null if procedural. */
export function getSpeciesModelUrl(
  species: SpeciesId,
  baseOverride?: string,
): string | null {
  const rel = CUSTOM_GLB_PATHS[species];
  return rel ? `${resolveBaseUrl(baseOverride)}${rel}` : null;
}

/**
 * Normalize a loaded glTF scene into a grounded (min.y === 0), +Z-facing,
 * shadow-casting THREE.Group tuned for Critter Siege's sunlit outdoor lighting.
 */
export function normalizeGlbModel(
  sceneRoot: THREE.Object3D,
  species: SpeciesId,
  animations?: readonly THREE.AnimationClip[],
): THREE.Group {
  return normalizeGlbAsset(sceneRoot, `glb_${species}`, true, 5, animations);
}

/** Synchronously clone an already-cached GLB hero model for `species`, or return null if not yet loaded. */
export function getCachedSpeciesModel(species: SpeciesId): THREE.Group | null {
  const template = resolvedTemplates.get(species);
  return template ? cloneNormalizedTemplate(template) : null;
}

/**
 * Load and cache a sculpted rigged GLB hero model for the requested species.
 * Returns a skeleton-safe cloned THREE.Group with animations attached via `userData.animations`,
 * or null in headless Node / offline environments.
 */
export async function loadSpeciesModel(
  species: SpeciesId,
): Promise<THREE.Group | null> {
  const url = getSpeciesModelUrl(species);
  if (!url) {
    return null;
  }
  return loadGlbAsset(
    species,
    url,
    templateCache,
    resolvedTemplates,
    (scene, animations) => normalizeGlbModel(scene, species, animations),
  );
}

/** Return the static Vite public URL for a handcrafted Blender landmark prop GLB. */
export function getPropModelUrl(
  kind: PropLandmarkKind,
  baseOverride?: string,
): string {
  return `${resolveBaseUrl(baseOverride)}${PROP_GLB_PATHS[kind]}`;
}

/**
 * Normalize a loaded Blender prop glTF scene into a grounded (`min.y === 0`),
 * shadow-casting THREE.Group tuned for Critter Siege's sunlit island lighting.
 */
export function normalizePropGlbModel(
  sceneRoot: THREE.Object3D,
  kind: PropLandmarkKind,
): THREE.Group {
  return normalizeGlbAsset(sceneRoot, `glb_prop_${kind}`, false, 12);
}

/** Synchronously clone an already-cached GLB landmark prop for `kind`, or return null if not yet loaded. */
export function getCachedPropModel(kind: PropLandmarkKind): THREE.Group | null {
  const template = resolvedPropTemplates.get(kind);
  return template ? cloneNormalizedTemplate(template) : null;
}

/**
 * Load and cache a sculpted `.glb` landmark/structure prop (`watchtower`, `ruin_arch`,
 * `gnarled_pine`, `fortress_watchtower`, `rope_bridge_post`).
 * Returns a ready-to-attach cloned THREE.Group, or `null` in headless Node / offline environments.
 */
export async function loadPropModel(
  kind: PropLandmarkKind,
): Promise<THREE.Group | null> {
  return loadGlbAsset(
    kind,
    getPropModelUrl(kind),
    propTemplateCache,
    resolvedPropTemplates,
    (scene) => normalizePropGlbModel(scene, kind),
  );
}

/** Return the static Vite public URL for the lazy-streamed Stage 4 Ironback Dreadnought boss GLB. */
export function getBossModelUrl(baseOverride?: string): string {
  return `${resolveBaseUrl(baseOverride)}${BOSS_GLB_PATH}`;
}

/**
 * Normalize a loaded Ironback Dreadnought boss glTF scene into a grounded (`min.y === 0`),
 * +Z-facing, shadow-casting THREE.Group preserving articulated nodes (`body`, `head`,
 * `turret_left`, `turret_right`, `rune_seams`, legs) and clips (`Idle`, `Barrage`, `Slam`, `Stagger`).
 */
export function normalizeBossGlbModel(
  sceneRoot: THREE.Object3D,
  animations?: readonly THREE.AnimationClip[],
): THREE.Group {
  const wrapper = new THREE.Group();
  wrapper.name = "glb_ironback_boss";
  const tunedMats = new Set<THREE.Material>();

  sceneRoot.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
      obj.frustumCulled = !(obj instanceof THREE.SkinnedMesh);
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (tunedMats.has(mat)) continue;
        tunedMats.add(mat);
        if (mat instanceof THREE.MeshStandardMaterial) {
          mat.roughness = Math.max(0.32, Math.min(0.92, mat.roughness));
          mat.metalness = Math.min(0.58, Math.max(0.0, mat.metalness));
          if (mat.map) {
            mat.map.colorSpace = THREE.SRGBColorSpace;
          }
          if (mat.emissiveMap) {
            mat.emissiveMap.colorSpace = THREE.SRGBColorSpace;
          }
          mat.envMapIntensity = 1.05;
        }
      }
    }
  });

  wrapper.add(sceneRoot);
  wrapper.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(wrapper);
  if (
    Number.isFinite(box.min.y) &&
    Number.isFinite(box.max.y) &&
    Math.abs(box.min.y) > 0.002 &&
    Math.abs(box.min.y) < 12
  ) {
    sceneRoot.position.y -= box.min.y;
    wrapper.updateMatrixWorld(true);
  }

  if (animations && animations.length > 0) {
    wrapper.userData.animations = [...animations];
  }

  return wrapper;
}

/** Synchronously clone the already-cached Ironback Dreadnought boss GLB, or return null if not yet streamed. */
export function getCachedBossModel(): THREE.Group | null {
  const template = resolvedBossTemplates.get(BOSS_CACHE_KEY);
  return template ? cloneNormalizedTemplate(template) : null;
}

/**
 * Lazily stream and cache `models/ironback_boss.glb` strictly on demand (never during Skirmish cold boot).
 * Returns a cloned THREE.Group with preserved animations in `userData.animations`, or `null` in headless Node.
 */
export async function loadBossModel(): Promise<THREE.Group | null> {
  bossRequested = true;
  return loadGlbAsset(
    BOSS_CACHE_KEY,
    getBossModelUrl(),
    bossTemplateCache,
    resolvedBossTemplates,
    (scene, animations) => normalizeBossGlbModel(scene, animations),
  );
}

/** Return true if `loadBossModel()` has been invoked since startup / last `clearModelCache()`. */
export function isBossModelRequested(): boolean {
  return bossRequested;
}

/** Warm the browser cache for the base landmark props in the background (never eagerly streams the Boss). */
export function preloadAllPropModels(): void {
  if (typeof window === "undefined" || typeof fetch === "undefined") {
    return;
  }
  const propList: readonly PropLandmarkKind[] = [
    "watchtower",
    "ruin_arch",
    "gnarled_pine",
    "fortress_watchtower",
    "rope_bridge_post",
  ];
  for (const kind of propList) {
    void loadPropModel(kind);
  }
}

/** Warm the browser cache for all 6 sculpted rigged GLB hero critters in the background (never eagerly streams the Boss). */
export function preloadAllSpeciesModels(): void {
  if (typeof window === "undefined" || typeof fetch === "undefined") {
    return;
  }
  const speciesList: readonly SpeciesId[] = [
    "mole",
    "norway_rat",
    "badger",
    "glider_squirrel",
    "hedgehog",
    "armadillo",
  ];
  for (const species of speciesList) {
    void loadSpeciesModel(species);
  }
}

/** Clear and GPU-dispose all cached species, landmark prop, and boss GLB templates and reset loader state. */
export function clearModelCache(): void {
  cacheEpoch += 1;
  bossRequested = false;

  for (const template of resolvedTemplates.values()) {
    disposeTemplateTree(template);
  }
  resolvedTemplates.clear();
  templateCache.clear();

  for (const template of resolvedPropTemplates.values()) {
    disposeTemplateTree(template);
  }
  resolvedPropTemplates.clear();
  propTemplateCache.clear();

  for (const template of resolvedBossTemplates.values()) {
    disposeTemplateTree(template);
  }
  resolvedBossTemplates.clear();
  bossTemplateCache.clear();

  if (sharedDracoLoader) {
    try {
      sharedDracoLoader.dispose();
    } catch {
      // Ignore disposal errors in mocked/headless environments
    }
    sharedDracoLoader = null;
  }
  sharedLoader = null;
}
