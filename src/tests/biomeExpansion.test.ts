import { describe, expect, it } from 'vitest';
import {
  BIOME_FOREST,
  BIOME_GRASS,
  BIOME_WATER,
  BANK_MUD,
  BANK_NONE,
  BANK_REEDS,
  type BakedTreeData,
} from '../terrain/mapTypes';
import { buildForestFieldFromBiomeMaskPure } from '../terrain/bakedForestBuilder';
import { bakeTreesForMap } from '../terrain/bakedTrees';
import { buildTreeLitterMap } from '../terrain/litterMap';
import {
  BIOME_FLORA_TABLE,
  classifyForestType,
  computeForestTypeWeights,
  computeMapEcology,
  FOREST_TYPE_ALPINE,
  FOREST_TYPE_MOUNTAIN_CONIFER,
  FOREST_TYPE_NONE,
  FOREST_TYPE_WETLAND,
  FOREST_WEIGHT_COUNT,
  FOREST_WEIGHT_TYPES,
  getBiomeViewColor,
  isFloraAllowedInZone,
  resolveGroundBiomeZone,
  type GroundBiomeZone,
  type GroundFloraKey,
  type SeasonId,
} from '../world/biomeEcology';
import {
  generateCellInstances,
  SPECIES_ALDER,
  SPECIES_ASPEN,
  SPECIES_BEECH,
  SPECIES_BIRCH,
  SPECIES_BROADLEAF,
  SPECIES_CONIFER,
  SPECIES_DEAD_TREE,
  SPECIES_LARCH,
  SPECIES_MAPLE,
  SPECIES_NONE,
  SPECIES_OLD_OAK,
  SPECIES_PINE,
  SPECIES_WILLOW,
  type ForestSample,
} from '../world/forestField';
import { BIOME_TELEPORT_OPTIONS, findBiomeTeleportTarget } from '../world/sunnyGlade';

function makeSingleTreeData(species: number, heightM = 18): BakedTreeData {
  const cellSizeM = 64;
  return {
    cellSizeM,
    spacingM: 6,
    seed: 101,
    totalTrees: 1,
    cells: [
      {
        cx: 0,
        cz: 0,
        count: 1,
        localX: Uint16Array.from([32768]),
        localZ: Uint16Array.from([32768]),
        species: Uint8Array.from([species]),
        size: Uint16Array.from([Math.round((heightM / 45) * 65535)]),
        id: Uint32Array.from([1]),
      },
    ],
  };
}

