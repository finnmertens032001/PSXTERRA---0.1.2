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
import { buildRiversAndCarve, reprofileRiversToGrid } from '../terrain/flowHydrology';
import { sampleHeightfieldWorld } from '../terrain/heightfield';
import {
  DEFAULT_MAP_SLIDERS,
  type ComputedLakeMesh,
  type MapRiverPath,
} from '../terrain/mapTypes';
import { extractNaturalLakes, refineAutoLakesToGrid } from '../terrain/naturalLakes';
import { buildOuterWaterGeometry } from '../terrain/outerLandscapeRenderer';
import { sampleRiverProfile } from '../terrain/riverGeometry';
import { computePondLake } from '../terrain/waterEdits';
import { buildWaterMeshFromSdf } from '../terrain/waterMeshBuilder';
import { isPointInLakeMask, sampleMaskSmooth } from '../terrain/waterSdf';
import {
  buildSparseWaterTiles,
  indexWaterTiles,
  WATER_EDGE_TUCK_M,
} from '../terrain/waterTiles';
import { validateWater, validateWaterMeshTriangles } from '../terrain/waterValidator';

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

  it('11. Elongated fillLake in a square maskBounds does NOT stamp square beach/clearing pads', () => {
    // Flat terrain right at lake level — the old bug stamped bankWeight across the ENTIRE square maskBounds!
    const g = makeGrid(512, 4, () => 12.2);
    const mg = 65;
    const span = 260;
    const mb = { minX: -130, minZ: -130, sizeM: span, gridSize: mg };
    const mask = new Uint8Array(mg * mg);
    // Narrow horizontal pond strip only (z within +-16 m, x within +-90 m) inside a 260x260 m square
    for (let iz = 0; iz < mg; iz++) {
      const wz = mb.minZ + (iz / (mg - 1)) * mb.sizeM;
      for (let ix = 0; ix < mg; ix++) {
        const wx = mb.minX + (ix / (mg - 1)) * mb.sizeM;
        if (Math.abs(wx) <= 90 && Math.abs(wz) <= 16) mask[iz * mg + ix] = 1;
      }
    }
    const lake: ComputedLakeMesh = {
      editId: 'thin-lake',
      type: 'fillLake',
      waterKind: 'lake',
      levelM: 12,
      outline: [],
      maskBounds: mb,
      mask,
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
      [],
      undefined,
      [],
      [lake],
    );
    // Far inside the square maskBounds corners (90+ m from the actual shoreline!) must have zero bankWeight
    const checkZero = (wx: number, wz: number) => {
      const ix = Math.round(((wx + g.sizeM * 0.5) / g.sizeM) * (g.gridSize - 1));
      const iz = Math.round(((wz + g.sizeM * 0.5) / g.sizeM) * (g.gridSize - 1));
      expect(res.bankWeight[iz * g.gridSize + ix]).toBe(0);
    };
    checkZero(-100, -100);
    checkZero(100, -100);
    checkZero(-100, 100);
    checkZero(100, 100);
    checkZero(0, 95);
    checkZero(0, -95);
    // While cells right next to the actual shoreline (z = 16 m, 4 m outside the wet strip edge) DO get shoreline blending
    const nearIx = Math.round(((0 + g.sizeM * 0.5) / g.sizeM) * (g.gridSize - 1));
    const nearIz = Math.round(((16 + g.sizeM * 0.5) / g.sizeM) * (g.gridSize - 1));
    expect(res.bankWeight[nearIz * g.gridSize + nearIx]).toBeGreaterThan(0.2);
  });

  it('12. Elevated auto lake crossed by a lower river produces zero vertical curtain wall', () => {
    const g = makeGrid(512, 4, () => 18);
    const lake = { ...makeCircleFillLake('elev-auto-lake', 0, 0, 80, 22, 'lake'), isAuto: true };
    const river: MapRiverPath = {
      id: 77,
      points: Array.from({ length: 25 }, (_, i) => ({
        x: -240 + i * 20,
        y: 14.5 - i * 0.08,
        z: 0,
        widthM: 28,
        depthM: 2.2,
        speed: 0.9,
        slope: 0.005,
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
    const val = validateWater(
      res.rivers,
      (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz),
      res.waterTiles,
      undefined,
      { maxAdjacentJumpM: 0.45 },
    );
    expect(val.counts.levelDiscontinuity).toBe(0);
    expect(val.counts.seamMismatch).toBe(0);
    expect(val.counts.invalidValue).toBe(0);
    expect(val.counts.floatingEdge).toBe(0);
    expect(val.counts.shallowBed).toBe(0);
    // Auto lake must have been lowered to match the lower river cutting through it
    expect(res.lakes[0].levelM).toBeLessThanOrEqual(14.5);
  });

  it('13. Higher river crossing a lower lake creates zero sunken rectangular pit wall', () => {
    const g = makeGrid(512, 4, () => 18);
    const lake = { ...makeCircleFillLake('low-pit-lake', 0, 0, 68, 12, 'lake'), isAuto: true };
    const river: MapRiverPath = {
      id: 78,
      points: Array.from({ length: 25 }, (_, i) => ({
        x: -240 + i * 20,
        y: 20 - i * 0.08,
        z: 0,
        widthM: 32,
        depthM: 2.0,
        speed: 1.0,
        slope: 0.005,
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
    const val = validateWater(
      res.rivers,
      (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz),
      res.waterTiles,
      undefined,
      { maxAdjacentJumpM: 0.4 },
    );
    expect(val.counts.levelDiscontinuity).toBe(0);
    expect(val.counts.seamMismatch).toBe(0);
    expect(val.counts.invalidValue).toBe(0);
  });

  it('14. Overlapping lakes with 8 m initial difference unify cleanly with zero vertical wall', () => {
    const g = makeGrid(512, 4, () => 8);
    const la = makeCircleFillLake('ov-low', -30, 0, 72, 10, 'lake');
    const lb = makeCircleFillLake('ov-high', 30, 0, 72, 18, 'lake');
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
    const val = validateWater(
      res.rivers,
      (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz),
      res.waterTiles,
      undefined,
      { maxAdjacentJumpM: 0.15 },
    );
    expect(val.counts.total).toBe(0);
    expect(res.lakes[0].levelM).toBeCloseTo(10, 4);
    expect(res.lakes[1].levelM).toBeCloseTo(10, 4);
  });

  it('15. Coarse FlowAnalysis lake whose spill exceeds the fine-grid rim cannot perch above fine terrain', () => {
    const sizeM = 512;
    const spacingM = 8;
    const gridSize = 65;
    // Fine terrain: shallow bowl (center=8 m, rim on south=10.5 m, surrounding slopes up to 14 m)
    const g = makeGrid(sizeM, spacingM, (x, z) => {
      const r = Math.hypot(x, z);
      if (z > 80 && Math.abs(x) < 40) return 10.2; // low narrow breach missed by coarse DEM
      return r < 100 ? 8 + (r / 100) * 3.5 : 11.5 + (r - 100) * 0.04;
    });
    // Coarse FlowAnalysis claims spill elevation is 24 m (13.8 m ABOVE fine breach!)
    const an = 9;
    const aTotal = an * an;
    const rawDem = new Float32Array(aTotal).fill(8);
    const filledDem = new Float32Array(aTotal).fill(24);
    const accumCells = new Float32Array(aTotal).fill(10);
    const slope = new Float32Array(aTotal).fill(0.02);
    const fakeAnalysis = {
      size: an,
      spanM: 800,
      cellSizeM: 100,
      cellAreaKm2: 0.01,
      rawDem,
      filledDem,
      flowDir: new Int8Array(aTotal),
      accumCells,
      slope,
      reliefMin: 0,
      reliefMax: 30,
    };
    const lakes = extractNaturalLakes({
      baseHeights: g.heights,
      gridSize,
      sizeM,
      spacingM,
      minElev: g.minElev,
      maxElev: g.maxElev,
      sliders: { ...DEFAULT_MAP_SLIDERS, autoRivers: true, seaLevelEnabled: false },
      rivers: [],
      existingLakes: [],
      analysis: fakeAnalysis,
    });
    for (const lk of lakes) {
      // No extracted lake may perch anywhere near the coarse 24 m fake spill elevation
      expect(lk.levelM).toBeLessThan(12.5);
    }
  });

  it('16. Wide 400 m river across varying terrain produces smooth normals and catches narrow channel dips', () => {
    const sizeM = 768;
    const spacingM = 4;
    // Flat valley with a narrow 30 m gully at z = +65 (between coarse old probes!)
    const g = makeGrid(sizeM, spacingM, (x, z) => {
      const gully = Math.abs(z - 65) < 18 ? -4.5 : 0;
      return 20 - (x + 384) * 0.01 + gully;
    });
    const rawRiver: MapRiverPath = {
      id: 99,
      points: [
        { x: -300, z: 0, y: 20, widthM: 400, depthM: 3, speed: 0.7, slope: 0.01 },
        { x: 300, z: 0, y: 14, widthM: 400, depthM: 3, speed: 0.7, slope: 0.01 },
      ],
    };
    const prof = sampleRiverProfile(
      rawRiver.points,
      (wx, wz) => sampleHeightfieldWorld(g.heights, g.gridSize, g.sizeM, wx, wz),
      8,
      sizeM * 0.5,
      8,
    );
    // Profile MUST detect the -4.5 m dip at z=+65 inside the 400 m wide channel
    expect(prof.points[0].y).toBeLessThan(16.0);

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
      [{ ...rawRiver, points: prof.points }],
      undefined,
      [],
      [],
    );
    const val = validateWater(
      res.rivers,
      (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz),
      res.waterTiles,
    );
    expect(val.counts.total).toBe(0);

    const halfM = sizeM * 0.5;
    const clipBounds = { minX: -halfM, maxX: halfM, minZ: -halfM, maxZ: halfM };
    let checkedAny = false;
    for (const t of res.waterTiles ?? []) {
      const built = buildWaterMeshFromSdf(
        t.sdf, t.level, t.gridSize, t.sizeM, 0, 0.065, WATER_EDGE_TUCK_M, t.minX, t.minZ, clipBounds,
      );
      if (!built) continue;
      checkedAny = true;
      const pos = built.geometry.getAttribute('position').array as Float32Array;
      const nrm = built.geometry.getAttribute('normal').array as Float32Array;
      const mv = validateWaterMeshTriangles(pos, nrm, 6.5, clipBounds);
      expect(mv.invalidVerts).toBe(0);
      expect(mv.degenerateTris).toBe(0);
      expect(mv.invertedTris).toBe(0);
      expect(mv.oversizedTris).toBe(0);
      expect(mv.overhangVerts).toBe(0);
      expect(mv.invalidNormals).toBe(0);
      expect(mv.minNormalY).toBeGreaterThan(0.95);
      built.geometry.dispose();
    }
    expect(checkedAny).toBe(true);
  });

  it('17. Coarse 28 m wetlandPool mask with 1-cell hole smooths organically onto 4 m tiles with zero blocky speckles', () => {
    const g = makeGrid(512, 4, () => 12);
    // Deliberately coarse 28 m binary mask (like a 256x256 preview mask on a 7x7 km map!)
    const mg = 11;
    const cellM = 28;
    const span = (mg - 1) * cellM; // 280 m
    const mb = { minX: -span * 0.5, minZ: -span * 0.5, sizeM: span, gridSize: mg };
    const mask = new Uint8Array(mg * mg);
    // Jagged rectangular/stair-stepped wetland pool with an isolated 1-cell dry hole in the middle
    for (let z = 2; z <= 8; z++) {
      const xStart = z <= 3 ? 3 : z >= 7 ? 4 : 2;
      const xEnd = z <= 4 ? 7 : 8;
      for (let x = xStart; x <= xEnd; x++) mask[z * mg + x] = 1;
    }
    mask[5 * mg + 5] = 0; // isolated 1-cell dry hole that used to become a square green island

    const wet: ComputedLakeMesh = {
      editId: 'coarse-wetland',
      type: 'fillLake',
      isAuto: true,
      waterKind: 'wetlandPool',
      levelM: 12.6,
      outline: [],
      maskBounds: mb,
      mask,
    };

    // Center of isolated 1-cell dry hole must smoothly flood (no square island)
    expect(sampleMaskSmooth(mask, mb, 0, 0)).toBeGreaterThanOrEqual(0.5);
    expect(isPointInLakeMask(mask, mb, 0, 0)).toBe(true);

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
    const val = validateWater(
      res.rivers,
      (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz),
      res.waterTiles,
    );
    expect(val.counts.total).toBe(0);

    // Measure shoreline edge normal angles on the built mesh: smooth curves have many distinct diagonal normals,
    // NOT just 0/90-degree axis-aligned Minecraft staircase edges!
    const halfM = g.sizeM * 0.5;
    const clipBounds = { minX: -halfM, maxX: halfM, minZ: -halfM, maxZ: halfM };
    const edgeAngles = new Set<number>();
    const edgeKeyCount = new Map<string, number>();
    const qKey = (x: number, z: number) => `${Math.round(x * 10)},${Math.round(z * 10)}`;
    const eKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    const edgeCoords = new Map<string, [number, number, number, number]>();

    for (const t of res.waterTiles ?? []) {
      const built = buildWaterMeshFromSdf(
        t.sdf, t.level, t.gridSize, t.sizeM, 0, 0.065, WATER_EDGE_TUCK_M, t.minX, t.minZ, clipBounds,
      );
      if (!built) continue;
      const pos = built.geometry.getAttribute('position').array as Float32Array;
      const nrm = built.geometry.getAttribute('normal').array as Float32Array;
      const mv = validateWaterMeshTriangles(pos, nrm, 6.5, clipBounds);
      expect(mv.invalidVerts).toBe(0);
      expect(mv.degenerateTris).toBe(0);
      expect(mv.invertedTris).toBe(0);
      for (let i = 0; i < pos.length; i += 9) {
        const verts: Array<[number, number]> = [
          [pos[i], pos[i + 2]],
          [pos[i + 3], pos[i + 5]],
          [pos[i + 6], pos[i + 8]],
        ];
        for (let e = 0; e < 3; e++) {
          const [ax, az] = verts[e];
          const [bx, bz] = verts[(e + 1) % 3];
          const ka = qKey(ax, az);
          const kb = qKey(bx, bz);
          const ek = eKey(ka, kb);
          edgeKeyCount.set(ek, (edgeKeyCount.get(ek) ?? 0) + 1);
          edgeCoords.set(ek, [ax, az, bx, bz]);
        }
      }
      built.geometry.dispose();
    }

    let diagonalBoundaryEdges = 0;
    for (const [ek, count] of edgeKeyCount) {
      if (count !== 1) continue;
      const [ax, az, bx, bz] = edgeCoords.get(ek)!;
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.25) continue;
      const ang = Math.atan2(bz - az, bx - ax);
      const deg = ((ang * 180) / Math.PI + 180) % 180;
      edgeAngles.add(Math.round(deg / 5) * 5);
      // Not purely horizontal (0/180) or vertical (90)
      if (deg > 6 && deg < 174 && Math.abs(deg - 90) > 6) diagonalBoundaryEdges++;
    }
    expect(diagonalBoundaryEdges).toBeGreaterThan(20);
    expect(edgeAngles.size).toBeGreaterThanOrEqual(8);

    // Every point inside the smooth mask must be carved & wet (sdf <= 0)
    const tileMap = indexWaterTiles(res.waterTileMeta!, res.waterTiles!);
    for (let z = -120; z <= 120; z += 4) {
      for (let x = -120; x <= 120; x += 4) {
        if (!isPointInLakeMask(mask, mb, x, z)) continue;
        const tx = Math.floor((x + halfM) / 256);
        const tz = Math.floor((z + halfM) / 256);
        const tile = tileMap.get(tz * res.waterTileMeta!.tilesPerSide + tx);
        expect(tile).toBeDefined();
        const ix = Math.round((x - tile!.minX) / 4);
        const iz = Math.round((z - tile!.minZ) / 4);
        expect(tile!.sdf[iz * tile!.gridSize + ix]).toBeLessThanOrEqual(0);
      }
    }
  });

  it('18. refineAutoLakesToGrid refines coarse 28 m wetlandPools to 4 m and removes tiny L-shaped bumps while keeping tall rocks', () => {
    const sizeM = 512;
    const spacingM = 4;
    const g = makeGrid(sizeM, spacingM, (x, z) => {
      const r = Math.hypot(x, z);
      // Shallow flat wetland bowl with:
      // 1) tiny low 12x12 m L-shaped bump (+0.35 m above water -> should be removed)
      const inTinyL =
        (x >= -24 && x <= -12 && z >= -16 && z <= -10) ||
        (x >= -24 && x <= -18 && z >= -16 && z <= -4);
      // 2) tall rocky outcrop (+4.0 m above water -> should be preserved)
      const inTallRock = Math.hypot(x - 36, z - 24) <= 10;
      const bowl = r < 110 ? 9.5 + (r / 110) * 1.4 : 11.2 + (r - 110) * 0.04;
      if (inTinyL) return 11.25;
      if (inTallRock) return 15.0;
      return bowl;
    });

    // Coarse 28 m preview lake mask
    const mg = 11;
    const mb = { minX: -140, minZ: -140, sizeM: 280, gridSize: mg };
    const mask = new Uint8Array(mg * mg);
    for (let z = 1; z < mg - 1; z++) {
      for (let x = 1; x < mg - 1; x++) {
        if (Math.hypot(x - 5, z - 5) <= 4.1) mask[z * mg + x] = 1;
      }
    }
    const coarseLake: ComputedLakeMesh = {
      editId: 'auto-wetland-refine',
      type: 'fillLake',
      isAuto: true,
      waterKind: 'wetlandPool',
      levelM: 10.9,
      outline: [],
      maskBounds: mb,
      mask,
    };

    const refined = refineAutoLakesToGrid(
      [coarseLake],
      g.heights,
      g.gridSize,
      g.sizeM,
      g.spacingM,
      g.minElev,
      g.maxElev,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: true, seaLevelEnabled: false },
    );
    expect(refined.length).toBe(1);
    const rl = refined[0];
    const rmb = rl.maskBounds!;
    const refinedCellM = rmb.sizeM / (rmb.gridSize - 1);
    expect(refinedCellM).toBeCloseTo(4, 3);
    // Tiny shallow L-bump must be filled (wet)
    expect(isPointInLakeMask(rl.mask!, rmb, -20, -12)).toBe(true);
    // Tall rocky outcrop must remain dry
    expect(isPointInLakeMask(rl.mask!, rmb, 36, 24)).toBe(false);
  });

  it('19. All pond and lake types (circle pond, poly pond, coarse fillLake, wetlandPool, seaLevelY) produce smooth valid meshes', () => {
    const g = makeGrid(768, 4, (x, z) => {
      // Gently sloping shoreline on west side (sea), flat plateau elsewhere
      const seaSlope = x < -210 ? 7.5 + (x + 210) * 0.04 : 11.5;
      return seaSlope + Math.sin(z * 0.03) * 0.6;
    });

    const largeCircle = computePondLake(
      { id: 'big-circle', type: 'pond', mode: 'circle', center: { x: 140, z: -120 }, radiusM: 95, outline: [], depthM: 4 },
      g.heights, g.gridSize, g.sizeM, g.minElev, g.maxElev, DEFAULT_MAP_SLIDERS,
    ).lake!;
    expect(largeCircle.outline.length).toBeGreaterThanOrEqual(48);

    const polyPond = computePondLake(
      {
        id: 'poly-pond',
        type: 'pond',
        mode: 'polygon',
        center: { x: 150, z: 120 },
        radiusM: 40,
        outline: [
          { x: 95, z: 80 },
          { x: 205, z: 75 },
          { x: 225, z: 145 },
          { x: 145, z: 175 },
          { x: 85, z: 135 },
        ],
        depthM: 3.5,
      },
      g.heights, g.gridSize, g.sizeM, g.minElev, g.maxElev, DEFAULT_MAP_SLIDERS,
    ).lake!;

    // Coarse manual fillLake (e.g. 40 m cells)
    const mg = 9;
    const mb = { minX: -120, minZ: -120, sizeM: 240, gridSize: mg };
    const mask = new Uint8Array(mg * mg);
    for (let z = 2; z <= 6; z++) for (let x = 2; x <= 6; x++) mask[z * mg + x] = 1;
    const manualFill: ComputedLakeMesh = {
      editId: 'manual-fill',
      type: 'fillLake',
      levelM: 12.2,
      outline: [],
      maskBounds: mb,
      mask,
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
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: true, seaLevelOffsetM: 9.2 - g.minElev },
      [],
      undefined,
      [
        { id: 'big-circle', type: 'pond', mode: 'circle', center: { x: 140, z: -120 }, radiusM: 95, outline: [], depthM: 4 },
        {
          id: 'poly-pond',
          type: 'pond',
          mode: 'polygon',
          center: { x: 150, z: 120 },
          radiusM: 40,
          outline: polyPond.outline,
          depthM: 3.5,
        },
      ],
      [largeCircle, polyPond, manualFill],
    );

    const val = validateWater(
      res.rivers,
      (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz),
      res.waterTiles,
    );
    expect(val.counts.seamMismatch).toBe(0);
    expect(val.counts.invalidValue).toBe(0);
    expect(val.counts.floatingEdge).toBe(0);
    expect(val.counts.shallowBed).toBe(0);
    expect(val.counts.levelDiscontinuity).toBe(0);

    const geo = inspectMeshGeometry(res, g.sizeM);
    expect(geo.totalTris).toBeGreaterThan(2000);
    expect(geo.invalidVerts).toBe(0);
    expect(geo.degenTris).toBe(0);
    expect(geo.invertedTris).toBe(0);
    expect(geo.overhangVerts).toBe(0);
  });

  it('20. Outer landscape water cells straddling the map border never intrude into playable terrain', () => {
    const gridSize = 11;
    const halfM = 200;
    const extentM = 300; // outerHalf = 500, cellM = 100 (cells clearly straddle +-200!)
    const waterSurface = new Float32Array(gridSize * gridSize).fill(NaN);
    // Stamp water along the east/north border band (both sides of +-200)
    for (let gz = 0; gz < gridSize; gz++) {
      for (let gx = 0; gx < gridSize; gx++) {
        const wx = -500 + gx * 100;
        const wz = -500 + gz * 100;
        if (Math.abs(wx) >= 100 || Math.abs(wz) >= 100) {
          waterSurface[gz * gridSize + gx] = 15 + gz * 0.5;
        }
      }
    }
    const built = buildOuterWaterGeometry({
      extentM,
      halfM,
      gridSize,
      heights: new Float32Array(gridSize * gridSize).fill(10),
      biomeRgba: new Uint8Array(gridSize * gridSize * 4),
      waterSurface,
      borderSamples: 2,
      borderHeightsNorth: new Float32Array(2),
      borderHeightsSouth: new Float32Array(2),
      borderHeightsWest: new Float32Array(2),
      borderHeightsEast: new Float32Array(2),
      impostorSites: new Float32Array(0),
      minElev: 10,
      maxElev: 20,
    });

    expect(built).not.toBeNull();
    const pos = built!.geo.getAttribute('position').array as Float32Array;
    const idx = built!.geo.getIndex()!.array;
    let intrudingTris = 0;
    for (let i = 0; i < idx.length; i += 3) {
      const i0 = idx[i] * 3;
      const i1 = idx[i + 1] * 3;
      const i2 = idx[i + 2] * 3;
      const cx = (pos[i0] + pos[i1] + pos[i2]) / 3;
      const cz = (pos[i0 + 2] + pos[i1 + 2] + pos[i2 + 2]) / 3;
      if (Math.abs(cx) < halfM - 1e-2 && Math.abs(cz) < halfM - 1e-2) intrudingTris++;
    }
    expect(intrudingTris).toBe(0);
    // Verify zero vertices sit strictly inside the open playable square
    for (let v = 0; v < pos.length; v += 3) {
      const insideOpen = Math.abs(pos[v]) < halfM - 1e-2 && Math.abs(pos[v + 2]) < halfM - 1e-2;
      expect(insideOpen).toBe(false);
    }
    built!.geo.dispose();
  });

  it('21. Coarse preview creek perched above a fine gully re-profiles down with zero aqueduct ridge', () => {
    const g = makeGrid(512, 4, (x, z) => {
      // Gentle slope downhill toward +z with a sharp narrow gully across z in [-40, +80]
      const slope = 20 - z * 0.02;
      const gullyDip = Math.exp(-Math.pow((z - 20) / 38, 2)) * 6.5;
      return slope - gullyDip + Math.abs(x) * 0.015;
    });
    // Coarse preview river missed the gully completely (stays ~6 m in the air across z = 20)
    const coarseRiver: MapRiverPath = {
      id: 21,
      riverClass: 'stream',
      points: [
        { x: 0, z: -180, y: 20 - -180 * 0.02 - 0.4, widthM: 10, depthM: 1.4, speed: 1.0, slope: 0.02 },
        { x: 0, z: 180, y: 20 - 180 * 0.02 - 0.4, widthM: 10, depthM: 1.4, speed: 1.0, slope: 0.02 },
      ],
    };

    const refined = reprofileRiversToGrid(
      [coarseRiver],
      (wx, wz) => sampleHeightfieldWorld(g.heights, g.gridSize, g.sizeM, wx, wz),
      g.sizeM,
    );
    expect(refined[0].points.length).toBeGreaterThan(6);

    // Water elevation across the gully must sit strictly below the pre-carve fine ground
    for (const p of refined[0].points) {
      const groundH = sampleHeightfieldWorld(g.heights, g.gridSize, g.sizeM, p.x, p.z);
      expect(p.y).toBeLessThanOrEqual(groundH - 0.39);
    }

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
      refined,
      undefined,
      [],
      [],
    );

    let maxArtificialRaise = -Infinity;
    for (let i = 0; i < g.heights.length; i++) {
      const diff = res.heights[i] - g.heights[i];
      if (diff > maxArtificialRaise) maxArtificialRaise = diff;
    }
    expect(maxArtificialRaise).toBeLessThan(0.8);

    const val = validateWater(
      res.rivers,
      (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz),
      res.waterTiles,
    );
    expect(val.counts.invalidValue).toBe(0);
    expect(val.counts.seamMismatch).toBe(0);
    expect(val.counts.floatingEdge).toBe(0);
    expect(val.counts.levelDiscontinuity).toBe(0);
  });

  it('22. Deep narrow creek on a gentle slope never spikes dry banks into cliff-walled embankments', () => {
    const g = makeGrid(512, 4, (_x, z) => 15 - z * 0.02);
    const pts = Array.from({ length: 25 }, (_, i) => {
      const wz = -200 + i * 16;
      const h = 15 - wz * 0.02;
      return { x: Math.sin(i * 0.35) * 18, z: wz, y: h - 0.4, widthM: 10, depthM: 6.0, speed: 1.0, slope: 0.02 };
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
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: false },
      [{ id: 22, points: pts, riverClass: 'stream' }],
      undefined,
      [],
      [],
    );
    let maxRaise = -Infinity;
    for (let i = 0; i < g.heights.length; i++) {
      const diff = res.heights[i] - g.heights[i];
      if (diff > maxRaise) maxRaise = diff;
    }
    expect(maxRaise).toBeLessThan(1.5);
    const val = validateWater(
      res.rivers,
      (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz),
      res.waterTiles,
    );
    expect(val.counts.invalidValue).toBe(0);
    expect(val.counts.seamMismatch).toBe(0);
    expect(val.counts.floatingEdge).toBe(0);
  });

  it('23. Tributary creek entering a wide main river on a hillside leaves zero Voronoi cliffs or vertical drops', () => {
    // Recreates the 42.5300, -72.1800 failure mode: a wide 280 m main river along x = -180
    // next to a rising hillside (x > -40) with a narrow 18 m creek entering perpendicularly.
    const g = makeGrid(768, 4, (x) => {
      if (x <= -40) return 12.6;
      return 12.6 + (x + 40) * 0.08;
    });
    const mainPts = Array.from({ length: 21 }, (_, i) => {
      const wz = -320 + i * 32;
      return { x: -180, z: wz, y: 12.0, widthM: 280, depthM: 3.0, speed: 0.6, slope: 0.002 };
    });
    // Tributary runs straight downhill from x = 260 to the main river centerline x = -180
    const tribPts = Array.from({ length: 23 }, (_, i) => {
      const wx = 260 - i * 20;
      const baseH = wx <= -40 ? 12.6 : 12.6 + (wx + 40) * 0.08;
      return { x: wx, z: 0, y: Math.max(12.0, baseH - 0.5), widthM: 18, depthM: 1.4, speed: 1.1, slope: 0.06 };
    });

    const refined = reprofileRiversToGrid(
      [
        { id: 101, points: mainPts, riverClass: 'main' },
        { id: 102, points: tribPts, riverClass: 'river' },
      ],
      (wx, wz) => sampleHeightfieldWorld(g.heights, g.gridSize, g.sizeM, wx, wz),
      g.sizeM,
    );

    // Verify tributary smoothly grades down into the wide receiving river (no vertical plunge)
    const refTrib = refined.find((r) => r.id === 102)!;
    for (let i = 1; i < refTrib.points.length; i++) {
      const a = refTrib.points[i - 1];
      const b = refTrib.points[i];
      const segLen = Math.hypot(b.x - a.x, b.z - a.z);
      const drop = a.y - b.y;
      expect(drop).toBeLessThanOrEqual(segLen * 0.09 + 0.5);
    }

    const res = buildRiversAndCarve(
      null,
      g.heights,
      new Uint8Array(g.gridSize * g.gridSize),
      g.gridSize,
      g.sizeM,
      g.spacingM,
      g.minElev,
      g.maxElev,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: false, erosionStrength: 1.0 },
      refined,
      undefined,
      [],
      [],
    );

    // No artificial dry-to-dry Voronoi cliff walls along either side of the creek
    let maxDryCliff = 0;
    for (let iz = 0; iz < g.gridSize - 1; iz++) {
      const row = iz * g.gridSize;
      for (let ix = 0; ix < g.gridSize - 1; ix++) {
        const i = row + ix;
        if (Number.isFinite(res.waterSurface[i])) continue;
        const dA = res.heights[i] - g.heights[i];
        for (const ni of [i + 1, i + g.gridSize]) {
          if (Number.isFinite(res.waterSurface[ni])) continue;
          const jump = Math.abs(dA - (res.heights[ni] - g.heights[ni]));
          if (jump > maxDryCliff) maxDryCliff = jump;
        }
      }
    }
    expect(maxDryCliff).toBeLessThan(3.0);

    const val = validateWater(
      res.rivers,
      (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz),
      res.waterTiles,
    );
    expect(val.counts.invalidValue).toBe(0);
    expect(val.counts.seamMismatch).toBe(0);
    expect(val.counts.levelDiscontinuity).toBe(0);
    expect(val.counts.floatingEdge).toBe(0);
  });

  it('24. Confluence of rivers at different elevations never spikes dry shoreline banks', () => {
    const g = makeGrid(512, 4, (x, z) => 20 - x * 0.015 - z * 0.01);
    const highPts = Array.from({ length: 17 }, (_, i) => {
      const wx = -200 + i * 16;
      const wz = -120 + i * 8;
      return { x: wx, z: wz, y: 19.0 - i * 0.12, widthM: 120, depthM: 2.2, speed: 0.9, slope: 0.01 };
    });
    const lowPts = Array.from({ length: 17 }, (_, i) => {
      const wz = -160 + i * 20;
      return { x: 80, z: wz, y: 13.5 - i * 0.05, widthM: 160, depthM: 2.8, speed: 0.7, slope: 0.004 };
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
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: false },
      [
        { id: 201, points: highPts, riverClass: 'main' },
        { id: 202, points: lowPts, riverClass: 'main' },
      ],
      undefined,
      [],
      [],
    );
    let maxRaise = -Infinity;
    for (let i = 0; i < g.heights.length; i++) {
      const diff = res.heights[i] - g.heights[i];
      if (diff > maxRaise) maxRaise = diff;
    }
    expect(maxRaise).toBeLessThan(2.0);
    const val = validateWater(
      res.rivers,
      (wx, wz) => sampleHeightfieldWorld(res.heights, g.gridSize, g.sizeM, wx, wz),
      res.waterTiles,
    );
    expect(val.counts.invalidValue).toBe(0);
    expect(val.counts.seamMismatch).toBe(0);
  });
});

