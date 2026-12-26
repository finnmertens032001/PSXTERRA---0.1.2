/**
 * Authentic late-1990s / early-2000s PS1/PS2 crossed-plane tree textures
 * for regional ecological species (Max Payne / MU Online S2-S5 / MediEvil aesthetic).
 *
 * Authored via 4x supersampled canvas painting (256x384) and crisp nearest-cut
 * downscaling directly to native 64x96 pixels (STANDARD_TEX_W x STANDARD_TEX_H)
 * matching the feathery needle-spray and furrowed-bark detail of the classic
 * conifer/pine sprites. Zero 32x32 upscaling blocks, strict 1-bit alpha cutoff
 * (0 or 255), zero detached islands, NearestFilter.
 *
 * Species:
 *  - Western hemlock   (Tsuga heterophylla)   : slender tapered pyramid, nodding top leader, feathery dark teal-green boughs
 *  - Douglas-fir       (Pseudotsuga menziesii): towering massive tiered cone over thick furrowed reddish-brown trunk
 *  - Sitka spruce      (Picea sitchensis)     : broad-based bristly blue-green conifer with sweeping upturned lower skirts
 *  - Western redcedar  (Thuja plicata)        : flared fluted cinnamon buttress trunk + draping vertical bronze-olive curtains
 *  - Red alder         (Alnus rubra)          : pale grey-mottled slender forked trunk + airy lobed earthy olive-green crown
 *  - Siberian spruce   (Picea obovata)        : ultra-narrow snow-shedding needle spire packed with steep drooping whorls
 */

import * as THREE from 'three';
import { hash1D, hash2D } from '../core/noise';
import { ditherBufferToPalette } from '../style/dither';
import type { RGB } from '../style/palettes';
import { makeCanvas, makeNearestTexture, TREE_TEX_H, TREE_TEX_W } from './texUtils';

const OUT_W = TREE_TEX_W; // 128
const OUT_H = TREE_TEX_H; // 256
const SS = 4; // 4x supersampled authoring canvas (512x1024) -> crisp native 128x256 texels

const SNOW_PALETTE: ReadonlyArray<RGB> = [
  [104, 116, 128],
  [136, 148, 160],
  [168, 178, 188],
  [188, 196, 204],
];

const HEMLOCK_FOLIAGE: ReadonlyArray<RGB> = [
  [16, 25, 16],
  [22, 36, 23],
  [30, 48, 29],
  [39, 58, 35],
  [48, 69, 41],
  [58, 79, 46],
];
const HEMLOCK_BARK: ReadonlyArray<RGB> = [
  [30, 22, 18],
  [46, 35, 27],
  [62, 48, 36],
  [76, 60, 46],
];

const DOUGLAS_FOLIAGE: ReadonlyArray<RGB> = [
  [18, 26, 13],
  [26, 39, 19],
  [36, 52, 24],
  [46, 65, 30],
  [58, 77, 36],
  [68, 86, 40],
];
const DOUGLAS_BARK: ReadonlyArray<RGB> = [
  [34, 20, 14],
  [54, 30, 19],
  [74, 42, 25],
  [92, 54, 32],
];

const SITKA_FOLIAGE: ReadonlyArray<RGB> = [
  [15, 27, 23],
  [22, 40, 33],
  [31, 53, 44],
  [41, 67, 54],
  [52, 79, 63],
  [62, 90, 72],
];
const SITKA_BARK: ReadonlyArray<RGB> = [
  [32, 28, 24],
  [48, 42, 36],
  [66, 57, 49],
  [82, 72, 62],
];

const REDCEDAR_FOLIAGE: ReadonlyArray<RGB> = [
  [19, 27, 14],
  [29, 42, 20],
  [40, 56, 26],
  [52, 68, 31],
  [64, 78, 36],
  [76, 88, 42],
];
const REDCEDAR_BARK: ReadonlyArray<RGB> = [
  [42, 22, 14],
  [66, 35, 21],
  [88, 48, 28],
  [108, 60, 34],
];

const ALDER_FOLIAGE: ReadonlyArray<RGB> = [
  [22, 34, 16],
  [32, 48, 22],
  [44, 64, 28],
  [56, 78, 34],
  [68, 90, 40],
  [80, 99, 46],
];
const ALDER_BARK: ReadonlyArray<RGB> = [
  [62, 60, 54],
  [84, 82, 74],
  [106, 104, 94],
  [126, 122, 112],
];

