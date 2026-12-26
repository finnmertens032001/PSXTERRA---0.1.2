import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeRegionalEcologyProfile,
  evaluateRegionalEcologyAt,
  isPnwSpecies,
  isRegionalBroadleaf,
  isRegionalConifer,
  isRegionalSpecies,
  pickRegionalIdentityForTree,
  pickRegionalTreeSpecies,
  REGIONAL_SPECIES_LIST,
  regionalSpeciesBaseWidthRatio,
  regionalSpeciesCanopyColorRgb,
  regionalSpeciesHeightBounds,
  regionalSpeciesToBillboardRow,
  regionalSpeciesTrunkRadius,
  SPECIES_DOUGLAS_FIR,
  SPECIES_RED_ALDER,
  SPECIES_SIBERIAN_SPRUCE,
  SPECIES_SITKA_SPRUCE,
  SPECIES_WESTERN_HEMLOCK,
  SPECIES_WESTERN_REDCEDAR,
} from '../world/regionalEcology';
import {
  ALL_ACTIVE_TREE_SPECIES,
  FOREST_FIELD_SIZE,
  SPECIES_ALDER,
  SPECIES_ASPEN,
  SPECIES_BEECH,
  SPECIES_BIRCH,
  SPECIES_BROADLEAF,
  SPECIES_CONIFER,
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
} from '../world/forestField';
import {
  bakeTreesForMap,
  buildImpostorBlocksForCell,
  computeMapTreeSeed,
  decodeBakedTree,
  isBroadleafLikeSpecies,
  isConiferLikeSpecies,
  speciesCanopyColorRgb,
  speciesTrunkRadius,
  speciesWidthRatio,
} from '../terrain/bakedTrees';
import { buildTreeLitterMap } from '../terrain/litterMap';
import { computeMapEcology, FOREST_WEIGHT_COUNT } from '../world/biomeEcology';
import { lookupClimateWeights } from '../world/climate';
import { BIOME_FOREST, BIOME_GRASS, BIOME_SOIL } from '../terrain/mapTypes';
import { BILLBOARD_ATLAS_ROWS, BILLBOARD_SNOW_ROW_OFFSET } from '../textures/foliage';
import { MEADOW_GRASS_PALETTE } from '../style/palettes';

const SPECIES_CODES = {
  conifer: SPECIES_CONIFER,
  pine: SPECIES_PINE,
  larch: SPECIES_LARCH,
  broadleaf: SPECIES_BROADLEAF,
  beech: SPECIES_BEECH,
  maple: SPECIES_MAPLE,
  birch: SPECIES_BIRCH,
  aspen: SPECIES_ASPEN,
  alder: SPECIES_ALDER,
  willow: SPECIES_WILLOW,
  oldOak: SPECIES_OLD_OAK,
  dwarfPine: SPECIES_DWARF_PINE,
  mtnSpruceNarrow: SPECIES_MTN_SPRUCE_NARROW,
  mtnSpruceFull: SPECIES_MTN_SPRUCE_FULL,
  mtnFir: SPECIES_MTN_FIR,
  mtnPine: SPECIES_MTN_PINE,
  mtnSapling: SPECIES_MTN_SAPLING,
};

