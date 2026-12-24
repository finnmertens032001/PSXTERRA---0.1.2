/**
 * Pure automated water-geometry validator (ZERO Three.js or DOM imports).
 * Verifies core hydrology & geometry invariants against any terrain height sampler (LOD 0/1/2):
 * 1. uphill:              no river segment flows uphill (pts[i].y <= pts[i - 1].y)
 * 2. shallow_bed:         every interior wet sample sits >= minInteriorDepthM above the terrain bed
 * 3. floating_edge:       every water mesh iso-edge point is at or below the terrain surface
 * 4. invalid_value:       no NaN/Infinity in water SDF or wet water elevations
 * 5. level_discontinuity: no abrupt single-cell elevation cliff inside connected water
 * 6. seam_mismatch:       adjacent water tiles match SDF and elevation along shared boundaries
 */

import type { MapRiverPath, WaterTile } from './mapTypes';
import { WATER_EDGE_TUCK_M } from './waterTiles';

export type WaterViolationKind =
  | 'floating_edge'
  | 'shallow_bed'
  | 'uphill'
  | 'invalid_value'
  | 'level_discontinuity'
  | 'seam_mismatch';

export interface WaterViolation {
  kind: WaterViolationKind;
  x: number;
  y: number;
  z: number;
  /** Positive magnitude of the violation in metres. */
  deltaM: number;
}

export interface WaterValidationResult {
  violations: WaterViolation[];
  counts: {
    total: number;
    floatingEdge: number;
    shallowBed: number;
    uphill: number;
    invalidValue: number;
    levelDiscontinuity: number;
    seamMismatch: number;
  };
}

export interface WaterValidateOptions {
  /** Tolerance for floating-point noise (default 1e-3 m). */
  epsilonM?: number;
  /** Minimum interior water depth in metres (default 0.3 m). */
  minInteriorDepthM?: number;
  /** Water edge tuck iso-distance used when building water meshes (default WATER_EDGE_TUCK_M). */
  isoBiasM?: number;
  /** Max allowed water surface jump across one grid cell (default 1.0 m). */
  maxAdjacentJumpM?: number;
  /** Max allowed SDF/level discrepancy along shared tile seam vertices (default 0.05 m). */
  seamToleranceM?: number;
  /** Cap stored violation markers to avoid memory spikes on huge broken maps. */
  maxViolations?: number;
}

interface IsoPt {
  x: number;
  y: number;
  z: number;
  d: number;
}

function interpIso(a: IsoPt, b: IsoPt, iso: number): IsoPt {
  const denom = b.d - a.d;
  const t = Math.abs(denom) > 1e-6 ? Math.max(0, Math.min(1, (iso - a.d) / denom)) : 0.5;
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
    d: iso,
  };
}

function recordViolation(
  kind: WaterViolationKind,
  x: number,
  y: number,
  z: number,
  deltaM: number,
  violations: WaterViolation[],
  counts: WaterValidationResult['counts'],
  maxViolations: number,
): void {
  counts.total++;
  if (kind === 'floating_edge') counts.floatingEdge++;
  else if (kind === 'shallow_bed') counts.shallowBed++;
  else if (kind === 'uphill') counts.uphill++;
  else if (kind === 'invalid_value') counts.invalidValue++;
  else if (kind === 'level_discontinuity') counts.levelDiscontinuity++;
  else if (kind === 'seam_mismatch') counts.seamMismatch++;
  if (violations.length < maxViolations) {
    violations.push({ kind, x, y, z, deltaM });
  }
}

