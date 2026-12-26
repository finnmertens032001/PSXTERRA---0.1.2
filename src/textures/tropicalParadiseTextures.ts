/**
 * Procedural low-resolution PS1 pixel-art textures for the Tropical Palm Paradise biome.
 * Strictly follows PSXTERRA's retro aesthetic (matching oasisFoliage.ts / foliage.ts):
 *  - Authentic low resolutions (16x16 to 48x48)
 *  - NearestFilter, strict binary alpha (0 or 255) on all X-plane cards & cutouts
 *  - Bayer 4x4 ordered dithering & noise speckle
 *  - Full X-plane alpha-cutout trees, shrubs, flowers, vines, and moss mats (NO blob meshes!)
 */

import * as THREE from 'three';
import { hash2D, tileableNoise2D } from '../core/noise';
import {
  makeCanvas,
  resampleCanvasNearest,
  STANDARD_TEX_H,
  STANDARD_TEX_W,
} from './texUtils';

const BAYER_4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

function bayerOffset(x: number, y: number): number {
  return BAYER_4[((y & 3) << 2) | (x & 3)] / 16 - 0.5;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function ps1Step(v: number, x: number, y: number, levels = 10, spread = 22): number {
  const dithered = v + bayerOffset(x, y) * spread;
  const step = 255 / levels;
  return clampByte(Math.round(dithered / step) * step);
}

function setPx(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): void {
  if (x < 0 || x >= w || y < 0 || y >= h) return;
  const i = (y * w + x) * 4;
  data[i] = clampByte(r);
  data[i + 1] = clampByte(g);
  data[i + 2] = clampByte(b);
  data[i + 3] = clampByte(a);
}

function drawPixelLine(
  d: Uint8ClampedArray,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  thick: number,
  colA: readonly [number, number, number],
  colB: readonly [number, number, number],
): void {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const cx = Math.round(x0 + (x1 - x0) * t);
    const cy = Math.round(y0 + (y1 - y0) * t);
    const half = Math.max(0, Math.floor(thick * (1 - t * 0.35)));
    for (let ox = -half; ox <= half; ox++) {
      const c = ox < 0 ? colB : colA;
      const jit = (hash2D(cx + ox, cy, 409) - 0.5) * 16;
      setPx(d, w, h, cx + ox, cy, c[0] + jit, c[1] + jit, c[2] + jit, 255);
    }
  }
}

function stampLeafPuff(
  d: Uint8ClampedArray,
  w: number,
  h: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  palette: ReadonlyArray<readonly [number, number, number]>,
  seed: number,
  bloomRgb: readonly [number, number, number] | null = null,
  bloomChance = 0,
): void {
  const minX = Math.max(0, Math.floor(cx - rx - 1));
  const maxX = Math.min(w - 1, Math.ceil(cx + rx + 1));
  const minY = Math.max(0, Math.floor(cy - ry - 1));
  const maxY = Math.min(h - 1, Math.ceil(cy + ry + 1));

  for (let y = minY; y <= maxY; y++) {
    const ny = (y - cy) / Math.max(1, ry);
    for (let x = minX; x <= maxX; x++) {
      const nx = (x - cx) / Math.max(1, rx);
      const dist = Math.hypot(nx, ny);
      const noise = hash2D(x, y, seed);
      // Irregular crisp jagged pixel leaf boundary (never a smooth oval!)
      if (dist > 0.72 + noise * 0.38) continue;
      // Small airy sky gap holes near the rim for authentic X-plane foliage silhouette
      if (dist > 0.68 && noise < 0.24) continue;

      const light = Math.max(0, Math.min(0.999, 0.55 - ny * 0.42 + (noise - 0.5) * 0.58 + bayerOffset(x, y) * 0.2));
      const idx = Math.floor(light * palette.length);
      const c = palette[idx];
      setPx(d, w, h, x, y, c[0], c[1], c[2], 255);

      if (bloomRgb && dist < 0.85 && hash2D(x + 11, y + 7, seed + 59) > 1 - bloomChance) {
        setPx(d, w, h, x, y, bloomRgb[0], bloomRgb[1], bloomRgb[2], 255);
        if (hash2D(x, y, seed + 71) > 0.35) {
          setPx(d, w, h, x + 1, y, Math.min(255, bloomRgb[0] + 18), Math.min(255, bloomRgb[1] + 16), Math.min(255, bloomRgb[2] + 12), 255);
        }
      }
    }
  }
}

