import { describe, expect, it } from 'vitest';
import { createWorldOrigin, tileKey } from '../core/geo';
import type { RgbaImage } from '../data/types';
import { buildBiomeAndColorTemplate } from '../terrain/biomeMask';
import { buildRiversAndCarve } from '../terrain/flowHydrology';
import { buildForestFieldFromBiomeMaskPure } from '../terrain/bakedForestBuilder';
import {
  BANK_GRAVEL,
  BANK_MUD,
  BANK_REEDS,
  BANK_ROCK,
  BIOME_FOREST,
  BIOME_ROCK,
  BIOME_WATER,
  DEFAULT_MAP_SLIDERS,
} from '../terrain/mapTypes';
import { sampleGroundBiomePixel } from '../textures/groundData';
import { computeMapEcology } from '../world/biomeEcology';

function buildSyntheticCoastalScene(opts: {
  lat: number;
  lon: number;
  sizeM: number;
  gridSize: number;
  heightAt: (wx: number, wz: number) => number;
  pixelColor: (wx: number, wz: number, elev: number) => [number, number, number];
}) {
  const { lat, lon, sizeM, gridSize, heightAt, pixelColor } = opts;
  const zoom = 14;
  const origin = createWorldOrigin(lat, lon, zoom);
  const half = sizeM * 0.5;
  const heights = new Float32Array(gridSize * gridSize);
  let minElev = Infinity;
  let maxElev = -Infinity;
  for (let z = 0; z < gridSize; z++) {
    const wz = -half + (z / (gridSize - 1)) * sizeM;
    for (let x = 0; x < gridSize; x++) {
      const wx = -half + (x / (gridSize - 1)) * sizeM;
      const h = heightAt(wx, wz);
      heights[z * gridSize + x] = h;
      if (h < minElev) minElev = h;
      if (h > maxElev) maxElev = h;
    }
  }

  const tx0 = Math.floor(origin.originTileX - half / origin.tileSizeM) - 1;
  const tx1 = Math.floor(origin.originTileX + half / origin.tileSizeM) + 1;
  const ty0 = Math.floor(origin.originTileY - half / origin.tileSizeM) - 1;
  const ty1 = Math.floor(origin.originTileY + half / origin.tileSizeM) + 1;
  const tilePx = 128;
  const tiles = new Map<string, RgbaImage>();

  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const data = new Uint8ClampedArray(tilePx * tilePx * 4);
      for (let py = 0; py < tilePx; py++) {
        const tyF = ty + (py + 0.5) / tilePx;
        const wz = (tyF - origin.originTileY) * origin.tileSizeM;
        for (let px = 0; px < tilePx; px++) {
          const txF = tx + (px + 0.5) / tilePx;
          const wx = (txF - origin.originTileX) * origin.tileSizeM;
          const elev = heightAt(wx, wz);
          const [r, g, b] = pixelColor(wx, wz, elev);
          const o = (py * tilePx + px) * 4;
          data[o] = r;
          data[o + 1] = g;
          data[o + 2] = b;
          data[o + 3] = 255;
        }
      }
      tiles.set(tileKey(zoom, tx, ty), { width: tilePx, height: tilePx, data });
    }
  }

  return { tiles, heights, minElev, maxElev, origin };
}

