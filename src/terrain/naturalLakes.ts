/**
 * Pure automatic natural lake, pond, mountain tarn, and shallow wetland-pool discovery.
 * Derives standing water strictly from real terrain depressions (priority-flood filled DEMs)
 * and drainage conditions — never creates arbitrary circular ponds or lakes on steep slopes.
 * Produces compact square maskBounds compatible with markAndCarveLakeBeds, shapeLakeBanks,
 * buildUnifiedWaterField, buildSparseWaterTiles, and the 2D map editor.
 * ZERO Three.js or DOM imports.
 */

import { clamp } from '../core/math';
import type { FlowAnalysis } from './flowHydrology';
import { sampleHeightfieldWorld, transformElevWithSliders } from './heightfield';
import type {
  ComputedLakeMesh,
  MapRiverPath,
  MapSliderParams,
  Vec2,
} from './mapTypes';
import { isPointInLakeMask, sampleMaskSmooth } from './waterSdf';

const DX8 = new Int8Array([1, 1, 0, -1, -1, -1, 0, 1]);
const DZ8 = new Int8Array([0, 1, 1, 1, 0, -1, -1, -1]);

/** Compact binary min-heap for priority-flood depression filling. */
class MinHeap {
  private readonly ids: Int32Array;
  private readonly keys: Float32Array;
  private len = 0;

  constructor(cap: number) {
    this.ids = new Int32Array(cap);
    this.keys = new Float32Array(cap);
  }

  get size(): number {
    return this.len;
  }

  push(id: number, key: number): void {
    let i = this.len++;
    this.ids[i] = id;
    this.keys[i] = key;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= this.keys[i]) break;
      this.swap(i, p);
      i = p;
    }
  }

  pop(): number {
    const top = this.ids[0];
    const last = --this.len;
    if (last > 0) {
      this.ids[0] = this.ids[last];
      this.keys[0] = this.keys[last];
      let i = 0;
      for (;;) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let m = i;
        if (l < last && this.keys[l] < this.keys[m]) m = l;
        if (r < last && this.keys[r] < this.keys[m]) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }

  private swap(a: number, b: number): void {
    const ti = this.ids[a];
    this.ids[a] = this.ids[b];
    this.ids[b] = ti;
    const tk = this.keys[a];
    this.keys[a] = this.keys[b];
    this.keys[b] = tk;
  }
}

/**
 * Priority-flood depression filling with epsilon = 0 so every cell inside a closed
 * basin records the exact natural spill elevation of that basin.
 */
function priorityFloodSpillLevels(heights: Float32Array, n: number): Float32Array {
  const total = n * n;
  const filled = new Float32Array(total);
  const visited = new Uint8Array(total);
  const heap = new MinHeap(total);

  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      if (x === 0 || z === 0 || x === n - 1 || z === n - 1) {
        const idx = z * n + x;
        filled[idx] = heights[idx];
        visited[idx] = 1;
        heap.push(idx, filled[idx]);
      }
    }
  }

  while (heap.size > 0) {
    const u = heap.pop();
    const ux = u % n;
    const uz = (u / n) | 0;
    const uh = filled[u];
    for (let d = 0; d < 8; d++) {
      const nx = ux + DX8[d];
      const nz = uz + DZ8[d];
      if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
      const v = nz * n + nx;
      if (visited[v]) continue;
      visited[v] = 1;
      const rh = heights[v];
      filled[v] = rh > uh ? rh : uh;
      heap.push(v, filled[v]);
    }
  }

  return filled;
}

