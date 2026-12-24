import * as THREE from "three";
import { emitInstanceFromPool, emitSpriteFromPool } from "./vfxPools.js";
import type { InstancedParticlePool, SpriteParticlePool } from "./vfxShared.js";

const UP_Y = new THREE.Vector3(0, 1, 0);

export interface FuseWickAssembly {
  flameSprite: THREE.Sprite;
  flameCoreSprite: THREE.Sprite;
}

function buildFuseWickAssembly(
  parent: THREE.Group,
  glowTexture: THREE.Texture,
  cfg: {
    prefix: string;
    wickPts: readonly THREE.Vector3[];
    wickRadius: number;
    tipLocal: THREE.Vector3;
    emberRadius: number;
    flameScale: readonly [number, number];
    coreScale: readonly [number, number];
    flameName: string;
    coreName: string;
  },
): FuseWickAssembly {
  const wickCurve = new THREE.CatmullRomCurve3(cfg.wickPts.map((p) => p.clone()));
  const wickMesh = new THREE.Mesh(
    new THREE.TubeGeometry(wickCurve, 12, cfg.wickRadius, 6, false),
    new THREE.MeshStandardMaterial({
      color: 0xa38255,
      roughness: 0.9,
      metalness: 0.0,
    }),
  );
  wickMesh.name = `${cfg.prefix}_wick`;
  parent.add(wickMesh);

  const wickEmber = new THREE.Mesh(
    new THREE.SphereGeometry(cfg.emberRadius, 8, 6),
    new THREE.MeshStandardMaterial({
      color: 0xff6b1a,
      emissive: 0xff4500,
      emissiveIntensity: 1.9,
      roughness: 0.2,
    }),
  );
  wickEmber.name = `${cfg.prefix}_ember`;
  wickEmber.position.copy(cfg.tipLocal);
  parent.add(wickEmber);

  const flameSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture,
      color: 0xff9922,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  flameSprite.name = cfg.flameName;
  flameSprite.position.set(cfg.tipLocal.x, cfg.tipLocal.y + 0.02, cfg.tipLocal.z);
  flameSprite.scale.set(cfg.flameScale[0], cfg.flameScale[1], 1);
  parent.add(flameSprite);

  const flameCoreSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture,
      color: 0xfde047,
      transparent: true,
      opacity: 0.98,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  flameCoreSprite.name = cfg.coreName;
  flameCoreSprite.position.copy(flameSprite.position);
  flameCoreSprite.scale.set(cfg.coreScale[0], cfg.coreScale[1], 1);
  parent.add(flameCoreSprite);

  return { flameSprite, flameCoreSprite };
}

export function createOrbProjectileVisual(glowTexture: THREE.Texture): {
  group: THREE.Group;
  coreMat: THREE.MeshStandardMaterial;
  ringMat: THREE.MeshBasicMaterial;
  halo: THREE.Sprite;
} {
  const group = new THREE.Group();
  group.name = "vfx_projectile";
  group.visible = false;

  const coreMat = new THREE.MeshStandardMaterial({
    color: 0xebb048,
    emissive: 0xff8c24,
    emissiveIntensity: 1.35,
    roughness: 0.2,
    metalness: 0.0,
  });
  const projCore = new THREE.Mesh(new THREE.SphereGeometry(0.22, 14, 12), coreMat);

  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xfff0c2,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  });
  const projRing = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.036, 8, 20), ringMat);

  const projHaloMat = new THREE.SpriteMaterial({
    map: glowTexture,
    color: 0xffb347,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const halo = new THREE.Sprite(projHaloMat);
  halo.name = "vfx_projectile_halo";
  halo.scale.set(1.55, 1.55, 1);

  group.add(projCore, projRing, halo);
  return { group, coreMat, ringMat, halo };
}

export function createBombVisual(
  glowTexture: THREE.Texture,
  wickTipLocal: THREE.Vector3,
): {
  group: THREE.Group;
  flameSprite: THREE.Sprite;
  flameCoreSprite: THREE.Sprite;
} {
  const group = new THREE.Group();
  group.name = "vfx_projectile_bomb";

  const ironBody = new THREE.Mesh(
    new THREE.SphereGeometry(0.28, 18, 14),
    new THREE.MeshStandardMaterial({
      color: 0x262a33,
      emissive: 0x141822,
      emissiveIntensity: 0.28,
      roughness: 0.38,
      metalness: 0.0,
    }),
  );
  ironBody.name = "bomb_body";
  ironBody.castShadow = true;
  group.add(ironBody);

  const castSeam = new THREE.Mesh(
    new THREE.TorusGeometry(0.282, 0.016, 6, 22),
    new THREE.MeshStandardMaterial({
      color: 0xd9a84e,
      emissive: 0x3b2404,
      emissiveIntensity: 0.25,
      roughness: 0.28,
      metalness: 0.92,
    }),
  );
  castSeam.rotation.x = Math.PI * 0.5;
  group.add(castSeam);

  // Luminous emerald-gold pressure band for Gale Mortar readability in flight
  const galeBand = new THREE.Mesh(
    new THREE.TorusGeometry(0.278, 0.02, 6, 22),
    new THREE.MeshStandardMaterial({
      color: 0x34d399,
      emissive: 0x10b981,
      emissiveIntensity: 1.1,
      roughness: 0.24,
      metalness: 0.1,
    }),
  );
  galeBand.name = "bomb_gale_band";
  galeBand.rotation.x = Math.PI * 0.5;
  galeBand.position.y = -0.07;
  group.add(galeBand);

  const fuseCollar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.088, 0.108, 0.085, 12),
    new THREE.MeshStandardMaterial({
      color: 0xd9a84e,
      emissive: 0x451a03,
      emissiveIntensity: 0.2,
      roughness: 0.28,
      metalness: 0.92,
    }),
  );
  fuseCollar.name = "bomb_fuse_collar";
  fuseCollar.position.y = 0.27;
  group.add(fuseCollar);

  const fuse = buildFuseWickAssembly(group, glowTexture, {
    prefix: "bomb",
    wickPts: [
      new THREE.Vector3(0, 0.3, 0),
      new THREE.Vector3(0.04, 0.4, 0.02),
      new THREE.Vector3(0.12, 0.47, 0.05),
      wickTipLocal,
    ],
    wickRadius: 0.026,
    tipLocal: wickTipLocal,
    emberRadius: 0.032,
    flameScale: [0.58, 0.64],
    coreScale: [0.3, 0.34],
    flameName: "bomb_wick_flame",
    coreName: "bomb_wick_flame_core",
  });

  return { group, flameSprite: fuse.flameSprite, flameCoreSprite: fuse.flameCoreSprite };
}

