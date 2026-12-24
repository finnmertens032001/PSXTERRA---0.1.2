/**
 * Pure procedural ground RGBA generators shared between src/textures/ground.ts
 * and src/data/naturalize.ts. Zero Three.js or DOM dependencies.
 */

import { hash2D, tileableNoise2D } from '../core/noise';

export type GroundBiomeId = 'grass' | 'dirt' | 'mud' | 'gravel' | 'snow' | 'rock' | 'sand';

export interface GroundBiomePreset {
  baseRgb: [number, number, number];
  accentRgb: [number, number, number];
  seed: number;
  speckleChance: number;
  useStonePalette?: boolean;
}

export const GROUND_BIOME_PRESETS: Record<GroundBiomeId, GroundBiomePreset> = {
  grass: { baseRgb: [46, 74, 30], accentRgb: [86, 120, 48], seed: 11, speckleChance: 0.94 },
  dirt: { baseRgb: [58, 46, 32], accentRgb: [96, 78, 52], seed: 31, speckleChance: 0.9 },
  mud: { baseRgb: [44, 38, 28], accentRgb: [78, 66, 46], seed: 77, speckleChance: 0.92 },
  gravel: { baseRgb: [108, 110, 108], accentRgb: [176, 174, 166], seed: 103, speckleChance: 0.72, useStonePalette: true },
  snow: { baseRgb: [158, 172, 190], accentRgb: [200, 206, 212], seed: 137, speckleChance: 0.94, useStonePalette: true },
  rock: { baseRgb: [96, 98, 98], accentRgb: [168, 166, 158], seed: 163, speckleChance: 0.82, useStonePalette: true },
  sand: { baseRgb: [96, 82, 56], accentRgb: [136, 118, 82], seed: 191, speckleChance: 0.9 },
};

function sampleSnowPixel(
  x: number,
  y: number,
  size: number,
  offsetX: number,
  offsetY: number,
): [number, number, number] {
  const wx = x + offsetX;
  const wy = y + offsetY;
  const u = (wx / size);
  const v = (wy / size);

  // Soft snow-bank undulations + faint directional wind ripples (tileable)
  const macro = tileableNoise2D(u * 4, v * 4, 4, 4, 137);
  const rippleWarp = tileableNoise2D(u * 3 + 0.7, v * 3 - 0.4, 3, 3, 149) * 0.9;
  const ripple = Math.sin((v * 10 + u * 2 + rippleWarp) * Math.PI * 2) * 0.5 + 0.5;
  const med = tileableNoise2D(u * 12, v * 12, 12, 12, 163);
  const fine = hash2D((wx | 0), (wy | 0), 179);

  // Soft blue shadow recesses between ripples and hollows, crisp cool off-white crests
  const shadeT = Math.max(0, Math.min(1, macro * 0.48 + ripple * 0.34 + med * 0.18));
  let r = 148 + (202 - 148) * shadeT;
  let g = 164 + (207 - 164) * shadeT;
  let b = 186 + (212 - 186) * shadeT;

  // Soft pale grey grain speckles (gentle contrast so far snow stays smooth)
  if (fine > 0.90) {
    const sp = (fine - 0.90) / 0.10;
    r -= sp * 9;
    g -= sp * 8;
    b -= sp * 6;
  } else if (fine < 0.08) {
    // Faint blue shadow pixel flecks
    r -= 8;
    g -= 4;
    b += 3;
  }

  // Sparse subtle glint pixels (never harsh pure white)
  const glint = hash2D((wx | 0), (wy | 0), 211);
  if (glint > 0.994 && shadeT > 0.50) {
    r = 206;
    g = 210;
    b = 214;
  }

  // Tiny scattered muted grey-blue pebbles & pale dry tips (no sharp black dots at distance)
  const cellP = hash2D((wx | 0) >> 1, (wy | 0) >> 1, 227);
  if (cellP > 0.995 && med < 0.50) {
    if ((wx & 1) === 0 && (wy & 1) === 0) {
      r = 128;
      g = 136;
      b = 146;
    } else if ((wx & 1) === 1 && (wy & 1) === 0) {
      r = 138;
      g = 134;
      b = 108;
    }
  }

  // Strictly cap well below pure white (255)
  return [
    Math.max(85, Math.min(208, Math.round(r))),
    Math.max(96, Math.min(212, Math.round(g))),
    Math.max(110, Math.min(216, Math.round(b))),
  ];
}