function checkSdfGrid(
  sdf: Float32Array,
  level: Float32Array,
  gridSize: number,
  sizeM: number,
  originX: number,
  originZ: number,
  terrainHeightAt: (wx: number, wz: number) => number,
  isoBiasM: number,
  minInteriorDepthM: number,
  maxAdjacentJumpM: number,
  eps: number,
  violations: WaterViolation[],
  counts: WaterValidationResult['counts'],
  maxViolations: number,
): void {
  const step = sizeM / Math.max(1, gridSize - 1);
  // Interior wet threshold: strictly inside the shoreline margin
  const interiorSdf = -Math.max(step * 1.0, 4.0);

  // 1. Check invalid values, interior wet bed clearance, and adjacent water elevation jumps
  for (let iz = 0; iz < gridSize; iz++) {
    const wz = originZ + iz * step;
    const row = iz * gridSize;
    for (let ix = 0; ix < gridSize; ix++) {
      const idx = row + ix;
      const wx = originX + ix * step;
      const d = sdf[idx];
      if (!Number.isFinite(d)) {
        recordViolation('invalid_value', wx, 0, wz, 1, violations, counts, maxViolations);
        continue;
      }
      const wy = level[idx];
      if (d <= isoBiasM && !Number.isFinite(wy)) {
        recordViolation('invalid_value', wx, 0, wz, 1, violations, counts, maxViolations);
        continue;
      }
      if (!Number.isFinite(wy)) continue;

      if (d <= interiorSdf) {
        const th = terrainHeightAt(wx, wz);
        const depth = wy - th;
        if (depth < minInteriorDepthM - eps) {
          recordViolation('shallow_bed', wx, wy, wz, minInteriorDepthM - depth, violations, counts, maxViolations);
        }
      }

      if (d <= isoBiasM) {
        if (ix + 1 < gridSize && sdf[idx + 1] <= isoBiasM && Number.isFinite(level[idx + 1])) {
          const jump = Math.abs(level[idx + 1] - wy);
          if (jump > maxAdjacentJumpM) {
            recordViolation('level_discontinuity', wx + step * 0.5, wy, wz, jump, violations, counts, maxViolations);
          }
        }
        if (iz + 1 < gridSize && sdf[idx + gridSize] <= isoBiasM && Number.isFinite(level[idx + gridSize])) {
          const jump = Math.abs(level[idx + gridSize] - wy);
          if (jump > maxAdjacentJumpM) {
            recordViolation('level_discontinuity', wx, wy, wz + step * 0.5, jump, violations, counts, maxViolations);
          }
        }
      }
    }
  }

  // 2. Check every water mesh iso-edge crossing is at or below terrain
  const checkTriEdges = (v0: IsoPt, v1: IsoPt, v2: IsoPt) => {
    const in0 = v0.d <= isoBiasM;
    const in1 = v1.d <= isoBiasM;
    const in2 = v2.d <= isoBiasM;
    const insideCount = (in0 ? 1 : 0) + (in1 ? 1 : 0) + (in2 ? 1 : 0);
    if (insideCount === 0 || insideCount === 3) return;

    let a = v0;
    let b = v1;
    let c = v2;
    if (insideCount === 1) {
      if (in1) { a = v1; b = v2; c = v0; }
      else if (in2) { a = v2; b = v0; c = v1; }
    } else {
      if (!in1) { a = v1; b = v2; c = v0; }
      else if (!in2) { a = v2; b = v0; c = v1; }
    }
    const p1 = interpIso(a, b, isoBiasM);
    const p2 = interpIso(a, c, isoBiasM);

    const h1 = terrainHeightAt(p1.x, p1.z);
    if (p1.y > h1 + eps) {
      recordViolation('floating_edge', p1.x, p1.y, p1.z, p1.y - h1, violations, counts, maxViolations);
    }
    const h2 = terrainHeightAt(p2.x, p2.z);
    if (p2.y > h2 + eps) {
      recordViolation('floating_edge', p2.x, p2.y, p2.z, p2.y - h2, violations, counts, maxViolations);
    }
  };

  for (let iz = 0; iz < gridSize - 1; iz++) {
    const z0 = originZ + iz * step;
    const z1 = z0 + step;
    const r0 = iz * gridSize;
    const r1 = r0 + gridSize;
    for (let ix = 0; ix < gridSize - 1; ix++) {
      const i00 = r0 + ix;
      const i10 = i00 + 1;
      const i01 = r1 + ix;
      const i11 = i01 + 1;
      const d00 = sdf[i00];
      const d10 = sdf[i10];
      const d01 = sdf[i01];
      const d11 = sdf[i11];
      if (
        !Number.isFinite(d00) || !Number.isFinite(d10) ||
        !Number.isFinite(d01) || !Number.isFinite(d11)
      ) continue;
      if (d00 > isoBiasM && d10 > isoBiasM && d01 > isoBiasM && d11 > isoBiasM) continue;
      if (d00 <= isoBiasM && d10 <= isoBiasM && d01 <= isoBiasM && d11 <= isoBiasM) continue;

      const y00 = level[i00];
      const y10 = level[i10];
      const y01 = level[i01];
      const y11 = level[i11];
      const f00 = Number.isFinite(y00);
      const f10 = Number.isFinite(y10);
      const f01 = Number.isFinite(y01);
      const f11 = Number.isFinite(y11);
      let sum = 0;
      let cnt = 0;
      if (f00) { sum += y00; cnt++; }
      if (f10) { sum += y10; cnt++; }
      if (f01) { sum += y01; cnt++; }
      if (f11) { sum += y11; cnt++; }
      if (cnt === 0) continue;
      const cellMean = sum / cnt;

      const x0 = originX + ix * step;
      const x1 = x0 + step;
      const v00: IsoPt = { x: x0, y: f00 ? y00 : cellMean, z: z0, d: d00 };
      const v10: IsoPt = { x: x1, y: f10 ? y10 : cellMean, z: z0, d: d10 };
      const v01: IsoPt = { x: x0, y: f01 ? y01 : cellMean, z: z1, d: d01 };
      const v11: IsoPt = { x: x1, y: f11 ? y11 : cellMean, z: z1, d: d11 };

      checkTriEdges(v00, v01, v10);
      checkTriEdges(v10, v01, v11);
    }
  }
}