export function createScatterCanisterVisual(glowTexture: THREE.Texture): {
  group: THREE.Group;
  flameSprite: THREE.Sprite;
  flameCoreSprite: THREE.Sprite;
  fuseTipLocal: THREE.Vector3;
} {
  const group = new THREE.Group();
  group.name = "vfx_projectile_scatter_canister";

  const ironMat = new THREE.MeshStandardMaterial({
    color: 0x262d38,
    emissive: 0x11151d,
    emissiveIntensity: 0.24,
    roughness: 0.4,
    metalness: 0.0,
  });
  const brassMat = new THREE.MeshStandardMaterial({
    color: 0xd9a84e,
    emissive: 0x451a03,
    emissiveIntensity: 0.2,
    roughness: 0.28,
    metalness: 0.92,
  });
  const hazardMat = new THREE.MeshStandardMaterial({
    color: 0xeb9e20,
    emissive: 0xd97706,
    emissiveIntensity: 0.68,
    roughness: 0.32,
    metalness: 0.0,
  });

  const barrel = new THREE.Mesh(
    new THREE.CylinderGeometry(0.18, 0.19, 0.54, 16),
    ironMat,
  );
  barrel.name = "scatter_canister_barrel";
  barrel.castShadow = true;
  group.add(barrel);

  const capGeo = new THREE.CylinderGeometry(0.174, 0.192, 0.056, 16);
  const rimGeo = new THREE.TorusGeometry(0.19, 0.02, 8, 20);
  const topCap = new THREE.Mesh(capGeo, brassMat);
  topCap.name = "scatter_canister_top_cap";
  topCap.position.y = 0.276;
  const topRim = new THREE.Mesh(rimGeo, brassMat);
  topRim.rotation.x = Math.PI * 0.5;
  topRim.position.y = 0.255;

  const bottomCap = new THREE.Mesh(capGeo, brassMat);
  bottomCap.name = "scatter_canister_bottom_cap";
  bottomCap.position.y = -0.276;
  bottomCap.rotation.x = Math.PI;
  const bottomRim = new THREE.Mesh(rimGeo, brassMat);
  bottomRim.rotation.x = Math.PI * 0.5;
  bottomRim.position.y = -0.255;
  group.add(topCap, topRim, bottomCap, bottomRim);

  const bandGeo = new THREE.CylinderGeometry(0.19, 0.192, 0.062, 16);
  const upperBand = new THREE.Mesh(bandGeo, hazardMat);
  upperBand.name = "scatter_canister_band_upper";
  upperBand.position.y = 0.13;
  const lowerBand = new THREE.Mesh(bandGeo, hazardMat);
  lowerBand.name = "scatter_canister_band_lower";
  lowerBand.position.y = -0.13;
  group.add(upperBand, lowerBand);

  const studGeo = new THREE.CylinderGeometry(0.03, 0.036, 0.055, 10);
  const studNormal = new THREE.Vector3();
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const nx = Math.cos(a);
    const nz = Math.sin(a);
    const stud = new THREE.Mesh(studGeo, brassMat);
    stud.name = `scatter_canister_vent_${i}`;
    stud.position.set(nx * 0.194, 0, nz * 0.194);
    stud.quaternion.setFromUnitVectors(UP_Y, studNormal.set(nx, 0, nz));
    group.add(stud);
  }

  const fuseCollar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.068, 0.088, 0.072, 12),
    brassMat,
  );
  fuseCollar.name = "scatter_canister_fuse_collar";
  fuseCollar.position.y = 0.32;
  group.add(fuseCollar);

  const fuseTipLocal = new THREE.Vector3(0.14, 0.45, 0.06);
  const fuse = buildFuseWickAssembly(group, glowTexture, {
    prefix: "scatter_canister",
    wickPts: [
      new THREE.Vector3(0, 0.34, 0),
      new THREE.Vector3(0.03, 0.41, 0.015),
      new THREE.Vector3(0.09, 0.46, 0.04),
      fuseTipLocal,
    ],
    wickRadius: 0.022,
    tipLocal: fuseTipLocal,
    emberRadius: 0.03,
    flameScale: [0.56, 0.62],
    coreScale: [0.28, 0.32],
    flameName: "scatter_canister_flame",
    coreName: "scatter_canister_flame_core",
  });

  return {
    group,
    flameSprite: fuse.flameSprite,
    flameCoreSprite: fuse.flameCoreSprite,
    fuseTipLocal,
  };
}

