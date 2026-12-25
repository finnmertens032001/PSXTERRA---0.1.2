import { describe, expect, it } from 'vitest';
import { createWorldOrigin, tileKey } from '../core/geo';
import type { RgbaImage } from '../data/types';
import { buildBiomeAndColorTemplate } from '../terrain/biomeMask';
import { buildRiversAndCarve } from '../terrain/flowHydrology';
import { buildForestFieldFromBiomeMaskPure } from '../terrain/bakedForestBuilder';
import {
  BANK_SANDY_MUD,
  BIOME_FOREST,
  BIOME_GRASS,
  BIOME_WATER,
  DEFAULT_MAP_SLIDERS,
} from '../terrain/mapTypes';
import { sampleGroundBiomePixel } from '../textures/groundData';
import { computeMapEcology } from '../world/biomeEcology';

function buildSyntheticScene(opts: {
  lat: number;
  lon: number;
  sizeM: number;
  gridSize: number;
  heightAt: (wx: number, wz: number) => number;
  pixelColor: (wx: number, wz: number, elev: number) => [number, number, number];
}) {
  const { lat, lon, sizeM, gridSize, heightAt, pixelColor } = opts;
  const zoom = 14;
  const origin = createWorldOrigin(lat, lon, zoom);
  const half = sizeM * 0.5;
  const heights = new Float32Array(gridSize * gridSize);
  let minElev = Infinity;
  let maxElev = -Infinity;
  for (let z = 0; z < gridSize; z++) {
    const wz = -half + (z / (gridSize - 1)) * sizeM;
    for (let x = 0; x < gridSize; x++) {
      const wx = -half + (x / (gridSize - 1)) * sizeM;
      const h = heightAt(wx, wz);
      heights[z * gridSize + x] = h;
      if (h < minElev) minElev = h;
      if (h > maxElev) maxElev = h;
    }
  }

  const tx0 = Math.floor(origin.originTileX - half / origin.tileSizeM) - 1;
  const tx1 = Math.floor(origin.originTileX + half / origin.tileSizeM) + 1;
  const ty0 = Math.floor(origin.originTileY - half / origin.tileSizeM) - 1;
  const ty1 = Math.floor(origin.originTileY + half / origin.tileSizeM) + 1;
  const tilePx = 128;
  const tiles = new Map<string, RgbaImage>();

  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const data = new Uint8ClampedArray(tilePx * tilePx * 4);
      for (let py = 0; py < tilePx; py++) {
        const tyF = ty + (py + 0.5) / tilePx;
        const wz = (tyF - origin.originTileY) * origin.tileSizeM;
        for (let px = 0; px < tilePx; px++) {
          const txF = tx + (px + 0.5) / tilePx;
          const wx = (txF - origin.originTileX) * origin.tileSizeM;
          const elev = heightAt(wx, wz);
          const [r, g, b] = pixelColor(wx, wz, elev);
          const o = (py * tilePx + px) * 4;
          data[o] = r;
          data[o + 1] = g;
          data[o + 2] = b;
          data[o + 3] = 255;
        }
      }
      tiles.set(tileKey(zoom, tx, ty), { width: tilePx, height: tilePx, data });
    }
  }

  return { tiles, heights, minElev, maxElev, origin };
}

