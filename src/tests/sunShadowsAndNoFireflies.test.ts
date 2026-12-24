import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  computeEffectiveShadowDir,
  computeTexelSnappedOrigin,
  shouldRebakeSunShadow,
  SUN_REBAKE_ANGLE_DEG,
  SUN_REBAKE_MOVE_M,
  SUN_SHADOW_MIN_ELEV_Y,
  SUN_SHADOW_PRESETS,
} from '../world/sunShadows';
import {
  applyPreset,
  createDefaultOptions,
  loadOptions,
  type ShadowOption,
} from '../storage/optionsStore';

describe('Zero-stutter directional sun shadows', () => {
  it('re-bakes when the sun moves >= 0.5° even while standing completely still', () => {
    const rad0 = (40 * Math.PI) / 180;
    const rad03 = (40.3 * Math.PI) / 180;
    const rad06 = (40.6 * Math.PI) / 180;

    const dir0 = { x: Math.cos(rad0), y: Math.sin(rad0), z: 0 };
    const dir03 = { x: Math.cos(rad03), y: Math.sin(rad03), z: 0 };
    const dir06 = { x: Math.cos(rad06), y: Math.sin(rad06), z: 0 };

    expect(SUN_REBAKE_ANGLE_DEG).toBe(0.5);
    expect(SUN_REBAKE_MOVE_M).toBe(4.0);

    // Standing still with tiny (< 0.5°) sun drift: skip re-bake
    expect(
      shouldRebakeSunShadow({
        hasBakedOnce: true,
        force: false,
        playerX: 12,
        playerZ: -18,
        lastBakeX: 12,
        lastBakeZ: -18,
        dirX: dir03.x,
        dirY: dir03.y,
        dirZ: dir03.z,
        lastDirX: dir0.x,
        lastDirY: dir0.y,
        lastDirZ: dir0.z,
        sunLit: true,
        lastSunLit: true,
      }),
    ).toBe(false);

    // Standing completely still once sun moves >= 0.5°: trigger re-bake
    expect(
      shouldRebakeSunShadow({
        hasBakedOnce: true,
        force: false,
        playerX: 12,
        playerZ: -18,
        lastBakeX: 12,
        lastBakeZ: -18,
        dirX: dir06.x,
        dirY: dir06.y,
        dirZ: dir06.z,
        lastDirX: dir0.x,
        lastDirY: dir0.y,
        lastDirZ: dir0.z,
        sunLit: true,
        lastSunLit: true,
      }),
    ).toBe(true);
  });

  it('re-bakes when player walks >= 4 m, skips when sunLit is false, and forces on dawn or explicit dirty flag', () => {
    const dir = { x: 0.4, y: 0.8, z: -0.4472136 };
    const len = Math.hypot(dir.x, dir.y, dir.z);
    const nx = dir.x / len;
    const ny = dir.y / len;
    const nz = dir.z / len;

    // Small walk (< 4 m): skip
    expect(
      shouldRebakeSunShadow({
        hasBakedOnce: true,
        force: false,
        playerX: 13.5,
        playerZ: -17.0,
        lastBakeX: 12,
        lastBakeZ: -18,
        dirX: nx,
        dirY: ny,
        dirZ: nz,
        lastDirX: nx,
        lastDirY: ny,
        lastDirZ: nz,
        sunLit: true,
        lastSunLit: true,
      }),
    ).toBe(false);

    // Walk >= 4 m: re-bake
    expect(
      shouldRebakeSunShadow({
        hasBakedOnce: true,
        force: false,
        playerX: 16.2,
        playerZ: -18,
        lastBakeX: 12,
        lastBakeZ: -18,
        dirX: nx,
        dirY: ny,
        dirZ: nz,
        lastDirX: nx,
        lastDirY: ny,
        lastDirZ: nz,
        sunLit: true,
        lastSunLit: true,
      }),
    ).toBe(true);

    // Pitch dark night (sunLit = false): skip even if forced
    expect(
      shouldRebakeSunShadow({
        hasBakedOnce: true,
        force: true,
        playerX: 200,
        playerZ: 200,
        lastBakeX: 0,
        lastBakeZ: 0,
        dirX: nx,
        dirY: ny,
        dirZ: nz,
        lastDirX: nx,
        lastDirY: ny,
        lastDirZ: nz,
        sunLit: false,
        lastSunLit: true,
      }),
    ).toBe(false);

    // Dawn recovery (!lastSunLit && sunLit): force re-bake immediately
    expect(
      shouldRebakeSunShadow({
        hasBakedOnce: true,
        force: false,
        playerX: 12,
        playerZ: -18,
        lastBakeX: 12,
        lastBakeZ: -18,
        dirX: nx,
        dirY: ny,
        dirZ: nz,
        lastDirX: nx,
        lastDirY: ny,
        lastDirZ: nz,
        sunLit: true,
        lastSunLit: false,
      }),
    ).toBe(true);
  });

  it('clamps low horizon sun Y safely and snaps origin onto exact light-space texel increments', () => {
    const outDir = { x: 0, y: 0, z: 0 };
    computeEffectiveShadowDir(0.99, 0.01, 0.14, outDir);
    expect(outDir.y).toBeGreaterThanOrEqual(SUN_SHADOW_MIN_ELEV_Y * 0.98);
    expect(Math.hypot(outDir.x, outDir.y, outDir.z)).toBeCloseTo(1, 5);

    const spec = SUN_SHADOW_PRESETS.medium;
    const texelSize = (2 * spec.halfExtentM) / spec.mapSize;
    const o1 = { x: 0, y: 0, z: 0 };
    const o2 = { x: 0, y: 0, z: 0 };
    // Tiny lateral offset well below half a texel snaps to the exact same light-space texel center
    computeTexelSnappedOrigin(10.0, 4.0, -5.0, outDir.x, outDir.y, outDir.z, spec.halfExtentM, spec.mapSize, o1);
    computeTexelSnappedOrigin(
      10.0 + texelSize * 0.05,
      4.0,
      -5.0 + texelSize * 0.05,
      outDir.x,
      outDir.y,
      outDir.z,
      spec.halfExtentM,
      spec.mapSize,
      o2,
    );
    expect(Math.hypot(o2.x - o1.x, o2.z - o1.z)).toBeLessThan(texelSize * 0.15);

    // Depth component along light direction is preserved
    const dotIn = 10.0 * outDir.x + 4.0 * outDir.y + -5.0 * outDir.z;
    const dotOut = o1.x * outDir.x + o1.y * outDir.y + o1.z * outDir.z;
    expect(dotOut).toBeCloseTo(dotIn, 4);
  });

  it('uses constant castShadow and PCFShadowMap with no PCFSoftShadowMap deprecation or stutter', () => {
    const src = readFileSync(resolve('src/world/sunShadows.ts'), 'utf8');
    expect(src).toContain('PCFShadowMap');
    expect(src).not.toContain('PCFSoftShadowMap');
    expect(src).toContain('autoUpdate = false');
  });

  it('restores Off/Blob/Low/Medium/High shadow options cleanly and defaults to medium', () => {
    const def = createDefaultOptions();
    expect(def.graphics.shadows).toBe('medium');
    expect(applyPreset(def, 'low').graphics.shadows).toBe('low');
    expect(applyPreset(def, 'medium').graphics.shadows).toBe('medium');
    expect(applyPreset(def, 'high').graphics.shadows).toBe('high');

    const mockStore = new Map<string, string>();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => mockStore.get(k) ?? null,
      setItem: (k: string, v: string) => { mockStore.set(k, v); },
      removeItem: (k: string) => { mockStore.delete(k); },
      clear: () => { mockStore.clear(); },
      key: () => null,
      length: 0,
    };

    for (const opt of ['off', 'blob', 'low', 'medium', 'high'] as ShadowOption[]) {
      mockStore.set('rtw_psx_options_v3', JSON.stringify({ graphics: { shadows: opt } }));
      expect(loadOptions().graphics.shadows).toBe(opt);
    }
    mockStore.set('rtw_psx_options_v3', JSON.stringify({ graphics: { shadows: 'auto' } }));
    expect(loadOptions().graphics.shadows).toBe('medium');
  });
});

describe('Nighttime flying fireflies removal', () => {
  it('removes all firefly particle behavior and disables ambient particles at night', () => {
    const partSrc = readFileSync(resolve('src/world/life/particles.ts'), 'utf8');
    expect(partSrc.toLowerCase()).not.toContain("'firefly'");
    expect(partSrc).not.toContain('updateFireflyColors');
    expect(partSrc).not.toContain('0.75 + 0.25 *');
    expect(partSrc).toContain('nightFactor < 0.42');
    expect(partSrc).toContain('1.0 - smoothstep(0.15, 0.42, uNightFactor)');
  });
});