export function createScatterBombletsVisual(glowTexture: THREE.Texture): {
  group: THREE.Group;
  bomblets: THREE.Group[];
} {
  const group = new THREE.Group();
  group.name = "vfx_scatter_bomblets";

  const sphereGeo = new THREE.SphereGeometry(0.145, 12, 10);
  const ironMat = new THREE.MeshStandardMaterial({
    color: 0x262d38,
    emissive: 0x12161f,
    emissiveIntensity: 0.26,
    roughness: 0.38,
    metalness: 0.0,
  });
  const bandGeo = new THREE.TorusGeometry(0.148, 0.018, 6, 16);
  const bandMat = new THREE.MeshStandardMaterial({
    color: 0xeb9e20,
    emissive: 0xd97706,
    emissiveIntensity: 0.85,
    roughness: 0.3,
    metalness: 0.0,
  });
  const capGeo = new THREE.CylinderGeometry(0.044, 0.056, 0.05, 10);
  const brassMat = new THREE.MeshStandardMaterial({
    color: 0xd9a84e,
    emissive: 0x451a03,
    emissiveIntensity: 0.22,
    roughness: 0.28,
    metalness: 0.92,
  });
  const emberGeo = new THREE.SphereGeometry(0.026, 8, 6);
  const emberMat = new THREE.MeshStandardMaterial({
    color: 0xff7b1a,
    emissive: 0xff4500,
    emissiveIntensity: 2.0,
    roughness: 0.18,
  });
  const glowMat = new THREE.SpriteMaterial({
    map: glowTexture,
    color: 0xffa73b,
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const bomblets: THREE.Group[] = [];
  for (let i = 0; i < 5; i++) {
    const bomblet = new THREE.Group();
    bomblet.name = `vfx_scatter_bomblet_${i}`;
    bomblet.visible = false;

    const body = new THREE.Mesh(sphereGeo, ironMat);
    body.castShadow = true;
    const band = new THREE.Mesh(bandGeo, bandMat);
    band.rotation.x = Math.PI * 0.5;
    const cap = new THREE.Mesh(capGeo, brassMat);
    cap.position.y = 0.145;
    const ember = new THREE.Mesh(emberGeo, emberMat);
    ember.position.y = 0.182;
    const glow = new THREE.Sprite(glowMat);
    glow.position.y = 0.195;
    glow.scale.set(0.38, 0.38, 1);

    bomblet.add(body, band, cap, ember, glow);
    group.add(bomblet);
    bomblets.push(bomblet);
  }

  return { group, bomblets };
}

export function createMissileVisual(glowTexture: THREE.Texture): {
  group: THREE.Group;
  thrusterSprite: THREE.Sprite;
} {
  const group = new THREE.Group();
  group.name = "vfx_projectile_missile";

  const slateMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.38,
    metalness: 0.0,
  });
  const cyanBasicMat = new THREE.MeshBasicMaterial({ color: 0x38e8f0 });

  const fuselage = new THREE.Mesh(
    new THREE.CylinderGeometry(0.102, 0.114, 0.62, 14),
    new THREE.MeshStandardMaterial({
      color: 0xdce4ee,
      roughness: 0.26,
      metalness: 0.9,
    }),
  );
  fuselage.name = "missile_fuselage";
  fuselage.castShadow = true;

  const slateBand = new THREE.Mesh(
    new THREE.CylinderGeometry(0.112, 0.113, 0.095, 14),
    slateMat,
  );
  slateBand.position.y = -0.05;

  const noseCone = new THREE.Mesh(
    new THREE.ConeGeometry(0.102, 0.28, 14),
    new THREE.MeshStandardMaterial({
      color: 0xeb4444,
      emissive: 0x7f1d1d,
      emissiveIntensity: 0.24,
      roughness: 0.32,
      metalness: 0.0,
    }),
  );
  noseCone.name = "missile_nose";
  noseCone.position.y = 0.45;

  const seekerRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.102, 0.022, 8, 20),
    new THREE.MeshStandardMaterial({
      color: 0x38e8f0,
      emissive: 0x06b6d4,
      emissiveIntensity: 1.85,
      roughness: 0.22,
      metalness: 0.0,
    }),
  );
  seekerRing.name = "missile_gps_ring";
  seekerRing.rotation.x = Math.PI * 0.5;
  seekerRing.position.y = 0.31;

  const seekerDome = new THREE.Mesh(
    new THREE.SphereGeometry(0.048, 10, 8),
    new THREE.MeshBasicMaterial({ color: 0x7ef9ff }),
  );
  seekerDome.name = "missile_gps_dome";
  seekerDome.position.y = 0.56;

  group.add(fuselage, slateBand, noseCone, seekerRing, seekerDome);

  const finShape = new THREE.Shape();
  finShape.moveTo(0.09, 0.14);
  finShape.lineTo(0.27, -0.08);
  finShape.lineTo(0.27, -0.2);
  finShape.lineTo(0.09, -0.16);
  finShape.closePath();
  const finGeo = new THREE.ExtrudeGeometry(finShape, {
    depth: 0.024,
    bevelEnabled: false,
  });
  finGeo.translate(0, 0, -0.012);
  for (let i = 0; i < 4; i++) {
    const fin = new THREE.Mesh(finGeo, slateMat);
    fin.name = `missile_fin_${i}`;
    fin.position.y = -0.15;
    fin.rotation.y = (i * Math.PI) / 2;
    group.add(fin);
  }

  const nozzle = new THREE.Mesh(
    new THREE.CylinderGeometry(0.088, 0.064, 0.1, 12),
    new THREE.MeshStandardMaterial({
      color: 0xb4bcc8,
      roughness: 0.38,
      metalness: 0.92,
    }),
  );
  nozzle.position.y = -0.35;

  const thrusterCore = new THREE.Mesh(
    new THREE.SphereGeometry(0.072, 10, 8),
    cyanBasicMat,
  );
  thrusterCore.position.y = -0.4;

  const thrusterSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture,
      color: 0x38f5ff,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  thrusterSprite.name = "missile_thruster_glow";
  thrusterSprite.position.y = -0.46;
  thrusterSprite.scale.set(0.76, 0.76, 1);

  group.add(nozzle, thrusterCore, thrusterSprite);
  return { group, thrusterSprite };
}

