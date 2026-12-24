import * as THREE from "three";
import { clamp01, type LightingMoodId } from "@critter/shared";

/** Art-directed lighting & atmospheric override profile for Campaign Missions & Showcase Moods. */
export interface LightingMoodProfile {
  readonly id: LightingMoodId;
  readonly label: string;
  readonly zenithHex: number;
  readonly midSkyHex: number;
  readonly horizonHex: number;
  readonly oceanBounceHex: number;
  readonly sunColorHex: number;
  readonly sunIntensityMult: number;
  readonly sunElevationMult: number;
  readonly sunAzimuthShiftRad: number;
  readonly hemiSkyHex: number;
  readonly hemiGroundHex: number;
  readonly hemiIntensityMult: number;
  readonly fillColorHex: number;
  readonly fillIntensityMult: number;
  readonly fogDensityMult: number;
  readonly blendWeight: number;
  readonly duskFactor: number;
  readonly stormCover: number;
  readonly auroraFactor: number;
  readonly lanternGlowIntensity: number;
  readonly cloudShadowStrength: number;
  readonly gradeWarmth: number;
  readonly gradeSaturation: number;
  readonly gradeCavityContrast: number;
  readonly gradeShadowHex: number;
  readonly gradeHighlightHex: number;
}

/** 6 calibrated Kelvin/cinematic lighting moods with 100% Low-tier mood survival. */
export const LIGHTING_MOOD_PROFILES: Readonly<
  Record<LightingMoodId, LightingMoodProfile>