function pointInPolygon(px: number, pz: number, poly: ReadonlyArray<Vec2>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if ((a.z > pz) !== (b.z > pz) && px < ((b.x - a.x) * (pz - a.z)) / (b.z - a.z + 1e-9) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

function isInsideExistingLake(lake: ComputedLakeMesh, wx: number, wz: number): boolean {
  if (lake.type === 'fillLake' && lake.mask && lake.maskBounds) {
    return isPointInLakeMask(lake.mask, lake.maskBounds, wx, wz);
  }
  if (lake.type === 'pond' && lake.outline.length >= 3) {
    return pointInPolygon(wx, wz, lake.outline);
  }
  return false;
}

function smoothOrganicLakeMask(
  mask: Uint8Array,
  sqGrid: number,
  minX: number,
  minZ: number,
  spacingM: number,
  levelM: number,
  baseHeights: Float32Array,
  gridSize: number,
  sizeM: number,
): void {
  if (sqGrid < 5) return;
  const tmp = new Uint8Array(mask.length);
  const maxTerrainM = levelM;
  for (let pass = 0; pass < 3; pass++) {
    tmp.set(mask);
    for (let lz = 1; lz < sqGrid - 1; lz++) {
      const row = lz * sqGrid;
      const wz = minZ + lz * spacingM;
      for (let lx = 1; lx < sqGrid - 1; lx++) {
        const idx = row + lx;
        const ortho =
          mask[idx - 1] + mask[idx + 1] + mask[idx - sqGrid] + mask[idx + sqGrid];
        const diag =
          mask[idx - sqGrid - 1] +
          mask[idx - sqGrid + 1] +
          mask[idx + sqGrid - 1] +
          mask[idx + sqGrid + 1];
        const score = ortho * 2 + diag; // max 12
        if (mask[idx] === 1) {
          // Prune isolated 1-pixel spikes & protruding sharp corners
          if (ortho <= 1 || score <= 3) {
            tmp[idx] = 0;
          }
        } else if (ortho === 4) {
          // Fill isolated 1-cell dry holes completely surrounded by water (no tiny square specks)
          const wx = minX + lx * spacingM;
          const h = sampleHeightfieldWorld(baseHeights, gridSize, sizeM, wx, wz);
          if (h <= maxTerrainM + 0.14) {
            tmp[idx] = 1;
          }
        } else if (score >= 7 && ortho >= 2) {
          // Fill concave stair-step notches only where real terrain stays contained below levelM
          const wx = minX + lx * spacingM;
          const h = sampleHeightfieldWorld(baseHeights, gridSize, sizeM, wx, wz);
          if (h < maxTerrainM) {
            tmp[idx] = 1;
          }
        }
      }
    }
    mask.set(tmp);
  }
}

function buildCompactSquareMask(
  cells: ReadonlyArray<number>,
  gridSize: number,
  sizeM: number,
  halfM: number,
  spacingM: number,
  levelM: number,
  baseHeights: Float32Array,
): { mask: Uint8Array; maskBounds: { minX: number; minZ: number; sizeM: number; gridSize: number }; outline: Vec2[] } {
  let minGx = gridSize - 1;
  let maxGx = 0;
  let minGz = gridSize - 1;
  let maxGz = 0;
  for (let i = 0; i < cells.length; i++) {
    const idx = cells[i];
    const gx = idx % gridSize;
    const gz = (idx / gridSize) | 0;
    if (gx < minGx) minGx = gx;
    if (gx > maxGx) maxGx = gx;
    if (gz < minGz) minGz = gz;
    if (gz > maxGz) maxGz = gz;
  }

  // Add a 2-cell dry margin so EDT edges & 2D overlays always terminate cleanly inside maskBounds
  const pad = 2;
  const x0 = Math.max(0, minGx - pad);
  const z0 = Math.max(0, minGz - pad);
  const x1 = Math.min(gridSize - 1, maxGx + pad);
  const z1 = Math.min(gridSize - 1, maxGz + pad);
  const spanCells = Math.max(x1 - x0, z1 - z0, 4);
  const sqGrid = spanCells + 1;
  const mask = new Uint8Array(sqGrid * sqGrid);

  // Center the component inside the square sub-box (shifted safely inside [0..gridSize-1])
  const startX = clamp(Math.floor((x0 + x1 - spanCells) * 0.5), 0, Math.max(0, gridSize - sqGrid));
  const startZ = clamp(Math.floor((z0 + z1 - spanCells) * 0.5), 0, Math.max(0, gridSize - sqGrid));
  const minX = -halfM + (startX / Math.max(1, gridSize - 1)) * sizeM;
  const minZ = -halfM + (startZ / Math.max(1, gridSize - 1)) * sizeM;
  const boxSizeM = (spanCells / Math.max(1, gridSize - 1)) * sizeM;

  for (let i = 0; i < cells.length; i++) {
    const idx = cells[i];
    const lx = (idx % gridSize) - startX;
    const lz = ((idx / gridSize) | 0) - startZ;
    if (lx >= 0 && lx < sqGrid && lz >= 0 && lz < sqGrid) {
      mask[lz * sqGrid + lx] = 1;
    }
  }

  // Soften raw grid-stairstep corners organically while respecting terrain containment
  smoothOrganicLakeMask(mask, sqGrid, minX, minZ, spacingM, levelM, baseHeights, gridSize, sizeM);

  // Compact perimeter outline for 2D map drawing
  const outline: Vec2[] = [];
  for (let lz = 0; lz < sqGrid; lz++) {
    const row = lz * sqGrid;
    for (let lx = 0; lx < sqGrid; lx++) {
      const mIdx = row + lx;
      if (mask[mIdx] !== 1) continue;
      const onEdge =
        lx === 0 ||
        lz === 0 ||
        lx === sqGrid - 1 ||
        lz === sqGrid - 1 ||
        mask[mIdx - 1] === 0 ||
        mask[mIdx + 1] === 0 ||
        mask[mIdx - sqGrid] === 0 ||
        mask[mIdx + sqGrid] === 0;
      if (onEdge) {
        outline.push({
          x: minX + lx * spacingM,
          z: minZ + lz * spacingM,
        });
      }
    }
  }

  return {
    mask,
    maskBounds: {
      minX,
      minZ,
      sizeM: boxSizeM,
      gridSize: sqGrid,
    },
    outline,
  };
}

function buildRiverOverlapGrid(
  rivers: ReadonlyArray<MapRiverPath>,
  gridSize: number,
  sizeM: number,
  halfM: number,
  spacingM: number,
): Uint8Array {
  const mask = new Uint8Array(gridSize * gridSize);
  for (let ri = 0; ri < rivers.length; ri++) {
    const pts = rivers[ri].points;
    for (let si = 0; si < pts.length - 1; si++) {
      const a = pts[si];
      const b = pts[si + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const lenSq = dx * dx + dz * dz;
      if (lenSq < 1e-4) continue;
      const pad = Math.max(a.widthM, b.widthM, 8) * 0.5 + spacingM * 0.75;
      const minX = Math.min(a.x, b.x) - pad;
      const maxX = Math.max(a.x, b.x) + pad;
      const minZ = Math.min(a.z, b.z) - pad;
      const maxZ = Math.max(a.z, b.z) + pad;
      if (maxX < -halfM || minX > halfM || maxZ < -halfM || minZ > halfM) continue;
      const ix0 = Math.max(0, Math.floor(((minX + halfM) / sizeM) * (gridSize - 1)));
      const ix1 = Math.min(gridSize - 1, Math.ceil(((maxX + halfM) / sizeM) * (gridSize - 1)));
      const iz0 = Math.max(0, Math.floor(((minZ + halfM) / sizeM) * (gridSize - 1)));
      const iz1 = Math.min(gridSize - 1, Math.ceil(((maxZ + halfM) / sizeM) * (gridSize - 1)));
      for (let iz = iz0; iz <= iz1; iz++) {
        const wz = -halfM + (iz / (gridSize - 1)) * sizeM;
        const row = iz * gridSize;
        for (let ix = ix0; ix <= ix1; ix++) {
          const wx = -halfM + (ix / (gridSize - 1)) * sizeM;
          const t = clamp(((wx - a.x) * dx + (wz - a.z) * dz) / lenSq, 0, 1);
          const dist = Math.hypot(wx - (a.x + dx * t), wz - (a.z + dz * t));
          const hw = Math.max(8, a.widthM + (b.widthM - a.widthM) * t) * 0.5 + spacingM * 0.25;
          if (dist <= hw) mask[row + ix] = 1;
        }
      }
    }
  }
  return mask;
}

export interface ExtractNaturalLakesInput {
  analysis: FlowAnalysis | null;
  baseHeights: Float32Array;
  gridSize: number;
  sizeM: number;
  spacingM: number;
  minElev: number;
  maxElev: number;
  sliders: MapSliderParams;
  rivers: ReadonlyArray<MapRiverPath>;
  existingLakes: ReadonlyArray<ComputedLakeMesh>;
}

interface CandidateLake {
  cells: number[];
  levelM: number;
  areaM2: number;
  maxDepthM: number;
  avgSlopeDeg: number;
  waterKind: 'lake' | 'pond' | 'wetlandPool';
  score: number;
  seedKey: number;
  cx: number;
  cz: number;
}

/**
 * Automatically identifies natural lakes, forest ponds, mountain tarns, and shallow
 * wetland pools from genuine closed terrain depressions (both coarse basin FlowAnalysis
 * and the inner heightfield). Returns [] on dry ramps or featureless slopes.
 */
export function extractNaturalLakes(input: ExtractNaturalLakesInput): ComputedLakeMesh[] {
  const {
    analysis,
    baseHeights,
    gridSize,
    sizeM,
    spacingM,
    minElev,
    maxElev,
    sliders,
    rivers,
    existingLakes,
  } = input;

  if (!sliders.autoRivers || sliders.riverDensity <= 0.02) return [];
  if (gridSize < 16 || sizeM < 120) return [];

  const densityNorm = clamp(sliders.riverDensity, 0.05, 2.0);
  const maxTotalLakes = clamp(Math.round(6 + densityNorm * 5), 2, 16);
  const halfM = sizeM * 0.5;
  const cellAreaM2 = spacingM * spacingM;

  // Build quick overlap mask for rivers & user lakes so auto ponds never duplicate them
  const riverMask =
    rivers.length > 0
      ? buildRiverOverlapGrid(rivers, gridSize, sizeM, halfM, spacingM)
      : new Uint8Array(gridSize * gridSize);

  const candidates: CandidateLake[] = [];

  // 1. Fine inner-grid priority-flood depression discovery
  //    (finds natural closed lakes, mountain tarns, forest ponds, and flat wetland pools)
  //    Keep fill resolution capped (<= 256) so even 1000x1000 worlds stay super fast.
  const workN = Math.min(gridSize, 192);
  const workSpacingM = sizeM / Math.max(1, workN - 1);
  const workCellAreaM2 = workSpacingM * workSpacingM;
  const workHeights =
    workN === gridSize
      ? baseHeights
      : (() => {
          const buf = new Float32Array(workN * workN);
          for (let z = 0; z < workN; z++) {
            const wz = -halfM + (z / (workN - 1)) * sizeM;
            const row = z * workN;
            for (let x = 0; x < workN; x++) {
              const wx = -halfM + (x / (workN - 1)) * sizeM;
              buf[row + x] = sampleHeightfieldWorld(baseHeights, gridSize, sizeM, wx, wz);
            }
          }
          return buf;
        })();

  const filled = priorityFloodSpillLevels(workHeights, workN);
  const totalW = workN * workN;
  const visited = new Uint8Array(totalW);
  const queue = new Int32Array(totalW);

  // Relax depression thresholds slightly when riverDensity is higher
  const minWetPoolDepthM = clamp(0.62 - densityNorm * 0.12, 0.36, 0.58);
  const minPondDepthM = clamp(1.05 - densityNorm * 0.22, 0.62, 0.98);
  const minCellsWet = Math.max(3, Math.ceil(450 / workCellAreaM2));
  const minCellsPond = Math.max(3, Math.ceil(750 / workCellAreaM2));

  // Optional coarse basin wetness boost from FlowAnalysis
  const hasAnalysis = !!analysis && analysis.size >= 8;

  for (let start = 0; start < totalW; start++) {
    if (visited[start]) continue;
    const rawDep = filled[start] - workHeights[start];
    if (rawDep < minWetPoolDepthM * 0.65) continue;

    // Group 4-connected depression cells with meaningful standing depth
    let head = 0;
    let tail = 0;
    visited[start] = 1;
    queue[tail++] = start;

    let touchesBorder = false;
    let maxDep = rawDep;
    let minSpill = filled[start];
    let sumSlopeTan = 0;
    let sumX = 0;
    let sumZ = 0;
    let minRawH = workHeights[start];
    let maxAccum = 1;
    let sumElev = 0;

    while (head < tail) {
      const u = queue[head++];
      const ux = u % workN;
      const uz = (u / workN) | 0;
      if (ux <= 1 || uz <= 1 || ux >= workN - 2 || uz >= workN - 2) touchesBorder = true;

      const uh = workHeights[u];
      if (uh < minRawH) minRawH = uh;
      sumElev += uh;
      const dep = filled[u] - uh;
      if (dep > maxDep) maxDep = dep;
      if (filled[u] < minSpill) minSpill = filled[u];

      const wx = -halfM + (ux / (workN - 1)) * sizeM;
      const wz = -halfM + (uz / (workN - 1)) * sizeM;
      sumX += wx;
      sumZ += wz;

      // Local terrain slope inside the depression
      const xL = Math.max(0, ux - 1);
      const xR = Math.min(workN - 1, ux + 1);
      const zU = Math.max(0, uz - 1);
      const zD = Math.min(workN - 1, uz + 1);
      const gx = (workHeights[uz * workN + xR] - workHeights[uz * workN + xL]) / Math.max(1, (xR - xL) * workSpacingM);
      const gz = (workHeights[zD * workN + ux] - workHeights[zU * workN + ux]) / Math.max(1, (zD - zU) * workSpacingM);
      sumSlopeTan += Math.hypot(gx, gz);

      if (hasAnalysis && analysis) {
        const ax = clamp(Math.round(((wx + analysis.spanM * 0.5) / analysis.spanM) * (analysis.size - 1)), 0, analysis.size - 1);
        const az = clamp(Math.round(((wz + analysis.spanM * 0.5) / analysis.spanM) * (analysis.size - 1)), 0, analysis.size - 1);
        const acc = analysis.accumCells[az * analysis.size + ax];
        if (acc > maxAccum) maxAccum = acc;
      }

      const pushNb = (nx: number, nz: number) => {
        if (nx < 0 || nz < 0 || nx >= workN || nz >= workN) return;
        const v = nz * workN + nx;
        if (visited[v]) return;
        if (filled[v] - workHeights[v] < minWetPoolDepthM * 0.45) return;
        visited[v] = 1;
        queue[tail++] = v;
      };
      pushNb(ux - 1, uz);
      pushNb(ux + 1, uz);
      pushNb(ux, uz - 1);
      pushNb(ux, uz + 1);
    }

    if (touchesBorder) continue;
    const count = tail;
    if (count < Math.min(minCellsWet, minCellsPond)) continue;

    // Never allow a single runaway giant pit (> 32% of the entire map) from edge noise
    if (count > totalW * 0.32) continue;

    const areaM2 = count * workCellAreaM2;
    const avgSlopeDeg = (Math.atan(sumSlopeTan / count) * 180) / Math.PI;
    const cx = sumX / count;
    const cz = sumZ / count;

    // Hydrological gating: no lakes on steep slopes!
    if (avgSlopeDeg > 15.5) continue;

    // Classify by genuine depression morphology
    let waterKind: 'lake' | 'pond' | 'wetlandPool';
    if (avgSlopeDeg <= 5.8 && maxDep >= minWetPoolDepthM && maxDep < 2.2 && areaM2 <= 220000 && count >= minCellsWet) {
      waterKind = 'wetlandPool';
    } else if (maxDep >= minPondDepthM && count >= minCellsPond) {
      waterKind = areaM2 >= 36000 || maxDep >= 3.2 ? 'lake' : 'pond';
    } else {
      continue;
    }

    // Pull water level slightly below the lowest spill rim so shorelines always tuck cleanly into ground
    const levelM = minSpill - 0.06;
    if (levelM <= minRawH + 0.32) continue;

    // Project accepted depression onto target gridSize (preserving exact natural shape!)
    const targetCells: number[] = [];
    let overlapUser = 0;
    let overlapRiver = 0;
    const mappedSet = new Uint8Array(gridSize * gridSize);

    if (workN === gridSize) {
      for (let i = 0; i < count; i++) {
        const idx = queue[i];
        if (baseHeights[idx] >= levelM) continue;
        const gx = idx % gridSize;
        const gz = (idx / gridSize) | 0;
        const wx = -halfM + (gx / (gridSize - 1)) * sizeM;
        const wz = -halfM + (gz / (gridSize - 1)) * sizeM;
        for (let li = 0; li < existingLakes.length; li++) {
          if (isInsideExistingLake(existingLakes[li], wx, wz)) {
            overlapUser++;
            break;
          }
        }
        if (riverMask[idx]) overlapRiver++;
        targetCells.push(idx);
      }
    } else {
      // Expand each coarse wet cell onto matching fine cells strictly below levelM
      const cellHalfRatio = 0.55;
      for (let i = 0; i < count; i++) {
        const u = queue[i];
        const ux = u % workN;
        const uz = (u / workN) | 0;
        const uMinX = -halfM + ((ux - cellHalfRatio) / (workN - 1)) * sizeM;
        const uMaxX = -halfM + ((ux + cellHalfRatio) / (workN - 1)) * sizeM;
        const uMinZ = -halfM + ((uz - cellHalfRatio) / (workN - 1)) * sizeM;
        const uMaxZ = -halfM + ((uz + cellHalfRatio) / (workN - 1)) * sizeM;
        const ix0 = Math.max(1, Math.floor(((uMinX + halfM) / sizeM) * (gridSize - 1)));
        const ix1 = Math.min(gridSize - 2, Math.ceil(((uMaxX + halfM) / sizeM) * (gridSize - 1)));
        const iz0 = Math.max(1, Math.floor(((uMinZ + halfM) / sizeM) * (gridSize - 1)));
        const iz1 = Math.min(gridSize - 2, Math.ceil(((uMaxZ + halfM) / sizeM) * (gridSize - 1)));
        for (let iz = iz0; iz <= iz1; iz++) {
          const wz = -halfM + (iz / (gridSize - 1)) * sizeM;
          const row = iz * gridSize;
          for (let ix = ix0; ix <= ix1; ix++) {
            const gi = row + ix;
            if (mappedSet[gi] || baseHeights[gi] >= levelM) continue;
            mappedSet[gi] = 1;
            const wx = -halfM + (ix / (gridSize - 1)) * sizeM;
            for (let li = 0; li < existingLakes.length; li++) {
              if (isInsideExistingLake(existingLakes[li], wx, wz)) {
                overlapUser++;
                break;
              }
            }
            if (riverMask[gi]) overlapRiver++;
            targetCells.push(gi);
          }
        }
      }
    }

    if (targetCells.length === 0) continue;
    const fineAreaM2 = targetCells.length * cellAreaM2;
    const minReqAreaM2 = waterKind === 'wetlandPool' ? 420 : 680;
    if (fineAreaM2 < minReqAreaM2) continue;

    // Never duplicate a manual lake/pond or sit squarely inside an active river channel
    if (overlapUser > targetCells.length * 0.12) continue;
    if (overlapRiver > targetCells.length * 0.45) continue;

    // Rank by real hydrological strength: depth, basin size, flatness, and catchment
    const avgElevNorm = clamp((sumElev / count - minElev) / Math.max(1, maxElev - minElev), 0, 1);
    const flatBonus = 1.0 + clamp((6 - avgSlopeDeg) / 8, 0, 0.7);
    const drainBonus = 1.0 + Math.log1p(maxAccum) * 0.18;
    const lowBonus = waterKind === 'wetlandPool' ? 1.25 - avgElevNorm * 0.45 : 1.0;
    const score =
      (maxDep * 1.6 + Math.sqrt(fineAreaM2) * 0.035) * flatBonus * drainBonus * lowBonus;

    candidates.push({
      cells: targetCells,
      levelM,
      areaM2: fineAreaM2,
      maxDepthM: maxDep,
      avgSlopeDeg,
      waterKind,
      score,
      seedKey: start,
      cx,
      cz,
    });
  }

  // 2. Also inspect coarse 35x35 km FlowAnalysis depressions whose scale spans beyond the fine rim
  //    (e.g. valley lakes touching the map border or large natural mountain lakes)
  if (hasAnalysis && analysis) {
    const an = analysis.size;
    const aTotal = an * an;
    const aCompId = new Int32Array(aTotal);
    const aQ = new Int32Array(aTotal);
    let nextCompId = 1;
    const marginM = Math.max(200, analysis.cellSizeM * 1.2);
    const boundHalf = halfM + marginM;

    for (let start = 0; start < aTotal; start++) {
      if (aCompId[start] !== 0) continue;
      const dep = analysis.filledDem[start] - analysis.rawDem[start];
      if (dep < 1.35) continue;

      const ax0 = start % an;
      const az0 = (start / an) | 0;
      const wx0 = -analysis.spanM * 0.5 + ax0 * analysis.cellSizeM;
      const wz0 = -analysis.spanM * 0.5 + az0 * analysis.cellSizeM;
      if (Math.abs(wx0) > boundHalf || Math.abs(wz0) > boundHalf) continue;

      const compId = nextCompId++;
      let head = 0;
      let tail = 0;
      aCompId[start] = compId;
      aQ[tail++] = start;
      let maxDep = dep;
      let minSpillRaw = analysis.filledDem[start];
      let maxAccum = 1;
      let sumSlope = 0;
      let insideInner = 0;

      while (head < tail) {
        const u = aQ[head++];
        const ux = u % an;
        const uz = (u / an) | 0;
        const wx = -analysis.spanM * 0.5 + ux * analysis.cellSizeM;
        const wz = -analysis.spanM * 0.5 + uz * analysis.cellSizeM;
        if (Math.abs(wx) <= halfM && Math.abs(wz) <= halfM) insideInner++;
        const dHere = analysis.filledDem[u] - analysis.rawDem[u];
        if (dHere > maxDep) maxDep = dHere;
        if (analysis.filledDem[u] < minSpillRaw) minSpillRaw = analysis.filledDem[u];
        if (analysis.accumCells[u] > maxAccum) maxAccum = analysis.accumCells[u];
        sumSlope += analysis.slope[u];

        const pushA = (nx: number, nz: number) => {
          if (nx < 0 || nz < 0 || nx >= an || nz >= an) return;
          const v = nz * an + nx;
          if (aCompId[v] !== 0 || analysis.filledDem[v] - analysis.rawDem[v] < 0.75) return;
          const vx = -analysis.spanM * 0.5 + nx * analysis.cellSizeM;
          const vz = -analysis.spanM * 0.5 + nz * analysis.cellSizeM;
          if (Math.abs(vx) > boundHalf + analysis.cellSizeM || Math.abs(vz) > boundHalf + analysis.cellSizeM) return;
          aCompId[v] = compId;
          aQ[tail++] = v;
        };
        pushA(ux - 1, uz);
        pushA(ux + 1, uz);
        pushA(ux, uz - 1);
        pushA(ux, uz + 1);
      }

      if (insideInner === 0 || maxAccum < 4) continue;
      const avgSlopeDeg = (Math.atan(sumSlope / Math.max(1, tail)) * 180) / Math.PI;
      if (avgSlopeDeg > 16) continue;

      const rawLevelM = transformElevWithSliders(minSpillRaw, minElev, maxElev, sliders) - 0.1;

      // Refine onto inner heightfield strictly below rawLevelM using bilinear coarse depression depth
      // (avoids stamping hard 290 m rectangular coarse grid boxes onto lake shorelines!)
      const rawFineCells: number[] = [];
      const aHalf = analysis.spanM * 0.5;
      const invASpan = (an - 1) / Math.max(1, analysis.spanM);
      for (let gz = 0; gz < gridSize; gz++) {
        const wz = -halfM + (gz / (gridSize - 1)) * sizeM;
        const faz = clamp((wz + aHalf) * invASpan, 0, an - 1.0001);
        const az0 = Math.floor(faz);
        const tz = faz - az0;
        const rA0 = az0 * an;
        const rA1 = rA0 + an;
        const row = gz * gridSize;
        for (let gx = 0; gx < gridSize; gx++) {
          const idx = row + gx;
          if (baseHeights[idx] >= rawLevelM) continue;
          const wx = -halfM + (gx / (gridSize - 1)) * sizeM;
          const fax = clamp((wx + aHalf) * invASpan, 0, an - 1.0001);
          const ax0 = Math.floor(fax);
          const tx = fax - ax0;
          const i00 = rA0 + ax0;
          const i10 = i00 + 1;
          const i01 = rA1 + ax0;
          const i11 = i01 + 1;
          // Require this inner cell to be influenced by the same basin component with smooth bilinear falloff
          const w00 = aCompId[i00] === compId ? (1 - tx) * (1 - tz) : 0;
          const w10 = aCompId[i10] === compId ? tx * (1 - tz) : 0;
          const w01 = aCompId[i01] === compId ? (1 - tx) * tz : 0;
          const w11 = aCompId[i11] === compId ? tx * tz : 0;
          const compW = w00 + w10 + w01 + w11;
          if (compW < 0.25) continue;
          const d00 = aCompId[i00] === compId ? Math.max(0, analysis.filledDem[i00] - analysis.rawDem[i00]) : 0;
          const d10 = aCompId[i10] === compId ? Math.max(0, analysis.filledDem[i10] - analysis.rawDem[i10]) : 0;
          const d01 = aCompId[i01] === compId ? Math.max(0, analysis.filledDem[i01] - analysis.rawDem[i01]) : 0;
          const d11 = aCompId[i11] === compId ? Math.max(0, analysis.filledDem[i11] - analysis.rawDem[i11]) : 0;
          const interpDep =
            d00 * (1 - tx) * (1 - tz) +
            d10 * tx * (1 - tz) +
            d01 * (1 - tx) * tz +
            d11 * tx * tz;
          if (interpDep < 0.62) continue;
          rawFineCells.push(idx);
        }
      }

      if (rawFineCells.length < 4) continue;

      // Validate coarse lake containment against the actual FINE-grid perimeter rim so a missed
      // narrow outlet in the coarse ~290 m DEM can NEVER produce a perched lake held up by cliff walls.
      const fineMark = new Uint8Array(gridSize * gridSize);
      for (let fi = 0; fi < rawFineCells.length; fi++) fineMark[rawFineCells[fi]] = 1;
      let minRimH = Infinity;
      let minBedH = Infinity;
      let touchesBorder = false;
      for (let fi = 0; fi < rawFineCells.length; fi++) {
        const idx = rawFineCells[fi];
        if (baseHeights[idx] < minBedH) minBedH = baseHeights[idx];
        const gx = idx % gridSize;
        const gz = (idx / gridSize) | 0;
        if (gx === 0 || gz === 0 || gx === gridSize - 1 || gz === gridSize - 1) {
          touchesBorder = true;
          continue;
        }
        const nL = idx - 1;
        const nR = idx + 1;
        const nU = idx - gridSize;
        const nD = idx + gridSize;
        if (!fineMark[nL] && baseHeights[nL] < minRimH) minRimH = baseHeights[nL];
        if (!fineMark[nR] && baseHeights[nR] < minRimH) minRimH = baseHeights[nR];
        if (!fineMark[nU] && baseHeights[nU] < minRimH) minRimH = baseHeights[nU];
        if (!fineMark[nD] && baseHeights[nD] < minRimH) minRimH = baseHeights[nD];
      }
      // For lakes fully inside the map (or touching border with a known low dry rim), clamp below fine rim
      let levelM = rawLevelM;
      if (Number.isFinite(minRimH) && (!touchesBorder || minRimH < rawLevelM)) {
        const rimClamped = minRimH - 0.12;
        if (rimClamped < levelM) levelM = rimClamped;
      }
      if (!Number.isFinite(minBedH) || levelM - minBedH < 0.55) continue;

      const fineCells: number[] = [];
      let overlapExisting = 0;
      let sumX = 0;
      let sumZ = 0;
      let fineMaxDep = 0;
      for (let fi = 0; fi < rawFineCells.length; fi++) {
        const idx = rawFineCells[fi];
        if (baseHeights[idx] >= levelM) continue;
        const depHere = levelM - baseHeights[idx];
        if (depHere > fineMaxDep) fineMaxDep = depHere;
        const gx = idx % gridSize;
        const gz = (idx / gridSize) | 0;
        const wx = -halfM + (gx / (gridSize - 1)) * sizeM;
        const wz = -halfM + (gz / (gridSize - 1)) * sizeM;
        for (let li = 0; li < existingLakes.length; li++) {
          if (isInsideExistingLake(existingLakes[li], wx, wz)) {
            overlapExisting++;
            break;
          }
        }
        fineCells.push(idx);
        sumX += wx;
        sumZ += wz;
      }

      const areaM2 = fineCells.length * cellAreaM2;
      if (fineCells.length < 4 || areaM2 < 2400 || fineMaxDep < 0.55) continue;
      if (overlapExisting > fineCells.length * 0.12) continue;

      // Skip if an inner-grid candidate already covers the same basin centroid closely
      const cx = sumX / fineCells.length;
      const cz = sumZ / fineCells.length;
      const dupInner = candidates.some(
        (c) => Math.hypot(c.cx - cx, c.cz - cz) < Math.sqrt(Math.max(c.areaM2, areaM2) / Math.PI) * 0.85,
      );
      if (dupInner) continue;

      candidates.push({
        cells: fineCells,
        levelM,
        areaM2,
        maxDepthM: Math.min(maxDep, fineMaxDep),
        avgSlopeDeg,
        waterKind: areaM2 >= 36000 || fineMaxDep >= 3.2 ? 'lake' : 'pond',
        score: (fineMaxDep * 2.1 + Math.sqrt(areaM2) * 0.045) * (1.0 + Math.log1p(maxAccum) * 0.22),
        seedKey: 1_000_000 + start,
        cx,
        cz,
      });
    }
  }

  if (candidates.length === 0) return [];

  // Sort deterministically: highest hydrological score first, tie-broken by seedKey
  candidates.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.seedKey - b.seedKey));

  const accepted: ComputedLakeMesh[] = [];
  for (let i = 0; i < candidates.length && accepted.length < maxTotalLakes; i++) {
    const c = candidates[i];
    // Keep natural spacing between separate standing water bodies (no clustered artifacts)
    const minSepM = Math.max(24, Math.sqrt(c.areaM2 / Math.PI) * 0.6);
    let tooClose = false;
    for (let j = 0; j < accepted.length; j++) {
      const mb = accepted[j].maskBounds;
      if (!mb) continue;
      const acx = mb.minX + mb.sizeM * 0.5;
      const acz = mb.minZ + mb.sizeM * 0.5;
      if (Math.hypot(c.cx - acx, c.cz - acz) < Math.max(minSepM, mb.sizeM * 0.32)) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const packed = buildCompactSquareMask(c.cells, gridSize, sizeM, halfM, spacingM, c.levelM, baseHeights);
    accepted.push({
      editId: `auto-lake-${c.seedKey}`,
      type: 'fillLake',
      isAuto: true,
      waterKind: c.waterKind,
      levelM: c.levelM,
      outline: packed.outline,
      maskBounds: packed.maskBounds,
      mask: packed.mask,
    });
  }

  return accepted;
}

/**
 * Refines coarse preview-resolution automatic fillLakes (e.g. 27 m preview grid on 7x7 km maps)
 * onto the full-resolution world heightfield (4 m), using the smooth C2 coarse envelope so
 * shorelines follow genuine fine terrain contours instead of upsampled preview blocks.
 * Also removes tiny enclosed marshy dry-hole islands (1-cell / L-shaped pixel artifacts)
 * while preserving genuine large islands and taller rocky outcrops.
 */
export function refineAutoLakesToGrid(
  lakes: ReadonlyArray<ComputedLakeMesh>,
  originalHeights: Float32Array,
  gridSize: number,
  sizeM: number,
  spacingM: number,
  minElev: number,
  maxElev: number,
  sliders: MapSliderParams,
): ComputedLakeMesh[] {
  if (lakes.length === 0 || gridSize < 8 || sizeM <= 0) return [...lakes];
  const halfM = sizeM * 0.5;
  const result: ComputedLakeMesh[] = [];

  for (const lake of lakes) {
    if (!lake.isAuto || lake.type !== 'fillLake' || !lake.mask || !lake.maskBounds) {
      result.push(lake);
      continue;
    }
    const mb = lake.maskBounds;
    const coarseCellM = mb.sizeM / Math.max(1, mb.gridSize - 1);
    // Already at or near target resolution
    if (coarseCellM <= spacingM * 1.25) {
      result.push(lake);
      continue;
    }

    const padM = Math.max(coarseCellM * 1.2, spacingM * 4);
    const ix0 = Math.max(0, Math.floor(((mb.minX - padM + halfM) / sizeM) * (gridSize - 1)));
    const ix1 = Math.min(gridSize - 1, Math.ceil(((mb.minX + mb.sizeM + padM + halfM) / sizeM) * (gridSize - 1)));
    const iz0 = Math.max(0, Math.floor(((mb.minZ - padM + halfM) / sizeM) * (gridSize - 1)));
    const iz1 = Math.min(gridSize - 1, Math.ceil(((mb.minZ + mb.sizeM + padM + halfM) / sizeM) * (gridSize - 1)));
    const spanX = ix1 - ix0;
    const spanZ = iz1 - iz0;
    if (spanX < 4 || spanZ < 4) {
      result.push(lake);
      continue;
    }

    // Cap refined square mask size at <= 320 per side so huge multi-km lakes stay fast
    const stepCells = Math.max(1, Math.ceil(Math.max(spanX, spanZ) / 316));
    const localCellM = spacingM * stepCells;
    const spanCells = Math.max(4, Math.ceil(Math.max(spanX, spanZ) / stepCells));
    const sqGrid = spanCells + 1;
    const boxSizeM = spanCells * localCellM;
    const centerX = -halfM + ((ix0 + ix1) * 0.5 / Math.max(1, gridSize - 1)) * sizeM;
    const centerZ = -halfM + ((iz0 + iz1) * 0.5 / Math.max(1, gridSize - 1)) * sizeM;
    const minX = clamp(centerX - boxSizeM * 0.5, -halfM, halfM - boxSizeM);
    const minZ = clamp(centerZ - boxSizeM * 0.5, -halfM, halfM - boxSizeM);

    const total = sqGrid * sqGrid;
    const localH = new Float32Array(total);
    const rawWet = new Uint8Array(total);
    const coreSeed = new Uint8Array(total);
    let anySeed = false;

    for (let lz = 0; lz < sqGrid; lz++) {
      const wz = minZ + lz * localCellM;
      const row = lz * sqGrid;
      for (let lx = 0; lx < sqGrid; lx++) {
        const wx = minX + lx * localCellM;
        const idx = row + lx;
        const rawH = sampleHeightfieldWorld(originalHeights, gridSize, sizeM, wx, wz);
        const h = transformElevWithSliders(rawH, minElev, maxElev, sliders);
        localH[idx] = h;
        const env = sampleMaskSmooth(lake.mask, mb, wx, wz);
        if (env >= 0.25 && h < lake.levelM) {
          rawWet[idx] = 1;
          if (env >= 0.45) {
            coreSeed[idx] = 1;
            anySeed = true;
          }
        }
      }
    }

    if (!anySeed) {
      result.push(lake);
      continue;
    }

    // Flood-fill 4-connected water from interior core cells so we never pick up unrelated outside ditches
    const mask = new Uint8Array(total);
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;
    for (let i = 0; i < total; i++) {
      if (coreSeed[i]) {
        mask[i] = 1;
        queue[tail++] = i;
      }
    }
    while (head < tail) {
      const u = queue[head++];
      const ux = u % sqGrid;
      const uz = (u / sqGrid) | 0;
      const push = (v: number) => {
        if (rawWet[v] && !mask[v]) {
          mask[v] = 1;
          queue[tail++] = v;
        }
      };
      if (ux > 0) push(u - 1);
      if (ux + 1 < sqGrid) push(u + 1);
      if (uz > 0) push(u - sqGrid);
      if (uz + 1 < sqGrid) push(u + sqGrid);
    }

    if (tail === 0) {
      result.push(lake);
      continue;
    }

    // Enforce a 1-cell dry margin around box edges before enclosed-hole analysis
    for (let i = 0; i < sqGrid; i++) {
      mask[i] = 0;
      mask[(sqGrid - 1) * sqGrid + i] = 0;
      mask[i * sqGrid] = 0;
      mask[i * sqGrid + sqGrid - 1] = 0;
    }

    // Mark exterior dry cells reachable from the bounding-box perimeter
    const extDry = new Uint8Array(total);
    head = 0;
    tail = 0;
    for (let i = 0; i < sqGrid; i++) {
      const borderIndices = [i, (sqGrid - 1) * sqGrid + i, i * sqGrid, i * sqGrid + sqGrid - 1];
      for (const bi of borderIndices) {
        if (!mask[bi] && !extDry[bi]) {
          extDry[bi] = 1;
          queue[tail++] = bi;
        }
      }
    }
    while (head < tail) {
      const u = queue[head++];
      const ux = u % sqGrid;
      const uz = (u / sqGrid) | 0;
      const pushD = (v: number) => {
        if (!mask[v] && !extDry[v]) {
          extDry[v] = 1;
          queue[tail++] = v;
        }
      };
      if (ux > 0) pushD(u - 1);
      if (ux + 1 < sqGrid) pushD(u + 1);
      if (uz > 0) pushD(u - sqGrid);
      if (uz + 1 < sqGrid) pushD(u + sqGrid);
    }

    // Fill tiny enclosed marshy dry-hole islands (no ugly 1-cell or L-shaped green pixel tufts)
    // while preserving genuine large islands and taller rocky outcrops.
    const maxHoleAreaM2 =
      lake.waterKind === 'wetlandPool' ? 520 : lake.waterKind === 'pond' ? 320 : 220;
    const maxHoleAboveM = lake.waterKind === 'wetlandPool' ? 1.5 : 1.1;
    const holeVis = new Uint8Array(total);
    const holeCellAreaM2 = localCellM * localCellM;
    for (let start = 0; start < total; start++) {
      if (mask[start] || extDry[start] || holeVis[start]) continue;
      head = 0;
      tail = 0;
      holeVis[start] = 1;
      queue[tail++] = start;
      let maxH = localH[start];
      while (head < tail) {
        const u = queue[head++];
        const ux = u % sqGrid;
        const uz = (u / sqGrid) | 0;
        const pushH = (v: number) => {
          if (!mask[v] && !extDry[v] && !holeVis[v]) {
            holeVis[v] = 1;
            if (localH[v] > maxH) maxH = localH[v];
            queue[tail++] = v;
          }
        };
        if (ux > 0) pushH(u - 1);
        if (ux + 1 < sqGrid) pushH(u + 1);
        if (uz > 0) pushH(u - sqGrid);
        if (uz + 1 < sqGrid) pushH(u + sqGrid);
      }
      if (tail * holeCellAreaM2 <= maxHoleAreaM2 && maxH <= lake.levelM + maxHoleAboveM) {
        for (let i = 0; i < tail; i++) mask[queue[i]] = 1;
      }
    }

    // Organic corner rounding on the refined mask
    const tmp = new Uint8Array(total);
    for (let pass = 0; pass < 3; pass++) {
      tmp.set(mask);
      for (let lz = 1; lz < sqGrid - 1; lz++) {
        const row = lz * sqGrid;
        for (let lx = 1; lx < sqGrid - 1; lx++) {
          const idx = row + lx;
          const ortho = mask[idx - 1] + mask[idx + 1] + mask[idx - sqGrid] + mask[idx + sqGrid];
          const diag =
            mask[idx - sqGrid - 1] +
            mask[idx - sqGrid + 1] +
            mask[idx + sqGrid - 1] +
            mask[idx + sqGrid + 1];
          const score = ortho * 2 + diag;
          if (mask[idx] === 1) {
            if (ortho <= 1 || score <= 3) tmp[idx] = 0;
          } else if (ortho === 4 && localH[idx] <= lake.levelM + maxHoleAboveM) {
            tmp[idx] = 1;
          } else if (score >= 7 && ortho >= 2 && localH[idx] < lake.levelM) {
            tmp[idx] = 1;
          }
        }
      }
      mask.set(tmp);
    }

    // Verify non-empty refined mask & rebuild compact perimeter outline
    let wetCount = 0;
    const outline: Vec2[] = [];
    for (let lz = 0; lz < sqGrid; lz++) {
      const row = lz * sqGrid;
      for (let lx = 0; lx < sqGrid; lx++) {
        const mIdx = row + lx;
        if (mask[mIdx] !== 1) continue;
        wetCount++;
        const onEdge =
          lx === 0 ||
          lz === 0 ||
          lx === sqGrid - 1 ||
          lz === sqGrid - 1 ||
          mask[mIdx - 1] === 0 ||
          mask[mIdx + 1] === 0 ||
          mask[mIdx - sqGrid] === 0 ||
          mask[mIdx + sqGrid] === 0;
        if (onEdge) {
          outline.push({
            x: minX + lx * localCellM,
            z: minZ + lz * localCellM,
          });
        }
      }
    }

    if (wetCount < 4) {
      result.push(lake);
      continue;
    }

    result.push({
      ...lake,
      outline,
      maskBounds: { minX, minZ, sizeM: boxSizeM, gridSize: sqGrid },
      mask,
    });
  }

  return result;
}
