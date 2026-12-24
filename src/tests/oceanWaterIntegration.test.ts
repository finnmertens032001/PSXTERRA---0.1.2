import { describe, expect, it } from 'vitest';
import { createWorldOrigin, latLonToTileFloat, tileKey } from '../core/geo';
import type { RgbaImage } from '../data/types';
import { buildBiomeAndColorTemplate } from '../terrain/biomeMask';
import { buildRiversAndCarve, type FlowAnalysis } from '../terrain/flowHydrology';
import {
  BANK_GRAVEL,
  BANK_MUD,
  BANK_ROCK,
  BANK_SAND,
  BIOME_FOREST,
  BIOME_GRASS,
  BIOME_WATER,
  COLOR_TEMPLATE_SIZE,
  DEFAULT_MAP_SLIDERS,
  type UserOceanEdit,
} from '../terrain/mapTypes';
import { buildOuterLandscape } from '../terrain/outerLandscapeBuilder';

function makeCoastalFlowAnalysis(size = 48, spanM = 20000): FlowAnalysis {
  const total = size * size;
  const rawDem = new Float32Array(total);
  const filledDem = new Float32Array(total);
  const flowDir = new Int8Array(total).fill(-1);
  const slope = new Float32Array(total);
  const accumCells = new Float32Array(total).fill(1);
  const half = spanM * 0.5;
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const wx = -half + (x / (size - 1)) * spanM;
      // West side is open flat sea at 0 m, east side rises into an island ridge,
      // and far east drops to an isolated 0 m inland depression behind the ridge.
      let h = 0;
      if (wx >= 0 && wx < 5000) h = Math.min(85, (wx / 1800) * 65);
      else if (wx >= 5000) h = 0;
      const i = z * size + x;
      rawDem[i] = h;
      filledDem[i] = h;
    }
  }
  return {
    size,
    spanM,
    cellSizeM: spanM / (size - 1),
    rawDem,
    filledDem,
    flowDir,
    slope,
    accumCells,
    cellAreaKm2: Math.pow(spanM / (size - 1) / 1000, 2),
  };
}

