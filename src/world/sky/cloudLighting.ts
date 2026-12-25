/**
 * Pure Stage 3 cloud lighting solver:
 * - Noon: crisp white tops, cool blue-grey shaded sides & darker bases
 * - Sunrise / Golden Hour: warm gold & orange lit rims, amber/slate bases
 * - Sunset: pink, purple & peach crowns/rims, deep plum bases
 * - Blue Hour: cool violet/periwinkle tops & deep indigo bases
 * - Night: dim blue-grey clouds with silver moon-facing edges
 * - Storm darkening + sun-ray visibility
 * ZERO Three.js imports (unit-testable).
 */

import { clamp, lerp, smoothstep } from '../../core/math';
import type { CelestialState } from '../celestial';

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
  /** Horizon aerial blend color matched to sky/fog/water. */
  horizon: RgbColor;
  /** Primary light direction illuminating the clouds (sun by day, moon at night). */
  keyDir: { x: number; y: number; z: number };
  /** 0 = sun dominates, 1 = moon dominates. */
  moonShare: number;
  /** Strength of backlit forward-scattering rim glow [0..1]. */
  rimStrength: number;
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

// Canonical hand-tuned linear PS1 cloud lighting stops (Stage 3 palette spec)
const NOON_LIT = rgb(0.98, 0.99, 1.0);
const NOON_SHADOW = rgb(0.58, 0.68, 0.80);
const NOON_BASE = rgb(0.36, 0.44, 0.56);
const NOON_RIM = rgb(1.0, 0.98, 0.92);

const GOLDEN_LIT = rgb(1.0, 0.84, 0.56);
const GOLDEN_SHADOW = rgb(0.76, 0.56, 0.46);
const GOLDEN_BASE = rgb(0.42, 0.36, 0.44);
const GOLDEN_RIM = rgb(1.0, 0.72, 0.30);

const SUNSET_LIT = rgb(1.0, 0.68, 0.56); // peach-pink crowns
const SUNSET_SHADOW = rgb(0.68, 0.38, 0.54); // rose-purple mid
const SUNSET_BASE = rgb(0.28, 0.20, 0.38); // deep purple-indigo base
const SUNSET_RIM = rgb(1.0, 0.52, 0.36);

const BLUE_HOUR_LIT = rgb(0.18, 0.17, 0.34); // cool dark violet
const BLUE_HOUR_SHADOW = rgb(0.07, 0.08, 0.18);
const BLUE_HOUR_BASE = rgb(0.025, 0.032, 0.072);
const BLUE_HOUR_RIM = rgb(0.32, 0.26, 0.48);

// Moonless / new-moon night clouds (near-black silhouettes blocking stars)
const NIGHT_DARK_LIT = rgb(0.0028, 0.0038, 0.0075);
const NIGHT_DARK_SHADOW = rgb(0.0014, 0.0019, 0.0040);
const NIGHT_DARK_BASE = rgb(0.0007, 0.0010, 0.0022);
const NIGHT_DARK_RIM = rgb(0.0032, 0.0048, 0.010);

// Full-moon high-altitude night clouds (calibrated for PSX pow(x, 0.409) gamma)
const NIGHT_MOON_LIT = rgb(0.028, 0.038, 0.066); // dim cool blue-grey
const NIGHT_MOON_SHADOW = rgb(0.009, 0.013, 0.025);
const NIGHT_MOON_BASE = rgb(0.0028, 0.0045, 0.011);
const NIGHT_MOON_RIM = rgb(0.095, 0.125, 0.205); // silver moon-facing edge

/**
 * Evaluates cloud lighting purely from celestial geometry, sky horizon hex, and storm factor.
 * Transitions seamlessly across Noon -> Golden Hour -> Sunset -> Blue Hour -> Night.
 * At night, cloud brightness and silver rims scale strictly with moon phase and altitude.
 */
