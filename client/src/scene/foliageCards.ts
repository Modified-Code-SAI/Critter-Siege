import * as THREE from "three";
import {
  clamp01,
  createSeededRng,
  type SdfWorld,
  type ThemeId,
  type Vec3,
} from "@critter/shared";
import type { GraphicsQuality, GraphicsQualityPreset } from "./graphicsConfig.js";
import { isFiniteVec3 } from "./vfxShared.js";

/** Supported painterly alpha-cutout foliage sprite card species (1 draw call per species). */
export type FoliageCardSpecies =
  | "grass_tuft"
  | "fern_cluster"
  | "wildflower_tuft"
  | "pine_shrub";

/** Crossed card geometric layout: 2-plane cross or 3-plane 60-degree star. */
export type CrossedCardLayout = "cross2" | "star3";

export const FOLIAGE_CARD_SPECIES: readonly FoliageCardSpecies[] = [
  "grass_tuft",
  "fern_cluster",
  "wildflower_tuft",
  "pine_shrub",
] as const;

interface FoliageSpeciesSpec {
  readonly id: FoliageCardSpecies;
  readonly spritePath: string;
  readonly layout: CrossedCardLayout;
  readonly width: number;
  readonly height: number;
  readonly weight: number;
  readonly swayAmp: number;
  readonly swayFreq: number;
  readonly minScale: number;
  readonly maxScale: number;
  readonly fallbackRgb: readonly [number, number, number];
}

const FOLIAGE_SPECIES_SPECS: Readonly<
  Record<FoliageCardSpecies, FoliageSpeciesSpec>
> = {
  grass_tuft: {
    id: "grass_tuft",
    spritePath: "sprites/grass_tuft.webp",
    layout: "star3",
    width: 1.08,
    height: 0.72,
    weight: 0.44,
    swayAmp: 0.11,
    swayFreq: 2.6,
    minScale: 0.78,
    maxScale: 1.32,
    fallbackRgb: [110, 178, 86],
  },
  fern_cluster: {
    id: "fern_cluster",
    spritePath: "sprites/fern_cluster.webp",
    layout: "cross2",
    width: 1.24,
    height: 0.88,
    weight: 0.22,
    swayAmp: 0.09,
    swayFreq: 2.15,
    minScale: 0.82,
    maxScale: 1.28,
    fallbackRgb: [78, 152, 92],
  },
  wildflower_tuft: {
    id: "wildflower_tuft",
    spritePath: "sprites/wildflower_tuft.webp",
    layout: "cross2",
    width: 1.05,
    height: 0.78,
    weight: 0.18,
    swayAmp: 0.1,
    swayFreq: 2.45,
    minScale: 0.76,
    maxScale: 1.22,
    fallbackRgb: [224, 198, 92],
  },
  pine_shrub: {
    id: "pine_shrub",
    spritePath: "sprites/pine_shrub.webp",
    layout: "star3",
    width: 1.12,
    height: 0.88,
    weight: 0.16,
    swayAmp: 0.065,
    swayFreq: 1.8,
    minScale: 0.85,
    maxScale: 1.3,
    fallbackRgb: [64, 128, 84],
  },
};

const BIOME_CARD_TINTS: Readonly<
  Record<ThemeId, Readonly<Record<FoliageCardSpecies, number>>>
> = {
  emerald_spire: {
    grass_tuft: 0xf4f9dc,
    fern_cluster: 0xe6f2d8,
    wildflower_tuft: 0xfff8dc,
    pine_shrub: 0xdff0d8,
  },
  canyon_arch: {
    grass_tuft: 0xf6e2a4,
    fern_cluster: 0xdcc886,
    wildflower_tuft: 0xffefc4,
    pine_shrub: 0xd2c47e,
  },
  twin_pillars: {
    grass_tuft: 0xd8ffe8,
    fern_cluster: 0xcff7ea,
    wildflower_tuft: 0xf4fffd,
    pine_shrub: 0xc8eee0,
  },
  mountain_spine: {
    grass_tuft: 0xc8d8d4,
    fern_cluster: 0xbfd0cc,
    wildflower_tuft: 0xe8eff4,
    pine_shrub: 0xb8ccd0,
  },
};