function finishPs1Tex(
  canvas: HTMLCanvasElement,
  repeat: boolean,
  cutout = false,
): THREE.CanvasTexture {
  const stdCanvas = resampleCanvasNearest(canvas, STANDARD_TEX_W, STANDARD_TEX_H);
  const tex = new THREE.CanvasTexture(stdCanvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = cutout ? THREE.NearestFilter : THREE.NearestMipmapNearestFilter;
  tex.generateMipmaps = !cutout;
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export interface TropicalParadiseTexturePack {
  palmBark: THREE.CanvasTexture;
  tropicalBark: THREE.CanvasTexture;
  bananaStem: THREE.CanvasTexture;
  coconutHusk: THREE.CanvasTexture;
  palmFrondGreen: THREE.CanvasTexture;
  palmFrondDead: THREE.CanvasTexture;
  broadLeaf: THREE.CanvasTexture;
  tiLeaf: THREE.CanvasTexture;
  fernFrond: THREE.CanvasTexture;
  grassTuft: THREE.CanvasTexture;
  vineStrip: THREE.CanvasTexture;
  gingerTorchCard: THREE.CanvasTexture;
  kukuiCard: THREE.CanvasTexture;
  plumeriaCard: THREE.CanvasTexture;
  valleyCanopyCard: THREE.CanvasTexture;
  naupakaCard: THREE.CanvasTexture;
  hibiscusCard: THREE.CanvasTexture;
  flowerCard: THREE.CanvasTexture;
  morningGloryMat: THREE.CanvasTexture;
  mossMat: THREE.CanvasTexture;
  dispose: () => void;
}

/** 32x32 ringed coconut palm bark with dark horizontal leaf-scar bands & vertical fibrous speckle. */
function buildPalmBarkTex(): THREE.CanvasTexture {
  const w = 32;
  const h = 32;
  const { canvas, ctx } = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    const rowInRing = y % 8;
    const isScar = rowInRing === 0 || rowInRing === 7;
    const isHighlight = rowInRing === 2 || rowInRing === 3;
    for (let x = 0; x < w; x++) {
      const n = tileableNoise2D((x / w) * 8, (y / h) * 8, 8, 8, 8101);
      const fiber = hash2D(x, y >> 1, 8111);
      let base = 132 + (n - 0.5) * 38 + (fiber - 0.5) * 26;
      if (isScar) base -= 38;
      else if (isHighlight) base += 16;
      setPx(
        d, w, h, x, y,
        ps1Step(base + 14, x, y, 8, 18),
        ps1Step(base + 2, x, y, 8, 18),
        ps1Step(base - 18, x, y, 8, 18),
      );
    }
  }
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, true, false);
}

/** 16x32 furrowed mossy tropical bark for hala stilt roots & tree fern trunks. */
function buildTropicalBarkTex(): THREE.CanvasTexture {
  const w = 16;
  const h = 32;
  const { canvas, ctx } = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const n1 = tileableNoise2D((x / w) * 6, (y / h) * 3, 6, 3, 8209);
      const groove = x % 4 === 0 && n1 < 0.7 ? -28 : x % 4 === 2 ? 12 : 0;
      const speck = (hash2D(x, y, 8221) - 0.5) * 28;
      const mossBit = n1 > 0.74 && hash2D(x + 3, y, 8231) > 0.45;
      const base = 92 + groove + speck + (n1 - 0.5) * 26;
      if (mossBit) {
        setPx(d, w, h, x, y, ps1Step(62, x, y, 8, 14), ps1Step(96, x, y, 8, 14), ps1Step(46, x, y, 8, 14));
      } else {
        setPx(d, w, h, x, y, ps1Step(base + 14, x, y, 8, 18), ps1Step(base, x, y, 8, 18), ps1Step(base - 18, x, y, 8, 18));
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, true, false);
}

