/**
 * Procedural low-resolution PS1 cloud textures (nearest-filtered, quantized
 * shade bands, dithered edges) plus tileable shadow density texture for
 * ground cloud shadows, stratocumulus deck, sea-of-clouds, and drifting wisps.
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

/** Low-res 64×64 PS1 nearest-filtered cloud puff sprite for distant impostors. */
export function buildCloudPuffImpostorTex(size = 64): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const cx = size * 0.5;
  const cy = size * 0.54;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x - cx) / (size * 0.46);
      const ny = (y - cy) / (size * 0.36);
      // Flat bottom bias + lumpy cauliflower silhouette
      const botBias = ny > 0.15 ? (ny - 0.15) * 1.45 : 0;
      const angle = Math.atan2(ny, nx);
      const wobble =
        Math.sin(angle * 5.0 + 0.8) * 0.12 +
        Math.cos(angle * 3.0 - 0.4) * 0.10 +
        Math.sin(angle * 7.0 + 1.9) * 0.05;
      const d = Math.hypot(nx, ny + botBias) + wobble;
      const edge = 1.0 - Math.max(0, Math.min(1, (d - 0.50) / 0.46));
      const b = BAYER4[(y & 3) * 4 + (x & 3)] / 16 - 0.5;
      const alpha = edge + b * 0.22 > 0.34 ? 255 : 0;

      // Vertical shading band baked into R (base dark -> crown bright)
      const h = Math.max(0, Math.min(1, 0.55 - ny * 0.65));
      const band = Math.round(Math.max(0, Math.min(1, h + b * 0.14)) * 3) / 3;
      const shade = Math.round((0.40 + band * 0.60) * 255);
      // Rim mask in G (bright near upper & outer edge for cheap backlit glow)
      const rim = edge > 0.1 && edge < 0.72 && ny < 0.18 ? 255 : 0;

      const idx = (y * size + x) * 4;
      data[idx] = shade;
      data[idx + 1] = rim;
      data[idx + 2] = shade;
      data[idx + 3] = alpha;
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

/** Low-res 128×128 tileable PS1 nearest-filtered wispy cirrus streak sheet. */
export function buildCirrusStreakTex(size = 128): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Stretch along diagonal wind axis for long wispy streaks
      const u = (x / size) * 4;
      const v = (y / size) * 14;
      // Match X and Y wrap periods strictly so cirrus sheets tile seamlessly with zero cut lines
      const warp = tileableValueNoise(u, (y / size) * 4, 4, 7121, 4) * 2.1;
      const s1 = tileableValueNoise(u + warp * 0.35, v + warp, 4, 7213, 14);
      const s2 = tileableValueNoise(u * 2, v * 2 + warp * 0.6, 8, 7309, 28);
      const s3 = tileableValueNoise(u * 0.5 + 1.3, (y / size) * 7, 2, 7417, 7);
      const val = Math.max(0, Math.min(1, s1 * 0.52 + s2 * 0.28 + s3 * 0.20));
      const b = BAYER4[(y & 3) * 4 + (x & 3)] / 16 - 0.5;
      const band = Math.round(Math.max(0, Math.min(1, val + b * 0.10)) * 4) / 4;
      const c = Math.round(band * 255);
      const i = (y * size + x) * 4;
      data[i] = c;
      data[i + 1] = c;
      data[i + 2] = c;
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

/** Low-res 128×128 tileable PS1 nearest-filtered rolling stratocumulus / sea-of-clouds sheet. */
export function buildStratocumulusDeckTex(size = 128): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const fx = x / size;
      const fy = y / size;
      const warpX = tileableValueNoise(fx * 3, fy * 3, 3, 8111) * 0.55;
      const warpY = tileableValueNoise(fx * 3 + 1.7, fy * 3 + 0.9, 3, 8221) * 0.55;
      const n1 = tileableValueNoise((fx + warpX * 0.25) * 5, (fy + warpY * 0.25) * 5, 5, 8317);
      const n2 = tileableValueNoise((fx + warpX * 0.15) * 10, (fy + warpY * 0.15) * 10, 10, 8423);
      const n3 = tileableValueNoise(fx * 20, fy * 20, 20, 8537);
      // Billowy cellular mounds (inverted ridged profile)
      const val = Math.max(0, Math.min(1, n1 * 0.55 + n2 * 0.30 + n3 * 0.15));
      const b = BAYER4[(y & 3) * 4 + (x & 3)] / 16 - 0.5;
      const q = Math.round(Math.max(0, Math.min(1, val + b * 0.12)) * 5) / 5;
      const c = Math.round(q * 255);
      const i = (y * size + x) * 4;
      data[i] = c;
      data[i + 1] = c;
      data[i + 2] = c;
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