function makeRegionalForestFixture(opts: {
  lat: number;
  lon: number;
  sizeM?: number;
  gridSize?: number;
  baseElevM?: number;
  ridgeBoostM?: number;
  treeLineM?: number;
  riverAtX?: number | null;
}) {
  const sizeM = opts.sizeM ?? 320;
  const halfM = sizeM * 0.5;
  const gridSize = opts.gridSize ?? 81;
  const total = gridSize * gridSize;
  const baseElevM = opts.baseElevM ?? 140;
  const ridgeBoostM = opts.ridgeBoostM ?? 0;
  const treeLineM = opts.treeLineM ?? 650;

  const heights = new Float32Array(total);
  const activeWaterSurface = new Float32Array(total).fill(NaN);
  const waterSdf = new Float32Array(total).fill(120);
  const bankWeight = new Uint8Array(total);
  const biomeMask = new Uint8Array(total).fill(BIOME_FOREST);

  for (let gz = 0; gz < gridSize; gz++) {
    const wz = -halfM + (gz / (gridSize - 1)) * sizeM;
    for (let gx = 0; gx < gridSize; gx++) {
      const wx = -halfM + (gx / (gridSize - 1)) * sizeM;
      const idx = gz * gridSize + gx;
      const elevSlope = ridgeBoostM > 0 ? ((wz + halfM) / sizeM) * ridgeBoostM : 0;
      heights[idx] = baseElevM + elevSlope + Math.sin(wx * 0.025) * 1.5;
      if (opts.riverAtX !== null && opts.riverAtX !== undefined) {
        const d = Math.abs(wx - opts.riverAtX);
        waterSdf[idx] = d - 8;
        if (d < 8) {
          activeWaterSurface[idx] = baseElevM - 1.5;
          heights[idx] = baseElevM - 3;
          biomeMask[idx] = BIOME_SOIL;
        }
      }
    }
  }

  const regionalIdentity = computeRegionalEcologyProfile(opts.lat, opts.lon);
  const bankMask = new Uint8Array(total);
  const ecology = computeMapEcology({
    lat: opts.lat,
    lon: opts.lon,
    sizeM,
    gridSize,
    heights,
    activeWaterSurface,
    waterSdfSize: gridSize,
    waterSdf,
    biomeMask,
    bankMask,
    bankWeight,
    treeLineM,
  });

  const N = FOREST_FIELD_SIZE * FOREST_FIELD_SIZE;
  const density = new Uint8Array(N).fill(210);
  const species = new Uint8Array(N).fill(SPECIES_CONIFER);
  const heightScale = new Uint8Array(N).fill(155);
  const shrubDensity = new Uint8Array(N).fill(120);
  const heightFactor = new Uint8Array(N).fill(220);
  const typeWeights = new Uint8Array(N * FOREST_WEIGHT_COUNT);

  for (let i = 0; i < N; i++) {
    const off = i * FOREST_WEIGHT_COUNT;
    // Generic temperate mix input — regional identity should specialize it cleanly
    typeWeights[off + 0] = 115; // boreal/conifer
    typeWeights[off + 1] = 51; // pineHeath
    typeWeights[off + 3] = 89; // broadleaf
  }

  // Mark a small forest edge strip on east side
  for (let z = 0; z < FOREST_FIELD_SIZE; z++) {
    for (let x = FOREST_FIELD_SIZE - 8; x < FOREST_FIELD_SIZE; x++) {
      density[z * FOREST_FIELD_SIZE + x] = 100;
      shrubDensity[z * FOREST_FIELD_SIZE + x] = 200;
      heightFactor[z * FOREST_FIELD_SIZE + x] = 120;
      biomeMask[
        Math.min(gridSize - 1, Math.floor((z / FOREST_FIELD_SIZE) * gridSize)) * gridSize +
          Math.min(gridSize - 1, Math.floor((x / FOREST_FIELD_SIZE) * gridSize))
      ] = BIOME_GRASS;
    }
  }

  const forestField: ForestField = {
    tile: { z: 0, x: 0, y: 0 },
    size: FOREST_FIELD_SIZE,
    density,
    species,
    heightScale,
    shrubDensity,
    heightFactor,
    typeWeights,
    coverage: 0.72,
    regionalIdentity,
  };

  const seed = computeMapTreeSeed(opts.lat, opts.lon);
  const t0 = performance.now();
  const baked = bakeTreesForMap({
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
    treeLineM,
  });
  const bakeMs = performance.now() - t0;

  const speciesCounts = new Map<number, number>();
  let totalTrees = 0;
  let heightSum = 0;
  let minH = Infinity;
  let maxH = -Infinity;
  let youngCount = 0;
  let oldCount = 0;

  for (const cell of baked.cells) {
    for (let i = 0; i < cell.count; i++) {
      const sp = cell.species[i];
      speciesCounts.set(sp, (speciesCounts.get(sp) ?? 0) + 1);
      const t = decodeBakedTree(cell, i, baked.cellSizeM, seed, () => baseElevM);
      totalTrees++;
      heightSum += t.heightM;
      if (t.heightM < minH) minH = t.heightM;
      if (t.heightM > maxH) maxH = t.heightM;
      if (t.ageStage === 'young') youngCount++;
      if (t.ageStage === 'old') oldCount++;
    }
  }

  return {
    regionalIdentity,
    ecology,
    baked,
    bakeMs,
    speciesCounts,
    totalTrees,
    avgHeightM: totalTrees > 0 ? heightSum / totalTrees : 0,
    minH: totalTrees > 0 ? minH : 0,
    maxH: totalTrees > 0 ? maxH : 0,
    youngCount,
    oldCount,
  };
}