function checkTileSeams(
  waterTiles: ReadonlyArray<WaterTile>,
  isoBiasM: number,
  seamToleranceM: number,
  violations: WaterViolation[],
  counts: WaterValidationResult['counts'],
  maxViolations: number,
): void {
  const byCoord = new Map<string, WaterTile>();
  for (const t of waterTiles) byCoord.set(`${t.tx},${t.tz}`, t);
  const checkBand = isoBiasM + 4;

  for (const t of waterTiles) {
    const n = t.gridSize;
    const step = t.sizeM / Math.max(1, n - 1);

    const east = byCoord.get(`${t.tx + 1},${t.tz}`);
    if (east && east.gridSize === n) {
      const wx = t.minX + t.sizeM;
      for (let iz = 0; iz < n; iz++) {
        const dA = t.sdf[iz * n + (n - 1)];
        const dB = east.sdf[iz * n];
        if (Math.min(dA, dB) > checkBand) continue;
        const wz = t.minZ + iz * step;
        const lA = t.level[iz * n + (n - 1)];
        const lB = east.level[iz * n];
        const sdDiff = Math.abs(dA - dB);
        if (sdDiff > seamToleranceM) {
          recordViolation('seam_mismatch', wx, Number.isFinite(lA) ? lA : 0, wz, sdDiff, violations, counts, maxViolations);
        }
        if (Number.isFinite(lA) !== Number.isFinite(lB)) {
          recordViolation('seam_mismatch', wx, Number.isFinite(lA) ? lA : lB, wz, Infinity, violations, counts, maxViolations);
        } else if (Number.isFinite(lA) && Math.abs(lA - lB) > seamToleranceM) {
          recordViolation('seam_mismatch', wx, lA, wz, Math.abs(lA - lB), violations, counts, maxViolations);
        }
      }
    }

    const south = byCoord.get(`${t.tx},${t.tz + 1}`);
    if (south && south.gridSize === n) {
      const wz = t.minZ + t.sizeM;
      for (let ix = 0; ix < n; ix++) {
        const dA = t.sdf[(n - 1) * n + ix];
        const dB = south.sdf[ix];
        if (Math.min(dA, dB) > checkBand) continue;
        const wx = t.minX + ix * step;
        const lA = t.level[(n - 1) * n + ix];
        const lB = south.level[ix];
        const sdDiff = Math.abs(dA - dB);
        if (sdDiff > seamToleranceM) {
          recordViolation('seam_mismatch', wx, Number.isFinite(lA) ? lA : 0, wz, sdDiff, violations, counts, maxViolations);
        }
        if (Number.isFinite(lA) !== Number.isFinite(lB)) {
          recordViolation('seam_mismatch', wx, Number.isFinite(lA) ? lA : lB, wz, Infinity, violations, counts, maxViolations);
        } else if (Number.isFinite(lA) && Math.abs(lA - lB) > seamToleranceM) {
          recordViolation('seam_mismatch', wx, lA, wz, Math.abs(lA - lB), violations, counts, maxViolations);
        }
      }
    }
  }
}

/**
 * Validates all river reaches and water tiles (or fallback unified SDF) against
 * an arbitrary terrain height function (e.g. exact 4 m grid or LOD 0/1/2 mesh).
 */