describe('sandy/muddy warm beaches and real-life lake shores', () => {
  it('detects smooth pale sandy/silty shores and olive inland lakes like Balaton/Tihany', () => {
    const sizeM = 1200;
    const g = 97;
    const scene = buildSyntheticScene({
      lat: 46.943214,
      lon: 18.132302,
      sizeM,
      gridSize: g,
      heightAt: (wx) => (wx < -180 ? 104 : Math.min(118, 104 + (wx + 180) * 0.018)),
      pixelColor: (wx) => {
        if (wx < -180) return [124, 134, 86]; // smooth olive-green lake water (Tihany/Balaton)
        if (wx < -90) return [192, 188, 174]; // smooth pale chalky sand / dried silt flat
        return [58, 92, 44]; // inland greenery / trees
      },
    });

    const tpl = buildBiomeAndColorTemplate(
      scene.tiles,
      scene.heights,
      g,
      sizeM,
      scene.minElev,
      scene.maxElev,
      scene.origin,
    );

    const tplSize = Math.round(Math.sqrt(tpl.sandyMudBeachMask.length));
    let inlandWaterCells = 0;
    let oceanCells = 0;
    let sandyMudShoreCells = 0;
    let shoreTotal = 0;
    const half = sizeM * 0.5;
    for (let z = 0; z < tplSize; z++) {
      for (let x = 0; x < tplSize; x++) {
        const i = z * tplSize + x;
        const wx = -half + (x / (tplSize - 1)) * sizeM;
        if (tpl.inlandWaterMask[i] === 1) inlandWaterCells++;
        if (tpl.oceanMask[i] === 1) oceanCells++;
        if (wx > -170 && wx < -105) {
          shoreTotal++;
          if (tpl.sandyMudBeachMask[i] === 1) sandyMudShoreCells++;
        }
      }
    }

    expect(inlandWaterCells).toBeGreaterThan(200);
    expect(oceanCells).toBe(0); // inland lake at ~104m stays out of oceanMask
    expect(sandyMudShoreCells / Math.max(1, shoreTotal)).toBeGreaterThan(0.6);
  });

  it('does not classify crisp high-contrast Croatian limestone shores as sandyMudBeachMask', () => {
    const sizeM = 1200;
    const g = 97;
    const scene = buildSyntheticScene({
      lat: 44.761,
      lon: 13.927,
      sizeM,
      gridSize: g,
      heightAt: (wx) => (wx < -220 ? 0 : Math.min(28, (wx + 220) * 0.045)),
      pixelColor: (wx, wz) => {
        if (wx < -220) return [18, 92, 118];
        if (wx < -130) {
          const crack = ((Math.round(wx / 18) + Math.round(wz / 18)) & 1) === 0 ? -24 : 0;
          return [184 + crack, 181 + crack, 173 + crack];
        }
        return [54, 82, 40];
      },
    });

    const tpl = buildBiomeAndColorTemplate(
      scene.tiles,
      scene.heights,
      g,
      sizeM,
      scene.minElev,
      scene.maxElev,
      scene.origin,
    );

    const tplSize = Math.round(Math.sqrt(tpl.sandyMudBeachMask.length));
    let shoreTotal = 0;
    let sandyMudHits = 0;
    const half = sizeM * 0.5;
    for (let z = 0; z < tplSize; z++) {
      for (let x = 0; x < tplSize; x++) {
        const i = z * tplSize + x;
        const wx = -half + (x / (tplSize - 1)) * sizeM;
        if (wx > -190 && wx < -140) {
          shoreTotal++;
          if (tpl.sandyMudBeachMask[i] === 1) sandyMudHits++;
        }
      }
    }

    expect(sandyMudHits / Math.max(1, shoreTotal)).toBeLessThan(0.15);
  });

  it('generates wide BANK_SANDY_MUD dry beach and shallow submerged bed along flat sandy shores', () => {
    const g = 129;
    const sizeM = 512;
    const spacingM = sizeM / (g - 1);
    const half = sizeM * 0.5;
    const heights = new Float32Array(g * g);
    const biomeMask = new Uint8Array(g * g);
    const oceanMask = new Uint8Array(g * g);
    const sandyMudBeachMask = new Uint8Array(g * g);

    for (let z = 0; z < g; z++) {
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        const wx = -half + x * spacingM;
        if (wx < -80) {
          heights[i] = Math.max(-6, (wx + 80) * 0.045);
          biomeMask[i] = BIOME_WATER;
          oceanMask[i] = 1;
        } else {
          heights[i] = Math.min(10, (wx + 80) * 0.032);
          biomeMask[i] = wx < -10 ? BIOME_GRASS : BIOME_FOREST;
          if (wx < -4) sandyMudBeachMask[i] = 1;
        }
      }
    }

    const res = buildRiversAndCarve(
      null,
      heights,
      biomeMask,
      g,
      sizeM,
      spacingM,
      -6,
      10,
      { ...DEFAULT_MAP_SLIDERS, autoOcean: true, autoRivers: false, seaLevelEnabled: false },
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      { oceanMask, oceanMaskSize: g, sandyMudBeachMask, sandyMudBeachMaskSize: g, lat: 46.943 },
    );

    let dryCount = 0;
    let bedCount = 0;
    let maxDryDistM = 0;
    for (let z = 8; z < g - 8; z++) {
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        const wx = -half + x * spacingM;
        const bk = res.bankMask[i];
        const bw = res.bankWeight[i];
        const active = bw > 0.12 && bw <= 1.0 ? true : bw > 30;
        if (!active || bk !== BANK_SANDY_MUD) continue;
        if (wx < -80) {
          bedCount++;
        } else {
          dryCount++;
          const dist = wx + 80;
          if (dist > maxDryDistM) maxDryDistM = dist;
        }
      }
    }

    expect(dryCount).toBeGreaterThan(200);
    expect(bedCount).toBeGreaterThan(80);
    expect(maxDryDistM).toBeGreaterThan(36);
  });

  it('keeps forest trees well back from BANK_SANDY_MUD beaches while interior forest spawns', () => {
    const g = 65;
    const sizeM = 512;
    const spacingM = sizeM / (g - 1);
    const half = sizeM * 0.5;
    const heights = new Float32Array(g * g);
    const biomeMask = new Uint8Array(g * g);
    const oceanMask = new Uint8Array(g * g);
    const bankMask = new Uint8Array(g * g);
    const bankWeight = new Uint8Array(g * g);
    const waterSurface = new Float32Array(g * g).fill(NaN);

    for (let z = 0; z < g; z++) {
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        const wx = -half + x * spacingM;
        if (wx < -120) {
          heights[i] = 0;
          biomeMask[i] = BIOME_WATER;
          oceanMask[i] = 1;
          waterSurface[i] = 0.5;
        } else if (wx < -50) {
          heights[i] = 0.8 + (wx + 120) * 0.02;
          biomeMask[i] = BIOME_FOREST;
          bankMask[i] = BANK_SANDY_MUD;
          bankWeight[i] = Math.round(230 - ((wx + 120) / 70) * 140);
        } else {
          heights[i] = 2.4 + (wx + 50) * 0.04;
          biomeMask[i] = BIOME_FOREST;
        }
      }
    }

    const eco = computeMapEcology({
      heights,
      gridSize: g,
      sizeM,
      biomeMask,
      bankMask,
      bankWeight,
      activeWaterSurface: waterSurface,
      oceanMask,
      oceanMaskSize: g,
      lat: 46.943,
      lon: 18.132,
      treeLineM: 1800,
      outSize: 64,
    });

    const field = buildForestFieldFromBiomeMaskPure({
      lat: 46.943,
      lon: 18.132,
      sizeM,
      halfM: half,
      gridSize: g,
      spacingM,
      heights,
      activeWaterSurface: waterSurface,
      waterSdfSize: 0,
      biomeMask,
      bankMask,
      bankWeight,
      treeLineM: 1800,
      ecology: eco,
    });

    let nearChecked = 0;
    for (let z = 0; z < field.size; z++) {
      for (let x = 0; x < field.size; x++) {
        const wx = -half + (x / (field.size - 1)) * sizeM;
        if (wx > -118 && wx < -95) {
          nearChecked++;
          const idx = z * field.size + x;
          expect(field.density[idx]).toBe(0);
        }
      }
    }

    expect(nearChecked).toBeGreaterThan(100);
    expect(field.coverage).toBeGreaterThan(0.05);
  });

  it('produces varied pale sand and cracked mudflat PS1 pixels without pure white clipping', () => {
    const sandLums = new Set<number>();
    const mudLums = new Set<number>();
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const [sr, sg, sb] = sampleGroundBiomePixel('sand', x, y, 128);
        const [mr, mg, mb] = sampleGroundBiomePixel('mud', x, y, 128);
        expect(Math.max(sr, sg, sb)).toBeLessThanOrEqual(210);
        expect(Math.max(mr, mg, mb)).toBeLessThanOrEqual(210);
        sandLums.add(Math.round((sr + sg + sb) / 3));
        mudLums.add(Math.round((mr + mg + mb) / 3));
      }
    }
    expect(sandLums.size).toBeGreaterThan(10);
    expect(mudLums.size).toBeGreaterThan(15);
  });

  it('generates progressive lake/ocean depth and BANK_SANDY_MUD beach & shallow bed when manual sea level is raised', () => {
    const g = 129;
    const sizeM = 1024;
    const spacingM = sizeM / (g - 1);
    const half = sizeM * 0.5;
    const heights = new Float32Array(g * g);
    const biomeMask = new Uint8Array(g * g);

    // Simulate Lake Balaton basin sitting around 104 m with flat surrounding land rising gently from 104 m to 118 m
    for (let z = 0; z < g; z++) {
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        const wx = -half + x * spacingM;
        if (wx < 0) {
          heights[i] = 104;
          biomeMask[i] = BIOME_GRASS;
        } else {
          heights[i] = Math.min(118, 104 + wx * 0.025);
          biomeMask[i] = wx < 60 ? BIOME_GRASS : BIOME_FOREST;
        }
      }
    }

    const res = buildRiversAndCarve(
      null,
      heights,
      biomeMask,
      g,
      sizeM,
      spacingM,
      104,
      118,
      {
        ...DEFAULT_MAP_SLIDERS,
        autoOcean: false,
        autoRivers: false,
        seaLevelEnabled: true,
        seaLevelOffsetM: 3, // water surface at 107 m
      },
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      { lat: 46.943 },
    );

    const seaY = 107;
    let shallowDepthCount = 0;
    let midDepthCount = 0;
    let deepDepthCount = 0;
    let maxDepth = 0;
    let drySandyMud = 0;
    let shallowSandyMudBed = 0;
    let deepZonedBed = 0;

    for (let z = 8; z < g - 8; z++) {
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        const wSurf = res.waterSurface[i];
        const bk = res.bankMask[i];
        const bw = res.bankWeight[i];
        const active = bw > 0.12 && bw <= 1.0 ? true : bw > 30;
        if (Number.isFinite(wSurf) && Math.abs(wSurf - seaY) < 0.35) {
          const d = wSurf - res.heights[i];
          if (d > maxDepth) maxDepth = d;
          if (d >= 0.25 && d < 4.8) {
            shallowDepthCount++;
            if (active && bk === BANK_SANDY_MUD) shallowSandyMudBed++;
          } else if (d >= 4.8 && d < 12.0) {
            midDepthCount++;
          } else if (d >= 12.0) {
            deepDepthCount++;
            if (active && bk !== BANK_SANDY_MUD) deepZonedBed++;
          }
        } else if (active && bk === BANK_SANDY_MUD) {
          drySandyMud++;
        }
      }
    }

    expect(maxDepth).toBeGreaterThan(18);
    expect(shallowDepthCount).toBeGreaterThan(50);
    expect(midDepthCount).toBeGreaterThan(50);
    expect(deepDepthCount).toBeGreaterThan(50);
    expect(drySandyMud).toBeGreaterThan(120);
    expect(shallowSandyMudBed).toBeGreaterThan(50);
    expect(deepZonedBed).toBeGreaterThan(50);
  });

  it('keeps rocky coasts stony/gravelly while carving progressive depth when manual sea level is raised', () => {
    const g = 129;
    const sizeM = 1024;
    const spacingM = sizeM / (g - 1);
    const half = sizeM * 0.5;
    const heights = new Float32Array(g * g);
    const biomeMask = new Uint8Array(g * g);

    for (let z = 0; z < g; z++) {
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        const wx = -half + x * spacingM;
        if (wx < 0) {
          heights[i] = 0;
          biomeMask[i] = 3; // BIOME_ROCK
        } else {
          heights[i] = Math.min(30, wx * 0.06);
          biomeMask[i] = wx < 100 ? 3 : BIOME_FOREST;
        }
      }
    }

    const res = buildRiversAndCarve(
      null,
      heights,
      biomeMask,
      g,
      sizeM,
      spacingM,
      0,
      30,
      {
        ...DEFAULT_MAP_SLIDERS,
        autoOcean: false,
        autoRivers: false,
        seaLevelEnabled: true,
        seaLevelOffsetM: 3,
      },
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      { lat: 44.761 },
    );

    let maxDepth = 0;
    let stonyDry = 0;
    let sandyMudDry = 0;
    for (let z = 8; z < g - 8; z++) {
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        const wSurf = res.waterSurface[i];
        if (Number.isFinite(wSurf)) {
          const d = wSurf - res.heights[i];
          if (d > maxDepth) maxDepth = d;
        } else {
          const bw = res.bankWeight[i];
          const active = bw > 0.12 && bw <= 1.0 ? true : bw > 30;
          if (!active) continue;
          if (res.bankMask[i] === 1 || res.bankMask[i] === 4) stonyDry++;
          if (res.bankMask[i] === BANK_SANDY_MUD) sandyMudDry++;
        }
      }
    }

    expect(maxDepth).toBeGreaterThan(18);
    expect(stonyDry).toBeGreaterThan(120);
    expect(sandyMudDry).toBe(0);
  });

  it('keeps sandy/muddy beaches free of enclosed green holes, L-shapes, rectangular loops, and mound dots', () => {
    const g = 129;
    const sizeM = 512;
    const spacingM = sizeM / (g - 1);
    const half = sizeM * 0.5;
    const heights = new Float32Array(g * g);
    const biomeMask = new Uint8Array(g * g);
    const sandyMudBeachMask = new Uint8Array(g * g);

    for (let z = 0; z < g; z++) {
      const wz = -half + z * spacingM;
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        const wx = -half + x * spacingM;
        if (wx < -120) {
          heights[i] = 104;
          biomeMask[i] = BIOME_GRASS;
        } else {
          let h = 106.2 + (wx + 120) * 0.014;
          // 90-degree L-shaped raised berm/seawall inside the beach (wx in [-104..-64])
          const inLArm1 = wx >= -100 && wx <= -92 && wz >= -120 && wz <= -60;
          const inLArm2 = wx >= -100 && wx <= -64 && wz >= -68 && wz <= -60;
          // Closed rectangular raised loop inside the beach
          const inRectBorder =
            wx >= -96 &&
            wx <= -68 &&
            wz >= 16 &&
            wz <= 52 &&
            (wx <= -88 || wx >= -76 || wz <= 24 || wz >= 44);
          // Two small circular mounds inside the beach (like DSM bumps)
          const dMoundA = Math.hypot(wx + 88, wz + 16);
          const dMoundB = Math.hypot(wx + 88, wz - 96);
          if (inLArm1 || inLArm2 || inRectBorder) h += 9.5;
          if (dMoundA <= 8) h += 9.0;
          if (dMoundB <= 8) h += 9.0;
          heights[i] = h;
          biomeMask[i] = wx < -20 ? BIOME_GRASS : BIOME_FOREST;
          if (wx < -30) sandyMudBeachMask[i] = 1;
        }
      }
    }

    const res = buildRiversAndCarve(
      null,
      heights,
      biomeMask,
      g,
      sizeM,
      spacingM,
      104,
      125,
      {
        ...DEFAULT_MAP_SLIDERS,
        autoOcean: false,
        autoRivers: false,
        seaLevelEnabled: true,
        seaLevelOffsetM: 2, // water surface at 106 m
      },
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      { sandyMudBeachMask, sandyMudBeachMaskSize: g, lat: 46.982 },
    );

    let checked = 0;
    let greenHoles = 0;
    let inlandDryChecked = 0;
    let inlandDrySand = 0;
    for (let z = 8; z < g - 8; z++) {
      const wz = -half + z * spacingM;
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        const wx = -half + x * spacingM;
        const bk = res.bankMask[i];
        const bw = res.bankWeight[i];
        if (wx >= -104 && wx <= -72 && Math.abs(wz) <= 130) {
          checked++;
          if (bk !== BANK_SANDY_MUD || bw < 0.2) greenHoles++;
        } else if (wx > 20) {
          inlandDryChecked++;
          if (bw > 0.05) inlandDrySand++;
        }
      }
    }

    expect(checked).toBeGreaterThan(200);
    expect(greenHoles).toBe(0);
    expect(inlandDryChecked).toBeGreaterThan(200);
    expect(inlandDrySand).toBe(0);
  });
});
