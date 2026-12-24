/**
 * Exact sub-cell analytic river SDF combined with mask-based EDT lake/pond/sea SDF via min().
 * - Rivers NEVER pass through a binary mask before distance computation, so narrow creeks
 *   never turn into disconnected blobs even on coarse preview grids.
 * - Lakes, ponds, and sea level remain mask-based with exact Felzenszwalb-Huttenlocher EDT.
 * - Enforces a minimum visible width (default 8 m; preview passes >= 1.5 grid cells).
 * ZERO Three.js or DOM imports.
 */

import { clamp, lerp } from '../core/math';
import type { ComputedLakeMesh, MapRiverPath, Vec2 } from './mapTypes';

export const WATER_SDF_INF = 1e12;
const INF = WATER_SDF_INF;

/** 1D squared Euclidean distance transform (Felzenszwalb & Huttenlocher). */
function edt1d(
  f: Float32Array,
  d: Float32Array,
  v: Int32Array,
  z: Float32Array,
  n: number,
): void {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const dx = q - v[k];
    d[q] = dx * dx + f[v[k]];
  }
}

/** Exact 2D Euclidean distance transform over binary target mask (target==targetVal -> dist 0). */
export function computeEdt2d(
  binary: Uint8Array,
  targetVal: number,
  size: number,
  outDistCells: Float32Array,
): void {
  const f = new Float32Array(size);
  const d = new Float32Array(size);
  const v = new Int32Array(size);
  const z = new Float32Array(size + 1);
  const tmp = new Float32Array(size * size);

  for (let x = 0; x < size; x++) {
    for (let y = 0; y < size; y++) {
      f[y] = binary[y * size + x] === targetVal ? 0 : INF;
    }
    edt1d(f, d, v, z, size);
    for (let y = 0; y < size; y++) tmp[y * size + x] = d[y];
  }
  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) f[x] = tmp[row + x];
    edt1d(f, d, v, z, size);
    for (let x = 0; x < size; x++) outDistCells[row + x] = Math.sqrt(d[x]);
  }
}

export function pointInPoly(px: number, pz: number, poly: ReadonlyArray<Vec2>): boolean {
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

/** Exact polygon containment + Euclidean distance to nearest polygon edge (metres). */
export function pointInPolyWithDist(
  px: number,
  pz: number,
  poly: ReadonlyArray<Vec2>,
): { inside: boolean; edgeDist: number } {
  let inside = false;
  let bestSq = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j];
    const b = poly[i];
    if ((b.z > pz) !== (a.z > pz) && px < ((a.x - b.x) * (pz - b.z)) / (a.z - b.z + 1e-9) + b.x) {
      inside = !inside;
    }
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const lenSq = dx * dx + dz * dz;
    const t = lenSq > 1e-8 ? clamp(((px - a.x) * dx + (pz - a.z) * dz) / lenSq, 0, 1) : 0;
    const ex = px - (a.x + dx * t);
    const ez = pz - (a.z + dz * t);
    const dSq = ex * ex + ez * ez;
    if (dSq < bestSq) bestSq = dSq;
  }
  return { inside, edgeDist: Math.sqrt(bestSq) };
}

/** Bilinearly samples a binary fillLake mask in [0, 1] strictly inside maskBounds. */
export function sampleMaskBilinear(
  mask: Uint8Array,
  mb: { minX: number; minZ: number; sizeM: number; gridSize: number },
  wx: number,
  wz: number,
): number {
  const g = mb.gridSize;
  if (g <= 1 || mb.sizeM <= 0) return 0;
  const fx = ((wx - mb.minX) / mb.sizeM) * (g - 1);
  const fz = ((wz - mb.minZ) / mb.sizeM) * (g - 1);
  if (fx < 0 || fz < 0 || fx > g - 1 || fz > g - 1) return 0;
  const x0 = Math.min(g - 2, Math.floor(fx));
  const z0 = Math.min(g - 2, Math.floor(fz));
  const tx = fx - x0;
  const tz = czClamp(fz - z0);
  const r0 = z0 * g;
  const r1 = r0 + g;
  const a = lerp(mask[r0 + x0], mask[r0 + x0 + 1], tx);
  const b = lerp(mask[r1 + x0], mask[r1 + x0 + 1], tx);
  return lerp(a, b, tz);
}

/**
 * Smooth C2-continuous uniform cubic B-spline interpolation over a binary fillLake mask.
 * Non-negative weights summing to 1 eliminate overshoot/ringing while rounding coarse
 * grid staircases, protruding 1-cell spikes, and 1-cell dry holes organically.
 */