const SIBERIAN_FOLIAGE: ReadonlyArray<RGB> = [
  [14, 24, 20],
  [20, 37, 30],
  [27, 49, 40],
  [36, 61, 49],
  [46, 73, 58],
  [56, 84, 67],
];
const SIBERIAN_BARK: ReadonlyArray<RGB> = [
  [28, 22, 18],
  [44, 34, 28],
  [60, 46, 38],
  [74, 58, 46],
];

function rgbStr(c: RGB): string {
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function pickFrom(palette: ReadonlyArray<RGB>, t: number): RGB {
  const idx = Math.max(0, Math.min(palette.length - 1, Math.floor(t * palette.length)));
  return palette[idx];
}

/** Paints organic vertical furrowed bark directly at 4x canvas scale (1 crisp final pixel = 4 hi-res units). */
function paintBarkTrunk(
  ctx: CanvasRenderingContext2D,
  cxBase: number,
  yTop: number,
  yBot: number,
  hwTop: number,
  hwBot: number,
  barkPalette: ReadonlyArray<RGB>,
  seed: number,
  opts?: { flarePx?: number; swayAmp?: number; mossBase?: number; fluted?: boolean },
): void {
  const step = SS;
  const flare = opts?.flarePx ?? 0;
  const swayAmp = opts?.swayAmp ?? 0;
  const mossBase = opts?.mossBase ?? 0;
  const fluted = opts?.fluted ?? false;
  const yStart = Math.max(0, Math.floor(yTop / step) * step);
  const yEnd = Math.ceil(yBot / step) * step;
  const hSpan = Math.max(step, yBot - yTop);

  for (let py = yStart; py < yEnd; py += step) {
    const t = Math.max(0, Math.min(1, (py + step * 0.5 - yTop) / hSpan));
    const rootFlare = flare > 0 ? Math.pow(Math.max(0, (t - 0.72) / 0.28), 1.8) * flare : 0;
    const hw = hwTop + (hwBot - hwTop) * t + rootFlare;
    const cx = cxBase + (swayAmp !== 0 ? Math.sin(t * Math.PI * 1.4 + seed) * swayAmp : 0);
    const xStart = Math.floor((cx - hw) / step) * step;
    const xEnd = Math.ceil((cx + hw) / step) * step;
    const gy = Math.floor(py / (step * 2));

    for (let px = xStart; px <= xEnd; px += step) {
      const u = (px - cx) / Math.max(step, hw);
      const gx = Math.floor(px / step);
      const ridgeWave = fluted
        ? Math.sin(u * Math.PI * 3.0) * 0.34
        : Math.sin(u * Math.PI * 2.2 + hash2D(gx, gy, seed) * 1.1) * 0.24;
      const light = (1.0 - (u + 1) * 0.5) * 0.38 + ridgeWave + (hash2D(gx, gy, seed + 17) - 0.5) * 0.28;
      if (mossBase > 0 && t > 0.78 && hash2D(gx, Math.floor(py / step), seed + 53) < mossBase * (t - 0.78) * 4.5) {
        ctx.fillStyle = u < 0 ? 'rgb(44,58,28)' : 'rgb(30,42,20)';
      } else {
        const col = pickFrom(barkPalette, light + 0.34);
        ctx.fillStyle = rgbStr(col);
      }
      ctx.fillRect(px, py, step, step);
    }
  }
}

/** Removes floating disconnected alpha specks after downscaling to native 64x96. */
function removeFloatingIslands(data: Uint8ClampedArray, w: number, h: number): void {
  const visited = new Uint8Array(w * h);
  const stack: number[] = [];
  for (let y = h - 3; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (data[i * 4 + 3] >= 128) {
        visited[i] = 1;
        stack.push(i);
      }
    }
  }
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const cx = cur % w;
    const cy = Math.floor(cur / w);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
        const ni = ny * w + nx;
        if (!visited[ni] && data[ni * 4 + 3] >= 128) {
          visited[ni] = 1;
          stack.push(ni);
        }
      }
    }
  }
  for (let i = 0; i < w * h; i++) {
    if (!visited[i]) {
      data[i * 4] = 0;
      data[i * 4 + 1] = 0;
      data[i * 4 + 2] = 0;
      data[i * 4 + 3] = 0;
    } else {
      data[i * 4 + 3] = 255;
    }
  }
}