const ZERO_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);

function resolveBaseUrl(baseOverride?: string): string {
  const raw = baseOverride ?? import.meta.env?.BASE_URL ?? "/";
  const trimmed = raw.trim();
  if (!trimmed) {
    return "/";
  }
  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

/** Resolve the static Vite public URL for a painterly foliage sprite card WebP. */
export function getFoliageSpriteUrl(
  species: FoliageCardSpecies,
  baseOverride?: string,
): string {
  return `${resolveBaseUrl(baseOverride)}${FOLIAGE_SPECIES_SPECS[species].spritePath}`;
}

export interface FoliageBudgetOptions {
  readonly isSoftwareGl?: boolean;
  readonly isHeadless?: boolean;
}

/**
 * Resolve total instanced foliage card count from a GraphicsQuality tier or preset:
 * `0` on software/headless, `96` low (mood survival), `180` medium, `380` high, `560` ultra.
 */
export function resolveFoliageCardBudget(
  qualityOrPreset: GraphicsQuality | GraphicsQualityPreset,
  options?: FoliageBudgetOptions,
): number {
  if (options?.isSoftwareGl === true || options?.isHeadless === true) {
    return 0;
  }
  const quality: GraphicsQuality =
    typeof qualityOrPreset === "string"
      ? qualityOrPreset
      : qualityOrPreset.quality;
  switch (quality) {
    case "low":
      return 96;
    case "medium":
      return 180;
    case "high":
      return 380;
    case "ultra":
      return 560;
    default:
      return 380;
  }
}

/**
 * Build a crossed alpha-cutout card BufferGeometry (`cross2` = 2 planes, `star3` = 3 planes)
 * anchored cleanly at `y = 0` with upward-bent canopy normals (eliminating dark X-seam shading)
 * and a grounded vertical vertex-color AO gradient.
 */
export function createCrossedCardGeometry(
  layout: CrossedCardLayout,
  width: number,
  height: number,
): THREE.BufferGeometry {
  const planeCount = layout === "star3" ? 3 : 2;
  const hw = width * 0.5;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const baseAo: readonly [number, number, number] = [0.76, 0.8, 0.74];
  const topAo: readonly [number, number, number] = [1.06, 1.05, 0.96];

  for (let p = 0; p < planeCount; p++) {
    const angle = (p / planeCount) * Math.PI;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const baseIdx = positions.length / 3;

    // Slight gentle outward flare at top corners + upward-bent canopy normals so X-intersections never darken
    const corners: ReadonlyArray<{
      x: number;
      y: number;
      z: number;
      u: number;
      v: number;
      nx: number;
      ny: number;
      nz: number;
      ao: readonly [number, number, number];
    }> = [
      {
        x: -hw * ca,
        y: 0,
        z: -hw * sa,
        u: 0,
        v: 0,
        nx: -ca * 0.24,
        ny: 0.96,
        nz: -sa * 0.24,
        ao: baseAo,
      },
      {
        x: hw * ca,
        y: 0,
        z: hw * sa,
        u: 1,
        v: 0,
        nx: ca * 0.24,
        ny: 0.96,
        nz: sa * 0.24,
        ao: baseAo,
      },
      {
        x: hw * ca * 1.06,
        y: height,
        z: hw * sa * 1.06,
        u: 1,
        v: 1,
        nx: ca * 0.14,
        ny: 0.99,
        nz: sa * 0.14,
        ao: topAo,
      },
      {
        x: -hw * ca * 1.06,
        y: height,
        z: -hw * sa * 1.06,
        u: 0,
        v: 1,
        nx: -ca * 0.14,
        ny: 0.99,
        nz: -sa * 0.14,
        ao: topAo,
      },
    ];

    for (const c of corners) {
      const nLen = Math.hypot(c.nx, c.ny, c.nz) || 1;
      positions.push(c.x, c.y, c.z);
      normals.push(c.nx / nLen, c.ny / nLen, c.nz / nLen);
      uvs.push(c.u, c.v);
      colors.push(c.ao[0], c.ao[1], c.ao[2]);
    }

    indices.push(
      baseIdx,
      baseIdx + 1,
      baseIdx + 2,
      baseIdx,
      baseIdx + 2,
      baseIdx + 3,
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

function createFallbackSpriteTexture(
  rgb: readonly [number, number, number],
): THREE.DataTexture {
  const size = 16;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const v = y / (size - 1);
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1);
      const dx = (u - 0.5) * 2.0;
      const arch = Math.sqrt(Math.max(0, 1.0 - dx * dx));
      const bladeMask = v <= arch * 0.92 ? 1 : 0;
      const shade = 0.72 + v * 0.34;
      const idx = (y * size + x) * 4;
      data[idx] = Math.min(255, Math.round(rgb[0] * shade));
      data[idx + 1] = Math.min(255, Math.round(rgb[1] * shade));
      data[idx + 2] = Math.min(255, Math.round(rgb[2] * shade));
      data[idx + 3] = bladeMask * 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

interface FoliageCardAnchor {
  readonly species: FoliageCardSpecies;
  readonly pos: Vec3;
  readonly mesh: THREE.InstancedMesh;
  readonly index: number;
  active: boolean;
}

interface FoliageLayerRuntime {
  readonly species: FoliageCardSpecies;
  readonly mesh: THREE.InstancedMesh;
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.MeshStandardMaterial;
  readonly texture: THREE.Texture;
}

export interface FoliageCardFieldOptions {
  readonly quality?: GraphicsQuality | GraphicsQualityPreset;
  readonly isSoftwareGl?: boolean;
  readonly isHeadless?: boolean;
  readonly waterLevel?: number;
  readonly avoidPoints?: readonly Vec3[];
  readonly baseUrl?: string;
}

export interface FoliageCardCounts {
  readonly total: number;
  readonly active: number;
  readonly drawCalls: number;
  readonly bySpecies: Readonly<Record<FoliageCardSpecies, number>>;
}

/**
 * 1-draw-call-per-species wind-swayed alpha-cutout foliage sprite card field.
 * Scatters crossed `star3`/`cross2` cards across sunlit island meadows with upward-bent
 * normals, vertex-shader wind sway proportional to `uv.y * uv.y`, warm backlit sun SSS,
 * and instant crater-blast clearing (`clearInCrater`).
 */
export class FoliageCardField {
  public readonly group: THREE.Group;

  private quality: GraphicsQuality;
  private readonly isSoftwareGl: boolean;
  private readonly isHeadless: boolean;
  private readonly baseUrl: string | undefined;
  private readonly windTimeUniform: { value: number } = { value: 0 };
  private readonly windVecUniform: { value: THREE.Vector2 } = {
    value: new THREE.Vector2(1.0, 0.35),
  };
  private readonly sunDirUniform: { value: THREE.Vector3 } = {
    value: new THREE.Vector3(1.25, 1.65, 0.95).normalize(),
  };

  private readonly layers: FoliageLayerRuntime[] = [];
  private readonly anchors: FoliageCardAnchor[] = [];
  private readonly dirtyMeshes = new Set<THREE.InstancedMesh>();
  private readonly countsBySpecies: Record<FoliageCardSpecies, number> = {
    grass_tuft: 0,
    fern_cluster: 0,
    wildflower_tuft: 0,
    pine_shrub: 0,
  };
  private totalPlaced = 0;
  private activeCount = 0;
  private disposed = false;

  public constructor(world: SdfWorld, options?: FoliageCardFieldOptions) {
    this.group = new THREE.Group();
    this.group.name = "foliage_sprite_cards";

    const rawQ = options?.quality;
    this.quality =
      rawQ === undefined
        ? "high"
        : typeof rawQ === "string"
          ? rawQ
          : rawQ.quality;
    this.isSoftwareGl = options?.isSoftwareGl === true;
    this.isHeadless = options?.isHeadless === true;
    this.baseUrl = options?.baseUrl;

    this.rebuild(world, options?.waterLevel ?? 1.5, options?.avoidPoints ?? []);
  }

  /** Update normalized sun direction driving warm backlit foliage subsurface translucency. */
  public setSunDirection(dir: THREE.Vector3): void {
    if (
      !Number.isFinite(dir.x) ||
      !Number.isFinite(dir.y) ||
      !Number.isFinite(dir.z) ||
      dir.lengthSq() < 1e-6
    ) {
      return;
    }
    this.sunDirUniform.value.copy(dir).normalize();
  }

  /** Advance GPU vertex-shader wind sway phase and live match wind direction/speed. */
  public updateWind(wind: Vec3, elapsedSec: number): void {
    if (Number.isFinite(elapsedSec)) {
      this.windTimeUniform.value = elapsedSec;
    }
    if (isFiniteVec3(wind)) {
      this.windVecUniform.value.set(wind.x, wind.z);
    }
  }

  /** Switch density tier and rebuild foliage sprite cards cleanly for `world`. */
  public setQuality(
    qualityOrPreset: GraphicsQuality | GraphicsQualityPreset,
    world: SdfWorld,
    waterLevel = 1.5,
    avoidPoints: readonly Vec3[] = [],
  ): void {
    const nextQuality =
      typeof qualityOrPreset === "string"
        ? qualityOrPreset
        : qualityOrPreset.quality;
    if (nextQuality === this.quality && this.layers.length > 0) {
      return;
    }
    this.quality = nextQuality;
    this.rebuild(world, waterLevel, avoidPoints);
  }

  /** Return the currently configured graphics quality tier. */
  public getQuality(): GraphicsQuality {
    return this.quality;
  }

  /** Scatter up to 4 single-draw-call `InstancedMesh` foliage card layers across `world`. */
  public rebuild(
    world: SdfWorld,
    waterLevel = 1.5,
    avoidPoints: readonly Vec3[] = [],
  ): void {
    this.clearLayers();
    if (this.disposed) {
      return;
    }

    const totalBudget = resolveFoliageCardBudget(this.quality, {
      isSoftwareGl: this.isSoftwareGl,
      isHeadless: this.isHeadless,
    });
    if (totalBudget <= 0) {
      return;
    }

    const rng = createSeededRng((world.seed ^ 0x71c93e) >>> 0);
    const isGrand = world.mapScale === "grand";
    const margin = isGrand ? 5.0 : 3.5;
    const gridStep = isGrand ? 1.85 : 1.05;
    const jitter = gridStep * 0.72;

    const isClearOfAvoid = (p: Vec3, minDist: number): boolean => {
      const minSq = minDist * minDist;
      for (const av of avoidPoints) {
        const dx = p.x - av.x;
        const dy = p.y - av.y;
        const dz = p.z - av.z;
        if (dx * dx + dy * dy + dz * dz < minSq) {
          return false;
        }
      }
      return true;
    };

    interface CandidateSpot {
      pos: Vec3;
      order: number;
      rotY: number;
      tiltX: number;
      tiltZ: number;
      scaleRand: number;
      tintRand: number;
    }

    const spots: CandidateSpot[] = [];
    for (let x = margin; x <= world.worldWidth - margin; x += gridStep) {
      for (let z = margin; z <= world.worldDepth - margin; z += gridStep) {
        const jx = x + (rng() - 0.5) * jitter;
        const jz = z + (rng() - 0.5) * jitter;
        const sy = world.getSurfaceY(jx, jz);
        if (sy === null || sy <= Math.max(waterLevel + 1.0, 2.9)) {
          continue;
        }
        const n = world.sampleNormal(jx, sy, jz);
        if (!Number.isFinite(n.y) || n.y < 0.78) {
          continue;
        }
        // S2-03: 4-point perimeter check so foliage shrubs never protrude sideways off sheer cliffs
        let cardFootOk = true;
        for (const [fx, fz] of [[0.75, 0], [-0.75, 0], [0, 0.75], [0, -0.75]] as const) {
          const fsy = world.getSurfaceY(jx + fx, jz + fz);
          if (fsy === null || Math.abs(fsy - sy) > 0.52) {
            cardFootOk = false;
            break;
          }
        }
        if (!cardFootOk) {
          continue;
        }
        if (
          world.sample(jx, sy + 0.65, jz) <= 0.04 ||
          !world.isSolid(jx, sy - 0.45, jz)
        ) {
          continue;
        }
        const pos: Vec3 = { x: jx, y: sy, z: jz };
        if (!isClearOfAvoid(pos, 2.2)) {
          continue;
        }
        spots.push({
          pos,
          order: rng(),
          rotY: rng() * Math.PI * 2,
          tiltX: (rng() - 0.5) * 0.14,
          tiltZ: (rng() - 0.5) * 0.14,
          scaleRand: rng(),
          tintRand: rng(),
        });
      }
    }

    if (spots.length === 0) {
      return;
    }

    spots.sort((a, b) => b.order - a.order);
    const chosenSpots = spots.slice(0, totalBudget);

    // Partition chosen spots deterministically across the 4 foliage species
    const buckets: Record<FoliageCardSpecies, CandidateSpot[]> = {
      grass_tuft: [],
      fern_cluster: [],
      wildflower_tuft: [],
      pine_shrub: [],
    };
    const wGrass = FOLIAGE_SPECIES_SPECS.grass_tuft.weight;
    const wFern = wGrass + FOLIAGE_SPECIES_SPECS.fern_cluster.weight;
    const wFlower = wFern + FOLIAGE_SPECIES_SPECS.wildflower_tuft.weight;

    for (let i = 0; i < chosenSpots.length; i++) {
      const sp = chosenSpots[i];
      if (!sp) continue;
      const pick = rng();
      if (pick < wGrass) {
        buckets.grass_tuft.push(sp);
      } else if (pick < wFern) {
        buckets.fern_cluster.push(sp);
      } else if (pick < wFlower) {
        buckets.wildflower_tuft.push(sp);
      } else {
        buckets.pine_shrub.push(sp);
      }
    }

    const biomeTints =
      BIOME_CARD_TINTS[world.theme] ?? BIOME_CARD_TINTS.emerald_spire;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const baseTint = new THREE.Color();

    for (const speciesId of FOLIAGE_CARD_SPECIES) {
      const list = buckets[speciesId];
      if (list.length === 0) {
        continue;
      }
      const spec = FOLIAGE_SPECIES_SPECS[speciesId];
      const geometry = createCrossedCardGeometry(
        spec.layout,
        spec.width,
        spec.height,
      );
      const texture = this.loadSpriteTexture(speciesId);
      const material = this.createFoliageCardMaterial(texture, spec);

      const inst = new THREE.InstancedMesh(geometry, material, list.length);
      inst.name = `foliage_cards_${speciesId}`;
      inst.castShadow = false;
      inst.receiveShadow = true;
      inst.frustumCulled = false;

      baseTint.setHex(biomeTints[speciesId]);

      for (let i = 0; i < list.length; i++) {
        const sp = list[i];
        if (!sp) continue;
        const s =
          spec.minScale + sp.scaleRand * (spec.maxScale - spec.minScale);
        dummy.position.set(sp.pos.x, sp.pos.y - 0.03, sp.pos.z);
        dummy.rotation.set(sp.tiltX, sp.rotY, sp.tiltZ);
        dummy.scale.set(s, s * (0.9 + sp.tintRand * 0.22), s);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);

        const lumVar = 0.88 + sp.tintRand * 0.2;
        color.setRGB(
          clamp01(baseTint.r * lumVar),
          clamp01(baseTint.g * lumVar),
          clamp01(baseTint.b * lumVar),
        );
        inst.setColorAt(i, color);

        this.anchors.push({
          species: speciesId,
          pos: sp.pos,
          mesh: inst,
          index: i,
          active: true,
        });
      }

      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) {
        inst.instanceColor.needsUpdate = true;
      }

      this.layers.push({
        species: speciesId,
        mesh: inst,
        geometry,
        material,
        texture,
      });
      this.group.add(inst);
      this.countsBySpecies[speciesId] = list.length;
      this.totalPlaced += list.length;
      this.activeCount += list.length;
    }
  }

  /**
   * Immediately clear all foliage sprite cards inside or along the scorched rim of a blast crater
   * (`distance <= radius + 0.55`) by zeroing their instance matrices. Returns count cleared.
   */
  public clearInCrater(center: Vec3, radius: number): number {
    if (!isFiniteVec3(center) || !Number.isFinite(radius) || radius <= 0) {
      return 0;
    }
    const clearR = radius + 0.55;
    const clearRSq = clearR * clearR;
    this.dirtyMeshes.clear();
    let cleared = 0;

    for (const anchor of this.anchors) {
      if (!anchor.active) {
        continue;
      }
      const dx = anchor.pos.x - center.x;
      const dy = anchor.pos.y - center.y;
      const dz = anchor.pos.z - center.z;
      if (dx * dx + dy * dy + dz * dz <= clearRSq) {
        anchor.active = false;
        anchor.mesh.setMatrixAt(anchor.index, ZERO_MATRIX);
        this.dirtyMeshes.add(anchor.mesh);
        this.countsBySpecies[anchor.species] = Math.max(
          0,
          this.countsBySpecies[anchor.species] - 1,
        );
        this.activeCount = Math.max(0, this.activeCount - 1);
        cleared += 1;
      }
    }

    for (const mesh of this.dirtyMeshes) {
      mesh.instanceMatrix.needsUpdate = true;
    }
    return cleared;
  }

  /** Hide any foliage card whose supporting SDF ground was carved away or flooded. */
  public pruneUndermined(world: SdfWorld, waterLevel: number): number {
    this.dirtyMeshes.clear();
    let pruned = 0;

    for (const anchor of this.anchors) {
      if (!anchor.active) {
        continue;
      }
      const submerged = anchor.pos.y <= waterLevel + 0.05;
      const supportLost =
        world.sample(anchor.pos.x, anchor.pos.y - 0.35, anchor.pos.z) > 0.05;
      if (submerged || supportLost) {
        anchor.active = false;
        anchor.mesh.setMatrixAt(anchor.index, ZERO_MATRIX);
        this.dirtyMeshes.add(anchor.mesh);
        this.countsBySpecies[anchor.species] = Math.max(
          0,
          this.countsBySpecies[anchor.species] - 1,
        );
        this.activeCount = Math.max(0, this.activeCount - 1);
        pruned += 1;
      }
    }

    for (const mesh of this.dirtyMeshes) {
      mesh.instanceMatrix.needsUpdate = true;
    }
    return pruned;
  }

  /** Return live foliage card counts and active draw call count (1 per populated species, max 4). */
  public getCardCounts(): FoliageCardCounts {
    return {
      total: this.totalPlaced,
      active: this.activeCount,
      drawCalls: this.layers.length,
      bySpecies: { ...this.countsBySpecies },
    };
  }

  /** Return world positions of all currently active foliage sprite cards (for tests/diagnostics). */
  public getActiveCardPositions(): Vec3[] {
    const out: Vec3[] = [];
    for (const a of this.anchors) {
      if (a.active) {
        out.push({ ...a.pos });
      }
    }
    return out;
  }

  /** Dispose all instanced foliage layers, geometries, materials, and textures cleanly. */
  public dispose(): void {
    this.disposed = true;
    this.clearLayers();
  }

  private clearLayers(): void {
    for (const layer of this.layers) {
      this.group.remove(layer.mesh);
      layer.mesh.dispose();
      layer.geometry.dispose();
      layer.material.dispose();
      layer.texture.dispose();
    }
    this.layers.length = 0;
    this.anchors.length = 0;
    this.dirtyMeshes.clear();
    this.countsBySpecies.grass_tuft = 0;
    this.countsBySpecies.fern_cluster = 0;
    this.countsBySpecies.wildflower_tuft = 0;
    this.countsBySpecies.pine_shrub = 0;
    this.totalPlaced = 0;
    this.activeCount = 0;
  }

  private loadSpriteTexture(species: FoliageCardSpecies): THREE.Texture {
    const spec = FOLIAGE_SPECIES_SPECS[species];
    if (typeof window === "undefined" || typeof Image === "undefined") {
      return createFallbackSpriteTexture(spec.fallbackRgb);
    }
    try {
      const loader = new THREE.TextureLoader();
      const tex = loader.load(getFoliageSpriteUrl(species, this.baseUrl));
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.anisotropy = 4;
      return tex;
    } catch {
      return createFallbackSpriteTexture(spec.fallbackRgb);
    }
  }

  private createFoliageCardMaterial(
    texture: THREE.Texture,
    spec: FoliageSpeciesSpec,
  ): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({
      map: texture,
      color: 0xffffff,
      vertexColors: true,
      alphaTest: 0.42,
      alphaToCoverage: true,
      transparent: false,
      side: THREE.DoubleSide,
      roughness: 0.86,
      metalness: 0.0,
      envMapIntensity: 0.72,
    });

    const swayParams = {
      value: new THREE.Vector2(spec.swayAmp, spec.swayFreq),
    };
    mat.customProgramCacheKey = (): string => "critter_foliage_cards_v1";
    mat.onBeforeCompile = (shader): void => {
      shader.uniforms.uWindTime = this.windTimeUniform;
      shader.uniforms.uWindVec = this.windVecUniform;
      shader.uniforms.uCardSway = swayParams;
      shader.uniforms.uFoliageSunDir = this.sunDirUniform;

      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
uniform float uWindTime;
uniform vec2 uWindVec;
uniform vec2 uCardSway;
varying float vCardHeightT;
varying float vCardGustLight;`,
        )
        .replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
#ifdef USE_INSTANCING
  vec3 cardAnchor = instanceMatrix[3].xyz;
#else
  vec3 cardAnchor = modelMatrix[3].xyz;
#endif
float cardWindSpeed = length( uWindVec );
vec2 cardWindDir = cardWindSpeed > 0.001 ? ( uWindVec / max( cardWindSpeed, 1e-4 ) ) : vec2( 0.86, 0.51 );
float cardWindMag = clamp( 0.48 + cardWindSpeed * 0.16, 0.35, 1.75 );
float cardPhase = uWindTime * uCardSway.y + cardAnchor.x * 0.33 + cardAnchor.z * 0.29;
float travelingWave = smoothstep( 0.18, 0.88, sin( dot( cardAnchor.xz, cardWindDir ) * 0.22 - uWindTime * 1.85 ) * 0.5 + 0.5 );
float cardGust = sin( cardPhase ) + 0.38 * sin( cardPhase * 2.17 + cardAnchor.x * 0.14 ) + travelingWave * 0.58;
float swayFactor = uv.y * uv.y;
vCardHeightT = uv.y;
vCardGustLight = travelingWave;
vec2 cardSwayXZ = ( cardWindDir * ( 0.30 + cardGust * 0.70 ) + vec2( -cardWindDir.y, cardWindDir.x ) * cos( cardPhase * 0.9 ) * 0.22 ) * ( uCardSway.x * cardWindMag * swayFactor );
#ifdef USE_INSTANCING
  float cardRLen = length( instanceMatrix[0].xyz );
  float cardFLen = length( instanceMatrix[2].xyz );
  if ( cardRLen > 0.0001 && cardFLen > 0.0001 ) {
    vec3 cardWorldSway = vec3( cardSwayXZ.x, 0.0, cardSwayXZ.y );
    transformed.x += dot( cardWorldSway, instanceMatrix[0].xyz / max( cardRLen, 1e-4 ) );
    transformed.z += dot( cardWorldSway, instanceMatrix[2].xyz / max( cardFLen, 1e-4 ) );
  }
#else
  transformed.x += cardSwayXZ.x;
  transformed.z += cardSwayXZ.y;
#endif`,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
uniform vec3 uFoliageSunDir;
varying float vCardHeightT;
varying float vCardGustLight;`,
        )
        .replace(
          "#include <opaque_fragment>",
          `vec3 cardViewN = normalize( vViewPosition );
vec3 cardSunView = normalize( ( viewMatrix * vec4( uFoliageSunDir, 0.0 ) ).xyz );
float cardBack = pow( max( 1e-4, clamp( dot( cardViewN, -cardSunView ), 0.0, 1.0 ) ), 2.4 );
float cardRim = pow( max( 1e-4, 1.0 - abs( dot( normalize( normal ), cardViewN ) ) ), 2.0 );
float cardSss = ( cardBack * 0.46 + cardRim * 0.16 ) * ( 0.25 + 0.75 * vCardHeightT );
outgoingLight += diffuseColor.rgb * vec3( 1.18, 1.20, 0.74 ) * ( cardSss + vCardGustLight * vCardHeightT * 0.16 );
#include <opaque_fragment>`,
        );
    };

    return mat;
  }
}
