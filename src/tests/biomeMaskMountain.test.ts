import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { latLonToTileFloat, tileKey } from '../core/geo';
import type { RgbaImage } from '../data/types';
import { buildBiomeAndColorTemplate } from '../terrain/biomeMask';
import { createCenteredOrigin } from '../terrain/heightfield';
import {
  BIOME_FOREST,
  BIOME_GRASS,
  BIOME_ROCK,
  BIOME_SAND,
  BIOME_SOIL,
  MAP_DATA_VERSION,
} from '../terrain/mapTypes';
import { estimateTreeLineM } from '../world/biomeEcology';

function makeSolidImagery(
  lat: number,
  lon: number,
  sizeM: number,
  colorFn: (xFrac: number, zFrac: number) => [number, number, number],
  z = 13,
) {
  const origin = createCenteredOrigin(lat, lon, z);
  const half = sizeM * 0.5;
  const c = latLonToTileFloat(lat, lon, z);
  const minX = Math.floor(c.x - half / origin.tileSizeM) - 1;
  const maxX = Math.floor(c.x + half / origin.tileSizeM) + 1;
  const minY = Math.floor(c.y - half / origin.tileSizeM) - 1;
  const maxY = Math.floor(c.y + half / origin.tileSizeM) + 1;

  const tiles = new Map<string, RgbaImage>();
  for (let ty = minY; ty <= maxY; ty++) {
    for (let tx = minX; tx <= maxX; tx++) {
      const data = new Uint8ClampedArray(256 * 256 * 4);
      for (let py = 0; py < 256; py++) {
        const wz = (ty + (py + 0.5) / 256 - c.y) * origin.tileSizeM;
        const zFrac = Math.min(1, Math.max(0, (wz + half) / sizeM));
        for (let px = 0; px < 256; px++) {
          const wx = (tx + (px + 0.5) / 256 - c.x) * origin.tileSizeM;
          const xFrac = Math.min(1, Math.max(0, (wx + half) / sizeM));
          const [r, g, b] = colorFn(xFrac, zFrac);
          const o = (py * 256 + px) * 4;
          data[o] = r;
          data[o + 1] = g;
          data[o + 2] = b;
          data[o + 3] = 255;
        }
      }
      tiles.set(tileKey(z, tx, ty), { width: 256, height: 256, data });
    }
  }
  return { origin, tiles };
}

function makeRampHeights(g: number, sizeM: number, baseElev: number, slopeDeg: number): {
  heights: Float32Array;
  minElev: number;
  maxElev: number;
} {
  const heights = new Float32Array(g * g);
  const tanS = Math.tan((slopeDeg * Math.PI) / 180);
  let minElev = Infinity;
  let maxElev = -Infinity;
  for (let z = 0; z < g; z++) {
    for (let x = 0; x < g; x++) {
      const h = baseElev + (x / (g - 1)) * sizeM * tanS;
      heights[z * g + x] = h;
      if (h < minElev) minElev = h;
      if (h > maxElev) maxElev = h;
    }
  }
  return { heights, minElev, maxElev };
}

