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
  grass: { baseRgb: [44, 62, 32], accentRgb: [88, 106, 52], seed: 11, speckleChance: 0.94 },
  dirt: { baseRgb: [58, 46, 32], accentRgb: [96, 78, 52], seed: 31, speckleChance: 0.9 },
  mud: { baseRgb: [108, 102, 90], accentRgb: [176, 170, 154], seed: 77, speckleChance: 0.88 },
  gravel: { baseRgb: [108, 110, 108], accentRgb: [176, 174, 166], seed: 103, speckleChance: 0.72, useStonePalette: true },
  snow: { baseRgb: [158, 172, 190], accentRgb: [200, 206, 212], seed: 137, speckleChance: 0.94, useStonePalette: true },
  rock: { baseRgb: [96, 98, 98], accentRgb: [168, 166, 158], seed: 163, speckleChance: 0.82, useStonePalette: true },
  sand: { baseRgb: [168, 158, 134], accentRgb: [208, 198, 172], seed: 191, speckleChance: 0.86 },
};

/**
 * Tileable earthy PS1 olive-sage meadow grass with organic turf mottling,
 * muted grass-blade grain, and sparse soft wildflower flecks (never neon lime).
 */
function sampleMeadowGrassPixel(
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

  // Organic tileable meadow swells (no straight periodic diagonal stripes)
  const warpA = (tileableNoise2D(u * 3, v * 3, 3, 3, 11) - 0.5) * 0.68;
  const warpB = (tileableNoise2D(u * 5 + 0.37, v * 5 + 0.61, 5, 5, 19) - 0.5) * 0.45;
  const swellA = tileableNoise2D(u * 4 + warpA * 0.4, v * 4 + warpB * 0.4, 4, 4, 37);
  const swellB = tileableNoise2D(u * 8 - warpB * 0.3, v * 8 + warpA * 0.3, 8, 8, 53);
  const macroWave = swellA * 0.64 + swellB * 0.36;

  // Crisp grass-blade grain & subtle warm moss/soil break-up
  const bladeCol = tileableNoise2D(u * 24, v * 12, 24, 12, 29);
  const bladeFine = hash2D(wx | 0, (wy | 0) >> 1, 47);
  const bladeTip = hash2D(wx | 0, wy | 0, 61);
  const clump = tileableNoise2D(u * 10, v * 10, 10, 10, 83);
  const soilMottle = tileableNoise2D(u * 7 + 0.19, v * 7 + 0.43, 7, 7, 127);

  // Earthy muted PS1 olive-sage shades matching the forest slope reference
  const raw = macroWave * 0.48 + clump * 0.22 + bladeCol * 0.16 + (bladeFine - 0.5) * 0.18;
  let r: number;
  let g: number;
  let b: number;
  if (raw < 0.26) {
    // Deep mossy shadow turf
    r = 38;
    g = 54;
    b = 28;
  } else if (raw < 0.45) {
    // Muted woodland meadow green
    r = 49;
    g = 68;
    b = 34;
  } else if (raw < 0.65) {
    // Natural earthy olive-sage grass
    r = 62;
    g = 82;
    b = 40;
  } else if (raw < 0.82) {
    // Soft sunlit sage-olive
    r = 76;
    g = 96;
    b = 46;
  } else {
    // Warm dry-olive crest tips
    r = 92;
    g = 110;
    b = 54;
  }

  // Subtle warm earthy humus/dry-blade patches so wide clearings never look like flat green paint
  if (soilMottle > 0.72) {
    const t = Math.min(0.45, (soilMottle - 0.72) * 1.6);
    r = r + (74 - r) * t;
    g = g + (68 - g) * t;
    b = b + (40 - b) * t;
  }

  // Slight organic per-pixel modulation so adjacent pixels feel woven like blades
  const grain = (bladeTip - 0.5) * 12;
  r += grain * 0.7;
  g += grain * 0.9;
  b += grain * 0.5;

  // Sparse muted off-white daisy / pale dew flecks along sunlit crests
  const fleck = hash2D(wx | 0, wy | 0, 97);
  if (fleck > 0.992 && raw > 0.60) {
    r = 180;
    g = 186;
    b = 158;
  } else if (fleck > 0.996 && raw > 0.36) {
    r = 166;
    g = 174;
    b = 148;
  }

  return [
    Math.max(24, Math.min(198, Math.round(r))),
    Math.max(36, Math.min(204, Math.round(g))),
    Math.max(18, Math.min(176, Math.round(b))),
  ];
}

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

