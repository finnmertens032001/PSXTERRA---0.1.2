import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { QualityGuard } from '../core/quality';
import { applyPreset, createDefaultOptions } from '../storage/optionsStore';
import {
  BIOME_GRASS,
  BIOME_ROCK,
  BANK_NONE,
} from '../terrain/mapTypes';
import { computeCarpathianAlpineRgb } from '../world/alpineZones';
import {
  FOREST_TYPE_BROADLEAF,
  FOREST_TYPE_NONE,
  FOREST_TYPE_PINE_HEATH,
  FOREST_TYPE_GROUND_TINTS,
  getBiomeViewColor,
} from '../world/biomeEcology';

describe('Fresh green mountain slopes, cool non-striped cliffs, and shadows', () => {
  it('renders alpine gentle slopes in muted green shades (never brown or neon, maxChannel < 165)', () => {
    for (const p of [0.1, 0.35, 0.55, 0.85]) {
      const [r, g, b] = computeCarpathianAlpineRgb({
        slope: 0.14,
        ridgeCurv: 0.0,
        subalpineWeight: 0.0,
        alpineWeight: 1.0,
        patchNoise01: p,
        detailNoise01: 0.5,
        streakNoise01: 0.4,
      });
      expect(g).toBeGreaterThan(r);
      expect(g).toBeGreaterThan(b);
      expect(Math.max(r, g, b)).toBeLessThan(165);
    }
  });

  it('renders steep alpine rock as cool grey (b >= r, maxChannel < 165)', () => {
    const [r, g, b] = computeCarpathianAlpineRgb({
      slope: 1.4,
      ridgeCurv: 0.4,
      subalpineWeight: 0.0,
      alpineWeight: 1.0,
      patchNoise01: 0.5,
      detailNoise01: 0.5,
      streakNoise01: 0.7,
    });
    expect(b).toBeGreaterThanOrEqual(r);
    expect(g).toBeGreaterThanOrEqual(r);
    expect(Math.max(r, g, b)).toBeLessThan(165);
  });

  it('keeps ecology ground tints mossy green-brown without sandy/orange washes', () => {
    expect(FOREST_TYPE_GROUND_TINTS[FOREST_TYPE_PINE_HEATH][1]).toBeGreaterThan(
      FOREST_TYPE_GROUND_TINTS[FOREST_TYPE_PINE_HEATH][0],
    );
    expect(FOREST_TYPE_GROUND_TINTS[FOREST_TYPE_BROADLEAF][1]).toBeGreaterThan(
      FOREST_TYPE_GROUND_TINTS[FOREST_TYPE_BROADLEAF][0],
    );
  });

  it('matches 2D/3D preview colours for fresh green grass and cool grey rock', () => {
    const grass = getBiomeViewColor(BIOME_GRASS, BANK_NONE, 0, FOREST_TYPE_NONE, 0, false);
    const rock = getBiomeViewColor(BIOME_ROCK, BANK_NONE, 0, FOREST_TYPE_NONE, 0, false);
    expect(grass[1]).toBeGreaterThan(grass[0]);
    expect(grass[1]).toBeGreaterThan(grass[2]);
    expect(rock[2]).toBeGreaterThanOrEqual(rock[0]);
  });

  it('removes horizontal stripe bands from cliff texture generation', () => {
    const cliffSrc = readFileSync(resolve('src/textures/cliff.ts'), 'utf8');
    expect(cliffSrc).not.toContain('(y / size) * 14');
    expect(cliffSrc).not.toContain('3, 14, 2111');
  });

  it('removes warm satellite tinting and brown russet litter from biomeTerrainShader', () => {
    const shaderSrc = readFileSync(resolve('src/terrain/biomeTerrainShader.ts'), 'utf8');
    expect(shaderSrc).not.toContain('vec3(1.24, 0.96, 0.68)');
    expect(shaderSrc).not.toContain('vec3(1.26, 0.96, 0.64)');
    expect(shaderSrc).not.toContain('vec3(1.06, 0.82, 0.56)');
    expect(shaderSrc).not.toContain('vec3(0.45, 0.40, 0.22)');
    expect(shaderSrc).not.toContain('vec3(1.06, 0.98, 0.86)');
    expect(shaderSrc).toContain('sampleMeadowGrassLayered');
    expect(shaderSrc).toContain('chromaTint.r = min(chromaTint.r, chromaTint.g * 1.03)');
  });

  it('removes crepuscular sun rays from Sunny Glade FX while keeping pollen motes', () => {
    const gladeSrc = readFileSync(resolve('src/world/sunnyGladeFx.ts'), 'utf8');
    expect(gladeSrc).not.toContain('RAY_VERT');
    expect(gladeSrc).not.toContain('RAY_FRAG');
    expect(gladeSrc).not.toContain('rayGeo');
    expect(gladeSrc).not.toContain('this.rays');
    expect(gladeSrc).toContain('MOTE_VERT');
    expect(gladeSrc).toContain('MOTE_FRAG');
  });

  it('replaces daytime blob shadows with real directional sun shadows across presets and quality guard', () => {
    const def = createDefaultOptions();
    expect(applyPreset(def, 'low').graphics.shadows).toBe('low');
    expect(applyPreset(def, 'medium').graphics.shadows).toBe('medium');
    expect(applyPreset(def, 'high').graphics.shadows).toBe('high');

    const wmSrc = readFileSync(resolve('src/world/worldManager.ts'), 'utf8');
    expect(wmSrc).toContain('this.blobShadows.update(false, null, []');
    expect(wmSrc).not.toContain('this.blobShadows.update(\n        true');
    expect(wmSrc).toContain('this.blobShadows.updateTorchProps');

    const q = new QualityGuard(2, 50, 0.5, 'REAL', 2);
    const step = () => {
      for (let i = 0; i < 20; i++) {
        const res = q.sample(0.05, true);
        if (res) return res;
      }
      return null;
    };
    step(); // life off
    step(); // cloud 1
    step(); // cloud 0
    const sShadow = step();
    expect(sShadow?.shadowMode).toBe('OFF');
  });
});