/** 16x32 vertical fibrous green sheath pixels for banana pseudostems & giant taro petioles. */
function buildBananaStemTex(): THREE.CanvasTexture {
  const w = 16;
  const h = 32;
  const { canvas, ctx } = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const seam = x % 4 === 0;
      const n = tileableNoise2D((x / w) * 6, (y / h) * 4, 6, 4, 8311);
      const fiber = (hash2D(x, y >> 1, 8329) - 0.5) * 22;
      const drySpot = n < 0.2 && y > 18;
      let r = 92 + fiber + (n - 0.5) * 28;
      let g = 148 + fiber + (n - 0.5) * 34;
      let b = 52 + fiber * 0.6;
      if (seam) { r -= 24; g -= 34; b -= 16; }
      if (drySpot) { r = 122 + fiber * 0.6; g = 112 + fiber * 0.6; b = 64; }
      setPx(d, w, h, x, y, ps1Step(r, x, y, 8, 18), ps1Step(g, x, y, 8, 18), ps1Step(b, x, y, 8, 18));
    }
  }
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, true, false);
}

/** 16x16 coarse fibrous brown coconut husk pixels. */
function buildCoconutHuskTex(): THREE.CanvasTexture {
  const s = 16;
  const { canvas, ctx } = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  const d = img.data;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const streak = (hash2D(x, y >> 2, 8419) - 0.5) * 34;
      const grain = (hash2D(x, y, 8429) - 0.5) * 24;
      const base = 104 + streak + grain;
      setPx(d, s, s, x, y, ps1Step(base + 24, x, y, 7, 16), ps1Step(base - 10, x, y, 7, 16), ps1Step(base - 44, x, y, 7, 16));
    }
  }
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, true, false);
}

/** 32x16 chunky PS1 pixelated pinnate coconut palm frond texture. */
function buildPalmFrondPixelTex(dead: boolean): THREE.CanvasTexture {
  const w = 32;
  const h = 16;
  const { canvas, ctx } = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const d = img.data;
  d.fill(0);
  const mid = 7;
  for (let x = 1; x < w - 1; x++) {
    const t = x / (w - 1);
    const env = Math.sin(Math.pow(t, 0.72) * Math.PI);
    const reach = Math.max(1, Math.round(1 + env * 6.5));
    if (x % 2 === 0 || x < 4 || x > w - 4) {
      for (let off = 1; off <= reach; off++) {
        const px = Math.min(w - 1, x + (off >= 4 ? 1 : 0));
        const shade = off === reach ? 1.12 : off === 1 ? 0.84 : 1.0;
        const jitter = (hash2D(px, off, dead ? 911 : 907) - 0.5) * 18;
        const r = dead ? (136 - t * 28) * shade + jitter : (72 + t * 24) * shade + jitter;
        const g = dead ? (98 - t * 22) * shade + jitter : (144 + t * 26) * shade + jitter;
        const b = dead ? (48 - t * 14) * shade : (42 + t * 10) * shade;
        setPx(d, w, h, px, mid - off, r, g, b, 255);
        setPx(d, w, h, px, mid + off + 1, r * 0.92, g * 0.92, b * 0.9, 255);
      }
    }
    setPx(d, w, h, x, mid, dead ? 104 : 124, dead ? 74 : 156, dead ? 38 : 56, 255);
    if (x < w * 0.65) setPx(d, w, h, x, mid + 1, dead ? 80 : 96, dead ? 58 : 122, dead ? 30 : 44, 255);
  }
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, false, true);
}