/**
 * Downscales a 4x supersampled authoring canvas directly to native 64x96 with crisp
 * 1-bit alpha cutoff, preserved bark tones, optional snow protection, and PS1 palette dithering.
 */
function finalize64x96(
  hi: HTMLCanvasElement,
  foliagePalette: ReadonlyArray<RGB>,
  barkPalette: ReadonlyArray<RGB>,
  barkSnap: Uint8ClampedArray | null,
  snowy: boolean,
): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(OUT_W, OUT_H);
  const src = hi.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, hi.width, hi.height).data;
  const img = ctx.createImageData(OUT_W, OUT_H);
  const dst = img.data;
  const woodMask = new Uint8Array(OUT_W * OUT_H);
  const woodSnap = new Uint8ClampedArray(dst.length);
  const snowMask = snowy ? new Uint8Array(OUT_W * OUT_H) : null;
  const snowSnap = snowy ? new Uint8ClampedArray(dst.length) : null;

  const fullPalette = snowy ? [...foliagePalette, ...SNOW_PALETTE] : foliagePalette;

  for (let y = 0; y < OUT_H; y++) {
    const sy = Math.min(hi.height - 1, Math.floor((y + 0.5) * SS));
    for (let x = 0; x < OUT_W; x++) {
      const sx = Math.min(hi.width - 1, Math.floor((x + 0.5) * SS));
      const si = (sy * hi.width + sx) * 4;
      const p = y * OUT_W + x;
      const di = p * 4;
      const r = src[si];
      const g = src[si + 1];
      const b = src[si + 2];
      const a = src[si + 3] >= 128 ? 255 : 0;
      dst[di] = r;
      dst[di + 1] = g;
      dst[di + 2] = b;
      dst[di + 3] = a;
      if (a > 0 && barkSnap !== null && barkSnap[si + 3] >= 128) {
        if (
          Math.abs(r - barkSnap[si]) <= 3 &&
          Math.abs(g - barkSnap[si + 1]) <= 3 &&
          Math.abs(b - barkSnap[si + 2]) <= 3
        ) {
          woodMask[p] = 1;
          woodSnap[di] = r;
          woodSnap[di + 1] = g;
          woodSnap[di + 2] = b;
          woodSnap[di + 3] = 255;
        }
      }
      if (snowMask && snowSnap && a > 0 && r >= 98 && g >= 110 && b >= 120) {
        snowMask[p] = 1;
        snowSnap[di] = r;
        snowSnap[di + 1] = g;
        snowSnap[di + 2] = b;
        snowSnap[di + 3] = 255;
      }
    }
  }

  ditherBufferToPalette(dst, OUT_W, OUT_H, fullPalette, 0.24, 18);
  ditherBufferToPalette(woodSnap, OUT_W, OUT_H, barkPalette, 0.14, 14);
  if (snowMask && snowSnap) {
    ditherBufferToPalette(snowSnap, OUT_W, OUT_H, SNOW_PALETTE, 0.14, 12);
  }

  for (let p = 0; p < OUT_W * OUT_H; p++) {
    const di = p * 4;
    if (woodMask[p]) {
      dst[di] = woodSnap[di];
      dst[di + 1] = woodSnap[di + 1];
      dst[di + 2] = woodSnap[di + 2];
    } else if (snowMask && snowSnap && snowMask[p]) {
      dst[di] = snowSnap[di];
      dst[di + 1] = snowSnap[di + 1];
      dst[di + 2] = snowSnap[di + 2];
    }
  }

  removeFloatingIslands(dst, OUT_W, OUT_H);
  ctx.putImageData(img, 0, 0);
  return makeNearestTexture(canvas, false, true, { keepSize: true });
}

function snapCanvas(hi: HTMLCanvasElement): Uint8ClampedArray {
  return hi.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, hi.width, hi.height).data.slice();
}

/** Reference scale factors mapping original 256x384 (64x96 @ 4x) pixel sizes cleanly to OUT_W*SS x OUT_H*SS. */
const SX = (OUT_W * SS) / 256; // 2.0
const SY = (OUT_H * SS) / 384; // 2.6667

/**
 * Paints feathery PS1 needle bough sprays matching the classic conifer reference quality.
 * Uses ragged dark inner needle tufts (never a flat solid triangle wedge) so zero
 * straight geometric edges can peek past the branch silhouette.
 */
