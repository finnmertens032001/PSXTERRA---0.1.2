/**
 * Pure Tropical Palm Paradise flora specs, palm variant definitions,
 * clumped placement helpers, lowland/valley species selectors, and atmosphere curve.
 * ZERO Three.js or DOM imports (fully unit-testable in Node).
 */

import { clamp, lerp, smoothstep } from '../core/math';
import {
  TROPICAL_BACK_BEACH_MAX_M,
  TROPICAL_BACK_BEACH_MIN_M,
  TROPICAL_COCONUT_MAX_ELEV_M,
  TROPICAL_LOWLAND_MAX_ELEV_M,
  type TropicalZone,
} from './tropicalParadiseBiome';

/** Shape & height specification for one coconut palm variant (8–25 m). */
export interface CoconutPalmVariantSpec {
  id: number;
  name: string;
  minHeightM: number;
  maxHeightM: number;
  baseRadiusM: number;
  topRadiusM: number;
  /** Lateral trunk arc bow (0 = almost straight, 1 = strong coastal lean/curve). */
  curveStrength: number;
  /** Optional subtle S-curve twist along trunk mid-height. */
  sCurveAmp: number;
  /** Number of green drooping feathery fronds in the crown (3 pitch tiers). */
  frondCount: number;
  /** Number of dead hanging brown fronds beneath the green crown. */
  deadFrondCount: number;
  /** Length of each arching frond relative to trunk height. */
  frondLengthRatio: number;
  /** Number of coconuts clustered beneath the crown collar. */
  coconutCount: number;
  /** True if preferred right along the sandy back-of-beach belt. */
  beachPreferred: boolean;
}

/** 6 distinct coconut palm variants covering 8–25 m (exceeds the >=5 requirement). */
export const COCONUT_PALM_VARIANTS: readonly CoconutPalmVariantSpec[] = [
  {
    id: 0,
    name: 'beachLeanerShort',
    minHeightM: 8.5,
    maxHeightM: 12.2,
    baseRadiusM: 0.30,
    topRadiusM: 0.14,
    curveStrength: 0.88,
    sCurveAmp: 0.08,
    frondCount: 16,
    deadFrondCount: 3,
    frondLengthRatio: 0.36,
    coconutCount: 6,
    beachPreferred: true,
  },
  {
    id: 1,
    name: 'beachSweeperTall',
    minHeightM: 14.0,
    maxHeightM: 20.5,
    baseRadiusM: 0.34,
    topRadiusM: 0.14,
    curveStrength: 0.96,
    sCurveAmp: 0.12,
    frondCount: 18,
    deadFrondCount: 4,
    frondLengthRatio: 0.30,
    coconutCount: 7,
    beachPreferred: true,
  },
  {
    id: 2,
    name: 'windSweptArch',
    minHeightM: 11.0,
    maxHeightM: 16.5,
    baseRadiusM: 0.32,
    topRadiusM: 0.13,
    curveStrength: 0.78,
    sCurveAmp: 0.22,
    frondCount: 17,
    deadFrondCount: 3,
    frondLengthRatio: 0.33,
    coconutCount: 5,
    beachPreferred: true,
  },
  {
    id: 3,
    name: 'lowlandGiantUpright',
    minHeightM: 18.0,
    maxHeightM: 25.0,
    baseRadiusM: 0.38,
    topRadiusM: 0.15,
    curveStrength: 0.26,
    sCurveAmp: 0.05,
    frondCount: 20,
    deadFrondCount: 4,
    frondLengthRatio: 0.27,
    coconutCount: 8,
    beachPreferred: false,
  },
  {
    id: 4,
    name: 'groveClassicMedium',
    minHeightM: 12.0,
    maxHeightM: 17.5,
    baseRadiusM: 0.33,
    topRadiusM: 0.14,
    curveStrength: 0.38,
    sCurveAmp: 0.09,
    frondCount: 18,
    deadFrondCount: 3,
    frondLengthRatio: 0.32,
    coconutCount: 6,
    beachPreferred: false,
  },
  {
    id: 5,
    name: 'slenderTwinLeaner',
    minHeightM: 9.5,
    maxHeightM: 13.8,
    baseRadiusM: 0.28,
    topRadiusM: 0.12,
    curveStrength: 0.62,
    sCurveAmp: 0.14,
    frondCount: 16,
    deadFrondCount: 3,
    frondLengthRatio: 0.34,
    coconutCount: 5,
    beachPreferred: true,
  },
];

