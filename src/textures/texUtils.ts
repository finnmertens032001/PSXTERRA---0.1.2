/**
 * Shared procedural CanvasTexture utilities: NearestFilter, no mipmaps,
 * grime/rust/soot streaks, scratches, and corner/seam baked AO.
 */

import * as THREE from 'three';
import { hash2D, tileableNoise2D } from '../core/noise';
import { ditherBufferToPalette } from '../style/dither';
import type { RGB } from '../style/palettes';
import { generateAlphaPreservingMipChain, type AlphaMipOptions } from './mipmaps';

export function makeCanvas(w: number, h: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = false;
  return { canvas, ctx };
}

export const STANDARD_TEX_W = 64;
export const STANDARD_TEX_H = 96;
export const TREE_TEX_W = 128;
export const TREE_TEX_H = 256;
export const CLUMP_TEX_W = 256;
export const CLUMP_TEX_H = 128;
export const GROUND_TILE_SIZE = 128;

/**
 * Resamples a canvas to the target dimensions using strict nearest-neighbor sampling.
 * Preserves exact original RGB colors, palettes, brightness, contrast, and alpha cutoff
 * with zero interpolation blur.
 */
export function resampleCanvasNearest(
  src: HTMLCanvasElement,
  dstW = STANDARD_TEX_W,
  dstH = STANDARD_TEX_H,
): HTMLCanvasElement {
  if (src.width === dstW && src.height === dstH) return src;
  const { canvas: dst, ctx } = makeCanvas(dstW, dstH);
  const srcCtx = src.getContext('2d', { willReadFrequently: true })!;
  const sData = srcCtx.getImageData(0, 0, src.width, src.height).data;
  const dImg = ctx.createImageData(dstW, dstH);
  const dData = dImg.data;
  const sw = src.width;
  const sh = src.height;
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(sh - 1, Math.floor(((y + 0.5) * sh) / dstH));
    const sRow = sy * sw * 4;
    const dRow = y * dstW * 4;
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(sw - 1, Math.floor(((x + 0.5) * sw) / dstW));
      const si = sRow + sx * 4;
      const di = dRow + x * 4;
      dData[di] = sData[si];
      dData[di + 1] = sData[si + 1];
      dData[di + 2] = sData[si + 2];
      dData[di + 3] = sData[si + 3];
    }
  }
  ctx.putImageData(dImg, 0, 0);
  return dst;
}

/**
 * Fits a canvas into dstW x dstH using strict uniform scaling (zero squashing or stretching),
 * nearest-neighbor sampling, optional 1-bit alpha cutoff (sharp edges, zero halos),
 * and transparent padding. Bottom-aligns by default so tree trunks stay grounded.
 */
export function fitCanvasPreserveAspect(
  src: HTMLCanvasElement,
  dstW: number,
  dstH: number,
  opts?: { alphaCut?: boolean; align?: 'bottom' | 'center' },
): HTMLCanvasElement {
  const sw = src.width;
  const sh = src.height;
  if (sw === dstW && sh === dstH) return src;
  const scale = Math.min(dstW / Math.max(1, sw), dstH / Math.max(1, sh));
  const drawW = Math.max(1, Math.min(dstW, Math.round(sw * scale)));
  const drawH = Math.max(1, Math.min(dstH, Math.round(sh * scale)));
  const offX = Math.floor((dstW - drawW) * 0.5);
  const offY = opts?.align === 'center' ? Math.floor((dstH - drawH) * 0.5) : dstH - drawH;

  const { canvas: dst, ctx } = makeCanvas(dstW, dstH);
  const srcCtx = src.getContext('2d', { willReadFrequently: true })!;
  const sData = srcCtx.getImageData(0, 0, sw, sh).data;
  const dImg = ctx.createImageData(dstW, dstH);
  const dData = dImg.data;
  const alphaCut = opts?.alphaCut ?? false;

  for (let y = 0; y < drawH; y++) {
    const sy = Math.min(sh - 1, Math.floor(((y + 0.5) * sh) / drawH));
    const sRow = sy * sw * 4;
    const dRow = (offY + y) * dstW * 4;
    for (let x = 0; x < drawW; x++) {
      const sx = Math.min(sw - 1, Math.floor(((x + 0.5) * sw) / drawW));
      const si = sRow + sx * 4;
      const di = dRow + (offX + x) * 4;
      const a = sData[si + 3];
      if (alphaCut) {
        if (a < 128) continue;
        dData[di] = sData[si];
        dData[di + 1] = sData[si + 1];
        dData[di + 2] = sData[si + 2];
        dData[di + 3] = 255;
      } else {
        dData[di] = sData[si];
        dData[di + 1] = sData[si + 1];
        dData[di + 2] = sData[si + 2];
        dData[di + 3] = a;
      }
    }
  }
  ctx.putImageData(dImg, 0, 0);
  return dst;
}

/**
 * Standardizes each cell of a horizontal spritesheet/tile strip to cellW x cellH (64x96)
 * using strict nearest-neighbor sampling while preserving cell boundaries and UVs.
 */
