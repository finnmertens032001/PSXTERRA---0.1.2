/**
 * Pure Desert Oasis biome rules, ring classification, seasonal fruiting,
 * and atmosphere profile. ZERO Three.js or DOM imports (unit-testable in Node).
 *
 * Rings measured from real water (or mapped oasis core when no river SDF exists):
 *  - 0-15 m:   waterEdge   -> giant reed, rushes, dark wet mud
 *  - 15-80 m:  innerGrove  -> dense date palms (varied heights, leaning, dead hanging fronds),
 *                             pomegranate, fig, oleander (pink flowers), irrigated alfalfa plots,
 *                             narrow mud channels
 *  - 80-150 m: outerMargin -> tamarisk, thinning palms, saltbush, cracked pale clay with salt crust
 *  - > 150 m:  desert      -> sand & gravel desert
 */

import { clamp, lerp, smoothstep } from '../core/math';
import type { SeasonId } from './biomeEcology';

export type OasisRingKind = 'waterEdge' | 'innerGrove' | 'outerMargin' | 'desert';

export const OASIS_WATER_EDGE_MAX_M = 15 as const;
export const OASIS_INNER_GROVE_MAX_M = 80 as const;
export const OASIS_OUTER_MARGIN_MAX_M = 150 as const;

/** Classifies oasis ecological ring strictly by distance (m) from real water or mapped oasis core. */
export function classifyOasisRing(distM: number): OasisRingKind {
  if (!Number.isFinite(distM) || distM > OASIS_OUTER_MARGIN_MAX_M) return 'desert';
  if (distM <= OASIS_WATER_EDGE_MAX_M) return 'waterEdge';
  if (distM <= OASIS_INNER_GROVE_MAX_M) return 'innerGrove';
  return 'outerMargin';
}

/** Smooth 0..1 palm/oasis weight across distance from water (blends gently over ~70-150 m into desert). */
export function computeOasisWeightFromWaterDist(distM: number): number {
  if (!Number.isFinite(distM) || distM >= OASIS_OUTER_MARGIN_MAX_M) return 0;
  if (distM <= OASIS_WATER_EDGE_MAX_M) {
    return lerp(0.55, 0.90, clamp(distM / OASIS_WATER_EDGE_MAX_M, 0, 1));
  }
  if (distM <= OASIS_INNER_GROVE_MAX_M) {
    return 1.0;
  }
  return clamp(1.0 - smoothstep(OASIS_INNER_GROVE_MAX_M, OASIS_OUTER_MARGIN_MAX_M, distM), 0, 1);
}

/**
 * Target tree density multiplier by oasis ring:
 *  - 0-15 m: low open margin for giant reeds, rushes, and dark wet mud
 *  - 15-80 m: dense multi-height date palm grove
 *  - 80-150 m: thinning palms tapering smoothly into open desert
 *  - > 150 m: zero trees
 */
export function computeOasisTreeDensityFactor(distM: number): number {
  if (!Number.isFinite(distM) || distM >= OASIS_OUTER_MARGIN_MAX_M) return 0;
  if (distM <= OASIS_WATER_EDGE_MAX_M) {
    return lerp(0.18, 0.72, clamp(distM / OASIS_WATER_EDGE_MAX_M, 0, 1));
  }
  if (distM <= OASIS_INNER_GROVE_MAX_M) {
    return 1.0;
  }
  return clamp(1.0 - smoothstep(OASIS_INNER_GROVE_MAX_M, OASIS_OUTER_MARGIN_MAX_M, distM), 0, 1);
}

/** Deterministic subtle lean angle (radians) for mature leaning date palms (0..~0.21 rad / ~12°). */
export function computeOasisPalmLeanRad(roll01: number): number {
  // ~45% stand nearly upright, ~55% lean gracefully toward light/wind
  if (roll01 < 0.45) return (roll01 / 0.45 - 0.5) * 0.05;
  const k = (roll01 - 0.45) / 0.55;
  return 0.06 + k * 0.15;
}

/** True when date palms should display vibrant orange autumn date clusters. */
export function isOasisDateFruitingSeason(season: SeasonId | undefined): boolean {
  return season === 'autumn';
}

export interface OasisAtmosphereProfile {
  /** 0..1 crisp white desert sunlight override (strongest during clear day). */
  dayHardLightMix: number;
  /** Sun intensity boost for stark oasis contrast. */
  sunIntensityMult: number;
  /** Ambient intensity dampening for sharper sunlit/shadow contrast. */
  ambientIntensityMult: number;
  /** Warm desert dust horizon haze mix (0..1). */
  warmDustMix: number;
  /** Cold clear night sky/ambient tint mix (0..1). */
  coldNightMix: number;
  /** Fog near/far clarity multiplier at night (clear dry desert air). */
  nightClarityMult: number;
}

/**
 * Pure Oasis / Hot Desert atmosphere curve:
 *  - Daytime: hard white light, sharp contrast, warm dust haze
 *  - Night: cold clear deep-blue night air
 */
export function computeOasisAtmosphereProfile(
  nightFactor: number,
  stormAmount = 0,
): OasisAtmosphereProfile {
  const nf = clamp(nightFactor, 0, 1);
  const day = (1 - nf) * (1 - clamp(stormAmount * 0.85, 0, 1));
  return {
    dayHardLightMix: day * 0.62,
    sunIntensityMult: 1 + day * 0.18,
    ambientIntensityMult: 1 - day * 0.14,
    warmDustMix: day * 0.36,
    coldNightMix: nf * 0.72,
    nightClarityMult: 1 + nf * 0.22,
  };
}

/** Pure ground/undergrowth selector for inner oasis grove (15-80 m). */
export function pickOasisInnerFloraKey(
  varT: number,
): 'pomegranate' | 'fig' | 'oleander' | 'fallenFrond' | 'grass' | 'goldenGrass' | 'stone' {
  if (varT > 0.88) return 'pomegranate';
  if (varT > 0.78) return 'fig';
  if (varT > 0.66) return 'oleander';
  if (varT > 0.56) return 'fallenFrond';
  if (varT > 0.44) return 'stone';
  if (varT > 0.22) return 'grass';
  return 'goldenGrass';
}

/** Pure ground/undergrowth selector for outer oasis salt-crust margin (80-150 m). */
export function pickOasisOuterFloraKey(
  varT: number,
): 'tamarisk' | 'saltbush' | 'camelThorn' | 'dryTuft' | 'desertShrub' | 'stone' {
  if (varT > 0.80) return 'tamarisk';
  if (varT > 0.60) return 'saltbush';
  if (varT > 0.42) return 'camelThorn';
  if (varT > 0.28) return 'desertShrub';
  if (varT > 0.16) return 'stone';
  return 'dryTuft';
}
