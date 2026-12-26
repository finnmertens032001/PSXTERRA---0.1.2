/**
 * Procedural low-resolution PS1 cloud textures (nearest-filtered, quantized
 * shade bands, dithered edges) with multi-channel layer maps (cirrus mare's-tails,
 * mackerel altocumulus ripples, lenticular veil, stratocumulus bars), 4x4 puff
 * atlas (16 shapes), and 2x2 impostor silhouette atlas.
 */

import * as THREE from 'three';
import { hash2D } from '../../core/noise';

const BAYER4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

function tileableValueNoise(
  x: number,
  y: number,
  periodX: number,
  seed: number,
  periodY = periodX,
): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const x0 = ((xi % periodX) + periodX) % periodX;
  const x1 = (x0 + 1) % periodX;
  const y0 = ((yi % periodY) + periodY) % periodY;
  const y1 = (y0 + 1) % periodY;
  const a = hash2D(x0, y0, seed);
  const b = hash2D(x1, y0, seed);
  const c = hash2D(x0, y1, seed);
  const d = hash2D(x1, y1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

export function buildTileableCloudNoiseTex(size: number, seed: number, basePeriod: number): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sum = 0;
      let amp = 0.5;
      let norm = 0;
      let period = basePeriod;
      for (let o = 0; o < 4; o++) {
        sum += tileableValueNoise((x / size) * period, (y / size) * period, period, seed + o * 37) * amp;
        norm += amp;
        amp *= 0.5;
        period *= 2;
      }
      const n = Math.max(0, Math.min(255, Math.round((sum / norm) * 255)));
      const i = (y * size + x) * 4;
      data[i] = n;
      data[i + 1] = n;
      data[i + 2] = n;
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Low-res 2×2 atlas (128×128 total, 64×64 per tile) of 4 distinct PS1
 * nearest-filtered distant cloud silhouettes:
 * 0 = cumulus crown, 1 = wide stratocumulus bar, 2 = towering congestus, 3 = wispy altocumulus ridge.
 */
export function buildCloudPuffImpostorTex(tileSize = 64): THREE.DataTexture {
  const atlasSize = tileSize * 2;
  const data = new Uint8Array(atlasSize * atlasSize * 4);

  const specs = [
    // 0: classic lumpy cumulus crown
    { sx: 0.45, sy: 0.35, cy: 0.55, flat: 1.45, lobes: 5.0, warp: 0.12, seed: 11 },
    // 1: wide horizontal stratocumulus / anvil bar
    { sx: 0.48, sy: 0.24, cy: 0.58, flat: 1.85, lobes: 4.0, warp: 0.15, seed: 29 },
    // 2: towering cauliflower congestus
    { sx: 0.40, sy: 0.42, cy: 0.52, flat: 1.25, lobes: 6.0, warp: 0.14, seed: 47 },
    // 3: broken wispy altocumulus / lenticular ridge
    { sx: 0.48, sy: 0.28, cy: 0.52, flat: 0.95, lobes: 7.0, warp: 0.18, seed: 67 },
  ];

  for (let ty = 0; ty < 2; ty++) {
    for (let tx = 0; tx < 2; tx++) {
      const sp = specs[ty * 2 + tx];
      const cx = tileSize * 0.5;
      const cy = tileSize * sp.cy;
      for (let ly = 0; ly < tileSize; ly++) {
        for (let lx = 0; lx < tileSize; lx++) {
          const ax = tx * tileSize + lx;
          const ay = ty * tileSize + ly;
          const idx = (ay * atlasSize + ax) * 4;

          if (lx < 2 || lx >= tileSize - 2 || ly < 2 || ly >= tileSize - 2) {
            data[idx] = 128;
            data[idx + 1] = 0;
            data[idx + 2] = 128;
            data[idx + 3] = 0;
            continue;
          }

          const nx = (lx - cx) / (tileSize * sp.sx);
          const ny = (ly - cy) / (tileSize * sp.sy);
          const botBias = ny > 0.14 ? (ny - 0.14) * sp.flat : 0;
          const angle = Math.atan2(ny, nx);
          const wobble =
            Math.sin(angle * sp.lobes + sp.seed * 0.1) * sp.warp +
            Math.cos(angle * 3.0 - sp.seed * 0.07) * 0.09 +
            Math.sin(angle * 7.0 + 1.9) * 0.05;
          const nNoise = tileableValueNoise((lx / tileSize) * 6, (ly / tileSize) * 6, 6, 6000 + sp.seed);
          const d = Math.hypot(nx, ny + botBias) + wobble + (nNoise - 0.5) * 0.12;
          const edge = 1.0 - Math.max(0, Math.min(1, (d - 0.54) / 0.40));
          const b = BAYER4[(ay & 3) * 4 + (ax & 3)] / 16 - 0.5;
          const alpha = edge + b * 0.18 > 0.30 ? 255 : 0;

          const h = Math.max(0, Math.min(1, 0.56 - ny * 0.65));
          const band = Math.round(Math.max(0, Math.min(1, h + b * 0.14)) * 3) / 3;
          const shade = Math.round((0.38 + band * 0.62) * 255);
          const rim = edge > 0.08 && edge < 0.74 && ny < 0.22 ? 255 : 0;

          data[idx] = shade;
          data[idx + 1] = rim;
          data[idx + 2] = shade;
          data[idx + 3] = alpha;
        }
      }
    }
  }

  const tex = new THREE.DataTexture(data, atlasSize, atlasSize, THREE.RGBAFormat);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 256×256 tileable PS1 nearest-filtered multi-channel high-cloud texture:
 * - R: sweeping curved mare's-tail cirrus filaments (domain-warped, non-stripey)
 * - G: rippled dappled mackerel sky (altocumulus undulatus)
 * - B: stratified twilight lenticular ribbons & soft high veil
 */
export function buildCirrusStreakTex(size = 256): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const fx = x / size;
      const fy = y / size;
      const b = BAYER4[(y & 3) * 4 + (x & 3)] / 16 - 0.5;

      // R: Sweeping curved mare's-tail cirrus (strongly warped so it never forms stiff diagonal wallpaper)
      const warpA = tileableValueNoise(fx * 3, fy * 3, 3, 7121) * 1.45;
      const warpB = tileableValueNoise(fx * 3 + 1.3, fy * 3 + 2.1, 3, 7159) * 1.45;
      const uC = (fx + warpA * 0.22) * 3;
      const vC = (fy + warpB * 0.16) * 8;
      const s1 = tileableValueNoise(uC, vC, 3, 7213, 8);
      const s2 = tileableValueNoise(uC * 2, vC * 2 + warpA * 0.8, 6, 7309, 16);
      const s3 = tileableValueNoise(fx * 2 + warpB * 0.25, fy * 4, 2, 7417, 4);
      const patchMask = tileableValueNoise(fx * 2 + 0.7, fy * 2 + 0.4, 2, 7489);
      const cirrusRaw = Math.max(0, Math.min(1, (s1 * 0.48 + s2 * 0.30 + s3 * 0.22) * (0.64 + patchMask * 0.56)));
      const cirrusBand = Math.round(Math.max(0, Math.min(1, cirrusRaw + b * 0.08)) * 5) / 5;

      // G: Mackerel sky / altocumulus undulatus (rippled cellular wavelets modulated by large patches)
      const wMx = tileableValueNoise(fx * 4, fy * 4, 4, 7603) * 0.28;
      const wMy = tileableValueNoise(fx * 4 + 2.4, fy * 4 + 1.1, 4, 7649) * 0.28;
      const wave = 0.5 + 0.5 * Math.sin(((fx + wMx) * 9.0 + (fy + wMy) * 3.0) * Math.PI * 2);
      const cells = tileableValueNoise((fx + wMx * 0.5) * 12, (fy + wMy * 0.5) * 12, 12, 7717);
      const macroEnv = tileableValueNoise(fx * 3 + 0.4, fy * 3 + 1.8, 3, 7793);
      const mackRaw = Math.max(0, Math.min(1, (cells * 0.58 + wave * 0.42) * (0.35 + macroEnv * 0.90)));
      const mackBand = Math.round(Math.max(0, Math.min(1, mackRaw + b * 0.10)) * 5) / 5;

      // B: Stratified lenticular twilight ribbons & soft high veil
      const wLx = tileableValueNoise(fx * 2, fy * 2, 2, 7853) * 0.32;
      const l1 = tileableValueNoise((fx + wLx) * 2, fy * 6, 2, 7907, 6);
      const l2 = tileableValueNoise(fx * 4 + 0.8, fy * 12 + wLx, 4, 7963, 12);
      const lentRaw = Math.max(0, Math.min(1, l1 * 0.65 + l2 * 0.35));
      const lentBand = Math.round(Math.max(0, Math.min(1, lentRaw + b * 0.09)) * 5) / 5;

      const i = (y * size + x) * 4;
      data[i] = Math.round(cirrusBand * 255);
      data[i + 1] = Math.round(mackBand * 255);
      data[i + 2] = Math.round(lentBand * 255);
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 256×256 tileable PS1 nearest-filtered multi-channel rolling stratocumulus / sea-of-clouds deck:
 * - R: rolling lumpy stratocumulus mounds
 * - G: broken parallel twilight cloud streets / horizon bars
 * - B: dense multi-octave overcast / storm billows
 */
export function buildStratocumulusDeckTex(size = 256): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const fx = x / size;
      const fy = y / size;
      const b = BAYER4[(y & 3) * 4 + (x & 3)] / 16 - 0.5;

      const warpX = tileableValueNoise(fx * 3, fy * 3, 3, 8111) * 0.55;
      const warpY = tileableValueNoise(fx * 3 + 1.7, fy * 3 + 0.9, 3, 8221) * 0.55;
      const n1 = tileableValueNoise((fx + warpX * 0.25) * 5, (fy + warpY * 0.25) * 5, 5, 8317);
      const n2 = tileableValueNoise((fx + warpX * 0.15) * 10, (fy + warpY * 0.15) * 10, 10, 8423);
      const n3 = tileableValueNoise(fx * 20, fy * 20, 20, 8537);
      const val = Math.max(0, Math.min(1, n1 * 0.55 + n2 * 0.30 + n3 * 0.15));
      const qR = Math.round(Math.max(0, Math.min(1, val + b * 0.11)) * 5) / 5;

      // G: Broken twilight cloud streets / elongated horizontal stratocumulus bars
      const barWarp = tileableValueNoise(fx * 2, fy * 2, 2, 8627) * 0.36;
      const barBand = 0.5 + 0.5 * Math.sin(((fy + barWarp * 0.45) * 4.0 + fx * 1.0) * Math.PI * 2);
      const barBreak = tileableValueNoise((fx + barWarp * 0.2) * 6, (fy + barWarp * 0.1) * 8, 6, 8713, 8);
      const barRaw = Math.max(0, Math.min(1, barBand * 0.56 + barBreak * 0.44));
      const qG = Math.round(Math.max(0, Math.min(1, barRaw + b * 0.11)) * 5) / 5;

      // B: Broader anvil / sheet variation
      const sheet1 = tileableValueNoise((fx + warpY * 0.2) * 3, (fy + warpX * 0.2) * 3, 3, 8807);
      const sheetRaw = Math.max(0, Math.min(1, sheet1 * 0.62 + n2 * 0.38));
      const qB = Math.round(Math.max(0, Math.min(1, sheetRaw + b * 0.11)) * 5) / 5;

      const i = (y * size + x) * 4;
      data[i] = Math.round(qR * 255);
      data[i + 1] = Math.round(qG * 255);
      data[i + 2] = Math.round(qB * 255);
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/** Low-res 64×64 tileable PS1 quantized shade detail texture for 3D puff clusters. */
export function buildPuffSurfaceTex(size = 64): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const n1 = tileableValueNoise((x / size) * 4, (y / size) * 4, 4, 5501);
      const n2 = tileableValueNoise((x / size) * 8, (y / size) * 8, 8, 5623);
      const b = BAYER4[(y & 3) * 4 + (x & 3)] / 16 - 0.5;
      const q = Math.round(Math.max(0, Math.min(1, n1 * 0.65 + n2 * 0.35 + b * 0.12)) * 3) / 3;
      const v = Math.round((0.80 + q * 0.20) * 255);
      const i = (y * size + x) * 4;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/** Low-res 64×64 soft dithered cloud wisp puff for close flight-through effects. */
export function buildCloudWispTex(size = 64): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const half = size * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x - half) / half;
      const ny = (y - half) / half;
      const dist = Math.hypot(nx, ny * 1.15);
      const n = tileableValueNoise((x / size) * 4, (y / size) * 4, 4, 9311);
      const radial = Math.max(0, 1 - dist * (0.95 + (1 - n) * 0.38));
      const b = BAYER4[(y & 3) * 4 + (x & 3)] / 16 - 0.5;
      const a = Math.max(0, Math.min(1, radial * radial + b * 0.12));
      const i = (y * size + x) * 4;
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = Math.round(a * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

interface PuffVariantSpec {
  sx: number;
  sy: number;
  seed: number;
  flatBot: number;
  lobes: Array<{ ox: number; oy: number; r: number }>;
}

/**
 * Low-res 4×4 atlas (128×128 total, 32×32 per tile) of 16 distinct irregular PS1
 * cloud puff shapes covering cumulus crowns, stratocumulus bars, ragged storm skirts,
 * and feathery cirrus/altocumulus tufts.
 * - R: density (strictly 0 on 2px outer border so quad edges are invisible)
 * - G: subtle shade grit (0.90..1.0)
 */
export function buildCloudPuffAtlasTex(tileSize = 32): THREE.DataTexture {
  const cols = 4;
  const atlasSize = tileSize * cols;
  const data = new Uint8Array(atlasSize * atlasSize * 4);

  const variants: PuffVariantSpec[] = [
    // Row 0: Classic fluffy cumulus puffs (0..3)
    { sx: 0.96, sy: 0.98, seed: 3101, flatBot: 0.22, lobes: [
      { ox: 0.0, oy: 0.0, r: 0.68 }, { ox: -0.26, oy: 0.06, r: 0.52 },
      { ox: 0.26, oy: 0.06, r: 0.52 }, { ox: -0.04, oy: -0.22, r: 0.48 },
    ] },
    { sx: 0.98, sy: 0.96, seed: 3209, flatBot: 0.16, lobes: [
      { ox: -0.04, oy: 0.04, r: 0.64 }, { ox: 0.22, oy: -0.10, r: 0.52 },
      { ox: -0.24, oy: -0.10, r: 0.48 }, { ox: 0.02, oy: -0.24, r: 0.46 },
      { ox: 0.20, oy: 0.14, r: 0.46 },
    ] },
    { sx: 0.92, sy: 1.06, seed: 3313, flatBot: 0.26, lobes: [
      { ox: 0.0, oy: 0.04, r: 0.66 }, { ox: -0.28, oy: 0.04, r: 0.50 },
      { ox: 0.28, oy: 0.04, r: 0.50 }, { ox: 0.06, oy: -0.18, r: 0.46 },
    ] },
    { sx: 1.00, sy: 1.00, seed: 3433, flatBot: 0.14, lobes: [
      { ox: 0.02, oy: 0.0, r: 0.64 }, { ox: -0.22, oy: 0.12, r: 0.48 },
      { ox: 0.24, oy: -0.06, r: 0.46 }, { ox: -0.12, oy: -0.20, r: 0.48 },
    ] },
    // Row 1: Stratocumulus shelves & gentle flat-bottomed banks (4..7)
    { sx: 0.90, sy: 1.12, seed: 3517, flatBot: 0.30, lobes: [
      { ox: 0.0, oy: 0.06, r: 0.64 }, { ox: -0.32, oy: 0.06, r: 0.52 },
      { ox: 0.32, oy: 0.04, r: 0.52 }, { ox: 0.04, oy: -0.14, r: 0.46 },
    ] },
    { sx: 0.92, sy: 1.10, seed: 3623, flatBot: 0.28, lobes: [
      { ox: -0.16, oy: 0.02, r: 0.60 }, { ox: 0.20, oy: 0.04, r: 0.58 },
      { ox: -0.36, oy: 0.08, r: 0.44 }, { ox: 0.36, oy: 0.08, r: 0.44 },
    ] },
    { sx: 0.96, sy: 1.06, seed: 3739, flatBot: 0.24, lobes: [
      { ox: 0.0, oy: 0.08, r: 0.64 }, { ox: -0.26, oy: 0.0, r: 0.50 },
      { ox: 0.24, oy: -0.08, r: 0.48 }, { ox: -0.06, oy: -0.20, r: 0.44 },
    ] },
    { sx: 0.94, sy: 1.10, seed: 3847, flatBot: 0.32, lobes: [
      { ox: -0.10, oy: 0.06, r: 0.62 }, { ox: 0.18, oy: 0.06, r: 0.60 },
      { ox: 0.02, oy: -0.16, r: 0.52 },
    ] },
    // Row 2: Cohesive altocumulus puffs & soft wispy cirrus tufts (8..11)
    { sx: 0.92, sy: 1.16, seed: 3943, flatBot: 0.12, lobes: [
      { ox: -0.24, oy: -0.02, r: 0.54 }, { ox: 0.04, oy: 0.0, r: 0.58 },
      { ox: 0.28, oy: 0.04, r: 0.50 },
    ] },
    { sx: 0.96, sy: 1.08, seed: 4051, flatBot: 0.12, lobes: [
      { ox: -0.20, oy: 0.08, r: 0.50 }, { ox: 0.16, oy: -0.08, r: 0.52 },
      { ox: -0.06, oy: -0.08, r: 0.52 }, { ox: 0.22, oy: 0.10, r: 0.46 },
    ] },
    { sx: 0.90, sy: 1.18, seed: 4159, flatBot: 0.10, lobes: [
      { ox: -0.26, oy: -0.04, r: 0.52 }, { ox: 0.0, oy: 0.0, r: 0.56 },
      { ox: 0.28, oy: 0.04, r: 0.50 }, { ox: -0.08, oy: 0.12, r: 0.44 },
    ] },
    { sx: 0.94, sy: 1.12, seed: 4261, flatBot: 0.14, lobes: [
      { ox: 0.02, oy: 0.0, r: 0.60 }, { ox: -0.26, oy: -0.02, r: 0.48 },
      { ox: 0.28, oy: 0.02, r: 0.48 },
    ] },
    // Row 3: Dense billowing congestus domes & anvil crowns (12..15)
    { sx: 1.00, sy: 0.92, seed: 4373, flatBot: 0.16, lobes: [
      { ox: 0.0, oy: -0.08, r: 0.66 }, { ox: -0.22, oy: 0.08, r: 0.54 },
      { ox: 0.22, oy: 0.08, r: 0.54 }, { ox: 0.0, oy: -0.26, r: 0.48 },
    ] },
    { sx: 0.94, sy: 1.04, seed: 4481, flatBot: 0.20, lobes: [
      { ox: -0.10, oy: -0.04, r: 0.64 }, { ox: 0.22, oy: 0.02, r: 0.54 },
      { ox: -0.26, oy: 0.10, r: 0.48 }, { ox: 0.06, oy: -0.22, r: 0.50 },
    ] },
    { sx: 0.98, sy: 1.00, seed: 4591, flatBot: 0.14, lobes: [
      { ox: -0.16, oy: -0.10, r: 0.56 }, { ox: 0.18, oy: -0.08, r: 0.56 },
      { ox: 0.0, oy: 0.12, r: 0.56 }, { ox: -0.26, oy: 0.10, r: 0.44 },
    ] },
    { sx: 0.96, sy: 1.02, seed: 4691, flatBot: 0.20, lobes: [
      { ox: 0.0, oy: 0.02, r: 0.66 }, { ox: -0.24, oy: -0.08, r: 0.52 },
      { ox: 0.24, oy: -0.06, r: 0.50 }, { ox: 0.10, oy: 0.16, r: 0.46 },
    ] },
  ];

  const half = tileSize * 0.5;
  const margin = 2;

  for (let ty = 0; ty < cols; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      const v = variants[ty * cols + tx];
      for (let ly = 0; ly < tileSize; ly++) {
        for (let lx = 0; lx < tileSize; lx++) {
          const ax = tx * tileSize + lx;
          const ay = ty * tileSize + ly;
          const idx = (ay * atlasSize + ax) * 4;

          if (lx < margin || lx >= tileSize - margin || ly < margin || ly >= tileSize - margin) {
            data[idx] = 0;
            data[idx + 1] = 235;
            data[idx + 2] = 0;
            data[idx + 3] = 255;
            continue;
          }

          const nx = ((lx + 0.5 - half) / (half - margin)) * v.sx;
          const ny = ((ly + 0.5 - half) / (half - margin)) * v.sy;

          let field = 0;
          for (let k = 0; k < v.lobes.length; k++) {
            const lb = v.lobes[k];
            const dist = Math.hypot(nx - lb.ox, ny - lb.oy) / lb.r;
            const lobeVal = Math.max(0, 1 - dist);
            if (lobeVal > field) field = lobeVal;
            else field = Math.min(1, field + lobeVal * 0.28);
          }

          if (ny > 0.24) {
            field -= (ny - 0.24) * v.flatBot * 1.05;
          }

          const fx = (lx / tileSize) * 4;
          const fy = (ly / tileSize) * 4;
          const n1 = tileableValueNoise(fx, fy, 4, v.seed);
          const n2 = tileableValueNoise(fx * 2, fy * 2, 8, v.seed + 53);
          const edgeNoise = n1 * 0.62 + n2 * 0.38;

          const borderDist = Math.min(lx - margin, tileSize - 1 - margin - lx, ly - margin, tileSize - 1 - margin - ly);
          const borderFade = Math.min(1, borderDist / 2.8);

          const rawDensity = (field * 1.38 - (1 - edgeNoise) * 0.26) * borderFade;
          const density = Math.max(0, Math.min(1, rawDensity));
          const grit = 0.90 + n2 * 0.10;

          data[idx] = Math.round(density * 255);
          data[idx + 1] = Math.round(grit * 255);
          data[idx + 2] = Math.round(density * 255);
          data[idx + 3] = 255;
        }
      }
    }
  }

  const tex = new THREE.DataTexture(data, atlasSize, atlasSize, THREE.RGBAFormat);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}