export function validateWater(
  rivers: ReadonlyArray<MapRiverPath>,
  terrainHeightAt: (wx: number, wz: number) => number,
  waterTiles: ReadonlyArray<WaterTile> | undefined,
  fallbackSdf?: { sdf: Float32Array; level: Float32Array; size: number; sizeM: number },
  options?: WaterValidateOptions,
): WaterValidationResult {
  const eps = options?.epsilonM ?? 1e-3;
  const minInteriorDepthM = options?.minInteriorDepthM ?? 0.3;
  const isoBiasM = options?.isoBiasM ?? WATER_EDGE_TUCK_M;
  const maxAdjacentJumpM = options?.maxAdjacentJumpM ?? 1.0;
  const seamToleranceM = options?.seamToleranceM ?? 0.05;
  const maxViolations = options?.maxViolations ?? 2000;

  const violations: WaterViolation[] = [];
  const counts: WaterValidationResult['counts'] = {
    total: 0,
    floatingEdge: 0,
    shallowBed: 0,
    uphill: 0,
    invalidValue: 0,
    levelDiscontinuity: 0,
    seamMismatch: 0,
  };

  // 1. Uphill river flow check
  for (const r of rivers) {
    const pts = r.points;
    for (let i = 1; i < pts.length; i++) {
      const diff = pts[i].y - pts[i - 1].y;
      if (diff > eps) {
        recordViolation('uphill', pts[i].x, pts[i].y, pts[i].z, diff, violations, counts, maxViolations);
      }
    }
  }

  // 2. Water edge, bed clearance, NaN/Inf, level continuity & inter-tile seam check
  if (waterTiles && waterTiles.length > 0) {
    for (const tile of waterTiles) {
      checkSdfGrid(
        tile.sdf,
        tile.level,
        tile.gridSize,
        tile.sizeM,
        tile.minX,
        tile.minZ,
        terrainHeightAt,
        isoBiasM,
        minInteriorDepthM,
        maxAdjacentJumpM,
        eps,
        violations,
        counts,
        maxViolations,
      );
    }
    checkTileSeams(waterTiles, isoBiasM, seamToleranceM, violations, counts, maxViolations);
  } else if (fallbackSdf && fallbackSdf.size >= 2) {
    const half = fallbackSdf.sizeM * 0.5;
    checkSdfGrid(
      fallbackSdf.sdf,
      fallbackSdf.level,
      fallbackSdf.size,
      fallbackSdf.sizeM,
      -half,
      -half,
      terrainHeightAt,
      isoBiasM,
      minInteriorDepthM,
      maxAdjacentJumpM,
      eps,
      violations,
      counts,
      maxViolations,
    );
  }

  return { violations, counts };
}

export interface WaterMeshValidationResult {
  totalTris: number;
  invalidVerts: number;
  degenerateTris: number;
  invertedTris: number;
  oversizedTris: number;
  overhangVerts: number;
  invalidNormals: number;
  maxEdgeM: number;
  minNormalY: number;
}

/**
 * Validates raw triangle soup attributes (`position` and optional `normal`) produced by
 * `buildWaterMeshFromSdf`: checks finiteness, CCW +Y winding, non-zero area, max edge length,
 * optional clip-bounds containment, and valid unit normals.
 */
export function validateWaterMeshTriangles(
  positions: ArrayLike<number>,
  normals?: ArrayLike<number>,
  maxEdgeM = 12,
  bounds?: { minX: number; maxX: number; minZ: number; maxZ: number },
  eps = 1e-3,
): WaterMeshValidationResult {
  let totalTris = 0;
  let invalidVerts = 0;
  let degenerateTris = 0;
  let invertedTris = 0;
  let oversizedTris = 0;
  let overhangVerts = 0;
  let invalidNormals = 0;
  let maxSeenEdgeM = 0;
  let minNormalY = Infinity;

  for (let i = 0; i + 8 < positions.length; i += 9) {
    totalTris++;
    const ax = positions[i]; const ay = positions[i + 1]; const az = positions[i + 2];
    const bx = positions[i + 3]; const by = positions[i + 4]; const bz = positions[i + 5];
    const cx = positions[i + 6]; const cy = positions[i + 7]; const cz = positions[i + 8];
    if (!Number.isFinite(ax + ay + az + bx + by + bz + cx + cy + cz)) {
      invalidVerts++;
      continue;
    }
    if (bounds) {
      const checkB = (x: number, z: number) =>
        x < bounds.minX - eps || x > bounds.maxX + eps || z < bounds.minZ - eps || z > bounds.maxZ + eps;
      if (checkB(ax, az) || checkB(bx, bz) || checkB(cx, cz)) overhangVerts++;
    }
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    if (ny < -1e-6) invertedTris++;
    if (Math.abs(ny) < 1e-4) degenerateTris++;
    const e1 = Math.hypot(bx - ax, by - ay, bz - az);
    const e2 = Math.hypot(cx - bx, cy - by, cz - bz);
    const e3 = Math.hypot(ax - cx, ay - cy, az - cz);
    const triMax = Math.max(e1, e2, e3);
    if (triMax > maxSeenEdgeM) maxSeenEdgeM = triMax;
    if (triMax > maxEdgeM) oversizedTris++;

    if (normals) {
      for (let v = 0; v < 9; v += 3) {
        const nx = normals[i + v];
        const nny = normals[i + v + 1];
        const nz = normals[i + v + 2];
        const nLen = Math.hypot(nx, nny, nz);
        if (!Number.isFinite(nLen) || Math.abs(nLen - 1) > 0.05 || nny <= 0) {
          invalidNormals++;
        }
        if (Number.isFinite(nny) && nny < minNormalY) minNormalY = nny;
      }
    }
  }

  return {
    totalTris,
    invalidVerts,
    degenerateTris,
    invertedTris,
    oversizedTris,
    overhangVerts,
    invalidNormals,
    maxEdgeM: maxSeenEdgeM,
    minNormalY: Number.isFinite(minNormalY) ? minNormalY : 1,
  };
}