/** 32x16 chunky PS1 pixelated lacy tree-fern frond. */
function buildFernFrondPixelTex(): THREE.CanvasTexture {
  const w = 32;
  const h = 16;
  const { canvas, ctx } = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const d = img.data;
  d.fill(0);
  const mid = 7;
  for (let x = 0; x < w; x++) {
    const t = x / (w - 1);
    const env = Math.sin(Math.pow(Math.max(0.05, t), 0.65) * Math.PI);
    const reach = Math.max(1, Math.round(1 + env * 6.8));
    for (let off = 1; off <= reach; off++) {
      if (x % 2 === 1 && off >= reach - 1 && reach >= 4) continue;
      const gJit = (hash2D(x, off, 941) - 0.5) * 24;
      const tipBoost = off >= reach - 1 ? 18 : 0;
      const r = 56 + tipBoost + gJit * 0.5;
      const g = 132 + tipBoost + t * 24 + gJit;
      const b = 42 + gJit * 0.4;
      setPx(d, w, h, x, mid - off, r, g, b, 255);
      setPx(d, w, h, x, mid + off + 1, r * 0.9, g * 0.9, b * 0.9, 255);
    }
    setPx(d, w, h, x, mid, 84, 152, 52, 255);
    if (x < 18) setPx(d, w, h, x, mid + 1, 60, 118, 38, 255);
  }
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, false, true);
}

