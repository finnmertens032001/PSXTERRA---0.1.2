import { describe, expect, it } from 'vitest';
import { createWorldOrigin, tileKey } from '../core/geo';
import type { RgbaImage } from '../data/types';
import { buildForestFieldFromBiomeMaskPure } from '../terrain/bakedForestBuilder';
import { buildBiomeAndColorTemplate } from '../terrain/biomeMask';
import {
  BANK_NONE,
  BIOME_FOREST,
  BIOME_GRASS,
  BIOME_ROCK,
  BIOME_SAND,
  BIOME_WATER,
  COLOR_TEMPLATE_SIZE,
} from '../terrain/mapTypes';
import {
  computeMapEcology,
  getBiomeViewWaterColor,
  removeSmallBiomePatches,
  warpBiomeMaskBorders,
} from '../world/biomeEcology';

type Rgb = [number, number, number];

function buildSyntheticScene(opts: {
  lat: number;
  lon: number;
  sizeM: number;
  gridSize: number;
  zoom?: number;
  pixelColor: (wx: number, wz: number, elev: number) => Rgb;
  heightAt: (wx: number, wz: number) => number;
}) {
  const zoom = opts.zoom ?? 13;
  const origin = createWorldOrigin(opts.lat, opts.lon, zoom);
  const half = opts.sizeM * 0.5;
  const g = opts.gridSize;
  const heights = new Float32Array(g * g);
  let minElev = Infinity;
  let maxElev = -Infinity;
  for (let z = 0; z < g; z++) {
    const wz = -half + (z / (g - 1)) * opts.sizeM;
    for (let x = 0; x < g; x++) {
      const wx = -half + (x / (g - 1)) * opts.sizeM;
      const h = opts.heightAt(wx, wz);
      heights[z * g + x] = h;
      if (h < minElev) minElev = h;
      if (h > maxElev) maxElev = h;
    }
  }

  // Cover all tiles intersecting the map bounds + 1 tile margin using exact sampleImageryMosaic mapping
  const tx0 = Math.floor(origin.originTileX - half / origin.tileSizeM) - 1;
  const tx1 = Math.floor(origin.originTileX + half / origin.tileSizeM) + 1;
  const ty0 = Math.floor(origin.originTileY - half / origin.tileSizeM) - 1;
  const ty1 = Math.floor(origin.originTileY + half / origin.tileSizeM) + 1;

  const tiles = new Map<string, RgbaImage>();
  const tw = 256;
  const th = 256;

  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const data = new Uint8ClampedArray(tw * th * 4);
      for (let py = 0; py < th; py++) {
        const tyF = ty + (py + 0.5) / th;
        const wz = (tyF - origin.originTileY) * origin.tileSizeM;
        for (let px = 0; px < tw; px++) {
          const txF = tx + (px + 0.5) / tw;
          const wx = (txF - origin.originTileX) * origin.tileSizeM;
          const h = opts.heightAt(wx, wz);
          const [r, gr, b] = opts.pixelColor(wx, wz, h);
          const o = (py * tw + px) * 4;
          data[o] = r;
          data[o + 1] = gr;
          data[o + 2] = b;
          data[o + 3] = 255;
        }
      }
      tiles.set(tileKey(zoom, tx, ty), { width: tw, height: th, data });
    }
  }

  return { origin, heights, minElev, maxElev, tiles };
}

/** Deterministic small pseudo-noise for grainy forest canopy texture. */
function canopyGrain(wx: number, wz: number): number {
  const s = Math.sin(wx * 0.21 + wz * 0.17) * Math.cos(wx * 0.13 - wz * 0.29);
  return Math.round(s * 14);
}

