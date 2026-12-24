import * as THREE from "three";
import { clamp } from "@critter/shared";
import { disposeObjectTree } from "./vfxShared.js";

/** All 5 interactive comedic background vignettes playing periodically in the surrounding archipelago. */
export type BackgroundGagKind =
  | "sea_monster_chomp"
  | "whale_buoy_launch"
  | "blimp_barrel_drop"
  | "ship_broadside_wheelie"
  | "kraken_fish_toss";

export const BACKGROUND_GAG_KINDS: readonly BackgroundGagKind[] = [
  "sea_monster_chomp",
  "whale_buoy_launch",
  "blimp_barrel_drop",
  "ship_broadside_wheelie",
  "kraken_fish_toss",
] as const;

export interface GagVesselTarget {
  readonly group: THREE.Group;
  readonly sailMesh: THREE.Mesh;
}

export interface GagAirshipTarget {
  readonly group: THREE.Group;
}

export interface GagBuoyTarget {
  readonly group: THREE.Group;
}

export interface BackgroundGagWorldContext {
  readonly waterLevel: number;
  readonly worldHalf: number;
  readonly vessels: readonly GagVesselTarget[];
  readonly airships: readonly GagAirshipTarget[];
  readonly buoys: readonly GagBuoyTarget[];
}

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function makeOpaqueMat(
  color: number,
  roughness = 0.72,
  metalness = 0.08,
  emissive = 0x000000,
  emissiveIntensity = 0,
): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    roughness,
    metalness,
    ...(emissive !== 0 ? { emissive, emissiveIntensity } : {}),
  });
}

function makeTranslucentMat(
  color: number,
  opacity: number,
  doubleSide = true,
): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
    ...(doubleSide ? { side: THREE.DoubleSide } : {}),
  });
  mat.userData.excludeFromGtao = true;
  return mat;
}

/**
 * Periodic humorous interactive background vignettes playing in the ocean & sky
 * surrounding the combat island (zero BoxGeometry, zero per-frame allocations):
 * 1. Googly-eyed sea monster surfaces & swallows a patrolling boat (then burps bubbles as it pops back up)
 * 2. Playful cartoon whale breaches beside a harbor buoy & spouts a geyser launching it sky-high
 * 3. Courier blimp sputters smoke rings & drops an oversized parachuting barrel chased by cheeky gulls
 * 4. Horizon ships fire a tiny arcing cannonball; target skiff pops a wheelie & hoists a tiny white flag
 * 5. Giant playful kraken tentacles wave from the shoals & juggle a gleaming leaping fish
 */
export class BackgroundGagsSystem {
  public readonly group = new THREE.Group();

  private activeGag: BackgroundGagKind | null = null;
  private gagAgeSec = 0;
  private gagDurationSec = 7.5;
  private cooldownSec = 4.5;
  private nextGagCursor = 0;
  private targetIdxA = 0;
  private targetIdxB = 1;
  private krakenAngle = 1.15;
  private enabled = true;

  private readonly scratchPosA = new THREE.Vector3();
  private readonly scratchPosB = new THREE.Vector3();

  // 1. Sea Monster Ship-Chomp assembly
  private readonly monsterRoot = new THREE.Group();
  private readonly monsterNeckPivot = new THREE.Group();
  private readonly monsterJawPivot = new THREE.Group();
  private readonly monsterSplashRing: THREE.Mesh;
  private readonly monsterSplashMat: THREE.MeshBasicMaterial;
  private readonly monsterBurpBubbles: THREE.Mesh[] = [];
  private readonly monsterCrate: THREE.Mesh;

  // 2. Whale Buoy-Launch assembly
  private readonly whaleRoot = new THREE.Group();
  private readonly whaleBodyPivot = new THREE.Group();
  private readonly whaleSpoutMesh: THREE.Mesh;
  private readonly whaleSpoutMat: THREE.MeshBasicMaterial;
  private readonly whaleSplashRing: THREE.Mesh;
  private readonly whaleSplashMat: THREE.MeshBasicMaterial;

  // 3. Blimp Parachute Barrel & Cheeky Gulls assembly
  private readonly barrelRoot = new THREE.Group();
  private readonly barrelDropPivot = new THREE.Group();
  private readonly barrelChuteGroup = new THREE.Group();
  private readonly barrelSmokeRings: THREE.Mesh[] = [];
  private readonly barrelSmokeMats: THREE.MeshBasicMaterial[] = [];
  private readonly barrelGulls: THREE.Group[] = [];
  private readonly barrelSplashRing: THREE.Mesh;
  private readonly barrelSplashMat: THREE.MeshBasicMaterial;
  private readonly barrelDropOrigin = new THREE.Vector3();

  // 4. Rival Ships Tiny Broadside & White Flag assembly
  private readonly broadsideRoot = new THREE.Group();
  private readonly cannonballMesh: THREE.Mesh;
  private readonly muzzlePuffMesh: THREE.Mesh;
  private readonly muzzlePuffMat: THREE.MeshBasicMaterial;
  private readonly whiteFlagGroup = new THREE.Group();
  private readonly whiteFlagCloth: THREE.Mesh;
  private readonly broadsideOrigin = new THREE.Vector3();
  private readonly broadsideTarget = new THREE.Vector3();

  // 5. Playful Kraken Tentacles & Fish Toss assembly
  private readonly krakenRoot = new THREE.Group();
  private readonly krakenTentacles: THREE.Group[] = [];
  private readonly krakenFish = new THREE.Group();
  private readonly krakenSplashRing: THREE.Mesh;
  private readonly krakenSplashMat: THREE.MeshBasicMaterial;

