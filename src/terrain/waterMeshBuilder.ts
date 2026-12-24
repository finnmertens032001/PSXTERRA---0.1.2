/**
 * Builds a single, seamless, non-overlapping Three.js water surface mesh directly from
 * the unified water SDF & water-level field using exact per-triangle SDF clipping.
 * - Zero overlapping faces on bends or confluences
 * - Exact interpolated shorelines (crisp curves, islands only where truly above water)
 * - Clean world-space UVs with zero stretched strip seams
 */

import * as THREE from 'three';

export interface SdfWaterMeshResult {
  geometry: THREE.BufferGeometry;
  samples: Array<{ x: number; y: number; z: number }>;
}

export interface WaterClipBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface ClipV {
  x: number;
  y: number;
  z: number;
  d: number;
  nx: number;
  ny: number;
  nz: number;
}

function normalizeNormal(nx: number, ny: number, nz: number): [number, number, number] {
  const len = Math.hypot(nx, ny, nz);
  if (!Number.isFinite(len) || len < 1e-6) return [0, 1, 0];
  return [nx / len, ny / len, nz / len];
}

function interpV(a: ClipV, b: ClipV, iso: number): ClipV {
  const denom = b.d - a.d;
  const t = Math.abs(denom) > 1e-6 ? Math.max(0, Math.min(1, (iso - a.d) / denom)) : 0.5;
  const [nx, ny, nz] = normalizeNormal(
    a.nx + (b.nx - a.nx) * t,
    a.ny + (b.ny - a.ny) * t,
    a.nz + (b.nz - a.nz) * t,
  );
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
    d: iso,
    nx,
    ny,
    nz,
  };
}

function clipPolyEdge(
  poly: ClipV[],
  inside: (v: ClipV) => boolean,
  intersect: (a: ClipV, b: ClipV) => ClipV,
): ClipV[] {
  if (poly.length === 0) return poly;
  const out: ClipV[] = [];
  let prev = poly[poly.length - 1];
  let prevIn = inside(prev);
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const curIn = inside(cur);
    if (curIn) {
      if (!prevIn) out.push(intersect(prev, cur));
      out.push(cur);
    } else if (prevIn) {
      out.push(intersect(prev, cur));
    }
    prev = cur;
    prevIn = curIn;
  }
  return out;
}

function lerpClip(a: ClipV, b: ClipV, t: number): ClipV {
  const ct = Math.max(0, Math.min(1, t));
  const [nx, ny, nz] = normalizeNormal(
    a.nx + (b.nx - a.nx) * ct,
    a.ny + (b.ny - a.ny) * ct,
    a.nz + (b.nz - a.nz) * ct,
  );
  return {
    x: a.x + (b.x - a.x) * ct,
    y: a.y + (b.y - a.y) * ct,
    z: a.z + (b.z - a.z) * ct,
    d: a.d + (b.d - a.d) * ct,
    nx,
    ny,
    nz,
  };
}

function emitSafeTri(
  pos: number[],
  norm: number[],
  uv: number[],
  a: ClipV,
  b: ClipV,
  c: ClipV,
  uvScale: number,
): void {
  if (
    !Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(a.z) ||
    !Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.z) ||
    !Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.z)
  ) {
    return;
  }
  // Signed XZ normal Y component for CCW (+Y upward): (b - a) x (c - a) -> bz*cx - bx*cz
  const ny = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
  if (Math.abs(ny) < 1e-4) return;
  let v0 = a;
  let v1 = b;
  let v2 = c;
  if (ny < 0) {
    v1 = c;
    v2 = b;
  }
  pos.push(v0.x, v0.y, v0.z, v1.x, v1.y, v1.z, v2.x, v2.y, v2.z);
  norm.push(v0.nx, v0.ny, v0.nz, v1.nx, v1.ny, v1.nz, v2.nx, v2.ny, v2.nz);
  uv.push(
    v0.x * uvScale, v0.z * uvScale,
    v1.x * uvScale, v1.z * uvScale,
    v2.x * uvScale, v2.z * uvScale,
  );
}

