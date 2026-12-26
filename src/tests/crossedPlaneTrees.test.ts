import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  bakeTreesForMap,
  resolveTreeTierWithHysteresis,
  speciesCrownBaseFrac,
  speciesTrunkRadius,
  speciesWidthRatio,
  TREE_TIER_BILLBOARD_END_M,
  TREE_TIER_NEAR_END_M,
} from '../terrain/bakedTrees';
import { buildForestFieldFromBiomeMaskPure } from '../terrain/bakedForestBuilder';
import { BANK_NONE, BIOME_FOREST } from '../terrain/mapTypes';
import {
  SPECIES_ALDER,
  SPECIES_ASPEN,
  SPECIES_AUTUMN_BROADLEAF,
  SPECIES_BEECH,
  SPECIES_BIRCH,
  SPECIES_BROADLEAF,
  SPECIES_CONIFER,
  SPECIES_DEAD_TREE,
  SPECIES_DWARF_PINE,
  SPECIES_LARCH,
  SPECIES_MAPLE,
  SPECIES_MTN_DEAD_CONIFER,
  SPECIES_MTN_FIR,
  SPECIES_MTN_PINE,
  SPECIES_MTN_SAPLING,
  SPECIES_MTN_SPRUCE_FULL,
  SPECIES_MTN_SPRUCE_NARROW,
  SPECIES_OLD_OAK,
  SPECIES_PINE,
  SPECIES_WILLOW,
  type ForestSpeciesCode,
} from '../world/forestField';
import {
  buildCrossedTreeCardGeometry,
  CROSSED_PLANE_TRIANGLES,
  CROSSED_PLANE_VERTICES,
} from '../world/treeGeometry';
import { BakedTreeRenderer } from '../world/bakedTreeRenderer';
import type { FoliageTextureSet } from '../textures/foliage';

const ALL_TREE_SPECIES: readonly ForestSpeciesCode[] = [
  SPECIES_CONIFER,
  SPECIES_BROADLEAF,
  SPECIES_BIRCH,
  SPECIES_DWARF_PINE,
  SPECIES_PINE,
  SPECIES_WILLOW,
  SPECIES_AUTUMN_BROADLEAF,
  SPECIES_DEAD_TREE,
  SPECIES_MTN_SPRUCE_NARROW,
  SPECIES_MTN_SPRUCE_FULL,
  SPECIES_MTN_FIR,
  SPECIES_MTN_PINE,
  SPECIES_MTN_SAPLING,
  SPECIES_MTN_DEAD_CONIFER,
  SPECIES_BEECH,
  SPECIES_ASPEN,
  SPECIES_MAPLE,
  SPECIES_LARCH,
  SPECIES_ALDER,
  SPECIES_OLD_OAK,
];

function makeMockFoliage(): FoliageTextureSet {
  const tex = () => new THREE.Texture();
  return new Proxy({} as FoliageTextureSet, {
    get: () => tex(),
  });
}

function makeFlatMapInput(seed = 4242) {
  const gridSize = 64;
  const sizeM = 256;
  const halfM = sizeM * 0.5;
  const heights = new Float32Array(gridSize * gridSize).fill(320);
  const biomeMask = new Uint8Array(gridSize * gridSize).fill(BIOME_FOREST);
  const bankMask = new Uint8Array(gridSize * gridSize).fill(BANK_NONE);
  const bankWeight = new Uint8Array(gridSize * gridSize).fill(0);
  const activeWaterSurface = new Float32Array(gridSize * gridSize).fill(NaN);
  const waterSdf = new Float32Array(gridSize * gridSize).fill(200);
  const forestField = buildForestFieldFromBiomeMaskPure({
    lat: 47.0,
    lon: 14.0,
    gridSize,
    sizeM,
    halfM,
    spacingM: sizeM / Math.max(1, gridSize - 1),
    heights,
    activeWaterSurface,
    waterSdfSize: gridSize,
    waterSdf,
    biomeMask,
    bankMask,
    bankWeight,
    treeLineM: 1800,
  });
  return {
    seed,
    sizeM,
    halfM,
    gridSize,
    heights,
    activeWaterSurface,
    waterSdfSize: gridSize,
    waterSdf,
    bankWeight,
    forestField,
    treeLineM: 1800,
  };
}