describe('Ocean, sea, coastal shallow, and shadow biome classification', () => {
  it('classifies edge-connected deep dark-blue Balearic Sea (38.835, 1.370, 7x7 km) as BIOME_WATER and preserves it through ecology', () => {
    const sizeM = 7000;
    const g = 129;
    const scene = buildSyntheticScene({
      lat: 38.835,
      lon: 1.37,
      sizeM,
      gridSize: g,
      heightAt: (wx, wz) => {
        // Western & southern sea (0 m), eastern coastal cliffs rising to Mediterranean hills
        if (wx < -400 || wz > 1200) return 0;
        const inlandDist = Math.min(wx + 400, 1200 - wz);
        if (inlandDist < 220) return inlandDist * 0.55; // steep coastal cliffs
        return 121 + Math.min(180, (inlandDist - 220) * 0.08);
      },
      pixelColor: (wx, wz, elev) => {
        if (wx < -400 || wz > 1200) {
          // Tiny sun-glint / boat patch completely surrounded by open sea (becomes UNKNOWN -> must fill back to BIOME_WATER)
          if (wx > -1820 && wx < -1760 && wz > -220 && wz < -160) {
            return [228, 228, 228];
          }
          // Very dark deep Mediterranean navy (rawLum ~ 18..22)
          return [6, 18, 44];
        }
        const inlandDist = Math.min(wx + 400, 1200 - wz);
        if (inlandDist < 220 && elev < 121) {
          // Pale limestone coastal cliffs
          return [148, 146, 140];
        }
        const n = canopyGrain(wx, wz);
        return [48 + n * 0.4, 72 + n * 0.6, 36 + n * 0.3].map((v) => Math.max(0, Math.min(255, Math.round(v)))) as Rgb;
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

    // Check open deep ocean sample on west side
    let seaWaterCells = 0;
    let seaTotalCells = 0;
    let landForestCells = 0;
    let cliffRockCells = 0;
    let cliffSandCells = 0;
    const half = sizeM * 0.5;
    for (let z = 0; z < g; z++) {
      const wz = -half + (z / (g - 1)) * sizeM;
      for (let x = 0; x < g; x++) {
        const wx = -half + (x / (g - 1)) * sizeM;
        const i = z * g + x;
        if (wx < -700 && wz < 900) {
          seaTotalCells++;
          if (tpl.biomeMask[i] === BIOME_WATER) seaWaterCells++;
        }
        if (wx > 400 && wz < 400) {
          if (tpl.biomeMask[i] === BIOME_FOREST) landForestCells++;
        }
        if (wx > -360 && wx < -220 && wz < 800 && wz > -2000) {
          if (tpl.biomeMask[i] === BIOME_ROCK) cliffRockCells++;
          if (tpl.biomeMask[i] === BIOME_SAND) cliffSandCells++;
        }
      }
    }

    expect(seaWaterCells / seaTotalCells).toBeGreaterThan(0.95);
    expect(landForestCells).toBeGreaterThan(100);
    expect(cliffRockCells).toBeGreaterThan(0);
    expect(cliffSandCells).toBe(0);

    // Confirm oceanMask survives computeMapEcology even with opt-in waterSurface completely NaN
    const drySurface = new Float32Array(g * g).fill(NaN);
    const eco = computeMapEcology({
      heights: scene.heights,
      gridSize: g,
      sizeM,
      biomeMask: tpl.biomeMask,
      bankMask: new Uint8Array(g * g),
      bankWeight: new Uint8Array(g * g),
      activeWaterSurface: drySurface,
      oceanMask: tpl.oceanMask,
      oceanMaskSize: tpl.colorTintSize,
      coastalShallowMask: tpl.coastalShallowMask,
      coastalShallowMaskSize: tpl.colorTintSize,
      lat: 38.835,
      lon: 1.37,
      treeLineM: 2200,
      outSize: 128,
    });

    // Check western deep sea in ecology grid
    let ecoOceanCount = 0;
    let ecoSeaNonWater = 0;
    for (let z = 10; z < 118; z++) {
      for (let x = 2; x < 35; x++) {
        const i = z * eco.size + x;
        if (eco.oceanMask?.[i] === 1) ecoOceanCount++;
        if (eco.warpedBiomeMask[i] !== BIOME_WATER) ecoSeaNonWater++;
      }
    }
    expect(ecoOceanCount).toBeGreaterThan(1000);
    expect(ecoSeaNonWater).toBe(0);

    // Deep sea and shallow coastal water have distinct marine Biome View colors
    expect(getBiomeViewWaterColor(true, false)).toEqual([28, 72, 126]);
    expect(getBiomeViewWaterColor(true, true)).toEqual([56, 138, 162]);
    expect(getBiomeViewWaterColor(false, false)).toEqual([44, 98, 156]);
  });

  it('detects turquoise Mediterranean coastal sea and marks coastalShallowMask', () => {
    const sizeM = 4000;
    const g = 97;
    const scene = buildSyntheticScene({
      lat: 38.835,
      lon: 1.37,
      sizeM,
      gridSize: g,
      heightAt: (wx) => (wx < 0 ? 0 : Math.min(80, wx * 0.08)),
      pixelColor: (wx) => {
        if (wx < -600) return [12, 46, 94]; // deep blue Mediterranean sea
        if (wx < 0) return [36, 164, 178]; // turquoise shallow cove
        return [62, 88, 44]; // inland scrub/forest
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

    const n = COLOR_TEMPLATE_SIZE;
    let shallowHit = 0;
    let deepHit = 0;
    let turqOcean = 0;
    let turqTotal = 0;
    for (let z = 16; z < n - 16; z++) {
      for (let x = 0; x < n; x++) {
        const wx = -sizeM * 0.5 + (x / (n - 1)) * sizeM;
        const idx = z * n + x;
        if (wx < -900) {
          if (tpl.oceanMask[idx] === 1 && tpl.coastalShallowMask[idx] === 0) deepHit++;
        } else if (wx > -500 && wx < -100) {
          turqTotal++;
          if (tpl.oceanMask[idx] === 1) turqOcean++;
          if (tpl.coastalShallowMask[idx] === 1) shallowHit++;
        }
      }
    }
    expect(turqOcean / turqTotal).toBeGreaterThan(0.9);
    expect(shallowHit / turqTotal).toBeGreaterThan(0.9);
    expect(deepHit).toBeGreaterThan(2000);
  });

  it('does NOT classify dark forest shadows or blue-tinted mountain shadows as water', () => {
    const sizeM = 4000;
    const g = 97;
    const scene = buildSyntheticScene({
      lat: 47.0,
      lon: 11.2,
      sizeM,
      gridSize: g,
      heightAt: (wx, wz) => {
        // High mountain slope (elev 900..1500 m, steep slope on eastern half)
        const base = 900;
        const ridge = wx > 200 ? (wx - 200) * 0.42 : 0; // ~23 deg slope
        return base + ridge + Math.sin(wz * 0.002) * 35;
      },
      pixelColor: (wx, wz) => {
        if (wx > 200) {
          // Blue-tinted steep mountain shadow touching eastern map boundary
          return [18, 28, 56];
        }
        if (wx > -600 && wx < -100 && wz > -400 && wz < 400) {
          // Dark grainy forest canopy shadow patch
          const n = canopyGrain(wx, wz);
          return [Math.max(4, 14 + n * 0.3), Math.max(8, 22 + n * 0.5), Math.max(4, 14 + n * 0.3)] as Rgb;
        }
        const n = canopyGrain(wx, wz);
        return [48 + n * 0.3, 76 + n * 0.5, 42 + n * 0.2] as Rgb;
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

    let oceanSum = 0;
    for (let i = 0; i < tpl.oceanMask.length; i++) oceanSum += tpl.oceanMask[i];
    let waterBiomeSum = 0;
    for (let i = 0; i < tpl.biomeMask.length; i++) {
      if (tpl.biomeMask[i] === BIOME_WATER) waterBiomeSum++;
    }
    expect(oceanSum).toBe(0);
    expect(waterBiomeSum).toBe(0);
  });

  it('distinguishes inland lakes via inlandWaterMask without marking them as open ocean', () => {
    const sizeM = 4000;
    const g = 97;
    const scene = buildSyntheticScene({
      lat: 47.0,
      lon: 11.2,
      sizeM,
      gridSize: g,
      heightAt: () => 180,
      pixelColor: (wx, wz) => {
        // Isolated inland lake at map center
        if (wx * wx + wz * wz < 450 * 450) {
          return [22, 68, 138];
        }
        return [52, 82, 42];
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

    let oceanSum = 0;
    let inlandSum = 0;
    for (let i = 0; i < tpl.oceanMask.length; i++) {
      oceanSum += tpl.oceanMask[i];
      inlandSum += tpl.inlandWaterMask[i];
    }
    expect(oceanSum).toBe(0);
    expect(inlandSum).toBeGreaterThan(200);
    // Keep existing opt-in contract: isolated inland imagery lake stays hydrology-owned (not BIOME_WATER)
    for (let i = 0; i < tpl.biomeMask.length; i++) {
      expect(tpl.biomeMask[i]).not.toBe(BIOME_WATER);
    }
  });

  it('preserves confirmed BIOME_WATER through removeSmallBiomePatches and warpBiomeMaskBorders', () => {
    const n = 64;
    const mask = new Uint8Array(n * n).fill(BIOME_FOREST);
    const prot = new Uint8Array(n * n);
    // Add a bay of confirmed ocean touching left edge
    for (let z = 12; z < 52; z++) {
      for (let x = 0; x < 20; x++) {
        const i = z * n + x;
        mask[i] = BIOME_WATER;
        prot[i] = 1;
      }
    }
    // Also add a small isolated confirmed water patch
    for (let z = 28; z < 32; z++) {
      for (let x = 44; x < 48; x++) {
        mask[z * n + x] = BIOME_WATER;
      }
    }

    const cleaned = removeSmallBiomePatches(mask, n, 40, Math.PI * 75 * 75, prot);
    const warped = warpBiomeMaskBorders(cleaned, n, 2560, 1.0, 9999, prot);

    for (let i = 0; i < mask.length; i++) {
      if (mask[i] === BIOME_WATER) {
        expect(cleaned[i]).toBe(BIOME_WATER);
        expect(warped[i]).toBe(BIOME_WATER);
      }
    }
  });

  it('emits zero forest density, shrubs, or trees on confirmed ocean pixels in bakedForestBuilder', () => {
    const g = 65;
    const sizeM = 3000;
    const spacingM = sizeM / (g - 1);
    const heights = new Float32Array(g * g);
    const biomeMask = new Uint8Array(g * g).fill(BIOME_FOREST);
    const oceanMask = new Uint8Array(g * g);
    for (let z = 0; z < g; z++) {
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        if (x < 30) {
          heights[i] = 0;
          biomeMask[i] = BIOME_WATER;
          oceanMask[i] = 1;
        } else {
          heights[i] = 30;
          biomeMask[i] = BIOME_FOREST;
        }
      }
    }
    const dryWater = new Float32Array(g * g).fill(NaN);
    const bankMask = new Uint8Array(g * g);
    const bankWeight = new Uint8Array(g * g);

    const eco = computeMapEcology({
      heights,
      gridSize: g,
      sizeM,
      biomeMask,
      bankMask,
      bankWeight,
      activeWaterSurface: dryWater,
      oceanMask,
      oceanMaskSize: g,
      lat: 38.835,
      lon: 1.37,
      treeLineM: 2200,
      outSize: 64,
    });

    const field = buildForestFieldFromBiomeMaskPure({
      lat: 38.835,
      lon: 1.37,
      sizeM,
      halfM: sizeM * 0.5,
      gridSize: g,
      spacingM,
      heights,
      activeWaterSurface: dryWater,
      waterSdfSize: 0,
      biomeMask,
      bankMask,
      bankWeight,
      treeLineM: 2200,
      ecology: eco,
    });

    let oceanChecked = 0;
    for (let z = 0; z < field.size; z++) {
      for (let x = 0; x < field.size; x++) {
        const ex = Math.min(eco.size - 1, Math.round((x / (field.size - 1)) * (eco.size - 1)));
        const ez = Math.min(eco.size - 1, Math.round((z / (field.size - 1)) * (eco.size - 1)));
        if (eco.oceanMask?.[ez * eco.size + ex] === 1) {
          const idx = z * field.size + x;
          oceanChecked++;
          expect(field.density[idx]).toBe(0);
          expect(field.shrubDensity[idx]).toBe(0);
          expect(field.heightFactor?.[idx] ?? 0).toBe(0);
        }
      }
    }
    expect(oceanChecked).toBeGreaterThan(500);
    expect(field.coverage).toBeGreaterThan(0.05);

    // Ensure no unused import lint warning
    expect(BANK_NONE).toBe(0);
    expect(BIOME_GRASS).toBe(2);
  });
});