describe('biome expansion: classification & smooth weights', () => {
  it('appends FOREST_TYPE_WETLAND at index 7 while preserving indices 0..6', () => {
    expect(FOREST_WEIGHT_COUNT).toBe(15);
    expect(FOREST_WEIGHT_TYPES[6]).toBe(FOREST_TYPE_MOUNTAIN_CONIFER);
    expect(FOREST_WEIGHT_TYPES[7]).toBe(FOREST_TYPE_WETLAND);
  });

  it('classifies flat wet concave basins as wetland while excluding steep slopes near water', () => {
    const basin = classifyForestType({
      tempNorm: 0.52,
      moistureNorm: 0.76,
      altRatio: 0.22,
      waterDistM: 45,
      noise: 0.5,
      slopeDeg: 3,
      valley: 0.42,
    });
    expect(basin).toBe(FOREST_TYPE_WETLAND);

    // Same moisture, steep slope -> NOT wetland
    const steepBank = classifyForestType({
      tempNorm: 0.52,
      moistureNorm: 0.76,
      altRatio: 0.22,
      waterDistM: 45,
      noise: 0.5,
      slopeDeg: 24,
      valley: 0.1,
    });
    expect(steepBank).not.toBe(FOREST_TYPE_WETLAND);

    // Alpine strictly requires high altRatio
    const lowlandCold = classifyForestType({
      tempNorm: 0.08,
      moistureNorm: 0.55,
      altRatio: 0.3,
      waterDistM: 80,
      noise: 0.5,
    });
    expect(lowlandCold).not.toBe(FOREST_TYPE_ALPINE);

    const highTreeline = classifyForestType({
      tempNorm: 0.12,
      moistureNorm: 0.45,
      altRatio: 0.94,
      waterDistM: 80,
      noise: 0.5,
    });
    expect(highTreeline).toBe(FOREST_TYPE_ALPINE);
  });

  it('computes normalized, smoothly transitioning 8-channel weights across moisture gradient', () => {
    const wPrev = new Float32Array(FOREST_WEIGHT_COUNT);
    const wCur = new Float32Array(FOREST_WEIGHT_COUNT);
    const steps = 40;
    for (let i = 0; i <= steps; i++) {
      const m = i / steps;
      computeForestTypeWeights(
        {
          tempNorm: 0.5,
          moistureNorm: m,
          altRatio: 0.2,
          waterDistM: 60,
          noise: 0.5,
          slopeDeg: 3,
          valley: 0.35 * m,
        },
        wCur,
      );
      let sum = 0;
      for (let k = 0; k < FOREST_WEIGHT_COUNT; k++) {
        expect(wCur[k]).toBeGreaterThanOrEqual(0);
        sum += wCur[k];
      }
      expect(sum).toBeCloseTo(1, 5);
      if (i > 0) {
        for (let k = 0; k < FOREST_WEIGHT_COUNT; k++) {
          expect(Math.abs(wCur[k] - wPrev[k]), `jump at m=${m} ch=${k}`).toBeLessThan(0.22);
        }
      }
      wPrev.set(wCur);
    }
    // Very wet concave flat point carries strong wetland weight
    expect(wCur[7]).toBeGreaterThan(0.45);
  });

  it('keeps mountain conifer weight pure with zero wetland leak', () => {
    const w = new Float32Array(FOREST_WEIGHT_COUNT);
    computeForestTypeWeights(
      {
        tempNorm: 0.35,
        moistureNorm: 0.85,
        altRatio: 0.55,
        waterDistM: 40,
        noise: 0.5,
        mountainTerrain01: 1.0,
        slopeDeg: 6,
        valley: 0.5,
      },
      w,
    );
    expect(w[6]).toBeGreaterThan(0.95);
    expect(w[7]).toBe(0);
    expect(w[3]).toBe(0);
  });

  it('assigns distinct biome view color for open wetland grass', () => {
    const wetlandRgb = getBiomeViewColor(BIOME_GRASS, BANK_NONE, 0, FOREST_TYPE_WETLAND, 0, false);
    const grassRgb = getBiomeViewColor(BIOME_GRASS, BANK_NONE, 0, FOREST_TYPE_NONE, 0, false);
    expect(wetlandRgb).not.toEqual(grassRgb);
  });
});

describe('biome expansion: computeMapEcology surfaceRgba & determinism', () => {
  it('populates deterministic surfaceRgba distinguishing wet basins and mountain meadows', () => {
    const n = 48;
    const total = n * n;
    const heights = new Float32Array(total);
    const activeWaterSurface = new Float32Array(total).fill(Number.NaN);
    const biomeMask = new Uint8Array(total);
    const bankMask = new Uint8Array(total);
    const bankWeight = new Uint8Array(total);

    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        const i = z * n + x;
        const dx = x - 12;
        const dz = z - 24;
        const dBasin = Math.hypot(dx, dz);

        if (dBasin < 3.5) {
          heights[i] = 18;
          activeWaterSurface[i] = 19.2;
          biomeMask[i] = BIOME_WATER;
          bankMask[i] = BANK_MUD;
          bankWeight[i] = 200;
        } else if (x < 24) {
          // Flat-bottomed concave lowland basin rising gently only near the rim
          const rim = Math.max(0, (dBasin - 7) / 9);
          heights[i] = 20 + rim * rim * 28;
          biomeMask[i] = BIOME_GRASS;
          if (dBasin < 6) {
            bankMask[i] = BANK_REEDS;
            bankWeight[i] = 180;
          }
        } else {
          const t = (x - 24) / (n - 25);
          heights[i] = 40 + t * 880;
          biomeMask[i] = BIOME_GRASS;
        }
      }
    }

    const opts = {
      heights,
      activeWaterSurface,
      biomeMask,
      bankMask,
      bankWeight,
      gridSize: n,
      sizeM: 2400,
      lat: 52,
      lon: 11,
      treeLineM: 1200,
      outSize: 48,
    };

    const ecoA = computeMapEcology(opts);
    const ecoB = computeMapEcology(opts);
    expect(ecoA.surfaceRgba).toBeDefined();
    expect(ecoA.surfaceRgba!.length).toBe(48 * 48 * 4);
    expect(ecoA.typeWeights.length).toBe(48 * 48 * FOREST_WEIGHT_COUNT);

    expect(Array.from(ecoA.surfaceRgba!)).toEqual(Array.from(ecoB.surfaceRgba!));
    expect(Array.from(ecoA.forestTypes)).toEqual(Array.from(ecoB.forestTypes));
    expect(Array.from(ecoA.typeWeights)).toEqual(Array.from(ecoB.typeWeights));

    // Basin wet channel near pond > mid-slope dry open point
    const basinIdx = (24 * 48 + 16) * 4;
    const slopeIdx = (24 * 48 + 38) * 4;
    expect(ecoA.surfaceRgba![basinIdx]).toBeGreaterThan(ecoA.surfaceRgba![slopeIdx]);

    // Upper open mountain grass has higher mountain meadow channel (A) than lowland basin
    const mtnIdx = (24 * 48 + 39) * 4 + 3;
    const lowIdx = (24 * 48 + 21) * 4 + 3;
    expect(ecoA.surfaceRgba![mtnIdx]).toBeGreaterThan(ecoA.surfaceRgba![lowIdx]);
  });
});

