import { describe, expect, it } from 'vitest';
import {
  BIOME_VIEW_LEGEND,
  classifyForestType,
  computeForestTypeWeights,
  computeMapEcology,
  FOREST_TYPE_MEDITERRANEAN,
  FOREST_WEIGHT_COUNT,
  FOREST_WEIGHT_TYPES,
  getAllowedFloraForZone,
  isFloraAllowedInZone,
  resolveGroundBiomeZone,
} from '../world/biomeEcology';
import {
  applyAltitudeClimateOverride,
  dominantClimateKind,
  estimateClimateWeights,
  lookupClimateWeights,
} from '../world/climate';
import {
  isMediterraneanSpecies,
  MEDITERRANEAN_SPECIES_LIST,
  SPECIES_ALEPPO_PINE,
  SPECIES_CORK_OAK,
  SPECIES_CYPRESS,
  SPECIES_HOLM_OAK,
  SPECIES_UMBRELLA_PINE,
} from '../world/mediterraneanData';
import {
  bakeTreesForMap,
  isBroadleafLikeSpecies,
  isConiferLikeSpecies,
  speciesCanopyColorRgb,
  speciesTrunkRadius,
} from '../terrain/bakedTrees';
import { buildForestFieldFromBiomeMaskPure } from '../terrain/bakedForestBuilder';
import { BIOME_FOREST, BIOME_GRASS } from '../terrain/mapTypes';
import { BIOME_TELEPORT_OPTIONS, findBiomeTeleportTarget } from '../world/sunnyGlade';
import { BILLBOARD_ATLAS_ROWS, BILLBOARD_SNOW_ROW_OFFSET } from '../textures/foliage';

function sumWeights(w: {
  temperate: number;
  mediterranean: number;
  savanna: number;
  hotDesert: number;
  tropicalRainforest: number;
}): number {
  return w.temperate + w.mediterranean + w.savanna + w.hotDesert + w.tropicalRainforest;
}

describe('Step 1: offline Köppen climate lookup', () => {
  it('keeps Transylvania, Alps, Central/Northern Europe strictly pure temperate', () => {
    const coolCoords: Array<[string, number, number]> = [
      ['Transylvania (Cluj)', 46.77, 23.59],
      ['Transylvania (Brașov)', 45.65, 25.60],
      ['Swiss Alps (Zermatt)', 46.02, 7.75],
      ['Austrian Alps (Innsbruck)', 47.27, 11.40],
      ['Balaton / Tihany', 46.91, 17.88],
      ['Munich', 48.14, 11.58],
      ['Stockholm', 59.33, 18.07],
      ['Seattle', 47.61, -122.33],
      ['New York', 40.71, -74.01],
    ];
    for (const [, lat, lon] of coolCoords) {
      const w = lookupClimateWeights(lat, lon);
      expect(w.temperate).toBe(1);
      expect(w.mediterranean).toBe(0);
      expect(w.savanna).toBe(0);
      expect(w.hotDesert).toBe(0);
      expect(w.tropicalRainforest).toBe(0);
      expect(dominantClimateKind(w)).toBe('temperate');
    }
  });

  it('classifies iconic Mediterranean, savanna, desert, and rainforest regions from lat+lon', () => {
    const medCoords: Array<[string, number, number]> = [
      ['Rome', 41.90, 12.50],
      ['Crete', 35.24, 24.81],
      ['Seville', 37.39, -5.98],
      ['Provence', 43.30, 5.37],
      ['California coast', 36.60, -121.89],
      ['Central Chile', -33.45, -70.66],
      ['Cape Town', -33.92, 18.42],
      ['Perth SW Australia', -31.95, 115.86],
    ];
    for (const [, lat, lon] of medCoords) {
      const w = lookupClimateWeights(lat, lon);
      expect(w.mediterranean).toBeGreaterThan(0.8);
      expect(dominantClimateKind(w)).toBe('mediterranean');
      expect(sumWeights(w)).toBeCloseTo(1, 5);
    }

    expect(dominantClimateKind(lookupClimateWeights(-2.3, 34.8))).toBe('savanna'); // Serengeti
    expect(dominantClimateKind(lookupClimateWeights(-15.5, -47.9))).toBe('savanna'); // Cerrado
    expect(dominantClimateKind(lookupClimateWeights(23.8, 11.2))).toBe('hotDesert'); // Sahara
    expect(dominantClimateKind(lookupClimateWeights(24.0, 46.0))).toBe('hotDesert'); // Arabia
    expect(dominantClimateKind(lookupClimateWeights(-25.0, 134.0))).toBe('hotDesert'); // Outback
    expect(dominantClimateKind(lookupClimateWeights(-3.1, -60.0))).toBe('tropicalRainforest'); // Amazon
    expect(dominantClimateKind(lookupClimateWeights(0.4, 21.5))).toBe('tropicalRainforest'); // Congo
    expect(dominantClimateKind(lookupClimateWeights(1.5, 114.0))).toBe('tropicalRainforest'); // Borneo
  });

  it('transitions smoothly across soft climate borders', () => {
    // Stepping north out of Provence toward the French Alps
    const south = lookupClimateWeights(43.7, 5.5).mediterranean;
    const edge = lookupClimateWeights(44.5, 5.5).mediterranean;
    const north = lookupClimateWeights(45.6, 5.5).mediterranean;
    expect(south).toBe(1);
    expect(edge).toBeGreaterThan(0);
    expect(edge).toBeLessThan(1);
    expect(north).toBe(0);
  });

  it('overrides warm climates toward temperate/cold on high mountains', () => {
    const base = lookupClimateWeights(35.24, 24.81); // Crete
    const low = applyAltitudeClimateOverride(base, 0.2);
    const mid = applyAltitudeClimateOverride(base, 0.55);
    const peak = applyAltitudeClimateOverride(base, 0.85);
    expect(low.mediterranean).toBeGreaterThan(0.95);
    expect(mid.mediterranean).toBeGreaterThan(0.1);
    expect(mid.mediterranean).toBeLessThan(low.mediterranean);
    expect(peak.mediterranean).toBe(0);
    expect(peak.temperate).toBe(1);
    expect(estimateClimateWeights(35.24, 24.81, 0.85).temperate).toBe(1);
  });
});

