/**
 * Sparse 4 m-resolution tiled water field builder & sampler.
 * Only tiles that actually contain rivers, lakes, ponds, or sea level are allocated and processed,
 * keeping memory low on 7x7 km maps while preserving silky continuous 8 m+ creeks at 4 m resolution.
 * ZERO Three.js or DOM imports.
 */

import { clamp, lerp } from '../core/math';
import type { ComputedLakeMesh, MapRiverPath, WaterTile, WaterTileMeta } from './mapTypes';
import {
  applySubCellLakeEdt,
  combineRiverAndLakeFields,
  computeEdt2d,
  evaluateRiverAnalyticSdf,
  pointInPolyWithDist,
  propagateLakeLevelMargin,
  sampleMaskSmooth,
  WATER_SDF_INF,
} from './waterSdf';

export const WATER_TILE_CELL_SIZE_M = 4;
export const WATER_TILE_CELLS = 64; // 256 m x 256 m tiles at 4 m resolution
export const MIN_VISIBLE_RIVER_WIDTH_M = 8;
/** Small horizontal tuck pushing water mesh edges slightly into sloping banks so zero gaps appear. */
export const WATER_EDGE_TUCK_M = 2.4;

/**
 * Pad around each wet tile (24 cells = 96 m at 4 m resolution).
 * Strictly exceeds max(river smoothing passes 10, lake margin propagation 9)
 * + post-combine BFS (3) + final shore smoothing passes (8) = 21 < 24,
 * so adjacent tiles produce bit-exact identical SDF & water-level values along every shared seam.
 */
const TILE_EDT_PAD = 24;
const RIVER_SMOOTH_PASSES = 10;
const FINAL_SMOOTH_PASSES = 8;

interface SegBounds {
  ri: number;
  si: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function sampleHeightAt(
  heights: Float32Array,
  gridSize: number,
  sizeM: number,
  wx: number,
  wz: number,
): number {
  const half = sizeM * 0.5;
  const fx = clamp(((wx + half) / sizeM) * (gridSize - 1), 0, gridSize - 1.0001);
  const fz = clamp(((wz + half) / sizeM) * (gridSize - 1), 0, gridSize - 1.0001);
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const tx = fx - x0;
  const tz = fz - z0;
  const r0 = z0 * gridSize;
  const r1 = r0 + gridSize;
  return lerp(
    lerp(heights[r0 + x0], heights[r0 + x0 + 1], tx),
    lerp(heights[r1 + x0], heights[r1 + x0 + 1], tx),
    tz,
  );
}

/**
 * Builds sparse 4 m water tiles covering ONLY wet regions of the world.
 * Adjacent tiles share exact boundary vertices (gridSize = tileCells + 1).
 */
export function buildSparseWaterTiles(
  rivers: ReadonlyArray<MapRiverPath>,
  lakes: ReadonlyArray<ComputedLakeMesh>,
  heights: Float32Array,
  heightGridSize: number,
  sizeM: number,
  seaLevelY: number | null,
  minWidthM = MIN_VISIBLE_RIVER_WIDTH_M,
  cellSizeM = WATER_TILE_CELL_SIZE_M,
  tileCells = WATER_TILE_CELLS,
  oceanMask?: Uint8Array,
  oceanMaskSize = 0,
  oceanLevelY: number | null = null,
): { meta: WaterTileMeta; tiles: WaterTile[] } {
  const halfM = sizeM * 0.5;
  const tileSizeM = tileCells * cellSizeM;
  const tilesPerSide = Math.max(1, Math.ceil(sizeM / tileSizeM));
  const gridSize = tileCells + 1;
  const meta: WaterTileMeta = {
    cellSizeM,
    tileCells,
    tilesPerSide,
    sizeM,
    halfM,
  };

  const edtPadM = cellSizeM * TILE_EDT_PAD;
  // Local EDT magnitude cap guaranteed strictly inside the padded neighborhood of EVERY seam vertex
  const maxLocalSdfM = Math.max(cellSizeM * 6, (TILE_EDT_PAD - 2) * cellSizeM);
  const blendInM = Math.min(36, maxLocalSdfM * 0.6);
  const blendOutM = Math.min(28, maxLocalSdfM * 0.5);

  // Precompute segment bounds for seam-invariant tile culling:
  // include every segment that can affect ANY point inside a tile's full padGrid
  const minHalfW = Math.max(0.5, minWidthM * 0.5);
  const levelPadM = Math.max(edtPadM, 40);
  const segCullPadM = edtPadM + levelPadM;
  const segList: SegBounds[] = [];
  for (let ri = 0; ri < rivers.length; ri++) {
    const pts = rivers[ri].points;
    for (let si = 0; si < pts.length - 1; si++) {
      const a = pts[si];
      const b = pts[si + 1];
      const r = Math.max(a.widthM * 0.5, b.widthM * 0.5, minHalfW) + segCullPadM;
      segList.push({
        ri,
        si,
        minX: Math.min(a.x, b.x) - r,
        maxX: Math.max(a.x, b.x) + r,
        minZ: Math.min(a.z, b.z) - r,
        maxZ: Math.max(a.z, b.z) + r,
      });
    }
  }

  // Group candidate river indices by tile key (tx, tz)
  const tileRivers = new Map<number, Set<number>>();
  const addTileRiver = (tx: number, tz: number, ri: number) => {
    const key = tz * tilesPerSide + tx;
    let set = tileRivers.get(key);
    if (!set) {
      set = new Set();
      tileRivers.set(key, set);
    }
    set.add(ri);
  };
  for (const s of segList) {
    const tx0 = clamp(Math.floor((s.minX + halfM) / tileSizeM), 0, tilesPerSide - 1);
    const tx1 = clamp(Math.floor((s.maxX + halfM) / tileSizeM), 0, tilesPerSide - 1);
    const tz0 = clamp(Math.floor((s.minZ + halfM) / tileSizeM), 0, tilesPerSide - 1);
    const tz1 = clamp(Math.floor((s.maxZ + halfM) / tileSizeM), 0, tilesPerSide - 1);
    for (let tz = tz0; tz <= tz1; tz++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        addTileRiver(tx, tz, s.ri);
      }
    }
  }

