import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  bakeTreesForMap,
  decodeBakedTree,
  isBroadleafLikeSpecies,
  isConiferLikeSpecies,
  speciesCanopyColorRgb,
  speciesCrownBaseFrac,
  speciesTrunkRadius,
  speciesWidthRatio,
} from '../terrain/bakedTrees';
import { buildForestFieldFromBiomeMaskPure } from '../terrain/bakedForestBuilder';
import { BANK_NONE, BANK_REEDS, BIOME_FOREST, BIOME_WATER, MAP_DATA_VERSION } from '../terrain/mapTypes';
import { BILLBOARD_ATLAS_ROWS, BILLBOARD_SNOW_ROW_OFFSET } from '../textures/foliage';
import {
  FOREST_TYPE_BOREAL,
  FOREST_TYPE_BROADLEAF,
  FOREST_TYPE_MIXED,
  FOREST_TYPE_MOUNTAIN_CONIFER,
  FOREST_TYPE_RIPARIAN,
  FOREST_WEIGHT_COUNT,
  type ForestTypeCode,
} from '../world/biomeEcology';
import {
  ageWidthMultiplierForSpecies,
  ALL_ACTIVE_TREE_SPECIES,
  classifyTreeAgeStage,
  decodeTreeHeightM,
  generateCellInstances,
  getSpeciesBaseWidthRatio,
  sampleForestFieldUV,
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
  type ForestField,
  type ForestSpeciesCode,
} from '../world/forestField';
import { BakedTreeRenderer } from '../world/bakedTreeRenderer';
import type { FoliageTextureSet } from '../textures/foliage';

function makeWeightChannelIndex(ft: ForestTypeCode): number {
  switch (ft) {
    case FOREST_TYPE_BOREAL:
      return 0;
    case FOREST_TYPE_MIXED:
      return 2;
    case FOREST_TYPE_BROADLEAF:
      return 3;
    case FOREST_TYPE_RIPARIAN:
      return 5;
    case FOREST_TYPE_MOUNTAIN_CONIFER:
      return 6;
    default:
      return 2;
  }
}

function makeBiomeBakeInput(options: {
  seed: number;
  forestType: ForestTypeCode;
  sizeM?: number;
  gridSize?: number;
  elevM?: number;
  treeLineM?: number;
  densityByte?: number;
  withRiver?: boolean;
}) {
  const gridSize = options.gridSize ?? 64;
  const sizeM = options.sizeM ?? 384;
  const halfM = sizeM * 0.5;
  const elevM = options.elevM ?? 320;
  const treeLineM = options.treeLineM ?? 1800;
  const densityByte = options.densityByte ?? 210;

  const heights = new Float32Array(gridSize * gridSize).fill(elevM);
  const activeWaterSurface = new Float32Array(gridSize * gridSize).fill(NaN);
  const waterSdf = new Float32Array(gridSize * gridSize).fill(200);
  const bankWeight = new Uint8Array(gridSize * gridSize).fill(0);

  if (options.withRiver) {
    for (let gz = 0; gz < gridSize; gz++) {
      for (let gx = 0; gx < gridSize; gx++) {
        const wx = -halfM + (gx / (gridSize - 1)) * sizeM;
        const dist = Math.abs(wx);
        const idx = gz * gridSize + gx;
        waterSdf[idx] = dist;
        if (dist < 4) {
          activeWaterSurface[idx] = elevM - 1;
          heights[idx] = elevM - 2;
          bankWeight[idx] = 220;
        } else if (dist < 14) {
          bankWeight[idx] = Math.round(((14 - dist) / 10) * 140);
        }
      }
    }
  }

  const ffSize = 64;
  const total = ffSize * ffSize;
  const density = new Uint8Array(total).fill(densityByte);
  const species = new Uint8Array(total).fill(SPECIES_BROADLEAF);
  const heightScale = new Uint8Array(total).fill(150);
  const shrubDensity = new Uint8Array(total).fill(130);
  const forestType = new Uint8Array(total).fill(options.forestType);
  const heightFactor = new Uint8Array(total).fill(230);
  const typeWeights = new Uint8Array(total * FOREST_WEIGHT_COUNT);
  const ch = makeWeightChannelIndex(options.forestType);
  for (let i = 0; i < total; i++) {
    typeWeights[i * FOREST_WEIGHT_COUNT + ch] = 255;
  }

  const forestField: ForestField = {
    tile: { z: 12, x: 2048, y: 1400 },
    size: ffSize,
    density,
    species,
    heightScale,
    shrubDensity,
    forestType,
    heightFactor,
    typeWeights,
    coverage: 1.0,
  };

  return {
    seed: options.seed,
    sizeM,
    halfM,
    gridSize,
    heights,
    activeWaterSurface,
    waterSdfSize: gridSize,
    waterSdf,
    bankWeight,
    forestField,
    treeLineM,
  };
}

