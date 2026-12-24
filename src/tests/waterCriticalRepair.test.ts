/**
 * Critical water system regression suite verifying:
 * - Zero NaN/Infinity in water SDF/level/mesh vertices
 * - Zero tile-boundary SDF/level seam mismatches across multi-tile worlds
 * - Zero overhanging water triangles past [-halfM, +halfM] on non-256-multiple worlds
 * - Zero degenerate or inverted triangles on clipped water meshes
 * - Smooth water surface elevation transitions at river-lake, river-sea, and confluence junctions
 * - Exact carving/SDF lake mask agreement (zero exposed terrain strips inside wet cells)
 * - Zero floating edges / shallow beds across LOD 0/1/2 terrain chunks
 */

import { describe, expect, it } from 'vitest';
import {
  buildAdaptiveChunkGeometry,
  sampleAdaptiveChunkSurfaceHeight,
} from '../terrain/chunkLodBuilder';
import { buildRiversAndCarve } from '../terrain/flowHydrology';
import { sampleHeightfieldWorld } from '../terrain/heightfield';
import {
  DEFAULT_MAP_SLIDERS,
  type ComputedLakeMesh,
  type MapRiverPath,
} from '../terrain/mapTypes';
import { buildWaterMeshFromSdf } from '../terrain/waterMeshBuilder';
import { isPointInLakeMask } from '../terrain/waterSdf';
import {
  buildSparseWaterTiles,
  indexWaterTiles,
  WATER_EDGE_TUCK_M,
} from '../terrain/waterTiles';
import { validateWater } from '../terrain/waterValidator';

function makeGrid(sizeM: number, spacingM: number, fn: (wx: number, wz: number) => number) {
  const gridSize = Math.round(sizeM / spacingM) + 1;
  const heights = new Float32Array(gridSize * gridSize);
  const half = sizeM * 0.5;
  let minElev = Infinity;
  let maxElev = -Infinity;
  for (let iz = 0; iz < gridSize; iz++) {
    const wz = -half + (iz / (gridSize - 1)) * sizeM;
    for (let ix = 0; ix < gridSize; ix++) {
      const wx = -half + (ix / (gridSize - 1)) * sizeM;
      const v = fn(wx, wz);
      heights[iz * gridSize + ix] = v;
      if (v < minElev) minElev = v;
      if (v > maxElev) maxElev = v;
    }
  }
  return { gridSize, heights, minElev, maxElev, sizeM, spacingM };
}

function inspectMeshGeometry(
  res: ReturnType<typeof buildRiversAndCarve>,
  sizeM: number,
) {
  const halfM = sizeM * 0.5;
  const clipBounds = { minX: -halfM, maxX: halfM, minZ: -halfM, maxZ: halfM };
  let totalTris = 0;
  let invalidVerts = 0;
  let degenTris = 0;
  let invertedTris = 0;
  let overhangVerts = 0;
  let maxEdgeM = 0;

  for (const t of res.waterTiles ?? []) {
    const built = buildWaterMeshFromSdf(
      t.sdf,
      t.level,
      t.gridSize,
      t.sizeM,
      0,
      0.065,
      WATER_EDGE_TUCK_M,
      t.minX,
      t.minZ,
      clipBounds,
    );
    if (!built) continue;
    const pos = built.geometry.getAttribute('position').array as Float32Array;
    for (let i = 0; i < pos.length; i += 9) {
      totalTris++;
      const ax = pos[i]; const ay = pos[i + 1]; const az = pos[i + 2];
      const bx = pos[i + 3]; const by = pos[i + 4]; const bz = pos[i + 5];
      const cx = pos[i + 6]; const cy = pos[i + 7]; const cz = pos[i + 8];
      if (!Number.isFinite(ax + ay + az + bx + by + bz + cx + cy + cz)) {
        invalidVerts++;
        continue;
      }
      if (
        Math.abs(ax) > halfM + 1e-3 || Math.abs(az) > halfM + 1e-3 ||
        Math.abs(bx) > halfM + 1e-3 || Math.abs(bz) > halfM + 1e-3 ||
        Math.abs(cx) > halfM + 1e-3 || Math.abs(cz) > halfM + 1e-3
      ) {
        overhangVerts++;
      }
      const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      if (ny < -1e-6) invertedTris++;
      if (Math.abs(ny) < 1e-4) degenTris++;
      const e1 = Math.hypot(bx - ax, by - ay, bz - az);
      const e2 = Math.hypot(cx - bx, cy - by, cz - bz);
      const e3 = Math.hypot(ax - cx, ay - cy, az - cz);
      maxEdgeM = Math.max(maxEdgeM, e1, e2, e3);
    }
    built.geometry.dispose();
  }

  return { totalTris, invalidVerts, degenTris, invertedTris, overhangVerts, maxEdgeM };
}

