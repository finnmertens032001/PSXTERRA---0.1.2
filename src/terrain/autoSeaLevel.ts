/**
 * Pure minimal sea-level estimator for detected oceans, seas, and large flat lakes.
 * Given DEM elevations and imagery-detected oceanMask / inlandWaterMask, finds the
 * lowest water-level offset (0.5 m steps) whose submerged footprint best matches the
 * real-life water body without flooding inland terrain or creating fake river shapes.
 * ZERO Three.js or DOM imports.
 */

import type { SuggestedSeaLevel } from './mapTypes';

export interface SuggestedSeaLevelInput {
  heights: Float32Array;
  gridSize: number;
  minElev: number;
  maxElev: number;
  oceanMask?: Uint8Array;
  inlandWaterMask?: Uint8Array;
  maskSize: number;
}

const MIN_OCEAN_COVERAGE = 0.008;
const MIN_LAKE_COVERAGE = 0.018;
const MAX_LAKE_SPREAD_M = 6.5;

function percentileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1))));
  return sorted[idx];
}

function sampleMaskNearest(mask: Uint8Array, maskSize: number, gx: number, gz: number, gridSize: number): number {
  const mx = Math.max(0, Math.min(maskSize - 1, Math.round((gx / Math.max(1, gridSize - 1)) * (maskSize - 1))));
  const mz = Math.max(0, Math.min(maskSize - 1, Math.round((gz / Math.max(1, gridSize - 1)) * (maskSize - 1))));
  return mask[mz * maskSize + mx] === 1 ? 1 : 0;
}

function extractLargestFlatLakeMask(
  inlandMask: Uint8Array,
  heights: Float32Array,
  gridSize: number,
  maskSize: number,
  minElev: number,
  maxElev: number,
): { mask: Uint8Array; coverage: number } | null {
  const total = gridSize * gridSize;
  const water = new Uint8Array(total);
  for (let z = 0; z < gridSize; z++) {
    const row = z * gridSize;
    for (let x = 0; x < gridSize; x++) {
      water[row + x] = sampleMaskNearest(inlandMask, maskSize, x, z, gridSize);
    }
  }

  const visited = new Uint8Array(total);
  const q = new Int32Array(total);
  const span = Math.max(1, maxElev - minElev);
  const maxAllowedElev = minElev + Math.min(28, Math.max(12, span * 0.38));

  let bestCount = 0;
  let bestComp: number[] | null = null;
  let bestMed = 0;

  for (let start = 0; start < total; start++) {
    if (water[start] !== 1 || visited[start]) continue;
    let head = 0;
    let tail = 0;
    visited[start] = 1;
    q[tail++] = start;
    while (head < tail) {
      const idx = q[head++];
      const x = idx % gridSize;
      const z = (idx / gridSize) | 0;
      if (x > 0 && water[idx - 1] === 1 && !visited[idx - 1]) {
        visited[idx - 1] = 1;
        q[tail++] = idx - 1;
      }
      if (x + 1 < gridSize && water[idx + 1] === 1 && !visited[idx + 1]) {
        visited[idx + 1] = 1;
        q[tail++] = idx + 1;
      }
      if (z > 0 && water[idx - gridSize] === 1 && !visited[idx - gridSize]) {
        visited[idx - gridSize] = 1;
        q[tail++] = idx - gridSize;
      }
      if (z + 1 < gridSize && water[idx + gridSize] === 1 && !visited[idx + gridSize]) {
        visited[idx + gridSize] = 1;
        q[tail++] = idx + gridSize;
      }
    }
    const cov = tail / total;
    if (cov < MIN_LAKE_COVERAGE) continue;

    // Sample component elevations to verify it is a flat low lake basin (never mountain shadow)
    const stride = Math.max(1, Math.floor(tail / 512));
    const vals: number[] = [];
    for (let k = 0; k < tail; k += stride) vals.push(heights[q[k]]);
    vals.sort((a, b) => a - b);
    const p15 = percentileSorted(vals, 0.15);
    const p50 = percentileSorted(vals, 0.5);
    const p85 = percentileSorted(vals, 0.85);
    if (p85 - p15 > MAX_LAKE_SPREAD_M) continue;
    if (p50 > maxAllowedElev) continue;

    if (tail > bestCount) {
      bestCount = tail;
      bestMed = p50;
      bestComp = Array.from(q.subarray(0, tail));
    }
  }

  if (!bestComp) return null;

  // Include secondary lake pixels at the same basin elevation (within ±3.5 m) so split bays/arms match closely
  const out = new Uint8Array(total);
  let outCount = 0;
  for (let i = 0; i < bestComp.length; i++) {
    out[bestComp[i]] = 1;
    outCount++;
  }
  for (let i = 0; i < total; i++) {
    if (water[i] === 1 && out[i] === 0 && Math.abs(heights[i] - bestMed) <= 3.5) {
      out[i] = 1;
      outCount++;
    }
  }
  return { mask: out, coverage: outCount / total };
}

