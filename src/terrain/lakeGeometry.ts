/**
 * Shared Three.js geometry builder for flat user-created lakes & ponds:
 * - 'pond': triangulates the outline polygon cleanly via ShapeUtils.triangulateShape
 * - 'fillLake': emits compact quads from the flooded binary mask clipped to [-halfM, +halfM]
 */

import * as THREE from 'three';
import type { ComputedLakeMesh } from './mapTypes';

export interface BuiltLakeGeometry {
  geometry: THREE.BufferGeometry;
  samples: Array<{ x: number; y: number; z: number }>;
}

export function buildLakesGeometry(
  lakes: ReadonlyArray<ComputedLakeMesh>,
  sizeM: number,
  yLift = 0,
): BuiltLakeGeometry | null {
  if (!lakes || lakes.length === 0) return null;
  const half = sizeM * 0.5;
  const positions: number[] = [];
  const uvs: number[] = [];
  const samples: Array<{ x: number; y: number; z: number }> = [];

  for (const lake of lakes) {
    const y = lake.levelM + yLift;

    if (lake.type === 'pond' && lake.outline.length >= 3) {
      const contour = lake.outline.map((p) => new THREE.Vector2(p.x, p.z));
      const tris = THREE.ShapeUtils.triangulateShape(contour, []);
      for (const [ia, ib, ic] of tris) {
        const a = lake.outline[ia];
        const b = lake.outline[ib];
        const c = lake.outline[ic];
        positions.push(a.x, y, a.z, b.x, y, b.z, c.x, y, c.z);
        uvs.push(a.x * 0.02, a.z * 0.02, b.x * 0.02, b.z * 0.02, c.x * 0.02, c.z * 0.02);
      }
      if (samples.length < 64) {
        const p0 = lake.outline[0];
        if (Math.abs(p0.x) <= half && Math.abs(p0.z) <= half) {
          samples.push({ x: p0.x, y, z: p0.z });
        }
      }
      continue;
    }

    if (lake.type === 'fillLake' && lake.mask && lake.maskBounds) {
      const mb = lake.maskBounds;
      const g = mb.gridSize;
      const cell = mb.sizeM / Math.max(1, g - 1);
      const mask = lake.mask;
      let sampleStep = 0;

      // Soften binary pixel mask once for smooth non-rectangular fallback shorelines
      const cov = new Float32Array(g * g);
      for (let i = 0; i < g * g; i++) cov[i] = mask[i] === 1 ? 1.0 : 0.0;
      const tmp = new Float32Array(g * g);
      for (let pass = 0; pass < 2; pass++) {
        tmp.set(cov);
        for (let mz = 1; mz < g - 1; mz++) {
          const row = mz * g;
          for (let mx = 1; mx < g - 1; mx++) {
            const idx = row + mx;
            tmp[idx] =
              cov[idx] * 0.4 +
              (cov[idx - 1] + cov[idx + 1] + cov[idx - g] + cov[idx + g]) * 0.12 +
              (cov[idx - g - 1] + cov[idx - g + 1] + cov[idx + g - 1] + cov[idx + g + 1]) * 0.03;
          }
        }
        cov.set(tmp);
      }

      const iso = 0.48;
      const interpIso = (ax: number, az: number, av: number, bx: number, bz: number, bv: number) => {
        const d = bv - av;
        const t = Math.abs(d) > 1e-6 ? Math.max(0, Math.min(1, (iso - av) / d)) : 0.5;
        return { x: ax + (bx - ax) * t, z: az + (bz - az) * t };
      };
      const pushTriClipped = (
        ax: number, az: number, av: number,
        bx: number, bz: number, bv: number,
        cx: number, cz: number, cv: number,
      ) => {
        const inA = av >= iso;
        const inB = bv >= iso;
        const inC = cv >= iso;
        const cnt = (inA ? 1 : 0) + (inB ? 1 : 0) + (inC ? 1 : 0);
        if (cnt === 0) return;
        const emit = (p0x: number, p0z: number, p1x: number, p1z: number, p2x: number, p2z: number) => {
          type P2 = { x: number; z: number };
          const clip = (poly: P2[], ins: (p: P2) => boolean, isect: (a: P2, b: P2) => P2): P2[] => {
            if (poly.length === 0) return poly;
            const out: P2[] = [];
            let prev = poly[poly.length - 1];
            let prevIn = ins(prev);
            for (let i = 0; i < poly.length; i++) {
              const cur = poly[i];
              const curIn = ins(cur);
              if (curIn) {
                if (!prevIn) out.push(isect(prev, cur));
                out.push(cur);
              } else if (prevIn) {
                out.push(isect(prev, cur));
              }
              prev = cur;
              prevIn = curIn;
            }
            return out;
          };
          const lerpP = (a: P2, b: P2, t: number): P2 => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
          let poly: P2[] = [{ x: p0x, z: p0z }, { x: p1x, z: p1z }, { x: p2x, z: p2z }];
          poly = clip(poly, (p) => p.x >= -half, (a, b) => lerpP(a, b, (-half - a.x) / (b.x - a.x)));
          poly = clip(poly, (p) => p.x <= half, (a, b) => lerpP(a, b, (half - a.x) / (b.x - a.x)));
          poly = clip(poly, (p) => p.z >= -half, (a, b) => lerpP(a, b, (-half - a.z) / (b.z - a.z)));
          poly = clip(poly, (p) => p.z <= half, (a, b) => lerpP(a, b, (half - a.z) / (b.z - a.z)));
          for (let i = 1; i + 1 < poly.length; i++) {
            const a = poly[0];
            let b = poly[i];
            let c = poly[i + 1];
            const ny = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
            if (Math.abs(ny) < 1e-4) continue;
            if (ny < 0) { const tmp = b; b = c; c = tmp; }
            positions.push(a.x, y, a.z, b.x, y, b.z, c.x, y, c.z);
            uvs.push(a.x * 0.02, a.z * 0.02, b.x * 0.02, b.z * 0.02, c.x * 0.02, c.z * 0.02);
          }
        };
        if (cnt === 3) {
          emit(ax, az, bx, bz, cx, cz);
          return;
        }
        if (cnt === 1) {
          let p0x = ax, p0z = az, p0v = av;
          let p1x = bx, p1z = bz, p1v = bv;
          let p2x = cx, p2z = cz, p2v = cv;
          if (inB) { p0x = bx; p0z = bz; p0v = bv; p1x = cx; p1z = cz; p1v = cv; p2x = ax; p2z = az; p2v = av; }
          else if (inC) { p0x = cx; p0z = cz; p0v = cv; p1x = ax; p1z = az; p1v = av; p2x = bx; p2z = bz; p2v = bv; }
          const e1 = interpIso(p0x, p0z, p0v, p1x, p1z, p1v);
          const e2 = interpIso(p0x, p0z, p0v, p2x, p2z, p2v);
          emit(p0x, p0z, e1.x, e1.z, e2.x, e2.z);
        } else {
          let p0x = ax, p0z = az, p0v = av;
          let p1x = bx, p1z = bz, p1v = bv;
          let p2x = cx, p2z = cz, p2v = cv;
          if (!inB) { p0x = bx; p0z = bz; p0v = bv; p1x = cx; p1z = cz; p1v = cv; p2x = ax; p2z = az; p2v = av; }
          else if (!inC) { p0x = cx; p0z = cz; p0v = cv; p1x = ax; p1z = az; p1v = av; p2x = bx; p2z = bz; p2v = bv; }
          const e1 = interpIso(p0x, p0z, p0v, p1x, p1z, p1v);
          const e2 = interpIso(p0x, p0z, p0v, p2x, p2z, p2v);
          emit(e1.x, e1.z, p1x, p1z, p2x, p2z);
          emit(e1.x, e1.z, p2x, p2z, e2.x, e2.z);
        }
      };

      for (let mz = 0; mz < g - 1; mz++) {
        const z0 = mb.minZ + mz * cell;
        const z1 = z0 + cell;
        if (z1 < -half || z0 > half) continue;
        const r0 = mz * g;
        const r1 = r0 + g;
        for (let mx = 0; mx < g - 1; mx++) {
          const v00 = cov[r0 + mx];
          const v10 = cov[r0 + mx + 1];
          const v01 = cov[r1 + mx];
          const v11 = cov[r1 + mx + 1];
          if (v00 < iso && v10 < iso && v01 < iso && v11 < iso) continue;
          const x0 = mb.minX + mx * cell;
          const x1 = x0 + cell;
          if (x1 < -half || x0 > half) continue;
          pushTriClipped(x0, z0, v00, x0, z1, v01, x1, z0, v10);
          pushTriClipped(x1, z0, v10, x0, z1, v01, x1, z1, v11);
          if ((v00 >= iso || v11 >= iso) && sampleStep++ % 16 === 0 && samples.length < 64) {
            samples.push({ x: (x0 + x1) * 0.5, y, z: (z0 + z1) * 0.5 });
          }
        }
      }
    }
  }

  if (positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return { geometry: geo, samples };
}