/** Sun-bleached pale ivory/beige/buff PS1 beach sand with gentle wind/wave ripples and fine shell grit. */
function sampleSandyBeachPixel(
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

  const macro = tileableNoise2D(u * 4, v * 4, 4, 4, 191);
  const med = tileableNoise2D(u * 9 + 0.23, v * 9 + 0.41, 9, 9, 223);
  const warp = (tileableNoise2D(u * 3 + 0.61, v * 3 + 0.17, 3, 3, 241) - 0.5) * 1.15;
  const ripple = Math.sin((v * 11 + u * 2 + warp) * Math.PI * 2) * 0.5 + 0.5;
  const fine = hash2D(wx | 0, wy | 0, 263);
  const fleck = hash2D((wx | 0) >> 0, (wy | 0) >> 0, 281);

  const shadeT = Math.max(0, Math.min(1, macro * 0.46 + ripple * 0.28 + med * 0.26));
  let r = 166 + (206 - 166) * shadeT;
  let g = 158 + (196 - 158) * shadeT;
  let b = 136 + (170 - 136) * shadeT;

  // Crisp PS1 sand grain & subtle darker trough stipple
  const grain = (fine - 0.5) * 14;
  r += grain;
  g += grain * 0.96;
  b += grain * 0.86;

  // Tiny pale shell fragments & occasional muted ochre/grey sand pebbles
  if (fleck > 0.986) {
    r = 208;
    g = 202;
    b = 186;
  } else if (fleck < 0.022 && med < 0.65) {
    r -= 24;
    g -= 22;
    b -= 18;
  }

  return [
    Math.max(118, Math.min(210, Math.round(r))),
    Math.max(110, Math.min(204, Math.round(g))),
    Math.max(92, Math.min(182, Math.round(b))),
  ];
}

/** Tileable Voronoi-cracked pale-grey/taupe dried lakebed mudflat texture inspired by Tihany shores. */
function sampleCrackedMudPixel(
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

  const warpX = (tileableNoise2D(u * 4, v * 4, 4, 4, 521) - 0.5) * 0.12;
  const warpY = (tileableNoise2D(u * 4 + 0.43, v * 4 + 0.29, 4, 4, 547) - 0.5) * 0.12;
  const wu = (((u + warpX) % 1) + 1) % 1;
  const wv = (((v + warpY) % 1) + 1) % 1;

  // Polygonal dried mud-crack plates (7x7 tileable Voronoi)
  const cells = 7;
  const gx = wu * cells;
  const gy = wv * cells;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  let d1 = 99;
  let d2 = 99;
  let bestId = 0.5;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cx = (ix + ox + cells) % cells;
      const cy = (iy + oy + cells) % cells;
      const px = ix + ox + 0.16 + hash2D(cx, cy, 577) * 0.68;
      const py = iy + oy + 0.16 + hash2D(cx, cy, 599) * 0.68;
      const d = Math.hypot(gx - px, gy - py);
      if (d < d1) {
        d2 = d1;
        d1 = d;
        bestId = hash2D(cx, cy, 619);
      } else if (d < d2) {
        d2 = d;
      }
    }
  }

  const edgeDist = d2 - d1;
  const isCrack = edgeDist < 0.068;
  const isCurledRim = !isCrack && edgeDist < 0.145;
  const macro = tileableNoise2D(u * 5, v * 5, 5, 5, 77);
  const grit = tileableNoise2D(u * 18, v * 18, 18, 18, 97);
  const speck = (hash2D(wx | 0, wy | 0, 643) - 0.5) * 16;

  // Chalky sun-baked grey-taupe/ochre plates with dark silt crevices and curled pale rims
  let lum = 140 + (bestId - 0.5) * 28 + (macro - 0.5) * 24 + (grit - 0.5) * 18 + speck;
  if (isCrack) {
    lum = 66 + grit * 26;
  } else if (isCurledRim) {
    lum += 16;
  }

  const warm = (bestId - 0.45) * 8 + (macro - 0.5) * 6;
  const r = Math.max(54, Math.min(198, Math.round(lum + warm * 0.65)));
  const g = Math.max(52, Math.min(192, Math.round(lum + warm * 0.35)));
  const b = Math.max(46, Math.min(176, Math.round(lum - warm * 0.55)));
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
  if (biome === 'grass') return sampleMeadowGrassPixel(x, y, size, offsetX, offsetY);
  if (biome === 'snow') return sampleSnowPixel(x, y, size, offsetX, offsetY);
  if (biome === 'rock') return sampleRockSlabPixel(x, y, size, offsetX, offsetY);
  if (biome === 'gravel') return sampleCoastalGravelPixel(x, y, size, offsetX, offsetY);
  if (biome === 'sand') return sampleSandyBeachPixel(x, y, size, offsetX, offsetY);
  if (biome === 'mud') return sampleCrackedMudPixel(x, y, size, offsetX, offsetY);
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
  if (
    biome === 'grass' ||
    biome === 'snow' ||
    biome === 'rock' ||
    biome === 'gravel' ||
    biome === 'sand' ||
    biome === 'mud'
  ) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = (y * size + x) * 4;
        const [r, g, b] =
          biome === 'grass'
            ? sampleMeadowGrassPixel(x, y, size, offsetX, offsetY)
            : biome === 'snow'
              ? sampleSnowPixel(x, y, size, offsetX, offsetY)
              : biome === 'rock'
                ? sampleRockSlabPixel(x, y, size, offsetX, offsetY)
                : biome === 'gravel'
                  ? sampleCoastalGravelPixel(x, y, size, offsetX, offsetY)
                  : biome === 'sand'
                    ? sampleSandyBeachPixel(x, y, size, offsetX, offsetY)
                    : sampleCrackedMudPixel(x, y, size, offsetX, offsetY);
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