function makeCircleFillLake(
  editId: string,
  cx: number,
  cz: number,
  radiusM: number,
  levelM: number,
  waterKind: 'lake' | 'pond' | 'wetlandPool' = 'lake',
): ComputedLakeMesh {
  const mg = 65;
  const span = radiusM * 2.6;
  const mb = { minX: cx - span * 0.5, minZ: cz - span * 0.5, sizeM: span, gridSize: mg };
  const mask = new Uint8Array(mg * mg);
  for (let iz = 0; iz < mg; iz++) {
    const wz = mb.minZ + (iz / (mg - 1)) * mb.sizeM;
    for (let ix = 0; ix < mg; ix++) {
      const wx = mb.minX + (ix / (mg - 1)) * mb.sizeM;
      if (Math.hypot(wx - cx, wz - cz) <= radiusM) mask[iz * mg + ix] = 1;
    }
  }
  return { editId, type: 'fillLake', waterKind, levelM, outline: [], maskBounds: mb, mask };
}

describe('Critical water system repair regressions', () => {
  it('1. Large flat lake stays exact level with zero seam mismatch and clean geometry', () => {
    const g = makeGrid(512, 4, (x, z) => 10 + Math.pow(Math.hypot(x, z) / 110, 2) * 8);
    const lake = makeCircleFillLake('flat-lake', 0, 0, 110, 18, 'lake');
    const res = buildRiversAndCarve(
      null,
      g.heights,
      new Uint8Array(g.gridSize * g.gridSize),
      g.gridSize,
      g.sizeM,
      g.spacingM,
      g.minElev,
      g.maxElev,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: false },
      [],
      undefined,
      [],
      [lake],
    );
    const val = validateWater(res.rivers, (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz), res.waterTiles);
    const geo = inspectMeshGeometry(res, g.sizeM);
    expect(val.counts.total).toBe(0);
    expect(geo.totalTris).toBeGreaterThan(1000);
    expect(geo.invalidVerts).toBe(0);
    expect(geo.degenTris).toBe(0);
    expect(geo.invertedTris).toBe(0);
    expect(geo.overhangVerts).toBe(0);
    expect(geo.maxEdgeM).toBeLessThanOrEqual(6.5);
    for (const t of res.waterTiles ?? []) {
      for (let i = 0; i < t.sdf.length; i++) {
        if (t.sdf[i] <= 0) expect(t.level[i]).toBeCloseTo(18, 4);
      }
    }
  });

  it('2. Ocean on non-256-multiple world (600 m) clips cleanly with zero overhang and zero seam errors', () => {
    const g = makeGrid(600, 4, (x, z) => (x < 0 ? 18 - (x + 300) * 0.04 : 4 - x * 0.03 + Math.sin(z * 0.02) * 3));
    const res = buildRiversAndCarve(
      null,
      g.heights,
      new Uint8Array(g.gridSize * g.gridSize),
      g.gridSize,
      g.sizeM,
      g.spacingM,
      g.minElev,
      g.maxElev,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: true, seaLevelOffsetM: 9 - g.minElev },
      [],
      undefined,
      [],
      [],
    );
    const val = validateWater(res.rivers, (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz), res.waterTiles);
    const geo = inspectMeshGeometry(res, g.sizeM);
    expect(val.counts.total).toBe(0);
    expect(geo.overhangVerts).toBe(0);
    expect(geo.degenTris).toBe(0);
    expect(geo.invertedTris).toBe(0);
    expect(geo.invalidVerts).toBe(0);
  });

  it('3. Winding river crossing multiple tiles produces zero seam errors or invalid triangles', () => {
    const g = makeGrid(512, 4, (x, z) => 20 - (x + 256) * 0.02 + Math.abs(z - Math.sin(x * 0.02) * 80) * 0.08);
    const river: MapRiverPath = {
      id: 1,
      points: Array.from({ length: 41 }, (_, i) => {
        const x = -240 + i * 12;
        return { x, y: 18 - i * 0.25, z: Math.sin(x * 0.02) * 80, widthM: 14, depthM: 2, speed: 1, slope: 0.02 };
      }),
    };
    const res = buildRiversAndCarve(
      null,
      g.heights,
      new Uint8Array(g.gridSize * g.gridSize),
      g.gridSize,
      g.sizeM,
      g.spacingM,
      g.minElev,
      g.maxElev,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: false },
      [river],
      undefined,
      [],
      [],
    );
    const val = validateWater(res.rivers, (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz), res.waterTiles);
    const geo = inspectMeshGeometry(res, g.sizeM);
    expect(val.counts.total).toBe(0);
    expect(geo.degenTris).toBe(0);
    expect(geo.invertedTris).toBe(0);
    expect(geo.invalidVerts).toBe(0);
  });

  it('4. River with sharp 90-degree bends stays continuous with zero discontinuities', () => {
    const g = makeGrid(512, 4, () => 14);
    const river: MapRiverPath = {
      id: 2,
      points: [
        { x: -200, z: -80, y: 16 },
        { x: -40, z: -80, y: 15 },
        { x: -40, z: 80, y: 14 },
        { x: 60, z: 80, y: 13 },
        { x: 60, z: -60, y: 12 },
        { x: 200, z: -60, y: 11 },
      ].map((p) => ({ ...p, widthM: 18, depthM: 2.2, speed: 1.2, slope: 0.01 })),
    };
    const res = buildRiversAndCarve(
      null,
      g.heights,
      new Uint8Array(g.gridSize * g.gridSize),
      g.gridSize,
      g.sizeM,
      g.spacingM,
      g.minElev,
      g.maxElev,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: false },
      [river],
      undefined,
      [],
      [],
    );
    const val = validateWater(res.rivers, (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz), res.waterTiles);
    const geo = inspectMeshGeometry(res, g.sizeM);
    expect(val.counts.total).toBe(0);
    expect(geo.invalidVerts).toBe(0);
    expect(geo.invertedTris).toBe(0);
    expect(geo.degenTris).toBe(0);
  });

  it('5. River flowing into a lower lake blends smoothly with zero vertical mouth cliff', () => {
    const g = makeGrid(512, 4, (x, z) => {
      const r = Math.hypot(x - 100, z);
      return x < 0 ? 18 - (x + 256) * 0.02 + Math.abs(z) * 0.05 : 6 + Math.pow(r / 90, 2) * 8;
    });
    const lake = makeCircleFillLake('mouth-lake', 100, 0, 85, 10, 'lake');
    const river: MapRiverPath = {
      id: 3,
      points: Array.from({ length: 26 }, (_, i) => ({
        x: -220 + i * 11,
        y: 16 - i * 0.22,
        z: 0,
        widthM: 16,
        depthM: 2,
        speed: 1,
        slope: 0.02,
      })),
    };
    const res = buildRiversAndCarve(
      null,
      g.heights,
      new Uint8Array(g.gridSize * g.gridSize),
      g.gridSize,
      g.sizeM,
      g.spacingM,
      g.minElev,
      g.maxElev,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: false },
      [river],
      undefined,
      [],
      [lake],
    );
    const val = validateWater(res.rivers, (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz), res.waterTiles);
    const geo = inspectMeshGeometry(res, g.sizeM);
    expect(val.counts.levelDiscontinuity).toBe(0);
    expect(val.counts.seamMismatch).toBe(0);
    expect(val.counts.floatingEdge).toBe(0);
    expect(val.counts.shallowBed).toBe(0);
    expect(val.counts.invalidValue).toBe(0);
    expect(geo.degenTris).toBe(0);
    expect(geo.invertedTris).toBe(0);
  });

  it('6. River confluence produces zero degenerate triangles and zero elevation cliffs', () => {
    const g = makeGrid(512, 4, () => 19);
    const rA: MapRiverPath = {
      id: 10,
      points: [
        { x: -220, y: 18, z: -120, widthM: 12, depthM: 1.8, speed: 1.1, slope: 0.02 },
        { x: 0, y: 14, z: 0, widthM: 16, depthM: 2.2, speed: 1.0, slope: 0.015 },
        { x: 220, y: 11, z: 0, widthM: 24, depthM: 2.6, speed: 0.9, slope: 0.01 },
      ],
    };
    const rB: MapRiverPath = {
      id: 11,
      points: [
        { x: -200, y: 19, z: 140, widthM: 10, depthM: 1.5, speed: 1.2, slope: 0.025 },
        { x: 0, y: 14.5, z: 0, widthM: 14, depthM: 2.0, speed: 1.0, slope: 0.015 },
      ],
    };
    const res = buildRiversAndCarve(
      null,
      g.heights,
      new Uint8Array(g.gridSize * g.gridSize),
      g.gridSize,
      g.sizeM,
      g.spacingM,
      g.minElev,
      g.maxElev,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: false },
      [rA, rB],
      undefined,
      [],
      [],
    );
    const val = validateWater(res.rivers, (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz), res.waterTiles);
    const geo = inspectMeshGeometry(res, g.sizeM);
    expect(val.counts.total).toBe(0);
    expect(geo.degenTris).toBe(0);
    expect(geo.invertedTris).toBe(0);
  });

  it('7. Lake near steep mountain slope and narrow cove crossing tile boundary stay seamless (768 m)', () => {
    const g = makeGrid(768, 4, (x, z) => {
      const mtn = x > 0 ? Math.pow(x / 180, 1.5) * 45 : 0;
      const cove = Math.abs(x + 128) < 12 && Math.abs(z) < 60 ? -6 : 10;
      return 10 + mtn + cove;
    });
    const res = buildRiversAndCarve(
      null,
      g.heights,
      new Uint8Array(g.gridSize * g.gridSize),
      g.gridSize,
      g.sizeM,
      g.spacingM,
      g.minElev,
      g.maxElev,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: true, seaLevelOffsetM: 12 - g.minElev },
      [],
      undefined,
      [],
      [],
    );
    const val = validateWater(res.rivers, (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz), res.waterTiles);
    expect(val.counts.seamMismatch).toBe(0);
    expect(val.counts.invalidValue).toBe(0);
    expect(val.counts.floatingEdge).toBe(0);
    expect(val.counts.shallowBed).toBe(0);
    expect(val.counts.levelDiscontinuity).toBe(0);
  });

  it('8. Shallow wetland pool crossing a tile seam agrees between carving and SDF with zero seam diff', () => {
    const g = makeGrid(768, 4, (x, z) => 10 + Math.hypot(x + 128, z) * 0.015);
    const wet = makeCircleFillLake('wetland-seam', -128, 0, 52, 11.2, 'wetlandPool');
    const res = buildRiversAndCarve(
      null,
      g.heights,
      new Uint8Array(g.gridSize * g.gridSize),
      g.gridSize,
      g.sizeM,
      g.spacingM,
      g.minElev,
      g.maxElev,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: false },
      [],
      undefined,
      [],
      [wet],
    );
    const val = validateWater(res.rivers, (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz), res.waterTiles);
    expect(val.counts.total).toBe(0);

    // Every lake mask cell must also be wet (sdf <= 0) in the sparse water tiles
    const tileMap = indexWaterTiles(res.waterTileMeta!, res.waterTiles!);
    const mb = wet.maskBounds!;
    for (let z = -60; z <= 60; z += 4) {
      for (let x = -188; x <= -68; x += 4) {
        const inside = isPointInLakeMask(wet.mask!, mb, x, z);
        const tx = Math.floor((x + g.sizeM * 0.5) / 256);
        const tz = Math.floor((z + g.sizeM * 0.5) / 256);
        const tile = tileMap.get(tz * res.waterTileMeta!.tilesPerSide + tx);
        if (inside) {
          expect(tile).toBeDefined();
          const ix = Math.round((x - tile!.minX) / 4);
          const iz = Math.round((z - tile!.minZ) / 4);
          expect(tile!.sdf[iz * tile!.gridSize + ix]).toBeLessThanOrEqual(0);
        }
      }
    }
  });

  it('9. Multi-chunk river + lake crossing satisfies validator invariants across LOD 0, 1, and 2', () => {
    const g = makeGrid(512, 4, (x, z) => {
      const r = Math.hypot(x - 80, z - 10);
      return r < 95 ? 8 - (1 - r / 95) * 4 : 16 - (x + 256) * 0.018 + Math.abs(z) * 0.05;
    });
    const lake = makeCircleFillLake('lod-lake', 80, 10, 72, 10.2, 'lake');
    const river: MapRiverPath = {
      id: 42,
      points: Array.from({ length: 28 }, (_, i) => ({
        x: -240 + i * 11,
        y: 16 - i * 0.21,
        z: Math.sin(i * 0.3) * 16,
        widthM: 14,
        depthM: 2,
        speed: 1,
        slope: 0.02,
      })),
    };
    const res = buildRiversAndCarve(
      null,
      g.heights,
      new Uint8Array(g.gridSize * g.gridSize),
      g.gridSize,
      g.sizeM,
      g.spacingM,
      g.minElev,
      g.maxElev,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: false },
      [river],
      undefined,
      [],
      [lake],
    );
    const tileMap = indexWaterTiles(res.waterTileMeta!, res.waterTiles!);
    for (const coarseSeg of [64, 32, 16]) {
      const chunks = [
        { minX: -256, minZ: -256 },
        { minX: 0, minZ: -256 },
        { minX: -256, minZ: 0 },
        { minX: 0, minZ: 0 },
      ].map((c) => ({
        ...c,
        geo: buildAdaptiveChunkGeometry({
          heights: res.heights,
          gridSize: g.gridSize,
          worldSizeM: g.sizeM,
          minX: c.minX,
          minZ: c.minZ,
          chunkSizeM: 256,
          coarseSeg,
          waterTileMeta: res.waterTileMeta,
          waterTileMap: tileMap,
          fineStepM: g.spacingM,
          skirtDepthM: 12,
        }),
      }));

      const sampleLodHeight = (wx: number, wz: number) => {
        for (const c of chunks) {
          if (wx >= c.minX && wx <= c.minX + 256 && wz >= c.minZ && wz <= c.minZ + 256) {
            const h = sampleAdaptiveChunkSurfaceHeight(c.geo, wx, wz);
            if (h !== null) return h;
          }
        }
        return sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz);
      };

      const val = validateWater(res.rivers, sampleLodHeight, res.waterTiles);
      expect(val.counts.total).toBe(0);
    }
  });

  it('10. Overlapping fillLakes blend consistently between carving and tiles with zero NaN', () => {
    const g = makeGrid(512, 4, () => 10);
    const la = makeCircleFillLake('ov-a', -35, 0, 72, 12, 'lake');
    const lb = makeCircleFillLake('ov-b', 35, 0, 72, 15, 'lake');
    const res = buildRiversAndCarve(
      null,
      g.heights,
      new Uint8Array(g.gridSize * g.gridSize),
      g.gridSize,
      g.sizeM,
      g.spacingM,
      g.minElev,
      g.maxElev,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: false },
      [],
      undefined,
      [],
      [la, lb],
    );
    const val = validateWater(res.rivers, (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz), res.waterTiles);
    expect(val.counts.total).toBe(0);

    // Direct buildSparseWaterTiles call must also preserve zero seam mismatch
    const rebuilt = buildSparseWaterTiles([], [la, lb], res.heights, g.gridSize, g.sizeM, null, 8, 4, 64);
    const rVal = validateWater([], (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz), rebuilt.tiles);
    expect(rVal.counts.seamMismatch).toBe(0);
    expect(rVal.counts.invalidValue).toBe(0);
  });
});
