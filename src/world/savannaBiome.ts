/**
 * Pure African Savanna biome rules: hemisphere-accurate wet/dry seasons,
 * tree species distribution (incl. water-bound fever tree & rare huge baobab),
 * grass/undergrowth selectors, ground variant blending, and atmosphere profile.
 * ZERO Three.js or DOM imports (unit-testable in Node).
 */

import { clamp, lerp, smoothstep } from '../core/math';

export type SavannaSeasonLabel = 'wet' | 'transition' | 'dry';

export type SavannaTreeKind =
  | 'acacia'
  | 'whistlingThorn'
  | 'candelabraEuphorbia'
  | 'sausageTree'
  | 'baobab'
  | 'feverTree';

export type SavannaGrassKind = 'redOatGrass' | 'elephantGrass' | 'shortGrazed';

export type SavannaPropKind =
  | 'thornBush'
  | 'termiteMound'
  | 'dryLog'
  | 'bleachedBranch'
  | 'graniteOutcrop'
  | 'stone';

/** Maximum distance (m) from real water where fever trees & elephant grass thrive. */
export const SAVANNA_FEVER_TREE_MAX_WATER_M = 28 as const;
export const SAVANNA_ELEPHANT_GRASS_MAX_WATER_M = 24 as const;
/** Soft slope ceiling (degrees) for savanna plains & gentle rolling hills. */
export const SAVANNA_MAX_TREE_SLOPE_DEG = 18 as const;
/** Savanna cover bounds: widely spaced 5-15% canopy cover. */
export const SAVANNA_MIN_DENSITY = 0.05 as const;
export const SAVANNA_MAX_DENSITY = 0.15 as const;

/**
 * Computes hemisphere-accurate savanna wet-season factor in [0..1] from day-of-year (1..365) & latitude.
 *  - Northern Hemisphere (lat >= 0, e.g. Sahel / West Africa / Kenya north):
 *      Wet season  = May–Oct (peak Jul–Aug, DOY ~205)
 *      Dry season  = Nov–Apr (peak Jan–Feb, DOY ~22)
 *  - Southern Hemisphere (lat < 0, e.g. Serengeti / Tanzania / Botswana / Zimbabwe):
 *      Wet season  = Nov–Apr (peak Jan–Feb, DOY ~22)
 *      Dry season  = May–Oct (peak Jul–Aug, DOY ~205)
 */
export function computeSavannaWetSeasonFactor(dayOfYear: number, latDeg: number): number {
  const d = ((((Math.round(dayOfYear) - 1) % 365) + 365) % 365) + 1;
  // Peak wet in Northern Hemisphere at DOY 205 (Jul 24); offset 182.5 days for Southern Hemisphere.
  const peakWetDoy = latDeg < 0 ? 22.5 : 205;
  const rad = ((d - peakWetDoy) / 365) * Math.PI * 2;
  const wave = Math.cos(rad) * 0.5 + 0.5;
  // Slightly sharpen wet/dry plateau so shoulder months read as crisp transitions.
  return clamp(smoothstep(0.16, 0.84, wave), 0, 1);
}

/** Human-readable wet/dry phase from wet-season factor [0..1]. */
export function getSavannaSeasonLabel(wetFactor01: number): SavannaSeasonLabel {
  if (wetFactor01 >= 0.65) return 'wet';
  if (wetFactor01 <= 0.35) return 'dry';
  return 'transition';
}

/**
 * Selects which of the 6 savanna trees to render for a baked tree slot.
 *  - `waterDistM <= 28 m`: fever tree (yellow-green bark, strictly near real water!) dominates riparian edge.
 *  - Dry open plains: umbrella thorn acacia (~54%), whistling thorn (~22%),
 *    candelabra euphorbia (~12%), sausage tree (~12%). Baobab is handled as rare huge baked `SPECIES_BAOBAB`.
 */
export function pickSavannaSubSpeciesFromAcacia(
  roll01: number,
  waterDistM: number,
): Exclude<SavannaTreeKind, 'baobab'> {
  if (Number.isFinite(waterDistM) && waterDistM <= SAVANNA_FEVER_TREE_MAX_WATER_M) {
    if (roll01 < 0.62) return 'feverTree';
    if (roll01 < 0.82) return 'sausageTree';
    return 'acacia';
  }
  if (roll01 < 0.54) return 'acacia';
  if (roll01 < 0.76) return 'whistlingThorn';
  if (roll01 < 0.88) return 'candelabraEuphorbia';
  return 'sausageTree';
}

/** Canonical height bounds (m) per savanna tree species. Baobabs are huge & rare. */
export function savannaTreeHeightBounds(kind: SavannaTreeKind): { min: number; max: number } {
  switch (kind) {
    case 'acacia':
      return { min: 6.5, max: 13.5 };
    case 'whistlingThorn':
      return { min: 2.6, max: 5.0 };
    case 'candelabraEuphorbia':
      return { min: 5.5, max: 11.0 };
    case 'sausageTree':
      return { min: 7.5, max: 14.5 };
    case 'baobab':
      return { min: 14.0, max: 25.0 };
    case 'feverTree':
      return { min: 9.0, max: 17.5 };
  }
}

