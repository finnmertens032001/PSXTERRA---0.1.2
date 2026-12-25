import { describe, expect, it } from 'vitest';
import {
  BIOME_FLORA_TABLE,
  BIOME_VIEW_LEGEND,
  computeForestTypeWeights,
  FOREST_TYPE_GROUND_TINTS,
  FOREST_TYPE_HOT_DESERT,
  FOREST_TYPE_META,
  FOREST_TYPE_OLIVE_GROVE,
  FOREST_TYPE_ORANGE_GROVE,
  FOREST_TYPE_PALM_COAST,
  FOREST_TYPE_RAINFOREST,
  FOREST_TYPE_SAVANNA,
  FOREST_WEIGHT_COUNT,
  FOREST_WEIGHT_TYPES,
  type ForestTypeCode,
} from '../world/biomeEcology';
import {
  classifyOasisRing,
  computeOasisAtmosphereProfile,
  computeOasisPalmLeanRad,
  computeOasisTreeDensityFactor,
  computeOasisWeightFromWaterDist,
  isOasisDateFruitingSeason,
  pickOasisInnerFloraKey,
  pickOasisOuterFloraKey,
} from '../world/oasisBiome';
import {
  classifySavannaGrass,
  computeSavannaAtmosphereProfile,
  computeSavannaWetSeasonFactor,
  getSavannaSeasonLabel,
  pickSavannaPropKind,
  pickSavannaSubSpeciesFromAcacia,
  SAVANNA_ELEPHANT_GRASS_MAX_WATER_M,
  SAVANNA_FEVER_TREE_MAX_WATER_M,
  SAVANNA_MAX_DENSITY,
  SAVANNA_MIN_DENSITY,
  savannaSubSpeciesHeightMult,
  savannaSubSpeciesWidthRatio,
  savannaTreeHeightBounds,
} from '../world/savannaBiome';
import {
  BIOME_TELEPORT_OPTIONS,
  findBiomeTeleportTarget,
  findMountainConiferGladeSites,
  findSunnyGladeSites,
} from '../world/sunnyGlade';
import {
  estimateOrchardFromGroundColor,
  isOnPlantedGroveRow,
  isWarmBiomeSpecies,
  isWarmPalmSpecies,
  pickSavannaSpecies,
  SPECIES_BAOBAB,
  SPECIES_CANOPY_TREE,
  SPECIES_OLIVE_TREE,
  warmSpeciesHeightBounds,
  WARM_BIOME_SPECIES_LIST,
} from '../world/warmBiomeData';
import { latLonToTileFloat, tileKey } from '../core/geo';
import type { RgbaImage } from '../data/types';
import {
  buildOrchardOverpassQuery,
  classifyOrchardTags,
  parseOrchardOverpassResponse,
  rasterizeOrchardsToMask,
} from '../data/orchardFetcher';
import { buildAllImpostorBlocks, bakeTreesForMap, type BakeTreesInput } from '../terrain/bakedTrees';
import { buildForestFieldFromBiomeMaskPure } from '../terrain/bakedForestBuilder';
import { buildBiomeAndColorTemplate } from '../terrain/biomeMask';
import { createCenteredOrigin } from '../terrain/heightfield';
import {
  BIOME_FOREST,
  BIOME_GRASS,
  BIOME_ROCK,
  BIOME_SAND,
  BIOME_SOIL,
  DEFAULT_MAP_SLIDERS,
} from '../terrain/mapTypes';
import type { FlowAnalysis } from '../terrain/flowHydrology';
import { buildOuterLandscape, generateOuterTreeCell } from '../terrain/outerLandscapeBuilder';
import { computeMapEcology as runComputeMapEcology } from '../world/biomeEcology';
import { dominantClimateKind, estimateClimateWeights } from '../world/climate';
import { removeDetachedAlphaIslands } from '../textures/foliage';
import {
  computeLocalSnowBlend,
  isWarmLowlandClimate,
  WeatherSystem,
} from '../world/weather';
import {
  buildCrossedTreeCardGeometry,
  CROSSED_PLANE_TRIANGLES,
  CROSSED_PLANE_VERTICES,
} from '../world/treeGeometry';
import { FOREST_TYPE_MEDITERRANEAN, MEDITERRANEAN_SPECIES_LIST } from '../world/mediterraneanData';
import { SPECIES_ORANGE_TREE } from '../world/warmBiomeData';
import {
  generateCellInstances,
  SPECIES_CONIFER,
  SPECIES_DWARF_PINE,
  SPECIES_LARCH,
  SPECIES_MTN_DEAD_CONIFER,
  SPECIES_MTN_FIR,
  SPECIES_MTN_PINE,
  SPECIES_MTN_SAPLING,
  SPECIES_MTN_SPRUCE_FULL,
  SPECIES_MTN_SPRUCE_NARROW,
  SPECIES_PINE,
  type ForestField,
  type ForestSpeciesCode,
} from '../world/forestField';

const NEW_WARM_TYPES = [
  FOREST_TYPE_OLIVE_GROVE,
  FOREST_TYPE_ORANGE_GROVE,
  FOREST_TYPE_PALM_COAST,
  FOREST_TYPE_SAVANNA,
  FOREST_TYPE_HOT_DESERT,
  FOREST_TYPE_RAINFOREST,
] as const;

const NEW_TELEPORT_IDS = [
  'oliveGrove',
  'orangeGrove',
  'palmCoast',
  'savanna',
  'hotDesert',
  'rainforest',
] as const;