/** Maximum terrain slope (deg) allowed for coconut palms, lowland shrubs, and valley flora. */
export const TROPICAL_PALM_MAX_SLOPE_DEG = 26.0 as const;
export const TROPICAL_LOWLAND_FLORA_MAX_SLOPE_DEG = 30.0 as const;
export const TROPICAL_VALLEY_FLORA_MAX_SLOPE_DEG = 40.0 as const;

/**
 * Selects a coconut palm variant and lean strength from zone & distance to sea.
 * Returns `null` above the hard 300 m coconut ceiling!
 */
export function selectCoconutPalmPlacement(params: {
  seaDistM: number;
  elevAboveSeaM: number;
  slopeDeg: number;
  inWater: boolean;
  roll01: number;
  heightRoll01: number;
}): { variant: CoconutPalmVariantSpec; heightM: number; leanScale: number } | null {
  const { seaDistM, elevAboveSeaM, slopeDeg, inWater, roll01, heightRoll01 } = params;
  if (inWater) return null;
  if (slopeDeg > TROPICAL_PALM_MAX_SLOPE_DEG) return null;
  if (elevAboveSeaM > TROPICAL_COCONUT_MAX_ELEV_M || elevAboveSeaM < 0.2) return null;
  // Back-of-beach starts near 8–10 m; never put tall palms in wet sand (0–3 m) or surf.
  if (Number.isFinite(seaDistM) && seaDistM < TROPICAL_BACK_BEACH_MIN_M - 1.5) return null;

  const isBeach = Number.isFinite(seaDistM) && seaDistM <= TROPICAL_BACK_BEACH_MAX_M;
  let variant: CoconutPalmVariantSpec;
  if (isBeach) {
    // Beach palms favor curved sweeping variants leaning toward the turquoise lagoon.
    if (roll01 < 0.28) variant = COCONUT_PALM_VARIANTS[0];
    else if (roll01 < 0.54) variant = COCONUT_PALM_VARIANTS[1];
    else if (roll01 < 0.78) variant = COCONUT_PALM_VARIANTS[2];
    else variant = COCONUT_PALM_VARIANTS[5];
  } else {
    // Inland palms stand taller & straighter, tapering rare arches higher up.
    if (roll01 < 0.34) variant = COCONUT_PALM_VARIANTS[3];
    else if (roll01 < 0.72) variant = COCONUT_PALM_VARIANTS[4];
    else if (roll01 < 0.88) variant = COCONUT_PALM_VARIANTS[2];
    else variant = COCONUT_PALM_VARIANTS[5];
  }

  // Smoothly reduce lean as palms move inland away from the sea edge
  const beachLeanT = Number.isFinite(seaDistM) ? 1 - smoothstep(14, 72, seaDistM) : 0.15;
  const leanScale = lerp(0.32, 1.18, beachLeanT);
  const heightM = lerp(variant.minHeightM, variant.maxHeightM, clamp(heightRoll01, 0, 1));
  return { variant, heightM, leanScale };
}

/** Computes palm clump size (always 2–5 palms, never a lone grid post). */
export function pickPalmClumpSize(roll01: number): number {
  if (roll01 < 0.28) return 2;
  if (roll01 < 0.62) return 3;
  if (roll01 < 0.86) return 4;
  return 5;
}

/** Computes exact yaw angle facing toward `(dirX, dirZ)` (toward nearest ocean water). */
export function computeSeaFacingYaw(
  dirX: number,
  dirZ: number,
  jitterRad: number,
  isBeach: boolean,
  fallbackYaw: number,
): number {
  if (isBeach && Math.hypot(dirX, dirZ) > 0.1) {
    return Math.atan2(dirX, dirZ) + jitterRad;
  }
  return fallbackYaw;
}

/** Back-of-beach & lowland flora kinds (Phase 3). */
export type TropicalLowlandFloraKind =
  | 'hala'
  | 'naupaka'
  | 'morningGlory'
  | 'banana'
  | 'plumeria'
  | 'hibiscus'
  | 'tiPlant'
  | 'kukui'
  | 'grassTuft'
  | 'flowerClump'
  | 'fallenFrond';

/** Wet valley & slope flora kinds (Phase 4). */
export type TropicalValleyFloraKind =
  | 'valleyCanopy'
  | 'treeFern'
  | 'giantTaro'
  | 'wildGinger'
  | 'hangingVine'
  | 'mossTuft'
  | 'grassTuft'
  | 'fallenFrond';

