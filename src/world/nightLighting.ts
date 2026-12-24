/**
 * Pure realistic night-time illumination solver driven by moon phase, moon
 * elevation above the horizon, and cloud cover.
 *
 * - New moon or moon below horizon (nightFactor = 1, moonVis = 0):
 *   near-pitch-black sky, fog, ambient, and zero directional moonlight so a
 *   torch/light source is genuinely needed.
 * - Full moon high in a clear sky: dim silvery-blue moonlight that reveals
 *   muted silhouettes and casts faint bluish shadows without ever looking bright.
 * ZERO Three.js imports (unit-testable).
 */

import { clamp, lerp, smoothstep } from '../core/math';
import type { CelestialState } from './celestial';

export interface NightLightingState {
  /** Normalized moon phase illumination [0 = new, 1 = full]. */
  moonIllum: number;
  /** Smooth moon visibility above the horizon [0 = set, 1 = well up]. */
  moonUp: number;
  /** Cloud attenuation applied to moonlight [0.28..1.0]. */
  cloudAtten: number;
  /** Effective moonlight reaching the ground [0 = pitch dark, 1 = clear high full moon]. */
  effectiveMoonlight: number;
  /** Subtle sky dome moon halo/rim factor [0..1] (independent of thick cloud block on ground). */
  moonGlow: number;
  /** Linear night hemisphere ambient intensity target (before user multiplier). */
  ambientIntensity: number;
  /** Linear night directional moonlight intensity target (before user multiplier). */
  moonLightIntensity: number;
  /** Recommended night sky zenith hex. */
  skyZenithHex: number;
  /** Recommended night sky horizon hex. */
  skyHorizonHex: number;
  /** Recommended night fog hex. */
  fogHex: number;
  /** Recommended night ambient sky hex. */
  ambientSkyHex: number;
  /** Recommended night ambient ground hex. */
  ambientGroundHex: number;
}

function lerpHex(a: number, b: number, t: number): number {
  const k = clamp(t, 0, 1);
  const ar = (a >> 16) & 255;
  const ag = (a >> 8) & 255;
  const ab = a & 255;
  const br = (b >> 16) & 255;
  const bg = (b >> 8) & 255;
  const bb = b & 255;
  return (
    (Math.round(ar + (br - ar) * k) << 16) |
    (Math.round(ag + (bg - ag) * k) << 8) |
    Math.round(ab + (bb - ab) * k)
  );
}

/**
 * Computes realistic moon-phase & altitude scaled nocturnal lighting.
 * Values are calibrated for the app's linear -> `pow(col, 0.409)` PSX display curve.
 */
export function computeNightLighting(
  cel: CelestialState,
  cloudCoverage = 0.4,
): NightLightingState {
  const cloud = clamp(cloudCoverage, 0, 1);
  // 0 at new moon (phase 0 or 1), 1 at full moon (phase 0.5)
  const moonIllum = clamp(0.5 - 0.5 * Math.cos(cel.moonPhase * Math.PI * 2), 0, 1);
  // Smooth altitude fade: 0 when moon <= -2 deg, 1 when >= ~16 deg
  const moonUp = smoothstep(-0.03, 0.28, cel.moonDir.y);
  // Thick overcast heavily dims moonlight reaching the forest floor
  const cloudAtten = lerp(1.0, 0.28, cloud * cloud * 0.8 + cloud * 0.2);
  const effectiveMoonlight = clamp(moonIllum * moonUp * cloudAtten, 0, 1);
  const moonGlow = clamp(moonIllum * smoothstep(-0.04, 0.14, cel.moonDir.y), 0, 1);

  // Calibrated for pow(x, 0.409) display gamma:
  // - Moonless / new moon: ~0.0028 linear ambient => ~0.035 display (near pitch black!)
  // - High clear full moon: ~0.042 linear ambient + ~0.088 moon dir => dim moody silver-blue night
  const ambientIntensity = lerp(0.0028, 0.042, effectiveMoonlight);
  const moonLightIntensity = lerp(0.0, 0.088, effectiveMoonlight);

  // Sky / fog / hemisphere hues scale from near-black starless void to deep midnight indigo
  const skyZenithHex = lerpHex(0x000002, 0x040713, effectiveMoonlight);
  const skyHorizonHex = lerpHex(0x010104, 0x0a1124, effectiveMoonlight);
  const fogHex = lerpHex(0x010103, 0x070c1a, effectiveMoonlight);
  const ambientSkyHex = lerpHex(0x0e1424, 0x3b5280, effectiveMoonlight);
  const ambientGroundHex = lerpHex(0x030407, 0x101624, effectiveMoonlight);

  return {
    moonIllum,
    moonUp,
    cloudAtten,
    effectiveMoonlight,
    moonGlow,
    ambientIntensity,
    moonLightIntensity,
    skyZenithHex,
    skyHorizonHex,
    fogHex,
    ambientSkyHex,
    ambientGroundHex,
  };
}

export { lerpHex };
