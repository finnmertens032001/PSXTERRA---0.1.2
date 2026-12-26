/**
 * Pure Stage 3 cloud lighting solver:
 * - Noon: crisp white tops, cool blue-grey shaded sides & darker bases
 * - Sunrise / Golden Hour: warm gold & orange lit rims, amber/slate bases
 * - Sunset: pink, purple & peach crowns/rims, deep plum bases, fiery under-lit bellies
 * - Blue Hour: cool violet/periwinkle tops & deep indigo bases + lingering high-cloud glow
 * - Night: dim blue-grey clouds with silver moon-facing edges
 * - Storm darkening + sun-ray visibility + dynamic twilight archetype reactivity
 * ZERO Three.js imports (unit-testable).
 */

import { clamp, lerp, smoothstep } from '../../core/math';
import type { CelestialState } from '../celestial';
import type { TwilightAtmosphereState } from './twilightProfiles';

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface CloudLightingPalette {
  /** Sun-facing crown/top color (linear 0..1). */
  lit: RgbColor;
  /** Mid shaded side color (linear 0..1). */
  shadow: RgbColor;
  /** Darker underside / cloud base color (linear 0..1). */
  base: RgbColor;
  /** Backlit silver/gold/orange rim color (linear 0..1). */
  rim: RgbColor;
  /** Low-sun glowing cloud belly / sun-facing underside color (linear 0..1). */
  underlit: RgbColor;
  /** Dark twilight cloud-top shadow color when sun illuminates from below (linear 0..1). */
  topShadow: RgbColor;
  /** High-altitude cirrus/mackerel lit color (lingers into blue hour). */
  highLit: RgbColor;
  /** High-altitude cirrus/mackerel shadow color. */
  highShadow: RgbColor;
  /** Horizon aerial blend color matched to sky/fog/water. */
  horizon: RgbColor;
  /** Primary light direction illuminating the clouds (sun by day, moon at night). */
  keyDir: { x: number; y: number; z: number };
  /** 0 = sun dominates, 1 = moon dominates. */
  moonShare: number;
  /** Strength of backlit forward-scattering rim glow [0..1]. */
  rimStrength: number;
  /** Strength of low-sun under-lighting on cloud bellies & flanks [0..1]. */
  underlightStrength: number;
  /** Overall sunrise/sunset dramatic intensity [0..1]. */
  twilightFactor: number;
  /** Strength of cheap sun rays [0..1]. */
  sunRayStrength: number;
  /** Sun ray tint color (linear 0..1). */
  sunRayColor: RgbColor;
  /** Warm tint factor for matching water reflections & horizon fog [0..1]. */
  waterSkyMatchBoost: number;
  /** Label for active regime (useful for unit tests / debugging). */
  phase: 'noon' | 'golden' | 'sunset' | 'blue_hour' | 'night';
}

function rgb(r: number, g: number, b: number): RgbColor {
  return { r, g, b };
}

function hexToRgb(hex: number): RgbColor {
  return {
    r: ((hex >> 16) & 255) / 255,
    g: ((hex >> 8) & 255) / 255,
    b: (hex & 255) / 255,
  };
}

function lerpRgb(a: RgbColor, b: RgbColor, t: number): RgbColor {
  const k = clamp(t, 0, 1);
  return {
    r: lerp(a.r, b.r, k),
    g: lerp(a.g, b.g, k),
    b: lerp(a.b, b.b, k),
  };
}

function scaleRgb(a: RgbColor, s: number): RgbColor {
  return {
    r: clamp(a.r * s, 0, 1.5),
    g: clamp(a.g * s, 0, 1.5),
    b: clamp(a.b * s, 0, 1.5),
  };
}

// Canonical hand-tuned linear PS1 cloud lighting stops
const NOON_LIT = rgb(0.98, 0.99, 1.0);
const NOON_SHADOW = rgb(0.58, 0.68, 0.80);
const NOON_BASE = rgb(0.36, 0.44, 0.56);
const NOON_RIM = rgb(1.0, 0.98, 0.92);

const GOLDEN_LIT = rgb(1.0, 0.84, 0.56);
const GOLDEN_SHADOW = rgb(0.74, 0.54, 0.48);
const GOLDEN_BASE = rgb(0.38, 0.34, 0.44);
const GOLDEN_RIM = rgb(1.0, 0.72, 0.28);