function makeUniformWarmMap(
  forestType: ForestTypeCode,
  weightIdx: number,
  waterDistM: number,
  densityByte = 200,
): BakeTreesInput {
  const gridSize = 32;
  const sizeM = 256;
  const halfM = sizeM * 0.5;
  const heights = new Float32Array(gridSize * gridSize).fill(20);
  const activeWaterSurface = new Float32Array(gridSize * gridSize).fill(NaN);
  const waterSdf = new Float32Array(gridSize * gridSize).fill(waterDistM);
  const bankWeight = new Uint8Array(gridSize * gridSize).fill(0);

  const ffSize = 32;
  const total = ffSize * ffSize;
  const density = new Uint8Array(total).fill(densityByte);
  const species = new Uint8Array(total).fill(SPECIES_OLIVE_TREE);
  const heightScale = new Uint8Array(total).fill(150);
  const shrubDensity = new Uint8Array(total).fill(130);
  const ftArr = new Uint8Array(total).fill(forestType);
  const heightFactor = new Uint8Array(total).fill(230);
  const typeWeights = new Uint8Array(total * FOREST_WEIGHT_COUNT);
  for (let i = 0; i < total; i++) {
    typeWeights[i * FOREST_WEIGHT_COUNT + weightIdx] = 255;
  }

  const forestField: ForestField = {
    tile: { z: 12, x: 2048, y: 1400 },
    size: ffSize,
    density,
    species,
    heightScale,
    shrubDensity,
    forestType: ftArr,
    heightFactor,
    typeWeights,
    coverage: densityByte > 0 ? 1.0 : 0.0,
  };

  return {
    seed: 7771,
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

describe('warm-belt biomes: metadata, legend, ground tints, teleports, and flora', () => {
  it('registers all 6 warm-belt biomes across meta, legend, ground tints (<= 1.18), teleports, and flora tables', () => {
    expect(FOREST_WEIGHT_COUNT).toBe(15);
    expect(FOREST_WEIGHT_TYPES.slice(9)).toEqual([...NEW_WARM_TYPES]);

    for (const ft of NEW_WARM_TYPES) {
      expect(FOREST_TYPE_META[ft]).toBeTruthy();
      expect(FOREST_TYPE_META[ft].label.length).toBeGreaterThan(2);

      const tint = FOREST_TYPE_GROUND_TINTS[ft];
      expect(tint).toBeTruthy();
      expect(tint[0]).toBeLessThanOrEqual(1.18);
      expect(tint[1]).toBeLessThanOrEqual(1.18);
      expect(tint[2]).toBeLessThanOrEqual(1.18);

      const legendEntry = BIOME_VIEW_LEGEND.find((e) => e.label === FOREST_TYPE_META[ft].label);
      expect(legendEntry).toBeTruthy();
    }

    for (const id of NEW_TELEPORT_IDS) {
      const opt = BIOME_TELEPORT_OPTIONS.find((o) => o.id === id);
      expect(opt).toBeTruthy();
      expect(opt!.swatchHex).toMatch(/^#[0-9a-f]{6}$/i);
    }

    expect(BIOME_FLORA_TABLE.oliveGrove).toBeTruthy();
    expect(BIOME_FLORA_TABLE.orangeGrove).toBeTruthy();
    expect(BIOME_FLORA_TABLE.palmCoast).toBeTruthy();
    expect(BIOME_FLORA_TABLE.savanna).toContain('goldenGrass');
    expect(BIOME_FLORA_TABLE.hotDesert).toContain('desertShrub');
    expect(BIOME_FLORA_TABLE.rainforest).toContain('tropicalFern');
    expect(BIOME_FLORA_TABLE.rainforest).toContain('liana');
  });

  it('finds exact teleport targets for each warm-belt biome', () => {
    for (let idx = 0; idx < NEW_TELEPORT_IDS.length; idx++) {
      const id = NEW_TELEPORT_IDS[idx];
      const ft = NEW_WARM_TYPES[idx];
      const target = findBiomeTeleportTarget(id, {
        halfM: 256,
        playerX: 0,
        playerZ: 0,
        glades: [],
        getHeight: () => 20,
        isInWater: () => false,
        getWaterDistM: () => 80,
        getForestType: () => ft,
        getForestDensity: () => 0.5,
      });
      expect(target).not.toBeNull();
      expect(target!.exactMatch).toBe(true);
    }
  });

  it('keeps cool/temperate areas strictly pure temperate (zero warm weights)', () => {
    const w = computeForestTypeWeights({
      tempNorm: 0.48,
      moistureNorm: 0.56,
      altRatio: 0.35,
      noise: 0.5,
    });
    for (let i = 8; i < FOREST_WEIGHT_COUNT; i++) {
      expect(w[i]).toBe(0);
    }
    const sum = Array.from(w).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 5);
  });
});

describe('warm-belt biomes: orchards, rows, oasis desert, savanna, rainforest', () => {
  it('enforces planted grove rows and slope/water/built-up exclusions', () => {
    // Exact row intersection is always true
    expect(isOnPlantedGroveRow(0, 0, 8.5, 8.5, 0, 1.8)).toBe(true);
    expect(isOnPlantedGroveRow(8.5, 8.5, 8.5, 8.5, 0, 1.8)).toBe(true);
    // Midpoint between rows is rejected
    expect(isOnPlantedGroveRow(4.25, 4.25, 8.5, 8.5, 0, 1.8)).toBe(false);

    // Excludes steep slopes, water, and built-up
    expect(estimateOrchardFromGroundColor(120, 128, 86, 22, false, false)).toEqual([0, 0]);
    expect(estimateOrchardFromGroundColor(120, 128, 86, 4, true, false)).toEqual([0, 0]);
    expect(estimateOrchardFromGroundColor(120, 128, 86, 4, false, true)).toEqual([0, 0]);
    // Gentle pale tan soil produces non-zero olive likelihood
    const [olive] = estimateOrchardFromGroundColor(156, 138, 108, 4, false, false);
    expect(olive).toBeGreaterThan(0);
  });

  it('parses OSM landuse=orchard tags, builds Overpass queries, and rasterizes polygons', () => {
    expect(classifyOrchardTags({ landuse: 'orchard', trees: 'olive_trees' })).toBe('olive');
    expect(classifyOrchardTags({ landuse: 'orchard', crop: 'citrus' })).toBe('orange');
    expect(classifyOrchardTags({ landuse: 'orchard', produce: 'orange' })).toBe('orange');
    expect(classifyOrchardTags({ landuse: 'orchard', trees: 'apple_trees' })).toBe('other');

    const query = buildOrchardOverpassQuery(37.9, 23.6, 38.0, 23.8);
    expect(query).toContain('landuse"="orchard');
    expect(query).toContain('37.90000,23.60000,38.00000,23.80000');

    const parsed = parseOrchardOverpassResponse({
      elements: [
        {
          id: 42,
          type: 'way',
          tags: { landuse: 'orchard', trees: 'olive_trees' },
          geometry: [
            { lat: 37.99, lon: 23.69 },
            { lat: 37.99, lon: 23.71 },
            { lat: 38.01, lon: 23.71 },
            { lat: 38.01, lon: 23.69 },
          ],
        },
      ],
    });
    expect(parsed.length).toBe(1);
    expect(parsed[0].kind).toBe('olive');

    const mask = rasterizeOrchardsToMask(parsed, 38.0, 23.7, 4000, 16);
    // Center cell (8, 8) should be marked as olive (1)
    expect(mask[8 * 16 + 8]).toBe(1);
    // Corner cell (0, 0) should be outside (0)
    expect(mask[0]).toBe(0);
  });

  it('keeps hot desert devoid of trees away from water', () => {
    const dryDesert = bakeTreesForMap(makeUniformWarmMap(FOREST_TYPE_HOT_DESERT, 13, 400, 0));
    expect(dryDesert.totalTrees).toBe(0);
  });

  it('spaces savanna trees widely with rare baobabs and gives rainforest tall canopies', () => {
    const savanna = bakeTreesForMap(makeUniformWarmMap(FOREST_TYPE_SAVANNA, 12, 200, 200));
    const rainforest = bakeTreesForMap(makeUniformWarmMap(FOREST_TYPE_RAINFOREST, 14, 200, 200));

    expect(savanna.totalTrees).toBeGreaterThan(0);
    expect(rainforest.totalTrees).toBeGreaterThan(savanna.totalTrees);

    // Baobab must be strictly rare across uniform draws
    let baobabs = 0;
    for (let i = 0; i < 100; i++) {
      if (pickSavannaSpecies(i / 100) === SPECIES_BAOBAB) baobabs++;
    }
    expect(baobabs).toBeGreaterThan(0);
    expect(baobabs).toBeLessThanOrEqual(15);

    // Rainforest canopy tree height bounds span 18..38 m
    const bounds = warmSpeciesHeightBounds(SPECIES_CANOPY_TREE);
    expect(bounds.min).toBe(18);
    expect(bounds.max).toBe(38);

    // Every listed warm species is recognized
    expect(WARM_BIOME_SPECIES_LIST.length).toBe(8);
    for (const sp of WARM_BIOME_SPECIES_LIST) {
      expect(isWarmBiomeSpecies(sp)).toBe(true);
    }
  });

  it('keeps Erg Chebbi Sahara (31.15, -3.97) pure hotDesert with zero temperate tree leakage even on BIOME_FOREST cells', () => {
    const cw = estimateClimateWeights(31.15, -3.97, 0.45);
    expect(cw.hotDesert).toBe(1);
    expect(dominantClimateKind(cw)).toBe('hotDesert');

    const w = computeForestTypeWeights({
      tempNorm: 0.65,
      moistureNorm: 0.45,
      altRatio: 0.35,
      noise: 0.5,
      hotDesert01: cw.hotDesert,
      palmCoast01: 0,
    });
    // Zero temperate weights (slots 0..7)
    for (let i = 0; i < 8; i++) {
      expect(w[i]).toBe(0);
    }
    expect(w[13]).toBe(1);

    const grid = 16;
    const biomeMask = new Uint8Array(grid * grid).fill(BIOME_FOREST);
    const heights = new Float32Array(grid * grid).fill(700);
    const waterSdf = new Float32Array(grid * grid).fill(500);
    const bankMask = new Uint8Array(grid * grid).fill(0);
    const bankWeight = new Uint8Array(grid * grid).fill(0);
    const ff = buildForestFieldFromBiomeMaskPure({
      lat: 31.15,
      lon: -3.97,
      sizeM: 256,
      halfM: 128,
      gridSize: grid,
      spacingM: 256 / (grid - 1),
      heights,
      activeWaterSurface: new Float32Array(grid * grid).fill(NaN),
      waterSdfSize: grid,
      waterSdf,
      biomeMask,
      bankMask,
      bankWeight,
      treeLineM: 3200,
    });
    let totalDensity = 0;
    for (let i = 0; i < ff.density.length; i++) totalDensity += ff.density[i];
    expect(totalDensity).toBe(0);
  });

  it('scatters rare orange trees inside Mediterranean woodlands without creating orange forests', () => {
    const medMap = makeUniformWarmMap(FOREST_TYPE_MEDITERRANEAN, 8, 250, 210);
    const baked = bakeTreesForMap(medMap);
    expect(baked.totalTrees).toBeGreaterThan(20);
    let oranges = 0;
    for (const cell of baked.cells) {
      for (let i = 0; i < cell.count; i++) {
        if (cell.species[i] === SPECIES_ORANGE_TREE) oranges++;
      }
    }
    expect(oranges).toBeGreaterThan(0);
    expect(oranges / baked.totalTrees).toBeLessThan(0.2);
  });

  it('enforces climate-aware weather: rainy rainforest, dry desert, no snow in warm lowlands', () => {
    const rfWeather = new WeatherSystem(0.4);
    rfWeather.setClimateKind('tropicalRainforest', true);
    let rainyTicks = 0;
    const totalTicks = 200;
    for (let i = 0; i < totalTicks; i++) {
      const st = rfWeather.update(0.8);
      if (st.rainIntensity > 0.1) rainyTicks++;
    }
    expect(rainyTicks / totalTicks).toBeGreaterThan(0.65);

    const desertWeather = new WeatherSystem(0.4);
    desertWeather.setClimateKind('hotDesert', true);
    for (let i = 0; i < 120; i++) {
      const st = desertWeather.update(0.8);
      expect(st.rainIntensity).toBe(0);
      expect(st.wetness).toBe(0);
      expect(st.localSnowFactor).toBe(0);
    }

    expect(isWarmLowlandClimate('hotDesert', 700, 3200)).toBe(true);
    expect(isWarmLowlandClimate('tropicalRainforest', 200, 3500)).toBe(true);
    expect(isWarmLowlandClimate('temperate', 700, 2000)).toBe(false);

    expect(
      computeLocalSnowBlend({
        elevM: 700,
        baseSnowLineM: 3200,
        snowEnabled: true,
        latDeg: 31.15,
        snowModeBlend: 0,
        warmLowland: true,
      }),
    ).toBe(0);
  });

  it('builds exact crossed-plane X-tree geometry (2 planes, 4 tris, 12 verts)', () => {
    const geo = buildCrossedTreeCardGeometry();
    const pos = geo.getAttribute('position');
    expect(pos.count).toBe(CROSSED_PLANE_VERTICES);
    expect(pos.count / 3).toBe(CROSSED_PLANE_TRIANGLES);
    geo.dispose();
  });

  it('blocks Sunny Glades and Mountain Conifer Glades from deserts, savannas, rainforests, and Med lowlands', () => {
    const baseOpts = (lat: number, lon: number, elevM: number, treeLineM: number) => ({
      halfM: 1200,
      seedLat: lat,
      seedLon: lon,
      treeLineM,
      getHeight: () => elevM,
      getWaterDistM: () => 250,
      getSlopeDeg: () => 4,
      isForestOrGrass: () => true,
      maxSites: 2,
      ensureOneFallback: true,
    });

    // Skoura oasis (31.05, -6.56), Erg Chebbi (31.15, -3.97), savanna, rainforest, low Med
    for (const [lat, lon, elev, tl] of [
      [31.05, -6.56, 1100, 3200],
      [31.15, -3.97, 700, 3200],
      [-2.33, 34.83, 1400, 3600],
      [-3.46, -62.21, 100, 3800],
      [37.98, 23.72, 120, 2600],
    ] as const) {
      expect(findSunnyGladeSites(baseOpts(lat, lon, elev, tl))).toHaveLength(0);
      expect(
        findMountainConiferGladeSites({
          ...baseOpts(lat, lon, elev, tl),
          isMountainForest: () => true,
        }),
      ).toHaveLength(0);
    }
  });

  it('turns Skoura desert oasis BIOME_FOREST islands (31.05, -6.56) into dense multi-height palm groves with zero spruce leak and rich flora', () => {
    const grid = 64;
    const sizeM = 1024;
    const halfM = sizeM * 0.5;
    const biomeMask = new Uint8Array(grid * grid).fill(BIOME_SAND);
    // Place an isolated oasis patch in the center surrounded by open golden desert sand
    for (let z = 0; z < grid; z++) {
      for (let x = 0; x < grid; x++) {
        const dx = x - grid * 0.5;
        const dz = z - grid * 0.5;
        if (dx * dx + dz * dz <= 10 * 10) biomeMask[z * grid + x] = BIOME_FOREST;
      }
    }
    const heights = new Float32Array(grid * grid).fill(1950); // ~0.61 altRatio plateau
    const waterSdf = new Float32Array(grid * grid).fill(400);
    const activeWater = new Float32Array(grid * grid).fill(NaN);
    const bankMask = new Uint8Array(grid * grid).fill(0);
    const bankWeight = new Uint8Array(grid * grid).fill(0);

    const ff = buildForestFieldFromBiomeMaskPure({
      lat: 31.05,
      lon: -6.56,
      sizeM,
      halfM,
      gridSize: grid,
      spacingM: sizeM / (grid - 1),
      heights,
      activeWaterSurface: activeWater,
      waterSdfSize: grid,
      waterSdf,
      biomeMask,
      bankMask,
      bankWeight,
      treeLineM: 3200,
    });

    // Center oasis cell (sampled at ff.size resolution) must be FOREST_TYPE_PALM_COAST with dense palm cover
    const centerIdx = Math.floor(ff.size * 0.5) * ff.size + Math.floor(ff.size * 0.5);
    expect(ff.forestType?.[centerIdx]).toBe(FOREST_TYPE_PALM_COAST);
    expect(ff.density[centerIdx]).toBeGreaterThan(100);

    // Dry sand corner far outside oasis must have zero trees
    expect(ff.density[0]).toBe(0);

    // Even if a stale Sunny Glade sits right over the oasis, bakedTrees must ignore it and spawn only palms
    const baked = bakeTreesForMap({
      seed: 4242,
      sizeM,
      halfM,
      gridSize: grid,
      heights,
      activeWaterSurface: activeWater,
      waterSdfSize: grid,
      waterSdf,
      bankWeight,
      forestField: ff,
      treeLineM: 3200,
      sunnyGlades: [
        { id: 1, cx: 0, cz: 0, radiusM: 120, aspect: 1.2, angle: 0, organic: true },
      ],
    });
    expect(baked.totalTrees).toBeGreaterThan(50);

    let minH = Infinity;
    let maxH = -Infinity;
    const seenSpecies = new Set<number>();
    for (const cell of baked.cells) {
      for (let i = 0; i < cell.count; i++) {
        const sp = cell.species[i];
        expect(isWarmPalmSpecies(sp)).toBe(true);
        seenSpecies.add(sp);
        const h = (cell.size[i] / 255) * 40;
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
      }
    }
    expect(seenSpecies.size).toBeGreaterThanOrEqual(2);
    expect(maxH - minH).toBeGreaterThan(6);

    // Rich warm oasis undergrowth keys present
    expect(BIOME_FLORA_TABLE.palmCoast).toContain('tropicalFern');
    expect(BIOME_FLORA_TABLE.palmCoast).toContain('goldenGrass');
    expect(BIOME_FLORA_TABLE.palmCoast).toContain('reed');
  });

  it('implements Oasis spec rings (0-15 m, 15-80 m, 80-150 m, >150 m), flora, leaning palms, autumn orange dates, and atmosphere', () => {
    expect(classifyOasisRing(0)).toBe('waterEdge');
    expect(classifyOasisRing(15)).toBe('waterEdge');
    expect(classifyOasisRing(16)).toBe('innerGrove');
    expect(classifyOasisRing(80)).toBe('innerGrove');
    expect(classifyOasisRing(81)).toBe('outerMargin');
    expect(classifyOasisRing(150)).toBe('outerMargin');
    expect(classifyOasisRing(151)).toBe('desert');
    expect(classifyOasisRing(Number.POSITIVE_INFINITY)).toBe('desert');

    // Oasis weight & tree density curve: open reed edge, dense palm grove, smooth fade to zero past 150 m
    expect(computeOasisTreeDensityFactor(0)).toBeLessThan(0.3);
    expect(computeOasisTreeDensityFactor(45)).toBe(1.0);
    expect(computeOasisTreeDensityFactor(115)).toBeGreaterThan(0.2);
    expect(computeOasisTreeDensityFactor(115)).toBeLessThan(0.8);
    expect(computeOasisTreeDensityFactor(150)).toBe(0);
    expect(computeOasisWeightFromWaterDist(50)).toBe(1.0);
    expect(computeOasisWeightFromWaterDist(150)).toBe(0);

    // Leaning date palms stay subtle and natural
    expect(Math.abs(computeOasisPalmLeanRad(0.2))).toBeLessThan(0.05);
    expect(computeOasisPalmLeanRad(0.95)).toBeGreaterThan(0.15);
    expect(computeOasisPalmLeanRad(1.0)).toBeLessThanOrEqual(0.22);

    // Orange date clusters only in autumn
    expect(isOasisDateFruitingSeason('autumn')).toBe(true);
    expect(isOasisDateFruitingSeason('summer')).toBe(false);
    expect(isOasisDateFruitingSeason('spring')).toBe(false);
    expect(isOasisDateFruitingSeason('winter')).toBe(false);

    // Oasis flora tables and ring pickers include all required species
    for (const k of ['reed', 'sedge', 'pomegranate', 'fig', 'oleander', 'tamarisk', 'saltbush', 'camelThorn', 'fallenFrond'] as const) {
      expect(BIOME_FLORA_TABLE.palmCoast).toContain(k);
    }
    expect(BIOME_FLORA_TABLE.hotDesert).toContain('camelThorn');

    const innerSet = new Set(Array.from({ length: 100 }, (_, i) => pickOasisInnerFloraKey(i / 100)));
    expect(innerSet.has('pomegranate')).toBe(true);
    expect(innerSet.has('fig')).toBe(true);
    expect(innerSet.has('oleander')).toBe(true);
    expect(innerSet.has('fallenFrond')).toBe(true);

    const outerSet = new Set(Array.from({ length: 100 }, (_, i) => pickOasisOuterFloraKey(i / 100)));
    expect(outerSet.has('tamarisk')).toBe(true);
    expect(outerSet.has('saltbush')).toBe(true);
    expect(outerSet.has('camelThorn')).toBe(true);

    // Atmosphere: hard white light + sharp contrast + warm dust in day, cold clear night
    const day = computeOasisAtmosphereProfile(0, 0);
    expect(day.dayHardLightMix).toBeGreaterThan(0.5);
    expect(day.sunIntensityMult).toBeGreaterThan(1.1);
    expect(day.ambientIntensityMult).toBeLessThan(0.9);
    expect(day.warmDustMix).toBeGreaterThan(0.25);

    const night = computeOasisAtmosphereProfile(1, 0);
    expect(night.coldNightMix).toBeGreaterThan(0.6);
    expect(night.nightClarityMult).toBeGreaterThan(1.1);
    expect(night.dayHardLightMix).toBe(0);
  });

  it('recognizes OSM oasis & date-palm tags and rasterizes oasis/other polygons into mask codes 3 & 4', () => {
    expect(classifyOrchardTags({ natural: 'oasis' })).toBe('oasis');
    expect(classifyOrchardTags({ place: 'oasis', name: 'Skoura' })).toBe('oasis');
    expect(classifyOrchardTags({ landuse: 'orchard', trees: 'date_palm' })).toBe('oasis');
    expect(classifyOrchardTags({ landuse: 'farmland', trees: 'Phoenix dactylifera' })).toBe('oasis');

    const query = buildOrchardOverpassQuery(31.0, -6.6, 31.1, -6.5);
    expect(query).toContain('natural"="oasis');
    expect(query).toContain('palm|date|phoenix');

    const parsed = parseOrchardOverpassResponse({
      elements: [
        {
          id: 101,
          type: 'way',
          tags: { natural: 'oasis', name: 'Skoura Palmery' },
          geometry: [
            { lat: 31.045, lon: -6.565 },
            { lat: 31.045, lon: -6.555 },
            { lat: 31.055, lon: -6.555 },
            { lat: 31.055, lon: -6.565 },
          ],
        },
        {
          id: 102,
          type: 'way',
          tags: { landuse: 'orchard' },
          geometry: [
            { lat: 31.06, lon: -6.57 },
            { lat: 31.06, lon: -6.566 },
            { lat: 31.064, lon: -6.566 },
            { lat: 31.064, lon: -6.57 },
          ],
        },
      ],
    });
    expect(parsed.length).toBe(2);
    expect(parsed[0].kind).toBe('oasis');
    expect(parsed[1].kind).toBe('other');

    const mask = rasterizeOrchardsToMask(parsed, 31.05, -6.56, 4000, 32);
    expect(mask[16 * 32 + 16]).toBe(3);
    expect(mask.includes(4)).toBe(true);
    expect(mask[0]).toBe(0);
  });

  it('end-to-end Skoura (31.05, -6.56 at 1180 m): keeps desert sand/gravel treeless while turning imagery & OSM oasis islands into date palm groves', () => {
    const lat = 31.05;
    const lon = -6.56;
    const z = 13;
    const sizeM = 2048;
    const halfM = sizeM * 0.5;
    const grid = 65;
    const origin = createCenteredOrigin(lat, lon, z);
    const c = latLonToTileFloat(lat, lon, z);
    const minX = Math.floor(c.x - halfM / origin.tileSizeM) - 1;
    const maxX = Math.floor(c.x + halfM / origin.tileSizeM) + 1;
    const minY = Math.floor(c.y - halfM / origin.tileSizeM) - 1;
    const maxY = Math.floor(c.y + halfM / origin.tileSizeM) + 1;

    // 1. Build realistic Esri-style Skoura tiles: surrounding 1180 m rocky sand plateau + bright desert road
    //    and a ~560 m central oasis belt with dark palm crowns + irrigated green plots
    const tiles = new Map<string, RgbaImage>();
    for (let ty = minY; ty <= maxY; ty++) {
      for (let tx = minX; tx <= maxX; tx++) {
        const data = new Uint8ClampedArray(256 * 256 * 4);
        for (let py = 0; py < 256; py++) {
          const wz = (ty + (py + 0.5) / 256 - c.y) * origin.tileSizeM;
          for (let px = 0; px < 256; px++) {
            const wx = (tx + (px + 0.5) / 256 - c.x) * origin.tileSizeM;
            const distM = Math.hypot(wx, wz);
            const grain = Math.sin(wx * 0.35) * Math.cos(wz * 0.35) * 10;
            let r: number;
            let g: number;
            let b: number;
            if (distM < 190) {
              // Oasis core: dark dusty date-palm canopy with grain
              r = Math.round(58 + grain * 0.8);
              g = Math.round(72 + grain);
              b = Math.round(42 + grain * 0.5);
            } else if (distM < 280) {
              // Oasis outer belt: lighter irrigated alfalfa & scattered palms
              r = Math.round(98 + grain * 0.6);
              g = Math.round(112 + grain * 0.7);
              b = Math.round(70 + grain * 0.4);
            } else if (Math.abs(wx - 480) < 16) {
              // Pale dusty desert salt/road strip (tests UNKNOWN neighbor fill in hot desert)
              r = 230;
              g = 228;
              b = 224;
            } else {
              // Arid Moroccan sand/gravel desert plateau
              r = Math.round(186 + grain * 0.6);
              g = Math.round(162 + grain * 0.5);
              b = Math.round(130 + grain * 0.4);
            }
            const o = (py * 256 + px) * 4;
            data[o] = r;
            data[o + 1] = g;
            data[o + 2] = b;
            data[o + 3] = 255;
          }
        }
        tiles.set(tileKey(z, tx, ty), { width: 256, height: 256, data });
      }
    }

    const heights = new Float32Array(grid * grid);
    for (let gz = 0; gz < grid; gz++) {
      for (let gx = 0; gx < grid; gx++) {
        heights[gz * grid + gx] = 1180 + (gx / (grid - 1)) * 28;
      }
    }
    const tpl = buildBiomeAndColorTemplate(tiles, heights, grid, sizeM, 1180, 1208, origin);

    // Desert corner (0, 0) must be sand/soil/rock, NEVER false-positive forest
    const cornerBiome = tpl.biomeMask[0];
    expect(
      cornerBiome === BIOME_SAND || cornerBiome === BIOME_SOIL || cornerBiome === BIOME_ROCK,
    ).toBe(true);

    // Center oasis cell must be forest/grass
    const mid = Math.floor(grid * 0.5);
    const midBiome = tpl.biomeMask[mid * grid + mid];
    expect(midBiome === BIOME_FOREST || midBiome === BIOME_GRASS).toBe(true);

    // Compute ecology & bake trees with NO water nearby (dry riverbed / waterSdf = 500 m)
    const waterSdf = new Float32Array(grid * grid).fill(500);
    const activeWater = new Float32Array(grid * grid).fill(NaN);
    const bankMask = new Uint8Array(grid * grid).fill(0);
    const bankWeight = new Uint8Array(grid * grid).fill(0);

    const eco = runComputeMapEcology({
      heights,
      gridSize: grid,
      sizeM,
      biomeMask: tpl.biomeMask,
      bankMask,
      bankWeight,
      activeWaterSurface: activeWater,
      waterSdf,
      waterSdfSize: grid,
      lat,
      lon,
      treeLineM: 3200,
    });
    const ecoMid = Math.floor(eco.size * 0.5);
    expect(eco.forestTypes[ecoMid * eco.size + ecoMid]).toBe(FOREST_TYPE_PALM_COAST);
    expect(eco.typeWeights[13]).toBe(255); // hotDesert channel drives dune sand shader
    expect(eco.forestTypes[0]).toBe(0); // desert sand has zero forest type

    const ff = buildForestFieldFromBiomeMaskPure({
      lat,
      lon,
      sizeM,
      halfM,
      gridSize: grid,
      spacingM: sizeM / (grid - 1),
      heights,
      activeWaterSurface: activeWater,
      waterSdfSize: grid,
      waterSdf,
      biomeMask: tpl.biomeMask,
      bankMask,
      bankWeight,
      treeLineM: 3200,
    });
    expect(ff.density[0]).toBe(0);

    const baked = bakeTreesForMap({
      seed: 3105,
      sizeM,
      halfM,
      gridSize: grid,
      heights,
      activeWaterSurface: activeWater,
      waterSdfSize: grid,
      waterSdf,
      bankWeight,
      forestField: ff,
      treeLineM: 3200,
    });
    expect(baked.totalTrees).toBeGreaterThan(40);
    for (const cell of baked.cells) {
      for (let i = 0; i < cell.count; i++) {
        expect(isWarmPalmSpecies(cell.species[i])).toBe(true);
      }
    }

    // 2. Verify OSM oasis mask (code = 3) creates an oasis palm grove even over pure sand imagery
    const pureSandBiome = new Uint8Array(grid * grid).fill(BIOME_SAND);
    const os = 32;
    const osmOasisMask = new Uint8Array(os * os);
    for (let oz = 12; oz <= 20; oz++) {
      for (let ox = 12; ox <= 20; ox++) {
        osmOasisMask[oz * os + ox] = 3;
      }
    }
    const ffOsm = buildForestFieldFromBiomeMaskPure({
      lat,
      lon,
      sizeM,
      halfM,
      gridSize: grid,
      spacingM: sizeM / (grid - 1),
      heights,
      activeWaterSurface: activeWater,
      waterSdfSize: grid,
      waterSdf,
      biomeMask: pureSandBiome,
      bankMask,
      bankWeight,
      treeLineM: 3200,
      orchardMask: osmOasisMask,
      orchardMaskSize: os,
    });
    const osmCenterIdx = Math.floor(ffOsm.size * 0.5) * ffOsm.size + Math.floor(ffOsm.size * 0.5);
    expect(ffOsm.forestType?.[osmCenterIdx]).toBe(FOREST_TYPE_PALM_COAST);
    expect(ffOsm.density[osmCenterIdx]).toBeGreaterThan(100);
    expect(ffOsm.density[0]).toBe(0);
  });

  it('strictly eliminates northern conifers/spruce/dwarf-pine from baked trees, impostors, and outer landscape across Skoura, Erg Chebbi, and Rome while preserving Med pines in Rome', () => {
    const northernConiferSpecies = new Set<number>([
      SPECIES_CONIFER,
      SPECIES_PINE,
      SPECIES_DWARF_PINE,
      SPECIES_LARCH,
      SPECIES_MTN_SPRUCE_NARROW,
      SPECIES_MTN_SPRUCE_FULL,
      SPECIES_MTN_FIR,
      SPECIES_MTN_PINE,
      SPECIES_MTN_SAPLING,
      SPECIES_MTN_DEAD_CONIFER,
    ]);

    const cases: Array<{
      name: string;
      lat: number;
      lon: number;
      baseElev: number;
      treeLineM: number;
      expectMedAll: boolean;
    }> = [
      { name: 'Skoura oasis plateau 1180m', lat: 31.05, lon: -6.56, baseElev: 1180, treeLineM: 3200, expectMedAll: false },
      { name: 'Skoura oasis high plateau 1950m', lat: 31.05, lon: -6.56, baseElev: 1950, treeLineM: 3200, expectMedAll: false },
      { name: 'Erg Chebbi desert', lat: 31.15, lon: -3.97, baseElev: 720, treeLineM: 3200, expectMedAll: false },
      { name: 'Rome Mediterranean', lat: 41.90, lon: 12.50, baseElev: 85, treeLineM: 1800, expectMedAll: true },
    ];

    for (const c of cases) {
      const grid = 64;
      const sizeM = 1024;
      const halfM = sizeM * 0.5;
      const heights = new Float32Array(grid * grid).fill(c.baseElev);
      const biomeMask = new Uint8Array(grid * grid);
      const bankMask = new Uint8Array(grid * grid);
      const bankWeight = new Uint8Array(grid * grid);
      const activeWater = new Float32Array(grid * grid).fill(NaN);
      const waterSdf = new Float32Array(grid * grid).fill(500);

      for (let z = 0; z < grid; z++) {
        for (let x = 0; x < grid; x++) {
          const i = z * grid + x;
          const dx = x - grid * 0.5;
          const dz = z - grid * 0.5;
          if (dx * dx + dz * dz <= 10 * 10) {
            biomeMask[i] = BIOME_FOREST;
          } else if (x < 16) {
            biomeMask[i] = BIOME_ROCK;
          } else if (x < 32) {
            biomeMask[i] = BIOME_GRASS;
          } else {
            biomeMask[i] = BIOME_SAND;
          }
        }
      }

      const eco = runComputeMapEcology({
        heights,
        gridSize: grid,
        sizeM,
        biomeMask,
        bankMask,
        bankWeight,
        activeWaterSurface: activeWater,
        waterSdf,
        waterSdfSize: grid,
        lat: c.lat,
        lon: c.lon,
        treeLineM: c.treeLineM,
        outSize: 64,
      });

      const ff = buildForestFieldFromBiomeMaskPure({
        lat: c.lat,
        lon: c.lon,
        sizeM,
        halfM,
        gridSize: grid,
        spacingM: sizeM / (grid - 1),
        heights,
        activeWaterSurface: activeWater,
        waterSdfSize: grid,
        waterSdf,
        biomeMask,
        bankMask,
        bankWeight,
        treeLineM: c.treeLineM,
        ecology: eco,
      });

      const baked = bakeTreesForMap({
        seed: Math.round(Math.abs(c.lat * 1000 + c.lon * 100)),
        heights,
        gridSize: grid,
        sizeM,
        halfM,
        activeWaterSurface: activeWater,
        waterSdfSize: grid,
        waterSdf,
        bankWeight,
        forestField: ff,
        treeLineM: c.treeLineM,
        sunnyGlades: [{ id: 1, cx: 0, cz: 0, radiusM: 110, aspect: 1.1, angle: 0, organic: true }],
        mountainConiferGlades: [{ id: 2, cx: 140, cz: 40, radiusM: 90, aspect: 1.0, angle: 0.4, organic: true }],
      });

      const seenBaked = new Set<number>();
      for (const cell of baked.cells) {
        for (let i = 0; i < cell.count; i++) {
          const sp = cell.species[i];
          expect(northernConiferSpecies.has(sp), `${c.name} leaked northern species ${sp}`).toBe(false);
          seenBaked.add(sp);
        }
      }

      if (c.expectMedAll) {
        for (const medSp of MEDITERRANEAN_SPECIES_LIST) {
          expect(seenBaked.has(medSp)).toBe(true);
        }
      }

      const blocks = buildAllImpostorBlocks(baked, () => c.baseElev);
      for (const blk of blocks) {
        expect(northernConiferSpecies.has(blk.species), `${c.name} impostor leaked northern species ${blk.species}`).toBe(false);
      }

      // Check outer landscape border trees & horizon biomeRgba too
      const flowSize = 32;
      const spanM = 20000;
      const flowDem = new Float32Array(flowSize * flowSize).fill(c.baseElev);
      const flowAnalysis: FlowAnalysis = {
        size: flowSize,
        spanM,
        cellSizeM: spanM / (flowSize - 1),
        rawDem: flowDem,
        filledDem: flowDem,
        flowDir: new Int8Array(flowSize * flowSize).fill(-1),
        slope: new Float32Array(flowSize * flowSize),
        accumCells: new Float32Array(flowSize * flowSize).fill(1),
        cellAreaKm2: 1,
      };
      const outer = buildOuterLandscape({
        flowAnalysis,
        sizeM,
        halfM,
        gridSize: grid,
        heights,
        activeWaterSurface: activeWater,
        biomeMask,
        colorTintSize: 16,
        colorTintRgb: new Uint8Array(16 * 16 * 3).fill(128),
        ecology: eco,
        rivers: [],
        seaLevelY: null,
        minElev: c.baseElev,
        maxElev: c.baseElev + 80,
        sliders: DEFAULT_MAP_SLIDERS,
        lat: c.lat,
        lon: c.lon,
        treeLineM: c.treeLineM,
      });

      for (let i = 5; i < outer.impostorSites.length; i += 6) {
        const sp = outer.impostorSites[i];
        expect(northernConiferSpecies.has(sp), `${c.name} outer impostor leaked species ${sp}`).toBe(false);
      }
      for (let cz = -9; cz <= 9; cz++) {
        for (let cx = -9; cx <= 9; cx++) {
          const trees = generateOuterTreeCell(outer, cx, cz, 3105);
          for (const t of trees) {
            expect(northernConiferSpecies.has(t.species), `${c.name} outer billboard leaked species ${t.species}`).toBe(false);
          }
        }
      }
      if (c.name.startsWith('Erg Chebbi')) {
        // Outer horizon outside border blend must remain arid sand (not green, forestA = 0)
        expect(outer.biomeRgba[3]).toBe(0);
        expect(outer.biomeRgba[0]).toBeGreaterThan(outer.biomeRgba[2]);
      }
    }
  });

  it('never emits sapling ground flora across warm-belt forest types or low-latitude BIOME_ROCK / BIOME_GRASS', () => {
    const warmSamples: Array<{
      label: string;
      forestType: ForestTypeCode;
      biomeCode: number;
      density: number;
      species: ForestSpeciesCode;
      absLat: number;
      tempNorm: number;
      altRatio: number;
    }> = [
      { label: 'palmCoast', forestType: FOREST_TYPE_PALM_COAST, biomeCode: BIOME_FOREST, density: 0.30, species: SPECIES_OLIVE_TREE, absLat: 31.05, tempNorm: 0.85, altRatio: 0.36 },
      { label: 'hotDesert', forestType: FOREST_TYPE_HOT_DESERT, biomeCode: BIOME_SAND, density: 0.25, species: SPECIES_ORANGE_TREE, absLat: 31.15, tempNorm: 0.90, altRatio: 0.22 },
      { label: 'mediterranean', forestType: FOREST_TYPE_MEDITERRANEAN, biomeCode: BIOME_FOREST, density: 0.30, species: SPECIES_CONIFER, absLat: 41.90, tempNorm: 0.68, altRatio: 0.15 },
      { label: 'oliveGrove', forestType: FOREST_TYPE_OLIVE_GROVE, biomeCode: BIOME_SOIL, density: 0.30, species: SPECIES_OLIVE_TREE, absLat: 37.88, tempNorm: 0.72, altRatio: 0.20 },
      { label: 'orangeGrove', forestType: FOREST_TYPE_ORANGE_GROVE, biomeCode: BIOME_GRASS, density: 0.30, species: SPECIES_ORANGE_TREE, absLat: 39.46, tempNorm: 0.70, altRatio: 0.12 },
      { label: 'savanna', forestType: FOREST_TYPE_SAVANNA, biomeCode: BIOME_GRASS, density: 0.25, species: SPECIES_BAOBAB, absLat: 2.33, tempNorm: 0.88, altRatio: 0.38 },
      { label: 'rainforest', forestType: FOREST_TYPE_RAINFOREST, biomeCode: BIOME_FOREST, density: 0.32, species: SPECIES_CANOPY_TREE, absLat: 3.46, tempNorm: 0.92, altRatio: 0.08 },
      { label: 'warm rock/grass', forestType: 0, biomeCode: BIOME_GRASS, density: 0.28, species: SPECIES_MTN_SAPLING, absLat: 31.05, tempNorm: 0.78, altRatio: 0.38 },
    ];

    for (const s of warmSamples) {
      const instances = generateCellInstances({
        cellX: 0,
        cellZ: 0,
        cellSizeM: 32,
        band: 'near',
        densityScale: 1,
        maxInstances: 600,
        seed: 7777,
        sampleAt: () => ({
          density: s.density,
          species: s.species,
          heightM: 12,
          shrubDensity: 0.72,
          forestType: s.forestType,
          biomeCode: s.biomeCode,
          moisture: 0.45,
          slopeDeg: 4,
          altRatio: s.altRatio,
          absLat: s.absLat,
          tempNorm: s.tempNorm,
          snowCoverage: 0,
          snowDeep: 0,
        }),
      });
      for (const inst of instances) {
        expect(inst.groundKind, `${s.label} emitted sapling flora`).not.toBe('sapling');
      }
    }
  });

  it('preserves bottom-anchored palm bark trunks via keepBottomAnchored in removeDetachedAlphaIslands', () => {
    const w = 16;
    const h = 32;
    const makePalmSprite = (): Uint8ClampedArray => {
      const buf = new Uint8ClampedArray(w * h * 4);
      // Large disconnected fan crown near top (rows 2..11 -> 10x10 = 100 opaque pixels)
      for (let y = 2; y <= 11; y++) {
        for (let x = 3; x <= 12; x++) {
          const o = (y * w + x) * 4;
          buf[o] = 60;
          buf[o + 1] = 120;
          buf[o + 2] = 50;
          buf[o + 3] = 255;
        }
      }
      // Narrower bark trunk anchored down to bottom edge (rows 15..31 -> 2x17 = 34 opaque pixels)
      for (let y = 15; y < h; y++) {
        for (let x = 7; x <= 8; x++) {
          const o = (y * w + x) * 4;
          buf[o] = 120;
          buf[o + 1] = 90;
          buf[o + 2] = 65;
          buf[o + 3] = 255;
        }
      }
      return buf;
    };

    // Without keepBottomAnchored, the disconnected trunk island gets stripped (leaving a floating crown!)
    const stripped = makePalmSprite();
    removeDetachedAlphaIslands(stripped, w, h, false);
    expect(stripped[((h - 1) * w + 7) * 4 + 3]).toBe(0);

    // With keepBottomAnchored=true, both the crown AND the bottom-anchored bark trunk survive
    const kept = makePalmSprite();
    removeDetachedAlphaIslands(kept, w, h, true);
    expect(kept[(5 * w + 7) * 4 + 3]).toBe(255);
    expect(kept[((h - 1) * w + 7) * 4 + 3]).toBe(255);
  });

  it('implements hemisphere-accurate African Savanna wet/dry seasons', () => {
    // Northern Hemisphere (e.g. Sahel / Kenya north, +12 deg): Jul/Aug wet, Jan/Feb dry
    const nhJuly = computeSavannaWetSeasonFactor(205, 12);
    const nhJan = computeSavannaWetSeasonFactor(22, 12);
    expect(nhJuly).toBeGreaterThan(0.9);
    expect(getSavannaSeasonLabel(nhJuly)).toBe('wet');
    expect(nhJan).toBeLessThan(0.1);
    expect(getSavannaSeasonLabel(nhJan)).toBe('dry');

    // Southern Hemisphere (e.g. Serengeti / Botswana, -3 deg): Jan/Feb wet, Jul/Aug dry
    const shJan = computeSavannaWetSeasonFactor(22, -3);
    const shJuly = computeSavannaWetSeasonFactor(205, -3);
    expect(shJan).toBeGreaterThan(0.9);
    expect(getSavannaSeasonLabel(shJan)).toBe('wet');
    expect(shJuly).toBeLessThan(0.1);
    expect(getSavannaSeasonLabel(shJuly)).toBe('dry');

    // Shoulder month (transition) stays between wet and dry
    const nhShoulder = computeSavannaWetSeasonFactor(114, 12);
    expect(nhShoulder).toBeGreaterThan(0.2);
    expect(nhShoulder).toBeLessThan(0.8);
    expect(getSavannaSeasonLabel(nhShoulder)).toBe('transition');
  });

  it('enforces all 6 savanna tree species, water-bound fever trees, huge rare baobabs, and 5-15% cover', () => {
    // Dry plains must NEVER emit fever trees
    const dryCounts = new Map<string, number>();
    for (let i = 0; i < 200; i++) {
      const sp = pickSavannaSubSpeciesFromAcacia(i / 200, SAVANNA_FEVER_TREE_MAX_WATER_M + 10);
      dryCounts.set(sp, (dryCounts.get(sp) ?? 0) + 1);
    }
    expect(dryCounts.get('feverTree') ?? 0).toBe(0);
    expect(dryCounts.get('acacia') ?? 0).toBeGreaterThan(0);
    expect(dryCounts.get('whistlingThorn') ?? 0).toBeGreaterThan(0);
    expect(dryCounts.get('candelabraEuphorbia') ?? 0).toBeGreaterThan(0);
    expect(dryCounts.get('sausageTree') ?? 0).toBeGreaterThan(0);

    // Near real water (<= 28 m), fever trees dominate
    const wetCounts = new Map<string, number>();
    for (let i = 0; i < 200; i++) {
      const sp = pickSavannaSubSpeciesFromAcacia(i / 200, 10);
      wetCounts.set(sp, (wetCounts.get(sp) ?? 0) + 1);
    }
    expect(wetCounts.get('feverTree') ?? 0).toBeGreaterThan(100);

    // Baobab height bounds are huge (14..25 m) and rarity is ~8%
    const baobabBounds = savannaTreeHeightBounds('baobab');
    expect(baobabBounds.min).toBe(14.0);
    expect(baobabBounds.max).toBe(25.0);
    expect(savannaSubSpeciesHeightMult('whistlingThorn')).toBeLessThan(savannaSubSpeciesHeightMult('acacia'));
    expect(savannaSubSpeciesWidthRatio('acacia')).toBeGreaterThan(savannaSubSpeciesWidthRatio('candelabraEuphorbia'));

    // Baked savanna forest field density strictly stays in 5-15% band away from water
    const grid = 20;
    const biomeMask = new Uint8Array(grid * grid).fill(BIOME_GRASS);
    const heights = new Float32Array(grid * grid).fill(900);
    const waterSdf = new Float32Array(grid * grid).fill(200);
    const ff = buildForestFieldFromBiomeMaskPure({
      lat: -2.33,
      lon: 34.83,
      sizeM: 400,
      halfM: 200,
      gridSize: grid,
      spacingM: 400 / (grid - 1),
      heights,
      activeWaterSurface: new Float32Array(grid * grid).fill(NaN),
      waterSdfSize: grid,
      waterSdf,
      biomeMask,
      bankMask: new Uint8Array(grid * grid),
      bankWeight: new Uint8Array(grid * grid),
      treeLineM: 3400,
    });
    const maxNonZero = Array.from(ff.density).reduce((m, v) => Math.max(m, v), 0) / 255;
    if (maxNonZero > 0) {
      expect(maxNonZero).toBeGreaterThanOrEqual(SAVANNA_MIN_DENSITY - 0.005);
      expect(maxNonZero).toBeLessThanOrEqual(SAVANNA_MAX_DENSITY + 0.06);
    }
  });

  it('classifies savanna grass zones, rare props, and golden-haze/orange-sunset atmosphere', () => {
    expect(classifySavannaGrass(SAVANNA_ELEPHANT_GRASS_MAX_WATER_M - 4, 0.2, 0.5)).toBe('elephantGrass');
    expect(classifySavannaGrass(100, 0.82, 0.5)).toBe('elephantGrass');
    expect(classifySavannaGrass(100, 0.2, 0.12)).toBe('shortGrazed');
    expect(classifySavannaGrass(100, 0.2, 0.65)).toBe('redOatGrass');

    expect(pickSavannaPropKind(0.996, 6, false)).toBe('graniteOutcrop');
    expect(pickSavannaPropKind(0.989, 6, false)).toBe('dryLog');
    expect(pickSavannaPropKind(0.984, 6, false)).toBe('termiteMound');
    expect(pickSavannaPropKind(0.984, 6, true)).not.toBe('termiteMound');
    expect(pickSavannaPropKind(0.968, 6, false)).toBe('bleachedBranch');
    expect(pickSavannaPropKind(0.89, 6, false)).toBe('thornBush');

    // Savanna ground flora table includes new red oat grass, elephant grass, dryLog, bleachedBranch, graniteOutcrop
    const savFlora = BIOME_FLORA_TABLE.savanna;
    expect(savFlora.includes('redOatGrass')).toBe(true);
    expect(savFlora.includes('elephantGrass')).toBe(true);
    expect(savFlora.includes('bleachedBranch')).toBe(true);
    expect(savFlora.includes('graniteOutcrop')).toBe(true);
    expect(savFlora.includes('dryLog')).toBe(true);

    // Dry-season daytime has stronger golden haze & dry dust than wet season
    const dryDay = computeSavannaAtmosphereProfile(0, 0, 0, 35);
    const wetDay = computeSavannaAtmosphereProfile(0, 1, 0, 35);
    expect(dryDay.goldenHazeMix).toBeGreaterThan(wetDay.goldenHazeMix);
    expect(dryDay.dryDustMix).toBeGreaterThan(wetDay.dryDustMix);
    expect(wetDay.bigSkyFogMult).toBeGreaterThan(dryDay.bigSkyFogMult);

    // Low solar elevation peaks strong orange sunset glow
    const sunset = computeSavannaAtmosphereProfile(0.25, 0.2, 0, 4);
    expect(sunset.orangeSunsetMix).toBeGreaterThan(0.5);
    expect(dryDay.orangeSunsetMix).toBeLessThan(0.05);
  });
});
