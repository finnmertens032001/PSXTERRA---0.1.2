import { beforeAll, describe, expect, it } from 'vitest';
import {
  BILLBOARD_ATLAS_ROWS,
  BILLBOARD_SNOW_ROW_OFFSET,
  IMPOSTOR_ATLAS_ROWS,
  IMPOSTOR_SNOW_ROW_OFFSET,
} from '../textures/foliage';
import { buildForestFieldFromBiomeMaskPure } from '../terrain/bakedForestBuilder';
import {
  bakeTreesForMap,
  buildImpostorBlocksForCell,
  computeMapTreeSeed,
  decodeBakedTree,
  isMtnConiferSpecies,
  sampleMtnConiferPatchTint,
  speciesCrownBaseFrac,
  speciesTrunkRadius,
} from '../terrain/bakedTrees';
import { buildFlowAnalysisFromGrid } from '../terrain/flowHydrology';
import { sampleHeightfieldWorld } from '../terrain/heightfield';
import {
  BIOME_FOREST,
  DEFAULT_MAP_SLIDERS,
  MAP_DATA_VERSION,
  type GeneratedMapData,
  type SavedMapMeta,
} from '../terrain/mapTypes';
import { buildOuterLandscape, generateOuterTreeCell } from '../terrain/outerLandscapeBuilder';
import {
  computeMapEcology,
  estimateTreeLineM,
  FOREST_TYPE_MOUNTAIN_CONIFER,
  FOREST_WEIGHT_COUNT,
} from '../world/biomeEcology';
import {
  generateCellInstances,
  sampleForestFieldUV,
  SPECIES_AUTUMN_BROADLEAF,
  SPECIES_BIRCH,
  SPECIES_BROADLEAF,
  SPECIES_MTN_DEAD_CONIFER,
  SPECIES_MTN_FIR,
  SPECIES_MTN_PINE,
  SPECIES_MTN_SAPLING,
  SPECIES_MTN_SPRUCE_FULL,
  SPECIES_MTN_SPRUCE_NARROW,
  SPECIES_WILLOW,
} from '../world/forestField';
import { computeGladeNormDist, findMountainConiferGladeSites } from '../world/sunnyGlade';
import { deserializeMapPayload, serializeMapPayload } from '../storage/mapStore';

const MTN_SPECIES = [
  SPECIES_MTN_SPRUCE_NARROW,
  SPECIES_MTN_SPRUCE_FULL,
  SPECIES_MTN_FIR,
  SPECIES_MTN_PINE,
  SPECIES_MTN_SAPLING,
  SPECIES_MTN_DEAD_CONIFER,
] as const;

