import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CelestialState } from '../world/celestial';
import { computeCloudLighting, lerpCloudLighting } from '../world/sky/cloudLighting';
import {
  buildWorldCloudLayout,
  CLOUD_ALTITUDE_BANDS,
  CLOUD_CAMERA_FAR_M,
  CLOUD_DOMAIN_M,
  CLOUD_FLIGHT_CEILING_ABOVE_GROUND_M,
  CLOUD_QUALITY_PRESETS,
  computeCloudFlightCeiling,
  evaluateCloudImmersion,
  evaluateCloudLifeState,
  evaluateCloudWorldPos,
  resolveCloudCameraNearFar,
  resolveCloudFlySpeed,
  resolveCloudQualityConfig,
  resolveCloudRegime,
  selectCloudLod,
  SKY_DOME_RADIUS_M,
  STAR_FIELD_RADIUS_M,
  wrapCloudCoord,
} from '../world/sky/cloudSystem';

function makeCel(elDeg: number, nightFactor: number, moonPhase = 0.5, moonY = 0.6): CelestialState {
  const rad = (elDeg * Math.PI) / 180;
  return {
    sunDir: { x: Math.cos(rad) * 0.8, y: Math.sin(rad), z: Math.cos(rad) * 0.6 },
    moonDir: { x: -0.5, y: moonY, z: -0.4 },
    sunElevationDeg: elDeg,
    sunAzimuthDeg: 140,
    moonPhase,
    nightFactor,
    lampFactor: nightFactor,
  };
}

describe('Stage 1: world-anchored 3D cloud layout', () => {
  it('places every cloud band within required heights above local ground', () => {
    const layout = buildWorldCloudLayout(4111);
    expect(layout.anchors.length).toBeGreaterThan(80);
    expect(layout.totalPuffs).toBeGreaterThan(400);

    let maxCbTop = 0;
    for (const a of layout.anchors) {
      const band = CLOUD_ALTITUDE_BANDS[a.kind];
      expect(a.baseY).toBeGreaterThanOrEqual(band.minBaseM);
      expect(a.baseY).toBeLessThanOrEqual(band.maxBaseM);
      expect(a.topY).toBeLessThanOrEqual(band.maxTopM);
      if (a.kind === 'cumulonimbus') {
        maxCbTop = Math.max(maxCbTop, a.topY);
      }
      expect(a.puffs.length).toBeGreaterThan(0);
    }

    expect(CLOUD_ALTITUDE_BANDS.stratus.minBaseM).toBe(200);
    expect(CLOUD_ALTITUDE_BANDS.stratus.maxBaseM).toBe(1000);
    expect(CLOUD_ALTITUDE_BANDS.cumulus.minBaseM).toBe(800);
    expect(CLOUD_ALTITUDE_BANDS.cumulus.maxBaseM).toBe(2000);
    expect(CLOUD_ALTITUDE_BANDS.altocumulus.minBaseM).toBe(2000);
    expect(CLOUD_ALTITUDE_BANDS.altocumulus.maxBaseM).toBe(6000);
    expect(CLOUD_ALTITUDE_BANDS.cirrus.minBaseM).toBe(6000);
    expect(CLOUD_ALTITUDE_BANDS.cirrus.maxTopM).toBe(10000);
    expect(maxCbTop).toBeGreaterThan(7000);
    expect(maxCbTop).toBeLessThanOrEqual(10000);
  });

  it('keeps cloud world positions anchored to the world and drifting only with wind', () => {
    const layout = buildWorldCloudLayout(4111);
    const sample = layout.anchors[0];
    const t0 = evaluateCloudWorldPos(sample, 0, 0, 450);
    const t1 = evaluateCloudWorldPos(sample, 1200, -600, 450);

    expect(t0.y).toBeCloseTo(450 + sample.baseY, 6);
    expect(t1.y).toBeCloseTo(450 + sample.baseY, 6);

    expect(t1.x).toBeCloseTo(wrapCloudCoord(sample.x + 1200 * sample.windFactor, CLOUD_DOMAIN_M), 6);
    expect(t1.z).toBeCloseTo(wrapCloudCoord(sample.z - 600 * sample.windFactor, CLOUD_DOMAIN_M), 6);
    expect(Math.abs(t1.x)).toBeLessThanOrEqual(CLOUD_DOMAIN_M * 0.5);
    expect(Math.abs(t1.z)).toBeLessThanOrEqual(CLOUD_DOMAIN_M * 0.5);

    const skySrc = readFileSync(resolve('src/world/sky.ts'), 'utf8');
    expect(skySrc).toContain('scene.add(this.clouds.worldGroup)');
    expect(skySrc).not.toContain('this.group.add(this.dome.mesh, this.stars.group, this.clouds');
  });

  it('raises flight ceiling, camera far plane, sky dome, and stars above 10 km cloud tops', () => {
    expect(computeCloudFlightCeiling(0)).toBeGreaterThanOrEqual(CLOUD_FLIGHT_CEILING_ABOVE_GROUND_M);
    expect(computeCloudFlightCeiling(1400)).toBeGreaterThan(10000 + 1400);

    expect(CLOUD_CAMERA_FAR_M).toBeGreaterThan(SKY_DOME_RADIUS_M);
    expect(SKY_DOME_RADIUS_M).toBeGreaterThan(STAR_FIELD_RADIUS_M);
    expect(STAR_FIELD_RADIUS_M).toBeGreaterThan(CLOUD_FLIGHT_CEILING_ABOVE_GROUND_M);

    const lowCam = resolveCloudCameraNearFar(2);
    const highCam = resolveCloudCameraNearFar(9000);
    expect(lowCam.near).toBeCloseTo(0.55, 4);
    expect(highCam.near).toBeGreaterThan(lowCam.near);
    expect(highCam.far).toBe(CLOUD_CAMERA_FAR_M);

    expect(resolveCloudFlySpeed(140, 0)).toBeCloseTo(140, 3);
    expect(resolveCloudFlySpeed(140, 6000)).toBeGreaterThan(400);
  });

  it('selects near, impostor, and far cloud LOD bands monotonically', () => {
    expect(selectCloudLod(500)).toBe('near');
    expect(selectCloudLod(8000)).toBe('impostor');
    expect(selectCloudLod(20000)).toBe('far');
  });

  it('uses PS1 nearest-filtered textures, instanced puffs/impostors, and Bayer dithering', () => {
    const texSrc = readFileSync(resolve('src/world/sky/cloudTextures.ts'), 'utf8');
    expect(texSrc).toContain('THREE.NearestFilter');
    expect(texSrc).toContain('BAYER4');

    const cloudsSrc = readFileSync(resolve('src/world/sky/clouds.ts'), 'utf8');
    expect(cloudsSrc).toContain('InstancedMesh');
    expect(cloudsSrc).toContain('bayer4');
    expect(cloudsSrc).toContain('depthTest: true');
  });
});