function pushTri(
  pos: number[],
  norm: number[],
  uv: number[],
  a: ClipV,
  b: ClipV,
  c: ClipV,
  uvScale: number,
  clipBounds?: WaterClipBounds,
): void {
  if (!clipBounds) {
    emitSafeTri(pos, norm, uv, a, b, c, uvScale);
    return;
  }
  const { minX, maxX, minZ, maxZ } = clipBounds;
  if (
    a.x >= minX && a.x <= maxX && a.z >= minZ && a.z <= maxZ &&
    b.x >= minX && b.x <= maxX && b.z >= minZ && b.z <= maxZ &&
    c.x >= minX && c.x <= maxX && c.z >= minZ && c.z <= maxZ
  ) {
    emitSafeTri(pos, norm, uv, a, b, c, uvScale);
    return;
  }
  if (
    (a.x < minX && b.x < minX && c.x < minX) ||
    (a.x > maxX && b.x > maxX && c.x > maxX) ||
    (a.z < minZ && b.z < minZ && c.z < minZ) ||
    (a.z > maxZ && b.z > maxZ && c.z > maxZ)
  ) {
    return;
  }
  let poly: ClipV[] = [a, b, c];
  poly = clipPolyEdge(poly, (v) => v.x >= minX, (p, q) => lerpClip(p, q, (minX - p.x) / (q.x - p.x)));
  poly = clipPolyEdge(poly, (v) => v.x <= maxX, (p, q) => lerpClip(p, q, (maxX - p.x) / (q.x - p.x)));
  poly = clipPolyEdge(poly, (v) => v.z >= minZ, (p, q) => lerpClip(p, q, (minZ - p.z) / (q.z - p.z)));
  poly = clipPolyEdge(poly, (v) => v.z <= maxZ, (p, q) => lerpClip(p, q, (maxZ - p.z) / (q.z - p.z)));
  for (let i = 1; i + 1 < poly.length; i++) {
    emitSafeTri(pos, norm, uv, poly[0], poly[i], poly[i + 1], uvScale);
  }
}

function clipAndEmitTriangle(
  pos: number[],
  norm: number[],
  uv: number[],
  v0: ClipV,
  v1: ClipV,
  v2: ClipV,
  iso: number,
  uvScale: number,
  clipBounds?: WaterClipBounds,
): void {
  const in0 = v0.d <= iso;
  const in1 = v1.d <= iso;
  const in2 = v2.d <= iso;
  const count = (in0 ? 1 : 0) + (in1 ? 1 : 0) + (in2 ? 1 : 0);
  if (count === 0) return;
  if (count === 3) {
    pushTri(pos, norm, uv, v0, v1, v2, uvScale, clipBounds);
    return;
  }

  // Rotate vertices so the odd-one-out is first
  let a = v0;
  let b = v1;
  let c = v2;
  if (count === 1) {
    if (in1) { a = v1; b = v2; c = v0; }
    else if (in2) { a = v2; b = v0; c = v1; }
    const ab = interpV(a, b, iso);
    const ac = interpV(a, c, iso);
    pushTri(pos, norm, uv, a, ab, ac, uvScale, clipBounds);
  } else {
    // count === 2: put the single OUTSIDE vertex first
    if (!in1) { a = v1; b = v2; c = v0; }
    else if (!in2) { a = v2; b = v0; c = v1; }
    const ab = interpV(a, b, iso);
    const ac = interpV(a, c, iso);
    pushTri(pos, norm, uv, ab, b, c, uvScale, clipBounds);
    pushTri(pos, norm, uv, ab, c, ac, uvScale, clipBounds);
  }
}