function buildSyntheticMountainMap() {
  const lat = 47.69411;
  const lon = 14.09286;
  const sizeM = 4000;
  const halfM = sizeM * 0.5;
  const gridSize = 129;
  const spacingM = sizeM / (gridSize - 1);
  const treeLineM = estimateTreeLineM(lat);

  const heights = new Float32Array(gridSize * gridSize);
  const activeWaterSurface = new Float32Array(gridSize * gridSize).fill(NaN);
  const biomeMask = new Uint8Array(gridSize * gridSize).fill(BIOME_FOREST);
  const bankMask = new Uint8Array(gridSize * gridSize);
  const bankWeight = new Uint8Array(gridSize * gridSize);

  let minElev = Infinity;
  let maxElev = -Infinity;
  for (let gz = 0; gz < gridSize; gz++) {
    const wz = -halfM + gz * spacingM;
    for (let gx = 0; gx < gridSize; gx++) {
      const wx = -halfM + gx * spacingM;
      // South-west lowland valley (~160m) sloping up cleanly to forested mountain massif (~900..1700m)
      // with gentle terrace benches so irregular Mountain Conifer glades sit on gentle slopes.
      const t = Math.max(0, Math.min(1, (wx + halfM) / sizeM));
      const base = 150 + t * t * 1550;
      const ridge =
        Math.sin(wz * 0.0028) * 140 * t +
        Math.cos(wx * 0.0022 - wz * 0.0019) * 85 * t;
      // Subtle gentle bench around x=750,z=-350 and x=1100,z=650
      const d1 = Math.hypot(wx - 750, wz + 350);
      const d2 = Math.hypot(wx - 1100, wz - 650);
      const b1 = Math.exp(-(d1 * d1) / (260 * 260));
      const b2 = Math.exp(-(d2 * d2) / (260 * 260));
      let h = base + ridge;
      h = h * (1 - b1 * 0.72) + 1080 * (b1 * 0.72);
      h = h * (1 - b2 * 0.72) + 1290 * (b2 * 0.72);
      heights[gz * gridSize + gx] = h;
      if (h < minElev) minElev = h;
      if (h > maxElev) maxElev = h;
    }
  }

  const getHeight = (x: number, z: number) => sampleHeightfieldWorld(heights, gridSize, sizeM, x, z);
  const getSlopeDeg = (x: number, z: number) => {
    const e = 8;
    const hW = getHeight(x - e, z);
    const hE = getHeight(x + e, z);
    const hN = getHeight(x, z - e);
    const hS = getHeight(x, z + e);
    return (Math.atan(Math.hypot((hE - hW) / (2 * e), (hS - hN) / (2 * e))) * 180) / Math.PI;
  };

  const mountainConiferGlades = findMountainConiferGladeSites({
    halfM,
    seedLat: lat,
    seedLon: lon,
    treeLineM,
    getHeight,
    getWaterDistM: () => 500,
    getSlopeDeg,
    isMountainForest: () => true,
  });

  const ecology = computeMapEcology({
    heights,
    gridSize,
    sizeM,
    biomeMask,
    bankMask,
    bankWeight,
    activeWaterSurface,
    lat,
    lon,
    treeLineM,
    outSize: 128,
    mountainConiferGlades,
  });

  const forestField = buildForestFieldFromBiomeMaskPure({
    lat,
    lon,
    sizeM,
    halfM,
    gridSize,
    spacingM,
    heights,
    activeWaterSurface,
    waterSdfSize: 0,
    biomeMask,
    bankMask,
    bankWeight,
    treeLineM,
    ecology,
    mountainConiferGlades,
  });

  const seed = computeMapTreeSeed(lat, lon);
  const bakedTrees = bakeTreesForMap({
    seed,
    sizeM,
    halfM,
    gridSize,
    heights,
    activeWaterSurface,
    waterSdfSize: 0,
    bankWeight,
    forestField,
    treeLineM,
    mountainConiferGlades,
  });

  return {
    lat,
    lon,
    sizeM,
    halfM,
    gridSize,
    spacingM,
    minElev,
    maxElev,
    treeLineM,
    heights,
    activeWaterSurface,
    biomeMask,
    bankMask,
    bankWeight,
    ecology,
    forestField,
    bakedTrees,
    mountainConiferGlades,
    seed,
    getHeight,
    getSlopeDeg,
  };
}

