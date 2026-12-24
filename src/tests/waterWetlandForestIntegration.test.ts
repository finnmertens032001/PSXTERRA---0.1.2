import { describe, expect, it } from 'vitest';
import { buildForestFieldFromBiomeMaskPure } from '../terrain/bakedForestBuilder';
import {
  BANK_MUD,
  BANK_NONE,
  BANK_REEDS,
  BIOME_FOREST,
  BIOME_WATER,
  DEFAULT_MAP_SLIDERS,
  type ComputedLakeMesh,
  type MapRiverPath,
  type RiverPathPoint,
} from '../terrain/mapTypes';
import { extractNaturalLakes } from '../terrain/naturalLakes';
import { smoothRiverPath, smoothRiverWidths } from '../terrain/riverGeometry';
import { computePondLake } from '../terrain/waterEdits';
import { buildUnifiedWaterField, sampleMaskBilinear } from '../terrain/waterSdf';
import { buildSparseWaterTiles, WATER_TILE_CELLS, WATER_TILE_CELL_SIZE_M } from '../terrain/waterTiles';
import { computeMapEcology } from '../world/biomeEcology';
import { SPECIES_ALDER, SPECIES_ASPEN, SPECIES_BIRCH, SPECIES_WILLOW } from '../world/forestField';

function makeFlatHeights(gridSize: number, elev = 100): Float32Array {
  const arr = new Float32Array(gridSize * gridSize);
  arr.fill(elev);
  return arr;
}