export function buildWaterMeshFromSdf(
  sdf: Float32Array,
  level: Float32Array,
  size: number,
  sizeM: number,
  yLift = 0,
  uvScale = 0.018,
  /** Positive small tuck pushes water slightly beneath sloping banks so no gap appears. */
  isoBiasM = 0.8,
  originX?: number,
  originZ?: number,
  clipBounds?: WaterClipBounds,
): SdfWaterMeshResult | null {
  const minX = originX ?? -sizeM * 0.5;
  const minZ = originZ ?? -sizeM * 0.5;
  const step = sizeM / Math.max(1, size - 1);
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const samples: Array<{ x: number; y: number; z: number }> = [];
  let sampleCounter = 0;

  // Compute smooth analytic normal at grid vertex (ix, iz) from neighboring finite water levels
  // so gently sloping rivers/blends shade smoothly instead of showing flat-triangle checkerboards.
  const gridNormal = (ix: number, iz: number, yC: number): [number, number, number] => {
    const row = iz * size;
    const hasL = ix > 0 && Number.isFinite(level[row + ix - 1]);
    const hasR = ix + 1 < size && Number.isFinite(level[row + ix + 1]);
    const hasU = iz > 0 && Number.isFinite(level[row - size + ix]);
    const hasD = iz + 1 < size && Number.isFinite(level[row + size + ix]);
    let dhdx = 0;
    if (hasL && hasR) dhdx = (level[row + ix + 1] - level[row + ix - 1]) / (2 * step);
    else if (hasR) dhdx = (level[row + ix + 1] - yC) / step;
    else if (hasL) dhdx = (yC - level[row + ix - 1]) / step;
    let dhdz = 0;
    if (hasU && hasD) dhdz = (level[row + size + ix] - level[row - size + ix]) / (2 * step);
    else if (hasD) dhdz = (level[row + size + ix] - yC) / step;
    else if (hasU) dhdz = (yC - level[row - size + ix]) / step;
    return normalizeNormal(-dhdx, 1, -dhdz);
  };

  for (let iz = 0; iz < size - 1; iz++) {
    const z0 = minZ + iz * step;
    const z1 = z0 + step;
    if (clipBounds && (z1 < clipBounds.minZ || z0 > clipBounds.maxZ)) continue;
    const r0 = iz * size;
    const r1 = r0 + size;

    for (let ix = 0; ix < size - 1; ix++) {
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

      const x0 = minX + ix * step;
      const x1 = x0 + step;
      if (clipBounds && (x1 < clipBounds.minX || x0 > clipBounds.maxX)) continue;

      const y00 = level[i00];
      const y10 = level[i10];
      const y01 = level[i01];
      const y11 = level[i11];
      const f00 = Number.isFinite(y00);
      const f10 = Number.isFinite(y10);
      const f01 = Number.isFinite(y01);
      const f11 = Number.isFinite(y11);
      // Skip cells where any wet-side corner lacks a valid finite elevation (prevents fake flat steps)
      if (
        (d00 <= isoBiasM && !f00) || (d10 <= isoBiasM && !f10) ||
        (d01 <= isoBiasM && !f01) || (d11 <= isoBiasM && !f11)
      ) continue;

      let validSum = 0;
      let validCnt = 0;
      if (f00) { validSum += y00; validCnt++; }
      if (f10) { validSum += y10; validCnt++; }
      if (f01) { validSum += y01; validCnt++; }
      if (f11) { validSum += y11; validCnt++; }
      if (validCnt === 0) continue;
      const cellMean = validSum / validCnt;

      const cy00 = f00 ? y00 : cellMean;
      const cy10 = f10 ? y10 : cellMean;
      const cy01 = f01 ? y01 : cellMean;
      const cy11 = f11 ? y11 : cellMean;
      const n00 = gridNormal(ix, iz, cy00);
      const n10 = gridNormal(ix + 1, iz, cy10);
      const n01 = gridNormal(ix, iz + 1, cy01);
      const n11 = gridNormal(ix + 1, iz + 1, cy11);

      const v00: ClipV = { x: x0, y: cy00 + yLift, z: z0, d: d00, nx: n00[0], ny: n00[1], nz: n00[2] };
      const v10: ClipV = { x: x1, y: cy10 + yLift, z: z0, d: d10, nx: n10[0], ny: n10[1], nz: n10[2] };
      const v01: ClipV = { x: x0, y: cy01 + yLift, z: z1, d: d01, nx: n01[0], ny: n01[1], nz: n01[2] };
      const v11: ClipV = { x: x1, y: cy11 + yLift, z: z1, d: d11, nx: n11[0], ny: n11[1], nz: n11[2] };

      clipAndEmitTriangle(pos, norm, uv, v00, v01, v10, isoBiasM, uvScale, clipBounds);
      clipAndEmitTriangle(pos, norm, uv, v10, v01, v11, isoBiasM, uvScale, clipBounds);

      if ((d00 <= 0 || d11 <= 0) && sampleCounter++ % 28 === 0 && samples.length < 96) {
        const sx = (x0 + x1) * 0.5;
        const sz = (z0 + z1) * 0.5;
        if (
          !clipBounds ||
          (sx >= clipBounds.minX && sx <= clipBounds.maxX && sz >= clipBounds.minZ && sz <= clipBounds.maxZ)
        ) {
          samples.push({ x: sx, y: cellMean, z: sz });
        }
      }
    }
  }

  if (pos.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return { geometry: geo, samples };
}