export function resampleHorizontalStripNearest(
  src: HTMLCanvasElement,
  cells: number,
  cellW = STANDARD_TEX_W,
  cellH = STANDARD_TEX_H,
): HTMLCanvasElement {
  const dstW = cells * cellW;
  const dstH = cellH;
  if (src.width === dstW && src.height === dstH) return src;
  const { canvas: dst, ctx } = makeCanvas(dstW, dstH);
  const srcCtx = src.getContext('2d', { willReadFrequently: true })!;
  const sData = srcCtx.getImageData(0, 0, src.width, src.height).data;
  const dImg = ctx.createImageData(dstW, dstH);
  const dData = dImg.data;
  const sw = src.width;
  const sh = src.height;
  const srcCellW = sw / cells;
  for (let c = 0; c < cells; c++) {
    const scx0 = c * srcCellW;
    const dcx0 = c * cellW;
    for (let y = 0; y < dstH; y++) {
      const sy = Math.min(sh - 1, Math.floor(((y + 0.5) * sh) / dstH));
      for (let x = 0; x < cellW; x++) {
        const sx = Math.min(sw - 1, Math.floor(scx0 + ((x + 0.5) * srcCellW) / cellW));
        const si = (sy * sw + sx) * 4;
        const di = (y * dstW + (dcx0 + x)) * 4;
        dData[di] = sData[si];
        dData[di + 1] = sData[si + 1];
        dData[di + 2] = sData[si + 2];
        dData[di + 3] = sData[si + 3];
      }
    }
  }
  ctx.putImageData(dImg, 0, 0);
  return dst;
}

export function makeNearestTexture(
  canvas: HTMLCanvasElement,
  repeat = true,
  isColor = true,
  opts?: { keepSize?: boolean },
): THREE.CanvasTexture {
  const finalCanvas = opts?.keepSize ? canvas : resampleCanvasNearest(canvas, STANDARD_TEX_W, STANDARD_TEX_H);
  const tex = new THREE.CanvasTexture(finalCanvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds a WebGL2 DataTexture carrying custom alpha-coverage-preserving, bleed-free mipmaps.
 * Keeps crisp NearestFilter up close and smooth NearestMipmapLinearFilter when minified.
 * Vertically flips rows in JS so flipY=false matches CanvasTexture UV conventions identically.
 */
export function makeMipmappedTextureFromRgba(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  options: AlphaMipOptions & { repeat?: boolean; isColor?: boolean } = {},
): THREE.DataTexture {
  const chain = generateAlphaPreservingMipChain(rgba, width, height, {
    flipY: true,
    ...options,
  });
  const base = chain[0];
  const tex = new THREE.DataTexture(base.data, base.width, base.height, THREE.RGBAFormat);
  tex.mipmaps = chain.map((lvl) => ({ data: lvl.data, width: lvl.width, height: lvl.height }));
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestMipmapLinearFilter;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.unpackAlignment = 1;
  const repeat = options.repeat ?? false;
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.colorSpace = (options.isColor ?? true) ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function makeMipmappedTextureFromCanvas(
  canvas: HTMLCanvasElement,
  options: AlphaMipOptions & { repeat?: boolean; isColor?: boolean } = {},
): THREE.DataTexture {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return makeMipmappedTextureFromRgba(img.data, canvas.width, canvas.height, options);
}

/** Stamps baked-looking grime speckles, soot drips, and faint streaks across an RGBA buffer. */
export function applyGrime(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  seed: number,
  strength = 0.25,
): void {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const n1 = tileableNoise2D((x / w) * 8, (y / h) * 8, 8, 8, seed);
      const n2 = tileableNoise2D((x / w) * 16, (y / h) * 4, 16, 4, seed + 55); // vertical drip
      const speck = (hash2D(x, y, seed + 99) - 0.5) * 28;
      const drip = n2 > 0.72 ? -(n2 - 0.72) * 140 : 0;
      const mod = ((n1 - 0.5) * 85 + speck + drip) * strength;
      data[idx] = Math.max(0, Math.min(255, data[idx] + mod));
      data[idx + 1] = Math.max(0, Math.min(255, data[idx + 1] + mod * 0.96));
      data[idx + 2] = Math.max(0, Math.min(255, data[idx + 2] + mod * 0.88));
    }
  }
}

/** Darkens border pixels to emulate baked PS1 corner/seam ambient occlusion. */
export function applySeamAO(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  borderPx = 6,
  darkness = 0.45,
): void {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = Math.min(x, w - 1 - x);
      const dy = Math.min(y, h - 1 - y);
      const d = Math.min(dx, dy);
      if (d < borderPx) {
        const factor = 1 - (1 - d / borderPx) * darkness;
        const idx = (y * w + x) * 4;
        data[idx] *= factor;
        data[idx + 1] *= factor;
        data[idx + 2] *= factor;
      }
    }
  }
}

export function finalizePixelTexture(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  palette: ReadonlyArray<RGB>,
  ditherStrength: number,
  spread = 42,
  repeat = true,
  keepSize = false,
): THREE.CanvasTexture {
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  ditherBufferToPalette(img.data, canvas.width, canvas.height, palette, ditherStrength, spread);
  ctx.putImageData(img, 0, 0);
  return makeNearestTexture(canvas, repeat, true, keepSize ? { keepSize: true } : undefined);
}