  // Precompute pond bounding boxes
  const pondBounds = lakes
    .filter((l) => l.type === 'pond' && l.outline.length >= 3)
    .map((lake) => {
      let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity;
      for (const p of lake.outline) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.z < minZ) minZ = p.z;
        if (p.z > maxZ) maxZ = p.z;
      }
      return { lake, minX: minX - edtPadM, maxX: maxX + edtPadM, minZ: minZ - edtPadM, maxZ: maxZ + edtPadM };
    });

  const fillLakes = lakes.filter((l) => l.type === 'fillLake' && l.mask && l.maskBounds);

  // Determine candidate tiles with zero coarse-stride misses across seams
  const candidateKeys = new Set<number>(tileRivers.keys());

  for (const pb of pondBounds) {
    const tx0 = clamp(Math.floor((pb.minX + halfM) / tileSizeM), 0, tilesPerSide - 1);
    const tx1 = clamp(Math.floor((pb.maxX + halfM) / tileSizeM), 0, tilesPerSide - 1);
    const tz0 = clamp(Math.floor((pb.minZ + halfM) / tileSizeM), 0, tilesPerSide - 1);
    const tz1 = clamp(Math.floor((pb.maxZ + halfM) / tileSizeM), 0, tilesPerSide - 1);
    for (let tz = tz0; tz <= tz1; tz++) {
      for (let tx = tx0; tx <= tx1; tx++) candidateKeys.add(tz * tilesPerSide + tx);
    }
  }

  for (const fl of fillLakes) {
    const mb = fl.maskBounds!;
    const tx0 = clamp(Math.floor((mb.minX - edtPadM + halfM) / tileSizeM), 0, tilesPerSide - 1);
    const tx1 = clamp(Math.floor((mb.minX + mb.sizeM + edtPadM + halfM) / tileSizeM), 0, tilesPerSide - 1);
    const tz0 = clamp(Math.floor((mb.minZ - edtPadM + halfM) / tileSizeM), 0, tilesPerSide - 1);
    const tz1 = clamp(Math.floor((mb.minZ + mb.sizeM + edtPadM + halfM) / tileSizeM), 0, tilesPerSide - 1);
    for (let tz = tz0; tz <= tz1; tz++) {
      for (let tx = tx0; tx <= tx1; tx++) candidateKeys.add(tz * tilesPerSide + tx);
    }
  }

  const hasOceanMask =
    !!oceanMask &&
    oceanMaskSize >= 2 &&
    oceanMask.length >= oceanMaskSize * oceanMaskSize &&
    oceanLevelY !== null &&
    Number.isFinite(oceanLevelY);
  const oceanBounds = hasOceanMask
    ? { minX: -halfM, minZ: -halfM, sizeM, gridSize: oceanMaskSize }
    : null;
  const hasAnySea = seaLevelY !== null || hasOceanMask;

  if (hasOceanMask && oceanMask) {
    for (let tz = 0; tz < tilesPerSide; tz++) {
      const tMinZ = -halfM + tz * tileSizeM;
      const tMaxZ = Math.min(halfM, tMinZ + tileSizeM);
      if (tMinZ >= halfM) continue;
      const iz0 = Math.max(0, Math.floor(((tMinZ - cellSizeM * 2 + halfM) / sizeM) * (oceanMaskSize - 1)) - 1);
      const iz1 = Math.min(oceanMaskSize - 1, Math.ceil(((tMaxZ + cellSizeM * 2 + halfM) / sizeM) * (oceanMaskSize - 1)) + 1);
      for (let tx = 0; tx < tilesPerSide; tx++) {
        const key = tz * tilesPerSide + tx;
        if (candidateKeys.has(key)) continue;
        const tMinX = -halfM + tx * tileSizeM;
        const tMaxX = Math.min(halfM, tMinX + tileSizeM);
        if (tMinX >= halfM) continue;
        const ix0 = Math.max(0, Math.floor(((tMinX - cellSizeM * 2 + halfM) / sizeM) * (oceanMaskSize - 1)) - 1);
        const ix1 = Math.min(oceanMaskSize - 1, Math.ceil(((tMaxX + cellSizeM * 2 + halfM) / sizeM) * (oceanMaskSize - 1)) + 1);
        let wet = false;
        for (let iz = iz0; iz <= iz1 && !wet; iz++) {
          const row = iz * oceanMaskSize;
          for (let ix = ix0; ix <= ix1; ix++) {
            if (oceanMask[row + ix] === 1) {
              wet = true;
              break;
            }
          }
        }
        if (wet) candidateKeys.add(key);
      }
    }
  }

  if (seaLevelY !== null) {
    // Scan at full heightfield resolution so no narrow cove or inlet crossing a tile seam is skipped
    for (let tz = 0; tz < tilesPerSide; tz++) {
      const tMinZ = -halfM + tz * tileSizeM;
      const tMaxZ = Math.min(halfM, tMinZ + tileSizeM);
      if (tMinZ >= halfM) continue;
      const iz0 = Math.max(0, Math.floor(((tMinZ - cellSizeM * 2 + halfM) / sizeM) * (heightGridSize - 1)));
      const iz1 = Math.min(heightGridSize - 1, Math.ceil(((tMaxZ + cellSizeM * 2 + halfM) / sizeM) * (heightGridSize - 1)));
      for (let tx = 0; tx < tilesPerSide; tx++) {
        const key = tz * tilesPerSide + tx;
        if (candidateKeys.has(key)) continue;
        const tMinX = -halfM + tx * tileSizeM;
        const tMaxX = Math.min(halfM, tMinX + tileSizeM);
        if (tMinX >= halfM) continue;
        const ix0 = Math.max(0, Math.floor(((tMinX - cellSizeM * 2 + halfM) / sizeM) * (heightGridSize - 1)));
        const ix1 = Math.min(heightGridSize - 1, Math.ceil(((tMaxX + cellSizeM * 2 + halfM) / sizeM) * (heightGridSize - 1)));
        let wet = false;
        for (let iz = iz0; iz <= iz1 && !wet; iz++) {
          const row = iz * heightGridSize;
          for (let ix = ix0; ix <= ix1; ix++) {
            if (heights[row + ix] <= seaLevelY) {
              wet = true;
              break;
            }
          }
        }
        if (wet) candidateKeys.add(key);
      }
    }
  }

  const tiles: WaterTile[] = [];
  const total = gridSize * gridSize;
  const padGrid = gridSize + TILE_EDT_PAD * 2;
  const padTotal = padGrid * padGrid;
  const scratchMask = new Uint8Array(padTotal);
  const scratchCov = new Float32Array(padTotal);
  const scratchIsSea = new Uint8Array(padTotal);
  const scratchLevel = new Float32Array(padTotal);
  const scratchDistW = new Float32Array(padTotal);
  const scratchDistL = new Float32Array(padTotal);
  const scratchLakeSdf = new Float32Array(padTotal);
  const scratchPadSdf = new Float32Array(padTotal);
  const scratchPadLv = new Float32Array(padTotal);
  const scratchPadRiverSdf = new Float32Array(padTotal);
  const scratchPadRiverLv = new Float32Array(padTotal);
  const scratchSmoothLv = new Float32Array(padTotal);
  const scratchBfsQ = new Int32Array(padTotal);
  const scratchBfsVis = new Uint8Array(padTotal);

  for (const key of candidateKeys) {
    const tx = key % tilesPerSide;
    const tz = (key / tilesPerSide) | 0;
    const minX = -halfM + tx * tileSizeM;
    const minZ = -halfM + tz * tileSizeM;
    if (minX >= halfM || minZ >= halfM) continue;
    const padMinX = minX - TILE_EDT_PAD * cellSizeM;
    const padMinZ = minZ - TILE_EDT_PAD * cellSizeM;
    const padSpanM = (padGrid - 1) * cellSizeM;

    // 1. Direct exact analytic capsule SDF for rivers overlapping this tile's padded region
    const riverIds = tileRivers.get(key);
    let hasRiverWater = false;
    if (riverIds && riverIds.size > 0) {
      const subset: MapRiverPath[] = [];
      for (const ri of riverIds) subset.push(rivers[ri]);
      evaluateRiverAnalyticSdf(
        subset,
        padMinX,
        padMinZ,
        padSpanM,
        padSpanM,
        padGrid,
        padGrid,
        minWidthM,
        scratchPadRiverSdf,
        scratchPadRiverLv,
        undefined,
        undefined,
        undefined,
        undefined,
        levelPadM,
        RIVER_SMOOTH_PASSES,
      );
      for (let i = 0; i < padTotal; i++) {
        if (scratchPadRiverSdf[i] <= 0) {
          hasRiverWater = true;
          break;
        }
      }
    } else {
      scratchPadRiverSdf.fill(WATER_SDF_INF);
      scratchPadRiverLv.fill(NaN);
    }

    // 2. Exact binary EDT for lakes, ponds & sea level matching markAndCarveLakeBeds 1:1
    const padMaxX = padMinX + padSpanM;
    const padMaxZ = padMinZ + padSpanM;
    let anyLakeWater = false;
    let anyLakeDry = false;
    const localPonds = pondBounds.filter(
      (pb) => pb.maxX >= padMinX && pb.minX <= padMaxX && pb.maxZ >= padMinZ && pb.minZ <= padMaxZ,
    );
    const localFillLakes = fillLakes.filter((fl) => {
      const mb = fl.maskBounds!;
      return mb.minX + mb.sizeM + cellSizeM >= padMinX && mb.minX - cellSizeM <= padMaxX
        && mb.minZ + mb.sizeM + cellSizeM >= padMinZ && mb.minZ - cellSizeM <= padMaxZ;
    });
    const checkMaskBodies = localPonds.length > 0 || localFillLakes.length > 0 || hasAnySea;

    if (checkMaskBodies) {
      scratchMask.fill(0);
      scratchCov.fill(-1);
      scratchIsSea.fill(0);
      scratchLevel.fill(NaN);

      const invPondBand = 1 / Math.max(1e-3, cellSizeM * 2);
      const seaCovBandM = Math.max(4.0, cellSizeM * 1.5);
      for (let iz = 0; iz < padGrid; iz++) {
        const wz = padMinZ + iz * cellSizeM;
        const row = iz * padGrid;
        for (let ix = 0; ix < padGrid; ix++) {
          const wx = padMinX + ix * cellSizeM;
          const idx = row + ix;

          if (seaLevelY !== null) {
            const h = sampleHeightAt(heights, heightGridSize, sizeM, wx, wz);
            const dh = h - seaLevelY;
            if (Math.abs(dh) <= seaCovBandM) {
              const hL = sampleHeightAt(heights, heightGridSize, sizeM, wx - cellSizeM, wz);
              const hR = sampleHeightAt(heights, heightGridSize, sizeM, wx + cellSizeM, wz);
              const hU = sampleHeightAt(heights, heightGridSize, sizeM, wx, wz - cellSizeM);
              const hD = sampleHeightAt(heights, heightGridSize, sizeM, wx, wz + cellSizeM);
              const grad = Math.max(0.08, Math.hypot((hR - hL) * 0.5, (hD - hU) * 0.5));
              const cSea = dh <= 0
                ? clamp(0.5 - dh / (grad * 2), 0.5, 1)
                : clamp(0.5 - dh / (grad * 2), 0, 0.499);
              if (cSea > scratchCov[idx]) scratchCov[idx] = cSea;
            }
            if (dh <= 0) {
              scratchMask[idx] = 1;
              scratchIsSea[idx] = 1;
              scratchLevel[idx] = seaLevelY;
            }
          }

          if (hasOceanMask && oceanMask && oceanBounds && oceanLevelY !== null) {
            const c = sampleMaskSmooth(oceanMask, oceanBounds, wx, wz);
            if (c > scratchCov[idx]) scratchCov[idx] = c;
            if (c >= 0.5) {
              scratchMask[idx] = 1;
              scratchIsSea[idx] = 1;
              if (Number.isNaN(scratchLevel[idx]) || oceanLevelY > scratchLevel[idx]) {
                scratchLevel[idx] = oceanLevelY;
              }
            }
          }

          for (let fi = 0; fi < localFillLakes.length; fi++) {
            const fl = localFillLakes[fi];
            const c = sampleMaskSmooth(fl.mask!, fl.maskBounds!, wx, wz);
            if (c > scratchCov[idx]) scratchCov[idx] = c;
            if (c < 0.5) continue;
            scratchMask[idx] = 1;
            if (Number.isNaN(scratchLevel[idx]) || fl.levelM > scratchLevel[idx]) scratchLevel[idx] = fl.levelM;
          }

          for (let pi = 0; pi < localPonds.length; pi++) {
            const pl = localPonds[pi].lake;
            const pd = pointInPolyWithDist(wx, wz, pl.outline);
            if (pd.inside || pd.edgeDist <= cellSizeM * 2) {
              const sd = pd.inside ? -pd.edgeDist : pd.edgeDist;
              const cPoly = pd.inside
                ? clamp(0.5 - sd * invPondBand, 0.5, 1)
                : clamp(0.5 - sd * invPondBand, 0, 0.499);
              if (cPoly > scratchCov[idx]) scratchCov[idx] = cPoly;
            }
            if (pd.inside) {
              scratchMask[idx] = 1;
              if (Number.isNaN(scratchLevel[idx]) || pl.levelM > scratchLevel[idx]) scratchLevel[idx] = pl.levelM;
            }
          }

          if (scratchMask[idx] === 1) anyLakeWater = true;
          else anyLakeDry = true;
        }
      }
    }

    if (!hasRiverWater && !anyLakeWater) continue; // skip truly dry tiles

    if (anyLakeWater) {
      if (!anyLakeDry) {
        scratchLakeSdf.fill(-maxLocalSdfM);
      } else {
        computeEdt2d(scratchMask, 1, padGrid, scratchDistW);
        computeEdt2d(scratchMask, 0, padGrid, scratchDistL);
        applySubCellLakeEdt(
          scratchMask,
          scratchCov,
          scratchDistW,
          scratchDistL,
          cellSizeM,
          scratchLakeSdf,
          padTotal,
          maxLocalSdfM,
          padGrid,
        );
      }
    } else {
      scratchLakeSdf.fill(WATER_SDF_INF);
    }

    // 3. Propagate lake/sea levels across blendOutM so ld=0 never drops sharply to river level,
    //    then smoothly combine river + lake/sea SDF & levels (zero vertical cliffs at river mouths)
    if (anyLakeWater && anyLakeDry) {
      propagateLakeLevelMargin(
        scratchLevel,
        scratchLakeSdf,
        hasAnySea ? scratchIsSea : null,
        padGrid,
        padGrid,
        blendOutM + cellSizeM * 2,
        scratchBfsQ,
        scratchBfsVis,
      );
    }
    combineRiverAndLakeFields(
      scratchPadRiverSdf,
      scratchPadRiverLv,
      scratchLakeSdf,
      scratchLevel,
      hasAnySea ? scratchIsSea : null,
      scratchPadSdf,
      scratchPadLv,
      padTotal,
      blendInM,
      blendOutM,
    );

    // Tight BFS margin so shoreline triangles never hit NaN without bleeding across dry ridges
    const bfsReachM = Math.max(cellSizeM * 3, 12);
    scratchBfsVis.fill(0);
    let head = 0;
    let tail = 0;
    for (let z = 0; z < padGrid; z++) {
      const r = z * padGrid;
      for (let x = 0; x < padGrid; x++) {
        const idx = r + x;
        if (Number.isFinite(scratchPadLv[idx])) {
          scratchBfsVis[idx] = 1;
          if (
            (x > 0 && !Number.isFinite(scratchPadLv[idx - 1])) ||
            (x + 1 < padGrid && !Number.isFinite(scratchPadLv[idx + 1])) ||
            (z > 0 && !Number.isFinite(scratchPadLv[idx - padGrid])) ||
            (z + 1 < padGrid && !Number.isFinite(scratchPadLv[idx + padGrid]))
          ) {
            scratchBfsQ[tail++] = idx;
          }
        }
      }
    }
    while (head < tail) {
      const u = scratchBfsQ[head++];
      const ux = u % padGrid;
      const uz = (u / padGrid) | 0;
      const lv = scratchPadLv[u];
      const push = (v: number) => {
        if (scratchBfsVis[v] || scratchPadSdf[v] > bfsReachM) return;
        scratchBfsVis[v] = 1;
        scratchPadLv[v] = lv;
        scratchBfsQ[tail++] = v;
      };
      if (ux > 0) push(u - 1);
      if (ux + 1 < padGrid) push(u + 1);
      if (uz > 0) push(u - padGrid);
      if (uz + 1 < padGrid) push(u + padGrid);
    }

    // Gentle shoreline & overlapping-lake Jacobi smoothing (flat lakes & seas stay bit-exact)
    const smoothLim = Math.max(WATER_EDGE_TUCK_M + cellSizeM * 0.5, cellSizeM * 1.1);
    for (let pass = 0; pass < FINAL_SMOOTH_PASSES; pass++) {
      scratchSmoothLv.set(scratchPadLv);
      for (let z = 1; z < padGrid - 1; z++) {
        const r = z * padGrid;
        for (let x = 1; x < padGrid - 1; x++) {
          const idx = r + x;
          if (scratchPadSdf[idx] > smoothLim || !Number.isFinite(scratchPadLv[idx])) continue;
          if (hasAnySea && scratchIsSea[idx] === 1 && scratchLakeSdf[idx] <= -blendInM) continue;
          let sum = scratchPadLv[idx] * 2;
          let cnt = 2;
          const n1 = scratchPadLv[idx - 1];
          const n2 = scratchPadLv[idx + 1];
          const n3 = scratchPadLv[idx - padGrid];
          const n4 = scratchPadLv[idx + padGrid];
          if (Number.isFinite(n1) && scratchPadSdf[idx - 1] <= smoothLim) { sum += n1; cnt++; }
          if (Number.isFinite(n2) && scratchPadSdf[idx + 1] <= smoothLim) { sum += n2; cnt++; }
          if (Number.isFinite(n3) && scratchPadSdf[idx - padGrid] <= smoothLim) { sum += n3; cnt++; }
          if (Number.isFinite(n4) && scratchPadSdf[idx + padGrid] <= smoothLim) { sum += n4; cnt++; }
          scratchSmoothLv[idx] = sum / cnt;
        }
      }
      scratchPadLv.set(scratchSmoothLv);
    }

    // Extract inner gridSize x gridSize tile (only count wetness inside world bounds [-halfM, +halfM])
    const sdf = new Float32Array(total);
    const level = new Float32Array(total);
    let anyWetInside = false;
    for (let iz = 0; iz < gridSize; iz++) {
      const wz = minZ + iz * cellSizeM;
      const inZ = wz <= halfM + cellSizeM;
      const dstRow = iz * gridSize;
      const srcRow = (iz + TILE_EDT_PAD) * padGrid + TILE_EDT_PAD;
      for (let ix = 0; ix < gridSize; ix++) {
        const d = scratchPadSdf[srcRow + ix];
        sdf[dstRow + ix] = d;
        level[dstRow + ix] = scratchPadLv[srcRow + ix];
        if (inZ && minX + ix * cellSizeM <= halfM + cellSizeM && d <= WATER_EDGE_TUCK_M) {
          anyWetInside = true;
        }
      }
    }

    if (!anyWetInside) continue;

    tiles.push({ tx, tz, minX, minZ, sizeM: tileSizeM, gridSize, sdf, level });
  }

  return { meta, tiles };
}

