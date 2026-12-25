/**
 * Pure automatic hydrology engine on a ~35x35 km coarse analysis grid:
 * - Priority-flood depression filling (min-heap, zero GC churn)
 * - D8 flow direction & local slope
 * - Topological O(N) flow accumulation (counts water entering from outside the map)
 * - Smooth vector river paths with clean tributary junctions, meandering on flat ground,
 *   and strictly downhill water surfaces (no gaps at chunk or map edges)
 * - Simplified stream-power erosion (steep: narrow V-shaped, flat: wider meandering)
 * - Smooth beaches & banks chosen from slope, altitude, biome, and water speed
 * ZERO Three.js or DOM imports.
 */

import type { WorldOrigin } from '../core/geo';
import { clamp, lerp } from '../core/math';
import { fbm2D } from '../core/noise';
import type { DemTile } from '../data/types';
import { sampleDemMosaic, sampleHeightfieldWorld, transformElevWithSliders } from './heightfield';
import {
  ANALYSIS_GRID_SIZE,
  BANK_GRAVEL,
  BANK_MUD,
  BANK_NONE,
  BANK_REEDS,
  BANK_ROCK,
  BANK_SAND,
  BANK_SANDY_MUD,
  BIOME_SAND,
  type ComputedLakeMesh,
  type MapRiverPath,
  type MapSliderParams,
  type RiverClass,
  type RiverClassOverride,
  type RiverPathPoint,
  type UserEditMeta,
  type UserFillLakeEdit,
  type UserOceanEdit,
  type UserPondEdit,
  type UserWaterEdit,
  type WaterTile,
  type WaterTileMeta,
} from './mapTypes';
import {
  classifyRiver,
  defaultWidthForClass,
  depthFromWidth,
  measureRealRiverWidth,
  sampleRiverProfile,
  smoothRiverPath,
  type ImageryWaterGrid,
} from './riverGeometry';
import { extractNaturalLakes } from './naturalLakes';
import {
  computeFillLake,
  computePondLake,
  computeUserRiverPath,
  markAndCarveLakeBeds,
  shapeLakeBanks,
} from './waterEdits';
import { buildUnifiedWaterField, isPointInLakeMask, WATER_SDF_INF } from './waterSdf';
import { buildSparseWaterTiles, MIN_VISIBLE_RIVER_WIDTH_M, WATER_EDGE_TUCK_M } from './waterTiles';

// 8-connected D8 neighbor offsets (index 0..7)
const DX8 = new Int8Array([1, 1, 0, -1, -1, -1, 0, 1]);
const DZ8 = new Int8Array([0, 1, 1, 1, 0, -1, -1, -1]);
const DIST8 = new Float32Array([1, Math.SQRT2, 1, Math.SQRT2, 1, Math.SQRT2, 1, Math.SQRT2]);

export interface FlowAnalysis {
  size: number;
  spanM: number;
  cellSizeM: number;
  rawDem: Float32Array;
  filledDem: Float32Array;
  flowDir: Int8Array;      // 0..7 index into DX8/DZ8, or -1 at border outlet
  slope: Float32Array;     // tan(slope)
  accumCells: Float32Array; // upstream drainage cell count (includes self)
  cellAreaKm2: number;
}

export interface RiverCarveResult {
  rivers: MapRiverPath[];
  lakes: ComputedLakeMesh[];
  editMetas: UserEditMeta[];
  heights: Float32Array;
  waterDepth: Float32Array;
  waterSurface: Float32Array;
  waterSdfSize: number;
  waterSdf: Float32Array;
  waterSdfLevel: Float32Array;
  waterTileMeta?: WaterTileMeta;
  waterTiles?: WaterTile[];
  bankMask: Uint8Array;
  bankWeight: Float32Array; // 0..1 float for preview, caller packs to Uint8 if needed
  outMin: number;
  outMax: number;
  seaLevelY: number | null;
  oceanLevelY?: number | null;
  activeOceanMask?: Uint8Array;
  detectedOceanCoverage?: number;
  autoDetectedOceanCoverage?: number;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Compact binary min-heap for Barnes priority-flood depression filling. */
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
 * Runs priority-flood depression filling, D8 flow direction, and O(N) flow accumulation
 * over the ~35x35 km coarse DEM centered on the map.
 */
export function buildFlowAnalysis(
  coarseDemTiles: Map<string, DemTile>,
  coarseOrigin: WorldOrigin,
  coarseSpanM: number,
  analysisSize = ANALYSIS_GRID_SIZE,
  onProgress?: (frac: number) => void,
): FlowAnalysis {
  const n = analysisSize;
  const total = n * n;
  const cellSizeM = coarseSpanM / (n - 1);
  const half = coarseSpanM * 0.5;
  const rawDem = new Float32Array(total);

  for (let z = 0; z < n; z++) {
    const wz = -half + z * cellSizeM;
    const row = z * n;
    for (let x = 0; x < n; x++) {
      const wx = -half + x * cellSizeM;
      rawDem[row + x] = sampleDemMosaic(coarseDemTiles, coarseOrigin, wx, wz);
    }
    if (onProgress && (z & 31) === 0) onProgress(0.35 * (z / n));
  }

  return buildFlowAnalysisFromGrid(rawDem, n, coarseSpanM, onProgress);
}

/** Pure grid-only entry point (also used directly in unit tests). */
export function buildFlowAnalysisFromGrid(
  rawDem: Float32Array,
  n: number,
  spanM: number,
  onProgress?: (frac: number) => void,
): FlowAnalysis {
  const total = n * n;
  const cellSizeM = spanM / Math.max(1, n - 1);
  const cellAreaKm2 = (cellSizeM * cellSizeM) / 1e6;

  // 1. Priority-flood depression filling (epsilon ensures flat regions drain deterministically)
  const filledDem = new Float32Array(total);
  const visited = new Uint8Array(total);
  const heap = new MinHeap(total);
  const eps = 0.002;

  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      if (x === 0 || z === 0 || x === n - 1 || z === n - 1) {
        const idx = z * n + x;
        filledDem[idx] = rawDem[idx];
        visited[idx] = 1;
        heap.push(idx, filledDem[idx]);
      }
    }
  }

  while (heap.size > 0) {
    const u = heap.pop();
    const ux = u % n;
    const uz = (u / n) | 0;
    const uh = filledDem[u];
    for (let d = 0; d < 8; d++) {
      const nx = ux + DX8[d];
      const nz = uz + DZ8[d];
      if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
      const v = nz * n + nx;
      if (visited[v]) continue;
      visited[v] = 1;
      const rh = rawDem[v];
      filledDem[v] = rh > uh + eps ? rh : uh + eps;
      heap.push(v, filledDem[v]);
    }
  }
  onProgress?.(0.65);

  // 2. D8 flow direction & local slope
  const flowDir = new Int8Array(total).fill(-1);
  const slope = new Float32Array(total);
  const indegree = new Int32Array(total);

  for (let z = 0; z < n; z++) {
    const row = z * n;
    for (let x = 0; x < n; x++) {
      const u = row + x;
      if (x === 0 || z === 0 || x === n - 1 || z === n - 1) {
        flowDir[u] = -1;
        continue;
      }
      const uh = filledDem[u];
      let bestDir = -1;
      let bestDrop = 0;
      for (let d = 0; d < 8; d++) {
        const v = (z + DZ8[d]) * n + (x + DX8[d]);
        const drop = (uh - filledDem[v]) / (DIST8[d] * cellSizeM);
        if (drop > bestDrop) {
          bestDrop = drop;
          bestDir = d;
        }
      }
      flowDir[u] = bestDir;
      slope[u] = bestDrop;
      if (bestDir >= 0) {
        const v = (z + DZ8[bestDir]) * n + (x + DX8[bestDir]);
        indegree[v]++;
      }
    }
  }
  onProgress?.(0.82);

  // 3. Topological O(N) flow accumulation (guarantees exact upstream sums)
  const accumCells = new Float32Array(total).fill(1);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < total; i++) {
    if (indegree[i] === 0) queue[tail++] = i;
  }
  while (head < tail) {
    const u = queue[head++];
    const d = flowDir[u];
    if (d < 0) continue;
    const ux = u % n;
    const uz = (u / n) | 0;
    const v = (uz + DZ8[d]) * n + (ux + DX8[d]);
    accumCells[v] += accumCells[u];
    if (--indegree[v] === 0) queue[tail++] = v;
  }

  onProgress?.(1.0);
  return {
    size: n,
    spanM,
    cellSizeM,
    rawDem,
    filledDem,
    flowDir,
    slope,
    accumCells,
    cellAreaKm2,
  };
}

function analysisToWorld(ax: number, az: number, a: FlowAnalysis): { x: number; z: number } {
  const half = a.spanM * 0.5;
  return {
    x: -half + ax * a.cellSizeM,
    z: -half + az * a.cellSizeM,
  };
}

/**
 * Extracts smooth vector river reaches from the cached 35x35 km FlowAnalysis.
 * Tributaries terminate on exact shared junction nodes so joins have zero gaps.
 * Water surface elevations are strictly downhill across every reach and junction.
 */