export function createDrillVisual(glowTexture: THREE.Texture): {
  group: THREE.Group;
  spinPivot: THREE.Group;
  thrusterSprite: THREE.Sprite;
} {
  const group = new THREE.Group();
  group.name = "vfx_projectile_drill";

  const spinPivot = new THREE.Group();
  spinPivot.name = "vfx_drill_spin_pivot";
  group.add(spinPivot);

  const augerCone = new THREE.Mesh(
    new THREE.ConeGeometry(0.18, 0.72, 16),
    new THREE.MeshStandardMaterial({
      color: 0xbcc4d0,
      roughness: 0.28,
      metalness: 0.92,
    }),
  );
  augerCone.name = "drill_auger_cone";
  augerCone.position.y = 0.14;
  augerCone.castShadow = true;

  const hotTip = new THREE.Mesh(
    new THREE.ConeGeometry(0.064, 0.18, 12),
    new THREE.MeshStandardMaterial({
      color: 0xeb7320,
      emissive: 0xff6b00,
      emissiveIntensity: 1.55,
      roughness: 0.24,
      metalness: 0.0,
    }),
  );
  hotTip.name = "drill_tip";
  hotTip.position.y = 0.48;
  spinPivot.add(augerCone, hotTip);

  const helixPts: THREE.Vector3[] = [];
  const helixSteps = 26;
  for (let i = 0; i <= helixSteps; i++) {
    const u = i / helixSteps;
    const y = -0.18 + u * 0.6;
    const radius = 0.185 * (1 - u) + 0.052 * u;
    const theta = u * Math.PI * 5.0;
    helixPts.push(new THREE.Vector3(Math.cos(theta) * radius, y, Math.sin(theta) * radius));
  }
  const helixFlute = new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3(helixPts), 36, 0.024, 6, false),
    new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      emissive: 0xf97316,
      emissiveIntensity: 0.45,
      roughness: 0.26,
      metalness: 0.95,
    }),
  );
  helixFlute.name = "drill_helix_flute";
  spinPivot.add(helixFlute);

  const bandMat = new THREE.MeshStandardMaterial({
    color: 0xeb7320,
    emissive: 0xea580c,
    emissiveIntensity: 1.15,
    roughness: 0.28,
    metalness: 0.0,
  });
  const bandConfigs: ReadonlyArray<readonly [number, number]> = [
    [-0.1, 0.175],
    [0.08, 0.14],
    [0.26, 0.1],
  ];
  for (let i = 0; i < bandConfigs.length; i++) {
    const cfg = bandConfigs[i];
    if (!cfg) continue;
    const band = new THREE.Mesh(new THREE.TorusGeometry(cfg[1], 0.02, 6, 18), bandMat);
    band.position.y = cfg[0];
    band.rotation.x = Math.PI * 0.5 + 0.22;
    band.rotation.y = (i * Math.PI) / 3;
    spinPivot.add(band);
  }

  const rearCollar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.19, 0.175, 0.14, 14),
    new THREE.MeshStandardMaterial({
      color: 0xb6c0cc,
      roughness: 0.36,
      metalness: 0.9,
    }),
  );
  rearCollar.name = "drill_collar";
  rearCollar.position.y = -0.26;

  const tailThruster = new THREE.Mesh(
    new THREE.ConeGeometry(0.11, 0.18, 12),
    new THREE.MeshStandardMaterial({
      color: 0xf97316,
      emissive: 0xff7b1a,
      emissiveIntensity: 1.6,
      roughness: 0.2,
    }),
  );
  tailThruster.position.y = -0.38;
  tailThruster.rotation.x = Math.PI;
  spinPivot.add(rearCollar, tailThruster);

  const thrusterSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture,
      color: 0xff8c24,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  thrusterSprite.name = "drill_thruster_glow";
  thrusterSprite.position.y = -0.46;
  thrusterSprite.scale.set(0.75, 0.75, 1);
  group.add(thrusterSprite);

  return { group, spinPivot, thrusterSprite };
}

export function createDroneLockReticle(): {
  group: THREE.Group;
  innerRing: THREE.Mesh;
  innerMat: THREE.MeshBasicMaterial;
} {
  const group = new THREE.Group();
  group.name = "vfx_gps_lock_reticle";

  const arcGeo = new THREE.TorusGeometry(1.12, 0.048, 8, 14, Math.PI * 0.34);
  const arcMat = new THREE.MeshBasicMaterial({
    color: 0xff3b5c,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  });

  const tickGeo = new THREE.CylinderGeometry(0.03, 0.03, 0.38, 8);
  const tickMat = new THREE.MeshBasicMaterial({
    color: 0x38f5ff,
    transparent: true,
    opacity: 0.96,
    depthWrite: false,
  });

  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const arc = new THREE.Mesh(arcGeo, arcMat);
    arc.name = `gps_lock_arc_${i}`;
    arc.rotation.x = Math.PI * 0.5;
    arc.rotation.z = a + 0.24;
    arc.position.y = 0.14;
    group.add(arc);

    const tick = new THREE.Mesh(tickGeo, tickMat);
    tick.name = `gps_lock_tick_${i}`;
    tick.position.set(Math.cos(a) * 0.96, 0.16, Math.sin(a) * 0.96);
    tick.rotation.z = Math.PI * 0.5;
    tick.rotation.y = -a;
    group.add(tick);
  }

  const innerMat = new THREE.MeshBasicMaterial({
    color: 0x38f5ff,
    transparent: true,
    opacity: 0.94,
    depthWrite: false,
  });
  const innerRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.54, 0.046, 8, 28),
    innerMat,
  );
  innerRing.name = "gps_lock_inner_ring";
  innerRing.rotation.x = Math.PI * 0.5;
  innerRing.position.y = 0.16;

  const centerPip = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.11, 0),
    new THREE.MeshBasicMaterial({
      color: 0xff3b5c,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    }),
  );
  centerPip.name = "gps_lock_pip";
  centerPip.position.y = 0.36;

  group.add(innerRing, centerPip);
  return { group, innerRing, innerMat };
}

export interface TrailEmitContext {
  readonly sparkPool: InstancedParticlePool;
  readonly glowSpritePool: SpriteParticlePool;
  readonly smokeSpritePool: SpriteParticlePool;
  readonly dummyObj: THREE.Object3D;
  readonly scratchColor: THREE.Color;
  readonly nextRand: () => number;
}

export function emitFuseTrail(
  ctx: TrailEmitContext,
  tipWorldPos: THREE.Vector3,
  emitSmoke: boolean,
  primarySparkHex: number,
  secondarySparkHex: number,
  smokeHex: number,
): void {
  for (let i = 0; i < 2; i++) {
    emitInstanceFromPool(
      ctx.sparkPool,
      {
        x: tipWorldPos.x + (ctx.nextRand() - 0.5) * 0.08,
        y: tipWorldPos.y + (ctx.nextRand() - 0.5) * 0.08,
        z: tipWorldPos.z + (ctx.nextRand() - 0.5) * 0.08,
        vx: (ctx.nextRand() - 0.5) * 2.2,
        vy: 0.85 + ctx.nextRand() * 1.4,
        vz: (ctx.nextRand() - 0.5) * 2.2,
        spinX: 8,
        spinY: 9,
        spinZ: 7,
        gravity: 5.6,
        maxAge: 0.24 + ctx.nextRand() * 0.14,
        startScale: 0.95,
        endScale: 0.1,
        sx: 1,
        sy: 1,
        sz: 1,
        colorHex: i === 0 ? primarySparkHex : secondarySparkHex,
      },
      ctx.nextRand,
      ctx.dummyObj,
      ctx.scratchColor,
    );
  }
  if (emitSmoke) {
    emitSpriteFromPool(
      ctx.smokeSpritePool,
      {
        x: tipWorldPos.x,
        y: tipWorldPos.y,
        z: tipWorldPos.z,
        vx: (ctx.nextRand() - 0.5) * 0.45,
        vy: 0.58 + ctx.nextRand() * 0.35,
        vz: (ctx.nextRand() - 0.5) * 0.45,
        gravity: -0.24,
        maxAge: 0.47,
        startScale: 0.37,
        endScale: 1.08,
        colorHex: smokeHex,
        baseOpacity: 0.37,
        rotationSpeed: (ctx.nextRand() - 0.5) * 1.2,
      },
      ctx.nextRand,
    );
  }
}