export function sampleMaskSmooth(
  mask: Uint8Array,
  mb: { minX: number; minZ: number; sizeM: number; gridSize: number },
  wx: number,
  wz: number,
): number {
  const g = mb.gridSize;
  if (g <= 1 || mb.sizeM <= 0) return 0;
  const fx = ((wx - mb.minX) / mb.sizeM) * (g - 1);
  const fz = ((wz - mb.minZ) / mb.sizeM) * (g - 1);
  if (fx < 0 || fz < 0 || fx > g - 1 || fz > g - 1) return 0;

  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const tx = fx - ix;
  const tz = fz - iz;
  const tx2 = tx * tx;
  const tx3 = tx2 * tx;
  const itx = 1 - tx;
  const wx0 = (itx * itx * itx) / 6;
  const wx1 = (3 * tx3 - 6 * tx2 + 4) / 6;
  const wx2 = (-3 * tx3 + 3 * tx2 + 3 * tx + 1) / 6;
  const wx3 = tx3 / 6;

  const tz2 = tz * tz;
  const tz3 = tz2 * tz;
  const itz = 1 - tz;
  const wz0 = (itz * itz * itz) / 6;
  const wz1 = (3 * tz3 - 6 * tz2 + 4) / 6;
  const wz2 = (-3 * tz3 + 3 * tz2 + 3 * tz + 1) / 6;
  const wz3 = tz3 / 6;

  const gm1 = g - 1;
  const x0 = ix - 1 < 0 ? 0 : ix - 1;
  const x1 = ix > gm1 ? gm1 : ix;
  const x2 = ix + 1 > gm1 ? gm1 : ix + 1;
  const x3 = ix + 2 > gm1 ? gm1 : ix + 2;

  const z0 = iz - 1 < 0 ? 0 : iz - 1;
  const z1 = iz > gm1 ? gm1 : iz;
  const z2 = iz + 1 > gm1 ? gm1 : iz + 1;
  const z3 = iz + 2 > gm1 ? gm1 : iz + 2;

  const r0 = z0 * g;
  const r1 = z1 * g;
  const r2 = z2 * g;
  const r3 = z3 * g;

  const s0 = mask[r0 + x0] * wx0 + mask[r0 + x1] * wx1 + mask[r0 + x2] * wx2 + mask[r0 + x3] * wx3;
  const s1 = mask[r1 + x0] * wx0 + mask[r1 + x1] * wx1 + mask[r1 + x2] * wx2 + mask[r1 + x3] * wx3;
  const s2 = mask[r2 + x0] * wx0 + mask[r2 + x1] * wx1 + mask[r2 + x2] * wx2 + mask[r2 + x3] * wx3;
  const s3 = mask[r3 + x0] * wx0 + mask[r3 + x1] * wx1 + mask[r3 + x2] * wx2 + mask[r3 + x3] * wx3;

  return s0 * wz0 + s1 * wz1 + s2 * wz2 + s3 * wz3;
}

