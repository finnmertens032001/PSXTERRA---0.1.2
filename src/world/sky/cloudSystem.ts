/**
 * Pure world-anchored 3D cloud layout, altitude bands, weather/season/time
 * regimes, grow/morph/dissolve lifecycle, LOD selection, Cloud Quality presets,
 * cloud-immersion flight math, and flight-ceiling / camera-range math.
 * ZERO Three.js imports (unit-testable).
 */

import { clamp, lerp, smoothstep } from '../../core/math';
import { hash1D, hash2D } from '../../core/noise';
import type { TwilightCloudShapeWeights } from './twilightProfiles';

export type CloudKind =
  | 'stratus'
  | 'stratocumulus'
  | 'cumulus'
  | 'cumulus_tower'
  | 'altocumulus'
  | 'cirrus'
  | 'cumulonimbus';

export type CloudLodBand = 'near' | 'impostor' | 'far';
export type CloudQualityOption = 'off' | 'low' | 'medium' | 'high' | 'auto';
export type ConcreteCloudQuality = 'low' | 'medium' | 'high';

export interface CloudBandRange {
  readonly minBaseM: number;
  readonly maxBaseM: number;
  readonly minTopM: number;
  readonly maxTopM: number;
}

/** Heights above local ground (m). */
export const CLOUD_ALTITUDE_BANDS: Readonly<Record<CloudKind, CloudBandRange>> = {
  stratus: { minBaseM: 200, maxBaseM: 1000, minTopM: 320, maxTopM: 1000 },
  stratocumulus: { minBaseM: 650, maxBaseM: 1750, minTopM: 980, maxTopM: 2350 },
  cumulus: { minBaseM: 800, maxBaseM: 2000, minTopM: 1150, maxTopM: 3100 },
  cumulus_tower: { minBaseM: 850, maxBaseM: 1800, minTopM: 2600, maxTopM: 5800 },
  altocumulus: { minBaseM: 2000, maxBaseM: 6000, minTopM: 2250, maxTopM: 6400 },
  cirrus: { minBaseM: 6000, maxBaseM: 10000, minTopM: 6150, maxTopM: 10000 },
  cumulonimbus: { minBaseM: 900, maxBaseM: 1650, minTopM: 6500, maxTopM: 10000 },
};

/** Square wrapping world domain (m) centered on world origin (0, 0) — larger 36 km map prevents repetition. */
export const CLOUD_DOMAIN_M = 36000;
export const CLOUD_HALF_DOMAIN_M = CLOUD_DOMAIN_M * 0.5;

/** Flight ceiling above local ground (m) so the player can fly well above 10 km cloud tops. */
export const CLOUD_FLIGHT_CEILING_ABOVE_GROUND_M = 12500;

/** Camera far clip distance (m) accommodating 10–12 km flight altitudes and distant 3D clouds. */
export const CLOUD_CAMERA_FAR_M = 68000;

/** Sky dome and starfield radii inside CLOUD_CAMERA_FAR_M. */
export const SKY_DOME_RADIUS_M = 58000;
export const STAR_FIELD_RADIUS_M = 48000;

/** LOD transition distances (m) with overlap bands for stable world-space dithering. */
export const CLOUD_LOD_NEAR_END_M = 7800;
export const CLOUD_LOD_IMPOSTOR_START_M = 6200;
export const CLOUD_LOD_IMPOSTOR_END_M = 20500;
export const CLOUD_LOD_FAR_START_M = 16500;

export interface CloudQualityConfig {
  readonly id: 'off' | ConcreteCloudQuality;
  readonly enabled: boolean;
  readonly nearEndM: number;
  readonly impostorStartM: number;
  readonly impostorEndM: number;
  readonly farStartM: number;
  /** Fraction of cluster puffs kept (1.0 = full cauliflower density, lower = cheaper). */
  readonly puffDetailRatio: number;
  readonly showCirrusLow: boolean;
  readonly showCirrusHigh: boolean;
  readonly showStratocumulusDeck: boolean;
  readonly showSeaOfClouds: boolean;
  readonly showSunRays: boolean;
  readonly showWisps: boolean;
  readonly shadowEnabled: boolean;
  /** Minimum seconds between cloud lighting color re-evaluations (saves CPU & keeps transitions smooth). */
  readonly lightUpdateIntervalS: number;
  /** Approximate FPS budget hint shown in Options UI (measured live when playing). */
  readonly labelHint: string;
}