export function extractRiverPaths(
  analysis: FlowAnalysis,
  innerSizeM: number,
  originalHeights: Float32Array,
  origGridSize: number,
  minElev: number,
  maxElev: number,
  sliders: MapSliderParams,
  imageryWater?: ImageryWaterGrid,
  riverOverrides?: Record<number, RiverClassOverride>,
): MapRiverPath[] {
  if (sliders.riverDensity <= 0.02) return [];

  const n = analysis.size;
  const halfInner = innerSizeM * 0.5;
  const marginM = Math.max(420, analysis.cellSizeM * 2.5);
  const boundHalf = halfInner + marginM;

  // Determine accumulation threshold inside the inner map area
  let maxAccumInner = 1;
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const wp = analysisToWorld(x, z, analysis);
      if (Math.abs(wp.x) <= halfInner && Math.abs(wp.z) <= halfInner) {
        const a = analysis.accumCells[z * n + x];
        if (a > maxAccumInner) maxAccumInner = a;
      }
    }
  }

  // Lower threshold -> higher density. Scaled smoothly against basin catchment.
  const densityNorm = clamp(sliders.riverDensity, 0.05, 2.0);
  const baseFrac = lerp(0.22, 0.018, clamp(densityNorm / 2.0, 0, 1));
  const threshold = Math.max(
    4 / Math.max(0.01, analysis.cellAreaKm2 * 20),
    Math.min(maxAccumInner * 0.35, maxAccumInner * baseFrac),
  );

  // Mark stream cells inside expanded bounds (includes rivers entering from outside!)
  const isStream = new Uint8Array(n * n);
  const streamInDeg = new Int16Array(n * n);
  for (let z = 0; z < n; z++) {
    const row = z * n;
    for (let x = 0; x < n; x++) {
      const idx = row + x;
      if (analysis.accumCells[idx] < threshold) continue;
      const wp = analysisToWorld(x, z, analysis);
      if (Math.abs(wp.x) <= boundHalf && Math.abs(wp.z) <= boundHalf) {
        isStream[idx] = 1;
      }
    }
  }

  for (let z = 0; z < n; z++) {
    const row = z * n;
    for (let x = 0; x < n; x++) {
      const u = row + x;
      if (!isStream[u]) continue;
      const d = analysis.flowDir[u];
      if (d < 0) continue;
      const v = (z + DZ8[d]) * n + (x + DX8[d]);
      if (isStream[v]) streamInDeg[v]++;
    }
  }

  const sampleScaledElev = (wx: number, wz: number): number => {
    const rawH =
      Math.abs(wx) <= halfInner && Math.abs(wz) <= halfInner
        ? sampleHeightfieldWorld(originalHeights, origGridSize, innerSizeM, wx, wz)
        : sampleHeightfieldWorld(analysis.rawDem, n, analysis.spanM, wx, wz);
    return transformElevWithSliders(rawH, minElev, maxElev, sliders);
  };

  // Build reaches between sources/junctions and downstream junctions/outlets
  interface RawReach {
    id: number;
    nodes: number[]; // analysis grid indices
    startKey: number;
    endKey: number;
    riverClass: RiverClass;
    detectedWidthM?: number;
    rawPts: RiverPathPoint[];
    points: RiverPathPoint[];
    rawCenterElev: Float32Array;
    rerouted: boolean;
  }

  const reaches: RawReach[] = [];
  const started = new Uint8Array(n * n);

  // Starts are source cells (streamInDeg === 0) or confluence cells (streamInDeg >= 2)
  const starts: number[] = [];
  for (let i = 0; i < n * n; i++) {
    if (!isStream[i]) continue;
    if (streamInDeg[i] === 0 || streamInDeg[i] >= 2) starts.push(i);
  }

  // Sort starts highest-first so upstream reaches initialize cleanly
  starts.sort((a, b) => analysis.filledDem[b] - analysis.filledDem[a]);

  for (const s of starts) {
    if (started[s]) continue;
    started[s] = 1;
    const nodes: number[] = [s];
    let curr = s;
    for (let guard = 0; guard < n * 4; guard++) {
      const d = analysis.flowDir[curr];
      if (d < 0) break;
      const cx = curr % n;
      const cz = (curr / n) | 0;
      const next = (cz + DZ8[d]) * n + (cx + DX8[d]);
      if (!isStream[next]) {
        nodes.push(next);
        break;
      }
      nodes.push(next);
      if (streamInDeg[next] >= 2) break;
      curr = next;
    }
    if (nodes.length < 2) continue;

    // Convert nodes to raw world points with class-based width/depth + optional real imagery width
    const rawPts: RiverPathPoint[] = [];
    let reachMaxAccum = 1;
    let reachMaxAreaKm2 = 0.05;
    for (let i = 0; i < nodes.length; i++) {
      const idx = nodes[i];
      const ax = idx % n;
      const az = (idx / n) | 0;
      const wp = analysisToWorld(ax, az, analysis);
      const accum = analysis.accumCells[idx];
      const areaKm2 = Math.max(0.05, accum * analysis.cellAreaKm2);
      if (accum > reachMaxAccum) reachMaxAccum = accum;
      if (areaKm2 > reachMaxAreaKm2) reachMaxAreaKm2 = areaKm2;
      const sl = analysis.slope[idx];
      const speed = clamp(Math.sqrt(Math.max(0.0005, sl)) * 12 + Math.pow(areaKm2, 0.12) * 0.35, 0.15, 10);
      rawPts.push({
        x: wp.x,
        z: wp.z,
        y: sampleScaledElev(wp.x, wp.z),
        widthM: 8,
        depthM: 1,
        speed,
        slope: sl,
      });
    }

    // Stable deterministic reach ID tied to the source/junction cell in FlowAnalysis
    // so deleted & overridden auto rivers stay persistent when sliders regenerate the network.
    const reachId = nodes[0] + 1;
    const override = riverOverrides?.[reachId];
    if (override?.deleted) continue;
    const detectedWidthM = imageryWater ? measureRealRiverWidth(rawPts, imageryWater) : undefined;
    const autoClass = classifyRiver(
      reachMaxAccum / Math.max(1, maxAccumInner),
      reachMaxAreaKm2,
      sliders.matchRealWidth ? detectedWidthM : undefined,
    );
    const riverClass: RiverClass = override?.riverClass ?? autoClass;

    // Assign natural downstream-widening class widths & depth = clamp(0.3*w^0.55, 0.5, 20)*slider
    for (let i = 0; i < nodes.length; i++) {
      const idx = nodes[i];
      const accumFrac = clamp(
        (analysis.accumCells[idx] - threshold) / Math.max(1, maxAccumInner - threshold),
        0,
        1,
      );
      let widthM: number;
      if (override?.widthM !== undefined) {
        widthM = clamp(override.widthM, 2, 2000);
      } else if (sliders.matchRealWidth && detectedWidthM !== undefined && detectedWidthM > 0) {
        const taper = lerp(0.88, 1.08, i / Math.max(1, nodes.length - 1));
        widthM = clamp(detectedWidthM * taper * clamp(sliders.riverWidth, 0.15, 4.0), 2, 2000);
      } else {
        widthM = defaultWidthForClass(riverClass, accumFrac, sliders.riverWidth, sliders.mainRiverWidthM);
      }
      const depthM =
        override?.depthM !== undefined
          ? clamp(override.depthM, 0.25, 40)
          : depthFromWidth(widthM, riverClass, sliders.riverDepth);
      rawPts[i].widthM = widthM;
      rawPts[i].depthM = depthM;
      rawPts[i].y = sampleScaledElev(rawPts[i].x, rawPts[i].z) - 0.4;
    }

    reaches.push({
      id: reachId,
      nodes,
      startKey: nodes[0],
      endKey: nodes[nodes.length - 1],
      riverClass,
      detectedWidthM,
      rawPts: rawPts.map((p) => ({ ...p })),
      points: rawPts,
      rawCenterElev: new Float32Array(rawPts.length),
      rerouted: false,
    });
  }

  // STEP 1: Finalize all XZ paths first (valley-guarded meandering -> spline -> bend radius).
  // Reject any lateral displacement that pushes a river up a valley side or across a ridge.
  const finalizeReachPath = (r: RawReach, allowMeander: boolean): void => {
    let pts = r.rawPts.map((p) => ({ ...p }));

    if (allowMeander && sliders.meandering > 0.01 && pts.length >= 4) {
      let totalLen = 0;
      const cumLen = new Float32Array(pts.length);
      for (let i = 1; i < pts.length; i++) {
        totalLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
        cumLen[i] = totalLen;
      }
      const displaced: RiverPathPoint[] = pts.map((p) => ({ ...p }));
      for (let i = 1; i < pts.length - 1; i++) {
        const prev = pts[i - 1];
        const next = pts[i + 1];
        const dx = next.x - prev.x;
        const dz = next.z - prev.z;
        const len = Math.hypot(dx, dz);
        if (len < 1e-3) continue;
        const nx = -dz / len;
        const nz = dx / len;
        const p = pts[i];
        const origH = sampleScaledElev(p.x, p.z);
        const t = totalLen > 0 ? cumLen[i] / totalLen : 0;
        const endFade = Math.sin(t * Math.PI); // 0 at both endpoints/junctions
        const flatFade = smoothstep(0.14, 0.012, p.slope);
        const edgeDist = boundHalf - Math.max(Math.abs(p.x), Math.abs(p.z));
        const edgeFade = smoothstep(0, 120, edgeDist);
        const wave = Math.sin(cumLen[i] / Math.max(90, p.widthM * 8.5) + r.id * 1.7);
        const noise = (fbm2D(p.x * 0.0022, p.z * 0.0022, 2, 709) - 0.5) * 2;
        const amp = Math.min(260, p.widthM * 1.45 * sliders.meandering) * flatFade * endFade * edgeFade;
        const offset = (wave * 0.72 + noise * 0.28) * amp;
        const maxRise = Math.max(1.0, p.depthM * 0.55);

        // Shrink offset if it climbs a valley side or crosses a ridge
        for (const scale of [1.0, 0.65, 0.35, 0.0]) {
          if (scale === 0) break;
          const cx = p.x + nx * offset * scale;
          const cz = p.z + nz * offset * scale;
          const candH = sampleScaledElev(cx, cz);
          const midH1 = sampleScaledElev((prev.x + cx) * 0.5, (prev.z + cz) * 0.5);
          const midH2 = sampleScaledElev((next.x + cx) * 0.5, (next.z + cz) * 0.5);
          const refPrev = Math.max(origH, sampleScaledElev(prev.x, prev.z));
          const refNext = Math.max(origH, sampleScaledElev(next.x, next.z));
          if (candH <= origH + maxRise && midH1 <= refPrev + maxRise * 1.2 && midH2 <= refNext + maxRise * 1.2) {
            displaced[i].x = cx;
            displaced[i].z = cz;
            break;
          }
        }
      }
      pts = displaced;
    }

    const smoothedXz = smoothRiverPath(pts, allowMeander ? 2.5 : 1.5, sampleScaledElev);

    // STEP 2: Sample terrain along the finalized XZ path at center and both banks every <= 8 m.
    // Water level = lowest of these minus 0.4 m. Rapid subdivision avoids flat shelves on steep drops.
    const profiled = sampleRiverProfile(
      smoothedXz,
      sampleScaledElev,
      MIN_VISIBLE_RIVER_WIDTH_M,
      halfInner,
      8,
      WATER_EDGE_TUCK_M,
    );
    r.points = profiled.points;
    r.rawCenterElev = profiled.rawCenterElev;
  };

  for (const r of reaches) finalizeReachPath(r, true);

  // STEP 3: Enforce strictly non-increasing downstream levels across the entire network
  // (including confluences) using fixed-point convergence. No forced trenching on flat plains.
  const enforceNetworkNonIncreasing = (): void => {
    const nodeWaterY = new Map<number, number>();
    const maxIters = Math.max(6, reaches.length + 4);
    for (let iter = 0; iter < maxIters; iter++) {
      let changed = false;
      for (const r of reaches) {
        const pts = r.points;
        if (pts.length === 0) continue;

        const startCap = nodeWaterY.get(r.startKey);
        if (startCap !== undefined && pts[0].y > startCap + 1e-4) {
          pts[0].y = startCap;
          changed = true;
        }
        for (let i = 1; i < pts.length; i++) {
          if (pts[i].y > pts[i - 1].y) {
            pts[i].y = pts[i - 1].y;
            changed = true;
          }
        }

        const endIdx = pts.length - 1;
        const curEnd = nodeWaterY.get(r.endKey);
        if (curEnd === undefined || pts[endIdx].y < curEnd - 1e-4) {
          nodeWaterY.set(r.endKey, pts[endIdx].y);
          changed = true;
        } else if (pts[endIdx].y > curEnd + 1e-4) {
          pts[endIdx].y = curEnd;
          changed = true;
        }

        const curStart = nodeWaterY.get(r.startKey);
        if (curStart === undefined || pts[0].y < curStart - 1e-4) {
          nodeWaterY.set(r.startKey, pts[0].y);
          changed = true;
        }
      }
      if (!changed) break;
    }
  };

  enforceNetworkNonIncreasing();

  // Pull tributary points that already lie inside a wider receiving river's channel
  // down to the receiving river's local water level so the creek meets the water cleanly
  // at the shoreline instead of floating above the main river as a wedge inside the confluence.
  const clampTributariesToReceivingChannels = (): void => {
    const reachesByNode = new Map<number, RawReach[]>();
    for (const r of reaches) {
      for (const key of [r.startKey, r.endKey]) {
        let list = reachesByNode.get(key);
        if (!list) {
          list = [];
          reachesByNode.set(key, list);
        }
        list.push(r);
      }
    }

    for (const trib of reaches) {
      if (trib.points.length < 2) continue;
      const connected = reachesByNode.get(trib.endKey);
      if (!connected) continue;
      const tribEndW = trib.points[trib.points.length - 1].widthM;
      const wideNeighbors = connected.filter((m) => {
        if (m === trib || m.points.length < 2) return false;
        const maxMW = m.points.reduce((acc, p) => Math.max(acc, p.widthM), 0);
        return maxMW > tribEndW * 1.25;
      });
      if (wideNeighbors.length === 0) continue;

      let changed = false;
      for (let i = 0; i < trib.points.length; i++) {
        const tp = trib.points[i];
        let bestMainY: number | null = null;
        let bestEff = Infinity;
        for (const m of wideNeighbors) {
          const mPts = m.points;
          for (let si = 0; si < mPts.length - 1; si++) {
            const a = mPts[si];
            const b = mPts[si + 1];
            const dx = b.x - a.x;
            const dz = b.z - a.z;
            const segLenSq = dx * dx + dz * dz;
            if (segLenSq < 1e-4) continue;
            const rawT = ((tp.x - a.x) * dx + (tp.z - a.z) * dz) / segLenSq;
            const t = clamp(rawT, 0, 1);
            const dist = Math.hypot(tp.x - (a.x + dx * t), tp.z - (a.z + dz * t));
            const hw = lerp(a.widthM, b.widthM, t) * 0.5;
            if (dist <= hw + 8.0) {
              const segLen = Math.sqrt(segLenSq);
              const beyond = rawT < 0 ? -rawT * segLen : rawT > 1 ? (rawT - 1) * segLen : 0;
              const eff = dist + beyond * 4.0;
              if (eff < bestEff) {
                bestEff = eff;
                bestMainY = lerp(a.y, b.y, t);
              }
            }
          }
        }
        if (bestMainY !== null && tp.y > bestMainY) {
          tp.y = bestMainY;
          changed = true;
        }
      }

      if (changed) {
        for (let i = 1; i < trib.points.length; i++) {
          if (trib.points[i].y > trib.points[i - 1].y) {
            trib.points[i].y = trib.points[i - 1].y;
          }
        }
      }
    }
  };

  clampTributariesToReceivingChannels();

  // STEP 5: If keeping water downhill requires a cut deeper than max(6 m, 2 * depth),
  // reroute auto rivers along the un-meandered flow-direction path instead of digging a trench.
  let anyRerouted = false;
  for (const r of reaches) {
    let worstCut = 0;
    let worstLimit = 6;
    for (let i = 0; i < r.points.length; i++) {
      const cut = r.rawCenterElev[i] - r.points[i].y;
      const limit = Math.max(6.0, r.points[i].depthM * 2.0);
      if (cut > limit && cut - limit > worstCut - worstLimit) {
        worstCut = cut;
        worstLimit = limit;
      }
    }
    if (worstCut > worstLimit && !r.rerouted) {
      r.rerouted = true;
      finalizeReachPath(r, false);
      anyRerouted = true;
    }
  }
  if (anyRerouted) {
    enforceNetworkNonIncreasing();
    clampTributariesToReceivingChannels();
  }

  return reaches.map((r) => ({
    id: r.id,
    riverClass: r.riverClass,
    detectedWidthM: r.detectedWidthM,
    points: r.points,
  }));
}

/**
 * Re-profiles precomputed river/creek/outflow reaches onto a finer heightfield (e.g. when
 * materializing 27 m preview rivers onto the full 4 m world grid).
 * - Only ever lowers perched elevations (never lifts a river above a lake/confluence cap).
 * - Subdivides segments inside [-sizeM/2, +sizeM/2] at <= 8 m steps wherever fine gullies
 *   or steep side-slopes dip below the linear water chord.
 * - Re-enforces monotonic downhill flow across every reach and shared junction endpoint.
 */
