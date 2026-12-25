import { describe, expect, it } from 'vitest';
import { WeatherSystem, WEATHER_MODE_OPTIONS, computeLocalSnowBlend } from '../world/weather';

describe('WeatherSystem modes and environmental response', () => {
  it('exposes all weather modes including light-to-heavy rain stages, snow, and thunder', () => {
    const ids = WEATHER_MODE_OPTIONS.map((o) => o.id);
    expect(ids).toEqual([
      'auto',
      'clear',
      'light_rain',
      'rain',
      'heavy_rain',
      'snow',
      'distant_thunder',
      'thunderstorm',
    ]);
  });

  it('scales rain, storm intensity, wind, and cloud cover progressively from light_rain to thunderstorm', () => {
    const sampleStage = (mode: 'light_rain' | 'rain' | 'heavy_rain' | 'thunderstorm') => {
      const w = new WeatherSystem();
      w.setMode(mode);
      w.setIntensity(1.0);
      for (let i = 0; i < 80; i++) w.update(0.25);
      return w.getState();
    };
    const light = sampleStage('light_rain');
    const moderate = sampleStage('rain');
    const heavy = sampleStage('heavy_rain');
    const storm = sampleStage('thunderstorm');

    expect(light.rainIntensity).toBeLessThan(moderate.rainIntensity);
    expect(moderate.rainIntensity).toBeLessThan(heavy.rainIntensity);
    expect(heavy.rainIntensity).toBeLessThanOrEqual(storm.rainIntensity);

    expect(light.stormIntensity).toBeLessThan(moderate.stormIntensity);
    expect(moderate.stormIntensity).toBeLessThan(heavy.stormIntensity);
    expect(heavy.stormIntensity).toBeLessThan(storm.stormIntensity);

    expect(light.cloudCoverage).toBeLessThan(moderate.cloudCoverage);
    expect(moderate.cloudCoverage).toBeLessThan(heavy.cloudCoverage);
    expect(heavy.cloudCoverage).toBeLessThanOrEqual(storm.cloudCoverage);
    expect(storm.cloudCoverage).toBeGreaterThan(0.95);
  });

  it('ramps up rain, storminess, wind speed, and surface wetness smoothly in rain mode', () => {
    const w = new WeatherSystem();
    w.setMode('rain');
    w.setIntensity(1.0);
    for (let i = 0; i < 60; i++) w.update(0.25);

    const s = w.getState();
    expect(s.activeKind).toBe('rain');
    expect(s.rainIntensity).toBeGreaterThan(0.55);
    expect(s.precipAmount).toBeGreaterThan(0.55);
    expect(s.wetness).toBeGreaterThan(0.5);
    expect(s.windSpeed).toBeGreaterThan(1.0);
    expect(s.stormIntensity).toBeGreaterThan(0.45);
    expect(s.cloudCoverage).toBeGreaterThan(0.75);
  });

  it('produces far thunder without rain in distant_thunder mode', () => {
    const w = new WeatherSystem();
    w.setMode('distant_thunder');
    w.setIntensity(0.9);
    let sawThunder = false;
    let sawDistantFlag = false;
    for (let i = 0; i < 160; i++) {
      w.update(0.25);
      const s = w.getState();
      if (s.pendingThunder) {
        sawThunder = true;
        sawDistantFlag = s.pendingThunder.isDistant;
      }
    }
    const s = w.getState();
    expect(s.activeKind).toBe('distant_thunder');
    expect(s.rainIntensity).toBe(0);
    expect(s.precipAmount).toBe(0);
    expect(s.stormIntensity).toBeGreaterThan(0.35);
    expect(sawThunder).toBe(true);
    expect(sawDistantFlag).toBe(true);
  });

  it('produces heavy rain, strong wind, and close lightning/thunder in thunderstorm mode', () => {
    const w = new WeatherSystem();
    w.setMode('thunderstorm');
    w.setIntensity(1.0);
    w.triggerLightning(false);
    let sawFlash = false;
    let sawThunder = false;
    for (let i = 0; i < 80; i++) {
      w.update(0.2);
      const s = w.getState();
      if (s.lightningFlash > 0.2) sawFlash = true;
      if (s.pendingThunder) sawThunder = true;
    }
    const s = w.getState();
    expect(s.rainIntensity).toBeGreaterThan(0.8);
    expect(s.windSpeed).toBeGreaterThan(1.6);
    expect(s.wetness).toBeGreaterThan(0.6);
    expect(sawFlash).toBe(true);
    expect(sawThunder).toBe(true);
  });

  it('switches to snow smoothly in snow mode', () => {
    const w = new WeatherSystem();
    w.setMode('snow');
    w.setIntensity(0.85);
    for (let i = 0; i < 60; i++) w.update(0.25);
    const s = w.getState();
    expect(s.snowModeBlend).toBeGreaterThan(0.85);
    expect(s.precipAmount).toBeGreaterThan(0.6);
    expect(s.rainIntensity).toBe(0);
  });
});

describe('Gradual rain-to-snow transition', () => {
  it('fades smoothly from rain (0) in warm valleys through sleet to snow (1) on cold mountain peaks', () => {
    const base = {
      baseSnowLineM: 1600,
      snowEnabled: true,
      latDeg: 46,
      snowModeBlend: 0,
      wx: 120,
      wz: -80,
      seed: 42,
    };
    const valley = computeLocalSnowBlend({ ...base, elevM: 1100 });
    const foothill = computeLocalSnowBlend({ ...base, elevM: 1520 });
    const mid = computeLocalSnowBlend({ ...base, elevM: 1600 });
    const upper = computeLocalSnowBlend({ ...base, elevM: 1710 });
    const peak = computeLocalSnowBlend({ ...base, elevM: 2100 });

    expect(valley).toBe(0);
    expect(peak).toBe(1);
    expect(foothill).toBeLessThanOrEqual(mid);
    expect(mid).toBeLessThanOrEqual(upper);
    expect(upper).toBeGreaterThan(valley);
    expect(mid).toBeGreaterThan(0.05);
    expect(mid).toBeLessThan(0.95);
  });

  it('temporally damps rain-to-snow crossfades instead of snapping instantaneously', () => {
    const w = new WeatherSystem();
    w.updateLocalColdness(0, 0.1, true);
    expect(w.getState().localSnowFactor).toBe(0);

    w.updateLocalColdness(1.0, 0.15);
    const afterBrief = w.getState().localSnowFactor;
    expect(afterBrief).toBeGreaterThan(0);
    expect(afterBrief).toBeLessThan(0.25);

    for (let i = 0; i < 40; i++) w.updateLocalColdness(1.0, 0.25);
    expect(w.getState().localSnowFactor).toBeGreaterThan(0.98);
  });
});