export const CLOUD_QUALITY_PRESETS: Readonly<Record<'off' | ConcreteCloudQuality, CloudQualityConfig>> = {
  off: {
    id: 'off',
    enabled: false,
    nearEndM: 0,
    impostorStartM: 0,
    impostorEndM: 0,
    farStartM: 0,
    puffDetailRatio: 0,
    showCirrusLow: false,
    showCirrusHigh: false,
    showStratocumulusDeck: false,
    showSeaOfClouds: false,
    showSunRays: false,
    showWisps: false,
    shadowEnabled: false,
    lightUpdateIntervalS: 0.5,
    labelHint: 'Off (fastest, no clouds or cloud shadows)',
  },
  low: {
    id: 'low',
    enabled: true,
    nearEndM: 4800,
    impostorStartM: 3600,
    impostorEndM: 14500,
    farStartM: 11500,
    puffDetailRatio: 0.58,
    showCirrusLow: true,
    showCirrusHigh: false,
    showStratocumulusDeck: false,
    showSeaOfClouds: true,
    showSunRays: false,
    showWisps: true,
    shadowEnabled: true,
    lightUpdateIntervalS: 0.25,
    labelHint: 'Low (shorter 3D range, 1 cirrus layer, no rays)',
  },
  medium: {
    id: 'medium',
    enabled: true,
    nearEndM: CLOUD_LOD_NEAR_END_M,
    impostorStartM: CLOUD_LOD_IMPOSTOR_START_M,
    impostorEndM: CLOUD_LOD_IMPOSTOR_END_M,
    farStartM: CLOUD_LOD_FAR_START_M,
    puffDetailRatio: 0.85,
    showCirrusLow: true,
    showCirrusHigh: true,
    showStratocumulusDeck: true,
    showSeaOfClouds: true,
    showSunRays: true,
    showWisps: true,
    shadowEnabled: true,
    lightUpdateIntervalS: 0.14,
    labelHint: 'Medium (balanced 3D puffs, impostors, cirrus, rays)',
  },
  high: {
    id: 'high',
    enabled: true,
    nearEndM: 10800,
    impostorStartM: 8800,
    impostorEndM: 26500,
    farStartM: 20500,
    puffDetailRatio: 1.0,
    showCirrusLow: true,
    showCirrusHigh: true,
    showStratocumulusDeck: true,
    showSeaOfClouds: true,
    showSunRays: true,
    showWisps: true,
    shadowEnabled: true,
    lightUpdateIntervalS: 0.08,
    labelHint: 'High (full 3D cauliflower clusters to 10.8 km)',
  },
};

export function resolveCloudQualityConfig(
  option: CloudQualityOption,
  autoTier: 0 | 1 | 2 = 1,
): CloudQualityConfig {
  if (option === 'off') return CLOUD_QUALITY_PRESETS.off;
  if (option === 'auto') {
    const picked: ConcreteCloudQuality =
      autoTier === 0 ? 'high' : autoTier === 1 ? 'medium' : 'low';
    return CLOUD_QUALITY_PRESETS[picked];
  }
  return CLOUD_QUALITY_PRESETS[option];
}

export interface CloudPuffSeed {
  ox: number;
  oy: number;
  oz: number;
  sx: number;
  sy: number;
  sz: number;
  rotY: number;
  shadeBias: number; // -0.18 bottom .. +0.20 crown
  /** Priority in [0..1] for cheap Cloud Quality puff scaling (low keeps primary silhouette puffs). */
  importance: number;
  /** Phase offset in [0..1] for subtle independent billowing/morphing. */
  morphOffset: number;
}

export interface WorldCloudAnchor {
  id: number;
  kind: CloudKind;
  /** World-space X anchor (m) before wind drift wrapping. */
  x: number;
  /** Base height above local ground (m). */
  baseY: number;
  /** Top height above local ground (m). */
  topY: number;
  /** World-space Z anchor (m) before wind drift wrapping. */
  z: number;
  /** Horizontal footprint radius (m). */
  radiusM: number;
  /** Anisotropic X/Z stretch factors for elongated bars, lenticular shelves, and cirrus plumes. */
  stretchX: number;
  stretchZ: number;
  /** Distant impostor atlas tile (0..3). */
  impostorTile: number;
  /** Wind drift multiplier (higher clouds move faster / sheared). */
  windFactor: number;
  /** Rotation in radians around Y axis. */
  yaw: number;
  /** Threshold in [0..1] controlling when this cloud appears as effective coverage rises. */
  appearThreshold: number;
  /** Lifecycle duration in seconds (grow -> mature -> dissolve -> pause). */
  lifePeriodS: number;
  /** Normalized initial phase in [0..1]. */
  lifePhase0: number;
  puffs: CloudPuffSeed[];
}

export interface WorldCloudLayout {
  anchors: WorldCloudAnchor[];
  totalPuffs: number;
  countsByKind: Record<CloudKind, number>;
}

/** Per-kind visibility/density regime driven by weather, season (dayOfYear + latDeg), and local hour. */
export interface CloudRegime {
  /** Normalized season index in [0..1]: 0=winter, 0.25=spring, 0.5=summer, 0.75=autumn. */
  seasonPhase: number;
  /** Summer-to-winter convective warmth in [0..1]. */
  warmth: number;
  /** Clear-sky factor in [0..1] (1 on crisp sunny low-coverage days). */
  clearSkyFactor: number;
  /** Storminess factor in [0..1] driving anvil towers & darker bases. */
  stormFactor: number;
  /** Effective coverage modifier per cloud kind in [0..1]. */
  weights: Readonly<Record<CloudKind, number>>;
}