describe('coastal stony and rocky shores', () => {
  it('classifies pale grey limestone shores near oceanMask as BIOME_ROCK without erasing them as buildings', () => {
    const sizeM = 1200;
    const g = 97;
    const scene = buildSyntheticCoastalScene({
      lat: 44.761,
      lon: 13.927,
      sizeM,
      gridSize: g,
      heightAt: (wx) => (wx < -220 ? 0 : Math.min(28, (wx + 220) * 0.045)),
      pixelColor: (wx, wz) => {
        if (wx < -220) return [18, 92, 118]; // turquoise coastal sea
        if (wx < -130) {
          // Pale cracked limestone shore with crisp contrast (localVar > 16)
          const crack = ((Math.round(wx / 18) + Math.round(wz / 18)) & 1) === 0 ? -24 : 0;
          return [184 + crack, 181 + crack, 173 + crack];
        }
        return [54, 82, 40]; // Mediterranean pine/maquis interior
      },
    });

    const tpl = buildBiomeAndColorTemplate(
      scene.tiles,
      scene.heights,
      g,
      sizeM,
      scene.minElev,
      scene.maxElev,
      scene.origin,
    );

    let oceanCells = 0;
    let shoreRockCells = 0;
    let shoreTotal = 0;
    let inlandRockCells = 0;
    let inlandTotal = 0;
    const half = sizeM * 0.5;
    for (let z = 0; z < g; z++) {
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        const wx = -half + (x / (g - 1)) * sizeM;
        if (tpl.biomeMask[i] === BIOME_WATER) oceanCells++;
        if (wx > -190 && wx < -140) {
          shoreTotal++;
          if (tpl.biomeMask[i] === BIOME_ROCK) shoreRockCells++;
        } else if (wx > 150) {
          inlandTotal++;
          if (tpl.biomeMask[i] === BIOME_ROCK) inlandRockCells++;
        }
      }
    }
    expect(oceanCells).toBeGreaterThan(200);
    expect(shoreRockCells / Math.max(1, shoreTotal)).toBeGreaterThan(0.75);
    expect(inlandRockCells / Math.max(1, inlandTotal)).toBeLessThan(0.05);
  });

  it('generates wide continuous BANK_ROCK and BANK_GRAVEL bands along rocky ocean shorelines (no mud/reeds)', () => {
    const g = 129;
    const sizeM = 512;
    const spacingM = sizeM / (g - 1);
    const half = sizeM * 0.5;
    const heights = new Float32Array(g * g);
    const biomeMask = new Uint8Array(g * g);
    const oceanMask = new Uint8Array(g * g);
    for (let z = 0; z < g; z++) {
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        const wx = -half + x * spacingM;
        if (wx < -80) {
          heights[i] = 0;
          biomeMask[i] = BIOME_WATER;
          oceanMask[i] = 1;
        } else {
          heights[i] = Math.min(26, (wx + 80) * 0.06);
          biomeMask[i] = wx < -18 ? BIOME_ROCK : BIOME_FOREST;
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
      26,
      { ...DEFAULT_MAP_SLIDERS, autoOcean: true, autoRivers: false, seaLevelEnabled: false },
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      { oceanMask, oceanMaskSize: g },
    );

    let rockyShoreCount = 0;
    let gravelShoreCount = 0;
    let mudOrReedOnShore = 0;
    let maxStonyDistM = 0;
    for (let z = 8; z < g - 8; z++) {
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        const wx = -half + x * spacingM;
        if (wx <= -76) continue;
        const distFromSea = wx + 80;
        const bk = res.bankMask[i];
        const bw = res.bankWeight[i]; // quantized 0..255 or normalized 0..1
        const active = bw > 0.16 && bw <= 1.0 ? true : bw > 40;
        if (active) {
          if (bk === BANK_ROCK) {
            rockyShoreCount++;
            if (distFromSea > maxStonyDistM) maxStonyDistM = distFromSea;
          } else if (bk === BANK_GRAVEL) {
            gravelShoreCount++;
            if (distFromSea > maxStonyDistM) maxStonyDistM = distFromSea;
          } else if (bk === BANK_MUD || bk === BANK_REEDS) {
            mudOrReedOnShore++;
          }
        }
      }
    }
    expect(rockyShoreCount).toBeGreaterThan(80);
    expect(gravelShoreCount).toBeGreaterThan(40);
    expect(mudOrReedOnShore).toBe(0);
    expect(maxStonyDistM).toBeGreaterThan(36);
  });

  it('keeps trees off stony rocky coastal beaches in ecology and bakedForestBuilder', () => {
    const g = 65;
    const sizeM = 512;
    const spacingM = sizeM / (g - 1);
    const half = sizeM * 0.5;
    const heights = new Float32Array(g * g);
    const biomeMask = new Uint8Array(g * g);
    const oceanMask = new Uint8Array(g * g);
    const bankMask = new Uint8Array(g * g);
    const bankWeight = new Uint8Array(g * g);
    const waterSurface = new Float32Array(g * g).fill(NaN);

    for (let z = 0; z < g; z++) {
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        const wx = -half + x * spacingM;
        if (wx < -120) {
          heights[i] = 0;
          biomeMask[i] = BIOME_WATER;
          oceanMask[i] = 1;
          waterSurface[i] = 0.5;
        } else if (wx < -50) {
          heights[i] = 2 + (wx + 120) * 0.04;
          biomeMask[i] = BIOME_ROCK;
          bankMask[i] = wx < -85 ? BANK_ROCK : BANK_GRAVEL;
          bankWeight[i] = 200;
        } else {
          heights[i] = 6 + (wx + 50) * 0.05;
          biomeMask[i] = BIOME_FOREST;
        }
      }
    }

    const eco = computeMapEcology({
      heights,
      gridSize: g,
      sizeM,
      biomeMask,
      bankMask,
      bankWeight,
      activeWaterSurface: waterSurface,
      oceanMask,
      oceanMaskSize: g,
      lat: 44.761,
      lon: 13.927,
      treeLineM: 1800,
      outSize: 64,
    });
    const field = buildForestFieldFromBiomeMaskPure({
      lat: 44.761,
      lon: 13.927,
      sizeM,
      halfM: half,
      gridSize: g,
      spacingM,
      heights,
      activeWaterSurface: waterSurface,
      waterSdfSize: 0,
      biomeMask,
      bankMask,
      bankWeight,
      treeLineM: 1800,
      ecology: eco,
    });

    let rockShoreChecked = 0;
    for (let z = 0; z < field.size; z++) {
      for (let x = 0; x < field.size; x++) {
        const wx = -half + (x / (field.size - 1)) * sizeM;
        if (wx > -110 && wx < -60) {
          rockShoreChecked++;
          const idx = z * field.size + x;
          expect(field.density[idx]).toBe(0);
          expect(field.shrubDensity[idx]).toBe(0);
        }
      }
    }
    expect(rockShoreChecked).toBeGreaterThan(200);
    expect(field.coverage).toBeGreaterThan(0.05);
  });

  it('produces varied fractured rock slab and pebble gravel PS1 pixels without pure white clipping', () => {
    const rockLums = new Set<number>();
    const gravelLums = new Set<number>();
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const [rr, rg, rb] = sampleGroundBiomePixel('rock', x, y, 128);
        const [gr, gg, gb] = sampleGroundBiomePixel('gravel', x, y, 128);
        expect(Math.max(rr, rg, rb)).toBeLessThanOrEqual(210);
        expect(Math.max(gr, gg, gb)).toBeLessThanOrEqual(210);
        rockLums.add(Math.round((rr + rg + rb) / 3));
        gravelLums.add(Math.round((gr + gg + gb) / 3));
      }
    }
    expect(rockLums.size).toBeGreaterThan(15);
    expect(gravelLums.size).toBeGreaterThan(15);
  });
});