/**
 * Low-res 2×2 atlas (64×64 total, 32×32 per tile) of 4 distinct irregular PS1
 * smoke-puff noise blobs:
 * - R: density (1.0 dense core -> noisy broken edge -> strictly 0 on 2px outer border)
 * - G: very subtle shade grit (0.90..1.0) so overlapping puffs fuse into one mass
 */
export function buildCloudPuffAtlasTex(tileSize = 32): THREE.DataTexture {
  const atlasSize = tileSize * 2;
  const data = new Uint8Array(atlasSize * atlasSize * 4);

  const variants = [
    // 0: classic broad billowy puff (slightly flatter bottom)
    { sx: 1.0, sy: 1.08, seed: 3101, flatBot: 0.22, lobes: [
      { ox: 0.0, oy: -0.02, r: 0.62 },
      { ox: -0.28, oy: 0.08, r: 0.44 },
      { ox: 0.27, oy: 0.06, r: 0.45 },
      { ox: -0.06, oy: -0.26, r: 0.42 },
    ] },
    // 1: asymmetric towering cauliflower tuft
    { sx: 1.06, sy: 0.96, seed: 3209, flatBot: 0.14, lobes: [
      { ox: -0.06, oy: 0.06, r: 0.56 },
      { ox: 0.24, oy: -0.14, r: 0.44 },
      { ox: -0.26, oy: -0.12, r: 0.40 },
      { ox: 0.04, oy: -0.32, r: 0.36 },
      { ox: 0.22, oy: 0.18, r: 0.38 },
    ] },
    // 2: wide soft base/skirt puff
    { sx: 0.92, sy: 1.24, seed: 3313, flatBot: 0.30, lobes: [
      { ox: 0.0, oy: 0.04, r: 0.58 },
      { ox: -0.34, oy: 0.06, r: 0.42 },
      { ox: 0.34, oy: 0.04, r: 0.42 },
      { ox: 0.10, oy: -0.20, r: 0.38 },
    ] },
    // 3: compact irregular broken wisp-puff
    { sx: 1.08, sy: 1.04, seed: 3433, flatBot: 0.10, lobes: [
      { ox: 0.04, oy: 0.0, r: 0.54 },
      { ox: -0.24, oy: 0.18, r: 0.40 },
      { ox: 0.28, oy: -0.08, r: 0.36 },
      { ox: -0.16, oy: -0.24, r: 0.38 },
    ] },
  ];

  const half = tileSize * 0.5;
  const margin = 2;

  for (let ty = 0; ty < 2; ty++) {
    for (let tx = 0; tx < 2; tx++) {
      const v = variants[ty * 2 + tx];
      for (let ly = 0; ly < tileSize; ly++) {
        for (let lx = 0; lx < tileSize; lx++) {
          const ax = tx * tileSize + lx;
          const ay = ty * tileSize + ly;
          const idx = (ay * atlasSize + ax) * 4;

          // Strict 2px zero-density border so quad edges are 100% invisible
          if (lx < margin || lx >= tileSize - margin || ly < margin || ly >= tileSize - margin) {
            data[idx] = 0;
            data[idx + 1] = 235;
            data[idx + 2] = 0;
            data[idx + 3] = 255;
            continue;
          }

          const nx = ((lx + 0.5 - half) / (half - margin)) * v.sx;
          const ny = ((ly + 0.5 - half) / (half - margin)) * v.sy;

          // Multi-lobe organic silhouette (no plain circle)
          let field = 0;
          for (let k = 0; k < v.lobes.length; k++) {
            const lb = v.lobes[k];
            const dist = Math.hypot(nx - lb.ox, ny - lb.oy) / lb.r;
            const lobeVal = Math.max(0, 1 - dist);
            if (lobeVal > field) field = lobeVal;
            else field = Math.min(1, field + lobeVal * 0.18);
          }

          // Subtle flat underside bias
          if (ny > 0.25) {
            field -= (ny - 0.25) * v.flatBot * 1.1;
          }

          // Irregular warped noise to break edges into scattered cloud tufts
          const fx = (lx / tileSize) * 4;
          const fy = (ly / tileSize) * 4;
          const n1 = tileableValueNoise(fx, fy, 4, v.seed);
          const n2 = tileableValueNoise(fx * 2, fy * 2, 8, v.seed + 53);
          const edgeNoise = n1 * 0.62 + n2 * 0.38;

          // Taper smoothly to zero before reaching the outer border margin
          const borderDist = Math.min(lx - margin, tileSize - 1 - margin - lx, ly - margin, tileSize - 1 - margin - ly);
          const borderFade = Math.min(1, borderDist / 4.0);

          const rawDensity = (field * 1.28 - (1 - edgeNoise) * 0.42) * borderFade;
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

