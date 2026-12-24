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
  computeEdt2d,
  evaluateRiverAnalyticSdf,
  pointInPoly,
  sampleMaskBilinear,
  WATER_SDF_INF,
} from './waterSdf';

export const WATER_TILE_CELL_SIZE_M = 4;
export const WATER_TILE_CELLS = 64; // 256 m x 256 m tiles at 4 m resolution
export const MIN_VISIBLE_RIVER_WIDTH_M = 8;
/** Small horizontal tuck pushing water mesh edges slightly into sloping banks so zero gaps appear. */
export const WATER_EDGE_TUCK_M = 2.4;

const TILE_EDT_PAD = 10; // 40 m border around each wet tile for seamless EDT & Jacobi smoothing at edges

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

  // Precompute segment bounds for fast tile culling
  const minHalfW = Math.max(0.5, minWidthM * 0.5);
  const padM = Math.max(cellSizeM * TILE_EDT_PAD, 40);
  const segList: SegBounds[] = [];
  for (let ri = 0; ri < rivers.length; ri++) {
    const pts = rivers[ri].points;
    for (let si = 0; si < pts.length - 1; si++) {
      const a = pts[si];
      const b = pts[si + 1];
      const r = Math.max(a.widthM * 0.5, b.widthM * 0.5, minHalfW) + padM;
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

  // Group candidate river segments by tile key (tx, tz)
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
      return { lake, minX: minX - padM, maxX: maxX + padM, minZ: minZ - padM, maxZ: maxZ + padM };
    });

  const fillLakes = lakes.filter((l) => l.type === 'fillLake' && l.mask && l.maskBounds);

  // Determine which tiles might touch any water body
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

  if (fillLakes.length > 0 || seaLevelY !== null) {
    for (let tz = 0; tz < tilesPerSide; tz++) {
      const tMinZ = -halfM + tz * tileSizeM;
      const tMaxZ = tMinZ + tileSizeM;
      for (let tx = 0; tx < tilesPerSide; tx++) {
        const key = tz * tilesPerSide + tx;
        if (candidateKeys.has(key)) continue;
        const tMinX = -halfM + tx * tileSizeM;
        const tMaxX = tMinX + tileSizeM;
        let wet = false;

        if (seaLevelY !== null) {
          // Coarse stride probe inside tile + margin
          const step = cellSizeM * 4;
          for (let wz = tMinZ - step; wz <= tMaxZ + step && !wet; wz += step) {
            for (let wx = tMinX - step; wx <= tMaxX + step; wx += step) {
              if (sampleHeightAt(heights, heightGridSize, sizeM, wx, wz) <= seaLevelY) {
                wet = true;
                break;
              }
            }
          }
        }

        if (!wet && fillLakes.length > 0) {
          const step = cellSizeM * 6;
          for (const fl of fillLakes) {
            const mb = fl.maskBounds!;
            if (
              mb.minX > tMaxX + step ||
              mb.minX + mb.sizeM < tMinX - step ||
              mb.minZ > tMaxZ + step ||
              mb.minZ + mb.sizeM < tMinZ - step
            ) {
              continue;
            }
            const m = fl.mask!;
            for (let wz = tMinZ - step; wz <= tMaxZ + step && !wet; wz += step) {
              const mz = Math.round(((wz - mb.minZ) / mb.sizeM) * (mb.gridSize - 1));
              if (mz < 0 || mz >= mb.gridSize) continue;
              for (let wx = tMinX - step; wx <= tMaxX + step; wx += step) {
                const mx = Math.round(((wx - mb.minX) / mb.sizeM) * (mb.gridSize - 1));
                if (mx >= 0 && mx < mb.gridSize && m[mz * mb.gridSize + mx] === 1) {
                  wet = true;
                  break;
                }
              }
            }
            if (wet) break;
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
    const padMinX = minX - TILE_EDT_PAD * cellSizeM;
    const padMinZ = minZ - TILE_EDT_PAD * cellSizeM;
    const padSpanM = (padGrid - 1) * cellSizeM;

    // 1. Direct exact analytic capsule SDF for rivers overlapping this tile (evaluated on padded grid
    // so wet-cell Jacobi smoothing matches seamlessly across adjacent water tile boundaries!)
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
        padM,
        10,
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

    // 2. Mask-based padded EDT for lakes, ponds & sea level in this tile
    //    Cull against the FULL padded bounds so ponds/lakes near seams match in BOTH neighbor tiles!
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
    const checkMaskBodies = localPonds.length > 0 || localFillLakes.length > 0 || seaLevelY !== null;

    if (checkMaskBodies) {
      scratchMask.fill(0);
      scratchCov.fill(0);
      scratchLevel.fill(NaN);

      for (let iz = 0; iz < padGrid; iz++) {
        const wz = padMinZ + iz * cellSizeM;
        const row = iz * padGrid;
        for (let ix = 0; ix < padGrid; ix++) {
          const wx = padMinX + ix * cellSizeM;
          const idx = row + ix;

          if (seaLevelY !== null) {
            if (sampleHeightAt(heights, heightGridSize, sizeM, wx, wz) <= seaLevelY) {
              scratchMask[idx] = 1;
              scratchLevel[idx] = seaLevelY;
            }
          }

          for (let fi = 0; fi < localFillLakes.length; fi++) {
            const fl = localFillLakes[fi];
            const cov = sampleMaskBilinear(fl.mask!, fl.maskBounds!, wx, wz);
            if (cov <= 0.001) continue;
            if (cov > scratchCov[idx]) scratchCov[idx] = cov;
            if (cov >= 0.48) {
              scratchMask[idx] = 1;
              if (Number.isNaN(scratchLevel[idx]) || fl.levelM > scratchLevel[idx]) scratchLevel[idx] = fl.levelM;
            }
          }

          for (let pi = 0; pi < localPonds.length; pi++) {
            const pl = localPonds[pi].lake;
            if (pointInPoly(wx, wz, pl.outline)) {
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
        scratchLakeSdf.fill(-(TILE_EDT_PAD + 3.5) * cellSizeM);
      } else {
        computeEdt2d(scratchMask, 1, padGrid, scratchDistW);
        computeEdt2d(scratchMask, 0, padGrid, scratchDistL);
        applySubCellLakeEdt(scratchMask, scratchCov, scratchDistW, scratchDistL, cellSizeM, scratchLakeSdf, padTotal);
      }
    } else {
      scratchLakeSdf.fill(WATER_SDF_INF);
    }

    // 3. Combine river + lake SDF and run BFS level fill on padGrid so boundary vertices
    //    are bit-consistent across adjacent water tiles.
    scratchPadLv.fill(NaN);
    for (let i = 0; i < padTotal; i++) {
      const rd = scratchPadRiverSdf[i];
      const ld = scratchLakeSdf[i];
      scratchPadSdf[i] = Math.min(rd, ld);
      if (ld < rd) {
        scratchPadLv[i] = !Number.isNaN(scratchLevel[i]) ? scratchLevel[i] : scratchPadRiverLv[i];
      } else {
        scratchPadLv[i] = !Number.isNaN(scratchPadRiverLv[i]) ? scratchPadRiverLv[i] : scratchLevel[i];
      }
    }

    scratchBfsVis.fill(0);
    let head = 0;
    let tail = 0;
    for (let z = 0; z < padGrid; z++) {
      const r = z * padGrid;
      for (let x = 0; x < padGrid; x++) {
        const idx = r + x;
        if (!Number.isNaN(scratchPadLv[idx])) {
          scratchBfsVis[idx] = 1;
          if (
            (x > 0 && Number.isNaN(scratchPadLv[idx - 1])) ||
            (x + 1 < padGrid && Number.isNaN(scratchPadLv[idx + 1])) ||
            (z > 0 && Number.isNaN(scratchPadLv[idx - padGrid])) ||
            (z + 1 < padGrid && Number.isNaN(scratchPadLv[idx + padGrid]))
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
        if (scratchBfsVis[v] || scratchPadSdf[v] > cellSizeM * 6) return;
        scratchBfsVis[v] = 1;
        scratchPadLv[v] = lv;
        scratchBfsQ[tail++] = v;
      };
      if (ux > 0) push(u - 1);
      if (ux + 1 < padGrid) push(u + 1);
      if (uz > 0) push(u - padGrid);
      if (uz + 1 < padGrid) push(u + padGrid);
    }

    // Gentle shoreline-margin Jacobi smoothing on padGrid so river-lake confluences & banks never kink
    const smoothLim = Math.max(WATER_EDGE_TUCK_M + cellSizeM * 0.5, cellSizeM * 1.1);
    for (let pass = 0; pass < 2; pass++) {
      scratchSmoothLv.set(scratchPadLv);
      for (let z = 1; z < padGrid - 1; z++) {
        const r = z * padGrid;
        for (let x = 1; x < padGrid - 1; x++) {
          const idx = r + x;
          if (scratchPadSdf[idx] > smoothLim || Number.isNaN(scratchPadLv[idx])) continue;
          let sum = scratchPadLv[idx] * 2;
          let cnt = 2;
          const n1 = scratchPadLv[idx - 1];
          const n2 = scratchPadLv[idx + 1];
          const n3 = scratchPadLv[idx - padGrid];
          const n4 = scratchPadLv[idx + padGrid];
          if (!Number.isNaN(n1) && scratchPadSdf[idx - 1] <= smoothLim) { sum += n1; cnt++; }
          if (!Number.isNaN(n2) && scratchPadSdf[idx + 1] <= smoothLim) { sum += n2; cnt++; }
          if (!Number.isNaN(n3) && scratchPadSdf[idx - padGrid] <= smoothLim) { sum += n3; cnt++; }
          if (!Number.isNaN(n4) && scratchPadSdf[idx + padGrid] <= smoothLim) { sum += n4; cnt++; }
          scratchSmoothLv[idx] = sum / cnt;
        }
      }
      scratchPadLv.set(scratchSmoothLv);
    }

    // Extract inner gridSize x gridSize tile
    const sdf = new Float32Array(total);
    const level = new Float32Array(total);
    let anyWetInside = false;
    for (let iz = 0; iz < gridSize; iz++) {
      const dstRow = iz * gridSize;
      const srcRow = (iz + TILE_EDT_PAD) * padGrid + TILE_EDT_PAD;
      for (let ix = 0; ix < gridSize; ix++) {
        const d = scratchPadSdf[srcRow + ix];
        sdf[dstRow + ix] = d;
        level[dstRow + ix] = scratchPadLv[srcRow + ix];
        if (d <= WATER_EDGE_TUCK_M) anyWetInside = true;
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