describe('biome expansion: tree suitability & litterMap audit fixes', () => {
  it('bakes alder/willow/birch/aspen/spruce in wetland forests and zero broadleaf in mountain conifer', () => {
    const n = 32;
    const sizeM = 512;
    const halfM = sizeM * 0.5;
    const spacingM = sizeM / (n - 1);
    const total = n * n;
    const heights = new Float32Array(total).fill(50);
    const water = new Float32Array(total).fill(Number.NaN);
    const bankMask = new Uint8Array(total);
    const bankWeight = new Uint8Array(total);
    const biomeMask = new Uint8Array(total).fill(BIOME_FOREST);
    const wWet = new Uint8Array(total * FOREST_WEIGHT_COUNT);
    const wMtn = new Uint8Array(total * FOREST_WEIGHT_COUNT);
    for (let i = 0; i < total; i++) {
      wWet[i * FOREST_WEIGHT_COUNT + 7] = 255;
      wMtn[i * FOREST_WEIGHT_COUNT + 6] = 255;
    }

    const wetField = buildForestFieldFromBiomeMaskPure({
      lat: 52,
      lon: 10,
      sizeM,
      halfM,
      gridSize: n,
      spacingM,
      heights,
      activeWaterSurface: water,
      waterSdfSize: n,
      biomeMask,
      bankMask,
      bankWeight,
      treeLineM: 1200,
      ecology: {
        size: n,
        forestTypes: new Uint8Array(total).fill(FOREST_TYPE_WETLAND),
        edgeFactor: new Uint8Array(total).fill(220),
        heightFactor: new Uint8Array(total).fill(180),
        shrubFactor: new Uint8Array(total).fill(200),
        signedEdgeDistM: new Float32Array(total).fill(80),
        ecoRgba: new Uint8Array(total * 4),
        typeWeights: wWet,
        warpedBiomeMask: biomeMask,
      },
    });

    const wetTrees = bakeTreesForMap({
      seed: 4242,
      sizeM,
      halfM,
      gridSize: n,
      heights,
      activeWaterSurface: water,
      waterSdfSize: n,
      bankWeight,
      forestField: wetField,
      treeLineM: 1200,
    });
    expect(wetTrees.totalTrees).toBeGreaterThan(0);

    const wetSpecies = new Set<number>();
    for (const cell of wetTrees.cells) {
      for (let i = 0; i < cell.count; i++) wetSpecies.add(cell.species[i]);
    }
    const allowedWet = new Set<number>([
      SPECIES_ALDER,
      SPECIES_WILLOW,
      SPECIES_BIRCH,
      SPECIES_ASPEN,
      SPECIES_CONIFER,
      SPECIES_PINE,
      SPECIES_DEAD_TREE,
    ]);
    for (const sp of wetSpecies) {
      expect(allowedWet.has(sp), `unexpected wetland species ${sp}`).toBe(true);
    }
    expect(wetSpecies.has(SPECIES_ALDER) || wetSpecies.has(SPECIES_WILLOW)).toBe(true);

    const mtnField = buildForestFieldFromBiomeMaskPure({
      lat: 47,
      lon: 11,
      sizeM,
      halfM,
      gridSize: n,
      spacingM,
      heights,
      activeWaterSurface: water,
      waterSdfSize: n,
      biomeMask,
      bankMask,
      bankWeight,
      treeLineM: 1200,
      ecology: {
        size: n,
        forestTypes: new Uint8Array(total).fill(FOREST_TYPE_MOUNTAIN_CONIFER),
        edgeFactor: new Uint8Array(total).fill(220),
        heightFactor: new Uint8Array(total).fill(190),
        shrubFactor: new Uint8Array(total).fill(160),
        signedEdgeDistM: new Float32Array(total).fill(80),
        ecoRgba: new Uint8Array(total * 4),
        typeWeights: wMtn,
        warpedBiomeMask: biomeMask,
      },
    });
    const mtnTrees = bakeTreesForMap({
      seed: 4242,
      sizeM,
      halfM,
      gridSize: n,
      heights,
      activeWaterSurface: water,
      waterSdfSize: n,
      bankWeight,
      forestField: mtnField,
      treeLineM: 1200,
    });
    expect(mtnTrees.totalTrees).toBeGreaterThan(0);
    const forbiddenBroads = new Set<number>([
      SPECIES_BROADLEAF,
      SPECIES_BIRCH,
      SPECIES_WILLOW,
      SPECIES_BEECH,
      SPECIES_ASPEN,
      SPECIES_MAPLE,
      SPECIES_ALDER,
      SPECIES_OLD_OAK,
    ]);
    for (const cell of mtnTrees.cells) {
      for (let i = 0; i < cell.count; i++) {
        expect(
          forbiddenBroads.has(cell.species[i]),
          `broadleaf leaked into mountainConifer: ${cell.species[i]}`,
        ).toBe(false);
      }
    }
  });

  it('stamps litter and moss for newly audited species in buildTreeLitterMap', () => {
    const broadRef = buildTreeLitterMap(makeSingleTreeData(SPECIES_BROADLEAF, 20), 64, 32, 32);
    let broadMossMax = 0;
    for (let i = 0; i < broadRef.rgba.length; i += 4) {
      if (broadRef.rgba[i + 2] > broadMossMax) broadMossMax = broadRef.rgba[i + 2];
    }

    const broadSpecies = [SPECIES_ALDER, SPECIES_ASPEN, SPECIES_BEECH, SPECIES_MAPLE, SPECIES_OLD_OAK];
    for (const sp of broadSpecies) {
      const res = buildTreeLitterMap(makeSingleTreeData(sp, 20), 64, 32, 32);
      expect(res.hasAny, `species ${sp} should stamp litter`).toBe(true);
      let leafMax = 0;
      let mossMax = 0;
      for (let i = 0; i < res.rgba.length; i += 4) {
        if (res.rgba[i] > leafMax) leafMax = res.rgba[i];
        if (res.rgba[i + 2] > mossMax) mossMax = res.rgba[i + 2];
      }
      expect(leafMax, `broadleaf species ${sp} leaf litter`).toBeGreaterThan(0);
      if (sp === SPECIES_ALDER) {
        expect(mossMax, 'alder should receive damp moss boost vs ordinary broadleaf').toBeGreaterThan(broadMossMax);
      }
    }

    const larchRes = buildTreeLitterMap(makeSingleTreeData(SPECIES_LARCH, 20), 64, 32, 32);
    expect(larchRes.hasAny).toBe(true);
    let needleMax = 0;
    for (let i = 0; i < larchRes.rgba.length; i += 4) {
      if (larchRes.rgba[i + 1] > needleMax) needleMax = larchRes.rgba[i + 1];
    }
    expect(needleMax, 'larch should stamp conifer needle litter').toBeGreaterThan(0);
  });
});

