import * as THREE from "three";
import {
  clamp,
  type ThemeId,
  type WeatherModeId,
} from "@critter/shared";

interface SeabirdAgent {
  angle: number;
  radius: number;
  altitude: number;
  speed: number;
  flapFreq: number;
  flapPhase: number;
  scale: number;
}

interface ReefFishAgent {
  angle: number;
  radius: number;
  depthOffset: number;
  speed: number;
  wigglePhase: number;
  scale: number;
}

interface WeatherMote {
  x: number;
  y: number;
  z: number;
  seed: number;
  scale: number;
}

interface ValleyMistWisp {
  angle: number;
  radiusFrac: number;
  heightOffset: number;
  speed: number;
  scaleX: number;
  scaleZ: number;
  phase: number;
}

interface MeadowFirefly {
  angle: number;
  radiusFrac: number;
  heightOffset: number;
  orbitSpeed: number;
  bobSpeed: number;
  twinklePhase: number;
  scale: number;
}

interface BreachingDolphin {
  angle: number;
  radiusFrac: number;
  orbitSpeed: number;
  breachPeriod: number;
  breachDuration: number;
  breachPhase: number;
  breachHeight: number;
  scale: number;
}

interface MeadowButterfly {
  angle: number;
  radiusFrac: number;
  heightOffset: number;
  orbitSpeed: number;
  bobFreq: number;
  phase: number;
  scale: number;
}

interface TwilightSkyLantern {
  angle: number;
  radiusFrac: number;
  riseSpeed: number;
  swayPhase: number;
  scale: number;
}