export function computeCloudLighting(
  cel: CelestialState,
  horizonHex: number,
  stormFactor = 0,
  cloudCoverage = 0.4,
  snowShare = 0,
): CloudLightingPalette {
  const el = cel.sunElevationDeg;
  const storm = clamp(stormFactor, 0, 1);
  const snow = clamp(snowShare, 0, 1);

  // Modulate night cloud luminance & silver rim strictly by moon phase & altitude
  const moonIllum = clamp(0.5 - 0.5 * Math.cos(cel.moonPhase * Math.PI * 2), 0, 1);
  const moonUp = smoothstep(-0.02, 0.22, cel.moonDir.y);
  const moonLight = clamp(moonIllum * moonUp, 0, 1);
  const nightLit = lerpRgb(NIGHT_DARK_LIT, NIGHT_MOON_LIT, moonLight);
  const nightShadow = lerpRgb(NIGHT_DARK_SHADOW, NIGHT_MOON_SHADOW, moonLight);
  const nightBase = lerpRgb(NIGHT_DARK_BASE, NIGHT_MOON_BASE, moonLight);
  const nightRimColor = lerpRgb(NIGHT_DARK_RIM, NIGHT_MOON_RIM, moonLight);

  // Smooth elevation weights (overlap ensures zero snapping)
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

  const moonShare = smoothstep(2, -6, el) * moonUp;

  // Storms darken undersides & bellies progressively across rain stages (calibrated for PSX pow(x, 0.409) gamma);
  // snow overcast stays brighter cool pale blue-grey instead of muddy black.
  if (storm > 0.01) {
    const stormDarkTop = lerp(1.0, lerp(0.18, 0.78, snow), Math.pow(storm, 1.05));
    const stormDarkMid = lerp(1.0, lerp(0.085, 0.58, snow), storm);
    const stormDarkBase = lerp(1.0, lerp(0.036, 0.40, snow), storm);
    lit = scaleRgb(lit, stormDarkTop);
    shadow = scaleRgb(shadow, stormDarkMid);
    base = scaleRgb(base, stormDarkBase);
    // Shift rain/storm clouds toward moody slate-charcoal, snow clouds toward crisp icy grey
    const slateTint = lerpRgb(rgb(0.22, 0.26, 0.34), rgb(0.72, 0.79, 0.88), snow);
    const overcastTintMix = clamp(storm * (1 - wNight / totalW) * 0.58, 0, 0.85);
    lit = lerpRgb(lit, scaleRgb(slateTint, 0.92), overcastTintMix * 0.55);
    shadow = lerpRgb(shadow, scaleRgb(slateTint, 0.54), overcastTintMix * 0.92);
    base = lerpRgb(base, scaleRgb(slateTint, 0.26), overcastTintMix);
  }

  // Horizon color blends with storm cloud shadow so distant sky/fog/clouds harmonize under overcast
  const rawHorizon = hexToRgb(horizonHex);
  const horizon = lerpRgb(rawHorizon, shadow, storm * lerp(0.74, 0.38, snow));

  // Key direction switches smoothly from sun to moon at twilight
  const useMoon = moonShare > 0.5 && cel.moonDir.y > 0.02;
  const srcDir = useMoon ? cel.moonDir : cel.sunDir;
  const keyLen = Math.max(1e-4, Math.hypot(srcDir.x, srcDir.y, srcDir.z));
  const keyDir = { x: srcDir.x / keyLen, y: srcDir.y / keyLen, z: srcDir.z / keyLen };

  // Backlit rim strength peaks at golden hour/sunset; zero on moonless/new-moon nights
  const dayRim = 0.36 + (wGolden * 0.48 + wSunset * 0.52) / totalW;
  const nightRim = moonLight * 0.85;
  const rimStrength = clamp(lerp(dayRim, nightRim, smoothstep(1, -6, el)) * (1 - storm * 0.35), 0, 1);

  // Cheap sun rays show best when sun is low-to-mid and sky has broken cloud cover; vanish under overcast
  const sunUp = smoothstep(-1, 5, el) * (1 - smoothstep(42, 68, el));
  const brokenCover = smoothstep(0.08, 0.38, cloudCoverage) * (1 - smoothstep(0.72, 0.92, cloudCoverage));
  const overcastBlock = 1 - smoothstep(0.30, 0.80, Math.max(storm, cloudCoverage - 0.14));
  const sunRayStrength = clamp(
    sunUp * brokenCover * overcastBlock * (0.55 + (wGolden * 0.45 + wSunset * 0.32) / totalW),
    0,
    0.85,
  );
  const sunRayColor = lerpRgb(rgb(1.0, 0.95, 0.80), rim, 0.55);

  // Identify dominant phase for tests & debug readouts
  let phase: CloudLightingPalette['phase'] = 'noon';
  const maxW = Math.max(wNoon, wGolden, wSunset, wBlue, wNight);
  if (maxW === wNight) phase = 'night';
  else if (maxW === wBlue) phase = 'blue_hour';
  else if (maxW === wSunset) phase = 'sunset';
  else if (maxW === wGolden) phase = 'golden';

  const waterSkyMatchBoost = clamp(0.15 + ((wGolden + wSunset) / totalW) * 0.32, 0.1, 0.5);

  return {
    lit,
    shadow,
    base,
    rim,
    horizon,
    keyDir,
    moonShare,
    rimStrength,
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
    horizon: lerpRgb(from.horizon, to.horizon, k),
    keyDir: { x: dx / dLen, y: dy / dLen, z: dz / dLen },
    moonShare: lerp(from.moonShare, to.moonShare, k),
    rimStrength: lerp(from.rimStrength, to.rimStrength, k),
    sunRayStrength: lerp(from.sunRayStrength, to.sunRayStrength, k),
    sunRayColor: lerpRgb(from.sunRayColor, to.sunRayColor, k),
    waterSkyMatchBoost: lerp(from.waterSkyMatchBoost, to.waterSkyMatchBoost, k),
    phase: to.phase,
  };
}