describe('Mountain Conifer Forest biome', () => {
  let sharedMap: ReturnType<typeof buildSyntheticMountainMap>;
  beforeAll(() => {
    sharedMap = buildSyntheticMountainMap();
  }, 30000);

  it('bumps MAP_DATA_VERSION to 13 and keeps snow atlas offsets symmetric', () => {
    expect(MAP_DATA_VERSION).toBe(13);
    expect(BILLBOARD_ATLAS_ROWS).toBe(BILLBOARD_SNOW_ROW_OFFSET * 2);
    expect(BILLBOARD_ATLAS_ROWS).toBe(40);
    expect(IMPOSTOR_ATLAS_ROWS).toBe(IMPOSTOR_SNOW_ROW_OFFSET * 2);
    expect(IMPOSTOR_ATLAS_ROWS).toBe(8);
  });

  it('uses pure X-plane sprites (no trunk cylinder) while keeping collision/torch radius', () => {
    for (const sp of MTN_SPECIES) {
      expect(isMtnConiferSpecies(sp)).toBe(true);
      expect(speciesCrownBaseFrac(sp)).toBe(0.0);
      expect(speciesTrunkRadius(sp, 18)).toBeGreaterThan(0.1);
    }
  });

  it('builds continuous pure Mountain Conifer stands, clustered <2% dead trees, rare gentle glades, and soft foot blend', () => {
    const map = sharedMap;
    const { ecology, bakedTrees, mountainConiferGlades, seed, halfM, sizeM, heights, gridSize, treeLineM } = map;

    // 1. Decode all trees and inspect Mountain Conifer stand vs lowland stand
    const mtnCounts = new Map<number, number>();
    let mtnTotal = 0;
    let mtnBroadleafLeak = 0;
    let mtnMinH = Infinity;
    let mtnMaxH = -Infinity;
    const deadPositions: Array<{ x: number; z: number }> = [];

    let lowlandTotal = 0;
    let lowlandDeciduous = 0;
    let mtnImpostorCount = 0;
    let totalImpostorBlocks = 0;

    // Inside-forest check: track tree count & species in upper mountain zone
    for (const cell of bakedTrees.cells) {
      const blocks = buildImpostorBlocksForCell(cell, bakedTrees.cellSizeM, seed, map.getHeight);
      for (const blk of blocks) {
        totalImpostorBlocks++;
        if (blk.species === SPECIES_MTN_SPRUCE_NARROW) mtnImpostorCount++;
      }
      for (let i = 0; i < cell.count; i++) {
        const t = decodeBakedTree(cell, i, bakedTrees.cellSizeM, seed, map.getHeight);
        const h = sampleHeightfieldWorld(heights, gridSize, sizeM, t.wx, t.wz);
        const altR = h / treeLineM;

        if (altR >= 0.56 && altR <= 0.90) {
          mtnTotal++;
          mtnCounts.set(t.species, (mtnCounts.get(t.species) ?? 0) + 1);
          if (t.heightM < mtnMinH) mtnMinH = t.heightM;
          if (t.heightM > mtnMaxH) mtnMaxH = t.heightM;
          if (
            t.species === SPECIES_BROADLEAF ||
            t.species === SPECIES_BIRCH ||
            t.species === SPECIES_WILLOW ||
            t.species === SPECIES_AUTUMN_BROADLEAF
          ) {
            mtnBroadleafLeak++;
          }
          if (t.species === SPECIES_MTN_DEAD_CONIFER) {
            deadPositions.push({ x: t.wx, z: t.wz });
          }
        } else if (altR < 0.22) {
          lowlandTotal++;
          if (
            t.species === SPECIES_BROADLEAF ||
            t.species === SPECIES_BIRCH ||
            t.species === SPECIES_AUTUMN_BROADLEAF
          ) {
            lowlandDeciduous++;
          }
        }
      }
    }

    const deadPct = mtnTotal > 0 ? (deadPositions.length / mtnTotal) * 100 : 0;

    // Spatial clustering check for dead conifers vs Poisson random nearest-neighbor expectation
    let avgNnDist = 0;
    let randomExpectedNn = 0;
    if (deadPositions.length >= 4) {
      for (let i = 0; i < deadPositions.length; i++) {
        let best = Infinity;
        for (let j = 0; j < deadPositions.length; j++) {
          if (i === j) continue;
          const d = Math.hypot(deadPositions[i].x - deadPositions[j].x, deadPositions[i].z - deadPositions[j].z);
          if (d < best) best = d;
        }
        avgNnDist += best;
      }
      avgNnDist /= deadPositions.length;
      const approxArea = sizeM * sizeM * 0.45;
      randomExpectedNn = 0.5 * Math.sqrt(approxArea / deadPositions.length);
    }

    // 2. Glade validation: 1..3 per 4 km², diameter 60..200 m, gentle slope, clear core, soft edge, flora mix
    expect(mountainConiferGlades.length).toBeGreaterThanOrEqual(1);
    expect(mountainConiferGlades.length).toBeLessThanOrEqual(3);

    const gladeStats: Array<{
      id: number;
      diameterM: number;
      centerSlopeDeg: number;
      tallInsideCore: number;
      edgeSmallTrees: number;
      edgeTallTrees: number;
      floraCounts: Record<string, number>;
    }> = [];

    for (const g of mountainConiferGlades) {
      const diameterM = g.radiusM * 2;
      const centerSlopeDeg = map.getSlopeDeg(g.cx, g.cz);
      expect(diameterM).toBeGreaterThanOrEqual(60);
      expect(diameterM).toBeLessThanOrEqual(200);
      expect(centerSlopeDeg).toBeLessThanOrEqual(13.01);

      let tallInsideCore = 0;
      let edgeSmallTrees = 0;
      let edgeTallTrees = 0;

      for (const cell of bakedTrees.cells) {
        if (
          Math.abs(cell.cx * bakedTrees.cellSizeM + bakedTrees.cellSizeM * 0.5 - g.cx) > 420 ||
          Math.abs(cell.cz * bakedTrees.cellSizeM + bakedTrees.cellSizeM * 0.5 - g.cz) > 420
        ) {
          continue;
        }
        for (let i = 0; i < cell.count; i++) {
          const t = decodeBakedTree(cell, i, bakedTrees.cellSizeM, seed, map.getHeight);
          const nd = computeGladeNormDist(t.wx, t.wz, g);
          if (nd < 0.85) {
            if (t.heightM >= 10) tallInsideCore++;
          } else if (nd >= 0.92 && nd < 1.38) {
            if (t.heightM < 22) edgeSmallTrees++;
            else edgeTallTrees++;
          }
        }
      }

      expect(tallInsideCore).toBe(0);

      // Ground flora inside the glade cell
      const cellSize = 64;
      const cellX = Math.floor(g.cx / cellSize);
      const cellZ = Math.floor(g.cz / cellSize);
      const instances = generateCellInstances({
        cellX,
        cellZ,
        cellSizeM: cellSize,
        band: 'near',
        densityScale: 1.0,
        maxInstances: 4000,
        seed,
        sampleAt: (wx, wz) => {
          const u = (wx + halfM) / sizeM;
          const v = (wz + halfM) / sizeM;
          if (u < 0 || u > 1 || v < 0 || v > 1) return null;
          const s = sampleForestFieldUV(map.forestField, u, v);
          const h = map.getHeight(wx, wz);
          return {
            ...s,
            slopeDeg: map.getSlopeDeg(wx, wz),
            altRatio: h / treeLineM,
            season: 'summer',
            absLat: map.lat,
            snowCoverage: 0,
            snowDeep: 0,
          };
        },
      });
      const floraCounts: Record<string, number> = {};
      for (const inst of instances) {
        if (inst.groundKind) {
          floraCounts[inst.groundKind] = (floraCounts[inst.groundKind] ?? 0) + 1;
        }
      }
      expect((floraCounts['grass'] ?? 0) + (floraCounts['tallGrass'] ?? 0)).toBeGreaterThan(20);

      gladeStats.push({
        id: g.id,
        diameterM: Math.round(diameterM),
        centerSlopeDeg: Number(centerSlopeDeg.toFixed(1)),
        tallInsideCore,
        edgeSmallTrees,
        edgeTallTrees,
        floraCounts,
      });
    }

    // 3. Soft mountain-foot blend check in ecology weights
    const n = ecology.size;
    let mtnFootBlendCells = 0;
    let mtnCoreCells = 0;
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        const i = z * n + x;
        const wx = -halfM + (x / (n - 1)) * sizeM;
        const wz = -halfM + (z / (n - 1)) * sizeM;
        const h = map.getHeight(wx, wz);
        const wMtn = ecology.typeWeights[i * FOREST_WEIGHT_COUNT + 6] / 255;
        if (wMtn > 0.15 && wMtn < 0.85) mtnFootBlendCells++;
        if (h / treeLineM >= 0.55 && h / treeLineM <= 0.88 && ecology.forestTypes[i] === FOREST_TYPE_MOUNTAIN_CONIFER) {
          mtnCoreCells++;
        }
      }
    }

    // 4. Patch color tint varies smoothly across stands
    const tA = sampleMtnConiferPatchTint(400, -200, seed);
    const tB = sampleMtnConiferPatchTint(950, 420, seed);
    const tC = sampleMtnConiferPatchTint(1400, -600, seed);
    const tintSpread =
      Math.abs(tA.rMul - tB.rMul) +
      Math.abs(tB.rMul - tC.rMul) +
      Math.abs(tA.gMul - tB.gMul) +
      Math.abs(tB.gMul - tC.gMul) +
      Math.abs(tA.hueShift - tB.hueShift);

    // Print summary stats for the mountain-map verification report
    console.log('[MountainConiferForest Test Stats]', {
      totalBakedTrees: bakedTrees.totalTrees,
      insideMountainForest: {
        mtnTotal,
        broadleafLeak: mtnBroadleafLeak,
        narrow: mtnCounts.get(SPECIES_MTN_SPRUCE_NARROW) ?? 0,
        full: mtnCounts.get(SPECIES_MTN_SPRUCE_FULL) ?? 0,
        fir: mtnCounts.get(SPECIES_MTN_FIR) ?? 0,
        pine: mtnCounts.get(SPECIES_MTN_PINE) ?? 0,
        sapling: mtnCounts.get(SPECIES_MTN_SAPLING) ?? 0,
        deadConifer: deadPositions.length,
        deadPct: Number(deadPct.toFixed(2)),
        deadAvgNnDistM: Number(avgNnDist.toFixed(1)),
        randomExpectedNnDistM: Number(randomExpectedNn.toFixed(1)),
        heightRangeM: [Number(mtnMinH.toFixed(1)), Number(mtnMaxH.toFixed(1))],
      },
      lowlandForest: {
        lowlandTotal,
        lowlandDeciduous,
      },
      glades: gladeStats,
      highAbove: {
        mtnCoreCells,
        mtnFootBlendCells,
        mtnImpostorBlocks: mtnImpostorCount,
        totalImpostorBlocks,
        patchTintSpread: Number(tintSpread.toFixed(3)),
      },
    });

    expect(mtnTotal).toBeGreaterThan(2000);
    expect(mtnBroadleafLeak).toBe(0);
    expect(mtnCounts.get(SPECIES_MTN_SPRUCE_NARROW) ?? 0).toBeGreaterThan(0);
    expect(mtnCounts.get(SPECIES_MTN_SPRUCE_FULL) ?? 0).toBeGreaterThan(0);
    expect(mtnCounts.get(SPECIES_MTN_FIR) ?? 0).toBeGreaterThan(0);
    expect(mtnCounts.get(SPECIES_MTN_PINE) ?? 0).toBeGreaterThan(0);
    expect(mtnCounts.get(SPECIES_MTN_SAPLING) ?? 0).toBeGreaterThan(0);
    expect(deadPct).toBeLessThan(2.0);
    if (deadPositions.length >= 4) {
      expect(avgNnDist).toBeLessThan(randomExpectedNn * 0.95);
    }
    expect(mtnMinH).toBeLessThanOrEqual(8.5);
    expect(mtnMaxH).toBeGreaterThanOrEqual(24);
    expect(lowlandDeciduous).toBeGreaterThan(0);
    expect(mtnFootBlendCells).toBeGreaterThan(15);
    expect(mtnCoreCells).toBeGreaterThan(100);
    expect(mtnImpostorCount).toBeGreaterThan(0);
    expect(tintSpread).toBeGreaterThan(0.05);
  });

  it('emits Mountain Conifers in the outside landscape and keeps snow-off summits muted', () => {
    const map = sharedMap;
    const coarseN = 48;
    const coarseDem = new Float32Array(coarseN * coarseN);
    for (let z = 0; z < coarseN; z++) {
      const tz = z / (coarseN - 1);
      for (let x = 0; x < coarseN; x++) {
        const tx = x / (coarseN - 1);
        coarseDem[z * coarseN + x] = 400 + tx * 1150 + Math.sin(tz * 6.28) * 180;
      }
    }
    const flowAnalysis = buildFlowAnalysisFromGrid(coarseDem, coarseN, 35000);
    const outer = buildOuterLandscape({
      flowAnalysis,
      sizeM: map.sizeM,
      halfM: map.halfM,
      gridSize: map.gridSize,
      heights: map.heights,
      activeWaterSurface: map.activeWaterSurface,
      biomeMask: map.biomeMask,
      colorTintSize: 16,
      colorTintRgb: new Uint8Array(16 * 16 * 3).fill(128),
      ecology: map.ecology,
      rivers: [],
      seaLevelY: null,
      minElev: map.minElev,
      maxElev: map.maxElev,
      sliders: DEFAULT_MAP_SLIDERS,
      lat: map.lat,
      lon: map.lon,
      treeLineM: map.treeLineM,
    });

    // Verify outer mountain terrain stays muted (no neon/blown-out snow-off pixels)
    let maxCh = 0;
    for (let i = 0; i < outer.biomeRgba.length; i += 4) {
      maxCh = Math.max(maxCh, outer.biomeRgba[i], outer.biomeRgba[i + 1], outer.biomeRgba[i + 2]);
    }
    expect(maxCh).toBeLessThan(165);

    // Sample outer tree cells on the eastern mountain side just outside the playable border (halfM=2000, cell=64m -> cx=32..35)
    let outerMtnTrees = 0;
    for (let cx = 32; cx <= 35; cx++) {
      for (let cz = -8; cz <= 8; cz++) {
        const cell = generateOuterTreeCell(outer, cx, cz, map.seed);
        for (let i = 0; i < cell.length; i++) {
          if (isMtnConiferSpecies(cell[i].species)) outerMtnTrees++;
        }
      }
    }
    expect(outerMtnTrees).toBeGreaterThan(0);
  });

  it('round-trips mountainConiferGlades through map serialization', () => {
    const map = sharedMap;
    const mapData: GeneratedMapData = {
      version: MAP_DATA_VERSION,
      params: {
        lat: map.lat,
        lon: map.lon,
        mapSizeKm: 4,
        ...DEFAULT_MAP_SLIDERS,
      },
      sizeM: map.sizeM,
      halfM: map.halfM,
      gridSize: map.gridSize,
      spacingM: map.spacingM,
      minElev: map.minElev,
      maxElev: map.maxElev,
      originalHeights: map.heights,
      heights: map.heights,
      waterDepth: new Float32Array(map.gridSize * map.gridSize),
      activeWaterSurface: map.activeWaterSurface,
      waterSdfSize: 0,
      waterSdf: new Float32Array(0),
      waterSdfLevel: new Float32Array(0),
      biomeMask: map.biomeMask,
      bankMask: map.bankMask,
      bankWeight: map.bankWeight,
      colorTintSize: 4,
      colorTintRgb: new Uint8Array(4 * 4 * 3).fill(128),
      rivers: [],
      lakes: [],
      waterEdits: [],
      riverOverrides: {},
      bakedTrees: map.bakedTrees,
      removedTreeIds: [],
      mountainConiferGlades: map.mountainConiferGlades,
      preview: {
        gridSize: 16,
        sizeM: map.sizeM,
        minElev: map.minElev,
        maxElev: map.maxElev,
        heights: new Float32Array(16 * 16),
        waterSurface: new Float32Array(16 * 16).fill(NaN),
        waterSdf: new Float32Array(16 * 16).fill(1e6),
        waterSdfLevel: new Float32Array(16 * 16).fill(NaN),
        biomeMask: new Uint8Array(16 * 16),
        bankMask: new Uint8Array(16 * 16),
        bankWeight: new Float32Array(16 * 16),
        colorTintRgb: new Uint8Array(4 * 4 * 3).fill(128),
        rivers: [],
        lakes: [],
        editMetas: [],
        seaLevelY: null,
      },
    };
    const meta: SavedMapMeta = {
      id: 'mtn-test-1',
      name: 'Mountain Conifer Test',
      createdAt: Date.now(),
      version: MAP_DATA_VERSION,
      params: mapData.params,
      sizeM: map.sizeM,
      gridSize: map.gridSize,
      spacingM: map.spacingM,
      minElev: map.minElev,
      maxElev: map.maxElev,
    };

    const json = JSON.stringify(serializeMapPayload(meta, mapData));
    const parsed = deserializeMapPayload(json);
    expect(parsed.importedVersion).toBe(13);
    expect(parsed.data.mountainConiferGlades).toEqual(map.mountainConiferGlades);
  });
});