> = {
  sunlit_morning: {
    id: "sunlit_morning",
    label: "Sunlit Morning",
    zenithHex: 0x0d58c8,
    midSkyHex: 0x42b6f8,
    horizonHex: 0xffe4b5,
    oceanBounceHex: 0x128db8,
    sunColorHex: 0xffdfa8,
    sunIntensityMult: 1.08,
    sunElevationMult: 0.96,
    sunAzimuthShiftRad: 0.0,
    hemiSkyHex: 0x8cd8ff,
    hemiGroundHex: 0x3b5954,
    hemiIntensityMult: 0.88,
    fillColorHex: 0x4ca4e8,
    fillIntensityMult: 0.86,
    fogDensityMult: 0.92,
    blendWeight: 0.42,
    duskFactor: 0.06,
    stormCover: 0.0,
    auroraFactor: 0.0,
    lanternGlowIntensity: 0.45,
    cloudShadowStrength: 0.24,
    gradeWarmth: 0.032,
    gradeSaturation: 1.11,
    gradeCavityContrast: 0.11,
    gradeShadowHex: 0xe6f2ff,
    gradeHighlightHex: 0xfff8e6,
  },
  golden_hour: {
    id: "golden_hour",
    label: "Golden Hour",
    zenithHex: 0x1a3f96,
    midSkyHex: 0x7b78c6,
    horizonHex: 0xffa45b,
    oceanBounceHex: 0x185c84,
    sunColorHex: 0xffb86c,
    sunIntensityMult: 1.24,
    sunElevationMult: 0.54,
    sunAzimuthShiftRad: 0.45,
    hemiSkyHex: 0xffc690,
    hemiGroundHex: 0x5c3c2e,
    hemiIntensityMult: 0.78,
    fillColorHex: 0x6b8ad6,
    fillIntensityMult: 0.82,
    fogDensityMult: 1.08,
    blendWeight: 0.72,
    duskFactor: 0.58,
    stormCover: 0.0,
    auroraFactor: 0.0,
    lanternGlowIntensity: 1.15,
    cloudShadowStrength: 0.30,
    gradeWarmth: 0.068,
    gradeSaturation: 1.15,
    gradeCavityContrast: 0.14,
    gradeShadowHex: 0xd9d8f5,
    gradeHighlightHex: 0xffe4bc,
  },
  dawn_mist: {
    id: "dawn_mist",
    label: "Dawn Mist",
    zenithHex: 0x26549e,
    midSkyHex: 0x8dbce6,
    horizonHex: 0xffd2b8,
    oceanBounceHex: 0x24829c,
    sunColorHex: 0xffd4a8,
    sunIntensityMult: 1.04,
    sunElevationMult: 0.62,
    sunAzimuthShiftRad: -0.55,
    hemiSkyHex: 0xc2dfff,
    hemiGroundHex: 0x4b635e,
    hemiIntensityMult: 0.92,
    fillColorHex: 0x7db2e8,
    fillIntensityMult: 0.9,
    fogDensityMult: 1.32,
    blendWeight: 0.62,
    duskFactor: 0.34,
    stormCover: 0.08,
    auroraFactor: 0.0,
    lanternGlowIntensity: 0.85,
    cloudShadowStrength: 0.22,
    gradeWarmth: 0.044,
    gradeSaturation: 1.06,
    gradeCavityContrast: 0.10,
    gradeShadowHex: 0xe3e9fa,
    gradeHighlightHex: 0xffeedb,
  },
  stormfront: {
    id: "stormfront",
    label: "Stormfront",
    zenithHex: 0x14223b,
    midSkyHex: 0x364d6d,
    horizonHex: 0x7c92a8,
    oceanBounceHex: 0x0d3654,
    sunColorHex: 0xc8daf0,
    sunIntensityMult: 0.72,
    sunElevationMult: 0.72,
    sunAzimuthShiftRad: 0.28,
    hemiSkyHex: 0x7590b0,
    hemiGroundHex: 0x2f3b44,
    hemiIntensityMult: 0.78,
    fillColorHex: 0x5c7ca6,
    fillIntensityMult: 0.85,
    fogDensityMult: 1.48,
    blendWeight: 0.82,
    duskFactor: 0.42,
    stormCover: 0.78,
    auroraFactor: 0.0,
    lanternGlowIntensity: 1.55,
    cloudShadowStrength: 0.38,
    gradeWarmth: -0.025,
    gradeSaturation: 0.94,
    gradeCavityContrast: 0.16,
    gradeShadowHex: 0xc5d7ee,
    gradeHighlightHex: 0xe8eff8,
  },
  twilight_dusk: {
    id: "twilight_dusk",
    label: "Starlit Twilight",
    zenithHex: 0x0c1438,
    midSkyHex: 0x35316b,
    horizonHex: 0xe37868,
    oceanBounceHex: 0x10274c,
    sunColorHex: 0xff9466,
    sunIntensityMult: 0.88,
    sunElevationMult: 0.38,
    sunAzimuthShiftRad: 0.82,
    hemiSkyHex: 0x7c86c8,
    hemiGroundHex: 0x2d2a42,
    hemiIntensityMult: 0.72,
    fillColorHex: 0x5c78c8,
    fillIntensityMult: 0.78,
    fogDensityMult: 1.18,
    blendWeight: 0.88,
    duskFactor: 0.92,
    stormCover: 0.12,
    auroraFactor: 0.0,
    lanternGlowIntensity: 1.85,
    cloudShadowStrength: 0.16,
    gradeWarmth: 0.036,
    gradeSaturation: 1.12,
    gradeCavityContrast: 0.16,
    gradeShadowHex: 0xc8ccf2,
    gradeHighlightHex: 0xffd7ba,
  },
  aurora_summit: {
    id: "aurora_summit",
    label: "Aurora Summit",
    zenithHex: 0x08132c,
    midSkyHex: 0x16395e,
    horizonHex: 0x4c969c,
    oceanBounceHex: 0x0b2546,
    sunColorHex: 0x9de6f5,
    sunIntensityMult: 0.84,
    sunElevationMult: 0.48,
    sunAzimuthShiftRad: -0.68,
    hemiSkyHex: 0x62c4d4,
    hemiGroundHex: 0x223244,
    hemiIntensityMult: 0.78,
    fillColorHex: 0x64b5f6,
    fillIntensityMult: 0.88,
    fogDensityMult: 1.12,
    blendWeight: 0.9,
    duskFactor: 0.98,
    stormCover: 0.16,
    auroraFactor: 1.0,
    lanternGlowIntensity: 1.95,
    cloudShadowStrength: 0.14,
    gradeWarmth: -0.018,
    gradeSaturation: 1.16,
    gradeCavityContrast: 0.16,
    gradeShadowHex: 0xc2e2f8,
    gradeHighlightHex: 0xe6fff8,
  },
};

export function getLightingMoodProfile(
  mood: LightingMoodId,
): LightingMoodProfile {
  return LIGHTING_MOOD_PROFILES[mood] ?? LIGHTING_MOOD_PROFILES.sunlit_morning;
}

/**
 * Clean-room multiplicative Gaussian radial light-pool falloff (`v02-02`):
 * - f(0) = 1.0
 * - f(r >= 1.0) = 0.0 with df/dr = 0 at r = 1.0 (zero visible disc edge!)
 */
export function evaluateLightPoolFalloff(r: number, sigma = 0.42): number {
  if (!Number.isFinite(r) || r <= 0) return 1.0;
  if (r >= 1.0) return 0.0;
  const gauss = Math.exp(-(r * r) / Math.max(0.001, 2 * sigma * sigma));
  const u = clamp01((r - 0.5) / 0.5);
  const taper = 1.0 - u * u * (3.0 - 2.0 * u);
  return gauss * taper;
}