describe('Stage 2: cloud shapes, lifecycle, and weather/season/time regimes', () => {
  it('generates all distinct 3D cloud types without grid repetition', () => {
    const layout = buildWorldCloudLayout(4111);
    expect(layout.countsByKind.stratus).toBeGreaterThan(0);
    expect(layout.countsByKind.stratocumulus).toBeGreaterThan(0);
    expect(layout.countsByKind.cumulus).toBeGreaterThan(0);
    expect(layout.countsByKind.cumulus_tower).toBeGreaterThan(0);
    expect(layout.countsByKind.altocumulus).toBeGreaterThan(0);
    expect(layout.countsByKind.cumulonimbus).toBeGreaterThan(0);

    // Ensure towers are meaningfully taller than fair-weather cumulus
    const avgHeight = (kind: string) => {
      const list = layout.anchors.filter((a) => a.kind === kind);
      return list.reduce((s, a) => s + (a.topY - a.baseY), 0) / Math.max(1, list.length);
    };
    expect(avgHeight('cumulus_tower')).toBeGreaterThan(avgHeight('cumulus') * 2);
    expect(avgHeight('cumulonimbus')).toBeGreaterThan(avgHeight('cumulus_tower') * 1.5);
  });

  it('morphs, grows, and dissolves clouds smoothly across their cycle', () => {
    const anchor = { kind: 'cumulus' as const, lifePeriodS: 200, lifePhase0: 0 };
    const rest = evaluateCloudLifeState(anchor, 190); // dissolved rest window
    const growing = evaluateCloudLifeState(anchor, 16);
    const mature = evaluateCloudLifeState(anchor, 90);
    expect(rest.active).toBe(false);
    expect(rest.scale).toBe(0);
    expect(growing.active).toBe(true);
    expect(mature.scale).toBeGreaterThan(growing.scale);
  });

  it('produces clear-sky days, morning stratus, afternoon towers, and storm regimes', () => {
    const clear = resolveCloudRegime(0.05, 172, 46, 13);
    expect(clear.clearSkyFactor).toBeGreaterThan(0.8);
    expect(clear.stormFactor).toBe(0);

    const morningFog = resolveCloudRegime(0.55, 100, 46, 6.5);
    const afternoon = resolveCloudRegime(0.55, 172, 46, 14.5);
    expect(morningFog.weights.stratus).toBeGreaterThan(afternoon.weights.stratus);
    expect(afternoon.weights.cumulus_tower).toBeGreaterThan(morningFog.weights.cumulus_tower);

    const storm = resolveCloudRegime(0.88, 172, 46, 15);
    expect(storm.stormFactor).toBeGreaterThan(0.6);
    expect(storm.weights.cumulonimbus).toBeGreaterThan(0.6);
  });
});