const SUNSET_LIT = rgb(1.0, 0.64, 0.52);
const SUNSET_SHADOW = rgb(0.60, 0.34, 0.52);
const SUNSET_BASE = rgb(0.24, 0.17, 0.34);
const SUNSET_RIM = rgb(1.0, 0.50, 0.32);

const BLUE_HOUR_LIT = rgb(0.20, 0.17, 0.36);
const BLUE_HOUR_SHADOW = rgb(0.08, 0.08, 0.19);
const BLUE_HOUR_BASE = rgb(0.028, 0.032, 0.075);
const BLUE_HOUR_RIM = rgb(0.36, 0.26, 0.48);

const NIGHT_DARK_LIT = rgb(0.0028, 0.0038, 0.0075);
const NIGHT_DARK_SHADOW = rgb(0.0014, 0.0019, 0.0040);
const NIGHT_DARK_BASE = rgb(0.0007, 0.0010, 0.0022);
const NIGHT_DARK_RIM = rgb(0.0032, 0.0048, 0.010);

const NIGHT_MOON_LIT = rgb(0.028, 0.038, 0.066);
const NIGHT_MOON_SHADOW = rgb(0.009, 0.013, 0.025);
const NIGHT_MOON_BASE = rgb(0.0028, 0.0045, 0.011);
const NIGHT_MOON_RIM = rgb(0.095, 0.125, 0.205);

/**
 * Evaluates cloud lighting purely from celestial geometry, sky horizon hex, storm factor,
 * and active twilight archetype so clouds react dramatically to every sunrise & sunset.
 */
