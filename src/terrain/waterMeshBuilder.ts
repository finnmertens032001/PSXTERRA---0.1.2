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
}

function interpV(a: ClipV, b: ClipV, iso: number): ClipV {
  const denom = b.d - a.d;
  const t = Math.abs(denom) > 1e-6 ? Math.max(0, Math.min(1, (iso - a.d) / denom)) : 0.5;
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
    d: iso,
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
  return {
    x: a.x + (b.x - a.x) * ct,
    y: a.y + (b.y - a.y) * ct,
    z: a.z + (b.z - a.z) * ct,
    d: a.d + (b.d - a.d) * ct,
  };
}

function emitSafeTri(
  pos: number[],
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
  uv.push(
    v0.x * uvScale, v0.z * uvScale,
    v1.x * uvScale, v1.z * uvScale,
    v2.x * uvScale, v2.z * uvScale,
  );
}

function pushTri(
  pos: number[],
  uv: number[],
  a: ClipV,
  b: ClipV,
  c: ClipV,
  uvScale: number,
  clipBounds?: WaterClipBounds,
): void {
  if (!clipBounds) {
    emitSafeTri(pos, uv, a, b, c, uvScale);
    return;
  }
  const { minX, maxX, minZ, maxZ } = clipBounds;
  if (
    a.x >= minX && a.x <= maxX && a.z >= minZ && a.z <= maxZ &&
    b.x >= minX && b.x <= maxX && b.z >= minZ && b.z <= maxZ &&
    c.x >= minX && c.x <= maxX && c.z >= minZ && c.z <= maxZ
  ) {
    emitSafeTri(pos, uv, a, b, c, uvScale);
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
    emitSafeTri(pos, uv, poly[0], poly[i], poly[i + 1], uvScale);
  }
}

function clipAndEmitTriangle(
  pos: number[],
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
    pushTri(pos, uv, v0, v1, v2, uvScale, clipBounds);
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
    pushTri(pos, uv, a, ab, ac, uvScale, clipBounds);
  } else {
    // count === 2: put the single OUTSIDE vertex first
    if (!in1) { a = v1; b = v2; c = v0; }
    else if (!in2) { a = v2; b = v0; c = v1; }
    const ab = interpV(a, b, iso);
    const ac = interpV(a, c, iso);
    pushTri(pos, uv, ab, b, c, uvScale, clipBounds);
    pushTri(pos, uv, ab, c, ac, uvScale, clipBounds);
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
  const uv: number[] = [];
  const samples: Array<{ x: number; y: number; z: number }> = [];
  let sampleCounter = 0;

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
      let validSum = 0;
      let validCnt = 0;
      if (f00) { validSum += y00; validCnt++; }
      if (f10) { validSum += y10; validCnt++; }
      if (f01) { validSum += y01; validCnt++; }
      if (f11) { validSum += y11; validCnt++; }
      if (validCnt === 0) continue;
      // Only substitute cell-local finite mean for isolated dry-side corners; never arbitrary first corner
      const cellMean = validSum / validCnt;

      const v00: ClipV = { x: x0, y: (f00 ? y00 : cellMean) + yLift, z: z0, d: d00 };
      const v10: ClipV = { x: x1, y: (f10 ? y10 : cellMean) + yLift, z: z0, d: d10 };
      const v01: ClipV = { x: x0, y: (f01 ? y01 : cellMean) + yLift, z: z1, d: d01 };
      const v11: ClipV = { x: x1, y: (f11 ? y11 : cellMean) + yLift, z: z1, d: d11 };

      clipAndEmitTriangle(pos, uv, v00, v01, v10, isoBiasM, uvScale, clipBounds);
      clipAndEmitTriangle(pos, uv, v10, v01, v11, isoBiasM, uvScale, clipBounds);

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
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return { geometry: geo, samples };
}