export interface CloudLifeState {
  /** Horizontal/overall scale multiplier in [0..1.18] (0 when dissolved). */
  scale: number;
  /** Vertical billow multiplier in [0.4..1.28]. */
  heightScale: number;
  /** Slow morph phase (radians) for organic puff breathing & drift. */
  morphAngle: number;
  /** True when the cloud is visible (not in dissolved rest period). */
  active: boolean;
}

export interface CloudImmersionState {
  /** Smooth 0..1 whiteout density when camera is inside/near a cloud volume. */
  density: number;
  /** Smooth 0..1 drifting wisp visibility (peaks entering/exiting & inside clouds). */
  wispFactor: number;
  /** Smooth 0..1 "sea of clouds" view factor when flying well above the cumulus/stratus deck. */
  seaAboveFactor: number;
  /** Dominant cloud kind surrounding camera, or null when clear. */
  insideKind: CloudKind | null;
  /** 0 = deep dark cloud base, 1 = sunlit upper crown (tints whiteout authentically). */
  verticalPos01: number;
}

/** Wraps a world coordinate seamlessly into [-domainM/2, +domainM/2]. */
export function wrapCloudCoord(value: number, domainM = CLOUD_DOMAIN_M): number {
  const half = domainM * 0.5;
  const wrapped = (((value + half) % domainM) + domainM) % domainM;
  return wrapped - half;
}

/** Computes world-space position of an anchor after wind drift (never depends on cameraPos). */
export function evaluateCloudWorldPos(
  anchor: Pick<WorldCloudAnchor, 'x' | 'z' | 'baseY' | 'windFactor'>,
  windOffsetX: number,
  windOffsetZ: number,
  baseGroundY: number,
  domainM = CLOUD_DOMAIN_M,
): { x: number; y: number; z: number } {
  return {
    x: wrapCloudCoord(anchor.x + windOffsetX * anchor.windFactor, domainM),
    y: baseGroundY + anchor.baseY,
    z: wrapCloudCoord(anchor.z + windOffsetZ * anchor.windFactor, domainM),
  };
}

/** Flight ceiling (m) above local ground so players can fly above 10 km cloud tops. */
export function computeCloudFlightCeiling(localGroundY: number): number {
  return Math.max(CLOUD_FLIGHT_CEILING_ABOVE_GROUND_M, localGroundY + CLOUD_FLIGHT_CEILING_ABOVE_GROUND_M);
}

/** Dynamically raises camera.near at high altitude to preserve depth precision across 68 km far plane. */
export function resolveCloudCameraNearFar(altAboveGroundM: number): { near: number; far: number } {
  const t = smoothstep(250, 6000, Math.max(0, altAboveGroundM));
  return {
    near: 0.55 + t * 5.45, // 0.55 m near ground -> 6.0 m high above clouds
    far: CLOUD_CAMERA_FAR_M,
  };
}

/** Scales flight speed smoothly above 300 m so climbing to 10 km clouds feels responsive without altering low flight. */
export function resolveCloudFlySpeed(baseSpeedMps: number, altAboveGroundM: number): number {
  const boostT = smoothstep(300, 3500, Math.max(0, altAboveGroundM));
  return baseSpeedMps * (1 + boostT * 3.4);
}

/** Returns primary LOD band for a cloud at horizontal distance distM. */
export function selectCloudLod(distM: number, cfg: CloudQualityConfig = CLOUD_QUALITY_PRESETS.medium): CloudLodBand {
  if (!cfg.enabled) return 'far';
  if (distM < cfg.impostorStartM) return 'near';
  if (distM < cfg.farStartM) return 'impostor';
  return 'far';
}

/**
 * Computes weather, season, time-of-day, and twilight-style cloud regime.
 * - Low coverage yields crisp clear-sky days (sparse fair-weather cumulus/cirrus).
 * - Warm summer afternoons favor cauliflower cumulus, towering cumulus & storms.
 * - Cool mornings favor low stratus / valley fog layers.
 * - Autumn/winter favor broad stratocumulus & overcast sheets.
 * - Twilight cloud styles shift the emphasis between stratocumulus bars,
 *   dappled altocumulus mackerel ripples, sweeping cirrus, and towers.
 */