export function computeCloudLighting(
  cel: CelestialState,
  horizonHex: number,
  stormFactor = 0,
  cloudCoverage = 0.4,
  snowShare = 0,
  twilight?: TwilightAtmosphereState,
): CloudLightingPalette {
  const el = cel.sunElevationDeg;
  const storm = clamp(stormFactor, 0, 1);
  const snow = clamp(snowShare, 0, 1);

  const moonIllum = clamp(0.5 - 0.5 * Math.cos(cel.moonPhase * Math.PI * 2), 0, 1);
  const moonUp = smoothstep(-0.02, 0.22, cel.moonDir.y);
  const moonLight = clamp(moonIllum * moonUp, 0, 1);
  const nightLit = lerpRgb(NIGHT_DARK_LIT, NIGHT_MOON_LIT, moonLight);
  const nightShadow = lerpRgb(NIGHT_DARK_SHADOW, NIGHT_MOON_SHADOW, moonLight);
  const nightBase = lerpRgb(NIGHT_DARK_BASE, NIGHT_MOON_BASE, moonLight);
  const nightRimColor = lerpRgb(NIGHT_DARK_RIM, NIGHT_MOON_RIM, moonLight);

  const wNoon = smoothstep(14, 28, el);
  const wGolden = smoothstep(2.5, 7.5, el) * (1 - smoothstep(13, 24, el));
  const wSunset = smoothstep(-4.0, 0.5, el) * (1 - smoothstep(2.5, 7.5, el));
  const wBlue = smoothstep(-11.5, -5.0, el) * (1 - smoothstep(-3.5, 1.5, el));
  const wNight = 1 - smoothstep(-12.5, -5.5, el);

  const totalW = Math.max(1e-4, wNoon + wGolden + wSunset + wBlue + wNight);
  const blend = (a: RgbColor, b: RgbColor, c: RgbColor, d: RgbColor, e: RgbColor): RgbColor => ({
    r: (a.r * wNoon + b.r * wGolden + c.r * wSunset + d.r * wBlue + e.r * wNight) / totalW,
    g: (a.g * wNoon + b.g * wGolden + c.g * wSunset + d.g * wBlue + e.g * wNight) / totalW,
    b: (a.b * wNoon + b.b * wGolden + c.b * wSunset + d.b * wBlue + e.b * wNight) / totalW,
  });

  let lit = blend(NOON_LIT, GOLDEN_LIT, SUNSET_LIT, BLUE_HOUR_LIT, nightLit);
  let shadow = blend(NOON_SHADOW, GOLDEN_SHADOW, SUNSET_SHADOW, BLUE_HOUR_SHADOW, nightShadow);
  let base = blend(NOON_BASE, GOLDEN_BASE, SUNSET_BASE, BLUE_HOUR_BASE, nightBase);
  let rim = blend(NOON_RIM, GOLDEN_RIM, SUNSET_RIM, BLUE_HOUR_RIM, nightRimColor);

  const twilightFactor = twilight
    ? clamp(twilight.twilightWeight, 0, 1)
    : clamp((wGolden * 0.72 + wSunset + wBlue * 0.45) / totalW, 0, 1);

  // Default underlit / topShadow / high-altitude stops (overridden smoothly by active twilight profile)
  let underlit = lerpRgb(lit, rgb(1.0, 0.46, 0.22), twilightFactor);
  let topShadow = lerpRgb(shadow, rgb(0.18, 0.16, 0.30), twilightFactor);
  let highLit = lerpRgb(lit, rgb(1.0, 0.62, 0.46), twilightFactor * 0.85);
  let highShadow = lerpRgb(shadow, rgb(0.38, 0.24, 0.42), twilightFactor * 0.85);

  if (twilight && twilight.twilightWeight > 0.01) {
    const tw = clamp(twilight.twilightWeight, 0, 1);
    const lowBlend = tw * (1 - wNight / totalW);
    lit = lerpRgb(lit, twilight.cloudLit, lowBlend * 0.86);
    shadow = lerpRgb(shadow, twilight.cloudShadow, lowBlend * 0.88);
    base = lerpRgb(base, twilight.cloudBase, lowBlend * 0.88);
    rim = lerpRgb(rim, twilight.cloudRim, lowBlend * 0.90);
    underlit = lerpRgb(underlit, twilight.cloudUnderlit, lowBlend);
    topShadow = lerpRgb(topShadow, twilight.cloudTopShadow, lowBlend);

    // High-altitude cirrus/mackerel stay vividly lit even into early blue hour (-8°..+10°)
    const highSustain = clamp(smoothstep(-10.5, -3.5, el) * (1 - smoothstep(8.0, 17.0, el)), 0, 1);
    highLit = lerpRgb(lit, twilight.highCloudLit, highSustain * 0.94);
    highShadow = lerpRgb(shadow, twilight.highCloudShadow, highSustain * 0.92);
  }

  const moonShare = smoothstep(2, -6, el) * moonUp;

  // Underlight peaks when sun is very low or just below the horizon (-4.5°..+8°)
  const underElev = smoothstep(-7.5, -1.0, el) * (1 - smoothstep(4.5, 13.5, el));
  const underlightStrength = clamp(underElev * (0.65 + twilightFactor * 0.45) * (1 - storm * 0.55) * (1 - moonShare * 0.85), 0, 1);

  if (storm > 0.01) {
    const stormDarkTop = lerp(1.0, lerp(0.18, 0.78, snow), Math.pow(storm, 1.05));
    const stormDarkMid = lerp(1.0, lerp(0.085, 0.58, snow), storm);
    const stormDarkBase = lerp(1.0, lerp(0.036, 0.40, snow), storm);
    lit = scaleRgb(lit, stormDarkTop);
    shadow = scaleRgb(shadow, stormDarkMid);
    base = scaleRgb(base, stormDarkBase);
    underlit = scaleRgb(underlit, lerp(1.0, 0.45, storm));
    topShadow = scaleRgb(topShadow, stormDarkBase);
    highLit = scaleRgb(highLit, lerp(1.0, 0.35, storm));
    highShadow = scaleRgb(highShadow, lerp(1.0, 0.28, storm));

    const slateTint = lerpRgb(rgb(0.22, 0.26, 0.34), rgb(0.72, 0.79, 0.88), snow);
    const overcastTintMix = clamp(storm * (1 - wNight / totalW) * 0.58, 0, 0.85);
    lit = lerpRgb(lit, scaleRgb(slateTint, 0.92), overcastTintMix * 0.55);
    shadow = lerpRgb(shadow, scaleRgb(slateTint, 0.54), overcastTintMix * 0.92);
    base = lerpRgb(base, scaleRgb(slateTint, 0.26), overcastTintMix);
  }

  const rawHorizon = hexToRgb(horizonHex);
  const horizon = lerpRgb(rawHorizon, shadow, storm * lerp(0.74, 0.38, snow));

  const useMoon = moonShare > 0.5 && cel.moonDir.y > 0.02;
  const srcDir = useMoon ? cel.moonDir : cel.sunDir;
  const keyLen = Math.max(1e-4, Math.hypot(srcDir.x, srcDir.y, srcDir.z));
  const keyDir = { x: srcDir.x / keyLen, y: srcDir.y / keyLen, z: srcDir.z / keyLen };

  const dayRim = 0.36 + (wGolden * 0.52 + wSunset * 0.58) / totalW + twilightFactor * 0.24;
  const nightRim = moonLight * 0.85;
  const rimStrength = clamp(lerp(dayRim, nightRim, smoothstep(1, -6, el)) * (1 - storm * 0.35), 0, 1);

  const sunUp = smoothstep(-1, 5, el) * (1 - smoothstep(42, 68, el));
  const brokenCover = smoothstep(0.08, 0.38, cloudCoverage) * (1 - smoothstep(0.72, 0.92, cloudCoverage));
  const overcastBlock = 1 - smoothstep(0.30, 0.80, Math.max(storm, cloudCoverage - 0.14));
  const sunRayStrength = clamp(
    sunUp * brokenCover * overcastBlock * (0.55 + (wGolden * 0.50 + wSunset * 0.38) / totalW + twilightFactor * 0.22),
    0,
    0.92,
  );
  const sunRayColor = lerpRgb(rgb(1.0, 0.95, 0.80), rim, 0.65);

  let phase: CloudLightingPalette['phase'] = 'noon';
  const maxW = Math.max(wNoon, wGolden, wSunset, wBlue, wNight);
  if (maxW === wNight) phase = 'night';
  else if (maxW === wBlue) phase = 'blue_hour';
  else if (maxW === wSunset) phase = 'sunset';
  else if (maxW === wGolden) phase = 'golden';

  const waterSkyMatchBoost = clamp(0.15 + ((wGolden + wSunset) / totalW) * 0.32 + twilightFactor * 0.16, 0.1, 0.58);

  return {
    lit,
    shadow,
    base,
    rim,
    underlit,
    topShadow,
    highLit,
    highShadow,
    horizon,
    keyDir,
    moonShare,
    rimStrength,
    underlightStrength,
    twilightFactor,
    sunRayStrength,
    sunRayColor,
    waterSkyMatchBoost,
    phase,
  };
}

