/**
 * Procedural 128x128 side-projected cliff strata texture: cracked stone, vertical
 * fracture seams, moss streaks, and baked shadow bands (NearestFilter).
 */

import * as THREE from 'three';
import { hash2D, tileableNoise2D } from '../core/noise';
import { STONE_PALETTE } from '../style/palettes';
import { applyGrime, finalizePixelTexture, makeCanvas } from './texUtils';

export function createCliffTexture(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const u = x / size;
      const v = y / size;
      const warpX = (tileableNoise2D(u * 3, v * 3, 3, 3, 2101) - 0.5) * 0.55;
      const warpY = (tileableNoise2D(u * 3 + 0.4, v * 3 + 0.7, 3, 3, 2107) - 0.5) * 0.55;
      // Organic blocky rock facets (no repeating horizontal stripes)
      const rockMass = tileableNoise2D(u * 4 + warpX, v * 4 + warpY, 4, 4, 2111);
      const rockDetail = tileableNoise2D(u * 8 - warpY, v * 7 + warpX, 8, 7, 2113);
      const fissureA = tileableNoise2D(u * 7 + warpX * 0.7, v * 5 + warpY * 0.7, 7, 5, 2129);
      const fissureB = tileableNoise2D(u * 5 - warpY * 0.6, v * 8 + warpX * 0.6, 5, 8, 2131);
      const isCrack = Math.abs(fissureA - 0.5) < 0.026 || Math.abs(fissureB - 0.5) < 0.022;
      const grit = (hash2D(x, y, 2137) - 0.5) * 18;
      // Natural green moss pockets along crevices & upper ledges
      const mossNoise = tileableNoise2D(u * 5, v * 5, 5, 5, 2153);
      const mossStreak = fissureA > 0.66 && mossNoise > 0.52 ? 16 : mossNoise > 0.74 ? 10 : 0;

      const shade = isCrack ? 34 : 68 + rockMass * 36 + rockDetail * 24 + grit;
      d[idx] = Math.max(0, Math.min(255, shade - 3 - mossStreak * 0.45));
      d[idx + 1] = Math.max(0, Math.min(255, shade + 1 + mossStreak));
      d[idx + 2] = Math.max(0, Math.min(255, shade + 5 - mossStreak * 0.45));
      d[idx + 3] = 255;
    }
  }
  applyGrime(d, size, size, 2143, 0.30);
  ctx.putImageData(img, 0, 0);
  const tex = finalizePixelTexture(canvas, ctx, STONE_PALETTE, 0.45, 36, true, true);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}
