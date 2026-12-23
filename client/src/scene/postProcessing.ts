import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { clamp } from "@critter/shared";
import type { GraphicsQualityPreset } from "./graphicsConfig.js";

const BASE_VIGNETTE = 0.14;
const MAX_EXTRA_VIGNETTE = 0.72;
const MAX_IMPACT_PULSE = 1.5;
const IMPACT_DECAY_RATE = 5.6;
const VIGNETTE_LERP_RATE = 10.0;
const GRADE_LERP_RATE = 4.5;
const CHROMATIC_SCALE = 0.0085;

/** Dynamic biome / time-of-day / storm color grading profile fed into CINEMATIC_GRADE_SHADER. */
export interface CinematicGradeProfile {
  readonly warmth?: number;
  readonly saturation?: number;
  readonly cavityContrast?: number;
  readonly shadowTint?: number | THREE.Color;
  readonly highlightTint?: number | THREE.Color;
  readonly dioramaFocus?: number;
}

/**
 * Custom stylized TRUE Linear HDR cinematic grading, cavity contrast, split-tone tinting,
 * 9-tap circular bokeh diorama margin feathering, vignette, and radial impact chromatic aberration.
 * Runs strictly in linear HDR BEFORE OutputPass (AgX + exact sRGB).
 */
export const CINEMATIC_GRADE_SHADER = {
  name: "CritterSiegeCinematicGradeShader",
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uVignette: { value: BASE_VIGNETTE },
    uChromatic: { value: 0.0 },
    uCavityContrast: { value: 0.09 },
    uSaturation: { value: 1.08 },
    uWarmth: { value: 0.028 },
    uShadowTint: { value: new THREE.Color(0xedf4ff) },
    uHighlightTint: { value: new THREE.Color(0xfff9ef) },
    uDioramaBlur: { value: 0.0 },
    uResolution: { value: new THREE.Vector2(1280, 720) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uVignette;
    uniform float uChromatic;
    uniform float uCavityContrast;
    uniform float uSaturation;
    uniform float uWarmth;
    uniform vec3 uShadowTint;
    uniform vec3 uHighlightTint;
    uniform float uDioramaBlur;
    uniform vec2 uResolution;
    varying vec2 vUv;

    void main() {
      vec2 centered = vUv - 0.5;
      float radialSq = dot( centered, centered );
      float radialDist = sqrt( radialSq );

      vec3 lin;
      if ( uChromatic > 0.0001 ) {
        vec2 chromaOffset = centered * ( uChromatic * ( 0.45 + radialDist * 1.45 ) );
        float r = texture2D( tDiffuse, clamp( vUv + chromaOffset, 0.001, 0.999 ) ).r;
        float g = texture2D( tDiffuse, vUv ).g;
        float b = texture2D( tDiffuse, clamp( vUv - chromaOffset, 0.001, 0.999 ) ).b;
        lin = vec3( r, g, b );
      } else {
        lin = texture2D( tDiffuse, vUv ).rgb;
      }

      // 9-tap circular bokeh diorama feather strictly on top/bottom margins when enabled (Ultra/Lobby)
      if ( uDioramaBlur > 0.002 ) {
        float edgeBand = smoothstep( 0.24, 0.50, abs( centered.y ) );
        float blurAmt = edgeBand * clamp( uDioramaBlur, 0.0, 0.35 );
        if ( blurAmt > 0.002 ) {
          vec2 texel = ( 1.0 / max( uResolution, vec2( 1.0 ) ) ) * ( 1.4 + blurAmt * 5.2 );
          vec3 bokehSum = lin * 0.16;
          bokehSum += texture2D( tDiffuse, clamp( vUv + vec2( 1.0, 0.0 ) * texel, 0.001, 0.999 ) ).rgb * 0.105;
          bokehSum += texture2D( tDiffuse, clamp( vUv + vec2( -1.0, 0.0 ) * texel, 0.001, 0.999 ) ).rgb * 0.105;
          bokehSum += texture2D( tDiffuse, clamp( vUv + vec2( 0.0, 1.0 ) * texel, 0.001, 0.999 ) ).rgb * 0.105;
          bokehSum += texture2D( tDiffuse, clamp( vUv + vec2( 0.0, -1.0 ) * texel, 0.001, 0.999 ) ).rgb * 0.105;
          bokehSum += texture2D( tDiffuse, clamp( vUv + vec2( 0.7071, 0.7071 ) * texel * 1.35, 0.001, 0.999 ) ).rgb * 0.105;
          bokehSum += texture2D( tDiffuse, clamp( vUv + vec2( -0.7071, 0.7071 ) * texel * 1.35, 0.001, 0.999 ) ).rgb * 0.105;
          bokehSum += texture2D( tDiffuse, clamp( vUv + vec2( 0.7071, -0.7071 ) * texel * 1.35, 0.001, 0.999 ) ).rgb * 0.105;
          bokehSum += texture2D( tDiffuse, clamp( vUv + vec2( -0.7071, -0.7071 ) * texel * 1.35, 0.001, 0.999 ) ).rgb * 0.105;
          lin = mix( lin, bokehSum, clamp( blurAmt * 1.85, 0.0, 0.62 ) );
        }
      }

      lin = max( lin, vec3( 0.0 ) );

      // Filmic S-curve cavity contrast applied cleanly to [0, 1] base while preserving HDR highlights > 1.0
      vec3 baseLin = clamp( lin, 0.0, 1.0 );
      vec3 hdrExcess = max( lin - baseLin, vec3( 0.0 ) );
      vec3 curved = baseLin * baseLin * ( 3.0 - 2.0 * baseLin );
      lin = mix( baseLin, curved, clamp( uCavityContrast, 0.0, 0.32 ) ) + hdrExcess;

      // Perceptual linear luminance saturation lift
      float luma = dot( lin, vec3( 0.2126, 0.7152, 0.0722 ) );
      lin = max( vec3( 0.0 ), mix( vec3( luma ), lin, uSaturation ) );

      // Biome & time-of-day split-tone shadows vs sunlit highlights + warm sunlight bias
      vec3 warmTint = vec3( 1.0 + uWarmth, 1.0 + uWarmth * 0.35, 1.0 - uWarmth * 0.7 );
      vec3 coolTint = vec3( 1.0 - uWarmth * 0.35, 1.0, 1.0 + uWarmth * 0.45 );
      float hiMask = smoothstep( 0.12, 0.78, luma );
      vec3 splitTint = mix( coolTint * uShadowTint, warmTint * uHighlightTint, hiMask );
      lin *= splitTint;

      // Smooth cinematic edge vignette (boosted smoothly in Shot/Chipcam/Flood)
      float vigMask = smoothstep( 0.30, 0.94, radialDist * 1.42 );
      float vigDarken = clamp( vigMask * uVignette, 0.0, 0.78 );
      lin *= ( 1.0 - vigDarken );

      gl_FragColor = vec4( max( lin, vec3( 0.0 ) ), 1.0 );
    }
  `,
};

/**
 * Lightweight final post-OutputPass triangular-PDF Interleaved Gradient Noise (IGN)
 * debanding dither pass eliminating 8-bit sky, fog & vignette banding in sRGB space.
 */
export const TPDF_DITHER_SHADER = {
  name: "CritterSiegeTpdfDitherShader",
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uDitherStrength: { value: 1.0 },
    uResolution: { value: new THREE.Vector2(1280, 720) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uDitherStrength;
    uniform vec2 uResolution;
    varying vec2 vUv;

    float interleavedGradientNoise( vec2 pixelCoord ) {
      vec3 magic = vec3( 0.06711056, 0.00583715, 52.9829189 );
      return fract( magic.z * fract( dot( pixelCoord, magic.xy ) ) );
    }

    void main() {
      vec4 texel = texture2D( tDiffuse, vUv );
      vec3 col = texel.rgb;
      if ( uDitherStrength > 0.01 ) {
        vec2 px = vUv * max( uResolution, vec2( 1.0 ) );
        float n1 = interleavedGradientNoise( px );
        float n2 = interleavedGradientNoise( px + vec2( 47.0, 17.0 ) );
        float triNoise = ( n1 - n2 ) * ( 0.85 / 255.0 ) * uDitherStrength;
        col = clamp( col + vec3( triNoise ), 0.0, 1.0 );
      }
      gl_FragColor = vec4( col, texel.a );
    }
  `,
};

function canCreateComposer(renderer: THREE.WebGLRenderer): boolean {
  const candidate = renderer as unknown as Partial<{
    getContext: () => unknown;
    getDrawingBufferSize: (target: THREE.Vector2) => THREE.Vector2;
    setRenderTarget: (target: THREE.WebGLRenderTarget | null) => void;
    capabilities: { isWebGL2?: boolean };
  }>;
  if (
    typeof candidate.getContext !== "function" ||
    typeof candidate.getDrawingBufferSize !== "function" ||
    typeof candidate.setRenderTarget !== "function"
  ) {
    return false;
  }
  try {
    return Boolean(candidate.getContext());
  } catch {
    return false;
  }
}

/**
 * Defensive Three.js EffectComposer pipeline combining RenderPass, selective UnrealBloomPass,
 * true linear-HDR Cinematic Grade / Split-Tone / Bokeh ShaderPass, AgX/sRGB OutputPass,
 * and final TPDF IGN debanding dither ShaderPass.
 * Automatically degrades to direct `renderer.render(scene, camera)` on software GL
 * or headless/mocked WebGL contexts without throwing.
 */
export class PostProcessingPipeline {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly isSoftwareGl: boolean;
  private readonly placeholderCamera = new THREE.PerspectiveCamera();

  private preset: GraphicsQualityPreset;
  private composer: EffectComposer | null = null;
  private renderPass: RenderPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private gradePass: ShaderPass | null = null;
  private outputPass: OutputPass | null = null;
  private ditherPass: ShaderPass | null = null;

  private width: number;
  private height: number;
  private pixelRatio: number;
  private impactPulse = 0;
  private targetExtraVignette = 0;
  private currentExtraVignette = 0;
  private targetWarmth = 0.028;
  private currentWarmth = 0.028;
  private targetSaturation = 1.08;
  private currentSaturation = 1.08;
  private targetCavityContrast = 0.09;
  private currentCavityContrast = 0.09;
  private targetDioramaFocus = 0;
  private currentDioramaFocus = 0;
  private dioramaBlurEnabled = true;
  private readonly targetShadowTint = new THREE.Color(0xedf4ff);
  private readonly currentShadowTint = new THREE.Color(0xedf4ff);
  private readonly targetHighlightTint = new THREE.Color(0xfff9ef);
  private readonly currentHighlightTint = new THREE.Color(0xfff9ef);
  private disposed = false;

  public constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    preset: GraphicsQualityPreset,
    width: number,
    height: number,
    pixelRatio: number,
    isSoftwareGl: boolean,
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.preset = preset;
    this.isSoftwareGl = isSoftwareGl;
    this.width = Math.max(1, Math.floor(Number.isFinite(width) ? width : 1));
    this.height = Math.max(1, Math.floor(Number.isFinite(height) ? height : 1));
    this.pixelRatio = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1;

    this.applyPreset(preset, this.width, this.height, this.pixelRatio);
  }

  /** Whether the EffectComposer chain is currently built and active. */
  public isActive(): boolean {
    return !this.disposed && this.composer !== null;
  }

  /** Return the currently applied graphics preset. */
  public getPreset(): GraphicsQualityPreset {
    return this.preset;
  }

  /** Trigger a decaying radial chromatic aberration & contrast punch on heavy impacts or Overdrives. */
  public triggerImpactPulse(intensity: number): void {
    if (!Number.isFinite(intensity) || intensity <= 0) {
      return;
    }
    const clamped = clamp(intensity, 0, MAX_IMPACT_PULSE);
    this.impactPulse = Math.max(this.impactPulse, clamped);
    this.syncGradeUniforms();
  }

  /** Current decaying impact pulse intensity in [0, 1.5]. */
  public getImpactPulse(): number {
    return this.impactPulse;
  }

  /** Set additional smooth cinematic vignette strength (e.g., Shot Cam, Final-KO Chipcam, Flood). */
  public setCinematicVignette(amount: number): void {
    if (!Number.isFinite(amount)) {
      return;
    }
    this.targetExtraVignette = clamp(amount, 0, MAX_EXTRA_VIGNETTE);
  }

  /** Comfort toggle to enable or completely suppress peripheral tilt-shift diorama depth blur. */
  public setDioramaBlurEnabled(enabled: boolean): void {
    this.dioramaBlurEnabled = Boolean(enabled);
    this.syncGradeUniforms();
  }

  /** Whether peripheral tilt-shift diorama blur is currently permitted by the comfort toggle. */
  public isDioramaBlurEnabled(): boolean {
    return this.dioramaBlurEnabled;
  }

  /** Return the effective diorama blur uniform value accounting for preset, focus, and comfort toggle. */
  public getEffectiveDioramaBlur(): number {
    if (!this.dioramaBlurEnabled || !this.preset.cinematicGradeEnabled) {
      return 0;
    }
    return Math.max(
      this.preset.dioramaBlurStrength * 0.35,
      this.currentDioramaFocus * Math.max(0.18, this.preset.dioramaBlurStrength),
    );
  }

  /** Smoothly adapt color grading warmth, saturation, split-tone tints, and diorama blur to biome/round mood. */
  public setAtmosphereGrade(profile: CinematicGradeProfile): void {
    if (profile.warmth !== undefined && Number.isFinite(profile.warmth)) {
      this.targetWarmth = clamp(profile.warmth, -0.14, 0.16);
    }
    if (profile.saturation !== undefined && Number.isFinite(profile.saturation)) {
      this.targetSaturation = clamp(profile.saturation, 0.72, 1.32);
    }
    if (
      profile.cavityContrast !== undefined &&
      Number.isFinite(profile.cavityContrast)
    ) {
      this.targetCavityContrast = clamp(profile.cavityContrast, 0.0, 0.28);
    }
    if (profile.shadowTint !== undefined) {
      if (profile.shadowTint instanceof THREE.Color) {
        this.targetShadowTint.copy(profile.shadowTint);
      } else if (Number.isFinite(profile.shadowTint)) {
        this.targetShadowTint.setHex(profile.shadowTint);
      }
    }
    if (profile.highlightTint !== undefined) {
      if (profile.highlightTint instanceof THREE.Color) {
        this.targetHighlightTint.copy(profile.highlightTint);
      } else if (Number.isFinite(profile.highlightTint)) {
        this.targetHighlightTint.setHex(profile.highlightTint);
      }
    }
    if (profile.dioramaFocus !== undefined && Number.isFinite(profile.dioramaFocus)) {
      this.targetDioramaFocus = clamp(profile.dioramaFocus, 0, 1);
    }
    this.syncGradeUniforms();
  }

  /** Current effective vignette uniform value including baseline framing + dynamic boost. */
  public getEffectiveVignette(): number {
    return BASE_VIGNETTE + this.currentExtraVignette;
  }

  /** Update preset toggles, bloom tuning, and composer lifecycle cleanly. */
  public applyPreset(
    preset: GraphicsQualityPreset,
    width: number,
    height: number,
    pixelRatio: number,
  ): void {
    if (this.disposed) {
      return;
    }
    this.preset = preset;
    this.width = Math.max(1, Math.floor(Number.isFinite(width) ? width : this.width));
    this.height = Math.max(1, Math.floor(Number.isFinite(height) ? height : this.height));
    this.pixelRatio =
      Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : this.pixelRatio;

    if (this.isSoftwareGl || !preset.postProcessingEnabled) {
      this.teardownComposer();
      return;
    }

    if (!this.composer) {
      this.initComposer();
    }
    if (!this.composer) {
      return;
    }

    if (this.bloomPass) {
      this.bloomPass.enabled = preset.bloomEnabled;
      this.bloomPass.strength = preset.bloomStrength;
      this.bloomPass.radius = preset.bloomRadius;
      this.bloomPass.threshold = preset.bloomThreshold;
    }
    if (this.gradePass) {
      this.gradePass.enabled = preset.cinematicGradeEnabled;
    }
    if (this.ditherPass) {
      this.ditherPass.enabled = preset.ditherEnabled;
    }

    this.resize(this.width, this.height, this.pixelRatio);
    this.syncGradeUniforms();
  }

  /** Advance decaying impact aberration pulse and smooth vignette & atmosphere grade interpolation. */
  public update(dtSec: number): void {
    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.1)) : 0;
    if (safeDt <= 0) {
      return;
    }

    if (this.impactPulse > 0) {
      this.impactPulse *= Math.exp(-IMPACT_DECAY_RATE * safeDt);
      if (this.impactPulse < 0.002) {
        this.impactPulse = 0;
      }
    }

    if (Math.abs(this.targetExtraVignette - this.currentExtraVignette) > 0.0005) {
      const alpha = 1 - Math.exp(-VIGNETTE_LERP_RATE * safeDt);
      this.currentExtraVignette +=
        (this.targetExtraVignette - this.currentExtraVignette) * alpha;
    } else {
      this.currentExtraVignette = this.targetExtraVignette;
    }

    const gradeAlpha = 1 - Math.exp(-GRADE_LERP_RATE * safeDt);
    this.currentWarmth += (this.targetWarmth - this.currentWarmth) * gradeAlpha;
    this.currentSaturation +=
      (this.targetSaturation - this.currentSaturation) * gradeAlpha;
    this.currentCavityContrast +=
      (this.targetCavityContrast - this.currentCavityContrast) * gradeAlpha;
    this.currentDioramaFocus +=
      (this.targetDioramaFocus - this.currentDioramaFocus) * gradeAlpha;
    this.currentShadowTint.lerp(this.targetShadowTint, gradeAlpha);
    this.currentHighlightTint.lerp(this.targetHighlightTint, gradeAlpha);

    this.syncGradeUniforms();
  }

  /** Synchronize composer render targets and bloom pass resolution on viewport/DPR changes. */
  public resize(width: number, height: number, pixelRatio: number): void {
    this.width = Math.max(1, Math.floor(Number.isFinite(width) ? width : this.width));
    this.height = Math.max(1, Math.floor(Number.isFinite(height) ? height : this.height));
    if (Number.isFinite(pixelRatio) && pixelRatio > 0) {
      this.pixelRatio = pixelRatio;
    }
    if (!this.composer) {
      return;
    }
    try {
      this.composer.setPixelRatio(this.pixelRatio);
      this.composer.setSize(this.width, this.height);
      if (this.bloomPass) {
        this.bloomPass.setSize(this.width, this.height);
      }
      this.syncGradeUniforms();
    } catch {
      this.teardownComposer();
    }
  }

  /**
   * Render via EffectComposer when active. Returns `true` if handled, or `false` if the
   * caller should fall back to direct `renderer.render(scene, camera)`.
   */
  public render(camera: THREE.Camera, dtSec?: number): boolean {
    if (this.disposed || !this.composer || !this.renderPass) {
      return false;
    }
    try {
      this.renderPass.camera = camera;
      this.syncGradeUniforms();
      this.composer.render(dtSec);
      return true;
    } catch {
      this.teardownComposer();
      return false;
    }
  }

  /** Dispose composer, passes, materials, and render targets cleanly. */
  public dispose(): void {
    this.disposed = true;
    this.impactPulse = 0;
    this.targetExtraVignette = 0;
    this.currentExtraVignette = 0;
    this.targetDioramaFocus = 0;
    this.currentDioramaFocus = 0;
    this.teardownComposer();
  }

  private initComposer(): void {
    if (!canCreateComposer(this.renderer)) {
      return;
    }

    let target: THREE.WebGLRenderTarget | null = null;
    let composer: EffectComposer | null = null;
    let renderPass: RenderPass | null = null;
    let bloomPass: UnrealBloomPass | null = null;
    let gradePass: ShaderPass | null = null;
    let outputPass: OutputPass | null = null;
    let ditherPass: ShaderPass | null = null;

    try {
      const isWebGl2 = this.renderer.capabilities?.isWebGL2 === true;
      const rtW = Math.max(1, Math.floor(this.width * this.pixelRatio));
      const rtH = Math.max(1, Math.floor(this.height * this.pixelRatio));
      target = new THREE.WebGLRenderTarget(rtW, rtH, {
        type: isWebGl2 ? THREE.HalfFloatType : THREE.UnsignedByteType,
        samples: isWebGl2 && this.preset.quality !== "low" ? 4 : 0,
      });

      composer = new EffectComposer(this.renderer, target);
      composer.setPixelRatio(this.pixelRatio);
      composer.setSize(this.width, this.height);

      renderPass = new RenderPass(this.scene, this.placeholderCamera);
      bloomPass = new UnrealBloomPass(
        new THREE.Vector2(this.width, this.height),
        this.preset.bloomStrength,
        this.preset.bloomRadius,
        this.preset.bloomThreshold,
      );
      bloomPass.enabled = this.preset.bloomEnabled;

      gradePass = new ShaderPass(CINEMATIC_GRADE_SHADER);
      gradePass.enabled = this.preset.cinematicGradeEnabled;

      outputPass = new OutputPass();

      ditherPass = new ShaderPass(TPDF_DITHER_SHADER);
      ditherPass.enabled = this.preset.ditherEnabled;

      composer.addPass(renderPass);
      composer.addPass(bloomPass);
      composer.addPass(gradePass);
      composer.addPass(outputPass);
      composer.addPass(ditherPass);

      this.composer = composer;
      this.renderPass = renderPass;
      this.bloomPass = bloomPass;
      this.gradePass = gradePass;
      this.outputPass = outputPass;
      this.ditherPass = ditherPass;
    } catch {
      renderPass?.dispose();
      bloomPass?.dispose();
      gradePass?.material?.dispose();
      gradePass?.dispose();
      outputPass?.dispose();
      ditherPass?.material?.dispose();
      ditherPass?.dispose();
      composer?.dispose();
      target?.dispose();
      this.composer = null;
      this.renderPass = null;
      this.bloomPass = null;
      this.gradePass = null;
      this.outputPass = null;
      this.ditherPass = null;
    }
  }

  private teardownComposer(): void {
    this.renderPass?.dispose();
    this.bloomPass?.dispose();
    this.gradePass?.material?.dispose();
    this.gradePass?.dispose();
    this.outputPass?.dispose();
    this.ditherPass?.material?.dispose();
    this.ditherPass?.dispose();
    this.composer?.dispose();
    this.composer = null;
    this.renderPass = null;
    this.bloomPass = null;
    this.gradePass = null;
    this.outputPass = null;
    this.ditherPass = null;
  }

  private syncGradeUniforms(): void {
    const resX = Math.max(1, this.width * this.pixelRatio);
    const resY = Math.max(1, this.height * this.pixelRatio);

    if (this.gradePass) {
      const u = this.gradePass.uniforms;
      if (u.uVignette) {
        u.uVignette.value = this.getEffectiveVignette();
      }
      if (u.uChromatic) {
        u.uChromatic.value = this.impactPulse * CHROMATIC_SCALE;
      }
      if (u.uCavityContrast) {
        u.uCavityContrast.value = clamp(
          this.currentCavityContrast + this.impactPulse * 0.045,
          0,
          0.32,
        );
      }
      if (u.uSaturation) {
        u.uSaturation.value = this.currentSaturation;
      }
      if (u.uWarmth) {
        u.uWarmth.value = this.currentWarmth;
      }
      if (u.uShadowTint && u.uShadowTint.value instanceof THREE.Color) {
        u.uShadowTint.value.copy(this.currentShadowTint);
      }
      if (u.uHighlightTint && u.uHighlightTint.value instanceof THREE.Color) {
        u.uHighlightTint.value.copy(this.currentHighlightTint);
      }
      if (u.uDioramaBlur) {
        u.uDioramaBlur.value = this.getEffectiveDioramaBlur();
      }
      if (u.uResolution && u.uResolution.value instanceof THREE.Vector2) {
        u.uResolution.value.set(resX, resY);
      }
    }

    if (this.ditherPass) {
      const du = this.ditherPass.uniforms;
      if (du.uDitherStrength) {
        du.uDitherStrength.value = this.preset.ditherEnabled ? 1.0 : 0.0;
      }
      if (du.uResolution && du.uResolution.value instanceof THREE.Vector2) {
        du.uResolution.value.set(resX, resY);
      }
    }
  }
}