/** 16x32 chunky PS1 pixelated broad tropical leaf (banana, giant taro, hala, ti). */
function buildBroadLeafPixelTex(tintBurgundy = false): THREE.CanvasTexture {
  const w = 16;
  const h = 32;
  const { canvas, ctx } = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const d = img.data;
  d.fill(0);
  const cx = 7.5;
  for (let y = 1; y < h - 1; y++) {
    const t = 1 - y / (h - 1);
    const env = Math.sin(Math.pow(Math.max(0.05, t), 0.7) * Math.PI);
    const halfW = Math.max(1, Math.round(env * 7.2));
    const isNotchL = !tintBurgundy && (y === 9 || y === 19);
    const isNotchR = !tintBurgundy && (y === 13 || y === 23);
    for (let x = 0; x < w; x++) {
      const dist = Math.abs(x - cx);
      if (dist > halfW || (isNotchL && x < 4) || (isNotchR && x > 11)) continue;
      const isMidrib = Math.abs(x - 7.5) <= 0.6;
      const isVein = !isMidrib && (y + Math.floor(dist)) % 5 === 0 && dist > 1;
      const grain = (hash2D(x, y, tintBurgundy ? 977 : 967) - 0.5) * 20;
      const bayer = bayerOffset(x, y) * 18;
      if (tintBurgundy) {
        let r = 136 + t * 28 + grain + bayer;
        let g = 88 + (1 - t) * 42 + grain * 0.6;
        let b = 56 + t * 20;
        if (isMidrib) { r = 164; g = 148; b = 68; }
        else if (isVein) { r -= 18; g -= 16; b -= 10; }
        setPx(d, w, h, x, y, r, g, b, 255);
      } else {
        let r = 68 + t * 26 + grain + bayer * 0.8;
        let g = 146 + t * 30 + grain + bayer;
        let b = 42 + t * 14 + grain * 0.4;
        if (isMidrib) { r = 138; g = 196; b = 76; }
        else if (isVein) { r -= 16; g -= 22; b -= 8; }
        else if (dist >= halfW - 0.8) { r -= 14; g -= 20; b -= 8; }
        setPx(d, w, h, x, y, r, g, b, 255);
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, false, true);
}

/** 16x16 chunky bright tropical PS1 grass tuft cutout. */
function buildGrassTuftPixelTex(): THREE.CanvasTexture {
  const s = 16;
  const { canvas, ctx } = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  const d = img.data;
  d.fill(0);
  const blades: readonly [number, number, number][] = [
    [2, 9, -1], [4, 12, -1], [6, 14, 0], [8, 15, 0], [10, 13, 1], [12, 11, 1], [14, 8, 1],
  ];
  for (const [bx, height, lean] of blades) {
    for (let h = 0; h < height; h++) {
      const y = s - 1 - h;
      const t = h / height;
      const x = Math.min(s - 1, Math.max(0, bx + Math.round(lean * t * 1.4)));
      const r = 74 + t * 44;
      const g = 148 + t * 46;
      const b = 46 + t * 22;
      setPx(d, s, s, x, y, r, g, b, 255);
      if (h < height * 0.55) setPx(d, s, s, Math.min(s - 1, x + 1), y, r - 14, g - 18, b - 8, 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, false, true);
}

/** 16x32 chunky hanging rainforest vine strip with crisp pixel leaves. */
function buildVineStripPixelTex(): THREE.CanvasTexture {
  const w = 16;
  const h = 32;
  const { canvas, ctx } = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const d = img.data;
  d.fill(0);
  for (let y = 0; y < h; y++) {
    const swayX = 7 + Math.round(Math.sin(y * 0.35) * 1.2);
    setPx(d, w, h, swayX, y, 42, 88, 34, 255);
    setPx(d, w, h, swayX + 1, y, 56, 112, 42, 255);
    if (y % 3 === 0) {
      const side = (y / 3) % 2 === 0 ? -1 : 1;
      for (let k = 1; k <= 3; k++) {
        const lx = swayX + side * k;
        const ly = Math.min(h - 1, y + (k > 2 ? 1 : 0));
        setPx(d, w, h, lx, ly, 58 + k * 8, 128 + k * 12, 42 + k * 4, 255);
        setPx(d, w, h, lx, Math.min(h - 1, ly + 1), 38, 92, 30, 255);
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, false, true);
}

/** 16x24 red torch-ginger X-plane flower stalk (replaces sphere cone blob!). */
function buildGingerTorchCardTex(): THREE.CanvasTexture {
  const w = 16;
  const h = 24;
  const { canvas, ctx } = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const d = img.data;
  d.fill(0);
  drawPixelLine(d, w, h, 7, 23, 7, 9, 1, [66, 126, 44], [48, 96, 32]);
  stampLeafPuff(d, w, h, 7.5, 7, 3.8, 5.4, [[142, 22, 28], [198, 42, 42], [236, 78, 58]], 9201);
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, false, true);
}

/** 48x48 PS1 X-plane Kukui (candlenut) tree — pale-brown spreading trunk + silvery-sage-emerald crown. */
function buildKukuiXCardTex(): THREE.CanvasTexture {
  const s = 48;
  const { canvas, ctx } = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  const d = img.data;
  d.fill(0);
  drawPixelLine(d, s, s, 24, 47, 24, 22, 2, [118, 106, 88], [82, 72, 58]);
  drawPixelLine(d, s, s, 24, 30, 12, 18, 1, [112, 100, 84], [78, 68, 56]);
  drawPixelLine(d, s, s, 24, 28, 35, 19, 1, [112, 100, 84], [78, 68, 56]);
  drawPixelLine(d, s, s, 24, 24, 19, 12, 1, [112, 100, 84], [78, 68, 56]);
  drawPixelLine(d, s, s, 24, 24, 29, 13, 1, [112, 100, 84], [78, 68, 56]);
  const pal: readonly [number, number, number][] = [
    [36, 68, 34], [58, 96, 50], [82, 126, 72], [116, 154, 104], [142, 174, 128],
  ];
  stampLeafPuff(d, s, s, 12, 18, 9.5, 6.8, pal, 9301);
  stampLeafPuff(d, s, s, 35, 18, 9.5, 6.8, pal, 9311);
  stampLeafPuff(d, s, s, 24, 12, 13.0, 8.8, pal, 9323);
  stampLeafPuff(d, s, s, 18, 16, 9.0, 6.5, pal, 9337);
  stampLeafPuff(d, s, s, 30, 16, 9.0, 6.5, pal, 9349);
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, false, true);
}

/** 48x48 PS1 X-plane Plumeria tree — crooked pale-grey forked branches + glossy leaves & white-yellow blossoms. */
function buildPlumeriaXCardTex(): THREE.CanvasTexture {
  const s = 48;
  const { canvas, ctx } = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  const d = img.data;
  d.fill(0);
  drawPixelLine(d, s, s, 24, 47, 23, 28, 2, [146, 138, 124], [104, 96, 86]);
  drawPixelLine(d, s, s, 23, 30, 11, 20, 1, [146, 138, 124], [104, 96, 86]);
  drawPixelLine(d, s, s, 23, 29, 36, 20, 1, [146, 138, 124], [104, 96, 86]);
  drawPixelLine(d, s, s, 23, 26, 24, 14, 1, [146, 138, 124], [104, 96, 86]);
  const pal: readonly [number, number, number][] = [
    [32, 72, 28], [52, 108, 38], [76, 138, 48], [100, 162, 60],
  ];
  stampLeafPuff(d, s, s, 11, 18, 8.2, 6.0, pal, 9403, [252, 244, 182], 0.14);
  stampLeafPuff(d, s, s, 36, 18, 8.2, 6.0, pal, 9413, [252, 244, 182], 0.14);
  stampLeafPuff(d, s, s, 24, 12, 10.5, 7.2, pal, 9421, [254, 248, 200], 0.16);
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, false, true);
}

/** 48x48 PS1 X-plane tall lush emerald rainforest valley canopy tree. */
function buildValleyCanopyXCardTex(): THREE.CanvasTexture {
  const s = 48;
  const { canvas, ctx } = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  const d = img.data;
  d.fill(0);
  drawPixelLine(d, s, s, 24, 47, 24, 18, 2, [92, 76, 56], [58, 48, 36]);
  drawPixelLine(d, s, s, 24, 28, 11, 19, 1, [88, 72, 54], [54, 44, 32]);
  drawPixelLine(d, s, s, 24, 26, 36, 18, 1, [88, 72, 54], [54, 44, 32]);
  const pal: readonly [number, number, number][] = [
    [22, 54, 24], [34, 78, 32], [50, 106, 38], [68, 134, 46], [88, 154, 58],
  ];
  stampLeafPuff(d, s, s, 10, 20, 9.0, 6.4, pal, 9503);
  stampLeafPuff(d, s, s, 37, 19, 9.2, 6.5, pal, 9511);
  stampLeafPuff(d, s, s, 24, 11, 13.5, 9.2, pal, 9521);
  stampLeafPuff(d, s, s, 18, 17, 9.5, 7.2, pal, 9533);
  stampLeafPuff(d, s, s, 30, 17, 9.5, 7.2, pal, 9547);
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, false, true);
}

/** 32x32 PS1 X-plane Naupaka coastal shrub with tiny white half-flowers. */
function buildNaupakaXCardTex(): THREE.CanvasTexture {
  const s = 32;
  const { canvas, ctx } = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  const d = img.data;
  d.fill(0);
  drawPixelLine(d, s, s, 16, 31, 11, 22, 1, [92, 82, 64], [64, 56, 44]);
  drawPixelLine(d, s, s, 16, 31, 21, 22, 1, [92, 82, 64], [64, 56, 44]);
  const pal: readonly [number, number, number][] = [
    [34, 80, 28], [54, 116, 40], [78, 148, 52], [102, 172, 64],
  ];
  stampLeafPuff(d, s, s, 16, 20, 11.5, 8.6, pal, 9601, [248, 246, 232], 0.06);
  stampLeafPuff(d, s, s, 10, 22, 7.2, 6.2, pal, 9613, [248, 246, 232], 0.04);
  stampLeafPuff(d, s, s, 22, 22, 7.2, 6.2, pal, 9623, [248, 246, 232], 0.04);
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, false, true);
}

/** 32x32 PS1 X-plane Red Hibiscus bush bursting with vivid crimson blossoms. */
function buildHibiscusXCardTex(): THREE.CanvasTexture {
  const s = 32;
  const { canvas, ctx } = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  const d = img.data;
  d.fill(0);
  drawPixelLine(d, s, s, 16, 31, 12, 20, 1, [82, 68, 48], [56, 46, 34]);
  drawPixelLine(d, s, s, 16, 31, 20, 20, 1, [82, 68, 48], [56, 46, 34]);
  const pal: readonly [number, number, number][] = [
    [26, 68, 26], [42, 102, 36], [62, 134, 46], [84, 158, 56],
  ];
  stampLeafPuff(d, s, s, 16, 19, 11.5, 9.2, pal, 9701, [224, 42, 46], 0.14);
  stampLeafPuff(d, s, s, 10, 21, 7.0, 6.4, pal, 9719, [238, 66, 56], 0.12);
  stampLeafPuff(d, s, s, 22, 21, 7.0, 6.4, pal, 9733, [224, 42, 46], 0.12);
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, false, true);
}