describe('Water, wetland, shoreline & forest procedural integration fixes', () => {
  it('keeps sparse water tile boundary SDF and level consistent when ponds and rivers straddle tile seams', () => {
    const sizeM = 1024;
    const halfM = sizeM * 0.5;
    const gridSize = 65;
    const heights = makeFlatHeights(gridSize, 100);

    // Tile seam lies at x = 0 (since tileSizeM = 64 * 4 = 256, tiles cover [-512,-256],[-256,0],[0,256],[256,512]).
    // Place a pond centered right next to the seam (within TILE_EDT_PAD = 40 m of x = 0) and a river crossing it.
    const pondOutline = Array.from({ length: 24 }, (_, i) => {
      const a = (i / 24) * Math.PI * 2;
      return { x: -18 + Math.cos(a) * 14, z: 20 + Math.sin(a) * 12 };
    });
    const pond: ComputedLakeMesh = {
      editId: 'seam-pond',
      type: 'pond',
      levelM: 99.2,
      outline: pondOutline,
    };
    const riverPts: RiverPathPoint[] = [
      { x: -160, z: -20, y: 99.6, widthM: 18, depthM: 1.5, speed: 0.7, slope: 0.002 },
      { x: 0, z: 4, y: 99.3, widthM: 22, depthM: 1.7, speed: 0.65, slope: 0.002 },
      { x: 160, z: 28, y: 99.0, widthM: 24, depthM: 1.8, speed: 0.6, slope: 0.002 },
    ];
    const river: MapRiverPath = {
      id: 1,
      riverClass: 'river',
      points: riverPts,
    };

    const { meta, tiles } = buildSparseWaterTiles(
      [river],
      [pond],
      heights,
      gridSize,
      sizeM,
      null,
      8,
      WATER_TILE_CELL_SIZE_M,
      WATER_TILE_CELLS,
    );
    expect(tiles.length).toBeGreaterThanOrEqual(2);

    const tileMap = new Map<string, (typeof tiles)[number]>();
    for (const t of tiles) tileMap.set(`${t.tx},${t.tz}`, t);

    let comparedEdges = 0;
    for (const t of tiles) {
      const right = tileMap.get(`${t.tx + 1},${t.tz}`);
      if (right) {
        const g = t.gridSize;
        for (let iz = 0; iz < g; iz++) {
          const iA = iz * g + (g - 1);
          const iB = iz * g;
          expect(Math.abs(t.sdf[iA] - right.sdf[iB])).toBeLessThan(1e-3);
          const lvA = t.level[iA];
          const lvB = right.level[iB];
          if (!Number.isNaN(lvA) && !Number.isNaN(lvB)) {
            expect(Math.abs(lvA - lvB)).toBeLessThan(1e-3);
          }
          comparedEdges++;
        }
      }
      const down = tileMap.get(`${t.tx},${t.tz + 1}`);
      if (down) {
        const g = t.gridSize;
        for (let ix = 0; ix < g; ix++) {
          const iA = (g - 1) * g + ix;
          const iB = ix;
          expect(Math.abs(t.sdf[iA] - down.sdf[iB])).toBeLessThan(1e-3);
          const lvA = t.level[iA];
          const lvB = down.level[iB];
          if (!Number.isNaN(lvA) && !Number.isNaN(lvB)) {
            expect(Math.abs(lvA - lvB)).toBeLessThan(1e-3);
          }
          comparedEdges++;
        }
      }
    }
    expect(comparedEdges).toBeGreaterThan(0);
    expect(meta.halfM).toBe(halfM);
  });

  it('produces smooth bilinear sub-cell fillLake SDF transitions and kink-free confluence levels', () => {
    const mb = { minX: -60, minZ: -60, sizeM: 120, gridSize: 7 };
    const mask = new Uint8Array(7 * 7);
    for (let z = 2; z <= 4; z++) {
      for (let x = 2; x <= 4; x++) mask[z * 7 + x] = 1;
    }

    // Halfway between cell 1 (0) and cell 2 (1) should be ~0.5, not a hard binary jump
    const mid = sampleMaskBilinear(mask, mb, -30, 0);
    expect(mid).toBeGreaterThan(0.25);
    expect(mid).toBeLessThan(0.75);

    const lake: ComputedLakeMesh = {
      editId: 'bilin-lake',
      type: 'fillLake',
      levelM: 98.0,
      outline: [],
      maskBounds: mb,
      mask,
    };
    const river: MapRiverPath = {
      id: 2,
      riverClass: 'stream',
      points: [
        { x: -120, z: 0, y: 98.6, widthM: 12, depthM: 1.0, speed: 0.7, slope: 0.005 },
        { x: -20, z: 0, y: 98.1, widthM: 14, depthM: 1.1, speed: 0.5, slope: 0.004 },
      ],
    };
    const field = buildUnifiedWaterField([river], [lake], makeFlatHeights(65, 100), 65, 320, 81, null, 8);
    let validShoreLevels = 0;
    for (let i = 0; i < field.sdf.length; i++) {
      if (field.sdf[i] <= 2.6 && field.sdf[i] >= -2.6) {
        expect(Number.isFinite(field.level[i])).toBe(true);
        validShoreLevels++;
      }
    }
    expect(validShoreLevels).toBeGreaterThan(10);
  });

  it('smooths river width transitions and removes abrupt step jumps', () => {
    const raw: RiverPathPoint[] = Array.from({ length: 12 }, (_, i) => ({
      x: i * 30 - 150,
      z: Math.sin(i * 0.6) * 18,
      y: 120 - i * 0.8,
      widthM: i < 6 ? 10 : 42, // sharp artificial step jump!
      depthM: i < 6 ? 1.0 : 2.8,
      speed: 0.8,
      slope: 0.01,
    }));

    const copy = raw.map((p) => ({ ...p }));
    smoothRiverWidths(copy, 4);
    let maxStepRaw = 0;
    let maxStepSmoothed = 0;
    for (let i = 1; i < copy.length; i++) {
      maxStepRaw = Math.max(maxStepRaw, Math.abs(raw[i].widthM - raw[i - 1].widthM));
      maxStepSmoothed = Math.max(maxStepSmoothed, Math.abs(copy[i].widthM - copy[i - 1].widthM));
    }
    expect(maxStepRaw).toBe(32);
    expect(maxStepSmoothed).toBeLessThan(maxStepRaw * 0.45);

    const smoothedPath = smoothRiverPath(raw);
    let maxPathJump = 0;
    for (let i = 1; i < smoothedPath.length; i++) {
      maxPathJump = Math.max(maxPathJump, Math.abs(smoothedPath[i].widthM - smoothedPath[i - 1].widthM));
    }
    expect(maxPathJump).toBeLessThan(12);
  });

  it('adds subtle organic variation to circular user ponds while preserving polygon edits verbatim', () => {
    const heights = makeFlatHeights(65, 100);
    const circular = computePondLake(
      { id: 'pond-organic-1', type: 'pond', mode: 'circle', center: { x: 0, z: 0 }, radiusM: 40, depthM: 3.0, outline: [] },
      heights,
      65,
      512,
      90,
      110,
      DEFAULT_MAP_SLIDERS,
    );
    expect(circular.lake).not.toBeNull();
    const radii = circular.lake!.outline.map((p) => Math.hypot(p.x, p.z));
    const minR = Math.min(...radii);
    const maxR = Math.max(...radii);
    expect(maxR - minR).toBeGreaterThan(2.5); // organic, not a rigid circle
    expect(minR).toBeGreaterThan(30);
    expect(maxR).toBeLessThan(50);

    // Determinism check
    const circularAgain = computePondLake(
      { id: 'pond-organic-1', type: 'pond', mode: 'circle', center: { x: 0, z: 0 }, radiusM: 40, depthM: 3.0, outline: [] },
      heights,
      65,
      512,
      90,
      110,
      DEFAULT_MAP_SLIDERS,
    );
    expect(circularAgain.lake!.outline).toEqual(circular.lake!.outline);

    // Polygon mode stays verbatim
    const polyPts = [
      { x: -30, z: -20 },
      { x: 35, z: -15 },
      { x: 25, z: 30 },
      { x: -20, z: 25 },
    ];
    const poly = computePondLake(
      { id: 'pond-poly-1', type: 'pond', mode: 'polygon', center: { x: 0, z: 0 }, radiusM: 30, depthM: 3.0, outline: polyPts },
      heights,
      65,
      512,
      90,
      110,
      DEFAULT_MAP_SLIDERS,
    );
    expect(poly.lake!.outline).toEqual(polyPts);
  });

  it('extracts organic depression-contained natural lakes deterministically', () => {
    const n = 97;
    const sizeM = 960;
    const halfM = sizeM * 0.5;
    const heights = new Float32Array(n * n);
    for (let z = 0; z < n; z++) {
      const wz = -halfM + (z / (n - 1)) * sizeM;
      for (let x = 0; x < n; x++) {
        const wx = -halfM + (x / (n - 1)) * sizeM;
        const r = Math.hypot(wx * 0.92 + Math.sin(wz * 0.03) * 18, wz * 1.08);
        const rim = 104 + Math.sin(wx * 0.008) * 1.5 + Math.cos(wz * 0.009) * 1.5;
        const bowl = r < 140 ? -4.5 * Math.pow(1 - r / 140, 1.6) : 0;
        heights[z * n + x] = rim + bowl;
      }
    }
    const lakesA = extractNaturalLakes({
      analysis: null,
      baseHeights: heights,
      gridSize: n,
      sizeM,
      spacingM: sizeM / (n - 1),
      minElev: 95,
      maxElev: 110,
      sliders: { ...DEFAULT_MAP_SLIDERS, autoRivers: true, riverDensity: 1.0 },
      rivers: [],
      existingLakes: [],
    });
    const lakesB = extractNaturalLakes({
      analysis: null,
      baseHeights: heights,
      gridSize: n,
      sizeM,
      spacingM: sizeM / (n - 1),
      minElev: 95,
      maxElev: 110,
      sliders: { ...DEFAULT_MAP_SLIDERS, autoRivers: true, riverDensity: 1.0 },
      rivers: [],
      existingLakes: [],
    });

    expect(lakesA.length).toBeGreaterThan(0);
    expect(lakesA[0].mask).toEqual(lakesB[0].mask);
    expect(lakesA[0].levelM).toBe(lakesB[0].levelM);

    // Every wet cell stays contained safely below or near the lake spill level
    const lake = lakesA[0];
    const mb = lake.maskBounds!;
    for (let lz = 0; lz < mb.gridSize; lz++) {
      const wz = mb.minZ + (lz / Math.max(1, mb.gridSize - 1)) * mb.sizeM;
      for (let lx = 0; lx < mb.gridSize; lx++) {
        if (lake.mask![lz * mb.gridSize + lx] !== 1) continue;
        const wx = mb.minX + (lx / Math.max(1, mb.gridSize - 1)) * mb.sizeM;
        const gx = Math.round(((wx + halfM) / sizeM) * (n - 1));
        const gz = Math.round(((wz + halfM) / sizeM) * (n - 1));
        expect(heights[gz * n + gx]).toBeLessThan(lake.levelM + 0.15);
      }
    }
  });

  it('produces gradual wetland/forest shoreline transitions and riparian species near water with zero trees in water', () => {
    const gridSize = 129;
    const sizeM = 512;
    const halfM = sizeM * 0.5;
    const spacingM = sizeM / (gridSize - 1);
    const heights = makeFlatHeights(gridSize, 100);
    const activeWaterSurface = new Float32Array(gridSize * gridSize).fill(NaN);
    const biomeMask = new Uint8Array(gridSize * gridSize);
    const bankMask = new Uint8Array(gridSize * gridSize).fill(BANK_NONE);
    const bankWeight = new Uint8Array(gridSize * gridSize);
    const waterSdf = new Float32Array(gridSize * gridSize);

    // Central pond of radius 48 m surrounded by continuous forest
    const pondR = 48;
    for (let z = 0; z < gridSize; z++) {
      const wz = -halfM + z * spacingM;
      for (let x = 0; x < gridSize; x++) {
        const wx = -halfM + x * spacingM;
        const i = z * gridSize + x;
        const dist = Math.hypot(wx, wz) - pondR;
        waterSdf[i] = dist;
        if (dist <= 0) {
          activeWaterSurface[i] = 99.5;
          biomeMask[i] = BIOME_WATER;
          bankMask[i] = BANK_MUD;
          bankWeight[i] = 255;
        } else {
          biomeMask[i] = BIOME_FOREST;
          if (dist < 18) {
            bankMask[i] = dist < 8 ? BANK_REEDS : BANK_MUD;
            bankWeight[i] = Math.round((1 - dist / 18) * 240);
          }
        }
      }
    }

    const ecology = computeMapEcology({
      lat: 49,
      lon: 14,
      sizeM,
      gridSize,
      biomeMask,
      heights,
      bankMask,
      bankWeight,
      activeWaterSurface,
      waterSdf,
      waterSdfSize: gridSize,
      treeLineM: 1200,
    });

    // Check continuous wetland transition around shoreline (wet values should span intermediate range, not binary)
    expect(ecology.surfaceRgba).toBeDefined();
    const surfRgba = ecology.surfaceRgba!;
    let midWetCount = 0;
    let highWetCount = 0;
    for (let i = 0; i < surfRgba.length; i += 4) {
      const w = surfRgba[i] / 255;
      if (w > 0.15 && w < 0.85) midWetCount++;
      if (w >= 0.45) highWetCount++;
    }
    expect(midWetCount).toBeGreaterThan(20);
    expect(highWetCount).toBeGreaterThan(10);

    const ff = buildForestFieldFromBiomeMaskPure({
      lat: 49,
      lon: 14,
      sizeM,
      halfM,
      gridSize,
      spacingM,
      heights,
      activeWaterSurface,
      waterSdfSize: gridSize,
      waterSdf,
      biomeMask,
      bankMask,
      bankWeight,
      treeLineM: 1200,
      ecology,
    });

    const fSize = ff.size;
    let insideWaterDensitySum = 0;
    let riparianSpeciesCount = 0;
    let midTransitionCells = 0;
    const riparianSet = new Set([SPECIES_WILLOW, SPECIES_ALDER, SPECIES_BIRCH, SPECIES_ASPEN]);

    for (let fz = 0; fz < fSize; fz++) {
      const wz = -halfM + (fz / (fSize - 1)) * sizeM;
      for (let fx = 0; fx < fSize; fx++) {
        const wx = -halfM + (fx / (fSize - 1)) * sizeM;
        const idx = fz * fSize + fx;
        const d = Math.hypot(wx, wz) - pondR;
        const dens = ff.density[idx] / 255;
        if (d <= -1) insideWaterDensitySum += dens;
        if (d > 2 && d < 28 && dens > 0.02) {
          if (dens > 0.05 && dens < 0.65) midTransitionCells++;
          if (riparianSet.has(ff.species[idx])) riparianSpeciesCount++;
        }
      }
    }

    expect(insideWaterDensitySum).toBe(0);
    expect(midTransitionCells).toBeGreaterThan(10);
    expect(riparianSpeciesCount).toBeGreaterThan(5);
  });
});