function czClamp(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Single authoritative fillLake mask membership test shared by terrain carving,
 * bank shaping, unified water SDF, sparse water tiles, and 2D editor picking so
 * carving and smooth water rendering NEVER disagree on which cells are wet.
 */
export function isPointInLakeMask(
  mask: Uint8Array,
  mb: { minX: number; minZ: number; sizeM: number; gridSize: number },
  wx: number,
  wz: number,
): boolean {
  return sampleMaskSmooth(mask, mb, wx, wz) >= 0.5;
}

/**
 * Converts exact 2D binary Euclidean distance transforms into a monotonic signed
 * distance field (metres): < 0 inside water, > 0 on land, clamped optionally to
 * [-maxAbsM, +maxAbsM] so padded tile EDTs are mathematically identical across seams.
 * When `lakeCov` (`[0, 1]`, or `< 0` for unset) and `gridWidth` are provided, shoreline
 * ring cells use gradient-normalized sub-cell offset so curved ponds, lakes, wetland pools,
 * and coastal beaches have silky sub-meter contours instead of grid staircases.
 */
export function applySubCellLakeEdt(
  lakeMask: Uint8Array,
  lakeCov: Float32Array | null | undefined,
  distToWater: Float32Array,
  distToLand: Float32Array,
  spacingM: number,
  outSdf: Float32Array,
  total: number,
  maxAbsM = Infinity,
  gridWidth = 0,
): void {
  const useClamp = Number.isFinite(maxAbsM) && maxAbsM > 0;
  const useCov = !!lakeCov && gridWidth > 2 && lakeCov.length >= total;
  const gridHeight = useCov ? (total / gridWidth) | 0 : 0;

  for (let i = 0; i < total; i++) {
    const inside = lakeMask[i] === 1;
    let d = inside
      ? -(distToLand[i] - 0.5) * spacingM
      : (distToWater[i] - 0.5) * spacingM;

    if (useCov && (inside ? distToLand[i] <= 1.01 : distToWater[i] <= 1.01)) {
      const c = lakeCov[i];
      if (c >= 0) {
        const x = i % gridWidth;
        const z = (i / gridWidth) | 0;
        if (x > 0 && x + 1 < gridWidth && z > 0 && z + 1 < gridHeight) {
          const cL = lakeCov[i - 1] >= 0 ? lakeCov[i - 1] : 0;
          const cR = lakeCov[i + 1] >= 0 ? lakeCov[i + 1] : 0;
          const cU = lakeCov[i - gridWidth] >= 0 ? lakeCov[i - gridWidth] : 0;
          const cD = lakeCov[i + gridWidth] >= 0 ? lakeCov[i + gridWidth] : 0;
          const grad = Math.hypot((cR - cL) * 0.5, (cD - cU) * 0.5);
          if (grad > 1e-4) {
            const rawCells = (0.5 - c) / grad;
            const subCells = inside ? clamp(rawCells, -0.98, -0.02) : clamp(rawCells, 0.02, 0.98);
            d = subCells * spacingM;
          }
        }
      }
    }

    if (useClamp) {
      if (d < -maxAbsM) d = -maxAbsM;
      else if (d > maxAbsM) d = maxAbsM;
    }
    outSdf[i] = d;
  }
}

/**
 * Smoothly combines analytic river SDF/level with mask-based lake/sea SDF/level.
 * Eliminates abrupt vertical steps at river mouths while keeping open lakes and
 * seas flat at their exact target elevation.
 */
/**
 * Propagates valid lake/pond/sea levels outward across a dry margin `0 < ld <= maxReachM`
 * via BFS from wet mask boundary cells. Ensures `combineRiverAndLakeFields` NEVER sees
 * `lakeLevel` abruptly switch from finite to NaN at `ld = 0` (eliminating vertical water walls
 * along binary lake mask edges).
 */
export function propagateLakeLevelMargin(
  lakeLevel: Float32Array,
  lakeSdf: Float32Array,
  lakeIsSea: Uint8Array | null,
  nx: number,
  nz: number,
  maxReachM: number,
  queueBuf?: Int32Array,
  visBuf?: Uint8Array,
): void {
  if (maxReachM <= 0) return;
  const total = nx * nz;
  const queue = queueBuf && queueBuf.length >= total ? queueBuf : new Int32Array(total);
  const visited = visBuf && visBuf.length >= total ? visBuf : new Uint8Array(total);
  visited.fill(0, 0, total);

  let head = 0;
  let tail = 0;
  for (let z = 0; z < nz; z++) {
    const row = z * nx;
    for (let x = 0; x < nx; x++) {
      const idx = row + x;
      if (!Number.isFinite(lakeLevel[idx])) continue;
      visited[idx] = 1;
      if (
        (x > 0 && !Number.isFinite(lakeLevel[idx - 1])) ||
        (x + 1 < nx && !Number.isFinite(lakeLevel[idx + 1])) ||
        (z > 0 && !Number.isFinite(lakeLevel[idx - nx])) ||
        (z + 1 < nz && !Number.isFinite(lakeLevel[idx + nx]))
      ) {
        queue[tail++] = idx;
      }
    }
  }
  if (tail === 0) return;

  while (head < tail) {
    const u = queue[head++];
    const ux = u % nx;
    const uz = (u / nx) | 0;
    const lv = lakeLevel[u];
    const isSea = lakeIsSea !== null ? lakeIsSea[u] : 0;
    const push = (v: number) => {
      if (visited[v] || lakeSdf[v] > maxReachM) return;
      visited[v] = 1;
      lakeLevel[v] = lv;
      if (lakeIsSea !== null) lakeIsSea[v] = isSea;
      queue[tail++] = v;
    };
    if (ux > 0) push(u - 1);
    if (ux + 1 < nx) push(u + 1);
    if (uz > 0) push(u - nx);
    if (uz + 1 < nz) push(u + nx);
  }
}

/**
 * Smoothly combines analytic river SDF/level with mask-based lake/sea SDF/level.
 * Expects `lakeLevel` to already be propagated past `ld = 0` up to `blendOutM` via
 * `propagateLakeLevelMargin` so blending is strictly C1-continuous with zero cliff jumps.
 */
export function combineRiverAndLakeFields(
  riverSdf: Float32Array,
  riverLevel: Float32Array,
  lakeSdf: Float32Array,
  lakeLevel: Float32Array,
  lakeIsSea: Uint8Array | null,
  outSdf: Float32Array,
  outLevel: Float32Array,
  total: number,
  blendInM = 28,
  blendOutM = 24,
  outSpeed?: Float32Array,
  lakeSpeed?: Float32Array,
): void {
  const smoothstep = (e0: number, e1: number, x: number) => {
    const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };
  for (let i = 0; i < total; i++) {
    const rd = riverSdf[i];
    const ld = lakeSdf[i];
    outSdf[i] = rd < ld ? rd : ld;

    const rLv = riverLevel[i];
    const lLv = lakeLevel[i];
    const hasR = Number.isFinite(rLv);
    const hasL = Number.isFinite(lLv);

    if (hasR && hasL) {
      const isSea = lakeIsSea !== null && lakeIsSea[i] === 1;
      // Inside open lake/sea away from river channel: pin strictly to flat lake/sea level
      if (ld <= -blendInM) {
        outLevel[i] = lLv;
      } else if (ld >= blendOutM) {
        outLevel[i] = rLv;
      } else {
        // Strictly continuous blend across [-blendInM, +blendOutM] with NO branch flip at ld=0.
        // Sea mouths never dip below sea level across the entire blend band.
        const effR = isSea ? Math.max(rLv, lLv) : rLv;
        const t = smoothstep(-blendInM, blendOutM, ld);
        outLevel[i] = lerp(lLv, effR, t);
      }
      if (outSpeed && lakeSpeed && ld < rd && lakeSpeed[i] > outSpeed[i]) {
        outSpeed[i] = lakeSpeed[i];
      }
    } else if (hasL) {
      outLevel[i] = lLv;
      if (outSpeed && lakeSpeed && lakeSpeed[i] > outSpeed[i]) {
        outSpeed[i] = lakeSpeed[i];
      }
    } else if (hasR) {
      outLevel[i] = rLv;
    } else {
      outLevel[i] = NaN;
    }
  }
}

export interface UnifiedWaterField {
  size: number;
  sizeM: number;
  spacingM: number;
  /** Signed distance in metres: <0 inside water, 0 shoreline, >0 land. */
  sdf: Float32Array;
  /** Smooth water surface elevation across water + shore margin. */
  level: Float32Array;
  /** Target river/water depth (metres) used for gentle bed carving. */
  depth: Float32Array;
  /** Flow speed (m/s proxy) for bank material selection. */
  speed: Float32Array;
  /** Local bend depth bias (-1..+1, positive = deeper outer bend). */
  bendBias: Float32Array;
  /** Reference half-width of the controlling water feature for valley/bank scaling. */
  halfWidth: Float32Array;
  /** Terrain binary mask inside any water body (1 = water). */
  waterMask: Uint8Array;
}

/**
 * Evaluates exact analytic capsule river SDF & water levels onto an arbitrary rectangular grid
 * `[minX, minX + spanX] x [minZ, minZ + spanZ]`. Never rasterizes rivers to a binary mask.
 */
export function evaluateRiverAnalyticSdf(
  rivers: ReadonlyArray<MapRiverPath>,
  minX: number,
  minZ: number,
  spanX: number,
  spanZ: number,
  nx: number,
  nz: number,
  minWidthM: number,
  outSdf: Float32Array,
  outLevel: Float32Array,
  outDepth?: Float32Array,
  outSpeed?: Float32Array,
  outBendBias?: Float32Array,
  outHalfWidth?: Float32Array,
  levelPadM?: number,
  smoothPasses = 10,
): boolean {
  const stepX = spanX / Math.max(1, nx - 1);
  const stepZ = spanZ / Math.max(1, nz - 1);
  const spacing = Math.max(stepX, stepZ);
  const pad = levelPadM ?? Math.max(spacing * 2.5, 16);
  const maxXBound = minX + spanX;
  const maxZBound = minZ + spanZ;
  const minHalfW = Math.max(0.5, minWidthM * 0.5);
  const smoothstep = (e0: number, e1: number, x: number) => {
    const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };

  let touched = false;
  outSdf.fill(INF);
  outLevel.fill(NaN);
  const total = nx * nz;
  const blendWSum = new Float32Array(total);
  const blendYSum = new Float32Array(total);
  const dryMinSd = new Float32Array(total).fill(INF);
  const dryWSum = new Float32Array(total);
  const dryYSum = new Float32Array(total);
  const bestEff = new Float32Array(total).fill(INF);

  for (let ri = 0; ri < rivers.length; ri++) {
    const pts = rivers[ri].points;
    for (let si = 0; si < pts.length - 1; si++) {
      const a = pts[si];
      const b = pts[si + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const segLenSq = dx * dx + dz * dz;
      if (segLenSq < 1e-4) continue;
      const segLen = Math.sqrt(segLenSq);
      const normX = -dz / segLen; // left normal
      const normZ = dx / segLen;

      const maxHalfW = Math.max(a.widthM * 0.5, b.widthM * 0.5, minHalfW);
      const maxFadeR = Math.min(28, Math.max(8, maxHalfW * 0.45));
      const rBound = maxHalfW + Math.max(pad, maxFadeR);
      const segMinX = Math.min(a.x, b.x) - rBound;
      const segMaxX = Math.max(a.x, b.x) + rBound;
      const segMinZ = Math.min(a.z, b.z) - rBound;
      const segMaxZ = Math.max(a.z, b.z) + rBound;
      if (segMaxX < minX || segMinX > maxXBound || segMaxZ < minZ || segMinZ > maxZBound) continue;

      const ix0 = Math.max(0, Math.floor((segMinX - minX) / stepX));
      const ix1 = Math.min(nx - 1, Math.ceil((segMaxX - minX) / stepX));
      const iz0 = Math.max(0, Math.floor((segMinZ - minZ) / stepZ));
      const iz1 = Math.min(nz - 1, Math.ceil((segMaxZ - minZ) / stepZ));

      const ka = a.curvature ?? 0;
      const kb = b.curvature ?? 0;

      for (let iz = iz0; iz <= iz1; iz++) {
        const wz = minZ + iz * stepZ;
        const row = iz * nx;
        for (let ix = ix0; ix <= ix1; ix++) {
          const wx = minX + ix * stepX;
          const rawT = ((wx - a.x) * dx + (wz - a.z) * dz) / segLenSq;
          const t = clamp(rawT, 0, 1);
          const px = a.x + dx * t;
          const pz = a.z + dz * t;
          const ox = wx - px;
          const oz = wz - pz;
          const dist = Math.hypot(ox, oz);
          const hw = Math.max(minHalfW, lerp(a.widthM, b.widthM, t) * 0.5);
          const sd = dist - hw;
          const fadeR = Math.min(28, Math.max(8, hw * 0.45));
          if (sd > Math.max(pad, fadeR)) continue;

          const idx = row + ix;
          const surfY = lerp(a.y, b.y, t);

          // Exact silhouette SDF stays min(dist - hw) so junctions never pinch or gap
          if (sd < outSdf[idx]) outSdf[idx] = sd;
          if (sd <= 0) touched = true;

          // Smooth bank-fade & width-scaled rational endcap decay so overlapping reaches
          // at bends & confluences blend seamlessly on both narrow creeks and 400-2000 m rivers.
          const beyond = rawT < 0 ? -rawT * segLen : rawT > 1 ? (rawT - 1) * segLen : 0;
          const effDist = dist + beyond * 4.0;
          const endcapDecay = 1 / clamp(3.0 + hw * 0.08, 3.0, 18.0);
          const endcapW = 1 / Math.pow(1.0 + beyond * endcapDecay, 4);
          const distW = 1 / Math.pow(1.0 + dist * 0.02, 2);
          const invW = endcapW * distW;

          if (sd <= fadeR) {
            const sdFade = sd <= 0 ? 1.0 : 1.0 - smoothstep(0, fadeR, sd);
            const w = sdFade * invW;
            blendWSum[idx] += w;
            blendYSum[idx] += w * surfY;
          }

          if (sd > 0 && sd <= pad) {
            if (sd < dryMinSd[idx] - 8) {
              dryMinSd[idx] = sd;
              dryWSum[idx] = invW;
              dryYSum[idx] = invW * surfY;
            } else if (sd <= dryMinSd[idx] + 8) {
              if (sd < dryMinSd[idx]) dryMinSd[idx] = sd;
              dryWSum[idx] += invW;
              dryYSum[idx] += invW * surfY;
            }
          }

          if (sd <= pad && effDist < bestEff[idx]) {
            bestEff[idx] = effDist;
            if (outDepth) outDepth[idx] = lerp(a.depthM, b.depthM, t);
            if (outSpeed) outSpeed[idx] = lerp(a.speed, b.speed, t);
            if (outHalfWidth) outHalfWidth[idx] = hw;
            if (outBendBias) {
              const k = lerp(ka, kb, t);
              const signedSide = (ox * normX + oz * normZ) / Math.max(1, hw);
              outBendBias[idx] = clamp(-k * hw * 2.8 * signedSide, -0.45, 0.55);
            }
          }
        }
      }
    }
  }

  for (let i = 0; i < total; i++) {
    if (blendWSum[i] > 0) {
      outLevel[i] = blendYSum[i] / blendWSum[i];
    } else if (outSdf[i] <= pad && dryWSum[i] > 0) {
      outLevel[i] = dryYSum[i] / dryWSum[i];
    }
  }

  // Smooth connected wet surface cells (eliminates any crease at bends/confluences
  // while never bridging across dry land between separate rivers).
  if (touched && smoothPasses > 0) {
    const smoothLim = Math.max(4.0, spacing * 1.1);
    const buf = new Float32Array(total);
    for (let pass = 0; pass < smoothPasses; pass++) {
      buf.set(outLevel);
      for (let iz = 1; iz < nz - 1; iz++) {
        const row = iz * nx;
        for (let ix = 1; ix < nx - 1; ix++) {
          const i = row + ix;
          if (outSdf[i] > smoothLim) continue;
          const cur = outLevel[i];
          if (Number.isNaN(cur)) continue;
          let sum = 0;
          let cnt = 0;
          const nL = i - 1;
          const nR = i + 1;
          const nU = i - nx;
          const nD = i + nx;
          if (outSdf[nL] <= smoothLim && !Number.isNaN(outLevel[nL])) { sum += outLevel[nL]; cnt++; }
          if (outSdf[nR] <= smoothLim && !Number.isNaN(outLevel[nR])) { sum += outLevel[nR]; cnt++; }
          if (outSdf[nU] <= smoothLim && !Number.isNaN(outLevel[nU])) { sum += outLevel[nU]; cnt++; }
          if (outSdf[nD] <= smoothLim && !Number.isNaN(outLevel[nD])) { sum += outLevel[nD]; cnt++; }
          if (cnt > 0) buf[i] = (cur + sum) / (cnt + 1);
        }
      }
      outLevel.set(buf);
    }
  }

  return touched;
}

/**
 * Builds one unified Water SDF & level grid combining:
 * - Direct analytic sub-cell SDF for ALL rivers (never binarized -> continuous creeks!)
 * - Mask-based EDT SDF for filled lakes, drawn ponds, and optional sea level
 * Combined via min(riverSdf, lakeSdf).
 */
export function buildUnifiedWaterField(
  rivers: ReadonlyArray<MapRiverPath>,
  lakes: ReadonlyArray<ComputedLakeMesh>,
  heights: Float32Array,
  heightGridSize: number,
  sizeM: number,
  sdfSize: number,
  seaLevelY: number | null,
  minWidthM = 8,
  oceanMask?: Uint8Array,
  oceanMaskSize = 0,
  oceanLevelY: number | null = null,
): UnifiedWaterField {
  const n = sdfSize;
  const total = n * n;
  const half = sizeM * 0.5;
  const spacingM = sizeM / Math.max(1, n - 1);

  const riverSdf = new Float32Array(total);
  const riverLevel = new Float32Array(total);
  const depth = new Float32Array(total);
  const speed = new Float32Array(total);
  const bendBias = new Float32Array(total);
  const halfWidth = new Float32Array(total);

  // 1. Direct analytic capsule SDF for rivers (zero binary-mask blobbing!)
  const hasRivers = evaluateRiverAnalyticSdf(
    rivers,
    -half,
    -half,
    sizeM,
    sizeM,
    n,
    n,
    minWidthM,
    riverSdf,
    riverLevel,
    depth,
    speed,
    bendBias,
    halfWidth,
    Math.max(spacingM * 2.5, minWidthM * 1.2 + 8),
  );

  // 2. Mask-based EDT with continuous sub-cell coverage for lakes, ponds, and sea level
  //    (matches markAndCarveLakeBeds 1:1 via sampleMaskSmooth >= 0.5)
  const lakeMask = new Uint8Array(total);
  const lakeCov = new Float32Array(total).fill(-1);
  const lakeIsSea = new Uint8Array(total);
  const lakeLevel = new Float32Array(total).fill(NaN);
  const lakeSpeed = new Float32Array(total);

  for (const lake of lakes) {
    const lv = lake.levelM;
    if (lake.type === 'fillLake' && lake.mask && lake.maskBounds) {
      const mb = lake.maskBounds;
      const cellM = mb.sizeM / Math.max(1, mb.gridSize - 1);
      const ix0 = Math.max(0, Math.floor(((mb.minX - cellM + half) / sizeM) * (n - 1)) - 1);
      const ix1 = Math.min(n - 1, Math.ceil(((mb.minX + mb.sizeM + cellM + half) / sizeM) * (n - 1)) + 1);
      const iz0 = Math.max(0, Math.floor(((mb.minZ - cellM + half) / sizeM) * (n - 1)) - 1);
      const iz1 = Math.min(n - 1, Math.ceil(((mb.minZ + mb.sizeM + cellM + half) / sizeM) * (n - 1)) + 1);
      for (let iz = iz0; iz <= iz1; iz++) {
        const wz = -half + iz * spacingM;
        const row = iz * n;
        for (let ix = ix0; ix <= ix1; ix++) {
          const wx = -half + ix * spacingM;
          const c = sampleMaskSmooth(lake.mask, mb, wx, wz);
          const idx = row + ix;
          if (c > lakeCov[idx]) lakeCov[idx] = c;
          if (c < 0.5) continue;
          lakeMask[idx] = 1;
          if (Number.isNaN(lakeLevel[idx]) || lv > lakeLevel[idx]) {
            lakeLevel[idx] = lv;
            lakeSpeed[idx] = 0.2;
          }
          halfWidth[idx] = Math.max(halfWidth[idx], 40);
        }
      }
    } else if (lake.type === 'pond' && lake.outline.length >= 3) {
      let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity;
      for (const p of lake.outline) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.z < minZ) minZ = p.z;
        if (p.z > maxZ) maxZ = p.z;
      }
      const padM = spacingM * 2;
      const ix0 = Math.max(0, Math.floor(((minX - padM + half) / sizeM) * (n - 1)) - 1);
      const ix1 = Math.min(n - 1, Math.ceil(((maxX + padM + half) / sizeM) * (n - 1)) + 1);
      const iz0 = Math.max(0, Math.floor(((minZ - padM + half) / sizeM) * (n - 1)) - 1);
      const iz1 = Math.min(n - 1, Math.ceil(((maxZ + padM + half) / sizeM) * (n - 1)) + 1);
      const invBand = 1 / Math.max(1e-3, spacingM * 2);
      for (let iz = iz0; iz <= iz1; iz++) {
        const wz = -half + iz * spacingM;
        const row = iz * n;
        for (let ix = ix0; ix <= ix1; ix++) {
          const wx = -half + ix * spacingM;
          const pd = pointInPolyWithDist(wx, wz, lake.outline);
          const idx = row + ix;
          if (pd.inside || pd.edgeDist <= spacingM * 2) {
            const sd = pd.inside ? -pd.edgeDist : pd.edgeDist;
            const cPoly = pd.inside
              ? clamp(0.5 - sd * invBand, 0.5, 1)
              : clamp(0.5 - sd * invBand, 0, 0.499);
            if (cPoly > lakeCov[idx]) lakeCov[idx] = cPoly;
          }
          if (pd.inside) {
            lakeMask[idx] = 1;
            if (Number.isNaN(lakeLevel[idx]) || lv > lakeLevel[idx]) {
              lakeLevel[idx] = lv;
              lakeSpeed[idx] = 0.16;
            }
            halfWidth[idx] = Math.max(halfWidth[idx], 24);
          }
        }
      }
    }
  }

  if (seaLevelY !== null) {
    // Use bilinear sampling matching buildSparseWaterTiles 1:1 + continuous sub-cell shoreline coverage
    const sampleH = (ix: number, iz: number): number => {
      const fx = clamp((ix / Math.max(1, n - 1)) * (heightGridSize - 1), 0, heightGridSize - 1.0001);
      const fz = clamp((iz / Math.max(1, n - 1)) * (heightGridSize - 1), 0, heightGridSize - 1.0001);
      const x0 = Math.floor(fx);
      const z0 = Math.floor(fz);
      const tx = fx - x0;
      const tz = fz - z0;
      const r0 = z0 * heightGridSize;
      const r1 = r0 + heightGridSize;
      return lerp(
        lerp(heights[r0 + x0], heights[r0 + x0 + 1], tx),
        lerp(heights[r1 + x0], heights[r1 + x0 + 1], tx),
        tz,
      );
    };
    const seaHeights = new Float32Array(total);
    for (let iz = 0; iz < n; iz++) {
      const row = iz * n;
      for (let ix = 0; ix < n; ix++) {
        seaHeights[row + ix] = sampleH(ix, iz);
      }
    }
    for (let iz = 0; iz < n; iz++) {
      const row = iz * n;
      const zU = iz > 0 ? iz - 1 : 0;
      const zD = iz + 1 < n ? iz + 1 : n - 1;
      for (let ix = 0; ix < n; ix++) {
        const idx = row + ix;
        const h = seaHeights[idx];
        const dh = h - seaLevelY;
        if (Math.abs(dh) <= Math.max(4.0, spacingM * 1.5)) {
          const xL = ix > 0 ? ix - 1 : 0;
          const xR = ix + 1 < n ? ix + 1 : n - 1;
          const gx = (seaHeights[row + xR] - seaHeights[row + xL]) / Math.max(1, xR - xL);
          const gz = (seaHeights[zD * n + ix] - seaHeights[zU * n + ix]) / Math.max(1, zD - zU);
          const grad = Math.max(0.08, Math.hypot(gx, gz));
          const cSea = dh <= 0
            ? clamp(0.5 - dh / (grad * 2), 0.5, 1)
            : clamp(0.5 - dh / (grad * 2), 0, 0.499);
          if (cSea > lakeCov[idx]) lakeCov[idx] = cSea;
        }
          if (dh <= 0) {
            lakeMask[idx] = 1;
            lakeIsSea[idx] = 1;
            if (Number.isNaN(lakeLevel[idx]) || seaLevelY > lakeLevel[idx]) {
              lakeLevel[idx] = seaLevelY;
              lakeSpeed[idx] = 0.22;
            }
            halfWidth[idx] = Math.max(halfWidth[idx], 60);
          }
        }
      }
    }

  const hasOceanMask =
    !!oceanMask &&
    oceanMaskSize >= 2 &&
    oceanMask.length >= oceanMaskSize * oceanMaskSize &&
    oceanLevelY !== null &&
    Number.isFinite(oceanLevelY);
  const oceanBounds = hasOceanMask
    ? { minX: -half, minZ: -half, sizeM, gridSize: oceanMaskSize }
    : null;
  if (hasOceanMask && oceanBounds && oceanLevelY !== null) {
    for (let iz = 0; iz < n; iz++) {
      const wz = -half + iz * spacingM;
      const row = iz * n;
      for (let ix = 0; ix < n; ix++) {
        const wx = -half + ix * spacingM;
        const c = sampleMaskSmooth(oceanMask, oceanBounds, wx, wz);
        const idx = row + ix;
        if (c > lakeCov[idx]) lakeCov[idx] = c;
        if (c < 0.5) continue;
        lakeMask[idx] = 1;
        lakeIsSea[idx] = 1;
        if (Number.isNaN(lakeLevel[idx]) || oceanLevelY > lakeLevel[idx]) {
          lakeLevel[idx] = oceanLevelY;
          lakeSpeed[idx] = 0.24;
        }
        halfWidth[idx] = Math.max(halfWidth[idx], 60);
      }
    }
  }
  const hasAnySea = seaLevelY !== null || hasOceanMask;

  let anyLake = false;
  let anyDryLake = false;
  for (let i = 0; i < total; i++) {
    if (lakeMask[i] === 1) anyLake = true;
    else anyDryLake = true;
  }

  const lakeSdf = new Float32Array(total).fill(INF);
  if (anyLake) {
    if (!anyDryLake) {
      lakeSdf.fill(-sizeM * 0.5);
    } else {
      const distToWater = new Float32Array(total);
      const distToLand = new Float32Array(total);
      computeEdt2d(lakeMask, 1, n, distToWater);
      computeEdt2d(lakeMask, 0, n, distToLand);
      applySubCellLakeEdt(lakeMask, lakeCov, distToWater, distToLand, spacingM, lakeSdf, total, Infinity, n);
    }
  }

  // 3. Propagate lake/sea levels across the blendOut margin so ld=0 never jumps to rLv,
  //    then smoothly combine exact river SDF and mask-based lake/sea SDF.
  const blendInM = Math.max(24, spacingM * 6);
  const blendOutM = Math.max(20, spacingM * 5);
  if (anyLake && anyDryLake) {
    propagateLakeLevelMargin(
      lakeLevel,
      lakeSdf,
      hasAnySea ? lakeIsSea : null,
      n,
      n,
      blendOutM + spacingM * 2,
    );
  }

  const sdf = new Float32Array(total);
  const level = new Float32Array(total).fill(NaN);
  const waterMask = new Uint8Array(total);

  combineRiverAndLakeFields(
    riverSdf,
    riverLevel,
    lakeSdf,
    lakeLevel,
    hasAnySea ? lakeIsSea : null,
    sdf,
    level,
    total,
    blendInM,
    blendOutM,
    speed,
    lakeSpeed,
  );
  for (let i = 0; i < total; i++) {
    if (sdf[i] <= 0) waterMask[i] = 1;
  }

  if (!hasRivers && !anyLake) {
    return { size: n, sizeM, spacingM, sdf, level, depth, speed, bendBias, halfWidth, waterMask };
  }

  // 4. Propagate valid water levels out a short margin via BFS so shoreline triangles never hit NaN
  //    without bleeding across dry ridges between separate water bodies.
  const bfsReachM = Math.max(spacingM * 3, 12);
  const queue = new Int32Array(total);
  const visited = new Uint8Array(total);
  let head = 0;
  let tail = 0;
  for (let z = 0; z < n; z++) {
    const row = z * n;
    for (let x = 0; x < n; x++) {
      const idx = row + x;
      if (Number.isFinite(level[idx])) {
        visited[idx] = 1;
        if (
          (x > 0 && !Number.isFinite(level[idx - 1])) ||
          (x + 1 < n && !Number.isFinite(level[idx + 1])) ||
          (z > 0 && !Number.isFinite(level[idx - n])) ||
          (z + 1 < n && !Number.isFinite(level[idx + n]))
        ) {
          queue[tail++] = idx;
        }
      }
    }
  }
  while (head < tail) {
    const u = queue[head++];
    const ux = u % n;
    const uz = (u / n) | 0;
    const lv = level[u];
    const tryFill = (v: number) => {
      if (visited[v]) return;
      if (sdf[v] > bfsReachM) return;
      visited[v] = 1;
      level[v] = lv;
      speed[v] = speed[u];
      queue[tail++] = v;
    };
    if (ux > 0) tryFill(u - 1);
    if (ux + 1 < n) tryFill(u + 1);
    if (uz > 0) tryFill(u - n);
    if (uz + 1 < n) tryFill(u + n);
  }

  // 5. Gentle Jacobi smoothing across wet/shore cells where neighbors differ (keeps flat lakes/seas exact!)
  const smoothMarginM = Math.max(2.6, spacingM * 0.9);
  const smoothedLv = new Float32Array(level);
  for (let pass = 0; pass < 4; pass++) {
    smoothedLv.set(level);
    for (let z = 1; z < n - 1; z++) {
      const row = z * n;
      for (let x = 1; x < n - 1; x++) {
        const idx = row + x;
        if (sdf[idx] > smoothMarginM || !Number.isFinite(level[idx])) continue;
        if (seaLevelY !== null && lakeIsSea[idx] === 1 && lakeSdf[idx] <= -Math.max(24, spacingM * 6)) continue;
        let sum = level[idx] * 2;
        let cnt = 2;
        const n1 = level[idx - 1];
        const n2 = level[idx + 1];
        const n3 = level[idx - n];
        const n4 = level[idx + n];
        if (Number.isFinite(n1) && sdf[idx - 1] <= smoothMarginM) { sum += n1; cnt++; }
        if (Number.isFinite(n2) && sdf[idx + 1] <= smoothMarginM) { sum += n2; cnt++; }
        if (Number.isFinite(n3) && sdf[idx - n] <= smoothMarginM) { sum += n3; cnt++; }
        if (Number.isFinite(n4) && sdf[idx + n] <= smoothMarginM) { sum += n4; cnt++; }
        smoothedLv[idx] = sum / cnt;
      }
    }
    level.set(smoothedLv);
  }

  return { size: n, sizeM, spacingM, sdf, level, depth, speed, bendBias, halfWidth, waterMask };
}

/** Bilinearly samples the unified SDF (metres) at world coordinates (wx, wz). */
export function sampleWaterSdfWorld(
  sdf: Float32Array,
  size: number,
  sizeM: number,
  wx: number,
  wz: number,
): number {
  const half = sizeM * 0.5;
  const fx = clamp(((wx + half) / sizeM) * (size - 1), 0, size - 1.0001);
  const fz = clamp(((wz + half) / sizeM) * (size - 1), 0, size - 1.0001);
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const tx = fx - x0;
  const tz = fz - z0;
  const row0 = z0 * size;
  const row1 = row0 + size;
  const a = lerp(sdf[row0 + x0], sdf[row0 + x0 + 1], tx);
  const b = lerp(sdf[row1 + x0], sdf[row1 + x0 + 1], tx);
  return lerp(a, b, tz);
}