/**
 * Computes the smallest realistic sea-level offset needed to reveal a detected
 * ocean, sea, or large flat lake, or returns null for dry/inland maps.
 */
export function computeSuggestedSeaLevel(input: SuggestedSeaLevelInput): SuggestedSeaLevel | null {
  const { heights, gridSize, minElev, maxElev, oceanMask, inlandWaterMask, maskSize } = input;
  const total = gridSize * gridSize;
  if (total < 16 || heights.length < total || maskSize < 2) return null;

  let kind: 'ocean' | 'lake' | null = null;
  let targetMask: Uint8Array | null = null;
  let coverage = 0;

  // 1) Prefer confirmed edge-connected ocean / sea
  if (oceanMask && oceanMask.length >= maskSize * maskSize) {
    let oc = 0;
    const m = new Uint8Array(total);
    for (let z = 0; z < gridSize; z++) {
      const row = z * gridSize;
      for (let x = 0; x < gridSize; x++) {
        if (sampleMaskNearest(oceanMask, maskSize, x, z, gridSize) === 1) {
          m[row + x] = 1;
          oc++;
        }
      }
    }
    const cov = oc / total;
    if (cov >= MIN_OCEAN_COVERAGE) {
      kind = 'ocean';
      targetMask = m;
      coverage = cov;
    }
  }

  // 2) Otherwise detect a large flat inland lake (e.g. Lake Balaton)
  if (!targetMask && inlandWaterMask && inlandWaterMask.length >= maskSize * maskSize) {
    const lake = extractLargestFlatLakeMask(inlandWaterMask, heights, gridSize, maskSize, minElev, maxElev);
    if (lake) {
      kind = 'lake';
      targetMask = lake.mask;
      coverage = lake.coverage;
    }
  }

  if (!targetMask || !kind) return null;

  const waterVals: number[] = [];
  const strideW = Math.max(1, Math.floor((coverage * total) / 1024));
  let seenW = 0;
  for (let i = 0; i < total; i++) {
    if (targetMask[i] === 1) {
      if (seenW % strideW === 0) waterVals.push(heights[i]);
      seenW++;
    }
  }
  if (waterVals.length < 4) return null;
  waterVals.sort((a, b) => a - b);
  const p25 = percentileSorted(waterVals, 0.25);
  const p50 = percentileSorted(waterVals, 0.5);
  const p75 = percentileSorted(waterVals, 0.75);
  const p90 = percentileSorted(waterVals, 0.9);

  // Guard against raising water level higher than needed on steep mountain maps
  const span = Math.max(1, maxElev - minElev);
  const maxOffsetM = Math.min(40, Math.max(8, span * 0.45));
  const loElev = Math.max(minElev + 0.5, p25 + 0.25);
  const hiElev = Math.min(minElev + maxOffsetM, Math.max(loElev + 1.0, Math.min(p90 + 1.5, p50 + 5.0)));

  // Sample grid uniformly for fast (<1 ms) IoU shoreline optimization
  const sampleStep = Math.max(1, Math.floor(Math.sqrt(total / 8192)));
  const sH: number[] = [];
  const sW: number[] = [];
  let sWaterTotal = 0;
  for (let z = 0; z < gridSize; z += sampleStep) {
    const row = z * gridSize;
    for (let x = 0; x < gridSize; x += sampleStep) {
      const idx = row + x;
      const w = targetMask[idx];
      sH.push(heights[idx]);
      sW.push(w);
      if (w === 1) sWaterTotal++;
    }
  }
  if (sWaterTotal < 4) return null;

  const evalLevel = (lv: number): { score: number; recall: number } => {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (let i = 0; i < sH.length; i++) {
      const wet = sH[i] < lv;
      if (sW[i] === 1) {
        if (wet) tp++;
        else fn++;
      } else if (wet) {
        fp++;
      }
    }
    const recall = tp / Math.max(1, sWaterTotal);
    const score = tp / Math.max(1, tp + fn + fp * 1.15);
    return { score, recall };
  };

  let bestLv = Math.max(minElev + 0.5, p75 + 0.5);
  let bestScore = -1;
  let fallbackLv = bestLv;
  let fallbackScore = -1;

  for (let lv = loElev; lv <= hiElev + 1e-6; lv += 0.25) {
    const { score, recall } = evalLevel(lv);
    if (score > fallbackScore + 0.002) {
      fallbackScore = score;
      fallbackLv = lv;
    }
    // Prefer the lowest candidate that reliably shows the ocean/lake (>= 55% recall)
    if (recall >= 0.55 && score > bestScore + 0.01) {
      bestScore = score;
      bestLv = lv;
    }
  }

  const chosenLv = bestScore >= 0 ? bestLv : fallbackLv;
  const rawOffset = Math.max(0.5, Math.min(maxOffsetM, chosenLv - minElev));
  // Round to crisp 0.5 m steps so the slider matches exact real shoreline without overshooting
  const offsetM = Math.max(0.5, Math.round(rawOffset * 2) / 2);
  return {
    enabled: true,
    offsetM,
    levelM: minElev + offsetM,
    kind,
    coverage,
  };
}
