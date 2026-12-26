/**
 * Procedural 32x64 furrowed tree bark texture (NearestFilter, dark earthy palette).
 */

import * as THREE from 'three';
import { tileableNoise2D } from '../core/noise';
import { WOOD_PALETTE } from '../style/palettes';
import { applyGrime, finalizePixelTexture, makeCanvas } from './texUtils';

export function createBarkTexture(): THREE.CanvasTexture {
  const w = 32;
  const h = 64;
  const { canvas, ctx } = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    const v = y / h;
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const idx = (y * w + x) * 4;
      // Domain-warped organic vertical furrows (no horizontal brick/grid bands)
      const warp = tileableNoise2D(u * 4, v * 2, 4, 2, 1301);
      const ridgeA = tileableNoise2D(u * 8 + warp * 0.5, v * 3, 8, 3, 1327);
      const ridgeB = tileableNoise2D(u * 16, v * 5, 16, 5, 1361);
      const fiber = tileableNoise2D(u * 24, v * 4, 24, 4, 1381);
      const groove = Math.abs(Math.sin(u * Math.PI * 5 + warp * 3.2 + ridgeA * 1.1));
      const deepCrevice = groove < 0.20 ? -20 : 0;
      const barkBreak = ridgeB < 0.14 ? -9 : 0;
      const base =
        46 +
        groove * 42 +
        (ridgeA - 0.5) * 24 +
        (ridgeB - 0.5) * 16 +
        (fiber - 0.5) * 12 +
        deepCrevice +
        barkBreak;
      d[idx] = Math.max(0, Math.min(255, base + 12));
      d[idx + 1] = Math.max(0, Math.min(255, base));
      d[idx + 2] = Math.max(0, Math.min(255, base - 16));
      d[idx + 3] = 255;
    }
  }
  applyGrime(d, w, h, 1319, 0.26);
  ctx.putImageData(img, 0, 0);
  const tex = finalizePixelTexture(canvas, ctx, WOOD_PALETTE, 0.22, 24, true, true);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}
