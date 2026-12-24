import { describe, expect, it } from 'vitest';
import { buildTreeLitterMap } from '../terrain/litterMap';
import {
  BIOME_FOREST,
  BIOME_GRASS,
  BIOME_ROCK,
  BIOME_WATER,
} from '../terrain/mapTypes';
import {
  FOREST_TYPE_BOREAL,
  FOREST_TYPE_BROADLEAF,
  FOREST_TYPE_MIXED,
  FOREST_TYPE_PINE_HEATH,
  MUSHROOM_FLORA,
  type GroundFloraKey,
} from '../world/biomeEcology';
import {
  generateCellInstances,
  SPECIES_BROADLEAF,
  SPECIES_CONIFER,
  SPECIES_MTN_DEAD_CONIFER,
  SPECIES_MTN_FIR,
  SPECIES_MTN_PINE,
  SPECIES_MTN_SPRUCE_FULL,
  SPECIES_NONE,
  SPECIES_PINE,
  type ForestInstance,
  type ForestSample,
} from '../world/forestField';

function generateGrid(
  cellSpan: number,
  seed: number,
  sample: ForestSample,
  cellSizeM = 64,
): ForestInstance[] {
  const all: ForestInstance[] = [];
  for (let cz = 0; cz < cellSpan; cz++) {
    for (let cx = 0; cx < cellSpan; cx++) {
      const cell = generateCellInstances({
        cellX: cx,
        cellZ: cz,
        cellSizeM,
        band: 'near',
        densityScale: 1.0,
        maxInstances: 1900,
        seed,
        sampleAt: () => sample,
      });
      for (const inst of cell) all.push(inst);
    }
  }
  return all;
}