describe('Regional Ecological Identity & Tree Ecosystem Refinement', () => {
  it('classifies all 4 priority geographic coordinates and Siberian spruce restriction', () => {
    const forks = computeRegionalEcologyProfile(47.95, -124.385);
    const centralEu = computeRegionalEcologyProfile(47.95, 19.5);
    const alaska = computeRegionalEcologyProfile(64.8, -148.0);
    const siberia = computeRegionalEcologyProfile(62.0, 95.0);
    const tatrasLow = computeRegionalEcologyProfile(49.22, 19.67);

    expect(forks.dominantId).toBe('pacific_northwest');
    expect(forks.weights.pacificNorthwest).toBeGreaterThan(0.85);
    expect(forks.oceanicMoisture01).toBeGreaterThan(0.8);
    expect(forks.heightMult).toBeGreaterThan(1.18);

    expect(centralEu.dominantId).toBe('central_european_mixed');
    expect(centralEu.weights.centralEuropeanMixed).toBeGreaterThan(0.75);
    expect(centralEu.eurasianBoreal01).toBeLessThan(0.01);

    expect(alaska.dominantId).toBe('boreal_taiga');
    expect(alaska.weights.borealTaiga).toBeGreaterThan(0.8);
    expect(alaska.eurasianBoreal01).toBeLessThan(0.01);
    expect(alaska.heightMult).toBeLessThan(0.92);

    expect(siberia.dominantId).toBe('boreal_taiga');
    expect(siberia.eurasianBoreal01).toBeGreaterThan(0.95);

    // Slovakia High Tatras transitions smoothly from mixed foothill to alpine_subalpine with altitude
    const tatrasHigh = evaluateRegionalEcologyAt(tatrasLow, 0.72, 0.8);
    expect(tatrasLow.weights.alpineSubalpine).toBeGreaterThan(0.08);
    expect(tatrasHigh.alpineSubalpine).toBeGreaterThan(0.8);
    expect(pickRegionalIdentityForTree(tatrasHigh, 0.25)).toBe('alpine_subalpine');
  });

  it('transitions smoothly across regional borders with no abrupt step discontinuities', () => {
    // Walk eastward from Forks, WA across the Cascades into dry interior
    let prevPnw = computeRegionalEcologyProfile(47.95, -124.5).weights.pacificNorthwest;
    for (let lon = -124.0; lon <= -116.0; lon += 0.5) {
      const cur = computeRegionalEcologyProfile(47.95, lon).weights.pacificNorthwest;
      expect(Math.abs(cur - prevPnw)).toBeLessThan(0.22);
      prevPnw = cur;
    }
    expect(prevPnw).toBeLessThan(0.05);

    // Walk northward from Central Europe into Boreal Scandinavia
    let prevBoreal = computeRegionalEcologyProfile(48.0, 19.5).weights.borealTaiga;
    for (let lat = 49.0; lat <= 66.0; lat += 1.0) {
      const cur = computeRegionalEcologyProfile(lat, 19.5).weights.borealTaiga;
      expect(Math.abs(cur - prevBoreal)).toBeLessThan(0.25);
      prevBoreal = cur;
    }
    expect(prevBoreal).toBeGreaterThan(0.85);

    // Walk uphill in High Tatras
    const base = computeRegionalEcologyProfile(49.22, 19.67);
    let prevAlp = evaluateRegionalEcologyAt(base, 0.0, 0).alpineSubalpine;
    for (let alt = 0.05; alt <= 1.0; alt += 0.05) {
      const cur = evaluateRegionalEcologyAt(base, alt, alt).alpineSubalpine;
      expect(cur).toBeGreaterThanOrEqual(prevAlp - 1e-6);
      expect(cur - prevAlp).toBeLessThan(0.25);
      prevAlp = cur;
    }
  });

  it('preserves lookupClimateWeights() and warm-belt biomes untouched', () => {
    const t = lookupClimateWeights(47.95, -124.385);
    expect(t.temperate).toBe(1);
    expect(t.mediterranean).toBe(0);
    expect(t.hotDesert).toBe(0);
    expect(t.savanna).toBe(0);
    expect(t.tropicalRainforest).toBe(0);

    const sahara = computeRegionalEcologyProfile(23.5, 11.0);
    expect(sahara.weights.pacificNorthwest).toBe(0);
    expect(sahara.weights.borealTaiga).toBe(0);
    expect(sahara.weights.centralEuropeanMixed).toBe(0);
    expect(sahara.moistureBias).toBe(0);

    const amazon = computeRegionalEcologyProfile(-3.1, -60.0);
    expect(amazon.dominantId).toBe('temperate_default');
    expect(amazon.moistureBias).toBe(0);
  });

  it('produces distinct species silhouettes, colors, trunk radii, and atlas rows for all 6 new species', () => {
    const widths = new Set<number>();
    const colors = new Set<string>();
    const rows = new Set<number>();

    for (const sp of REGIONAL_SPECIES_LIST) {
      expect(isRegionalSpecies(sp)).toBe(true);
      expect(ALL_ACTIVE_TREE_SPECIES).toContain(sp);
      expect(speciesWidthRatio(sp)).toBe(regionalSpeciesBaseWidthRatio(sp));
      const [r, g, b] = regionalSpeciesCanopyColorRgb(sp);
      expect(speciesCanopyColorRgb(sp)).toEqual([r, g, b]);
      expect(speciesTrunkRadius(sp, 22)).toBeCloseTo(regionalSpeciesTrunkRadius(sp, 22), 5);
      const bounds = regionalSpeciesHeightBounds(sp);
      expect(bounds.max).toBeGreaterThan(bounds.min);
      widths.add(Number(regionalSpeciesBaseWidthRatio(sp).toFixed(3)));
      colors.add(`${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)}`);
      rows.add(regionalSpeciesToBillboardRow(sp));
    }

    expect(widths.size).toBe(6);
    expect(colors.size).toBe(6);
    expect(rows).toEqual(new Set([33, 34, 35, 36, 37, 38]));
    expect(BILLBOARD_SNOW_ROW_OFFSET).toBe(39);
    expect(BILLBOARD_ATLAS_ROWS).toBe(78);

    // Conifer vs broadleaf family classification
    expect(isRegionalConifer(SPECIES_WESTERN_HEMLOCK)).toBe(true);
    expect(isRegionalConifer(SPECIES_DOUGLAS_FIR)).toBe(true);
    expect(isRegionalConifer(SPECIES_SITKA_SPRUCE)).toBe(true);
    expect(isRegionalConifer(SPECIES_WESTERN_REDCEDAR)).toBe(true);
    expect(isRegionalConifer(SPECIES_SIBERIAN_SPRUCE)).toBe(true);
    expect(isRegionalBroadleaf(SPECIES_RED_ALDER)).toBe(true);
    expect(isConiferLikeSpecies(SPECIES_SIBERIAN_SPRUCE)).toBe(true);
    expect(isBroadleafLikeSpecies(SPECIES_RED_ALDER)).toBe(true);
    expect(isPnwSpecies(SPECIES_DOUGLAS_FIR)).toBe(true);
    expect(isPnwSpecies(SPECIES_SIBERIAN_SPRUCE)).toBe(false);

    // Tall Douglas-fir silhouette > narrow Siberian spruce spire
    expect(regionalSpeciesBaseWidthRatio(SPECIES_SIBERIAN_SPRUCE)).toBeLessThan(
      regionalSpeciesBaseWidthRatio(SPECIES_DOUGLAS_FIR),
    );
    expect(regionalSpeciesBaseWidthRatio(SPECIES_RED_ALDER)).toBeGreaterThan(
      regionalSpeciesBaseWidthRatio(SPECIES_WESTERN_HEMLOCK),
    );
  });

  it('bakes distinct regional forests for Forks WA, Central Europe, Alaska, and High Tatras', () => {
    const forks = makeRegionalForestFixture({ lat: 47.95, lon: -124.385, baseElevM: 110, riverAtX: -48 });
    const centralEu = makeRegionalForestFixture({ lat: 47.95, lon: 19.5, baseElevM: 210, riverAtX: -48 });
    const alaska = makeRegionalForestFixture({ lat: 64.8, lon: -148.0, baseElevM: 180, riverAtX: null });
    const tatras = makeRegionalForestFixture({
      lat: 49.22,
      lon: 19.67,
      baseElevM: 390,
      ridgeBoostM: 220,
      treeLineM: 600,
      riverAtX: null,
    });

    const countGroup = (counts: Map<number, number>, list: number[]) =>
      list.reduce((acc, sp) => acc + (counts.get(sp) ?? 0), 0);

    // Forks WA MUST be dominated by PNW conifers (Hemlock, Douglas-fir, Sitka spruce, Redcedar) with riparian Red alder
    const forksPnwConifers = countGroup(forks.speciesCounts, [
      SPECIES_WESTERN_HEMLOCK,
      SPECIES_DOUGLAS_FIR,
      SPECIES_SITKA_SPRUCE,
      SPECIES_WESTERN_REDCEDAR,
    ]);
    expect(forks.totalTrees).toBeGreaterThan(500);
    expect(forksPnwConifers / forks.totalTrees).toBeGreaterThan(0.55);
    expect((forks.speciesCounts.get(SPECIES_WESTERN_HEMLOCK) ?? 0)).toBeGreaterThan(0);
    expect((forks.speciesCounts.get(SPECIES_DOUGLAS_FIR) ?? 0)).toBeGreaterThan(0);
    expect((forks.speciesCounts.get(SPECIES_SITKA_SPRUCE) ?? 0)).toBeGreaterThan(0);
    expect((forks.speciesCounts.get(SPECIES_WESTERN_REDCEDAR) ?? 0)).toBeGreaterThan(0);
    expect((forks.speciesCounts.get(SPECIES_RED_ALDER) ?? 0)).toBeGreaterThan(0);

    // Central Europe MUST have temperate mixed trees and ZERO PNW/Siberian species
    const ceMixed = countGroup(centralEu.speciesCounts, [
      SPECIES_BEECH,
      SPECIES_BROADLEAF,
      SPECIES_CONIFER,
      SPECIES_MAPLE,
      SPECIES_MTN_FIR,
      SPECIES_BIRCH,
    ]);
    expect(ceMixed / centralEu.totalTrees).toBeGreaterThan(0.55);
    expect(forksPnwConifers).toBeGreaterThan(
      countGroup(centralEu.speciesCounts, [SPECIES_WESTERN_HEMLOCK, SPECIES_DOUGLAS_FIR, SPECIES_SITKA_SPRUCE, SPECIES_WESTERN_REDCEDAR]),
    );
    expect(centralEu.speciesCounts.get(SPECIES_SIBERIAN_SPRUCE) ?? 0).toBe(0);

    // Alaska boreal MUST contain northern conifers/birch/aspen/larch and ZERO Siberian spruce
    const akBoreal = countGroup(alaska.speciesCounts, [
      SPECIES_CONIFER,
      SPECIES_MTN_SPRUCE_NARROW,
      SPECIES_PINE,
      SPECIES_LARCH,
      SPECIES_BIRCH,
      SPECIES_ASPEN,
    ]);
    expect(akBoreal / alaska.totalTrees).toBeGreaterThan(0.7);
    expect(alaska.speciesCounts.get(SPECIES_SIBERIAN_SPRUCE) ?? 0).toBe(0);

    // Siberian spruce appears strictly in Eurasian boreal
    let siberiaSiberianSpruce = 0;
    for (let i = 0; i < 60; i++) {
      const sp = pickRegionalTreeSpecies({
        identity: 'boreal_taiga',
        groveNoise: 0.5,
        varC: (i % 10) * 0.05,
        varD: 0.12,
        altRatio: 0.1,
        moisture: 0.55,
        waterDistM: 100,
        isRegrowth: false,
        isEdge: false,
        eurasianBoreal01: 1.0,
        speciesCodes: SPECIES_CODES,
      });
      if (sp === SPECIES_SIBERIAN_SPRUCE) siberiaSiberianSpruce++;
    }
    expect(siberiaSiberianSpruce).toBeGreaterThan(10);

    // Slovakia High Tatras MUST include subalpine conifers/dwarf pine/larch/saplings
    const tatrasAlpine = countGroup(tatras.speciesCounts, [
      SPECIES_MTN_SPRUCE_NARROW,
      SPECIES_MTN_SPRUCE_FULL,
      SPECIES_MTN_FIR,
      SPECIES_MTN_PINE,
      SPECIES_DWARF_PINE,
      SPECIES_LARCH,
      SPECIES_MTN_SAPLING,
      SPECIES_MTN_DEAD_CONIFER,
    ]);
    expect(tatrasAlpine / tatras.totalTrees).toBeGreaterThan(0.65);

    // PNW coastal forest is taller on average than Alaska boreal and Central Europe
    expect(forks.avgHeightM).toBeGreaterThan(alaska.avgHeightM + 4);
    expect(forks.avgHeightM).toBeGreaterThan(centralEu.avgHeightM + 2);

    // Height & age variation present in PNW stands
    expect(forks.maxH - forks.minH).toBeGreaterThan(12);
    expect(forks.youngCount).toBeGreaterThan(0);

    // Performance safety: density stays bounded for weak PCs (no runaway tree explosion)
    expect(forks.totalTrees).toBeLessThan(centralEu.totalTrees * 1.25);

    // Regional moisture boost active in Forks WA vs inland Central Europe
    expect(forks.regionalIdentity.moistureBias).toBeGreaterThan(centralEu.regionalIdentity.moistureBias + 0.15);

    // PNW litter map stamps rich moss & conifer needles
    const forksLitter = buildTreeLitterMap(forks.baked, 320, 160, 64);
    const euLitter = buildTreeLitterMap(centralEu.baked, 320, 160, 64);
    expect(forksLitter.hasAny).toBe(true);
    let forksMoss = 0;
    let euMoss = 0;
    for (let i = 0; i < forksLitter.rgba.length; i += 4) {
      forksMoss += forksLitter.rgba[i + 2];
      euMoss += euLitter.rgba[i + 2];
    }
    expect(forksMoss).toBeGreaterThan(euMoss);

    // Log concise comparison metrics for benchmark reporting
    console.info(
      `[regional-benchmark] ForksWA: trees=${forks.totalTrees} avgH=${forks.avgHeightM.toFixed(1)}m range=${forks.minH.toFixed(1)}-${forks.maxH.toFixed(1)}m bake=${forks.bakeMs.toFixed(1)}ms | ` +
        `CentralEU: trees=${centralEu.totalTrees} avgH=${centralEu.avgHeightM.toFixed(1)}m bake=${centralEu.bakeMs.toFixed(1)}ms | ` +
        `Alaska: trees=${alaska.totalTrees} avgH=${alaska.avgHeightM.toFixed(1)}m bake=${alaska.bakeMs.toFixed(1)}ms | ` +
        `Tatras: trees=${tatras.totalTrees} avgH=${tatras.avgHeightM.toFixed(1)}m bake=${tatras.bakeMs.toFixed(1)}ms`,
    );
  });

  it('is strictly deterministic for repeated identical regional bakes', () => {
    const a = makeRegionalForestFixture({ lat: 47.95, lon: -124.385, baseElevM: 110, sizeM: 192, gridSize: 49 });
    const b = makeRegionalForestFixture({ lat: 47.95, lon: -124.385, baseElevM: 110, sizeM: 192, gridSize: 49 });
    expect(a.totalTrees).toBe(b.totalTrees);
    expect(a.baked.cells.length).toBe(b.baked.cells.length);
    for (let c = 0; c < a.baked.cells.length; c++) {
      expect(a.baked.cells[c].species).toEqual(b.baked.cells[c].species);
      expect(a.baked.cells[c].size).toEqual(b.baked.cells[c].size);
      expect(a.baked.cells[c].localX).toEqual(b.baked.cells[c].localX);
      expect(a.baked.cells[c].localZ).toEqual(b.baked.cells[c].localZ);
    }
  });

  it('enforces crisp native 64x96 retro pixel-art texture sizing and crossed-plane rendering', () => {
    const texSrc = fs.readFileSync(path.resolve('src/textures/regionalFoliage.ts'), 'utf8');
    expect(texSrc).toContain('const OUT_W = STANDARD_TEX_W;');
    expect(texSrc).toContain('const OUT_H = STANDARD_TEX_H;');
    expect(texSrc).toContain('const SS = 4;');
    expect(texSrc).toContain('makeNearestTexture(canvas, false, true, { keepSize: true })');
    expect(texSrc).not.toMatch(/MeshStandardMaterial|MeshPhysicalMaterial|roughnessMap|normalMap/);

    const rendererSrc = fs.readFileSync(path.resolve('src/world/bakedTreeRenderer.ts'), 'utf8');
    expect(rendererSrc).toContain('this.t1WesternHemlocks = this.createBucket(this.cardGeo,');
    expect(rendererSrc).toContain('this.t1DouglasFirs = this.createBucket(this.cardGeo,');
    expect(rendererSrc).toContain('this.t1SitkaSpruces = this.createBucket(this.cardGeo,');
    expect(rendererSrc).toContain('this.t1WesternRedcedars = this.createBucket(this.cardGeo,');
    expect(rendererSrc).toContain('this.t1RedAlders = this.createBucket(this.cardGeo,');
    expect(rendererSrc).toContain('this.t1SiberianSpruces = this.createBucket(this.cardGeo,');

    // No regular horizontal modulo zebra-striping left in regional foliage builders
    expect(texSrc).not.toMatch(/\by\s*%\s*[234]\s*===\s*0\b/);
    expect(texSrc).toContain('paintFeatheryTier');
    expect(texSrc).toContain('paintBarkTrunk');
  });

  it('verifies all 7 ecological test coordinates and preserves regional species on impostor blocks', () => {
    const forks = computeRegionalEcologyProfile(47.95, -124.385);
    const hoh = computeRegionalEcologyProfile(47.86, -123.934);
    const rovaniemi = computeRegionalEcologyProfile(66.5039, 25.7294);
    const bukk = computeRegionalEcologyProfile(48.1, 20.45);
    const smoky = computeRegionalEcologyProfile(35.6118, -83.4895);
    const yakushima = computeRegionalEcologyProfile(30.358, 130.528);
    const engadin = computeRegionalEcologyProfile(46.5, 9.9);

    expect(forks.dominantId).toBe('pacific_northwest');
    expect(hoh.dominantId).toBe('pacific_northwest');
    expect(rovaniemi.dominantId).toBe('boreal_taiga');
    expect(rovaniemi.eurasianBoreal01).toBe(0); // Siberian spruce starts east of 42°E
    expect(bukk.dominantId).toBe('central_european_mixed');
    expect(smoky.dominantId).toBe('temperate_default');
    expect(yakushima.dominantId).toBe('temperate_default');
    expect(evaluateRegionalEcologyAt(engadin, 0.55, 0.55).alpineSubalpine).toBeGreaterThan(0.7);

    // High-elevation Great Smoky Mountains fixture transitions smoothly without forcing foreign PNW species
    const smokyHigh = makeRegionalForestFixture({
      lat: 35.6118,
      lon: -83.4895,
      baseElevM: 420,
      ridgeBoostM: 180,
      treeLineM: 650,
    });
    expect(smokyHigh.speciesCounts.get(SPECIES_DOUGLAS_FIR) ?? 0).toBe(0);
    expect(smokyHigh.speciesCounts.get(SPECIES_SIBERIAN_SPRUCE) ?? 0).toBe(0);

    // Regional impostor blocks preserve dominant regional species instead of collapsing to generic SPECIES_CONIFER
    const forksFixture = makeRegionalForestFixture({ lat: 47.95, lon: -124.385, baseElevM: 110, sizeM: 128, gridSize: 33 });
    const seed = computeMapTreeSeed(47.95, -124.385);
    let regionalImpostorBlocks = 0;
    for (const cell of forksFixture.baked.cells) {
      const blocks = buildImpostorBlocksForCell(cell, forksFixture.baked.cellSizeM, seed, () => 110, new Set());
      for (const b of blocks) {
        if (isRegionalSpecies(b.species)) regionalImpostorBlocks++;
      }
    }
    expect(regionalImpostorBlocks).toBeGreaterThan(0);
  });

  it('mutes excessively bright grass across palette, textures, shader, and vegetation AO', () => {
    for (const [r, g, b] of MEADOW_GRASS_PALETTE) {
      expect(r).toBeLessThanOrEqual(72);
      expect(g).toBeLessThanOrEqual(96);
      expect(b).toBeLessThanOrEqual(46);
    }

    const shaderSrc = fs.readFileSync(path.resolve('src/terrain/biomeTerrainShader.ts'), 'utf8');
    expect(shaderSrc).not.toContain('vec3(1.18, 1.22, 0.76)');
    expect(shaderSrc).not.toContain('vec3(0.76, 0.78, 0.22)');
    expect(shaderSrc).not.toContain('vec3(0.76, 1.18, 0.58)');

    const vegSrc = fs.readFileSync(path.resolve('src/world/vegetation.ts'), 'utf8');
    expect(vegSrc).toContain('mix(0.48, 0.84, smoothstep(0.0, 0.85, vVegLocalV))');
    expect(vegSrc).toContain('const b = 0.68 + n * 0.16;');
    expect(vegSrc).toContain('const baseB = 0.68 + tn * 0.16;');
  });

  it('keeps fast-travel streaming queues bounded and uses reusable scratch pools', () => {
    const rendererSrc = fs.readFileSync(path.resolve('src/world/bakedTreeRenderer.ts'), 'utf8');
    expect(rendererSrc).toContain('private readonly cellScratch =');
    expect(rendererSrc).toContain('private packScratch:');
    expect(rendererSrc).toContain('if (built >= 1 && now - t0 >= budgetMs) break;');
    expect(rendererSrc).toContain('const buildBudgetMs = this.playerSpeedMps > 20 ? 2.6 : 4.2;');

    const vegSrc = fs.readFileSync(path.resolve('src/world/vegetation.ts'), 'utf8');
    expect(vegSrc).toContain('this.farGrassQueuedKeys.delete(item.key);');
    expect(vegSrc).toContain('this.buildQueuedKeys.delete(item.key);');
    expect(vegSrc).toContain('private visibleNearScratch:');
    expect(vegSrc).toContain('private visibleFarScratch:');
    expect(vegSrc).toContain('const isFast = this.playerSpeedMps > 20;');
  });
});
