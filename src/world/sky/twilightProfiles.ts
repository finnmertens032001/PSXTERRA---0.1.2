/**
 * Diverse, deterministic sunrise & sunset atmospheric archetypes + cloud-formation
 * styles so every dawn and dusk produces distinct PS1/PS2 sky gradients, sun glows,
 * and reacting cloud layers without ever snapping at noon or midnight.
 * ZERO Three.js imports (unit-testable).
 */

import { clamp, lerp, smoothstep } from '../../core/math';
import { hash1D } from '../../core/noise';

export type TwilightArchetypeId =
  | 'fiery_ember'
  | 'violet_dusk'
  | 'teal_and_gold'
  | 'golden_afterglow'
  | 'crimson_cloudbank'
  | 'rose_copper_dawn';

export type TwilightCloudStyle =
  | 'stratocumulus_bars'
  | 'mackerel_fire'
  | 'sweeping_cirrus'
  | 'broken_tower'
  | 'clear_ember'
  | 'layered_horizon';

export interface TwilightRgb {
  r: number;
  g: number;
  b: number;
}

export interface TwilightPaletteSpec {
  readonly id: TwilightArchetypeId;
  readonly zenithHex: number;
  readonly midSkyHex: number;
  readonly horizonHex: number;
  readonly fogHex: number;
  readonly sunLightHex: number;
  readonly sunGlowHex: number;
  readonly ambientSkyHex: number;
  readonly ambientGroundHex: number;
  readonly midBandHeight: number;
  readonly horizonBloomPow: number;
  readonly sunGlowStrength: number;
  readonly sunDiskScale: number;
  readonly antiSolarStrength: number;
  readonly cloudLit: TwilightRgb;
  readonly cloudShadow: TwilightRgb;
  readonly cloudBase: TwilightRgb;
  readonly cloudUnderlit: TwilightRgb;
  readonly cloudTopShadow: TwilightRgb;
  readonly cloudRim: TwilightRgb;
  readonly highCloudLit: TwilightRgb;
  readonly highCloudShadow: TwilightRgb;
}

export interface TwilightCloudShapeWeights {
  readonly style: TwilightCloudStyle;
  /** 0..1 emphasis on horizontal stratocumulus sunset bars. */
  readonly stratoBars: number;
  /** 0..1 emphasis on dappled 4.2 km altocumulus mackerel ripples. */
  readonly mackerelLayer: number;
  /** 0..1 emphasis on high wispy mare's-tail cirrus streaks. */
  readonly sweepingCirrus: number;
  /** 0..1 emphasis on stratified lenticular horizon bands. */
  readonly lenticularVeil: number;
  /** Multiplier on towering cumulus / storm silhouettes. */
  readonly towerBoost: number;
  /** Cloud coverage nudge during this twilight event (-0.16..+0.20). */
  readonly coverageBias: number;
}

export interface TwilightAtmosphereState {
  readonly archetype: TwilightArchetypeId;
  readonly cloudStyle: TwilightCloudStyle;
  /** 0 outside twilight, peaks ~1 around -3°..+7° solar elevation. */
  readonly twilightWeight: number;
  /** True when local sun is rising (morning). */
  readonly isSunrise: boolean;
  readonly zenithHex: number;
  readonly midSkyHex: number;
  readonly horizonHex: number;
  readonly fogHex: number;
  readonly sunLightHex: number;
  readonly sunGlowHex: number;
  readonly ambientSkyHex: number;
  readonly ambientGroundHex: number;
  readonly midBandHeight: number;
  readonly horizonBloomPow: number;
  readonly sunGlowStrength: number;
  readonly sunDiskScale: number;
  readonly antiSolarStrength: number;
  readonly cloudLit: TwilightRgb;
  readonly cloudShadow: TwilightRgb;
  readonly cloudBase: TwilightRgb;
  readonly cloudUnderlit: TwilightRgb;
  readonly cloudTopShadow: TwilightRgb;
  readonly cloudRim: TwilightRgb;
  readonly highCloudLit: TwilightRgb;
  readonly highCloudShadow: TwilightRgb;
  readonly cloudShapes: TwilightCloudShapeWeights;
}