describe('Stage 3: time-of-day cloud lighting, backlit rims, and sun rays', () => {
  it('computes distinct palettes for noon, golden hour, sunset, blue hour, and night', () => {
    const noon = computeCloudLighting(makeCel(50, 0), 0xaad0f2, 0, 0.4);
    const golden = computeCloudLighting(makeCel(6, 0.1), 0xf0a668, 0, 0.4);
    const sunset = computeCloudLighting(makeCel(-0.5, 0.35), 0xda8456, 0, 0.4);
    const blue = computeCloudLighting(makeCel(-7.5, 0.8), 0x2c4278, 0, 0.4);
    const night = computeCloudLighting(makeCel(-20, 1, 0.5, 0.65), 0x1b2d56, 0, 0.4);

    expect(noon.phase).toBe('noon');
    expect(noon.lit.r).toBeGreaterThan(0.9);
    expect(noon.lit.b).toBeGreaterThan(noon.base.b);

    expect(golden.phase).toBe('golden');
    expect(golden.rim.r).toBeGreaterThan(golden.rim.b);

    expect(sunset.phase).toBe('sunset');
    expect(sunset.lit.r).toBeGreaterThan(sunset.lit.g);

    expect(blue.phase).toBe('blue_hour');
    expect(blue.lit.b).toBeGreaterThan(blue.lit.r);

    expect(night.phase).toBe('night');
    expect(night.moonShare).toBeGreaterThan(0.5);
    expect(night.rim.b).toBeGreaterThan(night.rim.r); // silver-blue moon edge
    expect(night.sunRayStrength).toBe(0);

    // Smooth lerp midpoint stays finite & normalized
    const mid = lerpCloudLighting(noon, sunset, 0.5);
    expect(mid.lit.r).toBeGreaterThan(0);
    const len = Math.hypot(mid.keyDir.x, mid.keyDir.y, mid.keyDir.z);
    expect(len).toBeCloseTo(1, 4);
  });

  it('darkens clouds during storms', () => {
    const calm = computeCloudLighting(makeCel(45, 0), 0xbcd4e8, 0, 0.4);
    const storm = computeCloudLighting(makeCel(45, 0), 0x708090, 0.9, 0.9);
    expect(storm.base.r).toBeLessThan(calm.base.r);
    expect(storm.shadow.r).toBeLessThan(calm.shadow.r);
  });
});

describe('Stage 4: cloud immersion, sea of clouds, and Cloud Quality presets', () => {
  it('detects inside-cloud whiteout and above-deck sea of clouds', () => {
    const layout = buildWorldCloudLayout(4111);
    const regime = resolveCloudRegime(0.85, 172, 46, 14);
    const target = layout.anchors.find((a) => a.kind === 'cumulus' && regime.weights.cumulus >= a.appearThreshold)!;
    const center = evaluateCloudWorldPos(target, 0, 0, 0);
    const midY = (target.baseY + target.topY) * 0.5;

    const inside = evaluateCloudImmersion(
      { x: center.x, y: midY, z: center.z },
      layout.anchors,
      0,
      0,
      0,
      regime,
      0,
    );
    expect(inside.density).toBeGreaterThan(0.2);
    expect(inside.wispFactor).toBeGreaterThan(0.2);

    const highAbove = evaluateCloudImmersion(
      { x: center.x, y: 5500, z: center.z },
      layout.anchors,
      0,
      0,
      0,
      regime,
      0,
    );
    expect(highAbove.seaAboveFactor).toBeGreaterThan(0.3);
  });

  it('resolves Off, Low, Medium, High, and Auto cloud quality presets cleanly', () => {
    expect(resolveCloudQualityConfig('off').enabled).toBe(false);
    expect(resolveCloudQualityConfig('low').nearEndM).toBeLessThan(resolveCloudQualityConfig('medium').nearEndM);
    expect(resolveCloudQualityConfig('medium').nearEndM).toBeLessThan(resolveCloudQualityConfig('high').nearEndM);
    expect(resolveCloudQualityConfig('auto', 0)).toEqual(CLOUD_QUALITY_PRESETS.high);
    expect(resolveCloudQualityConfig('auto', 1)).toEqual(CLOUD_QUALITY_PRESETS.medium);
    expect(resolveCloudQualityConfig('auto', 2)).toEqual(CLOUD_QUALITY_PRESETS.low);
  });
});