export function resolveCloudRegime(
  baseCoverage: number,
  dayOfYear: number,
  latDeg: number,
  hourLocal: number,
  twilightShapes?: TwilightCloudShapeWeights,
): CloudRegime {
  const cov = clamp(baseCoverage + (twilightShapes?.coverageBias ?? 0) * (1 - smoothstep(0.65, 0.95, baseCoverage)), 0, 1);
  // Hemisphere-aware season phase (0 = winter solstice, 0.5 = summer solstice)
  const rawPhase = ((dayOfYear - 355 + 365) % 365) / 365;
  const seasonPhase = latDeg < 0 ? (rawPhase + 0.5) % 1 : rawPhase;
  // Warmth peaks near summer (0.5) and dips near winter (0 / 1)
  const warmth = 0.5 - 0.5 * Math.cos(seasonPhase * Math.PI * 2);

  // Clear sky days when user or weather drops coverage low
  const clearSkyFactor = 1 - smoothstep(0.06, 0.30, cov);

  // Diurnal curves: morning stratus (04..10h), afternoon convection (11..19h)
  const h = ((hourLocal % 24) + 24) % 24;
  const morningFog =
    smoothstep(3.0, 6.5, h) * (1 - smoothstep(8.5, 11.8, h));
  const afternoonConvect =
    smoothstep(9.5, 14.5, h) * (1 - smoothstep(17.5, 22.0, h));

  const stormFactor =
    smoothstep(0.56, 0.90, cov) * (0.45 + warmth * 0.35 + afternoonConvect * 0.35);

  const stratoBarGain = twilightShapes ? 0.85 + twilightShapes.stratoBars * 0.45 : 1.0;
  const mackerelGain = twilightShapes ? 0.80 + twilightShapes.mackerelLayer * 0.55 : 1.0;
  const cirrusGain = twilightShapes ? 0.78 + twilightShapes.sweepingCirrus * 0.52 : 1.0;
  const towerGain = twilightShapes ? twilightShapes.towerBoost : 1.0;

  const stratusWeight = clamp(
    cov * (0.28 + morningFog * 0.72 + (1 - warmth) * 0.32 + (twilightShapes?.lenticularVeil ?? 0) * 0.22) - clearSkyFactor * 0.35,
    0,
    1,
  );
  const stratocumulusWeight = clamp(
    (cov * (0.42 + (1 - warmth) * 0.45 + smoothstep(0.45, 0.85, cov) * 0.25) - clearSkyFactor * 0.40) * stratoBarGain,
    0,
    1,
  );
  const cumulusWeight = clamp(
    (0.08 + cov * 0.92) * (0.55 + warmth * 0.25 + afternoonConvect * 0.30) * (1 - clearSkyFactor * 0.58),
    0,
    1,
  );
  const towerWeight = clamp(
    smoothstep(0.26, 0.78, cov) * (0.42 + warmth * 0.32 + afternoonConvect * 0.42) * towerGain,
    0,
    1,
  );
  const altocumulusWeight = clamp(
    smoothstep(0.10, 0.65, cov) * (0.55 + (1 - Math.abs(seasonPhase - 0.75) * 2.0) * 0.18) * mackerelGain,
    0,
    1,
  );
  const cirrusWeight = clamp(
    (0.18 + cov * 0.64) * (1 - stormFactor * 0.25) * cirrusGain,
    0,
    1,
  );
  const cumulonimbusWeight = clamp(
    stormFactor * 1.15,
    0,
    1,
  );

  return {
    seasonPhase,
    warmth,
    clearSkyFactor,
    stormFactor,
    weights: {
      stratus: stratusWeight,
      stratocumulus: stratocumulusWeight,
      cumulus: cumulusWeight,
      cumulus_tower: towerWeight,
      altocumulus: altocumulusWeight,
      cirrus: cirrusWeight,
      cumulonimbus: cumulonimbusWeight,
    },
  };
}

/**
 * Evaluates slow organic grow -> mature billow -> dissolve lifecycle for a cloud anchor.
 * Never produces sudden pops because scale ramps smoothly to/from 0 at cycle edges.
 */
export function evaluateCloudLifeState(
  anchor: Pick<WorldCloudAnchor, 'lifePeriodS' | 'lifePhase0' | 'kind'>,
  simTimeSec: number,
): CloudLifeState {
  const period = Math.max(60, anchor.lifePeriodS);
  const u = (((simTimeSec / period) + anchor.lifePhase0) % 1 + 1) % 1;
  // 0.00..0.18 grow, 0.18..0.68 mature breathing, 0.68..0.88 dissolve, 0.88..1.00 clear rest
  const grow = smoothstep(0.0, 0.18, u);
  const dissolve = 1 - smoothstep(0.68, 0.88, u);
  const envelope = grow * dissolve;

  if (envelope <= 0.008) {
    return {
      scale: 0,
      heightScale: 0.4,
      morphAngle: u * Math.PI * 2,
      active: false,
    };
  }

  const morphAngle = u * Math.PI * 2;
  const breath = Math.sin(morphAngle * 3.0) * 0.06 + Math.cos(morphAngle * 2.0) * 0.04;
  // Towering cumulus & storms pulse more vertically than flat stratus sheets
  const vertAmp =
    anchor.kind === 'cumulonimbus' || anchor.kind === 'cumulus_tower'
      ? 0.18
      : anchor.kind === 'cumulus'
        ? 0.11
        : 0.05;

  return {
    scale: clamp(envelope * (0.94 + breath), 0, 1.15),
    heightScale: clamp(lerp(0.45, 1.0, grow) * (1 + breath * vertAmp * 10), 0.42, 1.28),
    morphAngle,
    active: true,
  };
}