export function emitProjectileSparkTrail(
  ctx: TrailEmitContext,
  px: number,
  py: number,
  pz: number,
  color: number,
  emitSmoke: boolean,
): void {
  emitInstanceFromPool(
    ctx.sparkPool,
    {
      x: px + (ctx.nextRand() - 0.5) * 0.12,
      y: py + (ctx.nextRand() - 0.5) * 0.12,
      z: pz + (ctx.nextRand() - 0.5) * 0.12,
      vx: (ctx.nextRand() - 0.5) * 0.8,
      vy: 0.35 + ctx.nextRand() * 0.55,
      vz: (ctx.nextRand() - 0.5) * 0.8,
      spinX: 4,
      spinY: 5,
      spinZ: 3,
      gravity: 1.5,
      maxAge: 0.34,
      startScale: 1.05,
      endScale: 0.1,
      sx: 1,
      sy: 1,
      sz: 1,
      colorHex: color,
    },
    ctx.nextRand,
    ctx.dummyObj,
    ctx.scratchColor,
  );

  emitSpriteFromPool(
    ctx.glowSpritePool,
    {
      x: px,
      y: py,
      z: pz,
      vx: (ctx.nextRand() - 0.5) * 0.3,
      vy: 0.15,
      vz: (ctx.nextRand() - 0.5) * 0.3,
      gravity: 0,
      maxAge: 0.24,
      startScale: 0.72,
      endScale: 0.16,
      colorHex: color,
      baseOpacity: 0.65,
      rotationSpeed: 0,
    },
    ctx.nextRand,
  );

  if (emitSmoke) {
    emitSpriteFromPool(
      ctx.smokeSpritePool,
      {
        x: px,
        y: py,
        z: pz,
        vx: (ctx.nextRand() - 0.5) * 0.4,
        vy: 0.45 + ctx.nextRand() * 0.35,
        vz: (ctx.nextRand() - 0.5) * 0.4,
        gravity: -0.2,
        maxAge: 0.48,
        startScale: 0.42,
        endScale: 1.15,
        colorHex: 0xf6f2ec,
        baseOpacity: 0.34,
        rotationSpeed: (ctx.nextRand() - 0.5) * 0.9,
      },
      ctx.nextRand,
    );
  }
}

export function emitMissileTrail(
  ctx: TrailEmitContext,
  px: number,
  py: number,
  pz: number,
  dir: THREE.Vector3,
  trailCounter: number,
): void {
  const tx = px - dir.x * 0.44;
  const ty = py - dir.y * 0.44;
  const tz = pz - dir.z * 0.44;

  emitInstanceFromPool(
    ctx.sparkPool,
    {
      x: tx,
      y: ty,
      z: tz,
      vx: -dir.x * 2.4 + (ctx.nextRand() - 0.5) * 0.9,
      vy: -dir.y * 2.4 + (ctx.nextRand() - 0.5) * 0.9,
      vz: -dir.z * 2.4 + (ctx.nextRand() - 0.5) * 0.9,
      spinX: 6,
      spinY: 7,
      spinZ: 6,
      gravity: 0.5,
      maxAge: 0.24,
      startScale: 1.05,
      endScale: 0.1,
      sx: 1,
      sy: 1,
      sz: 1,
      colorHex: trailCounter % 2 === 0 ? 0x38f5ff : 0xff9922,
    },
    ctx.nextRand,
    ctx.dummyObj,
    ctx.scratchColor,
  );

  emitSpriteFromPool(
    ctx.glowSpritePool,
    {
      x: tx,
      y: ty,
      z: tz,
      vx: -dir.x * 0.8,
      vy: -dir.y * 0.8,
      vz: -dir.z * 0.8,
      gravity: 0,
      maxAge: 0.18,
      startScale: 0.58,
      endScale: 0.14,
      colorHex: 0x38f5ff,
      baseOpacity: 0.72,
      rotationSpeed: 0,
    },
    ctx.nextRand,
  );

  emitSpriteFromPool(
    ctx.smokeSpritePool,
    {
      x: tx,
      y: ty,
      z: tz,
      vx: (ctx.nextRand() - 0.5) * 0.35,
      vy: 0.25 + ctx.nextRand() * 0.25,
      vz: (ctx.nextRand() - 0.5) * 0.35,
      gravity: -0.18,
      maxAge: 0.65,
      startScale: 0.42,
      endScale: 1.45,
      colorHex: 0xf8fafc,
      baseOpacity: 0.52,
      rotationSpeed: (ctx.nextRand() - 0.5) * 1.0,
    },
    ctx.nextRand,
  );
}