function decodeAllTrees(baked: ReturnType<typeof bakeTreesForMap>, elevM = 320) {
  const out = [];
  for (const cell of baked.cells) {
    for (let i = 0; i < cell.count; i++) {
      out.push(decodeBakedTree(cell, i, baked.cellSizeM, baked.seed, () => elevM));
    }
  }
  return out;
}

function countBySpecies(trees: ReturnType<typeof decodeAllTrees>): Map<ForestSpeciesCode, number> {
  const counts = new Map<ForestSpeciesCode, number>();
  for (const t of trees) {
    counts.set(t.species, (counts.get(t.species) ?? 0) + 1);
  }
  return counts;
}

function makeMockFoliage(): FoliageTextureSet {
  const tex = () => new THREE.Texture();
  return new Proxy({} as FoliageTextureSet, {
    get: () => tex(),
  });
}

describe('Complete Tree Ecosystem (Step 1)', () => {
  it('exposes 33 active species with distinct silhouettes, heights, trunk radii, and canopy colors', () => {
    expect(ALL_ACTIVE_TREE_SPECIES.length).toBe(33);
    const uniqueCodes = new Set(ALL_ACTIVE_TREE_SPECIES);
    expect(uniqueCodes.size).toBe(33);

    const widthRatios = new Set<number>();
    const canopyHexes = new Set<string>();
    for (const sp of ALL_ACTIVE_TREE_SPECIES) {
      expect(speciesWidthRatio(sp)).toBe(getSpeciesBaseWidthRatio(sp));
      expect(speciesCrownBaseFrac(sp)).toBe(0.0);
      expect(decodeTreeHeightM(128, sp)).toBeGreaterThan(1.5);
      expect(speciesTrunkRadius(sp, 16)).toBeGreaterThan(0.1);
      const [r, g, b] = speciesCanopyColorRgb(sp);
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThanOrEqual(1);
      expect(g).toBeGreaterThanOrEqual(0);
      expect(g).toBeLessThanOrEqual(1);
      expect(b).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThanOrEqual(1);
      widthRatios.add(Number(speciesWidthRatio(sp).toFixed(3)));
      canopyHexes.add(`${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)}`);
    }

    // Distinct species silhouettes and colors across the ecosystem
    expect(widthRatios.size).toBeGreaterThanOrEqual(12);
    expect(canopyHexes.size).toBe(33);

    // Relative species proportions
    expect(speciesWidthRatio(SPECIES_ASPEN)).toBeLessThan(speciesWidthRatio(SPECIES_BROADLEAF));
    expect(speciesWidthRatio(SPECIES_LARCH)).toBeLessThan(speciesWidthRatio(SPECIES_BEECH));
    expect(speciesWidthRatio(SPECIES_OLD_OAK)).toBeGreaterThan(speciesWidthRatio(SPECIES_CONIFER));
    expect(speciesTrunkRadius(SPECIES_OLD_OAK, 20)).toBeGreaterThan(speciesTrunkRadius(SPECIES_ASPEN, 20));
    expect(speciesTrunkRadius(SPECIES_OLD_OAK, 20)).toBeGreaterThan(speciesTrunkRadius(SPECIES_ALDER, 20));

    // Ecological family classification
    expect(isConiferLikeSpecies(SPECIES_LARCH)).toBe(true);
    expect(isBroadleafLikeSpecies(SPECIES_BEECH)).toBe(true);
    expect(isBroadleafLikeSpecies(SPECIES_MAPLE)).toBe(true);
    expect(isBroadleafLikeSpecies(SPECIES_ASPEN)).toBe(true);
    expect(isBroadleafLikeSpecies(SPECIES_ALDER)).toBe(true);
    expect(isBroadleafLikeSpecies(SPECIES_OLD_OAK)).toBe(true);

    // Atlas & map format contracts preserved
    expect(MAP_DATA_VERSION).toBe(13);
    expect(BILLBOARD_SNOW_ROW_OFFSET).toBe(33);
    expect(BILLBOARD_ATLAS_ROWS).toBe(66);
  });

  it('locks canopy width proportions to species-specific age stages', () => {
    expect(classifyTreeAgeStage(SPECIES_DEAD_TREE, 15)).toBe('dead');
    expect(classifyTreeAgeStage(SPECIES_MTN_DEAD_CONIFER, 15)).toBe('dead');
    expect(classifyTreeAgeStage(SPECIES_MTN_SAPLING, 6)).toBe('young');
    expect(classifyTreeAgeStage(SPECIES_OLD_OAK, 18)).toBe('old');

    expect(classifyTreeAgeStage(SPECIES_CONIFER, decodeTreeHeightM(10, SPECIES_CONIFER))).toBe('young');
    expect(classifyTreeAgeStage(SPECIES_CONIFER, decodeTreeHeightM(130, SPECIES_CONIFER))).toBe('mature');
    expect(classifyTreeAgeStage(SPECIES_CONIFER, decodeTreeHeightM(245, SPECIES_CONIFER))).toBe('old');

    expect(classifyTreeAgeStage(SPECIES_BROADLEAF, decodeTreeHeightM(10, SPECIES_BROADLEAF))).toBe('young');
    expect(classifyTreeAgeStage(SPECIES_BROADLEAF, decodeTreeHeightM(130, SPECIES_BROADLEAF))).toBe('mature');
    expect(classifyTreeAgeStage(SPECIES_BROADLEAF, decodeTreeHeightM(245, SPECIES_BROADLEAF))).toBe('old');

    // Young trees are slenderer than old trees within the same species
    const youngConiferMul = ageWidthMultiplierForSpecies(SPECIES_CONIFER, 'young', 0.5);
    const oldConiferMul = ageWidthMultiplierForSpecies(SPECIES_CONIFER, 'old', 0.5);
    expect(youngConiferMul).toBeLessThan(oldConiferMul);

    const youngBroadMul = ageWidthMultiplierForSpecies(SPECIES_BROADLEAF, 'young', 0.5);
    const oldBroadMul = ageWidthMultiplierForSpecies(SPECIES_BROADLEAF, 'old', 0.5);
    expect(youngBroadMul).toBeLessThan(oldBroadMul);

    // Even at old age, conifers and aspens remain strictly narrower than broadleafs & ancient oaks
    const oldConiferRatio = speciesWidthRatio(SPECIES_CONIFER) * ageWidthMultiplierForSpecies(SPECIES_CONIFER, 'old', 0.5);
    const oldAspenRatio = speciesWidthRatio(SPECIES_ASPEN) * ageWidthMultiplierForSpecies(SPECIES_ASPEN, 'old', 0.5);
    const oldBroadRatio = speciesWidthRatio(SPECIES_BROADLEAF) * ageWidthMultiplierForSpecies(SPECIES_BROADLEAF, 'old', 0.5);
    const oldOakRatio = speciesWidthRatio(SPECIES_OLD_OAK) * ageWidthMultiplierForSpecies(SPECIES_OLD_OAK, 'old', 0.5);

    expect(oldConiferRatio).toBeLessThan(oldBroadRatio);
    expect(oldAspenRatio).toBeLessThan(oldBroadRatio);
    expect(oldOakRatio).toBeGreaterThan(oldConiferRatio);
  });

  it('produces ecologically distinct populations for Boreal, Broadleaf, Mixed, Mountain Conifer, and Riparian stands', () => {
    // 1. Boreal taiga: Spruce + reachable Scots Pine + Larch + Birch/Aspen pioneers
    const boreal = decodeAllTrees(bakeTreesForMap(makeBiomeBakeInput({ seed: 1101, forestType: FOREST_TYPE_BOREAL })));
    const bCounts = countBySpecies(boreal);
    expect(boreal.length).toBeGreaterThan(1000);
    expect(bCounts.get(SPECIES_CONIFER) ?? 0).toBeGreaterThan(bCounts.get(SPECIES_BROADLEAF) ?? 0);
    expect(bCounts.get(SPECIES_PINE) ?? 0).toBeGreaterThan(20);
    expect(bCounts.get(SPECIES_LARCH) ?? 0).toBeGreaterThan(10);
    expect((bCounts.get(SPECIES_BIRCH) ?? 0) + (bCounts.get(SPECIES_ASPEN) ?? 0)).toBeGreaterThan(10);

    // 2. Temperate Broadleaf: Oak, Beech, Maple, healthy Autumn Broadleaf (>10%), Birch/Aspen, rare Old Oak in mature cores
    const broadleaf = decodeAllTrees(
      bakeTreesForMap(makeBiomeBakeInput({ seed: 2202, forestType: FOREST_TYPE_BROADLEAF, densityByte: 230 })),
    );
    const blCounts = countBySpecies(broadleaf);
    expect(broadleaf.length).toBeGreaterThan(1000);
    expect(blCounts.get(SPECIES_BROADLEAF) ?? 0).toBeGreaterThan(50);
    expect(blCounts.get(SPECIES_BEECH) ?? 0).toBeGreaterThan(50);
    expect(blCounts.get(SPECIES_MAPLE) ?? 0).toBeGreaterThan(50);
    expect(blCounts.get(SPECIES_AUTUMN_BROADLEAF) ?? 0).toBeGreaterThan(40);
    expect(blCounts.get(SPECIES_OLD_OAK) ?? 0).toBeGreaterThan(0);
    // Old Oaks should be rare veteran sentinels, not dominating the stand
    expect((blCounts.get(SPECIES_OLD_OAK) ?? 0) / broadleaf.length).toBeLessThan(0.05);

    // 3. Mixed Woods: genuine blend of conifers + deciduous species
    const mixed = decodeAllTrees(bakeTreesForMap(makeBiomeBakeInput({ seed: 3303, forestType: FOREST_TYPE_MIXED })));
    const mCounts = countBySpecies(mixed);
    let mixedConif = 0;
    let mixedBroad = 0;
    for (const t of mixed) {
      if (t.species === SPECIES_DEAD_TREE) continue;
      if (isConiferLikeSpecies(t.species)) mixedConif++;
      if (isBroadleafLikeSpecies(t.species)) mixedBroad++;
    }
    expect(mixedConif / mixed.length).toBeGreaterThan(0.2);
    expect(mixedBroad / mixed.length).toBeGreaterThan(0.3);
    expect(mCounts.get(SPECIES_BEECH) ?? 0).toBeGreaterThan(10);
    expect(mCounts.get(SPECIES_LARCH) ?? 0).toBeGreaterThan(10);

    // 4. Mountain Conifer: strictly pure conifers (+ subalpine Larch) and ZERO broadleaf leak
    const mtn = decodeAllTrees(
      bakeTreesForMap(makeBiomeBakeInput({ seed: 4404, forestType: FOREST_TYPE_MOUNTAIN_CONIFER, elevM: 1200 })),
    );
    const mtnCounts = countBySpecies(mtn);
    const forbiddenInMtn = new Set<ForestSpeciesCode>([
      SPECIES_BROADLEAF,
      SPECIES_BIRCH,
      SPECIES_WILLOW,
      SPECIES_AUTUMN_BROADLEAF,
      SPECIES_BEECH,
      SPECIES_MAPLE,
      SPECIES_ASPEN,
      SPECIES_ALDER,
      SPECIES_OLD_OAK,
    ]);
    for (const t of mtn) {
      expect(forbiddenInMtn.has(t.species)).toBe(false);
    }
    expect(mtnCounts.get(SPECIES_MTN_SPRUCE_NARROW) ?? 0).toBeGreaterThan(20);
    expect(mtnCounts.get(SPECIES_MTN_SPRUCE_FULL) ?? 0).toBeGreaterThan(20);
    expect(mtnCounts.get(SPECIES_MTN_FIR) ?? 0).toBeGreaterThan(20);
    expect(mtnCounts.get(SPECIES_MTN_PINE) ?? 0).toBeGreaterThan(10);

    // 5. Riparian: Willow, Alder, Birch, and Aspen near water banks
    const rip = decodeAllTrees(
      bakeTreesForMap(makeBiomeBakeInput({ seed: 5505, forestType: FOREST_TYPE_RIPARIAN, withRiver: true })),
    );
    const rCounts = countBySpecies(rip);
    expect(rCounts.get(SPECIES_WILLOW) ?? 0).toBeGreaterThan(20);
    expect(rCounts.get(SPECIES_ALDER) ?? 0).toBeGreaterThan(20);
    expect((rCounts.get(SPECIES_BIRCH) ?? 0) + (rCounts.get(SPECIES_ASPEN) ?? 0)).toBeGreaterThan(20);
    // Willow & Alder are allowed closer to banks than generic trees (4.5 m clearance)
    const minBankDistWillowOrAlder = Math.min(
      ...rip
        .filter((t) => t.species === SPECIES_WILLOW || t.species === SPECIES_ALDER)
        .map((t) => Math.abs(t.wx)),
    );
    expect(minBankDistWillowOrAlder).toBeLessThan(12);
  });

  it('clusters species into coherent sub-stands rather than uniform salt-and-pepper noise', () => {
    const trees = decodeAllTrees(
      bakeTreesForMap(makeBiomeBakeInput({ seed: 7777, forestType: FOREST_TYPE_MIXED, sizeM: 512, gridSize: 80 })),
    );
    const sampleTrees = trees.slice(0, Math.min(800, trees.length));
    const counts = new Map<number, number>();
    for (const t of sampleTrees) {
      counts.set(t.species, (counts.get(t.species) ?? 0) + 1);
    }
    let randomMatchProb = 0;
    for (const c of counts.values()) {
      const p = c / sampleTrees.length;
      randomMatchProb += p * p;
    }

    let sameSpeciesPairs = 0;
    let totalPairs = 0;
    for (let i = 0; i < sampleTrees.length; i++) {
      const a = sampleTrees[i];
      for (let j = i + 1; j < sampleTrees.length; j++) {
        const b = sampleTrees[j];
        const d = Math.hypot(a.wx - b.wx, a.wz - b.wz);
        if (d > 0.1 && d <= 18) {
          totalPairs++;
          if (a.species === b.species) sameSpeciesPairs++;
        }
      }
    }

    const neighborMatchRate = totalPairs > 0 ? sameSpeciesPairs / totalPairs : 0;
    expect(totalPairs).toBeGreaterThan(100);
    // Coherent groveNoise clustering must exceed independent random mixing
    expect(neighborMatchRate).toBeGreaterThan(randomMatchProb * 1.15);
  });

  it('preserves structured age height variation, density contrast, and deterministic renderer parity', () => {
    const input = makeBiomeBakeInput({ seed: 8888, forestType: FOREST_TYPE_BROADLEAF, sizeM: 256, gridSize: 64 });
    const bakeA = bakeTreesForMap(input);
    const bakeB = bakeTreesForMap(input);

    expect(bakeA.totalTrees).toBe(bakeB.totalTrees);
    const trees = decodeAllTrees(bakeA);
    const ages = new Set(trees.map((t) => t.ageStage));
    expect(ages.has('young')).toBe(true);
    expect(ages.has('mature')).toBe(true);
    expect(ages.has('old')).toBe(true);
    expect(ages.has('dead')).toBe(true);

    const heights = trees.map((t) => t.heightM);
    const minH = Math.min(...heights);
    const maxH = Math.max(...heights);
    expect(maxH - minH).toBeGreaterThan(10);

    // Sparse edge stands produce lower density than dense interior cores
    const edgeBake = bakeTreesForMap(
      makeBiomeBakeInput({ seed: 8888, forestType: FOREST_TYPE_BROADLEAF, sizeM: 256, gridSize: 64, densityByte: 75 }),
    );
    expect(edgeBake.totalTrees).toBeLessThan(bakeA.totalTrees * 0.55);

    // Renderer instantiates all 20 crossed-plane species + 2 billboard atlases with fixed Tier 1 geometry
    const scene = new THREE.Scene();
    const sampler = { heightAt: () => 320, hasDataAt: () => true, ready: true } as never;
    const renderer = new BakedTreeRenderer(scene, makeMockFoliage(), new THREE.Texture(), sampler);
    renderer.setBakedMap(bakeA, [], input.sizeM * 0.5, 1600);
    renderer.warmAround(0, 0);
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 2000);
    cam.position.set(0, 325, 0);
    renderer.update(0, { windDirX: 1, windDirZ: 0, windSpeed: 1 } as never, cam, new THREE.Vector3(0, 320, 0), true);

    const trunks: Array<{ x: number; z: number; radius: number }> = [];
    renderer.collectNearbyTrunks(0, 0, 100, trunks);
    expect(trunks.length).toBeGreaterThan(0);

    const group = scene.getObjectByName('baked-trees') as THREE.Group;
    const instanced = group.children.filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh);
    expect(instanced.length).toBe(35);
    renderer.dispose();
  });

  it('generates the new species in the forestField fallback generator as well', () => {
    const gridSize = 64;
    const sizeM = 256;
    const halfM = sizeM * 0.5;
    const heights = new Float32Array(gridSize * gridSize).fill(320);
    const activeWaterSurface = new Float32Array(gridSize * gridSize).fill(NaN);
    const biomeMask = new Uint8Array(gridSize * gridSize).fill(BIOME_FOREST);
    const bankMask = new Uint8Array(gridSize * gridSize).fill(BANK_NONE);
    const bankWeight = new Uint8Array(gridSize * gridSize).fill(0);
    // Mark a riparian corner so BANK_REEDS / water proximity can be exercised
    heights[0] = 319;
    activeWaterSurface[0] = 320;
    biomeMask[0] = BIOME_WATER;
    bankMask[1] = BANK_REEDS;

    const forestField = buildForestFieldFromBiomeMaskPure({
      lat: 47.0,
      lon: 14.0,
      gridSize,
      sizeM,
      halfM,
      spacingM: sizeM / (gridSize - 1),
      heights,
      activeWaterSurface,
      waterSdfSize: gridSize,
      waterSdf: new Float32Array(gridSize * gridSize).fill(120),
      biomeMask,
      bankMask,
      bankWeight,
      treeLineM: 1800,
    });

    const seen = new Set<ForestSpeciesCode>();
    for (let cx = -2; cx < 2; cx++) {
      for (let cz = -2; cz < 2; cz++) {
        const list = generateCellInstances({
          cellX: cx,
          cellZ: cz,
          cellSizeM: 64,
          band: 'near',
          densityScale: 1.0,
          maxInstances: 600,
          seed: 31337,
          sampleAt: (wx, wz) => {
            const u = (wx + halfM) / sizeM;
            const v = (wz + halfM) / sizeM;
            if (u < 0 || u > 1 || v < 0 || v > 1) return null;
            const s = sampleForestFieldUV(forestField, u, v);
            return {
              ...s,
              density: Math.max(0.75, s.density),
              forestType: Math.abs(cx + cz) % 2 === 0 ? FOREST_TYPE_BROADLEAF : FOREST_TYPE_MIXED,
              altRatio: 0.18,
              slopeDeg: 3,
              season: 'summer',
              absLat: 47.0,
            };
          },
        });
        for (const inst of list) {
          if (!inst.groundKind) seen.add(inst.species);
        }
      }
    }

    // Fallback generator emits diverse species including the new additions
    expect(seen.size).toBeGreaterThanOrEqual(5);
    const newSpecies: ForestSpeciesCode[] = [
      SPECIES_BEECH,
      SPECIES_ASPEN,
      SPECIES_MAPLE,
      SPECIES_LARCH,
      SPECIES_ALDER,
      SPECIES_OLD_OAK,
    ];
    const hasNewSpecies = newSpecies.some((sp) => seen.has(sp));
    expect(hasNewSpecies).toBe(true);
  });
});
