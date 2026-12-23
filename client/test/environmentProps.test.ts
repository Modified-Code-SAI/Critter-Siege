import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { SdfWorld, type HazardState } from "@critter/shared";
import {
  EnvironmentProps,
  attachLandmarkGlb,
  hasSolidLandmarkFooting,
  shouldHidePropForAim,
  type AimOcclusionQuery,
} from "../src/scene/environmentProps.js";
import {
  computeWorldSceneMetrics,
  createOceanShaderMaterial,
} from "../src/scene/worldScene.js";

function collectAllMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      meshes.push(obj);
    }
  });
  return meshes;
}

describe("EnvironmentProps lush scenery & interactive hazard visuals", () => {
  it("scatters instanced trees, shrubs/wildflowers, mossy boulders, and stone ruins with strictly zero BoxGeometry", () => {
    const world = new SdfWorld(4242, "emerald_spire");
    const spawns = world.findSpawnPoints(4);
    const props = new EnvironmentProps(world, 1.5, spawns);

    const counts = props.getPropCounts();
    expect(counts.trees).toBeGreaterThanOrEqual(8);
    expect(counts.flora).toBeGreaterThanOrEqual(60);
    expect(counts.boulders).toBeGreaterThanOrEqual(20);
    expect(counts.landmarks).toBeGreaterThanOrEqual(5);

    const meshes = collectAllMeshes(props.group);
    expect(meshes.length).toBeGreaterThan(0);
    for (const mesh of meshes) {
      expect(mesh.geometry.type).not.toBe("BoxGeometry");
    }

    // Verify all placed prop anchors respect spawn clearance
    const anchors = props.getVisiblePropPositions();
    expect(anchors.length).toBeGreaterThan(100);
    for (const pos of anchors) {
      expect(pos.y).toBeGreaterThan(1.5);
      for (const sp of spawns) {
        const dist = Math.hypot(pos.x - sp.x, pos.y - sp.y, pos.z - sp.z);
        expect(dist).toBeGreaterThanOrEqual(2.5);
      }
    }

    props.dispose();
  });

  it("syncs all 4 interactive hazard types including spark_mine, animates them, and disposes detonated hazards cleanly", () => {
    const world = new SdfWorld(7331, "canyon_arch");
    const spawns = world.findSpawnPoints(4);
    const placements = world.findHazardPoints(spawns);
    const hazards: HazardState[] = placements.map((p, idx) => ({
      id: `haz-${idx}`,
      type: p.type,
      position: { ...p.position },
      radius: p.radius,
      active: true,
    }));

    const hazardTypes = new Set(hazards.map((h) => h.type));
    expect(hazardTypes.has("blast_barrel")).toBe(true);
    expect(hazardTypes.has("spark_mine")).toBe(true);
    expect(hazardTypes.has("steam_geyser")).toBe(true);
    expect(hazardTypes.has("thorn_patch")).toBe(true);

    const props = new EnvironmentProps(world, 1.5, spawns);
    props.syncHazards(hazards, 0.5);

    const hazardGroup = props.group.getObjectByName("interactive_hazards");
    expect(hazardGroup).toBeDefined();
    expect(hazardGroup?.children.length).toBe(hazards.length);

    // Strictly sculpted non-cube hazard visuals
    const hazardMeshes = hazardGroup ? collectAllMeshes(hazardGroup) : [];
    expect(hazardMeshes.length).toBeGreaterThan(0);
    for (const m of hazardMeshes) {
      expect(m.geometry.type).not.toBe("BoxGeometry");
    }

    // Animate across elapsed time without throwing
    props.syncHazards(hazards, 2.25);

    // Detonate the first Blast Barrel and first Spark Mine -> must remove and dispose their geometries & materials
    const barrel = hazards.find((h) => h.type === "blast_barrel");
    const mine = hazards.find((h) => h.type === "spark_mine");
    const thorn = hazards.find((h) => h.type === "thorn_patch");
    expect(barrel).toBeDefined();
    expect(mine).toBeDefined();
    expect(thorn).toBeDefined();
    if (!barrel || !mine || !thorn) return;

    const barrelObj = hazardGroup?.getObjectByName(`hazard_${barrel.id}`);
    const mineObj = hazardGroup?.getObjectByName(`hazard_${mine.id}`);
    const thornObj = hazardGroup?.getObjectByName(`hazard_${thorn.id}`);
    expect(barrelObj).toBeDefined();
    expect(mineObj).toBeDefined();
    expect(thornObj).toBeDefined();

    // Verify Spark Mine has dark metallic dome, pulsing crimson LED beacon, shared pulsing prongs, and glowing sensor ring
    const mineBeacon = mineObj?.getObjectByName("spark_mine_beacon");
    const mineRing = mineObj?.getObjectByName("spark_mine_ring");
    expect(mineBeacon).toBeInstanceOf(THREE.Mesh);
    expect(mineRing).toBeInstanceOf(THREE.Mesh);
    if (mineBeacon instanceof THREE.Mesh && mineBeacon.material instanceof THREE.MeshStandardMaterial) {
      expect(mineBeacon.material.emissive.r).toBeGreaterThan(0.7);
      expect(mineBeacon.material.emissive.r).toBeGreaterThan(mineBeacon.material.emissive.b * 2);
    }

    const collectUniqueMaterials = (root: THREE.Object3D): THREE.Material[] => {
      const mats = new Set<THREE.Material>();
      for (const m of collectAllMeshes(root)) {
        if (Array.isArray(m.material)) {
          for (const item of m.material) mats.add(item);
        } else {
          mats.add(m.material);
        }
      }
      return Array.from(mats);
    };

    // All 6 spark_mine cast-iron prongs must share a single pulsing material (zero orphaned clone)
    const mineProngMats = new Set(
      (mineObj ? collectAllMeshes(mineObj) : [])
        .filter(
          (m) =>
            m.geometry.type === "CylinderGeometry" &&
            m.name !== "spark_mine_dome" &&
            m.position.y > 0.3 &&
            m.position.y < 0.4,
        )
        .map((m) => m.material),
    );
    expect(mineProngMats.size).toBe(1);

    // All 10 thorn_patch cone thorns must share a single material (zero orphaned clone)
    const thornConeMats = new Set(
      (thornObj ? collectAllMeshes(thornObj) : [])
        .filter((m) => m.geometry.type === "ConeGeometry")
        .map((m) => m.material),
    );
    expect(thornConeMats.size).toBe(1);

    const barrelMineGeos = [
      ...(barrelObj ? collectAllMeshes(barrelObj) : []),
      ...(mineObj ? collectAllMeshes(mineObj) : []),
    ].map((m) => m.geometry);
    const sharedGeoSpies = barrelMineGeos
      .filter((g) => Boolean(g.userData.isSharedPropAsset))
      .map((g) => vi.spyOn(g, "dispose"));
    const uniqueGeoSpies = barrelMineGeos
      .filter((g) => !g.userData.isSharedPropAsset)
      .map((g) => vi.spyOn(g, "dispose"));
    const mineMatDisposeSpies = (mineObj ? collectUniqueMaterials(mineObj) : [])
      .filter((mat) => !mat.userData.isSharedPropAsset)
      .map((mat) => vi.spyOn(mat, "dispose"));
    const sharedMatSpies = (mineObj ? collectUniqueMaterials(mineObj) : [])
      .filter((mat) => Boolean(mat.userData.isSharedPropAsset))
      .map((mat) => vi.spyOn(mat, "dispose"));
    const thornMatDisposeSpies = (thornObj ? collectUniqueMaterials(thornObj) : []).map((mat) =>
      vi.spyOn(mat, "dispose"),
    );
    expect(sharedGeoSpies.length).toBeGreaterThan(2);
    expect(mineMatDisposeSpies.length).toBeGreaterThanOrEqual(2);
    expect(thornMatDisposeSpies.length).toBeGreaterThan(1);

    const updatedHazards = hazards.map((h) =>
      h.id === barrel.id || h.id === mine.id ? { ...h, active: false } : h,
    );
    props.syncHazards(updatedHazards, 3.0);

    expect(hazardGroup?.children.length).toBe(hazards.length - 2);
    // Shared hazard geometries stay pooled until EnvironmentProps.dispose()
    for (const spy of sharedGeoSpies) {
      expect(spy).not.toHaveBeenCalled();
    }
    for (const spy of uniqueGeoSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    // Per-hazard dynamic pulsing materials dispose immediately on detonation
    for (const spy of mineMatDisposeSpies) {
      expect(spy).toHaveBeenCalled();
    }

    props.dispose();
    for (const spy of [...sharedGeoSpies, ...sharedMatSpies, ...thornMatDisposeSpies]) {
      expect(spy).toHaveBeenCalled();
    }
  });

  it("scales instanced scenery cleanly across 144m grand worlds with lush density and zero BoxGeometry", () => {
    const grandWorld = new SdfWorld(8842, "emerald_spire", "grand");
    const spawns = grandWorld.findSpawnPoints(4);
    const props = new EnvironmentProps(grandWorld, 1.5, spawns);

    const counts = props.getPropCounts();
    expect(counts.trees).toBeGreaterThanOrEqual(30);
    expect(counts.flora).toBeGreaterThanOrEqual(160);
    expect(counts.boulders).toBeGreaterThanOrEqual(75);
    expect(counts.landmarks).toBeGreaterThanOrEqual(17);

    const positions = props.getVisiblePropPositions();
    const maxX = Math.max(...positions.map((p) => p.x));
    const maxZ = Math.max(...positions.map((p) => p.z));
    // Must spread well past the 60m duel boundary onto the 144m grand island
    expect(maxX).toBeGreaterThan(95);
    expect(maxZ).toBeGreaterThan(95);

    for (const mesh of collectAllMeshes(props.group)) {
      expect(mesh.geometry.type).not.toBe("BoxGeometry");
    }

    props.dispose();
  });

  it("prunes scenery props whose supporting terrain was carved away so nothing floats in mid-air", () => {
    const world = new SdfWorld(9001, "twin_pillars");
    const spawns = world.findSpawnPoints(4);
    const props = new EnvironmentProps(world, 1.5, spawns);

    const beforePositions = props.getVisiblePropPositions();
    expect(beforePositions.length).toBeGreaterThan(50);

    // Blast a 4.5m crater right under the first placed prop
    const victim = beforePositions[0];
    expect(victim).toBeDefined();
    if (!victim) return;

    world.applyCarve({
      shape: "sphere",
      center: { x: victim.x, y: victim.y - 0.5, z: victim.z },
      radius: 4.5,
    });

    const prunedCount = props.pruneAfterCarve(world, 1.5);
    expect(prunedCount).toBeGreaterThanOrEqual(1);
    expect(props.getVisiblePropPositions().length).toBe(
      beforePositions.length - prunedCount,
    );

    // Calling pruneAfterCarve again with no new carves prunes 0
    expect(props.pruneAfterCarve(world, 1.5)).toBe(0);

    props.dispose();
  });

  it("scales WorldScene metrics dynamically for 60m Duel and 144m Grand maps and builds ocean shader", () => {
    const duel = computeWorldSceneMetrics(60);
    expect(duel.oceanSpan).toBe(420);
    expect(duel.shadowHalf).toBeCloseTo(60 * 0.62, 3);
    expect(duel.fogDensity).toBeCloseTo(0.0038, 5);
    expect(duel.isletMinDist).toBeCloseTo(60 * 1.15, 2);
    expect(duel.isletMaxDist).toBeCloseTo(60 * 1.6, 2);

    const grand = computeWorldSceneMetrics(144);
    expect(grand.oceanSpan).toBeCloseTo(144 * 4.5, 2);
    expect(grand.shadowHalf).toBeCloseTo(144 * 0.62, 3);
    expect(grand.fogDensity).toBeCloseTo(0.0022, 5);
    expect(grand.isletMinDist).toBeCloseTo(144 * 1.15, 2);
    expect(grand.isletMaxDist).toBeCloseTo(144 * 1.6, 2);
    expect(grand.cloudRadius).toBeGreaterThan(duel.cloudRadius * 1.8);

    const mat = createOceanShaderMaterial(new THREE.Vector3(0.6, 0.7, 0.4));
    expect(mat).toBeInstanceOf(THREE.ShaderMaterial);
    expect(mat.uniforms.uTime).toBeDefined();
    expect(mat.uniforms.uSunDir).toBeDefined();
    expect(mat.uniforms.uShallowColor).toBeDefined();
    expect(mat.uniforms.uDeepColor).toBeDefined();
    expect(mat.uniforms.uFoamColor).toBeDefined();
    expect(mat.vertexShader).toContain("uTime");
    expect(mat.fragmentShader).toContain("uFoamColor");
    mat.dispose();
  });

  it("places watchtower, ruin_arch, and gnarled_pine landmarks on mountain_spine, swaps procedural fallbacks for cached GLB clones, and prunes cleanly on carve", () => {
    const world = new SdfWorld(4242, "mountain_spine");
    const spawns = world.findSpawnPoints(4);
    const props = new EnvironmentProps(world, 1.5, spawns);

    const watchtowerGroup = props.group.getObjectByName("watchtower_0");
    const archGroup = props.group.getObjectByName("ruin_arch_1");
    const pineGroup = props.group.getObjectByName("gnarled_pine_2");
    expect(watchtowerGroup).toBeInstanceOf(THREE.Group);
    expect(archGroup).toBeInstanceOf(THREE.Group);
    expect(pineGroup).toBeInstanceOf(THREE.Group);

    // Strictly zero BoxGeometry in procedural fallbacks
    for (const mesh of collectAllMeshes(props.group)) {
      expect(mesh.geometry.type).not.toBe("BoxGeometry");
    }

    if (watchtowerGroup instanceof THREE.Group) {
      const fallbackMeshes = collectAllMeshes(watchtowerGroup);
      expect(fallbackMeshes.length).toBeGreaterThan(0);
      const sharedFallbackSpies = fallbackMeshes
        .filter((m) => Boolean(m.geometry.userData.isSharedPropAsset))
        .map((m) => vi.spyOn(m.geometry, "dispose"));
      expect(sharedFallbackSpies.length).toBeGreaterThan(0);

      // Attach a cached GLB clone -> detaches procedural fallback while preserving shared landmark pool & protecting cached GLB template
      const cachedTemplateGeo = new THREE.CylinderGeometry(0.5, 0.6, 3.0, 8);
      const cachedTemplateMat = new THREE.MeshStandardMaterial({ color: 0x8b6b4d });
      const templateGeoSpy = vi.spyOn(cachedTemplateGeo, "dispose");
      const templateMatSpy = vi.spyOn(cachedTemplateMat, "dispose");

      const glbClone = new THREE.Group();
      glbClone.name = "glb_prop_watchtower";
      glbClone.userData.isCachedGlbClone = true;
      glbClone.add(new THREE.Mesh(cachedTemplateGeo, cachedTemplateMat));

      attachLandmarkGlb(watchtowerGroup, glbClone);
      for (const spy of sharedFallbackSpies) {
        expect(spy).not.toHaveBeenCalled();
      }
      expect(watchtowerGroup.getObjectByName("glb_prop_watchtower")).toBe(glbClone);

      // Carve right under the watchtower -> pruned cleanly & detached without corrupting cached template
      world.applyCarve({
        shape: "sphere",
        center: {
          x: watchtowerGroup.position.x,
          y: watchtowerGroup.position.y - 0.5,
          z: watchtowerGroup.position.z,
        },
        radius: 4.0,
      });
      const pruned = props.pruneAfterCarve(world, 1.5);
      expect(pruned).toBeGreaterThanOrEqual(1);
      expect(watchtowerGroup.visible).toBe(false);
      expect(watchtowerGroup.parent).toBeNull();
      expect(templateGeoSpy).not.toHaveBeenCalled();
      expect(templateMatSpy).not.toHaveBeenCalled();

      props.dispose();
      for (const spy of sharedFallbackSpies) {
        expect(spy).toHaveBeenCalledTimes(1);
      }
      expect(templateGeoSpy).not.toHaveBeenCalled();
      expect(templateMatSpy).not.toHaveBeenCalled();

      cachedTemplateGeo.dispose();
      cachedTemplateMat.dispose();
    } else {
      props.dispose();
    }
  });
});

describe("Strict Camera-to-Critter Prop Clearing", () => {
  const baseQuery: AimOcclusionQuery = {
    cameraPos: { x: 0, y: 7, z: -6 },
    critterPos: { x: 0, y: 5, z: 0 },
  };

  it("hides tree, landmark, and boulder strictly between camera and critter or enveloping the camera lens", () => {
    // Strictly between cameraPos (z = -6) and critterPos (z = 0)
    expect(shouldHidePropForAim({ x: 0, y: 4.5, z: -3 }, "tree", baseQuery)).toBe(true);
    expect(shouldHidePropForAim({ x: 0.5, y: 4.5, z: -3.5 }, "landmark", baseQuery)).toBe(true);
    expect(shouldHidePropForAim({ x: 0, y: 5.5, z: -3 }, "boulder", baseQuery)).toBe(true);

    // Tall tree base below camera line whose upper canopy (up to +4.6m) blocks the camera-to-critter ray
    expect(shouldHidePropForAim({ x: 0.4, y: 2.6, z: -4 }, "tree", baseQuery)).toBe(true);

    // Enveloping the camera lens within -0.8m behind cameraPos
    expect(shouldHidePropForAim({ x: 0, y: 5.0, z: -6.5 }, "tree", baseQuery)).toBe(true);
    expect(shouldHidePropForAim({ x: 0.2, y: 5.0, z: -6.4 }, "landmark", baseQuery)).toBe(true);
    expect(shouldHidePropForAim({ x: 0, y: 6.2, z: -6.5 }, "boulder", baseQuery)).toBe(true);
  });

  it("never hides props ahead of the critter (zero forward corridor)", () => {
    // Even 0.5m, 2m, or 12m directly in front of the critter must stay visible
    expect(shouldHidePropForAim({ x: 0, y: 5.0, z: 0.5 }, "tree", baseQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: 0, y: 5.0, z: 2.0 }, "tree", baseQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: 0, y: 4.5, z: 12.0 }, "tree", baseQuery)).toBe(false);

    expect(shouldHidePropForAim({ x: 0, y: 5.0, z: 0.5 }, "landmark", baseQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: 0, y: 5.0, z: 2.0 }, "landmark", baseQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: 0, y: 4.5, z: 12.0 }, "landmark", baseQuery)).toBe(false);

    expect(shouldHidePropForAim({ x: 0, y: 5.2, z: 0.5 }, "boulder", baseQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: 0, y: 5.2, z: 2.0 }, "boulder", baseQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: 0, y: 5.2, z: 12.0 }, "boulder", baseQuery)).toBe(false);

    // Elevated prop ahead of critter on a sloped camera ray must not sneak in via midY tilt
    expect(shouldHidePropForAim({ x: 0, y: 9.0, z: 0.5 }, "tree", baseQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: 0, y: 8.5, z: 0.8 }, "landmark", baseQuery)).toBe(false);
  });

  it("does not hide props off to the side, vertically clear, behind camera beyond -0.8m, or in First-Person", () => {
    // Off to the side beyond tight per-category radius (tree 2.2, landmark 2.4, boulder 1.6)
    expect(shouldHidePropForAim({ x: 2.6, y: 5.0, z: -3.0 }, "tree", baseQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: -2.8, y: 5.0, z: -3.0 }, "landmark", baseQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: 2.0, y: 5.5, z: -3.0 }, "boulder", baseQuery)).toBe(false);

    // Far above or far below the camera-to-critter segment vertically
    expect(shouldHidePropForAim({ x: 0, y: 12.0, z: -3.0 }, "tree", baseQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: 0, y: -2.0, z: -3.0 }, "tree", baseQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: 0, y: 10.5, z: -3.0 }, "boulder", baseQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: 0, y: 2.0, z: -3.0 }, "boulder", baseQuery)).toBe(false);

    // Behind camera beyond -0.8m
    expect(shouldHidePropForAim({ x: 0, y: 5.0, z: -7.2 }, "tree", baseQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: 0, y: 5.0, z: -7.5 }, "landmark", baseQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: 0, y: 6.2, z: -7.2 }, "boulder", baseQuery)).toBe(false);

    // Degenerate / First-Person segment where cameraPos equals critter pivot H
    const firstPersonQuery: AimOcclusionQuery = {
      cameraPos: { x: 0, y: 5.9, z: 0 },
      critterPos: { x: 0, y: 5.0, z: 0 },
    };
    expect(shouldHidePropForAim({ x: 0, y: 5.0, z: 0 }, "tree", firstPersonQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: 0, y: 5.0, z: 0 }, "landmark", firstPersonQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: 0, y: 5.0, z: 0 }, "boulder", firstPersonQuery)).toBe(false);
  });

  it("always returns false for flora and handles non-finite coordinates safely", () => {
    expect(shouldHidePropForAim({ x: 0, y: 5, z: -3 }, "flora", baseQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: 0, y: 6.5, z: -6 }, "flora", baseQuery)).toBe(false);
    expect(shouldHidePropForAim({ x: 0, y: 5, z: 0 }, "flora", baseQuery)).toBe(false);

    expect(shouldHidePropForAim({ x: Number.NaN, y: 5, z: -3 }, "tree", baseQuery)).toBe(false);
    expect(
      shouldHidePropForAim({ x: 0, y: 5, z: -3 }, "tree", {
        ...baseQuery,
        cameraPos: { x: Number.POSITIVE_INFINITY, y: 7, z: -6 },
      }),
    ).toBe(false);
    expect(
      shouldHidePropForAim({ x: 0, y: 5, z: -3 }, "tree", {
        ...baseQuery,
        critterPos: { x: 0, y: Number.NEGATIVE_INFINITY, z: 0 },
      }),
    ).toBe(false);
  });

  it("temporarily hides trees, boulders, and landmarks strictly between camera and critter without changing getPropCounts, restores exact matrices on null/move-away, and never revives carved props", () => {
    const world = new SdfWorld(4242, "mountain_spine");
    const spawns = world.findSpawnPoints(4);
    const props = new EnvironmentProps(world, 1.5, spawns);

    const initialCounts = props.getPropCounts();
    const initialVisiblePositions = props.getVisiblePropPositions();

    const sceneryGroup = props.group.getObjectByName("scenery_props");
    expect(sceneryGroup).toBeInstanceOf(THREE.Group);

    const watchtower = props.group.getObjectByName("watchtower_0");
    expect(watchtower).toBeInstanceOf(THREE.Group);
    if (!(watchtower instanceof THREE.Group)) {
      props.dispose();
      return;
    }

    // Snapshot all non-zero instanced matrices before any occlusion
    const instancedMeshes: THREE.InstancedMesh[] = [];
    if (sceneryGroup) {
      for (const child of sceneryGroup.children) {
        if (child instanceof THREE.InstancedMesh) {
          instancedMeshes.push(child);
        }
      }
    }
    expect(instancedMeshes.length).toBeGreaterThan(0);

    const snapshotMatrices = (): Map<THREE.InstancedMesh, Float32Array> => {
      const map = new Map<THREE.InstancedMesh, Float32Array>();
      for (const mesh of instancedMeshes) {
        map.set(mesh, new Float32Array(mesh.instanceMatrix.array as Float32Array));
      }
      return map;
    };

    const originalSnapshots = snapshotMatrices();

    // Watchtower AHEAD of the critter must stay visible
    const watchtowerAheadQuery: AimOcclusionQuery = {
      cameraPos: {
        x: watchtower.position.x,
        y: watchtower.position.y + 2.0,
        z: watchtower.position.z - 10.0,
      },
      critterPos: {
        x: watchtower.position.x,
        y: watchtower.position.y,
        z: watchtower.position.z - 5.0,
      },
    };
    props.updateAimOcclusion(watchtowerAheadQuery);
    expect(watchtower.visible).toBe(true);

    // Place camera behind watchtower and critter in front of watchtower so watchtower sits strictly between them
    const watchtowerBetweenQuery: AimOcclusionQuery = {
      cameraPos: {
        x: watchtower.position.x,
        y: watchtower.position.y + 2.0,
        z: watchtower.position.z - 4.0,
      },
      critterPos: {
        x: watchtower.position.x,
        y: watchtower.position.y,
        z: watchtower.position.z + 4.0,
      },
    };

    const hiddenCount = props.updateAimOcclusion(watchtowerBetweenQuery);
    expect(hiddenCount).toBeGreaterThanOrEqual(1);
    // Bayer screen-door dithering keeps watchtower visible while lowering its uLandmarkOcclusion uniform
    expect(watchtower.visible).toBe(true);
    let ditheredLandmarkMaterials = 0;
    watchtower.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          const occ = m?.userData?.occlusionUniform as { value: number } | undefined;
          if (occ && occ.value < 0.3) {
            ditheredLandmarkMaterials += 1;
          }
        }
      }
    });
    expect(ditheredLandmarkMaterials).toBeGreaterThan(0);
    // Counts and visible anchor positions must remain strictly unchanged
    expect(props.getPropCounts()).toEqual(initialCounts);
    expect(props.getVisiblePropPositions().length).toBe(initialVisiblePositions.length);

    // Position camera behind a real visible instanced tree so it sits strictly between camera and critter
    const treePos = initialVisiblePositions[0];
    expect(treePos).toBeDefined();
    if (!treePos) {
      props.dispose();
      return;
    }
    const treeBetweenQuery: AimOcclusionQuery = {
      cameraPos: { x: treePos.x, y: treePos.y + 2.0, z: treePos.z - 4.0 },
      critterPos: { x: treePos.x, y: treePos.y, z: treePos.z + 4.0 },
    };
    const treeHidden = props.updateAimOcclusion(treeBetweenQuery);
    expect(treeHidden).toBeGreaterThan(0);

    // Verify instanced occlusion sets aOcclusion attribute < 0.5 while leaving instanceMatrix intact
    let ditheredInstanceCount = 0;
    for (const mesh of instancedMeshes) {
      const occAttr = mesh.geometry.getAttribute("aOcclusion") as
        | THREE.InstancedBufferAttribute
        | undefined;
      if (!occAttr) continue;
      for (let i = 0; i < mesh.count; i++) {
        if (occAttr.getX(i) < 0.5) {
          ditheredInstanceCount += 1;
        }
      }
    }
    expect(ditheredInstanceCount).toBeGreaterThan(0);

    // Clearing with null restores all aOcclusion attributes & landmark occlusion uniforms to 1.0 and keeps exact matrices
    expect(props.updateAimOcclusion(null)).toBe(0);
    expect(watchtower.visible).toBe(true);
    watchtower.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          const occ = m?.userData?.occlusionUniform as { value: number } | undefined;
          if (occ) {
            expect(occ.value).toBeCloseTo(1.0, 5);
          }
        }
      }
    });
    for (const mesh of instancedMeshes) {
      const occAttr = mesh.geometry.getAttribute("aOcclusion") as
        | THREE.InstancedBufferAttribute
        | undefined;
      if (occAttr) {
        for (let i = 0; i < mesh.count; i++) {
          expect(occAttr.getX(i)).toBeCloseTo(1.0, 5);
        }
      }
      const origArr = originalSnapshots.get(mesh);
      if (!origArr) continue;
      const curArr = mesh.instanceMatrix.array as Float32Array;
      expect(curArr.length).toBe(origArr.length);
      for (let i = 0; i < origArr.length; i++) {
        expect(curArr[i]).toBeCloseTo(origArr[i] ?? 0, 5);
      }
    }

    // Re-dither watchtower with camera occlusion, then permanently carve under it -> must NEVER be revived by updateAimOcclusion(null)
    expect(props.updateAimOcclusion(watchtowerBetweenQuery)).toBeGreaterThanOrEqual(1);

    world.applyCarve({
      shape: "sphere",
      center: {
        x: watchtower.position.x,
        y: watchtower.position.y - 0.5,
        z: watchtower.position.z,
      },
      radius: 4.5,
    });
    const pruned = props.pruneAfterCarve(world, 1.5);
    expect(pruned).toBeGreaterThanOrEqual(1);
    expect(watchtower.visible).toBe(false);
    expect(watchtower.parent).toBeNull();

    // Clearing aim occlusion must NEVER revive permanently pruned watchtower or pruned instanced props
    const prunedPositionsCount = props.getVisiblePropPositions().length;
    expect(prunedPositionsCount).toBe(initialVisiblePositions.length - pruned);
    expect(props.updateAimOcclusion(null)).toBe(0);
    expect(watchtower.visible).toBe(false);
    expect(watchtower.parent).toBeNull();
    expect(props.getVisiblePropPositions().length).toBe(prunedPositionsCount);

    // Also verify permanently pruned instanced props stay zero-matrix after occlusion hide + null restore
    const prunedSnapshot = snapshotMatrices();
    props.updateAimOcclusion(treeBetweenQuery);
    expect(props.updateAimOcclusion(null)).toBe(0);
    for (const mesh of instancedMeshes) {
      const afterPruneArr = prunedSnapshot.get(mesh);
      if (!afterPruneArr) continue;
      const curArr = mesh.instanceMatrix.array as Float32Array;
      for (let i = 0; i < afterPruneArr.length; i++) {
        expect(curArr[i]).toBeCloseTo(afterPruneArr[i] ?? 0, 5);
      }
    }

    props.dispose();
  });

  it("enforces 4-point perimeter footing checks and slight base embed on wide landmarks across twin_pillars and mountain_spine", () => {
    for (const theme of ["twin_pillars", "mountain_spine"] as const) {
      const world = new SdfWorld(4242, theme);
      const spawns = world.findSpawnPoints(4);
      const props = new EnvironmentProps(world, 1.5, spawns);

      const scenery = props.group.getObjectByName("scenery_props");
      expect(scenery).toBeInstanceOf(THREE.Group);

      const wideLandmarks: THREE.Group[] = [];
      scenery?.traverse((obj) => {
        if (
          obj instanceof THREE.Group &&
          /^(watchtower|ruin_arch|gnarled_pine)_\d+$/.test(obj.name)
        ) {
          wideLandmarks.push(obj);
        }
      });

      expect(wideLandmarks.length).toBeGreaterThanOrEqual(3);
      for (const landmark of wideLandmarks) {
        const sy = world.getSurfaceY(landmark.position.x, landmark.position.z);
        expect(sy).not.toBeNull();
        if (sy === null) continue;

        const footing = hasSolidLandmarkFooting(
          world,
          { x: landmark.position.x, y: sy, z: landmark.position.z },
          1.15,
        );
        expect(footing.supported).toBe(true);
        // Embedded slightly below center surface so sloped crests never expose gaps under bases
        expect(landmark.position.y).toBeLessThan(sy - 0.05);
        expect(landmark.position.y).toBeGreaterThanOrEqual(sy - 0.4);
      }

      // Sheer out-of-island / non-finite positions must fail footing validation
      expect(
        hasSolidLandmarkFooting(world, { x: 1, y: 12, z: 1 }, 1.15).supported,
      ).toBe(false);
      expect(
        hasSolidLandmarkFooting(
          world,
          { x: Number.NaN, y: 8, z: 20 },
          1.15,
        ).supported,
      ).toBe(false);

      props.dispose();
    }
  });

  it("adapts instanced pine, shrub, and flora palettes per biome and builds 5-blade grass tufts + flattened grounded wildflowers", () => {
    const collectBiomeFoliageStats = (
      theme: "canyon_arch" | "mountain_spine",
    ): {
      pineRB: number;
      shrubRB: number;
      tuftVerts: number;
      tuftIndices: number;
      tuftMinY: number;
      flowerFlatRatio: number;
    } => {
      const world = new SdfWorld(4242, theme);
      const spawns = world.findSpawnPoints(4);
      const props = new EnvironmentProps(world, 1.5, spawns);
      const scenery = props.group.getObjectByName("scenery_props");

      const instanced: THREE.InstancedMesh[] = [];
      scenery?.traverse((obj) => {
        if (obj instanceof THREE.InstancedMesh) {
          instanced.push(obj);
        }
      });

      const avgColor = (
        meshes: readonly THREE.InstancedMesh[],
      ): { r: number; g: number; b: number } => {
        const col = new THREE.Color();
        let r = 0;
        let g = 0;
        let b = 0;
        let n = 0;
        for (const m of meshes) {
          if (!m.instanceColor) continue;
          for (let i = 0; i < m.count; i++) {
            m.getColorAt(i, col);
            r += col.r;
            g += col.g;
            b += col.b;
            n += 1;
          }
        }
        return n > 0 ? { r: r / n, g: g / n, b: b / n } : { r: 0, g: 0, b: 0 };
      };

      const pineMeshes = instanced.filter(
        (m) => m.geometry.type === "IcosahedronGeometry" && m.castShadow,
      );
      const shrubMeshes = instanced.filter(
        (m) => m.geometry.type === "IcosahedronGeometry" && !m.castShadow,
      );
      const tuftMesh = instanced.find(
        (m) => m.geometry.type === "BufferGeometry",
      );
      const flowerMesh = instanced.find(
        (m) => m.geometry.type === "OctahedronGeometry",
      );

      expect(pineMeshes.length).toBeGreaterThanOrEqual(3);
      expect(shrubMeshes.length).toBe(1);
      expect(tuftMesh).toBeDefined();
      expect(flowerMesh).toBeDefined();

      const pineRgb = avgColor(pineMeshes);
      const shrubRgb = avgColor(shrubMeshes);

      const tuftPos = tuftMesh?.geometry.getAttribute("position");
      const tuftIdx = tuftMesh?.geometry.getIndex();
      let tuftMinY = Number.POSITIVE_INFINITY;
      if (tuftPos instanceof THREE.BufferAttribute) {
        for (let i = 0; i < tuftPos.count; i++) {
          const y = tuftPos.getY(i);
          if (y < tuftMinY) tuftMinY = y;
        }
      }

      const mat = new THREE.Matrix4();
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      const scl = new THREE.Vector3();
      let flowerFlatRatio = 1;
      if (flowerMesh && flowerMesh.count > 0) {
        flowerMesh.getMatrixAt(0, mat);
        mat.decompose(pos, quat, scl);
        flowerFlatRatio = scl.y / Math.max(1e-5, scl.x);
      }

      props.dispose();
      return {
        pineRB: pineRgb.r / Math.max(1e-4, pineRgb.b),
        shrubRB: shrubRgb.r / Math.max(1e-4, shrubRgb.b),
        tuftVerts: tuftPos?.count ?? 0,
        tuftIndices: tuftIdx?.count ?? 0,
        tuftMinY,
        flowerFlatRatio,
      };
    };

    const canyon = collectBiomeFoliageStats("canyon_arch");
    const mountain = collectBiomeFoliageStats("mountain_spine");

    // Canyon golden-olive foliage must be dramatically warmer than alpine blue-spruce
    expect(canyon.pineRB).toBeGreaterThan(mountain.pineRB * 1.8);
    expect(canyon.shrubRB).toBeGreaterThan(mountain.shrubRB * 1.5);

    // Enriched 5-blade sculpted grass tuft cluster (5 * 7 = 35 verts, 5 * 18 = 90 indices, grounded y >= 0)
    expect(canyon.tuftVerts).toBe(35);
    expect(canyon.tuftIndices).toBe(90);
    expect(canyon.tuftMinY).toBeGreaterThanOrEqual(0);

    // Flattened nestled blossom cap (scale.y significantly shorter than scale.x)
    expect(canyon.flowerFlatRatio).toBeLessThan(0.6);
  });
});