export function emitDrillTrail(
  ctx: TrailEmitContext,
  px: number,
  py: number,
  pz: number,
  dir: THREE.Vector3,
  boring: boolean,
  trailCounter: number,
): void {
  const tx = px - dir.x * 0.42;
  const ty = py - dir.y * 0.42;
  const tz = pz - dir.z * 0.42;

  if (boring) {
    for (let i = 0; i < 3; i++) {
      emitInstanceFromPool(
        ctx.sparkPool,
        {
          x: px + (ctx.nextRand() - 0.5) * 0.16,
          y: py + (ctx.nextRand() - 0.5) * 0.16,
          z: pz + (ctx.nextRand() - 0.5) * 0.16,
          vx: -dir.x * 3.8 + (ctx.nextRand() - 0.5) * 3.2,
          vy: -dir.y * 3.8 + 1.2 + ctx.nextRand() * 2.2,
          vz: -dir.z * 3.8 + (ctx.nextRand() - 0.5) * 3.2,
          spinX: 12,
          spinY: 14,
          spinZ: 10,
          gravity: 11.5,
          maxAge: 0.28 + ctx.nextRand() * 0.16,
          startScale: 1.15,
          endScale: 0.1,
          sx: 1,
          sy: 1,
          sz: 1,
          colorHex: i === 0 ? 0xfde047 : 0xf97316,
        },
        ctx.nextRand,
        ctx.dummyObj,
        ctx.scratchColor,
      );
    }

    emitSpriteFromPool(
      ctx.smokeSpritePool,
      {
        x: tx,
        y: ty,
        z: tz,
        vx: -dir.x * 1.4 + (ctx.nextRand() - 0.5) * 1.1,
        vy: -dir.y * 1.4 + 0.75 + ctx.nextRand() * 0.55,
        vz: -dir.z * 1.4 + (ctx.nextRand() - 0.5) * 1.1,
        gravity: -0.25,
        maxAge: 0.52,
        startScale: 0.52,
        endScale: 1.65,
        colorHex: trailCounter % 2 === 0 ? 0xc7a37e : 0x9e8268,
        baseOpacity: 0.48,
        rotationSpeed: (ctx.nextRand() - 0.5) * 1.5,
      },
      ctx.nextRand,
    );
    return;
  }

  emitInstanceFromPool(
    ctx.sparkPool,
    {
      x: tx,
      y: ty,
      z: tz,
      vx: -dir.x * 1.8 + (ctx.nextRand() - 0.5) * 0.7,
      vy: -dir.y * 1.8 + 0.2,
      vz: -dir.z * 1.8 + (ctx.nextRand() - 0.5) * 0.7,
      spinX: 8,
      spinY: 9,
      spinZ: 7,
      gravity: 1.8,
      maxAge: 0.24,
      startScale: 0.95,
      endScale: 0.1,
      sx: 1,
      sy: 1,
      sz: 1,
      colorHex: 0xf97316,
    },
    ctx.nextRand,
    ctx.dummyObj,
    ctx.scratchColor,
  );
}

const RIBBON_UP = new THREE.Vector3(0, 1, 0);
const RIBBON_ALT = new THREE.Vector3(0, 0, 1);

/**
 * Zero-allocation crossed-strip tapered 3D projectile ribbon trail.
 * Renders two orthogonal continuous strips along the flight path so the trail reads
 * cleanly from tabletop altitude, oblique chase, and side shot-cam angles alike,
 * with additive vertex-color fade and smooth post-impact dissipation.
 */
export class ProjectileRibbonTrail {
  public readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly maxPoints: number;
  private readonly points: THREE.Vector3[];
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly headColor = new THREE.Color(0xffb347);
  private readonly tailColor = new THREE.Color(0xff5a1f);
  private readonly scratchTan = new THREE.Vector3();
  private readonly scratchSide = new THREE.Vector3();
  private readonly scratchUp = new THREE.Vector3();
  private readonly scratchCol = new THREE.Color();

  private count = 0;
  private baseWidth = 0.22;
  private active = false;
  private fadeAlpha = 0;

  public constructor(maxPoints = 28) {
    this.maxPoints = Math.max(8, maxPoints);
    this.points = Array.from({ length: this.maxPoints }, () => new THREE.Vector3());

    // Two orthogonal strips (horizontal + vertical) => 4 vertices per spine sample
    const vertCount = this.maxPoints * 4;
    this.positions = new Float32Array(vertCount * 3);
    this.colors = new Float32Array(vertCount * 3);

    // Each segment between i and i+1 has 2 quads (4 triangles = 12 indices)
    const segCount = this.maxPoints - 1;
    const indices = new Uint16Array(segCount * 12);
    let idx = 0;
    for (let i = 0; i < segCount; i++) {
      const b0 = i * 4;
      const b1 = (i + 1) * 4;
      // Strip A (verts 0,1)
      indices[idx++] = b0 + 0;
      indices[idx++] = b0 + 1;
      indices[idx++] = b1 + 0;
      indices[idx++] = b0 + 1;
      indices[idx++] = b1 + 1;
      indices[idx++] = b1 + 0;
      // Strip B (verts 2,3)
      indices[idx++] = b0 + 2;
      indices[idx++] = b0 + 3;
      indices[idx++] = b1 + 2;
      indices[idx++] = b0 + 3;
      indices[idx++] = b1 + 3;
      indices[idx++] = b1 + 2;
    }

    this.geometry = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.positions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const colAttr = new THREE.BufferAttribute(this.colors, 3);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute("position", posAttr);
    this.geometry.setAttribute("color", colAttr);
    this.geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    this.geometry.setDrawRange(0, 0);

    this.material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = "vfx_projectile_ribbon";
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  /** Push a new world position onto the active ribbon head. */
  public pushSample(
    x: number,
    y: number,
    z: number,
    headHex: number,
    tailHex: number,
    width = 0.22,
  ): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      return;
    }
    this.headColor.setHex(headHex);
    this.tailColor.setHex(tailHex);
    this.baseWidth = Math.max(0.06, Math.min(0.85, width));
    this.active = true;
    this.fadeAlpha = 1.0;

    if (this.count === 0) {
      const p0 = this.points[0];
      if (p0) p0.set(x, y, z);
      this.count = 1;
      return;
    }

    const head = this.points[0];
    if (!head) return;
    const dx = x - head.x;
    const dy = y - head.y;
    const dz = z - head.z;
    const distSq = dx * dx + dy * dy + dz * dz;

    // Teleport reset if a brand-new shot starts far from the previous impact
    if (distSq > 64) {
      this.count = 1;
      head.set(x, y, z);
      this.geometry.setDrawRange(0, 0);
      this.mesh.visible = false;
      return;
    }