/** Builds an O(1) tile lookup map keyed by `tz * tilesPerSide + tx`. */
export function indexWaterTiles(
  meta: WaterTileMeta,
  tiles: ReadonlyArray<WaterTile>,
): Map<number, WaterTile> {
  const map = new Map<number, WaterTile>();
  for (const t of tiles) {
    map.set(t.tz * meta.tilesPerSide + t.tx, t);
  }
  return map;
}

/** Fast O(1) bilinear signed-distance query against sparse 4 m water tiles. */
export function sampleWaterTilesWorld(
  meta: WaterTileMeta,
  tileMap: Map<number, WaterTile>,
  wx: number,
  wz: number,
): number {
  const tileSizeM = meta.tileCells * meta.cellSizeM;
  const tx = Math.floor((wx + meta.halfM) / tileSizeM);
  const tz = Math.floor((wz + meta.halfM) / tileSizeM);
  if (tx < 0 || tz < 0 || tx >= meta.tilesPerSide || tz >= meta.tilesPerSide) return Infinity;
  const tile = tileMap.get(tz * meta.tilesPerSide + tx);
  if (tile) {
    const fx = clamp(((wx - tile.minX) / tile.sizeM) * (tile.gridSize - 1), 0, tile.gridSize - 1.0001);
    const fz = clamp(((wz - tile.minZ) / tile.sizeM) * (tile.gridSize - 1), 0, tile.gridSize - 1.0001);
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const u = fx - x0;
    const v = fz - z0;
    const r0 = z0 * tile.gridSize;
    const r1 = r0 + tile.gridSize;
    return lerp(
      lerp(tile.sdf[r0 + x0], tile.sdf[r0 + x0 + 1], u),
      lerp(tile.sdf[r1 + x0], tile.sdf[r1 + x0 + 1], u),
      v,
    );
  }
  return Infinity;
}