/** 32x32 PS1 X-plane tropical flower & grass clump. */
function buildFlowerXCardTex(): THREE.CanvasTexture {
  const s = 32;
  const { canvas, ctx } = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  const d = img.data;
  d.fill(0);
  for (let i = 0; i < 11; i++) {
    const bx = 4 + Math.round((i / 10) * 24);
    const ty = 12 + Math.round(hash2D(i, 3, 9803) * 10);
    drawPixelLine(d, s, s, bx, 31, bx + (i - 5), ty, 0, [74, 146, 46], [48, 104, 34]);
  }
  const blooms: readonly [number, number, number][] = [
    [244, 96, 116], [250, 208, 68], [240, 74, 72],
  ];
  for (let i = 0; i < 8; i++) {
    const fx = 6 + Math.round(hash2D(i, 11, 9817) * 20);
    const fy = 12 + Math.round(hash2D(i, 13, 9829) * 10);
    const b = blooms[i % blooms.length];
    setPx(d, s, s, fx, fy, b[0], b[1], b[2], 255);
    setPx(d, s, s, fx + 1, fy, b[0], b[1], b[2], 255);
    setPx(d, s, s, fx, fy + 1, Math.min(255, b[0] + 18), Math.min(255, b[1] + 18), b[2], 255);
    setPx(d, s, s, fx - 1, fy, b[0] * 0.85, b[1] * 0.85, b[2] * 0.85, 255);
  }
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, false, true);
}