/** Computes organic, jittered non-grid (x, z) coordinates inside [-half, +half]. */
function sampleJitteredPos(idx: number, total: number, seed: number, half: number): { x: number; z: number } {
  const frac = (idx + 0.37 + (hash1D(idx, seed + 11) - 0.5) * 0.48) / Math.max(1, total);
  const r = Math.sqrt(clamp(frac, 0.015, 1)) * half * 0.96;
  const angle = idx * 2.399963229728653 + (hash1D(idx, seed + 29) - 0.5) * 1.35;
  const jx = (hash2D(idx, 1, seed + 47) - 0.5) * 2800;
  const jz = (hash2D(idx, 2, seed + 61) - 0.5) * 2800;
  return {
    x: wrapCloudCoord(Math.cos(angle) * r + jx),
    z: wrapCloudCoord(Math.sin(angle) * r + jz),
  };
}

function buildClusterPuffs(
  kind: CloudKind,
  radiusM: number,
  heightM: number,
  seed: number,
): CloudPuffSeed[] {
  const puffs: CloudPuffSeed[] = [];

  if (kind === 'stratus') {
    const count = 5 + Math.floor(hash1D(seed, 101) * 3);
    for (let i = 0; i < count; i++) {
      const a = hash1D(i, seed + 13) * Math.PI * 2;
      const d = hash1D(i, seed + 31) * radiusM * 0.72;
      const sx = radiusM * (0.46 + hash1D(i, seed + 43) * 0.42);
      const sz = radiusM * (0.30 + hash1D(i, seed + 59) * 0.34);
      const sy = Math.max(40, heightM * (0.45 + hash1D(i, seed + 71) * 0.35));
      puffs.push({
        ox: Math.cos(a) * d,
        oy: (hash1D(i, seed + 83) - 0.5) * heightM * 0.22 + sy * 0.48,
        oz: Math.sin(a) * d,
        sx,
        sy,
        sz,
        rotY: hash1D(i, seed + 97) * Math.PI * 2,
        shadeBias: -0.08 + (hash1D(i, seed + 109) - 0.5) * 0.08,
        importance: i < 2 ? 0.15 : i / count,
        morphOffset: hash1D(i, seed + 149),
      });
    }
    return puffs;
  }

  if (kind === 'stratocumulus') {
    const count = 7 + Math.floor(hash1D(seed, 163) * 4);
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + (hash1D(i, seed + 17) - 0.5) * 0.9;
      const d = (0.14 + hash1D(i, seed + 29) * 0.74) * radiusM;
      const sx = radiusM * (0.36 + hash1D(i, seed + 43) * 0.30);
      const sz = radiusM * (0.28 + hash1D(i, seed + 57) * 0.24);
      const sy = Math.max(75, heightM * (0.38 + hash1D(i, seed + 73) * 0.28));
      puffs.push({
        ox: Math.cos(a) * d,
        oy: sy * 0.42 + hash1D(i, seed + 89) * heightM * 0.26,
        oz: Math.sin(a) * d,
        sx,
        sy,
        sz,
        rotY: hash1D(i, seed + 101) * Math.PI * 2,
        shadeBias: -0.06 + (hash1D(i, seed + 115) - 0.4) * 0.14,
        importance: i < 3 ? 0.1 : i / count,
        morphOffset: hash1D(i, seed + 151),
      });
    }
    return puffs;
  }

  if (kind === 'cumulus') {
    const count = 6 + Math.floor(hash1D(seed, 211) * 4);
    for (let i = 0; i < count; i++) {
      const isCrown = i >= count - 2;
      const a = hash1D(i, seed + 19) * Math.PI * 2;
      const d = (isCrown ? 0.10 + hash1D(i, seed + 23) * 0.26 : 0.20 + hash1D(i, seed + 37) * 0.56) * radiusM;
      const sx = radiusM * (isCrown ? 0.30 + hash1D(i, seed + 41) * 0.20 : 0.36 + hash1D(i, seed + 53) * 0.24);
      const sz = radiusM * (isCrown ? 0.28 + hash1D(i, seed + 67) * 0.18 : 0.32 + hash1D(i, seed + 79) * 0.22);
      const sy = heightM * (isCrown ? 0.34 + hash1D(i, seed + 89) * 0.22 : 0.24 + hash1D(i, seed + 103) * 0.18);
      const oy = isCrown
        ? heightM * (0.48 + hash1D(i, seed + 113) * 0.26)
        : heightM * (0.14 + hash1D(i, seed + 127) * 0.14);
      puffs.push({
        ox: Math.cos(a) * d,
        oy,
        oz: Math.sin(a) * d,
        sx,
        sy,
        sz,
        rotY: hash1D(i, seed + 137) * Math.PI * 2,
        shadeBias: isCrown ? 0.16 : -0.11 + (oy / Math.max(1, heightM)) * 0.18,
        importance: isCrown ? 0.12 : i < 3 ? 0.25 : i / count,
        morphOffset: hash1D(i, seed + 157),
      });
    }
    return puffs;
  }

  if (kind === 'cumulus_tower') {
    const tiers = 4;
    for (let t = 0; t < tiers; t++) {
      const hFrac = t / (tiers - 1);
      const count = t === 0 ? 4 : 3;
      const spread = t === 0 ? radiusM * 0.56 : radiusM * (0.36 - hFrac * 0.14);
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + hash1D(t * 19 + i, seed + 29) * 0.85;
        const d = (0.18 + hash1D(t * 23 + i, seed + 41) * 0.82) * spread;
        const sx = radiusM * (0.38 - hFrac * 0.08 + hash1D(t * 11 + i, seed + 53) * 0.18);
        const sz = radiusM * (0.34 - hFrac * 0.08 + hash1D(t * 13 + i, seed + 67) * 0.16);
        const sy = heightM * (0.22 + (t === tiers - 1 ? 0.06 : 0) + hash1D(t * 17 + i, seed + 79) * 0.08);
        puffs.push({
          ox: Math.cos(a) * d,
          oy: hFrac * heightM * 0.78 + sy * 0.35,
          oz: Math.sin(a) * d,
          sx,
          sy,
          sz,
          rotY: hash1D(t * 31 + i, seed + 97) * Math.PI * 2,
          shadeBias: t === 0 ? -0.16 : t === tiers - 1 ? 0.20 : -0.02 + hFrac * 0.14,
          importance: i === 0 || t === tiers - 1 ? 0.14 : (t * 0.18 + i * 0.22),
          morphOffset: hash1D(t * 37 + i, seed + 163),
        });
      }
    }
    return puffs;
  }

  if (kind === 'altocumulus') {
    const count = 5 + Math.floor(hash1D(seed, 313) * 3);
    for (let i = 0; i < count; i++) {
      const a = hash1D(i, seed + 17) * Math.PI * 2;
      const d = hash1D(i, seed + 29) * radiusM * 0.72;
      const sx = radiusM * (0.34 + hash1D(i, seed + 47) * 0.30);
      const sz = radiusM * (0.24 + hash1D(i, seed + 61) * 0.22);
      const sy = Math.max(60, heightM * (0.38 + hash1D(i, seed + 73) * 0.26));
      puffs.push({
        ox: Math.cos(a) * d,
        oy: hash1D(i, seed + 87) * heightM * 0.34 + sy * 0.36,
        oz: Math.sin(a) * d,
        sx,
        sy,
        sz,
        rotY: hash1D(i, seed + 99) * Math.PI * 2,
        shadeBias: 0.04 + (hash1D(i, seed + 111) - 0.5) * 0.12,
        importance: i < 2 ? 0.16 : i / count,
        morphOffset: hash1D(i, seed + 167),
      });
    }
    return puffs;
  }

  if (kind === 'cumulonimbus') {
    const tiers = 5;
    for (let t = 0; t < tiers; t++) {
      const hFrac = t / (tiers - 1);
      const count = t === 0 ? 4 : t === tiers - 1 ? 5 : 3;
      const ringSpread =
        t === 0 ? radiusM * 0.58 : t === tiers - 1 ? radiusM * 0.92 : radiusM * (0.28 + (1 - hFrac) * 0.18);
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + hash1D(t * 17 + i, seed + 21) * 0.9;
        const d = (0.25 + hash1D(t * 23 + i, seed + 33) * 0.75) * ringSpread;
        const sx =
          radiusM *
          (t === tiers - 1 ? 0.48 + hash1D(i, seed + 45) * 0.24 : 0.36 + hash1D(t * 13 + i, seed + 55) * 0.20);
        const sz =
          radiusM *
          (t === tiers - 1 ? 0.40 + hash1D(i, seed + 65) * 0.22 : 0.34 + hash1D(t * 19 + i, seed + 75) * 0.18);
        const sy = heightM * (t === tiers - 1 ? 0.10 : 0.18 + hash1D(t * 11 + i, seed + 85) * 0.06);
        puffs.push({
          ox: Math.cos(a) * d,
          oy: hFrac * heightM * 0.88 + sy * 0.3,
          oz: Math.sin(a) * d,
          sx,
          sy,
          sz,
          rotY: hash1D(t * 31 + i, seed + 95) * Math.PI * 2,
          shadeBias: t === 0 ? -0.18 : t === tiers - 1 ? 0.19 : -0.05 + hFrac * 0.16,
          importance: i < 2 ? 0.1 : i / count,
          morphOffset: hash1D(t * 41 + i, seed + 173),
        });
      }
    }
    return puffs;
  }

  // Cirrus 3D feathery tuft cluster
  const cCount = 4 + Math.floor(hash1D(seed, 501) * 3);
  for (let i = 0; i < cCount; i++) {
    const t = i / Math.max(1, cCount - 1) - 0.5;
    puffs.push({
      ox: t * radiusM * 1.15,
      oy: (hash1D(i, seed + 511) - 0.5) * heightM * 0.4,
      oz: (hash1D(i, seed + 521) - 0.5) * radiusM * 0.36,
      sx: radiusM * (0.48 + hash1D(i, seed + 531) * 0.34),
      sy: Math.max(36, heightM * (0.36 + hash1D(i, seed + 541) * 0.25)),
      sz: radiusM * (0.20 + hash1D(i, seed + 551) * 0.18),
      rotY: hash1D(i, seed + 561) * Math.PI * 2,
      shadeBias: 0.15,
      importance: i < 2 ? 0.12 : i / cCount,
      morphOffset: hash1D(i, seed + 571),
    });
  }
  return puffs;
}