describe('Nature Dev 01: Forest floor & understory naturalness', () => {
  it('produces organic spatial clustering with uneven patches rather than uniform scatter', () => {
    const sample: ForestSample = {
      density: 0.72,
      species: SPECIES_BROADLEAF,
      heightM: 22,
      shrubDensity: 0.78,
      forestType: FOREST_TYPE_BROADLEAF,
      biomeCode: BIOME_FOREST,
      moisture: 0.68,
      altRatio: 0.25,
      slopeDeg: 6,
      waterDistM: 40,
      season: 'summer',
    };
    const items = generateGrid(4, 12345, sample);
    const undergrowth = items.filter((i) => i.isUndergrowth);
    expect(undergrowth.length).toBeGreaterThan(200);

    // Measure 16 m x 16 m sub-quadrant count dispersion (variance / mean = Fano factor).
    // Uniform/Poisson scatter has Fano ~ 1; organic clumping + gaps exceeds 1.5.
    const bins = new Map<string, number>();
    for (const inst of undergrowth) {
      const bx = Math.floor(inst.wx / 16);
      const bz = Math.floor(inst.wz / 16);
      const key = `${bx},${bz}`;
      bins.set(key, (bins.get(key) ?? 0) + 1);
    }
    const counts = Array.from(bins.values());
    expect(counts.length).toBeGreaterThanOrEqual(40);
    const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
    const variance = counts.reduce((s, c) => s + (c - mean) * (c - mean), 0) / counts.length;
    const fano = variance / Math.max(0.01, mean);
    expect(fano).toBeGreaterThan(1.5);

    // Ensure both lush patches and quieter lower-density gaps exist
    const minBin = Math.min(...counts);
    const maxBin = Math.max(...counts);
    expect(maxBin).toBeGreaterThan(minBin * 2.2);
  });

  it('responds clearly to moisture for mushrooms, ferns, and dry tufts', () => {
    const drySample: ForestSample = {
      density: 0.74,
      species: SPECIES_BROADLEAF,
      heightM: 22,
      shrubDensity: 0.76,
      forestType: FOREST_TYPE_BROADLEAF,
      biomeCode: BIOME_FOREST,
      moisture: 0.24,
      altRatio: 0.25,
      slopeDeg: 10,
      waterDistM: 120,
      season: 'summer',
    };
    const moistSample: ForestSample = {
      ...drySample,
      moisture: 0.80,
      waterDistM: 12,
    };

    const dry = generateGrid(2, 777, drySample).filter((i) => i.isUndergrowth);
    const moist = generateGrid(2, 777, moistSample).filter((i) => i.isUndergrowth);

    const dryMushrooms = dry.filter((i) => i.groundKind && MUSHROOM_FLORA.has(i.groundKind as GroundFloraKey)).length;
    const moistMushrooms = moist.filter((i) => i.groundKind && MUSHROOM_FLORA.has(i.groundKind as GroundFloraKey)).length;
    const dryFerns = dry.filter((i) => i.groundKind === 'fern' || i.groundKind === 'fernShade').length;
    const moistFerns = moist.filter((i) => i.groundKind === 'fern' || i.groundKind === 'fernShade').length;

    expect(dryMushrooms).toBe(0);
    expect(moistMushrooms).toBeGreaterThan(15);
    expect(moistFerns).toBeGreaterThan(dryFerns * 2);
  });

  it('responds clearly to canopy shade and forest type', () => {
    const meadow = generateGrid(2, 909, {
      density: 0.0,
      species: SPECIES_NONE,
      heightM: 0,
      shrubDensity: 0.25,
      biomeCode: BIOME_GRASS,
      moisture: 0.68,
      altRatio: 0.22,
      slopeDeg: 5,
      waterDistM: 60,
      season: 'summer',
    }).filter((i) => i.isUndergrowth);

    const shadedCore = generateGrid(2, 909, {
      density: 0.82,
      species: SPECIES_BROADLEAF,
      heightM: 24,
      shrubDensity: 0.80,
      forestType: FOREST_TYPE_BROADLEAF,
      biomeCode: BIOME_FOREST,
      moisture: 0.68,
      altRatio: 0.22,
      slopeDeg: 5,
      waterDistM: 60,
      season: 'summer',
    }).filter((i) => i.isUndergrowth);

    const meadowMushrooms = meadow.filter((i) => i.groundKind && MUSHROOM_FLORA.has(i.groundKind as GroundFloraKey)).length;
    const coreMushrooms = shadedCore.filter((i) => i.groundKind && MUSHROOM_FLORA.has(i.groundKind as GroundFloraKey)).length;
    const meadowShadeFerns = meadow.filter((i) => i.groundKind === 'fernShade').length;
    const coreShadeFerns = shadedCore.filter((i) => i.groundKind === 'fernShade').length;

    expect(meadowMushrooms).toBe(0);
    expect(coreMushrooms).toBeGreaterThan(10);
    expect(meadowShadeFerns).toBe(0);
    expect(coreShadeFerns).toBeGreaterThan(10);

    // Closed boreal conifer forest leaves quieter floor than lush broadleaf core
    const borealCore = generateGrid(2, 909, {
      density: 0.90,
      species: SPECIES_CONIFER,
      heightM: 24,
      shrubDensity: 0.58,
      forestType: FOREST_TYPE_BOREAL,
      biomeCode: BIOME_FOREST,
      moisture: 0.56,
      altRatio: 0.52,
      slopeDeg: 8,
      waterDistM: 70,
      season: 'summer',
    }).filter((i) => i.isUndergrowth);
    expect(shadedCore.length).toBeGreaterThan(borealCore.length);

    // Pine heath favors heather/blueberry/dryTuft over lush shade ferns
    const pineHeath = generateGrid(2, 909, {
      density: 0.66,
      species: SPECIES_PINE,
      heightM: 19,
      shrubDensity: 0.68,
      forestType: FOREST_TYPE_PINE_HEATH,
      biomeCode: BIOME_FOREST,
      moisture: 0.44,
      altRatio: 0.28,
      slopeDeg: 6,
      waterDistM: 90,
      season: 'summer',
    }).filter((i) => i.isUndergrowth);
    const heathShrubs = pineHeath.filter((i) => i.groundKind === 'heather' || i.groundKind === 'blueberry').length;
    expect(heathShrubs).toBeGreaterThan(10);
  });

  it('anchors shelf fungi exclusively to decaying wood and preserves all 7 mushroom varieties', () => {
    const items = generateGrid(4, 4242, {
      density: 0.78,
      species: SPECIES_BROADLEAF,
      heightM: 23,
      shrubDensity: 0.82,
      forestType: FOREST_TYPE_MIXED,
      biomeCode: BIOME_FOREST,
      moisture: 0.74,
      altRatio: 0.30,
      slopeDeg: 6,
      waterDistM: 35,
      season: 'autumn',
      nearRottingWood: false,
    });

    const woodPoints = items.filter((i) => i.groundKind === 'fallenLog' || i.groundKind === 'stump');
    const shelfFungi = items.filter((i) => i.groundKind === 'mushroomShelf');
    expect(woodPoints.length).toBeGreaterThan(0);
    expect(shelfFungi.length).toBeGreaterThan(0);

    // Every single shelf fungus must sit close to a fallen log or stump
    for (const sh of shelfFungi) {
      let minDist = Infinity;
      for (const w of woodPoints) {
        const d = Math.hypot(sh.wx - w.wx, sh.wz - w.wz);
        if (d < minDist) minDist = d;
      }
      expect(minDist).toBeLessThan(1.6);
    }

    // All 7 existing mushroom varieties remain represented naturally across a mixed damp autumn stand
    const mushKinds = new Set(
      items
        .filter((i) => i.groundKind && MUSHROOM_FLORA.has(i.groundKind as GroundFloraKey))
        .map((i) => i.groundKind),
    );
    for (const expected of MUSHROOM_FLORA) {
      expect(mushKinds.has(expected), `missing mushroom variety ${expected}`).toBe(true);
    }

    // Near rotting wood context boosts brown boletes & shelf fungi over non-wood ground
    const nearWoodItems = generateGrid(2, 5151, {
      density: 0.62,
      species: SPECIES_BROADLEAF,
      heightM: 22,
      shrubDensity: 0.78,
      forestType: FOREST_TYPE_MIXED,
      biomeCode: BIOME_FOREST,
      moisture: 0.70,
      altRatio: 0.28,
      slopeDeg: 5,
      waterDistM: 40,
      season: 'autumn',
      nearRottingWood: true,
    });
    const noWoodItems = generateGrid(2, 5151, {
      density: 0.62,
      species: SPECIES_BROADLEAF,
      heightM: 22,
      shrubDensity: 0.78,
      forestType: FOREST_TYPE_MIXED,
      biomeCode: BIOME_FOREST,
      moisture: 0.70,
      altRatio: 0.28,
      slopeDeg: 5,
      waterDistM: 40,
      season: 'autumn',
      nearRottingWood: false,
    });
    const nearWoodMush = nearWoodItems.filter((i) => i.groundKind && MUSHROOM_FLORA.has(i.groundKind as GroundFloraKey)).length;
    const noWoodMush = noWoodItems.filter((i) => i.groundKind && MUSHROOM_FLORA.has(i.groundKind as GroundFloraKey)).length;
    expect(nearWoodMush).toBeGreaterThan(noWoodMush);
  });

  it('excludes vegetation from water, steep cliffs, excluded footprints, and snow mushrooms/flowers', () => {
    const base: ForestSample = {
      density: 0.8,
      species: SPECIES_BROADLEAF,
      heightM: 22,
      shrubDensity: 0.8,
      biomeCode: BIOME_FOREST,
      moisture: 0.72,
      altRatio: 0.25,
      slopeDeg: 5,
      waterDistM: 30,
      season: 'summer',
    };
    expect(generateGrid(1, 77, { ...base, biomeCode: BIOME_WATER, waterDistM: -2 }).length).toBe(0);
    expect(generateGrid(1, 77, { ...base, density: 0, species: SPECIES_NONE, biomeCode: BIOME_ROCK, slopeDeg: 42 }).length).toBe(0);
    expect(generateGrid(1, 77, { ...base, isExcluded: true }).length).toBe(0);

    const snowy = generateGrid(1, 77, { ...base, snowCoverage: 0.95, snowDeep: 0.85, altRatio: 0.95 });
    for (const inst of snowy) {
      if (inst.groundKind) {
        expect(MUSHROOM_FLORA.has(inst.groundKind as GroundFloraKey)).toBe(false);
        expect(inst.groundKind === 'wildflower' || inst.groundKind === 'wildflowerCool').toBe(false);
      }
    }
  });

  it('is strictly deterministic for identical seeds/coords and preserves near/mid LOD behavior', () => {
    const sample: ForestSample = {
      density: 0.76,
      species: SPECIES_CONIFER,
      heightM: 22,
      shrubDensity: 0.72,
      forestType: FOREST_TYPE_BOREAL,
      biomeCode: BIOME_FOREST,
      moisture: 0.62,
      altRatio: 0.45,
      slopeDeg: 8,
      waterDistM: 50,
      season: 'summer',
    };
    const runA = generateCellInstances({ cellX: 2, cellZ: -3, cellSizeM: 64, band: 'near', densityScale: 1, maxInstances: 1500, seed: 888, sampleAt: () => sample });
    const runB = generateCellInstances({ cellX: 2, cellZ: -3, cellSizeM: 64, band: 'near', densityScale: 1, maxInstances: 1500, seed: 888, sampleAt: () => sample });
    const runC = generateCellInstances({ cellX: 2, cellZ: -3, cellSizeM: 64, band: 'near', densityScale: 1, maxInstances: 1500, seed: 889, sampleAt: () => sample });
    expect(runA).toEqual(runB);
    expect(runA).not.toEqual(runC);

    const mid = generateCellInstances({ cellX: 0, cellZ: 0, cellSizeM: 128, band: 'mid', densityScale: 1, maxInstances: 200, seed: 888, sampleAt: () => sample });
    expect(mid.length).toBeGreaterThan(20);
    expect(mid.every((m) => !m.isUndergrowth && m.trunkRadiusM === 0)).toBe(true);
  });

  it('stamps needle litter and moss shade for mountain conifer species while skipping dead snags', () => {
    const makeSingleTree = (sp: number) =>
      buildTreeLitterMap(
        {
          cellSizeM: 64,
          spacingM: 4.5,
          seed: 11,
          totalTrees: 1,
          cells: [
            {
              cx: 0,
              cz: 0,
              count: 1,
              localX: Uint16Array.from([32768]),
              localZ: Uint16Array.from([32768]),
              species: Uint8Array.from([sp]),
              size: Uint16Array.from([36000]),
              id: Uint32Array.from([1]),
            },
          ],
        },
        512,
        256,
        64,
      );

    for (const sp of [SPECIES_MTN_SPRUCE_FULL, SPECIES_MTN_FIR, SPECIES_MTN_PINE]) {
      const lit = makeSingleTree(sp);
      expect(lit.hasAny, `species ${sp} should stamp litter`).toBe(true);
      const mid = (35 * 64 + 35) * 4;
      expect(lit.rgba[mid + 1], `species ${sp} should write needle litter G`).toBeGreaterThan(0);
      expect(lit.rgba[mid + 2], `species ${sp} should write moss/shade B`).toBeGreaterThan(0);
    }

    const deadLit = makeSingleTree(SPECIES_MTN_DEAD_CONIFER);
    expect(deadLit.hasAny).toBe(false);
  });
});