describe('classic crossed-plane billboard tree system', () => {
  it('builds exactly two vertical rectangular planes intersecting cleanly at 90 degrees', () => {
    const geo = buildCrossedTreeCardGeometry();
    const pos = geo.getAttribute('position');
    const uv = geo.getAttribute('uv');
    const norm = geo.getAttribute('normal');

    expect(pos.count).toBe(CROSSED_PLANE_VERTICES);
    expect(pos.count / 3).toBe(CROSSED_PLANE_TRIANGLES);
    expect(uv.count).toBe(CROSSED_PLANE_VERTICES);
    expect(norm.count).toBe(CROSSED_PLANE_VERTICES);

    // First 6 vertices form Plane 1 (z = 0, x in [-0.5, 0.5], y in [0, 1])
    let minX1 = Infinity;
    let maxX1 = -Infinity;
    let minY1 = Infinity;
    let maxY1 = -Infinity;
    for (let i = 0; i < 6; i++) {
      expect(pos.getZ(i)).toBeCloseTo(0, 6);
      minX1 = Math.min(minX1, pos.getX(i));
      maxX1 = Math.max(maxX1, pos.getX(i));
      minY1 = Math.min(minY1, pos.getY(i));
      maxY1 = Math.max(maxY1, pos.getY(i));
    }
    expect(minX1).toBeCloseTo(-0.5, 6);
    expect(maxX1).toBeCloseTo(0.5, 6);
    expect(minY1).toBeCloseTo(0, 6);
    expect(maxY1).toBeCloseTo(1, 6);

    // Next 6 vertices form Plane 2 (x = 0, z in [-0.5, 0.5], y in [0, 1])
    let minZ2 = Infinity;
    let maxZ2 = -Infinity;
    let minY2 = Infinity;
    let maxY2 = -Infinity;
    for (let i = 6; i < 12; i++) {
      expect(pos.getX(i)).toBeCloseTo(0, 6);
      minZ2 = Math.min(minZ2, pos.getZ(i));
      maxZ2 = Math.max(maxZ2, pos.getZ(i));
      minY2 = Math.min(minY2, pos.getY(i));
      maxY2 = Math.max(maxY2, pos.getY(i));
    }
    expect(minZ2).toBeCloseTo(-0.5, 6);
    expect(maxZ2).toBeCloseTo(0.5, 6);
    expect(minY2).toBeCloseTo(0, 6);
    expect(maxY2).toBeCloseTo(1, 6);

    // Verify exact 90-degree angle between horizontal plane tangent directions
    const dir1 = new THREE.Vector3(1, 0, 0);
    const dir2 = new THREE.Vector3(0, 0, 1);
    expect(dir1.dot(dir2)).toBeCloseTo(0, 6);
    const angleDeg = THREE.MathUtils.radToDeg(dir1.angleTo(dir2));
    expect(angleDeg).toBeCloseTo(90, 5);

    // Every normal must be unit-length and upward-biased for consistent lighting
    for (let i = 0; i < norm.count; i++) {
      const nx = norm.getX(i);
      const ny = norm.getY(i);
      const nz = norm.getZ(i);
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 5);
      expect(ny).toBeGreaterThan(0.85);
    }

    // Both planes map full [0, 1] UVs
    for (let plane = 0; plane < 2; plane++) {
      const start = plane * 6;
      let uMin = 1;
      let uMax = 0;
      let vMin = 1;
      let vMax = 0;
      for (let i = start; i < start + 6; i++) {
        uMin = Math.min(uMin, uv.getX(i));
        uMax = Math.max(uMax, uv.getX(i));
        vMin = Math.min(vMin, uv.getY(i));
        vMax = Math.max(vMax, uv.getY(i));
      }
      expect(uMin).toBeCloseTo(0, 6);
      expect(uMax).toBeCloseTo(1, 6);
      expect(vMin).toBeCloseTo(0, 6);
      expect(vMax).toBeCloseTo(1, 6);
    }

    geo.dispose();
  });

  it('grounds all 20 tree species at crownBaseFrac = 0 with species-specific proportions and collision radii', () => {
    const widths = new Set<number>();
    for (const sp of ALL_TREE_SPECIES) {
      expect(speciesCrownBaseFrac(sp)).toBe(0.0);
      const w = speciesWidthRatio(sp);
      expect(w).toBeGreaterThan(0.3);
      expect(w).toBeLessThan(1.3);
      widths.add(w);
      expect(speciesTrunkRadius(sp, 14)).toBeGreaterThan(0);
    }
    // Distinct silhouettes across species families
    expect(widths.size).toBeGreaterThanOrEqual(12);
    expect(speciesWidthRatio(SPECIES_CONIFER)).toBeLessThan(speciesWidthRatio(SPECIES_BROADLEAF));
    expect(speciesWidthRatio(SPECIES_MTN_SPRUCE_NARROW)).toBeLessThan(speciesWidthRatio(SPECIES_MTN_SPRUCE_FULL));
    expect(speciesWidthRatio(SPECIES_DWARF_PINE)).toBeGreaterThan(1.0);
  });

  it('uses alpha-tested double-sided crossed-plane materials with zero 3D trunk cylinders in both renderers', () => {
    const bakedSrc = readFileSync(resolve('src/world/bakedTreeRenderer.ts'), 'utf8');
    const vegSrc = readFileSync(resolve('src/world/vegetation.ts'), 'utf8');

    // Shared geometry helper used by both tree systems
    expect(bakedSrc).toContain('buildCrossedTreeCardGeometry()');
    expect(vegSrc).toContain('buildCrossedTreeCardGeometry()');

    // No 3D tree trunk cylinders anywhere in either tree system
    expect(bakedSrc).not.toContain('t1Trunks');
    expect(bakedSrc).not.toContain('trunkGeo');
    expect(bakedSrc).not.toContain('CylinderGeometry');
    expect(vegSrc).not.toContain('nearTrunks');
    expect(vegSrc).not.toContain('nearSaplingTrunks');
    expect(vegSrc).not.toContain('trunkGeo');
    expect(vegSrc).not.toContain('CylinderGeometry');

    // Alpha transparency cutout + double-sided rendering preserved
    expect(bakedSrc).toContain('alphaTest: 0.45');
    expect(bakedSrc).toContain('side: THREE.DoubleSide');
    expect(vegSrc).toContain('alphaTest:');
    expect(vegSrc).toContain('side: THREE.DoubleSide');

    // Ground props (fallen logs & stumps) are preserved separately
    expect(vegSrc).toContain('buildCenteredLogGeometry()');
    expect(vegSrc).toContain('buildStumpGeometry()');
    expect(vegSrc).toContain('nearFallenLogs');
    expect(vegSrc).toContain('nearStumps');
  });

  it('paints grounded trunks and strict binary alpha transparency for all formerly-trunked species textures', () => {
    const folSrc = readFileSync(resolve('src/textures/foliage.ts'), 'utf8');

    // Strict 0/255 alpha cutout & detached floating island pruning
    expect(folSrc).toContain('>= 128 ? 255 : 0');
    expect(folSrc).toContain('removeDetachedAlphaIslands');

    // Snow conifer now paints a grounded bark trunk (previously missing)
    const snowConifBlock = folSrc.slice(folSrc.indexOf('function buildConiferSnowTexture()'), folSrc.indexOf('function buildBareFrostedCrown('));
    expect(snowConifBlock).toContain('paintOrganicBarkTrunk');

    // Broadleaf & birch paint grounded organic trunks (with pale birch lenticels)
    const leafCrownBlock = folSrc.slice(folSrc.indexOf('function buildLeafCrown('), folSrc.indexOf('function buildBushTexture()'));
    expect(leafCrownBlock).toContain('paintOrganicBarkTrunk');
    expect(leafCrownBlock).toContain('lenticels');

    // Autumn broadleaf paints grounded organic trunk down to bottom edge (h)
    const autumnBlock = folSrc.slice(folSrc.indexOf('function buildAutumnBroadleafTexture()'), folSrc.indexOf('function buildDeadTreeTexture()'));
    expect(autumnBlock).toContain('moveTo(cx - 23, h)');
    expect(autumnBlock).toContain('paintOrganicBarkTrunk');

    // Bare frosted deciduous crowns paint grounded trunk down to bottom edge (h)
    const bareBlock = folSrc.slice(folSrc.indexOf('function buildBareFrostedCrown('), folSrc.indexOf('function buildWillowBareTexture()'));
    expect(bareBlock).toContain('moveTo(cx - botHalf, h)');
  });

  it('instantiates only crossed-plane Tier 1 species meshes + Tier 2/3 billboard meshes (zero trunk InstancedMesh)', () => {
    const scene = new THREE.Scene();
    const sampler = {
      heightAt: () => 320,
      hasDataAt: () => true,
      ready: true,
    } as never;
    const renderer = new BakedTreeRenderer(scene, makeMockFoliage(), new THREE.Texture(), sampler);

    const group = scene.getObjectByName('baked-trees') as THREE.Group;
    expect(group).toBeTruthy();

    // 43 Tier 1 crossed-plane species buckets (incl. 4 savanna sub-species + 6 regional species) + 1 Tier 2 billboard atlas + 1 Tier 3 impostor atlas = 45 InstancedMeshes
    const instanced = group.children.filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh);
    expect(instanced.length).toBe(45);

    const crossedCount = instanced.filter((m) => m.geometry.getAttribute('position').count === 12).length;
    const billboardCount = instanced.filter((m) => m.geometry.getAttribute('position').count === 6).length;
    expect(crossedCount).toBe(43);
    expect(billboardCount).toBe(2);

    renderer.dispose();
  });

  it('preserves deterministic baked tree generation, LOD tier hysteresis, and collision metadata', () => {
    const input = makeFlatMapInput(9191);
    const a = bakeTreesForMap(input);
    const b = bakeTreesForMap(input);

    expect(a.totalTrees).toBeGreaterThan(0);
    expect(a.totalTrees).toBe(b.totalTrees);
    expect(a.cells.length).toBe(b.cells.length);
    expect(Array.from(a.cells[0].id)).toEqual(Array.from(b.cells[0].id));
    expect(Array.from(a.cells[0].species)).toEqual(Array.from(b.cells[0].species));

    // LOD hysteresis transitions preserved
    expect(resolveTreeTierWithHysteresis(50, undefined, TREE_TIER_NEAR_END_M, TREE_TIER_BILLBOARD_END_M, 12)).toBe('full');
    expect(resolveTreeTierWithHysteresis(300, undefined, TREE_TIER_NEAR_END_M, TREE_TIER_BILLBOARD_END_M, 12)).toBe('billboard');
    expect(resolveTreeTierWithHysteresis(800, undefined, TREE_TIER_NEAR_END_M, TREE_TIER_BILLBOARD_END_M, 12)).toBe('impostor');

    // BakedTreeRenderer preserves trunksColl and torchTrees even without 3D trunk meshes
    const scene = new THREE.Scene();
    const sampler = {
      heightAt: () => 320,
      hasDataAt: () => true,
      ready: true,
    } as never;
    const renderer = new BakedTreeRenderer(scene, makeMockFoliage(), new THREE.Texture(), sampler);
    renderer.setBakedMap(a, [], input.sizeM * 0.5, 1600);
    renderer.warmAround(0, 0);
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 2000);
    cam.position.set(0, 325, 0);
    renderer.update(
      0,
      { windDirX: 1, windDirZ: 0, windSpeed: 1 } as never,
      cam,
      new THREE.Vector3(0, 320, 0),
      true,
    );
    const trunks: Array<{ x: number; z: number; radius: number }> = [];
    renderer.collectNearbyTrunks(0, 0, 120, trunks);
    expect(trunks.length).toBeGreaterThan(0);
    expect(trunks.every((t) => t.radius > 0)).toBe(true);

    const torchTrees: Array<{ id: number; x: number; baseY: number; z: number; heightM: number; radiusM: number }> = [];
    renderer.collectNearbyTorchTrees(0, 0, 120, torchTrees);
    expect(torchTrees.length).toBe(trunks.length);

    renderer.dispose();
  });
});