/** 32x32 flat alpha-cutout beach morning glory creeping vine mat (no blob!). */
function buildMorningGloryMatTex(): THREE.CanvasTexture {
  const s = 32;
  const { canvas, ctx } = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  const d = img.data;
  d.fill(0);
  const pal: readonly [number, number, number][] = [
    [34, 84, 30], [52, 118, 40], [74, 148, 48],
  ];
  stampLeafPuff(d, s, s, 16, 16, 13.0, 13.0, pal, 9851, [196, 102, 224], 0.08);
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, false, true);
}

/** 24x24 flat alpha-cutout damp emerald moss patch (no blob!). */
function buildMossMatTex(): THREE.CanvasTexture {
  const s = 24;
  const { canvas, ctx } = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  const d = img.data;
  d.fill(0);
  const pal: readonly [number, number, number][] = [
    [28, 62, 26], [44, 88, 34], [62, 114, 42], [82, 134, 48],
  ];
  stampLeafPuff(d, s, s, 12, 12, 10.2, 10.2, pal, 9883);
  ctx.putImageData(img, 0, 0);
  return finishPs1Tex(canvas, false, true);
}

export function createTropicalParadiseTextures(): TropicalParadiseTexturePack {
  const pack: TropicalParadiseTexturePack = {
    palmBark: buildPalmBarkTex(),
    tropicalBark: buildTropicalBarkTex(),
    bananaStem: buildBananaStemTex(),
    coconutHusk: buildCoconutHuskTex(),
    palmFrondGreen: buildPalmFrondPixelTex(false),
    palmFrondDead: buildPalmFrondPixelTex(true),
    broadLeaf: buildBroadLeafPixelTex(false),
    tiLeaf: buildBroadLeafPixelTex(true),
    fernFrond: buildFernFrondPixelTex(),
    grassTuft: buildGrassTuftPixelTex(),
    vineStrip: buildVineStripPixelTex(),
    gingerTorchCard: buildGingerTorchCardTex(),
    kukuiCard: buildKukuiXCardTex(),
    plumeriaCard: buildPlumeriaXCardTex(),
    valleyCanopyCard: buildValleyCanopyXCardTex(),
    naupakaCard: buildNaupakaXCardTex(),
    hibiscusCard: buildHibiscusXCardTex(),
    flowerCard: buildFlowerXCardTex(),
    morningGloryMat: buildMorningGloryMatTex(),
    mossMat: buildMossMatTex(),
    dispose: () => {
      for (const [k, v] of Object.entries(pack)) {
        if (k !== 'dispose' && v instanceof THREE.Texture) v.dispose();
      }
    },
  };
  return pack;
}