/** Fractured weathered PS1 limestone slab texture with tileable Voronoi-like cracks & bevelled shelves. */
function sampleRockSlabPixel(
  x: number,
  y: number,
  size: number,
  offsetX: number,
  offsetY: number,
): [number, number, number] {
  const wx = x + offsetX;
  const wy = y + offsetY;
  const u = wx / size;
  const v = wy / size;

  // Domain-warped coordinates so stone strata & fractures feel organic and rugged, never grid-like
  const warpX = (tileableNoise2D(u * 4, v * 4, 4, 4, 311) - 0.5) * 0.14;
  const warpY = (tileableNoise2D(u * 4 + 0.37, v * 4 + 0.61, 4, 4, 331) - 0.5) * 0.14;
  const wu = (((u + warpX) % 1) + 1) % 1;
  const wv = (((v + warpY) % 1) + 1) % 1;

  // Tileable 5x5 cell Voronoi for fractured limestone slab plates
  const cells = 5;
  const gx = wu * cells;
  const gy = wv * cells;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  let d1 = 99;
  let d2 = 99;
  let bestId = 0;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cx = (ix + ox + cells) % cells;
      const cy = (iy + oy + cells) % cells;
      const px = ix + ox + 0.18 + hash2D(cx, cy, 419) * 0.64;
      const py = iy + oy + 0.18 + hash2D(cx, cy, 439) * 0.64;
      const dx = (gx - px) * 1.15; // slight horizontal limestone bedding stretch
      const dy = gy - py;
      const d = Math.hypot(dx, dy);
      if (d < d1) {
        d2 = d1;
        d1 = d;
        bestId = hash2D(cx, cy, 463);
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  const edgeDist = d2 - d1;
  const fineCrackNoise = Math.abs(tileableNoise2D(u * 11, v * 11, 11, 11, 487) - 0.5);
  const isDeepCrack = edgeDist < 0.055;
  const isEdgeLip = edgeDist < 0.14;
  const isHairline = fineCrackNoise < 0.022;

  const macro = tileableNoise2D(u * 6, v * 6, 6, 6, 163);
  const grit = tileableNoise2D(u * 18, v * 18, 18, 18, 193);
  const strata = Math.sin((wv * 9 + macro * 1.4) * Math.PI * 2) * 0.5 + 0.5;
  const speckle = (hash2D((wx | 0) >> 0, (wy | 0) >> 0, 251) - 0.5) * 18;

  // Sun-bleached weathered pale-mid limestone base (brightened cleanly in shader for coastal shores)
  let lum = 112 + (bestId - 0.5) * 28 + (macro - 0.5) * 26 + (grit - 0.5) * 24 + (strata - 0.5) * 14 + speckle;
  if (isDeepCrack) {
    lum = 44 + grit * 20;
  } else if (isHairline) {
    lum -= 28;
  } else if (isEdgeLip) {
    lum += bestId > 0.45 ? 18 : -16; // crisp PS1 stepped bevel highlight/shadow
  }

  // Slight warm chalky limestone tint vs cool crevice tint
  const warm = (bestId - 0.5) * 8 + (macro - 0.5) * 6;
  const r = Math.max(36, Math.min(204, Math.round(lum + warm * 0.7)));
  const g = Math.max(38, Math.min(202, Math.round(lum + warm * 0.4)));
  const b = Math.max(40, Math.min(194, Math.round(lum - warm * 0.5)));
  return [r, g, b];
}

/** Authentic PS1 stony cobble & rounded pebble shore texture with dark contact crevices & gritty shingle. */
function sampleCoastalGravelPixel(
  x: number,
  y: number,
  size: number,
  offsetX: number,
  offsetY: number,
): [number, number, number] {
  const wx = x + offsetX;
  const wy = y + offsetY;
  const u = wx / size;
  const v = wy / size;

  const macro = tileableNoise2D(u * 5, v * 5, 5, 5, 103);
  const fine = tileableNoise2D(u * 20, v * 20, 20, 20, 127);

  // Two layered tileable pebble grids (large flat cobbles + small filler pebbles)
  const evalPebbles = (cells: number, seedBase: number): { edge: number; tone: number; rad: number } => {
    const gx = (((u % 1) + 1) % 1) * cells;
    const gy = (((v % 1) + 1) % 1) * cells;
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    let d1 = 99;
    let d2 = 99;
    let tone = 0.5;
    let rad = 0.5;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const cx = (ix + ox + cells) % cells;
        const cy = (iy + oy + cells) % cells;
        const px = ix + ox + 0.16 + hash2D(cx, cy, seedBase) * 0.68;
        const py = iy + oy + 0.16 + hash2D(cx, cy, seedBase + 19) * 0.68;
        const sx = 0.85 + hash2D(cx, cy, seedBase + 37) * 0.35;
        const sy = 0.85 + hash2D(cx, cy, seedBase + 53) * 0.35;
        const d = Math.hypot((gx - px) * sx, (gy - py) * sy);
        if (d < d1) {
          d2 = d1;
          d1 = d;
          tone = hash2D(cx, cy, seedBase + 71);
          rad = d;
        } else if (d < d2) {
          d2 = d;
        }
      }
    }
    return { edge: d2 - d1, tone, rad };
  };

  const pBig = evalPebbles(9, 607);
  const pSmall = evalPebbles(17, 733);
  const pickBig = macro > 0.38 && pBig.rad < 0.44;
  const p = pickBig ? pBig : pSmall;
  const isGap = p.edge < 0.08 || (!pickBig && p.rad > 0.46);

  // Shingle base in gaps, rounded top-lit cobbles elsewhere
  let lum: number;
  if (isGap) {
    lum = 62 + fine * 28 + macro * 14;
  } else {
    const dome = Math.max(0, 1 - p.rad * 1.65);
    lum = 104 + p.tone * 58 + dome * 28 + (fine - 0.5) * 18;
  }
  const warm = (p.tone - 0.48) * 14;
  const r = Math.max(40, Math.min(204, Math.round(lum + warm * 0.7)));
  const g = Math.max(42, Math.min(202, Math.round(lum + warm * 0.35)));
  const b = Math.max(44, Math.min(194, Math.round(lum - warm * 0.45)));
  return [r, g, b];
}