/** Builds deterministic, irregular world-anchored cloud anchors across all altitude layers. */
export function buildWorldCloudLayout(seed = 4111): WorldCloudLayout {
  const anchors: WorldCloudAnchor[] = [];
  const countsByKind: Record<CloudKind, number> = {
    stratus: 0,
    stratocumulus: 0,
    cumulus: 0,
    cumulus_tower: 0,
    altocumulus: 0,
    cirrus: 0,
    cumulonimbus: 0,
  };
  let id = 1;
  let totalPuffs = 0;

  const addBatch = (
    kind: CloudKind,
    count: number,
    baseSeed: number,
    minR: number,
    maxR: number,
    windFactor: number,
    minLifeS: number,
    maxLifeS: number,
  ) => {
    const band = CLOUD_ALTITUDE_BANDS[kind];
    for (let i = 0; i < count; i++) {
      const s = baseSeed + i * 97;
      const pos = sampleJitteredPos(i, count, s, CLOUD_HALF_DOMAIN_M);
      const baseY = band.minBaseM + hash1D(i, s + 3) * (band.maxBaseM - band.minBaseM);
      const rawHeight =
        kind === 'cumulonimbus'
          ? 5200 + hash1D(i, s + 7) * 2600
          : kind === 'cumulus_tower'
            ? 1650 + hash1D(i, s + 7) * 1550
            : kind === 'cumulus'
              ? 320 + hash1D(i, s + 7) * 600
              : kind === 'stratocumulus'
                ? 240 + hash1D(i, s + 7) * 320
                : kind === 'altocumulus'
                  ? 200 + hash1D(i, s + 7) * 260
                  : kind === 'cirrus'
                    ? 150 + hash1D(i, s + 7) * 200
                    : 130 + hash1D(i, s + 7) * 210;
      const topY = Math.min(band.maxTopM, baseY + rawHeight);
      const radiusM = minR + hash1D(i, s + 15) * (maxR - minR);
      const puffs = buildClusterPuffs(kind, radiusM, Math.max(80, topY - baseY), s + 31);

      // Shape diversity kept compact so stretched clouds never break into separated blobs
      let stretchX = 1.0;
      let stretchZ = 1.0;
      let impostorTile = 0;
      if (kind === 'stratocumulus') {
        stretchX = 1.18 + hash1D(i, s + 81) * 0.42;
        stretchZ = 0.80 + hash1D(i, s + 83) * 0.25;
        impostorTile = 1;
      } else if (kind === 'stratus') {
        stretchX = 1.24 + hash1D(i, s + 81) * 0.46;
        stretchZ = 0.78 + hash1D(i, s + 83) * 0.26;
        impostorTile = 1;
      } else if (kind === 'altocumulus') {
        stretchX = 1.10 + hash1D(i, s + 81) * 0.34;
        stretchZ = 0.82 + hash1D(i, s + 83) * 0.24;
        impostorTile = 3;
      } else if (kind === 'cirrus') {
        stretchX = 1.28 + hash1D(i, s + 81) * 0.44;
        stretchZ = 0.72 + hash1D(i, s + 83) * 0.24;
        impostorTile = 3;
      } else if (kind === 'cumulus_tower' || kind === 'cumulonimbus') {
        stretchX = 0.94 + hash1D(i, s + 81) * 0.20;
        stretchZ = 0.92 + hash1D(i, s + 83) * 0.20;
        impostorTile = 2;
      } else {
        stretchX = 0.92 + hash1D(i, s + 81) * 0.32;
        stretchZ = 0.88 + hash1D(i, s + 83) * 0.28;
        impostorTile = hash1D(i, s + 85) > 0.65 ? 1 : 0;
      }

      const appearThreshold =
        kind === 'cumulonimbus'
          ? 0.25 + hash1D(i, s + 41) * 0.55
          : kind === 'cumulus_tower'
            ? 0.14 + hash1D(i, s + 41) * 0.65
            : kind === 'stratus'
              ? 0.14 + hash1D(i, s + 41) * 0.66
              : kind === 'stratocumulus'
                ? 0.12 + hash1D(i, s + 41) * 0.66
                : kind === 'cirrus'
                  ? 0.08 + hash1D(i, s + 41) * 0.68
                  : hash1D(i, s + 41) * 0.85;
      const lifePeriodS = minLifeS + hash1D(i, s + 71) * (maxLifeS - minLifeS);
      const lifePhase0 = 0.18 + hash1D(i, s + 73) * 0.50;
      anchors.push({
        id: id++,
        kind,
        x: pos.x,
        baseY,
        topY,
        z: pos.z,
        radiusM,
        stretchX,
        stretchZ,
        impostorTile,
        windFactor,
        yaw: hash1D(i, s + 53) * Math.PI * 2,
        appearThreshold,
        lifePeriodS,
        lifePhase0,
        puffs,
      });
      countsByKind[kind]++;
      totalPuffs += puffs.length;
    }
  };

  // Fog / low stratus & horizon twilight shelves (0.2 - 1.0 km)
  addBatch('stratus', 22, seed + 1009, 640, 1420, 0.72, 220, 420);
  // Rolling stratocumulus blanket bars (0.65 - 2.35 km)
  addBatch('stratocumulus', 34, seed + 1511, 780, 1620, 0.86, 200, 380);
  // Main fair-weather cumulus field (base 0.8 - 2.0 km)
  addBatch('cumulus', 62, seed + 2027, 420, 1120, 1.0, 160, 320);
  // Towering cauliflower cumulus congestus (base 0.85 - 1.8 km, broad grounded tops up to 5.0 km)
  addBatch('cumulus_tower', 18, seed + 2539, 640, 1240, 0.96, 180, 360);
  // Mid-altitude altocumulus banks (2 - 6 km)
  addBatch('altocumulus', 44, seed + 3049, 540, 1280, 1.18, 220, 420);
  // High-altitude 3D cirrus tuft plumes (6 - 9.5 km)
  addBatch('cirrus', 22, seed + 3571, 660, 1380, 1.38, 240, 460);
  // Towering cumulonimbus anvil stacks (base ~1.1 km, massive grounded bases, tops up to 10 km)
  addBatch('cumulonimbus', 8, seed + 4073, 1050, 1800, 0.90, 260, 480);

  return { anchors, totalPuffs, countsByKind };
}