function createSoftMistTexture(): THREE.Texture {
  const size = 96;
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, size, size);
      const half = size * 0.5;
      const g = ctx.createRadialGradient(half, half, 4, half, half, half);
      g.addColorStop(0.0, "rgba(255, 255, 255, 0.85)");
      g.addColorStop(0.45, "rgba(255, 255, 255, 0.42)");
      g.addColorStop(0.78, "rgba(255, 255, 255, 0.12)");
      g.addColorStop(1.0, "rgba(255, 255, 255, 0.0)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
      const tex = new THREE.CanvasTexture(canvas);
      tex.needsUpdate = true;
      return tex;
    }
  }
  const data = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const d = Math.hypot((x - 7.5) / 7.5, (y - 7.5) / 7.5);
      const a = Math.max(0, Math.min(255, Math.round(Math.exp(-d * d * 2.8) * 200)));
      const idx = (y * 16 + x) * 4;
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = a;
    }
  }
  const tex = new THREE.DataTexture(data, 16, 16, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Build a sculpted swept-wing coastal seabird geometry (zero BoxGeometry!).
 * Wings angle gently upward in a gull-wing silhouette; vertex attribute `aWingSide`
 * lets the lightweight GPU vertex shader flap outer wingtips gracefully without CPU mesh rebuilds.
 */
function buildSculptedSeabirdGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const wingWeights: number[] = [];

  const pushTri = (
    a: readonly [number, number, number, number],
    b: readonly [number, number, number, number],
    c: readonly [number, number, number, number],
  ): void => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    wingWeights.push(a[3], b[3], c[3]);
  };

  // Streamlined fuselage dart (beak -> tail)
  pushTri([0, 0.02, 0.36, 0], [-0.07, 0, 0.04, 0], [0.07, 0, 0.04, 0]);
  pushTri([-0.07, 0, 0.04, 0], [0, -0.01, -0.34, 0], [0.07, 0, 0.04, 0]);
  // Tail fan
  pushTri([0, -0.01, -0.22, 0], [-0.12, 0.01, -0.38, 0.1], [0.12, 0.01, -0.38, 0.1]);

  // Left swept gull-wing (inner camber + tapered outer tip)
  pushTri([-0.05, 0.01, 0.14, 0], [-0.36, 0.08, 0.02, 0.55], [-0.05, 0, -0.1, 0]);
  pushTri([-0.36, 0.08, 0.02, 0.55], [-0.72, 0.03, -0.14, 1.0], [-0.32, 0.05, -0.12, 0.55]);
  pushTri([-0.05, 0, -0.1, 0], [-0.36, 0.08, 0.02, 0.55], [-0.32, 0.05, -0.12, 0.55]);

  // Right swept gull-wing
  pushTri([0.05, 0.01, 0.14, 0], [0.05, 0, -0.1, 0], [0.36, 0.08, 0.02, 0.55]);
  pushTri([0.36, 0.08, 0.02, 0.55], [0.32, 0.05, -0.12, 0.55], [0.72, 0.03, -0.14, 1.0]);
  pushTri([0.05, 0, -0.1, 0], [0.32, 0.05, -0.12, 0.55], [0.36, 0.08, 0.02, 0.55]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute(
    "aWingWeight",
    new THREE.Float32BufferAttribute(wingWeights, 1),
  );
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/** Build a sculpted tapered fish silhouette for shallow turquoise reef coves. */
function buildSculptedFishGeometry(): THREE.BufferGeometry {
  const geo = new THREE.ConeGeometry(0.11, 0.56, 6, 1);
  geo.rotateX(Math.PI * 0.5);
  geo.scale(0.65, 1.0, 1.0);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sculpt a sleek hydrodynamic coastal bottlenose dolphin with curved dorsal fin,
 * pectoral flippers, crescent tail flukes, and countershaded ocean-blue-to-silver belly
 * vertex colors (zero BoxGeometry!).
 */
function buildSculptedDolphinGeometry(): THREE.BufferGeometry {
  const parts: Array<{ pos: Float32Array; col: Float32Array }> = [];

  const pushColorCodedGeo = (
    raw: THREE.BufferGeometry,
    dorsalRgb: readonly [number, number, number],
    bellyRgb: readonly [number, number, number],
  ): void => {
    const nonIdx = raw.toNonIndexed();
    raw.dispose();
    const pAttr = nonIdx.getAttribute("position");
    const pos = new Float32Array(pAttr.count * 3);
    const col = new Float32Array(pAttr.count * 3);
    for (let i = 0; i < pAttr.count; i++) {
      const x = pAttr.getX(i);
      const y = pAttr.getY(i);
      const z = pAttr.getZ(i);
      pos[i * 3] = x;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = z;
      const topMix = clamp((y + 0.24) / 0.44, 0, 1);
      col[i * 3] = bellyRgb[0] + (dorsalRgb[0] - bellyRgb[0]) * topMix;
      col[i * 3 + 1] = bellyRgb[1] + (dorsalRgb[1] - bellyRgb[1]) * topMix;
      col[i * 3 + 2] = bellyRgb[2] + (dorsalRgb[2] - bellyRgb[2]) * topMix;
    }
    nonIdx.dispose();
    parts.push({ pos, col });
  };

  // 1. Streamlined hydrodynamic torso from rostrum snout (+Z) to narrow tail peduncle (-Z)
  const bodyPts = [
    new THREE.Vector2(0.01, -1.18),
    new THREE.Vector2(0.08, -0.94),
    new THREE.Vector2(0.16, -0.58),
    new THREE.Vector2(0.28, -0.18),
    new THREE.Vector2(0.32, 0.22),
    new THREE.Vector2(0.29, 0.56),
    new THREE.Vector2(0.21, 0.84),
    new THREE.Vector2(0.09, 1.04),
    new THREE.Vector2(0.04, 1.24),
    new THREE.Vector2(0.01, 1.3),
  ];
  const body = new THREE.LatheGeometry(bodyPts, 12);
  body.rotateX(Math.PI * 0.5);
  body.scale(0.86, 1.0, 1.0);
  // Subtle natural leaping arch camber
  const bPos = body.getAttribute("position");
  if (bPos instanceof THREE.BufferAttribute) {
    for (let i = 0; i < bPos.count; i++) {
      const bz = bPos.getZ(i);
      bPos.setY(i, bPos.getY(i) - bz * bz * 0.09);
    }
    bPos.needsUpdate = true;
  }
  pushColorCodedGeo(body, [0.22, 0.44, 0.58], [0.82, 0.91, 0.96]);

  // 2. Swept crescent dorsal fin
  const dorsal = new THREE.ConeGeometry(0.18, 0.44, 5);
  dorsal.scale(0.24, 1.0, 1.15);
  dorsal.rotateX(-0.42);
  dorsal.translate(0, 0.4, -0.05);
  pushColorCodedGeo(dorsal, [0.18, 0.36, 0.5], [0.24, 0.46, 0.6]);

  // 3. Paired swept pectoral side flippers
  for (const side of [-1, 1] as const) {
    const fin = new THREE.ConeGeometry(0.15, 0.48, 5);
    fin.scale(0.26, 1.0, 0.88);
    fin.rotateZ(side * 1.18);
    fin.rotateY(side * 0.35);
    fin.translate(side * 0.34, -0.1, 0.24);
    pushColorCodedGeo(fin, [0.2, 0.4, 0.54], [0.46, 0.64, 0.74]);
  }

  // 4. Horizontal crescent tail flukes
  for (const side of [-1, 1] as const) {
    const fluke = new THREE.ConeGeometry(0.16, 0.52, 5);
    fluke.scale(0.2, 1.0, 0.92);
    fluke.rotateZ(side * (Math.PI * 0.5 - 0.14));
    fluke.rotateY(-side * 0.38);
    fluke.translate(side * 0.24, -0.12, -1.16);
    pushColorCodedGeo(fluke, [0.18, 0.38, 0.52], [0.32, 0.52, 0.64]);
  }

  let totalFloats = 0;
  for (const part of parts) {
    totalFloats += part.pos.length;
  }
  const mergedPos = new Float32Array(totalFloats);
  const mergedCol = new Float32Array(totalFloats);
  let cursor = 0;
  for (const part of parts) {
    mergedPos.set(part.pos, cursor);
    mergedCol.set(part.col, cursor);
    cursor += part.pos.length;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(mergedPos, 3));
  merged.setAttribute("color", new THREE.BufferAttribute(mergedCol, 3));
  merged.computeVertexNormals();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Sculpt a warm glowing Archipelago paper sky-lantern (rounded curved silk globe + brass base ring,
 * vertex-shaded golden ember base -> warm saffron dome, zero BoxGeometry!).
 */
function buildSculptedSkyLanternGeometry(): THREE.BufferGeometry {
  const pts = [
    new THREE.Vector2(0.01, -0.34),
    new THREE.Vector2(0.18, -0.34),
    new THREE.Vector2(0.24, -0.18),
    new THREE.Vector2(0.32, 0.08),
    new THREE.Vector2(0.31, 0.34),
    new THREE.Vector2(0.22, 0.52),
    new THREE.Vector2(0.01, 0.58),
  ];
  const raw = new THREE.LatheGeometry(pts, 10);
  const geo = raw.toNonIndexed();
  raw.dispose();
  const pAttr = geo.getAttribute("position");
  const colors = new Float32Array(pAttr.count * 3);
  for (let i = 0; i < pAttr.count; i++) {
    const y = pAttr.getY(i);
    const t = clamp((y + 0.34) / 0.92, 0, 1);
    // Warm incandescent white-gold candle base -> rich glowing tangerine-amber upper silk dome
    colors[i * 3] = 1.0 - t * 0.06;
    colors[i * 3 + 1] = 0.94 - t * 0.42;
    colors[i * 3 + 2] = 0.62 - t * 0.46;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Sculpt a delicate 4-wing painted swallowtail butterfly geometry (zero BoxGeometry!).
 * Outer wingtip vertices carry `aWingWeight = 1.0` for GPU flutter animation.
 */
function buildSculptedButterflyGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const wingWeights: number[] = [];

  const pushTri = (
    a: readonly [number, number, number, number],
    b: readonly [number, number, number, number],
    c: readonly [number, number, number, number],
  ): void => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    wingWeights.push(a[3], b[3], c[3]);
  };

  // Left forewing & hindwing
  pushTri([0, 0, 0.08, 0], [-0.26, 0.08, 0.14, 1.0], [-0.18, 0.04, -0.02, 0.72]);
  pushTri([0, 0, 0.08, 0], [-0.18, 0.04, -0.02, 0.72], [0, 0, -0.06, 0]);
  pushTri([0, 0, -0.01, 0], [-0.17, 0.03, -0.03, 0.72], [-0.14, 0.01, -0.18, 0.92]);
  pushTri([0, 0, -0.01, 0], [-0.14, 0.01, -0.18, 0.92], [0, 0, -0.11, 0]);

  // Right forewing & hindwing
  pushTri([0, 0, 0.08, 0], [0.18, 0.04, -0.02, 0.72], [0.26, 0.08, 0.14, 1.0]);
  pushTri([0, 0, 0.08, 0], [0, 0, -0.06, 0], [0.18, 0.04, -0.02, 0.72]);
  pushTri([0, 0, -0.01, 0], [0.14, 0.01, -0.18, 0.92], [0.17, 0.03, -0.03, 0.72]);
  pushTri([0, 0, -0.01, 0], [0, 0, -0.11, 0], [0.14, 0.01, -0.18, 0.92]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute(
    "aWingWeight",
    new THREE.Float32BufferAttribute(wingWeights, 1),
  );
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

const BUTTERFLY_VERTEX_SHADER = `
attribute float aWingWeight;
attribute float aFlyPhase;
attribute float aFlyTint;
uniform float uTime;
varying float vWing;
varying float vTint;
void main() {
  vWing = aWingWeight;
  vTint = aFlyTint;
  vec3 pos = position;
  float flap = sin(uTime * 11.5 + aFlyPhase) * 0.22 * aWingWeight;
  pos.y += flap;
  vec4 wp = modelMatrix * instanceMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const BUTTERFLY_FRAGMENT_SHADER = `
varying float vWing;
varying float vTint;
void main() {
  vec3 monarch = vec3(0.98, 0.72, 0.18);
  vec3 morpho = vec3(0.24, 0.84, 0.96);
  vec3 coral = vec3(0.98, 0.48, 0.42);
  vec3 baseCol = vTint < 0.34 ? monarch : (vTint < 0.67 ? morpho : coral);
  vec3 tipCol = vec3(0.18, 0.14, 0.12);
  vec3 col = mix(baseCol, tipCol, smoothstep(0.76, 1.0, vWing) * 0.65);
  gl_FragColor = vec4(col, 0.95);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const SEABIRD_VERTEX_SHADER = `
attribute float aWingWeight;
attribute float aBirdPhase;
uniform float uTime;
varying float vWing;
void main() {
  vWing = aWingWeight;
  vec3 pos = position;
  float flap = sin(uTime * 5.2 + aBirdPhase) * 0.24 * aWingWeight;
  pos.y += flap;
  vec4 wp = modelMatrix * instanceMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const SEABIRD_FRAGMENT_SHADER = `
uniform vec3 uBodyColor;
uniform vec3 uTipColor;
varying float vWing;
void main() {
  vec3 col = mix(uBodyColor, uTipColor, smoothstep(0.45, 0.95, vWing));
  gl_FragColor = vec4(col, 0.96);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Monotonic-phase weather particles (rain squalls, alpine snow, canyon heat embers,
 * golden coastal pollen, aurora mist) + sculpted soaring coastal seabirds & reef fish.
 * Guarantees ZERO upward-rain bugs via strictly monotonic CPU phase accumulation (`v02-03`).
 */
export class WeatherAndWildlifeSystem {
  public readonly group: THREE.Group;

  private readonly birdMesh: THREE.InstancedMesh;
  private readonly birdMat: THREE.ShaderMaterial;
  private readonly birds: SeabirdAgent[] = [];
  private readonly fishMesh: THREE.InstancedMesh;
  private readonly fishMat: THREE.MeshBasicMaterial;
  private readonly fishes: ReefFishAgent[] = [];

  private readonly weatherGeo: THREE.BufferGeometry;
  private readonly weatherMat: THREE.MeshBasicMaterial;
  private readonly weatherMesh: THREE.InstancedMesh;
  private readonly weatherMotes: WeatherMote[] = [];

  private readonly mistTex: THREE.Texture;
  private readonly mistGeo: THREE.BufferGeometry;
  private readonly mistMat: THREE.MeshBasicMaterial;
  private readonly mistMesh: THREE.InstancedMesh;
  private readonly mistWisps: ValleyMistWisp[] = [];
  private readonly fireflyGeo: THREE.BufferGeometry;
  private readonly fireflyMat: THREE.MeshBasicMaterial;
  private readonly fireflyMesh: THREE.InstancedMesh;
  private readonly fireflies: MeadowFirefly[] = [];
  private readonly dolphinGeo: THREE.BufferGeometry;
  private readonly dolphinMat: THREE.MeshStandardMaterial;
  private readonly dolphinMesh: THREE.InstancedMesh;
  private readonly splashRingGeo: THREE.BufferGeometry;
  private readonly splashRingMat: THREE.MeshBasicMaterial;
  private readonly splashRingMesh: THREE.InstancedMesh;
  private readonly dolphins: BreachingDolphin[] = [];
  private readonly butterflyGeo: THREE.BufferGeometry;
  private readonly butterflyMat: THREE.ShaderMaterial;
  private readonly butterflyMesh: THREE.InstancedMesh;
  private readonly butterflies: MeadowButterfly[] = [];
  private readonly lanternGeo: THREE.BufferGeometry;
  private readonly lanternMat: THREE.MeshBasicMaterial;
  private readonly lanternMesh: THREE.InstancedMesh;
  private readonly skyLanterns: TwilightSkyLantern[] = [];

  private readonly dummy = new THREE.Object3D();
  private readonly worldCenter = new THREE.Vector3(30, 8, 30);
  private worldHalf = 30;
  private waterLevel = 2.0;

  private weatherMode: WeatherModeId = "breeze_pollen";
  private wildlifeEnabled = true;
  private lowTier = false;
  private nightMoodActive = false;

  // Strictly monotonic CPU phase accumulators (never uTime * speed -> zero upward-rain bug!)
  private fallPhase = 0;
  private windPhaseX = 0;
  private windPhaseZ = 0;
  private currentFallSpeed = 1.2;
  private targetFallSpeed = 1.2;
  private readonly windVec = new THREE.Vector2(1.6, 0.7);
  private lightningCooldownSec = 6.5;
  private lightningFlash = 0;
  private disposed = false;

  private static readonly BIRD_COUNT = 8;
  private static readonly FISH_COUNT = 16;
  private static readonly MOTE_COUNT = 240;
  private static readonly MIST_COUNT = 10;
  private static readonly FIREFLY_COUNT = 18;
  private static readonly DOLPHIN_COUNT = 3;
  private static readonly BUTTERFLY_COUNT = 8;
  private static readonly SKY_LANTERN_COUNT = 6;

  public constructor() {
    this.group = new THREE.Group();
    this.group.name = "weather_and_wildlife_system";

    // 1. Sculpted Soaring Coastal Seabirds
    const birdGeo = buildSculptedSeabirdGeometry();
    const birdPhases = new Float32Array(WeatherAndWildlifeSystem.BIRD_COUNT);
    for (let i = 0; i < WeatherAndWildlifeSystem.BIRD_COUNT; i++) {
      birdPhases[i] = i * 1.37;
      this.birds.push({
        angle: (i / WeatherAndWildlifeSystem.BIRD_COUNT) * Math.PI * 2,
        radius: 18 + (i % 4) * 7.5,
        altitude: 16 + (i % 3) * 4.5,
        speed: 0.16 + (i % 3) * 0.045,
        flapFreq: 4.8 + (i % 3) * 0.6,
        flapPhase: i * 1.1,
        scale: 0.72 + (i % 3) * 0.16,
      });
    }
    birdGeo.setAttribute(
      "aBirdPhase",
      new THREE.InstancedBufferAttribute(birdPhases, 1),
    );
    this.birdMat = new THREE.ShaderMaterial({
      vertexShader: SEABIRD_VERTEX_SHADER,
      fragmentShader: SEABIRD_FRAGMENT_SHADER,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uBodyColor: { value: new THREE.Color(0xf4f0e8) },
        uTipColor: { value: new THREE.Color(0x3a485c) },
      },
    });
    this.birdMesh = new THREE.InstancedMesh(
      birdGeo,
      this.birdMat,
      WeatherAndWildlifeSystem.BIRD_COUNT,
    );
    this.birdMesh.name = "soaring_coastal_seabirds";
    this.birdMesh.frustumCulled = false;
    this.group.add(this.birdMesh);

    // 2. Shallow Turquoise Cove Reef Fish
    const fishGeo = buildSculptedFishGeometry();
    this.fishMat = new THREE.MeshBasicMaterial({
      color: 0x165e78,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    this.fishMesh = new THREE.InstancedMesh(
      fishGeo,
      this.fishMat,
      WeatherAndWildlifeSystem.FISH_COUNT,
    );
    this.fishMesh.name = "shallow_reef_fish_school";
    this.fishMesh.frustumCulled = false;
    for (let i = 0; i < WeatherAndWildlifeSystem.FISH_COUNT; i++) {
      this.fishes.push({
        angle: (i / WeatherAndWildlifeSystem.FISH_COUNT) * Math.PI * 2 + (i % 3) * 0.18,
        radius: 22 + (i % 5) * 3.4,
        depthOffset: -0.45 - (i % 3) * 0.18,
        speed: (i % 2 === 0 ? 1 : -1) * (0.11 + (i % 4) * 0.03),
        wigglePhase: i * 0.9,
        scale: 0.75 + (i % 3) * 0.25,
      });
    }
    this.group.add(this.fishMesh);

    // 3. Monotonic-Phase Dynamic Weather Motes / Rain Streaks / Snow / Embers
    this.weatherGeo = new THREE.OctahedronGeometry(0.11, 0);
    this.weatherMat = new THREE.MeshBasicMaterial({
      color: 0xffe8a6,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.weatherMat.userData.excludeFromGtao = true;
    this.weatherMesh = new THREE.InstancedMesh(
      this.weatherGeo,
      this.weatherMat,
      WeatherAndWildlifeSystem.MOTE_COUNT,
    );
    this.weatherMesh.name = "monotonic_weather_particles";
    this.weatherMesh.frustumCulled = false;

    let seed = 42421;
    const rand = (): number => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < WeatherAndWildlifeSystem.MOTE_COUNT; i++) {
      this.weatherMotes.push({
        x: (rand() - 0.5) * 2,
        y: rand(),
        z: (rand() - 0.5) * 2,
        seed: rand() * Math.PI * 2,
        scale: 0.65 + rand() * 0.85,
      });
    }
    this.group.add(this.weatherMesh);

    // 4. Soft Low-Altitude Valley & Coastal Cliff Mist Wisps (Ghibli atmospheric depth)
    this.mistTex = createSoftMistTexture();
    this.mistGeo = new THREE.PlaneGeometry(14, 14);
    this.mistGeo.rotateX(-Math.PI * 0.5);
    this.mistMat = new THREE.MeshBasicMaterial({
      map: this.mistTex,
      color: 0xe8f4ff,
      transparent: true,
      opacity: 0.11,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.mistMat.userData.excludeFromGtao = true;
    this.mistMesh = new THREE.InstancedMesh(
      this.mistGeo,
      this.mistMat,
      WeatherAndWildlifeSystem.MIST_COUNT,
    );
    this.mistMesh.name = "valley_mist_wisps";
    this.mistMesh.frustumCulled = false;
    this.mistMesh.renderOrder = 2;
    for (let i = 0; i < WeatherAndWildlifeSystem.MIST_COUNT; i++) {
      this.mistWisps.push({
        angle: (i / WeatherAndWildlifeSystem.MIST_COUNT) * Math.PI * 2 + (i % 3) * 0.27,
        radiusFrac: 0.24 + (i % 4) * 0.16,
        heightOffset: 1.4 + (i % 3) * 1.9,
        speed: (i % 2 === 0 ? 1 : -1) * (0.04 + (i % 3) * 0.015),
        scaleX: 0.95 + (i % 3) * 0.35,
        scaleZ: 0.72 + ((i + 1) % 3) * 0.28,
        phase: i * 1.23,
      });
    }
    this.group.add(this.mistMesh);

    // 5. Luminous Twinkling Island Meadow Fireflies (zero BoxGeometry; glowing golden/aurora motes)
    this.fireflyGeo = new THREE.OctahedronGeometry(0.11, 0);
    this.fireflyMat = new THREE.MeshBasicMaterial({
      color: 0xfde047,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.fireflyMat.userData.excludeFromGtao = true;
    this.fireflyMesh = new THREE.InstancedMesh(
      this.fireflyGeo,
      this.fireflyMat,
      WeatherAndWildlifeSystem.FIREFLY_COUNT,
    );
    this.fireflyMesh.name = "meadow_fireflies";
    this.fireflyMesh.frustumCulled = false;
    this.fireflyMesh.renderOrder = 3;
    for (let i = 0; i < WeatherAndWildlifeSystem.FIREFLY_COUNT; i++) {
      this.fireflies.push({
        angle: (i / WeatherAndWildlifeSystem.FIREFLY_COUNT) * Math.PI * 2 + (i % 5) * 0.21,
        radiusFrac: 0.22 + (i % 6) * 0.11,
        heightOffset: 2.2 + (i % 4) * 1.45,
        orbitSpeed: (i % 2 === 0 ? 1 : -1) * (0.06 + (i % 3) * 0.024),
        bobSpeed: 1.4 + (i % 4) * 0.42,
        twinklePhase: i * 1.73,
        scale: 0.72 + (i % 3) * 0.26,
      });
    }
    this.group.add(this.fireflyMesh);

    // 6. Periodic Breaching Coastal Dolphin Pod & Expanding Surf Splash Rings (zero BoxGeometry)
    this.dolphinGeo = buildSculptedDolphinGeometry();
    this.dolphinMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.34,
      metalness: 0.08,
    });
    this.dolphinMesh = new THREE.InstancedMesh(
      this.dolphinGeo,
      this.dolphinMat,
      WeatherAndWildlifeSystem.DOLPHIN_COUNT,
    );
    this.dolphinMesh.name = "breaching_coastal_dolphins";
    this.dolphinMesh.frustumCulled = false;

    this.splashRingGeo = new THREE.RingGeometry(0.55, 1.05, 18);
    this.splashRingGeo.rotateX(-Math.PI * 0.5);
    this.splashRingMat = new THREE.MeshBasicMaterial({
      color: 0xf0fcff,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.splashRingMat.userData.excludeFromGtao = true;
    this.splashRingMesh = new THREE.InstancedMesh(
      this.splashRingGeo,
      this.splashRingMat,
      WeatherAndWildlifeSystem.DOLPHIN_COUNT,
    );
    this.splashRingMesh.name = "dolphin_splash_rings";
    this.splashRingMesh.frustumCulled = false;
    this.splashRingMesh.renderOrder = 2;

    const dolphinSpecs: ReadonlyArray<BreachingDolphin> = [
      {
        angle: 0.92,
        radiusFrac: 1.24,
        orbitSpeed: 0.085,
        breachPeriod: 9.2,
        breachDuration: 2.35,
        breachPhase: 0.4,
        breachHeight: 2.55,
        scale: 1.08,
      },
      {
        angle: 1.05,
        radiusFrac: 1.32,
        orbitSpeed: 0.085,
        breachPeriod: 9.2,
        breachDuration: 2.35,
        breachPhase: 1.05,
        breachHeight: 2.25,
        scale: 0.92,
      },
      {
        angle: 4.18,
        radiusFrac: 1.28,
        orbitSpeed: -0.078,
        breachPeriod: 11.4,
        breachDuration: 2.5,
        breachPhase: 4.8,
        breachHeight: 2.7,
        scale: 1.14,
      },
    ];
    for (const sp of dolphinSpecs) {
      this.dolphins.push(sp);
    }
    this.group.add(this.dolphinMesh, this.splashRingMesh);

    // 7. Sunlit Painted Meadow Butterflies fluttering over flower ridges (zero BoxGeometry)
    this.butterflyGeo = buildSculptedButterflyGeometry();
    const flyPhases = new Float32Array(WeatherAndWildlifeSystem.BUTTERFLY_COUNT);
    const flyTints = new Float32Array(WeatherAndWildlifeSystem.BUTTERFLY_COUNT);
    for (let i = 0; i < WeatherAndWildlifeSystem.BUTTERFLY_COUNT; i++) {
      flyPhases[i] = i * 1.91;
      flyTints[i] = (i % 3) / 3 + 0.1;
      this.butterflies.push({
        angle: (i / WeatherAndWildlifeSystem.BUTTERFLY_COUNT) * Math.PI * 2 + (i % 3) * 0.31,
        radiusFrac: 0.2 + (i % 4) * 0.14,
        heightOffset: 2.4 + (i % 3) * 1.15,
        orbitSpeed: (i % 2 === 0 ? 1 : -1) * (0.12 + (i % 3) * 0.035),
        bobFreq: 2.3 + (i % 4) * 0.45,
        phase: i * 1.47,
        scale: 0.78 + (i % 3) * 0.16,
      });
    }
    this.butterflyGeo.setAttribute(
      "aFlyPhase",
      new THREE.InstancedBufferAttribute(flyPhases, 1),
    );
    this.butterflyGeo.setAttribute(
      "aFlyTint",
      new THREE.InstancedBufferAttribute(flyTints, 1),
    );
    this.butterflyMat = new THREE.ShaderMaterial({
      vertexShader: BUTTERFLY_VERTEX_SHADER,
      fragmentShader: BUTTERFLY_FRAGMENT_SHADER,
      side: THREE.DoubleSide,
      transparent: true,
      uniforms: {
        uTime: { value: 0 },
      },
    });
    this.butterflyMesh = new THREE.InstancedMesh(
      this.butterflyGeo,
      this.butterflyMat,
      WeatherAndWildlifeSystem.BUTTERFLY_COUNT,
    );
    this.butterflyMesh.name = "meadow_butterflies";
    this.butterflyMesh.frustumCulled = false;
    this.group.add(this.butterflyMesh);

    // 8. Drifting Warm Paper Sky-Lanterns for Starlit Twilight & Aurora Summit skies (zero BoxGeometry)
    this.lanternGeo = buildSculptedSkyLanternGeometry();
    this.lanternMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    this.lanternMat.userData.excludeFromGtao = true;
    this.lanternMesh = new THREE.InstancedMesh(
      this.lanternGeo,
      this.lanternMat,
      WeatherAndWildlifeSystem.SKY_LANTERN_COUNT,
    );
    this.lanternMesh.name = "twilight_sky_lanterns";
    this.lanternMesh.frustumCulled = false;
    this.lanternMesh.renderOrder = 3;
    for (let i = 0; i < WeatherAndWildlifeSystem.SKY_LANTERN_COUNT; i++) {
      this.skyLanterns.push({
        angle: (i / WeatherAndWildlifeSystem.SKY_LANTERN_COUNT) * Math.PI * 2 + 0.42,
        radiusFrac: 0.58 + (i % 3) * 0.24,
        riseSpeed: 0.022 + (i % 3) * 0.007,
        swayPhase: i * 1.63,
        scale: 0.95 + (i % 3) * 0.22,
      });
    }
    this.group.add(this.lanternMesh);

    this.applyWeatherStyle();
  }

  /** Sync world bounds so birds orbit outside cliff peaks and weather wraps smoothly around the island. */
  public configureBounds(
    centerX: number,
    centerY: number,
    centerZ: number,
    worldSpan: number,
  ): void {
    this.worldCenter.set(centerX, centerY, centerZ);
    this.worldHalf = Math.max(24, worldSpan * 0.5);
  }

  public setWaterLevel(level: number): void {
    if (Number.isFinite(level)) {
      this.waterLevel = level;
    }
  }

  public setWind(wx: number, wz: number): void {
    if (Number.isFinite(wx) && Number.isFinite(wz)) {
      this.windVec.set(clamp(wx, -15, 15), clamp(wz, -15, 15));
    }
  }

  public setWildlifeEnabled(enabled: boolean, isLowTier = false): void {
    this.wildlifeEnabled = Boolean(enabled);
    this.lowTier = Boolean(isLowTier);
    this.birdMesh.visible = this.wildlifeEnabled;
    this.fishMesh.visible = this.wildlifeEnabled && !this.lowTier;
    this.mistMesh.visible = !this.lowTier;
    this.syncFireflyVisibility();
  }

  public setNightMoodActive(active: boolean): void {
    this.nightMoodActive = Boolean(active);
    this.syncFireflyVisibility();
  }

  private syncFireflyVisibility(): void {
    const quietWeather =
      this.weatherMode !== "rain_squall" && this.weatherMode !== "alpine_snow";
    const visible = this.wildlifeEnabled && !this.lowTier && quietWeather;
    this.fireflyMesh.visible = visible;
    this.dolphinMesh.visible = visible;
    this.splashRingMesh.visible = visible;
    const sunnyMeadow =
      !this.nightMoodActive &&
      (this.weatherMode === "breeze_pollen" || this.weatherMode === "clear");
    this.butterflyMesh.visible =
      this.wildlifeEnabled && !this.lowTier && sunnyMeadow;
    const lanternSky =
      (this.nightMoodActive || this.weatherMode === "aurora_mist") &&
      this.weatherMode !== "rain_squall";
    this.lanternMesh.visible =
      this.wildlifeEnabled && !this.lowTier && lanternSky;
  }

  public setWeatherMode(mode: WeatherModeId): void {
    this.weatherMode = mode;
    this.applyWeatherStyle();
  }

  public getWeatherMode(): WeatherModeId {
    return this.weatherMode;
  }

  /** Harmonize soaring bird plumage and shallow reef fish hues with the active biome. */
  public setBiomeWildlifePalette(theme: ThemeId): void {
    const bodyU = this.birdMat.uniforms.uBodyColor;
    const tipU = this.birdMat.uniforms.uTipColor;
    switch (theme) {
      case "canyon_arch":
        // Sunscorch Red-Tail Canyon Hawks & bronze canyon cove fish
        if (bodyU?.value instanceof THREE.Color) bodyU.value.setHex(0xb45309);
        if (tipU?.value instanceof THREE.Color) tipU.value.setHex(0x451a03);
        this.fishMat.color.setHex(0x2d6b68);
        break;
      case "twin_pillars":
        // Sanctuary Azure Sea-Swallows & bright turquoise reef fish
        if (bodyU?.value instanceof THREE.Color) bodyU.value.setHex(0xe0f2fe);
        if (tipU?.value instanceof THREE.Color) tipU.value.setHex(0x0284c7);
        this.fishMat.color.setHex(0x0e7490);
        break;
      case "mountain_spine":
        // Alpine Ivory Gyrfalcons & arctic silver char
        if (bodyU?.value instanceof THREE.Color) bodyU.value.setHex(0xf8fafc);
        if (tipU?.value instanceof THREE.Color) tipU.value.setHex(0x64748b);
        this.fishMat.color.setHex(0x3b6e8c);
        break;
      case "emerald_spire":
      default:
        // Coastal Ivory Gulls & emerald reef shoals
        if (bodyU?.value instanceof THREE.Color) bodyU.value.setHex(0xf4f0e8);
        if (tipU?.value instanceof THREE.Color) tipU.value.setHex(0x3a485c);
        this.fishMat.color.setHex(0x165e78);
        break;
    }
  }

  /** Choose the natural default ambient weather for a biome when no campaign weather override is active. */
  public setDefaultForTheme(theme: ThemeId): void {
    this.setBiomeWildlifePalette(theme);
    switch (theme) {
      case "canyon_arch":
        this.setWeatherMode("heat_embers");
        break;
      case "mountain_spine":
        this.setWeatherMode("alpine_snow");
        break;
      case "twin_pillars":
        this.setWeatherMode("breeze_pollen");
        break;
      case "emerald_spire":
      default:
        this.setWeatherMode("breeze_pollen");
        break;
    }
  }

  /** Subtle slow stormfront sky flash envelope (`[0, 1]`, strictly capped <= 0.35 Hz for comfort). */
  public getLightningFlash(): number {
    return this.lightningFlash;
  }

  /** Return monotonic phase counters for deterministic verification tests. */
  public getPhaseSnapshot(): {
    fallPhase: number;
    windPhaseX: number;
    windPhaseZ: number;
    mode: WeatherModeId;
  } {
    return {
      fallPhase: this.fallPhase,
      windPhaseX: this.windPhaseX,
      windPhaseZ: this.windPhaseZ,
      mode: this.weatherMode,
    };
  }

  private applyWeatherStyle(): void {
    switch (this.weatherMode) {
      case "rain_squall":
        this.targetFallSpeed = 19.5;
        this.weatherMat.color.setHex(0xbde2ff);
        this.weatherMat.opacity = 0.42;
        this.mistMat.color.setHex(0xa8c2d8);
        this.mistMat.opacity = 0.15;
        break;
      case "alpine_snow":
        this.targetFallSpeed = 3.2;
        this.weatherMat.color.setHex(0xeef7ff);
        this.weatherMat.opacity = 0.58;
        this.mistMat.color.setHex(0xd8ecff);
        this.mistMat.opacity = 0.14;
        break;
      case "heat_embers":
        this.targetFallSpeed = -1.6;
        this.weatherMat.color.setHex(0xffb454);
        this.weatherMat.opacity = 0.52;
        this.mistMat.color.setHex(0xf6c99b);
        this.mistMat.opacity = 0.11;
        break;
      case "aurora_mist":
        this.targetFallSpeed = -0.9;
        this.weatherMat.color.setHex(0x64f5d6);
        this.weatherMat.opacity = 0.46;
        this.mistMat.color.setHex(0x88f2e0);
        this.mistMat.opacity = 0.16;
        break;
      case "clear":
        this.targetFallSpeed = 0.45;
        this.weatherMat.color.setHex(0xfff1c9);
        this.weatherMat.opacity = 0.24;
        this.mistMat.color.setHex(0xf2f7ff);
        this.mistMat.opacity = 0.08;
        break;
      case "breeze_pollen":
      default:
        this.targetFallSpeed = 0.65;
        this.weatherMat.color.setHex(0xffe9a6);
        this.weatherMat.opacity = 0.38;
        this.mistMat.color.setHex(0xeaf5ff);
        this.mistMat.opacity = 0.1;
        break;
    }
    if (this.weatherMode === "aurora_mist") {
      this.fireflyMat.color.setHex(0x6ee7b7);
    } else if (this.weatherMode === "heat_embers") {
      this.fireflyMat.color.setHex(0xfdba74);
    } else {
      this.fireflyMat.color.setHex(0xfef08a);
    }
    this.syncFireflyVisibility();
  }

  /** Advance monotonic weather phases and ambient wildlife without per-frame allocations. */
  public update(dtSec: number, elapsedSec: number): void {
    if (this.disposed) return;
    const safeDt = Number.isFinite(dtSec) ? clamp(dtSec, 0, 0.1) : 0.016;
    const safeElapsed = Number.isFinite(elapsedSec) ? elapsedSec : 0;

    // Smooth fall speed transition + strictly monotonic phase integration (zero reversal!)
    const blend = 1 - Math.exp(-safeDt * 2.2);
    this.currentFallSpeed += (this.targetFallSpeed - this.currentFallSpeed) * blend;
    const boxH = 34;
    const boxSpan = Math.max(46, this.worldHalf * 1.9);

    this.fallPhase = ((this.fallPhase + this.currentFallSpeed * safeDt) % boxH + boxH) % boxH;
    const windSpeedMult = this.weatherMode === "rain_squall" ? 2.4 : 1.15;
    this.windPhaseX =
      ((this.windPhaseX + this.windVec.x * windSpeedMult * safeDt) % boxSpan + boxSpan) %
      boxSpan;
    this.windPhaseZ =
      ((this.windPhaseZ + this.windVec.y * windSpeedMult * safeDt) % boxSpan + boxSpan) %
      boxSpan;

    // Gentle non-strobing sheet lightning flash in rain_squall (min 5.5s interval)
    if (this.weatherMode === "rain_squall") {
      this.lightningCooldownSec -= safeDt;
      if (this.lightningCooldownSec <= 0) {
        this.lightningFlash = 0.65;
        this.lightningCooldownSec = 6.2 + ((Math.sin(safeElapsed * 1.9) + 1) * 2.8);
      }
      this.lightningFlash = Math.max(0, this.lightningFlash - safeDt * 2.6);
    } else {
      this.lightningFlash = 0;
    }

    // Update weather motes
    const activeMotes = this.lowTier
      ? Math.min(80, WeatherAndWildlifeSystem.MOTE_COUNT)
      : WeatherAndWildlifeSystem.MOTE_COUNT;
    const isRain = this.weatherMode === "rain_squall";
    const isSnow = this.weatherMode === "alpine_snow";
    const tiltX = isRain ? clamp(this.windVec.x * 0.055, -0.35, 0.35) : 0;
    const tiltZ = isRain ? clamp(this.windVec.y * 0.055, -0.35, 0.35) : 0;

    for (let i = 0; i < WeatherAndWildlifeSystem.MOTE_COUNT; i++) {
      if (i >= activeMotes) {
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.weatherMesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }
      const m = this.weatherMotes[i];
      if (!m) continue;
      const rawX = (m.x * 0.5 + 0.5) * boxSpan + this.windPhaseX;
      const rawZ = (m.z * 0.5 + 0.5) * boxSpan + this.windPhaseZ;
      const wx = this.worldCenter.x + (rawX % boxSpan) - boxSpan * 0.5;
      const wz = this.worldCenter.z + (rawZ % boxSpan) - boxSpan * 0.5;
      const flutterX = isRain ? 0 : Math.sin(safeElapsed * 1.4 + m.seed) * 0.75;
      const flutterZ = isRain ? 0 : Math.cos(safeElapsed * 1.2 + m.seed * 1.3) * 0.75;
      const rawY = ((m.y * boxH - this.fallPhase) % boxH + boxH) % boxH;
      const wy = this.waterLevel + 0.6 + rawY;

      this.dummy.position.set(wx + flutterX, wy, wz + flutterZ);
      if (isRain) {
        this.dummy.rotation.set(tiltZ, 0, -tiltX);
        this.dummy.scale.set(0.22 * m.scale, 6.2 * m.scale, 0.22 * m.scale);
      } else if (isSnow) {
        this.dummy.rotation.set(safeElapsed + m.seed, safeElapsed * 0.7, 0);
        this.dummy.scale.setScalar(0.85 * m.scale);
      } else {
        const twinkle =
          0.65 + 0.48 * (0.5 + 0.5 * Math.sin(safeElapsed * 3.4 + m.seed * 3.1));
        const isAuroraOrEmber =
          this.weatherMode === "aurora_mist" || this.weatherMode === "heat_embers";
        if (isAuroraOrEmber) {
          this.dummy.position.x += Math.sin(safeElapsed * 1.9 + m.seed * 2.0) * 0.45;
          this.dummy.position.z += Math.cos(safeElapsed * 1.7 + m.seed * 1.8) * 0.45;
        }
        this.dummy.rotation.set(
          safeElapsed * 0.5 + m.seed,
          safeElapsed * 0.9 + m.seed,
          0,
        );
        this.dummy.scale.setScalar(
          (isAuroraOrEmber ? 0.88 : 0.74) * m.scale * twinkle,
        );
      }
      this.dummy.updateMatrix();
      this.weatherMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.weatherMesh.instanceMatrix.needsUpdate = true;

    // Update soaring seabirds
    if (this.birdMesh.visible) {
      const birdTime = this.birdMat.uniforms.uTime;
      if (birdTime) {
        birdTime.value = safeElapsed;
      }
      const radiusScale = Math.max(0.85, this.worldHalf / 30);
      for (let i = 0; i < this.birds.length; i++) {
        const b = this.birds[i];
        if (!b) continue;
        const theta = b.angle + safeElapsed * b.speed;
        const r = b.radius * radiusScale;
        const px = this.worldCenter.x + Math.cos(theta) * r;
        const pz = this.worldCenter.z + Math.sin(theta) * r;
        const py =
          this.worldCenter.y +
          b.altitude +
          Math.sin(safeElapsed * 0.7 + b.flapPhase) * 1.6;
        // Tangent heading around circular thermal orbit
        const headingYaw = Math.atan2(-Math.sin(theta), Math.cos(theta)) + Math.PI * 0.5;
        this.dummy.position.set(px, py, pz);
        this.dummy.rotation.set(0.06, headingYaw, 0.22);
        this.dummy.scale.setScalar(b.scale * Math.min(1.45, radiusScale));
        this.dummy.updateMatrix();
        this.birdMesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.birdMesh.instanceMatrix.needsUpdate = true;
    }

    // Update shallow reef fish silhouettes
    if (this.fishMesh.visible) {
      const radiusScale = Math.max(0.9, this.worldHalf / 30);
      for (let i = 0; i < this.fishes.length; i++) {
        const f = this.fishes[i];
        if (!f) continue;
        const theta = f.angle + safeElapsed * f.speed;
        const r = f.radius * radiusScale;
        const px = this.worldCenter.x + Math.cos(theta) * r;
        const pz = this.worldCenter.z + Math.sin(theta) * r;
        const py = this.waterLevel + f.depthOffset;
        const dirSign = f.speed >= 0 ? 1 : -1;
        const yaw =
          Math.atan2(Math.cos(theta) * dirSign, -Math.sin(theta) * dirSign) +
          Math.sin(safeElapsed * 5.0 + f.wigglePhase) * 0.14;
        this.dummy.position.set(px, py, pz);
        this.dummy.rotation.set(0, yaw, 0);
        this.dummy.scale.setScalar(f.scale);
        this.dummy.updateMatrix();
        this.fishMesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.fishMesh.instanceMatrix.needsUpdate = true;
    }

    // Update lazy low-altitude valley & cliffside mist wisps
    if (this.mistMesh.visible) {
      const spanScale = Math.max(0.85, this.worldHalf / 30);
      for (let i = 0; i < this.mistWisps.length; i++) {
        const w = this.mistWisps[i];
        if (!w) continue;
        const theta = w.angle + safeElapsed * w.speed;
        const r = this.worldHalf * w.radiusFrac;
        const mx = this.worldCenter.x + Math.cos(theta) * r;
        const mz = this.worldCenter.z + Math.sin(theta) * r;
        const my =
          this.waterLevel +
          w.heightOffset +
          Math.sin(safeElapsed * 0.45 + w.phase) * 0.55;
        const breathe = 0.92 + 0.12 * Math.sin(safeElapsed * 0.65 + w.phase * 1.4);
        this.dummy.position.set(mx, my, mz);
        this.dummy.rotation.set(0, theta * 0.5 + w.phase, 0);
        this.dummy.scale.set(
          w.scaleX * spanScale * breathe,
          1,
          w.scaleZ * spanScale * breathe,
        );
        this.dummy.updateMatrix();
        this.mistMesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.mistMesh.instanceMatrix.needsUpdate = true;
    }

    // Update luminous twinkling island meadow fireflies
    if (this.fireflyMesh.visible) {
      for (let i = 0; i < this.fireflies.length; i++) {
        const ff = this.fireflies[i];
        if (!ff) continue;
        const theta = ff.angle + safeElapsed * ff.orbitSpeed;
        const r = this.worldHalf * ff.radiusFrac;
        const fx =
          this.worldCenter.x +
          Math.cos(theta) * r +
          Math.sin(safeElapsed * 1.1 + ff.twinklePhase) * 1.15;
        const fz =
          this.worldCenter.z +
          Math.sin(theta) * r +
          Math.cos(safeElapsed * 0.95 + ff.twinklePhase) * 1.15;
        const fy =
          this.worldCenter.y +
          ff.heightOffset +
          Math.sin(safeElapsed * ff.bobSpeed + ff.twinklePhase) * 0.85;
        const pulse =
          0.35 + 0.75 * Math.pow(0.5 + 0.5 * Math.sin(safeElapsed * 2.9 + ff.twinklePhase), 2);
        this.dummy.position.set(fx, fy, fz);
        this.dummy.rotation.set(safeElapsed + ff.twinklePhase, safeElapsed * 1.4, 0);
        this.dummy.scale.setScalar(ff.scale * pulse);
        this.dummy.updateMatrix();
        this.fireflyMesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.fireflyMesh.instanceMatrix.needsUpdate = true;
    }
    // Update periodic breaching coastal dolphins & expanding surf splash rings
    if (this.dolphinMesh.visible) {
      const spanScale = Math.max(0.95, this.worldHalf / 30);
      for (let i = 0; i < this.dolphins.length; i++) {
        const d = this.dolphins[i];
        if (!d) continue;
        const cycleT =
          (((safeElapsed + d.breachPhase) % d.breachPeriod) + d.breachPeriod) %
          d.breachPeriod;
        const theta = d.angle + safeElapsed * d.orbitSpeed;
        const r = this.worldHalf * d.radiusFrac;
        const dirSign = d.orbitSpeed >= 0 ? 1 : -1;
        const tangentX = -Math.sin(theta) * dirSign;
        const tangentZ = Math.cos(theta) * dirSign;
        const yaw = Math.atan2(tangentX, tangentZ);
        const dx = this.worldCenter.x + Math.cos(theta) * r;
        const dz = this.worldCenter.z + Math.sin(theta) * r;

        if (cycleT <= d.breachDuration) {
          const u = cycleT / d.breachDuration; // 0..1 across full airborne leap
          const arcY = Math.sin(u * Math.PI) * d.breachHeight - 0.35;
          const dyDu = Math.cos(u * Math.PI) * Math.PI * d.breachHeight;
          // Nose tilts upward on launch (u < 0.5) and plunges cleanly downward on re-entry (u > 0.5)
          const pitch = -Math.atan2(dyDu, 6.2);
          const bank = Math.sin(u * Math.PI) * 0.14 * dirSign;
          this.dummy.position.set(dx, this.waterLevel + arcY, dz);
          this.dummy.rotation.set(pitch, yaw, bank, "YXZ");
          this.dummy.scale.setScalar(d.scale * Math.min(1.35, spanScale));
          this.dummy.updateMatrix();
          this.dolphinMesh.setMatrixAt(i, this.dummy.matrix);

          // Expanding surf splash ring right after breach exit & at dive entry
          const exitSplash = u < 0.32 ? u / 0.32 : -1;
          const entrySplash = u > 0.72 ? (u - 0.72) / 0.28 : -1;
          const splashT = exitSplash >= 0 ? exitSplash : entrySplash;
          if (splashT >= 0) {
            const ringScale = (0.75 + splashT * 1.95) * d.scale;
            this.dummy.position.set(dx, this.waterLevel + 0.08, dz);
            this.dummy.rotation.set(0, yaw, 0);
            this.dummy.scale.set(ringScale, 1, ringScale);
            this.dummy.updateMatrix();
            this.splashRingMesh.setMatrixAt(i, this.dummy.matrix);
          } else {
            this.dummy.scale.set(0, 0, 0);
            this.dummy.updateMatrix();
            this.splashRingMesh.setMatrixAt(i, this.dummy.matrix);
          }
        } else {
          // Submerged cruising between leaps (zero scale avoids peeking through wave troughs)
          this.dummy.scale.set(0, 0, 0);
          this.dummy.updateMatrix();
          this.dolphinMesh.setMatrixAt(i, this.dummy.matrix);

          const trailT = (cycleT - d.breachDuration) / 1.1;
          if (trailT >= 0 && trailT < 1) {
            const ringScale = (1.65 + trailT * 1.65) * d.scale;
            this.dummy.position.set(dx, this.waterLevel + 0.08, dz);
            this.dummy.rotation.set(0, yaw, 0);
            this.dummy.scale.set(ringScale, 1, ringScale);
            this.dummy.updateMatrix();
            this.splashRingMesh.setMatrixAt(i, this.dummy.matrix);
          } else {
            this.dummy.scale.set(0, 0, 0);
            this.dummy.updateMatrix();
            this.splashRingMesh.setMatrixAt(i, this.dummy.matrix);
          }
        }
      }
      this.dolphinMesh.instanceMatrix.needsUpdate = true;
      this.splashRingMesh.instanceMatrix.needsUpdate = true;
    }

    // Update sunlit painted meadow butterflies fluttering delicately over wildflower ridges
    if (this.butterflyMesh.visible) {
      const flyTime = this.butterflyMat.uniforms.uTime;
      if (flyTime) {
        flyTime.value = safeElapsed;
      }
      for (let i = 0; i < this.butterflies.length; i++) {
        const bf = this.butterflies[i];
        if (!bf) continue;
        const theta = bf.angle + safeElapsed * bf.orbitSpeed;
        const r = this.worldHalf * bf.radiusFrac;
        const dirSign = bf.orbitSpeed >= 0 ? 1 : -1;
        const bx =
          this.worldCenter.x +
          Math.cos(theta) * r +
          Math.sin(safeElapsed * 1.8 + bf.phase) * 0.9;
        const bz =
          this.worldCenter.z +
          Math.sin(theta) * r +
          Math.cos(safeElapsed * 1.5 + bf.phase) * 0.9;
        const by =
          this.worldCenter.y +
          bf.heightOffset +
          Math.sin(safeElapsed * bf.bobFreq + bf.phase) * 0.65;
        const yaw = Math.atan2(
          -Math.sin(theta) * dirSign,
          Math.cos(theta) * dirSign,
        );
        this.dummy.position.set(bx, by, bz);
        this.dummy.rotation.set(
          Math.sin(safeElapsed * 3.1 + bf.phase) * 0.14,
          yaw,
          Math.cos(safeElapsed * 2.4 + bf.phase) * 0.18,
        );
        this.dummy.scale.setScalar(bf.scale);
        this.dummy.updateMatrix();
        this.butterflyMesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.butterflyMesh.instanceMatrix.needsUpdate = true;
    }

    // Update warm drifting sky-lanterns floating slowly skyward across twilight & aurora horizons
    if (this.lanternMesh.visible) {
      const spanScale = Math.max(1.0, this.worldHalf / 30);
      for (let i = 0; i < this.skyLanterns.length; i++) {
        const lt = this.skyLanterns[i];
        if (!lt) continue;
        const cyc = (safeElapsed * lt.riseSpeed + i / this.skyLanterns.length) % 1;
        const theta = lt.angle + safeElapsed * 0.032;
        const r = this.worldHalf * lt.radiusFrac;
        const lx =
          this.worldCenter.x +
          Math.cos(theta) * r +
          Math.sin(safeElapsed * 0.65 + lt.swayPhase) * 1.4;
        const lz =
          this.worldCenter.z +
          Math.sin(theta) * r +
          Math.cos(safeElapsed * 0.58 + lt.swayPhase) * 1.4;
        const ly = this.waterLevel + 7.5 + cyc * 24.0;
        const fade = Math.sin(cyc * Math.PI);
        const flicker = 0.92 + 0.1 * Math.sin(safeElapsed * 4.4 + lt.swayPhase * 2.1);
        this.dummy.position.set(lx, ly, lz);
        this.dummy.rotation.set(
          Math.sin(safeElapsed * 0.9 + lt.swayPhase) * 0.08,
          safeElapsed * 0.3 + lt.swayPhase,
          Math.cos(safeElapsed * 0.8 + lt.swayPhase) * 0.08,
        );
        this.dummy.scale.setScalar(
          Math.max(0.001, lt.scale * spanScale * fade * flicker),
        );
        this.dummy.updateMatrix();
        this.lanternMesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.lanternMesh.instanceMatrix.needsUpdate = true;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.birdMesh.geometry.dispose();
    this.birdMat.dispose();
    this.fishMesh.geometry.dispose();
    this.fishMat.dispose();
    this.weatherGeo.dispose();
    this.weatherMat.dispose();
    this.mistGeo.dispose();
    this.mistMat.dispose();
    this.mistTex.dispose();
    this.fireflyGeo.dispose();
    this.fireflyMat.dispose();
    this.dolphinGeo.dispose();
    this.dolphinMat.dispose();
    this.splashRingGeo.dispose();
    this.splashRingMat.dispose();
    this.butterflyGeo.dispose();
    this.butterflyMat.dispose();
    this.lanternGeo.dispose();
    this.lanternMat.dispose();
    this.group.clear();
  }
}