  public constructor() {
    this.group.name = "background_comedy_gags";

    // --- 1. Build Googly-Eyed Sea Monster ---
    this.monsterRoot.name = "gag_sea_monster";
    this.monsterRoot.visible = false;
    const serpentMat = makeOpaqueMat(0x16a388, 0.56, 0.08);
    const bellyMat = makeOpaqueMat(0xa7f3d0, 0.68, 0.04);
    const ridgeMat = makeOpaqueMat(0xf59e0b, 0.52, 0.14);
    const eyeWhiteMat = makeOpaqueMat(0xf8fafc, 0.25, 0.02);
    const pupilMat = makeOpaqueMat(0x111827, 0.15, 0.1);
    const crownGoldMat = makeOpaqueMat(0xfbbf24, 0.34, 0.78);

    const neckCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -2.4, -0.8),
      new THREE.Vector3(0, 0.4, -0.35),
      new THREE.Vector3(0, 2.6, 0.15),
      new THREE.Vector3(0, 4.15, 0.55),
    ]);
    const neckMesh = new THREE.Mesh(
      new THREE.TubeGeometry(neckCurve, 18, 0.82, 12, false),
      serpentMat,
    );
    this.monsterNeckPivot.add(neckMesh);

    const bellyCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -1.8, -0.1),
      new THREE.Vector3(0, 0.8, 0.35),
      new THREE.Vector3(0, 3.0, 0.82),
    ]);
    const bellyMesh = new THREE.Mesh(
      new THREE.TubeGeometry(bellyCurve, 12, 0.46, 10, false),
      bellyMat,
    );
    this.monsterNeckPivot.add(bellyMesh);

    // Dorsal frill fins along the serpent neck
    const frillGeo = new THREE.ConeGeometry(0.32, 0.92, 6);
    for (let i = 0; i < 4; i++) {
      const frill = new THREE.Mesh(frillGeo, ridgeMat);
      frill.position.set(0, 0.8 + i * 0.88, -0.68 + i * 0.14);
      frill.rotation.x = -0.95;
      this.monsterNeckPivot.add(frill);
    }

    // Upper snout & dome head
    const headDome = new THREE.Mesh(new THREE.SphereGeometry(1.12, 14, 12), serpentMat);
    headDome.position.set(0, 4.35, 0.88);
    headDome.scale.set(1.05, 0.84, 1.38);
    this.monsterNeckPivot.add(headDome);

    // Tiny jaunty brass crown perched atop its head
    const crownBand = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.34, 0.34, 8), crownGoldMat);
    crownBand.position.set(0, 5.25, 0.62);
    crownBand.rotation.z = -0.18;
    this.monsterNeckPivot.add(crownBand);

    // Giant comedic googly eyes
    const eyeGeo = new THREE.SphereGeometry(0.34, 10, 8);
    const pupilGeo = new THREE.SphereGeometry(0.16, 8, 6);
    for (const side of [-1, 1] as const) {
      const eye = new THREE.Mesh(eyeGeo, eyeWhiteMat);
      eye.position.set(side * 0.62, 4.85, 1.35);
      const pupil = new THREE.Mesh(pupilGeo, pupilMat);
      // Slightly cross-eyed for instant charm
      pupil.position.set(side * 0.54, 4.88, 1.65);
      this.monsterNeckPivot.add(eye, pupil);
    }

    // Hinged lower jaw with rounded cartoon teeth
    this.monsterJawPivot.position.set(0, 3.85, 0.68);
    const lowerJaw = new THREE.Mesh(new THREE.SphereGeometry(0.96, 12, 10), bellyMat);
    lowerJaw.position.set(0, -0.25, 0.72);
    lowerJaw.scale.set(0.95, 0.42, 1.25);
    this.monsterJawPivot.add(lowerJaw);
    const toothGeo = new THREE.ConeGeometry(0.12, 0.28, 6);
    for (let t = -2; t <= 2; t++) {
      const tooth = new THREE.Mesh(toothGeo, eyeWhiteMat);
      tooth.position.set(t * 0.26, 0.04, 1.48 - Math.abs(t) * 0.14);
      this.monsterJawPivot.add(tooth);
    }
    this.monsterNeckPivot.add(this.monsterJawPivot);
    this.monsterRoot.add(this.monsterNeckPivot);

    // Comedic floating barrel/crate popped out during the chomp
    const crateMat = makeOpaqueMat(0x9a6434, 0.82, 0.06);
    this.monsterCrate = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.56, 0.95, 10), crateMat);
    this.monsterCrate.visible = false;
    this.monsterRoot.add(this.monsterCrate);

    // Rising burp bubbles
    const bubbleGeo = new THREE.SphereGeometry(0.36, 10, 8);
    const bubbleMat = makeTranslucentMat(0xcffafe, 0.65, false);
    for (let i = 0; i < 4; i++) {
      const b = new THREE.Mesh(bubbleGeo, bubbleMat);
      b.visible = false;
      this.monsterRoot.add(b);
      this.monsterBurpBubbles.push(b);
    }

    this.monsterSplashMat = makeTranslucentMat(0xeef8fc, 0.72);
    this.monsterSplashRing = new THREE.Mesh(
      new THREE.RingGeometry(1.4, 3.2, 24),
      this.monsterSplashMat,
    );
    this.monsterSplashRing.rotation.x = -Math.PI * 0.5;
    this.monsterSplashRing.position.y = 0.08;
    this.monsterRoot.add(this.monsterSplashRing);
    this.group.add(this.monsterRoot);

    // --- 2. Build Playful Breaching Whale ---
    this.whaleRoot.name = "gag_whale_buoy";
    this.whaleRoot.visible = false;
    const whaleBodyMat = makeOpaqueMat(0x285580, 0.48, 0.1);
    const whaleBellyMat = makeOpaqueMat(0xdbeafe, 0.62, 0.05);
    const whalePts = [
      new THREE.Vector2(0.01, -3.4),
      new THREE.Vector2(0.45, -2.5),
      new THREE.Vector2(1.15, -1.2),
      new THREE.Vector2(1.72, 0.3),
      new THREE.Vector2(1.65, 1.8),
      new THREE.Vector2(1.15, 2.75),
      new THREE.Vector2(0.01, 3.05),
    ];
    const whaleGeo = new THREE.LatheGeometry(whalePts, 16);
    whaleGeo.rotateX(Math.PI * 0.5);
    const whaleMesh = new THREE.Mesh(whaleGeo, whaleBodyMat);
    whaleMesh.scale.set(1.0, 0.88, 1.0);
    this.whaleBodyPivot.add(whaleMesh);

    const whaleBelly = new THREE.Mesh(new THREE.SphereGeometry(1.32, 12, 10), whaleBellyMat);
    whaleBelly.position.set(0, -0.45, 0.8);
    whaleBelly.scale.set(0.95, 0.68, 1.45);
    this.whaleBodyPivot.add(whaleBelly);

    // Tail flukes & side flippers (zero BoxGeometry)
    const flukeGeo = new THREE.ConeGeometry(0.95, 1.6, 6);
    flukeGeo.scale(1.0, 1.0, 0.22);
    for (const side of [-1, 1] as const) {
      const fluke = new THREE.Mesh(flukeGeo, whaleBodyMat);
      fluke.position.set(side * 0.85, 0.05, -3.25);
      fluke.rotation.z = side * -1.15;
      fluke.rotation.x = 0.2;
      this.whaleBodyPivot.add(fluke);

      const flipper = new THREE.Mesh(new THREE.SphereGeometry(0.65, 10, 8), whaleBodyMat);
      flipper.position.set(side * 1.55, -0.45, 0.75);
      flipper.scale.set(1.3, 0.24, 0.72);
      flipper.rotation.z = side * -0.42;
      this.whaleBodyPivot.add(flipper);

      const wEye = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), eyeWhiteMat);
      wEye.position.set(side * 1.32, 0.18, 1.95);
      const wPupil = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), pupilMat);
      wPupil.position.set(side * 1.46, 0.2, 2.02);
      this.whaleBodyPivot.add(wEye, wPupil);
    }
    this.whaleRoot.add(this.whaleBodyPivot);

    this.whaleSpoutMat = makeTranslucentMat(0xbef8ff, 0.78);
    const spoutGeo = new THREE.CylinderGeometry(0.72, 0.2, 1.0, 12, 1, true);
    spoutGeo.translate(0, 0.5, 0);
    this.whaleSpoutMesh = new THREE.Mesh(spoutGeo, this.whaleSpoutMat);
    this.whaleSpoutMesh.visible = false;
    this.whaleRoot.add(this.whaleSpoutMesh);

    this.whaleSplashMat = makeTranslucentMat(0xeef8fc, 0.72);
    this.whaleSplashRing = new THREE.Mesh(
      new THREE.RingGeometry(1.5, 3.6, 24),
      this.whaleSplashMat,
    );
    this.whaleSplashRing.rotation.x = -Math.PI * 0.5;
    this.whaleSplashRing.position.y = 0.08;
    this.whaleRoot.add(this.whaleSplashRing);
    this.group.add(this.whaleRoot);

    // --- 3. Build Blimp Parachute Barrel & Cheeky Gulls ---
    this.barrelRoot.name = "gag_blimp_barrel";
    this.barrelRoot.visible = false;
    const barrelBodyMat = makeOpaqueMat(0x8c562b, 0.84, 0.06);
    const barrelBandMat = makeOpaqueMat(0xd4a14e, 0.38, 0.78);
    const chuteMat = makeOpaqueMat(0xf43f5e, 0.72, 0.04);
    const chuteTrimMat = makeOpaqueMat(0xfef3c7, 0.74, 0.04);

    const dropBarrel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.75, 0.82, 1.55, 14),
      barrelBodyMat,
    );
    const bRimA = new THREE.Mesh(new THREE.TorusGeometry(0.8, 0.07, 6, 16), barrelBandMat);
    bRimA.rotation.x = Math.PI * 0.5;
    bRimA.position.y = 0.45;
    const bRimB = new THREE.Mesh(new THREE.TorusGeometry(0.82, 0.07, 6, 16), barrelBandMat);
    bRimB.rotation.x = Math.PI * 0.5;
    bRimB.position.y = -0.45;
    this.barrelDropPivot.add(dropBarrel, bRimA, bRimB);

    const canopyPts = [
      new THREE.Vector2(2.15, 0.0),
      new THREE.Vector2(2.0, 0.75),
      new THREE.Vector2(1.45, 1.38),
      new THREE.Vector2(0.7, 1.72),
      new THREE.Vector2(0.01, 1.82),
    ];
    const canopyMesh = new THREE.Mesh(
      new THREE.LatheGeometry(canopyPts, 16),
      chuteMat,
    );
    canopyMesh.material.side = THREE.DoubleSide;
    canopyMesh.position.y = 2.15;
    const canopyTrim = new THREE.Mesh(
      new THREE.TorusGeometry(2.12, 0.1, 6, 18),
      chuteTrimMat,
    );
    canopyTrim.rotation.x = Math.PI * 0.5;
    canopyTrim.position.y = 2.15;
    this.barrelChuteGroup.add(canopyMesh, canopyTrim);
    const ropeGeo = new THREE.CylinderGeometry(0.03, 0.03, 2.25, 5);
    const ropeMat = makeOpaqueMat(0xe7e0d0, 0.9, 0.0);
    for (let r = 0; r < 4; r++) {
      const a = (r / 4) * Math.PI * 2;
      const rope = new THREE.Mesh(ropeGeo, ropeMat);
      rope.position.set(Math.cos(a) * 1.1, 1.25, Math.sin(a) * 1.1);
      rope.rotation.z = Math.cos(a) * 0.45;
      rope.rotation.x = -Math.sin(a) * 0.45;
      this.barrelChuteGroup.add(rope);
    }
    this.barrelDropPivot.add(this.barrelChuteGroup);
    this.barrelRoot.add(this.barrelDropPivot);

    // 3 sputtering airship smoke rings
    const puffGeo = new THREE.TorusGeometry(0.85, 0.24, 8, 16);
    for (let i = 0; i < 3; i++) {
      const smMat = makeTranslucentMat(0x52525b, 0.65);
      const ring = new THREE.Mesh(puffGeo, smMat);
      ring.visible = false;
      this.barrelRoot.add(ring);
      this.barrelSmokeRings.push(ring);
      this.barrelSmokeMats.push(smMat);
    }

    // 2 cheeky circling seagulls
    const gullBodyMat = makeOpaqueMat(0xf8fafc, 0.72, 0.04);
    const gullBeakMat = makeOpaqueMat(0xf59e0b, 0.5, 0.08);
    for (let g = 0; g < 2; g++) {
      const gull = new THREE.Group();
      const body = new THREE.Mesh(new THREE.SphereGeometry(0.32, 8, 6), gullBodyMat);
      body.scale.set(0.75, 0.75, 1.6);
      const beak = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.34, 6), gullBeakMat);
      beak.rotation.x = Math.PI * 0.5;
      beak.position.z = 0.55;
      const wingGeo = new THREE.ConeGeometry(0.24, 1.05, 5);
      wingGeo.scale(1.0, 1.0, 0.22);
      const wL = new THREE.Mesh(wingGeo, gullBodyMat);
      wL.name = "wing_l";
      wL.position.set(-0.48, 0.05, 0);
      wL.rotation.z = Math.PI * 0.45;
      const wR = new THREE.Mesh(wingGeo, gullBodyMat);
      wR.name = "wing_r";
      wR.position.set(0.48, 0.05, 0);
      wR.rotation.z = -Math.PI * 0.45;
      gull.add(body, beak, wL, wR);
      this.barrelRoot.add(gull);
      this.barrelGulls.push(gull);
    }

    this.barrelSplashMat = makeTranslucentMat(0xeef8fc, 0.72);
    this.barrelSplashRing = new THREE.Mesh(
      new THREE.RingGeometry(0.9, 2.5, 20),
      this.barrelSplashMat,
    );
    this.barrelSplashRing.rotation.x = -Math.PI * 0.5;
    this.barrelSplashRing.visible = false;
    this.barrelRoot.add(this.barrelSplashRing);
    this.group.add(this.barrelRoot);

    // --- 4. Build Rival Ships Tiny Broadside & White Surrender Flag ---
    this.broadsideRoot.name = "gag_ship_broadside";
    this.broadsideRoot.visible = false;
    this.cannonballMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.52, 12, 10),
      makeOpaqueMat(0x272a34, 0.35, 0.85),
    );
    this.cannonballMesh.visible = false;
    this.muzzlePuffMat = makeTranslucentMat(0xf4f0e8, 0.75);
    this.muzzlePuffMesh = new THREE.Mesh(
      new THREE.TorusGeometry(0.9, 0.32, 8, 16),
      this.muzzlePuffMat,
    );
    this.muzzlePuffMesh.visible = false;

    this.whiteFlagGroup.visible = false;
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.06, 0.07, 4.2, 6),
      makeOpaqueMat(0x9a6434, 0.8, 0.08),
    );
    pole.position.y = 2.1;
    const flagGeo = new THREE.PlaneGeometry(2.1, 1.25, 4, 1);
    flagGeo.translate(1.05, 0, 0);
    const flagMat = makeOpaqueMat(0xf8fafc, 0.78, 0.02);
    flagMat.side = THREE.DoubleSide;
    this.whiteFlagCloth = new THREE.Mesh(flagGeo, flagMat);
    this.whiteFlagCloth.position.set(0, 3.5, 0);
    this.whiteFlagGroup.add(pole, this.whiteFlagCloth);

    this.broadsideRoot.add(
      this.cannonballMesh,
      this.muzzlePuffMesh,
      this.whiteFlagGroup,
    );
    this.group.add(this.broadsideRoot);

    // --- 5. Build Playful Kraken Tentacles & Leaping Fish ---
    this.krakenRoot.name = "gag_kraken_fish";
    this.krakenRoot.visible = false;
    const tentacleMat = makeOpaqueMat(0xa21caf, 0.52, 0.08);
    const suckerMat = makeOpaqueMat(0xf5d0fe, 0.65, 0.04);
    const tentacleConfigs: ReadonlyArray<readonly [number, number, number]> = [
      [-2.1, -0.8, -0.35],
      [0.0, 0.6, 0.0],
      [2.2, -0.5, 0.35],
    ];
    for (let i = 0; i < tentacleConfigs.length; i++) {
      const cfg = tentacleConfigs[i];
      if (!cfg) continue;
      const tGroup = new THREE.Group();
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, -1.8, 0),
        new THREE.Vector3(0.25, 1.0, 0.2),
        new THREE.Vector3(-0.35, 3.2, -0.15),
        new THREE.Vector3(0.45, 4.9, 0.35),
        new THREE.Vector3(0.12, 5.55, 0.62),
      ]);
      const tube = new THREE.Mesh(
        new THREE.TubeGeometry(curve, 18, i === 1 ? 0.42 : 0.34, 10, false),
        tentacleMat,
      );
      tGroup.add(tube);
      const suckerGeo = new THREE.SphereGeometry(0.15, 6, 6);
      for (let s = 1; s <= 5; s++) {
        const pt = curve.getPoint(s / 6);
        const sucker = new THREE.Mesh(suckerGeo, suckerMat);
        sucker.position.set(pt.x + 0.18, pt.y, pt.z + 0.24);
        tGroup.add(sucker);
      }
      tGroup.position.set(cfg[0], 0, cfg[1]);
      tGroup.rotation.y = cfg[2];
      this.krakenRoot.add(tGroup);
      this.krakenTentacles.push(tGroup);
    }

    // Gleaming golden-silver tossed fish
    const fishPts = [
      new THREE.Vector2(0.01, -0.95),
      new THREE.Vector2(0.24, -0.55),
      new THREE.Vector2(0.42, 0.0),
      new THREE.Vector2(0.32, 0.58),
      new THREE.Vector2(0.01, 0.92),
    ];
    const fishGeo = new THREE.LatheGeometry(fishPts, 12);
    fishGeo.rotateX(Math.PI * 0.5);
    const fishBody = new THREE.Mesh(
      fishGeo,
      makeOpaqueMat(0xfbbf24, 0.28, 0.72, 0x78350f, 0.2),
    );
    fishBody.scale.set(0.52, 1.0, 1.0);
    const fishTail = new THREE.Mesh(
      new THREE.ConeGeometry(0.36, 0.55, 5),
      makeOpaqueMat(0xf97316, 0.42, 0.3),
    );
    fishTail.rotation.x = Math.PI * 0.5;
    fishTail.scale.set(0.26, 1.0, 1.0);
    fishTail.position.z = -1.05;
    this.krakenFish.add(fishBody, fishTail);
    this.krakenRoot.add(this.krakenFish);

    this.krakenSplashMat = makeTranslucentMat(0xeef8fc, 0.72);
    this.krakenSplashRing = new THREE.Mesh(
      new THREE.RingGeometry(1.8, 4.2, 24),
      this.krakenSplashMat,
    );
    this.krakenSplashRing.rotation.x = -Math.PI * 0.5;
    this.krakenSplashRing.position.y = 0.08;
    this.krakenRoot.add(this.krakenSplashRing);
    this.group.add(this.krakenRoot);
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = Boolean(enabled);
    this.group.visible = this.enabled;
    if (!this.enabled) {
      this.hideAll();
      this.activeGag = null;
    }
  }

  public getActiveGagKind(): BackgroundGagKind | null {
    return this.activeGag;
  }

  /** Deterministically start a specific vignette (used both by the scheduler and automated visual QA). */
  public triggerGag(
    kind: BackgroundGagKind,
    ctx: BackgroundGagWorldContext,
  ): void {
    this.hideAll();
    this.activeGag = kind;
    this.gagAgeSec = 0;

    switch (kind) {
      case "sea_monster_chomp":
        this.gagDurationSec = 7.6;
        this.targetIdxA =
          ctx.vessels.length > 0 ? this.nextGagCursor % ctx.vessels.length : 0;
        this.monsterRoot.visible = true;
        break;
      case "whale_buoy_launch":
        this.gagDurationSec = 6.8;
        this.targetIdxA =
          ctx.buoys.length > 0 ? this.nextGagCursor % ctx.buoys.length : 0;
        this.whaleRoot.visible = true;
        break;
      case "blimp_barrel_drop": {
        this.gagDurationSec = 8.4;
        this.targetIdxA =
          ctx.airships.length > 0 ? this.nextGagCursor % ctx.airships.length : 0;
        const ship = ctx.airships[this.targetIdxA];
        if (ship) {
          this.barrelDropOrigin.copy(ship.group.position);
        } else {
          this.barrelDropOrigin.set(ctx.worldHalf + 24, 28, 0);
        }
        this.barrelRoot.visible = true;
        break;
      }
      case "ship_broadside_wheelie": {
        this.gagDurationSec = 7.2;
        this.targetIdxA =
          ctx.vessels.length > 0 ? this.nextGagCursor % ctx.vessels.length : 0;
        this.targetIdxB =
          ctx.vessels.length > 1
            ? (this.targetIdxA + 1) % ctx.vessels.length
            : this.targetIdxA;
        const vesselA = ctx.vessels[this.targetIdxA];
        if (vesselA) {
          this.broadsideOrigin.copy(vesselA.group.position);
        } else {
          this.broadsideOrigin.set(ctx.worldHalf + 20, ctx.waterLevel, 10);
        }
        const vesselB = ctx.vessels[this.targetIdxB];
        if (vesselB) {
          this.broadsideTarget.copy(vesselB.group.position);
        } else {
          this.broadsideTarget.set(ctx.worldHalf + 20, ctx.waterLevel, -12);
        }
        this.broadsideRoot.visible = true;
        break;
      }
      case "kraken_fish_toss":
        this.gagDurationSec = 7.4;
        this.krakenAngle = (this.krakenAngle + 1.85) % (Math.PI * 2);
        this.krakenRoot.visible = true;
        break;
    }
  }

  /** Advance active vignette or cadence timer; called right after vessels/airships/buoys update. */
  public update(
    dtSec: number,
    elapsedSec: number,
    ctx: BackgroundGagWorldContext,
  ): void {
    if (!this.enabled) {
      return;
    }
    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.1)) : 0;
    if (safeDt <= 0) {
      return;
    }

    if (!this.activeGag) {
      this.cooldownSec -= safeDt;
      if (this.cooldownSec <= 0) {
        const chosen =
          BACKGROUND_GAG_KINDS[this.nextGagCursor % BACKGROUND_GAG_KINDS.length] ??
          "sea_monster_chomp";
        this.nextGagCursor += 1;
        this.triggerGag(chosen, ctx);
      }
      return;
    }

    this.gagAgeSec += safeDt;
    const t = clamp(this.gagAgeSec / Math.max(0.1, this.gagDurationSec), 0, 1);

    switch (this.activeGag) {
      case "sea_monster_chomp":
        this.updateSeaMonsterChomp(t, elapsedSec, ctx);
        break;
      case "whale_buoy_launch":
        this.updateWhaleBuoyLaunch(t, elapsedSec, ctx);
        break;
      case "blimp_barrel_drop":
        this.updateBlimpBarrelDrop(t, elapsedSec, ctx);
        break;
      case "ship_broadside_wheelie":
        this.updateShipBroadsideWheelie(t, elapsedSec, ctx);
        break;
      case "kraken_fish_toss":
        this.updateKrakenFishToss(t, elapsedSec, ctx);
        break;
    }

    if (this.gagAgeSec >= this.gagDurationSec) {
      this.hideAll();
      this.activeGag = null;
      this.cooldownSec = 9.5 + (this.nextGagCursor % 3) * 2.5;
    }
  }

  private updateSeaMonsterChomp(
    t: number,
    elapsedSec: number,
    ctx: BackgroundGagWorldContext,
  ): void {
    const vessel = ctx.vessels[this.targetIdxA];
    const anchorPos = vessel
      ? this.scratchPosA.copy(vessel.group.position)
      : this.scratchPosA.set(ctx.worldHalf + 22, ctx.waterLevel, 10);

    // Position monster right beside the target patrolling ship
    const yaw = vessel ? vessel.group.rotation.y : 0;
    const sideX = Math.cos(yaw);
    const sideZ = -Math.sin(yaw);
    this.monsterRoot.position.set(
      anchorPos.x + sideX * 3.4,
      ctx.waterLevel,
      anchorPos.z + sideZ * 3.4,
    );
    this.monsterRoot.rotation.y = Math.atan2(
      anchorPos.x - this.monsterRoot.position.x,
      anchorPos.z - this.monsterRoot.position.z,
    );

    // Phase 0..0.24 rise -> 0.24..0.52 open jaw & swallow boat -> 0.52..0.76 chew & burp -> 0.76..1.0 submerge & boat pops up!
    const rise =
      t < 0.22
        ? smoothstep01(t / 0.22)
        : t > 0.76
          ? 1 - smoothstep01((t - 0.76) / 0.24)
          : 1;
    this.monsterNeckPivot.position.y = -5.6 + rise * 5.6;

    const lunge =
      t >= 0.22 && t <= 0.54
        ? Math.sin(((t - 0.22) / 0.32) * Math.PI)
        : 0;
    this.monsterNeckPivot.rotation.x = lunge * 0.52 + Math.sin(elapsedSec * 4.5) * 0.05;
    this.monsterNeckPivot.rotation.z = Math.sin(elapsedSec * 3.2) * 0.08;

    const jawOpen =
      t >= 0.2 && t <= 0.48
        ? Math.sin(((t - 0.2) / 0.28) * Math.PI) * 0.85
        : t > 0.52 && t < 0.72
          ? Math.abs(Math.sin(elapsedSec * 11.0)) * 0.28
          : 0.06;
    this.monsterJawPivot.rotation.x = jawOpen;

    // Interactive boat swallow & cartoonish springy pop-back!
    if (vessel) {
      if (t >= 0.36 && t < 0.8) {
        const subT = clamp((t - 0.36) / 0.14, 0, 1);
        vessel.group.position.y -= smoothstep01(subT) * 5.2;
        vessel.group.rotation.x += smoothstep01(subT) * 0.75;
      } else if (t >= 0.8) {
        const popT = clamp((t - 0.8) / 0.2, 0, 1);
        const overshoot = Math.sin(popT * Math.PI) * 1.45;
        vessel.group.position.y += -(1 - smoothstep01(popT)) * 4.8 + overshoot;
        vessel.group.rotation.z += Math.sin(popT * Math.PI * 3) * 0.32 * (1 - popT);
      }
    }

    // Floating wooden barrel tossed out during chomp
    if (t >= 0.36 && t <= 0.86) {
      const ct = (t - 0.36) / 0.5;
      this.monsterCrate.visible = true;
      this.monsterCrate.position.set(
        -1.2 - ct * 2.4,
        Math.max(0.25, Math.sin(ct * Math.PI * 1.15) * 3.2),
        2.6 + ct * 1.2,
      );
      this.monsterCrate.rotation.set(ct * 8.0, ct * 4.0, ct * 6.0);
    } else {
      this.monsterCrate.visible = false;
    }

    // Happy burp bubbles after swallowing!
    const burping = t >= 0.54 && t <= 0.82;
    for (let i = 0; i < this.monsterBurpBubbles.length; i++) {
      const b = this.monsterBurpBubbles[i];
      if (!b) continue;
      b.visible = burping;
      if (burping) {
        const bt = clamp((t - 0.54 - i * 0.04) / 0.22, 0, 1);
        b.position.set(
          Math.sin(i * 2.1 + bt * 5) * 0.85,
          4.4 + bt * 4.6,
          1.8 + bt * 1.5,
        );
        const s = 0.4 + Math.sin(bt * Math.PI) * (0.95 + i * 0.16);
        b.scale.setScalar(Math.max(0.01, s));
      }
    }

    const splashScale = 0.75 + Math.sin(t * Math.PI) * 1.15 + lunge * 0.45;
    this.monsterSplashRing.scale.setScalar(splashScale);
    this.monsterSplashMat.opacity = Math.sin(t * Math.PI) * 0.72;
  }

  private updateWhaleBuoyLaunch(
    t: number,
    elapsedSec: number,
    ctx: BackgroundGagWorldContext,
  ): void {
    const buoy = ctx.buoys[this.targetIdxA];
    const pos = buoy
      ? this.scratchPosA.copy(buoy.group.position)
      : this.scratchPosA.set(ctx.worldHalf + 15, ctx.waterLevel, -8);

    this.whaleRoot.position.set(pos.x, ctx.waterLevel, pos.z);
    this.whaleRoot.rotation.y = Math.atan2(-pos.x, -pos.z) + 0.5;

    // Breach arc right beside the buoy
    const breach = Math.sin(t * Math.PI);
    this.whaleBodyPivot.position.set(
      2.6 * Math.cos(t * Math.PI * 0.6),
      -3.8 + breach * 5.2,
      -2.2 + t * 4.6,
    );
    this.whaleBodyPivot.rotation.x = -0.78 + t * 1.56;
    this.whaleBodyPivot.rotation.z = Math.sin(elapsedSec * 5.0) * 0.08;

    // Water geyser spout shooting straight under the buoy (t: 0.25..0.62)
    const spouting = t >= 0.22 && t <= 0.65;
    this.whaleSpoutMesh.visible = spouting;
    if (spouting) {
      const st = (t - 0.22) / 0.43;
      const geyserH = Math.sin(st * Math.PI) * 8.6;
      this.whaleSpoutMesh.position.set(0, 0.05, 0);
      this.whaleSpoutMesh.scale.set(1.0 + st * 0.5, Math.max(0.1, geyserH), 1.0 + st * 0.5);
      this.whaleSpoutMat.opacity = Math.sin(st * Math.PI) * 0.78;
    }

    // Launch the real coastal buoy sky-high spinning comically!
    if (buoy && t >= 0.24 && t <= 0.86) {
      const lt = (t - 0.24) / 0.62;
      const height = Math.sin(lt * Math.PI) * 9.2;
      buoy.group.position.y += height;
      buoy.group.rotation.x += lt * Math.PI * 4.0;
      buoy.group.rotation.z += lt * Math.PI * 3.0;
    }

    const rScale = 0.8 + breach * 1.4;
    this.whaleSplashRing.scale.setScalar(rScale);
    this.whaleSplashMat.opacity = breach * 0.75;
  }

  private updateBlimpBarrelDrop(
    t: number,
    elapsedSec: number,
    ctx: BackgroundGagWorldContext,
  ): void {
    const airship = ctx.airships[this.targetIdxA];
    if (airship && t < 0.25) {
      this.barrelDropOrigin.copy(airship.group.position);
      // Make the courier airship comically sputter & rock!
      const sputter = Math.sin((t / 0.25) * Math.PI);
      airship.group.rotation.z += Math.sin(elapsedSec * 16.0) * 0.14 * sputter;
      airship.group.rotation.x += 0.12 * sputter;
    }

    // 3 sputtering soot smoke rings puffing out of the blimp
    for (let i = 0; i < this.barrelSmokeRings.length; i++) {
      const ring = this.barrelSmokeRings[i];
      const mat = this.barrelSmokeMats[i];
      if (!ring || !mat) continue;
      const rt = (t - i * 0.06) / 0.34;
      if (rt > 0 && rt < 1) {
        ring.visible = true;
        ring.position.set(
          this.barrelDropOrigin.x + (i - 1) * 1.2,
          this.barrelDropOrigin.y - 1.4 + rt * 3.8,
          this.barrelDropOrigin.z + rt * 2.4,
        );
        ring.scale.setScalar(0.6 + rt * 2.6);
        mat.opacity = (1 - rt) * 0.62;
      } else {
        ring.visible = false;
      }
    }

    // Parachuting barrel drifts down from airship to ocean splash!
    const dropT = clamp((t - 0.1) / 0.76, 0, 1);
    const startY = Math.max(ctx.waterLevel + 16, this.barrelDropOrigin.y - 2.6);
    const curY = startY + (ctx.waterLevel - startY) * (dropT * 0.88 + dropT * dropT * 0.12);
    const swayX = Math.sin(dropT * Math.PI * 4.5) * 2.6 * (1 - dropT * 0.65);
    const swayZ = Math.cos(dropT * Math.PI * 3.5) * 1.8 * (1 - dropT * 0.65);
    const bx = this.barrelDropOrigin.x + swayX;
    const bz = this.barrelDropOrigin.z + swayZ;

    this.barrelDropPivot.visible = t >= 0.1 && t < 0.94;
    this.barrelDropPivot.position.set(bx, curY, bz);
    this.barrelDropPivot.rotation.z = Math.cos(dropT * Math.PI * 4.5) * 0.28;
    const chuteOpen = smoothstep01(clamp((dropT - 0.04) / 0.14, 0, 1));
    this.barrelChuteGroup.scale.setScalar(dropT >= 0.98 ? 0.01 : Math.max(0.05, chuteOpen));

    // 2 cheeky gulls circling the swinging barrel
    for (let g = 0; g < this.barrelGulls.length; g++) {
      const gull = this.barrelGulls[g];
      if (!gull) continue;
      gull.visible = this.barrelDropPivot.visible;
      const ga = elapsedSec * 3.2 + g * Math.PI;
      const gr = 3.2 + g * 0.9;
      gull.position.set(
        bx + Math.cos(ga) * gr,
        curY + 1.8 + Math.sin(elapsedSec * 4.0 + g) * 0.75,
        bz + Math.sin(ga) * gr,
      );
      gull.rotation.y = -ga;
      const flap = Math.sin(elapsedSec * 14.0 + g * 2.0) * 0.45;
      const wL = gull.getObjectByName("wing_l");
      const wR = gull.getObjectByName("wing_r");
      if (wL) wL.rotation.z = Math.PI * 0.45 + flap;
      if (wR) wR.rotation.z = -Math.PI * 0.45 - flap;
    }

    // Ocean plop splash ring when barrel hits the waves
    const splashing = t >= 0.84;
    this.barrelSplashRing.visible = splashing;
    if (splashing) {
      const spT = clamp((t - 0.84) / 0.16, 0, 1);
      this.barrelSplashRing.position.set(bx, ctx.waterLevel + 0.08, bz);
      this.barrelSplashRing.scale.setScalar(0.8 + spT * 2.8);
      this.barrelSplashMat.opacity = (1 - spT) * 0.76;
    }
  }

  private updateShipBroadsideWheelie(
    t: number,
    elapsedSec: number,
    ctx: BackgroundGagWorldContext,
  ): void {
    const shooter = ctx.vessels[this.targetIdxA];
    const victim = ctx.vessels[this.targetIdxB];
    if (shooter && t < 0.12) {
      this.broadsideOrigin.copy(shooter.group.position);
    }
    if (victim) {
      this.broadsideTarget.copy(victim.group.position);
    }

    // Muzzle smoke ring at shooter ship (t: 0..0.28)
    if (t < 0.28) {
      const mt = t / 0.28;
      this.muzzlePuffMesh.visible = true;
      this.muzzlePuffMesh.position.set(
        this.broadsideOrigin.x,
        this.broadsideOrigin.y + 1.8 + mt * 2.2,
        this.broadsideOrigin.z,
      );
      this.muzzlePuffMesh.scale.setScalar(0.6 + mt * 2.4);
      this.muzzlePuffMat.opacity = (1 - mt) * 0.78;
    } else {
      this.muzzlePuffMesh.visible = false;
    }

    // Comical slow high-arc cannonball (t: 0..0.42)
    if (t <= 0.42) {
      const ft = t / 0.42;
      this.cannonballMesh.visible = true;
      const cx =
        this.broadsideOrigin.x + (this.broadsideTarget.x - this.broadsideOrigin.x) * ft;
      const cz =
        this.broadsideOrigin.z + (this.broadsideTarget.z - this.broadsideOrigin.z) * ft;
      const cy =
        ctx.waterLevel + 1.6 + Math.sin(ft * Math.PI) * 14.5;
      this.cannonballMesh.position.set(cx, cy, cz);
    } else {
      this.cannonballMesh.visible = false;
    }

    // Victim ship pops a dramatic recoil wheelie & raises a tiny white surrender flag!
    if (t >= 0.42) {
      const rt = clamp((t - 0.42) / 0.58, 0, 1);
      const wheelie = Math.sin(clamp(rt / 0.55, 0, 1) * Math.PI);
      if (victim) {
        victim.group.position.y += wheelie * 2.2;
        victim.group.rotation.x -= wheelie * 0.68;
        victim.group.rotation.z += Math.sin(elapsedSec * 14.0) * 0.22 * (1 - rt);
        victim.sailMesh.scale.set(1.0, 1.0, 1.0 + wheelie * 0.45);
      }
      this.whiteFlagGroup.visible = rt > 0.12 && rt < 0.94;
      const flagRise = smoothstep01(clamp((rt - 0.12) / 0.16, 0, 1));
      const flagDrop = 1 - smoothstep01(clamp((rt - 0.82) / 0.12, 0, 1));
      this.whiteFlagGroup.position.set(
        this.broadsideTarget.x,
        this.broadsideTarget.y + 1.2 + flagRise * 1.4,
        this.broadsideTarget.z,
      );
      this.whiteFlagGroup.scale.setScalar(Math.max(0.01, flagRise * flagDrop));
      this.whiteFlagCloth.rotation.y = Math.sin(elapsedSec * 11.0) * 0.36;
    } else {
      this.whiteFlagGroup.visible = false;
    }
  }

  private updateKrakenFishToss(
    t: number,
    elapsedSec: number,
    ctx: BackgroundGagWorldContext,
  ): void {
    const r = ctx.worldHalf + 15.5;
    this.krakenRoot.position.set(
      Math.cos(this.krakenAngle) * r,
      ctx.waterLevel,
      Math.sin(this.krakenAngle) * r,
    );
    this.krakenRoot.rotation.y = Math.atan2(
      -this.krakenRoot.position.x,
      -this.krakenRoot.position.z,
    );

    const rise =
      t < 0.2
        ? smoothstep01(t / 0.2)
        : t > 0.78
          ? 1 - smoothstep01((t - 0.78) / 0.22)
          : 1;

    for (let i = 0; i < this.krakenTentacles.length; i++) {
      const tent = this.krakenTentacles[i];
      if (!tent) continue;
      tent.position.y = -4.8 + rise * 4.6;
      tent.rotation.z =
        Math.sin(elapsedSec * 3.8 + i * 1.4) * 0.28 + (i - 1) * 0.18;
      tent.rotation.x = Math.cos(elapsedSec * 2.9 + i * 1.1) * 0.18;
    }

    // Center tentacle juggles & tosses a gleaming golden fish in a playful high arc!
    const tossT = clamp((t - 0.2) / 0.56, 0, 1);
    this.krakenFish.visible = t >= 0.18 && t <= 0.8;
    if (this.krakenFish.visible) {
      const arcY = 4.2 + Math.sin(tossT * Math.PI) * 6.8;
      const arcX = Math.sin(tossT * Math.PI * 2) * 1.4;
      this.krakenFish.position.set(arcX, arcY, 0.8);
      this.krakenFish.rotation.set(tossT * Math.PI * 4, elapsedSec * 2.0, Math.sin(elapsedSec * 18) * 0.25);
    }

    const spScale = 0.85 + rise * 0.95;
    this.krakenSplashRing.scale.setScalar(spScale);
    this.krakenSplashMat.opacity = rise * 0.68;
  }

  private hideAll(): void {
    this.monsterRoot.visible = false;
    this.whaleRoot.visible = false;
    this.barrelRoot.visible = false;
    this.broadsideRoot.visible = false;
    this.krakenRoot.visible = false;
  }

  public dispose(): void {
    this.hideAll();
    this.activeGag = null;
    disposeObjectTree(this.group);
    this.group.clear();
  }
}
