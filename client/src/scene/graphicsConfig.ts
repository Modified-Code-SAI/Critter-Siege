export type GraphicsQuality = "low" | "medium" | "high" | "ultra";

export interface GraphicsQualityPreset {
  readonly quality: GraphicsQuality;
  readonly postProcessingEnabled: boolean;
  readonly bloomEnabled: boolean;
  readonly bloomStrength: number;
  readonly bloomRadius: number;
  readonly bloomThreshold: number;
  readonly cinematicGradeEnabled: boolean;
  readonly shadowMapSize: number;
  readonly shadowsEnabled: boolean;
  readonly maxPixelRatio: number;
  readonly maxExplosionLights: number;
  readonly debrisMultiplier: number;
  readonly oceanSegments: number;
  readonly volumetricSunEnabled: boolean;
  readonly ambientWildlifeEnabled: boolean;
  readonly dioramaBlurStrength: number;
  readonly ditherEnabled: boolean;
}

export const GRAPHICS_PRESETS: Readonly<
  Record<GraphicsQuality, GraphicsQualityPreset>
> = Object.freeze({
  low: Object.freeze({
    quality: "low",
    postProcessingEnabled: false,
    bloomEnabled: false,
    bloomStrength: 0,
    bloomRadius: 0,
    bloomThreshold: 1.0,
    cinematicGradeEnabled: false,
    shadowMapSize: 512,
    shadowsEnabled: false,
    maxPixelRatio: 1,
    maxExplosionLights: 1,
    debrisMultiplier: 0.5,
    oceanSegments: 40,
    volumetricSunEnabled: false,
    ambientWildlifeEnabled: false,
    dioramaBlurStrength: 0,
    ditherEnabled: false,
  }),
  medium: Object.freeze({
    quality: "medium",
    postProcessingEnabled: true,
    bloomEnabled: true,
    bloomStrength: 0.28,
    bloomRadius: 0.42,
    bloomThreshold: 0.9,
    cinematicGradeEnabled: true,
    shadowMapSize: 1024,
    shadowsEnabled: true,
    maxPixelRatio: 1.5,
    maxExplosionLights: 2,
    debrisMultiplier: 0.8,
    oceanSegments: 68,
    volumetricSunEnabled: true,
    ambientWildlifeEnabled: false,
    dioramaBlurStrength: 0,
    ditherEnabled: true,
  }),
  high: Object.freeze({
    quality: "high",
    postProcessingEnabled: true,
    bloomEnabled: true,
    bloomStrength: 0.35,
    bloomRadius: 0.52,
    bloomThreshold: 0.88,
    cinematicGradeEnabled: true,
    shadowMapSize: 2048,
    shadowsEnabled: true,
    maxPixelRatio: 2,
    maxExplosionLights: 3,
    debrisMultiplier: 1.0,
    oceanSegments: 96,
    volumetricSunEnabled: true,
    ambientWildlifeEnabled: true,
    dioramaBlurStrength: 0,
    ditherEnabled: true,
  }),
  ultra: Object.freeze({
    quality: "ultra",
    postProcessingEnabled: true,
    bloomEnabled: true,
    bloomStrength: 0.42,
    bloomRadius: 0.62,
    bloomThreshold: 0.86,
    cinematicGradeEnabled: true,
    shadowMapSize: 2048,
    shadowsEnabled: true,
    maxPixelRatio: 2,
    maxExplosionLights: 4,
    debrisMultiplier: 1.25,
    oceanSegments: 128,
    volumetricSunEnabled: true,
    ambientWildlifeEnabled: true,
    dioramaBlurStrength: 0.22,
    ditherEnabled: true,
  }),
});

/** Type guard verifying an unknown value is a valid GraphicsQuality tier. */
export function isGraphicsQuality(v: unknown): v is GraphicsQuality {
  return v === "low" || v === "medium" || v === "high" || v === "ultra";
}

/** Return the GraphicsQualityPreset matching `quality` (defaults safely to `"high"`). */
export function getGraphicsPreset(
  quality: GraphicsQuality,
): GraphicsQualityPreset {
  return GRAPHICS_PRESETS[quality] ?? GRAPHICS_PRESETS.high;
}

/** Resolve the initial quality preset based on whether software WebGL was detected. */
export function resolveDefaultGraphicsQuality(
  isSoftwareGl: boolean,
): GraphicsQuality {
  return isSoftwareGl ? "low" : "high";
}