/**
 * Neighbor-aware signed-distance query against sparse 4 m water tiles.
 * When a point sits in a dry tile close to a wet neighbor tile boundary, returns
 * the distance to the nearest wet tile edge so vegetation canopies never overhang rivers.
 */
export function sampleWaterTilesWithMargin(
  meta: WaterTileMeta,
  tileMap: Map<number, WaterTile>,
  wx: number,
  wz: number,
  marginM = 18,
): number {
  const direct = sampleWaterTilesWorld(meta, tileMap, wx, wz);
  if (direct <= marginM) return direct;
  const tileSizeM = meta.tileCells * meta.cellSizeM;
  const tx = Math.floor((wx + meta.halfM) / tileSizeM);
  const tz = Math.floor((wz + meta.halfM) / tileSizeM);
  let best = direct;
  for (let dz = -1; dz <= 1; dz++) {
    const nz = tz + dz;
    if (nz < 0 || nz >= meta.tilesPerSide) continue;
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dz === 0) continue;
      const nx = tx + dx;
      if (nx < 0 || nx >= meta.tilesPerSide) continue;
      const tile = tileMap.get(nz * meta.tilesPerSide + nx);
      if (!tile) continue;
      const cx = clamp(wx, tile.minX, tile.minX + tile.sizeM);
      const cz = clamp(wz, tile.minZ, tile.minZ + tile.sizeM);
      const edgeGap = Math.hypot(wx - cx, wz - cz);
      if (edgeGap > marginM) continue;
      const fx = clamp(((cx - tile.minX) / tile.sizeM) * (tile.gridSize - 1), 0, tile.gridSize - 1.0001);
      const fz = clamp(((cz - tile.minZ) / tile.sizeM) * (tile.gridSize - 1), 0, tile.gridSize - 1.0001);
      const x0 = Math.floor(fx);
      const z0 = Math.floor(fz);
      const u = fx - x0;
      const v = fz - z0;
      const r0 = z0 * tile.gridSize;
      const r1 = r0 + tile.gridSize;
      const edgeSdf = lerp(
        lerp(tile.sdf[r0 + x0], tile.sdf[r0 + x0 + 1], u),
        lerp(tile.sdf[r1 + x0], tile.sdf[r1 + x0 + 1], u),
        v,
      );
      const est = Math.max(0, edgeSdf) + edgeGap;
      if (est < best) best = est;
    }
  }
  return best;
}