    // Shift spine down when moved at least 0.14m so segments stay smooth & dense
    if (distSq >= 0.02) {
      const limit = Math.min(this.count, this.maxPoints - 1);
      for (let i = limit; i > 0; i--) {
        const dst = this.points[i];
        const src = this.points[i - 1];
        if (dst && src) {
          dst.copy(src);
        }
      }
      head.set(x, y, z);
      if (this.count < this.maxPoints) {
        this.count += 1;
      }
      this.rebuildGeometry();
    } else {
      // Keep the leading tip glued to the live projectile every frame
      head.set(x, y, z);
      if (this.count >= 2) {
        this.rebuildGeometry();
      }
    }
  }

  /** Begin gentle dissipation once the projectile impacts or hides. */
  public release(): void {
    this.active = false;
  }

  /** Advance smooth dissipation after impact so the ribbon never pops off abruptly. */
  public update(dtSec: number): void {
    if (this.active || !this.mesh.visible) {
      return;
    }
    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.1)) : 0;
    this.fadeAlpha = Math.max(0, this.fadeAlpha - safeDt * 4.5);
    if (this.fadeAlpha <= 0.01) {
      this.clear();
    } else {
      this.material.opacity = 0.78 * this.fadeAlpha * this.fadeAlpha;
    }
  }

  /** Immediately clear all spine samples and hide the ribbon mesh. */
  public clear(): void {
    this.active = false;
    this.count = 0;
    this.fadeAlpha = 0;
    this.mesh.visible = false;
    this.material.opacity = 0.78;
    this.geometry.setDrawRange(0, 0);
  }

  public getSampleCount(): number {
    return this.count;
  }

  public dispose(): void {
    this.clear();
    this.geometry.dispose();
    this.material.dispose();
  }

  private rebuildGeometry(): void {
    if (this.count < 2) {
      this.mesh.visible = false;
      this.geometry.setDrawRange(0, 0);
      return;
    }

    this.mesh.visible = true;
    this.material.opacity = 0.78 * this.fadeAlpha;
    const invSpan = 1 / Math.max(1, this.count - 1);

    for (let i = 0; i < this.count; i++) {
      const p = this.points[i];
      if (!p) continue;
      const prev = this.points[Math.max(0, i - 1)] ?? p;
      const next = this.points[Math.min(this.count - 1, i + 1)] ?? p;
      this.scratchTan.subVectors(prev, next);
      if (this.scratchTan.lengthSq() < 1e-6) {
        this.scratchTan.set(0, 1, 0);
      } else {
        this.scratchTan.normalize();
      }
      const ref = Math.abs(this.scratchTan.y) > 0.9 ? RIBBON_ALT : RIBBON_UP;
      this.scratchSide.crossVectors(this.scratchTan, ref).normalize();
      this.scratchUp.crossVectors(this.scratchSide, this.scratchTan).normalize();

      const t = i * invSpan; // 0 at head -> 1 at tail
      const taper = Math.pow(1 - t, 1.35);
      const halfW = this.baseWidth * (0.14 + 0.86 * taper);

      // Additive fade: darken vertex RGB smoothly toward 0 at the tail
      this.scratchCol.copy(this.headColor).lerp(this.tailColor, t);
      const lum = Math.pow(1 - t, 1.55);
      const cr = this.scratchCol.r * lum;
      const cg = this.scratchCol.g * lum;
      const cb = this.scratchCol.b * lum;

      const base = i * 12; // 4 verts * 3 floats
      // Strip A (-side, +side)
      this.positions[base + 0] = p.x - this.scratchSide.x * halfW;
      this.positions[base + 1] = p.y - this.scratchSide.y * halfW;
      this.positions[base + 2] = p.z - this.scratchSide.z * halfW;

      this.positions[base + 3] = p.x + this.scratchSide.x * halfW;
      this.positions[base + 4] = p.y + this.scratchSide.y * halfW;
      this.positions[base + 5] = p.z + this.scratchSide.z * halfW;

      // Strip B (-up, +up)
      this.positions[base + 6] = p.x - this.scratchUp.x * halfW;
      this.positions[base + 7] = p.y - this.scratchUp.y * halfW;
      this.positions[base + 8] = p.z - this.scratchUp.z * halfW;

      this.positions[base + 9] = p.x + this.scratchUp.x * halfW;
      this.positions[base + 10] = p.y + this.scratchUp.y * halfW;
      this.positions[base + 11] = p.z + this.scratchUp.z * halfW;

      for (let v = 0; v < 4; v++) {
        const cbOff = base + v * 3;
        this.colors[cbOff + 0] = cr;
        this.colors[cbOff + 1] = cg;
        this.colors[cbOff + 2] = cb;
      }
    }

    const posAttr = this.geometry.getAttribute("position");
    const colAttr = this.geometry.getAttribute("color");
    if (posAttr instanceof THREE.BufferAttribute) {
      posAttr.needsUpdate = true;
    }
    if (colAttr instanceof THREE.BufferAttribute) {
      colAttr.needsUpdate = true;
    }
    this.geometry.setDrawRange(0, (this.count - 1) * 12);
  }
}