/** Canopy width-to-height aspect ratio for each savanna sub-species. */
export function savannaSubSpeciesWidthRatio(kind: Exclude<SavannaTreeKind, 'baobab'>): number {
  switch (kind) {
    case 'acacia':
      return 1.38;
    case 'whistlingThorn':
      return 1.18;
    case 'candelabraEuphorbia':
      return 0.76;
    case 'sausageTree':
      return 1.12;
    case 'feverTree':
      return 1.32;
  }
}

/** Relative height multiplier when remapping a baked acacia slot to a savanna sub-species. */
export function savannaSubSpeciesHeightMult(kind: Exclude<SavannaTreeKind, 'baobab'>): number {
  switch (kind) {
    case 'acacia':
      return 1.0;
    case 'whistlingThorn':
      return 0.44;
    case 'candelabraEuphorbia':
      return 0.82;
    case 'sausageTree':
      return 1.04;
    case 'feverTree':
      return 1.18;
  }
}

/**
 * Classifies savanna grass cover strictly by moisture / water proximity and grazing patch noise.
 *  - Damp hollows / near real water: tall elephant grass
 *  - Short grazed patches: low grazed turf
 *  - Open plains: waist-high red oat grass clumps
 */
export function classifySavannaGrass(
  waterDistM: number,
  hollowWet01: number,
  grazeNoise01: number,
): SavannaGrassKind {
  if (
    (Number.isFinite(waterDistM) && waterDistM <= SAVANNA_ELEPHANT_GRASS_MAX_WATER_M) ||
    hollowWet01 > 0.68
  ) {
    return 'elephantGrass';
  }
  if (grazeNoise01 < 0.24) return 'shortGrazed';
  return 'redOatGrass';
}

/**
 * Deterministic savanna undergrowth prop selector.
 * Ensures granite boulder outcrops & termite mounds stay rare & grounded on gentle slopes.
 */
export function pickSavannaPropKind(
  varT: number,
  slopeDeg: number,
  nearWater: boolean,
): SavannaPropKind | null {
  if (varT > 0.992 && slopeDeg < 16) return 'graniteOutcrop';
  if (varT > 0.986 && slopeDeg < 16) return 'dryLog';
  if (varT > 0.978 && slopeDeg < 14 && !nearWater) return 'termiteMound';
  if (varT > 0.958) return 'bleachedBranch';
  if (varT > 0.855) return 'thornBush';
  if (varT > 0.805) return 'stone';
  return null;
}

export interface SavannaAtmosphereProfile {
  /** Golden dusty daytime haze strength (strongest in dry season). */
  goldenHazeMix: number;
  /** Extra dusty warmth boost in peak dry season. */
  dryDustMix: number;
  /** Vibrant orange sunset tint mix when sun is near the horizon. */
  orangeSunsetMix: number;
  /** Subtle warm key-light tint during clear daylight. */
  warmSunMix: number;
  /** Sun intensity multiplier (slightly warm/bright big sky). */
  sunIntensityMult: number;
  /** Horizon fog distance multiplier for expansive big-sky savanna feel. */
  bigSkyFogMult: number;
  /** Ambient cool-to-warm sky tint strength for expansive big sky. */
  bigSkyAmbientMult: number;
}

/**
 * Pure African Savanna atmosphere curve:
 *  - Golden haze (richer & dustier in dry season, cleaner after wet-season rains)
 *  - Big sky (expansive fog range)
 *  - Rich orange sunsets at low solar elevation
 */
export function computeSavannaAtmosphereProfile(
  nightFactor: number,
  wetFactor01: number,
  stormAmount = 0,
  sunElevationDeg = 28,
): SavannaAtmosphereProfile {
  const nf = clamp(nightFactor, 0, 1);
  const wet = clamp(wetFactor01, 0, 1);
  const clearDay = (1 - nf) * (1 - clamp(stormAmount * 0.82, 0, 1));
  // Smooth orange sunset peak between -4° and +16° solar elevation (strongest at ~4°)
  const sunsetRise = smoothstep(-5, 3.5, sunElevationDeg);
  const sunsetFall = 1 - smoothstep(4.5, 19, sunElevationDeg);
  const sunsetBand = sunsetRise * sunsetFall * (1 - clamp(stormAmount * 0.75, 0, 1));

  return {
    goldenHazeMix: clearDay * lerp(0.52, 0.26, wet),
    dryDustMix: clearDay * lerp(0.36, 0.14, wet),
    orangeSunsetMix: sunsetBand * 0.78,
    warmSunMix: clearDay * lerp(0.42, 0.22, wet),
    sunIntensityMult: 1 + clearDay * lerp(0.18, 0.12, wet),
    bigSkyFogMult: lerp(1.08, 1.28, wet) * (1 - nf * 0.08),
    bigSkyAmbientMult: 1 + clearDay * 0.08,
  };
}