function paintFeatheryTier(
  ctx: CanvasRenderingContext2D,
  cx: number,
  yBase: number,
  halfSpan: number,
  tierHeight: number,
  droop: number,
  branches: number,
  palette: ReadonlyArray<RGB>,
  seed: number,
  snowy: boolean,
  snowAmt: number,
  innerFillAlpha = 1.0,
): void {
  // Compact ragged inner shadow tufts tying branch clusters cleanly to the trunk (no solid triangle edge)
  if (innerFillAlpha > 0) {
    const innerReach = halfSpan * 0.46 * innerFillAlpha;
    const coreCount = 7;
    ctx.fillStyle = rgbStr(palette[0]);
    for (let i = 0; i < coreCount; i++) {
      const f = (i / (coreCount - 1)) * 2 - 1;
      const ri = hash1D(seed + i * 23, 1403);
      const ix = cx + f * innerReach * (0.55 + ri * 0.45);
      const iy = yBase + Math.abs(f) * droop * 0.30 + (ri - 0.35) * tierHeight * 0.38;
      ctx.beginPath();
      ctx.moveTo(cx, yBase - tierHeight * (0.55 + ri * 0.25));
      ctx.lineTo(ix + (ri - 0.5) * 14 * SX, iy + tierHeight * 0.32);
      ctx.lineTo(ix - (f < 0 ? -1 : 1) * 10 * SX, iy - tierHeight * 0.08);
      ctx.closePath();
      ctx.fill();
    }
  }

  for (let b = 0; b < branches; b++) {
    const bf = b / Math.max(1, branches - 1);
    const side = bf * 2 - 1;
    const r1 = hash1D(seed + b * 17, 1409);
    const r2 = hash1D(seed + b * 31, 1423);
    const r3 = hash1D(seed + b * 47, 1439);
    const spanF = Math.abs(side);
    const bx = cx + side * halfSpan * (0.14 + r1 * 0.88);
    const by = yBase + droop * spanF * spanF + (r2 - 0.35) * tierHeight * 0.42;

    // Upper-left hemisphere receives subtle sunlight; underside stays dark core
    const lightBias = side < 0 ? 0.16 : -0.08;
    const shade = Math.max(0, Math.min(0.99, 0.38 + (1 - spanF * 0.22) * 0.22 + lightBias + (r3 - 0.5) * 0.44));
    const col = pickFrom(palette, shade);

    // Tapered triangular needle bough fan scaled cleanly for 128x256 output
    ctx.fillStyle = rgbStr(col);
    ctx.beginPath();
    ctx.moveTo(cx + side * halfSpan * 0.04, yBase - tierHeight * (0.48 + r2 * 0.28));
    ctx.lineTo(bx + (r1 - 0.5) * 14 * SX, by + (11 + r3 * 9) * SY);
    ctx.lineTo(bx - side * (12 + r2 * 8) * SX, by + (-2 + r1 * 6) * SY);
    ctx.closePath();
    ctx.fill();

    // Fine feathery needle tip flicks breaking up every outer silhouette edge
    ctx.strokeStyle = rgbStr(col);
    ctx.lineWidth = SS * 1.1;
    for (let k = 0; k < 4; k++) {
      const kr = hash1D(seed + b * 59 + k * 13, 1451);
      const tipX = bx + ((kr - 0.5) * 16 + side * 4) * SX;
      const tipY = by + (droop >= 0 ? 6 + kr * 11 : -4 + kr * 7) * SY;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(tipX, tipY);
      ctx.stroke();
    }

    // Organic winter snow cap resting strictly on top ridges of boughs
    if (snowy && r3 < snowAmt && spanF > 0.06) {
      const sc = pickFrom(SNOW_PALETTE, side < 0 ? 0.85 : 0.48);
      ctx.strokeStyle = rgbStr(sc);
      ctx.lineWidth = SS * 1.6;
      ctx.beginPath();
      ctx.moveTo(cx + side * halfSpan * 0.14, yBase - tierHeight * 0.28);
      ctx.lineTo(bx, by - 2 * SY);
      ctx.stroke();
    }
  }
}