/** Tiny 16x16 PS1 pixel textures for Phase 1 static beach props in HeightfieldWorld. */
export function createBeachPropTextures(): {
  shell: THREE.CanvasTexture;
  coral: THREE.CanvasTexture;
  seaweed: THREE.CanvasTexture;
  driftwood: THREE.CanvasTexture;
  coconut: THREE.CanvasTexture;
  dispose: () => void;
} {
  const mk = (draw: (d: Uint8ClampedArray, s: number) => void, cutout = false) => {
    const s = 16;
    const { canvas, ctx } = makeCanvas(s, s);
    const img = ctx.createImageData(s, s);
    draw(img.data, s);
    ctx.putImageData(img, 0, 0);
    return finishPs1Tex(canvas, !cutout, cutout);
  };

  const shell = mk((d, s) => {
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const rib = x % 3 === 0 ? -18 : 10;
        const n = (hash2D(x, y, 7103) - 0.5) * 18;
        setPx(d, s, s, x, y, ps1Step(230 + rib + n, x, y, 6, 16), ps1Step(210 + rib + n, x, y, 6, 16), ps1Step(184 + rib + n, x, y, 6, 16));
      }
    }
  });
  const coral = mk((d, s) => {
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const pore = hash2D(x, y, 7121) < 0.24 ? -42 : 0;
        const n = (hash2D(x, y, 7127) - 0.5) * 20;
        setPx(d, s, s, x, y, ps1Step(218 + pore + n, x, y, 6, 16), ps1Step(206 + pore + n, x, y, 6, 16), ps1Step(190 + pore + n, x, y, 6, 16));
      }
    }
  });
  const seaweed = mk((d, s) => {
    d.fill(0);
    for (let y = 1; y < s - 1; y++) {
      for (let x = 1; x < s - 1; x++) {
        const n = tileableNoise2D((x / s) * 4, (y / s) * 4, 4, 4, 7151);
        const edgeDist = Math.hypot((x - 7.5) / 7, (y - 7.5) / 7);
        if (edgeDist > 0.96 - (1 - n) * 0.45) continue;
        const shade = (hash2D(x, y, 7159) - 0.5) * 24;
        setPx(d, s, s, x, y, ps1Step(54 + shade, x, y, 6, 12), ps1Step(78 + shade, x, y, 6, 12), ps1Step(34 + shade, x, y, 6, 12), 255);
      }
    }
  }, true);
  const driftwood = mk((d, s) => {
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const grain = (hash2D(x, y >> 1, 7177) - 0.5) * 26;
        const crack = x % 5 === 0 && hash2D(x, y, 7187) > 0.55 ? -26 : 0;
        setPx(d, s, s, x, y, ps1Step(164 + grain + crack, x, y, 6, 16), ps1Step(152 + grain + crack, x, y, 6, 16), ps1Step(134 + grain + crack, x, y, 6, 16));
      }
    }
  });
  const coconut = buildCoconutHuskTex();

  return {
    shell,
    coral,
    seaweed,
    driftwood,
    coconut,
    dispose: () => {
      shell.dispose();
      coral.dispose();
      seaweed.dispose();
      driftwood.dispose();
      coconut.dispose();
    },
  };
}
