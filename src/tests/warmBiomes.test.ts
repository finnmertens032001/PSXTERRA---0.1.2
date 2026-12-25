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
import { BIOME_TELEPORT_OPTIONS, findBiomeTeleportTarget } from '../world/sunnyGlade';
import {
  estimateOrchardFromGroundColor,
  isOnPlantedGroveRow,
  isWarmBiomeSpecies,
  pickSavannaSpecies,
  SPECIES_BAOBAB,
  SPECIES_CANOPY_TREE,
  SPECIES_OLIVE_TREE,
  warmSpeciesHeightBounds,
  WARM_BIOME_SPECIES_LIST,
} from '../world/warmBiomeData';
import {
  buildOrchardOverpassQuery,
  classifyOrchardTags,
  parseOrchardOverpassResponse,
  rasterizeOrchardsToMask,
} from '../data/orchardFetcher';
import { bakeTreesForMap, type BakeTreesInput } from '../terrain/bakedTrees';
import { buildForestFieldFromBiomeMaskPure } from '../terrain/bakedForestBuilder';
import { BIOME_FOREST } from '../terrain/mapTypes';
import { dominantClimateKind, estimateClimateWeights } from '../world/climate';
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
import { FOREST_TYPE_MEDITERRANEAN } from '../world/mediterraneanData';
import { SPECIES_ORANGE_TREE } from '../world/warmBiomeData';
import type { ForestField } from '../world/forestField';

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
});