/** Western hemlock: slender graceful pyramid, signature nodding leader, feathery dark teal-green boughs. */
function buildWesternHemlock(snowy: boolean): THREE.CanvasTexture {
  const { canvas: hi, ctx } = makeCanvas(OUT_W * SS, OUT_H * SS);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  paintBarkTrunk(ctx, cx, h * 0.14, h, 4 * SX, 10 * SX, HEMLOCK_BARK, 4111, { flarePx: 5 * SX, mossBase: 0.22 });
  const barkSnap = snapCanvas(hi);

  // Signature nodding/drooping top leader tip gently curving right
  ctx.strokeStyle = rgbStr(snowy ? SNOW_PALETTE[2] : HEMLOCK_FOLIAGE[3]);
  ctx.lineWidth = SS * 1.8;
  ctx.beginPath();
  ctx.moveTo(cx, h * 0.12);
  ctx.quadraticCurveTo(cx + 2 * SX, h * 0.03, cx + 18 * SX, h * 0.055);
  ctx.stroke();
  ctx.strokeStyle = rgbStr(HEMLOCK_FOLIAGE[2]);
  ctx.lineWidth = SS * 1.2;
  ctx.beginPath();
  ctx.moveTo(cx + 12 * SX, h * 0.048);
  ctx.lineTo(cx + 20 * SX, h * 0.085);
  ctx.stroke();

  const tiers = 15;
  for (let t = 0; t < tiers; t++) {
    const frac = t / (tiers - 1);
    const yBase = h * (0.10 + frac * 0.78);
    const halfSpan = w * (0.09 + Math.pow(frac, 0.85) * 0.36);
    const ox = (hash1D(t * 23, 4127) - 0.5) * 8 * SX;
    paintFeatheryTier(
      ctx,
      cx + ox,
      yBase,
      halfSpan,
      (19 + frac * 12) * SY,
      (9 + frac * 16) * SY,
      18 + Math.floor(frac * 20),
      HEMLOCK_FOLIAGE,
      4153 + t * 71,
      snowy,
      snowy ? 0.56 : 0,
      0.72,
    );
  }
  return finalize64x96(hi, HEMLOCK_FOLIAGE, HEMLOCK_BARK, barkSnap, snowy);
}

/** Douglas-fir: towering massive tiered conifer over thick furrowed reddish-brown trunk. */
function buildDouglasFir(snowy: boolean): THREE.CanvasTexture {
  const { canvas: hi, ctx } = makeCanvas(OUT_W * SS, OUT_H * SS);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  // Exposed thick furrowed reddish-brown trunk along lower ~28%
  paintBarkTrunk(ctx, cx, h * 0.12, h, 6 * SX, 13 * SX, DOUGLAS_BARK, 4211, { flarePx: 7 * SX, mossBase: 0.12 });
  const barkSnap = snapCanvas(hi);

  // Tapered tip spire
  ctx.fillStyle = rgbStr(snowy ? SNOW_PALETTE[2] : DOUGLAS_FOLIAGE[3]);
  ctx.beginPath();
  ctx.moveTo(cx, h * 0.015);
  ctx.lineTo(cx - 8 * SX, h * 0.11);
  ctx.lineTo(cx + 8 * SX, h * 0.11);
  ctx.closePath();
  ctx.fill();

  const tiers = 12;
  for (let t = 0; t < tiers; t++) {
    const frac = t / (tiers - 1);
    const yBase = h * (0.09 + frac * 0.62); // stops around 71% height so thick furrowed trunk shows!
    const halfSpan = w * (0.10 + Math.pow(frac, 0.78) * 0.34);
    const ox = (hash1D(t * 29, 4229) - 0.5) * 10 * SX;
    paintFeatheryTier(
      ctx,
      cx + ox,
      yBase,
      halfSpan,
      (22 + frac * 12) * SY,
      (6 + frac * 10) * SY,
      20 + Math.floor(frac * 20),
      DOUGLAS_FOLIAGE,
      4253 + t * 83,
      snowy,
      snowy ? 0.60 : 0,
      0.66,
    );
  }
  return finalize64x96(hi, DOUGLAS_FOLIAGE, DOUGLAS_BARK, barkSnap, snowy);
}