const LIGHT_POOL_VERTEX_SHADER = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const LIGHT_POOL_FRAGMENT_SHADER = `
uniform vec3 uPoolColor;
uniform float uIntensity;
uniform float uSigma;
uniform float uTime;
varying vec2 vUv;

void main() {
  float r = length(vUv * 2.0 - 1.0);
  if (r >= 1.0) discard;
  float gauss = exp(-(r * r) / max(0.001, 2.0 * uSigma * uSigma));
  float taper = 1.0 - smoothstep(0.5, 1.0, r);
  float flicker = 0.92 + 0.05 * sin(uTime * 5.3) + 0.03 * sin(uTime * 11.7);
  vec3 boost = uPoolColor * (gauss * taper * uIntensity * flicker);
  gl_FragColor = vec4(max(boost, vec3(0.0)), 1.0);
}
`;

/**
 * Create a multiplicative Gaussian warm ground light pool (`dst * (1 + rgb)`) with zero hard edge
 * and 100% Low-tier mood survival (`excludeFromGtao = true`).
 */
export function createMultiplicativeLightPoolMaterial(
  colorHex = 0xff9d3b,
  intensity = 0.9,
): THREE.ShaderMaterial {
  const mat = new THREE.ShaderMaterial({
    vertexShader: LIGHT_POOL_VERTEX_SHADER,
    fragmentShader: LIGHT_POOL_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    blending: THREE.CustomBlending,
    blendSrc: THREE.DstColorFactor,
    blendDst: THREE.OneFactor,
    blendEquation: THREE.AddEquation,
    uniforms: {
      uPoolColor: { value: new THREE.Color(colorHex) },
      uIntensity: { value: intensity },
      uSigma: { value: 0.42 },
      uTime: { value: 0 },
    },
  });
  mat.userData.excludeFromGtao = true;
  return mat;
}

const CONTACT_SHADOW_VERTEX_SHADER = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const CONTACT_SHADOW_FRAGMENT_SHADER = `
uniform float uOpacity;
varying vec2 vUv;

void main() {
  float r = length(vUv * 2.0 - 1.0);
  if (r >= 1.0) discard;
  float core = 1.0 - smoothstep(0.08, 0.96, r);
  float alpha = core * core * uOpacity;
  if (alpha <= 0.004) discard;
  gl_FragColor = vec4(0.05, 0.07, 0.12, alpha);
}
`;

/** Soft oval ground-contact AO shadow decal grounding critter paws/boots (`v02-02` anti-hover law). */
export function createContactShadowMaterial(
  opacity = 0.48,
): THREE.ShaderMaterial {
  const mat = new THREE.ShaderMaterial({
    vertexShader: CONTACT_SHADOW_VERTEX_SHADER,
    fragmentShader: CONTACT_SHADOW_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    uniforms: {
      uOpacity: { value: opacity },
    },
  });
  mat.userData.excludeFromGtao = true;
  return mat;
}

const SUN_SHAFT_VERTEX_SHADER = `
varying vec2 vUv;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const SUN_SHAFT_FRAGMENT_SHADER = `
uniform vec3 uBeamColor;
uniform float uOpacity;
uniform float uTime;
varying vec2 vUv;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;

void main() {
  // Soft feathered radial cross-section + vertical altitude fade (zero hard quad edges)
  float horiz = sin(clamp(vUv.x, 0.0, 1.0) * 3.14159265);
  float horizSoft = pow(max(0.0, horiz), 2.1);
  float vertFade = smoothstep(0.0, 0.28, vUv.y) * (1.0 - smoothstep(0.62, 1.0, vUv.y));
  float shimmer = 0.82 + 0.18 * sin(vUv.x * 7.5 + vUv.y * 2.2 - uTime * 0.45);
  // Edge-grazing view fade so crossed shaft ribbons never read as flat cardboard planes
  vec3 V = normalize(cameraPosition - vWorldPos);
  float faceWeight = pow(max(0.0, abs(dot(normalize(vWorldNormal), V))), 0.65);
  float alpha = horizSoft * vertFade * shimmer * faceWeight * uOpacity;
  if (alpha <= 0.003) discard;
  gl_FragColor = vec4(uBeamColor, alpha);
}
`;

/** Create a soft crossed volumetric crepuscular sunbeam shader material (`excludeFromGtao = true`). */
export function createVolumetricSunShaftMaterial(
  colorHex = 0xffe0a3,
  opacity = 0.095,
): THREE.ShaderMaterial {
  const mat = new THREE.ShaderMaterial({
    vertexShader: SUN_SHAFT_VERTEX_SHADER,
    fragmentShader: SUN_SHAFT_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    fog: false,
    uniforms: {
      uBeamColor: { value: new THREE.Color(colorHex) },
      uOpacity: { value: opacity },
      uTime: { value: 0 },
    },
  });
  mat.userData.excludeFromGtao = true;
  return mat;
}