describe('Step 2.1: Mediterranean scrub & woodland biome', () => {
  it('extends fixed-size forest weights & atlas contracts without moving existing slots', () => {
    expect(FOREST_WEIGHT_COUNT).toBe(15);
    expect(FOREST_WEIGHT_TYPES.length).toBe(FOREST_WEIGHT_COUNT);
    expect(FOREST_WEIGHT_TYPES[8]).toBe(FOREST_TYPE_MEDITERRANEAN);
    expect(BILLBOARD_SNOW_ROW_OFFSET).toBe(33);
    expect(BILLBOARD_ATLAS_ROWS).toBe(66);
  });

  it('leaves temperate weights with zero Mediterranean contribution', () => {
    const w = computeForestTypeWeights({
      tempNorm: 0.55,
      moistureNorm: 0.55,
      altRatio: 0.25,
      noise: 0.5,
      mediterranean01: 0,
    });
    expect(w[8]).toBe(0);
    const sum = Array.from(w).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 5);
  });

  it('classifies warm Mediterranean lowlands as Mediterranean while keeping cold peaks alpine', () => {
    expect(
      classifyForestType({
        tempNorm: 0.72,
        moistureNorm: 0.32,
        altRatio: 0.2,
        noise: 0.5,
        mediterranean01: 0.95,
      }),
    ).toBe(FOREST_TYPE_MEDITERRANEAN);

    expect(
      classifyForestType({
        tempNorm: 0.22,
        moistureNorm: 0.5,
        altRatio: 0.92,
        noise: 0.5,
        mediterranean01: 0,
      }),
    ).not.toBe(FOREST_TYPE_MEDITERRANEAN);
  });

  it('registers all 5 Mediterranean tree species with valid families, radii, and colors', () => {
    expect(MEDITERRANEAN_SPECIES_LIST).toEqual([
      SPECIES_HOLM_OAK,
      SPECIES_CORK_OAK,
      SPECIES_ALEPPO_PINE,
      SPECIES_UMBRELLA_PINE,
      SPECIES_CYPRESS,
    ]);
    for (const sp of MEDITERRANEAN_SPECIES_LIST) {
      expect(isMediterraneanSpecies(sp)).toBe(true);
      expect(speciesTrunkRadius(sp, 14)).toBeGreaterThan(0.15);
      const rgb = speciesCanopyColorRgb(sp);
      expect(rgb[0]).toBeGreaterThan(0);
      expect(rgb[1]).toBeGreaterThan(0);
      expect(rgb[2]).toBeGreaterThan(0);
    }
    expect(isBroadleafLikeSpecies(SPECIES_HOLM_OAK)).toBe(true);
    expect(isBroadleafLikeSpecies(SPECIES_CORK_OAK)).toBe(true);
    expect(isConiferLikeSpecies(SPECIES_ALEPPO_PINE)).toBe(true);
    expect(isConiferLikeSpecies(SPECIES_UMBRELLA_PINE)).toBe(true);
    expect(isConiferLikeSpecies(SPECIES_CYPRESS)).toBe(true);
  });

  it('bakes Mediterranean woodland with all 5 species and maquis/rosemary undergrowth', () => {
    const gridSize = 64;
    const sizeM = 1024;
    const heights = new Float32Array(gridSize * gridSize).fill(45);
    const biomeMask = new Uint8Array(gridSize * gridSize).fill(BIOME_FOREST);
    const bankMask = new Uint8Array(gridSize * gridSize);
    const bankWeight = new Uint8Array(gridSize * gridSize);
    const activeWaterSurface = new Float32Array(gridSize * gridSize).fill(NaN);

    // Paint half open grass / half woodland so both scrub & woodland emerge
    for (let z = 0; z < gridSize; z++) {
      for (let x = 0; x < 24; x++) {
        biomeMask[z * gridSize + x] = BIOME_GRASS;
      }
    }

    const eco = computeMapEcology({
      heights,
      gridSize,
      sizeM,
      biomeMask,
      bankMask,
      bankWeight,
      activeWaterSurface,
      lat: 41.90,
      lon: 12.50, // Rome
      treeLineM: 1800,
      outSize: 64,
    });

    const field = buildForestFieldFromBiomeMaskPure({
      lat: 41.90,
      lon: 12.50,
      sizeM,
      halfM: sizeM * 0.5,
      gridSize,
      spacingM: sizeM / (gridSize - 1),
      heights,
      activeWaterSurface,
      waterSdfSize: 0,
      biomeMask,
      bankMask,
      bankWeight,
      treeLineM: 1800,
      ecology: eco,
    });

    const baked = bakeTreesForMap({
      seed: 41901250,
      heights,
      gridSize,
      sizeM,
      halfM: sizeM * 0.5,
      activeWaterSurface,
      waterSdfSize: 0,
      bankWeight,
      forestField: field,
      treeLineM: 1800,
    });

    const seen = new Set<number>();
    for (const cell of baked.cells) {
      for (let i = 0; i < cell.count; i++) {
        seen.add(cell.species[i]);
      }
    }
    for (const sp of MEDITERRANEAN_SPECIES_LIST) {
      expect(seen.has(sp)).toBe(true);
    }

    // Undergrowth zone allows maquis & rosemary and forbids cold-only heather/juniper
    const forestZone = resolveGroundBiomeZone({
      forestType: FOREST_TYPE_MEDITERRANEAN,
      density: 0.72,
      moisture: 0.34,
      altRatio: 0.15,
      slopeDeg: 5,
      snowCoverage: 0,
      snowDeep: 0,
    });
    expect(forestZone).toBe('mediterranean');
    expect(getAllowedFloraForZone(forestZone)).toContain('maquisBush');
    expect(getAllowedFloraForZone(forestZone)).toContain('rosemary');
    expect(isFloraAllowedInZone('heather', forestZone)).toBe(false);
    expect(isFloraAllowedInZone('juniper', forestZone)).toBe(false);

    const scrubZone = resolveGroundBiomeZone({
      forestType: FOREST_TYPE_MEDITERRANEAN,
      density: 0.1,
      moisture: 0.3,
      altRatio: 0.15,
      slopeDeg: 5,
      snowCoverage: 0,
      snowDeep: 0,
    });
    expect(scrubZone).toBe('mediterraneanScrub');
    expect(isFloraAllowedInZone('maquisBush', scrubZone)).toBe(true);
    expect(isFloraAllowedInZone('rosemary', scrubZone)).toBe(true);
  });

  it('includes Mediterranean Scrub legend entry and working teleport button', () => {
    expect(BIOME_VIEW_LEGEND.some((item) => item.label === 'Mediterranean Scrub')).toBe(true);
    expect(BIOME_TELEPORT_OPTIONS.some((opt) => opt.id === 'mediterranean')).toBe(true);

    const target = findBiomeTeleportTarget('mediterranean', {
      halfM: 400,
      playerX: 0,
      playerZ: 0,
      glades: [],
      getHeight: () => 40,
      isInWater: () => false,
      getWaterDistM: () => 120,
      getBiomeCode: () => BIOME_GRASS,
      getForestType: (x) => (x > 80 ? FOREST_TYPE_MEDITERRANEAN : 0),
      getForestDensity: () => 0.3,
    });
    expect(target).not.toBeNull();
    expect(target?.id).toBe('mediterranean');
  });
});