/** Sitka spruce: broad-based bristly blue-green conifer with sweeping upturned lower skirts. */
function buildSitkaSpruce(snowy: boolean): THREE.CanvasTexture {
  const { canvas: hi, ctx } = makeCanvas(OUT_W * SS, OUT_H * SS);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  paintBarkTrunk(ctx, cx, h * 0.09, h, 5 * SX, 12 * SX, SITKA_BARK, 4313, { flarePx: 8 * SX, mossBase: 0.25 });
  const barkSnap = snapCanvas(hi);

  const tiers = 14;
  for (let t = 0; t < tiers; t++) {
    const frac = t / (tiers - 1);
    const yBase = h * (0.07 + frac * 0.80);
    const halfSpan = w * (0.07 + Math.pow(frac, 0.88) * 0.42);
    // Lower skirts curl gently upward like coastal Sitka spruce
    const droop = (frac < 0.52 ? 8 - frac * 12 : -4 - (frac - 0.52) * 14) * SY;
    const ox = (hash1D(t * 19, 4337) - 0.5) * 7 * SX;
    paintFeatheryTier(
      ctx,
      cx + ox,
      yBase,
      halfSpan,
      (21 + frac * 14) * SY,
      droop,
      20 + Math.floor(frac * 22),
      SITKA_FOLIAGE,
      4363 + t * 67,
      snowy,
      snowy ? 0.58 : 0,
      0.76,
    );
  }
  return finalize64x96(hi, SITKA_FOLIAGE, SITKA_BARK, barkSnap, snowy);
}

/** Western redcedar: flared fluted cinnamon buttress trunk + draping vertical bronze-olive curtains. */
function buildWesternRedcedar(snowy: boolean): THREE.CanvasTexture {
  const { canvas: hi, ctx } = makeCanvas(OUT_W * SS, OUT_H * SS);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  paintBarkTrunk(ctx, cx, h * 0.14, h, 6 * SX, 15 * SX, REDCEDAR_BARK, 4417, {
    flarePx: 12 * SX,
    fluted: true,
    mossBase: 0.20,
  });
  const barkSnap = snapCanvas(hi);

  // Layered outward sweeping arms with deep interior shadow drapes + vertical drooping scale-leaf curtains
  // (no solid smooth quadratic cone backdrop!)
  const tiers = 14;
  for (let t = 0; t < tiers; t++) {
    const frac = t / (tiers - 1);
    const yBase = h * (0.06 + frac * 0.60);
    const halfSpan = w * (0.08 + Math.sin(Math.pow(frac, 0.72) * Math.PI * 0.78) * 0.34);

    // Dark interior shadow drapes anchored close to the trunk so core reads lush with zero smooth cone edges
    const innerStrands = 9 + Math.floor(frac * 10);
    ctx.fillStyle = rgbStr(REDCEDAR_FOLIAGE[0]);
    for (let s = 0; s < innerStrands; s++) {
      const sf = s / Math.max(1, innerStrands - 1);
      const side = sf * 2 - 1;
      const ri = hash1D(4423 + t * 41 + s * 13, 1463);
      const sx = cx + side * halfSpan * (0.04 + ri * 0.62);
      const syTop = yBase - 6 * SY + Math.abs(side) * 4 * SY;
      const dropLen = (24 + ri * 28) * SY;
      ctx.beginPath();
      ctx.moveTo(sx - 8 * SX, syTop);
      ctx.lineTo(sx + 8 * SX, syTop);
      ctx.lineTo(sx + (ri - 0.5) * 9 * SX, syTop + dropLen);
      ctx.closePath();
      ctx.fill();
    }

    const strands = 16 + Math.floor(frac * 18);
    for (let s = 0; s < strands; s++) {
      const sf = s / Math.max(1, strands - 1);
      const side = sf * 2 - 1;
      const r1 = hash1D(4441 + t * 53 + s * 17, 1471);
      const r2 = hash1D(4441 + t * 29 + s * 31, 1483);
      const sx = cx + side * halfSpan * (0.06 + r1 * 0.96);
      const syTop = yBase + Math.abs(side) * 6 * SY + (r2 - 0.5) * 14 * SY;
      const dropLen = (20 + r2 * 30 + (1 - Math.abs(side) * 0.3) * 12) * SY;
      const col = pickFrom(REDCEDAR_FOLIAGE, (side < 0 ? 0.58 : 0.38) + (r1 - 0.5) * 0.42);

      // Feathery scalloped vertical drape scaled cleanly for 128x256
      ctx.fillStyle = rgbStr(col);
      ctx.beginPath();
      ctx.moveTo(sx - 6.5 * SX, syTop);
      ctx.lineTo(sx + 6.5 * SX, syTop);
      ctx.lineTo(sx + (r2 - 0.5) * 8 * SX, syTop + dropLen);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = rgbStr(pickFrom(REDCEDAR_FOLIAGE, 0.28 + r1 * 0.45));
      ctx.lineWidth = SS * 1.1;
      ctx.beginPath();
      ctx.moveTo(sx, syTop + 5 * SY);
      ctx.lineTo(sx + (r1 - 0.5) * 10 * SX, syTop + dropLen + 7 * SY);
      ctx.stroke();

      // Secondary hanging frond wisps along outer curtains
      if (Math.abs(side) > 0.35 || r2 > 0.55) {
        ctx.beginPath();
        ctx.moveTo(sx + side * 3 * SX, syTop + dropLen * 0.4);
        ctx.lineTo(sx + side * (7 + r1 * 7) * SX, syTop + dropLen + (4 + r2 * 8) * SY);
        ctx.stroke();
      }

      if (snowy && r1 < 0.54) {
        ctx.strokeStyle = rgbStr(side < 0 ? SNOW_PALETTE[3] : SNOW_PALETTE[1]);
        ctx.lineWidth = SS * 1.6;
        ctx.beginPath();
        ctx.moveTo(sx - 5.5 * SX, syTop);
        ctx.lineTo(sx + 5.5 * SX, syTop + 2 * SY);
        ctx.stroke();
      }
    }
  }
  return finalize64x96(hi, REDCEDAR_FOLIAGE, REDCEDAR_BARK, barkSnap, snowy);
}