/** Sculpted 3D compact Tactical Nuke finned warhead with glowing fissile ring & tail thruster (zero BoxGeometry). */
export function createTacticalNukeVisual(glowTexture: THREE.Texture): {
  group: THREE.Group;
  coreRing: THREE.Mesh;
  thrusterSprite: THREE.Sprite;
} {
  const group = new THREE.Group();
  group.name = "vfx_projectile_tactical_nuke";

  const hullPts = [
    new THREE.Vector2(0.004, -0.42),
    new THREE.Vector2(0.11, -0.38),
    new THREE.Vector2(0.165, -0.22),
    new THREE.Vector2(0.195, 0.04),
    new THREE.Vector2(0.18, 0.24),
    new THREE.Vector2(0.12, 0.38),
    new THREE.Vector2(0.055, 0.45),
    new THREE.Vector2(0.004, 0.48),
  ];
  const hull = new THREE.Mesh(
    new THREE.LatheGeometry(hullPts, 16),
    new THREE.MeshStandardMaterial({
      color: 0x36413b,
      emissive: 0x141e18,
      emissiveIntensity: 0.28,
      roughness: 0.42,
      metalness: 0.55,
    }),
  );
  hull.name = "tactical_nuke_hull";
  hull.castShadow = true;

  const hazardBand = new THREE.Mesh(
    new THREE.CylinderGeometry(0.194, 0.197, 0.12, 16),
    new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      emissive: 0xd97706,
      emissiveIntensity: 0.72,
      roughness: 0.32,
      metalness: 0.15,
    }),
  );
  hazardBand.name = "tactical_nuke_hazard_band";
  hazardBand.position.y = 0.14;

  const noseTip = new THREE.Mesh(
    new THREE.SphereGeometry(0.072, 12, 10),
    new THREE.MeshStandardMaterial({
      color: 0xd9a84e,
      emissive: 0xbef264,
      emissiveIntensity: 0.55,
      roughness: 0.24,
      metalness: 0.85,
    }),
  );
  noseTip.name = "tactical_nuke_nose";
  noseTip.position.y = 0.43;

  const coreRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.225, 0.026, 8, 22),
    new THREE.MeshStandardMaterial({
      color: 0xbef264,
      emissive: 0x84cc16,
      emissiveIntensity: 1.9,
      roughness: 0.18,
      metalness: 0.0,
    }),
  );
  coreRing.name = "tactical_nuke_fissile_ring";
  coreRing.rotation.x = Math.PI * 0.5;
  coreRing.position.y = 0.02;

  const finShape = new THREE.Shape();
  finShape.moveTo(0.11, 0.12);
  finShape.lineTo(0.32, -0.06);
  finShape.lineTo(0.32, -0.2);
  finShape.lineTo(0.11, -0.17);
  finShape.closePath();
  const finGeo = new THREE.ExtrudeGeometry(finShape, {
    depth: 0.026,
    bevelEnabled: false,
  });
  finGeo.translate(0, 0, -0.013);
  const finMat = new THREE.MeshStandardMaterial({
    color: 0x272e3a,
    roughness: 0.44,
    metalness: 0.72,
  });
  for (let i = 0; i < 4; i++) {
    const fin = new THREE.Mesh(finGeo, finMat);
    fin.name = `tactical_nuke_fin_${i}`;
    fin.position.y = -0.22;
    fin.rotation.y = (i * Math.PI) / 2;
    group.add(fin);
  }

  const tailRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.25, 0.02, 6, 18),
    new THREE.MeshStandardMaterial({
      color: 0xd9a84e,
      roughness: 0.34,
      metalness: 0.85,
    }),
  );
  tailRing.name = "tactical_nuke_tail_shroud";
  tailRing.rotation.x = Math.PI * 0.5;
  tailRing.position.y = -0.35;

  const thrusterSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture,
      color: 0xbef264,
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  thrusterSprite.name = "tactical_nuke_thruster";
  thrusterSprite.position.y = -0.48;
  thrusterSprite.scale.set(0.95, 0.95, 1);

  group.add(hull, hazardBand, noseTip, coreRing, tailRing, thrusterSprite);
  return { group, coreRing, thrusterSprite };
}

/** Sculpted 3D gyroscopic Gravity Mine vortex orb with orthogonal plasma rings (zero BoxGeometry). */
export function createGravityMineVisual(glowTexture: THREE.Texture): {
  group: THREE.Group;
  ringA: THREE.Mesh;
  ringB: THREE.Mesh;
  halo: THREE.Sprite;
} {
  const group = new THREE.Group();
  group.name = "vfx_projectile_gravity_mine";

  const core = new THREE.Mesh(
    new THREE.SphereGeometry(0.2, 16, 12),
    new THREE.MeshStandardMaterial({
      color: 0x1e1033,
      emissive: 0x9333ea,
      emissiveIntensity: 1.45,
      roughness: 0.16,
      metalness: 0.1,
    }),
  );
  core.name = "gravity_mine_core";

  const ringA = new THREE.Mesh(
    new THREE.TorusGeometry(0.32, 0.028, 8, 22),
    new THREE.MeshBasicMaterial({
      color: 0xd8b4fe,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    }),
  );
  ringA.name = "gravity_mine_ring_a";

  const ringB = new THREE.Mesh(
    new THREE.TorusGeometry(0.38, 0.022, 8, 22),
    new THREE.MeshBasicMaterial({
      color: 0x38f5ff,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    }),
  );
  ringB.name = "gravity_mine_ring_b";
  ringB.rotation.x = Math.PI * 0.5;

  const halo = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture,
      color: 0xc084fc,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  halo.name = "gravity_mine_halo";
  halo.scale.set(1.45, 1.45, 1);

  group.add(core, ringA, ringB, halo);
  return { group, ringA, ringB, halo };
}

/** Sculpted 3D electromagnetic Shock Magnet Tesla beacon with twin coils & arc core (zero BoxGeometry). */
export function createShockMagnetVisual(glowTexture: THREE.Texture): {
  group: THREE.Group;
  arcRing: THREE.Mesh;
  halo: THREE.Sprite;
} {
  const group = new THREE.Group();
  group.name = "vfx_projectile_shock_magnet";

  const copperMat = new THREE.MeshStandardMaterial({
    color: 0xd97706,
    emissive: 0x78350f,
    emissiveIntensity: 0.3,
    roughness: 0.3,
    metalness: 0.88,
  });
  const cobaltMat = new THREE.MeshStandardMaterial({
    color: 0x1e3a8a,
    emissive: 0x2563eb,
    emissiveIntensity: 0.65,
    roughness: 0.34,
    metalness: 0.4,
  });

  const spool = new THREE.Mesh(
    new THREE.CylinderGeometry(0.11, 0.11, 0.44, 14),
    cobaltMat,
  );
  spool.name = "shock_magnet_spool";
  spool.castShadow = true;

  const capGeo = new THREE.CylinderGeometry(0.18, 0.16, 0.08, 14);
  const topCap = new THREE.Mesh(capGeo, copperMat);
  topCap.position.y = 0.22;
  const botCap = new THREE.Mesh(capGeo, copperMat);
  botCap.position.y = -0.22;

  const coilGeo = new THREE.TorusGeometry(0.145, 0.022, 6, 18);
  const coilA = new THREE.Mesh(coilGeo, copperMat);
  coilA.rotation.x = Math.PI * 0.5;
  coilA.position.y = 0.09;
  const coilB = new THREE.Mesh(coilGeo, copperMat);
  coilB.rotation.x = Math.PI * 0.5;
  coilB.position.y = -0.09;

  const arcRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.28, 0.024, 6, 20),
    new THREE.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    }),
  );
  arcRing.name = "shock_magnet_arc_ring";

  const halo = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture,
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.86,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  halo.name = "shock_magnet_halo";
  halo.scale.set(1.3, 1.3, 1);

  group.add(spool, topCap, botCap, coilA, coilB, arcRing, halo);
  return { group, arcRing, halo };
}