function rgb(r: number, g: number, b: number): TwilightRgb {
  return { r, g, b };
}

export function lerpHexColor(a: number, b: number, t: number): number {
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

function lerpRgb(a: TwilightRgb, b: TwilightRgb, t: number): TwilightRgb {
  const k = clamp(t, 0, 1);
  return {
    r: lerp(a.r, b.r, k),
    g: lerp(a.g, b.g, k),
    b: lerp(a.b, b.b, k),
  };
}

export const TWILIGHT_ARCHETYPES: Readonly<Record<TwilightArchetypeId, TwilightPaletteSpec>> = {
  fiery_ember: {
    id: 'fiery_ember',
    zenithHex: 0x1a284e,
    midSkyHex: 0xb63f2a,
    horizonHex: 0xff822c,
    fogHex: 0xc96438,
    sunLightHex: 0xff9244,
    sunGlowHex: 0xffaa38,
    ambientSkyHex: 0x72506a,
    ambientGroundHex: 0x3b261e,
    midBandHeight: 0.25,
    horizonBloomPow: 3.4,
    sunGlowStrength: 0.85,
    sunDiskScale: 1.32,
    antiSolarStrength: 0.34,
    cloudLit: rgb(1.0, 0.56, 0.30),
    cloudShadow: rgb(0.32, 0.22, 0.34),
    cloudBase: rgb(0.11, 0.08, 0.16),
    cloudUnderlit: rgb(1.0, 0.40, 0.14),
    cloudTopShadow: rgb(0.14, 0.13, 0.24),
    cloudRim: rgb(1.0, 0.62, 0.20),
    highCloudLit: rgb(1.0, 0.52, 0.28),
    highCloudShadow: rgb(0.42, 0.22, 0.34),
  },
  violet_dusk: {
    id: 'violet_dusk',
    zenithHex: 0x22174a,
    midSkyHex: 0x8e336e,
    horizonHex: 0xf47a54,
    fogHex: 0xb2585c,
    sunLightHex: 0xffa072,
    sunGlowHex: 0xff6e5e,
    ambientSkyHex: 0x6f4a7c,
    ambientGroundHex: 0x34202c,
    midBandHeight: 0.32,
    horizonBloomPow: 4.0,
    sunGlowStrength: 0.72,
    sunDiskScale: 1.18,
    antiSolarStrength: 0.58,
    cloudLit: rgb(1.0, 0.62, 0.64),
    cloudShadow: rgb(0.46, 0.23, 0.48),
    cloudBase: rgb(0.16, 0.10, 0.26),
    cloudUnderlit: rgb(1.0, 0.44, 0.52),
    cloudTopShadow: rgb(0.18, 0.11, 0.30),
    cloudRim: rgb(1.0, 0.58, 0.46),
    highCloudLit: rgb(1.0, 0.56, 0.68),
    highCloudShadow: rgb(0.44, 0.20, 0.46),
  },
  teal_and_gold: {
    id: 'teal_and_gold',
    zenithHex: 0x16425b,
    midSkyHex: 0x5c7c88,
    horizonHex: 0xf4b266,
    fogHex: 0xd09e6c,
    sunLightHex: 0xffca7a,
    sunGlowHex: 0xffe08c,
    ambientSkyHex: 0x6f94a8,
    ambientGroundHex: 0x483f30,
    midBandHeight: 0.28,
    horizonBloomPow: 4.4,
    sunGlowStrength: 0.78,
    sunDiskScale: 1.12,
    antiSolarStrength: 0.30,
    cloudLit: rgb(1.0, 0.86, 0.62),
    cloudShadow: rgb(0.40, 0.52, 0.58),
    cloudBase: rgb(0.15, 0.25, 0.32),
    cloudUnderlit: rgb(1.0, 0.68, 0.42),
    cloudTopShadow: rgb(0.20, 0.32, 0.40),
    cloudRim: rgb(1.0, 0.84, 0.46),
    highCloudLit: rgb(1.0, 0.82, 0.64),
    highCloudShadow: rgb(0.36, 0.46, 0.54),
  },
  golden_afterglow: {
    id: 'golden_afterglow',
    zenithHex: 0x264b80,
    midSkyHex: 0xc27e46,
    horizonHex: 0xffb848,
    fogHex: 0xdf9e54,
    sunLightHex: 0xffcf70,
    sunGlowHex: 0xffe478,
    ambientSkyHex: 0x8698b6,
    ambientGroundHex: 0x524228,
    midBandHeight: 0.24,
    horizonBloomPow: 3.1,
    sunGlowStrength: 0.94,
    sunDiskScale: 1.24,
    antiSolarStrength: 0.24,
    cloudLit: rgb(1.0, 0.84, 0.46),
    cloudShadow: rgb(0.54, 0.44, 0.46),
    cloudBase: rgb(0.20, 0.20, 0.28),
    cloudUnderlit: rgb(1.0, 0.66, 0.24),
    cloudTopShadow: rgb(0.26, 0.26, 0.36),
    cloudRim: rgb(1.0, 0.88, 0.38),
    highCloudLit: rgb(1.0, 0.86, 0.50),
    highCloudShadow: rgb(0.50, 0.38, 0.40),
  },
  crimson_cloudbank: {
    id: 'crimson_cloudbank',
    zenithHex: 0x161830,
    midSkyHex: 0x7a2232,
    horizonHex: 0xec4c28,
    fogHex: 0x9b3c2e,
    sunLightHex: 0xff6e42,
    sunGlowHex: 0xff4c24,
    ambientSkyHex: 0x56384a,
    ambientGroundHex: 0x2a1816,
    midBandHeight: 0.21,
    horizonBloomPow: 4.8,
    sunGlowStrength: 0.80,
    sunDiskScale: 1.38,
    antiSolarStrength: 0.44,
    cloudLit: rgb(0.96, 0.42, 0.32),
    cloudShadow: rgb(0.24, 0.16, 0.26),
    cloudBase: rgb(0.08, 0.06, 0.12),
    cloudUnderlit: rgb(1.0, 0.32, 0.18),
    cloudTopShadow: rgb(0.10, 0.09, 0.16),
    cloudRim: rgb(1.0, 0.48, 0.24),
    highCloudLit: rgb(1.0, 0.40, 0.36),
    highCloudShadow: rgb(0.32, 0.14, 0.24),
  },
  rose_copper_dawn: {
    id: 'rose_copper_dawn',
    zenithHex: 0x2e4274,
    midSkyHex: 0xb6687e,
    horizonHex: 0xf8b07a,
    fogHex: 0xd28e72,
    sunLightHex: 0xffbe8a,
    sunGlowHex: 0xffcfb0,
    ambientSkyHex: 0x8e7c9e,
    ambientGroundHex: 0x4c3a32,
    midBandHeight: 0.34,
    horizonBloomPow: 3.8,
    sunGlowStrength: 0.66,
    sunDiskScale: 1.08,
    antiSolarStrength: 0.52,
    cloudLit: rgb(1.0, 0.80, 0.78),
    cloudShadow: rgb(0.56, 0.42, 0.56),
    cloudBase: rgb(0.24, 0.20, 0.34),
    cloudUnderlit: rgb(1.0, 0.62, 0.54),
    cloudTopShadow: rgb(0.30, 0.26, 0.42),
    cloudRim: rgb(1.0, 0.78, 0.60),
    highCloudLit: rgb(1.0, 0.72, 0.76),
    highCloudShadow: rgb(0.48, 0.34, 0.48),
  },
};

const SUNRISE_ORDER: readonly TwilightArchetypeId[] = [
  'teal_and_gold',
  'rose_copper_dawn',
  'golden_afterglow',
  'violet_dusk',
  'fiery_ember',
  'crimson_cloudbank',
];

const SUNSET_ORDER: readonly TwilightArchetypeId[] = [
  'fiery_ember',
  'violet_dusk',
  'crimson_cloudbank',
  'golden_afterglow',
  'teal_and_gold',
  'rose_copper_dawn',
];

const CLOUD_STYLE_PRESETS: Readonly<Record<TwilightCloudStyle, TwilightCloudShapeWeights>> = {
  stratocumulus_bars: {
    style: 'stratocumulus_bars',
    stratoBars: 0.92,
    mackerelLayer: 0.24,
    sweepingCirrus: 0.22,
    lenticularVeil: 0.42,
    towerBoost: 0.75,
    coverageBias: 0.14,
  },
  mackerel_fire: {
    style: 'mackerel_fire',
    stratoBars: 0.28,
    mackerelLayer: 0.95,
    sweepingCirrus: 0.45,
    lenticularVeil: 0.35,
    towerBoost: 0.65,
    coverageBias: 0.08,
  },
  sweeping_cirrus: {
    style: 'sweeping_cirrus',
    stratoBars: 0.18,
    mackerelLayer: 0.32,
    sweepingCirrus: 0.96,
    lenticularVeil: 0.50,
    towerBoost: 0.80,
    coverageBias: -0.06,
  },
  broken_tower: {
    style: 'broken_tower',
    stratoBars: 0.44,
    mackerelLayer: 0.36,
    sweepingCirrus: 0.40,
    lenticularVeil: 0.20,
    towerBoost: 1.45,
    coverageBias: 0.06,
  },
  clear_ember: {
    style: 'clear_ember',
    stratoBars: 0.12,
    mackerelLayer: 0.14,
    sweepingCirrus: 0.38,
    lenticularVeil: 0.58,
    towerBoost: 0.45,
    coverageBias: -0.18,
  },
  layered_horizon: {
    style: 'layered_horizon',
    stratoBars: 0.62,
    mackerelLayer: 0.48,
    sweepingCirrus: 0.36,
    lenticularVeil: 0.88,
    towerBoost: 0.60,
    coverageBias: 0.02,
  },
};

const CLOUD_STYLE_ORDER: readonly TwilightCloudStyle[] = [
  'stratocumulus_bars',
  'mackerel_fire',
  'sweeping_cirrus',
  'broken_tower',
  'clear_ember',
  'layered_horizon',
];

/**
 * Computes the twilight mood and cloud formation variation for the current
 * date, time of day, location, and weather.
 * - Strictly 0 twilightWeight at midday (el >= 17°) and deep night (el <= -13°),
 *   so sunrise/sunset seeds swap seamlessly when twilightWeight === 0.
 */
export function resolveTwilightAtmosphere(params: {
  sunElevationDeg: number;
  dayOfYear: number;
  hourLocal: number;
  latDeg: number;
  lonDeg: number;
  cloudCoverage?: number;
  stormIntensity?: number;
}): TwilightAtmosphereState {
  const {
    sunElevationDeg,
    dayOfYear,
    hourLocal,
    latDeg,
    lonDeg,
    cloudCoverage = 0.4,
    stormIntensity = 0,
  } = params;

  const h = ((hourLocal % 24) + 24) % 24;
  const isSunrise = h < 12;

  // Twilight envelope: peaks around -2°..+7°, smoothly zero at >= +17° or <= -13°
  const upFromNight = smoothstep(-13.0, -3.5, sunElevationDeg);
  const downToDay = 1.0 - smoothstep(6.5, 17.0, sunElevationDeg);
  const rawWeight = clamp(upFromNight * downToDay, 0, 1);
  // Dampen slightly under heavy storm overcast (still tints cloud slits weakly)
  const stormDamp = 1.0 - smoothstep(0.45, 0.95, stormIntensity) * 0.58;
  const twilightWeight = rawWeight * stormDamp;

  // Deterministic event seed per (day, sunrise/sunset, quantized region)
  const latBucket = Math.round(latDeg * 0.5);
  const lonBucket = Math.round(lonDeg * 0.5);
  const eventIndex = Math.floor(dayOfYear) * 2 + (isSunrise ? 0 : 1);
  const archHash = hash1D(eventIndex, 4903 + latBucket * 31 + lonBucket * 17);
  const styleHash = hash1D(eventIndex, 8117 + latBucket * 43 + lonBucket * 23);

  const archList = isSunrise ? SUNRISE_ORDER : SUNSET_ORDER;
  const primaryId = archList[Math.floor(archHash * archList.length) % archList.length];
  const secondaryId = archList[(Math.floor(archHash * archList.length) + 1) % archList.length];
  const subMix = clamp((archHash * archList.length) % 1, 0, 1) * 0.35;

  const p0 = TWILIGHT_ARCHETYPES[primaryId];
  const p1 = TWILIGHT_ARCHETYPES[secondaryId];

  // Pick cloud formation style; stormy weather biases toward stratocumulus bars or broken towers
  let styleIdx = Math.floor(styleHash * CLOUD_STYLE_ORDER.length) % CLOUD_STYLE_ORDER.length;
  if (stormIntensity > 0.45) {
    styleIdx = styleHash < 0.55 ? 0 : 3; // stratocumulus_bars or broken_tower
  } else if (cloudCoverage > 0.72 && CLOUD_STYLE_ORDER[styleIdx] === 'clear_ember') {
    styleIdx = 1; // mackerel_fire
  }
  const styleId = CLOUD_STYLE_ORDER[styleIdx];
  const baseShapes = CLOUD_STYLE_PRESETS[styleId];

  // Fade cloud shape variations smoothly in/out around twilight & mild day carryover
  const shapeBlend = smoothstep(0.05, 0.55, rawWeight);
  const cloudShapes: TwilightCloudShapeWeights = {
    style: styleId,
    stratoBars: lerp(0.32, baseShapes.stratoBars, shapeBlend),
    mackerelLayer: lerp(0.22, baseShapes.mackerelLayer, shapeBlend),
    sweepingCirrus: lerp(0.42, baseShapes.sweepingCirrus, shapeBlend),
    lenticularVeil: lerp(0.25, baseShapes.lenticularVeil, shapeBlend),
    towerBoost: lerp(1.0, baseShapes.towerBoost, shapeBlend),
    coverageBias: lerp(0, baseShapes.coverageBias, shapeBlend),
  };

  return {
    archetype: primaryId,
    cloudStyle: styleId,
    twilightWeight,
    isSunrise,
    zenithHex: lerpHexColor(p0.zenithHex, p1.zenithHex, subMix),
    midSkyHex: lerpHexColor(p0.midSkyHex, p1.midSkyHex, subMix),
    horizonHex: lerpHexColor(p0.horizonHex, p1.horizonHex, subMix),
    fogHex: lerpHexColor(p0.fogHex, p1.fogHex, subMix),
    sunLightHex: lerpHexColor(p0.sunLightHex, p1.sunLightHex, subMix),
    sunGlowHex: lerpHexColor(p0.sunGlowHex, p1.sunGlowHex, subMix),
    ambientSkyHex: lerpHexColor(p0.ambientSkyHex, p1.ambientSkyHex, subMix),
    ambientGroundHex: lerpHexColor(p0.ambientGroundHex, p1.ambientGroundHex, subMix),
    midBandHeight: lerp(p0.midBandHeight, p1.midBandHeight, subMix),
    horizonBloomPow: lerp(p0.horizonBloomPow, p1.horizonBloomPow, subMix),
    sunGlowStrength: lerp(p0.sunGlowStrength, p1.sunGlowStrength, subMix),
    sunDiskScale: lerp(p0.sunDiskScale, p1.sunDiskScale, subMix),
    antiSolarStrength: lerp(p0.antiSolarStrength, p1.antiSolarStrength, subMix),
    cloudLit: lerpRgb(p0.cloudLit, p1.cloudLit, subMix),
    cloudShadow: lerpRgb(p0.cloudShadow, p1.cloudShadow, subMix),
    cloudBase: lerpRgb(p0.cloudBase, p1.cloudBase, subMix),
    cloudUnderlit: lerpRgb(p0.cloudUnderlit, p1.cloudUnderlit, subMix),
    cloudTopShadow: lerpRgb(p0.cloudTopShadow, p1.cloudTopShadow, subMix),
    cloudRim: lerpRgb(p0.cloudRim, p1.cloudRim, subMix),
    highCloudLit: lerpRgb(p0.highCloudLit, p1.highCloudLit, subMix),
    highCloudShadow: lerpRgb(p0.highCloudShadow, p1.highCloudShadow, subMix),
    cloudShapes,
  };
}