describe('Ocean & sea water generation, outer horizon extension, and Ocean editor tool', () => {
  it('turns detected oceanMask into real submerged water, SDF, and sparse water tiles even when seaLevelEnabled is OFF', () => {
    const g = 81;
    const sizeM = 3200; // spacingM = 40 m
    const spacingM = sizeM / (g - 1);
    const heights = new Float32Array(g * g);
    const biomeMask = new Uint8Array(g * g);
    const oceanMask = new Uint8Array(g * g);

    for (let z = 0; z < g; z++) {
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        if (x < 38) {
          heights[i] = 0;
          biomeMask[i] = BIOME_WATER;
          oceanMask[i] = 1;
        } else {
          heights[i] = 18 + (x - 38) * 1.4;
          biomeMask[i] = BIOME_FOREST;
          oceanMask[i] = 0;
        }
      }
    }

    const res = buildRiversAndCarve(
      null,
      heights,
      biomeMask,
      g,
      sizeM,
      spacingM,
      0,
      78,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: false, autoOcean: true },
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      { oceanMask, oceanMaskSize: g },
    );

    expect(res.oceanLevelY).not.toBeNull();
    expect(res.detectedOceanCoverage ?? 0).toBeGreaterThan(0.4);
    const sdfIdx = Math.floor(res.waterSdfSize * 0.5) * res.waterSdfSize + Math.floor(res.waterSdfSize * 0.15);
    expect(res.waterSdf[sdfIdx]).toBeLessThan(0);
    expect(Number.isFinite(res.waterSdfLevel[sdfIdx])).toBe(true);

    // Offshore ocean pixel must be wet, submerged below oceanLevelY, and have negative water SDF
    const seaIdx = 40 * g + 10;
    expect(Number.isFinite(res.waterSurface[seaIdx])).toBe(true);
    expect(res.waterDepth[seaIdx]).toBeGreaterThan(0.4);
    expect(res.heights[seaIdx]).toBeLessThan(res.waterSurface[seaIdx]);

    // Full-resolution 4 m spacing world must emit sparse waterTiles covering the ocean
    const fg = 129;
    const fSizeM = 512; // spacingM = 4 m
    const fHeights = new Float32Array(fg * fg);
    const fBiome = new Uint8Array(fg * fg);
    const fOcean = new Uint8Array(fg * fg);
    for (let z = 0; z < fg; z++) {
      for (let x = 0; x < fg; x++) {
        const i = z * fg + x;
        if (x < 64) {
          fHeights[i] = 0;
          fBiome[i] = BIOME_WATER;
          fOcean[i] = 1;
        } else {
          fHeights[i] = 14 + (x - 64) * 0.6;
          fBiome[i] = BIOME_FOREST;
        }
      }
    }
    const fullRes = buildRiversAndCarve(
      null,
      fHeights,
      fBiome,
      fg,
      fSizeM,
      fSizeM / (fg - 1),
      0,
      54,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: false, autoOcean: true },
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      { oceanMask: fOcean, oceanMaskSize: fg },
    );
    expect(fullRes.waterTiles?.length ?? 0).toBeGreaterThan(0);

    // Dry inland island pixel stays completely dry
    const landIdx = 40 * g + 68;
    expect(Number.isNaN(res.waterSurface[landIdx])).toBe(true);
    expect(res.waterDepth[landIdx]).toBe(0);

    // Turning autoOcean OFF removes all ocean water and leaves terrain dry
    const offRes = buildRiversAndCarve(
      null,
      heights,
      biomeMask,
      g,
      sizeM,
      spacingM,
      0,
      78,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: false, autoOcean: false },
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      { oceanMask, oceanMaskSize: g },
    );
    expect(offRes.oceanLevelY).toBeNull();
    expect(offRes.detectedOceanCoverage).toBe(0);
    expect(Number.isNaN(offRes.waterSurface[seaIdx])).toBe(true);
    expect(offRes.heights[seaIdx]).toBe(heights[seaIdx]);
  });

  it('flood-fills a UserOceanEdit from clicked seed without flooding separated dry depressions', () => {
    const g = 65;
    const sizeM = 2560;
    const spacingM = sizeM / (g - 1);
    const heights = new Float32Array(g * g);
    const biomeMask = new Uint8Array(g * g).fill(BIOME_GRASS);
    for (let z = 0; z < g; z++) {
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        if (x < 24) heights[i] = 0; // sea basin
        else if (x < 40) heights[i] = 32; // ridge separating sea from depression
        else heights[i] = 0; // isolated inland depression
      }
    }

    const edit: UserOceanEdit = {
      id: 'ocean-1',
      type: 'ocean',
      seed: { x: -900, z: 0 },
      waterLevelM: 2.0,
      extendOuter: true,
    };

    const res = buildRiversAndCarve(
      null,
      heights,
      biomeMask,
      g,
      sizeM,
      spacingM,
      0,
      32,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, autoOcean: false, seaLevelEnabled: false },
      undefined,
      undefined,
      [edit],
    );

    const meta = res.editMetas.find((m) => m.id === 'ocean-1');
    expect(meta?.floodedCells ?? 0).toBeGreaterThan(500);
    expect(Number.isFinite(res.waterSurface[32 * g + 8])).toBe(true);
    // Isolated inland depression behind the ridge MUST remain dry
    expect(Number.isNaN(res.waterSurface[32 * g + 55])).toBe(true);
  });

  it('extends confirmed ocean across the outer landscape via border-seeded flood-fill without flooding inland depressions', () => {
    const analysis = makeCoastalFlowAnalysis(48, 20000);
    const g = 65;
    const sizeM = 6000;
    const halfM = sizeM * 0.5;
    const heights = new Float32Array(g * g);
    const biomeMask = new Uint8Array(g * g).fill(BIOME_FOREST);
    const oceanMask = new Uint8Array(g * g);
    const waterSurface = new Float32Array(g * g).fill(NaN);

    for (let z = 0; z < g; z++) {
      for (let x = 0; x < g; x++) {
        const wx = -halfM + (x / (g - 1)) * sizeM;
        const i = z * g + x;
        if (wx < 0) {
          heights[i] = -1.2;
          biomeMask[i] = BIOME_WATER;
          oceanMask[i] = 1;
          waterSurface[i] = 0.4;
        } else {
          heights[i] = 45;
        }
      }
    }

    const outer = buildOuterLandscape({
      flowAnalysis: analysis,
      sizeM,
      halfM,
      gridSize: g,
      heights,
      activeWaterSurface: waterSurface,
      biomeMask,
      colorTintSize: 8,
      colorTintRgb: new Uint8Array(8 * 8 * 3).fill(110),
      rivers: [],
      seaLevelY: null,
      oceanLevelY: 0.4,
      oceanMask,
      oceanMaskSize: g,
      minElev: -1.2,
      maxElev: 45,
      sliders: { ...DEFAULT_MAP_SLIDERS, autoRivers: false, autoOcean: true },
      lat: 38.835,
      lon: 1.37,
      treeLineM: 2200,
    });

    const og = outer.gridSize;
    const outerHalf = halfM + outer.extentM;
    const outerSpan = outerHalf * 2;
    let westWet = 0;
    let eastDry = 0;
    for (let gz = 0; gz < og; gz++) {
      for (let gx = 0; gx < og; gx++) {
        const wx = -outerHalf + (gx / (og - 1)) * outerSpan;
        const ws = outer.waterSurface[gz * og + gx];
        if (wx < -halfM - 1000 && Number.isFinite(ws)) westWet++;
        if (wx > halfM + 2500 && !Number.isFinite(ws)) eastDry++;
      }
    }
    expect(westWet).toBeGreaterThan(400);
    expect(eastDry).toBeGreaterThan(200);
  });

  it('detects overcast/grey flat sea-level ocean via DEM fallback without bright blue imagery', () => {
    const sizeM = 4000;
    const g = 97;
    const origin = createWorldOrigin(55.5, 4.2, 13);
    const { x: fx, y: fy } = latLonToTileFloat(origin.lat, origin.lon, origin.z);
    const cx = Math.floor(fx);
    const cy = Math.floor(fy);
    const heights = new Float32Array(g * g);
    for (let z = 0; z < g; z++) {
      for (let x = 0; x < g; x++) {
        heights[z * g + x] = x < 55 ? 0 : 12 + (x - 55) * 1.1;
      }
    }

    const tiles = new Map<string, RgbaImage>();
    const tw = 128;
    const th = 128;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const data = new Uint8ClampedArray(tw * th * 4);
        for (let py = 0; py < th; py++) {
          for (let px = 0; px < tw; px++) {
            const idx = (py * tw + px) * 4;
            // Neutral overcast grey sea vs green land
            const isSeaSide = dx < 0 || (dx === 0 && px < 72);
            if (isSeaSide) {
              data[idx] = 66;
              data[idx + 1] = 68;
              data[idx + 2] = 68;
            } else {
              data[idx] = 48;
              data[idx + 1] = 84;
              data[idx + 2] = 40;
            }
            data[idx + 3] = 255;
          }
        }
        tiles.set(tileKey(origin.z, cx + dx, cy + dy), { width: tw, height: th, data });
      }
    }

    const tpl = buildBiomeAndColorTemplate(tiles, heights, g, sizeM, 0, 58, origin);
    const n = COLOR_TEMPLATE_SIZE;
    let seaDetected = 0;
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < Math.floor(n * 0.4); x++) {
        if (tpl.oceanMask[z * n + x] === 1) seaDetected++;
      }
    }
    expect(seaDetected).toBeGreaterThan(n * n * 0.25);
  });

  it('carves realistic deep ocean bathymetry and zones seabed into rock/gravel, sand, and deep mud', () => {
    const g = 97;
    const sizeM = 1920; // spacingM = 20 m
    const spacingM = sizeM / (g - 1);
    const heights = new Float32Array(g * g);
    const biomeMask = new Uint8Array(g * g);
    const oceanMask = new Uint8Array(g * g);
    for (let z = 0; z < g; z++) {
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        if (x < 60) {
          heights[i] = 0;
          biomeMask[i] = BIOME_WATER;
          oceanMask[i] = 1;
        } else {
          heights[i] = 16 + (x - 60) * 1.1;
          biomeMask[i] = BIOME_FOREST;
        }
      }
    }
    const res = buildRiversAndCarve(
      null,
      heights,
      biomeMask,
      g,
      sizeM,
      spacingM,
      0,
      58,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: false, autoOcean: true },
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      { oceanMask, oceanMaskSize: g },
    );

    const row = 48 * g;
    // Immediately adjacent to land (~20 m offshore): walkable/shallow shelf (< 4.5 m)
    const shallowDepth = res.waterDepth[row + 59];
    expect(shallowDepth).toBeGreaterThan(0.4);
    expect(shallowDepth).toBeLessThan(4.5);

    // Mid coastal drop-off (~100 m offshore): noticeably deeper than shelf
    const midDepth = res.waterDepth[row + 55];
    expect(midDepth).toBeGreaterThan(shallowDepth + 3);

    // Deep open ocean (> 500 m offshore): deep basin >= 25 m
    const deepDepth = res.waterDepth[row + 10];
    expect(deepDepth).toBeGreaterThan(25);
    expect(res.heights[row + 10]).toBeLessThan((res.oceanLevelY ?? 0) - 25);

    // Verify depth-zoned seabed materials appear across submerged ocean cells
    let shallowRockOrGravel = 0;
    let midSand = 0;
    let deepMud = 0;
    for (let z = 8; z < g - 8; z++) {
      for (let x = 8; x < 60; x++) {
        const idx = z * g + x;
        const d = res.waterDepth[idx];
        const bk = res.bankMask[idx];
        if (d > 0.3 && d < 3.2 && (bk === BANK_ROCK || bk === BANK_GRAVEL)) shallowRockOrGravel++;
        if (d >= 3.2 && d < 9.5 && bk === BANK_SAND) midSand++;
        if (d >= 9.5 && bk === BANK_MUD) deepMud++;
      }
    }
    expect(shallowRockOrGravel).toBeGreaterThan(10);
    expect(midSand).toBeGreaterThan(10);
    expect(deepMud).toBeGreaterThan(200);
  });

  it('rounds boxy rectangular coarse oceanMask islands into smooth curved coastlines without eroding island cores', () => {
    const srcN = 64;
    const srcOcean = new Uint8Array(srcN * srcN).fill(1);
    // Literal rectangular block island: [24..40] x [24..40]
    for (let z = 24; z <= 40; z++) {
      for (let x = 24; x <= 40; x++) {
        srcOcean[z * srcN + x] = 0;
      }
    }
    const g = 129;
    const sizeM = 1792; // srcCellM ~ 28.4 m, spacingM = 14 m
    const spacingM = sizeM / (g - 1);
    const heights = new Float32Array(g * g);
    const biomeMask = new Uint8Array(g * g).fill(BIOME_WATER);
    for (let z = 0; z < g; z++) {
      const sz = Math.round((z / (g - 1)) * (srcN - 1));
      for (let x = 0; x < g; x++) {
        const sx = Math.round((x / (g - 1)) * (srcN - 1));
        if (srcOcean[sz * srcN + sx] === 0) {
          heights[z * g + x] = 10;
          biomeMask[z * g + x] = BIOME_FOREST;
        }
      }
    }
    const res = buildRiversAndCarve(
      null,
      heights,
      biomeMask,
      g,
      sizeM,
      spacingM,
      0,
      20,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, seaLevelEnabled: false, autoOcean: true },
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      { oceanMask: srcOcean, oceanMaskSize: srcN },
    );

    const mask = res.activeOceanMask!;
    // Center of island stays completely dry land
    expect(mask[64 * g + 64]).toBe(0);
    // Far open sea stays wet and deep
    expect(mask[8 * g + 8]).toBe(1);
    expect(res.waterDepth[8 * g + 8]).toBeGreaterThan(25);
    // Sharp 90-degree corners of the original rectangle must be rounded off into sea
    const corners = [
      [Math.round((24 / (srcN - 1)) * (g - 1)), Math.round((24 / (srcN - 1)) * (g - 1))],
      [Math.round((40 / (srcN - 1)) * (g - 1)), Math.round((24 / (srcN - 1)) * (g - 1))],
      [Math.round((24 / (srcN - 1)) * (g - 1)), Math.round((40 / (srcN - 1)) * (g - 1))],
      [Math.round((40 / (srcN - 1)) * (g - 1)), Math.round((40 / (srcN - 1)) * (g - 1))],
    ];
    for (const [cx, cz] of corners) {
      expect(mask[cz * g + cx], `corner (${cx},${cz}) should be rounded into sea`).toBe(1);
    }
    // North edge should show subtle organic curve variation rather than one flat horizontal line
    const edgeZs = new Set<number>();
    for (let x = 54; x <= 74; x++) {
      for (let z = 36; z <= 64; z++) {
        if (mask[z * g + x] === 0) {
          edgeZs.add(z);
          break;
        }
      }
    }
    expect(edgeZs.size).toBeGreaterThan(1);
  });
});