export function reprofileRiversToGrid(
  rivers: ReadonlyArray<MapRiverPath>,
  sampleElev: (wx: number, wz: number) => number,
  sizeM: number,
  minVisibleWidthM = MIN_VISIBLE_RIVER_WIDTH_M,
  bankMarginM = WATER_EDGE_TUCK_M,
): MapRiverPath[] {
  if (rivers.length === 0) return [];
  const half = sizeM * 0.5;
  const extraMargin = Math.max(0, Math.min(bankMarginM, 3.0));
  const crossMinFine = (wx: number, wz: number, nx: number, nz: number, widthM: number): number => {
    const hw = Math.max(minVisibleWidthM, widthM) * 0.5 + extraMargin;
    let minH = sampleElev(wx, wz);
    const halfSteps = Math.max(1, Math.min(10, Math.ceil(hw / 25)));
    for (let k = 1; k <= halfSteps; k++) {
      const off = (k / halfSteps) * hw;
      const lx = wx + nx * off;
      const lz = wz + nz * off;
      if (Math.abs(lx) <= half && Math.abs(lz) <= half) {
        const lh = sampleElev(lx, lz);
        if (lh < minH) minH = lh;
      }
      const rx = wx - nx * off;
      const rz = wz - nz * off;
      if (Math.abs(rx) <= half && Math.abs(rz) <= half) {
        const rh = sampleElev(rx, rz);
        if (rh < minH) minH = rh;
      }
    }
    return minH;
  };

  const out: MapRiverPath[] = rivers.map((r) => {
    const pts = r.points;
    if (pts.length === 0) return { ...r, points: [] };
    if (pts.length === 1) {
      const p = pts[0];
      const inside = Math.abs(p.x) <= half && Math.abs(p.z) <= half;
      const y = inside ? Math.min(p.y, sampleElev(p.x, p.z) - 0.4) : p.y;
      return { ...r, points: [{ ...p, y }] };
    }

    const dense: RiverPathPoint[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 1e-4) continue;
      const nx = -dz / segLen;
      const nz = dx / segLen;
      const maxHW = Math.max(a.widthM, b.widthM, minVisibleWidthM) * 0.5 + extraMargin;
      const segBoxIn =
        Math.max(a.x, b.x) + maxHW >= -half &&
        Math.min(a.x, b.x) - maxHW <= half &&
        Math.max(a.z, b.z) + maxHW >= -half &&
        Math.min(a.z, b.z) - maxHW <= half;

      if (!segBoxIn) {
        if (i === 0) dense.push({ ...a });
        else if (a.y < dense[dense.length - 1].y) dense[dense.length - 1].y = a.y;
        dense.push({ ...b });
        continue;
      }

      const numSteps = Math.max(1, Math.ceil(segLen / 8));
      const samples: Array<{ t: number; y: number }> = [];
      for (let s = 0; s <= numSteps; s++) {
        const t = s / numSteps;
        const wx = lerp(a.x, b.x, t);
        const wz = lerp(a.z, b.z, t);
        const baseY = lerp(a.y, b.y, t);
        if (Math.abs(wx) <= half && Math.abs(wz) <= half) {
          const w = lerp(a.widthM, b.widthM, t);
          const minH = crossMinFine(wx, wz, nx, nz, w);
          samples.push({ t, y: Math.min(baseY, minH - 0.4) });
        } else {
          samples.push({ t, y: baseY });
        }
      }

      const keepIdx: number[] = [0];
      const stack: Array<[number, number]> = [[0, samples.length - 1]];
      while (stack.length > 0) {
        const [lo, hi] = stack.pop()!;
        if (hi - lo <= 1) continue;
        const yLo = samples[lo].y;
        const yHi = samples[hi].y;
        let worstIdx = -1;
        let worstErr = 0;
        for (let k = lo + 1; k < hi; k++) {
          const u = (k - lo) / (hi - lo);
          const linY = lerp(yLo, yHi, u);
          const err = Math.abs(samples[k].y - linY);
          const threshold = samples[k].y < linY ? 0.08 : 0.35;
          if (err > threshold && err > worstErr) {
            worstErr = err;
            worstIdx = k;
          }
        }
        if (worstIdx >= 0) {
          keepIdx.push(worstIdx);
          stack.push([lo, worstIdx], [worstIdx, hi]);
        }
      }
      keepIdx.push(samples.length - 1);
      keepIdx.sort((p, q) => p - q);

      for (let ki = 0; ki < keepIdx.length; ki++) {
        const sm = samples[keepIdx[ki]];
        if (i > 0 && ki === 0) {
          const prev = dense[dense.length - 1];
          if (sm.y < prev.y) prev.y = sm.y;
          continue;
        }
        dense.push({
          x: lerp(a.x, b.x, sm.t),
          y: sm.y,
          z: lerp(a.z, b.z, sm.t),
          widthM: lerp(a.widthM, b.widthM, sm.t),
          depthM: lerp(a.depthM, b.depthM, sm.t),
          speed: lerp(a.speed, b.speed, sm.t),
          slope: lerp(a.slope, b.slope, sm.t),
          curvature: lerp(a.curvature ?? 0, b.curvature ?? 0, sm.t),
        });
      }
    }

    return { ...r, points: dense };
  });

  // Propagate non-increasing water elevations across reaches & shared endpoints (confluences)
  const ptKey = (x: number, z: number) => `${Math.round(x * 2)},${Math.round(z * 2)}`;
  const nodeY = new Map<string, number>();
  const maxIters = Math.max(6, out.length + 4);
  for (let iter = 0; iter < maxIters; iter++) {
    let changed = false;
    for (const r of out) {
      const pts = r.points;
      if (pts.length === 0) continue;
      const startKey = ptKey(pts[0].x, pts[0].z);
      const endKey = ptKey(pts[pts.length - 1].x, pts[pts.length - 1].z);

      const startCap = nodeY.get(startKey);
      if (startCap !== undefined && pts[0].y > startCap + 1e-4) {
        pts[0].y = startCap;
        changed = true;
      }
      for (let i = 1; i < pts.length; i++) {
        if (pts[i].y > pts[i - 1].y) {
          pts[i].y = pts[i - 1].y;
          changed = true;
        }
      }
      const endIdx = pts.length - 1;
      const curEnd = nodeY.get(endKey);
      if (curEnd === undefined || pts[endIdx].y < curEnd - 1e-4) {
        nodeY.set(endKey, pts[endIdx].y);
        changed = true;
      } else if (pts[endIdx].y > curEnd + 1e-4) {
        pts[endIdx].y = curEnd;
        changed = true;
      }
      const curStart = nodeY.get(startKey);
      if (curStart === undefined || pts[0].y < curStart - 1e-4) {
        nodeY.set(startKey, pts[0].y);
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Re-clamp tributary points that sit inside a wider receiving river's channel
  for (const trib of out) {
    if (trib.points.length < 2) continue;
    const endKey = ptKey(trib.points[trib.points.length - 1].x, trib.points[trib.points.length - 1].z);
    const tribEndW = trib.points[trib.points.length - 1].widthM;
    const wide = out.filter((m) => {
      if (m === trib || m.points.length < 2) return false;
      const mStart = ptKey(m.points[0].x, m.points[0].z);
      const mEnd = ptKey(m.points[m.points.length - 1].x, m.points[m.points.length - 1].z);
      if (mStart !== endKey && mEnd !== endKey) return false;
      return m.points.reduce((acc, p) => Math.max(acc, p.widthM), 0) > tribEndW * 1.25;
    });
    if (wide.length === 0) continue;
    let changed = false;
    const maxApproachGrade = 0.08;
    for (let ti = 0; ti < trib.points.length; ti++) {
      const tp = trib.points[ti];
      let bestMainY: number | null = null;
      let bestEff = Infinity;
      for (const m of wide) {
        const mPts = m.points;
        for (let si = 0; si < mPts.length - 1; si++) {
          const a = mPts[si];
          const b = mPts[si + 1];
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const lenSq = dx * dx + dz * dz;
          if (lenSq < 1e-4) continue;
          const rawT = ((tp.x - a.x) * dx + (tp.z - a.z) * dz) / lenSq;
          const t = clamp(rawT, 0, 1);
          const dist = Math.hypot(tp.x - (a.x + dx * t), tp.z - (a.z + dz * t));
          const hw = lerp(a.widthM, b.widthM, t) * 0.5;
          if (dist <= hw + 8.0) {
            const beyond = rawT < 0 ? -rawT * Math.sqrt(lenSq) : rawT > 1 ? (rawT - 1) * Math.sqrt(lenSq) : 0;
            const eff = dist + beyond * 4.0;
            if (eff < bestEff) {
              bestEff = eff;
              bestMainY = lerp(a.y, b.y, t);
            }
          }
        }
      }
      if (bestMainY !== null && tp.y > bestMainY) {
        tp.y = bestMainY;
        changed = true;
        // Smoothly grade upstream approach at <= 8% slope so tributary creeks carve natural
        // ravines into wider receiving rivers instead of plunging vertically at the river edge.
        for (let j = ti - 1; j >= 0; j--) {
          const segLen = Math.hypot(trib.points[j + 1].x - trib.points[j].x, trib.points[j + 1].z - trib.points[j].z);
          const maxUpY = trib.points[j + 1].y + segLen * maxApproachGrade;
          if (trib.points[j].y > maxUpY) trib.points[j].y = maxUpY;
          else break;
        }
      }
    }
    if (changed) {
      for (let i = 1; i < trib.points.length; i++) {
        if (trib.points[i].y > trib.points[i - 1].y) trib.points[i].y = trib.points[i - 1].y;
      }
    }
  }

  return out;
}

/**
 * Removes tiny (< minAreaM2) or ultra-shallow (< minDepthM) isolated standing water
 * components so puddles never leave dark spots or sandy rings behind.
 * Restores removed puddle cells back to their unmodified base terrain heights.
 */
function filterSmallShallowPuddles(
  waterSurface: Float32Array,
  waterDepth: Float32Array,
  waterSpeed: Float32Array,
  heights: Float32Array,
  baseHeights: Float32Array,
  isWet: Uint8Array,
  wetRiverId: Int32Array,
  gridSize: number,
  spacingM: number,
  minAreaM2 = 300,
  minDepthM = 0.3,
): void {
  const total = gridSize * gridSize;
  const cellAreaM2 = spacingM * spacingM;
  const visited = new Uint8Array(total);
  const comp: number[] = [];

  for (let i = 0; i < total; i++) {
    if (!isWet[i] || visited[i]) continue;
    // BFS 4-connected water component using comp directly as the unbounded queue
    comp.length = 0;
    let compHead = 0;
    visited[i] = 1;
    comp.push(i);
    let hasRiver = wetRiverId[i] !== -1;
    let maxDepth = Math.max(0, Number.isFinite(waterSurface[i]) ? waterSurface[i] - heights[i] : 0, waterDepth[i]);

    while (compHead < comp.length) {
      const idx = comp[compHead++];
      const x = idx % gridSize;
      const z = (idx / gridSize) | 0;
      const checkNb = (ni: number) => {
        if (!isWet[ni] || visited[ni]) return;
        visited[ni] = 1;
        comp.push(ni);
        if (wetRiverId[ni] !== -1) hasRiver = true;
        const dHere = Math.max(0, Number.isFinite(waterSurface[ni]) ? waterSurface[ni] - heights[ni] : 0, waterDepth[ni]);
        if (dHere > maxDepth) maxDepth = dHere;
      };
      if (x > 0) checkNb(idx - 1);
      if (x + 1 < gridSize) checkNb(idx + 1);
      if (z > 0) checkNb(idx - gridSize);
      if (z + 1 < gridSize) checkNb(idx + gridSize);
    }

    // Never cull explicit river channels; cull tiny/shallow standing puddles
    if (hasRiver) continue;
    const areaM2 = comp.length * cellAreaM2;
    if (areaM2 < minAreaM2 || maxDepth < minDepthM) {
      for (let k = 0; k < comp.length; k++) {
        const ci = comp[k];
        isWet[ci] = 0;
        waterSurface[ci] = Number.NaN;
        waterDepth[ci] = 0;
        waterSpeed[ci] = 0;
        heights[ci] = baseHeights[ci];
      }
    }
  }
}

/**
 * Applies non-cumulative height sliders, simplified stream-power river/valley erosion,
 * and computes smooth beaches & banks (gravel, sand, mud, rock, reeds) for ALL water types.
 */
export function buildRiversAndCarve(
  analysis: FlowAnalysis | null,
  originalHeights: Float32Array,
  biomeMask: Uint8Array,
  gridSize: number,
  sizeM: number,
  spacingM: number,
  minElev: number,
  maxElev: number,
  sliders: MapSliderParams,
  precomputedRivers?: MapRiverPath[],
  onProgress?: (frac: number) => void,
  waterEdits: UserWaterEdit[] = [],
  precomputedLakes?: ComputedLakeMesh[],
  imageryWater?: ImageryWaterGrid,
  riverOverrides?: Record<number, RiverClassOverride>,
  oceanOptions?: {
    oceanMask?: Uint8Array;
    oceanMaskSize?: number;
    sandyMudBeachMask?: Uint8Array;
    sandyMudBeachMaskSize?: number;
    lat?: number;
  },
): RiverCarveResult {
  const total = gridSize * gridSize;
  const half = sizeM * 0.5;
  const span = Math.max(1, maxElev - minElev);
  const heights = new Float32Array(total);
  const waterDepth = new Float32Array(total);
  const waterSurface = new Float32Array(total).fill(NaN);
  const waterSpeed = new Float32Array(total);
  const bankMask = new Uint8Array(total);
  const bankWeight = new Float32Array(total);
  const seaLevelY = sliders.seaLevelEnabled ? minElev + sliders.seaLevelOffsetM : null;
  const autoOceanEnabled = sliders.autoOcean !== false;

  // 1. Base non-cumulative slider transform from immutable originalHeights
  let outMin = Infinity;
  let outMax = -Infinity;
  for (let i = 0; i < total; i++) {
    const h = transformElevWithSliders(originalHeights[i], minElev, maxElev, sliders);
    heights[i] = h;
    if (h < outMin) outMin = h;
    if (h > outMax) outMax = h;
  }
  onProgress?.(0.15);

  // 2. Reuse exact river & lake paths if provided (so preview & final world match identically)
  let rivers: MapRiverPath[];
  const lakes: ComputedLakeMesh[] = [];
  const editMetas: UserEditMeta[] = [];
  const editsById = new Map<string, UserPondEdit | UserFillLakeEdit>();
  for (const e of waterEdits) {
    if (e.type === 'pond' || e.type === 'fillLake') editsById.set(e.id, e);
  }

  if (precomputedRivers && precomputedLakes) {
    rivers = precomputedRivers;
    lakes.push(...precomputedLakes);
  } else {
    const autoRivers =
      precomputedRivers ??
      (sliders.autoRivers && analysis
        ? extractRiverPaths(
            analysis,
            sizeM,
            originalHeights,
            gridSize,
            minElev,
            maxElev,
            sliders,
            sliders.matchRealWidth ? imageryWater : undefined,
            riverOverrides,
          )
        : []);
    rivers = [...autoRivers];
    let nextRiverId = 1_000_000;

    for (const edit of waterEdits) {
      if (edit.type === 'river' && analysis) {
        const res = computeUserRiverPath(
          edit,
          analysis,
          originalHeights,
          gridSize,
          sizeM,
          minElev,
          maxElev,
          sliders,
          autoRivers,
          nextRiverId++,
        );
        if (res.river) rivers.push(res.river);
        editMetas.push(res.meta);
      } else if (edit.type === 'fillLake' && analysis) {
        const res = computeFillLake(edit, analysis, minElev, maxElev, sliders, nextRiverId++);
        if (res.lake) lakes.push(res.lake);
        if (res.outflow) rivers.push(res.outflow);
        editMetas.push(res.meta);
      } else if (edit.type === 'pond') {
        const res = computePondLake(edit, originalHeights, gridSize, sizeM, minElev, maxElev, sliders);
        if (res.lake) lakes.push(res.lake);
        editMetas.push(res.meta);
      }
    }
    if (precomputedLakes) {
      lakes.length = 0;
      lakes.push(...precomputedLakes);
    } else if (sliders.autoRivers && sliders.riverDensity > 0.02) {
      const autoLakes = extractNaturalLakes({
        analysis,
        baseHeights: heights,
        gridSize,
        sizeM,
        spacingM,
        minElev,
        maxElev,
        sliders,
        rivers,
        existingLakes: lakes,
      });
      for (const al of autoLakes) lakes.push(al);
    }
  }
  onProgress?.(0.32);

  // 1b. Resolve auto-detected ocean mask + user Ocean tool flood-fill edits
  const userOceanEdits: UserOceanEdit[] = [];
  for (const e of waterEdits) {
    if (e.type === 'ocean') userOceanEdits.push(e);
  }
  const srcOcean = oceanOptions?.oceanMask;
  const srcOceanSize = oceanOptions?.oceanMaskSize ?? 0;
  let autoDetectedOceanCoverage = 0;
  if (srcOcean && srcOceanSize >= 2 && srcOcean.length >= srcOceanSize * srcOceanSize) {
    let rawSum = 0;
    const rawTotal = srcOceanSize * srcOceanSize;
    for (let i = 0; i < rawTotal; i++) {
      if (srcOcean[i] === 1) rawSum++;
    }
    autoDetectedOceanCoverage = rawSum / Math.max(1, rawTotal);
  }

  let activeOceanMask: Uint8Array | undefined;
  let oceanLevelY: number | null = null;
  let detectedOceanCoverage = 0;
  const wantsAutoOcean = autoOceanEnabled && autoDetectedOceanCoverage > 0 && !!srcOcean && srcOceanSize >= 2;

  if (wantsAutoOcean || userOceanEdits.length > 0) {
    activeOceanMask = new Uint8Array(total);
    let oceanCellCount = 0;

    if (wantsAutoOcean && srcOcean) {
      // Smooth the coarse binary oceanMask (e.g. 256x256 -> ~27 m/px on a 7 km map) into a continuous
      // coverage field before upsampling so straight axis-aligned box edges & 90° corners round smoothly
      // into natural island coastlines, headlands, and coves (no TrackMania-style rectangular blocks).
      const srcN = srcOceanSize;
      const srcTotal = srcN * srcN;
      const srcCellM = sizeM / Math.max(1, srcN - 1);
      const blurA = new Float32Array(srcTotal);
      const blurB = new Float32Array(srcTotal);
      for (let i = 0; i < srcTotal; i++) {
        blurA[i] = srcOcean[i] === 1 ? 1 : 0;
      }
      const blurPasses = srcCellM >= 20 ? 3 : srcCellM >= 10 ? 2 : 1;
      for (let pass = 0; pass < blurPasses; pass++) {
        // Horizontal [1, 2, 1] / 4
        for (let z = 0; z < srcN; z++) {
          const row = z * srcN;
          for (let x = 0; x < srcN; x++) {
            const xL = x > 0 ? x - 1 : 0;
            const xR = x + 1 < srcN ? x + 1 : srcN - 1;
            blurB[row + x] = (blurA[row + xL] + blurA[row + x] * 2 + blurA[row + xR]) * 0.25;
          }
        }
        // Vertical [1, 2, 1] / 4
        for (let z = 0; z < srcN; z++) {
          const zU = z > 0 ? z - 1 : 0;
          const zD = z + 1 < srcN ? z + 1 : srcN - 1;
          const row = z * srcN;
          const rowU = zU * srcN;
          const rowD = zD * srcN;
          for (let x = 0; x < srcN; x++) {
            blurA[row + x] = (blurB[rowU + x] + blurB[row + x] * 2 + blurB[rowD + x]) * 0.25;
          }
        }
      }

      const sampleBlurredOcean = (gx: number, gz: number): number => {
        const fx = clamp(gx, 0, srcN - 1);
        const fz = clamp(gz, 0, srcN - 1);
        const x0 = Math.floor(fx);
        const z0 = Math.floor(fz);
        const x1 = Math.min(srcN - 1, x0 + 1);
        const z1 = Math.min(srcN - 1, z0 + 1);
        const tx = fx - x0;
        const tz = fz - z0;
        const v00 = blurA[z0 * srcN + x0];
        const v10 = blurA[z0 * srcN + x1];
        const v01 = blurA[z1 * srcN + x0];
        const v11 = blurA[z1 * srcN + x1];
        return lerp(lerp(v00, v10, tx), lerp(v01, v11, tx), tz);
      };

      // Subtle domain-warped coastal contour modulation (only in the 0.08..0.92 transition band)
      // to break up remaining straight horizontal/vertical stretches into gentle rocky coves & capes
      // without warping inland terrain or inventing artificial islets.
      const warpAmpSrcPx = srcCellM > 6 ? clamp(0.42 * (srcCellM / Math.max(10, srcCellM)), 0, 0.44) : 0;
      const sampleElevs: number[] = [];
      const stride = Math.max(1, Math.floor(total / 8192));
      for (let z = 0; z < gridSize; z++) {
        const fzBase = (z / Math.max(1, gridSize - 1)) * (srcN - 1);
        const wz = -half + (z / Math.max(1, gridSize - 1)) * sizeM;
        const row = z * gridSize;
        for (let x = 0; x < gridSize; x++) {
          const fxBase = (x / Math.max(1, gridSize - 1)) * (srcN - 1);
          let cov = sampleBlurredOcean(fxBase, fzBase);
          if (warpAmpSrcPx > 0 && cov > 0.08 && cov < 0.92) {
            const wx = -half + (x / Math.max(1, gridSize - 1)) * sizeM;
            const edgeWt = Math.sin(clamp((cov - 0.08) / 0.84, 0, 1) * Math.PI);
            const wxOff =
              (Math.sin(wz * 0.026 + Math.cos(wx * 0.021) * 1.1) * 0.64 +
                Math.cos(wz * 0.072 - wx * 0.058) * 0.36) *
              warpAmpSrcPx *
              edgeWt;
            const wzOff =
              (Math.cos(wx * 0.024 - Math.sin(wz * 0.023) * 1.1) * 0.64 +
                Math.sin(wx * 0.068 + wz * 0.061) * 0.36) *
              warpAmpSrcPx *
              edgeWt;
            cov = sampleBlurredOcean(fxBase + wxOff, fzBase + wzOff);
          }
          if (cov >= 0.5) {
            const idx = row + x;
            activeOceanMask[idx] = 1;
            oceanCellCount++;
            if ((idx % stride) === 0) sampleElevs.push(heights[idx]);
          }
        }
      }
      if (sampleElevs.length > 0) {
        sampleElevs.sort((a, b) => a - b);
        const med = sampleElevs[sampleElevs.length >> 1];
        const p75 = sampleElevs[Math.min(sampleElevs.length - 1, Math.floor(sampleElevs.length * 0.75))];
        const baseOceanY = Math.min(med + 1.4, Math.max(med + 0.35, p75 + 0.25));
        oceanLevelY = seaLevelY !== null ? Math.max(seaLevelY, baseOceanY) : baseOceanY;
      }
    }

    if (userOceanEdits.length > 0) {
      const vis = new Uint8Array(total);
      const q = new Int32Array(total);
      for (const edit of userOceanEdits) {
        const targetY = transformElevWithSliders(edit.waterLevelM, minElev, maxElev, sliders);
        const sx0 = clamp(Math.round(((edit.seed.x + half) / sizeM) * (gridSize - 1)), 0, gridSize - 1);
        const sz0 = clamp(Math.round(((edit.seed.z + half) / sizeM) * (gridSize - 1)), 0, gridSize - 1);
        let seedIdx = sz0 * gridSize + sx0;
        if (heights[seedIdx] > targetY) {
          // Search a tiny local radius for the lowest nearby cell if clicked on the shoreline
          let bestH = heights[seedIdx];
          const searchR = Math.max(2, Math.round(60 / Math.max(1, spacingM)));
          for (let dz = -searchR; dz <= searchR; dz++) {
            const nz = sz0 + dz;
            if (nz < 0 || nz >= gridSize) continue;
            for (let dx = -searchR; dx <= searchR; dx++) {
              const nx = sx0 + dx;
              if (nx < 0 || nx >= gridSize) continue;
              const ni = nz * gridSize + nx;
              if (heights[ni] < bestH) {
                bestH = heights[ni];
                seedIdx = ni;
              }
            }
          }
        }
        let flooded = 0;
        if (heights[seedIdx] <= targetY + 0.05) {
          vis.fill(0);
          let head = 0;
          let tail = 0;
          vis[seedIdx] = 1;
          q[tail++] = seedIdx;
          while (head < tail) {
            const u = q[head++];
            if (activeOceanMask[u] === 0) {
              activeOceanMask[u] = 1;
              oceanCellCount++;
            }
            flooded++;
            const ux = u % gridSize;
            const uz = (u / gridSize) | 0;
            if (ux > 0 && !vis[u - 1] && heights[u - 1] <= targetY) {
              vis[u - 1] = 1;
              q[tail++] = u - 1;
            }
            if (ux + 1 < gridSize && !vis[u + 1] && heights[u + 1] <= targetY) {
              vis[u + 1] = 1;
              q[tail++] = u + 1;
            }
            if (uz > 0 && !vis[u - gridSize] && heights[u - gridSize] <= targetY) {
              vis[u - gridSize] = 1;
              q[tail++] = u - gridSize;
            }
            if (uz + 1 < gridSize && !vis[u + gridSize] && heights[u + gridSize] <= targetY) {
              vis[u + gridSize] = 1;
              q[tail++] = u + gridSize;
            }
          }
        }
        if (flooded > 0) {
          oceanLevelY = oceanLevelY !== null ? Math.max(oceanLevelY, targetY) : targetY;
          if (seaLevelY !== null && seaLevelY > oceanLevelY) oceanLevelY = seaLevelY;
        }
        editMetas.push({
          id: edit.id,
          type: 'ocean',
          waterLevelM: Math.round(targetY * 10) / 10,
          floodedCells: flooded,
        });
      }
    }

    if (oceanCellCount > 0 && oceanLevelY !== null) {
      detectedOceanCoverage = oceanCellCount / Math.max(1, total);
    } else {
      activeOceanMask = undefined;
      oceanLevelY = null;
    }
  }
  const hasActiveOcean = !!activeOceanMask && oceanLevelY !== null;

  // Fast dry path: ZERO water sources -> untouched terrain heights, zero banks, zero SDF/tiles
  if (rivers.length === 0 && lakes.length === 0 && seaLevelY === null && !hasActiveOcean) {
    const sdfSize = Math.min(gridSize, 320);
    const waterSdf = new Float32Array(sdfSize * sdfSize).fill(WATER_SDF_INF);
    const waterSdfLevel = new Float32Array(sdfSize * sdfSize).fill(Number.NaN);
    onProgress?.(1.0);
    return {
      rivers: [],
      lakes: [],
      editMetas,
      heights,
      waterDepth,
      waterSurface,
      waterSdfSize: sdfSize,
      waterSdf,
      waterSdfLevel,
      waterTileMeta: undefined,
      waterTiles: [],
      bankMask,
      bankWeight,
      outMin: Number.isFinite(outMin) ? outMin : minElev,
      outMax: Number.isFinite(outMax) ? outMax : maxElev,
      seaLevelY: null,
      oceanLevelY: null,
      detectedOceanCoverage: 0,
      autoDetectedOceanCoverage,
    };
  }

  // Snapshot unmodified slider-transformed heights so culled puddles restore cleanly
  const baseHeights = new Float32Array(heights);

  // 3. TWO-PASS CARVING & BANK SHAPING (Pass A: ALL water beds first; Pass B: dry banks ONLY)
  const erosion = clamp(sliders.erosionStrength, 0, 2.5);
  const beachMult = clamp(sliders.beachWidth, 0, 3.0);
  const isWet = new Uint8Array(total);
  const wetRiverId = new Int32Array(total).fill(-1);
  const wetBestDist = new Float32Array(total).fill(Infinity);
  const bedTargetY = new Float32Array(total).fill(Infinity);
  const riverSurfY = new Float32Array(total).fill(Infinity);
  const riverSpdAt = new Float32Array(total);

  // Smooth distance-weighted dry-bank valley lowering (prevents Voronoi cliffs between creeks
  // and wide main rivers) + closest-river core edge protection for floating-edge invariants.
  const dryRiverId = new Int32Array(total).fill(-1);
  const dryBestShore = new Float32Array(total).fill(Infinity);
  const dryBestCoreY = new Float32Array(total).fill(-Infinity);
  const dryAltCoreY = new Float32Array(total).fill(-Infinity);
  const valleyLowerWt = new Float32Array(total);
  const valleyLowerSum = new Float32Array(total);
  const bankRaiseY = new Float32Array(total).fill(-Infinity);
  const bankDistBest = new Float32Array(total).fill(Infinity);
  const bankMaxWidth = new Float32Array(total);
  const bankRefSpeed = new Float32Array(total);
  const drySmoothMask = new Uint8Array(total);

  // Enforce minimum visible width for carving & mesh: 8 m in final world, >= 1.5 cells in coarser preview
  const isCoarsePreview = spacingM > 6;
  const minVisibleWidthM = isCoarsePreview
    ? Math.max(MIN_VISIBLE_RIVER_WIDTH_M, spacingM * 1.5)
    : MIN_VISIBLE_RIVER_WIDTH_M;
  const interiorShoreM = Math.max(spacingM * 0.95, 3.8);
  const bankCoreM = Math.max(spacingM * 1.65, 6.0);
  const bankEdgeClearM = 0.34;

  // Network-wide non-increasing alignment for lake inlets/outlets & user rivers
  const isInsideLake = (lake: ComputedLakeMesh, wx: number, wz: number): boolean => {
    if (lake.type === 'fillLake' && lake.mask && lake.maskBounds) {
      return isPointInLakeMask(lake.mask, lake.maskBounds, wx, wz);
    }
    if (lake.type === 'pond' && lake.outline.length >= 3) {
      let inside = false;
      const poly = lake.outline;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i];
        const b = poly[j];
        if ((a.z > wz) !== (b.z > wz) && wx < ((b.x - a.x) * (wz - a.z)) / (b.z - a.z + 1e-9) + a.x) {
          inside = !inside;
        }
      }
      return inside;
    }
    return false;
  };

  // Keep auto lakes subsumed below sea level aligned to seaLevelY (no sunken pits inside sea)
  if (seaLevelY !== null) {
    for (const lake of lakes) {
      if (lake.isAuto && lake.levelM < seaLevelY) lake.levelM = seaLevelY;
    }
  }

  // Helper to check if two lake footprints overlap or touch within a small margin
  const lakesOverlap = (a: ComputedLakeMesh, b: ComputedLakeMesh): boolean => {
    const padM = spacingM * 1.5;
    const getBox = (l: ComputedLakeMesh) => {
      if (l.type === 'fillLake' && l.maskBounds) {
        const mb = l.maskBounds;
        return { minX: mb.minX - padM, maxX: mb.minX + mb.sizeM + padM, minZ: mb.minZ - padM, maxZ: mb.minZ + mb.sizeM + padM };
      }
      let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity;
      for (const p of l.outline) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.z < minZ) minZ = p.z;
        if (p.z > maxZ) maxZ = p.z;
      }
      return { minX: minX - padM, maxX: maxX + padM, minZ: minZ - padM, maxZ: maxZ + padM };
    };
    const ba = getBox(a);
    const bb = getBox(b);
    if (ba.maxX < bb.minX || ba.minX > bb.maxX || ba.maxZ < bb.minZ || ba.minZ > bb.maxZ) return false;
    const minX = Math.max(ba.minX, bb.minX);
    const maxX = Math.min(ba.maxX, bb.maxX);
    const minZ = Math.max(ba.minZ, bb.minZ);
    const maxZ = Math.min(ba.maxZ, bb.maxZ);
    const step = Math.max(spacingM, Math.max(maxX - minX, maxZ - minZ) / 48);
    for (let z = minZ; z <= maxZ; z += step) {
      for (let x = minX; x <= maxX; x += step) {
        if (isInsideLake(a, x, z) && isInsideLake(b, x, z)) return true;
      }
    }
    return false;
  };

  for (let pass = 0; pass < 3; pass++) {
    // 1. Reconcile overlapping/connected lakes so no binary-edge vertical water wall exists between them
    for (let i = 0; i < lakes.length; i++) {
      for (let j = i + 1; j < lakes.length; j++) {
        const la = lakes[i];
        const lb = lakes[j];
        if (Math.abs(la.levelM - lb.levelM) <= 0.05) continue;
        if (lakesOverlap(la, lb)) {
          const unified = Math.min(la.levelM, lb.levelM);
          la.levelM = unified;
          lb.levelM = unified;
        }
      }
    }

    // 2. Reconcile rivers with ALL lakes they enter, exit, OR flow straight through
    for (const lake of lakes) {
      for (const r of rivers) {
        const pts = r.points;
        if (pts.length === 0) continue;
        const startPt = pts[0];
        const endPt = pts[pts.length - 1];

        // Track any river points crossing/inside this lake
        let anyInside = false;
        let minInsideY = Infinity;
        let firstInsideIdx = -1;
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i];
          if (r.editId !== lake.editId && isInsideLake(lake, p.x, p.z)) {
            anyInside = true;
            if (firstInsideIdx === -1) firstInsideIdx = i;
            if (p.y < minInsideY) minInsideY = p.y;
          }
        }

        // Inlet: river ends inside lake while starting outside -> lake cannot sit above its inlet
        if (r.editId !== lake.editId && isInsideLake(lake, endPt.x, endPt.z) && !isInsideLake(lake, startPt.x, startPt.z)) {
          if (endPt.y < lake.levelM) lake.levelM = endPt.y;
        }

        // River crossing/passing through an auto lake: never leave an elevated lake hanging above the river
        if (anyInside) {
          if (lake.isAuto && minInsideY < lake.levelM) {
            lake.levelM = minInsideY;
          }
          // River points inside the lake sit at <= lake.levelM (never perched above the lake basin)
          let loweredEntry = false;
          for (let i = firstInsideIdx; i < pts.length; i++) {
            if (isInsideLake(lake, pts[i].x, pts[i].z) && pts[i].y > lake.levelM) {
              pts[i].y = lake.levelM;
              if (i === firstInsideIdx) loweredEntry = true;
            }
          }
          // Grade upstream approach smoothly at <= 6% slope so lowering the river into the lake
          // never creates an abrupt vertical waterfall step right at the lake edge.
          if (loweredEntry && firstInsideIdx > 0) {
            const maxApproachGrade = 0.06;
            for (let i = firstInsideIdx - 1; i >= 0; i--) {
              const segLen = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z);
              const maxUpY = pts[i + 1].y + segLen * maxApproachGrade;
              if (pts[i].y > maxUpY) pts[i].y = maxUpY;
              else break;
            }
          }
        }

        // Outlet: starts near overflow point -> start <= lake.levelM
        if (
          lake.overflowPoint &&
          Math.hypot(startPt.x - lake.overflowPoint.x, startPt.z - lake.overflowPoint.z) <= spacingM * 6
        ) {
          startPt.y = Math.min(startPt.y, lake.levelM);
        }

        for (let i = 1; i < pts.length; i++) {
          if (pts[i].y > pts[i - 1].y) pts[i].y = pts[i - 1].y;
        }
      }
    }
  }
  for (const r of rivers) {
    for (let i = 1; i < r.points.length; i++) {
      if (r.points[i].y > r.points[i - 1].y) r.points[i].y = r.points[i - 1].y;
    }
  }

  // ---- PASS A: Identify ALL wet cells & carve ALL river/lake/pond/sea beds FIRST ----
  for (let ri = 0; ri < rivers.length; ri++) {
    const r = rivers[ri];
    const pts = r.points;
    for (let si = 0; si < pts.length - 1; si++) {
      const a = pts[si];
      const b = pts[si + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const segLenSq = dx * dx + dz * dz;
      if (segLenSq < 1e-4) continue;
      const segLen = Math.sqrt(segLenSq);
      const nx = -dz / segLen;
      const nz = dx / segLen;

      const maxW = Math.max(a.widthM, b.widthM, minVisibleWidthM);
      const avgSlope = (a.slope + b.slope) * 0.5;
      const slopeFactor = clamp(avgSlope / 0.16, 0, 1);
      const rPad = maxW * 0.5 + spacingM * 0.5;

      const minX = Math.min(a.x, b.x) - rPad;
      const maxX = Math.max(a.x, b.x) + rPad;
      const minZ = Math.min(a.z, b.z) - rPad;
      const maxZ = Math.max(a.z, b.z) + rPad;
      if (maxX < -half || minX > half || maxZ < -half || minZ > half) continue;

      const ix0 = Math.max(0, Math.floor(((minX + half) / sizeM) * (gridSize - 1)));
      const ix1 = Math.min(gridSize - 1, Math.ceil(((maxX + half) / sizeM) * (gridSize - 1)));
      const iz0 = Math.max(0, Math.floor(((minZ + half) / sizeM) * (gridSize - 1)));
      const iz1 = Math.min(gridSize - 1, Math.ceil(((maxZ + half) / sizeM) * (gridSize - 1)));

      const ka = a.curvature ?? 0;
      const kb = b.curvature ?? 0;

      for (let iz = iz0; iz <= iz1; iz++) {
        const wz = -half + (iz / (gridSize - 1)) * sizeM;
        const row = iz * gridSize;
        for (let ix = ix0; ix <= ix1; ix++) {
          const wx = -half + (ix / (gridSize - 1)) * sizeM;
          const rawT = ((wx - a.x) * dx + (wz - a.z) * dz) / segLenSq;
          const t = clamp(rawT, 0, 1);
          const ox = wx - (a.x + dx * t);
          const oz = wz - (a.z + dz * t);
          const dist = Math.hypot(ox, oz);

          const w = Math.max(minVisibleWidthM, lerp(a.widthM, b.widthM, t));
          const halfW = w * 0.5;
          if (dist > halfW) continue;

          const beyond = rawT < 0 ? -rawT * segLen : rawT > 1 ? (rawT - 1) * segLen : 0;
          const effDist = dist + beyond * 4.0;

          const idx = row + ix;
          const d = lerp(a.depthM, b.depthM, t);
          const surfY = lerp(a.y, b.y, t);
          const spd = lerp(a.speed, b.speed, t);

          // Deepest in middle and on outside of bends; shallow near edges; real bed even with erosion=0
          const u = dist / Math.max(1e-3, halfW);
          const k = lerp(ka, kb, t);
          const signedSide = (ox * nx + oz * nz) / Math.max(1e-3, halfW);
          const bendBias = clamp(-k * halfW * 3.0 * signedSide, -0.35, 0.55);
          const bedProfile = Math.pow(Math.max(0, 1 - u * u), lerp(0.82, 0.62, slopeFactor));
          const rawDepth = d * bedProfile * clamp(1 + bendBias * (1 - u * 0.45), 0.55, 1.45);
          const shoreInsetM = halfW - dist;
          // Ensure every interior wet point sits >= 0.35 m below water (smooth taper at immediate shoreline)
          const minBedDepth = shoreInsetM >= interiorShoreM ? 0.38 : lerp(0.18, 0.38, clamp(shoreInsetM / interiorShoreM, 0, 1));
          const localDepth = Math.max(minBedDepth, rawDepth);
          const targetY = surfY - localDepth;

          const prevRid = wetRiverId[idx];
          if (prevRid === -1) {
            isWet[idx] = 1;
            wetRiverId[idx] = ri;
            wetBestDist[idx] = effDist;
            bedTargetY[idx] = targetY;
            riverSurfY[idx] = surfY;
            riverSpdAt[idx] = spd;
          } else if (effDist < wetBestDist[idx] - 1e-4) {
            // Prefer non-endcap interior projections across both same-river bends and split confluence reaches
            wetRiverId[idx] = ri;
            wetBestDist[idx] = effDist;
            bedTargetY[idx] = ri === prevRid ? targetY : Math.min(bedTargetY[idx], targetY);
            riverSurfY[idx] = surfY;
            riverSpdAt[idx] = spd;
          } else if (ri !== prevRid && targetY < bedTargetY[idx] && beyond < 1.0) {
            bedTargetY[idx] = targetY;
          }
        }
      }
    }
    if (onProgress && (ri & 15) === 0) onProgress(0.32 + 0.24 * (ri / Math.max(1, rivers.length)));
  }

  // Apply river bed carvings FIRST (always lowers bed below water, even with erosion=0)
  for (let i = 0; i < total; i++) {
    if (bedTargetY[i] < Infinity && bedTargetY[i] < heights[i]) {
      waterDepth[i] = Math.max(waterDepth[i], heights[i] - bedTargetY[i]);
      heights[i] = bedTargetY[i];
    }
    if (riverSurfY[i] < Infinity) {
      waterSurface[i] = riverSurfY[i];
      waterSpeed[i] = riverSpdAt[i];
      waterDepth[i] = Math.max(waterDepth[i], Math.max(0, riverSurfY[i] - heights[i]));
    }
  }

  // Mark & carve lake/pond beds (Pass A)
  if (lakes.length > 0) {
    markAndCarveLakeBeds(
      lakes,
      editsById,
      heights,
      waterDepth,
      waterSurface,
      waterSpeed,
      isWet,
      gridSize,
      sizeM,
      spacingM,
    );
  }

  // Mark & carve sea level bed (Pass A)
  if (seaLevelY !== null) {
    for (let z = 0; z < gridSize; z++) {
      const row = z * gridSize;
      for (let x = 0; x < gridSize; x++) {
        const idx = row + x;
        if (heights[idx] <= seaLevelY) {
          isWet[idx] = 1;
          if (Number.isNaN(waterSurface[idx]) || seaLevelY > waterSurface[idx]) {
            waterSurface[idx] = seaLevelY;
            waterSpeed[idx] = 0.25;
          }
        }
      }
    }
    // Ensure interior wet sea cells sit at least 0.35 m below seaLevelY
    for (let z = 1; z < gridSize - 1; z++) {
      const row = z * gridSize;
      for (let x = 1; x < gridSize - 1; x++) {
        const idx = row + x;
        if (!isWet[idx] || waterSurface[idx] !== seaLevelY) continue;
        const interior =
          isWet[idx - 1] && isWet[idx + 1] && isWet[idx - gridSize] && isWet[idx + gridSize];
        if (interior && heights[idx] > seaLevelY - 0.38) {
          waterDepth[idx] = Math.max(waterDepth[idx], heights[idx] - (seaLevelY - 0.38));
          heights[idx] = seaLevelY - 0.38;
        }
      }
    }
  }

  // Mark & carve confirmed auto/user ocean bed and/or manual sea-level basin (Pass A)
  // with smooth Euclidean shelf -> drop-off -> deep basin bathymetry.
  const bathySeaY =
    hasActiveOcean && oceanLevelY !== null
      ? (seaLevelY !== null ? Math.max(seaLevelY, oceanLevelY) : oceanLevelY)
      : seaLevelY;
  if (bathySeaY !== null) {
    const isSeaBathy = new Uint8Array(total);
    let seaBathyCount = 0;
    for (let i = 0; i < total; i++) {
      const inOceanMask = hasActiveOcean && activeOceanMask && activeOceanMask[i] === 1;
      const inManualSea =
        seaLevelY !== null &&
        isWet[i] === 1 &&
        Number.isFinite(waterSurface[i]) &&
        Math.abs(waterSurface[i] - seaLevelY) < 0.35;
      if (inOceanMask || inManualSea) {
        isSeaBathy[i] = 1;
        seaBathyCount++;
        isWet[i] = 1;
        if (Number.isNaN(waterSurface[i]) || bathySeaY > waterSurface[i]) {
          waterSurface[i] = bathySeaY;
          waterSpeed[i] = 0.25;
        }
      }
    }

    if (seaBathyCount > 0) {
      const maxShoreDistM = 420;
      const shoreDistM = new Float32Array(total).fill(Infinity);
      const inQ = new Uint8Array(total);
      const q = new Int32Array(total);
      let head = 0;
      let tail = 0;
      let qCount = 0;
      const diagM = spacingM * 1.41421356;
      const pushQ = (idx: number) => {
        if (inQ[idx] || qCount >= total) return;
        inQ[idx] = 1;
        q[tail] = idx;
        tail++;
        if (tail === total) tail = 0;
        qCount++;
      };
      for (let z = 0; z < gridSize; z++) {
        const row = z * gridSize;
        for (let x = 0; x < gridSize; x++) {
          const idx = row + x;
          if (isSeaBathy[idx] !== 1) continue;
          const nearOrtho =
            (x > 0 && isSeaBathy[idx - 1] === 0) ||
            (x + 1 < gridSize && isSeaBathy[idx + 1] === 0) ||
            (z > 0 && isSeaBathy[idx - gridSize] === 0) ||
            (z + 1 < gridSize && isSeaBathy[idx + gridSize] === 0);
          const nearDiag =
            !nearOrtho &&
            ((x > 0 && z > 0 && isSeaBathy[idx - gridSize - 1] === 0) ||
              (x + 1 < gridSize && z > 0 && isSeaBathy[idx - gridSize + 1] === 0) ||
              (x > 0 && z + 1 < gridSize && isSeaBathy[idx + gridSize - 1] === 0) ||
              (x + 1 < gridSize && z + 1 < gridSize && isSeaBathy[idx + gridSize + 1] === 0));
          if (nearOrtho || nearDiag) {
            shoreDistM[idx] = nearOrtho ? spacingM * 0.5 : diagM * 0.5;
            pushQ(idx);
          }
        }
      }
      while (qCount > 0) {
        const u = q[head];
        head++;
        if (head === total) head = 0;
        qCount--;
        inQ[u] = 0;
        const du = shoreDistM[u];
        if (du >= maxShoreDistM) continue;
        const ux = u % gridSize;
        const uz = (u / gridSize) | 0;
        const tryRelax = (v: number, stepM: number) => {
          if (isSeaBathy[v] !== 1) return;
          const nd = du + stepM;
          if (nd < shoreDistM[v] && nd <= maxShoreDistM) {
            shoreDistM[v] = nd;
            pushQ(v);
          }
        };
        if (ux > 0) tryRelax(u - 1, spacingM);
        if (ux + 1 < gridSize) tryRelax(u + 1, spacingM);
        if (uz > 0) tryRelax(u - gridSize, spacingM);
        if (uz + 1 < gridSize) tryRelax(u + gridSize, spacingM);
        if (ux > 0 && uz > 0) tryRelax(u - gridSize - 1, diagM);
        if (ux + 1 < gridSize && uz > 0) tryRelax(u - gridSize + 1, diagM);
        if (ux > 0 && uz + 1 < gridSize) tryRelax(u + gridSize - 1, diagM);
        if (ux + 1 < gridSize && uz + 1 < gridSize) tryRelax(u + gridSize + 1, diagM);
      }
      for (let z = 0; z < gridSize; z++) {
        const row = z * gridSize;
        const wz = -half + (z / Math.max(1, gridSize - 1)) * sizeM;
        for (let x = 0; x < gridSize; x++) {
          const i = row + x;
          if (isSeaBathy[i] !== 1) continue;
          const wx = -half + (x / Math.max(1, gridSize - 1)) * sizeM;
          const distM = Number.isFinite(shoreDistM[i]) ? shoreDistM[i] : maxShoreDistM;
          let targetDepth: number;
          if (distM <= 32) {
            // Smooth walkable shallow shelf rolling gently off curved shorelines (0.28 m -> 4.2 m)
            const t = smoothstep(0, 32, distM);
            targetDepth = lerp(0.28, 4.2, t);
          } else if (distM <= 165) {
            // Coastal / lake drop-off (4.2 m -> 18.0 m)
            const t = smoothstep(32, 165, distM);
            targetDepth = lerp(4.2, 18.0, t);
          } else {
            // Deep open sea / basin (18.0 m -> 38.0 m)
            const t = smoothstep(165, maxShoreDistM, distM);
            targetDepth = lerp(18.0, 38.0, t);
          }
          // Subtle organic seabed ridges & hollows offshore (never raises shallow waterline)
          const reliefMask = smoothstep(28, 120, distM);
          const ridge =
            (Math.sin(wx * 0.011 + Math.cos(wz * 0.009) * 1.4) * 0.6 +
              Math.cos(wz * 0.023 - Math.sin(wx * 0.019) * 1.2) * 0.4) *
            3.8 *
            reliefMask;
          targetDepth = Math.max(0.28, targetDepth + ridge);
          const maxBedY = bathySeaY - targetDepth;
          if (heights[i] > maxBedY) {
            heights[i] = maxBedY;
          }
          waterDepth[i] = Math.max(waterDepth[i], bathySeaY - heights[i]);
        }
      }
    }
  }

  // Filter out tiny/shallow puddles (< 300 m² or < 0.3 m deep) before any shore shaping or SDF building
  filterSmallShallowPuddles(
    waterSurface,
    waterDepth,
    waterSpeed,
    heights,
    baseHeights,
    isWet,
    wetRiverId,
    gridSize,
    spacingM,
    300,
    0.3,
  );

  // Ensure confirmed ocean cells remain protected even in narrow coves/inlets
  if (hasActiveOcean && activeOceanMask && oceanLevelY !== null) {
    for (let i = 0; i < total; i++) {
      if (activeOceanMask[i] !== 1) continue;
      isWet[i] = 1;
      if (Number.isNaN(waterSurface[i]) || oceanLevelY > waterSurface[i]) {
        waterSurface[i] = oceanLevelY;
        waterSpeed[i] = 0.25;
      }
      const maxBedY = oceanLevelY - 0.5;
      if (heights[i] > maxBedY) heights[i] = maxBedY;
      waterDepth[i] = Math.max(waterDepth[i], oceanLevelY - heights[i]);
    }
  }

  // Drop any standing-water lake/pond completely culled above so no uncarved ghost water tile renders
  if (lakes.length > 0) {
    for (let li = lakes.length - 1; li >= 0; li--) {
      const lk = lakes[li];
      let hasWet = false;
      if (lk.type === 'fillLake' && lk.mask && lk.maskBounds) {
        const mb = lk.maskBounds;
        const cellM = mb.sizeM / Math.max(1, mb.gridSize - 1);
        const ix0 = Math.max(0, Math.floor(((mb.minX - cellM + half) / sizeM) * (gridSize - 1)) - 1);
        const ix1 = Math.min(gridSize - 1, Math.ceil(((mb.minX + mb.sizeM + cellM + half) / sizeM) * (gridSize - 1)) + 1);
        const iz0 = Math.max(0, Math.floor(((mb.minZ - cellM + half) / sizeM) * (gridSize - 1)) - 1);
        const iz1 = Math.min(gridSize - 1, Math.ceil(((mb.minZ + mb.sizeM + cellM + half) / sizeM) * (gridSize - 1)) + 1);
        for (let z = iz0; z <= iz1 && !hasWet; z++) {
          const wz = -half + (z / (gridSize - 1)) * sizeM;
          const row = z * gridSize;
          for (let x = ix0; x <= ix1; x++) {
            const wx = -half + (x / (gridSize - 1)) * sizeM;
            if (isWet[row + x] && isPointInLakeMask(lk.mask, mb, wx, wz)) {
              hasWet = true;
              break;
            }
          }
        }
      } else if (lk.type === 'pond' && lk.outline.length >= 3) {
        let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity;
        for (const p of lk.outline) {
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
          if (p.z < minZ) minZ = p.z;
          if (p.z > maxZ) maxZ = p.z;
        }
        const ix0 = Math.max(0, Math.floor(((minX + half) / sizeM) * (gridSize - 1)));
        const ix1 = Math.min(gridSize - 1, Math.ceil(((maxX + half) / sizeM) * (gridSize - 1)));
        const iz0 = Math.max(0, Math.floor(((minZ + half) / sizeM) * (gridSize - 1)));
        const iz1 = Math.min(gridSize - 1, Math.ceil(((maxZ + half) / sizeM) * (gridSize - 1)));
        for (let z = iz0; z <= iz1 && !hasWet; z++) {
          const row = z * gridSize;
          for (let x = ix0; x <= ix1; x++) {
            if (isWet[row + x]) {
              hasWet = true;
              break;
            }
          }
        }
      } else {
        hasWet = true;
      }
      if (!hasWet) lakes.splice(li, 1);
    }
  }

  onProgress?.(0.62);

  // ---- PASS B: Smooth distance-weighted bank & valley apron shaping for DRY cells ONLY ----
  const inciseStrength = clamp(0.5 + erosion * 0.45, 0.35, 0.95);
  for (let ri = 0; ri < rivers.length; ri++) {
    const r = rivers[ri];
    const pts = r.points;
    for (let si = 0; si < pts.length - 1; si++) {
      const a = pts[si];
      const b = pts[si + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const segLenSq = dx * dx + dz * dz;
      if (segLenSq < 1e-4) continue;

      const maxW = Math.max(a.widthM, b.widthM, minVisibleWidthM);
      const maxHW = maxW * 0.5;
      const avgSlope = (a.slope + b.slope) * 0.5;
      const slopeFactor = clamp(avgSlope / 0.16, 0, 1);

      // Bound shelf & valley apron widths so wide 200-2000 m rivers carve believable valleys
      // without bulldozing 20 m cliffs through neighboring hills or tributary creeks.
      const maxFloorExtra = erosion > 0.01 ? clamp(maxHW * lerp(0.32, 0.12, slopeFactor), 2.5, 16) : clamp(maxHW * 0.06, 1.5, 6);
      const maxApronExtra = erosion > 0.01 ? clamp(maxHW * lerp(1.4, 0.85, slopeFactor) * (0.45 + erosion * 0.55), 14, 140) : clamp(maxHW * 0.5, 10, 40);
      const maxProtectExtra = Math.max(maxFloorExtra + maxApronExtra, clamp(maxHW * 2.5, 42, 90));
      const beachPad = Math.max(spacingM * 1.4, (7.0 + maxW * 0.24) * beachMult);
      const smoothPad = Math.max(28, Math.min(84, maxHW * 0.9));
      const influenceR = maxHW + Math.max(maxProtectExtra, beachPad, smoothPad, bankCoreM);

      const minX = Math.min(a.x, b.x) - influenceR;
      const maxX = Math.max(a.x, b.x) + influenceR;
      const minZ = Math.min(a.z, b.z) - influenceR;
      const maxZ = Math.max(a.z, b.z) + influenceR;
      if (maxX < -half || minX > half || maxZ < -half || minZ > half) continue;

      const ix0 = Math.max(0, Math.floor(((minX + half) / sizeM) * (gridSize - 1)));
      const ix1 = Math.min(gridSize - 1, Math.ceil(((maxX + half) / sizeM) * (gridSize - 1)));
      const iz0 = Math.max(0, Math.floor(((minZ + half) / sizeM) * (gridSize - 1)));
      const iz1 = Math.min(gridSize - 1, Math.ceil(((maxZ + half) / sizeM) * (gridSize - 1)));

      for (let iz = iz0; iz <= iz1; iz++) {
        const wz = -half + (iz / (gridSize - 1)) * sizeM;
        const row = iz * gridSize;
        for (let ix = ix0; ix <= ix1; ix++) {
          const idx = row + ix;
          if (isWet[idx]) continue; // STRICT: never raise ground inside any river, lake, pond, or sea!
          const wx = -half + (ix / (gridSize - 1)) * sizeM;
          const t = clamp(((wx - a.x) * dx + (wz - a.z) * dz) / segLenSq, 0, 1);
          const dist = Math.hypot(wx - (a.x + dx * t), wz - (a.z + dz * t));

          const w = Math.max(minVisibleWidthM, lerp(a.widthM, b.widthM, t));
          const halfW = w * 0.5;
          const shoreDist = dist - halfW;
          if (shoreDist <= 0) continue;

          const floorExtra = erosion > 0.01 ? clamp(halfW * lerp(0.32, 0.12, slopeFactor), 2.5, 16) : clamp(halfW * 0.06, 1.5, 6);
          const apronExtra = erosion > 0.01 ? clamp(halfW * lerp(1.4, 0.85, slopeFactor) * (0.45 + erosion * 0.55), 14, 140) : clamp(halfW * 0.5, 10, 40);
          const outerExtra = floorExtra + apronExtra;
          const protectExtra = Math.max(outerExtra, clamp(halfW * 2.5, 42, 90));
          const bPad = Math.max(spacingM * 1.6, (7.5 + halfW * 0.55) * beachMult);
          const smoothBandM = Math.max(28, Math.min(84, halfW * 0.9));
          if (shoreDist > Math.max(protectExtra, bPad, bankCoreM, smoothBandM)) continue;

          const surfY = lerp(a.y, b.y, t);
          const spd = lerp(a.speed, b.speed, t);

          if (shoreDist <= Math.max(smoothBandM, protectExtra)) {
            drySmoothMask[idx] = 1;
          }

          // Track nearest shoreline distance for smooth river beaches & banks
          if (shoreDist <= bPad && shoreDist < bankDistBest[idx]) {
            bankDistBest[idx] = shoreDist;
            bankMaxWidth[idx] = bPad;
            bankRefSpeed[idx] = spd;
          }

          // Accumulate smooth distance-weighted valley lowering target across all nearby reaches
          // (with a hillside protection envelope around tributaries so wide rivers never cut
          // vertical Voronoi cliffs along both sides of entering creeks).
          if (shoreDist < protectExtra) {
            const h0 = heights[idx];
            let targetLower = h0;
            if (shoreDist < outerExtra) {
              const apronTop = surfY + Math.min(1.6, bankEdgeClearM + halfW * 0.012);
              if (shoreDist <= floorExtra) {
                const u = shoreDist / Math.max(1e-3, floorExtra);
                targetLower = Math.min(h0, lerp(surfY + bankEdgeClearM, apronTop, smoothstep(0, 1, u)));
              } else {
                const u = (shoreDist - floorExtra) / Math.max(1e-3, apronExtra);
                const incise = lerp(apronTop, h0, smoothstep(0, 1, u));
                targetLower = Math.min(h0, lerp(h0, incise, inciseStrength));
              }
            }
            const fadeOut = 1 - smoothstep(0, 1, shoreDist / Math.max(1e-3, protectExtra));
            const prox = 1 / (1 + shoreDist * 0.045);
            const wt = fadeOut * prox * prox;
            if (wt > 1e-6) {
              valleyLowerWt[idx] += wt;
              valleyLowerSum[idx] += wt * targetLower;
            }
          }

          const prevRid = dryRiverId[idx];
          if (shoreDist < dryBestShore[idx] - 1e-4) {
            // Preserve the old closest river's bank minimum if it came from a DIFFERENT river
            // (so two close rivers at different heights both keep their tucked edges buried).
            if (prevRid !== -1 && prevRid !== ri && dryBestCoreY[idx] > dryAltCoreY[idx]) {
              dryAltCoreY[idx] = dryBestCoreY[idx];
            }
            dryRiverId[idx] = ri;
            dryBestShore[idx] = shoreDist;
            dryBestCoreY[idx] = shoreDist <= bankCoreM ? surfY + bankEdgeClearM : -Infinity;
          } else if (ri !== prevRid && shoreDist <= bankCoreM) {
            const reqY = surfY + bankEdgeClearM;
            if (reqY > dryAltCoreY[idx]) dryAltCoreY[idx] = reqY;
          }
        }
      }
    }
    if (onProgress && (ri & 15) === 0) onProgress(0.62 + 0.16 * (ri / Math.max(1, rivers.length)));
  }

  // Lake & pond dry banks (Pass B)
  if (lakes.length > 0) {
    shapeLakeBanks(
      lakes,
      editsById,
      heights,
      isWet,
      bankRaiseY,
      bankDistBest,
      bankMaxWidth,
      bankRefSpeed,
      gridSize,
      sizeM,
      spacingM,
      beachMult,
      drySmoothMask,
    );
  }

  // Sea-level & ocean dry shoreline banks (guarantee edges tuck under terrain smoothly)
  const bankSeaY = hasActiveOcean && oceanLevelY !== null
    ? (seaLevelY !== null ? Math.max(seaLevelY, oceanLevelY) : oceanLevelY)
    : seaLevelY;
  if (bankSeaY !== null) {
    for (let z = 0; z < gridSize; z++) {
      const row = z * gridSize;
      for (let x = 0; x < gridSize; x++) {
        const idx = row + x;
        if (isWet[idx]) continue;
        const isSeaNb = (ni: number) =>
          isWet[ni] === 1 &&
          (activeOceanMask?.[ni] === 1 ||
            (Number.isFinite(waterSurface[ni]) && Math.abs(waterSurface[ni] - bankSeaY) < 0.35));
        const adjSea =
          (x > 0 && isSeaNb(idx - 1)) ||
          (x + 1 < gridSize && isSeaNb(idx + 1)) ||
          (z > 0 && isSeaNb(idx - gridSize)) ||
          (z + 1 < gridSize && isSeaNb(idx + gridSize));
        if (adjSea && bankSeaY + bankEdgeClearM > bankRaiseY[idx]) {
          bankRaiseY[idx] = bankSeaY + bankEdgeClearM;
          drySmoothMask[idx] = 1;
        }
      }
    }
  }

  // Combine smoothly blended valley apron lowering & strict edge minimums on DRY cells ONLY
  const minBankClamp = new Float32Array(total).fill(-Infinity);
  for (let i = 0; i < total; i++) {
    if (isWet[i]) continue;
    let h = heights[i];

    const wt = valleyLowerWt[i];
    if (wt > 0) {
      const targetLower = valleyLowerSum[i] / wt;
      if (targetLower < h) h = targetLower;
    }

    const reqMin = Math.max(bankRaiseY[i], dryBestCoreY[i], dryAltCoreY[i]);
    if (reqMin > -Infinity) {
      minBankClamp[i] = reqMin;
      if (reqMin > h) h = reqMin;
    }
    heights[i] = h;
  }

  // 3-pass masked Laplacian smoothing on dry bank cells so slope breaks, bends, confluences,
  // and raised low banks blend seamlessly into surrounding terrain (while staying >= minBankClamp!).
  const smoothBuf = new Float32Array(total);
  for (let pass = 0; pass < 3; pass++) {
    smoothBuf.set(heights);
    for (let z = 1; z < gridSize - 1; z++) {
      const row = z * gridSize;
      for (let x = 1; x < gridSize - 1; x++) {
        const idx = row + x;
        if (isWet[idx] || !drySmoothMask[idx]) continue;
        let sum = heights[idx] * 1.5;
        let wt = 1.5;
        const nL = idx - 1;
        const nR = idx + 1;
        const nU = idx - gridSize;
        const nD = idx + gridSize;
        if (!isWet[nL]) { sum += heights[nL]; wt += 1; }
        if (!isWet[nR]) { sum += heights[nR]; wt += 1; }
        if (!isWet[nU]) { sum += heights[nU]; wt += 1; }
        if (!isWet[nD]) { sum += heights[nD]; wt += 1; }
        let nextH = sum / wt;
        if (minBankClamp[idx] > nextH) nextH = minBankClamp[idx];
        smoothBuf[idx] = nextH;
      }
    }
    heights.set(smoothBuf);
  }

  outMin = Infinity;
  outMax = -Infinity;
  for (let i = 0; i < total; i++) {
    const h = heights[i];
    if (h < outMin) outMin = h;
    if (h > outMax) outMax = h;
  }
  onProgress?.(0.8);

  // 4. Beaches & Banks for ALL water types (rivers, streams, lakes, AND sea/ocean shorelines)
  const seaBandM = Math.max(spacingM * 1.4, 9.5 * beachMult);
  const seaVertBand = Math.max(2.2, 5.2 * beachMult);
  const seaVertBandRock = Math.max(6.5, 13.5 * beachMult);
  const seaVertBandSandy = Math.max(3.2, 8.2 * beachMult);
  const baseOceanShoreM = Math.max(spacingM * 2.5, 24 * beachMult);
  const rockyOceanShoreM = Math.max(spacingM * 4.5, 68 * beachMult);
  const sandyMudOceanShoreM = Math.max(spacingM * 5.5, 86 * beachMult);
  const isWarmBiomeLat = oceanOptions?.lat !== undefined ? Math.abs(oceanOptions.lat) <= 50 : false;

  // Upsample optional real-life satellite sandy/muddy/silty beach mask onto heightfield grid
  let realSandyMud: Uint8Array | null = null;
  const srcSandy = oceanOptions?.sandyMudBeachMask;
  const srcSandySize = oceanOptions?.sandyMudBeachMaskSize ?? 0;
  if (srcSandy && srcSandySize >= 2 && srcSandy.length >= srcSandySize * srcSandySize) {
    realSandyMud = new Uint8Array(total);
    for (let z = 0; z < gridSize; z++) {
      const sz = Math.min(srcSandySize - 1, Math.round((z / Math.max(1, gridSize - 1)) * (srcSandySize - 1)));
      const srcRow = sz * srcSandySize;
      const dstRow = z * gridSize;
      for (let x = 0; x < gridSize; x++) {
        const sx = Math.min(srcSandySize - 1, Math.round((x / Math.max(1, gridSize - 1)) * (srcSandySize - 1)));
        realSandyMud[dstRow + x] = srcSandy[srcRow + sx];
      }
    }
  }

  // Precompute real BFS distance from wet sea/ocean edges (in metres) & flag nearby coastal BIOME_ROCK
  // and real-life sandy/muddy beaches so both stony limestone capes AND long warm sandy flats form continuously.
  let oceanLandDistM: Float32Array | null = null;
  let oceanNearRock: Uint8Array | null = null;
  let oceanNearSandyMud: Uint8Array | null = null;
  if (bankSeaY !== null && beachMult > 0.02) {
    oceanLandDistM = new Float32Array(total).fill(Infinity);
    oceanNearRock = new Uint8Array(total);
    oceanNearSandyMud = new Uint8Array(total);
    const maxTrackM = Math.max(rockyOceanShoreM, sandyMudOceanShoreM) * 1.38;
    const oq = new Int32Array(total);
    const inQ = new Uint8Array(total);
    let oh = 0;
    let ot = 0;

    for (let z = 0; z < gridSize; z++) {
      const row = z * gridSize;
      for (let x = 0; x < gridSize; x++) {
        const idx = row + x;
        const isSeaCell =
          isWet[idx] === 1 &&
          ((hasActiveOcean && activeOceanMask && activeOceanMask[idx] === 1) ||
            (Number.isFinite(waterSurface[idx]) && Math.abs(waterSurface[idx] - bankSeaY) < 0.35));
        if (isSeaCell) {
          oceanLandDistM[idx] = 0;
          oq[ot++] = idx;
          inQ[idx] = 1;
        }
      }
    }
    const diagM = spacingM * 1.41421356;
    while (oh < ot) {
      const u = oq[oh++];
      const du = oceanLandDistM[u];
      if (du >= maxTrackM) continue;
      const ux = u % gridSize;
      const uz = (u / gridSize) | 0;
      const tryRelax = (v: number, stepM: number) => {
        if (isWet[v]) return;
        const nd = du + stepM;
        if (nd < oceanLandDistM![v] && nd <= maxTrackM) {
          oceanLandDistM![v] = nd;
          if (!inQ[v]) {
            inQ[v] = 1;
            oq[ot++] = v;
          }
        }
      };
      if (ux > 0) tryRelax(u - 1, spacingM);
      if (ux + 1 < gridSize) tryRelax(u + 1, spacingM);
      if (uz > 0) tryRelax(u - gridSize, spacingM);
      if (uz + 1 < gridSize) tryRelax(u + gridSize, spacingM);
      if (ux > 0 && uz > 0) tryRelax(u - gridSize - 1, diagM);
      if (ux + 1 < gridSize && uz > 0) tryRelax(u - gridSize + 1, diagM);
      if (ux > 0 && uz + 1 < gridSize) tryRelax(u + gridSize - 1, diagM);
      if (ux + 1 < gridSize && uz + 1 < gridSize) tryRelax(u + gridSize + 1, diagM);
    }

    // Spread coastal BIOME_ROCK signal laterally along the shore (~24 m) so stony capes bridge cleanly
    const rockSeedDist = new Float32Array(total).fill(Infinity);
    const rq = new Int32Array(total);
    let rh = 0;
    let rt = 0;
    const maxRockSpreadM = Math.max(spacingM * 2, 24);
    for (let i = 0; i < total; i++) {
      if (oceanLandDistM[i] > 0 && oceanLandDistM[i] <= maxTrackM && biomeMask[i] === 3) {
        rockSeedDist[i] = 0;
        oceanNearRock[i] = 1;
        rq[rt++] = i;
      }
    }
    while (rh < rt) {
      const u = rq[rh++];
      const du = rockSeedDist[u];
      if (du >= maxRockSpreadM) continue;
      const ux = u % gridSize;
      const uz = (u / gridSize) | 0;
      const tryRock = (v: number) => {
        if (oceanLandDistM![v] <= 0 || oceanLandDistM![v] > maxTrackM) return;
        const nd = du + spacingM;
        if (nd < rockSeedDist[v] && nd <= maxRockSpreadM) {
          rockSeedDist[v] = nd;
          oceanNearRock![v] = 1;
          rq[rt++] = v;
        }
      };
      if (ux > 0) tryRock(u - 1);
      if (ux + 1 < gridSize) tryRock(u + 1);
      if (uz > 0) tryRock(u - gridSize);
      if (uz + 1 < gridSize) tryRock(u + gridSize);
    }

    // Spread real-life sandy/muddy beach signal laterally (~38 m) along flat non-rocky shores
    if (realSandyMud) {
      const sandSeedDist = new Float32Array(total).fill(Infinity);
      const sq = new Int32Array(total);
      let sh = 0;
      let st = 0;
      const maxSandSpreadM = Math.max(spacingM * 3, 38);
      for (let i = 0; i < total; i++) {
        if (
          oceanLandDistM[i] > 0 &&
          oceanLandDistM[i] <= maxTrackM &&
          realSandyMud[i] === 1 &&
          biomeMask[i] !== 3
        ) {
          sandSeedDist[i] = 0;
          oceanNearSandyMud[i] = 1;
          sq[st++] = i;
        }
      }
      while (sh < st) {
        const u = sq[sh++];
        const du = sandSeedDist[u];
        if (du >= maxSandSpreadM) continue;
        const ux = u % gridSize;
        const uz = (u / gridSize) | 0;
        const trySand = (v: number) => {
          if (oceanLandDistM![v] <= 0 || oceanLandDistM![v] > maxTrackM || biomeMask[v] === 3) return;
          const nd = du + spacingM;
          if (nd < sandSeedDist[v] && nd <= maxSandSpreadM) {
            sandSeedDist[v] = nd;
            oceanNearSandyMud![v] = 1;
            sq[st++] = v;
          }
        };
        if (ux > 0) trySand(u - 1);
        if (ux + 1 < gridSize) trySand(u + 1);
        if (uz > 0) trySand(u - gridSize);
        if (uz + 1 < gridSize) trySand(u + gridSize);
      }
    }
  }

  // Also precompute flat sandy/muddy lakebed extension around calm inland fillLakes when warm/real-life sandy
  let lakeNearSandyMud: Uint8Array | null = null;
  if (lakes.length > 0 && beachMult > 0.02 && (realSandyMud || isWarmBiomeLat)) {
    lakeNearSandyMud = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      if (realSandyMud && realSandyMud[i] === 1 && biomeMask[i] !== 3) {
        lakeNearSandyMud[i] = 1;
      }
    }
  }

  for (let z = 0; z < gridSize; z++) {
    const row = z * gridSize;
    const zn = Math.max(0, z - 1);
    const zs = Math.min(gridSize - 1, z + 1);
    for (let x = 0; x < gridSize; x++) {
      const idx = row + x;
      const xw = Math.max(0, x - 1);
      const xe = Math.min(gridSize - 1, x + 1);
      const dhdx = (heights[row + xe] - heights[row + xw]) / Math.max(1, (xe - xw) * spacingM);
      const dhdz = (heights[zs * gridSize + x] - heights[zn * gridSize + x]) / Math.max(1, (zs - zn) * spacingM);
      const slopeDeg = (Math.atan(Math.hypot(dhdx, dhdz)) * 180) / Math.PI;
      const bdx = (baseHeights[row + xe] - baseHeights[row + xw]) / Math.max(1, (xe - xw) * spacingM);
      const bdz = (baseHeights[zs * gridSize + x] - baseHeights[zn * gridSize + x]) / Math.max(1, (zs - zn) * spacingM);
      const baseSlopeDeg = (Math.atan(Math.hypot(bdx, bdz)) * 180) / Math.PI;
      const shoreSlopeDeg = Math.min(slopeDeg, baseSlopeDeg);
      const altNorm = clamp((heights[idx] - minElev) / span, 0, 1);

      const b = biomeMask[idx];
      const wx = -half + (x / Math.max(1, gridSize - 1)) * sizeM;
      const wz = -half + (z / Math.max(1, gridSize - 1)) * sizeM;
      const shorePatch = Math.sin(wx * 0.043 + Math.cos(wz * 0.037)) * 0.5 + 0.5;
      const coastWobble =
        0.78 +
        0.44 *
          ((Math.sin(wx * 0.017 + Math.cos(wz * 0.019)) * 0.5 + 0.5) * 0.62 +
            (Math.cos(wz * 0.031 - Math.sin(wx * 0.027)) * 0.5 + 0.5) * 0.38);

      let bestW = 0;
      let spd = 0.3;
      let isOceanShore = false;
      let isRockyOceanShore = false;
      let isSandyMudShore = false;
      let oceanShoreRatio = 1;

      const hasRealSandyMud =
        (realSandyMud !== null && realSandyMud[idx] === 1) ||
        (oceanNearSandyMud !== null && oceanNearSandyMud[idx] === 1);

      // River/stream/lake bank weight
      if (beachMult > 0.02 && bankDistBest[idx] < bankMaxWidth[idx] && bankMaxWidth[idx] > 0) {
        const w = 1 - smoothstep(0, bankMaxWidth[idx], bankDistBest[idx]);
        if (w > bestW) {
          bestW = w;
          spd = bankRefSpeed[idx];
        }
      }

      // Ocean, sea & manual-sea-level shoreline weight (real BFS distance band)
      if (bankSeaY !== null && beachMult > 0.02) {
        const dh = heights[idx] - bankSeaY;
        if (oceanLandDistM && oceanNearRock) {
          const dSea = oceanLandDistM[idx];
          const isCoastSand = b === BIOME_SAND && slopeDeg < 13;
          const isCoastRock =
            !isCoastSand &&
            (b === 3 || oceanNearRock[idx] === 1 || (!hasRealSandyMud && dSea <= baseOceanShoreM * 1.1 && slopeDeg >= 9.5));
          // Real-life sandy/muddy beach OR gentle warm-biome shore (never overrides coastal limestone cliffs/rocks!)
          const realSandSlopeOk = hasRealSandyMud && shoreSlopeDeg < 11.5;
          const warmSandSlopeOk = isWarmBiomeLat && b !== 3 && shoreSlopeDeg < 8.5 && dSea <= 68 * beachMult;
          const isCoastSandyMud = !isCoastRock && (realSandSlopeOk || warmSandSlopeOk);
          const sandySlopeFade = isCoastSandyMud
            ? hasRealSandyMud
              ? 1 - smoothstep(6.8, 11.5, shoreSlopeDeg)
              : 1 - smoothstep(5.2, 8.5, shoreSlopeDeg)
            : 0;
          const targetShoreW =
            (isCoastRock
              ? rockyOceanShoreM
              : isCoastSandyMud
                ? lerp(baseOceanShoreM, sandyMudOceanShoreM, sandySlopeFade)
                : isCoastSand
                  ? baseOceanShoreM * 1.35
                  : baseOceanShoreM) * coastWobble;
          const maxVert = isCoastRock
            ? seaVertBandRock
            : isCoastSandyMud
              ? lerp(seaVertBand, seaVertBandSandy, sandySlopeFade)
              : seaVertBand;
          const vertMin = -maxVert * 0.5;
          const vertMax = isCoastSandyMud ? maxVert * 1.25 : maxVert;
          if (dSea > 0 && dSea <= targetShoreW && dh >= vertMin && dh <= vertMax) {
            const distW = 1 - smoothstep(targetShoreW * (isCoastSandyMud ? 0.16 : 0.12), targetShoreW, dSea);
            // Fade continuously all the way to 0.0 at vertMax so small mounds/walls never snap from pale sand to bright green
            const vertW =
              dh >= 0
                ? 1 - smoothstep(maxVert * 0.58, vertMax, dh)
                : 1 - smoothstep(-maxVert * 0.25, vertMin, dh);
            const w = isCoastRock
              ? clamp(distW * Math.min(1, 0.35 + 0.65 * vertW) * vertW * 2.2, 0, 1)
              : isCoastSandyMud
                ? clamp(distW * lerp(0.55, 1.14, vertW) * smoothstep(0, 0.28, vertW), 0, 1)
                : distW * vertW;
            const beatsRiverBank =
              w >= bestW * 0.92 ||
              (isCoastSandyMud && dSea <= targetShoreW * 0.85 && bankDistBest[idx] > spacingM * 2 && w > 0.25);
            if (beatsRiverBank && w > 0.02) {
              bestW = Math.max(bestW, w);
              spd = isCoastRock ? 1.85 : isCoastSandyMud ? 0.18 : 0.35;
              isOceanShore = true;
              isRockyOceanShore = isCoastRock;
              isSandyMudShore = isCoastSandyMud && (sandySlopeFade > 0.05 || (hasRealSandyMud && dSea <= baseOceanShoreM * 1.2));
              oceanShoreRatio = clamp(dSea / Math.max(1, targetShoreW), 0, 1);
            }
          }
        }
        // Guarantee direct water-edge contact never leaves dry green grass touching the water
        if (bestW < 0.35 && dh > -0.8 && dh < seaBandM * 0.65) {
          if (
            (x > 0 && !Number.isNaN(waterSurface[idx - 1])) ||
            (x + 1 < gridSize && !Number.isNaN(waterSurface[idx + 1])) ||
            (z > 0 && !Number.isNaN(waterSurface[idx - gridSize])) ||
            (z + 1 < gridSize && !Number.isNaN(waterSurface[idx + gridSize]))
          ) {
            bestW = Math.max(bestW, 0.82);
            isOceanShore = true;
            const wantsSandy =
              (hasRealSandyMud || (isWarmBiomeLat && shoreSlopeDeg < 6.0)) &&
              b !== 3 &&
              !(oceanNearRock && oceanNearRock[idx] === 1);
            if (wantsSandy) {
              isSandyMudShore = true;
              isRockyOceanShore = false;
            } else if (b !== BIOME_SAND) {
              isRockyOceanShore = true;
            }
            oceanShoreRatio = Math.min(oceanShoreRatio, 0.15);
          }
        }
      }

      // Wet channel beds & seabed under water also get matching bed material
      let isSubmergedOceanBed = false;
      let isSubmergedSandyMudBed = false;
      let seaBedDepthM = 0;
      if (!Number.isNaN(waterSurface[idx])) {
        bestW = Math.max(bestW, 0.92);
        spd = waterSpeed[idx];
        const depthHere = Math.max(0, waterSurface[idx] - heights[idx]);
        const isManualSeaCell =
          bankSeaY !== null &&
          Number.isFinite(waterSurface[idx]) &&
          Math.abs(waterSurface[idx] - bankSeaY) < 0.35;
        if (activeOceanMask?.[idx] === 1 || isManualSeaCell) {
          isSubmergedOceanBed = true;
          seaBedDepthM = depthHere;
          isOceanShore = true;
          const sandyBed =
            depthHere < 4.8 &&
            b !== 3 &&
            (hasRealSandyMud || (isWarmBiomeLat && shoreSlopeDeg < 5.5 && !(oceanNearRock && oceanNearRock[idx] === 1)));
          isSandyMudShore = sandyBed;
          isRockyOceanShore = b !== BIOME_SAND && !sandyBed;
          oceanShoreRatio = 0;
        } else if (
          lakes.length > 0 &&
          waterSpeed[idx] <= 0.25 &&
          depthHere < 3.6 &&
          b !== 3 &&
          ((lakeNearSandyMud && lakeNearSandyMud[idx] === 1) || (isWarmBiomeLat && shoreSlopeDeg < 5.0))
        ) {
          isSubmergedSandyMudBed = true;
        }
      }

      if (bestW <= 0.02) continue;

      let bank: number;
      if (isSubmergedOceanBed) {
        if (isSandyMudShore && seaBedDepthM < 4.8) {
          bank = BANK_SANDY_MUD;
        } else if (seaBedDepthM < 3.2) {
          // Depth-zoned underwater seabed: rocky/cobble shallows -> sandy/stone mid shelf -> deep mud/silt & rock outcrops
          if (b === BIOME_SAND && shorePatch > 0.35) bank = BANK_SAND;
          else bank = slopeDeg > 10 || shorePatch > 0.45 ? BANK_ROCK : BANK_GRAVEL;
        } else if (seaBedDepthM < 9.5) {
          if (slopeDeg > 12 || shorePatch > 0.72) bank = BANK_ROCK;
          else if (shorePatch < 0.28) bank = BANK_GRAVEL;
          else bank = BANK_SAND;
        } else {
          if (slopeDeg > 11 || shorePatch > 0.78) bank = BANK_ROCK;
          else if (shorePatch > 0.62) bank = BANK_GRAVEL;
          else bank = BANK_MUD;
        }
      } else if (isSubmergedSandyMudBed) {
        bank = BANK_SANDY_MUD;
      } else if (isOceanShore) {
        if (isSandyMudShore) {
          bank = BANK_SANDY_MUD;
        } else if (b === BIOME_SAND && slopeDeg < 13) {
          bank = BANK_SAND;
        } else if (isRockyOceanShore) {
          // Pale fractured limestone slabs along waterline/ledges + stony pebble/cobble beach transition
          if (slopeDeg > 13.5 || (oceanShoreRatio < 0.56 && shorePatch > 0.36) || oceanShoreRatio < 0.28) {
            bank = BANK_ROCK;
          } else {
            bank = BANK_GRAVEL;
          }
        } else if (slopeDeg > 16) {
          bank = BANK_ROCK;
        } else {
          // Natural calm non-sandy sea coast: shingle/pebble waterline instead of muddy riverbanks
          bank = oceanShoreRatio < 0.55 || shorePatch > 0.32 ? BANK_GRAVEL : BANK_ROCK;
        }
      } else if (slopeDeg > 23) {
        bank = BANK_ROCK;
      } else if (
        spd <= 0.30 &&
        slopeDeg < 6.8 &&
        b !== 3 &&
        ((lakeNearSandyMud && lakeNearSandyMud[idx] === 1) || (isWarmBiomeLat && altNorm < 0.28 && bestW > 0.14))
      ) {
        bank = BANK_SANDY_MUD;
      } else if (spd > 1.75 || (altNorm > 0.48 && spd > 0.95)) {
        bank = BANK_GRAVEL;
      } else if (spd < 0.78 && slopeDeg < 10.5 && altNorm < 0.58 && bestW > (0.36 + shorePatch * 0.24)) {
        bank = BANK_REEDS;
      } else if (b === BIOME_SAND || (altNorm < 0.16 && shorePatch > 0.35)) {
        bank = BANK_SAND;
      } else {
        bank = BANK_MUD;
      }

      bankMask[idx] = bank;
      bankWeight[idx] = bestW;
    }
  }

  // 4b. Close narrow enclosed grass/reed holes, stripes, L-shapes, and rectangular loops trapped
  //     inside sandy/muddy beaches (e.g. from DEM seawalls, piers, berms, or tiny slope bumps).
  //     Strictly requires BANK_SANDY_MUD on BOTH opposite sides of a dry cell along any cardinal
  //     or diagonal axis, so the real inland forest/meadow edge is never pushed outward and rocky
  //     limestone coasts stay completely untouched.
  if (bankSeaY !== null && beachMult > 0.02 && oceanLandDistM && oceanNearRock) {
    const maxFillM = 28;
    const maxFillR = Math.max(3, Math.min(8, Math.round(maxFillM / Math.max(1, spacingM))));
    const sandScanLimitM = sandyMudOceanShoreM * 1.1;
    const axes: ReadonlyArray<readonly [number, number]> = [
      [1, 0],
      [0, 1],
      [1, 1],
      [1, -1],
    ];
    const nextMask = new Uint8Array(bankMask);
    const nextWeight = new Float32Array(bankWeight);
    for (let pass = 0; pass < 2; pass++) {
      let changed = false;
      for (let z = 1; z < gridSize - 1; z++) {
        const row = z * gridSize;
        for (let x = 1; x < gridSize - 1; x++) {
          const idx = row + x;
          if (isWet[idx] === 1) continue;
          const dSea = oceanLandDistM[idx];
          if (dSea <= 0 || dSea > sandScanLimitM) continue;
          if (biomeMask[idx] === 3 || oceanNearRock[idx] === 1) continue;
          const curBank = bankMask[idx];
          const curW = bankWeight[idx];
          if ((curBank === BANK_ROCK || curBank === BANK_GRAVEL) && !realSandyMud?.[idx] && !oceanNearSandyMud?.[idx]) continue;
          if (curBank === BANK_SANDY_MUD && curW >= 0.58) continue;

          let enclosedCount = 0;
          let hitWeightSum = 0;
          let hitPairs = 0;
          for (let ai = 0; ai < axes.length; ai++) {
            const dx = axes[ai][0];
            const dz = axes[ai][1];
            let posW = 0;
            let negW = 0;
            for (let step = 1; step <= maxFillR; step++) {
              const px = x + dx * step;
              const pz = z + dz * step;
              if (px < 0 || px >= gridSize || pz < 0 || pz >= gridSize) break;
              const pi = pz * gridSize + px;
              if (bankMask[pi] === BANK_SANDY_MUD && bankWeight[pi] >= 0.22) {
                posW = bankWeight[pi];
                break;
              }
            }
            if (posW === 0) continue;
            for (let step = 1; step <= maxFillR; step++) {
              const nx = x - dx * step;
              const nz = z - dz * step;
              if (nx < 0 || nx >= gridSize || nz < 0 || nz >= gridSize) break;
              const ni = nz * gridSize + nx;
              if (bankMask[ni] === BANK_SANDY_MUD && bankWeight[ni] >= 0.22) {
                negW = bankWeight[ni];
                break;
              }
            }
            if (negW > 0) {
              enclosedCount++;
              hitWeightSum += (posW + negW) * 0.5;
              hitPairs++;
            }
          }
          if (enclosedCount > 0) {
            const fillW = Math.max(curW, Math.min(0.95, hitWeightSum / hitPairs));
            nextMask[idx] = BANK_SANDY_MUD;
            nextWeight[idx] = fillW;
            changed = true;
          }
        }
      }
      if (!changed) break;
      bankMask.set(nextMask);
      bankWeight.set(nextWeight);
    }

    // Gentle 2-pass masked smoothing of bankWeight inside dry sandy/muddy beach interiors so
    // any remaining single-cell dips soften naturally without expanding outside the shore band.
    const smoothW = new Float32Array(bankWeight);
    for (let pass = 0; pass < 2; pass++) {
      let any = false;
      for (let z = 1; z < gridSize - 1; z++) {
        const row = z * gridSize;
        for (let x = 1; x < gridSize - 1; x++) {
          const idx = row + x;
          if (isWet[idx] === 1) continue;
          const dSea = oceanLandDistM[idx];
          if (dSea <= 0 || dSea > sandScanLimitM) continue;
          if (bankMask[idx] !== BANK_SANDY_MUD) continue;
          let sum = bankWeight[idx] * 2.0;
          let wt = 2.0;
          const n0 = idx - 1;
          const n1 = idx + 1;
          const n2 = idx - gridSize;
          const n3 = idx + gridSize;
          if (bankMask[n0] === BANK_SANDY_MUD) { sum += bankWeight[n0]; wt += 1; }
          if (bankMask[n1] === BANK_SANDY_MUD) { sum += bankWeight[n1]; wt += 1; }
          if (bankMask[n2] === BANK_SANDY_MUD) { sum += bankWeight[n2]; wt += 1; }
          if (bankMask[n3] === BANK_SANDY_MUD) { sum += bankWeight[n3]; wt += 1; }
          const nextVal = Math.max(bankWeight[idx], sum / wt);
          if (nextVal > bankWeight[idx] + 1e-4) {
            smoothW[idx] = nextVal;
            any = true;
          }
        }
      }
      if (!any) break;
      bankWeight.set(smoothW);
    }
  }

  // 5. Build exact analytic river SDF + mask-based lake/sea/ocean SDF (no binary-mask river blobbing!)
  const sdfSize = Math.min(gridSize, 320);
  const waterField = buildUnifiedWaterField(
    rivers,
    lakes,
    heights,
    gridSize,
    sizeM,
    sdfSize,
    seaLevelY,
    minVisibleWidthM,
    activeOceanMask,
    activeOceanMask ? gridSize : 0,
    oceanLevelY,
  );

  // 6. For full-resolution worlds, also build sparse 4 m water tiles containing ONLY wet regions
  let waterTileMeta: WaterTileMeta | undefined;
  let waterTiles: WaterTile[] | undefined;
  if (!isCoarsePreview) {
    const sparse = buildSparseWaterTiles(
      rivers,
      lakes,
      heights,
      gridSize,
      sizeM,
      seaLevelY,
      MIN_VISIBLE_RIVER_WIDTH_M,
      undefined,
      undefined,
      activeOceanMask,
      activeOceanMask ? gridSize : 0,
      oceanLevelY,
    );
    waterTileMeta = sparse.meta;
    waterTiles = sparse.tiles;

    // Reconcile bed & dry shoreline heights with the final smoothed 4 m water tiles
    // so bends, confluences, and steep slope breaks NEVER expose shallow beds or floating edges.
    if (waterTiles.length > 0 && Math.abs(sparse.meta.cellSizeM - spacingM) < 1e-3) {
      const dryEdgeR = Math.max(bankCoreM, spacingM * 1.5, WATER_EDGE_TUCK_M + spacingM * 0.6);
      const interiorCutM = 0.42;
      const edgeTuckClearM = Math.max(bankEdgeClearM, 0.52);
      const touchedDry = new Uint8Array(total);
      const dryFloor = new Float32Array(minBankClamp);
      let anyDryTouched = false;
      let anyChanged = false;

      // Exact heightfield index lookup helper
      const worldToIdx = (wx: number, wz: number): number => {
        const hx = Math.round(((wx + half) / sizeM) * (gridSize - 1));
        const hz = Math.round(((wz + half) / sizeM) * (gridSize - 1));
        if (hx < 0 || hx >= gridSize || hz < 0 || hz >= gridSize) return -1;
        return hz * gridSize + hx;
      };

      // Pass 1: carve any wet interior below water and raise immediate dry shoreline cells NOW
      // so edge-tuck checks below see updated dry bank heights (never stale pre-lift heights).
      for (let ti = 0; ti < waterTiles.length; ti++) {
        const tile = waterTiles[ti];
        const tn = tile.gridSize;
        const step = tile.sizeM / Math.max(1, tn - 1);
        const wetInteriorSdf = -Math.max(step, 4.0);

        for (let iz = 0; iz < tn; iz++) {
          const wz = tile.minZ + iz * step;
          const hz = Math.round(((wz + half) / sizeM) * (gridSize - 1));
          if (hz < 0 || hz >= gridSize) continue;
          const tRow = iz * tn;
          const hRow = hz * gridSize;

          for (let ix = 0; ix < tn; ix++) {
            const i = tRow + ix;
            const sd = tile.sdf[i];
            if (sd > dryEdgeR) continue;
            const wy = tile.level[i];
            if (Number.isNaN(wy)) continue;

            const wx = tile.minX + ix * step;
            const hx = Math.round(((wx + half) / sizeM) * (gridSize - 1));
            if (hx < 0 || hx >= gridSize) continue;
            const hi = hRow + hx;

            if (sd <= 0) {
              const depthT = clamp(-sd / Math.max(1e-3, Math.abs(wetInteriorSdf)), 0, 1);
              const smoothT = depthT * depthT * (3 - 2 * depthT);
              const minClear = sd <= wetInteriorSdf ? interiorCutM : lerp(0.05, interiorCutM, smoothT);
              const targetBed = wy - minClear;
              if (heights[hi] > targetBed) {
                heights[hi] = targetBed;
                waterDepth[hi] = Math.max(waterDepth[hi], wy - targetBed);
                waterSurface[hi] = wy;
                anyChanged = true;
              } else if (sd > -Math.max(step * 1.5, 6.0) && heights[hi] < wy - 1.2 && baseHeights[hi] > wy - 1.2) {
                // Confluence Pass A can over-carve an immediate shoreline wet cell to a lower
                // neighboring reach's elevation; bring it back just below the final blended surface
                // so edge-tucking never launches the adjacent dry bank into a sharp spike.
                const clampedBed = Math.min(baseHeights[hi], wy - Math.max(0.38, minClear));
                if (clampedBed > heights[hi]) {
                  heights[hi] = clampedBed;
                  waterDepth[hi] = Math.max(0, wy - clampedBed);
                  waterSurface[hi] = wy;
                  anyChanged = true;
                }
              }
            } else if (!isWet[hi]) {
              const shoreT = clamp(sd / Math.max(1e-3, WATER_EDGE_TUCK_M), 0, 1);
              const smoothT = shoreT * shoreT * (3 - 2 * shoreT);
              const reqY = wy + lerp(0.08, edgeTuckClearM, smoothT);
              if (reqY > dryFloor[hi]) dryFloor[hi] = reqY;
              if (reqY > heights[hi]) {
                heights[hi] = reqY;
                anyChanged = true;
              }
              touchedDry[hi] = 1;
              anyDryTouched = true;
            }
          }
        }
      }

      // Pass 2: ensure exact WATER_EDGE_TUCK_M iso-edge crossings on tile grids sit at or below terrain
      // without 1/tiny_w amplification spikes.
      const liftDryVertex = (idx: number, req: number) => {
        if (req > dryFloor[idx]) dryFloor[idx] = req;
        if (req > heights[idx]) {
          heights[idx] = req;
          anyChanged = true;
        }
        touchedDry[idx] = 1;
        anyDryTouched = true;
      };

      const checkEdgeTuck = (
        ax: number, az: number, ad: number, ay: number,
        bx: number, bz: number, bd: number, by: number,
      ) => {
        const inA = ad <= WATER_EDGE_TUCK_M;
        const inB = bd <= WATER_EDGE_TUCK_M;
        if (inA === inB) return;
        if (Number.isNaN(ay) || Number.isNaN(by)) return;
        const denom = bd - ad;
        const t = Math.abs(denom) > 1e-6 ? clamp((WATER_EDGE_TUCK_M - ad) / denom, 0, 1) : 0.5;
        const iy = ay + (by - ay) * t;
        const idxA = worldToIdx(ax, az);
        const idxB = worldToIdx(bx, bz);
        if (idxA < 0 || idxB < 0) return;
        const hA = heights[idxA];
        const hB = heights[idxB];
        const wA = 1 - t;
        const wB = t;
        const ih = hA * wA + hB * wB;
        if (iy <= ih - 0.04) return;

        const deficit = iy + 0.08 - ih;
        const wetA = isWet[idxA] === 1 || ad <= 0;
        const wetB = isWet[idxB] === 1 || bd <= 0;

        if (!wetA && !wetB) {
          // Minimum-norm distribution along (wA, wB): denom wA^2 + wB^2 >= 0.5 always,
          // so neither dry vertex can ever blow up by 1/tiny_w when t is near 0 or 1.
          const normSq = Math.max(0.5, wA * wA + wB * wB);
          liftDryVertex(idxA, hA + (deficit * wA) / normSq);
          liftDryVertex(idxB, hB + (deficit * wB) / normSq);
        } else if (!wetA && wetB) {
          const w = Math.max(0.25, wA);
          liftDryVertex(idxA, hA + deficit / w);
        } else if (wetA && !wetB) {
          const w = Math.max(0.25, wB);
          liftDryVertex(idxB, hB + deficit / w);
        }
      };

      const checkDiagonalBilinearTuck = (
        x0: number, z0: number, x1: number, z1: number,
        d10: number, y10: number, d01: number, y01: number,
      ) => {
        const in10 = d10 <= WATER_EDGE_TUCK_M;
        const in01 = d01 <= WATER_EDGE_TUCK_M;
        if (in10 === in01) return;
        if (Number.isNaN(y10) || Number.isNaN(y01)) return;
        const denom = d01 - d10;
        const t = Math.abs(denom) > 1e-6 ? clamp((WATER_EDGE_TUCK_M - d10) / denom, 0, 1) : 0.5;
        const u = 1 - t;
        const v = t;
        const iy = y10 + (y01 - y10) * t;
        const i00 = worldToIdx(x0, z0);
        const i10 = worldToIdx(x1, z0);
        const i01 = worldToIdx(x0, z1);
        const i11 = worldToIdx(x1, z1);
        if (i00 < 0 || i10 < 0 || i01 < 0 || i11 < 0) return;

        const w00 = (1 - u) * (1 - v);
        const w10 = u * (1 - v);
        const w01 = (1 - u) * v;
        const w11 = u * v;
        const ih = heights[i00] * w00 + heights[i10] * w10 + heights[i01] * w01 + heights[i11] * w11;
        if (iy <= ih - 0.04) return;

        const deficit = iy + 0.08 - ih;
        // Distribute only across dry quad corners using minimum-norm weighting (clamped denom >= 0.25)
        const dryCorners: Array<{ idx: number; w: number }> = [];
        let normSq = 0;
        if (isWet[i00] !== 1) { dryCorners.push({ idx: i00, w: w00 }); normSq += w00 * w00; }
        if (isWet[i10] !== 1) { dryCorners.push({ idx: i10, w: w10 }); normSq += w10 * w10; }
        if (isWet[i01] !== 1) { dryCorners.push({ idx: i01, w: w01 }); normSq += w01 * w01; }
        if (isWet[i11] !== 1) { dryCorners.push({ idx: i11, w: w11 }); normSq += w11 * w11; }
        if (dryCorners.length === 0 || normSq <= 1e-6) return;
        const safeDenom = Math.max(0.25, normSq);
        for (const c of dryCorners) {
          liftDryVertex(c.idx, heights[c.idx] + (deficit * c.w) / safeDenom);
        }
      };

      for (let edgePass = 0; edgePass < 3; edgePass++) {
        for (let ti = 0; ti < waterTiles.length; ti++) {
          const tile = waterTiles[ti];
          const tn = tile.gridSize;
          const step = tile.sizeM / Math.max(1, tn - 1);
          for (let iz = 0; iz < tn - 1; iz++) {
            const z0 = tile.minZ + iz * step;
            const z1 = z0 + step;
            const r0 = iz * tn;
            const r1 = r0 + tn;
            for (let ix = 0; ix < tn - 1; ix++) {
              const i00 = r0 + ix;
              const i10 = i00 + 1;
              const i01 = r1 + ix;
              const i11 = i01 + 1;
              const d00 = tile.sdf[i00];
              const d10 = tile.sdf[i10];
              const d01 = tile.sdf[i01];
              const d11 = tile.sdf[i11];
              if (d00 > WATER_EDGE_TUCK_M && d10 > WATER_EDGE_TUCK_M && d01 > WATER_EDGE_TUCK_M && d11 > WATER_EDGE_TUCK_M) continue;
              if (d00 <= WATER_EDGE_TUCK_M && d10 <= WATER_EDGE_TUCK_M && d01 <= WATER_EDGE_TUCK_M && d11 <= WATER_EDGE_TUCK_M) continue;
              const x0 = tile.minX + ix * step;
              const x1 = x0 + step;
              const y00 = tile.level[i00];
              const y10 = tile.level[i10];
              const y01 = tile.level[i01];
              const y11 = tile.level[i11];
              checkEdgeTuck(x0, z0, d00, y00, x1, z0, d10, y10);
              checkEdgeTuck(x0, z0, d00, y00, x0, z1, d01, y01);
              checkEdgeTuck(x1, z0, d10, y10, x0, z1, d01, y01);
              checkDiagonalBilinearTuck(x0, z0, x1, z1, d10, y10, d01, y01);
              checkEdgeTuck(x1, z0, d10, y10, x1, z1, d11, y11);
              checkEdgeTuck(x0, z1, d01, y01, x1, z1, d11, y11);
            }
          }
        }
      }

      if (anyDryTouched) {
        // Dilate the dry smooth mask outward proportionally so raised shorelines always taper smoothly
        // into surrounding banks instead of creating sharp vertical grass/rock ledges.
        const smoothDry = new Uint8Array(touchedDry);
        const nextRing = new Uint8Array(total);
        for (let ring = 0; ring < 3; ring++) {
          nextRing.set(smoothDry);
          for (let z = 1; z < gridSize - 1; z++) {
            const row = z * gridSize;
            for (let x = 1; x < gridSize - 1; x++) {
              const i = row + x;
              if (!smoothDry[i]) continue;
              if (!isWet[i - 1]) nextRing[i - 1] = 1;
              if (!isWet[i + 1]) nextRing[i + 1] = 1;
              if (!isWet[i - gridSize]) nextRing[i - gridSize] = 1;
              if (!isWet[i + gridSize]) nextRing[i + gridSize] = 1;
            }
          }
          smoothDry.set(nextRing);
        }
        const rBuf = new Float32Array(total);
        for (let pass = 0; pass < 5; pass++) {
          rBuf.set(heights);
          for (let z = 1; z < gridSize - 1; z++) {
            const row = z * gridSize;
            for (let x = 1; x < gridSize - 1; x++) {
              const i = row + x;
              if (!smoothDry[i] || isWet[i]) continue;
              let sum = heights[i] * 1.5;
              let wt = 1.5;
              if (!isWet[i - 1]) { sum += heights[i - 1]; wt += 1; }
              if (!isWet[i + 1]) { sum += heights[i + 1]; wt += 1; }
              if (!isWet[i - gridSize]) { sum += heights[i - gridSize]; wt += 1; }
              if (!isWet[i + gridSize]) { sum += heights[i + gridSize]; wt += 1; }
              let nextH = sum / wt;
              if (dryFloor[i] > nextH) nextH = dryFloor[i];
              rBuf[i] = nextH;
            }
          }
          heights.set(rBuf);
        }
        anyChanged = true;
      }

      if (anyChanged) {
        outMin = Infinity;
        outMax = -Infinity;
        for (let i = 0; i < total; i++) {
          const h = heights[i];
          if (h < outMin) outMin = h;
          if (h > outMax) outMax = h;
        }
      }
    }
  }

  onProgress?.(1.0);
  return {
    rivers,
    lakes,
    editMetas,
    heights,
    waterDepth,
    waterSurface,
    waterSdfSize: waterField.size,
    waterSdf: waterField.sdf,
    waterSdfLevel: waterField.level,
    waterTileMeta,
    waterTiles,
    bankMask,
    bankWeight,
    outMin: Number.isFinite(outMin) ? outMin : minElev,
    outMax: Number.isFinite(outMax) ? outMax : maxElev,
    seaLevelY,
    oceanLevelY,
    ...(activeOceanMask ? { activeOceanMask } : {}),
    detectedOceanCoverage,
    autoDetectedOceanCoverage,
  };
}
