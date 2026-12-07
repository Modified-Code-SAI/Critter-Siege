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
const CHROMATIC_SCALE = 0.0085;

/** Custom stylized cinematic grading, cavity contrast, vignette, and radial impact aberration shader. */
export const CINEMATIC_GRADE_SHADER = {
  name: "CritterSiegeCinematicGradeShader",
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uVignette: { value: BASE_VIGNETTE },
    uChromatic: { value: 0.0 },
    uCavityContrast: { value: 0.08 },
    uSaturation: { value: 1.07 },
    uWarmth: { value: 0.025 },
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
    varying vec2 vUv;

    void main() {
      vec2 centered = vUv - 0.5;
      float radialSq = dot( centered, centered );
      float radialDist = sqrt( radialSq );

      vec3 col;
      if ( uChromatic > 0.0001 ) {
        vec2 chromaOffset = centered * ( uChromatic * ( 0.45 + radialDist * 1.45 ) );
        float r = texture2D( tDiffuse, clamp( vUv + chromaOffset, 0.001, 0.999 ) ).r;
        float g = texture2D( tDiffuse, vUv ).g;
        float b = texture2D( tDiffuse, clamp( vUv - chromaOffset, 0.001, 0.999 ) ).b;
        col = vec3( r, g, b );
      } else {
        col = texture2D( tDiffuse, vUv ).rgb;
      }

      // Subtle S-curve cavity contrast that deepens crevices without clipping highlights
      vec3 curved = col * col * ( 3.0 - 2.0 * col );
      col = mix( col, curved, clamp( uCavityContrast, 0.0, 0.35 ) );

      // Stylized storybook saturation lift around perceptual luminance
      float luma = dot( col, vec3( 0.2126, 0.7152, 0.0722 ) );
      col = mix( vec3( luma ), col, uSaturation );

      // Gentle golden sunlit highlight warmth + crisp cool shadow balance
      vec3 warmTint = vec3( 1.0 + uWarmth, 1.0 + uWarmth * 0.35, 1.0 - uWarmth * 0.7 );
      vec3 coolTint = vec3( 1.0 - uWarmth * 0.35, 1.0, 1.0 + uWarmth * 0.45 );
      col *= mix( coolTint, warmTint, smoothstep( 0.2, 0.85, luma ) );

      // Smooth cinematic edge vignette (boosted smoothly in Optic Visor & Chipcam)
      float vigMask = smoothstep( 0.30, 0.92, radialDist * 1.42 );
      float vigDarken = clamp( vigMask * uVignette, 0.0, 0.78 );
      col *= ( 1.0 - vigDarken );

      gl_FragColor = vec4( clamp( col, 0.0, 1.0 ), 1.0 );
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
 * ACES/sRGB OutputPass, and a custom Cinematic Grade & Impact ShaderPass.
 * Automatically degrades to direct `renderer.render(scene, camera)` on `"low"`, software GL,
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
  private outputPass: OutputPass | null = null;
  private gradePass: ShaderPass | null = null;

  private width: number;
  private height: number;
  private pixelRatio: number;
  private impactPulse = 0;
  private targetExtraVignette = 0;
  private currentExtraVignette = 0;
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

  /** Set additional smooth cinematic vignette strength (e.g., Optic Visor or Final-KO Chipcam). */
  public setCinematicVignette(amount: number): void {
    if (!Number.isFinite(amount)) {
      return;
    }
    this.targetExtraVignette = clamp(amount, 0, MAX_EXTRA_VIGNETTE);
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

    this.resize(this.width, this.height, this.pixelRatio);
    this.syncGradeUniforms();
  }

  /** Advance decaying impact aberration pulse and smooth vignette interpolation. */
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
    let outputPass: OutputPass | null = null;
    let gradePass: ShaderPass | null = null;

    try {
      const isWebGl2 = this.renderer.capabilities?.isWebGL2 === true;
      const rtW = Math.max(1, Math.floor(this.width * this.pixelRatio));
      const rtH = Math.max(1, Math.floor(this.height * this.pixelRatio));
      target = new THREE.WebGLRenderTarget(rtW, rtH, {
        type: isWebGl2 ? THREE.HalfFloatType : THREE.UnsignedByteType,
        samples: isWebGl2 ? 4 : 0,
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

      outputPass = new OutputPass();

      gradePass = new ShaderPass(CINEMATIC_GRADE_SHADER);
      gradePass.enabled = this.preset.cinematicGradeEnabled;

      composer.addPass(renderPass);
      composer.addPass(bloomPass);
      composer.addPass(outputPass);
      composer.addPass(gradePass);

      this.composer = composer;
      this.renderPass = renderPass;
      this.bloomPass = bloomPass;
      this.outputPass = outputPass;
      this.gradePass = gradePass;
    } catch {
      renderPass?.dispose();
      bloomPass?.dispose();
      outputPass?.dispose();
      gradePass?.material?.dispose();
      gradePass?.dispose();
      composer?.dispose();
      target?.dispose();
      this.composer = null;
      this.renderPass = null;
      this.bloomPass = null;
      this.outputPass = null;
      this.gradePass = null;
    }
  }

  private teardownComposer(): void {
    this.renderPass?.dispose();
    this.bloomPass?.dispose();
    this.outputPass?.dispose();
    this.gradePass?.material?.dispose();
    this.gradePass?.dispose();
    this.composer?.dispose();
    this.composer = null;
    this.renderPass = null;
    this.bloomPass = null;
    this.outputPass = null;
    this.gradePass = null;
  }

  private syncGradeUniforms(): void {
    if (!this.gradePass) {
      return;
    }
    const uVignette = this.gradePass.uniforms.uVignette;
    if (uVignette) {
      uVignette.value = this.getEffectiveVignette();
    }
    const uChromatic = this.gradePass.uniforms.uChromatic;
    if (uChromatic) {
      uChromatic.value = this.impactPulse * CHROMATIC_SCALE;
    }
  }
}