describe('Mountain forest biome classification & solid trunk guards', () => {
  it('computes realistic Northern Limestone Alps treeline for Hinterstoder and bumps MAP_DATA_VERSION to 13', () => {
    expect(MAP_DATA_VERSION).toBe(13);
    const tl = estimateTreeLineM(47.69411);
    expect(tl).toBeGreaterThanOrEqual(1750);
    expect(tl).toBeLessThanOrEqual(1900);
  });

  it('classifies warm/autumn-tinted mountain forest as FOREST, never SOIL', () => {
    const lat = 47.69411;
    const lon = 14.09286;
    const sizeM = 1024;
    const g = 65;
    const { heights, minElev, maxElev } = makeRampHeights(g, sizeM, 900, 26);
    const { origin, tiles } = makeSolidImagery(lat, lon, sizeM, (xf, zf) => {
      // Simulate grainy warm-tinted spruce/beech canopy matching Hinterstoder sample RGBs
      const noise = Math.sin(xf * 180) * Math.cos(zf * 180) * 14;
      if (xf < 0.33) return [Math.round(79 + noise), Math.round(66 + noise), Math.round(33 + noise * 0.4)];
      if (xf < 0.66) return [Math.round(88 + noise), Math.round(76 + noise), Math.round(35 + noise * 0.4)];
      return [Math.round(45 + noise * 0.6), Math.round(37 + noise * 0.5), Math.round(10 + noise * 0.2)];
    });

    const res = buildBiomeAndColorTemplate(tiles, heights, g, sizeM, minElev, maxElev, origin);
    let forest = 0;
    let soil = 0;
    let sand = 0;
    for (let i = 0; i < res.biomeMask.length; i++) {
      if (res.biomeMask[i] === BIOME_FOREST) forest++;
      if (res.biomeMask[i] === BIOME_SOIL) soil++;
      if (res.biomeMask[i] === BIOME_SAND) sand++;
    }
    expect(soil).toBe(0);
    expect(sand).toBe(0);
    expect(forest / res.biomeMask.length).toBeGreaterThan(0.9);
  });

  it('allows forest on 40° slopes below treeline and turns >52° sheer cliffs into rock', () => {
    const lat = 47.69411;
    const lon = 14.09286;
    const sizeM = 512;
    const g = 65;
    const { origin, tiles } = makeSolidImagery(lat, lon, sizeM, (xf, zf) => {
      const n = Math.sin(xf * 140) * Math.cos(zf * 140) * 8;
      return [Math.round(42 + n), Math.round(60 + n), Math.round(28 + n * 0.5)];
    });

    const steep = makeRampHeights(g, sizeM, 900, 40);
    const res40 = buildBiomeAndColorTemplate(tiles, steep.heights, g, sizeM, steep.minElev, steep.maxElev, origin);
    let forest40 = 0;
    for (let i = 0; i < res40.biomeMask.length; i++) {
      if (res40.biomeMask[i] === BIOME_FOREST) forest40++;
    }
    expect(forest40 / res40.biomeMask.length).toBeGreaterThan(0.95);

    const cliff = makeRampHeights(g, sizeM, 900, 56);
    const res56 = buildBiomeAndColorTemplate(tiles, cliff.heights, g, sizeM, cliff.minElev, cliff.maxElev, origin);
    let rock56 = 0;
    for (let i = 0; i < res56.biomeMask.length; i++) {
      if (res56.biomeMask[i] === BIOME_ROCK) rock56++;
    }
    expect(rock56 / res56.biomeMask.length).toBeGreaterThan(0.99);
  });

  it('never classifies high-altitude tan slopes as SAND and favors FOREST when filling unknown below treeline', () => {
    const lat = 47.69411;
    const lon = 14.09286;
    const sizeM = 1024;
    const g = 65;
    const { heights, minElev, maxElev } = makeRampHeights(g, sizeM, 1300, 27);
    const { origin, tiles } = makeSolidImagery(lat, lon, sizeM, (xf, zf) => {
      if (xf < 0.45) {
        const n = Math.sin(xf * 160) * Math.cos(zf * 160) * 10;
        return [Math.round(45 + n), Math.round(62 + n), Math.round(30 + n * 0.5)];
      }
      if (xf < 0.65) {
        // Cloud-bright unknown band below treeline
        return [230, 230, 232];
      }
      // Warm tan ground matching Hinterstoder (149,20) sample
      return [178, 165, 132];
    });

    const res = buildBiomeAndColorTemplate(tiles, heights, g, sizeM, minElev, maxElev, origin);
    let sand = 0;
    let forest = 0;
    let grass = 0;
    for (let i = 0; i < res.biomeMask.length; i++) {
      if (res.biomeMask[i] === BIOME_SAND) sand++;
      if (res.biomeMask[i] === BIOME_FOREST) forest++;
      if (res.biomeMask[i] === BIOME_GRASS) grass++;
    }
    expect(sand).toBe(0);
    expect(forest).toBeGreaterThan(0);
    expect(grass).toBeGreaterThan(0);
  });

  it('still detects genuine flat low-altitude bright warm SAND and strongly reddish bare SOIL', () => {
    const lat = 40.0;
    const lon = 14.0;
    const sizeM = 1024;
    const g = 65;
    const heights = new Float32Array(g * g).fill(4);
    const { origin, tiles } = makeSolidImagery(lat, lon, sizeM, (xf) => {
      if (xf < 0.5) return [214, 194, 148]; // bright warm flat beach sand
      return [118, 82, 54]; // genuine reddish-brown bare soil (negative nExg)
    });

    const res = buildBiomeAndColorTemplate(tiles, heights, g, sizeM, 0, 500, origin);
    let sand = 0;
    let soil = 0;
    for (let i = 0; i < res.biomeMask.length; i++) {
      if (res.biomeMask[i] === BIOME_SAND) sand++;
      if (res.biomeMask[i] === BIOME_SOIL) soil++;
    }
    expect(sand / res.biomeMask.length).toBeGreaterThan(0.4);
    expect(soil / res.biomeMask.length).toBeGreaterThan(0.4);
  });

  it('keeps mature crossed-plane trees solid, omits 3D trunk cylinders, and gates crown sway strictly to tiny trees/saplings', () => {
    const bakedSrc = readFileSync(resolve('src/world/bakedTreeRenderer.ts'), 'utf8');
    const vegSrc = readFileSync(resolve('src/world/vegetation.ts'), 'utf8');

    expect(bakedSrc).toContain("swayMaxH = 4.2");
    expect(bakedSrc).toMatch(/tinyMask = 1\.0 - smoothstep\([^,]+,[^,]+, length\(instanceMatrix\[1\]\.xyz\)\)/);
    expect(bakedSrc).not.toContain('this.t1Trunks');
    expect(bakedSrc).not.toContain('new THREE.CylinderGeometry');
    expect(bakedSrc).toContain("makeBakedTierMaterial(foliage.deadTree, this.uniforms, 'full', 0.0");

    // Legacy full-size tree materials keep swayAmp = 0.0 while saplings/dwarf pine retain gentle sway (no 3D trunk cylinders)
    expect(vegSrc).not.toContain('this.nearTrunks');
    expect(vegSrc).not.toContain('this.nearSaplingTrunks');
    expect(vegSrc).not.toContain('new THREE.CylinderGeometry');
    expect(vegSrc).toContain("this.coniferMat = makeFoliageBandMaterial(foliage.conifer, this.uniforms, 0.0, 'near')");
    expect(vegSrc).toContain("this.broadMat = makeFoliageBandMaterial(foliage.broadleaf, this.uniforms, 0.0, 'near')");
    expect(vegSrc).toContain("swayAmp > 0");
    expect(vegSrc).toMatch(/saplingConiferMat[\s\S]{0,120}0\.025/);
  });
});