export function pickTropicalLowlandFloraKind(params: {
  zone: TropicalZone;
  roll01: number;
  slopeDeg: number;
  inWater: boolean;
  elevAboveSeaM: number;
}): TropicalLowlandFloraKind | null {
  const { zone, roll01, slopeDeg, inWater, elevAboveSeaM } = params;
  if (inWater || slopeDeg > TROPICAL_LOWLAND_FLORA_MAX_SLOPE_DEG || elevAboveSeaM < 0.3) return null;

  if (zone === 'backBeach') {
    if (roll01 < 0.18) return 'hala';
    if (roll01 < 0.38) return 'naupaka';
    if (roll01 < 0.56) return 'morningGlory';
    if (roll01 < 0.72) return 'grassTuft';
    if (roll01 < 0.84) return 'fallenFrond';
    if (roll01 < 0.92) return 'flowerClump';
    return null;
  }

  if (zone === 'lowlandGrove') {
    if (roll01 < 0.11) return 'kukui';
    if (roll01 < 0.21) return 'plumeria';
    if (roll01 < 0.36) return 'banana';
    if (roll01 < 0.49) return 'hibiscus';
    if (roll01 < 0.61) return 'tiPlant';
    if (roll01 < 0.77) return 'grassTuft';
    if (roll01 < 0.87) return 'flowerClump';
    if (roll01 < 0.95) return 'fallenFrond';
    return null;
  }

  return null;
}

export function pickTropicalValleyFloraKind(params: {
  elevAboveSeaM: number;
  roll01: number;
  slopeDeg: number;
  inWater: boolean;
}): TropicalValleyFloraKind | null {
  const { elevAboveSeaM, roll01, slopeDeg, inWater } = params;
  if (inWater || slopeDeg > TROPICAL_VALLEY_FLORA_MAX_SLOPE_DEG) return null;
  if (elevAboveSeaM < TROPICAL_LOWLAND_MAX_ELEV_M - 30) return null;

  if (roll01 < 0.26) return 'valleyCanopy';
  if (roll01 < 0.45) return 'treeFern';
  if (roll01 < 0.60) return 'giantTaro';
  if (roll01 < 0.70) return 'wildGinger';
  if (roll01 < 0.80) return 'mossTuft';
  if (roll01 < 0.89) return 'grassTuft';
  if (roll01 < 0.95) return 'hangingVine';
  return 'fallenFrond';
}

export interface TropicalParadiseAtmosphereProfile {
  /** Daytime saturation & bright sunlight multiplier. */
  sunIntensityMult: number;
  /** Ambient fill boost for lush, saturated tropical shadows. */
  ambientIntensityMult: number;
  /** Soft humid coastal haze blend into fog color. */
  humidHazeMix: number;
  /** Puffy trade-wind cloud coverage floor (keeps bright puffy clouds overhead). */
  puffyCloudFloor: number;
  /** Pink-orange sunset blend strength at low solar elevation. */
  pinkOrangeSunsetMix: number;
  /** Warm luminous night boost (never cold stark arctic blue). */
  warmNightMix: number;
  /** Fog distance scaling for gentle coastal air depth. */
  fogDistMult: number;
}

/**
 * Pure Tropical Palm Paradise (Hawaii) atmosphere curve:
 *  - Saturated daytime colors & soft humid air
 *  - Big puffy trade-wind clouds
 *  - Pink-orange sunsets
 *  - Warm tropical nights
 */
export function computeTropicalParadiseAtmosphereProfile(
  nightFactor: number,
  stormAmount = 0,
  sunElevationDeg = 32,
): TropicalParadiseAtmosphereProfile {
  const nf = clamp(nightFactor, 0, 1);
  const clearDay = (1 - nf) * (1 - clamp(stormAmount * 0.78, 0, 1));
  const sunsetRise = smoothstep(-5, 3.0, sunElevationDeg);
  const sunsetFall = 1 - smoothstep(5.5, 20.0, sunElevationDeg);
  const sunsetBand = sunsetRise * sunsetFall * (1 - clamp(stormAmount * 0.68, 0, 1));

  return {
    sunIntensityMult: 1 + clearDay * 0.16,
    ambientIntensityMult: 1 + clearDay * 0.12 + nf * 0.22,
    humidHazeMix: clearDay * 0.28,
    puffyCloudFloor: lerp(0.42, 0.56, clearDay),
    pinkOrangeSunsetMix: sunsetBand * 0.82,
    warmNightMix: nf * 0.45,
    fogDistMult: lerp(1.06, 0.94, clearDay),
  };
}

/** Swatch hex colors for the 3 Tropical Palm Paradise teleport targets & legend. */
export const PARADISE_BEACH_SWATCH_HEX = '#e8d6a2';
export const PARADISE_GROVE_SWATCH_HEX = '#38a048';
export const RAINFOREST_VALLEY_SWATCH_HEX = '#1e6438';