/**
 * Evaluates gradual camera immersion when flying into, through, or above clouds.
 * Produces whiteout density, drifting wisp strength, and sea-of-clouds altitude factor.
 */
export function evaluateCloudImmersion(
  camPos: { x: number; y: number; z: number },
  anchors: ReadonlyArray<WorldCloudAnchor>,
  windOffsetX: number,
  windOffsetZ: number,
  baseElevM: number,
  regime: CloudRegime,
  simTimeSec: number,
  domainM = CLOUD_DOMAIN_M,
): CloudImmersionState {
  const half = domainM * 0.5;
  let maxDensity = 0;
  let nearHalo = 0;
  let insideKind: CloudKind | null = null;
  let verticalPos01 = 0.5;

  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i];
    const kindWeight = regime.weights[a.kind];
    if (kindWeight < a.appearThreshold) continue;

    const life = evaluateCloudLifeState(a, simTimeSec);
    if (!life.active) continue;

    const w = evaluateCloudWorldPos(a, windOffsetX, windOffsetZ, baseElevM, domainM);
    let dx = w.x - camPos.x;
    let dz = w.z - camPos.z;
    if (dx > half) dx -= domainM;
    else if (dx < -half) dx += domainM;
    if (dz > half) dz -= domainM;
    else if (dz < -half) dz += domainM;

    const rEff = a.radiusM * Math.max(a.stretchX, a.stretchZ) * life.scale * 1.12;
    const hBase = w.y;
    const hSpan = Math.max(120, (a.topY - a.baseY) * life.heightScale);
    const hTop = hBase + hSpan;

    const pad = rEff * 0.45 + 160;
    if (Math.abs(dx) > rEff + pad || Math.abs(dz) > rEff + pad) continue;
    if (camPos.y < hBase - 140 || camPos.y > hTop + 160) continue;

    const distXZ = Math.hypot(dx, dz);
    const horizCore = 1 - smoothstep(rEff * 0.35, rEff * 1.05, distXZ);
    const horizHalo = 1 - smoothstep(rEff * 0.55, rEff * 1.38, distXZ);

    const vFrac = clamp((camPos.y - hBase) / hSpan, 0, 1);
    const vertCore = smoothstep(-0.08, 0.16, (camPos.y - hBase) / hSpan) * (1 - smoothstep(0.84, 1.08, (camPos.y - hBase) / hSpan));
    const vertHalo = smoothstep(-0.22, 0.12, (camPos.y - hBase) / hSpan) * (1 - smoothstep(0.88, 1.22, (camPos.y - hBase) / hSpan));

    const kindDensityBoost = a.kind === 'cumulonimbus' ? 1.0 : a.kind === 'stratus' ? 0.68 : 0.88;
    const d = horizCore * vertCore * kindDensityBoost * clamp(life.scale, 0, 1);
    const h = horizHalo * vertHalo * clamp(life.scale, 0, 1);

    if (h > nearHalo) nearHalo = h;
    if (d > maxDensity) {
      maxDensity = d;
      insideKind = a.kind;
      verticalPos01 = vFrac;
    }
  }

  const altAboveGround = camPos.y - baseElevM;
  const deckPresence = clamp(
    regime.weights.stratocumulus * 0.55 + regime.weights.cumulus * 0.65 + regime.weights.stratus * 0.35,
    0,
    1,
  );
  const seaAboveFactor = smoothstep(1850, 3400, altAboveGround) * smoothstep(0.12, 0.48, deckPresence);

  return {
    density: clamp(maxDensity, 0, 0.92),
    wispFactor: clamp(Math.max(nearHalo * 0.95, maxDensity * 1.0), 0, 1),
    seaAboveFactor,
    insideKind,
    verticalPos01,
  };
}
