import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CelestialState } from '../world/celestial';
import { computeCloudLighting } from '../world/sky/cloudLighting';
import { buildWorldCloudLayout, CLOUD_DOMAIN_M, resolveCloudRegime } from '../world/sky/cloudSystem';
import { resolveTwilightAtmosphere } from '../world/sky/twilightProfiles';

function makeCel(elDeg: number, nightFactor: number): CelestialState {
  const rad = (elDeg * Math.PI) / 180;
  return {
    sunDir: { x: Math.cos(rad) * 0.85, y: Math.sin(rad), z: Math.cos(rad) * 0.52 },
    moonDir: { x: -0.5, y: 0.4, z: -0.4 },
    sunElevationDeg: elDeg,
    sunAzimuthDeg: 260,
    moonPhase: 0.5,
    nightFactor,
    lampFactor: nightFactor,
  };
}

describe('Twilight variations, dramatic sky gradients, and reactive PS1 clouds', () => {
  it('produces multiple distinct twilight archetypes and cloud styles across days and sunrise/sunset', () => {
    const archetypes = new Set<string>();
    const styles = new Set<string>();

    for (let day = 1; day <= 30; day++) {
      const sunrise = resolveTwilightAtmosphere({
        sunElevationDeg: 1.5,
        dayOfYear: day,
        hourLocal: 6.2,
        latDeg: 46,
        lonDeg: 18,
      });
      const sunset = resolveTwilightAtmosphere({
        sunElevationDeg: 1.5,
        dayOfYear: day,
        hourLocal: 19.8,
        latDeg: 46,
        lonDeg: 18,
      });
      archetypes.add(sunrise.archetype);
      archetypes.add(sunset.archetype);
      styles.add(sunrise.cloudStyle);
      styles.add(sunset.cloudStyle);
      expect(sunrise.twilightWeight).toBeGreaterThan(0.8);
      expect(sunset.twilightWeight).toBeGreaterThan(0.8);
    }

    expect(archetypes.size).toBeGreaterThanOrEqual(5);
    expect(styles.size).toBeGreaterThanOrEqual(5);
  });

  it('has strictly zero twilight bleed at midday and deep night', () => {
    const noon = resolveTwilightAtmosphere({
      sunElevationDeg: 42,
      dayOfYear: 172,
      hourLocal: 12.5,
      latDeg: 46,
      lonDeg: 18,
    });
    const midnight = resolveTwilightAtmosphere({
      sunElevationDeg: -24,
      dayOfYear: 172,
      hourLocal: 0.5,
      latDeg: 46,
      lonDeg: 18,
    });

    expect(noon.twilightWeight).toBe(0);
    expect(midnight.twilightWeight).toBe(0);
  });

  it('makes clouds react strongly with under-lighting, dark tops, and high-altitude colors during twilight', () => {
    const sunsetTw = resolveTwilightAtmosphere({
      sunElevationDeg: 0.5,
      dayOfYear: 145,
      hourLocal: 19.5,
      latDeg: 46,
      lonDeg: 18,
    });
    const sunsetLight = computeCloudLighting(makeCel(0.5, 0.2), sunsetTw.horizonHex, 0, 0.45, 0, sunsetTw);

    expect(sunsetLight.phase).toBe('sunset');
    expect(sunsetLight.twilightFactor).toBeGreaterThan(0.6);
    expect(sunsetLight.underlightStrength).toBeGreaterThan(0.35);
    // Warm underlit belly vs cooler/darker cloud top
    expect(sunsetLight.underlit.r).toBeGreaterThan(sunsetLight.topShadow.r);
    expect(sunsetLight.highLit.r).toBeGreaterThan(sunsetLight.highShadow.r);

    // At noon without twilight active, underlightStrength collapses back near zero
    const noonTw = resolveTwilightAtmosphere({
      sunElevationDeg: 52,
      dayOfYear: 145,
      hourLocal: 12.5,
      latDeg: 46,
      lonDeg: 18,
    });
    const noonLight = computeCloudLighting(makeCel(52, 0), 0xbcd4e8, 0, 0.35, 0, noonTw);
    expect(noonLight.phase).toBe('noon');
    expect(noonLight.underlightStrength).toBeLessThan(0.05);
  });

  it('shifts cloud regime densities and expands cloud domain with cirrus 3D tufts and stretch diversity', () => {
    expect(CLOUD_DOMAIN_M).toBeGreaterThanOrEqual(36000);
    const layout = buildWorldCloudLayout(4111);
    const kinds = new Set(layout.anchors.map((a) => a.kind));
    expect(kinds.has('cirrus')).toBe(true);
    expect(kinds.has('stratocumulus')).toBe(true);
    expect(kinds.has('altocumulus')).toBe(true);
    expect(layout.anchors.some((a) => a.stretchX > 1.35 || a.stretchZ > 1.35)).toBe(true);

    const barsTw = resolveTwilightAtmosphere({
      sunElevationDeg: 1,
      dayOfYear: 3,
      hourLocal: 19.5,
      latDeg: 46,
      lonDeg: 18,
    });
    const regimeDefault = resolveCloudRegime(0.45, 3, 46, 19.5);
    const regimeTw = resolveCloudRegime(0.45, 3, 46, 19.5, barsTw.cloudShapes);
    expect(
      regimeTw.weights.stratocumulus !== regimeDefault.weights.stratocumulus ||
        regimeTw.weights.cirrus !== regimeDefault.weights.cirrus ||
        regimeTw.weights.altocumulus !== regimeDefault.weights.altocumulus,
    ).toBe(true);
  });

  it('preserves PS1 dithering, nearest-neighbor textures, and multi-layer shader pipeline', () => {
    const domeSrc = readFileSync(resolve('src/world/sky/skyDome.ts'), 'utf8');
    expect(domeSrc).toContain('bayer4');
    expect(domeSrc).toContain('uMidSky');
    expect(domeSrc).toContain('uAntiSolarStrength');

    const texSrc = readFileSync(resolve('src/world/sky/cloudTextures.ts'), 'utf8');
    expect(texSrc).toContain('THREE.NearestFilter');
    expect(texSrc).toContain('BAYER4');
    expect(texSrc).toContain('cols = 4');

    const cloudsSrc = readFileSync(resolve('src/world/sky/clouds.ts'), 'utf8');
    expect(cloudsSrc).toContain('altoDeckMesh');
    expect(cloudsSrc).toContain('uUnderlitColor');
    expect(cloudsSrc).toContain('uTopShadowColor');
  });
});