/** Red alder: slender pale grey-mottled forked trunk + airy lobed earthy olive-green crown (or bare winter). */
function buildRedAlder(bare: boolean): THREE.CanvasTexture {
  const { canvas: hi, ctx } = makeCanvas(OUT_W * SS, OUT_H * SS);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  paintBarkTrunk(ctx, cx, h * 0.34, h, 4 * SX, 10 * SX, ALDER_BARK, 4519, { flarePx: 4 * SX, swayAmp: 5 * SX });

  // Graceful ascending forked pale limbs
  const limbs: ReadonlyArray<readonly [number, number, number, number, number]> = [
    [cx - 1 * SX, h * 0.46, cx - 58 * SX, h * 0.24, 5 * SX],
    [cx + 1 * SX, h * 0.44, cx + 62 * SX, h * 0.21, 5 * SX],
    [cx - 2 * SX, h * 0.36, cx - 22 * SX, h * 0.14, 4 * SX],
    [cx + 2 * SX, h * 0.36, cx + 26 * SX, h * 0.15, 4 * SX],
    [cx - 32 * SX, h * 0.34, cx - 76 * SX, h * 0.36, 3.5 * SX],
    [cx + 34 * SX, h * 0.32, cx + 80 * SX, h * 0.35, 3.5 * SX],
  ];
  for (let i = 0; i < limbs.length; i++) {
    const [x0, y0, x1, y1, lw] = limbs[i];
    ctx.strokeStyle = rgbStr(ALDER_BARK[1]);
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo((x0 + x1) * 0.5, (y0 + y1) * 0.5 + 8 * SY, x1, y1);
    ctx.stroke();

    // Fine secondary twigs
    for (let k = 0; k < 3; k++) {
      const kr = hash1D(4549 + i * 29 + k * 11, 1493);
      ctx.strokeStyle = rgbStr(bare && kr > 0.62 ? SNOW_PALETTE[2] : ALDER_BARK[0]);
      ctx.lineWidth = SS * 1.1;
      const mx = x0 + (x1 - x0) * (0.45 + kr * 0.45);
      const my = y0 + (y1 - y0) * (0.45 + kr * 0.45);
      ctx.beginPath();
      ctx.moveTo(mx, my);
      ctx.lineTo(mx + (k % 2 === 0 ? -24 : 24) * SX * (0.6 + kr * 0.5), my - (18 + kr * 16) * SY);
      ctx.stroke();
    }
  }
  const barkSnap = snapCanvas(hi);

  if (bare) {
    return finalize64x96(hi, ALDER_FOLIAGE, ALDER_BARK, barkSnap, true);
  }

  // Airy multi-lobe stippled leaf clusters (upper-left lit, dark interior pockets)
  const lobes: ReadonlyArray<readonly [number, number, number, number, number]> = [
    [cx, h * 0.44, 58 * SX, 36 * SY, 48],
    [cx - 50 * SX, h * 0.36, 46 * SX, 38 * SY, 40],
    [cx + 50 * SX, h * 0.36, 48 * SX, 38 * SY, 40],
    [cx - 24 * SX, h * 0.24, 50 * SX, 38 * SY, 44],
    [cx + 28 * SX, h * 0.25, 48 * SX, 36 * SY, 40],
    [cx, h * 0.16, 40 * SX, 30 * SY, 34],
  ];
  for (let l = 0; l < lobes.length; l++) {
    const [lx, ly, rx, ry, count] = lobes[l];
    for (let i = 0; i < count; i++) {
      const a = hash1D(4571 + l * 89 + i * 17, 1511) * Math.PI * 2;
      const r = Math.sqrt(hash1D(4571 + l * 53 + i * 29, 1523));
      const px = lx + Math.cos(a) * r * rx;
      const py = ly + Math.sin(a) * r * ry;
      const light =
        (1 - (py - (ly - ry)) / Math.max(1, ry * 2)) * 0.42 +
        (px < cx ? 0.14 : -0.06) +
        (hash1D(4591 + l * 37 + i * 43, 1531) - 0.5) * 0.34;
      ctx.fillStyle = rgbStr(pickFrom(ALDER_FOLIAGE, light));
      ctx.beginPath();
      ctx.ellipse(px, py, (11 + r * 6) * SX, (9 + r * 4) * SY, a * 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return finalize64x96(hi, ALDER_FOLIAGE, ALDER_BARK, barkSnap, false);
}

/** Siberian spruce (Picea obovata): ultra-narrow snow-shedding boreal needle spire with steep drooping whorls. */
function buildSiberianSpruce(snowy: boolean): THREE.CanvasTexture {
  const { canvas: hi, ctx } = makeCanvas(OUT_W * SS, OUT_H * SS);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  paintBarkTrunk(ctx, cx, h * 0.08, h, 3.5 * SX, 8.5 * SX, SIBERIAN_BARK, 4643, { flarePx: 4 * SX, mossBase: 0.10 });
  const barkSnap = snapCanvas(hi);

  const whorls = 16;
  for (let t = 0; t < whorls; t++) {
    const frac = t / (whorls - 1);
    const yBase = h * (0.05 + frac * 0.84);
    const halfSpan = w * (0.05 + Math.pow(frac, 0.72) * 0.21);
    const ox = (hash1D(t * 31, 4657) - 0.5) * 5 * SX;
    paintFeatheryTier(
      ctx,
      cx + ox,
      yBase,
      halfSpan,
      (19 + frac * 10) * SY,
      (13 + frac * 16) * SY,
      14 + Math.floor(frac * 14),
      SIBERIAN_FOLIAGE,
      4679 + t * 59,
      snowy,
      snowy ? 0.72 : 0,
      0.80,
    );
  }
  return finalize64x96(hi, SIBERIAN_FOLIAGE, SIBERIAN_BARK, barkSnap, snowy);
}

export interface RegionalFoliageRawSet {
  westernHemlockRaw: THREE.CanvasTexture;
  douglasFirRaw: THREE.CanvasTexture;
  sitkaSpruceRaw: THREE.CanvasTexture;
  westernRedcedarRaw: THREE.CanvasTexture;
  redAlderRaw: THREE.CanvasTexture;
  siberianSpruceRaw: THREE.CanvasTexture;
  westernHemlockSnowRaw: THREE.CanvasTexture;
  douglasFirSnowRaw: THREE.CanvasTexture;
  sitkaSpruceSnowRaw: THREE.CanvasTexture;
  westernRedcedarSnowRaw: THREE.CanvasTexture;
  redAlderBareRaw: THREE.CanvasTexture;
  siberianSpruceSnowRaw: THREE.CanvasTexture;
}

export function createRegionalFoliageRaw(): RegionalFoliageRawSet {
  return {
    westernHemlockRaw: buildWesternHemlock(false),
    douglasFirRaw: buildDouglasFir(false),
    sitkaSpruceRaw: buildSitkaSpruce(false),
    westernRedcedarRaw: buildWesternRedcedar(false),
    redAlderRaw: buildRedAlder(false),
    siberianSpruceRaw: buildSiberianSpruce(false),
    westernHemlockSnowRaw: buildWesternHemlock(true),
    douglasFirSnowRaw: buildDouglasFir(true),
    sitkaSpruceSnowRaw: buildSitkaSpruce(true),
    westernRedcedarSnowRaw: buildWesternRedcedar(true),
    redAlderBareRaw: buildRedAlder(true),
    siberianSpruceSnowRaw: buildSiberianSpruce(true),
  };
}