describe('biome expansion: new ground zones, flora tables & gating', () => {
  const newCases: Array<{
    zone: GroundBiomeZone;
    sample: ForestSample;
    expectedAny: GroundFloraKey[];
  }> = [
    {
      zone: 'wetland',
      sample: {
        density: 0.45,
        species: SPECIES_ALDER,
        heightM: 14,
        shrubDensity: 0.9,
        forestType: FOREST_TYPE_WETLAND,
        biomeCode: BIOME_FOREST,
        moisture: 0.84,
        tempNorm: 0.45,
        altRatio: 0.25,
        slopeDeg: 3,
        waterDistM: 28,
        valley: 0.45,
      },
      expectedAny: ['reed', 'sedge', 'woodlandMoss'],
    },
    {
      zone: 'wetMeadow',
      sample: {
        density: 0.04,
        species: SPECIES_NONE,
        heightM: 0,
        shrubDensity: 0.72,
        forestType: FOREST_TYPE_NONE,
        biomeCode: BIOME_GRASS,
        moisture: 0.71,
        tempNorm: 0.52,
        altRatio: 0.22,
        slopeDeg: 4,
        waterDistM: 42,
        valley: 0.18,
      },
      expectedAny: ['sedge', 'tallGrass', 'broadGrass'],
    },
    {
      zone: 'dryGrassland',
      sample: {
        density: 0.02,
        species: SPECIES_NONE,
        heightM: 0,
        shrubDensity: 0.55,
        forestType: FOREST_TYPE_NONE,
        biomeCode: BIOME_GRASS,
        moisture: 0.28,
        tempNorm: 0.62,
        altRatio: 0.22,
        slopeDeg: 7,
        waterDistM: 160,
        valley: -0.1,
      },
      expectedAny: ['dryTuft'],
    },
    {
      zone: 'mountainMeadow',
      sample: {
        density: 0.02,
        species: SPECIES_NONE,
        heightM: 0,
        shrubDensity: 0.7,
        forestType: FOREST_TYPE_NONE,
        biomeCode: BIOME_GRASS,
        moisture: 0.52,
        tempNorm: 0.34,
        altRatio: 0.78,
        slopeDeg: 10,
        waterDistM: 120,
        valley: 0,
      },
      expectedAny: ['blueberry', 'juniper', 'heather', 'tallGrass'],
    },
    {
      zone: 'shrubland',
      sample: {
        density: 0.04,
        species: SPECIES_NONE,
        heightM: 0,
        shrubDensity: 0.82,
        forestType: FOREST_TYPE_NONE,
        biomeCode: BIOME_GRASS,
        moisture: 0.36,
        tempNorm: 0.42,
        altRatio: 0.46,
        slopeDeg: 13,
        waterDistM: 130,
        valley: -0.05,
      },
      expectedAny: ['heather', 'juniper', 'blueberry'],
    },
  ];

  it('resolves all 5 new ground zones and strictly respects BIOME_FLORA_TABLE across all 4 seasons', () => {
    const seasons: SeasonId[] = ['spring', 'summer', 'autumn', 'winter'];
    for (const c of newCases) {
      const resolved = resolveGroundBiomeZone({
        biomeCode: c.sample.biomeCode ?? BIOME_GRASS,
        density: c.sample.density,
        forestType: c.sample.forestType,
        moisture: c.sample.moisture ?? 0.5,
        tempNorm: c.sample.tempNorm,
        altRatio: c.sample.altRatio ?? 0.2,
        slopeDeg: c.sample.slopeDeg ?? 4,
        waterDistM: c.sample.waterDistM,
        valley: c.sample.valley,
        snowCoverage: 0,
        snowDeep: 0,
      });
      expect(resolved, `expected ${c.zone}`).toBe(c.zone);

      const allowed = new Set<GroundFloraKey>(BIOME_FLORA_TABLE[c.zone]);
      const seenSummer = new Set<GroundFloraKey>();

      for (const season of seasons) {
        const items = generateCellInstances({
          cellX: 2,
          cellZ: -1,
          cellSizeM: 64,
          band: 'near',
          densityScale: 1.35,
          maxInstances: 1800,
          seed: 7711,
          sampleAt: () => ({ ...c.sample, season }),
        });
        expect(items.length, `${c.zone} ${season} should emit instances`).toBeGreaterThan(0);
        for (const inst of items) {
          if (!inst.isUndergrowth || !inst.groundKind) continue;
          const k = inst.groundKind as GroundFloraKey;
          expect(allowed.has(k), `zone=${c.zone} season=${season} leaked kind=${k}`).toBe(true);
          if (season === 'summer') seenSummer.add(k);
        }
      }

      const matched = c.expectedAny.some((k) => seenSummer.has(k));
      expect(matched, `zone=${c.zone} summer saw=${Array.from(seenSummer).join(',')}`).toBe(true);
    }
  });

  it('gates alpineMoss in cool wetlands vs warm lowland marshes', () => {
    expect(
      isFloraAllowedInZone('alpineMoss', 'wetland', {
        season: 'summer',
        tempNorm: 0.35,
        altRatio: 0.3,
      }),
    ).toBe(true);
    expect(
      isFloraAllowedInZone('alpineMoss', 'wetland', {
        season: 'summer',
        tempNorm: 0.72,
        altRatio: 0.2,
      }),
    ).toBe(false);
  });

  it('generates deterministic flora instances for repeated calls', () => {
    const sample: ForestSample = {
      density: 0.42,
      species: SPECIES_WILLOW,
      heightM: 12,
      shrubDensity: 0.85,
      forestType: FOREST_TYPE_WETLAND,
      biomeCode: BIOME_FOREST,
      moisture: 0.82,
      tempNorm: 0.48,
      altRatio: 0.24,
      slopeDeg: 2,
      waterDistM: 25,
      valley: 0.4,
      season: 'summer',
    };
    const a = generateCellInstances({
      cellX: 0,
      cellZ: 0,
      cellSizeM: 64,
      band: 'near',
      densityScale: 1.0,
      maxInstances: 900,
      seed: 999,
      sampleAt: () => sample,
    });
    const b = generateCellInstances({
      cellX: 0,
      cellZ: 0,
      cellSizeM: 64,
      band: 'near',
      densityScale: 1.0,
      maxInstances: 900,
      seed: 999,
      sampleAt: () => sample,
    });
    expect(a.length).toBe(b.length);
    expect(a.map((i) => `${i.groundKind}:${i.wx.toFixed(2)}:${i.wz.toFixed(2)}`)).toEqual(
      b.map((i) => `${i.groundKind}:${i.wx.toFixed(2)}:${i.wz.toFixed(2)}`),
    );
  });

  it('registers expanded biomes in teleport options and matches wetland/shrubland/mountainMeadow targets', () => {
    const ids = new Set(BIOME_TELEPORT_OPTIONS.map((o) => o.id));
    for (const id of ['wetland', 'mountainConifer', 'mountainMeadow', 'dryGrassland', 'shrubland'] as const) {
      expect(ids.has(id)).toBe(true);
    }

    const wetTarget = findBiomeTeleportTarget('wetland', {
      halfM: 400,
      playerX: 0,
      playerZ: 0,
      glades: [],
      getHeight: () => 25,
      isInWater: () => false,
      getWaterDistM: () => 40,
      getBiomeCode: () => BIOME_GRASS,
      getForestType: (x, z) => (x > 100 && z > 100 ? FOREST_TYPE_WETLAND : FOREST_TYPE_NONE),
      getForestDensity: () => 0.1,
      getSurfaceEcology: (x, z) => (x > 100 && z > 100 ? [0.8, 0, 0, 0] : [0, 0, 0, 0]),
    });
    expect(wetTarget).not.toBeNull();
    expect(wetTarget!.x).toBeGreaterThan(100);

    const mtnTarget = findBiomeTeleportTarget('mountainMeadow', {
      halfM: 400,
      playerX: 0,
      playerZ: 0,
      glades: [],
      getHeight: () => 650,
      isInWater: () => false,
      getWaterDistM: () => 120,
      getBiomeCode: () => BIOME_GRASS,
      getForestType: () => FOREST_TYPE_NONE,
      getForestDensity: () => 0,
      getSurfaceEcology: (x) => (x < -120 ? [0, 0, 0, 0.78] : [0, 0, 0, 0]),
    });
    expect(mtnTarget).not.toBeNull();
    expect(mtnTarget!.x).toBeLessThan(-120);
  });
});
