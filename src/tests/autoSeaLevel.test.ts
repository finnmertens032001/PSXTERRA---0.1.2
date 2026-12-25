import { describe, expect, it } from 'vitest';
import { computeSuggestedSeaLevel } from '../terrain/autoSeaLevel';
import { DEFAULT_MAP_SLIDERS } from '../terrain/mapTypes';

describe('autoSeaLevel and default water toggles', () => {
  it('defaults autoOcean and autoRivers to false', () => {
    expect(DEFAULT_MAP_SLIDERS.autoOcean).toBe(false);
    expect(DEFAULT_MAP_SLIDERS.autoRivers).toBe(false);
    expect(DEFAULT_MAP_SLIDERS.seaLevelEnabled).toBe(false);
  });

  it('picks the minimal sea-level offset matching a real coastal ocean without flooding inland', () => {
    const g = 64;
    const heights = new Float32Array(g * g);
    const oceanMask = new Uint8Array(g * g);
    for (let z = 0; z < g; z++) {
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        if (x < 28) {
          heights[i] = 0.0;
          oceanMask[i] = 1;
        } else {
          heights[i] = 1.4 + (x - 28) * 1.1;
        }
      }
    }
    const res = computeSuggestedSeaLevel({
      heights,
      gridSize: g,
      minElev: 0,
      maxElev: 41,
      oceanMask,
      maskSize: g,
    });
    expect(res).not.toBeNull();
    expect(res!.kind).toBe('ocean');
    expect(res!.enabled).toBe(true);
    expect(res!.offsetM).toBeGreaterThanOrEqual(0.5);
    expect(res!.offsetM).toBeLessThanOrEqual(1.5);
  });

  it('detects a large flat elevated lake like Lake Balaton and sets minimal offset just above surface', () => {
    const g = 64;
    const heights = new Float32Array(g * g);
    const inlandWaterMask = new Uint8Array(g * g);
    for (let z = 0; z < g; z++) {
      for (let x = 0; x < g; x++) {
        const i = z * g + x;
        if (z > 36 && x > 6 && x < 58) {
          heights[i] = 104.0 + ((x + z) % 3) * 0.1;
          inlandWaterMask[i] = 1;
        } else {
          heights[i] = 106.5 + Math.max(0, 36 - z) * 1.2;
        }
      }
    }
    const res = computeSuggestedSeaLevel({
      heights,
      gridSize: g,
      minElev: 104.0,
      maxElev: 150.0,
      inlandWaterMask,
      maskSize: g,
    });
    expect(res).not.toBeNull();
    expect(res!.kind).toBe('lake');
    expect(res!.offsetM).toBeGreaterThanOrEqual(0.5);
    expect(res!.offsetM).toBeLessThanOrEqual(2.0);
  });

  it('returns null for dry land or tiny ponds so sea level stays OFF', () => {
    const g = 64;
    const heights = new Float32Array(g * g).fill(240);
    const inlandWaterMask = new Uint8Array(g * g);
    // Tiny 4x4 pond (~0.39% of map)
    for (let z = 20; z < 24; z++) {
      for (let x = 20; x < 24; x++) {
        inlandWaterMask[z * g + x] = 1;
        heights[z * g + x] = 238;
      }
    }
    const res = computeSuggestedSeaLevel({
      heights,
      gridSize: g,
      minElev: 238,
      maxElev: 310,
      inlandWaterMask,
      maskSize: g,
    });
    expect(res).toBeNull();
  });
});