/** Smoothly lerps two CloudLightingPalettes for gradual, spike-free lighting updates. */
export function lerpCloudLighting(
  from: CloudLightingPalette,
  to: CloudLightingPalette,
  alpha: number,
): CloudLightingPalette {
  const k = clamp(alpha, 0, 1);
  const dx = lerp(from.keyDir.x, to.keyDir.x, k);
  const dy = lerp(from.keyDir.y, to.keyDir.y, k);
  const dz = lerp(from.keyDir.z, to.keyDir.z, k);
  const dLen = Math.max(1e-4, Math.hypot(dx, dy, dz));
  return {
    lit: lerpRgb(from.lit, to.lit, k),
    shadow: lerpRgb(from.shadow, to.shadow, k),
    base: lerpRgb(from.base, to.base, k),
    rim: lerpRgb(from.rim, to.rim, k),
    underlit: lerpRgb(from.underlit, to.underlit, k),
    topShadow: lerpRgb(from.topShadow, to.topShadow, k),
    highLit: lerpRgb(from.highLit, to.highLit, k),
    highShadow: lerpRgb(from.highShadow, to.highShadow, k),
    horizon: lerpRgb(from.horizon, to.horizon, k),
    keyDir: { x: dx / dLen, y: dy / dLen, z: dz / dLen },
    moonShare: lerp(from.moonShare, to.moonShare, k),
    rimStrength: lerp(from.rimStrength, to.rimStrength, k),
    underlightStrength: lerp(from.underlightStrength, to.underlightStrength, k),
    twilightFactor: lerp(from.twilightFactor, to.twilightFactor, k),
    sunRayStrength: lerp(from.sunRayStrength, to.sunRayStrength, k),
    sunRayColor: lerpRgb(from.sunRayColor, to.sunRayColor, k),
    waterSkyMatchBoost: lerp(from.waterSkyMatchBoost, to.waterSkyMatchBoost, k),
    phase: to.phase,
  };
}