/** Samples a single pixel from a procedural ground preset (tileable over `size`). */
export function sampleGroundBiomePixel(
  biome: GroundBiomeId,
  x: number,
  y: number,
  size = 128,
  offsetX = 0,
  offsetY = 0,
): [number, number, number] {
  if (biome === 'snow') return sampleSnowPixel(x, y, size, offsetX, offsetY);
  if (biome === 'rock') return sampleRockSlabPixel(x, y, size, offsetX, offsetY);
  if (biome === 'gravel') return sampleCoastalGravelPixel(x, y, size, offsetX, offsetY);
  const p = GROUND_BIOME_PRESETS[biome];
  const wx = x + offsetX;
  const wy = y + offsetY;
  const n1 = tileableNoise2D((wx / size) * 6, (wy / size) * 6, 6, 6, p.seed);
  const n2 = tileableNoise2D((wx / size) * 16, (wy / size) * 16, 16, 16, p.seed + 17);
  const mix = n1 * 0.6 + n2 * 0.4;
  const sp = hash2D((wx | 0) >> 1, (wy | 0) >> 1, p.seed + 37) > p.speckleChance ? 22 : 0;
  const r = Math.max(0, Math.min(255, p.baseRgb[0] + (p.accentRgb[0] - p.baseRgb[0]) * mix + sp));
  const g = Math.max(0, Math.min(255, p.baseRgb[1] + (p.accentRgb[1] - p.baseRgb[1]) * mix + sp));
  const b = Math.max(0, Math.min(255, p.baseRgb[2] + (p.accentRgb[2] - p.baseRgb[2]) * mix + sp));
  return [r, g, b];
}

/** Fills an RGBA buffer using the exact procedural ground formula for the given biome. */
export function fillGroundBiomeBuffer(
  d: Uint8ClampedArray,
  size: number,
  biome: GroundBiomeId,
  offsetX = 0,
  offsetY = 0,
): void {
  if (biome === 'snow' || biome === 'rock' || biome === 'gravel') {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = (y * size + x) * 4;
        const [r, g, b] =
          biome === 'snow'
            ? sampleSnowPixel(x, y, size, offsetX, offsetY)
            : biome === 'rock'
              ? sampleRockSlabPixel(x, y, size, offsetX, offsetY)
              : sampleCoastalGravelPixel(x, y, size, offsetX, offsetY);
        d[idx] = r;
        d[idx + 1] = g;
        d[idx + 2] = b;
        d[idx + 3] = 255;
      }
    }
    return;
  }
  const p = GROUND_BIOME_PRESETS[biome];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const wx = x + offsetX;
      const wy = y + offsetY;
      const n1 = tileableNoise2D((wx / size) * 6, (wy / size) * 6, 6, 6, p.seed);
      const n2 = tileableNoise2D((wx / size) * 16, (wy / size) * 16, 16, 16, p.seed + 17);
      const mix = n1 * 0.6 + n2 * 0.4;
      const sp = hash2D((wx | 0) >> 1, (wy | 0) >> 1, p.seed + 37) > p.speckleChance ? 22 : 0;
      d[idx] = Math.max(0, Math.min(255, p.baseRgb[0] + (p.accentRgb[0] - p.baseRgb[0]) * mix + sp));
      d[idx + 1] = Math.max(0, Math.min(255, p.baseRgb[1] + (p.accentRgb[1] - p.baseRgb[1]) * mix + sp));
      d[idx + 2] = Math.max(0, Math.min(255, p.baseRgb[2] + (p.accentRgb[2] - p.baseRgb[2]) * mix + sp));
      d[idx + 3] = 255;
    }
  }
}
